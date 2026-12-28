// The character, solver and batch tools of the evecyno.fit service: character_skill_gaps, character_can_fly, fit_refit, fit_downgrade,
// fit_convert, fit_batch_start, fit_batch_status, fit_batch_page. Pure: every dependency comes in by `CharToolsDeps`.
// Privacy: a result built from a character's data has class `character`; a solver draft made under a character's skills is `characterHeld` in the scratch; a result with no
// data (error, not_shared, busy, timeout) is class `public`. The character argument is resolved BEFORE the fit gate (the share gate is set even for a bad fit ref); an unshared and an unknown character
// answer the same bytes. No skill map, no level pair of a skill the character has, no implant type id and no id of any kind crosses: refs are session tokens (refs.ts), a job id is one too.
import type { EngineClient, EngineFit, FitCanUse, FitSolveChange, FitSolveNumbers, FitSolveResult, SkillInput } from '../engine/types.js';
import type { Folder, Run } from '../logic/model.js';
import type { Crud, LibraryStore } from '../store/types.js';
import type { ProposalPolicy } from '../logic/proposals.js';
import { signedPercent, type Kind } from '../logic/acceptance.js';
import { flyableHulls, pickableHulls, loadHulls, type BatchFit, type HullRef } from '../logic/batch.js';
import { trainingListChecked } from '../logic/trainlist.js';
import { createRunner, type ActiveRun } from '../logic/batchrun.js';
import { cleanLine } from '../pages/sanitize.js';
import { policyFromArgs } from './policy.js';
import type { RandomBytes, SessionRefs } from './refs.js';
import type { Scratch, ScratchBase } from './scratch.js';
import type { ShareGate } from './share.js';
import { BUSY_NOTE, NOTES, bad, capResult, createGates, cut, fail, failureOf, good, notShared, num, ok, str, untrusted, type Args, type Gate } from './gate.js';
import type { ToolResult } from './types.js';

export { BUSY_NOTE };

/** The time one tool call may take; a longer call answers `timeout`. */
export const TOOL_BUDGET_MS = 25_000;
const PAGE_ROWS = 40;
const PAGE_CHARS = 6_000;
/** Stands for a scratch draft token (`d_` and 16 hex digits) while a page row is measured: the draft is made only once the row fits the page. */
const DRAFT_STAND_IN = 'd_0000000000000000';
/** character_skill_gaps: the prerequisite lookup failed, so `gaps` holds the own skills only. */
export const GAPS_OWN_ONLY_NOTE = 'The prerequisite lookup failed: gaps lists only the skills the items themselves need, so it may be incomplete (the prerequisites of those skills are not listed).';
/** fit_batch_page: rows were left out because a character that holds their source fit is not shared now. */
export const BATCH_WITHHELD_NOTE = 'withheld counts the rows left out because a character that holds their fit is not shared now. For the next page, add the rows and withheld to offset.';

export interface CharToolsDeps {
  engine: EngineClient;
  /** The batch runner's store plus the reads. A solver tool writes nothing to it: a batch the model starts keeps its run and its results in page memory. */
  store: Pick<LibraryStore, 'rows' | 'rowsByIds' | 'body' | 'put'> & { runs: Crud<Run, number>; folders: Crud<Folder, null> };
  refs: SessionRefs;
  share: ShareGate;
  scratch: Scratch;
  /** The skills (and active implants) of a shared character as the engine takes them, or null when they are not available now. Called only for a shared character. */
  skillsFor(characterId: number): Promise<SkillInput | null>;
  characterByName?(name: string): number | null;
  requestShare?(characterId: number): void;
  now?: () => Date;
  newId?: () => string;
  random?: RandomBytes;
  /** Milliseconds a call may take; 25,000 by default. */
  budgetMs?: number;
}

/** The counts of a batch job as the ask bar shows them (the progress view's own numbers): never a name, an id or a level. */
export interface JobCounts {
  state: string; total: number; done: number; withFit: number; noFit: number;
}

export interface CharTools {
  readonly names: readonly string[];
  has(name: string): boolean;
  call(name: string, args: Record<string, unknown>): Promise<ToolResult>;
  /** The Fit window's own read of a job the model started: no share check, the token is the caller's. Null for an unknown token. */
  jobCounts(jobId: string): Promise<JobCounts | null>;
  /** Stops a job by its token, also when its ask has ended and when the share ended (a Cancel must always work). False for an unknown token. */
  cancelJob(jobId: string, owner?: string): Promise<boolean>;
  /** Binds a job to the ask that announced it (first claim wins). False when another owner holds it or the token is unknown. */
  claimJob(jobId: string, owner: string): boolean;
}

