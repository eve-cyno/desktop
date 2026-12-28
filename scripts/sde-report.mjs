// What changed for a player between two SDE SQLite files, and whether the constants hand-read from the SDE still match it.
// Used by scripts/refresh-game-data.mjs.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MANUFACTURING = 1, REACTION = 11;
const ACTIVITY = { 1: 'manufacturing', 3: 'time research', 4: 'material research', 5: 'copying', 8: 'invention', 11: 'reaction' };

const num = (valueFloat, valueInt) => valueFloat ?? valueInt;
function nested(map, ...keys) {
  for (const k of keys) {
    if (!map.has(k)) map.set(k, new Map());
    map = map.get(k);
  }
  return map;
}

function load(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = (sql) => db.prepare(sql).iterate();
    const s = {
      types: new Map(), activities: new Map(), yields: new Map(), stats: new Map(), attrNames: new Map(), effectNames: new Map(), effects: new Map(),
      systems: new Map(), gates: new Set(), stations: new Map(),
    };
    for (const r of rows('SELECT t.typeID id, t.typeName name, t.published, t.mass, t.volume, t.capacity, t.portionSize, g.groupName grp FROM invTypes t LEFT JOIN invGroups g USING (groupID)')) {
      s.types.set(r.id, { name: r.name, published: Number(r.published) === 1, group: r.grp ?? 'unknown group', portion: Number(r.portionSize) });
      const own = nested(s.stats, r.id);
      for (const k of ['mass', 'volume', 'capacity']) own.set(k, r[k]);
    }
    const activity = (bp, id) => {
      const acts = nested(s.activities, bp);
      if (!acts.has(id)) acts.set(id, { time: undefined, material: new Map(), output: new Map() });
      return acts.get(id);
    };
    for (const r of rows('SELECT blueprint_typeID b, activityID a, time FROM industryActivity')) activity(r.b, r.a).time = r.time;
    for (const r of rows('SELECT blueprint_typeID b, activityID a, material_typeID m, quantity q FROM industryActivityMaterials')) activity(r.b, r.a).material.set(r.m, r.q);
    for (const r of rows('SELECT blueprint_typeID b, activityID a, product_typeID p, quantity q FROM industryActivityProducts')) activity(r.b, r.a).output.set(r.p, r.q);
    for (const r of rows('SELECT typeID t, materialTypeID m, quantity q FROM invTypeMaterials')) nested(s.yields, r.t).set(r.m, r.q);
    for (const r of rows('SELECT attributeID id, attributeName name FROM dgmAttributeTypes')) s.attrNames.set(r.id, r.name);
    for (const r of rows('SELECT typeID t, attributeID a, valueInt i, valueFloat f FROM dgmTypeAttributes')) nested(s.stats, r.t).set(r.a, num(r.f, r.i));
    for (const r of rows('SELECT effectID id, effectName name FROM dgmEffects')) s.effectNames.set(r.id, r.name);
    for (const r of rows('SELECT typeID t, effectID e FROM dgmTypeEffects')) nested(s.effects, r.t).set(r.e, true);
    for (const r of rows('SELECT solarSystemID id, solarSystemName name FROM mapSolarSystems')) s.systems.set(r.id, r.name);
    for (const r of rows('SELECT fromSolarSystemID f, toSolarSystemID t FROM mapSolarSystemJumps')) s.gates.add(r.f < r.t ? `${r.f} ${r.t}` : `${r.t} ${r.f}`);
    for (const r of rows('SELECT stationID id, stationName name FROM staStations')) s.stations.set(r.id, r.name);
    return s;
  } finally { db.close(); }
}

