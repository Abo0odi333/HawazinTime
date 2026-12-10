'use strict';

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = Number(process.env.PORT || 47900);
const HOST = process.env.HOST || '127.0.0.1';
const ADMS_PORT = Number(process.env.ADMS_PORT || 8080);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'networks.json');
const SERVER_DB_FILE = path.join(DATA_DIR, 'server-db.json');
const MAX_BODY_BYTES = 25 * 1024 * 1024;
const POLL_TIMEOUT_MS = 25000;
const REQ_TIMEOUT_MS = 60000;

const HEADLESS_NET_NAME = 'HawazinServer';
const HEADLESS_NET_PASS = 'HA20ZN30';
const HEADLESS_PEER_ID = 'hawazin-server-headless';
const HEADLESS_PEER_NAME = 'HawazinServer';

const PANEL_USER = process.env.PANEL_USER || 'hawazin';
const PANEL_PASS = process.env.PANEL_PASS || 'HA20ZN30';
const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
fs.mkdirSync(BACKUPS_DIR, { recursive: true });

function resolveWebUiDir() {
  const candidates = [
    process.env.WEB_UI_DIR || '',
    path.join(__dirname, 'web-ui'),
    path.join(__dirname, '..', 'renderer')
  ].filter(Boolean);
  for (const d of candidates) {
    try { if (fs.existsSync(path.join(d, 'index.html'))) return d; } catch {}
  }
  return '';
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.json': 'application/json; charset=utf-8'
};

function sendStaticFile(res, filePath) {
  try {
    const buf = fs.readFileSync(filePath);
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': buf.length,
      'Cache-Control': 'no-store',
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(buf);
  } catch {
    sendJson(res, 404, { ok: false, error: 'Not found' });
  }
}

const THEME_ACCENTS = {
  purple: { g: '#7600C9', g2: '#580098', rgb: '118,0,201' },
  green:  { g: '#16A34A', g2: '#15803D', rgb: '22,163,74' },
  blue:   { g: '#2563EB', g2: '#1D4ED8', rgb: '37,99,235' },
  red:    { g: '#DC2626', g2: '#B91C1C', rgb: '220,38,38' },
  teal:   { g: '#0D9488', g2: '#0F766E', rgb: '13,148,136' }
};

