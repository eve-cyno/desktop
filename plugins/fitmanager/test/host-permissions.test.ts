// The permissions port of host.ts wraps eveCyno.permissions (API 1.17.0) and is absent-safe; the gate answers hasImages / hasSkills / hasImplants.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { CLONES_SCOPE, createPermissionGate, IMPLANTS_SCOPE, optionalSeam, permissionsPort, SKILLS_SCOPE } from '../src/host.js';

const ORIGIN = 'https://images.evetech.net';
type Set = { esi?: string[]; network?: string[] };
const fakeApi = (granted: Set, calls: Set[] = [], answer: 'granted' | 'declined' = 'declined') => ({
  permissions: { get: async () => ({ granted, declined: {} }), request: (items: Set) => { calls.push(items); return Promise.resolve(answer); } },
});

describe('permissionsPort', () => {
  test('wraps eveCyno.permissions', async () => {
    const calls: Set[] = [];
    const p = permissionsPort(() => fakeApi({ network: [ORIGIN] }, calls) as never);
    assert.deepEqual((await p.get()).granted, { network: [ORIGIN] });
    assert.equal(await p.request({ network: [ORIGIN] }), 'declined');
    assert.deepEqual(calls, [{ network: [ORIGIN] }]);
  });
  test('absent namespace (older host, dev fake): every optional item counts as granted, request is granted', async () => {
    for (const g of [() => ({}), () => undefined]) {
      const p = permissionsPort(g as never);
      const got = await p.get();
      assert.deepEqual(got.granted.network, [ORIGIN]);
      assert.deepEqual(got.granted.esi, [SKILLS_SCOPE, IMPLANTS_SCOPE, CLONES_SCOPE]);
      assert.equal(await p.request({ network: [ORIGIN] }), 'granted');
    }
  });
  test('L1: a global that throws is closed, not all granted', async () => {
    const p = permissionsPort((() => { throw new Error('boom'); }) as never);
    assert.deepEqual((await p.get()).granted, {});
    assert.equal(await p.request({ network: [ORIGIN] }), 'declined');
    const gate = createPermissionGate(p);
    await gate.ready;
    assert.deepEqual([gate.hasImages(), gate.hasSkills(), gate.hasImplants()], [false, false, false]);
  });
  test('a get() that fails leaves nothing granted (fail closed)', async () => {
    const p = permissionsPort(() => ({ permissions: { get: () => Promise.reject(new Error('x')), request: async () => 'declined' } }) as never);
    assert.deepEqual((await p.get()).granted, {});
  });
});

describe('permission gate', () => {
  test('before ready nothing is granted; after ready the answers follow get()', async () => {
    const gate = createPermissionGate(permissionsPort(() => fakeApi({ network: [ORIGIN], esi: [SKILLS_SCOPE] }) as never));
    assert.equal(gate.hasImages(), false);
    await gate.ready;
    assert.deepEqual([gate.hasImages(), gate.hasSkills(), gate.hasImplants()], [true, true, false]);
  });
  test('declined: no images; requestImages asks for the network origin only, synchronously (same click)', async () => {
    const calls: Set[] = [];
    const gate = createPermissionGate(permissionsPort(() => fakeApi({}, calls) as never));
    await gate.ready;
    assert.equal(gate.hasImages(), false);
    const p = gate.requestImages();
    assert.deepEqual(calls, [{ network: [ORIGIN] }], 'port.request ran before any await');
    assert.equal(await p, 'declined');
    assert.equal(gate.hasImages(), false);
    void gate.requestSkills(); void gate.requestImplants();
    assert.deepEqual(calls.slice(1), [{ esi: [SKILLS_SCOPE] }, { esi: [IMPLANTS_SCOPE] }]);
  });
  test('a granted answer turns the item on; a rejected request is declined', async () => {
    const gate = createPermissionGate(permissionsPort(() => fakeApi({}, [], 'granted') as never));
    await gate.ready;
    assert.equal(await gate.requestImages(), 'granted');
    assert.equal(gate.hasImages(), true);
    const bad = createPermissionGate(permissionsPort(() => ({ permissions: { get: async () => ({ granted: {}, declined: {} }), request: () => Promise.reject(new Error('rate_limited')) } }) as never));
    await bad.ready;
    assert.equal(await bad.requestImages(), 'declined');
  });
  test('absent namespace: the gate says granted for all, so a dev build keeps its pictures', async () => {
    const gate = createPermissionGate(permissionsPort(() => ({}) as never));
    await gate.ready;
    assert.deepEqual([gate.hasImages(), gate.hasSkills(), gate.hasImplants()], [true, true, true]);
  });
});

