// Entry of the overview's own window (characters.html): the host window `view:characters`. The title bar is a pop-out's (pin, back to the main
// window, minimise, close; no Maximise); below it the overview module draws what it draws in the main window, always in its compact form (
// no wallet and queue columns). It holds no plugin view. "Add characters" and "Re-authorise" belong to the main window: the host brings
// it forward and opens the wizard there; this window stays as it is.
import './theme.js';
import { call } from './bridge.js';
import { $ } from './dom.js';
import { initChrome, setTitle } from './chrome.js';
import { guardDrops } from './common.js';
import { mountOverview } from './overview.js';
import { initPrompt } from './prompt.js';

guardDrops();
const win = $(document.body, '.win');
const root = $(win, '[data-repo-only]');

async function boot(): Promise<void> {
  await initChrome(win);
  initPrompt(win);
  setTitle(win, 'EVE-CYNO', 'Characters'); // kept for after a permission request, which owns the bar while it lasts
  const ov = mountOverview(root, { compact: () => true, add: () => { void call('characters.add', {}).catch(() => {}); } });
  await ov.ready;
}

void boot().then(() => { document.body.dataset.booted = 'true'; });
