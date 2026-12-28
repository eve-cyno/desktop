// Batch conversion, the results side. A run starts an engine job, makes a
// NULL-owner results folder "Conversion results {date}", and turns each result page into drafts as it reads it. The owned `runs` row holds the job id, the pairs (refs x hulls), the
// character, `endedAt` and the key (ref, hullTypeId) of every pair read, written BEFORE the page is acknowledged (the next jobPage call names its cursor). It never holds an outcome, a
// status, a number or a count. Those, and the warnings, live in this object (page memory) and go nowhere else. Drafts carry the fit only: no pilot numbers, no status, no character.
import type { EngineClient, EngineFit, FitJobResult, FitJobSpec, FitJobStatus, FitSolveWarning, SkillInput } from '../engine/types.js';
import { signedPercent } from './acceptance.js';
import { batchPolicy, jobSpec, type BatchFit, type BatchForm, type HullRef } from './batch.js';
import type { Draft, Folder, LibraryRow, Run } from './model.js';
import { designKeyFrom } from './model.js';
import { t } from './strings.js';
import type { Crud, LibraryStore } from '../store/types.js';

/** A page of results is at most 50 (the host's cap). */
export const PAGE = 50;

/** What the runner needs from the library for each fit: the display name, and where the draft came from (null for an in-game fit: that link is the owned `origins` table's). */
export type RunSource = BatchFit;

export interface RunnerDeps {
  engine: Pick<EngineClient, 'jobStart' | 'jobStatus' | 'jobPage' | 'jobCancel' | 'hash' | 'itemInfo'>;
  store: { runs: Crud<Run, number>; folders: Crud<Folder, null>; put: LibraryStore['put']; rows: LibraryStore['rows'] };
  now(): Date;
  newId(): string;
  /**
   * Where the results of a MODEL-started run go instead of the library: a result the model asked for is not a Local row until the user
   * presses Accept. The sink keeps the results (page memory) and answers the id each one is known by, in the order given; nothing is stored. Absent: the run is the user's own and
   * writes drafts into its folder, as before.
   */
  sink?(entries: ReadonlyArray<{ row: LibraryRow; body: Draft; source: string }>, run: Run): string[];
}

/** One pair as the report table shows it. Page memory only. */
export interface PairSummary {
  key: string; ref: string; hullTypeId: number; fitName: string; hullName: string;
  status: 'ok' | 'ok_with_downgrades' | 'no_candidate' | 'uncertain';
  changes: number; dDps: string | null; dEhp: string | null; dpsPct: number | null; ehpPct: number | null; warnings: FitSolveWarning[]; draftId: string | null;
}

/** What the engine's answer means for the page. */
export type Standing =
  | { kind: 'running'; status: FitJobStatus }
  | { kind: 'done'; status: FitJobStatus }                     // finished
  | { kind: 'cancelled'; status: FitJobStatus }                // cancelled
  | { kind: 'failed'; status: FitJobStatus }
  | { kind: 'lost'; done: number; total: number }              // lost: the engine that ran the job is gone; Resume the pairs not read
  | { kind: 'expired'; unread: number };                       // expired: the retention ended; Run them again for the pairs not read

export interface ActiveRun {
  readonly runId: string;
  readonly folder: Folder;
  run(): Run;
  total(): number;
  /** The pairs not read yet. */
  unread(): Array<[string, number]>;
  rows(): PairSummary[];
  /** The count lines of a finished or cancelled run, from the pairs this page has read. */
  tally(): { drafts: number; noFit: number; uncertain: number };
  /** The names of the skills in warning train lines, as far as the engine knows them. */
  nameOf(typeId: number): string | undefined;
  /** Reads every page that is ready, one at a time: drafts first, then the keys, then the acknowledgement. */
  drain(): Promise<number>;
  /** The job's state mapped as the progress and result views need it; a finished job is drained first. */
  standing(): Promise<Standing>;
  cancel(): Promise<FitJobStatus | null>;
  /** Resume and Run them again: a new job for the pairs not read (a superset of rectangles: pairs already read are skipped by their keys). False when no fit of the pairs not read is left: nothing started, and the run is closed. */
  again(skills: SkillInput, fits: readonly RunSource[]): Promise<boolean>;
  /** The user is done with the run: a page that comes back does not offer it again. */
  close(): Promise<void>;
}

