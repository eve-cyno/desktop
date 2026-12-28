// The location read (src/facilities/docked.ts). Fake ESI only; Pilot A and Pilot B are fictional.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiResult } from '@eve-cyno/plugin-api';
import { LOCATION_SCOPE, readDocked } from '../src/facilities/docked.js';
import type { StructureEsi } from '../src/facilities/prefill.js';

const PILOT_A = 90000001, PILOT_B = 90000002;
const SYSTEM = 30000142, STRUCTURE = 1035000007946, STATION = 60003760;
const res = (status: number, body: unknown): EsiResult => ({ status, body, pages: null, lastModified: null, etag: null, expiresAt: null } as unknown as EsiResult);

function fake(answers: Record<string, EsiResult | Error>, granted = true): StructureEsi & { paths: string[] } {
  const paths: string[] = [];
  return {
    paths,
    granted: async () => granted,
    get: async (path) => {
      paths.push(path);
      const a = answers[path];
      if (a === undefined) return res(404, null);
      if (a instanceof Error) throw a;
      return a;
    },
  };
}
const at = (id: number): string => `/characters/${id}/location`;

test('the scope is the ESI location scope', () => { assert.equal(LOCATION_SCOPE, 'esi-location.read_location.v1'); });

test('docked in a structure: the structure and its system; the route has no trailing slash', async () => {
  const esi = fake({ [at(PILOT_A)]: res(200, { solar_system_id: SYSTEM, structure_id: STRUCTURE }) });
  assert.deepEqual(await readDocked(PILOT_A, esi), { state: 'structure', structureId: STRUCTURE, solarSystemId: SYSTEM });
  assert.deepEqual(esi.paths, [at(PILOT_A)]);
});

test('docked in an NPC station: the station and its system', async () => {
  const esi = fake({ [at(PILOT_B)]: res(200, { solar_system_id: SYSTEM, station_id: STATION }) });
  assert.deepEqual(await readDocked(PILOT_B, esi), { state: 'station', stationId: STATION, solarSystemId: SYSTEM });
});

test('a structure id wins over a station id', async () => {
  const esi = fake({ [at(PILOT_A)]: res(200, { solar_system_id: SYSTEM, structure_id: STRUCTURE, station_id: STATION }) });
  assert.equal((await readDocked(PILOT_A, esi)).state, 'structure');
});

test('in space: neither id', async () => {
  const esi = fake({ [at(PILOT_A)]: res(200, { solar_system_id: SYSTEM }) });
  assert.deepEqual(await readDocked(PILOT_A, esi), { state: 'in-space' });
});

test('the optional scope is not granted: no-scope and nothing is sent', async () => {
  const esi = fake({ [at(PILOT_A)]: res(200, { solar_system_id: SYSTEM, structure_id: STRUCTURE }) }, false);
  assert.deepEqual(await readDocked(PILOT_A, esi), { state: 'no-scope' });
  assert.deepEqual(esi.paths, []);
});

test('not_permitted thrown: the character login lacks the scope', async () => {
  const esi = fake({ [at(PILOT_A)]: Object.assign(new Error('x'), { code: 'not_permitted' }) });
  assert.deepEqual(await readDocked(PILOT_A, esi), { state: 'no-token-scope' });
});

test('403, 404, 500, another thrown error and a granted check that throws are failed', async () => {
  for (const status of [403, 404, 500]) assert.deepEqual(await readDocked(PILOT_A, fake({ [at(PILOT_A)]: res(status, null) })), { state: 'failed' }, String(status));
  assert.deepEqual(await readDocked(PILOT_A, fake({ [at(PILOT_A)]: new Error('network') })), { state: 'failed' });
  assert.deepEqual(await readDocked(PILOT_A, { granted: async () => { throw new Error('rpc'); }, get: async () => res(200, {}) }), { state: 'failed' });
});

test('a body without a system, or with a bad id, is failed', async () => {
  for (const body of [null, 'x', {}, { solar_system_id: 0, structure_id: STRUCTURE }, { solar_system_id: SYSTEM, structure_id: -1 },
    { solar_system_id: SYSTEM, structure_id: 1.5 }, { solar_system_id: SYSTEM, station_id: '60003760' }, { solar_system_id: SYSTEM, structure_id: 0, station_id: 0 }]) {
    assert.deepEqual(await readDocked(PILOT_A, fake({ [at(PILOT_A)]: res(200, body) })), { state: 'failed' }, JSON.stringify(body));
  }
});

test('the character chosen is the one asked: Pilot B is read, Pilot A is not', async () => {
  const esi = fake({ [at(PILOT_A)]: res(200, { solar_system_id: SYSTEM }), [at(PILOT_B)]: res(200, { solar_system_id: SYSTEM, station_id: STATION }) });
  assert.equal((await readDocked(PILOT_B, esi)).state, 'station');
  assert.deepEqual(esi.paths, [at(PILOT_B)]);
});
