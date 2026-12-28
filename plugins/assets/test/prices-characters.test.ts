// The price book is shared, so a character in reauth (or scope_missing) must not block it: the run tries the next character.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiPort } from '../src/ports.js';
import { openStore } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import { ordersRunner } from '../src/sync/market-run.js';
import { pricesRunner } from '../src/sync/runners.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import { SCOPE_ORDERS } from './fakes/esi.js';
import { NOW, businessWorld } from './fixtures/business.js';
import { pressStart } from './helpers/rig.js';

const A = 9001;
const B = 9002;

async function boot(dead: number[]): Promise<{ h: FakeHost; engine: Engine; asked: number[] }> {
  const h = fakeHost({ start: NOW, characters: [{ id: A, name: 'Alpha' }, { id: B, name: 'Beta' }], esi: { pageSize: 10 } });
  const world = businessWorld();
  for (const id of [A, B]) h.esi.account(id, { scopes: [SCOPE_ORDERS], business: world[A]!, ...(dead.includes(id) ? { token: 'dead' as const } : {}) });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  const store = await openStore(h.db);
  await pressStart(h);
  const asked: number[] = [];
  // The fake's price route is public and never checks a token, so a lost token of A is injected here, the way the host answers it.
  const esi: EsiPort = {
    get: p => {
      if (p.path === '/markets/prices') {
        asked.push(p.characterId);
        if (dead.includes(p.characterId)) return Promise.reject(Object.assign(new Error('re-authorization needed'), { code: 'unavailable' }));
      }
      return h.esi.get(p);
    },
    lookup: p => h.esi.lookup(p),
  };
  const engine = new Engine({ store, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, runners: [ordersRunner, pricesRunner], esi });
  return { h, engine, asked };
}
const advance = async (h: FakeHost, ms: number): Promise<void> => { for (let t = 0; t < ms; t += 1000) await h.clock.advance(1000); };
const states = (h: FakeHost) => h.db.raw.prepare("SELECT owner_char_id AS o, kind, state FROM sync_state WHERE kind = 'orders' ORDER BY owner_char_id").all().map(x => ({ ...(x as object) }));
const count = (h: FakeHost, sql: string): number => Number((h.db.raw.prepare(sql).get() as { n: number }).n);

test('characters [A, B], A in reauth: the book is replaced through B, and A\'s own jobs are the only ones in reauth', async () => {
  const { h, engine, asked } = await boot([A]);
  await engine.start();
  await advance(h, 20_000);
  assert.equal(count(h, 'SELECT count(*) AS n FROM price'), 1);
  assert.equal(count(h, 'SELECT entries AS n FROM price_book WHERE id = 1'), 1);
  assert.deepEqual({ ...(h.db.raw.prepare('SELECT error_code, fails FROM price_book WHERE id = 1').get() as object) }, { error_code: null, fails: 0 });
  assert.deepEqual(asked.slice(0, 2), [A, B], 'A was asked first, then B');
  assert.deepEqual(states(h), [{ o: A, kind: 'orders', state: 'reauth' }, { o: B, kind: 'orders', state: 'ok' }]);
  engine.stop();
});

test('every character in reauth: the outcome is the last try\'s, recorded once (fails 1, not one per character)', async () => {
  const { h, engine, asked } = await boot([A, B]);
  await engine.start();
  await advance(h, 20_000);
  assert.deepEqual(asked.slice(0, 2), [A, B]);
  assert.equal(count(h, 'SELECT count(*) AS n FROM price'), 0);
  assert.deepEqual({ ...(h.db.raw.prepare('SELECT fails FROM price_book WHERE id = 1').get() as object) }, { fails: 1 });
  engine.stop();
});

test('Pause set during A\'s try: B is not asked until the resume (AC-M3 review: the wait runs before every try)', async () => {
  const h = fakeHost({ start: NOW, characters: [{ id: A, name: 'Alpha' }, { id: B, name: 'Beta' }], esi: { pageSize: 10 } });
  const world = businessWorld();
  for (const id of [A, B]) h.esi.account(id, { scopes: [SCOPE_ORDERS], business: world[A]! });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  const store = await openStore(h.db);
  await pressStart(h);
  const asked: number[] = [];
  let pausedOnce = false;
  const esi: EsiPort = {
    get: async p => {
      if (p.path === '/markets/prices') {
        asked.push(p.characterId);
        if (p.characterId === A) {
          if (!pausedOnce) { pausedOnce = true; h.settings.set('syncPaused', true); } // the user pauses while A's call is out
          for (let i = 0; i < 20; i++) await Promise.resolve(); // the engine reads the setting
          throw Object.assign(new Error('re-authorization needed'), { code: 'unavailable' });
        }
      }
      return h.esi.get(p);
    },
    lookup: p => h.esi.lookup(p),
  };
  const engine = new Engine({ store, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, runners: [ordersRunner, pricesRunner], esi });
  await engine.start();
  await advance(h, 20_000);
  assert.deepEqual(asked, [A], 'B waited: no ESI call while paused');
  h.settings.set('syncPaused', false);
  await advance(h, 70_000);
  await engine.syncNow();
  await advance(h, 20_000);
  assert.ok(asked.includes(B), JSON.stringify(asked) + ' after the resume the price book is asked again');
  engine.stop();
});
