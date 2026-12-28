const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('fake', { click: (name, n) => ipcRenderer.send('click', name, n) });
