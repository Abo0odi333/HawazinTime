const { app, BrowserWindow, ipcMain, dialog, Menu, shell, Tray, nativeImage, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const net = require('net');
const zlib = require('zlib');
const { spawn } = require('child_process');
const Logic = require('./renderer/logic.js');

const GITHUB_REPO = 'Abo0odi333/HawazinTime';
const DEFAULT_TG = {
  enabled: false,
  password: 'HA20ZN30',
  token: '',
  whitelist: [],
  autoReportEnabled: false,
  autoReportTime: '09:05',
  autoReportKind: 'all',
  lastAutoReportDate: ''
};
let mainWin = null, tray = null, isQuitting = false;

function showMainWindow() {
  if (!mainWin || mainWin.isDestroyed()) {
    createWindow();
    return;
  }
  const wasHidden = !mainWin.isVisible();
  if (mainWin.isMinimized()) mainWin.restore();
  if (wasHidden) {
    try { mainWin.webContents.send('app:replaySplash'); } catch {}
  }
  mainWin.show();
  try {
    mainWin.setAlwaysOnTop(true);
    mainWin.moveTop();
    app.focus({ steal: true });
    mainWin.focus();
    setTimeout(() => { try { if (mainWin && !mainWin.isDestroyed()) mainWin.setAlwaysOnTop(false); } catch {} }, 150);
  } catch { mainWin.focus(); }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) { app.quit(); }
else {
  app.on('second-instance', () => {
    showMainWindow();
  });
}

const dataDir = path.join(app.getPath('documents'), 'HawazinTime');
const dbFile = path.join(dataDir, 'db.json');
fs.mkdirSync(dataDir, { recursive: true });
// نقل البيانات القديمة (إن وجدت) من مكان البرنامج إلى المستندات
try {
  const old = path.join(process.env.PORTABLE_EXECUTABLE_DIR || '', 'HawazinTime-data', 'db.json');
  if (process.env.PORTABLE_EXECUTABLE_DIR && !fs.existsSync(dbFile) && fs.existsSync(old)) fs.copyFileSync(old, dbFile);
} catch {}

function ensureTray() {
  if (tray) return tray;
  const iconPath = path.join(__dirname, 'assets', 'icon.png');
  const img = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip('HawazinTime — نظام الحضور والانصراف');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'فتح HawazinTime', click: () => showMainWindow() },
    { type: 'separator' },
    { label: 'إغلاق نهائي', click: () => { isQuitting = true; app.quit(); } }
  ]));
  tray.on('click', () => showMainWindow());
  tray.on('double-click', () => showMainWindow());
  return tray;
}

function createWindow() {
  Menu.setApplicationMenu(null);
  mainWin = new BrowserWindow({
    width: 1400, height: 860, minWidth: 760, minHeight: 540,
    title: 'HawazinTime', backgroundColor: '#F6F2FA', autoHideMenuBar: true,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  mainWin.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  ensureTray();
  mainWin.on('close', e => {
    if (isQuitting) return;
    const db = readDbCached();
    const toTray = !db || !db.settings || db.settings.minimizeToTray !== false;
    if (toTray) {
      e.preventDefault();
      ensureTray();
      try { mainWin.webContents.send('app:lockOnClose'); } catch {}
      mainWin.hide();
    }
  });
}

function runDailyAutoBackup() {
  try {
    if (!fs.existsSync(dbFile)) return;
    const bdir = path.join(dataDir, 'backups');
    fs.mkdirSync(bdir, { recursive: true });
    const today = Logic.dayKey(Date.now());
    const dest = path.join(bdir, `HawazinTime-auto-${today}.json`);
    if (!fs.existsSync(dest)) fs.copyFileSync(dbFile, dest);
    const files = fs.readdirSync(bdir).filter(f => /^HawazinTime-auto-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
    while (files.length > 7) {
      const old = files.shift();
      try { fs.unlinkSync(path.join(bdir, old)); } catch {}
    }
  } catch {}
}

let lastKnownStudentCount = 0;
let dbFileRev = 0;
// إعدادات خاصة بكل جهاز أو بالجهاز الرئيسي فقط — ما تنتقل بين الأجهزة أبداً
const PROTECTED_SETTINGS = ['license', 'sharedClients', 'theme', 'lang', 'dashLayout', 'homeSide', 'appLock', 'timeFormat', 'perfMode'];
// آخر نسخ حمّلتها الواجهة (base) عشان نحسب فقط التعديلات الفعلية عند الحفظ وندمجها بدون مسح بيانات الآخرين
const dbSnapshots = new Map();
let dbLoadSeq = 0;
let lastRemoteLoad = null; // { key, loadId } — آخر نسخة حمّلناها من الجهاز الآخر (لطلب الفروقات فقط)
function rememberDbSnapshot(key, db, hostRev) {
  if (!db || typeof db !== 'object' || Array.isArray(db)) return db;
  const id = `${key}#${++dbLoadSeq}`;
  db._loadId = id;
  dbSnapshots.set(id, { key, db, rev: dbFileRev, hostRev: hostRev || '' });
  if (hostRev) lastRemoteLoad = { key, loadId: id };
  while (dbSnapshots.size > 4) dbSnapshots.delete(dbSnapshots.keys().next().value);
  return db;
}
// نسخة مقروءة فقط من آخر بيانات محفوظة — بدل ما نقرأ ونحلل ملف البيانات الكبير (مع الصور) عشرات المرات بالدقيقة
// ممنوع تعديل الكائن الراجع منها؛ للتعديل استخدم readDbFile() ثم writeDbFile()
let dbReadCache = null;
function readDbCached() {
  if (dbReadCache && dbReadCache.rev === dbFileRev) return dbReadCache.db;
  const db = readDbFile();
  dbReadCache = { rev: dbFileRev, db };
  return db;
}
// لقطات آخر نسخ محفوظة حسب رقم المراجعة، لإرسال الفروقات فقط للأجهزة المتصلة بدل الملف كامل
const dbRevSnaps = new Map();
function stripPrivateKeys(db) {
  if (db && typeof db === 'object') for (const k of Object.keys(db)) if (k.charAt(0) === '_') delete db[k];
  return db;
}
function readDbFile() {
  try {
    const db = fs.existsSync(dbFile) ? JSON.parse(fs.readFileSync(dbFile, 'utf8')) : null;
    if (db && Array.isArray(db.students)) lastKnownStudentCount = db.students.length;
    return db;
  } catch (e) {
    try {
      const db = JSON.parse(fs.readFileSync(dbFile + '.bak', 'utf8'));
      if (db && Array.isArray(db.students)) lastKnownStudentCount = db.students.length;
      return db;
    } catch { return null; }
  }
}
let lastBakCopyTs = 0;
function writeDbFile(db) {
  const tmp = `${dbFile}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(db, function (k, v) { return (this === db && k && k.charAt(0) === '_') ? undefined : v; }));
    const nowMs = Date.now();
    if (lastKnownStudentCount > 0 && fs.existsSync(dbFile) && (nowMs - lastBakCopyTs > 30000)) {
      lastBakCopyTs = nowMs;
      try { fs.copyFileSync(dbFile, dbFile + '.bak'); } catch {}
    }
    fs.renameSync(tmp, dbFile);
    dbFileRev++;
    if (db && Array.isArray(db.students)) lastKnownStudentCount = db.students.length;
  } catch (e) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
    throw e;
  }
  dbReadCache = { rev: dbFileRev, db };
  if (typeof broadcastShareDbChanged === 'function') broadcastShareDbChanged();
  if (typeof shareState !== 'undefined' && db && typeof db === 'object') {
    dbRevSnaps.set(shareState.rev, db);
    while (dbRevSnaps.size > 4) dbRevSnaps.delete(dbRevSnaps.keys().next().value);
    shareState.dbBodyCache = null;
  }
}

const SHARE_HTTP_PORT = 47821;
const SHARE_UDP_PORT = 47822;
const connectFile = path.join(dataDir, 'connect.json');
const crypto = require('crypto');
const dgram = require('dgram');

function readConnectCfg() {
  try {
    const c = JSON.parse(fs.readFileSync(connectFile, 'utf8'));
    if (!c.clientId) { c.clientId = crypto.randomBytes(8).toString('hex'); writeConnectCfg(c); }
    if (!Array.isArray(c.savedHosts)) c.savedHosts = [];
    if (!c.vnet || typeof c.vnet !== 'object') c.vnet = { enabled: false, panelOn: false, mode: 'host', name: '', secret: '', kicked: [], savedNetworks: [] };
    if (!Array.isArray(c.vnet.kicked)) c.vnet.kicked = [];
    if (!Array.isArray(c.vnet.savedNetworks)) c.vnet.savedNetworks = [];
    return c;
  } catch {
    const c = { enabled: false, hostIp: '', hostPort: SHARE_HTTP_PORT, hostName: '', token: '', clientId: crypto.randomBytes(8).toString('hex'), savedHosts: [], vnet: { enabled: false, panelOn: false, mode: 'host', name: '', secret: '', kicked: [], savedNetworks: [] } };
    writeConnectCfg(c);
    return c;
  }
}
function upsertSavedHost(c, host) {
  if (!c || !host || !host.hostIp || !host.token) return;
  if (!Array.isArray(c.savedHosts)) c.savedHosts = [];
  c.savedHosts = c.savedHosts.filter(h => h.hostIp !== host.hostIp);
  c.savedHosts.unshift({ hostIp: host.hostIp, hostPort: host.hostPort || SHARE_HTTP_PORT, hostName: host.hostName || host.hostIp, hostClientId: host.hostClientId || '', token: host.token, pairedAt: Date.now() });
}
function removeSavedHost(c, hostIp) {
  if (!c || !Array.isArray(c.savedHosts)) return;
  c.savedHosts = c.savedHosts.filter(h => h.hostIp !== hostIp);
}
function writeConnectCfg(cfg) {
  try { fs.writeFileSync(connectFile, JSON.stringify(cfg, null, 2), 'utf8'); } catch {}
}
function hostBaseUrl(ip, port) {
  const s = String(ip || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(s)) return s;
  return `http://${s}:${Number(port) || SHARE_HTTP_PORT}`;
}
async function fetchT(url, opts = {}, ms = 7000) {
  const ctrl = new AbortController();
  const tm = setTimeout(() => ctrl.abort(), ms);
  try { return await fetch(url, Object.assign({}, opts, { signal: ctrl.signal })); }
  finally { clearTimeout(tm); }
}

function isClientConnectedCfg() {
  const c = readConnectCfg();
  return (c && c.enabled && c.hostIp && c.token) ? c : null;
}

// الجهاز الآخر رفض الجلسة لأنه متصل حالياً بلوحتنا (منع الاتصال المتبادل) — نفصل بهدوء ونرجع للوحة المحلية
async function disconnectBusyHost(res) {
  let msg = '';
  try { const j = await res.json(); msg = (j && j.error) || ''; } catch {}
  const c = readConnectCfg();
  if (c.hostIp && c.token) upsertSavedHost(c, c);
  c.enabled = false; c.token = ''; c.hostIp = ''; c.hostName = ''; c.hostClientId = '';
  writeConnectCfg(c);
  if (typeof stopClientSyncStream === 'function') stopClientSyncStream();
  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('share:revoked', { error: msg || 'تم فصل الاتصال لأن الجهاز الآخر متصل بلوحتك' });
  if (typeof notifyShareUpdate === 'function') notifyShareUpdate();
}

async function proxyAdmsToHost(action, payload) {
  const c = isClientConnectedCfg();
  if (!c) return null;
  try {
    const res = await fetchT(`${hostBaseUrl(c.hostIp, c.hostPort)}/share/adms/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-share-token': c.token, 'x-app-version': app.getVersion() },
      body: JSON.stringify({ action, payload: payload || {} })
    }, 30000);
    if (res.status === 426) {
      const j = await res.json().catch(() => ({}));
      if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('share:versionMismatch', { hostVersion: j.hostVersion || '', clientVersion: app.getVersion() });
      return { ok: false, versionMismatch: true };
    }
    if (res.status === 409) { await disconnectBusyHost(res); return { ok: false, revoked: true }; }
    if (res.status === 401) {
      c.token = ''; writeConnectCfg(c);
      if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('share:revoked');
      return { ok: false, revoked: true };
    }
    if (res.ok) return await res.json();
  } catch {}
  return { ok: false, error: 'تعذر التواصل مع الجهاز الرئيسي' };
}

function isAutoPushEnabled(db) {
  const d = db || readDbCached();
  return !(d && d.settings && d.settings.adms && d.settings.adms.autoPush === false);
}

ipcMain.handle('db:load', async () => {
  flushAdmsDbNow();
  const c = readConnectCfg();
  if (c.enabled && c.hostIp && c.token) {
    try {
      const key = 'remote:' + hostBaseUrl(c.hostIp, c.hostPort);
      const prev = (lastRemoteLoad && lastRemoteLoad.key === key) ? dbSnapshots.get(lastRemoteLoad.loadId) : null;
      const since = prev && prev.hostRev ? `?since=${encodeURIComponent(prev.hostRev)}` : '';
      const res = await fetchT(`${hostBaseUrl(c.hostIp, c.hostPort)}/share/db${since}`, {
        headers: { 'x-share-token': c.token, 'x-app-version': app.getVersion(), 'Accept-Encoding': 'gzip' }
      }, 60000);
      if (res.ok) {
        const hostRev = res.headers.get('x-db-rev') || '';
        const j = await res.json();
        if (j && j._unchanged && prev) return rememberDbSnapshot(key, prev.db, hostRev);
        if (j && j._delta && prev) {
          // تطبيق الفروقات فقط على آخر نسخة عندنا بدل تنزيل البيانات كاملة من جديد
          const next = structuredClone(prev.db);
          delete next._loadId;
          Logic.applyDbPatch(next, j._delta, {});
          return rememberDbSnapshot(key, next, hostRev);
        }
        if (j && !j._delta && !j._unchanged) return rememberDbSnapshot(key, j, hostRev);
        lastRemoteLoad = null; // ما عندنا أساس للفروقات — نطلب نسخة كاملة
        return { _remoteOffline: true };
      }
      if (res.status === 426) {
        const j = await res.json().catch(() => ({}));
        if (mainWin && !mainWin.isDestroyed()) {
          mainWin.webContents.send('share:versionMismatch', { hostVersion: j.hostVersion || '', clientVersion: app.getVersion() });
        }
        return { _versionMismatch: true, hostVersion: j.hostVersion || '' };
      }
      if (res.status === 409) {
        await disconnectBusyHost(res);
        return rememberDbSnapshot('local', readDbFile());
      }
      if (res.status === 401) {
        c.token = '';
        writeConnectCfg(c);
        if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('share:revoked');
        return rememberDbSnapshot('local', readDbFile());
      }
    } catch {}
    return { _remoteOffline: true };
  }
  return rememberDbSnapshot('local', readDbFile());
});

ipcMain.handle('db:save', async (_e, db) => {
  flushAdmsDbNow();
  const c = readConnectCfg();
  if (!db || typeof db !== 'object' || db._remoteOffline || db._versionMismatch) return false;
  const remote = Boolean(c.enabled && c.hostIp && c.token);
  const key = remote ? 'remote:' + hostBaseUrl(c.hostIp, c.hostPort) : 'local';
  const loadId = typeof db._loadId === 'string' ? db._loadId : '';
  const snap = loadId ? dbSnapshots.get(loadId) : null;
  // نسخة محمّلة من جهاز/وضع ثاني (مثلاً بيانات محلية بعد الاتصال بلوحة جهاز آخر) — نرفض الحفظ حتى ما تختلط البيانات
  if (loadId && !loadId.startsWith(key + '#')) return false;
  const base = snap ? snap.db : null;
  const { patch, changes } = Logic.computeDbPatch(base, db, { skipSettings: remote ? PROTECTED_SETTINGS : [] });
  if (remote) {
    if (!changes) return true;
    try {
      const res = await fetchT(`${hostBaseUrl(c.hostIp, c.hostPort)}/share/db`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-share-token': c.token, 'x-app-version': app.getVersion() },
        body: JSON.stringify(patch)
      }, 20000);
      if (res.status === 426) {
        const j = await res.json().catch(() => ({}));
        if (mainWin && !mainWin.isDestroyed()) {
          mainWin.webContents.send('share:versionMismatch', { hostVersion: j.hostVersion || '', clientVersion: app.getVersion() });
        }
        return false;
      }
      if (res.status === 409) { await disconnectBusyHost(res); return false; }
      if (res.status === 401) {
        c.token = '';
        writeConnectCfg(c);
        if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('share:revoked');
        return false;
      }
      if (res.ok && loadId) dbSnapshots.set(loadId, { key, db, rev: 0, hostRev: snap ? snap.hostRev : '' });
      return res.ok;
    } catch { return false; }
  }
  const cur = readDbFile();
  if (!cur) {
    writeDbFile(stripPrivateKeys(Object.assign({}, db)));
  } else {
    if (!changes) return true;
    // أي تغيير صار على الملف بعد ما حمّلته الواجهة (بصمات ADMS أو حفظ من جهاز تابع) يبقى محفوظ
    const foreign = !snap || snap.rev !== dbFileRev;
    writeDbFile(Logic.applyDbPatch(cur, patch, {}));
    if (foreign && mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('db:reload');
  }
  if (loadId) dbSnapshots.set(loadId, { key, db, rev: dbFileRev });
  return true;
});
ipcMain.handle('app:dataDir', () => dataDir);
ipcMain.handle('app:openBackupsDir', () => {
  const bdir = path.join(dataDir, 'backups');
  fs.mkdirSync(bdir, { recursive: true });
  shell.openPath(bdir);
  return bdir;
});
ipcMain.handle('backups:list', () => {
  try {
    const bdir = path.join(dataDir, 'backups');
    fs.mkdirSync(bdir, { recursive: true });
    const files = fs.readdirSync(bdir).filter(f => /\.json$/i.test(f));
    const list = files.map(name => {
      const full = path.join(bdir, name);
      const st = fs.statSync(full);
      let students = 0, punches = 0;
      try {
        const j = JSON.parse(fs.readFileSync(full, 'utf8'));
        students = Array.isArray(j.students) ? j.students.length : 0;
        punches = Array.isArray(j.punches) ? j.punches.length : 0;
      } catch {}
      return { name, size: st.size, mtime: st.mtimeMs, students, punches };
    }).sort((a, b) => b.mtime - a.mtime);
    return { ok: true, dir: bdir, list };
  } catch (e) { return { ok: false, list: [], error: errText(e) }; }
});

ipcMain.handle('backups:createNow', () => {
  try {
    const bdir = path.join(dataDir, 'backups');
    fs.mkdirSync(bdir, { recursive: true });
    if (!fs.existsSync(dbFile)) return { ok: false, error: 'لا توجد بيانات للنسخ' };
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    const name = `HawazinTime-manual-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}.json`;
    fs.copyFileSync(dbFile, path.join(bdir, name));
    return { ok: true, name };
  } catch (e) { return { ok: false, error: errText(e) }; }
});

ipcMain.handle('backups:restoreFile', (_e, { name }) => {
  try {
    const safeName = path.basename(String(name || ''));
    const bdir = path.join(dataDir, 'backups');
    const full = path.join(bdir, safeName);
    if (!fs.existsSync(full)) return { ok: false, error: 'الملف غير موجود' };
    const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
    if (!parsed || !Array.isArray(parsed.students) || !Array.isArray(parsed.devices)) {
      return { ok: false, error: 'ملف النسخة غير صالح' };
    }
    // نسخة أمان تلقائية قبل الاستعادة
    if (fs.existsSync(dbFile)) {
      const d = new Date();
      const pad = n => String(n).padStart(2, '0');
      const safety = `HawazinTime-before-restore-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}.json`;
      try { fs.copyFileSync(dbFile, path.join(bdir, safety)); } catch {}
    }
    writeDbFile(parsed);
    return { ok: true, db: rememberDbSnapshot('local', parsed) };
  } catch (e) { return { ok: false, error: errText(e) }; }
});

function showDesktopNotif(title, body, page) {
  try {
    const db = readDbCached();
    if (db && db.settings && db.settings.desktopNotif === false) return false;
    if (!Notification.isSupported()) return false;
    const n = new Notification({ title: title || 'HawazinTime', body: body || '', icon: path.join(__dirname, 'assets', 'icon.png') });
    n.on('click', () => {
      showMainWindow();
      if (page && mainWin && !mainWin.isDestroyed()) {
        try { mainWin.webContents.send('app:navigate', page); } catch {}
      }
    });
    n.show();
    return true;
  } catch { return false; }
}
function appendActivityLog(db, type, text) {
  if (!db) return;
  if (!Array.isArray(db.logs)) db.logs = [];
  db.logs.unshift({ ts: Date.now(), type: type || 'sys', text: String(text || '') });
  if (db.logs.length > 250) db.logs.length = 250;
}
ipcMain.handle('app:notify', (_e, { title, body, page }) => showDesktopNotif(title, body, page));
ipcMain.handle('app:getAutoLaunch', () => {
  try { return !!app.getLoginItemSettings().openAtLogin; } catch { return false; }
});
ipcMain.handle('app:setAutoLaunch', (_e, enabled) => {
  try {
    app.setLoginItemSettings({ openAtLogin: !!enabled, path: process.execPath });
    return !!app.getLoginItemSettings().openAtLogin;
  } catch { return false; }
});

ipcMain.handle('file:save', async (_e, { name, content, bom }) => {
  const r = await dialog.showSaveDialog({ defaultPath: name });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, (bom ? '\uFEFF' : '') + content, 'utf8');
  return r.filePath;
});
ipcMain.handle('file:xlsx', async (_e, { name, sheets }) => {
  const ExcelJS = require('exceljs');
  const r = await dialog.showSaveDialog({ defaultPath: path.join(app.getPath('documents'), name), filters: [{ name: 'Excel', extensions: ['xlsx'] }] });
  if (r.canceled || !r.filePath) return null;
  const wb = new ExcelJS.Workbook();
  const thin = { style: 'thin', color: { argb: 'FFD9DFD5' } };
  for (const sh of sheets) {
    const ws = wb.addWorksheet(String(sh.name).replace(/[\\/?*\[\]:]/g, '-').slice(0, 31) || 'Sheet', { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
    ws.columns = sh.headers.map((h, i) => ({ header: h, key: 'c' + i, width: (sh.widths && sh.widths[i]) || 18 }));
    for (const row of sh.rows) ws.addRow(row);
    ws.eachRow((row, n) => {
      row.height = 22;
      row.eachCell({ includeEmpty: true }, (cell, c) => {
        cell.alignment = { horizontal: 'center', vertical: 'middle', readingOrder: 'rtl' };
        cell.border = { top: thin, left: thin, bottom: thin, right: thin };
        cell.font = { name: 'Arial', size: 11, bold: n === 1, color: { argb: n === 1 ? 'FFFFFFFF' : 'FF1F2937' } };
        if (n === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF78BE21' } };
        else if (sh.colors && sh.colors[c - 1] && cell.value !== '' && cell.value != null) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: sh.colors[c - 1] } };
      });
    });
  }
  await wb.xlsx.writeFile(r.filePath);
  return r.filePath;
});
ipcMain.handle('file:open', async () => {
  const r = await dialog.showOpenDialog({ filters: [{ name: 'JSON', extensions: ['json'] }], properties: ['openFile'] });
  if (r.canceled || !r.filePaths[0]) return null;
  return fs.readFileSync(r.filePaths[0], 'utf8');
});
ipcMain.handle('file:openPhoto', async () => {
  const r = await dialog.showOpenDialog({ filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp'] }], properties: ['openFile'] });
  if (r.canceled || !r.filePaths[0]) return null;
  try {
    let img = nativeImage.createFromPath(r.filePaths[0]);
    if (img.isEmpty()) return null;
    const sz = img.getSize();
    const side = Math.min(sz.width, sz.height);
    if (side > 0) {
      img = img.crop({ x: Math.floor((sz.width - side) / 2), y: Math.floor((sz.height - side) / 2), width: side, height: side });
    }
    img = img.resize({ width: 200, height: 200, quality: 'good' });
    const jpg = img.toJPEG(82);
    return 'data:image/jpeg;base64,' + jpg.toString('base64');
  } catch { return null; }
});

// رفع صورة الطالب لأجهزة البصمة عبر سيرفر ADMS (أو عبر المضيف للمتصلين)
// حذف صورة الطالب من أجهزة البصمة (USERPIC للأجهزة القديمة و BIOPHOTO للأجهزة الأحدث)
function queueDeleteUserPhoto(userId) {
  const pin = String(userId).replace(/[\t\r\n]/g, '');
  let queued = 0;
  queued += queueAdmsAll(`DATA DELETE USERPIC PIN=${pin}`);
  queued += queueAdmsAll(`DATA DELETE BIOPHOTO PIN=${pin}`);
  notifyAdmsProgress();
  return queued;
}
ipcMain.handle('device:pushUserPhoto', async (_e, { devices, userId, dataUrl }) => {
  if (!userId) return { ok: false, okCount: 0 };
  if (!dataUrl) {
    if (isClientConnectedCfg()) return await proxyAdmsToHost('deleteUserPhoto', { userId });
    if (!isAutoPushEnabled()) return { ok: true, skipped: true, okCount: 0 };
    queueDeleteUserPhoto(userId);
    return { ok: true, okCount: admsState.connectedSns.size };
  }
  if (!dataUrl.includes(',')) return { ok: false, okCount: 0 };
  if (isClientConnectedCfg()) return await proxyAdmsToHost('pushUserPhoto', { userId, dataUrl });
  if (!isAutoPushEnabled()) return { ok: true, skipped: true, okCount: 0 };
  const b64 = dataUrl.split(',')[1];
  const jpg = Buffer.from(b64, 'base64');
  queueAdmsAll(`DATA UPDATE USERPIC PIN=${userId}\tFileName=${userId}.jpg\tSize=${jpg.length}\tContent=${b64}`);
  return { ok: true, okCount: admsState.connectedSns.size };
});

function parseCsvRows(text) {
  const s = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], cur = '', inQ = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"' && s[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') inQ = false;
      else cur += ch;
    } else {
      if (ch === '"') inQ = true;
      else if (ch === ',') { row.push(cur.trim()); cur = ''; }
      else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && s[i + 1] === '\n') i++;
        row.push(cur.trim()); cur = '';
        if (row.some(Boolean)) rows.push(row);
        row = [];
      } else cur += ch;
    }
  }
  row.push(cur.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

ipcMain.handle('file:openXlsx', async () => {
  const r = await dialog.showOpenDialog({
    filters: [{ name: 'Excel / CSV', extensions: ['xlsx', 'xls', 'csv'] }],
    properties: ['openFile']
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const fp = r.filePaths[0];
  if (/\.csv$/i.test(fp)) {
    const buf = fs.readFileSync(fp);
    let txt = buf.toString('utf8');
    if (txt.includes('\uFFFD')) {
      try { txt = new TextDecoder('windows-1256').decode(buf); } catch {}
    }
    return parseCsvRows(txt);
  }
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(fp);
  const rows = [];
  for (const ws of wb.worksheets) {
    const maxCols = Math.max(ws.columnCount || 0, 5);
    ws.eachRow(row => {
      const len = Math.max(row.cellCount || 0, maxCols);
      const vals = [];
      for (let c = 1; c <= len; c++) {
        let v = row.getCell(c).value;
        if (v && typeof v === 'object') v = v.result !== undefined ? v.result : (v.text || (v.richText ? v.richText.map(x => x.text).join('') : ''));
        vals.push(v == null ? '' : String(v).trim());
      }
      if (vals.some(Boolean)) rows.push(vals);
    });
  }
  return rows;
});

const errText = e => (e && (e.message || e.err && e.err.message)) || String(e);

function resolveTargetSns(opts, db) {
  const all = [...new Set([...admsState.connectedSns, ...((db && db.devices || []).map(d => d.sn).filter(Boolean))])];
  if (opts && Array.isArray(opts.sns) && opts.sns.length) {
    return [...new Set(opts.sns.map(x => String(x || '').trim()).filter(Boolean))];
  }
  if (opts && opts.sn) return [String(opts.sn).trim()];
  return all;
}

function countStudentTemplates(db, pin) {
  const p = String(pin);
  const fids = new Set();
  for (const tp of Object.values((db && db.fpTemplates) || {})) {
    if (tp && String(tp.id) === p && tp.tmp) fids.add('fp:' + String(tp.fid ?? '0'));
  }
  for (const bt of Object.values((db && db.bioTemplates) || {})) {
    if (bt && String(bt.id) === p && bt.tmp) fids.add('bio:' + String(bt.type || '1') + ':' + String(bt.no || '0'));
  }
  return fids.size;
}

function getAdmsTimezone(db) {
  const tz = db && db.settings && db.settings.adms && db.settings.adms.timezone;
  if (tz !== undefined && tz !== null && tz !== '' && isFinite(Number(tz))) return Number(tz);
  return 3; // UTC+3 (الرياض / السعودية)
}

function buildCutoffTimezoneCmd(db) {
  const enabled = Boolean(db && db.settings && db.settings.deviceCutoffEnabled);
  const encodeWindow = (fromStr, toStr) => {
    const [sh, sm] = String(fromStr || '00:00').split(':').map(n => parseInt(n, 10) || 0);
    const [eh, em] = String(toStr || '23:59').split(':').map(n => parseInt(n, 10) || 0);
    return ((sh * 100 + sm) * 65536) + (eh * 100 + em);
  };
  const defSh = (db && db.shifts || []).find(x => x.id === (db.settings && db.settings.defaultShift)) || (db && db.shifts && db.shifts[0]) || { prep: '06:15', lateTo: '08:30' };
  const wk = new Set((db && db.settings && Array.isArray(db.settings.weekend)) ? db.settings.weekend : [5, 6]);
  const openWin = enabled ? encodeWindow(defSh.prep || '06:00', defSh.lateTo || '09:00') : encodeWindow('00:00', '23:59');
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const parts = dayNames.map((dn, idx) => `${dn}Time1=${(enabled && wk.has(idx)) ? 0 : openWin}\t${dn}Time2=0\t${dn}Time3=0`);
  return `DATA UPDATE TIMEZONE ID=1\t${parts.join('\t')}`;
}

function queueStudentsToSns(sns, users, db, includeTemplates) {
  let queued = 0;
  const byId = new Map(((db && db.students) || []).map(s => [String(s.id), s]));
  const tpls = (db && db.fpTemplates) || {};
  const bios = (db && db.bioTemplates) || {};
  for (const st of (users || [])) {
    const id = String(st.id);
    const full = byId.get(id) || st;
    const nm = String(st.name || full.name || id).replace(/[\t\r\n]/g, ' ');
    const pri = (st.isAdmin !== undefined ? st.isAdmin : full.isAdmin) ? 14 : 0;
    const card = st.card !== undefined ? st.card : (full.card || '');
    const photo = st.photo || full.photo || '';
    for (const sn of sns) {
      if (queueAdmsCmd(sn, `DATA UPDATE USERINFO PIN=${id}\tName=${nm}\tPri=${pri}\tPasswd=\tCard=${card || ''}\tGrp=1\tTZ=0000000100000000`)) queued++;
      if (photo && photo.includes(',')) {
        const b64 = photo.split(',')[1];
        const sz = Buffer.from(b64, 'base64').length;
        if (queueAdmsCmd(sn, `DATA UPDATE USERPIC PIN=${id}\tFileName=${id}.jpg\tSize=${sz}\tContent=${b64}`)) queued++;
      }
      if (includeTemplates) {
        for (const tp of Object.values(tpls)) {
          if (!tp || String(tp.id) !== id || !tp.tmp) continue;
          if (queueAdmsCmd(sn, `DATA UPDATE FINGERTMP PIN=${tp.id}\tFID=${tp.fid}\tSize=${tp.size || tp.tmp.length}\tValid=1\tTMP=${tp.tmp}`)) queued++;
        }
        for (const bt of Object.values(bios)) {
          if (!bt || String(bt.id) !== id || !bt.tmp) continue;
          if (queueAdmsCmd(sn, `DATA UPDATE BIODATA Pin=${bt.id}\tNo=${bt.no || '0'}\tIndex=${bt.index || '0'}\tValid=${bt.valid || '1'}\tDuress=${bt.duress || '0'}\tType=${bt.type || '1'}\tMajorVer=${bt.majorVer || '10'}\tMinorVer=${bt.minorVer || '0'}\tFormat=${bt.format || '0'}\tTmp=${bt.tmp}`)) queued++;
        }
      }
    }
  }
  notifyAdmsProgress();
  return queued;
}

// رفع أو تحديث طلاب على أجهزة البصمة عبر سيرفر ADMS
ipcMain.handle('device:pushUsers', async (_e, { users, sns, includeTemplates, manual }) => {
  if (isClientConnectedCfg()) return await proxyAdmsToHost('pushUsers', { users, sns, includeTemplates: !!includeTemplates, manual: !!manual });
  const db = readDbCached();
  if (!manual && !isAutoPushEnabled(db)) return { ok: true, skipped: true, okCount: 0, failCount: 0, queued: 0 };
  const targetSns = resolveTargetSns({ sns }, db);
  const queued = queueStudentsToSns(targetSns, users, db, !!includeTemplates);
  return { ok: targetSns.length > 0, okCount: targetSns.length, count: targetSns.length, failCount: 0, queued };
});

// حذف طلاب من أجهزة البصمة عبر سيرفر ADMS
ipcMain.handle('device:deleteUsers', async (_e, { userIds }) => {
  if (isClientConnectedCfg()) return await proxyAdmsToHost('deleteUsers', { userIds });
  const db = readDbCached();
  if (!isAutoPushEnabled(db)) return { ok: true, skipped: true, okCount: 0, failCount: 0, queued: 0 };
  let queued = 0;
  for (const id of (userIds || [])) queued += queueAdmsAll(`DATA DELETE USERINFO PIN=${String(id)}`);
  const sns = new Set([...admsState.connectedSns, ...((db && db.devices || []).map(d => d.sn).filter(Boolean))]);
  return { ok: sns.size > 0, okCount: sns.size, failCount: 0, queued };
});

function cmpVer(a, b) {
  const pa = String(a || '0').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  const pb = String(b || '0').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

ipcMain.handle('app:version', () => app.getVersion());

ipcMain.handle('update:check', async () => {
  const current = app.getVersion();
  try {
    const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
      headers: { 'User-Agent': 'HawazinTime-Updater', 'Accept': 'application/vnd.github+json' }
    });
    if (res.status === 404) return { ok: true, current, hasUpdate: false, noRelease: true };
    if (!res.ok) {
      // Fallback via GitHub web redirect (no API rate limit)
      const webRes = await fetch(`https://github.com/${GITHUB_REPO}/releases/latest`, {
        headers: { 'User-Agent': 'HawazinTime-Updater' }, redirect: 'follow'
      });
      const m = webRes.ok && webRes.url && webRes.url.match(/\/releases\/tag\/v?([\d.]+)/i);
      if (m) {
        const latest = m[1];
        const dlUrl = `https://github.com/${GITHUB_REPO}/releases/download/v${latest}/HawazinTime-Update.exe`;
        return {
          ok: true, current, latest, hasUpdate: cmpVer(latest, current) > 0,
          notes: '', publishedAt: '', downloadUrl: dlUrl, assetSize: 0, htmlUrl: webRes.url
        };
      }
      return { ok: false, current, error: `خطأ من GitHub (${res.status})` };
    }
    const rel = await res.json();
    const latest = String(rel.tag_name || '').replace(/^v/i, '');
    const exeAsset = (rel.assets || []).find(a => /update\.exe$/i.test(a.name)) || (rel.assets || []).find(a => /\.exe$/i.test(a.name));
    const hasUpdate = Boolean(latest && cmpVer(latest, current) > 0 && exeAsset);
    return {
      ok: true, current, latest: latest || current, hasUpdate,
      notes: rel.body || '', publishedAt: rel.published_at || '',
      downloadUrl: exeAsset ? exeAsset.browser_download_url : '',
      assetSize: exeAsset ? exeAsset.size : 0,
      htmlUrl: rel.html_url || ''
    };
  } catch (e) {
    return { ok: false, current, error: 'تعذر الاتصال بـ GitHub، تأكد من اتصال الإنترنت.' };
  }
});

