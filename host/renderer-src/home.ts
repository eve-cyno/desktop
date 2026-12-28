// The home page: the header (count of enabled plugins and alerts) and the grid of plugin tiles, filled from the inert templates
// copied from the design boards. Every plugin string goes in through textContent (dom.text), never as markup.
import { call } from './bridge.js';
import { $, text, tpl } from './dom.js';
import { relTime } from './time.js';
import { isOn, setColor, setIcon, setLabel } from './common.js';
import { marketVisible, updateOff, updateRow } from './marketgate.js';
import { removableOf } from './menus.js';
import { dropIndex, moveBy, ordinal } from './reorder.gen.js';
import type { HomeItem } from '../shared/hostui';

export type Mode = 'narrow' | 'g3' | 'g4';
/** `menu` opens the tile's context menu at the point (right-click, or the menu key). */
export type TileActions = {
  open(id: string): void; menu?(it: HomeItem, x: number, y: number, opener: HTMLElement): void;
  /** The Marketplace (the Add plugin tile and the empty Home's button, shown only while a verified list is held). */
  market?(): void;
  /** Settings, Plugins, with the uninstall question for the plugin (the revoked tile's Remove). */
  uninstall?(id: string): void;
  /** Settings, Plugin sources, with the address filled in (the source-off tile's "Add the source again"). */
  again?(address: string): void;
};

function activate(el: HTMLElement, fn: () => void): void {
  el.addEventListener('click', e => { e.stopPropagation(); fn(); });
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  // A held key's repeat presses nothing again (one Update per press, as the Marketplace's buttons).
  el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); if (!e.repeat) fn(); } });
}

const fire = (p: Promise<unknown>): void => { p.catch(() => {}); };
/** The plugins whose `market.update` the host has not answered yet: one press, one call, through the redraws of the tile (cleared when the host answers or the call fails). */
const updating = new Set<string>();
const askUpdate = (id: string): void => {
  if (updating.has(id)) return;
  updating.add(id);
  fire(call('market.update', { id }).finally(() => { updating.delete(id); }));
};

type Base = 'tile' | 'tile-normal' | 'tile-attention' | 'tile-disabled' | 'tile-crashed' | 'tile-consent' | 'tile-own' | 'tile-suspended' | 'tile-first' | 'tile-revoked' | 'tile-srcoff';

/** The plugin's private source is gone (removed, or never known to this app): it gets its own tile. */
const srcOffOf = (it: HomeItem): { off: 'removed' | 'unknown'; address: string } | undefined => (it.source && 'off' in it.source ? it.source : undefined);

function baseOf(it: HomeItem): Base {
  if (it.state === 'revoked') return 'tile-revoked'; // before anything else: a revoked plugin never looks enabled or healthy
  if (srcOffOf(it)) return 'tile-srcoff'; // like a revoked tile (dimmed, opens nothing) but warn, not red: the plugin is not harmful, its source is gone
  if (it.state === 'disabled') return 'tile-disabled';
  if (it.state === 'needsConsent') return 'tile-consent';
  if (it.state === 'crashed') return 'tile-crashed';
  if (it.popped) return 'tile-own';
  if (it.state === 'suspended') return 'tile-suspended';
  if (!it.tile) return it.state === 'starting' ? 'tile-first' : 'tile-normal'; // the skeleton only while the first start runs
  return it.tile.severity === 'alert' ? 'tile' : it.tile.severity === 'attention' ? 'tile-attention' : 'tile-normal';
}

// A tile in its own window or suspended keeps the summary's severity (the board draws the alert on the own-window tile).
function keepSeverity(root: HTMLElement, tf: HTMLElement, sev: 'normal' | 'attention' | 'alert'): void {
  root.classList.remove('alert', 'attention');
  tf.querySelector('.sev')?.remove();
  if (sev === 'normal') return;
  if (sev === 'alert') root.classList.add('alert'); else root.classList.add('attention');
  tf.prepend($(tpl(sev === 'alert' ? 'tile' : 'tile-attention'), '.sev'));
}

const LAST: Record<'normal' | 'attention' | 'alert', string> = { normal: 'Last: Normal', attention: 'Last: Attention', alert: 'Last: Alert' };
const QUICK: ReadonlySet<Base> = new Set<Base>(['tile', 'tile-normal', 'tile-attention', 'tile-own', 'tile-first']);
// The running tiles that can show the update offer (H:11): the others already show their own state in the one `.sbox` a tile has.
const OFFER: ReadonlySet<Base> = new Set<Base>(['tile', 'tile-normal', 'tile-attention']);

/** Replaces the text node of `el` that sits beside its children (an icon, a button), keeping them where they are. */
function setLead(el: Element, s: string): void {
  const t = [...el.childNodes].find(n => n.nodeType === Node.TEXT_NODE);
  if (t) t.textContent = s; else el.insertBefore(document.createTextNode(s), el.querySelector('.btn'));
}

/** A button that cannot be pressed now: the board's disabled form (`.dis`, no `.g`), the reason as its title; a press on it opens nothing, not even the tile. */
function drawOff(btn: HTMLElement, why: string): void {
  btn.classList.remove('g');
  btn.classList.add('dis');
  btn.setAttribute('aria-disabled', 'true');
  btn.title = why;
  btn.addEventListener('click', e => e.stopPropagation());
}

