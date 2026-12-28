// The hull picker: one dialog behind the Library's New fit and the empty editor's Pick ship. A search field, the ships grouped by hull
// class (smaller to larger), the keys line, Cancel and Start fit. Typing filters by ship name and highlights the first match; Enter starts a new empty draft of the highlighted
// hull. Only the hull list and the start action come from the caller; the picker keeps no library state.
import type { HullRef } from '../logic/batch.js';
import { groupHulls } from '../logic/hullpick.js';
import { t } from '../logic/strings.js';
import { button, openDialog, type Dialog } from './dialog.js';
import { el, replace, setAttrs } from './dom.js';
import { cleanLine } from './sanitize.js';

export const CLASSES: readonly string[] = ['fm-hp', 'fm-hp-l', 'fm-search', 'fm-sr-only', 'fm-sr', 'fm-sr-g', 'fm-cnt', 'fm-srr', 'fm-sli', 'fm-nm', 'fm-hint', 'fm-kbd', 'fm-msg', 'fm-acts', 'fm-btn', 'is-sm'];
export const ATTRS: Readonly<Record<string, readonly string[]>> = {
  'role': ['listbox', 'option', 'presentation', 'status'], 'aria-label': [], 'aria-selected': [], 'aria-hidden': [], 'tabindex': [], 'type': ['search', 'button'], 'placeholder': [],
  'dir': ['auto'], 'data-tone': ['own'],
};

export interface HullPickerHooks {
  /** Every ship the engine lists (empty while it cannot answer). */
  hulls(): Promise<HullRef[]>;
  /** Start fit: a new empty draft of this hull opens in the editor. */
  start(hull: HullRef): void;
  /** Convert: the label of the primary button (an existing text, e.g. "Convert for {name}…"); with it the keys line leaves out the Enter clause. Absent: "Start fit". */
  startLabel?(): string;
}
export interface HullPicker { open(): void; close(): void; destroy(): void }

export function mount(doc: Document, host: HTMLElement, hooks: HullPickerHooks): HullPicker {
  let dlg: Dialog | null = null;

  function open(): void {
    if (dlg !== null) return;
    let all: HullRef[] = []; let query = ''; let selected: number | null = null; let alive = true;
    const d: Dialog = openDialog(doc, host, { title: t('fm.mn.10.title'), label: t('fm.mn.10.title'), onClose: () => { shut(); } });
    dlg = d;
    const input = el(doc, 'input', { attrs: { type: 'search', placeholder: t('fm.mn.10.search'), 'aria-label': t('fm.mn.10.search') } });
    const list = el(doc, 'div', { cls: ['fm-sr', 'fm-hp-l'], attrs: { role: 'listbox', 'aria-label': t('fm.mn.10.list') } });
    const keys = el(doc, 'p', { cls: 'fm-hint' },
      el(doc, 'span', { cls: 'fm-kbd', text: '↑' }), ' ', el(doc, 'span', { cls: 'fm-kbd', text: '↓' }), t('fm.mn.10.keys.move'),
      ...(hooks.startLabel === undefined ? [el(doc, 'span', { cls: 'fm-kbd', text: t('fm.mn.5.key.enter') }), t('fm.mn.10.keys.enter')] : []), el(doc, 'span', { cls: 'fm-kbd', text: t('fm.mn.5.key.esc') }), t('fm.mn.10.keys.esc'));
    const hp = el(doc, 'div', { cls: 'fm-hp' },
      el(doc, 'label', { cls: 'fm-search' }, el(doc, 'span', { attrs: { 'aria-hidden': true }, text: '⌕' }), el(doc, 'span', { cls: 'fm-sr-only', text: t('fm.mn.10.search') }), input), list, keys);
    d.body.append(hp);
    const startBtn = button(doc, hooks.startLabel?.() ?? t('fm.mn.10.start'), { pri: true, disabled: true, on: () => { go(); } });
    d.foot.append(button(doc, t('fm.lb.23.act.cancel'), { on: () => { shut(); } }), startBtn);

    const flat = (): HullRef[] => groupHulls(all, query).flatMap((g) => g.hulls);
    const chosen = (): HullRef | undefined => flat().find((h) => h.typeId === selected);
    function shut(): void { alive = false; dlg?.close(); dlg = null; }
    function go(): void {
      const h = chosen();
      if (h === undefined) return;
      shut();
      hooks.start(h);
    }
    function draw(focus: boolean): void {
      const groups = groupHulls(all, query);
      if (!flat().some((h) => h.typeId === selected)) selected = null;
      if (groups.length === 0 && query.trim() !== '') {
        const clear = el(doc, 'button', { cls: ['fm-btn', 'is-sm'], attrs: { type: 'button' }, text: t('fm.mn.11.clear') });
        clear.addEventListener('click', () => { query = ''; input.value = ''; selected = null; draw(false); input.focus(); });
        replace(list, [el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': 'own', role: 'status' } }, el(doc, 'p', { text: t('fm.mn.11', { query: cleanLine(query.trim()) }) }), el(doc, 'div', { cls: 'fm-acts' }, clear))]);
      } else {
        replace(list, groups.flatMap((g) => [
          el(doc, 'div', { cls: 'fm-sr-g', attrs: { role: 'presentation' } }, el(doc, 'span', { text: cleanLine(g.hullClass) }), el(doc, 'span', { cls: 'fm-cnt', text: String(g.hulls.length) })),
          ...g.hulls.map((h) => {
            const on = h.typeId === selected;
            const r = el(doc, 'div', { cls: 'fm-srr', attrs: { role: 'option', 'aria-selected': on ? true : undefined, tabindex: on ? 0 : undefined } },
              el(doc, 'span', { cls: 'fm-sli', attrs: { 'aria-hidden': true }, text: g.letters }), el(doc, 'span', { cls: 'fm-nm', attrs: { dir: 'auto' } }, cleanLine(h.name), ...(h.race === undefined || h.race === '' ? [] : [el(doc, 'small', { text: cleanLine(h.race) })])));
            r.addEventListener('click', () => { selected = h.typeId; draw(true); });
            r.addEventListener('dblclick', () => { selected = h.typeId; go(); });
            return r;
          }),
        ]));
      }
      setAttrs(startBtn, { disabled: chosen() === undefined });
      if (focus) Array.from(list.querySelectorAll<HTMLElement>('[aria-selected="true"]')).forEach((r) => { r.focus(); r.scrollIntoView?.({ block: 'nearest' }); });
    }
    input.addEventListener('input', () => { query = input.value; selected = flat()[0]?.typeId ?? null; draw(false); });
    hp.addEventListener('keydown', (ev) => {
      const e = ev as KeyboardEvent; const items = flat();
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const at = items.findIndex((h) => h.typeId === selected);
        const next = e.key === 'ArrowDown' ? Math.min(items.length - 1, at + 1) : Math.max(0, at < 0 ? 0 : at - 1);
        selected = items[next]?.typeId ?? null; draw(true);
      } else if (e.key === 'Enter' && (e.target === input || (e.target as HTMLElement).getAttribute?.('role') === 'option')) { e.preventDefault(); go(); }
    });
    draw(false);
    input.focus();
    void hooks.hulls().then((list0) => { if (alive) { all = list0; draw(false); } }, () => undefined);
  }

  return { open, close: () => { dlg?.close(); dlg = null; }, destroy: () => { dlg?.close(); dlg = null; } };
}