function cleanupOldUpdateFiles() {
  try {
    const dir = os.tmpdir();
    const curVer = app.getVersion();
    for (const f of fs.readdirSync(dir)) {
      if (f === 'hawazintime-updater.bat') {
        try { fs.unlinkSync(path.join(dir, f)); } catch {}
        continue;
      }
      const m = f.match(/^HawazinTime-(?:Update|Setup|update)-(.+)\.exe$/);
      if (!m) continue;
      const tag = m[1];
      // إذا كان الملف لنسخة أحدث محمّلة مسبقاً وبانتظار التثبيت نبقيه، وأي نسخة حالية أو أقدم أو بختم زمني نحذفها
      if (/^\d+\.\d+\.\d+/.test(tag) && cmpVer(tag, curVer) > 0) continue;
      try { fs.unlinkSync(path.join(dir, f)); } catch {}
    }
  } catch {}
}

ipcMain.handle('update:downloadOnly', async (e, { downloadUrl, version }) => {
  if (!downloadUrl) return { ok: false, error: 'رابط التحميل غير متوفر' };
  try {
    const prefix = /update\.exe$/i.test(downloadUrl) ? 'HawazinTime-Update-' : 'HawazinTime-Setup-';
    const tmpExe = path.join(os.tmpdir(), `${prefix}${String(version || 'latest').replace(/[^0-9a-zA-Z.-]/g, '')}.exe`);
    if (fs.existsSync(tmpExe) && fs.statSync(tmpExe).size > 200000) {
      return { ok: true, filePath: tmpExe, version };
    }
    const res = await fetch(downloadUrl, { headers: { 'User-Agent': 'HawazinTime-Updater' } });
    if (!res.ok || !res.body) return { ok: false, error: `تعذر تحميل التحديث (${res.status})` };
    const total = Number(res.headers.get('content-length') || 0);
    const out = fs.createWriteStream(tmpExe);
    const reader = res.body.getReader();
    let downloaded = 0, lastPct = -1;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      out.write(Buffer.from(value));
      downloaded += value.length;
      const pct = total ? Math.min(100, Math.round((downloaded / total) * 100)) : 0;
      if (pct !== lastPct) { lastPct = pct; e.sender.send('update:progress', { pct, downloaded, total }); }
    }
    await new Promise((resolve, reject) => { out.end(); out.on('close', resolve); out.on('error', reject); });
    showDesktopNotif('تحديث جاهز — HawazinTime', `تم تحميل الإصدار v${version || ''} — اضغط هنا لإعادة التشغيل والتثبيت`, 'updates');
    return { ok: true, filePath: tmpExe, version };
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

function launchInstallerExe(exePath, silentUpdate) {
  if (silentUpdate) {
    // Use ShellExecute via hidden cmd start so UAC elevates cleanly and Inno Setup opens its compact icon+progress bar (/SILENT)
    const child = spawn('cmd.exe', ['/c', 'start', '', exePath, '/SILENT'], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    return Promise.resolve('');
  }
  return shell.openPath(exePath);
}

ipcMain.handle('update:applyDownloaded', async (_e, { filePath }) => {
  if (!filePath || !fs.existsSync(filePath)) return { ok: false, error: 'ملف التحديث غير موجود' };
  const openErr = await launchInstallerExe(filePath, /update/i.test(path.basename(filePath)));
  if (openErr) return { ok: false, error: openErr };
  isQuitting = true;
  setTimeout(() => app.quit(), 800);
  return { ok: true, restarting: true };
});

ipcMain.handle('update:install', async (e, { downloadUrl }) => {
  if (!downloadUrl) return { ok: false, error: 'رابط التحميل غير متوفر' };
  try {
    const res = await fetch(downloadUrl, { headers: { 'User-Agent': 'HawazinTime-Updater' } });
    if (!res.ok || !res.body) return { ok: false, error: `تعذر تحميل التحديث (${res.status})` };
    const total = Number(res.headers.get('content-length') || 0);
    const isUpdate = /update\.exe$/i.test(downloadUrl);
    const isSetup = isUpdate || /setup/i.test(downloadUrl);
    const tmpExe = path.join(os.tmpdir(), (isUpdate ? 'HawazinTime-Update-' : isSetup ? 'HawazinTime-Setup-' : 'HawazinTime-update-') + Date.now() + '.exe');
    const out = fs.createWriteStream(tmpExe);
    const reader = res.body.getReader();
    let downloaded = 0, lastPct = -1;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      out.write(Buffer.from(value));
      downloaded += value.length;
      const pct = total ? Math.min(100, Math.round((downloaded / total) * 100)) : 0;
      if (pct !== lastPct) { lastPct = pct; e.sender.send('update:progress', { pct, downloaded, total }); }
    }
    await new Promise((resolve, reject) => { out.end(); out.on('close', resolve); out.on('error', reject); });
    if (isSetup) {
      const openErr = await launchInstallerExe(tmpExe, isUpdate);
      if (openErr) return { ok: false, error: openErr };
      isQuitting = true;
      setTimeout(() => app.quit(), 800);
      return { ok: true, restarting: true };
    }
    const targetExe = process.env.PORTABLE_EXECUTABLE_FILE;
    if (targetExe) {
      const batPath = path.join(os.tmpdir(), 'hawazintime-updater.bat');
      const bat = [
        '@echo off',
        'chcp 65001 >nul',
        'set "SRC=' + tmpExe + '"',
        'set "DST=' + targetExe + '"',
        'set /a n=0',
        ':retry',
        'timeout /t 1 /nobreak >nul',
        'move /y "%SRC%" "%DST%" >nul 2>&1',
        'if errorlevel 1 (',
        '  set /a n+=1',
        '  if %n% lss 20 goto retry',
        '  exit /b 1',
        ')',
        'start "" "%DST%"',
        'del "%~f0"'
      ].join('\r\n');
      fs.writeFileSync(batPath, bat, 'utf8');
      const child = spawn('cmd.exe', ['/c', batPath], { detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
      setTimeout(() => app.quit(), 300);
      return { ok: true, restarting: true };
    } else {
      const dest = path.join(app.getPath('downloads'), 'HawazinTime-new.exe');
      fs.copyFileSync(tmpExe, dest);
      try { fs.unlinkSync(tmpExe); } catch {}
      shell.showItemInFolder(dest);
      return { ok: true, manual: true, filePath: dest };
    }
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

// ---------- بوت التيليجرام ----------
const tgState = { running: false, token: '', offset: 0, abort: null, botUsername: '', error: '', awaitingPass: new Set() };

function getTgConfig(db) {
  const cur = (db && db.settings && db.settings.telegram) || {};
  return {
    enabled: cur.enabled !== false,
    password: cur.password !== undefined ? String(cur.password) : DEFAULT_TG.password,
    token: cur.token !== undefined ? String(cur.token).trim() : DEFAULT_TG.token,
    whitelist: Array.isArray(cur.whitelist) ? cur.whitelist : [],
    autoReportEnabled: !!cur.autoReportEnabled,
    autoReportTime: cur.autoReportTime || '09:05',
    autoReportKind: cur.autoReportKind || 'all',
    lastAutoReportDate: cur.lastAutoReportDate || ''
  };
}
async function tgCall(token, method, body, signal) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
    signal
  });
  return res.json();
}
async function tgSendDoc(token, chatId, filename, buffer, caption) {
  const fd = new FormData();
  fd.append('chat_id', String(chatId));
  if (caption) fd.append('caption', caption);
  fd.append('document', new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), filename);
  const res = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, { method: 'POST', body: fd });
  return res.json();
}
async function buildReportXlsxBuffer(kind, db) {
  const ExcelJS = require('exceljs');
  const today = Logic.dayKey(Date.now());
  const ab = db.settings.absenceEnabled !== false;
  let rows = Logic.buildReport(db, today, today, { includeOffDayPunches: true });
  const meta = {
    all: { title: 'ملف التحضير', file: `التحضير-${today}.xlsx` },
    present: { title: 'ملف الحضور', file: `الحضور-${today}.xlsx` },
    late: { title: 'ملف التأخير', file: `التأخير-${today}.xlsx` },
    absent: { title: 'ملف الغياب', file: `الغياب-${today}.xlsx` }
  }[kind] || { title: 'ملف التحضير', file: `التحضير-${today}.xlsx` };

  if (kind === 'present') rows = rows.filter(r => r.status === 'present');
  else if (kind === 'late') rows = rows.filter(r => r.status === 'late');
  else if (kind === 'absent') rows = rows.filter(r => r.status === 'absent');
  else rows = rows.filter(r => r.status !== 'pending');

  rows.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  if (!rows.length) return { empty: true, meta, today };

  const wb = new ExcelJS.Workbook();
  const thin = { style: 'thin', color: { argb: 'FFD9DFD5' } };
  const ws = wb.addWorksheet(today, { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
  let headers, widths, colors, dataRows;
  if (kind === 'all') {
    headers = ['رقم الطالب', 'الاسم', 'القسم', 'وقت الدخول', 'حضور في الوقت', 'حضور متأخر', ...(ab ? ['غياب'] : [])];
    widths = [18, 32, 16, 14, 15, 18, ...(ab ? [12] : [])];
    colors = [null, null, null, null, 'FFE4F5D0', 'FFFDF0CF', ...(ab ? ['FFFDE4E4'] : [])];
    dataRows = rows.map(x => [x.id, x.name, x.dept, x.first ? Logic.hm(x.first) : '-', x.status === 'present' ? '✓' : '', x.status === 'late' ? Logic.fmtMin(x.lateMin) : '', ...(ab ? [x.status === 'absent' ? '✓' : ''] : [])]);
  } else if (kind === 'present') {
    headers = ['رقم الطالب', 'الاسم', 'القسم', 'وقت الدخول', 'الحالة'];
    widths = [18, 32, 16, 14, 14];
    colors = [null, null, null, null, 'FFE4F5D0'];
    dataRows = rows.map(x => [x.id, x.name, x.dept, x.first ? Logic.hm(x.first) : '-', 'حاضر']);
  } else if (kind === 'late') {
    headers = ['رقم الطالب', 'الاسم', 'القسم', 'وقت الدخول', 'مدة التأخير'];
    widths = [18, 32, 16, 14, 18];
    colors = [null, null, null, null, 'FFFDF0CF'];
    dataRows = rows.map(x => [x.id, x.name, x.dept, x.first ? Logic.hm(x.first) : '-', Logic.fmtMin(x.lateMin)]);
  } else {
    headers = ['رقم الطالب', 'الاسم', 'القسم', 'الحالة'];
    widths = [18, 32, 16, 14];
    colors = [null, null, null, 'FFFDE4E4'];
    dataRows = rows.map(x => [x.id, x.name, x.dept, 'غائب']);
  }
  ws.columns = headers.map((h, i) => ({ header: h, key: 'c' + i, width: widths[i] || 18 }));
  for (const r of dataRows) ws.addRow(r);
  ws.eachRow((row, n) => {
    row.height = 22;
    row.eachCell({ includeEmpty: true }, (cell, c) => {
      cell.alignment = { horizontal: 'center', vertical: 'middle', readingOrder: 'rtl' };
      cell.border = { top: thin, left: thin, bottom: thin, right: thin };
      cell.font = { name: 'Arial', size: 11, bold: n === 1, color: { argb: n === 1 ? 'FFFFFFFF' : 'FF1F2937' } };
      if (n === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF7600C9' } };
      else if (colors[c - 1] && cell.value !== '' && cell.value != null) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colors[c - 1] } };
    });
  });
  const buf = await wb.xlsx.writeBuffer();
  return { empty: false, buffer: Buffer.from(buf), count: rows.length, meta, today };
}

async function buildMonthlyXlsxBuffer(db) {
  const ExcelJS = require('exceljs');
  const today = Logic.dayKey(Date.now());
  const month = today.slice(0, 7);
  const [y, m] = month.split('-').map(Number);
  const from = month + '-01', to = month + '-' + Logic.pad(new Date(y, m, 0).getDate());
  const ab = db.settings.absenceEnabled !== false;
  const rows = Logic.monthly(Logic.buildReport(db, from, to, {})).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  if (!rows.length) return { empty: true, month };
  const wb = new ExcelJS.Workbook();
  const thin = { style: 'thin', color: { argb: 'FFD9DFD5' } };
  const ws = wb.addWorksheet(month, { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
  const headers = ['رقم الطالب', 'الاسم', 'القسم', 'أيام الحضور', 'أيام التأخير', 'مجموع التأخير', ...(ab ? ['أيام الغياب'] : [])];
  const widths = [18, 32, 16, 14, 14, 16, ...(ab ? [14] : [])];
  ws.columns = headers.map((h, i) => ({ header: h, key: 'c' + i, width: widths[i] || 16 }));
  for (const x of rows) ws.addRow([x.id, x.name, x.dept, x.present, x.late, x.lateMin ? Logic.fmtMin(x.lateMin) : '-', ...(ab ? [x.absent] : [])]);
  ws.eachRow((row, n) => {
    row.height = 22;
    row.eachCell({ includeEmpty: true }, cell => {
      cell.alignment = { horizontal: 'center', vertical: 'middle', readingOrder: 'rtl' };
      cell.border = { top: thin, left: thin, bottom: thin, right: thin };
      cell.font = { name: 'Arial', size: 11, bold: n === 1, color: { argb: n === 1 ? 'FFFFFFFF' : 'FF1F2937' } };
      if (n === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF7600C9' } };
    });
  });
  const buf = await wb.xlsx.writeBuffer();
  return { empty: false, buffer: Buffer.from(buf), count: rows.length, month, file: `التقرير-الشهري-${month}.xlsx` };
}

function buildTodaySummaryText(db) {
  const today = Logic.dayKey(Date.now());
  const ab = db.settings.absenceEnabled !== false;
  const rows = Logic.buildReport(db, today, today, { includeOffDayPunches: true });
  const sm = Logic.summarize(rows);
  const tot = db.students.length;
  const att = sm.present + sm.late;
  const pct = tot ? Math.round((att / tot) * 1000) / 10 : 0;
  return [
    `📊 ملخص الحضور ليوم ${today}`,
    `━━━━━━━━━━━━━━`,
    `👥 إجمالي الطلاب: ${tot}`,
    `🟢 إجمالي الحضور: ${att}`,
    `✅ حضور في الوقت: ${sm.present}`,
    `⏰ متأخرون: ${sm.late}`,
    ...(ab ? [`❌ غائبون: ${sm.absent}`] : []),
    `📈 نسبة الحضور: ${pct}%`
  ].join('\n');
}

function buildStudentSearchText(db, query) {
  const today = Logic.dayKey(Date.now());
  const matches = db.students.filter(s => Logic.matchQuery(s.name + ' ' + s.id, query)).slice(0, 6);
  if (!matches.length) return `🔍 لم يتم العثور على طالب مطابق لـ «${query}».`;
  const rows = Logic.buildReport(db, today, today, { includeOffDayPunches: true });
  const byId = new Map(rows.map(r => [String(r.id), r]));
  const depts = Object.fromEntries(db.departments.map(d => [d.id, d.name]));
  const stTxt = { present: '✅ حاضر في الوقت', late: '⏰ متأخر', absent: '❌ غائب', pending: '⏳ لم يبدأ الدوام' };
  const lines = [`🔍 نتائج البحث (${matches.length}) — ${today}:`];
  for (const s of matches) {
    const r = byId.get(String(s.id));
    const st = r ? (stTxt[r.status] || r.status) : '—';
    const extra = r && r.lateMin ? ` (${Logic.fmtMin(r.lateMin)})` : '';
    const ent = r && r.first ? ` | الدخول: ${Logic.hm(r.first)}` : '';
    lines.push(`\n👤 ${s.name}\n🆔 ${s.id} — ${depts[s.dept] || '-'}\n${st}${extra}${ent}`);
  }
  return lines.join('\n');
}

async function handleTgUpdate(token, upd) {
  const db = readDbFile();
  if (!db) return;
  const tg = getTgConfig(db);
  if (!tg.enabled) return;
  const isWhitelisted = cid => tg.whitelist.some(u => String(u.id) === String(cid));

  if (upd.callback_query) {
    const cq = upd.callback_query;
    const chatId = cq.message && cq.message.chat && cq.message.chat.id;
    const data = cq.data || '';
    if (!chatId) return;
    if (!isWhitelisted(chatId)) {
      await tgCall(token, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'غير مصرح لك، أرسل كلمة المرور أولاً.', show_alert: true });
      return;
    }
    if (data === 'rep:summary') {
      await tgCall(token, 'answerCallbackQuery', { callback_query_id: cq.id });
      await tgCall(token, 'sendMessage', { chat_id: chatId, text: buildTodaySummaryText(db) });
      appendActivityLog(db, 'tg', `تيليجرام: طلب ${cq.from && cq.from.first_name || chatId} ملخص اليوم`);
      writeDbFile(db); if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('db:reload');
      return;
    }
    if (data === 'rep:monthly') {
      await tgCall(token, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'جاري تجهيز التقرير الشهري...' });
      const res = await buildMonthlyXlsxBuffer(db);
      if (res.empty) await tgCall(token, 'sendMessage', { chat_id: chatId, text: `ℹ️ لا توجد بيانات للشهر (${res.month}).` });
      else await tgSendDoc(token, chatId, res.file, res.buffer, `📅 التقرير الشهري — ${res.month} (${res.count} طالب)`);
      appendActivityLog(db, 'tg', `تيليجرام: طلب ${cq.from && cq.from.first_name || chatId} التقرير الشهري`);
      writeDbFile(db); if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('db:reload');
      return;
    }
    if (data.startsWith('rep:')) {
      const kind = data.slice(4);
      await tgCall(token, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'جاري تجهيز ملف Excel...' });
      const res = await buildReportXlsxBuffer(kind, db);
      if (res.empty) {
        await tgCall(token, 'sendMessage', { chat_id: chatId, text: `ℹ️ لا توجد بيانات في «${res.meta.title}» لليوم (${res.today}).` });
      } else {
        await tgSendDoc(token, chatId, res.meta.file, res.buffer, `📄 ${res.meta.title} — ${res.today} (${res.count} طالب)`);
      }
      appendActivityLog(db, 'tg', `تيليجرام: طلب ${cq.from && cq.from.first_name || chatId} ${res.meta.title}`);
      writeDbFile(db); if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('db:reload');
    }
    return;
  }

  const msg = upd.message;
  if (!msg || !msg.chat || !msg.text) return;
  const chatId = String(msg.chat.id);
  const text = msg.text.trim();
  const from = msg.from || {};
  const fullName = [from.first_name, from.last_name].filter(Boolean).join(' ') || from.username || chatId;

  if (!isWhitelisted(chatId)) {
    if (text === tg.password) {
      tgState.awaitingPass.delete(chatId);
      if (!db.settings) db.settings = {};
      if (!db.settings.telegram) db.settings.telegram = Object.assign({}, DEFAULT_TG);
      if (!Array.isArray(db.settings.telegram.whitelist)) db.settings.telegram.whitelist = [];
      db.settings.telegram.whitelist.push({ id: chatId, name: fullName, username: from.username || '', addedAt: Date.now() });
      appendActivityLog(db, 'tg', `تيليجرام: انضمام ${fullName} إلى القائمة البيضاء`);
      writeDbFile(db);
      showDesktopNotif('بوت التيليجرام — HawazinTime', `انضم ${fullName} إلى القائمة البيضاء`, 'telegram');
      if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('db:reload');
      await tgCall(token, 'sendMessage', { chat_id: chatId, text: '✅ تم وضعك في القائمة البيضاء بنجاح!\n\nالأوامر المتاحة:\n• «الحضور» — ملفات تقارير اليوم\n• «ملخص» — ملخص سريع بالأرقام\n• «تقرير شهري» — ملف Excel الشهري\n• «طالب الاسم» — البحث عن حالة طالب' });
    } else if (tgState.awaitingPass.has(chatId)) {
      await tgCall(token, 'sendMessage', { chat_id: chatId, text: '❌ كلمة المرور خاطئة، حاول مرة أخرى:' });
    } else {
      tgState.awaitingPass.add(chatId);
      await tgCall(token, 'sendMessage', { chat_id: chatId, text: '🔒 الرجاء إدخال كلمة المرور:' });
    }
    return;
  }

  if (text === 'ملخص' || text.includes('ملخص')) {
    await tgCall(token, 'sendMessage', { chat_id: chatId, text: buildTodaySummaryText(db) });
  } else if (text.includes('شهري')) {
    const res = await buildMonthlyXlsxBuffer(db);
    if (res.empty) await tgCall(token, 'sendMessage', { chat_id: chatId, text: `ℹ️ لا توجد بيانات للشهر (${res.month}).` });
    else await tgSendDoc(token, chatId, res.file, res.buffer, `📅 التقرير الشهري — ${res.month} (${res.count} طالب)`);
  } else if (text.startsWith('طالب ')) {
    const q = text.slice(5).trim();
    await tgCall(token, 'sendMessage', { chat_id: chatId, text: q ? buildStudentSearchText(db, q) : 'اكتب اسم الطالب أو رقمه بعد كلمة «طالب»، مثال:\nطالب صالح الزهراني' });
  } else if (text.includes('الحضور') || text === 'حضور') {
    await tgCall(token, 'sendMessage', {
      chat_id: chatId,
      text: '📊 اختر التقرير المطلوب:',
      reply_markup: {
        inline_keyboard: [
          [{ text: '📋 ملف التحضير', callback_data: 'rep:all' }, { text: '✅ ملف الحضور', callback_data: 'rep:present' }],
          [{ text: '⏰ ملف التأخير', callback_data: 'rep:late' }, { text: '❌ ملف الغياب', callback_data: 'rep:absent' }],
          [{ text: '📊 ملخص اليوم', callback_data: 'rep:summary' }, { text: '📅 التقرير الشهري', callback_data: 'rep:monthly' }]
        ]
      }
    });
  } else {
    await tgCall(token, 'sendMessage', { chat_id: chatId, text: 'الأوامر المتاحة:\n• «الحضور» — ملفات تقارير اليوم\n• «ملخص» — ملخص سريع بالأرقام\n• «تقرير شهري» — ملف Excel الشهري\n• «طالب الاسم» — البحث عن حالة طالب' });
  }
}

async function checkDailyAutoReport() {
  try {
    const cached = readDbCached();
    if (!cached) return;
    const tg = getTgConfig(cached);
    if (!tg.enabled || !tg.token || !tg.autoReportEnabled || !tg.whitelist.length) return;
    const now = new Date();
    const today = Logic.dayKey(now.getTime());
    if (tg.lastAutoReportDate === today || Logic.isOffDay(today, cached.settings)) return;
    const curHM = Logic.pad(now.getHours()) + ':' + Logic.pad(now.getMinutes());
    if (curHM < tg.autoReportTime) return;
    const db = readDbFile();
    if (!db) return;
    db.settings.telegram.lastAutoReportDate = today;
    writeDbFile(db);
    const res = await buildReportXlsxBuffer(tg.autoReportKind, db);
    const sum = buildTodaySummaryText(db);
    for (const u of tg.whitelist) {
      try {
        await tgCall(tg.token, 'sendMessage', { chat_id: u.id, text: '🔔 التقرير اليومي التلقائي:\n\n' + sum });
        if (!res.empty) await tgSendDoc(tg.token, u.id, res.meta.file, res.buffer, `📄 ${res.meta.title} — ${res.today} (${res.count} طالب)`);
      } catch {}
    }
  } catch {}
}

function stopTelegramBot() {
  tgState.running = false;
  if (tgState.abort) { try { tgState.abort.abort(); } catch {} tgState.abort = null; }
}

async function startTelegramBot() {
  stopTelegramBot();
  const db = readDbFile();
  const tg = getTgConfig(db);
  if (!tg.enabled || !tg.token) { tgState.botUsername = ''; tgState.error = ''; return; }
  tgState.running = true;
  tgState.token = tg.token;
  tgState.error = '';
  try {
    const me = await tgCall(tg.token, 'getMe', {});
    if (me && me.ok && me.result) tgState.botUsername = me.result.username || '';
    else { tgState.error = (me && me.description) || 'توكن البوت غير صالح'; tgState.running = false; return; }
  } catch (e) { tgState.error = 'تعذر الاتصال بخادم تيليجرام'; }

  const token = tg.token;
  (async function poll() {
    while (tgState.running && tgState.token === token) {
      const ac = new AbortController();
      tgState.abort = ac;
      try {
        const res = await fetch(`https://api.telegram.org/bot${token}/getUpdates?timeout=25&offset=${tgState.offset}`, { signal: ac.signal });
        const data = await res.json();
        if (data && data.ok && Array.isArray(data.result)) {
          tgState.error = '';
          for (const upd of data.result) {
            tgState.offset = Math.max(tgState.offset, upd.update_id + 1);
            try { await handleTgUpdate(token, upd); } catch {}
          }
        } else {
          await new Promise(r => setTimeout(r, 4000));
        }
      } catch (e) {
        if (!tgState.running || tgState.token !== token) break;
        await new Promise(r => setTimeout(r, 4000));
      }
    }
  })();
}

ipcMain.handle('tg:restart', async () => { await startTelegramBot(); return { running: tgState.running, botUsername: tgState.botUsername, error: tgState.error }; });
ipcMain.handle('tg:status', () => ({ running: tgState.running, botUsername: tgState.botUsername, error: tgState.error }));

// ---------- سيرفر ADMS (ZKTeco iClock Push) المدمج للمزامنة التلقائية الشاملة ----------
const admsState = {
  server: null, running: false, port: 80, error: '',
  connectedSns: new Set(), syncedSns: new Set(),
  lastSeen: new Map(), alertedOffline: new Set(),
  queues: new Map(), cmdLog: [], cmdSeq: 1, pullUntil: 0
};

function getLocalIps() {
  const ips = [];
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const n of (list || [])) {
      if (n.family === 'IPv4' && !n.internal) ips.push(n.address);
    }
  }
  return ips.length ? ips : ['127.0.0.1'];
}

function describeAdmsCmd(cmdBody) {
  const s = String(cmdBody || '');
  const pinM = s.match(/PIN=([^\t\s]+)/i);
  const pin = pinM ? pinM[1] : '';
  if (/^DATA UPDATE USERINFO/i.test(s)) return `رفع/تحديث طالب (${pin})`;
  if (/^DATA UPDATE USERPIC/i.test(s)) return `رفع صورة طالب (${pin})`;
  if (/^DATA UPDATE FINGERTMP/i.test(s)) return `نسخ بصمة طالب (${pin})`;
  if (/^DATA UPDATE BIODATA/i.test(s)) return `نسخ بصمة حيوية لطالب (${pin})`;
  if (/^DATA DELETE USERINFO/i.test(s)) return `حذف طالب (${pin})`;
  if (/^DATA QUERY USERINFO/i.test(s)) return 'سحب قائمة الطلاب والأسماء';
  if (/^DATA QUERY FINGERTMP/i.test(s)) return 'سحب قوالب بصمات الأصابع';
  if (/^DATA QUERY BIODATA/i.test(s)) return 'سحب البصمات الحيوية (BIODATA)';
  if (/^DATA QUERY USERPIC/i.test(s)) return 'سحب صور الطلاب';
  if (/^SET OPTION TimeZone=/i.test(s)) return 'ضبط المنطقة الزمنية للجهاز';
  if (/^DATA UPDATE TIMEZONE/i.test(s)) return 'تحديث الحد الزمني للتبصيم';
  if (/^DATA QUERY ATTLOG/i.test(s) || /^CHECK$/i.test(s)) return 'سحب سجلات البصمات';
  if (/^REBOOT$/i.test(s)) return 'إعادة تشغيل الجهاز';
  if (/^INFO$/i.test(s)) return 'فحص حالة وعدّادات الجهاز';
  return s.slice(0, 48);
}

function notifyAdmsProgress() {
  const payload = getAdmsStatusPayload();
  if (mainWin && !mainWin.isDestroyed()) {
    try { mainWin.webContents.send('adms:progress', payload); } catch {}
  }
  if (typeof broadcastShareAdmsChanged === 'function') broadcastShareAdmsChanged();
}

function queueAdmsCmd(sn, cmdBody) {
  if (!sn || !cmdBody) return null;
  let q = admsState.queues.get(sn);
  if (!q) admsState.queues.set(sn, q = []);
  // منع تكرار نفس الأمر المعلّق لنفس الجهاز (يحمي من تضخم الطابور مع عدة أجهزة)
  const dup = q.find(x => x && x.status === 'pending' && x.body === cmdBody);
  if (dup) return dup;
  const id = admsState.cmdSeq++;
  const entry = {
    id, sn, body: cmdBody, cmd: `C:${id}:${cmdBody}`, label: describeAdmsCmd(cmdBody),
    status: 'pending', createdAt: Date.now(), sentAt: 0, doneAt: 0
  };
  q.push(entry);
  if (q.length > 25000) q.splice(0, q.length - 25000);
  admsState.cmdLog.unshift(entry);
  if (admsState.cmdLog.length > 300) admsState.cmdLog.length = 300;
  return entry;
}

function queueAdmsAll(cmdBody, excludeSn) {
  const db = readDbCached();
  const sns = new Set([...admsState.connectedSns, ...((db && db.devices || []).map(d => d.sn).filter(Boolean))]);
  let queued = 0;
  for (const sn of sns) {
    if (excludeSn && sn === excludeSn) continue;
    if (queueAdmsCmd(sn, cmdBody)) queued++;
  }
  notifyAdmsProgress();
  return queued;
}

function queueFullSyncToSn(sn, db) {
  if (!sn || !db) return 0;
  let queued = 0;
  for (const s of (db.students || [])) {
    const id = String(s.id);
    const nm = String(s.name || id).replace(/[\t\r\n]/g, ' ');
    const pri = s.isAdmin ? 14 : 0;
    if (queueAdmsCmd(sn, `DATA UPDATE USERINFO PIN=${id}\tName=${nm}\tPri=${pri}\tPasswd=\tCard=${s.card || ''}\tGrp=1\tTZ=0000000100000000`)) queued++;
    if (s.photo && s.photo.includes(',')) {
      const b64 = s.photo.split(',')[1];
      const sz = Buffer.from(b64, 'base64').length;
      if (queueAdmsCmd(sn, `DATA UPDATE USERPIC PIN=${id}\tFileName=${id}.jpg\tSize=${sz}\tContent=${b64}`)) queued++;
    }
  }
  const tpls = db.fpTemplates || {};
  for (const tp of Object.values(tpls)) {
    if (!tp || !tp.id || !tp.tmp) continue;
    if (queueAdmsCmd(sn, `DATA UPDATE FINGERTMP PIN=${tp.id}\tFID=${tp.fid}\tSize=${tp.size || tp.tmp.length}\tValid=1\tTMP=${tp.tmp}`)) queued++;
  }
  const bios = db.bioTemplates || {};
  for (const bt of Object.values(bios)) {
    if (!bt || !bt.id || !bt.tmp) continue;
    if (queueAdmsCmd(sn, `DATA UPDATE BIODATA Pin=${bt.id}\tNo=${bt.no || '0'}\tIndex=${bt.index || '0'}\tValid=${bt.valid || '1'}\tDuress=${bt.duress || '0'}\tType=${bt.type || '1'}\tMajorVer=${bt.majorVer || '10'}\tMinorVer=${bt.minorVer || '0'}\tFormat=${bt.format || '0'}\tTmp=${bt.tmp}`)) queued++;
  }
  return queued;
}

function parseKvLine(line) {
  const out = {};
  for (const part of line.split('\t')) {
    const idx = part.indexOf('=');
    if (idx > 0) out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  return out;
}

function touchAdmsDevice(db, sn, reqIp) {
  if (!db || !sn) return null;
  if (!Array.isArray(db.devices)) db.devices = [];
  let dev = db.devices.find(d => d.sn === sn);
  const ip = String(reqIp || '').replace(/^::ffff:/, '');
  if (!dev) {
    dev = { id: 'adms-' + sn, name: sn.slice(-4), ip: ip || '0.0.0.0', port: 4370, sn, area: 'ADMS', status: 'online', lastLogTs: 0, lastSync: Date.now(), userCount: 0, logCount: 0 };
    db.devices.push(dev);
    appendActivityLog(db, 'sync', `ADMS: اتصال جهاز بصمة جديد (${sn})`);
  } else {
    dev.status = 'online';
    dev.lastSync = Date.now();
    if (ip && ip !== '127.0.0.1' && (!dev.ip || dev.ip === '0.0.0.0')) dev.ip = ip;
  }
  return dev;
}

// تجميع كتابات ADMS في الذاكرة وكتابتها دفعة واحدة كل 350ms (أقصى حد 1500ms) لتحمل ضغط 4 أجهزة في نفس اللحظة بدون تقطيع
let admsDirtyDb = null, admsFlushT = null, admsFlushFirstTs = 0, admsPendingPunchLog = 0;
function flushAdmsDbNow() {
  if (admsFlushT) { clearTimeout(admsFlushT); admsFlushT = null; }
  admsFlushFirstTs = 0;
  if (!admsDirtyDb) return;
  const toWrite = admsDirtyDb;
  admsDirtyDb = null;
  if (admsPendingPunchLog > 0) {
    appendActivityLog(toWrite, 'sync', `ADMS: استلام ${admsPendingPunchLog} بصمة فورية من أجهزة البصمة`);
    admsPendingPunchLog = 0;
  }
  try {
    writeDbFile(toWrite);
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('db:reload');
  } catch {}
}
function scheduleAdmsFlush() {
  const now = Date.now();
  if (!admsFlushFirstTs) admsFlushFirstTs = now;
  if (now - admsFlushFirstTs >= 1500) { flushAdmsDbNow(); return; }
  if (admsFlushT) clearTimeout(admsFlushT);
  admsFlushT = setTimeout(flushAdmsDbNow, 350);
}

function handleAdmsPostData(sn, table, rawBody, reqIp) {
  const db = admsDirtyDb || readDbFile();
  if (!db) return;
  const dev = touchAdmsDevice(db, sn, reqIp);
  const lines = String(rawBody || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  let dirty = false, newPunches = 0;
  const pullActive = Date.now() < admsState.pullUntil;

  if (table === 'ATTLOG') {
    const punchKeys = new Set((db.punches || []).map(p => p[0] + '|' + p[1]));
    const byId = new Map((db.students || []).map(s => [String(s.id), s]));
    const defDept = db.departments && db.departments[0] ? db.departments[0].id : '';
    for (const line of lines) {
      const cols = line.split('\t');
      if (cols.length < 2) continue;
      const pin = String(cols[0]).trim();
      const ts = new Date(cols[1].trim().replace(' ', 'T')).getTime();
      if (!pin || !isFinite(ts)) continue;
      const k = pin + '|' + ts;
      if (punchKeys.has(k)) continue;
      punchKeys.add(k);
      if (!Array.isArray(db.punches)) db.punches = [];
      db.punches.push([pin, ts, dev ? dev.id : sn]);
      if (!byId.has(pin)) {
        const ns = { id: pin, name: 'طالب ' + pin, dept: defDept, shift: '', fromDevice: true, onDevice: true };
        db.students.push(ns); byId.set(pin, ns);
      } else { byId.get(pin).onDevice = true; }
      dirty = true; newPunches++;
      if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('device:rtPunch', { deviceId: dev ? dev.id : sn, userId: pin, timeMs: ts });
    }
    if (dev && newPunches > 0) dev.logCount = (dev.logCount || 0) + newPunches;
  } else if (table === 'OPERLOG' || table === 'USER' || table === 'USERINFO' || table === 'FINGERTMP' || table === 'USERPIC' || table === 'BIODATA' || table === 'BIOPHOTO') {
    const byId = new Map((db.students || []).map(s => [String(s.id), s]));
    const defDept = db.departments && db.departments[0] ? db.departments[0].id : '';
    if (!db.fpTemplates) db.fpTemplates = {};
    if (!db.bioTemplates) db.bioTemplates = {};
    for (const line of lines) {
      if (line.startsWith('USER ') || line.startsWith('USERINFO ')) {
        // الطلاب والأسماء لا تتغير تلقائياً من الأجهزة إلا عند الضغط على «مزامنة من الأجهزة / سحب الطلاب»
        if (!pullActive) continue;
        const kv = parseKvLine(line.replace(/^(USER|USERINFO)\s+/, ''));
        const pin = kv.PIN;
        if (!pin) continue;
        const nm = kv.Name || '';
        const pri = parseInt(kv.Pri || '0', 10) || 0;
        let st = byId.get(pin);
        if (!st) {
          st = { id: pin, name: nm || ('طالب ' + pin), dept: defDept, shift: '', card: Number(kv.Card || 0) || 0, isAdmin: pri === 14, fromDevice: true, onDevice: true };
          const cnt = countStudentTemplates(db, pin);
          if (cnt > 0) st.fpCount = cnt;
          db.students.push(st); byId.set(pin, st); dirty = true;
        } else {
          st.onDevice = true;
          if (nm && (!st.name || st.name === ('طالب ' + pin))) { st.name = nm; dirty = true; }
          if (pri === 14 && !st.isAdmin) { st.isAdmin = true; dirty = true; }
          const cnt = countStudentTemplates(db, pin);
          if (cnt > 0 && st.fpCount !== cnt) { st.fpCount = cnt; dirty = true; }
        }
      } else if (line.startsWith('FP ') || line.startsWith('FINGERTMP ')) {
        const kv = parseKvLine(line.replace(/^(FP|FINGERTMP)\s+/, ''));
        const pin = kv.PIN, fid = kv.FID || '0', tmp = kv.TMP || '';
        if (!pin || !tmp) continue;
        const key = pin + '|' + fid;
        const prev = db.fpTemplates[key];
        const changed = !prev || prev.tmp !== tmp;
        db.fpTemplates[key] = { id: pin, fid, size: Number(kv.Size || tmp.length), valid: 1, tmp };
        const st = byId.get(pin);
        if (st) {
          st.onDevice = true;
          const cnt = countStudentTemplates(db, pin);
          if (st.fpCount !== cnt) { st.fpCount = cnt; dirty = true; }
        }
        if (changed) {
          dirty = true;
          // نسخ بصمة الإصبع تلقائياً لباقي الأجهزة فقط عند وجود بصمة جديدة أو محدّثة (لمنع التكرار اللانهائي بين الأجهزة)
          queueAdmsAll(`DATA UPDATE FINGERTMP PIN=${pin}\tFID=${fid}\tSize=${kv.Size || tmp.length}\tValid=1\tTMP=${tmp}`, sn);
        }
      } else if (line.startsWith('BIODATA ')) {
        const kv = parseKvLine(line.replace(/^BIODATA\s+/, ''));
        const pin = kv.Pin || kv.PIN, type = kv.Type || '1', no = kv.No || kv.FID || '0', tmp = kv.Tmp || kv.TMP || '';
        if (!pin || !tmp) continue;
        const key = `${pin}|${type}|${no}`;
        const prev = db.bioTemplates[key];
        const changed = !prev || prev.tmp !== tmp;
        db.bioTemplates[key] = {
          id: pin, type, no, index: kv.Index || '0', valid: kv.Valid || '1', duress: kv.Duress || '0',
          majorVer: kv.MajorVer || '10', minorVer: kv.MinorVer || '0', format: kv.Format || '0', tmp
        };
        const st = byId.get(pin);
        if (st) {
          st.onDevice = true;
          const cnt = countStudentTemplates(db, pin);
          if (st.fpCount !== cnt) { st.fpCount = cnt; dirty = true; }
        }
        if (changed) {
          dirty = true;
          queueAdmsAll(`DATA UPDATE BIODATA Pin=${pin}\tNo=${no}\tIndex=${kv.Index || '0'}\tValid=${kv.Valid || '1'}\tDuress=${kv.Duress || '0'}\tType=${type}\tMajorVer=${kv.MajorVer || '10'}\tMinorVer=${kv.MinorVer || '0'}\tFormat=${kv.Format || '0'}\tTmp=${tmp}`, sn);
        }
      } else if (line.startsWith('USERPIC ') || line.startsWith('BIOPHOTO ')) {
        const kv = parseKvLine(line.replace(/^(USERPIC|BIOPHOTO)\s+/, ''));
        const pin = kv.PIN || (kv.FileName ? kv.FileName.replace(/\.\w+$/, '') : '');
        const content = kv.Content || '';
        if (!pin || !content) continue;
        const st = byId.get(pin);
        if (st && (pullActive || !st.photo)) {
          st.photo = 'data:image/jpeg;base64,' + content;
          dirty = true;
        }
      }
    }
    if (dev) dev.userCount = (db.students || []).length;
  }

  if (dirty) {
    admsDirtyDb = db;
    if (newPunches > 0) admsPendingPunchLog += newPunches;
    scheduleAdmsFlush();
  }
}

function stopAdmsServer() {
  admsState.running = false;
  if (admsState.server) { try { admsState.server.close(); } catch {} admsState.server = null; }
}

function startAdmsServer() {
  stopAdmsServer();
  const db = readDbFile();
  if (db && Array.isArray(db.devices) && db.devices.length) {
    let ch = false;
    for (const d of db.devices) {
      if (d.status !== 'offline') { d.status = 'offline'; ch = true; }
    }
    if (ch) writeDbFile(db);
  }
  const cfg = (db && db.settings && db.settings.adms) || { enabled: true, port: 80 };
  if (cfg.enabled === false) { admsState.error = ''; return; }
  const port = Math.max(1, Math.min(65535, Number(cfg.port) || 80));
  admsState.port = port;
  admsState.error = '';

  const srv = http.createServer((req, res) => {
    try {
      const u = new URL(req.url || '/', `http://localhost:${port}`);
      const pathname = u.pathname.toLowerCase();
      const sn = u.searchParams.get('SN') || '';
      const table = (u.searchParams.get('table') || '').toUpperCase();
      if (sn) {
        admsState.connectedSns.add(sn);
        admsState.lastSeen.set(sn, Date.now());
        if (admsState.alertedOffline.has(sn)) {
          admsState.alertedOffline.delete(sn);
          const curDb = readDbFile();
          if (curDb) {
            const dev = touchAdmsDevice(curDb, sn, req.socket.remoteAddress);
            const nm = dev ? dev.name : sn;
            appendActivityLog(curDb, 'sync', `ADMS: عودة اتصال جهاز البصمة ${nm} (${sn})`);
            writeDbFile(curDb);
            if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('db:reload');
            showDesktopNotif('عودة اتصال جهاز البصمة', `عاد اتصال الجهاز ${nm} (${sn})`, 'devices');
            const tg = getTgConfig(curDb);
            if (tg.enabled && tg.token && tg.whitelist.length) {
              for (const wu of tg.whitelist) tgCall(tg.token, 'sendMessage', { chat_id: wu.id, text: `✅ عاد اتصال جهاز البصمة «${nm}» (SN: ${sn})` }).catch(() => {});
            }
          }
        }
      }

      if (pathname === '/iclock/cdata' && req.method === 'GET') {
        const curDb = readDbFile();
        if (curDb && sn) {
          touchAdmsDevice(curDb, sn, req.socket.remoteAddress);
          writeDbFile(curDb);
          if (!admsState.syncedSns.has(sn)) {
            admsState.syncedSns.add(sn);
            if (isAutoPushEnabled(curDb)) queueFullSyncToSn(sn, curDb);
          }
          if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('db:reload');
        }
        const tz = getAdmsTimezone(curDb);
        const reply = [
          `GET OPTION FROM: ${sn}`,
          'ATTLOGStamp=0',
          'OPERLOGStamp=0',
          'ATTPHOTOStamp=0',
          'ErrorDelay=30',
          'Delay=5',
          'TransTimes=00:00;14:05',
          'TransInterval=1',
          'TransFlag=TransData AttLog\tOpLog\tAttPhoto\tEnrollUser\tChgUser\tEnrollFP\tChgFP\tUserPic\tBioData',
          `TimeZone=${tz}`,
          'Realtime=1',
          'Encrypt=0'
        ].join('\n') + '\n';
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(reply);
        return;
      }

      if (pathname === '/iclock/cdata' && req.method === 'POST') {
        const chunks = [];
        req.on('data', c => chunks.push(c));
        req.on('end', () => {
          try { handleAdmsPostData(sn, table, Buffer.concat(chunks).toString('utf8'), req.socket.remoteAddress); } catch {}
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end('OK');
        });
        return;
      }

      if (pathname === '/iclock/getrequest' && req.method === 'GET') {
        const q = admsState.queues.get(sn);
        if (q && q.length) {
          const picked = [];
          while (q.length && picked.length < 15) {
            const item = q.shift();
            if (item && item.status === 'pending') {
              item.status = 'sent';
              item.sentAt = Date.now();
              picked.push(item.cmd);
            }
          }
          if (picked.length) {
            notifyAdmsProgress();
            res.writeHead(200, { 'Content-Type': 'text/plain' });
            res.end(picked.join('\n') + '\n');
            return;
          }
        }
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('OK');
        return;
      }

      if (pathname === '/iclock/devicecmd' && req.method === 'POST') {
        const chunks = [];
        req.on('data', c => chunks.push(c));
        req.on('end', () => {
          try {
            const body = Buffer.concat(chunks).toString('utf8');
            const matches = body.matchAll(/ID=(\d+)/gi);
            let updated = false;
            for (const m of matches) {
              const cid = Number(m[1]);
              const entry = admsState.cmdLog.find(x => x.id === cid);
              if (entry && entry.status !== 'cancelled') {
                entry.status = 'done';
                entry.doneAt = Date.now();
                updated = true;
              }
            }
            // قراءة عدّادات الجهاز الفعلية عند الرد على أمر INFO (بدون مزامنة أو نسخ)
            const uM = body.match(/UserCount\s*=\s*(\d+)/i);
            const fM = body.match(/FPCount\s*=\s*(\d+)/i);
            const tM = body.match(/(?:TransactionCount|AttLogCount)\s*=\s*(\d+)/i);
            if (sn && (uM || fM || tM)) {
              const curDb = admsDirtyDb || readDbFile();
              if (curDb) {
                const dev = touchAdmsDevice(curDb, sn, req.socket.remoteAddress);
                if (dev) {
                  if (uM) dev.userCount = Number(uM[1]);
                  if (fM) dev.fpCount = Number(fM[1]);
                  if (tM) dev.logCount = Number(tM[1]);
                  admsDirtyDb = curDb;
                  scheduleAdmsFlush();
                }
              }
            }
            if (updated) notifyAdmsProgress();
          } catch {}
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end('OK');
        });
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('HawazinTime ADMS Server Running');
    } catch {
      try { res.writeHead(200); res.end('OK'); } catch {}
    }
  });

  srv.on('error', err => {
    admsState.running = false;
    admsState.error = err.code === 'EADDRINUSE' ? `المنفذ ${port} مستخدم بالفعل` : errText(err);
  });
  srv.listen(port, '0.0.0.0', () => {
    admsState.running = true;
    admsState.error = '';
  });
  admsState.server = srv;
}

function getAdmsStatusPayload() {
  const now = Date.now();
  const sns = new Set([...admsState.connectedSns, ...admsState.lastSeen.keys(), ...admsState.queues.keys()]);
  let totalPending = 0;
  const devices = [...sns].map(sn => {
    const lastSeen = admsState.lastSeen.get(sn) || 0;
    const online = lastSeen > 0 && (now - lastSeen) <= 90000 && !admsState.alertedOffline.has(sn);
    const pend = (admsState.queues.get(sn) || []).filter(x => x.status === 'pending').length;
    const recentSent = admsState.cmdLog.some(x => x.sn === sn && x.status === 'sent' && (now - x.sentAt) <= 15000);
    const transferring = online && (pend > 0 || recentSent || now < admsState.pullUntil);
    totalPending += pend;
    return {
      sn,
      lastSeen,
      pending: pend,
      online,
      transferring,
      state: !online ? 'offline' : (transferring ? 'transferring' : 'online'),
      offline: !online
    };
  });
  return {
    running: admsState.running,
    port: admsState.port,
    ips: getLocalIps(),
    connected: devices.filter(x => x.online).map(x => x.sn),
    devices,
    totalPending,
    pullActive: now < admsState.pullUntil,
    cmdLog: admsState.cmdLog.slice(0, 120).map(x => ({
      id: x.id, sn: x.sn, label: x.label, status: x.status,
      createdAt: x.createdAt, sentAt: x.sentAt, doneAt: x.doneAt
    })),
    error: admsState.error
  };
}
ipcMain.handle('adms:status', async () => {
  const c = isClientConnectedCfg();
  if (c) {
    try {
      const res = await fetchT(`${hostBaseUrl(c.hostIp, c.hostPort)}/share/adms/status`, {
        headers: { 'x-share-token': c.token, 'x-app-version': app.getVersion() }
      });
      if (res.ok) return await res.json();
    } catch {}
  }
  return getAdmsStatusPayload();
});
ipcMain.handle('adms:restart', () => {
  startAdmsServer();
  return getAdmsStatusPayload();
});
ipcMain.handle('adms:syncAll', async (_e, opts) => {
  if (isClientConnectedCfg()) return await proxyAdmsToHost('pushToDevices', opts || {});
  const db = readDbCached();
  const sns = resolveTargetSns(opts, db);
  let queued = 0;
  for (const sn of sns) queued += queueFullSyncToSn(sn, db);
  notifyAdmsProgress();
  return { ok: sns.length > 0, count: sns.length, queued };
});
ipcMain.handle('adms:pushToDevices', async (_e, opts) => {
  if (isClientConnectedCfg()) return await proxyAdmsToHost('pushToDevices', opts || {});
  const db = readDbCached();
  const sns = resolveTargetSns(opts, db);
  let queued = 0;
  for (const sn of sns) queued += queueFullSyncToSn(sn, db);
  notifyAdmsProgress();
  return { ok: sns.length > 0, count: sns.length, queued };
});
ipcMain.handle('adms:pullFromDevices', async (_e, opts) => {
  if (isClientConnectedCfg()) return await proxyAdmsToHost('pullFromDevices', opts || {});
  const db = readDbCached();
  const sns = resolveTargetSns(opts, db);
  admsState.pullUntil = Date.now() + 5 * 60 * 1000;
  let queued = 0;
  for (const sn of sns) {
    if (queueAdmsCmd(sn, 'DATA QUERY USERINFO')) queued++;
    if (queueAdmsCmd(sn, 'DATA QUERY FINGERTMP')) queued++;
    if (queueAdmsCmd(sn, 'DATA QUERY BIODATA')) queued++;
    if (queueAdmsCmd(sn, 'DATA QUERY USERPIC')) queued++;
    if (queueAdmsCmd(sn, 'CHECK')) queued++;
  }
  notifyAdmsProgress();
  return { ok: sns.length > 0, count: sns.length, queued };
});
ipcMain.handle('adms:syncTime', async (_e, opts) => {
  if (isClientConnectedCfg()) return await proxyAdmsToHost('syncTime', opts || {});
  const db = readDbCached();
  const sns = resolveTargetSns(opts, db);
  const tz = (opts && opts.timezone !== undefined && isFinite(Number(opts.timezone))) ? Number(opts.timezone) : getAdmsTimezone(db);
  let queued = 0;
  for (const sn of sns) {
    if (queueAdmsCmd(sn, `SET OPTION TimeZone=${tz}`)) queued++;
    if (queueAdmsCmd(sn, 'CHECK')) queued++;
  }
  notifyAdmsProgress();
  return { ok: sns.length > 0, count: sns.length, queued, timezone: tz };
});
ipcMain.handle('adms:syncCutoff', async (_e, opts) => {
  if (isClientConnectedCfg()) return await proxyAdmsToHost('syncCutoff', opts || {});
  const db = readDbCached();
  const sns = resolveTargetSns(opts, db);
  const cmd = buildCutoffTimezoneCmd(db);
  let queued = 0;
  for (const sn of sns) {
    if (queueAdmsCmd(sn, cmd)) queued++;
  }
  notifyAdmsProgress();
  return { ok: sns.length > 0, count: sns.length, queued, enabled: Boolean(db && db.settings && db.settings.deviceCutoffEnabled) };
});
ipcMain.handle('adms:cancelCmd', async (_e, { id }) => {
  if (isClientConnectedCfg()) return await proxyAdmsToHost('cancelCmd', { id });
  const cid = Number(id);
  const entry = admsState.cmdLog.find(x => x.id === cid);
  if (entry && entry.status === 'pending') {
    entry.status = 'cancelled';
    const q = admsState.queues.get(entry.sn);
    if (q) {
      const idx = q.findIndex(x => x.id === cid);
      if (idx >= 0) q.splice(idx, 1);
    }
    notifyAdmsProgress();
    return { ok: true };
  }
  return { ok: false };
});
ipcMain.handle('adms:cancelAll', async (_e, opts) => {
  if (isClientConnectedCfg()) return await proxyAdmsToHost('cancelAll', opts || {});
  const targetSn = opts && opts.sn ? String(opts.sn) : '';
  let cancelled = 0;
  for (const [sn, q] of admsState.queues.entries()) {
    if (targetSn && sn !== targetSn) continue;
    for (const item of q) {
      if (item.status === 'pending') { item.status = 'cancelled'; cancelled++; }
    }
    q.length = 0;
  }
  notifyAdmsProgress();
  return { ok: true, cancelled };
});
ipcMain.handle('adms:reboot', async (_e, { sn }) => {
  if (isClientConnectedCfg()) return await proxyAdmsToHost('reboot', { sn });
  if (!sn) return { ok: false };
  queueAdmsCmd(String(sn), 'REBOOT');
  notifyAdmsProgress();
  return { ok: true };
});
function tcpProbeHost(ip, port, timeoutMs = 2000) {
  return new Promise(resolve => {
    if (!ip || ip === '0.0.0.0') return resolve(false);
    const sock = net.createConnection({ host: ip, port: Number(port) || 4370 });
    let done = false;
    const finish = ok => { if (!done) { done = true; try { sock.destroy(); } catch {} resolve(ok); } };
    sock.setTimeout(timeoutMs, () => finish(false));
    sock.once('connect', () => finish(true));
    sock.once('error', () => finish(false));
  });
}
async function probeAdmsDeviceImpl(opts) {
  const sn = String((opts && opts.sn) || '').trim();
  const ip = String((opts && opts.ip) || '').trim();
  const port = Number((opts && opts.port) || 4370);
  const now = Date.now();
  const lastSeen = sn ? (admsState.lastSeen.get(sn) || 0) : 0;
  const admsOnline = Boolean(sn && lastSeen > 0 && (now - lastSeen) <= 90000 && !admsState.alertedOffline.has(sn));
  if (admsOnline) {
    queueAdmsCmd(sn, 'INFO');
    notifyAdmsProgress();
    return { ok: true, online: true, admsOnline: true, message: 'الجهاز متصل بسيرفر ADMS — تم طلب تحديث عدد الطلاب والبصمات بدون مزامنة' };
  }
  const lanOk = await tcpProbeHost(ip, port, 2000);
  if (sn) { queueAdmsCmd(sn, 'INFO'); notifyAdmsProgress(); }
  if (lanOk) {
    return { ok: true, online: false, lanReachable: true, message: `الجهاز متاح على الشبكة (${ip}) لكنه غير متصل بسيرفر ADMS بعد — تأكد من إعدادات السيرفر السحابي في الجهاز` };
  }
  return { ok: false, online: false, lanReachable: false, message: `تعذر الوصول للجهاز (${ip || sn}) — تأكد من تشغيله وتوصيله بالشبكة` };
}
ipcMain.handle('adms:probeDevice', async (_e, opts) => {
  if (isClientConnectedCfg()) return await proxyAdmsToHost('probeDevice', opts || {});
  return await probeAdmsDeviceImpl(opts || {});
});

// ---------- تثبيت عنوان IP ثابت للكمبيوتر (Windows) ----------
function prefixToMask(prefix) {
  const p = Math.max(0, Math.min(32, Number(prefix) || 24));
  const mask = p === 0 ? 0 : (~0 << (32 - p)) >>> 0;
  return [(mask >>> 24) & 255, (mask >>> 16) & 255, (mask >>> 8) & 255, mask & 255].join('.');
}

ipcMain.handle('net:getInfo', () => new Promise(resolve => {
  // 1) قراءة فورية ومضمونة من os.networkInterfaces()
  let fallback = null;
  const nets = os.networkInterfaces();
  for (const [adapter, list] of Object.entries(nets)) {
    for (const n of (list || [])) {
      if (n.family === 'IPv4' && !n.internal && !n.address.startsWith('169.254.')) {
        fallback = { adapter, ip: n.address, mask: n.netmask || '255.255.255.0', gateway: '', dns: '8.8.8.8', dhcp: '' };
        if (/wi-?fi|ethernet|wlan|eth/i.test(adapter)) break;
      }
    }
    if (fallback && /wi-?fi|ethernet|wlan|eth/i.test(fallback.adapter)) break;
  }
  const { execFile } = require('child_process');
  const ps = `try {
  $cfg = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -ne $null -and $_.NetAdapter.Status -eq 'Up' } | Select-Object -First 1
  if (-not $cfg) { $cfg = Get-NetIPConfiguration | Where-Object { $_.IPv4Address -ne $null } | Select-Object -First 1 }
  if ($cfg) {
    $ip = $cfg.IPv4Address | Select-Object -First 1
    $gw = ($cfg.IPv4DefaultGateway | Select-Object -First 1).NextHop
    $dns = ($cfg.DNSServer | Where-Object { $_.AddressFamily -eq 2 } | Select-Object -First 1).ServerAddresses | Select-Object -First 1
    $iface = Get-NetIPInterface -InterfaceIndex $cfg.InterfaceIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue
    [PSCustomObject]@{
      adapter = [string]$cfg.InterfaceAlias
      ip = if ($ip) { [string]$ip.IPAddress } else { '' }
      prefix = if ($ip) { [int]$ip.PrefixLength } else { 24 }
      gateway = if ($gw) { [string]$gw } else { '' }
      dns = if ($dns) { [string]$dns } else { '8.8.8.8' }
      dhcp = if ($iface) { [string]$iface.Dhcp } else { '' }
    } | ConvertTo-Json -Compress
  }
} catch {}`;
  execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], { timeout: 7000 }, (err, stdout) => {
    try {
      const txt = String(stdout || '').trim();
      if (txt && txt.startsWith('{')) {
        const data = JSON.parse(txt);
        if (data && data.ip) {
          data.mask = prefixToMask(data.prefix);
          return resolve({ ok: true, ...data });
        }
      }
    } catch {}
    if (fallback) {
      // استنتاج البوابة الافتراضية تلقائياً (.1) كاحتياط
      const parts = fallback.ip.split('.');
      if (parts.length === 4) fallback.gateway = `${parts[0]}.${parts[1]}.${parts[2]}.1`;
      return resolve({ ok: true, ...fallback });
    }
    resolve({ ok: false, error: 'لا يوجد اتصال شبكة نشط' });
  });
}));

ipcMain.handle('net:setStaticIp', (_e, { adapter, ip, mask, gateway, dns }) => new Promise(resolve => {
  if (!adapter || !ip || !mask) return resolve({ ok: false, error: 'بيانات الشبكة غير مكتملة' });
  const { execFile } = require('child_process');
  const safe = s => String(s || '').replace(/["'`$;|&]/g, '');
  const ad = safe(adapter), i = safe(ip), m = safe(mask), g = safe(gateway), d = safe(dns || '8.8.8.8');
  const cmds = [
    `netsh interface ip set address name="${ad}" static ${i} ${m}${g ? ' ' + g : ''}`,
    `if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }`,
    `netsh interface ip set dns name="${ad}" static ${d}`,
    `exit $LASTEXITCODE`
  ].join(' ; ');
  const ps = `$p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -ArgumentList '-NoProfile','-Command','${cmds.replace(/'/g, "''")}'; exit $p.ExitCode`;
  execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], { timeout: 30000 }, err => {
    if (err) return resolve({ ok: false, error: 'تعذر تثبيت الـ IP أو تم إلغاء صلاحيات المسؤول' });
    resolve({ ok: true });
  });
}));

ipcMain.handle('net:setDhcp', (_e, { adapter }) => new Promise(resolve => {
  if (!adapter) return resolve({ ok: false, error: 'اسم المحول غير معروف' });
  const { execFile } = require('child_process');
  const ad = String(adapter || '').replace(/["'`$;|&]/g, '');
  const cmds = `netsh interface ip set address name="${ad}" dhcp ; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } ; netsh interface ip set dns name="${ad}" dhcp ; exit $LASTEXITCODE`;
  const ps = `$p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -ArgumentList '-NoProfile','-Command','${cmds.replace(/'/g, "''")}'; exit $p.ExitCode`;
  execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], { timeout: 30000 }, err => {
    if (err) return resolve({ ok: false, error: 'تعذر إعادة DHCP أو تم إلغاء صلاحيات المسؤول' });
    resolve({ ok: true });
  });
}));

// ---------- تنبيه انتهاء التنشيط قبل 3 أيام عبر التيليجرام ----------
async function checkLicenseExpiryAlert() {
  try {
    const db = readDbFile();
    if (!db || !db.settings || !db.settings.license || !db.settings.license.expiresAt) return;
    const lic = db.settings.license;
    const daysLeft = Math.ceil((lic.expiresAt - Date.now()) / 86400000);
    const today = todayKeyLocal();
    if (daysLeft <= 3 && lic.lastWarnDate !== today) {
      const tg = getTgConfig(db);
      if (tg.enabled && tg.token && tg.whitelist.length) {
        const msg = daysLeft <= 0
          ? '⛔ تنبيه: انتهت صلاحية تنشيط برنامج HawazinTime! يرجى إدخال رمز تنشيط جديد من صفحة «حول».'
          : `⚠️ تنبيه: تبقى ${daysLeft} ${daysLeft === 1 ? 'يوم' : 'أيام'} على انتهاء تنشيط برنامج HawazinTime! يرجى تجديد الرمز من صفحة «حول».`;
        for (const wu of tg.whitelist) {
          await tgCall(tg.token, 'sendMessage', { chat_id: wu.id, text: msg }).catch(() => {});
        }
        lic.lastWarnDate = today;
        writeDbFile(db);
      }
    }
  } catch {}
}

function checkAdmsHeartbeat() {
  try {
    if (!admsState.running || !admsState.lastSeen.size) return;
    const now = Date.now();
    const overdue = [];
    for (const [sn, ts] of admsState.lastSeen.entries()) {
      if (now - ts > 300000 && !admsState.alertedOffline.has(sn)) overdue.push(sn);
    }
    if (!overdue.length) return;
    const db = readDbFile();
    if (!db) return;
    let dirty = false;
    const tg = getTgConfig(db);
    for (const sn of overdue) {
      admsState.alertedOffline.add(sn);
      const dev = (db.devices || []).find(d => d.sn === sn);
      const nm = dev ? dev.name : sn;
      if (dev) { dev.status = 'offline'; dirty = true; }
      appendActivityLog(db, 'sync', `تنبيه: انقطع اتصال جهاز البصمة ${nm} (${sn})`);
      dirty = true;
      showDesktopNotif('انقطاع جهاز بصمة — HawazinTime', `انقطع اتصال الجهاز ${nm} (${sn}) عن السيرفر`, 'devices');
      if (tg.enabled && tg.token && tg.whitelist.length) {
        for (const wu of tg.whitelist) {
          tgCall(tg.token, 'sendMessage', { chat_id: wu.id, text: `⚠️ تنبيه: انقطع اتصال جهاز البصمة «${nm}» (SN: ${sn}) عن السيرفر!` }).catch(() => {});
        }
      }
    }
    if (dirty) {
      writeDbFile(db);
      if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('db:reload');
    }
  } catch {}
}

// ---------- مشاركة الصلاحية عبر الشبكة المحلية (LAN Share + UDP Discovery) ----------
const shareState = {
  httpSrv: null,
  udpSock: null,
  hostId: crypto.randomBytes(6).toString('hex'),
  requests: new Map(), // clientId -> { clientId, clientName, ip, status, pin, token, createdAt }
  peers: new Map(),    // hostId -> { hostId, hostName, ip, port, lastSeen }
  sseClients: new Map(), // res -> { token, clientId }
  clientSeen: new Map(), // clientId -> آخر طلب (للاتصال عبر الأنفاق بدون SSE)
  rev: 1,
  clientReq: null,
  clientReconnT: null,
  bcastTimer: null
};

function broadcastShareDbChanged() {
  shareState.rev++;
  const msg = `data: ${JSON.stringify({ type: 'db', rev: shareState.rev })}\n\n`;
  for (const res of [...shareState.sseClients.keys()]) {
    try { res.write(msg); } catch { shareState.sseClients.delete(res); }
  }
}

function broadcastShareAdmsChanged() {
  shareState.admsRev = (shareState.admsRev || 0) + 1;
  const msg = `data: ${JSON.stringify({ type: 'adms', payload: getAdmsStatusPayload() })}\n\n`;
  for (const res of [...shareState.sseClients.keys()]) {
    try { res.write(msg); } catch { shareState.sseClients.delete(res); }
  }
}

function stopClientSyncStream() {
  shareState.clientGen = (shareState.clientGen || 0) + 1;
  if (shareState.clientReconnT) { clearTimeout(shareState.clientReconnT); shareState.clientReconnT = null; }
  if (shareState.clientReq) { try { shareState.clientReq.destroy(); } catch {} shareState.clientReq = null; }
}

// أنفاق Cloudflare السريعة (trycloudflare) ما تدعم SSE — نستخدم استطلاع خفيف لرقم مراجعة البيانات بدلاً منه
function startClientPoll(gen, lastRev) {
  let fails = 0;
  const tick = async () => {
    if (gen !== shareState.clientGen) return;
    const c = readConnectCfg();
    if (!c.enabled || !c.hostIp || !c.token) return;
    let next = 3000;
    try {
      const res = await fetchT(`${hostBaseUrl(c.hostIp, c.hostPort)}/share/rev?adms=${encodeURIComponent(shareState.lastAdmsRev || 0)}`, { headers: { 'x-share-token': c.token, 'x-app-version': app.getVersion() } }, 12000);
      if (gen !== shareState.clientGen) return;
      if (res.status === 426) {
        const j = await res.json().catch(() => ({}));
        if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('share:versionMismatch', { hostVersion: j.hostVersion || '', clientVersion: app.getVersion() });
        return;
      }
      if (res.status === 409) { await disconnectBusyHost(res); return; }
      if (res.status === 401) {
        c.token = ''; writeConnectCfg(c);
        if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('share:revoked');
        notifyShareUpdate();
        return;
      }
      if (!res.ok) throw new Error('bad status');
      const j = await res.json().catch(() => ({}));
      if (mainWin && !mainWin.isDestroyed()) {
        if (shareState.clientOffline) mainWin.webContents.send('share:hostOffline', false);
        if (lastRev !== null && j.rev !== lastRev) mainWin.webContents.send('db:reload');
        if (j.adms) mainWin.webContents.send('adms:progress', j.adms);
      }
      if (j.admsRev !== undefined) shareState.lastAdmsRev = j.admsRev;
      shareState.clientOffline = false;
      fails = 0;
      lastRev = j.rev;
    } catch {
      if (gen !== shareState.clientGen) return;
      // النفق أحياناً يتأخر — ما نعرض شاشة «غير متصل» إلا بعد فشل متكرر
      fails++;
      if (fails >= 3 && !shareState.clientOffline) {
        if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('share:hostOffline', true);
        shareState.clientOffline = true;
      }
      next = 4000;
    }
    shareState.clientReconnT = setTimeout(tick, next);
  };
  shareState.clientReconnT = setTimeout(tick, 0);
}

function startClientSyncStream() {
  stopClientSyncStream();
  const c = readConnectCfg();
  if (!c.enabled || !c.hostIp || !c.token) return;
  if (/^https:/i.test(hostBaseUrl(c.hostIp, c.hostPort))) {
    shareState.clientOffline = false;
    return startClientPoll(shareState.clientGen, null);
  }
  const url =`${hostBaseUrl(c.hostIp, c.hostPort)}/share/events?token=${encodeURIComponent(c.token)}&ver=${encodeURIComponent(app.getVersion())}`;
  try {
    const getter = /^https:/i.test(url) ? https : http;
    const req = getter.get(url, res => {
      if (res.statusCode === 426) {
        const ch = [];
        res.on('data', d => ch.push(d));
        res.on('end', () => {
          let hv = '';
          try { hv = JSON.parse(Buffer.concat(ch).toString('utf8')).hostVersion || ''; } catch {}
          if (mainWin && !mainWin.isDestroyed()) {
            mainWin.webContents.send('share:versionMismatch', { hostVersion: hv, clientVersion: app.getVersion() });
          }
        });
        stopClientSyncStream();
        return;
      }
      if (res.statusCode === 409) {
        const ch = [];
        res.on('data', d => ch.push(d));
        res.on('end', () => { disconnectBusyHost({ json: async () => JSON.parse(Buffer.concat(ch).toString('utf8') || '{}') }); });
        return;
      }
      if (res.statusCode === 401) {
        c.token = '';
        writeConnectCfg(c);
        if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('share:revoked');
        stopClientSyncStream();
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('share:hostOffline', true);
        shareState.clientReconnT = setTimeout(startClientSyncStream, 2500);
        return;
      }
      if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('share:hostOffline', false);
      let buf = '';
      res.on('data', chunk => {
        buf += chunk.toString('utf8');
        const parts = buf.split('\n\n');
        buf = parts.pop() || '';
        for (const part of parts) {
          const line = part.split('\n').find(l => l.startsWith('data:'));
          if (!line) continue;
          try {
            const ev = JSON.parse(line.slice(5).trim());
            if (ev.type === 'revoked') {
              c.token = '';
              writeConnectCfg(c);
              if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('share:revoked');
              stopClientSyncStream();
              return;
            }
            if (ev.type === 'db' && mainWin && !mainWin.isDestroyed()) {
              mainWin.webContents.send('db:reload');
            }
            if (ev.type === 'adms' && ev.payload && mainWin && !mainWin.isDestroyed()) {
              mainWin.webContents.send('adms:progress', ev.payload);
            }
          } catch {}
        }
      });
      res.on('end', () => {
        const cur = readConnectCfg();
        if (cur.enabled && cur.token) {
          if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('share:hostOffline', true);
          shareState.clientReconnT = setTimeout(startClientSyncStream, 2500);
        }
      });
    });
    req.on('error', () => {
      const cur = readConnectCfg();
      if (cur.enabled && cur.token) {
        if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('share:hostOffline', true);
        shareState.clientReconnT = setTimeout(startClientSyncStream, 2500);
      }
    });
    shareState.clientReq = req;
  } catch {
    shareState.clientReconnT = setTimeout(startClientSyncStream, 2500);
  }
}

function notifyShareUpdate() {
  if (mainWin && !mainWin.isDestroyed()) {
    try { mainWin.webContents.send('share:update', getShareStatusPayload()); } catch {}
    if (typeof notifyVnetUpdate === 'function') notifyVnetUpdate();
  }
}

function getShareAuthCfg(db) {
  const s = (db && db.settings && db.settings.shareAuth) || {};
  return {
    passwordOnly: !!s.passwordOnly,
    password: (s.password !== undefined && String(s.password).trim()) ? String(s.password).trim() : 'HA20ZN30'
  };
}

function getShareStatusPayload() {
  const db = readDbCached();
  const now = Date.now();
  const c = readConnectCfg();
  const clients = (db && db.settings && Array.isArray(db.settings.sharedClients)) ? db.settings.sharedClients : [];
  const auth = getShareAuthCfg(db);
  const peers = [];
  if (vnetState.running) {
    const myCid = c.clientId;
    for (const vp of (vnetState.peers || [])) {
      if (vp.isSelf || !vp.url) continue;
      peers.push({
        hostId: 'vnet-' + (vp.clientId || vp.hostname),
        hostName: `${vp.hostname} (${vp.isHost ? 'مدير الشبكة' : 'عضو بالشبكة'})`,
        ip: vp.url,
        realIp: vp.ipv4 || '-',
        port: 443,
        isVnet: true
      });
    }
  }
  for (const [hid, p] of shareState.peers.entries()) {
    if (String(hid).startsWith('vnet-')) continue;
    if (now - p.lastSeen > 15000) { shareState.peers.delete(hid); continue; }
    if (hid === shareState.hostId) continue;
    peers.push(p);
  }
  const requests = [...shareState.requests.values()]
    .filter(r => r.status === 'pending' || r.status === 'pin_ready')
    .sort((a, b) => b.createdAt - a.createdAt);
  return {
    hostName: os.hostname(),
    ips: getLocalIps(),
    port: SHARE_HTTP_PORT,
    connectMode: c,
    auth,
    peers,
    requests,
    clients: clients.map(x => ({ clientId: x.clientId, clientName: x.clientName, ip: x.ip, approvedAt: x.approvedAt })),
    vnet: {
      running: vnetState.running,
      mode: (c.vnet && c.vnet.mode) || '',
      name: (c.vnet && c.vnet.name) || '',
      hostReachable: vnetState.hostReachable,
      hostName: vnetState.hostName,
      proxyPort: SHARE_HTTP_PORT,
      peers: vnetState.peers
    }
  };
}

// الأجهزة المتصلة بلوحتي حالياً (اتصال SSE مفتوح أو طلب خلال آخر 20 ثانية)
function activeShareClientIds() {
  const now = Date.now();
  const ids = new Set();
  for (const meta of shareState.sseClients.values()) if (meta && meta.clientId) ids.add(meta.clientId);
  for (const [cid, ts] of shareState.clientSeen.entries()) {
    if (now - ts <= 20000) ids.add(cid); else shareState.clientSeen.delete(cid);
  }
  return ids;
}
// منع الاتصال العكسي: إذا هذا الجهاز متصل بلوحة جهاز ثاني، ما يقدر أحد يتصل بلوحته في نفس الوقت
function reverseConnectBlock(requesterId) {
  const c = readConnectCfg();
  if (c.enabled && c.token && requesterId && c.hostClientId && c.hostClientId === requesterId) {
    return `الجهاز «${os.hostname()}» متصل حالياً بلوحتك — لا يمكن الاتصال بلوحته في نفس الوقت`;
  }
  return '';
}

function isHostActivated(db) {
  return Boolean(db && db.settings && db.settings.license && db.settings.license.expiresAt && db.settings.license.expiresAt > Date.now());
}

function startShareServer() {
  if (!shareState.httpSrv) {
    const srv = http.createServer((req, res) => {
      const sendJson = (code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(obj));
      };
      try {
        const u = new URL(req.url || '/', `http://localhost:${SHARE_HTTP_PORT}`);
        const p = u.pathname;
        const reqIp = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');

        if (p === '/share/info' && req.method === 'GET') {
          const db = readDbCached();
          return sendJson(200, { ok: true, hostId: shareState.hostId, hostClientId: readConnectCfg().clientId, hostName: os.hostname(), hostVersion: app.getVersion(), port: SHARE_HTTP_PORT, activated: isHostActivated(db), ips: getLocalIps() });
        }

        if (p === '/share/vnet/check' && req.method === 'GET') {
          const h = u.searchParams.get('host') || '';
          const ip = u.searchParams.get('ip') || reqIp;
          const sec = u.searchParams.get('sec') || '';
          const c = readConnectCfg();
          const expectedSec = (c.vnet && c.vnet.name && c.vnet.secret) ? vnetSecretHash(c.vnet.name, c.vnet.secret) : '';
          const badSecret = Boolean(expectedSec && sec && sec !== expectedSec);
          return sendJson(200, { ok: true, kicked: isVnetKicked(h, ip), badSecret, hostName: os.hostname() });
        }

        const authClient = (allowQuery = false) => {
          const token = (allowQuery ? u.searchParams.get('token') : '') || req.headers['x-share-token'] || '';
          const cVer = (allowQuery ? u.searchParams.get('ver') : '') || req.headers['x-app-version'] || '';
          const hVer = app.getVersion();
          if (cVer && cVer !== hVer) { sendJson(426, { ok: false, error: 'version_mismatch', hostVersion: hVer, clientVersion: cVer }); return null; }
          const db = readDbCached();
          const client = token && db && db.settings && Array.isArray(db.settings.sharedClients) && db.settings.sharedClients.find(x => x.token === token);
          if (!client) { sendJson(401, { ok: false, error: 'Unauthorized' }); return null; }
          // إذا هذا الجهاز صار متصلاً بلوحة جهاز آخر، نوقف أي جلسة عكسية قائمة عليه
          const blk = reverseConnectBlock(client.clientId);
          if (blk) { sendJson(409, { ok: false, error: blk, busy: true }); return null; }
          shareState.clientSeen.set(client.clientId, Date.now());
          return { db, client, hVer };
        };

        if (p === '/share/status' && req.method === 'GET') {
          const cid = u.searchParams.get('clientId') || '';
          const r = shareState.requests.get(cid);
          if (!r) {
            const db = readDbCached();
            const ex = (db && db.settings && Array.isArray(db.settings.sharedClients)) ? db.settings.sharedClients.find(x => x.clientId === cid) : null;
            if (ex) return sendJson(200, { status: 'approved', hostName: os.hostname() });
            return sendJson(200, { status: 'none' });
          }
          return sendJson(200, { status: r.status, hostName: os.hostname() });
        }

        if (p === '/share/events' && req.method === 'GET') {
          const auth = authClient(true);
          if (!auth) return;
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
          res.write(`data: ${JSON.stringify({ type: 'hello', rev: shareState.rev, hostVersion: auth.hVer })}\n\n`);
          shareState.sseClients.set(res, { token: auth.client.token, clientId: auth.client.clientId });
          req.on('close', () => shareState.sseClients.delete(res));
          return;
        }

        if (p === '/share/rev' && req.method === 'GET') {
          if (!authClient()) return;
          const admsRev = shareState.admsRev || 0;
          const out = { ok: true, rev: shareState.rev, admsRev };
          if (String(admsRev) !== String(u.searchParams.get('adms') || '0')) out.adms = getAdmsStatusPayload();
          return sendJson(200, out);
        }

        if (p === '/share/adms/status' && req.method === 'GET') {
          if (!authClient()) return;
          return sendJson(200, getAdmsStatusPayload());
        }

        if (p === '/share/db' && req.method === 'GET') {
          const auth = authClient();
          if (!auth) return;
          const tok = `${shareState.hostId}.${shareState.rev}`;
          if (auth.db && !dbRevSnaps.has(shareState.rev)) dbRevSnaps.set(shareState.rev, auth.db);
          const gz = /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
          const sendBuf = (buf, extra) => {
            const headers = Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'x-db-rev': tok, 'Cache-Control': 'no-store' }, extra || {});
            if (!gz || buf.length < 2048) { res.writeHead(200, headers); return res.end(buf); }
            // الضغط يشتغل بالخلفية (threadpool) بدون ما يجمّد التطبيق
            zlib.gzip(buf, { level: 5 }, (err, out) => {
              if (err) { res.writeHead(200, headers); return res.end(buf); }
              headers['Content-Encoding'] = 'gzip';
              res.writeHead(200, headers); res.end(out);
            });
          };
          const since = String(u.searchParams.get('since') || '');
          if (since && since === tok) return sendBuf(Buffer.from('{"_unchanged":true}'));
          if (since) {
            const [sHost, sRev] = since.split('.');
            const baseSnap = sHost === shareState.hostId ? dbRevSnaps.get(Number(sRev)) : null;
            if (baseSnap && auth.db) {
              // نرسل الفروقات فقط من آخر نسخة عند الجهاز التابع
              const dc = shareState.deltaCache;
              if (dc && dc.since === since && dc.tok === tok) return sendBuf(dc.buf, { 'x-db-delta': '1' });
              const { patch } = Logic.computeDbPatch(baseSnap, auth.db);
              const buf = Buffer.from(JSON.stringify({ _delta: patch }));
              shareState.deltaCache = { since, tok, buf };
              return sendBuf(buf, { 'x-db-delta': '1' });
            }
          }
          const bc = shareState.dbBodyCache;
          if (bc && bc.tok === tok) return sendBuf(bc.buf);
          // الملف نفسه بدون إعادة تحليل JSON على الخيط الرئيسي
          return fs.readFile(dbFile, (err, buf) => {
            if (err) return sendJson(500, { ok: false });
            if (`${shareState.hostId}.${shareState.rev}` === tok) shareState.dbBodyCache = { tok, buf };
            sendBuf(buf);
          });
        }

        if (req.method === 'POST') {
          const chunks = [];
          req.on('data', c => chunks.push(c));
          req.on('end', () => {
            try {
              const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
              if (p === '/share/vnet/direct-connect') {
                const cid = String(body.clientId || '').trim();
                const cname = String(body.clientName || 'جهاز').trim();
                const sec = String(body.sec || '').trim();
                const c = readConnectCfg();
                const expectedSec = (c.vnet && c.vnet.name && c.vnet.secret) ? vnetSecretHash(c.vnet.name, c.vnet.secret) : '';
                if (!vnetState.running || !cid || !expectedSec || sec !== expectedSec) return sendJson(403, { ok: false, error: 'بيانات الشبكة غير متطابقة' });
                if (cid === c.clientId) return sendJson(400, { ok: false, error: 'لا يمكن الاتصال بنفس الجهاز' });
                const dcVer = String(req.headers['x-app-version'] || '');
                if (dcVer && dcVer !== app.getVersion()) return sendJson(426, { ok: false, error: `إصدار الجهاز الآخر (v${app.getVersion()}) مختلف عن إصدارك (v${dcVer}) — حدّث الجهازين لنفس الإصدار`, hostVersion: app.getVersion() });
                if (isVnetKicked(cname, body.ip || reqIp)) return sendJson(403, { ok: false, error: 'تم طرد هذا الجهاز من الشبكة' });
                const busy = reverseConnectBlock(cid);
                if (busy) return sendJson(409, { ok: false, error: busy });
                const token = crypto.randomBytes(24).toString('hex');
                const db = readDbFile();
                if (db) {
                  if (!db.settings) db.settings = {};
                  if (!Array.isArray(db.settings.sharedClients)) db.settings.sharedClients = [];
                  db.settings.sharedClients = db.settings.sharedClients.filter(x => x.clientId !== cid);
                  db.settings.sharedClients.push({ clientId: cid, clientName: cname, ip: String(body.ip || reqIp), token, approvedAt: Date.now() });
                  appendActivityLog(db, 'sys', `الشبكة الافتراضية: اتصال مباشر من الجهاز «${cname}»`);
                  writeDbFile(db);
                  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('db:reload');
                } else {
                  return sendJson(503, { ok: false, error: 'بيانات الجهاز الآخر غير جاهزة بعد' });
                }
                notifyShareUpdate();
                showDesktopNotif('مشاركة الصلاحية — HawazinTime', `الجهاز «${cname}» اتصل بلوحتك عبر الشبكة`, 'share');
                return sendJson(200, { ok: true, token, hostName: os.hostname(), hostClientId: c.clientId, hostVersion: app.getVersion() });
              }
              if (p === '/share/request') {
                const cid = String(body.clientId || '').trim();
                const cname = String(body.clientName || 'جهاز').trim();
                if (!cid) return sendJson(400, { ok: false });
                const busyReq = reverseConnectBlock(cid);
                if (busyReq) return sendJson(409, { ok: false, error: busyReq });
                if (isVnetKicked(cname, reqIp)) return sendJson(403, { ok: false, error: 'تم طرد هذا الجهاز من الشبكة الافتراضية من قِبل مدير الشبكة' });
                const curDb = readDbCached();
                const auth = getShareAuthCfg(curDb);
                if (auth.passwordOnly) {
                  shareState.requests.set(cid, { clientId: cid, clientName: cname, ip: reqIp, status: 'password_required', pin: '', token: '', createdAt: Date.now() });
                  return sendJson(200, { ok: true, status: 'password_required', hostName: os.hostname(), hostClientId: readConnectCfg().clientId });
                }
                const entry = { clientId: cid, clientName: cname, ip: reqIp, status: 'pending', pin: '', token: '', createdAt: Date.now() };
                shareState.requests.set(cid, entry);
                notifyShareUpdate();
                showDesktopNotif('طلب مشاركة صلاحية — HawazinTime', `الجهاز «${cname}» (${reqIp}) يطلب الاتصال بلوحة النظام`, 'share');
                return sendJson(200, { ok: true, status: 'pending', hostName: os.hostname(), hostClientId: readConnectCfg().clientId });
              }
              if (p === '/share/verify') {
                const cid = String(body.clientId || '').trim();
                const pin = String(body.pin || body.password || '').trim();
                const r = shareState.requests.get(cid);
                const cnameChk = (r && r.clientName) || String(body.clientName || '');
                if (isVnetKicked(cnameChk, reqIp)) return sendJson(403, { ok: false, error: 'تم طرد هذا الجهاز من الشبكة الافتراضية من قِبل مدير الشبكة' });
                const busyVer = reverseConnectBlock(cid);
                if (busyVer) return sendJson(409, { ok: false, error: busyVer });
                const db = readDbFile();
                const auth = getShareAuthCfg(db);
                if (auth.passwordOnly) {
                  if (!pin || pin !== auth.password) return sendJson(400, { ok: false, error: 'كلمة المرور غير صحيحة' });
                } else {
                  if (!r || r.status !== 'pin_ready' || !r.pin || r.pin !== pin) {
                    return sendJson(400, { ok: false, error: 'الرمز غير صحيح' });
                  }
                }
                const token = crypto.randomBytes(24).toString('hex');
                const cname = (r && r.clientName) || String(body.clientName || 'جهاز');
                const cip = (r && r.ip) || reqIp;
                if (r) { r.status = 'approved'; r.token = token; }
                if (db) {
                  if (!db.settings) db.settings = {};
                  if (!Array.isArray(db.settings.sharedClients)) db.settings.sharedClients = [];
                  db.settings.sharedClients = db.settings.sharedClients.filter(x => x.clientId !== cid);
                  db.settings.sharedClients.push({ clientId: cid, clientName: cname, ip: cip, token, approvedAt: Date.now() });
                  appendActivityLog(db, 'sys', `مشاركة الصلاحية: تم ربط الجهاز «${cname}» (${cip})`);
                  writeDbFile(db);
                  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('db:reload');
                }
                notifyShareUpdate();
                return sendJson(200, { ok: true, token, hostName: os.hostname(), hostClientId: readConnectCfg().clientId });
              }
              if (p === '/share/adms/action') {
                const auth = authClient();
                if (!auth) return;
                const cur = auth.db;
                const act = String(body.action || '');
                const pl = body.payload || {};
                const snsAll = [...new Set([...admsState.connectedSns, ...((cur && cur.devices || []).map(d => d.sn).filter(Boolean))])];
                if (act === 'pushToDevices') {
                  const sns = resolveTargetSns(pl, cur);
                  let queued = 0;
                  for (const sn of sns) queued += queueFullSyncToSn(sn, cur);
                  notifyAdmsProgress();
                  return sendJson(200, { ok: sns.length > 0, count: sns.length, queued });
                }
                if (act === 'pullFromDevices') {
                  const sns = resolveTargetSns(pl, cur);
                  admsState.pullUntil = Date.now() + 5 * 60 * 1000;
                  let queued = 0;
                  for (const sn of sns) {
                    if (queueAdmsCmd(sn, 'DATA QUERY USERINFO')) queued++;
                    if (queueAdmsCmd(sn, 'DATA QUERY FINGERTMP')) queued++;
                    if (queueAdmsCmd(sn, 'DATA QUERY BIODATA')) queued++;
                    if (queueAdmsCmd(sn, 'DATA QUERY USERPIC')) queued++;
                    if (queueAdmsCmd(sn, 'CHECK')) queued++;
                  }
                  notifyAdmsProgress();
                  return sendJson(200, { ok: sns.length > 0, count: sns.length, queued });
                }
                if (act === 'syncTime') {
                  const sns = resolveTargetSns(pl, cur);
                  const tz = (pl && pl.timezone !== undefined && isFinite(Number(pl.timezone))) ? Number(pl.timezone) : getAdmsTimezone(cur);
                  let queued = 0;
                  for (const sn of sns) {
                    if (queueAdmsCmd(sn, `SET OPTION TimeZone=${tz}`)) queued++;
                    if (queueAdmsCmd(sn, 'CHECK')) queued++;
                  }
                  notifyAdmsProgress();
                  return sendJson(200, { ok: sns.length > 0, count: sns.length, queued, timezone: tz });
                }
                if (act === 'syncCutoff') {
                  const sns = resolveTargetSns(pl, cur);
                  const cmd = buildCutoffTimezoneCmd(cur);
                  let queued = 0;
                  for (const sn of sns) { if (queueAdmsCmd(sn, cmd)) queued++; }
                  notifyAdmsProgress();
                  return sendJson(200, { ok: sns.length > 0, count: sns.length, queued, enabled: Boolean(cur && cur.settings && cur.settings.deviceCutoffEnabled) });
                }
                if (act === 'cancelCmd') {
                  const cid = Number(pl.id);
                  const entry = admsState.cmdLog.find(x => x.id === cid);
                  if (entry && entry.status === 'pending') {
                    entry.status = 'cancelled';
                    const q = admsState.queues.get(entry.sn);
                    if (q) { const idx = q.findIndex(x => x.id === cid); if (idx >= 0) q.splice(idx, 1); }
                    notifyAdmsProgress();
                    return sendJson(200, { ok: true });
                  }
                  return sendJson(200, { ok: false });
                }
                if (act === 'cancelAll') {
                  let cancelled = 0;
                  for (const [sn, q] of admsState.queues.entries()) {
                    if (pl.sn && sn !== String(pl.sn)) continue;
                    for (const item of q) { if (item.status === 'pending') { item.status = 'cancelled'; cancelled++; } }
                    q.length = 0;
                  }
                  notifyAdmsProgress();
                  return sendJson(200, { ok: true, cancelled });
                }
                if (act === 'reboot' && pl.sn) {
                  queueAdmsCmd(String(pl.sn), 'REBOOT');
                  notifyAdmsProgress();
                  return sendJson(200, { ok: true });
                }
                if (act === 'probeDevice') {
                  probeAdmsDeviceImpl(pl).then(pr => sendJson(200, pr)).catch(e => sendJson(500, { ok: false, error: errText(e) }));
                  return;
                }
                if (act === 'pushUsers') {
                  if (!pl.manual && !isAutoPushEnabled(cur)) return sendJson(200, { ok: true, skipped: true, okCount: 0, failCount: 0, queued: 0 });
                  const sns = resolveTargetSns(pl, cur);
                  const queued = queueStudentsToSns(sns, pl.users || [], cur, !!pl.includeTemplates);
                  return sendJson(200, { ok: sns.length > 0, okCount: sns.length, count: sns.length, failCount: 0, queued });
                }
                if (act === 'deleteUsers') {
                  if (!isAutoPushEnabled(cur)) return sendJson(200, { ok: true, skipped: true, okCount: 0, failCount: 0, queued: 0 });
                  let queued = 0;
                  for (const id of (pl.userIds || [])) queued += queueAdmsAll(`DATA DELETE USERINFO PIN=${String(id)}`);
                  notifyAdmsProgress();
                  return sendJson(200, { ok: snsAll.length > 0, okCount: snsAll.length, failCount: 0, queued });
                }
                if (act === 'pushUserPhoto' && pl.userId && pl.dataUrl && pl.dataUrl.includes(',')) {
                  if (!isAutoPushEnabled(cur)) return sendJson(200, { ok: true, skipped: true, okCount: 0 });
                  const b64 = pl.dataUrl.split(',')[1];
                  const jpg = Buffer.from(b64, 'base64');
                  queueAdmsAll(`DATA UPDATE USERPIC PIN=${pl.userId}\tFileName=${pl.userId}.jpg\tSize=${jpg.length}\tContent=${b64}`);
                  notifyAdmsProgress();
                  return sendJson(200, { ok: true, okCount: snsAll.length });
                }
                if (act === 'deleteUserPhoto' && pl.userId) {
                  if (!isAutoPushEnabled(cur)) return sendJson(200, { ok: true, skipped: true, okCount: 0 });
                  const queued = queueDeleteUserPhoto(pl.userId);
                  return sendJson(200, { ok: snsAll.length > 0, okCount: snsAll.length, queued });
                }
                return sendJson(400, { ok: false });
              }
              if (p === '/share/db') {
                const auth = authClient();
                if (!auth) return;
                const cur = readDbFile(); // نسخة جديدة قابلة للتعديل (مو النسخة المخزنة للقراءة)
                if (!cur) return sendJson(503, { ok: false, error: 'host_db_unavailable' });
                // دمج آمن: الجهاز التابع يرسل تعديلاته فقط (patch)، ونطبّقها على أحدث نسخة عند الجهاز الرئيسي.
                // أي نسخة كاملة قديمة تُدمج بدون حذف (union) — ما يقدر أي جهاز تابع يمسح بصمات أو طلاب أو حضور انضافت عند المضيف.
                let patch = null;
                if (body && body._patch) patch = body;
                else if (body && Array.isArray(body.students) && Array.isArray(body.devices)) patch = Logic.computeDbPatch(null, body, { skipSettings: PROTECTED_SETTINGS }).patch;
                if (patch) {
                  Logic.applyDbPatch(cur, patch, { protectSettings: PROTECTED_SETTINGS });
                  writeDbFile(cur);
                  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('db:reload');
                }
                return sendJson(200, { ok: true });
              }
              sendJson(404, { ok: false });
            } catch { sendJson(400, { ok: false }); }
          });
          return;
        }
        sendJson(404, { ok: false });
      } catch { sendJson(500, { ok: false }); }
    });
    srv.on('error', () => {});
    srv.listen(SHARE_HTTP_PORT, '0.0.0.0');
    shareState.httpSrv = srv;
  }

  if (!shareState.udpSock) {
    try {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sock.on('error', () => {});
      sock.on('message', (msg, rinfo) => {
        try {
          const data = JSON.parse(msg.toString('utf8'));
          if (data && data.type === 'hawazin-host' && data.hostId && data.hostId !== shareState.hostId) {
            shareState.peers.set(data.hostId, {
              hostId: data.hostId,
              hostName: data.hostName || rinfo.address,
              ip: rinfo.address,
              port: data.port || SHARE_HTTP_PORT,
              lastSeen: Date.now()
            });
          }
        } catch {}
      });
      sock.bind(SHARE_UDP_PORT, () => {
        try { sock.setBroadcast(true); } catch {}
      });
      shareState.udpSock = sock;
      shareState.bcastTimer = setInterval(() => {
        try {
          const c = readConnectCfg();
          const db = readDbCached();
          // بث فقط إذا كان هذا الجهاز في الوضع الرئيسي ومفعّل
          if (c.enabled || !isHostActivated(db)) return;
          const pkt = Buffer.from(JSON.stringify({
            type: 'hawazin-host',
            hostId: shareState.hostId,
            hostName: os.hostname(),
            port: SHARE_HTTP_PORT
          }));
          sock.send(pkt, 0, pkt.length, SHARE_UDP_PORT, '255.255.255.255', () => {});
        } catch {}
      }, 3000);
    } catch {}
  }
}

