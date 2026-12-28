// The sync report: a local summary of every sync run, so real numbers can be read back (Hangar vs ShipHangar,
// the page-consistency questions of logic/pages.ts, how long a first sync takes). Pure: it listens to the engine's events (sync/events.ts) and changes no sync
// behaviour; the page keeps the summary in `ui_state` (pages/q20-page.ts) and saves the text through the host's `files` dialog.
//
// What it holds, per character index (c1, c2, ... in the order the characters were first seen) and per run, the last `Q20_RING` runs of each:
// wall-clock start and end, duration, outcome, assets (pages, rows per page, calls, 304 count, share waits, Last-Modified and ETag counts and, after a
// change, which pages changed; the fresh pages' Last-Modified count, the pages from cache, the fresh pages with an unchanged ETag; the Expires spread
// and the page-count probes), the `location_flag` histogram, the names job, the structures job, peak rows, the plugin version.
// NUMBERS ONLY: no item, place or character name, no type id, and neither the report nor the stored summary holds a character id (the summary
// lives in the local table `ui_state`, which survives a character's removal). Which character an index belongs to is kept apart, in the owned table
// `owner_ref` (ref `q20:c<n>`, written by pages/q20-page.ts): the host's per-owner delete takes it with the character, and a run whose index has no owner
// left belongs to nobody and is dropped at the next load.
import type { EngineEvent, JobId } from './events.js';

export const PLUGIN_VERSION = '0.8.0'; // plugin.json `version` (test/q20.test.ts compares the two)
export const Q20_KEY = 'q20:summary';
/** The id of a free slot (a removed character): never a real character id. */
const FREE = 0;
/** Runs kept per character. */
export const Q20_RING = 20;
/** Characters tracked; a further one is not recorded (the summary stays small). The page reads no index map slot past it. */
export const MAX_CHARS = 30;
/** Distinct `location_flag` names kept per run; the rest count as `other`. */
const MAX_FLAGS = 64;

export type Q20Outcome = 'ok' | 'unchanged' | 'incomplete' | 'failed' | 'aborted' | 'running';
const OUTCOMES: readonly string[] = ['ok', 'unchanged', 'incomplete', 'failed', 'aborted', 'running'];

export interface Q20Run {
  /** Character index, 1-based (`c1`). */
  char: number;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  outcome: Q20Outcome;
  /** The failed run's error note (a page marker or a store marker), else null. */
  note: string | null;
  /** The job had never succeeded before this run. */
  first: boolean;
  /** First run only: from its start to the end of its last follow-up job (names, places), until the next assets run starts. */
  firstSyncMs: number | null;
  pages: number | null;
  rowsPerPage: number[];
  totalRows: number;
  /** ESI calls for asset pages, share-refused ones included. */
  calls: number;
  notModified: number;
  shareWaits: number;
  lastModified: 'all equal' | 'differs' | null;
  lmDistinct: number;
  etagDistinct: number;
  /** Pages (1-based) whose ETag / Last-Modified differ from the last swap before this run; null: no earlier swap, or this run did not swap. */
  etagChanged: number[] | null;
  lmChanged: number[] | null;
  // The page-consistency questions of logic/pages.ts. Optional: a run stored by an older version has none of them.
  /** Distinct Last-Modified among the pages answered fresh (fromCache false). */
  lmDistinctFresh?: number;
  /** Pages (1-based) answered fromCache (a 304 revalidation or a broker cache hit). */
  cachedPages?: number[];
  /** Pages answered fresh with the ETag the last swap had for them (a 304 the broker did not flag, or a 200 with an unchanged body). */
  sameEtagFresh?: number[];
  /** The pages read past page 1's X-Pages because every page came from the cache (page, status, rows), in order; empty: none. */
  probes?: { page: number; status: number | null; rows: number | null }[];
  /** The spread of the pages' Expires (ms; null: no page had one); absent when the run ended before it read every page. */
  expiresSpreadMs?: number | null;
  flags: Record<string, number>;
  names: { asked: number; returned: number; none: number } | null;
  structures: { lookups: number; forbidden: number; negativeHits: number } | null;
  peakRows: number;
  version: string;
}

/** The per-page fingerprint of the last swap of a character: what the next swap is compared with. */
interface Q20Last { lm: (number | null)[]; etag: string[]; rows: number }

/** What `ui_state` keeps. v1 also held the character ids (`ids`); a v1 summary is read once and stored again as v2. */
export interface Q20Summary {
  v: 2;
  version: string;
  runs: Q20Run[];
  last: Record<string, Q20Last>;
}

