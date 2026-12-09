(() => {
'use strict';
const L = window.Logic;
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const STATUS = { present: 'حاضر', late: 'متأخر', absent: 'غائب', pending: 'لم يبدأ الدوام' };

let db = null, keys = new Set(), saveT = null, syncing = false;
const ui = { tab: 'home', page: 'dashboard', f: {}, limit: 80, sel: new Set(), deptSel: new Set(), filt: [], deptFilt: [], editDash: false, editSide: false, showAlwaysPresent: false, autoLaunch: false, tgSt: null, admsSt: null, netInfo: null, shareSt: null, backups: null, quickSearch: false, qsQuery: '', versionLock: null, hostOffline: false, connectFlow: { open: false, step: 'pick', hostIp: '', hostName: '', err: '' }, admsTransfer: { active: false, mode: '', total: 0, remaining: 0, startedAt: 0 }, locked: false, liveMode: false, upd: { state: 'idle', current: '1.0.0', latest: '', notes: '', downloadUrl: '', readyFile: '', assetSize: 0, pct: 0, err: '', noRelease: false } };

function gradeOfDeptName(nm) {
  const s = String(nm || '').trim();
  if (s.startsWith('10')) return '10';
  if (s.startsWith('20')) return '20';
  if (s.startsWith('30')) return '30';
  return '';
}
function gradeOptions(val) {
  return `<option value="">كل المراحل</option><option value="10" ${val === '10' ? 'selected' : ''}>الأول الثانوي (10)</option><option value="20" ${val === '20' ? 'selected' : ''}>الثاني الثانوي (20)</option><option value="30" ${val === '30' ? 'selected' : ''}>الثالث الثانوي (30)</option>`;
}
function sortOptions(val, withDept = true, withId = true) {
  return `<option value="">أبجدي (الافتراضي)</option>` +
    `<option value="za" ${val === 'za' ? 'selected' : ''}>أبجدي عكسي (ي ← أ)</option>` +
    (withDept ? `<option value="dept" ${val === 'dept' ? 'selected' : ''}>حسب القسم ثم أبجدي</option>` : '') +
    (withId ? `<option value="id" ${val === 'id' ? 'selected' : ''}>حسب الرقم</option>` : '');
}
function applySortList(list, sortKey, getDeptFn) {
  const sk = sortKey || 'az';
  const arr = list.slice();
  if (sk === 'az') arr.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ar', { numeric: true }));
  else if (sk === 'za') arr.sort((a, b) => String(b.name || '').localeCompare(String(a.name || ''), 'ar', { numeric: true }));
  else if (sk === 'dept' || sk === 'dept_az') arr.sort((a, b) => String(getDeptFn ? getDeptFn(a) : (a.dept || '')).localeCompare(String(getDeptFn ? getDeptFn(b) : (b.dept || '')), 'ar', { numeric: true }) || String(a.name || '').localeCompare(String(b.name || ''), 'ar', { numeric: true }));
  else if (sk === 'dept_id') arr.sort((a, b) => String(getDeptFn ? getDeptFn(a) : (a.dept || '')).localeCompare(String(getDeptFn ? getDeptFn(b) : (b.dept || '')), 'ar', { numeric: true }) || String(a.id || '').localeCompare(String(b.id || ''), 'en', { numeric: true }));
  else if (sk === 'id') arr.sort((a, b) => String(a.id || '').localeCompare(String(b.id || ''), 'en', { numeric: true }));
  else if (sk === 'late') arr.sort((a, b) => (Number(b.lateMin || 0) - Number(a.lateMin || 0)) || String(a.name || '').localeCompare(String(b.name || ''), 'ar', { numeric: true }));
  else if (sk === 'status') {
    const ord = { absent: 0, late: 1, present: 2, pending: 3 };
    arr.sort((a, b) => ((ord[a.status] ?? 9) - (ord[b.status] ?? 9)) || String(a.name || '').localeCompare(String(b.name || ''), 'ar', { numeric: true }));
  }
  return arr;
}
function pickExportOptionsModal(title, colsDef, withStatus, onConfirm, extraHtml = '') {
  const cur = ui.exportSort || 'dept_az';
  const opts = [
    ['dept_az', 'حسب القسم ثم أبجدي (أ ← ي)'],
    ['az', 'أبجدي فقط (أ ← ي)'],
    ['za', 'أبجدي عكسي (ي ← أ)'],
    ['dept_id', 'حسب القسم ثم رقم الطالب'],
    ['id', 'حسب رقم الطالب (تصاعدي)'],
    ...(withStatus ? [
      ['status', 'حسب حالة الحضور (غائب ← متأخر ← حاضر)'],
      ['late', 'حسب مدة التأخير (الأكثر تأخيراً أولاً)']
    ] : [])
  ].map(([k, lbl]) => `<option value="${k}" ${cur === k ? 'selected' : ''}>${lbl}</option>`).join('');
  const stateCols = colsDef.map((c, i) => ({ idx: i, label: c.h, on: true }));
  const renderColList = () => stateCols.map((c, pos) =>
    `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border:1px solid var(--line);border-radius:8px;background:var(--card)">
      <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin:0;flex:1">
        <input type="checkbox" data-xcol-chk="${pos}" ${c.on ? 'checked' : ''}>
        <span>${esc(c.label)}</span>
      </label>
      <div style="display:flex;gap:4px">
        <button type="button" class="btn sm ghost" data-xcol-up="${pos}" ${pos === 0 ? 'disabled' : ''} title="تحريك لأعلى">↑</button>
        <button type="button" class="btn sm ghost" data-xcol-dn="${pos}" ${pos === stateCols.length - 1 ? 'disabled' : ''} title="تحريك لأسفل">↓</button>
      </div>
    </div>`
  ).join('');
  modal(title, `${extraHtml}<div class="fld"><label>طريقة ترتيب الصفوف</label><select name="sort">${opts}</select></div>
    <div class="fld"><label>الأعمدة وترتيبها في ملف Excel</label><div id="xColList" style="display:grid;gap:6px;max-height:220px;overflow:auto">${renderColList()}</div></div>`, v => {
    const picked = stateCols.filter(c => c.on).map(c => c.idx);
    if (!picked.length) { toast('اختر عموداً واحداً على الأقل', 'err'); return false; }
    ui.exportSort = v.sort || 'dept_az';
    onConfirm(ui.exportSort, picked, v);
  }, 'تصدير Excel');
  const box = $('#xColList');
  if (box) {
    box.addEventListener('change', e => {
      const i = e.target.getAttribute('data-xcol-chk');
      if (i !== null) stateCols[Number(i)].on = !!e.target.checked;
    });
    box.addEventListener('click', e => {
      const up = e.target.closest('[data-xcol-up]');
      const dn = e.target.closest('[data-xcol-dn]');
      if (up) {
        const i = Number(up.getAttribute('data-xcol-up'));
        if (i > 0) { [stateCols[i - 1], stateCols[i]] = [stateCols[i], stateCols[i - 1]]; box.innerHTML = renderColList(); }
      } else if (dn) {
        const i = Number(dn.getAttribute('data-xcol-dn'));
        if (i < stateCols.length - 1) { [stateCols[i + 1], stateCols[i]] = [stateCols[i], stateCols[i + 1]]; box.innerHTML = renderColList(); }
      }
    });
  }
}
function sliceSheetByCols(sheet, picked) {
  const out = {
    name: sheet.name,
    headers: picked.map(i => sheet.headers[i]),
    widths: sheet.widths ? picked.map(i => sheet.widths[i] || 18) : undefined,
    rows: (sheet.rows || []).map(r => picked.map(i => r[i]))
  };
  if (Array.isArray(sheet.colors)) out.colors = picked.map(i => sheet.colors[i] ?? null);
  return out;
}
function parseActivationCode(raw) {
  const m = String(raw || '').trim().match(/^HA(\d+)$/i);
  if (!m) return 0;
  const days = parseInt(m[1], 10);
  return (days > 0 && days <= 36500) ? days : 0;
}
function getLicenseInfo() {
  const lic = (db && db.settings && db.settings.license) || null;
  if (!lic || !lic.expiresAt) return { active: false, expired: false, daysLeft: 0, expiresAt: 0, lastCode: '' };
  const msLeft = lic.expiresAt - Date.now();
  const daysLeft = Math.max(0, Math.ceil(msLeft / 86400000));
  return { active: msLeft > 0, expired: msLeft <= 0, daysLeft, expiresAt: lic.expiresAt, lastCode: lic.lastCode || '' };
}
function admsTransferBanner() {
  const ast = ui.admsSt;
  const pend = (ast && ast.totalPending) || 0;
  const pullOn = !!(ast && ast.pullActive);
  const tr = ui.admsTransfer;
  if (!tr.active && pend === 0 && !pullOn) return '';
  const total = Math.max(tr.total || 0, pend, 1);
  const done = Math.max(0, total - pend);
  const pct = pend > 0 ? Math.min(99, Math.round((done / total) * 100)) : (pullOn ? 65 : 100);
  const msg = tr.mode === 'pull' || pullOn
    ? (pend > 0 ? `جاري سحب الطلاب والصور والبصمات من الأجهزة عبر ADMS... (المتبقي ${pend} أمر)` : 'بانتظار استلام البيانات من الأجهزة عبر ADMS...')
    : `جاري إرسال ومزامنة البيانات إلى الأجهزة عبر ADMS... (${done} / ${total} — المتبقي ${pend})`;
  return `<div class="card pad" style="margin-bottom:14px;border-color:var(--g);background:var(--ghost);display:grid;gap:8px">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
      <div style="font-weight:700;color:var(--g)">${esc(msg)}</div>
      ${pend > 0 ? `<button class="btn sm danger" data-act="admsCancelAll">إيقاف الأوامر المعلقة</button>` : ''}
    </div>
    <div style="height:8px;background:var(--line);border-radius:99px;overflow:hidden"><div style="height:100%;width:${pct}%;background:var(--g);transition:width .25s"></div></div>
  </div>`;
}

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
function getTg() {
  if (!db.settings.telegram) db.settings.telegram = Object.assign({}, DEFAULT_TG, { whitelist: [] });
  const t = db.settings.telegram;
  if (t.enabled === undefined) t.enabled = false;
  if (t.password === undefined) t.password = DEFAULT_TG.password;
  if (t.token === undefined) t.token = DEFAULT_TG.token;
  if (!Array.isArray(t.whitelist)) t.whitelist = [];
  if (t.autoReportEnabled === undefined) t.autoReportEnabled = false;
  if (!t.autoReportTime) t.autoReportTime = '09:05';
  if (!t.autoReportKind) t.autoReportKind = 'all';
  return t;
}

const DEFAULT_SMS = {
  enabled: false,
  apiBase: 'https://app.mobile.net.sa/api/v1',
  token: '',
  sender: '',
  autoLateEnabled: false,
  autoAbsentEnabled: false,
  autoSendTime: '08:35',
  lateTemplate: 'تأخر الطالب {الاسم} {اليوم} لمدة {التأخير}.',
  absentTemplate: 'تغيب الطالب {الاسم} {اليوم}.',
  lastSentLateDate: '',
  lastSentAbsentDate: ''
};
function smsSegMeta(tmpl) {
  const sample = String(tmpl || '')
    .replace(/\{الاسم\}/g, 'عبدالله محمد الأحمد')
    .replace(/\{اليوم\}/g, 'الأربعاء')
    .replace(/\{التأخير\}/g, '15 دقيقة')
    .replace(/\{التاريخ\}/g, '2026-12-08');
  const rawLen = String(tmpl || '').length;
  const estLen = sample.length;
  const isUnicode = /[^\u0000-\u007F]/.test(sample);
  const single = isUnicode ? 70 : 160;
  const multi = isUnicode ? 67 : 153;
  const segs = estLen === 0 ? 0 : (estLen <= single ? 1 : Math.ceil(estLen / multi));
  const segLbl = segs <= 1 ? 'مقطع واحد' : (segs === 2 ? 'مقطعان' : `${segs} مقاطع`);
  const color = segs <= 1 ? 'var(--green,#16a34a)' : (segs === 2 ? 'var(--amb,#d97706)' : 'var(--red,#dc2626)');
  return { rawLen, estLen, single, segs, html: `<span style="color:${color};font-weight:600">${estLen} حرف (تقديري) • ${segLbl}</span> <span style="opacity:.75">(القالب: ${rawLen} حرف • حد المقطع: ${single})</span>` };
}
function fetchSmsBalanceAuto(force) {
  const sm = getSms();
  if (!sm.enabled || !sm.token || !window.api.smsBalance) return;
  const now = Date.now();
  if (!force && ui._smsBalAt && (now - ui._smsBalAt) < 15000) return;
  ui._smsBalAt = now;
  ui.smsBalLoading = true;
  window.api.smsBalance(sm.apiBase, sm.token).then(r => {
    ui.smsBalLoading = false;
    ui.smsBal = r;
    if (ui.page === 'sms') render();
  }).catch(() => { ui.smsBalLoading = false; });
}
function getSms() {
  if (!db.settings.sms) db.settings.sms = Object.assign({}, DEFAULT_SMS);
  const s = db.settings.sms;
  if (s.enabled === undefined) s.enabled = false;
  if (!s.apiBase) s.apiBase = DEFAULT_SMS.apiBase;
  if (s.token === undefined) s.token = '';
  if (s.sender === undefined) s.sender = '';
  if (s.autoLateEnabled === undefined) s.autoLateEnabled = false;
  if (s.autoAbsentEnabled === undefined) s.autoAbsentEnabled = false;
  if (!s.autoSendTime) s.autoSendTime = DEFAULT_SMS.autoSendTime;
  if (!s.lateTemplate) s.lateTemplate = DEFAULT_SMS.lateTemplate;
  if (!s.absentTemplate) s.absentTemplate = DEFAULT_SMS.absentTemplate;
  return s;
}

const DEFAULT_DASH = [
  { id: 'kpiTotal', title: 'إجمالي الطلاب', x: 76, y: 0, w: 24, h: 88, visible: true },
  { id: 'kpiLate', title: 'متأخرون', x: 76, y: 102, w: 24, h: 88, visible: true },
  { id: 'kpiAbsent', title: 'غائبون', x: 76, y: 204, w: 24, h: 88, visible: true },
  { id: 'kpiPresent', title: 'حضروا اليوم', x: 76, y: 306, w: 24, h: 88, visible: true },
  { id: 'today', title: 'حضور اليوم', x: 47.5, y: 0, w: 27, h: 394, visible: true },
  { id: 'devices', title: 'حالة الأجهزة', x: 19, y: 0, w: 27, h: 394, visible: true },
  { id: 'dept', title: 'نسبة الحضور حسب القسم', x: 0, y: 0, w: 17.5, h: 394, visible: true },
  { id: 'feed', title: 'آخر البصمات', x: 67.5, y: 410, w: 32.5, h: 280, visible: true },
  { id: 'lateList', title: 'المتأخرون اليوم', x: 33.8, y: 410, w: 32.4, h: 280, visible: true },
  { id: 'absentList', title: 'الغائبون اليوم', x: 0, y: 410, w: 32.5, h: 280, visible: true }
];
const DASH_PRESETS = {
  default: {
    label: 'افتراضي',
    items: DEFAULT_DASH
  },
  stats: {
    label: 'تركيز على الإحصائيات',
    items: [
      { id: 'kpiTotal', title: 'إجمالي الطلاب', x: 76, y: 0, w: 24, h: 96, visible: true },
      { id: 'kpiPresent', title: 'حضروا اليوم', x: 50.7, y: 0, w: 24, h: 96, visible: true },
      { id: 'kpiLate', title: 'متأخرون', x: 25.3, y: 0, w: 24, h: 96, visible: true },
      { id: 'kpiAbsent', title: 'غائبون', x: 0, y: 0, w: 24, h: 96, visible: true },
      { id: 'today', title: 'حضور اليوم', x: 51, y: 112, w: 49, h: 330, visible: true },
      { id: 'devices', title: 'حالة الأجهزة', x: 0, y: 112, w: 49, h: 330, visible: true },
      { id: 'dept', title: 'نسبة الحضور حسب القسم', x: 0, y: 458, w: 100, h: 280, visible: true },
      { id: 'feed', title: 'آخر البصمات', x: 67.6, y: 754, w: 32.4, h: 300, visible: true },
      { id: 'lateList', title: 'المتأخرون اليوم', x: 33.8, y: 754, w: 32.4, h: 300, visible: true },
      { id: 'absentList', title: 'الغائبون اليوم', x: 0, y: 754, w: 32.4, h: 300, visible: true }
    ]
  },
  live: {
    label: 'المتابعة السريعة',
    items: [
      { id: 'kpiTotal', title: 'إجمالي الطلاب', x: 76, y: 0, w: 24, h: 96, visible: true },
      { id: 'kpiPresent', title: 'حضروا اليوم', x: 50.7, y: 0, w: 24, h: 96, visible: true },
      { id: 'kpiLate', title: 'متأخرون', x: 25.3, y: 0, w: 24, h: 96, visible: true },
      { id: 'kpiAbsent', title: 'غائبون', x: 0, y: 0, w: 24, h: 96, visible: true },
      { id: 'feed', title: 'آخر البصمات', x: 64, y: 112, w: 36, h: 636, visible: true },
      { id: 'today', title: 'حضور اليوم', x: 32, y: 112, w: 30.5, h: 310, visible: true },
      { id: 'devices', title: 'حالة الأجهزة', x: 0, y: 112, w: 30.5, h: 310, visible: true },
      { id: 'lateList', title: 'المتأخرون اليوم', x: 32, y: 438, w: 30.5, h: 310, visible: true },
      { id: 'absentList', title: 'الغائبون اليوم', x: 0, y: 438, w: 30.5, h: 310, visible: true },
      { id: 'dept', title: 'نسبة الحضور حسب القسم', x: 0, y: 764, w: 100, h: 250, visible: true }
    ]
  },
  compact: {
    label: 'مضغوط (إحصائيات فقط)',
    items: [
      { id: 'kpiTotal', title: 'إجمالي الطلاب', x: 76, y: 0, w: 24, h: 110, visible: true },
      { id: 'kpiPresent', title: 'حضروا اليوم', x: 50.7, y: 0, w: 24, h: 110, visible: true },
      { id: 'kpiLate', title: 'متأخرون', x: 25.3, y: 0, w: 24, h: 110, visible: true },
      { id: 'kpiAbsent', title: 'غائبون', x: 0, y: 0, w: 24, h: 110, visible: true },
      { id: 'today', title: 'حضور اليوم', x: 51, y: 126, w: 49, h: 340, visible: true },
      { id: 'dept', title: 'نسبة الحضور حسب القسم', x: 0, y: 126, w: 49, h: 340, visible: true },
      { id: 'devices', title: 'حالة الأجهزة', x: 0, y: 482, w: 100, h: 240, visible: true },
      { id: 'feed', title: 'آخر البصمات', x: 67.6, y: 738, w: 32.4, h: 300, visible: false },
      { id: 'lateList', title: 'المتأخرون اليوم', x: 33.8, y: 738, w: 32.4, h: 300, visible: false },
      { id: 'absentList', title: 'الغائبون اليوم', x: 0, y: 738, w: 32.4, h: 300, visible: false }
    ]
  },
  sideKpi1: {
    label: 'عمودي 1',
    items: [
      { id: 'kpiTotal', title: 'إجمالي الطلاب', x: 76, y: 0, w: 24, h: 88, visible: true },
      { id: 'kpiPresent', title: 'حضروا اليوم', x: 76, y: 102, w: 24, h: 88, visible: true },
      { id: 'kpiLate', title: 'متأخرون', x: 76, y: 204, w: 24, h: 88, visible: true },
      { id: 'kpiAbsent', title: 'غائبون', x: 76, y: 306, w: 24, h: 88, visible: true },
      { id: 'today', title: 'حضور اليوم', x: 28, y: 0, w: 46.5, h: 394, visible: true },
      { id: 'dept', title: 'نسبة الحضور حسب القسم', x: 0, y: 0, w: 26.5, h: 394, visible: true },
      { id: 'devices', title: 'حالة الأجهزة', x: 67.5, y: 410, w: 32.5, h: 270, visible: true },
      { id: 'feed', title: 'آخر البصمات', x: 33.8, y: 410, w: 32.4, h: 270, visible: true },
      { id: 'absentList', title: 'الغائبون اليوم', x: 0, y: 410, w: 32.5, h: 270, visible: true },
      { id: 'lateList', title: 'المتأخرون اليوم', x: 33.8, y: 696, w: 32.4, h: 270, visible: false }
    ]
  },
  sideKpi2: {
    label: 'عمودي 2',
    items: [
      { id: 'kpiTotal', title: 'إجمالي الطلاب', x: 76, y: 0, w: 24, h: 88, visible: true },
      { id: 'kpiLate', title: 'متأخرون', x: 76, y: 102, w: 24, h: 88, visible: true },
      { id: 'kpiAbsent', title: 'غائبون', x: 76, y: 204, w: 24, h: 88, visible: true },
      { id: 'kpiPresent', title: 'حضروا اليوم', x: 76, y: 306, w: 24, h: 88, visible: true },
      { id: 'today', title: 'حضور اليوم', x: 47.5, y: 0, w: 27, h: 394, visible: true },
      { id: 'devices', title: 'حالة الأجهزة', x: 19, y: 0, w: 27, h: 394, visible: true },
      { id: 'dept', title: 'نسبة الحضور حسب القسم', x: 0, y: 0, w: 17.5, h: 394, visible: true },
      { id: 'feed', title: 'آخر البصمات', x: 67.5, y: 410, w: 32.5, h: 280, visible: true },
      { id: 'lateList', title: 'المتأخرون اليوم', x: 33.8, y: 410, w: 32.4, h: 280, visible: true },
      { id: 'absentList', title: 'الغائبون اليوم', x: 0, y: 410, w: 32.5, h: 280, visible: true }
    ]
  }
};
function getDashLayout() {
  if (!Array.isArray(db.settings.dashLayout) || !db.settings.dashLayout.length || db.settings.dashLayout.some(x => x.x === undefined || x.w === undefined)) {
    db.settings.dashLayout = DEFAULT_DASH.map(x => ({ ...x }));
  }
  const map = new Map(db.settings.dashLayout.map(x => [x.id, x]));
  DEFAULT_DASH.forEach(d => { if (!map.has(d.id)) db.settings.dashLayout.push({ ...d }); });
  return db.settings.dashLayout;
}

// ---------- التنقل ----------
const TABS = {
  home: { name: 'الرئيسية', pages: [['dashboard', '', 'لوحة المعلومات']] },
  devices: { name: 'الأجهزة', pages: [['devices', '', 'الأجهزة'], ['areas', '', 'المناطق'], ['adms', '', 'إعدادات السيرفر'], ['cmdLog', '', 'سجل الأوامر'], ['punches', '', 'سجلات البصمات']] },
  students: { name: 'الطلاب', pages: [['students', '', 'الطلاب'], ['departments', '', 'الأقسام']] },
  att: { name: 'الحضور والانصراف', pages: [['shifts', '', 'وقت التحضير والتأخير'], ['daily', '', 'التقرير اليومي'], ['absent', '', 'تقرير الغياب'], ['late', '', 'تقرير التأخير'], ['monthly', '', 'التقرير الشهري']] },
  system: { name: 'النظام', pages: [['settings', '', 'الإعدادات'], ['appearance', '', 'المظهر'], ['telegram', '', 'بوت التيليجرام'], ['sms', '', 'رسائل SMS'], ['activity', '', 'سجل النشاط'], ['backup', '', 'النسخ الاحتياطي'], ['updates', '', 'التحديث'], ['share', '', 'مشاركة الصلاحية'], ['about', '', 'حول']] }
};
const ALL_PAGES = Object.values(TABS).flatMap(t => t.pages);
const pageMeta = id => ALL_PAGES.find(p => p[0] === id);
const pageTab = p => Object.keys(TABS).find(t => TABS[t].pages.some(x => x[0] === p));
const DEFAULT_HOME_SIDE = ['dashboard', 'devices', 'students', 'daily', 'appearance', 'backup', 'settings'];
function getHomeSide() {
  if (!Array.isArray(db.settings.homeSide) || !db.settings.homeSide.length) db.settings.homeSide = DEFAULT_HOME_SIDE.slice();
  if (!db.settings.homeSide.includes('dashboard')) db.settings.homeSide.unshift('dashboard');
  return db.settings.homeSide;
}
function hexToRgbTuple(hex) {
  const m = String(hex || '').trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function shadeHex(rgb, factor) {
  const c = v => Math.max(0, Math.min(255, Math.round(v * factor)));
  return '#' + [c(rgb[0]), c(rgb[1]), c(rgb[2])].map(x => x.toString(16).padStart(2, '0')).join('');
}
function isPerfMode() {
  return Boolean(db && db.settings && db.settings.perfMode === true);
}
function applyTheme() {
  const th = Object.assign({ mode: 'light', accent: 'purple', customColor: '', gradient: false, fontSize: 'md', radius: 'med', density: 'cozy' }, db && db.settings && db.settings.theme);
  const perf = isPerfMode();
  const lang = (db && db.settings && db.settings.lang) === 'en' ? 'en' : 'ar';
  const root = document.documentElement;
  root.dataset.mode = th.mode;
  root.dataset.accent = th.accent;
  root.dataset.perf = perf ? 'on' : 'off';
  root.dataset.grad = (!perf && th.gradient === true) ? 'on' : 'off';
  root.dataset.font = th.fontSize || 'md';
  root.dataset.radius = th.radius || 'med';
  root.dataset.density = th.density || 'cozy';
  root.lang = lang;
  root.dir = lang === 'en' ? 'ltr' : 'rtl';
  if (th.accent === 'custom' && th.customColor) {
    const rgb = hexToRgbTuple(th.customColor);
    if (rgb) {
      const g2 = shadeHex(rgb, 0.78), g3 = shadeHex(rgb, 1.18);
      root.style.setProperty('--g', th.customColor);
      root.style.setProperty('--g-rgb', `${rgb[0]},${rgb[1]},${rgb[2]}`);
      root.style.setProperty('--g2', g2);
      root.style.setProperty('--g3', g3);
      root.style.setProperty('--top-grad', th.gradient === true ? `linear-gradient(120deg,${g2},${th.customColor} 52%,${g3})` : th.customColor);
    }
  } else {
    ['--g', '--g-rgb', '--g2', '--g3', '--top-grad'].forEach(k => root.style.removeProperty(k));
  }
}

function getAreas() {
  if (!db) return [];
  if (!Array.isArray(db.areas)) {
    const set = new Set(['عام']);
    for (const d of (db.devices || [])) if (d.area && String(d.area).trim()) set.add(String(d.area).trim());
    db.areas = [...set].map(name => ({ id: uid(), name }));
  }
  if (!db.areas.length) db.areas.push({ id: uid(), name: 'عام' });
  return db.areas;
}

function go(page, keepTab) { ui.sel.clear(); ui.page = page; if (!keepTab) ui.tab = pageTab(page); ui.limit = 200; render(); }

// قوالب الدوام المعتمدة في المملكة العربية السعودية (وزارة التعليم)
const SA_SHIFT_PRESETS = {
  summer: { label: 'الدوام الصيفي', name: 'الدوام الصيفي', prep: '06:15', lateFrom: '07:00', lateTo: '08:30', start: '07:00', end: '13:15' },
  winter: { label: 'الدوام الشتوي', name: 'الدوام الشتوي', prep: '06:45', lateFrom: '07:30', lateTo: '09:00', start: '07:30', end: '13:45' },
  ramadan: { label: 'دوام رمضان', name: 'دوام رمضان', prep: '08:30', lateFrom: '09:00', lateTo: '10:30', start: '09:00', end: '13:00' }
};
function getShiftPresets() {
  const custom = (db && db.settings && db.settings.shiftPresets) || {};
  const out = {};
  for (const [k, def] of Object.entries(SA_SHIFT_PRESETS)) {
    out[k] = Object.assign({}, def, custom[k] || {});
  }
  return out;
}

// ---------- البيانات ----------
function seed() {
  const def = SA_SHIFT_PRESETS.summer;
  return {
    v: 1,
    settings: { weekend: [5, 6], holidays: [], defaultShift: 's1', minGap: 20, autoSyncSec: 60, absenceEnabled: true },
    shifts: [{ id: 's1', name: def.name, prep: def.prep, lateFrom: def.lateFrom, lateTo: def.lateTo, start: def.start, end: def.end, grace: 0, earlyLeave: 0 }],
    departments: [{ id: 'd1', name: 'Decider' }],
    devices: [
      ['201', 'CGDQ203260209'], ['202', 'CGDQ203260098'], ['203', 'CGDQ203260083'], ['204', 'CGDQ203360120']
    ].map(([n, sn]) => ({ id: uid() + n, name: n, ip: '192.168.0.' + n, port: 4370, sn, area: 'Clever', status: 'new', lastLogTs: 0, userCount: 0, logCount: 0 })),
    students: [], punches: []
  };
}
function indexKeys() { keys = new Set(db.punches.map(p => p[0] + '|' + p[1])); }
function applyLoadedDb(fresh, switchedHost) {
  db = fresh;
  if (!db.settings || typeof db.settings !== 'object') db.settings = {};
  if (!Array.isArray(db.students)) db.students = [];
  if (!Array.isArray(db.departments)) db.departments = [];
  if (!Array.isArray(db.shifts) || !db.shifts.length) db.shifts = seed().shifts;
  if (!Array.isArray(db.punches)) db.punches = [];
  if (!Array.isArray(db.devices)) db.devices = [];
  if (!Array.isArray(db.logs)) db.logs = [];
  if (!Array.isArray(db.smsLogs)) db.smsLogs = [];
  if (!Array.isArray(db.settings.weekend)) db.settings.weekend = [5, 6];
  if (!Array.isArray(db.settings.holidays)) db.settings.holidays = [];
  if (!db.settings.defaultShift) db.settings.defaultShift = db.shifts[0].id;
  applyLocalUiPrefsToDb();
  indexKeys();
  if (switchedHost) {
    ui.sel.clear();
    ui.deptSel.clear();
    ui.rep = null;
    ui.smsBal = null;
    ui._smsBalAt = 0;
    ui.tgSt = null;
    ui._admsFetchAt = 0;
  }
}
let savePromise = null;
function runSave() {
  saveT = null;
  const p = Promise.resolve(window.api.save(db)).then(ok => {
    if (ok === false && isConnectedClient()) toast('تعذر حفظ التعديل على الجهاز المتصل به — تأكد من الاتصال وحاول مرة ثانية', 'err');
    return ok;
  }).catch(() => false);
  savePromise = p;
  p.finally(() => { if (savePromise === p) savePromise = null; });
  return p;
}
function save() { clearTimeout(saveT); saveT = setTimeout(runSave, 700); }
// حفظ أي تعديل معلّق فوراً (قبل إعادة تحميل البيانات حتى ما يضيع)
async function flushSave() {
  if (saveT) { clearTimeout(saveT); await runSave(); }
  else if (savePromise) { try { await savePromise; } catch {} }
}
// إعادة تحميل البيانات بأمان: ما نستبدل البيانات والنافذة المنبثقة مفتوحة (تعديل طالب مثلاً) أو فيه حفظ معلّق،
// لأن الاستبدال وقتها يخلّي التعديل يروح على نسخة قديمة فيضيع من التطبيق رغم وصوله لجهاز البصمة
let reloadQueued = false, reloadBusy = false;
async function reloadDbSafely() {
  const m = $('#modal');
  if ((m && !m.hidden) || reloadBusy) { reloadQueued = true; return; }
  reloadBusy = true; reloadQueued = false;
  try {
    await flushSave();
    const fresh = await window.api.load();
    const m2 = $('#modal');
    if ((m2 && !m2.hidden) || saveT) { reloadQueued = true; return; }
    if (fresh && !fresh._remoteOffline && !fresh._versionMismatch && !fresh._unauthorized) {
      applyLoadedDb(fresh, false);
      if (ui.page === 'dashboard' && !ui.editDash && patchDashboardLive()) return;
      render();
    }
  } catch {} finally {
    reloadBusy = false;
    const m3 = $('#modal');
    if (reloadQueued && !(m3 && !m3.hidden)) setTimeout(reloadDbSafely, 50);
  }
}
function addLog(type, text) {
  if (!db) return;
  if (!Array.isArray(db.logs)) db.logs = [];
  db.logs.unshift({ ts: Date.now(), type: type || 'sys', text: String(text || '') });
  if (db.logs.length > 250) db.logs.length = 250;
}
function is24h() { return !!(db && db.settings && db.settings.timeFormat === '24'); }
function fmtTime(ms, withSec = false) {
  const d = new Date(ms);
  const h24 = d.getHours(), m = L.pad(d.getMinutes()), sec = L.pad(d.getSeconds());
  if (is24h()) return withSec ? `${L.pad(h24)}:${m}:${sec}` : `${L.pad(h24)}:${m}`;
  const isEn = db && db.settings && db.settings.lang === 'en';
  const ap = h24 >= 12 ? (isEn ? 'PM' : 'م') : (isEn ? 'AM' : 'ص');
  const h12 = L.pad(h24 % 12 || 12);
  return withSec ? `${h12}:${m}:${sec} ${ap}` : `${h12}:${m} ${ap}`;
}
function fmtHmStr(hhmm) {
  const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return hhmm || '-';
  const h24 = Number(m[1]), min = m[2];
  if (is24h()) return `${L.pad(h24)}:${min}`;
  const isEn = db && db.settings && db.settings.lang === 'en';
  const ap = h24 >= 12 ? (isEn ? 'PM' : 'م') : (isEn ? 'AM' : 'ص');
  return `${L.pad(h24 % 12 || 12)}:${min} ${ap}`;
}
function fmt12(ms) { return fmtTime(ms, true); }
function toast(msg, type) { const d = document.createElement('div'); d.className = 'toast ' + (type || ''); d.textContent = msg; $('#toasts').append(d); setTimeout(() => d.remove(), 4200); }
const deptName = id => (db.departments.find(d => d.id === id) || {}).name || '-';
const shiftOf = s => db.shifts.find(x => x.id === s.shift) || db.shifts.find(x => x.id === db.settings.defaultShift) || db.shifts[0];
const todayStr = () => L.dayKey(Date.now());
const normDigits = s => String(s ?? '').replace(/[٠-٩]/g, d => '0123456789'['٠١٢٣٤٥٦٧٨٩'.indexOf(d)]).replace(/[۰-۹]/g, d => '0123456789'['۰۱۲۳۴۵۶۷۸۹'.indexOf(d)]).trim();
const normPhone = raw => {
  let d = normDigits(raw).replace(/\D/g, '');
  if (!d || d.length < 7) return '';
  if (d.startsWith('009665') && d.length === 14) return d.slice(2);
  if (d.startsWith('05') && d.length === 10) return '966' + d.slice(1);
  if (d.startsWith('5') && d.length === 9) return '966' + d;
  return d;
};
const safePhotoUrl = u => (typeof u === 'string' && /^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+$/i.test(u.trim())) ? u.trim() : '';
const avHtml = (st, fallback, sm) => { const ph = !isPerfMode() && st ? safePhotoUrl(st.photo) : ''; return `<div class="av${sm ? ' sm' : ''}">${ph ? `<img src="${esc(ph)}" alt="">` : esc(String(fallback || (st && st.name) || '?').trim().charAt(0))}</div>`; };

async function pushUsersBg(users, silent) {
  if (!users || !users.length || !db.devices.length || !window.api.pushUsers) return;
  if (!silent) toast('جاري مزامنة الطلاب مع أجهزة البصمة...', 'ok');
  const r = await window.api.pushUsers({ devices: db.devices.map(d => ({ ip: d.ip, port: d.port })), users: users.map(u => ({ id: u.id, name: u.name, card: u.card || 0, isAdmin: !!u.isAdmin })) });
  if (r.okCount > 0) {
    addLog('sync', `تم رفع وتحديث ${users.length} طالب على ${r.okCount} جهاز بصمة`);
    save();
    if (!silent) toast(`تم تحديث ${users.length} طالب على ${r.okCount} جهاز` + (r.failCount ? ` (تعذر ${r.failCount})` : ''), r.failCount ? 'err' : 'ok');
  } else if (!silent) {
    toast('تعذر الاتصال بأجهزة البصمة لرفع التعديلات', 'err');
  }
}
async function deleteUsersBg(userIds) {
  if (!userIds || !userIds.length || !db.devices.length || !window.api.deleteUsers) return;
  const r = await window.api.deleteUsers({ devices: db.devices.map(d => ({ ip: d.ip, port: d.port })), userIds });
  if (r.okCount > 0) {
    addLog('sync', `تم حذف ${userIds.length} طالب من ${r.okCount} جهاز بصمة`);
    save();
  }
}

// ---------- أدوات الواجهة ----------
function statusBadge(s) { return `<span class="badge b-${s}">${STATUS[s]}</span>`; }
function table(cols, rows, empty) {
  if (!rows.length) return `<div class="empty">${empty || 'لا توجد بيانات'}</div>`;
  return `<div class="tw"><table><thead><tr>${cols.map(c => `<th class="${c.n ? 'num' : ''}">${c.h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}
function donut(parts, size = 150, displayTotal) {
  const sum = parts.reduce((a, p) => a + p.v, 0), shownTotal = displayTotal !== undefined ? displayTotal : sum, r = 56, C = 2 * Math.PI * r; let off = 0;
  const segs = sum ? parts.map((p, i) => {
    if (p.v <= 0) return '';
    const len = p.v / sum * C;
    const pct = shownTotal ? Math.round((p.v / shownTotal) * 1000) / 10 : 0;
    const goAttr = p.go ? ` data-go="${p.go}" style="cursor:pointer"` : '';
    const s = `<circle class="d-seg" data-idx="${i}" data-lbl="${esc(p.l)}" data-val="${p.v}" data-col="${p.c}" data-tip="${esc(p.l)}: ${p.v} (${pct}%)"${goAttr} r="${r}" cx="70" cy="70" fill="none" stroke="${p.c}" stroke-width="22" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off}" transform="rotate(-90 70 70)"/>`;
    off += len; return s;
  }).join('') : `<circle r="${r}" cx="70" cy="70" fill="none" stroke="#E7DFF0" stroke-width="22"/>`;
  return `<div class="donut" data-total="${shownTotal}"><svg width="${size}" height="${size}" viewBox="0 0 140 140">${segs}<text class="d-num" x="70" y="72" text-anchor="middle" font-size="22" font-weight="700" fill="var(--ink)">${shownTotal}</text><text class="d-sub" x="70" y="89" text-anchor="middle" font-size="11" fill="var(--mut)">الإجمالي</text></svg><div class="leg">${parts.map((p, i) => { const pct = shownTotal ? Math.round((p.v / shownTotal) * 1000) / 10 : 0; const goAttr = p.go ? ` data-go="${p.go}" style="cursor:pointer"` : ''; return `<div class="leg-i" data-idx="${i}" data-lbl="${esc(p.l)}" data-val="${p.v}" data-col="${p.c}" data-tip="${esc(p.l)}: ${p.v} (${pct}%)"${goAttr}><i style="background:${p.c}"></i>${p.l}: <b>${p.v}</b></div>`; }).join('')}</div></div>`;
}
function head(title, sub, actions) { return `<div class="page-h"><div><h2>${title}</h2>${sub ? `<p>${sub}</p>` : ''}</div><div class="bar" style="margin:0">${actions || ''}</div></div>`; }
function deptOptions(sel, all) {
  const sorted = (db && Array.isArray(db.departments))
    ? db.departments.slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ar', { numeric: true }))
    : [];
  return (all ? `<option value="">كل الأقسام</option>` : '') + sorted.map(d => `<option value="${d.id}" ${d.id === sel ? 'selected' : ''}>${esc(d.name)}</option>`).join('');
}
function pickDevicesModal(title, desc, saveLabel, onConfirm) {
  const admsBySn = new Map((((ui.admsSt && ui.admsSt.devices) || [])).map(x => [x.sn, x]));
  const list = [];
  const seen = new Set();
  for (const d of (db.devices || [])) {
    if (!d.sn || seen.has(d.sn)) continue;
    seen.add(d.sn);
    const ad = admsBySn.get(d.sn);
    const online = ad ? (ad.state === 'online' || ad.state === 'transferring') : d.status === 'online';
    list.push({ sn: d.sn, name: d.name || d.sn, ip: d.ip || '', online });
  }
  for (const ad of (((ui.admsSt && ui.admsSt.devices) || []))) {
    if (!ad.sn || seen.has(ad.sn)) continue;
    seen.add(ad.sn);
    list.push({ sn: ad.sn, name: ad.sn, ip: '', online: ad.state === 'online' || ad.state === 'transferring' });
  }
  if (!list.length) return toast('لا توجد أجهزة بصمة مضافة أو متصلة حالياً', 'err');

  const itemsHtml = list.map(d => `
    <label style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 12px;border:1px solid var(--line);border-radius:10px;cursor:pointer;background:var(--card)">
      <div style="display:flex;align-items:center;gap:10px">
        <input type="checkbox" class="dp-chk" value="${esc(d.sn)}" checked style="width:17px;height:17px;accent-color:var(--g)">
        <div>
          <div style="font-weight:700">${esc(d.name)}</div>
          <div class="note" style="margin:0" dir="ltr">${esc(d.sn)}${d.ip ? ' — ' + esc(d.ip) : ''}</div>
        </div>
      </div>
      <span class="badge ${d.online ? 'b-online' : 'b-offline'}">${d.online ? 'متصل' : 'منفصل'}</span>
    </label>
  `).join('');

  const body = `
    <p class="note" style="margin:0 0 12px">${esc(desc)}</p>
    <div class="fld">
      <label>الأجهزة المستهدفة</label>
      <button type="button" id="dpToggleBtn" class="btn ghost" style="width:100%;justify-content:space-between;padding:10px 14px;border:1.5px solid var(--g);background:var(--ghost)">
        <span id="dpSummary" style="font-weight:700;color:var(--g)">الكل (جميع الأجهزة — ${list.length})</span>
        <span id="dpArrow">▾</span>
      </button>
    </div>
    <div id="dpListWrap" hidden style="display:none;margin-top:10px;border:1px solid var(--line);border-radius:12px;padding:10px;background:var(--bg)">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;padding:0 4px">
        <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-weight:700;font-size:13px">
          <input type="checkbox" id="dpAllChk" checked style="width:16px;height:16px;accent-color:var(--g)">
          <span>تحديد الكل</span>
        </label>
        <span class="note" style="margin:0">${list.length} جهاز</span>
      </div>
      <div style="display:grid;gap:6px;max-height:240px;overflow:auto">${itemsHtml}</div>
    </div>
  `;

  modal(title, body, () => {
    const picked = [...document.querySelectorAll('#modal .dp-chk:checked')].map(el => el.value);
    if (!picked.length) { toast('اختر جهازاً واحداً على الأقل', 'err'); return false; }
    onConfirm(picked);
  }, saveLabel || 'بدء المزامنة');

  const togBtn = $('#dpToggleBtn'), wrap = $('#dpListWrap'), arrow = $('#dpArrow'), sumEl = $('#dpSummary'), allChk = $('#dpAllChk');
  const syncSummary = () => {
    const chks = [...document.querySelectorAll('#modal .dp-chk')];
    const cnt = chks.filter(x => x.checked).length;
    if (allChk) allChk.checked = cnt === chks.length;
    if (sumEl) {
      sumEl.textContent = cnt === chks.length
        ? `الكل (جميع الأجهزة — ${chks.length})`
        : (cnt === 0 ? 'لم يتم اختيار أي جهاز' : `تم اختيار ${cnt} من ${chks.length} أجهزة`);
    }
  };
  if (togBtn && wrap) {
    togBtn.onclick = () => {
      const open = wrap.style.display === 'none';
      wrap.hidden = !open;
      wrap.style.display = open ? 'block' : 'none';
      if (arrow) arrow.textContent = open ? '▴' : '▾';
    };
  }
  if (allChk) {
    allChk.onchange = () => {
      document.querySelectorAll('#modal .dp-chk').forEach(x => { x.checked = allChk.checked; });
      syncSummary();
    };
  }
  document.querySelectorAll('#modal .dp-chk').forEach(x => { x.onchange = syncSummary; });
}

function modal(title, body, onSave, saveLabel) {
  const w = $('#modal'); w.hidden = false;
  w.innerHTML = `<div class="modal"><header>${title}</header><div class="body">${body}</div><footer>${onSave ? `<button class="btn" id="mSave">${saveLabel || 'حفظ'}</button>` : ''}<button class="btn ghost" id="mCancel">إغلاق</button></footer></div>`;
  if (db && db.settings && db.settings.lang === 'en' && window.I18N) window.I18N.translateDOM(w);
  $('#mCancel').onclick = closeModal;
  if (onSave) $('#mSave').onclick = async () => {
    const btn = $('#mSave');
    const v = {};
    w.querySelectorAll('[name]').forEach(e => v[e.name] = e.type === 'checkbox' ? e.checked : e.value);
    if (btn) btn.disabled = true;
    try {
      if ((await onSave(v)) !== false) closeModal();
      else if (btn) btn.disabled = false;
    } catch {
      if (btn) btn.disabled = false;
    }
  };
  const first = w.querySelector('input,select'); if (first) first.focus();
}
function closeModal() { const w = $('#modal'); w.hidden = true; w.innerHTML = ''; if (reloadQueued) setTimeout(reloadDbSafely, 0); }
const fld = (label, name, val, attrs) => `<div class="fld"><label>${label}</label><input name="${name}" value="${esc(val ?? '')}" ${attrs || ''}></div>`;
function xlsx(name, sheets) {
  window.api.saveXlsx(name, sheets).then(p => p && toast('تم حفظ ملف Excel: ' + p, 'ok')).catch(e => toast('تعذر حفظ الملف: ' + e.message, 'err'));
}

// ---------- الصفحات ----------
const PAGES = {};

PAGES.dashboard = () => {
  const ab = db.settings.absenceEnabled !== false;
  const t = todayStr();
  const rows = L.buildReport(db, t, t, { includeOffDayPunches: true }); const sm = L.summarize(rows);
  const admsBySn = new Map((((ui.admsSt && ui.admsSt.devices) || [])).map(x => [x.sn, x]));
  const on = db.devices.filter(d => {
    const ad = d.sn ? admsBySn.get(d.sn) : null;
    if (ad) return ad.state === 'online' || ad.state === 'transferring';
    return d.status === 'online';
  }).length, off = db.devices.length - on;
  const deptTotals = new Map();
  for (const s of db.students) deptTotals.set(s.dept, (deptTotals.get(s.dept) || 0) + 1);
  const dept = db.departments.map(d => { const r = rows.filter(x => x.dept === d.name); const cnt = r.filter(x => x.status === 'present' || x.status === 'late').length; const tot = deptTotals.get(d.id) || 0; const p = tot ? Math.round((cnt / tot) * 1000) / 10 : 0; return { id: d.id, n: d.name, p, cnt, tot }; });
  const mx = Math.max(1, ...dept.map(d => d.p));
  const studentById = new Map(db.students.map(s => [String(s.id), s]));
  const devById = new Map(db.devices.map(d => [d.id, d]));
  const feed = db.punches.slice().sort((a, b) => b[1] - a[1]).slice(0, 12).map(p => { const s = studentById.get(String(p[0])); const dv = devById.get(p[2]); return `<div class="fi">${avHtml(s, s ? s.name : p[0])}<div>${esc(s ? s.name : p[0])}<small>${p[0]} — جهاز ${esc(dv ? dv.name : '-')}</small></div><div class="t">${L.hm(p[1])}<small>${L.dayKey(p[1])}</small></div></div>`; }).join('');
  const lst = (st, title) => { const matched = rows.filter(x => x.status === st); const r = matched.slice(0, 8); return `<div class="card pad"><h3>${title} <span class="tag">${matched.length}</span></h3><div class="lst-body">${r.length ? r.map(x => { const stObj = studentById.get(String(x.id)); return `<div class="fi">${avHtml(stObj, x.name)}<div>${esc(x.name)}<small>${x.id}</small></div><div class="t">${st === 'late' ? L.fmtMin(x.lateMin) : ''}</div></div>`; }).join('') : '<div class="empty">لا يوجد</div>'}</div><div class="note"><button class="link" data-go="${st === 'late' ? 'late' : 'absent'}">عرض التقرير الكامل</button></div></div>`; };

  const absentCount = ab ? sm.absent : 0;
  const kpiGo = pg => ui.editDash ? '' : ` data-go="${pg}"`;
  const kpiCls = ui.editDash ? '' : ' clickable';
  const widgets = {
    kpiTotal: () => `<div class="card stat${kpiCls}"${kpiGo('students')}><div><b>${db.students.length}</b><span>إجمالي الطلاب</span></div></div>`,
    kpiPresent: () => `<div class="card stat green${kpiCls}"${kpiGo('daily')}><div><b>${sm.present + sm.late}</b><span>حضروا اليوم</span></div></div>`,
    kpiLate: () => `<div class="card stat amb${kpiCls}"${kpiGo('late')}><div><b>${sm.late}</b><span>متأخرون</span></div></div>`,
    kpiAbsent: () => ab ? `<div class="card stat red${kpiCls}"${kpiGo('absent')}><div><b>${absentCount}</b><span>غائبون</span></div></div>` : '',
    feed: () => `<div class="card pad"><h3>آخر البصمات</h3><div class="feed">${feed || '<div class="empty">لا توجد بصمات بعد. اضغط «مزامنة الأجهزة».</div>'}</div></div>`,
    devices: () => `<div class="card pad"><h3>حالة الأجهزة</h3>${donut([{ l: 'متصل', v: on, c: '#16A34A', go: ui.editDash ? '' : 'devices' }, { l: 'غير متصل', v: off, c: '#E5484D', go: ui.editDash ? '' : 'devices' }])}</div>`,
    today: () => {
      const parts = [
        { l: 'في الوقت', v: sm.present, c: '#16A34A', go: ui.editDash ? '' : 'daily' },
        { l: 'متأخر', v: sm.late, c: '#F2A516', go: ui.editDash ? '' : 'late' },
        ...(ab ? [{ l: 'غائب', v: absentCount, c: '#E5484D', go: ui.editDash ? '' : 'absent' }] : [])
      ];
      return `<div class="card pad"><h3>حضور اليوم</h3>${donut(parts, 150, db.students.length)}</div>`;
    },
    dept: () => `<div class="card pad"><h3>نسبة الحضور حسب القسم</h3><div class="bars-wrap"><div class="bars">${dept.map(d => `<div class="bar-i" data-dept-id="${esc(d.id)}" data-col="#16A34A" data-tip="${esc(d.n)} — نسبة الحضور: ${d.p}% (${d.cnt} من ${d.tot})" style="height:${Math.max(4, d.p / mx * 100)}%"><span>${d.p}%</span></div>`).join('')}</div><div class="bl">${dept.map(d => `<span>${esc(d.n)}</span>`).join('')}</div></div></div>`,
    lateList: () => lst('late', 'المتأخرون اليوم'),
    absentList: () => ab ? lst('absent', 'الغائبون اليوم') : ''
  };

  const layout = getDashLayout();
  const isAvail = w => (w.id !== 'absentList' && w.id !== 'kpiAbsent') || ab;
  const visItems = layout.filter(w => w.visible && isAvail(w));
  const hiddenItems = layout.filter(w => !w.visible && isAvail(w));
  const canvasH = Math.max(620, ...visItems.map(w => (w.y || 0) + (w.h || 200) + 60));

  const headerActs = ui.editDash
    ? `<button class="btn" data-act="toggleEditDash">حفظ وإغلاق</button><button class="btn ghost" data-act="resetDash">استعادة الافتراضي</button>`
    : `<button class="btn ghost sm" data-act="toggleEditDash">تعديل الواجهة</button>`;

  const restoreBar = ui.editDash && hiddenItems.length
    ? `<div class="dash-restore"><span>عناصر مخفية (اضغط لإرجاعها):</span>${hiddenItems.map(w => `<button class="btn sm ghost" data-act="showWidget" data-wid="${w.id}">+ ${esc(w.title)}</button>`).join('')}</div>`
    : '';

  const presetsBar = ui.editDash
    ? `<div class="dash-restore" style="margin-bottom:12px"><span>تراتيب جاهزة:</span>${Object.entries(DASH_PRESETS).map(([k, p]) => `<button class="btn sm ghost" data-act="applyDashPreset" data-preset="${k}">${esc(p.label)}</button>`).join('')}</div>`
    : '';

  const editHint = ui.editDash ? `<p class="note" style="margin:0 0 10px">حرّك أي بطاقة بحرية لأي مكان على اللوحة من شريطها العلوي، واسحب أي حد أو زاوية لتغيير عرضها وطولها بشكل مستقل.</p>` : '';

  const cardsHtml = visItems.map(w => {
    const inner = widgets[w.id] ? widgets[w.id]() : '';
    if (!inner) return '';
    const bar = ui.editDash ? `<div class="dw-bar" data-move="${w.id}">
      <span class="dw-drag">⋮⋮ ${esc(w.title)}</span>
      <button class="dw-del" data-act="hideWidget" data-wid="${w.id}" title="إخفاء من الواجهة">✕</button>
    </div>` : '';
    const handles = ui.editDash ? `<div class="rz rz-l" data-rz="l"></div><div class="rz rz-r" data-rz="r"></div><div class="rz rz-t" data-rz="t"></div><div class="rz rz-b" data-rz="b"></div><div class="rz rz-tl" data-rz="tl"></div><div class="rz rz-tr" data-rz="tr"></div><div class="rz rz-bl" data-rz="bl"></div><div class="rz rz-br" data-rz="br"></div>` : '';
    const wrapped = ui.editDash ? inner.replace('<div class="card', `<div class="card`).replace('>', `>${bar}`) : inner;
    return `<div class="dw ${ui.editDash ? 'editing' : ''}" data-wid="${w.id}" style="left:${w.x}%;top:${w.y}px;width:${w.w}%;height:${w.h}px">${wrapped}${handles}</div>`;
  }).join('');

  return head('لوحة المعلومات', 'اليوم — ' + DAYS[new Date().getDay()] + ' ' + t, headerActs) +
    editHint + presetsBar + restoreBar + `<div class="dash-canvas ${ui.editDash ? 'editing' : ''}" style="min-height:${canvasH}px">${cardsHtml}</div>`;
};

// تحديث حي وسلس لعناصر لوحة المعلومات (خصوصاً أعمدة نسبة الحضور حسب القسم) بدون إعادة تحميل الصفحة كاملة
function patchDashboardLive() {
  const canvas = $('.dash-canvas');
  if (!canvas || ui.editDash) return false;
  const ab = db.settings.absenceEnabled !== false;
  const t = todayStr();
  const rows = L.buildReport(db, t, t, { includeOffDayPunches: true });
  const sm = L.summarize(rows);
  const absentCount = ab ? sm.absent : 0;
  const setKpi = (wid, val) => { const el = canvas.querySelector(`.dw[data-wid="${wid}"] .card.stat b`); if (el && el.textContent !== String(val)) el.textContent = String(val); };
  setKpi('kpiTotal', db.students.length);
  setKpi('kpiPresent', sm.present + sm.late);
  setKpi('kpiLate', sm.late);
  setKpi('kpiAbsent', absentCount);

  // تحديث أعمدة نسبة الحضور حسب القسم بانميشن سلس بدون إعادة بناء DOM
  const deptTotals = new Map();
  for (const s of db.students) deptTotals.set(s.dept, (deptTotals.get(s.dept) || 0) + 1);
  const dept = db.departments.map(d => {
    const r = rows.filter(x => x.dept === d.name);
    const cnt = r.filter(x => x.status === 'present' || x.status === 'late').length;
    const tot = deptTotals.get(d.id) || 0;
    const p = tot ? Math.round((cnt / tot) * 1000) / 10 : 0;
    return { id: d.id, n: d.name, p, cnt, tot };
  });
  const mx = Math.max(1, ...dept.map(d => d.p));
  const barsBox = canvas.querySelector('.dw[data-wid="dept"] .bars');
  if (barsBox) {
    const existing = barsBox.querySelectorAll('.bar-i[data-dept-id]');
    if (existing.length !== dept.length) return false;
    for (const d of dept) {
      const bar = barsBox.querySelector(`.bar-i[data-dept-id="${CSS.escape(String(d.id))}"]`);
      if (!bar) return false;
      const newH = `${Math.max(4, d.p / mx * 100)}%`;
      if (bar.style.height !== newH) bar.style.height = newH;
      const sp = bar.querySelector('span');
      if (sp && sp.textContent !== `${d.p}%`) sp.textContent = `${d.p}%`;
      bar.dataset.tip = `${d.n} — نسبة الحضور: ${d.p}% (${d.cnt} من ${d.tot})`;
    }
  }

  // تحديث دائرة حضور اليوم + آخر البصمات + القوائم الجانبية في مكانها
  const todayCard = canvas.querySelector('.dw[data-wid="today"] .card');
  if (todayCard) {
    const parts = [
      { l: 'في الوقت', v: sm.present, c: '#16A34A', go: 'daily' },
      { l: 'متأخر', v: sm.late, c: '#F2A516', go: 'late' },
      ...(ab ? [{ l: 'غائب', v: absentCount, c: '#E5484D', go: 'absent' }] : [])
    ];
    todayCard.innerHTML = `<h3>حضور اليوم</h3>${donut(parts, 150, db.students.length)}`;
  }
  const studentById = new Map(db.students.map(s => [String(s.id), s]));
  const devById = new Map(db.devices.map(d => [d.id, d]));
  const feedEl = canvas.querySelector('.dw[data-wid="feed"] .feed');
  if (feedEl) {
    const feed = db.punches.slice().sort((a, b) => b[1] - a[1]).slice(0, 12).map(p => {
      const s = studentById.get(String(p[0]));
      const dv = devById.get(p[2]);
      return `<div class="fi">${avHtml(s, s ? s.name : p[0])}<div>${esc(s ? s.name : p[0])}<small>${p[0]} — جهاز ${esc(dv ? dv.name : '-')}</small></div><div class="t">${L.hm(p[1])}<small>${L.dayKey(p[1])}</small></div></div>`;
    }).join('');
    feedEl.innerHTML = feed || '<div class="empty">لا توجد بصمات بعد. اضغط «مزامنة الأجهزة».</div>';
  }
  const patchList = (wid, st) => {
    const card = canvas.querySelector(`.dw[data-wid="${wid}"] .card`);
    if (!card) return;
    const matched = rows.filter(x => x.status === st);
    const tag = card.querySelector('h3 .tag'); if (tag) tag.textContent = String(matched.length);
    const body = card.querySelector('.lst-body');
    if (body) {
      const r = matched.slice(0, 8);
      body.innerHTML = r.length ? r.map(x => { const stObj = studentById.get(String(x.id)); return `<div class="fi">${avHtml(stObj, x.name)}<div>${esc(x.name)}<small>${x.id}</small></div><div class="t">${st === 'late' ? L.fmtMin(x.lateMin) : ''}</div></div>`; }).join('') : '<div class="empty">لا يوجد</div>';
    }
  };
  patchList('lateList', 'late');
  if (ab) patchList('absentList', 'absent');
  if (db.settings.lang === 'en' && window.I18N) window.I18N.translateDOM(canvas);
  return true;
}

function devStatusHtml(state) {
  if (state === 'transferring') return `<span class="dev-st st-transfer"><img src="icons/transfer.gif" class="st-gif" alt=""><span>جاري النقل</span></span>`;
  if (state === 'online') return `<span class="dev-st st-online"><img src="icons/online.gif" class="st-gif" alt=""><span>متصل</span></span>`;
  return `<span class="dev-st st-offline"><img src="icons/offline.gif" class="st-gif" alt=""><span>منفصل</span></span>`;
}

PAGES.devices = () => {
  const ast = ui.admsSt;
  const admsBySn = new Map(((ast && ast.devices) || []).map(x => [x.sn, x]));
  const areas = getAreas();
  const af = ui.f.darea || '';
  const list = af ? db.devices.filter(d => (d.area || '') === af) : db.devices;
  const totalSavedFps = Object.keys(db.fpTemplates || {}).length + Object.keys(db.bioTemplates || {}).length;
  return head('الأجهزة', 'جميع عمليات المزامنة والتواصل مع أجهزة البصمة تتم عبر سيرفر ADMS المدمج', `<button class="btn" data-act="addDevice">+ إضافة جهاز</button><button class="btn" data-act="admsPushToDevices">مزامنة للأجهزة</button><button class="btn ghost" data-act="admsPullFromDevices">مزامنة من الأجهزة</button>`) +
  admsTransferBanner() +
  `<div class="bar"><select data-f="darea"><option value="">كل المناطق</option>${areas.map(a => `<option value="${esc(a.name)}" ${af === a.name ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></div>` +
  `<div class="card">${table([{ h: 'اسم الجهاز' }, { h: 'الرقم التسلسلي' }, { h: 'المنطقة' }, { h: 'عنوان IP' }, { h: 'الحالة' }, { h: 'آخر اتصال' }, { h: 'الطلاب', n: 1 }, { h: 'البصمات المسجلة', n: 1 }, { h: '' }],
    list.map(d => {
      const ad = d.sn ? admsBySn.get(d.sn) : null;
      const st = ad ? ad.state : 'offline';
      const lastTs = (ad && ad.lastSeen) || 0;
      const fpDisp = (d.fpCount !== undefined && d.fpCount !== null) ? d.fpCount : totalSavedFps;
      return `<tr><td><b>${esc(d.name)}</b></td><td dir="ltr" style="text-align:right">${esc(d.sn || '-')}</td><td>${esc(d.area || '-')}</td><td dir="ltr" style="text-align:right">${esc(d.ip || '-')}</td><td>${devStatusHtml(st)}</td><td>${lastTs ? L.dayKey(lastTs) + ' ' + fmtTime(lastTs) : '-'}</td><td class="num">${d.userCount || db.students.length}</td><td class="num">${fpDisp}</td><td><button class="btn sm ghost" data-act="probeDevice" data-id="${d.id}">فحص</button> <button class="btn sm ghost" data-act="restartDevice" data-id="${d.id}">إعادة تشغيل</button> <button class="btn sm ghost" data-act="editDevice" data-id="${d.id}">تعديل</button> <button class="btn sm danger" data-act="delDevice" data-id="${d.id}">حذف</button></td></tr>`;
    }), 'لا توجد أجهزة — اربط جهاز البصمة بالسيرفر وسيظهر هنا تلقائياً')}</div>
  <p class="note">المزامنة التلقائية للطلاب والأسماء والصور تعمل باتجاه واحد (من التطبيق ← الأجهزة)، بينما بصمات الأصابع وسجلات الحضور تتزامن تلقائياً بالكامل.</p>`;
};

PAGES.areas = () => {
  const areas = getAreas();
  return `<div class="page-center">` +
    head('المناطق', 'أنشئ وعدّل مناطق أجهزة البصمة (مثل البوابات أو المباني)', `<button class="btn" data-act="addArea">+ إضافة منطقة</button>`) +
    `<div class="card">${table([{ h: 'اسم المنطقة' }, { h: 'عدد الأجهزة', n: 1 }, { h: '' }],
      areas.map(a => `<tr><td><b>${esc(a.name)}</b></td><td class="num">${db.devices.filter(d => (d.area || '') === a.name).length}</td><td><button class="btn sm ghost" data-act="editArea" data-id="${a.id}">تعديل</button> ${areas.length > 1 ? `<button class="btn sm danger" data-act="delArea" data-id="${a.id}">حذف</button>` : ''}</td></tr>`),
      'لا توجد مناطق')}</div></div>`;
};

PAGES.adms = () => {
  const admsCfg = Object.assign({ enabled: true, port: 80, autoPush: true }, db.settings.adms);
  const ast = ui.admsSt;
  const ips = (ast && ast.ips && ast.ips.length) ? ast.ips : ['127.0.0.1'];
  const ipStr = ips[0];
  const admsBadge = admsCfg.enabled === false ? `<span class="badge b-pending">متوقف</span>`
    : ast && ast.error ? `<span class="badge b-offline">${esc(ast.error)}</span>`
    : ast && ast.running ? `<span class="badge b-online">يعمل — ${ipStr}:${ast.port}</span>`
    : `<span class="badge b-pending">جاري التشغيل...</span>`;
  const ni = ui.netInfo;
  return `<div class="page-center">` +
  head('إعدادات السيرفر', 'إعدادات سيرفر ADMS المدمج وتثبيت عنوان IP الكمبيوتر') +
  `<div class="grid" style="gap:16px">
    <div class="card pad" style="display:grid;gap:14px">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap">
        <div>
          <div style="font-weight:700;font-size:15.5px;display:flex;align-items:center;gap:10px;flex-wrap:wrap">حالة سيرفر ADMS المدمج ${admsBadge}</div>
          <div class="note" style="margin:4px 0 0">يربط أجهزة البصمة بالتطبيق مباشرة عبر الشبكة لتسجيل الحضور ومزامنة البيانات.</div>
        </div>
        <label class="switch"><input type="checkbox" data-act-chg="toggleAdms" ${admsCfg.enabled !== false ? 'checked' : ''}><span></span></label>
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;padding:12px 14px;border-radius:12px;background:var(--ghost)">
        <div>
          <div style="font-weight:700">المزامنة التلقائية من التطبيق إلى الأجهزة</div>
          <div class="note" style="margin:2px 0 0">${admsCfg.autoPush !== false ? 'مفعّلة: أي إضافة أو تعديل على الطلاب والصور ينرسل تلقائياً للأجهزة.' : 'متوقفة: لن تُرسل تعديلات الطلاب تلقائياً إلا عند الضغط على «مزامنة للأجهزة».'}</div>
        </div>
        <label class="switch"><input type="checkbox" data-act-chg="toggleAdmsAutoPush" ${admsCfg.autoPush !== false ? 'checked' : ''}><span></span></label>
      </div>
      <div class="grid g2" style="gap:14px;align-items:end">
        <div class="fld">
          <label>عنوان السيرفر (IP الكمبيوتر)</label>
          <input value="${esc(ips.join('  |  '))}" readonly dir="ltr" style="background:var(--ghost);font-weight:600">
        </div>
        <div class="fld">
          <label>منفذ السيرفر (الافتراضي 80)</label>
          <div style="display:flex;gap:8px">
            <input type="number" data-adms="port" value="${admsCfg.port}" min="1" max="65535" dir="ltr" style="flex:1">
            <button class="btn ghost" data-act="saveAdms">حفظ المنفذ</button>
          </div>
        </div>
      </div>
      <div style="display:flex;align-items:end;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:12px 14px;border-radius:12px;background:var(--ghost)">
        <div class="fld" style="flex:1;min-width:220px;margin:0">
          <label>المنطقة الزمنية لأجهزة البصمة (TimeZone)</label>
          <select data-act-chg="setAdmsTimezone">
            ${[
              [3, 'UTC+3 — الرياض / السعودية (الافتراضي)'],
              [4, 'UTC+4 — الإمارات / عُمان'],
              [2, 'UTC+2 — مصر / الأردن / فلسطين'],
              [1, 'UTC+1 — المغرب / الجزائر / تونس'],
              [0, 'UTC+0 — غرينتش (GMT)'],
              [5, 'UTC+5 — باكستان'],
              [-5, 'UTC-5 — شرق أمريكا'],
              [-8, 'UTC-8 — غرب أمريكا']
            ].map(([v, lbl]) => `<option value="${v}" ${(admsCfg.timezone !== undefined ? Number(admsCfg.timezone) : 3) === v ? 'selected' : ''}>${lbl}</option>`).join('')}
          </select>
        </div>
        <button class="btn sm" data-act="admsSyncTime">مزامنة الوقت والمنطقة الزمنية للأجهزة</button>
      </div>
      <div class="card pad" style="background:var(--ghost);font-size:13px;line-height:1.9">
        <b>طريقة ربط جهاز البصمة بالسيرفر:</b><br>
        1. افتح قائمة جهاز البصمة ← <b>الاتصالات (Comm)</b> ← <b>إعدادات السيرفر السحابي (ADMS / Cloud Server)</b>.<br>
        2. أدخل عنوان السيرفر <b dir="ltr">${esc(ipStr)}</b> والمنفذ <b dir="ltr">${admsCfg.port}</b> (مع إيقاف HTTPS).<br>
        3. بمجرد اتصال الجهاز سيظهر تلقائياً في صفحة «الأجهزة».
      </div>
    </div>

    <div class="card pad" style="display:grid;gap:12px">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
        <div>
          <h3 style="margin:0">تثبيت عنوان IP الكمبيوتر (Static IP)</h3>
          <div class="note" style="margin:4px 0 0">يثبّت عنوان IP الحالي لجهاز الكمبيوتر في ويندوز حتى لا يتغير من الراوتر وتضطر لتغييره في أجهزة البصمة.</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn sm ghost" data-act="refreshNetInfo">تحديث</button>
          ${ni && ni.ok ? `<button class="btn sm" data-act="setStaticIp">تثبيت IP الحالي (${esc(ni.ip)})</button>` : ''}
          ${ni && ni.ok && ni.dhcp === 'Disabled' ? `<button class="btn sm ghost" data-act="setDhcpIp">إرجاع DHCP تلقائي</button>` : ''}
        </div>
      </div>
      ${ni && ni.ok ? `<div style="display:flex;gap:10px;flex-wrap:wrap;font-size:13px">
        <span class="badge b-pending">المحول: ${esc(ni.adapter)}</span>
        <span class="badge b-online" dir="ltr">IP: ${esc(ni.ip)}</span>
        <span class="badge b-pending" dir="ltr">Mask: ${esc(ni.mask)}</span>
        <span class="badge b-pending" dir="ltr">Gateway: ${esc(ni.gateway || '-')}</span>
        ${ni.dhcp ? `<span class="badge ${ni.dhcp === 'Disabled' ? 'b-online' : 'b-pending'}">الحالة: ${ni.dhcp === 'Disabled' ? 'مثبّت (Static)' : 'تلقائي (DHCP)'}</span>` : ''}
      </div>` : `<div class="note" style="margin:0">${ni && ni.error ? esc(ni.error) : 'جاري قراءة بيانات الشبكة...'}</div>`}
    </div>
  </div></div>`;
};

PAGES.cmdLog = () => {
  const ast = ui.admsSt;
  const devBySn = new Map(db.devices.filter(d => d.sn).map(d => [d.sn, d]));
  const cmdLog = (ast && Array.isArray(ast.cmdLog)) ? ast.cmdLog : [];
  const pendCount = (ast && ast.totalPending) || 0;
  const stMap = { pending: ['b-pending', 'بالانتظار'], sent: ['b-online', 'تم الإرسال'], done: ['b-online', 'تم التنفيذ'], cancelled: ['b-offline', 'ملغي'] };
  return head('سجل الأوامر', `آخر ${cmdLog.length} أمر بين السيرفر وأجهزة البصمة` + (pendCount ? ` (بالانتظار: ${pendCount})` : ''), pendCount ? `<button class="btn danger sm" data-act="admsCancelAll">إيقاف كل الأوامر المعلقة</button>` : '') +
  admsTransferBanner() +
  `<div class="card">${table([{ h: '#' }, { h: 'الجهاز' }, { h: 'الأمر' }, { h: 'الحالة' }, { h: 'الوقت' }, { h: '' }],
    cmdLog.slice(0, 120).map(c => {
      const d = devBySn.get(c.sn);
      const nm = d ? d.name : c.sn;
      const [cls, txt] = stMap[c.status] || ['b-pending', c.status];
      return `<tr><td class="num">${c.id}</td><td>${esc(nm)}</td><td>${esc(c.label)}</td><td><span class="badge ${cls}">${txt}</span></td><td dir="ltr" style="text-align:right">${fmtTime(c.createdAt)}</td><td>${c.status === 'pending' ? `<button class="btn sm danger" data-act="admsCancelCmd" data-cid="${c.id}">إيقاف</button>` : ''}</td></tr>`;
    }), 'لا توجد أوامر مسجلة بعد')}</div>`;
};

PAGES.punches = () => {
  const f = ui.f; const day = f.pday || '', q = f.pq || '', parea = f.parea || '';
  let list = db.punches; if (day) list = list.filter(p => L.dayKey(p[1]) === day);
  const names = new Map(db.students.map(s => [String(s.id), s.name]));
  const dvObj = new Map(db.devices.map(d => [d.id, d]));
  if (parea) list = list.filter(p => { const d = dvObj.get(p[2]); return d && (d.area || '') === parea; });
  if (q) list = list.filter(p => L.matchQuery((names.get(String(p[0])) || '') + ' ' + p[0], q));
  const total = list.length; list = list.slice().sort((a, b) => b[1] - a[1]).slice(0, ui.limit);
  const areas = getAreas();
  return head('سجلات البصمات', `إجمالي ${total} بصمة`, `<button class="btn ghost" data-act="expPunches">تصدير Excel</button>`) +
    `<div class="bar"><input type="date" data-f="pday" value="${day}"><select data-f="parea"><option value="">كل المناطق</option>${areas.map(a => `<option value="${esc(a.name)}" ${parea === a.name ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select><input data-f="pq" placeholder="بحث بالاسم أو الرقم" value="${esc(q)}"></div>
    <div class="card">${table([{ h: 'رقم الطالب' }, { h: 'الاسم' }, { h: 'التاريخ' }, { h: 'الوقت' }, { h: 'الجهاز' }, { h: 'المنطقة' }], list.map(p => { const d = dvObj.get(p[2]); return `<tr><td>${esc(p[0])}</td><td>${esc(names.get(String(p[0])) || '-')}</td><td>${L.dayKey(p[1])}</td><td dir="ltr" style="text-align:right">${fmtTime(p[1])}</td><td>${esc(d ? d.name : '-')}</td><td>${esc(d && d.area ? d.area : '-')}</td></tr>`; }), 'لا توجد بصمات')}</div>${total > ui.limit ? `<p class="note"><button class="link" data-act="more">عرض المزيد</button> (معروض ${list.length} من ${total})</p>` : ''}`;
};

PAGES.students = () => {
  const f = ui.f; const q = f.sq || '', dp = f.sd || '', fp = f.sfp || '', ph = f.sph || '', gr = f.sgr || '', sort = f.ssort || '';
  const punchSet = new Set(db.punches.map(p => String(p[0])));
  const deptMap = new Map(db.departments.map(d => [d.id, d.name]));
  const shiftMap = new Map(db.shifts.map(x => [x.id, x.name]));
  const defShiftName = shiftMap.get(db.settings.defaultShift) || (db.shifts[0] && db.shifts[0].name) || '-';
  const tplCounts = new Map();
  for (const tp of Object.values(db.fpTemplates || {})) {
    if (!tp || !tp.id || !tp.tmp) continue;
    const pid = String(tp.id);
    let set = tplCounts.get(pid); if (!set) tplCounts.set(pid, set = new Set());
    set.add('fp:' + String(tp.fid ?? '0'));
  }
  for (const bt of Object.values(db.bioTemplates || {})) {
    if (!bt || !bt.id || !bt.tmp) continue;
    const pid = String(bt.id);
    let set = tplCounts.get(pid); if (!set) tplCounts.set(pid, set = new Set());
    set.add('bio:' + String(bt.type || '1') + ':' + String(bt.no || '0'));
  }
  const getFpCount = s => Math.max(tplCounts.get(String(s.id)) ? tplCounts.get(String(s.id)).size : 0, Number(s.fpCount || 0));
  const isReg = s => getFpCount(s) > 0 || punchSet.has(String(s.id));
  const fpLabel = s => {
    const cnt = getFpCount(s);
    if (cnt > 0) return `مسجلة (${cnt})`;
    return punchSet.has(String(s.id)) ? 'مسجلة' : 'غير مسجلة';
  };
  let list = db.students.filter(s => {
    if (dp && s.dept !== dp) return false;
    if (gr && gradeOfDeptName(deptMap.get(s.dept) || '') !== gr) return false;
    if (fp && (fp === 'yes' ? !isReg(s) : isReg(s))) return false;
    if (ph && (ph === 'yes' ? !String(s.phone || '').trim() : !!String(s.phone || '').trim())) return false;
    if (q && !L.matchQuery(s.name + ' ' + s.id + ' ' + (s.phone || ''), q)) return false;
    return true;
  });
  list = applySortList(list, sort, s => deptMap.get(s.dept) || '');
  ui.filt = list.map(s => String(s.id));
  const allSel = ui.filt.length > 0 && ui.filt.every(i => ui.sel.has(i));
  const total = list.length;
  const shown = list.slice(0, ui.limit);
  return head('الطلاب', `إجمالي الطلاب: ${db.students.length} (المطابق: ${total})`, `<button class="btn" data-act="addStudent">+ إضافة طالب</button><button class="btn ghost" data-act="importStudentsModal">استيراد Excel</button><button class="btn ghost" data-act="admsPushToDevices">رفع الطلاب للأجهزة</button><button class="btn ghost" data-act="admsPullFromDevices">سحب الطلاب من الأجهزة</button><button class="btn ghost" data-act="expStudents">تصدير Excel</button>`) +
    admsTransferBanner() +
    `<div class="bar"><input data-f="sq" placeholder="بحث بالاسم أو الرقم أو الجوال" value="${esc(q)}"><select data-f="sgr">${gradeOptions(gr)}</select><select data-f="sd">${deptOptions(dp, true)}</select><select data-f="sfp"><option value="">كل البصمات</option><option value="yes" ${fp === 'yes' ? 'selected' : ''}>مسجلة</option><option value="no" ${fp === 'no' ? 'selected' : ''}>غير مسجلة</option></select><select data-f="sph"><option value="">كل أرقام الجوال</option><option value="yes" ${ph === 'yes' ? 'selected' : ''}>لديه رقم جوال</option><option value="no" ${ph === 'no' ? 'selected' : ''}>بدون رقم جوال</option></select><select data-f="ssort">${sortOptions(sort, true, true)}</select><div id="bulkBar" style="display:contents">${ui.sel.size ? `<div class="bulk-inline"><b>تم تحديد ${ui.sel.size} طالب</b><button class="btn sm" data-act="bulkMarkPresent">تحضير يدوي</button><button class="btn sm danger" data-act="bulkMarkAbsent">تغييب يدوي</button><button class="btn sm" data-act="bulkPush">مزامنة للأجهزة</button><button class="btn sm ghost" data-act="bulkExport">تصدير Excel</button><button class="btn sm" data-act="bulkDept">تغيير القسم</button><button class="btn sm" data-act="bulkShift">تغيير وقت التحضير</button><button class="btn sm danger" data-act="bulkDel">حذف المحدد</button><button class="btn sm ghost" data-act="clearSel">إلغاء التحديد</button></div>` : ''}</div></div>
    <div class="card">${table([{ h: `<input type="checkbox" data-selall ${allSel ? 'checked' : ''} title="تحديد الكل">` }, { h: 'رقم الطالب' }, { h: 'الاسم' }, { h: 'رقم الجوال' }, { h: 'القسم' }, { h: 'وقت التحضير' }, { h: 'البصمة', n: 1 }, ...(ui.showAlwaysPresent ? [{ h: 'حضور دائم', n: 1 }] : []), { h: '' }], shown.map(s => { const reg = isReg(s); return `<tr><td><input type="checkbox" data-sel="${esc(s.id)}" ${ui.sel.has(String(s.id)) ? 'checked' : ''}></td><td>${esc(s.id)}</td><td><div style="display:flex;align-items:center;gap:10px">${avHtml(s, s.name, true)}<span>${esc(s.name)}</span>${s.isAdmin ? '<span class="tag">سوبر إدارة</span>' : ''}</div></td><td dir="ltr" style="text-align:right">${s.phone ? esc(s.phone) : '<span class="note">لا يوجد</span>'}</td><td>${esc(deptMap.get(s.dept) || '-')}</td><td>${esc(shiftMap.get(s.shift) || defShiftName)}</td><td class="num"><span class="badge ${reg ? 'b-online' : 'b-offline'}">${fpLabel(s)}</span></td>${ui.showAlwaysPresent ? `<td class="num"><label class="switch"><input type="checkbox" data-act-chg="toggleAlwaysPresent" data-id="${esc(s.id)}" ${s.alwaysPresent ? 'checked' : ''}><span></span></label></td>` : ''}<td><button class="btn sm ghost" data-act="editStudent" data-id="${esc(s.id)}">تعديل</button><button class="btn sm danger" data-act="delStudent" data-id="${esc(s.id)}">حذف</button></td></tr>`; }), 'لا يوجد طلاب — اضغط «سحب الطلاب من الأجهزة»')}</div>${total > ui.limit ? `<p class="note"><button class="link" data-act="more">عرض المزيد</button> (معروض ${shown.length} من ${total})</p>` : ''}`;
};

PAGES.departments = () => {
  const f = ui.f; const gr = f.dgr || '', sort = f.dsort || '', q = f.dq || '';
  const counts = new Map();
  for (const s of db.students) counts.set(s.dept, (counts.get(s.dept) || 0) + 1);
  let list = db.departments.filter(d => (!gr || gradeOfDeptName(d.name) === gr) && (!q || L.matchQuery(d.name, q)));
  if (sort === 'za') list = list.slice().sort((a, b) => String(b.name || '').localeCompare(String(a.name || ''), 'ar', { numeric: true }));
  else list = list.slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ar', { numeric: true }));
  ui.deptFilt = list.map(d => d.id);
  const allSel = ui.deptFilt.length > 0 && ui.deptFilt.every(id => ui.deptSel.has(id));
  return head('الأقسام', 'قسّم الطلاب إلى صفوف أو أقسام', `<button class="btn" data-act="addDept">+ إضافة قسم</button>`) +
    `<div class="bar"><input data-f="dq" placeholder="بحث باسم القسم" value="${esc(q)}"><select data-f="dgr">${gradeOptions(gr)}</select><select data-f="dsort">${sortOptions(sort, false, false)}</select><div id="deptBulkBar" style="display:contents">${ui.deptSel.size ? `<div class="bulk-inline"><b>تم تحديد ${ui.deptSel.size} قسم</b><button class="btn sm danger" data-act="bulkDelDept">حذف المحدد</button><button class="btn sm ghost" data-act="clearDeptSel">إلغاء التحديد</button></div>` : ''}</div></div>
    <div class="card">${table([{ h: `<input type="checkbox" data-dselall ${allSel ? 'checked' : ''} title="تحديد الكل">` }, { h: 'اسم القسم' }, { h: 'عدد الطلاب', n: 1 }, { h: '' }], list.map(d => `<tr><td><input type="checkbox" data-dsel="${esc(d.id)}" ${ui.deptSel.has(d.id) ? 'checked' : ''}></td><td><b>${esc(d.name)}</b></td><td class="num">${counts.get(d.id) || 0}</td><td><button class="btn sm ghost" data-act="editDept" data-id="${d.id}">تعديل</button><button class="btn sm danger" data-act="delDept" data-id="${d.id}">حذف</button></td></tr>`), 'لا توجد أقسام')}</div>`;
};

PAGES.shifts = () => {
  const ab = db.settings.absenceEnabled !== false;
  const s = db.settings;
  const defSh = db.shifts.find(x => x.id === s.defaultShift) || db.shifts[0];
  const presets = getShiftPresets();
  const presetBtns = Object.entries(presets).map(([k, p]) => {
    const active = s.activeShiftPreset ? (s.activeShiftPreset === k) : (defSh && defSh.prep === p.prep && defSh.lateFrom === p.lateFrom && defSh.lateTo === p.lateTo);
    return `<button class="btn ${active ? '' : 'ghost'}" data-act="applyShiftPreset" data-id="${k}"><span>${p.label}</span> <small dir="ltr" style="opacity:.85;margin-inline-start:6px">${fmtHmStr(p.prep)} – ${fmtHmStr(p.lateFrom)}</small></button>`;
  }).join('');
  return head('وقت التحضير والتأخير', 'حدد وقت بدء التحضير، ووقت بداية التأخير، وانتهائه، وأيام الإجازة', `<button class="btn" data-act="addShift">+ إضافة وقت تحضير</button>`) +
  `<div class="card pad" style="display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:16px"><div><b>احتساب الغياب</b><div class="note" style="margin:2px 0 0">${ab ? 'مفعّل: من لم يبصم قبل انتهاء وقت التأخير يُحسب غائباً.' : 'معطّل بالكامل: لا يظهر الغياب في أي شاشة أو تقرير أو ملف Excel، ومن بصم بعد انتهاء التأخير يُحسب متأخراً.'}</div></div><label class="switch"><input type="checkbox" data-act-chg="toggleAbsence" ${ab ? 'checked' : ''}><span></span></label></div>
  <div class="card pad" style="display:grid;gap:12px;margin-bottom:16px">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap">
      <div><b>الجدول الزمني على أجهزة البصمة (الحد الزمني للتبصيم)</b><div class="note" style="margin:2px 0 0">${s.deviceCutoffEnabled ? `مفعّل: يغلق التبصيم على الأجهزة تلقائياً خارج الفترة (${fmtHmStr(s.deviceCutoffStart || (defSh && defSh.prep))} – ${fmtHmStr(s.deviceCutoffEnd || (defSh && defSh.lateTo))}) وفي أيام الإجازة.` : 'معطّل: تسمح الأجهزة بالتبصيم في أي وقت.'}</div></div>
      <div style="display:flex;align-items:center;gap:10px"><button class="btn sm ghost" data-act="admsSyncCutoff">تطبيق على الأجهزة</button><label class="switch"><input type="checkbox" data-act-chg="toggleDeviceCutoff" ${s.deviceCutoffEnabled ? 'checked' : ''}><span></span></label></div>
    </div>
    ${s.deviceCutoffEnabled ? `<div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center;padding-top:6px;border-top:1px solid var(--line)">
      <label style="display:flex;align-items:center;gap:6px;font-size:13px"><span>بداية الجدول الزمني:</span><input type="time" class="inp" style="width:130px;padding:4px 8px" value="${esc(s.deviceCutoffStart || (defSh && defSh.prep) || '06:15')}" data-act-chg="setCutoffStart"></label>
      <label style="display:flex;align-items:center;gap:6px;font-size:13px"><span>نهاية الجدول الزمني:</span><input type="time" class="inp" style="width:130px;padding:4px 8px" value="${esc(s.deviceCutoffEnd || (defSh && defSh.lateTo) || '08:30')}" data-act-chg="setCutoffEnd"></label>
    </div>` : ''}
  </div>
  <div class="card pad" style="margin-bottom:16px"><div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px"><div><b>قوالب الدوام المعتمدة (السعودية)</b><div class="note" style="margin:2px 0 0">بدّل أوقات التحضير والتأخير الافتراضية بضغطة زر حسب الموسم الدراسي</div></div><div style="display:flex;gap:8px;flex-wrap:wrap">${presetBtns}</div></div></div>
  <div class="card">${table([{ h: 'اسم وقت التحضير' }, { h: 'بدء التحضير', n: 1 }, { h: 'بداية التأخير', n: 1 }, { h: 'انتهاء التأخير', n: 1 }, { h: '' }], db.shifts.map(sh => `<tr><td><b>${esc(sh.name)}</b>${sh.id === db.settings.defaultShift ? '<span class="tag">الافتراضية</span>' : ''}</td><td class="num" dir="ltr">${fmtHmStr(sh.prep)}</td><td class="num" dir="ltr">${fmtHmStr(sh.lateFrom)}</td><td class="num" dir="ltr">${fmtHmStr(sh.lateTo)}</td><td>${sh.id !== db.settings.defaultShift ? `<button class="btn sm ghost" data-act="defShift" data-id="${sh.id}">جعلها افتراضية</button> ` : ''}<button class="btn sm ghost" data-act="editShift" data-id="${sh.id}">تعديل</button>${db.shifts.length > 1 ? `<button class="btn sm danger" data-act="delShift" data-id="${sh.id}">حذف</button>` : ''}</td></tr>`))}</div>
  <div class="card pad" style="margin-top:16px;display:grid;gap:14px">
    <div class="fld"><label><b>أيام الإجازة الأسبوعية</b></label><div class="chk">${DAYS.map((d, i) => `<label><input type="checkbox" data-attset="wk" value="${i}" ${s.weekend.includes(i) ? 'checked' : ''}>${d}</label>`).join('')}</div></div>
    <div class="fld"><label><b>الإجازات الرسمية</b> (تاريخ في كل سطر بصيغة 2026-12-25)</label><textarea data-attset="hol" rows="3">${esc(s.holidays.join('\n'))}</textarea></div>
  </div>
  <div class="card pad" style="margin-top:16px;line-height:2"><b>كيف تُحسب البصمة؟</b><br>قبل «بدء التحضير»: لا تُعتبر دخولاً.<br>من «بدء التحضير» إلى «بداية التأخير»: حضور في الوقت.<br>من «بداية التأخير» إلى «انتهاء التأخير»: متأخر، وتُحسب المدة من بداية التأخير.<br>${ab ? 'بعد «انتهاء التأخير»: غائب.' : 'بعد «انتهاء التأخير»: متأخر (الغياب معطّل).'}</div>`;
};

function reportPage(kind) {
  const f = ui.f; const t = todayStr(); const ab = db.settings.absenceEnabled !== false;
  const titles = { daily: 'التقرير اليومي', absent: 'تقرير الغياب', late: 'تقرير التأخير' };
  const from = f.rfrom || t, to = kind === 'daily' ? from : (f.rto || t);
  const st = f.rst || '', dp = f.rd || '', q = f.rq || '', gr = f.rgr || '', sort = f.rsort || '';
  const isDailyOff = kind === 'daily' && L.isOffDay(from, db.settings);
  let rows = L.buildReport(db, from, to, { dept: dp, q, includeOffDayPunches: kind === 'daily' });
  if (gr) rows = rows.filter(r => gradeOfDeptName(r.dept) === gr);
  const sm = L.summarize(rows);
  if (kind === 'absent') rows = rows.filter(r => r.status === 'absent');
  else if (kind === 'late') rows = rows.filter(r => r.status === 'late');
  else if (st) rows = rows.filter(r => r.status === st);
  if (sort) rows = applySortList(rows, sort, r => r.dept);
  else rows.sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name, 'ar'));
  ui.rep = { kind, rows };
  const total = rows.length; const shown = rows.slice(0, ui.limit);
  const dailyNotice = isDailyOff
    ? `<div class="card pad" style="margin-bottom:14px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;border-color:var(--g);background:var(--ghost)"><div><b>يوم إجازة (${DAYS[L.parseDay(from).getDay()]} ${from})</b><div class="note" style="margin:2px 0 0">لا يُحتسب الغياب في أيام الإجازة الأسبوعية أو الرسمية — تظهر هنا البصمات الفعلية فقط.</div></div><button class="btn sm ghost" data-go="shifts">تعديل أيام الإجازة</button></div>`
    : (kind === 'daily' && sm.pending > 0 ? `<div class="card pad" style="margin-bottom:14px;border-color:var(--line)"><b>وقت التحضير لا يزال مفتوحاً</b><div class="note" style="margin:2px 0 0">يوجد <b>${sm.pending}</b> طالب بانتظار البصمة — يُحتسب الغياب تلقائياً بعد انتهاء وقت التأخير.</div></div>` : '');
  return head(titles[kind], kind === 'daily' ? from : `من ${from} إلى ${to}`, `${(kind === 'absent' || kind === 'late') ? '<button class="btn" data-act="sendSmsReport">إرسال SMS</button><button class="btn ghost" data-act="expSms">تصدير نص SMS</button>' : ''}<button class="btn ghost" data-act="expReport">تصدير Excel</button><button class="btn ghost" data-act="print">طباعة</button>`) +
    dailyNotice +
    `<div class="bar">${kind === 'daily' ? `<input type="date" data-f="rfrom" value="${from}">` : `<label>من</label><input type="date" data-f="rfrom" value="${from}"><label>إلى</label><input type="date" data-f="rto" value="${to}">`}
      ${kind === 'daily' ? `<select data-f="rst"><option value="">كل الحالات</option>${['present', 'late', ...(ab ? ['absent'] : []), 'pending'].map(k => `<option value="${k}" ${st === k ? 'selected' : ''}>${STATUS[k]}</option>`).join('')}</select>` : ''}
      <select data-f="rgr">${gradeOptions(gr)}</select><select data-f="rd">${deptOptions(dp, true)}</select><select data-f="rsort">${sortOptions(sort, true, true)}</select><input data-f="rq" placeholder="بحث بالاسم أو الرقم" value="${esc(q)}"></div>
    <div class="grid g4" style="margin-bottom:14px;grid-template-columns:repeat(${ab ? 3 : 2},1fr)"><div class="card stat green"><div><b>${sm.present}</b><span>حضور في الوقت</span></div></div><div class="card stat amb"><div><b>${sm.late}</b><span>تأخير</span></div></div>${ab ? `<div class="card stat red"><div><b>${sm.absent}</b><span>غياب</span></div></div>` : ''}</div>
    <div class="card">${table([{ h: 'التاريخ' }, { h: 'رقم الطالب' }, { h: 'الاسم' }, { h: 'القسم' }, { h: 'الدخول', n: 1 }, { h: 'التأخير', n: 1 }, { h: 'الحالة' }],
      shown.map(r => `<tr><td>${r.date} <small style="color:#6b7280">${DAYS[L.parseDay(r.date).getDay()]}</small></td><td>${esc(r.id)}</td><td>${esc(r.name)}</td><td>${esc(r.dept)}</td><td class="num" dir="ltr">${r.first ? fmtTime(r.first) : '-'}</td><td class="num">${r.lateMin ? L.fmtMin(r.lateMin) : '-'}</td><td>${statusBadge(r.status)}${r.manual ? ' <small style="color:var(--mut)">(يدوي)</small>' : ''}</td></tr>`), 'لا توجد نتائج')}</div>${total > ui.limit ? `<p class="note"><button class="link" data-act="more">عرض المزيد</button> (معروض ${shown.length} من ${total})</p>` : ''}`;
}
PAGES.daily = () => reportPage('daily'); PAGES.absent = () => reportPage('absent'); PAGES.late = () => reportPage('late');

PAGES.monthly = () => {
  const ab = db.settings.absenceEnabled !== false; const f = ui.f; const month = f.rm || todayStr().slice(0, 7);
  const [y, m] = month.split('-').map(Number); const from = month + '-01', to = month + '-' + L.pad(new Date(y, m, 0).getDate());
  const q = f.rq || '', dp = f.rd || '', gr = f.rgr || '', sort = f.rsort || '';
  let base = L.buildReport(db, from, to, { dept: dp, q });
  if (gr) base = base.filter(r => gradeOfDeptName(r.dept) === gr);
  let rows = L.monthly(base);
  rows = sort ? applySortList(rows, sort, r => r.dept) : rows.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  ui.rep = { kind: 'monthly', rows };
  return head('التقرير الشهري', 'ملخص الحضور والتأخير والغياب لكل طالب', `<button class="btn ghost" data-act="expReport">تصدير Excel</button><button class="btn ghost" data-act="print">طباعة</button>`) +
    `<div class="bar"><input type="month" data-f="rm" value="${month}"><select data-f="rgr">${gradeOptions(gr)}</select><select data-f="rd">${deptOptions(dp, true)}</select><select data-f="rsort">${sortOptions(sort, true, true)}</select><input data-f="rq" placeholder="بحث بالاسم أو الرقم" value="${esc(q)}"></div>
    <div class="card">${table([{ h: 'رقم الطالب' }, { h: 'الاسم' }, { h: 'القسم' }, { h: 'أيام الحضور', n: 1 }, { h: 'أيام التأخير', n: 1 }, { h: 'مجموع التأخير', n: 1 }, ...(ab ? [{ h: 'أيام الغياب', n: 1 }] : [])],
      rows.slice(0, ui.limit).map(r => `<tr><td>${esc(r.id)}</td><td>${esc(r.name)}</td><td>${esc(r.dept)}</td><td class="num">${r.present}</td><td class="num">${r.late}</td><td class="num">${r.lateMin ? L.fmtMin(r.lateMin) : '-'}</td>${ab ? `<td class="num">${r.absent ? `<span class="badge b-absent">${r.absent}</span>` : 0}</td>` : ''}</tr>`), 'لا توجد بيانات')}</div>${rows.length > ui.limit ? `<p class="note"><button class="link" data-act="more">عرض المزيد</button></p>` : ''}`;
};

PAGES.settings = () => {
  const s = db.settings;
  const curLang = s.lang === 'en' ? 'en' : 'ar';
  const tf = s.timeFormat === '24' ? '24' : '12';
  return `<div class="page-center">` + head('الإعدادات', 'تُحفظ الإعدادات تلقائياً فور التغيير') + `<div class="grid" style="gap:16px">
  <div class="card pad" style="display:grid;gap:16px">
    <h3 style="margin:0">الإعدادات العامة</h3>
    <div class="grid g2" style="gap:14px">
      <div class="fld">
        <label>لغة التطبيق</label>
        <select data-act-chg="setLangSel">
          <option value="ar" ${curLang === 'ar' ? 'selected' : ''}>العربية</option>
          <option value="en" ${curLang === 'en' ? 'selected' : ''}>English</option>
        </select>
      </div>
      <div class="fld">
        <label>تنسيق الوقت في التطبيق</label>
        <select data-act-chg="setTimeFormat">
          <option value="12" ${tf === '12' ? 'selected' : ''}>نظام 12 ساعة (ص / م)</option>
          <option value="24" ${tf === '24' ? 'selected' : ''}>نظام 24 ساعة</option>
        </select>
      </div>
    </div>
    <div class="fld">
      <label>ترميز أسماء الطلاب القادمة من الجهاز</label>
      <select data-set="enc">${[['auto','تلقائي'],['windows-1256','Windows-1256 (عربي)'],['utf-8','UTF-8'],['utf-16le','UTF-16'],['iso-8859-6','ISO-8859-6']].map(([v,l])=>`<option value="${v}" ${(s.nameEnc||'auto')===v?'selected':''}>${l}</option>`).join('')}</select>
    </div>
  </div>

  <div class="card pad" style="display:grid;gap:14px">
    <h3 style="margin:0">التشغيل والإشعارات</h3>
    <div style="display:flex;align-items:center;justify-content:space-between;gap:16px;padding:12px 14px;border-radius:12px;background:var(--ghost)">
      <div>
        <div style="font-weight:700">أفضل أداء</div>
        <div class="note" style="margin:2px 0 0">يزيل الحركات والشفافيات والظلال والصور المصغرة ويخفّض عمليات الخلفية لتسريع التطبيق على الأجهزة الضعيفة (خاص بهذا الجهاز).</div>
      </div>
      <label class="switch"><input type="checkbox" data-act-chg="togglePerfMode" ${s.perfMode === true ? 'checked' : ''}><span></span></label>
    </div>
    <div style="display:flex;align-items:center;justify-content:space-between;gap:16px">
      <div>
        <div style="font-weight:700">التشغيل التلقائي مع الجهاز</div>
        <div class="note" style="margin:2px 0 0">عند التفعيل يبدأ HawazinTime تلقائياً بمجرد تشغيل ويندوز.</div>
      </div>
      <label class="switch"><input type="checkbox" data-act-chg="toggleAutoLaunch" ${ui.autoLaunch ? 'checked' : ''}><span></span></label>
    </div>
    <div style="display:flex;align-items:center;justify-content:space-between;gap:16px">
      <div>
        <div style="font-weight:700">التشغيل في الخلفية عند الإغلاق (أيقونة جنب الساعة)</div>
        <div class="note" style="margin:2px 0 0">عند إغلاق النافذة يبقى التطبيق يعمل في شريط المهام.</div>
      </div>
      <label class="switch"><input type="checkbox" data-act-chg="toggleTray" ${s.minimizeToTray !== false ? 'checked' : ''}><span></span></label>
    </div>
    <div style="display:flex;align-items:center;justify-content:space-between;gap:16px">
      <div>
        <div style="font-weight:700">إشعارات ويندوز</div>
        <div class="note" style="margin:2px 0 0">تنبيهات تفاعلية في زاوية الشاشة؛ عند الضغط على أي إشعار ينقلك مباشرة لصفحته.</div>
      </div>
      <label class="switch"><input type="checkbox" data-act-chg="toggleNotif" ${s.desktopNotif !== false ? 'checked' : ''}><span></span></label>
    </div>
  </div>

  <div class="card pad" style="display:grid;gap:14px">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px">
      <div>
        <h3 style="margin:0">قفل التطبيق بكلمة مرور</h3>
        <div class="note" style="margin:3px 0 0">إعداد محلي خاص بهذا الجهاز فقط — يقفل عند فتح التطبيق أو عند إغلاق النافذة (زر X).</div>
      </div>
      <label class="switch"><input type="checkbox" data-set="lockOn" ${s.appLock && s.appLock.enabled ? 'checked' : ''}><span></span></label>
    </div>
    <div class="grid g2" style="gap:14px">
      <div class="fld"><label>كلمة مرور القفل</label><input type="password" data-set="lockPass" value="${esc((s.appLock && s.appLock.password) || '')}" placeholder="اكتب كلمة المرور هنا"></div>
      <div class="fld"><label>مدة القفل التلقائي (بالدقائق)</label><input type="number" data-set="lockAutoMin" min="1" max="1440" value="${(s.appLock && s.appLock.autoLockMin) || 30}" dir="ltr"></div>
    </div>
    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px">
      <div>
        <b>القفل التلقائي بعد عدم الاستخدام</b>
        <div class="note" style="margin:2px 0 0">يقفل التطبيق تلقائياً بعد المدة المحددة بدون تفاعل.</div>
      </div>
      <label class="switch"><input type="checkbox" data-set="lockAutoOn" ${(!s.appLock || s.appLock.autoLockEnabled !== false) ? 'checked' : ''}><span></span></label>
    </div>
  </div>

  <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
    <button class="btn" data-act="saveSettings">حفظ الإعدادات</button>
    <div class="note" style="margin:0">مجلد البيانات: <span id="ddir" dir="ltr"></span></div>
  </div>
  </div></div>`;
};

PAGES.appearance = () => {
  const th = Object.assign({ mode: 'light', accent: 'purple', customColor: '#7600C9', gradient: false, fontSize: 'md', radius: 'med', density: 'cozy' }, db.settings.theme);
  const gradOn = th.gradient === true;
  const presets = [['purple', '#7600C9'], ['green', '#6FB51D'], ['blue', '#2563EB'], ['crimson', '#DC2626'], ['teal', '#0D9488']];
  const curHex = th.accent === 'custom' && th.customColor ? th.customColor : ((presets.find(p => p[0] === th.accent) || presets[0])[1]);
  return `<div class="page-center">` + head('المظهر', 'خصّص شكل التطبيق وألوانه وخطوطه بشكل مستقل لهذا الجهاز') + `<div class="grid" style="gap:16px">
    <div class="card pad" style="display:grid;gap:18px">
      <div class="grid g2" style="gap:16px">
        <div class="fld">
          <label><b>وضع المظهر</b></label>
          <select data-act-chg="setModeSel">
            <option value="light" ${th.mode === 'light' ? 'selected' : ''}>فاتح</option>
            <option value="dark" ${th.mode === 'dark' ? 'selected' : ''}>غامق</option>
          </select>
        </div>
        <div class="fld">
          <label><b>حجم الخط</b></label>
          <select data-act-chg="setFontSize">
            <option value="sm" ${th.fontSize === 'sm' ? 'selected' : ''}>صغير</option>
            <option value="md" ${(th.fontSize || 'md') === 'md' ? 'selected' : ''}>عادي</option>
            <option value="lg" ${th.fontSize === 'lg' ? 'selected' : ''}>كبير</option>
          </select>
        </div>
      </div>
      <div class="grid g2" style="gap:16px">
        <div class="fld">
          <label><b>استدارة الحواف</b></label>
          <select data-act-chg="setRadius">
            <option value="sharp" ${th.radius === 'sharp' ? 'selected' : ''}>حاد</option>
            <option value="med" ${(th.radius || 'med') === 'med' ? 'selected' : ''}>متوسط</option>
            <option value="round" ${th.radius === 'round' ? 'selected' : ''}>ناعم</option>
          </select>
        </div>
        <div class="fld">
          <label><b>كثافة الجداول</b></label>
          <select data-act-chg="setDensity">
            <option value="cozy" ${(th.density || 'cozy') === 'cozy' ? 'selected' : ''}>مريح</option>
            <option value="compact" ${th.density === 'compact' ? 'selected' : ''}>مضغوط (يعرض صفوف أكثر)</option>
          </select>
        </div>
      </div>
    </div>

    <div class="card pad" style="display:grid;gap:16px">
      <div class="fld">
        <label style="font-weight:700;color:var(--ink);margin-bottom:10px">اللون الأساسي للتطبيق</label>
        <div class="color-dots">
          ${presets.map(([k, c]) => `<button class="color-dot ${th.accent === k ? 'on' : ''}" data-act="setAccent" data-val="${k}" style="background:${c}" title=""></button>`).join('')}
          <label class="color-picker-wrap">
            <input type="color" id="customColorInp" value="${esc(curHex)}">
            <span>لون مخصص</span>
          </label>
        </div>
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:16px;padding-top:10px;border-top:1px solid var(--line)">
        <div>
          <div style="font-weight:700">التدرّج اللوني</div>
          <div class="note" style="margin:2px 0 0">${gradOn ? 'مفعّل: استخدام تدرّجات لونية ناعمة في الشريط العلوي والأزرار.' : 'معطّل: استخدام لون ثابت أنيق بدون تدرّج.'}</div>
        </div>
        <label class="switch"><input type="checkbox" data-act-chg="toggleGradient" ${gradOn ? 'checked' : ''}><span></span></label>
      </div>
      <div><button class="btn ghost" data-act="resetTheme">استعادة المظهر الافتراضي</button></div>
    </div>
  </div></div>`;
};

PAGES.telegram = () => {
  const tg = getTg();
  const on = tg.enabled === true;
  const st = ui.tgSt;
  const stBadge = !on ? `<span class="badge b-pending">متوقف</span>`
    : st && st.running ? `<span class="badge b-online">يعمل${st.botUsername ? ' (@' + esc(st.botUsername) + ')' : ''}</span>`
    : st && st.error ? `<span class="badge b-offline">${esc(st.error)}</span>`
    : `<span class="badge b-pending">جاري الاتصال...</span>`;
  return `<div class="page-center">` + head('بوت التيليجرام', 'استقبال طلبات التقارير وإرسال ملفات Excel تلقائياً عبر تيليجرام') + `<div class="card pad" style="display:grid;gap:20px">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:16px">
      <div>
        <div style="font-weight:700;display:flex;align-items:center;gap:10px">تفعيل بوت التيليجرام ${stBadge}</div>
        <div class="note" style="margin:2px 0 0">${on ? 'البوت يعمل تلقائياً مع تشغيل التطبيق.' : 'البوت متوقف — فعّله لتعديل الإعدادات وتشغيله.'}</div>
      </div>
      <label class="switch"><input type="checkbox" data-act-chg="toggleTg" ${on ? 'checked' : ''}><span></span></label>
    </div>
    <div class="${on ? '' : 'tg-disabled'}" style="display:grid;gap:18px">
      <div class="grid g2" style="gap:14px">
        <div class="fld"><label>كلمة مرور البوت</label><input data-tg="pass" value="${esc(tg.password)}" dir="ltr" style="text-align:right"></div>
        <div class="fld"><label>توكن البوت (Bot Token)</label><input data-tg="token" value="${esc(tg.token)}" placeholder="الصق توكن البوت من @BotFather" dir="ltr" style="text-align:right"></div>
      </div>
      <div style="padding:14px;border-radius:12px;background:var(--ghost);display:grid;gap:12px">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px">
          <div>
            <b>إرسال التقرير اليومي تلقائياً</b>
            <div class="note" style="margin:2px 0 0">يرسل البوت التقرير تلقائياً كل يوم دوام في الوقت المحدد لجميع من في القائمة البيضاء.</div>
          </div>
          <label class="switch"><input type="checkbox" data-tg="autoOn" ${tg.autoReportEnabled ? 'checked' : ''}><span></span></label>
        </div>
        <div class="grid g2" style="gap:12px">
          <div class="fld"><label>وقت الإرسال اليومي</label><input type="time" data-tg="autoTime" value="${esc(tg.autoReportTime || '09:05')}"></div>
          <div class="fld"><label>نوع الملف المرسل</label><select data-tg="autoKind">${[['all','ملف التحضير الكامل'],['present','ملف الحضور'],['late','ملف التأخير'],['absent','ملف الغياب']].map(([v,l])=>`<option value="${v}" ${(tg.autoReportKind||'all')===v?'selected':''}>${l}</option>`).join('')}</select></div>
        </div>
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn" data-act="saveTg">حفظ إعدادات البوت</button>
        <button class="btn ghost" data-act="resetTg">استعادة الإعدادات الافتراضية</button>
      </div>
      <div class="note" style="margin:0;line-height:1.9"><b>أوامر البوت للمصرح لهم:</b> <code>الحضور</code> (ملفات اليوم) • <code>ملخص</code> (إحصائية نصية سريعة) • <code>تقرير شهري</code> (ملف Excel شهري) • <code>طالب الاسم</code> (حالة طالب محدد)</div>
      <hr style="border:0;border-top:1px solid var(--line);width:100%;margin:0">
      <div style="display:grid;gap:10px">
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px">
          <b>القائمة البيضاء (${tg.whitelist.length})</b>
          <div style="display:flex;gap:8px">
            <button class="btn sm ghost" data-act="addTgUser">+ إضافة معرّف يدوياً</button>
            ${tg.whitelist.length ? `<button class="btn sm danger" data-act="clearTgWhite">مسح القائمة</button>` : ''}
          </div>
        </div>
        ${tg.whitelist.length
          ? `<div class="card">${table([{ h: 'الاسم' }, { h: 'المعرّف (Chat ID)' }, { h: 'اسم المستخدم' }, { h: '' }], tg.whitelist.map(u => `<tr><td><b>${esc(u.name || '-')}</b></td><td dir="ltr" style="text-align:right">${esc(u.id)}</td><td dir="ltr" style="text-align:right">${u.username ? '@' + esc(u.username) : '-'}</td><td><button class="btn sm danger" data-act="delTgUser" data-uid="${esc(u.id)}">إزالة</button></td></tr>`))}</div>`
          : `<div class="note">لا يوجد مستخدمون في القائمة البيضاء بعد. أي شخص يرسل كلمة المرور الصحيحة للبوت يُضاف هنا تلقائياً.</div>`}
      </div>
    </div>
  </div></div>`;
};

PAGES.sms = () => {
  const sm = getSms();
  const on = sm.enabled === true;
  const bal = ui.smsBal;
  const balText = !sm.token
    ? 'أدخل التوكن لعرض الرصيد'
    : ui.smsBalLoading
      ? 'جاري التحقق من الرصيد...'
      : bal && bal.ok
        ? `<b>${esc(String(bal.balance))}</b> رسالة`
        : bal && bal.error
          ? `<span style="color:var(--red)">${esc(bal.error)}</span>`
          : 'اضغط «تحديث الرصيد»';
  const stBadge = on
    ? `<span class="badge b-online">مفعّل</span>`
    : `<span class="badge b-pending">متوقف</span>`;
  return `<div class="page-center">` + head('رسائل SMS', 'إرسال رسائل التأخير والغياب لأولياء الأمور عبر مدار التقنية (تلقائياً أو يدوياً)') + `<div class="card pad" style="display:grid;gap:20px">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:16px">
      <div>
        <div style="font-weight:700;display:flex;align-items:center;gap:10px">تفعيل رسائل SMS ${stBadge}</div>
        <div class="note" style="margin:2px 0 0">${on ? 'يمكنك ضبط بيانات الربط والقوالب وتفعيل الإرسال التلقائي أدناه.' : 'رسائل SMS متوقفة — فعّلها لإدخال التوكن وضبط القوالب والإرسال التلقائي.'}</div>
      </div>
      <label class="switch"><input type="checkbox" data-act-chg="toggleSms" ${on ? 'checked' : ''}><span></span></label>
    </div>
    ${on ? `<div style="display:grid;gap:18px;border-top:1px solid var(--line);padding-top:18px">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:12px 14px;border-radius:12px;background:var(--ghost)">
        <div>
          <div style="font-size:13px;color:var(--mut)">عدد الرسائل المتبقية (الرصيد)</div>
          <div style="font-size:16px;margin-top:2px">${balText}</div>
        </div>
        <button class="btn sm ghost" data-act="refreshSmsBal" ${ui.smsBalLoading ? 'disabled' : ''}>تحديث الرصيد</button>
      </div>
      <div class="grid g2" style="gap:14px">
        <div class="fld"><label>توكن الربط (Bearer Token)</label><input type="password" data-sms="token" value="${esc(sm.token)}" placeholder="الصق التوكن من حسابك في مدار التقنية" dir="ltr" style="text-align:right"></div>
        <div class="fld"><label>اسم المرسل (Sender Name)</label><input data-sms="sender" value="${esc(sm.sender)}" placeholder="اسم المرسل المعتمد في حسابك" dir="ltr" style="text-align:right"></div>
      </div>
      <div class="fld"><label>رابط الـ API (مدار التقنية)</label><input data-sms="apiBase" value="${esc(sm.apiBase)}" placeholder="https://app.mobile.net.sa/api/v1" dir="ltr" style="text-align:right"></div>
      <div style="padding:14px;border-radius:12px;background:var(--ghost);display:grid;gap:14px">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px">
          <div>
            <b>تفعيل إرسال رسائل التأخير التلقائي</b>
            <div class="note" style="margin:2px 0 0">يرسل رسالة SMS تلقائياً لأولياء أمور الطلاب المتأخرين في الوقت المحدد يومياً.</div>
          </div>
          <label class="switch"><input type="checkbox" data-sms="autoLate" ${sm.autoLateEnabled ? 'checked' : ''}><span></span></label>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px">
          <div>
            <b>تفعيل إرسال رسائل الغياب التلقائي</b>
            <div class="note" style="margin:2px 0 0">يرسل رسالة SMS تلقائياً لأولياء أمور الطلاب الغائبين في الوقت المحدد يومياً.</div>
          </div>
          <label class="switch"><input type="checkbox" data-sms="autoAbsent" ${sm.autoAbsentEnabled ? 'checked' : ''}><span></span></label>
        </div>
        <div class="fld" style="max-width:240px">
          <label>وقت الإرسال التلقائي اليومي</label>
          <input type="time" data-sms="autoTime" value="${esc(sm.autoSendTime || '08:35')}">
          <div class="note" style="margin:4px 0 0">يُرسل مرة واحدة في أيام الدوام فقط (يتخطى الإجازات).</div>
        </div>
      </div>
      <div style="display:grid;gap:12px">
        <div class="fld">
          <label>قالب رسالة التأخير</label>
          <textarea data-sms="lateTmpl" rows="2">${esc(sm.lateTemplate)}</textarea>
          <div id="smsLateMeta" class="note" style="margin:4px 0 0">${smsSegMeta(sm.lateTemplate).html}</div>
        </div>
        <div class="fld">
          <label>قالب رسالة الغياب</label>
          <textarea data-sms="absentTmpl" rows="2">${esc(sm.absentTemplate)}</textarea>
          <div id="smsAbsentMeta" class="note" style="margin:4px 0 0">${smsSegMeta(sm.absentTemplate).html}</div>
        </div>
        <div class="note" style="margin:0;line-height:1.8"><b>المتغيرات المتاحة في القوالب:</b> <code>{الاسم}</code> (اسم الطالب) • <code>{اليوم}</code> (اسم اليوم) • <code>{التأخير}</code> (مدة التأخير) • <code>{التاريخ}</code> (تاريخ اليوم)</div>
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn" data-act="saveSms">حفظ إعدادات SMS</button>
        <button class="btn ghost" data-act="resetSmsTmpl">قوالب افتراضية (مقطع واحد)</button>
        <button class="btn ghost" data-act="testSms">إرسال رسالة تجريبية</button>
        <button class="btn ghost" data-act="sendSmsLate">إرسال رسائل التأخير اليوم</button>
        <button class="btn ghost" data-act="sendSmsAbsent">إرسال رسائل الغياب اليوم</button>
      </div>
      <hr style="border:0;border-top:1px solid var(--line);width:100%;margin:0">
      ${(() => {
        const logs = Array.isArray(db.smsLogs) ? db.smsLogs : [];
        const lf = ui.f.smsLogKind || '';
        const shown = lf ? logs.filter(x => x.kind === lf) : logs;
        const kindLbl = { late: 'تأخير', absent: 'غياب', test: 'تجريبي' };
        const kindCls = { late: 'b-late', absent: 'b-absent', test: 'b-pending' };
        return `<div style="display:grid;gap:10px">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px">
            <b>سجل الرسائل المرسلة (${shown.length})</b>
            <div style="display:flex;gap:8px;align-items:center">
              <select data-f="smsLogKind" style="padding:5px 10px;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--txt);font-size:13px">
                <option value="">كل الأنواع</option>
                <option value="late" ${lf === 'late' ? 'selected' : ''}>تأخير</option>
                <option value="absent" ${lf === 'absent' ? 'selected' : ''}>غياب</option>
                <option value="test" ${lf === 'test' ? 'selected' : ''}>تجريبي</option>
              </select>
              ${logs.length ? `<button class="btn sm danger" data-act="clearSmsLogs">مسح السجل</button>` : ''}
            </div>
          </div>
          ${shown.length
            ? `<div class="card">${table([{ h: 'الوقت' }, { h: 'النوع' }, { h: 'الطالب' }, { h: 'الجوال' }, { h: 'نص الرسالة' }, { h: 'الحالة' }], shown.slice(0, 100).map(x => `<tr><td dir="ltr" style="text-align:right;white-space:nowrap">${L.dayKey(x.ts)} ${fmtTime(x.ts, true)}</td><td><span class="badge ${kindCls[x.kind] || 'b-pending'}">${kindLbl[x.kind] || x.kind}</span></td><td><b>${esc(x.name || '-')}</b></td><td dir="ltr" style="text-align:right">${esc(x.phone || '-')}</td><td style="white-space:normal;max-width:300px">${esc(x.message || '')}</td><td>${x.status === 'ok' ? '<span class="badge b-online">تم الإرسال</span>' : x.status === 'sending' ? '<span class="badge b-pending">جاري الإرسال...</span>' : `<span class="badge b-offline" title="${esc(x.error || '')}">فشل${x.error ? ': ' + esc(x.error) : ''}</span>`}</td></tr>`))}</div>`
            : `<div class="note">لم يتم إرسال أي رسائل SMS بعد.</div>`}
        </div>`;
      })()}
    </div>` : ''}
  </div></div>`;
};

PAGES.activity = () => {
  const f = ui.f; const tp = f.ltp || '', q = f.lq || '';
  const typeLbl = { sync: 'المزامنة', tg: 'تيليجرام', edit: 'التعديلات', sys: 'النظام' };
  const typeCls = { sync: 'b-online', tg: 'b-present', edit: 'b-late', sys: 'b-pending' };
  let list = Array.isArray(db.logs) ? db.logs : [];
  if (tp) list = list.filter(x => x.type === tp);
  if (q) list = list.filter(x => L.matchQuery(x.text, q));
  return head('سجل النشاط', `آخر ${list.length} حدث مسجّل في التطبيق`) +
    `<div class="bar"><select data-f="ltp"><option value="">كل التصنيفات</option><option value="sync" ${tp === 'sync' ? 'selected' : ''}>المزامنة</option><option value="tg" ${tp === 'tg' ? 'selected' : ''}>تيليجرام</option><option value="edit" ${tp === 'edit' ? 'selected' : ''}>التعديلات</option><option value="sys" ${tp === 'sys' ? 'selected' : ''}>النظام</option></select><input data-f="lq" placeholder="بحث في السجل..." value="${esc(q)}"></div>
    <div class="card">${table([{ h: 'التاريخ والوقت' }, { h: 'التصنيف' }, { h: 'التفاصيل' }], list.slice(0, 150).map(x => `<tr><td dir="ltr" style="text-align:right">${L.dayKey(x.ts)}  ${fmtTime(x.ts, true)}</td><td><span class="badge ${typeCls[x.type] || 'b-pending'}">${typeLbl[x.type] || 'النظام'}</span></td><td style="white-space:normal">${esc(x.text)}</td></tr>`), 'لا توجد أحداث مسجّلة بعد')}</div>`;
};

PAGES.backup = () => {
  const bk = ui.backups;
  const list = (bk && Array.isArray(bk.list)) ? bk.list : [];
  const fmtSize = sz => sz > 1048576 ? (sz / 1048576).toFixed(2) + ' MB' : Math.max(1, Math.round(sz / 1024)) + ' KB';
  return `<div class="page-center">` + head('النسخ الاحتياطي', 'استعد أي نسخة تلقائية محفوظة بضغطة زر أو صدّر واسترجع من ملف خارجي', `<button class="btn" data-act="createBackupNow">+ إنشاء نسخة الآن</button><button class="btn ghost" data-act="backup">تصدير لملف خارجي</button><button class="btn ghost" data-act="restore">استرجاع ملف خارجي</button><button class="btn ghost" data-act="openBackupsDir">فتح المجلد</button>`) +
  `<div class="grid" style="gap:16px">
    <div class="card">
      <div style="padding:14px 18px;border-bottom:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px">
        <div style="font-weight:700">النسخ الاحتياطية المحفوظة في المجلد (${list.length})</div>
        <div class="note" style="margin:0">تُحفظ نسخة أمان تلقائية لبياناتك الحالية قبل أي استعادة.</div>
      </div>
      ${table([{ h: 'اسم النسخة' }, { h: 'التاريخ والوقت' }, { h: 'الطلاب', n: 1 }, { h: 'البصمات', n: 1 }, { h: 'الحجم', n: 1 }, { h: '' }],
        list.map(b => `<tr><td dir="ltr" style="text-align:right"><b>${esc(b.name)}</b></td><td dir="ltr" style="text-align:right">${L.dayKey(b.mtime)} ${fmtTime(b.mtime)}</td><td class="num">${b.students}</td><td class="num">${b.punches}</td><td class="num" dir="ltr">${fmtSize(b.size)}</td><td><button class="btn sm" data-act="restoreBackupFile" data-bname="${esc(b.name)}">استعادة</button></td></tr>`),
        'لا توجد نسخ احتياطية في المجلد بعد')}
    </div>
    <div class="card pad" style="display:grid;gap:14px">
      <div class="note" style="margin:0">يتم حفظ نسخة احتياطية تلقائية يومياً (الاحتفاظ بآخر 7 أيام) داخل مجلد <code dir="ltr">Documents\\HawazinTime\\backups</code>.</div>
      <div class="grid g2" style="gap:14px">
        <div class="card pad" style="background:var(--ghost)"><b>بيانات تجريبية</b><p class="note">لتجربة البرنامج بدون أجهزة: يضيف 40 طالباً وبصمات آخر 5 أيام.</p><button class="btn sm ghost" data-act="demo">إضافة بيانات تجريبية</button></div>
        <div class="card pad" style="background:var(--ghost)"><b>حذف البصمات والطلاب</b><p class="note">يحذف كل الطلاب والبصمات من البرنامج فقط (لا يمس الأجهزة).</p><button class="btn sm danger" data-act="wipe">حذف البيانات</button></div>
      </div>
    </div>
  </div></div>`;
};

PAGES.updates = () => {
  const u = ui.upd;
  const autoDl = !!(db.settings && db.settings.autoDownloadUpdates);
  const mb = u.assetSize ? ` (${(u.assetSize / 1048576).toFixed(1)} MB)` : '';
  let box = '';
  if (u.state === 'checking') {
    box = `<div class="note">جاري فحص التحديثات من GitHub...</div>`;
  } else if (u.state === 'uptodate') {
    box = `<div style="padding:12px 14px;border-radius:10px;background:var(--ghost);color:var(--g);font-weight:600">${u.noRelease ? 'لا توجد إصدارات منشورة بعد على GitHub — أنت على الإصدار الحالي' : 'التطبيق محدّث لأحدث إصدار'} (v${esc(u.current)})</div>`;
  } else if (u.state === 'ready') {
    box = `<div style="padding:14px;border-radius:10px;background:rgba(22,163,74,.12);border:1px solid rgba(22,163,74,.35);display:grid;gap:10px">
      <div style="font-weight:700;color:#15803d">تم تحميل التحديث v${esc(u.latest)} وهو جاهز للتثبيت الآن!</div>
      <div><button class="btn" data-act="applyReadyUpdate">إعادة تشغيل وتثبيت التحديث الآن</button></div>
    </div>`;
  } else if (u.state === 'available') {
    box = `<div style="padding:14px;border-radius:10px;background:var(--ghost);border:1px solid var(--g);display:grid;gap:10px">
      <div style="font-weight:700;color:var(--g)">يتوفر تحديث جديد: v${esc(u.latest)}${mb}</div>
      ${u.notes ? `<div class="note" style="white-space:pre-wrap">${esc(u.notes)}</div>` : ''}
      <div><button class="btn" data-act="installUpdate">تحميل وتثبيت التحديث الآن</button></div>
    </div>`;
  } else if (u.state === 'downloading') {
    box = `<div style="display:grid;gap:8px">
      <div style="font-weight:600">جاري تحميل التحديث... ${u.pct}%</div>
      <div style="height:10px;background:var(--line);border-radius:99px;overflow:hidden"><div style="height:100%;width:${u.pct}%;background:var(--g);transition:width .2s"></div></div>
      <div class="note">سيكون التحديث جاهزاً فور اكتمال التحميل.</div>
    </div>`;
  } else if (u.state === 'error') {
    box = `<div style="padding:12px 14px;border-radius:10px;background:#fde8e8;color:#991b1b">${esc(u.err)}</div>`;
  }
  return `<div class="page-center">` + head('التحديث', 'فحص وتحميل وتثبيت التحديثات الجديدة تلقائياً') + `<div class="card pad" style="display:grid;gap:16px">
    <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px">
      <div>
        <div class="note" style="margin:0">الإصدار الحالي من التطبيق</div>
        <div style="font-size:22px;font-weight:700;margin-top:4px" dir="ltr">v${esc(u.current)}</div>
      </div>
      <button class="btn" data-act="checkUpdate" ${u.state === 'checking' || u.state === 'downloading' ? 'disabled' : ''}>فحص وجود تحديثات</button>
    </div>
    <div style="display:flex;align-items:center;justify-content:space-between;gap:14px;padding:12px 14px;border-radius:12px;background:var(--ghost)">
      <div>
        <div style="font-weight:700">التحميل التلقائي للتحديثات</div>
        <div class="note" style="margin:2px 0 0">عند التفعيل يحمّل التحديث الجديد تلقائياً بالخلفية ويرسل لك إشعاراً مع زر إعادة التشغيل للتثبيت.</div>
      </div>
      <label class="switch"><input type="checkbox" data-act-chg="toggleAutoDownload" ${autoDl ? 'checked' : ''}><span></span></label>
    </div>
    ${box}
  </div></div>`;
};

PAGES.share = () => {
  const sh = ui.shareSt || { hostName: '', ips: [], peers: [], clients: [], lanEnabled: true, connectMode: { enabled: false } };
  const cm = sh.connectMode || { enabled: false };
  const lanOn = db && db.settings ? db.settings.lanShareEnabled !== false : sh.lanEnabled !== false;
  const myIp = (Array.isArray(sh.ips) && sh.ips.length) ? sh.ips[0] : '-';
  const peers = Array.isArray(sh.peers) ? sh.peers : [];
  const clients = Array.isArray(sh.clients) ? sh.clients : [];

  const peerRows = peers.map(p => {
    const isConnectedToThis = Boolean(cm.enabled && cm.token && ((p.ip && cm.hostIp === p.ip) || (cm.hostClientId && cm.hostClientId === p.clientId)));
    const stBadge = '<span class="badge b-present">متاح للاتصال</span>';
    const connBtn = isConnectedToThis
      ? `<span class="badge b-present">متصل به الآن</span>`
      : p.connectedToMe
      ? `<span class="badge b-late" title="هذا الجهاز متصل بلوحتك حالياً، لذلك لا يمكن الاتصال بلوحته في نفس الوقت">متصل بلوحتك</span>`
      : `<button class="btn sm" data-act="lanConnect" data-ip="${esc(p.ip || '')}" data-port="${esc(p.port || 47821)}" data-host="${esc(p.hostName || '')}" data-cid="${esc(p.clientId || '')}" ${ui.lanConnecting ? 'disabled' : ''}>${ui.lanConnecting === p.ip ? 'جاري الاتصال...' : 'اتصال'}</button>`;
    return `<tr><td><b>${esc(p.hostName || 'جهاز')}</b></td><td class="num" dir="ltr">${esc(p.ip || '-')}</td><td>${stBadge}</td><td>${connBtn}</td></tr>`;
  });

  const clientRows = clients.map(cl =>
    `<tr><td><b>${esc(cl.clientName || 'جهاز')}</b></td><td class="num" dir="ltr">${esc(cl.ip || '-')}</td><td><button class="btn sm danger" data-act="revokeShareClient" data-cid="${esc(cl.clientId || '')}" data-id="${esc(cl.clientId || '')}">فصل</button></td></tr>`
  );

  const activeConnBanner = (cm.enabled && cm.token) ? `<div class="card pad" style="border-inline-start:4px solid var(--ok);display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
    <div>
      <div style="font-weight:700;color:var(--ok);font-size:15.5px">متصل الآن بلوحة الجهاز: ${esc(cm.hostName || cm.hostIp)}</div>
      <div class="note" style="margin:3px 0 0">أنت تتحكم وتعرض بيانات هذا الجهاز مباشرة عبر الشبكة المحلية.</div>
    </div>
    <button class="btn sm danger" data-act="disconnectHost">فصل والعودة للوحتي</button>
  </div>` : '';

  return `<div class="page-center">` + head('مشاركة الصلاحية والسيرفر المحلي', 'اتصال مباشر بين أجهزة HawazinTime الموجودة على نفس الشبكة المحلية') +
  `<div class="grid" style="gap:16px">
    <div class="card pad" style="display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap">
      <div>
        <div style="font-weight:700;font-size:15.5px">تفعيل السيرفر المحلي ومشاركة الصلاحية</div>
        <div class="note" style="margin:4px 0 0">اسم جهازك: <b>${esc(sh.hostName || '-')}</b> — عنوان IP المحلي: <b dir="ltr">${esc(myIp)}</b></div>
      </div>
      <label class="switch"><input type="checkbox" data-act-chg="toggleLanShare" ${lanOn ? 'checked' : ''}><span></span></label>
    </div>
    ${activeConnBanner}
    <div class="card pad" style="display:grid;gap:12px">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
        <div style="font-weight:700;font-size:15px">الأجهزة الموجودة في نفس الشبكة (${peers.length})</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <input class="inp" id="lanManualIp" dir="ltr" placeholder="IP يدوي (مثال: 192.168.1.10)" style="width:210px;padding:6px 10px;font-size:13px" value="${esc(ui.lanManualIp || '')}">
          <button class="btn sm ghost" data-act="lanConnectManual" ${ui.lanConnecting ? 'disabled' : ''}>اتصال بـ IP</button>
          <button class="btn sm ghost" data-act="lanRefresh">تحديث</button>
        </div>
      </div>
      ${table([{ h: 'اسم الجهاز' }, { h: 'عنوان IP', n: 1 }, { h: 'الحالة' }, { h: '' }], peerRows, 'جاري البحث عن أجهزة HawazinTime على نفس الشبكة المحلية...')}
    </div>
    ${clients.length ? `<div class="card pad" style="display:grid;gap:12px">
      <div style="font-weight:700;font-size:15px">الأجهزة المتصلة بلوحتك (${clients.length})</div>
      ${table([{ h: 'اسم الجهاز' }, { h: 'عنوان IP', n: 1 }, { h: '' }], clientRows)}
    </div>` : ''}
  </div></div>`;
};

PAGES.about = () => {
  const lic = getLicenseInfo();
  const expStr = lic.expiresAt ? L.dayKey(lic.expiresAt) : '-';
  const badge = lic.active
    ? (lic.daysLeft <= 3 ? `<span class="badge b-late">ينتهي قريباً (${lic.daysLeft} يوم)</span>` : `<span class="badge b-online">مفعّل</span>`)
    : `<span class="badge b-offline">غير مفعّل / منتهي</span>`;
  return `<div class="page-center">` + head('حول', 'معلومات الإصدار وحالة تنشيط HawazinTime') +
  `<div class="grid" style="gap:16px">
    <div class="card pad" style="display:grid;gap:14px">
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px">
        <div>
          <div style="font-size:20px;font-weight:700">HawazinTime</div>
          <div class="note" style="margin:3px 0 0">نظام الحضور والانصراف المتكامل عبر ADMS</div>
        </div>
        <div style="font-size:20px;font-weight:700;color:var(--g)" dir="ltr">v${esc(ui.upd.current)}</div>
      </div>
      <div class="grid g3" style="gap:12px">
        <div class="card pad" style="background:var(--ghost)">
          <div class="note" style="margin:0">حالة التنشيط</div>
          <div style="margin-top:6px">${badge}</div>
        </div>
        <div class="card pad" style="background:var(--ghost)">
          <div class="note" style="margin:0">الأيام المتبقية</div>
          <div style="font-size:22px;font-weight:700;margin-top:4px;color:${lic.daysLeft <= 3 ? 'var(--red)' : 'var(--g)'}">${lic.daysLeft} يوم</div>
        </div>
        <div class="card pad" style="background:var(--ghost)">
          <div class="note" style="margin:0">تاريخ الانتهاء</div>
          <div style="font-size:16px;font-weight:700;margin-top:6px" dir="ltr">${expStr}</div>
        </div>
      </div>
    </div>

    <div class="card pad" style="display:grid;gap:12px">
      <div>
        <h3 style="margin:0">إضافة أيام / تجديد التنشيط</h3>
        <div class="note" style="margin:4px 0 0">أدخل رمز التنشيط لإضافة أيام جديدة إلى المدة الحالية (وسيتم تنبيهك تلقائياً عبر التيليجرام قبل الانتهاء بـ 3 أيام).</div>
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <input id="aboutLicInp" placeholder="أدخل رمز التنشيط" dir="ltr" style="flex:1;min-width:200px;text-align:center;font-weight:700;letter-spacing:1px">
        <button class="btn" data-act="extendLicense">تفعيل وإضافة الأيام</button>
      </div>
    </div>
  </div></div>`;
};

// ---------- العرض ----------
let lastPage = '';
function render() {
  if (!db) return;
  hideTip();
  applyTheme();
  if (ui.page !== 'dashboard') ui.editDash = false;
  if (ui.page !== 'students') ui.showAlwaysPresent = false;
  if (ui.tab !== 'home') ui.editSide = false;
  if (ui.page === 'absent' && db.settings.absenceEnabled === false) { ui.page = 'daily'; ui.tab = 'att'; }
  const act = document.activeElement; const fk = act && act.dataset && act.dataset.f; const caret = act && act.selectionStart;
  const hasUpd = ui.upd && ui.upd.state === 'available';
  $('#tabs').innerHTML = Object.entries(TABS).map(([k, t]) => `<button class="tab ${k === ui.tab ? 'on' : ''}" data-tab="${k}">${t.name}${k === 'system' && hasUpd ? '<span class="upd-dot" title="يتوفر تحديث جديد"></span>' : ''}</button>`).join('');
  if (ui.tab === 'home') {
    const hs = getHomeSide().filter(id => id !== 'absent' || db.settings.absenceEnabled !== false);
    const itemsHtml = hs.map(id => {
      const m = pageMeta(id); if (!m) return '';
      if (ui.editSide) {
        return `<div class="nav-row" draggable="true" data-sid="${id}"><span class="nav-grip" title="اسحب للترتيب">⋮⋮</span><button class="nav ${id === ui.page ? 'on' : ''}" data-go="${id}" data-home="1">${m[2]}</button>${id !== 'dashboard' ? `<button class="nav-del" data-act="delSideItem" data-sid="${id}" title="حذف">✕</button>` : ''}</div>`;
      }
      return `<button class="nav ${id === ui.page ? 'on' : ''}" data-go="${id}" data-home="1">${m[2]}</button>`;
    }).join('');
    const avail = ALL_PAGES.filter(p => !hs.includes(p[0]) && (p[0] !== 'absent' || db.settings.absenceEnabled !== false));
    const addHtml = ui.editSide && avail.length ? `<div class="side-add"><small>إضافة زر سريع:</small>${avail.map(p => `<button class="side-add-btn" data-act="addSideItem" data-sid="${p[0]}">+ ${p[2]}</button>`).join('')}</div>` : '';
    $('#side').innerHTML = `<div class="side-head"><h4>الرئيسية</h4><button class="side-edit-btn ${ui.editSide ? 'on' : ''}" data-act="toggleEditSide">${ui.editSide ? 'تم' : 'تعديل'}</button></div><div class="side-list">${itemsHtml}</div>${addHtml}`;
  } else {
    $('#side').innerHTML = `<div class="side-head"><h4>${TABS[ui.tab].name}</h4></div><div class="side-list">` + TABS[ui.tab].pages.filter(p => p[0] !== 'absent' || db.settings.absenceEnabled !== false).map(p => `<button class="nav ${p[0] === ui.page ? 'on' : ''}" data-go="${p[0]}">${p[2]}${p[0] === 'updates' && hasUpd ? '<span class="upd-dot"></span>' : ''}</button>`).join('') + `</div>`;
  }
  const mainEl = $('#main');
  mainEl.innerHTML = PAGES[ui.page]();
  if (ui.page !== lastPage) { lastPage = ui.page; mainEl.classList.remove('page-in'); void mainEl.offsetWidth; mainEl.classList.add('page-in'); }
  if (ui.page === 'settings') {
    window.api.dataDir().then(d => { const e = $('#ddir'); if (e) e.textContent = d; });
    window.api.getAutoLaunch().then(v => { if (ui.autoLaunch !== v) { ui.autoLaunch = v; render(); } });
  }
  if (ui.page === 'backup' && window.api.backupsList) {
    window.api.backupsList().then(bk => { if (JSON.stringify(ui.backups) !== JSON.stringify(bk)) { ui.backups = bk; render(); } });
  }
  if (ui.page === 'appearance') {
    const ci = $('#customColorInp');
    if (ci) ci.oninput = () => {
      db.settings.theme = Object.assign({ mode: 'light', accent: 'purple', gradient: false, fontSize: 'md', radius: 'med', density: 'cozy' }, db.settings.theme, { accent: 'custom', customColor: ci.value });
      saveLocalUiPrefs(); applyTheme(); if (!isConnectedClient()) save();
    };
  }
  if (ui.page === 'telegram') {
    window.api.tgStatus().then(st => { if (JSON.stringify(ui.tgSt) !== JSON.stringify(st)) { ui.tgSt = st; render(); } });
  }
  if (ui.page === 'sms') {
    fetchSmsBalanceAuto(false);
    const lt = $('[data-sms=lateTmpl]'), at = $('[data-sms=absentTmpl]');
    if (lt) lt.oninput = () => { const el = $('#smsLateMeta'); if (el) el.innerHTML = smsSegMeta(lt.value).html; };
    if (at) at.oninput = () => { const el = $('#smsAbsentMeta'); if (el) el.innerHTML = smsSegMeta(at.value).html; };
  }
  if ((ui.page === 'dashboard' || ui.page === 'devices' || ui.page === 'adms' || ui.page === 'cmdLog' || ui.page === 'students') && window.api.admsStatus) {
    // منع تكرار الطلب مع كل حرف بحث أو رسم سريع (حد أدنى 3 ثوانٍ بين الطلبات)
    const nowMs = Date.now();
    if (!ui._admsFetchAt || nowMs - ui._admsFetchAt > 3000) {
      ui._admsFetchAt = nowMs;
      const admsSig = o => JSON.stringify(o, (k, v) => (k === 'lastSeen' ? undefined : v));
      window.api.admsStatus().then(st => { if (admsSig(ui.admsSt) !== admsSig(st)) { ui.admsSt = st; render(); } else ui.admsSt = st; }).catch(() => {});
    }
  }
  if (ui.page === 'adms' && !ui.netInfo && window.api.netGetInfo) {
    window.api.netGetInfo().then(ni => { ui.netInfo = ni; if (ui.page === 'adms') render(); });
  }
  if (ui.page === 'share') {
    // مقارنة بدون الحقول المتغيرة كل لحظة (lastSeen) — وإلا تصير حلقة رسم لا نهائية تجمّد التطبيق
    const stableSig = o => JSON.stringify(o, (k, v) => (k === 'lastSeen' ? undefined : v));
    if (window.api.shareStatus) window.api.shareStatus().then(st => { if (stableSig(ui.shareSt) !== stableSig(st)) { ui.shareSt = st; render(); } }).catch(() => {});
  }
  const topEnd = $('.top-end');
  if (topEnd) {
    let sb = $('#topSearch');
    if (!sb) {
      sb = document.createElement('div');
      sb.id = 'topSearch'; sb.className = 'top-search';
      sb.innerHTML = `<svg class="top-search-ico" viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg><input id="qsInp" class="top-search-inp" placeholder="بحث..." autocomplete="off"><div id="qsList" class="qs-drop"></div>`;
      topEnd.prepend(sb);
      const inp = $('#qsInp');
      sb.addEventListener('click', e => { if (!e.target.closest('.qs-drop')) inp.focus(); });
      inp.addEventListener('focus', () => { ui.quickSearch = true; sb.classList.add('open'); fillQsList(); });
      inp.addEventListener('input', () => { ui.qsQuery = inp.value; ui.quickSearch = true; sb.classList.add('open'); fillQsList(); });
      inp.addEventListener('keydown', e => {
        if (e.key === 'Escape') { e.preventDefault(); A.closeQuickSearch(); }
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const items = [...document.querySelectorAll('#qsList .qs-item')];
          if (!items.length) return;
          const cur = Math.max(0, items.findIndex(x => x.classList.contains('on')));
          const next = (cur + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
          items.forEach((x, idx) => x.classList.toggle('on', idx === next));
          items[next].scrollIntoView({ block: 'nearest' });
        }
        else if (e.key === 'Enter') { const active = $('#qsList .qs-item.on') || $('#qsList .qs-item'); if (active) active.click(); }
      });
      document.addEventListener('mousedown', e => { if (ui.quickSearch && !sb.contains(e.target)) A.closeQuickSearch(); });
    }
    const cm = ui.shareSt && ui.shareSt.connectMode;
    let hp = $('#hostPill');
    if (cm && cm.enabled && cm.token) {
      if (!hp) { hp = document.createElement('button'); hp.id = 'hostPill'; hp.className = 'host-pill'; hp.dataset.go = 'share'; topEnd.prepend(hp); }
      hp.textContent = `متصل بـ ${cm.hostName || cm.hostIp}`;
    } else if (hp) hp.remove();

    let ur = $('#updReadyBtn');
    if (ui.upd && ui.upd.state === 'ready' && ui.upd.readyFile) {
      if (!ur) { ur = document.createElement('button'); ur.id = 'updReadyBtn'; ur.className = 'upd-ready-btn'; ur.dataset.act = 'applyReadyUpdate'; topEnd.prepend(ur); }
      ur.textContent = `إعادة تشغيل للتحديث v${ui.upd.latest}`;
    } else if (ur) ur.remove();

    const lkOn = db.settings.appLock && db.settings.appLock.enabled && db.settings.appLock.password;
    let lb = $('#lockBtn');
    if (lkOn && !lb) {
      lb = document.createElement('button');
      lb.id = 'lockBtn'; lb.className = 'btn light sm'; lb.dataset.act = 'lockNow'; lb.textContent = 'قفل';
      topEnd.appendChild(lb);
    } else if (!lkOn && lb) lb.remove();
  }
  renderOverlays();
  if (db.settings.lang === 'en' && window.I18N) {
    window.I18N.translateDOM($('.top'));
    window.I18N.translateDOM($('#side'));
    window.I18N.translateDOM($('#main'));
    const lk = $('#lockScreen'); if (lk) window.I18N.translateDOM(lk);
  }
  if (fk) { const e = document.querySelector(`[data-f="${fk}"]`); if (e) { e.focus(); try { e.setSelectionRange(caret, caret); } catch {} } }
}

function loadLocalUiPrefs() {
  try { return JSON.parse(localStorage.getItem('hawazin_local_ui') || 'null'); } catch { return null; }
}
function saveLocalUiPrefs() {
  if (!db || !db.settings) return;
  try {
    localStorage.setItem('hawazin_local_ui', JSON.stringify({
      theme: db.settings.theme,
      lang: db.settings.lang,
      dashLayout: db.settings.dashLayout,
      homeSide: db.settings.homeSide,
      appLock: db.settings.appLock,
      timeFormat: db.settings.timeFormat,
      perfMode: db.settings.perfMode === true,
      minimizeToTray: db.settings.minimizeToTray !== false,
      desktopNotif: db.settings.desktopNotif !== false,
      autoDownloadUpdates: db.settings.autoDownloadUpdates === true,
      lanShareEnabled: db.settings.lanShareEnabled !== false
    }));
  } catch {}
}
function applyLocalUiPrefsToDb() {
  if (!db || !db.settings) return;
  const p = loadLocalUiPrefs();
  if (p && typeof p.perfMode === 'boolean') db.settings.perfMode = p.perfMode;
  if (isConnectedClient()) {
    db.settings.theme = (p && p.theme) ? Object.assign({ mode: 'light', accent: 'purple', gradient: false, fontSize: 'md', radius: 'med', density: 'cozy' }, p.theme) : { mode: 'light', accent: 'purple', gradient: false, fontSize: 'md', radius: 'med', density: 'cozy' };
    db.settings.lang = (p && p.lang) || 'ar';
    if (p && Array.isArray(p.dashLayout)) db.settings.dashLayout = p.dashLayout;
    if (p && Array.isArray(p.homeSide)) db.settings.homeSide = p.homeSide;
    db.settings.appLock = (p && p.appLock) ? p.appLock : { enabled: false, password: '', autoLockEnabled: false, autoLockMin: 10 };
    db.settings.timeFormat = (p && p.timeFormat) || '12';
    db.settings.minimizeToTray = p ? (p.minimizeToTray !== false) : true;
    db.settings.desktopNotif = p ? (p.desktopNotif !== false) : true;
    db.settings.autoDownloadUpdates = p ? (p.autoDownloadUpdates === true) : false;
    db.settings.lanShareEnabled = p ? (p.lanShareEnabled !== false) : true;
  }
}

function isConnectedClient() {
  return Boolean(ui.shareSt && ui.shareSt.connectMode && ui.shareSt.connectMode.enabled && ui.shareSt.connectMode.token);
}

function renderOverlays() {
  let vlk = $('#versionLockScreen');
  if (ui.versionLock) {
    if (!vlk) {
      vlk = document.createElement('div');
      vlk.id = 'versionLockScreen'; vlk.className = 'lock-wrap';
      vlk.style.zIndex = '10000';
      document.body.appendChild(vlk);
    }
    const u = ui.upd;
    const progHtml = u.state === 'downloading'
      ? `<div style="width:100%;display:grid;gap:6px"><div style="font-weight:700;color:var(--g)">جاري تحميل التحديث... ${u.pct}%</div><div style="height:8px;background:var(--line);border-radius:99px;overflow:hidden"><div style="height:100%;width:${u.pct}%;background:var(--g);transition:width .2s"></div></div></div>`
      : u.state === 'checking'
      ? `<div class="note" style="margin:0">جاري فحص التحديث...</div>`
      : (u.state === 'error' ? `<div class="lock-err">${esc(u.err)}</div>` : '');
    vlk.innerHTML = `<div class="lock-card" style="max-width:440px">
      <div class="lock-logo"><img src="logo.png" alt=""></div>
      <h2 style="margin:0;color:var(--red)">إصدار التطبيق مختلف عن الجهاز الرئيسي</h2>
      <div class="note" style="margin:0;line-height:1.8">تم إيقاف الاتصال مؤقتاً لحماية البيانات.<br>إصدار هذا الجهاز: <b dir="ltr">v${esc(ui.versionLock.clientVersion || ui.upd.current)}</b><br>إصدار الجهاز الرئيسي: <b dir="ltr">v${esc(ui.versionLock.hostVersion || '-')}</b></div>
      ${progHtml}
      <button class="btn" data-act="updateFromVersionLock" ${u.state === 'downloading' || u.state === 'checking' ? 'disabled' : ''}>تحديث التطبيق الآن</button>
      <button class="btn ghost" data-act="recheckHostVersion">إعادة فحص المضيف</button>
      <button class="btn ghost" data-act="disconnectHost">فصل والعودة للوضع المستقل</button>
    </div>`;
    return;
  } else if (vlk) vlk.remove();

  let holk = $('#hostOfflineScreen');
  if (ui.hostOffline && isConnectedClient()) {
    const cm = (ui.shareSt && ui.shareSt.connectMode) || {};
    if (!holk) {
      holk = document.createElement('div');
      holk.id = 'hostOfflineScreen'; holk.className = 'lock-wrap';
      holk.style.zIndex = '9998';
      document.body.appendChild(holk);
    }
    holk.innerHTML = `<div class="lock-card" style="max-width:440px">
      <div class="lock-logo"><img src="logo.png" alt=""></div>
      <h2 style="margin:0;color:var(--red)">الجهاز الرئيسي غير متصل</h2>
      <div class="note" style="margin:0;line-height:1.8">تعذر الاتصال بالجهاز الرئيسي <b>${esc(cm.hostName || cm.hostIp || '')}</b> <span dir="ltr">(${esc(cm.hostIp || '')})</span>.<br>تأكد من تشغيل البرنامج على الجهاز الرئيسي ثم أعد المحاولة.</div>
      <button class="btn" data-act="retryHostConnect">المحاولة مرة أخرى</button>
      <button class="btn ghost" data-act="disconnectHost">الانتقال إلى الوضع المستقل</button>
    </div>`;
    return;
  } else if (holk) holk.remove();

  const lic = getLicenseInfo();
  const allowed = lic.active || isConnectedClient();
  let actScr = $('#activationScreen');
  if (!allowed) {
    const cf = ui.connectFlow;
    const sh = ui.shareSt || { peers: [] };
    if (!actScr) {
      actScr = document.createElement('div');
      actScr.id = 'activationScreen'; actScr.className = 'lock-wrap';
      actScr.style.zIndex = '9999';
      document.body.appendChild(actScr);
    }
    if (cf.open) {
      if ((cf.step === 'pin' || cf.step === 'password') && actScr.querySelector('#sharePinInp')) {
        const er = actScr.querySelector('.lock-err');
        if (er) er.textContent = cf.err || '';
        return;
      }
      if (cf.step === 'pick' && document.activeElement && document.activeElement.id === 'manualHostIp') {
        return;
      }
      let inner = '';
      if (cf.step === 'waiting') {
        inner = `<div style="font-weight:700;color:var(--g)">بانتظار قبول الطلب من الجهاز الرئيسي (${esc(cf.hostName || cf.hostIp)})...</div>
          <div class="note" style="margin:0">افتح «مشاركة الصلاحية» في الجهاز الرئيسي واضغط «قبول» ليظهر لك رمز الاقتران.</div>
          <button class="btn ghost" data-act="cancelConnectFlow">إلغاء الطلب</button>`;
      } else if (cf.step === 'pin' || cf.step === 'password') {
        inner = `<div style="font-weight:700;color:var(--g)">${cf.step === 'password' ? `أدخل كلمة مرور الاتصال بالجهاز الرئيسي (${esc(cf.hostName || cf.hostIp)})` : `أدخل رمز الاقتران الظاهر على الجهاز الرئيسي (${esc(cf.hostName || cf.hostIp)})`}</div>
          <input type="${cf.step === 'password' ? 'password' : 'text'}" id="sharePinInp" placeholder="${cf.step === 'password' ? 'كلمة مرور الاتصال' : 'الرمز المكون من 6 أرقام'}" dir="ltr" style="text-align:center;font-size:18px;font-weight:700;letter-spacing:${cf.step === 'password' ? '1px' : '4px'}">
          <div class="lock-err">${esc(cf.err || '')}</div>
          <button class="btn" data-act="submitSharePin">تأكيد الاتصال</button>
          <button class="btn ghost" data-act="cancelConnectFlow">رجوع</button>`;
      } else {
        const savedList = ((sh.connectMode && sh.connectMode.savedHosts) || []).map(h => `<div style="display:flex;align-items:center;justify-content:space-between;padding:8px 12px;border:1px solid var(--g);background:var(--ghost);border-radius:10px;gap:8px;text-align:right">
          <div><b>${esc(h.hostName || h.hostIp)}</b><div class="note" dir="ltr" style="margin:0">${esc(h.hostIp)} (مقترن سابقاً)</div></div>
          <button class="btn sm" data-act="reconnectSavedHost" data-ip="${esc(h.hostIp)}">اتصال مباشر</button>
        </div>`).join('');
        const peerBtns = (sh.peers || []).map(p => `<div style="display:flex;align-items:center;justify-content:space-between;padding:8px 12px;border:1px solid var(--line);border-radius:10px;gap:8px;text-align:right">
          <div><b>${esc(p.hostName)}</b><div class="note" dir="ltr" style="margin:0">${esc(p.ip)}</div></div>
          <button class="btn sm" data-act="reqConnectPeer" data-ip="${esc(p.ip)}" data-port="${p.port || 47821}">اتصال</button>
        </div>`).join('');
        inner = `<div style="display:grid;gap:8px;width:100%;max-height:190px;overflow:auto">${savedList}${peerBtns || (!savedList ? '<div class="note" style="margin:0">جاري البحث عن أجهزة رئيسية على نفس الشبكة...</div>' : '')}</div>
          <div style="display:flex;gap:6px;width:100%">
            <input type="text" id="manualHostIp" placeholder="أو أدخل IP الجهاز الرئيسي" dir="ltr" style="flex:1;text-align:center">
            <button class="btn sm" data-act="reqConnectManual">اتصال</button>
          </div>
          <div class="lock-err">${esc(cf.err || '')}</div>
          <button class="btn ghost" data-act="closeConnectOverlay">العودة لشاشة التنشيط</button>`;
      }
      actScr.innerHTML = `<div class="lock-card" style="max-width:440px">
        <div class="lock-logo"><img src="logo.png" alt=""></div>
        <h2 style="margin:0">وضع الاتصال (بدون تنشيط)</h2>
        <div class="note" style="margin:0">اتصل بلوحة HawazinTime رئيسية على نفس الشبكة</div>
        ${inner}
      </div>`;
      if (cf.step === 'pin') setTimeout(() => { const p = $('#sharePinInp'); if (p) p.focus(); }, 60);
    } else if (!actScr.querySelector('#actInp')) {
      actScr.innerHTML = `<div class="lock-card">
        <div class="lock-logo"><img src="logo.png" alt=""></div>
        <h2 style="margin:0">${lic.expired ? 'انتهت صلاحية تنشيط HawazinTime' : 'تنشيط HawazinTime'}</h2>
        <div class="note" style="margin:0">${lic.expired ? 'انتهت مدة التنشيط السابقة، أدخل رمز تنشيط جديد للمتابعة' : 'أدخل رمز التنشيط لتفعيل النظام'}</div>
        <input type="text" id="actInp" placeholder="أدخل رمز التنشيط" dir="ltr" style="text-align:center;font-size:17px;font-weight:700;letter-spacing:1.5px">
        <div class="lock-err" id="actErr"></div>
        <button class="btn" data-act="activateApp">تنشيط التطبيق</button>
        <button class="btn ghost" data-act="openConnectOverlay">الاتصال بجهاز رئيسي على الشبكة (بدون تنشيط)</button>
      </div>`;
      setTimeout(() => { const inp = $('#actInp'); if (inp) inp.focus(); }, 60);
    }
    return;
  } else if (actScr) actScr.remove();

  let lk = $('#lockScreen');
  if (ui.locked) {
    if (!lk) {
      lk = document.createElement('div');
      lk.id = 'lockScreen'; lk.className = 'lock-wrap';
      lk.innerHTML = `<div class="lock-card">
        <div class="lock-logo"><img src="logo.png" alt=""></div>
        <h2 style="margin:0">HawazinTime مقفل</h2>
        <div class="note" style="margin:0">أدخل كلمة المرور للمتابعة</div>
        <input type="password" id="lockInp" placeholder="كلمة المرور" style="text-align:center;font-size:16px">
        <div class="lock-err" id="lockErr"></div>
        <button class="btn" data-act="unlockApp">فتح التطبيق</button>
      </div>`;
      document.body.appendChild(lk);
      setTimeout(() => { const inp = $('#lockInp'); if (inp) inp.focus(); }, 60);
    }
  } else if (lk) lk.remove();

  let lv = $('#liveOverlay');
  if (ui.liveMode && !ui.locked) {
    const ab = db.settings.absenceEnabled !== false;
    const t = todayStr();
    const rows = L.buildReport(db, t, t, { includeOffDayPunches: true }); const sm = L.summarize(rows);
    const tot = db.students.length; const att = sm.present + sm.late;
    const pct = tot ? Math.round((att / tot) * 1000) / 10 : 0;
    const studentById = new Map(db.students.map(s => [String(s.id), s]));
    const devById = new Map(db.devices.map(d => [d.id, d]));
    const feed = db.punches.slice().sort((a, b) => b[1] - a[1]).slice(0, 12).map(p => {
      const s = studentById.get(String(p[0]));
      const dv = devById.get(p[2]);
      return `<div class="live-item"><div class="av">${esc(String(s ? s.name : p[0]).trim().charAt(0))}</div><div><b>${esc(s ? s.name : p[0])}</b><div class="note" style="margin:2px 0 0">${esc(p[0])} — ${s ? esc(deptName(s.dept)) : '-'} — جهاز ${esc(dv ? dv.name : '-')}</div></div><div class="t">${fmt12(p[1])}</div></div>`;
    }).join('');
    if (!lv) { lv = document.createElement('div'); lv.id = 'liveOverlay'; lv.className = 'live-wrap'; document.body.appendChild(lv); }
    lv.innerHTML = `<div class="live-top">
      <div class="brand"><b>Hawazin</b><span class="brand-t">Time</span><img class="brand-logo" src="logo.png" alt=""></div>
      <div style="display:flex;align-items:center;gap:14px">
        <span class="clock" id="liveClock">${$('#clock') ? $('#clock').textContent : ''}</span>
        <button class="btn light sm" data-act="closeLive">خروج (ESC)</button>
      </div>
    </div>
    <div class="live-body">
      <div class="live-kpis">
        <div class="live-kpi"><b>${tot}</b><span>إجمالي الطلاب</span></div>
        <div class="live-kpi green"><b>${att} <small style="font-size:20px;color:var(--ok)">(${pct}%)</small></b><span>حضروا اليوم</span></div>
        <div class="live-kpi amb"><b>${sm.late}</b><span>متأخرون</span></div>
        ${ab ? `<div class="live-kpi red"><b>${sm.absent}</b><span>غائبون</span></div>` : ''}
      </div>
      <div class="live-feed-card">
        <h3 style="margin:0 0 14px;color:var(--g);font-size:18px">آخر البصمات المباشرة — ${DAYS[new Date().getDay()]} ${t}</h3>
        <div class="live-feed-list">${feed || '<div class="empty">بانتظار البصمات...</div>'}</div>
      </div>
    </div>`;
  } else if (lv) lv.remove();
}

// ---------- الأحداث ----------
const A = {
  more: () => { ui.limit += 150; render(); },
  print: () => window.print(),
  addDevice: () => deviceForm(null),
  editDevice: el => deviceForm(db.devices.find(d => d.id === el.dataset.id)),
  delDevice: el => modal('حذف الجهاز', 'هل تريد حذف هذا الجهاز من البرنامج؟ (لن تُحذف البصمات المحفوظة)', () => { db.devices = db.devices.filter(d => d.id !== el.dataset.id); save(); render(); }, 'حذف'),
  probeDevice: async el => {
    const d = db.devices.find(x => x.id === el.dataset.id); if (!d) return;
    toast(`جاري فحص الجهاز ${d.name}...`, 'ok');
    const r = await window.api.admsProbeDevice({ sn: d.sn || '', ip: d.ip || '', port: d.port || 4370 });
    ui.admsSt = await window.api.admsStatus();
    toast((r && r.message) || 'تم فحص الجهاز', r && r.ok ? 'ok' : 'err');
    render();
  },
  restartDevice: el => {
    const d = db.devices.find(x => x.id === el.dataset.id); if (!d) return;
    if (!d.sn) return toast('الجهاز لا يملك رقم تسلسلي (SN)', 'err');
    modal('إعادة تشغيل الجهاز', `هل تريد إعادة تشغيل جهاز البصمة ${esc(d.name)} عن بُعد عبر ADMS؟`, async () => {
      const r = await window.api.admsReboot(d.sn);
      toast(r.ok ? `تم إرسال أمر إعادة التشغيل للجهاز ${d.name}` : `تعذر إرسال أمر إعادة التشغيل`, r.ok ? 'ok' : 'err');
      if (r.ok) { addLog('sync', `إعادة تشغيل جهاز البصمة ${d.name}`); save(); }
    }, 'إعادة تشغيل');
  },
  admsPushToDevices: () => pickDevicesModal('مزامنة للأجهزة (رفع البيانات)', 'سيتم رفع بيانات وصور وبصمات جميع الطلاب إلى الأجهزة المختارة عبر ADMS.', 'رفع للأجهزة', async sns => {
    const r = await window.api.admsPushToDevices({ sns });
    if (!r.ok) return toast('لا توجد أجهزة متصلة بسيرفر ADMS حالياً', 'err');
    ui.admsTransfer = { active: true, mode: 'push', total: r.queued || 1, remaining: r.queued || 0, startedAt: Date.now() };
    ui.admsSt = await window.api.admsStatus();
    toast(`بدأت المزامنة إلى ${r.count} جهاز عبر ADMS (${r.queued} أمر)`, 'ok');
    addLog('sync', `ADMS: مزامنة البيانات للأجهزة (${r.count} جهاز، ${r.queued} أمر)`);
    save(); render();
  }),
  admsPullFromDevices: () => pickDevicesModal('مزامنة من الأجهزة (سحب البيانات)', 'سيتم طلب سحب الطلاب والصور وقوالب البصمات من الأجهزة المختارة عبر ADMS.', 'سحب من الأجهزة', async sns => {
    const r = await window.api.admsPullFromDevices({ sns });
    if (!r.ok) return toast('لا توجد أجهزة متصلة بسيرفر ADMS حالياً', 'err');
    ui.admsTransfer = { active: true, mode: 'pull', total: r.queued || 1, remaining: r.queued || 0, startedAt: Date.now() };
    ui.admsSt = await window.api.admsStatus();
    toast(`تم طلب سحب الطلاب والصور والبصمات من ${r.count} جهاز عبر ADMS`, 'ok');
    addLog('sync', `ADMS: طلب سحب الطلاب والصور والبصمات من ${r.count} جهاز`);
    save(); render();
  }),
  admsCancelCmd: async el => {
    const r = await window.api.admsCancelCmd(el.dataset.cid);
    if (r && r.ok) { toast('تم إيقاف الأمر', 'ok'); ui.admsSt = await window.api.admsStatus(); render(); }
  },
  admsCancelAll: async () => {
    const r = await window.api.admsCancelAll({});
    ui.admsTransfer.active = false;
    ui.admsSt = await window.api.admsStatus();
    toast(`تم إيقاف ${r.cancelled || 0} أمر معلق`, 'ok');
    render();
  },
  refreshNetInfo: async () => {
    ui.netInfo = null; render();
    ui.netInfo = await window.api.netGetInfo();
    render();
  },
  setStaticIp: async () => {
    const ni = ui.netInfo; if (!ni || !ni.ok) return;
    modal('تثبيت عنوان IP ثابت', `سيتم تثبيت العنوان <b dir="ltr">${esc(ni.ip)}</b> على محول الشبكة <b>${esc(ni.adapter)}</b> (سيطلب ويندوز موافقة المسؤول). هل تريد المتابعة؟`, async () => {
      const r = await window.api.netSetStaticIp(ni);
      toast(r.ok ? `تم تثبيت عنوان IP (${ni.ip}) بنجاح` : (r.error || 'تعذر التثبيت'), r.ok ? 'ok' : 'err');
      ui.netInfo = await window.api.netGetInfo();
      render();
    }, 'نعم، ثبّت IP');
  },
  setDhcpIp: async () => {
    const ni = ui.netInfo; if (!ni || !ni.ok) return;
    const r = await window.api.netSetDhcp({ adapter: ni.adapter });
    toast(r.ok ? 'تم إرجاع إعدادات الشبكة إلى تلقائي (DHCP)' : (r.error || 'تعذر التغيير'), r.ok ? 'ok' : 'err');
    ui.netInfo = await window.api.netGetInfo();
    render();
  },
  activateApp: () => {
    const inp = $('#actInp'), err = $('#actErr');
    const code = inp ? inp.value.trim() : '';
    const days = parseActivationCode(code);
    if (!days) {
      if (err) err.textContent = 'رمز التنشيط غير صحيح';
      if (inp) { inp.focus(); inp.select(); }
      return;
    }
    const now = Date.now();
    db.settings.license = { activatedAt: now, expiresAt: now + days * 86400000, lastCode: code.toUpperCase(), lastWarnDate: '' };
    addLog('sys', `تم تنشيط التطبيق لمدة ${days} يوم`);
    save(); render();
    toast(`تم تنشيط HawazinTime بنجاح لمدة ${days} يوم`, 'ok');
  },
  extendLicense: () => {
    const inp = $('#aboutLicInp');
    const code = inp ? inp.value.trim() : '';
    const days = parseActivationCode(code);
    if (!days) return toast('رمز التنشيط غير صحيح', 'err');
    const cur = db.settings.license && db.settings.license.expiresAt ? db.settings.license.expiresAt : 0;
    const base = Math.max(Date.now(), cur);
    db.settings.license = { activatedAt: (db.settings.license && db.settings.license.activatedAt) || Date.now(), expiresAt: base + days * 86400000, lastCode: code.toUpperCase(), lastWarnDate: '' };
    addLog('sys', `تمت إضافة ${days} يوم لصلاحية التنشيط`);
    save(); render();
    toast(`تمت إضافة ${days} يوم بنجاح`, 'ok');
  },
  toggleConnectMode: async el => {
    const en = !!el.checked;
    await window.api.shareSetConnectMode(en);
    ui.shareSt = await window.api.shareStatus();
    ui.connectFlow = { open: false, step: 'pick', hostIp: '', hostName: '', err: '' };
    if (!en) {
      const localDb = await window.api.load();
      if (localDb && !localDb._remoteOffline && !localDb._versionMismatch && !localDb._unauthorized) applyLoadedDb(localDb, true);
    }
    toast(en ? 'تم تفعيل وضع الاتصال — اختر الجهاز الرئيسي للاتصال' : 'تم العودة للوضع الرئيسي المستقل', 'ok');
    render();
  },
  openConnectOverlay: async () => {
    ui.connectFlow = { open: true, step: 'pick', hostIp: '', hostName: '', err: '' };
    if (window.api.shareStatus) ui.shareSt = await window.api.shareStatus();
    renderOverlays();
  },
  closeConnectOverlay: () => {
    ui.connectFlow = { open: false, step: 'pick', hostIp: '', hostName: '', err: '' };
    const actScr = $('#activationScreen'); if (actScr) actScr.remove();
    renderOverlays();
  },
  reqConnectPeer: async el => {
    const ip = el.dataset.ip, port = Number(el.dataset.port) || 47821;
    if (!window.api.shareRequestConnect && window.api.shareLanConnect) {
      await A.lanConnect({ dataset: { ip, port: String(port), host: el.dataset.host || ip, cid: el.dataset.cid || '' } });
      ui.connectFlow = { open: false, step: 'pick', hostIp: '', hostName: '', err: '' };
      renderOverlays();
      return;
    }
    el.disabled = true;
    ui.connectFlow.err = '';
    toast('جاري إرسال طلب الاتصال...', 'ok');
    const r = await window.api.shareRequestConnect(ip, port);
    el.disabled = false;
    if (!r || !r.ok) {
      ui.connectFlow.err = (r && r.error) || 'تعذر الاتصال';
      toast(ui.connectFlow.err, 'err');
      render();
      return;
    }
    ui.connectFlow = { open: true, step: r.status === 'password_required' ? 'password' : 'waiting', hostIp: ip, hostName: r.hostName || ip, err: '' };
    ui.shareSt = await window.api.shareStatus();
    render();
  },
  reqConnectManual: async () => {
    const inp = $('#manualHostIp');
    const ip = inp ? inp.value.trim() : '';
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) { ui.connectFlow.err = 'أدخل عنوان IP صحيح مثل 192.168.0.100'; render(); return; }
    ui.connectFlow.err = '';
    if (!window.api.shareRequestConnect && window.api.shareLanConnect) {
      await A.lanConnect({ dataset: { ip, port: '47821', host: ip, cid: '' } });
      ui.connectFlow = { open: false, step: 'pick', hostIp: '', hostName: '', err: '' };
      renderOverlays();
      return;
    }
    const r = await window.api.shareRequestConnect(ip, 47821);
    if (!r || !r.ok) { ui.connectFlow.err = (r && r.error) || 'تعذر الاتصال'; render(); return; }
    ui.connectFlow = { open: ui.connectFlow.open, step: r.status === 'password_required' ? 'password' : 'waiting', hostIp: ip, hostName: r.hostName || ip, err: '' };
    ui.shareSt = await window.api.shareStatus();
    render();
  },
  toggleSharePassOnly: async el => {
    const cur = Object.assign({ passwordOnly: false, password: 'HA20ZN30' }, db.settings.shareAuth);
    cur.passwordOnly = !!el.checked;
    db.settings.shareAuth = cur;
    await window.api.save(db);
    toast(cur.passwordOnly ? 'تم تفعيل الاتصال المباشر بكلمة المرور' : 'تم العودة لنظام قبول الطلب + رمز الاقتران', 'ok');
    render();
  },
  saveShareAuthPass: async () => {
    const inp = $('#shareAuthPassInp');
    const pass = (inp ? inp.value : '').trim();
    if (!pass) return toast('أدخل كلمة مرور صالحة', 'err');
    db.settings.shareAuth = Object.assign({ passwordOnly: false, password: 'HA20ZN30' }, db.settings.shareAuth, { password: pass });
    await window.api.save(db);
    toast('تم حفظ كلمة مرور الاتصال', 'ok');
    render();
  },
  cancelConnectFlow: async () => {
    ui.connectFlow = { open: ui.connectFlow.open, step: 'pick', hostIp: '', hostName: '', err: '' };
    render();
  },
  submitSharePin: async () => {
    if (!window.api.shareVerifyPin) return;
    const inp = $('#sharePinInp');
    const pin = inp ? inp.value.trim() : '';
    if (!pin) { ui.connectFlow.err = 'أدخل الرمز'; render(); return; }
    const r = await window.api.shareVerifyPin(pin);
    if (!r || !r.ok) { ui.connectFlow.err = (r && r.error) || 'الرمز غير صحيح'; render(); return; }
    ui.shareSt = await window.api.shareStatus();
    ui.connectFlow = { open: false, step: 'pick', hostIp: '', hostName: '', err: '' };
    const fresh = await window.api.load();
    if (fresh && !fresh._remoteOffline && !fresh._versionMismatch && !fresh._unauthorized) applyLoadedDb(fresh, true);
    toast('تم الاتصال بالجهاز الرئيسي بنجاح!', 'ok');
    render();
  },
  disconnectHost: async () => {
    ui.versionLock = null;
    ui.hostOffline = false;
    await window.api.shareSetConnectMode(false);
    ui.shareSt = await window.api.shareStatus();
    const localDb = await window.api.load();
    if (localDb && !localDb._remoteOffline && !localDb._versionMismatch && !localDb._unauthorized) applyLoadedDb(localDb, true);
    try { if (window.api.admsStatus) ui.admsSt = await window.api.admsStatus(); } catch {}
    toast('تم الانتقال إلى الوضع المستقل', 'ok');
    render();
  },
  retryHostConnect: async () => {
    const r = await window.api.shareRecheckHost();
    if (!r || !r.ok) return toast((r && r.error) || 'الجهاز الرئيسي ما زال غير متصل', 'err');
    if (!r.match) {
      ui.hostOffline = false;
      ui.versionLock = { hostVersion: r.hostVersion, clientVersion: r.clientVersion };
      return renderOverlays();
    }
    let fresh = await window.api.load();
    if (!fresh || fresh._remoteOffline || fresh._versionMismatch || fresh._unauthorized) {
      await new Promise(res => setTimeout(res, 700));
      fresh = await window.api.load();
    }
    if (fresh && !fresh._remoteOffline && !fresh._versionMismatch && !fresh._unauthorized) {
      ui.hostOffline = false;
      ui.versionLock = null;
      applyLoadedDb(fresh, true);
      try { ui.shareSt = await window.api.shareStatus(); } catch {}
      try { if (window.api.admsStatus) ui.admsSt = await window.api.admsStatus(); } catch {}
      toast('تمت استعادة الاتصال والمزامنة الكاملة مع الجهاز الرئيسي!', 'ok');
      renderOverlays();
      render();
    } else {
      toast('تعذر سحب البيانات من الجهاز الرئيسي — حاول مرة أخرى بعد ثوانٍ', 'err');
    }
  },
  updateFromVersionLock: async () => {
    ui.upd.state = 'checking'; ui.upd.err = ''; renderOverlays();
    const r = await window.api.checkUpdate();
    if (!r || !r.ok) { ui.upd.state = 'error'; ui.upd.err = (r && r.error) || 'تعذر الفحص'; return renderOverlays(); }
    if (!r.hasUpdate || !r.downloadUrl) { ui.upd.state = 'error'; ui.upd.err = 'أنت على أحدث إصدار — قد يحتاج الجهاز الرئيسي للتحديث ثم اضغط «إعادة فحص المضيف»'; return renderOverlays(); }
    ui.upd.state = 'downloading'; ui.upd.pct = 0; renderOverlays();
    const ins = await window.api.installUpdate(r.downloadUrl);
    if (!ins || !ins.ok) { ui.upd.state = 'error'; ui.upd.err = (ins && ins.error) || 'فشل تحميل التحديث'; renderOverlays(); }
  },
  recheckHostVersion: async () => {
    const r = await window.api.shareRecheckHost();
    if (!r || !r.ok) return toast((r && r.error) || 'تعذر الوصول للجهاز الرئيسي', 'err');
    if (r.match) {
      let fresh = await window.api.load();
      if (!fresh || fresh._remoteOffline || fresh._versionMismatch || fresh._unauthorized) {
        await new Promise(res => setTimeout(res, 700));
        fresh = await window.api.load();
      }
      if (!fresh || fresh._remoteOffline || fresh._versionMismatch || fresh._unauthorized) {
        toast('الإصدار متطابق لكن الجهاز الرئيسي ما زال يجهّز البيانات — اضغط إعادة الفحص مرة أخرى بعد ثوانٍ', 'err');
        return;
      }
      ui.versionLock = null;
      ui.hostOffline = false;
      applyLoadedDb(fresh, true);
      try { ui.shareSt = await window.api.shareStatus(); } catch {}
      try { if (window.api.admsStatus) ui.admsSt = await window.api.admsStatus(); } catch {}
      toast(`تم التحقق والمزامنة الكاملة (v${r.hostVersion})!`, 'ok');
      renderOverlays();
      render();
    } else {
      ui.versionLock = { hostVersion: r.hostVersion, clientVersion: r.clientVersion };
      toast(`ما زال إصدار الجهاز الرئيسي مختلفاً (v${r.hostVersion})`, 'err');
      renderOverlays();
    }
  },
  reconnectSavedHost: async el => {
    const ip = el.dataset.ip;
    const r = await window.api.shareReconnectSaved(ip);
    ui.shareSt = await window.api.shareStatus();
    if (r && r.ok) {
      ui.connectFlow = { open: false, step: 'pick', hostIp: '', hostName: '', err: '' };
      const fresh = await window.api.load();
      if (fresh && !fresh._remoteOffline && !fresh._versionMismatch && !fresh._unauthorized) {
        applyLoadedDb(fresh, true);
        try { if (window.api.admsStatus) ui.admsSt = await window.api.admsStatus(); } catch {}
      }
      toast('تم الاتصال المباشر بالجهاز الرئيسي بنجاح!', 'ok');
      render();
    } else if (r && r.versionMismatch) {
      renderOverlays();
    } else {
      toast((r && r.error) || 'تعذر الاتصال المباشر', 'err');
      render();
    }
  },
  forgetSavedHost: async el => {
    await window.api.shareForgetSaved(el.dataset.ip);
    ui.shareSt = await window.api.shareStatus();
    toast('تمت إزالة الجهاز من القائمة المحفوظة', 'ok');
    render();
  },
  acceptShareReq: async el => {
    const r = await window.api.shareAcceptReq(el.dataset.cid);
    if (r && r.ok) {
      ui.shareSt = await window.api.shareStatus();
      toast(`تم قبول الطلب — رمز الاقتران: ${r.pin}`, 'ok');
      render();
    }
  },
  rejectShareReq: async el => {
    await window.api.shareRejectReq(el.dataset.cid);
    ui.shareSt = await window.api.shareStatus();
    toast('تم رفض/إلغاء الطلب', 'ok');
    render();
  },
  revokeShareClient: el => modal('إلغاء الصلاحية', 'هل تريد سحب الصلاحية وفصل هذا الجهاز فوراً؟', async () => {
    await window.api.shareRevokeClient(el.dataset.cid || el.dataset.id || '');
    ui.shareSt = await window.api.shareStatus();
    toast('تم إلغاء صلاحية الجهاز وفصله', 'ok');
    render();
  }, 'نعم، إلغاء الصلاحية'),
  clearDeptSel: () => { ui.deptSel.clear(); updateDeptBulkBar(); },
  bulkDelDept: () => {
    const ids = [...ui.deptSel];
    if (!ids.length) return;
    if (ids.length >= db.departments.length) return toast('يجب أن يبقى قسم واحد على الأقل', 'err');
    modal('حذف الأقسام المحددة', `سيتم حذف ${ids.length} قسم ونقل طلابها إلى أول قسم متبقٍّ. هل أنت متأكد؟`, () => {
      const idSet = new Set(ids);
      db.departments = db.departments.filter(d => !idSet.has(d.id));
      const fallback = db.departments[0] ? db.departments[0].id : '';
      db.students.forEach(s => { if (idSet.has(s.dept)) s.dept = fallback; });
      ui.deptSel.clear();
      save(); render();
      toast(`تم حذف ${ids.length} قسم`, 'ok');
    }, 'نعم، احذف');
  },
  toggleAdms: async el => {
    db.settings.adms = Object.assign({ enabled: true, port: 80, autoPush: true }, db.settings.adms, { enabled: !!el.checked });
    await window.api.save(db);
    ui.admsSt = await window.api.admsRestart();
    toast(db.settings.adms.enabled ? 'تم تشغيل سيرفر ADMS' : 'تم إيقاف سيرفر ADMS', 'ok');
    render();
  },
  toggleAdmsAutoPush: async el => {
    db.settings.adms = Object.assign({ enabled: true, port: 80, autoPush: true }, db.settings.adms, { autoPush: !!el.checked });
    await window.api.save(db);
    toast(db.settings.adms.autoPush ? 'تم تفعيل المزامنة التلقائية من التطبيق للأجهزة' : 'تم إيقاف المزامنة التلقائية من التطبيق للأجهزة', 'ok');
    render();
  },
  saveAdms: async () => {
    const port = Math.max(1, Math.min(65535, +($('[data-adms=port]').value) || 80));
    db.settings.adms = Object.assign({ enabled: true, port: 80, autoPush: true, timezone: 3 }, db.settings.adms, { port });
    await window.api.save(db);
    ui.admsSt = await window.api.admsRestart();
    toast(`تم حفظ منفذ ADMS (${port})`, 'ok');
    render();
  },
  setAdmsTimezone: async el => {
    const tz = Number(el.value);
    db.settings.adms = Object.assign({ enabled: true, port: 80, autoPush: true, timezone: 3 }, db.settings.adms, { timezone: isFinite(tz) ? tz : 3 });
    await window.api.save(db);
    toast(`تم حفظ المنطقة الزمنية (UTC${tz >= 0 ? '+' + tz : tz}) — اضغط «مزامنة الوقت» لإرسالها للأجهزة`, 'ok');
  },
  admsSyncTime: () => {
    const tz = (db.settings.adms && db.settings.adms.timezone !== undefined) ? Number(db.settings.adms.timezone) : 3;
    pickDevicesModal('مزامنة الوقت والمنطقة الزمنية', `سيتم ضبط المنطقة الزمنية (UTC${tz >= 0 ? '+' + tz : tz}) ومزامنة الوقت على الأجهزة المختارة عبر ADMS.`, 'إرسال للأجهزة', async sns => {
      const r = await window.api.admsSyncTime({ sns, timezone: tz });
      if (!r || !r.ok) return toast('لا توجد أجهزة متصلة بسيرفر ADMS حالياً', 'err');
      addLog('sync', `ADMS: ضبط المنطقة الزمنية (UTC${tz >= 0 ? '+' + tz : tz}) على ${r.count} جهاز`);
      toast(`تم إرسال أمر ضبط الوقت والمنطقة الزمنية إلى ${r.count} جهاز`, 'ok');
      save(); render();
    });
  },
  setCutoffStart: async el => { db.settings.deviceCutoffStart = el.value || ''; await window.api.save(db); render(); },
  setCutoffEnd: async el => { db.settings.deviceCutoffEnd = el.value || ''; await window.api.save(db); render(); },
  toggleDeviceCutoff: async el => {
    db.settings.deviceCutoffEnabled = !!el.checked;
    await window.api.save(db);
    toast(db.settings.deviceCutoffEnabled ? 'تم تفعيل الجدول الزمني للتبصيم — اضغط «تطبيق على الأجهزة» لإرساله' : 'تم إلغاء الجدول الزمني — اضغط «تطبيق على الأجهزة» لفتح التبصيم', 'ok');
    render();
  },
  admsSyncCutoff: () => {
    const defSh = db.shifts.find(x => x.id === db.settings.defaultShift) || db.shifts[0];
    const on = !!db.settings.deviceCutoffEnabled;
    const stT = db.settings.deviceCutoffStart || (defSh && defSh.prep) || '06:15';
    const enT = db.settings.deviceCutoffEnd || (defSh && defSh.lateTo) || '08:30';
    const desc = on
      ? `سيتم إرسال الجدول الزمني (${fmtHmStr(stT)} – ${fmtHmStr(enT)}) إلى الأجهزة المختارة مع إعادة تحميل الإعدادات.`
      : 'سيتم فتح وقت التبصيم (24 ساعة) وإلغاء الجدول الزمني على الأجهزة المختارة.';
    pickDevicesModal('تطبيق الجدول الزمني على الأجهزة', desc, 'إرسال للأجهزة', async sns => {
      await window.api.save(db);
      const r = await window.api.admsSyncCutoff({ sns });
      if (!r || !r.ok) return toast('لا توجد أجهزة متصلة بسيرفر ADMS حالياً', 'err');
      addLog('sync', on ? `ADMS: تطبيق الجدول الزمني (${stT} - ${enT}) على ${r.count} جهاز` : `ADMS: إلغاء الجدول الزمني على ${r.count} جهاز`);
      toast(`تم إرسال الجدول الزمني إلى ${r.count} جهاز`, 'ok');
      save(); render();
    });
  },
  admsSyncAll: () => pickDevicesModal('مزامنة شاملة للأجهزة', 'سيتم رفع بيانات وصور وبصمات جميع الطلاب إلى الأجهزة المختارة عبر ADMS.', 'بدء المزامنة', async sns => {
    const r = await window.api.admsPushToDevices({ sns });
    if (!r.ok) return toast('لا توجد أجهزة متصلة بسيرفر ADMS حالياً', 'err');
    ui.admsTransfer = { active: true, mode: 'push', total: r.queued || 1, remaining: r.queued || 0, startedAt: Date.now() };
    toast(`تمت جدولة المزامنة الشاملة (الطلاب والصور والبصمات) على ${r.count} جهاز ADMS`, 'ok');
    addLog('sync', `ADMS: جدولة مزامنة شاملة على ${r.count} جهاز`);
    ui.admsSt = await window.api.admsStatus();
    save(); render();
  }),
  bulkPush: () => {
    const list = db.students.filter(s => ui.sel.has(String(s.id)));
    if (!list.length) return toast('حدد طالباً واحداً على الأقل', 'err');
    pickDevicesModal(`مزامنة ${list.length} طالب محدد`, `سيتم رفع بيانات وصور وبصمات ${list.length} طالب محدد فقط إلى الأجهزة المختارة عبر ADMS.`, 'مزامنة المحدد', async sns => {
      const r = await window.api.pushUsers({
        users: list.map(u => ({ id: u.id, name: u.name, card: u.card || 0, isAdmin: !!u.isAdmin })),
        sns,
        includeTemplates: true,
        manual: true
      });
      if (!r || !r.ok) return toast('تعذر جدولة المزامنة — تأكد من وجود أجهزة متصلة', 'err');
      ui.admsTransfer = { active: true, mode: 'push', total: r.queued || 1, remaining: r.queued || 0, startedAt: Date.now() };
      ui.admsSt = await window.api.admsStatus();
      addLog('sync', `ADMS: مزامنة ${list.length} طالب محدد إلى ${r.count || sns.length} جهاز (${r.queued} أمر)`);
      toast(`بدأت مزامنة ${list.length} طالب إلى ${r.count || sns.length} جهاز (${r.queued} أمر)`, 'ok');
      save(); render();
    });
  },
  toggleAbsence: () => { db.settings.absenceEnabled = db.settings.absenceEnabled === false; save(); render(); toast(db.settings.absenceEnabled ? 'تم تفعيل احتساب الغياب' : 'تم تعطيل الغياب بالكامل', 'ok'); },
  clearSel: () => { ui.sel.clear(); updateBulkBar(); },
  bulkMarkPresent: () => bulkManualAttModal('present'),
  bulkMarkAbsent: () => bulkManualAttModal('absent'),
  bulkExport: () => {
    const list = db.students.filter(s => ui.sel.has(String(s.id)));
    if (!list.length) return toast('حدد طالباً واحداً على الأقل', 'err');
    const t = todayStr();
    const colsDef = [{ h: 'رقم الطالب' }, { h: 'الاسم' }, { h: 'القسم' }, { h: 'وقت الدخول' }, { h: 'مدة التأخير' }, { h: 'الحالة' }];
    pickExportOptionsModal(`تصدير ${list.length} طالب محدد إلى Excel`, colsDef, true, (sk, picked, v) => {
      const day = v.day || t;
      const off = L.isOffDay(day, db.settings);
      const rep = L.buildReport(db, day, day, { includeOffDayPunches: true });
      const byId = new Map(rep.map(r => [String(r.id), r]));
      const deptMap = new Map(db.departments.map(d => [d.id, d.name]));
      const enriched = list.map(s => {
        const r = byId.get(String(s.id));
        return { id: s.id, name: s.name, dept: deptMap.get(s.dept) || '-', status: r ? r.status : 'pending', lateMin: r ? r.lateMin : 0, first: r ? r.first : null, stTxt: r ? (STATUS[r.status] || r.status) : (off ? 'إجازة' : 'لم يبدأ الدوام') };
      });
      const rows = applySortList(enriched, sk, x => x.dept).map(x => [x.id, x.name, x.dept, x.first ? fmtTime(x.first) : '-', x.lateMin ? L.fmtMin(x.lateMin) : '-', x.stTxt]);
      xlsx(`طلاب-محددون-${day}.xlsx`, [sliceSheetByCols({
        name: day,
        headers: ['رقم الطالب', 'الاسم', 'القسم', 'وقت الدخول', 'مدة التأخير', 'الحالة'],
        widths: [18, 32, 18, 15, 16, 16],
        rows
      }, picked)]);
    }, fld('تاريخ التقرير', 'day', t, 'type="date"'));
  },
  bulkDept: () => modal('تغيير قسم ' + ui.sel.size + ' طالب', `<div class="fld"><label>القسم الجديد</label><select name="dept">${deptOptions('')}</select></div>`, v => { db.students.forEach(s => { if (ui.sel.has(String(s.id))) s.dept = v.dept; }); save(); ui.sel.clear(); render(); toast('تم تغيير القسم', 'ok'); }),
  bulkShift: () => modal('تغيير وقت تحضير ' + ui.sel.size + ' طالب', `<div class="fld"><label>وقت التحضير الجديد</label><select name="shift"><option value="">الافتراضي</option>${db.shifts.map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select></div>`, v => { db.students.forEach(s => { if (ui.sel.has(String(s.id))) s.shift = v.shift; }); save(); ui.sel.clear(); render(); toast('تم تغيير وقت التحضير', 'ok'); }),
  bulkDel: () => modal('حذف الطلاب المحددين', 'سيتم حذف ' + ui.sel.size + ' طالب من البرنامج ومن أجهزة البصمة المتصلة. هل أنت متأكد؟', () => { const ids = [...ui.sel]; db.students = db.students.filter(s => !ui.sel.has(String(s.id))); ui.sel.clear(); save(); render(); deleteUsersBg(ids); }, 'نعم، احذف'),
  addStudent: () => studentForm(null),
  pushAllStudents: () => A.admsPushToDevices(),
  importStudentsModal: () => {
    modal('استيراد الطلاب من ملف Excel / CSV', `<div style="display:grid;gap:12px;line-height:1.8">
    <div><b>الصيغ المدعومة تلقائياً:</b></div>
    <div class="card pad" style="background:var(--ghost);font-size:13px;display:grid;gap:6px">
      <div>• <b>تقرير نظام نور (توزيع الطلاب في الفصول):</b> ملف Excel أو CSV مباشرة بدون تعديل — يتعرف تلقائياً على الصف والفصل واسم الطالب ورقم الطالب.</div>
      <div>• <b>الملف البسيط (3 أو 4 أعمدة):</b> العمود الأول (A) رقم الطالب، العمود الثاني (B) اسم الطالب، العمود الثالث (C) اسم القسم (اختياري)، العمود الرابع (D) رقم الجوال (اختياري).</div>
    </div>
    <div class="card pad" style="background:var(--ghost);display:grid;gap:10px">
      <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-weight:700">
        <input type="checkbox" id="impPrefOn">
        <span>إضافة بادئة يسار اسم القسم</span>
      </label>
      <div id="impPrefBox" style="display:none;gap:8px">
        <select id="impPrefMode">
          <option value="auto">تلقائي من الصف بالملف (أول 10 / ثاني 20 / ثالث 30)</option>
          <option value="10">الأول الثانوي (يضيف 10 ← 101، 102...)</option>
          <option value="20">الثاني الثانوي (يضيف 20 ← 201، 202...)</option>
          <option value="30">الثالث الثانوي (يضيف 30 ← 301، 302...)</option>
          <option value="custom">مخصص (كتابة يدوية)</option>
        </select>
        <input id="impPrefVal" placeholder="اكتب البادئة المخصصة مثل: 10 أو 40" style="display:none">
        <div id="impPrefPrev" class="note" style="margin:0;color:var(--g);font-weight:600"></div>
      </div>
    </div>
    <div class="note" style="margin:0">ملاحظة: إذا كان رقم الطالب مسجلاً مسبقاً، سيتم تحديث اسمه وقسمه تلقائياً بدون حذف بصمته.</div>
    <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:4px">
      <button class="btn" data-act="doImportStudents">اختيار ملف Excel / CSV والاستيراد</button>
      <button class="btn ghost" data-act="dlStudentsTemplate">تحميل نموذج Excel جاهز</button>
    </div>
  </div>`, null);
    const cb = $('#impPrefOn'), box = $('#impPrefBox'), mode = $('#impPrefMode'), inp = $('#impPrefVal'), prev = $('#impPrefPrev');
    const updatePrev = () => {
      if (!mode || !prev) return;
      const m = mode.value;
      if (inp) inp.style.display = m === 'custom' ? 'block' : 'none';
      if (m === 'auto') prev.textContent = 'معاينة: الأول ← 101، 102 | الثاني ← 201، 202 | الثالث ← 301، 302';
      else if (m === 'custom') {
        const v = (inp ? inp.value : '').trim();
        prev.textContent = v ? (`معاينة: 1 ← ${v}1  |  2 ← ${v}2  |  3 ← ${v}3`) : 'اكتب الرقم أو النص المطلوب إضافته يسار القسم';
      } else {
        prev.textContent = `معاينة: 1 ← ${m}1  |  2 ← ${m}2  |  3 ← ${m}3`;
      }
    };
    if (cb && box) {
      cb.addEventListener('change', () => {
        box.style.display = cb.checked ? 'grid' : 'none';
        updatePrev();
      });
    }
    if (mode) mode.addEventListener('change', () => { updatePrev(); if (mode.value === 'custom' && inp) inp.focus(); });
    if (inp) inp.addEventListener('input', updatePrev);
  },
  dlStudentsTemplate: () => xlsx('نموذج-استيراد-الطلاب.xlsx', [{ name: 'الطلاب', headers: ['رقم الطالب', 'الاسم', 'القسم', 'رقم الجوال'], widths: [20, 34, 20, 18], rows: [['1150000001', 'صالح أحمد الزهراني', (db.departments[0] && db.departments[0].name) || 'الصف الأول', '966500000001'], ['1150000002', 'محمد عبدالله العتيبي', (db.departments[0] && db.departments[0].name) || 'الصف الأول', '966500000002']] }]),
  doImportStudents: async () => {
    const prefOn = $('#impPrefOn');
    const prefModeEl = $('#impPrefMode');
    const prefVal = $('#impPrefVal');
    const usePrefix = !!(prefOn && prefOn.checked);
    const prefMode = usePrefix && prefModeEl ? prefModeEl.value : '';
    const customPrefix = (prefMode === 'custom' && prefVal) ? String(prefVal.value || '').trim() : '';
    const rows = await window.api.openXlsx();
    if (!rows) return;
    let added = 0, updated = 0;
    const defDept = db.departments[0] ? db.departments[0].id : '';
    const byId = new Map(db.students.map(s => [normDigits(s.id), s]));
    let colId = 0, colName = 1, colDept = 2, colPhone = 3, autoGradePref = '';
    const normHdr = s => String(s || '').replace(/\s+/g, ' ').trim();
    const detectGrade = txt => {
      const t = normHdr(txt);
      if (/الأول|الاول|أول|اول/.test(t) && /ثانوي|متوسط/.test(t)) return '10';
      if (/الثاني|ثاني/.test(t) && /ثانوي|متوسط/.test(t)) return '20';
      if (/الثالث|ثالث/.test(t) && /ثانوي|متوسط/.test(t)) return '30';
      return '';
    };
    for (const r of rows) {
      if (!Array.isArray(r) || !r.length) continue;
      // 1) اكتشاف الصف (الأول/الثاني/الثالث الثانوي) في تقارير نظام نور
      for (const cell of r) {
        const gp = detectGrade(cell);
        if (gp) { autoGradePref = gp; break; }
      }
      // 2) اكتشاف صف العناوين ديناميكياً (يدعم نور والملف البسيط ورقم الجوال)
      const normCells = r.map(normHdr);
      const foundId = normCells.findIndex(c => c === 'رقم الطالب' || c === 'الهوية' || c === 'رقم الهوية' || c === 'السجل المدني' || /^student\s*id$/i.test(c));
      const foundName = normCells.findIndex(c => c === 'اسم الطالب' || c === 'الاسم' || /^name$/i.test(c));
      if (foundId !== -1 && foundName !== -1) {
        colId = foundId;
        colName = foundName;
        const foundDept = normCells.findIndex(c => c === 'الفصل' || c === 'القسم' || c === 'الشعبة' || c === 'الصف' || /^(class|dept|department)$/i.test(c));
        colDept = foundDept;
        const foundPhone = normCells.findIndex(c => /جوال|هاتف|موبايل|تلفون|phone|mobile|tel/i.test(c));
        colPhone = foundPhone;
        continue;
      }
      const rawId = normDigits(r[colId]);
      const name = String(r[colName] || '').trim();
      let deptStr = colDept >= 0 ? String(r[colDept] || '').trim() : '';
      let phoneStr = colPhone >= 0 ? normPhone(r[colPhone] || '') : '';
      if (!rawId || !/^\d+$/.test(rawId) || !name) continue;
      if (deptStr && usePrefix) {
        const activePref = prefMode === 'auto' ? autoGradePref : (prefMode === 'custom' ? customPrefix : prefMode);
        if (activePref) {
          const cleanDept = /^\s*[\d٠-٩]+\s*$/.test(deptStr) ? normDigits(deptStr) : deptStr;
          deptStr = activePref + cleanDept;
        }
      }
      if (!rawId || !/^\d+$/.test(rawId) || !name) continue;
      let deptId = defDept;
      if (deptStr) {
        let found = db.departments.find(d => L.matchQuery(d.name, deptStr) && L.matchQuery(deptStr, d.name));
        if (!found) { found = { id: uid(), name: deptStr }; db.departments.push(found); }
        deptId = found.id;
      }
      const ex = byId.get(rawId);
      if (ex) {
        ex.id = rawId; ex.name = name;
        if (deptStr) ex.dept = deptId;
        if (phoneStr) ex.phone = phoneStr;
        ex.fromDevice = false;
        updated++;
      } else {
        const ns = { id: rawId, name, dept: deptId, shift: '', phone: phoneStr || '', fromDevice: false, onDevice: false };
        db.students.push(ns); byId.set(rawId, ns); added++;
      }
    }
    closeModal();
    addLog('edit', `تم استيراد Excel: إضافة ${added} طالب، تحديث ${updated} طالب`);
    save(); render();
    toast(`تم استيراد Excel: إضافة ${added} طالب، تحديث ${updated} طالب`, 'ok');
    if (added + updated > 0) pushUsersBg(db.students, true);
  },
  editStudent: el => studentForm(db.students.find(s => String(s.id) === el.dataset.id)),
  delStudent: el => modal('حذف الطالب', 'سيُحذف الطالب من البرنامج ومن أجهزة البصمة المتصلة.', () => { const id = el.dataset.id; db.students = db.students.filter(s => String(s.id) !== id); save(); render(); deleteUsersBg([id]); }, 'حذف'),
  addDept: () => nameForm('إضافة قسم', '', v => { db.departments.push({ id: uid(), name: v }); }),
  editDept: el => { const d = db.departments.find(x => x.id === el.dataset.id); if (!d) return; nameForm('تعديل القسم', d.name, v => { d.name = v; }); },
  delDept: el => { if (db.departments.length < 2) return toast('يجب أن يبقى قسم واحد على الأقل', 'err'); modal('حذف القسم', 'سيُنقل طلاب هذا القسم إلى أول قسم متبقٍّ.', () => { const id = el.dataset.id; db.departments = db.departments.filter(d => d.id !== id); db.students.forEach(s => { if (s.dept === id) s.dept = db.departments[0].id; }); save(); render(); }, 'حذف'); },
  addShift: () => shiftForm(null),
  editShift: el => shiftForm(db.shifts.find(s => s.id === el.dataset.id)),
  delShift: el => { if (db.shifts.length < 2) return toast('يجب أن يبقى وقت تحضير واحد على الأقل', 'err'); const id = el.dataset.id; db.shifts = db.shifts.filter(s => s.id !== id); if (db.settings.defaultShift === id) db.settings.defaultShift = db.shifts[0].id; db.students.forEach(s => { if (s.shift === id) s.shift = ''; }); save(); render(); },
  defShift: el => { db.settings.defaultShift = el.dataset.id; save(); render(); },
  applyShiftPreset: el => {
    const presets = getShiftPresets();
    const key = el.dataset.id;
    const p = presets[key]; if (!p) return;
    const sh = db.shifts.find(x => x.id === db.settings.defaultShift) || db.shifts[0];
    if (!sh) return;
    db.settings.activeShiftPreset = key;
    Object.assign(sh, { name: p.name, prep: p.prep, lateFrom: p.lateFrom, lateTo: p.lateTo, start: p.start || p.lateFrom, end: p.end });
    addLog('sys', `تطبيق قالب ${p.label} (${p.prep} - ${p.lateFrom})`);
    save(); render(); toast(`تم تطبيق ${p.label}`, 'ok');
  },
  saveSettings: (_el, isAuto = false) => {
    const silent = isAuto === true;
    const s = db.settings;
    const encEl = $('[data-set=enc]');
    if (encEl) s.nameEnc = encEl.value;
    const lockOnEl = $('[data-set=lockOn]');
    const lockPassEl = $('[data-set=lockPass]');
    const lockAutoOnEl = $('[data-set=lockAutoOn]');
    const lockAutoMinEl = $('[data-set=lockAutoMin]');
    if (lockOnEl && lockPassEl) {
      const lockOn = !!lockOnEl.checked;
      const lockPass = (lockPassEl.value || '').trim();
      const lockAutoOn = lockAutoOnEl ? !!lockAutoOnEl.checked : true;
      const lockAutoMin = Math.max(1, Math.min(1440, +(lockAutoMinEl ? lockAutoMinEl.value : 30) || 30));
      if (lockOn && !lockPass) {
        lockOnEl.checked = false;
        toast('أدخل كلمة مرور أولاً لتفعيل قفل التطبيق', 'err');
        s.appLock = { enabled: false, password: '', autoLockEnabled: lockAutoOn, autoLockMin };
        saveLocalUiPrefs();
        return;
      }
      s.appLock = { enabled: lockOn, password: lockPass, autoLockEnabled: lockAutoOn, autoLockMin };
      saveLocalUiPrefs();
    }
    if (!silent) addLog('edit', 'تم تحديث إعدادات التطبيق');
    if (!isConnectedClient()) save();
    if (!silent) toast('تم حفظ الإعدادات', 'ok');
    render();
  },
  expPunches: () => {
    const colsDef = [{ h: 'رقم الطالب' }, { h: 'الاسم' }, { h: 'التاريخ' }, { h: 'الوقت' }, { h: 'الجهاز' }];
    pickExportOptionsModal('تصدير سجل البصمات إلى Excel', colsDef, false, (sk, picked) => {
      const names = new Map(db.students.map(s => [String(s.id), s.name]));
      const dv = new Map(db.devices.map(d => [d.id, d.name]));
      const base = db.punches.slice().sort((a, b) => b[1] - a[1]).map(p => ({ id: p[0], name: names.get(String(p[0])) || '', dept: '', row: [p[0], names.get(String(p[0])) || '', L.dayKey(p[1]), L.hm(p[1]), dv.get(p[2]) || ''] }));
      const rows = (sk === 'az' || sk === 'za' || sk === 'id' ? applySortList(base, sk) : base).map(x => x.row);
      xlsx('البصمات.xlsx', [sliceSheetByCols({ name: 'البصمات', headers: ['رقم الطالب', 'الاسم', 'التاريخ', 'الوقت', 'الجهاز'], widths: [18, 34, 14, 12, 12], rows }, picked)]);
    });
  },
  expStudents: () => {
    const colsDef = [{ h: 'الهوية' }, { h: 'الاسم' }, { h: 'رقم الجوال' }, { h: 'القسم' }, { h: 'وقت التحضير' }];
    pickExportOptionsModal('تصدير قائمة الطلاب إلى Excel', colsDef, false, (sk, picked) => {
      const sorted = applySortList(db.students, sk, s => deptName(s.dept));
      xlsx('الطلاب.xlsx', [sliceSheetByCols({ name: 'الطلاب', headers: ['الهوية', 'الاسم', 'رقم الجوال', 'القسم', 'وقت التحضير'], widths: [18, 34, 18, 16, 20], rows: sorted.map(s => [s.id, s.name, s.phone || 'لا يوجد', deptName(s.dept), shiftOf(s).name]) }, picked)]);
    });
  },
  expSms: () => {
    const r = ui.rep;
    if (!r || (r.kind !== 'absent' && r.kind !== 'late')) return;
    if (!r.rows || !r.rows.length) return toast('لا توجد بيانات للتصدير', 'err');
    const isLate = r.kind === 'late';
    const headers = isLate ? ['رقم الجوال', 'الاسم', 'مدة التأخير'] : ['رقم الجوال', 'الاسم', 'اليوم'];
    const colsDef = headers.map(h => ({ h }));
    pickExportOptionsModal(isLate ? 'إصدار SMS للتأخير' : 'إصدار SMS للغياب', colsDef, isLate, (sk, picked) => {
      const phoneById = new Map(db.students.map(s => [String(s.id), s.phone || '']));
      const sorted = applySortList(r.rows, sk, x => x.dept || '');
      const rows = sorted.map(x => [
        phoneById.get(String(x.id)) || 'لا يوجد',
        x.name,
        isLate ? (x.lateMin ? L.fmtMin(x.lateMin) : '-') : DAYS[L.parseDay(x.date).getDay()]
      ]);
      const fileBase = (isLate ? 'SMS-التأخير-' : 'SMS-الغياب-') + (ui.f.rfrom || todayStr()) + '.xlsx';
      xlsx(fileBase, [sliceSheetByCols({ name: isLate ? 'SMS التأخير' : 'SMS الغياب', headers, widths: [20, 34, 20], rows }, picked)]);
    });
  },
  expReport: () => {
    const r = ui.rep; if (!r) return; const ab = db.settings.absenceEnabled !== false;
    if (r.kind === 'monthly') {
      const headers = ['الهوية', 'الاسم', 'القسم', 'أيام الحضور', 'أيام التأخير', 'مجموع التأخير', ...(ab ? ['أيام الغياب'] : [])];
      return pickExportOptionsModal('تصدير التقرير الشهري إلى Excel', headers.map(h => ({ h })), false, (sk, picked) => {
        const sorted = applySortList(r.rows, sk, x => x.dept || '');
        xlsx('التقرير-الشهري.xlsx', [sliceSheetByCols({ name: 'الشهري', headers, widths: [18, 34, 16, 14, 14, 16, 14], rows: sorted.map(x => [x.id, x.name, x.dept || '-', x.present, x.late, x.lateMin ? L.fmtMin(x.lateMin) : '', ...(ab ? [x.absent] : [])]) }, picked)]);
      });
    }
    const headers = ['الهوية', 'الاسم', 'القسم', 'حضور في الوقت', 'حضور متأخر', ...(ab ? ['غياب'] : [])];
    pickExportOptionsModal('تصدير تقرير الحضور إلى Excel', headers.map(h => ({ h })), true, (sk, picked) => {
      const byDay = new Map();
      for (const x of r.rows) { if (x.status === 'pending') continue; if (!byDay.has(x.date)) byDay.set(x.date, []); byDay.get(x.date).push(x); }
      const sheets = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([d, list]) => sliceSheetByCols({
        name: d, headers, widths: [18, 34, 16, 16, 20, 12], colors: [null, null, null, 'FFE4F5D0', 'FFFDF0CF', 'FFFDE4E4'],
        rows: applySortList(list, sk, x => x.dept || '').map(x => [x.id, x.name, x.dept || '-', x.status === 'present' ? '✓' : '', x.status === 'late' ? L.fmtMin(x.lateMin) : '', ...(ab ? [x.status === 'absent' ? '✓' : ''] : [])])
      }, picked));
      if (!sheets.length) return toast('لا توجد بيانات للتصدير', 'err');
      xlsx('الحضور-' + (ui.f.rfrom || todayStr()) + '.xlsx', sheets);
    });
  },
  backup: async () => { const p = await window.api.saveFile('HawazinTime-backup-' + todayStr() + '.json', JSON.stringify(db), false); if (p) toast('تم حفظ النسخة الاحتياطية', 'ok'); },
  restore: async () => { const t = await window.api.openFile(); if (!t) return; try { const d = JSON.parse(t); if (!d.students || !d.devices) throw 0; const lid = db && db._loadId; applyLoadedDb(d, false); if (lid) db._loadId = lid; save(); toast('تم استرجاع النسخة', 'ok'); render(); } catch { toast('ملف النسخة غير صالح', 'err'); } },
  demo: () => { demoData(); save(); toast('تمت إضافة البيانات التجريبية', 'ok'); go('dashboard'); },
  wipe: () => modal('تأكيد الحذف', 'سيتم حذف كل الطلاب والبصمات من البرنامج. هل أنت متأكد؟', () => { db.students = []; db.punches = []; db.devices.forEach(d => { d.lastLogTs = 0; d.lastUsersTs = 0; }); keys.clear(); save(); render(); }, 'نعم، احذف'),
  checkUpdate: async () => {
    ui.upd = Object.assign(ui.upd, { state: 'checking', err: '', pct: 0 });
    render();
    const r = await window.api.checkUpdate();
    if (!r.ok) { ui.upd.state = 'error'; ui.upd.err = r.error || 'حدث خطأ أثناء الفحص'; toast(ui.upd.err, 'err'); return render(); }
    ui.upd.current = r.current || ui.upd.current;
    if (r.hasUpdate) {
      Object.assign(ui.upd, { state: 'available', latest: r.latest, notes: r.notes || '', downloadUrl: r.downloadUrl, assetSize: r.assetSize || 0, noRelease: false });
      toast('يتوفر تحديث جديد v' + r.latest, 'ok');
    } else {
      Object.assign(ui.upd, { state: 'uptodate', latest: r.latest || r.current, noRelease: !!r.noRelease });
      toast('التطبيق على أحدث إصدار', 'ok');
    }
    render();
  },
  toggleEditDash: () => { ui.editDash = !ui.editDash; render(); },
  resetDash: () => { db.settings.dashLayout = DEFAULT_DASH.map(x => ({ ...x })); saveLocalUiPrefs(); if (!isConnectedClient()) save(); toast('تمت استعادة الترتيب الافتراضي', 'ok'); render(); },
  applyDashPreset: el => { const p = DASH_PRESETS[el.dataset.preset]; if (!p) return; db.settings.dashLayout = p.items.map(x => ({ ...x })); saveLocalUiPrefs(); if (!isConnectedClient()) save(); toast(`تم تطبيق ترتيب: ${p.label}`, 'ok'); render(); },
  hideWidget: el => { const w = getDashLayout().find(x => x.id === el.dataset.wid); if (w) { w.visible = false; saveLocalUiPrefs(); if (!isConnectedClient()) save(); render(); } },
  showWidget: el => { const w = getDashLayout().find(x => x.id === el.dataset.wid); if (w) { w.visible = true; saveLocalUiPrefs(); if (!isConnectedClient()) save(); render(); } },
  toggleEditSide: () => { ui.editSide = !ui.editSide; render(); },
  addSideItem: el => { const hs = getHomeSide(); const id = el.dataset.sid; if (id && !hs.includes(id)) { hs.push(id); saveLocalUiPrefs(); if (!isConnectedClient()) save(); render(); } },
  delSideItem: el => { const id = el.dataset.sid; if (id === 'dashboard') return; db.settings.homeSide = getHomeSide().filter(x => x !== id); if (ui.tab === 'home' && ui.page === id) ui.page = 'dashboard'; saveLocalUiPrefs(); if (!isConnectedClient()) save(); render(); },
  setMode: el => { db.settings.theme = Object.assign({ mode: 'light', accent: 'purple', gradient: false, fontSize: 'md', radius: 'med', density: 'cozy' }, db.settings.theme, { mode: el.dataset.val }); saveLocalUiPrefs(); applyTheme(); if (!isConnectedClient()) save(); render(); },
  setModeSel: el => { db.settings.theme = Object.assign({ mode: 'light', accent: 'purple', gradient: false, fontSize: 'md', radius: 'med', density: 'cozy' }, db.settings.theme, { mode: el.value === 'dark' ? 'dark' : 'light' }); saveLocalUiPrefs(); applyTheme(); if (!isConnectedClient()) save(); render(); },
  setFontSize: el => { db.settings.theme = Object.assign({ mode: 'light', accent: 'purple', gradient: false, fontSize: 'md', radius: 'med', density: 'cozy' }, db.settings.theme, { fontSize: el.value }); saveLocalUiPrefs(); applyTheme(); if (!isConnectedClient()) save(); render(); },
  setRadius: el => { db.settings.theme = Object.assign({ mode: 'light', accent: 'purple', gradient: false, fontSize: 'md', radius: 'med', density: 'cozy' }, db.settings.theme, { radius: el.value }); saveLocalUiPrefs(); applyTheme(); if (!isConnectedClient()) save(); render(); },
  setDensity: el => { db.settings.theme = Object.assign({ mode: 'light', accent: 'purple', gradient: false, fontSize: 'md', radius: 'med', density: 'cozy' }, db.settings.theme, { density: el.value }); saveLocalUiPrefs(); applyTheme(); if (!isConnectedClient()) save(); render(); },
  setLang: el => { db.settings.lang = el.dataset.val === 'en' ? 'en' : 'ar'; saveLocalUiPrefs(); applyTheme(); if (!isConnectedClient()) save(); render(); },
  setLangSel: el => { db.settings.lang = el.value === 'en' ? 'en' : 'ar'; saveLocalUiPrefs(); applyTheme(); if (!isConnectedClient()) save(); render(); },
  setTimeFormat: el => { db.settings.timeFormat = el.value === '24' ? '24' : '12'; saveLocalUiPrefs(); if (!isConnectedClient()) save(); render(); },
  setAccent: el => { db.settings.theme = Object.assign({ mode: 'light', accent: 'purple', gradient: false, fontSize: 'md', radius: 'med', density: 'cozy' }, db.settings.theme, { accent: el.dataset.val }); saveLocalUiPrefs(); applyTheme(); if (!isConnectedClient()) save(); render(); },
  toggleGradient: () => { const cur = Object.assign({ mode: 'light', accent: 'purple', gradient: false, fontSize: 'md', radius: 'med', density: 'cozy' }, db.settings.theme); cur.gradient = cur.gradient !== true; db.settings.theme = cur; saveLocalUiPrefs(); applyTheme(); if (!isConnectedClient()) save(); render(); },
  resetTheme: () => { db.settings.theme = { mode: 'light', accent: 'purple', customColor: '', gradient: false, fontSize: 'md', radius: 'med', density: 'cozy' }; saveLocalUiPrefs(); applyTheme(); if (!isConnectedClient()) save(); toast('تمت استعادة المظهر الافتراضي', 'ok'); render(); },
  addArea: () => nameForm('إضافة منطقة', '', v => { const areas = getAreas(); if (!areas.some(a => a.name === v)) areas.push({ id: uid(), name: v }); }),
  editArea: el => { const a = getAreas().find(x => x.id === el.dataset.id); if (!a) return; const old = a.name; nameForm('تعديل المنطقة', a.name, v => { a.name = v; db.devices.forEach(d => { if (d.area === old) d.area = v; }); }); },
  delArea: el => { const areas = getAreas(); if (areas.length < 2) return toast('يجب أن تبقى منطقة واحدة على الأقل', 'err'); const a = areas.find(x => x.id === el.dataset.id); if (!a) return; modal('حذف المنطقة', `سيتم حذف المنطقة «${esc(a.name)}» ونقل أجهزتها إلى أول منطقة متبقية.`, () => { db.areas = areas.filter(x => x.id !== a.id); const fb = db.areas[0].name; db.devices.forEach(d => { if (d.area === a.name) d.area = fb; }); save(); render(); }, 'حذف'); },
  createBackupNow: async () => {
    const r = await window.api.backupsCreateNow();
    if (r && r.ok) { ui.backups = await window.api.backupsList(); toast('تم إنشاء نسخة احتياطية جديدة', 'ok'); render(); }
    else toast((r && r.error) || 'تعذر إنشاء النسخة', 'err');
  },
  restoreBackupFile: el => {
    const name = el.dataset.bname;
    modal('استعادة نسخة احتياطية', `سيتم استعادة النسخة <b dir="ltr">${esc(name)}</b> (مع حفظ نسخة أمان تلقائية لبياناتك الحالية قبل الاستعادة). هل تريد المتابعة؟`, async () => {
      const r = await window.api.backupsRestoreFile(name);
      if (r && r.ok && r.db) {
        db = r.db; applyLocalUiPrefsToDb(); indexKeys();
        ui.backups = await window.api.backupsList();
        toast('تمت استعادة النسخة الاحتياطية بنجاح!', 'ok');
        render();
      } else toast((r && r.error) || 'تعذر الاستعادة', 'err');
    }, 'نعم، استعد');
  },
  toggleAutoDownload: async el => {
    db.settings.autoDownloadUpdates = !!el.checked;
    saveLocalUiPrefs();
    if (!isConnectedClient()) await window.api.save(db);
    toast(db.settings.autoDownloadUpdates ? 'تم تفعيل التحميل التلقائي للتحديثات' : 'تم إيقاف التحميل التلقائي للتحديثات', 'ok');
  },
  applyReadyUpdate: async () => {
    if (!ui.upd.readyFile) return;
    const r = await window.api.applyDownloadedUpdate(ui.upd.readyFile);
    if (!r || !r.ok) toast((r && r.error) || 'تعذر تثبيت التحديث', 'err');
  },
  toggleLanShare: async el => {
    const on = !!el.checked;
    db.settings.lanShareEnabled = on;
    saveLocalUiPrefs();
    if (!isConnectedClient()) await window.api.save(db);
    if (window.api.shareStatus) ui.shareSt = await window.api.shareStatus();
    toast(on ? 'تم تفعيل مشاركة الصلاحية على الشبكة المحلية' : 'تم إيقاف مشاركة الصلاحية على الشبكة المحلية', 'ok');
    render();
  },
  lanRefresh: async () => {
    if (!window.api.shareStatus) return;
    ui.shareSt = await window.api.shareStatus();
    render();
  },
  lanConnectManual: async () => {
    const inp = $('#lanManualIp');
    const ip = (inp ? inp.value : ui.lanManualIp || '').trim();
    if (!ip) return toast('أدخل عنوان IP للجهاز', 'err');
    ui.lanManualIp = ip;
    await A.lanConnect({ dataset: { ip, port: '47821', host: ip, cid: '' } });
  },
  lanConnect: async el => {
    const ip = el.dataset.ip || '', port = Number(el.dataset.port || 47821), host = el.dataset.host || '', cid = el.dataset.cid || '';
    if (ui.lanConnecting || !ip) return;
    ui.lanConnecting = ip;
    render();
    toast(`جاري الاتصال بلوحة ${host || ip}...`, 'ok');
    try {
      const r = await window.api.shareLanConnect(ip, port, host, cid);
      if (!r || !r.ok) { toast((r && r.error) || 'تعذر الاتصال بالجهاز', 'err'); return; }
      try { ui.shareSt = await window.api.shareStatus(); } catch {}
      const fresh = await window.api.load();
      if (fresh && fresh._versionMismatch) {
        ui.versionLock = { hostVersion: fresh.hostVersion || '', clientVersion: ui.upd.current };
        renderOverlays();
      } else if (fresh && fresh._remoteOffline) {
        ui.hostOffline = true;
        toast('تم الاتصال لكن تعذر تحميل بيانات الجهاز الآخر، جاري إعادة المحاولة...', 'err');
        renderOverlays();
      } else if (fresh && !fresh._unauthorized) {
        applyLoadedDb(fresh, true);
        try { if (window.api.admsStatus) ui.admsSt = await window.api.admsStatus(); } catch {}
        toast(`تم الاتصال بلوحة ${r.hostName || host || ip} بنجاح`, 'ok');
      }
    } catch (e) {
      toast('تعذر الاتصال بالجهاز', 'err');
    } finally {
      ui.lanConnecting = '';
      render();
    }
  },
  openQuickSearch: () => { ui.quickSearch = true; const sb = $('#topSearch'), inp = $('#qsInp'); if (sb) sb.classList.add('open'); if (inp) { inp.focus(); inp.select(); } fillQsList(); },
  closeQuickSearch: () => { ui.quickSearch = false; ui.qsQuery = ''; const sb = $('#topSearch'), inp = $('#qsInp'); if (sb) sb.classList.remove('open'); if (inp) { inp.value = ''; inp.blur(); } },
  toggleAlwaysPresent: el => { const s = db.students.find(x => String(x.id) === el.dataset.id); if (s) { s.alwaysPresent = !!el.checked; save(); flushSave(); toast(s.alwaysPresent ? `تم تفعيل الحضور الدائم لـ ${s.name}` : `تم إلغاء الحضور الدائم لـ ${s.name}`, 'ok'); } },
  togglePerfMode: async el => {
    db.settings.perfMode = !!el.checked;
    ui.limit = db.settings.perfMode ? 50 : 80;
    saveLocalUiPrefs();
    applyTheme();
    if (!isConnectedClient()) await window.api.save(db);
    toast(db.settings.perfMode ? 'تم تفعيل وضع أفضل أداء — التطبيق الآن بأخف وأسرع حالة' : 'تم إيقاف وضع أفضل أداء وعادت التأثيرات الكاملة', 'ok');
    render();
  },
  toggleAutoLaunch: async el => { ui.autoLaunch = await window.api.setAutoLaunch(!!el.checked); toast(ui.autoLaunch ? 'تم تفعيل التشغيل التلقائي مع الجهاز' : 'تم إيقاف التشغيل التلقائي', 'ok'); render(); },
  toggleTray: async el => { db.settings.minimizeToTray = !!el.checked; saveLocalUiPrefs(); if (!isConnectedClient()) await window.api.save(db); toast(db.settings.minimizeToTray ? 'سيبقى التطبيق في الخلفية عند الإغلاق' : 'سيُغلق التطبيق نهائياً عند الإغلاق', 'ok'); },
  toggleNotif: async el => { db.settings.desktopNotif = !!el.checked; saveLocalUiPrefs(); if (!isConnectedClient()) await window.api.save(db); toast(db.settings.desktopNotif ? 'تم تفعيل إشعارات ويندوز' : 'تم إيقاف إشعارات ويندوز', 'ok'); },
  clearLogs: () => { db.logs = []; save(); toast('تم مسح سجل النشاط', 'ok'); render(); },
  lockNow: () => { ui.locked = true; ui.liveMode = false; renderOverlays(); },
  unlockApp: () => {
    const inp = $('#lockInp'); const val = inp ? inp.value : '';
    if (val === ((db.settings.appLock && db.settings.appLock.password) || '')) {
      ui.locked = false; addLog('sys', 'تم فتح قفل التطبيق'); save(); renderOverlays();
    } else {
      const err = $('#lockErr'); if (err) err.textContent = 'كلمة المرور غير صحيحة';
      if (inp) { inp.value = ''; inp.focus(); }
    }
  },
  openLive: () => { ui.liveMode = true; renderOverlays(); },
  closeLive: () => { ui.liveMode = false; renderOverlays(); },
  openBackupsDir: () => window.api.openBackupsDir(),
  toggleTg: async el => { const tg = getTg(); tg.enabled = !!el.checked; await window.api.save(db); ui.tgSt = await window.api.tgRestart(); toast(tg.enabled ? 'تم تفعيل بوت التيليجرام' : 'تم إيقاف بوت التيليجرام', 'ok'); render(); },
  saveTg: async () => { const tg = getTg(); tg.password = $('[data-tg=pass]').value.trim(); tg.token = $('[data-tg=token]').value.trim(); tg.autoReportEnabled = !!$('[data-tg=autoOn]').checked; tg.autoReportTime = $('[data-tg=autoTime]').value || '09:05'; tg.autoReportKind = $('[data-tg=autoKind]').value || 'all'; await window.api.save(db); ui.tgSt = await window.api.tgRestart(); toast('تم حفظ إعدادات البوت', 'ok'); render(); },
  resetTg: async () => { const wl = getTg().whitelist; db.settings.telegram = Object.assign({}, DEFAULT_TG, { whitelist: wl }); await window.api.save(db); ui.tgSt = await window.api.tgRestart(); toast('تمت استعادة إعدادات البوت الافتراضية', 'ok'); render(); },
  addTgUser: () => modal('إضافة مستخدم للقائمة البيضاء', fld('معرّف المستخدم (Chat ID)', 'id', '', 'dir="ltr"') + fld('الاسم (اختياري)', 'name', ''), async v => {
    const id = v.id.trim(); if (!id) { toast('أدخل المعرّف', 'err'); return false; }
    const tg = getTg(); if (!tg.whitelist.some(u => String(u.id) === id)) tg.whitelist.push({ id, name: v.name.trim() || id, username: '', addedAt: Date.now() });
    await window.api.save(db); toast('تمت الإضافة للقائمة البيضاء', 'ok'); render();
  }),
  delTgUser: async el => { const tg = getTg(); tg.whitelist = tg.whitelist.filter(u => String(u.id) !== el.dataset.uid); await window.api.save(db); toast('تمت الإزالة من القائمة البيضاء', 'ok'); render(); },
  clearTgWhite: () => modal('مسح القائمة البيضاء', 'سيتم إزالة جميع المستخدمين من القائمة البيضاء وسيحتاجون لإدخال كلمة المرور مجدداً. هل أنت متأكد؟', async () => { getTg().whitelist = []; await window.api.save(db); toast('تم مسح القائمة البيضاء', 'ok'); render(); }, 'نعم، امسح'),
  toggleSms: async el => {
    const sm = getSms();
    sm.enabled = !!el.checked;
    ui._smsBalAt = 0;
    await window.api.save(db);
    toast(sm.enabled ? 'تم تفعيل رسائل SMS' : 'تم إيقاف رسائل SMS', 'ok');
    render();
    if (sm.enabled) fetchSmsBalanceAuto(true);
  },
  saveSms: async () => {
    const sm = getSms();
    if ($('[data-sms=token]')) sm.token = $('[data-sms=token]').value.trim();
    if ($('[data-sms=sender]')) sm.sender = $('[data-sms=sender]').value.trim();
    if ($('[data-sms=apiBase]')) sm.apiBase = $('[data-sms=apiBase]').value.trim() || DEFAULT_SMS.apiBase;
    if ($('[data-sms=autoLate]')) sm.autoLateEnabled = !!$('[data-sms=autoLate]').checked;
    if ($('[data-sms=autoAbsent]')) sm.autoAbsentEnabled = !!$('[data-sms=autoAbsent]').checked;
    if ($('[data-sms=autoTime]')) sm.autoSendTime = $('[data-sms=autoTime]').value || '08:35';
    if ($('[data-sms=lateTmpl]')) sm.lateTemplate = $('[data-sms=lateTmpl]').value.trim() || DEFAULT_SMS.lateTemplate;
    if ($('[data-sms=absentTmpl]')) sm.absentTemplate = $('[data-sms=absentTmpl]').value.trim() || DEFAULT_SMS.absentTemplate;
    await window.api.save(db);
    toast('تم حفظ إعدادات SMS', 'ok');
    fetchSmsBalanceAuto(true);
    render();
  },
  resetSmsTmpl: async () => {
    const sm = getSms();
    sm.lateTemplate = DEFAULT_SMS.lateTemplate;
    sm.absentTemplate = DEFAULT_SMS.absentTemplate;
    await window.api.save(db);
    toast('تمت استعادة القوالب الافتراضية (مقطع واحد)', 'ok');
    render();
  },
  clearSmsLogs: () => modal('مسح سجل الرسائل', 'هل تريد مسح سجل رسائل SMS المرسلة؟', async () => {
    db.smsLogs = [];
    await window.api.save(db);
    toast('تم مسح سجل الرسائل', 'ok');
    render();
  }, 'نعم، امسح'),
  refreshSmsBal: async () => {
    const sm = getSms();
    const tok = $('[data-sms=token]') ? $('[data-sms=token]').value.trim() : sm.token;
    const base = $('[data-sms=apiBase]') ? ($('[data-sms=apiBase]').value.trim() || DEFAULT_SMS.apiBase) : sm.apiBase;
    if (!tok) { toast('أدخل التوكن أولاً', 'err'); return; }
    ui.smsBalLoading = true; ui._smsBalAt = Date.now(); render();
    try {
      const r = await window.api.smsBalance(base, tok);
      ui.smsBal = r || { ok: false, error: 'تعذر التحقق من الرصيد' };
      if (!r || !r.ok) toast((r && r.error) || 'تعذر التحقق من الرصيد', 'err');
    } catch {
      ui.smsBal = { ok: false, error: 'تعذر التحقق من الرصيد' };
      toast('تعذر التحقق من الرصيد', 'err');
    } finally {
      ui.smsBalLoading = false;
      render();
    }
  },
  testSms: () => {
    const sm = getSms();
    const tok = $('[data-sms=token]') ? $('[data-sms=token]').value.trim() : sm.token;
    const snd = $('[data-sms=sender]') ? $('[data-sms=sender]').value.trim() : sm.sender;
    const base = $('[data-sms=apiBase]') ? ($('[data-sms=apiBase]').value.trim() || DEFAULT_SMS.apiBase) : sm.apiBase;
    const lateTmpl = ($('[data-sms=lateTmpl]') ? $('[data-sms=lateTmpl]').value.trim() : sm.lateTemplate) || DEFAULT_SMS.lateTemplate;
    const absentTmpl = ($('[data-sms=absentTmpl]') ? $('[data-sms=absentTmpl]').value.trim() : sm.absentTemplate) || DEFAULT_SMS.absentTemplate;
    if (!tok || !snd) { toast('أدخل التوكن واسم المرسل أولاً', 'err'); return; }
    const randSt = (db.students && db.students.length) ? db.students[Math.floor(Math.random() * db.students.length)] : { name: 'طالب تجريبي' };
    const tStr = todayStr();
    const dayAr = DAYS[new Date().getDay()];
    const buildPreview = k => (k === 'absent' ? absentTmpl : lateTmpl)
      .replace(/\{الاسم\}/g, randSt.name || 'طالب تجريبي')
      .replace(/\{اليوم\}/g, dayAr)
      .replace(/\{التأخير\}/g, '12 دقيقة')
      .replace(/\{التاريخ\}/g, tStr);
    const initMsg = buildPreview('late');
    const body = `<div class="fld"><label>نوع القالب</label><select name="kind" id="testSmsKind"><option value="late">قالب التأخير</option><option value="absent">قالب الغياب</option></select></div>`
      + fld('رقم الجوال للتجربة (مثال: 05xxxxxxxx)', 'phone', '', 'dir="ltr"')
      + `<div class="fld"><label>معاينة الرسالة (طالب عشوائي: <b>${esc(randSt.name || 'طالب تجريبي')}</b>)</label><textarea name="msg" id="testSmsPreview" rows="3" readonly style="background:var(--ghost)">${esc(initMsg)}</textarea><div id="testSmsMeta" class="note" style="margin:4px 0 0">${smsSegMeta(initMsg).html}</div></div>`;
    modal('إرسال رسالة تجريبية', body, async v => {
      const ph = (v.phone || '').trim();
      const msg = (v.msg || buildPreview(v.kind || 'late')).trim();
      if (!ph) { toast('أدخل رقم الجوال', 'err'); return false; }
      const r = await window.api.smsSendTest(base, tok, snd, ph, msg);
      if (!r.ok) { toast(r.error || 'فشل إرسال الرسالة التجريبية', 'err'); return false; }
      toast('تم إرسال الرسالة التجريبية بنجاح', 'ok');
      fetchSmsBalanceAuto(true);
      render();
    }, 'إرسال');
    const sel = $('#testSmsKind');
    if (sel) sel.onchange = () => {
      const txt = buildPreview(sel.value);
      const pv = $('#testSmsPreview'), mt = $('#testSmsMeta');
      if (pv) pv.value = txt;
      if (mt) mt.innerHTML = smsSegMeta(txt).html;
    };
  },
  sendSmsReport: async () => {
    const sm = getSms();
    if (!sm.enabled || !sm.token || !sm.sender) {
      toast('فعّل رسائل SMS وأدخل التوكن واسم المرسل من النظام ← رسائل SMS أولاً', 'err');
      return;
    }
    const kind = ui.rep && ui.rep.kind === 'late' ? 'late' : 'absent';
    const rows = (ui.rep && ui.rep.rows) || [];
    if (!rows.length) { toast('لا توجد صفوف في التقرير الحالي', 'ok'); return; }
    const phones = new Map(db.students.map(s => [String(s.id), (s.phone || '').trim()]));
    const recipients = rows.map(r => ({ id: r.id, name: r.name, phone: phones.get(String(r.id)) || '', date: r.date, lateMin: r.lateMin || 0 }));
    const withPhone = recipients.filter(r => r.phone.length >= 9).length;
    if (!withPhone) { toast(`لا توجد أرقام جوال مسجّلة للطلاب الظاهرين (${rows.length})`, 'err'); return; }
    const lbl = kind === 'late' ? 'التأخير' : 'الغياب';
    modal(`إرسال رسائل SMS (${lbl})`, `سيتم إرسال رسائل SMS إلى <b>${withPhone}</b> ولي أمر (من أصل ${rows.length} في القائمة الحالية). هل تريد المتابعة؟`, () => {
      toast(`جاري إرسال رسائل ${lbl}... يمكنك متابعة التقدم من النظام ← رسائل SMS`, 'ok');
      window.api.smsSendCustom(kind, recipients).then(r => {
        if (!r.ok && !r.sent) { toast(r.error || 'فشل إرسال الرسائل', 'err'); return; }
        toast(`تم إرسال ${r.sent || 0} رسالة${r.failed ? ` • فشل ${r.failed}` : ''}${r.skippedNoPhone ? ` • بدون رقم ${r.skippedNoPhone}` : ''}`, r.failed ? 'err' : 'ok');
        fetchSmsBalanceAuto(true);
      });
    }, 'إرسال الآن');
  },
  sendSmsLate: async () => {
    await A.saveSms();
    const t = todayStr();
    const rows = L.buildReport(db, t, t).filter(r => r.status === 'late');
    const phones = new Map(db.students.map(s => [String(s.id), (s.phone || '').trim()]));
    const withPhone = rows.filter(r => (phones.get(String(r.id)) || '').length >= 9).length;
    if (!rows.length) { toast('لا يوجد متأخرون اليوم', 'ok'); return; }
    if (!withPhone) { toast(`يوجد ${rows.length} متأخر اليوم لكن بدون أرقام جوال مسجّلة`, 'err'); return; }
    modal('تأكيد إرسال رسائل التأخير', `سيتم إرسال رسائل SMS إلى <b>${withPhone}</b> ولي أمر (من أصل ${rows.length} متأخر اليوم). هل تريد المتابعة؟`, () => {
      toast('جاري إرسال رسائل التأخير...', 'ok');
      window.api.smsSendBatch('late').then(r => {
        if (!r.ok && !r.sent) { toast(r.error || 'فشل إرسال الرسائل', 'err'); return; }
        toast(`تم إرسال ${r.sent || 0} رسالة${r.failed ? ` • فشل ${r.failed}` : ''}${r.skippedNoPhone ? ` • بدون رقم ${r.skippedNoPhone}` : ''}`, r.failed ? 'err' : 'ok');
        fetchSmsBalanceAuto(true);
        render();
      });
    }, 'إرسال الآن');
  },
  sendSmsAbsent: async () => {
    await A.saveSms();
    const t = todayStr();
    const rows = L.buildReport(db, t, t).filter(r => r.status === 'absent');
    const phones = new Map(db.students.map(s => [String(s.id), (s.phone || '').trim()]));
    const withPhone = rows.filter(r => (phones.get(String(r.id)) || '').length >= 9).length;
    if (!rows.length) { toast('لا يوجد غائبون اليوم', 'ok'); return; }
    if (!withPhone) { toast(`يوجد ${rows.length} غائب اليوم لكن بدون أرقام جوال مسجّلة`, 'err'); return; }
    modal('تأكيد إرسال رسائل الغياب', `سيتم إرسال رسائل SMS إلى <b>${withPhone}</b> ولي أمر (من أصل ${rows.length} غائب اليوم). هل تريد المتابعة؟`, () => {
      toast('جاري إرسال رسائل الغياب...', 'ok');
      window.api.smsSendBatch('absent').then(r => {
        if (!r.ok && !r.sent) { toast(r.error || 'فشل إرسال الرسائل', 'err'); return; }
        toast(`تم إرسال ${r.sent || 0} رسالة${r.failed ? ` • فشل ${r.failed}` : ''}${r.skippedNoPhone ? ` • بدون رقم ${r.skippedNoPhone}` : ''}`, r.failed ? 'err' : 'ok');
        fetchSmsBalanceAuto(true);
        render();
      });
    }, 'إرسال الآن');
  },
  installUpdate: async () => {
    if (!ui.upd.downloadUrl) return;
    ui.upd.state = 'downloading'; ui.upd.pct = 0; render();
    const r = await window.api.installUpdate(ui.upd.downloadUrl);
    if (!r.ok) { ui.upd.state = 'error'; ui.upd.err = r.error || 'فشل تحميل التحديث'; toast(ui.upd.err, 'err'); return render(); }
    if (r.manual) { ui.upd.state = 'idle'; toast('تم تحميل التحديث في مجلد التنزيلات', 'ok'); render(); }
  }
};

function deviceForm(d) {
  const areas = getAreas();
  const curArea = (d && d.area) || (areas[0] && areas[0].name) || 'عام';
  const areaOpts = areas.map(a => `<option value="${esc(a.name)}" ${curArea === a.name ? 'selected' : ''}>${esc(a.name)}</option>`).join('') + `<option value="__new__">+ إنشاء منطقة جديدة...</option>`;
  modal(d ? 'تعديل الجهاز' : 'إضافة جهاز',
    fld('اسم الجهاز', 'name', d && d.name) +
    fld('عنوان IP', 'ip', d ? d.ip : '192.168.0.', 'dir="ltr"') +
    fld('المنفذ', 'port', d ? d.port : 4370, 'type="number"') +
    fld('الرقم التسلسلي (اختياري)', 'sn', d && d.sn) +
    `<div class="fld"><label>المنطقة</label><select name="areaSel" id="devAreaSel">${areaOpts}</select></div>` +
    `<div class="fld" id="devNewAreaWrap" style="display:none"><label>اسم المنطقة الجديدة</label><input name="newArea" id="devNewAreaInp" placeholder="مثلاً: البوابة الرئيسية"></div>`,
    v => {
      if (!v.name.trim() || !/^\d{1,3}(\.\d{1,3}){3}$/.test(v.ip.trim())) { toast('أدخل اسماً وعنوان IP صحيحاً', 'err'); return false; }
      let areaName = v.areaSel;
      if (areaName === '__new__') {
        areaName = (v.newArea || '').trim();
        if (!areaName) { toast('اكتب اسم المنطقة الجديدة', 'err'); return false; }
        if (!areas.some(a => a.name === areaName)) areas.push({ id: uid(), name: areaName });
      }
      const o = d || { id: uid(), status: 'offline', lastLogTs: 0, userCount: 0, logCount: 0 };
      Object.assign(o, { name: v.name.trim(), ip: v.ip.trim(), port: +v.port || 4370, sn: v.sn.trim(), area: areaName });
      if (!d) db.devices.push(o); save(); render();
    }
  );
  const sel = $('#devAreaSel'), wrap = $('#devNewAreaWrap'), inp = $('#devNewAreaInp');
  if (sel && wrap) sel.addEventListener('change', () => {
    wrap.style.display = sel.value === '__new__' ? 'grid' : 'none';
    if (sel.value === '__new__' && inp) inp.focus();
  });
}
function studentForm(s) {
  let draftPhoto = (s && s.photo) || '';
  const shifts = db.shifts.map(x => `<option value="${x.id}" ${s && s.shift === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
  const photoBlock = `<div class="fld"><label>صورة الطالب</label><div class="st-photo-box">
    <div class="st-photo-prev" id="stPhotoPrev">${draftPhoto ? `<img src="${draftPhoto}" alt="">` : esc((s && s.name ? s.name : '?').trim().charAt(0))}</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button type="button" class="btn sm" id="pickPhotoBtn">اختيار صورة</button>
      <button type="button" class="btn sm danger" id="clearPhotoBtn" ${draftPhoto ? '' : 'hidden'}>إزالة الصورة</button>
    </div>
  </div></div>`;
  modal(s ? 'تعديل الطالب' : 'إضافة طالب', photoBlock + fld('رقم الطالب (نفس رقمه في الجهاز)', 'id', s && s.id, s ? 'readonly' : '') + fld('الاسم', 'name', s && s.name) + fld('رقم الجوال', 'phone', s && s.phone, 'dir="ltr" placeholder="9665xxxxxxxx"') + `<div class="fld"><label>القسم</label><select name="dept">${deptOptions(s && s.dept)}</select></div><div class="fld"><label>وقت التحضير</label><select name="shift"><option value="">الافتراضي</option>${shifts}</select></div><div class="fld" style="margin-top:4px"><label style="display:flex;align-items:center;gap:10px;cursor:pointer;font-weight:600"><input type="checkbox" name="isAdmin" ${s && s.isAdmin ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--g)"><span>صلاحية سوبر إدارة على أجهزة البصمة (قفل إعدادات الجهاز ببصمته)</span></label></div>`, v => {
    const id = normDigits(v.id);
    if (!id || !v.name.trim()) { toast('أدخل الرقم والاسم', 'err'); return false; }
    if (!s && db.students.some(x => normDigits(x.id) === id)) { toast('رقم الطالب موجود مسبقاً', 'err'); return false; }
    const photoChanged = draftPhoto !== ((s && s.photo) || '');
    // نعدّل نسخة الطالب الموجودة حالياً في البيانات (لو انعادت البيانات أثناء فتح النافذة)
    const live = s ? db.students.find(x => String(x.id) === String(s.id)) : null;
    const phone = normPhone(v.phone || '');
    const o = live || s || { id, onDevice: false }; Object.assign(o, { id, name: v.name.trim(), phone, dept: v.dept, shift: v.shift, isAdmin: !!v.isAdmin, fromDevice: false, photo: draftPhoto || '' });
    if (!live) db.students.push(o); save(); render();
    pushUsersBg([o], true);
    if (photoChanged && db.devices.length && window.api.pushUserPhoto) {
      // صورة جديدة تنرفع، وحذف الصورة ينحذف من أجهزة البصمة كمان (عن طريق الجهاز المضيف لو أنت متصل بلوحة جهاز آخر)
      window.api.pushUserPhoto({ devices: db.devices.map(d => ({ ip: d.ip, port: d.port })), userId: id, dataUrl: draftPhoto || '' }).catch(() => {});
    }
  });
  const pickBtn = $('#pickPhotoBtn'), clrBtn = $('#clearPhotoBtn'), prev = $('#stPhotoPrev');
  if (pickBtn) pickBtn.onclick = async () => {
    const dataUrl = await window.api.openPhoto();
    if (!dataUrl) return;
    draftPhoto = dataUrl;
    if (prev) prev.innerHTML = `<img src="${dataUrl}" alt="">`;
    if (clrBtn) clrBtn.hidden = false;
  };
  if (clrBtn) clrBtn.onclick = () => {
    draftPhoto = '';
    if (prev) prev.textContent = (s && s.name ? s.name : '?').trim().charAt(0);
    clrBtn.hidden = true;
  };
}
function nameForm(title, val, apply) { modal(title, fld('الاسم', 'name', val), v => { if (!v.name.trim()) return false; apply(v.name.trim()); save(); render(); }); }
function shiftForm(s) {
  modal(s ? 'تعديل وقت التحضير' : 'إضافة وقت تحضير', fld('اسم وقت التحضير', 'name', s && s.name) + fld('وقت بدء التحضير', 'prep', s ? s.prep : '05:00', 'type="time"') + fld('وقت بداية احتساب التأخير', 'lateFrom', s ? s.lateFrom : '07:00', 'type="time"') + fld('وقت انتهاء التأخير', 'lateTo', s ? s.lateTo : '09:00', 'type="time"'), v => {
    if (!v.name.trim() || !v.prep || !v.lateFrom || !v.lateTo) { toast('أكمل كل الحقول', 'err'); return false; }
    if (!(v.prep < v.lateFrom && v.lateFrom < v.lateTo)) { toast('الترتيب الصحيح: بدء التحضير ثم بداية التأخير ثم انتهاء التأخير', 'err'); return false; }
    const o = s || { id: uid() }; Object.assign(o, { name: v.name.trim(), prep: v.prep, lateFrom: v.lateFrom, lateTo: v.lateTo, start: v.lateFrom, end: (s && s.end) || '13:00', grace: 0, earlyLeave: 0 });
    if (!s) db.shifts.push(o);
    if (o.id === db.settings.defaultShift && db.settings.activeShiftPreset && SA_SHIFT_PRESETS[db.settings.activeShiftPreset]) {
      const pk = db.settings.activeShiftPreset;
      if (!db.settings.shiftPresets) db.settings.shiftPresets = {};
      db.settings.shiftPresets[pk] = Object.assign({}, SA_SHIFT_PRESETS[pk], db.settings.shiftPresets[pk] || {}, {
        name: o.name, prep: o.prep, lateFrom: o.lateFrom, lateTo: o.lateTo, start: o.start, end: o.end
      });
    }
    save(); render();
  });
}

function demoData() {
  const N = ['محمد', 'عبدالله', 'أحمد', 'خالد', 'سعود', 'فهد', 'ناصر', 'سلطان', 'يوسف', 'عبدالرحمن'], M = ['العتيبي', 'القحطاني', 'الدوسري', 'الشمري', 'الغامدي', 'الحربي', 'المطيري', 'الزهراني'];
  const dev = db.devices[0] ? db.devices[0].id : 'demo'; const dept = db.departments[0].id; const sh = db.shifts.find(s => s.id === db.settings.defaultShift) || db.shifts[0];
  const [h, m] = (sh.lateFrom || sh.start).split(':').map(Number); const ids = [];
  for (let i = 0; i < 40; i++) { const id = String(1150000000 + i * 137); ids.push(id); if (!db.students.some(s => String(s.id) === id)) db.students.push({ id, name: N[i % 10] + ' ' + N[(i * 3 + 1) % 10] + ' ' + M[i % 8], dept, shift: '' }); }
  for (let d = 0; d < 5; d++) { const day = new Date(); day.setDate(day.getDate() - d); if (L.isOffDay(L.dayKey(day.getTime()), db.settings)) continue;
    for (const id of ids) { const r = Math.random(); if (r < 0.1) continue; const mins = r < 0.35 ? Math.floor(Math.random() * 40) + 5 : -Math.floor(Math.random() * 25) - 1; const t = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m + mins, Math.floor(Math.random() * 60)).getTime(); if (t > Date.now()) continue; const k = id + '|' + t; if (!keys.has(k)) { keys.add(k); db.punches.push([id, t, dev]); } } }
}

function bulkManualAttModal(mode) {
  const list = db.students.filter(s => ui.sel.has(String(s.id)));
  if (!list.length) return toast('حدد طالباً واحداً على الأقل', 'err');
  const isAbs = mode === 'absent';
  const t = todayStr();
  modal(
    isAbs ? `تغييب يدوي لـ ${list.length} طالب` : `تحضير يدوي لـ ${list.length} طالب`,
    `<p class="note" style="margin:0 0 12px">${isAbs ? 'سيتم تسجيل الطلاب المحددين كغائبين يدوياً في التاريخ المختار (حتى لو كان لهم بصمة على الجهاز).' : 'سيتم تسجيل الطلاب المحددين كحاضرين يدوياً في التاريخ المختار.'}</p>` +
    fld('التاريخ', 'day', t, 'type="date"') +
    `<div class="fld" style="margin-top:6px"><label>الإجراء</label><select name="act">
      <option value="${mode}" selected>${isAbs ? 'تسجيل غياب يدوي' : 'تسجيل حضور يدوي'}</option>
      <option value="clear">إلغاء التعديل اليدوي (العودة للبصمة)</option>
    </select></div>`,
    v => {
      const day = v.day || t;
      if (!db.manualAtt || typeof db.manualAtt !== 'object') db.manualAtt = {};
      for (const s of list) {
        const k = String(s.id) + '|' + day;
        if (v.act === 'clear') delete db.manualAtt[k];
        else db.manualAtt[k] = { status: v.act === 'absent' ? 'absent' : 'present', at: Date.now() };
      }
      addLog('edit', v.act === 'clear' ? `إلغاء التعديل اليدوي لـ ${list.length} طالب (${day})` : `${v.act === 'absent' ? 'تغييب' : 'تحضير'} يدوي لـ ${list.length} طالب (${day})`);
      ui.sel.clear();
      save(); flushSave(); render();
      toast(v.act === 'clear' ? 'تم إلغاء التعديل اليدوي' : (v.act === 'absent' ? `تم تغييب ${list.length} طالب يدوياً ليوم ${day}` : `تم تحضير ${list.length} طالب يدوياً ليوم ${day}`), 'ok');
    },
    isAbs ? 'تأكيد التغييب' : 'تأكيد التحضير'
  );
}

function updateBulkBar() {
  const bar = $('#bulkBar');
  if (bar) {
    bar.innerHTML = ui.sel.size ? `<div class="bulk-inline"><b>تم تحديد ${ui.sel.size} طالب</b><button class="btn sm" data-act="bulkMarkPresent">تحضير يدوي</button><button class="btn sm danger" data-act="bulkMarkAbsent">تغييب يدوي</button><button class="btn sm" data-act="bulkPush">مزامنة للأجهزة</button><button class="btn sm ghost" data-act="bulkExport">تصدير Excel</button><button class="btn sm" data-act="bulkDept">تغيير القسم</button><button class="btn sm" data-act="bulkShift">تغيير وقت التحضير</button><button class="btn sm danger" data-act="bulkDel">حذف المحدد</button><button class="btn sm ghost" data-act="clearSel">إلغاء التحديد</button></div>` : '';
  }
  const sa = $('[data-selall]');
  if (sa) sa.checked = ui.filt.length > 0 && ui.filt.every(i => ui.sel.has(i));
  document.querySelectorAll('[data-sel]').forEach(cb => { cb.checked = ui.sel.has(cb.dataset.sel); });
}
function updateDeptBulkBar() {
  const bar = $('#deptBulkBar');
  if (bar) {
    bar.innerHTML = ui.deptSel.size ? `<div class="bulk-inline"><b>تم تحديد ${ui.deptSel.size} قسم</b><button class="btn sm danger" data-act="bulkDelDept">حذف المحدد</button><button class="btn sm ghost" data-act="clearDeptSel">إلغاء التحديد</button></div>` : '';
  }
  const sa = $('[data-dselall]');
  if (sa) sa.checked = ui.deptFilt.length > 0 && ui.deptFilt.every(i => ui.deptSel.has(i));
  document.querySelectorAll('[data-dsel]').forEach(cb => { cb.checked = ui.deptSel.has(cb.dataset.dsel); });
}

function fillQsList() {
  const listEl = $('#qsList'); if (!listEl) return;
  const q = (ui.qsQuery || '').trim();
  const items = [];
  const settingShortcuts = [
    ['لغة التطبيق / Language', 'settings', 'إعداد'],
    ['أفضل أداء (وضع الأجهزة الضعيفة)', 'settings', 'إعداد'],
    ['تنسيق الوقت 12 / 24 ساعة', 'settings', 'إعداد'],
    ['قفل التطبيق بكلمة مرور', 'settings', 'إعداد'],
    ['وضع المظهر (فاتح / غامق) والألوان', 'appearance', 'مظهر'],
    ['حجم الخط واستدارة الحواف', 'appearance', 'مظهر'],
    ['تثبيت عنوان IP ومنفذ ADMS', 'adms', 'السيرفر'],
    ['المزامنة التلقائية للأجهزة', 'adms', 'السيرفر'],
    ['أيام الإجازة الأسبوعية والإجازات الرسمية', 'shifts', 'حضور'],
    ['التحميل التلقائي للتحديثات', 'updates', 'تحديث'],
    ['وضع الاتصال وكلمة مرور المشاركة', 'share', 'مشاركة'],
    ['السيرفر المحلي (شبكة افتراضية / VPN)', 'share', 'الشبكة'],
    ['رمز التنشيط والأيام المتبقية', 'about', 'حول']
  ];
  for (const p of ALL_PAGES) items.push({ label: p[2], page: p[0], cat: 'صفحة' });
  for (const [label, page, cat] of settingShortcuts) items.push({ label, page, cat });
  if (q && db && Array.isArray(db.students)) {
    let added = 0;
    for (const s of db.students) {
      if (L.matchQuery(s.name + ' ' + s.id, q)) {
        items.push({ label: `${s.name} (${s.id})`, page: 'students', cat: 'طالب', qStudent: s.id });
        if (++added >= 8) break;
      }
    }
  }
  const matched = q ? items.filter(x => L.matchQuery(x.label + ' ' + x.cat, q)) : items.slice(0, 14);
  listEl.innerHTML = matched.length ? matched.slice(0, 18).map((x, idx) =>
    `<button class="qs-item ${idx === 0 ? 'on' : ''}" data-qspage="${esc(x.page)}" data-qsst="${esc(x.qStudent || '')}"><span>${esc(trUi(x.label))}</span><span class="qs-cat">${esc(trUi(x.cat))}</span></button>`
  ).join('') : `<div class="note" style="padding:14px;text-align:center">لا توجد نتائج مطابقة</div>`;
  listEl.querySelectorAll('.qs-item').forEach(btn => {
    btn.onclick = () => {
      const pg = btn.dataset.qspage, st = btn.dataset.qsst;
      A.closeQuickSearch();
      if (st) ui.f.sq = st;
      go(pg);
    };
  });
}

document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && (e.code === 'KeyK' || (e.key && e.key.toLowerCase() === 'k'))) {
    e.preventDefault();
    ui.quickSearch ? A.closeQuickSearch() : A.openQuickSearch();
    return;
  }
  if (ui.quickSearch && e.key === 'Escape') { e.preventDefault(); A.closeQuickSearch(); return; }
  if ($('#sharePinInp') && e.key === 'Enter') { e.preventDefault(); A.submitSharePin(); return; }
  if ($('#activationScreen') && $('#actInp') && e.key === 'Enter') { e.preventDefault(); A.activateApp(); return; }
  if (ui.locked && e.key === 'Enter') { e.preventDefault(); A.unlockApp(); return; }
  if (ui.liveMode && e.key === 'Escape') { e.preventDefault(); A.closeLive(); return; }
  if (ui.page === 'students' && e.ctrlKey && e.altKey && (e.code === 'KeyH' || (e.key && e.key.toLowerCase() === 'h'))) {
    e.preventDefault();
    ui.showAlwaysPresent = !ui.showAlwaysPresent;
    render();
  }
});
document.addEventListener('click', e => {
  const g = e.target.closest('[data-go]'); if (g) return go(g.dataset.go, g.dataset.home === '1');
  const tb = e.target.closest('[data-tab]'); if (tb) return go(TABS[tb.dataset.tab].pages[0][0]);
  const a = e.target.closest('[data-act]'); if (a && A[a.dataset.act]) A[a.dataset.act](a);
});
let filterDebT = null;
function onField(e, debounce = false) {
  const k = e.target.dataset && e.target.dataset.f; if (!k) return;
  ui.f[k] = e.target.value; ui.limit = 80;
  if (debounce) { clearTimeout(filterDebT); filterDebT = setTimeout(() => render(), 180); }
  else render();
}
document.addEventListener('input', e => {
  if (e.target.id === 'lanManualIp') { ui.lanManualIp = e.target.value; return; }
  if (e.target.type === 'text' || (e.target.tagName === 'INPUT' && !e.target.type)) onField(e, true);
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset && t.dataset.actChg && A[t.dataset.actChg]) return A[t.dataset.actChg](t);
  if (t.dataset && t.dataset.set) { A.saveSettings(t, true); return; }
  if (t.dataset && t.dataset.attset) {
    db.settings.weekend = [...document.querySelectorAll('[data-attset=wk]:checked')].map(x => +x.value);
    const holEl = $('[data-attset=hol]');
    if (holEl) db.settings.holidays = holEl.value.split('\n').map(x => x.trim()).filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x));
    save(); return;
  }
  if (t.dataset && t.dataset.sel !== undefined) { t.checked ? ui.sel.add(t.dataset.sel) : ui.sel.delete(t.dataset.sel); return updateBulkBar(); }
  if (t.hasAttribute && t.hasAttribute('data-selall')) { ui.filt.forEach(i => t.checked ? ui.sel.add(i) : ui.sel.delete(i)); return updateBulkBar(); }
  if (t.dataset && t.dataset.dsel !== undefined) { t.checked ? ui.deptSel.add(t.dataset.dsel) : ui.deptSel.delete(t.dataset.dsel); return updateDeptBulkBar(); }
  if (t.hasAttribute && t.hasAttribute('data-dselall')) { ui.deptFilt.forEach(i => t.checked ? ui.deptSel.add(i) : ui.deptSel.delete(i)); return updateDeptBulkBar(); }
  onField(e, false);
});

