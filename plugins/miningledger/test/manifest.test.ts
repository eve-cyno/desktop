import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// build/test/ -> the plugin root
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const m = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'));

test('manifest identity and API range', () => {
  assert.equal(m.id, 'dev.evecyno.miningledger');
  assert.equal(m.engines['eve-cyno-api'], '^1.4');
});
test('manifest asks for exactly the five permissions', () => assert.deepEqual(Object.keys(m.permissions).sort(), ['characters', 'files', 'gameEvents', 'network', 'storage']));
test('game events: mining only; all characters; the data host only', () => {
  assert.deepEqual(m.permissions.gameEvents, ['mining']);
  assert.equal(m.permissions.characters, 'all');
  assert.deepEqual(m.permissions.network, ['https://data.eve-cyno.dev']);
});
test('manifest has no esi, logs or services', () => {
  assert.equal(m.permissions.esi, undefined);
  assert.equal(m.permissions.logs, undefined);
  assert.equal(m.permissions.services, undefined);
  assert.equal(m.contributes?.services, undefined);
});
test('storage quota is 1 MB', () => assert.deepEqual(m.permissions.storage, { quotaMB: 1 }));
test('manifest name passes the host-name guard; the author is EVE-Cyno (first-party)', () => { assert.ok(!/eve.?cyno/i.test(m.name)); assert.equal(m.author, 'EVE-Cyno'); });
test('the version is the plugin\'s own, a plain x.y.z', () => assert.match(m.version, /^\d+\.\d+\.\d+$/));
