// The room detector (rules DR1-DR9): folds NPC lines, manual presses, markers and run ends into a Run of rooms.
// Pure and per key: no host, no DOM, no console, no clock (time is the `t` of an input, in ms). Only type ids and times are kept, never
// a name. The counts of a room are computed from its weapon lines by counts.ts.
// DR8: a run has at most three rooms and lasts at most 20 minutes from its first input; the fourth room starts a new run.
// DR9 note: a trim inside a single room moves that room's openedT (its manual or partial mark is lost) and so changes pickSubject's `opened`.
import type { Input } from './edge.js';

/** The New room hotkey or button (DR6): the next room opens at once, empty, at `t`. */
export interface ManualInput { kind: 'manual'; key: string; t: number }
export type DetectorInput = Input | ManualInput;

export interface DetectorConfig {
  /** Seconds of quiet that, with a new weapon type, open a new room (default 15, settings range 6-60). */
  gapS: number;
  autoRooms: boolean;
}
export const DEFAULT_CONFIG: Readonly<DetectorConfig> = Object.freeze({ gapS: 15, autoRooms: true });

/** DR9: the most inputs a run keeps; past it the oldest tenth (rounded up to whole rooms) is dropped and the run refolded. */
export const MAX_INPUTS = 20_000;
/** DR8: an input more than this long after the run's first input starts a new run (an Abyssal run lasts at most 20 minutes). */
export const RUN_MAX_MS = 20 * 60 * 1000;
/** DR8: an Abyssal run has three rooms; a room that would be the fourth starts a new run at room 1. */
export const MAX_ROOMS = 3;
/** DR7: a marker is absorbed when a room opened within this long before it. */
export const MARKER_ABSORB_MS = 10_000;

export interface WeaponLine { typeId: number; t: number }

export interface Room {
  /** Number in the run, from 1. */
  n: number;
  /** `t` of the first line, or of the press or marker for a manual room. */
  openedT: number;
  /** Opened by a press or a marker (DR6, DR7). */
  manual: boolean;
  /** Type ids in order of joining. */
  types: number[];
  /** `t` of the newest line of a type in the room (DR3, DR4). */
  lastRoomT: number;
  /** `t` of the newest line in the room. */
  lastT: number;
  /** Weapon lines in time order: the input of counts.ts. */
  weapons: WeaponLine[];
  /** Newest line `t` per type id. */
  seenT: Record<number, number>;
  /** Index in `Run.inputs` of the input that opened (or last moved) the room: DR9 cuts there, never by time. */
  openIdx: number;
}

export interface Run {
  /** 1 for the first run of this detector. */
  index: number;
  rooms: Room[];
  /** DR5: presence types waiting for a weapon line. */
  pending: number[];
  ended: boolean;
  /** `t` of the first input. */
  startT: number;
  /** `t` of the newest input. */
  lastT: number;
  /** `t` of the newest NPC line, or null. */
  lastLineT: number | null;
  /** The inputs in (t, arrival) order (DR9). */
  inputs: DetectorInput[];
  /** The number of the first room: 1, or more once DR9 has dropped leading rooms (room numbers keep counting). */
  firstN: number;
  /** The presence lines of the fourth room that wait in this run (DR5), kept so a refold of the run restores them. Not part of `inputs`. */
  carried: DetectorInput[];
  /** `startT` is the `t` of a real NPC line (or was pinned): a run that holds only a press or a marker has not started its 20 minutes yet. */
  startSet: boolean;
  /** `startT` was kept from the run this one was cut from (DR9 trim), so a refold keeps it. */
  pinned: boolean;
  /** Lines from NPCs the tables do not know, after the run's first known NPC line (a number only). */
  unknown: number;
}

function newRun(index: number, firstN = 1): Run {
  return { index, rooms: [], pending: [], ended: false, startT: 0, lastT: 0, lastLineT: null, inputs: [], firstN, carried: [], startSet: false, pinned: false, unknown: 0 };
}

function openRoom(run: Run, n: number, t: number, manual: boolean): Room {
  const r: Room = { n, openedT: t, manual, types: [], lastRoomT: t, lastT: t, weapons: [], seenT: {}, openIdx: run.inputs.length - 1 };
  run.rooms.push(r);
  return r;
}

/** A line of `typeId` is in `room`: DR3. */
function touch(room: Room, typeId: number, t: number, weapon: boolean): void {
  room.lastRoomT = t;
  room.lastT = t;
  room.seenT[typeId] = t;
  if (weapon) room.weapons.push({ typeId, t });
}

function joinPending(run: Run, room: Room): void {
  for (const p of run.pending) if (!room.types.includes(p)) room.types.push(p);
  run.pending = [];
}

/** A press or a marker opens the next room; false when that room would be the fourth (the caller starts a new run). */
function manualRoom(run: Run, t: number): boolean {
  const cur = run.rooms[run.rooms.length - 1];
  if (cur !== undefined && cur.types.length > 0 && cur.n >= MAX_ROOMS) return false;
  run.pending = [];
  if (cur !== undefined && cur.types.length === 0) {
    // An empty room is already the next one: a second press only moves it.
    cur.openedT = t;
    cur.lastRoomT = t;
    cur.lastT = t;
    cur.manual = true;
    cur.openIdx = run.inputs.length - 1;
    return true;
  }
  openRoom(run, cur === undefined ? run.firstN : cur.n + 1, t, true);
  return true;
}

