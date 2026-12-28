// The Track session: one runner for the plugin's page, and what the views read from it besides the answers.
//
// - Names: the engine's Plan and Track answers name their nodes; the session keeps those names (typeName) and the Assets places
//   (placeName, read again after each run). Nothing is stored.
// - "Held by": the reservation a project's Track saw (runner.context), as the Projects Today row and the Tree's per-type note want it.
// - Notifications: after each run, a snapshot per project (jobs ready, steps blocked, inputs short), compared with the project's
//   previous one (notify.ts diffChanges); the first run after a start compares with nothing, so a restart never replays alerts.
// - Recompute: an engine or SDE newer than the head revision was planned with is offered, never applied; the user starts the
//   recompute, which writes revision n+1 (planReplan, saveReplan).
// - A facility profile edit marks the projects whose head plans with that profile; their Re-plan takes the edited profile, and a saved
//   re-plan clears the mark. The mark lives for the session only.
// - Assist: `proposals` reads a project's Assist proposals (propose.ts, cached); `accept` writes the pins the user
//   accepted as one new revision (accept.ts). After each run, a project whose proposals changed (a slot freed, a new head, new facts)
//   is proposed again and the `onProposals` listeners hear it; nothing is closed or applied on their behalf.
// - Timeline: `livePlan` reads the project's live plan (live.ts, cached), the Plan call on the re-plan base that Assist
//   and a re-plan also make; it is asked for with Assist off too.
import { plainError } from '../ui/wizard-steps.js';
import type { AssetsSource } from '../assets/client.js';
import type { AssistCharacter, AssistClient, AssistNames, AssistPin } from '../plan/assist.js';
import { assistEnabled } from '../plan/assist.js';
import type { Digest } from '../plan/canonical.js';
import { facilityOf, PlanRefusal } from '../plan/input.js';
import type { FacilityProfile } from '../store/schema.js';
import type { Store } from '../store/store.js';
import type { TrackCtx, TrackLive } from './input.js';
import { ACCEPT_FLIP_STALE, ACCEPT_OFF, ACCEPT_STALE, acceptAll, acceptFlip } from './accept.js';
import { diffChanges, notify } from './notify.js';
import type { NotifyApi, NotifyChange, NotifySnapshot } from './notify.js';
import { planReplan, previewReplan, saveReplan, undoReplan } from './replan.js';
import type { JobRow } from '../plan/longest.js';
import type { ReplanClient, ReplanDraft, ReplanOpts, ReplanPlan, ReplanResult, ReplanSaved, UndoChange, UndoResult } from './replan.js';
import { defaultTriple } from '../plan/invention-skills.js';
import type { InventionTriple } from '../plan/invention-skills.js';
import { reprice } from '../project/reprice.js';
import type { RepriceResult } from '../project/reprice.js';
import type { RepricePrices } from '../project/reprice-prices.js';
import type { StoredBasis } from '../prices/basis.js';
import { livePlan } from './live.js';
import type { LivePlanResult } from './live.js';
import { createAiProposals } from './ai-proposals.js';
import type { AiProposals } from './ai-proposals.js';
import { dropProposals, proposals, proposalsKey } from './propose.js';
import type { ProposalsResult } from './propose.js';
import { createRunner } from './runner.js';
import type { RunReport, Runner, RunnerLive, RunnerTimer } from './runner.js';

export interface TrackSessionDeps {
  readonly store: Store;
  readonly client: ReplanClient;
  readonly assets: AssetsSource;
  readonly live: () => Promise<RunnerLive>;
  readonly clock: { now(): number };
  readonly api: NotifyApi;
  readonly timer?: RunnerTimer;
  readonly digest?: Digest;
  /** The engine's Assist call; without it, or without `characters`, no project is proposed for. */
  readonly assist?: AssistClient;
  /** The characters Assist may propose (each with its member name), out of the run's own live read: the engine gets that read's skills with them. */
  readonly characters?: (live: Pick<RunnerLive, 'charSkills'>) => readonly AssistCharacter[];
  readonly assistNames?: AssistNames;
  /** The prices a re-price plans with (project/reprice-prices.ts cachePrices); without it a re-priced plan has no cost (the card shows none). */
  readonly prices?: RepricePrices;
}

