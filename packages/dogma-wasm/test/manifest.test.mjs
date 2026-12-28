// Builds the module once (the script itself builds twice and compares) and checks MANIFEST, LICENSE and NOTICE.
//   node --test packages/dogma-wasm/test/*.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(pkg, '..', '..');
const cynod = join(repo, 'cynod');
const FC = 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.';
const sha = (b) => createHash('sha256').update(b).digest('hex');
let out, mf;

before(() => {
  out = mkdtempSync(join(tmpdir(), 'dogma-wasm-test-'));
  const r = spawnSync(process.execPath, [join(pkg, 'scripts', 'build.mjs'), '--out', out], { encoding: 'utf8', env: process.env });
  assert.equal(r.status, 0, `build failed:\n${r.stdout}\n${r.stderr}`);
  mf = JSON.parse(readFileSync(join(out, 'MANIFEST.json'), 'utf8'));
});
after(() => { if (out) rmSync(out, { recursive: true, force: true }); });

test('dist holds exactly the shipped files', () => {
  assert.deepEqual(readdirSync(out).sort(), ['LICENSE', 'MANIFEST.json', 'NOTICE', 'client.js', 'dogma.wasm', 'wasm_exec.js', 'worker.js']);
});

test('MANIFEST hashes and sizes match the files', () => {
  const wasm = readFileSync(join(out, 'dogma.wasm'));
  const exec = readFileSync(join(out, 'wasm_exec.js'));
  assert.equal(mf.package, '@eve-cyno/dogma-wasm');
  assert.equal(mf.module, 'dogma.wasm');
  assert.equal(mf.moduleSha256, sha(wasm));
  assert.equal(mf.moduleBytes, wasm.length);
  assert.equal(mf.wasmExec, 'wasm_exec.js');
  assert.equal(mf.wasmExecSha256, sha(exec));
  assert.deepEqual([...wasm.subarray(0, 4)], [0, 0x61, 0x73, 0x6d]);
  assert.equal(mf.goos, 'js');
  assert.equal(mf.goarch, 'wasm');
  assert.match(mf.goVersion, /^go1\./);
});

test('wasm_exec.js is the toolchain copy', () => {
  const goroot = spawnSync('go', ['env', 'GOROOT'], { encoding: 'utf8' }).stdout.trim();
  assert.equal(sha(readFileSync(join(out, 'wasm_exec.js'))), sha(readFileSync(join(goroot, 'lib', 'wasm', 'wasm_exec.js'))));
});

test('engineVersion, protocol, sdeVersion and hashVersion come from the pinned sources', () => {
  const gomod = readFileSync(join(cynod, 'go.mod'), 'utf8');
  const ver = /eve-cyno\.dev\/go\/data (\S+)/.exec(gomod)[1];
  assert.equal(mf.dataModule.version, ver);
  assert.equal(mf.dataModule.path, 'eve-cyno.dev/go/data');
  assert.equal(mf.engineVersion, `1+${ver}`);
  assert.equal(mf.engineProtocol, 1);
  const pack = readFileSync(join(cynod, 'internal', 'engine', 'sdepack', 'MANIFEST'), 'utf8');
  assert.equal(mf.sdeVersion, /^sdeVersion (\S+)$/m.exec(pack)[1]);
  assert.ok(Number.isInteger(mf.hashVersion) && mf.hashVersion >= 1);
  assert.match(mf.sourceCommit, /^[0-9a-f]{40}$/);
  assert.equal(typeof mf.dirty, 'boolean');
});

test('reproducibility: a second build with an empty Go cache gave the same hash', () => {
  assert.equal(mf.reproducible.builds, 2);
  assert.equal(mf.reproducible.sha256, mf.moduleSha256);
});

test('LICENSE files: package and dist equal the desktop LICENSE byte for byte', () => {
  const root = readFileSync(join(repo, 'LICENSE'));
  assert.ok(readFileSync(join(pkg, 'LICENSE')).equals(root));
  assert.ok(readFileSync(join(out, 'LICENSE')).equals(root));
  assert.equal(root.toString().split('\n')[0], '# PolyForm Strict License 1.0.0');
  assert.match(root.toString(), /Required Notice: Copyright \(c\) 2026 Bythlak/);
});

test('NOTICE: FC sentence, Discord, DLA line, and every module licence text', () => {
  const n = readFileSync(join(out, 'NOTICE'), 'utf8');
  assert.ok(n.includes(FC));
  assert.ok(n.includes('https://discord.gg/XZzkH38dt9'));
  assert.match(n, /EVE Developer License Agreement/);
  const data = spawnSync('go', ['-C', cynod, 'list', '-m', '-f', '{{.Dir}}', 'eve-cyno.dev/go/data'], { encoding: 'utf8', env: { ...process.env, GOFLAGS: '-mod=readonly', GOPROXY: 'off', GOWORK: 'off' } }).stdout.trim();
  assert.ok(n.includes(readFileSync(join(data, 'LICENSE'), 'utf8').trim()), 'data module LICENSE text');
  assert.ok(n.includes(readFileSync(join(data, 'NOTICE'), 'utf8').trim()), 'data module NOTICE text');
  assert.ok(n.includes(readFileSync(join(pkg, 'licenses', 'GO-LICENSE'), 'utf8').trim()), 'Go LICENSE text');
  assert.match(n, /Copyright 2009 The Go Authors/);
  for (const m of mf.licences) assert.ok(n.includes(m.module), `NOTICE names ${m.module}`);
  assert.ok(mf.licences.some((m) => m.module === 'eve-cyno.dev/go/data' && m.licence === 'MIT'));
  assert.ok(mf.licences.some((m) => m.module === 'Go standard library and wasm_exec.js' && m.licence === 'BSD-3-Clause'));
});

test('sources hold no absolute home path; the module is git-ignored', () => {
  for (const f of ['NOTICE', 'README.md', 'package.json', 'scripts/build.mjs', 'tsconfig.json', 'src/client.ts', 'src/protocol.ts', 'src/worker.js']) {
    assert.ok(existsSync(join(pkg, f)), f);
    const t = readFileSync(join(pkg, f), 'utf8');
    assert.ok(!/\/home\//.test(t), `${f}: home path`);
  }
  assert.match(readFileSync(join(pkg, '.gitignore'), 'utf8'), /^build\/$/m);
  assert.ok(!/\/home\//.test(readFileSync(join(out, 'MANIFEST.json'), 'utf8')), 'MANIFEST: home path');
});

test('dist client.js is one file with no import, worker.js is the source file, neither names a home path', () => {
  const client = readFileSync(join(out, 'client.js'), 'utf8');
  assert.ok(!/^\s*import\s/m.test(client), 'client.js imports');
  assert.match(client, /export function createDogmaWasm/);
  assert.ok(readFileSync(join(out, 'worker.js')).equals(readFileSync(join(pkg, 'src', 'worker.js'))));
  for (const f of ['client.js', 'worker.js']) assert.ok(!/\/home\//.test(readFileSync(join(out, f), 'utf8')), `${f}: home path`);
});
