// The facts the tracker writes.
//
// An ask is the engine's "is this your job?": a plan job with several Assets rows that could be it. Choosing a candidate writes
// `job_linked`; "None of these" (`null`) writes nothing, and the runner hides the ask for the session (still an open question; nothing written is
// the answer a later choice can still overturn).
//
// A carried job is a `basis.carried` key: a job linked before a re-baseline, kept as WIP. Engine 2.2.0 leaves it out of
// TrackResult.jobs (track.go:496-500), so the plugin shows it from the basis and its facts, and the user marks it by hand: "delivered"
// writes `delivered_seen` with the key, "cancelled" writes `step_skipped` with the key and no step, which the engine folds as the job's
// mark (track_facts.go rule 7 and rules 5-6). Every fact is appended, never rewritten (a correction voids an earlier one).
import type { BlockedChoice, Fact, FactKind } from '../store/schema.js';
import type { Store } from '../store/store.js';
import { createUuid7 } from '../store/uuid7.js';
import type { TrackWireFact } from './input.js';
import type { JobRow } from '../assets/types.js';
import { foldLinks } from './links.js';
import type { JobMark } from './links.js';

const iso = (ms: number): string => new Date(ms).toISOString();
const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** A mark that changes whenever a fact is appended: the count and the last fact's id (facts are only appended, never rewritten). */
export function factsMark(facts: readonly Fact[]): string {
  return `${facts.length}:${facts.at(-1)?.id ?? ''}`;
}

/** The record kinds a Track run stores: a link and a delivery the engine saw (track_facts.go), and an unlink the runner writes. */
const RECORD_KINDS = new Set<FactKind>(['job_linked', 'job_unlinked', 'delivered_seen']);

/** The ESI statuses after which a linked job builds nothing: its key goes back to the matcher. */
const ENDED_UNBUILT = new Set(['cancelled', 'reverted']);

/** A stored fact as the engine reads it: `at` in Unix ms, the note left out. The caller checks the engine bounds. */
export function toWire(f: Fact): TrackWireFact {
  const w: TrackWireFact = { id: f.id, at: Date.parse(f.at), kind: f.kind };
  if (f.jobKey !== undefined) w.jobKey = f.jobKey;
  if (f.nodeKey !== undefined) w.nodeKey = f.nodeKey;
  if (f.step !== undefined) w.step = f.step;
  if (f.quantity !== undefined) w.quantity = f.quantity;
  if (f.esiJobId !== undefined) w.esiJobId = f.esiJobId;
  if (f.ref !== undefined) w.ref = f.ref;
  return w;
}

/** One engine record (`TrackResult.record`) as a fact to store, with a new UUIDv7 id and `at` in ISO; anything else is refused. */
export function fromRecord(record: unknown, newId: () => string): Fact {
  const r = rec(record);
  const kind = r.kind as FactKind;
  if (!RECORD_KINDS.has(kind) || typeof r.jobKey !== 'string' || !Number.isSafeInteger(r.esiJobId) || !Number.isSafeInteger(r.at)) {
    throw new Error('Industry could not read this job, so nothing was saved. Refresh the page and try again.');
  }
  return { id: newId(), at: iso(r.at as number), kind, jobKey: r.jobKey, esiJobId: r.esiJobId as number };
}

/** The facts of a Track answer's records, in their order (written as one batch). */
export function recordFacts(result: unknown, now: number): Fact[] {
  const newId = createUuid7({ now: () => now });
  return list(rec(result).record).map((r) => fromRecord(r, newId));
}

/**
 * The unlinks of the linked jobs that came back cancelled or reverted in the jobs read: one `job_unlinked`
 * per key, naming the ESI job it drops. Once written the key holds no link, so the next Track can match a new job to it and this
 * function does not unlink it again.
 */
export function unlinkFacts(facts: readonly Fact[], rows: readonly JobRow[], now: number): Fact[] {
  const ended = new Set(rows.filter((r) => ENDED_UNBUILT.has(r.status)).map((r) => r.jobId));
  if (ended.size === 0) return [];
  const newId = createUuid7({ now: () => now });
  const out: Fact[] = [];
  for (const [jobKey, esiJobId] of foldLinks(facts).links) {
    if (ended.has(esiJobId)) out.push({ id: newId(), at: iso(now), kind: 'job_unlinked', jobKey, esiJobId });
  }
  return out;
}