const hasFit = (s: PairSummary['status']): boolean => s === 'ok' || s === 'ok_with_downgrades';
const keyOf = (ref: string, hull: number): string => `${hull}\u0000${ref}`;
const codeOf = (e: unknown): string | undefined => (typeof (e as { code?: unknown } | null)?.code === 'string' ? (e as { code: string }).code : undefined);
/** The date of the folder name: the calendar day on the user's clock, in the form the boards write it (2026-11-03). */
export const dayOf = (d: Date): string => `${String(d.getFullYear()).padStart(4, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export interface Runner {
  /** Starts the job and records the run. Throws the engine's error (the caller shows its code). */
  begin(i: { characterId: number; skills: SkillInput; form: BatchForm; fits: readonly RunSource[]; hulls: readonly HullRef[] }): Promise<ActiveRun>;
  /** A run of an earlier page: reads the job's state and the library's fits again. */
  attach(run: Run, folder: Folder, fits: readonly RunSource[], hulls: readonly HullRef[]): ActiveRun;
  /** Closes a run of an earlier page that cannot be shown (its folder or its fits are gone). */
  closeRun(run: Run): Promise<void>;
}

export function createRunner(deps: RunnerDeps): Runner {
  const { engine, store } = deps;

  function activate(initial: Run, folder: Folder, sources: Map<string, RunSource>, hullsById: Map<number, HullRef>): ActiveRun {
    let run: Run = structuredClone(initial);
    const readPairs = new Map<string, [string, number]>(run.read.map(([r, h]): [string, [string, number]] => [keyOf(r, h), [r, h]]));   // the read pairs: the one source of the row's `read`
    const memory = new Map<string, PairSummary>();
    const names = new Map<number, string>();
    let chain: Promise<unknown> = Promise.resolve();
    const serial = <T>(fn: () => Promise<T>): Promise<T> => { const next = chain.then(fn, fn); chain = next.catch(() => undefined); return next; };
    const total = (): number => run.refs.length * run.hulls.length;

    /** Writes the row. Only called inside `serial`, so two writers never overlap. */
    async function writeRun(next: Run): Promise<void> {
      if (deps.sink === undefined) await store.runs.put(structuredClone(next), next.characterId);   // a model-started run lives in page memory only: no row, nothing for a reloaded page to recover and write drafts from
      run = next;
    }
    /** Every change of the row goes through the queue; `change` sees the row as it is when its turn comes, with `read` built from the pairs held in memory. */
    const update = (change: (cur: Run) => Run | null): Promise<void> => serial(async () => {
      const next = change({ ...run, read: [...readPairs.values()] });
      if (next !== null) await writeRun(next);
    });

    async function entryOf(r: FitJobResult, fit: EngineFit): Promise<{ row: LibraryRow; body: Draft }> {
      const src = sources.get(r.ref);
      const hull = hullsById.get(r.hullTypeId);
      const pair = run.refs.indexOf(r.ref) * run.hulls.length + run.hulls.indexOf(r.hullTypeId);
      const id = deps.newId();
      const stamp = deps.now().toISOString();
      const h = deps.sink !== undefined ? null : await engine.hash(structuredClone(fit), 'idle').catch(() => null);   // a sink result is not stored, so it is not hashed
      const provenance = { source: 'batch' as const, ref: { kind: 'batch' as const, runId: `${run.id}/${pair}` } };
      const row: LibraryRow = {
        id, root: 'local', ownerKey: 'local', folderId: folder.id, name: src?.name ?? '', hullTypeId: r.hullTypeId, hullName: hull?.name ?? '', hullClass: hull?.hullClass ?? '', tags: [],
        hash: h?.hash ?? '', hashVersion: h?.hashVersion ?? 0, designKey: h === null ? '' : designKeyFrom({ provenance }, h), kind: 'draft', badges: [{ kind: 'draft', text: t('fm.bd.draft') }],
        provenance, createdAt: stamp, updatedAt: stamp,
      };
      const o = src?.origin ?? null;
      const body: Draft = {
        id, name: row.name, description: src?.description ?? '', fit: structuredClone(fit), unresolved: [], comments: [],
        derivedFrom: o !== null && o.ref.kind !== 'esi' ? { ref: structuredClone(o.ref), baseHash: o.hash } : null, reason: 'batch', baseChanged: false,
      };
      return { row, body };
    }

    /** One page: drafts, then the keys. A pair whose key is already in `runs` makes no second draft. The caller acknowledges afterwards, by naming the cursor. */
    async function absorb(results: readonly FitJobResult[]): Promise<void> {
      const fresh: FitJobResult[] = [];
      for (const r of results) {
        const k = keyOf(r.ref, r.hullTypeId);
        if (readPairs.has(k) || fresh.some((f) => keyOf(f.ref, f.hullTypeId) === k)) continue;
        fresh.push(r);
      }
      if (fresh.length === 0) return;
      const ids = new Set<number>();
      for (const r of fresh) for (const w of r.solve.warnings ?? []) if (w.code === 'capacitor') for (const x of w.train ?? []) ids.add(x.skillTypeId);
      const missing = [...ids].filter((i) => !names.has(i));
      if (missing.length > 0) { try { for (const [id, info] of await engine.itemInfo(missing)) names.set(id, info.name); } catch { /* a train line without a name is dropped */ } }
      const entries: Array<{ row: LibraryRow; body: Draft; source: string }> = [];
      const summaries: PairSummary[] = [];
      for (const r of fresh) {
        const s = r.solve; const status = s.status;
        let draftId: string | null = null;
        if (hasFit(status) && s.fit !== undefined) { const e = await entryOf(r, s.fit); entries.push({ ...e, source: r.ref }); draftId = e.row.id; }
        const b = s.baseline[s.baseline.used];
        summaries.push({
          key: keyOf(r.ref, r.hullTypeId), ref: r.ref, hullTypeId: r.hullTypeId, fitName: sources.get(r.ref)?.name ?? '', hullName: hullsById.get(r.hullTypeId)?.name ?? '', status,
          changes: s.changes.length, dDps: s.result === undefined ? null : signedPercent(s.result.dps, b.dps), dEhp: s.result === undefined ? null : signedPercent(s.result.ehp, b.ehp),
          dpsPct: s.result === undefined || !(b.dps > 0) ? null : (s.result.dps / b.dps - 1) * 100, ehpPct: s.result === undefined || !(b.ehp > 0) ? null : (s.result.ehp / b.ehp - 1) * 100,
          warnings: Array.isArray(s.warnings) ? s.warnings : [], draftId,
        });
      }
      if (entries.length > 0 && deps.sink === undefined) {
        const typeIds = [...new Set(entries.flatMap((e) => itemIds(e.body.fit)))];
        const unknown = typeIds.filter((i) => !names.has(i));
        if (unknown.length > 0) { try { for (const [id, info] of await engine.itemInfo(unknown)) names.set(id, info.name); } catch { /* a draft without module names is still found by its other words */ } }
      }
      if (entries.length > 0 && deps.sink !== undefined) {
        const ids = deps.sink(entries, run);
        for (const s of summaries) { const at = entries.findIndex((e) => e.row.id === s.draftId); if (at >= 0) s.draftId = ids[at] ?? null; }
      } else if (entries.length > 0) await store.put(entries.map(({ row, body }) => ({ row, body, owner: null, names: [...new Set(itemIds(body.fit).flatMap((i) => { const n = names.get(i); return n === undefined ? [] : [n]; }))] })));   // names: for the search index only, like every other draft                                       // 1. the drafts (the store links an identical (hash, ref) instead of adding it twice)
      const next = new Map(readPairs);
      for (const r of fresh) next.set(keyOf(r.ref, r.hullTypeId), [r.ref, r.hullTypeId]);
      await writeRun({ ...run, read: [...next.values()] });   // 2. the keys, before the page is acknowledged
      for (const [k, v] of next) readPairs.set(k, v);
      for (const s of summaries) memory.set(s.key, s);
    }

    const drain = (): Promise<number> => serial(async () => {
      let n = 0; let cursor: string | undefined;
      for (;;) {
        const page = await engine.jobPage(run.jobId, PAGE, cursor);                          // naming `cursor` acknowledges the page absorbed below on the previous turn
        cursor = page.cursor;
        if (page.results.length === 0) return n;
        await absorb(page.results);
        n += page.results.length;
      }
    });

    async function seen(st: FitJobStatus): Promise<void> {
      if (run.endedAt === undefined && st.endedAt !== undefined) await update((cur) => (cur.endedAt === undefined ? { ...cur, endedAt: st.endedAt! } : null));
    }

    /** A results folder that never got a draft (the batch was cancelled or failed before the first one landed) is not left behind empty. */
    async function dropEmptyFolder(): Promise<void> {
      if (deps.sink !== undefined) return;                                                  // no folder was made
      try { if ((await store.rows({ root: 'local', folderId: folder.id, limit: 1 })).rows.length === 0) await store.folders.remove(folder.id); } catch { /* a folder that stays is only clutter */ }
    }
    const close = async (): Promise<void> => { await update((cur) => (cur.closed === true ? null : { ...cur, closed: true })); await dropEmptyFolder(); };

    const standing = async (): Promise<Standing> => {
      let st: FitJobStatus;
      try { st = await engine.jobStatus(run.jobId); } catch (e) {
        if (codeOf(e) !== 'not_found') throw e;
        // the app restarted, so the host's map and the engine are new: endedAt unset -> lost; set -> expired with the pairs not read
        return run.endedAt === undefined ? { kind: 'lost', done: readPairs.size, total: total() } : { kind: 'expired', unread: total() - readPairs.size };
      }
      switch (st.state) {
        case 'queued': case 'running': return { kind: 'running', status: st };
        case 'lost': return { kind: 'lost', done: readPairs.size, total: total() };
        case 'expired': return { kind: 'expired', unread: st.unread };
        default: {
          await seen(st);
          await drain();
          return { kind: st.state, status: st } as Standing;                                  // done, cancelled, failed
        }
      }
    };

    return {
      runId: run.id, folder,
      run: () => structuredClone(run),
      total,
      unread: () => run.refs.flatMap((r) => run.hulls.filter((h) => !readPairs.has(keyOf(r, h))).map((h): [string, number] => [r, h])),
      rows: () => [...memory.values()],
      tally: () => {
        const all = [...memory.values()];
        return { drafts: all.filter((s) => hasFit(s.status)).length, noFit: all.filter((s) => s.status === 'no_candidate').length, uncertain: all.filter((s) => s.status === 'uncertain').length };
      },
      nameOf: (id) => names.get(id),
      drain, standing, close,
      cancel: async () => { try { return await engine.jobCancel(run.jobId); } catch { return null; } },
      again: async (skills, fits) => {
        const unreadKeys = new Set(run.refs.flatMap((r) => run.hulls.filter((h) => !readPairs.has(keyOf(r, h))).map((h) => keyOf(r, h))));
        const todo = [...unreadKeys].map((k) => { const i = k.indexOf('\u0000'); return { hull: Number(k.slice(0, i)), ref: k.slice(i + 1) }; });
        const refs = new Set(todo.map((p) => p.ref)); const hulls = [...new Set(todo.map((p) => p.hull))];
        for (const f of fits) sources.set(f.ref, f);
        const spec: FitJobSpec = jobSpec({ fits: fits.filter((f) => refs.has(f.ref)), hulls, skills, policy: batchPolicy(run.policy) });
        if (spec.fits.length === 0 || spec.hulls.length === 0) { await close(); return false; }
        const started = await engine.jobStart(spec);
        await update((cur) => { const { endedAt: _x, ...keep } = cur; return { ...keep, jobId: started.jobId }; });
        return true;
      },
    };
  }

  return {
    async begin(i) {
      // Same day and same name: " (2)", " (3)", ... A results folder of an earlier run is never reused.
      const taken = new Set((await store.folders.list()).filter((f) => f.parentId === null).map((f) => f.name));
      const base = t('fm.sv.9.folder', { date: dayOf(deps.now()) });
      let name = base;
      for (let n = 2; taken.has(name); n++) name = `${base} (${n})`;
      const folder: Folder = { id: deps.newId(), parentId: null, name };
      const spec = jobSpec({ fits: i.fits, hulls: i.hulls.map((h) => h.typeId), skills: i.skills, policy: batchPolicy(i.form) });
      const started = await engine.jobStart(spec);
      const run: Run = {
        id: started.jobId, jobId: started.jobId, characterId: i.characterId, folderId: folder.id, refs: spec.fits.map((f) => f.ref), hulls: [...spec.hulls],
        policy: { baseline: i.form.baseline, allowT2toT1: i.form.allowT2toT1, allowRigChanges: i.form.allowRigChanges, ...(i.form.gates ? { gates: structuredClone(i.form.gates) } : {}), ...(i.form.from ? { from: i.form.from } : {}) }, read: [],
      };
      try {
        if (deps.sink === undefined) {
          await store.folders.put(folder, null);
          await store.runs.put(run, run.characterId);
        }
      } catch (e) {
        void engine.jobCancel(started.jobId).catch(() => undefined);
        throw e;
      }
      return activate(run, folder, new Map(i.fits.map((f) => [f.ref, f])), new Map(i.hulls.map((h) => [h.typeId, h])));
    },
    attach(run, folder, fits, hulls) {
      return activate(run, folder, new Map(fits.map((f) => [f.ref, f])), new Map(hulls.map((h) => [h.typeId, h])));
    },
    async closeRun(run) {
      await engine.jobCancel(run.jobId).catch(() => undefined);                          // a job that still runs would hold the host's one job slot; not_found for a job the engine no longer knows
      await store.runs.put(structuredClone({ ...run, closed: true as const }), run.characterId);
    },
  };
}

/** The runs that still have pairs to read and that the user has not closed: what a page that comes back looks at (lost and expired runs). */
export const openRuns = (runs: readonly Run[]): Run[] => runs.filter((r) => r.closed !== true && r.read.length < r.refs.length * r.hulls.length);

/** The character a results folder was made for, joined from the owned `runs` table at display time; null once the character (and with it the run) is gone. */
/** The type ids of the modules, charges, drones and cargo of a fit: the items whose names the search index keeps. */
const itemIds = (f: EngineFit): number[] => [...f.modules.flatMap((m) => (m.chargeTypeId === undefined ? [m.typeId] : [m.typeId, m.chargeTypeId])), ...f.drones.map((d) => d.typeId), ...f.cargo.map((c) => c.typeId)];

export function characterOfFolder(runs: readonly Run[], folderId: string): number | null {
  return runs.find((r) => r.folderId === folderId)?.characterId ?? null;
}
