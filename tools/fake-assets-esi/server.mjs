// A fake ESI with a realistic world for the Assets plugin: two pilots (the fake SSO's 90000101 and 90000102) with assets in
// stations, structures, containers and ships, a wallet with journal and transactions, market orders, industry jobs, contracts (some for_corporation),
// the price list, structure names, asset names/locations and universe names. Node built-ins only, no install. The type and station ids are real ones
// of host/data (sde.types), so the plugin names them. No real account, no network, no token is checked (the broker in front of it enforces scopes).
//
//   node tools/fake-assets-esi/server.mjs [--port=<n>] [--page=<assets page size>]
//
// Prints `FAKE_ASSETS_ESI_READY <port>` once it listens. Point the cynod test sidecar at it with EVECYNO_TEST_ESI_BASE_URL=http://127.0.0.1:<port>
// (the fake SSO of tools/fake-sso stays the SSO: EVECYNO_TEST_SSO_METADATA_URL).
//
// Control (POST /__control, JSON, every field optional):
//   delay: {match: "<regex of the path>", ms}  | null    an answer on a matching path waits ms first (a list of them is fine)
//   fail:  {match, status, times?}             | null    the next `times` answers (default: until cleared) on a matching path carry `status`
//   expiresIn: <seconds> | null                           the Expires lifetime of every character route from now on (default null: ESI's real ones: assets 1 h, journal 1 h, wallet 2 min, orders 20 min, jobs and contracts 5 min;
//                                                         prices, names and structures always 1 h)
//   tokenDead: [<character ids>]                          these characters answer 401 on every character route (a revoked refresh token in effect)
//   accounts: {"<character id>": {corporationId?, roles?}}  the corporation a pilot belongs to and its roles from now on (roles [] = no corporation role; a corporation id in
//                                                         1,000,000..1,999,999 is an NPC corporation). Merged into the current account; `null` for an id restores the default.
//   identityExpiresIn: <seconds> | null                   the Expires lifetime of GET /characters/{id} (public page) and GET /characters/{id}/roles only (default null: 1 day and 1 h); a changed role or corporation
//                                                         shows at the next Sync now once the cached answer has expired (the broker answers from its cache until then)
//   corpForbid: [<corporation ids>] | null                every corporation route of these corporations answers 403 (a role lost between two reads)
// GET /__stats: {"<path>": count}.   GET /__world: the sizes of each pilot's lists (incl. history = closed orders, items = contract item rows).
// The second world (history and contracts) is drawn from its own seeded generator, so the first lists keep their values: closed orders (orders/history), contract items
// (contracts/{id}/items, 403 and 404 cases), an older tail of journal and transactions (> 1 year), a stockpile-friendly asset set.
// Numbers a person reads in the screenshots: stack sizes follow the type's band (PLEX hundreds, an injector one), an order lies in the region of its place,
// The corporation world: two SYNTHETIC corporations, 9990000001 "Testcorp Alpha" and 9990000002 "Testcorp Beta" (ids from a made-up range, names invented; none is a real
// corporation). Pilot One is Director and Accountant of Alpha, Pilot Two is a plain member of Beta (no roles). Alpha has two offices with hangar divisions, containers, a ship in
// space, divisions with names (one blank), seven wallet divisions, corporation orders and industry jobs; Beta has nothing. GET /characters/{id} (public) and /roles, and
// /corporations/{id}/assets, assets/names, assets/locations, divisions, wallets, orders, industry/jobs answer like ESI: 403 for a non-member or a missing role.
// closed orders closed inside ESI's 90 days, finished jobs end in the past and a blueprint makes its own product, a `Market: ... sold` entry is money in.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const args = process.argv.slice(2);
const opt = (n, d) => { const a = args.find(x => x.startsWith(`--${n}=`)); return a ? a.slice(n.length + 3) : d; };
const ASSET_PAGE = Number(opt('page', 400)), JOURNAL_PAGE = 150, CONTRACT_PAGE = 40, HISTORY_PAGE = 10;
const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;

// ---- seeded random
let seed = 20261107;
const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const between = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
// A second generator for the history and contract additions (own seed): drawing from it never moves the first world.
let seed2 = 20261109;
const rnd2 = () => { seed2 = (Math.imul(seed2, 1664525) + 1013904223) >>> 0; return seed2 / 4294967296; };
const pick2 = (a) => a[Math.floor(rnd2() * a.length)];
const between2 = (lo, hi) => lo + Math.floor(rnd2() * (hi - lo + 1));
// Plausible stack sizes (seen in the screenshots): a draw is kept as it was (so the other values of the world do not move) and folded into the type's band afterwards.
const QTY_CAP = { 44992: 300, 40520: 1, 3841: 400, 25715: 150 }; // PLEX, Large Skill Injector, Large Shield Extender II, HAM launcher
const inRegion = (o) => { o.region_id = REGION_OF[o.location_id]; return o; }; // the draw of region_id stays, so the other values do not move (the jobs' times did move: duration is drawn before start); the region follows the place
const bandQty = (type, q) => { const cap = QTY_CAP[type]; return cap === undefined ? q : 1 + ((q - 1) % cap); };
// The region of each place a market order sits in (ESI's region_id is the region of the location).
// Two REAL non-hub NPC stations (game data from the SDE, checked against it at start like the hubs) so the Stations dialog can pick them from "places of your
// orders" and a GUI shot can watch one: the plugin resolves a station only through its item data pack, so an invented id could never be added.
const WATCHABLE = { 60003754: { system: 30000144, region: 10000002 }, 60008875: { system: 30003491, region: 10000043 } }; // Perimeter (The Forge), Ashab (Domain)
const [WATCH_FORGE, WATCH_DOMAIN] = Object.keys(WATCHABLE).map(Number);
const REGION_OF = { 60003760: 10000002, 60008494: 10000043, 60004588: 10000030, 60011866: 10000032, 1035466617946: 10000002, 1041233405551: 10000043, 1028816000333: 10000032,
  ...Object.fromEntries(Object.entries(WATCHABLE).map(([id, v]) => [Number(id), v.region])) };
// The solar system of each place a book row sits in (ESI's region book rows carry system_id).
const SYSTEM_OF = { 60003760: 30000142, 60008494: 30002187, 60004588: 30002510, 60011866: 30002659, 1035466617946: 30000144, 1041233405551: 30002187, 1028816000333: 30002659,
  ...Object.fromEntries(Object.entries(WATCHABLE).map(([id, v]) => [Number(id), v.system])) };

// ---- the SDE (names of the ids used below are checked against it at start)
const HERE = dirname(fileURLToPath(import.meta.url));
const TYPES = JSON.parse(readFileSync(join(HERE, '..', '..', 'host', 'data', 'sde.types', 'types.json'), 'utf8'));
const typeName = new Map(TYPES.types.id.map((id, i) => [id, TYPES.types.name[i]]));
const stationName = new Map(TYPES.stations.id.map((id, i) => [id, TYPES.stations.name[i]]));
const stationSystem = new Map(TYPES.stations.id.map((id, i) => [id, TYPES.stations.system[i]]));

const T = {
  trit: 34, pye: 35, mex: 36, iso: 37, noc: 38, zyd: 39, meg: 40, morph: 11399, veld: 1230, scord: 1228, plag: 18, cveld: 62516,
  rifter: 587, drake: 24698, hurricane: 24702, raven: 638, caracal: 621, orca: 28606, tengu: 29984, ishtar: 12005, harbinger: 24696, svipul: 34562, stratios: 33470,
  plex: 44992, injector: 40520, nanite: 28668, ozone: 16273, heliumIso: 16274, nitrogenIso: 17888, heavyWater: 16272, fuelN: 4051, fuelO: 4312, superc: 9838,
  cont: 3296, contM: 3293, secure: 3465, statCont: 17366,
  shieldExtL: 3841, shieldExtM: 3831, ab: 438, scram: 448, hamLauncher: 25715, dcu: 2048, bcs: 22291, hammer: 2185, hobgoblin: 2456, scourgeHam: 20307, mjolnirHam: 20306,
  coreProbe: 17938, cdfe: 31790, nanoII: 2605, istab: 1405, salvager: 25861, wd: 3244, capRech: 2032, hullRep: 3655, cargoScan: 442, cyno: 21096, ancShield: 32772,
  drakeBp: 24699, hurricaneBp: 24703, mtu: 33475, carbLead: 178, howitzer: 2977, tenguNode: 45591, siphon: 33477,
};
for (const [k, id] of Object.entries(T)) if (!typeName.has(id)) throw new Error(`fake-assets-esi: type ${k}=${id} is not in sde.types`);

