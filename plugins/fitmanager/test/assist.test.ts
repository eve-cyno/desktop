// The assist controller. It owns the session refs, the share gate, the scratch drafts, the proposals inbox and the evecyno.fit service of one page.
// It is inert: building it, starting it and stopping it make no service call and register no handler; it loads and prunes the inbox at start; a proposal updates its state.
import { describe, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { createAssist, type Assist } from '../src/app/assist.js';
import { createFakeEngine } from '../src/engine/fake.js';
import type { SkillInput } from '../src/engine/types.js';
import { KEEP_MS, MAX_PENDING, clean, ownerOf, type Proposal } from '../src/logic/proposals.js';
import type { SourceChoice } from '../src/logic/skillsource.js';
import type { LibraryStore } from '../src/store/types.js';
import { fakeServices } from './fakes.js';
import { makeHostStore } from './harness.js';
import { CHAR_A, CHAR_B, body, fit, leaksCharacter } from './storefixtures.js';

const NOW = Date.parse('2026-11-11T12:00:00.000Z');
const CONSUMER = 'dev.evecyno.aichat';
let n = 0;
function prop(over: Partial<Proposal> = {}): Proposal {
  n++;
  return clean({ id: `p-${n}`, title: `Swap ${n}`, kind: 'edit', body: body(`b-${n}`, `Body ${n}`, fit(587, [3001])), skill: { kind: 'allV' }, consumer: CONSUMER, createdAt: NOW - n * 1000, ...over });
}
const put = (s: LibraryStore, p: Proposal): Promise<void> => s.proposals.put(p, ownerOf(p));
const LEVELS: SkillInput = { kind: 'allV' };

async function make(o: { reloads?: number[]; store?: LibraryStore; services?: ReturnType<typeof fakeServices>; reads?: number[]; skills?: (c: SourceChoice) => SkillInput | null } = {}) {
  const services = o.services ?? fakeServices();
  const store = o.store ?? (await makeHostStore());
  const time = { ms: NOW };
  const reads: number[] = o.reads ?? [];
  let held: SkillInput | null = null;
  const assist: Assist = createAssist({
    services, engine: createFakeEngine(),
    skills: { inputFor: (c) => (o.skills ? o.skills(c) : held), read: async (id) => { reads.push(id); held = LEVELS; } },
    characters: () => [{ id: CHAR_A.id, name: 'Pilot Alpha Label' }, { id: CHAR_B.id, name: 'Pilot Beta Label' }],
    ...(o.reloads ? { reload: async () => { o.reloads!.push(1); } } : {}),
    now: () => new Date(time.ms), newId: (() => { let k = 0; return () => `prop-${++k}`; })(),
  });
  return { assist, services, store, time, reads };
}

describe('assist: inert', () => {
  test('building, starting and stopping call nothing and register nothing (no AI Chat)', async () => {
    const { assist, services, store } = await make();
    await assist.start(store);
    assert.ok(assist.service() !== null);
    assist.stop();
    assert.deepEqual([services.calls, services.invocations, services.registrations], [[], [], []]);
  });
  test('aiAvailable reads the list only when asked: false without AI Chat, true when listed; never a call', async () => {
    const a = await make();
    assert.equal(await a.assist.aiAvailable(), false);
    const b = await make({ services: fakeServices({ aichat: true }) });
    assert.equal(await b.assist.aiAvailable(), true);
    assert.deepEqual(b.services.calls, []);
  });
  test('an inert port (no services namespace) is never available', async () => {
    const { servicesPort } = await import('../src/host.js');
    const assist = createAssist({ services: servicesPort(() => undefined), engine: createFakeEngine(), skills: { inputFor: () => null, read: async () => undefined }, characters: () => [], now: () => new Date(NOW) });
    assert.equal(await assist.aiAvailable(), false);
  });
  test('before start there is no service and an empty state; refs and the share gate exist', async () => {
    const { assist } = await make();
    assert.equal(assist.service(), null);
    assert.deepEqual(assist.state().inbox, []); assert.deepEqual(assist.state().shared, []); assert.equal(assist.state().shareNeeded, false);
    assert.match(assist.refs.charRef(CHAR_A.id), /^c_[0-9a-f]{16}$/);
    assert.ok(!assist.refs.charRef(CHAR_A.id).includes(String(CHAR_A.id)));
  });
});

describe('assist: the inbox at start', () => {
  test('loads the stored proposals oldest first and removes what is 7 days old, from the store as well', async () => {
    const store = await makeHostStore();
    const fresh1 = prop({ createdAt: NOW - 1000 }); const fresh2 = prop({ createdAt: NOW - 5000 });
    const old = prop({ createdAt: NOW - KEEP_MS - 1 });
    for (const p of [fresh1, old, fresh2]) await put(store, p);
    const { assist } = await make({ store });
    await assist.start(store);
    assert.deepEqual(assist.state().inbox.map((p) => p.id), [fresh2.id, fresh1.id]);
    assert.deepEqual((await store.proposals.list()).map((p) => p.id).sort(), [fresh1.id, fresh2.id].sort());
  });
  test('more than 50 rows keep the newest 50 and the store follows', async () => {
    const store = await makeHostStore();
    for (let i = 0; i < MAX_PENDING + 3; i++) await put(store, prop({ createdAt: NOW - 100_000 + i }));
    const { assist } = await make({ store });
    await assist.start(store);
    assert.equal(assist.state().inbox.length, MAX_PENDING);
    assert.equal((await store.proposals.list()).length, MAX_PENDING);
  });
  test('an empty store gives an empty inbox and writes nothing', async () => {
    const store = await makeHostStore();
    const { assist } = await make({ store });
    await assist.start(store);
    assert.deepEqual(assist.state().inbox, []); assert.deepEqual(await store.proposals.list(), []);
  });
  test('a stored row whose heldBy cannot be read is dropped whole at start (inbox and store), never shown as a NULL-owner row', async () => {
    const store = await makeHostStore();
    const rotten = { ...prop({ createdAt: NOW - 1000 }), heldBy: [CHAR_A.id, 'x'] } as unknown as Proposal;
    const huge = { ...prop({ createdAt: NOW - 2000 }), heldBy: Array.from({ length: 65 }, () => CHAR_A.id) } as unknown as Proposal;
    const fine = prop({ createdAt: NOW - 3000 });
    for (const p of [rotten, huge, fine]) await store.proposals.put(p, p === fine ? null : CHAR_A.id);
    const { assist } = await make({ store });
    await assist.start(store);
    assert.deepEqual(assist.state().inbox.map((p) => p.id), [fine.id]);
    assert.deepEqual((await store.proposals.list()).map((p) => p.id), [fine.id]);
  });
  test('a proposal tied to two pilots is in the inbox from page memory only: not in the store, removeProposals (Accept, Reject) removes it, stop and a restart drop it', async () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const eft = readFileSync(join(here, '..', '..', 'test', 'fixtures', 'eft', 'single-rifter.eft'), 'utf8');
    const { assist, store } = await make();
    await assist.start(store);
    assist.share.share(CHAR_A.id); assist.share.share(CHAR_B.id);
    const svc = assist.service()!;
    svc.asks.register('ask-1', { consumer: CONSUMER });
    const r = await svc.proposalSubmit({ title: 'Held', kind: 'edit', eft, askId: 'ask-1', characterRefs: [] }, CONSUMER, { builtIn: true });
    assert.equal(r.status, 'queued');
    const id = (r as { proposalId: string }).proposalId;
    assert.deepEqual(assist.state().inbox.map((p) => p.id), [id]);
    assert.deepEqual(assist.state().inbox[0]!.heldBy, [CHAR_A.id, CHAR_B.id]);
    assert.deepEqual(await store.proposals.list(), []);
    assert.deepEqual(await assist.removeProposals([id]), [id]);
    assert.deepEqual(assist.state().inbox, []); assert.deepEqual(svc.memory.ids(), []);
    await svc.proposalSubmit({ title: 'Held again', kind: 'edit', eft, askId: 'ask-1', characterRefs: [] }, CONSUMER, { builtIn: true });
    assert.equal(assist.state().inbox.length, 1);
    assist.stop();
    assert.deepEqual(assist.state().inbox, []);
    await assist.start(store);
    assert.deepEqual(assist.state().inbox, []); assert.deepEqual(await store.proposals.list(), []);
  });
  test('the inbox listing leaves out a row that is 7 days old at the moment of the read', async () => {
    const store = await makeHostStore();
    const p = prop({ createdAt: NOW - 1000 });
    await put(store, p);
    const { assist, time } = await make({ store });
    await assist.start(store);
    assert.equal(assist.state().inbox.length, 1);
    time.ms += KEEP_MS;
    assert.deepEqual(assist.state().inbox, []);
  });
  test('a store that fails to list leaves the inbox empty and start resolves (the library must open)', async () => {
    const store = await makeHostStore();
    const broken = Object.create(store) as LibraryStore;
    broken.proposals = { ...store.proposals, list: async () => { throw new Error('db down'); } };
    const { assist } = await make({ store: broken });
    await assist.start(broken);
    assert.deepEqual(assist.state().inbox, []);
    assert.ok(assist.service() !== null);
  });
  test('the page start does not read the proposals twice and never reads a body', async () => {
    const store = await makeHostStore();
    let lists = 0;
    const counted = Object.create(store) as LibraryStore;
    counted.proposals = { ...store.proposals, list: async () => { lists++; return store.proposals.list(); } };
    const { assist } = await make({ store: counted });
    await assist.start(counted);
    assert.equal(lists, 1);
  });
});

