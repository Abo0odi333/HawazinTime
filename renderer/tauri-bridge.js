// Bridge between HawazinTime renderer (window.api.*) and Tauri v2 Rust backend
(function () {
  if (window.api) return; // Electron preload already provided window.api
  const T = window.__TAURI__;
  if (!T || !T.core || !T.event) return;
  const inv = (cmd, args) => T.core.invoke(cmd, args || {});
  const listeners = new Map();
  const onEvt = (evt, cb) => {
    const prev = listeners.get(evt);
    if (prev) prev.then(un => { try { un(); } catch {} }).catch(() => {});
    listeners.set(evt, T.event.listen(evt, e => cb(e.payload)));
  };

  window.api = {
    load: () => inv('db_load'),
    save: db => inv('db_save', { db }),
    pushUsers: opts => inv('device_push_users', { opts: opts || {} }),
    deleteUsers: opts => inv('device_delete_users', { opts: opts || {} }),
    onRtPunch: cb => onEvt('device:rtPunch', cb),
    admsStatus: () => inv('adms_status'),
    admsRestart: () => inv('adms_restart'),
    admsSyncAll: opts => inv('adms_sync_all', { opts: opts || {} }),
    admsPushToDevices: opts => inv('adms_push_to_devices', { opts: opts || {} }),
    admsPullFromDevices: opts => inv('adms_pull_from_devices', { opts: opts || {} }),
    admsSyncTime: opts => inv('adms_sync_time', { opts: opts || {} }),
    admsSyncCutoff: opts => inv('adms_sync_cutoff', { opts: opts || {} }),
    admsCancelCmd: id => inv('adms_cancel_cmd', { id: Number(id) }),
    admsCancelAll: opts => inv('adms_cancel_all', { opts: opts || {} }),
    admsReboot: sn => inv('adms_reboot', { sn: String(sn || '') }),
    admsProbeDevice: opts => inv('adms_probe_device', { opts: opts || {} }),
    onAdmsProgress: cb => onEvt('adms:progress', cb),
    netGetInfo: () => inv('net_get_info'),
    netSetStaticIp: opts => inv('net_set_static_ip', { opts: opts || {} }),
    netSetDhcp: opts => inv('net_set_dhcp', { opts: opts || {} }),
    shareStatus: () => inv('share_status'),
    shareAcceptReq: clientId => inv('share_accept_req', { clientId }),
    shareRejectReq: clientId => inv('share_reject_req', { clientId }),
    shareRevokeClient: clientId => inv('share_revoke_client', { clientId }),
    shareSetConnectMode: enabled => inv('share_set_connect_mode', { enabled: !!enabled }),
    shareReconnectSaved: hostIp => inv('share_reconnect_saved', { hostIp }),
    shareForgetSaved: hostIp => inv('share_forget_saved', { hostIp }),
    shareRecheckHost: () => inv('share_recheck_host'),
    shareRequestConnect: (ip, port) => inv('share_request_connect', { ip, port: port || 47821 }),
    sharePollConnect: () => inv('share_poll_connect'),
    shareVerifyPin: pin => inv('share_verify_pin', { pin }),
    onShareUpdate: cb => onEvt('share:update', cb),
    onShareRevoked: cb => onEvt('share:revoked', d => cb(d || null)),
    onShareVersionMismatch: cb => onEvt('share:versionMismatch', cb),
    onShareHostOffline: cb => onEvt('share:hostOffline', off => cb(!!off)),
    vnetStatus: () => inv('vnet_status'),
    vnetSetPanelEnabled: enabled => inv('vnet_set_panel_enabled', { enabled: !!enabled }),
    vnetDirectConnect: (url, hostname, clientId) => inv('vnet_direct_connect', { url, hostname, clientId }),
    vnetStart: opts => inv('vnet_start', { opts: opts || {} }),
    vnetDeleteSaved: name => inv('vnet_delete_saved', { name }),
    vnetStop: () => inv('vnet_stop'),
    vnetKick: opts => inv('vnet_kick', { opts: opts || {} }),
    vnetUnkick: opts => inv('vnet_unkick', { opts: opts || {} }),
    onVnetProgress: cb => onEvt('vnet:progress', cb),
    onVnetUpdate: cb => onEvt('vnet:update', cb),
    onVnetKicked: cb => onEvt('vnet:kicked', () => cb()),
    onLockOnClose: cb => onEvt('app:lockOnClose', () => cb()),
    saveFile: (name, content, bom) => inv('file_save', { name, content, bom: !!bom }),
    saveXlsx: (name, sheets) => inv('file_xlsx', { name, sheets }),
    openFile: () => inv('file_open'),
    openPhoto: () => inv('file_open_photo'),
    pushUserPhoto: opts => inv('device_push_user_photo', { opts: opts || {} }),
    openXlsx: () => inv('file_open_xlsx'),
    dataDir: () => inv('app_data_dir'),
    openBackupsDir: () => inv('app_open_backups_dir'),
    backupsList: () => inv('backups_list'),
    backupsCreateNow: () => inv('backups_create_now'),
    backupsRestoreFile: name => inv('backups_restore_file', { name }),
    notify: (title, body, page) => inv('app_notify', { title, body, page: page || '' }),
    onNavigate: cb => onEvt('app:navigate', cb),
    getAutoLaunch: () => inv('app_get_auto_launch'),
    setAutoLaunch: enabled => inv('app_set_auto_launch', { enabled: !!enabled }),
    tgRestart: () => inv('tg_restart'),
    tgStatus: () => inv('tg_status'),
    onDbReload: cb => onEvt('db:reload', () => cb()),
    onReplaySplash: cb => onEvt('app:replaySplash', () => cb()),
    version: () => inv('app_version'),
    checkUpdate: () => inv('update_check'),
    downloadUpdateOnly: (downloadUrl, version) => inv('update_download_only', { downloadUrl, version }),
    applyDownloadedUpdate: filePath => inv('update_apply_downloaded', { filePath }),
    installUpdate: downloadUrl => inv('update_install', { downloadUrl }),
    onUpdateProgress: cb => onEvt('update:progress', cb)
  };
})();
