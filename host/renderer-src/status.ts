// The top bar's status area (`.st`): the host's own rows (ESI, the vault, the service, the clipboard indicator) and the plugins' status
// items, all drawn from the board's `.sti` markup. A row's tone sets the dot colour with `--sc`, the way the board does; a plugin row
// takes its plugin's colour. Every string goes in as text.
import { call, on } from './bridge.js';
import { $, tpl } from './dom.js';
import { setColor, setLabel } from './common.js';
import type { StatusRow } from '../shared/hostui';

const TONE: Record<StatusRow['tone'], string> = { ok: 'var(--c-ok)', warn: 'var(--c-warn)', bad: 'var(--c-bad)', attention: 'var(--c-warn)' };

// Narrow mode (below 1200 DIP) keeps the host rows only, each as one short word with its dot (the 960 boards).
const SHORT: Record<string, string> = { 'host:esi': 'ESI', 'host:vault': 'Vault', 'host:sidecar': 'Service', 'host:clipboard': 'Clipboard' };

type Item = { el: HTMLElement; tone: string; timer?: number };

const REV_MS = 600; // the ring runs 480 ms; the attribute goes after it, so an element put back into the bar never replays it

/** Flips `data-rev` a/b (restarting the ring once) and removes it again once the ring is over. */
function ring(it: Item): void {
  it.el.dataset.rev = it.el.dataset.rev === 'a' ? 'b' : 'a';
  clearTimeout(it.timer);
  it.timer = window.setTimeout(() => it.el.removeAttribute('data-rev'), REV_MS);
}

/**
 * Draws the rows into `.st`, keyed by row id: an item keeps its element while its row stays, and only the text, title, colour and
 * `--sc` move in place, so the dot's colour can fade. A change of tone (a plugin row: of its colour class) flips `data-rev` a/b, which
 * restarts the ring once. After the first draw, a host row that appears (Re-authorise, Vault locked, Sign-in down, Service stopped) rings once too.
 * The first draw, a plugin row that appears, a text-only change and a redraw of the same rows never flip it.
 */
function draw(st: HTMLElement, items: Map<string, Item>, rows: StatusRow[], narrow: boolean, first: boolean): void {
  const shown = rows.filter(r => !(narrow && r.pluginId !== undefined));
  const keep = new Set(shown.map(r => r.id));
  for (const [id, it] of items) if (!keep.has(id)) { it.el.remove(); items.delete(id); }
  shown.forEach((r, i) => {
    let it = items.get(r.id);
    const plugin = r.pluginId !== undefined && r.colorClass !== undefined;
    const tone = plugin ? `c:${r.colorClass}` : `t:${r.tone}`;
    if (!it) {
      const sti = $(tpl('sti'), '.sti');
      sti.dataset.row = r.id;
      const run = (): void => { void call('status.run', { id: r.id }).catch(() => {}); };
      sti.addEventListener('click', () => { if (sti.dataset.clickable === '1') run(); });
      sti.addEventListener('keydown', e => { if (sti.dataset.clickable === '1' && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); run(); } });
      it = { el: sti, tone };
      items.set(r.id, it);
      if (!first && r.pluginId === undefined) ring(it);
    } else if (it.tone !== tone) {
      ring(it);
      it.tone = tone;
    }
    const sti = it.el;
    setLabel(sti, narrow ? (r.narrow ?? SHORT[r.id] ?? r.text) : r.text);
    sti.title = narrow ? r.text : (r.tooltip ?? '');
    if (!sti.title) sti.removeAttribute('title');
    if (plugin) {
      setColor(sti, r.colorClass!);
      sti.style.setProperty('--sc', 'var(--pc)'); // the plugin's own colour, like the board's Intel item
    } else {
      for (const c of [...sti.classList]) if (c.startsWith('c-')) sti.classList.remove(c); // a host row has no plugin colour
      sti.style.setProperty('--sc', TONE[r.tone]);
    }
    if (r.clickable) {
      sti.dataset.clickable = '1';
      sti.tabIndex = 0;
      sti.setAttribute('role', 'button');
    } else {
      delete sti.dataset.clickable;
      sti.removeAttribute('tabindex');
      sti.removeAttribute('role');
    }
    if (st.children[i] !== sti) st.insertBefore(sti, st.children[i] ?? null); // moved only when out of place: a re-insert would replay the ring
  });
}

/** Fills `.st` and follows `status.changed`. The listener is up before the first list is asked for. */
export async function initStatus(win: HTMLElement): Promise<void> {
  const st = $(win, '.top .st');
  let seen = false;
  let rows: StatusRow[] = [];
  let drawnNarrow: boolean | undefined;
  let drawn = false; // the first draw rings nothing
  const items = new Map<string, Item>();
  const redraw = (): void => { drawnNarrow = win.dataset.mode === 'narrow'; draw(st, items, rows, drawnNarrow, !drawn); drawn = true; };
  on('status.changed', list => { seen = true; rows = list; redraw(); });
  on('window.state', () => { if ((win.dataset.mode === 'narrow') !== drawnNarrow) redraw(); });
  try { rows = await call('status.list', {}); } catch { rows = []; }
  if (!seen) redraw();
}
