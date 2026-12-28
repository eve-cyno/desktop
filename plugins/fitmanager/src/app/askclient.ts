// The ask client: the Fit window's side of `evecyno.aichat`. askInfo, askStart, askReply, askCancel and askStatus over the services port, the
// one-ask-at-a-time state of the field (states only, no texts: the view draws them), the ask registry of the service, and the ask ids in `asks:v1`.
// PRIVACY: the ask text goes to askStart and nowhere else: this module keeps none of it (not in state, not in storage, not in a log). A fit or a character crosses only as a
// session ref. `asks:v1` holds ask ids and nothing else. It makes no console output.
// QUIET: building the client calls nothing. Nothing reaches the host or a service until the view calls focus() (the ask bar is drawn from `capabilities().services` and askInfo
// is called on the first focus, then at most once a minute: so that no page load pays for it), so a page without AI Chat makes no askInfo call and no service call.
import type { StorageNamespace } from '@eve-cyno/plugin-api';
import type { ServicesPort } from '../host.js';
import {
  ASK_TEXT_MAX, aqOfUpdate, askBlock, askStartParams, isActive, selectionRefOf, unsharedCharacters, withoutThem,
  type AskBlock, type AskContext, type AskRefs, type Availability, type AskView,
} from '../logic/ask.js';
import { groupByAsk, type AskGroup, type Proposal } from '../logic/proposals.js';
import { cleanLine, cleanText } from '../pages/sanitize.js';
import type { AskUpdate } from '../service/types.js';
import type { JobCounts } from '../service/tools-char.js';
import { AICHAT_INTERFACE, type Assist } from './assist.js';

export type { JobCounts };
export const ASKS_KEY = 'asks:v1';
/** The attested id of the plugin that provides `evecyno.aichat` (the consumer of every askUpdate and proposalSubmit). */
export const AICHAT_PLUGIN = 'dev.evecyno.aichat';
const CHECK_MS = 60_000;
const MAX_STORED = 20;
const ID_MAX = 64;
const REASON_MAX = 200;

export interface AskClientState { availability: Availability; ask: AskView | null; job: JobCounts | null }

export interface AskStartRequest {
  /** The user's own words. Sent to askStart, kept nowhere. */
  text: string;
  context: AskContext;
  /** True only when the view got it from a trusted click or Enter (isTrusted). Anything else is refused. */
  trusted: boolean;
  /** The answer to the share question: share the characters until Fit manager closes, or ask without them. Absent: the client asks for it (needs_choice) and sends nothing. */
  unshared?: 'share' | 'without';
  /** For 'share': the character ids the share question showed (from needs_choice). Only these are shared; a set that grew since asks again and shares nothing. */
  confirmed?: readonly number[];
}
export type StartOutcome =
  | { status: 'started'; askId: string }
  | { status: 'needs_choice'; characterIds: number[] }
  | { status: 'refused'; reason: 'untrusted' | 'hidden' | 'busy' | 'blocked'; block?: AskBlock }
  | { status: 'failed' };
export type ReplyOutcome = 'sent' | 'refused' | 'stopped' | 'failed';

export interface AskClientDeps {
  /** Only `call` is used, and only after focus(). */
  services: Pick<ServicesPort, 'call'>;
  assist: Assist;
  storage?: Pick<StorageNamespace, 'get' | 'set'>;
  now(): number;
}

