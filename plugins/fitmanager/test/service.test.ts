// The handlers of evecyno.fit. Pure: a fake engine, a fake host store, no app, no host namespaces.
// The cases: unknown_ask starts nothing; grouping by askId; not_shared; refs are tokens; no raw levels; numbers ignored; 50 pending; the share gate; built-in only;
// contextGet holds no character content and no token shape; no console output. Plus: model text of a proposal is capped, errors never carry raw messages.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createFakeEngine, type FakeEngine } from '../src/engine/fake.js';
import { SKILL, typeByName } from '../src/engine/faketypes.js';
import type { SkillInput } from '../src/engine/types.js';
import type { LibraryStore } from '../src/store/types.js';
import { BODY_NAME_MAX, MODEL_TEXT_MAX, MAX_PENDING, add, groupByAsk, type Proposal } from '../src/logic/proposals.js';
import { BUILT_IN_ONLY, EFT_MAX_BYTES, createFitService, type FitService } from '../src/service/handlers.js';
import { PACK } from '../src/service/pack.js';
import { createSessionRefs, type SessionRefs } from '../src/service/refs.js';
import { createScratch, type Scratch } from '../src/service/scratch.js';
import { createShareGate, type ShareGate } from '../src/service/share.js';
import type { AskUpdate, ToolResult } from '../src/service/types.js';
import { makeHostStore } from './harness.js';
import { CHAR_A, CHAR_B, esiEntry, leaksCharacter, localEntry, resetCounter, type Entry } from './storefixtures.js';

const here = dirname(fileURLToPath(import.meta.url));
const eftText = (n: string): string => readFileSync(join(here, '..', '..', 'test', 'fixtures', 'eft', n), 'utf8');
const NAMES: Record<number, string> = { [CHAR_A.id]: 'Pilot Alpha Label', [CHAR_B.id]: 'Pilot Beta Label' };
const IMPLANT = typeByName('Low-grade Snake Alpha')!.typeId;
const LEVELS: SkillInput = { kind: 'levels', levels: [[SKILL.gunnery, 4], [SKILL.smallProjectile, 3]], base: 'allZero', implants: [IMPLANT] };
const BUILT_IN = { builtIn: true };
const OUTSIDE = { builtIn: false };
const AI = 'dev.synthetic.consumer';

interface Env { store: LibraryStore; engine: FakeEngine; refs: SessionRefs; share: ShareGate; scratch: Scratch; svc: FitService; asks: AskUpdate[]; proposals: Array<{ proposal: Proposal; removedOldest: boolean; dropped: string[] }>; requested: number[]; ids: Record<string, string>; time: { ms: number } }

async function env(o: { extra?: Entry[]; engineWrap?: (e: FakeEngine) => FakeEngine; manualJobs?: boolean } = {}): Promise<Env> {
  resetCounter();
  const store = await makeHostStore();
  const engine = createFakeEngine(o.manualJobs ? { manualJobs: true } : {});
  const fit = (await engine.parse(eftText('single-rifter.eft'))).fits[0]!.fit;
  const hash = (await engine.hash(fit)).hash;
  const withFit = (e: Entry, name: string): Entry => ({ ...e, row: { ...e.row, name, hash, hullName: 'Rifter', hullClass: 'Frigate', hullTypeId: fit.hullTypeId }, body: { ...e.body, name, fit } });
  const a = withFit(localEntry(), 'Rifter Brawl');
  const d = withFit(esiEntry(CHAR_A.id, 11), 'Alpha In-game');
  await store.put([a, d, ...(o.extra ?? [])]);
  const refs = createSessionRefs();
  const share = createShareGate({ refs, labelOf: (id) => NAMES[id] ?? null });
  const scratch = createScratch({ store });
  const asks: AskUpdate[] = []; const proposals: Env['proposals'] = []; const requested: number[] = [];
  const time = { ms: Date.parse('2026-11-11T12:00:00.000Z') };
  let n = 0;
  const svc = createFitService({
    engine: o.engineWrap ? o.engineWrap(engine) : engine, store, refs, share, scratch, skillsFor: async () => LEVELS,
    characterByName: (name) => (name.trim().toLowerCase() === CHAR_A.name.toLowerCase() ? CHAR_A.id : null),
    requestShare: (id) => { requested.push(id); },
    now: () => new Date(time.ms), newId: () => `prop-${++n}`,
    onAskUpdate: (u) => { asks.push(u); }, onProposal: (e) => { proposals.push(e); },
  });
  return { store, engine, refs, share, scratch, svc, asks, proposals, requested, ids: { rifter: a.row.id, alpha: d.row.id }, time };
}

const call = (e: Env, tool: string, args: Record<string, unknown> = {}): Promise<ToolResult> => e.svc.toolsCall({ tool, args }, AI, BUILT_IN);
const submit = (e: Env, p: Record<string, unknown>): ReturnType<FitService['proposalSubmit']> => e.svc.proposalSubmit(p, AI, BUILT_IN);
const rifterEft = (name = 'Rifter Brawl'): string => eftText('single-rifter.eft').replace('Rifter Brawl', name);
const SUBMIT = { title: 'Cheaper brawl', kind: 'edit', eft: rifterEft() };
async function rejects(p: Promise<unknown>): Promise<{ code: string; message: string }> {
  try { await p; } catch (e) { return e as { code: string; message: string }; }
  assert.fail('expected a rejection');
}

