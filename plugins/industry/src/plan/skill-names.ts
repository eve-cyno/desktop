// The names of the skills a job can ask for. The engine's answers give these skills by number only (its Catalog and Recipe leave their names
// empty), so the plugin pins them, as it pins the slot skills (slots.ts). test/assist-plan.test.ts compares the list with the SDE: a data
// release that adds, drops or renames one fails there.

/** Every published skill of an industry activity (SDE build 3857798_20261217), by type id. */
export const SKILL_NAMES: ReadonlyMap<number, string> = new Map([
  [3380, 'Industry'], [3388, 'Advanced Industry'], [3395, 'Advanced Small Ship Construction'],
  [3396, 'Advanced Industrial Ship Construction'], [3397, 'Advanced Medium Ship Construction'],
  [3398, 'Advanced Large Ship Construction'], [3400, 'Outpost Construction'], [3402, 'Science'], [3403, 'Research'],
  [3408, 'Sleeper Encryption Methods'], [3409, 'Metallurgy'], [3410, 'Astrogeology'], [3436, 'Drones'], [11433, 'High Energy Physics'],
  [11441, 'Plasma Physics'], [11442, 'Nanite Engineering'], [11443, 'Hydromagnetic Physics'], [11444, 'Amarr Starship Engineering'],
  [11445, 'Minmatar Starship Engineering'], [11446, 'Graviton Physics'], [11447, 'Laser Physics'], [11448, 'Electromagnetic Physics'],
  [11449, 'Rocket Science'], [11450, 'Gallente Starship Engineering'], [11451, 'Nuclear Physics'], [11452, 'Mechanical Engineering'],
  [11453, 'Electronic Engineering'], [11454, 'Caldari Starship Engineering'], [11455, 'Quantum Physics'],
  [11487, 'Astronautic Engineering'], [11529, 'Molecular Engineering'], [12189, 'Mercoxit Ore Processing'], [18025, 'Ice Processing'],
  [20433, 'Talocan Technology'], [21789, 'Sleeper Technology'], [21790, 'Caldari Encryption Methods'],
  [21791, 'Minmatar Encryption Methods'], [22242, 'Capital Ship Construction'], [23087, 'Amarr Encryption Methods'],
  [23121, 'Gallente Encryption Methods'], [23123, 'Takmahl Technology'], [23124, 'Yan Jung Technology'], [25538, 'Neurotoxin Control'],
  [25544, 'Gas Cloud Harvesting'], [26224, 'Drug Manufacturing'], [26252, 'Jury Rigging'], [26253, 'Armor Rigging'],
  [26254, 'Astronautics Rigging'], [26255, 'Drones Rigging'], [26256, 'Electronic Superiority Rigging'],
  [26257, 'Projectile Weapon Rigging'], [26258, 'Energy Weapon Rigging'], [26259, 'Hybrid Weapon Rigging'], [26260, 'Launcher Rigging'],
  [26261, 'Shield Rigging'], [30324, 'Defensive Subsystem Technology'], [30325, 'Core Subsystem Technology'],
  [30327, 'Offensive Subsystem Technology'], [30788, 'Propulsion Subsystem Technology'], [45746, 'Reactions'],
  [52307, 'Triglavian Quantum Engineering'], [52308, 'Triglavian Encryption Methods'], [55025, 'Upwell Encryption Methods'],
  [77725, 'Advanced Capital Ship Construction'], [81050, 'Upwell Starship Engineering'], [81896, 'Mutagenic Stabilization'],
  [96100, 'Synchronization Rigging'],
]);
