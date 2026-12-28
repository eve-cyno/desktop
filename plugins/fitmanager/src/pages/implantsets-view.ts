// The custom implant sets (board-implant-sets-2026-11-10: #builder, #mysets, the delete question, the sheet of #narrow, #a11y).
// Three dialogs over the window root: the builder (a name, ten slot pickers, "Start from…"), My sets (use, edit, delete) and the delete question. The state is
// logic/implantsets.ts (the store seam) and logic/implantchoice.ts (the choice); the slot lists come from the engine's searchItems with `implantSlot`.
// A set holds type ids and a name. Nothing here keeps a clone or an implant list beyond the open dialog; "Start from…" copies ids once, with no link. A named jump clone's name
// may become the default set name: once the user saves it, it is the user's own data, not a link to the clone.
import type { EngineClient, ImplantBonusesResult, ItemRow } from '../engine/types.js';
import type { ImplantBonuses, SumLine } from '../logic/implantbonus.js';
import type { ImplantChoiceService } from '../logic/implantchoice.js';
import { MAX_NAME, MAX_SETS, clean, SLOT_MAX, SLOT_MIN, type ImplantSet, type ImplantSetsApi, type SetErrorCode } from '../logic/implantsets.js';
import { plural } from '../logic/format.js';
import { t } from '../logic/strings.js';
import { openDialog, button, type Dialog } from './dialog.js';
import { el, placeFloat, replace, setAttrs, type Kid } from './dom.js';
import { BUILDER_MS, entriesOf, errLine, fillPane, globalTimers, implantList, sumBlock, sumLine, waitLine, wholeSet, wholeSetLines, type Timers } from './implantpane.js';
import { cleanLine } from './sanitize.js';

export const CLASSES: readonly string[] = [
  'fm-btn', 'is-sm', 'is-pri', 'is-bad', 'fm-field', 'fm-impslot', 'fm-err', 'fm-msg', 'fm-acts', 'fm-hint', 'fm-menu', 'fm-menu-h', 'fm-mi', 'is-active', 'fm-float', 'fm-scrim', 'is-sheet',
  'fm-sr', 'fm-srr', 'fm-nm', 'fm-sub', 'fm-spin', 'fm-empty', 'fm-dlg', 'fm-imppane', 'fm-impb', 'is-busy',
];
export const ATTRS: Readonly<Record<string, readonly string[]>> = {
  'role': ['menu', 'menuitem', 'list', 'listitem', 'alert', 'status', 'alertdialog'], 'aria-label': [], 'aria-haspopup': ['menu'], 'aria-expanded': [], 'aria-pressed': [], 'aria-invalid': [], 'aria-disabled': [], 'aria-hidden': [],
  'tabindex': [], 'type': ['button', 'text'], 'value': [], 'maxlength': [], 'spellcheck': [], 'dir': ['auto'], 'data-tone': ['warn', 'bad'],
};

/** One place "Start from…" can copy implants from: type ids, with the slot where the source knows it (a named set does; a clone does not). */
export interface StartSource { group: 'clone' | 'fit' | 'set'; label: string; /** A named jump clone's own ESI name: it becomes the default set name (never the label, which holds the character name). */ name?: string; picks: ReadonlyArray<{ typeId: number; slot?: number }> }

export interface SetsUi {
  /** Null while the library store is not open (library not open). */
  sets(): ImplantSetsApi | null;
  engine: Pick<EngineClient, 'searchItems' | 'itemInfo'>;
  /** Set when a write was refused for space. */
  full?(): { text: string; action: string } | null;
  /** The Back up library button next to the full message (the banner's command). Without it the message stands alone. */
  backup?(): void;
  /** The sources of "Start from…" (held data only; nothing is read from ESI here). */
  sources?(): Promise<StartSource[]>;
  /** What implants give (API 1.21.0): the expand of My sets and the second lines and Whole set of the builder. Without it none is drawn. */
  bonuses?: Pick<ImplantBonuses, 'get'>;
  /** The timers of the builder's call delay (the pattern of browser-view.ts); the page's own when absent. */
  clock?: Timers;
}

