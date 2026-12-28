// The data-t hook the `budget-industry` perf demo waits for (host/src/testmode-budgetindustry.ts SHELL_HOOK), read from the host source so
// the plugin's tests check the very value the demo uses.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** plugins/industry (this file runs from plugins/industry/build/test/fakes). */
export const pluginDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
/** The desktop repo root. */
export const repoDir = join(pluginDir, '..', '..');
export const probeFile = join(repoDir, 'host', 'src', 'testmode-budgetindustry.ts');

export function shellHook(): string {
  const m = /export const SHELL_HOOK = '([a-z-]+)';/.exec(readFileSync(probeFile, 'utf8'));
  assert.ok(m, 'testmode-budgetindustry.ts exports SHELL_HOOK');
  return m[1]!;
}