/**
 * The head revision's carried keys the jobs view can list (carried.ts `carriedJobs`), or an Error naming why there are none to mark:
 * a key with units, and a 0-unit guard that a link or a delivered mark ties to a job. `carriedJobs` lists such a guard only when its
 * row or mark says delivered; this check has no rows, so it accepts every linked guard, a small superset of what is drawn.
 */
function carriedKeys(store: Store, projectId: string): Set<string> {
  const entry = store.getProjectIndex().find((e) => e.id === projectId);
  if (entry === undefined) throw new Error('The project is no longer stored.');
  const head = store.getRev(projectId, entry.headRev);
  if (head === null) throw new Error('The project\'s plan could not be read.');
  const carried = head.basis?.carried ?? {};
  const keys = Object.keys(carried);
  const { links, marks } = foldLinks(store.getFacts(projectId), new Set(keys));
  return new Set(keys.filter((k) => (carried[k] ?? 0) > 0 || links.has(k) || marks.get(k) === 'delivered'));
}

/**
 * Marks a carried job delivered or cancelled with one fact. A key outside the head's `basis.carried` is refused, and so is a 0-unit
 * guard with no link and no delivered mark (the jobs view does not list it).
 */
export async function markCarried(store: Store, projectId: string, jobKey: string, mark: JobMark, now: number): Promise<Fact> {
  if (!carriedKeys(store, projectId).has(jobKey)) throw new Error('That job is not one the plan carried over.');
  const id = createUuid7({ now: () => now })();
  const fact: Fact = mark === 'delivered'
    ? { id, at: iso(now), kind: 'delivered_seen', jobKey }
    : { id, at: iso(now), kind: 'step_skipped', jobKey };
  await store.appendFact(projectId, fact);
  return fact;
}

/** Marks a haul or buy step done by hand or skipped with one fact; a step key outside `known` (the current answer's steps) is refused. */
export async function markStep(store: Pick<Store, 'appendFact'>, projectId: string, known: Iterable<string>, kind: 'step_done_manual' | 'step_skipped', step: string, now: number): Promise<Fact> {
  if (!new Set(known).has(step)) throw new Error('That is not a step of the current plan.');
  const fact: Fact = { id: createUuid7({ now: () => now })(), at: iso(now), kind, step };
  await store.appendFact(projectId, fact);
  return fact;
}

/** Records the user's answer to a blocked step (Buy instead, I have a copy now). The engine never sees it; it explains the re-plan. */
export async function markBlocked(store: Pick<Store, 'appendFact'>, projectId: string, jobKey: string, nodeKey: string, choice: BlockedChoice, now: number): Promise<Fact> {
  const fact: Fact = { id: createUuid7({ now: () => now })(), at: iso(now), kind: 'blocked_choice', jobKey, nodeKey, choice };
  await store.appendFact(projectId, fact);
  return fact;
}

/** An engine ask (TrackResult.ask): the plan job, why it asks, and the candidate ESI job ids in ascending order. */
export interface TrackAsk { jobKey: string; reason: string; candidates: number[] }

/** The asks of a Track answer that have the shape the plugin shows; anything else is left out. */
export function asksOf(result: unknown): TrackAsk[] {
  return list(rec(result).ask).map(rec)
    .filter((a) => typeof a.jobKey === 'string' && typeof a.reason === 'string' && Array.isArray(a.candidates) && a.candidates.every((c) => Number.isSafeInteger(c)))
    .map((a) => ({ jobKey: a.jobKey as string, reason: a.reason as string, candidates: [...(a.candidates as number[])] }));
}

/** Answers an ask: a candidate writes one `job_linked`, `null` writes nothing; an id outside the candidates is refused. */
export async function answerAsk(store: Store, projectId: string, ask: TrackAsk, esiJobId: number | null, now: number): Promise<Fact | null> {
  if (esiJobId === null) return null;
  if (!ask.candidates.includes(esiJobId)) throw new Error('That job is not one of the candidates.');
  const fact: Fact = { id: createUuid7({ now: () => now })(), at: iso(now), kind: 'job_linked', jobKey: ask.jobKey, esiJobId };
  await store.appendFact(projectId, fact);
  return fact;
}
