import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEngineClient, limitEngine } from '../src/engine/client.js';
import type { EngineFit, EngineMeta, EngineState, FitJobSpec, FitSolvePolicy, SkillInput, SolveParams } from '../src/engine/types.js';

const FIT: EngineFit = { hullTypeId: 1, modules: [], drones: [], cargo: [], implants: [] };
const ALL_V = { kind: 'allV' } as const;
const POLICY: FitSolvePolicy = { gates: [], baseline: 'flown', allowT2toT1: false, allowRigChanges: false, from: 'request' };
const SOLVE: SolveParams = { kind: 'refit', fit: FIT, skills: ALL_V, policy: POLICY };
const SPEC: FitJobSpec = { kind: 'convert', fits: [{ ref: 'a', fit: FIT }], hulls: [2], skills: ALL_V, policy: POLICY };
const ENG = { version: '1', sdeVersion: 's', hashVersion: 1 };
type Call = { method: string; params: unknown };

/** A scripted `eveCyno.fit`: every method records its call and answers from `answers[method]` (a value, or a function that may throw). */
function namespace(answers: Record<string, unknown>): { ns: Record<string, (p?: unknown) => Promise<unknown>>; calls: Call[] } {
  const calls: Call[] = [];
  const ns: Record<string, (p?: unknown) => Promise<unknown>> = {};
  for (const m of ['info', 'parse', 'render', 'hash', 'validate', 'evaluate', 'searchItems', 'itemInfo', 'fromEsi', 'toEsi', 'requiredSkills', 'canUse', 'solve', 'jobStart', 'jobStatus', 'jobPage', 'jobCancel', 'implantSets', 'implantBonuses']) {
    ns[m] = async (params?: unknown) => {
      calls.push({ method: m, params });
      const a = answers[m];
      return typeof a === 'function' ? (a as (p: unknown) => unknown)(params) : a;
    };
  }
  return { ns, calls };
}
const INFO = { version: '1.0.0', sdeVersion: 'sde-1', hashVersion: 1, state: 'ready' };

test('no namespace: state absent, meta null, every call rejects with code absent', async () => {
  const c = createEngineClient({ namespace: () => undefined });
  assert.equal(c.state(), 'absent');
  assert.equal(c.meta(), null);
  const calls: Array<() => Promise<unknown>> = [
    () => c.info(), () => c.parse('x'), () => c.render(FIT, 'n'), () => c.hash(FIT), () => c.validate(FIT, ALL_V),
    () => c.evaluate(FIT, ALL_V), () => c.searchItems({ limit: 1 }), () => c.itemInfo([1]), () => c.toEsi(FIT, 'n', ''),
    () => c.fromEsi({ fitting_id: 1, name: '', description: '', ship_type_id: 1, items: [] }),
    () => c.requiredSkills([1]), () => c.canUse(ALL_V, [1]), () => c.solve(SOLVE), () => c.jobStart(SPEC), () => c.jobStatus('j'), () => c.jobPage('j', 5), () => c.jobCancel('j'), () => c.implantSets(), () => c.implantBonuses([1]),
  ];
  for (const f of calls) await assert.rejects(f(), (e: { code: string }) => e.code === 'absent');
  assert.equal(c.state(), 'absent');
});

test('a missing eveCyno global is absent, not a crash (the default probe)', async () => {
  const c = createEngineClient();
  assert.equal(c.state(), 'absent');
  await assert.rejects(c.info(), { code: 'absent' });
});

test('a namespace that appears later moves absent to starting', () => {
  let ns: unknown;
  const c = createEngineClient({ namespace: () => ns });
  const seen: EngineState[] = [];
  c.onState((s) => seen.push(s));
  assert.equal(c.state(), 'absent');
  ns = namespace({}).ns;
  assert.equal(c.state(), 'starting');
  assert.deepEqual(seen, ['starting']);
});

test('info(): ready sets state ready and meta; starting keeps state starting; meta is not a demo', async () => {
  const { ns } = namespace({ info: INFO });
  const c = createEngineClient({ namespace: () => ns });
  assert.equal(c.state(), 'starting');
  assert.equal(c.meta(), null);
  assert.deepEqual(await c.info(), INFO);
  assert.equal(c.state(), 'ready');
  assert.deepEqual(c.meta(), { version: '1.0.0', sdeVersion: 'sde-1', hashVersion: 1, demo: false } satisfies EngineMeta);
  const s = namespace({ info: { ...INFO, state: 'starting' } });
  const c2 = createEngineClient({ namespace: () => s.ns });
  await c2.info();
  assert.equal(c2.state(), 'starting');
});

