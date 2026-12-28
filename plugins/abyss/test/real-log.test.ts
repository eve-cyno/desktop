// Regression test for the plain Drifter names with a real run (three rooms, the Drifter names written plain), anonymised: see fixtures/run-real-plain.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDetector } from '../src/logic/detector.js';
import { newCounters, toInput, type Input } from '../src/logic/edge.js';
import { hudModel } from '../src/logic/view.js';
import { KARYBDIS_ID, SCYLLA_ID, npcByName } from '../src/tables/tables.js';
import { REAL_PLAIN_LOG } from './fixtures/run-real-plain.js';

const KEY = 'r'.repeat(32);
const BASE = Date.UTC(2026, 0, 1, 12, 0, 0);

/** The lines of the log as the host would hand them over (the host splits the weapon off "Name - Weapon - Quality"). */
function events(shiftMs = 0): { key: string; t: number; kind: string; entity: string; entityIsPlayer: boolean }[] {
  const out = [];
  for (const raw of REAL_PLAIN_LOG.split('\n')) {
    const m = /^\[ 2026\.01\.01 (\d+):(\d+):(\d+) \] \(combat\) (.*)$/.exec(raw);
    if (m === null) continue;
    const t = Date.UTC(2026, 0, 1, +m[1]!, +m[2]!, +m[3]!) + shiftMs;
    const b = m[4]!;
    let x: RegExpExecArray | null;
    let kind: string;
    let entity: string;
    if ((x = /^(.+?) misses you completely/.exec(b)) !== null) { kind = 'MissIn'; entity = x[1]!; }
    else if ((x = /^\d+ from (.+?) - Hits$/.exec(b)) !== null) { kind = 'DamageIn'; entity = x[1]!; }
    else if ((x = /^\d+ to (.+?) - Hits$/.exec(b)) !== null) { kind = 'DamageOut'; entity = x[1]!; }
    else if ((x = /^Your weapon misses (.+?) completely/.exec(b)) !== null) { kind = 'MissOut'; entity = x[1]!; }
    else throw new Error(`unparsed fixture line: ${raw}`);
    out.push({ key: KEY, t, kind, entity, entityIsPlayer: false });
  }
  return out;
}


function replay(shiftsMs: number[]) {
  const d = createDetector();
  const c = newCounters();
  const maxRoom: number[] = [];
  const log: { runIndex: number; room: number; at: number }[] = [];
  let last = '';
  for (const shift of shiftsMs) {
    for (const e of events(shift)) {
      const i: Input | null = toInput(e as never, c);
      if (i === null) continue;
      d.push(i);
      const r = d.run!;
      maxRoom.push(Math.max(...r.rooms.map((x) => x.n)));
      const cur = r.rooms[r.rooms.length - 1]!;
      const s = `${r.index}.${cur.n}`;
      if (s !== last) { log.push({ runIndex: r.index, room: cur.n, at: (e.t - BASE) / 1000 }); last = s; }
    }
  }
  return { d, c, maxRoom, log };
}

test('real run: rooms 1, 2 and 3 open at 0, 222 and 442 s; no line is dropped as a player; never above room 3', () => {
  const { d, c, maxRoom, log } = replay([0]);
  assert.deepEqual(log, [{ runIndex: 1, room: 1, at: 0 }, { runIndex: 1, room: 2, at: 222 }, { runIndex: 1, room: 3, at: 442 }]);
  assert.ok(Math.max(...maxRoom) <= 3);
  assert.equal(c.players, 0);
  assert.equal(c.unknownNpc, 0);
  assert.equal(d.run!.rooms.length, 3);
});

test('real run: the type set of each room, and Scylla, Karybdis and the Lancer are the rows of the last room', () => {
  const { d } = replay([0]);
  const id = (n: string): number => npcByName(n)?.typeId ?? -1;
  const sets = d.run!.rooms.map((r) => [...r.types].sort((a, b) => a - b));
  assert.equal(sets.length, 3);
  assert.ok(sets[0]!.includes(id('Marker Pacifier Disparu Troop')));
  assert.ok(sets[1]!.includes(id('Striking Damavik')));
  assert.ok(sets[2]!.includes(SCYLLA_ID) && sets[2]!.includes(KARYBDIS_ID) && sets[2]!.includes(id('Ephialtes Lancer')));
  const m = hudModel({ logFound: true, tier: 3, weather: null, partial: false, run: d.run });
  assert.equal(m.room?.n, 3);
  assert.deepEqual(m.rows.map((r) => r.name).sort(), ['Ephialtes Lancer', 'Karybdis Tyrannos', 'Scylla Tyrannos']);
});

test('real run: a second copy 90 s after the first starts a new run at rooms 1 to 3, never above 3', () => {
  const span = events().at(-1)!.t - BASE;
  const { d, maxRoom, log } = replay([0, span + 90_000]);
  assert.ok(Math.max(...maxRoom) <= 3);
  assert.deepEqual(log.map((x) => `${x.runIndex}.${x.room}`), ['1.1', '1.2', '1.3', '2.1', '2.2', '2.3']);
  assert.equal(d.run!.index, 2);
  assert.equal(d.run!.rooms.length, 3);
});