function stopShareServer() {
  stopClientSyncStream();
  for (const res of [...shareState.sseClients.keys()]) { try { res.end(); } catch {} }
  shareState.sseClients.clear();
  if (shareState.bcastTimer) { clearInterval(shareState.bcastTimer); shareState.bcastTimer = null; }
  if (shareState.httpSrv) { try { shareState.httpSrv.close(); } catch {} shareState.httpSrv = null; }
  if (shareState.udpSock) { try { shareState.udpSock.close(); } catch {} shareState.udpSock = null; }
}

ipcMain.handle('share:status', () => getShareStatusPayload());
ipcMain.handle('share:acceptReq', (_e, { clientId }) => {
  const r = shareState.requests.get(String(clientId || ''));
  if (!r) return { ok: false };
  r.pin = String(Math.floor(100000 + Math.random() * 900000));
  r.status = 'pin_ready';
  notifyShareUpdate();
  return { ok: true, pin: r.pin };
});
ipcMain.handle('share:rejectReq', (_e, { clientId }) => {
  const r = shareState.requests.get(String(clientId || ''));
  if (r) { r.status = 'rejected'; notifyShareUpdate(); }
  return { ok: true };
});
ipcMain.handle('share:revokeClient', (_e, { clientId }) => {
  const db = readDbFile();
  if (db && db.settings && Array.isArray(db.settings.sharedClients)) {
    const target = db.settings.sharedClients.find(x => x.clientId === clientId);
    db.settings.sharedClients = db.settings.sharedClients.filter(x => x.clientId !== clientId);
    if (target) appendActivityLog(db, 'sys', `مشاركة الصلاحية: تم إلغاء صلاحية الجهاز «${target.clientName}»`);
    writeDbFile(db);
  }
  for (const [res, meta] of [...shareState.sseClients.entries()]) {
    if (meta.clientId === String(clientId || '')) {
      try { res.write(`data: ${JSON.stringify({ type: 'revoked' })}\n\n`); res.end(); } catch {}
      shareState.sseClients.delete(res);
    }
  }
  shareState.requests.delete(String(clientId || ''));
  notifyShareUpdate();
  return { ok: true };
});
ipcMain.handle('share:setConnectMode', (_e, { enabled }) => {
  const c = readConnectCfg();
  c.enabled = !!enabled;
  if (!c.enabled) {
    // نحفظ الجهاز في savedHosts قبل الفصل عشان يقدر يرجع يتصل بدون رمز مرة ثانية
    // روابط أنفاق الشبكة تتغير مع كل تشغيل، فما نحفظها كأجهزة محفوظة
    if (c.hostIp && c.token && !/^https?:\/\//i.test(c.hostIp)) upsertSavedHost(c, c);
    c.token = ''; c.hostIp = ''; c.hostName = ''; c.hostClientId = '';
    stopClientSyncStream();
  }
  writeConnectCfg(c);
  notifyShareUpdate();
  return c;
});
ipcMain.handle('share:reconnectSaved', async (_e, { hostIp }) => {
  const c = readConnectCfg();
  const saved = (c.savedHosts || []).find(h => h.hostIp === hostIp);
  if (!saved) return { ok: false, error: 'الجهاز غير محفوظ' };
  const port = saved.hostPort || SHARE_HTTP_PORT;
  try {
    const res = await fetchT(`${hostBaseUrl(saved.hostIp, port)}/share/db`, {
      headers: { 'x-share-token': saved.token, 'x-app-version': app.getVersion() }
    }, 30000);
    if (res.status === 409) { const j = await res.json().catch(() => ({})); return { ok: false, error: j.error || 'الجهاز الآخر متصل بلوحتك حالياً' }; }
    if (res.status === 426) {
      const j = await res.json().catch(() => ({}));
      c.enabled = true; c.hostIp = saved.hostIp; c.hostPort = port; c.hostName = saved.hostName; c.hostClientId = saved.hostClientId || ''; c.token = saved.token;
      writeConnectCfg(c);
      if (mainWin && !mainWin.isDestroyed()) {
        mainWin.webContents.send('share:versionMismatch', { hostVersion: j.hostVersion || '', clientVersion: app.getVersion() });
      }
      return { ok: false, versionMismatch: true, hostVersion: j.hostVersion || '' };
    }
    if (res.status === 401) {
      removeSavedHost(c, saved.hostIp);
      writeConnectCfg(c);
      return { ok: false, revoked: true, error: 'تم إلغاء صلاحية هذا الجهاز من الجهاز الرئيسي — يلزم إرسال طلب جديد' };
    }
    if (!res.ok) return { ok: false, error: 'تعذر الاتصال بالجهاز الرئيسي' };
    c.enabled = true; c.hostIp = saved.hostIp; c.hostPort = port; c.hostName = saved.hostName; c.hostClientId = saved.hostClientId || ''; c.token = saved.token;
    writeConnectCfg(c);
    startClientSyncStream();
    notifyShareUpdate();
    return { ok: true, connectMode: c };
  } catch {
    return { ok: false, error: 'الجهاز الرئيسي غير متصل على الشبكة حالياً' };
  }
});
ipcMain.handle('share:forgetSaved', (_e, { hostIp }) => {
  const c = readConnectCfg();
  removeSavedHost(c, hostIp);
  writeConnectCfg(c);
  notifyShareUpdate();
  return { ok: true };
});
ipcMain.handle('share:recheckHost', async () => {
  const c = readConnectCfg();
  if (!c.hostIp) return { ok: false, error: 'لا يوجد جهاز رئيسي محدد' };
  const port = c.hostPort || SHARE_HTTP_PORT;
  const cVer = app.getVersion();
  try {
    let hVer = '';
    const res = await fetchT(`${hostBaseUrl(c.hostIp, port)}/share/info`);
    if (res.ok) {
      const info = await res.json().catch(() => ({}));
      hVer = info.hostVersion || '';
    }
    if (!hVer && c.token) {
      const dbRes = await fetchT(`${hostBaseUrl(c.hostIp, port)}/share/db`, {
        headers: { 'x-share-token': c.token, 'x-app-version': cVer }
      });
      if (dbRes.status === 426) {
        const j = await dbRes.json().catch(() => ({}));
        hVer = j.hostVersion || '';
      } else if (dbRes.ok) {
        startClientSyncStream();
        return { ok: true, match: true, hostVersion: cVer, clientVersion: cVer };
      }
    }
    if (hVer && hVer === cVer) {
      startClientSyncStream();
      return { ok: true, match: true, hostVersion: hVer, clientVersion: cVer };
    }
    return { ok: true, match: false, hostVersion: hVer || 'إصدار أقدم', clientVersion: cVer };
  } catch {
    return { ok: false, error: 'الجهاز الرئيسي غير متصل حالياً' };
  }
});
ipcMain.handle('share:requestConnect', async (_e, { ip, port }) => {
  const c = readConnectCfg();
  const hostPort = Number(port) || SHARE_HTTP_PORT;
  try {
    const res = await fetchT(`${hostBaseUrl(ip, hostPort)}/share/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: c.clientId, clientName: os.hostname() })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) return { ok: false, error: data.error || 'تعذر إرسال الطلب للجهاز الرئيسي' };
    c.enabled = true; c.hostIp = ip; c.hostPort = hostPort; c.hostName = data.hostName || ip; c.hostClientId = data.hostClientId || ''; c.token = '';
    writeConnectCfg(c);
    return { ok: true, status: data.status || 'pending', hostName: c.hostName, clientId: c.clientId };
  } catch {
    return { ok: false, error: 'تعذر الاتصال بالجهاز الرئيسي، تأكد من أنه على نفس الشبكة' };
  }
});
ipcMain.handle('share:pollConnect', async () => {
  const c = readConnectCfg();
  if (!c.hostIp) return { ok: false, status: 'none' };
  try {
    const res = await fetchT(`${hostBaseUrl(c.hostIp, c.hostPort)}/share/status?clientId=${encodeURIComponent(c.clientId)}`);
    const data = await res.json();
    return { ok: true, ...data };
  } catch {
    return { ok: false, status: 'error' };
  }
});
ipcMain.handle('share:verifyPin', async (_e, { pin }) => {
  const c = readConnectCfg();
  if (!c.hostIp) return { ok: false, error: 'لم يتم تحديد الجهاز الرئيسي' };
  try {
    const res = await fetchT(`${hostBaseUrl(c.hostIp, c.hostPort)}/share/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: c.clientId, clientName: os.hostname(), pin: String(pin || '').trim() })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) return { ok: false, error: data.error || 'الرمز غير صحيح' };
    c.enabled = true;
    c.token = data.token;
    c.hostName = data.hostName || c.hostName;
    if (data.hostClientId) c.hostClientId = data.hostClientId;
    upsertSavedHost(c, c);
    writeConnectCfg(c);
    startClientSyncStream();
    notifyShareUpdate();
    return { ok: true, connectMode: c };
  } catch {
    return { ok: false, error: 'تعذر التحقق من الرمز' };
  }
});

