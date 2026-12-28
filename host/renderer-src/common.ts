// Small helpers shared by the home page, the rail and the full view.
import type { HomeItem } from '../shared/hostui';

const COLORS = ['c-intel', 'c-fleets', 'c-abyss', 'c-multi', 'c-jf', 'c-ai', 'c-fit'];
// The names of host/src/appearance.ts, in its order; `plugin` is the generic icon. selftest-parity pins the sprite and (PAR-icon-list) that this list equals appearance.ts's; selftest-present pins appearance.ts's list.
const ICONS = [
  'radar', 'flag', 'vortex', 'grid', 'truck', 'spark', 'cpu', 'rocket', 'wrench', 'chart', 'coin', 'map', 'crosshair', 'book', 'clock', 'box',
  'satellite', 'asteroid', 'planet', 'factory', 'compass', 'plugin',
];

/** Gives `el` the plugin's palette class (one of the seven; anything else is `c-fit`), replacing the template's sample colour. */
export function setColor(el: Element, colorClass: string): void {
  for (const c of COLORS) el.classList.remove(c);
  const cls = COLORS.includes(colorClass) ? colorClass : 'c-fit'; // class-from-table: COLORS
  el.classList.add(cls);
}

/** Points the `<use>` inside `el` at the plugin's sprite icon (an unknown name is `plugin`). */
export function setIcon(el: Element, icon: string): void {
  el.querySelector('use')?.setAttribute('href', `#i-${ICONS.includes(icon) ? icon : 'plugin'}`);
}

/** Sets the initials an avatar `.av` shows (its text node, beside the `.od` dot). */
export function setInitials(av: Element, initials: string): void {
  const t = [...av.childNodes].find(n => n.nodeType === Node.TEXT_NODE);
  if (t) t.textContent = initials; else av.prepend(document.createTextNode(initials));
}

/**
 * Board 3: turns an initials avatar into the portrait avatar (`.av.px`). `portrait`: a `data:image/` URL (the image in `.pi`), '' (loading: the
 * initials on the shimmer, `ld`), null or anything else (failed: the initials with a dashed outline, `fl`); undefined leaves the avatar as shipped.
 * Never a broken-image icon: the image is only set from a `data:image/` URL. Call after `setInitials`.
 */
export function applyPortrait(av: Element, portrait: string | null | undefined, online: boolean): void {
  if (portrait === undefined) return;
  const t = [...av.childNodes].find(n => n.nodeType === Node.TEXT_NODE);
  const initials = t?.textContent ?? '';
  t?.remove();
  av.classList.add('px');
  const holder = document.createElement('span');
  if (typeof portrait === 'string' && portrait.startsWith('data:image/')) {
    holder.className = 'pi';
    const img = document.createElement('img');
    img.alt = '';
    img.src = portrait;
    holder.append(img);
    av.classList.toggle('off', !online);
  } else {
    holder.className = 'ini';
    holder.textContent = initials;
    av.classList.add(portrait === '' ? 'ld' : 'fl');
  }
  av.prepend(holder);
}

export const isOn = (it: HomeItem): boolean => it.state !== 'disabled' && it.state !== 'needsConsent' && it.state !== 'revoked'; // revoked: off; home.ts draws its tile

/** Sets the text node(s) of `el` that sit beside its element children (an icon), keeping the icon. */
export function setLabel(el: Element, s: string): void {
  for (const n of [...el.childNodes]) if (n.nodeType === Node.TEXT_NODE) n.remove();
  el.append(document.createTextNode(s));
}

/** The host chord: Ctrl+K by `key`, or by the physical K key when the layout has no Latin letter on it. Never on auto-repeat. Keep in step with src/hostchord.ts. */
export function isHostChord(e: KeyboardEvent): boolean {
  if (!e.ctrlKey || e.shiftKey || e.altKey || e.metaKey || e.repeat) return false;
  return e.key.toLowerCase() === 'k' || (e.code === 'KeyK' && !/^[a-z]$/i.test(e.key));
}

/**
 * A file or link dropped on a host page must not navigate it (Chromium's default). Targets that take a drop (the home grid's tiles) cancel
 * `dragover` themselves, which runs first; anywhere else the drop is refused, and a `drop` that arrives is cancelled.
 */
export function guardDrops(): void {
  document.addEventListener('dragover', e => {
    if (e.defaultPrevented) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
  });
  document.addEventListener('drop', e => { e.preventDefault(); });
}

/**
 * Makes `el` a keyboard-reachable button: tab stop, `role="button"`, click, and Enter or Space on the element itself (not on something inside it).
 * A held key's repeat does nothing: a press acts once, whatever the button does (Update, Review, Retry, Restart now, a switch).
 * No `.mo-leave` guard here on purpose here: a fading dialog's buttons are protected by `inert` and `pointer-events: none` on the leaving scrim, not by this function.
 * closeModal is not idempotent (it calls releaseLayer() on every call) and Back/Continue do other work, so their callers guard it themselves (onboarding.ts, wizard.ts);
 * only the counting buttons (`pressArmed`, the prompt's `press`) carry the `.mo-leave` guard.
 */
export function press(el: HTMLElement, fn: () => void): void {
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  el.addEventListener('click', fn);
  el.addEventListener('keydown', e => {
    if (e.target !== el || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    if (!e.repeat) fn();
  });
}

/** How long a destructive confirm's primary button stays unarmed after the question shows (the permission prompt's ARM_MS, prompt.ts). */
export const CONFIRM_ARM_MS = 500;

/**
 * `press` for the primary (destructive) button of a confirm that deletes or resets (Uninstall and its Retry, Revoke, Remove, Delete group,
 * Reset, Remove theme): a click, Enter or Space within CONFIRM_ARM_MS of `shownAt` (when the question showed; default now) does nothing, and
 * neither does a held key's repeat, so the second click of a double click or a held key never confirms a question the user has not read.
 * Cancel and Escape are never armed. Behaviour only: no attribute or class beyond `press`'s own.
 */
export function pressArmed(el: HTMLElement, fn: () => void, shownAt: number = performance.now()): void {
  const go = (): void => { if (!el.closest('.mo-leave') && performance.now() - shownAt >= CONFIRM_ARM_MS) fn(); }; // a leaving dialog never confirms
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  el.addEventListener('click', go);
  el.addEventListener('keydown', e => {
    if (e.target !== el || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    if (!e.repeat) go();
  });
}
