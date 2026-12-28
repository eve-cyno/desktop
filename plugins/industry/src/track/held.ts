// The blueprints a project can count on now: what a re-plan and the live plan give the engine, as Create gave it the ones it read. A copy in a
// running job is not free, and a failed read says nothing of what the player holds, so the copies the revision was planned with then stand in.
import type { BlueprintRow, JobRow } from '../assets/types.js';
import type { Fact, Revision } from '../store/schema.js';
import type { TrackLive } from './input.js';
import { foldLinks } from './links.js';

/** `here`: the rows at the project's own places, the only ones the engine sees; `away`: the others; `read`: false when the read failed. */
export interface HeldBlueprints { readonly here: BlueprintRow[]; readonly away: BlueprintRow[]; readonly read: boolean }

type Frozen = NonNullable<Revision['basis']>['frozen']['blueprints'][string];
const DONE = new Set(['delivered', 'cancelled', 'reverted']);
const known = (r: BlueprintRow): boolean => r.me !== null && r.te !== null;
const runsOf = (rows: readonly BlueprintRow[]): number => rows.reduce((n, r) => n + (r.runs ?? 0), 0);

/** The blueprints of `type` a revision was planned with, as rows at `placeId`. */
function frozenRows(type: number, f: Frozen, placeId: number): BlueprintRow[] {
  const row = (kind: 'original' | 'copy', me: number, te: number, runs: number | null, i: number): BlueprintRow =>
    ({ typeId: type, kind, quantity: 1, me, te, runs, placeId, holder: 'char', ownerKey: '', itemKey: `planned:${type}:${i}` });
  const copies = f.copies ?? [];
  return copies.length > 0 ? copies.map((c, i) => row('copy', c.me, c.te, c.runs, i)) : f.original === undefined ? [] : [row('original', f.original.me, f.original.te, null, 0)];
}

/** `copies` without the runs `jobs` hold: a job's own copy is the one of the level it was planned on, then the one with as many runs. */
function without(copies: readonly BlueprintRow[], jobs: ReadonlyArray<{ runs: number; level: { me: number; te: number } | undefined }>, take: number): BlueprintRow[] {
  const out = copies.map((r) => ({ ...r, runs: r.runs ?? 0 }));
  let left = take;
  for (const j of jobs) {
    for (let need = Math.min(j.runs, left); need > 0;) {
      const free = out.filter((r) => r.runs > 0);
      const level = free.filter((r) => r.me === j.level?.me && r.te === j.level?.te);
      const from = level.length > 0 ? level : free;
      const c = from.find((r) => r.runs === need) ?? from.find((r) => r.runs > need) ?? from[0];
      if (c === undefined) break;
      const n = Math.min(c.runs, need);
      c.runs -= n; need -= n; left -= n;
    }
  }
  return out.filter((r) => r.runs > 0);
}

/**
 * The blueprints of a revision from the live read. Assets may or may not list a copy that is in a job (its industry read and its blueprint read
 * are not of one moment either), so a job in progress takes its runs from the listed copies only as far as they exceed what the plan still
 * needs of them.
 */
export function heldBlueprints(rev: Pick<Revision, 'input' | 'basis'>, facts: readonly Fact[], live: Pick<TrackLive, 'blueprints' | 'jobs'>): HeldBlueprints {
  const places = (Array.isArray(rev.input.stockPlaces) ? rev.input.stockPlaces : []) as number[];
  const own = new Set(places), read = live.blueprints !== undefined;
  // One row per blueprint: a stack of copies is as many copies.
  const listed = (live.blueprints ?? []).flatMap((r) => (r.kind === 'copy' && r.quantity > 1 && r.quantity <= 1000 ? Array.from({ length: r.quantity }, () => ({ ...r, quantity: 1 })) : [r]));
  const away = listed.filter((r) => !own.has(r.placeId));
  const byType = new Map<number, BlueprintRow[]>();
  for (const r of listed) if (own.has(r.placeId)) byType.set(r.typeId, [...(byType.get(r.typeId) ?? []), r]);

  const frozen = rev.basis?.frozen.blueprints ?? {}, carried = rev.basis?.carried ?? {};
  // A job key ends with its ordinal, which counts on from the carried jobs of its node (engine PlannedJob.ID).
  const ordinal = (key: string): number => Number(key.split(':')[2]);
  const firstOrdinal = (key: string): number => Math.max(0, ...Object.keys(carried).filter((k) => k.split(':').slice(0, 2).join(':') === key.split(':').slice(0, 2).join(':')).map(ordinal)) + 1;
  const { links } = foldLinks(facts);
  const keyOf = new Map([...links].map(([k, id]) => [id, k] as const));
  const jobsOf = new Map<number, JobRow[]>();
  for (const j of live.jobs ?? []) if (j.activity === 1 && j.blueprintTypeId !== null) jobsOf.set(j.blueprintTypeId, [...(jobsOf.get(j.blueprintTypeId) ?? []), j]);

  for (const type of new Set([...byType.keys(), ...Object.keys(frozen).map(Number)])) {
    const f = frozen[String(type)], first = places[0];
    const rows = byType.get(type) ?? [];
    // Without the blueprints scope Assets lists the item and not its levels.
    const silent = !read || (rows.length > 0 && !rows.some(known));
    if (silent && (f === undefined || first === undefined)) continue;
    const planned = f === undefined || first === undefined ? [] : frozenRows(type, f, first);
    const jobs = (jobsOf.get(type) ?? []).map((j) => ({ j, key: keyOf.get(j.jobId), runs: j.runs ?? 0 }));
    const held = jobs.filter(({ j, key }) => !DONE.has(j.status) && (key !== undefined || j.placeId === null || own.has(j.placeId)));
    // The jobs this revision was planned with: a carried one was running when it was made, so its copies are not in `frozen`.
    const started = jobs.filter(({ j, key }) => key !== undefined && !(key in carried) && j.status !== 'cancelled');
    const level = (x: { key: string | undefined }) => (x.key === undefined || x.key in carried ? undefined : f?.copies?.[ordinal(x.key) - firstOrdinal(x.key)]);
    const spent = (xs: typeof jobs) => xs.map((x) => ({ runs: x.runs, level: level(x) }));
    const total = (xs: typeof jobs): number => xs.reduce((n, x) => n + x.runs, 0);
    if (silent) {
      byType.set(type, planned.some((r) => r.kind === 'original') ? planned : without(planned, spent(started), total(started)));
      continue;
    }
    const originals = rows.filter((r) => r.kind === 'original'), copies = rows.filter((r) => r.kind === 'copy');
    if (originals.length > 0) continue;
    // An original in a job is not listed, and it is back when the job ends.
    if (planned.some((r) => r.kind === 'original') && held.length > 0) { byType.set(type, [...planned, ...rows]); continue; }
    const needs = Math.max(0, runsOf(planned) - total(started));
    byType.set(type, without(copies, spent(held), Math.min(total(held), Math.max(0, runsOf(copies) - needs))));
  }
  return { here: [...byType.values()].flat(), away, read };
}