// ---------- السيرفر المحلي الافتراضي (Mesh Cloudflare Tunnels + AES-256-GCM) ----------
const https = require('https');
const CF_EXE_URL = 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe';
const cfExePath = path.join(dataDir, 'cloudflared.exe');

const vnetState = {
  proc: null, running: false, downloading: false, dlPct: 0,
  error: '', tunnelUrl: '', myIp: '', peers: [],
  hostReachable: false, hostName: '', pollT: null, pubT: null
};

const normIp = ip => String(ip || '').split('/')[0].trim();
const vnetVirtualIp = cid => {
  const h = crypto.createHash('sha256').update('ht-vip:' + String(cid || os.hostname())).digest();
  return `10.88.${(h[0] % 250) + 1}.${(h[1] % 250) + 2}`;
};
const vnetTopic = name => 'htv2-' + crypto.createHash('sha256').update('ht-topic:' + String(name || '').trim().toLowerCase()).digest('hex').slice(0, 24);
const vnetKey = (name, secret) => crypto.createHash('sha256').update(`ht-key:${String(name || '').trim().toLowerCase()}:${String(secret || '').trim()}`).digest();
const vnetSecretHash = (name, secret) => crypto.createHash('sha256').update(`${String(name || '').trim().toLowerCase()}:${String(secret || '').trim()}`).digest('hex');