test('info() answering starting is asked again after 1, 2, 5, 5 s until ready, with no other call; a failure or dispose() ends it', async () => {
  const due: Array<{ fn: () => void; ms: number }> = [];
  const timers = { setTimeout: (fn: () => void, ms: number) => { const h = { fn, ms }; due.push(h); return h; }, clearTimeout: (h: unknown) => { const i = due.indexOf(h as never); if (i >= 0) due.splice(i, 1); } };
  const fire = async (): Promise<number> => { const h = due.shift()!; h.fn(); await new Promise((r) => setImmediate(r)); return h.ms; };
  let answer: unknown = { ...INFO, state: 'starting' };
  const { ns, calls } = namespace({ info: () => { if (answer instanceof Error) throw answer; return answer; } });
  const c = createEngineClient({ namespace: () => ns, timers });
  await c.info(); assert.equal(c.state(), 'starting'); assert.equal(due.length, 1);
  const waits: number[] = [];
  for (let i = 0; i < 4; i++) waits.push(await fire());
  assert.deepEqual(waits, [1000, 2000, 5000, 5000]); assert.equal(c.state(), 'starting'); assert.equal(calls.length, 5);
  answer = INFO; await fire();
  assert.equal(c.state(), 'ready'); assert.equal(due.length, 0, 'ready: no more asking');
  // a failing re-ask ends the loop
  const c2 = createEngineClient({ namespace: () => ns, timers }); answer = { ...INFO, state: 'starting' };
  await c2.info(); answer = Object.assign(new Error('gone'), { code: 'unavailable' }); await fire();
  assert.equal(c2.state(), 'stopped'); assert.equal(due.length, 0);
  // dispose() clears the timer
  const c3 = createEngineClient({ namespace: () => ns, timers }); answer = { ...INFO, state: 'starting' };
  await c3.info(); assert.equal(due.length, 1); c3.dispose(); assert.equal(due.length, 0);
});

test('unavailable maps to stopped, other errors keep the state, the next success returns to ready; subscribers hear changes only', async () => {
  let mode: 'ok' | 'down' | 'timeout' | 'plain' = 'ok';
  const { ns } = namespace({ info: INFO, hash: () => {
    if (mode === 'down') throw { code: 'unavailable', message: 'engine stopped' };
    if (mode === 'timeout') throw { code: 'timeout', message: 'slow' };
    if (mode === 'plain') throw new Error('boom');
    return { hash: 'h1:x', hashVersion: 1 };
  } });
  const c = createEngineClient({ namespace: () => ns });
  const seen: EngineState[] = [];
  const off = c.onState((s) => seen.push(s));
  await c.hash(FIT);
  assert.equal(c.state(), 'ready');
  mode = 'down';
  await assert.rejects(c.hash(FIT), { code: 'unavailable' });
  assert.equal(c.state(), 'stopped');
  await assert.rejects(c.hash(FIT), { code: 'unavailable' });
  mode = 'timeout';
  await assert.rejects(c.hash(FIT), { code: 'timeout' });
  assert.equal(c.state(), 'stopped', 'a timeout does not change the state');
  mode = 'plain';
  await assert.rejects(c.hash(FIT), (e: { code: string; message: string }) => e.code === 'unavailable' && /boom/.test(e.message));
  mode = 'ok';
  await c.hash(FIT);
  assert.equal(c.state(), 'ready');
  assert.deepEqual(seen, ['ready', 'stopped', 'ready']);
  off();
  mode = 'down';
  await assert.rejects(c.hash(FIT));
  assert.deepEqual(seen, ['ready', 'stopped', 'ready'], 'unsubscribed');
});

test('unknown error codes become unavailable; known codes pass through unchanged', async () => {
  const { ns } = namespace({ parse: () => { throw { code: 'weird', message: 'x' }; }, render: () => { throw { code: 'bad_params', message: 'fit.hullTypeId' }; } });
  const c = createEngineClient({ namespace: () => ns });
  await assert.rejects(c.parse('x'), { code: 'unavailable' });
  await assert.rejects(c.render(FIT, 'n'), { code: 'bad_params', message: 'fit.hullTypeId' });
});

