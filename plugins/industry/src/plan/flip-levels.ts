// The ME and TE of a part a re-plan builds for the first time. Industry 0.7.9 and older stored a level only for the blueprints that ran a job
// at Create, so a part bought there and flipped to Build later had none and the engine planned it at ME 0 TE 0. A re-plan now plans such a part
// as the wizard would: at the levels of a blueprint the player owns, else at the default of an assumed one, and it says which level it assumed.
import type { BlueprintRow } from '../assets/types.js';
import { counted } from '../plural.js';

/** The levels an assumed Tech I original is planned at until the user edits them. */
export const ASSUMED_ME = 10;
export const ASSUMED_TE = 20;

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Rec : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) ? v : null);

/** What the fill asks besides the plan: a blueprint's name, and the blueprint of a node with no job. */
export interface LevelsClient { recipe?: (p: { typeId: number }) => Promise<unknown> }
/** The blueprints the player holds: `here` at the project's own places, which the engine is given, and `away`. Null: they could not be read. */
export type Holdings = { readonly here: readonly BlueprintRow[]; readonly away: readonly BlueprintRow[] } | null;
export interface Levels { me: number; te: number }
/** A level the fill assumed, by blueprint type. */
export interface AssumedLevel extends Levels { typeId: number }

type Known = BlueprintRow & Levels;
const better = (a: Levels, b: Levels): number => b.me - a.me || b.te - a.te;
/** The rows of `typeId` the engine would build from: its originals when there is one, else its copies with runs left, best levels first. */
function usable(rows: readonly BlueprintRow[], typeId: number): Known[] {
  const known = rows.filter((r): r is Known => r.typeId === typeId && r.me !== null && r.te !== null && r.me >= 0 && r.me <= 10 && r.te >= 0 && r.te <= 20);
  const originals = known.filter((r) => r.kind === 'original').sort(better);
  return originals.length > 0 ? originals : known.filter((r) => r.kind === 'copy' && (r.runs ?? 0) > 0).sort(better);
}

/** What the engine builds `typeId` from when it is given `rows`: an original, copies, or nothing of the player's (null). */
export const heldKind = (rows: readonly BlueprintRow[], typeId: number): 'original' | 'copy' | null => usable(rows, typeId)[0]?.kind ?? null;

/**
 * The level a plan may count on for `typeId` when it runs on `rows` the engine is not shown (they are at no ticked place): the best original's,
 * else the lowest ME and the lowest TE of its copies, so no run is planned better than the copy it may run on. Null without a usable row.
 */
export function safeLevels(rows: readonly BlueprintRow[], typeId: number): Levels | null {
  const all = usable(rows, typeId), [best] = all;
  if (best === undefined) return null;
  return best.kind === 'original' ? { me: best.me, te: best.te } : { me: Math.min(...all.map((r) => r.me)), te: Math.min(...all.map((r) => r.te)) };
}

/** The lowest and the highest levels the engine builds `typeId` at when it is given `rows`; null without a usable row. */
export function levelSpan(rows: readonly BlueprintRow[], typeId: number): { low: Levels; high: Levels } | null {
  const all = usable(rows, typeId), low = safeLevels(rows, typeId);
  if (low === null) return null;
  return { low, high: all[0]!.kind === 'original' ? low : { me: Math.max(...all.map((r) => r.me)), te: Math.max(...all.map((r) => r.te)) } };
}

/** The runs the copies of `typeId` in `rows` hold together; null with an original (no limit) and without a usable row. */
export function copyRunsOf(rows: readonly BlueprintRow[], typeId: number): number | null {
  const all = usable(rows, typeId);
  return all.length === 0 || all[0]!.kind === 'original' ? null : all.reduce((n, r) => n + (r.runs ?? 0) * Math.max(1, r.quantity), 0);
}

/** The manufacturing blueprint of a product (or the blueprint itself) with its name; null when the engine cannot tell. */
async function blueprintOf(client: LevelsClient, typeId: number): Promise<{ id: number; name: string } | null> {
  try {
    const a = list(rec(await client.recipe?.({ typeId })).activities).map(rec).find((x) => x.kind === 'manufacturing');
    const id = int(a?.blueprintId);
    return id === null ? null : { id, name: typeof a!.blueprintName === 'string' && a!.blueprintName !== '' ? a!.blueprintName : `Blueprint ${id}` };
  } catch { return null; }
}

/**
 * The blueprint types `result` builds from at a level nobody gave: a manufacturing node that runs jobs, or that the engine blocked (its parts
 * are sized by its level too), whose blueprint is not owned, not invented and not named by `input.blueprints`.
 */
