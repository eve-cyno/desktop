// Save to game and Delete from game: the ONLY file of the plugin that calls the host's fitting writes or names their scope.
// The form and outcome rules are logic/save.ts (pure); this file adds the host: the body from the engine's toEsi before the press, the write permission,
// the hold after a refused scope, and the press itself. Rules that make the write safe:
//   - a press counts only when the browser says the user made it (`isTrusted`): a synthetic click, a proposal, a service call or a model never reaches the host;
//   - the host call is the first thing a press does (no await before it), so it runs inside the host's 1 s main-page credit; the host then shows its own confirmation;
//   - one call per press and one call at a time; nothing is ever sent again here (a POST is not idempotent), whatever the answer;
//   - an answer that is not one of the documented shapes counts as `unknown`, never as saved; `unknown` and every write that changed, or may have changed,
//     the game's list read that character's fittings again, once.
import type { EsiFittingDeleteResult, EsiFittingSaveResult, FitEsiBody, OptionalSet } from '@eve-cyno/plugin-api';
import type { EngineClient, EngineFit, EsiFitting } from '../engine/types.js';
import { needsReread, outcomeCode, reauthAfter, saveForm, type DeleteOutcome, type HostError, type SaveMode, type SaveOutcome, type SgCode } from '../logic/save.js';

/** The optional item of plugin.json (permissions.optional.esi) the writes need. */
export const WRITE_SCOPE = 'esi-fittings.write_fittings.v1';

/** The host's two write calls, as the page reads them at the press (an older host or a page without ESI has none). */
export interface FittingWrites {
  saveFitting(params: { characterId: number; fitting: FitEsiBody; replaces?: number }): Promise<EsiFittingSaveResult>;
  deleteFitting(params: { characterId: number; fittingId: number }): Promise<EsiFittingDeleteResult>;
}
export interface SaveGameDeps {
  /** The esi namespace of the host, or undefined. Read at each press, never kept. */
  esi(): Partial<FittingWrites> | undefined;
  /** permissions.get of the host (host.ts permissionsPort): the dialog asks for it when the write item is not granted. */
  permissions: { get(): Promise<{ granted: OptionalSet }> };
  engine: Pick<EngineClient, 'toEsi' | 'fromEsi' | 'render' | 'itemInfo'>;
  /** Reads that character's fittings from the game again (the app's refresh of one character). */
  reread(characterId: number): Promise<void> | void;
  /** Milliseconds clock for the memory of deleted and saved fittings (default Date.now; the page passes performance.now). */
  now?(): number;
}

/** How long Fit remembers a fitting it deleted: ESI caches the list 300 s, so a read can still show it. The host keeps the same memory (host/src/hostapi/esiwrite.ts, RECENT_MS): Fit keeps what it saved as well, and both ends are `GONE_MS`. */
export const GONE_MS = 300_000;

/** What the dialog shows and what is written: the ESI body of the fit (toEsi), the items left out and the lines of what is written. */
export interface Prepared {
  body: FitEsiBody;
  dropped: ReadonlyArray<{ typeId: number; reason: string }>;
  /** The names of the dropped items, in their order (the {list} of the left-out notice); an id the engine does not name stays out of the list. */
  droppedNames: readonly string[];
  /** The EFT lines of the fit as the game will hold it (toEsi, then fromEsi, then render). */
  lines: readonly string[];
}

/** The part of a DOM event the gate reads. */
export interface Press { readonly isTrusted: boolean }

export interface SaveRequest {
  characterId: number;
  prepared: Prepared;
  name: string;
  description: string;
  mode: SaveMode;
  fitsCharacter: boolean;
}
/** The answer of one press: the outcome code (null: nothing to show, the dialog stays as it was or the row goes), the host's answer and, for a refusal, its message. */
export interface WriteAnswer {
  code: SgCode | null;
  outcome: SaveOutcome | DeleteOutcome | HostError;
  /** A refusal: ESI's refusal text, or the host's error message for not_found and bad_params. */
  message: string;
}