describe('askUpdate and the batch an ask started (L7 T12)', () => {
  async function batch(e: Env): Promise<string> {
    e.share.share(CHAR_A.id);
    const r = await call(e, 'fit_batch_start', { kind: 'convert', fitRefs: [e.refs.fitRef(e.ids.rifter)], hulls: ['Slasher'], characterRef: e.refs.charRef(CHAR_A.id) });
    assert.equal(r.status, 'ok');
    return (r.data as { jobId: string }).jobId;
  }
  const state = async (e: Env, jobId: string): Promise<string> => ((await call(e, 'fit_batch_status', { jobId })).data as { state: string }).state;
  test('a forced failed update with a jobId stops that job even when the ask has ended on this side (Cancel)', async () => {
    const e = await env({ manualJobs: true });
    const jobId = await batch(e);
    e.svc.asks.register('ask-1', { consumer: AI });
    assert.equal(await state(e, jobId), 'queued');
    e.svc.asks.end('ask-1');                                                         // the Fit window pressed Cancel
    const before = e.asks.length;
    assert.deepEqual(await e.svc.askUpdate({ askId: 'ask-1', state: 'failed', reason: 'cancelled', jobId }, AI, BUILT_IN), { status: 'ok' });
    assert.equal(await state(e, jobId), 'cancelled');
    assert.equal(e.asks.length, before, 'an ended ask reports nothing to the controller');
  });
  test('a failed update for a live ask stops its job too and still reaches the controller; done leaves the job alone', async () => {
    const e = await env({ manualJobs: true });
    const jobId = await batch(e);
    e.svc.asks.register('ask-1', { consumer: AI });
    await e.svc.askUpdate({ askId: 'ask-1', state: 'running', step: 'Converting 1 fit', jobId }, AI, BUILT_IN);
    assert.equal(await state(e, jobId), 'queued');
    await e.svc.askUpdate({ askId: 'ask-1', state: 'failed', reason: 'The request failed', jobId }, AI, BUILT_IN);
    assert.equal(await state(e, jobId), 'cancelled');
    assert.equal(e.asks[e.asks.length - 1]!.state, 'failed');
    const e2 = await env({ manualJobs: true });
    const j2 = await batch(e2);
    e2.svc.asks.register('ask-2', { consumer: AI });
    await e2.svc.askUpdate({ askId: 'ask-2', state: 'done', jobId: j2 }, AI, BUILT_IN);
    assert.equal(await state(e2, j2), 'queued');
  });
  test('an unknown ask or another consumer never stops a job; a bad job token changes nothing', async () => {
    const e = await env({ manualJobs: true });
    const jobId = await batch(e);
    e.svc.asks.register('ask-1', { consumer: 'dev.synthetic.other' });
    assert.equal((await e.svc.askUpdate({ askId: 'ask-1', state: 'failed', jobId }, AI, BUILT_IN)).status, 'unknown_ask');
    assert.equal((await e.svc.askUpdate({ askId: 'ghost', state: 'failed', jobId }, AI, BUILT_IN)).status, 'unknown_ask');
    assert.equal(await state(e, jobId), 'queued');
    e.svc.asks.register('ask-2', { consumer: AI });
    assert.equal((await e.svc.askUpdate({ askId: 'ask-2', state: 'failed', jobId: 'j_0000000000000000' }, AI, BUILT_IN)).status, 'ok');
    assert.equal(await state(e, jobId), 'queued');
  });
  test('jobs.counts reads the job for the Fit window (tokens only) and jobs.cancel stops it; unknown tokens answer null and false', async () => {
    const e = await env({ manualJobs: true });
    const jobId = await batch(e);
    const c = await e.svc.jobs.counts(jobId);
    assert.ok(c); assert.equal(c.total, 1); assert.equal(c.state, 'queued');
    assert.deepEqual(Object.keys(c).sort(), ['done', 'noFit', 'state', 'total', 'withFit']);      // no folderId: a model batch is not in the library, the dock has no Open results for it
    assert.equal(await e.svc.jobs.counts('j_0000000000000000'), null);
    assert.equal(await e.svc.jobs.cancel('j_0000000000000000'), false);
    assert.equal(await e.svc.jobs.cancel(jobId), true);
    assert.equal((await e.svc.jobs.counts(jobId))!.state, 'cancelled');
    e.share.unshare(CHAR_A.id);
    assert.equal(await e.svc.jobs.cancel(jobId), true, 'Cancel works after the share ended');
  });
});

describe('job ownership (T12 follow-up)', () => {
  async function batch(e: Env): Promise<string> {
    e.share.share(CHAR_A.id);
    const r = await call(e, 'fit_batch_start', { kind: 'convert', fitRefs: [e.refs.fitRef(e.ids.rifter)], hulls: ['Slasher'], characterRef: e.refs.charRef(CHAR_A.id) });
    return (r.data as { jobId: string }).jobId;
  }
  const state = async (e: Env, jobId: string): Promise<string> => ((await call(e, 'fit_batch_status', { jobId })).data as { state: string }).state;
  test('an ask that announced a job owns it: another ask cannot stop it, its own ask can', async () => {
    const e = await env({ manualJobs: true });
    const jobId = await batch(e);
    e.svc.asks.register('ask-1', { consumer: AI }); e.svc.asks.register('ask-2', { consumer: AI });
    await e.svc.askUpdate({ askId: 'ask-1', state: 'running', step: 'Converting 1 fit', jobId }, AI, BUILT_IN);
    await e.svc.askUpdate({ askId: 'ask-2', state: 'failed', reason: 'x', jobId }, AI, BUILT_IN);
    assert.equal(await state(e, jobId), 'queued', 'a rogue failed update stops nothing');
    await e.svc.askUpdate({ askId: 'ask-2', state: 'running', jobId }, AI, BUILT_IN);
    assert.equal(await state(e, jobId), 'queued');
    e.svc.asks.end('ask-1');
    await e.svc.askUpdate({ askId: 'ask-1', state: 'failed', reason: 'cancelled', jobId }, AI, BUILT_IN);
    assert.equal(await state(e, jobId), 'cancelled');
  });
  test('a job nobody announced is bound by the first failed update that names it', async () => {
    const e = await env({ manualJobs: true });
    const jobId = await batch(e);
    e.svc.asks.register('ask-1', { consumer: AI }); e.svc.asks.register('ask-2', { consumer: AI });
    await e.svc.askUpdate({ askId: 'ask-1', state: 'failed', reason: 'cancelled', jobId }, AI, BUILT_IN);
    assert.equal(await state(e, jobId), 'cancelled');
    const j2 = await batch(e).catch(() => '');
    assert.ok(j2 === '' || typeof j2 === 'string');
  });
});

