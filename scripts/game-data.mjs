// The bundled SDE-derived packs, and the release check that they are not older than production's SDE.
//   node scripts/game-data.mjs check <desktop|industry> [--production-build <id>]
// Exit 0: every pack of that release is as new as production, or EVE_CYNO_STALE_DATA_REASON="<why>" overrides. Exit 1: refused (also when
// production cannot be read or a pack is missing). Exit 2: usage. --production-build replaces the production request, for tests and manual
// use; a release script never passes it.
import { closeSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const HEALTH_URL = 'https://data.eve-cyno.dev/v1/health';
export const REASON_ENV = 'EVE_CYNO_STALE_DATA_REASON';
const BUILD = /^(\d+)_\d{8}$/;

const text = (root, path) => readFileSync(join(root, path), 'utf8');
// A data pack names its build at the start of the file.
function head(root, path) {
  const fd = openSync(join(root, path), 'r');
  try {
    const buf = Buffer.alloc(300);
    return buf.toString('utf8', 0, readSync(fd, buf, 0, buf.length, 0));
  } finally { closeSync(fd); }
}
const dataPack = (dir, file) => (root) => [
  ['manifest.json', JSON.parse(text(root, `host/data/${dir}/manifest.json`)).version],
  [file, /"version":"([^"]+)"/.exec(head(root, `host/data/${dir}/${file}`))?.[1]],
];

/** Every bundled SDE-derived pack. `ships`: the releases that carry it (Intel ships from the plugin index, in neither). `builds(root)`: [where, build id] pairs; it throws on a file it cannot read. */
export const PACKS = [
  { name: 'cynod engine pack', ships: ['desktop'], builds: (root) => [['sdepack/MANIFEST', /^sdeVersion (\S+)$/m.exec(text(root, 'cynod/internal/engine/sdepack/MANIFEST'))?.[1]]] },
  { name: 'host/data/sde.types', ships: ['desktop'], builds: dataPack('sde.types', 'types.json') },
  { name: 'host/data/sde.universe', ships: ['desktop', 'industry'], builds: dataPack('sde.universe', 'universe.json') },
  { name: 'plugins/intel/static/ships.json', ships: [], builds: (root) => [['ships.json', /"build":"([^"]+)"/.exec(head(root, 'plugins/intel/static/ships.json'))?.[1]]] },
  {
    name: 'packages/industry-wasm', ships: ['industry'], builds: (root) => {
      const out = [['SDE_BUILD pin', /^const SDE_BUILD = '([^']*)';/m.exec(text(root, 'packages/industry-wasm/scripts/build.mjs'))?.[1]]];
      let manifest;
      try { manifest = text(root, 'packages/industry-wasm/dist/MANIFEST.json'); } catch (e) { if (e.code === 'ENOENT') return out; throw e; } // not built: the pin alone
      out.push(['dist/MANIFEST.json', JSON.parse(manifest).sdeBuild]);
      return out;
    },
  },
];

/** The builds of one pack as [where, id] pairs; throws with a message that names no absolute path. */
export function readBuilds(pack, root = ROOT) {
  let builds;
  try { builds = pack.builds(root); } catch (e) { throw new Error(e.code ? `cannot read it (${e.code})` : 'cannot parse it'); }
  for (const [where, id] of builds) if (typeof id !== 'string' || !BUILD.test(id)) throw new Error(`${where} names no SDE build id`);
  return builds;
}

const order = (id) => BigInt(BUILD.exec(id)[1]);

async function productionSde(fetchImpl) {
  let body;
  try {
    const res = await fetchImpl(HEALTH_URL, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    body = await res.json();
  } catch (e) { throw new Error(`${HEALTH_URL} could not be read: ${e.message}`); }
  if (typeof body?.sde_build !== 'string' || !BUILD.test(body.sde_build)) throw new Error(`${HEALTH_URL} names no sde_build`);
  return body.sde_build;
}

/** Prints one line per pack of `target` and returns whether the release may go on. */
export async function checkGameData(target, { root = ROOT, productionBuild, fetchImpl = fetch, env = process.env, log = console.log } = {}) {
  const say = (line) => log(`game-data: ${line}`);
  let production = productionBuild;
  let refused = false;
  if (production === undefined) {
    try { production = await productionSde(fetchImpl); } catch (e) { say(e.message); refused = true; }
  }
  for (const pack of PACKS.filter((p) => p.ships.includes(target))) {
    let builds;
    try { builds = readBuilds(pack, root); } catch (e) { say(`BAD  ${pack.name}  ${e.message}`); refused = true; continue; }
    const ids = [...new Set(builds.map(([, id]) => id))];
    const old = production !== undefined && ids.some((id) => order(id) < order(production));
    refused ||= old;
    const shown = ids.length === 1 ? ids[0] : builds.map(([where, id]) => `${where} ${id}`).join(', ');
    say(`${production === undefined ? '?  ' : old ? 'OLD' : 'ok '}  ${pack.name}  ${shown}  production ${production ?? 'unknown'}`);
  }
  if (!refused) return true;
  const reason = (env[REASON_ENV] ?? '').trim();
  if (reason) {
    say('!!! OVERRIDE: this release goes on with the game data listed above !!!');
    say(`!!! ${REASON_ENV}: ${reason}`);
    return true;
  }
  say(`REFUSED: the ${target} release needs game data as new as production. Refresh it (node scripts/refresh-game-data.mjs <build>) or set ${REASON_ENV}="<why>" (docs/release-checklist.md).`);
  return false;
}

async function main(argv) {
  const [command, target, flag, value, ...rest] = argv;
  const offline = flag === '--production-build' && BUILD.test(value ?? '');
  if (command !== 'check' || !['desktop', 'industry'].includes(target) || (flag !== undefined && !offline) || rest.length) {
    console.error('usage: node scripts/game-data.mjs check <desktop|industry> [--production-build <id>]');
    return 2;
  }
  return (await checkGameData(target, { productionBuild: value })) ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
