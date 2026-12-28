// The History tab's page: it reads the value points of the tab's scope from the store, buckets them (logic/history.ts) and shows them with
// the view in view/history.ts. The view holds no data rule and this page holds no ISK rule: it holds the choices, the owners and the window.
//
//   show()     the tab opened: mounts the root in the shell's panel, reads the choices (`ui_state` `history:range`, `history:lines`, `history:view`) once, then reads
//   read       the owners are the characters the host lists now, narrowed to the tab's scope (removal check: a hidden character is in no read); the query is
//              `historyQuery(owners, from, cutoff, daily)` with `daily` true for 1 year and All (one resolution per range); a newer read
//              makes an older answer stale (gen)
//   triggers   while the tab is shown: `run-end` of `assets` and `prices` (ok), a setting change, `refresh()` (the removal guard hid a character, a scope changed)
//   hide()     another tab opened; the root leaves with the panel's contents
//   stop()     the page is torn down: the view stops watching its viewport
// A holder is an (owner, holder) pair; the bucket rule keys on one number, so each pair gets its own index here.
import type { CharactersPort, Clock, SettingsPort, SqlValue } from '../ports.js';
import type { Store } from '../store/store.js';
import type { EventBus } from '../sync/events.js';
import type { Shell } from '../view/shell.js';
import type { DocLike } from '../view/dom.js';
import type { ScopeController } from './scope-state.js';
import { createHistoryView, type HistoryModel, type HistoryView } from '../view/history.js';
import { LINE_KEYS } from '../view/worth.js';
import { bucketize, RANGE_DAYS, type HistRange, type HistPoint } from '../logic/history.js';
import { cutoffOf, windowDays } from '../logic/retention.js';
import type { LineKey } from '../logic/worth.js';
import type { TimeOpts } from '../logic/format.js';
import { historyQuery, historySpanQuery, pointFromHistoryRow } from '../store/queries-history.js';
import { uiValues } from '../store/ownerref.js';

export const RANGE_KEY = 'history:range';
export const LINES_KEY = 'history:lines';
export const VIEW_KEY = 'history:view';
/** Reads that come within this many ms of each other are one. */
export const HISTORY_DEBOUNCE_MS = 150;
/** The carry reaches back this far: the query starts this much before the range (logic/history.ts CARRY_HOURS). */
const CARRY_MS = 3 * 3_600_000;
const DAY_MS = 86_400_000;
const DEFAULT_WINDOW = 90;
const RANGE_LIST: readonly HistRange[] = ['7d', '30d', '90d', '1y', 'all'];

export interface HistoryPrefs { range: HistRange; on: Record<LineKey, boolean>; view: 'chart' | 'table' }
export const defaultHistoryPrefs = (): HistoryPrefs => ({ range: '30d', on: { items: true, wallet: true, sellOrders: true, escrow: true, contracts: true }, view: 'chart' });

/** The stored choices; anything that is not a known range, view or a boolean per line falls back to the default for that part. */
export function normalizeHistoryPrefs(range: unknown, lines: unknown, view: unknown): HistoryPrefs {
  const p = defaultHistoryPrefs();
  if (typeof range === 'string' && (RANGE_LIST as readonly string[]).includes(range)) p.range = range as HistRange;
  if (view === 'chart' || view === 'table') p.view = view;
  let o: unknown = null;
  if (typeof lines === 'string') { try { o = JSON.parse(lines); } catch { o = null; } }
  if (o !== null && typeof o === 'object') for (const k of LINE_KEYS) { const v = (o as Record<string, unknown>)[k]; if (typeof v === 'boolean') p.on[k] = v; }
  return p;
}

/** The query window of a range: `from` (already minus the carry; 0 for All) and whether the range is daily (1 year, All). */
export function rangeWindow(range: HistRange, now: number): { from: number; daily: boolean } {
  if (range === 'all') return { from: 0, daily: true };
  return { from: now - RANGE_DAYS[range] * DAY_MS - CARRY_MS, daily: range === '1y' };
}

export interface HistoryPageDeps {
  store: Pick<Store, 'all' | 'write'>;
  bus: Pick<EventBus, 'on'>;
  shell: Pick<Shell, 'main' | 'announcer'>;
  doc: DocLike;
  scope: Pick<ScopeController, 'members'>;
  characters: CharactersPort;
  settings: SettingsPort;
  clock: Clock;
}
export interface HistoryPage {
  show(): void;
  hide(): void;
  /** Reads again while the tab is shown (the removal guard hid a character, the scope changed, the price book changed). */
  refresh(): void;
  stop(): void;
}

const UPSERT = 'INSERT INTO ui_state (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value';

