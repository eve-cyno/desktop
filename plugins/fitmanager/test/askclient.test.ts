// The ask client over the services port. Gating, once a minute, untrusted refused, `asks:v1` holds ids only,
// the restart path, refs are tokens, nothing reaches askStart before the share question is answered, the AI-off path makes no call. No view, no DOM. Synthetic ids only.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createAssist, type Assist } from '../src/app/assist.js';
import { ASKS_KEY, createAskClient, readAskIds, type AskClient } from '../src/app/askclient.js';
import { createFakeEngine } from '../src/engine/fake.js';
import { askContext, type AskContext, type AskFitRef, type AskSelection } from '../src/logic/ask.js';
import { clean, type Proposal } from '../src/logic/proposals.js';
import type { SkillInput } from '../src/engine/types.js';
import { fakeServices, rejection, type FakeServices } from './fakes.js';
import { makeHostStore } from './harness.js';
import { CHAR_A, CHAR_B, body, fit as fitOf } from './storefixtures.js';

const NOW = Date.parse('2026-11-11T12:00:00.000Z');
const AI = 'dev.evecyno.aichat';
const ALLV = { kind: 'allV' } as const;
const SENTINEL = 'sentinel ask text 7f3a';
const row = (id: string, owner: number | null = null): AskFitRef => ({ id, owner });
const ctxOf = (checked: AskFitRef[], pilot: Parameters<typeof askContext>[1] = null, skills: Parameters<typeof askContext>[2] = ALLV): AskContext => askContext({ checked, open: null } as AskSelection, pilot, skills);

type Answers = Partial<Record<'askInfo' | 'askStart' | 'askReply' | 'askCancel' | 'askStatus', (p: Record<string, unknown>) => unknown>>;
function memoryStorage(initial: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(initial));
  const writes: Array<{ key: string; value: unknown }> = [];
  return {
    data, writes,
    get: async (p: { key: string }): Promise<unknown> => (data.has(p.key) ? structuredClone(data.get(p.key)) : null),
    set: async (p: { key: string; value: unknown }): Promise<true> => { data.set(p.key, structuredClone(p.value)); writes.push(structuredClone(p)); return true; },
  };
}

type Jobs = { counts(id: string): Promise<{ state: string; total: number; done: number; withFit: number; noFit: number } | null>; cancel(id: string): Promise<boolean> };
async function make(o: { answers?: Answers; aichat?: boolean; storage?: ReturnType<typeof memoryStorage>; withStorage?: boolean; jobs?: Jobs; serviceGone?: () => boolean; startAssist?: boolean; seed?: Proposal[] } = {}) {
  const answers: Answers = { askInfo: () => ({ ready: true, needsGesture: false }), askStart: () => ({ status: 'started', askId: 'ask-1' }), askReply: () => ({ status: 'ok' }), askCancel: () => ({ status: 'ok' }), ...o.answers };
  const services: FakeServices = fakeServices({
    aichat: o.aichat === false ? false : (method, params) => {
      const f = answers[method as keyof Answers];
      if (!f) throw rejection('not_found', 'no answer');
      return f(params as Record<string, unknown>);
    },
  });
  const store = await makeHostStore();
  const time = { ms: NOW };
  let held: SkillInput | null = { kind: 'allV' };
  const assist: Assist = createAssist({
    services, engine: createFakeEngine(), skills: { inputFor: () => held, read: async () => { held = { kind: 'allV' }; } },
    characters: () => [{ id: CHAR_A.id, name: 'Pilot Alpha Label' }, { id: CHAR_B.id, name: 'Pilot Beta Label' }],
    now: () => new Date(time.ms), newId: (() => { let k = 0; return () => `prop-${++k}`; })(),
  });
  for (const p of o.seed ?? []) await store.proposals.put(p, null);
  if (o.startAssist !== false) await assist.start(store);
  const storage = o.storage ?? memoryStorage();
  const seen: Assist = o.jobs || o.serviceGone ? { ...assist, service: () => { if (o.serviceGone?.()) return null; const s = assist.service(); return s && o.jobs ? { ...s, jobs: o.jobs } : s; } } : assist;
  const client: AskClient = createAskClient({ services, assist: seen, ...(o.withStorage === false ? {} : { storage }), now: () => time.ms });
  const asked = (m: string): Array<Record<string, unknown>> => services.calls.filter((c) => c.method === m).map((c) => c.params as Record<string, unknown>);
  return { services, assist, client, storage, time, asked, store };
}
type Env = Awaited<ReturnType<typeof make>>;
const ready = async (e: Env): Promise<void> => { assert.equal(await e.client.focus(), 'ready'); };
const go = (e: Env, o: Partial<Parameters<AskClient['start']>[0]> = {}): ReturnType<AskClient['start']> => e.client.start({ text: SENTINEL, context: ctxOf([row('lib-1')]), trusted: true, ...o });
const push = async (e: Env, u: Record<string, unknown>): Promise<void> => { await e.assist.service()!.askUpdate({ askId: 'ask-1', ...u }, AI, { builtIn: true }); };

function proposal(askId: string | undefined, n: number): Proposal {
  return clean({ id: `p-${n}`, title: `Swap ${n}`, kind: 'edit', body: body(`b-${n}`, `Body ${n}`, fitOf(587, [3001])), skill: { kind: 'allV' }, consumer: AI, createdAt: NOW - n, ...(askId ? { askId, askedAt: NOW - 5000 } : {}) });
}

