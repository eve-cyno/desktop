// Every call answers 503 for 30 minutes with 6 characters. The back-off and the own guard keep the non-2xx answers under 30 in
// any 60 s, so the broker never pauses the plugin; the jobs show `error` with the times the pause notice needs; the stored rows stay; after the storm all recover.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import { fakeHost } from './fakes/host.js';
import { SCOPE_ASSETS, SCOPE_STRUCTURES, type EsiAssetRow } from './fakes/esi.js';
import { generate } from './fixtures/assets.js';
import { HOUR, T0, assetChecksum, pressStart, testPack } from './helpers/rig.js';

const CHARS = [1, 2, 3, 4, 5, 6];
interface Sync { owner_char_id: number; kind: string; state: string; next_due_at: number; last_ok_at: number | null; last_try_at: number | null; data_as_of: number | null; fails: number; error_code: string | null }

test('I9: a 30 minute 503 storm with 6 characters: fewer than 30 non-2xx in any 60 s, error states with S40 inputs, recovery', async () => {
  const h = fakeHost({ start: T0, characters: CHARS.map(id => ({ id, name: `C${id}` })), esi: { pageSize: 1000 } });
  for (const id of CHARS) h.esi.account(id, { scopes: [SCOPE_ASSETS, SCOPE_STRUCTURES], assets: generate(300 + id * 10, id) as EsiAssetRow[] });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  const pack = testPack();
  const store = await openStore(h.db);
  const engine = new Engine({ store, esi: h.esi, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, pack: async () => pack });
  await pressStart(h);
  await engine.start({ spread: false });
  const rows = (kind = 'assets'): Sync[] => h.db.raw.prepare('SELECT * FROM sync_state WHERE kind = ? ORDER BY owner_char_id').all(kind) as unknown as Sync[];
  let peak = 0;
  const watch = (): void => {
    const n = h.esi.nonOk60s(h.clock.now());
    peak = Math.max(peak, n);
    assert.ok(n < 30, `INV10: ${n} non-2xx answers in the 60 s before +${h.clock.now() - T0} ms`);
    assert.equal(h.esi.pauses.length, 0, 'the broker never paused the plugin');
  };
  for (let t = 0; t < 10 * 60_000 && !rows().every(r => r.state === 'ok'); t += 1000) await h.clock.advance(1000);
  assert.ok(rows().every(r => r.state === 'ok'), 'the first sync worked before the storm');
  for (let t = 0; t < 60_000; t += 1000) await h.clock.advance(1000);
  const before = rows();
  const checksum = assetChecksum(h);
  const requestsBefore = h.esi.requests.length;

  // ---- the storm: it starts when the next syncs are due
  h.esi.fault({ path: /./ }, { status: 503 });
  h.clock.jump(HOUR + 2 * 60_000 - (h.clock.now() - T0) % HOUR); // every job is due; the wake spread (0..60 s) applies
  const stormStart = h.clock.now();
  for (let t = 0; t < 30 * 60_000; t += 1000) { await h.clock.advance(1000); watch(); }
  const storm = h.esi.requests.slice(requestsBefore).filter(r => r.at >= stormStart);
  assert.ok(storm.length > 0 && storm.every(r => r.status === 503), 'the storm answered 503 to everything');

  const mid = rows();
  assert.deepEqual(mid.map(r => r.state), CHARS.map(() => 'error'), 'every asset job shows error');
  for (const r of mid) {
    const was = before.find(b => b.owner_char_id === r.owner_char_id)!;
    assert.equal(r.error_code, '503');
    assert.ok(r.fails >= 1);
    assert.equal(r.last_ok_at, was.last_ok_at, 'S40: Showing data from <time> (the last good time is kept)');
    assert.equal(r.data_as_of, was.data_as_of);
    assert.ok(r.last_try_at! >= stormStart && r.next_due_at > r.last_try_at!, 'S40: trying again at <time>');
    const tries = storm.filter(q => q.characterId === r.owner_char_id && /assets/.test(q.path)).length;
    assert.ok(tries >= 1 && tries <= 6, `back-off: ${tries} attempts in 30 minutes`);
  }
  assert.equal(assetChecksum(h), checksum, 'the stored rows stay');
  const book = h.db.raw.prepare('SELECT error_code, fails, next_due_at, last_try_at FROM price_book WHERE id = 1').get() as { error_code: string | null; fails: number };
  assert.ok(book.error_code !== null && book.fails >= 1, 'the price job shows its error too');

  // ---- the storm ends
  h.esi.clearFaults();
  let recovered = false;
  for (let t = 0; t < 2 * HOUR && !recovered; t += 5000) {
    await h.clock.advance(5000);
    watch();
    recovered = rows().every(r => r.state === 'ok') && (h.db.raw.prepare('SELECT error_code FROM price_book WHERE id = 1').get() as { error_code: string | null }).error_code === null;
  }
  assert.ok(recovered, 'every job recovered within 2 hours of the end of the storm');
  assert.ok(rows().every(r => r.fails === 0 && r.error_code === null));
  console.log(`I9: peak ${peak} non-2xx in 60 s, ${storm.length} storm requests, recovered +${((h.clock.now() - stormStart) / 60_000 - 30).toFixed(1)} min after the storm`);
  engine.stop();
});
