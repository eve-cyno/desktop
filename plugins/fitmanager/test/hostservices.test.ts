// servicesPort wraps eveCyno.services and capabilities().services. An absent namespace gives an inert port: nothing registered, nothing called.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { EveCyno } from '@eve-cyno/plugin-api';
import { servicesPort } from '../src/host.js';

const host = (services: unknown, caps: () => Promise<unknown> = async () => ({ api: '1.21.0', features: {}, services: {} })): EveCyno =>
  ({ services, host: { capabilities: caps } }) as unknown as EveCyno;

describe('servicesPort', () => {
  test('an absent namespace is inert: handle does nothing, call is unavailable, available() is empty, and capabilities() is not read', async () => {
    let capsRead = 0;
    const p = servicesPort(() => host(undefined, async () => { capsRead++; return { services: { 'evecyno.aichat': '1.0.0' } }; }));
    assert.equal(p.present, false);
    p.handle('evecyno.fit', 'packGet', () => ({}));
    await assert.rejects(p.call({ interface: 'evecyno.aichat', method: 'askInfo' }), (e: { code?: string }) => e.code === 'unavailable');
    assert.deepEqual(await p.available(), {});
    assert.equal(capsRead, 0);
  });
  test('no global at all is inert as well', async () => {
    const p = servicesPort(() => undefined);
    assert.equal(p.present, false); assert.deepEqual(await p.available(), {});
  });
  test('a getter that throws is inert, never a thrown error', async () => {
    const p = servicesPort(() => { throw new Error('gone'); });
    assert.equal(p.present, false); p.handle('a.b', 'c', () => 1); assert.deepEqual(await p.available(), {});
  });
  test('a present namespace passes handle and call through; available() lists capabilities().services', async () => {
    const seen: unknown[] = [];
    const ns = { handle: (...a: unknown[]) => { seen.push(['handle', ...a.slice(0, 2)]); }, call: async (p: unknown) => { seen.push(['call', p]); return { ok: 1 }; } };
    const p = servicesPort(() => host(ns, async () => ({ services: { 'evecyno.aichat': '1.0.0' } })));
    assert.equal(p.present, true);
    p.handle('evecyno.fit', 'packGet', () => ({}));
    assert.deepEqual(await p.call({ interface: 'evecyno.aichat', method: 'askInfo', params: {} }), { ok: 1 });
    assert.deepEqual(await p.available(), { 'evecyno.aichat': '1.0.0' });
    assert.deepEqual(seen, [['handle', 'evecyno.fit', 'packGet'], ['call', { interface: 'evecyno.aichat', method: 'askInfo', params: {} }]]);
  });
  test('capabilities() that fails or answers nonsense gives an empty list, never a throw', async () => {
    const ns = { handle: () => undefined, call: async () => ({}) };
    assert.deepEqual(await servicesPort(() => host(ns, async () => { throw new Error('x'); })).available(), {});
    assert.deepEqual(await servicesPort(() => host(ns, async () => ({ services: 7 }))).available(), {});
    assert.deepEqual(await servicesPort(() => host(ns, async () => null)).available(), {});
  });
  test('a handle that throws inside the host does not break the page', () => {
    const ns = { handle: () => { throw new Error('bad'); }, call: async () => ({}) };
    assert.doesNotThrow(() => servicesPort(() => host(ns)).handle('a.b', 'c', () => 1));
  });
});
