// Fixture type table of the fake engine (development builds only). About 100 hulls, subsystems, modules, rigs, charges, drones and
// implants with English names. Every number is invented for tests: the type ids, resource costs and stats are NOT the game's.
import type { SlotGroup } from './types.js';

export interface HullAttrs {
  cls: string; high: number; mid: number; low: number; rig: number; turrets: number; launchers: number;
  cpu: number; pg: number; calibration: number; droneBay: number; droneBandwidth: number; rigSize: number;
  hp: number; speed: number; capacitor: number; lockRange: number;
}
export interface SubAttrs { high?: number; mid?: number; low?: number; turrets?: number; launchers?: number; cpu?: number; pg?: number }

export interface FakeType {
  typeId: number; name: string; group: string; category: 'Ship' | 'Module' | 'Charge' | 'Drone' | 'Subsystem' | 'Implant' | 'Commodity' | 'Skill';
  slot: SlotGroup | null; hardpoint: 'turret' | 'launcher' | null; rigSize: number | null;
  chargeGroups: string[];            // module: the charge groups it accepts (empty: no charge data, never checked)
  chargeSize: number | null;         // module: size it takes; charge: its size (compared only when both are set)
  metaTier: number;                  // 1 tech I, 2 tech II, 3 faction, 4 officer
  cpu: number; pg: number; calibration?: number; canOverheat: boolean;
  volley?: number;                   // weapon: base volley; charge: added damage; drone: damage per second
  range?: number; cap?: number;      // module: optimal range, capacitor use per second
  hp?: number; speedBonus?: number;  // module: hit points added, fractional speed bonus
  volume?: number; bandwidth?: number;   // drone
  hull?: HullAttrs; sub?: SubAttrs;
  race?: string;                     // ship: the SDE race name (Amarr, Caldari, Gallente, Minmatar)
  alphaLegal?: boolean;
  implantSlot?: number;              // implant: 1 to 10 (SDE attribute 331)
  needs?: Array<[skillTypeId: number, level: number]>;   // the type's own skill requirements (a skill: its prerequisites); the closure is walked by skillClosure
}

const types: FakeType[] = [];
let next = 100000;
function add(partial: Partial<FakeType> & Pick<FakeType, 'name' | 'group' | 'category'>, id?: number): FakeType {
  const t: FakeType = {
    typeId: id ?? next++, slot: null, hardpoint: null, rigSize: null, chargeGroups: [], chargeSize: null, metaTier: 1,
    cpu: 0, pg: 0, canOverheat: false, ...partial,
  };
  types.push(t);
  return t;
}

