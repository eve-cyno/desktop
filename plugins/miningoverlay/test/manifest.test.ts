// The manifest pin: the exact permission set of the Mining Overlay. Adding a permission is a reviewed decision, never a side effect:
// a data-out item (network, services, ai, account) would also turn the entity names of other log lines off without a word, and every other
// item widens what the user is asked to allow. The host parse of this file runs in the host's own self-tests (selftest-manifest and
// selftest-bundled-grants scan plugins/*/plugin.json), so this test reads plain JSON and imports nothing of the host.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// build/test/ -> the plugin root
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const readJson = (...p: string[]): Record<string, any> => JSON.parse(readFileSync(join(root, ...p), 'utf8'));
const m = readJson('plugin.json');

const SHIP_TYPE_SCOPE = 'esi-location.read_ship_type.v1';
const PINNED = {
  id: 'dev.evecyno.miningoverlay',
  name: 'Mining Overlay',
  author: 'EVE-Cyno',
  version: '0.1.6',
  engines: { 'eve-cyno-api': '^1.29' },
  main: 'main.html',
  activationEvents: ['onStartup'],
  icon: 'asteroid',
  description: 'An always-on-top list of your mining characters: cycle, m³ per hour and an estimate of the hold.',
  permissions: {
    gameEvents: ['mining', 'notice'],
    overlays: true,
    hotkeys: true,
    characters: 'all',
    optional: { esi: [SHIP_TYPE_SCOPE] },
  },
  contributes: { overlays: [{ id: 'list', entry: 'overlay.html' }] },
};

test('plugin.json is exactly the pinned manifest (no key more, no key less)', () => assert.deepEqual(m, PINNED));

test('the permissions are exactly game events, overlays, hotkeys, characters and the optional ship type scope', () => {
  assert.deepEqual(Object.keys(m.permissions).sort(), ['characters', 'gameEvents', 'hotkeys', 'optional', 'overlays']);
  assert.deepEqual(m.permissions.gameEvents, ['mining', 'notice']);
  assert.equal(m.permissions.overlays, true);
  assert.equal(m.permissions.hotkeys, true, 'the two hotkeys: show or hide the overlay, Reset all but Hauler/Command');
  // esi needs characters other than none, and GameEvent.characterId comes only for a character the grant allows.
  assert.equal(m.permissions.characters, 'all');
});

test('nothing that sends data out or reaches past the overlay: no network, services, ai, account, files, notifications, clipboard, thumbnails, background', () => {
  for (const k of ['network', 'services', 'ai', 'account', 'files', 'notifications', 'clipboard', 'windowThumbnails', 'background', 'windows', 'logs', 'fit']) {
    assert.equal(m.permissions[k], undefined, `permissions.${k}`);
  }
  assert.equal(m.background, undefined, 'manifest background');
  assert.equal(m.contributes.services, undefined, 'contributes.services');
  assert.equal(m.contributes.settings, undefined, 'contributes.settings (the main page holds the settings)');
});

test('storage is not declared: it is always granted with the default quota, and the plugin keeps a few hundred bytes per character', () => {
  assert.equal(m.permissions.storage, undefined);
});

test('ESI is only the optional ship type scope: no required scope, no other optional item', () => {
  assert.equal(m.permissions.esi, undefined, 'no required ESI scope');
  assert.deepEqual(Object.keys(m.permissions.optional), ['esi']);
  assert.deepEqual(m.permissions.optional.esi, [SHIP_TYPE_SCOPE]);
});

test('one overlay, the list, drawn by overlay.html; the main page is main.html; both pages exist', () => {
  assert.deepEqual(m.contributes.overlays, [{ id: 'list', entry: 'overlay.html' }]);
  assert.equal(m.main, 'main.html');
  for (const page of [m.main, m.contributes.overlays[0].entry]) assert.ok(existsSync(join(root, 'static', page)), `static/${page}`);
});

test('API range ^1.29 (optional items need 1.17 or later; only 1.29 hosts verify the index) and version 0.1.6 (0.1.5 is published and immutable)', () => {
  assert.equal(m.engines['eve-cyno-api'], '^1.29');
  assert.equal(m.version, '0.1.6');
});

test('first-party identity: the author is EVE-Cyno and the name passes the host-name guard', () => {
  assert.equal(m.author, 'EVE-Cyno');
  assert.ok(!/eve.?cyno/i.test(m.name), m.name);
});

test('the icon is one the host draws (an unknown name falls back to the generic plugin icon)', () => {
  const appearance = readFileSync(join(root, '..', '..', 'host', 'src', 'appearance.ts'), 'utf8');
  const list = /export const ICONS = \[([^\]]*)\]/.exec(appearance);
  assert.ok(list, 'the host keeps its icon names in one ICONS list');
  const icons = [...list[1].matchAll(/'([a-z]+)'/g)].map((x) => x[1]);
  assert.ok(icons.length > 10, 'the scan reads the list');
  assert.ok(icons.includes(m.icon), m.icon);
  assert.notEqual(m.icon, 'plugin');
});

test('package.json: the id as its name, the manifest version, private, an ES module', () => {
  assert.deepEqual(readJson('package.json'), { name: m.id, version: m.version, private: true, type: 'module' });
});

test('the built folder carries the same plugin.json', () => {
  const built = join(root, 'dist', m.id, 'plugin.json');
  assert.ok(existsSync(built), 'dist/<id> is missing: run scripts/build.mjs before this test');
  assert.deepEqual(JSON.parse(readFileSync(built, 'utf8')), m);
});