describe('gating: nothing is called until the view asks', () => {
  test('creating the client, starting and stopping the assist make no host call and no service call', async () => {
    const e = await make();
    assert.equal(e.client.availability(), 'unknown');
    assert.deepEqual(e.client.state(), { availability: 'unknown', ask: null, job: null });
    e.assist.stop();
    assert.deepEqual([e.services.availableCalls, e.services.calls, e.services.invocations], [0, [], []]);
  });
  test('without AI Chat a focus reads the list once and never calls askInfo; the field stays hidden', async () => {
    const e = await make({ aichat: false });
    assert.equal(await e.client.focus(), 'hidden');
    assert.equal(e.services.availableCalls, 1); assert.deepEqual(e.services.calls, []);
    assert.equal(await e.client.focus(), 'hidden');
    assert.equal(e.services.availableCalls, 1, 'at most once a minute');
  });
  test('askInfo is called on first focus and at most once a minute after that', async () => {
    const e = await make();
    assert.equal(await e.client.focus(), 'ready');
    assert.equal(e.asked('askInfo').length, 1);
    await e.client.focus(); await Promise.all([e.client.focus(), e.client.focus()]);
    assert.equal(e.asked('askInfo').length, 1); assert.equal(e.services.availableCalls, 1);
    e.time.ms += 59_000; await e.client.focus();
    assert.equal(e.asked('askInfo').length, 1);
    e.time.ms += 2_000; await e.client.focus();
    assert.equal(e.asked('askInfo').length, 2); assert.equal(e.services.availableCalls, 2);
  });
  test('ready false (no provider or off) hides the field; needsGesture is ignored (ready); the answer is re-read after a minute', async () => {
    let info: unknown = { ready: false, reason: 'no_provider', needsGesture: false };
    const e = await make({ answers: { askInfo: () => info } });
    assert.equal(await e.client.focus(), 'hidden');
    info = { ready: false, reason: 'off', needsGesture: false }; e.time.ms += 61_000;
    assert.equal(await e.client.focus(), 'hidden');
    info = { ready: true, needsGesture: true }; e.time.ms += 61_000;
    assert.equal(await e.client.focus(), 'ready');
    info = { ready: true, needsGesture: false }; e.time.ms += 61_000;
    assert.equal(await e.client.focus(), 'ready');
    info = 'garbage'; e.time.ms += 61_000;
    assert.equal(await e.client.focus(), 'hidden', 'an odd answer is not ready');
  });
  test('a thrown unavailable or not_permitted hides the field; another error keeps what was known', async () => {
    let fail: string | null = null;
    const e = await make({ answers: { askInfo: () => { if (fail) throw rejection(fail as never, 'x'); return { ready: true, needsGesture: false }; } } });
    assert.equal(await e.client.focus(), 'ready');
    fail = 'timeout'; e.time.ms += 61_000;
    assert.equal(await e.client.focus(), 'ready');
    fail = 'unavailable'; e.time.ms += 61_000;
    assert.equal(await e.client.focus(), 'hidden');
    fail = 'not_permitted'; e.time.ms += 61_000;
    assert.equal(await e.client.focus(), 'hidden');
  });
  test('detect() reads the listing once (the first gesture), calls no service, and leaves askInfo to the first focus', async () => {
    const e = await make();
    assert.equal(await e.client.detect(), true);
    assert.equal(e.client.listed(), true); assert.equal(e.client.availability(), 'unknown');
    assert.deepEqual([e.services.availableCalls, e.services.calls], [1, []]);
    assert.equal(await e.client.detect(), true); assert.equal(e.services.availableCalls, 1, 'once');
    assert.equal(await e.client.focus(), 'ready'); assert.equal(e.asked('askInfo').length, 1);
  });
  test('detect() without AI Chat: not listed, hidden, one read, nothing else', async () => {
    const e = await make({ aichat: false });
    assert.equal(await e.client.detect(), false);
    assert.deepEqual([e.client.listed(), e.client.availability(), e.services.availableCalls, e.services.calls], [false, 'hidden', 1, []]);
  });
  test('detect() with the ask ids of an earlier page stored goes on like focus (the ask may still run)', async () => {
    const storage = memoryStorage({ [ASKS_KEY]: { ids: ['ask-9'] } });
    const e = await make({ storage, answers: { askStatus: () => ({ state: 'running', step: 'Checking 2 fits' }) } });
    assert.equal(await e.client.detect(), true);
    assert.equal(e.asked('askInfo').length, 1); assert.deepEqual(e.asked('askStatus'), [{ askId: 'ask-9' }]);
    assert.equal(e.client.state().ask?.askId, 'ask-9'); assert.equal(e.client.state().ask?.state, 'running');
  });
  test('a hidden field starts nothing', async () => {
    const e = await make({ aichat: false });
    await e.client.focus();
    assert.deepEqual(await go(e), { status: 'refused', reason: 'hidden' });
    assert.deepEqual(e.services.calls, []);
  });
});

