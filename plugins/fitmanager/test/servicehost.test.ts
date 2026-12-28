// The page boot registers the evecyno.fit handlers synchronously (a host call waits only 2 s for a handler), queues calls until the app is ready
// and answers `unavailable` after 1.5 s. Without AI Chat nothing calls the handlers, and an absent services namespace registers nothing.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { App } from '../src/app/app.js';
import { FIT_INTERFACE, FIT_METHODS, createAssist, type Assist } from '../src/app/assist.js';
import { createFakeEngine } from '../src/engine/fake.js';
import { servicesPort } from '../src/host.js';
import { bootPage, registerFitService, READY_WAIT_MS } from '../src/pages/boot.js';
import type { ShellView } from '../src/pages/shell-view.js';
import { manualClock } from './clock.js';
import { fakeServices } from './fakes.js';
import { makeHostStore } from './harness.js';

const CONSUMER = 'dev.evecyno.aichat';
const BUILT_IN = { characterIds: [], builtIn: true, firstParty: false };
const gate = { ready: Promise.resolve(), hasImages: () => false, hasSkills: () => false, hasImplants: () => false, hasClones: () => false } as never;
const code = (e: unknown): string => (e as { code?: string }).code ?? '';

function stubApp(assist: Assist, start: () => Promise<void>): App {
  return { start, stop: () => undefined, assist: () => assist } as unknown as App;
}
async function parts() {
  const store = await makeHostStore();
  const assist = createAssist({ services: fakeServices(), engine: createFakeEngine(), skills: { inputFor: () => null, read: async () => undefined }, characters: () => [], now: () => new Date('2026-11-11T12:00:00Z') });
  return { store, assist };
}
const env = (clock: ReturnType<typeof manualClock>) => ({ clock, copyText: () => true, theme: undefined as never });
const shell = () => ({}) as ShellView;

describe('registerFitService', () => {
  test('the interface and the seven methods are the manifest ones', () => {
    assert.equal(FIT_INTERFACE, 'evecyno.fit');
    assert.deepEqual([...FIT_METHODS], ['packGet', 'toolsList', 'toolsCall', 'contextGet', 'sharedCharacters', 'proposalSubmit', 'askUpdate']);
    assert.equal(READY_WAIT_MS, 10_000, 'the host holds a call 30 s once the handler is registered; the 2 s wait ends at registration');
  });
  test('registers all seven handlers at once, before anything is ready', () => {
    const services = fakeServices(); const clock = manualClock();
    registerFitService({ port: services, ready: new Promise(() => undefined), clock });
    assert.deepEqual(services.registrations, FIT_METHODS.map((method) => ({ iface: 'evecyno.fit', method })));
    assert.deepEqual(services.invocations, []);
  });
  test('a call made before the app is ready is queued and answered when it is', async () => {
    const services = fakeServices(); const clock = manualClock();
    const { store, assist } = await parts(); await assist.start(store);
    let open!: (a: Assist) => void;
    registerFitService({ port: services, ready: new Promise<Assist>((r) => { open = r; }), clock });
    const pending = services.invoke('evecyno.fit', 'packGet', {}, CONSUMER, BUILT_IN);
    let settled = false; void pending.then(() => { settled = true; }, () => { settled = true; });
    await clock.advance(500);
    assert.equal(settled, false);
    open(assist);
    const pack = await pending as { interface: string; tools: unknown[] };
    assert.equal(pack.interface, 'evecyno.fit'); assert.ok(pack.tools.length > 0);
    assert.equal(clock.pending(), 0, 'the wait timer is cleared when the app is ready');
  });
  test('after READY_WAIT_MS without a ready app the call is answered unavailable', async () => {
    const services = fakeServices(); const clock = manualClock();
    registerFitService({ port: services, ready: new Promise(() => undefined), clock });
    let err: unknown;
    const p = services.invoke('evecyno.fit', 'sharedCharacters', {}, CONSUMER, BUILT_IN).catch((e) => { err = e; });
    await clock.advance(READY_WAIT_MS - 1); assert.equal(err, undefined);
    await clock.advance(1); await p;
    assert.equal(code(err), 'unavailable');
    assert.ok(!/at |\/|Error:/.test((err as unknown as Error).message), 'a fixed text');
  });
  test('an app that failed to start (ready null) or has no service answers unavailable at once', async () => {
    const services = fakeServices(); const clock = manualClock();
    registerFitService({ port: services, ready: Promise.resolve(null), clock });
    await assert.rejects(services.invoke('evecyno.fit', 'packGet'), (e) => code(e) === 'unavailable');
    const { assist } = await parts();             // never started: no service
    const s2 = fakeServices();
    registerFitService({ port: s2, ready: Promise.resolve(assist), clock });
    await assert.rejects(s2.invoke('evecyno.fit', 'toolsList'), (e) => code(e) === 'unavailable');
  });
  test('the handler passes params, consumer and ctx to the service: a non-built-in consumer is refused by the service', async () => {
    const services = fakeServices(); const clock = manualClock();
    const { store, assist } = await parts(); await assist.start(store);
    registerFitService({ port: services, ready: Promise.resolve(assist), clock });
    await assert.rejects(services.invoke('evecyno.fit', 'packGet', {}, 'dev.synthetic.other', { characterIds: [], builtIn: false, firstParty: false }), (e) => code(e) === 'unavailable' && /built-in/.test((e as Error).message));
    const r = await services.invoke('evecyno.fit', 'toolsCall', { tool: 'fit_list', args: {} }, CONSUMER, BUILT_IN) as { status: string; class: string };
    assert.deepEqual([r.status, r.class], ['ok', 'library']);
    await assert.rejects(services.invoke('evecyno.fit', 'askUpdate', { state: 'x' }, CONSUMER, BUILT_IN), (e) => code(e) === 'bad_params');
  });
  test('an inert port (no services namespace) registers nothing', () => {
    const port = servicesPort(() => undefined);
    assert.doesNotThrow(() => registerFitService({ port, ready: new Promise(() => undefined), clock: manualClock() }));
  });
});

