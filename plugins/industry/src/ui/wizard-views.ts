// The view switch of the wizard's Build or buy step and its Raw materials view.
// Markup, classes and data-t hooks are the board's (design/board-ind-docked-2026-12-23.html, frames 51 and 61 to 63); the CSS is in static/main.css.
// The renderers hold no decision state: stepBuild owns `view` and `s.dec`, and draws again when a chip is pressed.
// Recorded on purpose: a split type, a built node of which the user buys part (and which may hold stock), shows From stock "—" and
// Needed equal to the bought part only. The stock sits on a built node, not on a bought one, so the row speaks for what is bought; a plain Buy
// of a leaf shows Needed = From stock + To buy, and a type shared by several bought nodes sums their demands and their stock.
// Unpriced rows (frames 70 and 71): when every bought row is unpriced (undrawn on the board) no cost-total is shown and the "N materials have
// no price" note stays; with some priced rows the total is the sum of those, as the board draws it.
import { el, grp, icon, iskShort } from './dom.js';
import { itemThumb } from './item.js';
import type { IconLoader } from './item.js';
import { iskFull } from './prices.js';
import type { FNode } from './wizard-plan.js';

export const HOOKS = ['view-bar', 'build-view', 'view-chip', 'view-note', 'mat-count', 'mat-header', 'mat-row', 'mat-name', 'mat-need', 'mat-stock', 'mat-qty', 'mat-price', 'mat-total', 'cost-total', 'raw-note', 'stock-market', 'tree-list', 'tree-header', 'tree-row', 'row-toggle', 'row-below', 'row-need', 'decision', 'decision-off', 'tree-note', 'item', 'item-ico'];
export const CLASSES = ['in-lined', 'in-viewbar', 'in-seg', 'in-sub', 'in-sec', 'in-rows', 'in-cols', 'in-mt', 'in-mt-bb', 'in-head', 'in-row', 'in-row-main', 'in-num', 'in-mkt', 'in-tot', 'in-note', 'in-subline', 'in-tree', 'in-tr', 'in-tr-bb', 'in-it', 'in-ind', 'in-tg', 'in-tg-gap', 'in-cnt', 'in-item', 'in-name', 'in-ico', 'in-dim'];
export const STATES = ['ghost'];

export type View = 'stage' | 'tree' | 'raw';
const CHIPS: ReadonlyArray<readonly [View, string]> = [['stage', 'By stage'], ['tree', 'Tree'], ['raw', 'Raw materials']];

/** The switch (board frame 51): three chips, the pressed one marked, and the line that says the decisions are shared. `slot`: the busy slot, its last part. */
export function viewBar(view: View, pick: (v: View) => void, slot?: HTMLElement): HTMLElement {
  const bar = el('div', { cls: 'in-viewbar', t: 'view-bar' });
  const seg = el('span', { cls: 'in-seg', t: 'build-view' });
  for (const [id, label] of CHIPS) {
    const b = el('button', { t: 'view-chip', text: label });
    b.setAttribute('data-id', id);
    b.setAttribute('aria-pressed', id === view ? 'true' : 'false');
    b.addEventListener('click', () => { if (id !== view) pick(id); });
    seg.append(b);
  }
  bar.append(seg, el('span', { cls: 'in-sub', t: 'view-note', text: 'Same decisions in all three views.' }));
  if (slot !== undefined) bar.append(slot);
  return bar;
}

/** One bought material type: what the plan needs of it, what stock covers, what is left to buy and what that costs at the hub's sell. */
export interface RawRow {
  typeId: number; name: string;
  /** Units the plan needs: from stock plus to buy. */
  need: number; stock: number; qty: number;
  /** Hundredths of ISK. */
  line: bigint | null; unit: bigint | null;
  /** The market value of the stock used at the plan's price basis; null when it cannot be read. */
  bracket: bigint | null;
}
export interface RawList {
  rows: RawRow[];
  /** How many of the rows have no hub price (their line and unit are null; board frames 70 and 71). */
  unpriced: number;
  /** The sum of the priced lines: the table's own total-buy figure when none is unpriced. Null when no row is priced (nothing to total). */
  total: bigint | null;
}
export interface RawInput {
  /** The plan's merged-per-type buy list (`FPlan.buy`). */
  buy: ReadonlyArray<{ typeId: number; quantity: number }>;
  nodes: readonly FNode[];
  isGhost: (key: string) => boolean;
  name: (typeId: number) => string;
  /** The hub's sell price of `qty` units, hundredths of ISK; null when unpriced. */
  sell: (typeId: number, qty: number) => bigint | null;
  /** The market value of the stock the given nodes use, at the plan's price basis. */
  bracket: (nodes: readonly FNode[]) => bigint | null;
}

