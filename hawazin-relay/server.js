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

// Migrate legacy v1 networks to include v2 members/ownerPeerId seamlessly
for (const net of Object.values(store.networks)) {
  if (!Array.isArray(net.members)) net.members = [];
  if (!net.ownerPeerId && net.hostId) net.ownerPeerId = net.hostId;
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
// v1: networkId -> { pollRes, pollTimer, queue: [pendingReq], hostSeenAt }
const liveHosts = new Map();
// v2: `${networkId}:${peerId}` -> { pollRes, pollTimer, queue: [pendingReq], seenAt, pingMs }
const livePeers = new Map();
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

function peerKey(netId, peerId) {
  return `${netId}:${peerId}`;
}

function getLivePeer(netId, peerId) {
  const k = peerKey(netId, peerId);
  let l = livePeers.get(k);
  if (!l) {
    l = { pollRes: null, pollTimer: null, queue: [], seenAt: 0, pingMs: 0 };
    livePeers.set(k, l);
  }
  return l;
}

function isPeerOnline(netId, peerId) {
  const l = livePeers.get(peerKey(netId, peerId));
  if (!l) return false;
  return Boolean(l.pollRes) || (l.seenAt > 0 && Date.now() - l.seenAt < 32000);
}

function flushPeerPoll(netId, peerId) {
  const l = livePeers.get(peerKey(netId, peerId));
  if (!l || !l.pollRes || !l.queue.length) return;
  const item = l.queue.shift();
  const res = l.pollRes;
  l.pollRes = null;
  if (l.pollTimer) { clearTimeout(l.pollTimer); l.pollTimer = null; }
  sendJson(res, 200, { ok: true, hasRequest: true, request: item });
}

function markPeerOffline(netId, peerId) {
  const k = peerKey(netId, peerId);
  const l = livePeers.get(k);
  if (!l) return;
  if (l.pollTimer) { clearTimeout(l.pollTimer); l.pollTimer = null; }
  if (l.pollRes && !l.pollRes.writableEnded) {
    sendJson(l.pollRes, 200, { ok: true, hasRequest: false });
  }
  l.pollRes = null;
  l.seenAt = 0;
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

function findMemberByToken(token) {
  if (!token) return null;
  for (const net of Object.values(store.networks)) {
    const m = (net.members || []).find(x => x.token === token);
    if (m) return { net, member: m };
  }
  return null;
}

function formatMembers(net, myPeerId) {
  const members = Array.isArray(net.members) ? net.members : [];
  return members.map(m => {
    const lp = livePeers.get(peerKey(net.id, m.peerId));
    const online = isPeerOnline(net.id, m.peerId);
    return {
      peerId: m.peerId,
      name: m.name || 'جهاز',
      version: m.version || '',
      online,
      isAdmin: net.ownerPeerId === m.peerId,
      isSelf: m.peerId === myPeerId,
      pingMs: online ? (lp && lp.pingMs ? lp.pingMs : (m.pingMs || 1)) : 0,
      lastSeenAt: (lp && lp.seenAt) || m.lastSeenAt || m.joinedAt || 0
    };
  }).sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    return String(a.name || '').localeCompare(String(b.name || ''), 'ar');
  });
}

