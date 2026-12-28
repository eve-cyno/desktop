// MPL-persist-quit: two sequential Electron runs of --test=map-plugin on one throwaway profile (node scripts/test-map-persist.mjs; `npm run test:map-persist`).
// Run A shows a layer, hides it and calls app.quit(); run B starts on the same profile and checks the layer is still hidden and has no ring. Two scenarios, each on a fresh profile:
//   control: A quits 1500 ms after the click, past the map's 500 ms write delay. It must persist, or the harness itself is broken.
//   quit:    A quits 100 ms after the click (inside the write delay). The hide must survive that too (the page writes a deliberate change at once).
//   route:   as quit, but the change is a route search (from, to) instead of a hidden layer.
//   instant: A quits in the same turn as the click. INFO only: the page's write is still in flight to the host, and nothing the page does can make a message arrive before the process ends.
// Prints the checks' lines, then TEST_PASS or TEST_FAIL <why>. Output carries ids, counts and codes only.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const host = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electron = createRequire(import.meta.url)('electron');
const args = (only, extra) => ['.', ...(process.platform === 'linux' ? ['--ozone-platform=x11'] : []), '--test=map-plugin', `--only=${only}`, ...extra];
const lines = (out) => out.split('\n').filter(l => /^(MPL-|INFO |SKIP |TEST_)/.test(l));

function scenario(name, delay, what = '') {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-map-persist-'));
  const env = { ...process.env, EVECYNO_TEST_USER_DATA: path.join(base, 'electron'), CYNOD_DATA_DIR: path.join(base, 'cynod'), CYNOD_KEYCHAIN_SERVICE: 'eve-cyno-desktop-test-run' };
  try {
    for (const [phase, only, extra] of [['a', 'MPL-ready,MPL-persist-quit-a', [...(delay ? [`--quit-delay=${delay}`] : []), ...(what ? [`--persist=${what}`] : [])]], ['b', 'MPL-ready,MPL-persist-quit-b', what ? [`--persist=${what}`] : []]]) {
      const r = spawnSync(electron, args(only, extra), { cwd: host, env, encoding: 'utf8', timeout: 120_000 });
      const out = `${r.stdout ?? ''}`;
      for (const l of lines(out)) console.log(`[${name} ${phase}] ${l}`);
      if (r.error || r.signal) return `${name} phase ${phase}: ${r.error ? r.error.code : r.signal} (the app did not end on its own within 120 s)`;
      if (phase === 'a' && (!/^MPL-persist-quit-a ok /m.test(out) || /^TEST_FAIL/m.test(out))) return `${name} phase a: ${(out.match(/^TEST_FAIL.*$/m) ?? ['no "MPL-persist-quit-a ok" line'])[0]}`;
      if (phase === 'b' && (r.status !== 0 || !/^TEST_PASS/m.test(out) || /^TEST_FAIL/m.test(out))) return `${name} phase b (exit ${r.status}): ${(out.match(/^TEST_FAIL.*$/m) ?? ['no TEST_PASS'])[0].replace(/^TEST_FAIL /, '')}`;
    }
    return '';
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
}

const control = scenario('control', 1500);
if (control) { console.log(`TEST_FAIL MPL-persist-quit-control: ${control}`); process.exit(1); }
const quit = scenario('quit', 100);
if (quit) { console.log(`TEST_FAIL MPL-persist-quit: ${quit}`); process.exit(1); }
const route = scenario('route', 100, 'route');
if (route) { console.log(`TEST_FAIL MPL-persist-quit-route: ${route}`); process.exit(1); }
const instant = scenario('instant', 0);
console.log(instant ? `INFO MPL-persist-quit-instant: ${instant.replace(/^instant /, '')} (a quit in the same turn as the click loses the hide; known limit, not a failure)` : 'INFO MPL-persist-quit-instant: a quit in the same turn as the click kept the hide');
console.log('TEST_PASS');
