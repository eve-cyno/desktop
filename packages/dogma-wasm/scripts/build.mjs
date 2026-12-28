// Builds the dogma WASM module and its shipping files into <out> (default packages/dogma-wasm/build/dist):
//   dogma.wasm, wasm_exec.js, worker.js, client.js, MANIFEST.json, LICENSE, NOTICE.
//   node packages/dogma-wasm/scripts/build.mjs [--out <dir>] [--skip-repro]
// The module is built from source and never committed. The build runs twice, the second time with an empty Go build cache
// in a fresh directory, and fails unless both hashes agree (a cached object cannot hide a non-deterministic build).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(pkg, '..', '..');
const cynod = join(repo, 'cynod');
const PACKAGE = '@eve-cyno/dogma-wasm';
const DATA = 'eve-cyno.dev/go/data';
const ENGINE_PROTOCOL = 1;
const GO_MODULE = 'Go standard library and wasm_exec.js';

const argv = process.argv.slice(2);
const oi = argv.indexOf('--out');
const out = resolve(oi >= 0 ? argv[oi + 1] : join(pkg, 'build', 'dist'));
const skipRepro = argv.includes('--skip-repro');

const baseEnv = { ...process.env, GOFLAGS: process.env.GOFLAGS || '-mod=readonly', GOWORK: 'off' };
const sha = (b) => createHash('sha256').update(b).digest('hex');
function run(cmd, args, o = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 << 20, ...o, env: { ...baseEnv, ...(o.env || {}) } });
  if (r.status !== 0) {
    console.error(`build: ${cmd} ${args.join(' ')} failed\n${r.stdout || ''}${r.stderr || ''}`);
    process.exit(1);
  }
  return r.stdout.trim();
}
// The page side is TypeScript, compiled by the desktop host's tsc (npm ci in host/ first); client.js has no import, so it ships as one file.
function compileClient(into) {
  const tsc = join(repo, 'host', 'node_modules', 'typescript', 'bin', 'tsc');
  if (!existsSync(tsc)) { console.error('build: host/node_modules/typescript is missing: run npm ci in host/'); process.exit(1); }
  run(process.execPath, [tsc, '-p', join(pkg, 'tsconfig.json'), '--outDir', into]);
  const js = join(into, 'packages', 'dogma-wasm', 'src', 'client.js');
  if (!existsSync(js)) { console.error(`build: tsc did not emit ${js}`); process.exit(1); }
  return js;
}
const goEnv = (k) => run('go', ['env', k]);
const wasmBuild = (dest, env = {}) =>
  run('go', ['-C', cynod, 'build', '-trimpath', '-buildvcs=false', '-o', dest, './cmd/dogmawasm'], { env: { GOOS: 'js', GOARCH: 'wasm', ...env } });

