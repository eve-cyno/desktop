// The character, solver and batch tools. Pure: a fake engine, a fake host store, no app, no host namespaces.
// Negative scans: unshared and unknown character answer the same bytes; no raw level map, no implant type id, no fixture character id, no store id in any result; a result with no data is class public.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFakeEngine, type FakeEngine } from '../src/engine/fake.js';
import { SKILL, typeByName } from '../src/engine/faketypes.js';
import type { EngineClient, EngineFit, SkillInput } from '../src/engine/types.js';
import type { LibraryStore } from '../src/store/types.js';
import { createSessionRefs, type SessionRefs } from '../src/service/refs.js';
import { createShareGate, type ShareGate } from '../src/service/share.js';
import { createScratch, type Scratch } from '../src/service/scratch.js';
import { createCharTools, BUSY_NOTE, type CharTools } from '../src/service/tools-char.js';
import { createReadTools, type ReadTools } from '../src/service/tools-read.js';
import { policyFromArgs } from '../src/service/policy.js';
import { PACK } from '../src/service/pack.js';
import { checkArgs } from '../src/service/args.js';
import type { ToolResult } from '../src/service/types.js';
import { makeHostStore, probe } from './harness.js';
import { CHAR_A, CHAR_B, esiEntry, leaksCharacter, localEntry, resetCounter, type Entry } from './storefixtures.js';

const here = dirname(fileURLToPath(import.meta.url));
const eftText = (n: string): string => readFileSync(join(here, '..', '..', 'test', 'fixtures', 'eft', n), 'utf8');
const NAMES: Record<number, string> = { [CHAR_A.id]: 'Pilot Alpha Label', [CHAR_B.id]: 'Pilot Beta Label' };
const IMPLANT = typeByName('Low-grade Snake Alpha')!.typeId;
const LEVELS: SkillInput = { kind: 'levels', levels: [[SKILL.gunnery, 4], [SKILL.smallProjectile, 3]], base: 'allZero', implants: [IMPLANT] };

interface Env { store: LibraryStore; engine: FakeEngine; refs: SessionRefs; share: ShareGate; scratch: Scratch; tools: CharTools; read: ReadTools; fit: EngineFit; ids: Record<string, string>; requested: number[]; skills: { value: SkillInput } }

async function env(o: { engine?: (e: FakeEngine) => EngineClient; budgetMs?: number; manualJobs?: boolean; extraFits?: number; extraName?: (i: number) => string } = {}): Promise<Env> {
  resetCounter();
  const store = await makeHostStore();
  const fake = createFakeEngine(o.manualJobs ? { manualJobs: true } : {});
  const engine = o.engine ? o.engine(fake) : fake;
  const fit = (await fake.parse(eftText('single-rifter.eft'))).fits[0]!.fit;
  const h = async (f: EngineFit): Promise<string> => (await fake.hash(f)).hash;
  const withFit = async (e: Entry, name: string, hullName: string, hullClass: string): Promise<Entry> => {
    const hash = await h(fit);
    return { ...e, row: { ...e.row, name, hash, hullName, hullClass, hullTypeId: fit.hullTypeId }, body: { ...e.body, name, fit } };
  };
  const a = await withFit(localEntry(), 'Rifter Brawl', 'Rifter', 'Frigate');
  const d = await withFit(esiEntry(CHAR_A.id, 11), 'Alpha In-game', 'Rifter', 'Frigate');
  const e = await withFit(esiEntry(CHAR_B.id, 12), 'Beta In-game', 'Rifter', 'Frigate');
  const extra: Entry[] = [];
  for (let i = 0; i < (o.extraFits ?? 0); i++) extra.push(await withFit(localEntry(), o.extraName?.(i) ?? `Extra Rifter ${i}`, 'Rifter', 'Frigate'));
  await store.put([a, d, e, ...extra]);
  const refs = createSessionRefs();
  const share = createShareGate({ refs, labelOf: (id) => NAMES[id] ?? null });
  const scratch = createScratch({ store });
  const requested: number[] = [];
  const skills = { value: LEVELS };
  const common = {
    engine, store, refs, share, scratch, skillsFor: async (): Promise<SkillInput | null> => skills.value,
    characterByName: (n: string): number | null => (n.trim().toLowerCase() === CHAR_A.name.toLowerCase() ? CHAR_A.id : n.trim().toLowerCase() === CHAR_B.name.toLowerCase() ? CHAR_B.id : null),
    requestShare: (id: number): void => { requested.push(id); },
  };
  const tools = createCharTools({ ...common, ...(o.budgetMs === undefined ? {} : { budgetMs: o.budgetMs }) });
  const read = createReadTools(common);
  return { store, engine: fake, refs, share, scratch, tools, read, fit, requested, skills, ids: { rifter: a.row.id, alpha: d.row.id, beta: e.row.id, ...Object.fromEntries(extra.map((x, i) => [`extra${i}`, x.row.id])) } };
}

