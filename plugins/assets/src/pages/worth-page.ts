// The Worth tab's page: it reads the business rows from the store, asks the list Worker for the figures (`worth`), and shows the answer with
// the view in view/worth.ts. The Worker holds the rules (logic/worth.ts); the page holds no ISK rule, only what is on, which breakdown, and the texts of the notes.
//
//   show()    the tab opened: mounts the root in the shell's panel, reads the choices (`ui_state` `worth:lines`, `worth:by`) once, asks
//   request   reads wallets, orders, contracts (every holder, one read per kind), sends `worth` with the mask; a newer request makes an older answer stale (gen)
//   answer    `worth-result` with the current gen: total, lines, coverage line and notes from the counts; a missing line is null and shows a dash
//   triggers  while the tab is shown: the list's `loaded` message, a changed price book or setting (dataChanged), a wallet / orders / contracts run that ended ok
//   hide()    another tab opened; the root leaves with the panel's contents
// An owner whose business kind has never synced has no entry in the message: its line is null (no data), never 0. The rows are read and mapped as the value point does (queries-worth.ts,
// worker/worth.ts worthOrderOf / worthContractOf): an order without an issue time is sent as far in the future, a contract without an issuer, issue time or price
// is not sent; no number may be Infinity or NaN, the Worker refuses those.
import type { HostPort, SqlValue } from '../ports.js';
import type { Store } from '../store/store.js';
import type { EngineEvent, EventBus } from '../sync/events.js';
import type { Shell } from '../view/shell.js';
import type { DocLike } from '../view/dom.js';
import { createWorthView, LINE_KEYS, BY_KEYS, OF_KEYS, type WorthOf, type WorthLegend, type WorthModel, type WorthView } from '../view/worth.js';
import { coverageNotes, coverageParts } from '../logic/coverage.js';
import { openUnpriced } from '../view/unpriced.js';
import type { Dialog } from '../view/savedfilters.js';
import { bothBases, fmtAge, fmtInt, inSentence, type TimeBasis, type TimeOpts } from '../logic/format.js';
import { contractItemsOf, type DbRow, type LineKey } from '../logic/worth.js';
import type { WorthBy, WorthContract, WorthHolderContracts, WorthHolderOrders, WorthMsg, WorthResultMsg, WorthWallet, WorkerMsg } from '../worker/protocol.js';
import type { HolderInfo } from './list-feed.js';
import { pageLegendQuery } from '../store/queries-worthpage.js';
import { contractItemsQuery, contractsQuery, ordersQuery, syncedCorpKindsQuery, syncedKindsQuery, walletQuery } from '../store/queries-worth.js';
import { MAX_WORTH_ROWS } from '../worker/protocol.js';
import { worthContractOf, worthOrderOf } from '../worker/worth.js';
import { S23, S23COV, S24, S51 } from '../strings.js';
import { createPricePrefs } from '../view/prefs.js';
import type { PriceBasisCtl } from './price-basis.js';
import { sideOf, type HubKey, type PriceBasis } from '../logic/prices.js';
import { hubName } from '../logic/hubtext.js';

export const LINES_KEY = 'worth:lines';
export const BY_KEY = 'worth:by';
/** `Personal | Corporation | Both`; the value is one of those three words, never an id. */
export const OF_KEY = 'worth:of';
/** Requests that come within this many ms of each other are one. */
export const REFRESH_DEBOUNCE_MS = 150;
/** Relative times (the legend age) are drawn again this often while the tab is shown. */
export const RELATIVE_REDRAW_MS = 60_000;
const BUSINESS_KINDS: ReadonlySet<string> = new Set(['wallet', 'orders', 'contracts', 'contract_items']);

export interface WorthPrefs { on: Record<LineKey, boolean>; by: WorthBy; of: WorthOf }
export const defaultWorthPrefs = (): WorthPrefs => ({ on: { items: true, wallet: true, sellOrders: true, escrow: true, contracts: true }, by: 'owner', of: 'both' });

