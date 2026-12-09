'use strict';

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT || 47900);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'networks.json');
const MAX_BODY_BYTES = 25 * 1024 * 1024; // 25 MB (supports full DB + student photos)
const POLL_TIMEOUT_MS = 25000;
const REQ_TIMEOUT_MS = 60000;

fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------- Persistent Network Store ----------
function loadStore() {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.networks) return parsed;
  } catch {}
  return { networks: {} };
}

let store = loadStore();
function saveStore() {
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmp, DATA_FILE);
}

function normNetName(name) {
  return String(name || '').trim().toLowerCase();
}

function hashPassword(password, saltHex) {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const key = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return { salt, hash: key };
}

function verifyPassword(password, salt, expectedHash) {
  const { hash } = hashPassword(password, salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(String(expectedHash || ''), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function randHex(bytes = 24) {
  return crypto.randomBytes(bytes).toString('hex');
}

// ---------- Live In-Memory Relay Queues ----------
// networkId -> { pollRes, pollTimer, queue: [pendingReq], hostSeenAt }
const liveHosts = new Map();
// reqId -> { res, timer, networkId }
const pendingClientReqs = new Map();

function getLive(networkId) {
  let l = liveHosts.get(networkId);
  if (!l) {
    l = { pollRes: null, pollTimer: null, queue: [], hostSeenAt: 0 };
    liveHosts.set(networkId, l);
  }
  return l;
}

function isHostOnline(networkId) {
  const l = liveHosts.get(networkId);
  if (!l) return false;
  return Boolean(l.pollRes) || (Date.now() - l.hostSeenAt < 35000);
}

function flushHostPoll(networkId) {
  const l = liveHosts.get(networkId);
  if (!l || !l.pollRes || !l.queue.length) return;
  const item = l.queue.shift();
  const res = l.pollRes;
  l.pollRes = null;
  if (l.pollTimer) { clearTimeout(l.pollTimer); l.pollTimer = null; }
  sendJson(res, 200, { ok: true, hasRequest: true, request: item });
}

// ---------- HTTP Helpers ----------
function sendJson(res, status, obj) {
  if (res.writableEnded) return;
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store'
  });
  res.end(buf);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', ch => {
      total += ch.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(ch);
    });
    req.on('end', () => {
      try {
        const txt = Buffer.concat(chunks).toString('utf8');
        resolve(txt ? JSON.parse(txt) : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function findNetworkByHostSecret(secret) {
  if (!secret) return null;
  for (const net of Object.values(store.networks)) {
    if (net.hostSecret === secret) return net;
  }
  return null;
}

function findClientByToken(token) {
  if (!token) return null;
  for (const net of Object.values(store.networks)) {
    const cl = (net.clients || []).find(c => c.token === token);
    if (cl) return { net, client: cl };
  }
  return null;
}

// ---------- Request Router ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;
  const m = req.method || 'GET';

  try {
    // 1. Health check (open in browser to verify Cloudflare Tunnel works)
    if (m === 'GET' && (p === '/' || p === '/health')) {
      const totalNets = Object.keys(store.networks).length;
      let onlineHosts = 0;
      for (const id of Object.keys(store.networks)) {
        if (isHostOnline(id)) onlineHosts++;
      }
      return sendJson(res, 200, {
        ok: true,
        service: 'hawazin-relay',
        version: '1.0.0',
        networks: totalNets,
        onlineHosts,
        uptimeSec: Math.floor(process.uptime())
      });
    }

    // 2. Host creates (or reclaims) a named network
    if (m === 'POST' && p === '/api/network/create') {
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      const key = normNetName(name);
      const password = String(body.password || '');
      const hostId = String(body.hostId || '').trim();
      const hostName = String(body.hostName || 'المضيف').trim();
      const hostVersion = String(body.hostVersion || '').trim();

      if (key.length < 3 || password.length < 4 || !hostId) {
        return sendJson(res, 400, { ok: false, error: 'اسم الشبكة (3 أحرف على الأقل) وكلمة المرور (4 أحرف على الأقل) مطلوبان' });
      }

      const existing = Object.values(store.networks).find(n => n.key === key);
      if (existing) {
        if (existing.hostId !== hostId && !verifyPassword(password, existing.salt, existing.passHash)) {
          return sendJson(res, 409, { ok: false, error: 'اسم الشبكة مستخدم بالفعل بكلمة مرور مختلفة' });
        }
        const { salt, hash } = hashPassword(password);
        existing.name = name;
        existing.salt = salt;
        existing.passHash = hash;
        existing.hostId = hostId;
        existing.hostName = hostName;
        existing.hostVersion = hostVersion;
        existing.updatedAt = Date.now();
        saveStore();
        return sendJson(res, 200, {
          ok: true,
          networkId: existing.id,
          name: existing.name,
          hostSecret: existing.hostSecret
        });
      }

      const id = randHex(12);
      const hostSecret = randHex(24);
      const { salt, hash } = hashPassword(password);
      store.networks[id] = {
        id,
        key,
        name,
        salt,
        passHash: hash,
        hostId,
        hostName,
        hostVersion,
        hostSecret,
        clients: [],
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      saveStore();
      return sendJson(res, 200, { ok: true, networkId: id, name, hostSecret });
    }

    // 3. Host deletes its network
    if (m === 'POST' && p === '/api/network/delete') {
      const secret = String(req.headers['x-host-secret'] || '');
      const net = findNetworkByHostSecret(secret);
      if (!net) return sendJson(res, 401, { ok: false, error: 'غير مصرح' });
      delete store.networks[net.id];
      liveHosts.delete(net.id);
      saveStore();
      return sendJson(res, 200, { ok: true });
    }

    // 4. Client joins a network by name + password
    if (m === 'POST' && p === '/api/network/join') {
      const body = await readBody(req);
      const key = normNetName(body.name);
      const password = String(body.password || '');
      const clientId = String(body.clientId || '').trim();
      const clientName = String(body.clientName || 'جهاز').trim();

      const net = Object.values(store.networks).find(n => n.key === key);
      if (!net) return sendJson(res, 404, { ok: false, error: 'لم يتم العثور على شبكة بهذا الاسم' });
      if (!verifyPassword(password, net.salt, net.passHash)) {
        return sendJson(res, 401, { ok: false, error: 'كلمة مرور الشبكة غير صحيحة' });
      }
      if (!clientId) return sendJson(res, 400, { ok: false, error: 'معرّف الجهاز مفقود' });

      const token = randHex(20);
      net.clients = (net.clients || []).filter(c => c.clientId !== clientId);
      net.clients.push({ clientId, clientName, token, joinedAt: Date.now() });
      saveStore();

      return sendJson(res, 200, {
        ok: true,
        networkId: net.id,
        networkName: net.name,
        hostName: net.hostName,
        hostVersion: net.hostVersion,
        hostOnline: isHostOnline(net.id),
        clientToken: token
      });
    }

    // 5. Host long-polls for incoming client requests
    if (m === 'GET' && p === '/api/host/poll') {
      const secret = String(req.headers['x-host-secret'] || '');
      const net = findNetworkByHostSecret(secret);
      if (!net) return sendJson(res, 401, { ok: false, error: 'غير مصرح' });

      const hv = String(req.headers['x-app-version'] || '').trim();
      if (hv && hv !== net.hostVersion) { net.hostVersion = hv; saveStore(); }

      const l = getLive(net.id);
      l.hostSeenAt = Date.now();

      if (l.queue.length > 0) {
        const item = l.queue.shift();
        return sendJson(res, 200, { ok: true, hasRequest: true, request: item });
      }

      if (l.pollRes) {
        try { sendJson(l.pollRes, 200, { ok: true, hasRequest: false }); } catch {}
        if (l.pollTimer) clearTimeout(l.pollTimer);
      }
      l.pollRes = res;
      l.pollTimer = setTimeout(() => {
        if (l.pollRes === res) {
          l.pollRes = null;
          l.pollTimer = null;
          sendJson(res, 200, { ok: true, hasRequest: false });
        }
      }, POLL_TIMEOUT_MS);

      req.on('close', () => {
        if (l.pollRes === res) {
          l.pollRes = null;
          if (l.pollTimer) { clearTimeout(l.pollTimer); l.pollTimer = null; }
        }
      });
      return;
    }

    // 6. Host replies to a relayed client request
    if (m === 'POST' && p === '/api/host/reply') {
      const secret = String(req.headers['x-host-secret'] || '');
      const net = findNetworkByHostSecret(secret);
      if (!net) return sendJson(res, 401, { ok: false, error: 'غير مصرح' });

      const body = await readBody(req);
      const reqId = String(body.reqId || '');
      const pend = pendingClientReqs.get(reqId);
      if (!pend || pend.networkId !== net.id) {
        return sendJson(res, 200, { ok: true, expired: true });
      }
      pendingClientReqs.delete(reqId);
      clearTimeout(pend.timer);
      sendJson(pend.res, Number(body.status || 200), body.data !== undefined ? body.data : { ok: true });
      return sendJson(res, 200, { ok: true });
    }

    // 7. Client sends a proxied request to the network Host
    if (m === 'POST' && p === '/api/client/req') {
      const token = String(req.headers['x-client-token'] || '');
      const found = findClientByToken(token);
      if (!found) return sendJson(res, 401, { ok: false, error: 'انتهت صلاحية الاتصال بالشبكة' });

      const { net, client } = found;
      if (!isHostOnline(net.id)) {
        return sendJson(res, 503, { ok: false, offline: true, error: 'الجهاز الرئيسي غير متصل بالشبكة حالياً' });
      }

      const body = await readBody(req);
      const reqId = randHex(12);
      const item = {
        reqId,
        clientId: client.clientId,
        clientName: client.clientName,
        clientVersion: String(req.headers['x-app-version'] || ''),
        endpoint: String(body.endpoint || ''),
        method: String(body.method || 'GET'),
        payload: body.payload !== undefined ? body.payload : null
      };

      const timer = setTimeout(() => {
        if (pendingClientReqs.has(reqId)) {
          pendingClientReqs.delete(reqId);
          sendJson(res, 504, { ok: false, error: 'انتهت مهلة انتظار رد الجهاز الرئيسي' });
        }
      }, REQ_TIMEOUT_MS);

      pendingClientReqs.set(reqId, { res, timer, networkId: net.id });
      const l = getLive(net.id);
      l.queue.push(item);
      flushHostPoll(net.id);
      return;
    }

    return sendJson(res, 404, { ok: false, error: 'Not Found' });
  } catch (err) {
    const code = err && err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
    return sendJson(res, code, { ok: false, error: (err && err.message) || 'Bad Request' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[hawazin-relay] Listening on http://${HOST}:${PORT}`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    console.log(`[hawazin-relay] Shutting down (${sig})...`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