// name, id, class, hi, mid, low, rig, turrets, launchers, cpu, pg, calibration, droneBay, droneBandwidth, rigSize, hp, speed, capacitor
type HullRow = [string, number, string, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number];
const hullRows: HullRow[] = [
  ['Rifter', 587, 'Frigate', 4, 3, 3, 3, 3, 2, 200, 45, 400, 0, 0, 1, 1200, 365, 350],
  ['Slasher', 585, 'Frigate', 3, 3, 2, 3, 3, 0, 185, 40, 400, 0, 0, 1, 1000, 380, 330],
  ['Merlin', 603, 'Frigate', 4, 3, 3, 3, 3, 0, 190, 42, 400, 0, 0, 1, 1250, 330, 340],
  ['Punisher', 597, 'Frigate', 4, 2, 3, 3, 3, 0, 180, 44, 400, 0, 0, 1, 1500, 310, 360],
  ['Incursus', 594, 'Frigate', 4, 3, 3, 3, 3, 0, 190, 41, 400, 5, 5, 1, 1300, 340, 320],
  ['Kestrel', 602, 'Frigate', 4, 4, 2, 3, 0, 4, 195, 38, 400, 0, 0, 1, 1100, 350, 345],
  ['Condor', 583, 'Frigate', 3, 3, 2, 3, 3, 0, 170, 36, 400, 0, 0, 1, 900, 400, 300],
  ['Hawk', 11379, 'Assault Frigate', 4, 4, 3, 3, 0, 4, 280, 80, 400, 0, 0, 1, 1700, 330, 400],
  ['Caracal', 621, 'Cruiser', 5, 4, 4, 3, 0, 5, 410, 1050, 400, 0, 0, 2, 3000, 250, 1000],
  ['Stabber', 622, 'Cruiser', 5, 4, 4, 3, 4, 3, 400, 1000, 400, 0, 0, 2, 2900, 280, 1000],
  ['Thorax', 627, 'Cruiser', 5, 4, 4, 3, 5, 0, 420, 1100, 400, 50, 50, 2, 3300, 220, 1050],
  ['Vexor', 626, 'Cruiser', 5, 4, 4, 3, 4, 0, 430, 1150, 400, 75, 25, 2, 3200, 230, 1100],
  ['Maller', 624, 'Cruiser', 5, 4, 5, 3, 5, 0, 390, 1080, 400, 0, 0, 2, 3500, 210, 1100],
  ['Drake', 24698, 'Battlecruiser', 6, 5, 4, 3, 0, 6, 450, 1200, 400, 0, 0, 2, 5000, 190, 1500],
  ['Hurricane', 24702, 'Battlecruiser', 7, 4, 5, 3, 6, 3, 470, 1900, 400, 0, 0, 2, 4800, 200, 1500],
  ['Ferox', 16227, 'Battlecruiser', 7, 5, 4, 3, 5, 0, 460, 1500, 400, 0, 0, 2, 4600, 195, 1450],
  ['Rokh', 24688, 'Battleship', 8, 6, 6, 3, 8, 0, 700, 12000, 400, 0, 0, 3, 9000, 130, 2500],
  ['Capsule', 670, 'Capsule', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 500, 0, 0],
  ['Tengu', 29984, 'Strategic Cruiser', 5, 2, 2, 3, 0, 1, 400, 1100, 400, 0, 0, 2, 4200, 240, 1300],
  ['Legion', 29986, 'Strategic Cruiser', 3, 5, 3, 3, 0, 0, 380, 1000, 400, 0, 0, 2, 4300, 230, 1400],
  ['Loki', 29990, 'Strategic Cruiser', 4, 4, 3, 3, 0, 0, 390, 1050, 400, 0, 0, 2, 4000, 250, 1200],
  ['Proteus', 29988, 'Strategic Cruiser', 4, 3, 4, 3, 0, 0, 410, 1100, 400, 100, 100, 2, 4400, 235, 1250],
];
const HULL_RACE: Record<string, string> = {
  Rifter: 'Minmatar', Slasher: 'Minmatar', Merlin: 'Caldari', Punisher: 'Amarr', Incursus: 'Gallente', Kestrel: 'Caldari', Condor: 'Caldari', Hawk: 'Caldari', Caracal: 'Caldari',
  Stabber: 'Minmatar', Thorax: 'Gallente', Vexor: 'Gallente', Maller: 'Amarr', Drake: 'Caldari', Hurricane: 'Minmatar', Ferox: 'Caldari', Rokh: 'Caldari', Tengu: 'Caldari', Legion: 'Amarr', Loki: 'Minmatar', Proteus: 'Gallente',
};
for (const r of hullRows) {
  add({
    name: r[0], group: r[2], ...(HULL_RACE[r[0]] !== undefined ? { race: HULL_RACE[r[0]]! } : {}), category: 'Ship', metaTier: 1, alphaLegal: r[2] !== 'Strategic Cruiser',
    hull: { cls: r[2], high: r[3], mid: r[4], low: r[5], rig: r[6], turrets: r[7], launchers: r[8], cpu: r[9], pg: r[10], calibration: r[11],
      droneBay: r[12], droneBandwidth: r[13], rigSize: r[14], hp: r[15], speed: r[16], capacitor: r[17], lockRange: 50000 },
  }, r[1]);
}

