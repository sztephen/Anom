'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('anom', {
  send: (name, arg) => ipcRenderer.send('action', name, arg),
  onState: (fn) => ipcRenderer.on('state', (_e, state) => fn(state)),
  onFocusAddress: (fn) => ipcRenderer.on('focus-address', () => fn()),
});