describe('start', () => {
  test('an untrusted start sends nothing; so does a start before the first focus', async () => {
    const e = await make();
    assert.deepEqual(await go(e), { status: 'refused', reason: 'hidden' });
    await ready(e);
    assert.deepEqual(await go(e, { trusted: false }), { status: 'refused', reason: 'untrusted' });
    assert.equal(e.asked('askStart').length, 0);
  });
  test('askStart carries the text and session tokens only; the ask is registered and its id (only) is stored', async () => {
    const e = await make();
    await ready(e);
    e.assist.share.share(CHAR_A.id);
    const ctx = ctxOf([row(`esi/${CHAR_A.id}/777`, CHAR_A.id), row('lib-1')], { kind: 'character', characterId: CHAR_A.id });
    const r = await go(e, { context: ctx });
    assert.deepEqual(r, { status: 'started', askId: 'ask-1' });
    const [p] = e.asked('askStart');
    assert.equal(p!['text'], SENTINEL);
    const wire = JSON.stringify(p);
    for (const bad of [String(CHAR_A.id), 'esi/', 'lib-1', 'Pilot Alpha Label', CHAR_A.name]) assert.ok(!wire.includes(bad), bad);
    assert.match((p!['fits'] as { refs: string[] }).refs[0]!, /^f_[0-9a-f]{16}$/);
    assert.match((p!['pilot'] as { ref: string }).ref, /^c_[0-9a-f]{16}$/);
    assert.equal(e.assist.service()!.asks.has('ask-1'), true);
    assert.deepEqual(e.client.state().ask, { askId: 'ask-1', state: 'running' });
    await e.client.settled();
    assert.deepEqual(e.storage.data.get(ASKS_KEY), { ids: ['ask-1'] });
    for (const w of e.storage.writes) assert.ok(!JSON.stringify(w).includes(SENTINEL));
    assert.equal(JSON.stringify([...e.storage.data]).includes(SENTINEL), false);
    assert.equal(JSON.stringify(e.client.state()).includes(SENTINEL), false, 'the client keeps no ask text');
  });
  test('Enter or a click is the only way: a pilot that is All 0 sends kind only; fits go as refs', async () => {
    const e = await make();
    await ready(e);
    await go(e, { context: askContext({ checked: [row('a'), row('b')], open: null }, null, { kind: 'allZero' }) });
    const [p] = e.asked('askStart');
    assert.deepEqual(p!['pilot'], { kind: 'allZero' });
    assert.equal((p!['fits'] as { refs: string[] }).refs.length, 2);
  });
  test('blocks send nothing: no selection, text empty or over 2,000, over 2,000 fits', async () => {
    const e = await make();
    await ready(e);
    for (const [o, block] of [
      [{ context: ctxOf([]) }, 'no_selection'], [{ text: '  ' }, 'empty_text'], [{ text: 'a'.repeat(2001) }, 'too_long'],
      [{ context: ctxOf(Array.from({ length: 2001 }, (_, i) => row(`f${i}`))) }, 'too_many'],
    ] as const) assert.deepEqual(await go(e, o), { status: 'refused', reason: 'blocked', block });
    assert.equal(e.asked('askStart').length, 0);
  });
  test('L7b: needsGesture is ignored: the field is ready and the start goes out', async () => {
    const e = await make({ answers: { askInfo: () => ({ ready: true, needsGesture: true }) } });
    assert.equal(await e.client.focus(), 'ready');
    assert.equal((await go(e)).status, 'started');
    assert.equal(e.asked('askStart').length, 1);
  });
  test('L7b: askStart and askReply carry the grant, askCancel (both paths) the revoke, askInfo and askStatus none', async () => {
    const e = await make({ answers: { askStatus: () => ({ state: 'running' }) } });
    await ready(e);
    await go(e);
    await push(e, { state: 'question', question: 'Which?' });
    assert.equal(await e.client.reply('this one', true), 'sent');
    await e.client.cancel();
    e.time.ms += 61_000; await go(e); await e.client.focus();                 // a running ask is rechecked: askStatus goes out
    assert.ok(e.asked('askStatus').length > 0, 'askStatus was called');
    const by = (m: string): unknown[] => e.services.calls.filter((c) => c.method === m).map((c) => c.gesture);
    assert.deepEqual(by('askStart'), ['grant', 'grant']); assert.deepEqual(by('askReply'), ['grant']); assert.deepEqual(by('askCancel'), ['revoke']);
    assert.ok(by('askInfo').length > 0 && by('askInfo').every((g) => g === undefined));
    for (const c of e.services.calls) if (c.method === 'askInfo' || c.method === 'askStatus') assert.equal('gesture' in c, false);
  });
  test('L7b: the orphan cancel (the service is gone after askStart answers) carries the revoke', async () => {
    let gone = false;
    const e = await make({ serviceGone: () => gone, answers: { askStart: () => { gone = true; return { status: 'started', askId: 'ask-1' }; } } });
    await ready(e);
    assert.deepEqual(await go(e), { status: 'failed' });
    assert.deepEqual(e.services.calls.filter((c) => c.method === 'askCancel').map((c) => [c.params, c.gesture]), [[{ askId: 'ask-1' }, 'revoke']]);
  });
  test('L7b: a restore cannot adopt a stored running ask while a new askStart is in flight', async () => {
    const wait = (): Promise<void> => new Promise((r) => setImmediate(r));
    let openStatus!: (v: unknown) => void; let openStart!: (v: unknown) => void;
    const e = await make({
      storage: memoryStorage({ [ASKS_KEY]: { ids: ['ask-a'] } }),
      answers: { askStatus: () => new Promise((r) => { openStatus = r; }), askStart: () => new Promise((r) => { openStart = r; }) },
    });
    const focusing = e.client.focus();
    for (let i = 0; i < 20 && e.client.availability() !== 'ready'; i++) await wait();
    for (let i = 0; i < 20 && e.asked('askStatus').length === 0; i++) await wait();
    assert.equal(e.client.availability(), 'ready'); assert.equal(e.asked('askStatus').length, 1);
    const started = go(e);
    openStatus({ state: 'running' }); await wait(); await wait();
    openStart({ status: 'started', askId: 'ask-1' });
    assert.deepEqual(await started, { status: 'started', askId: 'ask-1' });
    await focusing;
    assert.equal(e.assist.service()!.asks.has('ask-a'), false, 'ask-a was not adopted');
    assert.equal(e.client.state().ask!.askId, 'ask-1');
  });
  test('one ask at a time: a second start while one runs is refused without a call; after it ends a new one may start', async () => {
    const e = await make();
    await ready(e);
    await go(e);
    assert.deepEqual(await go(e), { status: 'refused', reason: 'busy' });
    assert.equal(e.asked('askStart').length, 1);
    await push(e, { state: 'done' });
    assert.equal((await go(e)).status, 'started');
    assert.equal(e.asked('askStart').length, 2);
  });
  test('two clicks in the same tick make one call', async () => {
    const e = await make();
    await ready(e);
    const [a, b] = await Promise.all([go(e), go(e)]);
    assert.deepEqual([a.status, b.status].sort(), ['refused', 'started']);
    assert.equal(e.asked('askStart').length, 1);
  });
  test('askStart statuses: busy and cap_reached are AQ-8, no_provider hides the field, needs_gesture is AQ-8, invalid is AQ-8; nothing is stored or registered', async () => {
    const cases: Array<[unknown, (e: Env) => void]> = [
      [{ status: 'busy' }, (e) => { assert.deepEqual(e.client.state().ask, { askId: '', state: 'failed', failKind: 'busy', reason: 'busy' }); }],
      [{ status: 'cap_reached' }, (e) => { assert.equal(e.client.state().ask!.failKind, 'cap_reached'); }],
      [{ status: 'no_provider' }, (e) => { assert.equal(e.client.availability(), 'hidden'); assert.equal(e.client.state().ask, null); }],
      [{ status: 'needs_gesture' }, (e) => { assert.equal(e.client.availability(), 'ready'); assert.deepEqual(e.client.state().ask, { askId: '', state: 'failed', failKind: 'other', reason: 'needs_gesture' }); }],
      [{ status: 'invalid', reason: 'text is too long' }, (e) => { assert.equal(e.client.state().ask!.state, 'failed'); assert.equal(e.client.state().ask!.reason, 'text is too long'); }],
    ];
    for (const [answer, check] of cases) {
      const e = await make({ answers: { askStart: () => answer } });
      await ready(e);
      const r = await go(e);
      assert.equal(r.status, 'failed', JSON.stringify(answer));
      check(e);
      assert.equal(e.storage.data.has(ASKS_KEY), false); assert.equal(e.assist.service()!.asks.has('ask-1'), false);
    }
  });
  test('askStart thrown: unavailable and not_permitted hide the field; others are AQ-8 with the code as reason', async () => {
    for (const code of ['unavailable', 'not_permitted'] as const) {
      const e = await make({ answers: { askStart: () => { throw rejection(code, 'x'); } } });
      await ready(e);
      assert.equal((await go(e)).status, 'failed'); assert.equal(e.client.availability(), 'hidden'); assert.equal(e.client.state().ask, null);
    }
    const t = await make({ answers: { askStart: () => { throw rejection('timeout', 'x'); } } });
    await ready(t);
    assert.equal((await go(t)).status, 'failed');
    assert.deepEqual(t.client.state().ask, { askId: '', state: 'failed', failKind: 'other', reason: 'timeout' });
    assert.equal(t.client.availability(), 'ready');
  });
  test('a failed start can be followed by a new one (the text stays in the field, the view keeps it)', async () => {
    let first = true;
    const e = await make({ answers: { askStart: () => { if (first) { first = false; return { status: 'busy' }; } return { status: 'started', askId: 'ask-1' }; } } });
    await ready(e);
    await go(e);
    assert.equal((await go(e)).status, 'started');
  });
});