const call = (e: Env, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> => e.tools.call(name, args);
const fitRef = (e: Env, key: string): string => e.refs.fitRef(e.ids[key]!);
const charA = (e: Env): string => e.refs.charRef(CHAR_A.id);
const FORBIDDEN = [/esi\//, /char:/, /coll:/, /src:/, /"levels"/, /ownerKey|characterId/];
function assertClean(r: unknown, what: string): void {
  const text = JSON.stringify(r);
  for (const re of FORBIDDEN) assert.ok(!re.test(text), `${what}: ${re} found`);
  assert.deepEqual(leaksCharacter(r), [], `${what}: fixture character`);
  assert.ok(!text.includes(String(IMPLANT)), `${what}: implant type id`);
  assert.ok(!text.includes(`[${SKILL.gunnery},4]`) && !text.includes(`[${SKILL.smallProjectile},3]`), `${what}: level pair`);
  assert.ok(text.length <= 16_000, `${what}: ${text.length} characters`);
}
const dataOf = <T>(r: ToolResult): T => { assert.equal(r.status, 'ok', JSON.stringify(r)); return r.data as T; };

const CHAR_TOOLS = ['character_skill_gaps', 'character_can_fly', 'fit_refit', 'fit_downgrade', 'fit_convert', 'fit_batch_start', 'fit_batch_status', 'fit_batch_page'];

describe('the pack and the tools agree', () => {
  const srcOf = (f: string): string => readFileSync(join(here, '..', '..', 'src', 'service', f), 'utf8');
  const propNames = (schema: unknown, out = new Set<string>()): Set<string> => {
    const sc = schema as { properties?: Record<string, unknown>; items?: unknown };
    for (const [k, v] of Object.entries(sc.properties ?? {})) { out.add(k); propNames(v, out); }
    if (sc.items !== undefined) propNames(sc.items, out);
    return out;
  };
  /** Every arg name the handlers and the policy reader look at: str(a, 'x'), num(a, 'x'), a.x, and the policy's own list. */
  const readNames = (): Set<string> => {
    const out = new Set<string>();
    for (const f of ['tools-read.ts', 'tools-char.ts', 'policy.ts', 'gate.ts']) {
      let text: string;
      try { text = srcOf(f); } catch { continue; }
      for (const m of text.matchAll(/\b(?:str|num)\(\s*\w+\s*,\s*'(\w+)'/g)) out.add(m[1]!);
      for (const m of text.matchAll(/\b(?:a|args)\.(\w+)\b/g)) if (!['length', 'slice', 'map', 'some', 'filter'].includes(m[1]!)) out.add(m[1]!);
      for (const m of text.matchAll(/POLICY_ARGS\s*=\s*\[([^\]]*)\]/g)) for (const n of m[1]!.matchAll(/'(\w+)'/g)) out.add(n[1]!);
    }
    return out;
  };
  test('every arg name a tool reads is in some pack schema, and every schema property is read by some tool', () => {
    const declared = new Set<string>();
    for (const t of PACK.tools) propNames(t.inputSchema, declared);
    const read = readNames();
    const refused = [...read].filter((n) => !declared.has(n));
    const dead = [...declared].filter((n) => !read.has(n));
    assert.deepEqual(refused, [], 'read by a tool, refused by every schema');
    assert.deepEqual(dead, [], 'in a schema, read by no tool');
  });
  test('the solver tools and the batch share one rule vocabulary: tolerance, keepDps, keepEhp, baseline, allowRigChanges', () => {
    for (const n of ['fit_refit', 'fit_downgrade', 'fit_convert', 'fit_batch_start']) {
      const props = propNames(PACK.tools.find((t) => t.name === n)!.inputSchema);
      for (const k of ['tolerance', 'keepDps', 'keepEhp', 'baseline', 'allowRigChanges']) assert.ok(props.has(k), `${n}.${k}`);
      assert.ok(!props.has('keep') && !props.has('atLeast'), `${n}: no dead names`);
    }
    assert.ok(propNames(PACK.tools.find((t) => t.name === 'fit_convert')!.inputSchema).has('allowT2toT1'));
  });
  test('fit_batch_start: kind is convert only, hulls is required', () => {
    const sc = PACK.tools.find((t) => t.name === 'fit_batch_start')!.inputSchema as { required?: string[]; properties: Record<string, { enum?: string[] }> };
    assert.deepEqual(sc.properties.kind!.enum, ['convert']);
    assert.ok(sc.required!.includes('hulls') && sc.required!.includes('kind'));
  });
  test('every tool the file serves is in the pack; an unknown tool is not_found and public', async () => {
    const e = await env();
    assert.deepEqual([...e.tools.names].sort(), [...CHAR_TOOLS].sort());
    for (const n of e.tools.names) assert.ok(PACK.tools.some((t) => t.name === n), n);
    assert.equal(checkArgs(PACK.tools.find((t) => t.name === 'fit_refit')!.inputSchema, { fitRef: 'f_00', characterRef: 'c_00', keepDps: 100, keepEhp: 95, baseline: 'flown', allowRigChanges: true }), null);
    assert.equal(checkArgs(PACK.tools.find((t) => t.name === 'fit_batch_start')!.inputSchema, { kind: 'convert', fitRefs: ['f_00'], hulls: ['Slasher'], characterRef: 'c_00', tolerance: 95, allowRigChanges: true }), null);
    const r = await call(e, 'fit_nothing');
    assert.equal(r.status, 'not_found'); assert.equal(r.class, 'public');
  });
});

describe('character gate (R4, D19)', () => {
  test('unknown name and unshared character give identical bytes in every character tool; no names, no ids', async () => {
    const e = await env();
    const rifter = fitRef(e, 'rifter');
    const args: Record<string, Record<string, unknown>> = {
      character_skill_gaps: { fitRef: rifter }, character_can_fly: {}, fit_refit: { fitRef: rifter }, fit_downgrade: { fitRef: rifter },
      fit_convert: { fitRef: rifter, hull: 'Slasher' }, fit_batch_start: { kind: 'convert', fitRefs: [rifter], hulls: ['Slasher'] },
    };
    for (const [tool, a] of Object.entries(args)) {
      const unknown = await call(e, tool, { ...a, characterRef: 'Nobody Atall' });
      const unshared = await call(e, tool, { ...a, characterRef: CHAR_A.name });
      const sessionRef = await call(e, tool, { ...a, characterRef: charA(e) });
      assert.equal(unknown.status, 'not_shared', tool);
      assert.equal(JSON.stringify(unknown), JSON.stringify(unshared), `${tool}: unknown and unshared differ`);
      assert.equal(JSON.stringify(unknown), JSON.stringify(sessionRef), `${tool}: session ref of an unshared character differs`);
      assert.equal(unknown.class, 'public');
      assert.equal(unknown.notes, 'Share this character in Fit manager first.');
      assertClean(unshared, tool);
    }
    assert.ok(e.requested.length > 0 && e.requested.every((id) => id === CHAR_A.id), 'a real unshared match asks the dock to share; an unknown name does not');
  });
  test('D19 is set by a character call even when the fit ref is bad', async () => {
    const e = await env();
    assert.equal(e.share.needed, false);
    await call(e, 'fit_refit', { fitRef: 'f_ffffffffffffffff', characterRef: 'Nobody Atall' });
    assert.equal(e.share.needed, true);
    const e2 = await env();
    e2.share.share(CHAR_A.id);
    const r = await call(e2, 'fit_refit', { fitRef: 'f_ffffffffffffffff', characterRef: charA(e2) });
    assert.equal(r.status, 'not_found'); assert.equal(r.class, 'public');
    assert.equal(e2.share.needed, true);
  });
  test('a character that is shared but whose skills are gone answers not_found, public', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    const noSkills = createCharTools({ engine: e.engine, store: e.store, refs: e.refs, share: e.share, scratch: e.scratch, skillsFor: async () => null });
    const r = await noSkills.call('character_can_fly', { characterRef: charA(e) });
    assert.equal(r.status, 'not_found'); assert.equal(r.class, 'public');
  });
  test('a fit of an unshared character is not_shared; shared, it works', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    const beta = await call(e, 'fit_refit', { fitRef: fitRef(e, 'beta'), characterRef: charA(e) });
    assert.equal(beta.status, 'not_shared');
    const alpha = await call(e, 'fit_refit', { fitRef: fitRef(e, 'alpha'), characterRef: charA(e) });
    assert.equal(alpha.status, 'ok');
  });
});

