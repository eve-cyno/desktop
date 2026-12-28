// What each plugin has used of the AI: one row per plugin per local day, kept 70 days (<userData>/ai/usage.json, {version: 1, days, warned}).
// All calendar logic is LOCAL time: the week starts Monday 00:00, the month on the 1st 00:00. Tokens and cost only: no prompt, no answer, no key.
// `warned` holds, per plugin, the local month (YYYY-MM) in which its 80 % warning was already given, so it fires once a month, restarts included.
// A missing or broken file gives an empty store; a failed write is logged by its code only and keeps the row in memory.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { readJsonDetailed, writeFileAtomic } from '../atomicfile';

/** `cli`: some of the requests went through the user's own Claude Code (the page marks those rows; `estimated` alone also covers a provider that reports no counts). `unpriced`: how many of the requests had no price (their cost is not in `costUsd`); a cost with `unpriced > 0` is partial, a null cost with requests is "no price". */
export type UsageRow = { requests: number; inputTokens: number; outputTokens: number; costUsd: number | null; estimated: boolean; unpriced: number; cli: boolean };
type UsageFile = { version: 1; days: Record<string, Record<string, UsageRow>>; warned: Record<string, string> };

const KEEP_DAYS = 70;
const MAX_ID = 256;
const MAX_PLUGINS_PER_DAY = 512;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;

const pad = (n: number): string => String(n).padStart(2, '0');
const dayKey = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const monthKey = (d: Date): string => dayKey(d).slice(0, 7);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const zero = (): UsageRow => ({ requests: 0, inputTokens: 0, outputTokens: 0, costUsd: null, estimated: false, unpriced: 0, cli: false });

/** Adds `b` to `a`. The cost is the sum of the costs that are known (null only when none is): a request with no price adds nothing to it. */
function add(a: UsageRow, b: UsageRow): void {
  a.requests += b.requests;
  a.inputTokens += b.inputTokens;
  a.outputTokens += b.outputTokens;
  if (b.costUsd !== null) a.costUsd = (a.costUsd ?? 0) + b.costUsd;
  a.estimated = a.estimated || b.estimated;
  a.cli = a.cli || b.cli;
  a.unpriced += b.unpriced;
}

function cleanRow(v: unknown): UsageRow | null {
  if (!isObj(v) || !count(v.requests) || !count(v.inputTokens) || !count(v.outputTokens)) return null;
  const cost = v.costUsd === null ? null : count(v.costUsd) ? v.costUsd : undefined;
  if (cost === undefined) return null;
  // A row from before `unpriced` existed: a null cost meant every request was unpriced; a known cost is taken as complete.
  const unpriced = count(v.unpriced) && v.unpriced <= v.requests ? v.unpriced : cost === null ? v.requests : 0;
  return { requests: v.requests, inputTokens: v.inputTokens, outputTokens: v.outputTokens, costUsd: cost, estimated: v.estimated === true, unpriced, cli: v.cli === true };
}

function parse(v: unknown): UsageFile {
  const out: UsageFile = { version: 1, days: {}, warned: {} };
  const o = v as Record<string, unknown>;
  if (isObj(o.days)) {
    for (const [day, plugins] of Object.entries(o.days)) {
      if (!DAY_RE.test(day) || !isObj(plugins)) continue;
      const rows: Record<string, UsageRow> = {};
      for (const [id, raw] of Object.entries(plugins)) {
        const row = cleanRow(raw);
        if (row && id.length > 0 && id.length <= MAX_ID && Object.keys(rows).length < MAX_PLUGINS_PER_DAY) rows[id] = row;
      }
      if (Object.keys(rows).length > 0) out.days[day] = rows;
    }
  }
  if (isObj(o.warned)) for (const [id, m] of Object.entries(o.warned)) if (typeof m === 'string' && MONTH_RE.test(m) && id.length <= MAX_ID) out.warned[id] = m;
  return out;
}

export class UsageStore {
  private data: UsageFile = { version: 1, days: {}, warned: {} };
  private readOnly = false; // the file was busy (Windows lock): left alone, this session's rows stay in memory
  private fns: (() => void)[] = [];