const subs: Array<[string, string, SubAttrs]> = [
  ['Tengu Offensive - Accelerated Ejection Bay', 'Offensive Subsystem', { high: 2, launchers: 5, cpu: 20 }],
  ['Tengu Offensive - Support Processor', 'Offensive Subsystem', { high: 1, launchers: 2, cpu: 10 }],
  ['Tengu Core - Augmented Antimatter Reactor', 'Core Subsystem', { mid: 1, low: 1, pg: 150 }],
  ['Tengu Core - Electronic Efficiency Gate', 'Core Subsystem', { mid: 1, low: 1, cpu: 60 }],
  ['Tengu Defensive - Amplification Node', 'Defensive Subsystem', { mid: 1, low: 1, pg: 20 }],
  ['Tengu Propulsion - Fuel Catalyst', 'Propulsion Subsystem', { mid: 1, low: 1 }],
  // The full sets of the four strategic cruisers (SDE groups 958 Core, 954 Defensive, 956 Offensive, 957 Propulsion; fitsToShipType attribute 1380): three per group, twelve per hull.
  // The first six Tengu rows above keep their older attributes. 'Tengu Core - Augmented Antimatter Reactor' is a name of the older fixtures, not an SDE Tengu core.
  ['Tengu Defensive - Covert Reconfiguration', 'Defensive Subsystem', { low: 1 }],
  ['Tengu Defensive - Supplemental Screening', 'Defensive Subsystem', { low: 1 }],
  ['Tengu Offensive - Magnetic Infusion Basin', 'Offensive Subsystem', { high: 1 }],
  ['Tengu Propulsion - Chassis Optimization', 'Propulsion Subsystem', { mid: 1 }],
  ['Tengu Propulsion - Interdiction Nullifier', 'Propulsion Subsystem', { mid: 1 }],
  ['Tengu Core - Augmented Graviton Reactor', 'Core Subsystem', { pg: 150 }],
  ['Tengu Core - Obfuscation Manifold', 'Core Subsystem', { pg: 150 }],
  ['Legion Defensive - Augmented Plating', 'Defensive Subsystem', { low: 1 }],
  ['Legion Defensive - Covert Reconfiguration', 'Defensive Subsystem', { low: 1 }],
  ['Legion Defensive - Nanobot Injector', 'Defensive Subsystem', { low: 1 }],
  ['Legion Offensive - Assault Optimization', 'Offensive Subsystem', { high: 1 }],
  ['Legion Offensive - Liquid Crystal Magnifiers', 'Offensive Subsystem', { high: 1 }],
  ['Legion Offensive - Support Processor', 'Offensive Subsystem', { high: 1 }],
  ['Legion Propulsion - Intercalated Nanofibers', 'Propulsion Subsystem', { mid: 1 }],
  ['Legion Propulsion - Interdiction Nullifier', 'Propulsion Subsystem', { mid: 1 }],
  ['Legion Propulsion - Wake Limiter', 'Propulsion Subsystem', { mid: 1 }],
  ['Legion Core - Augmented Antimatter Reactor', 'Core Subsystem', { pg: 150 }],
  ['Legion Core - Dissolution Sequencer', 'Core Subsystem', { pg: 150 }],
  ['Legion Core - Energy Parasitic Complex', 'Core Subsystem', { pg: 150 }],
  ['Proteus Defensive - Augmented Plating', 'Defensive Subsystem', { low: 1 }],
  ['Proteus Defensive - Covert Reconfiguration', 'Defensive Subsystem', { low: 1 }],
  ['Proteus Defensive - Nanobot Injector', 'Defensive Subsystem', { low: 1 }],
  ['Proteus Offensive - Drone Synthesis Projector', 'Offensive Subsystem', { high: 1 }],
  ['Proteus Offensive - Hybrid Encoding Platform', 'Offensive Subsystem', { high: 1 }],
  ['Proteus Offensive - Support Processor', 'Offensive Subsystem', { high: 1 }],
  ['Proteus Propulsion - Hyperspatial Optimization', 'Propulsion Subsystem', { mid: 1 }],
  ['Proteus Propulsion - Interdiction Nullifier', 'Propulsion Subsystem', { mid: 1 }],
  ['Proteus Propulsion - Localized Injectors', 'Propulsion Subsystem', { mid: 1 }],
  ['Proteus Core - Augmented Fusion Reactor', 'Core Subsystem', { pg: 150 }],
  ['Proteus Core - Electronic Efficiency Gate', 'Core Subsystem', { pg: 150 }],
  ['Proteus Core - Friction Extension Processor', 'Core Subsystem', { pg: 150 }],
  ['Loki Defensive - Adaptive Defense Node', 'Defensive Subsystem', { low: 1 }],
  ['Loki Defensive - Augmented Durability', 'Defensive Subsystem', { low: 1 }],
  ['Loki Defensive - Covert Reconfiguration', 'Defensive Subsystem', { low: 1 }],
  ['Loki Offensive - Launcher Efficiency Configuration', 'Offensive Subsystem', { high: 1 }],
  ['Loki Offensive - Projectile Scoping Array', 'Offensive Subsystem', { high: 1 }],
  ['Loki Offensive - Support Processor', 'Offensive Subsystem', { high: 1 }],
  ['Loki Propulsion - Intercalated Nanofibers', 'Propulsion Subsystem', { mid: 1 }],
  ['Loki Propulsion - Interdiction Nullifier', 'Propulsion Subsystem', { mid: 1 }],
  ['Loki Propulsion - Wake Limiter', 'Propulsion Subsystem', { mid: 1 }],
  ['Loki Core - Augmented Nuclear Reactor', 'Core Subsystem', { pg: 150 }],
  ['Loki Core - Dissolution Sequencer', 'Core Subsystem', { pg: 150 }],
  ['Loki Core - Immobility Drivers', 'Core Subsystem', { pg: 150 }],
];
for (const [name, group, sub] of subs) add({ name, group, category: 'Subsystem', slot: 'subsystem', metaTier: 2, sub });

