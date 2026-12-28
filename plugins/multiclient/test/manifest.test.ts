import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// build/test/ -> the plugin root
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const m = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'));

test('manifest asks for exactly the six permissions plus characters: all', () => { assert.deepEqual(Object.keys(m.permissions).sort(), ['characters', 'files', 'gameEvents', 'hotkeys', 'notifications', 'overlays', 'windowThumbnails']); assert.equal(m.permissions.characters, 'all'); });
test('game events: all four families, no logs', () => { assert.deepEqual(m.permissions.gameEvents, ['combat', 'ewar', 'mining', 'notice']); assert.equal(m.permissions.logs, undefined); });
test('manifest has no way to send data out', () => {
  assert.equal(m.permissions.network, undefined);
  assert.equal(m.contributes.services, undefined);
  assert.equal(m.permissions.services, undefined);
});
test('manifest name and author pass the host-name guard', () => { assert.ok(!/eve.?cyno/i.test(m.name)); assert.equal(m.author, undefined); });
test('manifest identity and settings', () => {
  assert.equal(m.id, 'dev.evecyno.multiclient');
  assert.deepEqual(Object.keys(m.contributes.settings.properties).sort(), ['hideDelayMs', 'snap', 'zoomFactor', 'zoomOnHover']);
  assert.deepEqual(m.contributes.overlays, [{ id: 'thumb', entry: 'overlay.html' }, { id: 'badge', entry: 'badge.html' }]);
});

test('badge.html: same CSS and sprite as overlay.html, a module script from self, no inline script, no event-handler attribute', () => {
  const badge = readFileSync(join(root, 'static', 'badge.html'), 'utf8');
  const over = readFileSync(join(root, 'static', 'overlay.html'), 'utf8');
  const sprite = (h: string): string => h.slice(h.indexOf('<svg class="mc-sprite"'), h.indexOf('</svg>', h.indexOf('<svg class="mc-sprite"')) + 6);
  assert.ok(sprite(badge).length > 100);
  assert.equal(sprite(badge), sprite(over));
  assert.match(badge, /<link rel="stylesheet" href="overlay\.css">/);
  assert.match(badge, /<script type="module" src="pages\/badge\.js"><\/script>/);
  const scripts = [...badge.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0][1], '', 'no inline script');
  assert.ok(!/\son[a-z]+\s*=/i.test(badge));
  assert.match(badge, /data-t="badges"/);
});

test('manifest needs plugin API 1.29: the binding trigger (row 73) is used', () => { assert.equal(m.engines['eve-cyno-api'], '^1.29'); });

test('manifest needs API 1.29 (windowClass and extraClasses, row 2) and still has no way to send data out', () => {
  assert.equal(m.engines['eve-cyno-api'], '^1.29');
  for (const k of ['network', 'services', 'ai', 'account']) assert.equal(m.permissions[k], undefined, k);
});
