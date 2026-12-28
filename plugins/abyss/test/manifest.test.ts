// The manifest pin: the exact permission set of the Abyss Overlay. Adding a permission is a reviewed decision, never a side effect:
// a data-out item (network, services, ai, account) would also turn the entity names of other log lines off without a word, and every other
// item widens what the user is asked to allow. `notice` is here now (Jump, Dock and Undock end a run, and a marker kind may join that
// family later) so a later version adds no permission and no re-prompt. The host parse of this file runs in the host's own self-tests
// (selftest-manifest and selftest-bundled-grants scan plugins/*/plugin.json), so this test reads plain JSON and imports nothing of the host.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// build/test/ -> the plugin root
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const readJson = (...p: string[]): Record<string, any> => JSON.parse(readFileSync(join(root, ...p), 'utf8'));
const m = readJson('plugin.json');

const PINNED = {
  id: 'dev.evecyno.abyss',
  name: 'Abyss Overlay',
  author: 'EVE-Cyno',
  version: '0.1.7',
  engines: { 'eve-cyno-api': '^1.29' },
  main: 'main.html',
  activationEvents: ['onStartup'],
  icon: 'vortex',
  description: 'An always-on-top list of the NPCs in your Abyssal room, read from your game log: counts, kill order, damage and weak resists.',
  permissions: { gameEvents: ['combat', 'ewar', 'notice'], overlays: true, hotkeys: true },
  contributes: { overlays: [{ id: 'hud', entry: 'overlay.html' }] },
};

test('plugin.json is exactly the pinned manifest (no key more, no key less)', () => assert.deepEqual(m, PINNED));

test('the permissions are exactly game events (combat, ewar, notice), overlays and hotkeys', () => {
  assert.deepEqual(Object.keys(m.permissions).sort(), ['gameEvents', 'hotkeys', 'overlays']);
  assert.deepEqual(m.permissions.gameEvents, ['combat', 'ewar', 'notice']);
  assert.equal(m.permissions.overlays, true);
  assert.equal(m.permissions.hotkeys, true);
});

test('nothing that sends data out or reaches past the overlay: no network, services, ai, account, characters, esi, optional, files, notifications, clipboard, thumbnails, background, wasm', () => {
  for (const k of ['network', 'services', 'ai', 'account', 'characters', 'esi', 'optional', 'files', 'notifications', 'clipboard', 'windowThumbnails', 'background', 'wasm', 'windows', 'logs', 'fit', 'storage', 'data', 'database']) {
    assert.equal(m.permissions[k], undefined, `permissions.${k}`);
  }
  for (const k of ['background', 'wasm']) assert.equal(m[k], undefined, `manifest ${k}`);
  assert.equal(m.contributes.services, undefined, 'contributes.services');
  assert.equal(m.contributes.settings, undefined, 'contributes.settings (the main page holds the settings)');
});

test('one overlay, the HUD, drawn by overlay.html; the main page is main.html; both pages exist', () => {
  assert.deepEqual(m.contributes.overlays, [{ id: 'hud', entry: 'overlay.html' }]);
  assert.equal(m.main, 'main.html');
  for (const page of [m.main, m.contributes.overlays[0].entry]) assert.ok(existsSync(join(root, 'static', page)), `static/${page}`);
  assert.ok(existsSync(join(root, 'static', 'style.css')), 'static/style.css');
});

test('API range ^1.29 and version 0.1.7 (0.1.6 is published and immutable)', () => {
  assert.equal(m.engines['eve-cyno-api'], '^1.29');
  assert.equal(m.version, '0.1.7');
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