/** What a tile with nothing of its own to show says, by the plugin's state: the host's words, never the plugin's. One short line each: the `.tt` is a single line (ellipsis), so a longer text is cut on a narrow tile. */
export const PLACEHOLDERS = {
  revoked: 'Revoked by marketplace.', disabled: 'Turned off.', consent: 'Needs permission.', crashed: 'Stopped. Restart it.',
  own: 'Open in its own window.', suspended: 'Asleep. Wake it.', stopped: 'Not running. Open it.', idle: 'Nothing to show yet.',
} as const;
/** The private source that revoked the plugin, as its tile names it ("its source" when the host has no name for it); null for the marketplace. */
const revokerOf = (it: HomeItem): string | null => (it.revokedBy === undefined ? null : it.revokedBy || 'its source');
/**
 * The source's name in the revoked tile's status box: at most 15 characters (a longer one ends in "…"), so "Revoked by <name>" is never longer
 * than the board's "Revoked by the marketplace" (26). The box does not wrap and has no ellipsis of its own; the body's `.tt` has one.
 */
const SBOX_NAME_MAX = 15;
const sboxName = (s: string): string => { const c = Array.from(s); return c.length <= SBOX_NAME_MAX ? s : c.slice(0, SBOX_NAME_MAX - 1).join('') + '…'; };
function placeholderOf(it: HomeItem, base: Base): string {
  if (base === 'tile-revoked') { const by = revokerOf(it); return by === null ? PLACEHOLDERS.revoked : `Revoked by ${by}.`; } // copy only (divergence.md)
  if (base === 'tile-srcoff') return PLACEHOLDERS.revoked;
  if (base === 'tile-disabled') return PLACEHOLDERS.disabled;
  if (base === 'tile-consent') return PLACEHOLDERS.consent;
  if (base === 'tile-crashed') return PLACEHOLDERS.crashed;
  if (base === 'tile-own') return PLACEHOLDERS.own;
  if (base === 'tile-suspended') return PLACEHOLDERS.suspended;
  return it.state === 'stopped' ? PLACEHOLDERS.stopped : PLACEHOLDERS.idle;
}

