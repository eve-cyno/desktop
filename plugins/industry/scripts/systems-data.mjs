// The text of facilities/systems.data.js: every solar system of the host's universe pack (columnar systems.id, .name, .security) as
// [id, name, security class], sorted by id. One serialisation, no time and no path in it: the same pack gives the same bytes.
// The caller passes the compiled securityClass (build/src/facilities/prefill.js), so this script holds no copy of the rule.
// The pack must have the sha256 that the manifest.json beside it states. Errors name no path.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const PACK = 'host/data/sde.universe/universe.json';
const MANIFEST = 'host/data/sde.universe/manifest.json';
const why = (e) => e?.code ?? 'not JSON';

export function systemsModule(universeFile, securityClass) {
  let bytes, manifest, pack;
  try { bytes = readFileSync(universeFile); } catch (e) { throw new Error(`cannot read the universe pack (${PACK}): ${why(e)}`); }
  try { manifest = JSON.parse(readFileSync(join(dirname(universeFile), 'manifest.json'), 'utf8')); } catch (e) { throw new Error(`cannot read the universe pack manifest (${MANIFEST}): ${why(e)}`); }
  if (typeof manifest?.sha256 !== 'string') throw new Error(`the universe pack manifest (${MANIFEST}) has no sha256`);
  if (createHash('sha256').update(bytes).digest('hex') !== manifest.sha256) throw new Error(`the sha256 of the universe pack (${PACK}) does not match its manifest.json`);
  try { pack = JSON.parse(bytes.toString('utf8')); } catch (e) { throw new Error(`cannot read the universe pack (${PACK}): ${why(e)}`); }
  const { id, name, security } = pack?.systems ?? {};
  if (![id, name, security].every(Array.isArray)) throw new Error('the universe pack has no systems columns id, name and security');
  if (name.length !== id.length || security.length !== id.length) throw new Error(`the universe pack's systems columns have different lengths (id ${id.length}, name ${name.length}, security ${security.length})`);
  const rows = id.map((systemId, i) => {
    if (!Number.isSafeInteger(systemId) || typeof name[i] !== 'string' || !Number.isFinite(security[i])) throw new Error(`the universe pack's systems row ${i} is not (integer id, string name, number security)`);
    return [systemId, name[i], securityClass(systemId, security[i])];
  }).sort((a, b) => a[0] - b[0]);
  return `export const SYSTEMS = ${JSON.stringify(rows)};\n`;
}
