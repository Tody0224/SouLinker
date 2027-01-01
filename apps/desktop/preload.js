const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('soulinkerDesktop', {
  isDesktop: true,
  platform: process.platform,
  getInfo: () => ipcRenderer.invoke('desktop:get-info'),
  openSavesFolder: () => ipcRenderer.invoke('desktop:open-saves-folder'),
  writeSaveFile: (fileName, bytes) => ipcRenderer.invoke('desktop:write-save', { fileName, bytes }),
  readSaveFile: (fileName) => ipcRenderer.invoke('desktop:read-save', { fileName }),
  listSaves: () => ipcRenderer.invoke('desktop:list-saves'),
  toggleFullscreen: () => ipcRenderer.invoke('desktop:toggle-fullscreen'),
  getServerUrl: () => ipcRenderer.invoke('desktop:get-server-url'),
  setServerUrl: (url) => ipcRenderer.invoke('desktop:set-server-url', { url }),
  checkForUpdates: () => ipcRenderer.invoke('desktop:check-for-updates'),
  installUpdate: () => ipcRenderer.invoke('desktop:install-update'),
  openExternal: (url) => ipcRenderer.invoke('desktop:open-external', { url }),
  onUpdateStatus: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('desktop:update-status', listener);
    return () => ipcRenderer.removeListener('desktop:update-status', listener);
  },
  onServerConfigRequested: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = () => callback();
    ipcRenderer.on('desktop:open-server-config', listener);
    return () => ipcRenderer.removeListener('desktop:open-server-config', listener);
  },
});