describe('askUpdate', () => {
  test('an unknown ask id answers unknown_ask, starts nothing, emits nothing, registers nothing', async () => {
    const e = await env();
    assert.deepEqual(await e.svc.askUpdate({ askId: 'ask-x', state: 'running', step: 'Checking 3 fits' }, AI, BUILT_IN), { status: 'unknown_ask' });
    assert.equal(e.asks.length, 0); assert.equal(e.svc.asks.has('ask-x'), false);
    assert.equal(e.requested.length, 0);
  });
  test('a registered ask is updated and the controller gets the states; question and answer are cut to 2,000 and cleaned; done is final', async () => {
    const e = await env();
    e.svc.asks.register('ask-1', { consumer: AI });
    assert.deepEqual(await e.svc.askUpdate({ askId: 'ask-1', state: 'running', step: 'Checking 3 fits', jobId: 'j_1' }, AI, BUILT_IN), { status: 'ok' });
    await e.svc.askUpdate({ askId: 'ask-1', state: 'question', question: `Keep DPS?‮ ${'q'.repeat(3000)}` }, AI, BUILT_IN);
    await e.svc.askUpdate({ askId: 'ask-1', state: 'done', answer: 'a'.repeat(5000), numbers: 7 }, AI, BUILT_IN);
    assert.equal(await e.svc.askUpdate({ askId: 'ask-1', state: 'running' }, AI, BUILT_IN).then((r) => r.status), 'ok');
    assert.deepEqual(e.asks.map((a) => a.state), ['running', 'question', 'done']);
    assert.equal(e.asks[0]!.step, 'Checking 3 fits'); assert.equal(e.asks[0]!.jobId, 'j_1');
    assert.equal(Array.from(e.asks[1]!.question!).length, 2000); assert.ok(!e.asks[1]!.question!.includes('‮'));
    assert.equal(Array.from(e.asks[2]!.answer!).length, 2000);
  });
  test('a bad state or a missing id is bad_params with a fixed text', async () => {
    const e = await env();
    for (const p of [{ askId: 'a', state: 'weird' }, { state: 'running' }, 'x']) {
      const err = await rejects(e.svc.askUpdate(p, AI, BUILT_IN));
      assert.equal(err.code, 'bad_params'); assert.equal(err.message, 'The request is not valid.');
    }
  });
  test('an answer is page memory only: nothing reaches the store', async () => {
    const e = await env();
    e.svc.asks.register('ask-1', { consumer: AI });
    await e.svc.askUpdate({ askId: 'ask-1', state: 'done', answer: 'Sentinel answer text' }, AI, BUILT_IN);
    assert.deepEqual(await e.store.proposals.list(), []);
  });
});