const tmp = mkdtempSync(join(tmpdir(), 'dogma-wasm-build-'));
try {
  // Module, twice.
  const a = join(tmp, 'a.wasm');
  wasmBuild(a);
  const moduleBytes = readFileSync(a);
  const moduleSha256 = sha(moduleBytes);
  let reproducible = null;
  if (!skipRepro) {
    const b = join(tmp, 'b.wasm');
    wasmBuild(b, { GOCACHE: join(tmp, 'gocache') });
    const bSha = sha(readFileSync(b));
    if (bSha !== moduleSha256) {
      console.error(`build: not reproducible: ${moduleSha256} (warm cache) != ${bSha} (empty cache)`);
      process.exit(1);
    }
    reproducible = { builds: 2, sha256: bSha };
  }

  const clientJs = compileClient(join(tmp, 'js'));

  // The toolchain's loader.
  const wasmExecSrc = join(goEnv('GOROOT'), 'lib', 'wasm', 'wasm_exec.js');
  const wasmExec = readFileSync(wasmExecSrc);

  // Modules linked into the module (the main module is not a dependency).
  const mods = run('go', ['-C', cynod, 'list', '-deps', '-f', '{{with .Module}}{{if not .Main}}{{.Path}} {{.Version}} {{.Dir}}{{end}}{{end}}', './cmd/dogmawasm'], { env: { GOOS: 'js', GOARCH: 'wasm' } })
    .split('\n').filter(Boolean).sort().filter((l, i, arr) => arr.indexOf(l) === i).map((l) => { const [path, version, dir] = l.split(' '); return { path, version, dir }; });
  const data = mods.find((m) => m.path === DATA);
  if (!data) { console.error(`build: ${DATA} is not linked into the module`); process.exit(1); }

  // engine.ready of a native build of the same commit: protocol, version, sdeVersion, hashVersion.
  const native = join(tmp, process.platform === 'win32' ? 'cynod-native.exe' : 'cynod-native'); // `go build -o x` does not add .exe on Windows, and a file without it cannot be spawned
  run('go', ['-C', cynod, 'build', '-trimpath', '-buildvcs=false', '-o', native, './cmd/cynod'], { env: { GOAMD64: 'v1' } });
  const eng = spawnSync(native, ['engine'], { input: '', encoding: 'utf8', timeout: 120000, maxBuffer: 16 << 20, env: baseEnv });
  const ready = JSON.parse((eng.stdout || '').split('\n').find((l) => l.includes('engine.ready')) || 'null')?.data;
  if (!ready) { console.error(`build: no engine.ready from the native engine\n${eng.stderr || ''}`); process.exit(1); }
  const packManifest = readFileSync(join(cynod, 'internal', 'engine', 'sdepack', 'MANIFEST'), 'utf8');
  const sdeVersion = /^sdeVersion (\S+)$/m.exec(packManifest)?.[1];
  const engineVersion = `${ENGINE_PROTOCOL}+${data.version}`;
  if (ready.protocol !== ENGINE_PROTOCOL || ready.version !== engineVersion || ready.sdeVersion !== sdeVersion) {
    console.error(`build: engine.ready disagrees with the pinned sources: ${JSON.stringify(ready)} vs ${engineVersion} / ${sdeVersion}`);
    process.exit(1);
  }

  // Licences: LICENSE (and NOTICE) of every linked module, plus Go's.
  const goLicence = readFileSync(join(pkg, 'licenses', 'GO-LICENSE'), 'utf8').trim();
  if (!/^Copyright 2009 The Go Authors\./.test(goLicence)) { console.error('build: licenses/GO-LICENSE is not the Go licence'); process.exit(1); }
  const licences = [];
  const sections = [];
  for (const m of mods) {
    const lic = readFileSync(join(m.dir, 'LICENSE'), 'utf8').trim();
    const kind = lic.split('\n')[0].trim() === 'MIT License' ? 'MIT' : null;
    if (!kind) { console.error(`build: ${m.path}: licence text is not one this build knows`); process.exit(1); }
    licences.push({ module: m.path, version: m.version, licence: kind });
    const noticeFile = join(m.dir, 'NOTICE');
    let s = `${m.path} ${m.version} (${kind})\n\n${lic}\n`;
    if (existsSync(noticeFile)) s += `\n${m.path} NOTICE\n\n${readFileSync(noticeFile, 'utf8').trim()}\n`;
    sections.push(s);
  }
  const goVersion = goEnv('GOVERSION');
  licences.push({ module: GO_MODULE, version: goVersion, licence: 'BSD-3-Clause' });
  sections.push(`${GO_MODULE} ${goVersion} (BSD-3-Clause)\n\n${goLicence}\n`);
  const rule = '\n' + '-'.repeat(78) + '\n\n';
  const notice = readFileSync(join(pkg, 'NOTICE'), 'utf8').trimEnd() + '\n' + rule + 'Licences of the code linked into dogma.wasm and of wasm_exec.js' + rule + sections.join(rule);

  // Source state.
  const git = (...args) => run('git', ['-C', repo, ...args]);
  const sourceCommit = git('rev-parse', 'HEAD');
  const dirty = git('status', '--porcelain') !== '';

  const manifest = {
    package: PACKAGE,
    module: 'dogma.wasm',
    moduleBytes: moduleBytes.length,
    moduleSha256,
    wasmExec: 'wasm_exec.js',
    wasmExecSha256: sha(wasmExec),
    goVersion,
    goos: 'js',
    goarch: 'wasm',
    engineVersion,
    engineProtocol: ready.protocol,
    sdeVersion,
    hashVersion: ready.hashVersion,
    sourceCommit,
    dirty,
    dataModule: { path: data.path, version: data.version },
    licences,
    reproducible,
  };

  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  copyFileSync(a, join(out, 'dogma.wasm'));
  writeFileSync(join(out, 'wasm_exec.js'), wasmExec);
  copyFileSync(join(pkg, 'src', 'worker.js'), join(out, 'worker.js'));
  copyFileSync(clientJs, join(out, 'client.js'));
  copyFileSync(join(pkg, 'LICENSE'), join(out, 'LICENSE'));
  writeFileSync(join(out, 'NOTICE'), notice);
  writeFileSync(join(out, 'MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`build: ${out} dogma.wasm ${moduleBytes.length} bytes sha256 ${moduleSha256}${reproducible ? ' (reproducible, 2 builds)' : ''}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