// ---- places
const JITA = 60003760, AMARR = 60008494, DODIXIE = 60011866, RENS = 60004588;
for (const s of [JITA, AMARR, DODIXIE, RENS]) if (!stationName.has(s)) throw new Error(`station ${s} is not in sde.types`);
for (const [id, v] of Object.entries(WATCHABLE)) {
  if (!stationName.has(Number(id)) || stationSystem.get(Number(id)) !== v.system) throw new Error(`station ${id} is not in sde.types in system ${v.system}`);
  if ([JITA, AMARR, DODIXIE, RENS, 60005686].includes(Number(id))) throw new Error(`station ${id} is a hub`); // the five hubs (Hek 60005686 too): the add refuses them
}
const STRUCTS = {
  1035466617946: { name: 'Perimeter - Tranquility Trading Tower', owner_id: 98000002, solar_system_id: 30000144, type_id: 35834 },
  1041233405551: { name: 'Amarr - Imperial Hangar Citadel', owner_id: 98000003, solar_system_id: 30002187, type_id: 35832 },
  1028816000333: { name: 'Dodixie - Gallente Free Port', owner_id: 98000002, solar_system_id: 30002659, type_id: 35833 },
};
const FORBIDDEN_STRUCT = 1039999999999; // a structure the pilots may not dock at any more: ESI answers 403
const NAMES = new Map([
  [90000101, ['character', 'Pilot One']], [90000102, ['character', 'Ąśka Test']],
  [98000001, ['corporation', 'Cynosural Haulage Ltd']], [98000002, ['corporation', 'Perimeter Traders Union']], [98000003, ['corporation', 'Amarr Logistics Cooperative']],
  [1000127, ['corporation', 'Guristas']], [1000125, ['corporation', 'CONCORD']], [1000035, ['corporation', 'Caldari Navy']],
  [2112000001, ['character', 'Vael Korrin']], [2112000002, ['character', 'Mira Tanaka']], [2112000003, ['character', 'Dren Halvik']], [2112000004, ['character', 'Sora Ibeni']], [2112000005, ['character', 'Tomas Reichert']],
  [99000001, ['alliance', 'Perimeter Defence Alliance']],
  [30000142, ['solar_system', 'Jita']], [30000144, ['solar_system', 'Perimeter']], [30002187, ['solar_system', 'Amarr']], [30002659, ['solar_system', 'Dodixie']], [30002510, ['solar_system', 'Rens']],
  [30003491, ['solar_system', 'Ashab']],
  [10000002, ['region', 'The Forge']], [10000043, ['region', 'Domain']], [10000032, ['region', 'Sinq Laison']], [10000030, ['region', 'Heimatar']],
]);
for (const [id, s] of Object.entries(STRUCTS)) NAMES.set(Number(id), ['structure', s.name]);
for (const [id, n] of stationName) if ([JITA, AMARR, DODIXIE, RENS, WATCH_FORGE, WATCH_DOMAIN].includes(id)) NAMES.set(id, ['station', n]);
for (const [id, n] of typeName) if ([...Object.values(T)].includes(id)) NAMES.set(id, ['inventory_type', n]);

// ---- assets
const SLOT_FLAGS = (n, p) => Array.from({ length: n }, (_, i) => `${p}${i}`);
function buildAssets(pilot, cfg) {
  const rows = []; const named = new Map(); const inSpace = [];
  let next = 1_000_000_000_000 + (pilot - 90000100) * 50_000_000_000;
  const add = (type, qty, loc, locType, flag, o = {}) => {
    const row = { item_id: next++, type_id: type, quantity: qty, location_id: loc, location_type: locType, location_flag: flag, is_singleton: !!o.single, ...(o.bpc ? { is_blueprint_copy: true } : {}) };
    rows.push(row); return row;
  };
  const stack = (loc, locType, flag = 'Hangar') => {
    for (const [t, lo, hi] of cfg.stacks) add(t, between(lo, hi), loc, locType, flag);
  };
  const ship = (type, loc, locType, name, fit) => {
    const s = add(type, 1, loc, locType, 'Hangar', { single: true });
    if (name) named.set(s.item_id, name);
    if (fit) {
      fit.hi.forEach((t, i) => add(t, 1, s.item_id, 'item', `HiSlot${i}`, { single: true }));
      fit.med.forEach((t, i) => add(t, 1, s.item_id, 'item', `MedSlot${i}`, { single: true }));
      fit.lo.forEach((t, i) => add(t, 1, s.item_id, 'item', `LoSlot${i}`, { single: true }));
      for (let i = 0; i < (fit.rigs ?? 0); i++) add(T.cdfe, 1, s.item_id, 'item', `RigSlot${i}`, { single: true });
      (fit.drones ?? []).forEach(([t, q]) => add(t, q, s.item_id, 'item', 'DroneBay'));
      (fit.cargo ?? []).forEach(([t, q]) => add(t, q, s.item_id, 'item', 'Cargo'));
    }
    return s;
  };
  const container = (type, loc, locType, name, contents, flag = 'Hangar') => {
    const c = add(type, 1, loc, locType, flag, { single: true });
    if (name) named.set(c.item_id, name);
    for (const [t, q] of contents) add(t, q, c.item_id, 'item', 'Unlocked');
    return c;
  };
  const droneFit = { hi: [T.hamLauncher, T.hamLauncher, T.hamLauncher, T.hamLauncher, T.hamLauncher, T.hamLauncher], med: [T.shieldExtL, T.shieldExtL, T.ab, T.wd], lo: [T.bcs, T.bcs, T.dcu, T.istab], rigs: 3, drones: [[T.hammer, 5], [T.hobgoblin, 5]], cargo: [[T.scourgeHam, 2000], [T.nanite, 100]] };
  const hurFit = { hi: [T.howitzer, T.howitzer, T.howitzer, T.howitzer, T.howitzer, T.howitzer], med: [T.shieldExtM, T.ab, T.scram], lo: [T.nanoII, T.nanoII, T.dcu, T.istab], rigs: 3, cargo: [[T.carbLead, 3000], [T.nanite, 50]] };

  for (const place of cfg.places) {
    const [loc, locType] = place;
    stack(loc, locType);
    for (let k = 0; k < cfg.extraStacks; k++) {
      const t = pick([T.veld, T.scord, T.plag, T.cveld, T.heavyWater, T.ozone, T.heliumIso, T.nitrogenIso, T.fuelN, T.fuelO, T.superc, T.carbLead, T.salvager, T.cargoScan, T.coreProbe]);
      add(t, [T.salvager, T.cargoScan, T.coreProbe].includes(t) ? between(1, 30) : between(1, 40_000), loc, locType, 'Hangar');
    }
  }
  const [home, homeType] = cfg.places[0];
  ship(T.drake, home, homeType, `${cfg.tag} Drake - missions`, droneFit);
  ship(T.hurricane, home, homeType, `${cfg.tag} Hurricane`, hurFit);
  ship(T.raven, home, homeType, null, { hi: [T.hamLauncher], med: [T.shieldExtL], lo: [T.dcu], rigs: 1 });
  ship(T.orca, cfg.places[1][0], cfg.places[1][1], `${cfg.tag} Orca (hauler)`, { hi: [], med: [], lo: [], cargo: [[T.cveld, 90_000], [T.plex, 12]] });
  ship(T.rifter, cfg.places[1][0], cfg.places[1][1], null, null);
  ship(T.tengu, cfg.places[2][0], cfg.places[2][1], null, null);
  ship(T.caracal, cfg.places[2][0], cfg.places[2][1], null, null);
  ship(T.stratios, home, homeType, `${cfg.tag} Stratios - exploration`, { hi: [T.coreProbe, T.cargoScan], med: [T.ab], lo: [T.istab], rigs: 2 });
  container(T.cont, home, homeType, `${cfg.tag} Ammo box`, [[T.scourgeHam, 12_000], [T.mjolnirHam, 8_000], [T.carbLead, 60_000], [T.nanite, 1_200]]);
  container(T.contM, home, homeType, `Minerals ${cfg.tag}`, [[T.trit, 4_500_000], [T.pye, 910_000], [T.mex, 180_000], [T.iso, 65_000], [T.noc, 22_000], [T.zyd, 9_000], [T.meg, 4_000], [T.morph, 400]]);
  container(T.secure, cfg.places[1][0], cfg.places[1][1], `${cfg.tag} Valuables`, [[T.plex, 56], [T.injector, 1], [T.cyno, 3]], 'Hangar');
  container(T.cont, cfg.places[2][0], cfg.places[2][1], null, [[T.fuelN, 40_000], [T.fuelO, 38_000], [T.heavyWater, 22_000]]);
  container(T.statCont, cfg.places[3][0], cfg.places[3][1], `${cfg.tag} Fuel depot`, [[T.fuelN, 120_000], [T.fuelO, 120_000], [T.ozone, 90_000]]);
  // A container inside a ship's cargo hold inside a container-free hangar: nested two deep.
  const hold = ship(T.orca, cfg.places[3][0], cfg.places[3][1], `${cfg.tag} Orca (nested)`, { hi: [], med: [], lo: [] });
  const inner = add(T.contM, 1, hold.item_id, 'item', 'Cargo', { single: true }); named.set(inner.item_id, 'Loose ends');
  add(T.trit, 250_000, inner.item_id, 'item', 'Unlocked'); add(T.pye, 40_000, inner.item_id, 'item', 'Unlocked');
  // Blueprints, an injector, PLEX, deliveries, asset safety, an item in space.
  add(T.drakeBp, 1, home, homeType, 'Hangar', { single: true }); add(T.hurricaneBp, 1, home, homeType, 'Hangar', { single: true, bpc: true });
  add(T.injector, 1, home, homeType, 'Hangar'); add(T.plex, 18, home, homeType, 'Hangar');
  add(T.mjolnirHam, 4_200, home, homeType, 'Deliveries'); add(T.shieldExtL, 3, home, homeType, 'Deliveries');
  add(T.drake, 1, 30000144, 'solar_system', 'AssetSafety', { single: true }); add(T.scourgeHam, 25_000, 30000144, 'solar_system', 'AssetSafety');
  const mtu = add(T.mtu, 1, 30000142, 'solar_system', 'Unlocked', { single: true }); inSpace.push(mtu.item_id);
  // Fill: many small stacks so the list scrolls.
  for (let k = 0; k < cfg.fill; k++) {
    const [loc, locType] = pick(cfg.places);
    const t = pick([T.shieldExtM, T.shieldExtL, T.ab, T.scram, T.wd, T.dcu, T.bcs, T.hammer, T.hobgoblin, T.istab, T.nanoII, T.hullRep, T.capRech, T.ancShield, T.cdfe, T.howitzer, T.hamLauncher, T.siphon, T.tenguNode, T.mjolnirHam, T.scourgeHam, T.cyno]);
    const ammo = t === T.mjolnirHam || t === T.scourgeHam, cheap = t === T.hammer || t === T.hobgoblin;
    add(t, ammo ? between(500, 30_000) : cheap ? between(1, 25) : t === T.tenguNode ? between(1, 2) : between(1, 9), loc, locType, 'Hangar');
  }
  // Stockpile set (no random draw): the same types in several places, in a container, in a ship's cargo and fitted (fitted slots are excluded by the rule).
  const [s1, s1t] = cfg.places[1], [s2, s2t] = cfg.places[2];
  for (const [loc, locType, q] of [[home, homeType, 12], [s1, s1t, 8], [s2, s2t, 5]]) add(T.shieldExtL, q, loc, locType, 'Hangar');
  for (const [loc, locType, q] of [[home, homeType, 15_000], [s1, s1t, 9_000], [s2, s2t, 4_000]]) add(T.scourgeHam, q, loc, locType, 'Hangar');
  container(T.cont, s1, s1t, `${cfg.tag} Stockpile box`, [[T.shieldExtL, 20], [T.scourgeHam, 6_000], [T.nanite, 300]]);
  ship(T.drake, s1, s1t, `${cfg.tag} Drake - fitted modules`, { hi: [T.hamLauncher, T.hamLauncher, T.hamLauncher, T.hamLauncher], med: [T.shieldExtL, T.shieldExtL, T.shieldExtL, T.shieldExtL], lo: [T.dcu, T.bcs], rigs: 2, drones: [[T.hammer, 5]], cargo: [[T.shieldExtL, 2], [T.scourgeHam, 1_500], [T.nanite, 40]] });
  add(T.nanite, 700, home, homeType, 'Hangar'); add(T.nanite, 450, s2, s2t, 'Hangar');
  return { rows, named, inSpace };
}