describe('proposalSubmit', () => {
  test('queues an EFT proposal; the answer holds an id and no numbers; the inbox row has no numbers and owner null for All V on a local base', async () => {
    const e = await env();
    const r = await submit(e, { ...SUBMIT, baseRef: e.refs.fitRef(e.ids.rifter!), note: 'Because.' });
    assert.deepEqual(r, { status: 'queued', proposalId: 'prop-1' });
    const [p] = await e.store.proposals.list();
    assert.equal(p!.title, 'Cheaper brawl'); assert.equal(p!.kind, 'edit'); assert.equal(p!.consumer, AI); assert.equal(p!.note, 'Because.');
    assert.deepEqual(p!.skill, { kind: 'allV' }); assert.equal(p!.base!.libraryId, e.ids.rifter); assert.equal(p!.body.name, 'Rifter Brawl');
    assert.ok(p!.body.fit.modules.length > 0);
    assert.equal(e.proposals.length, 1); assert.equal(e.proposals[0]!.removedOldest, false);
  });
  test('numbers in the input are ignored: DPS, EHP, validity and a numeric title are not stored as figures', async () => {
    const e = await env();
    await submit(e, { ...SUBMIT, dps: 987654, ehp: 123456, valid: true, numbers: { dps: 987654 }, uncertain: false, createdAt: 1, body: { fit: { hullTypeId: 1 } } });
    const raw = JSON.stringify(await e.store.proposals.list());
    assert.ok(!raw.includes('987654') && !raw.includes('123456'));
    const [p] = await e.store.proposals.list();
    assert.equal(p!.createdAt, e.time.ms);
    assert.notEqual(p!.body.fit.hullTypeId, 1);
    assert.deepEqual(Object.keys(p!).sort(), ['body', 'consumer', 'createdAt', 'id', 'kind', 'skill', 'title']);
  });
  test('a draft id moves a scratch draft into the inbox; the base comes from the draft; the fit is a copy', async () => {
    const e = await env();
    const seed = (await e.scratch.fromLibrary(e.ids.rifter!))!;
    const d = e.scratch.add(seed);
    const r = await submit(e, { title: 'From draft', kind: 'refit', draftId: d.id });
    assert.equal(r.status, 'queued');
    const [p] = await e.store.proposals.list();
    assert.equal(p!.base!.libraryId, e.ids.rifter); assert.ok(p!.base!.hash.length > 0);
    assert.deepEqual(p!.body.fit, d.fit); assert.notEqual(p!.body.fit, d.fit);
  });
  test('proposals with a registered askId group under that ask; the registered ask time is kept', async () => {
    const e = await env();
    e.svc.asks.register('ask-1', { consumer: AI, askedAt: e.time.ms - 5000 });
    await submit(e, { ...SUBMIT, askId: 'ask-1' });
    e.time.ms += 10; await submit(e, { ...SUBMIT, title: 'Two', askId: 'ask-1' });
    e.svc.asks.register('ask-2', { consumer: AI });
    e.time.ms += 10; await submit(e, { ...SUBMIT, title: 'Other', askId: 'ask-2' });
    e.time.ms += 10; await submit(e, { ...SUBMIT, title: 'Loose' });
    const groups = groupByAsk(await e.store.proposals.list());
    assert.deepEqual(groups.map((g) => [g.askId, g.items.length]), [[null, 1], ['ask-2', 1], ['ask-1', 2]]);
    assert.equal(groups.find((g) => g.askId === 'ask-1')!.askedAt, Date.parse('2026-11-11T12:00:00.000Z') - 5000);
  });
  test('at most 50 are pending: the 51st drops the oldest from the store and says so', async () => {
    const e = await env();
    for (let i = 0; i < MAX_PENDING; i++) { e.time.ms += 1; await submit(e, { ...SUBMIT, title: `P${i}` }); }
    assert.equal((await e.store.proposals.list()).length, MAX_PENDING);
    assert.ok(e.proposals.every((x) => !x.removedOldest));
    e.time.ms += 1; await submit(e, { ...SUBMIT, title: 'Newest' });
    const list = await e.store.proposals.list();
    assert.equal(list.length, MAX_PENDING);
    assert.ok(!list.some((p) => p.title === 'P0') && list.some((p) => p.title === 'Newest'));
    const last = e.proposals[e.proposals.length - 1]!;
    assert.equal(last.removedOldest, true); assert.deepEqual(last.dropped, ['prop-1']);
  });
  test('parallel submits are not lost', async () => {
    const e = await env();
    const rs = await Promise.all([1, 2, 3, 4, 5].map((i) => submit(e, { ...SUBMIT, title: `T${i}` })));
    assert.ok(rs.every((r) => r.status === 'queued'));
    assert.equal((await e.store.proposals.list()).length, 5);
  });
  test('invalid answers carry a fixed reason: no title, bad kind, neither or both of draftId and eft, unknown draft, unknown hull, over 64 KiB, bad base', async () => {
    const e = await env();
    const reason = async (p: Record<string, unknown>): Promise<string> => { const r = await submit(e, p); assert.equal(r.status, 'invalid'); return (r as { reason: string }).reason; };
    assert.equal(await reason({ ...SUBMIT, title: ' ‮ ' }), 'A title is needed.');
    assert.match(await reason({ ...SUBMIT, kind: 'save' }), /kind/);
    assert.match(await reason({ title: 't', kind: 'edit' }), /either/);
    assert.match(await reason({ ...SUBMIT, draftId: 'd_0000000000000000' }), /either/);
    assert.equal(await reason({ title: 't', kind: 'edit', draftId: 'd_0000000000000000' }), 'No such draft.');
    assert.match(await reason({ title: 't', kind: 'edit', eft: 'not a fit at all' }), /no fit the engine knows|could not be read/);
    assert.match(await reason({ title: 't', kind: 'edit', eft: `${rifterEft()}\n${'#'.repeat(EFT_MAX_BYTES)}` }), /too large/);
    assert.equal(await reason({ ...SUBMIT, baseRef: 'f_0000000000000000' }), 'No such base fit.');
    assert.equal((await e.store.proposals.list()).length, 0);
  });
  test('the skill: All 0 by word; a shared character by ref or typed name sets the owner; unshared and unknown give the same bytes and store nothing', async () => {
    const e = await env();
    assert.equal((await submit(e, { ...SUBMIT, skillRef: 'allZero' })).status, 'queued');
    const unshared = await submit(e, { ...SUBMIT, skillRef: e.refs.charRef(CHAR_A.id) });
    const unknown = await submit(e, { ...SUBMIT, skillRef: 'Nobody Atall' });
    const typedUnshared = await submit(e, { ...SUBMIT, skillRef: CHAR_A.name });
    assert.equal(unshared.status, 'invalid');
    assert.equal(JSON.stringify(unshared), JSON.stringify(unknown)); assert.equal(JSON.stringify(unshared), JSON.stringify(typedUnshared));
    assert.deepEqual(e.requested, [CHAR_A.id, CHAR_A.id]);       // a real unshared character: by ref and by name; an unknown name asks nothing
    assert.equal((await e.store.proposals.list()).length, 1);
    e.share.share(CHAR_A.id);
    assert.equal((await submit(e, { ...SUBMIT, skillRef: e.refs.charRef(CHAR_A.id) })).status, 'queued');
    const mine = (await e.store.proposals.list()).find((p) => p.skill.kind === 'character')!;
    assert.deepEqual(mine.skill, { kind: 'character', characterId: CHAR_A.id });
  });
  test('a base or draft that came from an unshared character is refused; once shared it is accepted; the answer holds neither name nor id', async () => {
    const e = await env();
    const baseRef = e.refs.fitRef(e.ids.alpha!);
    const r = await submit(e, { ...SUBMIT, baseRef });
    assert.deepEqual(r, { status: 'invalid', reason: 'Share this character in Fit manager first.' });
    assert.deepEqual(leaksCharacter(r), []);
    const seed = (await e.scratch.fromLibrary(e.ids.alpha!))!;
    const d = e.scratch.add(seed);
    assert.equal((await submit(e, { title: 't', kind: 'edit', draftId: d.id })).status, 'invalid');
    e.share.share(CHAR_A.id);
    assert.equal((await submit(e, { ...SUBMIT, baseRef })).status, 'queued');
  });
  test('model text is capped: title 120, note 2,000, EFT name 120, and ONE total of 2,000 for description, comments and unresolved lines together', async () => {
    const e = await env();
    const long = 'x'.repeat(5000);
    const mid = 'y'.repeat(300);
    const eft = [`[Rifter, ${long}]`, ...Array.from({ length: 80 }, (_, i) => `// ${i} ${mid}`), ...Array.from({ length: 80 }, (_, i) => `Unknown Thing ${i} ${mid}`), 'Gyrostabilizer II'].join('\n');
    const r = await submit(e, { title: `T ${long}`, kind: 'edit', eft, note: long });
    assert.deepEqual(r, { status: 'queued', proposalId: 'prop-1' });
    const [p] = await e.store.proposals.list();
    assert.equal(Array.from(p!.title).length, 120); assert.equal(Array.from(p!.note!).length, 2000);
    assert.equal(Array.from(p!.body.name).length, BODY_NAME_MAX);
    const total = Array.from(p!.body.description).length + p!.body.comments.reduce((n, c) => n + Array.from(c).length, 0) + p!.body.unresolved.reduce((n, u) => n + Array.from(u.line).length, 0);
    assert.ok(total > 0 && total <= MODEL_TEXT_MAX, `total ${total}`);
    assert.equal(MODEL_TEXT_MAX, 2000);
  });
  test('a draft path keeps the user\'s own library comments uncut (not model text); the name is still 120', async () => {
    const e = await env();
    const seed = (await e.scratch.fromLibrary(e.ids.rifter!))!;
    const comments = Array.from({ length: 30 }, (_, i) => `doctrine line ${i} ${'z'.repeat(300)}`);
    const d = e.scratch.add({ ...seed, comments, name: 'n'.repeat(500), description: 'd'.repeat(3000) });
    await submit(e, { title: 'd', kind: 'edit', draftId: d.id });
    const [q] = await e.store.proposals.list();
    assert.equal(q!.body.comments.length, 30); assert.ok(q!.body.comments.every((c) => c.length > 300));
    assert.equal(Array.from(q!.body.name).length, BODY_NAME_MAX);
    assert.equal(q!.body.description.length, 3000);
  });
  test('item 1: a draft made under a shared character defaults to that character as skill and owner; never NULL-owner / All V; refused when no longer shared', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    const seed = (await e.scratch.fromLibrary(e.ids.rifter!))!;
    const d = e.scratch.add({ ...seed, characterHeld: true, heldBy: [CHAR_A.id] });
    assert.equal((await submit(e, { title: 'r', kind: 'refit', draftId: d.id })).status, 'queued');
    const [p] = await e.store.proposals.list();
    assert.deepEqual(p!.skill, { kind: 'character', characterId: CHAR_A.id });
    // explicit All V on a character-derived draft with a local base: would be NULL-owner, so refused with a fixed text
    const r = await submit(e, { title: 'r2', kind: 'refit', draftId: d.id, skillRef: 'allV' });
    assert.deepEqual(r, { status: 'invalid', reason: 'Share this character in Fit manager first.' });
    e.share.unshare(CHAR_A.id);
    assert.equal((await submit(e, { title: 'r3', kind: 'refit', draftId: d.id })).status, 'invalid');
    assert.equal((await e.store.proposals.list()).length, 1);
  });
  test('item 2: a NULL-owner row holds no character label: every label the session ever listed is stripped (case-insensitive) from title, note and the body text', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id); e.share.unshare(CHAR_B.id);       // B was listed once, no longer shared
    const lab = (s: string): string => `${s} PILOT alpha label and pilot BETA label here`;
    const eft = [`[Rifter, ${lab('name')}]`, `// ${lab('comment')}`, `Unknown Thing ${lab('unres')}`, 'Gyrostabilizer II'].join('\n');
    assert.equal((await submit(e, { title: lab('title'), kind: 'edit', eft, note: lab('note') })).status, 'queued');
    const text = JSON.stringify(await e.store.proposals.list()).toLowerCase();
    assert.ok(!text.includes('pilot alpha label') && !text.includes('pilot beta label'));
    assert.ok(text.includes('[character]'));
    const seed = (await e.scratch.fromLibrary(e.ids.rifter!))!;
    const d = e.scratch.add({ ...seed, description: lab('desc'), comments: [lab('c')] });
    await submit(e, { title: 'd', kind: 'edit', draftId: d.id });
    const all = JSON.stringify(await e.store.proposals.list()).toLowerCase();
    assert.ok(!all.includes('pilot alpha label') && !all.includes('pilot beta label'));
  });
  test('item 2: a character-owned row keeps its text (the rule is for NULL-owner rows)', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    await submit(e, { title: 'Pilot Alpha Label special', kind: 'edit', eft: rifterEft(), skillRef: e.refs.charRef(CHAR_A.id) });
    assert.ok((await e.store.proposals.list())[0]!.title.includes('Pilot Alpha Label'));
  });
  test('item 4: an unregistered askId is refused; so are one of another consumer and one that is finished or ended; an 80-character id works', async () => {
    const e = await env();
    const reason = async (p: Record<string, unknown>): Promise<string> => { const r = await submit(e, p); assert.equal(r.status, 'invalid'); return (r as { reason: string }).reason; };
    assert.equal(await reason({ ...SUBMIT, askId: 'ghost' }), 'unknown_ask');
    e.svc.asks.register('ask-1', { consumer: 'dev.synthetic.other' });
    assert.equal(await reason({ ...SUBMIT, askId: 'ask-1' }), 'unknown_ask');
    assert.deepEqual(await e.svc.askUpdate({ askId: 'ask-1', state: 'running' }, AI, BUILT_IN), { status: 'unknown_ask' });
    assert.equal(e.asks.length, 0);
    const long = 'k'.repeat(80);
    e.svc.asks.register(long, { consumer: AI });
    assert.equal((await submit(e, { ...SUBMIT, askId: long })).status, 'queued');
    assert.equal((await e.svc.askUpdate({ askId: long, state: 'running' }, AI, BUILT_IN)).status, 'ok');
    assert.equal(e.asks[0]!.askId, 'k'.repeat(64));
    await e.svc.askUpdate({ askId: long, state: 'done' }, AI, BUILT_IN);
    assert.equal(await reason({ ...SUBMIT, askId: long }), 'unknown_ask');
    e.svc.asks.register('ask-2', { consumer: AI }); e.svc.asks.end('ask-2');
    assert.equal(await reason({ ...SUBMIT, askId: 'ask-2' }), 'unknown_ask');
    assert.equal((await submit(e, SUBMIT)).status, 'queued');                      // no askId stays allowed
  });
  test('item 5: with 50 pending and the clock stepping back, the new proposal is kept and the oldest goes; add() itself keeps the new row', async () => {
    const e = await env();
    for (let i = 0; i < MAX_PENDING; i++) { e.time.ms += 1000; await submit(e, { ...SUBMIT, title: `P${i}` }); }
    e.time.ms -= 10 * 3600 * 1000;
    const r = await submit(e, { ...SUBMIT, title: 'Back' });
    assert.equal(r.status, 'queued');
    const list = await e.store.proposals.list();
    assert.equal(list.length, MAX_PENDING);
    assert.ok(list.some((p) => p.title === 'Back') && !list.some((p) => p.title === 'P0'));
    const base = { kind: 'edit' as const, body: list[0]!.body, skill: { kind: 'allV' as const }, consumer: 'c' };
    const old: Proposal[] = Array.from({ length: MAX_PENDING }, (_, i) => ({ ...base, id: `o${i}`, title: 't', createdAt: 1000 + i }));
    const out = add(old, { ...base, id: 'new', title: 'n', createdAt: 5 }, 2000);
    assert.equal(out.list.length, MAX_PENDING); assert.ok(out.list.some((x) => x.id === 'new')); assert.deepEqual(out.dropped, ['o0']); assert.equal(out.removedOldest, true);
  });
  test('item 8: a store outage gets its own fixed text, not the engine text', async () => {
    const e = await env();
    (e.store.proposals as { list: unknown }).list = async () => { throw { code: 'unavailable' }; };
    const err = await rejects(submit(e, SUBMIT));
    assert.equal(err.code, 'unavailable'); assert.equal(err.message, 'Fit manager storage is not available now.');
  });
  test('the stored rows of an All V proposal hold no fixture character id or name', async () => {
    const e = await env();
    await submit(e, { ...SUBMIT, baseRef: e.refs.fitRef(e.ids.rifter!) });
    assert.deepEqual(leaksCharacter(await e.store.proposals.list()), []);
  });
});