describe('character_skill_gaps and character_can_fly', () => {
  test('gaps list missing skills only: name, needs, has; class character; nothing of the skill map', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    const r = await call(e, 'character_skill_gaps', { characterRef: charA(e), fitRef: fitRef(e, 'rifter') });
    assert.equal(r.class, 'character');
    const d = dataOf<{ canFly: boolean; gaps: Array<{ skill: string; needs: number; has: number }> }>(r);
    assert.ok(d.gaps.length > 0);
    for (const g of d.gaps) { assert.equal(typeof g.skill, 'string'); assert.ok(g.needs > g.has, JSON.stringify(g)); }
    assertClean(r, 'gaps');
  });
  test('gaps follow the training list: the prerequisite of a missing skill is listed after it; one of a trained skill is not', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    const gapsOf = async (skills: SkillInput): Promise<string[]> => {
      e.skills.value = skills;
      return dataOf<{ gaps: Array<{ skill: string }> }>(await call(e, 'character_skill_gaps', { characterRef: charA(e), fitRef: fitRef(e, 'rifter') })).gaps.map((g) => g.skill);
    };
    const none = await gapsOf({ kind: 'allZero' });
    assert.ok(none.includes('Small Projectile Turret') && none.includes('Gunnery'), JSON.stringify(none));
    const trained = await gapsOf({ kind: 'levels', levels: [[SKILL.smallProjectile, 5]], base: 'allV' });
    assert.deepEqual(trained, [], 'a trained skill needs no prerequisite check');
    const trainedNoGunnery = await gapsOf({ kind: 'levels', levels: [[SKILL.gunnery, 0]], base: 'allV' });
    assert.deepEqual(trainedNoGunnery, [], 'Small Projectile Turret is held at V; Gunnery 0 is no gap');
  });
  test('gaps: a failing requiredSkills leaves the own missing skills (the tool still answers)', async () => {
    const e = await env({ engine: (f) => ({ ...f, requiredSkills: async () => { throw new Error('engine away'); } }) as EngineClient });
    e.share.share(CHAR_A.id);
    e.skills.value = { kind: 'allZero' };
    const res = await call(e, 'character_skill_gaps', { characterRef: charA(e), fitRef: fitRef(e, 'rifter') });
    const gaps = dataOf<{ gaps: Array<{ skill: string }> }>(res).gaps.map((g) => g.skill);
    assert.ok(gaps.includes('Small Projectile Turret') && !gaps.includes('Gunnery'), JSON.stringify(gaps));
    assert.match(res.notes ?? '', /prerequisite/i, 'the fallback is marked, so the list is not read as complete');
    assert.match(res.notes ?? '', /\(the prerequisites of those skills are not listed\)\.$/, 'the note does not read as if the pilot lacks the prerequisites');
  });
  test('gaps: no note when the prerequisite lookup worked', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    e.skills.value = { kind: 'allZero' };
    const res = await call(e, 'character_skill_gaps', { characterRef: charA(e), fitRef: fitRef(e, 'rifter') });
    assert.equal(res.notes, undefined);
  });
  test('can_fly lists ships by class without levels', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    e.skills.value = { kind: 'allV' };
    const r = await call(e, 'character_can_fly', { characterRef: charA(e), shipClass: 'Frigate' });
    assert.equal(r.class, 'character');
    const d = dataOf<{ total: number; ships: Array<{ ship: string; shipClass: string }> }>(r);
    assert.ok(d.total > 0 && d.ships.every((s) => s.shipClass === 'Frigate'));
    assert.ok(d.ships.some((s) => s.ship === 'Rifter'));
    assertClean(r, 'can_fly');
    const few = dataOf<{ ships: unknown[] }>(await call(e, 'character_can_fly', { characterRef: charA(e), limit: 2 }));
    assert.equal(few.ships.length, 2);
  });
  test('the list follows the skills: all zero lists no more ships than all V', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    e.skills.value = { kind: 'allZero' };
    const zero = dataOf<{ total: number }>(await call(e, 'character_can_fly', { characterRef: charA(e) }));
    e.skills.value = { kind: 'allV' };
    const five = dataOf<{ total: number }>(await call(e, 'character_can_fly', { characterRef: charA(e) }));
    assert.ok(zero.total <= five.total && five.total > 0);
  });
});

