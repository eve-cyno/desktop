import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ITEM_ID, ITEM_COMMAND } from '../src/pages/surface-feed.js';

// build/test/ -> the plugin root. The host refuses a status.set whose id the manifest does not declare (not_found 'status item').
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const m = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'));

test('the status item id the plugin sends is declared in plugin.json contributes.statusItems', () => {
  const ids = m.contributes.statusItems.map((c: { id: string }) => c.id);
  assert.ok(ids.includes(ITEM_ID), `status.set id ${ITEM_ID} is not in ${JSON.stringify(ids)}`);
});
test('the status item command is a declared command', () => {
  assert.ok(m.contributes.commands.map((c: { id: string }) => c.id).includes(ITEM_COMMAND));
});
test('no source file sends status.set with a literal id that the manifest lacks', () => {
  const ids = new Set(m.contributes.statusItems.map((c: { id: string }) => c.id));
  const src = join(root, 'src');
  const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith('.ts') ? [join(d, e.name)] : []);
  for (const f of walk(src)) {
    for (const mt of readFileSync(f, 'utf8').matchAll(/status\??\.set\(\s*\{\s*id:\s*'([^']+)'/g)) assert.ok(ids.has(mt[1]), `${f}: status.set id '${mt[1]}'`);
  }
});
