// The numbers of the owner-eye parity part (testmode-fitmanager-eye.ts): no electron here, so `node` can run it on a saved rail-*.json.
export type ParityShot = { k: string; who: 'main' | 'alt'; file: string; pilot: string; text: string; gauges: string[]; error?: string };
export const PARITY_NAMES: Record<string, string> = {
  ref1: 'Reference 1', ref2: 'Reference 2', ref3: 'Reference 3', ref4: 'Reference 4', ref5: 'Reference 5', ref6: 'Reference 6', hawk: 'qc2-148', 'tengu-owner': 'Subsystem owner case',
};
export const PARITY_SHOTS: { k: string; who: 'main' | 'alt' }[] = [
  ...['ref1', 'ref2', 'ref3', 'ref4', 'ref5', 'ref6'].flatMap(k => [{ k, who: 'main' as const }, { k, who: 'alt' as const }]), { k: 'hawk', who: 'main' },
];
/** Character ids of the main and the alt, from EVECYNO_EYE_PILOTS="main:<id>,alt:<id>" (local only, never committed): used to pick the two bodies out of the private skills file. Null when the variable is absent or malformed. */
export function privateIds(raw: string | undefined): { main: number; alt: number } | null {
  const m = /^\s*main:(\d+)\s*,\s*alt:(\d+)\s*$/.exec(raw ?? '');
  return m === null ? null : { main: Number(m[1]), alt: Number(m[2]) };
}
/** Skill levels of the pilots: every other skill is V. 0 is absent. Taken from the levels the in-game check quotes (fitcompare.md); nothing from the owner's own skill file. */
export const PARITY_LEVELS: Record<'main' | 'alt', Record<string, number>> = {
  main: { 'Heavy Missile Specialization': 4, 'Caldari Strategic Cruiser': 4 },
  alt: { 'Gallente Battleship': 0, 'Gallente Battlecruiser': 0, 'Caldari Core Systems': 0, 'Caldari Strategic Cruiser': 0, 'Caldari Cruiser': 3, 'Heavy Assault Cruisers': 4, 'Drone Navigation': 4,
    'Medium Hybrid Turret': 3, 'Heavy Missile Specialization': 3, 'Warhead Upgrades': 4 },
};