test('methods pass the params of spec 6.3 and unwrap the results', async () => {
  const { ns, calls } = namespace({
    info: INFO, parse: { fits: [] }, render: { text: '[X, y]' }, hash: { hash: 'h1:aa', hashVersion: 1 },
    validate: { resources: {}, violations: [], engine: { version: '1.0.0', sdeVersion: 'sde-1', hashVersion: 1 } },
    searchItems: { items: [] },
  });
  const c = createEngineClient({ namespace: () => ns });
  assert.equal(await c.render(FIT, 'my fit'), '[X, y]');
  assert.deepEqual(calls.pop(), { method: 'render', params: { fit: FIT, name: 'my fit', format: 'eft' } });
  await c.parse('abc');
  assert.deepEqual(calls.pop(), { method: 'parse', params: { text: 'abc' } });
  assert.deepEqual(await c.hash(FIT), { hash: 'h1:aa', hashVersion: 1 });
  assert.deepEqual(calls.pop(), { method: 'hash', params: { fit: FIT } });
  await c.validate(FIT, ALL_V, 'idle');
  assert.deepEqual((calls.pop() as Call).params, { fit: FIT, skills: ALL_V });
  await c.searchItems({ query: 'x', limit: 5 });
  assert.deepEqual(calls.pop(), { method: 'searchItems', params: { query: 'x', limit: 5 } });
});

test('FM-C1: hash is one call and answers its designKey', async () => {
  const { ns, calls } = namespace({ hash: { hash: 'h1:zz', hashVersion: 1, designKey: 'h1:dd' } });
  const c = createEngineClient({ namespace: () => ns });
  assert.equal((await c.hash(FIT)).designKey, 'h1:dd');
  assert.deepEqual(calls, [{ method: 'hash', params: { fit: FIT } }]);
});

test('FM-C1: fromEsi and parse hand on the hashes of the engine, and their hashVersion counts for the change announcement', async () => {
  let version = 1;
  const parsed = () => ({ fits: [{ name: 'x', fit: FIT, comments: [], unresolved: [], warnings: [], line: 1, hash: 'h', hashVersion: version, designKey: 'd' }] });
  const mapped = () => ({ fit: FIT, name: 'n', description: '', unmapped: [], hash: 'h', hashVersion: version, designKey: 'd' });
  const { ns } = namespace({ info: INFO, fromEsi: mapped, parse: parsed });
  const c = createEngineClient({ namespace: () => ns });
  const seen: number[] = []; c.onMetaChange((m) => seen.push(m.hashVersion));
  await c.info();
  assert.deepEqual(await c.fromEsi({ fitting_id: 1, name: '', description: '', ship_type_id: 1, items: [] }), mapped());
  assert.deepEqual(seen, []);
  version = 2; await c.fromEsi({ fitting_id: 1, name: '', description: '', ship_type_id: 1, items: [] });
  assert.deepEqual(seen, [2], 'a new hashVersion in a fromEsi answer is announced');
  version = 3; assert.equal((await c.parse('x')).fits[0]!.designKey, 'd');
  assert.deepEqual(seen, [2, 3], 'and in a parse answer');
});

test('itemInfo splits into calls of at most 512 ids and merges the answers', async () => {
  const { ns, calls } = namespace({ itemInfo: (p: unknown) => ({ items: (p as { typeIds: number[] }).typeIds.map((typeId) => ({ typeId, name: `t${typeId}` })) }) });
  const c = createEngineClient({ namespace: () => ns });
  const ids = Array.from({ length: 1200 }, (_, i) => i + 1);
  const m = await c.itemInfo(ids);
  assert.deepEqual(calls.map((x) => (x.params as { typeIds: number[] }).typeIds.length), [512, 512, 176]);
  assert.equal(m.size, 1200);
  assert.equal(m.get(777)?.name, 't777');
  assert.equal((await c.itemInfo([])).size, 0);
});