export interface Held { typeId: number; units: number; of: number; by: readonly string[] }
/** `places`: the plan's facility places the project's stockPlaces lack; `run` adds only the ticked ones, then recomputes. */
export interface Recompute { versions: string; places: ReadonlyArray<{ placeId: number; name: string }>; run(placeIds?: readonly number[]): Promise<void> }
/**
 * `addPlaces`: places added to the head's stockPlaces for this plan, on the same input a facility edit refreshes; ignored when
 * `input` is given.
 */
export interface ReplanSeamOpts extends ReplanOpts { addPlaces?: readonly number[] }
export interface ReplanSeam {
  /** The user's own re-plan (ReplanOpts.byUser), as `preview` is of one. */
  plan(o?: ReplanSeamOpts): Promise<ReplanPlan>;
  save(draft: ReplanDraft): Promise<ReplanSaved>;
  /** Undo of an applied change: revision n+2 as a copy of n, at the session clock; `{ ok: false, ask }` passes through. */
  undo(change: UndoChange, confirmed: number): Promise<UndoResult>;
  /**
   * pass 1's jobs of a re-plan of the head (on the input a facility edit refreshes), for the Longest job option counts;
   * null on any failure, never throws. Writes nothing.
   */
  preview(): Promise<{ pass1Jobs: JobRow[]; jobsAbout?: true } | null>;
}

export interface TrackSession {
  readonly runner: Runner;
  /** Adds a listener that hears each run after the session read it; returns its removal. */
  onRun(fn: (r: RunReport) => void): () => void;
  typeName(typeId: number): string | undefined;
  placeName(placeId: number): string | undefined;
  /** The first type the project uses whose stock a higher project holds, as its last Track saw it; null when none. */
  held(projectId: string): Held | null;
  /** Per type: the units at the project's stock places that higher projects hold, and their names; null when none. */
  reserved(projectId: string): (typeId: number) => { units: number; by: readonly string[] } | null;
  /** The recompute offer when the engine or SDE differs from the head revision's; undefined when they match or are not known yet. */
  recompute(projectId: string): Recompute | undefined;
  replan(projectId: string): ReplanSeam;
  /** Why a re-plan is due though Track reports no drift (a facility profile edit); null when none. */
  replanReason(projectId: string): string | null;
  /** A facility profile was saved: marks the projects whose head revision plans with it. */
  facilityChanged(profile: FacilityProfile): void;
  /**
   * The project's Assist proposals on the live sources of its last Track (propose.ts); null when Settings.assist is off or no Assist
   * client or characters are wired; undefined when the project has not run yet.
   */
  proposals(projectId: string): Promise<ProposalsResult | null | undefined>;
  /**
   * Accepts the given pins (one or all of the proposals whose `key` is given) into one new revision (accept.ts); refused, writing
   * nothing, when it cannot. Proposals whose key is no longer the live one (a new head, new facts, a slot freed) are refused with
   * ACCEPT_STALE and proposed again, so their pins never reach a plan they were not made for.
   */
  accept(projectId: string, key: string, pins: readonly AssistPin[]): Promise<ReplanResult>;
  /** Adds a listener that hears a project's proposals each time a run changed them; returns its removal. */
  onProposals(fn: (projectId: string, p: ProposalsResult) => void): () => void;
  /** The project's live plan on the live sources of its last Track (live.ts), the Timeline's bars and finish; undefined before a run. */
  livePlan(projectId: string): Promise<LivePlanResult | undefined>;
  /**
   * Re-prices the project at this basis (absent: hub sell) on the live sources of its last Track (project/reprice.ts): revision n+1 with the
   * jobs as they are; a project not run yet runs once first. A success runs the tracker again so the cards show the new cost.
   */
  reprice(projectId: string, basis: StoredBasis | undefined): Promise<RepriceResult>;
  /** AI Chat's build-or-buy proposals for the project (ai-proposals.ts), in page memory on its head revision; never stored or applied. */
  aiProposals(projectId: string): AiProposals;
  /** Hears each AI flip posted or removed (the id of its project); returns its removal. */
  onAiProposals(fn: (projectId: string) => void): () => void;
  /**
   * Accepts AI Chat's flip of `stepKey` into one new revision (accept.ts acceptFlip), on a click only. Refused, writing nothing, with Assist off,
   * when there is no flip of that step on the head (dropped on a new head) or while a re-plan runs. The flip is removed when it is accepted.
   */
  acceptFlip(projectId: string, stepKey: string): Promise<ReplanResult>;
  /**
   * the invention levels a Reset of the project's Invention skills row takes, the lowest over the pilots its head names
   * (assignmentUnit and assistPins), or over every pilot read when it names none; from the cached live read. Null when no levels were
   * read, the head is unreadable or the read fails; never throws. The live read is kept for the app's run (src/track/char-live.ts), except
   * a read in which a character's skills failed: that is read again by the next call, so Reset answers once ESI does.
   */
  inventionDefault(projectId: string): Promise<InventionTriple | null>;
}

