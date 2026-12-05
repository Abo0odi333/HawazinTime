// منطق الحضور والتأخير والغياب - يعمل في المتصفح وفي Node
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Logic = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const pad = n => String(n).padStart(2, '0');
  const dayKey = ms => { const d = new Date(ms); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  const hm = ms => { const d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); };
  const toMin = s => { const [h, m] = String(s || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0); };
  const parseDay = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parseDay(s); d.setDate(d.getDate() + n); return dayKey(d.getTime()); };
  const fmtMin = m => { m = Math.max(0, Math.round(m)); const h = Math.floor(m / 60), r = m % 60; return h ? h + ' س ' + r + ' د' : r + ' د'; };

  const normAr = s => String(s || '').toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ').trim();
  const matchQuery = (text, q) => {
    const nq = normAr(q);
    if (!nq) return true;
    const nt = normAr(text);
    return nq.split(' ').every(tok => nt.includes(tok));
  };

  // فهرس البصمات: userId -> day -> [ms...]
  function indexPunches(punches) {
    const idx = new Map();
    for (const p of punches) {
      const u = String(p[0]), t = p[1], k = dayKey(t);
      let byDay = idx.get(u); if (!byDay) idx.set(u, byDay = new Map());
      let arr = byDay.get(k); if (!arr) byDay.set(k, arr = []);
      arr.push(t);
    }
    for (const byDay of idx.values()) for (const arr of byDay.values()) arr.sort((a, b) => a - b);
    return idx;
  }

  function isOffDay(dayStr, settings) {
    const wd = parseDay(dayStr).getDay();
    return (settings.weekend || []).includes(wd) || (settings.holidays || []).includes(dayStr);
  }

  const modOf = ms => { const d = new Date(ms); return d.getHours() * 60 + d.getMinutes(); };
  // الوردية: prep = بدء التحضير، lateFrom = بداية احتساب التأخير، lateTo = انتهاء التأخير، end = نهاية الدوام
  function evalDay(shift, times, dayStr, nowMs, minGapMin, noAbsent) {
    const prep = toMin(shift.prep || '00:00'), lateFrom = toMin(shift.lateFrom || shift.start), lateTo = toMin(shift.lateTo || '23:59'), endMin = toMin(shift.end);
    const today = dayStr === dayKey(nowMs);
    const valid = (times || []).filter(t => modOf(t) >= prep);
    const first = valid.find(t => noAbsent || modOf(t) <= lateTo);
    if (first === undefined) {
      if (noAbsent) return { status: 'none' };
      if (today && modOf(nowMs) <= lateTo) return { status: 'pending' };
      return { status: 'absent' };
    }
    const lateMin = Math.max(0, modOf(first) - lateFrom);
    const after = valid.filter(t => t > first), last = after.length ? after[after.length - 1] : null;
    const hasOut = last !== null && last - first >= (minGapMin || 20) * 60000;
    const earlyMin = hasOut ? Math.max(0, (endMin - (shift.earlyLeave || 0)) - modOf(last)) : 0;
    return { status: lateMin > 0 ? 'late' : 'present', first, last: hasOut ? last : null, lateMin, earlyMin, count: valid.length };
  }

  // تقرير: صف لكل طالب لكل يوم
  function buildReport(db, from, to, opts) {
    opts = opts || {};
    const now = opts.now || Date.now();
    const idx = indexPunches(db.punches);
    const shifts = Object.fromEntries(db.shifts.map(s => [s.id, s]));
    const defShift = shifts[db.settings.defaultShift] || db.shifts[0];
    const depts = Object.fromEntries(db.departments.map(d => [d.id, d.name]));
    const rows = [];
    const lastDay = dayKey(now);
    for (let d = from; d <= to; d = addDays(d, 1)) {
      if (d > lastDay) continue;
      const offDay = isOffDay(d, db.settings);
      if (offDay && !opts.includeOffDayPunches) continue;
      for (const s of db.students) {
        if (opts.dept && s.dept !== opts.dept) continue;
        if (opts.q && !matchQuery(s.name + ' ' + s.id, opts.q)) continue;
        const shift = shifts[s.shift] || defShift;
        const times = (idx.get(String(s.id)) || new Map()).get(d);
        if (offDay && (!times || !times.length)) continue;
        let r = evalDay(shift, times, d, now, db.settings.minGap, offDay || db.settings.absenceEnabled === false);
        if (s.alwaysPresent && !offDay) {
          const [ph, pm] = String(shift.prep || '05:00').split(':').map(Number);
          const pd = parseDay(d); pd.setHours(ph || 0, pm || 0, 0, 0);
          r = { status: 'present', first: r.first || pd.getTime(), last: null, lateMin: 0, earlyMin: 0, count: r.count || 1 };
        }
        if (r.status === 'none') continue;
        rows.push(Object.assign({ date: d, id: s.id, name: s.name, dept: depts[s.dept] || '-', shift: shift.name }, r));
      }
    }
    return rows;
  }

  function summarize(rows) {
    const o = { present: 0, late: 0, absent: 0, pending: 0, early: 0 };
    for (const r of rows) { o[r.status]++; if (r.earlyMin > 0) o.early++; }
    return o;
  }

  // ملخص شهري لكل طالب
  function monthly(rows) {
    const m = new Map();
    for (const r of rows) {
      let x = m.get(r.id); if (!x) m.set(r.id, x = { id: r.id, name: r.name, dept: r.dept, present: 0, late: 0, absent: 0, lateMin: 0, earlyMin: 0 });
      if (r.status === 'absent') x.absent++; else if (r.status === 'late') { x.late++; x.present++; x.lateMin += r.lateMin; } else if (r.status === 'present') x.present++;
      x.earlyMin += r.earlyMin || 0;
    }
    return [...m.values()];
  }

  return { pad, dayKey, hm, toMin, parseDay, addDays, fmtMin, matchQuery, indexPunches, buildReport, summarize, monthly, isOffDay };
});
