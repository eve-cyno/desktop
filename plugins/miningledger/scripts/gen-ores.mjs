// Generates src/ores.generated.ts and src/reprocess.generated.ts from Fuzzwork SDE dump files
// (invTypes.csv, invGroups.csv, invTypeMaterials.csv, dgmTypeAttributes.csv).
//   node gen-ores.mjs --in <dir with the four CSV files> [--date <dump date>] [--build <SDE build>]   (offline)
//   node gen-ores.mjs --fetch --in <dir>                                          (downloads into <dir> first; only network use)
// The headers carry the dump date (Last-Modified, or the date of the newest file in <dir> when offline) and, when given, the SDE build.
// Selection: published types (compressed forms are not rows: they are never mined, but each ore row may carry its 1:1 compressedId) in category 25 (Asteroid; ore grades and ice) plus group 711 (Harvestable Cloud, gas).
// Group ids are checked against invGroups, not assumed. `volume` is invTypes.volume (unpackaged, m3 per unit).
import { readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = 'https://www.fuzzwork.co.uk/dump/latest/csv/';
const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const dir = opt('--in');
if (!dir) { console.error('usage: gen-ores.mjs --in <dir> [--fetch] [--out <file>]'); process.exit(2); }
const out = opt('--out') ?? join(here, '..', 'src', 'ores.generated.ts');
const outRepro = opt('--out-reprocess') ?? join(here, '..', 'src', 'reprocess.generated.ts');
const FILES = ['invTypes.csv', 'invGroups.csv', 'invTypeMaterials.csv', 'dgmTypeAttributes.csv'];

let sourceDate = opt('--date') ?? null; // --date YYYY-MM-DD: the dump's Last-Modified, for an offline run on a dump fetched earlier
if (args.includes('--fetch')) {
  mkdirSync(dir, { recursive: true });
  for (const f of FILES) {
    const res = await fetch(BASE + f);
    if (!res.ok) throw new Error(`${f}: HTTP ${res.status}`);
    const lm = res.headers.get('last-modified');
    if (lm) { const d = new Date(lm).toISOString().slice(0, 10); if (!opt('--date') && (sourceDate === null || d > sourceDate)) sourceDate = d; }
    writeFileSync(join(dir, f), Buffer.from(await res.arrayBuffer()));
  }
}

if (sourceDate === null) { // offline, no --date: the newest file date in <dir>
  sourceDate = new Date(Math.max(...FILES.map((f) => statSync(join(dir, f)).mtimeMs))).toISOString().slice(0, 10);
}
const buildText = opt('--build') ? `, SDE build ${opt('--build')}` : '';

function parseCsv(text) {
  text = text.replace(/^\uFEFF/, '');
  const rows = []; let row = []; let cur = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); cur = ''; if (row.length > 1 || row[0] !== '') rows.push(row); row = [];
    } else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  const head = rows.shift();
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

const groups = parseCsv(readFileSync(join(dir, 'invGroups.csv'), 'utf8'));
const types = parseCsv(readFileSync(join(dir, 'invTypes.csv'), 'utf8'));

const kind = new Map(); // groupID -> 'ore' | 'ice' | 'gas'
const groupNames = new Map();
for (const g of groups) {
  const id = Number(g.groupID); const cat = Number(g.categoryID);
  if (cat === 25) kind.set(id, g.groupName === 'Ice' ? 'ice' : 'ore');
  if (id === 711) { if (g.groupName !== 'Harvestable Cloud') throw new Error(`group 711 is "${g.groupName}"`); kind.set(id, 'gas'); }
  groupNames.set(id, g.groupName);
}
if (![...kind.values()].includes('ice')) throw new Error('no Ice group found in category 25');
if (!kind.has(711)) throw new Error('group 711 missing');

const rows = [];
const perGroup = new Map();
for (const t of types) {
  const gid = Number(t.groupID);
  if (!kind.has(gid) || t.published !== '1') continue;
  if (/^(Batch )?Compressed /.test(t.typeName)) continue; // reprocessing forms, never mined, never in the log
  const volume = Number(t.volume);
  if (!(volume > 0)) continue;
  rows.push({ name: t.typeName, typeId: Number(t.typeID), volume, group: kind.get(gid) });
  const key = `${gid} ${groupNames.get(gid)}`;
  perGroup.set(key, (perGroup.get(key) ?? 0) + 1);
}
rows.sort((a, b) => a.typeId - b.typeId);
const names = new Set(rows.map((r) => r.name));
if (names.size !== rows.length) throw new Error('duplicate names in selection');