test('itemInfo reads { items, unknown, engine }: resolved ids are in the map, ids in `unknown` are not, duplicates are dropped from the call', async () => {
  const eng = { version: 'v', sdeVersion: 's', hashVersion: 1 };
  const ns = namespace({ itemInfo: (p: unknown) => ({ items: (p as { typeIds: number[] }).typeIds.filter((id) => id !== 9).map((typeId) => ({ typeId, name: `n${typeId}` })), unknown: [9], engine: eng }) });
  const m = await createEngineClient({ namespace: () => ns.ns }).itemInfo([1, 1, 2, 9]);
  assert.deepEqual([...m.keys()], [1, 2]);
  assert.equal(m.get(2)?.name, 'n2');
  assert.equal(m.has(9), false, 'an unknown id stays unresolved');
  assert.deepEqual((ns.calls[0].params as { typeIds: number[] }).typeIds, [1, 2, 9]);
});
test('itemInfo does not take `unknown` or `engine` of the answer for items', async () => {
  const ns = namespace({ itemInfo: { items: [], unknown: [4], engine: { version: 'v', sdeVersion: 's', hashVersion: 1 } } });
  assert.equal((await createEngineClient({ namespace: () => ns.ns }).itemInfo([4])).size, 0);
});
test('info() passes the engine meta through; hashEsi-style round trip (toEsi, fromEsi with fitting_id 0) reaches the namespace as written', async () => {
  const eng = { version: 'v', sdeVersion: 's', hashVersion: 1 };
  const ns = namespace({ info: { ...eng, state: 'ready', engine: eng }, fromEsi: { fit: FIT, name: 'n', description: '', unmapped: [], hash: 'h1:x', hashVersion: 1, designKey: 'k', engine: eng } });
  const c = createEngineClient({ namespace: () => ns.ns });
  assert.deepEqual((await c.info()).engine, eng);
  assert.equal(c.meta()?.demo, false, 'demo is plugin-side: a real engine is never demo');
  await c.fromEsi({ fitting_id: 0, name: 'n', description: '', ship_type_id: 1, items: [] });
  assert.equal((ns.calls.find((x) => x.method === 'fromEsi')!.params as { fitting: { fitting_id: number } }).fitting.fitting_id, 0);
});

test('a change of sdeVersion or hashVersion notifies; the first meta and an equal one do not', async () => {
  let info = { ...INFO };
  let hv = 1;
  const { ns } = namespace({
    info: () => info, hash: () => ({ hash: 'x', hashVersion: hv }),
    evaluate: () => ({ engine: { version: '1.0.0', sdeVersion: 'sde-2', hashVersion: 2 } }),
  });
  const c = createEngineClient({ namespace: () => ns });
  const seen: Array<[EngineMeta, EngineMeta | null]> = [];
  c.onMetaChange((m, prev) => seen.push([m, prev]));
  await c.info();
  assert.equal(seen.length, 0, 'first meta');
  await c.info();
  assert.equal(seen.length, 0, 'same meta');
  hv = 2;
  await c.hash(FIT);
  assert.equal(seen.length, 1);
  assert.equal(seen[0][0].hashVersion, 2);
  assert.equal(seen[0][1]?.hashVersion, 1);
  await c.evaluate(FIT, ALL_V);
  assert.equal(seen.length, 2, 'sdeVersion in an evaluation result');
  assert.equal(c.meta()?.sdeVersion, 'sde-2');
  info = { ...INFO, version: '1.0.1', sdeVersion: 'sde-2', hashVersion: 2 };
  await c.info();
  assert.equal(seen.length, 2, 'a new engine version alone is not a change');
  assert.equal(c.meta()?.version, '1.0.1');
});

