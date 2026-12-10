// Web Bridge for panel.hawazintime.men — exposes full window.api over authenticated /panel/api/*
(() => {
  window.IS_WEB_PANEL = true;
  // Ensure mobile viewport meta tag exists for crisp phone layout
  if (!document.querySelector('meta[name="viewport"]')) {
    const mv = document.createElement('meta');
    mv.name = 'viewport';
    mv.content = 'width=device-width,initial-scale=1,maximum-scale=1';
    document.head.appendChild(mv);
  }
  // Hide desktop-only controls & build native Mobile UI + Hamburger Drawer
  const style = document.createElement('style');
  style.textContent = `
    [data-go="updates"],[data-go="share"],[data-go="telegram"],
    [data-act="openBackupsDir"],[data-act="netSetStaticIp"],[data-act="netSetDhcp"]{display:none!important}
    .mob-menu-btn{display:none}
    .mob-drawer-bg{display:none}
    .mob-drawer{display:none}
    @media(max-width:900px){
      html,body{height:auto!important;min-height:100%!important;overflow-x:hidden!important;overflow-y:auto!important;width:100%!important;-webkit-overflow-scrolling:touch}
      body{display:block!important}
      .top{
        position:sticky!important;top:0!important;z-index:200!important;
        height:56px!important;min-height:56px!important;padding:0 12px!important;
        display:flex!important;align-items:center!important;justify-content:space-between!important;
        flex-wrap:nowrap!important;gap:8px!important;
      }
      .top .tabs,.side,#side{display:none!important}
      .top .clock,.top-search{display:none!important}
      .top .brand{font-size:17px!important;gap:6px!important}
      .top .brand-logo{height:26px!important}
      .top-end{display:flex!important;align-items:center!important;gap:6px!important;flex:none!important}
      .mob-menu-btn{
        display:inline-flex!important;align-items:center;justify-content:center;
        width:38px;height:38px;border-radius:10px;border:0;
        background:rgba(255,255,255,.18);color:#fff;cursor:pointer;flex:none;padding:0;
      }
      .mob-menu-btn:active{transform:scale(.94)}
      .mob-drawer-bg{
        display:block!important;position:fixed;inset:0;z-index:9000;
        background:rgba(10,6,20,.55);backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px);
        opacity:0;pointer-events:none;transition:opacity .22s ease;
      }
      .mob-drawer-bg.open{opacity:1;pointer-events:auto}
      .mob-drawer{
        display:flex!important;flex-direction:column;position:fixed;top:0;bottom:0;inset-inline-start:0;
        width:min(300px,84vw);z-index:9001;background:var(--side);color:#fff;
        padding:16px 14px 32px;overflow-y:auto;-webkit-overflow-scrolling:touch;
        transform:translateX(105%);transition:transform .25s cubic-bezier(.22,1,.36,1);
        box-shadow:0 0 40px rgba(0,0,0,.4);gap:14px;
      }
      html[dir="ltr"] .mob-drawer{transform:translateX(-105%)}
      .mob-drawer.open{transform:translateX(0)!important}
      .mob-dr-top{
        display:flex;align-items:center;justify-content:space-between;
        padding-bottom:12px;border-bottom:1px solid rgba(255,255,255,.12);
      }
      .mob-dr-sec{display:grid;gap:4px}
      .mob-dr-lbl{font-size:11.5px;font-weight:700;color:#BFAAD9;padding:4px 10px 2px;letter-spacing:.2px}
      .mob-dr-btn{
        display:flex;align-items:center;gap:10px;width:100%;border:0;background:none;
        color:#F1EAF9;padding:10px 12px;border-radius:11px;font-size:14.5px;font-weight:500;
        text-align:start;cursor:pointer;
      }
      .mob-dr-btn:active,.mob-dr-btn.on{background:var(--g);color:#fff;font-weight:700}

      .shell{display:block!important;height:auto!important;min-height:0!important}
      .main,#main{
        display:block!important;overflow:visible!important;height:auto!important;
        padding:14px 12px 96px!important;width:100%!important;
      }
      .page-center{max-width:100%!important;margin:0!important}
      .page-h,.head{flex-direction:column!important;align-items:stretch!important;gap:10px!important;margin-bottom:14px!important}
      .page-h h2,.head h2{font-size:20px!important}
      .page-h > div:last-child,.head .acts{display:flex!important;flex-wrap:wrap!important;gap:6px!important}
      .page-h .btn,.head .btn{flex:1 1 auto;justify-content:center;font-size:13px!important;padding:8px 12px!important}
      [data-act="toggleEditDash"]{display:none!important}

      .grid{gap:12px!important}
      .grid.g2,.grid.g3,.grid.g4{grid-template-columns:1fr!important}
      .bar{flex-wrap:wrap!important;gap:8px!important}
      .bar input,.bar select{flex:1 1 135px!important;min-width:0!important;font-size:13.5px!important}
      .bar .btn{width:auto!important}

      .card{overflow:visible!important}
      .card.pad{padding:14px!important}
      .tw{overflow-x:auto!important;-webkit-overflow-scrolling:touch;width:100%!important}
      table th,table td{padding:8px 9px!important;font-size:12.5px!important}

      /* Dashboard mobile native cards (disable container-type:size & desktop absolute positioning!) */
      .dash-canvas{position:static!important;min-height:0!important;height:auto!important;display:grid!important;grid-template-columns:1fr!important;gap:12px!important}
      .dw{position:static!important;left:auto!important;top:auto!important;width:100%!important;height:auto!important;min-height:0!important;transform:none!important}
      .dw>.card{container-type:normal!important;height:auto!important;overflow:visible!important;padding:15px!important}
      .dw .stat{padding:16px!important;justify-content:flex-start!important}
      .dw .stat b{font-size:30px!important;line-height:1.15!important}
      .dw .stat span{font-size:13.5px!important}
      .dw .donut{flex-direction:column!important;gap:12px!important}
      .dw .donut svg{width:155px!important;height:155px!important}
      .dw .leg .leg-i{font-size:13.5px!important}
      .dw .bars-wrap{min-height:185px!important;overflow-x:auto!important}
      .dw .bars{height:140px!important;min-width:260px}
      .dw .bars .bar-i{max-width:52px!important}
      .dw .bars .bar-i span{font-size:11.5px!important}
      .feed,.lst-body{max-height:260px!important;overflow-y:auto!important}

      .modal{width:94vw!important;max-width:94vw!important;padding:18px 14px!important;max-height:88vh!important;overflow-y:auto!important}
      .bulk-inline{width:100%!important;flex-wrap:wrap!important}
      .splash .sp-name{font-size:38px!important}
      .splash .sp-fp{width:110px!important}
    }
  `;
  document.head.appendChild(style);

  const listeners = new Map();
  function onEvt(name, cb) {
    if (!listeners.has(name)) listeners.set(name, []);
    listeners.get(name).push(cb);
  }
  function emitLocal(name, payload) {
    for (const cb of (listeners.get(name) || [])) {
      try { cb(payload); } catch {}
    }
  }

  async function apiGet(path) {
    const r = await fetch(path, { credentials: 'same-origin', cache: 'no-store' });
    if (r.status === 401) { location.reload(); throw new Error('UNAUTH'); }
    return r.json();
  }
  async function apiPost(path, body) {
    const r = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
    if (r.status === 401) { location.reload(); throw new Error('UNAUTH'); }
    return r.json();
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 400);
    return filename;
  }

  function pickFile(accept, asMode) {
    return new Promise(resolve => {
      const inp = document.createElement('input');
      inp.type = 'file';
      if (accept) inp.accept = accept;
      inp.onchange = () => {
        const f = inp.files && inp.files[0];
        if (!f) return resolve(null);
        const rd = new FileReader();
        rd.onload = () => resolve(rd.result);
        rd.onerror = () => resolve(null);
        if (asMode === 'dataUrl') rd.readAsDataURL(f);
        else if (asMode === 'arrayBuffer') rd.readAsArrayBuffer(f);
        else rd.readAsText(f, 'utf-8');
      };
      inp.click();
    });
  }

  // Live sync polling with HawazinServer DB
  let lastRev = '';
  let lastSavedRev = '';
  setInterval(async () => {
    try {
      const r = await fetch('/panel/api/rev', { credentials: 'same-origin', cache: 'no-store' });
      if (r.status === 401) return;
      const j = await r.json();
      const rev = String(j.rev || '');
      if (lastRev && rev && rev !== lastRev && rev !== lastSavedRev) {
        emitLocal('db:reload', null);
      }
      if (rev) lastRev = rev;
    } catch {}
  }, 2000);

  const MOB_SECTIONS = [
    { label: 'الرئيسية', items: [['dashboard', 'لوحة المعلومات'], ['daily', 'التقرير اليومي'], ['absent', 'تقرير الغياب'], ['late', 'تقرير التأخير'], ['monthly', 'التقرير الشهري']] },
    { label: 'الأجهزة', items: [['devices', 'أجهزة البصمة'], ['areas', 'المناطق'], ['adms', 'إعدادات السيرفر'], ['cmdlog', 'سجل الأوامر']] },
    { label: 'الطلاب', items: [['students', 'قائمة الطلاب'], ['departments', 'الأقسام']] },
    { label: 'الحضور والانصراف', items: [['punches', 'سجل البصمات'], ['shifts', 'وقت التحضير والتأخير']] },
    { label: 'النظام', items: [['settings', 'الإعدادات'], ['appearance', 'المظهر'], ['sms', 'رسائل SMS'], ['activity', 'سجل النشاط'], ['backup', 'النسخ الاحتياطي'], ['about', 'حول']] }
  ];

  function ensureMobileDrawer() {
    const top = document.querySelector('.top');
    if (top && !document.getElementById('mobMenuBtn')) {
      const btn = document.createElement('button');
      btn.id = 'mobMenuBtn';
      btn.className = 'mob-menu-btn';
      btn.setAttribute('aria-label', 'القائمة');
      btn.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>';
      btn.onclick = () => toggleMobDrawer(true);
      top.prepend(btn);
    }
    if (!document.getElementById('mobDrawerBg')) {
      const bg = document.createElement('div');
      bg.id = 'mobDrawerBg';
      bg.className = 'mob-drawer-bg';
      bg.onclick = () => toggleMobDrawer(false);
      document.body.appendChild(bg);

      const dr = document.createElement('aside');
      dr.id = 'mobDrawer';
      dr.className = 'mob-drawer';
      dr.innerHTML = `<div class="mob-dr-top">
        <b style="font-size:17px">HawazinTime</b>
        <button class="mob-menu-btn" id="mobDrawerClose" style="width:32px;height:32px;font-size:18px">×</button>
      </div>` + MOB_SECTIONS.map(sec =>
        `<div class="mob-dr-sec"><div class="mob-dr-lbl">${sec.label}</div>` +
        sec.items.map(([id, title]) => `<button class="mob-dr-btn" data-mob-go="${id}">${title}</button>`).join('') +
        `</div>`
      ).join('');
      document.body.appendChild(dr);
      dr.querySelector('#mobDrawerClose').onclick = () => toggleMobDrawer(false);
      dr.addEventListener('click', e => {
        const b = e.target.closest('[data-mob-go]');
        if (!b) return;
        const page = b.dataset.mobGo;
        emitLocal('app:navigate', page);
        dr.querySelectorAll('.mob-dr-btn').forEach(x => x.classList.toggle('on', x === b));
        toggleMobDrawer(false);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    }
  }

  function toggleMobDrawer(open) {
    const bg = document.getElementById('mobDrawerBg');
    const dr = document.getElementById('mobDrawer');
    if (bg) bg.classList.toggle('open', !!open);
    if (dr) dr.classList.toggle('open', !!open);
  }

  // Inject Logout button, Mobile Hamburger Drawer + hide desktop-only setting rows
  const patchWebDom = () => {
    ensureMobileDrawer();
    const topEnd = document.querySelector('.top-end');
    if (topEnd && !document.getElementById('webLogoutBtn')) {
      const b = document.createElement('button');
      b.id = 'webLogoutBtn';
      b.className = 'btn light sm';
      b.textContent = 'خروج';
      b.style.marginInlineStart = '4px';
      b.onclick = async () => {
        await fetch('/panel/api/logout', { method: 'POST', credentials: 'same-origin' });
        location.reload();
      };
      topEnd.appendChild(b);
    }
    for (const act of ['toggleAutoLaunch', 'toggleTray', 'toggleNotif']) {
      const inp = document.querySelector(`[data-act-chg="${act}"]`);
      if (inp) {
        const row = inp.closest('div[style*="justify-content:space-between"]');
        if (row) row.style.display = 'none';
      }
    }
    const sip = document.querySelector('[data-act="netSetStaticIp"]');
    if (sip) {
      const card = sip.closest('.card');
      if (card) card.style.display = 'none';
    }
  };
  setInterval(patchWebDom, 350);

  window.api = {
    load: async () => {
      const r = await apiGet('/panel/api/db');
      if (r && r.rev) lastRev = String(r.rev);
      return (r && r.db) || null;
    },
    save: async db => {
      const r = await apiPost('/panel/api/db', db);
      if (r && r.rev) { lastSavedRev = String(r.rev); lastRev = String(r.rev); }
      return !!(r && r.ok);
    },
    pushUsers: async opts => apiPost('/panel/api/adms/push-users', opts || {}),
    deleteUsers: async () => ({ ok: true }),
    pushUserPhoto: async () => ({ ok: true }),
    admsStatus: async () => apiGet('/panel/api/adms-status'),
    admsRestart: async () => ({ ok: true }),
    admsSyncAll: async () => apiPost('/panel/api/adms/pull', {}),
    admsPushToDevices: async () => apiPost('/panel/api/adms/pull', {}),
    admsPullFromDevices: async () => apiPost('/panel/api/adms/pull', {}),
    admsSyncTime: async () => ({ ok: true, count: 0 }),
    admsSyncCutoff: async () => ({ ok: true, count: 0 }),
    admsCancelCmd: async () => ({ ok: true }),
    admsCancelAll: async () => ({ ok: true }),
    admsSetPaused: async paused => ({ ok: true, paused: !!paused }),
    admsReboot: async sn => apiPost('/panel/api/adms/reboot', { sn }),
    admsProbeDevice: async () => ({ ok: true, message: 'الأجهزة تظهر تلقائياً بمجرد اتصالها بـ ADMS على السيرفر' }),
    onAdmsProgress: cb => onEvt('adms:progress', cb),
    onRtPunch: cb => onEvt('rt:punch', cb),
    netGetInfo: async () => apiGet('/panel/api/net-info'),
    netSetStaticIp: async () => ({ ok: false, error: 'متاح في تطبيق سطح المكتب فقط' }),
    netSetDhcp: async () => ({ ok: false, error: 'متاح في تطبيق سطح المكتب فقط' }),
    shareStatus: async () => apiGet('/panel/api/share-status'),
    shareAcceptReq: async () => ({ ok: false }),
    shareRejectReq: async () => ({ ok: false }),
    shareRevokeClient: async () => ({ ok: false }),
    shareSetConnectMode: async () => ({ ok: true }),
    shareReconnectSaved: async () => ({ ok: false }),
    shareForgetSaved: async () => ({ ok: true }),
    shareRecheckHost: async () => ({ ok: true, match: true }),
    shareLanConnect: async () => ({ ok: false }),
    netCreate: async () => ({ ok: false, error: 'إدارة الشبكات متاحة من تطبيق سطح المكتب' }),
    netJoin: async () => ({ ok: false, error: 'إدارة الشبكات متاحة من تطبيق سطح المكتب' }),
    netLeave: async () => ({ ok: true }),
    netDelete: async () => ({ ok: false }),
    netToggle: async () => ({ ok: true }),
    netConnectPeer: async () => ({ ok: false }),
    netDisconnectPeer: async () => ({ ok: true }),
    netLeaveSaved: async () => ({ ok: false }),
    netDeleteSaved: async () => ({ ok: false }),
    netTransferAdmin: async () => ({ ok: false }),
    netKickPeer: async () => ({ ok: false }),
    netRefreshStates: async () => apiGet('/panel/api/share-status'),
    netRemoteUpdateHost: async () => ({ ok: true, message: 'السيرفر محدّث تلقائياً' }),
    onShareUpdate: cb => onEvt('share:update', cb),
    onShareRevoked: cb => onEvt('share:revoked', cb),
    onShareVersionMismatch: cb => onEvt('share:versionMismatch', cb),
    onShareHostOffline: cb => onEvt('share:hostOffline', cb),
    onLockOnClose: cb => onEvt('app:lockOnClose', cb),
    saveFile: async (name, content, bom) => {
      const data = (bom ? '\ufeff' : '') + String(content || '');
      return downloadBlob(new Blob([data], { type: 'application/octet-stream;charset=utf-8' }), name || 'export.txt');
    },
    saveXlsx: async (name, sheets) => {
      if (window.XLSX && Array.isArray(sheets)) {
        const wb = window.XLSX.utils.book_new();
        for (const s of sheets) {
          const aoa = [s.headers || [], ...(s.rows || [])];
          const ws = window.XLSX.utils.aoa_to_sheet(aoa);
          if (Array.isArray(s.widths)) ws['!cols'] = s.widths.map(w => ({ wch: w }));
          window.XLSX.utils.book_append_sheet(wb, ws, String(s.name || 'Sheet1').slice(0, 31));
        }
        const out = window.XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
        return downloadBlob(new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), name || 'report.xlsx');
      }
      // Fallback CSV download if SheetJS not loaded
      const first = (sheets && sheets[0]) || { headers: [], rows: [] };
      const csv = [first.headers || [], ...(first.rows || [])].map(r => r.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
      return downloadBlob(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }), (name || 'report').replace(/\.xlsx$/i, '.csv'));
    },
    openFile: async () => pickFile('.json,.txt,.csv', 'text'),
    openPhoto: async () => pickFile('image/*', 'dataUrl'),
    openXlsx: async () => {
      const buf = await pickFile('.xlsx,.xls,.csv', 'arrayBuffer');
      if (!buf) return null;
      if (window.XLSX) {
        const wb = window.XLSX.read(buf, { type: 'array' });
        const ws = wb.Sheets[wb.SheetNames[0]];
        return window.XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
      }
      const txt = new TextDecoder('utf-8').decode(buf);
      return txt.split(/\r?\n/).map(line => line.split(',').map(c => c.replace(/^"|"$/g, '').trim()));
    },
    dataDir: async () => 'HawazinServer (Cloud)',
    openBackupsDir: async () => ({ ok: true }),
    backupsList: async () => apiGet('/panel/api/backups/list'),
    backupsCreateNow: async () => apiPost('/panel/api/backups/create', {}),
    backupsRestoreFile: async name => apiPost('/panel/api/backups/restore', { name }),
    notify: async () => {},
    onNavigate: cb => onEvt('app:navigate', cb),
    getAutoLaunch: async () => false,
    setAutoLaunch: async () => false,
    tgRestart: async () => ({ running: false, error: 'بوت التيليجرام يعمل من تطبيق سطح المكتب' }),
    tgStatus: async () => ({ running: false }),
    smsBalance: async (apiBase, token) => apiPost('/panel/api/sms/balance', { apiBase, token }),
    smsCancelAll: async () => ({ ok: true, cancelled: 0 }),
    smsSendBatch: async kind => apiPost('/panel/api/sms/send-batch', { kind }),
    smsSendCustom: async (kind, recipients) => apiPost('/panel/api/sms/send-custom', { kind, recipients }),
    smsSendTest: async (apiBase, token, sender, phone, message) => apiPost('/panel/api/sms/test', { apiBase, token, sender, phone, message }),
    onDbReload: cb => onEvt('db:reload', cb),
    onReplaySplash: cb => onEvt('app:replaySplash', cb),
    version: async () => '2.0.21-web',
    checkUpdate: async () => ({ ok: true, hasUpdate: false, current: '2.0.21-web', latest: '2.0.21-web' }),
    downloadUpdateOnly: async () => ({ ok: false }),
    applyDownloadedUpdate: async () => ({ ok: false }),
    installUpdate: async () => ({ ok: false }),
    onUpdateProgress: cb => onEvt('update:progress', cb)
  };
})();
