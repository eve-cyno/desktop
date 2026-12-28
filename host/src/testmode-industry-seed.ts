// The seed step of --test=industry-consent-shots, node-only so selftest-testhelpers can run it on mktemp dirs.
// The record goes only into the profile the app uses (app.getPath('userData')). When EVECYNO_TEST_USER_DATA names another folder,
// profileFor (paths.ts) refused it (it reaches the product profile, is relative or has a `..` segment) and the app runs on its
// default: the mode then aborts before it writes anything, in either folder.
import * as path from 'node:path';
import { GrantStore, ScriptedPrompter, ensureGrant } from './grants';
import type { GrantRecord } from './grants';
import type { ManifestV1 } from './manifest';

export type Seeded = { ok: true; file: string; record: GrantRecord } | { ok: false; why: string };

/**
 * `given` is EVECYNO_TEST_USER_DATA as the process got it, `used` the profile the app uses. Seeds a bundled, built-in record of
 * `before` with everything allowed into <used>/grants.json.
 */
export async function seedEarlierGrant(given: string | undefined, used: string, before: ManifestV1): Promise<Seeded> {
  if (given && path.resolve(given) !== path.resolve(used)) return { ok: false, why: 'EVECYNO_TEST_USER_DATA was refused (the app runs on its default profile); nothing written' };
  const file = path.join(used, 'grants.json');
  const store = new GrantStore(file); store.load();
  await ensureGrant(store, new ScriptedPrompter([{ decision: 'allow' }]), before, {}, undefined, { source: 'bundled', builtIn: true });
  const record = store.get(before.id);
  return record === undefined ? { ok: false, why: 'the earlier record was not seeded' } : { ok: true, file, record };
}
