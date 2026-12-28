// Cross-check of our fit numbers against EVEShipFit's dogma-engine on the 16 reference pairs.
//
// dogma-engine is a black box here: its published npm package is loaded from DOGMA_ENGINE_DIR (an `npm install --ignore-scripts` folder that holds
// `@eveshipfit/dogma-engine` and `@eveshipfit/sde`, outside every repo). Nothing of it is committed and none of its source is read.
// The test is skipped unless DOGMA_ENGINE_DIR is set. A difference in numbers is a finding to read, never a failure; an engine error, or a pair with no compared metric, fails the test and names the pair.
//   DOGMA_ENGINE_DIR=<dir> DOGMA_ORACLE_CYNOD=<cynod binary> node --test packages/dogma-wasm/test/fit-oracle.test.mjs
// FIT_ORACLE_OUT=<file> also writes the rows as JSON.
import test from 'node:test';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { startNative } from './oracle-sides.mjs';

const dir = process.env.DOGMA_ENGINE_DIR;
const here = dirname(fileURLToPath(import.meta.url));
const solve = join(here, '..', '..', '..', 'cynod', 'internal', 'engine', 'testdata', 'solve');

// The 16 pairs of fit/testdata/e3a/cases.json in the data repo: `<reference fit>:<skill profile>`.
export const PAIRS = ['1:all0', '1:allI', '1:allIII', '1:alpha', '2:all0', '2:droner', '2:alpha', '3:missiler', '3:fitIII', '4:fitIII', '5:allIII', '5:alpha', '6:tanker', '6:droner', '3:allI', '5:allI'];

// Standard EVE dogma attribute ids.
const A = {
  cpuOut: 48, cpuLoad: 49, pgOut: 11, pgLoad: 15, upCap: 1132, upLoad: 1152, droneCap: 283, droneBw: 1271, droneBwNeed: 1272, maxActiveDrones: 352,
  maxLocked: 192, capCap: 482, recharge: 55, speed: 37, volume: 161,
  shieldHp: 263, armorHp: 265, hullHp: 9,
  shEm: 271, shEx: 272, shKi: 273, shTh: 274, arEm: 267, arEx: 268, arKi: 269, arTh: 270, huEm: 113, huEx: 111, huKi: 109, huTh: 110,
  dmgMult: 64, rof: 51, em: 114, ex: 116, ki: 117, th: 118,
};

const val = (res, id) => res?.attributes instanceof Map ? res.attributes.get(id)?.value : res?.attributes?.[id]?.value;

/** dogma-engine numbers under our metric names; a metric it has no attribute for is left out. */
export function theirNumbers(calc, fit) {
  const s = calc.ship;
  const n = {};
  const put = (k, v) => { if (typeof v === 'number' && Number.isFinite(v)) n[k] = v; };
  put('cpu_cap', val(s, A.cpuOut)); put('cpu_used', val(s, A.cpuLoad));
  put('pg_cap', val(s, A.pgOut)); put('pg_used', val(s, A.pgLoad));
  put('calib_cap', val(s, A.upCap)); put('calib_used', val(s, A.upLoad));
  put('drone_bay_cap', val(s, A.droneCap)); put('drone_bw_cap', val(s, A.droneBw));
  put('drone_max_active', val(s, A.maxActiveDrones) ?? val(calc.character, A.maxActiveDrones));
  // The locked-target limit is the lower of the ship's and the character's.
  put('max_locked', Math.min(val(s, A.maxLocked) ?? Infinity, val(calc.character, A.maxLocked) ?? Infinity));
  put('cap_capacity', val(s, A.capCap)); put('cap_recharge_s', val(s, A.recharge) / 1000);
  put('speed', val(s, A.speed));
  let bay = 0; let bw = 0;
  let dpsW = 0; let dpsD = 0;
  fit.items.forEach((it, i) => {
    const r = calc.items[i];
    const slot = it.slot.type;
    if (slot === 'drone_bay') {
      bay += (val(r, A.volume) ?? 0) * (it.quantity ?? 1);
      if (it.state !== 'offline' && it.state !== 'online') { bw += (val(r, A.droneBwNeed) ?? 0) * (it.quantity ?? 1); }
      if (it.state === 'active') {
        const dmg = ['em', 'ex', 'ki', 'th'].reduce((a, k) => a + (val(r, A[k]) ?? 0), 0);
        const mult = val(r, A.dmgMult) ?? 1; const t = val(r, A.rof);
        if (t) dpsD += (dmg * mult * (it.quantity ?? 1)) / (t / 1000);
      }
    } else if (['high', 'medium', 'low'].includes(slot) && it.state === 'active' && r.charge) {
      const dmg = ['em', 'ex', 'ki', 'th'].reduce((a, k) => a + (val(r.charge, A[k]) ?? 0), 0);
      // A launcher has no damage multiplier of its own: dogma-engine already folds the pilot's missile multiplier into the charge damage.
      const mult = val(r, A.dmgMult) ?? 1; const t = val(r, A.rof);
      if (dmg && mult && t) dpsW += (dmg * mult) / (t / 1000);
    }
  });
  n.drone_bay_used = bay; n.drone_bw_used = bw;
  n.dps_weapons = dpsW; n.dps_drones = dpsD; n.dps_total = dpsW + dpsD;
  const layer = (hp, ids) => { const rs = ids.map((id) => val(s, id)); return rs.every((x) => typeof x === 'number') ? hp / (rs.reduce((a, b) => a + b, 0) / 4) : NaN; };
  put('ehp', layer(val(s, A.shieldHp), [A.shEm, A.shEx, A.shKi, A.shTh]) + layer(val(s, A.armorHp), [A.arEm, A.arEx, A.arKi, A.arTh]) + layer(val(s, A.hullHp), [A.huEm, A.huEx, A.huKi, A.huTh]));
  return n;
}