/** Folds one input into `run`. False when it would open a fourth room: the caller drops this run and starts the next one with the input. */
function apply(run: Run, i: DetectorInput, cfg: DetectorConfig): boolean {
  if (i.kind === 'unknown') {
    if (run.lastLineT !== null) run.unknown++;
    return true;
  }
  run.lastT = Math.max(run.lastT, i.t);
  if (i.kind === 'end') {
    run.ended = true;
    return true;
  }
  if (i.kind === 'manual') return manualRoom(run, i.t);
  if (i.kind === 'marker') {
    const cur = run.rooms[run.rooms.length - 1];
    if (cur !== undefined && cur.openedT >= i.t - MARKER_ABSORB_MS && cur.openedT <= i.t) return true;
    return manualRoom(run, i.t);
  }
  run.lastLineT = i.t;
  const { typeId, t, weapon } = i;
  const cur = run.rooms[run.rooms.length - 1];
  if (cur === undefined) {
    // DR2.
    const r = openRoom(run, run.firstN, t, false);
    r.types.push(typeId);
    touch(r, typeId, t, weapon);
    joinPending(run, r);
    return true;
  }
  if (cur.types.includes(typeId)) {
    touch(cur, typeId, t, weapon);
    joinPending(run, cur);
    return true;
  }
  const quiet = t - cur.lastRoomT >= cfg.gapS * 1000;
  if (weapon) {
    if (cur.types.length >= 1 && cfg.autoRooms && quiet) {
      // DR4 split. DR6: a manual room that holds only stragglers of the room before it is replaced, and its number reused.
      let n = cur.n + 1;
      const prev = run.rooms[run.rooms.length - 2];
      if (cur.manual && prev !== undefined && cur.types.every((x) => prev.types.includes(x))) {
        run.rooms.pop();
        n = cur.n;
      }
      if (n > MAX_ROOMS) return false;
      const r = openRoom(run, n, t, false);
      r.types.push(typeId);
      touch(r, typeId, t, true);
      joinPending(run, r);
      return true;
    }
    cur.types.push(typeId); // a late joiner, or the first line of an empty manual room
    touch(cur, typeId, t, true);
    joinPending(run, cur);
    return true;
  }
  if (cur.types.length === 0 || !quiet) {
    cur.types.push(typeId);
    touch(cur, typeId, t, false);
    joinPending(run, cur);
  } else if (!run.pending.includes(typeId)) {
    run.pending.push(typeId); // DR5
  }
  return true;
}