/** One tile: the template of its state, filled with the plugin's data. */
export function buildTile(it: HomeItem, actions: TileActions): HTMLElement {
  const base = baseOf(it);
  // A revoked plugin with a fix listed has the room for two buttons (the label reads "Revoked"); every revoked tile is .consent (the default cursor, no
  // pointer: it opens nothing), the buttons keep theirs
  const fix = base === 'tile-revoked' && it.update !== undefined;
  const srcOff = base === 'tile-srcoff' ? srcOffOf(it) : undefined;
  const root = $(tpl(fix ? 'tile-revoked-fix' : srcOff ? 'tile-revoked' : base), '.tile');
  if (base === 'tile-revoked') root.classList.add('consent');
  // The status box of a private source's revocation names the source ("Revoked by the marketplace" otherwise); the fix form reads "Revoked"
  const by = base === 'tile-revoked' && !fix ? revokerOf(it) : null;
  if (by !== null) setLead($(root, '.sbox'), `Revoked by ${sboxName(by)}`);
  if (srcOff) { // the board's `.tile.stale.consent.dis`; its status box is the source's own (Source removed / Source not known), the buttons are Add the source again and Uninstall
    root.classList.add('consent', 'dis');
    $(root, '.sbox').replaceWith($(tpl(srcOff.off === 'removed' ? 'src-tile-sbox' : 'src-tile-sbox-unknown'), '.sbox'));
  }
  setColor(root, it.colorClass);
  root.dataset.id = it.id;
  root.tabIndex = 0;
  text($(root, '.pn'), it.name);
  $(root, '.tgrip').addEventListener('click', e => e.stopPropagation()); // the grip only drags: a press on it opens nothing

  // Head: the badge when the summary has one, else the plugin's icon.
  const th = $(root, '.th');
  th.querySelector('.bdg, .ti')?.remove();
  if (it.tile?.badge && base !== 'tile-revoked' && base !== 'tile-srcoff') { // a revoked tile draws no badge (M:9 board 3), whatever the summary says
    const b = $(tpl('tile'), '.bdg'); // the board's badge; a normal summary gets the neutral tag (see divergence.md)
    const sev = it.tile.severity;
    b.className = sev === 'alert' ? 'bdg tag bad' : sev === 'attention' ? 'bdg tag warn' : 'bdg tag';
    text(b, it.tile.badge);
    th.append(b);
  } else {
    const ti = $(tpl('tile-normal'), '.ti');
    setIcon(ti, it.icon);
    th.append(ti);
  }

  // Body: the summary's title and lines. A plugin that has produced nothing to show (no summary, or one with no title and no lines) gets the host's placeholder
  // in the body's own `.tt` (copy only, divergence.md): a tile never has an empty body. A summary with a title or lines is the plugin's own state and stays as it is.
  const tt = root.querySelector('.tt');
  const tl = root.querySelector('.tl');
  const empty = !it.tile || (!it.tile.title && it.tile.lines.length === 0);
  if (base === 'tile-first') { /* the skeleton and its "First start" line are the body */ }
  else if (empty && tt) { text(tt, placeholderOf(it, base)); tl?.remove(); }
  else if (it.tile) {
    if (tt && it.tile.title) text(tt, it.tile.title); else tt?.remove();
    if (tl && it.tile.lines.length > 0) {
      tl.replaceChildren(...it.tile.lines.map(l => { const li = document.createElement('li'); text(li, l); return li; }));
    } else tl?.remove();
  } else { tt?.remove(); tl?.remove(); }

  // Foot: last severity (stale tiles), quick action, age.
  const tf = $(root, '.tf');
  if (base === 'tile-own' || base === 'tile-suspended') keepSeverity(root, tf, it.tile?.severity ?? 'normal');
  const sev = tf.querySelector('.sev');
  if (sev && (base === 'tile-revoked' || base === 'tile-srcoff')) { if (!it.tile || empty) sev.remove(); } // the board's "Last update": a revoked tile has no severity of its own
  else if (sev && base !== 'tile' && base !== 'tile-attention' && base !== 'tile-own' && base !== 'tile-suspended') {
    if (it.tile && !empty) text(sev, LAST[it.tile.severity]); else sev.remove();
  }
  const asof = tf.querySelector('.asof');
  if (asof) {
    if (it.tile && !empty) { text(asof, relTime(it.tile.asOf)); (asof as HTMLElement).dataset.asof = it.tile.asOf; }
    else if (it.state !== 'starting') asof.remove();
    else text(asof, 'starting');
  }
  // A source the app never knew: the foot names it, "Source" and its address, in place of the summary's age
  if (srcOff?.off === 'unknown' && srcOff.address !== '') {
    const f = $(tpl('tile-revoked'), '.tf');
    const [label, addr] = [$(f, '.sev'), $(f, '.asof')];
    text(label, 'Source'); text(addr, srcOff.address); addr.title = srcOff.address;
    tf.replaceChildren(label, addr);
  }
  let qa = tf.querySelector<HTMLElement>('.qa');
  if (it.quickAction && QUICK.has(base)) {
    if (!qa) { qa = $(tpl('tile'), '.qa'); tf.insertBefore(qa, tf.querySelector('.asof')); }
    setLabel(qa, it.quickAction);
    activate(qa, () => fire(call('plugin.quick', { id: it.id })));
  } else qa?.remove();

  // The update button of a tile (the offer, a staged copy, a revoked plugin's fix): the host's Update on a click, off with the reason while the host's gate is closed.
  const wireUpdate = (go: HTMLElement): void => {
    const why = updateOff();
    if (why !== null) drawOff(go, why); else activate(go, () => askUpdate(it.id));
  };
  // The state's button.
  const btn = root.querySelector<HTMLElement>('.sbox .btn');
  if (btn) {
    const act: Partial<Record<Base, () => Promise<unknown>>> = {
      'tile-disabled': () => call('plugin.enable', { id: it.id, on: true }),
      'tile-crashed': () => call('plugin.restart', { id: it.id }),
      'tile-consent': () => call('plugin.review', { id: it.id }),
      'tile-own': () => call('plugin.open', { id: it.id }),
      'tile-suspended': () => call('plugin.restart', { id: it.id }),
    };
    const go = act[base];
    if (srcOff) {
      // Add the source again opens Settings, Plugin sources with the address filled in; Uninstall opens the uninstall question like the revoked tile's Remove
      const [again, rm] = [...root.querySelectorAll<HTMLElement>('.sbox .btn')];
      const to = actions.again;
      if (to) activate(again, () => to(srcOff.address)); else again.remove();
      rm.hidden = true;
      const remove = actions.uninstall;
      void removableOf(it.id).then(ok => { if (ok && remove && rm.isConnected) { rm.hidden = false; activate(rm, () => remove(it.id)); } });
    } else if (base === 'tile-revoked') {
      // With a fix listed the first button is Update to <version> (Review where the fix asks for more); Remove is the last. Remove opens the uninstall question.
      // A plugin the app cannot uninstall (a bundled one) has none: the button waits for the host's word.
      const [first, second] = [...root.querySelectorAll<HTMLElement>('.sbox .btn')];
      const rm = fix ? second : first;
      if (fix && it.update) { text(first, it.update.review ? 'Review' : `Update to ${it.update.version}`); wireUpdate(first); }
      rm.hidden = true;
      const remove = actions.uninstall;
      void removableOf(it.id).then(ok => { if (ok && remove && rm.isConnected) { rm.hidden = false; activate(rm, () => remove(it.id)); } });
    } else if (go) activate(btn, () => fire(go())); else btn.remove();
  }

  // The update on offer: the board's `.sbox.ice` before the foot. "Review" where the update asks for more; off, with the reason, while the host's gate is closed.
  // A copy the host has already staged is "<version> ready" with "Update now": the same Update call applies it.
  if (it.update && OFFER.has(base)) {
    // A staged copy that asks for more is still a Review (the host opens the prompt on its Update): the staged form only for a plain one. "ready" names the staged row's version.
    const row = updateRow(it.id);
    const staged = row?.phase === 'staged' && !it.update.review;
    const box = $(tpl(staged ? 'tile-staged' : 'tile-update'), '.sbox');
    setLead(box, staged ? `${row?.to ?? it.update.version} ready` : `Update ${it.update.version}`);
    const go = $(box, '.btn');
    text(go, staged ? 'Update now' : it.update.review ? 'Review' : 'Update');
    wireUpdate(go);
    tf.before(box);
  }

  const menu = actions.menu;
  if (menu) {
    root.addEventListener('contextmenu', e => { e.preventDefault(); menu(it, e.clientX, e.clientY, root); });
    root.addEventListener('keydown', e => {
      if (e.target !== root || (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey))) return;
      e.preventDefault();
      const r = root.getBoundingClientRect();
      menu(it, r.left + 24, r.top + 24, root);
    });
  }
  if (isOn(it) && !srcOff) { // a tile whose source is gone opens nothing (its buttons do the work)
    root.addEventListener('click', () => actions.open(it.id));
    root.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target === root) actions.open(it.id); });
  }
  return root;
}

