// The command palette (Ctrl+K): host and plugin commands side by side. It sits over the plugin's slot, so it opens through the host
// layer. The host does the searching (`palette.query`); Host rows (Home, Open <plugin>) run here because they change what the page
// shows, plugin command rows run through `palette.run`. Up/Down move, Enter runs, Tab jumps to the next group, Escape closes.
import { call } from './bridge.js';
import { $, text, tpl } from './dom.js';
import { press, setColor, setLabel } from './common.js';
import { marketVisible } from './marketgate.js';
import { dropPopup, pushPopup, releaseLayer, withLayer } from './layer.js';
import type { Popup } from './layer.js';
import type { PaletteRow } from '../shared/hostui';

// The board names the host group "EVE-Cyno"; the rows' chip says "Host".
const GROUP_LABEL: Record<PaletteRow['group'], string> = { Characters: 'Characters', 'Plugin commands': 'Plugin commands', 'Plugin settings': 'Plugin settings', Host: 'EVE-Cyno' };

let opening = false;
let current: Popup | undefined;

export type PaletteActions = { home(): void; open(pluginId: string): void; popout(pluginId: string): void; /** The character overview (the host row "Characters"). */ characters?(focus?: number): void; /** The add-characters wizard (the host row "Add characters"). */ add?(): void; /** The re-authorisation dialog (the host row "Re-authorise <n>"). */ reauth?(): void; /** The Marketplace: the host row "Marketplace" (empty query), or the footer's "Browse the marketplace" with what was typed (it becomes the search field's value). */ market?(query: string): void; /** Settings at a page: the host row "Settings, Updates" (`updates`). */ settings?(page: string): void; /** The plugin whose view the window shows (null: Home). */ current?(): string | null };

