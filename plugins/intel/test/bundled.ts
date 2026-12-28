import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeUniverse, type Universe } from '../src/data/universe.js';
import { loadShips, type ShipTable } from '../src/data/ships.js';

/** The plugin root, found from the working directory (`node --test` runs from the repo root or below it). */
function repoRoot(): string {
  for (let up = 0; up < 8; up++) {
    const d = join(process.cwd(), ...Array(up).fill('..'));
    if (existsSync(join(d, 'host', 'data', 'sde.universe', 'universe.json'))) return d;
  }
  throw new Error('the committed pack host/data/sde.universe is missing from the tree');
}

/** The committed real pack. It is part of the tree, so a missing pack is an error, never a skip. */
export function bundledBytes(): Uint8Array { return new Uint8Array(readFileSync(join(repoRoot(), 'host', 'data', 'sde.universe', 'universe.json'))); }
export function bundled(): Universe { return decodeUniverse(bundledBytes(), 'bundled'); }
export function bundledShips(): ShipTable {
  const dir = join(repoRoot(), 'plugins', 'intel', 'static');
  return loadShips(JSON.parse(readFileSync(join(dir, 'ships.json'), 'utf8')), JSON.parse(readFileSync(join(dir, 'ship-aliases.json'), 'utf8')));
}

export interface FixtureLine {
  text: string; lastSystem?: string; trusted?: string[];
  kind: string; system?: string | null; confidence?: string; candidates?: number; pilots?: number; plus?: number; ships?: [string, number][]; flags?: string[];
}
/** Real line shapes with every pilot masked. Never a raw line. */
export function fixtureLines(): FixtureLine[] { return JSON.parse(readFileSync(join(repoRoot(), 'plugins', 'intel', 'test', 'fixtures', 'lines.json'), 'utf8')); }
