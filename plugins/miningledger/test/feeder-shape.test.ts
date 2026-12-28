import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FEEDER_MINED, FEEDER_CRIT, FEEDER_RESIDUE } from './fixtures.js';

// Pins the synthetic Gamelog text of the live check (host/src/testmode-gamelog-gen.ts, `line.mined/crit/residue`) against the wording of
// the spec (parse.go 290-299). No host import: the generator is read as text, so a change there fails here until the fixture follows.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const WORDING = join(ROOT, 'cynod', 'internal', 'gamelog', 'wording.go');
const GEN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'host', 'src', 'testmode-gamelog-gen.ts');

test('the fixture lines carry the wording of the spec', () => {
  assert.match(FEEDER_MINED(63), /^\(mining\) You mined (?:<b>)?63(?:<\/b>)? units of (?:<b>)?Veldspar(?:<\/b>)?$/);
  assert.match(FEEDER_CRIT(21), /^\(mining\) Critical mining success! You mined an additional 21 units of Veldspar$/);
  assert.match(FEEDER_RESIDUE(12), /^\(mining\) Additional 12 units depleted from asteroid as residue$/);
});

test('the generator still writes the fixture lines, in full', () => {
  const src = readFileSync(GEN, 'utf8');
  assert.ok(src.includes('`(mining) You mined <b>${units}</b> units of <b>${ORE}</b>`'), 'mined line');
  assert.ok(src.includes('`(mining) Critical mining success! You mined an additional ${extra} units of ${ORE}`'), 'crit line');
  assert.ok(src.includes('`(mining) Additional ${units} units depleted from asteroid as residue`'), 'residue line');
  assert.ok(src.includes("const ORE = 'Veldspar'"), 'ore');
});

test('the parser of cynod still has the phrases the lines rely on', () => {
  const go = readFileSync(WORDING, 'utf8');
  assert.ok(go.includes('`^You mined ` + n + ` units? of (.+?)\\.?$`'), 'MiningYield');
  assert.ok(go.includes('(?i)critical mining success'), 'MiningCrit');
  assert.ok(go.includes('(?i)^Additional ` + n + ` units? depleted from asteroid as residue'), 'MiningResidue');
});