function ourNumbers(r) {
  const x = r.result; const st = x.stats; const rs = x.resources;
  return {
    cpu_used: rs.cpu.used, cpu_cap: rs.cpu.capacity, pg_used: rs.pg.used, pg_cap: rs.pg.capacity, calib_used: rs.calibration.used, calib_cap: rs.calibration.capacity,
    drone_bw_used: rs.droneBandwidth.used, drone_bw_cap: rs.droneBandwidth.capacity, drone_bay_used: rs.droneBay.used, drone_bay_cap: rs.droneBay.capacity,
    drone_max_active: st.drones.maxActive, max_locked: st.targeting.maxLockedTargets,
    dps_weapons: st.dps.weapons, dps_drones: st.dps.drones, dps_total: st.dps.total, ehp: st.tank.ehp,
    cap_capacity: st.capacitor.capacity, cap_recharge_s: st.capacitor.rechargeSec, speed: st.navigation.speed,
  };
}

const TOL = 1e-6;
const rel = (a, b) => (a === b ? 0 : Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-12));

test('fit oracle: 16 E3a pairs against dogma-engine', { skip: dir ? false : 'DOGMA_ENGINE_DIR is not set' }, async () => {
  const req = createRequire(join(dir, 'package.json'));
  const engineDir = dirname(req.resolve('@eveshipfit/dogma-engine/package.json'));
  const pkg = JSON.parse(readFileSync(join(engineDir, 'package.json'), 'utf8'));
  const sdePkg = JSON.parse(readFileSync(join(dirname(req.resolve('@eveshipfit/sde/package.json')), 'package.json'), 'utf8'));
  const sdeDat = req.resolve('@eveshipfit/sde/dist/sde.dat');
  const mod = await import(pathToFileURL(join(engineDir, pkg.module || pkg.main || 'esf_dogma_engine.js')).href);
  const wasm = join(engineDir, 'esf_dogma_engine_bg.wasm');
  if (!existsSync(wasm)) throw new Error(`oracle: ${wasm} is missing`);
  await mod.default({ module_or_path: readFileSync(wasm) });
  mod.load_sde(new Uint8Array(readFileSync(sdeDat)));

  const profiles = JSON.parse(readFileSync(join(solve, 'profiles.json'), 'utf8')).profiles;
  const native = await startNative();
  const rows = [];
  try {
    const parsed = {};
    let id = 0;
    for (const n of [1, 2, 3, 4, 5, 6]) {
      const text = readFileSync(join(solve, `ref${n}.eft`), 'utf8');
      const a = JSON.parse(await native.ask(JSON.stringify({ id: ++id, method: 'parse', params: { text } })));
      parsed[n] = { fit: a.result.fits[0].fit, text };
    }
    for (const pair of PAIRS) {
      const [ref, prof] = pair.split(':');
      const skills = Object.entries(profiles[prof].skills).map(([k, v]) => [Number(k), v]).sort((a, b) => a[0] - b[0]);
      const ours = ourNumbers(JSON.parse(await native.ask(JSON.stringify({ id: ++id, method: 'evaluate', params: { fit: parsed[ref].fit, skills: { kind: 'levels', levels: skills, base: 'allZero' } } }))));
      let theirs; let err = null;
      try {
        const fit = mod.load_eft(parsed[ref].text);
        fit.character = { skills: Object.fromEntries(skills) };
        const posted = mod.post_load(fit);
        theirs = theirNumbers(mod.calculate(posted), posted);
      } catch (e) { err = String(e?.message ?? e); theirs = {}; }
      const row = { pair, error: err, metrics: {} };
      for (const k of Object.keys(ours)) {
        const o = ours[k]; const t = theirs[k];
        // A metric our side does not return as a finite number, or a relative difference that is not finite, is a difference (NaN > tol is false, so it is decided here, not by a comparison).
        const relDiff = typeof t === 'number' && Number.isFinite(o) ? rel(o, t) : null;
        const differs = !Number.isFinite(o) || (typeof t === 'number' && !(Number.isFinite(relDiff) && relDiff <= TOL));
        row.metrics[k] = { ours: Number.isFinite(o) ? o : null, theirs: t ?? null, relDiff: Number.isFinite(relDiff) ? relDiff : null, differs };
      }
      rows.push(row);
    }
  } finally { await native.close(); }

  const tol = TOL;
  const broken = [];
  for (const r of rows) {
    const cmp = Object.entries(r.metrics).filter(([, m]) => m.theirs !== null);
    const diff = Object.entries(r.metrics).filter(([, m]) => m.differs).map(([k]) => k);
    const line = `FITORACLE ${r.pair.padEnd(11)} compared ${String(cmp.length).padStart(2)}/${Object.keys(r.metrics).length} differing ${String(diff.length).padStart(2)}${r.error ? ` error=${r.error}` : ''} ${diff.join(',')}`;
    console.log(line);
    if (r.error) broken.push(`${r.pair}: dogma-engine error: ${r.error}`);
    else if (cmp.length === 0) broken.push(`${r.pair}: no metric was compared`);
  }
  const out = { engine: { package: pkg.name, version: pkg.version }, sde: { package: sdePkg.name, version: sdePkg.version }, ourSde: null, tol, rows };
  if (process.env.FIT_ORACLE_OUT) writeFileSync(process.env.FIT_ORACLE_OUT, `${JSON.stringify(out, null, 1)}\n`);
  if (broken.length) throw new Error(`oracle: ${broken.length} pair(s) could not be compared:\n${broken.join('\n')}`);
});