describe('an ask over 50 fits sends one selection ref (plan L8-5)', () => {
  const many = (n: number): AskContext => ctxOf(Array.from({ length: n }, (_, i) => row(`lib-${i}`)));
  const sentRef = (e: Env): string => (e.asked('askStart').at(-1)!['fits'] as { refs: string[] }).refs[0]!;
  const read = (e: Env, selectionRef: string, consumer = AI) => e.assist.service()!.toolsCall({ tool: 'fit_evaluate_many', args: { selectionRef } }, consumer, { builtIn: true });

  test('51 fits: askStart carries one s_ ref; AI Chat reads it while the ask runs, nobody else does, and it is gone when the ask ends', async () => {
    const e = await make();
    await ready(e);
    assert.equal((await go(e, { context: many(51) })).status, 'started');
    const s = sentRef(e);
    assert.equal((e.asked('askStart')[0]!['fits'] as { refs: string[] }).refs.length, 1);
    assert.match(s, /^s_[0-9a-f]{16}$/);
    assert.ok(!JSON.stringify(e.asked('askStart')).includes('lib-'), 'no library id on the wire');
    const r = await read(e, s);
    assert.equal(r.status, 'ok'); assert.equal((r.data as { total: number }).total, 51);
    assert.equal((await read(e, s, 'dev.synthetic.other')).status, 'not_found');
    await push(e, { state: 'done', answer: 'x' });
    assert.equal((await read(e, s)).status, 'not_found');
    assert.equal(e.assist.refs.selection(s), null);
  });

  test('a Cancel ends the selection with the ask', async () => {
    const e = await make();
    await ready(e);
    await go(e, { context: many(51) });
    const s = sentRef(e);
    await e.client.cancel();
    assert.equal((await read(e, s)).status, 'not_found');
  });

  test('every failed start drops the selection it made: an askStart status, a thrown askStart, the service gone after started', async () => {
    let gone = false;
    const answers: Array<Answers['askStart']> = [() => ({ status: 'busy' }), () => { throw rejection('timeout', 'x'); }, () => ({ status: 'garbage' }), () => { gone = true; return { status: 'started', askId: 'ask-1' }; }];
    for (const askStart of answers) {
      gone = false;
      const e = await make({ answers: { askStart }, serviceGone: () => gone });
      await ready(e);
      assert.equal((await go(e, { context: many(51) })).status, 'failed');
      assert.equal(e.assist.refs.selection(sentRef(e)), null);
    }
  });

  test('a stop of the assist (start runs again) forgets every selection: a bound ref never comes back as a pending one another consumer could read', async () => {
    const e = await make();
    await ready(e);
    await go(e, { context: many(51) });
    const s = sentRef(e);
    const spare = e.assist.refs.selectionRef([{ id: 'lib-0', owner: null }]);
    assert.equal((await read(e, s)).status, 'ok');
    await e.assist.start(e.store);
    assert.equal(e.assist.refs.selection(s), null); assert.equal(e.assist.refs.selection(spare), null);
    assert.equal((await read(e, s, 'dev.synthetic.other')).status, 'not_found');
    assert.equal((await read(e, s)).status, 'not_found');
  });

  test('askStartParams that throws: no call, starting is cleared (the next start goes out) and the AQ-4 shares of this press are undone', async () => {
    const e = await make();
    await ready(e);
    const owned = ctxOf([row(`esi/${CHAR_A.id}/777`, CHAR_A.id), row('lib-1')], { kind: 'character', characterId: CHAR_B.id });
    const real = e.assist.refs.fitRef;
    e.assist.refs.fitRef = () => { throw new Error('synthetic'); };
    assert.deepEqual(await go(e, { context: owned, unshared: 'share', confirmed: [CHAR_A.id, CHAR_B.id] }), { status: 'failed' });
    assert.equal(e.asked('askStart').length, 0);
    assert.deepEqual(e.assist.state().shared, [], 'the shares of this press are undone');
    e.assist.refs.fitRef = real;
    assert.equal((await go(e)).status, 'started', 'not refused as busy');
  });

  test('askStartParams that throws after it made the selection (the pilot\'s ref): the selection is dropped, no call, the shares of this press are undone', async () => {
    const e = await make();
    await ready(e);
    const ctx = ctxOf(Array.from({ length: 51 }, (_, i) => row(`lib-${i}`)), { kind: 'character', characterId: CHAR_B.id });
    const made: string[] = [];
    const realSel = e.assist.refs.selectionRef, realChar = e.assist.refs.charRef;
    e.assist.refs.selectionRef = (fits) => { const s = realSel(fits); made.push(s); return s; };
    // one throw, inside askStartParams: after the selection is made (the share gate's own calls before and after go through)
    let thrown = false;
    e.assist.refs.charRef = (id) => { if (made.length > 0 && !thrown) { thrown = true; throw new Error('synthetic'); } return realChar(id); };
    assert.deepEqual(await go(e, { context: ctx, unshared: 'share', confirmed: [CHAR_B.id] }), { status: 'failed' });
    assert.equal(made.length, 1, 'the selection was made before the throw');
    assert.ok(thrown);
    assert.equal(e.asked('askStart').length, 0);
    assert.equal(e.assist.refs.selection(made[0]!), null, 'the made selection is dropped');
    assert.deepEqual(e.assist.state().shared, []);
    e.assist.refs.selectionRef = realSel; e.assist.refs.charRef = realChar;
  });

  test('50 fits: 50 f_ refs, no selection is made and none is bound', async () => {
    const e = await make();
    await ready(e);
    assert.equal((await go(e, { context: many(50) })).status, 'started');
    const refs = (e.asked('askStart')[0]!['fits'] as { refs: string[] }).refs;
    assert.equal(refs.length, 50);
    assert.ok(refs.every((r) => /^f_[0-9a-f]{16}$/.test(r)));
  });
});