// ---------- تفاعل الإحصائيات (Tooltip + Donut) ----------
const tipEl = document.createElement('div');
tipEl.className = 'chart-tip';
tipEl.hidden = true;
document.body.appendChild(tipEl);

function hideTip() {
  tipEl.hidden = true;
  document.querySelectorAll('.donut.dim').forEach(resetDonut);
}
function trUi(s) { return (db && db.settings && db.settings.lang === 'en' && window.I18N) ? window.I18N.tr(s) : s; }
function resetDonut(d) {
  if (!d) return;
  d.classList.remove('dim');
  d.querySelectorAll('.hi').forEach(x => x.classList.remove('hi'));
  const num = d.querySelector('.d-num'), sub = d.querySelector('.d-sub');
  if (num) { num.textContent = d.dataset.total || '0'; num.setAttribute('fill', 'var(--ink)'); }
  if (sub) sub.textContent = trUi('الإجمالي');
}
window.addEventListener('blur', hideTip);
document.addEventListener('scroll', hideTip, true);
document.addEventListener('mouseover', e => {
  const el = e.target.closest('[data-tip]');
  if (!el) return;
  const col = el.dataset.col || '#7600C9';
  tipEl.innerHTML = `<i style="background:${col}"></i><span>${esc(trUi(el.dataset.tip))}</span>`;
  tipEl.hidden = false;
  const d = el.closest('.donut');
  if (d && el.dataset.idx !== undefined) {
    d.classList.add('dim');
    d.querySelectorAll('.hi').forEach(x => x.classList.remove('hi'));
    d.querySelectorAll(`[data-idx="${el.dataset.idx}"]`).forEach(x => x.classList.add('hi'));
    const num = d.querySelector('.d-num'), sub = d.querySelector('.d-sub');
    if (num) { num.textContent = el.dataset.val; num.setAttribute('fill', col); }
    if (sub) sub.textContent = trUi(el.dataset.lbl);
  }
});
document.addEventListener('mousemove', e => {
  if (!e.target.closest('[data-tip]')) {
    if (!tipEl.hidden) hideTip();
    return;
  }
  if (tipEl.hidden) return;
  const x = Math.max(12, Math.min(window.innerWidth - tipEl.offsetWidth - 12, e.clientX + 14));
  const y = Math.max(12, e.clientY - tipEl.offsetHeight - 12);
  tipEl.style.left = x + 'px';
  tipEl.style.top = y + 'px';
});
document.addEventListener('mouseout', e => {
  const el = e.target.closest('[data-tip]');
  if (!el) return;
  if (e.relatedTarget && el.contains(e.relatedTarget)) return;
  if (!e.relatedTarget || !e.relatedTarget.closest('[data-tip]')) hideTip();
  else {
    const d = el.closest('.donut');
    if (d && !d.contains(e.relatedTarget)) resetDonut(d);
  }
});

