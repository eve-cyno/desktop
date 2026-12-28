// Where the SDE SQLite of the pinned build is: EVE_CYNO_INDUSTRY_SDE, else the per-build cache that
// scripts/refresh-game-data.mjs fills, else the data checkout's shared data/sde/sde.sqlite (which may hold another build;
// the caller checks the .build label).
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function sdePath(data, build, env = process.env) {
  if (env.EVE_CYNO_INDUSTRY_SDE) return env.EVE_CYNO_INDUSTRY_SDE;
  const cached = join(env.HOME || homedir(), '.cache', 'eve-cyno-sde', build, 'sde.sqlite');
  return existsSync(cached) ? cached : join(data, 'data', 'sde', 'sde.sqlite');
}