describe('AQ-4: nothing is sent before the choice', () => {
  const owned = (): AskContext => ctxOf([row(`esi/${CHAR_A.id}/777`, CHAR_A.id), row('lib-1')], { kind: 'character', characterId: CHAR_B.id });
  test('an unshared pilot or fit owner asks first: needs_choice, no call; the ids are page-memory ids', async () => {
    const e = await make();
    await ready(e);
    assert.deepEqual(await go(e, { context: owned() }), { status: 'needs_choice', characterIds: [CHAR_A.id, CHAR_B.id].sort((a, b) => a - b) });
    assert.equal(e.asked('askStart').length, 0); assert.deepEqual(e.assist.state().shared, []);
    assert.equal(e.client.state().ask, null);
  });
  test('Share until Fit manager closes: shares them, then sends with the character ref', async () => {
    const e = await make();
    await ready(e);
    assert.equal((await go(e, { context: owned(), unshared: 'share', confirmed: [CHAR_A.id, CHAR_B.id] })).status, 'started');
    assert.equal(e.assist.share.isShared(CHAR_A.id), true); assert.equal(e.assist.share.isShared(CHAR_B.id), true);
    assert.equal(e.assist.state().shareNeeded, true);
    const [p] = e.asked('askStart');
    assert.equal((p!['pilot'] as { kind: string }).kind, 'character'); assert.equal((p!['fits'] as { refs: string[] }).refs.length, 2);
  });
  test('Ask without them: All skills V and the in-game fit out; nobody is shared', async () => {
    const e = await make();
    await ready(e);
    assert.equal((await go(e, { context: owned(), unshared: 'without' })).status, 'started');
    const [p] = e.asked('askStart');
    assert.deepEqual(p!['pilot'], { kind: 'allV' }); assert.equal((p!['fits'] as { refs: string[] }).refs.length, 1);
    assert.deepEqual(e.assist.state().shared, []);
  });
  test('without them with nothing left to ask about is blocked (AQ-2), still no call', async () => {
    const e = await make();
    await ready(e);
    const r = await go(e, { context: ctxOf([row(`esi/${CHAR_A.id}/777`, CHAR_A.id)]), unshared: 'without' });
    assert.deepEqual(r, { status: 'refused', reason: 'blocked', block: 'no_selection' });
    assert.equal(e.asked('askStart').length, 0);
  });
  test('an untrusted "share" shares nothing', async () => {
    const e = await make();
    await ready(e);
    assert.deepEqual(await go(e, { context: owned(), unshared: 'share', confirmed: [CHAR_A.id, CHAR_B.id], trusted: false }), { status: 'refused', reason: 'untrusted' });
    assert.deepEqual(e.assist.state().shared, []);
  });
  test('characters shared already need no question', async () => {
    const e = await make();
    await ready(e);
    e.assist.share.share(CHAR_A.id); e.assist.share.share(CHAR_B.id);
    assert.equal((await go(e, { context: owned() })).status, 'started');
  });
});

describe('updates, replies and the end of an ask', () => {
  const started = async (o: Parameters<typeof make>[0] = {}): Promise<Env> => { const e = await make(o); await ready(e); await go(e); return e; };
  test('updates map to AQ states and reach the client state', async () => {
    const e = await started();
    let heard = 0; e.client.subscribe(() => { heard++; });
    await push(e, { state: 'running', step: 'Checking 3 fits' });
    assert.deepEqual(e.client.state().ask, { askId: 'ask-1', state: 'running', step: 'Checking 3 fits' });
    await push(e, { state: 'question', question: 'Keep DPS?' });
    assert.equal(e.client.state().ask!.state, 'question'); assert.equal(e.client.state().ask!.question, 'Keep DPS?');
    assert.ok(heard >= 2);
  });
  test('Reply: an untrusted reply sends nothing; a trusted one sends askReply and runs again; an empty reply goes on without an answer', async () => {
    const e = await started();
    await push(e, { state: 'question', question: 'Keep DPS?' });
    assert.equal(await e.client.reply('Keep both', false), 'refused');
    assert.equal(e.asked('askReply').length, 0);
    assert.equal(await e.client.reply('Keep both', true), 'sent');
    assert.deepEqual(e.asked('askReply'), [{ askId: 'ask-1', text: 'Keep both' }]);
    assert.equal(e.client.state().ask!.state, 'running');
    assert.equal(await e.client.reply('again', true), 'refused', 'only while a question is open');
    await push(e, { state: 'question', question: 'Again?' });
    assert.equal(await e.client.reply('', true), 'sent');
    assert.deepEqual(e.asked('askReply')[1], { askId: 'ask-1', text: '' });
    await push(e, { state: 'question', question: 'Once more?' });
    assert.equal(await e.client.reply('b'.repeat(2001), true), 'refused');
  });
  test('L7b review L2: one askReply at a time: a second reply while the first is on its way is refused and sends nothing; a failed reply frees the next one', { timeout: 5000 }, async () => {
    let release!: (v: unknown) => void;
    let hold = true;
    let fail = false;
    const e = await started({ answers: { askReply: () => (fail ? Promise.reject(rejection('timeout' as never, 'slow')) : hold ? new Promise((r) => { release = r; }) : { status: 'ok' }) } });
    await push(e, { state: 'question', question: 'Keep DPS?' });
    const first = e.client.reply('Keep both', true);
    const second = e.client.reply('Keep both', true), third = e.client.reply('', true);
    assert.deepEqual([await second, await third], ['refused', 'refused']);
    assert.equal(e.asked('askReply').length, 1, 'one call while the first is on its way');
    release({ status: 'ok' });
    assert.equal(await first, 'sent');
    assert.equal(e.client.state().ask!.state, 'running');
    await push(e, { state: 'question', question: 'Again?' });
    hold = false; fail = true;
    assert.equal(await e.client.reply('x', true), 'failed');
    fail = false;
    assert.equal(await e.client.reply('y', true), 'sent', 'the lock lifts when a reply fails');
    assert.deepEqual(e.asked('askReply').map((p) => p['text']), ['Keep both', 'x', 'y']);
  });
  test('Reply to an ask AI Chat no longer knows is AQ-14', async () => {
    const e = await started({ answers: { askReply: () => ({ status: 'unknown_ask' }) } });
    await push(e, { state: 'question', question: 'Keep DPS?' });
    assert.equal(await e.client.reply('x', true), 'stopped');
    assert.equal(e.client.state().ask!.state, 'stopped');
    assert.deepEqual(await e.client.settled().then(() => readAskIds(e.storage)), []);
  });
  test('done is AQ-10 with its answer; the proposals of that ask are the ones grouped under its id', async () => {
    const e = await started();
    await push(e, { state: 'done', answer: 'Use the second one' });
    assert.equal(e.client.state().ask!.state, 'done'); assert.equal(e.client.state().ask!.answer, 'Use the second one');
    assert.deepEqual(await e.client.settled().then(() => readAskIds(e.storage)), [], 'a finished ask leaves asks:v1');
    assert.deepEqual(e.client.proposals(), []);
  });
  test('proposals arriving by the service are grouped by askId; the client lists those of its ask', async () => {
    const e = await started();
    const svc = e.assist.service()!;
    const eft = '[Rifter, Swap]\nGyrostabilizer II\n\n1MN Afterburner II\n\n\n';
    for (const askId of ['ask-1', 'ask-1', undefined]) assert.equal((await svc.proposalSubmit({ title: 'T', kind: 'edit', eft, ...(askId ? { askId } : {}) }, AI, { builtIn: true })).status, 'queued');
    assert.equal(e.client.proposals().length, 2);
    assert.ok(e.client.proposals().every((p) => p.askId === 'ask-1'));
    assert.deepEqual(e.client.groups().map((g) => [g.askId, g.items.length]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))), [['ask-1', 2], [null, 1]]);
  });
  test('failed: cap_reached is its own kind (R25); the reasons of the list are quoted as sent; the id leaves asks:v1', async () => {
    const e = await started();
    await push(e, { state: 'failed', reason: 'cap_reached' });
    assert.equal(e.client.state().ask!.failKind, 'cap_reached');
    assert.deepEqual(await e.client.settled().then(() => readAskIds(e.storage)), []);
    for (const reason of ['Fit manager tools are not available now', 'Stopped after too many steps', 'The request was stopped', 'The request failed']) {
      const x = await started();
      await push(x, { state: 'failed', reason });
      assert.deepEqual([x.client.state().ask!.state, x.client.state().ask!.failKind, x.client.state().ask!.reason], ['failed', 'other', reason]);
    }
  });
  test('a job update is AQ-7; refreshJob reads the job\'s own counts; a failed read keeps the last ones', async () => {
    let live = true;
    const counts = { state: 'running', total: 12, done: 5, withFit: 3, noFit: 2 };
    const e = await started({ jobs: { counts: async (id) => (live && id === 'j_1' ? counts : null), cancel: async () => true } });
    assert.equal(await e.client.refreshJob(), null, 'no job yet');
    await push(e, { state: 'running', step: 'Converting 4 fits', jobId: 'j_1' });
    await new Promise((r) => setImmediate(r));
    assert.equal(e.client.state().ask!.state, 'job');
    assert.deepEqual(e.client.state().job, counts);
    counts.done = 8;
    assert.equal((await e.client.refreshJob())!.done, 8);
    live = false;
    assert.equal(await e.client.refreshJob(), null);
    assert.equal(e.client.state().job!.done, 8);
  });
});

