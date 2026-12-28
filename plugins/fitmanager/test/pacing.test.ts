// The host lets a plugin make 50 `fit` calls a second and 4 at once and never queues, so limitEngine paces every call to that bucket and
// retries a `rate_limited` answer a few times. Here the fake engine sits behind the host's rules (capped.ts) and a manual clock drives every wait.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEsiAdapter } from '../src/adapters/esi.js';
import { limitEngine } from '../src/engine/client.js';
import { createFakeEngine } from '../src/engine/fake.js';
import type { EngineClient, EngineFit, EsiFitting } from '../src/engine/types.js';
import { rehash } from '../src/logic/identity.js';
import { capped } from './capped.js';
import { manualClock, type ManualClock } from './clock.js';
import { CHARS, esiOk, fakeCharacters, fakeEsi, fakeSettings, fakeVisibility } from './fakes.js';
import { body as mkBody, row as mkRow } from './storefixtures.js';

const EFT = ['[Rifter, Pacing]', 'Gyrostabilizer II', '', '1MN Afterburner II', '', '200mm AutoCannon II, Barrage S'].join('\n');
const ALL_V = { kind: 'allV' } as const;
const A = CHARS[0];

async function oneFit(): Promise<{ fit: EngineFit; esi: Omit<EsiFitting, 'fitting_id'> }> {
  const e = createFakeEngine(); const p = (await e.parse(EFT)).fits[0]!;
  const b = (await e.toEsi(p.fit, 'Pacing', '')).body as { ship_type_id: number; items: EsiFitting['items'] };
  return { fit: p.fit, esi: { name: 'Pacing', description: '', ship_type_id: b.ship_type_id, items: b.items } };
}

/** The fake engine behind the host's caps, wrapped by the client's limiter; every wait runs on the manual clock. */
function rig() {
  const clock = manualClock();
  const shim = capped(createFakeEngine(), clock);
  const sleeps: number[] = [];
  const sleep = (ms: number): Promise<void> => { sleeps.push(ms); return new Promise<void>((r) => { clock.setTimeout(r, ms); }); };
  const engine = limitEngine(shim, { now: clock.now, sleep });
  return { clock, shim, engine, sleeps };
}

/** Moves the clock in steps of `step` ms until `p` settles; returns its value and the steps it took. A bound of `max` steps keeps a stuck promise from hanging the run. */
async function drive<T>(clock: ManualClock, p: Promise<T>, o: { step?: number; max?: number } = {}): Promise<{ value: T; ticks: number }> {
  let done = false; let value: T | undefined; let failure: unknown;
  p.then((v) => { value = v; done = true; }, (e) => { failure = e ?? new Error('rejected'); done = true; });
  let ticks = 0;
  while (!done) {
    if (ticks++ >= (o.max ?? 20_000)) throw new Error(`not settled after ${ticks - 1} ticks`);
    await clock.advance(o.step ?? 10);
  }
  if (failure !== undefined) throw failure;
  return { value: value as T, ticks };
}

function esiRig(engine: EngineClient, clock: ManualClock) {
  const esi = fakeEsi();
  const replaced: Array<{ characterId: number; entries: Array<{ row: any; body: any }>; asOf: string }> = [];
  const adapter = createEsiAdapter({
    esi, characters: fakeCharacters(CHARS), engine,
    store: { async replaceCharacterList(characterId: number, entries: Array<{ row: any; body: any }>, asOf: string) { replaced.push({ characterId, entries, asOf }); }, overlays: { async list() { return []; } }, async asOf() { return null; } },
    settings: fakeSettings({ autoRefreshEsi: 0 }), visibility: fakeVisibility('visible'), clock, formatTime: (ms: number) => `T${ms}`,
  } as any);
  return { esi, adapter, replaced };
}

async function rows(n: number) {
  const { fit } = await oneFit();
  return Array.from({ length: n }, (_, i) => ({
    row: mkRow({ id: `r${i}`, hash: `old-${i}`, designKey: `old-d${i}`, hashVersion: 0, provenance: { source: 'local', ref: { kind: 'local', id: `r${i}` } } }),
    body: mkBody(`r${i}`, `Row ${i}`, fit),
  }));
}

test('FM-C1: an ESI list of 60 fittings reaches live behind the host caps, with no call refused', async () => {
  const { clock, shim, engine } = rig();
  const { esi } = await oneFit();
  const r = esiRig(engine, clock);
  r.esi.script(A.id, esiOk(Array.from({ length: 60 }, (_, i) => ({ fitting_id: 5000 + i, ...esi, name: `Fit ${i}` }))));
  const { value } = await drive(clock, r.adapter.read(A.id, 'expand'));
  assert.equal(value.kind, 'live', JSON.stringify(value));
  assert.equal(r.replaced.length, 1);
  assert.equal(r.replaced[0]!.entries.length, 60);
  assert.equal(shim.stats.rejected, 0, 'the client paced itself: the host refused nothing');
  assert.equal(shim.stats.accepted, 60, 'one engine call per fitting');
  assert.equal(shim.stats.byMethod.get('fromEsi'), 60);
});

test('FM-C1: rehash of 300 rows behind the host caps fails none and the host refuses no call', async () => {
  const { clock, shim, engine } = rig();
  const { value } = await drive(clock, rehash(await rows(300), engine));
  assert.equal(value.failed, 0);
  assert.equal(value.entries.length, 300);
  assert.equal(shim.stats.rejected, 0);
  assert.equal(shim.stats.accepted, 300, 'one engine call per row');
});

