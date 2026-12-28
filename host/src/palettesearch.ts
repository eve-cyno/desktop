// Command palette search (pure): which rows a query shows. Matching is case-insensitive on the row title and the plugin's name.
// A prefix ranks above a substring; ties keep the input order. Groups come in the fixed order Characters, Plugin commands, Plugin settings, Host,
// at most 8 rows each. An empty query shows the first Host rows only.
import type { PaletteRow } from '../shared/hostui';

export type { PaletteRow };

export const GROUP_ORDER: readonly PaletteRow['group'][] = ['Characters', 'Plugin commands', 'Plugin settings', 'Host'];
export const GROUP_CAP = 8;

/** 0: the title or the plugin name starts with `q`; 1: contains it; -1: no match. `q` is lower-case. */
function rank(r: PaletteRow, q: string): number {
  const hay = [r.title, r.pluginName ?? ''].map(s => s.toLowerCase());
  if (hay.some(h => h.startsWith(q))) return 0;
  if (hay.some(h => h.includes(q))) return 1;
  return -1;
}

export function searchPalette(q: string, rows: PaletteRow[]): PaletteRow[] {
  const needle = q.trim().toLowerCase();
  if (needle === '') return rows.filter(r => r.group === 'Host').slice(0, GROUP_CAP);
  const out: PaletteRow[] = [];
  for (const g of GROUP_ORDER) {
    const hits = rows.map((r, i) => ({ r, i, k: r.group === g ? rank(r, needle) : -1 })).filter(x => x.k >= 0);
    hits.sort((a, b) => a.k - b.k || a.i - b.i);
    out.push(...hits.slice(0, GROUP_CAP).map(x => x.r));
  }
  return out;
}
