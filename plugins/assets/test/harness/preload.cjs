// Preload of the headless harness: exposes the `eveCyno` global the plugin page reads, bridged over IPC to the fakes in the Electron main
// process (test/harness/world.mjs). Only the namespaces and methods the page uses; the shape is the host API's (src/host.ts HostApi).
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const settingHandlers = [];
ipcRenderer.on('assets-harness:setting-changed', (_e, change) => { for (const h of settingHandlers) h(change); });

const themeHandlers = [];
ipcRenderer.on('assets-harness:theme-changed', (_e, theme) => { for (const h of themeHandlers) h(theme); });

// An error of a fake travels as { code, message } and rejects with that plain object, as host/src/preload-plugin.ts does. Never an Error with a `code`:
// the context bridge copies only an Error's message, so the page would read every refusal as `internal`.
async function call(method, params) {
  const r = await ipcRenderer.invoke('assets-harness:call', method, params);
  if (r && r.error) throw { code: r.error.code, message: r.error.message };
  return r.value;
}

contextBridge.exposeInMainWorld('eveCyno', {
  host: { capabilities: () => call('host.capabilities') },
  db: {
    migrate: (p) => call('db.migrate', p),
    query: (p) => call('db.query', p),
    write: (p) => call('db.write', p),
    usage: () => call('db.usage'),
  },
  esi: { get: (p) => call('esi.get', p), lookup: (p) => call('esi.lookup', p) },
  data: { getPack: (p) => call('data.getPack', p) },
  characters: { list: () => call('characters.list') },
  // A 1.13 host has stream save; the page's probe asks for all four methods (`large file saving`). world.mjs sends them to the fake's FakeFiles,
  // which needs a gesture credit per dialog (host.files.gesture()), as the host needs a user gesture.
  files: {
    saveText: (p) => call('files.saveText', p),
    beginSave: (p) => call('files.beginSave', p),
    writeChunk: (p) => call('files.writeChunk', p),
    endSave: () => call('files.endSave'),
    abortSave: () => call('files.abortSave'),
  },
  // plugin API 1.34: item pictures (the host's data: URL, or null). Only the typeIcon call, as the page uses.
  ...(process.argv.includes('--no-images') ? {} : { images: { typeIcon: (p) => call('images.typeIcon', p) } }),
  settings: { get: () => call('settings.get'), onChanged: (h) => { settingHandlers.push(h); } },
  // The same code path as the host: the page reads its tokens from here (the harness injects no CSS).
  theme: { get: () => call('theme.get'), onChanged: (h) => { themeHandlers.push(h); } },
});