test('limitEngine: never more than 4 engine calls in flight over every caller, interactive calls before idle ones (L3 review #13)', async () => {
  let live = 0; let peak = 0; const order: string[] = [];
  const slow = (name: string, answer: unknown) => async (): Promise<unknown> => {
    live++; peak = Math.max(peak, live); order.push(name);
    await new Promise<void>((r) => setTimeout(r, 5));
    live--; return answer;
  };
  const { ns } = namespace({});
  ns.info = slow('info', INFO); ns.hash = slow('hash', { hash: 'h', hashVersion: 1 }); ns.validate = slow('validate', { resources: {}, violations: [], engine: { version: '1', sdeVersion: 's', hashVersion: 1 } });
  ns.evaluate = slow('evaluate', { resources: {}, violations: [], engine: { version: '1', sdeVersion: 's', hashVersion: 1 } });
  const c = limitEngine(createEngineClient({ namespace: () => ns }));
  const idle = Array.from({ length: 6 }, () => c.validate(FIT, ALL_V, 'idle'));
  const now = Array.from({ length: 6 }, () => c.hash(FIT));
  const ev = c.evaluate(FIT, ALL_V, undefined, 'now');
  await Promise.all([...idle, ...now, ev]);
  assert.ok(peak <= 4, `peak ${peak}`);
  assert.equal(c.peak(), 4);
  assert.equal(c.inFlight(), 0);
  // The first four started were the idle validates (nothing else was waiting then); every interactive call that waited started before the idle ones that waited.
  const waiting = order.slice(4);
  assert.ok(waiting.lastIndexOf('hash') < waiting.indexOf('validate') || !waiting.includes('validate'), `order: ${order.join(',')}`);
});

test('no source of the plugin builds a skills input other than allV, except the engine types, the fake, the skills adapter (the one place that turns a character into `levels`), the skill source and its picker (the choice All skills 0 and the what-if levels, T10.3) the Fly as model (it names a pilot as a source CHOICE; the input comes from the skill source, T10.4) and the ask logic (the pilot of an ask is a CHOICE on the wire, never a skills input; L7 T12)', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src');   // build/test/ -> the plugin root
  const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : e.name.endsWith('.ts') ? [join(d, e.name)] : []));
  const bad = files(root).filter((f) => !f.endsWith(join('engine', 'types.ts')) && !f.endsWith(join('engine', 'fake.ts')) && !f.endsWith(join('adapters', 'skills.ts')) && !f.endsWith(join('logic', 'skillsource.ts')) && !f.endsWith(join('logic', 'flyas.ts')) && !f.endsWith(join('logic', 'ask.ts')) && !f.endsWith(join('pages', 'skills-view.ts')) && /kind:\s*'(allZero|levels)'/.test(readFileSync(f, 'utf8')));
  assert.deepEqual(bad, []);
});

test('1.16.0 methods: each calls the namespace method of its name with the namespace parameter shape', async () => {
  const status = { jobId: 'j', state: 'done', total: 1, done: 1, counts: { ok: 1, ok_with_downgrades: 0, no_candidate: 0, uncertain: 0 }, unread: 1, estimateMs: 1, engine: ENG };
  const solved = { status: 'ok', changes: [], baseline: {}, warnings: [], capped: false, evaluations: 1, skillsIgnored: 0, policy: POLICY, engine: ENG };
  const { ns, calls } = namespace({
    validate: { resources: {}, violations: [], skillsIgnored: 0, engine: ENG },
    requiredSkills: { items: [], unknown: [], engine: ENG }, canUse: { items: [], unknown: [], skillsIgnored: 2, engine: ENG }, solve: solved,
    jobStart: { jobId: 'j', pairs: 1, estimateMs: 1, engine: ENG }, jobStatus: status, jobPage: { results: [], cursor: 'c0', engine: ENG }, jobCancel: status,
  });
  const c = createEngineClient({ namespace: () => ns });
  const levels: SkillInput = { kind: 'levels', levels: [[3300, 5]], base: 'allV', implants: [1] };
  await c.requiredSkills([1, 2]);
  await c.canUse(levels, [1]);
  await c.solve({ ...SOLVE, kind: 'convert', target: { hullTypeId: 9 } });
  await c.jobStart(SPEC); await c.jobStatus('j'); await c.jobPage('j', 50); await c.jobPage('j', 0, 'c5'); await c.jobCancel('j');
  await c.validate(FIT, levels, undefined, { train: true });
  assert.deepEqual(calls.map((x) => x.method), ['requiredSkills', 'canUse', 'solve', 'jobStart', 'jobStatus', 'jobPage', 'jobPage', 'jobCancel', 'validate']);
  assert.deepEqual(calls[0]!.params, { typeIds: [1, 2] });
  assert.deepEqual(calls[1]!.params, { skills: levels, typeIds: [1] });
  assert.deepEqual(calls[2]!.params, { ...SOLVE, kind: 'convert', target: { hullTypeId: 9 } });
  assert.deepEqual(calls[3]!.params, { spec: SPEC });
  assert.deepEqual(calls[4]!.params, { jobId: 'j' });
  assert.deepEqual(calls[5]!.params, { jobId: 'j', limit: 50 });
  assert.deepEqual(calls[6]!.params, { jobId: 'j', limit: 0, cursor: 'c5' });
  assert.deepEqual(calls[8]!.params, { fit: FIT, skills: levels, options: { train: true } });
});