describe('solver tools', () => {
  test('refit, downgrade, convert: a scratch draft, characterHeld, class character, nothing in the store changes', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    const before = await probe(e.store).tables();
    const sizeBefore = e.scratch.size();
    const rifter = fitRef(e, 'rifter');
    for (const [tool, extra] of [['fit_refit', {}], ['fit_downgrade', {}], ['fit_convert', { hull: 'Slasher' }]] as const) {
      const r = await call(e, tool, { fitRef: rifter, characterRef: charA(e), ...extra });
      assert.equal(r.class, 'character', tool);
      const d = dataOf<{ status: string; draftId?: string; from: string; changes: unknown[]; baseline: unknown }>(r);
      assert.ok(['ok', 'ok_with_downgrades', 'no_candidate', 'uncertain'].includes(d.status), tool);
      assert.ok(Array.isArray(d.changes) && d.baseline, tool);
      if (d.draftId !== undefined) {
        const draft = e.scratch.get(d.draftId);
        assert.ok(draft, tool);
        assert.equal(draft.characterHeld, true, `${tool}: a draft made under a character's skills is held`);
      }
      assertClean(r, tool);
    }
    assert.ok(e.scratch.size() > sizeBefore);
    assert.deepEqual(await probe(e.store).tables(), before);
  });
  test('a draft made from the draft of a character stays held; draft_create on it is class character', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    const d = dataOf<{ draftId?: string }>(await call(e, 'fit_downgrade', { fitRef: fitRef(e, 'rifter'), characterRef: charA(e) }));
    assert.ok(d.draftId);
    const r = await e.read.call('draft_create', { fitRef: d.draftId, edits: [] });
    assert.equal(r.class, 'character');
  });
  test('names in the result are quoted: the pilot label is untrusted', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    const d = dataOf<{ pilot: { value: string; untrusted: boolean } }>(await call(e, 'fit_refit', { fitRef: fitRef(e, 'rifter'), characterRef: charA(e) }));
    assert.deepEqual(d.pilot, { value: 'Pilot Alpha Label', untrusted: true });
  });
  test('the policy is the fallback when absent and a request when stated; the engine echoes it', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    const seen: Array<{ from: string; gates: number }> = [];
    const spy = await env({ engine: (f) => ({ ...f, solve: async (p, pr) => { seen.push({ from: p.policy.from, gates: p.policy.gates.length }); return f.solve(p, pr); } }) as EngineClient });
    spy.share.share(CHAR_A.id);
    const rifter = fitRef(spy, 'rifter');
    const open = dataOf<{ from: string }>(await call(spy, 'fit_refit', { fitRef: rifter, characterRef: charA(spy) }));
    const stated = dataOf<{ from: string }>(await call(spy, 'fit_refit', { fitRef: rifter, characterRef: charA(spy), tolerance: 95 }));
    assert.equal(open.from, 'fallback'); assert.equal(stated.from, 'request');
    assert.deepEqual(seen, [{ from: 'fallback', gates: 2 }, { from: 'request', gates: 2 }]);
  });
  test('a bad percentage is invalid_args, public; an unknown hull too', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    const rifter = fitRef(e, 'rifter');
    const low = await call(e, 'fit_refit', { fitRef: rifter, characterRef: charA(e), tolerance: 50 });
    assert.equal(low.status, 'invalid_args'); assert.equal(low.class, 'public');
    const hull = await call(e, 'fit_convert', { fitRef: rifter, characterRef: charA(e), hull: 'Nothing Ship' });
    assert.equal(hull.status, 'invalid_args'); assert.equal(hull.class, 'public');
    const none = await call(e, 'fit_convert', { fitRef: rifter, characterRef: charA(e) });
    assert.equal(none.status, 'invalid_args');
  });
  test('a second solve while one runs answers busy with the note of C9, class public', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const e = await env({ engine: (f) => ({ ...f, solve: async (p, pr) => { await gate; return f.solve(p, pr); } }) as EngineClient });
    e.share.share(CHAR_A.id);
    const a = { fitRef: fitRef(e, 'rifter'), characterRef: charA(e) };
    const first = call(e, 'fit_refit', a);
    await new Promise<void>((r) => setImmediate(r));
    const second = await call(e, 'fit_downgrade', a);
    assert.equal(second.status, 'busy'); assert.equal(second.class, 'public');
    assert.equal(second.notes, 'Fit manager is busy with another calculation. Try again when it is done.');
    assert.equal(second.notes, BUSY_NOTE);
    release();
    assert.equal((await first).status, 'ok');
    assert.equal((await call(e, 'fit_downgrade', a)).status, 'ok', 'the slot is free again');
  });
  test('the engine saying rate_limited is busy; unavailable is no_engine', async () => {
    const e = await env({ engine: (f) => ({ ...f, solve: async () => { throw Object.assign(new Error('x'), { code: 'rate_limited' }); } }) as EngineClient });
    e.share.share(CHAR_A.id);
    const r = await call(e, 'fit_refit', { fitRef: fitRef(e, 'rifter'), characterRef: charA(e) });
    assert.equal(r.status, 'busy'); assert.equal(r.class, 'public');
    const f = await env({ engine: (g) => ({ ...g, solve: async () => { throw Object.assign(new Error('x'), { code: 'unavailable' }); } }) as EngineClient });
    f.share.share(CHAR_A.id);
    assert.equal((await call(f, 'fit_refit', { fitRef: fitRef(f, 'rifter'), characterRef: charA(f) })).status, 'no_engine');
  });
  test('a call over the budget answers timeout, public', async () => {
    const e = await env({ budgetMs: 30, engine: (f) => ({ ...f, solve: () => new Promise(() => undefined) }) as EngineClient });
    e.share.share(CHAR_A.id);
    const r = await call(e, 'fit_refit', { fitRef: fitRef(e, 'rifter'), characterRef: charA(e) });
    assert.equal(r.status, 'timeout'); assert.equal(r.class, 'public');
  });
});

