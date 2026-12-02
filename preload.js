const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  load: () => ipcRenderer.invoke('db:load'),
  save: db => ipcRenderer.invoke('db:save', db),
  syncDevice: opts => ipcRenderer.invoke('device:sync', opts),
  testDevice: opts => ipcRenderer.invoke('device:test', opts),
  saveFile: (name, content, bom) => ipcRenderer.invoke('file:save', { name, content, bom }),
  saveXlsx: (name, sheets) => ipcRenderer.invoke('file:xlsx', { name, sheets }),
  openFile: () => ipcRenderer.invoke('file:open'),
  openXlsx: () => ipcRenderer.invoke('file:openXlsx'),
  dataDir: () => ipcRenderer.invoke('app:dataDir'),
  openBackupsDir: () => ipcRenderer.invoke('app:openBackupsDir'),
  notify: (title, body) => ipcRenderer.invoke('app:notify', { title, body }),
  getAutoLaunch: () => ipcRenderer.invoke('app:getAutoLaunch'),
  setAutoLaunch: enabled => ipcRenderer.invoke('app:setAutoLaunch', enabled),
  tgRestart: () => ipcRenderer.invoke('tg:restart'),
  tgStatus: () => ipcRenderer.invoke('tg:status'),
  onDbReload: cb => { ipcRenderer.removeAllListeners('db:reload'); ipcRenderer.on('db:reload', () => cb()); },
  version: () => ipcRenderer.invoke('app:version'),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: downloadUrl => ipcRenderer.invoke('update:install', { downloadUrl }),
  onUpdateProgress: cb => { ipcRenderer.removeAllListeners('update:progress'); ipcRenderer.on('update:progress', (_e, d) => cb(d)); }
});