function hexToRgbStr(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return '118,0,201';
  const n = parseInt(m[1], 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
}

function renderPanelLoginHtml() {
  const th = (serverDb && serverDb.settings && serverDb.settings.theme) || {};
  const isDark = th.mode === 'dark';
  let acc = THEME_ACCENTS[th.accent] || THEME_ACCENTS.purple;
  if (th.accent === 'custom' && /^#[0-9a-f]{6}$/i.test(String(th.customColor || ''))) {
    acc = { g: th.customColor, g2: th.customColor, rgb: hexToRgbStr(th.customColor) };
  }
  const bg = isDark ? '#0E0C15' : '#F7F5FC';
  const card = isDark ? '#171423' : '#FFFFFF';
  const ink = isDark ? '#F3F1F8' : '#1A1525';
  const mut = isDark ? '#9A91B0' : '#645C78';
  const line = isDark ? '#2A243B' : '#E5E0F0';
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>HawazinTime — تسجيل الدخول</title>
<link rel="icon" href="/logo.png">
<link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&display=swap" rel="stylesheet">
<style>
:root{--g:${acc.g};--g2:${acc.g2};--g-rgb:${acc.rgb};--bg:${bg};--card:${card};--ink:${ink};--mut:${mut};--line:${line};--red:#DC2626}
*{box-sizing:border-box}
body{
  margin:0;min-height:100vh;display:grid;place-items:center;padding:20px;
  font-family:'Cairo',system-ui,-apple-system,'Segoe UI',Tahoma,sans-serif;
  background:radial-gradient(circle at 50% 0%,rgba(var(--g-rgb),.16),transparent 58%),var(--bg);
  color:var(--ink);
}
.lock-card{
  width:min(410px,94vw);background:var(--card);border:1px solid var(--line);
  border-radius:22px;padding:34px 28px 28px;text-align:center;
  display:grid;gap:13px;justify-items:center;
  box-shadow:0 24px 60px rgba(0,0,0,${isDark ? '.45' : '.12'});
  animation:popIn .24s ease-out;
}
@keyframes popIn{from{opacity:0;transform:scale(.95)}to{opacity:1;transform:scale(1)}}
.lock-logo{
  width:76px;height:76px;border-radius:20px;
  background:linear-gradient(135deg,var(--g),var(--g2));
  display:flex;align-items:center;justify-content:center;padding:14px;
  box-shadow:0 10px 26px rgba(var(--g-rgb),.34);overflow:hidden;
}
.lock-logo img{width:46px;height:46px;object-fit:contain;display:block}
h2{margin:4px 0 0;font-size:22px;font-weight:800;letter-spacing:-.2px}
.note{color:var(--mut);font-size:13.5px;margin:0 0 4px}
input{
  width:100%;padding:11px 14px;border-radius:12px;border:1.5px solid var(--line);
  background:var(--bg);color:var(--ink);font-family:inherit;font-size:15px;font-weight:600;
  text-align:center;outline:none;transition:border-color .16s,box-shadow .16s;
}
input:focus{border-color:var(--g);box-shadow:0 0 0 3px rgba(var(--g-rgb),.18)}
.btn{
  width:100%;padding:11px 16px;border:0;border-radius:12px;
  background:linear-gradient(135deg,var(--g),var(--g2));color:#fff;
  font-family:inherit;font-size:15px;font-weight:700;cursor:pointer;
  box-shadow:0 8px 20px rgba(var(--g-rgb),.28);
  transition:transform .14s,filter .15s;
}
.btn:hover{filter:brightness(1.08)}.btn:active{transform:scale(.97)}
.lock-err{color:var(--red);font-size:13px;font-weight:700;min-height:18px}
</style>
</head>
<body>
<div class="lock-card">
  <div class="lock-logo"><img src="/logo.png" alt="HawazinTime"></div>
  <h2>HawazinTime</h2>
  <div class="note">سجّل الدخول للوصول إلى لوحة السيرفر</div>
  <input id="u" placeholder="اسم المستخدم" autocomplete="username">
  <input id="p" type="password" placeholder="كلمة المرور" autocomplete="current-password">
  <div class="lock-err" id="er"></div>
  <button class="btn" id="go">تسجيل الدخول</button>
</div>
<script>
const $=s=>document.querySelector(s);
async function submit(){
  $('#er').textContent='';
  const r=await fetch('/panel/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:$('#u').value.trim(),password:$('#p').value})});
  const j=await r.json().catch(()=>({}));
  if(!j.ok){$('#er').textContent=j.error||'اسم المستخدم أو كلمة المرور غير صحيحة';return;}
  location.reload();
}
$('#go').onclick=submit;
$('#p').onkeydown=e=>{if(e.key==='Enter')submit();};
$('#u').focus();
</script>
</body>
</html>`;
}

const panelSessions = new Map(); // sid -> { user, exp }
const panelAttempts = new Map(); // ip -> { count, lockUntil }

function getClientIp(req) {
  return String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
}
function parseCookies(req) {
  const out = {};
  const raw = String(req.headers.cookie || '');
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}
function timingSafeEqStr(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
function getPanelSession(req) {
  const sid = parseCookies(req).hz_panel_sid || '';
  if (!sid) return null;
  const s = panelSessions.get(sid);
  if (!s || s.exp < Date.now()) { panelSessions.delete(sid); return null; }
  return { sid, ...s };
}
function sendHtml(res, status, html) {
  if (res.writableEnded) return;
  const buf = Buffer.from(html, 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer'
  });
  res.end(buf);
}

const PANEL_HTML = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>HawazinTime — لوحة السيرفر</title>
<style>
:root{--bg:#f5f3ff;--card:#ffffff;--ink:#1e1b4b;--mut:#64748b;--line:#e2e8f0;--g:#7c3aed;--ok:#16a34a;--red:#dc2626;--amb:#d97706}
@media(prefers-color-scheme:dark){:root{--bg:#0b0816;--card:#151026;--ink:#f8fafc;--mut:#94a3b8;--line:#2a2244;--g:#8b5cf6}}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,'Segoe UI',Tahoma,sans-serif;background:var(--bg);color:var(--ink)}
.top{background:linear-gradient(135deg,#6d28d9,#9333ea);color:#fff;padding:14px 22px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.wrap{max-width:1100px;margin:22px auto;padding:0 16px;display:grid;gap:16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:18px;box-shadow:0 4px 20px rgba(0,0,0,.05)}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px}
.kpi{padding:14px;border-radius:14px;background:var(--card);border:1px solid var(--line)}.kpi b{font-size:26px;display:block}.kpi span{color:var(--mut);font-size:13px}
.btn{background:var(--g);color:#fff;border:0;border-radius:10px;padding:8px 14px;font-weight:700;cursor:pointer;font-size:13.5px}
.btn.sm{padding:5px 10px;font-size:12.5px}.btn.ghost{background:transparent;color:var(--ink);border:1px solid var(--line)}.btn.ok{background:var(--ok)}.btn.red{background:var(--red)}
input,select{background:var(--card);color:var(--ink);border:1px solid var(--line);border-radius:10px;padding:9px 12px;font-size:14px;width:100%}
table{width:100%;border-collapse:collapse;font-size:13.5px}th,td{padding:9px 10px;border-bottom:1px solid var(--line);text-align:right}th{color:var(--mut);font-weight:700}
.badge{display:inline-block;padding:3px 9px;border-radius:999px;font-size:12px;font-weight:700}
.b-ok{background:rgba(22,163,74,.14);color:var(--ok)}.b-red{background:rgba(220,38,38,.14);color:var(--red)}.b-amb{background:rgba(217,119,6,.15);color:var(--amb)}
.login-box{max-width:380px;margin:10vh auto;display:grid;gap:12px;text-align:center}
.err{color:var(--red);font-size:13px;font-weight:700;min-height:18px}
</style>
</head>
<body>
<div id="app"></div>
<script>
const $=s=>document.querySelector(s);
let ST=null, Q='';
const esc=s=>String(s||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function today(){const d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');}
async function api(p,b){const r=await fetch(p,b?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)}:{});return r.json();}
function renderLogin(err=''){
  $('#app').innerHTML='<div class="card login-box"><h2 style="margin:0">HawazinTime Server Panel</h2><div style="color:var(--mut);font-size:13.5px">سجّل الدخول للوصول إلى لوحة السيرفر السحابية</div><input id="u" placeholder="اسم المستخدم" autocomplete="username"><input id="p" type="password" placeholder="كلمة المرور" autocomplete="current-password"><div class="err" id="er">'+esc(err)+'</div><button class="btn" id="go">تسجيل الدخول</button></div>';
  const submit=async()=>{const r=await api('/panel/api/login',{username:$('#u').value.trim(),password:$('#p').value});if(!r.ok){$('#er').textContent=r.error||'بيانات غير صحيحة';return;}load();};
  $('#go').onclick=submit;$('#p').onkeydown=e=>{if(e.key==='Enter')submit();};$('#u').focus();
}
function renderPanel(){
  const d=ST.db, t=today(), depts=new Map((d.departments||[]).map(x=>[x.id,x.name]));
  const man=d.manualAtt||{};
  let pres=0, abs=0;
  const rows=(d.students||[]).map(s=>{
    const m=man[s.id+'|'+t];
    const st=m?m.status:'pending';
    if(st==='present')pres++; else if(st==='absent')abs++;
    return {...s, deptName:depts.get(s.dept)||'-', st};
  }).filter(s=>!Q || (s.name+' '+s.id+' '+s.deptName).toLowerCase().includes(Q.toLowerCase()));
  $('#app').innerHTML='<div class="top"><div><b>HawazinTime — لوحة السيرفر (HawazinServer)</b></div><div style="display:flex;gap:8px;align-items:center"><button class="btn sm ghost" style="color:#fff;border-color:rgba(255,255,255,.35)" id="ref">تحديث</button><button class="btn sm red" id="out">خروج</button></div></div>'+
  '<div class="wrap"><div class="kpis"><div class="kpi"><b>'+(d.students||[]).length+'</b><span>إجمالي الطلاب</span></div><div class="kpi"><b style="color:var(--ok)">'+pres+'</b><span>حاضر اليوم (يدوي)</span></div><div class="kpi"><b style="color:var(--red)">'+abs+'</b><span>غائب اليوم (يدوي)</span></div><div class="kpi"><b style="color:var(--g)">'+ST.onlinePeers+'</b><span>الأجهزة المتصلة بالشبكات</span></div></div>'+
  '<div class="card" style="display:grid;gap:12px"><div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><input id="sq" placeholder="بحث بالاسم أو الرقم..." value="'+esc(Q)+'" style="flex:1;min-width:200px"><input id="nid" placeholder="رقم الطالب" style="width:150px"><input id="nnm" placeholder="اسم الطالب" style="width:200px"><button class="btn" id="addSt">+ إضافة طالب</button></div>'+
  '<div style="overflow:auto"><table><thead><tr><th>رقم الطالب</th><th>الاسم</th><th>القسم</th><th>حالة اليوم ('+t+')</th><th>إجراء</th></tr></thead><tbody>'+
  (rows.length?rows.map(s=>'<tr><td>'+esc(s.id)+'</td><td><b>'+esc(s.name)+'</b></td><td>'+esc(s.deptName)+'</td><td>'+(s.st==='present'?'<span class="badge b-ok">حاضر</span>':s.st==='absent'?'<span class="badge b-red">غائب</span>':'<span class="badge b-amb">بالانتظار</span>')+'</td><td style="display:flex;gap:6px"><button class="btn sm ok" data-att="present" data-id="'+esc(s.id)+'">تحضير</button><button class="btn sm red" data-att="absent" data-id="'+esc(s.id)+'">تغييب</button><button class="btn sm ghost" data-del="'+esc(s.id)+'">حذف</button></td></tr>').join(''):'<tr><td colspan="5" style="text-align:center;color:var(--mut)">لا يوجد طلاب بعد</td></tr>')+
  '</tbody></table></div></div></div>';
  $('#ref').onclick=load;
  $('#out').onclick=async()=>{await api('/panel/api/logout',{});renderLogin();};
  $('#sq').oninput=e=>{Q=e.target.value;renderPanel();$('#sq').focus();};
  $('#addSt').onclick=async()=>{const id=$('#nid').value.trim(),name=$('#nnm').value.trim();if(!id||!name)return alert('أدخل الرقم والاسم');const r=await api('/panel/api/student/add',{id,name});if(!r.ok)alert(r.error||'خطأ');else load();};
  document.querySelectorAll('[data-att]').forEach(b=>b.onclick=async()=>{await api('/panel/api/manual-att',{id:b.dataset.id,day:t,status:b.dataset.att});load();});
  document.querySelectorAll('[data-del]').forEach(b=>b.onclick=async()=>{if(!confirm('حذف الطالب؟'))return;await api('/panel/api/student/delete',{id:b.dataset.del});load();});
}
async function load(){const r=await api('/panel/api/state');if(!r.ok)return renderLogin();ST=r;renderPanel();}
load();
</script>
</body>
</html>`;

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

function getAdmins(net) {
  if (Array.isArray(net.adminPeerIds) && net.adminPeerIds.length) return net.adminPeerIds;
  const arr = [];
  if (net.ownerPeerId) arr.push(net.ownerPeerId);
  else if (net.hostId) arr.push(net.hostId);
  net.adminPeerIds = arr;
  return arr;
}

function isAdminOf(net, peerId) {
  return getAdmins(net).includes(peerId);
}

// Migrate legacy networks to adminPeerIds
for (const net of Object.values(store.networks)) {
  if (!Array.isArray(net.members)) net.members = [];
  getAdmins(net);
}

// ---------- Built-in Headless Server DB (HawazinServer) ----------
function defaultServerDb() {
  return {
    devices: [],
    areas: [{ id: 'a1', name: 'عام' }],
    departments: [{ id: 'd1', name: 'عام' }],
    shifts: [{
      id: 's1', name: 'الصباحي', prep: '05:00', lateFrom: '07:00', lateTo: '09:00',
      start: '07:00', end: '13:00', grace: 0, earlyLeave: 0
    }],
    students: [],
    punches: [],
    manualAtt: {},
    logs: [],
    smsLogs: [],
    settings: {
      weekend: [5, 6],
      holidays: [],
      defaultShift: 's1',
      minGap: 20,
      autoSyncSec: 60,
      absenceEnabled: true,
      admsPort: ADMS_PORT,
      customShiftPresets: [],
      license: { active: true, expiresAt: Date.now() + 3650 * 86400000 }
    }
  };
}

function loadServerDb() {
  try {
    const raw = fs.readFileSync(SERVER_DB_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.students)) return parsed;
  } catch {}
  const fresh = defaultServerDb();
  fs.writeFileSync(SERVER_DB_FILE, JSON.stringify(fresh, null, 2), 'utf8');
  return fresh;
}

let serverDb = loadServerDb();
let serverBootId = randHex(4);
let serverRev = 1;

function saveServerDb() {
  serverRev += 1;
  const tmp = SERVER_DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(serverDb, null, 2), 'utf8');
  fs.renameSync(tmp, SERVER_DB_FILE);
}

function applyServerDbPatch(cur, patch) {
  if (!patch || typeof patch !== 'object') return;
  if (patch._patch === 2) {
    if (Array.isArray(patch.students_upsert)) {
      const byId = new Map((cur.students || []).map(s => [String(s.id), s]));
      for (const s of patch.students_upsert) byId.set(String(s.id), s);
      cur.students = [...byId.values()];
    }
    if (Array.isArray(patch.students_delete) && patch.students_delete.length) {
      const del = new Set(patch.students_delete.map(String));
      cur.students = (cur.students || []).filter(s => !del.has(String(s.id)));
    }
    if (Array.isArray(patch.punches_add) && patch.punches_add.length) {
      const seen = new Set((cur.punches || []).map(p => `${p[0]}|${p[1]}`));
      for (const p of patch.punches_add) {
        const k = `${p[0]}|${p[1]}`;
        if (!seen.has(k)) { seen.add(k); cur.punches.push(p); }
      }
    }
    if (Array.isArray(patch.punches_delete) && patch.punches_delete.length) {
      const del = new Set(patch.punches_delete.map(p => `${p[0]}|${p[1]}`));
      cur.punches = (cur.punches || []).filter(p => !del.has(`${p[0]}|${p[1]}`));
    }
    if (patch.manualAtt_set && typeof patch.manualAtt_set === 'object') {
      if (!cur.manualAtt) cur.manualAtt = {};
      Object.assign(cur.manualAtt, patch.manualAtt_set);
    }
    if (Array.isArray(patch.manualAtt_del) && cur.manualAtt) {
      for (const k of patch.manualAtt_del) delete cur.manualAtt[k];
    }
    for (const k of ['devices', 'areas', 'departments', 'shifts', 'logs', 'smsLogs']) {
      if (Array.isArray(patch[k])) cur[k] = patch[k];
    }
    if (patch.settings && typeof patch.settings === 'object') {
      cur.settings = Object.assign({}, cur.settings || {}, patch.settings);
    }
  } else {
    for (const k of ['devices', 'areas', 'departments', 'shifts', 'students', 'punches', 'logs', 'smsLogs']) {
      if (Array.isArray(patch[k])) cur[k] = patch[k];
    }
    if (patch.manualAtt && typeof patch.manualAtt === 'object') cur.manualAtt = patch.manualAtt;
    if (patch.settings && typeof patch.settings === 'object') {
      cur.settings = Object.assign({}, cur.settings || {}, patch.settings);
    }
  }
  // Ensure server license stays valid
  if (!cur.settings) cur.settings = {};
  cur.settings.license = { active: true, expiresAt: Date.now() + 3650 * 86400000 };
}

function getServerLanIps() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const [name, list] of Object.entries(ifaces)) {
    for (const info of (list || [])) {
      if (info.family === 'IPv4' && !info.internal) {
        out.push({ name, ip: info.address, mask: info.netmask || '' });
      }
    }
  }
  return out;
}