describe('drafts follow the share gate; engine failures are generic', () => {
  test('a draft made under a character is unusable once that character is unshared (char tools and read tools)', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    const d = dataOf<{ draftId: string }>(await call(e, 'fit_downgrade', { fitRef: fitRef(e, 'rifter'), characterRef: charA(e) }));
    assert.equal((await e.read.call('fit_get', { fitRef: d.draftId })).status, 'ok');
    e.share.unshare(CHAR_A.id);
    assert.equal((await e.read.call('fit_evaluate', { fitRef: d.draftId })).status, 'not_shared');
    assert.equal((await e.read.call('draft_create', { fitRef: d.draftId, edits: [] })).status, 'not_shared');
    e.share.share(CHAR_A.id);
    assert.equal((await call(e, 'character_skill_gaps', { characterRef: charA(e), fitRef: d.draftId })).status, 'ok');
    e.share.unshare(CHAR_A.id); e.share.share(CHAR_B.id);
    const viaB = await call(e, 'character_skill_gaps', { characterRef: e.refs.charRef(CHAR_B.id), fitRef: d.draftId });
    assert.equal(viaB.status, 'not_shared');
  });
  test('a draft copied from an in-game fit of B is unusable once B is unshared', async () => {
    const e = await env();
    e.share.share(CHAR_B.id);
    const d = dataOf<{ draftId: string }>(await e.read.call('draft_create', { fitRef: fitRef(e, 'beta'), edits: [] }));
    assert.equal((await e.read.call('fit_get', { fitRef: d.draftId })).status, 'ok');
    e.share.unshare(CHAR_B.id);
    assert.equal((await e.read.call('fit_get', { fitRef: d.draftId })).status, 'not_shared');
    assert.equal((await e.read.call('fit_evaluate', { fitRef: d.draftId })).status, 'not_shared');
  });
  test('an engine error with no code is not forwarded raw', async () => {
    const e = await env({ engine: (f) => ({ ...f, solve: async () => { throw new Error('boom esi/90000001/11 token=abc'); } }) as EngineClient });
    e.share.share(CHAR_A.id);
    await assert.rejects(call(e, 'fit_refit', { fitRef: fitRef(e, 'rifter'), characterRef: charA(e) }), (err: Error) => !/esi\/|token|90000001/.test(err.message));
  });
});

describe('policyFromArgs (R19)', () => {
  test('absent gives the fallback of the kind', () => {
    for (const kind of ['refit', 'downgrade', 'convert'] as const) {
      const r = policyFromArgs(kind, {});
      assert.ok(r.ok && r.policy.from === 'fallback', kind);
    }
    const fix = policyFromArgs('refit', {});
    assert.ok(fix.ok); assert.deepEqual(fix.policy.gates, [{ stat: 'dps', atLeast: 98 }, { stat: 'ehp', atLeast: 98 }]);
  });
  test('two tolerances: keep DPS fully, lose at most 5 % EHP (spec 13.2, 24.1)', () => {
    const r = policyFromArgs('refit', { keepDps: 100, keepEhp: 95 });
    assert.ok(r.ok); assert.deepEqual(r.policy, { gates: [{ stat: 'dps', atLeast: 100 }, { stat: 'ehp', atLeast: 95 }], baseline: 'flown', allowT2toT1: true, allowRigChanges: false, from: 'request' });
  });
  test('tolerance covers both stats; keepDps or keepEhp alone gates that stat; a per-stat value wins over tolerance', () => {
    const t = policyFromArgs('downgrade', { tolerance: 92 });
    assert.ok(t.ok); assert.deepEqual(t.policy.gates, [{ stat: 'dps', atLeast: 92 }, { stat: 'ehp', atLeast: 92 }]); assert.equal(t.policy.from, 'request');
    const d = policyFromArgs('convert', { keepDps: 97 });
    assert.ok(d.ok); assert.deepEqual(d.policy.gates, [{ stat: 'dps', atLeast: 97 }]);
    const m = policyFromArgs('refit', { tolerance: 92, keepEhp: 99 });
    assert.ok(m.ok); assert.deepEqual(m.policy.gates, [{ stat: 'dps', atLeast: 92 }, { stat: 'ehp', atLeast: 99 }]);
  });
  test('stating only the baseline or the options keeps the fallback gates and from fallback (SV-14 still shows)', () => {
    const b = policyFromArgs('refit', { baseline: 'designed' });
    assert.ok(b.ok); assert.equal(b.policy.from, 'fallback'); assert.equal(b.policy.baseline, 'designed'); assert.deepEqual(b.policy.gates, [{ stat: 'dps', atLeast: 98 }, { stat: 'ehp', atLeast: 98 }]);
    const r = policyFromArgs('convert', { allowRigChanges: true });
    assert.ok(r.ok); assert.equal(r.policy.from, 'fallback'); assert.equal(r.policy.allowRigChanges, true); assert.deepEqual(r.policy.gates, []);
  });
  test('bad values are refused', () => {
    for (const bad of [{ tolerance: 89 }, { tolerance: 101 }, { keepDps: 'x' }, { keepEhp: 50 }, { keepDps: 100.5 }, { baseline: 'x' }, { allowRigChanges: 1 }]) {
      assert.equal(policyFromArgs('refit', bad as Record<string, unknown>).ok, false, JSON.stringify(bad));
    }
  });
});

