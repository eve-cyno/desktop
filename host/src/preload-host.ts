// Preload of the host pages (eve-host://app/): the one door between a host page and the main process.
// Self-contained (a sandboxed preload cannot require siblings); the protocol types are erased at compile time.
import { contextBridge, ipcRenderer } from 'electron';
import type { EvecynoApi, HostReply } from '../shared/hostui';

const listeners = new Map<string, Set<(data: unknown) => void>>();
ipcRenderer.on('host:event', (_e, event: unknown, data: unknown) => {
  if (typeof event !== 'string') return;
  listeners.get(event)?.forEach(fn => { try { fn(data); } catch { /* one listener never blocks another */ } });
});

const api: EvecynoApi = {
  call(method, params) {
    // The page's own user activation (first-party pages, sandboxed preload): gesture-gated calls such as appearance.addFile read it.
    return ipcRenderer.invoke('host:call', method, params, navigator.userActivation?.isActive === true).then((r: HostReply) =>
      r.ok ? r.result : Promise.reject({ code: r.error.code, message: r.error.message }));
  },
  on(event, fn) {
    let set = listeners.get(event);
    if (!set) listeners.set(event, (set = new Set()));
    set.add(fn);
    return () => { set.delete(fn); };
  },
};
contextBridge.exposeInMainWorld('evecyno', api);
