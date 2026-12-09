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
    for (const p of (punches || [])) {
      const u = String(p[0]), t = p[1], k = dayKey(t);
      let byDay = idx.get(u); if (!byDay) idx.set(u, byDay = new Map());
      let arr = byDay.get(k); if (!arr) byDay.set(k, arr = []);
      arr.push(t);
    }
    for (const byDay of idx.values()) for (const arr of byDay.values()) arr.sort((a, b) => a - b);
    return idx;
  }

  function isOffDay(dayStr, settings) {
    const s = settings || {};
    const wd = parseDay(dayStr).getDay();
    return (s.weekend || []).includes(wd) || (s.holidays || []).includes(dayStr);
  }

  const modOf = ms => { const d = new Date(ms); return d.getHours() * 60 + d.getMinutes(); };
  // الوردية: prep = بدء التحضير، lateFrom = بداية احتساب التأخير، lateTo = انتهاء التأخير، end = نهاية الدوام
  function evalDay(shift, times, dayStr, nowMs, minGapMin, noAbsent) {
    shift = shift || { prep: '06:00', lateFrom: '07:00', lateTo: '08:30', end: '13:30' };
    const prep = toMin(shift.prep || '00:00'), lateFrom = toMin(shift.lateFrom || shift.start), lateTo = toMin(shift.lateTo || '23:59'), endMin = toMin(shift.end);
    const today = dayStr === dayKey(nowMs);
    const valid = (times || []).filter(t => modOf(t) >= prep);
    const first = valid.find(t => noAbsent || modOf(t) <= lateTo);
    if (first === undefined) {
      if (noAbsent) return { status: 'none' };
      if (today && modOf(nowMs) <= lateTo) return { status: 'pending' };
      return { status: 'absent' };
    }
    const rawLate = Math.max(0, modOf(first) - lateFrom);
    const lateMin = rawLate <= 3 ? 0 : rawLate;
    const after = valid.filter(t => t > first), last = after.length ? after[after.length - 1] : null;
    const hasOut = last !== null && last - first >= (minGapMin || 20) * 60000;
    const earlyMin = hasOut ? Math.max(0, (endMin - (shift.earlyLeave || 0)) - modOf(last)) : 0;
    return { status: lateMin > 0 ? 'late' : 'present', first, last: hasOut ? last : null, lateMin, earlyMin, count: valid.length };
  }

  // تقرير: صف لكل طالب لكل يوم
  function buildReport(db, from, to, opts) {
    opts = opts || {};
    const now = opts.now || Date.now();
    const settings = (db && db.settings) || {};
    const shiftList = (db && Array.isArray(db.shifts) && db.shifts.length) ? db.shifts : [{ id: 's1', prep: '06:00', lateFrom: '07:00', lateTo: '08:30', end: '13:30' }];
    const idx = indexPunches(db && db.punches);
    const shifts = Object.fromEntries(shiftList.map(s => [s.id, s]));
    const defShift = shifts[settings.defaultShift] || shiftList[0];
    const depts = Object.fromEntries(((db && db.departments) || []).map(d => [d.id, d.name]));
    const rows = [];
    const lastDay = dayKey(now);
    for (let d = from; d <= to; d = addDays(d, 1)) {
      if (d > lastDay) continue;
      const offDay = isOffDay(d, settings);
      if (offDay && !opts.includeOffDayPunches) continue;
      for (const s of ((db && db.students) || [])) {
        if (opts.dept && s.dept !== opts.dept) continue;
        if (opts.q && !matchQuery(s.name + ' ' + s.id, opts.q)) continue;
        const shift = shifts[s.shift] || defShift;
        const times = (idx.get(String(s.id)) || new Map()).get(d);
        const ov = db && db.manualAtt && db.manualAtt[String(s.id) + '|' + d];
        if (offDay && !ov && (!times || !times.length)) continue;
        let r = evalDay(shift, times, d, now, settings.minGap, offDay || settings.absenceEnabled === false);
        if (offDay && r.first) {
          r.status = 'present';
          r.lateMin = 0;
          r.earlyMin = 0;
        }
        if (s.alwaysPresent && !offDay) {
          const [ph, pm] = String(shift.prep || '05:00').split(':').map(Number);
          const pd = parseDay(d); pd.setHours(ph || 0, pm || 0, 0, 0);
          r = { status: 'present', first: r.first || pd.getTime(), last: null, lateMin: 0, earlyMin: 0, count: r.count || 1 };
        }
        if (ov && ov.status === 'absent' && db.settings.absenceEnabled !== false) {
          r = { status: 'absent', first: null, last: null, lateMin: 0, earlyMin: 0, count: 0, manual: true };
        } else if (ov && ov.status === 'present') {
          const [ph, pm] = String(shift.prep || '05:00').split(':').map(Number);
          const pd = parseDay(d); pd.setHours(ph || 0, pm || 0, 0, 0);
          r = { status: 'present', first: ov.at || r.first || pd.getTime(), last: r.last || null, lateMin: 0, earlyMin: 0, count: r.count || 1, manual: true };
        } else if (ov && ov.status === 'late') {
          const lm = Math.max(1, Number(ov.lateMin || 1));
          const lf = toMin(shift.lateFrom || shift.start || '07:00') + lm;
          const pd = parseDay(d); pd.setHours(Math.floor(lf / 60), lf % 60, 0, 0);
          r = { status: 'late', first: ov.at || pd.getTime(), last: r.last || null, lateMin: lm, earlyMin: 0, count: r.count || 1, manual: true };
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

  // ---------- دمج آمن للبيانات بين الأجهزة (Three-way merge) ----------
  // يحسب فقط ما غيّره الجهاز مقارنة بآخر نسخة حمّلها (base)، ثم يطبّقه على أحدث نسخة عند الجهاز الرئيسي
  // بدون ما يمسح أي بصمة أو طالب أو قالب بصمة انضاف بعد ما حمّل الجهاز التابع نسخته.
  const isPlainObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const itemKey = (name, it) => {
    if (Array.isArray(it)) return name === 'punches' ? String(it[0]) + '|' + Number(it[1]) : JSON.stringify(it);
    if (isPlainObj(it)) {
      if (it.id !== undefined && it.id !== null && it.id !== '') return 'i:' + String(it.id);
      if (name === 'logs') return 'l:' + it.ts + '|' + (it.type || '') + '|' + (it.text || '');
    }
    return 'j:' + JSON.stringify(it);
  };
  function computeDbPatch(base, next, opts) {
    opts = opts || {};
    const skipSettings = new Set(opts.skipSettings || []);
    const patch = { _patch: 2, arrays: {}, maps: {}, scalars: {} };
    let changes = 0;
    if (!isPlainObj(next)) return { patch, changes };
    const b = isPlainObj(base) ? base : {};
    for (const name of Object.keys(next)) {
      if (name.charAt(0) === '_') continue;
      const nv = next[name], bv = b[name];
      if (Array.isArray(nv)) {
        const bmap = new Map();
        if (Array.isArray(bv)) for (const it of bv) bmap.set(itemKey(name, it), it);
        const up = [], mod = [], seen = new Set();
        for (const it of nv) {
          const k = itemKey(name, it);
          seen.add(k);
          const prev = bmap.get(k);
          if (prev === undefined) { up.push(it); continue; }
          if (JSON.stringify(prev) === JSON.stringify(it)) continue;
          if (isPlainObj(prev) && isPlainObj(it)) {
            // تعديل على مستوى الحقول فقط حتى ما نمسح تحديثات الجهاز الرئيسي على نفس العنصر (مثل عدد البصمات)
            const set = {}, unset = [];
            for (const f of Object.keys(it)) if (!(f in prev) || JSON.stringify(prev[f]) !== JSON.stringify(it[f])) set[f] = it[f];
            for (const f of Object.keys(prev)) if (!(f in it)) unset.push(f);
            mod.push({ k, set, unset, full: it });
          } else up.push(it);
        }
        const del = [];
        for (const k of bmap.keys()) if (!seen.has(k)) del.push(k);
        if (up.length || mod.length || del.length) { patch.arrays[name] = { up, mod, del }; changes += up.length + mod.length + del.length; }
      } else if (isPlainObj(nv)) {
        const bo = isPlainObj(bv) ? bv : {};
        const up = {}, del = [];
        for (const k of Object.keys(nv)) {
          if (name === 'settings' && skipSettings.has(k)) continue;
          if (!(k in bo) || JSON.stringify(bo[k]) !== JSON.stringify(nv[k])) { up[k] = nv[k]; changes++; }
        }
        for (const k of Object.keys(bo)) {
          if (name === 'settings' && skipSettings.has(k)) continue;
          if (!(k in nv)) { del.push(k); changes++; }
        }
        if (Object.keys(up).length || del.length) patch.maps[name] = { up, del };
      } else if (JSON.stringify(nv) !== JSON.stringify(bv)) {
        patch.scalars[name] = nv; changes++;
      }
    }
    return { patch, changes };
  }
  function applyDbPatch(cur, patch, opts) {
    opts = opts || {};
    const protect = new Set(opts.protectSettings || []);
    const db = isPlainObj(cur) ? cur : {};
    if (!patch || !patch._patch) return db;
    for (const [name, ch] of Object.entries(patch.arrays || {})) {
      if (name.charAt(0) === '_') continue;
      let arr = Array.isArray(db[name]) ? db[name] : [];
      const del = new Set(ch.del || []);
      if (del.size) arr = arr.filter(it => !del.has(itemKey(name, it)));
      const idx = new Map();
      arr.forEach((it, i) => idx.set(itemKey(name, it), i));
      for (const it of (ch.up || [])) {
        const k = itemKey(name, it);
        if (idx.has(k)) arr[idx.get(k)] = it;
        else { idx.set(k, arr.length); arr.push(it); }
      }
      for (const m of (ch.mod || [])) {
        if (!m || !m.k) continue;
        if (idx.has(m.k) && isPlainObj(arr[idx.get(m.k)])) {
          const tgt = arr[idx.get(m.k)];
          for (const f of (m.unset || [])) delete tgt[f];
          Object.assign(tgt, m.set || {});
        } else if (m.full !== undefined) { idx.set(m.k, arr.length); arr.push(m.full); }
      }
      if (name === 'logs') {
        arr.sort((a, b2) => (Number(b2 && b2.ts) || 0) - (Number(a && a.ts) || 0));
        if (arr.length > 250) arr.length = 250;
      }
      db[name] = arr;
    }
    for (const [name, ch] of Object.entries(patch.maps || {})) {
      if (name.charAt(0) === '_') continue;
      const obj = isPlainObj(db[name]) ? db[name] : {};
      for (const k of (ch.del || [])) {
        if (name === 'settings' && protect.has(k)) continue;
        delete obj[k];
      }
      for (const [k, v] of Object.entries(ch.up || {})) {
        if (name === 'settings' && protect.has(k)) continue;
        obj[k] = v;
      }
      db[name] = obj;
    }
    for (const [name, v] of Object.entries(patch.scalars || {})) {
      if (name.charAt(0) === '_') continue;
      db[name] = v;
    }
    return db;
  }

  return { pad, dayKey, hm, toMin, parseDay, addDays, fmtMin, matchQuery, indexPunches, buildReport, summarize, monthly, isOffDay, computeDbPatch, applyDbPatch };
});