export interface SetsEnv {
  doc: Document;
  /** The window root the dialogs stand in. */
  host: HTMLElement;
  /** A window narrower than 560 px: the dialogs and the menu stand as bottom sheets. */
  sheet: boolean;
  ui: SetsUi;
  choice: ImplantChoiceService;
}

const SLOTS: readonly number[] = Array.from({ length: SLOT_MAX - SLOT_MIN + 1 }, (_, i) => SLOT_MIN + i);
const MAX_PAGES = 10;

/** The saved row as the choice takes it. */
export const customChoice = (s: ImplantSet): Parameters<ImplantChoiceService['choose']>[0] => ({ kind: 'custom', id: s.id, name: s.name, slots: { ...s.slots } });
const isChosen = (choice: ImplantChoiceService, s: ImplantSet): boolean => { const c = choice.current(); return c.kind === 'custom' && c.id === s.id; };
const errCode = (e: unknown): string | undefined => (e as { code?: string } | null)?.code;

/** The implants of one slot, name order (the pages of the engine's answer are followed). */
async function slotList(engine: SetsUi['engine'], slot: number): Promise<ItemRow[]> {
  const out: ItemRow[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < MAX_PAGES; i++) {
    const r = await engine.searchItems({ category: 'implant', implantSlot: slot, limit: 200, ...(cursor === undefined ? {} : { cursor }) });
    out.push(...r.items.filter((x) => x.implantSlot === slot));
    cursor = r.cursor;
    if (cursor === undefined) break;
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.typeId - b.typeId);
}

// ---- a small menu under a button (a float; a bottom sheet in a narrow window) -----------------------------------------------------------------------------
interface MenuEntry { label: string; run(): void }
function popMenu(env: SetsEnv, anchor: HTMLElement, label: string, groups: ReadonlyArray<readonly MenuEntry[]>, after: () => void): () => void {
  const { doc } = env;
  const items: HTMLElement[] = [];
  const kids: Kid[] = [el(doc, 'div', { cls: 'fm-menu-h', text: label })];
  groups.filter((g) => g.length > 0).forEach((g, gi) => {
    if (gi > 0) kids.push(el(doc, 'hr'));
    for (const e of g) {
      const b = el(doc, 'button', { cls: 'fm-mi', attrs: { type: 'button', role: 'menuitem', tabindex: -1 } }, el(doc, 'span', { text: e.label }));
      b.addEventListener('click', () => { shut(true); e.run(); });
      items.push(b); kids.push(b);
    }
  });
  const root = el(doc, 'div', { cls: 'fm-menu', attrs: { role: 'menu', 'aria-label': label } }, ...kids);
  const popup = el(doc, 'div', { cls: env.sheet ? ['fm-scrim', 'is-sheet'] : 'fm-float' }, root);
  const mark = (target: HTMLElement | null): void => { for (const b of items) { b.setAttribute('tabindex', b === target ? '0' : '-1'); b.classList.toggle('is-active', b === target); } };
  const move = (to: number): void => { if (items.length === 0) return; const i = (to + items.length) % items.length; mark(items[i]!); items[i]!.focus(); };
  let open = true;
  const away = (e: Event): void => {
    const target = e.target as Node | null;
    if (target === null) return;
    if (env.sheet ? target === popup : !popup.contains(target) && !anchor.contains(target)) shut(false);
  };
  function shut(focus: boolean): void {
    if (!open) return;
    open = false;
    doc.removeEventListener('mousedown', away);
    popup.remove();
    setAttrs(anchor, { 'aria-expanded': false });
    after();
    if (focus) anchor.focus();
  }
  root.addEventListener('keydown', (e: KeyboardEvent) => {
    const at = items.indexOf(doc.activeElement as HTMLElement);
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); move(at + 1); break;
      case 'ArrowUp': e.preventDefault(); move(at < 0 ? items.length - 1 : at - 1); break;
      case 'Home': e.preventDefault(); move(0); break;
      case 'End': e.preventDefault(); move(items.length - 1); break;
      case 'Enter': case ' ': e.preventDefault(); if (at >= 0) items[at]!.click(); break;
      case 'Escape': e.preventDefault(); e.stopPropagation(); shut(true); break;      // the dialog under the menu stays
      case 'Tab': e.preventDefault(); shut(true); break;                // the float stands outside the dialog: Tab must not walk out of the modal, so the focus goes back to the button
      default: break;
    }
  });
  env.host.appendChild(popup);
  if (!env.sheet) placeFloat(popup, env.host, anchor);
  setAttrs(anchor, { 'aria-expanded': true });
  doc.addEventListener('mousedown', away);
  move(0);
  return () => shut(false);
}

