const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const Logic = require('./renderer/logic.js');

const root = __dirname;
let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('✓', name);
}

test('JS syntax check (main, preload, app, logic, i18n)', () => {
  for (const rel of ['main.js', 'preload.js', 'renderer/app.js', 'renderer/logic.js', 'renderer/i18n.js']) {
    execFileSync(process.execPath, ['--check', path.join(root, rel)], { stdio: 'pipe' });
  }
});

test('package.json & icon.ico integrity', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.strictEqual(pkg.dependencies['node-zklib'], undefined, 'node-zklib must stay removed');
  const ico = fs.readFileSync(path.join(root, 'assets', 'icon.ico'));
  assert.strictEqual(ico.readUInt16LE(0), 0);
  assert.strictEqual(ico.readUInt16LE(2), 1, 'valid ICO header');
  assert.ok(ico.readUInt16LE(4) >= 4, 'multi-resolution ICO');
  // Frame 1 (32x32) must be spec-compliant Win32 BMP+AND mask (40+4096+128=4264 bytes, planes=1) for NSIS SpiderBanner
  assert.strictEqual(ico[6 + 16], 32, '32x32 frame width');
  assert.strictEqual(ico.readUInt16LE(6 + 16 + 4), 1, '32x32 frame planes=1');
  assert.strictEqual(ico.readUInt32LE(6 + 16 + 8), 4264, '32x32 frame full DIB+AND mask');
});

test('Arabic search normalization (matchQuery)', () => {
  assert.strictEqual(Logic.matchQuery('أحمد بن عبد الله', 'احمد عبدالله'.replace('عبدالله', 'عبد الله')), true);
  assert.strictEqual(Logic.matchQuery('مدرسة فاطمة الكبرى', 'فاطمه الكبري'), true);
  assert.strictEqual(Logic.matchQuery('خالد العتيبي', 'سالم'), false);
});

test('Weekend & holiday detection (isOffDay)', () => {
  const settings = { weekend: [5, 6], holidays: ['2026-09-23'] };
  assert.strictEqual(Logic.isOffDay('2026-12-04', settings), true, 'Friday is weekend');
  assert.strictEqual(Logic.isOffDay('2026-09-23', settings), true, 'National Day holiday');
  assert.strictEqual(Logic.isOffDay('2026-12-06', settings), false, 'Sunday is school day');
});

test('Attendance evaluation: present, late, absent, pending, prep filter, alwaysPresent', () => {
  const day = '2026-12-06'; // Sunday
  const at = (h, m) => new Date(2026, 11, 6, h, m, 0).getTime();
  const db = {
    shifts: [{ id: 's1', name: 'الصباحي', prep: '06:00', lateFrom: '07:15', lateTo: '08:30', end: '13:00', earlyLeave: 0 }],
    departments: [{ id: 'd1', name: '101' }],
    settings: { defaultShift: 's1', weekend: [5, 6], holidays: [], minGap: 20, absenceEnabled: true },
    students: [
      { id: '1', name: 'حاضر مبكر', dept: 'd1', shift: 's1' },
      { id: '2', name: 'متأخر 15د', dept: 'd1', shift: 's1' },
      { id: '3', name: 'غائب', dept: 'd1', shift: 's1' },
      { id: '4', name: 'مستثنى', dept: 'd1', shift: 's1', alwaysPresent: true }
    ],
    punches: [
      ['1', at(5, 30), 'dev1'], // before prep -> ignored
      ['1', at(7, 0), 'dev1'],
      ['1', at(13, 5), 'dev1'],
      ['2', at(7, 30), 'dev1']
    ]
  };

  // Before lateTo: student 3 is pending
  const mid = Logic.buildReport(db, day, day, { now: at(8, 0) });
  assert.strictEqual(mid.find(r => r.id === '3').status, 'pending');

  // After lateTo: student 3 is absent
  const rows = Logic.buildReport(db, day, day, { now: at(14, 0) });
  const byId = Object.fromEntries(rows.map(r => [r.id, r]));
  assert.strictEqual(byId['1'].status, 'present');
  assert.strictEqual(byId['1'].lateMin, 0);
  assert.strictEqual(byId['1'].first, at(7, 0));
  assert.strictEqual(byId['1'].last, at(13, 5));
  assert.strictEqual(byId['2'].status, 'late');
  assert.strictEqual(byId['2'].lateMin, 15);
  assert.strictEqual(byId['3'].status, 'absent');
  assert.strictEqual(byId['4'].status, 'present');

  const sum = Logic.summarize(rows);
  assert.deepStrictEqual(sum, { present: 2, late: 1, absent: 1, pending: 0, early: 0 });

  // Off-day (Saturday) with includeOffDayPunches: student who actually punched appears as present (never late), others are not marked present or absent
  const sat = '2026-12-05';
  const satAt = (h, m) => new Date(2026, 11, 5, h, m, 0).getTime();
  const offDb = Object.assign({}, db, { punches: [['1', satAt(15, 40), 'dev1']] });
  const offRows = Logic.buildReport(offDb, sat, sat, { now: satAt(15, 45), includeOffDayPunches: true });
  assert.strictEqual(offRows.length, 1);
  assert.strictEqual(offRows[0].id, '1');
  assert.strictEqual(offRows[0].status, 'present');
  assert.strictEqual(offRows[0].lateMin, 0);
});

