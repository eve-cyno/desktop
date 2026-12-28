// The character overview: the user's characters in groups, as rows (default) or cards, with where each is, what it
// flies, its wallet and the skill in training. The module draws into a container it owns (`root`) and knows nothing of the main window: the
// main page mounts it in `.main`, the overview's own window mounts it in its page. Everything the page shows is the host's: the strings come
// from `characters.view` (display formats are made in the main process) and every name goes in as text. The states: loading (first ESI answers
// pending), ESI paused (values and their age stay), "Not shared" (the scopes do not cover a field), no characters, and the vault panel when the
// keychain is locked or the character list is unreadable. A row opens the hover card; a chip's focus scrolls to the row. A character
// moves within its group by its grip, with the pointer or the keyboard (desktop-host-characters-reorder.html); the host keeps the order.
import { reauthCharacter } from './reauthhook.js';
import { call, on } from './bridge.js';
import { $, text, tpl } from './dom.js';
import { applyPortrait, press, setInitials, setLabel } from './common.js';
import { attachCard, cardOpener, characterCard, closeCard, focusQuietly, holdCard, openCard, reanchor } from './hovercard.js';
import { vaultPanel } from './panel.js';
import { relTime } from './time.js';
import { relay } from './inplace.js';
import { dropIndex, dropIndexList, moveBy, moveTo } from './reorder.gen.js';
import type { CharacterRow, CharactersView, GroupRow } from '../shared/hostui';

/** What the overview's buttons do. A missing action hides its button: `home` (back to Home), `add` (the add-characters wizard), `popout` (the own window). */
export type OverviewActions = {
  /** True when the window is narrow: five columns, the short "Re-auth" button (the main window below its narrow breakpoint, the own window always). */
  compact: () => boolean;
  home?(): void;
  add?(): void;
  popout?(): void;
  /** "Open in Settings" in a row's card (main window only; the own window has no Settings): Settings > Characters. */
  settings?(): void;
};

export type Overview = { destroy(): void; ready: Promise<void>; relayout(): void };

const COLS_WIDE = '38px 150px 210px 90px 90px 1fr 120px 100px'; // C:11
const COLS_NARROW = '34px 150px 190px 90px 1fr';              // C:32
const COLS_NARROW_RA = `${COLS_NARROW} 96px`;                  // C:33: a button column
const SKEL_WIDTHS = [120, 56, 64, 190, 70];                    // C:13: location, ship, wallet, skill, queue
const CARD_DX = 560;                                           // the row's hover card sits clear of the name column (C:15)
const AGE_TICK_MS = 60_000;
const SLOP = 4;                                                // px of movement before a press on a grip becomes a drag (as a Home tile)
const KEY_CLICK_MS = 400;                                      // a click this soon after a grip's key press is that key's own
const MAX_WAITING = 16;                                        // Alt + arrow steps held back while a reorder is in flight
const EDGE = 40, STEP = 10;                                    // the autoscroll zone and speed while dragging (px per frame)

const fire = (p: Promise<unknown>): void => { p.catch(() => {}); };
/** The first element of a template (a wrapper `div` or a bare icon). */
const el1 = (id: string): HTMLElement => tpl(id).firstElementChild as HTMLElement;

/**
 * A stable key for the element that has the keyboard, so a repaint can give it back: the nearest row, card or group header by its data hook, plus
 * the child-index path below it (a button in a row), or the path from the container for the header's own controls.
 */
function focusKey(root: HTMLElement, el: Element): string | null {
  if (!root.contains(el)) return null;
  const base = el.closest<HTMLElement>('[data-id], [data-group]');
  const top = base && root.contains(base) ? base : root;
  const path: number[] = [];
  for (let n: Element | null = el; n && n !== top; n = n.parentElement) path.unshift([...(n.parentElement?.children ?? [])].indexOf(n));
  const hook = top === root ? 'root' : top.dataset.id !== undefined ? `id:${top.dataset.id}` : `g:${top.dataset.group}`;
  return `${hook}|${path.join('.')}`;
}

