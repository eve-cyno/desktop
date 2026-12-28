// build.mjs --release refuses a dirty, unverified or stale engine; a plain build only warns. Runs the real script from a scratch copy with its own git repo.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const { engineProblems } = await import(join(root, 'scripts', 'release-guard.mjs'));
const scratch = mkdtempSync(join(tmpdir(), 'industry-release-'));
const remove = (p: string): void => { const r = resolve(p); assert.ok(r === scratch || r.startsWith(scratch + sep), 'refusing to remove outside the scratch dir'); rmSync(r, { recursive: true, force: true }); };
after(() => remove(scratch));
const write = (p: string, text: string): void => {
  const r = resolve(p);
  assert.ok(r.startsWith(scratch + sep), 'refusing to write outside the scratch dir');
  mkdirSync(dirname(r), { recursive: true });
  writeFileSync(r, text);
};

const cleanEnv = (): NodeJS.ProcessEnv => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  return { ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
};
const git = (cwd: string, ...a: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd, encoding: 'utf8', env: cleanEnv() }).stdout.trim();
/** A scratch repo laid out like the real one (plugins/industry/{plugin.json,scripts}, host/data/sde.universe, packages/industry-wasm/dist/MANIFEST.json), one commit touching the package. */
function repo(name: string, patch: Record<string, unknown>): { dir: string; run: (...flags: string[]) => ReturnType<typeof spawnSync> } {
  const dir = join(scratch, name);
  mkdirSync(join(dir, 'plugins', 'industry'), { recursive: true });
  mkdirSync(join(dir, 'packages', 'industry-wasm', 'dist'), { recursive: true });
  cpSync(join(root, 'scripts'), join(dir, 'plugins', 'industry', 'scripts'), { recursive: true });
  cpSync(join(root, 'plugin.json'), join(dir, 'plugins', 'industry', 'plugin.json'));
  // A stand-in for scripts/game-data.mjs (the real one asks production; its own test is plugins/assets/test/game-data.test.ts).
  write(join(dir, 'scripts', 'game-data.mjs'), "console.error('stub game-data ' + process.argv.slice(2).join(' ')); process.exit(process.env.STUB_STALE_DATA ? 1 : 0);\n");
  writeFileSync(join(dir, 'packages', 'industry-wasm', 'package.json'), '{}');
  write(join(dir, 'host', 'data', 'sde.universe', 'universe.json'), '{}');
  writeFileSync(join(dir, '.gitignore'), 'packages/industry-wasm/dist/\n'); // like the real repo: dist/ is ignored
  git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'engine');
  const head = git(dir, 'rev-parse', 'HEAD');
  writeFileSync(join(dir, 'packages', 'industry-wasm', 'dist', 'MANIFEST.json'), JSON.stringify({ dirty: false, reproducible: true, sourceCommit: head, ...patch }));
  return { dir, run: (...flags) => spawnSync(process.execPath, [join(dir, 'plugins', 'industry', 'scripts', 'build.mjs'), ...flags], { encoding: 'utf8', env: cleanEnv() }) };
}

