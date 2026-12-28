// Family notes (CC BY-SA 4.0, EVE University Wiki), the design board's texts as approved on 2026-11-23, each at most 280
// characters. A family with no text shows no block. The view reads familyNotes(); the main page draws the blocks.

export const WIKI_URL = 'https://wiki.eveuniversity.org/Abyssal_Deadspace';

export const FAMILY_NOTES: Readonly<Record<string, string>> = Object.freeze({
  Leshak: 'Triglavian ships are weak to Explosive, then Thermal, and strong against Kinetic and EM. Their disintegrators ramp up the longer they fire. Most Leshaks repair each other with remote armor repair; the Starving ones do not.',
  Tessella: "Rogue Drone frigates. Damage and EWAR drones share a Tech 1 hull's natural resists. Kill the EWAR that threatens you first: target painters, dampeners, tracking and guidance disruptors.",
  Devoted: "Sansha's Nation ships are weak to EM and Thermal and strong against Kinetic and Explosive; the Devoted Knight is weak to EM, then Explosive. Knight and Smith carry energy neutralizers.",
  'Abyssal Overmind': 'The Rogue Drone battleship deals Kinetic and Thermal damage. Its resists change with the filament tier, and the weather resist hole is usually bigger than its own.',
});

export interface FamilyNote { family: string; text: string; url: string }

/** The notes to show for these families, once each, in the order given; a family without a text gives nothing. */
export function familyNotes(families: readonly string[], table: Readonly<Record<string, string>> = FAMILY_NOTES): FamilyNote[] {
  const out: FamilyNote[] = [];
  const seen = new Set<string>();
  for (const family of families) {
    if (seen.has(family)) continue;
    seen.add(family);
    const text = Object.hasOwn(table, family) ? table[family] : undefined;
    if (typeof text === 'string' && text !== '') out.push({ family, text, url: WIKI_URL });
  }
  return out;
}