/** The presence lines (no weapon) that wait in `run.pending`: the newest of each type, oldest first. */
function presenceOf(run: Run): DetectorInput[] {
  const out: DetectorInput[] = [];
  for (const typeId of run.pending) {
    for (let k = run.inputs.length - 1; k >= 0; k--) {
      const x = run.inputs[k]!;
      if (x.kind === 'line' && !x.weapon && x.typeId === typeId) { out.push(x); break; }
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

export interface Detector {
  /** Folds one input; an input older than the newest refolds the run (DR9). */
  push(i: DetectorInput): void;
  /** Changes the settings and refolds the current run. */
  setConfig(cfg: Partial<DetectorConfig>): void;
  /** The current run (the last one), or null before any input. Read it; do not change it. */
  readonly run: Run | null;
  readonly config: Readonly<DetectorConfig>;
}

/** One detector per key. */
/** `maxInputs` is the DR9 cap (a lower one for tests). */
export function createDetector(initial: Partial<DetectorConfig> = {}, maxInputs: number = MAX_INPUTS): Detector {
  let cfg: DetectorConfig = { ...DEFAULT_CONFIG, ...initial };
  let run: Run | null = null;
  let runs = 0;
  let nextFirstN = 1;
  /** The inputs of the runs that were replaced (kept for DR9 only: an older input that belongs before the current run refolds them too) and how many runs they were. */
  let past: DetectorInput[] = [];
  let pastRuns = 0;
  /** The number of inputs of each run in `past`, oldest first. */
  let pastLens: number[] = [];

  /** The `startT` the next new run keeps (a trimmed run keeps the start of the run it was cut from), or null. */
  let pinStartT: number | null = null;
  /** The presence lines the next new run starts with (see `Run.carried`). */
  let nextCarried: DetectorInput[] = [];

  /**
   * An input that is not older than the newest. An `end` closes the run it finds. Any other input starts a new run when the last one ended,
   * when it comes more than 20 minutes after the run's first input, or when it would open a fourth room (DR8); then it is folded.
   */
  const place = (i: DetectorInput): void => {
    if (i.kind === 'end') {
      if (run === null) return; // nothing to end
      run.inputs.push(i);
      apply(run, i, cfg);
      return;
    }
    if (i.kind === 'unknown') {
      // Never opens a run, ends nothing and moves no time: it only counts inside a live run that has had a known NPC line.
      if (run === null || run.ended || (run.startSet && i.t - run.startT > RUN_MAX_MS)) return;
      run.inputs.push(i);
      apply(run, i, cfg);
      return;
    }
    let carried: DetectorInput[] = [];
    // A run that holds only a press or a marker has no start yet: its first NPC line sets it, so a break after New room is not counted.
    if (run !== null && !run.ended && (!run.startSet || i.t - run.startT <= RUN_MAX_MS)) {
      const wasSet = run.startSet;
      const oldStart = run.startT;
      if (!wasSet && i.kind === 'line') { run.startT = i.t; run.startSet = true; }
      run.inputs.push(i);
      if (apply(run, i, cfg)) return;
      run.inputs.pop(); // the fourth room's input belongs to the next run
      run.startT = oldStart;
      run.startSet = wasSet;
      if (i.kind === 'line') carried = presenceOf(run); // presence lines of the fourth room wait in the new run
    }
    if (run !== null) {
      past = past.concat(run.inputs);
      pastLens.push(run.inputs.length);
      pastRuns++;
      // DR9: whole runs only, oldest first, so a refold never starts in the middle of a run.
      while (past.length > maxInputs && pastLens.length > 0) {
        past = past.slice(pastLens.shift()!);
        pastRuns--;
      }
    }
    run = newRun(++runs, nextFirstN);
    run.startT = pinStartT ?? i.t;
    run.pinned = pinStartT !== null;
    run.startSet = run.pinned || i.kind === 'line';
    if (carried.length === 0) carried = nextCarried;
    run.carried = carried;
    run.pending = [...new Set(carried.map((c) => (c.kind === 'line' ? c.typeId : 0)).filter((x) => x > 0))];
    nextFirstN = 1;
    pinStartT = null;
    nextCarried = [];
    run.inputs.push(i);
    apply(run, i, cfg);
  };

  /** DR9: folds the inputs again from the start, with the run rules, so the result does not depend on arrival order. */
  const replay = (inputs: readonly DetectorInput[], firstN?: number, startT?: number, carried?: DetectorInput[]): void => {
    runs = Math.max(0, (run?.index ?? 1) - 1);
    nextFirstN = firstN ?? run?.firstN ?? 1;
    pinStartT = startT ?? null;
    nextCarried = carried ?? [];
    run = null;
    for (const i of inputs) place(i);
  };

  /** DR9: past the cap, drops the oldest inputs, rounded up to whole leading rooms (cut at the index of a room's opening input); the first kept room keeps its number. */
  const trim = (r: Run): void => {
    const need = r.inputs.length - maxInputs + Math.floor(maxInputs / 10);
    let cut = 0;
    let firstN = r.rooms[0]?.n ?? r.firstN;
    let cutRooms = false;
    for (let k = 1; k < r.rooms.length; k++) {
      const n = r.rooms[k]!.openIdx;
      if (n <= 0) continue;
      cut = n;
      cutRooms = true;
      firstN = r.rooms[k]!.n;
      if (n >= need) break;
    }
    if (cut === 0) cut = need; // one room only: its oldest inputs
    replay(r.inputs.slice(cut), firstN, r.startT, cutRooms ? [] : r.carried);
  };

  /**
   * Folds everything again: the runs before the current one together with it (so a changed setting or a late line moves them too), or, when the
   * current run was cut by DR9 (its start is pinned) or past is empty, the current run alone with its start, first number and carried lines.
   */
  const refold = (extra?: DetectorInput): void => {
    const cur = run!;
    const alone = past.length === 0 || cur.pinned || cur.firstN > 1;
    const all = (alone ? cur.inputs : past.concat(cur.inputs)).slice();
    if (extra !== undefined) {
      let k = all.length;
      while (k > 0 && all[k - 1]!.t > extra.t) k--;
      all.splice(k, 0, extra);
    }
    if (alone) {
      replay(all, undefined, cur.pinned ? cur.startT : undefined, cur.carried);
      return;
    }
    runs = (cur.index - 1) - pastRuns;
    past = [];
    pastRuns = 0;
    pastLens = [];
    nextFirstN = 1;
    pinStartT = null;
    nextCarried = [];
    run = null;
    for (const x of all) place(x);
  };

  return {
    push(i) {
      if (run === null || i.t >= run.lastT) {
        place(i);
      } else if (past.length > 0 && i.t < run.startT && !run.pinned && run.firstN === 1) {
        refold(i); // older than the run itself: the runs before it are folded again with it, so the arrival order does not matter
      } else {
        const inputs = run.inputs.slice();
        let k = inputs.length;
        while (k > 0 && inputs[k - 1]!.t > i.t) k--;
        inputs.splice(k, 0, i);
        replay(inputs, undefined, run.pinned ? run.startT : undefined, run.carried);
      }
      if (run !== null && run.inputs.length > maxInputs) trim(run);
    },
    setConfig(c) {
      cfg = { ...cfg, ...c };
      if (run !== null) refold();
    },
    get run() { return run; },
    get config() { return cfg; },
  };
}