// ---- the builder  --------------------------------------------------------------------------------------------------------------------------------------
/**
 * New set (`edit` null) or the edit of a saved set. `saved` gets the stored row once the store has it. Returns the dialog.
 * The pickers list only the implants of their slot (the engine's `implantSlot` filter); a pick the engine does not list is marked (is-bad, aria-invalid, the
 * Slot {n} line) and stops the save. Name: 1 to 50 characters, NFC, unique. At least one slot is filled.
 */
export function openBuilder(env: SetsEnv, edit: ImplantSet | null, saved?: (s: ImplantSet) => void, gone?: () => void): Dialog {
  const { doc, ui } = env;
  const title = edit === null ? t('fm.imp.b.title') : t('fm.imp.b.edit', { name: cleanLine(edit.name) });
  const d: Dialog = openDialog(doc, env.host, { title, label: title, sheet: env.sheet, onClose: () => { if (saving) return; closed = true; stopMenu?.(); stopBonus(); d.close(); } });   // no close while the write runs, so a refusal stays visible and the set is not lost with the page
  let closed = false;
  let stopMenu: (() => void) | null = null;
  let saving = false;
  let atLimit = false;
  const picks = new Map<number, number>(edit === null ? [] : Object.entries(edit.slots).map(([s, id]): [number, number] => [Number(s), id]));
  const lists = new Map<number, ItemRow[]>();
  const bad = new Set<number>();

  // messages above the fields: the limit and the empty hint (status), the full store and the closed store (alert)
  const notes = el(doc, 'div');
  const say = (tone: 'warn' | 'bad', role: 'status' | 'alert', text: string, action?: string): void => {
    const act = action === undefined || ui.backup === undefined ? null : button(doc, action, { sm: true, on: () => { ui.backup?.(); } });
    replace(notes, [el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': tone, role } }, el(doc, 'p', { text }), act === null ? null : el(doc, 'div', { cls: 'fm-acts' }, act))]);
  };
  const noteOff = (): void => { replace(notes, []); };
  const storeDown = (): void => { say('bad', 'alert', t('fm.lb.20')); };

  const nameInput = el(doc, 'input', { attrs: { type: 'text', spellcheck: false, 'aria-label': t('fm.imp.b.name') } });
  nameInput.value = edit?.name ?? '';
  const nameErr = el(doc, 'span', { cls: 'fm-err', attrs: { role: 'alert' } });
  const nameField = el(doc, 'div', { cls: 'fm-field' }, el(doc, 'label', { text: t('fm.imp.b.name') }), nameInput);
  // The default name: the store list (kept once it arrives), a name wanted by Start from, and whether the user (not this code) wrote the field.
  let listed: ImplantSet[] | null = null;
  let wanted: string | null = null;
  let auto = nameInput.value;
  let defaultName: string | null = null;
  let seq = 0;
  const typed = (): boolean => nameInput.value !== auto;
  /** `base` as a set name: NFC, at most MAX_NAME code points, "{base} {n}" when taken (the base is cut to leave room for the suffix). */
  const freeName = (base: string, all: readonly ImplantSet[]): string => {
    const used = new Set(all.map((x) => clean(x.name).toLowerCase()));
    const b = [...clean(base)].slice(0, MAX_NAME).join('').trimEnd();
    if (!used.has(b.toLowerCase())) return b;
    for (let n = 2; ; n++) {
      const suffix = ` ${n}`;
      const c = `${[...b].slice(0, MAX_NAME - [...suffix].length).join('').trimEnd()}${suffix}`;
      if (!used.has(c.toLowerCase())) return c;
    }
  };
  /** Puts the wanted name in the field once the store list is known, and only while the user has not typed. */
  const placeWanted = (): void => {
    if (edit !== null || closed || wanted === null || listed === null || typed()) return;
    const name = freeName(wanted, listed);
    if (name === '') return;
    nameInput.value = name; auto = name; nameBad(null);
  };
  const nameBad = (text: string | null): void => {
    nameField.classList.toggle('is-bad', text !== null);
    setAttrs(nameInput, { 'aria-invalid': text === null ? undefined : true });
    if (text === null) nameErr.remove(); else { nameErr.textContent = text; nameField.appendChild(nameErr); }
  };

  const rows = SLOTS.map((slot) => {
    const sel = el(doc, 'select', { attrs: { 'aria-label': t('fm.imp.b.slot', { n: slot }) } });
    const err = el(doc, 'span', { cls: 'fm-err', attrs: { role: 'alert' } });
    const field = el(doc, 'div', { cls: ['fm-field', 'fm-impslot'] }, el(doc, 'label', { text: t('fm.imp.b.slot', { n: slot }) }), sel);
    sel.addEventListener('change', () => {
      const v = sel.value === '' ? null : Number(sel.value);
      if (v === null) picks.delete(slot); else picks.set(slot, v);
      flag(slot);
      noteOffIf('empty');
      askBonus();
    });
    return { slot, sel, err, field, lines: [] as HTMLElement[] };
  });
  let noteKind: string | null = null;
  const noteOffIf = (kind: string): void => { if (noteKind === kind) { noteKind = null; noteOff(); } };

  /** The options of one slot: Empty, the engine's list, and the saved pick when the engine does not list it. */
  const fill = (slot: number): void => {
    const row = rows[slot - 1]!;
    const list = lists.get(slot) ?? [];
    const pick = picks.get(slot);
    const opts = [el(doc, 'option', { attrs: { value: '' }, text: t('fm.imp.b.empty') }),
      ...list.map((r) => el(doc, 'option', { attrs: { value: r.typeId }, text: cleanLine(r.name) }))];
    if (pick !== undefined && !list.some((r) => r.typeId === pick)) opts.push(el(doc, 'option', { attrs: { value: pick }, text: String(pick) }));
    replace(row.sel, opts);
    row.sel.value = pick === undefined ? '' : String(pick);
  };
  /** A pick the engine does not list is bad (only once the slot's list has arrived). */
  const flag = (slot: number, forced?: boolean): boolean => {
    const row = rows[slot - 1]!;
    const pick = picks.get(slot);
    const isBad = forced ?? (pick !== undefined && lists.has(slot) && !lists.get(slot)!.some((r) => r.typeId === pick));
    row.field.classList.toggle('is-bad', isBad);
    setAttrs(row.sel, { 'aria-invalid': isBad ? true : undefined });
    if (isBad) { row.err.textContent = t('fm.imp.b.e.slot', { n: slot }); row.field.appendChild(row.err); bad.add(slot); } else { row.err.remove(); bad.delete(slot); }
    return isBad;
  };
  for (const slot of SLOTS) fill(slot);

  // ---- what the picks give: a second line under each picker and the Whole set block (one call for all picks, 150 ms after a change, no live region) ---------------------------------
  const bonuses = ui.bonuses;
  const timers = ui.clock ?? globalTimers;
  let bonusTimer: number | undefined;
  let bonusSeq = 0;
  let bonusState: 'none' | 'loading' | 'failed' | 'ok' = 'none';
  let shown: Map<number, string[]> | null = null;                         // the lines of the last answer, by type id (kept dimmed while the next one loads)
  let shownSum: SumLine[] = [];
  const sumHost = el(doc, 'div');
  function stopBonus(): void { timers.clearTimeout(bonusTimer); bonusTimer = undefined; bonusSeq++; }
  /** Draws the second lines and the Whole set block from the state. */
  function paintBonus(): void {
    if (bonuses === undefined) return;
    for (const row of rows) {
      for (const l of row.lines) l.remove();
      const pick = picks.get(row.slot);
      const lines = pick === undefined || bonusState === 'failed' || bad.has(row.slot) ? undefined : shown?.get(pick);
      row.lines = (lines ?? []).map((text) => el(doc, 'span', { cls: 'fm-impb', attrs: { dir: 'auto' }, text }));
      for (const l of row.lines) row.field.insertBefore(l, row.err.parentNode === row.field ? row.err : null);
      row.field.classList.toggle('is-busy', bonusState === 'loading' && row.lines.length > 0);
    }
    if (picks.size === 0) { replace(sumHost, []); return; }
    const state = bonusState === 'loading' || bonusState === 'none' ? waitLine(doc) : bonusState === 'failed' ? errLine(doc)
      : null;
    replace(sumHost, [sumBlock(doc, t('fm.imp.sum.title'), state !== null ? [state] : shownSum.length === 0 ? [el(doc, 'p', { text: t('fm.imp.sum.none') })] : shownSum.map((l) => sumLine(doc, l)))]);
  }
  /** The picks changed: the old lines are dimmed at once and one call runs 150 ms after the last change. */
  function askBonus(): void {
    if (bonuses === undefined || closed) return;
    stopBonus();
    if (picks.size === 0) { bonusState = 'none'; shown = null; shownSum = []; paintBonus(); return; }
    bonusState = 'loading'; paintBonus();
    const my = bonusSeq;
    const entries = [...picks];
    bonusTimer = timers.setTimeout(() => {
      bonusTimer = undefined;
      bonuses.get(entries.map(([, id]) => id), { slots: entries.map(([slot]) => slot) }).then((r: ImplantBonusesResult) => {
        if (closed || my !== bonusSeq) return;
        shown = new Map(entriesOf({ ...r, unknown: [] }).map((e) => [e.typeId, e.lines]));
        shownSum = wholeSetLines(r);
        bonusState = 'ok'; paintBonus();
      }, () => {
        if (closed || my !== bonusSeq) return;
        shown = null; shownSum = []; bonusState = 'failed'; paintBonus();
      });
    }, BUILDER_MS);
  }

  // ---- Start from… --------------------------------------------------------------------------------------------------------------------------------------
  const startBtn = button(doc, t('fm.imp.b.from'), { sm: true, on: () => { void openStart(); } });
  setAttrs(startBtn, { 'aria-haspopup': 'menu', 'aria-expanded': false });
  async function openStart(): Promise<void> {
    if (stopMenu !== null) { stopMenu(); return; }
    const found = ui.sources === undefined ? [] : await ui.sources().catch((): StartSource[] => []);
    if (closed) return;
    const by = (g: StartSource['group']): MenuEntry[] => found.filter((s) => s.group === g).map((s) => ({ label: s.label, run: () => { void copyFrom(s); } }));
    stopMenu = popMenu(env, startBtn, t('fm.imp.b.from.menu'), [[...by('clone'), ...by('fit')], by('set')], () => { stopMenu = null; });
  }
  /** Copies the ids into the rows (every row is replaced). An id without a known slot is asked from the engine; one the engine does not know has no slot and is left out. */
  async function copyFrom(s: StartSource): Promise<void> {
    const my = ++seq;
    const slotless = s.picks.filter((p) => p.slot === undefined).map((p) => p.typeId);
    const info = slotless.length === 0 ? new Map<number, { implantSlot: number | null }>() : await ui.engine.itemInfo(slotless).catch(() => new Map<number, { implantSlot: number | null }>());
    if (closed || my !== seq) return;
    picks.clear();
    for (const p of s.picks) {
      const slot = p.slot ?? info.get(p.typeId)?.implantSlot ?? null;
      if (slot !== null && slot >= SLOT_MIN && slot <= SLOT_MAX && !picks.has(slot)) picks.set(slot, p.typeId);
    }
    for (const slot of SLOTS) { fill(slot); flag(slot); }
    noteOffIf('empty');
    askBonus();
    if (edit === null) {
      wanted = s.name !== undefined && clean(s.name) !== '' ? s.name : null;
      if (!typed() && listed !== null) {
        if (wanted !== null) placeWanted();
        else if (defaultName !== null) { nameInput.value = defaultName; auto = defaultName; nameBad(null); }
      }
    }
    startBtn.focus();
  }

  // ---- save ---------------------------------------------------------------------------------------------------------------------------------------------
  const save = button(doc, t('fm.imp.b.save'), { pri: true, on: () => { void doSave(); } });
  const cancel = button(doc, t('fm.lb.23.act.cancel'), { on: () => { if (saving) return; closed = true; stopMenu?.(); stopBonus(); d.close(); } });
  d.foot.append(cancel, save);
  const nameOf = (): string => [...nameInput.value.normalize('NFC')].slice(0, MAX_NAME).join('');
  const fail = (code: SetErrorCode | 'store'): void => {
    switch (code) {
      case 'nameRequired': case 'nameTooLong': nameBad(t('fm.imp.b.e.name')); nameInput.focus(); break;
      case 'nameTaken': nameBad(t('fm.imp.b.e.taken')); nameInput.focus(); break;
      case 'limit': atLimit = true; setAttrs(save, { 'aria-disabled': true }); noteKind = 'limit'; say('warn', 'status', t('fm.imp.b.e.limit')); break;
      case 'empty': noteKind = 'empty'; say('warn', 'status', t('fm.imp.b.e.empty')); break;
      case 'notFound': atLimit = true; setAttrs(save, { 'aria-disabled': true }); say('warn', 'status', t('fm.imp.my.gone')); gone?.(); break;      // the set was deleted elsewhere: My sets draws again
      case 'store': storeDown(); break;
      default: say('warn', 'status', t('fm.imp.b.e.pick'));                // a pick the store refuses (unreachable from the pickers)
    }
  };
  async function doSave(): Promise<void> {
    if (saving || atLimit) return;
    nameBad(null);
    const firstBad = SLOTS.find((s) => flag(s));
    if (firstBad !== undefined) { rows[firstBad - 1]!.sel.focus(); return; }
    const api = ui.sets();
    if (api === null) { storeDown(); return; }
    saving = true;
    try {
      const draft = { name: nameOf(), slots: [...picks].map(([s, id]): [number, number] => [s, id]) };
      const r = edit === null ? await api.create(draft) : await api.update(edit.id, draft);
      if (closed) return;
      if (!r.ok) { fail(r.error); return; }
      closed = true; stopMenu?.(); stopBonus();
      d.close();
      saved?.(r.set);
    } catch (e) {
      if (closed) return;
      const full = errCode(e) === 'full' ? ui.full?.() ?? null : null;
      if (full !== null) say('bad', 'alert', full.text, full.action); else storeDown();
    } finally { saving = false; }
  }
  // The limit is 50 characters of the NFC name (code points). The maxlength attribute counts UTF-16 units, so it is enforced here.
  // One cut, not a loop: a large paste is cut to a safe length first (NFC never makes a text longer than 3 times its code points), then once to the limit.
  const cap = (raw: string): string => [...raw.slice(0, MAX_NAME * 8).normalize('NFC')].slice(0, MAX_NAME).join('');
  nameInput.addEventListener('input', (e: Event) => {
    nameBad(null);
    if ((e as InputEvent).isComposing) return;                          // IME composition: the text is cut when it is committed
    const v = cap(nameInput.value); if (v !== nameInput.value) nameInput.value = v;
  });
  nameInput.addEventListener('compositionend', () => { const v = cap(nameInput.value); if (v !== nameInput.value) nameInput.value = v; });
  nameInput.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); void doSave(); } });

  d.body.append(notes, nameField, el(doc, 'div', { cls: 'fm-acts' }, startBtn), ...rows.map((r) => r.field), sumHost);
  nameInput.focus();
  askBonus();                                                            // an edit opens with its picks: their lines are read

  // ---- what the dialog needs from outside: the store (default name, limit) and the engine's lists ------------------------------------------------------------
  const api0 = ui.sets();
  if (api0 === null) storeDown();
  else void api0.list().then((all) => {
    if (closed) return;
    listed = all;
    if (edit === null) {
      const used = new Set(all.map((s) => s.name.toLowerCase()));
      let n = all.length + 1;
      while (used.has(t('fm.imp.b.default', { n }).toLowerCase())) n++;
      defaultName = t('fm.imp.b.default', { n });
      if (wanted !== null) placeWanted();
      else if (nameInput.value === '') { nameInput.value = defaultName; auto = defaultName; }
      if (all.length >= MAX_SETS) fail('limit');
    }
  }, () => { if (!closed) storeDown(); });
  for (const slot of SLOTS) {
    void slotList(ui.engine, slot).then((list) => {
      if (closed) return;
      lists.set(slot, list); fill(slot); flag(slot); paintBonus();
    }, () => undefined);                           // the engine is down: the pickers keep Empty and the saved pick; the engine's own states say why
  }
  return { ...d, close: () => { closed = true; stopMenu?.(); stopBonus(); d.close(); } };      // closed from outside (destroy): the bonus timer and its answer stop too (Dialog.close() does not call onClose)
}