type Mod = Partial<FakeType> & { name: string };
function mods(group: string, slot: SlotGroup, rows: Mod[]): void {
  for (const m of rows) add({ canOverheat: true, ...m, group, category: 'Module', slot });
}
const ac = (n: string, tier: number, cpu: number, pg: number, volley: number, groups: string[], size: number): Mod =>
  ({ name: n, metaTier: tier, cpu, pg, volley, hardpoint: 'turret', chargeGroups: groups, chargeSize: size, range: 1500 * size });
mods('Projectile Weapon', 'high', [
  ac('200mm AutoCannon I', 1, 9, 4, 10, ['Projectile Ammo'], 1),
  ac('200mm AutoCannon II', 2, 11, 5, 14, ['Projectile Ammo', 'Advanced Projectile Ammo'], 1),
  ac('425mm AutoCannon II', 2, 33, 120, 40, ['Projectile Ammo', 'Advanced Projectile Ammo'], 2),
  ac('720mm Howitzer Artillery II', 2, 40, 160, 90, ['Projectile Ammo', 'Advanced Projectile Ammo'], 2),
]);
mods('Hybrid Weapon', 'high', [
  ac('Light Neutron Blaster I', 1, 10, 5, 12, ['Hybrid Charge'], 1),
  ac('Light Neutron Blaster II', 2, 12, 6, 16, ['Hybrid Charge', 'Advanced Hybrid Charge'], 1),
  ac('Heavy Neutron Blaster II', 2, 38, 150, 55, ['Hybrid Charge', 'Advanced Hybrid Charge'], 2),
]);
mods('Energy Weapon', 'high', [ac('Dual Light Pulse Laser II', 2, 12, 5, 15, ['Frequency Crystal'], 1)]);
const ln = (n: string, tier: number, cpu: number, pg: number, group: string, size: number): Mod =>
  ({ name: n, metaTier: tier, cpu, pg, hardpoint: 'launcher', chargeGroups: [group], chargeSize: size, volley: 0 });
mods('Missile Launcher Rocket', 'high', [ln('Rocket Launcher I', 1, 6, 2, 'Rocket', 1), ln('Rocket Launcher II', 2, 7, 2, 'Rocket', 1)]);
mods('Missile Launcher Light', 'high', [ln('Light Missile Launcher II', 2, 20, 5, 'Light Missile', 1)]);
mods('Missile Launcher Heavy', 'high', [ln('Heavy Missile Launcher II', 2, 32, 130, 'Heavy Missile', 2)]);
mods('Missile Launcher Heavy Assault', 'high', [ln('Heavy Assault Missile Launcher II', 2, 30, 120, 'Heavy Assault Missile', 2)]);
mods('Energy Neutralizer', 'high', [{ name: 'Small Energy Neutralizer I', metaTier: 1, cpu: 20, pg: 1, cap: 40 }, { name: 'Small Energy Neutralizer II', metaTier: 2, cpu: 25, pg: 20, cap: 6 }]);