export interface SaveGame {
  /** toEsi, fromEsi and render, before any press. Null when the engine cannot give the body. */
  prepare(fit: EngineFit, name: string, description: string): Promise<Prepared | null>;
  /** Asks permissions.get again; true when the write item is granted and the host has the calls. The last answer is what form() and the presses use. */
  refreshAllowed(): Promise<boolean>;
  /** The form of logic/save.ts for this character, with the write permission and the reauth hold filled in. */
  form(r: Omit<SaveRequest, 'prepared'> & { prepared: Prepared | null }): { notes: SgCode[]; canSave: boolean };
  /** The picker moved to this character: the reauth hold of another character ends (reauthAfter). */
  pick(characterId: number): void;
  /** The Save dialog opened: a reauth hold ends; the dialog asks the host again at the next press. */
  open(): void;
  /** The fittings of this character that Fit deleted in the last 300 s: they are not offered as a Replace target while the game's list may still show them. */
  gone(characterId: number): ReadonlySet<number>;
  /**
   * The fittings of a read of this character, corrected by what Fit saved and deleted in the last GONE_MS (the host's overlay rule): a deleted id is left out and a saved one
   * that the read does not list yet is added. A read that lists a saved id ends that memory. Memory only, nothing is persisted: a page reload loses it (the host's survives),
   * so the first read after a reload inside GONE_MS may show the stale list.
   */
  overlay(characterId: number, body: EsiFitting[]): EsiFitting[];
  /** A write of this page is out: every press does nothing until it answers. */
  busy(): boolean;
  /** One trusted press of Save to game: one saveFitting call. Null (and no call) when the press is not trusted, a write is out, or the form does not allow it. */
  save(ev: Press, r: SaveRequest): Promise<WriteAnswer> | null;
  /** One trusted press of Delete from game or Delete old: one deleteFitting call. Null (and no call) when the press is not trusted or a write is out. */
  remove(ev: Press, r: { characterId: number; fittingId: number }): Promise<WriteAnswer> | null;
}

const HOST_CODES = new Set(['not_permitted', 'rate_limited', 'unavailable', 'timeout', 'not_found', 'bad_params']);
const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The host's save answer as the documented union; anything else is `unknown` (the outcome is not known, so it is never shown as saved). */
export function readSave(v: unknown): SaveOutcome {
  if (!isObj(v)) return { status: 'unknown' };
  switch (v.status) {
    case 'saved': {
      if (!isId(v.fittingId)) return { status: 'unknown' };
      if (v.old === undefined) return { status: 'saved', fittingId: v.fittingId };
      return v.old === 'deleted' || v.old === 'not_deleted' || v.old === 'unknown' ? { status: 'saved', fittingId: v.fittingId, old: v.old } : { status: 'saved', fittingId: v.fittingId, old: 'unknown' };
    }
    case 'cancelled': case 'needs_reauth': case 'unknown': return { status: v.status };
    case 'refused': return { status: 'refused', message: typeof v.message === 'string' ? v.message : '' };
    default: return { status: 'unknown' };
  }
}
/** The host's delete answer as the documented union; anything else is `unknown`. */
export function readDelete(v: unknown): DeleteOutcome {
  if (!isObj(v)) return { status: 'unknown' };
  switch (v.status) {
    case 'deleted': case 'cancelled': case 'needs_reauth': case 'unknown': return { status: v.status };
    case 'refused': return { status: 'refused', message: typeof v.message === 'string' ? v.message : '' };
    default: return { status: 'unknown' };
  }
}
/** A rejected call: the host's error code (an unknown or missing code counts as `unavailable`, nothing was sent) and its message. */
function readError(e: unknown): { outcome: HostError; message: string } {
  const code = isObj(e) && typeof e.code === 'string' ? e.code : '';
  let message = isObj(e) && typeof e.message === 'string' ? e.message : '';
  // The host's not_found names what it did not find in one word (fail('not_found', 'fitting')): the refusal text would read "refused the fitting: fitting".
  if (code === 'not_found' && message === 'character') message = 'the character is not available';
  else if (code === 'not_found' && message === 'fitting') message = 'the fitting is no longer in the character\'s list';
  return { outcome: { error: (HOST_CODES.has(code) ? code : 'unavailable') as HostError['error'] }, message };
}