// ---------- تحريك حر وتغيير حجم البطاقات (مع منع التداخل ودفع البطاقات) + ترتيب القائمة الجانبية ----------
let dragSid = null, dashAct = null;

function resolveCollisions(activeId, canvas) {
  const ab = db.settings.absenceEnabled !== false;
  const vis = getDashLayout().filter(w => w.visible && ((w.id !== 'absentList' && w.id !== 'kpiAbsent') || ab));
  const PUSH_GAP_X = 1.0, PUSH_GAP_Y = 12;
  // Only count as overlap when cards genuinely cover each other (not merely touching/close)
  const overlaps = (a, b) =>
    a.x < b.x + b.w - 0.6 &&
    a.x + a.w > b.x + 0.6 &&
    a.y < b.y + b.h - 6 &&
    a.y + a.h > b.y + 6;

  const fixed = new Set([activeId]);
  const queue = [vis.find(w => w.id === activeId)].filter(Boolean);
  let guard = 0;

  while (queue.length && guard++ < 40) {
    const a = queue.shift();
    for (const b of vis) {
      if (b.id === a.id || fixed.has(b.id)) continue;
      if (!overlaps(a, b)) continue;
      // Gently push b just past a with minimum distance (preferring down when vertical overlap is small)
      const opts = [];
      const nyDown = a.y + a.h + PUSH_GAP_Y;
      opts.push({ x: b.x, y: nyDown, cost: Math.abs(nyDown - b.y) });
      const nyUp = a.y - b.h - PUSH_GAP_Y;
      if (nyUp >= 0) opts.push({ x: b.x, y: nyUp, cost: Math.abs(nyUp - b.y) * 1.15 });
      const nxRight = a.x + a.w + PUSH_GAP_X;
      if (nxRight + b.w <= 100) opts.push({ x: nxRight, y: b.y, cost: Math.abs(nxRight - b.x) * 8 });
      const nxLeft = a.x - b.w - PUSH_GAP_X;
      if (nxLeft >= 0) opts.push({ x: nxLeft, y: b.y, cost: Math.abs(nxLeft - b.x) * 8 });

      opts.sort((p, q) => p.cost - q.cost);
      const best = opts[0];
      b.x = Math.round(best.x * 2) / 2;
      b.y = Math.max(0, Math.round(best.y / 8) * 8);
      fixed.add(b.id);
      queue.push(b);
    }
  }
  for (let pass = 0; pass < 6; pass++) {
    let moved = false;
    for (let i = 0; i < vis.length; i++) {
      for (let j = i + 1; j < vis.length; j++) {
        const a = vis[i], b = vis[j];
        if (!overlaps(a, b)) continue;
        const mover = b.id === activeId ? a : (a.id === activeId ? b : (a.y <= b.y ? b : a));
        const stay = mover === a ? b : a;
        mover.y = Math.round((stay.y + stay.h + PUSH_GAP_Y) / 8) * 8;
        moved = true;
      }
    }
    if (!moved) break;
  }
  let maxBottom = 620;
  for (const w of vis) {
    const el = canvas.querySelector(`.dw[data-wid="${w.id}"]`);
    if (el && w.id !== activeId) {
      el.style.left = w.x + '%';
      el.style.top = w.y + 'px';
    }
    maxBottom = Math.max(maxBottom, w.y + w.h + 80);
  }
  canvas.style.minHeight = maxBottom + 'px';
}

