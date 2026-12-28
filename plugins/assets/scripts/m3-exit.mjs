// Exit check of the third milestone: builds once, then checks each exit criterion headlessly and prints one line per criterion (runner: exit-run.mjs).
//   systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 1800 node plugins/assets/scripts/m3-exit.mjs
// PASS / FAIL / NOT BUILT as in m1-exit.mjs; exit code 1 on any FAIL or NOT BUILT. The tests run the real plugin code against the store fake over the real
// engine, the ESI broker fake (with the synthetic corporations of test/fixtures/corp.ts) and the fake-DOM page. Every id and name in them is invented.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runExit, root } from './exit-run.mjs';

// Privacy check with corporation data: runs a corporation sync (roles, assets, names, divisions, wallets, orders, jobs) on the fake world and checks that nothing reaches
// the console, and that no line carries a corporation name or id or a character name or id.
async function logScrub() {
  const { rig, CORP_A, CORP_B, IDS, n } = await import(pathToFileURL(join(root, 'build', 'test', 'helpers', 'corp-rig.js')).href);
  const seen = [];
  const keep = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
  for (const k of Object.keys(keep)) console[k] = (...a) => { seen.push(a.map(String).join(' ')); };
  let r;
  try {
    r = await rig();
    r.engine.stop?.();
  } finally { Object.assign(console, keep); }
  const rows = n(r, 'asset WHERE holder_kind = \'corp\'');
  if (rows === 0) throw new Error('the corporation sync stored no corporation rows (the check would be vacuous)');
  const secrets = [String(CORP_A), String(CORP_B), 'Testcorp Alpha', 'Testcorp Beta', 'Alpha Spare Parts', ...IDS.map(String), ...IDS.map((id) => `Test Pilot ${id}`)];
  const leaks = seen.filter((l) => secrets.some((s) => l.includes(s)));
  if (leaks.length > 0) throw new Error(`${leaks.length} log line(s) name a corporation or character, first: ${leaks[0].slice(0, 80)}`);
  if (seen.length > 0) throw new Error(`the sync wrote ${seen.length} console line(s), first: ${seen[0].slice(0, 80)}`);
  return `${rows} corporation asset rows synced, ${seen.length} log lines`;
}

const criteria = [
  { name: 'U30: reader choice, failover after a 403, standby with the role', files: ['corp', 'corp-run', 'corp-review'] },
  { name: 'U31: no_role without an ESI call when the roles say so', files: ['corp', 'corp-run'] },
  { name: 'U32: division names and the Division <n> fallback', files: ['corp', 'corp-run'] },
  { name: 'I30: a reader that leaves the vault, a Privacy revoke of Characters and Clear its data take the corporation rows; local rows stay', files: ['corp-removal'] },
  { name: 'I31: a change of reader leaves no doubled rows in any holder table', files: ['corp-run', 'corp-review'] },
  { name: 'I32: only an enabled character makes corporation calls', files: ['corp-run', 'corp-declined'] },
  { name: 'I33: Worth of Personal, Corporation or Both; corporation value points', files: ['worth-corp', 'design-worth-corp'] },
  { name: 'MIG-010-a to c: a 0.1.0 store (v5) migrates to v6 and keeps every row; v1 to v6; no file to v6', files: ['migrate-010'] },
  { name: 'SV3: corporation rows change no personal answer or assets.owned method', files: ['corp-holders', 'service-owned'] },
  { name: 'P3: no character or corporation id in a local cell', files: ['privacy', 'scope-corp'] },
  { name: 'P4: privacy and service log lines (no name, id or figure)', files: ['privacy', 'service-owned'] },
  { name: 'P4 with corporation data: a corporation sync logs no corporation name or id and no character name or id', run: logScrub },
  { name: 'corporation views: S22 scope, tree, Orders, Jobs, Wallet, Sync details', files: ['design-scope-corp', 'design-tree-corp', 'design-business-corp', 'design-sync-corp', 'design-m3-corp', 'business-corp', 'tree-corp', 'list-corp-filter'] },
  { name: 'fake ESI M3 world: the fake agrees with the plugin', files: ['fake-esi-corp'] },
];

await runExit({ title: 'M3 exit', criteria });