// ---- compressed forms: "Compressed " + name, published, mapped only when 1:1 (ore, ice: portion size and reprocessing materials equal the raw type's; gas: group Compressed Gas, same portion size, exactly 10 % of the volume) ----
const mats = new Map(); // typeID -> [[materialTypeID, qty]] sorted by material id
for (const m of parseCsv(readFileSync(join(dir, 'invTypeMaterials.csv'), 'utf8'))) {
  const t = Number(m.typeID);
  if (!mats.has(t)) mats.set(t, []);
  mats.get(t).push([Number(m.materialTypeID), Number(m.quantity)]);
}
for (const l of mats.values()) l.sort((a, b) => a[0] - b[0]);
const byName = new Map(types.filter((t) => t.published === '1').map((t) => [t.typeName, t]));
const sameMats = (a, b) => a !== undefined && b !== undefined && a.length > 0 && a.length === b.length && a.every(([i, q], k) => i === b[k][0] && q === b[k][1]);
const compressedLeftOut = new Map(); // group -> count of ores without a compressed id
let compressedMapped = 0;
for (const r of rows) {
  const c = byName.get(`Compressed ${r.name}`);
  const raw = types.find((t) => Number(t.typeID) === r.typeId);
  // Ore and ice: same portion size and materials. Gas has no materials: group "Compressed Gas", same portion size and exactly 10 % of the volume (EVE University wiki, Compression).
  const ok = c !== undefined && Number(c.portionSize) === Number(raw.portionSize) && (r.group === 'gas'
    ? groupNames.get(Number(c.groupID)) === 'Compressed Gas' && Math.abs(Number(c.volume) / r.volume - 0.1) < 1e-9
    : sameMats(mats.get(Number(c.typeID)), mats.get(r.typeId)));
  if (ok) {
    r.compressedId = Number(c.typeID);
    compressedMapped++;
  } else {
    compressedLeftOut.set(r.group, (compressedLeftOut.get(r.group) ?? 0) + 1);
  }
}

const body = rows.map((r) => `  { name: ${JSON.stringify(r.name)}, typeId: ${r.typeId}, volume: ${r.volume}, group: '${r.group}'${r.compressedId === undefined ? '' : `, compressedId: ${r.compressedId}`} },`).join('\n');
writeFileSync(out, `// GENERATED by scripts/gen-ores.mjs. Do not edit by hand.
// Source: Fuzzwork SDE dump (${BASE}invTypes.csv, invGroups.csv), latest dump as of ${sourceDate}${buildText}; grade names are the current 'II-Grade' style, e.g. 'Veldspar II-Grade', not the older 'Concentrated Veldspar').
// Rows: published types in category 25 (ore grades, ice) and group 711 (gas); \`volume\` is invTypes.volume (m3 per unit), not packaged volume.
// Names are invTypes.typeName, which is what the game log prints.
// \`compressedId\` is the type id of 'Compressed ' + name, set only when compressing is 1:1: ore and ice need the same portion size and reprocessing materials, gas the group Compressed Gas, the same portion size and exactly 10 % of the volume (one compressed unit is one mined unit).
export const ORES: readonly { name: string; typeId: number; volume: number; group: 'ore' | 'ice' | 'gas'; compressedId?: number }[] = [
${body}
];
`);
console.log(`${rows.length} rows, source date ${sourceDate}`);
console.log(`  compressed ids: ${compressedMapped} mapped; left out by group: ${JSON.stringify(Object.fromEntries(compressedLeftOut))}`);
for (const [k, v] of [...perGroup].sort()) console.log(`  ${k}: ${v}`);

