// scripts/game-data.mjs check <desktop|industry>: a release stops when a bundled SDE-derived pack is older than production's SDE. No network:
// the production build comes from --production-build or from an injected fetch.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const script = join(repoRoot, 'scripts', 'game-data.mjs');
const { checkGameData } = await import(pathToFileURL(script).href);

const scratch = mkdtempSync(join(tmpdir(), 'game-data-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
const PROD = '3857798_20261217', OLD = '3682781_20261110', NEWER = '3900000_20261230';

interface Builds { engine?: string; types?: string; universe?: string; universeData?: string; pin?: string; dist?: string | null }
let n = 0;
/** A scratch root with every pack the script knows, each at PROD unless said otherwise, and a copy of the script. */
function plant(b: Builds = {}): string {
  const root = join(scratch, String(++n));
  const write = (p: string, text: string): void => {
    const f = resolve(root, p);
    assert.ok(f.startsWith(scratch + sep), 'refusing to write outside the scratch dir');
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, text);
  };
  write('cynod/internal/engine/sdepack/MANIFEST', `abc  1  subset.json.gz\nsdeVersion ${b.engine ?? PROD}\n`);
  for (const [dir, file, m, d] of [['sde.types', 'types.json', b.types, b.types], ['sde.universe', 'universe.json', b.universe, b.universeData ?? b.universe]] as const) {
    write(`host/data/${dir}/manifest.json`, JSON.stringify({ version: m ?? PROD }));
    write(`host/data/${dir}/${file}`, `{"format":1,"id":"${dir}","version":"${d ?? PROD}","x":[]}`);
  }
  write('plugins/intel/static/ships.json', `{"format":1,"build":"${OLD}","ships":[]}`); // ships in the Intel plugin: in neither release checked here
  write('packages/industry-wasm/scripts/build.mjs', `const SDE_BUILD = '${b.pin ?? PROD}';\n`);
  if (b.dist !== null && b.dist !== undefined) write('packages/industry-wasm/dist/MANIFEST.json', JSON.stringify({ sdeBuild: b.dist }));
  mkdirSync(join(root, 'scripts'), { recursive: true });
  copyFileSync(script, join(root, 'scripts', 'game-data.mjs'));
  return root;
}

function cli(root: string, args: string[], env: Record<string, string> = {}) {
  const base = { ...process.env };
  delete base.EVE_CYNO_STALE_DATA_REASON;
  const r = spawnSync(process.execPath, [join(root, 'scripts', 'game-data.mjs'), ...args], { encoding: 'utf8', env: { ...base, ...env } });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}
const check = (root: string, target: string, env: Record<string, string> = {}) => cli(root, ['check', target, '--production-build', PROD], env);

test('an old pack is refused, a current or newer one passes', () => {
  const old = check(plant({ types: OLD }), 'desktop');
  assert.equal(old.status, 1, old.out);
  assert.match(old.out, new RegExp(`OLD\\s+host/data/sde\\.types\\s+${OLD}\\s+production ${PROD}`));
  assert.match(old.out, /REFUSED/);
  for (const root of [plant(), plant({ engine: NEWER })]) {
    const ok = check(root, 'desktop');
    assert.equal(ok.status, 0, ok.out);
    assert.equal(ok.out.match(/^game-data: ok/gm)?.length, 3, ok.out);
  }
});

test('each release checks its own packs', () => {
  assert.equal(check(plant({ engine: OLD }), 'desktop').status, 1);
  assert.equal(check(plant({ engine: OLD }), 'industry').status, 0);
  assert.equal(check(plant({ pin: OLD }), 'industry').status, 1);
  assert.equal(check(plant({ pin: OLD }), 'desktop').status, 0);
  assert.equal(check(plant({ universe: OLD }), 'desktop').status, 1);
  assert.equal(check(plant({ universe: OLD }), 'industry').status, 1);
});

test('the older of two build ids of one pack decides: the universe data file, the built engine manifest', () => {
  assert.equal(check(plant({ universeData: OLD }), 'industry').status, 1);
  const dist = check(plant({ dist: OLD }), 'industry');
  assert.equal(dist.status, 1, dist.out);
  assert.match(dist.out, /OLD\s+packages\/industry-wasm/);
  assert.equal(check(plant({ dist: PROD }), 'industry').status, 0);
});

test('a missing or unreadable pack is refused', () => {
  const missing = plant();
  rmSync(join(missing, 'host', 'data', 'sde.types', 'types.json'));
  const bad = plant();
  writeFileSync(join(bad, 'host', 'data', 'sde.types', 'manifest.json'), 'not json');
  const badDist = plant({ dist: 'latest' });
  for (const [root, target] of [[missing, 'desktop'], [bad, 'desktop'], [badDist, 'industry']] as const) {
    const r = check(root, target);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /BAD\s/, r.out);
    assert.equal(r.out.includes(scratch), false, 'no absolute path in the output');
  }
});

test('an unreachable service or a bad answer is refused', async () => {
  const root = plant();
  const answers: (() => Promise<Response>)[] = [
    async () => { throw new TypeError('fetch failed'); },
    async () => new Response('{}', { status: 503 }),
    async () => new Response('<html>'),
    async () => new Response('{"status":"ok"}'),
    async () => new Response('{"sde_build":"soon"}'),
  ];
  for (const fetchImpl of answers) {
    const lines: string[] = [];
    const ok = await checkGameData('desktop', { root, env: {}, fetchImpl, log: (l: string) => lines.push(l) });
    assert.equal(ok, false, lines.join('\n'));
    assert.match(lines.join('\n'), /REFUSED/);
  }
  const lines: string[] = [];
  const ok = await checkGameData('desktop', { root, env: {}, fetchImpl: async (url: string) => { assert.equal(url, 'https://data.eve-cyno.dev/v1/health'); return new Response(`{"sde_build":"${PROD}"}`); }, log: (l: string) => lines.push(l) });
  assert.equal(ok, true, lines.join('\n'));
});

test('EVE_CYNO_STALE_DATA_REASON lets the release continue and prints the reason; a blank one does not', () => {
  const root = plant({ types: OLD });
  const r = check(root, 'desktop', { EVE_CYNO_STALE_DATA_REASON: 'hotfix, data follows' });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /OVERRIDE/);
  assert.match(r.out, /hotfix, data follows/);
  assert.ok(r.out.includes(OLD) && r.out.includes(PROD), r.out);
  for (const blank of ['', '   ']) assert.equal(check(root, 'desktop', { EVE_CYNO_STALE_DATA_REASON: blank }).status, 1);
});

test('usage errors exit 2', () => {
  const root = plant();
  for (const args of [[], ['check'], ['check', 'intel'], ['check', 'desktop', '--production-build'], ['check', 'desktop', '--production-build', 'x']]) {
    assert.equal(cli(root, args).status, 2, args.join(' '));
  }
});