/** Reads the stored choices; anything that is not a boolean per line (or a known breakdown) falls back to the default for that part. */
export function normalizeWorthPrefs(lines: unknown, by: unknown, of?: unknown): WorthPrefs {
  const p = defaultWorthPrefs();
  let o: unknown = null;
  if (typeof lines === 'string') { try { o = JSON.parse(lines); } catch { o = null; } }
  if (o !== null && typeof o === 'object') for (const k of LINE_KEYS) { const v = (o as Record<string, unknown>)[k]; if (typeof v === 'boolean') p.on[k] = v; }
  if (typeof by === 'string' && (BY_KEYS as readonly string[]).includes(by)) p.by = by as WorthBy;
  if (typeof of === 'string' && (OF_KEYS as readonly string[]).includes(of)) p.of = of as WorthOf;
  return p;
}

/** What the page needs from the list page: the Worker's client and the holder table (live: it changes with every swap). Null until the list is mounted. */
export interface WorthFeed {
  client: { worth(m: Omit<WorthMsg, 'type'>): void; onMessage(f: (m: WorkerMsg) => void): void };
  holders: readonly HolderInfo[];
  /** The Worth tab's scope when it is not All: the holder indexes it covers and how many characters it names. */
  scope?: { mask: number[]; characters: number };
}

export interface WorthPageDeps {
  host: HostPort;
  store: Pick<Store, 'all'>;
  doc: DocLike;
  shell: Pick<Shell, 'main' | 'activeTab'>;
  events: Pick<EventBus, 'on'>;
  feed(): WorthFeed | null;
  /** `Custom prices (n)`: opens the list of custom prices (main.ts passes the list page's `openCustomPrices`). */
  onCustomPrices?(): void;
  /** The shared price basis; absent = no basis controls (the ESI average only). */
  basis?: PriceBasisCtl;
}

export interface WorthPage {
  /** The price book or a setting changed (the list page's afterData): the figures are asked for again while the tab is shown. */
  dataChanged(): void;
  show(): void;
  hide(): void;
  stop(): void;
  /** The Items without a price dialog is open: the shell's keys and the other dialogs wait (the same rule as the business and stockpiles pages). */
  isDialogOpen(): boolean;
}

// ---- reading the rows -----------------------------------------------------------------------------------------------------------
const num = (v: SqlValue | undefined): number => Number(v);
const numOrNull = (v: SqlValue | undefined): number | null => (v === null || v === undefined ? null : Number(v));
const keyOf = (owner: number, holder: number): string => `${owner}:${holder}`;

/** The counted rows passed MAX_WORTH_ROWS: the Worker would refuse the message, so the page shows its Worth error text instead. */
export const TOO_MANY_ROWS = 'too_many_rows';
export class WorthTooLarge extends Error { constructor() { super(TOO_MANY_ROWS); } }

export interface WorthInputs { wallets: WorthWallet[]; orders: WorthHolderOrders[]; contracts: WorthHolderContracts[] }

/**
 * The business rows of `holders` as the `worth` message carries them. An entry is present only when the owner's kind has synced (a holder without one has no data);
 * a synced kind with no rows gives an empty entry (an empty list is a real 0, a wallet of 0 ISK).
 */