function vnetEncrypt(obj, name, secret) {
  const key = vnetKey(name, secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64');
}
function vnetDecrypt(b64, name, secret) {
  const buf = Buffer.from(String(b64 || '').trim(), 'base64');
  if (buf.length < 29) throw new Error('bad payload');
  const key = vnetKey(name, secret);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
  decipher.setAuthTag(buf.subarray(12, 28));
  const dec = Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]);
  return JSON.parse(dec.toString('utf8'));
}

function isVnetKicked(hostname, ip) {
  const c = readConnectCfg();
  const list = (c.vnet && Array.isArray(c.vnet.kicked)) ? c.vnet.kicked : [];
  const hn = String(hostname || '').trim().toLowerCase();
  const nip = normIp(ip);
  return list.some(k =>
    (hn && k.hostname && String(k.hostname).toLowerCase() === hn) ||
    (nip && nip !== '127.0.0.1' && k.ip && normIp(k.ip) === nip)
  );
}

async function ensureCloudflared() {
  if (fs.existsSync(cfExePath) && fs.statSync(cfExePath).size > 5000000) return true;
  if (vnetState.downloading) return false;
  vnetState.downloading = true; vnetState.dlPct = 0; vnetState.error = '';
  const sendPct = pct => {
    vnetState.dlPct = pct;
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('vnet:progress', { pct, downloading: true });
  };
  const tmpExe = cfExePath + '.tmp';
  try {
    const res = await fetch(CF_EXE_URL, { headers: { 'User-Agent': 'HawazinTime-VNet' } });
    if (!res.ok || !res.body) throw new Error(`تعذر تحميل محرك النفق (${res.status})`);
    const total = Number(res.headers.get('content-length') || 0);
    const out = fs.createWriteStream(tmpExe);
    const reader = res.body.getReader();
    let got = 0, lastPct = -1;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      out.write(Buffer.from(value));
      got += value.length;
      const pct = total ? Math.min(99, Math.round((got / total) * 99)) : 50;
      if (pct !== lastPct) { lastPct = pct; sendPct(pct); }
    }
    await new Promise((resolve, reject) => { out.end(); out.on('close', resolve); out.on('error', reject); });
    fs.renameSync(tmpExe, cfExePath);
    sendPct(100);
    return true;
  } catch (e) {
    try { if (fs.existsSync(tmpExe)) fs.unlinkSync(tmpExe); } catch {}
    vnetState.error = errText(e);
    return false;
  } finally {
    vnetState.downloading = false;
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('vnet:progress', { pct: vnetState.dlPct, downloading: false });
  }
}