  constructor(private readonly file: string, private readonly now: () => Date = () => new Date()) {
    const r = readJsonDetailed(file, v => isObj(v) && v.version === 1);
    if (r.status === 'busy') { this.readOnly = true; console.warn('ai usage: file busy, usage stays in memory this session'); }
    else if (r.status === 'ok') this.data = parse(r.value);
  }

  /**
   * Adds one request to today's row of the plugin. A row is per plugin and day: the provider and the model are not kept (the caps and the
   * Settings page count a plugin's whole use). `costUsd` is null when the model has no known price.
   */
  record(pluginId: string, _providerId: string, _model: string, t: { input: number; output: number; estimated: boolean; cli?: boolean }, costUsd: number | null): void {
    if (!pluginId || pluginId.length > MAX_ID) return;
    const today = this.now();
    const day = (this.data.days[dayKey(today)] ??= {});
    if (!(pluginId in day) && Object.keys(day).length >= MAX_PLUGINS_PER_DAY) return;
    const known = costUsd !== null && Number.isFinite(costUsd);
    add(day[pluginId] ??= zero(), { requests: 1, inputTokens: Math.max(0, t.input) || 0, outputTokens: Math.max(0, t.output) || 0, costUsd: known ? costUsd : null, estimated: t.estimated, unpriced: known ? 0 : 1, cli: t.cli === true });
    const cutoff = new Date(today.getFullYear(), today.getMonth(), today.getDate() - KEEP_DAYS);
    for (const d of Object.keys(this.data.days)) if (d < dayKey(cutoff)) delete this.data.days[d];
    this.save();
    this.changed();
  }

  /** From Monday 00:00 local up to, not including, the next Monday. */
  week(pluginId: string): UsageRow {
    const n = this.now();
    const monday = new Date(n.getFullYear(), n.getMonth(), n.getDate() - ((n.getDay() + 6) % 7));
    const next = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 7);
    return this.sum(pluginId, d => d >= dayKey(monday) && d < dayKey(next));
  }

  /** From the 1st 00:00 local of this month. */
  month(pluginId: string): UsageRow {
    const m = monthKey(this.now());
    return this.sum(pluginId, d => d.startsWith(m));
  }

  monthTokens(pluginId: string): number {
    const m = this.month(pluginId);
    return m.inputTokens + m.outputTokens;
  }

  /**
   * True once per plugin per local month: the first time the month's tokens are at or above 80 % of `capTokens`. The answer is saved before it
   * is returned, so a restart does not warn again. A cap of 0 or less never warns.
   */
  takeWarning(pluginId: string, capTokens: number): boolean {
    if (!(capTokens > 0) || this.monthTokens(pluginId) * 5 < capTokens * 4) return false;
    const m = monthKey(this.now());
    if (this.data.warned[pluginId] === m) return false;
    this.data.warned[pluginId] = m;
    this.save();
    return true;
  }

  /** The local date of the next month start, YYYY-MM-DD. */
  resetsOn(): string {
    const n = this.now();
    return dayKey(new Date(n.getFullYear(), n.getMonth() + 1, 1));
  }

  forgetPlugin(pluginId: string): void {
    let changed = pluginId in this.data.warned;
    delete this.data.warned[pluginId];
    for (const [day, rows] of Object.entries(this.data.days)) {
      if (!(pluginId in rows)) continue;
      delete rows[pluginId];
      if (Object.keys(rows).length === 0) delete this.data.days[day];
      changed = true;
    }
    if (changed) { this.save(); this.changed(); }
  }

  /** Settings > AI follows the numbers: called after a request was recorded or a plugin was forgotten. */
  onChange(fn: () => void): void { this.fns.push(fn); }

  private changed(): void { for (const fn of this.fns) try { fn(); } catch { /* a listener must not stop the store */ } }

  private sum(pluginId: string, inRange: (day: string) => boolean): UsageRow {
    const total = zero();
    for (const [day, rows] of Object.entries(this.data.days)) if (inRange(day) && rows[pluginId]) add(total, rows[pluginId]);
    return total;
  }

  private save(): void {
    if (this.readOnly) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      writeFileAtomic(this.file, JSON.stringify(this.data) + '\n');
    } catch (e) { console.warn(`ai usage: saving failed (${(e as { code?: string })?.code ?? 'error'})`); }
  }
}