// ---- reordering -----------------------------------------------------------------------------------------------------------------------------
// A tile drags by its grip (pointer events, the grip captures the pointer) after a 4 px move; Alt + an arrow key moves the focused tile one place. Both end in
// `home.reorder`; the page hears about the new order through `hooks.order` and redraws through `hooks.settle` once a drag is over.
type Hooks = { order(ids: string[]): void; settle(): void; rollback(): void };
let hooks: Hooks = { order: () => {}, settle: () => {}, rollback: () => {} };
/** The page registers how it learns of a new order (before the host confirms it), when a drag is over (it redraws with the newest list) and when main refused the order (it returns to main's last known one). */
export function setReorderHooks(h: Hooks): void { hooks = h; }

type Drag = {
  id: string; pointerId: number; grip: HTMLElement; sx: number; sy: number; active: boolean; slot: HTMLElement; lifted?: HTMLElement; dx: number; dy: number;
  x: number; y: number; target?: { index: number; mark: number; right: boolean }; raf?: number; grid: HTMLElement; scroller: HTMLElement; off: () => void;
};
let drag: Drag | undefined;
/** True while a tile is being dragged (the page holds back re-renders until the drag ends). */
export const dragging = (): boolean => drag?.active === true;

let shown: HomeItem[] = []; // the items the grid was last drawn for (the order of the tiles, kept current by moves)
let kbdFocus = false; // a tile has the keyboard focus: the header hint says how to move it
let lastMove = ''; // the live line's last "moved to" sentence (a refused move adds to it)
const SLOP = 4; // px of movement before a press on the grip becomes a drag
const EDGE = 40, STEP = 10; // the autoscroll zone and speed (px per frame)
const IDLE_HINT = 'Drag tiles to reorder';

const tilesOf = (grid: HTMLElement): HTMLElement[] => [...grid.querySelectorAll<HTMLElement>(':scope > .tile[data-id]')].filter(t => !t.classList.contains('lifted') && !t.hidden);

/** Where the tile of `id` would stand (k) and how many tiles count (n) when the list is `ids`: tiles that are on, plus the moved one. */
function placeOf(ids: string[], id: string): { k: number; n: number } {
  const on = new Map(shown.map(i => [i.id, isOn(i)]));
  const counts = (x: string): boolean => x === id || on.get(x) === true;
  const list = ids.filter(counts);
  return { k: list.indexOf(id) + 1, n: list.length };
}

/** The header hint for the state: dragging (the drop place), a focused tile (the keys), else the idle text. */
function syncHint(): void {
  const d = drawn;
  if (!d) return;
  const narrow = d.mode === 'narrow';
  let hint = d.head.querySelector<HTMLElement>('.meta > .hint');
  const drop = drag?.active && drag.target ? drag : undefined;
  if (drop && drop.target) {
    const name = shown.find(i => i.id === drop.id)?.name ?? '';
    const ids = tilesOf(drop.grid).map(t => t.dataset.id ?? '').filter(x => x !== drop.id);
    ids.splice(drop.target.index, 0, drop.id);
    const { k, n } = placeOf(ids, drop.id);
    if (!hint) { hint = $(tpl('home-head'), '.hint'); $(d.head, '.meta').append(hint); hint.dataset.made = 'true'; } // the idle narrow header draws no hint; this adds this one while dragging
    hint.setAttribute('style', 'color:var(--c-ice)');
    text(hint, `Drop to place ${name} ${ordinal(k)}${narrow ? '' : ` of ${n}`}. Esc puts it back`);
  } else if (kbdFocus && !narrow && hint) {
    hint.removeAttribute('style');
    const kbd = document.createElement('span');
    kbd.className = 'kbd';
    text(kbd, 'Alt');
    hint.replaceChildren(document.createTextNode('Move with'), kbd, document.createTextNode('+ arrow keys'));
  } else if (hint?.dataset.made) hint.remove();
  else if (hint) { hint.removeAttribute('style'); text(hint, IDLE_HINT); }
}

/** The live line (`role="status"`) sits after the scroller from the first render, empty; setting its text is what a screen reader announces. */
const liveOf = (grid: HTMLElement): HTMLElement | null => grid.parentElement?.parentElement?.querySelector<HTMLElement>(':scope > .stl') ?? null;
function setLive(grid: HTMLElement, msg: string): void {
  const line = liveOf(grid);
  if (!line) return;
  if (!line.querySelector('svg')) line.prepend($(tpl('home-live'), 'svg'));
  while (line.childNodes.length > 1) line.lastChild?.remove();
  line.append(document.createTextNode(msg));
}
function clearLive(grid: HTMLElement): void { const line = liveOf(grid); if (line) line.replaceChildren(); lastMove = ''; } // empty, not removed

const moveTimer = new WeakMap<HTMLElement, number>();
/**
 * Board `flip`: the tiles slide to their new cells. First: one read of every tile's box as it is drawn now (a tile still sliding from an earlier move is
 * read where it is). Every tile is then cleared (class, transform, transitions off) so the last read is the layout box, `change` moves the nodes, and the last
 * boxes are read together. Each moved tile gets the inverse transform with transitions off, one style flush, `.mo-move`, and the transform cleared; the class goes
 * after `--dur-2` + 60 ms, one timer per tile, so a later move is never cut short by an earlier timer. `skip` (the id of a dropped tile) takes its cell at once.
 * Only at level Full: at Reduced and Off nothing is read or set, so the cells are taken at once.
 */
