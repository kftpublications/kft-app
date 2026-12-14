// Preload: a small, fixed bridge for the UI. No Node APIs are exposed to the page.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('kft', {
  openExternal: (url) => ipcRenderer.invoke('kft:openExternal', String(url)),
  download: (key, url) => ipcRenderer.invoke('kft:download', String(key), String(url)),
  removeDownload: (key) => ipcRenderer.invoke('kft:removeDownload', String(key)),
  offlineUrl: (key) => ipcRenderer.invoke('kft:offlineUrl', String(key)),
  version: () => ipcRenderer.invoke('kft:version'),
  onDataUpdated: (cb) => ipcRenderer.on('kft:data', (e, info) => cb(info && typeof info === 'object' ? { state: String(info.state || ''), added: String(info.added || ''), error: String(info.error || '') } : {})),
});