describe('Cancel', () => {
  test('AQ-11 at once; the ask ends on this side (no more proposals), askCancel is sent, the job is stopped, the id leaves asks:v1; arrived proposals stay', async () => {
    const stopped: string[] = [];
    const e = await make({ jobs: { counts: async () => null, cancel: async (id) => { stopped.push(id); return true; } } });
    await ready(e); await go(e);
    const svc = e.assist.service()!;
    const eft = '[Rifter, Swap]\nGyrostabilizer II\n\n1MN Afterburner II\n\n\n';
    await svc.proposalSubmit({ title: 'T', kind: 'edit', eft, askId: 'ask-1' }, AI, { builtIn: true });
    await push(e, { state: 'running', step: 'Converting 4 fits', jobId: 'j_1' });
    await e.client.cancel();
    assert.equal(e.client.state().ask!.state, 'cancelled');
    assert.deepEqual(e.asked('askCancel'), [{ askId: 'ask-1' }]);
    assert.deepEqual(stopped, ['j_1']);
    assert.deepEqual(await e.client.settled().then(() => readAskIds(e.storage)), []);
    assert.deepEqual(await svc.proposalSubmit({ title: 'T', kind: 'edit', eft, askId: 'ask-1' }, AI, { builtIn: true }), { status: 'invalid', reason: 'unknown_ask' });
    assert.equal(e.assist.state().inbox.length, 1, 'what arrived stays');
    // the forced failed update of AI Chat does not turn `cancelled` into `failed`
    await push(e, { state: 'failed', reason: 'cancelled', jobId: 'j_1' });
    assert.equal(e.client.state().ask!.state, 'cancelled');
    await push(e, { state: 'running', step: 'late' });
    assert.equal(e.client.state().ask!.state, 'cancelled');
  });
  test('a failing askCancel call does not undo the Cancel; Cancel with nothing running does nothing', async () => {
    const e = await make({ answers: { askCancel: () => { throw rejection('unavailable', 'gone'); } } });
    await ready(e);
    await e.client.cancel();
    assert.equal(e.asked('askCancel').length, 0); assert.equal(e.client.state().ask, null);
    await go(e);
    await e.client.cancel();
    assert.equal(e.client.state().ask!.state, 'cancelled');
  });
  test('after Cancel (or done) a new ask may start; dismiss clears the finished view', async () => {
    const e = await make();
    await ready(e); await go(e);
    await e.client.cancel();
    e.client.dismiss();
    assert.equal(e.client.state().ask, null);
    assert.equal((await go(e)).status, 'started');
  });
});

