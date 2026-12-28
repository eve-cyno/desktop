// The main page: hands the host, the document, the bus channel and the clocks to the app (mainapp.ts) and starts it. A page opened
// outside the host has no eveCyno global and stays as the static markup.
import { api, hasHost } from '../host.js';
import { CHANNEL } from '../logic/bus.js';
import { startMain } from './mainapp.js';

const root = document.querySelector<HTMLElement>('[data-t="page"]');
if (root !== null && hasHost()) {
  void startMain({
    host: api(), doc: document, root, channel: new BroadcastChannel(CHANNEL), now: () => Date.now(),
    timers: {
      setInterval: (fn, ms) => window.setInterval(fn, ms), clearInterval: (id) => { window.clearInterval(id); },
      setTimeout: (fn, ms) => window.setTimeout(fn, ms), clearTimeout: (id) => { window.clearTimeout(id); },
    },
  });
}