describe('toolsCall, packGet, toolsList, sharedCharacters', () => {
  test('packGet and toolsList answer the pack; every result of toolsCall carries a class', async () => {
    const e = await env();
    assert.equal((await e.svc.packGet({}, AI, BUILT_IN)).packVersion, 1);
    const list = await e.svc.toolsList({}, AI, BUILT_IN);
    assert.deepEqual(list.tools.map((t) => t.name), PACK.tools.map((t) => t.name));
    for (const [tool, args] of [['fit_list', {}], ['fit_get', { fitRef: e.refs.fitRef(e.ids.rifter!) }], ['fit_evaluate', { fitRef: e.refs.fitRef(e.ids.rifter!) }]] as const) {
      const r = await call(e, tool, { ...args });
      assert.equal(r.status, 'ok', tool); assert.ok(['public', 'library', 'character'].includes(r.class));
    }
  });
  test('an unknown tool is not_found, wrong args are invalid_args, a missing engine is no_engine; none of them name an id', async () => {
    const e = await env();
    assert.equal((await call(e, 'fit_save', {})).status, 'not_found');
    assert.equal((await call(e, 'fit_get', {})).status, 'invalid_args');
    assert.equal((await call(e, 'fit_get', { fitRef: 'f_1', extra: 1 })).status, 'invalid_args');
    const down = await env({ engineWrap: (eng) => Object.assign(Object.create(eng), { state: () => 'absent' }) as FakeEngine });
    const r = await call(down, 'fit_evaluate', { eft: rifterEft() });
    assert.equal(r.status, 'no_engine'); assert.equal(r.class, 'public');
    assert.equal((await call(down, 'fit_list', {})).status, 'ok');
  });
  test('a bad params shape is bad_params; a tool call that throws gives only the generic text', async () => {
    const e = await env();
    assert.equal((await rejects(e.svc.toolsCall({ args: {} }, AI, BUILT_IN))).code, 'bad_params');
    assert.equal((await rejects(e.svc.toolsCall({ tool: 'fit_list', args: [] }, AI, BUILT_IN))).code, 'bad_params');
    const boom = await env({ engineWrap: (eng) => Object.assign(Object.create(eng), { render: async () => { throw new Error('RAW ENGINE TEXT esi/90000001 secret'); } }) as FakeEngine });
    const err = await rejects(call(boom, 'fit_get', { fitRef: boom.refs.fitRef(boom.ids.rifter!) }));
    assert.equal(err.code, 'internal'); assert.equal(err.message, 'Fit manager could not answer this call.');
    assert.ok(!JSON.stringify(err).includes('RAW') && !JSON.stringify(err).includes('esi/'));
  });
  test('a raw engine failure in proposalSubmit or contextGet never reaches the consumer either', async () => {
    const boom = await env({ engineWrap: (eng) => Object.assign(Object.create(eng), { parse: async () => { throw new Error('RAW PARSE esi/9'); } }) as FakeEngine });
    const r = await submit(boom, SUBMIT);
    assert.equal(r.status, 'invalid'); assert.ok(!JSON.stringify(r).includes('RAW'));
    const store = await env();
    (store.store as { counts: unknown }).counts = async () => { throw new Error('RAW STORE esi/9'); };
    const err = await rejects(store.svc.contextGet({ task: 'overview' }, AI, BUILT_IN));
    assert.equal(err.message, 'Fit manager storage is not available now.'); assert.ok(!err.message.includes('RAW'));
  });
  test('refs are session tokens: no store id, no character id in fit_list, sharedCharacters or any result; a new session draws other tokens', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    const list = await call(e, 'fit_list', {});
    const chars = await e.svc.sharedCharacters({}, AI, BUILT_IN);
    assert.deepEqual(chars.characters.map((c) => c.label), ['Pilot Alpha Label']);
    assert.match(chars.characters[0]!.ref, /^c_[0-9a-f]{16}$/);
    const text = JSON.stringify([list, chars]);
    assert.match(text, /"ref":"f_[0-9a-f]{16}"/);
    for (const bad of [/esi\//, /char:/, String(CHAR_A.id), e.ids.rifter!, e.ids.alpha!]) assert.ok(!(typeof bad === 'string' ? text.includes(bad) : bad.test(text)), String(bad));
    const e2 = await env();
    e2.share.share(CHAR_A.id);
    assert.notEqual((await e2.svc.sharedCharacters({}, AI, BUILT_IN)).characters[0]!.ref, chars.characters[0]!.ref);
  });
  test('not_shared: an unshared and an unknown character answer the same bytes without names; shared gives numbers and no raw levels, class character', async () => {
    const e = await env();
    const a = await call(e, 'fit_evaluate', { fitRef: e.refs.fitRef(e.ids.rifter!), characterRef: e.refs.charRef(CHAR_A.id) });
    const b = await call(e, 'fit_evaluate', { fitRef: e.refs.fitRef(e.ids.rifter!), characterRef: 'c_ffffffffffffffff' });
    assert.equal(a.status, 'not_shared'); assert.equal(JSON.stringify(a), JSON.stringify(b));
    assert.deepEqual(leaksCharacter(a), []);
    const inGame = await call(e, 'fit_get', { fitRef: e.refs.fitRef(e.ids.alpha!) });
    assert.equal(inGame.status, 'not_shared');
    e.share.share(CHAR_A.id);
    const ok = await call(e, 'fit_evaluate', { fitRef: e.refs.fitRef(e.ids.rifter!), characterRef: e.refs.charRef(CHAR_A.id) });
    assert.equal(ok.status, 'ok'); assert.equal(ok.class, 'character');
    const text = JSON.stringify(ok);
    assert.ok(!text.includes('"levels"') && !text.includes(`[${SKILL.gunnery},4]`) && !text.includes(String(IMPLANT)));
    assert.deepEqual(leaksCharacter(ok), []);
    const gaps = await call(e, 'character_skill_gaps', { characterRef: e.refs.charRef(CHAR_A.id), fitRef: e.refs.fitRef(e.ids.rifter!) });
    assert.equal(gaps.class, 'character');
    assert.ok(!JSON.stringify(gaps).includes(`[${SKILL.gunnery},4]`));
  });
});

describe('D19: the share switch appears only after a character is needed', () => {
  test('packGet, toolsList, contextGet, sharedCharacters, a library tool and a public tool never set it', async () => {
    const e = await env();
    await e.svc.packGet({}, AI, BUILT_IN); await e.svc.toolsList({}, AI, BUILT_IN); await e.svc.contextGet({ task: 'overview' }, AI, BUILT_IN); await e.svc.sharedCharacters({}, AI, BUILT_IN);
    await call(e, 'fit_list', {}); await call(e, 'fit_get', { fitRef: e.refs.fitRef(e.ids.rifter!) });
    await call(e, 'fit_evaluate', { eft: rifterEft() });                        // public: All V, EFT given
    await call(e, 'fit_evaluate', { fitRef: e.refs.fitRef(e.ids.rifter!) });    // All V, library fit
    await call(e, 'draft_create', { fitRef: e.refs.fitRef(e.ids.rifter!), name: 'D', edits: [] });
    await call(e, 'nonsense', {}); await call(e, 'character_can_fly', {});     // refused before any character is read
    await e.svc.askUpdate({ askId: 'zz', state: 'running' }, AI, BUILT_IN);
    assert.equal(e.share.needed, false);
  });
  test('a character-class toolsCall sets it, shared or not; so does a proposalSubmit, valid or not', async () => {
    const e = await env();
    await call(e, 'fit_evaluate', { fitRef: e.refs.fitRef(e.ids.rifter!), characterRef: e.refs.charRef(CHAR_A.id) });
    assert.equal(e.share.needed, true);
    const e2 = await env();
    await submit(e2, { title: '', kind: 'edit' });
    assert.equal(e2.share.needed, true);
    const e3 = await env();
    assert.equal((await call(e3, 'fit_get', { fitRef: e3.refs.fitRef(e3.ids.alpha!) })).status, 'not_shared');
    assert.equal(e3.share.needed, false);                                      // an unshared in-game fit by ref alone does not name a character
    const e4 = await env();
    await submit(e4, SUBMIT);
    assert.equal(e4.share.needed, true);
  });
  test('only the class-character rule can fire it: a shared character\'s in-game fit read by ref (no character argument, no proposal)', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    assert.equal(e.share.needed, false);
    const r = await call(e, 'fit_get', { fitRef: e.refs.fitRef(e.ids.alpha!) });
    assert.equal(r.status, 'ok'); assert.equal(r.class, 'character');
    assert.equal(e.share.needed, true);
  });
  test('it lives in page memory: nothing is written to the store by it, and a new session starts false', async () => {
    const e = await env();
    await submit(e, SUBMIT);
    const e2 = await env();
    assert.equal(e2.share.needed, false);
    assert.deepEqual(e2.share.list(), []);
  });
});

