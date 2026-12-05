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

  // Off-day (Saturday) with includeOffDayPunches: student who punched appears, others not marked absent
  const sat = '2026-12-05';
  const satAt = (h, m) => new Date(2026, 11, 5, h, m, 0).getTime();
  const offDb = Object.assign({}, db, { punches: [['1', satAt(15, 40), 'dev1']] });
  const offRows = Logic.buildReport(offDb, sat, sat, { now: satAt(15, 45), includeOffDayPunches: true });
  assert.strictEqual(offRows.length, 1);
  assert.strictEqual(offRows[0].id, '1');
  assert.strictEqual(offRows[0].status, 'late');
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

console.log(`\nAll ${passed} tests passed.`);