describe('batch tools', () => {
  async function started(e: Env, hulls = ['Slasher', 'Merlin']): Promise<string> {
    e.share.share(CHAR_A.id);
    const r = await call(e, 'fit_batch_start', { kind: 'convert', fitRefs: [fitRef(e, 'rifter'), fitRef(e, 'alpha')], hulls, characterRef: charA(e) });
    const d = dataOf<{ jobId: string; pairs: number; fits: number; hulls: number; folder?: string }>(r);
    assert.equal(r.class, 'character');
    assert.match(d.jobId, /^j_[0-9a-f]{16}$/);
    assert.equal(d.pairs, 2 * hulls.length); assert.equal(d.fits, 2); assert.equal(d.hulls, hulls.length);
    assert.equal(d.folder, undefined, 'no results folder: a model batch writes nothing to the library (M14)');
    assertClean(r, 'batch_start');
    return d.jobId;
  }
  test('start, status, page: counts add up, rows carry refs and no ids; the run row is owned', async () => {
    const e = await env();
    const jobId = await started(e);
    const st = await call(e, 'fit_batch_status', { jobId });
    const s = dataOf<{ state: string; total: number; done: number; read: number; withFit: number; noFit: number; uncertain: number }>(st);
    assert.equal(s.state, 'done'); assert.equal(s.total, 4); assert.equal(s.done, 4); assert.equal(s.read, 4);
    assert.equal(s.withFit + s.noFit + s.uncertain, 4);
    assert.equal(st.class, 'character'); assertClean(st, 'batch_status');
    const pg = await call(e, 'fit_batch_page', { jobId });
    const p = dataOf<{ total: number; offset: number; rows: Array<{ fit: { value: string; untrusted: boolean }; ship: string; status: string; draftId?: string }> }>(pg);
    assert.equal(p.total, 4); assert.equal(p.rows.length, 4);
    for (const r of p.rows) { assert.equal(r.fit.untrusted, true); if (r.draftId !== undefined) assert.match(r.draftId, /^d_[0-9a-f]{16}$/, 'a scratch draft token (M14), not a library row ref'); }
    assertClean(pg, 'batch_page');
    // The results of a batch the MODEL started are not library rows. No Local row of source `batch` exists; the drafts are the model's scratch drafts.
    const stored = await e.store.rows({ root: 'local', limit: 100 });
    assert.equal(stored.rows.filter((r) => r.provenance.source === 'batch').length, 0, 'no batch draft was written to the library');
    assert.ok(p.rows.some((r) => r.draftId !== undefined), 'the scratch drafts are there');
    assert.equal((await e.store.folders.list()).length, 0, 'and no results folder');
    assert.equal((await e.store.runs.list()).length, 0, 'the run lives in page memory: no run row, nothing a reloaded page could recover and write drafts from (M14)');
    const one = dataOf<{ rows: unknown[]; offset: number }>(await call(e, 'fit_batch_page', { jobId, offset: 3, limit: 1 }));
    assert.equal(one.rows.length, 1); assert.equal(one.offset, 3);
  });
  test('an unknown job id is not_found; a job of a character whose share ended is not_shared', async () => {
    const e = await env();
    const jobId = await started(e);
    const none = await call(e, 'fit_batch_status', { jobId: 'j_0000000000000000' });
    assert.equal(none.status, 'not_found'); assert.equal(none.class, 'public');
    e.share.unshare(CHAR_A.id);
    const gone = await call(e, 'fit_batch_page', { jobId });
    assert.equal(gone.status, 'not_shared');
    assert.equal(JSON.stringify(gone), JSON.stringify(await call(e, 'fit_refit', { fitRef: 'x', characterRef: 'Nobody Atall' })));
  });
  test('a batch while the engine job is taken answers busy; a running job blocks a second start', async () => {
    const e = await env({ manualJobs: true });
    e.share.share(CHAR_A.id);
    const a = { kind: 'convert', fitRefs: [fitRef(e, 'rifter')], hulls: ['Slasher'], characterRef: charA(e) };
    const first = await call(e, 'fit_batch_start', a);
    assert.equal(first.status, 'ok');
    const second = await call(e, 'fit_batch_start', a);
    assert.equal(second.status, 'busy'); assert.equal(second.class, 'public'); assert.equal(second.notes, BUSY_NOTE);
    const st = dataOf<{ state: string }>(await call(e, 'fit_batch_status', { jobId: dataOf<{ jobId: string }>(first).jobId }));
    assert.ok(st.state === 'queued' || st.state === 'running');
  });
  test('ten batches in a row all start: a finished job frees its place', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    for (let i = 0; i < 10; i++) {
      const r = await call(e, 'fit_batch_start', { kind: 'convert', fitRefs: [fitRef(e, 'rifter')], hulls: ['Slasher'], characterRef: charA(e) });
      assert.equal(r.status, 'ok', `batch ${i}: ${JSON.stringify(r)}`);
    }
  });
  test('a start that times out registers no job and leaves nothing running: the engine job is cancelled and the run closed', async () => {
    const cancels: string[] = [];
    const e = await env({ budgetMs: 30, engine: (f) => ({ ...f, jobStart: async (s) => { await new Promise((r) => setTimeout(r, 120)); return f.jobStart(s); }, jobCancel: async (id) => { cancels.push(id); return f.jobCancel(id); } }) as EngineClient });
    e.share.share(CHAR_A.id);
    const r = await call(e, 'fit_batch_start', { kind: 'convert', fitRefs: [fitRef(e, 'rifter')], hulls: ['Slasher'], characterRef: charA(e) });
    assert.equal(r.status, 'timeout');
    await new Promise((res) => setTimeout(res, 300));
    assert.equal(cancels.length, 1, 'the job nobody was told of is cancelled');
    assert.ok((await e.store.runs.list()).every((x) => x.closed === true));
  });
  test('the batch carries the rule: with none stated it is the fallback (SV-14), with tolerance it gates both stats; the run row records from', async () => {
    const specs: Array<{ policy: { from: string; gates: Array<{ stat: string; atLeast: number }> } }> = [];
    const e = await env({ engine: (f) => ({ ...f, jobStart: async (s) => { specs.push(s as never); return f.jobStart(s); } }) as EngineClient });
    e.share.share(CHAR_A.id);
    const base = { kind: 'convert', fitRefs: [fitRef(e, 'rifter')], hulls: ['Slasher'], characterRef: charA(e) };
    await call(e, 'fit_batch_start', base);
    await call(e, 'fit_batch_start', { ...base, keepDps: 100, keepEhp: 95 });
    assert.equal(specs[0]!.policy.from, 'fallback'); assert.deepEqual(specs[0]!.policy.gates, []);
    assert.equal(specs[1]!.policy.from, 'request');
    assert.deepEqual(specs[1]!.policy.gates, [{ stat: 'dps', atLeast: 100 }, { stat: 'ehp', atLeast: 95 }]);
    assert.equal((await e.store.runs.list()).length, 0, 'no run row for a model batch (M14); the rule is in the job spec above');
  });
  test('a page holds at most 40 rows and about 6,000 characters; paging by offset reaches every row', async () => {
    const e = await env({ extraFits: 4 });
    e.share.share(CHAR_A.id);
    const hullNames = (await e.engine.searchItems({ category: 'ship', limit: 200 })).items.filter((i) => i.hullSlots === undefined || i.hullSlots > 0).map((i) => i.name).slice(0, 14);
    const fits = ['rifter', 'alpha', 'extra0', 'extra1'].map((k) => fitRef(e, k));
    const r = await call(e, 'fit_batch_start', { kind: 'convert', fitRefs: fits, hulls: hullNames, characterRef: charA(e) });
    const jobId = dataOf<{ jobId: string; pairs: number }>(r).jobId;
    const total = fits.length * hullNames.length;
    assert.ok(total > 40);
    let offset = 0; let seen = 0; let sawCut = false;
    for (let guard = 0; guard < 30 && offset < total; guard++) {
      const pg = await call(e, 'fit_batch_page', { jobId, offset, limit: 40 });
      const p = dataOf<{ total: number; rows: unknown[] }>(pg);
      assert.ok(p.rows.length >= 1 && p.rows.length <= 40);
      assert.ok(JSON.stringify(pg).length <= 6_200, `${JSON.stringify(pg).length}`);
      if (pg.truncated) sawCut = true;
      assert.equal(p.total, total);
      offset += p.rows.length; seen += p.rows.length;
    }
    assert.equal(seen, total);
    assert.ok(sawCut, 'the 40-row cap or the character cut ran');
    const five = dataOf<{ rows: unknown[] }>(await call(e, 'fit_batch_page', { jobId, limit: 5 }));
    assert.equal(five.rows.length, 5);
  });
  test('a draft ref in the fit list is refused by name', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    const r = await call(e, 'fit_batch_start', { kind: 'convert', fitRefs: [fitRef(e, 'rifter'), 'd_0000000000000000'], hulls: ['Slasher'], characterRef: charA(e) });
    assert.equal(r.status, 'invalid_args'); assert.match(r.notes ?? '', /draft/i);
  });
  test('bad arguments: no hulls, a draft ref, a fit of an unshared character, refit kind', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    const base = { kind: 'convert', fitRefs: [fitRef(e, 'rifter')], hulls: ['Slasher'], characterRef: charA(e) };
    assert.equal((await call(e, 'fit_batch_start', { ...base, hulls: [] })).status, 'invalid_args');
    assert.equal((await call(e, 'fit_batch_start', { ...base, hulls: ['Nothing Ship'] })).status, 'invalid_args');
    assert.equal((await call(e, 'fit_batch_start', { ...base, fitRefs: [fitRef(e, 'beta')] })).status, 'not_shared');
    assert.equal((await call(e, 'fit_batch_start', { ...base, fitRefs: ['d_0000000000000000'] })).status, 'invalid_args');
    assert.equal((await call(e, 'fit_batch_start', { ...base, kind: 'refit' })).status, 'invalid_args');
    assert.equal((await e.store.runs.list()).length, 0, 'a refused start writes nothing');
  });
  test('M14: a scratch draft of a model batch is held by the pilot and the holders of the source fit, with the source fit as its base', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    const jobId = dataOf<{ jobId: string }>(await call(e, 'fit_batch_start', { kind: 'convert', fitRefs: [fitRef(e, 'beta')], hulls: ['Slasher'], characterRef: charA(e) })).jobId;
    const p = dataOf<{ rows: Array<{ draftId?: string }> }>(await call(e, 'fit_batch_page', { jobId }));
    assert.equal(p.rows.length, 1); assert.ok(p.rows[0]!.draftId, 'the Slasher conversion has a fit');
    const d = e.scratch.get(p.rows[0]!.draftId!)!;
    assert.deepEqual(d.heldBy, [CHAR_A.id, CHAR_B.id], 'the pilot the batch ran under and the owner of the in-game source fit');
    assert.equal(d.characterHeld, true);
    const src = (await e.store.rowsByIds([e.ids.beta!]))[0]!;
    assert.deepEqual(d.base, { libraryId: e.ids.beta, hash: src.hash, name: 'Beta In-game' });
    e.share.unshare(CHAR_B.id);
    assert.equal((await e.read.call('fit_get', { fitRef: p.rows[0]!.draftId! })).status, 'not_shared', 'a use of the draft needs every holder shared');
  });
  test('M14: a row of a source fit whose holder is no longer shared is left out of a page and counted; it gets no scratch draft', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    const jobId = dataOf<{ jobId: string }>(await call(e, 'fit_batch_start', { kind: 'convert', fitRefs: [fitRef(e, 'rifter'), fitRef(e, 'beta')], hulls: ['Slasher', 'Merlin'], characterRef: charA(e) })).jobId;
    e.share.unshare(CHAR_B.id);                                                   // the pilot stays shared; the owner of one source fit does not
    const before = e.scratch.size();
    const pg = await call(e, 'fit_batch_page', { jobId });
    const p = dataOf<{ total: number; rows: Array<{ fit: { value: string }; draftId?: string }>; withheld?: number }>(pg);
    assert.equal(p.total, 4);
    assert.deepEqual(p.rows.map((r) => r.fit.value), ['Rifter Brawl', 'Rifter Brawl']);
    assert.equal(p.withheld, 2, 'the caller learns that rows were left out');
    assert.match(pg.notes ?? '', /withheld/);
    assert.ok(!JSON.stringify(pg).includes('Beta In-game'), 'no name of a withheld fit');
    for (const r of p.rows) if (r.draftId !== undefined) assert.deepEqual(e.scratch.get(r.draftId)!.heldBy, [CHAR_A.id]);
    assert.equal(e.scratch.size() - before, p.rows.filter((r) => r.draftId !== undefined).length, 'no scratch draft is made for a withheld row');
    e.share.share(CHAR_B.id);
    const again = dataOf<{ rows: unknown[]; withheld?: number }>(await call(e, 'fit_batch_page', { jobId }));
    assert.equal(again.rows.length, 4); assert.equal(again.withheld, undefined, 'shared again: every row is listed');
  });
  test('a page makes one scratch draft per listed row, none for a row the 6,000-character cut leaves out, and none twice', async () => {
    const e = await env({ extraFits: 30, extraName: (i) => `${'X'.repeat(110)} ${i}` });
    e.share.share(CHAR_A.id);
    const fits = Array.from({ length: 30 }, (_, i) => fitRef(e, `extra${i}`));
    const jobId = dataOf<{ jobId: string }>(await call(e, 'fit_batch_start', { kind: 'convert', fitRefs: fits, hulls: ['Slasher'], characterRef: charA(e) })).jobId;
    const before = e.scratch.size();
    const pg = await call(e, 'fit_batch_page', { jobId });
    const p = dataOf<{ rows: Array<{ draftId?: string }> }>(pg);
    assert.equal(pg.truncated, true); assert.ok(p.rows.length < 30, `the character cut ran: ${p.rows.length} rows`);
    assert.ok(p.rows.every((r) => r.draftId !== undefined), 'every Slasher conversion has a fit');
    assert.equal(e.scratch.size() - before, p.rows.length, 'a row the cut leaves out leaves no scratch draft');
    const next = dataOf<{ rows: Array<{ draftId?: string }> }>(await call(e, 'fit_batch_page', { jobId, offset: p.rows.length }));
    assert.equal(e.scratch.size() - before, p.rows.length + next.rows.length);
    const again = dataOf<{ rows: Array<{ draftId?: string }> }>(await call(e, 'fit_batch_page', { jobId }));
    assert.deepEqual(again.rows.map((r) => r.draftId), p.rows.map((r) => r.draftId), 'a row read again keeps its draft');
    assert.equal(e.scratch.size() - before, p.rows.length + next.rows.length, 'and makes no second one');
  });
});

