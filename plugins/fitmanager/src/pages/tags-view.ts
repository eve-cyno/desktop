// The tags of the open fit: chips with a remove button each, the add field, suggestions from the tags already in the library, and the line for a
// tag the fit already has. A pure view: the caller gives the tags and the two actions. The row is built once and patched, so the field keeps its text and focus while the
// editor draws again.
import { t } from '../logic/strings.js';
import { el, replace, setStyle } from './dom.js';
import { cleanLine } from './sanitize.js';

export const CLASSES: readonly string[] = ['fm-ed-sub', 'fm-tags', 'fm-chip', 'fm-tagx', 'fm-tag-add', 'fm-sr-only', 'fm-err', 'fm-hint', 'fm-kbd', 'fm-float', 'fm-menu', 'fm-menu-h', 'fm-mi', 'is-active'];

export const ATTRS: Readonly<Record<string, readonly string[]>> = {
  'role': ['list', 'listitem', 'alert', 'listbox', 'option'], 'aria-label': [], 'aria-hidden': [], 'type': ['button', 'text'], 'placeholder': [], 'tabindex': [], 'value': [],
};
const MAX_TAG = 32;

export interface TagsHooks {
  /** The tags of the open fit. */
  tags(): string[];
  /** The tags already in the library (for the suggestions). */
  library(): string[];
  /** Sets the tags of the open fit. */
  set(tags: string[]): void;
  /** Which fit is open: a field text, a duplicate line or a suggestion list belongs to one fit and is dropped when the key changes. */
  key?(): string;
}
export interface TagsView { el: HTMLElement; update(): void }

/** One tag as stored: one line, collapsed spaces, at most MAX_TAG characters. */
export const normalTag = (raw: string): string => Array.from(cleanLine(raw).replace(/\s+/g, ' ')).slice(0, MAX_TAG).join('').trim();