const PILOTS = {
  90000101: {
    tag: 'PO', wallet: 1_284_551_320.45,
    places: [[JITA, 'station'], [AMARR, 'station'], [1035466617946, 'other'], [DODIXIE, 'station'], [1041233405551, 'other'], [FORBIDDEN_STRUCT, 'other']],
    stacks: [[T.trit, 20_000, 3_000_000], [T.pye, 5_000, 400_000], [T.mex, 1_000, 90_000], [T.iso, 500, 40_000], [T.noc, 100, 9_000], [T.meg, 10, 2_000], [T.plex, 1, 12], [T.injector, 1, 2], [T.nanite, 50, 3000]],
    extraStacks: 18, fill: 590,
  },
  90000102: {
    tag: 'AT', wallet: 48_221_000.12,
    places: [[AMARR, 'station'], [RENS, 'station'], [1028816000333, 'other'], [JITA, 'station']],
    stacks: [[T.veld, 100_000, 2_000_000], [T.scord, 50_000, 900_000], [T.plag, 20_000, 400_000], [T.cveld, 5_000, 90_000], [T.plex, 1, 3]],
    extraStacks: 6, fill: 90,
  },
};
const world = {};
for (const [id, cfg] of Object.entries(PILOTS)) {
  const pilot = Number(id);
  const a = buildAssets(pilot, cfg);
  // The pilots' own stuff in space is only named by the asset locations lookup.
  world[pilot] = { assets: a.rows, named: a.named, inSpace: new Set(a.inSpace), wallet: cfg.wallet, tag: cfg.tag };
}

