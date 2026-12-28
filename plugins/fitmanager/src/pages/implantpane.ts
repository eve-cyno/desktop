// The markup of the implant bonus views, shared by the Implants menu (clone pane), the set search (detail pane), My sets, the set builder and the rail popover
// (board-implant-sets-2026-11-10: .fm-imppane, .fm-implist, .fm-impsum, .fm-impwait). Builders only: what to ask the engine and when is the caller's.
// The texts of a bonus come from logic/implantbonus.ts; the names are SDE data and pass through cleanLine. Nothing here keeps a clone, an implant or an answer.
import type { ImplantBonusesResult } from '../engine/types.js';
import { bonusText, factorText, firstTargetRank, targetLabel, totalText, type SumLine } from '../logic/implantbonus.js';
import { t } from '../logic/strings.js';
import { el, type Kid } from './dom.js';
import { cleanLine } from './sanitize.js';

export const CLASSES: readonly string[] = [
  'fm-imppane', 'fm-imppane-h', 'fm-implist', 'fm-impk', 'fm-impn', 'fm-impb', 'fm-impsum', 'fm-impsum-h', 'fm-impwait', 'fm-spin', 'fm-err', 'fm-acts',
];
export const ATTRS: Readonly<Record<string, readonly string[]>> = { 'role': ['status'], 'aria-live': [], 'aria-busy': [], 'aria-hidden': [], 'dir': ['auto'] };

/** The timers a view uses to delay a call (the pattern of browser-view.ts: injected, so a test moves time). */
export interface Timers { setTimeout(fn: () => void, ms: number): number; clearTimeout(handle: number | undefined): void }
export const globalTimers: Timers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms) as unknown as number,
  clearTimeout: (id) => { if (id !== undefined) globalThis.clearTimeout(id); },
};

/** The announce delay of a pane after the active row changes. */
export const ANNOUNCE_MS = 300;
/** The call delay of the builder after a pick change. */
export const BUILDER_MS = 150;

/** One implant of a list: its slot (null when not known), its name and the lines under it (bonus texts, or one state text). */
export interface PaneEntry { typeId: number; slot: number | null; name: string; lines: string[] }

/**
 * The entries of an answer: the engine's rows (a row it does not model reads "Not in the engine's data.", a modelled one with no row "No bonus listed."), then the ids it does not know
 * ("Implant {id}", the same text). Slot order, an unknown slot last. `slotOf` gives a slot to an id the answer has none for.
 */
export function entriesOf(r: ImplantBonusesResult, slotOf?: (id: number) => number | undefined): PaneEntry[] {
  const out: PaneEntry[] = r.items.map((i) => ({
    typeId: i.typeId, slot: i.slot ?? slotOf?.(i.typeId) ?? null, name: cleanLine(i.name),
    lines: !i.modelled ? [t('fm.imp.bonus.unmodelled')] : i.bonuses.length === 0 ? [t('fm.imp.bonus.none')] : i.bonuses.map(bonusText),
  }));
  for (const id of r.unknown) out.push({ typeId: id, slot: slotOf?.(id) ?? null, name: t('fm.imp.bonus.unknown', { id }), lines: [t('fm.imp.bonus.unmodelled')] });
  return out.map((e, i) => ({ e, i })).sort((a, b) => (a.e.slot ?? 99) - (b.e.slot ?? 99) || a.i - b.i).map((x) => x.e);
}