test('requiredSkills and canUse ask the host in parts of at most 512 distinct ids and merge the answers', async () => {
  const { ns, calls } = namespace({
    requiredSkills: (p: unknown) => ({ items: (p as { typeIds: number[] }).typeIds.map((typeId) => ({ typeId, direct: [], all: [] })), unknown: [], engine: ENG }),
    canUse: (p: unknown) => ({ items: [], unknown: (p as { typeIds: number[] }).typeIds.slice(0, 1), skillsIgnored: 1, engine: ENG }),
  });
  const c = createEngineClient({ namespace: () => ns });
  const ids = [...Array.from({ length: 600 }, (_, i) => i + 1), 5, 6];   // 600 distinct, two repeats
  const r = await c.requiredSkills(ids);
  assert.deepEqual(calls.map((x) => (x.params as { typeIds: number[] }).typeIds.length), [512, 88]);
  assert.equal(r.items.length, 600);
  const u = await c.canUse(ALL_V, ids);
  assert.equal(calls.length, 4);
  assert.deepEqual(u.unknown, [1, 513]);
  assert.equal(u.skillsIgnored, 1, 'one count for the same skills, not one per part');
});

test('not_found (an unknown or foreign job) keeps its code and does not stop the engine', async () => {
  const { ns } = namespace({ info: INFO, jobStatus: () => { throw Object.assign(new Error('no such job'), { code: 'not_found' }); } });
  const c = createEngineClient({ namespace: () => ns });
  await c.info();
  await assert.rejects(c.jobStatus('x'), { code: 'not_found' });
  assert.equal(c.state(), 'ready');
});

test('limitEngine: every 1.16.0 method goes through the limiter; a rate_limited solve is tried again, a rate_limited jobStart is not (it means a second job)', async () => {
  let solves = 0; let starts = 0;
  const { ns, calls } = namespace({
    requiredSkills: { items: [], unknown: [], engine: ENG }, canUse: { items: [], unknown: [], skillsIgnored: 0, engine: ENG },
    solve: () => { if (++solves === 1) throw Object.assign(new Error('bucket'), { code: 'rate_limited' }); return { status: 'ok', warnings: [], engine: ENG }; },
    jobStart: () => { starts++; throw Object.assign(new Error('one job at a time'), { code: 'rate_limited' }); },
    jobStatus: { jobId: 'j', engine: ENG }, jobPage: { results: [], cursor: 'c0', engine: ENG }, jobCancel: { jobId: 'j', engine: ENG },
  });
  const c = limitEngine(createEngineClient({ namespace: () => ns }), { sleep: async () => undefined });
  await c.requiredSkills([1]); await c.canUse(ALL_V, [1]);
  assert.equal((await c.solve(SOLVE)).status, 'ok');
  assert.equal(solves, 2);
  await assert.rejects(c.jobStart(SPEC), { code: 'rate_limited' });
  assert.equal(starts, 1);
  await c.jobStatus('j'); await c.jobPage('j', 5, 'c0'); await c.jobCancel('j');
  assert.deepEqual(calls.map((x) => x.method), ['requiredSkills', 'canUse', 'solve', 'solve', 'jobStart', 'jobStatus', 'jobPage', 'jobCancel']);
});

