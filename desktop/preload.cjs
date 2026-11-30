const {contextBridge, ipcRenderer} = require('electron');

contextBridge.exposeInMainWorld('fakeDesktop', {
  minimize: () => ipcRenderer.send('fake:minimize'),
  toggleMaximize: () => ipcRenderer.send('fake:toggle-maximize'),
  close: () => ipcRenderer.send('fake:close'),
  startDrag: () => ipcRenderer.send('fake:drag-start'),
  endDrag: () => ipcRenderer.send('fake:drag-end'),
  platform: process.platform,
});
