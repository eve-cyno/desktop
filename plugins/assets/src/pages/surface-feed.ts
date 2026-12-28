// The host surfaces of Assets: the home tile (`tile.setSummary`) and the status item (`status.set`). The plugin supplies the texts; the host
// draws them (frames "Tile ..." and "Status item ..." of the shell design). Pure models first, then the feed that reads the latest value points and pushes.
//
// Tile: `<isk> ISK · <p> % priced` from the newest value point of every listed character (the lines the Worth tab has on; a line a point marks null adds nothing;
// coverage counts the Items rows while Items is on and the sell-order rows while Sell orders is on), `Synced <time> · <n> characters`, then one attention line:
// `<n> need re-authorising`, else `ESI not answering since <time>`. Severity `attention` when a character has needed attention for more than 1 h (the time of the
// failed try that found it, else its data time) or a sync has failed for more than 6 h (since its last good time); `normal` otherwise. Badge: the characters that need
// attention. "Needs attention" is the status line's rule (logic/statusline.ts needsAction): a row in `ok` is ok, whatever its `error_note` says (`skipped <s> of <n>`).
// Status item: `Assets: synced <time>`, `syncing <i> of <n>`, `<n> need attention`, `ESI not answering`, `sync paused`; tooltip and command `sync-now`. Times are the
// basis's, with ` UTC` in the UTC basis; the host shows no time tooltip.
// Both are pushed at most once a minute, or at once when the state changes (the kind of text, the severity, the badge, the basis).
import type { HostPort } from '../ports.js';
import type { Store } from '../store/store.js';
import { needsAction, notStopped, statusModel, type StatusInput } from '../logic/statusline.js';
import { coveragePercent } from '../logic/coverage.js';
import { fmtIsk, inSentence } from '../logic/format.js';
import { NULL_LINE_BIT, latestPointsQuery, pointFromRow, type ValuePointRow } from '../store/queries-worth.js';
import { LINES_KEY, normalizeWorthPrefs } from './worth-page.js';
import type { LineKey } from '../logic/worth.js';
import { S46 } from '../strings.js';

export const TILE_EVERY_MS = 60_000;
export const ITEM_ID = 'sync'; // the id plugin.json declares in contributes.statusItems (the host refuses any other: not_found)
export const ITEM_COMMAND = 'sync-now';
const ATTENTION_AFTER_MS = 3_600_000;
const FAILING_AFTER_MS = 6 * 3_600_000;

export interface SurfaceInput { status: StatusInput; points: readonly ValuePointRow[]; on: Readonly<Partial<Record<LineKey, boolean>>> }
export interface TileModel { lines: string[]; severity: 'normal' | 'attention'; badge?: string }
export type ItemKind = 'synced' | 'syncing' | 'attention' | 'notAnswering' | 'paused';
export interface ItemModel { id: string; text: string; tooltip: string; command: string; kind: ItemKind }

const LINE_ISK: ReadonlyArray<readonly [LineKey, keyof ValuePointRow]> = [
  ['items', 'itemsIsk'], ['wallet', 'walletIsk'], ['sellOrders', 'sellOrdersIsk'], ['escrow', 'escrowIsk'], ['contracts', 'contractsIsk'],
];

/**
 * The worth of the newest points of the listed characters. A line is null in a point when its bit is set (never synced, or all rows pending); the total is the sum of the
 * lines that are on and not null, null when there is none. Coverage follows the toggles; null when no counted row exists.
 */
export function worthOfPoints(points: readonly ValuePointRow[], on: SurfaceInput['on'], listed: ReadonlySet<number>): { total: number | null; coverage: number | null } {
  let total: number | null = null, items = 0, priced = 0;
  for (const p of points) {
    if (!listed.has(p.ownerCharId)) continue;
    for (const [line, col] of LINE_ISK) {
      if (on[line] === false || (p.nullLines & NULL_LINE_BIT[line]) !== 0) continue;
      total = (total ?? 0) + (p[col] as number);
    }
    if (on.items !== false) { items += p.items; priced += p.priced; }
    if (on.sellOrders !== false) { items += p.sellItems; priced += p.sellPriced; }
    if (on.contracts !== false) { items += p.contractItems; priced += p.contractPriced; }
  }
  return { total, coverage: total === null ? null : coveragePercent(items, priced) };
}

interface Standing {
  /** Owners that need attention with the time they have needed it since (null: unknown). */
  attention: Array<{ since: number | null }>;
  /** The earliest last-good time of a row in `error` that has data and whose job is not stopped for this session, or null. */
  failingSince: number | null;
  /** The newest asset swap and the owners that have one. */
  lastSwap: number | null; owners: number;
}
function standing(i: StatusInput): Standing {
  const needs = i.rows.filter(needsAction);
  const attention = statusModel(i).attention.map((a) => {
    const times = needs.filter((r) => r.ownerCharId === a.ownerCharId).map((r) => r.lastTryAt ?? r.lastOkAt).filter((t): t is number => t !== null);
    return { since: times.length ? Math.min(...times) : a.since };
  });
  // as the failing line of the status bar: a job stopped for this session is not failing (ESI answered; only Try again runs it), so it neither says "ESI not answering" nor ages into attention
  const live = notStopped(i);
  const failing = i.rows.filter((r) => r.state === 'error' && r.lastOkAt !== null && live(r)).map((r) => r.lastOkAt as number);
  const assets = i.rows.filter((r) => r.kind === 'assets');
  const swaps = assets.map((r) => r.lastOkAt).filter((t): t is number => t !== null);
  return { attention, failingSince: failing.length ? Math.min(...failing) : null, lastSwap: swaps.length ? Math.max(...swaps) : null, owners: new Set(assets.map((r) => r.ownerCharId)).size };
}

