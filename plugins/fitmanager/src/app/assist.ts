// The assist controller: the one place that owns what the evecyno.fit service needs in a page session: the session refs, the character share gate,
// the scratch drafts, the proposals inbox (loaded and pruned at start) and the service itself. It is inert: it registers no host handler (the page boot does, boot.ts) and
// it makes no service call. Without AI Chat nobody calls the handlers, so none of this is ever used and nothing is drawn. Views read `state()`.
import type { EngineClient, SkillInput } from '../engine/types.js';
import { MAX_PENDING, heldByUsable, prune, type Proposal } from '../logic/proposals.js';
import type { SourceChoice } from '../logic/skillsource.js';
import type { ServicesPort } from '../host.js';
import { createFitService, type FitService } from '../service/handlers.js';
import { createSessionRefs, type SessionRefs } from '../service/refs.js';
import { createScratch, type Scratch } from '../service/scratch.js';
import { createShareGate, type ShareGate } from '../service/share.js';
import type { AskUpdate, SharedCharacter } from '../service/types.js';
import type { LibraryStore } from '../store/types.js';

/** The interface this plugin provides, and its methods: plugin.json contributes.services names the same seven (a test holds them equal). */
export const FIT_INTERFACE = 'evecyno.fit';
export const FIT_METHODS = ['packGet', 'toolsList', 'toolsCall', 'contextGet', 'sharedCharacters', 'proposalSubmit', 'askUpdate'] as const;
/** The interface this plugin consumes (permissions.services). */
export const AICHAT_INTERFACE = 'evecyno.aichat';
const MAX_ASKS = 50;

export interface AssistDeps {
  /** Only `available()` is used, and only when a caller asks (aiAvailable). */
  services: Pick<ServicesPort, 'available'>;
  engine: EngineClient;
  /** The skill source of the app: the engine input of a character, and the read that fills it. Called only for a character the user shared. */
  skills: { inputFor(pilot: SourceChoice): SkillInput | null; read(characterId: number): Promise<void> };
  /** The characters the host grants, with their display names. */
  characters(): Array<{ id: number; name: string }>;
  now(): Date;
  newId?: () => string;
  /** The app's tree reload: called (coalesced) after the service wrote a draft, a run or a results folder to the store. */
  reload?: () => Promise<void>;
}

export interface AssistState {
  /** The pending proposals, oldest first (at most 50, none older than 7 days). */
  inbox: Proposal[];
  /** A still-valid proposal was dropped for the cap since the last ackRemoved(). */
  removedOldest: boolean;
  /** The characters shared in this page session: session ref and display name, never the id. */
  shared: SharedCharacter[];
  /** A consumer asked for a character, or sent a proposal; the share switch may appear. */
  shareNeeded: boolean;
  /** Characters a consumer named that are not shared yet (the card that asks to share them), by id: page memory, for the views only. */
  shareRequests: number[];
  /** The latest update of each ask that is in the registry. */
  asks: AskUpdate[];
}

export interface Assist {
  readonly refs: SessionRefs;
  readonly share: ShareGate;
  readonly scratch: Scratch;
  /** The service handlers, or null before start / after stop / when the store did not open. */
  service(): FitService | null;
  state(): AssistState;
  subscribe(fn: () => void): () => void;
  /** Opens the session on the store: loads the inbox and removes what is older than 7 days or over the cap. Never rejects. */
  start(store: LibraryStore): Promise<void>;
  /** Page end: shares, scratch drafts, asks and the service are gone; stored proposals stay. */
  stop(): void;
  /** The page can answer service calls now (store open, inbox loaded, characters known). Idempotent. */
  markReady(): void;
  /** Settles at the first markReady(). */
  whenReady(): Promise<void>;
  ackRemoved(): void;
  /** Reject and Dismiss all (the person at the window): the stored rows and the pending cards go. Returns the ids that were removed. A row that cannot be deleted stays, and so does its card. */
  removeProposals(ids: readonly string[]): Promise<string[]>;
  /** Not now on that card: the request is dropped. The next tool call that names the character asks again. */
  dismissRequest(characterId: number): void;
  /** The user's switch for one character. Only a trusted event counts (a script click shares nothing); returns whether it was applied. */
  setShared(characterId: number, on: boolean, trusted: boolean): boolean;
  /** Stop sharing, every character. Trusted events only. */
  stopSharing(trusted: boolean): boolean;
  /** The Fit window was closed: every share ends (page memory only), as Stop sharing does. The next service call that needs a character answers not_shared. Idempotent. */
  windowClosed(): void;
  /** Whether AI Chat is listed in `capabilities().services`: one host call, made only when asked. Never makes a service call. */
  aiAvailable(): Promise<boolean>;
}