export function createHistoryPage(d: HistoryPageDeps): HistoryPage {
  const { store, shell, doc, clock } = d;
  let prefs = defaultHistoryPrefs();
  let prefsRead = false, active = false, dead = false;
  let gen = 0;
  let timer: unknown = null;
  let last: HistoryModel | null = null;

  const save = (key: string, value: string): void => {
    void store.write('history.prefs', [{ sql: UPSERT, params: [key, value] }]).catch(() => undefined);
  };
  const view: HistoryView = createHistoryView(doc, {
    onRange(r) { prefs = { ...prefs, range: r }; save(RANGE_KEY, r); request(0); },
    onLines(on) { prefs = { ...prefs, on: { ...on } }; save(LINES_KEY, JSON.stringify(prefs.on)); redraw(); },
    onView(v) { prefs = { ...prefs, view: v }; save(VIEW_KEY, v); redraw(); },
    announce: (t) => shell.announcer.polite(t),
    basisNote: true, // the value history is on the ESI average whatever price basis is picked
  });

  const width = (): number => {
    const w = Number((shell.main as { clientWidth?: unknown }).clientWidth);
    return Number.isFinite(w) && w > 0 ? w : 1000;
  };

  /** The model of the last read with the current choices (the line toggles and the view need no new read). */
  function redraw(): void {
    if (last === null || !active || dead) return;
    last = { ...last, range: prefs.range, on: { ...prefs.on }, view: prefs.view, width: width() };
    view.setModel(last);
  }

  async function read(): Promise<void> {
    if (!active || dead) return;
    const mine = ++gen;
    const [chars, st] = await Promise.all([d.characters.list(), d.settings.get()]);
    if (mine !== gen || !active || dead) return;
    // the owners: the characters the host lists now, narrowed to the scope (6.8: a character the host no longer lists is in no read)
    const members = d.scope.members('history');
    const listed = chars.map((c) => c.id);
    const owners = members === null ? listed : listed.filter((id) => members.includes(id));
    const now = clock.now();
    const applied = await appliedDays(store, st);
    if (mine !== gen || !active || dead) return;
    const cutoff = cutoffOf(now, applied);
    const { from, daily } = rangeWindow(prefs.range, now);
    const rows = owners.length === 0 ? [] : (await store.all(historyQuery(owners, from, cutoff, daily))).rows;
    const span = owners.length === 0 ? [] : (await store.all(historySpanQuery(owners))).rows[0] ?? [];
    if (mine !== gen || !active || dead) return;
    const index = new Map<string, number>();
    const points: HistPoint[] = rows.map((r: SqlValue[]) => {
      const key = `${r[2]}:${r[3]}`;
      let i = index.get(key);
      if (i === undefined) { i = index.size; index.set(key, i); }
      return { ...pointFromHistoryRow(r), holder: i };
    });
    const { buckets, boundary } = bucketize(points, { range: prefs.range, now, appliedDays: applied });
    const time: TimeOpts = { basis: st.timeBasis === 'utc' ? 'utc' : 'local', now, timeZone: clock.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone };
    last = {
      range: prefs.range, on: { ...prefs.on }, view: prefs.view, buckets, boundary, appliedDays: applied,
      firstPointAt: span[1] === null || span[1] === undefined ? null : Number(span[1]), pointCount: buckets.length, historyHours: Number(span[0] ?? 0), time, width: width(),
    };
    view.setModel(last);
  }

  /** Asks for a read after `wait` ms (a burst of events is one read). */
  function request(wait = HISTORY_DEBOUNCE_MS): void {
    if (!active || dead) return;
    if (timer !== null) clock.clearTimeout(timer);
    timer = clock.setTimeout(() => { timer = null; void read().catch(() => undefined); }, wait);
  }

  const off = d.bus.on((e) => {
    if (e.type === 'run-end' && e.result === 'ok' && (e.job.kind === 'assets' || e.job.kind === 'prices')) request();
  });
  // The plugin API has no unsubscribe for settings.onChanged (it returns nothing): after stop() this callback stays registered but is a no-op, request() returns on `dead`.
  d.settings.onChanged(() => request());
  const onResize = (): void => redraw();
  (doc as { defaultView?: { addEventListener?(t: string, f: () => void): void; removeEventListener?(t: string, f: () => void): void } }).defaultView?.addEventListener?.('resize', onResize);

  return {
    show() {
      if (dead) return;
      active = true;
      (shell.main as { appendChild(n: unknown): unknown }).appendChild(view.root);
      if (last !== null) view.setModel({ ...last, width: width() });
      void (async () => {
        if (!prefsRead) {
          try {
            const m = await uiValues(store as Store, [RANGE_KEY, LINES_KEY, VIEW_KEY]);
            prefs = normalizeHistoryPrefs(m.get(RANGE_KEY), m.get(LINES_KEY), m.get(VIEW_KEY));
          } catch { /* the defaults */ }
          prefsRead = true;
        }
        if (!active || dead) return;
        request(0);
      })();
    },
    hide() { active = false; gen++; if (timer !== null) { clock.clearTimeout(timer); timer = null; } },
    refresh() { request(0); },
    stop() {
      dead = true; active = false; off(); gen++;
      if (timer !== null) { clock.clearTimeout(timer); timer = null; }
      (doc as { defaultView?: { removeEventListener?(t: string, f: () => void): void } }).defaultView?.removeEventListener?.('resize', onResize);
      view.stop();
    },
  };
}

/** The applied window in days: `meta.hourly_days_applied`, else the setting, else 90. */
async function appliedDays(store: Pick<Store, 'all'>, settings: Record<string, unknown>): Promise<number> {
  try {
    const r = await store.all({ name: 'history.applied', sql: "SELECT value FROM meta WHERE key = 'hourly_days_applied'", params: [], keyset: ['value'] });
    const v = windowDays(r.rows[0]?.[0]);
    if (v !== null) return v;
  } catch { /* the setting */ }
  return windowDays(settings.hourlyDays) ?? DEFAULT_WINDOW;
}
