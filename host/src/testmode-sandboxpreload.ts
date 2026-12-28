// Test builds only: the session preload testmode-sandboxwatch.ts registers on every session. It runs in the same renderer process as the
// page's own preload and reports that process's `process.sandboxed` (undefined, so false, in an unsandboxed renderer). Uses only `electron`'s
// ipcRenderer, which a sandboxed preload may require. Product builds neither contain nor register this file.
import { ipcRenderer } from 'electron';

ipcRenderer.send('test:sandboxed', process.sandboxed === true);
