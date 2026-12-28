// Skills adapter: ESI /characters/{id}/skills (active_skill_level) and /implants, complete snapshot, page memory only.
// The characters here are invented: ids and levels are test data, nobody's skills.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import { createSkillsAdapter, type SkillSnapshot } from '../src/adapters/skills.js';
import { createFakeEngine } from '../src/engine/fake.js';
import { rejection } from './fakes.js';

const CHAR = 9001;
type Answer = { status: number; body: unknown } | { reject: string };
const skill = (skill_id: number, active_skill_level: number, trained_skill_level = active_skill_level) => ({ skill_id, active_skill_level, trained_skill_level, skillpoints_in_skill: 1 });

/** An esi.get keyed by path: answers[path] is an answer, or a function of the call number. */
function esiFor(answers: Record<string, Answer | ((n: number) => Answer | Promise<Answer>)>) {
  const calls: EsiGetParams[] = [];
  const counts = new Map<string, number>();
  return {
    calls, counts,
    async get(p: EsiGetParams): Promise<EsiResult> {
      calls.push(structuredClone(p));
      const route = p.path.replace(`/characters/${p.characterId}`, '');
      const n = (counts.get(route) ?? 0) + 1; counts.set(route, n);
      const a0 = answers[route];
      const a = typeof a0 === 'function' ? await a0(n) : a0;
      if (!a) throw rejection('not_found');
      if ('reject' in a) throw rejection(a.reject as never);
      return { status: a.status, body: structuredClone(a.body), pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false };
    },
  };
}
async function snapOf(esi: ReturnType<typeof esiFor>): Promise<SkillSnapshot> {
  const r = await createSkillsAdapter({ esi }).read(CHAR);
  assert.equal(r.kind, 'ok');
  return (r as { snapshot: SkillSnapshot }).snapshot;
}
const levelsOf = (s: SkillSnapshot): Array<[number, number]> => (s.input() as { levels: Array<[number, number]> }).levels;
const ok = (skills: unknown[], implants: number[] = []) => ({
  '/skills': { status: 200, body: { skills, total_sp: 1, unallocated_sp: 0 } }, '/implants': { status: 200, body: implants },
}) as Record<string, Answer>;

test('a read asks esi.get for /characters/{id}/skills and /implants of that character, with no query, and nothing else', async () => {
  const esi = esiFor(ok([skill(1, 3)], [10, 11]));
  const a = createSkillsAdapter({ esi });
  const r = await a.read(CHAR);
  assert.equal(r.kind, 'ok');
  assert.deepEqual(esi.calls.map((c) => [c.characterId, c.path, c.query]).sort(), [[CHAR, `/characters/${CHAR}/implants`, undefined], [CHAR, `/characters/${CHAR}/skills`, undefined]]);
});

test('the engine gets the active level; active and trained differ both ways: belowTrained (Alpha) and temporary (expert system)', async () => {
  const esi = esiFor(ok([skill(10, 3, 5), skill(20, 5, 4), skill(30, 4, 4), skill(40, 0, 2), skill(50, 2, 0)]));
  const snap = await snapOf(esi);
  assert.deepEqual([snap.levelOf(10), snap.levelOf(20), snap.levelOf(30), snap.levelOf(40), snap.levelOf(50)], [3, 5, 4, 0, 2], 'active, not trained');
  assert.deepEqual([...snap.belowTrained].sort(), [10, 40]);
  assert.deepEqual([...snap.temporary].sort(), [20, 50]);
  assert.deepEqual(levelsOf(snap), [[10, 3], [20, 5], [30, 4], [50, 2]], 'a skill at active 0 is not a pair');
});

test('a skill ESI does not list is level 0, never V: levelOf and the engine input', async () => {
  for (const listed of [[], [skill(10, 2)]]) {
    const snap = await snapOf(esiFor(ok(listed)));
    for (const id of [1, 99, 3300]) { assert.equal(snap.levelOf(id), 0); assert.notEqual(snap.levelOf(id), 5); }
    const input = snap.input();
    assert.equal(input.kind, 'levels', 'never allV');
  }
  // The engine reads it the same way: an empty list cannot fly a module that needs a skill.
  const engine = createFakeEngine();
  const ac = (await engine.searchItems({ query: '200mm AutoCannon II', limit: 5 })).items[0]!.typeId;
  const small = (await engine.searchItems({ query: 'Small Projectile Turret', limit: 5 })).items[0]!.typeId;
  const empty = await snapOf(esiFor(ok([])));
  assert.equal((await engine.canUse(empty.input(), [ac])).items[0]!.ok, false);
  const gunnery = (await engine.searchItems({ query: 'Gunnery', limit: 5 })).items.find((i) => i.name === 'Gunnery')!.typeId;
  const trained = await snapOf(esiFor(ok([skill(small, 5), skill(gunnery, 1)])));
  assert.equal((await engine.canUse(trained.input(), [ac])).items[0]!.ok, true);
});

test('implants: the active clone\'s type ids, at most 10, each once; input() is a fresh copy', async () => {
  const many = Array.from({ length: 14 }, (_, i) => 100 + i);
  const snap = await snapOf(esiFor(ok([skill(1, 1)], [...many, 100])));
  assert.deepEqual(snap.implants, many.slice(0, 10));
  const a = snap.input(); const b = snap.input();
  assert.deepEqual(a, b);
  assert.notEqual(a, b);
  (a as { implants: number[] }).implants.push(1);
  assert.equal(snap.implants.length, 10);
});