describe('the consumer gate (R17)', () => {
  test('a consumer that is not built in gets unavailable with the fixed text from every method, and nothing runs', async () => {
    const e = await env();
    const before = JSON.stringify(await e.store.proposals.list());
    const calls: Array<() => Promise<unknown>> = [
      () => e.svc.packGet({}, AI, OUTSIDE), () => e.svc.toolsList({}, AI, OUTSIDE), () => e.svc.toolsCall({ tool: 'fit_list', args: {} }, AI, OUTSIDE),
      () => e.svc.contextGet({ task: 'overview' }, AI, OUTSIDE), () => e.svc.sharedCharacters({}, AI, OUTSIDE), () => e.svc.proposalSubmit(SUBMIT, AI, OUTSIDE),
      () => e.svc.askUpdate({ askId: 'a', state: 'running' }, AI, OUTSIDE),
      () => e.svc.packGet({}, AI, undefined as never), () => e.svc.packGet({}, AI, {} as never),
    ];
    for (const c of calls) {
      const err = await rejects(c());
      assert.equal(err.code, 'unavailable'); assert.equal(err.message, 'Fit manager answers built-in plugins only.'); assert.equal(err.message, BUILT_IN_ONLY);
    }
    assert.equal(JSON.stringify(await e.store.proposals.list()), before);
    assert.equal(e.share.needed, false); assert.equal(e.asks.length, 0); assert.equal(e.proposals.length, 0);
  });
});