// ---- business: journal (newest first), transactions, orders, jobs, contracts
const REF = [['player_trading', 30], ['market_transaction', 24], ['transaction_tax', 10], ['brokers_fee', 10], ['bounty_prizes', 6], ['contract_price', 5], ['market_escrow', 4], ['industry_job_tax', 3], ['insurance', 1], ['player_donation', 2], ['contract_reward', 2], ['agent_mission_reward', 2], ['corporation_account_withdrawal', 1]];
const pickRef = () => { let r = rnd() * REF.reduce((s, x) => s + x[1], 0); for (const [n, w] of REF) { if ((r -= w) < 0) return n; } return REF[0][0]; };
const COUNTER = [2112000001, 2112000002, 2112000003, 2112000004, 2112000005, 1000127, 98000001];
function buildBusiness(pilot, w) {
  const journal = []; let balance = w.wallet; let jid = 20_000_000_000 + (pilot - 90000100) * 1_000_000;
  const nJ = pilot === 90000101 ? 420 : 140;
  for (let i = 0; i < nJ; i++) {
    const ref = pickRef();
    const neg = ['market_escrow', 'brokers_fee', 'transaction_tax', 'industry_job_tax'].includes(ref) || ((ref === 'player_donation' || ref === 'contract_price' || ref === 'player_trading' || ref === 'market_transaction') && rnd() < 0.5);
    const mag = ref === 'bounty_prizes' ? between(200_000, 8_000_000) : ref === 'brokers_fee' || ref === 'transaction_tax' ? between(2_000, 900_000) : pilot === 90000101 ? between(50_000, 6_000_000) : between(50_000, 400_000);
    const amount = Math.round((neg ? -mag : mag) * 100) / 100;
    const row = {
      id: jid - i, date: iso(NOW - i * 47 * MIN - between(0, 40) * MIN / 2), ref_type: ref, amount, balance: Math.round(balance * 100) / 100,
      description: ref === 'market_transaction' ? `Market: ${typeName.get(pick([T.trit, T.pye, T.drake, T.shieldExtL, T.plex]))} ${amount >= 0 ? 'sold' : 'bought'}` : ref === 'bounty_prizes' ? 'Bounty prizes in Perimeter' : ref.replace(/_/g, ' '),
      first_party_id: pilot, second_party_id: pick(COUNTER), context_id_type: 'structure_id', context_id: 1035466617946,
      ...(ref === 'market_transaction' || ref === 'transaction_tax' ? { tax: Math.abs(Math.round(amount * 0.036)) } : {}),
    };
    if (ref === 'player_donation' || ref === 'player_trading') row.reason = pick(['thanks!', 'payment for haul', 'fuel', 'refund']);
    journal.push(row);
    balance -= amount; // going back in time
  }
  const tx = []; let tid = 5_900_000_000 + (pilot - 90000100) * 1_000_000;
  const nT = pilot === 90000101 ? 330 : 90;
  for (let i = 0; i < nT; i++) {
    const t = pick([T.trit, T.pye, T.mex, T.iso, T.drake, T.shieldExtL, T.plex, T.injector, T.hurricane, T.scourgeHam, T.nanite, T.cveld]);
    const unit = { [T.trit]: 4.8, [T.pye]: 9.6, [T.mex]: 68, [T.iso]: 71, [T.drake]: 31_500_000, [T.shieldExtL]: 285_000, [T.plex]: 4_950_000, [T.injector]: 810_000_000, [T.hurricane]: 51_200_000, [T.scourgeHam]: 118, [T.nanite]: 880, [T.cveld]: 22 }[t];
    const buy = rnd() < 0.45;
    tx.push({
      transaction_id: tid - i, date: iso(NOW - i * 71 * MIN), type_id: t, quantity: bandQty(t, ['Drake', 'Hurricane'].includes(typeName.get(t)) ? between(1, 3) : between(10, 90_000)), unit_price: Math.round(unit * (0.97 + rnd() * 0.06) * 100) / 100,
      client_id: pick(COUNTER.slice(0, 5)), location_id: pick([JITA, JITA, AMARR, 1035466617946]), is_buy: buy, is_personal: rnd() < 0.85, journal_ref_id: 20_000_000_000 + (pilot - 90000100) * 1_000_000 - i * 2,
    });
  }
  // An older tail of the journal and the transactions (to ~14 months back, a plausible year of history for the value-history lines).
  { const oldJ = pilot === 90000101 ? 300 : 120; let t = NOW - 15 * DAY; const first = journal.length;
    for (let i = 0; i < oldJ; i++) {
      t -= between2(24, 60) * HOUR * (pilot === 90000101 ? 1 : 3) + between2(0, 59) * MIN; if (t < NOW - 430 * DAY) break;
      const ref = pick2(['player_trading', 'market_transaction', 'bounty_prizes', 'contract_price', 'brokers_fee', 'transaction_tax', 'agent_mission_reward']);
      const neg = ['brokers_fee', 'transaction_tax'].includes(ref) || (ref !== 'bounty_prizes' && ref !== 'agent_mission_reward' && rnd2() < 0.5);
      const amount = Math.round((neg ? -1 : 1) * between2(50_000, pilot === 90000101 ? 6_000_000 : 400_000) * 100) / 100;
      journal.push({ id: jid - first - i, date: iso(t), ref_type: ref, amount, balance: Math.round(balance * 100) / 100, description: ref.replace(/_/g, ' '), first_party_id: pilot, second_party_id: pick2(COUNTER), context_id_type: 'structure_id', context_id: 1035466617946 });
      balance -= amount;
    }
    const oldT = pilot === 90000101 ? 200 : 50; let tt = NOW - 16 * DAY; const firstT = tx.length;
    for (let i = 0; i < oldT; i++) {
      tt -= between2(48, 84) * HOUR * (pilot === 90000101 ? 1 : 4); if (tt < NOW - 430 * DAY) break;
      const ty = pick2([T.trit, T.pye, T.mex, T.iso, T.drake, T.shieldExtL, T.plex, T.scourgeHam]);
      const unit = { [T.trit]: 4.8, [T.pye]: 9.6, [T.mex]: 68, [T.iso]: 71, [T.drake]: 31_500_000, [T.shieldExtL]: 285_000, [T.plex]: 4_950_000, [T.scourgeHam]: 118 }[ty];
      tx.push({ transaction_id: 5_900_000_000 + (pilot - 90000100) * 1_000_000 - firstT - i, date: iso(tt), type_id: ty, quantity: bandQty(ty, ty === T.drake ? between2(1, 3) : between2(10, 90_000)), unit_price: Math.round(unit * (0.8 + rnd2() * 0.4) * 100) / 100,
        client_id: pick2(COUNTER.slice(0, 5)), location_id: pick2([JITA, JITA, AMARR, 1035466617946]), is_buy: rnd2() < 0.45, is_personal: true, journal_ref_id: 20_000_000_000 + (pilot - 90000100) * 1_000_000 - 1000 - i });
    }
  }
  const orders = [];
  const nO = pilot === 90000101 ? 26 : 7;
  for (let i = 0; i < nO; i++) {
    const t = pick([T.trit, T.pye, T.shieldExtL, T.drake, T.plex, T.scourgeHam, T.hurricane, T.nanite, T.iso, T.mex]);
    const buy = rnd() < 0.4; const total = ({ [T.trit]: between(2_000_000, 40_000_000), [T.pye]: between(500_000, 9_000_000), [T.mex]: between(50_000, 900_000), [T.iso]: between(20_000, 400_000), [T.scourgeHam]: between(20_000, 400_000), [T.nanite]: between(500, 20_000), [T.shieldExtL]: between(5, 120), [T.drake]: between(2, 25), [T.hurricane]: between(2, 20), [T.plex]: between(5, 300) })[t]; const remain = between(Math.ceil(total / 4), total);
    const price = Math.round({ [T.trit]: 4.9, [T.pye]: 9.9, [T.shieldExtL]: 289_000, [T.drake]: 31_900_000, [T.plex]: 4_980_000, [T.scourgeHam]: 120, [T.hurricane]: 51_900_000, [T.nanite]: 890, [T.iso]: 72, [T.mex]: 69 }[t] * (buy ? 0.93 : 1.04) * 100) / 100;
    orders.push(inRegion({
      order_id: 6_100_000_000 + pilot % 1000 * 100_000 + i, type_id: t, region_id: pick([10000002, 10000002, 10000043, 10000032]), location_id: pick([JITA, JITA, AMARR, RENS, 1035466617946]),
      range: buy ? pick(['station', '5', 'region']) : 'region', price, volume_total: total, volume_remain: remain, issued: iso(NOW - between(1, 80) * HOUR), duration: pick([3, 7, 30, 90]),
      is_corporation: i % 9 === 4, ...(buy ? { is_buy_order: true, min_volume: 1, escrow: Math.round(price * remain * 100) / 100 } : {}),
    }));
    // Two orders that sat at the Perimeter structure (not a hub) move to the watchable stations, so every hub keeps its order count; no draw: the rest of the world does not move.
    if (pilot === 90000101 && (i === 2 || i === 11)) inRegion(Object.assign(orders[i], { location_id: i === 2 ? WATCH_FORGE : WATCH_DOMAIN }));
  }
  // Closed orders, ids disjoint from the open list (the open ones are 6.1e9 + pilot%1000*1e5 + i; these add 50000). 12 expired and 4 cancelled, plus 6 expired ones drawn
  // with an older base age; every one of the 22 closed inside the last 90 days (ESI's window), so the plugin's own history keeps none that ESI forgot.
  const history = [];
  for (let i = 0; i < 22; i++) {
    const state = i < 12 ? 'expired' : i < 16 ? 'cancelled' : 'expired'; const old = i >= 16;
    const ty = pick2([T.trit, T.pye, T.shieldExtL, T.drake, T.plex, T.scourgeHam, T.hurricane, T.nanite, T.iso, T.mex]);
    const buy = rnd2() < 0.4; const total = ({ [T.trit]: 5_000_000, [T.pye]: 900_000, [T.mex]: 80_000, [T.iso]: 40_000, [T.scourgeHam]: 90_000, [T.nanite]: 4_000, [T.shieldExtL]: 60, [T.drake]: 8, [T.hurricane]: 6, [T.plex]: 40 })[ty];
    const price = Math.round({ [T.trit]: 4.9, [T.pye]: 9.9, [T.shieldExtL]: 289_000, [T.drake]: 31_900_000, [T.plex]: 4_980_000, [T.scourgeHam]: 120, [T.hurricane]: 51_900_000, [T.nanite]: 890, [T.iso]: 72, [T.mex]: 69 }[ty] * (buy ? 0.93 : 1.04) * 100) / 100;
    const duration = pick2([3, 7, 30, 90]); const rawAge = old ? between2(100, 400) : between2(3, 88);
    // ESI returns the orders that closed in the last 90 days: an expired order closed 1 to 88 days ago (issued + duration), a cancelled one was issued 3 to 87 days ago.
    // A 30 or 90 day order can have been issued before the window and still have closed inside it.
    const age = state === 'cancelled' ? 3 + (rawAge % 85) : duration + 1 + (rawAge % 88);
    const issued = NOW - age * DAY - between2(0, 20) * HOUR;
    history.push(inRegion({
      order_id: 6_100_050_000 + pilot % 1000 * 100_000 + i, type_id: ty, region_id: pick2([10000002, 10000002, 10000043, 10000032]), location_id: pick2([JITA, JITA, AMARR, RENS, 1035466617946]),
      range: buy ? pick2(['station', '5', 'region']) : 'region', price, volume_total: total, volume_remain: state === 'cancelled' ? Math.ceil(total * (0.3 + rnd2() * 0.5)) : Math.floor(total * rnd2() * 0.4), issued: iso(issued), duration, state,
      is_corporation: i % 9 === 4, ...(buy ? { is_buy_order: true, min_volume: 1, escrow: 0 } : {}),
    }));
  }
  const jobs = [];
  const nJob = pilot === 90000101 ? 18 : 5; const statuses = ['active', 'active', 'active', 'ready', 'delivered', 'delivered', 'cancelled', 'paused'];
  for (let i = 0; i < nJob; i++) {
    const status = pick(statuses); const act = pick([1, 1, 1, 3, 4, 5, 8, 9]);
    // The draw stays, so the other values do not move (the jobs' times did, because duration is drawn before start); the product is then one of the two the blueprints make, so a blueprint always makes its own product.
    const drawn = pick([T.drake, T.hurricane, T.shieldExtL, T.hamLauncher, T.scourgeHam]); const prod = drawn === T.drake || drawn === T.shieldExtL ? T.drake : T.hurricane; const bp = prod === T.drake ? T.drakeBp : T.hurricaneBp;
    const dur = between(2, 30) * HOUR / 1000; let start = NOW - between(1, 40) * HOUR;
    // A job that is finished (ready, delivered, cancelled) ended in the past, one that runs ends in the future.
    if (['delivered', 'ready', 'cancelled'].includes(status)) start = Math.min(start, NOW - dur * 1000 - HOUR);
    else if (status === 'active') start = Math.max(start, NOW - dur * 1000 + HOUR);
    jobs.push({
      job_id: 7_300_000 + pilot % 1000 * 1000 + i, installer_id: pilot, facility_id: pick([60003760, 1035466617946]), station_id: pick([60003760, 1035466617946]), activity_id: act,
      blueprint_id: 1_100_000_000_000 + i, blueprint_type_id: bp, blueprint_location_id: pick([JITA, 1035466617946]), output_location_id: pick([JITA, 1035466617946]), runs: between(1, 20), status, duration: Math.round(dur),
      start_date: iso(start), end_date: iso(start + dur * 1000), cost: between(5_000, 4_500_000), licensed_runs: between(1, 300), probability: act === 8 ? 0.42 : undefined, product_type_id: prod,
      ...(status === 'delivered' ? { completed_date: iso(start + dur * 1000), completed_character_id: pilot, successful_runs: between(1, 10) } : {}),
      ...(status === 'paused' ? { pause_date: iso(NOW - HOUR) } : {}),
    });
    if (jobs[i].probability === undefined) delete jobs[i].probability;
  }
  const contracts = [];
  const nC = pilot === 90000101 ? 90 : 12;
  for (let i = 0; i < nC; i++) {
    const type = pick(['item_exchange', 'item_exchange', 'courier', 'courier', 'auction', 'unknown']); const status = pick(['outstanding', 'outstanding', 'in_progress', 'finished', 'finished', 'finished', 'expired', 'rejected', 'deleted', 'failed']);
    const issued = NOW - between(1, 28) * DAY - between(0, 20) * HOUR; const forCorp = i % 6 === 2; const mine = rnd() < 0.7;
    const c = {
      contract_id: 150_000_000 + pilot % 1000 * 10_000 + i, issuer_id: mine ? pilot : pick(COUNTER.slice(0, 5)), issuer_corporation_id: mine ? 98000001 : 98000002,
      assignee_id: pick([0, 0, pilot, 98000001]), acceptor_id: status === 'finished' || status === 'in_progress' ? pick(COUNTER.slice(0, 5)) : 0, for_corporation: forCorp,
      availability: pick(['public', 'personal', 'corporation']), status, type: type === 'unknown' ? 'item_exchange' : type, date_issued: iso(issued), date_expired: iso(issued + 14 * DAY),
      price: type === 'courier' ? 0 : between(1, 900) * 1_000_000 + between(0, 99) * 10_000, reward: type === 'courier' ? between(5, 80) * 1_000_000 : 0, volume: between(100, 800_000),
      start_location_id: pick([JITA, AMARR, DODIXIE, 1035466617946]), end_location_id: pick([JITA, AMARR, RENS]), title: i % 4 === 0 ? pick(['PLEX bulk', 'Fits for sale', 'Haul to Amarr', 'moving out', '']) : '',
    };
    if (type === 'courier') { c.collateral = between(100, 5000) * 1_000_000; c.days_to_complete = pick([3, 7, 14]); }
    if (type === 'auction') { c.buyout = between(1000, 8000) * 1_000_000; c.price = between(10, 900) * 1_000_000; }
    if (status === 'finished') { c.date_accepted = iso(issued + 2 * HOUR); c.date_completed = iso(issued + 9 * HOUR); }
    if (c.title === '') delete c.title;
    contracts.push(c);
  }
  // Contracts, fixed (appended, so the random ones above keep their ids): an outstanding item exchange and auction, a finished one, a courier, one for the
  // character's corporation, and two whose items answer 404 and 403.
  const base = 150_000_000 + pilot % 1000 * 10_000 + 900;
  const fixed = (n, o) => contracts.push({
    contract_id: base + n, issuer_id: pilot, issuer_corporation_id: 98000001, assignee_id: 0, acceptor_id: 0, for_corporation: false, availability: 'public', status: 'outstanding', type: 'item_exchange',
    date_issued: iso(NOW - (2 + n) * DAY), date_expired: iso(NOW + (12 - n) * DAY), price: (20 + n) * 1_000_000, reward: 0, volume: 12_000 + n * 1000, start_location_id: JITA, end_location_id: JITA, ...o });
  fixed(1, { title: 'M2 exchange outstanding' });
  fixed(2, { type: 'auction', price: 15_000_000, buyout: 90_000_000, title: 'M2 auction outstanding' });
  fixed(3, { status: 'finished', acceptor_id: COUNTER[1], date_accepted: iso(NOW - 6 * DAY), date_completed: iso(NOW - 6 * DAY + 3 * HOUR), title: 'M2 exchange finished' });
  fixed(4, { type: 'courier', price: 0, reward: 25_000_000, collateral: 400_000_000, days_to_complete: 7, end_location_id: AMARR, title: 'M2 courier outstanding' });
  fixed(5, { for_corporation: true, assignee_id: 98000001, availability: 'corporation', title: 'M2 for corporation' });
  fixed(6, { title: 'M2 items 404' });
  fixed(7, { title: 'M2 items 403' });
  w.items404 = new Set([base + 6]); w.items403 = new Set([base + 7]);
  // Items of every item exchange, auction and courier contract, from the second generator seeded by the contract id (so they do not depend on the list order).
  const itemsOf = new Map();
  for (const c of contracts) {
    if (w.items404.has(c.contract_id) || w.items403.has(c.contract_id)) continue;
    let sd = (c.contract_id * 2654435761) >>> 0; const r = () => { sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0; return sd / 4294967296; };
    const cand = [T.trit, T.pye, T.shieldExtL, T.drake, T.plex, T.scourgeHam, T.nanite, T.veld, T.hamLauncher, T.injector];
    const rows = []; let rec = 1;
    const nInc = c.type === 'courier' ? 1 : 1 + Math.floor(r() * 4);
    for (let k = 0; k < nInc; k++) {
      const ty = cand[Math.floor(r() * cand.length)]; const ship = ty === T.drake || ty === T.injector;
      rows.push({ record_id: rec++, type_id: ty, quantity: ship ? 1 : bandQty(ty, 1 + Math.floor(r() * 50_000)), is_included: true, is_singleton: ship });
    }
    if (c.type === 'item_exchange' && r() < 0.5) { const ty = cand[Math.floor(r() * 3)]; rows.push({ record_id: rec++, type_id: ty, quantity: bandQty(ty, 1 + Math.floor(r() * 500)), is_included: false, is_singleton: false }); }
    if (c.contract_id === base + 1) { rows.push({ record_id: rec++, type_id: T.hurricaneBp, quantity: 1, raw_quantity: -2, is_included: true, is_singleton: true }); rows.push({ record_id: rec++, type_id: T.plex, quantity: 10, is_included: false, is_singleton: false }); }
    itemsOf.set(c.contract_id, rows);
  }
  return { journal, tx, orders, history, jobs, contracts, items: itemsOf };
}
for (const [id, w] of Object.entries(world)) Object.assign(w, buildBusiness(Number(id), w));