mods('Propulsion Module', 'mid', [
  { name: '1MN Afterburner II', metaTier: 2, cpu: 20, pg: 5, cap: 1, speedBonus: 0.5 },
  { name: '10MN Afterburner II', metaTier: 2, cpu: 28, pg: 55, cap: 3, speedBonus: 0.5 },
  { name: '5MN Microwarpdrive II', metaTier: 2, cpu: 30, pg: 40, cap: 8, speedBonus: 5 },
]);
mods('Warp Scrambler', 'mid', [
  { name: 'Warp Scrambler II', metaTier: 2, cpu: 25, pg: 1, cap: 1, range: 9000 },
  { name: 'Warp Disruptor II', metaTier: 2, cpu: 30, pg: 1, cap: 1, range: 20000 },
]);
mods('Stasis Web', 'mid', [{ name: 'Stasis Webifier II', metaTier: 2, cpu: 20, pg: 1, cap: 1, range: 10000 }]);
mods('Shield Extender', 'mid', [
  { name: 'Small Shield Extender II', metaTier: 2, cpu: 30, pg: 25, hp: 400 },
  { name: 'Medium Shield Extender II', metaTier: 2, cpu: 33, pg: 120, hp: 1000 },
  { name: 'Large Shield Extender II', metaTier: 2, cpu: 35, pg: 410, hp: 2500 },
]);
mods('Sensor Booster', 'mid', [{ name: 'Sensor Booster II', metaTier: 2, cpu: 40, pg: 10, cap: 1, range: 5000 }]);
mods('Capacitor Booster', 'mid', [
  { name: 'Small Capacitor Booster II', metaTier: 2, cpu: 30, pg: 10, chargeGroups: ['Capacitor Booster Charge'], chargeSize: null },
  { name: 'Medium Capacitor Booster II', metaTier: 2, cpu: 35, pg: 40, chargeGroups: ['Capacitor Booster Charge'], chargeSize: null },
]);
mods('Capacitor Recharger', 'mid', [{ name: 'Cap Recharger II', metaTier: 2, cpu: 30, pg: 5 }]);

mods('Damage Control', 'low', [{ name: 'Damage Control II', metaTier: 2, cpu: 30, pg: 1, hp: 300 }]);
mods('Gyrostabilizer', 'low', [{ name: 'Gyrostabilizer II', metaTier: 2, cpu: 25, pg: 1 }]);
mods('Missile Guidance Enhancer', 'low', [{ name: 'Ballistic Control System II', metaTier: 2, cpu: 35, pg: 1 }]);
mods('Magnetic Field Stabilizer', 'low', [{ name: 'Magnetic Field Stabilizer II', metaTier: 2, cpu: 25, pg: 1 }]);
export const OFFICER_NAME = "Tobias' Modified Heat Sink";   // an officer line (metaTier 4): the solver warns when it keeps one
mods('Heat Sink', 'low', [{ name: 'Heat Sink II', metaTier: 2, cpu: 25, pg: 1 }, { name: OFFICER_NAME, metaTier: 4, cpu: 25, pg: 1 }]);
mods('Armor Repairer', 'low', [
  { name: 'Small Armor Repairer II', metaTier: 2, cpu: 20, pg: 15, cap: 3 },
  { name: 'Medium Armor Repairer II', metaTier: 2, cpu: 30, pg: 100, cap: 9 },
]);
mods('Armor Plate', 'low', [{ name: '200mm Reinforced Rolled Tungsten Plates I', metaTier: 1, cpu: 12, pg: 6, hp: 500 }]);
mods('Reactive Armor Hardener', 'low', [{ name: 'Energized Adaptive Nano Membrane II', metaTier: 2, cpu: 25, pg: 1 }]);
mods('Inertial Stabilizer', 'low', [{ name: 'Nanofiber Internal Structure II', metaTier: 2, cpu: 15, pg: 1, speedBonus: 0.15 }]);
mods('Overdrive Injector', 'low', [{ name: 'Overdrive Injector System II', metaTier: 2, cpu: 15, pg: 1, speedBonus: 0.12 }]);

const rig = (n: string, size: number, cal: number, extra: Partial<FakeType> = {}): Mod =>
  ({ name: n, metaTier: 1, rigSize: size, calibration: cal, canOverheat: false, ...extra });