/** Opens the palette (once: a second call while it is open or opening does nothing). */
export async function openPalette(actions: PaletteActions): Promise<void> {
  if (opening || current) return;
  opening = true;
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const frag = tpl('palette');
  const scrim = $(frag, '.scrim');
  const pal = $(frag, '.pal');
  const pi = $(pal, '.pi');
  const pf = $(pal, '.pf');
  for (const n of [...pal.querySelectorAll('.pg, .pr')]) n.remove();
  // The board draws the typed text and a caret; here it is a real input (repo-only, no class), styled to look the same.
  for (const n of [...pi.childNodes]) if (n.nodeType === Node.TEXT_NODE) n.remove();
  pi.querySelector('.caret')?.remove();
  pi.querySelector('.sp')?.remove();
  const input = document.createElement('input');
  input.setAttribute('data-repo-only', 'true');
  input.type = 'text';
  input.placeholder = 'Search or run';
  input.maxLength = 200;
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.setAttribute('aria-label', 'Search or run');
  input.style.cssText = 'flex:1;min-width:0;background:transparent;border:0;outline:0;color:inherit;font:inherit;padding:0';
  pi.insertBefore(input, pi.querySelector('.kbd'));
  const browse = pf.lastElementChild as HTMLElement | null;
  if (browse) browse.hidden = !marketVisible(); // "No match? Browse the marketplace": shown while a verified list is held

  // The result list scrolls under the search field and above the footer: a glue wrapper with `.scroll` and a cap from the window height.
  const list = document.createElement('div');
  list.setAttribute('data-repo-only', 'true');
  list.classList.add('scroll');
  list.style.maxHeight = `${Math.max(120, window.innerHeight - 44 - 46 - 34 - 28)}px`;
  pal.insertBefore(list, pf);

  let rows: PaletteRow[] = [];
  let els: HTMLElement[] = [];
  let sel = 0;
  let seq = 0;
  let closed = false;

  const select = (i: number): void => {
    if (els.length === 0) return;
    sel = Math.max(0, Math.min(els.length - 1, i));
    els.forEach((e, k) => e.classList.toggle('sel', k === sel));
    els[sel].scrollIntoView({ block: 'nearest' });
  };

  const render = (items: PaletteRow[]): void => {
    for (const n of [...pal.querySelectorAll('.pg, .pr')]) n.remove();
    rows = items;
    els = [];
    let group: PaletteRow['group'] | undefined;
    for (const r of items) {
      if (r.group !== group) {
        group = r.group;
        const g = $(tpl('palette-group'), '.pg');
        text(g, GROUP_LABEL[r.group]);
        list.append(g);
      }
      const chipped = r.group === 'Plugin commands' || r.group === 'Plugin settings'; // both draw the plugin chip
      const el = $(tpl(chipped ? 'palette-row' : 'palette-row-host'), '.pr');
      if (chipped) {
        const chip = $(el, '.pc2');
        setColor(chip, r.colorClass ?? '');
        setLabel(chip, r.pluginName ?? '');
      }
      text($(el, 'b'), r.title);
      const rt = el.querySelector('.rt');
      if (rt && r.hint) text(rt, r.hint);
      el.addEventListener('click', () => run(r));
      el.addEventListener('mousemove', () => { const k = els.indexOf(el); if (k !== sel) select(k); });
      list.append(el);
      els.push(el);
    }
    select(0);
  };

  const query = async (): Promise<void> => {
    const mine = ++seq;
    let found: PaletteRow[] = [];
    try { found = await call('palette.query', { q: input.value }); } catch { found = []; }
    if (mine === seq && !closed) render(found);
  };

  let refocus = true; // false while a host row runs: the view the palette was opened over is about to go (Home, another plugin, a pop-out)
  const popup: Popup = {
    floating: true,
    close: () => {
      if (closed) return;
      closed = true;
      scrim.remove();
      pal.remove();
      dropPopup(popup);
      current = undefined;
      releaseLayer(refocus);
      if (opener?.isConnected) opener.focus();
    },
  };

  function run(r: PaletteRow): void {
    // The keyboard goes back to the view only when the row leaves it where it is: a command, "Open <the plugin already shown>", or the
    // pop-out of another plugin. Home, another plugin, or this plugin's own pop-out take the view away.
    const shown = actions.current?.() ?? null;
    refocus = r.group === 'Plugin commands' || (r.key.startsWith('host:open:') && r.pluginId === shown) || (r.key.startsWith('host:popout:') && r.pluginId !== shown);
    popup.close(); // the layer is lowered before anything runs, so what the command opens is never under the popup
    if (r.key === 'host:home') actions.home();
    else if (r.key.startsWith('host:open:') && r.pluginId) actions.open(r.pluginId);
    else if (r.key.startsWith('host:popout:') && r.pluginId) actions.popout(r.pluginId);
    else if (r.key === 'host:characters') actions.characters?.();
    else if (r.key === 'host:characters:add') actions.add?.();
    else if (r.key === 'host:reauth') actions.reauth?.();
    else if (r.key === 'host:market') actions.market?.('');
    else if (r.key === 'host:settings:updates') actions.settings?.('updates');
    else if (r.key.startsWith('set:') && r.pluginId) actions.settings?.(`plugins/${r.pluginId}`); // a plugin setting: its settings form
    else if (r.key.startsWith('char:')) { void call('palette.run', { key: r.key }).catch(() => {}); actions.characters?.(Number(r.key.slice(5))); } // a character row: the host focuses it; the page shows the overview itself (the event never navigates); its id goes along so the focus is sent again once the page is drawn
    else if (r.group === 'Plugin commands') void call('palette.run', { key: r.key }).catch(() => {});
  }

  /** The index of the first row of the group after (dir 1) or before (dir -1) the selected row's group, wrapping. */
  const groupJump = (dir: 1 | -1): number => {
    const starts = rows.map((r, i) => (i === 0 || rows[i - 1].group !== r.group ? i : -1)).filter(i => i >= 0);
    if (starts.length === 0) return 0;
    const at = starts.filter(i => i <= sel).length - 1; // the group the selection is in
    return starts[(at + dir + starts.length) % starts.length];
  };

  // "No match? Browse the marketplace": the Marketplace opens with what was typed in its search field. The text is a value, never markup.
  const browseNow = (): void => {
    refocus = false; // the Marketplace replaces the view the palette was opened over
    const typed = input.value.trim();
    popup.close();
    actions.market?.(typed);
  };
  if (browse) press(browse, browseNow);
  input.addEventListener('input', () => void query());
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); select(sel + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); select(sel - 1); }
    else if (e.key === 'Tab') { e.preventDefault(); select(groupJump(e.shiftKey ? -1 : 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (rows[sel]) run(rows[sel]); else if (browse && !browse.hidden) browseNow(); } // no result: Enter browses
  });
  scrim.addEventListener('pointerdown', () => popup.close());

  try {
    await query();
    await withLayer(() => {
      const win = $(document, '.win');
      win.append(scrim, pal);
      pushPopup(popup);
      current = popup;
      input.focus();
    });
  } finally {
    opening = false;
  }
}
