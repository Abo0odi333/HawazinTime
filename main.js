const { app, BrowserWindow, ipcMain, dialog, Menu, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const ZKLib = require('node-zklib');

const GITHUB_REPO = 'Abo0odi333/HawazinTime';

const dataDir = path.join(app.getPath('documents'), 'HawazinTime');
const dbFile = path.join(dataDir, 'db.json');
fs.mkdirSync(dataDir, { recursive: true });
// نقل البيانات القديمة (إن وجدت) من مكان البرنامج إلى المستندات
try {
  const old = path.join(process.env.PORTABLE_EXECUTABLE_DIR || '', 'HawazinTime-data', 'db.json');
  if (process.env.PORTABLE_EXECUTABLE_DIR && !fs.existsSync(dbFile) && fs.existsSync(old)) fs.copyFileSync(old, dbFile);
} catch {}

function createWindow() {
  Menu.setApplicationMenu(null);
  const win = new BrowserWindow({
    width: 1400, height: 860, minWidth: 1100, minHeight: 700,
    title: 'HawazinTime', backgroundColor: '#f1f4f0', autoHideMenuBar: true,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

ipcMain.handle('db:load', () => {
  try { return fs.existsSync(dbFile) ? JSON.parse(fs.readFileSync(dbFile, 'utf8')) : null; }
  catch (e) { try { return JSON.parse(fs.readFileSync(dbFile + '.bak', 'utf8')); } catch { return null; } }
});
ipcMain.handle('db:save', (_e, db) => {
  const tmp = dbFile + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  if (fs.existsSync(dbFile)) fs.copyFileSync(dbFile, dbFile + '.bak');
  fs.renameSync(tmp, dbFile);
  return true;
});
ipcMain.handle('app:dataDir', () => dataDir);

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

// سحب الطلاب والبصمات من الجهاز
ipcMain.handle('device:sync', async (_e, { ip, port, since, withUsers, enc }) => {
  let zk;
  try {
    zk = await connect(ip, port);
    let info = {}; try { info = await zk.getInfo(); } catch {}
    let users = [];
    if (withUsers) {
      const u = await withTimeout(zk.getUsers(), 60000, 'انتهت مهلة قراءة الطلاب');
      users = (u.data || []).map(x => ({ id: String(x.userId), name: decodeName(x.nameHex, enc || 'auto'), card: x.cardno || 0, uid: x.uid }));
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
    await new Promise((resolve, reject) => { out.end(); out.on('finish', resolve); out.on('error', reject); });
    if (isSetup) {
      const openErr = await shell.openPath(tmpExe);
      if (openErr) return { ok: false, error: openErr };
      setTimeout(() => app.quit(), 600);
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

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
