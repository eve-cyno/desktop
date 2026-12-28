// The generator's compressed-form rule, run on a small synthetic dump (the real attribute values for the yield, invented ores).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ORES } from '../src/ores.generated.js';
import { REPROCESS } from '../src/reprocess.generated.js';

const script = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'gen-ores.mjs');

function dump(): Record<string, string> {
  const ore = (id: number, name: string, portion: number, pub = 1): string => `${id},462,${name},1,${portion},${pub}`;
  const gas = (id: number, name: string, volume: number, cg: number, portion = 1, pub = 1): string => `${id},${cg === 0 ? 711 : cg},${name},${volume},${portion},${pub}`;
  return {
    'invGroups.csv': 'groupID,categoryID,groupName\n462,25,Veldspar\n465,25,Ice\n711,2,Harvestable Cloud\n4168,2,Compressed Gas\n4169,2,Other Gas\n1218,16,Reprocessing\n',
    'invTypes.csv': ['typeID,groupID,typeName,volume,portionSize,published',
      ore(1230, 'Veldspar', 100), ore(62516, 'Compressed Veldspar', 100),
      ore(9001, 'Foo', 100), ore(9002, 'Compressed Foo', 100), // materials differ: not mapped
      ore(9003, 'Bar', 100), ore(9004, 'Compressed Bar', 50), // portion differs: not mapped
      ore(9005, 'Baz', 100), // no compressed form
      ore(9006, 'Qux', 100), ore(9007, 'Compressed Qux', 100, 0), // unpublished: not mapped
      ore(9008, 'Gas-less', 100), ore(9009, 'Compressed Gas-less', 100), // neither has materials: not mapped
      gas(30370, 'Fullerite-C50', 1, 0), gas(62399, 'Compressed Fullerite-C50', 0.1, 4168), // 10 %: mapped
      gas(25268, 'Amber Cytoserocin', 10, 0), gas(62396, 'Compressed Amber Cytoserocin', 1, 4168), // 10 %: mapped
      gas(49787, 'Hiemal Tricarboxyl Vapor', 1, 0), // no compressed form
      gas(9101, 'Onepct', 10, 0), gas(9102, 'Compressed Onepct', 0.1, 4168), // 1 %: not mapped
      gas(9103, 'Wronggroup', 1, 0), gas(9104, 'Compressed Wronggroup', 0.1, 4169), // wrong group: not mapped
      gas(9105, 'Portion', 1, 0, 1), gas(9106, 'Compressed Portion', 0.1, 4168, 2), // portion differs: not mapped
      gas(9107, 'Unpub', 1, 0), gas(9108, 'Compressed Unpub', 0.1, 4168, 1, 0), // unpublished: not mapped
      '34,18,Tritanium,0.01,1,1', '60377,1218,Simple Ore Processing,0.01,1,1', '3385,1218,Reprocessing,0.01,1,1', '3389,1218,Reprocessing Efficiency,0.01,1,1'].join('\n') + '\n',
    'invTypeMaterials.csv': 'typeID,materialTypeID,quantity\n1230,34,400\n62516,34,400\n9001,34,400\n9002,34,399\n9003,34,400\n9004,34,400\n9005,34,400\n9006,34,400\n9007,34,400\n',
    'dgmTypeAttributes.csv': ['typeID,attributeID,valueInt,valueFloat', '3385,379,,3.0', '3389,379,,2.0', '27174,379,,4.0', '35836,2722,,5.5', '46640,717,,0.53', '46640,2357,,1.12', '60377,379,,2.0',
      ...[1230, 9001, 9003, 9005, 9006, 9008].map((id) => `${id},790,,60377.0`)].join('\n') + '\n',
  };
}

test('the generator maps a compressed form only when portion size and materials equal the ore\'s', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ml-gen-'));
  try {
    mkdirSync(join(dir, 'in'));
    for (const [f, t] of Object.entries(dump())) writeFileSync(join(dir, 'in', f), t);
    const r = spawnSync(process.execPath, [script, '--in', join(dir, 'in'), '--date', '2026-01-01', '--out', join(dir, 'ores.ts'), '--out-reprocess', join(dir, 'repro.ts')], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const out = readFileSync(join(dir, 'ores.ts'), 'utf8');
    const line = (n: string): string => out.split('\n').find((l) => l.includes(`name: "${n}",`)) ?? '';
    assert.match(line('Veldspar'), /compressedId: 62516 \}/);
    for (const n of ['Foo', 'Bar', 'Baz', 'Qux', 'Gas-less']) assert.doesNotMatch(line(n), /compressedId/, n);
    assert.doesNotMatch(out, /name: "Compressed /); // compressed forms are never rows
    assert.match(line('Fullerite-C50'), /compressedId: 62399 \}/);
    assert.match(line('Amber Cytoserocin'), /compressedId: 62396 \}/);
    for (const n of ['Hiemal Tricarboxyl Vapor', 'Onepct', 'Wronggroup', 'Portion', 'Unpub']) assert.doesNotMatch(line(n), /compressedId/, n);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the committed table maps known pairs and every mapped id is its own type', () => {
  const byId = new Map(ORES.map((o) => [o.typeId, o]));
  assert.equal(byId.get(46317)?.compressedId, 62506); // Shining Loparite
  assert.equal(byId.get(45512)?.compressedId, 62504); // Loparite
  assert.equal(byId.get(1230)?.compressedId, 62516); // Veldspar
  assert.equal(byId.get(46313)?.compressedId, 62512); // Shining Xenotime
  const mapped = ORES.filter((o) => o.compressedId !== undefined);
  assert.ok(mapped.length > 150, `mapped: ${mapped.length}`);
  const ids = mapped.map((o) => o.compressedId!);
  assert.equal(new Set(ids).size, ids.length);
  for (const o of mapped) {
    assert.ok(Number.isInteger(o.compressedId) && o.compressedId! > 0 && !byId.has(o.compressedId!), o.name);
    if (o.group !== 'gas') assert.ok(REPROCESS[o.typeId] !== undefined, `${o.name}: a compressed id only where the ore reprocesses`); // the 1:1 proof needs materials (gas: the 10 % volume rule)
  }
});

test('the committed table maps gas to Compressed Gas at exactly 10 % of the volume, 1 to 1', () => {
  const byId = new Map(ORES.map((o) => [o.typeId, o]));
  assert.equal(byId.get(30370)?.compressedId, 62399); // Fullerite-C50
  assert.equal(byId.get(25268)?.compressedId, 62396); // Amber Cytoserocin
  assert.equal(byId.get(49787)?.compressedId, undefined); // Hiemal Tricarboxyl Vapor has no compressed form
  const gas = ORES.filter((o) => o.group === 'gas');
  assert.equal(gas.filter((o) => o.compressedId !== undefined).length, 27);
  const volumes: Record<number, number> = { 62399: 0.1, 62396: 1 };
  for (const o of gas) if (o.compressedId !== undefined && volumes[o.compressedId] !== undefined) assert.ok(Math.abs(volumes[o.compressedId]! / o.volume - 0.1) < 1e-9, o.name);
});