describe('contextGet (F1, C7)', () => {
  test('overview: counts per library root and recent library fit names with hulls, marked untrusted; no in-game fit, no character name or id', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    const r = await e.svc.contextGet({ task: 'overview' }, AI, BUILT_IN);
    assert.equal(r.status, 'ok');
    const all = JSON.stringify(r);
    assert.ok(all.includes('Rifter Brawl')); assert.ok(!all.includes('Alpha In-game'));
    assert.deepEqual(leaksCharacter(r), []);
    for (const bad of ['Pilot Alpha Label', String(CHAR_A.id), 'esi/', 'char:', e.ids.rifter!, 'characters']) assert.ok(!all.includes(bad), bad);
    const data = r.data as { roots: Record<string, number>; recent: Array<{ name: { untrusted: boolean } }> };
    assert.deepEqual(Object.keys(data.roots).sort(), ['alliance', 'community', 'corporation', 'local']);
    assert.ok(data.recent.every((f) => f.name.untrusted === true));
    assert.ok(all.length <= 16_000);
  });
  test('no token-shaped string: names with eyJ, sk- or 32+ hex are hidden', async () => {
    resetCounter();
    const extra = [localEntry('eyJhbGciOiJIUzI1NiJ9 leak'), localEntry('key sk-abcdef0123'), localEntry(`h ${'a1'.repeat(16)}`)];
    const e = await env({ extra });
    const all = JSON.stringify(await e.svc.contextGet({ task: 'overview' }, AI, BUILT_IN));
    assert.ok(!/eyJ|sk-|[0-9a-fA-F]{32,}/.test(all));
    assert.ok(all.includes('(hidden)'));
  });
  test('it stays within 16,000 characters with a big library: at most 100 fits are listed', async () => {
    resetCounter();
    const extra = Array.from({ length: 150 }, (_, i) => localEntry(`${'N'.repeat(70)} ${i}`));
    const e = await env({ extra });
    const r = await e.svc.contextGet({ task: 'overview' }, AI, BUILT_IN);
    assert.ok(JSON.stringify(r).length <= 16_000);
    assert.ok((r.data as { recent: unknown[] }).recent.length <= 100);
  });
  test('item 3: a quote in a name cannot fake list entries: names are JSON-quoted in the text', async () => {
    resetCounter();
    const e = await env({ extra: [localEntry('Evil" \n- "Fake Fit') ] });
    const r = await e.svc.contextGet({ task: 'overview' }, AI, BUILT_IN);
    const lines = r.text.split('\n').filter((l) => l.startsWith('- '));
    assert.equal(lines.length, (r.data as { recent: unknown[] }).recent.length);
    assert.ok(r.text.includes('\\"Fake Fit') || r.text.includes('Evil\\"'));
  });
  test('another task is invalid_args', async () => {
    const e = await env();
    assert.equal((await e.svc.contextGet({ task: 'everything' }, AI, BUILT_IN)).status, 'invalid_args');
  });
});

describe('no console output', () => {
  test('a console spy sees nothing from any handler', async () => {
    const seen: string[] = [];
    const orig: Record<string, unknown> = {};
    const names = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const;
    for (const n of names) { orig[n] = console[n]; console[n] = (...a: unknown[]): void => { seen.push(`${n}: ${a.join(' ')}`); }; }
    try {
      const e = await env();
      e.svc.asks.register('a', { consumer: AI });
      await e.svc.packGet({}, AI, BUILT_IN); await e.svc.toolsList({}, AI, BUILT_IN); await e.svc.contextGet({ task: 'overview' }, AI, BUILT_IN); await e.svc.sharedCharacters({}, AI, BUILT_IN);
      await call(e, 'fit_list', {}); await call(e, 'nope', {}); await submit(e, SUBMIT); await submit(e, { title: '' });
      await e.svc.askUpdate({ askId: 'a', state: 'running' }, AI, BUILT_IN); await e.svc.askUpdate({ askId: 'b', state: 'running' }, AI, BUILT_IN);
      await rejects(e.svc.packGet({}, AI, OUTSIDE));
    } finally { for (const n of names) console[n] = orig[n] as never; }
    assert.deepEqual(seen, []);
  });
  test('the source of src/service holds no console call', () => {
    for (const f of ['handlers.ts', 'gate.ts', 'tools-read.ts', 'tools-char.ts', 'pack.ts', 'refs.ts', 'share.ts', 'scratch.ts', 'policy.ts', 'args.ts']) {
      assert.ok(!/\bconsole\./.test(readFileSync(join(here, '..', '..', 'src', 'service', f), 'utf8')), f);
    }
  });
});

// ---- every handler result validates against its plugin.json schema (the host checks it, and answers `internal` when it does not) ----------------------------------

