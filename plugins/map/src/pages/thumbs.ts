// Character thumbnails: `button.map-pt` with the portrait in `span.im` (an <img> with a data: URL) or the initials in `span.ini` while it loads
// or has failed. Glue plus one pure model (`thumbModel`) so the rules are testable without a DOM. Names reach the DOM as text or as an attribute value, never as markup.
import type { CharRow } from '../app/characters.js';

export type ThumbState = 'on' | 'off' | 'ld' | 'fl';
export interface ThumbModel { state: ThumbState; follow: boolean; src: string | null; initials: string; label: string }

/** Two letters at most: the first letters of the first two words. */
export function initialsOf(name: string): string {
  const w = [...name.trim().split(/\s+/).filter(Boolean)].slice(0, 2).map(x => [...x][0] ?? '');
  return w.join('').toUpperCase();
}

/**
 * What a thumbnail shows. `sysName`: the character's system, '' when unknown. An offline character is `off` (greyscale, dashed) whatever its image state;
 * an image is used only when it is a `data:image/` URL; no URL yet is `ld`, a failure is `fl`.
 */
export function thumbModel(row: CharRow, followed: boolean, sysName: string): ThumbModel {
  const ok = typeof row.portrait === 'string' && row.portrait.startsWith('data:image/');
  const state: ThumbState = !row.online ? 'off' : ok ? 'on' : row.portrait === undefined ? 'ld' : 'fl';
  const src = ok ? (row.portrait as string) : null;
  const where = !row.online ? (sysName ? `offline, last in ${sysName}` : 'offline') : (sysName ? `in ${sysName}` : '');
  const label = `${row.name}${where ? ', ' + where : ''}${followed ? ', followed' : '. Follow'}`;
  return { state, follow: followed, src, initials: initialsOf(row.name), label };
}

/** `onPick` given: a button (Regions cards). Without it: a plain span for a row that is itself a button (the Characters box), hidden from assistive technology. */
export function thumbEl(row: CharRow, followed: boolean, sysName: string, onPick?: (id: number) => void): HTMLElement {
  const m = thumbModel(row, followed, sysName);
  const b = document.createElement(onPick ? 'button' : 'span');
  if (b instanceof HTMLButtonElement) b.type = 'button';
  b.className = 'map-pt';
  b.setAttribute('data-id', String(row.id)); b.setAttribute('data-follow', followed ? '1' : '0');
  if (onPick) { b.setAttribute('aria-pressed', String(followed)); b.setAttribute('aria-label', m.label); } else b.setAttribute('aria-hidden', 'true');
  if (m.state !== 'on') b.setAttribute('data-state', m.state);
  const im = document.createElement('span');
  if (m.src !== null) { im.className = 'im'; const img = document.createElement('img'); img.alt = ''; img.src = m.src; img.width = img.height = 22; im.append(img); }
  else { im.className = 'im'; const ini = document.createElement('span'); ini.className = 'ini'; ini.textContent = m.initials; im.append(ini); }
  b.append(im);
  if (onPick) b.addEventListener('click', e => { e.stopPropagation(); onPick(row.id); });
  return b;
}

/** The card row (`div.map-who`): up to three thumbnails and "+N". `more` opens the Characters list. */
export function whoEl(regionName: string, shown: readonly CharRow[], more: number, followedId: number | null, sysName: (r: CharRow) => string, onPick: (id: number) => void, onMore: () => void): HTMLDivElement {
  const div = document.createElement('div');
  div.className = 'map-who'; div.setAttribute('role', 'group'); div.setAttribute('aria-label', `Characters in ${regionName}, ${shown.length + more}`);
  for (const r of shown) div.append(thumbEl(r, r.id === followedId, sysName(r), onPick));
  if (more > 0) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'map-more'; b.textContent = `+${more}`;
    b.setAttribute('aria-label', `${more} more ${more === 1 ? 'character' : 'characters'} in ${regionName}. Open the Characters list`);
    b.addEventListener('click', e => { e.stopPropagation(); onMore(); });
    div.append(b);
  }
  return div;
}