describe('no console output', () => {
  test('the service files never call console', () => {
    for (const f of ['tools-char.ts', 'policy.ts']) assert.ok(!/console\./.test(readFileSync(join(here, '..', '..', 'src', 'service', f), 'utf8')), f);
  });
});

describe('SV-14 origin of a draft (L7 DK-3)', () => {
  /** The fake engine finds no candidate under a gate; this one answers a stated rule with a fit (the input fit), so the draft path of a request is reachable. */
  const gated = (f: FakeEngine): EngineClient => ({ ...f, solve: async (p, pr) => { const r = await f.solve(p, pr); return p.policy.from === 'request' ? { ...r, status: 'ok', fit: p.fit } : r; } }) as EngineClient;
  test('a solver draft made under the fallback rule records it; an edit of the draft (draft_create) does not copy it', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    const rifter = fitRef(e, 'rifter');
    let checked = 0;
    for (const [tool, kind] of [['fit_refit', 'refit'], ['fit_downgrade', 'downgrade']] as const) {
      const d = dataOf<{ draftId?: string }>(await call(e, tool, { fitRef: rifter, characterRef: charA(e) }));
      if (d.draftId === undefined) continue;                                      // the fake engine finds no candidate for a refit of this fit
      const draft = e.scratch.get(d.draftId)!;
      assert.equal(draft.policy?.from, 'fallback', tool); assert.equal(draft.policy?.kind, kind, tool); assert.ok(['flown', 'designed'].includes(draft.policy!.baseline), tool);
      const edited = dataOf<{ draftId: string }>(await e.read.call('draft_create', { fitRef: d.draftId, edits: [] }));
      assert.equal(e.scratch.get(edited.draftId)!.policy, undefined, `${tool}: an edit is the model's own work, not the solver's`);
      checked++;
    }
    assert.ok(checked >= 1, 'at least the downgrade made a draft');
  });
  test('a rule the model stated leaves no policy, and a policy in the tool arguments is not read', async () => {
    const e = await env({ engine: gated });
    e.share.share(CHAR_A.id);
    const rifter = fitRef(e, 'rifter');
    const stated = dataOf<{ draftId?: string }>(await call(e, 'fit_downgrade', { fitRef: rifter, characterRef: charA(e), tolerance: 95 }));
    assert.ok(stated.draftId, 'a draft was made');
    assert.equal(e.scratch.get(stated.draftId!)!.policy, undefined, 'a rule that was asked for is not the fallback');
    const sneaky = dataOf<{ draftId?: string }>(await call(e, 'fit_downgrade', { fitRef: rifter, characterRef: charA(e), tolerance: 95, policy: { from: 'fallback', kind: 'refit', baseline: 'flown' } }));
    assert.ok(sneaky.draftId);
    assert.equal(e.scratch.get(sneaky.draftId!)!.policy, undefined);
  });
  test('a scratch draft of a model batch records the fallback rule of its run (SV-14); a stated rule records none', async () => {
    const e = await env({ engine: (f) => ({ ...f, jobStart: (s) => f.jobStart({ ...s, policy: { ...s.policy, gates: [] } }) }) as EngineClient });   // no gate: the stated rule finds a fit too
    e.share.share(CHAR_A.id);
    const firstDraft = async (args: Record<string, unknown>): Promise<string> => {
      const jobId = dataOf<{ jobId: string }>(await call(e, 'fit_batch_start', { kind: 'convert', fitRefs: [fitRef(e, 'rifter')], hulls: ['Slasher'], characterRef: charA(e), ...args })).jobId;
      const d = dataOf<{ rows: Array<{ draftId?: string }> }>(await call(e, 'fit_batch_page', { jobId })).rows[0]?.draftId;
      assert.ok(d, 'a draft was made');
      return d;
    };
    assert.deepEqual(e.scratch.get(await firstDraft({ baseline: 'designed' }))!.policy, { from: 'fallback', kind: 'convert', baseline: 'designed' });
    assert.deepEqual(e.scratch.get(await firstDraft({}))!.policy, { from: 'fallback', kind: 'convert', baseline: 'flown' });
    assert.equal(e.scratch.get(await firstDraft({ tolerance: 95 }))!.policy, undefined, 'a rule that was asked for is not the fallback');
    assert.equal(e.scratch.get(await firstDraft({ tolerance: 95, policy: { from: 'fallback', kind: 'refit', baseline: 'flown' } }))!.policy, undefined, 'a policy in the arguments is not read');
  });
});
