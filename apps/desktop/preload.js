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
});
