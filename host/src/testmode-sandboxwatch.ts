// SB-all-sandboxed (test builds only). Every session gets a small session preload (testmode-sandboxpreload.js) that runs next to the page's
// own preload, in the same renderer process, and reports its `process.sandboxed`. `done()` of every test mode (and the tray mode's own pass)
// asks `sandboxVerdict()` before TEST_PASS: a web contents that reported "not sandboxed", or a live one that finished loading a page but never
// reported (a session the watch missed), fails the run. So the check covers every web contents kind the run created (host pages, plugin views
// and overlays, pop-outs, the overview, toasts, thumbnails; prompts render inside those host pages), not a sample. Each pass logs one SB_ALL
// line with the kinds seen; test.sh's sb-all-kinds step checks that the whole GUI group saw every kind. Nothing here reaches a product build.
import { app, ipcMain, session, webContents } from 'electron';
import type { Session } from 'electron';
import path from 'node:path';

type Rec = { sandboxed: boolean; kind: string };
const records = new Map<number, Rec>();
const seenSessions = new WeakSet<Session>();

/** A coarse, path-free label of a page: `host:<page>`, `thumb:<page>` (the thumbnail slot, eve-host://thumbs), `plugin`, `file:<page>`, or the scheme. */
export function kindOf(url: string): string {
  try {
    const u = new URL(url);
    const page = () => (u.pathname.split('/').pop() || 'index').replace(/\.html$/, '') || 'index';
    if (u.protocol === 'eve-host:') return `${u.host === 'thumbs' ? 'thumb' : 'host'}:${page()}`;
    if (u.protocol === 'eve-plugin:') return 'plugin';
    if (u.protocol === 'file:') return `file:${page()}`;
    return u.protocol.replace(/:$/, '') || 'other';
  } catch { return 'other'; }
}

function attach(ses: Session): void {
  if (seenSessions.has(ses)) return;
  seenSessions.add(ses);
  ses.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'testmode-sandboxpreload.js') });
}

let installed = false;
export function installSandboxWatch(): void {
  if (installed) return;
  installed = true;
  ipcMain.on('test:sandboxed', (e, sandboxed: unknown) => {
    const prev = records.get(e.sender.id);
    const main = e.senderFrame === e.sender.mainFrame;
    records.set(e.sender.id, {
      sandboxed: sandboxed === true && (prev?.sandboxed ?? true), // one "no" stays a "no" for this web contents
      kind: main || !prev ? kindOf(e.senderFrame?.url ?? e.sender.getURL()) : prev.kind,
    });
  });
  attach(session.defaultSession);
  app.on('session-created', attach);
}

// A page counts once it has finished loading: the preload reports before any page script, so a loaded page that never reported ran without it.
const loaded = (url: string): boolean => url !== '' && url !== 'about:blank' && !url.startsWith('chrome-error:') && !url.startsWith('devtools:');

/** '' when every web contents seen is sandboxed; otherwise the findings (never throws: a failing check fails the run). Logs one SB_ALL line
 * (kinds and counts only: no URL, id or path). Without installSandboxWatch there is nothing to judge: '' and no SB_ALL line, which the
 * sb-all-kinds step of test.sh then reports as missing kinds. */
export function sandboxVerdict(): string {
  if (!installed) return '';
  try {
    const bad: string[] = [];
    const kinds = new Set<string>();
    for (const r of records.values()) {
      kinds.add(r.kind);
      if (!r.sandboxed) bad.push(`${r.kind} is not sandboxed`);
    }
    for (const wc of webContents.getAllWebContents()) {
      if (wc.isDestroyed() || wc.isCrashed() || wc.isLoading() || !loaded(wc.getURL()) || records.has(wc.id)) continue;
      bad.push(`${kindOf(wc.getURL())} never reported`);
    }
    console.log(`SB_ALL kinds=${[...kinds].sort().join(',') || '-'} contents=${records.size} problems=${bad.length}`);
    return bad.length ? `SB-all-sandboxed: ${[...new Set(bad)].join('; ')}` : '';
  } catch { return 'SB-all-sandboxed: the check itself failed'; }
}
