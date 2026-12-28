import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// build/test/ -> the plugin root
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const archive = join(root, 'scripts', 'archive.mjs'), entry = join(root, 'scripts', 'entry.mjs');
const PREFIX = 'https://downloads.example.test/plugins/dev.evecyno.industry/0.1.0/';
const perms = { characters: 'all', esi: ['esi-skills.read_skills.v1'], storage: { quotaMB: 20 }, data: ['market.hubs'], services: { 'assets.stock': '^1', 'assets.industry': '^1' }, optional: { esi: ['esi-universe.read_structures.v1'], notifications: true } };

// A temp tree: <t>/src/plugin.json (+ a file), <t>/out/ with the archive made by archive.mjs.
function fixture(extra?: Buffer): { t: string; src: string; out: string; zip: string } {
  const t = mkdtempSync(join(tmpdir(), 'in-entry-'));
  const src = join(t, 'src'), out = join(t, 'out');
  mkdirSync(src); mkdirSync(out);
  writeFileSync(join(src, 'plugin.json'), JSON.stringify({ id: 'dev.evecyno.industry', name: 'Industry', author: 'EVE-Cyno', version: '0.1.0', engines: { 'eve-cyno-api': '^1.32' }, main: 'main.html', wasm: true, permissions: perms }));
  writeFileSync(join(src, 'main.html'), '<p>x</p>');
  if (extra) writeFileSync(join(src, 'big.bin'), extra);
  const a = spawnSync(process.execPath, [archive, '--src', src, '--out', out], { encoding: 'utf8' });
  assert.equal(a.status, 0, a.stderr);
  return { t, src, out, zip: join(out, 'dev.evecyno.industry-0.1.0.zip') };
}
const run = (...a: string[]) => spawnSync(process.execPath, [entry, ...a], { encoding: 'utf8' });
const baseEntry = { schema: 1, id: 'dev.evecyno.industry', type: 'plugin', name: 'Industry', author: 'EVE-Cyno', versions: [{ version: '0.0.9', released: '2026-01-01', changes: 'old', engines: '^1.32', permissions: {}, url: 'https://x.test/a.zip', sha256: 'a'.repeat(64), size: 5 }] };
const flags = (file: string) => ['--entry', file, '--url-prefix', PREFIX, '--released', '2026-11-21', '--changes', 'First Marketplace release.'];

test('prints the zip name, sha256 and size; names no absolute path', () => {
  const f = fixture();
  try {
    const r = run('--src', f.src, '--out', f.out);
    assert.equal(r.status, 0, r.stderr);
    const bytes = readFileSync(f.zip);
    assert.ok(r.stdout.includes(crypto.createHash('sha256').update(bytes).digest('hex')));
    assert.ok(r.stdout.includes(`size ${bytes.length}`));
    assert.ok(r.stdout.includes('dev.evecyno.industry-0.1.0.zip'));
    assert.ok(![f.t, tmpdir(), root].some(p => (r.stdout + r.stderr).includes(p)));
  } finally { rmSync(f.t, { recursive: true, force: true }); }
});

test('--entry adds the version block at the top of versions, engines and permissions copied verbatim', () => {
  const f = fixture(), file = join(f.t, 'entry.json');
  writeFileSync(file, JSON.stringify(baseEntry));
  try {
    const r = run('--src', f.src, '--out', f.out, ...flags(file));
    assert.equal(r.status, 0, r.stderr);
    const e = JSON.parse(readFileSync(file, 'utf8'));
    const bytes = readFileSync(f.zip);
    assert.equal(e.versions.length, 2);
    assert.equal(e.versions[1].version, '0.0.9');
    assert.deepEqual(e.versions[0], {
      version: '0.1.0', released: '2026-11-21', changes: 'First Marketplace release.', engines: '^1.32', permissions: perms,
      url: `${PREFIX}dev.evecyno.industry-0.1.0.zip`, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), size: bytes.length,
    });
    assert.equal(e.id, 'dev.evecyno.industry');
  } finally { rmSync(f.t, { recursive: true, force: true }); }
});

