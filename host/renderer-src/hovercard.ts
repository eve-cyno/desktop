// The top bar's hover cards: a character's card (`hcard-char`) and a collapsed group's member list (`hcard-group`). A card opens after
// 400 ms of hover, or at once on keyboard focus; it leaves on pointer leave, on blur and on Escape. It sits over the plugin's slot, so it
// opens through the host layer (layer.ts) like the menus: the live view is hidden behind its snapshot while a card is up. Every string goes
// in as text. The card never holds anything the page cannot show: the strings are the host's.
import { reauthCharacter } from './reauthhook.js';
import { call } from './bridge.js';
import { $, tpl } from './dom.js';
import { applyPortrait, press, setInitials } from './common.js';
import { dropPopup, pushPopup, releaseLayer, withLayer } from './layer.js';
import type { Popup } from './layer.js';
import type { CharacterRow } from '../shared/hostui';

export const HOVER_MS = 400;
const LEAVE_MS = 150;

type Open = { opener: HTMLElement; card: HTMLElement; popup: Popup; done: boolean; dx: number };
let current: Open | undefined;
let holding = false;   // the owner of the opener redraws it: a blur from the element going away does not close the card
let restoring = false; // the card gives the keyboard back to its opener: that focus must not open the card again

const root = (): HTMLElement => $(document, '.win');

/** Moves the keyboard to `el` without opening its card (a redraw putting the focus back where it was). */
export function focusQuietly(el: HTMLElement): void { restoring = true; el.focus({ preventScroll: true }); restoring = false; }

/**
 * Closes the card that is up (or opening). `within`: only when the card hangs from an element inside it. There is one card per page, but the
 * top bar's chips and the overview's rows redraw on their own, and neither may close the other's card.
 */
export function closeCard(within?: Element): void {
  if (!current || (within && !within.contains(current.opener))) return;
  current.popup.close();
}

/** Runs a redraw that replaces the card's opener; the opener's blur (it goes away) does not close the card meanwhile. */
export function holdCard(fn: () => void): void { holding = true; try { fn(); } finally { holding = false; } }

/**
 * The card's opener was redrawn as `el` (a new element for the same thing): the card stays, hangs from `el` and shows what `make` builds now
 * (its content is replaced in place, unless the keyboard is inside it). Without a card for it, or when `make` has nothing, the card closes.
 */
export function reanchor(from: HTMLElement, el: HTMLElement | null, make: () => HTMLElement | null): boolean {
  const cur = current;
  if (!cur || cur.done || cur.opener !== from) return false;
  const fresh = el ? make() : null;
  if (!el || !fresh) { cur.popup.close(); return false; }
  from.setAttribute('aria-expanded', 'false');
  cur.opener = el;
  el.setAttribute('aria-expanded', 'true');
  if (!sameKids(fresh, cur.card) && !cur.card.contains(document.activeElement)) cur.card.replaceChildren(...fresh.childNodes);
  if (cur.card.isConnected) place(cur.card, el, cur.dx);
  return true;
}

/** True when both elements hold equal child nodes (no serialising of the data: portraits). */
const sameKids = (a: Element, b: Element): boolean => a.childNodes.length === b.childNodes.length && [...a.childNodes].every((n, i) => n.isEqualNode(b.childNodes[i]));

/** Which card is up: the element it hangs from (null: none). */
export const cardOpener = (): HTMLElement | null => current?.opener ?? null;

function place(card: HTMLElement, opener: HTMLElement, dx: number): void {
  const w = window.innerWidth, h = window.innerHeight, o = opener.getBoundingClientRect();
  const rw = card.offsetWidth, rh = card.offsetHeight; // the untransformed box: `mo-pop` scales the card in its first frame
  const left = Math.max(4, Math.min(o.left + dx, w - rw - 4));
  const top = Math.max(4, Math.min(o.bottom + 6, h - rh - 4));
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
  // The corner at the opener: below its bottom-left by default; a card pushed left or above it grows from the other side.
  card.style.setProperty('--mo-origin', `${left < o.left + dx ? '100%' : '0'} ${top < o.bottom + 6 ? '100%' : '0'}`);
}

/**
 * Opens the card `make` builds over `opener` (`dx`: how far right of the opener's left edge it sits; a wide opener such as an overview row keeps the
 * card clear of its name). A card that is already up is replaced only once the new one is on screen: the layer is raised for the new card first, so the
 * live plugin view never shows between the two. The layer is raised without taking the keyboard (`focus` false): nobody asked for this popup, and
 * the user may be typing in the plugin view behind it.
 */