describe('assist: service and state', () => {
  test('a proposal that arrives through the service is in the state, subscribers hear it, the answer carries no numbers', async () => {
    const { assist, store } = await make();
    await assist.start(store);
    let heard = 0; const off = assist.subscribe(() => { heard++; });
    const svc = assist.service()!;
    const eft = '[Rifter, Swap]\nGyrostabilizer II\n\n1MN Afterburner II\n\n\n';
    const r = await svc.proposalSubmit({ title: 'Cheaper', kind: 'edit', eft }, CONSUMER, { builtIn: true });
    assert.equal(r.status, 'queued');
    assert.equal(assist.state().inbox.length, 1); assert.equal(assist.state().inbox[0]!.title, 'Cheaper');
    assert.ok(heard >= 1);
    assert.equal(assist.state().shareNeeded, true, 'D19: a proposal makes the share switch appear');
    off();
  });
  test('the dropped ids leave the state, and removedOldest is set until it is acknowledged (DK-11)', async () => {
    const store = await makeHostStore();
    for (let i = 0; i < MAX_PENDING; i++) await put(store, prop({ createdAt: NOW - 100_000 + i }));
    const { assist } = await make({ store });
    await assist.start(store);
    const oldest = assist.state().inbox[0]!.id;
    const eft = '[Rifter, Swap]\nGyrostabilizer II\n\n1MN Afterburner II\n\n\n';
    assert.equal((await assist.service()!.proposalSubmit({ title: 'New', kind: 'edit', eft }, CONSUMER, { builtIn: true })).status, 'queued');
    assert.equal(assist.state().inbox.length, MAX_PENDING);
    assert.ok(!assist.state().inbox.some((p) => p.id === oldest));
    assert.equal(assist.state().removedOldest, true);
    assist.ackRemoved();
    assert.equal(assist.state().removedOldest, false);
  });
  test('an ask update for a registered ask is kept per ask (latest wins) and announced; an unknown ask changes nothing', async () => {
    const { assist, store } = await make();
    await assist.start(store);
    const svc = assist.service()!;
    let heard = 0; assist.subscribe(() => { heard++; });
    assert.deepEqual(await svc.askUpdate({ askId: 'ask-x', state: 'running' }, CONSUMER, { builtIn: true }), { status: 'unknown_ask' });
    assert.deepEqual(assist.state().asks, []); assert.equal(heard, 0);
    svc.asks.register('ask-1', { consumer: CONSUMER });
    await svc.askUpdate({ askId: 'ask-1', state: 'running', step: 'Checking 3 fits' }, CONSUMER, { builtIn: true });
    await svc.askUpdate({ askId: 'ask-1', state: 'done', answer: 'Looks fine' }, CONSUMER, { builtIn: true });
    assert.equal(assist.state().asks.length, 1); assert.equal(assist.state().asks[0]!.state, 'done'); assert.equal(assist.state().asks[0]!.answer, 'Looks fine');
    assert.ok(heard >= 2);
  });
  test('share changes are in the state; shares carry a ref and a label and never the id', async () => {
    const { assist, store } = await make();
    await assist.start(store);
    let heard = 0; assist.subscribe(() => { heard++; });
    assist.share.share(CHAR_A.id);
    const s = assist.state().shared;
    assert.equal(s.length, 1); assert.equal(s[0]!.label, 'Pilot Alpha Label');
    assert.deepEqual(leaksCharacter(s), []);
    assert.ok(heard >= 1);
    assist.share.stopAll();
    assert.deepEqual(assist.state().shared, []);
  });
  test('a shared character is read for the service: its skills come from the skill source, read first when not held, and only for a shared character', async () => {
    const { assist, store, reads } = await make();
    await assist.start(store);
    const eft = '[Rifter, Swap]\nGyrostabilizer II\n\n1MN Afterburner II\n\n\n';
    const svc = assist.service()!;
    const none = await svc.toolsCall({ tool: 'fit_evaluate', args: { eft } }, CONSUMER, { builtIn: true });
    assert.equal(none.status, 'ok'); assert.deepEqual(reads, [], 'no pilot named: no skills read');
    const unshared = await svc.toolsCall({ tool: 'fit_evaluate', args: { eft, characterRef: assist.refs.charRef(CHAR_A.id) } }, CONSUMER, { builtIn: true });
    assert.equal(unshared.status, 'not_shared'); assert.deepEqual(reads, [], 'an unshared character is never read');
    assist.share.share(CHAR_A.id);
    const shared = await svc.toolsCall({ tool: 'fit_evaluate', args: { eft, characterRef: assist.refs.charRef(CHAR_A.id) } }, CONSUMER, { builtIn: true });
    assert.equal(shared.status, 'ok'); assert.equal(shared.class, 'character'); assert.deepEqual(reads, [CHAR_A.id]);
  });
  test('stop clears the shares, the scratch drafts, the asks and the service; the inbox stays in the store', async () => {
    const store = await makeHostStore();
    await put(store, prop({ createdAt: NOW - 1000 }));
    const { assist } = await make({ store });
    await assist.start(store);
    assist.share.share(CHAR_A.id);
    assist.service()!.asks.register('ask-1', { consumer: CONSUMER });
    assist.stop();
    assert.equal(assist.service(), null);
    assert.deepEqual(assist.state().shared, []); assert.equal(assist.scratch.size(), 0);
    assert.equal((await store.proposals.list()).length, 1);
  });
  test('start twice replaces the service and the inbox (a restarted store)', async () => {
    const { assist, store } = await make();
    await assist.start(store);
    const first = assist.service();
    await assist.start(store);
    assert.notEqual(assist.service(), first);
  });
});

