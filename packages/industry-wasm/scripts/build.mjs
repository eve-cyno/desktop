// Builds the EVE-Cyno industry engine (eve-cyno-data, pinned commit) as a WebAssembly module with its data pack embedded:
//   node packages/industry-wasm/scripts/build.mjs [--skip-repro]
// Env: EVE_CYNO_DATA (default the sibling checkout ../eve-cyno-data), EVE_CYNO_INDUSTRY_SDE (default: sde-path.mjs).
// Output: packages/industry-wasm/dist/{industry.wasm, wasm_exec.js, worker.js, client.js, MANIFEST.json, LICENSE, NOTICE}.
// Exit 0 on success, 2 on a missing input or a Go toolchain older than the data module's go line (named), 1 on a pin mismatch, a reproducibility mismatch or a failed step.
//
// The data checkout is never built in or written to: the pinned commit is exported with `git archive` into a scratch
// directory (safe-scratch.mjs), the pack is built there from the SDE, and the module is built twice, the second time from a
// second export with an empty Go build cache; both module hashes must agree. The module then answers one Info line in Node,
// which must report the pinned engine version, SDE build and pack hash (the SHA-256 of the uncompressed pack JSON: gzip
// bytes can change across Go versions, so the .gz file is never pinned).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createScratch } from './safe-scratch.mjs';
import { sdePath } from './sde-path.mjs';

// The pins. A new engine pin changes these constants; nothing else.
const DATA_COMMIT = '1de5543';
// The full commit is what git sees: an abbreviation can turn ambiguous as the data repo grows.
const DATA_COMMIT_FULL = '1de5543012aa3e78092ce39b4838e9797c158b76';
const ENGINE_VERSION = '2.7.0';
const SDE_BUILD = '3857798_20261217';
const PACK_SHA256 = '39e7df6881f44fdeee25282c49bd940b4d8700c82257dae78054cb2d3d8cd9cd';
// The line protocol of industryHandle: one JSON request line in, one JSON response line out (cmd/industry-wasm/bridge.go).
const PROTOCOL = 1;

const PACKAGE = '@eve-cyno/industry-wasm';
const DATA_MODULE = 'eve-cyno.dev/go/data';
const GO_MODULE = 'Go standard library and runtime';
const pkg = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(pkg, '..', '..');
const out = join(pkg, 'dist');
const OUTPUTS = ['industry.wasm', 'wasm_exec.js', 'worker.js', 'client.js', 'MANIFEST.json', 'LICENSE', 'NOTICE'];

class BuildError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const missing = (msg) => new BuildError(2, msg);
const mismatch = (msg) => new BuildError(1, msg);
const sha = (b) => createHash('sha256').update(b).digest('hex');

const baseEnv = { ...process.env, GOFLAGS: '-mod=readonly', GOWORK: 'off', GOTOOLCHAIN: 'local', CGO_ENABLED: '0' };
function run(cmd, args, o = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 << 20, ...o, env: { ...baseEnv, ...(o.env || {}) } });
  if (r.error) throw new BuildError(r.error.code === 'ENOENT' ? 2 : 1, `${cmd}: ${r.error.message}`);
  if (r.status !== 0) throw new BuildError(1, `${cmd} ${args.join(' ')} failed (exit ${r.status})\n${r.stdout || ''}${r.stderr || ''}`);
  return (r.stdout || '').trim();
}