document.addEventListener('mousedown', e => {
  if (!ui.editDash || ui.page !== 'dashboard') return;
  if (e.target.closest('button')) return;
  const h = e.target.closest('.rz');
  const mv = e.target.closest('[data-move]');
  if (!h && !mv) return;
  const dw = (h || mv).closest('.dw');
  const canvas = dw && dw.closest('.dash-canvas');
  if (!dw || !canvas) return;
  e.preventDefault();
  e.stopPropagation();
  hideTip();
  const wObj = getDashLayout().find(x => x.id === dw.dataset.wid);
  if (!wObj) return;
  const cw = canvas.getBoundingClientRect().width || 1;
  const mode = h ? 'resize' : 'move';
  const dir = h ? h.dataset.rz : '';
  dashAct = {
    mode, dir, dw, canvas, wObj, cw,
    startX: e.clientX, startY: e.clientY,
    ox: wObj.x, oy: wObj.y, ow: wObj.w, oh: wObj.h
  };
  dw.classList.add(mode === 'move' ? 'moving' : 'resizing');
});

document.addEventListener('mousemove', e => {
  if (!dashAct) return;
  const s = dashAct;
  const dxPct = ((e.clientX - s.startX) / s.cw) * 100;
  const dy = e.clientY - s.startY;
  const snapP = v => Math.round(v * 2) / 2; // 0.5% smooth snap
  const snapY = v => Math.round(v / 8) * 8; // 8px vertical snap

  if (s.mode === 'move') {
    const nx = Math.max(0, Math.min(100 - s.ow, snapP(s.ox + dxPct)));
    const ny = Math.max(0, snapY(s.oy + dy));
    s.wObj.x = nx; s.wObj.y = ny;
    s.dw.style.left = nx + '%';
    s.dw.style.top = ny + 'px';
  } else {
    let { ox: nx, oy: ny, ow: nw, oh: nh } = s;
    const minW = 14, minH = 84;
    if (s.dir.includes('r')) {
      nw = Math.max(minW, Math.min(100 - nx, snapP(s.ow + dxPct)));
    }
    if (s.dir.includes('l')) {
      const maxX = s.ox + s.ow - minW;
      nx = Math.max(0, Math.min(maxX, snapP(s.ox + dxPct)));
      nw = snapP(s.ox + s.ow - nx);
    }
    if (s.dir.includes('b')) {
      nh = Math.max(minH, snapY(s.oh + dy));
    }
    if (s.dir.includes('t')) {
      const maxY = s.oy + s.oh - minH;
      ny = Math.max(0, Math.min(maxY, snapY(s.oy + dy)));
      nh = s.oy + s.oh - ny;
    }
    s.wObj.x = nx; s.wObj.y = ny; s.wObj.w = nw; s.wObj.h = nh;
    s.dw.style.left = nx + '%';
    s.dw.style.top = ny + 'px';
    s.dw.style.width = nw + '%';
    s.dw.style.height = nh + 'px';
  }
  const bottom = s.wObj.y + s.wObj.h + 80;
  if (bottom > parseFloat(s.canvas.style.minHeight || '620')) {
    s.canvas.style.minHeight = bottom + 'px';
  }
});

