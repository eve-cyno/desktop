// The manifest pin of the Thera and Turnur plugin: adding a permission is a reviewed decision. Plain JSON, no host import
// (selftest-manifest and selftest-bundled-grants parse plugins/*/plugin.json with the host's own parser).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const m = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8')) as Record<string, any>;

test('identity: dev.evecyno.thera, version 0.2.0, API ^1.32, main page main.html', () => {
  assert.equal(m.id, 'dev.evecyno.thera');
  assert.equal(m.engines['eve-cyno-api'], '^1.32');
  assert.equal(m.main, 'main.html');
  assert.equal(m.icon, 'compass');
  assert.equal(m.version, '0.2.0');
  assert.ok(existsSync(join(root, 'static', 'main.html')));
});

test('permissions: selected characters, the Map service, the data service only, optional location', () => {
  assert.deepEqual(Object.keys(m.permissions).sort(), ['characters', 'network', 'optional', 'services']);
  assert.equal(m.permissions.characters, 'selected');
  assert.deepEqual(m.permissions.network, ['https://data.eve-cyno.dev']);
  assert.deepEqual(m.permissions.services, { 'evecyno.map': '^1' });
  assert.deepEqual(m.permissions.optional, { esi: ['esi-location.read_location.v1'] });
  assert.equal(m.permissions.esi, undefined, 'the location scope is optional, never required');
});

test('settings are the defaults of the view filters', () => {
  const p = m.contributes.settings.properties as Record<string, any>;
  assert.deepEqual(Object.keys(p).sort(), ['allowEol', 'fitsMyShip', 'hideEndOfLife', 'hub', 'minSaving', 'propose', 'shipSize', 'sort', 'space']);
  assert.equal(p.shipSize.default, 'large');
  assert.equal(p.sort.default, 'jumps');
});

test('settings carry the proposal keys with their defaults and bounds', () => {
  const p = m.contributes.settings.properties as Record<string, any>;
  assert.equal(p.propose.type, 'boolean'); assert.equal(p.propose.default, true);
  assert.equal(p.minSaving.type, 'integer'); assert.equal(p.minSaving.default, 5); assert.equal(p.minSaving.minimum, 1); assert.equal(p.minSaving.maximum, 50);
  assert.equal(p.allowEol.type, 'boolean'); assert.equal(p.allowEol.default, false);
  assert.equal(p.shipSize.default, 'large', 'the existing ship size is the proposal ship size, no second key');
  for (const k of ['penalty', 'minutesPerJump', 'bufferMin', 'maxShip']) assert.equal(p[k], undefined, `${k} is a fixed default, not a setting`);
});

test('the four proposal settings come first, in the order of the Settings pane, with the board titles', () => {
  const p = m.contributes.settings.properties as Record<string, any>;
  assert.deepEqual(Object.keys(p).slice(0, 4), ['propose', 'minSaving', 'allowEol', 'shipSize']);
  assert.deepEqual(['propose', 'minSaving', 'allowEol', 'shipSize'].map(k => p[k].title), ['Propose routes', 'Minimum saving', 'Allow end of life', 'Ship size']);
  assert.equal(p.propose.description, 'Offer a faster route through Thera or Turnur when there is one.');
  assert.equal(p.minSaving.description, 'Propose only when the route is at least this many jumps shorter. Each wormhole counts as one extra jump.');
  assert.equal(p.allowEol.description, 'A connection under 4 hours left may be proposed.');
  assert.equal(p.shipSize.description, 'The largest ship the wormholes must let through. The same setting as Fits my ship.');
  assert.equal(p.propose.default, true); assert.equal(p.minSaving.default, 5); assert.equal(p.minSaving['x-unit'], 'jumps'); assert.equal(p.allowEol.default, false); assert.equal(p.shipSize.default, 'large');
  assert.deepEqual([p.minSaving.minimum, p.minSaving.maximum], [1, 50]);
  assert.deepEqual(p.shipSize.enum, ['small', 'medium', 'large', 'xlarge', 'capital']);
  assert.deepEqual(p.shipSize['x-enumLabels'], ['Small', 'Medium', 'Large', 'Extra large', 'Capital']);
  assert.deepEqual(Object.keys(p).slice(4), ['hub', 'space', 'fitsMyShip', 'hideEndOfLife', 'sort']);
});

test('background on startup', () => {
  assert.equal(m.background, true);
  assert.deepEqual(m.activationEvents, ['onStartup']);
});

test('the optional ESI list is exactly the location scope, never required', () => {
  assert.deepEqual(m.permissions.optional.esi, ['esi-location.read_location.v1']);
  assert.equal(m.permissions.esi, undefined);
});

test('no new network host', () => {
  assert.deepEqual(m.permissions.network, ['https://data.eve-cyno.dev']);
});

test('the description fits the host limit of 200 characters', () => {
  assert.ok(typeof m.description === 'string' && m.description.length <= 200, `${m.description.length}`);
});
