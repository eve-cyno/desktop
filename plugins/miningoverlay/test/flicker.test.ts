// Stall flicker, measured on real timings. Every session of the package fixture (read in place, never copied) is replayed through the
// plugin's driver and row mapping with the arrival model of packages/gamelog-state/test/mining.test.ts (lines arrive 800 ms after
// their log second, a probe every second), and the probes count rows that go from Stalled back to a working state (Mining, or Learning
// when the tracker relearns): a flip the user sees. The plugin adds no hidden hysteresis; only the Extra wait setting hides a pause.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GameEvent } from '@eve-cyno/plugin-api';
import { Driver, type DriverOptions } from '../src/logic/driver.js';
import { rowView, type RowState } from '../src/logic/rows.js';
import { MINING } from '../src/vendor/gamelog-state/mining.js';
import { KEY_A, T0, at, critAt, noticeAt, run, stopAt, volleys, yieldAt } from './fixtures.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..'); // build/test/ -> the plugin root
const FIXTURE = join(root, '..', '..', 'packages', 'gamelog-state', 'test', 'fixtures', 'mining-2026-10.json');

interface Fixture { source: string; sessions: { events: [number, string][] }[] }
const fixture = (): Fixture => JSON.parse(readFileSync(FIXTURE, 'utf8')) as Fixture;

function toEvent([s, c]: [number, string]): GameEvent {
  const t = at(s);
  if (c === 'Y') return yieldAt(t, 100);
  if (c === 'C') return critAt(t, 10);
  if (c === 'J') return noticeAt(t, 'Jump');
  if (c === 'U') return noticeAt(t, 'Undock');
  if (c.startsWith('S:')) return stopAt(t, c.slice(2) as NonNullable<GameEvent['stop']>);
  throw new Error(`unknown fixture code ${c}`);
}

/**
 * `flips`: probes where the row goes from Stalled to Mining (`toMining`) or Learning (`toLearning`). `resumes`: the package test's own
 * measure (a new volley after a stalled probe, unless a stop or abandon came between), which also counts a stall that ends in a volley
 * and a HoldFull line of the same second: the row then goes from Stalled to Hold full, which is no flip.
 */
interface Replay { flips: number; toMining: number; toLearning: number; resumes: number; states: RowState[] }

/** Replays timed events (seconds, code) live through one driver, probing every second until 15 minutes after the last line. */
function replay(events: readonly [number, string][], o?: DriverOptions): Replay {
  const d = new Driver(KEY_A, o);
  const ev = events.map(toEvent);
  const end = (events.at(-1)?.[0] ?? 0) + 900;
  const out: Replay = { flips: 0, toMining: 0, toLearning: 0, resumes: 0, states: [] };
  let i = 0;
  let prev: RowState | null = null;
  let open = false, lastVolley: number | null = null;
  for (let s = 0; s <= end; s++) {
    const now = T0 + s * 1000 + 800;   // the PC clock: the lines of second s have arrived
    const batch: GameEvent[] = [];
    while (i < ev.length && ev[i]!.rx <= now) batch.push(ev[i++]!);
    if (batch.length > 0) d.feed(batch);
    const v = d.view(now);
    const st = rowView(KEY_A, v, 'h').state;
    if (prev === 'stalled' && st === 'mining') out.toMining++;
    if (prev === 'stalled' && st === 'learning') out.toLearning++;
    if (st !== prev) out.states.push(st);
    prev = st;
    if (v.snap.lastVolley !== null && v.snap.lastVolley !== lastVolley) {
      if (open) { out.resumes++; open = false; }
      lastVolley = v.snap.lastVolley;
    }
    if (v.snap.state === 'stalled') open = true;
    else if (v.snap.state === 'stopped' || v.snap.state === 'abandoned') open = false;
  }
  out.flips = out.toMining + out.toLearning;
  return out;
}

/** Mining time of one session: the gaps of up to 5 minutes between yields (the package test's measure). */
function miningHours(events: readonly [number, string][]): number {
  const ys = events.filter(([, c]) => c === 'Y').map(([s]) => s);
  let sec = 0;
  for (let k = 1; k < ys.length; k++) { const g = ys[k]! - ys[k - 1]!; if (g <= MINING.maxGapMs / 1000) sec += g; }
  return sec / 3600;
}

function fleet(o?: DriverOptions): { flips: number; toMining: number; toLearning: number; resumes: number; hours: number } {
  const sum = { flips: 0, toMining: 0, toLearning: 0, resumes: 0, hours: 0 };
  for (const s of fixture().sessions) {
    const r = replay(s.events, o);
    sum.flips += r.flips;
    sum.toMining += r.toMining;
    sum.toLearning += r.toLearning;
    sum.resumes += r.resumes;
    sum.hours += miningHours(s.events);
  }
  return sum;
}

/** Measured at extra wait 0 on the fixture: 37 row flips (34 to Mining, 3 to Learning). */
const FLIPS_AT_0 = 37;
/** The package's RESUMED_AT_0 (packages/gamelog-state/test/mining.test.ts): the 37 flips plus one stall that ended in Hold full. */
const RESUMES_AT_0 = 38;

test('the fixture is the package\'s 2026-10 timings: at least five sessions, 17.x mining hours', () => {
  const f = fixture();
  assert.ok(f.sessions.length >= 5);
  const hours = f.sessions.reduce((h, s) => h + miningHours(s.events), 0);
  assert.ok(hours > 17 && hours < 18, `${hours} mining hours`);
});

test('default settings (extra wait 150 s): no row flips from Stalled back to Mining in the fixture', () => {
  const { flips, resumes, hours } = fleet();
  assert.equal(flips, 0, `${flips} flips in ${hours.toFixed(2)} mining hours`);
  assert.equal(resumes, 0, `${resumes} stalls that resumed`);
});

test('control, extra wait 0: the counter sees the flicker, at least one flip per 8 mining hours', () => {
  const { flips, toMining, toLearning, resumes, hours } = fleet({ extraWaitS: 0 });
  const what = `${flips} flips (${toMining} to Mining, ${toLearning} to Learning), ${resumes} resumes, in ${hours.toFixed(2)} mining hours`;
  assert.ok(flips > 0 && flips * 8 >= hours, what);
  assert.equal(flips, FLIPS_AT_0, what);
  assert.equal(resumes, RESUMES_AT_0, what);
});

test('a real stall still shows with the default: Stalled from the deadline, No data ten minutes later, no flip', () => {
  // A steady 60 s cycle, then 30 minutes of silence.
  const secs = run(0, 20, 60);
  const r = replay(secs.map((s) => [s, 'Y'] as [number, string]).concat([[secs.at(-1)! + 1800, 'Y']]));
  assert.equal(r.flips, 0);
  // The volley after the silence starts a new run (the tracker relearns), which goes quiet in turn.
  assert.deepEqual(r.states, ['learning', 'mining', 'stalled', 'nodata', 'learning', 'nodata']);
  // And when it shows: the first probe past last + 60 + 15 + 150 + 3 s, gone to No data 600 s after that deadline.
  const d = new Driver(KEY_A);
  d.feed(volleys(secs));
  const last = secs.at(-1)!;
  const state = (s: number): RowState => rowView(KEY_A, d.view(at(s) + 800), 'h').state;
  assert.equal(state(last + 228), 'mining');
  assert.equal(state(last + 229), 'stalled');
  assert.equal(state(last + 827), 'stalled');
  assert.equal(state(last + 828), 'nodata');
});