// ---------- Built-in ZKTeco ADMS Server (Ubuntu Headless) ----------
const admsDevices = new Map(); // sn -> { sn, ip, lastSeen, state, cmdQueue: [{ id, cmd, desc }] }
let admsCmdSeq = 1;
const admsCmdLog = [];

function getAdmsStatusPayload() {
  const now = Date.now();
  const lan = getServerLanIps();
  const primaryIp = (lan[0] && lan[0].ip) || '127.0.0.1';
  const devices = [];
  let totalPending = 0;
  for (const [sn, d] of admsDevices.entries()) {
    const online = now - d.lastSeen < 120000;
    totalPending += d.cmdQueue.length;
    devices.push({
      sn, ip: d.ip || '', lastSeen: d.lastSeen,
      state: online ? 'online' : 'offline',
      pending: d.cmdQueue.length
    });
  }
  return {
    running: true,
    ip: primaryIp,
    ips: lan.map(x => x.ip),
    port: ADMS_PORT,
    devices,
    totalPending,
    totalDone: admsCmdLog.length,
    paused: false,
    pullActive: false,
    queue: [],
    cmdLog: admsCmdLog.slice(0, 100)
  };
}

function queueAdmsCmd(sn, cmd, desc) {
  let d = admsDevices.get(sn);
  if (!d) { d = { sn, ip: '', lastSeen: 0, cmdQueue: [] }; admsDevices.set(sn, d); }
  const id = admsCmdSeq++;
  d.cmdQueue.push({ id, cmd, desc: desc || cmd });
  return id;
}