export function create(doc: Document, anchorRoot: () => HTMLElement, hooks: TagsHooks): TagsView {
  const list = el(doc, 'div', { cls: 'fm-tags', attrs: { role: 'list', 'aria-label': t('fm.mn.6.label') } });
  const input = el(doc, 'input', { attrs: { type: 'text', placeholder: t('fm.mn.6.add'), 'aria-label': t('fm.mn.6.add'), value: '' } });
  const add = el(doc, 'label', { cls: 'fm-tag-add' }, el(doc, 'span', { attrs: { 'aria-hidden': true }, text: '+' }), el(doc, 'span', { cls: 'fm-sr-only', text: t('fm.mn.6.add') }), input);
  const row = el(doc, 'div', { cls: 'fm-ed-sub' }, el(doc, 'span', { text: t('fm.mn.6.label') }), list, add);
  // the board draws the hint "Enter adds Backspace removes the last one" beside the field while it is in use.
  const hint = el(doc, 'span', { cls: 'fm-hint' }, el(doc, 'span', { cls: 'fm-kbd', text: t('fm.mn.5.key.enter') }), t('fm.mn.6.hint.adds'),
    el(doc, 'span', { cls: 'fm-kbd', text: t('fm.mn.6.key.backspace') }), t('fm.mn.6.hint.removes'));
  let shown = '\u0000';
  let err: HTMLElement | null = null;
  let float: HTMLElement | null = null;
  let options: HTMLElement[] = [];
  let at = -1;

  const closeSuggestions = (): void => { float?.remove(); float = null; options = []; at = -1; };
  const clearErr = (): void => { err?.remove(); err = null; };
  function addTag(raw: string): void {
    const tag = normalTag(raw);
    if (tag === '') return;
    const have = hooks.tags();
    if (have.includes(tag)) {
      clearErr(); err = el(doc, 'span', { cls: 'fm-err', attrs: { role: 'alert' }, text: t('fm.mn.7', { tag }) });
      row.appendChild(err); closeSuggestions();
      return;
    }
    hooks.set([...have, tag]);
    input.value = ''; clearErr(); closeSuggestions(); update();
  }
  function remove(tag: string): void {
    hooks.set(hooks.tags().filter((x) => x !== tag));
    update();
    input.focus();
  }
  function mark(i: number): void {
    at = i;
    options.forEach((o, k) => { o.classList.toggle('is-active', k === i); o.setAttribute('tabindex', k === i ? '0' : '-1'); });
  }
  function suggest(): void {
    closeSuggestions();
    const typed = normalTag(input.value).toLowerCase();
    if (typed === '') return;
    const found = [...new Set(hooks.library())].filter((x) => x.toLowerCase().includes(typed)).sort().slice(0, 8);
    if (found.length === 0) return;
    options = found.map((tag) => {
      const o = el(doc, 'button', { cls: 'fm-mi', attrs: { role: 'option', type: 'button', tabindex: -1 } }, el(doc, 'span', { text: cleanLine(tag) }));
      o.addEventListener('mousedown', (ev) => { ev.preventDefault(); });          // the field keeps the focus
      o.addEventListener('click', () => { addTag(tag); input.focus(); });
      return o;
    });
    float = el(doc, 'div', { cls: 'fm-float' }, el(doc, 'div', { cls: 'fm-menu', attrs: { role: 'listbox', 'aria-label': t('fm.mn.6.sugg') } }, el(doc, 'div', { cls: 'fm-menu-h', text: t('fm.mn.6.suggH') }), ...options));
    const start = anchorRoot(); const host = start.closest('.fm') ?? start;                  // the float is placed from the window root (the one positioned box), not from the editor pane
    const a = (add as HTMLElement).getBoundingClientRect(); const h = host.getBoundingClientRect();
    setStyle(float, { '--x': String(Math.max(0, Math.round(a.left - h.left))), '--y': String(Math.max(0, Math.round(a.bottom - h.top))) });
    host.appendChild(float);
  }
  input.addEventListener('input', () => { clearErr(); suggest(); });
  input.addEventListener('keydown', (ev) => {
    const e = ev as KeyboardEvent;
    if (e.key === 'ArrowDown' && options.length > 0) { e.preventDefault(); mark((at + 1) % options.length); }
    else if (e.key === 'ArrowUp' && options.length > 0) { e.preventDefault(); mark(at <= 0 ? options.length - 1 : at - 1); }
    else if (e.key === 'Backspace' && input.value === '' && hooks.tags().length > 0) { e.preventDefault(); hooks.set(hooks.tags().slice(0, -1)); clearErr(); update(); }
    else if (e.key === 'Enter') { e.preventDefault(); const pick = options[at]; addTag(pick ? pick.textContent : input.value); }
    else if (e.key === 'Escape' && (float !== null || err !== null || input.value !== '')) { e.preventDefault(); e.stopPropagation(); closeSuggestions(); clearErr(); input.value = ''; }
  });
  input.addEventListener('focus', () => { row.appendChild(hint); });
  input.addEventListener('blur', () => { closeSuggestions(); clearErr(); hint.remove(); });

  let fitKey: string | undefined;
  function update(): void {
    const key = hooks.key?.();
    if (key !== fitKey) { fitKey = key; input.value = ''; clearErr(); closeSuggestions(); }
    const tags = hooks.tags();
    const sig = JSON.stringify(tags);
    if (sig === shown) return;
    shown = sig;
    replace(list, tags.map((tag) => {
      const x = el(doc, 'button', { cls: 'fm-tagx', attrs: { type: 'button', 'aria-label': t('fm.mn.6.remove', { tag: cleanLine(tag) }) } }, el(doc, 'span', { attrs: { 'aria-hidden': true }, text: '×' }));
      x.addEventListener('click', () => { remove(tag); });
      const chip = el(doc, 'span', { cls: 'fm-chip', attrs: { role: 'listitem' } }, el(doc, 'span', { text: cleanLine(tag), attrs: {} }), x);
      return chip;
    }));
  }
  update();
  return { el: row, update };
}