function flipTiles(grid: HTMLElement, change: () => void, skip?: string): void {
  if (document.documentElement.dataset.motion !== 'full') { change(); return; }
  const els = tilesOf(grid).filter(e => e.dataset.id !== skip);
  const before = els.map(e => e.getBoundingClientRect());
  for (const e of els) {
    clearTimeout(moveTimer.get(e));
    e.classList.remove('mo-move');
    e.style.transition = 'none';
    e.style.transform = '';
  }
  change();
  const after = els.map(e => (e.isConnected ? e.getBoundingClientRect() : null));
  const ms = ((): number => {
    const v = getComputedStyle(grid).getPropertyValue('--dur-2').trim();
    const n = /ms$/.test(v) ? parseFloat(v) : parseFloat(v) * 1000;
    return Number.isFinite(n) ? n : 0;
  })();
  const moved: HTMLElement[] = [];
  els.forEach((e, i) => {
    const a = after[i];
    if (!a) return;
    const dx = before[i].left - a.left;
    const dy = before[i].top - a.top;
    if (!dx && !dy) { e.style.transition = ''; return; }
    e.style.transform = `translate(${dx}px,${dy}px)`;
    moved.push(e);
  });
  if (moved.length) grid.getBoundingClientRect(); // the one style flush: every start offset is committed with transitions off
  for (const e of moved) {
    e.classList.add('mo-move');
    e.style.transition = '';
    e.style.transform = '';
    moveTimer.set(e, window.setTimeout(() => e.classList.remove('mo-move'), ms + 60));
  }
}

/** Puts the tiles in `ids` order at once (before the host confirms it) and tells the page. */
function applyOrder(grid: HTMLElement, ids: string[], skip?: string): void {
  const add = grid.querySelector(':scope > .tile.add');
  const by = new Map(tilesOf(grid).map(t => [t.dataset.id ?? '', t]));
  flipTiles(grid, () => { for (const id of ids) { const t = by.get(id); if (t) grid.insertBefore(t, add); } }, skip);
  const item = new Map(shown.map(i => [i.id, i]));
  shown = ids.map(id => item.get(id)).filter((i): i is HomeItem => i !== undefined);
  hooks.order(ids);
}

/** Applies the order at once and asks main; true when main took it. When main refused it (a plugin left meanwhile) the page returns to main's order. */
function commit(grid: HTMLElement, ids: string[], skip?: string): Promise<boolean> {
  applyOrder(grid, ids, skip);
  return call('home.reorder', { ids }).then(() => true, () => { hooks.rollback(); return false; });
}

function paintDrag(dr: Drag): void {
  const lifted = dr.lifted;
  if (!lifted) return;
  const sr = dr.scroller.getBoundingClientRect();
  lifted.style.left = `${dr.x - dr.dx - sr.left + dr.scroller.scrollLeft}px`;
  lifted.style.top = `${dr.y - dr.dy - sr.top + dr.scroller.scrollTop}px`;
  const tiles = tilesOf(dr.grid);
  const from = tiles.indexOf(dr.slot);
  const t = dropIndex(tiles.map(el => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; }), dr.x, dr.y, from);
  dr.target = t;
  for (const old of dr.grid.querySelectorAll('.dmark')) old.remove();
  const at = tiles[t.mark];
  if (at) { const m = document.createElement('span'); m.className = t.right ? 'dmark r' : 'dmark'; at.prepend(m); }
  syncHint();
}

function beginDrag(dr: Drag): void {
  dr.active = true;
  const r = dr.slot.getBoundingClientRect();
  dr.dx = dr.sx - r.left;
  dr.dy = dr.sy - r.top;
  const lifted = dr.slot.cloneNode(true) as HTMLElement;
  lifted.classList.remove('slot');
  lifted.classList.add('lifted');
  lifted.removeAttribute('data-id');
  lifted.removeAttribute('tabindex');
  lifted.setAttribute('aria-hidden', 'true');
  lifted.inert = true;
  lifted.style.width = `${r.width}px`;
  dr.lifted = lifted;
  dr.grid.append(lifted);
  dr.slot.classList.add('slot');
  document.documentElement.setAttribute('data-tile-drag', '');
  clearLive(dr.grid);
  paintDrag(dr);
  const loop = (): void => {
    if (drag !== dr || !dr.active) return;
    const sr = dr.scroller.getBoundingClientRect();
    const before = dr.scroller.scrollTop;
    if (dr.y < sr.top + EDGE) dr.scroller.scrollTop = before - STEP;
    else if (dr.y > sr.bottom - EDGE) dr.scroller.scrollTop = before + STEP;
    if (dr.scroller.scrollTop !== before) paintDrag(dr);
    dr.raf = requestAnimationFrame(loop);
  };
  dr.raf = requestAnimationFrame(loop);
  const repaint = (): void => { if (drag === dr && dr.active) paintDrag(dr); }; // a wheel scroll moves the grid under the pointer
  dr.scroller.addEventListener('scroll', repaint, { passive: true });
  const off = dr.off;
  dr.off = () => { off(); dr.scroller.removeEventListener('scroll', repaint); };
}

/**
 * The click that follows the release reaches nothing (it would open the plugin whose tile was just dropped). On the drag's own release the
 * click comes in the same task as the pointerup (and not at all when the drop redrew the pressed tile), so the swallow ends one task later.
 * After Esc, a blur or a lost release the real release comes later: the swallow waits for the next pointerup and ends one task after it.
 * A key press or a new press ends it too, so a click made by the keyboard (Enter on a button) is never eaten.
 */
function swallowClick(onRelease: boolean): void {
  const eat = (c: Event): void => { c.stopPropagation(); c.preventDefault(); end(); };
  const later = (): void => { setTimeout(end, 0); };
  const end = (): void => {
    window.removeEventListener('click', eat, true);
    window.removeEventListener('pointerdown', end, true);
    window.removeEventListener('keydown', end, true);
    window.removeEventListener('pointerup', later, true);
  };
  window.addEventListener('click', eat, true);
  window.addEventListener('pointerdown', end, true);
  window.addEventListener('keydown', end, true);
  if (onRelease) later(); else window.addEventListener('pointerup', later, { capture: true, once: true });
}

