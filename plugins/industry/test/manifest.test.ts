import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRUCTURE_MARKETS_SCOPE } from '../src/prices/structure.js';

// build/test/ -> the plugin root
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const m = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'));
const schema = JSON.parse(readFileSync(join(root, '..', '..', 'host', 'src', 'schemas', 'manifest.v1.json'), 'utf8'));
// ajv is the app's dependency; the plugin has none of its own.
const Ajv2020 = createRequire(join(root, '..', '..', 'host', 'package.json'))('ajv/dist/2020').default;

test('manifest validates against the host manifest schema', () => {
  const validate = new Ajv2020({ strict: true }).compile(schema);
  assert.ok(validate(m), JSON.stringify(validate.errors));
});
test('identity, author and version (package.json carries the same version)', () => {
  assert.equal(m.id, 'dev.evecyno.industry');
  assert.equal(m.author, 'EVE-Cyno');
  // The version is not pinned here: a release bump changes plugin.json and package.json only (0.1.1 and 0.2.0 left this
  // test red). It must be a plain x.y.z and the two files must agree.
  assert.match(m.version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  assert.equal(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version, m.version);
});
test('engine API ^1.33 and the Wasm flag', () => {
  assert.equal(m.engines['eve-cyno-api'], '^1.33');
  assert.equal(m.wasm, true);
});
test('permissions: all characters, the one skills scope, 20 MB storage, the hub pack, the two Assets services, the optional block, nothing else', () => {
  assert.equal(m.permissions.characters, 'all');
  assert.deepEqual(m.permissions.esi, ['esi-skills.read_skills.v1']);
  assert.deepEqual(m.permissions.storage, { quotaMB: 20 });
  assert.deepEqual(m.permissions.data, ['market.hubs']);
  assert.deepEqual(Object.keys(m.permissions).sort(), ['characters', 'data', 'esi', 'optional', 'services', 'storage']);
});
test('services: exactly assets.stock and assets.industry at ^1 (IND-M6 D10, plan section 4)', () => {
  assert.deepEqual(m.permissions.services, { 'assets.stock': '^1', 'assets.industry': '^1' });
});
test('optional esi is exactly the five scopes; required esi unchanged', () => {
  // the structure read; the corporation import: structures and the corporation assets (rigs and services);
  // the structure markets scope; the location scope (where the character is docked).
  assert.deepEqual(m.permissions.optional, {
    esi: ['esi-universe.read_structures.v1', 'esi-corporations.read_structures.v1', 'esi-assets.read_corporation_assets.v1', STRUCTURE_MARKETS_SCOPE, 'esi-location.read_location.v1'],
    notifications: true,
  });
  assert.equal(m.optional, undefined, 'no top-level optional');
  assert.deepEqual(m.permissions.esi, ['esi-skills.read_skills.v1'], 'required esi unchanged');
  for (const s of m.permissions.optional.esi) assert.equal(m.permissions.esi.includes(s), false, `${s} is optional, never required`);
  assert.equal(JSON.stringify(m).includes('esi-search.'), false, 'no structure name search scope');
});
test('structure markets (ind-items T-P5): the scope the price reader checks is declared optional; the required scopes stay those of 0.1.0', () => {
  assert.equal(STRUCTURE_MARKETS_SCOPE, 'esi-markets.structure_markets.v1');
  assert.ok(m.permissions.optional.esi.includes(STRUCTURE_MARKETS_SCOPE), 'optional');
  assert.deepEqual(m.permissions.esi, ['esi-skills.read_skills.v1'], 'the required scope set of 0.1.0');
});
test('notifications are optional only: never required, so the user is not asked at install (STOP 1, option A)', () => {
  assert.equal(m.permissions.notifications, undefined);
  assert.equal(m.permissions.optional.notifications, true);
});
test('no network, no db, and one contributed service (evecyno.industry, IND-M9)', () => {
  for (const k of ['network', 'db', 'notifications', 'clipboard']) {
    assert.equal(m.permissions[k], undefined, `permissions.${k}`);
    assert.equal(m[k], undefined, k);
  }
  assert.equal(m.services, undefined, 'services');
  assert.deepEqual(m.contributes.services.map((x: { id: string }) => x.id), ['evecyno.industry']);
});
test('plugin.json declares no contributes.settings', () => {
  assert.equal(m.contributes.settings, undefined);
});
