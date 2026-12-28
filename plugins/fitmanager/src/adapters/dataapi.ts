// Data API adapter (the search session): community fits through dataapi.call.
// Only search() sends list_fits, and only after an explicit search. No argument holds a character id or name; the local filters (fits:, owner:) are
// never sent. Attribution and author are kept whole in Provenance. Query results live in page memory (LRU 50); copies go to the store via the caller.
import type { DataApiAttribution, DataApiNamespace, DataApiResult, DataApiTool } from '@eve-cyno/plugin-api';
import type { Provenance } from '../logic/model.js';
import { sourceLabel } from '../logic/sources.js';
import { t } from '../logic/strings.js';
import type { StringId } from '../logic/strings.js';

export interface SearchQuery { words: string[]; ship?: string; tag?: string; source?: string; owner?: string; fits?: string }
export interface Hit { fitId: string; ship: string; name: string; tags: string[]; provenance: Provenance }
export type ErrorOutcome = {
  kind: 'quota' | 'rateLimited' | 'keyRequired' | 'keyRejected' | 'offline' | 'off';
  id: StringId; text: string; chip?: string; seconds?: number; retryAt?: number;
};
/** The optional undefined members let a caller read id/text/chip without narrowing first. */
type NoError = { id?: undefined; text?: undefined; chip?: undefined; seconds?: undefined; retryAt?: undefined };
export type SearchOutcome = ({ kind: 'results'; hits: Hit[]; attribution: DataApiAttribution[] } & NoError) | ErrorOutcome;
export type CopyOutcome =
  | { kind: 'copy'; eft: string; name: string; ship: string; tags: string[]; provenance: Provenance }
  | { kind: 'gone'; id: 'fm.lb.14'; badge: string; text: string }
  | ErrorOutcome;
export type RecheckOutcome =
  | { kind: 'listed'; provenance: Provenance }
  | { kind: 'gone'; id: 'fm.lb.14'; badge: string; text: string }
  | ErrorOutcome;

export interface DataApiAdapterDeps {
  dataapi?: Pick<DataApiNamespace, 'tools' | 'call' | 'status'>;
  settings: { get(): Promise<Record<string, unknown>> };
  clock: { now(): number };
  online(): boolean;
  /** Called before each data API call of a list of chunks (the host budget's room): a long fit's calls follow the host's pace. */
  pace?(): Promise<void>;
}
/** The answer of `appraise_items` read from its text. `unit`: the price of one item by name; `unpriced`: the item types the market data has no price for; `source`: the name the answer gives its figure ("ESI average prices"), absent when it gives none. */
export type AppraiseOutcome = { kind: 'priced'; total: number; unpriced: number; units: Array<{ name: string; unit: number }>; source?: string } | { kind: 'unavailable' };
export interface DataApiAdapter {
  /** Prices a list of `Name xN` lines (the open fit's items and nothing else), in chunks of APPRAISE_CHUNK, one call each, and sums them. Any failure of any chunk is `unavailable` (never a partial figure); so is a list with nothing priced. The editor never waits for it. */
  appraise(lines: string[]): Promise<AppraiseOutcome>;
  search(query: SearchQuery): Promise<SearchOutcome>;
  fetchCopy(fitId: string): Promise<CopyOutcome>;
  recheck(fitId: string, sourceName: string): Promise<RecheckOutcome>;
  pausedFor(): number;
}

// ---- NOT VERIFIED: the call shape of list_fits / get_fits and the `data` shape of their answers. Everything that depends on it is in this block. ----
// Argument names are from eve-cyno-data llms-full.txt (list_fits: source, ship_name, tag, filament_type, limit; get_fits: fit_id, include_eft). Free text
// has no documented list_fits argument (the HTTP layer has `q`); it is sent as `q` and dropped by the schema filter if the live tools() lacks it.
const LIST_TOOL = 'list_fits';
const GET_TOOL = 'get_fits';
function listArguments(q: SearchQuery): Record<string, unknown> {
  const a: Record<string, unknown> = {};
  const words = q.words.map((w) => w.trim()).filter((w) => w !== '').join(' ');
  if (words !== '') a.q = words;
  if (q.ship) a.ship_name = q.ship;
  if (q.tag) a.tag = q.tag;
  if (q.source) a.source = q.source;
  return a;
}
const copyArguments = (fitId: string): Record<string, unknown> => ({ fit_id: fitId, include_eft: true });
interface RawFit {
  fit_id?: unknown; ship_name?: unknown; name?: unknown; tags?: unknown; source?: unknown; source_url?: unknown; author?: unknown; license?: unknown; eft?: unknown;
  attribution?: { source?: unknown; source_url?: unknown; author?: unknown; license?: unknown };
}
function rawFits(data: unknown): RawFit[] {
  const fits = (data as { fits?: unknown } | null)?.fits;
  return Array.isArray(fits) ? (fits as RawFit[]) : [];
}
// ---- end of the unverified block ----