// ---- two synthetic corporations (every id and name here is invented; none belongs to a real corporation)
const CORP_A = 9_990_000_001, CORP_B = 9_990_000_002;
const OFFICE_A1 = 9_990_000_000_901, OFFICE_A2 = 9_990_000_000_902; // office items of Alpha (Alpha has one office in Jita and one in the Perimeter structure)
NAMES.set(CORP_A, ['corporation', 'Testcorp Alpha']); NAMES.set(CORP_B, ['corporation', 'Testcorp Beta']);
const CORP_ROLES = { assets: ['Director'], divisions: ['Director'], orders: ['Accountant', 'Trader'], jobs: ['Factory_Manager'], wallets: ['Accountant', 'Junior_Accountant'] };
const rolesAllow = (roles, what) => roles.includes('Director') || CORP_ROLES[what].some(r => roles.includes(r));
const DEFAULT_ACCOUNTS = { 90000101: { corporationId: CORP_A, roles: ['Director', 'Accountant'] }, 90000102: { corporationId: CORP_B, roles: [] } };
const accounts = new Map(Object.entries(DEFAULT_ACCOUNTS).map(([k, v]) => [Number(k), { ...v }]));
function buildCorpA() {
  const rows = []; const names = new Map(); let next = 2_000_000_000_000;
  const add = (type, qty, loc, locType, flag, o = {}) => { const r = { item_id: next++, type_id: type, quantity: qty, location_id: loc, location_type: locType, location_flag: flag, is_singleton: !!o.single }; rows.push(r); return r; };
  const office = (id, place, placeType) => { rows.push({ item_id: id, type_id: 27, quantity: 1, location_id: place, location_type: placeType, location_flag: 'OfficeFolder', is_singleton: true }); return id; };
  const o1 = office(OFFICE_A1, JITA, 'station'), o2 = office(OFFICE_A2, 1035466617946, 'other');
  const inOffice = (o, div, type, qty, single = false) => add(type, qty, o, 'item', `CorpSAG${div}`, { single });
  // Jita office: minerals, ammo and modules in divisions 1, 2, 3 and 5; a container with ore in division 2
  inOffice(o1, 1, T.trit, 8_400_000); inOffice(o1, 1, T.pye, 1_250_000); inOffice(o1, 1, T.mex, 220_000); inOffice(o1, 1, T.iso, 90_000);
  inOffice(o1, 2, T.scourgeHam, 40_000); inOffice(o1, 2, T.mjolnirHam, 25_000); inOffice(o1, 2, T.nanite, 2_400);
  const box = inOffice(o1, 2, T.cont, 1, true); names.set(box.item_id, 'Alpha spare parts');
  add(T.veld, 600_000, box.item_id, 'item', 'Unlocked'); add(T.scord, 210_000, box.item_id, 'item', 'Unlocked'); add(T.plag, 95_000, box.item_id, 'item', 'Unlocked');
  inOffice(o1, 3, T.shieldExtL, 14); inOffice(o1, 3, T.hamLauncher, 22); inOffice(o1, 3, T.dcu, 9); inOffice(o1, 3, T.bcs, 6);
  inOffice(o1, 5, T.plex, 140); inOffice(o1, 5, T.injector, 3);
  // Perimeter office: fuel in division 1, a ship in division 4, blueprints in division 6
  inOffice(o2, 1, T.fuelN, 300_000); inOffice(o2, 1, T.fuelO, 280_000); inOffice(o2, 1, T.heavyWater, 150_000);
  inOffice(o2, 4, T.drake, 1, true); inOffice(o2, 4, T.caracal, 1, true); inOffice(o2, 4, T.orca, 1, true);
  inOffice(o2, 6, T.drakeBp, 1, true); inOffice(o2, 6, T.hurricaneBp, 1, true);
  // a ship in space, a delivery and a container outside any office
  add(T.rifter, 1, 30000142, 'solar_system', 'AutoFit', { single: true });
  const mtu = add(T.mtu, 1, 30000142, 'solar_system', 'Unlocked', { single: true });
  for (let i = 0; i < 60; i++) inOffice(i % 2 ? o1 : o2, 1 + (i % 7), pick2([T.ab, T.scram, T.wd, T.istab, T.nanoII, T.capRech, T.hullRep, T.cargoScan, T.salvager]), between2(1, 12));
  return { rows, names, inSpace: new Set([mtu.item_id]) };
}
const CORP_WORLD = {
  [CORP_A]: {
    ...buildCorpA(),
    divisions: { hangar: ['Main hangar', 'Ammo', '', 'Ships', 'Loot', 'Blueprints', 'Reserve'].map((name, i) => ({ division: i + 1, ...(name === '' ? {} : { name }) })),
      wallet: ['Master wallet', 'Haulage', 'Production', 'Market', 'Payroll', '', 'Reserve'].map((name, i) => ({ division: i + 1, ...(name === '' ? {} : { name }) })) },
    wallets: [[1, 4_820_550_000.5], [2, 215_300_000], [3, 96_700_250.25], [4, 1_940_000_000], [5, 38_250_000], [6, 1_250_000], [7, 560_000_000]].map(([division, balance]) => ({ division, balance })),
    orders: Array.from({ length: 9 }, (_, i) => {
      const t = [T.trit, T.pye, T.shieldExtL, T.drake, T.plex, T.scourgeHam, T.nanite, T.iso, T.mex][i]; const buy = i % 4 === 3; const total = [9_000_000, 800_000, 80, 12, 150, 300_000, 9000, 120_000, 250_000][i];
      const price = { [T.trit]: 4.9, [T.pye]: 9.9, [T.shieldExtL]: 289_000, [T.drake]: 31_900_000, [T.plex]: 4_980_000, [T.scourgeHam]: 120, [T.nanite]: 890, [T.iso]: 72, [T.mex]: 69 }[t] * (buy ? 0.93 : 1.04);
      const remain = Math.max(1, Math.floor(total * (0.35 + (i % 5) * 0.12)));
      return inRegion({ order_id: 6_300_000_000 + i, type_id: t, region_id: 10000002, location_id: [JITA, JITA, AMARR, 1035466617946][i % 4], range: buy ? 'station' : 'region', price: Math.round(price * 100) / 100,
        volume_total: total, volume_remain: remain, issued: iso(NOW - (3 + i * 7) * HOUR), duration: [30, 90][i % 2], is_corporation: true, issued_by: 90000101, wallet_division: 1 + (i % 4),
        ...(buy ? { is_buy_order: true, min_volume: 1, escrow: Math.round(price * remain * 100) / 100 } : {}) });
    }),
    jobs: Array.from({ length: 6 }, (_, i) => {
      const status = ['active', 'active', 'active', 'ready', 'delivered', 'cancelled'][i]; const dur = (6 + i * 5) * 3600; const prod = i % 2 ? T.hurricane : T.drake;
      let start = NOW - (2 + i * 3) * HOUR; if (['delivered', 'ready', 'cancelled'].includes(status)) start = Math.min(start, NOW - dur * 1000 - HOUR); else start = Math.max(start, NOW - dur * 1000 + HOUR);
      return { job_id: 7_900_000 + i, installer_id: 90000101, facility_id: [JITA, 1035466617946][i % 2], location_id: [JITA, 1035466617946][i % 2], activity_id: [1, 1, 3, 4, 1, 1][i], blueprint_id: 2_100_000_000_000 + i,
        blueprint_type_id: prod === T.drake ? T.drakeBp : T.hurricaneBp, blueprint_location_id: [JITA, 1035466617946][i % 2], output_location_id: [JITA, 1035466617946][i % 2], runs: 2 + i * 3, status, duration: dur,
        start_date: iso(start), end_date: iso(start + dur * 1000), cost: 150_000 + i * 380_000, licensed_runs: 100, product_type_id: prod,
        ...(status === 'delivered' ? { completed_date: iso(start + dur * 1000), completed_character_id: 90000101, successful_runs: 4 } : {}) };
    }),
  },
  [CORP_B]: { rows: [], names: new Map(), inSpace: new Set(), divisions: { hangar: [], wallet: [] }, wallets: [], orders: [], jobs: [] },
};
const corpWorld = (id) => CORP_WORLD[id];
// A corporation route: the pilot is a member of the corporation and holds a role the route allows (ESI answers 403 for either), else the world's list.
const CORP_FORBID = new Set();

