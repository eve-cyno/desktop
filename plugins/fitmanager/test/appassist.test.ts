// The app owns an assist controller. With a services port and no AI Chat the page loads its inbox at start and makes no service call;
// a missing services port (an older host, the dev fake) is the same page. Nothing is drawn: there are no views yet.
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { clean, ownerOf, type Proposal } from '../src/logic/proposals.js';
import { T0 } from './clock.js';
import { fakeServices } from './fakes.js';
import { makeHostStore } from './harness.js';
import { fmRig, type FmRig } from './rig.js';
import { body, fit } from './storefixtures.js';

const open: FmRig[] = [];
afterEach(() => { for (const r of open.splice(0)) r.done(); });

describe('app.assist()', () => {
  test('is there after start, holds the service and an empty inbox, and the page made no service call', async () => {
    const r = await fmRig(); open.push(r);
    const a = r.app.assist();
    assert.ok(a.service() !== null);
    assert.deepEqual(a.state().inbox, []);
    assert.equal(r.services.registrations.length, 7, 'the rig registers the handlers like the page boot: registering is not a call');
    assert.deepEqual([r.services.calls, r.services.invocations, r.services.availableCalls], [[], [], 1], 'one capabilities read at start (the listing that draws the ask bar), no service call, no handler run');
    assert.deepEqual(r.hostReads, []);
  });
  test('draws nothing for the assist: no dock, no ask field, no L7 text (the AI-off scan runs on every step)', async () => {
    const r = await fmRig(); open.push(r);
    await r.step('assist idle');
    assert.deepEqual(r.scans, ['assist idle']);
  });
  test('the stored proposals are loaded at start and the old ones pruned', async () => {
    const store = await makeHostStore();
    const mk = (id: string, createdAt: number): Proposal => clean({ id, title: id, kind: 'edit', body: body(`b-${id}`, id, fit(587, [3001])), skill: { kind: 'allV' }, consumer: 'dev.evecyno.aichat', createdAt });
    const now = T0;                                  // the rig's clock
    for (const p of [mk('fresh', now - 1000), mk('stale', now - 8 * 24 * 3600 * 1000)]) await store.proposals.put(p, ownerOf(p));
    const r = await fmRig({ openStore: async () => store }); open.push(r);
    assert.deepEqual(r.app.assist().state().inbox.map((p) => p.id), ['fresh']);
    assert.deepEqual((await store.proposals.list()).map((p) => p.id), ['fresh']);
  });
  test('with AI Chat listed the page still calls nothing by itself (views and the ask field come later)', async () => {
    const services = fakeServices({ aichat: true });
    const r = await fmRig({ services, allowTraffic: true }); open.push(r);
    await r.settle();
    assert.deepEqual(services.calls, []); assert.deepEqual(services.invocations, []);
  });
  test('a rig whose done() sees a service call fails (the check can fail)', async () => {
    const r = await fmRig();
    await r.services.call({ interface: 'evecyno.aichat', method: 'askInfo' }).catch(() => undefined);
    assert.throws(() => r.done(), /24\.6/);
  });
  test('a rig whose done() sees a handler run fails (the registered handler is the real one)', async () => {
    const r = await fmRig();
    const pack = await r.services.invoke('evecyno.fit', 'packGet') as { interface: string };
    assert.equal(pack.interface, 'evecyno.fit');
    assert.throws(() => r.done(), /24\.6/);
  });
  test('a rig whose done() sees more than the one capabilities read of the first gesture fails', async () => {
    const r = await fmRig();
    await r.services.available();
    await r.services.available();
    assert.throws(() => r.done(), /24\.6/);
  });
  test('the service is open before the first reload ends: markReady comes after the owners read, not after the library is loaded', async () => {
    const store = await makeHostStore();
    let release!: () => void; const gate = new Promise<void>((res) => { release = res; });
    let blocked = 0;
    const slow = Object.create(store) as typeof store;
    slow.counts = async () => { blocked++; await gate; return store.counts(); };
    const r = await fmRig({ openStore: async () => slow, start: false, mountShell: false }); open.push(r);
    let ready = false; void r.app.assist().whenReady().then(() => { ready = true; });
    const started = r.app.start();
    for (let i = 0; i < 200 && !ready; i++) await new Promise((res) => setImmediate(res));
    assert.equal(ready, true, 'ready while the library load is still blocked');
    assert.ok(blocked > 0, 'the library load had started and is held');
    release(); await started;
  });
  test('the service numbers use the damage pattern of the dock (one value everywhere, M2)', async () => {
    const r = await fmRig(); open.push(r);
    const seen: Array<string | undefined> = [];
    const real = r.engine.evaluate.bind(r.engine);
    r.engine.evaluate = (fit, skills, options, p) => { seen.push(options?.damagePattern); return real(fit, skills, options, p); };
    const eft = '[Rifter, Swap]\nGyrostabilizer II\n\n1MN Afterburner II\n\n\n';
    const ask = (): Promise<unknown> => r.app.assist().service()!.toolsCall({ tool: 'fit_evaluate', args: { eft } }, 'dev.evecyno.aichat', { builtIn: true });
    await ask();
    assert.ok(seen.length > 0 && seen.every((x) => x === undefined), 'uniform is the engine default and is not sent');
    seen.length = 0;
    r.app.setDamagePattern('em'); await r.settle();
    seen.length = 0;
    await ask();
    assert.ok(seen.length > 0 && seen.every((x) => x === 'em'), `the pattern rides on the service evaluate: ${seen.join(',')}`);
  });
  test('stop clears the session state', async () => {
    const r = await fmRig(); 
    r.app.assist().share.share(90000001);
    r.done();
    assert.equal(r.app.assist().service(), null);
    assert.deepEqual(r.app.assist().state().shared, []);
  });
});