test('an entry file whose type, name or author disagree with plugin.json is refused and left alone', () => {
  const f = fixture(), file = join(f.t, 'entry.json');
  try {
    for (const bad of [{ type: 'theme' }, { name: 'Other' }, { author: 'Someone Else' }, { author: undefined }]) {
      const doc = JSON.stringify({ ...baseEntry, ...bad });
      writeFileSync(file, doc);
      const r = run('--src', f.src, '--out', f.out, ...flags(file));
      assert.equal(r.status, 1, JSON.stringify(bad));
      assert.match(r.stderr, /missing or disagrees/);
      assert.equal(readFileSync(file, 'utf8'), doc);
    }
  } finally { rmSync(f.t, { recursive: true, force: true }); }
});

test('a version already in the file is refused and the file is left byte for byte', () => {
  const f = fixture(), file = join(f.t, 'entry.json');
  writeFileSync(file, JSON.stringify(baseEntry));
  try {
    assert.equal(run('--src', f.src, '--out', f.out, ...flags(file)).status, 0);
    const before = readFileSync(file);
    const r = run('--src', f.src, '--out', f.out, ...flags(file));
    assert.equal(r.status, 1);
    assert.match(r.stderr, /already/);
    assert.ok(readFileSync(file).equals(before));
  } finally { rmSync(f.t, { recursive: true, force: true }); }
});

test('a size over 33554432 is refused and the file is left alone', () => {
  const f = fixture(Buffer.alloc(33554433, 7)), file = join(f.t, 'entry.json');
  writeFileSync(file, JSON.stringify(baseEntry));
  try {
    const before = readFileSync(file);
    const r = run('--src', f.src, '--out', f.out, ...flags(file));
    assert.equal(r.status, 1);
    assert.match(r.stderr, /33554432/);
    assert.ok(readFileSync(file).equals(before));
  } finally { rmSync(f.t, { recursive: true, force: true }); }
});

test('bad flags are refused: a missing one, a non-https prefix, a bad date, an empty change text, a missing entry file', () => {
  const f = fixture(), file = join(f.t, 'entry.json');
  writeFileSync(file, JSON.stringify(baseEntry));
  const base = ['--src', f.src, '--out', f.out];
  try {
    assert.equal(run(...base, '--entry', file).status, 1);
    assert.equal(run(...base, ...flags(file).map(x => x === PREFIX ? 'http://downloads.example.test/' : x)).status, 1);
    assert.equal(run(...base, ...flags(file).map(x => x === '2026-11-21' ? '21.11.2026' : x)).status, 1);
    assert.equal(run(...base, ...flags(file).map(x => x === 'First Marketplace release.' ? '' : x)).status, 1);
    assert.equal(run(...base, ...flags(join(f.t, 'missing.json'))).status, 1);
    assert.equal(run(...base, '--bogus', 'x').status, 1);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), baseEntry);
  } finally { rmSync(f.t, { recursive: true, force: true }); }
});

test('the built plugin gives a block with the manifest permissions, no network, only the evecyno.industry service, ^1.33', () => {
  const dir = join(root, 'dist', 'dev.evecyno.industry'), t = mkdtempSync(join(tmpdir(), 'in-entry-')), file = join(t, 'entry.json');
  try {
    const m = JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8'));
    assert.deepEqual([m.id, m.name, m.author, m.engines], ['dev.evecyno.industry', 'Industry', 'EVE-Cyno', { 'eve-cyno-api': '^1.33' }]);
    assert.equal('network' in m.permissions, false, 'C20: no network');
    assert.deepEqual(Object.keys(m.contributes), ['services'], 'IND-M9: contributes holds only services');
    assert.deepEqual(m.contributes.services.map((x: { id: string }) => x.id), ['evecyno.industry']);
    writeFileSync(file, JSON.stringify({ schema: 1, id: m.id, type: 'plugin', name: m.name, author: m.author, versions: [] }));
    assert.equal(run('--src', dir, '--out', t, ...flags(file)).status, 1, 'no archive in a fresh out folder');
    const a = spawnSync(process.execPath, [archive, '--src', dir, '--out', t], { encoding: 'utf8' });
    assert.equal(a.status, 0, a.stderr);
    assert.equal(run('--src', dir, '--out', t, ...flags(file)).status, 0);
    const v = JSON.parse(readFileSync(file, 'utf8')).versions[0];
    const zip = `dev.evecyno.industry-${m.version}.zip`;
    assert.equal(v.version, m.version);
    assert.equal(v.engines, '^1.33');
    assert.deepEqual(v.permissions, m.permissions);
    assert.equal(v.url, `${PREFIX}${zip}`);
    assert.equal(v.sha256, crypto.createHash('sha256').update(readFileSync(join(t, zip))).digest('hex'));
  } finally { rmSync(t, { recursive: true, force: true }); }
});