function inputs() {
  const data = process.env.EVE_CYNO_DATA || join(repo, '..', 'eve-cyno-data');
  if (!existsSync(data) || !statSync(data).isDirectory()) throw missing(`EVE_CYNO_DATA: ${data} is not a directory (the eve-cyno-data checkout)`);
  const has = spawnSync('git', ['-C', data, 'cat-file', '-e', `${DATA_COMMIT_FULL}^{commit}`], { encoding: 'utf8' });
  if (has.error) throw missing(`git: ${has.error.message}`);
  if (has.status !== 0) throw missing(`EVE_CYNO_DATA: commit ${DATA_COMMIT_FULL} is not in ${data} (fetch it first)`);
  const sde = sdePath(data, SDE_BUILD);
  if (!existsSync(sde) || !statSync(sde).isFile()) throw missing(`EVE_CYNO_INDUSTRY_SDE: ${sde} is not a file (the SDE SQLite of build ${SDE_BUILD})`);
  const labelFile = `${sde}.build`;
  if (!existsSync(labelFile)) throw missing(`EVE_CYNO_INDUSTRY_SDE: ${labelFile} is missing (the SDE build label)`);
  const label = readFileSync(labelFile, 'utf8').trim();
  if (label !== SDE_BUILD) throw mismatch(`EVE_CYNO_INDUSTRY_SDE: ${sde} is SDE build ${label}, the pin is ${SDE_BUILD}`);
  const go = spawnSync('go', ['env', 'GOVERSION'], { encoding: 'utf8', env: baseEnv });
  if (go.error || go.status !== 0) throw missing('go: the Go toolchain is not on PATH');
  const mod = spawnSync('git', ['-C', data, 'show', `${DATA_COMMIT_FULL}:go.mod`], { encoding: 'utf8' });
  const need = /^go (\d+)\.(\d+)(?:\.(\d+))?\s*$/m.exec(mod.stdout || '');
  const have = /^go(\d+)\.(\d+)(?:\.(\d+))?/.exec(go.stdout.trim());
  if (!need || !have) throw missing(`go: cannot compare the toolchain ${go.stdout.trim()} with the go line of go.mod at ${DATA_COMMIT}`);
  const older = [1, 2, 3].map((i) => [Number(have[i] || 0), Number(need[i] || 0)]).find(([h, n]) => h !== n);
  if (older && older[0] < older[1]) throw missing(`go: the toolchain is ${go.stdout.trim()}, go.mod at ${DATA_COMMIT} needs go ${need[0].slice(3).trim()} or newer (GOTOOLCHAIN=local never downloads one)`);
  if (!existsSync(join(repo, '.git'))) throw missing(`${repo} is not a git checkout`);
  return { data, sde };
}

// The page side is TypeScript, compiled by the desktop host's tsc (npm ci in host/ first); client.js has no import, so it ships as one file.
function compileClient(into) {
  const tsc = join(repo, 'host', 'node_modules', 'typescript', 'bin', 'tsc');
  if (!existsSync(tsc)) throw missing('host/node_modules/typescript is missing: run npm ci in host/');
  run(process.execPath, [tsc, '-p', join(pkg, 'tsconfig.json'), '--outDir', into]);
  const js = join(into, 'packages', 'industry-wasm', 'src', 'client.js');
  if (!existsSync(js)) throw mismatch(`tsc did not emit ${js}`);
  if (/^\s*(import|export\s+.*\sfrom)\s/m.test(readFileSync(js, 'utf8'))) throw mismatch('client.js imports another file; it must ship as one file');
  return js;
}

function exportCommit(data, s, name) {
  const dir = s.join(name);
  mkdirSync(dir);
  const tar = s.join(`${name}.tar`);
  run('git', ['-C', data, 'archive', '--format=tar', '-o', tar, DATA_COMMIT_FULL]);
  run('tar', ['-xf', tar, '-C', dir]);
  s.remove(tar);
  return dir;
}

const wasmBuild = (src, dest, env = {}) =>
  run('go', ['-C', src, 'build', '-trimpath', '-buildvcs=false', '-tags', 'industrypack', '-o', dest, './cmd/industry-wasm'],
    { env: { GOOS: 'js', GOARCH: 'wasm', ...env } });

// One Info line through wasm_exec.js in a child Node (the Go runtime keeps its event loop alive; the child exits itself).
const INFO_SCRIPT = `
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const [wasmExec, wasm] = process.argv.slice(2);
vm.runInThisContext(readFileSync(wasmExec, 'utf8'), { filename: 'wasm_exec.js' });
(async () => {
  const go = new Go();
  const ready = new Promise((res) => { globalThis.industryReady = res; });
  const { instance } = await WebAssembly.instantiate(readFileSync(wasm), go.importObject);
  go.run(instance);
  await ready;
  const line = await globalThis.industryHandle('{"id":"info","op":"Info","params":{}}');
  // The Go runtime keeps the event loop alive: exit only once the line is flushed.
  process.stdout.write(line + '\\n', () => process.exit(0));
})().catch((e) => { console.error(e); process.exit(1); });
`;

