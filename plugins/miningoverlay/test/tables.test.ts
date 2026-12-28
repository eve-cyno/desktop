import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ORES } from '../src/tables/ores.generated.js';
import { HULL_ROWS } from '../src/tables/hulls.generated.js';
import { HULLS, compressedVolume, hull, oreVolume } from '../src/tables/tables.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('ore rows are well formed and unique', () => {
  assert.ok(ORES.length > 100);
  for (const o of ORES) {
    assert.ok(o.name.length > 0 && Number.isInteger(o.typeId) && o.typeId > 0 && o.volume > 0, o.name);
    assert.ok(['ore', 'ice', 'gas'].includes(o.group), o.name);
  }
  assert.equal(new Set(ORES.map((o) => o.name)).size, ORES.length);
  assert.equal(new Set(ORES.map((o) => o.typeId)).size, ORES.length);
});

test('no compressed ore name, the grade names are present', () => {
  assert.deepEqual(ORES.filter((o) => /^(Batch )?Compressed /.test(o.name)), []);
  assert.equal(oreVolume('Veldspar'), 0.1);
  assert.ok(oreVolume('Veldspar II-Grade') !== undefined);
  assert.equal(oreVolume('veldspar'), undefined);
  assert.equal(oreVolume('Compressed Veldspar'), undefined);
});

// SDE compressibleTypes (build 3687575): one compressed unit per raw unit, at the compressed type's volume.
test('compressed volumes come from the SDE compression table, unknown or uncompressible names give undefined', () => {
  assert.equal(compressedVolume('Blue Ice'), 100);
  assert.equal(compressedVolume('White Glaze'), 100);
  assert.equal(compressedVolume('Veldspar'), 0.001);
  assert.equal(compressedVolume('Mercoxit'), 0.4);
  assert.equal(compressedVolume('Fullerite-C50'), 0.1);
  assert.equal(compressedVolume('Compressed Veldspar'), undefined);
  assert.equal(compressedVolume('Nonexistium'), undefined);
  for (const o of ORES) if (o.compressed !== undefined) assert.ok(o.compressed > 0 && o.compressed < o.volume, o.name);
  assert.ok(ORES.filter((o) => o.compressed !== undefined).length > 100);
});

test('hull rows are well formed, unique and in name order', () => {
  assert.equal(HULLS.length, 18);
  for (const h of HULLS) assert.ok(h.name.length > 0 && Number.isInteger(h.typeId) && h.capacity > 0, h.name);
  assert.equal(new Set(HULLS.map((h) => h.name)).size, HULLS.length);
  assert.equal(new Set(HULLS.map((h) => h.typeId)).size, HULLS.length);
  assert.deepEqual(HULLS.map((h) => h.name), HULLS.map((h) => h.name).sort());
});

// Values of SDE build 3687575. A regenerated table that changes them fails here on purpose and is reviewed.
test('Retriever and Venture capacities', () => {
  assert.equal(hull(17478)?.name, 'Retriever');
  assert.equal(hull(17478)?.capacity, 27500);
  assert.equal(hull(32880)?.name, 'Venture');
  assert.equal(hull(32880)?.capacity, 5000);
  assert.equal(hull(1), undefined);
  assert.equal(HULL_ROWS, HULLS);
});

// The SDE of the build the committed tables name: EVE_CYNO_SDE, else the cache scripts/refresh-game-data.mjs fills, else the web checkout's.
const built = /SDE build (\d+),/.exec(readFileSync(join(root, 'src', 'tables', 'ores.generated.ts'), 'utf8'))?.[1];
const cache = join(homedir(), '.cache', 'eve-cyno-sde');
const sameBuild = (file: string) => existsSync(`${file}.build`) && readFileSync(`${file}.build`, 'utf8').startsWith(`${built}_`);
const sde = process.env.EVE_CYNO_SDE ?? [
  ...(existsSync(cache) ? readdirSync(cache).map((d) => join(cache, d, 'sde.sqlite')) : []),
  join(root, '..', '..', '..', 'eve-cyno-web', 'data', 'sde', 'sde.sqlite'),
].find((file) => existsSync(file) && sameBuild(file));

test('the generator reproduces the committed tables byte for byte', { skip: sde !== undefined && existsSync(sde) ? false : `no SDE of build ${built} here (set EVE_CYNO_SDE)` }, () => {
  const out = mkdtempSync(join(tmpdir(), 'gen-sde-'));
  try {
    for (let run = 0; run < 2; run++) {
      const r = spawnSync(process.execPath, [join(root, 'scripts', 'gen-sde.mjs'), '--sde', sde!, '--out-dir', out], { encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      assert.ok(!r.stdout.includes(sde!), 'output names no absolute path');
      for (const f of ['ores.generated.ts', 'hulls.generated.ts']) {
        assert.equal(readFileSync(join(out, f), 'utf8'), readFileSync(join(root, 'src', 'tables', f), 'utf8'), `${f} run ${run + 1}`);
      }
    }
  } finally { rmSync(out, { recursive: true, force: true }); }
});