// ---------- Request Router ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;
  const m = req.method || 'GET';

  try {
    // 1. Health & Ping
    if (m === 'GET' && (p === '/' || p === '/health')) {
      const totalNets = Object.keys(store.networks).length;
      let onlinePeers = 0;
      for (const net of Object.values(store.networks)) {
        for (const mem of (net.members || [])) {
          if (isPeerOnline(net.id, mem.peerId)) onlinePeers++;
        }
      }
      return sendJson(res, 200, {
        ok: true,
        service: 'hawazin-relay',
        version: '2.0.0',
        networks: totalNets,
        onlinePeers,
        uptimeSec: Math.floor(process.uptime())
      });
    }

    if (m === 'GET' && p === '/api/v2/ping') {
      return sendJson(res, 200, { ok: true, t: Date.now() });
    }

    // ==================== V2 MESH NETWORKS (Radmin-Style) ====================

    // V2.1 Create a persistent network (creator becomes owner/admin + first member)
    if (m === 'POST' && p === '/api/v2/network/create') {
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      const key = normNetName(name);
      const password = String(body.password || '');
      const peerId = String(body.peerId || '').trim();
      const peerName = String(body.peerName || 'جهاز').trim();
      const version = String(body.version || '').trim();

      if (key.length < 3 || password.length < 3 || !peerId) {
        return sendJson(res, 400, { ok: false, error: 'اسم الشبكة (3 أحرف على الأقل) وكلمة المرور (3 أحرف على الأقل) مطلوبان' });
      }

      const existing = Object.values(store.networks).find(n => n.key === key);
      if (existing) {
        return sendJson(res, 409, { ok: false, error: 'اسم الشبكة مستخدم بالفعل — اختر اسماً آخر أو انضم لها' });
      }

      const id = randHex(12);
      const token = randHex(24);
      const { salt, hash } = hashPassword(password);
      store.networks[id] = {
        id,
        key,
        name,
        salt,
        passHash: hash,
        ownerPeerId: peerId,
        hostId: peerId,
        hostName: peerName,
        hostVersion: version,
        hostSecret: randHex(24),
        clients: [],
        members: [{
          peerId,
          name: peerName,
          token,
          version,
          joinedAt: Date.now(),
          lastSeenAt: Date.now(),
          pingMs: 0
        }],
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      saveStore();
      return sendJson(res, 200, {
        ok: true,
        networkId: id,
        networkName: name,
        peerToken: token,
        isAdmin: true,
        members: formatMembers(store.networks[id], peerId)
      });
    }

    // V2.2 Join an existing persistent network (works even if owner is offline!)
    if (m === 'POST' && p === '/api/v2/network/join') {
      const body = await readBody(req);
      const key = normNetName(body.name);
      const password = String(body.password || '');
      const peerId = String(body.peerId || '').trim();
      const peerName = String(body.peerName || 'جهاز').trim();
      const version = String(body.version || '').trim();

      const net = Object.values(store.networks).find(n => n.key === key);
      if (!net) return sendJson(res, 404, { ok: false, error: 'لم يتم العثور على شبكة بهذا الاسم' });
      if (!verifyPassword(password, net.salt, net.passHash)) {
        return sendJson(res, 401, { ok: false, error: 'كلمة مرور الشبكة غير صحيحة' });
      }
      if (!peerId) return sendJson(res, 400, { ok: false, error: 'معرّف الجهاز مفقود' });

      if (!Array.isArray(net.members)) net.members = [];
      let mem = net.members.find(x => x.peerId === peerId);
      if (mem) {
        mem.name = peerName;
        mem.version = version;
        mem.lastSeenAt = Date.now();
      } else {
        mem = {
          peerId,
          name: peerName,
          token: randHex(24),
          version,
          joinedAt: Date.now(),
          lastSeenAt: Date.now(),
          pingMs: 0
        };
        net.members.push(mem);
      }
      if (!net.ownerPeerId) net.ownerPeerId = peerId;
      net.updatedAt = Date.now();
      saveStore();

      return sendJson(res, 200, {
        ok: true,
        networkId: net.id,
        networkName: net.name,
        peerToken: mem.token,
        isAdmin: net.ownerPeerId === peerId,
        members: formatMembers(net, peerId)
      });
    }

    // V2.3 Get network state & all members (online + offline)
    if (m === 'GET' && p === '/api/v2/network/state') {
      const token = String(req.headers['x-peer-token'] || '');
      const found = findMemberByToken(token);
      if (!found) return sendJson(res, 401, { ok: false, error: 'لم تعد عضواً في هذه الشبكة' });
      const { net, member } = found;
      return sendJson(res, 200, {
        ok: true,
        networkId: net.id,
        networkName: net.name,
        ownerPeerId: net.ownerPeerId,
        myPeerId: member.peerId,
        isAdmin: net.ownerPeerId === member.peerId,
        members: formatMembers(net, member.peerId)
      });
    }

    // V2.4 Permanently leave network (removes member from the network list!)
    if (m === 'POST' && p === '/api/v2/network/leave') {
      const token = String(req.headers['x-peer-token'] || '');
      const found = findMemberByToken(token);
      if (!found) return sendJson(res, 200, { ok: true });
      const { net, member } = found;
      markPeerOffline(net.id, member.peerId);
      net.members = (net.members || []).filter(x => x.peerId !== member.peerId);
      if (net.ownerPeerId === member.peerId) {
        net.ownerPeerId = net.members.length ? net.members[0].peerId : '';
      }
      net.updatedAt = Date.now();
      saveStore();
      return sendJson(res, 200, { ok: true });
    }

    // V2.5 Delete network completely (Admin only)
    if (m === 'POST' && p === '/api/v2/network/delete') {
      const token = String(req.headers['x-peer-token'] || '');
      const found = findMemberByToken(token);
      if (!found) return sendJson(res, 401, { ok: false, error: 'غير مصرح' });
      const { net, member } = found;
      if (net.ownerPeerId !== member.peerId) {
        return sendJson(res, 403, { ok: false, error: 'فقط مدير الشبكة يمكنه حذفها نهائياً' });
      }
      for (const mem of (net.members || [])) {
        markPeerOffline(net.id, mem.peerId);
        livePeers.delete(peerKey(net.id, mem.peerId));
      }
      delete store.networks[net.id];
      liveHosts.delete(net.id);
      saveStore();
      return sendJson(res, 200, { ok: true });
    }

    // V2.6 Transfer network admin ownership to another member (Admin only)
    if (m === 'POST' && p === '/api/v2/network/transfer-admin') {
      const token = String(req.headers['x-peer-token'] || '');
      const found = findMemberByToken(token);
      if (!found) return sendJson(res, 401, { ok: false, error: 'غير مصرح' });
      const { net, member } = found;
      if (net.ownerPeerId !== member.peerId) {
        return sendJson(res, 403, { ok: false, error: 'فقط مدير الشبكة يمكنه نقل الإدارة' });
      }
      const body = await readBody(req);
      const targetId = String(body.targetPeerId || '').trim();
      const target = (net.members || []).find(x => x.peerId === targetId);
      if (!target) return sendJson(res, 404, { ok: false, error: 'الجهاز غير موجود في الشبكة' });
      net.ownerPeerId = target.peerId;
      net.updatedAt = Date.now();
      saveStore();
      return sendJson(res, 200, {
        ok: true,
        ownerPeerId: net.ownerPeerId,
        members: formatMembers(net, member.peerId)
      });
    }

    // V2.7 Kick a member from network (Admin only)
    if (m === 'POST' && p === '/api/v2/network/kick') {
      const token = String(req.headers['x-peer-token'] || '');
      const found = findMemberByToken(token);
      if (!found) return sendJson(res, 401, { ok: false, error: 'غير مصرح' });
      const { net, member } = found;
      if (net.ownerPeerId !== member.peerId) {
        return sendJson(res, 403, { ok: false, error: 'فقط مدير الشبكة يمكنه إزالة الأجهزة' });
      }
      const body = await readBody(req);
      const targetId = String(body.targetPeerId || '').trim();
      if (!targetId || targetId === member.peerId) {
        return sendJson(res, 400, { ok: false, error: 'لا يمكن طرد نفسك' });
      }
      markPeerOffline(net.id, targetId);
      livePeers.delete(peerKey(net.id, targetId));
      net.members = (net.members || []).filter(x => x.peerId !== targetId);
      net.updatedAt = Date.now();
      saveStore();
      return sendJson(res, 200, { ok: true, members: formatMembers(net, member.peerId) });
    }

    // V2.8 Peer goes offline temporarily (stays in members list as Offline!)
    if (m === 'POST' && p === '/api/v2/peer/offline') {
      const token = String(req.headers['x-peer-token'] || '');
      const found = findMemberByToken(token);
      if (found) markPeerOffline(found.net.id, found.member.peerId);
      return sendJson(res, 200, { ok: true });
    }

    // V2.9 Peer long-polls for incoming requests from ANY peer in the same network
    if (m === 'GET' && p === '/api/v2/peer/poll') {
      const token = String(req.headers['x-peer-token'] || '');
      const found = findMemberByToken(token);
      if (!found) return sendJson(res, 401, { ok: false, error: 'غير مصرح أو تم طردك من الشبكة' });
      const { net, member } = found;

      const ver = String(req.headers['x-app-version'] || '').trim();
      const pname = String(req.headers['x-peer-name'] || '').trim();
      const pingMs = Number(req.headers['x-ping-ms'] || 0) || 0;
      let dirty = false;
      if (ver && member.version !== ver) { member.version = ver; dirty = true; }
      if (pname && member.name !== pname) { member.name = pname; dirty = true; }
      if (pingMs > 0) member.pingMs = pingMs;
      member.lastSeenAt = Date.now();
      if (dirty) saveStore();

      const live = getLivePeer(net.id, member.peerId);
      live.seenAt = Date.now();
      if (pingMs > 0) live.pingMs = pingMs;

      if (live.pollRes && !live.pollRes.writableEnded) {
        if (live.pollTimer) clearTimeout(live.pollTimer);
        sendJson(live.pollRes, 200, { ok: true, hasRequest: false });
      }
      live.pollRes = res;

      if (live.queue.length) {
        flushPeerPoll(net.id, member.peerId);
        return;
      }

      live.pollTimer = setTimeout(() => {
        if (live.pollRes === res) {
          live.pollRes = null;
          live.pollTimer = null;
          sendJson(res, 200, { ok: true, hasRequest: false });
        }
      }, POLL_TIMEOUT_MS);

      req.on('close', () => {
        if (live.pollRes === res) {
          live.pollRes = null;
          if (live.pollTimer) { clearTimeout(live.pollTimer); live.pollTimer = null; }
        }
      });
      return;
    }

    // V2.10 Peer sends reply to a relayed request
    if (m === 'POST' && p === '/api/v2/peer/reply') {
      const token = String(req.headers['x-peer-token'] || '');
      const found = findMemberByToken(token);
      if (!found) return sendJson(res, 401, { ok: false, error: 'غير مصرح' });
      const body = await readBody(req);
      const reqId = String(body.reqId || '');
      const pending = pendingClientReqs.get(reqId);
      if (pending) {
        clearTimeout(pending.timer);
        pendingClientReqs.delete(reqId);
        sendJson(pending.res, Number(body.status || 200), body.data !== undefined ? body.data : { ok: true });
      }
      return sendJson(res, 200, { ok: true });
    }

    // V2.11 Peer sends a relayed request to ANY targetPeerId in the same network
    if (m === 'POST' && p === '/api/v2/peer/req') {
      const token = String(req.headers['x-peer-token'] || '');
      const found = findMemberByToken(token);
      if (!found) return sendJson(res, 401, { ok: false, error: 'انتهت صلاحية الاتصال بالشبكة' });
      const { net, member } = found;
      const body = await readBody(req);
      const targetPeerId = String(body.targetPeerId || '').trim();
      const target = (net.members || []).find(x => x.peerId === targetPeerId);
      if (!target) return sendJson(res, 404, { ok: false, error: 'الجهاز المستهدف غير موجود في الشبكة' });

      if (!isPeerOnline(net.id, targetPeerId)) {
        return sendJson(res, 503, { ok: false, error: 'الجهاز المستهدف غير متصل حالياً', hostOffline: true });
      }

      const reqId = randHex(12);
      const live = getLivePeer(net.id, targetPeerId);
      const timer = setTimeout(() => {
        if (pendingClientReqs.has(reqId)) {
          pendingClientReqs.delete(reqId);
          sendJson(res, 504, { ok: false, error: 'انتهت مهلة استجابة الجهاز', hostOffline: true });
        }
      }, REQ_TIMEOUT_MS);

      pendingClientReqs.set(reqId, { res, timer, networkId: net.id });
      live.queue.push({
        reqId,
        endpoint: String(body.endpoint || ''),
        method: String(body.method || 'GET'),
        payload: body.payload !== undefined ? body.payload : null,
        clientId: member.peerId,
        clientName: member.name,
        clientVersion: String(req.headers['x-app-version'] || '')
      });

      flushPeerPoll(net.id, targetPeerId);

      req.on('close', () => {
        if (!res.writableEnded && pendingClientReqs.has(reqId)) {
          clearTimeout(timer);
          pendingClientReqs.delete(reqId);
        }
      });
      return;
    }

    // ==================== V1 LEGACY ENDPOINTS (Backward Compatibility) ====================

    if (m === 'POST' && p === '/api/network/create') {
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      const key = normNetName(name);
      const password = String(body.password || '');
      const hostId = String(body.hostId || '').trim();
      const hostName = String(body.hostName || 'المضيف').trim();
      const hostVersion = String(body.hostVersion || '').trim();

      if (key.length < 3 || password.length < 3 || !hostId) {
        return sendJson(res, 400, { ok: false, error: 'اسم الشبكة (3 أحرف على الأقل) وكلمة المرور (3 أحرف على الأقل) مطلوبان' });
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
        return sendJson(res, 200, { ok: true, networkId: existing.id, name: existing.name, hostSecret: existing.hostSecret });
      }

      const id = randHex(12);
      const hostSecret = randHex(24);
      const { salt, hash } = hashPassword(password);
      store.networks[id] = {
        id, key, name, salt, passHash: hash, ownerPeerId: hostId, hostId, hostName, hostVersion, hostSecret,
        clients: [], members: [], createdAt: Date.now(), updatedAt: Date.now()
      };
      saveStore();
      return sendJson(res, 200, { ok: true, networkId: id, name, hostSecret });
    }

    if (m === 'POST' && p === '/api/network/delete') {
      const secret = String(req.headers['x-host-secret'] || '');
      const net = findNetworkByHostSecret(secret);
      if (!net) return sendJson(res, 401, { ok: false, error: 'غير مصرح' });
      delete store.networks[net.id];
      liveHosts.delete(net.id);
      saveStore();
      return sendJson(res, 200, { ok: true });
    }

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

    if (m === 'GET' && p === '/api/host/poll') {
      const secret = String(req.headers['x-host-secret'] || '');
      const net = findNetworkByHostSecret(secret);
      if (!net) return sendJson(res, 401, { ok: false, error: 'غير مصرح' });

      const ver = String(req.headers['x-app-version'] || '').trim();
      if (ver && net.hostVersion !== ver) { net.hostVersion = ver; saveStore(); }

      const live = getLive(net.id);
      live.hostSeenAt = Date.now();

      if (live.pollRes && !live.pollRes.writableEnded) {
        if (live.pollTimer) clearTimeout(live.pollTimer);
        sendJson(live.pollRes, 200, { ok: true, hasRequest: false });
      }
      live.pollRes = res;

      if (live.queue.length) {
        flushHostPoll(net.id);
        return;
      }

      live.pollTimer = setTimeout(() => {
        if (live.pollRes === res) {
          live.pollRes = null;
          live.pollTimer = null;
          sendJson(res, 200, { ok: true, hasRequest: false });
        }
      }, POLL_TIMEOUT_MS);

      req.on('close', () => {
        if (live.pollRes === res) {
          live.pollRes = null;
          if (live.pollTimer) { clearTimeout(live.pollTimer); live.pollTimer = null; }
        }
      });
      return;
    }

    if (m === 'POST' && p === '/api/host/reply') {
      const secret = String(req.headers['x-host-secret'] || '');
      const net = findNetworkByHostSecret(secret);
      if (!net) return sendJson(res, 401, { ok: false, error: 'غير مصرح' });

      const body = await readBody(req);
      const reqId = String(body.reqId || '');
      const pending = pendingClientReqs.get(reqId);
      if (pending) {
        clearTimeout(pending.timer);
        pendingClientReqs.delete(reqId);
        sendJson(pending.res, Number(body.status || 200), body.data !== undefined ? body.data : { ok: true });
      }
      return sendJson(res, 200, { ok: true });
    }

    if (m === 'POST' && p === '/api/client/req') {
      const token = String(req.headers['x-client-token'] || '');
      const found = findClientByToken(token);
      if (!found) return sendJson(res, 401, { ok: false, error: 'انتهت صلاحية الاتصال بالشبكة' });
      const { net, client } = found;

      if (!isHostOnline(net.id)) {
        return sendJson(res, 503, { ok: false, error: 'الجهاز الرئيسي غير متصل بالإنترنت حالياً', hostOffline: true });
      }

      const body = await readBody(req);
      const reqId = randHex(12);
      const live = getLive(net.id);

      const timer = setTimeout(() => {
        if (pendingClientReqs.has(reqId)) {
          pendingClientReqs.delete(reqId);
          sendJson(res, 504, { ok: false, error: 'انتهت مهلة استجابة الجهاز الرئيسي', hostOffline: true });
        }
      }, REQ_TIMEOUT_MS);

      pendingClientReqs.set(reqId, { res, timer, networkId: net.id });
      live.queue.push({
        reqId,
        endpoint: String(body.endpoint || ''),
        method: String(body.method || 'GET'),
        payload: body.payload !== undefined ? body.payload : null,
        clientId: client.clientId,
        clientName: client.clientName,
        clientVersion: String(req.headers['x-app-version'] || '')
      });

      flushHostPoll(net.id);

      req.on('close', () => {
        if (!res.writableEnded && pendingClientReqs.has(reqId)) {
          clearTimeout(timer);
          pendingClientReqs.delete(reqId);
        }
      });
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  } catch (err) {
    sendJson(res, 400, { ok: false, error: err && err.message ? err.message : 'Bad request' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[hawazin-relay v2.0.0] listening on http://${HOST}:${PORT} (data: ${DATA_FILE})`);
});
