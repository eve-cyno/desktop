// Exit check of the first milestone: builds once, then runs each exit criterion's tests and prints one line per criterion (runner: exit-run.mjs).
//   systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 1800 node plugins/assets/scripts/m1-exit.mjs
// PASS: every test file of the criterion passed. FAIL: a test failed (exit code 1 at the end). NOT BUILT: a test file is missing.
import { runExit } from './exit-run.mjs';

const criteria = [
  { name: 'sync-100k: a 100 000-row character syncs completely', files: ['sync-100k.large'], large: true },
  { name: 'I2: a page failure keeps the old rows', files: ['i2-page-fails'] },
  { name: 'I6: removed character', files: ['i6-removed'] },
  { name: 'I7: revoked token', files: ['i7-revoke'] },
  { name: 'per-owner delete on the fakes (host H7 proof selftest-storedelete is not run here)', files: ['characters'] },
  { name: 'A1: keyboard', files: ['keyboard'] },
  { name: 'P1 + U16: privacy; no network, no dataapi in the bundle', files: ['privacy', 'manifest'] },
  { name: 'I8: restart', files: ['i8-restart'] },
  { name: 'SV1-SV9: services', files: ['service-owned', 'service-worth', 'service-worth-sell', 'service-boot'] },
];

await runExit({ title: 'M1 exit', criteria });