/** Ends the drag: `place` drops the tile where the line is, else it goes back to its slot. */
function endDrag(dr: Drag, place: boolean): void {
  if (drag !== dr) return;
  drag = undefined;
  dr.off();
  if (dr.raf !== undefined) cancelAnimationFrame(dr.raf);
  const wasActive = dr.active;
  dr.active = false;
  dr.lifted?.remove();
  dr.slot.classList.remove('slot');
  for (const old of dr.grid.querySelectorAll('.dmark')) old.remove();
  document.documentElement.removeAttribute('data-tile-drag');
  if (wasActive) {
    swallowClick(place);
    if (place && dr.target) {
      const ids = tilesOf(dr.grid).map(t => t.dataset.id ?? '').filter(x => x !== dr.id);
      ids.splice(dr.target.index, 0, dr.id);
      const was = tilesOf(dr.grid).map(t => t.dataset.id ?? '');
      if (ids.join('\n') !== was.join('\n')) void commit(dr.grid, ids, dr.id); // the dropped tile takes its cell at once: only the tiles it passed slide
    }
  }
  syncHint();
  if (wasActive) hooks.settle();
}

/** Puts the dragged tile back (Esc, a pointer cancel, a window width change): no reorder. */
export function cancelDrag(): void { if (drag?.active) endDrag(drag, false); }
/** Ends any press or drag (a press that never moved is not "dragging", but it must not outlive its tile). */
function endAny(place: boolean): void { if (drag) endDrag(drag, place && drag.active); }
window.addEventListener('blur', () => endAny(false));
document.addEventListener('pointerup', e => { if (drag && e.pointerId === drag.pointerId) endAny(true); }); // safety net: the grip got no release (it was replaced); another pointer's release does not count
document.addEventListener('pointercancel', () => endAny(false));

function wireReorder(grid: HTMLElement, scroller: HTMLElement): void {
  grid.addEventListener('pointerdown', e => {
    const grip = (e.target as Element | null)?.closest<HTMLElement>('.tgrip');
    const slot = grip?.closest<HTMLElement>('.tile[data-id]');
    if (!grip || !slot || e.button !== 0 || drag || !slot.dataset.id) return;
    e.preventDefault(); // no text selection, no native drag
    grip.setPointerCapture(e.pointerId);
    const dr: Drag = { id: slot.dataset.id, pointerId: e.pointerId, grip, sx: e.clientX, sy: e.clientY, active: false, slot, dx: 0, dy: 0, x: e.clientX, y: e.clientY, grid, scroller, off: () => {} };
    const move = (m: PointerEvent): void => {
      if (m.pointerId !== dr.pointerId) return;
      if (m.buttons === 0) { endDrag(dr, false); return; } // the release never arrived
      dr.x = m.clientX;
      dr.y = m.clientY;
      if (!dr.active && Math.hypot(dr.x - dr.sx, dr.y - dr.sy) >= SLOP) beginDrag(dr);
      else if (dr.active) paintDrag(dr);
    };
    const up = (m: PointerEvent): void => { if (m.pointerId === dr.pointerId) endDrag(dr, true); };
    const stop = (m: PointerEvent): void => { if (m.pointerId === dr.pointerId) endDrag(dr, false); };
    const key = (k: KeyboardEvent): void => { if (k.key === 'Escape' && dr.active) { k.preventDefault(); k.stopPropagation(); endDrag(dr, false); } };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
    grip.addEventListener('pointercancel', stop);
    grip.addEventListener('lostpointercapture', stop);
    document.addEventListener('keydown', key, true);
    dr.off = () => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      grip.removeEventListener('pointercancel', stop);
      grip.removeEventListener('lostpointercapture', stop);
      document.removeEventListener('keydown', key, true);
      if (grip.hasPointerCapture(dr.pointerId)) grip.releasePointerCapture(dr.pointerId);
    };
    drag = dr;
  });
  // Keyboard: Alt + Left or Up moves the focused tile one place earlier, Alt + Right or Down one place later.
  grid.addEventListener('keydown', e => {
    const tile = (e.target as Element | null)?.closest<HTMLElement>('.tile[data-id]');
    const dir = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : 0;
    if (!tile || !e.altKey || dir === 0 || e.ctrlKey || e.metaKey || drag) return;
    e.preventDefault();
    e.stopPropagation();
    const id = tile.dataset.id ?? '';
    const name = shown.find(i => i.id === id)?.name ?? '';
    const ids = tilesOf(grid).map(t => t.dataset.id ?? '');
    const next = moveBy(ids, id, dir); // exactly one list place, whatever the neighbour's state
    if (!next) {
      const why = dir === 1 ? `Add plugin stays last: Alt + ${e.key === 'ArrowDown' ? 'Down' : 'Right'} on ${name} does nothing.` : `${name} is already first.`;
      setLive(grid, lastMove ? `${lastMove} ${why}` : why);
      return;
    }
    const taken = commit(grid, next);
    tile.focus(); // moving the node dropped the focus (the hint follows through focusin)
    // The line names the move once main has taken it; a refused move says nothing of "moved to" and the focus stays on the tile.
    void taken.then(ok => {
      const cur = drawn?.grid ?? grid;
      if (!ok) { cur.querySelector<HTMLElement>(`:scope > .tile[data-id="${CSS.escape(id)}"]`)?.focus(); clearLive(cur); return; }
      const { k, n } = placeOf(next, id);
      lastMove = `${name} moved to ${k} of ${n}. The rail follows the same order.`;
      setLive(cur, lastMove);
    });
  });
  grid.addEventListener('focusin', e => {
    if (!(e.target as Element | null)?.closest('.tile[data-id]')) return;
    kbdFocus = (e.target as Element).matches(':focus-visible'); // the keyboard's focus, as the ring; a click on a tile shows no hint
    syncHint();
  });
  grid.addEventListener('focusout', e => {
    const to = e.relatedTarget as Element | null;
    if (to && grid.contains(to) && to.closest('.tile[data-id]')) return; // a Tab to another tile keeps the line
    queueMicrotask(() => {
      if (grid.contains(document.activeElement) && document.activeElement?.closest('.tile[data-id]')) return;
      kbdFocus = false;
      clearLive(grid);
      syncHint();
    });
  });
}

