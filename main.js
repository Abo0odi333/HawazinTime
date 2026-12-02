const { app, BrowserWindow, ipcMain, dialog, Menu, shell, Tray, nativeImage, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const ZKLib = require('node-zklib');
const Logic = require('./renderer/logic.js');

const GITHUB_REPO = 'Abo0odi333/HawazinTime';
const DEFAULT_TG = {
  enabled: true,
  password: 'HA20ZN30',
  token: '',
  whitelist: [],
  autoReportEnabled: false,
  autoReportTime: '09:05',
  autoReportKind: 'all',
  lastAutoReportDate: ''
};
let mainWin = null, tray = null, isQuitting = false;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) { app.quit(); }
else {
  app.on('second-instance', () => {
    if (mainWin) { if (mainWin.isMinimized()) mainWin.restore(); mainWin.show(); mainWin.focus(); }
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
    { label: 'فتح HawazinTime', click: () => { if (mainWin) { mainWin.show(); mainWin.focus(); } } },
    { type: 'separator' },
    { label: 'إغلاق نهائي', click: () => { isQuitting = true; app.quit(); } }
  ]));
  tray.on('click', () => { if (mainWin) { mainWin.show(); mainWin.focus(); } });
  tray.on('double-click', () => { if (mainWin) { mainWin.show(); mainWin.focus(); } });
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
  mainWin.on('close', e => {
    if (isQuitting) return;
    const db = readDbFile();
    const toTray = !db || !db.settings || db.settings.minimizeToTray !== false;
    if (toTray) {
      e.preventDefault();
      ensureTray();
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

function readDbFile() {
  try { return fs.existsSync(dbFile) ? JSON.parse(fs.readFileSync(dbFile, 'utf8')) : null; }
  catch (e) { try { return JSON.parse(fs.readFileSync(dbFile + '.bak', 'utf8')); } catch { return null; } }
}
function writeDbFile(db) {
  const tmp = dbFile + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  if (fs.existsSync(dbFile)) fs.copyFileSync(dbFile, dbFile + '.bak');
  fs.renameSync(tmp, dbFile);
}

ipcMain.handle('db:load', () => readDbFile());
ipcMain.handle('db:save', (_e, db) => { writeDbFile(db); return true; });
ipcMain.handle('app:dataDir', () => dataDir);
ipcMain.handle('app:openBackupsDir', () => {
  const bdir = path.join(dataDir, 'backups');
  fs.mkdirSync(bdir, { recursive: true });
  shell.openPath(bdir);
  return bdir;
});
function showDesktopNotif(title, body) {
  try {
    const db = readDbFile();
    if (db && db.settings && db.settings.desktopNotif === false) return false;
    if (!Notification.isSupported()) return false;
    new Notification({ title: title || 'HawazinTime', body: body || '', icon: path.join(__dirname, 'assets', 'icon.png') }).show();
    return true;
  } catch { return false; }
}
function appendActivityLog(db, type, text) {
  if (!db) return;
  if (!Array.isArray(db.logs)) db.logs = [];
  db.logs.unshift({ ts: Date.now(), type: type || 'sys', text: String(text || '') });
  if (db.logs.length > 250) db.logs.length = 250;
}
ipcMain.handle('app:notify', (_e, { title, body }) => showDesktopNotif(title, body));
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

// محاولة رفع صورة الطالب لأجهزة البصمة (للأجهزة الداعمة لرفع الصور عبر المنفذ 4370)
ipcMain.handle('device:pushUserPhoto', async (_e, { devices, userId, dataUrl }) => {
  if (!userId || !dataUrl || !dataUrl.includes(',')) return { ok: false, okCount: 0 };
  const jpg = Buffer.from(dataUrl.split(',')[1], 'base64');
  const fname = Buffer.from(`${userId}.jpg\0`, 'ascii');
  const payload = Buffer.concat([fname, jpg]);
  const CMD_PREPARE_DATA = 1500, CMD_DATA = 1501, CMD_REFRESHDATA = 1013;
  let okCount = 0;
  for (const dev of (devices || [])) {
    let zk;
    try {
      zk = await connect(dev.ip, dev.port);
      const szBuf = Buffer.alloc(4);
      szBuf.writeUInt32LE(payload.length, 0);
      await withTimeout(zk.executeCmd(CMD_PREPARE_DATA, szBuf), 8000, 'prep');
      await withTimeout(zk.executeCmd(CMD_DATA, payload), 12000, 'data');
      try { await withTimeout(zk.executeCmd(CMD_REFRESHDATA, ''), 6000, 'refresh'); } catch {}
      okCount++;
    } catch {}
    finally { try { if (zk) await zk.disconnect(); } catch {} }
  }
  return { ok: okCount > 0, okCount };
});

ipcMain.handle('file:openXlsx', async () => {
  const r = await dialog.showOpenDialog({ filters: [{ name: 'Excel', extensions: ['xlsx', 'xls'] }], properties: ['openFile'] });
  if (r.canceled || !r.filePaths[0]) return null;
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(r.filePaths[0]);
  const ws = wb.worksheets[0];
  if (!ws) return [];
  const rows = [];
  ws.eachRow(row => {
    const vals = [];
    for (let c = 1; c <= 5; c++) {
      let v = row.getCell(c).value;
      if (v && typeof v === 'object') v = v.result !== undefined ? v.result : (v.text || (v.richText ? v.richText.map(x => x.text).join('') : ''));
      vals.push(v == null ? '' : String(v).trim());
    }
    if (vals.some(Boolean)) rows.push(vals);
  });
  return rows;
});

const withTimeout = (p, ms, msg) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);

async function connect(ip, port) {
  const zk = new ZKLib(ip, Number(port) || 4370, 10000, 4000);
  await withTimeout(zk.createSocket(), 12000, 'انتهت مهلة الاتصال بالجهاز ' + ip);
  return zk;
}

function decodeName(hex, enc) {
  let buf = Buffer.from(hex || '', 'hex');
  const utf16 = enc === 'utf-16le' || (enc === 'auto' && buf.length > 3 && (buf[1] === 0 || buf[1] === 6) && (buf[3] === 0 || buf[3] === 6));
  if (utf16) { let e = buf.length; for (let i = 0; i + 1 < buf.length; i += 2) if (buf[i] === 0 && buf[i + 1] === 0) { e = i; break; } return new TextDecoder('utf-16le').decode(buf.subarray(0, e)).trim(); }
  const z = buf.indexOf(0); if (z >= 0) buf = buf.subarray(0, z);
  if (!buf.length) return '';
  if (enc === 'auto') { try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).trim(); } catch { return new TextDecoder('windows-1256').decode(buf).trim(); } }
  return new TextDecoder(enc).decode(buf).trim();
}
module.exports = { decodeName };
const errText = e => (e && (e.message || e.err && e.err.message)) || String(e);

