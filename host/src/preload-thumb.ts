// The preload of a thumbnail slot's host view: the page reports pointer events and capture state, nothing else. The host accepts a
// message only from a registered slot view's webContents id and rebuilds every field (thumbgeom.cleanPointer).
import { contextBridge, ipcRenderer } from 'electron';
contextBridge.exposeInMainWorld('thumbApi', {
  pointer: (e: unknown) => ipcRenderer.send('thumb:pointer', e),
  state: (s: unknown) => ipcRenderer.send('thumb:state', s),
});
