import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodePack } from '../src/data/pack.js';
import { searchSystems } from '../src/logic/search.js';
import { tinyPack } from './fixtures.js';

const names = ['Jita', 'Jitanai', 'New Jita', 'Ajita', 'jit', '1DQ1-A', 'Amarr', 'Perimeter'];
const u = decodePack(tinyPack({ systems: names.map((name, i) => ({ id: 100 + i, name })) }), 'x');
const found = (q: string, limit?: number) => searchSystems(u, q, limit).map(i => u.names[i]);

test('search ranks exact, then prefix, then substring, case-insensitive', () => {
  assert.deepEqual(found('JITA'), ['Jita', 'Jitanai', 'Ajita', 'New Jita']);
  assert.equal(found('jit')[0], 'jit');
});
test('search finds 1DQ1-A from "1dq"', () => assert.equal(u.names[searchSystems(u, '1dq')[0]], '1DQ1-A'));
test('search returns nothing for blank input or more than 64 characters', () => {
  assert.deepEqual(searchSystems(u, ''), []); assert.deepEqual(searchSystems(u, '   '), []); assert.deepEqual(searchSystems(u, 'a'.repeat(65)), []);
});
test('search honours the limit (default 8) and trims the query', () => {
  assert.equal(found('a', 2).length, 2); assert.ok(found('a').length <= 8); assert.equal(found('  amarr ')[0], 'Amarr');
});

// ---- the typeahead rows (search-view.ts and the route fields) ----------------------------------------------------------------------------------------
import { searchRows, TYPEAHEAD_MAX } from '../src/logic/search.js';
import { bundled } from './bundled.js';

test('searchRows: at most 8 rows, prefix first, with name, security and region', () => {
  const real = bundled();
  const rows = searchRows(real, 'C-N');
  assert.ok(rows.length > 0 && rows.length <= TYPEAHEAD_MAX && TYPEAHEAD_MAX === 8);
  assert.equal(rows[0].name, 'C-N4OD', 'query C-N returns C-N4OD first');
  assert.ok(rows.every(r => /^-?\d\.\d$/.test(r.security) && r.region.length > 0 && /^\d\d$/.test(r.secKey)));
  const prefix = rows.filter(r => r.name.toLowerCase().startsWith('c-n'));
  assert.deepEqual(rows.slice(0, prefix.length).map(r => r.name), prefix.map(r => r.name), 'prefix matches come before substring matches');
  assert.equal(rows[0].id, real.ids[rows[0].index]);
});
test('searchRows: undrawn systems are never offered, blank gives nothing, the limit is honoured', () => {
  const real = bundled();
  for (const r of searchRows(real, 'a', 50)) assert.equal(real.drawn[r.index], 1);
  assert.deepEqual(searchRows(real, ''), []); assert.equal(searchRows(real, 'a', 3).length, 3);
});