// What a tile shows: everything of the item except the fields only the full view reads (version, context, permission count).
// the update button follows the host's gate, and a staged copy says "Update now" (the host's update row)
const tileSig = (it: HomeItem): string => JSON.stringify({ ...it, version: undefined, context: undefined, permCount: undefined, off: it.update ? updateOff() : undefined, staged: it.update && !it.update.review ? updateRow(it.id)?.phase === 'staged' : undefined, stagedTo: it.update && !it.update.review ? updateRow(it.id)?.to : undefined });

type Drawn = { mode: Mode; scroller: HTMLElement; grid: HTMLElement; head: HTMLElement; headSig: string; tiles: Map<string, { sig: string; shell: string; live: boolean; first: boolean; el: HTMLElement }> };

// A running tile whose summary alone changed is patched in place (so its fade can run), anything else is rebuilt as before. `shell` is the signature of
// everything but the summary's content; `live` says the tile is a running one with a summary to show (the three bases a summary draws into).
const hasBody = (it: HomeItem): boolean => !!it.tile && (!!it.tile.title || it.tile.lines.length > 0);
const isLive = (it: HomeItem): boolean => OFFER.has(baseOf(it)) && hasBody(it);
const shellSig = (it: HomeItem): string => tileSig({ ...it, tile: undefined });

/** Moves the parts a summary fills (badge or icon, title, lines, the foot's severity and age) from a freshly built tile into the drawn one; the quick action and everything else stay, with their focus. */
function patchTile(el: HTMLElement, fresh: HTMLElement): void {
  for (const k of ['alert', 'attention']) el.classList.toggle(k, fresh.classList.contains(k));
  const swap = (sel: string, into: Element, from: Element, place: (n: Element) => void): void => {
    const o = into.querySelector(`:scope > ${sel}`);
    const n = from.querySelector(`:scope > ${sel}`);
    if (o && n) o.replaceWith(n); else if (n) place(n); else o?.remove();
  };
  const th = $(el, '.th');
  const tf = $(el, '.tf');
  swap(':is(.bdg, .ti)', th, $(fresh, '.th'), n => th.append(n));
  swap('.tt', el, fresh, n => th.after(n));
  swap('.tl', el, fresh, n => (el.querySelector(':scope > .tt') ?? th).after(n));
  swap('.sev', tf, $(fresh, '.tf'), n => tf.prepend(n));
  swap('.asof', tf, $(fresh, '.tf'), n => tf.append(n));
  // `data-rev` starts the 120 ms fade of the parts (it flips a/b so a second patch restarts it). It goes once the fade is over: a tile that keeps it would play the
  // fade again whenever the order pass moves it (an element put back into the grid restarts its animations).
  flipRev(el);
}
const REV_MS = 600;
/** Starts the 120 ms fade of a tile's parts (`data-rev` flips a/b so a second change restarts it) and removes the attribute when it is over. */
function flipRev(el: HTMLElement): void {
  const rev = revOf.get(el) === 'a' ? 'b' : 'a';
  revOf.set(el, rev);
  el.dataset.rev = rev;
  clearTimeout(revTimer.get(el));
  revTimer.set(el, window.setTimeout(() => el.removeAttribute('data-rev'), REV_MS));
}
const revOf = new WeakMap<HTMLElement, string>(); // the last flip of a tile, kept after its attribute went
const revTimer = new WeakMap<HTMLElement, number>();
let drawn: Drawn | undefined;
let emptyEl: HTMLElement | undefined; // the drawn empty state, kept across redraws
let emptyGo: (() => void) | undefined; // its button's action, as the last call set it

const gridClass = (mode: Mode): string => (mode === 'g4' ? 'tiles g4' : mode === 'g3' ? 'tiles g3' : 'tiles g2 cmp');

function buildHead(items: HomeItem[], mode: Mode): { head: HTMLElement; sig: string } {
  const narrow = mode === 'narrow';
  const head = $(tpl(narrow ? 'home-head-narrow' : 'home-head'), '.ph');
  const on = items.filter(isOn);
  const alerts = on.filter(i => i.tile?.severity === 'alert').length;
  text($(head, '.meta > span:first-child'), `${on.length} enabled`);
  const tag = $(head, '.meta .tag');
  if (alerts === 0) tag.remove();
  else for (const n of [...tag.childNodes]) if (n.nodeType === Node.TEXT_NODE) n.textContent = `${alerts} ${alerts === 1 ? 'alert' : 'alerts'}`;
  // Plugins turned off because their source is gone are counted in a warn tag after the alerts
  const gone = { removed: 0, unknown: 0 };
  for (const i of items) { const o = srcOffOf(i); if (o) gone[o.off]++; }
  for (const k of ['removed', 'unknown'] as const) {
    if (gone[k] === 0) continue;
    const t = $(tpl('src-home-tag'), '.tag');
    for (const n of [...t.childNodes]) if (n.nodeType === Node.TEXT_NODE) n.textContent = `${gone[k]} off: source ${k === 'removed' ? 'removed' : 'not known'}`;
    $(head, '.meta').append(t);
  }
  return { head, sig: `${mode}|${on.length}|${alerts}|${gone.removed}|${gone.unknown}` };
}