export function tileModel(s: SurfaceInput): TileModel {
  const i = s.status, st = standing(i);
  const lines: string[] = [];
  const w = worthOfPoints(s.points, s.on, new Set(i.names.keys()));
  if (w.total !== null) lines.push(S46.worth(fmtIsk(w.total), w.coverage === null ? null : String(w.coverage)));
  if (st.lastSwap !== null) lines.push(S46.synced(inSentence(st.lastSwap, i), st.owners));
  if (st.attention.length > 0) lines.push(S46.reauth(st.attention.length));
  else if (st.failingSince !== null) lines.push(S46.notAnswering(inSentence(st.failingSince, i)));
  const longAttention = st.attention.some((a) => a.since !== null && i.now - a.since > ATTENTION_AFTER_MS);
  const longFailing = st.failingSince !== null && i.now - st.failingSince > FAILING_AFTER_MS;
  const tile: TileModel = { lines, severity: longAttention || longFailing ? 'attention' : 'normal' };
  if (st.attention.length > 0) tile.badge = String(st.attention.length);
  return tile;
}

/** The status item, or null while there is nothing to say (no swap yet and no cycle open). */
export function itemModel(s: SurfaceInput): ItemModel | null {
  const i = s.status, st = standing(i);
  const item = (kind: ItemKind, text: string): ItemModel => ({ id: ITEM_ID, text, tooltip: S46.tooltip(st.owners), command: ITEM_COMMAND, kind });
  if (i.syncPaused || (i.pausedUntil !== undefined && i.pausedUntil > i.now)) return item('paused', S46.item.paused);
  if (i.cycle) return item('syncing', S46.item.syncing(i.cycle.finished + 1, i.cycle.characters));
  if (st.attention.length > 0) return item('attention', S46.item.attention(st.attention.length));
  if (st.failingSince !== null) return item('notAnswering', S46.item.notAnswering);
  if (st.lastSwap !== null) return item('synced', S46.item.synced(inSentence(st.lastSwap, i)));
  return null;
}

/** What makes a push immediate: a change of any of these. */
const stateKey = (t: TileModel, it: ItemModel | null, i: StatusInput): string => `${t.severity}|${t.badge ?? ''}|${it?.kind ?? ''}|${i.basis}`;

export interface SurfaceFeed {
  /** A fresh status input arrived: pushes now when the state changed, else at most once a minute. */
  update(input: StatusInput): Promise<void>;
  stop(): void;
}

export function surfaceFeed(host: Pick<HostPort, 'tile' | 'status' | 'clock'>, store: Pick<Store, 'all'>): SurfaceFeed {
  let lastKey: string | null = null, lastPushAt = -Infinity, timer: unknown = null, gen = 0, dead = false;
  let waiting: StatusInput | null = null, shown: 'none' | 'item' | 'not' = 'none'; // what this feed last set; 'none' at boot, where the host may still hold the text of an earlier session

  async function read(i: StatusInput): Promise<SurfaceInput> {
    const [pts, ui] = await Promise.all([
      store.all(latestPointsQuery()),
      store.all({ name: 'surface.lines', sql: 'SELECT value FROM ui_state WHERE key = ?1', params: [LINES_KEY] }),
    ]);
    const seen = new Set<string>();
    const points = pts.rows.map(pointFromRow).filter((p) => { const k = `${p.ownerCharId}/${p.holderKind}/${p.holderId}`; if (seen.has(k)) return false; seen.add(k); return true; });
    return { status: i, points, on: normalizeWorthPrefs(ui.rows[0]?.[0], null).on };
  }
  async function push(i: StatusInput): Promise<void> {
    const mine = ++gen;
    const s = await read(i);
    if (mine !== gen || dead) return;
    const tile = tileModel(s), item = itemModel(s);
    lastKey = stateKey(tile, item, i);
    lastPushAt = host.clock.now();
    const send = (p: Promise<unknown> | undefined): void => { void p?.catch(() => undefined); };
    // Nothing to say yet (no first sync, or everything deleted): an empty summary, which the host reads as none (its placeholder, no age) and which clears an older one
    send(host.tile?.setSummary({ lines: tile.lines, severity: tile.severity, ...(tile.badge === undefined ? {} : { badge: tile.badge }) }));
    if (item) { shown = 'item'; send(host.status?.set({ id: item.id, text: item.text, tooltip: item.tooltip, command: item.command })); }
    // No item (the last character was removed, a backup without a sync was restored, or the plugin restarted with nothing synced): the host keeps the old `Assets: synced <time>`
    // across a page reload and a plugin restart; replace it, once per boot and again after an item 
    else if (shown !== 'not') { shown = 'not'; send(host.status?.set({ id: ITEM_ID, text: S46.item.notSynced })); }
  }
  function arm(): void {
    if (timer !== null || dead) return;
    timer = host.clock.setTimeout(() => {
      timer = null;
      const i = waiting; waiting = null;
      if (i) void push(i).catch(() => undefined);
    }, Math.max(0, lastPushAt + TILE_EVERY_MS - host.clock.now()));
  }
  return {
    async update(input) {
      if (dead || (!host.tile && !host.status)) return;
      // severity, badge and kind do not depend on the points: the key is built from the status alone
      const key = stateKey(tileModel({ status: input, points: [], on: {} }), itemModel({ status: input, points: [], on: {} }), input);
      if (key !== lastKey || host.clock.now() - lastPushAt >= TILE_EVERY_MS) {
        if (timer !== null) { host.clock.clearTimeout(timer); timer = null; }
        waiting = null;
        await push(input);
      } else { waiting = input; arm(); }
    },
    stop() { dead = true; gen++; if (timer !== null) host.clock.clearTimeout(timer); timer = null; },
  };
}