// ---- the rail's text as numbers ------------------------------------------------------------------------------------------------------------------------------
export interface Rail {
  cpu?: [number, number]; pg?: [number, number]; dps?: number; volley?: number; droneVolley?: number; weapons?: number; drones?: number; ehp?: number;
  hp: Partial<Record<'shield' | 'armor' | 'hull', number>>; resist: Record<string, number>;
  capacity?: number; recharge?: number; stable?: string; stablePct?: number; runsDry?: number; bandwidth?: [number, number]; drone?: string;
}
const nums = (s: string): number[] => (s.replace(/\u200b/g, '').match(/[\d,]+(?:\.\d+)?/g) ?? []).map(x => Number(x.replace(/,/g, '')));
export function parseRail(text: string, gauges: string[]): Rail {
  const L = text.split('\n').map(x => x.trim()).filter(x => x !== '');
  const after = (k: string, from = 0): string | undefined => { const i = L.indexOf(k, from); return i < 0 ? undefined : L[i + 1]; };
  const sec = (name: string): number => Math.max(0, L.indexOf(name));
  const one = (k: string, from = 0): number | undefined => { const v = after(k, from); const n = v === undefined ? [] : nums(v); return n.length ? n[0] : undefined; };
  const pair = (k: string, from = 0): [number, number] | undefined => { const v = after(k, from); const n = v === undefined ? [] : nums(v); return n.length >= 2 ? [n[0]!, n[1]!] : undefined; };
  const r: Rail = { hp: {}, resist: {} };
  r.cpu = pair('CPU'); r.pg = pair('Powergrid'); r.bandwidth = pair('Drone bandwidth');
  const dmg = sec('DAMAGE');
  const dl = L.find((x, i) => i > dmg && /^[\d,.]+ DPS$/.test(x)); r.dps = dl === undefined ? undefined : nums(dl)[0];
  r.volley = one('Volley', dmg); r.droneVolley = one('Drone volley', dmg); r.weapons = one('Weapons', dmg); r.drones = one('Drones', dmg);
  const el = L.find(x => /^[\d,]+ EHP$/.test(x)); r.ehp = el === undefined ? undefined : nums(el)[0];
  for (const layer of ['Shield', 'Armor', 'Hull'] as const) { const v = one(layer, sec('TANK')); if (v !== undefined) r.hp[layer.toLowerCase() as 'shield'] = v; }
  for (const g of gauges) { const m = /^(\w+) (\w+) resist (\d+) percent$/.exec(g); if (m) r.resist[`${m[1]!.toLowerCase()}.${m[2]!.toLowerCase()}`] = Number(m[3]); }
  const cap = sec('CAPACITOR');
  r.capacity = one('Capacity', cap); r.recharge = one('Recharge time', cap); r.stable = after('Stable', cap); r.stablePct = one('Stable at', cap); r.runsDry = one('Runs dry in', cap);
  return r;
}
/** The game's numbers (owner in-game check 2026-11-10, fitcompare.md, game simulation, Uniform damage). A key is a pilot or both; only numbers the check quotes are here. */
type G = { dps?: number; volley?: number; ehp?: number; shield?: number; armor?: number; hull?: number; armorResists?: number[]; capacity?: number; runsDry?: number; bandwidth?: [number, number] };
export const GAME: Record<string, Partial<Record<'main' | 'alt', G>>> = {
  ref1: { main: { runsDry: 63 }, alt: { runsDry: 63 } },
  ref2: { main: { volley: 0, bandwidth: [50, 75] }, alt: { volley: 0, bandwidth: [50, 75] } },
  ref3: { main: { dps: 356.6, volley: 1837 }, alt: { dps: 285.5, volley: 1659 } },
  ref4: { main: { dps: 356.6, volley: 1531 }, alt: { capacity: 2296.0 } },
  ref5: { main: { runsDry: 152, volley: 4288 }, alt: { runsDry: 180, dps: 1178.3 } },
  ref6: { main: { ehp: 36697, shield: 4375, armor: 5625, hull: 5937, armorResists: [73, 64, 64, 51], bandwidth: [50, 100], volley: 301 },
    alt: { ehp: 36697, shield: 4375, armor: 5625, hull: 5937, armorResists: [73, 64, 64, 51], bandwidth: [50, 100], dps: 300.5 } },
};
export interface Cmp { field: string; game: string; rail: string; tol: string; ok: boolean | null }
const rel = (field: string, game: number | undefined, rail: number | undefined, pct: number, unit = ''): Cmp | null => {
  if (game === undefined) return null;
  if (rail === undefined) return { field, game: `${game}${unit}`, rail: 'not on the rail', tol: `${pct} %`, ok: false };
  const ok = game === 0 ? rail === 0 : Math.abs(rail - game) / game <= pct / 100 + 1e-9;
  return { field, game: `${game}${unit}`, rail: `${rail}${unit}`, tol: `${pct} %`, ok };
};
export function compare(k: string, who: 'main' | 'alt', r: Rail): Cmp[] {
  const g = GAME[k]?.[who]; if (!g) return [];
  const o: (Cmp | null)[] = [rel('DPS', g.dps, r.dps, 1), rel('Volley (weapons)', g.volley, r.volley, 1), rel('EHP', g.ehp, r.ehp, 1), rel('Shield HP', g.shield, r.hp.shield, 1), rel('Armor HP', g.armor, r.hp.armor, 1),
    rel('Hull HP', g.hull, r.hp.hull, 1), rel('Capacitor GJ', g.capacity, r.capacity, 0.5)];
  if (g.runsDry !== undefined) o.push(r.runsDry === undefined ? { field: 'Cap runs dry (s)', game: String(g.runsDry), rail: r.stable ? `stable (${r.stable})` : 'not on the rail', tol: '1 s or 0.5 %', ok: false }
    : { field: 'Cap runs dry (s)', game: String(g.runsDry), rail: String(r.runsDry), tol: '1 s or 0.5 %', ok: Math.abs(r.runsDry - g.runsDry) <= Math.max(1, g.runsDry * 0.005) });
  if (g.armorResists) { const got = ['em', 'th', 'ki', 'ex'].map(t => r.resist[`armor.${t}`]); o.push({ field: 'Armor resists EM/Th/Ki/Ex (%)', game: g.armorResists.join('/'), rail: got.join('/'), tol: '0.1 point', ok: got.every((v, i) => v === g.armorResists![i]) }); }
  if (g.bandwidth) o.push({ field: 'Drone bandwidth used / total', game: g.bandwidth.join(' / '), rail: r.bandwidth ? r.bandwidth.join(' / ') : 'not on the rail', tol: 'exact', ok: !!r.bandwidth && r.bandwidth[0] === g.bandwidth[0] && r.bandwidth[1] === g.bandwidth[1] });
  return o.filter((x): x is Cmp => x !== null);
}
const TITLES: Record<string, string> = { ref1: 'Rifter', ref2: 'Vexor', ref3: 'Cerberus', ref4: 'Tengu', ref5: 'Megathron', ref6: 'Myrmidon', hawk: 'Hawk' };
export function parityNumbers(shots: ParityShot[], skillsNote?: string): string {
  const out: string[] = [];
  let ok = 0, diff = 0, bare = 0; const diffs: string[] = [];
  const body: string[] = [];
  for (const s of shots) {
    const head = `${s.k} ${TITLES[s.k] ?? ''}, ${s.who}`;
    if (s.error) { body.push(`## ${head}`, '', `NOT RUN: ${s.error}`, ''); diffs.push(`${head}: not run (${s.error})`); diff++; continue; }
    const r = parseRail(s.text, s.gauges);
    const f = (v: number | undefined, u = ''): string => (v === undefined ? '-' : `${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}${u}`);
    const res = (l: string): string => ['em', 'th', 'ki', 'ex'].map(t => r.resist[`${l}.${t}`] ?? '-').join('/');
    body.push(`## ${head} (${s.pilot}) - ${s.file}`, '',
      `Rail text: DPS ${f(r.dps)}; Volley ${f(r.volley)}; Drone volley ${f(r.droneVolley)}; Weapons ${f(r.weapons, ' DPS')}; Drones ${f(r.drones, ' DPS')}; EHP ${f(r.ehp)}`,
      `Tank: Shield ${f(r.hp.shield)} HP (EM/Th/Ki/Ex ${res('shield')} %); Armor ${f(r.hp.armor)} HP (${res('armor')} %); Hull ${f(r.hp.hull)} HP (${res('hull')} %)`,
      `Capacitor: capacity ${f(r.capacity, ' GJ')}; recharge ${f(r.recharge, ' s')}; Stable ${r.stable ?? '-'}${r.stablePct !== undefined ? ` at ${r.stablePct} %` : ''}${r.runsDry !== undefined ? `; runs dry in ${r.runsDry} s` : ''}`,
      `Resources: CPU ${r.cpu ? r.cpu.join(' / ') : '-'} tf; Powergrid ${r.pg ? r.pg.join(' / ') : '-'} MW; Drone bandwidth ${r.bandwidth ? r.bandwidth.join(' / ') : '-'} Mbit/s`, '');
    const c = compare(s.k, s.who, r);
    if (c.length === 0) { bare++; body.push('Game numbers: none quoted for this pair in the in-game check (it was within tolerance there, the numbers were not recorded). Not marked.', ''); continue; }
    body.push('| Field | Game | Rail | Tolerance | |', '|---|---|---|---|---|');
    for (const x of c) {
      body.push(`| ${x.field} | ${x.game} | ${x.rail} | ${x.tol} | ${x.ok ? 'OK' : 'DIFF'} |`);
      if (x.ok) ok++; else { diff++; diffs.push(`${head}: ${x.field}: game ${x.game}, rail ${x.rail} (tolerance ${x.tol})`); }
    }
    body.push('');
  }
  out.push('# Fit parity: rail against the game', '',
    'Rail text read from the DOM of the shipped Fit manager (real host, real engine) at 1280x800, dark. Game numbers: the owner in-game check of 2026-11-10 (build 0d21c6a1, simulation, Uniform damage), only those its summary quotes;',
    'tolerances from the in-game sheet (DPS, volley, EHP 1 %; capacitor 0.5 %; resists 0.1 point, the rail shows whole percents so they must be equal; bandwidth exact; cap runs dry: 1 s or 0.5 %, not in the sheet; layer HP 1 %, not in the sheet).',
    `Pilots: "main" is the fake pilot Gamma Fixture, "alt" is Alpha Fixture; their skills are served by the driver, not the fake SSO${skillsNote ? '.' : ': every skill of the SDE at V except the levels in PARITY_LEVELS (host/src/testmode-fitmanager-parity.ts), taken from fitcompare.md.'}`,
    skillsNote ? `skills: ${skillsNote}` : 'The owner\'s real skill lists are not used, so a DIFF can also come from a skill this walk sets at V and the owner does not have.', '',
    `Pairs marked: ${ok + diff - shots.filter(s => s.error).length} comparisons, ${ok} OK, ${diff} DIFF; ${bare} shots without a game number.`, '', '## DIFF lines', '', ...(diffs.length ? diffs.map(d => `- ${d}`) : ['- none']), '');
  return [...out, ...body].join('\n');
}
