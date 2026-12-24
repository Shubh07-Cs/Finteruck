const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cueAPI', {
  onCueUpdate: (cb) => {
    const handler = (event, data) => {
      try { cb(data); } catch {}
    };
    ipcRenderer.on('hud:cue-update', handler);
    return () => ipcRenderer.removeListener('hud:cue-update', handler);
  },
});