export interface Q20Options {
  /** Wall clock, ms. */
  now: () => number;
  version: string;
  /** A parsed stored summary; anything unreadable gives an empty one. */
  initial?: unknown;
  /**
   * The character ids by index - 1 (0: a free slot), from the owned index map. Absent: a v1 `initial` gives its own `ids` (once, to carry its runs over),
   * anything else none. A run or fingerprint whose index has no id here is dropped.
   */
  ids?: readonly unknown[];
}

interface Active {
  run: Q20Run;
  startMs: number;
  pageRows: Map<number, number>;
  pageLm: Map<number, number | null>;
  pageEtag: Map<number, string>;
  pageCached: Map<number, boolean>;
  n: number | null;
  swapped: boolean;
}

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isStr = (x: unknown): x is string => typeof x === 'string';
const numList = (x: unknown): x is number[] => Array.isArray(x) && x.every(isNum);

function fnv(s: string | null): string {
  if (s === null) return '-';
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

function validRun(x: unknown, chars: number): x is Q20Run {
  if (typeof x !== 'object' || x === null) return false;
  const r = x as Record<string, unknown>;
  return isNum(r.char) && r.char >= 1 && r.char <= chars && isStr(r.startedAt) && isStr(r.outcome) && OUTCOMES.includes(r.outcome)
    && numList(r.rowsPerPage) && isNum(r.totalRows) && isNum(r.calls) && isNum(r.notModified) && isNum(r.shareWaits) && isNum(r.peakRows)
    && typeof r.flags === 'object' && r.flags !== null && isStr(r.version) && typeof r.first === 'boolean';
}

function validLast(x: unknown): x is Q20Last {
  if (typeof x !== 'object' || x === null) return false;
  const l = x as Record<string, unknown>;
  return Array.isArray(l.lm) && l.lm.every(v => v === null || isNum(v)) && Array.isArray(l.etag) && l.etag.every(isStr) && isNum(l.rows);
}

export class Q20Collector {
  private readonly s: Q20Summary;
  /** Character ids by index - 1; FREE marks a free slot. Never part of the summary: the page keeps them in an owned table. */
  private ids: number[] = [];
  private readonly active = new Map<number, Active>();
  /** Owner -> the first run whose follow-up jobs still extend `firstSyncMs`. */
  private readonly firstOpen = new Map<number, Q20Run>();

  constructor(private readonly o: Q20Options) {
    this.s = { v: 2, version: o.version, runs: [], last: {} };
    const x = o.initial as (Omit<Partial<Q20Summary>, 'v'> & { v?: unknown; ids?: unknown }) | null | undefined;
    const given = o.ids?.map(id => (isNum(id) && Number.isInteger(id) && id > 0 ? id : FREE));
    this.ids = (given ?? []).slice(0, MAX_CHARS);
    if (typeof x !== 'object' || x === null || (x.v !== 1 && x.v !== 2) || !Array.isArray(x.runs)) { this.trim(); return; }
    if (x.v === 1) {
      if (!Array.isArray(x.ids) || !x.ids.every(isNum)) { this.trim(); return; }
      if (given === undefined) this.ids = x.ids.slice(0, MAX_CHARS);
    }
    this.trim();
    const held = (slot: number): boolean => (this.ids[slot - 1] ?? FREE) !== FREE; // a run or fingerprint of a free slot belongs to nobody
    for (const r of x.runs) {
      if (!validRun(r, this.ids.length) || !held(r.char)) continue;
      this.s.runs.push(r.outcome === 'running' ? { ...r, outcome: 'aborted' } : r); // a run the page left unfinished
    }
    if (typeof x.last === 'object' && x.last !== null) {
      for (const [k, l] of Object.entries(x.last)) if (/^\d+$/.test(k) && Number(k) <= this.ids.length && held(Number(k)) && validLast(l)) this.s.last[k] = l;
    }
  }

  /** The summary as it is now (live: read it, do not change it). */
  summary(): Q20Summary { return this.s; }

  /** The character ids that have an index (the removal guard asks for them: a removed character's entry must go too). */
  ownerIds(): number[] { return this.ids.filter(id => id !== FREE); }

  /** The character ids by index - 1, FREE (0) for a free slot: what the page keeps in the owned index map. A copy. */
  slots(): number[] { return [...this.ids]; }

  private trim(): void {
    while (this.ids.length > 0 && this.ids[this.ids.length - 1] === FREE) this.ids.pop();
  }

  /**
   * Nothing from a removed character stays. Removes the ids with their runs, last-swap fingerprints and open state. The slot becomes free
   * (the other characters keep their index, a new character may take it); trailing free slots are cut. True when something was removed.
   */
  drop(ids: readonly number[]): boolean {
    let changed = false;
    for (const id of ids) {
      const i = id === FREE ? -1 : this.ids.indexOf(id);
      if (i < 0) continue;
      changed = true;
      this.ids[i] = FREE;
      this.s.runs = this.s.runs.filter(r => r.char !== i + 1);
      delete this.s.last[String(i + 1)];
      this.active.delete(id);
      this.firstOpen.delete(id);
    }
    this.trim();
    return changed;
  }

  /** Drops every id that is not in `present`. An empty list drops nothing: the removal guard decides about that after 10 minutes. */
  retain(present: readonly number[]): boolean {
    if (present.length === 0) return false;
    const keep = new Set(present);
    return this.drop(this.ids.filter(id => id !== FREE && !keep.has(id)));
  }

  /** Feeds one engine event. Never throws for a well-formed event. */
  onEvent(e: EngineEvent): void {
    switch (e.type) {
      case 'run-start': return this.start(e.job, e.first === true);
      case 'call': return this.call(e);
      case 'page': { const a = this.active.get(e.job.ownerCharId); if (a && e.job.kind === 'assets') a.n = e.n; return; }
      case 'swap': return this.swap(e.job, e.rows, e.flags ?? {});
      case 'probe': return this.probe(e);
      case 'pages-check': { const a = this.active.get(e.job.ownerCharId); if (a && e.job.kind === 'assets') a.run.expiresSpreadMs = e.expiresSpreadMs; return; }
      case 'places-skip': { if (e.reason === 'no_asker') { const st = this.structuresOf(e.job); if (st) st.negativeHits++; } return; }
      case 'run-end': return this.end(e);
      default: return;
    }
  }

  private indexOf(owner: number): number {
    if (owner === FREE) return 0;
    let i = this.ids.indexOf(owner);
    if (i < 0) {
      i = this.ids.indexOf(FREE); // the slot of a removed character
      if (i >= 0) this.ids[i] = owner;
      else if (this.ids.length >= MAX_CHARS) return 0;
      else i = this.ids.push(owner) - 1;
    }
    return i + 1;
  }

  private latest(job: JobId): Q20Run | null {
    const idx = job.ownerCharId === FREE ? 0 : this.ids.indexOf(job.ownerCharId) + 1;
    if (idx === 0) return null;
    for (let i = this.s.runs.length - 1; i >= 0; i--) if (this.s.runs[i]!.char === idx) return this.s.runs[i]!;
    return null;
  }

  private structuresOf(job: JobId): NonNullable<Q20Run['structures']> | null {
    if (job.kind !== 'structures') return null;
    const r = this.latest(job);
    if (!r) return null;
    return (r.structures ??= { lookups: 0, forbidden: 0, negativeHits: 0 });
  }

  private start(job: JobId, first: boolean): void {
    if (job.kind !== 'assets') return;
    const char = this.indexOf(job.ownerCharId);
    if (char === 0) return;
    this.firstOpen.delete(job.ownerCharId);
    const startMs = this.o.now();
    const run: Q20Run = {
      char, startedAt: new Date(startMs).toISOString(), finishedAt: null, durationMs: null, outcome: 'running', note: null, first, firstSyncMs: null,
      pages: null, rowsPerPage: [], totalRows: 0, calls: 0, notModified: 0, shareWaits: 0, lastModified: null, lmDistinct: 0, etagDistinct: 0,
      etagChanged: null, lmChanged: null, probes: [], flags: {}, names: null, structures: null, peakRows: 0, version: this.o.version,
    };
    this.s.runs.push(run);
    let mine = this.s.runs.filter(r => r.char === char).length;
    for (let i = 0; mine > Q20_RING && i < this.s.runs.length; ) {
      if (this.s.runs[i]!.char === char) { this.s.runs.splice(i, 1); mine--; } else i++;
    }
    this.active.set(job.ownerCharId, { run, startMs, pageRows: new Map(), pageLm: new Map(), pageEtag: new Map(), pageCached: new Map(), n: null, swapped: false });
    if (first) this.firstOpen.set(job.ownerCharId, run);
  }

  private call(e: Extract<EngineEvent, { type: 'call' }>): void {
    if (e.job.kind === 'assets' && e.call === 'page') {
      const a = this.active.get(e.job.ownerCharId);
      if (!a || e.page === null) return;
      a.run.calls += 1 + e.shareWaits;
      a.run.shareWaits += e.shareWaits;
      if (e.fromCache) a.run.notModified++;
      if (e.status !== null && e.status < 400) {
        a.pageRows.set(e.page, e.rows ?? 0);
        a.pageLm.set(e.page, e.lastModified);
        a.pageEtag.set(e.page, fnv(e.etag));
        a.pageCached.set(e.page, e.fromCache);
      }
      const held = [...a.pageRows.values()].reduce((x, y) => x + y, 0);
      a.run.peakRows = Math.max(a.run.peakRows, held);
    } else if (e.job.kind === 'asset_names' && e.call === 'lookup') {
      const r = this.latest(e.job);
      if (!r) return;
      const n = (r.names ??= { asked: 0, returned: 0, none: 0 });
      n.asked += e.asked ?? 0;
      n.returned += e.rows ?? 0;
      n.none += e.none;
    } else if (e.job.kind === 'structures' && e.call === 'structure') {
      const st = this.structuresOf(e.job);
      if (!st) return;
      st.lookups++;
      if (e.status === 403) st.forbidden++;
    }
  }

  /** A page read past X-Pages (its `call` event came first). One without rows (404, an empty list) is no page of the list: its call stays counted. */
  private probe(e: Extract<EngineEvent, { type: 'probe' }>): void {
    if (e.job.kind !== 'assets') return;
    const a = this.active.get(e.job.ownerCharId);
    if (!a) return;
    (a.run.probes ??= []).push({ page: e.page, status: e.status, rows: e.rows });
    if (!e.rows) { a.pageRows.delete(e.page); a.pageLm.delete(e.page); a.pageEtag.delete(e.page); a.pageCached.delete(e.page); }
  }

  private swap(job: JobId, rows: number, flags: Record<string, number>): void {
    if (job.kind !== 'assets') return;
    const a = this.active.get(job.ownerCharId);
    if (!a) return;
    a.swapped = true;
    a.run.peakRows = Math.max(a.run.peakRows, rows);
    // A Map: a flag named `constructor` or `__proto__` is a key like any other, never an inherited property of a plain object.
    const out = new Map<string, number>();
    for (const [k, n] of Object.entries(flags)) {
      const key = /^[A-Za-z0-9_]{1,40}$/.test(k) && (out.has(k) || out.size < MAX_FLAGS) ? k : 'other';
      out.set(key, (out.get(key) ?? 0) + n);
    }
    a.run.flags = Object.fromEntries(out);
  }

  private end(e: Extract<EngineEvent, { type: 'run-end' }>): void {
    const now = this.o.now();
    const open = this.firstOpen.get(e.job.ownerCharId);
    if (open && (e.job.kind === 'assets' || e.job.kind === 'asset_names' || e.job.kind === 'structures')) open.firstSyncMs = now - Date.parse(open.startedAt);
    if (e.job.kind !== 'assets') return;
    const a = this.active.get(e.job.ownerCharId);
    if (!a) return;
    this.active.delete(e.job.ownerCharId);
    const r = a.run;
    r.finishedAt = new Date(now).toISOString();
    r.durationMs = now - a.startMs;
    r.outcome = e.result === 'aborted' ? 'aborted' : e.result === 'failed' ? (e.incomplete === true ? 'incomplete' : 'failed') : e.upToDate === true ? 'unchanged' : 'ok';
    r.note = e.note ?? (e.result === 'failed' ? e.errorCode : null);
    const key = String(r.char);
    const seen = [...a.pageRows.keys()].sort((x, y) => x - y);
    const lm = seen.map(k => a.pageLm.get(k) ?? null);
    const etag = seen.map(k => a.pageEtag.get(k) ?? '-');
    r.pages = a.n ?? (seen.length > 0 ? seen[seen.length - 1]! : null);
    r.lmDistinct = new Set(lm).size;
    r.etagDistinct = new Set(etag).size;
    r.lastModified = seen.length === 0 ? null : r.lmDistinct <= 1 ? 'all equal' : 'differs';
    const prev = this.s.last[key];
    const cached = seen.map(k => a.pageCached.get(k) === true);
    r.lmDistinctFresh = new Set(lm.filter((_, i) => !cached[i])).size;
    r.cachedPages = seen.filter((_, i) => cached[i]);
    r.sameEtagFresh = prev ? seen.filter((k, i) => !cached[i] && etag[i] !== '-' && etag[i] === prev.etag[k - 1]) : [];
    r.rowsPerPage = seen.map(k => a.pageRows.get(k) ?? 0);
    r.totalRows = r.rowsPerPage.reduce((x, y) => x + y, 0); // every run reads all pages, an unchanged one too
    if (a.swapped && r.outcome === 'ok') {
      if (prev) {
        const diff = (f: (i: number) => boolean): number[] => Array.from({ length: Math.max(lm.length, prev.lm.length) }, (_, i) => i).filter(f).map(i => i + 1);
        r.etagChanged = diff(i => etag[i] !== prev.etag[i]);
        r.lmChanged = diff(i => lm[i] !== prev.lm[i]);
      }
      this.s.last[key] = { lm, etag, rows: r.totalRows };
    }
  }
}

// ---- the text

const when = (ms: number): string => new Date(ms).toISOString();
const list = (xs: readonly number[]): string => (xs.length === 0 ? 'none' : xs.join(', '));

/** The report: plain text, numbers only. `nowMs` is the time it was made. */
export function formatReport(s: Q20Summary, nowMs: number): string {
  const out: string[] = [
    'Assets sync report (Q20)',
    `plugin ${s.version} · made ${when(nowMs)} · numbers only: no names, no ids`,
  ];
  if (s.runs.length === 0) return `${out.join('\n')}\n\nNo sync run recorded yet.\n`;
  const chars = s.runs.reduce((m, r) => Math.max(m, r.char), 0);
  for (let c = 1; c <= chars; c++) {
    const runs = s.runs.filter(r => r.char === c);
    if (runs.length === 0) continue;
    out.push('', `c${c}`);
    runs.forEach((r, i) => {
      const head = [`run ${i + 1}`, `${r.startedAt} to ${r.finishedAt ?? '-'}`, r.durationMs === null ? '- ms' : `${r.durationMs} ms`, r.outcome];
      if (r.first) head.push(r.firstSyncMs === null ? 'first sync' : `first sync (first-sync total ${r.firstSyncMs} ms)`);
      if (r.note !== null) head.push(`note: ${r.note}`);
      out.push(`  ${head.join(' · ')}`);
      const pages = r.rowsPerPage.length === 0 ? '-' : `${r.pages ?? r.rowsPerPage.length} [${r.rowsPerPage.join(', ')}]`;
      out.push(`  assets: ${r.totalRows} rows, pages ${pages}, calls ${r.calls}, 304 ${r.notModified}, share waits ${r.shareWaits}`);
      out.push(`  last-modified: ${r.lastModified ?? '-'} (${r.lmDistinct} distinct) · etag: ${r.etagDistinct} distinct`);
      if (r.etagChanged !== null && r.lmChanged !== null) out.push(`  changed since the last swap: etag pages ${list(r.etagChanged)} · last-modified pages ${list(r.lmChanged)}`);
      if (r.lmDistinctFresh !== undefined && r.cachedPages !== undefined && r.sameEtagFresh !== undefined) {
        out.push(`  fresh pages: last-modified ${r.lmDistinctFresh} distinct · from cache: pages ${list(r.cachedPages)} · fresh with the last swap's etag: pages ${list(r.sameEtagFresh)}`);
      }
      if (r.expiresSpreadMs !== undefined || (r.probes?.length ?? 0) > 0) {
        const spread = r.expiresSpreadMs === undefined || r.expiresSpreadMs === null ? '-' : `${r.expiresSpreadMs} ms`;
        const probes = (r.probes ?? []).map(p => `page ${p.page} ${p.status ?? '-'}${p.rows === null ? '' : ` (${p.rows} rows)`}`);
        out.push(`  checks: expires spread ${spread} · probes: ${probes.length === 0 ? 'none' : probes.join(', ')}`);
      }
      const flags = Object.entries(r.flags).sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)).map(([k, n]) => `${k} ${n}`);
      out.push(`  flags: ${flags.length === 0 ? '-' : flags.join(', ')}`);
      out.push(`  names: ${r.names ? `asked ${r.names.asked}, returned ${r.names.returned}, none ${r.names.none}` : 'asked 0, returned 0, none 0'}`);
      out.push(`  structures: ${r.structures ? `lookups ${r.structures.lookups}, 403 ${r.structures.forbidden}, negative cache hits ${r.structures.negativeHits}` : 'lookups 0, 403 0, negative cache hits 0'}`);
      out.push(`  peak rows held: ${r.peakRows} · plugin ${r.version}`);
    });
  }
  return `${out.join('\n')}\n`;
}

/** `assets-sync-report-<UTC date>.txt` */
export function reportFileName(nowMs: number): string {
  return `assets-sync-report-${new Date(nowMs).toISOString().slice(0, 10)}.txt`;
}
