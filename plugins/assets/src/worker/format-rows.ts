// The `render` part of the QueryRunner: turns rows of the sorted order into the display rows of the grid. Pure: no I/O, no DOM.
// Every text comes from logic/format.ts and strings.ts, so a cell and a status line never disagree. The grid writes these strings as text only.
//
//   cells[i]   the text of column w.cols[i]
//   labels[i]  the accessible name where it differs from the text: a value cell (`151.6 M ISK, stale`), the hidden text after an owner with `!`
//   titles[i]  the tooltip: the full figure of a value cell, the note of an owner with `!`
//   state      the price state of the row (`fresh`, `stale`, `estimated`, `custom`, `missing`, `pending`)
import { fmtInt, fmtIsk, fmtIskFull, fmtVolume, inSentence } from '../logic/format.js';
import { BLUEPRINT_CATEGORY, picVariant } from '../logic/pictures.js';
import { S06, S38 } from '../strings.js';
import { BIT_ATTENTION, BIT_COPY, BIT_SINGLETON, type ColumnSet } from './columns.js';
import type { EngineEnv } from './engine.js';
import { PRICE_STATES, type RowOut, type WindowMsg } from './protocol.js';

/** Flag labels that add nothing to a container path after its first step (items inside a container carry them). */
const PLAIN_FLAGS: ReadonlySet<string> = new Set(['Hangar', 'Unlocked', 'Locked', 'Auto fit']);
/** Most steps up a container chain (the column set holds depth up to 18; a cycle ends here). */
const MAX_CHAIN = 32;

/** The grid rows for `order[w.start .. w.start + w.count)`; the arrays of a row have one entry per column of `w.cols`. */
export function renderRows(cols: ColumnSet, order: Int32Array, w: WindowMsg, env: EngineEnv): RowOut[] {
  const out: RowOut[] = [];
  const end = Math.min(order.length, w.start + w.count);
  for (let i = w.start; i < end; i++) {
    const row = order[i]!;
    if (row < 0 || row >= cols.length) continue;
    const labels: (string | null)[] = [], titles: (string | null)[] = [], cells: string[] = [];
    const state = stateOf(cols, row);
    for (const id of w.cols) {
      const c = cell(cols, row, id, state, env);
      cells.push(c.text); labels.push(c.label ?? null); titles.push(c.title ?? null);
    }
    out.push({ row, itemId: cols.itemId[row]!, typeId: cols.typeId[row]!, variant: variantOf(cols, row), cells, labels, titles, state });
  }
  return out;
}

/** The picture of a row: a copy shows the copy's, an original blueprint the original's, everything else the item's own. */
export function variantOf(cols: ColumnSet, row: number): import('../logic/pictures.js').PicVariant {
  const t = cols.types.get(cols.typeId[row]!);
  return picVariant(t?.categoryId ?? (t?.category === 'Blueprint' ? BLUEPRINT_CATEGORY : null), (cols.bits[row]! & BIT_COPY) !== 0);
}

interface Cell { text: string; label?: string; title?: string }
const plain = (text: string): Cell => ({ text });
/** A text the cell can clip: the full text is its title; a missing value has none. */
const tip = (text: string): Cell => (text === S06.cell.none ? { text } : { text, title: text });
const orNone = (s: string | null | undefined): string => (s === null || s === undefined || s === '' ? S06.cell.none : s);

function stateOf(cols: ColumnSet, row: number): string {
  const s = PRICE_STATES[cols.priceState[row]!] ?? '';
  return s === '' ? 'pending' : s; // 0 = not priced yet
}

function cell(cols: ColumnSet, row: number, id: string, state: string, env: EngineEnv): Cell {
  switch (id) {
    case 'name': return plain(itemName(cols, row, env));
    case 'quantity': return plain(fmtInt(cols.quantity[row]!));
    case 'value': return tipped(money(cols.value[row]!, state), cols, row, env, state);
    case 'price': { const q = cols.quantity[row]!; return tipped(money(q > 0 ? cols.value[row]! / q : NaN, state), cols, row, env, state); }
    case 'place': return tip(placeLabel(cols, row));
    case 'container': return tip(containerPath(cols, row, env));
    case 'owner': return owner(cols, row, env);
    case 'volume': return plain(volume(cols, row, env));
    case 'group': return plain(orNone(cols.types.get(cols.typeId[row]!)?.group));
    case 'category': return plain(orNone(cols.types.get(cols.typeId[row]!)?.category));
    case 'system': { const s = cols.roots[cols.root[row]!]?.systemId; return plain(orNone(s === null || s === undefined ? null : env.universe?.system(s)?.name)); }
    case 'region': { const r = cols.roots[cols.root[row]!]?.regionId; return plain(orNone(r === null || r === undefined ? null : env.universe?.regionName(r))); }
    case 'flag': return plain(flagText(cols, row));
    case 'single': return plain((cols.bits[row]! & BIT_SINGLETON) !== 0 ? S06.cell.yes : S06.cell.none);
    case 'copy': return plain((cols.bits[row]! & BIT_COPY) !== 0 ? S06.cell.yes : S06.cell.none);
    case 'itemId': return plain(String(cols.itemId[row]));
    default: return plain('');
  }
}

