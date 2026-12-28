import { test } from 'node:test';
import assert from 'node:assert/strict';
import { realHost } from '../src/host.js';
import type { HostPort } from '../src/ports.js';

// host.ts adapts `permissions` (get, request; API 1.17.0, present when the manifest lists optional items) and `characters.open` (1.17.0).
// Both are set only when the host has them, never as a stub (the rule of host.ts).
const noop = async (): Promise<never> => { throw new Error('not called'); };
function eve(extra: Record<string, unknown> = {}, open = true): any {
  return {
    host: { capabilities: async () => ({ api: '1.17.0', features: { data: true, esi: true }, services: {} }) },
    settings: { get: async () => ({}), onChanged() {} },
    characters: { list: async () => [{ id: 1, name: 'A' }], ...(open ? { open: noop } : {}) },
    esi: { get: noop, lookup: noop },
    db: { migrate: noop, query: noop, write: noop, usage: noop },
    data: { getPack: noop },
    ...extra,
  };
}

test('realHost: permissions.get and permissions.request pass straight through', async () => {
  const seen: unknown[] = [];
  const e = eve({
    permissions: {
      get: async () => { seen.push(['get']); return { granted: { esi: ['esi-assets.read_corporation_assets.v1'] }, declined: { esi: ['esi-corporations.read_divisions.v1'] } }; },
      request: async (p: unknown) => { seen.push(['request', p]); return 'granted'; },
    },
  });
  const host = realHost(e);
  assert.deepEqual(await host.permissions!.get(), { granted: { esi: ['esi-assets.read_corporation_assets.v1'] }, declined: { esi: ['esi-corporations.read_divisions.v1'] } });
  assert.equal(await host.permissions!.request({ esi: ['esi-corporations.read_divisions.v1'] }), 'granted');
  assert.deepEqual(seen, [['get'], ['request', { esi: ['esi-corporations.read_divisions.v1'] }]]);
});

test('realHost: characters.open passes through (the character page, and the re-authorisation dialog with reauth: true)', async () => {
  const seen: unknown[] = [];
  const e = eve();
  e.characters.open = async (p: unknown) => { seen.push(p); return true; };
  const host = realHost(e);
  assert.equal(await host.characters.open!({ characterId: 5, reauth: true }), true);
  assert.equal(await host.characters.open!(), true);
  assert.deepEqual(seen, [{ characterId: 5, reauth: true }, undefined]);
});

test('realHost: a host without permissions or characters.open leaves them out, no stub', () => {
  const host = realHost(eve({}, false));
  assert.equal(host.permissions, undefined);
  assert.equal(host.characters.open, undefined);
  assert.equal('permissions' in host, false);
});

test('realHost goes through pacedHost, which keeps both ports (a rebuilt characters object must not drop open)', async () => {
  const e = eve({ permissions: { get: async () => ({ granted: {}, declined: {} }), request: async () => 'declined' } });
  e.characters.open = async () => true;
  const raw: HostPort = realHost(e);
  assert.equal(typeof raw.permissions?.get, 'function');
  assert.equal(typeof raw.permissions?.request, 'function');
  assert.equal(typeof raw.characters.open, 'function');
  assert.equal(await raw.permissions!.request({ esi: ['esi-assets.read_corporation_assets.v1'] }), 'declined');
  assert.equal(await raw.characters.open!({ characterId: 1, reauth: true }), true);
});
