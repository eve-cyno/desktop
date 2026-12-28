// Plugin entry: on load in the host page, boot the plugin on #in-root (static/main.html). The wiring lives in boot.ts.
import type { EveCyno } from '@eve-cyno/plugin-api';
import { boot } from './boot.js';
import { showFatal } from './fatal.js';
import { setIconPort, typeIconPort } from './ui/item.js';

const host = (globalThis as { eveCyno?: EveCyno }).eveCyno;
const hasDoc = typeof document !== 'undefined';
const root = hasDoc ? document.getElementById('in-root') : null;
const fail = (text: string, e?: unknown): void => { console.error(`industry: ${text}`, e); if (hasDoc) showFatal(document, root, `Industry could not start: ${text}.`); };
// Asked once: the type icons of a 1.34.0 host, nothing on an older one.
if (host) setIconPort(typeIconPort(host));
if (!host) fail('the host API (eveCyno) is missing');
else if (!root) fail('the page root (#in-root) is missing');
else {
  try { void boot(host, root).ready.catch((e: unknown) => { fail('boot failed', e); }); } catch (e) { fail('boot failed', e); }
}