export async function readWorthInputs(store: Pick<Store, 'all'>, holders: readonly HolderInfo[], mask: readonly number[]): Promise<WorthInputs> {
  const want = new Map<string, HolderInfo>();
  for (const i of mask) { const h = holders.find((x) => x.idx === i); if (h) want.set(keyOf(h.ownerCharId, h.holderId), h); }
  const out: WorthInputs = { wallets: [], orders: [], contracts: [] };
  if (want.size === 0) return out;

  const rowsOf = async (q: Parameters<Store['all']>[0]): Promise<DbRow[]> => {
    const r = await store.all(q);
    return r.rows.map((row) => Object.fromEntries(r.columns.map((c, i) => [c, row[i] ?? null])));
  };
  const synced = new Map<string, Set<string>>();
  for (const h of want.values()) {
    const corp = h.corpRank !== undefined;
    const k = corp ? keyOf(h.ownerCharId, h.holderId) : String(h.ownerCharId);
    if (!synced.has(k)) synced.set(k, new Set((await rowsOf(corp ? syncedCorpKindsQuery(h.ownerCharId, h.holderId) : syncedKindsQuery(h.ownerCharId))).map((r) => String(r.kind))));
  }
  // A corporation's kinds are `corp_wallets` and `corp_orders` of its own; it has no contracts line, and the empty entry below reads as a real 0 (`Contracts 0` on the board)
  const has = (h: HolderInfo, kind: string): boolean => synced.get(h.corpRank !== undefined ? keyOf(h.ownerCharId, h.holderId) : String(h.ownerCharId))?.has(h.corpRank !== undefined ? (kind === 'wallet' ? 'corp_wallets' : 'corp_orders') : kind) === true;

  let rowCount = 0;
  const count = (n: number): void => { rowCount += n; if (rowCount > MAX_WORTH_ROWS) throw new WorthTooLarge(); };
  // One read per holder, the same queries and mappers as the value point (queries-worth.ts, worker/worth.ts): the same null rules, the same figures.
  for (const h of want.values()) {
    const corp = h.corpRank !== undefined;
    if (has(h, 'wallet')) out.wallets.push({ holder: h.idx, balance: num((await rowsOf(walletQuery(h.ownerCharId, h.holderId)))[0]?.balance ?? 0) });
    if (has(h, 'orders')) out.orders.push({ holder: h.idx, rows: (await rowsOf(ordersQuery(h.ownerCharId, h.holderId))).map(worthOrderOf).map((o) => (corp ? { ...o, isCorporation: false } : o)) }); // the rows of a corporation's endpoint are all its own
    if (has(h, 'orders')) count(out.orders.at(-1)!.rows.length);
    if (corp) out.contracts.push({ holder: h.idx, rows: [] });
    else if (has(h, 'contracts')) {
      const itemsOf = contractItemsOf(await rowsOf(contractItemsQuery(h.ownerCharId, h.holderId)));
      const rows = (await rowsOf(contractsQuery(h.ownerCharId, h.holderId))).map((r) => worthContractOf(r, itemsOf)).filter((c): c is WorthContract => c !== null);
      count(rows.reduce((n, c) => n + 1 + (c.items?.length ?? 0), 0));
      out.contracts.push({ holder: h.idx, rows });
    }
  }
  return out;
}

/** The price book time, the number of custom prices and the latest set time. */
export interface LegendInputs { fetchedAt: number | null; customCount: number; customSetAt: number | null }
export async function readLegendInputs(store: Pick<Store, 'all'>): Promise<LegendInputs> {
  const r = (await store.all(pageLegendQuery())).rows[0];
  return { fetchedAt: numOrNull(r?.[0]), customCount: num(r?.[1] ?? 0), customSetAt: numOrNull(r?.[2]) };
}

// ---- the model ----------------------------------------------------------------------------------------------------------------
/** The legend texts (the fallbacks are in strings.ts). */
export function legendTexts(l: LegendInputs, o: { staleHours: number; time: TimeOpts; hub?: { basis: PriceBasis; hub: HubKey; asOf: number | null } | null }): WorthLegend {
  const { staleHours, time } = o;
  const side = o.hub ? sideOf(o.hub.basis) : null;
  // While a hub table is held for the chosen hub the Fresh, Stale, Estimated and Missing rows name the hub and the side; the others are the ESI rows
  if (o.hub && side !== null && o.hub.asOf !== null) {
    const name = hubName(o.hub.hub), at = o.hub.asOf;
    const stale = time.now - at > staleHours * 3_600_000;
    return {
      ...legendTexts(l, { staleHours, time }),
      freshTitle: bothBases(at, time.basis, time.timeZone), ...(stale ? { staleTitle: bothBases(at, time.basis, time.timeZone) } : {}),
      fresh: S51.fresh(name, side, fmtAge(at, time.now)),
      stale: stale ? S51.stale(name, side, inSentence(at, time), staleHours) : S51.staleNone(name, side, staleHours),
      estimated: [S51.fallbackAverage(name, side), S51.fallbackAdjusted(name, side), ...S24.estimated.slice(1)],
      missing: S51.missing(name),
    };
  }
  // The stale row is an example of the state, so it names the book's time only when the book really is that old (a fresh book: "from 14:28, older than 6 h" reads wrong)
  const isStale = l.fetchedAt !== null && time.now - l.fetchedAt > staleHours * 3_600_000;
  return {
    ...(l.fetchedAt === null ? {} : { freshTitle: bothBases(l.fetchedAt, time.basis, time.timeZone) }),
    ...(isStale ? { staleTitle: bothBases(l.fetchedAt!, time.basis, time.timeZone) } : {}),
    ...(l.customSetAt === null ? {} : { customTitle: bothBases(l.customSetAt, time.basis, time.timeZone) }),
    fresh: l.fetchedAt === null ? S24.freshNoBook : S24.fresh(fmtAge(l.fetchedAt, time.now)),
    stale: !isStale ? S24.staleNoBook(staleHours) : S24.stale(inSentence(l.fetchedAt!, time), staleHours),
    custom: l.customSetAt === null ? S24.customNone : S24.custom(inSentence(l.customSetAt, time)),
  };
}

