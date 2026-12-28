// The clones adapter reads /characters/{id}/clones (and /implants for the active clone) through esi.get, in page memory only, and never lets a location through.
// The characters, clones and implants here are invented test data.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import { createClonesAdapter, parseJumpClones, type ClonesAnswer, type ClonesRead } from '../src/adapters/clones.js';
import type { OptionalSeam } from '../src/adapters/skills.js';
import { rejection } from './fakes.js';

const CHAR = 9001;
type Answer = { status: number; body: unknown } | { reject: string };

/** An esi.get keyed by the route after /characters/{id}. */
function esiFor(answers: Record<string, Answer | ((n: number) => Answer | Promise<Answer>)>) {
  const calls: EsiGetParams[] = []; const counts = new Map<string, number>();
  return {
    calls, counts,
    async get(p: EsiGetParams): Promise<EsiResult> {
      calls.push(structuredClone(p));
      const route = p.path.replace(`/characters/${p.characterId}`, '');
      const n = (counts.get(route) ?? 0) + 1; counts.set(route, n);
      const a0 = answers[route]; const a = typeof a0 === 'function' ? await a0(n) : a0;
      if (!a) throw rejection('not_found');
      if ('reject' in a) throw rejection(a.reject as never);
      return { status: a.status, body: structuredClone(a.body), pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false };
    },
  };
}

/** The ESI body of /clones as the OpenAPI describes it, with every location field filled in. */
const cloneBody = () => ({
  home_location: { location_id: 60003760, location_type: 'station' },
  last_clone_jump_date: '2026-11-01T10:00:00Z', last_station_change_date: '2026-10-01T10:00:00Z',
  jump_clones: [
    { jump_clone_id: 111, location_id: 1000000000001, location_type: 'structure', name: 'PvP set', implants: [9899, 9941, 9899] },
    { jump_clone_id: 222, location_id: 60003760, location_type: 'station', implants: [] },
  ],
});
const okRoutes = (): Record<string, Answer> => ({ '/clones': { status: 200, body: cloneBody() }, '/implants': { status: 200, body: [20121, 20122] } });
const answerOf = (r: ClonesRead): ClonesAnswer => { assert.equal(r.kind, 'ok'); return (r as { clones: ClonesAnswer }).clones; };