// ---- reprocess.generated.ts: portion size, yield and materials per ledger type -------------------------------------------------
// Yield = (50 + Rm) x (1 + Sec) x (1 + Sm) x (1 + 5 x R%) x (1 + 5 x Re%) x (1 + 5 x Op%) x (1 + Implant%); attribute 379 is the percent per level, all skills V, Tatara, T2 L-Set rig, null-sec, RX-804 reprocessing implant (type 27174).
// Source of every factor: dgmTypeAttributes (rig 46640: 717, 2357; Tatara 35836: 2722; skills and implant 27174: 379). Whole-integer parts per 1e9.
const attrs = new Map(); // typeID -> Map(attributeID -> number)
for (const a of parseCsv(readFileSync(join(dir, 'dgmTypeAttributes.csv'), 'utf8'))) {
  const v = a.valueFloat !== '' ? Number(a.valueFloat) : Number(a.valueInt);
  const t = Number(a.typeID);
  if (!attrs.has(t)) attrs.set(t, new Map());
  attrs.get(t).set(Number(a.attributeID), v);
}
const attr = (t, a) => { const v = attrs.get(t)?.get(a); if (v === undefined || !Number.isFinite(v)) throw new Error(`type ${t} attribute ${a} missing`); return v; };
const typeById = new Map(types.map((t) => [Number(t.typeID), t]));
const base = attr(46640, 717) * attr(46640, 2357) * (1 + attr(35836, 2722) / 100) * (1 + attr(3385, 379) * 5 / 100) * (1 + attr(3389, 379) * 5 / 100) * (1 + attr(27174, 379) / 100);
const YIELD_NO_OP = base;
const EXPECTED_PPB = 906281056;

const entries = [];
const materialIds = new Set();
for (const r of rows) {
  const list = mats.get(r.typeId);
  if (!list) continue;
  const skill = attrs.get(r.typeId)?.get(790);
  if (skill === undefined) continue;
  const skillType = typeById.get(skill);
  if (!skillType || skillType.published !== '1') continue; // unpublished processing skill: not reprocessable
  const opLevel5 = attr(skill, 379) * 5 / 100;
  const ppb = Math.round(YIELD_NO_OP * (1 + opLevel5) * 1e9);
  if (ppb !== EXPECTED_PPB) throw new Error(`${r.name}: yield ${ppb} ppb, expected ${EXPECTED_PPB}; a skill or rig bonus changed in the SDE`);
  const portion = Number(typeById.get(r.typeId).portionSize);
  if (!Number.isInteger(portion) || portion < 1) throw new Error(`${r.name}: portionSize ${portion}`);
  list.sort((a, b) => a[0] - b[0]);
  for (const [id] of list) materialIds.add(id);
  entries.push({ typeId: r.typeId, name: r.name, portion, ppb, list });
}
const matNames = [...materialIds].sort((a, b) => a - b).map((id) => {
  const t = typeById.get(id);
  if (!t) throw new Error(`material ${id} not in invTypes`);
  return [id, t.typeName];
});
const reproBody = entries.map((e) => `  ${e.typeId}: { portion: ${e.portion}, yieldPpb: ${e.ppb}, materials: [${e.list.map(([i, q]) => `[${i}, ${q}]`).join(', ')}] }, // ${e.name}`).join('\n');
const matBody = matNames.map(([id, n]) => `  ${id}: ${JSON.stringify(n)},`).join('\n');
writeFileSync(outRepro, `// GENERATED by scripts/gen-ores.mjs. Do not edit by hand.
// Source: Fuzzwork SDE dump (${BASE}invTypes.csv, invTypeMaterials.csv, dgmTypeAttributes.csv), latest dump as of ${sourceDate}${buildText}.
// Attributes used: 717 and 2357 (Standup L-Set Reprocessing Monitor II, type 46640), 2722 (Tatara, type 35836), 379 (skills 3385, 3389 and each processing skill, named by attribute 790 of the ore; implant 27174, RX-804).
// Yield fixed at all skills V, Tatara, T2 L-Set rig, null-sec, RX-804 implant, no structure tax: yieldPpb is parts per 1e9 (906281056 = 90.6281056 %).
// Entries: ledger types with materials and a published processing skill. Gas, ore or ice without materials, and types with an unpublished skill are absent.
// SDE data: EVE Online and its data are the property of Fenris Creations; non-commercial use.
export interface ReproEntry { readonly portion: number; readonly yieldPpb: number; readonly materials: ReadonlyArray<readonly [number, number]> }
export const REPROCESS: Readonly<Record<number, ReproEntry>> = {
${reproBody}
};
/** Material type id -> name. */
export const MATERIALS: Readonly<Record<number, string>> = {
${matBody}
};
`);
console.log(`${entries.length} reprocessable types, ${matNames.length} materials`);