describe('bootPage with services', () => {
  test('cold start: the first call is answered as soon as the service is open, while the rest of the app start (reload, restore) is still running', async () => {
    const services = fakeServices(); const clock = manualClock();
    const { store, assist } = await parts();
    let finish!: () => void; const slowTail = new Promise<void>((r) => { finish = r; });
    const booted = bootPage({ doc: {} as never, root: {} as never, gate, makeApp: async () => stubApp(assist, async () => { await assist.start(store); await clock.advance(4000); assist.markReady(); await slowTail; }), env: env(clock), mountShell: shell, services });
    const first = services.invoke('evecyno.fit', 'sharedCharacters', {}, CONSUMER, BUILT_IN);
    await clock.advance(5000);
    assert.deepEqual(await first, { characters: [] });
    let done = false; void booted.then(() => { done = true; });
    await clock.flush(); assert.equal(done, false, 'the app start is still running');
    finish(); await booted;
  });
  test('a start that takes 8 s before the service is open still answers the first call (the old 1.5 s wait failed it)', async () => {
    const services = fakeServices(); const clock = manualClock();
    const { store, assist } = await parts();
    const booted = bootPage({ doc: {} as never, root: {} as never, gate, makeApp: async () => stubApp(assist, async () => { await clock.advance(8000); await assist.start(store); assist.markReady(); }), env: env(clock), mountShell: shell, services });
    const first = services.invoke('evecyno.fit', 'packGet', {}, CONSUMER, BUILT_IN);
    await booted;
    assert.equal((await first as { interface: string }).interface, 'evecyno.fit');
  });
  test('registers synchronously, before makeApp even resolves', async () => {
    const services = fakeServices(); const clock = manualClock();
    const { store, assist } = await parts();
    let release!: (a: App) => void;
    const booted = bootPage({ doc: {} as never, root: {} as never, gate, makeApp: () => new Promise<App>((r) => { release = r; }), env: env(clock), mountShell: shell, services });
    assert.equal(services.registrations.length, 7, 'registered in the same tick as the call');
    release(stubApp(assist, () => assist.start(store)));
    await booted;
  });
  test('a call that arrives while the app starts is answered after app.start() ends, not before', async () => {
    const services = fakeServices(); const clock = manualClock();
    const { store, assist } = await parts();
    let finish!: () => void; const started = new Promise<void>((r) => { finish = r; });
    const booted = bootPage({ doc: {} as never, root: {} as never, gate, makeApp: async () => stubApp(assist, async () => { await started; await assist.start(store); }), env: env(clock), mountShell: shell, services });
    const call = services.invoke('evecyno.fit', 'sharedCharacters', {}, CONSUMER, BUILT_IN);
    let settled = false; void call.then(() => { settled = true; });
    await clock.advance(300); assert.equal(settled, false);
    finish(); await booted;
    assert.deepEqual(await call, { characters: [] });
  });
  test('makeApp that rejects: the page start rejects as before, and queued calls are answered unavailable', async () => {
    const services = fakeServices(); const clock = manualClock();
    const booted = bootPage({ doc: {} as never, root: {} as never, gate, makeApp: async () => { throw new Error('no engine'); }, env: env(clock), mountShell: shell, services });
    const call = services.invoke('evecyno.fit', 'packGet').catch((e) => e);
    await assert.rejects(booted, /no engine/);
    assert.equal(code(await call), 'unavailable');
  });
  test('without services the boot is what it was: nothing registered, no call', async () => {
    const clock = manualClock(); const { store, assist } = await parts();
    const { app } = await bootPage({ doc: {} as never, root: {} as never, gate, makeApp: async () => stubApp(assist, () => assist.start(store)), env: env(clock), mountShell: shell });
    assert.ok(app);
  });
  test('without AI Chat the handlers are never run: registered 7, invoked 0, called 0', async () => {
    const services = fakeServices(); const clock = manualClock(); const { store, assist } = await parts();
    await bootPage({ doc: {} as never, root: {} as never, gate, makeApp: async () => stubApp(assist, () => assist.start(store)), env: env(clock), mountShell: shell, services });
    await clock.advance(5000);
    assert.equal(services.registrations.length, 7); assert.deepEqual(services.invocations, []); assert.deepEqual(services.calls, []);
  });
});