/** Every key name and every string value of an object, deep. */
function walk(v: unknown, out: string[] = []): string[] {
  if (Array.isArray(v)) v.forEach((x) => walk(x, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.push(k); walk(x, out); }
  else if (typeof v === 'string') out.push(v);
  return out;
}

describe('parse', () => {
  test('reads /clones and /implants of that character, no query, nothing else', async () => {
    const esi = esiFor(okRoutes());
    await createClonesAdapter({ esi }).read(CHAR);
    assert.deepEqual(esi.calls.map((c) => [c.characterId, c.path, c.query]).sort(), [[CHAR, `/characters/${CHAR}/clones`, undefined], [CHAR, `/characters/${CHAR}/implants`, undefined]]);
  });
  test('the answer is {active: {implants}, jumpClones: [{id, name?, implants}]}; implants once each; a clone without a name has no name key', async () => {
    const a = answerOf(await createClonesAdapter({ esi: esiFor(okRoutes()) }).read(CHAR));
    assert.deepEqual(a, { active: { implants: [20121, 20122] }, jumpClones: [{ id: 111, name: 'PvP set', implants: [9899, 9941] }, { id: 222, implants: [] }] });
    assert.equal('name' in a.jumpClones[1]!, false);
  });
  test('bad entries are skipped: no id, a non-id implant, an over-long name is cut, an empty name is dropped, at most 10 implants', () => {
    const many = Array.from({ length: 14 }, (_, i) => 100 + i);
    const out = parseJumpClones({ jump_clones: [
      { jump_clone_id: 0, implants: [1] }, null, { jump_clone_id: 5, name: '   ', implants: [1.5, -1, 'x', 7, ...many] }, { jump_clone_id: 6, name: 'n'.repeat(300), implants: 'no' },
    ] });
    assert.equal(out!.length, 2);
    assert.deepEqual(out![0], { id: 5, implants: [7, 100, 101, 102, 103, 104, 105, 106, 107, 108] });
    assert.equal(out![1]!.name!.length, 100); assert.deepEqual(out![1]!.implants, []);
  });
  test('a name of "" or only blanks counts as absent: the clone has no name key (the builder keeps its default name)', () => {
    const out = parseJumpClones({ jump_clones: [{ jump_clone_id: 1, name: '', implants: [7] }, { jump_clone_id: 2, name: '  ', implants: [7] }] });
    assert.deepEqual(out, [{ id: 1, implants: [7] }, { id: 2, implants: [7] }]);
  });

  test('a name is cut by code points: 99 zero-width spaces and a rocket never end in a lone surrogate', () => {
    const out = parseJumpClones({ jump_clones: [{ jump_clone_id: 1, name: `${'\u200B'.repeat(99)}\u{1F680}${'x'.repeat(5)}`, implants: [] }] });
    const name = out![0]!.name!;
    assert.equal([...name].length, 100);
    assert.doesNotMatch(name, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    assert.ok(name.endsWith('\u{1F680}'));
  });

  test('a body that is not an object is an error 200 that can be retried', async () => {
    const r = await createClonesAdapter({ esi: esiFor({ '/clones': { status: 200, body: 'x' }, '/implants': { status: 200, body: [] } }) }).read(CHAR);
    assert.deepEqual(r, { kind: 'error', status: 200, retry: true });
    const r2 = await createClonesAdapter({ esi: esiFor({ '/clones': { status: 200, body: {} }, '/implants': { status: 200, body: {} } }) }).read(CHAR);
    assert.deepEqual(r2, { kind: 'error', status: 200, retry: true });
  });
  test('empty list: an answer with no jump_clones (key absent or []) is ok with an empty list (IS-9)', async () => {
    for (const body of [{}, { jump_clones: [] }, { home_location: { location_id: 1, location_type: 'station' } }]) {
      const a = answerOf(await createClonesAdapter({ esi: esiFor({ '/clones': { status: 200, body }, '/implants': { status: 200, body: [] } }) }).read(CHAR));
      assert.deepEqual(a, { active: { implants: [] }, jumpClones: [] });
    }
  });
});

describe('locations are dropped', () => {
  test('no location field, no date, no home location survives anywhere in the returned object', async () => {
    const a = answerOf(await createClonesAdapter({ esi: esiFor(okRoutes()) }).read(CHAR));
    const text = walk(a);
    for (const bad of ['location_id', 'location_type', 'home_location', 'last_clone_jump_date', 'last_station_change_date', 'location', 'station', 'structure']) {
      assert.equal(text.some((t) => t.toLowerCase().includes(bad)), false, bad);
    }
    const json = JSON.stringify(a);
    for (const id of ['60003760', '1000000000001']) assert.equal(json.includes(id), false, id);
    const keys = new Set<string>(); const collect = (v: unknown): void => { if (Array.isArray(v)) v.forEach(collect); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.add(k); collect(x); } };
    collect(a);
    assert.deepEqual([...keys].sort(), ['active', 'id', 'implants', 'jumpClones', 'name'], 'only these keys exist in the answer');
  });
  test('the held copy is the same: get() has no location either', async () => {
    const a = createClonesAdapter({ esi: esiFor(okRoutes()) }); await a.read(CHAR);
    assert.equal(JSON.stringify(a.get(CHAR)).includes('location'), false);
  });
});

describe('errors', () => {
  test('403 on /clones is reauth (IS-7); 403 on /implants too; not_permitted from the host too', async () => {
    assert.deepEqual(await createClonesAdapter({ esi: esiFor({ ...okRoutes(), '/clones': { status: 403, body: {} } }) }).read(CHAR), { kind: 'reauth' });
    assert.deepEqual(await createClonesAdapter({ esi: esiFor({ ...okRoutes(), '/implants': { status: 403, body: {} } }) }).read(CHAR), { kind: 'reauth' });
    assert.deepEqual(await createClonesAdapter({ esi: esiFor({ ...okRoutes(), '/clones': { reject: 'not_permitted' } }) }).read(CHAR), { kind: 'reauth' });
  });
  test('404 is "could not read" without a retry (IS-8); 500 and 429 can be retried; a rejected call can be retried, a bad_params one cannot', async () => {
    const st = async (status: number) => createClonesAdapter({ esi: esiFor({ ...okRoutes(), '/clones': { status, body: {} } }) }).read(CHAR);
    assert.deepEqual(await st(404), { kind: 'error', status: 404, retry: false });
    assert.deepEqual(await st(500), { kind: 'error', status: 500, retry: true });
    assert.deepEqual(await st(429), { kind: 'error', status: 429, retry: true });
    assert.deepEqual(await createClonesAdapter({ esi: esiFor({ ...okRoutes(), '/clones': { reject: 'timeout' } }) }).read(CHAR), { kind: 'error', status: 0, retry: true });
    assert.deepEqual(await createClonesAdapter({ esi: esiFor({ ...okRoutes(), '/clones': { reject: 'bad_params' } }) }).read(CHAR), { kind: 'error', status: 0, retry: false });
  });
  test('a failed read holds nothing; no esi namespace is notAllowed; read never throws', async () => {
    const a = createClonesAdapter({ esi: esiFor({ ...okRoutes(), '/clones': { status: 500, body: {} } }) });
    await a.read(CHAR); assert.equal(a.get(CHAR), null);
    assert.deepEqual(await createClonesAdapter({}).read(CHAR), { kind: 'notAllowed' });
    const boom = createClonesAdapter({ esi: { get: () => { throw new Error('x'); } } });
    assert.deepEqual(await boom.read(CHAR), { kind: 'error', status: 0, retry: true });
  });
  test('the messages carry no implant, clone name or character: an error result holds only a kind, a status and a flag', async () => {
    const r = await createClonesAdapter({ esi: esiFor({ ...okRoutes(), '/clones': { status: 500, body: cloneBody() } }) }).read(CHAR);
    assert.deepEqual(Object.keys(r).sort(), ['kind', 'retry', 'status']);
  });
});

describe('the optional seam', () => {
  const seam = (st: { skills: boolean; implants: boolean; clones?: boolean }, answer: 'granted' | 'declined' = 'granted') => {
    let s = { ...st }; const subs = new Set<() => void>(); const asked: unknown[] = [];
    const o: OptionalSeam = {
      state: () => ({ ...s }),
      request: async (items) => { asked.push({ ...items }); if (answer === 'granted') s = { ...s, clones: s.clones || items.clones === true }; subs.forEach((f) => f()); return { ...s }; },
      onChange: (fn) => { subs.add(fn); return () => { subs.delete(fn); }; },
    };
    return { o, asked, set(v: typeof s) { s = { ...v }; subs.forEach((f) => f()); } };
  };
  test('clones declined: a state, not an error: read answers declined and asks ESI nothing', async () => {
    const e = esiFor(okRoutes()); const a = createClonesAdapter({ esi: e, optional: seam({ skills: true, implants: true, clones: false }).o });
    assert.deepEqual(await a.read(CHAR), { kind: 'declined' });
    assert.deepEqual(e.calls, []); assert.equal(a.optionalState(), 'declined');
  });
  test('no seam, or a seam that does not name clones: granted', async () => {
    assert.equal(createClonesAdapter({ esi: esiFor(okRoutes()) }).optionalState(), 'granted');
    const a = createClonesAdapter({ esi: esiFor(okRoutes()), optional: seam({ skills: false, implants: true }).o });
    assert.equal(a.optionalState(), 'granted'); assert.equal((await a.read(CHAR)).kind, 'ok');
  });
  test('implants declined: /implants is never called and the active clone shows no implants; the jump clones still come', async () => {
    const e = esiFor(okRoutes()); const a = createClonesAdapter({ esi: e, optional: seam({ skills: true, implants: false, clones: true }).o });
    const r = answerOf(await a.read(CHAR));
    assert.deepEqual(r.active.implants, null, 'null: not read, not the same as a clone with no implants'); assert.equal(r.jumpClones.length, 2);
    assert.deepEqual(e.calls.map((c) => c.path), [`/characters/${CHAR}/clones`]);
  });
  test('request() asks for the clones item alone (one request); granted lets the next read through; declined leaves it off; onOptionalChange follows the seam', async () => {
    const s = seam({ skills: true, implants: true, clones: false }); const a = createClonesAdapter({ esi: esiFor(okRoutes()), optional: s.o });
    let fired = 0; const off = a.onOptionalChange(() => { fired++; });
    assert.equal(await a.request(), 'granted'); assert.deepEqual(s.asked, [{ clones: true }]); assert.equal(fired, 1);
    assert.equal((await a.read(CHAR)).kind, 'ok'); off();
    const d = createClonesAdapter({ esi: esiFor(okRoutes()), optional: seam({ skills: true, implants: true, clones: false }, 'declined').o });
    assert.equal(await d.request(), 'declined');
    assert.equal(await createClonesAdapter({}).request(), 'granted');
  });
});

describe('lifecycle', () => {
  test('a read in flight for the same character is joined: one pair of ESI calls', async () => {
    const e = esiFor(okRoutes()); const a = createClonesAdapter({ esi: e });
    const [x, y] = await Promise.all([a.read(CHAR), a.read(CHAR)]);
    assert.equal(x, y); assert.equal(e.calls.length, 2);
  });
  test('an ok read is held (memory), a second read asks ESI again and replaces it, forget() drops it', async () => {
    const e = esiFor({ '/clones': (n) => ({ status: 200, body: { jump_clones: [{ jump_clone_id: n, implants: [] }] } }), '/implants': { status: 200, body: [] } });
    const a = createClonesAdapter({ esi: e });
    assert.equal(a.get(CHAR), null);
    await a.read(CHAR); assert.equal(a.get(CHAR)!.jumpClones[0]!.id, 1);
    await a.read(CHAR); assert.equal(a.get(CHAR)!.jumpClones[0]!.id, 2);
    a.forget(CHAR); assert.equal(a.get(CHAR), null);
  });
  test('start() and stop() drop everything held', async () => {
    const a = createClonesAdapter({ esi: esiFor(okRoutes()) });
    await a.read(CHAR); await a.read(CHAR + 1);
    a.start(); assert.equal(a.get(CHAR), null); assert.equal(a.get(CHAR + 1), null);
    await a.read(CHAR); a.stop(); assert.equal(a.get(CHAR), null);
  });
  test('a read that ends after stop() or start() is not kept', async () => {
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    const e = esiFor({ '/clones': async () => { await gate; return { status: 200, body: cloneBody() }; }, '/implants': { status: 200, body: [] } });
    const a = createClonesAdapter({ esi: e });
    const p = a.read(CHAR); a.stop(); release();
    assert.equal((await p).kind, 'ok'); assert.equal(a.get(CHAR), null, 'the answer of a stopped page is not kept');
    const q = createClonesAdapter({ esi: esiFor(okRoutes()) }); const r = q.read(CHAR); q.start(); await r; assert.equal(q.get(CHAR), null);
  });
});

describe('lifecycle: forget, start and the read in flight', () => {
  const gated = () => {
    let release!: () => void; let gate = new Promise<void>((r) => { release = r; });
    return { get gate() { return gate; }, open() { release(); }, rearm() { gate = new Promise<void>((r) => { release = r; }); } };
  };
  test('forget() during a read in flight: the late answer is dropped, not held again; the next read starts fresh and is kept', async () => {
    const g = gated();
    const e = esiFor({ '/clones': async (n) => { if (n === 1) await g.gate; return { status: 200, body: { jump_clones: [{ jump_clone_id: n, implants: [] }] } }; }, '/implants': { status: 200, body: [] } });
    const a = createClonesAdapter({ esi: e });
    const p = a.read(CHAR); a.forget(CHAR); g.open();
    assert.equal((await p).kind, 'ok'); assert.equal(a.get(CHAR), null, 'forgotten while in flight: not held');
    const q = answerOf(await a.read(CHAR)); assert.equal(q.jumpClones[0]!.id, 2, 'not joined to the forgotten read');
    assert.equal(a.get(CHAR)!.jumpClones[0]!.id, 2);
    a.forget(CHAR + 1); await a.read(CHAR); assert.ok(a.get(CHAR), 'forgetting another character changes nothing');
  });
  test('after start() the old read does not take the new read out of the in-flight table: the next read is joined (4 ESI calls, not 6)', async () => {
    const gates: Array<() => void> = []; const waits = [0, 1].map(() => new Promise<void>((r) => { gates.push(r); }));
    const e = esiFor({ '/clones': async (n) => { await waits[n - 1]; return { status: 200, body: cloneBody() }; }, '/implants': { status: 200, body: [] } });
    const a = createClonesAdapter({ esi: e });
    const old = a.read(CHAR); a.start();
    const fresh = a.read(CHAR);                       // the second read of the page, still waiting
    gates[0]!(); await old;                           // the old read ends and runs its cleanup
    const joined = a.read(CHAR);                      // must join the fresh one
    gates[1]!(); await Promise.all([fresh, joined]);
    assert.equal(e.calls.length, 4, 'old pair + one pair shared by fresh and joined');
    assert.equal(fresh, joined);
  });
  test('the answer of a read ended by start() is not kept; the fresh one is', async () => {
    const g = gated();
    const e = esiFor({ '/clones': async (n) => { if (n === 1) await g.gate; return { status: 200, body: { jump_clones: [{ jump_clone_id: n, implants: [] }] } }; }, '/implants': { status: 200, body: [] } });
    const a = createClonesAdapter({ esi: e });
    const old = a.read(CHAR); a.start(); await a.read(CHAR); g.open(); await old;
    assert.equal(a.get(CHAR)!.jumpClones[0]!.id, 2);
  });
  test('implants read: an active clone with no implants is [], not null', async () => {
    const r = answerOf(await createClonesAdapter({ esi: esiFor({ ...okRoutes(), '/implants': { status: 200, body: [] } }) }).read(CHAR));
    assert.deepEqual(r.active.implants, []);
  });
});

describe('privacy: nothing is written to any store (spec 24.5)', () => {
  /** Browser storage and IndexedDB made to throw for the length of a call. */
  async function withStoresShut<T>(fn: () => Promise<T>): Promise<{ value: T; touched: string[] }> {
    const touched: string[] = []; const g = globalThis as unknown as Record<string, unknown>; const saved: Record<string, PropertyDescriptor | undefined> = {};
    for (const k of ['localStorage', 'sessionStorage', 'indexedDB', 'caches']) {
      saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
      Object.defineProperty(globalThis, k, { configurable: true, get() { touched.push(k); throw new Error(`${k} touched`); } });
    }
    try { return { value: await fn(), touched }; } finally {
      for (const k of Object.keys(saved)) { if (saved[k]) Object.defineProperty(globalThis, k, saved[k]!); else delete g[k]; }
    }
  }

  test('a read leaves browser storage and IndexedDB alone, whatever the answer', async () => {
    const { touched } = await withStoresShut(async () => {
      for (const routes of [okRoutes(), { ...okRoutes(), '/clones': { status: 403, body: {} } }, { ...okRoutes(), '/clones': { status: 500, body: {} } }]) {
        const a = createClonesAdapter({ esi: esiFor(routes) }); await a.read(CHAR); a.start(); a.stop();
      }
    });
    assert.deepEqual(touched, []);
  });

  test('the adapter has no store, storage or database in its dependencies or its code', () => {
    const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'adapters', 'clones.js');
    const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\/\/ .*$/gm, '');
    assert.doesNotMatch(code, /\b(localStorage|sessionStorage|indexedDB|IDB\w*|caches|storage|store|db|database|console)\b/i);
    assert.doesNotMatch(code, /^import .*(store|idb|hoststore)/m);
    assert.doesNotMatch(code, /fetch|XMLHttpRequest|sendBeacon/);
  });
});