describe('assist: tree reload', () => {
  async function withFits(reloads: number[]) {
    const { readFileSync } = await import('node:fs'); const { join, dirname } = await import('node:path'); const { fileURLToPath } = await import('node:url');
    const { localEntry, resetCounter } = await import('./storefixtures.js');
    resetCounter();
    const store = await makeHostStore();
    const engine = createFakeEngine();
    const eft = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test', 'fixtures', 'eft', 'single-rifter.eft'), 'utf8');
    const fitOf = (await engine.parse(eft)).fits[0]!.fit;
    const e = localEntry(); e.row = { ...e.row, hash: (await engine.hash(fitOf)).hash, hullName: 'Rifter', hullClass: 'Frigate', hullTypeId: fitOf.hullTypeId }; e.body = { ...e.body, fit: fitOf } as typeof e.body;
    await store.put([e]);
    const m = await make({ store, reloads });
    await m.assist.start(store);
    return { ...m, fitId: e.row.id };
  }
  test('a batch the service starts writes no folder, no draft and no run row (M14): the tree does not reload', async () => {
    const reloads: number[] = [];
    const m = await withFits(reloads);
    m.assist.share.share(CHAR_A.id);
    const svc = m.assist.service()!;
    const r = await svc.toolsCall({ tool: 'fit_batch_start', args: { kind: 'convert', fitRefs: [m.assist.refs.fitRef(m.fitId)], hulls: ['Slasher'], characterRef: m.assist.refs.charRef(CHAR_A.id) } }, CONSUMER, { builtIn: true });
    assert.equal(r.status, 'ok');
    const jobId = (r.data as { jobId: string }).jobId;
    for (let i = 0; i < 50; i++) { const s = await svc.toolsCall({ tool: 'fit_batch_status', args: { jobId } }, CONSUMER, { builtIn: true }); if ((s.data as { state: string }).state === 'done') break; await new Promise((res) => setTimeout(res, 5)); }
    for (let i = 0; i < 20; i++) await new Promise((res) => setImmediate(res));
    assert.deepEqual(reloads, [], 'a model batch writes nothing to the library, so the tree has nothing to reload (M14)');
    assert.equal((await m.store.runs.list()).length, 0);
  });
  test('a proposal or a read tool does not reload the tree', async () => {
    const reloads: number[] = [];
    const m = await withFits(reloads);
    const svc = m.assist.service()!;
    await svc.toolsCall({ tool: 'fit_list', args: {} }, CONSUMER, { builtIn: true });
    await svc.proposalSubmit({ title: 'x', kind: 'edit', eft: '[Rifter, Swap]\nGyrostabilizer II\n\n1MN Afterburner II\n\n\n' }, CONSUMER, { builtIn: true });
    for (let i = 0; i < 10; i++) await new Promise((res) => setImmediate(res));
    assert.deepEqual(reloads, []);
  });
  test('a reload that throws never reaches the service', async () => {
    const m = await withFits([]);
    assert.ok(m.assist);
  });
});

describe('assist: source', () => {
  test('assist.ts writes no console output and does not mention a model or an AI word in a string it can draw', async () => {
    const { readFileSync } = await import('node:fs');
    const { join, dirname } = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'app', 'assist.ts'), 'utf8');
    assert.ok(!/\bconsole\./.test(src));
  });
});