// ---- prices
const PRICE = { [T.trit]: 4.8, [T.pye]: 9.6, [T.mex]: 68, [T.iso]: 71, [T.noc]: 880, [T.zyd]: 1450, [T.meg]: 2300, [T.morph]: 12000, [T.veld]: 14.2, [T.scord]: 7.4, [T.plag]: 33, [T.cveld]: 22,
  [T.rifter]: 520_000, [T.drake]: 31_500_000, [T.hurricane]: 51_200_000, [T.raven]: 230_000_000, [T.caracal]: 11_400_000, [T.orca]: 760_000_000, [T.tengu]: 295_000_000, [T.stratios]: 270_000_000,
  [T.plex]: 4_950_000, [T.injector]: 810_000_000, [T.nanite]: 880, [T.ozone]: 98, [T.heliumIso]: 190, [T.nitrogenIso]: 255, [T.heavyWater]: 83, [T.fuelN]: 640, [T.fuelO]: 590, [T.superc]: 14_900,
  [T.shieldExtL]: 285_000, [T.shieldExtM]: 61_000, [T.ab]: 22_000, [T.scram]: 61_000, [T.hamLauncher]: 410_000, [T.dcu]: 81_000, [T.bcs]: 2_100_000, [T.hammer]: 21_000, [T.hobgoblin]: 3_400,
  [T.scourgeHam]: 118, [T.mjolnirHam]: 96, [T.coreProbe]: 3_900_000, [T.cdfe]: 780_000, [T.nanoII]: 83_000, [T.istab]: 41_000, [T.wd]: 52_000, [T.capRech]: 33_000, [T.hullRep]: 640_000,
  [T.cargoScan]: 5_400, [T.cyno]: 5_200_000, [T.ancShield]: 3_900_000, [T.carbLead]: 12, [T.howitzer]: 1_150_000, [T.tenguNode]: 22_000_000, [T.siphon]: 120_000, [T.salvager]: 4_900,
  [T.cont]: 6_800, [T.contM]: 4_100, [T.secure]: 3_000_000, [T.statCont]: 110_000, [T.mtu]: 2_700_000 }; // no price for the blueprints (an unpriced item), the Warrior line, anything else