/** Sections [{ title, lines }] of the differences from the SDE at `oldFile` to the one at `newFile`; lines are sorted. */
export function diffSde(oldFile, newFile) {
  const a = load(oldFile), b = load(newFile);
  const name = (id) => b.types.get(id)?.name ?? a.types.get(id)?.name ?? `type ${id}`;
  const published = (s, id) => s.types.get(id)?.published === true;
  const sections = [];
  const section = (title, lines) => sections.push({ title, lines: lines.sort() });
  const added = (from, to) => [...to.keys()].filter((k) => !from.has(k));
  const qty = (before, after, label) => [...new Set([...before.keys(), ...after.keys()])]
    .filter((k) => before.get(k) !== after.get(k))
    .map((k) => `${label(k)} ${before.get(k) ?? 'none'} -> ${after.get(k) ?? 'none'}`);

  const blueprints = (s, activity) => new Map([...s.activities].filter(([id, acts]) => acts.has(activity) && published(s, id)));
  for (const [word, activity] of [['blueprints', MANUFACTURING], ['reactions', REACTION]]) {
    section(`New ${word}`, added(blueprints(a, activity), blueprints(b, activity)).map(name));
    section(`Removed ${word}`, added(blueprints(b, activity), blueprints(a, activity)).map(name));
  }

  const changed = [];
  for (const [bp, now] of b.activities) {
    const before = a.activities.get(bp);
    if (!before || !published(b, bp)) continue;
    for (const id of new Set([...before.keys(), ...now.keys()])) {
      const head = `${name(bp)} (${ACTIVITY[id] ?? `activity ${id}`})`;
      const x = before.get(id), y = now.get(id);
      if (!x || !y) { changed.push(`${head}: ${x ? 'removed' : 'added'}`); continue; }
      for (const line of qty(x.material, y.material, (m) => `material ${name(m)}`)) changed.push(`${head}: ${line}`);
      for (const line of qty(x.output, y.output, (p) => `output ${name(p)}`)) changed.push(`${head}: ${line}`);
      if (x.time !== y.time) changed.push(`${head}: time ${x.time} -> ${y.time}`);
    }
  }
  section('Changed blueprints and reactions', changed);

  const items = (s) => new Map([...s.types].filter(([, t]) => t.published));
  const item = (id, s) => `${s.types.get(id).group}: ${s.types.get(id).name}`;
  section('New published items', added(items(a), items(b)).map((id) => item(id, b)));
  section('Removed published items', added(items(b), items(a)).map((id) => item(id, a)));

  const both = [...items(b).keys()].filter((id) => a.types.has(id));
  const yields = [], stats = [];
  const none = new Map();
  for (const id of both) {
    const lines = qty(a.yields.get(id) ?? none, b.yields.get(id) ?? none, name);
    if ((a.yields.has(id) || b.yields.has(id)) && a.types.get(id).portion !== b.types.get(id).portion) lines.push(`portion size ${a.types.get(id).portion} -> ${b.types.get(id).portion}`);
    if (lines.length) yields.push(`${name(id)}: ${lines.join(', ')}`);
    const changes = qty(a.stats.get(id) ?? none, b.stats.get(id) ?? none, (k) => (typeof k === 'string' ? k : b.attrNames.get(k) ?? `attribute ${k}`));
    if (changes.length) stats.push(`${name(id)}: ${changes.join(', ')}`);
  }
  section('Changed reprocessing yields', yields);
  section('Items whose stats changed', stats);

  const gained = new Map(); // effect -> item names
  for (const id of items(b).keys()) {
    for (const effect of b.effects.get(id)?.keys() ?? []) {
      // A new item carrying a known effect is not news; an effect the old SDE did not have at all is.
      const news = a.types.has(id) ? !a.effects.get(id)?.has(effect) : !a.effectNames.has(effect);
      if (news) gained.set(effect, [...(gained.get(effect) ?? []), name(id)]);
    }
  }
  section('New dogma effects on published items', [...gained].map(([e, names]) =>
    `${b.effectNames.get(e) ?? `effect ${e}`}${a.effectNames.has(e) ? '' : ' (new effect)'}: ${names.sort().join(', ')}`));

  const gate = (s) => (key) => key.split(' ').map((id) => s.systems.get(Number(id)) ?? id).sort().join(' - ');
  section('New systems', added(a.systems, b.systems).map((id) => b.systems.get(id)));
  section('Removed systems', added(b.systems, a.systems).map((id) => a.systems.get(id)));
  section('New gates', added(a.gates, b.gates).map(gate(b)));
  section('Removed gates', added(b.gates, a.gates).map(gate(a)));
  section('New stations', added(a.stations, b.stations).map((id) => b.stations.get(id)));
  section('Removed stations', added(b.stations, a.stations).map((id) => a.stations.get(id)));
  return sections;
}

// Where each SDE_CONSTANTS entry of plugins/assets comes from: [path, typeID, attributeID, factor]. rigBase, skillLevel and
// implantPct.0 are not SDE values.
const PRESETS = [
  ['structureBonusPct.athanor', 35835, 2722], ['structureBonusPct.tatara', 35836, 2722],
  ['rigMultiplier.t1', 46639, 717], ['rigMultiplier.t2', 46640, 717],
  ['securityModifier.high', 46639, 2355], ['securityModifier.low', 46639, 2356], ['securityModifier.null', 46639, 2357],
  ['skillPctPerLevel.reprocessing', 3385, 379], ['skillPctPerLevel.efficiency', 3389, 379], ['skillPctPerLevel.oreProcessing', 12180, 379], ['skillPctPerLevel.scrapmetal', 12196, 379],
  ['implantPct.1', 27175, 379], ['implantPct.2', 27169, 379], ['implantPct.4', 27174, 379],
  ['gas.basePct', 35899, 3262, 100], ['gas.perLevelPct', 62452, 3260], ['gas.structurePct.athanor', 35835, 3261, 100], ['gas.structurePct.tatara', 35836, 3261, 100],
];

/** One line per constant of plugins/assets/src/logic/reprocess-presets.ts that the SDE at `file` does not confirm. */
export function presetDifferences(root, file) {
  const source = readFileSync(join(root, 'plugins/assets/src/logic/reprocess-presets.ts'), 'utf8');
  const block = /export const SDE_CONSTANTS = (\{[\s\S]*?\n\}) as const;/.exec(source)?.[1];
  if (!block) return ['SDE_CONSTANTS was not found in reprocess-presets.ts'];
  const constants = new Function(`return ${block}`)();
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const value = db.prepare('SELECT COALESCE(valueFloat, valueInt) v FROM dgmTypeAttributes WHERE typeID = ? AND attributeID = ?');
    return PRESETS.flatMap(([path, type, attribute, factor = 1]) => {
      const here = path.split('.').reduce((o, k) => o?.[k], constants);
      const sde = value.get(type, attribute)?.v;
      const there = sde === undefined || sde === null ? undefined : Math.round(sde * factor * 1e6) / 1e6;
      return here === there ? [] : [`${path}: the source says ${here}, the SDE says ${there ?? 'nothing'}`];
    });
  } finally { db.close(); }
}