export async function openCard(opener: HTMLElement, make: () => HTMLElement | null, dx = 0): Promise<void> {
  if (!opener.isConnected || current?.opener === opener) return;
  const prev = current;
  const card = make();
  if (!card) return;
  let up = false;
  const entry: Open = {
    opener, card, done: false, dx,
    popup: {
      close: () => {
        if (entry.done) return;
        entry.done = true;
        if (card.contains(document.activeElement)) { restoring = true; entry.opener.focus(); restoring = false; } // the keyboard goes back to the chip it came from
        card.remove();
        dropPopup(entry.popup);
        entry.opener.setAttribute('aria-expanded', 'false');
        if (up) releaseLayer();
        if (current === entry) current = undefined;
      },
    },
  };
  current = entry;
  try {
    await withLayer(() => {
      if (entry.done || !entry.opener.isConnected) return;
      prev?.popup.close(); // the hand-off: the layer count never reaches 0 between the two cards
      card.style.visibility = 'hidden';
      root().append(card);
      place(card, entry.opener, dx);
      card.style.visibility = '';
      pushPopup(entry.popup);
      entry.opener.setAttribute('aria-expanded', 'true');
      up = true;
    }, false, false);
  } catch {
    entry.done = true; // the layer was refused (a permission prompt is up): no card; the one that was up stays
    if (current === entry) current = prev && !prev.done ? prev : undefined;
    return;
  }
  if (!up) { entry.done = true; releaseLayer(); if (current === entry) current = undefined; } // closed (or the opener went) while the layer was rising
  else if (!entry.opener.isConnected) entry.popup.close();
  else {
    card.addEventListener('mouseenter', () => cancelClose(entry));
    card.addEventListener('mouseleave', () => scheduleClose(entry));
    // Focus inside the card keeps it open (the Re-authorise button); focus leaving it for anything but its chip closes it.
    card.addEventListener('focusout', e => { const to = e.relatedTarget as Node | null; if (!entry.done && !card.contains(to) && to !== entry.opener) entry.popup.close(); });
  }
}

const leaving = new Map<Open, ReturnType<typeof setTimeout>>();
function scheduleClose(entry: Open | undefined): void {
  if (!entry) return;
  clearTimeout(leaving.get(entry));
  leaving.set(entry, setTimeout(() => { leaving.delete(entry); entry.popup.close(); }, LEAVE_MS));
}
function cancelClose(entry: Open | undefined): void {
  if (!entry) return;
  clearTimeout(leaving.get(entry));
  leaving.delete(entry);
}

/** Moving from one chip to the next while a card is up: the next card comes after this pause (a fresh hover waits HOVER_MS). */
export const HANDOFF_MS = 100;

/**
 * Makes `opener` open the card `make` builds (`hover` false: only the keyboard and `openCard` open it, as the overview's rows do): after 400 ms of hover (a short pause when a card is already up), or on keyboard focus. `make` runs when
 * the card opens, so it shows what the page knows then. Tab from the opener moves into a card that has a button; the opener says whether a card is up
 * (`aria-expanded`).
 */
export function attachCard(opener: HTMLElement, make: () => HTMLElement | null, dx = 0, hover = true): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = (): void => { clearTimeout(timer); timer = undefined; };
  opener.setAttribute('aria-expanded', 'false');
  if (hover) opener.addEventListener('mouseenter', () => {
    if (current?.opener === opener) { cancelClose(current); return; }
    stop();
    cancelClose(current); // the card of the chip the pointer just left stays until this one takes over
    timer = setTimeout(() => { timer = undefined; void openCard(opener, make, dx); }, current && !current.done ? HANDOFF_MS : HOVER_MS);
  });
  if (hover) opener.addEventListener('mouseleave', () => {
    stop();
    scheduleClose(current);
  });
  opener.addEventListener('focus', () => { if (!restoring && opener.matches(':focus-visible')) { stop(); void openCard(opener, make, dx); } }); // a click focuses too, but is not the keyboard
  opener.addEventListener('blur', e => {
    stop();
    if (holding) return;
    if (current?.opener === opener && !current.card.contains((e as FocusEvent).relatedTarget as Node | null)) current.popup.close();
  });
  opener.addEventListener('keydown', e => {
    if (e.key !== 'Tab' || e.shiftKey || current?.opener !== opener) return;
    const btn = current.card.querySelector<HTMLElement>('.btn[tabindex]:not([hidden])');
    if (btn) { e.preventDefault(); btn.focus(); }
  });
  opener.addEventListener('pointerdown', () => { stop(); if (current?.opener === opener) current.popup.close(); });
}

// ---- the character's card ---------------------------------------------------------------------------------------------------

type Line = { icon: string; text: string; warn?: boolean };

/**
 * The card's lines (the host's strings): why the reads fail, where the character is, what it flies, how long it was online or last seen; what its
 * scopes do not share says so.
 */