/**
 * Draws the home page into `main`. A second call patches the page: a tile is rebuilt only when what it shows changed, so tiles keep their
 * identity (focus, hover and a click in progress) across unrelated updates; another width mode only gives the grid its columns.
 */
export function renderHome(main: HTMLElement, items: HomeItem[], mode: Mode, actions: TileActions): void {
  shown = items;
  if (items.length === 0) {
    drawn = undefined;
    kbdFocus = false;
    if (drag) endDrag(drag, false);
    const { head } = buildHead(items, mode);
    // Nothing is installed: the board's "Enable one in Settings" has nothing to enable, so the sentence stays out; its button browses the marketplace while a
    // verified list is held and is hidden otherwise.
    // The empty state fades in once: a redraw of the same empty page keeps the node and swaps only the header, so no animation replays.
    emptyGo = actions.market;
    if (emptyEl && main.children.length === 2 && main.lastElementChild === emptyEl) {
      emptyEl.querySelector<HTMLElement>('.btn')!.hidden = !marketVisible();
      main.firstElementChild!.replaceWith(head);
      return;
    }
    const empty = $(tpl('empty'), '.empty');
    text($(empty, 'h2'), 'No plugins installed yet.');
    $(empty, 'p').hidden = true;
    const browse = $(empty, '.btn');
    browse.hidden = !marketVisible();
    activate(browse, () => emptyGo?.()); // reads the current action: the node outlives the call that built it
    emptyEl = empty;
    main.replaceChildren(head, empty);
    return;
  }
  let built = false; // a grid drawn in this call has no earlier cells to slide from
  if (!drawn || drawn.scroller.parentElement !== main) {
    built = true;
    // The grid sits in the board's `.tscroll.scroll`: it scrolls under the fixed header, with the host scrollbar, and `.sc` shows the
    // line under the header while the grid has moved.
    const scroller = $(tpl('home-scroll'), '.tscroll');
    const grid = $(scroller, '.tiles');
    grid.className = gridClass(mode);
    scroller.addEventListener('scroll', () => scroller.classList.toggle('sc', scroller.scrollTop > 0), { passive: true });
    const add = $(tpl('tile-add'), '.tile');
    add.hidden = !marketVisible(); // Shown while a verified list is held, kept in step on every render below
    const browse = actions.market;
    if (browse) activate(add, browse);
    grid.append(add);
    wireReorder(grid, scroller);
    const h = buildHead(items, mode);
    const live = $(tpl('home-live'), '.stl');
    live.querySelector('svg')?.remove(); // the icon comes with the first text
    live.setAttribute('role', 'status');
    main.replaceChildren(h.head, scroller, live);
    drawn = { mode, scroller, grid, head: h.head, headSig: h.sig, tiles: new Map() };
  }
  const d = drawn;
  if (d.mode !== mode) { d.mode = mode; d.grid.className = gridClass(mode); }
  const h = buildHead(items, mode);
  if (h.sig !== d.headSig) { d.head.replaceWith(h.head); d.head = h.head; d.headSig = h.sig; }
  const keep = new Set(items.map(i => i.id));
  let setChanged = false; // a tile came or went: the slide is for a reorder of the same tiles only (a new tile would slide in from the grid end)
  for (const [id, t] of d.tiles) if (!keep.has(id)) { t.el.remove(); d.tiles.delete(id); setChanged = true; }
  for (const it of items) {
    const sig = tileSig(it);
    let t = d.tiles.get(it.id);
    if (!t) setChanged = true;
    if (!t || t.sig !== sig) {
      const live = isLive(it);
      const shell = shellSig(it);
      const el = buildTile(it, actions);
      if (t && t.live && live && t.shell === shell) { patchTile(t.el, el); t.sig = sig; } // only the summary changed
      else {
        // The first summary of a plugin that was starting (the skeleton tile) is the "content in" motion: the new tile's parts fade in over 120 ms, as a patched tile's do.
        if (t?.first && baseOf(it) !== 'tile-first' && hasBody(it)) flipRev(el);
        if (t) t.el.replaceWith(el); else d.grid.insertBefore(el, d.grid.lastElementChild);
        t = { sig, shell, live, first: baseOf(it) === 'tile-first', el };
        d.tiles.set(it.id, t);
      }
    }
  }
  // Put the tiles in order without touching those already in place. A real change of order of the same tiles (a refused reorder going back, another window's reorder) slides like a local one; a tile that came or went does not slide anything.
  const putInOrder = (): void => {
    let ref: Element | null = d.grid.firstElementChild;
    for (const it of items) {
      const el = d.tiles.get(it.id)!.el;
      if (el === ref) ref = ref.nextElementSibling; else d.grid.insertBefore(el, ref);
    }
  };
  const want = items.map(i => i.id).join('\n');
  if (!built && !setChanged && tilesOf(d.grid).map(x => x.dataset.id ?? '').join('\n') !== want) flipTiles(d.grid, putInOrder); else putInOrder();
  $(d.grid, ':scope > .tile.add').hidden = !marketVisible();
  if (drag && !drag.active && !drag.slot.isConnected) endDrag(drag, false); // a press whose tile was replaced
  syncHint();
}

/** Re-reads the relative times of the visible tiles. */
export function refreshAsOf(root: ParentNode = document): void {
  for (const el of root.querySelectorAll<HTMLElement>('.asof[data-asof]')) text(el, relTime(el.dataset.asof ?? ''));
}
