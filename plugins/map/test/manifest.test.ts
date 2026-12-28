import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { violations } from './nohost.js';
import { METHODS, IFACE, IFACE_VERSION } from '../src/contract/types.js';

// build/test/ -> the plugin root
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const m = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'));
const svc = m.contributes.services[0];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
}
function offending(files: string[]): string[] {
  return files.filter((f) => /\.[cm]?tsx?$/.test(f)).flatMap((f) => violations(readFileSync(f, 'utf8')).map((v) => `${f}: ${v}`));
}

test('manifest identity', () => {
  assert.equal(m.id, 'dev.evecyno.map');
  assert.equal(m.name, 'Map');
  assert.match(m.version, /^\d+\.\d+\.\d+$/); // set-version.mjs levels it at a release
  assert.equal(m.author, undefined);
  assert.equal(m.main, 'main.html');
  assert.equal(m.background, true);
  assert.equal(m.suspendUnderPressure, true);
});
test('manifest asks for the universe pack, the characters, the location scope, the waypoint scope and the window list (follow, spec 12)', () => assert.deepEqual(m.permissions, { data: ['sde.universe'], characters: 'all', esi: ['esi-location.read_location.v1', 'esi-ui.write_waypoint.v1'], windows: true }));
test('manifest has no way to send data out (no network, no consumed service, no ai, no account)', () => {
  for (const k of ['network', 'services', 'ai', 'account']) assert.equal(m.permissions[k], undefined);
});
test('activation is the service only', () => assert.deepEqual(m.activationEvents, ['onService:evecyno.map']));
test('provides evecyno.map 1.3.0 with exactly the ten methods', () => {
  assert.equal(m.contributes.services.length, 1);
  assert.equal(svc.id, IFACE);
  assert.equal(svc.version, '1.3.0');
  assert.equal(svc.version, IFACE_VERSION);
  assert.deepEqual(Object.keys(svc.methods).sort(), ['clearConnections', 'clearLayer', 'distances', 'removeMarkers', 'route', 'setConnections', 'setLayer', 'system', 'systemsWithin', 'updateMarkers']);
  assert.deepEqual(Object.keys(svc.methods).sort(), [...METHODS].sort());
});
// 1.32 is the first API whose service context carries `firstParty`, which the connection trust gate reads.
test('engines is ^1.32', () => assert.deepEqual(m.engines, { 'eve-cyno-api': '^1.32' }));
test('src imports nothing from host or electron', () => assert.deepEqual(offending(walk(join(root, 'src'))), []));

test('the Animate the map setting: a boolean, on by default, with the board help text', () => {
  assert.deepEqual(m.contributes.settings.properties.animateMap, { type: 'boolean', title: 'Animate the map', description: 'The camera eases to a system, the follow mark sends one ring when your character jumps, and layers fade in. Switched off, the map cuts from one view to the next. While Settings, Appearance, Motion is Reduced the map only cross-fades; at Off it cuts.', default: true });
});
test('the Jump bridge network setting: one multi-line string, default empty, read through eveCyno.settings (no permission)', () => {
  const s = m.contributes.settings;
  assert.equal(s.type, 'object'); assert.deepEqual(Object.keys(s.properties), ['jumpBridges', 'clickShortcuts', 'animateMap']);
  assert.deepEqual(s.properties.jumpBridges, { type: 'string', title: 'Jump bridge network', description: 'One bridge per line, for example C-N4OD --> J5A-IX (a leading structure id is ignored). Works both ways.', 'x-multiline': true, maxLength: 65536, default: '' });
  assert.equal(m.permissions.settings, undefined, 'settings need no permission');
});

test('the Click shortcuts setting: one boolean, default on, spec 8 text; no permission', () => {
  assert.deepEqual(m.contributes.settings.properties.clickShortcuts, { type: 'boolean', title: 'Click shortcuts on the map', description: 'Shift+click draws a route to a system. Ctrl+click sends it to the character you follow, Ctrl+Shift+click to all online characters. Off: a click only selects; the right-click menu stays.', default: true });
  assert.equal(m.permissions.settings, undefined);
});