/** The type name, or `<type> "<name>"` for a named item. */
function itemName(cols: ColumnSet, row: number, env: EngineEnv): string {
  const id = cols.typeId[row]!;
  const base = cols.types.get(id)?.name ?? env.types?.typeName(id) ?? `Unknown type ${id}`;
  const custom = cols.names.get(row);
  return custom ? `${base} "${custom}"` : base;
}

function placeLabel(cols: ColumnSet, row: number): string {
  const root = cols.roots[cols.root[row]!];
  if (!root) return S06.cell.none;
  return root.label !== '' ? root.label : S06.cell.unknownPlace(root.id);
}

/** The flag table holds display labels already (columns.ts labels the ESI names when a chunk arrives), the same text the tree and the search use. */
function flagText(cols: ColumnSet, row: number): string {
  const label = cols.flags[cols.flag[row]!]?.label ?? '';
  return label === '' ? S06.cell.none : label;
}

/**
 * The path inside the place: the flag of the outermost item, each container as `<type> "<name>"`, then the flag of the item itself
 * (`Ship hangar › Mammoth "Hauler 1" › Cargo`). A plain flag (`Hangar`, `Unlocked`) is left out after the first step.
 */
export function containerPath(cols: ColumnSet, row: number, env: EngineEnv): string {
  const chain: number[] = [];
  for (let p = cols.parent[row]!, n = 0; p >= 0 && n < MAX_CHAIN; p = cols.parent[p]!, n++) chain.push(p);
  chain.reverse();
  chain.push(row);
  const steps: string[] = [];
  chain.forEach((r, i) => {
    const f = flagText(cols, r);
    if (i === 0 || !PLAIN_FLAGS.has(f)) steps.push(f);
    // a corporation's office item is the step `Office` already (`Office › Division 3`); its own name adds nothing
    if (r !== row && cols.flags[cols.flag[r]!]?.office !== true) steps.push(itemName(cols, r, env));
  });
  return steps.join(S06.cell.pathSep);
}

function owner(cols: ColumnSet, row: number, env: EngineEnv): Cell {
  const h = cols.holders.get(cols.holder[row]!);
  const name = h?.name ?? S06.cell.none;
  if (!h || h.dataAsOf === null || !(h.attention || (cols.bits[row]! & BIT_ATTENTION) !== 0)) return plain(name);
  const since = inSentence(h.dataAsOf, { basis: env.timeBasis, now: env.now, timeZone: env.timeZone });
  return { text: name, label: S38.ownerHidden(since), title: S38.ownerNote(since) };
}

/** Packaged volume for stacks when the type has one; formatted by `fmtVolume` (the board shows `0.01 m³`). */
function volume(cols: ColumnSet, row: number, env: EngineEnv): string {
  const t = cols.types.get(cols.typeId[row]!);
  const single = (cols.bits[row]! & BIT_SINGLETON) !== 0;
  const unit = env.types?.unitVolume(cols.typeId[row]!, single) ?? (t ? (single ? t.volume : (t.packaged ?? t.volume)) : null);
  if (unit === null || unit === undefined) return S06.cell.none;
  const v = unit * cols.quantity[row]!;
  return fmtVolume(v);
}

/** Under a hub basis the tooltip of a priced cell names the reason first (`Jita best sell, 12 min old.`), then the full figure on its own line. */
function tipped(c: Cell, cols: ColumnSet, row: number, env: EngineEnv, state: string): Cell {
  if (!env.hubTip || state === 'pending' || state === 'custom') return c;
  const tip = env.hubTip(cols.typeId[row]!, (cols.bits[row]! & BIT_COPY) !== 0, cols.quantity[row]!);
  return tip === null ? c : { ...c, title: c.title === undefined ? tip : `${tip}\n${c.title}` };
}

/** A value or price cell with its price-state mark: `~` before an estimate; the accessible name carries the state; the tooltip is the full figure. */
function money(amount: number, state: string): Cell {
  if (state === 'pending') return { text: '', label: S06.cell.waiting };
  if (state === 'missing' || !Number.isFinite(amount)) return { text: S06.cell.none, label: S06.cell.noPrice };
  const short = fmtIsk(amount);
  const suffix = (S06.cell.labelSuffix as Record<string, string>)[state] ?? '';
  return { text: state === 'estimated' ? `~${short}` : short, label: `${short} ISK${suffix}`, title: fmtIskFull(amount) };
}
