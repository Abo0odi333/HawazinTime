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
  // Hide desktop-only controls & add native-feel Mobile Responsive CSS
  const style = document.createElement('style');
  style.textContent = `
    [data-go="updates"],[data-go="share"],[data-go="telegram"],
    [data-act="openBackupsDir"],[data-act="netSetStaticIp"],[data-act="netSetDhcp"]{display:none!important}
    @media(max-width:900px){
      html,body{overflow-x:hidden!important;width:100%!important}
      .top{height:auto!important;min-height:54px;padding:10px 12px!important;flex-wrap:wrap;gap:8px!important}
      .top .brand{font-size:15.5px!important}
      .top .clock{font-size:11.5px!important;padding:4px 9px!important}
      .top .tabs{order:3;width:100%;overflow-x:auto;display:flex!important;gap:4px;padding:2px 0;-webkit-overflow-scrolling:touch;scrollbar-width:none}
      .top .tabs::-webkit-scrollbar{display:none}
      .top .tabs button{white-space:nowrap;padding:7px 12px!important;font-size:13px!important;flex:none}
      .top-end{gap:6px!important}
      .top-search{display:none!important}
      .shell{display:flex!important;flex-direction:column!important;height:auto!important;min-height:calc(100vh - 96px)}
      .side,#side{
        width:100%!important;min-width:0!important;height:auto!important;
        display:flex!important;flex-direction:row!important;align-items:center!important;
        overflow-x:auto!important;padding:8px 10px!important;gap:6px!important;
        border-inline-end:0!important;border-bottom:1px solid var(--line);
        -webkit-overflow-scrolling:touch;scrollbar-width:none;
      }
      .side::-webkit-scrollbar,#side::-webkit-scrollbar{display:none}
      .side-head,.side-h,.side-add,[data-act="toggleEditDash"]{display:none!important}
      .side-list{display:flex!important;flex-direction:row!important;gap:6px!important;flex:none!important}
      .side .nav,#side .nav{white-space:nowrap!important;padding:7px 13px!important;font-size:13px!important;flex:none!important;width:auto!important}
      #main{padding:14px 12px 96px!important;overflow-x:hidden!important}
      .page-h,.head{flex-direction:column!important;align-items:stretch!important;gap:10px!important;margin-bottom:14px!important}
      .page-h h1,.head h1{font-size:21px!important}
      .page-h .acts,.head .acts{display:flex;flex-wrap:wrap;gap:6px}
      .page-h .acts .btn,.head .acts .btn{flex:1 1 auto;justify-content:center}
      .grid.g2,.grid.g3,.grid.g4{grid-template-columns:1fr!important}
      .bar{flex-wrap:wrap!important;gap:8px!important}
      .bar input,.bar select{flex:1 1 140px!important;min-width:0!important}
      .card{overflow-x:auto!important}
      /* CRITICAL: disable container-type:size so mobile dashboard cards expand to full natural height! */
      .dash-canvas{position:static!important;min-height:0!important;height:auto!important;display:grid!important;grid-template-columns:1fr!important;gap:12px!important}
      .dw{position:static!important;left:auto!important;top:auto!important;width:100%!important;height:auto!important;min-height:0!important;transform:none!important}
      .dw>.card{container-type:normal!important;height:auto!important;overflow:visible!important;padding:16px!important}
      .dw>.card.stat{min-height:82px!important;display:flex!important;align-items:center!important;justify-content:center!important;text-align:center!important}
      .dw>.card.stat b{font-size:28px!important;line-height:1.15!important;display:block!important}
      .dw>.card.stat span{font-size:13.5px!important;display:block!important;margin-top:4px!important}
      .bars-wrap{min-height:190px!important}
      .bars{height:150px!important}
      .modal{width:94vw!important;max-width:94vw!important;padding:18px 14px!important;max-height:88vh!important}
      table th,table td{padding:8px 8px!important;font-size:12.5px!important}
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

  // Inject Logout button + hide desktop-only setting rows (auto-launch, tray, OS notifications)
  const patchWebDom = () => {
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