export function createAssist(deps: AssistDeps): Assist {
  const refs = createSessionRefs();
  const nameOf = (id: number): string | null => deps.characters().find((c) => c.id === id)?.name ?? null;
  const share = createShareGate({ refs, labelOf: nameOf });
  let store: LibraryStore | null = null;
  // the scratch reads through the open store; before start and after stop it finds nothing
  const scratch = createScratch({
    store: {
      body: async (id) => (store ? store.body(id) : null),
      rowsByIds: async (ids) => (store ? store.rowsByIds(ids) : []),
    },
  });
  let service: FitService | null = null;
  let inbox: Proposal[] = [];
  let removedOldest = false;
  const requests = new Set<number>();
  const asks = new Map<string, AskUpdate>();
  const listeners = new Set<() => void>();
  let generation = 0;
  let markReady: () => void = () => undefined;
  const readyP = new Promise<void>((r) => { markReady = r; });
  let reloading = false; let again = false;
  /** One reload at a time; a write that lands during one asks for one more. */
  const reloadSoon = (): void => {
    if (!deps.reload) return;
    if (reloading) { again = true; return; }
    reloading = true;
    void (async () => {
      try { do { again = false; try { await deps.reload!(); } catch { /* the next write reloads */ } } while (again); } finally { reloading = false; }
    })();
  };
  /** The store the service sees: its writes to fits, runs and folders refresh the tree like the app's own batch runner. */
  function watched(st: LibraryStore): LibraryStore {
    const w = Object.create(st) as LibraryStore;
    w.put = async (e) => { const r = await st.put(e); reloadSoon(); return r; };
    w.runs = { ...st.runs, put: async (v, o) => { await st.runs.put(v, o); reloadSoon(); } };
    w.folders = { ...st.folders, put: async (v, o) => { await st.folders.put(v, o); reloadSoon(); }, remove: async (id) => { await st.folders.remove(id); reloadSoon(); } };
    return w;
  }
  const emit = (): void => { for (const fn of [...listeners]) { try { fn(); } catch { /* a view's error never reaches the service */ } } };
  share.onChange(emit);

  async function skillsFor(characterId: number): Promise<SkillInput | null> {
    const pilot: SourceChoice = { kind: 'character', characterId };
    const held = deps.skills.inputFor(pilot);
    if (held !== null) return held;
    await deps.skills.read(characterId);
    return deps.skills.inputFor(pilot);
  }

  async function loadInbox(st: LibraryStore): Promise<Proposal[]> {
    let rows: Proposal[];
    try { rows = await st.proposals.list(); } catch { return []; }
    const nowMs = deps.now().getTime();
    // a stored heldBy that cannot be read fails closed: the whole row goes (never shown as a NULL-owner row)
    const live = prune(rows.filter(heldByUsable), nowMs).map((p, i) => ({ p, i })).sort((a, b) => a.p.createdAt - b.p.createdAt || a.i - b.i).map((e) => e.p);
    const kept = live.slice(Math.max(0, live.length - MAX_PENDING));
    const keptIds = new Set(kept.map((p) => p.id));
    for (const gone of rows.filter((p) => !keptIds.has(p.id))) { try { await st.proposals.remove(gone.id); } catch { /* the next start tries again */ } }
    return kept;
  }

  const assist: Assist = {
    refs, share, scratch,
    service: () => service,
    state: () => ({
      inbox: (() => { service?.memory.ids(); const t = deps.now().getTime(); return prune(inbox, t); })(), removedOldest, shared: share.list(), shareNeeded: share.needed, shareRequests: [...requests].filter((id) => !share.isShared(id)), asks: [...asks.values()],
    }),
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    async start(st) {
      assist.stop();
      const mine = ++generation;
      store = st;
      const loaded = await loadInbox(st);
      if (generation !== mine) return;                                        // stopped or restarted while the inbox was read
      inbox = loaded; removedOldest = false;
      service = createFitService({
        engine: deps.engine, store: watched(st), refs, share, scratch, skillsFor,
        characterByName: (name) => {
          const want = name.trim().toLowerCase();
          return want === '' ? null : deps.characters().find((c) => c.name.trim().toLowerCase() === want)?.id ?? null;
        },
        requestShare: (id) => { if (!requests.has(id)) { requests.add(id); emit(); } },
        now: deps.now, ...(deps.newId ? { newId: deps.newId } : {}),
        onAskUpdate: (u) => {
          asks.delete(u.askId); asks.set(u.askId, u);
          while (asks.size > MAX_ASKS) asks.delete(asks.keys().next().value as string);
          emit();
        },
        onProposal: (e) => {
          const gone = new Set([...e.dropped, e.proposal.id]);
          inbox = [...inbox.filter((p) => !gone.has(p.id)), e.proposal].map((p, i) => ({ p, i })).sort((a, b) => a.p.createdAt - b.p.createdAt || a.i - b.i).map((x) => x.p);
          if (e.removedOldest) removedOldest = true;
          emit();
        },
      });
      emit();
    },
    stop() {
      generation++;
      service = null; store = null; inbox = []; removedOldest = false; requests.clear(); asks.clear();
      share.stopAll(); scratch.clear();
      refs.clearSelections();                     // the asks they were bound to went with the service: a kept ref would come back as pending, readable by any consumer
    },
    markReady: () => markReady(),
    whenReady: () => readyP,
    ackRemoved() { if (!removedOldest) return; removedOldest = false; emit(); },
    async removeProposals(ids) {
      const st = store;
      if (st === null) return [];
      const gone: string[] = [];
      for (const id of new Set(ids)) { try { if (!service?.memory.remove(id)) await st.proposals.remove(id); gone.push(id); } catch { /* the row stays and so does its card */ } }
      if (store !== st || gone.length === 0) return gone;                    // the page was stopped or restarted meanwhile
      const away = new Set(gone);
      inbox = inbox.filter((p) => !away.has(p.id));
      emit();
      return gone;
    },
    dismissRequest(characterId) { if (requests.delete(characterId)) emit(); },
    setShared(characterId, on, trusted) {
      if (!trusted || !share.needed) return false;                         // the switch exists only after a consumer asked for a character or sent a proposal; before it nothing can be turned
      if (on) { share.share(characterId); requests.delete(characterId); } else share.unshare(characterId);
      return true;
    },
    stopSharing(trusted) { if (!trusted) return false; share.stopAll(); return true; },
    windowClosed() { share.stopAll(); },
    async aiAvailable() { return AICHAT_INTERFACE in (await deps.services.available()); },
  };
  return assist;
}