export interface AskClient {
  /** `unknown` until the first focus; `hidden` means nothing is drawn. */
  availability(): Availability;
  /** AI Chat is in `capabilities().services` (the signal that draws the ask bar); no askInfo is needed for it. */
  listed(): boolean;
  state(): AskClientState;
  subscribe(fn: () => void): () => void;
  /**
   * At page start: reads `capabilities().services` once (a cheap host lookup that starts nothing) and tells whether AI Chat is listed, which is the only thing that draws the ask bar. It
   * calls no service. When ask ids of an earlier page are stored and AI Chat is listed it goes on like focus() (the ask may still run). Later calls answer from the first read.
   */
  detect(): Promise<boolean>;
  /**
   * The view calls this when the window gains focus (and the first time the bar could be drawn). It reads `capabilities().services` and, only if AI Chat is listed, calls
   * askInfo; both at most once a minute. The first pass with AI Chat ready also takes up an ask of an earlier page (askStatus per stored id).
   */
  focus(): Promise<Availability>;
  start(req: AskStartRequest): Promise<StartOutcome>;
  /** An empty text goes on without an answer (the fallback of 13.2). Needs a trusted click or Enter. A reply while another is on its way is `refused` and sends nothing. */
  reply(text: string, trusted: boolean): Promise<ReplyOutcome>;
  /** The ask reads as cancelled at once. Arrived proposals stay. */
  cancel(): Promise<void>;
  /** For a running job: reads the counts of the batch the ask started from the job itself. Null without a job or when it cannot be read; the last counts stay. */
  refreshJob(): Promise<JobCounts | null>;
  /** The user is done with a finished view (done, failed, cancelled, stopped). Does nothing while an ask runs. */
  dismiss(): void;
  /** The proposals that carry the id of the current ask, in arrival order. */
  proposals(): Proposal[];
  /** All proposals grouped by ask. */
  groups(): AskGroup[];
  /** Settles when the ask ids of asks:v1 written so far have landed (tests and shutdown). */
  settled(): Promise<void>;
  stop(): void;
}

// ------------------------------------------------------------------------------------------------------------------------------------------------ asks:v1

const cut = (s: string, max: number): string => { const a = Array.from(s); return a.length <= max ? s : a.slice(0, max).join(''); };
const idOf = (v: unknown): string | null => { if (typeof v !== 'string') return null; const s = cut(cleanLine(v), ID_MAX); return s === '' ? null : s; };
const codeOf = (e: unknown): string | undefined => (typeof (e as { code?: unknown } | null)?.code === 'string' ? (e as { code: string }).code : undefined);
const hides = (e: unknown): boolean => { const c = codeOf(e); return c === 'unavailable' || c === 'not_permitted'; };

/** The stored ask ids, newest last, at most 20. A missing, odd or unreadable value is none. Never throws. */
export async function readAskIds(storage: Pick<StorageNamespace, 'get'> | undefined): Promise<string[]> {
  if (!storage) return [];
  let v: unknown;
  try { v = await storage.get({ key: ASKS_KEY }); } catch { return []; }
  const raw = v !== null && typeof v === 'object' ? (v as { ids?: unknown }).ids : undefined;
  if (!Array.isArray(raw)) return [];
  const ids = raw.map(idOf).filter((x): x is string => x !== null);
  return [...new Set(ids)].slice(-MAX_STORED);
}

const chains = new WeakMap<object, Promise<void>>();
/** One queue per storage object: read, change, write. Only changes that change something are written. Never rejects. */
function changeIds(storage: Pick<StorageNamespace, 'get' | 'set'> | undefined, change: (ids: string[]) => string[]): Promise<void> {
  if (!storage) return Promise.resolve();
  const run = async (): Promise<void> => {
    try {
      const before = await readAskIds(storage);
      const after = change([...before]).slice(-MAX_STORED);
      if (after.length === before.length && after.every((x, i) => x === before[i])) return;
      await storage.set({ key: ASKS_KEY, value: { ids: after } });
    } catch { /* an id is never worth an error */ }
  };
  const next = (chains.get(storage) ?? Promise.resolve()).then(run);
  chains.set(storage, next);
  return next;
}

// ------------------------------------------------------------------------------------------------------------------------------------------------ the client

