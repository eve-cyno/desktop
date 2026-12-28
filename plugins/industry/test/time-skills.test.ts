// The list of skills that shorten a manufacturing job (src/plan/skills.ts TIME_SKILLS) against the real engine and the SDE. The engine's
// Catalog names only the six named skills, so the plugin keeps the list; a data release that adds or drops one must fail here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ENGINE_HELPER, engineHelper } from './fakes/oracle.js';
import { MAX_SKILL_LEVELS, NAMED_SKILLS, TIME_SKILLS } from '../src/plan/skills.js';

/** The sweep's end: above every type id of the SDE (the highest product is checked to stay well below it). */
const END = 120_000;

test('the list is sorted, holds no named skill and fits into one levels field', () => {
  assert.deepEqual([...TIME_SKILLS], [...new Set(TIME_SKILLS)].sort((a, b) => a - b));
  const named = new Set<number>(Object.values(NAMED_SKILLS).map((s) => s.typeId));
  assert.deepEqual(TIME_SKILLS.filter((id) => named.has(id)), []);
  assert.ok(TIME_SKILLS.length <= MAX_SKILL_LEVELS);
});

test('real engine: the recipes name exactly the time skills of the list, and the Catalog names none of them', { timeout: 300_000 }, async (t) => {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client } = await h.realClient();
  try {
    const named = new Set<number>(Object.values(NAMED_SKILLS).map((s) => s.typeId));
    const found = new Set<number>();
    let last = 0, recipes = 0;
    for (let typeId = 1; typeId < END; typeId++) {
      let r: { activities?: Array<{ timeSkills?: Array<{ typeId: number }> }> };
      try { r = await client.recipe({ typeId }) as never; } catch (e) {
        if ((e as { code?: string }).code !== 'unknown_type') throw e;
        continue;
      }
      if ((r.activities ?? []).length === 0) continue;
      recipes++; last = typeId;
      for (const a of r.activities!) for (const s of a.timeSkills ?? []) if (!named.has(s.typeId)) found.add(s.typeId);
    }
    t.diagnostic(`${recipes} recipes, the highest product is ${last}`);
    assert.ok(recipes > 5_000, `${recipes} recipes`);
    assert.ok(last < END - 5_000, `the product ${last} is near the end of the sweep: raise END`);
    assert.deepEqual([...found].sort((a, b) => a - b), [...TIME_SKILLS]);
    // Why the plugin keeps the list. When this fails the Catalog can name them, and the list can go.
    const catalog = (await client.catalog() as { skills: Array<{ typeId: number }> }).skills.map((s) => s.typeId);
    assert.deepEqual(catalog.filter((id) => TIME_SKILLS.includes(id)), []);
  } finally { client.dispose(); }
});

test('SDE: the list is every type with a bonus in manufactureTimePerLevel', async (t) => {
  const { sdePath } = (await import(pathToFileURL(ENGINE_HELPER).href)) as { sdePath: () => string };
  const sde = sdePath();
  if (!existsSync(sde)) { t.skip(`no SDE at ${sde}`); return; }
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(sde, { readOnly: true });
  try {
    assert.equal((db.prepare('SELECT attributeName AS n FROM dgmAttributeTypes WHERE attributeID = 1982').get() as { n: string }).n, 'manufactureTimePerLevel');
    const rows = db.prepare('SELECT typeID AS id FROM dgmTypeAttributes WHERE attributeID = 1982 AND COALESCE(valueInt, valueFloat) < 0 ORDER BY typeID').all() as Array<{ id: number }>;
    assert.deepEqual(rows.map((r) => r.id), [...TIME_SKILLS]);
  } finally { db.close(); }
});
