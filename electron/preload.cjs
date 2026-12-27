const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tavernUpdater', {
  check: () => ipcRenderer.invoke('tavern-updater:check'),
  install: (version) => ipcRenderer.invoke('tavern-updater:install', version),
  onProgress: (listener) => {
    if (typeof listener !== 'function') return () => {};
    const wrapped = (_event, progress) => listener(progress);
    ipcRenderer.on('tavern-updater:progress', wrapped);
    return () => ipcRenderer.removeListener('tavern-updater:progress', wrapped);
  },
});
