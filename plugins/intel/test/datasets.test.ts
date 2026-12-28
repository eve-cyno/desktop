import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatasetName, DatasetResult } from '@eve-cyno/plugin-api';
import { readDataset, type GatesNow, type GatesProfile, type SystemsHour } from '../src/logic/datasets.js';

function fixtureDir(): string {
  for (let up = 0; up < 8; up++) {
    const d = join(process.cwd(), ...Array(up).fill('..'), 'plugins', 'intel', 'test', 'fixtures');
    if (existsSync(join(d, 'lines.json'))) return d;
  }
  throw new Error('fixtures missing');
}
const raw = (f: string): Buffer => readFileSync(join(fixtureDir(), f));
const json = (f: string): Record<string, unknown> => JSON.parse(raw(f).toString('utf8'));

// The same constants pin the web and the data repos' copies.
const PINS: [string, string][] = [
  ['intel-gates-now.v1.golden.json', '2c29624f98e0db3867ab538ec3ea479fe58f25b173d4e7cbfc84e77eaf00f6ce'],
  ['intel-systems-hour.v1.golden.json', '21d78a90b05510d8e3c32a68d5eb28d5b21cdd3b1a2979239708904840df1a86'],
  ['intel-gates-profile.v1.golden.json', '19ea24678a03c321823341dcdec581aa2eab491363be17e6fb793add7c97d0dc'],
  ['intel-gates-now.v1.empty.golden.json', '294ffd7061f8cbc0d133b786e693d38dbef46b16ab64f9fae5f3c1a45f1d202c'],
  ['intel-gates-now.v1.trimmed.golden.json', '256d9edc35ef24a3474fb5343cd3f2e3261a427b7d7d14b440f4782d933cd4fc'],
  ['intel-systems-hour.v1.partial.golden.json', '1ac420022680707c70f9177a6a6b4234e658f6ec989f8b99605fcfc3b0371bd3'],
  ['intel-gates-profile.v1.empty.golden.json', '63b92d04bc788a712f910a6e9bbbf5f18820b249811ebf37e87d02a7fb4b7a40'],
];
const GEN = Date.parse('2026-11-14T12:00:00Z');
const ok = (name: DatasetName, data: unknown, stale = false): DatasetResult => ({ ok: true, name, data, fetchedAt: GEN, stale });

test('the 7 goldens are byte copies (sha256 pinned, same constants as web and data)', () => {
  for (const [f, sha] of PINS) assert.equal(createHash('sha256').update(raw(f)).digest('hex'), sha, f);
});

test('goldens decode', () => {
  const g = readDataset<GatesNow>('intel-gates-now', ok('intel-gates-now', json('intel-gates-now.v1.golden.json')), GEN);
  assert.equal(g.kind, 'ok');
  if (g.kind !== 'ok') return;
  assert.equal(g.data.gates[0].structure_kills_60m, 2);
  assert.equal(g.data.gates[1].attackers[0].name, 'Example Alliance One');
  assert.equal(g.data.feed.delay_p50_s, 96);
  assert.equal(g.data.trimmed, undefined);
  assert.equal(g.stale, false);

  const h = readDataset<SystemsHour>('intel-systems-hour', ok('intel-systems-hour', json('intel-systems-hour.v1.golden.json')), GEN);
  assert.equal(h.kind, 'ok');
  const p = readDataset<GatesProfile>('intel-gates-profile', ok('intel-gates-profile', json('intel-gates-profile.v1.golden.json')), GEN);
  assert.equal(p.kind, 'ok');
  if (p.kind === 'ok') assert.equal(p.data.gates[2].hours.length, 24);
});

test('empty, trimmed and partial files decode; null feed fields are fine', () => {
  const e = readDataset<GatesNow>('intel-gates-now', ok('intel-gates-now', json('intel-gates-now.v1.empty.golden.json')), GEN);
  assert.equal(e.kind, 'ok');
  if (e.kind === 'ok') { assert.equal(e.data.feed.newest_killmail_time, null); assert.equal(e.data.feed.delay_p50_s, null); assert.equal(e.feedBehind, false); }
  const t = readDataset<GatesNow>('intel-gates-now', ok('intel-gates-now', json('intel-gates-now.v1.trimmed.golden.json')), GEN);
  assert.equal(t.kind, 'ok');
  if (t.kind === 'ok') assert.equal(t.data.trimmed, true);
  const s = readDataset<SystemsHour>('intel-systems-hour', ok('intel-systems-hour', json('intel-systems-hour.v1.partial.golden.json')), GEN);
  assert.equal(s.kind, 'ok');
  if (s.kind === 'ok') assert.equal(s.data.collected.kills, false);
  assert.equal(readDataset('intel-gates-profile', ok('intel-gates-profile', json('intel-gates-profile.v1.empty.golden.json')), GEN).kind, 'ok');
});

test('version 2 is refused as newer (the view shows the update text)', () => {
  const d = { ...json('intel-gates-now.v1.golden.json'), version: 2 };
  assert.deepEqual(readDataset('intel-gates-now', ok('intel-gates-now', d), GEN), { kind: 'newer' });
});

