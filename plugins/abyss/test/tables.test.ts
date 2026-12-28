import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NPCS, SDE_BUILD } from '../src/tables/npcs.generated.js';
import { npc, npcByName } from '../src/tables/tables.js';

// The spike's table (tools/spike/npc-table.json): name and type id by index, one SDE build.
const spike = JSON.parse(readFileSync(join(process.cwd(), 'plugins/abyss/tools/spike/npc-table.json'), 'utf8')) as {
  sde_build: string;
  npcs: { i: number; type_id: number; name: string }[];
};

test('119 rows, names and type ids equal the spike table index by index', () => {
  assert.equal(NPCS.length, 119);
  assert.equal(spike.npcs.length, 119);
  spike.npcs.forEach((s, i) => {
    assert.equal(NPCS[i].typeId, s.type_id, `typeId at ${i}`);
    assert.equal(NPCS[i].name, s.name, `name at ${i}`);
  });
});

test('same sde_build as the spike', () => {
  assert.equal(SDE_BUILD, spike.sde_build);
});

test('spot facts from the SDE', () => {
  assert.equal(npcByName('Sparkneedle Tessella')?.damage.dominant, 'em');
  assert.ok(npcByName('Striking Leshak')?.effects.some((e) => e.kind === 'remote_armor_repair'));
  assert.ok(npcByName('Devoted Smith')?.effects.some((e) => e.kind === 'energy_neutralizer'));
});

test('every band is one of the four', () => {
  for (const n of NPCS) assert.ok(['kill first', 'kill next', 'kill last', 'unrated'].includes(n.priority.band), n.name);
});

test('lookups: by type id and by exact name; a miss is undefined', () => {
  const n = NPCS[96];
  assert.equal(npc(n.typeId), n);
  assert.equal(npcByName(n.name), n);
  assert.equal(npc(1), undefined);
  assert.equal(npcByName('Pilot Alpha'), undefined);
  assert.equal(npcByName('sparkneedle tessella'), undefined);
});

// "Karybdis Tyrannos" and "Scylla Tyrannos" are NPC character names; the types are the Drifter battleships and cruisers.
import { KARYBDIS_BY_TIER, KARYBDIS_ID, SCYLLA_ID, SCYLLA_TYPES, aliasIdByName, npcFor } from '../src/tables/tables.js';

test('Drifter alias: the six battleships rise 100..600 dps with the id, share HP and resists; the three cruisers are 40 dps', () => {
  const byId = (t: number) => NPCS.find((n) => n.typeId === t)!;
  assert.deepEqual(KARYBDIS_BY_TIER.map((t) => byId(t).damage.dps), [100, 200, 300, 400, 500, 600]);
  assert.deepEqual([...KARYBDIS_BY_TIER].sort((a, b) => a - b), [...KARYBDIS_BY_TIER], 'tier order is the type id order');
  for (const t of KARYBDIS_BY_TIER) {
    assert.deepEqual(byId(t).shield, byId(KARYBDIS_BY_TIER[0]!).shield);
    assert.deepEqual(byId(t).armor, byId(KARYBDIS_BY_TIER[0]!).armor);
  }
  for (const t of SCYLLA_TYPES) assert.equal(byId(t).damage.dps, 40);
});

test('Drifter alias: the synthetic ids are no SDE type and pass the HUD guard range', () => {
  for (const id of [KARYBDIS_ID, SCYLLA_ID]) {
    assert.ok(Number.isInteger(id) && id >= 1 && id <= 0x7fffffff);
    assert.equal(NPCS.some((n) => n.typeId === id), false);
  }
});

test('Drifter alias: names map to the synthetic ids, anything else does not', () => {
  assert.equal(aliasIdByName('Karybdis Tyrannos'), KARYBDIS_ID);
  assert.equal(aliasIdByName('Scylla Tyrannos'), SCYLLA_ID);
  for (const n of ['karybdis tyrannos', 'Karybdis Tyrannos ', 'Karybdis', 'Scylla Tyrannos Fan', '']) assert.equal(aliasIdByName(n), undefined, n);
});

test('Drifter alias: Karybdis follows the picked tier; with no tier it names no figure; Scylla is the common cruiser row', () => {
  const byId = (t: number) => NPCS.find((n) => n.typeId === t)!;
  for (let tier = 1; tier <= 6; tier++) {
    const r = npcFor(KARYBDIS_ID, tier)!;
    assert.equal(r.name, 'Karybdis Tyrannos');
    assert.equal(r.damage.dps, byId(KARYBDIS_BY_TIER[tier - 1]!).damage.dps, `tier ${tier}`);
  }
  for (const tier of [null, 0]) {
    const r = npcFor(KARYBDIS_ID, tier)!;
    assert.equal(r.name, 'Karybdis Tyrannos');
    assert.ok(!Number.isFinite(r.damage.dps), 'no invented figure');
  }
  const s = npcFor(SCYLLA_ID, 3)!;
  assert.equal(s.name, 'Scylla Tyrannos');
  assert.equal(s.damage.dps, 40);
  assert.deepEqual(s.effects, [], 'the cruisers differ in ewar: only what all three share');
  assert.equal(npc(KARYBDIS_ID)?.family, 'Drifter');
});