// ---- the delete question --------------------------------------------------------------------------------------------------------------------------------
export function confirmDelete(env: SetsEnv, set: ImplantSet, run: () => void): Dialog {
  const { doc } = env;
  const title = t('fm.imp.del.title', { name: cleanLine(set.name) });
  const d: Dialog = openDialog(doc, env.host, { title, label: title, role: 'alertdialog', sheet: env.sheet, onClose: () => { d.close(); } });
  d.body.append(el(doc, 'p', { cls: 'fm-hint', text: t('fm.imp.del.body') }));
  const cancel = button(doc, t('fm.lb.23.act.cancel'), { on: () => { d.close(); } });
  d.foot.append(cancel, button(doc, t('fm.imp.my.delete'), { bad: true, on: () => { d.close(); run(); } }));
  cancel.focus();                                                         // the focus stands in the question: Escape and Tab are its own, not My sets'
  return d;
}

// ---- My sets ------------------------------------------------------------------------------------------------------------------------------------------------
export function openMySets(env: SetsEnv): Dialog {
  const { doc, ui, choice } = env;
  const d: Dialog = openDialog(doc, env.host, { title: t('fm.imp.my.title'), label: t('fm.imp.my.title'), sheet: env.sheet, onClose: () => { done(); } });
  const done = (): void => { off(); d.close(); };
  let rowsOf: Array<{ set: ImplantSet; use: HTMLElement; edit: HTMLElement; del: HTMLElement; li: HTMLElement; show: HTMLElement | null; pane: HTMLElement | null; seq: number }> = [];
  const opened = new Set<string>();                                    // the sets whose implants are open: they survive load()
  const bonuses = ui.bonuses;
  const off = choice.onChanged(() => { for (const r of rowsOf) setAttrs(r.use, { 'aria-pressed': isChosen(choice, r.set) }); });
  const down = (): HTMLElement => el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': 'bad', role: 'alert' } }, el(doc, 'p', { text: t('fm.lb.20') }));

  const subOf = (s: ImplantSet): string => {
    const slots = Object.keys(s.slots).map(Number);
    const n = slots.length;
    return t(plural(n, { one: 'fm.imp.my.row.one', other: 'fm.imp.my.row' }) as 'fm.imp.my.row', { n, a: Math.min(...slots), b: Math.max(...slots) });
  };
  /** The disclosure of one row: the arrow, aria-expanded, and the pane (read when it opens; closing and opening again reads again; no Retry button). */
  function drawOpen(r: { set: ImplantSet; show: HTMLElement | null; pane: HTMLElement | null; seq: number; li: HTMLElement | null }, arrow: HTMLElement): void {
    const on = opened.has(r.set.id);
    r.seq++;
    replace(arrow, [on ? ' ▾' : ' ▸']);
    setAttrs(r.show!, { 'aria-expanded': on });
    if (!on || bonuses === undefined) { r.pane?.remove(); r.pane = null; return; }
    const pane = r.pane ?? el(doc, 'div', { cls: 'fm-imppane' });
    r.pane = pane;
    if (r.li !== null && pane.parentNode !== r.li) r.li.appendChild(pane);
    fillPane(pane, [waitLine(doc)], false);
    const my = r.seq;
    const picks = Object.entries(r.set.slots).map(([s, id]): [number, number] => [Number(s), id]).sort((a, b) => a[0] - b[0]);
    void bonuses.get(picks.map(([, id]) => id), { slots: picks.map(([slot]) => slot) }).then((a) => {
      if (my !== r.seq) return;
      fillPane(pane, [implantList(doc, entriesOf(a), { lines: true }), wholeSet(doc, a)], false);
    }, () => { if (my === r.seq) fillPane(pane, [errLine(doc)], false); });
  }
  /** Draws the list again; `focus` names the button that gets the focus afterwards ("use:<id>", "edit:<id>"), else the first control. */
  async function load(focus?: string): Promise<void> {
    const api = ui.sets();
    let all: ImplantSet[];
    try { all = api === null ? [] : await api.list(); } catch { replace(d.body, [down()]); d.settle(); return; }
    if (api === null) { replace(d.body, [down()]); d.settle(); return; }
    rowsOf = all.map((set) => {
      const name = cleanLine(set.name);
      const use = button(doc, t('fm.imp.my.use'), { sm: true, on: () => {
        if (isChosen(choice, set)) choice.reset(); else choice.choose(customChoice(set));
        setAttrs(use, { 'aria-pressed': isChosen(choice, set) });
      } });
      setAttrs(use, { 'aria-pressed': isChosen(choice, set), 'aria-label': t('fm.imp.my.use.label', { name }) });
      const edit = button(doc, t('fm.imp.my.edit'), { sm: true, on: () => {
        openBuilder(env, set, (s) => { if (isChosen(choice, s)) choice.choose(customChoice(s)); void load(`edit:${s.id}`); }, () => { void load(); });
      } });
      setAttrs(edit, { 'aria-label': t('fm.imp.my.edit.label', { name }) });
      const del = button(doc, t('fm.imp.my.delete'), { sm: true, bad: true, on: () => {
        confirmDelete(env, set, () => { void (async () => {
          try { await ui.sets()?.remove(set.id); } catch { replace(d.body, [down()]); d.settle(); return; }
          if (isChosen(choice, set)) choice.reset();                      // the choice would otherwise go on with a set that is gone
          await load();
        })(); });
      } });
      setAttrs(del, { 'aria-label': t('fm.imp.my.delete.label', { name }) });
      // The disclosure: "Implants ▸" with aria-expanded only; the slot list and the Whole set stand inside the listitem, after .fm-acts.
      const row = { set, use, edit, del, li: null as unknown as HTMLElement, show: null as HTMLElement | null, pane: null as HTMLElement | null, seq: 0 };
      if (bonuses !== undefined) {
        const arrow = el(doc, 'span', { attrs: { 'aria-hidden': true } });
        const show = el(doc, 'button', { cls: ['fm-btn', 'is-sm'], attrs: { type: 'button', 'aria-expanded': false, 'aria-label': t('fm.imp.my.show.label', { name }) } }, t('fm.imp.my.show'), arrow);
        show.addEventListener('click', () => { if (opened.has(set.id)) opened.delete(set.id); else opened.add(set.id); drawOpen(row, arrow); });
        row.show = show;
        drawOpen(row, arrow);
      }
      row.li = el(doc, 'div', { cls: 'fm-srr', attrs: { role: 'listitem' } },
        el(doc, 'span', { cls: 'fm-nm', attrs: { dir: 'auto' } }, cleanLine(set.name), el(doc, 'span', { cls: 'fm-sub', text: subOf(set) })),
        el(doc, 'span', { cls: 'fm-acts' }, row.show, use, edit, del), row.pane);
      return row;
    });
    const list = el(doc, 'div', { cls: 'fm-sr', attrs: { role: 'list', 'aria-label': t('fm.imp.my.title') } }, ...rowsOf.map((r) => r.li));
    replace(d.body, rowsOf.length === 0 ? [el(doc, 'div', { cls: 'fm-empty' }, el(doc, 'p', { text: t('fm.imp.my.empty') }))] : [list]);
    // A builder (or another dialog) opened over My sets keeps the focus: this refresh changes the list only.
    const at = doc.activeElement;
    const over = at !== null && at.closest('.fm-dlg') !== null && !d.body.closest('.fm-dlg')!.contains(at);
    if (over) return;
    const [kind, id] = (focus ?? '').split(':');
    const target = rowsOf.find((r) => r.set.id === id);
    if (target !== undefined && (kind === 'edit' || kind === 'use')) (kind === 'edit' ? target.edit : target.use).focus();
    else if (rowsOf.length === 0 && !d.foot.contains(doc.activeElement)) newBtn.focus();     // an empty list puts the focus on New set…, inside the dialog
    else d.settle();
  }
  const newBtn = button(doc, t('fm.imp.m.new'), { on: () => { openBuilder(env, null, () => { void load(); }); } });
  d.foot.append(
    newBtn,
    button(doc, t('fm.ed.21.act.close'), { pri: true, on: () => { done(); } }));
  void load();
  return { ...d, close: done };                                        // a kept dialog closed from outside (destroy) must drop the choice listener too
}