// ---- The text of an `appraise_items` answer without a Janice key, as the deployed data API sends it (captured 2026-11-09; test/fixtures/dataapi/appraise-real-*.json):
//   **Estimated value (ESI average prices): 354,001.10 ISK**
//   Source: EVE's average price per item from ESI (GET /markets/prices), as of ..., refreshed once a day. ...
//     Rifter x1 @ 306,732.36 = 306,732.36 ISK                      (rows, ordered by value)
//   Not recognised as EVE items (left out): Not A Real Item x1
//   No ESI average price (left out of the total): Beta x3          (known items without a price)
// and, when every known item lacks a price: `No estimate (ESI average prices): none of these items has an ESI average price.` followed by that line;
// the wording of these lines is pinned by test/fixtures/dataapi/appraise-pinned-wording.json (at the data module version it names, see the cynod test of the same fixture).
// and, when no entry names an item: `No estimate (ESI average prices): none of the 1 entry names a known EVE item (Zzzz Fake Module x1). Use exact item names ...`.
// The name in the parentheses of the first line is the source of the figure; it is read, never fixed in the plugin. Everything that reads the text is here. ----
const APPRAISE_TOOL = 'appraise_items';
/** Lines per request: the API takes a short list; a fit with more distinct types goes in chunks, one call each. */
export const APPRAISE_CHUNK = 25;
const TOTAL_LINE = /^\*\*Estimated value \(([^)]*)\): ([\d,]+(?:\.\d+)?) ISK\*\*$/m;
const NO_ESTIMATE = /^No estimate \(([^)]*)\): none of the (\d+) entr(?:y|ies)\b/m;
const NONE_PRICED = /^No estimate \(([^)]*)\): none of these items has an ESI average price\.$/m;   // every item named a known type, none has a price: the unpriced ones follow on their own lines
const ROW_LINE = /^ {2}(.+) x[\d,]+ @ ([\d,]+(?:\.\d+)?) = [\d,]+(?:\.\d+)? ISK$/gm;
const LEFT_OUT = /^(?:No ESI average price \(left out of the total\)|Not recognised as EVE items \(left out\)): (.+)$/gm;
const isk = (s: string): number => Number(s.replace(/,/g, ''));
/** The entries of a "left out" line: `Name xN` joined by "; ", then perhaps "and K more". */
function leftOutCount(list: string): number {
  return list.split('; ').reduce((n, part) => { const m = /^and (\d+) more$/.exec(part); return n + (m ? Number(m[1]) : 1); }, 0);
}
interface Chunk { total: number; unpriced: number; units: Array<{ name: string; unit: number }>; source: string | null }
const sourceName = (s: string | undefined): string | null => (s !== undefined && s.trim() !== '' ? s.trim() : null);
/** null: the text is neither an estimate nor the all-unknown form (a failure, an unreadable answer). The all-unknown form is a chunk with nothing priced. */
function readChunk(text: string): Chunk | null {
  const total = TOTAL_LINE.exec(text);
  if (total) {
    const units = [...text.matchAll(ROW_LINE)].map((m) => ({ name: m[1]!, unit: isk(m[2]!) }));
    const unpriced = [...text.matchAll(LEFT_OUT)].reduce((n, m) => n + leftOutCount(m[1]!), 0);
    return { total: isk(total[2]!), unpriced, units, source: sourceName(total[1]) };
  }
  const nonePriced = NONE_PRICED.exec(text);
  if (nonePriced) return { total: 0, unpriced: [...text.matchAll(LEFT_OUT)].reduce((n, m) => n + leftOutCount(m[1]!), 0), units: [], source: sourceName(nonePriced[1]) };
  const none = NO_ESTIMATE.exec(text);
  return none ? { total: 0, unpriced: Number(none[2]), units: [], source: sourceName(none[1]) } : null;
}
// ---- end of the appraise text ----

