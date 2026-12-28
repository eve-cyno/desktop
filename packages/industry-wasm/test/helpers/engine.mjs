// Shared by the ops and golden tests: the pinned inputs (read from git, never copied), a client over the built dist/ through the Node worker shim,
// and a native runner built from an export of the pinned commit.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { createScratch } from '../../scripts/safe-scratch.mjs';
import { sdePath as pinnedSdePath } from '../../scripts/sde-path.mjs';

export const pkg = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const dist = join(pkg, 'dist');
export const DATA_COMMIT_FULL = '1de5543012aa3e78092ce39b4838e9797c158b76';
export const ENGINE_VERSION = '2.7.0';
export const SDE_BUILD = '3857798_20261217';
export const PACK_SHA256 = '39e7df6881f44fdeee25282c49bd940b4d8700c82257dae78054cb2d3d8cd9cd';
export const GOLDENS = ['avatar', 'nyx', 'revelation', 'ishtar', 'fermionic'];
const GOLDEN_DIR = 'industry/testdata/goldens/3857798_20261217';

export const dataRoot = () => process.env.EVE_CYNO_DATA || join(pkg, '..', '..', '..', 'eve-cyno-data');
export const sdePath = () => pinnedSdePath(dataRoot(), SDE_BUILD);

/** Why the data-dependent tests cannot run here ('' when they can): the checks build.mjs makes, in its order. */
export function missingData() {
  const data = dataRoot();
  if (!existsSync(data)) return `EVE_CYNO_DATA ${data} is not here`;
  const has = spawnSync('git', ['-C', data, 'cat-file', '-e', `${DATA_COMMIT_FULL}^{commit}`], { encoding: 'utf8' });
  if (has.error || has.status !== 0) return `commit ${DATA_COMMIT_FULL} is not in ${data}`;
  return '';
}
export function missingDist() {
  return ['industry.wasm', 'worker.js', 'client.js', 'wasm_exec.js'].every((f) => existsSync(join(dist, f))) ? '' : 'dist is not built (node scripts/build.mjs --skip-repro)';
}
export function missingSde() {
  const sde = sdePath();
  if (!existsSync(sde) || !existsSync(`${sde}.build`)) return `the SDE ${sde} or its .build label is not here`;
  const label = readFileSync(`${sde}.build`, 'utf8').trim();
  return label === SDE_BUILD ? '' : `the SDE ${sde} is build ${label}, the pin is ${SDE_BUILD}`;
}

/** A file of the pinned commit, as text. */
export function show(path) {
  const r = spawnSync('git', ['-C', dataRoot(), 'show', `${DATA_COMMIT_FULL}:${path}`], { encoding: 'utf8', maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`git show ${path}: ${r.stderr}`);
  return r.stdout;
}
export const goldenPlan = (name) => show(`${GOLDEN_DIR}/${name}.plan.json`);
/** The ndjson lines of a testdata file at the pin. */
export const requestLines = (file) => show(`cmd/industry-wasm/testdata/${file}`).split('\n').filter((l) => l !== '');

/** A worker_threads Worker behind the browser Worker interface the client expects. */
class NodeWorker {
  constructor() {
    this.onmessage = null; this.onerror = null;
    this.w = new Worker(join(pkg, 'test', 'node-worker-shim.mjs'), { workerData: { dist } });
    this.w.on('message', (data) => this.onmessage?.({ data }));
    this.w.on('error', (e) => this.onerror?.(e));
  }
  postMessage(m) { this.w.postMessage(m); }
  terminate() { void this.w.terminate(); }
}

/** The client of dist/client.js over the real module. Call dispose() when done. */
export async function realClient(options = {}) {
  const { IndustryClient, parseLine, IndustryError } = await import(pathToFileURL(join(dist, 'client.js')).href);
  const client = new IndustryClient({ workerUrl: 'worker.js', createWorker: () => new NodeWorker(), timeoutMs: 120_000, idleMs: Infinity, ...options });
  return { client, parseLine, IndustryError };
}

const baseEnv = { ...process.env, GOFLAGS: '-mod=readonly', GOWORK: 'off', GOTOOLCHAIN: 'local', CGO_ENABLED: '0' };
function run(cmd, args, o = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 << 20, ...o, env: { ...baseEnv, ...(o.env || {}) } });
  if (r.error || r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed: ${r.error?.message || ''}${r.stderr || ''}`.slice(0, 2000));
  return r.stdout;
}

/** Builds the native runner from an export of the pinned commit (pack from the SDE, as oracle/run.sh does) and returns its answer for each line. */
export function nativeAnswers(lines) {
  const s = createScratch({ prefix: 'industry-wasm-native-' });
  try {
    const dir = s.join('export');
    mkdirSync(dir);
    const tar = s.join('export.tar');
    run('git', ['-C', dataRoot(), 'archive', '--format=tar', '-o', tar, DATA_COMMIT_FULL]);
    run('tar', ['-xf', tar, '-C', dir]);
    s.remove(tar);
    const packRel = join('industry', 'embedded', 'pack.json.gz');
    run('go', ['-C', dir, 'run', '-trimpath', './cmd/industrypack', '-sde', sdePath(), '-out', packRel]);
    const bin = s.join('industry-native');
    run('go', ['-C', dir, 'build', '-trimpath', '-buildvcs=false', '-tags', 'industrypack', '-o', bin, './cmd/industry-wasm']);
    const out = run(bin, [], { input: lines.map((l) => `${l}\n`).join(''), env: { GOMAXPROCS: '2' } });
    return out.split('\n').filter((l) => l !== '');
  } finally {
    s.dispose();
  }
}