test('VNet AES-256-GCM offer encryption rejects wrong password', () => {
  const crypto = require('crypto');
  const key = (n, s) => crypto.createHash('sha256').update(`ht-key:${n.toLowerCase()}:${s}`).digest();
  const enc = (obj, n, s) => {
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key(n, s), iv);
    const body = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
  };
  const dec = (b64, n, s) => {
    const b = Buffer.from(b64, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', key(n, s), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
  };
  const tok = enc({ url: 'https://demo.trycloudflare.com' }, 'Hawazin', 'HA20ZN30');
  assert.strictEqual(dec(tok, 'hawazin', 'HA20ZN30').url, 'https://demo.trycloudflare.com');
  assert.throws(() => dec(tok, 'Hawazin', 'WRONG'), 'wrong password must fail GCM auth tag');
});

test('Multi-PC sync: follower save never deletes host punches/students/fingerprints added after it loaded', () => {
  const clone = o => JSON.parse(JSON.stringify(o));
  const PROTECTED = ['license', 'sharedClients', 'theme', 'lang', 'dashLayout', 'homeSide', 'appLock', 'timeFormat'];
  const host = {
    v: 1,
    settings: { weekend: [5, 6], minGap: 20, license: { expiresAt: 9e12 }, sharedClients: [{ clientId: 'c1', token: 't' }], theme: { mode: 'dark' } },
    students: [{ id: '1', name: 'أحمد', dept: 'd1' }, { id: '2', name: 'خالد', dept: 'd1', fpCount: 1 }, { id: '9', name: 'محذوف', dept: 'd1' }],
    punches: [['1', 1000, 'dev1'], ['2', 2000, 'dev1']],
    fpTemplates: { '2|0': { id: '2', fid: '0', tmp: 'AAA' } },
    devices: [{ id: 'dv1', sn: 'SN1', name: '201' }],
    logs: [{ ts: 10, type: 'sys', text: 'a' }]
  };
  // الجهاز التابع حمّل نسخة (base) وعدّل عليها
  const base = clone(host);
  const follower = clone(base);
  follower.students[0].name = 'أحمد علي';                 // تعديل اسم
  follower.students = follower.students.filter(s => s.id !== '9'); // حذف طالب مقصود
  follower.students.push({ id: '3', name: 'سالم', dept: 'd1' });  // إضافة طالب
  follower.settings.minGap = 30;
  follower.settings.theme = { mode: 'light' };            // إعداد محلي — ما ينتقل
  follower.settings.sharedClients = [];                    // محاولة مسح المتصلين — محمي
  follower.logs.unshift({ ts: 20, type: 'edit', text: 'b' });

  // في نفس الوقت الجهاز الرئيسي استلم بصمات وقوالب جديدة من ADMS
  host.punches.push(['1', 3000, 'dev1'], ['5', 4000, 'dev1']);
  host.students.push({ id: '5', name: 'طالب 5', dept: 'd1', fromDevice: true });
  host.students[1].fpCount = 2;
  host.fpTemplates['2|1'] = { id: '2', fid: '1', tmp: 'BBB' };
  host.devices.push({ id: 'dv2', sn: 'SN2', name: '202' });

  const { patch, changes } = Logic.computeDbPatch(base, follower, { skipSettings: PROTECTED });
  assert.ok(changes > 0);
  const merged = Logic.applyDbPatch(clone(host), JSON.parse(JSON.stringify(patch)), { protectSettings: PROTECTED });

  const pk = new Set(merged.punches.map(p => p[0] + '|' + p[1]));
  ['1|1000', '2|2000', '1|3000', '5|4000'].forEach(k => assert.ok(pk.has(k), 'punch kept ' + k));
  const ids = merged.students.map(s => s.id).sort();
  assert.deepStrictEqual(ids, ['1', '2', '3', '5']);
  assert.strictEqual(merged.students.find(s => s.id === '1').name, 'أحمد علي');
  assert.strictEqual(merged.students.find(s => s.id === '2').fpCount, 2, 'host field update kept');
  assert.ok(merged.fpTemplates['2|0'] && merged.fpTemplates['2|1'], 'fingerprint templates kept');
  assert.strictEqual(merged.devices.length, 2);
  assert.strictEqual(merged.settings.minGap, 30);
  assert.strictEqual(merged.settings.theme.mode, 'dark', 'local-only setting not synced');
  assert.strictEqual(merged.settings.sharedClients.length, 1, 'host-only setting protected');
  assert.strictEqual(merged.settings.license.expiresAt, 9e12);
  assert.deepStrictEqual(merged.logs.map(l => l.ts), [20, 10]);

  // نسخة كاملة بدون base (أو قديمة) تُدمج بدون أي حذف
  const stale = clone(base); stale.students = []; stale.punches = [];
  const union = Logic.applyDbPatch(clone(host), Logic.computeDbPatch(null, stale, { skipSettings: PROTECTED }).patch, { protectSettings: PROTECTED });
  assert.strictEqual(union.students.length, host.students.length, 'stale/empty copy cannot wipe host');
  assert.strictEqual(union.punches.length, host.punches.length);

  // لا تغييرات = لا شيء يُرسل
  assert.strictEqual(Logic.computeDbPatch(base, clone(base)).changes, 0);
});