ipcMain.handle('device:test', async (_e, { ip, port }) => {
  let zk;
  try {
    zk = await connect(ip, port);
    let info = {}; try { info = await zk.getInfo(); } catch {}
    return { ok: true, info };
  } catch (e) { return { ok: false, error: errText(e) }; }
  finally { try { await zk.disconnect(); } catch {} }
});

// قراءة قوالب بصمات الأصابع الفعلية (FCT_FINGERTMP) من جهاز البصمة
async function getFingerprintCounts(zk) {
  const client = zk.connectionType === 'tcp' ? zk.zklibTcp : zk.zklibUdp;
  if (!client || typeof client.readWithBuffer !== 'function') return { ok: false, counts: new Map() };
  const reqs = [
    Buffer.from([0x01, 0x07, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
    Buffer.from([0x01, 0x09, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
  ];
  for (const req of reqs) {
    try {
      if (client.socket) { try { await client.freeData(); } catch {} }
      const res = await withTimeout(client.readWithBuffer(req), 35000, 'fp timeout');
      if (client.socket) { try { await client.freeData(); } catch {} }
      if (!res || !res.data || res.data.length < 4) continue;
      let buf = res.data.subarray(4);
      const counts = new Map();
      let offset = 0, parsed = 0;
      while (offset + 6 <= buf.length) {
        const size = buf.readUInt16LE(offset);
        if (size < 6 || offset + size > buf.length) break;
        const uid = buf.readUInt16LE(offset + 2);
        const valid = buf[offset + 5];
        if (valid !== 0) {
          counts.set(uid, (counts.get(uid) || 0) + 1);
          parsed++;
        }
        offset += size;
      }
      if (parsed > 0 || buf.length === 0) return { ok: true, counts };
    } catch {}
  }
  return { ok: false, counts: new Map() };
}

function encodeUserData72({ uid, role = 0, password = '', name = '', cardno = 0, userId = '' }) {
  const buf = Buffer.alloc(72, 0);
  buf.writeUInt16LE(uid & 0xffff, 0);
  buf.writeUInt8(role & 0xff, 2);
  Buffer.from(String(password || ''), 'ascii').subarray(0, 8).copy(buf, 3);
  // Truncate UTF-8 cleanly without splitting multi-byte Arabic chars
  let nameBuf = Buffer.from(String(name || ''), 'utf8');
  if (nameBuf.length > 23) {
    let s = String(name || '');
    while (Buffer.byteLength(s, 'utf8') > 23 && s.length > 0) s = s.slice(0, -1);
    nameBuf = Buffer.from(s, 'utf8');
  }
  nameBuf.copy(buf, 11);
  buf.writeUInt32LE((cardno >>> 0) || 0, 35);
  buf.writeUInt8(1, 39);
  Buffer.from(String(userId || ''), 'ascii').subarray(0, 23).copy(buf, 48);
  return buf;
}

// رفع / تحديث الطلاب على أجهزة البصمة (مزامنة ثنائية الاتجاه)
ipcMain.handle('device:pushUsers', async (_e, { devices, users }) => {
  const CMD_USER_WRQ = 8, CMD_REFRESHDATA = 1013;
  let okCount = 0, failCount = 0;
  for (const dev of (devices || [])) {
    let zk;
    try {
      zk = await connect(dev.ip, dev.port);
      const cur = await withTimeout(zk.getUsers(), 45000, 'timeout');
      const byId = new Map();
      let maxUid = 0;
      for (const u of (cur.data || [])) {
        byId.set(String(u.userId), u);
        if (u.uid > maxUid) maxUid = u.uid;
      }
      for (const st of (users || [])) {
        const id = String(st.id);
        const ex = byId.get(id);
        const uid = ex ? ex.uid : ++maxUid;
        const pkt = encodeUserData72({
          uid,
          role: ex ? (ex.role || 0) : 0,
          password: ex ? (ex.password || '') : '',
          name: st.name || id,
          cardno: ex ? (ex.cardno || 0) : (st.card || 0),
          userId: id
        });
        await withTimeout(zk.executeCmd(CMD_USER_WRQ, pkt), 10000, 'push user timeout');
      }
      try { await withTimeout(zk.executeCmd(CMD_REFRESHDATA, ''), 8000, 'refresh'); } catch {}
      okCount++;
    } catch { failCount++; }
    finally { try { if (zk) await zk.disconnect(); } catch {} }
  }
  return { ok: okCount > 0, okCount, failCount };
});

// حذف طلاب من أجهزة البصمة
ipcMain.handle('device:deleteUsers', async (_e, { devices, userIds }) => {
  const CMD_DELETE_USER = 18, CMD_REFRESHDATA = 1013;
  const idSet = new Set((userIds || []).map(String));
  let okCount = 0, failCount = 0;
  for (const dev of (devices || [])) {
    let zk;
    try {
      zk = await connect(dev.ip, dev.port);
      const cur = await withTimeout(zk.getUsers(), 45000, 'timeout');
      for (const u of (cur.data || [])) {
        if (!idSet.has(String(u.userId))) continue;
        const b = Buffer.alloc(2);
        b.writeUInt16LE(u.uid & 0xffff, 0);
        await withTimeout(zk.executeCmd(CMD_DELETE_USER, b), 10000, 'del user timeout');
      }
      try { await withTimeout(zk.executeCmd(CMD_REFRESHDATA, ''), 8000, 'refresh'); } catch {}
      okCount++;
    } catch { failCount++; }
    finally { try { if (zk) await zk.disconnect(); } catch {} }
  }
  return { ok: okCount > 0, okCount, failCount };
});

// استخراج قوالب البصمات الخام مع أرقام المستخدمين لنسخها بين الأجهزة
async function getRawTemplates(zk) {
  const client = zk.connectionType === 'tcp' ? zk.zklibTcp : zk.zklibUdp;
  if (!client || typeof client.readWithBuffer !== 'function') return [];
  const reqs = [
    Buffer.from([0x01, 0x07, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
    Buffer.from([0x01, 0x09, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
  ];
  for (const req of reqs) {
    try {
      if (client.socket) { try { await client.freeData(); } catch {} }
      const res = await withTimeout(client.readWithBuffer(req), 35000, 'fp timeout');
      if (client.socket) { try { await client.freeData(); } catch {} }
      if (!res || !res.data || res.data.length < 4) continue;
      const buf = res.data.subarray(4);
      const list = [];
      let offset = 0;
      while (offset + 6 <= buf.length) {
        const size = buf.readUInt16LE(offset);
        if (size < 6 || offset + size > buf.length) break;
        const uid = buf.readUInt16LE(offset + 2);
        const fid = buf[offset + 4];
        const flag = buf[offset + 5];
        if (flag !== 0) {
          list.push({ uid, fid, flag, tpl: Buffer.from(buf.subarray(offset + 6, offset + size)) });
        }
        offset += size;
      }
      if (list.length > 0 || buf.length === 0) return list;
    } catch {}
  }
  return [];
}

function encodeZkTime(d) {
  const t = ((d.getFullYear() - 2000) * 12 * 31 + (d.getMonth() * 31) + (d.getDate() - 1)) * 86400
    + (d.getHours() * 60 + d.getMinutes()) * 60 + d.getSeconds();
  const b = Buffer.alloc(4);
  b.writeUInt32LE(t >>> 0, 0);
  return b;
}

// #1 نسخ المستخدمين وبصمات الأصابع بين جميع الأجهزة
ipcMain.handle('device:cloneFingerprints', async (_e, { devices }) => {
  const CMD_USER_WRQ = 8, CMD_USERTEMP_WRQ = 10, CMD_REFRESHDATA = 1013;
  const masterUsers = new Map(); // userId -> user
  const masterTpls = new Map();  // userId|fid -> { userId, fid, flag, tpl }
  const devData = [];
  for (const dev of (devices || [])) {
    let zk;
    try {
      zk = await connect(dev.ip, dev.port);
      const uRes = await withTimeout(zk.getUsers(), 45000, 'users timeout');
      const tpls = await getRawTemplates(zk);
      const uidToUserId = new Map();
      const byUserId = new Map();
      let maxUid = 0;
      for (const u of (uRes.data || [])) {
        const id = String(u.userId);
        uidToUserId.set(u.uid, id);
        byUserId.set(id, u);
        if (u.uid > maxUid) maxUid = u.uid;
        if (!masterUsers.has(id)) masterUsers.set(id, u);
      }
      const hasTpl = new Set();
      for (const tp of tpls) {
        const id = uidToUserId.get(tp.uid);
        if (!id) continue;
        const key = id + '|' + tp.fid;
        hasTpl.add(key);
        if (!masterTpls.has(key)) masterTpls.set(key, { userId: id, fid: tp.fid, flag: tp.flag, tpl: tp.tpl });
      }
      devData.push({ dev, byUserId, hasTpl, maxUid });
    } catch {}
    finally { try { if (zk) await zk.disconnect(); } catch {} }
  }
  let okDevices = 0, pushedUsers = 0, pushedTpls = 0;
  for (const item of devData) {
    let zk;
    try {
      zk = await connect(item.dev.ip, item.dev.port);
      let changed = false;
      for (const [id, mu] of masterUsers.entries()) {
        if (!item.byUserId.has(id)) {
          const uid = ++item.maxUid;
          const pkt = encodeUserData72({ uid, role: mu.role || 0, password: mu.password || '', name: mu.name || id, cardno: mu.cardno || 0, userId: id });
          await withTimeout(zk.executeCmd(CMD_USER_WRQ, pkt), 10000, 'push user');
          item.byUserId.set(id, { uid, userId: id });
          pushedUsers++; changed = true;
        }
      }
      for (const [key, mt] of masterTpls.entries()) {
        if (item.hasTpl.has(key)) continue;
        const u = item.byUserId.get(mt.userId);
        if (!u) continue;
        const header = Buffer.alloc(6);
        header.writeUInt16LE(mt.tpl.length + 6, 0);
        header.writeUInt16LE(u.uid & 0xffff, 2);
        header.writeUInt8(mt.fid & 0xff, 4);
        header.writeUInt8(mt.flag & 0xff, 5);
        await withTimeout(zk.executeCmd(CMD_USERTEMP_WRQ, Buffer.concat([header, mt.tpl])), 10000, 'push tpl');
        pushedTpls++; changed = true;
      }
      if (changed) { try { await withTimeout(zk.executeCmd(CMD_REFRESHDATA, ''), 8000, 'refresh'); } catch {} }
      okDevices++;
    } catch {}
    finally { try { if (zk) await zk.disconnect(); } catch {} }
  }
  return { ok: okDevices > 0, okDevices, pushedUsers, pushedTpls };
});

// #2 ضبط ومزامنة ساعة أجهزة البصمة مع وقت الكمبيوتر
ipcMain.handle('device:syncTime', async (_e, { devices }) => {
  const CMD_SET_TIME = 202;
  let okCount = 0, failCount = 0;
  for (const dev of (devices || [])) {
    let zk;
    try {
      zk = await connect(dev.ip, dev.port);
      await withTimeout(zk.executeCmd(CMD_SET_TIME, encodeZkTime(new Date())), 10000, 'set time');
      okCount++;
    } catch { failCount++; }
    finally { try { if (zk) await zk.disconnect(); } catch {} }
  }
  return { ok: okCount > 0, okCount, failCount };
});

// #4 إعادة تشغيل جهاز البصمة عن بُعد
ipcMain.handle('device:restart', async (_e, { ip, port }) => {
  const CMD_RESTART = 1004;
  let zk;
  try {
    zk = await connect(ip, port);
    try { await withTimeout(zk.executeCmd(CMD_RESTART, ''), 6000, 'restart'); } catch {}
    return { ok: true };
  } catch (e) { return { ok: false, error: errText(e) }; }
  finally { try { if (zk) await zk.disconnect(); } catch {} }
});

// #3 الاستماع الفوري للبصمات (Real-Time Logs)
const rtClients = new Map();
async function stopRealtimeAll() {
  for (const zk of rtClients.values()) { try { await zk.disconnect(); } catch {} }
  rtClients.clear();
}
ipcMain.handle('device:realtime', async (_e, { enabled, devices }) => {
  await stopRealtimeAll();
  if (!enabled) return { ok: true, active: 0 };
  let active = 0;
  for (const dev of (devices || [])) {
    try {
      const zk = await connect(dev.ip, dev.port);
      rtClients.set(dev.id, zk);
      zk.getRealTimeLogs(log => {
        if (!log || !log.userId) return;
        const t = new Date(log.attTime || Date.now()).getTime();
        if (mainWin && !mainWin.isDestroyed()) {
          mainWin.webContents.send('device:rtPunch', { deviceId: dev.id, userId: String(log.userId), timeMs: isFinite(t) ? t : Date.now() });
        }
      });
      active++;
    } catch {}
  }
  return { ok: true, active };
});

// سحب الطلاب والبصمات من الجهاز
ipcMain.handle('device:sync', async (_e, { ip, port, since, withUsers, enc }) => {
  let zk;
  try {
    zk = await connect(ip, port);
    let info = {}; try { info = await zk.getInfo(); } catch {}
    let users = [];
    if (withUsers) {
      const u = await withTimeout(zk.getUsers(), 60000, 'انتهت مهلة قراءة الطلاب');
      const fp = await getFingerprintCounts(zk);
      users = (u.data || []).map(x => ({
        id: String(x.userId),
        name: decodeName(x.nameHex, enc || 'auto'),
        card: x.cardno || 0,
        uid: x.uid,
        fpCount: fp.ok ? (fp.counts.get(x.uid) || 0) : null
      }));
    }
    const a = await withTimeout(zk.getAttendances(), 120000, 'انتهت مهلة قراءة البصمات');
    const logs = [];
    for (const r of (a.data || [])) {
      const t = new Date(r.recordTime).getTime();
      if (!isFinite(t) || (since && t <= since)) continue;
      logs.push([String(r.deviceUserId), t]);
    }
    return { ok: true, info, users, logs };
  } catch (e) { return { ok: false, error: errText(e) }; }
  finally { try { await zk.disconnect(); } catch {} }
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
    if (!res.ok) return { ok: false, current, error: `خطأ من GitHub (${res.status})` };
    const rel = await res.json();
    const latest = String(rel.tag_name || '').replace(/^v/i, '');
    const exeAsset = (rel.assets || []).find(a => /\.exe$/i.test(a.name));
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

ipcMain.handle('update:install', async (e, { downloadUrl }) => {
  if (!downloadUrl) return { ok: false, error: 'رابط التحميل غير متوفر' };
  try {
    const res = await fetch(downloadUrl, { headers: { 'User-Agent': 'HawazinTime-Updater' } });
    if (!res.ok || !res.body) return { ok: false, error: `تعذر تحميل التحديث (${res.status})` };
    const total = Number(res.headers.get('content-length') || 0);
    const isSetup = /setup/i.test(downloadUrl);
    const tmpExe = path.join(os.tmpdir(), (isSetup ? 'HawazinTime-Setup-' : 'HawazinTime-update-') + Date.now() + '.exe');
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
      const openErr = await shell.openPath(tmpExe);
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
  let rows = Logic.buildReport(db, today, today, {});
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
  const rows = Logic.buildReport(db, today, today, {});
  const sm = Logic.summarize(rows);
  const tot = db.students.length;
  const att = sm.present + sm.late;
  const pct = tot ? Math.round((att / tot) * 1000) / 10 : 0;
  return [
    `📊 ملخص الحضور ليوم ${today}`,
    `━━━━━━━━━━━━━━`,
    `👥 إجمالي الطلاب: ${tot}`,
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
  const rows = Logic.buildReport(db, today, today, {});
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
      showDesktopNotif('بوت التيليجرام — HawazinTime', `انضم ${fullName} إلى القائمة البيضاء`);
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
    const db = readDbFile();
    if (!db) return;
    const tg = getTgConfig(db);
    if (!tg.enabled || !tg.token || !tg.autoReportEnabled || !tg.whitelist.length) return;
    const now = new Date();
    const today = Logic.dayKey(now.getTime());
    if (tg.lastAutoReportDate === today || Logic.isOffDay(today, db.settings)) return;
    const curHM = Logic.pad(now.getHours()) + ':' + Logic.pad(now.getMinutes());
    if (curHM < tg.autoReportTime) return;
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

app.whenReady().then(() => {
  createWindow();
  runDailyAutoBackup();
  setInterval(runDailyAutoBackup, 6 * 3600 * 1000);
  startTelegramBot();
  setInterval(checkDailyAutoReport, 30000);
});
app.on('before-quit', () => { isQuitting = true; stopTelegramBot(); stopRealtimeAll(); });
app.on('window-all-closed', () => { if (isQuitting) app.quit(); });