document.addEventListener('mouseup', () => {
  if (!dashAct) return;
  const { dw, wObj, canvas } = dashAct;
  dw.classList.remove('moving', 'resizing');
  dashAct = null;
  resolveCollisions(wObj.id, canvas);
  saveLocalUiPrefs();
  if (!isConnectedClient()) save();
});

document.addEventListener('dragstart', e => {
  const nr = e.target.closest('.nav-row[draggable="true"]');
  if (!nr) return;
  dragSid = nr.dataset.sid;
  nr.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
  try { e.dataTransfer.setData('text/plain', dragSid); } catch {}
});
document.addEventListener('dragover', e => {
  if (!dragSid) return;
  const nr = e.target.closest('.nav-row');
  if (!nr || nr.dataset.sid === dragSid) return;
  e.preventDefault();
  document.querySelectorAll('.nav-row.drag-over').forEach(x => { if (x !== nr) x.classList.remove('drag-over'); });
  nr.classList.add('drag-over');
});
document.addEventListener('dragleave', e => {
  const nr = e.target.closest('.nav-row');
  if (nr && (!e.relatedTarget || !nr.contains(e.relatedTarget))) nr.classList.remove('drag-over');
});
document.addEventListener('drop', e => {
  if (!dragSid) return;
  const target = e.target.closest('.nav-row');
  if (!target || target.dataset.sid === dragSid) return;
  e.preventDefault();
  const hs = getHomeSide();
  const fromIdx = hs.indexOf(dragSid), toIdx = hs.indexOf(target.dataset.sid);
  if (fromIdx >= 0 && toIdx >= 0) {
    const [item] = hs.splice(fromIdx, 1);
    hs.splice(toIdx, 0, item);
    saveLocalUiPrefs(); if (!isConnectedClient()) save(); render();
  }
});
document.addEventListener('dragend', () => {
  dragSid = null;
  document.querySelectorAll('.dragging,.drag-over').forEach(x => x.classList.remove('dragging', 'drag-over'));
});

