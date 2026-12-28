// Drift guard (2026-11-10): every bundled pack derived from the SDE must be built from the SDE build of the engine pack
// (cynod/internal/engine/sdepack/MANIFEST, line `sdeVersion <build>`). They had drifted (3607705_20261012 against 3670638_20261104) without a test noticing.
// Guarded: every pack in PACKS of scripts/game-data.mjs. A new SDE-derived pack goes there.
// To fix a red here, refresh every pack from one build: node scripts/refresh-game-data.mjs <build> (docs/release-checklist.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
// The list of bundled packs and how each one names its build: scripts/game-data.mjs (the release check uses the same).
interface Pack { name: string; builds: (root: string) => Array<[string, string]> }
const { PACKS, readBuilds } = (await import(pathToFileURL(join(root, 'scripts', 'game-data.mjs')).href)) as {
  PACKS: Pack[];
  readBuilds: (pack: Pack, root: string) => Array<[string, string]>;
};
const engine = readBuilds(PACKS[0]!, root)[0]![1];

for (const pack of PACKS.slice(1)) {
  test(`${pack.name} is built from the SDE build of the engine pack MANIFEST`, () => {
    for (const [file, build] of readBuilds(pack, root)) {
      assert.equal(build, engine, `${pack.name} (${file}) is SDE ${build}, the engine pack is ${engine}: run scripts/refresh-game-data.mjs (see the header of this test)`);
    }
  });
}