export function cardLines(row: CharacterRow, overview = false): Line[] {
  const p = row.presence;
  const dead = row.needsReauth && row.missing.length === 0; // the sign-in is gone, not just a scope missing
  const lines: Line[] = [];
  const sec = p.security ? `, ${p.security}` : '';
  const ship = p.ship ? `${p.ship}${p.shipWhere ? `, ${p.shipWhere}` : ''}` : null;
  if (dead) {
    lines.push({ icon: 'key', text: 'Sign-in no longer valid', warn: true });
    if (p.location) lines.push({ icon: 'pinmap', text: p.location });
    if (ship) lines.push({ icon: 'cpu', text: ship });
    return lines;
  }
  // The reads fail and nothing is known yet, or what is shown is old: why, first (the host's line)
  if (p.error && (p.state === 'error' || p.state === 'stale')) lines.push({ icon: 'warn', text: p.error, warn: true });
  const online = p.online === true;
  if (!online && p.lastSeen) lines.push({ icon: 'clock', text: `Last seen ${p.lastSeen}` });
  if (p.notShared.includes('location')) lines.push({ icon: 'pinmap', text: 'Location not shared', warn: true });
  else if (p.location) lines.push({ icon: 'pinmap', text: `${online ? p.location : p.location.replace(/, last seen .* ago$/, '')}${sec}` });
  if (p.notShared.includes('ship')) lines.push({ icon: 'cpu', text: 'Ship not shared' });
  else if (ship) lines.push({ icon: 'cpu', text: ship });
  if (online && p.onlineFor) lines.push({ icon: 'clock', text: p.onlineFor });
  if (overview && p.notShared.includes('wallet')) lines.push({ icon: 'wallet', text: 'Wallet not shared', warn: true }); // the overview's row has a wallet cell; the chips' cards do not
  return lines;
}

/** A character's card. `group`: the name of its group (null: none). `overview`: the overview's card (C:15): the wallet line, and the "Open in Settings" button (hidden until Settings > Characters ships). */
export function characterCard(row: CharacterRow, group: string | null, afterReauth: () => void, overview = false, openSettings?: () => void): HTMLElement {
  const card = $(tpl(overview ? 'hcard-char-ov' : 'hcard-char'), '.hcard');
  const p = row.presence;
  const dead = row.needsReauth && row.missing.length === 0;
  const av = $(card, '.hh .av');
  av.classList.toggle('on', p.online === true);
  setInitials(av, row.initials);
  applyPortrait(av, row.portrait, p.online === true && !row.needsReauth);
  $(card, '.hh b').textContent = row.name;
  if (row.portrait !== undefined) $(card, '.hh b').classList.add('nmx');
  const [status, grp] = [...card.querySelectorAll<HTMLElement>('.hh .tag')];
  if (dead) { status.classList.remove('ok'); status.classList.add('warn'); status.textContent = 'Re-authorisation needed'; }
  else if (p.online === true) status.textContent = 'Online';
  else if (p.online === false) { status.classList.remove('ok'); status.textContent = 'Offline'; }
  else { const sp = status.nextSibling; status.remove(); if (sp?.nodeType === Node.TEXT_NODE) sp.remove(); }
  if (group !== null) grp.textContent = group; else grp.remove();
  const kv = $(card, '.kv');
  const protoSvg = kv.querySelector('svg')!, protoB = $(kv, 'b'); // the board's icon and value, cloned per line
  kv.replaceChildren();
  for (const l of cardLines(row, overview)) {
    const svg = protoSvg.cloneNode(true) as SVGElement;
    svg.querySelector('use')?.setAttribute('href', `#i-${l.icon}`);
    const b = protoB.cloneNode(false) as HTMLElement;
    b.textContent = l.text;
    if (l.warn) b.style.color = 'var(--c-warn-text)';
    kv.append(svg, b);
  }
  if (kv.childElementCount === 0) kv.remove();
  const act = $(card, ':scope > div:last-child');
  const settingsBtn = overview ? $(act, '.btn:not(.g)') : null;
  if (settingsBtn) { // the overview's card in the main window opens Settings > Characters (the own window has none: the button stays hidden)
    if (openSettings) { settingsBtn.hidden = false; press(settingsBtn, () => { afterReauth(); openSettings(); }); } else settingsBtn.hidden = true;
  }
  if (!row.needsReauth) { if (settingsBtn && openSettings) $(act, '.btn.g').remove(); else act.remove(); } // without Re-authorise the only button is Open in Settings
  if (row.needsReauth) {
    const btn = $(act, '.btn.g');
    btn.tabIndex = 0;
    btn.setAttribute('role', 'button');
    const run = (): void => { afterReauth(); reauthCharacter(row.id); };
    btn.addEventListener('click', run);
    btn.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); run(); } });
  }
  return card;
}

// ---- the group's card --------------------------------------------------------------------------------------------------------

/** A collapsed group's card: its label (the chip's text) and one line per member with the ship (or "Re-auth"). */
export function groupCard(label: string, members: CharacterRow[]): HTMLElement {
  const card = $(tpl('hcard-group'), '.hcard');
  $(card, ':scope > .lbl').textContent = label;
  const proto = $(card, '.hl');
  proto.remove();
  for (const m of members) {
    const hl = proto.cloneNode(true) as HTMLElement;
    const av = $(hl, '.av');
    av.classList.toggle('on', m.presence.online === true);
    setInitials(av, m.initials);
    if (m.portrait !== undefined) { av.classList.add('s26'); applyPortrait(av, m.portrait, m.presence.online === true && !m.needsReauth); }
    $(hl, ':scope > span:nth-child(2)').textContent = m.name;
    const end = $(hl, '.lbl');
    if (m.needsReauth) { end.className = 'tag warn'; end.textContent = 'Re-auth'; }
    else if (m.presence.ship) end.textContent = m.presence.ship;
    else end.remove();
    card.append(hl);
  }
  return card;
}