export function createSaveGame(deps: SaveGameDeps): SaveGame {
  let allowed = false;
  let hold: { characterId: number } | null = null;
  let out = false;
  const clock = deps.now ?? Date.now;
  const goneAt = new Map<string, number>();                           // `${characterId}:${fittingId}` -> when Fit deleted it
  const madeAt = new Map<string, { at: number; body: EsiFitting }>();   // `${characterId}:${fittingId}` -> when Fit saved it, and the ESI body it wrote

  const writes = (): Partial<FittingWrites> | undefined => { try { return deps.esi(); } catch { return undefined; } };

  /** Runs one host call that was already made, maps its answer, keeps the reauth hold and asks for the re-read. */
  async function settle(characterId: number, call: Promise<unknown>, kind: 'add' | 'replace' | 'delete', target?: number, written?: FitEsiBody): Promise<WriteAnswer> {
    let answer: WriteAnswer;
    try {
      const raw = await call;
      const outcome = kind === 'delete' ? readDelete(raw) : readSave(raw);
      answer = { code: outcomeCode(outcome, kind), outcome, message: outcome.status === 'refused' ? outcome.message : '' };
    } catch (e) {
      const { outcome, message } = readError(e);
      answer = { code: outcomeCode(outcome, kind), outcome, message };
    } finally {
      out = false;
    }
    hold = reauthAfter(hold, answer.code, characterId);
    // The host says the fitting is not in the character's list (its memory outlives a page reload): Fit does not offer it again either.
    if (target !== undefined && 'error' in answer.outcome && answer.outcome.error === 'not_found' && (kind === 'delete' || kind === 'replace') && answer.message.includes('no longer in')) goneAt.set(`${characterId}:${target}`, clock());
    // What the game lost: the deleted fitting, or the old one of a replace whose delete went through (or was already gone). A 404 on a confirmed delete reads as deleted.
    if (target !== undefined && 'status' in answer.outcome && (answer.outcome.status === 'deleted' || (answer.outcome.status === 'saved' && answer.outcome.old === 'deleted'))) goneAt.set(`${characterId}:${target}`, clock());
    if (written !== undefined && 'status' in answer.outcome && answer.outcome.status === 'saved') {
      const fittingId = answer.outcome.fittingId;
      goneAt.delete(`${characterId}:${fittingId}`);
      madeAt.set(`${characterId}:${fittingId}`, { at: clock(), body: { ...written, fitting_id: fittingId } as EsiFitting });
    }
    if (target !== undefined && 'status' in answer.outcome && (answer.outcome.status === 'deleted' || (answer.outcome.status === 'saved' && answer.outcome.old === 'deleted'))) madeAt.delete(`${characterId}:${target}`);
    if ('status' in answer.outcome && needsReread(answer.outcome)) {
      // The answer goes to the dialog now; the list is read again in the background ("Saving..." must not wait for the read).
      void (async () => { try { await deps.reread(characterId); } catch { /* the list shows its own read state */ } })();
    }
    return answer;
  }
  /** Starts the host call inside the press: no await before it. A call that throws at once is a rejected call. */
  function start(f: () => Promise<unknown>): Promise<unknown> {
    try { return Promise.resolve(f()); } catch (e) { return Promise.reject(e); }
  }

  function form(r: Omit<SaveRequest, 'prepared'> & { prepared: Prepared | null }): { notes: SgCode[]; canSave: boolean } {
    const f = saveForm({
      name: r.name, description: r.description, dropped: r.prepared?.dropped ?? [], fitsCharacter: r.fitsCharacter, writeAllowed: allowed,
      reauthNeeded: hold !== null && hold.characterId === r.characterId, mode: r.mode,
    });
    return { notes: f.notes, canSave: f.canSave && r.prepared !== null && isId(r.characterId) };
  }

  return {
    form,
    async prepare(fit, name, description) {
      try {
        const r = await deps.engine.toEsi(fit, name, description);
        const body = r.body as FitEsiBody;
        if (body.items.length === 0) return null;                  // the host refuses a fitting without items (bad_params): the dialog says it cannot be prepared
        const ids = [...new Set(r.dropped.map((d) => d.typeId))];
        const info = ids.length === 0 ? new Map<number, { name: string }>() : await deps.engine.itemInfo(ids).catch(() => new Map<number, { name: string }>());
        const droppedNames = r.dropped.flatMap((d) => { const n = info.get(d.typeId)?.name; return n === undefined ? [] : [n]; });
        const back = await deps.engine.fromEsi({ fitting_id: 0, name: body.name, description: body.description, ship_type_id: body.ship_type_id, items: body.items } as Parameters<EngineClient['fromEsi']>[0]);
        const lines = (await deps.engine.render(back.fit, name)).split(/\r?\n/).filter((l) => l.trim() !== '');
        return { body, dropped: r.dropped, droppedNames, lines };
      } catch {
        return null;
      }
    },
    async refreshAllowed() {
      let granted: OptionalSet = {};
      try { granted = (await deps.permissions.get()).granted; } catch { granted = {}; }
      const w = writes();
      allowed = granted.esi?.includes(WRITE_SCOPE) === true && typeof w?.saveFitting === 'function' && typeof w.deleteFitting === 'function';
      return allowed;
    },
    pick(characterId) { hold = reauthAfter(hold, null, characterId); },
    open() { hold = null; },
    gone(characterId) {
      const t = clock(); const out = new Set<number>();
      for (const [k, at] of [...goneAt]) {
        if (t - at > GONE_MS) { goneAt.delete(k); continue; }
        const [c, f] = k.split(':').map(Number);
        if (c === characterId && f !== undefined) out.add(f);
      }
      return out;
    },
    overlay(characterId, body) {
      const t = clock();
      for (const [k, at] of [...goneAt]) if (t - at > GONE_MS) goneAt.delete(k);
      for (const [k, e] of [...madeAt]) if (t - e.at > GONE_MS) madeAt.delete(k);
      const listed = new Set(body.map((f) => f.fitting_id));
      const isGone = (id: number): boolean => goneAt.has(`${characterId}:${id}`);
      for (const [k, e] of [...madeAt]) if (k.startsWith(`${characterId}:`) && listed.has(e.body.fitting_id)) madeAt.delete(k);   // a read that lists it agrees
      const out = body.filter((f) => !isGone(f.fitting_id));
      for (const [k, e] of madeAt) if (k.startsWith(`${characterId}:`) && !isGone(e.body.fitting_id)) out.push(e.body);
      return out;
    },
    busy: () => out,
    save(ev, r) {
      if (ev.isTrusted !== true || out) return null;
      if (!form(r).canSave) return null;
      const w = writes();
      if (typeof w?.saveFitting !== 'function') return null;
      const replace = typeof r.mode === 'object' ? r.mode.replace.fittingId : undefined;
      const fitting: FitEsiBody = { ...r.prepared.body, name: r.name, description: r.description };
      out = true;
      const call = start(() => w.saveFitting!(replace === undefined ? { characterId: r.characterId, fitting } : { characterId: r.characterId, fitting, replaces: replace }));
      return settle(r.characterId, call, replace === undefined ? 'add' : 'replace', replace, fitting);
    },
    remove(ev, r) {
      if (ev.isTrusted !== true || out || !allowed || !isId(r.characterId) || !isId(r.fittingId)) return null;
      const w = writes();
      if (typeof w?.deleteFitting !== 'function') return null;
      out = true;
      const call = start(() => w.deleteFitting!({ characterId: r.characterId, fittingId: r.fittingId }));
      return settle(r.characterId, call, 'delete', r.fittingId);
    },
  };
}
