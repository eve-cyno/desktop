// The host's half of forgetting ESI answers: cynod keeps ESI answers on disk per plugin (partition `plugin:<id>`) and per character
// (scope `character:<id>`; a public answer has scope ""), and the host tells it what to forget. Every plugin id and mode sent here comes from
// the registry or the grant store (both keyed by the registered manifest's id), never from a plugin's message. A grant change forgets only
// character answers (mode `characters` or a list): public answers hold no character data and stay; an uninstall forgets the whole partition.
// Every call is best effort: a failure is logged by its code only (no id, no name) and never fails the caller. What a failure leaves behind
// is caught three ways: a failed grant-change forget is kept in memory (`EsiForgets`, bounded) and sent again at every cynod start until it
// succeeds, and after a short delay (a bounded number of rounds) when it timed out; after the first registry scan the host sends
// `esi.keepPartitions` (every unregistered plugin's partition goes) and `esi.forget` of every character for every registered plugin whose
// grant has no characters. A failed narrowing (fewer characters, not none) is lost when the app quits before cynod answers it.
import type { Granted, GrantRecord } from './grants';

export type EsiCall = (method: string, params: unknown) => Promise<unknown>;

/** What `esi.forget` drops in a plugin's partition: `'all'` the whole partition, `'characters'` every character's answers (public ones
 * stay), a list only those characters' answers. */
export type EsiForget = 'all' | 'characters' | number[];

const codeOf = (e: unknown): string => {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === 'string' && /^[a-z_]{1,40}$/.test(c) ? c : 'error';
};

/**
 * What a grant change takes away from the plugin's character access, so the cached answers of it must go: `'characters'` every
 * character's answers in the partition, a list only those characters', `null` nothing. Public answers never go: they hold no character data.
 * - A plugin that saw every character and now sees fewer (or none): every character (the host does not know which characters it read).
 * - A plugin that loses its Characters grant (a revoke, or an update whose manifest asks for none): every character, so an answer a failed
 *   earlier forget left behind goes too.
 * - A plugin whose selected characters lose some: only those.
 */
export function charactersLost(prev: Granted | undefined, next: Granted): 'characters' | number[] | null {
  if (!prev || prev.characters === 'none' || next.characters === 'all') return null;
  if (prev.characters === 'all' || next.characters === 'none') return 'characters';
  const lost = prev.selected.filter(id => Number.isSafeInteger(id) && id > 0 && !next.selected.includes(id));
  return lost.length > 0 ? [...new Set(lost)] : null;
}

/** `esi.forget` for the plugin (`EsiForget`, the whole partition by default). Rejects as the call does; the caller decides. */
export function forgetEsi(call: EsiCall, pluginId: string, what: EsiForget = 'all'): Promise<unknown> {
  if (what === 'all') return call('esi.forget', { pluginId });
  if (what === 'characters') return call('esi.forget', { pluginId, mode: 'characters' });
  return call('esi.forget', { pluginId, characterIds: what });
}

/** How many failed forgets `EsiForgets` keeps: plugins (the oldest goes first), and characters per plugin (past it, every character). */
export const RETRY_LIMITS = { plugins: 256, characters: 64 };

/**
 * A forget that timed out (cynod still starting: it answers nothing until its cache index is read; or a slow disk) is sent again after
 * `delayMs`, at most `rounds` delayed rounds in a row (a success or a cynod start resets the count). cynod writes no ready line, and
 * `cynod.started` fires at the process spawn, before cynod serves: this is what covers a start slower than the 5 s call limit.
 */
export const RETRY_LATER = { delayMs: 10_000, rounds: 3 };

export type EsiForgetTiming = {
  setTimer?: (fn: () => void, ms: number) => unknown; clearTimer?: (t: unknown) => void; delayMs?: number; rounds?: number;
};

type Kept = { what: 'all' | 'characters' | Set<number>; seq: number };

/**
 * Sends `esi.forget` and keeps what failed, in memory, to send again (`retry`, at every cynod start, and after a delay when it timed out).
 * Failures of the same plugin merge: characters add up, `'characters'` covers them, the whole partition covers everything, and past
 * `limits.characters` every character goes (a superset: only cached, re-fetchable answers). Past `limits.plugins` the oldest entry is
 * dropped with a log line. A forget that succeeds, by any path, clears the kept entry of its plugin as far as it covers it, but never an
 * entry kept after it was sent.
 */
export class EsiForgets {
  private failed = new Map<string, Kept>();
  private seq = 0;
  private timer: unknown;
  private laterRounds = 0;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (t: unknown) => void;
  private readonly later: { delayMs: number; rounds: number };
  constructor(private readonly call: EsiCall, private readonly limits = RETRY_LIMITS, timing: EsiForgetTiming = {}) {
    this.setTimer = timing.setTimer ?? ((fn, ms) => setTimeout(fn, ms).unref());
    this.clearTimer = timing.clearTimer ?? (t => clearTimeout(t as NodeJS.Timeout));
    this.later = { delayMs: timing.delayMs ?? RETRY_LATER.delayMs, rounds: timing.rounds ?? RETRY_LATER.rounds };
  }

  /** Never rejects: a failure is logged (`ESI_FORGET_FAILED <code>`) and kept for `retry`; a timeout also schedules a delayed retry. */
  async forget(pluginId: string, what: EsiForget = 'all'): Promise<void> {
    try { await this.send(pluginId, what); }
    catch (e) {
      const code = codeOf(e);
      console.warn('ESI_FORGET_FAILED', code);
      this.keep(pluginId, what);
      if (code === 'timeout') this.retryLater();
    }
  }