/** The view's model from the Worker's answer (pure). `result` null = nothing answered yet: no data anywhere, dashes. */
export function worthModel(p: {
  result: Pick<WorthResultMsg, 'lines' | 'total' | 'counts' | 'rows' | 'by'> & Partial<Pick<WorthResultMsg, 'unpriced'>> | null; prefs: WorthPrefs; legend: WorthLegend; customCount: number;
  syncedCharacters: number; totalCharacters: number;
  /** The scope holds a corporation and a character (the switch is drawn). */
  corpListed?: boolean;
  /** The scope holds a corporation holder and no character: no switch, the corporation note, nothing of a character's. */
  corpOnly?: boolean;
}): WorthModel {
  const of = p.corpListed === true ? p.prefs.of : null;
  const kind = of ?? (p.corpOnly === true ? 'corp' : null);
  const r = p.result;
  // The `without a price` piece counts what the dialog lists (one entry per item type and holder, the `unpriced.total` of the answer) and is a button only
  // when that list has something to show; a missing price of an order or a contract has no list and keeps its row count as plain text.
  const listed = r?.unpriced?.total ?? 0;
  const parts = r ? (coverageParts(r.counts) ?? null)?.map((x) => (x.unpriced === true ? (listed > 0 ? { text: S23COV.withoutPrice(fmtInt(listed)), unpriced: true as const } : { text: x.text }) : x)) ?? null : null;
  return {
    total: r?.total ?? null,
    partial: p.syncedCharacters < p.totalCharacters,
    coverage: parts === null ? null : parts.map((x) => x.text).join(' · '),
    coverageParts: parts,
    lines: r?.lines ?? { items: null, wallet: null, sellOrders: null, escrow: null, contracts: null },
    on: { ...p.prefs.on },
    by: p.prefs.by,
    of,
    rows: r?.rows ?? [],
    notes: r
      ? coverageNotes({ corp: kind === 'corp' || kind === 'both', plex: kind !== 'corp', copies: r.counts.copies, contractsOn: p.prefs.on.contracts && kind !== 'corp', syncedCharacters: p.syncedCharacters, totalCharacters: p.totalCharacters })
      : [],
    customCount: p.customCount,
    legend: p.legend,
  };
}