test('FM-C1: rehash asks for the hash and the design key of a text row and of an in-game row in one call each, and keeps the two definitions', async () => {
  const { clock, shim, engine } = rig();
  const { fit } = await oneFit();
  const text = mkRow({ id: 't', hash: 'old-t', designKey: 'old', hashVersion: 0, provenance: { source: 'local', ref: { kind: 'local', id: 't' } } });
  const game = mkRow({ id: 'g', hash: 'old-g', designKey: 'old', hashVersion: 0, root: 'characters', ownerKey: 'char:1', provenance: { source: 'esi', ref: { kind: 'esi', characterId: 1, fittingId: 1 } } });
  const { value } = await drive(clock, rehash([{ row: text, body: mkBody('t', 'T', fit) }, { row: game, body: mkBody('g', 'G', fit) }], engine));
  const h = await createFakeEngine().hash(fit);
  assert.equal(shim.stats.accepted, 2);
  assert.equal(value.entries[0]!.row.designKey, h.designKey, 'text row: the design key');
  assert.equal(value.entries[1]!.row.designKey, h.hash, 'in-game row: the hash of the mapped fit');
});

test('FM-C1: an interactive evaluate during bulk rehash work is answered within a few ticks', async () => {
  const { clock, shim, engine } = rig();
  const { fit } = await oneFit();
  const all = await rows(300);
  const passes = [0, 1, 2, 3].map((k) => rehash(all.slice(k * 75, k * 75 + 75), engine));      // four bulk passes at once: every in-flight slot is busy with bulk work
  const bulk = Promise.all(passes);
  await clock.advance(1000);                                                                    // the burst is spent, the bulk calls now wait for tokens
  const before = shim.stats.accepted;
  const { ticks } = await drive(clock, engine.evaluate(fit, ALL_V));
  assert.ok(ticks <= 2, `the evaluate took ${ticks} ticks of 10 ms`);
  assert.ok(shim.stats.accepted > before, 'the bulk work was still running');
  const out = await drive(clock, bulk);
  assert.deepEqual(out.value.map((o) => o.failed), [0, 0, 0, 0]);
  assert.equal(shim.stats.rejected, 0);
});

test('FM-C1: a rate_limited answer from the host is retried after a short wait and then succeeds', async () => {
  const clock = manualClock(); const sleeps: number[] = [];
  const base = createFakeEngine(); const { fit } = await oneFit();
  let calls = 0;
  const flaky: EngineClient = { ...base, hash: async (f) => { if (++calls <= 2) throw Object.assign(new Error('fit: at most 50 calls a second'), { code: 'rate_limited' }); return base.hash(f); } };
  const engine = limitEngine(flaky, { now: clock.now, sleep: (ms) => { sleeps.push(ms); return new Promise<void>((r) => { clock.setTimeout(r, ms); }); } });
  const { value } = await drive(clock, engine.hash(fit));
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [20, 50]);
  assert.match(value.hash, /\S/);
});

test('FM-C1: the retry is bounded, then the rate_limited error goes on', async () => {
  const clock = manualClock(); const { fit } = await oneFit(); let calls = 0;
  const base = createFakeEngine();
  const engine = limitEngine({ ...base, hash: async () => { calls++; throw Object.assign(new Error('limited'), { code: 'rate_limited' }); } }, { now: clock.now, sleep: (ms) => new Promise<void>((r) => { clock.setTimeout(r, ms); }) });
  await assert.rejects(drive(clock, engine.hash(fit)), { code: 'rate_limited' });
  assert.equal(calls, 6, 'one try and five retries');
});

test('FM-C1: any other error is not retried', async () => {
  for (const code of ['bad_params', 'unavailable', 'timeout', 'too_large', 'absent']) {
    const clock = manualClock(); const { fit } = await oneFit(); let calls = 0; const sleeps: number[] = [];
    const base = createFakeEngine();
    const engine = limitEngine({ ...base, hash: async () => { calls++; throw Object.assign(new Error(code), { code }); } }, { now: clock.now, sleep: (ms) => { sleeps.push(ms); return Promise.resolve(); } });
    await assert.rejects(engine.hash(fit), { code });
    assert.equal(calls, 1, code);
    assert.deepEqual(sleeps, [], code);
  }
});

test('Opus review of the fit manager package, Minor 1: an itemInfo of 3000 ids makes 6 host calls of its own token each, none refused', async () => {
  const { clock, shim, engine } = rig();
  const ids = Array.from({ length: 3000 }, (_, i) => 1000 + i);
  await drive(clock, engine.itemInfo(ids));
  assert.equal(shim.stats.byMethod.get('itemInfo'), 6, 'one host call per 512 ids');
  assert.equal(shim.stats.rejected, 0);
});

test('Opus review of the fit manager package, Minor 1: a rate_limited chunk retries only itself', async () => {
  const clock = manualClock(); const base = createFakeEngine(); const seen: number[] = [];
  let refused = 0;
  const flaky: EngineClient = { ...base, itemInfo: async (ids) => {
    seen.push(ids[0]!);
    if (ids[0] === 1000 + 2 * 512 && refused++ < 1) throw Object.assign(new Error('limited'), { code: 'rate_limited' });
    return base.itemInfo(ids);
  } };
  const engine = limitEngine(flaky, { now: clock.now, sleep: (ms) => new Promise<void>((r) => { clock.setTimeout(r, ms); }) });
  await drive(clock, engine.itemInfo(Array.from({ length: 3000 }, (_, i) => 1000 + i)));
  assert.deepEqual(seen, [1000, 1512, 2024, 2024, 2536, 3048, 3560], 'chunk 3 is asked twice, every other chunk once');
});