async function spawnCloudflaredTunnel() {
  const okBin = await ensureCloudflared();
  if (!okBin) return '';
  if (vnetState.proc) { try { vnetState.proc.kill(); } catch {} vnetState.proc = null; }
  const proc = spawn(cfExePath, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${SHARE_HTTP_PORT}`], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  vnetState.proc = proc;
  let errBuf = '';
  const url = await new Promise((resolve, reject) => {
    let done = false;
    const tm = setTimeout(() => {
      if (!done) {
        done = true;
        try { proc.kill(); } catch {}
        if (vnetState.proc === proc) vnetState.proc = null;
        reject(new Error('انتهت مهلة إنشاء النفق السحابي'));
      }
    }, 30000);
    const onData = d => {
      const s = d.toString('utf8');
      errBuf = (errBuf + s).slice(-800);
      const m = s.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
      if (m && !done) { done = true; clearTimeout(tm); resolve(m[0]); }
    };
    if (proc.stdout) proc.stdout.on('data', onData);
    if (proc.stderr) proc.stderr.on('data', onData);
    proc.once('exit', code => {
      if (!done) { done = true; clearTimeout(tm); reject(new Error(errBuf.trim() || `توقف النفق (رمز ${code})`)); }
    });
  });
  proc.on('exit', code => {
    if (vnetState.proc === proc) {
      vnetState.proc = null;
      vnetState.tunnelUrl = '';
      if (code && !isQuitting && vnetState.running) vnetState.error = `توقف النفق (رمز ${code})`;
    }
  });
  vnetState.tunnelUrl = url;
  return url;
}

async function publishVnetMsg(cfg, obj) {
  const topic = vnetTopic(cfg.name);
  const body = vnetEncrypt(obj, cfg.name, cfg.secret);
  const res = await fetchT(`https://ntfy.sh/${topic}`, { method: 'POST', headers: { 'Cache': 'yes', 'User-Agent': 'HawazinTime-VNet' }, body }, 7000);
  if (!res.ok) throw new Error(`تعذر نشر بيانات الشبكة (${res.status})`);
}

async function publishSelfPresence(cfg) {
  const c = readConnectCfg();
  const payload = {
    type: 'node',
    clientId: c.clientId,
    hostname: os.hostname(),
    ip: vnetVirtualIp(c.clientId),
    lanIps: getLocalIps(),
    url: vnetState.tunnelUrl || '',
    role: cfg.mode === 'host' ? 'host' : 'join',
    kicked: cfg.mode === 'host' ? (cfg.kicked || []) : undefined,
    ts: Date.now()
  };
  await publishVnetMsg(cfg, payload);
}

async function publishSelfLeave(cfg) {
  if (!cfg || !cfg.name || !cfg.secret) return;
  try {
    const c = readConnectCfg();
    await publishVnetMsg(cfg, {
      type: 'leave',
      clientId: c.clientId,
      hostname: os.hostname(),
      ts: Date.now()
    });
  } catch {}
}

async function fetchVnetMesh(cfg) {
  const topic = vnetTopic(cfg.name);
  const res = await fetchT(`https://ntfy.sh/${topic}/json?poll=1&since=10m`, { headers: { 'User-Agent': 'HawazinTime-VNet' } }, 7000);
  if (!res.ok) return { ok: false, error: `تعذر الوصول لخادم الربط (${res.status})` };
  const hdrDate = Date.parse(res.headers.get('date') || '');
  const serverNow = isFinite(hdrDate) ? hdrDate : Date.now();
  const text = await res.text();
  const lines = text.split(/\r?\n/).filter(Boolean);
  const msgs = [];
  for (const ln of lines) {
    try {
      const j = JSON.parse(ln);
      if (j.event === 'message' && j.message) msgs.push({ raw: j.message, srvTs: (Number(j.time) || 0) * 1000 });
    } catch {}
  }
  if (!msgs.length) return { ok: false, empty: true, error: 'اسم الشبكة غير موجود أو لا يوجد أجهزة متصلة بها حالياً' };
  const byId = new Map();
  let kickedList = [];
  let hostTs = 0;
  let decOk = 0, decFail = 0;
  for (const m of msgs) {
    try {
      const dec = vnetDecrypt(m.raw, cfg.name, cfg.secret);
      decOk++;
      if (!dec) continue;
      // نعتمد توقيت سيرفر ntfy.sh الرسمي (srvTs) حتى ما يأثر اختلاف ساعة الويندوز بين الأجهزة
      const ts = m.srvTs || Number(dec.ts || 0);
      if (dec.type === 'leave') {
        const cid = dec.clientId || dec.hostId || dec.hostname;
        const prev = byId.get(cid);
        if (!prev || ts >= prev.ts) {
          byId.set(cid, { clientId: cid, hostname: dec.hostname || 'جهاز', left: true, ts });
        }
      } else if (dec.type === 'node' || dec.url) {
        const cid = dec.clientId || dec.hostId || dec.hostname;
        const prev = byId.get(cid);
        if (!prev || ts >= prev.ts) {
          byId.set(cid, {
            clientId: cid,
            hostname: dec.hostname || dec.hostName || 'جهاز',
            ipv4: dec.ip || '-',
            lanIps: Array.isArray(dec.lanIps) ? dec.lanIps : [],
            url: dec.url || '',
            isHost: dec.role === 'host' || (!dec.type && !!dec.url),
            left: false,
            ts
          });
        }
        if ((dec.role === 'host' || !dec.type) && Array.isArray(dec.kicked) && ts >= hostTs) {
          hostTs = ts;
          kickedList = dec.kicked;
        }
      }
    } catch { decFail++; }
  }
  if (!decOk && decFail) return { ok: false, badSecret: true, error: 'كلمة سر الشبكة غير صحيحة' };
  const c = readConnectCfg();
  const myCid = c.clientId;
  const peers = [];
  for (const n of byId.values()) {
    if (n.left) continue;
    if (serverNow - n.ts > 120 * 1000) continue; // stale > 2 min (heartbeat is every 25s)
    const isSelf = n.clientId === myCid;
    const isKicked = kickedList.some(k =>
      (k.hostname && String(k.hostname).toLowerCase() === n.hostname.toLowerCase()) ||
      (k.ip && normIp(k.ip) === normIp(n.ipv4))
    );
    if (isKicked && !n.isHost) continue;
    peers.push({
      clientId: n.clientId,
      hostname: n.hostname,
      ipv4: n.ipv4,
      lanIps: n.lanIps || [],
      url: n.url,
      serverTs: n.ts,
      isSelf,
      isHost: n.isHost,
      cost: isSelf ? 'local' : (n.url ? 'p2p' : 'relay'),
      latMs: n.url ? 'متاح للاتصال' : 'جاري التجهيز...'
    });
  }
  return { ok: true, peers, kickedList, serverNow };
}

const vnetFailCounts = new Map();
let vnetPolling = false;
function stopVnet(sendLeave = false) {
  const wasRunning = vnetState.running;
  const c = sendLeave && wasRunning ? readConnectCfg() : null;
  if (vnetState.pollT) { clearInterval(vnetState.pollT); vnetState.pollT = null; }
  if (vnetState.pubT) { clearInterval(vnetState.pubT); vnetState.pubT = null; }
  if (vnetState.proc) { try { vnetState.proc.kill(); } catch {} vnetState.proc = null; }
  vnetState.running = false;
  vnetState.tunnelUrl = '';
  vnetState.peers = [];
  vnetState.myIp = '';
  vnetState.hostReachable = false;
  vnetState.hostName = '';
  vnetFailCounts.clear();
  if (c && c.vnet && c.vnet.name && c.vnet.secret) return publishSelfLeave(c.vnet);
}

async function pollVnetHealth() {
  if (!vnetState.running || vnetPolling) return;
  vnetPolling = true;
  const c = readConnectCfg();
  if (!c.vnet || !c.vnet.name || !c.vnet.secret) { vnetPolling = false; return; }
  try {
    const mesh = await fetchVnetMesh(c.vnet);
    if (mesh.ok) {
      const myHost = os.hostname().toLowerCase();
      const myVip = vnetVirtualIp(c.clientId);
      if (c.vnet.mode !== 'host') {
        const amKicked = (mesh.kickedList || []).some(k =>
          (k.hostname && String(k.hostname).toLowerCase() === myHost) ||
          (k.ip && normIp(k.ip) === normIp(myVip))
        );
        if (amKicked) {
          stopVnet(true);
          c.vnet.enabled = false;
          writeConnectCfg(c);
          showDesktopNotif('مشاركة الصلاحية — HawazinTime', 'تم طردك من الشبكة الافتراضية من قِبل مدير الشبكة', 'share');
          if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('vnet:kicked');
          notifyShareUpdate();
          return;
        }
      }
      // فحص اتصال حي لكل جهاز عبر نفق Cloudflare الموحّد دائماً (حتى لو كانوا على نفس الشبكة)
      const srvNow = mesh.serverNow || Date.now();
      const alivePeers = [];
      await Promise.all(mesh.peers.map(async p => {
        if (p.isSelf) { p.latMs = '0 ms'; alivePeers.push(p); return; }
        if (!p.url) { p.latMs = 'جاري التجهيز...'; alivePeers.push(p); return; }
        const failKey = `${p.clientId}|${p.url}`;
        const t0 = Date.now();
        try {
          const r = await fetchT(`${p.url}/share/info`, {}, 4500);
          if (r.ok) {
            vnetFailCounts.delete(failKey);
            p.latMs = `${Date.now() - t0} ms`;
            alivePeers.push(p);
            return;
          }
        } catch {}
        // أثناء أول 35 ثانية من انضمام الجهاز (انتشار DNS لنفق Cloudflare) لا نستبعده
        if (p.serverTs && (srvNow - p.serverTs) < 35000) {
          p.latMs = 'جاري التجهيز...';
          alivePeers.push(p);
          return;
        }
        const fails = (vnetFailCounts.get(failKey) || 0) + 1;
        vnetFailCounts.set(failKey, fails);
        if (fails < 4) { p.latMs = '-'; alivePeers.push(p); }
      }));
      // الأجهزة المتصلة بلوحتي الآن (لمنع الاتصال المتبادل وعرضها في الواجهة)
      const busyIds = activeShareClientIds();
      for (const p of alivePeers) p.connectedToMe = !p.isSelf && busyIds.has(p.clientId);
      vnetState.peers = alivePeers;
      // إذا الجهاز اللي أنا متصل بلوحته أعاد تشغيل النفق وتغيّر رابطه، نتبع الرابط الجديد تلقائياً
      const cc = readConnectCfg();
      if (cc.enabled && cc.token && cc.hostClientId && /^https:\/\//i.test(cc.hostIp || '')) {
        const hp = alivePeers.find(p => p.clientId === cc.hostClientId && p.url);
        if (hp && hp.url !== cc.hostIp) {
          cc.hostIp = hp.url;
          writeConnectCfg(cc);
          startClientSyncStream();
        }
      }
      const hostNode = alivePeers.find(p => p.isHost && p.url);
      vnetState.hostReachable = Boolean(hostNode);
      vnetState.hostName = hostNode ? hostNode.hostname : '';
      notifyShareUpdate();
    }
  } catch {} finally {
    vnetPolling = false;
  }
}

async function startVnet(overrideCfg, isAutoStart = false) {
  const c = readConnectCfg();
  const cfg = Object.assign({ enabled: false, mode: 'host', name: '', secret: '', kicked: [] }, c.vnet, overrideCfg || {});
  if (!cfg.name || !cfg.secret) return { ok: false, error: 'أدخل اسم الشبكة وكلمة السر أولاً' };
  c.vnet = Object.assign({}, cfg, { enabled: isAutoStart ? true : false });
  writeConnectCfg(c);
  stopVnet();
  vnetState.error = '';

  if (cfg.mode === 'join' && !isAutoStart && !cfg.skipVerify) {
    // Verify network name & password when joining a new network (unless re-joining a saved network)
    const chk = await fetchVnetMesh(cfg);
    if (!chk.ok && chk.badSecret) {
      vnetState.error = chk.error;
      return { ok: false, error: chk.error };
    }
    if (chk.ok) {
      const myHost = os.hostname().toLowerCase();
      const myVip = vnetVirtualIp(c.clientId);
      const amKicked = (chk.kickedList || []).some(k =>
        (k.hostname && String(k.hostname).toLowerCase() === myHost) ||
        (k.ip && normIp(k.ip) === normIp(myVip))
      );
      if (amKicked) {
        vnetState.error = 'تم طردك من هذه الشبكة من قِبل مدير الشبكة';
        return { ok: false, error: vnetState.error };
      }
      vnetState.peers = chk.peers;
    }
  }

  try {
    vnetState.running = true;
    vnetState.myIp = vnetVirtualIp(c.clientId);
    cfg.enabled = true;
    cfg.panelOn = true;
    const saved = Array.isArray(c.vnet.savedNetworks) ? c.vnet.savedNetworks.slice() : [];
    const exIdx = saved.findIndex(n => String(n.name || '').toLowerCase() === cfg.name.toLowerCase());
    const netRec = {
      name: cfg.name,
      secret: cfg.secret,
      isCreator: exIdx >= 0 ? Boolean(saved[exIdx].isCreator || cfg.mode === 'host') : (cfg.mode === 'host'),
      updatedAt: Date.now()
    };
    if (exIdx >= 0) saved[exIdx] = netRec; else saved.unshift(netRec);
    cfg.savedNetworks = saved;
    cfg.mode = netRec.isCreator ? 'host' : 'join';
    delete cfg.skipVerify;
    c.vnet = cfg;
    writeConnectCfg(c);
    await publishSelfPresence(cfg);
    // Start Cloudflare tunnel in background for BOTH creator and joined members so anyone can connect to anyone without blocking!
    spawnCloudflaredTunnel().then(u => {
      if (u && vnetState.running) {
        publishSelfPresence(readConnectCfg().vnet || cfg).catch(() => {});
        setTimeout(() => { if (vnetState.running) publishSelfPresence(readConnectCfg().vnet || cfg).catch(() => {}); }, 6000);
      }
      notifyShareUpdate();
    }).catch(e => { if (vnetState.running) { vnetState.error = errText(e); notifyShareUpdate(); } });
    vnetState.pubT = setInterval(() => {
      if (!vnetState.running) return;
      // إعادة تشغيل النفق تلقائياً إذا توقف (انقطاع إنترنت أو إغلاق cloudflared)
      if (!vnetState.proc && !vnetState.downloading && !vnetState.respawning) {
        vnetState.respawning = true;
        spawnCloudflaredTunnel().then(u => {
          if (u && vnetState.running) { vnetState.error = ''; return publishSelfPresence(readConnectCfg().vnet || cfg); }
        }).catch(e => { vnetState.error = errText(e); }).finally(() => { vnetState.respawning = false; notifyShareUpdate(); });
        return;
      }
      publishSelfPresence(readConnectCfg().vnet || cfg).catch(() => {});
    }, 25000);
    vnetState.pollT = setInterval(pollVnetHealth, 8000);
    setTimeout(pollVnetHealth, 1200);
    notifyShareUpdate();
    return { ok: true };
  } catch (e) {
    stopVnet();
    vnetState.error = errText(e);
    return { ok: false, error: vnetState.error };
  }
}

ipcMain.handle('vnet:setPanelEnabled', async (_e, { enabled }) => {
  const c = readConnectCfg();
  if (!c.vnet) c.vnet = { enabled: false, mode: 'host', name: '', secret: '', kicked: [] };
  c.vnet.panelOn = !!enabled;
  if (!enabled) {
    await stopVnet(true);
    c.vnet.enabled = false;
    if (c.enabled && c.hostIp && c.token && !/^https?:\/\//i.test(c.hostIp)) upsertSavedHost(c, c);
    c.enabled = false;
    c.token = '';
    c.hostIp = ''; c.hostName = ''; c.hostClientId = '';
    stopClientSyncStream();
  }
  writeConnectCfg(c);
  notifyShareUpdate();
  return { ok: true };
});

let vnetConnecting = false;
ipcMain.handle('vnet:directConnect', async (_e, { url, hostname, clientId }) => {
  const c = readConnectCfg();
  if (!c.vnet || !c.vnet.name || !c.vnet.secret || !vnetState.running) return { ok: false, error: 'انضم لشبكة أولاً' };
  const target = String(url || '').trim().replace(/\/+$/, '');
  if (!/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/i.test(target)) return { ok: false, error: 'رابط الجهاز غير جاهز بعد، انتظر لحظة' };
  if (vnetState.tunnelUrl && target === vnetState.tunnelUrl) return { ok: false, error: 'لا يمكن الاتصال بنفس الجهاز' };
  const tcid = String(clientId || '').trim();
  // منع الاتصال المتبادل: الجهاز اللي متصل بلوحتي الآن ما أقدر أتصل بلوحته
  if (tcid && activeShareClientIds().has(tcid)) {
    return { ok: false, error: `الجهاز «${hostname || tcid}» متصل بلوحتك حالياً — لا يمكن الاتصال بلوحته في نفس الوقت` };
  }
  if (vnetConnecting) return { ok: false, error: 'جاري الاتصال بجهاز آخر، انتظر لحظة' };
  vnetConnecting = true;
  try {
    const res = await fetchT(`${target}/share/vnet/direct-connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-app-version': app.getVersion() },
      body: JSON.stringify({
        clientId: c.clientId,
        clientName: os.hostname(),
        ip: vnetVirtualIp(c.clientId),
        sec: vnetSecretHash(c.vnet.name, c.vnet.secret)
      })
    }, 20000);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok || !data.token) return { ok: false, error: data.error || `تعذر الاتصال بالجهاز (${res.status})` };
    if (data.hostVersion && data.hostVersion !== app.getVersion()) {
      return { ok: false, error: `إصدار الجهاز الآخر (v${data.hostVersion}) مختلف عن إصدارك (v${app.getVersion()}) — حدّث الجهازين لنفس الإصدار` };
    }
    const cur = readConnectCfg();
    cur.enabled = true;
    cur.hostIp = target;
    cur.hostPort = 443;
    cur.hostName = data.hostName || hostname || target;
    cur.hostClientId = data.hostClientId || tcid || '';
    cur.token = data.token;
    writeConnectCfg(cur);
    startClientSyncStream();
    notifyShareUpdate();
    return { ok: true, hostName: cur.hostName };
  } catch {
    return { ok: false, error: 'تعذر الوصول للجهاز الآخر خلال المهلة، تأكد أنه ما زال متصلاً بالشبكة ثم حاول مرة ثانية' };
  } finally {
    vnetConnecting = false;
  }
});

function getVnetStatusPayload() {
  const c = readConnectCfg();
  return {
    installed: fs.existsSync(cfExePath),
    running: vnetState.running,
    downloading: vnetState.downloading,
    dlPct: vnetState.dlPct,
    error: vnetState.error,
    myIp: vnetVirtualIp(c.clientId),
    myHost: os.hostname(),
    tunnelReady: Boolean(vnetState.tunnelUrl),
    peers: vnetState.peers,
    hostReachable: vnetState.hostReachable,
    hostName: vnetState.hostName,
    cfg: c.vnet || { enabled: false, panelOn: false, mode: 'host', name: '', secret: '', kicked: [], savedNetworks: [] }
  };
}
function notifyVnetUpdate() {
  if (mainWin && !mainWin.isDestroyed()) {
    try { mainWin.webContents.send('vnet:update', getVnetStatusPayload()); } catch {}
  }
}

ipcMain.handle('vnet:status', async () => getVnetStatusPayload());

ipcMain.handle('vnet:deleteSaved', (_e, { name }) => {
  const c = readConnectCfg();
  if (!c.vnet) return { ok: false };
  const target = String(name || '').trim().toLowerCase();
  c.vnet.savedNetworks = (c.vnet.savedNetworks || []).filter(n => String(n.name || '').toLowerCase() !== target);
  if (String(c.vnet.name || '').toLowerCase() === target) {
    stopVnet(true);
    c.vnet.enabled = false;
    c.vnet.name = '';
    c.vnet.secret = '';
    if (c.enabled && /^https?:\/\//i.test(c.hostIp || '')) {
      c.enabled = false; c.token = ''; c.hostIp = ''; c.hostName = ''; c.hostClientId = '';
      stopClientSyncStream();
      if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('db:reload');
    }
  }
  writeConnectCfg(c);
  notifyShareUpdate();
  return { ok: true };
});

ipcMain.handle('vnet:start', async (_e, { mode, name, secret, skipVerify }) => {
  return await startVnet({ mode: mode === 'join' ? 'join' : 'host', name: String(name || '').trim(), secret: String(secret || '').trim(), enabled: true, skipVerify: !!skipVerify }, false);
});

ipcMain.handle('vnet:stop', async () => {
  await stopVnet(true);
  const c = readConnectCfg();
  if (c.vnet) c.vnet.enabled = false;
  // الفصل من الشبكة يفصل أي اتصال قائم بلوحة جهاز عبر الشبكة ويرجعك للوحتك
  if (c.enabled && /^https?:\/\//i.test(c.hostIp || '')) {
    c.enabled = false; c.token = ''; c.hostIp = ''; c.hostName = ''; c.hostClientId = '';
    stopClientSyncStream();
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('db:reload');
  }
  writeConnectCfg(c);
  notifyShareUpdate();
  return { ok: true };
});

ipcMain.handle('vnet:kick', async (_e, { hostname, ip }) => {
  const c = readConnectCfg();
  if (!c.vnet || c.vnet.mode !== 'host') return { ok: false, error: 'مدير الشبكة فقط يمكنه طرد الأجهزة' };
  const hn = String(hostname || '').trim();
  const nip = normIp(ip);
  if (!hn && !nip) return { ok: false };
  c.vnet.kicked = (c.vnet.kicked || []).filter(k => String(k.hostname || '').toLowerCase() !== hn.toLowerCase());
  c.vnet.kicked.push({ hostname: hn, ip: nip, kickedAt: Date.now() });
  writeConnectCfg(c);
  if (vnetState.running) await publishSelfPresence(c.vnet).catch(() => {});
  const db = readDbFile();
  if (db && db.settings && Array.isArray(db.settings.sharedClients)) {
    const victims = db.settings.sharedClients.filter(x =>
      (hn && String(x.clientName || '').toLowerCase() === hn.toLowerCase()) ||
      (nip && normIp(x.ip) === nip)
    );
    if (victims.length) {
      const vids = new Set(victims.map(v => v.clientId));
      db.settings.sharedClients = db.settings.sharedClients.filter(x => !vids.has(x.clientId));
      appendActivityLog(db, 'sys', `الشبكة الافتراضية: تم طرد الجهاز «${hn || nip}»`);
      writeDbFile(db);
      for (const [res, meta] of shareState.sseClients.entries()) {
        if (vids.has(meta.clientId)) { try { res.write(`data: ${JSON.stringify({ type: 'revoked' })}\n\n`); res.end(); } catch {} shareState.sseClients.delete(res); }
      }
      if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('db:reload');
    }
  }
  await pollVnetHealth();
  notifyShareUpdate();
  return { ok: true };
});

ipcMain.handle('vnet:unkick', async (_e, { hostname, ip }) => {
  const c = readConnectCfg();
  if (!c.vnet) return { ok: false };
  const hn = String(hostname || '').trim().toLowerCase();
  const nip = normIp(ip);
  c.vnet.kicked = (c.vnet.kicked || []).filter(k =>
    !(hn && String(k.hostname || '').toLowerCase() === hn) &&
    !(nip && normIp(k.ip) === nip)
  );
  writeConnectCfg(c);
  if (vnetState.running && c.vnet.mode === 'host') await publishSelfPresence(c.vnet).catch(() => {});
  await pollVnetHealth();
  notifyShareUpdate();
  return { ok: true };
});

if (gotLock) {
  app.whenReady().then(() => {
    cleanupOldUpdateFiles();
    createWindow();
    runDailyAutoBackup();
    setInterval(runDailyAutoBackup, 6 * 3600 * 1000);
    startAdmsServer();
    startShareServer();
    startClientSyncStream();
    const initCfg = readConnectCfg();
    if (initCfg.vnet && initCfg.vnet.enabled && initCfg.vnet.name && initCfg.vnet.secret) {
      startVnet(initCfg.vnet, true);
    }
    setInterval(checkAdmsHeartbeat, 20000);
    startTelegramBot();
    setInterval(checkDailyAutoReport, 30000);
    setTimeout(checkLicenseExpiryAlert, 12000);
    setInterval(checkLicenseExpiryAlert, 6 * 3600 * 1000);
  });
}
app.on('before-quit', () => { isQuitting = true; flushAdmsDbNow(); stopVnet(true); stopTelegramBot(); stopAdmsServer(); stopShareServer(); });
app.on('window-all-closed', () => { if (isQuitting) app.quit(); });