test('release guard: a dirty manifest is refused by --release, and only warned about by a plain build', () => {
  const { run } = repo('dirty', { dirty: true });
  const r = run('--release');
  assert.equal(r.status, 1);
  assert.match(String(r.stderr), /--release refused: .*dirty/);
  assert.match(String(run().stderr), /warning: the engine .*dirty/);
});
test('release guard: a manifest not verified reproducible is refused', () => {
  const r = repo('repro', { reproducible: false }).run('--release');
  assert.equal(r.status, 1);
  assert.match(String(r.stderr), /--release refused: .*reproducible/);
});
test('release guard: a stale sourceCommit is refused', () => {
  const { dir, run } = repo('stale', {});
  writeFileSync(join(dir, 'packages', 'industry-wasm', 'newer.txt'), 'x');
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'engine change after the build');
  const r = run('--release');
  assert.equal(r.status, 1);
  assert.match(String(r.stderr), /--release refused: .*stale/);
});
test('release guard: a manifest without a dirty field is refused (fail closed)', () => {
  const { dir, run } = repo('nodirty', {});
  const f = join(dir, 'packages', 'industry-wasm', 'dist', 'MANIFEST.json');
  const m = JSON.parse(readFileSync(f, 'utf8')); delete m.dirty; writeFileSync(f, JSON.stringify(m));
  const r = run('--release');
  assert.equal(r.status, 1);
  assert.match(String(r.stderr), /--release refused: .*dirty/);
});
test('release guard: a sourceCommit that is not in the repository is refused', () => {
  const r = repo('unknown', { sourceCommit: 'f'.repeat(40) }).run('--release');
  assert.equal(r.status, 1);
  assert.match(String(r.stderr), /--release refused: .*not a commit/);
});
test('release guard: a sourceCommit that exists but is not an ancestor of HEAD is refused', () => {
  const { dir, run } = repo('side', {});
  git(dir, 'checkout', '-q', '-b', 'side');
  writeFileSync(join(dir, 'packages', 'industry-wasm', 'side.txt'), 'x');
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'engine on a side branch');
  const side = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'checkout', '-q', '-');
  writeFileSync(join(dir, 'packages', 'industry-wasm', 'dist', 'MANIFEST.json'), JSON.stringify({ dirty: false, reproducible: true, sourceCommit: side }));
  const r = run('--release');
  assert.equal(r.status, 1);
  assert.match(String(r.stderr), /--release refused: .*not an ancestor of HEAD/);
});
test('release guard: a clean, reproducible manifest built at a later HEAD passes the guard (a commit outside the package does not make it stale)', () => {
  const { dir, run } = repo('ok', {});
  writeFileSync(join(dir, 'plugins', 'industry', 'other.txt'), 'x');
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'plugin only');
  for (const sourceCommit of [git(dir, 'rev-parse', 'HEAD'), git(dir, 'rev-parse', 'HEAD~1')]) {
    writeFileSync(join(dir, 'packages', 'industry-wasm', 'dist', 'MANIFEST.json'), JSON.stringify({ dirty: false, reproducible: true, sourceCommit }));
    const r = run('--release');
    assert.doesNotMatch(String(r.stderr), /--release refused/);
    assert.doesNotMatch(String(r.stderr), /warning: the engine/);
    assert.match(String(r.stderr), /build: /, 'the run went past the guard and failed in a later stage');
  }
});
test('release guard: --release refuses a dirty plugin tree (H5), a plain build does not', () => {
  const { dir, run } = repo('dirtytree', {});
  writeFileSync(join(dir, 'plugins', 'industry', 'plugin.json'), '{"changed":true}'); // uncommitted edit of a tracked file
  const r = run('--release');
  assert.equal(r.status, 1);
  assert.match(String(r.stderr), /--release refused: the plugin tree .*uncommitted/);
  assert.doesNotMatch(String(run().stderr), /plugin tree/);
  git(dir, 'checkout', '--', 'plugins/industry/plugin.json');
  writeFileSync(join(dir, 'plugins', 'industry', 'untracked.txt'), 'x'); // an untracked file counts too
  assert.match(String(run('--release').stderr), /--release refused: the plugin tree .*uncommitted/);
});
test('release guard: --release refuses a modified or untracked universe pack, a plain build does not', () => {
  const { dir, run } = repo('dirtypack', {});
  const packDir = join(dir, 'host', 'data', 'sde.universe');
  write(join(packDir, 'universe.json'), '{"changed":true}'); // uncommitted edit of a tracked file
  const r = run('--release');
  assert.equal(r.status, 1);
  assert.match(String(r.stderr), /--release refused: .*host\/data\/sde\.universe.*uncommitted/);
  assert.doesNotMatch(String(run().stderr), /uncommitted/);
  write(join(packDir, 'universe.json'), '{}'); // back to the committed bytes
  write(join(packDir, 'untracked.json'), 'x');
  assert.match(String(run('--release').stderr), /--release refused: .*host\/data\/sde\.universe.*uncommitted/);
});
/** Puts a stand-in for tsc into the scratch repo: it only makes the output folders the build lifts, plus what `more` adds under src/. */
function fakeTsc(dir: string, more = ''): void {
  write(join(dir, 'host', 'node_modules', 'typescript', 'bin', 'tsc'), `const fs = require('node:fs'); const path = require('node:path');
const out = path.join(process.argv[3], 'build', 'plugins', 'industry');
for (const d of ['src/facilities', 'test']) fs.mkdirSync(path.join(out, d), { recursive: true });
const src = path.join(out, 'src');
${more}`);
}
test('release guard: a failed solar-systems generation prints no absolute path', () => {
  const prefill = "fs.writeFileSync(path.join(src, 'facilities', 'prefill.js'), 'export const securityClass = () => 0;');\nfs.writeFileSync(path.join(process.argv[3], 'build', 'package.json'), '{\"type\":\"module\"}');";
  const cases: [string, string, RegExp][] = [
    ['gen-noimport', '', /ERR_MODULE_NOT_FOUND/],
    ['gen-nopack', prefill, /cannot read the universe pack/],
  ];
  for (const [name, more, want] of cases) {
    const { dir, run } = repo(name, {});
    fakeTsc(dir, more);
    if (name === 'gen-nopack') remove(join(dir, 'host', 'data'));
    const r = run();
    assert.equal(r.status, 1, name);
    assert.match(String(r.stderr), /build: the solar-systems module was not generated: /, name);
    assert.match(String(r.stderr), want, name);
    assert.equal(String(r.stderr).includes(scratch), false, `${name}: an absolute path in the output`);
  }
});
test('release guard: --release refuses game data older than production, a plain build does not ask', () => {
  const { run } = repo('staledata', {});
  process.env.STUB_STALE_DATA = '1';
  try {
    const r = run('--release');
    assert.equal(r.status, 1);
    assert.match(String(r.stderr), /stub game-data check industry/);
    assert.match(String(r.stderr), /--release refused: the bundled game data/);
    assert.doesNotMatch(String(run().stderr), /game-data/);
  } finally { delete process.env.STUB_STALE_DATA; }
});
test('release guard: engineProblems names each reason', () => {
  assert.deepEqual(engineProblems({ dirty: false, reproducible: true }, ''), []);
  assert.equal(engineProblems({ dirty: true, reproducible: false }, 'stale: x').length, 3);
  assert.equal(engineProblems({ reproducible: true }, '').length, 1);
});
