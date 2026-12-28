// Node-only self-test of the test-build rules (no Electron window): node dist/selftest-buildinfo.js
import * as fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { stripProductEnv, testEnvDefaults } from './paths';
import { resolveTestMode } from './testmodeflag';
import { selftest } from './selfcheck';

const suite = selftest('buildinfo');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

check('B-product', resolveTestMode(['x', '--test=egress'], false) === null);
check('B-test', resolveTestMode(['x', '--test=egress'], true) === 'egress');
check('B-test-no-flag', resolveTestMode(['x'], true) === null);
check('B-env-keychain', testEnvDefaults({}, 'egress', '/t', '/r').CYNOD_KEYCHAIN_SERVICE === 'eve-cyno-desktop-test-run'); // not the test profile's
check('B-env-keep', testEnvDefaults({ CYNOD_KEYCHAIN_SERVICE: 'mine' }, 'egress', '/t', '/r').CYNOD_KEYCHAIN_SERVICE === undefined);
const d = testEnvDefaults({}, 'egress', '/t', '/r');
const tag = createHash('sha256').update(path.resolve('/r')).digest('hex').slice(0, 8);
const base = path.join('/t', `eve-cyno-desktop-test-${tag}`);
check('B-env-userdata', d.EVECYNO_TEST_USER_DATA === path.join(base, 'electron') && d.CYNOD_DATA_DIR === path.join(base, 'cynod'), JSON.stringify(d));
const d2 = testEnvDefaults({}, 'egress', '/t', '/other');
check('B-env-root-differs', d2.EVECYNO_TEST_USER_DATA !== d.EVECYNO_TEST_USER_DATA && d2.CYNOD_DATA_DIR !== d.CYNOD_DATA_DIR, JSON.stringify(d2));
check('B-env-root-same', testEnvDefaults({}, 'ui-shell', '/t', '/r').CYNOD_DATA_DIR === d.CYNOD_DATA_DIR);
check('B-env-override-wins', (() => { const o = testEnvDefaults({ EVECYNO_TEST_USER_DATA: '/x', CYNOD_DATA_DIR: '/y' }, 'egress', '/t', '/r'); return o.EVECYNO_TEST_USER_DATA === undefined && o.CYNOD_DATA_DIR === undefined && o.CYNOD_KEYCHAIN_SERVICE === 'eve-cyno-desktop-test-run'; })());
const ov = { EVECYNO_CLIENT_ID: 'x', EVECYNO_CALLBACK_PORT: '1', PATH: 'p' };
check('B-strip-product', JSON.stringify(stripProductEnv(ov, false)) === '{"PATH":"p"}', JSON.stringify(stripProductEnv(ov, false)));
check('B-strip-test-keeps', Object.keys(stripProductEnv(ov, true)).length === 3);
check('B-env-none', Object.keys(testEnvDefaults({}, null, '/t', '/r')).length === 0);

// Every test hook of the plugin host (plugins.ts imports Electron, so its source is read) begins with the TEST_BUILD guard.
{
  const src = fs.readFileSync(path.resolve(__dirname, '../src/plugins.ts'), 'utf8');
  for (const name of ['evalInOverlay', 'inputInOverlay', 'overlayPid', 'crashOverlay', 'crash']) {
    const at = src.search(new RegExp(`^  ${name}\\(`, 'm'));
    const head = at < 0 ? '' : src.slice(at, at + 400);
    check(`B-hook-guard-${name}`, /if \(!TEST_BUILD\) (throw|return)/.test(head), at < 0 ? 'hook not found' : '');
  }
}

// The host guard's wiring in the plugin host (plugins.ts imports Electron, so its source is read). The pieces are unit-tested in
// selftest-hostguard; these pins keep the host calling them.
{
  const src = fs.readFileSync(path.resolve(__dirname, '../src/plugins.ts'), 'utf8');
  const body = (head: RegExp, len = 1200): string => { const at = src.search(head); return at < 0 ? '' : src.slice(at, at + len); };
  // Every scan record of an id joins (a quiet record never hides a loud one); the first record no longer wins.
  const mm = body(/^  private missingMain\(/m, 400);
  check('B-hg-scanmiss-join', /this\.scanMisses\.set\(m\.id, joinScanMiss\(this\.scanMisses\.get\(m\.id\), \{ quiet: guardQuiet\(\{ strict: m\.strict \}, this\.devReload\), name: m\.name \}\)\)/.test(mm)
    && !/if \(!this\.scanMisses\.has\(m\.id\)\)/.test(mm), mm === '' ? 'missingMain not found' : '');
  // The guard's quiet rule follows the dev reload that really runs; a product build never has it, whatever the option says.
  const ctor = body(/^  constructor\(private win: BaseWindow/m, 600);
  check('B-hg-devreload-wiring', /this\.devReload = effectiveDevReload\(opts\.devReload, TEST_BUILD\);/.test(ctor) && !/devReload \?\? true/.test(src), ctor === '' ? 'constructor not found' : '');
  // The scan trigger tells the guard with page `scan`, and the guard's quiet reads the scan record first (selftest-hostguard runs these pieces).
  check('B-hg-scan-trigger', /this\.guard\.miss\(m\.id, 'scan', m\.file\)/.test(mm));
  check('B-hg-scan-quiet', /quiet: id => \{\s*if \(this\.scanMisses\.get\(id\)\?\.quiet === true\) return true;/.test(src));
  // A plugin that starts has its main page again, so its old scan record goes; the guard's own session state stays.
  const st = body(/^  async start\(spec: Spec/m, 1500);
  check('B-hg-scanmiss-dropped-on-start', /this\.scanMisses\.delete\(manifest\.id\)/.test(st) && !/this\.guard\.forget\(manifest\.id\)/.test(st), st === '' ? 'start not found' : '');
}

suite.end();