mods('Rig Core', 'rig', [
  rig('Small Capacitor Control Circuit I', 1, 100), rig('Small Core Defense Field Extender I', 1, 100, { hp: 150 }),
  rig('Medium Capacitor Control Circuit I', 2, 150), rig('Medium Core Defense Field Extender I', 2, 150, { hp: 400 }),
  rig('Large Core Defense Field Extender I', 3, 200, { hp: 900 }),
]);
mods('Rig Weapon', 'rig', [
  rig('Small Projectile Burst Aerator I', 1, 100), rig('Small Warhead Calefaction Catalyst I', 1, 100),
  rig('Small Rocket Fuel Cache Partition I', 1, 100), rig('Medium Warhead Calefaction Catalyst I', 2, 150),
]);
mods('Rig Navigation', 'rig', [rig('Medium Hydraulic Bay Thrusters I', 2, 150, { speedBonus: 0.1 })]);

function charges(group: string, size: number | null, rows: Array<[string, number]>, tier = 1): void {
  for (const [name, dmg] of rows) add({ name, group, category: 'Charge', chargeSize: size, volley: dmg, metaTier: tier });
}
charges('Projectile Ammo', 1, [['Carbonized Lead S', 4], ['Depleted Uranium S', 6]]);
charges('Advanced Projectile Ammo', 1, [['Hail S', 10], ['Barrage S', 8]], 2);
charges('Advanced Projectile Ammo', 2, [['Hail M', 28], ['Barrage M', 22]], 2);
charges('Hybrid Charge', 1, [['Antimatter Charge S', 8]]);
charges('Advanced Hybrid Charge', 1, [['Void S', 12]], 2);
charges('Frequency Crystal', 1, [['Multifrequency S', 9]]);
charges('Rocket', 1, [['Scourge Rocket', 20], ['Mjolnir Rocket', 20]]);
charges('Light Missile', 1, [['Scourge Light Missile', 30], ['Mjolnir Light Missile', 30]]);
charges('Heavy Missile', 2, [['Scourge Heavy Missile', 90], ['Mjolnir Heavy Missile', 90]]);
charges('Heavy Assault Missile', 2, [['Scourge Heavy Assault Missile', 60]]);
charges('Capacitor Booster Charge', null, [['Cap Booster 25', 25], ['Navy Cap Booster 400', 400]]);
add({ name: 'Nanite Repair Paste', group: 'Nanite Repair Paste', category: 'Commodity' });

const drones: Array<[string, string, number, number, number, number]> = [
  ['Hobgoblin I', 'Combat Drone', 5, 5, 1, 1], ['Hobgoblin II', 'Combat Drone', 5, 5, 2, 1.4], ['Hammerhead I', 'Combat Drone', 10, 10, 1, 3],
  ['Hammerhead II', 'Combat Drone', 10, 10, 2, 4], ['Warrior II', 'Combat Drone', 5, 5, 2, 1.5], ['Hornet EC-300', 'Electronic Warfare Drone', 5, 5, 1, 0],
];
for (const [name, group, vol, bw, tier, dps] of drones) add({ name, group, category: 'Drone', volume: vol, bandwidth: bw, metaTier: tier, volley: dps });

for (const n of ['Low-grade Snake Alpha', 'Mid-grade Crystal Alpha', 'Standard Blue Pill Booster']) add({ name: n, group: n.includes('Booster') ? 'Booster' : 'Cyberimplant', category: 'Implant' });