const LRU_MAX = 50;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

export function createDataApiAdapter(deps: DataApiAdapterDeps): DataApiAdapter {
  const { dataapi, settings, clock } = deps;
  const cache = new Map<string, SearchOutcome>();
  let pauseUntil = 0;
  let schema: Map<string, Set<string>> | null = null;

  async function allowed(tool: string): Promise<Set<string> | null> {
    if (!schema) {
      schema = new Map();
      try {
        for (const x of await dataapi!.tools() as DataApiTool[]) {
          const props = (x.inputSchema as { properties?: Record<string, unknown> }).properties;
          if (props) schema.set(x.name, new Set(Object.keys(props)));
        }
      } catch { /* no schema: send the arguments as built */ }
    }
    return schema.get(tool) ?? null;
  }
  async function fitted(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const ok = await allowed(tool);
    if (!ok) return args;
    return Object.fromEntries(Object.entries(args).filter(([k]) => ok.has(k)));
  }

  async function keyed(): Promise<boolean> {
    try { return (await dataapi!.status()).keyed; } catch { return false; }
  }
  const offlineOutcome = (): ErrorOutcome => ({ kind: 'offline', id: 'fm.sr.8', text: t('fm.sr.8'), chip: t('fm.chip.offline') });
  function quotaOutcome(seconds: number, isKeyed: boolean): ErrorOutcome {
    const id: StringId = isKeyed ? 'fm.sr.4.keyed' : 'fm.sr.4';
    return { kind: 'quota', id, text: t(id, { seconds }), chip: t('fm.chip.communityPaused', { seconds }), seconds, retryAt: pauseUntil };
  }

  /** Calls one tool and maps every failure to an error outcome; `ok` is the resolved result. */
  async function call(tool: string, args: Record<string, unknown>): Promise<{ ok: Extract<DataApiResult, { ok: true }> } | { err: ErrorOutcome }> {
    if (!dataapi || !deps.online()) return { err: offlineOutcome() };
    let res: DataApiResult;
    try {
      res = await dataapi.call({ tool, arguments: await fitted(tool, args) });
    } catch (e) {
      if ((e as { code?: string }).code === 'rate_limited') return { err: { kind: 'rateLimited', id: 'fm.sr.5', text: t('fm.sr.5') } };
      return { err: offlineOutcome() };
    }
    if (res.ok) return { ok: res };
    switch (res.reason) {
      case 'quota': {
        const sec = Math.max(1, Math.ceil(res.retryAfterSec ?? 60));
        pauseUntil = clock.now() + sec * 1000;
        return { err: quotaOutcome(sec, await keyed()) };
      }
      case 'key_required': return { err: { kind: 'keyRequired', id: 'fm.sr.6', text: t('fm.sr.6') } };
      case 'key_rejected': return { err: { kind: 'keyRejected', id: 'fm.sr.7', text: t('fm.sr.7') } };
      default: return { err: offlineOutcome() };   // unavailable, not_found, bad_arguments: no community answer, never read as "gone"
    }
  }

  function provenanceOf(f: RawFit, fitId: string, attribution: DataApiAttribution[]): Provenance {
    const a = f.attribution ?? {};
    const p: Provenance = { source: 'dataapi', ref: { kind: 'dataapi', fitId }, attribution: structuredClone(attribution), fetchedAt: new Date(clock.now()).toISOString() };
    const author = str(a.author) ?? str(f.author); if (author) p.author = author;
    const sourceName = str(a.source) ?? str(f.source); if (sourceName) p.sourceName = sourceName;
    const sourceUrl = str(a.source_url) ?? str(f.source_url); if (sourceUrl) p.sourceUrl = sourceUrl;
    const license = str(a.license) ?? str(f.license); if (license) p.license = license;
    return p;
  }
  /** The stored source key of a fit the session has already seen in a search, or '' when none. Newest result set first; read-only, the cache order is not touched. */
  function knownSource(fitId: string): string {
    for (const o of [...cache.values()].reverse()) {
      if (o.kind !== 'results') continue;
      const name = o.hits.find((x) => x.fitId === fitId)?.provenance.sourceName;
      if (name) return name;
    }
    return '';
  }
  const noLongerListed = (source: string) => ({ kind: 'gone' as const, id: 'fm.lb.14' as const, badge: t('fm.bd.noLongerListed'), text: t('fm.lb.14', { source: sourceLabel(source) ?? t('fm.tr.community') }) });

  return {
    async appraise(lines) {
      if (lines.length === 0) return { kind: 'unavailable' };
      let total = 0; let unpriced = 0; let source: string | null = null;
      const units: Array<{ name: string; unit: number }> = [];
      for (let i = 0; i < lines.length; i += APPRAISE_CHUNK) {
        if (this.pausedFor() > 0) return { kind: 'unavailable' };
        try { await deps.pace?.(); } catch { return { kind: 'unavailable' }; }
        const r = await call(APPRAISE_TOOL, { items: lines.slice(i, i + APPRAISE_CHUNK).join('\n') });
        const chunk = 'err' in r ? null : readChunk(r.ok.text);
        if (chunk === null) return { kind: 'unavailable' };             // one chunk failed: the whole price is not available
        total += chunk.total; unpriced += chunk.unpriced; units.push(...chunk.units); source ??= chunk.source;
      }
      if (units.length === 0) return { kind: 'unavailable' };              // nothing in the list has a price
      return { kind: 'priced', total: Math.round(total * 100) / 100, unpriced, units, ...(source === null ? {} : { source }) };
    },

    pausedFor: () => Math.max(0, Math.ceil((pauseUntil - clock.now()) / 1000)),

    async search(query) {
      const s = await settings.get();
      if (s.communitySearch === false) return { kind: 'off', id: 'fm.sr.12', text: t('fm.sr.12') };
      if (!dataapi || !deps.online()) return offlineOutcome();
      const left = this.pausedFor();
      if (left > 0) return quotaOutcome(left, await keyed());
      const args = listArguments(query);
      const key = JSON.stringify(args);
      const hit = cache.get(key);
      if (hit) { cache.delete(key); cache.set(key, hit); return hit; }
      const r = await call(LIST_TOOL, args);
      if ('err' in r) return r.err;
      const attribution = r.ok.attribution;
      const hits: Hit[] = [];
      for (const f of rawFits(r.ok.data)) {
        const fitId = str(f.fit_id);
        if (!fitId) continue;
        hits.push({
          fitId, ship: str(f.ship_name) ?? '', name: str(f.name) ?? '',
          tags: Array.isArray(f.tags) ? f.tags.filter((x): x is string => typeof x === 'string') : [],
          provenance: provenanceOf(f, fitId, attribution),
        });
      }
      const out: SearchOutcome = { kind: 'results', hits, attribution };
      cache.set(key, out);
      if (cache.size > LRU_MAX) cache.delete(cache.keys().next().value as string);
      return out;
    },

    async fetchCopy(fitId) {
      const r = await call(GET_TOOL, copyArguments(fitId));
      if ('err' in r) return r.err;
      const f = rawFits(r.ok.data).find((x) => x.fit_id === fitId);
      const eft = f && str(f.eft);
      if (!f || !eft) return noLongerListed(f ? (str(f.attribution?.source) ?? str(f.source) ?? '') : knownSource(fitId));
      return {
        kind: 'copy', eft, name: str(f.name) ?? '', ship: str(f.ship_name) ?? '',
        tags: Array.isArray(f.tags) ? f.tags.filter((x): x is string => typeof x === 'string') : [],
        provenance: provenanceOf(f, fitId, r.ok.attribution),
      };
    },

    async recheck(fitId, sourceName) {
      const r = await call(GET_TOOL, { fit_id: fitId, include_eft: false });
      if ('err' in r) return r.err;
      const f = rawFits(r.ok.data).find((x) => x.fit_id === fitId);
      if (!f) return noLongerListed(sourceName);
      return { kind: 'listed', provenance: provenanceOf(f, fitId, r.ok.attribution) };
    },
  };
}
