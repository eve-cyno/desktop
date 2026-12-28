// The bundled solar-systems list: scripts/build.mjs writes facilities/systems.data.js from the host's universe pack (never into the
// source tree). Reads the build and dist output of this run. Asserts compare strings and numbers only.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SYSTEMS } from '../src/facilities/systems.data.js';
import { securityClass } from '../src/facilities/prefill.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const { systemsModule } = await import(pathToFileURL(join(root, 'scripts', 'systems-data.mjs')).href);
const universe = join(root, '..', '..', 'host', 'data', 'sde.universe', 'universe.json');
const built = join(root, 'build', 'src', 'facilities', 'systems.data.js');
const scratch = mkdtempSync(join(tmpdir(), 'industry-systems-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

test('systems list: Jita is high-sec under id 30000142', () => {
  const jita = SYSTEMS.find((s) => s[0] === 30000142);
  assert.equal(JSON.stringify(jita), '[30000142,"Jita","high"]');
});

test('systems list: a system with a positive status below 0.05 is low-sec (Egbinger, 0.034555)', () => {
  assert.equal(SYSTEMS.find((s) => s[1] === 'Egbinger')?.[2], 'low');
});

test('systems list: one row per system of the universe pack, ids ascending', () => {
  const pack = JSON.parse(readFileSync(universe, 'utf8')) as { systems: { id: number[] } };
  assert.equal(SYSTEMS.length, pack.systems.id.length);
  assert.equal(SYSTEMS.findIndex((s, i) => i > 0 && s[0] <= SYSTEMS[i - 1]![0]), -1);
});

test('systems list: generating twice gives the bytes the build wrote', () => {
  const first = systemsModule(universe, securityClass) as string;
  assert.ok(first === (systemsModule(universe, securityClass) as string), 'two generations differ');
  assert.ok(first === readFileSync(built, 'utf8'), 'the built module differs from a new generation');
});

test('systems list: the installable folder holds the same module, the source tree none', () => {
  const dist = join(root, 'dist', 'dev.evecyno.industry', 'facilities', 'systems.data.js');
  assert.ok(readFileSync(dist, 'utf8') === readFileSync(built, 'utf8'), 'the dist copy differs from the built module');
  assert.equal(existsSync(join(root, 'src', 'facilities', 'systems.data.js')), false);
});

/** Writes `<scratch>/<name>/universe.json` and the manifest.json that states its sha256; refuses a target outside the scratch dir. */
function packFile(name: string, text: string, manifest?: string): string {
  const dir = resolve(scratch, name);
  assert.ok(dir.startsWith(scratch + sep), 'refusing to write outside the scratch dir');
  mkdirSync(dir);
  writeFileSync(join(dir, 'universe.json'), text);
  writeFileSync(join(dir, 'manifest.json'), manifest ?? JSON.stringify({ file: 'universe.json', sha256: createHash('sha256').update(text).digest('hex') }));
  return join(dir, 'universe.json');
}
const systemsPack = (id: unknown[], name: unknown[], security: unknown[]): string => JSON.stringify({ systems: { id, name, security } });

test('systems list: rows are sorted by id whatever the pack order is', () => {
  const f = packFile('unsorted', systemsPack([30000002, 30000001], ['B', 'A'], [0.1, -0.5]));
  assert.equal(systemsModule(f, securityClass), 'export const SYSTEMS = [[30000001,"A","null"],[30000002,"B","low"]];\n');
});

test('systems list: a missing pack and columns of different lengths are refused by name', () => {
  assert.throws(() => systemsModule(join(scratch, 'absent', 'universe.json'), securityClass), /cannot read the universe pack/);
  for (const column of ['id', 'name', 'security']) {
    const systems: Record<string, unknown[]> = { id: [30000001, 30000002], name: ['A', 'B'], security: [1, 1] };
    systems[column]!.pop();
    const f = packFile(`short-${column}`, JSON.stringify({ systems }));
    assert.throws(() => systemsModule(f, securityClass), /columns .* different lengths/);
  }
  assert.throws(() => systemsModule(packFile('bare', '{}'), securityClass), /no systems columns/);
});

test('systems list: a pack that is not JSON is refused, and the message names no path', () => {
  const f = packFile('notjson', 'not json');
  assert.throws(() => systemsModule(f, securityClass), (e: Error) => /cannot read the universe pack .*: not JSON/.test(e.message) && !e.message.includes(scratch));
});

test('systems list: a row without a safe-integer id, a string name and a finite security is refused', () => {
  // raw JSON texts: 1e999 reads back as Infinity
  const bad: [string, string, string][] = [
    ['"30000001"', '"A"', '1'], ['1.5', '"A"', '1'], ['9007199254740992', '"A"', '1'], ['null', '"A"', '1'],
    ['30000001', '5', '1'], ['30000001', 'null', '1'],
    ['30000001', '"A"', 'null'], ['30000001', '"A"', '"0.5"'], ['30000001', '"A"', '1e999'],
  ];
  bad.forEach(([id, name, security], i) => {
    const f = packFile(`row-${i}`, `{"systems":{"id":[30000000,${id}],"name":["Z",${name}],"security":[1,${security}]}}`);
    assert.throws(() => systemsModule(f, securityClass), /systems row 1 is not/, `${id} ${name} ${security}`);
  });
});

test('systems list: a pack whose sha256 is not the one its manifest states is refused', () => {
  const text = systemsPack([30000001], ['A'], [1]);
  const refused: [string, string, RegExp][] = [
    ['other-sha', JSON.stringify({ sha256: '0'.repeat(64) }), /sha256 .* does not match/],
    ['no-sha', '{}', /manifest .* no sha256/],
    ['bad-manifest', 'not json', /cannot read the universe pack manifest .*: not JSON/],
  ];
  for (const [name, manifest, want] of refused) {
    const f = packFile(name, text, manifest);
    assert.throws(() => systemsModule(f, securityClass), (e: Error) => want.test(e.message) && !e.message.includes(scratch), name);
  }
  const alone = packFile('no-manifest', text);
  const manifest = resolve(dirname(alone), 'manifest.json');
  assert.ok(manifest.startsWith(scratch + sep), 'refusing to remove outside the scratch dir');
  rmSync(manifest);
  assert.throws(() => systemsModule(alone, securityClass), /cannot read the universe pack manifest .*: ENOENT/);
});