function readRawText(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', ch => {
      total += ch.length;
      if (total > MAX_BODY_BYTES) { reject(new Error('TOO_LARGE')); req.destroy(); return; }
      chunks.push(ch);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendPlain(res, status, text) {
  if (res.writableEnded) return;
  const buf = Buffer.from(String(text || ''), 'utf8');
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': buf.length });
  res.end(buf);
}

function ensureAdmsDeviceInDb(sn, ip) {
  if (!sn) return null;
  let d = admsDevices.get(sn);
  if (!d) { d = { sn, ip: ip || '', lastSeen: Date.now(), cmdQueue: [] }; admsDevices.set(sn, d); }
  d.lastSeen = Date.now();
  if (ip) d.ip = ip;
  if (!Array.isArray(serverDb.devices)) serverDb.devices = [];
  let dev = serverDb.devices.find(x => String(x.sn || '').toUpperCase() === sn.toUpperCase());
  if (!dev) {
    dev = { id: 'dev-' + sn, name: sn, ip: ip || '', port: 4370, sn, area: 'عام', status: 'online', lastLogTs: 0, userCount: 0, logCount: 0 };
    serverDb.devices.push(dev);
    saveServerDb();
  } else if (ip && dev.ip !== ip) {
    dev.ip = ip;
    dev.status = 'online';
    saveServerDb();
  }
  return dev;
}

async function handleAdmsHttp(req, res) {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname.toLowerCase();
  const m = req.method || 'GET';
  const sn = String(url.searchParams.get('SN') || url.searchParams.get('sn') || '').trim();
  const ip = getClientIp(req).replace(/^::ffff:/, '');

  if (p === '/iclock/cdata' && m === 'GET') {
    ensureAdmsDeviceInDb(sn, ip);
    const tz = Number((serverDb.settings && serverDb.settings.admsTz) ?? 3);
    const cfg = [
      `GET OPTION FROM: ${sn}`,
      'ATTLOGStamp=0',
      'OPERLOGStamp=0',
      'ATTPHOTOStamp=0',
      'ErrorDelay=30',
      'Delay=10',
      'TransTimes=00:00;14:05',
      'TransInterval=1',
      'TransFlag=TransData AttLog\tOpLog\tAttPhoto\tEnrollUser\tChgUser\tEnrollFP\tChgFP\tFACE',
      `TimeZone=${tz}`,
      'Realtime=1',
      'Encrypt=None',
      ''
    ].join('\n');
    return sendPlain(res, 200, cfg);
  }

  if (p === '/iclock/cdata' && m === 'POST') {
    const dev = ensureAdmsDeviceInDb(sn, ip);
    const table = String(url.searchParams.get('table') || '').toUpperCase();
    const raw = await readRawText(req);
    const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    let added = 0;

    if (table === 'ATTLOG') {
      if (!Array.isArray(serverDb.punches)) serverDb.punches = [];
      const seen = new Set(serverDb.punches.map(x => `${x[0]}|${x[1]}`));
      const devId = dev ? dev.id : sn;
      for (const line of lines) {
        const parts = line.split('\t');
        if (parts.length < 2) continue;
        const pin = String(parts[0] || '').trim();
        const dtStr = String(parts[1] || '').trim();
        const tm = new Date(dtStr.replace(' ', 'T') + '+03:00').getTime();
        if (!pin || !Number.isFinite(tm)) continue;
        const k = `${pin}|${tm}`;
        if (!seen.has(k)) {
          seen.add(k);
          serverDb.punches.push([pin, tm, devId]);
          added++;
        }
      }
      if (added > 0) {
        if (dev) { dev.logCount = (dev.logCount || 0) + added; dev.lastLogTs = Date.now(); }
        saveServerDb();
      }
      return sendPlain(res, 200, `OK: ${lines.length}`);
    }

    if (table === 'OPERLOG') {
      if (!Array.isArray(serverDb.students)) serverDb.students = [];
      const byId = new Map(serverDb.students.map(s => [String(s.id), s]));
      const defDept = (serverDb.departments && serverDb.departments[0] && serverDb.departments[0].id) || 'd1';
      let changed = false;
      for (const line of lines) {
        if (line.startsWith('USER ')) {
          const pinM = /PIN=([^\t\s]+)/.exec(line);
          const nameM = /Name=([^\t]+)/.exec(line);
          if (pinM) {
            const id = pinM[1].trim();
            const nm = nameM ? nameM[1].trim() : id;
            const ex = byId.get(id);
            if (!ex) {
              const ns = { id, name: nm || id, dept: defDept, shift: '', phone: '', onDevice: true, fromDevice: true };
              serverDb.students.push(ns); byId.set(id, ns); changed = true;
            } else {
              if (!ex.onDevice) { ex.onDevice = true; changed = true; }
            }
          }
        }
      }
      if (changed) saveServerDb();
      return sendPlain(res, 200, `OK: ${lines.length}`);
    }

    return sendPlain(res, 200, 'OK');
  }

  if (p === '/iclock/getrequest' && m === 'GET') {
    ensureAdmsDeviceInDb(sn, ip);
    const d = admsDevices.get(sn);
    if (d && d.cmdQueue.length) {
      const item = d.cmdQueue.shift();
      admsCmdLog.unshift({ ts: Date.now(), sn, id: item.id, desc: item.desc, status: 'sent' });
      if (admsCmdLog.length > 200) admsCmdLog.length = 200;
      return sendPlain(res, 200, `C:${item.id}:${item.cmd}\n`);
    }
    return sendPlain(res, 200, 'OK');
  }

  if (p === '/iclock/devicecmd' && m === 'POST') {
    ensureAdmsDeviceInDb(sn, ip);
    await readRawText(req);
    return sendPlain(res, 200, 'OK');
  }

  return sendPlain(res, 200, 'OK');
}

function handleHeadlessServerReq(endpoint, payload, clientVersion) {
  const revTag = `${serverBootId}:${serverRev}`;
  if (endpoint === 'info') {
    return {
      status: 200,
      data: { ok: true, hostName: HEADLESS_PEER_NAME, hostVersion: clientVersion || '2.0.20' }
    };
  }
  if (endpoint === 'rev') {
    return { status: 200, data: { ok: true, rev: revTag } };
  }
  if (endpoint === 'db_get') {
    return { status: 200, data: { ok: true, rev: revTag, db: serverDb } };
  }
  if (endpoint === 'db_post') {
    applyServerDbPatch(serverDb, payload);
    saveServerDb();
    return { status: 200, data: { ok: true, rev: `${serverBootId}:${serverRev}` } };
  }
  if (endpoint === 'adms_status') {
    return { status: 200, data: getAdmsStatusPayload() };
  }
  if (endpoint === 'adms_action') {
    const act = String((payload && payload.action) || '');
    const pl = (payload && payload.payload) || {};
    if (act === 'reboot' && pl.sn) { queueAdmsCmd(pl.sn, 'REBOOT', 'إعادة تشغيل الجهاز'); return { status: 200, data: { ok: true } }; }
    if (act === 'pullFromDevices') {
      let c = 0;
      for (const sn of admsDevices.keys()) { queueAdmsCmd(sn, 'CHECK', 'تحديث وسحب البيانات'); c++; }
      return { status: 200, data: { ok: true, count: c, queued: c } };
    }
    return { status: 200, data: { ok: true } };
  }
  if (endpoint === 'remote_update') {
    return { status: 200, data: { ok: true, message: 'السيرفر محدّث تلقائياً' } };
  }
  return { status: 404, data: { ok: false, error: 'Unknown endpoint' } };
}

function ensureHeadlessNetwork() {
  const key = normNetName(HEADLESS_NET_NAME);
  let net = Object.values(store.networks).find(n => n.key === key);
  if (!net) {
    const id = 'hawazin-server-net';
    const { salt, hash } = hashPassword(HEADLESS_NET_PASS);
    net = {
      id,
      key,
      name: HEADLESS_NET_NAME,
      salt,
      passHash: hash,
      ownerPeerId: HEADLESS_PEER_ID,
      adminPeerIds: [HEADLESS_PEER_ID],
      hostId: HEADLESS_PEER_ID,
      hostName: HEADLESS_PEER_NAME,
      hostVersion: 'server',
      hostSecret: randHex(24),
      clients: [],
      members: [],
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    store.networks[id] = net;
  }
  if (!Array.isArray(net.members)) net.members = [];
  if (!net.members.some(m => m.peerId === HEADLESS_PEER_ID)) {
    net.members.unshift({
      peerId: HEADLESS_PEER_ID,
      name: HEADLESS_PEER_NAME,
      token: randHex(24),
      version: 'Server',
      isServer: true,
      joinedAt: Date.now(),
      lastSeenAt: Date.now(),
      pingMs: 1
    });
  }
  const admins = getAdmins(net);
  if (!admins.includes(HEADLESS_PEER_ID)) admins.push(HEADLESS_PEER_ID);
  saveStore();
}
ensureHeadlessNetwork();

// ---------- Live In-Memory Relay Queues ----------
const liveHosts = new Map();
const livePeers = new Map();
const pendingClientReqs = new Map();
// targetKey (`netId:targetPeerId`) -> Map<viewerPeerId, lastReqMs>
const activeViewers = new Map();

function recordViewer(netId, targetPeerId, viewerPeerId) {
  const k = `${netId}:${targetPeerId}`;
  let m = activeViewers.get(k);
  if (!m) { m = new Map(); activeViewers.set(k, m); }
  m.set(viewerPeerId, Date.now());
}

function isViewingMe(netId, myPeerId, otherPeerId) {
  const m = activeViewers.get(`${netId}:${myPeerId}`);
  if (!m) return false;
  const ts = m.get(otherPeerId) || 0;
  return Date.now() - ts < 20000;
}

function getLive(networkId) {
  let l = liveHosts.get(networkId);
  if (!l) { l = { pollRes: null, pollTimer: null, queue: [], hostSeenAt: 0 }; liveHosts.set(networkId, l); }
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
  if (!l) { l = { pollRes: null, pollTimer: null, queue: [], seenAt: 0, pingMs: 0 }; livePeers.set(k, l); }
  return l;
}

function isPeerOnline(netId, peerId) {
  if (peerId === HEADLESS_PEER_ID) return true;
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
      if (total > MAX_BODY_BYTES) { reject(new Error('PAYLOAD_TOO_LARGE')); req.destroy(); return; }
      chunks.push(ch);
    });
    req.on('end', () => {
      try {
        const txt = Buffer.concat(chunks).toString('utf8');
        resolve(txt ? JSON.parse(txt) : {});
      } catch { reject(new Error('INVALID_JSON')); }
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
  const admins = getAdmins(net);
  return members.map(m => {
    const lp = livePeers.get(peerKey(net.id, m.peerId));
    const online = isPeerOnline(net.id, m.peerId);
    return {
      peerId: m.peerId,
      name: m.name || 'جهاز',
      version: m.version || '',
      isServer: Boolean(m.isServer || m.peerId === HEADLESS_PEER_ID),
      online,
      isAdmin: admins.includes(m.peerId),
      isSelf: m.peerId === myPeerId,
      connectedToMe: m.peerId !== myPeerId && isViewingMe(net.id, myPeerId, m.peerId),
      pingMs: online ? (m.peerId === HEADLESS_PEER_ID ? 1 : ((lp && lp.pingMs) ? lp.pingMs : (m.pingMs || 1))) : 0,
      lastSeenAt: (lp && lp.seenAt) || m.lastSeenAt || m.joinedAt || 0
    };
  }).sort((a, b) => {
    if (a.isServer !== b.isServer) return a.isServer ? -1 : 1;
    if (a.online !== b.online) return a.online ? -1 : 1;
    return String(a.name || '').localeCompare(String(b.name || ''), 'ar');
  });
}

// ---------- Request Router ----------
const server = http.createServer(async (req, res) => {
  const hostHdr = String(req.headers.host || 'localhost').toLowerCase();
  const isPanelHost = hostHdr.startsWith('panel.');
  const url = new URL(req.url || '/', `http://${hostHdr}`);
  const p = url.pathname;
  const m = req.method || 'GET';

  try {
    // ZKTeco ADMS endpoints (work on both main HTTP port & dedicated LAN ADMS port!)
    if (p.toLowerCase().startsWith('/iclock/')) {
      return await handleAdmsHttp(req, res);
    }

    // ==================== SECURE WEB PANEL (panel.hawazintime.men) ====================
    if ((isPanelHost && m === 'GET' && p === '/') || (m === 'GET' && (p === '/panel' || p === '/panel/'))) {
      const sess = getPanelSession(req);
      const uiDir = resolveWebUiDir();
      if (!sess) return sendHtml(res, 200, uiDir ? renderPanelLoginHtml() : PANEL_HTML);
      if (uiDir) {
        let html = fs.readFileSync(path.join(uiDir, 'index.html'), 'utf8');
        html = html.replace(
          /<script\s+src="tauri-bridge\.js"><\/script>/i,
          '<script src="https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js"></script>\n<script src="/web-bridge.js"></script>'
        );
        return sendHtml(res, 200, html);
      }
      return sendHtml(res, 200, PANEL_HTML);
    }

    if (m === 'GET' && p === '/web-bridge.js') {
      if (!getPanelSession(req)) return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      return sendStaticFile(res, path.join(__dirname, 'web-bridge.js'));
    }

    if (isPanelHost && m === 'GET' && p === '/logo.png') {
      const uiDir = resolveWebUiDir();
      if (uiDir && fs.existsSync(path.join(uiDir, 'logo.png'))) {
        return sendStaticFile(res, path.join(uiDir, 'logo.png'));
      }
    }

    if (isPanelHost && m === 'GET' && !p.startsWith('/api/') && !p.startsWith('/panel/api/') && p !== '/health') {
      if (!getPanelSession(req)) return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      const uiDir = resolveWebUiDir();
      if (uiDir) {
        const cleanRel = decodeURIComponent(p).replace(/^\/+/, '');
        const full = path.resolve(uiDir, cleanRel);
        if (full.startsWith(path.resolve(uiDir) + path.sep) && fs.existsSync(full) && fs.statSync(full).isFile()) {
          return sendStaticFile(res, full);
        }
      }
    }

    if (m === 'POST' && p === '/panel/api/login') {
      const ip = getClientIp(req);
      const rec = panelAttempts.get(ip) || { count: 0, lockUntil: 0 };
      if (rec.lockUntil > Date.now()) {
        const mins = Math.ceil((rec.lockUntil - Date.now()) / 60000);
        return sendJson(res, 429, { ok: false, error: `تم قفل الدخول مؤقتاً بسبب محاولات خاطئة — حاول بعد ${mins} دقيقة` });
      }
      const body = await readBody(req);
      const okUser = timingSafeEqStr(String(body.username || '').trim(), PANEL_USER);
      const okPass = timingSafeEqStr(String(body.password || ''), PANEL_PASS);
      if (!okUser || !okPass) {
        rec.count += 1;
        if (rec.count >= 5) { rec.lockUntil = Date.now() + 15 * 60 * 1000; rec.count = 0; }
        panelAttempts.set(ip, rec);
        return sendJson(res, 401, { ok: false, error: 'اسم المستخدم أو كلمة المرور غير صحيحة' });
      }
      panelAttempts.delete(ip);
      const sid = randHex(32);
      panelSessions.set(sid, { user: PANEL_USER, exp: Date.now() + 12 * 3600 * 1000 });
      const isHttps = String(req.headers['x-forwarded-proto'] || '').includes('https') || Boolean(req.headers['cf-ray']);
      const cookie = `hz_panel_sid=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${isHttps ? '; Secure' : ''}`;
      const buf = Buffer.from(JSON.stringify({ ok: true }), 'utf8');
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': buf.length,
        'Set-Cookie': cookie,
        'Cache-Control': 'no-store'
      });
      return res.end(buf);
    }

    if (m === 'POST' && p === '/panel/api/logout') {
      const sess = getPanelSession(req);
      if (sess) panelSessions.delete(sess.sid);
      const buf = Buffer.from(JSON.stringify({ ok: true }), 'utf8');
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': buf.length,
        'Set-Cookie': 'hz_panel_sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0',
        'Cache-Control': 'no-store'
      });
      return res.end(buf);
    }

    if (p.startsWith('/panel/api/')) {
      const sess = getPanelSession(req);
      if (!sess) return sendJson(res, 401, { ok: false, error: 'يجب تسجيل الدخول أولاً' });

      if (m === 'GET' && p === '/panel/api/rev') {
        return sendJson(res, 200, { ok: true, rev: `${serverBootId}:${serverRev}` });
      }
      if (m === 'GET' && p === '/panel/api/db') {
        if (!serverDb.settings) serverDb.settings = {};
        serverDb.settings.admsPort = ADMS_PORT;
        return sendJson(res, 200, { ok: true, rev: `${serverBootId}:${serverRev}`, db: serverDb });
      }
      if (m === 'POST' && p === '/panel/api/db') {
        const body = await readBody(req);
        applyServerDbPatch(serverDb, body);
        saveServerDb();
        return sendJson(res, 200, { ok: true, rev: `${serverBootId}:${serverRev}` });
      }
      if (m === 'GET' && p === '/panel/api/adms-status') {
        return sendJson(res, 200, getAdmsStatusPayload());
      }
      if (m === 'GET' && p === '/panel/api/net-info') {
        const lan = getServerLanIps();
        const primary = lan[0] || { name: 'eth0', ip: '127.0.0.1', mask: '' };
        return sendJson(res, 200, {
          ok: true,
          adapter: primary.name,
          ip: primary.ip,
          mask: primary.mask,
          gateway: '-',
          interfaces: lan,
          admsPort: ADMS_PORT
        });
      }
      if (m === 'POST' && p === '/panel/api/adms/reboot') {
        const body = await readBody(req);
        if (body.sn) queueAdmsCmd(String(body.sn), 'REBOOT', 'إعادة تشغيل الجهاز');
        return sendJson(res, 200, { ok: true });
      }
      if (m === 'POST' && p === '/panel/api/adms/push-users') {
        const body = await readBody(req);
        const users = Array.isArray(body.users) ? body.users : [];
        let queued = 0;
        for (const sn of admsDevices.keys()) {
          for (const u of users) {
            queueAdmsCmd(sn, `DATA UPDATE USERINFO PIN=${u.id}\tName=${u.name || u.id}\tPri=${u.isAdmin ? 14 : 0}`, `رفع الطالب ${u.name || u.id}`);
            queued++;
          }
        }
        return sendJson(res, 200, { ok: true, count: admsDevices.size, queued });
      }
      if (m === 'POST' && p === '/panel/api/adms/pull') {
        let c = 0;
        for (const sn of admsDevices.keys()) { queueAdmsCmd(sn, 'CHECK', 'سحب البيانات'); c++; }
        return sendJson(res, 200, { ok: true, count: c, queued: c });
      }
      if (m === 'GET' && p === '/panel/api/share-status') {
        const net = Object.values(store.networks).find(n => n.key === normNetName(HEADLESS_NET_NAME));
        const mems = net ? formatMembers(net, HEADLESS_PEER_ID) : [];
        return sendJson(res, 200, {
          hostName: HEADLESS_PEER_NAME,
          ips: ['sync.hawazintime.men'],
          connectMode: { enabled: false },
          relay: {
            mode: 'host',
            networkId: net ? net.id : '',
            networkName: HEADLESS_NET_NAME,
            overallState: 'connected',
            myPingMs: 1,
            networks: net ? [{
              id: net.id, name: net.name, enabled: true, connected: true, connecting: false,
              error: '', isAdmin: true, members: mems
            }] : []
          }
        });
      }
      if (m === 'GET' && p === '/panel/api/backups/list') {
        const files = fs.readdirSync(BACKUPS_DIR).filter(f => f.endsWith('.json')).sort().reverse();
        const list = files.map(name => {
          const fp = path.join(BACKUPS_DIR, name);
          const st = fs.statSync(fp);
          let students = 0, punches = 0;
          try {
            const d = JSON.parse(fs.readFileSync(fp, 'utf8'));
            students = Array.isArray(d.students) ? d.students.length : 0;
            punches = Array.isArray(d.punches) ? d.punches.length : 0;
          } catch {}
          return { name, mtime: st.mtimeMs, size: st.size, students, punches };
        });
        return sendJson(res, 200, { ok: true, list });
      }
      if (m === 'POST' && p === '/panel/api/backups/create') {
        const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const name = `HawazinServer-${ts}.json`;
        fs.writeFileSync(path.join(BACKUPS_DIR, name), JSON.stringify(serverDb), 'utf8');
        return sendJson(res, 200, { ok: true, name });
      }
      if (m === 'POST' && p === '/panel/api/backups/restore') {
        const body = await readBody(req);
        const name = path.basename(String(body.name || ''));
        const fp = path.join(BACKUPS_DIR, name);
        if (!name.endsWith('.json') || !fs.existsSync(fp)) return sendJson(res, 404, { ok: false, error: 'النسخة غير موجودة' });
        const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
        if (!Array.isArray(parsed.students)) return sendJson(res, 400, { ok: false, error: 'ملف غير صالح' });
        serverDb = parsed;
        if (!serverDb.settings) serverDb.settings = {};
        serverDb.settings.license = { active: true, expiresAt: Date.now() + 3650 * 86400000 };
        saveServerDb();
        return sendJson(res, 200, { ok: true, db: serverDb });
      }
      if (m === 'POST' && p === '/panel/api/sms/balance') {
        const body = await readBody(req);
        const base = String(body.apiBase || 'https://app.mobile.net.sa/api/v1').replace(/\/+$/, '');
        const tok = String(body.token || '').trim();
        if (!tok) return sendJson(res, 200, { ok: false, error: 'أدخل التوكن أولاً' });
        try {
          const r = await fetch(`${base}/get-balance`, { headers: { Authorization: `Bearer ${tok}`, Accept: 'application/json' } });
          const j = await r.json();
          const bal = j?.data?.balance ?? j?.balance ?? j?.points ?? null;
          return sendJson(res, 200, bal !== null ? { ok: true, balance: bal } : { ok: false, error: j?.message || 'تعذر جلب الرصيد' });
        } catch {
          return sendJson(res, 200, { ok: false, error: 'تعذر الاتصال بخادم مدار التقنية' });
        }
      }
      if (m === 'POST' && (p === '/panel/api/sms/send-custom' || p === '/panel/api/sms/send-batch')) {
        const body = await readBody(req);
        const sm = (serverDb && serverDb.settings && serverDb.settings.sms) || {};
        if (!sm.enabled || !sm.token || !sm.sender) {
          return sendJson(res, 200, { ok: false, error: 'فعّل رسائل SMS وأدخل التوكن واسم المرسل في الإعدادات أولاً' });
        }
        const base = String(sm.apiBase || 'https://app.mobile.net.sa/api/v1').replace(/\/+$/, '');
        const kind = String(body.kind || 'late');
        const list = Array.isArray(body.recipients) ? body.recipients : [];
        let sent = 0, failed = 0, skippedNoPhone = 0;
        if (!Array.isArray(serverDb.smsLogs)) serverDb.smsLogs = [];
        for (const rec of list) {
          const ph = String(rec.phone || '').trim();
          const msg = String(rec.message || '').trim();
          const nm = String(rec.name || '-');
          if (!ph) { skippedNoPhone++; continue; }
          try {
            const r = await fetch(`${base}/send`, {
              method: 'POST',
              headers: { Authorization: `Bearer ${sm.token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
              body: JSON.stringify({ number: ph, senderName: sm.sender, messageBody: msg, sendAtOption: 'Now' })
            });
            if (r.ok) {
              sent++;
              serverDb.smsLogs.unshift({ ts: Date.now(), kind, name: nm, phone: ph, message: msg, status: 'ok', error: '' });
            } else {
              failed++;
              const j = await r.json().catch(() => ({}));
              serverDb.smsLogs.unshift({ ts: Date.now(), kind, name: nm, phone: ph, message: msg, status: 'err', error: j?.message || `HTTP ${r.status}` });
            }
          } catch (e) {
            failed++;
            serverDb.smsLogs.unshift({ ts: Date.now(), kind, name: nm, phone: ph, message: msg, status: 'err', error: 'تعذر الاتصال' });
          }
        }
        if (serverDb.smsLogs.length > 300) serverDb.smsLogs.length = 300;
        saveServerDb();
        return sendJson(res, 200, { ok: sent > 0 || failed === 0, sent, failed, skippedNoPhone });
      }

      if (m === 'POST' && p === '/panel/api/sms/test') {
        const body = await readBody(req);
        const base = String(body.apiBase || 'https://app.mobile.net.sa/api/v1').replace(/\/+$/, '');
        const tok = String(body.token || '').trim();
        const sender = String(body.sender || '').trim();
        const phone = String(body.phone || '').trim();
        const message = String(body.message || '').trim();
        if (!tok || !sender || !phone || !message) return sendJson(res, 200, { ok: false, error: 'أكمل جميع الحقول' });
        try {
          const r = await fetch(`${base}/send`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ number: phone, senderName: sender, messageBody: message, sendAtOption: 'Now' })
          });
          const j = await r.json().catch(() => ({}));
          return sendJson(res, 200, r.ok ? { ok: true } : { ok: false, error: j?.message || 'فشل الإرسال' });
        } catch {
          return sendJson(res, 200, { ok: false, error: 'تعذر الاتصال بخادم مدار التقنية' });
        }
      }

      if (m === 'GET' && p === '/panel/api/state') {
        let onlinePeers = 0;
        for (const net of Object.values(store.networks)) {
          for (const mem of (net.members || [])) if (isPeerOnline(net.id, mem.peerId)) onlinePeers++;
        }
        return sendJson(res, 200, { ok: true, db: serverDb, onlinePeers, rev: serverRev });
      }
      if (m === 'POST' && p === '/panel/api/student/add') {
        const body = await readBody(req);
        const id = String(body.id || '').trim();
        const name = String(body.name || '').trim();
        if (!id || !name) return sendJson(res, 400, { ok: false, error: 'أدخل الرقم والاسم' });
        if (!Array.isArray(serverDb.students)) serverDb.students = [];
        const defDept = (serverDb.departments && serverDb.departments[0] && serverDb.departments[0].id) || 'd1';
        const ex = serverDb.students.find(s => String(s.id) === id);
        if (ex) ex.name = name;
        else serverDb.students.push({ id, name, dept: defDept, shift: '', phone: '' });
        saveServerDb();
        return sendJson(res, 200, { ok: true });
      }
      if (m === 'POST' && p === '/panel/api/student/delete') {
        const body = await readBody(req);
        const id = String(body.id || '').trim();
        serverDb.students = (serverDb.students || []).filter(s => String(s.id) !== id);
        saveServerDb();
        return sendJson(res, 200, { ok: true });
      }
      if (m === 'POST' && p === '/panel/api/manual-att') {
        const body = await readBody(req);
        const id = String(body.id || '').trim(), day = String(body.day || '').trim(), status = String(body.status || '');
        if (!id || !day) return sendJson(res, 400, { ok: false });
        if (!serverDb.manualAtt) serverDb.manualAtt = {};
        if (status === 'present' || status === 'absent') serverDb.manualAtt[`${id}|${day}`] = { status, at: Date.now() };
        else delete serverDb.manualAtt[`${id}|${day}`];
        saveServerDb();
        return sendJson(res, 200, { ok: true });
      }
      return sendJson(res, 404, { ok: false, error: 'Not found' });
    }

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
        version: '2.4.2',
        headlessServer: HEADLESS_NET_NAME,
        fullWebUi: Boolean(resolveWebUiDir()),
        networks: totalNets,
        onlinePeers,
        uptimeSec: Math.floor(process.uptime())
      });
    }

    if (m === 'GET' && p === '/api/v2/ping') {
      return sendJson(res, 200, { ok: true, t: Date.now() });
    }

    // ==================== V2 MESH NETWORKS ====================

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
        id, key, name, salt, passHash: hash,
        ownerPeerId: peerId,
        adminPeerIds: [peerId],
        hostId: peerId, hostName: peerName, hostVersion: version, hostSecret: randHex(24),
        clients: [],
        members: [{ peerId, name: peerName, token, version, joinedAt: Date.now(), lastSeenAt: Date.now(), pingMs: 0 }],
        createdAt: Date.now(), updatedAt: Date.now()
      };
      saveStore();
      return sendJson(res, 200, {
        ok: true, networkId: id, networkName: name, peerToken: token, isAdmin: true,
        members: formatMembers(store.networks[id], peerId)
      });
    }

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
        mem.name = peerName; mem.version = version; mem.lastSeenAt = Date.now();
      } else {
        mem = { peerId, name: peerName, token: randHex(24), version, joinedAt: Date.now(), lastSeenAt: Date.now(), pingMs: 0 };
        net.members.push(mem);
      }
      const admins = getAdmins(net);
      if (!admins.length) admins.push(peerId);
      net.updatedAt = Date.now();
      saveStore();

      return sendJson(res, 200, {
        ok: true, networkId: net.id, networkName: net.name, peerToken: mem.token,
        isAdmin: isAdminOf(net, peerId),
        members: formatMembers(net, peerId)
      });
    }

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
        adminPeerIds: getAdmins(net),
        myPeerId: member.peerId,
        isAdmin: isAdminOf(net, member.peerId),
        members: formatMembers(net, member.peerId)
      });
    }

    if (m === 'POST' && p === '/api/v2/network/leave') {
      const token = String(req.headers['x-peer-token'] || '');
      const found = findMemberByToken(token);
      if (!found) return sendJson(res, 200, { ok: true });
      const { net, member } = found;
      markPeerOffline(net.id, member.peerId);
      net.members = (net.members || []).filter(x => x.peerId !== member.peerId);
      net.adminPeerIds = getAdmins(net).filter(id => id !== member.peerId);
      if (!net.adminPeerIds.length && net.members.length) {
        net.adminPeerIds.push(net.members[0].peerId);
      }
      net.ownerPeerId = net.adminPeerIds[0] || '';
      net.updatedAt = Date.now();
      saveStore();
      return sendJson(res, 200, { ok: true });
    }

    if (m === 'POST' && p === '/api/v2/network/delete') {
      const token = String(req.headers['x-peer-token'] || '');
      const found = findMemberByToken(token);
      if (!found) return sendJson(res, 401, { ok: false, error: 'غير مصرح' });
      const { net, member } = found;
      if (net.key === normNetName(HEADLESS_NET_NAME)) {
        return sendJson(res, 403, { ok: false, error: 'لا يمكن حذف شبكة السيرفر الأساسية' });
      }
      if (!isAdminOf(net, member.peerId)) {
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

    // Co-Admin Grant (adds targetPeerId to adminPeerIds WITHOUT removing the granter!)
    if (m === 'POST' && (p === '/api/v2/network/grant-admin' || p === '/api/v2/network/transfer-admin')) {
      const token = String(req.headers['x-peer-token'] || '');
      const found = findMemberByToken(token);
      if (!found) return sendJson(res, 401, { ok: false, error: 'غير مصرح' });
      const { net, member } = found;
      if (!isAdminOf(net, member.peerId)) {
        return sendJson(res, 403, { ok: false, error: 'فقط مدير الشبكة يمكنه منح صلاحية الإدارة' });
      }
      const body = await readBody(req);
      const targetId = String(body.targetPeerId || '').trim();
      const target = (net.members || []).find(x => x.peerId === targetId);
      if (!target) return sendJson(res, 404, { ok: false, error: 'الجهاز غير موجود في الشبكة' });
      const admins = getAdmins(net);
      if (!admins.includes(target.peerId)) admins.push(target.peerId);
      net.adminPeerIds = admins;
      net.updatedAt = Date.now();
      saveStore();
      return sendJson(res, 200, {
        ok: true,
        adminPeerIds: admins,
        members: formatMembers(net, member.peerId)
      });
    }

    if (m === 'POST' && p === '/api/v2/network/kick') {
      const token = String(req.headers['x-peer-token'] || '');
      const found = findMemberByToken(token);
      if (!found) return sendJson(res, 401, { ok: false, error: 'غير مصرح' });
      const { net, member } = found;
      if (!isAdminOf(net, member.peerId)) {
        return sendJson(res, 403, { ok: false, error: 'فقط مدير الشبكة يمكنه إزالة الأجهزة' });
      }
      const body = await readBody(req);
      const targetId = String(body.targetPeerId || '').trim();
      if (!targetId || targetId === member.peerId || targetId === HEADLESS_PEER_ID) {
        return sendJson(res, 400, { ok: false, error: 'لا يمكن إزالة هذا الجهاز' });
      }
      markPeerOffline(net.id, targetId);
      livePeers.delete(peerKey(net.id, targetId));
      net.members = (net.members || []).filter(x => x.peerId !== targetId);
      net.adminPeerIds = getAdmins(net).filter(id => id !== targetId);
      net.updatedAt = Date.now();
      saveStore();
      return sendJson(res, 200, { ok: true, members: formatMembers(net, member.peerId) });
    }

    if (m === 'POST' && p === '/api/v2/peer/offline') {
      const token = String(req.headers['x-peer-token'] || '');
      const found = findMemberByToken(token);
      if (found) markPeerOffline(found.net.id, found.member.peerId);
      return sendJson(res, 200, { ok: true });
    }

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

    if (m === 'POST' && p === '/api/v2/peer/req') {
      const token = String(req.headers['x-peer-token'] || '');
      const found = findMemberByToken(token);
      if (!found) return sendJson(res, 401, { ok: false, error: 'انتهت صلاحية الاتصال بالشبكة' });
      const { net, member } = found;
      const body = await readBody(req);
      const targetPeerId = String(body.targetPeerId || '').trim();
      const endpoint = String(body.endpoint || '');
      const cVer = String(req.headers['x-app-version'] || '');

      // Headless built-in server peer handles requests directly on the Ubuntu server!
      if (targetPeerId === HEADLESS_PEER_ID) {
        const out = handleHeadlessServerReq(endpoint, body.payload !== undefined ? body.payload : null, cVer);
        return sendJson(res, out.status, out.data);
      }

      const target = (net.members || []).find(x => x.peerId === targetPeerId);
      if (!target) return sendJson(res, 404, { ok: false, error: 'الجهاز المستهدف غير موجود في الشبكة' });

      if (!isPeerOnline(net.id, targetPeerId)) {
        return sendJson(res, 503, { ok: false, error: 'الجهاز المستهدف غير متصل حالياً', hostOffline: true });
      }

      // Track active viewer for reverse-connect guard
      recordViewer(net.id, targetPeerId, member.peerId);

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
        endpoint,
        method: String(body.method || 'GET'),
        payload: body.payload !== undefined ? body.payload : null,
        clientId: member.peerId,
        clientName: member.name,
        clientVersion: cVer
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

    // ==================== V1 LEGACY ENDPOINTS ====================
    if (m === 'POST' && p === '/api/network/create') {
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      const key = normNetName(name);
      const password = String(body.password || '');
      const hostId = String(body.hostId || '').trim();
      const hostName = String(body.hostName || 'المضيف').trim();
      const hostVersion = String(body.hostVersion || '').trim();
      if (key.length < 3 || password.length < 3 || !hostId) {
        return sendJson(res, 400, { ok: false, error: 'اسم الشبكة وكلمة المرور مطلوبان' });
      }
      const existing = Object.values(store.networks).find(n => n.key === key);
      if (existing) {
        if (existing.hostId !== hostId && !verifyPassword(password, existing.salt, existing.passHash)) {
          return sendJson(res, 409, { ok: false, error: 'اسم الشبكة مستخدم بالفعل بكلمة مرور مختلفة' });
        }
        const { salt, hash } = hashPassword(password);
        existing.name = name; existing.salt = salt; existing.passHash = hash;
        existing.hostId = hostId; existing.hostName = hostName; existing.hostVersion = hostVersion;
        existing.updatedAt = Date.now();
        saveStore();
        return sendJson(res, 200, { ok: true, networkId: existing.id, name: existing.name, hostSecret: existing.hostSecret });
      }
      const id = randHex(12);
      const hostSecret = randHex(24);
      const { salt, hash } = hashPassword(password);
      store.networks[id] = {
        id, key, name, salt, passHash: hash, ownerPeerId: hostId, adminPeerIds: [hostId],
        hostId, hostName, hostVersion, hostSecret, clients: [], members: [], createdAt: Date.now(), updatedAt: Date.now()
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
      if (!verifyPassword(password, net.salt, net.passHash)) return sendJson(res, 401, { ok: false, error: 'كلمة مرور الشبكة غير صحيحة' });
      if (!clientId) return sendJson(res, 400, { ok: false, error: 'معرّف الجهاز مفقود' });
      const token = randHex(20);
      net.clients = (net.clients || []).filter(c => c.clientId !== clientId);
      net.clients.push({ clientId, clientName, token, joinedAt: Date.now() });
      saveStore();
      return sendJson(res, 200, {
        ok: true, networkId: net.id, networkName: net.name, hostName: net.hostName,
        hostVersion: net.hostVersion, hostOnline: isHostOnline(net.id), clientToken: token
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
      if (live.queue.length) { flushHostPoll(net.id); return; }
      live.pollTimer = setTimeout(() => {
        if (live.pollRes === res) { live.pollRes = null; live.pollTimer = null; sendJson(res, 200, { ok: true, hasRequest: false }); }
      }, POLL_TIMEOUT_MS);
      req.on('close', () => {
        if (live.pollRes === res) { live.pollRes = null; if (live.pollTimer) { clearTimeout(live.pollTimer); live.pollTimer = null; } }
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
      if (!isHostOnline(net.id)) return sendJson(res, 503, { ok: false, error: 'الجهاز الرئيسي غير متصل بالإنترنت حالياً', hostOffline: true });
      const body = await readBody(req);
      const reqId = randHex(12);
      const live = getLive(net.id);
      const timer = setTimeout(() => {
        if (pendingClientReqs.has(reqId)) { pendingClientReqs.delete(reqId); sendJson(res, 504, { ok: false, error: 'انتهت مهلة استجابة الجهاز الرئيسي', hostOffline: true }); }
      }, REQ_TIMEOUT_MS);
      pendingClientReqs.set(reqId, { res, timer, networkId: net.id });
      live.queue.push({
        reqId, endpoint: String(body.endpoint || ''), method: String(body.method || 'GET'),
        payload: body.payload !== undefined ? body.payload : null,
        clientId: client.clientId, clientName: client.clientName, clientVersion: String(req.headers['x-app-version'] || '')
      });
      flushHostPoll(net.id);
      req.on('close', () => { if (!res.writableEnded && pendingClientReqs.has(reqId)) { clearTimeout(timer); pendingClientReqs.delete(reqId); } });
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  } catch (err) {
    sendJson(res, 400, { ok: false, error: err && err.message ? err.message : 'Bad request' });
  }
});

server.listen(PORT, HOST, () => {
  const lan = getServerLanIps().map(x => x.ip).join(', ') || HOST;
  console.log(`[hawazin-relay v2.4.0] listening on http://${HOST}:${PORT} (LAN: ${lan}, headless: ${HEADLESS_NET_NAME})`);
});

// Dedicated LAN ADMS listener on 0.0.0.0:ADMS_PORT (default 8080) so ZKTeco devices on the same LAN connect directly!
if (ADMS_PORT > 0 && ADMS_PORT !== PORT) {
  const admsServer = http.createServer((req, res) => {
    handleAdmsHttp(req, res).catch(() => sendPlain(res, 500, 'ERROR'));
  });
  admsServer.on('error', err => console.warn(`[adms-lan] port ${ADMS_PORT} skipped: ${err.message}`));
  admsServer.listen(ADMS_PORT, '0.0.0.0', () => {
    console.log(`[hawazin-adms] ZKTeco ADMS listening on http://0.0.0.0:${ADMS_PORT}`);
  });
}
