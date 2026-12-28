// The page entry (static/main.html loads it as a module): builds the app on the host namespaces, mounts the shell on the board's root, then starts the app so the
// views show the opening state first. Everything with logic is in shell-view.ts and app.ts; this file only touches the document and the host.
// The evecyno.fit handlers are registered by bootPage at once, before the app is built (boot.ts).
import { bootApp } from '../app/app.js';
import { api, createPermissionGate, permissionsPort, servicesPort } from '../host.js';
import { bootPage } from './boot.js';

/** The page copy: a selected textarea and execCommand, inside a click (the host has no clipboard write). */
function copyText(text: string): boolean {
  const box = document.createElement('textarea');
  box.value = text;
  document.body.appendChild(box);
  box.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  box.remove();
  return ok;
}

async function boot(): Promise<void> {
  const root = document.querySelector('.fm') as HTMLElement | null;
  if (root === null) return;
  const gate = createPermissionGate();
  const { app } = await bootPage({
    doc: document, root, gate, makeApp: bootApp, services: servicesPort(),
    env: {
      clock: { now: () => Date.now(), setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms) as unknown as number, clearTimeout: (h) => { if (h !== undefined) globalThis.clearTimeout(h); } },
      copyText,
      theme: api().theme,
      // the host's esi namespace, read at each press (app/save.ts makes the one write call), and permissions.get for the write item.
      saveGame: { esi: () => api().esi, permissions: permissionsPort() },
    },
  });
  window.addEventListener('pagehide', () => { app.stop(); });
}

void boot();
