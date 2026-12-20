// Preload: a small, fixed bridge for the UI. No Node APIs are exposed to the page, and nothing that opens a browser
// or another window (there is no openExternal). Runs in the sandboxed renderer (Electron 11 and 45).
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('kft', {
  config: () => ipcRenderer.invoke('kft:config'),
  version: () => ipcRenderer.invoke('kft:version'),
  // one-way signal: Home has been drawn (the main process shows the window, then enters kiosk)
  ready: () => ipcRenderer.send('kft:ready'),
  onDataUpdated: (cb) => ipcRenderer.on('kft:data', (e, info) => cb(info && typeof info === 'object' ? { state: String(info.state || ''), added: String(info.added || ''), error: String(info.error || '') } : {})),
});
