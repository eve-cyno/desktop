// Generates npc-table.json (the 119-name SDE NPC table, index = position) from eve-cyno-data abyss/abyss_data.json.
// Usage: node gen-npc-table.mjs <path to abyss_data.json> > npc-table.json
import { readFileSync } from 'node:fs';

const src = process.argv[2];
if (!src) {
  console.error('usage: node gen-npc-table.mjs <abyss_data.json>');
  process.exit(2);
}
const d = JSON.parse(readFileSync(src, 'utf8'));
const rows = d.npcs.map((n, i) => ({ i, type_id: n.type_id, name: n.name }));
process.stdout.write(JSON.stringify({ sde_build: d.sde_build, npcs: rows }, null, 1) + '\n');