const pricesBody = () => Object.entries(PRICE).map(([t, p]) => ({ type_id: Number(t), adjusted_price: Math.round(p * 0.97 * 100) / 100, ...(Number(t) % 7 === 0 ? {} : { average_price: p }) }));

// ---- http
let ctl = { expiresIn: null, identityExpiresIn: null, delays: [], fail: null, dead: new Set() };
const stats = {};
const pages = (arr, size, n) => ({ body: arr.slice((n - 1) * size, n * size), pages: Math.max(1, Math.ceil(arr.length / size)) });
const bodyOf = (req) => new Promise(r => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => r(Buffer.concat(c).toString('utf8'))); });
const REAL_AGE = [[/\/orders\/history$/, 3600], [/\/contracts\/\d+\/items$/, 3600], [/\/assets$/, 3600], [/\/wallet\/journal$/, 3600], [/\/wallet\/transactions$/, 3600], [/\/wallet$/, 120], [/\/orders$/, 1200], [/\/industry\/jobs$/, 300], [/\/contracts$/, 300]];
const CORP_AGE = [[/^\/characters\/\d+$/, 86400], [/\/roles$/, 3600], [/\/assets$/, 3600], [/\/assets\/(names|locations)$/, 3600], [/\/divisions$/, 3600], [/\/wallets$/, 300], [/\/orders$/, 1200], [/\/industry\/jobs$/, 300]];
const ageOf = (path) => {
  if (/^\/markets\/(\d+\/orders|structures\/\d+)$/.test(path)) return 300; // the region book: measured 300 s
  if (/^\/characters\/\d+(\/roles)?$/.test(path) && ctl.identityExpiresIn !== null) return ctl.identityExpiresIn;
  if (/^\/corporations\/\d+\//.test(path) || /^\/characters\/\d+$/.test(path) || /^\/characters\/\d+\/roles$/.test(path)) { if (ctl.expiresIn !== null) return ctl.expiresIn; return (CORP_AGE.find(([re]) => re.test(path)) ?? [0, 300])[1]; }
  const m = /^\/characters\/\d+\/(.*)$/.exec(path); if (!m) return 3600; if (ctl.expiresIn !== null) return ctl.expiresIn; return (REAL_AGE.find(([re]) => re.test(path)) ?? [0, 300])[1];
};
const send = (req, res, status, body, extra = {}) => {
  const text = JSON.stringify(body); const etag = `"${createHash('sha1').update(text).digest('hex').slice(0, 20)}"`;
  const h = { 'Content-Type': 'application/json', Date: new Date().toUTCString(), Expires: new Date(Date.now() + ageOf(req.url ? new URL(req.url, 'http://x').pathname.replace(/\/+$/, '') : '') * 1000).toUTCString(), 'Last-Modified': new Date(NOW).toUTCString(), ETag: etag, 'Cache-Control': 'public', ...extra };
  if (status === 200 && req.headers['if-none-match'] === etag) { res.writeHead(304, h); res.end(); return; }
  if (status >= 400) { delete h.ETag; delete h['Last-Modified']; }
  res.writeHead(status, h); res.end(text);
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x'); const p = url.pathname.replace(/\/+$/, '') || '/';
  const q = url.searchParams;
  if (p === '/__control' && req.method === 'POST') {
    let c; try { c = JSON.parse(await bodyOf(req)); } catch { res.writeHead(400).end(); return; }
    if ('delay' in c) ctl.delays = c.delay === null ? [] : [].concat(c.delay);
    if ('fail' in c) ctl.fail = c.fail === null ? null : { ...c.fail, left: c.fail.times ?? Infinity };
    if ('expiresIn' in c) ctl.expiresIn = typeof c.expiresIn === 'number' ? c.expiresIn : null;
    if ('identityExpiresIn' in c) ctl.identityExpiresIn = typeof c.identityExpiresIn === 'number' ? c.identityExpiresIn : null;
    if ('tokenDead' in c) ctl.dead = new Set(c.tokenDead ?? []);
    if ('accounts' in c) for (const [k, v] of Object.entries(c.accounts ?? {})) { if (v === null) accounts.set(Number(k), { ...DEFAULT_ACCOUNTS[k] }); else accounts.set(Number(k), { ...(accounts.get(Number(k)) ?? {}), ...v }); }
    if ('corpForbid' in c) { CORP_FORBID.clear(); for (const id of c.corpForbid ?? []) CORP_FORBID.add(Number(id)); }
    res.writeHead(204).end(); return;
  }
  if (p === '/__stats') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(stats)); return; }
  if (p === '/__world') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(Object.fromEntries(Object.entries(world).map(([k, w]) => [k, { assets: w.assets.length, journal: w.journal.length, tx: w.tx.length, orders: w.orders.length, history: w.history.length, items: [...w.items.values()].reduce((n, x) => n + x.length, 0), jobs: w.jobs.length, contracts: w.contracts.length, wallet: w.wallet }])))); return; }
  const key = `${req.method} ${p}${q.get('page') ? '?page=' + q.get('page') : ''}`; stats[key] = (stats[key] ?? 0) + 1;
  const raw = req.method === 'POST' ? await bodyOf(req) : '';
  for (const d of ctl.delays) if (new RegExp(d.match).test(p)) await sleep(d.ms);
  if (ctl.fail && new RegExp(ctl.fail.match).test(p) && ctl.fail.left > 0) { ctl.fail.left--; return send(req, res, ctl.fail.status, { error: 'forced failure' }); }
  const cp = /^\/characters\/(\d+)$/.exec(p);
  if (cp && req.method === 'GET') {
    const id = Number(cp[1]), w = world[id], acc = accounts.get(id);
    if (!w || !acc) return send(req, res, 404, { error: 'Character not found' });
    return send(req, res, 200, { name: id === 90000101 ? 'Pilot One' : 'Ąśka Test', corporation_id: acc.corporationId, birthday: '2019-01-01T00:00:00Z', bloodline_id: 1, race_id: 1, gender: 'male', security_status: 0 });
  }
  const m = /^\/characters\/(\d+)\/(.*)$/.exec(p);
  if (m) {
    const id = Number(m[1]), w = world[id];
    if (ctl.dead.has(id)) return send(req, res, 401, { error: 'token is expired' });
    if (!w) return send(req, res, 404, { error: 'Character not found' });
    const rest = m[2];
    const pageN = Math.max(1, Number(q.get('page') ?? 1));
    if (rest === 'roles' && req.method === 'GET') return send(req, res, 200, { roles: accounts.get(id)?.roles ?? [] });
    if (rest === 'assets' && req.method === 'GET') { const r = pages(w.assets, ASSET_PAGE, pageN); return send(req, res, 200, r.body, { 'X-Pages': String(r.pages) }); }
    if (rest === 'assets/names' && req.method === 'POST') { const ids = JSON.parse(raw); return send(req, res, 200, ids.filter(i => w.named.has(i)).map(i => ({ item_id: i, name: w.named.get(i) }))); }
    if (rest === 'assets/locations' && req.method === 'POST') { const ids = JSON.parse(raw); return send(req, res, 200, ids.filter(i => w.inSpace.has(i)).map(i => ({ item_id: i, position: { x: 1.5e11, y: -2.2e10, z: 3.1e11 } }))); }
    if (rest === 'wallet') return send(req, res, 200, w.wallet);
    if (rest === 'wallet/journal') { const r = pages(w.journal, JOURNAL_PAGE, pageN); return send(req, res, 200, r.body, { 'X-Pages': String(r.pages) }); }
    if (rest === 'wallet/transactions') { const from = q.get('from_id'); const list = from ? w.tx.filter(t => t.transaction_id < Number(from)) : w.tx; return send(req, res, 200, list.slice(0, 150)); }
    if (rest === 'orders/history') { const r = pages(w.history, HISTORY_PAGE, pageN); return send(req, res, 200, r.body, { 'X-Pages': String(r.pages) }); }
    const ci = /^contracts\/(\d+)\/items$/.exec(rest);
    if (ci && req.method === 'GET') {
      const cid = Number(ci[1]);
      if (w.items403.has(cid)) return send(req, res, 403, { error: 'Forbidden' });
      if (w.items404.has(cid) || !w.items.has(cid)) return send(req, res, 404, { error: 'Contract not found' });
      return send(req, res, 200, w.items.get(cid));
    }
    if (rest === 'orders') return send(req, res, 200, w.orders);
    if (rest === 'industry/jobs') return send(req, res, 200, q.get('include_completed') === 'true' ? w.jobs : w.jobs.filter(j => j.status === 'active' || j.status === 'paused' || j.status === 'ready'));
    if (rest === 'contracts') { const r = pages(w.contracts, CONTRACT_PAGE, pageN); return send(req, res, 200, r.body, { 'X-Pages': String(r.pages) }); }
    return send(req, res, 404, { error: 'not found' });
  }
  const cm = /^\/corporations\/(\d+)\/(.*)$/.exec(p);
  if (cm) {
    // The fake cannot tell which pilot's token calls (the broker holds the tokens), so a corporation route answers 403 when no member of the corporation holds a role the route allows
    // (or the corporation is in corpForbid), and 200 otherwise. A corporation with no member answers 403 too, like ESI for a caller outside it.
    const cid = Number(cm[1]), cw = corpWorld(cid), rest = cm[2];
    const what = { assets: 'assets', divisions: 'divisions', wallets: 'wallets', orders: 'orders', 'industry/jobs': 'jobs', 'assets/names': 'assets', 'assets/locations': 'assets' }[rest];
    if (!cw || !what) return send(req, res, 404, { error: 'not found' });
    const members = [...accounts.entries()].filter(([, a]) => a.corporationId === cid);
    if (CORP_FORBID.has(cid) || !members.some(([, a]) => rolesAllow(a.roles, what))) return send(req, res, 403, { error: 'Character does not have required role(s)' });
    const pageN = Math.max(1, Number(q.get('page') ?? 1));
    if (rest === 'assets' && req.method === 'GET') { const r = pages(cw.rows, ASSET_PAGE, pageN); return send(req, res, 200, r.body, { 'X-Pages': String(r.pages) }); }
    if (rest === 'assets/names' && req.method === 'POST') { const ids = JSON.parse(raw); return send(req, res, 200, ids.filter(i => cw.names.has(i)).map(i => ({ item_id: i, name: cw.names.get(i) }))); }
    if (rest === 'assets/locations' && req.method === 'POST') { const ids = JSON.parse(raw); return send(req, res, 200, ids.filter(i => cw.inSpace.has(i)).map(i => ({ item_id: i, position: { x: 1.5e11, y: -2.2e10, z: 3.1e11 } }))); }
    if (rest === 'divisions') return send(req, res, 200, cw.divisions);
    if (rest === 'wallets') return send(req, res, 200, cw.wallets);
    if (rest === 'orders') { const r = pages(cw.orders, 50, pageN); return send(req, res, 200, r.body, { 'X-Pages': String(r.pages) }); }
    if (rest === 'industry/jobs') { const all = q.get('include_completed') === 'true' ? cw.jobs : cw.jobs.filter(j => j.status === 'active' || j.status === 'paused' || j.status === 'ready'); const r = pages(all, 50, pageN); return send(req, res, 200, r.body, { 'X-Pages': String(r.pages) }); }
    return send(req, res, 404, { error: 'not found' });
  }
  const s = /^\/universe\/structures\/(\d+)$/.exec(p);
  if (s) {
    const id = Number(s[1]);
    if (id === FORBIDDEN_STRUCT) return send(req, res, 403, { error: 'Forbidden' });
    return STRUCTS[id] ? send(req, res, 200, STRUCTS[id]) : send(req, res, 404, { error: 'Structure not found' });
  }
  // The public region book (ESI's route; the broker's table appends order_type=all): `type_id` required, `page`, `order_type=all` accepted; 400 only without type_id. The book is the pilots' open orders of that (region, type) plus
  // one other seller and one other buyer at each of those places, and a region-range buy order at another place of the region (it must not count at the others). 5 orders a page.
  const rb = /^\/markets\/(\d+)\/orders$/.exec(p);
  if (rb) {
    const region = Number(rb[1]), typeId = Number(q.get('type_id'));
    if (!Number.isInteger(typeId) || typeId < 1 || (q.has('order_type') && q.get('order_type') !== 'all')) return send(req, res, 400, { error: 'bad_params' });
    const pageN = Math.max(1, Number(q.get('page') ?? 1));
    const mine = Object.values(world).flatMap(w => w.orders).filter(o => o.region_id === region && o.type_id === typeId);
    const book = []; let id = 7_000_000_000 + typeId * 100;
    const row = (o) => ({ order_id: o.order_id ?? id++, type_id: typeId, location_id: o.location_id, price: o.price, is_buy_order: o.is_buy_order === true, system_id: SYSTEM_OF[o.location_id], volume_remain: o.volume_remain ?? 10, volume_total: o.volume_total ?? 10, range: o.range ?? 'station', issued: iso(NOW - 2 * HOUR), duration: 90, min_volume: 1 });
    for (const o of mine) { book.push(row(o)); book.push(row({ location_id: o.location_id, price: Math.round(o.price * (o.is_buy_order ? 1.01 : 0.99) * 100) / 100, is_buy_order: o.is_buy_order === true })); }
    const places = [...new Set(mine.map(o => o.location_id))];
    if (places.length > 1) book.push(row({ location_id: places[1], price: Math.round(mine[0].price * 3 * 100) / 100, is_buy_order: true, range: 'region' }));
    const r = pages(book, 5, pageN);
    if (pageN > r.pages) return send(req, res, 404, { error: 'Requested page does not exist!' }, { 'X-Pages': String(r.pages) });
    return send(req, res, 200, r.body, { 'X-Pages': String(r.pages) });
  }
  // A structure market (ESI's route, scope structure_markets, docking access): `page` only (no `type_id`: one read set per structure, whatever the types). The book is the pilots' open orders AT that structure plus one other seller
  // and one other buyer for each of them, paged by 5. A structure no pilot has an order at answers 404; the structure the pilots may not dock at (FORBIDDEN_STRUCT) answers 403, like its /universe/structures lookup.
  const sb = /^\/markets\/structures\/(\d+)$/.exec(p);
  if (sb) {
    const sid = Number(sb[1]);
    if ([...q.keys()].some(k => k !== 'page')) return send(req, res, 400, { error: 'bad_params' });
    if (sid === FORBIDDEN_STRUCT) return send(req, res, 403, { error: 'Forbidden' });
    const pageN = Math.max(1, Number(q.get('page') ?? 1));
    const mine = Object.values(world).flatMap(w => w.orders).filter(o => o.location_id === sid);
    if (mine.length === 0) return send(req, res, 404, { error: 'Structure not found' });
    const book = []; let id = 8_000_000_000 + (sid % 1_000_000) * 100;
    const row = (o) => ({ order_id: o.order_id ?? id++, type_id: o.type_id, location_id: sid, price: o.price, is_buy_order: o.is_buy_order === true, system_id: SYSTEM_OF[sid], volume_remain: o.volume_remain ?? 10, volume_total: o.volume_total ?? 10, range: o.range ?? 'station', issued: iso(NOW - 2 * HOUR), duration: 90, min_volume: 1 });
    for (const o of mine) { book.push(row(o)); book.push(row({ type_id: o.type_id, price: Math.round(o.price * (o.is_buy_order ? 1.01 : 0.99) * 100) / 100, is_buy_order: o.is_buy_order === true })); }
    const r = pages(book, 5, pageN);
    if (pageN > r.pages) return send(req, res, 404, { error: 'Requested page does not exist!' }, { 'X-Pages': String(r.pages) });
    return send(req, res, 200, r.body, { 'X-Pages': String(r.pages) });
  }
  if (p === '/markets/prices') return send(req, res, 200, pricesBody());
  if (p === '/universe/names' && req.method === 'POST') {
    const ids = JSON.parse(raw); const out = [];
    for (const i of ids) { const n = NAMES.get(i); if (!n) return send(req, res, 404, { error: 'Invalid IDs in the request' }); out.push({ id: i, category: n[0], name: n[1] }); }
    return send(req, res, 200, out);
  }
  if (p === '/status') return send(req, res, 200, { players: 23456, server_version: '3000000', start_time: iso(NOW - 3 * HOUR) });
  send(req, res, 404, { error: 'not found' });
}).listen(Number(opt('port', 0)), '127.0.0.1', function () { console.log(`FAKE_ASSETS_ESI_READY ${this.address().port}`); });
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => process.exit(0));
