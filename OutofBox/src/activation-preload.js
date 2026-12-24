const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('finterLicense', {
  activate: (code, geminiKey, deepgramKey) => ipcRenderer.invoke('license:activate', { code, geminiKey, deepgramKey }),
  status: () => ipcRenderer.invoke('license:status'),
});
