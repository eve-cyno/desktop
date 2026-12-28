import { decodePack } from '../src/data/pack.js';
import type { Universe } from '../src/data/universe.js';
import { ZARZAKH_ID } from '../src/logic/route.js';
import { tinyPack } from './fixtures.js';

/** A ring with two ways from 0 to 3: the short one through Zarzakh (index 2: 0-1-2-3) and a long one (0-4-...-3). */
export function zz(long = 3): Universe {
  const n = 4 + long;
  const via = [0, ...Array.from({ length: long }, (_, i) => 4 + i), 3];
  return decodePack(tinyPack({
    systems: Array.from({ length: n }, (_, i) => ({ id: i === 2 ? ZARZAKH_ID : i + 1, name: 'S' + i, security: 0.5 })),
    gates: [[0, 1], [1, 2], [2, 3], ...via.slice(1).map((v, i): [number, number] => [via[i], v])],
  }), 'x');
}