// Skills: invented ids and a few prerequisites, enough for requiredSkills, canUse and the solver's skill rule. Searchable by name like any type.
export const SKILL = {
  gunnery: 91001, smallProjectile: 91002, mediumProjectile: 91003, missileOperation: 91004, capacitorManagement: 91005, cpuManagement: 91006, powerGridManagement: 91007, weaponUpgrades: 91008,
} as const;
add({ name: 'Gunnery', group: 'Gunnery', category: 'Skill' }, SKILL.gunnery);
add({ name: 'Small Projectile Turret', group: 'Gunnery', category: 'Skill', needs: [[SKILL.gunnery, 1]] }, SKILL.smallProjectile);
add({ name: 'Medium Projectile Turret', group: 'Gunnery', category: 'Skill', needs: [[SKILL.gunnery, 3], [SKILL.smallProjectile, 3]] }, SKILL.mediumProjectile);
add({ name: 'Missile Launcher Operation', group: 'Missiles', category: 'Skill' }, SKILL.missileOperation);
add({ name: 'Capacitor Management', group: 'Capacitor', category: 'Skill' }, SKILL.capacitorManagement);
add({ name: 'CPU Management', group: 'Engineering', category: 'Skill' }, SKILL.cpuManagement);
add({ name: 'Power Grid Management', group: 'Engineering', category: 'Skill' }, SKILL.powerGridManagement);
add({ name: 'Weapon Upgrades', group: 'Engineering', category: 'Skill', needs: [[SKILL.cpuManagement, 3]] }, SKILL.weaponUpgrades);
const needing = (name: string, needs: Array<[number, number]>): void => { typeByNameRaw(name).needs = needs; };
function typeByNameRaw(name: string): FakeType { return types.find((t) => t.name === name)!; }
needing('200mm AutoCannon I', [[SKILL.smallProjectile, 1]]);
needing('200mm AutoCannon II', [[SKILL.smallProjectile, 5]]);
needing('425mm AutoCannon II', [[SKILL.mediumProjectile, 4]]);
needing('Rocket Launcher I', [[SKILL.missileOperation, 1]]);
needing('Rocket Launcher II', [[SKILL.missileOperation, 4]]);
needing('Cap Recharger II', [[SKILL.capacitorManagement, 4]]);
needing(OFFICER_NAME, [[SKILL.weaponUpgrades, 5]]);

// Implant sets (API 1.20.0). A small fixture, not the SDE's 56: Amulet and Crystal at high, mid and low grade on slots 1 to 6 (the Greek names are the game's), plus the ungraded
// Genolution set on slots 1 to 4. Low-grade Snake Alpha (above) is no member of a fixture set but gets its slot; Mid-grade Crystal Alpha (above) is a member. Added last, so no type above changes its id.
const GREEK = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Omega'];
typeByNameRaw('Low-grade Snake Alpha').implantSlot = 1;
export const FAKE_SET_KEYS = { Amulet: 864, Crystal: 838, Genolution: 1799 } as const;
for (const family of ['Amulet', 'Crystal'] as const) {
  for (const grade of ['High', 'Mid', 'Low']) {
    GREEK.forEach((letter, i) => {
      const name = `${grade}-grade ${family} ${letter}`;
      if (!types.some((t) => t.name === name)) add({ name, group: 'Cyberimplant', category: 'Implant' });
      typeByNameRaw(name).implantSlot = i + 1;
    });
  }
}
['CA-1', 'CA-2', 'CA-3', 'CA-4'].forEach((code, i) => { add({ name: `Genolution Core Augmentation ${code}`, group: 'Cyberimplant', category: 'Implant' }).implantSlot = i + 1; });

export const FAKE_TYPES: readonly FakeType[] = types;
const idIndex = new Map(types.map((t) => [t.typeId, t]));
const nameIndex = new Map(types.map((t) => [t.name.toLowerCase(), t]));
export const typeById = (id: number): FakeType | undefined => idIndex.get(id);
export const typeByName = (name: string): FakeType | undefined => nameIndex.get(name.trim().toLowerCase());

/** Charge type ids a module accepts: the charge group is listed and, when both carry a size, the sizes match (the charge rule). */
export function chargeLegal(module: FakeType, charge: FakeType): boolean {
  if (module.chargeGroups.length === 0) return true;
  if (!module.chargeGroups.includes(charge.group)) return false;
  return module.chargeSize === null || charge.chargeSize === null || module.chargeSize === charge.chargeSize;
}
export const chargeIdsFor = (module: FakeType): number[] =>
  types.filter((t) => t.category === 'Charge' && module.chargeGroups.length > 0 && chargeLegal(module, t)).map((t) => t.typeId);

/** The skills a type needs: its own list first, then each prerequisite's (each skill once, at the highest level any path asks). */
export function skillClosure(direct: ReadonlyArray<[number, number]>): Array<[number, number]> {
  const out = new Map<number, number>();
  const queue = [...direct];
  for (let i = 0; i < queue.length; i++) {
    const [id, lv] = queue[i]!;
    if (lv > (out.get(id) ?? 0)) { out.set(id, lv); queue.push(...(typeById(id)?.needs ?? [])); }
  }
  return [...out];
}