function byFocusKey(root: HTMLElement, key: string): HTMLElement | null {
  const [hook, path] = key.split('|');
  let n: Element | null = hook === 'root' ? root : root.querySelector(hook.startsWith('id:') ? `[data-id="${hook.slice(3)}"]` : `[data-group="${hook.slice(2)}"]`);
  for (const i of path === '' ? [] : path.split('.').map(Number)) n = n?.children[i] ?? null;
  return n instanceof HTMLElement ? n : null;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const clock = (ms: number): string => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const isDead = (r: CharacterRow): boolean => r.needsReauth && r.missing.length === 0; // the sign-in is gone, not just a scope missing
const loading = (r: CharacterRow): boolean => r.presence.state === 'loading';
/** Nothing to show and the reads failed: the reason instead of skeletons. Online is not known, so the row is not dimmed as offline. */
const failed = (r: CharacterRow): boolean => r.presence.state === 'error';
const COULD_NOT = 'Could not read';
/** A cell of a failed row that has no value: a dash, never blank (the note above says why). */
const DASH = '\u2014';

/** The panel the vault state asks for, or null when the list is shown (an unreachable SSO keeps the list). */
function panelKind(v: CharactersView): 'locked' | 'corrupt' | 'probing' | null {
  if (v.vault.available || v.vault.reason === 'sso_unavailable') return null;
  return v.vault.reason === 'vault_corrupt' ? 'corrupt' : v.vault.reason === 'probing' ? 'probing' : 'locked';
}

/**
 * The part of a presence that changes the drawing. What only the clock moves ("3 h 12 min online", "last seen 2 d ago", the time left on a skill, the
 * queue text) keeps its words but not its numbers, and the meter is a whole percent drawn in the cards view only: the minute tick redraws those.
 * Without this the page redrew on nearly every presence result and closed the hover card each time.
 */
function presenceSig(p: CharacterRow['presence'], age: boolean, cards: boolean): unknown {
  const rel = (s: string | null): string | null => (s === null ? null : s.replace(/\d+/g, '#'));
  return {
    ...p, asOf: age ? p.asOf : null, onlineFor: rel(p.onlineFor), lastSeen: rel(p.lastSeen),
    location: p.location === null ? null : p.location.replace(/(, )?[Ll]ast seen .* ago$/, ' ls'),
    queue: p.queue && { ...p.queue, text: rel(p.queue.text) },
    skill: p.skill && { name: p.skill.name, left: rel(p.skill.left), meter: cards ? Math.round(p.skill.meter * 100) : 0 },
  };
}

/**
 * What the drawing depends on. The re-authorisation queue counts, the bundle and the age of a value that is neither stale nor paused do not
 * show here, so a change in them leaves the page (and a hover card that is up) alone.
 */
function drawSig(v: CharactersView, narrow: boolean, focus: number | undefined): string {
  const showsAge = (r: CharacterRow): boolean => r.presence.state === 'paused' || r.presence.state === 'stale';
  return JSON.stringify([
    v.vault.available, v.vault.reason, v.mode, narrow, focus, v.groups.map(({ chipsCollapsed: _c, ...g }) => g),
    v.characters.map(r => [r.id, r.name, r.initials, r.needsReauth, r.missing, presenceSig(r.presence, showsAge(r), v.mode === 'cards')]),
  ]);
}

/**
 * The click that follows a drag's release reaches nothing (it would open the card of the row just dropped), as after a Home tile drag: on the
 * drag's own release the swallow ends one task later; after Esc or a blur it waits for the next release. A key press or a new press ends it.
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

type Rect = { left: number; top: number; width: number; height: number };
const rectOf = (el: HTMLElement): Rect => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; };

export function mountOverview(root: HTMLElement, acts: OverviewActions): Overview {
  let view: CharactersView | undefined;
  let focusId: number | undefined;        // the row shown as focused (`.orow.on`)
  let pending: number | undefined;        // a focus the host asked for that is not drawn yet (its group was collapsed)
  let expanding = new Set<string>();      // groups asked to expand for a pending focus
  let sig = '';
  let body: HTMLElement | undefined;
  let emptyEl: HTMLElement | undefined; // the drawn empty state, kept across redraws
  let scrollTop = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ageTimer: ReturnType<typeof setInterval> | undefined;
  let gone = false;
  /** A group and its members as drawn, in order. */
  type Place = { gid: string; ids: number[] };
  /** A character the keyboard lifted (Space or Enter on its grip): `ids` is the group's order as moved so far, `was` the order before the lift. */
  type Lift = Place & { id: number; was: number[]; grip: HTMLElement; item: HTMLElement };
  /** A press on a grip; a drag once the pointer moved SLOP px (`active`). `slot` is the row or card left in place, `lifted` its copy under the pointer. */
  type Drag = Place & {
    id: number; pointerId: number; slot: HTMLElement; cards: boolean; sx: number; sy: number; x: number; y: number; dx: number; dy: number; active: boolean;
    lifted?: HTMLElement; hint?: HTMLElement; target?: { index: number; mark: number; right: boolean }; raf?: number; off: () => void;
  };
  let live: HTMLElement | undefined;      // the live line (role status) at the foot: one element for the page's life, a redraw keeps it in place
  let lift: Lift | undefined;
  let drag: Drag | undefined;
  let lastKey = -Infinity;                // when the grip last handled a key (its own click follows within a task and must not act twice)
  let inflight = 0;                       // reorders sent to the host and not answered yet
  const waiting: { id: number; step: -1 | 1 }[] = []; // Alt + arrow steps that came while one was in flight (a held key repeats): applied one by one as the host answers

  // ---- small builders ------------------------------------------------------------------------------------------------------

  const reauthBtn = (row: CharacterRow, short: boolean): HTMLElement => {
    const b = el1('ov-reauth');
    setLabel(b, short ? 'Re-auth' : 'Re-authorise');
    b.setAttribute('aria-label', `Re-authorise ${row.name}`);
    press(b, () => { closeCard(); reauthCharacter(row.id); });
    b.addEventListener('click', e => e.stopPropagation()); // the row behind it takes no click
    return b;
  };

  /** The reorder grip, on every row and card of a group with two or more characters: a press drags it, Space or Enter lifts it. */
  const gripEl = (row: CharacterRow): HTMLElement => {
    const g = el1('ov-grip');
    g.tabIndex = 0;
    g.setAttribute('role', 'button');
    g.setAttribute('aria-label', `Reorder ${row.name}`);
    g.setAttribute('aria-pressed', 'false');
    g.setAttribute('aria-description', 'Press Space or Enter to lift, the arrow keys move it, Space or Enter drops it. Alt and an arrow key moves it one place.');
    g.addEventListener('click', e => {
      e.stopPropagation(); // the row behind it opens no card
      // A screen reader in browse mode sends a click for Enter or Space (detail 0, no key event): it lifts and drops like the key. A real key press was handled on keydown.
      if (e.detail !== 0 || performance.now() - lastKey < KEY_CLICK_MS) return;
      const item = g.parentElement;
      if (!item || drag) return;
      if (lift && lift.grip === g) endLift(true); else if (!lift) startLift(g, item);
    });
    return g;
  };

  const select = (row: CharacterRow, el: HTMLElement): void => {
    focusId = row.id;
    for (const o of root.querySelectorAll('.orow.on')) o.classList.remove('on');
    if (el.classList.contains('orow')) el.classList.add('on');
    if (timer === undefined && view) sig = drawSig(view, acts.compact(), focusId); // drawn in place already: the next unrelated event is a no-op (a pending repaint keeps its older signature)
    void openCard(el, () => cardFor(row.id), CARD_DX);
  };

  const cardFor = (id: number): HTMLElement | null => {
    const r = view?.characters.find(c => c.id === id);
    if (!r) return null;
    const g = view?.groups.find(x => x.characterIds.includes(id));
    return characterCard(r, g?.name ?? null, closeCard, true, acts.settings);
  };

  /** A row: a click or Enter selects it and opens its card (C:15). A card of the cards view shows everything already: it only carries the hooks. */
  const hook = (el: HTMLElement, row: CharacterRow, isRow: boolean): void => {
    el.dataset.id = String(row.id); // a hook for the page script (no styling)
    el.setAttribute('aria-label', row.name);
    if (!isRow) return;
    el.tabIndex = 0;
    el.addEventListener('click', () => select(row, el));
    el.addEventListener('keydown', e => { if (e.target === el && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); select(row, el); } });
    attachCard(el, () => cardFor(row.id), CARD_DX, false); // no hover card: the pointer crosses the whole list
  };

  const notShared = (cell: HTMLElement): void => { cell.textContent = 'Not shared'; cell.classList.add('w'); };
  const skel = (cell: HTMLElement, w: number): void => { cell.replaceChildren(); cell.className = 'skel'; cell.style.width = `${w}px`; };

  // ---- rows ----------------------------------------------------------------------------------------------------------------

  const rowEl = (row: CharacterRow, narrow: boolean, withBtn: boolean, movable: boolean): HTMLElement => {
    const el = $(tpl(narrow ? 'ov-row-n' : 'ov-row'), '.orow');
    const p = row.presence;
    const cells = [...el.children] as HTMLElement[];
    el.style.setProperty('--cols', narrow ? (withBtn ? COLS_NARROW_RA : COLS_NARROW) : COLS_WIDE);
    const online = p.online === true;
    el.classList.toggle('off', !online && !loading(row) && !failed(row));
    const av = $(el, '.av');
    av.classList.toggle('on', online);
    setInitials(av, row.initials);
    const name = $(el, 'b');
    name.textContent = row.name;
    name.title = row.name; // a long name ellipsizes
    const [loc, ship] = [cells[2], cells[3]];
    const wallet = narrow ? undefined : cells[4];
    const skill = narrow ? cells[4] : cells[5];
    const queue = narrow ? undefined : cells[6];
    const age = narrow ? undefined : cells[7];
    if (loading(row)) {
      const slots = narrow ? [loc, ship, skill] : [loc, ship, wallet!, skill, queue!];
      const widths = narrow ? [SKEL_WIDTHS[0], SKEL_WIDTHS[1], SKEL_WIDTHS[3]] : SKEL_WIDTHS;
      slots.forEach((c, i) => skel(c, widths[i]));
    } else {
      const ns = (k: 'location' | 'ship' | 'wallet' | 'queue'): boolean => p.notShared.includes(k);
      if (ns('location')) notShared(loc);
      else if (failed(row)) { loc.textContent = COULD_NOT; loc.classList.add('w'); } // the note above says why
      else loc.textContent = p.location ?? '';
      const none = failed(row) ? DASH : ''; // a failed read: a dash where a value would be
      if (ns('ship')) notShared(ship); else ship.textContent = p.ship ?? none;
      if (wallet) { if (ns('wallet')) notShared(wallet); else wallet.textContent = p.wallet ?? none; }
      if (ns('queue')) notShared(skill);
      else if (p.skill) { const lbl = $(skill, '.lbl'); skill.replaceChildren(document.createTextNode(`${p.skill.name} `), lbl); lbl.textContent = p.skill.left; }
      else if (none) skill.replaceChildren(document.createTextNode(none));
      else skill.replaceChildren();
      if (queue && !row.needsReauth) {
        if (ns('queue')) notShared(queue); else { queue.textContent = p.queue?.text ?? none; queue.classList.toggle('w', p.queue?.warn === true); }
      }
      if (age && (p.state === 'paused' || p.state === 'stale') && online && p.asOf !== null) {
        age.className = 'lbl';
        age.textContent = relTime(new Date(p.asOf).toISOString());
      }
    }
    if (row.needsReauth) {
      if (narrow) { if (withBtn) el.append(reauthBtn(row, true)); }
      else { // "Re-authorise" is wider than the 120 px Queue column (the board clips it): the button takes the empty age column as well
        const btn = reauthBtn(row, false);
        btn.style.cssText = 'grid-column:span 2;justify-self:start';
        queue!.replaceWith(btn);
        age!.remove();
      }
    }
    if (movable) el.prepend(gripEl(row)); // first, as on a Home tile: Tab order follows what is drawn (the grip sits in the gutter left of the row; the cells were taken above)
    hook(el, row, true);
    el.classList.toggle('on', focusId === row.id);
    return el;
  };

  // ---- cards ---------------------------------------------------------------------------------------------------------------

  const cardEl = (row: CharacterRow, movable: boolean): HTMLElement => {
    const el = $(tpl('ov-card'), '.card');
    const p = row.presence;
    const online = p.online === true;
    el.classList.toggle('off', !online && !loading(row) && !failed(row));
    const av = $(el, '.av');
    av.classList.toggle('on', online);
    setInitials(av, row.initials);
    applyPortrait(av, row.portrait, online && !row.needsReauth);
    const nm = $(el, '.nm');
    nm.textContent = row.name;
    nm.title = row.name;
    const tag = $(el, '.hd .tag');
    if (p.online === true) { tag.textContent = 'Online'; } else if (p.online === false) { tag.classList.remove('ok'); tag.textContent = 'Offline'; } else tag.remove();
    if (row.needsReauth) $(el, '.hd').append(reauthBtn(row, false));
    const [loc, ship, wallet] = [...el.querySelectorAll<HTMLElement>('.kv b')];
    const sq = $(el, '.sq');
    const set = (b: HTMLElement, text: string | null, shared: boolean): void => {
      if (loading(row)) { const s = document.createElement('span'); s.className = 'skel'; s.style.cssText = 'display:inline-block;width:90px'; b.replaceChildren(s); return; }
      if (!shared) { b.textContent = 'Not shared'; b.style.color = 'var(--c-warn-text)'; return; }
      b.textContent = text ?? (failed(row) ? DASH : '');
    };
    set(loc, p.location, !p.notShared.includes('location'));
    if (failed(row) && !p.notShared.includes('location')) { loc.textContent = COULD_NOT; loc.style.color = 'var(--c-warn-text)'; }
    set(ship, p.ship, !p.notShared.includes('ship'));
    set(wallet, p.wallet, !p.notShared.includes('wallet'));
    const [rowSq, meter, lbl] = [$(sq, '.row'), $(sq, '.meter i'), $(sq, '.lbl')];
    if (loading(row)) sq.remove();
    else if (p.notShared.includes('queue')) { rowSq.remove(); $(sq, '.meter').remove(); lbl.textContent = 'Not shared'; lbl.style.color = 'var(--c-warn-text)'; }
    else {
      if (p.skill) {
        const [n, left] = [...rowSq.querySelectorAll('span')];
        n.textContent = p.skill.name;
        left.textContent = p.skill.left;
        meter.style.width = `${Math.round(Math.max(0, Math.min(1, p.skill.meter)) * 100)}%`;
      } else { rowSq.remove(); $(sq, '.meter').remove(); }
      lbl.textContent = p.queue?.text ?? (failed(row) && !p.skill ? DASH : '');
      if (p.queue?.warn) lbl.style.color = 'var(--c-warn-text)'; else lbl.style.removeProperty('color');
      if (!p.skill && !p.queue && !failed(row)) sq.remove();
    }
    if (movable) el.prepend(gripEl(row)); // on the card's top edge, and first in Tab order
    hook(el, row, false);
    return el;
  };

  const addCard = (): HTMLElement => {
    const el = $(tpl('ov-card-add'), '.card');
    if (acts.add) { const add = acts.add; press(el, () => add()); } else el.hidden = true; 
    return el;
  };

  // ---- groups --------------------------------------------------------------------------------------------------------------

  const ghEl = (g: GroupRow, members: CharacterRow[]): HTMLElement => {
    const gh = $(tpl('ov-gh'), '.gh');
    $(gh, '.gt').textContent = `${g.name} · ${members.length}`;
    const tag = $(gh, '.tag');
    const online = members.filter(m => m.presence.online === true).length;
    const offline = members.filter(m => m.presence.online === false || (m.presence.online === null && !loading(m) && !failed(m))).length; // known offline, or settled without a read (a dead sign-in); a member still loading or whose read failed is not known offline
    if (members.length === 0) { tag.classList.remove('ok'); tag.textContent = 'Empty'; }
    else if (members.every(loading)) { tag.classList.remove('ok'); tag.prepend(el1('ov-load-icon')); setLabel(tag, 'Loading'); }
    else if (online > 0) tag.textContent = `${online} online`;
    else if (offline > 0) { tag.classList.remove('ok'); tag.textContent = `${offline} offline`; }
    else { tag.classList.remove('ok'); tag.textContent = 'ESI error'; } // nobody is known online or offline and not all load: a member settled with a failed read
    $(gh, ':scope > svg use').setAttribute('href', g.overviewCollapsed ? '#i-chr' : '#i-chd');
    gh.dataset.group = g.id;
    gh.setAttribute('aria-expanded', String(!g.overviewCollapsed));
    gh.setAttribute('aria-label', g.name);
    press(gh, () => fire(call('characters.collapse', { groupId: g.id, where: 'overview', collapsed: !g.overviewCollapsed })));
    return gh;
  };

  // ---- the page ------------------------------------------------------------------------------------------------------------

  const headEl = (v: CharactersView, unavailable: boolean): HTMLElement => {
    const head = $(tpl('ov-head'), '.fh');
    const [home, add] = [$(head, '.btn:not(.g)'), $(head, '.btn.g')];
    if (acts.home) { const h = acts.home; press(home, () => h()); } else { home.remove(); $(head, '.vr').remove(); }
    const n = v.characters.length;
    const psub = $(head, '.psub');
    if (unavailable) { psub.remove(); $(head, '.seg2').remove(); $(head, '.ib').remove(); add.classList.add('dis'); add.setAttribute('aria-disabled', 'true'); }
    else {
      psub.textContent = n === 0 ? '0 characters' : `${plural(n, 'character', 'characters')}${v.groups.some(g => !g.virtual) ? ` · ${plural(v.groups.filter(g => !g.virtual).length, 'group', 'groups')}` : ''}`;
      const seg = $(head, '.seg2');
      if (n === 0) seg.remove();
      else {
        const [rows, cards] = [...seg.querySelectorAll<HTMLElement>('span[title]')];
        const choose = (mode: 'rows' | 'cards'): void => {
          if (!view || view.mode === mode) return;
          view = { ...view, mode };
          paint();
          fire(call('characters.setMode', { mode }).catch(() => call('characters.view', {}).then(x => { view = x; paint(); })));
        };
        const asRows = v.mode === 'rows';
        rows.classList.toggle('on', asRows);
        cards.classList.toggle('on', !asRows);
        press(rows, () => choose('rows'));
        press(cards, () => choose('cards'));
      }
      const pop = head.querySelector<HTMLElement>('.ib[title="Open in its own window"]');
      if (pop) { if (acts.popout) { const po = acts.popout; press(pop, () => po()); } else pop.remove(); }
      if (acts.add) { const a = acts.add; press(add, () => a()); } else add.hidden = true;
    }
    if (unavailable && !acts.add) add.hidden = true;
    return head;
  };

  const panelEl = vaultPanel;

  /** The ESI note with the warning icon and the host's words (an unreachable ESI, a failing read). */
  const warnNote = (words: string): HTMLElement => {
    const n = $(tpl('ov-note-paused'), '.note');
    n.querySelector('use')?.setAttribute('href', '#i-warn');
    $(n, 'span').textContent = words;
    return n;
  };

  /** One note under the header: the first start, an ESI pause, or why the reads fail ( no value, or values gone stale). */
  const noteEl = (rows: CharacterRow[]): HTMLElement | null => {
    if (rows.length > 0 && rows.every(loading)) return $(tpl('ov-note-load'), '.note');
    if (rows.some(r => r.presence.state === 'unavailable')) return warnNote('ESI cannot be reached right now. The values are the last ones EVE-Cyno has.');
    const paused = rows.filter(r => r.presence.state === 'paused');
    if (paused.length === 0) {
      const why = rows.find(r => r.presence.error && (failed(r) || r.presence.state === 'stale'))?.presence.error;
      return why ? warnNote(why) : null;
    }
    const at = Math.max(0, ...paused.map(r => r.presence.asOf ?? 0));
    const until = Math.max(0, ...paused.map(r => r.presence.pausedUntil ?? 0));
    const n = $(tpl('ov-note-paused'), '.note');
    const from = at > 0 ? `, values are from ${clock(at)}` : '';
    $(n, 'span').textContent = `ESI is paused${from}. Updates resume ${until > 0 ? `at ${clock(until)}` : 'on their own'}; nothing to do.`;
    return n;
  };

  const bodyEl = (v: CharactersView, narrow: boolean): HTMLElement => {
    const cards = v.mode === 'cards';
    const b = el1(cards ? 'ov-body-cards' : 'ov-body');
    b.style.cssText += ';flex:1;min-height:0;padding-bottom:18px';
    b.style.overflowY = ''; // the board's `overflow:hidden` clips; `.scroll` takes the vertical axis (host scrollbar), the horizontal one stays hidden (divergence.md)
    b.classList.add('scroll');
    const byId = new Map(v.characters.map(c => [c.id, c]));
    const shown = new Set(v.groups.filter(g => !g.overviewCollapsed).flatMap(g => g.characterIds));
    const withBtn = narrow && v.characters.some(r => r.needsReauth && shown.has(r.id));
    if (!cards) {
      const h = $(tpl(narrow ? 'ov-row-hn' : 'ov-row-h'), '.orow');
      h.style.setProperty('--cols', narrow ? (withBtn ? COLS_NARROW_RA : COLS_NARROW) : COLS_WIDE);
      if (withBtn) h.append(document.createElement('span'));
      b.append(h);
    }
    let firstGrid: HTMLElement | undefined;
    for (const g of v.groups) {
      const members = g.characterIds.flatMap(id => (byId.has(id) ? [byId.get(id)!] : []));
      b.append(ghEl(g, members));
      if (g.overviewCollapsed) continue;
      if (members.length === 0) { b.append(tpl('ov-empty-group')); continue; }
      const movable = members.length > 1; // a group of one has no grip
      if (cards) {
        const grid = $(tpl('ov-cards'), '.cards');
        for (const m of members) grid.append(cardEl(m, movable));
        firstGrid ??= grid;
        b.append(grid);
      } else for (const m of members) b.append(rowEl(m, narrow, withBtn, movable));
    }
    if (cards) {
      if (!firstGrid) { firstGrid = $(tpl('ov-cards'), '.cards'); b.append(firstGrid); }
      firstGrid.append(addCard());
    }
    return b;
  };

  /** Gives the drawn list the columns of `fresh`, the same list drawn for the other width; the rows, their grips and their buttons stay the same nodes. */
  function fitRows(live: HTMLElement, fresh: HTMLElement): void {
    const rows = [...fresh.querySelectorAll<HTMLElement>(':scope > .orow')];
    const key = (el: HTMLElement): string | undefined => ['ogrip', 'btn'].find(c => el.classList.contains(c));
    for (const [i, el] of [...live.querySelectorAll<HTMLElement>(':scope > .orow')].entries()) relay(el, rows[i], key);
  }

  function paint(): void {
    timer = undefined;
    if (gone || !view) return;
    if (lift || drag) return; // a lifted or pressed character holds the drawing; its end draws again
    const v = view;
    const narrow = acts.compact();
    const key = drawSig(v, narrow, focusId);
    if (key === sig) { reveal(); return; } // nothing to redraw, but a focus the host asked for is still due
    const refit = sig === drawSig(v, !narrow, focusId); // the same data in the other width: the rows on screen take its columns
    sig = key;
    if (refit) {
      if (body && v.mode !== 'cards') fitRows(body, bodyEl(v, narrow));
      reveal();
      return;
    }
    const up = cardOpener(); // a card that is up when the values move comes back over the new row
    const cardId = up && root.contains(up) && up.dataset.id !== undefined ? Number(up.dataset.id) : undefined;
    // A row's card stays over the rebuilt row (re-anchored below); a chip's card in the top bar is not touched either.
    const held = focusKey(root, document.activeElement ?? root); // the keyboard is given back to the same control after the redraw
    if (body) scrollTop = body.scrollTop;
    const kind = panelKind(v);
    const parts: Node[] = [headEl(v, kind !== null)];
    body = undefined;
    if (kind !== null) parts.push(panelEl(kind));
    else if (v.characters.length === 0) {
      // The empty state fades in once: a redraw of the same empty page keeps the node (it stays in the root; only the header is replaced).
      if (!emptyEl || emptyEl.parentNode !== root) {
        emptyEl = $(tpl('ov-empty'), '.empty');
        press($(emptyEl, '.btn'), () => acts.add?.());
      }
      $(emptyEl, '.btn').parentElement!.hidden = !acts.add;
      parts.push(emptyEl);
    } else {
      const note = noteEl(v.characters);
      if (note) parts.push(note);
      body = bodyEl(v, narrow);
      parts.push(body);
    }
    const line = liveEl();
    const kept = emptyEl && parts.includes(emptyEl) && emptyEl.parentNode === root ? emptyEl : undefined;
    holdCard(() => { // everything but the live line is replaced; the line stays last (the kept empty state stays where it is)
      for (const n of [...root.childNodes]) if (n !== line && n !== kept) n.remove();
      if (line.parentNode !== root) root.append(line);
      if (kept) kept.before(...parts.filter(n => n !== kept)); else line.before(...parts);
    });
    if (body) body.scrollTop = scrollTop;
    const back = held === null ? null : byFocusKey(root, held);
    if (back && back !== root) focusQuietly(back);
    if (cardId !== undefined && up) reanchor(up, root.querySelector<HTMLElement>(`[data-id="${cardId}"]`), () => cardFor(cardId));
    reveal();
  }

  /** Scrolls to the focused row; a row inside a collapsed group opens the group first (once). */
  function reveal(): void {
    if (pending === undefined || !view) return;
    const id = pending;
    const g = view.groups.find(x => x.characterIds.includes(id));
    if (!view.characters.some(c => c.id === id) || !g) { pending = undefined; return; }
    if (g.overviewCollapsed) {
      if (!expanding.has(g.id)) { expanding.add(g.id); fire(call('characters.collapse', { groupId: g.id, where: 'overview', collapsed: false })); }
      return;
    }
    const el = root.querySelector<HTMLElement>(`[data-id="${id}"]`);
    if (!el) return;
    pending = undefined;
    expanding = new Set();
    if (focusId !== id) { focusId = id; paint(); } // the focus is part of the drawing
    root.querySelector<HTMLElement>(`[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  // ---- reordering -----------------------------------------------------------------------------------------------
  // A character moves within its own group (to another group: Settings, Characters). Its grip drags it after a SLOP px move (a dashed slot stays,
  // a copy follows the pointer, a line marks the gap, the header says where it lands; Esc or leaving the window puts it back) or lifts it with
  // Space or Enter (the arrow keys, Home and End move it, Space or Enter drops it, Esc or leaving the grip puts it back). Alt + an arrow key on a
  // focused row or grip moves it one place at once, as on a Home tile. A drop draws the order at once and sends the page's whole order
  // (characters.reorder); the live line says each keyboard step and every move.

  function liveEl(): HTMLElement {
    if (!live) { live = $(tpl('ov-live'), '.stl'); live.setAttribute('role', 'status'); }
    return live;
  }
  /** Sets the live line (a screen reader reads it out); '' empties it. */
  const say = (msg: string): void => { liveEl().replaceChildren(...(msg === '' ? [] : [el1('ov-live-icon'), document.createTextNode(msg)])); };
  const nameOf = (id: number): string => view?.characters.find(c => c.id === id)?.name ?? '';
  /** " in Main": the group is named when the page has more than one. */
  const inGroup = (gid: string): string => (view && view.groups.length > 1 ? ` in ${view.groups.find(g => g.id === gid)?.name ?? ''}` : '');
  const at = (p: Place, id: number, ids: number[] = p.ids): string => `position ${ids.indexOf(id) + 1} of ${ids.length}${inGroup(p.gid)}`;
  const itemIn = (scope: Element, id: number): HTMLElement | null => scope.querySelector<HTMLElement>(`:scope > [data-id="${id}"]`);

  /** The group of a row or card and its members as drawn: the rows under the group's header, or the cards of the group's grid. */
  const placeOf = (item: HTMLElement): Place | null => {
    let gh: Element | null;
    let els: HTMLElement[];
    if (item.classList.contains('card')) {
      gh = item.parentElement?.previousElementSibling ?? null;
      els = [...(item.parentElement?.querySelectorAll<HTMLElement>(':scope > .card[data-id]') ?? [])];
    } else {
      gh = item.previousElementSibling;
      while (gh && !gh.classList.contains('gh')) gh = gh.previousElementSibling;
      els = [];
      for (let n = gh?.nextElementSibling ?? null; n && !n.classList.contains('gh'); n = n.nextElementSibling) if (n instanceof HTMLElement && n.matches('.orow[data-id]')) els.push(n);
    }
    const gid = gh instanceof HTMLElement && gh.classList.contains('gh') ? gh.dataset.group : undefined;
    return gid === undefined ? null : { gid, ids: els.map(el => Number(el.dataset.id)) };
  };

  /** Draws the group in `ids` order and sends the page's whole order; the line names the move once the host took it, else the page returns to the host's order. */
  const commit = (p: Place, id: number, ids: number[]): void => {
    if (!view) return;
    const name = nameOf(id);
    const where = at(p, id, ids);
    view = { ...view, groups: view.groups.map(g => (g.id === p.gid ? { ...g, characterIds: [...ids, ...g.characterIds.filter(x => !ids.includes(x))] } : g)) };
    const known = new Set(view.characters.map(c => c.id));
    const all = [...new Set(view.groups.flatMap(g => g.characterIds))].filter(x => known.has(x));
    clearTimeout(timer);
    paint();
    inflight++;
    fire(call('characters.reorder', { ids: all }).then(
      () => { inflight--; say(`Moved ${name} to ${where}.`); drain(); },
      () => { inflight--; waiting.length = 0; held = undefined; say(`${name} could not be moved.`); fire(call('characters.view', {}).then(v => { view = v; schedule(); })); },
    ));
  };

  /** Puts the drawn members in `ids` order around `item`, which stays put: it holds the keyboard, and a moved node would lose it. */
  const arrange = (item: HTMLElement, ids: number[], id: number): void => {
    const scope = item.parentElement;
    if (!scope) return;
    const k = ids.indexOf(id);
    const els = (xs: number[]): HTMLElement[] => xs.map(x => itemIn(scope, x)).filter((e): e is HTMLElement => e !== null);
    item.before(...els(ids.slice(0, k)));
    item.after(...els(ids.slice(k + 1)));
  };

  const startLift = (grip: HTMLElement, item: HTMLElement): void => {
    const p = placeOf(item);
    const id = Number(item.dataset.id);
    if (!p || p.ids.length < 2) return;
    closeCard(root);
    lift = { ...p, id, was: p.ids.slice(), grip, item };
    item.classList.add('lift');
    grip.setAttribute('aria-pressed', 'true');
    const keys = item.classList.contains('card') ? 'The arrow keys move it' : 'Up and Down move it';
    say(`Lifted ${nameOf(id)}, ${at(p, id)}. ${keys}, Space or Enter drops it, Esc puts it back.`);
  };

  const moveLift = (l: Lift, next: number[] | null, end: 'first' | 'last'): void => {
    if (!next) { say(`${nameOf(l.id)} is already ${end}.`); return; }
    l.ids = next;
    arrange(l.item, next, l.id);
    l.item.scrollIntoView({ block: 'nearest' });
    say(`${nameOf(l.id)}, ${at(l, l.id)}. Space or Enter drops it, Esc puts it back.`);
  };

  /** Ends the lift: `drop` keeps the new place (and sends it), else the character goes back to where it was. */
  const endLift = (drop: boolean): void => {
    const l = lift;
    if (!l) return;
    lift = undefined;
    l.item.classList.remove('lift');
    l.grip.setAttribute('aria-pressed', 'false');
    const moved = l.ids.some((x, i) => x !== l.was[i]);
    if (drop && moved) { commit(l, l.id, l.ids); return; }
    if (moved) arrange(l.item, l.was, l.id);
    say(`${nameOf(l.id)} ${drop ? 'stays' : 'put back'} at ${at(l, l.id, l.was)}.`);
    schedule();
  };

  /** Alt + an arrow key: one place at once. One reorder is in flight at a time: a step that comes meanwhile (a held key repeats) waits for the host's answer. */
  const altMove = (item: HTMLElement, step: -1 | 1): void => {
    const id = Number(item.dataset.id);
    if (inflight > 0) { if (waiting.length < MAX_WAITING) waiting.push({ id, step }); return; }
    const p = placeOf(item);
    if (!p || p.ids.length < 2) return; // a group of one has nothing to move
    const next = moveBy(p.ids, id, step);
    if (next) commit(p, id, next); else say(`${nameOf(id)} is already ${step < 0 ? 'first' : 'last'}.`);
  };

  /**
   * Applies waiting steps once nothing is in flight, until one is sent; the row is found again (the redraw replaced it). A step that sends nothing (the
   * row is already first or last, its group has one member, the row is gone) takes the next one: else the rest would wait with nothing in flight, and
   * every host push after it would be held and never drawn. Once no step waits, a held push is applied.
   */
  function drain(): void {
    while (inflight === 0 && !gone) {
      const w = waiting.shift();
      if (!w) break;
      const item = root.querySelector<HTMLElement>(`.orow[data-id="${w.id}"], .card[data-id="${w.id}"]`);
      if (item) altMove(item, w.step);
    }
    flushHeld();
  }

  const membersOf = (dr: Drag): HTMLElement[] => {
    const scope = dr.slot.parentElement;
    return scope ? dr.ids.map(x => itemIn(scope, x)).filter((e): e is HTMLElement => e !== null) : [];
  };

  function paintDrag(dr: Drag): void {
    const lifted = dr.lifted;
    if (!lifted) return;
    lifted.style.left = `${dr.x - dr.dx}px`;
    lifted.style.top = `${dr.y - dr.dy}px`;
    const els = membersOf(dr);
    const from = els.indexOf(dr.slot);
    const t = dr.cards ? dropIndex(els.map(rectOf), dr.x, dr.y, from) : dropIndexList(els.map(rectOf), dr.y, from);
    dr.target = t;
    for (const old of root.querySelectorAll('.rmark, .dmark')) old.remove();
    const on = els[t.mark];
    if (on) { // the line: above a row (below the group's last), or left of a card (right of a row's last), as the board draws it
      const m = document.createElement(dr.cards ? 'span' : 'i');
      m.className = dr.cards ? (t.right ? 'dmark r' : 'dmark') : (t.right ? 'rmark b' : 'rmark');
      on.insertBefore(m, on.querySelector(':scope > .ogrip'));
    }
    const ids = moveTo(dr.ids, dr.id, t.index) ?? dr.ids;
    if (dr.hint) text(dr.hint, `Drop to place ${nameOf(dr.id)} at position ${ids.indexOf(dr.id) + 1} of ${ids.length}${inGroup(dr.gid)}. Esc puts it back.`);
  }

  function beginDrag(dr: Drag): void {
    dr.active = true;
    closeCard(root);
    const r = dr.slot.getBoundingClientRect();
    dr.dx = dr.sx - r.left;
    dr.dy = dr.sy - r.top;
    const lifted = dr.slot.cloneNode(true) as HTMLElement;
    lifted.classList.remove('on');
    lifted.classList.add('lifted');
    for (const a of ['data-id', 'tabindex', 'aria-label', 'aria-expanded']) lifted.removeAttribute(a);
    lifted.setAttribute('aria-hidden', 'true');
    lifted.inert = true;
    lifted.style.width = `${r.width}px`;
    dr.lifted = lifted;
    dr.slot.parentElement?.append(lifted);
    dr.slot.classList.add('slot');
    document.documentElement.setAttribute('data-tile-drag', ''); // the grabbing cursor everywhere, as the Home tile drag's
    const after = root.querySelector('.fh .psub') ?? root.querySelector('.fh .pname');
    if (after) { dr.hint = $(tpl('ov-hint'), '.hint'); after.after(dr.hint); }
    say('');
    paintDrag(dr);
    const sc = body;
    if (!sc) return;
    const loop = (): void => {
      if (drag !== dr || !dr.active) return;
      const sr = sc.getBoundingClientRect();
      const before = sc.scrollTop;
      if (dr.y < sr.top + EDGE) sc.scrollTop = before - STEP;
      else if (dr.y > sr.bottom - EDGE) sc.scrollTop = before + STEP;
      if (sc.scrollTop !== before) paintDrag(dr);
      dr.raf = requestAnimationFrame(loop);
    };
    dr.raf = requestAnimationFrame(loop);
    const repaint = (): void => { if (drag === dr && dr.active) paintDrag(dr); }; // a wheel scroll moves the rows under the pointer
    sc.addEventListener('scroll', repaint, { passive: true });
    const off = dr.off;
    dr.off = () => { off(); sc.removeEventListener('scroll', repaint); };
  }

  /** Ends a press or a drag: `place` drops the character where the line is, else it stays where it was. */
  function endDrag(dr: Drag, place: boolean): void {
    if (drag !== dr) return;
    drag = undefined;
    dr.off();
    if (dr.raf !== undefined) cancelAnimationFrame(dr.raf);
    const was = dr.active;
    dr.active = false;
    dr.lifted?.remove();
    dr.hint?.remove();
    dr.slot.classList.remove('slot');
    for (const old of root.querySelectorAll('.rmark, .dmark')) old.remove();
    document.documentElement.removeAttribute('data-tile-drag');
    const next = was && place && dr.target ? moveTo(dr.ids, dr.id, dr.target.index) : null;
    if (was) swallowClick(place);
    if (next) commit(dr, dr.id, next); else schedule();
  }

  root.addEventListener('pointerdown', e => {
    const grip = (e.target as Element | null)?.closest<HTMLElement>('.ogrip');
    const slot = grip?.parentElement;
    if (!grip || !slot || !slot.matches('.orow[data-id], .card[data-id]') || e.button !== 0 || drag) return;
    if (lift) endLift(false);
    const p = placeOf(slot);
    if (!p || p.ids.length < 2) return;
    e.preventDefault(); // no text selection, no native drag
    grip.setPointerCapture(e.pointerId);
    const dr: Drag = { ...p, id: Number(slot.dataset.id), pointerId: e.pointerId, slot, cards: slot.classList.contains('card'), sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, dx: 0, dy: 0, active: false, off: () => {} };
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

  root.addEventListener('keydown', e => {
    const t = e.target instanceof HTMLElement ? e.target : null;
    const item = t?.closest<HTMLElement>('.orow[data-id], .card[data-id]');
    if (!t || !item || drag) return;
    const cards = item.classList.contains('card');
    const step = e.key === 'ArrowUp' || (cards && e.key === 'ArrowLeft') ? -1 : e.key === 'ArrowDown' || (cards && e.key === 'ArrowRight') ? 1 : 0;
    const plain = !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
    const own = (): void => { e.preventDefault(); e.stopPropagation(); };
    if (t.classList.contains('ogrip')) lastKey = performance.now();
    if (lift) {
      if (t !== lift.grip) return;
      const l = lift;
      if ((e.key === ' ' || e.key === 'Enter') && plain) { own(); if (!e.repeat) endLift(true); }
      else if (e.key === 'Escape') { own(); endLift(false); }
      else if (step !== 0 && plain) { own(); moveLift(l, moveBy(l.ids, l.id, step), step < 0 ? 'first' : 'last'); }
      else if ((e.key === 'Home' || e.key === 'End') && plain) { own(); const first = e.key === 'Home'; moveLift(l, moveTo(l.ids, l.id, first ? 0 : l.ids.length - 1), first ? 'first' : 'last'); }
      if (e.key === 'Tab') endLift(false); // the character goes back before the browser moves the focus: the next stop is the one after the grip in the original order
      return;
    }
    const isGrip = t.classList.contains('ogrip');
    if (step !== 0 && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (t === item || isGrip)) { own(); altMove(item, step); return; }
    if (isGrip && (e.key === ' ' || e.key === 'Enter') && plain) { own(); if (!e.repeat) startLift(t, item); }
  });
  root.addEventListener('focusout', e => { if (lift && e.target === lift.grip) endLift(false); });

  const schedule = (): void => { if (timer === undefined && !gone) timer = setTimeout(paint, 0); };
  const offs: (() => void)[] = [];
  // the safety nets of a drag: the window lost the focus, the grip got no release (another pointer's release does not count), the pointer was cancelled
  const onBlur = (): void => { if (drag) endDrag(drag, false); };
  const onCancel = (e: PointerEvent): void => { if (drag && e.pointerId === drag.pointerId) endDrag(drag, false); }; // another finger's cancel does not end this drag
  const onUp = (e: PointerEvent): void => { if (drag && e.pointerId === drag.pointerId) endDrag(drag, drag.active); };
  window.addEventListener('blur', onBlur);
  document.addEventListener('pointerup', onUp);
  document.addEventListener('pointercancel', onCancel);
  offs.push(() => { window.removeEventListener('blur', onBlur); document.removeEventListener('pointerup', onUp); document.removeEventListener('pointercancel', onCancel); });
  let seen = false;
  // A host push that comes while a reorder is in flight (or steps wait) may carry the order from before it: it is held, so the next step starts from the
  // page's own order. Once the last answer is in, the held push is not drawn: the host sent it before that reorder landed, so its order is older than the
  // page's (drawn, it stayed until the host's next push up to COALESCE_MS later, and an Alt step taken meanwhile sent the older order back). The page asks
  // for the host's view instead; a focus the held push carried is kept (the host delivers a focus once).
  let held: CharactersView | undefined;
  const flushHeld = (): void => {
    if (!held || inflight > 0 || waiting.length > 0) return;
    const was = held;
    held = undefined;
    fire(call('characters.view', {}).then(v => take(was.focus !== undefined && v.focus === undefined ? { ...v, focus: was.focus } : v), () => take(was)));
  };
  const take = (v: CharactersView): void => {
    // a newer held push replaces the older one, but a focus only the older one carried is kept (the host delivers a focus once)
    if (inflight > 0 || waiting.length > 0) { held = v.focus === undefined && held?.focus !== undefined ? { ...v, focus: held.focus } : v; return; }
    view = v;
    if (v.focus !== undefined) pending = v.focus;
    schedule();
  };
  offs.push(on('characters.changed', v => { seen = true; take(v); }));
  offs.push(on('window.state', () => schedule()));
  // relative times ("12 min ago") move once a minute, but only a paused or stale value shows one
  ageTimer = setInterval(() => { if (view?.characters.length) { sig = ''; schedule(); } }, AGE_TICK_MS); // the signature leaves the clock-relative strings out: this tick redraws them
  root.replaceChildren();

  const ready = (async () => {
    // The page asks the host for fresh wallet and skill queue once per opening; the first answers fill the loading cells.
    fire(call('characters.refresh', {}));
    try { const v = await call('characters.view', {}); if (!seen) take(v); } catch { /* the host is not serving characters: nothing to draw */ }
  })();

  return {
    ready,
    relayout: schedule, // paints only when the drawn signature changed (compact or full)
    destroy(): void {
      gone = true;
      if (drag) endDrag(drag, false);
      endLift(false);
      clearTimeout(timer);
      clearInterval(ageTimer);
      for (const o of offs) o();
      closeCard(root);
    },
  };
}
