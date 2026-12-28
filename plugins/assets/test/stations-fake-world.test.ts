// The two non-hub NPC stations the fake ESI world puts pilot one's orders at (tools/fake-assets-esi/server.mjs WATCHABLE) are real SDE
// stations, so the Stations dialog lists them under "places of your orders" and can add them. The dialog resolves a place only through the item data packs; this test
// decodes the packs the host ships (host/data), the ones a GUI run against the fake world uses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeTypes } from '../src/logic/typespack.js';
import { decodeUniverse } from '../src/logic/universepack.js';
import { stationsModel } from '../src/pages/stations-page.js';
import { stationPlace, type StationPacks } from '../src/logic/stationsearch.js';
import { addWatchStation } from '../src/store/stations.js';
import { openStore } from '../src/store/store.js';
import { fakeHost } from './fakes/host.js';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const pack = (id: string, file: string): Uint8Array => new Uint8Array(readFileSync(join(repo, 'host', 'data', id, file)));
const NOW = Date.parse('2026-11-14T14:40:00Z');
const PERIMETER = 60003754, ASHAB = 60008875; // the fake world's watchable stations (The Forge, Domain)
const JITA = 60003760;

test('I2: the fake world\'s two watchable stations are listed under "places of your orders" with their SDE names, and an add takes their region', async () => {
  const packs: StationPacks = { types: decodeTypes(pack('sde.types', 'types.json')), universe: decodeUniverse(pack('sde.universe', 'universe.json')) };
  assert.equal(stationPlace(packs, PERIMETER)?.regionId, 10000002);
  assert.equal(stationPlace(packs, ASHAB)?.regionId, 10000043);
  const h = fakeHost({ start: NOW, characters: [{ id: 90000101, name: 'Pilot One' }] });
  const store = await openStore(h.db);
  const ins = h.db.raw.prepare(`INSERT INTO market_order (owner_char_id, holder_id, order_id, type_id, location_id, region_id, price, is_buy, volume_remain, volume_total, state, first_seen_at, last_seen_at, is_corporation)
    VALUES (90000101, 90000101, ?, 37, ?, ?, 10, 0, 10, 10, 'open', ${NOW}, ${NOW}, 0)`);
  ins.run(1, PERIMETER, 10000002); ins.run(2, ASHAB, 10000043); ins.run(3, JITA, 10000002);
  const host = { characters: { list: async () => [] }, clock: { now: () => NOW } } as never;
  const m = await stationsModel({ store, host }, packs);
  assert.deepEqual(m.where.map((w) => w.id).sort(), [PERIMETER, ASHAB].sort(), 'both are offered; the hub is not');
  for (const w of m.where) {
    assert.equal(w.name, packs.types.station(w.id)!.name, 'the SDE name, never the raw id');
    assert.match(w.sub, /^(Perimeter · The Forge|Ashab · Domain) · 1 order$/);
  }
  for (const id of [PERIMETER, ASHAB]) assert.deepEqual(await addWatchStation(store, { locationId: id, kind: 'station', regionId: stationPlace(packs, id)!.regionId, now: NOW }), { ok: true });
  const after = await stationsModel({ store, host }, packs);
  assert.deepEqual(after.watched.map((w) => w.id).sort(), [PERIMETER, ASHAB].sort());
  assert.deepEqual(after.where, [], 'added stations leave the offer');
});