// ---------- تشغيل ----------
(async function init() {
  try { ui.upd.current = await window.api.version(); } catch {}
  try { ui.autoLaunch = await window.api.getAutoLaunch(); } catch {}
  try { if (window.api.shareStatus) ui.shareSt = await window.api.shareStatus(); } catch {}
  try { if (window.api.admsStatus) ui.admsSt = await window.api.admsStatus(); } catch {}
  if (window.api.onShareUpdate) window.api.onShareUpdate(st => { ui.shareSt = st; if (ui.page === 'share') render(); });
  if (window.api.onShareRevoked) window.api.onShareRevoked(async d => {
    ui.versionLock = null;
    ui.hostOffline = false;
    try { if (window.api.shareStatus) ui.shareSt = await window.api.shareStatus(); } catch {}
  try { if (window.api.admsStatus) ui.admsSt = await window.api.admsStatus(); } catch {}
    toast((d && d.error) || 'تم إلغاء صلاحية الاتصال من الجهاز الرئيسي', 'err');
    if (!isConnectedClient()) {
      const localDb = await window.api.load();
      if (localDb && !localDb._remoteOffline && !localDb._versionMismatch && !localDb._unauthorized) applyLoadedDb(localDb, true);
    }
    renderOverlays();
    render();
  });
  if (window.api.onShareVersionMismatch) window.api.onShareVersionMismatch(d => {
    ui.hostOffline = false;
    ui.versionLock = d || { hostVersion: '', clientVersion: ui.upd.current };
    renderOverlays();
  });
  if (window.api.onShareHostOffline) window.api.onShareHostOffline(async off => {
    ui.hostOffline = !!off;
    if (!off && isConnectedClient()) {
      const fresh = await window.api.load();
      if (fresh && !fresh._remoteOffline && !fresh._versionMismatch && !fresh._unauthorized) applyLoadedDb(fresh, true);
      render();
    } else {
      renderOverlays();
    }
  });
  const shareSig = st => st ? JSON.stringify({
    cm: st.connectMode,
    peers: (st.peers || []).map(p => p.hostId + '|' + p.ip + '|' + p.hostName),
    reqs: (st.requests || []).map(r => r.clientId + '|' + r.status + '|' + r.pin),
    clients: (st.clients || []).map(c => c.clientId)
  }) : '';
  setInterval(async () => {
    const ae = document.activeElement;
    const typingShare = ae && (ae.id === 'sharePinInp' || ae.id === 'manualHostIp' || ae.id === 'actInp' || ae.id === 'shareAuthPassInp');
    if (ui.connectFlow.step === 'waiting' && window.api.sharePollConnect) {
      const r = await window.api.sharePollConnect();
      if (r && r.status === 'pin_ready') {
        ui.connectFlow.step = 'pin';
        render();
      } else if (r && r.status === 'rejected') {
        ui.connectFlow.step = 'pick';
        ui.connectFlow.err = 'تم رفض الطلب من الجهاز الرئيسي';
        render();
      } else if (r && r.status === 'approved') {
        ui.shareSt = await window.api.shareStatus();
        ui.connectFlow = { open: false, step: 'pick', hostIp: '', hostName: '', err: '' };
        const fresh = await window.api.load();
        if (fresh) { db = fresh; indexKeys(); }
        render();
      }
    } else if (!typingShare && ui.connectFlow.step !== 'pin' && ui.connectFlow.step !== 'password' && (ui.page === 'share' || ui.connectFlow.open) && window.api.shareStatus) {
      const active = document.activeElement;
      if (!active || active.id !== 'lanManualIp') {
        const st = await window.api.shareStatus();
        if (shareSig(ui.shareSt) !== shareSig(st)) { ui.shareSt = st; render(); }
      }
    }
  }, 2500);
  if (window.api.onUpdateProgress) window.api.onUpdateProgress(d => { ui.upd.pct = d.pct || 0; if (ui.versionLock) renderOverlays(); else if (ui.page === 'updates') render(); });
  if (window.api.onDbReload) window.api.onDbReload(() => reloadDbSafely());
  if (window.api.onNavigate) window.api.onNavigate(page => { if (page && PAGES[page]) go(page); });
  if (window.api.onRtPunch) window.api.onRtPunch(({ deviceId, userId, timeMs }) => {
    if (!db) return;
    const k = userId + '|' + timeMs;
    if (keys.has(k)) return;
    keys.add(k);
    db.punches.push([userId, timeMs, deviceId]);
    const st = db.students.find(s => String(s.id) === String(userId));
    const nm = st ? st.name : userId;
    save();
    if (!(ui.page === 'dashboard' && !ui.editDash && patchDashboardLive())) render();
    toast(`بصمة فورية: ${nm}`, 'ok');
    if (window.api.notify) window.api.notify('بصمة فورية — HawazinTime', `${nm} — ${fmtTime(timeMs, true)}`, 'punches');
  });
  db = await window.api.load();
  if (db && db._versionMismatch) {
    ui.versionLock = { hostVersion: db.hostVersion || '', clientVersion: ui.upd.current };
    db = seed();
    db._versionMismatch = true;
  } else if (db && db._remoteOffline) {
    ui.hostOffline = true;
    db = seed();
    db._remoteOffline = true;
  } else if (!db) {
    db = seed();
    if (!isConnectedClient()) {
      await window.api.save(db);
      const first = await window.api.load();
      if (first && !first._remoteOffline && !first._versionMismatch && Array.isArray(first.students)) db = first;
    }
  }
  applyLoadedDb(db, false);
  db.settings = Object.assign({ weekend: [5, 6], holidays: [], defaultShift: db.shifts[0].id, minGap: 20, autoSyncSec: 60, absenceEnabled: true }, db.settings);
  if (window.api.onAdmsProgress) {
    window.api.onAdmsProgress(st => {
      ui.admsSt = st;
      if (ui.admsTransfer.active && (!st.totalPending && !st.pullActive)) {
        ui.admsTransfer.active = false;
      }
      if (ui.page === 'dashboard' || ui.page === 'devices' || ui.page === 'adms' || ui.page === 'students') render();
    });
  }
  if (window.api.admsStatus) {
    const admsSig = o => JSON.stringify(o, (k, v) => (k === 'lastSeen' ? undefined : v));
    let admsPollTicks = 0;
    setInterval(() => {
      admsPollTicks++;
      if (isPerfMode() && (admsPollTicks % 3 !== 0)) return;
      if (ui.page === 'dashboard' || ui.page === 'devices' || ui.page === 'adms') {
        ui._admsFetchAt = Date.now();
        window.api.admsStatus().then(st => {
          if (ui.page === 'dashboard') {
            const devSig = x => JSON.stringify(((x && x.devices) || []).map(d => d.sn + '|' + d.state).sort());
            if (devSig(ui.admsSt) !== devSig(st)) { ui.admsSt = st; render(); }
            else ui.admsSt = st;
          } else if (admsSig(ui.admsSt) !== admsSig(st)) {
            ui.admsSt = st; render();
          } else ui.admsSt = st;
        }).catch(() => {});
      }
    }, 5000);
  }
  if (window.api.onLockOnClose) {
    window.api.onLockOnClose(() => {
      if (db && db.settings && db.settings.appLock && db.settings.appLock.enabled && db.settings.appLock.password) {
        ui.locked = true; ui.liveMode = false; renderOverlays();
      }
    });
  }
  let lastActivityTs = Date.now();
  const markActive = () => { lastActivityTs = Date.now(); };
  ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll'].forEach(ev => window.addEventListener(ev, markActive, { passive: true }));
  setInterval(() => {
    if (!db || !db.settings || !db.settings.appLock) return;
    const lk = db.settings.appLock;
    if (!lk.enabled || !lk.password || lk.autoLockEnabled === false || ui.locked) return;
    const min = Math.max(1, Number(lk.autoLockMin) || 30);
    if (Date.now() - lastActivityTs >= min * 60000) {
      ui.locked = true; ui.liveMode = false; renderOverlays();
    }
  }, 20000);
  if (db.settings.appLock && db.settings.appLock.enabled && db.settings.appLock.password) ui.locked = true;
  getTg();
  db.shifts.forEach(x => { if (!x.lateFrom) { const m = L.toMin(x.start) + (x.grace || 0); x.lateFrom = L.pad(Math.floor(m / 60)) + ':' + L.pad(m % 60); x.prep = '05:00'; x.lateTo = '09:00'; } });
  indexKeys(); render();
  const tick = () => {
    const d = new Date();
    const txt = `${L.dayKey(d.getTime())}  ${fmtTime(d.getTime(), true)}`;
    $('#clock').textContent = txt;
    const lc = $('#liveClock'); if (lc) lc.textContent = txt;
  };
  tick(); setInterval(tick, 1000);
  setInterval(() => { if (ui.page === 'sms') fetchSmsBalanceAuto(true); }, 60000);
  const splashHtml = $('#splash') ? $('#splash').outerHTML : '';
  let splashT1 = null, splashT2 = null;
  function playSplash(ms = 3650, fresh = true) {
    if (!splashHtml) return;
    clearTimeout(splashT1); clearTimeout(splashT2);
    if (isPerfMode()) {
      const old = $('#splash');
      if (old) old.remove();
      return;
    }
    if (fresh) {
      const old = $('#splash');
      if (old) old.remove();
      document.body.insertAdjacentHTML('beforeend', splashHtml);
    }
    splashT1 = setTimeout(() => {
      const sp = $('#splash');
      if (sp) { sp.classList.add('out'); splashT2 = setTimeout(() => sp.remove(), 600); }
    }, ms);
  }
  playSplash(3650, false);
  if (window.api.onReplaySplash) window.api.onReplaySplash(() => playSplash(3650, true));
  setTimeout(async () => {
    try {
      const r = await window.api.checkUpdate();
      if (r && r.ok && r.hasUpdate) {
        Object.assign(ui.upd, { state: 'available', current: r.current || ui.upd.current, latest: r.latest, notes: r.notes || '', downloadUrl: r.downloadUrl, assetSize: r.assetSize || 0, noRelease: false });
        if (db.settings && db.settings.autoDownloadUpdates && r.downloadUrl && window.api.downloadUpdateOnly) {
          ui.upd.state = 'downloading'; ui.upd.pct = 0; render();
          const dl = await window.api.downloadUpdateOnly(r.downloadUrl, r.latest);
          if (dl && dl.ok && dl.filePath) {
            ui.upd.state = 'ready'; ui.upd.readyFile = dl.filePath;
            toast(`تم تحميل التحديث v${r.latest} — اضغط إعادة تشغيل للتثبيت`, 'ok');
            render();
          } else {
            ui.upd.state = 'available'; render();
          }
        } else {
          toast(`يتوفر تحديث جديد v${r.latest} — افتح النظام ← التحديث`, 'ok');
          if (window.api.notify) window.api.notify('تحديث جديد — HawazinTime', `يتوفر الإصدار v${r.latest} للتثبيت`, 'updates');
          render();
        }
      }
    } catch {}
  }, 4800);
})();
})();