test('Share/VNet regressions: no undefined references, reverse-connect guard present', () => {
  const src = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  for (const name of ['VNET_PROXY_PORT', 'listVnetPeersForApi', 'vnetState.hostPeers']) {
    assert.ok(!src.includes(name), `${name} must not be referenced (undefined)`);
  }
  assert.ok(/function reverseConnectBlock\(/.test(src), 'reverse connection guard exists');
  assert.ok(src.includes("p === '/share/rev'"), 'tunnel polling endpoint exists (Quick Tunnels do not support SSE)');
  assert.ok(src.includes('Logic.applyDbPatch(cur, patch'), 'host merges follower saves instead of overwriting');
  assert.ok(src.includes("'x-db-delta': '1'") && src.includes('zlib.gzip('), 'remote reloads send only differences, compressed');
  assert.ok(/function getShareStatusPayload\(\) \{\s*const db = readDbCached\(\)/.test(src), 'status polling does not re-parse the db file');
  assert.ok(/DEFAULT_TG\s*=\s*\{[^}]*token:\s*''/.test(src), 'no Telegram token in public code');
  assert.ok(!src.includes('Pri=0\\tPasswd'), 'USERINFO must use dynamic Pri (14 for Super Admin, 0 for normal)');
  assert.ok(src.includes('q.length > 25000'), 'ADMS per-device queue must not truncate during large multi-device sync');
  assert.ok(src.includes('const changed = !prev || prev.tmp !== tmp;'), 'ADMS fingerprint broadcast must deduplicate to prevent multi-device echo storms');
  assert.ok(src.includes("type: 'leave'") && src.includes("dec.type === 'leave'"), 'VNet must broadcast and honor explicit leave messages on disconnect');
  assert.ok(src.includes('vnetFailCounts') && src.includes('let vnetPolling = false'), 'VNet must evict unreachable peers and guard against overlapping polls');
  assert.ok(src.includes('m.srvTs || Number(dec.ts || 0)') && src.includes('const isSelf = n.clientId === myCid;'), 'VNet must use server timestamps and clientId-only self detection');
  assert.ok(src.includes('function cleanupOldUpdateFiles()'), 'startup must clean up old update installers from temp folder');
  assert.ok(src.includes('function resolveTargetSns(') && src.includes('function queueStudentsToSns('), 'ADMS must support targeted multi-device sns and selected-student template sync');
  assert.ok(src.includes('function scheduleAdmsFlush()') && src.includes('DATA QUERY BIODATA') && src.includes('buildCutoffTimezoneCmd'), 'ADMS must batch writes, support BIODATA, TimeZone, and Cutoff');
  const app = fs.readFileSync(path.join(root, 'renderer', 'app.js'), 'utf8');
  assert.ok(app.includes('function pickDevicesModal(') && app.includes('bulkPush:') && app.includes('bulkExport:'), 'UI must provide device picker modal, bulkPush, and bulkExport');
  assert.ok(app.includes('togglePerfMode:') && app.includes('root.dataset.perf'), 'Settings must include Best Performance toggle');
  assert.ok(!app.includes('الوردية'), 'the word الوردية must not be used');
});

test('Off-day marks nobody absent and nobody present (even alwaysPresent), school day marks alwaysPresent present', () => {
  const db = {
    settings: { weekend: [5, 6], holidays: [], defaultShift: 's1', minGap: 20, absenceEnabled: true },
    shifts: [{ id: 's1', name: 'الصيفي', prep: '06:15', lateFrom: '07:00', lateTo: '08:30', start: '07:00', end: '13:15', grace: 0, earlyLeave: 0 }],
    departments: [{ id: 'd1', name: '101' }],
    students: [
      { id: '1', name: 'طالب دائم', dept: 'd1', shift: '', alwaysPresent: true },
      { id: '2', name: 'طالب عادي', dept: 'd1', shift: '' }
    ],
    punches: []
  };
  // Normal school day (Sunday 2026-12-06 at 10:00 AM, after lateTo)
  const sunNow = new Date(2026, 11, 6, 10, 0, 0).getTime();
  const sunRows = Logic.buildReport(db, '2026-12-06', '2026-12-06', { now: sunNow });
  const sunSm = Logic.summarize(sunRows);
  assert.strictEqual(sunSm.present, 1, 'alwaysPresent must be present on school day');
  assert.strictEqual(sunSm.absent, 1, 'normal student without punch must be absent');

  // Off-day (Saturday 2026-12-05) with no punches: 0 present, 0 late, 0 absent
  const satNow = new Date(2026, 11, 5, 19, 0, 0).getTime();
  const satDashRows = Logic.buildReport(db, '2026-12-05', '2026-12-05', { now: satNow, includeOffDayPunches: true });
  const satDashSm = Logic.summarize(satDashRows);
  assert.strictEqual(satDashRows.length, 0, 'off-day with no punches must show 0 rows');
  assert.strictEqual(satDashSm.present, 0, 'nobody present on off-day without punch');
  assert.strictEqual(satDashSm.absent, 0, 'nobody absent on off-day');
});

test('Manual attendance override (manualAtt) overrides punches and absence cleanly', () => {
  const day = '2026-12-06';
  const at = (h, m) => new Date(2026, 11, 6, h, m, 0).getTime();
  const db = {
    settings: { weekend: [5, 6], holidays: [], defaultShift: 's1', minGap: 20, absenceEnabled: true },
    shifts: [{ id: 's1', name: 'الصيفي', prep: '06:15', lateFrom: '07:00', lateTo: '08:30', start: '07:00', end: '13:15', grace: 0, earlyLeave: 0 }],
    departments: [{ id: 'd1', name: '101' }],
    students: [
      { id: '1', name: 'مبصم وتم تغييبه يدوياً', dept: 'd1', shift: '', phone: '0501234567' },
      { id: '2', name: 'غائب وتم تحضيره يدوياً', dept: 'd1', shift: '' }
    ],
    punches: [['1', at(6, 45), 'dev1']],
    manualAtt: {
      '1|2026-12-06': { status: 'absent', at: at(9, 0) },
      '2|2026-12-06': { status: 'present', at: at(9, 0) }
    }
  };
  const rows = Logic.buildReport(db, day, day, { now: at(10, 0) });
  const byId = Object.fromEntries(rows.map(r => [r.id, r]));
  assert.strictEqual(byId['1'].status, 'absent', 'manual absent must override device punch');
  assert.strictEqual(byId['1'].manual, true);
  assert.strictEqual(byId['2'].status, 'present', 'manual present must override absence');
  assert.strictEqual(byId['2'].manual, true);
});

console.log(`\nAll ${passed} tests passed.`);