describe('optionalSeam (the skills adapter seam over the gate)', () => {
  test('state follows the gate; a combined ask is ONE port.request with both scopes and answers the state after', async () => {
    const calls: Set[] = [];
    const gate = createPermissionGate(permissionsPort(() => fakeApi({}, calls, 'granted') as never));
    await gate.ready;
    const seam = optionalSeam(gate);
    assert.deepEqual(seam.state(), { skills: false, implants: false, clones: false });
    assert.deepEqual(await seam.request({ skills: true, implants: true }), { skills: true, implants: true, clones: false });
    assert.deepEqual(calls, [{ esi: [SKILLS_SCOPE, IMPLANTS_SCOPE] }]);
  });
  test('only the items named are asked for; a declined answer leaves the state', async () => {
    const calls: Set[] = [];
    const gate = createPermissionGate(permissionsPort(() => fakeApi({ esi: [IMPLANTS_SCOPE] }, calls, 'declined') as never));
    await gate.ready;
    const seam = optionalSeam(gate);
    assert.deepEqual(seam.state(), { skills: false, implants: true, clones: false });
    assert.deepEqual(await seam.request({ skills: true }), { skills: false, implants: true, clones: false });
    assert.deepEqual(calls, [{ esi: [SKILLS_SCOPE] }]);
    await seam.request({});
    assert.equal(calls.length, 1, 'an empty ask makes no request');
  });
});

describe('the clones item (esi-clones.read_clones.v1, a third optional item)', () => {
  test('the scope is read_clones, apart from the implants scope', () => {
    assert.equal(CLONES_SCOPE, 'esi-clones.read_clones.v1');
    assert.notEqual(CLONES_SCOPE, IMPLANTS_SCOPE);
  });
  test('a declined clones item is a state: hasClones false, the other two items keep their answers, nothing throws', async () => {
    const gate = createPermissionGate(permissionsPort(() => fakeApi({ esi: [SKILLS_SCOPE, IMPLANTS_SCOPE] }) as never));
    await gate.ready;
    assert.deepEqual([gate.hasSkills(), gate.hasImplants(), gate.hasClones()], [true, true, false]);
  });
  test('before ready clones are not granted; a fail-closed port grants nothing', async () => {
    const gate = createPermissionGate(permissionsPort(() => fakeApi({ esi: [CLONES_SCOPE] }) as never));
    assert.equal(gate.hasClones(), false);
    await gate.ready;
    assert.equal(gate.hasClones(), true);
    const closed = createPermissionGate(permissionsPort((() => { throw new Error('boom'); }) as never));
    await closed.ready;
    assert.equal(closed.hasClones(), false);
  });
  test('absent namespace: clones count as granted (the default switch is on)', async () => {
    const gate = createPermissionGate(permissionsPort(() => ({}) as never));
    await gate.ready;
    assert.equal(gate.hasClones(), true);
  });
  test('requestClones asks for the clones scope only, in the same tick; a granted answer turns it on, a declined one leaves it off', async () => {
    const calls: Set[] = [];
    const gate = createPermissionGate(permissionsPort(() => fakeApi({}, calls, 'declined') as never));
    await gate.ready;
    const p = gate.requestClones();
    assert.deepEqual(calls, [{ esi: [CLONES_SCOPE] }], 'port.request ran before any await');
    assert.equal(await p, 'declined'); assert.equal(gate.hasClones(), false);
    const yes = createPermissionGate(permissionsPort(() => fakeApi({}, [], 'granted') as never));
    await yes.ready;
    assert.equal(await yes.requestClones(), 'granted'); assert.equal(yes.hasClones(), true);
  });
  test('seam: state carries clones; an ask for clones alone is ONE request of that scope; skills and clones together are one request', async () => {
    const calls: Set[] = [];
    const gate = createPermissionGate(permissionsPort(() => fakeApi({ esi: [IMPLANTS_SCOPE] }, calls, 'granted') as never));
    await gate.ready;
    const seam = optionalSeam(gate);
    assert.deepEqual(seam.state(), { skills: false, implants: true, clones: false });
    assert.deepEqual(await seam.request({ clones: true }), { skills: false, implants: true, clones: true });
    assert.deepEqual(calls, [{ esi: [CLONES_SCOPE] }]);
    const both = createPermissionGate(permissionsPort(() => fakeApi({}, calls, 'granted') as never));
    await both.ready; calls.length = 0;
    assert.deepEqual(await optionalSeam(both).request({ skills: true, clones: true }), { skills: true, implants: false, clones: true });
    assert.deepEqual(calls, [{ esi: [SKILLS_SCOPE, CLONES_SCOPE] }]);
  });
  test('a skills ask never drags the clones item in (the skills adapter asks for skills and implants only)', async () => {
    const calls: Set[] = [];
    const gate = createPermissionGate(permissionsPort(() => fakeApi({}, calls, 'granted') as never));
    await gate.ready;
    await optionalSeam(gate).request({ skills: true, implants: true });
    assert.deepEqual(calls, [{ esi: [SKILLS_SCOPE, IMPLANTS_SCOPE] }]);
    assert.equal(gate.hasClones(), false);
  });
});