// ---- the page -----------------------------------------------------------------------------------------------------------------
export function createWorthPage(d: WorthPageDeps): WorthPage {
  const { host, store, doc, shell, events } = d;
  let prefs = defaultWorthPrefs();
  let prefsRead = false, active = false, dead = false;
  let gen = 0;
  let result: WorthResultMsg | null = null;
  let failure: string | null = null;
  let legendIn: LegendInputs = { fetchedAt: null, customCount: 0, customSetAt: null };
  let timer: unknown = null;
  let tick: unknown = null;
  let totalCharacters = 0;
  const listening = new WeakSet<object>();
  let unpricedDlg: Dialog | null = null;
  /** The Items without a price: the list the last answer carried. The focus goes back to the button, which is drawn again with every render. */
  function openUnpricedList(): void {
    if (dead || !active || unpricedDlg?.isOpen === true || result === null || result.unpriced.total === 0) return;
    unpricedDlg = openUnpriced(doc, {
      host: (shell as any).root, before: (shell as any).announcer?.region, list: result.unpriced,
      returnFocus: { focus: () => view.unpricedButton()?.focus?.() }, onClose: () => { unpricedDlg = null; },
    });
  }

  // The basis controls in the header; the choice is written by the shared controller, which sends `prices` again
  const prefsView = d.basis ? createPricePrefs(doc, { onChoose: (b, h) => { void d.basis!.choose(b, h).catch(() => undefined); }, now: () => host.clock.now() }) : null;
  const hubOf = (): { basis: PriceBasis; hub: HubKey; asOf: number | null } | null => {
    const st = d.basis?.state();
    return st && st.basis !== 'esi_average' ? { basis: st.basis, hub: st.hub, asOf: st.ages[st.hub] } : null;
  };
  const view: WorthView = createWorthView(doc, {
    ...(prefsView ? { prefs: prefsView.root } : {}),
    onLine(key, on) { prefs = { ...prefs, on: { ...prefs.on, [key]: on } }; void saveLines(); paint(); request(0); },
    onBy(by) { prefs = { ...prefs, by }; void saveBy(); paint(); request(0); },
    onOf(of) { prefs = { ...prefs, of }; void saveOf(); paint(); request(0); },
    onCustomPrices() { d.onCustomPrices?.(); },
    onUnpriced() { openUnpricedList(); },
  });

  const timeOf = (basis: TimeBasis): TimeOpts => ({ basis, now: host.clock.now(), timeZone: host.clock.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone });
  const settings = async (): Promise<{ staleHours: number; time: TimeOpts }> => {
    const s = await host.settings.get();
    return { staleHours: Number(s.priceStaleHours ?? 6), time: timeOf(s.timeBasis === 'utc' ? 'utc' : 'local') };
  };
  let legend: WorthLegend = legendTexts(legendIn, { staleHours: 6, time: timeOf('local') });

  async function saveLines(): Promise<void> {
    await host.db.write({ statements: [{ sql: 'INSERT INTO ui_state (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value', params: [LINES_KEY, JSON.stringify(prefs.on)] }] }).catch(() => undefined);
  }
  async function saveBy(): Promise<void> {
    await host.db.write({ statements: [{ sql: 'INSERT INTO ui_state (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value', params: [BY_KEY, prefs.by] }] }).catch(() => undefined);
  }
  async function saveOf(): Promise<void> {
    await host.db.write({ statements: [{ sql: 'INSERT INTO ui_state (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value', params: [OF_KEY, prefs.of] }] }).catch(() => undefined);
  }
  async function loadPrefs(): Promise<void> {
    const r = await host.db.query({ sql: 'SELECT key, value FROM ui_state WHERE key IN (?1, ?2, ?3)', params: [LINES_KEY, BY_KEY, OF_KEY], limit: 3 });
    const get = (k: string): unknown => r.rows.find((x) => x[0] === k)?.[1];
    prefs = normalizeWorthPrefs(get(LINES_KEY), get(BY_KEY), get(OF_KEY));
    prefsRead = true;
  }

  /** The synced part of what the tab covers: every holder, or the characters of the scope that have a holder. */
  function synced(f: WorthFeed | null): number {
    if (!f) return 0;
    const people = f.holders.filter((h) => h.corpRank === undefined); // a corporation holder is no character's sync
    if (!f.scope) return people.length;
    const inScope = new Set(f.scope.mask);
    return new Set(people.filter((h) => inScope.has(h.idx)).map((h) => h.ownerCharId)).size;
  }
  /** What the tab covers: a corporation holder and/or a character holder (the scope's mask when it has one, else every holder). */
  const covers = (f: WorthFeed | null): { corp: boolean; person: boolean } => {
    if (f === null) return { corp: false, person: false };
    const inScope = f.scope ? new Set(f.scope.mask) : null;
    const held = f.holders.filter((h) => inScope === null || inScope.has(h.idx));
    return { corp: held.some((h) => h.corpRank !== undefined), person: held.some((h) => h.corpRank === undefined) };
  };
  /** The switch is drawn and the mask narrowed by it only when both a corporation and a character are covered; a corporation alone is the whole of the sum. */
  const hasCorps = (f: WorthFeed | null): boolean => { const c = covers(f); return c.corp && c.person; };
  /** The holders the tab sums: the scope's (or every holder's), narrowed by the switch while both kinds are covered. */
  function maskOf(f: WorthFeed): number[] {
    const all = f.scope ? [...f.scope.mask] : f.holders.map((h) => h.idx);
    if (!hasCorps(f) || prefs.of === 'both') return all;
    const corp = new Set(f.holders.filter((h) => h.corpRank !== undefined).map((h) => h.idx));
    return all.filter((i) => corp.has(i) === (prefs.of === 'corp'));
  }

  function paint(): void {
    const f = d.feed();
    const c = covers(f);
    const corpOnly = c.corp && !c.person;
    const onlyCorp = corpOnly || (hasCorps(f) && prefs.of === 'corp'); // no character is counted: no Partial tag for characters still syncing
    const m = worthModel({
      result, prefs, legend, customCount: legendIn.customCount, corpListed: hasCorps(f), corpOnly,
      syncedCharacters: onlyCorp ? 0 : synced(f), totalCharacters: onlyCorp ? 0 : Math.max(totalCharacters, synced(f)),
    });
    view.render(failure === null ? m : { ...m, notes: [S23.errorNote(failure), ...m.notes] });
  }

  function listen(f: WorthFeed): void {
    if (listening.has(f.client)) return;
    listening.add(f.client);
    f.client.onMessage((m) => {
      if (dead) return;
      if (m.type === 'worth-result') {
        if (m.gen !== gen || !active) return;
        result = m;
        failure = null;
        paint();
      } else if (m.type === 'error' && m.of === 'worth') {
        if (m.gen !== gen || !active) return;
        failure = m.code; // the Worker refused the request: say so, the figures stay as they were
        paint();
      } else if (m.type === 'loaded') request();
    });
  }

  /** Asks for the figures after `wait` ms (a burst of events is one request). */
  function request(wait = REFRESH_DEBOUNCE_MS): void {
    if (!active || dead) return;
    if (timer !== null) host.clock.clearTimeout(timer);
    timer = host.clock.setTimeout(() => { timer = null; void send().catch(() => undefined); }, wait);
  }

  const stopTick = (): void => { if (tick !== null) { host.clock.clearTimeout(tick); tick = null; } };
  /** One timer for the page: every minute the legend age is drawn again (the price book is not read again). */
  function armTick(): void {
    stopTick();
    if (!active || dead) return;
    tick = host.clock.setTimeout(() => {
      tick = null;
      void settings().then((st) => { if (!active || dead) return; legend = legendTexts(legendIn, { ...st, hub: hubOf() }); paint(); armTick(); }).catch(() => armTick());
    }, RELATIVE_REDRAW_MS);
  }

  async function send(): Promise<void> {
    const f = d.feed();
    if (!f || !active || dead) return;
    const mine = ++gen;
    const mask = maskOf(f);
    let inputs: WorthInputs, lg: LegendInputs, st: Awaited<ReturnType<typeof settings>>, chars: Awaited<ReturnType<typeof host.characters.list>>;
    try {
      [inputs, lg, st, chars] = await Promise.all([readWorthInputs(store, f.holders, mask), readLegendInputs(store), settings(), host.characters.list()]);
    } catch (e) {
      if (!(e instanceof WorthTooLarge)) throw e;
      if (mine === gen && active && !dead) { failure = TOO_MANY_ROWS; paint(); } // the Worth error text; nothing is sent
      return;
    }
    if (mine !== gen || !active || dead) return;
    legendIn = lg;
    legend = legendTexts(lg, { ...st, hub: hubOf() });
    armTick();
    totalCharacters = f.scope ? f.scope.characters : chars.length;
    f.client.worth({ gen: mine, lines: { ...prefs.on }, by: prefs.by, mask, ...inputs });
    paint();
  }

  const onEvent = (e: EngineEvent): void => {
    if (e.type === 'run-end' && e.result === 'ok' && BUSINESS_KINDS.has(e.job.kind)) request();
  };
  const off = events.on(onEvent);
  // a new basis or hub, or a new table: the controls are painted, the figures are asked for again (the Worker prices with the new basis after `prices`)
  const offBasis = d.basis ? d.basis.subscribe(() => { prefsView?.render(d.basis!.state()); if (active) request(0); }) : () => {};
  prefsView?.render(d.basis!.state());
  void d.basis?.load().catch(() => undefined);
  // A changed time basis redraws the legend times at once
  host.settings.onChanged((c) => { if (c.key === 'timeBasis') request(0); });

  return {
    dataChanged() { request(); },
    show() {
      if (dead) return;
      active = true;
      const f = d.feed();
      if (!f) return;
      listen(f);
      (shell.main as any).appendChild(view.root);
      paint();
      void (async () => {
        if (!prefsRead) await loadPrefs().catch(() => undefined);
        if (!active || dead) return;
        paint();
        request(0);
      })();
    },
    hide() { unpricedDlg?.close(); active = false; stopTick(); if (timer !== null) { host.clock.clearTimeout(timer); timer = null; } gen++; },
    isDialogOpen: () => unpricedDlg?.isOpen === true,
    stop() { unpricedDlg?.close(); dead = true; active = false; stopTick(); off(); offBasis(); if (timer !== null) host.clock.clearTimeout(timer); },
  };
}