describe('persistence: asks:v1 holds ids only', () => {
  test('the id is added on start (the key holds `ids` and nothing else); at most the newest 20 are read; odd stored values read as none', async () => {
    const e = await make();
    await ready(e); await go(e);
    await e.client.settled();
    assert.deepEqual(Object.keys(e.storage.data.get(ASKS_KEY) as object), ['ids']);
    assert.deepEqual((e.storage.data.get(ASKS_KEY) as { ids: string[] }).ids, ['ask-1']);
    const many = memoryStorage({ [ASKS_KEY]: { ids: Array.from({ length: 25 }, (_, i) => `old-${i}`), text: SENTINEL } });
    const kept = await readAskIds(many);
    assert.equal(kept.length, 20); assert.equal(kept[0], 'old-5'); assert.equal(kept[19], 'old-24');
    for (const odd of [null, 5, 'x', { ids: 'a' }, { ids: [1, null, 'ok', ''] }, []]) assert.ok(Array.isArray(await readAskIds(memoryStorage({ [ASKS_KEY]: odd }))));
    assert.deepEqual(await readAskIds(memoryStorage({ [ASKS_KEY]: { ids: [1, null, 'ok', ''] } })), ['ok']);
    assert.deepEqual(await readAskIds(undefined), []);
  });
  test('no storage namespace: everything still works and nothing throws', async () => {
    const e = await make({ withStorage: false });
    await ready(e);
    assert.equal((await go(e)).status, 'started');
    await push(e, { state: 'done' });
    assert.equal(e.client.state().ask!.state, 'done');
  });
  test('a storage that throws never breaks an ask', async () => {
    const bad = { get: async () => { throw new Error('boom'); }, set: async () => { throw new Error('boom'); } };
    const e = await make();
    const client = createAskClient({ services: e.services, assist: e.assist, storage: bad, now: () => e.time.ms });
    await client.focus();
    assert.equal((await client.start({ text: 'x', context: ctxOf([row('lib-1')]), trusted: true })).status, 'started');
  });
});

describe('restart path', () => {
  test('first focus asks askStatus once per stored id: a running ask is taken up again (registered, its updates and proposals flow), the others are pruned', async () => {
    const status: Record<string, unknown> = { 'ask-a': { state: 'running', step: 'Checking 2 fits' }, 'ask-b': { state: 'done', answer: 'x' } };
    const e = await make({ storage: memoryStorage({ [ASKS_KEY]: { ids: ['ask-b', 'ask-a'] } }), answers: { askStatus: (p) => status[p['askId'] as string] } });
    assert.equal(e.services.calls.length, 0, 'start calls nothing');
    await ready(e);
    assert.deepEqual(e.asked('askStatus').map((p) => p['askId']).sort(), ['ask-a', 'ask-b']);
    assert.deepEqual(e.client.state().ask, { askId: 'ask-a', state: 'running', step: 'Checking 2 fits' });
    assert.equal(e.assist.service()!.asks.has('ask-a'), true);
    assert.deepEqual(await e.client.settled().then(() => readAskIds(e.storage)), ['ask-a']);
    await e.assist.service()!.askUpdate({ askId: 'ask-a', state: 'question', question: 'Keep DPS?' }, AI, { builtIn: true });
    assert.equal(e.client.state().ask!.state, 'question');
    assert.equal(await e.client.focus(), 'ready'); assert.equal(e.asked('askStatus').length, 2, 'once per page');
  });
  test('unknown to AI Chat (a not_found, a thrown error or an odd state) is AQ-14; the id is pruned', async () => {
    for (const answer of [() => { throw rejection('not_found', 'x'); }, () => ({ state: 'failed', reason: 'unknown_ask' }), () => ({ state: 'unknown' }), () => 5, () => { throw rejection('unavailable', 'x'); }]) {
      const e = await make({ storage: memoryStorage({ [ASKS_KEY]: { ids: ['ask-z'] } }), answers: { askStatus: answer } });
      await ready(e);
      assert.equal(e.client.state().ask!.state, 'stopped');
      assert.deepEqual(await e.client.settled().then(() => readAskIds(e.storage)), []);
      assert.equal(e.assist.service()!.asks.has('ask-z'), false);
    }
  });
  test('a stored ask that ended while the page was away is not shown; without stored ids no askStatus is called', async () => {
    const e = await make({ storage: memoryStorage({ [ASKS_KEY]: { ids: ['ask-d'] } }), answers: { askStatus: () => ({ state: 'failed', reason: 'The request failed' }) } });
    await ready(e);
    assert.equal(e.client.state().ask, null);
    assert.deepEqual(await e.client.settled().then(() => readAskIds(e.storage)), []);
    const f = await make();
    await ready(f);
    assert.equal(f.asked('askStatus').length, 0);
  });
  test('no AI Chat listed: stored ids are not looked up (no service call) and stay for a later page', async () => {
    const e = await make({ aichat: false, storage: memoryStorage({ [ASKS_KEY]: { ids: ['ask-a'] } }) });
    await e.client.focus();
    assert.deepEqual(e.services.calls, []);
  });
  test('a running ask is checked again on a later focus (a minute on): gone is AQ-14', async () => {
    let known = true;
    const e = await make({ answers: { askStatus: () => { if (!known) return { state: 'failed', reason: 'unknown_ask' }; return { state: 'running' }; } } });
    await ready(e); await go(e);
    known = false; e.time.ms += 61_000;
    await e.client.focus();
    assert.equal(e.client.state().ask!.state, 'stopped');
    assert.deepEqual(await e.client.settled().then(() => readAskIds(e.storage)), []);
  });
});

describe('quiet', () => {
  test('a full ask writes nothing to the console and the text is in no stored value', async () => {
    const calls: unknown[][] = [];
    const orig = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
    for (const k of Object.keys(orig) as Array<keyof typeof orig>) console[k] = (...a: unknown[]): void => { calls.push(a); };
    try {
      const e = await make();
      await ready(e); await go(e);
      await push(e, { state: 'question', question: 'Q' });
      await e.client.reply(SENTINEL, true);
      await push(e, { state: 'done', answer: 'A' });
      e.client.stop();
      assert.equal(JSON.stringify([...e.storage.data]).includes(SENTINEL), false);
    } finally { Object.assign(console, orig); }
    assert.deepEqual(calls, []);
  });
});