test('the archive is reproducible: the same folder archived twice gives the same bytes, in name order', () => {
  const dir = join(root, 'dist', 'dev.evecyno.industry'), t = mkdtempSync(join(tmpdir(), 'in-entry-'));
  try {
    const sums: string[] = [];
    for (const n of ['a', 'b']) {
      mkdirSync(join(t, n));
      const r = spawnSync(process.execPath, [archive, '--src', dir, '--out', join(t, n)], { encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      sums.push(crypto.createHash('sha256').update(readFileSync(join(t, n, `dev.evecyno.industry-${JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8')).version}.zip`))).digest('hex'));
    }
    assert.equal(sums[0], sums[1]);
  } finally { rmSync(t, { recursive: true, force: true }); }
});

const SHOT_A = { path: 'overview.webp', caption: 'The overview', width: 1280, height: 720, size: 48210, sha256: 'b'.repeat(64) };
const SHOT_B = { path: 'settings.webp', caption: 'Settings', width: 960, height: 600, size: 30011, sha256: 'c'.repeat(64) };
const shotsFlags = (file: string, m: string) => [...flags(file), '--shots', m];

test('--shots adds screenshots to the version block: path under shots/, caption, width, height, size, sha256 copied', () => {
  const f = fixture(), file = join(f.t, 'entry.json'), m = join(f.t, 'manifest.json');
  writeFileSync(file, JSON.stringify(baseEntry));
  writeFileSync(m, JSON.stringify([SHOT_A, SHOT_B]));
  try {
    const r = run('--src', f.src, '--out', f.out, ...shotsFlags(file, m));
    assert.equal(r.status, 0, r.stderr);
    const v = JSON.parse(readFileSync(file, 'utf8')).versions[0];
    assert.deepEqual(v.screenshots, [{ ...SHOT_A, path: 'shots/overview.webp' }, { ...SHOT_B, path: 'shots/settings.webp' }]);
  } finally { rmSync(f.t, { recursive: true, force: true }); }
});

test('a --shots manifest of 6 is refused and the entry file is left byte for byte', () => {
  const f = fixture(), file = join(f.t, 'entry.json'), m = join(f.t, 'manifest.json');
  writeFileSync(file, JSON.stringify(baseEntry));
  writeFileSync(m, JSON.stringify(Array.from({ length: 6 }, (_, i) => ({ ...SHOT_A, path: `s${i}.webp` }))));
  try {
    const before = readFileSync(file);
    const r = run('--src', f.src, '--out', f.out, ...shotsFlags(file, m));
    assert.equal(r.status, 1);
    assert.match(r.stderr, /1 to 5 shots/);
    assert.ok(readFileSync(file).equals(before));
  } finally { rmSync(f.t, { recursive: true, force: true }); }
});

test('--shots without --entry is refused', () => {
  const f = fixture(), m = join(f.t, 'manifest.json');
  writeFileSync(m, JSON.stringify([SHOT_A]));
  try {
    const r = run('--src', f.src, '--out', f.out, '--shots', m);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /--shots goes with --entry/);
  } finally { rmSync(f.t, { recursive: true, force: true }); }
});