function info(s, wasmExec, wasm) {
  const script = s.join('info.cjs');
  writeFileSync(script, INFO_SCRIPT);
  const line = run(process.execPath, [script, wasmExec, wasm], { timeout: 120000 });
  let resp;
  try { resp = JSON.parse(line); } catch { throw mismatch(`Info: not a JSON line: ${line.slice(0, 200)}`); }
  if (resp.id !== 'info' || resp.ok !== true || !resp.result) throw mismatch(`Info failed: ${line.slice(0, 400)}`);
  const r = resp.result;
  const bad = [];
  if (r.engineVersion !== ENGINE_VERSION) bad.push(`engineVersion ${r.engineVersion} != ${ENGINE_VERSION}`);
  if (r.sdeBuild !== SDE_BUILD) bad.push(`sdeBuild ${r.sdeBuild} != ${SDE_BUILD}`);
  if (r.packSha256 !== PACK_SHA256) bad.push(`packSha256 ${r.packSha256} != ${PACK_SHA256}`);
  if (bad.length) throw mismatch(`Info disagrees with the pins: ${bad.join('; ')}`);
  return r;
}

function build() {
  const t0 = Date.now();
  const skipRepro = process.argv.slice(2).includes('--skip-repro');
  const { data, sde } = inputs();
  const s = createScratch({ prefix: 'industry-wasm-build-' });
  try {
    const dataCommitFull = run('git', ['-C', data, 'rev-parse', `${DATA_COMMIT_FULL}^{commit}`]);
    const a = exportCommit(data, s, 'a');
    const packRel = join('industry', 'embedded', 'pack.json.gz');
    run('go', ['-C', a, 'run', '-trimpath', './cmd/industrypack', '-sde', sde, '-out', packRel]);
    const pack = join(a, packRel);
    if (!existsSync(pack)) throw mismatch(`industrypack wrote no ${packRel}`);

    // Only the Go standard library and the data module may be linked, so the licences below are the whole list.
    const linked = run('go', ['-C', a, 'list', '-tags', 'industrypack', '-deps', '-f', '{{with .Module}}{{.Path}}{{end}}', './cmd/industry-wasm'],
      { env: { GOOS: 'js', GOARCH: 'wasm' } }).split('\n').filter(Boolean);
    const foreign = [...new Set(linked.filter((m) => m !== DATA_MODULE))];
    if (foreign.length) throw mismatch(`modules other than ${DATA_MODULE} are linked into the module: ${foreign.join(', ')}`);

    const wasmA = s.join('a.wasm');
    wasmBuild(a, wasmA);
    const moduleBytes = readFileSync(wasmA);
    const moduleSha256 = sha(moduleBytes);
    let reproducible = false;
    if (!skipRepro) {
      const b = exportCommit(data, s, 'b');
      copyFileSync(pack, join(b, packRel));
      const wasmB = s.join('b.wasm');
      const gocache = s.join('gocache');
      mkdirSync(gocache);
      wasmBuild(b, wasmB, { GOCACHE: gocache });
      const bSha = sha(readFileSync(wasmB));
      if (bSha !== moduleSha256) throw mismatch(`not reproducible: ${moduleSha256} (export a, warm cache) != ${bSha} (export b, empty cache)`);
      reproducible = true;
    }

    const goroot = run('go', ['env', 'GOROOT']);
    const wasmExecSrc = [join(goroot, 'lib', 'wasm', 'wasm_exec.js'), join(goroot, 'misc', 'wasm', 'wasm_exec.js')].find(existsSync);
    if (!wasmExecSrc) throw missing(`wasm_exec.js is not under ${goroot}/lib/wasm or ${goroot}/misc/wasm`);
    const wasmExec = readFileSync(wasmExecSrc);

    // Licences: the package NOTICE (the embedded pack is Fenris Creations SDE data under the DLA, with the FC disclaimer), then the data repo's
    // LICENSE and NOTICE at the pinned commit, then Go's licence (wasm_exec.js and the runtime are Go's).
    const goLicence = readFileSync(join(pkg, 'licenses', 'GO-LICENSE'), 'utf8').trim();
    if (!/^Copyright 2009 The Go Authors\./.test(goLicence)) throw mismatch('licenses/GO-LICENSE is not the Go licence');
    const dataLicence = readFileSync(join(a, 'LICENSE'), 'utf8').trim();
    if (dataLicence.split('\n')[0].trim() !== 'MIT License') throw mismatch(`${DATA_MODULE}: the LICENSE at ${DATA_COMMIT} is not the MIT licence this build knows`);
    const dataNotice = readFileSync(join(a, 'NOTICE'), 'utf8').trim();
    const pkgNotice = readFileSync(join(pkg, 'NOTICE'), 'utf8').trimEnd();
    if (!/Fenris Creations/.test(pkgNotice) || !/Developer License Agreement/.test(pkgNotice)) throw mismatch('NOTICE: the DLA and Fenris Creations text is missing');
    const rule = '\n' + '-'.repeat(78) + '\n\n';
    const goVersion = run('go', ['env', 'GOVERSION']);
    const notice = pkgNotice + '\n' + rule + 'Licences of the code linked into industry.wasm and of wasm_exec.js' + rule +
      `${DATA_MODULE} ${DATA_COMMIT} (MIT)\n\n${dataLicence}\n\n${DATA_MODULE} NOTICE\n\n${dataNotice}\n` + rule +
      `${GO_MODULE} ${goVersion} (BSD-3-Clause)\n\n${goLicence}\n`;
    const licences = [
      { module: DATA_MODULE, version: DATA_COMMIT, licence: 'MIT' },
      { module: GO_MODULE, version: goVersion, licence: 'BSD-3-Clause' },
    ];
    const clientJs = compileClient(s.join('tsc'));

    const r = info(s, wasmExecSrc, wasmA);
    const version = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).version;
    const git = (...args) => run('git', ['-C', repo, ...args]);
    const manifest = {
      package: PACKAGE,
      version,
      engineVersion: r.engineVersion,
      dataCommit: DATA_COMMIT,
      dataCommitFull,
      sdeBuild: r.sdeBuild,
      packSha256: r.packSha256,
      module: 'industry.wasm',
      moduleBytes: moduleBytes.length,
      moduleSha256,
      wasmExec: 'wasm_exec.js',
      wasmExecSha256: sha(wasmExec),
      goVersion,
      licences,
      goos: 'js',
      goarch: 'wasm',
      buildTags: ['industrypack'],
      reproducible,
      protocol: PROTOCOL,
      sourceCommit: git('rev-parse', 'HEAD'),
      dirty: git('status', '--porcelain') !== '',
      files: {}, // filled below: sha256 of every shipped file except MANIFEST.json itself
    };

    // Overwrite the outputs by name; the output folder itself is never deleted. Every file is hashed from the buffer that is written.
    mkdirSync(out, { recursive: true });
    const payload = {
      [OUTPUTS[0]]: moduleBytes,
      [OUTPUTS[1]]: wasmExec,
      [OUTPUTS[2]]: readFileSync(join(pkg, 'src', 'worker.js')),
      [OUTPUTS[3]]: readFileSync(clientJs),
      [OUTPUTS[5]]: readFileSync(join(pkg, 'LICENSE')),
      [OUTPUTS[6]]: Buffer.from(notice),
    };
    for (const [name, bytes] of Object.entries(payload)) manifest.files[name] = sha(bytes);
    for (const [name, bytes] of Object.entries(payload)) writeFileSync(join(out, name), bytes);
    writeFileSync(join(out, OUTPUTS[4]), JSON.stringify(manifest, null, 2) + '\n');
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`build: ${out} industry.wasm ${moduleBytes.length} bytes sha256 ${moduleSha256} ${goVersion}` +
      `${reproducible ? ' (reproducible, 2 builds)' : ' (--skip-repro: reproducible false)'} in ${secs} s`);
  } finally {
    s.dispose();
  }
}

try {
  build();
} catch (e) {
  if (e instanceof BuildError) {
    console.error(`build: ${e.message}`);
    process.exit(e.code);
  }
  throw e;
}