/** Attributes keep the engine's order; the lines of one attribute go by the rank of their first target kind (ship, pilot, group, skill), then by label. */
function orderTotals(totals: ImplantBonusesResult['totals']): ImplantBonusesResult['totals'] {
  const attrs: number[] = [];
  for (const x of totals) if (!attrs.includes(x.attributeId)) attrs.push(x.attributeId);
  return attrs.flatMap((a) => totals.map((x, i) => ({ x, i, r: firstTargetRank(x.targets ?? []), l: targetLabel(x.targets ?? []) })).filter((e) => e.x.attributeId === a)
    .sort((p, q) => p.r - q.r || (p.l < q.l ? -1 : p.l > q.l ? 1 : 0) || p.i - q.i).map((e) => e.x));
}
/** The lines of the Whole set block: the set factors first, then one total per attribute and target set (an attribute can have several); "These implants list no bonus." when there is none. */
export function wholeSetLines(r: ImplantBonusesResult): SumLine[] {
  return [
    ...r.sets.map((s): SumLine => ({ text: factorText(s), target: '' })),
    ...orderTotals(r.totals).map((tot): SumLine => ({ text: totalText(tot), target: targetLabel(tot.targets ?? []) })),
  ];
}
/** `p[dir=auto]`: the text, then (with a target) the muted suffix `span.fm-impk` " · Ship". */
export const sumLine = (doc: Document, l: SumLine): HTMLElement => el(doc, 'p', { attrs: { dir: 'auto' } }, l.text,
  ...(l.target === '' ? [] : [el(doc, 'span', { cls: 'fm-impk', text: ` ${t('fm.imp.sum.target', { target: l.target })}` })]));

/** `ul.fm-implist`: one li per entry, "Slot n", the name and (with `lines`) one `.fm-impb` per bonus text, a sibling of the name so textContent does not run together. */
export function implantList(doc: Document, entries: readonly PaneEntry[], o: { lines: boolean }): HTMLElement {
  return el(doc, 'ul', { cls: 'fm-implist' }, ...entries.map((e) => el(doc, 'li', {},
    el(doc, 'span', { cls: 'fm-impk', text: e.slot === null ? '' : t('fm.imp.b.slot', { n: e.slot }) }),
    el(doc, 'span', { cls: 'fm-impn', attrs: { dir: 'auto' }, text: e.name }),
    ...(o.lines ? e.lines.map((l) => el(doc, 'span', { cls: 'fm-impb', attrs: { dir: 'auto' }, text: l })) : []))));
}

/** The Whole set block: its heading, then `kids`. */
export function sumBlock(doc: Document, heading: Kid, kids: readonly Kid[], role?: 'status'): HTMLElement {
  return el(doc, 'div', { cls: 'fm-impsum', attrs: { role } }, el(doc, 'p', { cls: 'fm-impsum-h' }, heading), ...kids);
}
/** The Whole set of an answer. */
export function wholeSet(doc: Document, r: ImplantBonusesResult): HTMLElement {
  const lines = wholeSetLines(r);
  return sumBlock(doc, t('fm.imp.sum.title'), lines.length === 0 ? [el(doc, 'p', { text: t('fm.imp.sum.none') })] : lines.map((l) => sumLine(doc, l)));
}

/** Loading: a spinner and text that is hidden from the reader, so only the answer or the failure is announced. */
export const waitLine = (doc: Document): HTMLElement => el(doc, 'p', { cls: 'fm-impwait', attrs: { 'aria-hidden': true } }, el(doc, 'span', { cls: 'fm-spin' }), t('fm.imp.bonus.loading'));
/** A failure or a state as text. */
export const errLine = (doc: Document, text: string = t('fm.imp.bonus.failed')): HTMLElement => el(doc, 'p', { cls: 'fm-err', text });
/** The first line of a pane: the name of the row. */
export const paneHead = (doc: Document, text: string): HTMLElement => el(doc, 'p', { cls: 'fm-imppane-h', attrs: { dir: 'auto' }, text });

/** The pane node: made once per open by its owner and kept; only its children change. `status`: the live region of the menu and the set search. */
export function makePane(doc: Document, o: { live: boolean }): HTMLElement {
  return el(doc, 'div', { cls: 'fm-imppane', attrs: o.live ? { role: 'status', 'aria-live': 'polite' } : {} });
}
/** Replaces the children of a pane; `busy` sets aria-busy (loading). */
export function fillPane(pane: HTMLElement, kids: readonly Kid[], busy: boolean): void {
  pane.textContent = '';
  for (const k of kids) if (k !== null && k !== undefined && k !== false) pane.appendChild(typeof k === 'string' ? pane.ownerDocument.createTextNode(k) : k);
  if (busy) pane.setAttribute('aria-busy', 'true'); else pane.removeAttribute('aria-busy');
}