/** The rows of the Raw materials view, built from the same per-type merge and the same price call as the table's buy total. */
export function rawList(i: RawInput): RawList {
  const want = new Map<number, number>();
  for (const b of i.buy) want.set(b.typeId, (want.get(b.typeId) ?? 0) + b.quantity);
  const rows: RawRow[] = [];
  let unpriced = 0;
  let total = 0n, pricedRows = 0;
  for (const [typeId, qty] of want) {
    const sell = Number.isSafeInteger(qty) ? i.sell(typeId, qty) : null;
    // The stock a bought node of this type uses (at most its demand, as the table counts it).
    const nodes = i.nodes.filter((n) => n.typeId === typeId && n.activity === 0 && !i.isGhost(n.key));
    const stock = nodes.reduce((a, n) => a + Math.min(n.stock, n.demand), 0);
    rows.push({ typeId, name: i.name(typeId), need: stock + qty, stock, qty, line: sell, unit: sell === null ? null : (sell + BigInt(qty) / 2n) / BigInt(qty), bracket: stock > 0 ? i.bracket(nodes) : null });
    if (sell === null) unpriced++; else { total += sell; pricedRows++; }
  }
  // Priced rows first, line cost high to low; the rows without a price follow, by name (board frames 70 and 71).
  rows.sort((a, b) => {
    if ((a.line === null) !== (b.line === null)) return a.line === null ? 1 : -1;
    if (a.line !== null && b.line !== null && a.line !== b.line) return a.line > b.line ? -1 : 1;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
  return { rows, unpriced, total: pricedRows === 0 ? null : total };
}

const iskShortH = (h: bigint): string => iskShort(Number(h) / 100);
const whole = (h: bigint): string => grp(((h + 50n) / 100n).toString());

/** The Raw materials view (`state.blocked`: a blocked node is not in the list, so the total is incomplete; `state.reading`: prices still load, so no type is called unpriced yet) (board frames 61 to 63, and 70 to 73 for the no-price, partial-total and empty states): the section, the rows, the total and the note, as siblings (the board closes in-sec after the count). `bracketSide` names the price the stock's market value is read at: the plan's basis. */
export function rawView(list: RawList, icons: IconLoader, hub: string, bracketSide: 'sell' | 'buy' = 'sell', state: { blocked?: boolean; reading?: boolean } = {}): HTMLElement[] {
  const sec = el('div', { cls: 'in-sec' });
  const empty = list.rows.length === 0;
  sec.append(el('h3', { text: 'Raw materials' }), el('span', { cls: 'in-sub', t: 'mat-count', text: `${list.rows.length} leaf material${list.rows.length === 1 ? '' : 's'}${empty ? '' : `, at ${hub} sell`}` }));
  // Frame 72: stock covers everything, so the section is the heading, the count and the one line.
  if (empty) return [sec, el('p', { cls: 'in-note in-subline', t: 'raw-note', text: (state.blocked ? 'Blocked items are not planned. ' : '') + 'Nothing to buy: stock covers every material.' })];
  const rows = el('div', { cls: 'in-rows in-lined' });
  const head = el('div', { cls: 'in-cols in-mt in-mt-bb in-head', t: 'mat-header' });
  head.append(el('span', { text: 'Item' }));
  for (const h of ['Needed', 'From stock', 'To buy', 'Unit price', 'Line cost']) head.append(el('span', { cls: 'in-num', text: h }));
  rows.append(head);
  for (const r of list.rows) {
    const row = el('div', { cls: 'in-row', t: 'mat-row' });
    row.setAttribute('data-id', r.name);
    const main = el('div', { cls: 'in-cols in-mt in-mt-bb in-row-main' });
    const cell = (t: string, label: string, v: string): HTMLElement => { const c = el('span', { cls: 'in-num', t, text: v }); c.setAttribute('data-l', label); return c; };
    const stock = cell('mat-stock', 'From stock', r.stock > 0 ? grp(String(r.stock)) : '—');
    if (r.stock > 0 && r.bracket !== null) stock.append(el('span', { cls: 'in-mkt', t: 'stock-market', text: `(market ${iskShortH(r.bracket)})` }));
    // The board's item markup: the thumb and the name, no copy button.
    const item = el('span', { cls: 'in-item', t: 'item' });
    item.append(itemThumb(icons, r.typeId), el('span', { cls: 'in-name', t: 'mat-name', text: r.name }));
    main.append(item,
      cell('mat-need', 'Needed', grp(String(r.need))), stock, cell('mat-qty', 'To buy', grp(String(r.qty))),
      cell('mat-price', 'Unit price', r.unit === null ? '—' : iskFull(r.unit)), cell('mat-total', 'Line cost', r.line === null ? '—' : whole(r.line)));
    row.append(main);
    rows.append(row);
  }
  const out: HTMLElement[] = [sec, rows];
  if (list.total !== null) {
    const tot = el('div', { cls: 'in-tot', t: 'cost-total' });
    const b = el('b', { text: iskShortH(list.total) });
    b.setAttribute('title', `${iskFull(list.total)} ISK`);
    tot.append(el('span', { text: `Still to buy, at ${hub} sell` }), b);
    out.push(tot);
  }
  // Board revision 3: with blocked items and unpriced materials the lead is one sentence; the "no price" clause is held while prices read.
  const miss = list.unpriced === 0 || state.reading === true ? 0 : list.unpriced;
  const missText = `${miss} material${miss === 1 ? '' : 's'} ${miss === 1 ? 'has' : 'have'} no price`;
  const lead = state.blocked === true ? (miss > 0 ? `Blocked items are not planned and ${missText}; the total counts the rest. ` : 'Blocked items are not planned; the total counts the rest. ') : miss > 0 ? `${missText}; the total counts the rest. ` : '';
  out.push(el('p', { cls: 'in-note in-subline', t: 'raw-note', text: `${lead}Stock counts as 0 ISK in every cost and total; its market value at ${hub} ${bracketSide} is shown in brackets. Only what you buy is listed: the leaves of the tree. Built items and their inputs are not repeated here.` }));
  return out;
}

// ---- The Tree view (board frames 57 and 58) ----
/**
 * One row of the tree: the plan node, what its parent takes of it (the root: demand less stock), its path (a shared type has one per parent) and what hangs below.
 * `by` is the bought node above a ghost row (a row the plan does not build because that node is bought), null for a live row.
 */
export interface TreeNode { key: string; node: FNode; need: number; path: string; depth: number; kids: TreeNode[]; below: number; by: FNode | null }

/** The ghost rows: the all-build plan's edges (a bought node has none in the decided plan) and whether a node is bought. */
export interface TreeGhosts { all: ReadonlyMap<string, ReadonlyMap<number, bigint>>; bought: (key: string) => boolean }

/**
 * The edges are the plan's `takes` (a node's inputs and their quantities), not the recipe. A bought node takes nothing in the decided plan, so what hangs
 * below it is drawn from the all-build plan's edges (`ghosts.all`) as ghost rows, per row: a type shared with a built parent is live there and a ghost here.
 * A node nobody needed (demand 0) is not drawn. A needed node no needed node takes sits at the top level, in plan order.
 */
export function buildTree(nodes: readonly FNode[], takes: ReadonlyMap<string, ReadonlyMap<number, bigint>>, ghosts?: TreeGhosts): TreeNode[] {
  const needed = nodes.filter((n) => n.demand > 0);
  const byType = new Map<number, FNode>();
  for (const n of needed) if (!byType.has(n.typeId)) byType.set(n.typeId, n);
  const taken = new Set<number>();
  for (const n of needed) for (const t of (ghosts?.all.get(n.key) ?? takes.get(n.key))?.keys() ?? []) taken.add(t);
  const make = (n: FNode, need: number, parent: string, depth: number, seen: ReadonlySet<string>, by: FNode | null): TreeNode => {
    const path = `${parent}/${n.key}`;
    const kids: TreeNode[] = [];
    if (!seen.has(n.key)) {
      const next = new Set(seen).add(n.key);
      // A ghost row, and a bought node, draw their inputs from the all-build plan; the inputs are ghosts, named for the bought node above them.
      const below = by ?? (ghosts?.bought(n.key) === true ? n : null);
      for (const [t, q] of (below === null ? takes : ghosts?.all ?? takes).get(n.key) ?? []) {
        const k = byType.get(t);
        if (k !== undefined) kids.push(make(k, Number(q), path, depth + 1, next, below));
      }
    }
    return { key: n.key, node: n, need, path, depth, kids, below: kids.reduce((a, k) => a + 1 + k.below, 0), by };
  };
  return needed.filter((n) => !taken.has(n.typeId)).map((n) => make(n, Math.max(0, n.demand - n.stock), '', 0, new Set(), null));
}

/** The rows on screen: every row, minus what hangs below a collapsed path. */
export function visibleTree(roots: readonly TreeNode[], collapsed: ReadonlySet<string>): TreeNode[] {
  const out: TreeNode[] = [];
  const walk = (n: TreeNode): void => { out.push(n); if (!collapsed.has(n.path)) n.kids.forEach(walk); };
  roots.forEach(walk);
  return out;
}

const TREE_HEADS = ['Item', 'Need', 'Build cost', 'Buy S', 'Build time', 'Decision', 'Hint'];
const TREE_LABELS = ['Need', 'Build cost', 'Buy S', 'Build time', 'Decision', 'Hint'];

/** The list: its head and the rows. */
export function treeList(rows: readonly HTMLElement[]): HTMLElement {
  const list = el('div', { cls: 'in-rows in-tree in-lined', t: 'tree-list' });
  const head = el('div', { cls: 'in-cols in-tr in-tr-bb in-head', t: 'tree-header' });
  head.append(...TREE_HEADS.map((h, i) => el('span', { cls: i === 0 || i > 4 ? undefined : 'in-num', text: h })));
  list.append(head, ...rows);
  return list;
}

/** The line under the list (a sibling of it, as the board draws it). */
export function treeNote(): HTMLElement {
  return el('p', { cls: 'in-note in-subline', t: 'tree-note', text: 'A built item shows its inputs under it. The Build and Buy buttons are the same decisions as By stage. A raw material can only be bought.' });
}

/** One row (board frame 57). `cells` are Need, Build cost, Buy S, Build time, Decision and Hint, in that order; the row labels them for the narrow layout. */
/** A ghost row (`t.by` set; frame 64) has a dimmed name and a dimmed Need, and keeps its chevron when it has children (a ghost subtree collapses); `lines` are the p-lines after the main line (frames 66 and 67). */
export function treeRow(o: { t: TreeNode; name: string; icons: IconLoader; open: boolean; onToggle: () => void; cells: readonly HTMLElement[]; lines?: readonly HTMLElement[] }): HTMLElement {
  const { t } = o;
  const r = el('div', { cls: 'in-row', t: 'tree-row' });
  r.setAttribute('data-id', o.name);
  r.setAttribute('data-depth', String(t.depth));
  if (t.by !== null) r.setAttribute('data-s', 'ghost');
  const main = el('div', { cls: 'in-cols in-tr in-tr-bb in-row-main' });
  const it = el('span', { cls: 'in-it' });
  it.append(el('span', { cls: 'in-ind' }));
  if (t.kids.length > 0) {
    const tg = el('button', { cls: 'in-tg', t: 'row-toggle' });
    tg.setAttribute('data-id', o.name);
    tg.setAttribute('aria-expanded', String(o.open));
    tg.setAttribute('aria-label', `${o.open ? 'Collapse' : 'Expand'} ${o.name}`);
    tg.append(icon('chev', 'in-ico'));
    tg.addEventListener('click', (e) => { e.stopPropagation(); o.onToggle(); });
    it.append(tg);
  } else it.append(el('span', { cls: 'in-tg-gap' }));
  const item = el('span', { cls: 'in-item', t: 'item' });
  const name = el('span', { cls: t.by === null ? 'in-name' : 'in-name in-dim', text: o.name });
  name.setAttribute('title', o.name);
  item.append(itemThumb(o.icons, t.node.typeId), name);
  it.append(item);
  if (t.below > 0) {
    const c = el('span', { cls: 'in-cnt', t: 'row-below', text: `+${t.below}` });
    c.setAttribute('title', `${t.below} ${t.below === 1 ? 'node' : 'nodes'} below`);
    it.append(c);
  }
  const need = el('span', { cls: 'in-num', t: 'row-need', text: grp(String(t.need)) });
  if (t.by !== null) need.setAttribute('data-dim', '1');
  main.append(it, need, ...o.cells);
  [need, ...o.cells].forEach((c, i) => c.setAttribute('data-l', TREE_LABELS[i] ?? ''));
  r.append(main, ...o.lines ?? []);
  return r;
}