test('every read goes to ESI again (re-read at start, Q13); a read in flight is joined; start() drops what is held and a read that started before it is not kept', async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => { release = r; });
  const esi = esiFor({ ...ok([skill(1, 2)]), '/skills': async (n) => { if (n === 3) await gate; return { status: 200, body: { skills: [skill(1, n)] } }; } });
  const a = createSkillsAdapter({ esi });
  await a.read(CHAR);
  assert.equal(a.get(CHAR)!.levelOf(1), 1);
  await a.read(CHAR);
  assert.equal(a.get(CHAR)!.levelOf(1), 2, 'the second read replaced the first');
  a.start();
  assert.equal(a.get(CHAR), null, 'start() forgets everything');
  const p1 = a.read(CHAR); const p2 = a.read(CHAR);
  assert.equal(p1, p2, 'one read in flight per character');
  a.stop();
  release();
  assert.equal((await p1).kind, 'ok', 'the caller still gets its answer');
  assert.equal(a.get(CHAR), null, 'but a read that ended after stop() is not kept');
});

test('failures: no esi namespace is notAllowed; not_permitted and 403 are reauth; busy statuses retry; a bad body is an error; none of it carries data', async () => {
  assert.deepEqual(await createSkillsAdapter({}).read(CHAR), { kind: 'notAllowed' });
  const reads = async (answers: Record<string, Answer>) => createSkillsAdapter({ esi: esiFor(answers) }).read(CHAR);
  const fine = ok([skill(1, 1)]);
  assert.deepEqual(await reads({ ...fine, '/skills': { reject: 'not_permitted' } }), { kind: 'reauth' });
  assert.deepEqual(await reads({ ...fine, '/implants': { reject: 'not_permitted' } }), { kind: 'reauth' });
  assert.deepEqual(await reads({ ...fine, '/skills': { status: 403, body: { error: 'x' } } }), { kind: 'reauth' });
  assert.deepEqual(await reads({ ...fine, '/skills': { status: 429, body: {} } }), { kind: 'error', status: 429, retry: true });
  assert.deepEqual(await reads({ ...fine, '/skills': { status: 503, body: {} } }), { kind: 'error', status: 503, retry: true });
  assert.deepEqual(await reads({ ...fine, '/skills': { status: 404, body: {} } }), { kind: 'error', status: 404, retry: false });
  assert.deepEqual(await reads({ ...fine, '/skills': { reject: 'timeout' } }), { kind: 'error', status: 0, retry: true });
  assert.deepEqual(await reads({ ...fine, '/skills': { status: 200, body: { nope: 1 } } }), { kind: 'error', status: 200, retry: true });
  assert.deepEqual(await reads({ ...fine, '/implants': { status: 200, body: { nope: 1 } } }), { kind: 'error', status: 200, retry: true });
  const a = createSkillsAdapter({ esi: esiFor({ ...fine, '/skills': { reject: 'not_permitted' } }) });
  await a.read(CHAR);
  assert.equal(a.get(CHAR), null, 'a failed read keeps nothing');
});

test('page memory only: the adapter has no store, storage, log, console or network, and a read writes nowhere', async () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'adapters', 'skills.ts'), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n').replace(/\/\/.*$/gm, '');
  for (const word of ['store', 'Store', 'localStorage', 'sessionStorage', 'indexedDB', 'idb', 'console', 'logs', 'fetch', 'XMLHttpRequest', 'storage', 'database', 'dataapi', 'JSON.stringify']) {
    assert.ok(!code.includes(word), `skills.ts mentions ${word}`);
  }
  assert.deepEqual([...code.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]).sort(), ['../engine/types.js', '@eve-cyno/plugin-api']);
  const seen: string[] = [];
  const saved = { ...console };
  for (const k of ['log', 'info', 'warn', 'error', 'debug'] as const) (console as unknown as Record<string, unknown>)[k] = (...a: unknown[]) => { seen.push(`${k}:${a.join(' ')}`); };
  try {
    const a = createSkillsAdapter({ esi: esiFor(ok([skill(1, 3, 5)], [10])) });
    await a.read(CHAR);
    await createSkillsAdapter({ esi: esiFor({ ...ok([]), '/skills': { reject: 'timeout' } }) }).read(CHAR);
  } finally { Object.assign(console, saved); }
  assert.deepEqual(seen, [], 'nothing is logged');
});

test('engine wait (N12): evaluable() holds until the engine is ready; stopped or absent is engineDown; a character not read is notRead', async () => {
  let state = 'starting'; const fns = new Set<(s: string) => void>();
  const engine = { state: () => state, onState: (fn: (s: string) => void) => { fns.add(fn); return () => { fns.delete(fn); }; } };
  const a = createSkillsAdapter({ esi: esiFor(ok([skill(1, 4)])), engine });
  await a.read(CHAR);
  let settled = false;
  const p = a.evaluable(CHAR).then((r) => { settled = true; return r; });
  await new Promise((r) => setImmediate(r));
  assert.equal(settled, false, 'the engine is still starting');
  state = 'ready'; fns.forEach((f) => f('ready'));
  const r = await p;
  assert.equal(r.kind, 'ready');
  assert.deepEqual(r.kind === 'ready' && r.input, { kind: 'levels', levels: [[1, 4]], implants: [] });
  assert.equal(fns.size, 0, 'the listener is gone');
  assert.deepEqual(await a.evaluable(777), { kind: 'notRead' });
  state = 'starting';
  const q = a.evaluable(CHAR);
  state = 'stopped'; fns.forEach((f) => f('stopped'));
  assert.deepEqual(await q, { kind: 'engineDown' });
  state = 'absent';
  assert.equal(await a.engineReady(), 'down');
  assert.equal(await createSkillsAdapter({ esi: esiFor(ok([])) }).engineReady(), 'ready', 'no engine object: ready');
});