const STATES: readonly AskUpdate['state'][] = ['running', 'question', 'done', 'failed'];
/** What askStatus said, as the same kind of update askUpdate carries; null when AI Chat does not know the ask or answers something odd. */
function updateOf(askId: string, r: unknown): AskUpdate | null {
  if (r === null || typeof r !== 'object') return null;
  const o = r as Record<string, unknown>;
  const state = STATES.find((s) => s === o['state']);
  if (state === undefined) return null;
  const line = (k: string, max: number): string | undefined => (typeof o[k] === 'string' ? cut(cleanLine(o[k] as string), max) : undefined);
  const block = (k: string): string | undefined => (typeof o[k] === 'string' ? cut(cleanText(o[k] as string), ASK_TEXT_MAX) : undefined);
  const step = line('step', 200); const question = block('question'); const answer = block('answer'); const reason = line('reason', REASON_MAX);
  return { askId, state, ...(step === undefined ? {} : { step }), ...(question === undefined ? {} : { question }), ...(answer === undefined ? {} : { answer }), ...(reason === undefined ? {} : { reason }) };
}

export function createAskClient(deps: AskClientDeps): AskClient {
  const { assist, storage } = deps;
  let availability: Availability = 'unknown';
  let isListed = false;                                           // AI Chat is in capabilities().services (the signal that draws the ask bar)
  let view: AskView | null = null;
  let job: JobCounts | null = null;
  let jobToken: string | undefined;
  let cancelledHere = false;
  let starting = false;
  let replying = false;                                           // an askReply is on its way
  let checked = false; let lastCheck = 0;
  let checking: Promise<Availability> | null = null;
  let restored = false;
  let lastSeen: AskUpdate | undefined;
  const listeners = new Set<() => void>();
  const emit = (): void => { for (const fn of [...listeners]) { try { fn(); } catch { /* a view's error never reaches the client */ } } };
  /** `gesture` (plugin API 1.23.0): 'grant' on the calls that are the user's act (askStart, askReply), 'revoke' on askCancel; askInfo and askStatus carry none. */
  const call = (method: string, params: unknown, gesture?: 'grant' | 'revoke'): Promise<unknown> =>
    deps.services.call({ interface: AICHAT_INTERFACE, method, params, ...(gesture === undefined ? {} : { gesture }) });

  const failedView = (reason: string): AskView => {
    const r = cut(cleanLine(reason), REASON_MAX);
    return { askId: '', state: 'failed', failKind: r === 'cap_reached' ? 'cap_reached' : r === 'busy' ? 'busy' : 'other', reason: r };
  };
  const setAvailability = (a: Availability): void => { if (availability !== a) { availability = a; emit(); } };
  const forget = (askId: string): Promise<void> => (askId === '' ? Promise.resolve() : changeIds(storage, (ids) => ids.filter((x) => x !== askId)));

  /** An ask that ended: its id leaves asks:v1 and the service takes no more proposals for it. */
  function settle(v: AskView): void {
    if (isFinal(v.state)) {
      // cancelled stays in the registry as ended (AI Chat's forced update must still stop its job); every other end drops the entry
      if (v.state === 'cancelled') assist.service()?.asks.end(v.askId); else { assist.service()?.asks.end(v.askId); assist.service()?.asks.forget(v.askId); }
      void forget(v.askId);
    }
  }
  const isFinal = (st: AskView['state']): boolean => st === 'done' || st === 'failed' || st === 'cancelled' || st === 'stopped';
  function markStopped(askId: string): void {
    view = { askId, state: 'stopped' };
    settle(view);
    emit();
  }
  function apply(u: AskUpdate): void {
    if (view === null || view.askId !== u.askId || isFinal(view.state)) return;       // an ended ask never goes back
    if (u.jobId !== undefined) jobToken = u.jobId;
    view = aqOfUpdate(u, { cancelledHere });
    settle(view);
    emit();
    if (u.jobId !== undefined && !cancelledHere) void client.refreshJob();
  }

  const off = assist.subscribe(() => {
    if (view === null || view.askId === '') return;
    const u = assist.state().asks.find((a) => a.askId === view!.askId);
    if (u === undefined || u === lastSeen) return;
    lastSeen = u;
    apply(u);
  });

  /** `gone`: AI Chat does not know the ask (the real answer is `failed` with reason `unknown_ask`; a thrown not_found, unavailable or not_permitted means the same). `error`: it could not be asked now. */
  async function statusOf(askId: string): Promise<AskUpdate | 'gone' | 'error'> {
    try {
      const u = updateOf(askId, await call('askStatus', { askId }));
      return u === null || (u.state === 'failed' && u.reason === 'unknown_ask') ? 'gone' : u;
    } catch (e) {
      const c = codeOf(e);
      return c === 'not_found' || c === 'unavailable' || c === 'not_permitted' ? 'gone' : 'error';
    }
  }

  /** The first pass with AI Chat ready: an ask of an earlier page is looked up once per stored id and taken up again when it still runs. */
  async function restore(): Promise<void> {
    if (assist.service() === null) return;                         // the store is not open yet: look again at the next focus, drop nothing
    restored = true;
    const ids = await readAskIds(storage);
    if (ids.length === 0) return;
    let stopped: string | null = null;
    let adopted: string | null = null;
    const kept: string[] = [];
    for (const id of [...ids].reverse()) {
      const r = await statusOf(id);
      if (r === 'error') { kept.push(id); continue; }
      if (r === 'gone') { stopped ??= id; continue; }
      if ((r.state === 'running' || r.state === 'question') && adopted === null && view === null && !starting && assist.service() !== null) {
        adopted = id;
        const askedAt = assist.state().inbox.find((p) => p.askId === id)?.askedAt;
        assist.service()!.asks.register(id, { consumer: AICHAT_PLUGIN, resumed: true, ...(askedAt === undefined ? {} : { askedAt }) });
        if (r.jobId !== undefined) jobToken = r.jobId;
        view = aqOfUpdate(r);
        lastSeen = undefined;
      }
    }
    await changeIds(storage, (all) => all.filter((x) => x === adopted || kept.includes(x)));
    if (adopted === null && stopped !== null && view === null) markStopped(stopped);
    else emit();
  }

  /** A running ask is asked about again on every pass: AI Chat that stopped is shown as stopped, and an end whose push was lost is taken from the status. */
  async function recheck(): Promise<void> {
    const v = view;
    if (v === null || v.askId === '' || !isActive(v.state)) return;
    const r = await statusOf(v.askId);
    if (view !== v || r === 'error') return;
    if (r === 'gone') { markStopped(v.askId); return; }
    // askStatus has no jobId: while a job is known a running ask stays in the job state
    const shown = r.state === 'running' && jobToken !== undefined ? 'job' : r.state;
    if (r.state === 'done' || r.state === 'failed' || shown !== v.state || (r.state === 'question' && r.question !== v.question)) apply(jobToken !== undefined && r.jobId === undefined ? { ...r, jobId: jobToken } : r);
  }

  /** AI Chat is gone, off or has no provider while an ask runs: the ask is shown as stopped, the id leaves asks:v1 and the registry entry ends. */
  function stopRunning(): void { if (view !== null && view.askId !== '' && isActive(view.state)) markStopped(view.askId); }

  function refresh(): Promise<Availability> {
    if (checking) return checking;
    if (checked && deps.now() - lastCheck < CHECK_MS) return Promise.resolve(availability);
    checked = true; lastCheck = deps.now();
    checking = (async () => {
      try {
        const listed = await assist.aiAvailable();
        if (isListed !== listed) { isListed = listed; emit(); }
        if (!listed) { setAvailability('hidden'); stopRunning(); return availability; }
        try {
          const r = await call('askInfo', {});
          const o = r !== null && typeof r === 'object' ? (r as { ready?: unknown }) : {};
          setAvailability(o.ready === true ? 'ready' : 'hidden');       // needsGesture is ignored: the start brings the user's act
        } catch (e) {
          if (hides(e) || availability === 'unknown') setAvailability('hidden');
        }
        if (availability !== 'ready') stopRunning();
        if (availability === 'ready') { if (!restored) await restore(); else await recheck(); }
        if (availability === 'ready' && !restored) checked = false;   // the restore waited for the service: the next focus tries again (a field that is not ready waits its minute)
        return availability;
      } finally { checking = null; }
    })();
    return checking;
  }

  let detected = false; let detecting: Promise<boolean> | null = null;
  function detect(): Promise<boolean> {
    if (detected) return Promise.resolve(isListed);
    if (detecting) return detecting;
    detecting = (async () => {
      try {
        const listed = await assist.aiAvailable();
        detected = true;
        if (isListed !== listed) { isListed = listed; emit(); }
        if (!listed) { setAvailability('hidden'); return false; }
        if ((await readAskIds(storage)).length > 0) await refresh();       // an ask of an earlier page may still run: look it up now
        return true;
      } finally { detecting = null; }
    })();
    return detecting;
  }

  const client: AskClient = {
    availability: () => availability,
    detect,
    listed: () => isListed,
    state: () => ({ availability, ask: view, job }),
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    focus: () => refresh(),

    async start(req) {
      if (!req.trusted) return { status: 'refused', reason: 'untrusted' };
      if (availability !== 'ready') return { status: 'refused', reason: 'hidden' };
      if (starting || (view !== null && isActive(view.state))) return { status: 'refused', reason: 'busy' };
      let ctx = req.context;
      const first = askBlock(ctx, req.text);
      if (first !== null) return { status: 'refused', reason: 'blocked', block: first };
      // The share question: nothing is sent, and nobody is shared, before the user has chosen
      const unshared = unsharedCharacters(ctx, (id) => assist.share.isShared(id));
      const justShared: number[] = [];
      if (unshared.length > 0) {
        if (req.unshared === undefined) return { status: 'needs_choice', characterIds: unshared };
        if (req.unshared === 'share') {
          // only what the share question showed: a set that grew since asks again, and nobody is shared
          if (!unshared.every((id) => req.confirmed?.includes(id) === true)) return { status: 'needs_choice', characterIds: unshared };
          for (const id of unshared) { assist.share.share(id); justShared.push(id); }
        } else {
          ctx = withoutThem(ctx, unshared);
          const again = askBlock(ctx, req.text);
          if (again !== null) return { status: 'refused', reason: 'blocked', block: again };
        }
      }
      if (ctx.pilot.kind === 'character' || ctx.fits.some((f) => f.owner !== null)) assist.share.markNeeded();
      const service = assist.service();
      const undo = (): void => { for (const id of justShared) assist.share.unshare(id); };
      if (service === null) { undo(); return { status: 'failed' }; }
      starting = true;
      let result: unknown;
      // an ask over 50 fits sends one selection ref: bound to this ask right after askStart answers `started`, dropped on every other way out
      let selectionRef: string | null = null;
      const dropSelection = (): void => { if (selectionRef !== null) assist.refs.dropSelection(selectionRef); };
      // the selection ref is kept the moment it is made: a throw later in askStartParams (a character ref) still drops it
      const refs: AskRefs = {
        fitRef: (id) => assist.refs.fitRef(id),
        charRef: (id) => assist.refs.charRef(id),
        selectionRef: (fits) => (selectionRef = assist.refs.selectionRef(fits)),
      };
      try {
        // inside the try: a throw here still clears `starting` and undoes the shares of the share question
        const params = askStartParams(ctx, req.text, refs);
        selectionRef = selectionRefOf(params);
        result = await call('askStart', params, 'grant');
      } catch (e) {
        starting = false;
        undo(); dropSelection();
        if (hides(e)) { setAvailability('hidden'); view = null; emit(); } else { view = failedView(codeOf(e) ?? 'failed'); emit(); }
        return { status: 'failed' };
      }
      starting = false;
      const r = result !== null && typeof result === 'object' ? (result as { status?: unknown; askId?: unknown; reason?: unknown }) : {};
      const askId = idOf(r.askId);
      if (r.status === 'started' && askId !== null) {
        const live = assist.service();
        if (live === null) { undo(); dropSelection(); try { await call('askCancel', { askId }, 'revoke'); } catch { /* best effort: nobody here wants it */ } return { status: 'failed' }; }
        // right after askStart answers: the first askUpdate and proposal are accepted, and the selection is this ask's alone
        live.asks.register(askId, { consumer: AICHAT_PLUGIN, ...(selectionRef === null ? {} : { selectionRef }) });
        cancelledHere = false; jobToken = undefined; job = null; lastSeen = undefined;
        view = { askId, state: 'running' };
        void changeIds(storage, (ids) => [...ids.filter((x) => x !== askId), askId]);
        emit();
        return { status: 'started', askId };
      }
      undo(); dropSelection();
      switch (r.status) {
        case 'no_provider': setAvailability('hidden'); view = null; break;
        case 'needs_gesture': view = failedView('needs_gesture'); break;      // the press brought no grant: failed, with Try again
        case 'busy': view = failedView('busy'); break;
        case 'cap_reached': view = failedView('cap_reached'); break;
        case 'invalid': view = failedView(typeof r.reason === 'string' && r.reason.trim() !== '' ? r.reason : 'invalid'); break;
        default: view = failedView('invalid_answer');
      }
      emit();
      return { status: 'failed' };
    },

    async reply(text, trusted) {
      const v = view;
      // One askReply at a time. A second press while the first is on its way would mint a second grant, which ends the first one's (the ask then dies).
      if (replying || !trusted || v === null || v.state !== 'question' || Array.from(text).length > ASK_TEXT_MAX) return 'refused';
      replying = true;
      try {
        const r = await call('askReply', { askId: v.askId, text }, 'grant');
        if ((r as { status?: unknown } | null)?.status === 'ok') {
          if (view === v) { view = { askId: v.askId, state: 'running' }; emit(); }
          return 'sent';
        }
        markStopped(v.askId);
        return 'stopped';
      } catch (e) {
        if (hides(e)) { markStopped(v.askId); return 'stopped'; }
        return 'failed';
      } finally { replying = false; }
    },

    async cancel() {
      const v = view;
      if (v === null || v.askId === '' || !isActive(v.state)) return;
      cancelledHere = true;
      view = { askId: v.askId, state: 'cancelled', ...(jobToken === undefined ? {} : { jobId: jobToken }) };
      settle(view);
      emit();
      // The ask is stopped first: the grant is revoked even when the job cancel hangs or fails; a failed askCancel is tried once more.
      const svc = assist.service();
      const jobCancel = jobToken !== undefined && svc ? svc.jobs.cancel(jobToken).catch(() => undefined) : Promise.resolve(undefined);   // the forced askUpdate stops the job too
      try { await call('askCancel', { askId: v.askId }, 'revoke'); } catch {
        try { await call('askCancel', { askId: v.askId }, 'revoke'); } catch { /* the ask is cancelled here either way */ }
      }
      await jobCancel;
    },

    async refreshJob() {
      const svc = assist.service();
      if (jobToken === undefined || svc === null) return null;
      let c: JobCounts | null = null;
      try { c = await svc.jobs.counts(jobToken); } catch { c = null; }
      if (c === null) return null;
      job = { ...c };
      emit();
      return c;
    },

    dismiss() {
      if (view === null || isActive(view.state)) return;
      void forget(view.askId);
      view = null; job = null; jobToken = undefined;
      emit();
    },

    proposals() { const id = view?.askId; return id === undefined || id === '' ? [] : assist.state().inbox.filter((p) => p.askId === id); },
    groups: () => groupByAsk(assist.state().inbox),
    settled: () => (storage ? (chains.get(storage) ?? Promise.resolve()) : Promise.resolve()),
    stop() { off(); listeners.clear(); },
  };
  return client;
}
