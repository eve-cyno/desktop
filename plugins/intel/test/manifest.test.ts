import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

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
test('manifest identity', () => assert.equal(m.id, 'dev.evecyno.intel'));
test('the manifest names its author and carries its own version (an official first-party Marketplace install: the host checks the author, and the version is not the app\'s)', () => {
  assert.equal(m.author, 'EVE-Cyno');
  assert.equal(m.version, '0.2.2');
  assert.equal(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version, m.version);
});
test('Intel starts with the app', () => assert.deepEqual(m.activationEvents, ['onStartup']));
test('Intel asks for no AI, no account and provides no service: a line never reaches them', () => {
  assert.equal(m.permissions.ai, undefined);
  assert.equal(m.permissions.account, undefined);
  assert.equal(m.contributes?.services, undefined);
});
test('the only consumed service is the map; the host manifest schema takes a major range only (^N), so the Map version of 1.2 is checked at run time (logic/mapservice.ts)', () => {
  assert.deepEqual(m.permissions.services, { 'evecyno.map': '^1' });
  const range = schema.properties.permissions.properties.services.additionalProperties.pattern as string;
  assert.equal(new RegExp(range).test('^1'), true);
  assert.equal(new RegExp(range).test('^1.2'), false, 'a minor range does not pass the host schema: ^1.2 cannot be asked for in plugin.json');
});
test('chat is the only log, and the API has it', () => {
  assert.deepEqual(m.permissions.logs, ['chatlogs']);
});
test('the engine is the motion API (1.28) and the permissions are the same as before it', () => {
  assert.equal(m.engines['eve-cyno-api'], '^1.28');
  assert.deepEqual(Object.keys(m.permissions).sort(), ['characters', 'clipboard', 'data', 'esi', 'logs', 'network', 'notifications', 'services']);
});
test('the only origin is the data service, and the only ESI write is the waypoint', () => {
  assert.deepEqual(m.permissions.network, ['https://data.eve-cyno.dev']);
  assert.deepEqual(m.permissions.esi.filter((s: string) => s.includes('.write_')), ['esi-ui.write_waypoint.v1']);
});
test('the settings have the spec\'s defaults and ranges', () => {
  const p = m.contributes.settings.properties;
  assert.deepEqual(Object.keys(p), ['expiryMinutes', 'alarmLoudJumps', 'alarmQuietJumps', 'alarmSound', 'alarmTone', 'alarmQuietTone', 'alarmVolume', 'homeSystems']);
  assert.deepEqual([p.expiryMinutes.default, p.expiryMinutes.minimum, p.expiryMinutes.maximum], [15, 1, 240]);
  assert.deepEqual([p.alarmLoudJumps.default, p.alarmLoudJumps.minimum, p.alarmLoudJumps.maximum], [2, 0, undefined]);
  assert.deepEqual([p.alarmQuietJumps.default, p.alarmQuietJumps.minimum, p.alarmQuietJumps.maximum], [5, 0, undefined]);
  assert.equal(p.alarmSound.default, true);
  assert.deepEqual([p.homeSystems.default, p.homeSystems['x-multiline'], p.homeSystems.maxLength], ['', true, 4096]);
});
test('the only pack is the universe', () => assert.deepEqual(m.permissions.data, ['sde.universe']));
test('the clipboard is read only', () => assert.deepEqual(m.permissions.clipboard, ['read']));
test('no network host beyond the data API', () => {
  for (const h of m.permissions.network ?? []) assert.equal(h, 'https://data.eve-cyno.dev');
});