const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const int = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const sdeShort = (b: string): string => b.split('_')[0] ?? b;
/** The stored stockPlaces plus `add`, written as the wizard writes the list (wizard-plan.ts: sorted integer ids). */
const withPlaces = (stored: unknown, add: readonly number[]): number[] => [...new Set([...list(stored).filter(int), ...add])].sort((a, b) => a - b);

export function createTrackSession(d: TrackSessionDeps): TrackSession {
  const names = new Map<number, string>();
  const places = new Map<number, string>();
  let versions: { engine: string; sde: string } | null = null;
  const snaps = new Map<string, { snap: NotifySnapshot; labels: Map<string, string> }>();
  const edited = new Map<string, { label: string; rev: number }>();
  const listeners = new Set<(r: RunReport) => void>();
  const proposalListeners = new Set<(id: string, p: ProposalsResult) => void>();
  const proposed = new Map<string, string>();
  const aiListeners = new Set<(id: string) => void>();
  const aiOf = createAiProposals((id) => d.store.getProjectIndex().find((e) => e.id === id)?.headRev ?? null, () => d.clock.now(),
    (id) => { for (const fn of aiListeners) { try { fn(id); } catch { /* one listener's error is not the others' */ } } });

  /** Keeps the names of an answer's nodes. The engine gives a blueprint to copy none: its recipe names it; a lookup that fails is asked again at the next answer. */
  const learn = async (nodes: unknown): Promise<void> => {
    const bare = new Set<number>();
    for (const n of list(nodes).map(rec)) {
      if (!int(n.typeId)) continue;
      if (typeof n.name === 'string' && n.name !== '') names.set(n.typeId, n.name); else if (!names.has(n.typeId)) bare.add(n.typeId);
    }
    await Promise.all([...bare].map(async (typeId) => {
      const r = rec(await d.client.recipe({ typeId }).catch(() => null));
      if (typeof r.name === 'string' && r.name !== '') names.set(typeId, r.name);
    }));
  };
  const client: ReplanClient = {
    plan: async (p) => {
      const r = rec(await d.client.plan(p));
      if (typeof r.engineVersion === 'string' && typeof r.sdeBuild === 'string') versions = { engine: r.engineVersion, sde: r.sdeBuild };
      await learn(r.nodes);
      return r;
    },
    track: async (p) => {
      const r = await d.client.track(p);
      await learn(rec(rec(r).plan).nodes);
      return r;
    },
    recipe: (p) => d.client.recipe(p),
    search: (p) => d.client.search(p),
  };

  const projectName = (id: string): string => d.store.getProjectIndex().find((e) => e.id === id)?.name ?? id;
  const typeLabel = (t: number): string => names.get(t) ?? `Type ${t}`;
  const head = (id: string) => {
    const e = d.store.getProjectIndex().find((x) => x.id === id);
    return e === undefined ? null : d.store.getRev(id, e.headRev);
  };

  /** What a run shows that may alert: the keys are project-scoped, the labels "<type> (<project>)". */
  function snapshot(id: string, result: unknown): { snap: NotifySnapshot; labels: Map<string, string> } {
    const r = rec(result);
    const jobType = new Map<string, number>();
    for (const j of list(rec(r.plan).jobs).map(rec)) if (typeof j.id === 'string' && int(j.typeId)) jobType.set(j.id, j.typeId);
    const labels = new Map<string, string>();
    const name = projectName(id);
    const ready: string[] = [], blocked: string[] = [], present: string[] = [], short = new Set<string>();
    for (const j of list(r.jobs).map(rec)) {
      if (typeof j.id !== 'string') continue;
      const key = `${id}:${j.id}`;
      const t = jobType.get(j.id);
      labels.set(key, `${t === undefined ? j.id : typeLabel(t)} (${name})`);
      present.push(key);
      if (j.state === 'ready') ready.push(key);
      if (j.state === 'blocked') blocked.push(key);
      for (const q of list(j.short).map(rec)) {
        if (!int(q.typeId)) continue;
        const k = `${id}:type:${q.typeId}`;
        short.add(k);
        labels.set(k, `${typeLabel(q.typeId)} (${name})`);
      }
    }
    return { snap: { ready, blocked, short: [...short], present }, labels };
  }

  async function afterRun(report: RunReport): Promise<void> {
    const p = await d.assets.places().catch(() => null);
    if (p?.ok === true) for (const x of p.value.places) places.set(x.placeId, x.name);
    const changes: NotifyChange[] = [];
    for (const run of report.projects) {
      if (!run.ok || run.stale === true) continue;
      const next = snapshot(run.id, run.result);
      const prev = snaps.get(run.id);
      snaps.set(run.id, next);
      for (const c of diffChanges(prev?.snap ?? null, next.snap)) changes.push({ ...c, label: next.labels.get(c.key) ?? prev?.labels.get(c.key) ?? c.key });
    }
    if (changes.length > 0) await notify(changes, d.store.getSettings().notifications, d.api);
    for (const fn of listeners) { try { fn(report); } catch { /* one listener's error is not the others' */ } }
    if (proposalListeners.size > 0) {
      for (const run of report.projects) if (run.ok && run.stale !== true) await propose(run.id);
    }
  }

  /** Reads the project's proposals and tells the listeners when they differ from the last ones they heard. */
  async function propose(id: string): Promise<void> {
    const p = await proposalsOf(id);
    if (p === null || p === undefined || 'error' in p || proposed.get(id) === p.key) return;
    proposed.set(id, p.key);
    for (const fn of proposalListeners) { try { fn(id, p); } catch { /* one listener's error is not the others' */ } }
  }

  const assistClient = d.assist === undefined ? undefined : { track: client.track, plan: client.plan, assist: (p: Record<string, unknown>) => d.assist!.assist(p) };

  async function proposalsOf(id: string): Promise<ProposalsResult | null | undefined> {
    if (assistClient === undefined || d.characters === undefined || !assistEnabled(d.store.getSettings())) return null;
    const c = runner.context(id);
    if (c === undefined) return undefined;
    return proposals(d.store, assistClient, { id }, c.live, c.ctx, {
      characters: d.characters(c.live), ...(d.assistNames === undefined ? {} : { names: d.assistNames }),
    });
  }

  async function accept(id: string, key: string, pins: readonly AssistPin[]): Promise<ReplanResult> {
    if (!assistEnabled(d.store.getSettings())) return { ok: false, state: 'failed', message: ACCEPT_OFF };
    const c = await contextOf(id);
    if (c === undefined) {
      const last = runner.latest(id);
      return { ok: false, state: 'failed', message: last?.ok === false ? last.error : 'The tracker could not run.' };
    }
    const characters = d.characters === undefined ? [] : d.characters(c.live);
    if (proposalsKey(d.store, { id }, c.live, characters, c.ctx) !== key) {
      dropProposals(d.store, { id });
      await propose(id);
      return { ok: false, state: 'failed', message: ACCEPT_STALE };
    }
    const r = await acceptAll(d.store, client, { id }, { ok: true, value: c.live }, c.ctx, pins, d.digest, d.prices);
    if (r.ok) { dropProposals(d.store, { id }); if (r.note !== undefined) runner.note(id, `${r.note}.`); }
    return r;
  }

  async function acceptFlipOf(id: string, stepKey: string): Promise<ReplanResult> {
    if (!assistEnabled(d.store.getSettings())) return { ok: false, state: 'failed', message: ACCEPT_OFF };
    const ai = aiOf(id);
    const flip = ai.list().find((f) => f.stepKey === stepKey);
    if (flip === undefined || ai.rev === null) return { ok: false, state: 'failed', message: ACCEPT_FLIP_STALE };
    const c = await contextOf(id);
    if (c === undefined) {
      const last = runner.latest(id);
      return { ok: false, state: 'failed', message: last?.ok === false ? last.error : 'The tracker could not run.' };
    }
    const r = await acceptFlip(d.store, client, { id }, { ok: true, value: c.live }, c.ctx, { rev: ai.rev, stepKey, choice: flip.choice }, true, d.digest, d.prices);
    if (r.ok) { ai.drop(stepKey); if (r.note !== undefined) runner.note(id, `${r.note}.`); }
    return r;
  }

  const runner = createRunner({
    store: d.store, client, assets: d.assets, live: d.live, clock: d.clock, onRun: afterRun,
    ...(d.timer === undefined ? {} : { timer: d.timer }), ...(d.digest === undefined ? {} : { digest: d.digest }),
  });

  /** The units of a type that higher projects hold at the project's stock places, and their names, from its last Track. */
  function holdOf(id: string, ctx: TrackCtx, typeId: number): { units: number; by: string[] } | null {
    const rev = head(id);
    const at = new Set(list(rev?.input.stockPlaces).filter(int));
    let units = 0;
    const by: string[] = [];
    for (const [place, m] of ctx.reserved?.units ?? []) {
      if (!at.has(place)) continue;
      const u = m.get(typeId) ?? 0;
      if (u <= 0) continue;
      units += u;
      for (const p of runner.reservedBy(id, place, typeId)) { const n = projectName(p); if (!by.includes(n)) by.push(n); }
    }
    return units > 0 && by.length > 0 ? { units, by } : null;
  }

  function held(id: string): Held | null {
    const c = runner.context(id);
    const last = runner.latest(id);
    if (c === undefined || last?.ok !== true) return null;
    const uses = list(rec(rec(last.result).plan).nodes).map(rec).map((n) => n.typeId).filter(int);
    const at = new Set(list(head(id)?.input.stockPlaces).filter(int));
    for (const t of new Set(uses)) {
      const h = holdOf(id, c.ctx, t);
      if (h === null) continue;
      const of = (c.live.stock ?? []).filter((r) => r.typeId === t && at.has(r.placeId)).reduce((s, r) => s + r.quantity, 0);
      return { typeId: t, units: h.units, of, by: h.by };
    }
    return null;
  }

  /** The context of the project's last Track; a project not run yet runs once first. */
  async function contextOf(id: string): Promise<{ live: TrackLive; ctx: TrackCtx } | undefined> {
    if (runner.context(id) === undefined) await runner.runOnce({ also: [id] });
    return runner.context(id);
  }

  function replan(id: string): ReplanSeam {
    const untracked = (): ReplanPlan => {
      const last = runner.latest(id);
      return { ok: false, state: 'failed', message: last?.ok === false ? last.error : 'The tracker could not run.' };
    };
    /**
     * The head's input with an edited facility's profile read again (a re-plan after an edit takes it) and `addPlaces` added to its
     * stockPlaces; `input` undefined when neither applies (the head's input as stored).
     */
    const refreshed = (addPlaces: readonly number[]): { ok: true; input?: Record<string, unknown> } | { ok: false; state: 'failed'; message: string } => {
      const refresh = edited.has(id);
      if (!refresh && addPlaces.length === 0) return { ok: true };
      const rev = head(id);
      if (rev === null) return { ok: true };
      const input = structuredClone(rev.input) as Record<string, unknown>;
      if (refresh) {
        const fac = { ...rec(input.facilities) };
        try {
          for (const k of Object.keys(fac)) { const p = d.store.getFacility(k); if (p !== null) fac[k] = facilityOf(p); }
        } catch (e) {
          return { ok: false, state: 'failed', message: e instanceof PlanRefusal ? e.message : 'The facility could not be read.' };
        }
        input.facilities = fac;
      }
      if (addPlaces.length > 0) input.stockPlaces = withPlaces(input.stockPlaces, addPlaces);
      return { ok: true, input };
    };
    return {
      async plan(o: ReplanSeamOpts = {}): Promise<ReplanPlan> {
        const c = await contextOf(id);
        if (c === undefined) return untracked();
        const { addPlaces = [], ...rest } = o;
        const input = rest.input === undefined ? refreshed(addPlaces) : undefined;
        if (input !== undefined && !input.ok) return input;
        const opts: ReplanOpts = { ...rest, byUser: true, ...(input?.input === undefined ? {} : { input: input.input }) };
        return planReplan(d.store, client, { id }, { ok: true, value: c.live }, c.ctx, opts, d.digest, d.prices);
      },
      async preview(): Promise<{ pass1Jobs: JobRow[]; jobsAbout?: true } | null> {
        try {
          const c = await contextOf(id);
          if (c === undefined) return null;
          const input = refreshed([]);
          if (!input.ok) return null;
          const r = await previewReplan(d.store, client, { id }, { ok: true, value: c.live }, c.ctx, { byUser: true, ...(input.input === undefined ? {} : { input: input.input }) });
          if (!r.ok) return null;
          const { ok: _ok, ...counts } = r;
          return counts;
        } catch {
          return null;
        }
      },
      async save(draft: ReplanDraft): Promise<ReplanSaved> {
        const r = await saveReplan(d.store, draft);
        if (r.ok) edited.delete(id);
        return r;
      },
      async undo(change: UndoChange, confirmed: number): Promise<UndoResult> {
        const r = await undoReplan(d.store, { id }, change, confirmed, d.clock.now(), d.digest);
        // a written Undo is a new head, as a saved re-plan is, so the facility mark goes with it.
        if (r.ok) edited.delete(id);
        return r;
      },
    };
  }

  async function inventionDefault(id: string): Promise<InventionTriple | null> {
    try {
      const levels = (await d.live()).levels;
      if (levels === undefined) return null;
      const rev = head(id);
      if (rev === null) return null;
      const input = rec(rev.input);
      const named = new Set<number>();
      for (const u of [...Object.values(rec(input.assignmentUnit)), ...list(input.assistPins)]) {
        const c = rec(u).characterId;
        if (int(c) && c >= 1) named.add(c);
      }
      return defaultTriple(named.size > 0 ? [...named] : [...levels.keys()], levels);
    } catch {
      return null;
    }
  }

  function recompute(id: string): Recompute | undefined {
    const v = versions;
    const rev = head(id);
    if (v === null || rev === null || rev.basis === null) return undefined;
    if (rev.engineVersion === v.engine && rev.sdeBuild === v.sde) return undefined;
    const have = new Set(list(rev.input.stockPlaces).filter(int));
    const missing: Array<{ placeId: number; name: string }> = [];
    for (const k of Object.keys(rec(rev.input.facilities))) {
      const p = d.store.getFacility(k);
      const place = p?.structureId ?? p?.stationId;
      if (p === null || place === undefined || have.has(place) || missing.some((m) => m.placeId === place)) continue;
      missing.push({ placeId: place, name: p.label });
    }
    return {
      versions: `Calculations ${rev.engineVersion} → ${v.engine} · Game data ${sdeShort(rev.sdeBuild)} → ${sdeShort(v.sde)}`,
      places: missing,
      async run(ticked: readonly number[] = []) {
        // The offer was built for revision rev.rev; a head written since (another re-plan, an edit) gets a fresh offer, not this click.
        const now = head(id);
        if (now === null || now.rev !== rev.rev) throw new Error('The project changed since this offer was shown; nothing was written. Open it again to recompute.');
        const seam = replan(id);
        // Only a place the offer listed, the head still lacks and the user left ticked is added; nothing is stored before this click.
        const stored = new Set(list(now.input.stockPlaces).filter(int));
        const add = missing.map((m) => m.placeId).filter((x) => ticked.includes(x) && !stored.has(x));
        // Intended asymmetry: with nothing to add the stored input goes to the plan untouched, so the recompute changes the versions
        // only; a list that gains a place is rewritten as the wizard writes it (withPlaces: sorted integer ids, which is all the runner
        // reads anyway).
        const planned = await seam.plan({ addPlaces: add });
        if (!planned.ok) throw new Error(planned.message);
        const saved = await seam.save(planned.draft);
        if (!saved.ok) throw new Error(saved.message);
        // The page draws again from the run after this, so the reason goes with that run.
        if (planned.draft.spreadNote !== undefined) runner.note(id, `${planned.draft.spreadNote}.`);
      },
    };
  }

  function facilityChanged(profile: FacilityProfile): void {
    for (const e of d.store.getProjectIndex()) {
      const rev = d.store.getRev(e.id, e.headRev);
      if (rev === null) continue;
      const uses = profile.id in rec(rev.input.facilities) || Object.values(rec(rev.input.assign)).includes(profile.id);
      if (uses) edited.set(e.id, { label: profile.label, rev: rev.rev });
    }
  }

  function replanReason(id: string): string | null {
    const m = edited.get(id);
    return m === undefined ? null : `The facility "${m.label}" changed since revision ${m.rev} was planned.`;
  }

  return {
    runner,
    onRun(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    typeName: (t) => names.get(t),
    placeName: (p) => places.get(p),
    held,
    reserved: (id) => (typeId) => { const c = runner.context(id); return c === undefined ? null : holdOf(id, c.ctx, typeId); },
    recompute,
    replan,
    replanReason,
    facilityChanged,
    proposals: proposalsOf,
    livePlan: async (id: string) => {
      const c = runner.context(id);
      return c === undefined ? undefined : livePlan(d.store, client, { id }, c.live, c.ctx);
    },
    accept,
    reprice: async (id: string, basis: StoredBasis | undefined): Promise<RepriceResult> => {
      const c = await contextOf(id);
      if (c === undefined) {
        // The tracker's own reason when it has one (Assets not available to Industry): trying again cannot help then.
        const last = runner.latest(id);
        return { ok: false, state: 'failed', message: last?.ok === false ? `The tracker could not run, so the project was not re-priced. ${plainError(last.error)}` : 'The tracker could not run, so the project was not re-priced. Try again in a moment.' };
      }
      const r = await reprice(d.store, client, { id }, { ok: true, value: c.live }, basis, c.ctx, d.digest, d.prices);
      if (r.ok) void runner.runOnce().catch(() => undefined);
      return r;
    },
    aiProposals: aiOf,
    onAiProposals(fn) { aiListeners.add(fn); return () => { aiListeners.delete(fn); }; },
    acceptFlip: acceptFlipOf,
    inventionDefault,
    onProposals(fn) { proposalListeners.add(fn); return () => { proposalListeners.delete(fn); }; },
  };
}