test('1.20.0: implantSets calls the namespace method with no parameters, hands on { sets } and passes implantSlot to searchItems', async () => {
  const set = { id: '838:mid', family: 'Crystal', grade: 'mid', name: 'Mid-grade Crystal', slots: [1], members: [{ typeId: 7, name: 'Mid-grade Crystal Alpha', slot: 1, modelled: true }] };
  const { ns, calls } = namespace({ implantSets: { sets: [set], engine: ENG }, searchItems: { items: [{ typeId: 7, implantSlot: 1 }], engine: ENG } });
  const c = createEngineClient({ namespace: () => ns });
  assert.deepEqual(await c.implantSets(), { sets: [set] });
  assert.deepEqual(calls, [{ method: 'implantSets', params: undefined }]);
  await c.searchItems({ category: 'implant', implantSlot: 1, limit: 20 });
  assert.deepEqual(calls.pop(), { method: 'searchItems', params: { category: 'implant', implantSlot: 1, limit: 20 } });
  await c.searchItems({ subsystemSlot: 'core', fitsHull: 29984, limit: 20 });
  assert.deepEqual(calls.pop(), { method: 'searchItems', params: { subsystemSlot: 'core', fitsHull: 29984, limit: 20 } });
  assert.deepEqual((await c.implantSets()).sets, [set]);
});

test('1.20.0: a host without implantSets answers unavailable and the engine stays ready; an answer without sets is an empty list', async () => {
  const { ns } = namespace({ info: INFO, implantSets: { engine: ENG } });
  const old = { ...ns }; delete old.implantSets;
  const c = createEngineClient({ namespace: () => old });
  await c.info();
  assert.equal(c.state(), 'ready');
  await assert.rejects(c.implantSets(), (e: { code: string; message: string }) => e.code === 'unavailable' && e.message.includes('implantSets'));
  assert.equal(c.state(), 'ready', 'a missing method is not a stopped engine');
  assert.deepEqual(await createEngineClient({ namespace: () => ns }).implantSets(), { sets: [] });
});

test('1.20.0: limitEngine paces implantSets like the other calls', async () => {
  const { ns, calls } = namespace({ implantSets: { sets: [], engine: ENG } });
  const lim = limitEngine(createEngineClient({ namespace: () => ns }));
  assert.deepEqual(await lim.implantSets(), { sets: [] });
  assert.deepEqual(await lim.implantSets('idle'), { sets: [] });
  assert.deepEqual(calls.map((x) => x.method), ['implantSets', 'implantSets']);
});

test('1.21.0: implantBonuses sends { implants }, observes the meta, fills missing lists, and a host without it answers unavailable with the engine ready', async () => {
  const answer = { items: [{ typeId: 7, name: 'X', slot: 1, modelled: true, bonuses: [] }], totals: [], sets: [], unknown: [9], ignored: [], engine: ENG };
  const { ns, calls } = namespace({ info: INFO, implantBonuses: answer });
  const c = createEngineClient({ namespace: () => ns });
  const { engine: _e, ...wire } = answer;
  assert.deepEqual(await c.implantBonuses([7, 9]), wire);
  assert.deepEqual(calls, [{ method: 'implantBonuses', params: { implants: [7, 9] } }]);
  const sparse = namespace({ implantBonuses: { engine: ENG } });
  assert.deepEqual(await createEngineClient({ namespace: () => sparse.ns }).implantBonuses([7]), { items: [], totals: [], sets: [], unknown: [], ignored: [] });
  const old = { ...ns }; delete old.implantBonuses;
  const o = createEngineClient({ namespace: () => old });
  await o.info();
  await assert.rejects(o.implantBonuses([7]), (e: { code: string; message: string }) => e.code === 'unavailable' && e.message.includes('implantBonuses'));
  assert.equal(o.state(), 'ready', 'a missing method is not a stopped engine');
  const bad = namespace({ implantBonuses: () => { throw { code: 'bad_params', message: 'implants: 1 to 10 entries' }; } });
  await assert.rejects(createEngineClient({ namespace: () => bad.ns }).implantBonuses([]), { code: 'bad_params' });
  const lim = limitEngine(createEngineClient({ namespace: () => ns }));
  assert.deepEqual((await lim.implantBonuses([7], 'idle')).unknown, [9]);
});

test('FM-C2: parse maps C0 controls other than tab, LF and CR to a space before the host sees the text (a trailing NUL must import)', async () => {
  const { ns, calls } = namespace({ info: INFO, parse: { fits: [] } });
  const c = createEngineClient({ namespace: () => ns });
  await c.parse('[Rifter, a]\u0000\n\tx\r\ny\u001Fz\u0000');
  assert.deepEqual(calls.pop(), { method: 'parse', params: { text: '[Rifter, a] \n\tx\r\ny z ' } });
});