const MAX_FINISHED = 20;

/** What a handler learns of its call: whether the budget ran out (then it must not leave work behind that nobody was told of). */
interface Ctx { expired(): boolean }
interface Job { run: ActiveRun; characterId: number; finished: boolean; /** The ask (with its consumer) that announced or first named this job; set once. */ owner?: string }

export function createCharTools(deps: CharToolsDeps): CharTools {
  const { engine, store, refs, share, scratch } = deps;
  const budget = deps.budgetMs ?? TOOL_BUDGET_MS;
  const random: RandomBytes = deps.random ?? ((b) => { globalThis.crypto.getRandomValues(b); });
  const now = deps.now ?? ((): Date => new Date());
  const newId = deps.newId ?? ((): string => globalThis.crypto.randomUUID());
  // A batch the model starts is not written to the library: its run lives in page memory, no folder is made, and each result waits here as a pending draft. A page of
  // fit_batch_page turns the (at most 40) rows it lists into scratch drafts the model can propose with propose_fit (asks only); the user can run the batch from the Convert menu to keep every
  // result as a Local draft. The pending results are bounded (oldest dropped); a scratch draft is made once per result, only for a row a page lists, and a row whose source fit has a holder
  // that is not shared now is left out of the page (its name and a draft held by that holder stay here).
  const PENDING_MAX = 2000;
  interface Pending { name: string; description: string; fit: EngineFit; heldBy: number[]; base: ScratchBase | null; policy?: ProposalPolicy; scratchId?: string }
  const pending = new Map<string, Pending>();
  const sourceMeta = new Map<string, { heldBy: number[]; base: ScratchBase | null }>();           // by source fit ref (a library row id): who holds the fit, and what a proposal's base is
  const runner = createRunner({ engine, store: { runs: store.runs, folders: store.folders, put: store.put.bind(store), rows: store.rows.bind(store) }, now, newId,
    sink: (entries, run) => entries.map((e) => {
      const meta = sourceMeta.get(e.source);
      const id = `b_${newId()}`;
      pending.set(id, { name: cut(cleanLine(`${e.body.name} (${e.row.hullName})`), 120), description: e.body.description, fit: e.body.fit,
        heldBy: [...new Set([run.characterId, ...(meta?.heldBy ?? [])])], base: meta?.base ?? null,
        ...(run.policy.from === 'fallback' ? { policy: { from: 'fallback' as const, kind: 'convert' as const, baseline: run.policy.baseline } } : {}) });   // the "from the fallback" origin, as the solver tools record it: from the rule the run ran under, never from the model's arguments
      while (pending.size > PENDING_MAX) pending.delete(pending.keys().next().value as string);
      return id;
    }) });
  const jobs = new Map<string, Job>();
  let solving = false;                                           // the plugin's one engine job: a second solve while one runs answers `busy`
  let hullList: Promise<HullRef[]> | null = null;

  // ------------------------------------------------------------------------------------------------------------ gates

  const gates = createGates({ store, refs, share, scratch, ...(deps.characterByName ? { characterByName: deps.characterByName } : {}), ...(deps.requestShare ? { requestShare: deps.requestShare } : {}) });
  const { resolveCharacter, labelOfChar: labelOf, loadRef } = gates;

  /** The character argument first, then its skills. */
  async function pilotOf(a: Args): Promise<Gate<{ id: number; skills: SkillInput; label: string }>> {
    const ref = str(a, 'characterRef');
    if (ref === undefined) return bad(fail('invalid_args', 'characterRef is needed.'));
    const id = resolveCharacter(ref);
    if (id === null) return bad(notShared());
    const skills = await deps.skillsFor(id);
    if (skills === null) return bad(fail('not_found', 'Skills of this character are not available now.'));
    return good({ id, skills, label: labelOf(id) });
  }

  const hulls = (): Promise<HullRef[]> => { hullList ??= loadHulls(engine).catch((e: unknown) => { hullList = null; throw e; }); return hullList; };
  async function hullByName(name: string): Promise<HullRef | null> {
    const t = name.trim().toLowerCase();
    return pickableHulls(await hulls()).find((h) => h.name.toLowerCase() === t) ?? null;
  }
  const names = async (ids: number[]): Promise<Map<number, string>> => {
    const info = await engine.itemInfo([...new Set(ids)]);
    return new Map([...info].map(([k, v]) => [k, v.name]));
  };
  const itemIds = (f: EngineFit): number[] => [f.hullTypeId, ...f.modules.flatMap((m) => (m.chargeTypeId === undefined ? [m.typeId] : [m.typeId, m.chargeTypeId])), ...f.drones.map((d) => d.typeId)];

  // ------------------------------------------------------------------------------------------------------------ character tools

  async function skillGaps(a: Args): Promise<ToolResult> {
    const pg = await pilotOf(a); if (!pg.ok) return pg.result;
    const ref = str(a, 'fitRef');
    if (ref === undefined) return fail('invalid_args', 'fitRef is needed.');
    const sg = await loadRef(ref); if (!sg.ok) return sg.result;
    const { v: pilot } = pg; const fit = sg.v.fit;
    const ids = [...new Set(itemIds(fit))];
    const can = await engine.canUse(pilot.skills, ids);
    const own = new Map<number, FitCanUse['missing'][number]>();
    for (const item of can.items) for (const m of item.missing) { const cur = own.get(m.typeId); if (!cur || m.needs > cur.needs) own.set(m.typeId, m); }
    const need = new Map<number, { needs: number; has: number }>();
    const tl = await trainingListChecked(engine, pilot.skills, [...own.values()]);
    for (const m of tl.list) need.set(m.typeId, { needs: m.needs, has: m.has });
    const nm = await names([...need.keys()]);
    const gaps = [...need].map(([id, v]) => ({ skill: nm.get(id) ?? 'unknown skill', needs: v.needs, has: v.has })).sort((x, y) => (x.skill < y.skill ? -1 : x.skill > y.skill ? 1 : 0));
    return ok('character', { pilot: untrusted(pilot.label), name: untrusted(cut(cleanLine(sg.v.name), 120)), canFly: gaps.length === 0, gaps: gaps.slice(0, 100) }, { ...(gaps.length > 100 ? { truncated: true } : {}), ...(tl.ownOnly ? { notes: GAPS_OWN_ONLY_NOTE } : {}) });
  }

  async function canFly(a: Args): Promise<ToolResult> {
    const pg = await pilotOf(a); if (!pg.ok) return pg.result;
    const { v: pilot } = pg;
    const cls = str(a, 'shipClass')?.toLowerCase();
    const limit = Math.min(PAGE_ROWS, Math.max(1, num(a, 'limit') ?? PAGE_ROWS));
    const all = pickableHulls(await hulls()).filter((h) => cls === undefined || h.hullClass.toLowerCase() === cls);
    const can = await flyableHulls(engine, pilot.skills, all);
    const rows = can.slice(0, limit).map((h) => ({ ship: h.name, shipClass: h.hullClass }));
    return ok('character', { pilot: untrusted(pilot.label), total: can.length, ships: rows }, can.length > rows.length ? { truncated: true } : {});
  }

  // ------------------------------------------------------------------------------------------------------------ solver tools

  const numbers = (n: FitSolveNumbers): unknown => ({ dps: Math.round(n.dps * 100) / 100, ehp: Math.round(n.ehp * 100) / 100, capStable: n.capStable, fits: n.valid });

  async function changeLines(changes: FitSolveChange[]): Promise<unknown[]> {
    const ids = changes.flatMap((c) => [c.from, c.to, c.chargeFrom, c.chargeTo].filter((x): x is number => typeof x === 'number'));
    const nm = ids.length === 0 ? new Map<number, string>() : await names(ids);
    const label = (id: number | null | undefined): string | null => (typeof id === 'number' ? nm.get(id) ?? 'unknown item' : null);
    return changes.slice(0, 60).map((c) => ({
      slot: c.index === null ? c.group : `${c.group} ${c.index + 1}`, from: label(c.from), to: label(c.to), downgrade: c.downgrade,
      ...(c.chargeFrom !== undefined || c.chargeTo !== undefined ? { chargeFrom: label(c.chargeFrom), chargeTo: label(c.chargeTo) } : {}),
      ...(c.quantity !== undefined ? { quantity: c.quantity } : {}),
    }));
  }

  /** Runs a solve under the single-flight slot. */
  async function slot<T>(work: () => Promise<T>): Promise<T | 'busy'> {
    if (solving) return 'busy';
    solving = true;
    try { return await work(); } finally { solving = false; }
  }

  async function solveTool(kind: Kind, a: Args): Promise<ToolResult> {
    const pg = await pilotOf(a); if (!pg.ok) return pg.result;        // the character first: the share gate is set even when the fit is wrong
    const ref = str(a, 'fitRef');
    if (ref === undefined) return fail('invalid_args', 'fitRef is needed.');
    const sg = await loadRef(ref); if (!sg.ok) return sg.result;
    const pol = policyFromArgs(kind, a);
    if (!pol.ok) return fail('invalid_args', pol.why);
    let target: HullRef | null = null;
    if (kind === 'convert') {
      const hullName = str(a, 'hull');
      if (hullName === undefined) return fail('invalid_args', 'hull is needed.');
      target = await hullByName(hullName);
      if (target === null) return fail('invalid_args', 'No such ship.');
    }
    const { v: pilot } = pg; const subject = sg.v;
    const solved = await slot((): Promise<FitSolveResult> => engine.solve({ kind, fit: subject.fit, skills: pilot.skills, policy: pol.policy, ...(target === null ? {} : { target: { hullTypeId: target.typeId } }) }, 'now'));
    if (solved === 'busy') return fail('busy', BUSY_NOTE);
    const s = solved;
    let draftId: string | undefined;
    if (s.fit !== undefined) {
      const name = cut(cleanLine(`${subject.name} (${kind === 'refit' ? 'refit' : kind})`), 120);
      draftId = scratch.add({ name, description: subject.description, fit: s.fit, comments: [], base: subject.base, characterHeld: true, heldBy: [...new Set([pilot.id, ...subject.heldBy])],
        ...(pol.policy.from === 'fallback' ? { policy: { from: 'fallback' as const, kind, baseline: s.baseline.used } } : {}) }).id;   // the "from the fallback" origin: recorded here from the rule the solver ran under, never from the model's arguments   // derived from a character's skills: held
    }
    const b = s.baseline[s.baseline.used];
    const train = (s.train ?? []).slice(0, 3);
    const nm = train.length === 0 ? new Map<number, string>() : await names(train.map((t) => t.skillTypeId));
    return ok('character', {
      pilot: untrusted(pilot.label), status: s.status, from: s.policy?.from ?? pol.policy.from, ...(draftId === undefined ? {} : { draftId }),
      baseline: { used: s.baseline.used, ...(numbers(b) as object) }, ...(s.result === undefined ? {} : { result: numbers(s.result), dpsChange: signedPercent(s.result.dps, b.dps), ehpChange: signedPercent(s.result.ehp, b.ehp) }),
      changes: await changeLines(s.changes), warnings: (s.warnings ?? []).map((w) => cut(cleanLine(w.message), 200)).slice(0, 10),
      ...(s.binding === undefined ? {} : { binding: s.binding.code }),
      ...(train.length === 0 ? {} : { train: train.map((t) => ({ skill: nm.get(t.skillTypeId) ?? 'unknown skill', level: t.level })) }),
    });
  }

  // ------------------------------------------------------------------------------------------------------------ batch tools

  const token = (): string => {
    for (;;) {
      const b = new Uint8Array(8);
      random(b);
      let hex = '';
      for (const x of b) hex += x.toString(16).padStart(2, '0');
      const id = `j_${hex}`;
      if (!jobs.has(id)) return id;
    }
  };

  /** A job that ended frees its place at once; only the newest MAX_FINISHED finished jobs stay readable (the oldest go first). */
  function evict(): void {
    const done = [...jobs].filter(([, j]) => j.finished);
    for (const [id] of done.slice(0, Math.max(0, done.length - MAX_FINISHED))) jobs.delete(id);
  }
  const ended = (kind: string): boolean => kind !== 'running';

  async function batchStart(a: Args, ctx: Ctx): Promise<ToolResult> {
    const pg = await pilotOf(a); if (!pg.ok) return pg.result;
    if (str(a, 'kind') !== 'convert') return fail('invalid_args', 'A batch converts fits to other ships; kind is convert.');
    const fitRefs = Array.isArray(a.fitRefs) ? (a.fitRefs as unknown[]) : [];
    const hullNames = Array.isArray(a.hulls) ? (a.hulls as unknown[]) : [];
    if (fitRefs.length === 0 || fitRefs.some((r) => typeof r !== 'string')) return fail('invalid_args', 'fitRefs is a list of fit refs.');
    if (hullNames.length === 0 || hullNames.some((h) => typeof h !== 'string')) return fail('invalid_args', 'hulls is a list of ship names.');
    if ((fitRefs as string[]).some((r) => r.startsWith('d_'))) return fail('invalid_args', 'A batch takes fits from the library, not drafts.');
    const pol = policyFromArgs('convert', a);
    if (!pol.ok) return fail('invalid_args', pol.why);
    const fits: BatchFit[] = [];
    const seen = new Set<string>();
    for (const r of fitRefs as string[]) {
      const g = await loadRef(r); if (!g.ok) return g.result;
      const row = g.v.row;
      if (row === null || seen.has(row.id)) continue;
      seen.add(row.id);
      sourceMeta.set(row.id, { heldBy: [...g.v.heldBy], base: g.v.base });
      fits.push({ ref: row.id, fit: g.v.fit, name: g.v.name, description: g.v.description, origin: row.provenance.ref.kind === 'esi' ? null : { ref: row.provenance.ref, hash: row.hash } });
    }
    if (fits.length === 0) return fail('invalid_args', 'Give fits from the library.');
    const targets: HullRef[] = [];
    for (const n of hullNames as string[]) {
      const h = await hullByName(n);
      if (h === null) return fail('invalid_args', 'No such ship.');
      if (!targets.some((t) => t.typeId === h.typeId)) targets.push(h);
    }
    for (const j of jobs.values()) {
      if (j.finished) continue;
      const st = await j.run.standing().catch(() => null);
      if (st === null || st.kind === 'running') return fail('busy', BUSY_NOTE);
      j.finished = ended(st.kind);
    }
    evict();
    const { v: pilot } = pg;
    const p = pol.policy;
    const form = { baseline: p.baseline, allowT2toT1: p.allowT2toT1, allowRigChanges: p.allowRigChanges, gates: p.gates, from: p.from };
    const started = await slot(() => runner.begin({ characterId: pilot.id, skills: pilot.skills, form, fits, hulls: targets }));
    if (started === 'busy') return fail('busy', BUSY_NOTE);
    if (ctx.expired()) {
      // the call already answered `timeout`: nobody has this job's token, so it must not run on or stay registered
      await started.cancel().catch(() => undefined);
      await started.close().catch(() => undefined);
      return fail('timeout', NOTES.timeout);
    }
    const jobId = token();
    jobs.set(jobId, { run: started, characterId: pilot.id, finished: false });
    return ok('character', { jobId, fits: fits.length, hulls: targets.length, pairs: started.total() });   // no folder: the results are not library rows
  }

  function jobOf(a: Args): Gate<Job> {
    const id = str(a, 'jobId');
    if (id === undefined) return bad(fail('invalid_args', 'jobId is needed.'));
    const j = jobs.get(id);
    if (!j) return bad(fail('not_found', 'No such batch.'));
    if (!share.isShared(j.characterId)) return bad(notShared());      // the share ended: the batch is the character's
    return good(j);
  }

  async function batchStatus(a: Args): Promise<ToolResult> {
    const g = jobOf(a); if (!g.ok) return g.result;
    const run = g.v.run;
    const st = await run.standing();
    g.v.finished = ended(st.kind);
    const tally = run.tally();
    const read = run.run().read.length;
    const state = st.kind === 'lost' || st.kind === 'expired' ? st.kind : st.status.state;
    const total = run.total();
    return ok('character', {
      state, total, done: st.kind === 'lost' || st.kind === 'expired' ? read : st.status.done,
      waiting: Math.max(0, total - read), read, withFit: tally.drafts, noFit: tally.noFit, uncertain: tally.uncertain,
      ...(st.kind === 'failed' && st.status.failure !== undefined ? { failure: cut(cleanLine(st.status.failure), 200) } : {}),
    });
  }

  /** The scratch draft of a pending batch result, made once (again only when the scratch dropped it), for a row a page lists. */
  function scratchOf(p: Pending): string {
    if (p.scratchId !== undefined && scratch.get(p.scratchId) !== null) return p.scratchId;
    p.scratchId = scratch.add({ name: p.name, description: p.description, fit: p.fit, comments: [], base: p.base, characterHeld: true, heldBy: p.heldBy, ...(p.policy === undefined ? {} : { policy: p.policy }) }).id;
    return p.scratchId;
  }

  async function batchPage(a: Args): Promise<ToolResult> {
    const g = jobOf(a); if (!g.ok) return g.result;
    const run = g.v.run;
    await run.drain();
    const offset = Math.max(0, num(a, 'offset') ?? 0);
    const limit = Math.min(PAGE_ROWS, Math.max(1, num(a, 'limit') ?? PAGE_ROWS));
    const all = run.rows();
    const rows: unknown[] = []; let size = 100; let cutOff = false; let used = 0; let withheld = 0;
    for (const r of all.slice(offset, offset + limit)) {
      const p = r.draftId === null ? undefined : pending.get(r.draftId);     // undefined: no fit, or the result was dropped (the oldest go first)
      // jobOf checked the run's pilot; the holders of the source fit are checked here, on every read (as loadRef does): a row of a holder no longer shared is left out and counted
      if (![...(p?.heldBy ?? []), ...(sourceMeta.get(r.ref)?.heldBy ?? [])].every((id) => share.isShared(id))) { withheld++; used++; continue; }
      const out: Record<string, unknown> = {
        fit: untrusted(cut(cleanLine(r.fitName), 120)), ship: r.hullName, status: r.status, changes: r.changes, dps: r.dDps, ehp: r.dEhp,
        ...(p === undefined ? {} : { draftId: DRAFT_STAND_IN }),
      };
      const n = JSON.stringify(out).length + 1;
      if (rows.length > 0 && size + n > PAGE_CHARS) { cutOff = true; break; }
      if (p !== undefined) out.draftId = scratchOf(p);                       // a scratch draft token (d_...), made only for a row the page lists; never a library row
      rows.push(out); size += n; used++;
    }
    if (offset + used < all.length) cutOff = true;                         // more rows follow: the caller pages on with the next offset
    return ok('character', { total: all.length, offset, rows, ...(withheld > 0 ? { withheld } : {}) }, { ...(cutOff ? { truncated: true } : {}), ...(withheld > 0 ? { notes: BATCH_WITHHELD_NOTE } : {}) });
  }

  // ------------------------------------------------------------------------------------------------------------ table

  const handlers: Record<string, (a: Args, ctx: Ctx) => Promise<ToolResult>> = {
    character_skill_gaps: skillGaps, character_can_fly: canFly,
    fit_refit: (a) => solveTool('refit', a), fit_downgrade: (a) => solveTool('downgrade', a), fit_convert: (a) => solveTool('convert', a),
    fit_batch_start: batchStart, fit_batch_status: batchStatus, fit_batch_page: batchPage,
  };
  const withBudget = <T>(work: (ctx: Ctx) => Promise<T>): Promise<T | 'timeout'> => new Promise((resolve, reject) => {
    let expired = false;
    const timer = setTimeout(() => { expired = true; resolve('timeout'); }, budget);
    work({ expired: () => expired }).then((v) => { clearTimeout(timer); resolve(v); }, (e: unknown) => { clearTimeout(timer); if (!expired) reject(e instanceof Error ? e : new Error(String(e))); });
  });
  async function jobCounts(jobId: string): Promise<JobCounts | null> {
    const j = jobs.get(jobId);
    if (!j) return null;
    try {
      const st = await j.run.standing();
      j.finished = ended(st.kind);
      const tally = j.run.tally();
      const read = j.run.run().read.length;
      const gone = st.kind === 'lost' || st.kind === 'expired';
      return { state: gone ? st.kind : st.status.state, total: j.run.total(), done: gone ? read : st.status.done, withFit: tally.drafts, noFit: tally.noFit };   // nothing of this run is in the library, so the dock has no Open results for it
    } catch { return null; }
  }
  function claimJob(jobId: string, owner: string): boolean {
    const j = jobs.get(jobId);
    if (!j) return false;
    if (j.owner === undefined) j.owner = owner;
    return j.owner === owner;
  }
  async function cancelJob(jobId: string, owner?: string): Promise<boolean> {
    const j = jobs.get(jobId);
    if (!j) return false;
    if (owner !== undefined && !claimJob(jobId, owner)) return false;
    if (!j.finished) { await j.run.cancel().catch(() => undefined); j.finished = true; }
    return true;
  }
  return {
    names: Object.keys(handlers),
    jobCounts, cancelJob, claimJob,
    has: (name) => Object.prototype.hasOwnProperty.call(handlers, name),
    async call(name, args) {
      const h = Object.prototype.hasOwnProperty.call(handlers, name) ? handlers[name] : undefined;
      if (!h) return fail('not_found', 'Unknown tool.');
      try {
        const r = await withBudget((ctx) => h(args, ctx));
        return r === 'timeout' ? fail('timeout', NOTES.timeout) : capResult(r);
      } catch (e) {
        return failureOf(e);
      }
    },
  };
}