async function unleveled(client: LevelsClient, input: Rec, result: unknown): Promise<number[]> {
  const r = rec(result), nodes = list(r.nodes).map(rec), given = rec(input.blueprints);
  const invented = new Set(nodes.filter((n) => n.kind === 'invention').map((n) => int(n.typeId)));
  const blocked = new Set(list(r.warnings).map(rec).filter((w) => w.severity === 'blocking').map((w) => w.node));
  const jobBp = new Map<string, number>();
  for (const j of list(r.jobs).map(rec)) {
    const bp = int(j.blueprintTypeId);
    if (typeof j.id === 'string' && bp !== null) jobBp.set(j.id.split(':').slice(0, 2).join(':'), bp);
  }
  const out = new Set<number>();
  for (const n of nodes) {
    if (n.kind !== 'manufacturing' || typeof n.key !== 'string' || rec(n.blueprint).source === 'owned') continue;
    const type = int(n.typeId);
    const bp = jobBp.get(n.key) ?? (blocked.has(n.key) && type !== null ? (await blueprintOf(client, type))?.id : undefined);
    if (bp !== undefined && !invented.has(bp) && !(String(bp) in given)) out.add(bp);
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * `input` with the stored owned levels as today's holdings have them. A blueprint at the project's places is the engine's to read, so its
 * copies need no level and its original has its own; one only elsewhere has its safe level. A level the player set or the plan assumed stays, and
 * so does every level when nothing was read.
 */
export function todaysLevels<I extends Rec>(input: I, held: Holdings): I {
  if (held === null) return input;
  const out: Rec = {};
  for (const [key, v] of Object.entries(rec(input.blueprints))) {
    const typeId = Number(key), [here] = usable(held.here, typeId);
    if (rec(v).assumed !== false) { out[key] = v; continue; }
    if (here?.kind === 'copy') continue;
    const own = here ?? safeLevels(held.away, typeId);
    out[key] = own === null ? v : { me: own.me, te: own.te, runs: 0, assumed: false };
  }
  return withBlueprints(input, out);
}

/** `input` with exactly these levels; none leave the key out, as at Create. */
function withBlueprints<I extends Rec>(input: I, blueprints: Rec): I {
  const { blueprints: _old, ...rest } = input;
  return (Object.keys(blueprints).length > 0 ? { ...rest, blueprints } : rest) as I;
}

/** The runs of each blueprint `plan` makes beyond the player's copies, by node key: the engine plans them at ME 0 / TE 0 and says so. */
export function runsShort(plan: unknown): ReadonlyMap<string, number> {
  const r = rec(plan), out = new Map<string, number>();
  for (const w of list(r.warnings).map(rec)) if (w.code === 'blueprint_runs_short') out.set(String(w.node), 0);
  for (const j of list(r.jobs).map(rec)) {
    const node = String(j.id).split(':').slice(0, 2).join(':');
    if (out.has(node) && (j.me ?? 0) === 0 && (j.te ?? 0) === 0) out.set(node, out.get(node)! + Number(j.runs ?? 0));
  }
  return out;
}

/** Each fill can only bring new parts of the chain into the plan (a cheaper build), so it settles in a pass or two. */
const ROUNDS = 5;

/** The refusal of a plan that needs a level only the player's blueprints can tell. */
export const BLUEPRINTS_UNREAD = 'Your blueprints could not be read, so this change was not applied: it needs their ME and TE. The project is unchanged. Try again.';
/** What a re-plan without that read says, when the project counts on blueprints the player holds. */
export const BLUEPRINTS_KEPT = 'Your blueprints could not be read; the plan keeps the ME and TE it had';
export class BlueprintsUnread extends Error { constructor() { super(BLUEPRINTS_UNREAD); this.name = 'BlueprintsUnread'; } }

/**
 * `input` and its answer `made` with a level for every blueprint the plan builds from that the engine found none for at the project's places:
 * the plan is made again only when one was missing. An input with its own ME or TE for every blueprint is left as it is.
 */
export async function withLevels<I extends Rec, R extends { result: unknown }>(
  client: LevelsClient, plan: (input: I) => Promise<R>, input: I, made: R, held: Holdings,
): Promise<{ input: I; made: R; assumed: AssumedLevel[] }> {
  const assumed: AssumedLevel[] = [];
  let at = input, answer = made;
  if (input.me !== undefined || input.te !== undefined) return { input: at, made: answer, assumed };
  for (let i = 0; i < ROUNDS; i++) {
    const missing = await unleveled(client, at, answer.result);
    if (missing.length === 0) break;
    if (held === null) throw new BlueprintsUnread();
    const blueprints: Rec = { ...rec(at.blueprints) };
    for (const typeId of missing) {
      const own = safeLevels(held.away, typeId);
      if (own === null) assumed.push({ typeId, me: ASSUMED_ME, te: ASSUMED_TE });
      blueprints[String(typeId)] = own === null ? { me: ASSUMED_ME, te: ASSUMED_TE, runs: 0, assumed: true } : { me: own.me, te: own.te, runs: 0, assumed: false };
    }
    at = { ...at, blueprints };
    answer = await plan(at);
  }
  return { input: at, made: answer, assumed };
}

/** What a re-plan says of the levels it assumed, in the words of the wizard's Review; null when it assumed none. */
export async function assumedNote(client: LevelsClient, assumed: readonly AssumedLevel[]): Promise<string | null> {
  const [a] = assumed;
  if (a === undefined) return null;
  if (assumed.length === 1) return `${(await blueprintOf(client, a.typeId))?.name ?? `Blueprint ${a.typeId}`} assumed: ME ${a.me} / TE ${a.te}`;
  return `${counted(assumed.length, 'blueprint')} you do not own are assumed at ME ${a.me} / TE ${a.te}`;
}
