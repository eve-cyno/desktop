import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePack } from '../src/data/pack.js';
import type { Universe } from '../src/data/universe.js';

/** The committed real pack (host/data/sde.universe). It is part of the tree, so a missing pack is an error, never a skip. */
export function bundledFiles(): { bytes: Uint8Array; version: string } {
  for (let up = 0; up < 8; up++) {
    const d = join(process.cwd(), ...Array(up).fill('..'), 'host', 'data', 'sde.universe');
    if (existsSync(join(d, 'universe.json'))) {
      return { bytes: new Uint8Array(readFileSync(join(d, 'universe.json'))), version: JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8')).version };
    }
  }
  throw new Error('the committed pack host/data/sde.universe is missing from the tree');
}

export function bundled(): Universe { return decodePack(bundledFiles().bytes, 'bundled'); }