test('version 0, a missing or non-integer version, a wrong format or a non-object is unavailable, never newer', () => {
  const base = json('intel-gates-now.v1.golden.json');
  const cases: unknown[] = [{ ...base, version: 0 }, { ...base, version: -1 }, { ...base, version: 1.5 }, { ...base, version: '2' }, { ...base, format: 'intel-systems-hour' }, null, 'x', [1]];
  for (const c of cases) assert.deepEqual(readDataset('intel-gates-now', ok('intel-gates-now', c), GEN), { kind: 'unavailable' }, JSON.stringify(c)?.slice(0, 40));
  const { version: _v, ...noVersion } = base;
  assert.deepEqual(readDataset('intel-gates-now', ok('intel-gates-now', noVersion), GEN), { kind: 'unavailable' });
});

test('unknown fields are ignored', () => {
  const d: Record<string, unknown> = { ...json("intel-gates-now.v1.golden.json"), future_thing: { a: 1 } };
  ((d.gates as Record<string, unknown>[])[0]).extra = 'x';
  assert.equal(readDataset('intel-gates-now', ok('intel-gates-now', d), GEN).kind, 'ok');
});

test('host failures map to not_published and unavailable', () => {
  assert.deepEqual(readDataset('intel-gates-now', { ok: false, reason: 'not_published', message: 'm' }, GEN), { kind: 'not_published' });
  assert.deepEqual(readDataset('intel-gates-now', { ok: false, reason: 'unavailable', message: 'm' }, GEN), { kind: 'unavailable' });
});

test('age comes from generated_at; a negative age clamps to 0; stale is passed on', () => {
  const d = json('intel-gates-now.v1.golden.json');
  const at = (ms: number, stale = false) => readDataset<GatesNow>('intel-gates-now', ok('intel-gates-now', d, stale), ms);
  const a = at(GEN + 95_000, true);
  assert.equal(a.kind === 'ok' && a.ageSec, 95);
  assert.equal(a.kind === 'ok' && a.stale, true);
  const b = at(GEN - 50_000);
  assert.equal(b.kind === 'ok' && b.ageSec, 0);
});

test('feedBehind on the view: generated_at minus the newest killmail over delay_p90_s, else over window_s (one rule, camps.feedBehind)', () => {
  const mk = (newest: string | null, p90: number | null): ReturnType<typeof readDataset<GatesNow>> => {
    const d = json('intel-gates-now.v1.golden.json');
    Object.assign(d.feed as Record<string, unknown>, { newest_killmail_time: newest, delay_p90_s: p90 });
    return readDataset<GatesNow>('intel-gates-now', ok('intel-gates-now', d), GEN);
  };
  const fb = (v: ReturnType<typeof mk>) => v.kind === 'ok' && v.feedBehind;
  assert.equal(fb(mk('2026-11-14T11:51:00Z', 540)), false);   // exactly p90
  assert.equal(fb(mk('2026-11-14T11:50:59Z', 540)), true);
  assert.equal(fb(mk('2026-11-14T11:00:00Z', 540)), true);
  assert.equal(fb(mk('2026-11-14T10:00:00Z', null)), false);   // no p90: exactly window_s (7200)
  assert.equal(fb(mk('2026-11-14T09:59:59Z', null)), true);
  assert.equal(fb(mk(null, 540)), false);
});

test('a gates file whose window_s is not a positive integer is malformed (out of date and the feed fallback read it)', () => {
  for (const bad of [0, -3600, 1.5, '7200', null, undefined, NaN]) {
    const d = json('intel-gates-now.v1.golden.json');
    d.window_s = bad as unknown;
    assert.equal(readDataset<GatesNow>('intel-gates-now', ok('intel-gates-now', d), GEN).kind, 'unavailable', String(bad));
  }
  const d = json('intel-gates-now.v1.golden.json');
  delete d.window_s;
  assert.equal(readDataset<GatesNow>('intel-gates-now', ok('intel-gates-now', d), GEN).kind, 'unavailable');
  assert.equal(readDataset<GatesNow>('intel-gates-now', ok('intel-gates-now', json('intel-gates-now.v1.golden.json')), GEN).kind, 'ok');
  // the other files carry no window_s
  assert.equal(readDataset<SystemsHour>('intel-systems-hour', ok('intel-systems-hour', json('intel-systems-hour.v1.golden.json')), GEN).kind, 'ok');
});

test('the additive fields are optional: camp_window_s, trimmed_gates, trimmed_systems and kill_days may be absent or present', () => {
  const d = json('intel-gates-now.v1.golden.json');
  assert.equal(readDataset<GatesNow>('intel-gates-now', ok('intel-gates-now', { ...d, camp_window_s: 1800, trimmed: true, trimmed_gates: 3, trimmed_systems: 0 }), GEN).kind, 'ok');
  const p = readDataset<GatesProfile>('intel-gates-profile', ok('intel-gates-profile', { ...json('intel-gates-profile.v1.golden.json'), trimmed: true, trimmed_gates: 2 }), GEN);
  assert.equal(p.kind, 'ok');
  if (p.kind === 'ok') assert.equal(p.data.trimmed_gates, 2);
});