describe('review fixes (T12 follow-up)', () => {
  const owned = (pilot: number): AskContext => ctxOf([row('lib-1')], { kind: 'character', characterId: pilot });
  test('1a: a recheck during a batch keeps AQ-7 (askStatus has no jobId)', async () => {
    const e = await make({ answers: { askStatus: () => ({ state: 'running', step: 'Converting 4 fits' }) }, jobs: { counts: async () => ({ state: 'running', total: 4, done: 1, withFit: 0, noFit: 0 }), cancel: async () => true } });
    await ready(e); await go(e);
    await push(e, { state: 'running', step: 'Converting 4 fits', jobId: 'j_1' });
    assert.equal(e.client.state().ask!.state, 'job');
    e.time.ms += 61_000; await e.client.focus();
    assert.equal(e.asked('askStatus').length, 1);
    assert.equal(e.client.state().ask!.state, 'job'); assert.equal(e.client.state().ask!.jobId, 'j_1');
  });
  test('1b: a final state taken from askStatus is never moved back by an older push; the registry entry is dropped; a new start works', async () => {
    const e = await make({ answers: { askStatus: () => ({ state: 'done', answer: 'Lost push' }) } });
    await ready(e); await go(e);
    await push(e, { state: 'running', step: 'Checking 1 fit' });
    e.time.ms += 61_000; await e.client.focus();
    assert.equal(e.client.state().ask!.state, 'done');
    e.assist.share.share(CHAR_A.id);                                                // any assist emit re-reads the older push
    await e.assist.service()!.proposalSubmit({ title: 'T', kind: 'edit', eft: '[Rifter, Swap]\nGyrostabilizer II\n\n1MN Afterburner II\n\n\n' }, AI, { builtIn: true });
    assert.equal(e.client.state().ask!.state, 'done');
    assert.equal(e.assist.service()!.asks.has('ask-1'), false);
    assert.equal((await go(e)).status, 'started');
  });
  test('2: AQ-14 on the real contract (failed + unknown_ask) in a recheck; AI Chat gone or askInfo unavailable ends the ask view, the id and the registry entry', async () => {
    for (const how of ['unlisted', 'unavailable', 'notready'] as const) {
      let info: () => unknown = () => ({ ready: true, needsGesture: false });
      const e = await make({ answers: { askInfo: () => info() } });
      await ready(e); await go(e);
      e.time.ms += 61_000;
      if (how === 'unlisted') delete e.services.listed['evecyno.aichat'];
      else if (how === 'unavailable') info = () => { throw rejection('unavailable', 'x'); };
      else info = () => ({ ready: false, reason: 'off', needsGesture: false });
      await e.client.focus();
      assert.equal(e.client.state().ask!.state, 'stopped', how);
      await e.client.settled();
      assert.deepEqual(await readAskIds(e.storage), []);
      const r = await e.assist.service()!.proposalSubmit({ title: 'T', kind: 'edit', eft: '[Rifter, Swap]\nGyrostabilizer II\n\n1MN Afterburner II\n\n\n', askId: 'ask-1' }, AI, { builtIn: true });
      assert.deepEqual(r, { status: 'invalid', reason: 'unknown_ask' });
    }
  });
  test('3: Share applies only to the ids AQ-4 showed; a grown set asks again and shares nothing', async () => {
    const e = await make();
    await ready(e);
    const shown = await go(e, { context: owned(CHAR_A.id) });
    assert.deepEqual(shown, { status: 'needs_choice', characterIds: [CHAR_A.id] });
    const r = await go(e, { context: owned(CHAR_B.id), unshared: 'share', confirmed: [CHAR_A.id] });
    assert.deepEqual(r, { status: 'needs_choice', characterIds: [CHAR_B.id] });
    assert.deepEqual(e.assist.state().shared, []); assert.equal(e.asked('askStart').length, 0);
    assert.deepEqual(await go(e, { context: owned(CHAR_B.id), unshared: 'share' }), { status: 'needs_choice', characterIds: [CHAR_B.id] }, 'no confirmed ids: ask again');
    assert.equal((await go(e, { context: owned(CHAR_B.id), unshared: 'share', confirmed: [CHAR_B.id] })).status, 'started');
    assert.equal(e.assist.share.isShared(CHAR_B.id), true);
  });
  test('4: a focus before the assist has a service keeps the stored ask for the next focus; the restored ask keeps its asked time', async () => {
    const stored = { ...proposal('ask-a', 1), askedAt: NOW - 123_000 };
    const e = await make({ startAssist: false, storage: memoryStorage({ [ASKS_KEY]: { ids: ['ask-a'] } }), answers: { askStatus: () => ({ state: 'running' }) }, seed: [stored] });
    assert.equal(await e.client.focus(), 'ready');
    assert.equal(e.client.state().ask, null);
    assert.deepEqual(await readAskIds(e.storage), ['ask-a'], 'not dropped');
    await e.assist.start(e.store);
    assert.equal(await e.client.focus(), 'ready');
    assert.deepEqual(e.client.state().ask, { askId: 'ask-a', state: 'running' });
    const sub = (extra: Record<string, unknown> = {}) => e.assist.service()!.proposalSubmit({ title: 'T', kind: 'edit', eft: '[Rifter, Swap]\nGyrostabilizer II\n\n1MN Afterburner II\n\n\n', askId: 'ask-a', ...extra }, AI, { builtIn: true });
    // an ask taken up after a reload lost its record of what it read: when AI Chat saw character data it is refused, whoever is shared now
    e.assist.share.share(90000001);
    assert.equal((await sub({ characterRefs: [] })).status, 'invalid');
    const r = await sub();
    assert.equal(r.status, 'queued');
    assert.equal(e.assist.state().inbox.find((p) => p.askId === 'ask-a' && p.id !== stored.id)!.askedAt, NOW - 123_000);
  });
  test('6: a start that fails unshares those just shared; a started answer with the service gone cancels the orphan', async () => {
    const e = await make({ answers: { askStart: () => ({ status: 'busy' }) } });
    await ready(e);
    assert.equal((await go(e, { context: owned(CHAR_A.id), unshared: 'share', confirmed: [CHAR_A.id] })).status, 'failed');
    assert.equal(e.assist.share.isShared(CHAR_A.id), false);
    const t = await make({ answers: { askStart: () => { throw rejection('timeout', 'x'); } } });
    await ready(t);
    await go(t, { context: owned(CHAR_A.id), unshared: 'share', confirmed: [CHAR_A.id] });
    assert.equal(t.assist.share.isShared(CHAR_A.id), false);
    const holder: { e?: Env } = {};
    const o = await make({ answers: { askStart: () => { holder.e!.assist.stop(); return { status: 'started', askId: 'ask-9' }; } } });
    holder.e = o;
    await ready(o);
    assert.equal((await go(o)).status, 'failed');
    assert.deepEqual(o.asked('askCancel'), [{ askId: 'ask-9' }]);
  });
  test('6b: shares that existed before the start are kept when the start fails', async () => {
    const e = await make({ answers: { askStart: () => ({ status: 'busy' }) } });
    await ready(e);
    e.assist.share.share(CHAR_A.id);
    await go(e, { context: owned(CHAR_A.id) });
    assert.equal(e.assist.share.isShared(CHAR_A.id), true);
  });
});