  /** Sends one forget and, when it succeeds, clears what it covers. Rejects as the call does and keeps nothing (the uninstall's forget). */
  async send(pluginId: string, what: EsiForget = 'all'): Promise<unknown> {
    const sent = ++this.seq;
    const r = await forgetEsi(this.call, pluginId, what);
    this.covered(pluginId, what, sent);
    this.laterRounds = 0;
    return r;
  }

  /** Sends every kept forget again; what fails again stays. */
  async retry(): Promise<void> {
    const due = [...this.failed];
    this.failed.clear();
    await Promise.all(due.map(([id, k]) => this.forget(id, k.what instanceof Set ? [...k.what] : k.what)));
  }

  /** cynod (re)started: a delayed round is replaced by this one, and the count of delayed rounds starts again. */
  restarted(): Promise<void> {
    if (this.timer !== undefined) { this.clearTimer(this.timer); this.timer = undefined; }
    this.laterRounds = 0;
    return this.retry();
  }

  /** What waits for a retry (tests): plugin id -> 'all', 'characters' or the character ids. */
  pending(): Record<string, 'all' | 'characters' | number[]> {
    return Object.fromEntries([...this.failed].map(([id, k]) => [id, k.what instanceof Set ? [...k.what] : k.what]));
  }

  private retryLater(): void {
    if (this.timer !== undefined || this.laterRounds >= this.later.rounds) return;
    this.laterRounds++;
    this.timer = this.setTimer(() => { this.timer = undefined; void this.retry(); }, this.later.delayMs);
  }

  private covered(pluginId: string, what: EsiForget, sent: number): void {
    const k = this.failed.get(pluginId);
    if (!k || k.seq > sent) return; // kept after this forget was sent: cynod may have cached again since
    if (what === 'all' || (what === 'characters' && k.what !== 'all')) { this.failed.delete(pluginId); return; }
    if (!(k.what instanceof Set) || !Array.isArray(what)) return; // a list never covers every character, nor the whole partition
    for (const id of what) k.what.delete(id);
    if (k.what.size === 0) this.failed.delete(pluginId);
  }

  private keep(pluginId: string, what: EsiForget): void {
    const had = this.failed.get(pluginId)?.what;
    this.failed.delete(pluginId); // re-inserted last: the oldest entry is the first to go
    let next: Kept['what'];
    if (what === 'all' || had === 'all') next = 'all';
    else if (what === 'characters' || had === 'characters') next = 'characters';
    else {
      const s = new Set([...(had ?? []), ...what]);
      next = s.size <= this.limits.characters ? s : 'characters';
    }
    this.failed.set(pluginId, { what: next, seq: ++this.seq });
    while (this.failed.size > this.limits.plugins) {
      this.failed.delete(this.failed.keys().next().value as string);
      console.warn('ESI_FORGET_RETRY_DROPPED');
    }
  }
}

type GrantSource = { onChange(fn: (id: string, kind: 'set' | 'revoke', prev: GrantRecord | undefined) => void): void; get(id: string): GrantRecord | undefined };

/**
 * Follows the grant store: when a record changes so that the plugin sees fewer characters (`charactersLost`), their cached ESI answers are
 * forgotten (only character answers: public ones stay). This covers a Characters revoke (`PluginRegistry.revoke`), a narrowed selection
 * in a permission prompt and an update that drops the Characters permission. A deleted record (an uninstall: its step 2 forgets the whole
 * partition) is left to the uninstall.
 * A failed forget is kept by the returned `EsiForgets` (pass one to share it).
 */
export function forgetOnGrantChange(grants: GrantSource, call: EsiCall | EsiForgets): EsiForgets {
  const forgets = call instanceof EsiForgets ? call : new EsiForgets(call);
  grants.onChange((id, _kind, prev) => {
    const next = grants.get(id);
    if (!next) return; // deleted
    const lost = charactersLost(prev?.granted, next.granted);
    if (lost === null) return;
    void forgets.forget(id, lost);
  });
  return forgets;
}

/** `esi.keepPartitions` with the registered plugins (sent once, after the first registry scan): every other plugin's cached answers go. */
export async function keepEsiPartitions(call: EsiCall, pluginIds: string[]): Promise<void> {
  try { await call('esi.keepPartitions', { pluginIds }); }
  catch (e) { console.warn('ESI_KEEP_FAILED', codeOf(e)); }
}

/**
 * Wires the forgetting for the plugin host: grant changes forget (`forgetOnGrantChange`), every `cynod.started` resends what failed (`restarted`; a
 * timed-out forget is also resent after a short delay), and `onFirstScan` (the registry's first scan) sends `esi.keepPartitions` with the
 * registered ids and `esi.forget` of every character for every registered plugin whose grant has no characters (no record counts as none):
 * a revoke or an update to none whose forget failed before the last quit. Its public answers stay.
 */
export function wireEsiCache(grants: GrantSource, call: EsiCall, events: { on(event: 'cynod.started', fn: () => void): unknown }, timing?: EsiForgetTiming): { forgets: EsiForgets; onFirstScan(ids: string[]): Promise<void> } {
  const forgets = forgetOnGrantChange(grants, new EsiForgets(call, RETRY_LIMITS, timing));
  events.on('cynod.started', () => { void forgets.restarted(); });
  return {
    forgets,
    onFirstScan: async ids => {
      const none = ids.filter(id => (grants.get(id)?.granted.characters ?? 'none') === 'none');
      await Promise.all([keepEsiPartitions(call, ids), ...none.map(id => forgets.forget(id, 'characters'))]);
    },
  };
}

/** For the uninstall's log line: the code of a failed `esi.forget`. */
export const esiErrorCode = codeOf;