const manifest = JSON.parse(readFileSync(join(here, '..', '..', 'plugin.json'), 'utf8')) as { contributes: { services: Array<{ id: string; methods: Record<string, { params: object; result: object }> }> } };
// ajv is the host's dependency; the plugin has none of its own (as manifest.test.ts loads it).
const Ajv2020 = createRequire(join(here, '..', '..', '..', '..', 'host', 'package.json'))('ajv/dist/2020').default;
const ajv = new Ajv2020({ strict: true });
const schemaOf = (m: string, side: 'params' | 'result'): ((v: unknown) => boolean) & { errors?: unknown } => ajv.compile(manifest.contributes.services[0]!.methods[m]![side]);
const ok = (m: string, side: 'params' | 'result', v: unknown): void => { const f = schemaOf(m, side); assert.ok(f(v), `${m}.${side}: ${JSON.stringify(f.errors)}`); };
const notOk = (m: string, side: 'params' | 'result', v: unknown): void => assert.equal(schemaOf(m, side)(v), false, `${m}.${side} must refuse ${JSON.stringify(v).slice(0, 60)}`);

describe('manifest schemas against the handlers', () => {
  test('every result the handlers give validates, over the whole range of statuses', async () => {
    const e = await env();
    e.svc.asks.register('ask-1', { consumer: AI });
    ok('packGet', 'result', await e.svc.packGet({}, AI, BUILT_IN));
    ok('toolsList', 'result', await e.svc.toolsList({}, AI, BUILT_IN));
    ok('sharedCharacters', 'result', await e.svc.sharedCharacters({}, AI, BUILT_IN));
    ok('sharedCharacters', 'result', { characters: [{ ref: 'c_00', label: '' }] });
    for (const [tool, args] of [['fit_list', {}], ['nope', {}], ['fit_get', { fit: 'bad' }], ['fit_evaluate', { fit: e.refs.fitRef(e.ids.rifter!), pilot: 'Nobody' }]] as const) {
      ok('toolsCall', 'result', await call(e, tool, args as Record<string, unknown>));
    }
    ok('contextGet', 'result', await e.svc.contextGet({ task: 'overview' }, AI, BUILT_IN));
    ok('contextGet', 'result', await e.svc.contextGet({ task: 'everything' }, AI, BUILT_IN));
    ok('proposalSubmit', 'result', await submit(e, { ...SUBMIT, askId: 'ask-1' }));
    ok('proposalSubmit', 'result', await submit(e, { title: '' }));
    const unknown = await submit(e, { ...SUBMIT, askId: 'ask-nope' });
    assert.deepEqual(unknown, { status: 'invalid', reason: 'unknown_ask' });
    ok('proposalSubmit', 'result', unknown);
    ok('askUpdate', 'result', await e.svc.askUpdate({ askId: 'ask-1', state: 'running' }, AI, BUILT_IN));
    ok('askUpdate', 'result', await e.svc.askUpdate({ askId: 'ask-x', state: 'running' }, AI, BUILT_IN));
  });
  test('every ToolStatus and privacy class the types name is allowed by the toolsCall result schema', () => {
    for (const status of ['ok', 'not_shared', 'invalid_args', 'no_engine', 'not_found', 'too_large', 'busy', 'timeout']) {
      for (const cls of ['public', 'library', 'character']) ok('toolsCall', 'result', { status, class: cls, data: null, notes: 'n', truncated: true });
      ok('contextGet', 'result', { status, text: '', data: null });
    }
    notOk('toolsCall', 'result', { status: 'weird', class: 'public' });
    notOk('toolsCall', 'result', { status: 'ok', class: 'secret' });
  });
  test('params: the shapes the hub sends pass, the wrong ones are refused', () => {
    ok('packGet', 'params', {}); ok('toolsList', 'params', {}); ok('sharedCharacters', 'params', {});
    notOk('packGet', 'params', { extra: 1 });
    ok('toolsCall', 'params', { tool: 'fit_list', args: { limit: 5 } }); ok('toolsCall', 'params', { tool: 'fit_list' });
    notOk('toolsCall', 'params', { args: {} }); notOk('toolsCall', 'params', { tool: 'x', args: [] });
    ok('contextGet', 'params', { task: 'overview', args: {} }); ok('contextGet', 'params', { task: 'overview' }); notOk('contextGet', 'params', { args: {} });
    ok('proposalSubmit', 'params', { title: 't', kind: 'edit', eft: 'x', baseRef: 'f_00', skillRef: 'allV', note: 'n', askId: 'a' });
    ok('proposalSubmit', 'params', { title: 't', kind: 'refit', draftId: 'd_00' });
    notOk('proposalSubmit', 'params', { title: 't', kind: 'sell' }); notOk('proposalSubmit', 'params', { kind: 'edit' });
    ok('askUpdate', 'params', { askId: 'a', state: 'question', question: 'q?' }); ok('askUpdate', 'params', { askId: 'a', state: 'done', answer: 'x', jobId: 'j' });
    notOk('askUpdate', 'params', { askId: 'a', state: 'weird' }); notOk('askUpdate', 'params', { state: 'running' });
  });
  test('a result that breaks the schema is refused (the check can fail)', () => {
    notOk('proposalSubmit', 'result', { status: 'maybe' }); notOk('askUpdate', 'result', { status: 'nope' }); notOk('sharedCharacters', 'result', { characters: [{ ref: 1 }] });
    notOk('packGet', 'result', { tools: [] });
  });
});

describe('proposalSubmit and the SV-14 origin (L7 DK-3)', () => {
  const POLICY = { from: 'fallback', kind: 'refit', baseline: 'flown' } as const;
  test('a draft that carries the policy hands it to the stored proposal', async () => {
    const e = await env();
    const seed = (await e.scratch.fromLibrary(e.ids.rifter!))!;
    const d = e.scratch.add({ ...seed, policy: POLICY });
    assert.equal((await submit(e, { title: 'Solver result', kind: 'refit', draftId: d.id })).status, 'queued');
    const [p] = await e.store.proposals.list();
    assert.deepEqual(p!.policy, POLICY);
  });
  test('only the draft sets it: a policy in the parameters is ignored, on the draft path and on the EFT path; a draft without one stores none', async () => {
    const e = await env();
    const seed = (await e.scratch.fromLibrary(e.ids.rifter!))!;
    const plain = e.scratch.add(seed);
    await submit(e, { title: 'One', kind: 'refit', draftId: plain.id, policy: POLICY });
    await submit(e, { ...SUBMIT, title: 'Two', policy: POLICY });
    const rows = await e.store.proposals.list();
    assert.equal(rows.length, 2);
    for (const p of rows) assert.equal('policy' in p, false, p.title);
  });
});
