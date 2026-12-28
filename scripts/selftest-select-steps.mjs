// selftest-select-steps: the path -> step table of scripts/select-steps.mjs (one case per rule, an unknown path, a mixed change), the table
// against test.sh, and the go-build-windows cache key logic of scripts/test-cache.sh. Prints PASS, or one FAIL line per broken check; exit 1 on any.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL_STEPS, RULES, pluginSteps, ruleProblems, select, render, PERF_STEPS, selftestListOnly, onlySelection, GUI_FIRST, FAKE_EVE_BLOCK, TOOLCHAIN, STANDALONE, DIST_STEPS, ONLY_NEEDS, ONLY_REFUSED, TEST_SCANS, MODE_STEPS, modeSteps, testFileSteps, READERS } from './select-steps.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fails = [];
let checks = 0; // for the end line the runner requires (see host/src/selfcheck.ts)
const check = (name, ok, detail = '') => { checks++; if (!ok) fails.push(`${name}${detail ? `: ${detail}` : ''}`); };
const sel = (...p) => select(p);
const has = (r, ...steps) => steps.every(s => r.steps.includes(s));
const lacks = (r, ...steps) => steps.every(s => !r.steps.includes(s));

// --- the table ---------------------------------------------------------------------------------------------------
let r = sel('.superpowers/sdd/x/report.md', '.superpowers/y');
check('.superpowers only: just the whole-tree checks (m3)', r.mode === 'partial' && r.steps.join() === 'npm-ci,licenses,public-scan,no-names', JSON.stringify(r));
check('map change also runs licenses and no-names', has(sel('plugins/map/a.ts'), 'licenses', 'no-names') && has(sel('plugins/aichat/a.ts'), 'licenses', 'no-names') && has(sel('plugins/multiclient/a.ts'), 'licenses', 'no-names'));
check('no change: mode none', select([]).mode === 'none' && select(['', '\n']).mode === 'none');
// docs/** and *.md are inputs of real steps: a document no rule names runs the full gate
for (const p of ['docs/plan.md', 'docs/superpowers/plans/x.md', 'docs/spikes/x.md', 'docs/open_design_sync.md', 'host/src/keys/NOTES.md', 'plugins/README.md', 'packages/plugin-api/LICENSE', 'NOTICE']) {
  check(`full gate for ${p}`, sel(p).mode === 'full', sel(p).mode);
}
check('.superpowers + docs: full', sel('.superpowers/a', 'docs/a.md').mode === 'full');
// the design snapshots: selftest-parity and ui-settings read them, nothing else
r = sel('docs/open_design_sync/desktop-host-css-2026-10-21.css', 'docs/open_design_sync/x.html');
check('design snapshots: partial', r.mode === 'partial' && r.why === 'only docs/open_design_sync changed', JSON.stringify(r.mode + r.why));
check('design snapshots: parity, ui-settings, the builds, the whole-tree checks', has(r, 'selftest-parity', 'ui-settings', 'npm-ci', 'electron-binary', 'build-host', 'licenses', 'no-names'), r.steps.join());
check('design snapshots: no other GUI step, no go, no other selftest', lacks(r, 'ui-shell', 'ui-home', 'map-plugin', 'fake-eve', 'go-test', 'selftest-themes', 'selftest-hostui', 'dist-linux') && r.steps.length === 12, r.steps.join());
// the documents steps read, each with its readers
const docSteps = ['go-test', 'go-test-hooks', 'plugin-api-pack', 'selftest-minisign', 'selftest-packaging', 'selftest-themes', 'selftest-freeze', 'selftest-release', 'selftest-sign'];
const SNAPSHOT_READERS = [['docs/open_design_sync/divergence.md', ['selftest-prompts', 'selftest-sign']]]; // read inside the design-snapshots rule, not the docs rule
const DOC_READERS = [['docs/user-guide.md', ['go-test', 'go-test-hooks', 'selftest-minisign', 'selftest-packaging']], ['docs/theme-packages.md', ['selftest-themes', 'selftest-freeze']],
  ['docs/release-checklist.md', ['selftest-release', 'selftest-packaging', 'selftest-test-runner']], ['docs/platform-notes.md', ['selftest-packaging']], ['README.md', ['licenses', 'selftest-packaging', 'selftest-sign']],
  ['docs/development.md', ['selftest-packaging', 'selftest-test-runner']],
  ['packages/plugin-api/README.md', ['selftest-freeze', 'plugin-api-pack']]];
for (const [p, readers] of DOC_READERS) {
  r = sel(p);
  check(`docs: ${p} runs its readers`, r.mode === 'partial' && has(r, ...readers, ...docSteps, 'build-host', 'licenses', 'no-names'), JSON.stringify(r));
  check(`docs: ${p} runs no GUI step and no other selftest`, lacks(r, 'ui-settings', 'ui-shell', 'map-plugin', 'fake-eve', 'selftest-parity', 'selftest-hostui', 'dist-linux', 'tsc'), r.steps.join());
}
// docReads <line>: the repo-relative .md paths a selftest source line reads. Two forms: a '.md' literal inside readFileSync(...) (all its literals joined, '..' dropped), and
// path.join/path.resolve(<repo root variable>, 'a', 'b.md') (all literals joined) on a line that does not write or create; the second counts only when the file exists in the repo.
// The first argument must be the repo root (ROOT, root, repo): path.join('.claude', 'CLAUDE.md') is a path inside a temp dir, not a read of the repo's CLAUDE.md.
function docReads(line) {
  const found = [];
  if (/readFileSync/.test(line)) for (const m of line.matchAll(/readFileSync\(([^)]*\.md'[^)]*)\)/g))
    found.push([...m[1].matchAll(/'([^']*)'/g)].map(x => x[1]).filter(x => x && x !== '..' && x !== 'utf8').join('/'));
  if (!/writeFileSync|appendFileSync|mkdirSync|copyFileSync|renameSync/.test(line)) for (const m of line.matchAll(/path\.(?:join|resolve)\(\s*(?:ROOT|root|repo)\s*((?:,\s*'[^']*'\s*)+)\)/g)) {
    const rel = [...m[1].matchAll(/'([^']*)'/g)].map(x => x[1]).filter(x => x && x !== '..').join('/');
    if (rel.endsWith('.md') && fs.existsSync(path.join(root, rel))) found.push(rel);
  }
  return found;
}
// every .md a selftest reads must be a document of the table above with that selftest among its readers. Two read forms are scanned: a '.md' literal inside readFileSync(...), and a
// '<repo path>.md' literal inside path.join/path.resolve(...) on a line that does not write or create (the path lists of selftest-packaging); the second form counts only
// when the literal names a file that exists in the repo. A document read through a computed name is not seen.
{
  const selftests = [...fs.readdirSync(path.join(root, 'scripts')).filter(f => /^selftest-.*\.mjs$/.test(f)).map(f => path.join('scripts', f)),
    ...fs.readdirSync(path.join(root, 'host', 'src')).filter(f => /^selftest-.*\.ts$/.test(f)).map(f => path.join('host', 'src', f))];
  for (const f of selftests) {
    const step = path.basename(f).replace(/\.(mjs|ts)$/, '');
    if (f === path.join('scripts', 'selftest-select-steps.mjs')) continue; // the scanner holds synthetic lines for docReads
    for (const line of fs.readFileSync(path.join(root, f), 'utf8').split('\n')) {
      const found = docReads(line);
      for (const rel of found) {
        const owners = [...DOC_READERS, ...SNAPSHOT_READERS].filter(([doc]) => doc === rel || doc.endsWith(`/${rel}`) || rel.endsWith(`/${doc}`));
        check(`docs guard: ${f} reads ${rel}`, owners.some(([, rd]) => rd.includes(step)), `add ${step} to the readers of ${rel} in DOC_READERS and in the docs rule of select-steps.mjs`);
      }
    }
  }
}
// The extractor anchors on the repo root and joins every literal
check('RN-I1: path.join(repo, "docs", "platform-notes.md") reads docs/platform-notes.md', docReads("const x = path.join(repo, 'docs', 'platform-notes.md');").join() === 'docs/platform-notes.md', docReads("const x = path.join(repo, 'docs', 'platform-notes.md');").join());
check('RN-I1: path.join(ROOT, "README.md") reads README.md', docReads("fs.statSync(path.join(ROOT, 'README.md'))").join() === 'README.md');
check('RN-I1: path.join(".claude", "CLAUDE.md") (a temp-dir path) is not a read, even with a CLAUDE.md in the root', (() => {
  const f = path.join(root, 'CLAUDE.md'), had = fs.existsSync(f);
  if (!had) fs.writeFileSync(f, 'x');
  try { return docReads("for (const rel of ['CLAUDE.md', path.join('.claude', 'CLAUDE.md')]) {").length === 0; } finally { if (!had) fs.rmSync(f); }
})());
check('design snapshots: divergence.md runs selftest-prompts', has(sel('docs/open_design_sync/divergence.md'), 'selftest-prompts'));
check('design snapshots: divergence.md runs selftest-sign', has(sel('docs/open_design_sync/divergence.md'), 'selftest-sign'));
check('docs + snapshots + map: the union', has(sel('docs/user-guide.md', 'docs/open_design_sync/a.css', 'plugins/map/a.ts'), 'go-test', 'ui-settings', 'map-plugin') && sel('docs/user-guide.md', 'plugins/map/a.ts').why === 'only plugins/map + the docs that steps read changed');
check('docs + a host source: full', sel('docs/user-guide.md', 'docs/open_design_sync/a.css', 'host/src/main.ts').mode === 'full');
check('packages/plugin-api sources stay full', sel('packages/plugin-api/README.md', 'packages/plugin-api/src/index.ts').mode === 'full' && sel('packages/plugin-api/package.json').mode === 'full');
// host/package.json: narrowed only with the proof that its change stays inside scripts["test:selftests"]
check('host/package.json without the proof: full', sel('host/package.json').mode === 'full' && select(['host/package.json'], new Set(['host/package-lock.json'])).mode === 'full');
r = select(['host/package.json'], new Set(['host/package.json']));
check('host/package.json proven: every selftest and the builds', r.mode === 'partial' && has(r, 'npm-ci', 'build-cynod-product', 'build-cynod-test', 'build-host', 'licenses', 'no-names', 'selftest-portraits', 'selftest-paths', 'selftest-select-steps')
  && ALL_STEPS.filter(s => s.startsWith('selftest-')).every(s => r.steps.includes(s)), r.steps.join());
check('host/package.json proven: no GUI step, no go, no plugin build', lacks(r, 'ui-shell', 'ui-settings', 'map-plugin', 'fake-eve', 'dist-linux', 'quit-signals', 'go-test', 'plugin-map-build', 'tsc'), r.steps.join());
check('host/package.json proven + package-lock.json: full', select(['host/package.json', 'host/package-lock.json'], new Set(['host/package.json', 'host/package-lock.json'])).mode === 'full');
check('a proof for host/package.json does not cover the root package.json', select(['package.json'], new Set(['host/package.json'])).mode === 'full');
check('.superpowers + map: map only', sel('.superpowers/a', 'plugins/map/a.ts').mode === 'partial');
check('the NUL-separated form of the CLI', spawnSync(process.execPath, [path.join(root, 'scripts', 'select-steps.mjs')], { input: 'plugins/map/a.ts\0plugins/map/b.ts\0', encoding: 'utf8' }).stdout.includes('MODE partial'));

r = sel('plugins/map/src/index.ts', 'plugins/map/test/a.test.ts');
check('map only: partial', r.mode === 'partial', r.mode);
check('map only: its steps', has(r, 'npm-ci', 'build-host', 'plugin-map-build', 'plugin-map', 'map-plugin', 'map-persist', 'map-soak', 'ui-plugins'), r.steps.join());
check('map only: one dpr, no kwin, no other plugin, no go', lacks(r, 'map-plugin-dpr1.25', 'map-plugin-dpr1.5', 'map-plugin-dpr2', 'map-plugin-dpr3-text150', 'map-kwin-x11', 'plugin-aichat', 'aichat-plugin', 'multiclient-plugin', 'go-test', 'tsc', 'ui-shell', 'dist-linux'), r.steps.join());
r = sel('host/src/testmode-mapplugin.ts', '.superpowers/x.md');
check('map test mode: partial map plus selftest-paths (I4)', r.mode === 'partial' && has(r, 'map-plugin', 'selftest-paths') && lacks(r, 'plugin-aichat'), JSON.stringify(r));
check('map: selftest-map-* by prefix', has(sel('plugins/map/a.ts'), 'selftest-map-manifest', 'selftest-map-themes'));

r = sel('plugins/aichat/src/a.ts');
check('aichat only', r.mode === 'partial' && has(r, 'plugin-aichat-build', 'plugin-aichat', 'aichat-plugin', 'fitmanager') && lacks(r, 'plugin-map', 'map-plugin', 'multiclient-plugin'), r.steps.join());
r = sel('plugins/intel/src/a.ts');
check('intel only', r.mode === 'partial' && has(r, 'plugin-intel-build', 'plugin-intel', 'intel-plugin') && lacks(r, 'plugin-map', 'map-plugin', 'aichat-plugin', 'multiclient-plugin'), r.steps.join());
r = sel('plugins/fitmanager/src/a.ts');
check('fitmanager only', r.mode === 'partial' && has(r, 'plugin-fitmanager-build', 'plugin-fitmanager', 'fitmanager') && lacks(r, 'plugin-map', 'plugin-aichat', 'plugin-miningledger', 'map-plugin', 'aichat-plugin', 'multiclient-plugin', 'go-test'), r.steps.join());
check('fitmanager only: the text size steps run too (the text size test mode builds the plugin)', has(r, 'ui-text-size', 'ui-text-size-dpr1.25', 'ui-text-size-dpr2'), r.steps.join());
r = sel('plugins/assets/src/a.ts');
check('assets only (A6): its steps, selftest-bundled-grants and selftest-packaging (PK-builtin-assets reads its release folder), no other plugin', r.mode === 'partial' && has(r, 'plugin-assets-build', 'plugin-assets', 'assets-hubs', 'selftest-bundled-grants', 'selftest-packaging') && lacks(r, 'plugin-map', 'plugin-fitmanager', 'dist-linux', 'test-package-layout'), r.steps.join());
r = sel('plugins/multiclient/src/a.ts');
check('multiclient only', r.mode === 'partial' && has(r, 'plugin-multiclient-build', 'plugin-multiclient', 'fake-eve', 'multiclient-plugin', 'selftest-multiclient-manifest') && lacks(r, 'plugin-map', 'aichat-plugin'), r.steps.join());
r = sel('plugins/miningledger/src/a.ts');
check('miningledger only', r.mode === 'partial' && has(r, 'plugin-miningledger-build', 'plugin-miningledger', 'selftest-miningledger-manifest', 'miningledger-plugin') && lacks(r, 'plugin-map', 'aichat-plugin', 'multiclient-plugin', 'map-plugin'), r.steps.join());
r = sel('plugins/miningoverlay/src/a.ts');
check('miningoverlay only: its steps, no perf step, no other plugin', r.mode === 'partial' && has(r, 'plugin-miningoverlay-build', 'plugin-miningoverlay', 'selftest-manifest', 'selftest-bundled-grants', 'miningoverlay-plugin', 'miningoverlay-market') && lacks(r, 'budget-mining-overlay', 'plugin-miningledger', 'miningledger-plugin', 'plugin-map', 'aichat-plugin', 'multiclient-plugin', 'map-plugin'), r.steps.join());
r = sel('host/src/testmode-miningoverlay.ts');
check('miningoverlay test mode: the same steps', r.mode === 'partial' && has(r, 'miningoverlay-plugin', 'miningoverlay-market', 'plugin-miningoverlay-build') && lacks(r, 'miningledger-plugin', 'budget-mining-overlay'), JSON.stringify(r));
r = sel('plugins/abyss/src/a.ts');
check('abyss only: its steps, no perf step, no other plugin', r.mode === 'partial' && has(r, 'plugin-abyss-build', 'plugin-abyss', 'selftest-manifest', 'selftest-bundled-grants', 'abyss-plugin', 'abyss-market') && lacks(r, 'budget-abyss', 'plugin-miningoverlay', 'miningoverlay-plugin', 'plugin-map', 'aichat-plugin', 'multiclient-plugin', 'map-plugin'), r.steps.join());
r = sel('plugins/thera/src/a.ts');
check('thera only: its build and test steps, the manifest selftests, no other plugin', r.mode === 'partial' && has(r, 'plugin-thera-build', 'plugin-thera', 'selftest-manifest', 'selftest-bundled-grants') && lacks(r, 'plugin-abyss', 'plugin-map', 'plugin-industry-build', 'map-plugin', 'industry-wasm-build'), JSON.stringify(r));
r = sel('host/src/testmode-abyss.ts');
check('abyss test mode: the same steps', r.mode === 'partial' && has(r, 'abyss-plugin', 'abyss-market', 'plugin-abyss-build') && lacks(r, 'miningoverlay-plugin', 'budget-abyss'), JSON.stringify(r));
r = sel('plugins/map/a.ts', 'plugins/aichat/b.ts');
check('two plugins: union', r.mode === 'partial' && has(r, 'map-plugin', 'aichat-plugin') && lacks(r, 'multiclient-plugin'), r.steps.join());

// --- the fit rules ---------------------------------------------------------------------------------------------
r = sel('cynod/internal/engine/evaluate.go', 'cynod/cmd/cynod/engine.go');
check('fit engine only: partial, named', r.mode === 'partial' && r.why === 'only cynod/internal/engine changed', JSON.stringify(r));
check('fit engine: go, windows, deps, product and fit steps', has(r, 'go-vet', 'go-test', 'go-test-hooks', 'go-vet-hooks', 'go-build-windows', 'go-build-windows-hooks', 'deps-clean', 'cynod-product-no-hooks', 'selftest-fitproc', 'fit', 'fitmanager'), r.steps.join());
check('fit engine: no GUI, no other plugin, no cynod selftest, no dist', lacks(r, 'ui-shell', 'fake-eve', 'map-plugin', 'selftest-namespaces', 'selftest-cynod', 'plugin-fitmanager', 'tsc', 'dist-linux'), r.steps.join());
r = sel('host/src/fitengine.ts', 'host/src/hostapi/fitmethods.ts', 'host/src/testmode-fit.ts', 'host/test/fixtures/plugins/dev.evecyno.test.fit/main.js');
check('fit host files: partial, named', r.mode === 'partial' && r.why === 'only the host fit engine files changed', JSON.stringify(r));
check('fit host files: fit selftests, namespaces, paths, fit, build', has(r, 'selftest-fitengine', 'selftest-fitmethods', 'selftest-fitproc', 'selftest-namespaces', 'selftest-paths', 'fit', 'fitmanager', 'build-host'), r.steps.join());
check('fit host files: the source scanners run too (packaging require graph, product-source scans, selftest-*.ts scan)', has(r, 'selftest-packaging', 'selftest-files', 'selftest-hardening', 'selftest-testhelpers'), r.steps.join());
check('fit host files: the text size steps run too (testmode-textsize imports testmode-fitmanager)', has(r, 'ui-text-size', 'ui-text-size-dpr1.25', 'ui-text-size-dpr2'), r.steps.join());
check('fit host files: no go, no GUI, no plugin-fitmanager, no tsc', lacks(r, 'go-test', 'ui-shell', 'fake-eve', 'plugin-fitmanager', 'tsc'), r.steps.join());
r = sel('cynod/internal/engine/evaluate.go', 'host/src/fitengine.ts');
check('fit engine + host: the union', r.mode === 'partial' && has(r, 'go-test', 'selftest-fitengine', 'fit') && r.why.startsWith('only '), JSON.stringify(r));
// --- the dogma-wasm rules ---------------------------------------------------------------------------
r = sel('cynod/internal/engine/evaluate.go');
check('fit engine: the wasm build, oracle and js run follow the engine', has(r, 'dogma-wasm-build', 'dogma-wasm-oracle', 'dogma-wasm-gojs') && lacks(r, 'wasm-csp', 'dogma-wasm'), r.steps.join());
r = sel('packages/dogma-wasm/src/client.ts', 'cynod/cmd/dogmawasm/main.go');
check('dogma-wasm: partial, named', r.mode === 'partial' && r.why === 'only packages/dogma-wasm changed', JSON.stringify(r));
check('dogma-wasm: all five steps with the toolchain', has(r, 'dogma-wasm-build', 'dogma-wasm', 'dogma-wasm-oracle', 'dogma-wasm-gojs', 'wasm-csp', 'build-cynod-product', 'build-cynod-test', 'build-host', 'licenses', 'no-names') && lacks(r, 'fake-eve', 'go-test', 'ui-shell'), r.steps.join());
check('dogma-wasm: cynod/cmd/dogmawasm alone selects the same rule', sel('cynod/cmd/dogmawasm/x.go').why === 'only packages/dogma-wasm changed');
r = sel('host/src/testmode-wasmcsp.ts', 'host/test/fixtures/wasm-csp/dev.evecyno.wasmon/main.js');
check('wasm-csp mode and fixtures: wasm-csp with the wasm build, selftest-paths and the toolchain, no oracle', r.mode === 'partial' && r.why === 'only the wasm-csp test mode changed' && has(r, 'wasm-csp', 'dogma-wasm-build', 'selftest-paths', 'build-cynod-test', 'build-host') && lacks(r, 'dogma-wasm-oracle', 'dogma-wasm-gojs', 'fake-eve'), JSON.stringify(r));
check('--only dogma-wasm-oracle: adds the build and the toolchain', has(onlySelection(['dogma-wasm-oracle']), 'dogma-wasm-build', 'build-cynod-product', 'dogma-wasm-oracle'), JSON.stringify(onlySelection(['dogma-wasm-oracle'])));
check('--only wasm-csp: adds the wasm build and the test binary, no fake EVE', has(onlySelection(['wasm-csp']), 'dogma-wasm-build', 'build-cynod-test', 'build-host', 'wasm-csp') && lacks(onlySelection(['wasm-csp']), 'fake-eve'), JSON.stringify(onlySelection(['wasm-csp'])));
r = sel('host/src/selftest-hostguard.ts');
check('host guard selftest alone: the hostguard rule (selftest-hostguard, the GUI step), not the full gate', r.mode === 'partial' && has(r, 'selftest-hostguard', 'hostguard', 'selftest-paths', 'build-host'), JSON.stringify(r));
r = sel('host/src/testmode-type-icons.ts', 'host/test/fixtures/type-icons/dev.evecyno.typeicons/page.js');
check('type-icons mode and fixture: type-icons with selftest-paths and the host build, no fake EVE, no wasm build', r.mode === 'partial' && r.why === 'only the type-icons test mode changed' && has(r, 'type-icons', 'selftest-paths', 'build-cynod-test', 'build-host') && lacks(r, 'dogma-wasm-build', 'wasm-csp', 'fake-eve'), JSON.stringify(r));
check('--only type-icons: adds the host build and the test binary, no fake EVE', has(onlySelection(['type-icons']), 'build-cynod-test', 'build-host', 'type-icons') && lacks(onlySelection(['type-icons']), 'fake-eve', 'dogma-wasm-build'), JSON.stringify(onlySelection(['type-icons'])));
check('--only dogma-wasm: adds dogma-wasm-build', has(onlySelection(['dogma-wasm']), 'dogma-wasm-build', 'dogma-wasm'), JSON.stringify(onlySelection(['dogma-wasm'])));
check('--only plugin-industry: adds industry-wasm-build (the plugin build reads its dist)', has(onlySelection(['plugin-industry']), 'industry-wasm-build', 'plugin-industry-build', 'plugin-industry'), JSON.stringify(onlySelection(['plugin-industry'])));
check('--only budget-industry and the --perf list: add industry-wasm-build (the step builds the plugin, which reads the engine dist)', has(onlySelection(['budget-industry']), 'industry-wasm-build', 'budget-industry') && has(onlySelection(PERF_STEPS), 'industry-wasm-build', 'budget-industry'), JSON.stringify(onlySelection(['budget-industry'])));
check('--only plugin-industry-build: adds industry-wasm-build', has(onlySelection(['plugin-industry-build']), 'industry-wasm-build', 'plugin-industry-build'), JSON.stringify(onlySelection(['plugin-industry-build'])));
for (const p of ['packages/industry-wasm/src/client.ts', 'plugins/industry/src/main.ts']) { r = sel(p); check(`industry: ${p} selects the industry rule (wasm build and tests, plugin build and tests), not the full gate`, r.mode === 'partial' && r.why === 'only plugins/industry or packages/industry-wasm changed' && has(r, 'industry-wasm-build', 'industry-wasm', 'plugin-industry-build', 'plugin-industry', 'selftest-bundled-grants', 'build-host') && lacks(r, 'fake-eve', 'go-test', 'ui-shell'), JSON.stringify(r)); }
check('--only dogma-wasm-gojs: standalone, nothing else', onlySelection(['dogma-wasm-gojs']).steps.join() === 'dogma-wasm-gojs', JSON.stringify(onlySelection(['dogma-wasm-gojs'])));
for (const p of ['host/src/plugins.ts', 'host/src/rail-fit.gen.ts', 'cynod/internal/gamelog/x.go']) check(`fit: full gate for ${p}`, sel(p).mode === 'full', p);

// the test selector: its scripts, the parallel gate's scripts and the runner selftests run the three runner selftests and nothing else; test.sh and the step runner keep the full gate
for (const p of ['scripts/changed-paths.sh', 'scripts/select-steps.mjs', 'scripts/selftest-select-steps.mjs', 'scripts/selftest-test-runner.mjs', 'scripts/gate-parallel.sh', 'scripts/gate-plan.mjs', 'scripts/selftest-gate-parallel.mjs']) {
  r = sel(p);
  check(`selector: ${p} runs the three runner selftests and selftest-sign (with the host build and the whole-tree checks) only`, r.mode === 'partial' && r.steps.join() === 'npm-ci,electron-binary,licenses,selftest-select-steps,selftest-test-runner,selftest-gate-parallel,public-scan,build-cynod-product,build-cynod-test,build-host,selftest-sign,no-names', JSON.stringify(r));
}
r = sel('scripts/changed-paths.sh', 'scripts/select-steps.mjs', 'scripts/selftest-select-steps.mjs', 'scripts/selftest-test-runner.mjs', 'scripts/gate-parallel.sh', 'scripts/gate-plan.mjs', 'scripts/selftest-gate-parallel.mjs');
check('selector: all seven together stay narrow and named', r.mode === 'partial' && r.why === 'only the test selector changed' && r.steps.length === 12, JSON.stringify(r));
for (const p of ['test.sh', 'scripts/test-steps.sh', 'scripts/test-args.sh', 'scripts/selftest-other.mjs', 'scripts/changed-paths.sh.bak', 'scripts/sub/select-steps.mjs', 'scripts/test-scans.sh', 'scripts/gate-timings.tsv', 'scripts/sub/gate-plan.mjs']) check(`selector: ${p} is not narrowed`, sel(p).mode === 'full', p);
for (const p of ['scripts/public-scan.mjs', 'scripts/public-scan-allow.json', 'scripts/comments-check.mjs', 'scripts/lib/comments.mjs', 'scripts/lib/gospans/main.go', 'scripts/test-public-scan.mjs', 'scripts/test-comments-check.mjs']) {
  r = sel(p);
  check(`public scan: ${p} runs the scan, its tests and selftest-sign, not the full gate`, r.mode === 'partial' && has(r, 'public-scan', 'public-scan-test', 'selftest-sign', 'build-host') && lacks(r, 'go-test', 'fake-eve'), JSON.stringify(r));
}
check('every partial selection runs the public scan', ['plugins/map/a.ts', 'docs/themes.md', 'plugins/zz/a.ts'].every(p => has(sel(p), 'npm-ci', 'public-scan')));
check('selector + a host source: full', sel('scripts/select-steps.mjs', 'host/src/main.ts').mode === 'full' && sel('scripts/select-steps.mjs', 'test.sh').mode === 'full');

for (const p of ['host/src/main.ts', 'packages/plugin-api/src/index.ts', 'cynod/cmd/cynod/main.go', 'scripts/headless.sh', 'test.sh', 'test.ps1', 'package.json', 'something/unknown.xyz']) {
  r = sel(p);
  check(`full gate for ${p}`, r.mode === 'full' && r.steps.length === ALL_STEPS.length, r.mode);
}
r = sel('plugins/map/a.ts', 'host/src/main.ts');
check('mixed map + host: full', r.mode === 'full', r.mode);
r = sel('.superpowers/a.md', 'plugins/map/a.ts', 'cynod/go.mod');
check('mixed notes + map + cynod: full', r.mode === 'full', r.mode);
check('Windows separators', sel('plugins\\map\\a.ts').mode === 'partial' && sel('host\\src\\main.ts').mode === 'full');
check('a host file named like a plugin path is not map', sel('host/src/plugins/map/x.ts').mode === 'full');
check('render: SELECTED line first', render(sel('plugins/map/a.ts')).startsWith(`SELECTED ${sel('plugins/map/a.ts').steps.length} of ${ALL_STEPS.length} steps: `) && render(sel('test.sh')).split('\n')[1] === 'MODE full');
check('no duplicate step names', new Set(ALL_STEPS).size === ALL_STEPS.length);

// --- the generic plugins/<name>/** rule ----------------------------------------------------------------------
r = sel('plugins/zz/src/a.ts');
check('zz (no steps): COMMON + the bundled-grants selftest, and the hint to run its own tests', r.mode === 'partial' && has(r, 'licenses', 'no-names', 'selftest-bundled-grants', ...TOOLCHAIN) && r.why.includes('no test.sh steps') && r.why.includes('plugins/zz'), JSON.stringify(r));
check('pluginSteps: the name rules, `-` is the boundary', pluginSteps('zz', [...ALL_STEPS, 'plugin-zz-build', 'plugin-zz', 'plugin-zz-harness', 'zz-plugin', 'selftest-zz-manifest', 'plugin-zzz']).join()
  === ['plugin-zz-build', 'plugin-zz', 'plugin-zz-harness', 'zz-plugin', 'selftest-zz-manifest'].join(), pluginSteps('zz', [...ALL_STEPS, 'plugin-zz-build', 'plugin-zz', 'plugin-zz-harness', 'zz-plugin', 'selftest-zz-manifest', 'plugin-zzz']).join());
check('pluginSteps: a plugin without steps is empty', pluginSteps('zz').length === 0);
check('pluginSteps: ab does not take plugin-abc', !pluginSteps('ab', ['plugin-abc', 'plugin-ab']).includes('plugin-abc'));
r = sel('plugins/map/a.ts');
check('an explicit rule wins over the generic one (map keeps intel-plugin)', r.mode === 'partial' && has(r, 'intel-plugin') && r.why === 'only plugins/map changed', JSON.stringify(r));
r = sel('plugins/zz/a.ts', 'plugins/map/b.ts');
check('zz + map: the union', r.mode === 'partial' && has(r, 'map-plugin', 'licenses') && r.why.startsWith('only plugins/map + plugins/zz changed'), JSON.stringify(r));
check('zz + a host file: full', sel('plugins/zz/a.ts', 'host/src/main.ts').mode === 'full');
check('plugins/README.md stays full', sel('plugins/README.md').mode === 'full');
check('a file directly under a plugin dir name without a slash is not a plugin path', sel('plugins/zz').mode === 'full');
{
  // a synthetic plugin with steps in the real table: the generic rule adds the toolchain, its steps and fake-eve for a fake-EVE block step
  const synth = [...ALL_STEPS, 'plugin-zz-build', 'plugin-zz', 'zz-plugin'];
  check('pluginSteps (synthetic): both name forms', ['plugin-zz-build', 'plugin-zz', 'zz-plugin'].every(x => pluginSteps('zz', synth).includes(x)));
}
{
  // every plugin the host bundles keeps an explicit rule (the generic one would not know it needs, for example, the fake EVE)
  const cfg = fs.readFileSync(path.join(root, 'host', 'electron-builder.config.cjs'), 'utf8');
  const bundled = [...new Set([...cfg.matchAll(/\.\.\/plugins\/([a-z0-9-]+)\/dist\//g)].map(m => m[1]))];
  check('the bundled plugins were found (sanity)', bundled.length >= 4, bundled.join());
  for (const n of bundled) check(`bundled plugin ${n} has an explicit rule`, RULES.some(rule => rule.paths.some(re => re.test(`plugins/${n}/x.ts`))));
  const block = /for _s in (sandbox [^;]+); do sel_ok/.exec(fs.readFileSync(path.join(root, 'test.sh'), 'utf8'))?.[1].trim().split(/\s+/) ?? [];
  for (const d of fs.readdirSync(path.join(root, 'plugins'), { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name)) {
    const res = sel(`plugins/${d}/x.ts`);
    check(`plugins/${d}: partial`, res.mode === 'partial' && has(res, 'licenses', 'no-names'), JSON.stringify(res));
    check(`plugins/${d}: fake-EVE block steps come with fake-eve`, !res.steps.some(x => block.includes(x)) || res.steps.includes('fake-eve'), res.steps.join());
    for (const x of res.steps) if (ALL_STEPS.includes(`${x}-build`)) check(`plugins/${d}: ${x} comes with ${x}-build`, res.steps.includes(`${x}-build`), res.steps.join());
    if (pluginSteps(d).length && !bundled.includes(d)) check(`plugins/${d}: its steps and the toolchain`, has(res, ...pluginSteps(d), ...TOOLCHAIN), res.steps.join());
  }
}

// --- the table against test.sh (a renamed or removed step must not leave a dead entry) ------------------------------
const testSh = fs.readFileSync(path.join(root, 'test.sh'), 'utf8');
for (const s of ALL_STEPS) {
  // generated names: selftest-<t> and map-plugin-dpr<d> come from loops in test.sh
  const probe = s.startsWith('selftest-') && s !== 'selftest-select-steps' && s !== 'selftest-test-runner' && s !== 'selftest-gate-parallel' && s !== 'selftest-owner-build' ? s.slice('selftest-'.length) : s.startsWith('map-plugin-dpr') ? 'map-plugin-dpr' : s.startsWith('ui-text-size-dpr') ? 'ui-text-size-dpr' : s;
  check(`test.sh names step ${s}`, new RegExp(`(^|[^A-Za-z0-9-])${probe.replace(/[.]/g, '\\.')}([^A-Za-z0-9-]|$)`, 'm').test(testSh));
}

// Every host/scripts/test-*.mjs is run by a step: test.sh names the file, or an npm script of host/package.json that test.sh runs does. One that nothing runs rots unseen.
{
  const npmScripts = Object.entries(JSON.parse(fs.readFileSync(path.join(root, 'host', 'package.json'), 'utf8')).scripts);
  const cmds = testSh.split('\n').filter(l => !/^\s*#/.test(l)).join('\n');
  for (const f of fs.readdirSync(path.join(root, 'host', 'scripts')).filter(x => /^test-.*\.mjs$/.test(x)))
    check(`a step runs host/scripts/${f}`, cmds.includes(`host/scripts/${f}`) || npmScripts.some(([n, c]) => c.includes(`scripts/${f}`) && new RegExp(`run "?${n}(?![\\w:.-])`).test(cmds)));
}

{ // industry-builds: the plugin, the engine package and the eye tools run the walk of the five builds
  for (const f of ['plugins/industry/x.ts', 'packages/industry-wasm/x.ts', 'tools/industry-eye/builds.json', 'host/src/testmode-industry-builds.ts']) {
    check(`industry-builds: ${f} selects it`, has(sel(f), 'industry-builds'), `${sel(f).mode} ${sel(f).why}`);
  }
  const eye = sel('tools/industry-eye/server.mjs');
  check('industry-builds: a change to the eye tools is not the full gate', eye.mode !== 'full' && has(eye, 'industry-wasm-build'), `${eye.mode} ${eye.why}`);
}

// --- the Industry layout step ------------------------------------------------------------------------------------------
{
  for (const p of ['tools/industry-eye/server.mjs', 'host/src/testmode-industry-layout.ts', 'host/src/testmode-industry-world.ts', 'host/src/testmode-layout-rules.ts', 'plugins/industry/static/main.css']) {
    const s = sel(p);
    check(`${p} selects the four industry-layout parts and not the full gate`, s.mode !== 'full' && ['wide', '560', '420', 'light'].every((n) => has(s, `industry-layout-${n}`)) && has(s, 'industry-wasm-build'), `${s.mode} ${s.why}`);
  }
}

{ // industry-time: what industry-builds runs on, without the eye tools' own tests; the step measures time, so it needs the engine's wasm
  for (const f of ['plugins/industry/x.ts', 'packages/industry-wasm/x.ts', 'tools/industry-eye/builds.json', 'host/src/testmode-industry-time.ts']) {
    check(`industry-time: ${f} selects it`, has(sel(f), 'industry-time'), `${sel(f).mode} ${sel(f).why}`);
  }
  const only = onlySelection(['industry-time']).steps ?? [];
  check('industry-time: --only brings the wasm build', only.includes('industry-wasm-build'), only.join());
}

// --- test files loaded or read by name ---------------------------------------------------------------------------------
{
  const steps = f => sel(`host/src/${f}.ts`);
  check('by name: a preload the sandbox watch registers for every mode runs the full gate', steps('testmode-sandboxpreload').mode === 'full', steps('testmode-sandboxpreload').why);
  for (const [f, want] of [['testmode-industry-eye', 'eye-longtask'], ['testmode-industry-world', 'eye-longtask'], ['testmode-gamelog-gen', 'plugin-miningledger'], ['testmode-budgetindustry', 'plugin-industry'],
    ['testmode-store-envprobe', 'store'], ['testmode-e2e', 'no-fake-tokens'], ['testmode-fitmanager', 'industry-ai'], ['selftest-tray', 'selftest-select-steps']]) {
    check(`by name: ${f}.ts selects ${want}`, has(steps(f), want), `${steps(f).mode} ${steps(f).why}`);
  }
  for (const [f, list] of Object.entries(READERS)) check(`READERS ${f}: the file exists and every entry is a step`, fs.existsSync(path.join(root, 'host', 'src', `${f}.ts`)) && list.every(x => ALL_STEPS.includes(x)));
  const tracked = spawnSync('git', ['ls-files', '-z', '--', 'host/scripts', 'plugins', 'packages', 'tools', 'scripts', 'cynod'], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 })
    .stdout.split('\0').filter(f => /\.(m?[jt]s|go|sh|py)$/.test(f) && !/^scripts\/(selftest-)?select-steps\.mjs$/.test(f));
  check('by name: the tree outside host/src is listed', tracked.length > 100, `${tracked.length}`);
  for (const f of tracked) {
    let body;
    try { body = fs.readFileSync(path.join(root, f), 'utf8'); } catch { continue; } // deleted in the working tree
    for (const m of body.matchAll(/['"`][^'"`\n]*?((?:testmode|selftest)-[a-z0-9-]+)\.ts['"`]/g)) {
      if (fs.existsSync(path.join(root, 'host', 'src', `${m[1]}.ts`))) check(`by name: ${f} reads ${m[1]}.ts, so READERS names it`, m[1] in READERS);
    }
  }
}

// --- dogma-wasm-oracle: it runs only when its inputs changed (scripts/test-cache.sh), or with --nightly ---------------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-selftest-oracle-'));
  const put = (f, body) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), body); };
  put('cynod/go.mod', 'module x\n\ngo 1.22\n');
  put('cynod/go.sum', '');
  put('cynod/internal/engine/e.go', 'package engine\n');
  put('cynod/internal/other/o.go', 'package other\n');
  put('cynod/cmd/dogmawasm/main.go', 'package main\n\nimport _ "x/internal/engine"\n\nfunc main() {}\n');
  put('cynod/cmd/cynod/main.go', 'package main\n\nfunc main() {}\n');
  put('cynod/cmd/cynod/engine.go', 'package main\n');
  put('packages/dogma-wasm/package.json', '{}\n');
  put('packages/dogma-wasm/tsconfig.json', '{}\n');
  for (const d of ['src', 'scripts', 'test']) put(`packages/dogma-wasm/${d}/a.mjs`, '1\n');
  const key = () => spawnSync('bash', ['-c', `. '${path.join(root, 'scripts', 'test-cache.sh')}'; dogma_oracle_key`], { cwd: fs.realpathSync(dir), encoding: 'utf8', env: { ...process.env, GOWORK: 'off', GOFLAGS: '' } }).stdout.trim();
  let last = key();
  check('oracle key is a sha256', /^[0-9a-f]{64}$/.test(last), last);
  check('oracle key: the same inputs give the same key', key() === last);
  put('cynod/internal/other/o.go', 'package other // changed\n');
  put('packages/dogma-wasm/build/dist/dogma.wasm', 'x');
  check('oracle key: a package neither side compiles and the build output do not count', key() === last);
  for (const [f, body] of [['cynod/internal/engine/e.go', 'package engine // 2\n'], ['cynod/internal/engine/testdata/fits/a.eft', 'a\n'], ['cynod/cmd/dogmawasm/main.go', 'package main\n\nimport _ "x/internal/engine"\n\nfunc main() { _ = 2 }\n'], ['cynod/cmd/cynod/engine.go', 'package main // 2\n'], ['cynod/go.sum', 'data v2\n'], ['packages/dogma-wasm/test/a.mjs', '2\n']]) {
    put(f, body);
    const next = key();
    check(`oracle key: ${f} changes it`, /^[0-9a-f]{64}$/.test(next) && next !== last, next);
    last = next;
  }
  fs.rmSync(path.join(dir, 'cynod', 'go.sum'));
  check('oracle key: a missing input gives no key (the oracle runs)', key() === '');
  fs.rmSync(dir, { recursive: true, force: true });
  const tsh = fs.readFileSync(path.join(root, 'test.sh'), 'utf8');
  check('test.sh: the oracle goes through the cache, skips only without --nightly, records only a PASS', tsh.includes('if (( built )); then run_dogma_oracle; else') && /\(\( ! NIGHTLY \)\) && \[ -n "\$key" \] && cache_hit/.test(tsh) && /\[ "\$VERDICT" = PASS \] && \[ -n "\$key" \] && cache_store/.test(tsh));
}

// --- go-build-windows cache key (scripts/test-cache.sh) in a scratch repository --------------------------------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-selftest-select-'));
const sh = (script, cwd = tmp) => spawnSync('bash', ['-c', `set -e; . '${path.join(root, 'scripts', 'test-cache.sh')}'; ${script}`], { cwd, encoding: 'utf8' });
try {
  const g = a => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { cwd: tmp, encoding: 'utf8' });
  g(['init', '-q']);
  fs.mkdirSync(path.join(tmp, 'cynod', 'cmd'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'host'));
  fs.writeFileSync(path.join(tmp, 'cynod', 'go.mod'), 'module x\n');
  fs.writeFileSync(path.join(tmp, 'cynod', 'cmd', 'a.go'), 'package main\n');
  fs.writeFileSync(path.join(tmp, 'host', 'a.ts'), '1\n');
  g(['add', '.']); g(['commit', '-qm', 'init']);
  const key = (extra = 'go1') => sh(`cache_key '${extra}' cynod`).stdout.trim();
  const k1 = key();
  check('key is a sha256', /^[0-9a-f]{64}$/.test(k1), k1);
  check('key is stable', key() === k1);
  fs.writeFileSync(path.join(tmp, 'host', 'a.ts'), '2\n');
  check('key ignores files outside cynod/', key() === k1);
  fs.writeFileSync(path.join(tmp, 'cynod', 'cmd', 'a.go'), 'package main // edited, not staged\n');
  const k2 = key();
  check('key changes on an unstaged edit', k2 !== k1);
  fs.writeFileSync(path.join(tmp, 'cynod', 'new.go'), 'package main\n');
  check('key changes on a new untracked file', key() !== k2);
  fs.rmSync(path.join(tmp, 'cynod', 'new.go'));
  check('key returns when the edit is undone', (fs.writeFileSync(path.join(tmp, 'cynod', 'cmd', 'a.go'), 'package main\n'), key() === k1));
  check('key changes with the Go version text', key('go2') !== k1);
  fs.mkdirSync(path.join(tmp, 'cynod', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(tmp, '.gitignore'), 'bin/\n');
  fs.writeFileSync(path.join(tmp, 'cynod', 'bin', 'out'), 'binary\n');
  check('key ignores ignored files (bin/)', key() === k1);

  // The key never fails open. No files under the path, or a missing path: no key at all (empty output, status 1).
  const none = sh("cache_key go1 nodir; echo \"rc=$?\"");
  check('missing directory: no key', /^rc=1\n?$/.test(none.stdout) || none.status !== 0, JSON.stringify(none.stdout));
  fs.mkdirSync(path.join(tmp, 'emptydir'));
  const empty = sh("k=$(cache_key go1 emptydir) && echo \"key=$k\" || echo none");
  check('empty directory: no key', empty.stdout.trim() === 'none', empty.stdout);
  // independent of git: a plain directory (no .git) gives a key that follows the content
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-selftest-plain-'));
  try {
    fs.mkdirSync(path.join(plain, 'cynod'));
    fs.writeFileSync(path.join(plain, 'cynod', 'a.go'), 'one\n');
    const pk = () => sh("cache_key go1 cynod", plain).stdout.trim();
    const p1 = pk();
    fs.writeFileSync(path.join(plain, 'cynod', 'a.go'), 'two\n');
    check('no git: key still follows the content', /^[0-9a-f]{64}$/.test(p1) && pk() !== p1, p1);
  } finally { fs.rmSync(plain, { recursive: true, force: true }); }
  fs.writeFileSync(path.join(tmp, 'cynod', '.hidden.go'), 'package main\n');
  check('a dotfile counts', key() !== k1);
  fs.rmSync(path.join(tmp, 'cynod', '.hidden.go'));

  fs.symlinkSync('a.go', path.join(tmp, 'cynod', 'cmd', 'link.go'));
  check('a symlink under the directory: no key (m6)', sh("k=$(cache_key go1 cynod) && echo \"key=$k\" || echo none").stdout.trim() === 'none');
  fs.rmSync(path.join(tmp, 'cynod', 'cmd', 'link.go'));
  check('a symlink under bin/ is ignored with the rest of bin/', (fs.symlinkSync('x', path.join(tmp, 'cynod', 'bin', 'l')), key() === k1));
  fs.rmSync(path.join(tmp, 'cynod', 'bin', 'l'));

  const kf = path.join(tmp, 'tmp', 'test-cache', 'go-build-windows.key');
  const hit = k => sh(`cache_hit '${kf}' '${k}'`).status === 0;
  check('no key file: no hit', !hit(k1));
  check('store writes "<key> 0"', sh(`cache_store '${kf}' '${k1}'`).status === 0 && fs.readFileSync(kf, 'utf8') === `${k1} 0\n`);
  check('same key: hit', hit(k1));
  check('other key: no hit', !hit(k2));
  check('empty key: no hit', !hit(''));
  fs.writeFileSync(kf, `${k1} 1\n`);
  check('earlier result not PASS: no hit', !hit(k1));
  fs.writeFileSync(kf, `${k1}\n`);
  check('status missing: no hit', !hit(k1));
  fs.writeFileSync(kf, '');
  check('empty key file: no hit', !hit(k1));
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }

// --- changed_paths: the real git commands on a scratch repository (renames included) --------------------------------------------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-selftest-paths-'));
  const lib = path.join(root, 'scripts', 'changed-paths.sh');
  const git = a => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { cwd: dir, encoding: 'utf8' });
  const paths = () => spawnSync('bash', ['-c', `. '${lib}'; changed_paths base`], { cwd: dir, encoding: 'utf8' }).stdout.split('\0').filter(Boolean);
  const verdict = () => select(paths()).mode;
  try {
    git(['init', '-q', '-b', 'main']);
    fs.mkdirSync(path.join(dir, 'host', 'src'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'plugins', 'map', 'src'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'docs'));
    const body = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n') + '\n';
    for (const f of ['host/src/util.ts', 'host/src/other.ts', 'plugins/map/src/keep.ts', 'docs/a.md']) fs.writeFileSync(path.join(dir, f), body);
    git(['add', '.']); git(['commit', '-qm', 'base']); git(['branch', 'base']);
    check('clean tree: no paths', paths().length === 0 && verdict() === 'none', paths().join());
    git(['mv', 'host/src/util.ts', 'plugins/map/src/util.ts']); git(['commit', '-qm', 'rename host -> map']);
    check('committed rename host -> map lists both sides', paths().includes('host/src/util.ts') && paths().includes('plugins/map/src/util.ts'), paths().join());
    check('committed rename host -> map: full gate', verdict() === 'full', verdict());
    git(['reset', '-q', '--hard', 'base']);
    git(['mv', 'host/src/other.ts', 'docs/other.md']); git(['commit', '-qm', 'rename host -> docs']);
    check('committed rename host -> docs: full gate', verdict() === 'full', verdict());
    git(['reset', '-q', '--hard', 'base']);
    git(['mv', 'host/src/util.ts', 'plugins/map/src/util.ts']);
    check('staged rename host -> map: full gate', verdict() === 'full', paths().join());
    git(['reset', '-q', '--hard', 'base']);
    fs.writeFileSync(path.join(dir, 'plugins', 'map', 'src', 'keep.ts'), body + 'more\n');
    fs.writeFileSync(path.join(dir, 'plugins', 'map', 'src', 'é ü.ts'), body);
    check('unstaged edit + untracked non-ASCII name with a space: map only', verdict() === 'partial' && paths().includes('plugins/map/src/é ü.ts'), paths().join());
    git(['reset', '-q', '--hard', 'base']);
    fs.rmSync(path.join(dir, 'plugins', 'map', 'src', 'é ü.ts'), { force: true });
    // The repository's own .gitignore hides tmp/ and node_modules/; .git/info/exclude is honoured too (tool files such as .gitnexusrc live there)
    fs.writeFileSync(path.join(dir, '.gitignore'), 'tmp/\nnode_modules/\n'); git(['add', '.gitignore']); git(['commit', '-qm', 'ignore']); git(['branch', '-f', 'base']);
    fs.appendFileSync(path.join(dir, '.git', 'info', 'exclude'), '.gitnexusrc\nhost/src/hidden.ts\n');
    fs.writeFileSync(path.join(dir, '.gitnexusrc'), '{}\n');
    fs.writeFileSync(path.join(dir, 'host', 'src', 'hidden.ts'), body);
    fs.mkdirSync(path.join(dir, 'tmp')); fs.writeFileSync(path.join(dir, 'tmp', 'log.txt'), 'x');
    fs.mkdirSync(path.join(dir, 'host', 'node_modules', 'p'), { recursive: true }); fs.writeFileSync(path.join(dir, 'host', 'node_modules', 'p', 'i.js'), 'x');
    const stampPaths = () => spawnSync('bash', ['-c', `. '${lib}'; changed_paths "$(git rev-parse base)" stamp`], { cwd: dir, encoding: 'utf8' }).stdout.split('\0').filter(Boolean);
    check('a file listed only in .git/info/exclude is not a change (.gitnexusrc)', !paths().includes('.gitnexusrc') && !paths().includes('host/src/hidden.ts') && paths().length === 0 && verdict() === 'none', paths().join());
    check('stamp kind: a file listed only in .git/info/exclude is not a change', stampPaths().length === 0, stampPaths().join());
    check('tmp/ and node_modules/ stay invisible (m2)', !paths().some(p => p.startsWith('tmp/') || p.includes('node_modules')), paths().join());
    fs.writeFileSync(path.join(dir, 'host', 'src', 'visible.ts'), body);
    check('an untracked file that no exclude names is still seen (normal and stamp)', paths().includes('host/src/visible.ts') && stampPaths().includes('host/src/visible.ts') && verdict() === 'full', paths().join());
    fs.rmSync(path.join(dir, 'host', 'src', 'visible.ts'));
    // a worktree's host/node_modules is a symlink, which a directory-only pattern (`node_modules/`) does not match: use the repository's real .gitignore
    fs.rmSync(path.join(dir, 'host', 'node_modules'), { recursive: true, force: true });
    fs.copyFileSync(path.join(root, '.gitignore'), path.join(dir, '.gitignore')); git(['add', '.gitignore']); git(['commit', '-qm', 'real gitignore']); git(['branch', '-f', 'base']);
    const nmTarget = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-selftest-nm-'));
    fs.symlinkSync(nmTarget, path.join(dir, 'host', 'node_modules'));
    check('a symlinked host/node_modules is ignored by the real .gitignore', !paths().some(p => p.includes('node_modules')), paths().join());
    fs.rmSync(nmTarget, { recursive: true, force: true });
    git(['reset', '-q', '--hard', 'base']);
    check('unknown base: the command fails (test.sh then runs everything)', spawnSync('bash', ['-c', `. '${lib}'; changed_paths nosuchbase >/dev/null 2>&1`], { cwd: dir }).status !== 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// --- changed_base and record_green: the default base of --changed is the last green full run, else HEAD ---------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-selftest-base-'));
  const lib = path.join(root, 'scripts', 'changed-paths.sh');
  const stamp = path.join(dir, 'tmp', 'test-cache', 'last-green');
  const git = a => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { cwd: dir, encoding: 'utf8' });
  const sh = script => spawnSync('bash', ['-c', `. '${lib}'; ${script}`], { cwd: dir, encoding: 'utf8' });
  const base = explicit => { const r = sh(`changed_base '${explicit}' '${stamp}'; echo "$CHANGED_BASE"; echo "$CHANGED_BASE_WHY"`).stdout.split('\n'); return { base: r[0], why: r[1] }; };
  const paths = b => sh(`changed_paths '${b}'`).stdout.split('\0').filter(Boolean);
  const head = () => git(['rev-parse', 'HEAD']).stdout.trim();
  const put = (f, t = 'x\n') => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); };
  try {
    git(['init', '-q', '-b', 'main']);
    put('.gitignore', 'tmp/\n'); put('host/src/other.ts'); put('plugins/map/src/a.ts');
    git(['add', '.']); git(['commit', '-qm', 'base']);
    let b = base('');
    check('no stamp: base HEAD, why says no green full run', b.base === 'HEAD' && b.why.startsWith('no green full run recorded in this checkout'), JSON.stringify(b));
    check('no stamp, clean tree (a lane right after a commit): nothing changed, mode none', paths('HEAD').length === 0 && select(paths('HEAD')).mode === 'none', paths('HEAD').join());
    const A = head();
    check('record_green writes the id and a newline', sh(`record_green '${stamp}' ${A}`).status === 0 && fs.readFileSync(stamp, 'utf8') === `${A}\n`);
    put('plugins/map/src/b.ts'); git(['add', '.']); git(['commit', '-qm', 'b']);
    b = base('');
    check('stamp A: base A, why names the 12 hex and the date', b.base === A && b.why.startsWith(`the last green full run of this checkout (${A.slice(0, 12)}, `), JSON.stringify(b));
    check('stamp A, commit B: only B\'s path is listed', paths(A).join() === 'plugins/map/src/b.ts', paths(A).join());
    put('host/src/other.ts', 'edited\n');
    check('stamp A, then an uncommitted edit: listed too (Review Focus 1)', paths(A).includes('host/src/other.ts') && paths(A).includes('plugins/map/src/b.ts'), paths(A).join());
    git(['checkout', '-q', '--', 'host/src/other.ts']);
    const gone = '0'.repeat(40);
    for (const [name, content, wantGone] of [['40 zeros', `${gone}\n`, true], ['garbage', 'garbage\n', false], ['an empty file', '', false], ['a 39-hex line', `${A.slice(0, 39)}\n`, false]]) {
      fs.mkdirSync(path.dirname(stamp), { recursive: true }); fs.writeFileSync(stamp, content);
      b = base('');
      check(`stamp ${name}: base HEAD, no error${wantGone ? ', why says the commit is gone' : ''}`, b.base === 'HEAD' && b.why.startsWith('no green full run recorded') && b.why.includes('gone') === wantGone, JSON.stringify(b));
    }
    // a stamp that is no ancestor of HEAD (reset, branch switch, amended commit): the stamp tree against the working tree, not the merge base
    put('host/src/a.ts', 'stamped\n'); git(['add', '.']); git(['commit', '-qm', 'a']);
    const S = head();
    sh(`record_green '${stamp}' ${S}`);
    git(['reset', '-q', '--hard', 'HEAD~1']);
    b = base('');
    check('stamp not an ancestor of HEAD (reset --hard): base is the stamp, kind stamp', b.base === S && sh(`changed_base '' '${stamp}'; echo "$CHANGED_BASE_KIND"`).stdout.trim() === 'stamp', JSON.stringify(b));
    check('stamp not an ancestor of HEAD: the file the reset dropped is listed', sh(`changed_paths '${S}' stamp`).stdout.split('\0').includes('host/src/a.ts'), sh(`changed_paths '${S}' stamp`).stdout);
    check('an explicit ref keeps the merge-base meaning (the dropped commit is not listed)', !sh(`changed_paths '${S}'`).stdout.split('\0').includes('host/src/a.ts'));
    sh(`record_green '${stamp}' ${A}`);
    b = base('main');
    check('explicit main: base main, why given', b.base === 'main' && b.why === 'given', JSON.stringify(b));
    fs.mkdirSync(path.dirname(stamp), { recursive: true }); fs.writeFileSync(stamp, `${A}\n`);
    const r = sh(`record_green '${stamp}' nothex`);
    check('record_green of a non-hex id: status 1, stamp unchanged', r.status === 1 && fs.readFileSync(stamp, 'utf8') === `${A}\n`, `${r.status}`);
    fs.rmSync(path.join(dir, 'tmp'), { recursive: true, force: true });
    check('record_green creates the directory', sh(`record_green '${stamp}' ${A}`).status === 0 && fs.existsSync(stamp));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// --- selftestListOnly and the CLI's --base on a scratch repository: only a change inside scripts["test:selftests"] narrows host/package.json ------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-selftest-pkg-'));
  const git = a => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { cwd: dir, encoding: 'utf8' });
  const pkgFile = path.join(dir, 'host', 'package.json');
  const pkg = { name: 'h', version: '1.0.0', main: 'dist/main.js', scripts: { build: 'tsc', 'test:ui': 'electron . --test=ui', 'test:selftests': 'node a.js && node b.js' }, devDependencies: { typescript: '5.0.0' } };
  const write = j => fs.writeFileSync(pkgFile, typeof j === 'string' ? j : JSON.stringify(j, null, 2) + '\n');
  const edit = f => { const j = structuredClone(pkg); f(j); write(j); };
  const cli = (input, ...args) => spawnSync(process.execPath, [path.join(root, 'scripts', 'select-steps.mjs'), ...args], { cwd: dir, input, encoding: 'utf8' });
  try {
    git(['init', '-q', '-b', 'main']);
    fs.mkdirSync(path.join(dir, 'host'));
    write(pkg); git(['add', '.']); git(['commit', '-qm', 'base']); git(['branch', 'base']);
    check('pkg: unchanged file is proven (nothing outside the list differs)', selftestListOnly('base', dir));
    edit(j => { j.scripts['test:selftests'] += ' && node c.js'; });
    check('pkg: unstaged edit of test:selftests only: proven', selftestListOnly('base', dir));
    check('pkg: CLI --base: partial', cli('host/package.json\0', '--base', 'base').stdout.includes('MODE partial'), cli('host/package.json\0', '--base', 'base').stdout.split('\n')[0]);
    check('pkg: CLI without --base: full', cli('host/package.json\0').stdout.includes('MODE full'));
    check('pkg: CLI --base, the lock changed too: full', cli('host/package.json\0host/package-lock.json\0', '--base', 'base').stdout.includes('MODE full'));
    check('pkg: CLI refuses an unknown argument', cli('host/package.json\0', '--bsae', 'base').status === 2 && cli('host/package.json\0', '--base').status === 2);
    git(['commit', '-qam', 'list']);
    write(JSON.stringify(JSON.parse(fs.readFileSync(pkgFile, 'utf8'))) + '\n'); // committed list change, then a whitespace-only rewrite
    check('pkg: committed list change plus reformatting: proven', selftestListOnly('base', dir));
    git(['reset', '-q', '--hard', 'base']);
    for (const [name, f] of [['a dependency', j => { j.devDependencies.typescript = '5.1.0'; }], ['another script', j => { j.scripts['test:ui'] += ' --x'; }], ['a new script', j => { j.scripts['test:new'] = 'x'; }],
      ['the version', j => { j.version = '1.0.1'; }], ['main', j => { j.main = 'x.js'; }], ['a new top-level key', j => { j.build = {}; }], ['the list removed with another script', j => { delete j.scripts['test:selftests']; delete j.scripts.build; }],
      ['the list plus a dependency', j => { j.scripts['test:selftests'] = 'x'; j.devDependencies.electron = '1.0.0'; }], ['key order', j => { const { name, ...rest } = j; Object.keys(j).forEach(k => delete j[k]); Object.assign(j, rest, { name }); }]]) {
      edit(f);
      check(`pkg: ${name} changed: not proven`, !selftestListOnly('base', dir));
    }
    check('pkg: CLI --base, a dependency changed: full', cli('host/package.json\0', '--base', 'base').stdout.includes('MODE full'));
    write('{ not json');
    check('pkg: unparsable file: not proven', !selftestListOnly('base', dir));
    write('[]');
    check('pkg: not an object: not proven', !selftestListOnly('base', dir));
    fs.rmSync(pkgFile);
    check('pkg: deleted file: not proven', !selftestListOnly('base', dir));
    git(['reset', '-q', '--hard', 'base']);
    // a stamp that is no ancestor of HEAD: the file is compared with the stamp's own copy, not with the merge base (which would hide the stamp's dependency bump)
    edit(j => { j.devDependencies.electron = '2.0.0'; }); git(['commit', '-qam', 'bump']);
    const S = git(['rev-parse', 'HEAD']).stdout.trim();
    git(['reset', '-q', '--hard', 'base']);
    edit(j => { j.scripts['test:selftests'] += ' && node c.js'; });
    check('pkg: stamp with a dependency bump, reset, list edited: not proven (stamp kind)', !selftestListOnly(S, dir, 'stamp'));
    check('pkg: the same base as a given ref (merge base): proven', selftestListOnly(S, dir, 'given'));
    check('pkg: CLI --base-kind stamp: full', cli('host/package.json\0', '--base', S, '--base-kind', 'stamp').stdout.includes('MODE full'), cli('host/package.json\0', '--base', S, '--base-kind', 'stamp').stdout.split('\n')[0]);
    write(pkg); edit(j => { j.devDependencies.electron = '2.0.0'; j.scripts['test:selftests'] += ' && node c.js'; });
    check('pkg: stamp, working tree equals the stamp apart from the list: proven', selftestListOnly(S, dir, 'stamp'));
    check('pkg: CLI refuses an unknown --base-kind', cli('host/package.json\0', '--base', S, '--base-kind', 'x').status === 2);
    git(['reset', '-q', '--hard', 'base']);
    check('pkg: unknown base: not proven', !selftestListOnly('nosuchbase', dir) && cli('host/package.json\0', '--base', 'nosuchbase').stdout.includes('MODE full'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// --- parse_selection: test.sh reads the selector strictly; anything unexpected runs everything ----------------------
{
  const parse = out => {
    const r = spawnSync('bash', ['-c', `. '${path.join(root, 'scripts', 'changed-paths.sh')}'; parse_selection "$1"; echo "ALL=$SEL_ALL STEPS=[$SEL_STEPS] BAD=[$SEL_BAD]"`, '_', out], { encoding: 'utf8' });
    return r.stdout.trim();
  };
  const head = 'SELECTED 2 of 163 steps: x';
  const head3 = 'SELECTED 3 of 163 steps: x';
  check('parse: partial', parse(`${head}\nMODE partial\nSTEP a-b\nSTEP c.d\n`) === 'ALL=0 STEPS=[ a-b c.d ] BAD=[]', parse(`${head}\nMODE partial\nSTEP a-b\nSTEP c.d\n`));
  check('parse: full', parse(`${head}\nMODE full\n`) === 'ALL=1 STEPS=[] BAD=[]');
  check('parse: none', parse(`${head}\nMODE none\n`) === 'ALL=0 STEPS=[] BAD=[]');
  for (const [name, out] of [['empty output', ''], ['a stray line before SELECTED', `debug\n${head}\nMODE full\n`], ['CRLF line endings', `${head}\r\nMODE full\r\n`],
    ['an unknown MODE', `${head}\nMODE maybe\n`], ['partial without steps', `${head}\nMODE partial\n`], ['an extra line after full', `${head}\nMODE full\nSTEP a\n`],
    ['a SELECTED count that is not the STEP count (m5)', `${head3}\nMODE partial\nSTEP a\nSTEP b\n`], ['MODE neutral is gone', `${head}\nMODE neutral\n`], ['a bad step name', `${head}\nMODE partial\nSTEP a b\n`], ['no SELECTED line', 'MODE full\n'], ['a STEP before partial is known', `${head}\nSTEP a\nMODE partial\n`]]) {
    const v = parse(out);
    check(`parse: ${name} runs everything`, v.startsWith('ALL=1 STEPS=[] BAD=[') && !v.endsWith('BAD=[]'), v);
  }
}

// --- every step test.sh can run is in the table, and the table has no dead entry ----------------------------------
// test.sh has no step registry, so the steps are read from its source: a step name is the first argument of run, run_long, run_go, run_test, run_lim <limit>,
// pass, fail, skip or sel_ok, in any position a command can stand (after if, elif, !, then, ;, &&, ...). A name like "map-plugin-dpr$d" or
// "appimage-$m" is expanded with the values of its `for d in ...; do` loop. scanSteps is tried on mutated snippets first, so it cannot go blind quietly.
const scanSteps = text => {
  const code = text.split('\n').filter(l => !/^\s*#/.test(l)).join('\n');
  const found = new Set();
  const lead = String.raw`(?:^|[;&|(!{]|\b(?:then|else|elif|if|while|until|do))\s*(?:!\s*)?(?:\w+=\S+\s+)*`;
  const re = new RegExp(`${lead}(?:(?:run|run_long|run_go|run_test|pass|fail|skip|sel_ok)|run_lim\\s+(?:"[^"]*"|\\S+))\\s+"?([a-z][a-z0-9-]*)(?:\\$\\{?(\\w+)\\}?)?(?=["\\s;]|$)`, 'gm');
  for (const m of code.matchAll(re)) {
    if (!m[2]) { found.add(m[1]); continue; }
    const loop = new RegExp(`for ${m[2]} in ([^;]+); do`).exec(code);
    for (const v of loop ? loop[1].trim().split(/\s+/) : []) found.add(`${m[1]}${v}`);
    if (!loop) found.add(`${m[1]}$${m[2]}`); // an unknown family: reported as missing
  }
  return found;
};
{
  const sc = scanSteps;
  const mut = (name, snippet, want) => check(`scan sees ${name}`, want.every(n => sc(snippet).has(n)), [...sc(snippet)].join());
  mut('run_go X', 'run_go zz-go go x', ['zz-go']);
  mut('if run_long X then run Y', 'if run_long zz-a npm x; then run zz-b y; else skip zz-b "c"; fi', ['zz-a', 'zz-b']);
  mut('elif run_test X', 'if a; then :\n  elif run_test zz-c npm z; then :; fi', ['zz-c']);
  mut('! run X', 'if ! run zz-d x; then :; fi', ['zz-d']);
  mut('run_lim "$LIMIT" X', 'run_lim "$LIMIT" zz-e cmd', ['zz-e']);
  mut('run_lim 800 X', 'run_lim 800 zz-f cmd', ['zz-f']);
  mut('an env prefix', 'FOO=1 BAR=2 run_test zz-g cmd', ['zz-g']);
  mut('a loop family with a new value', 'for d in 1.25 1.75; do run_test "zz-dpr$d" x; done', ['zz-dpr1.25', 'zz-dpr1.75']);
  mut('after a pipe or &&', 'a && run zz-h b || skip zz-i "x"', ['zz-h', 'zz-i']);
  check('scan ignores comments', !sc('# run zz-comment x\n  # if run_long zz-comment2 y').size);
}
{
  const found = scanSteps(testSh);
  const known = new Set(ALL_STEPS);
  const ignorable = new Set(['gui', 'loadtest-contributions', 'loadtest-mapservice']); // opt-in (EVECYNO_LOAD_TESTS=1) or a message word, not a step in a normal run
  const missing = [...found].filter(n => !known.has(n) && !ignorable.has(n));
  check('the step-name scan found the steps (sanity)', found.size > 120, String(found.size));
  check('every step name test.sh runs is in ALL_STEPS', missing.length === 0, `missing: ${missing.join(' ')}`);
  const dead = ALL_STEPS.filter(n => !found.has(n));
  check('ALL_STEPS has no entry that test.sh never runs', dead.length === 0, `dead: ${dead.join(' ')}`);
  // a rule that selects a step of the fake-EVE block must select fake-eve too (test.sh skips the whole block otherwise); the block is the list test.sh prints SKIP lines for
  const block = /for _s in (sandbox [^;]+); do sel_ok/.exec(testSh)?.[1].trim().split(/\s+/) ?? [];
  check('test.sh: the fake-EVE block list was found', block.length >= 10 && block.every(b => known.has(b)), block.join());
  // Without xdotool every step of the fake-EVE block but stack-margin (it runs there) is skipped by name, so none vanishes from the SUMMARY
  const noXdo = /if ! command -v xdotool >\/dev\/null; then([\s\S]*?)# stack-margin needs a display/.exec(testSh)?.[1] ?? '';
  check('test.sh: the no-xdotool branch was found', noXdo.includes('skip fake-eve'));
  const unskipped = block.filter(b => b !== 'stack-margin' && !noXdo.includes(`skip ${b} "xdotool not installed"`));
  check('test.sh: the no-xdotool branch skips every fake-EVE block step', unskipped.length === 0, `no skip for: ${unskipped.join(' ')}`);
  // build-host, unless every step is standalone (needs no build)
  const hostBuildOk = steps => steps.includes('build-host') || steps.every(x => STANDALONE.includes(x) || x === 'no-names' || x === 'npm-ci');
  const standalone = STANDALONE.find(x => x !== 'no-names');
  check('rules: the host-build check fails a standalone step mixed with a build-needing step without build-host', standalone !== undefined && !hostBuildOk([standalone, 'tsc']) && hostBuildOk([standalone, 'tsc', 'build-host']) && hostBuildOk([standalone, 'no-names']), String(standalone));
  for (const rule of RULES) {
    const res = select([rule.sample], new Set(rule.needsProof ? [rule.sample] : []));
    check(`rule ${rule.name}: its sample is partial`, res.mode === 'partial' && typeof rule.label === 'string' && res.why === `only ${rule.label} changed`, `${res.mode} ${res.why}`);
    const steps = res.steps;
    check(`rule ${rule.name}: fake-EVE block steps come with fake-eve`, !steps.some(x => block.includes(x)) || steps.includes('fake-eve'), steps.join());
    // a build step that is not selected must never leave its test running on stale output (run_lim returns 0 for an unselected step)
    for (const x of steps) if (known.has(`${x}-build`)) check(`rule ${rule.name}: ${x} comes with ${x}-build`, steps.includes(`${x}-build`), steps.join());
    check(`rule ${rule.name}: the host build comes with the steps`, hostBuildOk(steps) && steps.includes('licenses') && steps.includes('no-names'), steps.join()); // build-host, unless every step is standalone (needs no build)
  }
  // the rule table itself: a literal entry that is not a step, or a prefix that matches nothing, is a typo that select() would drop silently
  check('rules: every entry is a step, every prefix matches one', ruleProblems(RULES, ALL_STEPS).length === 0, ruleProblems(RULES, ALL_STEPS).join('; '));
  check('rules: ruleProblems sees an unknown literal', ruleProblems([{ name: 'x', steps: ['zz-nope'] }], ALL_STEPS).length === 1);
  check('rules: ruleProblems sees a prefix without a match', ruleProblems([{ name: 'x', steps: ['zz-*'] }], ALL_STEPS).length === 1);
  check('rules: ruleProblems accepts a good entry and a good prefix', ruleProblems([{ name: 'x', steps: ['tsc', 'selftest-map*'] }], ALL_STEPS).length === 0);
}

// --- test.sh wiring (the flags exist; the cache is bypassed by --no-cache and TEST_NO_CACHE=1) ---------------------------
const argsSh = fs.readFileSync(path.join(root, 'scripts', 'test-args.sh'), 'utf8'); // the flag parser moved out of test.sh
check('test.sh: --changed and --no-cache flags', /--changed\)/.test(argsSh) && /--no-cache\)/.test(argsSh) && /TEST_NO_CACHE/.test(argsSh) && testSh.includes('parse_test_args "$@"'));
check('test.sh: cache skipped under NO_CACHE', /\(\( ! NO_CACHE \)\) && \[ -n "\$key" \] && cache_hit/.test(testSh));
check('test.sh: SUMMARY marker comes before pass= (fails closed)', testSh.includes('echo "SUMMARY$(summary_marker) pass='));
check('test.sh: SLOWEST sorts in the C locale', /LC_ALL=C sort -t.*-k2,2 -gr/.test(testSh));
check('test.sh: the diff goes through changed_paths and parse_selection', testSh.includes('changed_paths "$CHANGED_BASE" "$CHANGED_BASE_KIND"') && testSh.includes('parse_selection "$sel_out"'));
check('test.sh: the selector gets the --changed base (the host/package.json proof)', testSh.includes('| node scripts/select-steps.mjs --base "$CHANGED_BASE" --base-kind "$CHANGED_BASE_KIND")'));
check('test.sh: the plugin builds wait for the selection (m1)', /run_aichat_plugin\(\) \{\n    if ! sel_ok aichat-plugin; then :/.test(testSh) && /run_map_plugin\(\) \{\n    sel_any=0/.test(testSh));
check('test.sh: miningledger-plugin is gated by the selection and builds the plugin first', /run_miningledger_plugin\(\) \{\n    if ! sel_ok miningledger-plugin; then :/.test(testSh) && /elif node plugins\/miningledger\/scripts\/build\.mjs [^\n]*run_test miningledger-plugin/.test(testSh));
check('test.sh: badges-probe runs only on the runner\'s own Xvfb and skips with a reason elsewhere', /if ! sel_ok badges-probe; then :\n\s+elif \(\( owned_display \)\); then run_test badges-probe npm --prefix host run test:badges-probe\n\s+else skip badges-probe "needs scripts\/headless\.sh[^"]*"; fi/.test(testSh));
{ // tools/measure/budget.sh: the default limits are the base ones; only the `badges` profile is relaxed (measured plus margin)
  const lim = (...a) => spawnSync('bash', [path.join(root, 'tools/measure/budget.sh'), 'limits', ...a], { encoding: 'utf8' });
  check('budget.sh: default limits stay 220/350/35', lim().stdout.trim() === 'LIMITS start_mb=220 pss_mb=350 cpu_pct=35', lim().stdout + lim().stderr);
  check('budget.sh: badges limits are 430/410/35', lim('badges').stdout.trim() === 'LIMITS start_mb=430 pss_mb=410 cpu_pct=35', lim('badges').stdout + lim('badges').stderr);
  check('budget.sh: an unknown profile is refused', lim('nope').status === 2);
  // NVIDIA driver allowance (2026-11-19): per-limit allowances (largest measured gap + 4 MB) only when libnvidia-glcore is mapped
  const mapsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-selftest-budget-maps-'));
  const maps = (name, body) => { const f = path.join(mapsDir, name); fs.writeFileSync(f, body); return f; };
  const nv = maps('nv', '7f00-7f01 r-xp 0 08:01 1 /usr/lib/libnvidia-glcore.so.595.58\n');
  const glx = maps('glx', '7f00-7f01 r-xp 0 08:01 1 /usr/lib/libGLX_nvidia.so.595.58\n');
  const egl = maps('egl', '7f00-7f01 r-xp 0 08:01 1 /usr/lib/libEGL_nvidia.so.0\n');
  const mesa = maps('mesa', '7f00-7f01 r-xp 0 08:01 1 /usr/lib/libGLX_mesa.so.0.0.0\n');
  const empty = maps('empty', '');
  check('budget.sh: a maps file with libnvidia-glcore gives start 260 and pss 411', lim('--maps', nv).stdout.trim() === 'LIMITS start_mb=260 pss_mb=411 cpu_pct=35', lim('--maps', nv).stdout + lim('--maps', nv).stderr);
  check('budget.sh: badges with the NVIDIA driver gives start 491 and pss 469', lim('badges', '--maps', nv).stdout.trim() === 'LIMITS start_mb=491 pss_mb=469 cpu_pct=35', lim('badges', '--maps', nv).stdout);
  check('budget.sh: only libEGL_nvidia mapped: no allowance', lim('--maps', egl).stdout.trim() === 'LIMITS start_mb=220 pss_mb=350 cpu_pct=35' && lim('badges', '--maps', egl).stdout.trim() === 'LIMITS start_mb=430 pss_mb=410 cpu_pct=35', lim('--maps', egl).stdout);
  check('budget.sh: only libGLX_nvidia mapped: no allowance', lim('--maps', glx).stdout.trim() === 'LIMITS start_mb=220 pss_mb=350 cpu_pct=35', lim('--maps', glx).stdout);
  check('budget.sh: a Mesa maps file keeps the limits', lim('--maps', mesa).stdout.trim() === 'LIMITS start_mb=220 pss_mb=350 cpu_pct=35', lim('--maps', mesa).stdout);
  check('budget.sh: an empty maps file keeps the limits', lim('--maps', empty).stdout.trim() === 'LIMITS start_mb=220 pss_mb=350 cpu_pct=35', lim('--maps', empty).stdout);
  check('budget.sh: the allowance is announced on stderr', lim('--maps', nv).stderr.includes('INFO budget: NVIDIA driver mapped in') && lim('--maps', nv).stderr.includes('start limit 220+40, PSS limit 350+61'), lim('--maps', nv).stderr);
  check('budget.sh: a missing maps file is refused', lim('--maps', path.join(mapsDir, 'nope')).status === 2);
  // detection over a proc root (EVECYNO_BUDGET_PROC): a fake tree, 100 -> 101 -> 102 (glcore in the grandchild), 200 unrelated
  const proc = path.join(mapsDir, 'proc');
  const node = (pid, ppid, comm, body = '') => { const d = path.join(proc, String(pid)); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'stat'), `${pid} (${comm} x) S ${ppid} 1 1 0\n`); fs.writeFileSync(path.join(d, 'comm'), comm + '\n'); fs.writeFileSync(path.join(d, 'maps'), body); };
  node(100, 1, 'main', '1-2 r-xp 0 0:0 1 /usr/lib/libGLX_mesa.so.0\n'); node(101, 100, 'zygote'); node(102, 101, 'gpu', '1-2 r-xp 0 0:0 1 /usr/lib/libnvidia-glcore.so.595.58\n');
  node(200, 1, 'other', '1-2 r-xp 0 0:0 1 /usr/lib/libnvidia-glcore.so.595.58\n'); node(300, 1, 'egl', '1-2 r-xp 0 0:0 1 /usr/lib/libEGL_nvidia.so.0\n');
  const tree = (pid, ...a) => spawnSync('bash', [path.join(root, 'tools/measure/budget.sh'), 'limits', ...a, '--pid', String(pid)], { encoding: 'utf8', env: { ...process.env, EVECYNO_BUDGET_PROC: proc } });
  check('budget.sh: a fake proc tree with glcore in a child: allowance', tree(100).stdout.trim() === 'LIMITS start_mb=260 pss_mb=411 cpu_pct=35' && tree(100, 'badges').stdout.trim() === 'LIMITS start_mb=491 pss_mb=469 cpu_pct=35' && tree(100).stderr.includes('gpu (102)'), tree(100).stdout + tree(100).stderr);
  check('budget.sh: a subtree root above the glcore process gets the allowance', tree(101, 'badges').stdout.trim() === 'LIMITS start_mb=491 pss_mb=469 cpu_pct=35', tree(101, 'badges').stdout);
  check('budget.sh: glcore outside the tree gives no allowance', tree(300).stdout.trim() === 'LIMITS start_mb=220 pss_mb=350 cpu_pct=35' && tree(1).stdout.includes('start_mb=') , tree(300).stdout);
  // run mode (the real `budget` step) never reads the override: it needs a live 60 s demo, so check the script's order instead
  const budgetSh = fs.readFileSync(path.join(root, 'tools/measure/budget.sh'), 'utf8');
  const procLines = budgetSh.split('\n').filter((l) => /^\s*(\[ "\$mode" = run \] \|\| )?proc=/.test(l));
  check('budget.sh: EVECYNO_BUDGET_PROC is read only outside run mode', procLines.length === 2 && procLines[0] === 'proc=/proc' && procLines[1] === '[ "$mode" = run ] || proc=${EVECYNO_BUDGET_PROC:-/proc}' && !/^proc=\$\{EVECYNO_BUDGET_PROC/m.test(budgetSh), procLines.join(' | '));
  const judge = (...a) => spawnSync('bash', [path.join(root, 'tools/measure/budget.sh'), 'judge', ...a], { encoding: 'utf8' });
  { // profile abyss (2026-11-24): limits 261/256/35, NVIDIA +92/+84
    const pj = (s, p, c, ...a) => judge(String(s), String(p), String(c), 'abyss', ...a), nvj = (s, p, c) => pj(s, p, c, '--maps', nv);
    const failsOn = (r, text) => r.status === 1 && r.stdout.trim() === 'FAIL' && r.stderr.includes(text);
    const la = lim('abyss'), lan = lim('abyss', '--maps', nv);
    check('budget.sh: abyss limits are 261/256/35', la.stdout.trim() === 'LIMITS start_mb=261 pss_mb=256 cpu_pct=35', la.stdout + la.stderr);
    check('budget.sh: abyss with the NVIDIA driver gives 353/340 and says 261+92, 256+84', lan.stdout.trim() === 'LIMITS start_mb=353 pss_mb=340 cpu_pct=35' && lan.stderr.includes('start limit 261+92, PSS limit 256+84'), lan.stdout + lan.stderr);
    check('budget.sh judge: abyss Mesa 261/256/35 passes, 262 and 257 fail', pj(261, 256, 35).status === 0 && failsOn(pj(262, 256, 0), 'start_mb=262 > 261') && failsOn(pj(261, 257, 0), 'pss_mb=257 > 256') && pj(100, 100, 36).status === 1, pj(262, 256, 0).stderr);
    check('budget.sh judge: abyss NVIDIA 353/340 passes, 354 and 341 fail', nvj(353, 340, 35).status === 0 && failsOn(nvj(354, 340, 0), 'start_mb=354 > 353') && failsOn(nvj(353, 341, 0), 'pss_mb=341 > 340'), nvj(354, 340, 0).stderr);
    check('budget.sh judge: abyss anchors (334/322/0.5 NVIDIA, 251/246/0.4 Mesa) pass', nvj(334, 322, 0.5).status === 0 && pj(251, 246, 0.4).status === 0, nvj(334, 322, 0.5).stderr + pj(251, 246, 0.4).stderr);
  }
  check('budget.sh: the usage line lists abyss for run, limits and judge', (budgetSh.match(/usage\(\) \{ echo "([^"]*)"/) ?? [])[1]?.split(' | budget.sh ').every(u => /abyss/.test(u)) === true);
  check('budget.sh judge: start 261 over 260 fails', judge('261', '400', '20', '--maps', nv).status === 1 && judge('261', '400', '20', '--maps', nv).stdout.trim() === 'FAIL' && judge('261', '400', '20', '--maps', nv).stderr.includes('start_mb=261 > 260'), judge('261', '400', '20', '--maps', nv).stderr);
  check('budget.sh judge: start 260 passes', judge('260', '411', '35', '--maps', nv).status === 0 && judge('260', '411', '35', '--maps', nv).stdout.trim() === 'PASS', judge('260', '411', '35', '--maps', nv).stderr);
  check('budget.sh judge: the Mesa limits and the badges profile apply', judge('221', '300', '20').status === 1 && judge('491', '469', '20', 'badges', '--maps', nv).stdout.trim() === 'PASS' && judge('492', '469', '20', 'badges', '--maps', nv).status === 1 && judge('100', '100', '36').status === 1 && judge('1', '2').status === 2);
  { // profile miningoverlay (2026-11-23): 248/233 on Mesa, +82/+86 with the NVIDIA driver, CPU unchanged
    const mo = 'LIMITS start_mb=248 pss_mb=233 cpu_pct=35', mon = 'LIMITS start_mb=330 pss_mb=319 cpu_pct=35';
    check('budget.sh: miningoverlay limits are 248/233/35, also with only EGL or GLX nvidia mapped', lim('miningoverlay').stdout.trim() === mo && lim('miningoverlay', '--maps', egl).stdout.trim() === mo && lim('miningoverlay', '--maps', glx).stdout.trim() === mo, lim('miningoverlay').stdout + lim('miningoverlay').stderr);
    const lmn = lim('miningoverlay', '--maps', nv);
    check('budget.sh: miningoverlay with the NVIDIA driver gives 330/319 and says 248+82, 233+86', lmn.stdout.trim() === mon && lmn.stderr.includes('start limit 248+82, PSS limit 233+86'), lmn.stdout + lmn.stderr);
    check('budget.sh: miningoverlay on a fake proc tree with glcore gives 330/319', tree(100, 'miningoverlay').stdout.trim() === mon, tree(100, 'miningoverlay').stdout + tree(100, 'miningoverlay').stderr);
    const jm = (s, p, c, ...a) => judge(String(s), String(p), String(c), 'miningoverlay', ...a);
    const fails = (r, text) => r.status === 1 && r.stdout.trim() === 'FAIL' && r.stderr.includes(text);
    check('budget.sh judge: miningoverlay Mesa 248/233/35 passes', jm(248, 233, 35).status === 0 && jm(248, 233, 35).stdout.trim() === 'PASS', jm(248, 233, 35).stderr);
    check('budget.sh judge: miningoverlay Mesa start 249 fails', fails(jm(249, 233, 20), 'start_mb=249 > 248'), jm(249, 233, 20).stderr);
    check('budget.sh judge: miningoverlay Mesa pss 234 fails', fails(jm(248, 234, 20), 'pss_mb=234 > 233'), jm(248, 234, 20).stderr);
    check('budget.sh judge: miningoverlay NVIDIA 330/319/35 passes', jm(330, 319, 35, '--maps', nv).status === 0 && jm(330, 319, 35, '--maps', nv).stdout.trim() === 'PASS', jm(330, 319, 35, '--maps', nv).stderr);
    check('budget.sh judge: miningoverlay NVIDIA start 331 fails', fails(jm(331, 319, 20, '--maps', nv), 'start_mb=331 > 330'), jm(331, 319, 20, '--maps', nv).stderr);
    check('budget.sh judge: miningoverlay NVIDIA pss 320 fails', fails(jm(330, 320, 20, '--maps', nv), 'pss_mb=320 > 319'), jm(330, 320, 20, '--maps', nv).stderr);
    check('budget.sh judge: miningoverlay anchors (measured runs pass, 100/100/36 fails on CPU)', jm(314, 300, 0.7, '--maps', nv).status === 0 && jm(238, 223, 0.8).status === 0 && jm(100, 100, 36).status === 1, jm(314, 300, 0.7, '--maps', nv).stderr + jm(238, 223, 0.8).stderr);
    { // profile wasm (2026-11-23): limits 322/600/35, NVIDIA +43/+43; the step is the eleventh perf step
      const pj = (s, p, c, ...a) => judge(String(s), String(p), String(c), 'wasm', ...a), nvj = (s, p, c) => pj(s, p, c, '--maps', nv);
      const lw = lim('wasm'), lwn = lim('wasm', '--maps', nv);
      check('budget.sh: wasm limits are 322/600/35', lw.stdout.trim() === 'LIMITS start_mb=322 pss_mb=600 cpu_pct=35', lw.stdout + lw.stderr);
      check('budget.sh: wasm with the NVIDIA driver gives 365/643 and says 322+43, 600+43', lwn.stdout.trim() === 'LIMITS start_mb=365 pss_mb=643 cpu_pct=35' && lwn.stderr.includes('start limit 322+43, PSS limit 600+43'), lwn.stdout + lwn.stderr);
      check('budget.sh judge: wasm Mesa 322/600/35 passes, 323 and 601 fail', pj(322, 600, 35).status === 0 && fails(pj(323, 600, 0), 'start_mb=323 > 322') && fails(pj(322, 601, 0), 'pss_mb=601 > 600') && pj(100, 100, 36).status === 1, pj(323, 600, 0).stderr);
      check('budget.sh judge: wasm NVIDIA 365/643 passes, 366 and 644 fail', nvj(365, 643, 35).status === 0 && fails(nvj(366, 643, 0), 'start_mb=366 > 365') && fails(nvj(365, 644, 0), 'pss_mb=644 > 643'), nvj(366, 643, 0).stderr);
      check('budget.sh judge: wasm anchors (349/497/0.1 NVIDIA, 312/461/0.1 Mesa) pass', nvj(349, 497, 0.1).status === 0 && pj(312, 461, 0.1).status === 0, nvj(349, 497, 0.1).stderr + pj(312, 461, 0.1).stderr);
      check('budget.sh: wasm samples after DEMO_SOLVE_DONE, keyed on the profile, and enforces', /DEMO_SOLVE_DONE/.test(budgetSh) && /if \[ "\$profile" = wasm \]; then wait_line '\^DEMO_SOLVE_DONE ' 120; else wait_line '\^DEMO_READY ' 60; fi/.test(budgetSh) && !/REPORT_ONLY/.test(budgetSh));
      check('test.sh: the demo verdicts reach the budget-wasm step', testSh.includes("grep -E '^(PASS|FAIL) BW-' \"$d/demo.log\"") && testSh.includes("TEST_FAIL budget-wasm: the demo's verdicts"));
      check('test.sh: only the wasm variant passes the wasm profile, and it waits for DEMO_SOLVE_DONE solves=12', testSh.includes("demo=budget-wasm; profile=wasm;") && (testSh.match(/profile=wasm/g) || []).length === 1 && testSh.includes("'DEMO_SOLVE_DONE worker=1 solves=12 '*") && testSh.includes("want='worker=1 info=1 evaluates=15'"));
      { // profile industry: measured 2026-12-07 plus margin; the thirteenth perf step
        const li = lim('industry'), lin = lim('industry', '--maps', nv);
        check('budget.sh: industry limits are the flat 500/500/35, on NVIDIA too', li.stdout.trim() === 'LIMITS start_mb=500 pss_mb=500 cpu_pct=35' && lin.stdout.trim() === 'LIMITS start_mb=500 pss_mb=500 cpu_pct=35' && !/Profile `industry`[^\n]*UNMEASURED/.test(budgetSh), li.stdout + li.stderr + lin.stdout);
        check('budget-industry: a perf step after budget-abyss; a plugin change does not select it, its own test mode does (test.sh skips it under --changed)', PERF_STEPS.includes('budget-industry') && ALL_STEPS.indexOf('budget-industry') > ALL_STEPS.indexOf('budget-abyss') && !sel('plugins/industry/src/main.ts').steps.includes('budget-industry') && sel('host/src/testmode-budgetindustry.ts').steps.includes('budget-industry') && !sel('host/src/testmode-budgetindustry.ts').steps.includes('budget-abyss'));
        check('test.sh: budget-industry runs real desktop only, skips with an EVE client, builds the plugin first', /run_lim 300 budget-industry/.test(testSh) && testSh.includes('skip budget-industry "the real desktop only') && testSh.includes('node plugins/industry/scripts/build.mjs >"$LOGS/budget-industry-build.log"') && testSh.includes("DEMO_READY page=1 shell='[1-9]*"));
      }
      check('test.sh: budget-wasm is a perf step run with a 300 s limit and builds the package first', testSh.includes('run_lim 300 budget-wasm') && testSh.includes('node packages/dogma-wasm/scripts/build.mjs >"$LOGS/budget-wasm-build.log"') && PERF_STEPS.includes('budget-wasm') && ALL_STEPS.indexOf('budget-wasm') > ALL_STEPS.indexOf('budget-mining-overlay'));
      check('budget-wasm: no rule selects it and it is not in the fake-EVE block', !RULES.some(r => r.steps.includes('budget-wasm')) && !FAKE_EVE_BLOCK.includes('budget-wasm'));
    }
    check('test.sh: only the miningoverlay variant passes the miningoverlay profile', testSh.includes("[ \"$variant\" = miningoverlay ] && { d=$1/tmp/budget-mining-overlay; want='overlays=1 rows=10'; demo=miningoverlay-demo; profile=miningoverlay; }") && (testSh.match(/profile=miningoverlay/g) || []).length === 1 && !testSh.includes('default ones until the coordinator'));
  }
  fs.rmSync(mapsDir, { recursive: true, force: true });
  check('test.sh: only the badges variant passes the badges profile', testSh.includes('"$root/tools/measure/budget.sh" "$pid" ${profile:-}') && testSh.includes("[ \"$variant\" = badges ] && { d=$1/tmp/budget-badges; want='overlays=20 slots=10'; profile=badges; }"));
}
check('test.sh: nothing ran counts unselected steps (exit 2)', testSh.includes('n_skip + n_unsel + n_perf > 0'));
check('test.sh: summary names --changed', argsSh.includes('(--changed: the merge check, not the full gate)') && testSh.includes('summary_marker'));

// --- --only and --list ------------------------------------------------------------------------------------------------
{
  const only = (...n) => onlySelection(n);
  let o = only('ui-shell');
  check('--only ui-shell: partial with the host build chain', o.mode === 'partial' && has(o, 'ui-shell', 'npm-ci', 'build-cynod-product', 'build-cynod-test', 'build-host', 'plugin-api-pack'), JSON.stringify(o));
  check('--only ui-shell: no licenses, fake-eve, dist-linux', lacks(o, 'licenses', 'fake-eve', 'dist-linux'), o.steps?.join());
  check('--only plugin-map adds plugin-map-build', has(only('plugin-map'), 'plugin-map-build'));
  check('--only appimage-fuses adds dist-linux', has(only('appimage-fuses'), 'dist-linux'));
  check('--only multiclient-plugin adds fake-eve', has(only('multiclient-plugin'), 'fake-eve'));
  check('--only selftest-store adds store-core-build (it reads packages/store-core/build/test)', has(only('selftest-store'), 'store-core-build'), JSON.stringify(only('selftest-store')));
  check('--only selftest-packaging adds plugin-assets-build (PK-builtin-assets-release-folder reads plugins/assets/dist)', has(only('selftest-packaging'), 'plugin-assets-build'), JSON.stringify(only('selftest-packaging')));
  check('--only no-fake-tokens adds e2e-esi', has(only('no-fake-tokens'), 'e2e-esi'));
  check('--only quit-signals-sigint runs inside its parent quit-signals (the sigint round has no run of its own)', has(only('quit-signals-sigint'), 'quit-signals', 'dist-linux'), JSON.stringify(only('quit-signals-sigint')));
  check('--only public-scan and public-scan-test add npm-ci (they read code with the TypeScript package) and no build', only('public-scan').steps?.join() === 'npm-ci,public-scan' && only('public-scan-test').steps?.join() === 'npm-ci,public-scan-test', JSON.stringify(only('public-scan-test')));
  check('--only go-test is exactly go-test', only('go-test').steps?.join() === 'go-test', JSON.stringify(only('go-test')));
  check('--only selftest-map* expands the prefix', has(only('selftest-map*'), 'selftest-map-manifest', 'selftest-map-themes'));
  for (const bad of [['zz*'], ['nope'], [], ['']]) check(`--only ${JSON.stringify(bad)} is an error`, 'error' in onlySelection(bad), JSON.stringify(onlySelection(bad)));
  o = only('nope');
  check('--only unknown name lists the valid steps', o.error?.includes('valid steps:') && o.error.includes('ui-shell'), o.error);
  check('--only sb-all-kinds names the full gate', only('sb-all-kinds').error?.includes('full gate'), JSON.stringify(only('sb-all-kinds')));
  check('--only closure: plugin-<n>-<rest> takes plugin-<n>-build (synthetic table)', has(onlySelection(['plugin-zz-harness'], [...ALL_STEPS, 'plugin-zz-build', 'plugin-zz-harness']), 'plugin-zz-build'));
  const cli = (...a) => spawnSync(process.execPath, [path.join(root, 'scripts', 'select-steps.mjs'), ...a], { encoding: 'utf8', input: '' });
  let c = cli('--list');
  check('CLI --list prints ALL_STEPS', c.status === 0 && c.stdout.trimEnd().split('\n').join() === ALL_STEPS.join(), c.stderr);
  c = cli('--only', 'ui-shell');
  check('CLI --only ui-shell: SELECTED, MODE partial', c.stdout.startsWith('SELECTED ') && c.stdout.includes('MODE partial'), c.stdout.slice(0, 80));
  c = cli('--only', 'nope');
  check('CLI --only nope: exit 2, nothing on stdout', c.status === 2 && c.stdout === '' && c.stderr.includes('select-steps:'), `${c.status} ${c.stdout} ${c.stderr.slice(0, 60)}`);
  check('CLI --only without a value: exit 2', cli('--only').status === 2);
  check('CLI --list extra: exit 2', cli('--list', 'extra').status === 2);
  const fe = /for _s in (sandbox [^;]+); do sel_ok/.exec(testSh)?.[1].trim().split(/\s+/) ?? [];
  check('FAKE_EVE_BLOCK equals the block list of test.sh', fe.length >= 10 && new Set(fe).size === new Set(FAKE_EVE_BLOCK).size && fe.every(b => FAKE_EVE_BLOCK.includes(b)), FAKE_EVE_BLOCK.join());
  // quit-signals-sigint is only a sel_ok inside the quit-signals run (no skip line of its own); it needs the same build
  const distSkips = new Set([...testSh.matchAll(/skip ([a-z0-9-]+) "build or dist-linux failed"/g)].map(m => m[1]));
  check('DIST_STEPS equals the "build or dist-linux failed" skips (plus quit-signals-sigint)', distSkips.size >= 10 && DIST_STEPS.filter(d => d !== 'quit-signals-sigint').length === distSkips.size && [...distSkips].every(d => DIST_STEPS.includes(d)) && DIST_STEPS.includes('quit-signals-sigint'), [...distSkips].join());
  // the unit/GUI split --only relies on: the steps of the unit region sit before GUI_FIRST in the table, the GUI region's at or after it (the toolchain excepted)
  {
    const iU = testSh.indexOf('# ---- unit group'), iF = testSh.indexOf('# set_fake_eve_class'), iG = testSh.indexOf('# ---- GUI group');
    check('test.sh: the group markers exist in order', iU > 0 && iF > iU && iG > iF, `${iU} ${iF} ${iG}`);
    const gi = ALL_STEPS.indexOf(GUI_FIRST);
    const unitSteps = [...scanSteps(testSh.slice(iU, iF))].filter(n => ALL_STEPS.includes(n));
    const guiSteps = [...scanSteps(testSh.slice(iG))].filter(n => ALL_STEPS.includes(n));
    check('unit region: scanned some steps', unitSteps.length > 20, String(unitSteps.length));
    check('GUI region: scanned some steps', guiSteps.length > 20, String(guiSteps.length));
    for (const n of unitSteps) check(`unit region: ${n} is before ${GUI_FIRST} in the table`, ALL_STEPS.indexOf(n) < gi);
    for (const n of guiSteps) check(`GUI region: ${n} is at or after ${GUI_FIRST} in the table`, ALL_STEPS.indexOf(n) >= gi || TOOLCHAIN.includes(n));
  }
  check('GUI_FIRST is fake-eve', GUI_FIRST === 'fake-eve' && ALL_STEPS.includes(GUI_FIRST));
  for (const n of [...STANDALONE, ...Object.keys(ONLY_NEEDS), ...Object.values(ONLY_NEEDS).flat(), ...Object.keys(ONLY_REFUSED)]) check(`only tables: ${n} is a step`, ALL_STEPS.includes(n));
  check('table order: npm-ci first', ALL_STEPS[0] === 'npm-ci');
  check('table order: miningoverlay-plugin after miningledger-plugin, budget-mining-overlay after budget-badges', ALL_STEPS.indexOf('miningoverlay-plugin') > ALL_STEPS.indexOf('miningledger-plugin') && ALL_STEPS.indexOf('budget-mining-overlay') > ALL_STEPS.indexOf('budget-badges') && ALL_STEPS.indexOf('plugin-miningoverlay') > ALL_STEPS.indexOf('plugin-miningledger'));
  check('table order: abyss-plugin after miningoverlay-plugin, abyss-market after miningoverlay-market, budget-abyss after budget-wasm, plugin-abyss after plugin-miningoverlay', ALL_STEPS.indexOf('abyss-plugin') > ALL_STEPS.indexOf('miningoverlay-plugin') && ALL_STEPS.indexOf('abyss-market') > ALL_STEPS.indexOf('miningoverlay-market') && ALL_STEPS.indexOf('budget-abyss') > ALL_STEPS.indexOf('budget-wasm') && ALL_STEPS.indexOf('plugin-abyss') > ALL_STEPS.indexOf('plugin-miningoverlay'));
  check('table order: multiclient-e2e10, budget, budget-badges after miningledger-plugin', ALL_STEPS.indexOf('multiclient-e2e10') > ALL_STEPS.indexOf('miningledger-plugin') && ALL_STEPS.indexOf('budget') > ALL_STEPS.indexOf('multiclient-e2e10') && ALL_STEPS.indexOf('budget-badges') > ALL_STEPS.indexOf('budget'));
}

// --- changed test files (testmode-*.ts, selftest-*.ts) run their own steps -----------------------------------------------
{
  const one = (f) => sel(`host/src/${f}.ts`);
  r = one('testmode-toastpos');
  check('test file: a test mode runs its own GUI step, the scans and the builds', r.mode === 'partial' && has(r, 'ui-toastpos', ...TEST_SCANS, ...TOOLCHAIN, 'licenses', 'no-names'), JSON.stringify(r));
  check('test file: a test mode runs no other GUI step', lacks(r, 'ui-shell', 'ui-home', 'fake-eve', 'map-plugin', 'multiclient-plugin', 'go-test'), r.steps.join());
  r = one('testmode-mcplugin');
  check('test file: a mode two steps run selects both, with the fake EVE', has(r, 'multiclient-plugin', 'multiclient-e2e10', 'fake-eve'), r.steps.join());
  r = one('testmode-gamelog-gen');
  check('test file: a helper module runs the steps of every mode and self test that loads it', has(r, 'multiclient-plugin', 'miningledger-plugin', 'miningoverlay-plugin', 'selftest-mcgen'), r.steps.join());
  r = one('selftest-mcgen');
  check('test file: a self test runs its step and the scans, no GUI step', has(r, 'selftest-mcgen', ...TEST_SCANS) && lacks(r, 'fake-eve', 'ui-shell', 'multiclient-plugin'), r.steps.join());
  check('test file: a self test another one names runs both', has(one('selftest-store'), 'selftest-store', 'selftest-storehost', 'store-core-build'), one('selftest-store').steps.join());
  r = one('testmode-ownereye');
  check('test file: an opt-in walk that no step runs: the builds and the scans only', r.mode === 'partial' && has(r, ...TEST_SCANS) && lacks(r, 'ui-shell', 'fake-eve', 'ui-onboarding'), r.steps.join());
  check('test file: the dispatcher itself runs everything', one('testmode-dispatch').mode === 'full');
  check('test file: a deleted or unknown one runs everything', one('testmode-nosuchmode').mode === 'full' && one('selftest-nosuch').mode === 'full');
  check('test file: with a product source: full', sel('host/src/testmode-toastpos.ts', 'host/src/main.ts').mode === 'full');
  r = sel('host/src/testmode-toastpos.ts', 'plugins/thera/a.ts');
  check('test file: with a plugin, the union', has(r, 'ui-toastpos', 'plugin-thera') && lacks(r, 'ui-shell'), r.steps.join());
  check('test file: the why line names it', /test file testmode-toastpos\.ts/.test(one('testmode-toastpos').why), one('testmode-toastpos').why);
  // the resolver on a synthetic tree: a product file that loads a test file, a type-only import, a use at load
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-selftest-testfiles-'));
  try {
    fs.mkdirSync(path.join(dir, 'host', 'src'), { recursive: true });
    const w = (f, t) => fs.writeFileSync(path.join(dir, 'host', 'src', `${f}.ts`), t);
    w('testmode-dispatch', "import { a } from './testmode-a';\nimport { boot } from './testmode-boot';\nboot();\n    case 'tray': return hit(a());\n");
    w('testmode-a', "import type { T } from './testmode-typed';\nimport {\n  x,\n} from './testmode-deep';\nexport const a = 1;\n");
    w('testmode-deep', 'export const x = 1;\n');
    w('testmode-typed', 'export type T = number;\n');
    w('testmode-boot', 'export const boot = () => 1;\n');
    w('testmode-shared', 'export const s = 1;\n');
    w('main', "import { s } from './testmode-shared';\n");
    const got = f => testFileSteps(`host/src/${f}.ts`, dir);
    check('test file: an import over several lines counts', got('testmode-deep')?.includes('tray') === true, JSON.stringify(got('testmode-deep')));
    check('test file: an import type does not', got('testmode-typed') !== null && !got('testmode-typed').includes('tray'), JSON.stringify(got('testmode-typed')));
    check('test file: product code loads it: null', got('testmode-shared') === null, JSON.stringify(got('testmode-shared')));
    check('test file: the dispatcher calls it at load: null', got('testmode-boot') === null, JSON.stringify(got('testmode-boot')));
    check('test file: a product path is not a test file', got('main') === null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  // every mode the dispatcher starts has its steps (or is listed as having none), so a new mode fails here until it is mapped
  const dispatch = fs.readFileSync(path.join(root, 'host', 'src', 'testmode-dispatch.ts'), 'utf8');
  const modes = [...dispatch.matchAll(/^\s*case '([a-z0-9-]+)':/gm)].map(m => m[1]);
  check('test file: the dispatcher was read', modes.length > 60, String(modes.length));
  for (const m of modes) check(`test file: mode ${m} has its steps in modeSteps`, modeSteps(m) !== null, 'add it to MODE_STEPS in scripts/select-steps.mjs');
  for (const m of Object.keys(MODE_STEPS)) check(`test file: MODE_STEPS ${m} is a mode, its steps are steps`, modes.includes(m) && MODE_STEPS[m].every(x => ALL_STEPS.includes(x)));
  for (const x of TEST_SCANS) check(`test file: scan ${x} is a step`, ALL_STEPS.includes(x));
  // a rule names the steps of its area, not the scans: every test file, with a rule or without, runs the scans (or everything)
  for (const f of fs.readdirSync(path.join(root, 'host', 'src')).filter(f => /^(testmode|selftest)-.*\.ts$/.test(f))) {
    const s = one(f.slice(0, -3));
    const missing = TEST_SCANS.filter(x => !s.steps.includes(x));
    check(`test file: ${f} runs every scan`, s.mode === 'full' || missing.length === 0, missing.join());
  }
  // a self test that walks host/src and reads the files must be in TEST_SCANS, or a changed test file could break it unseen
  for (const f of fs.readdirSync(path.join(root, 'host', 'src')).filter(f => /^selftest-.*\.ts$/.test(f))) {
    const body = fs.readFileSync(path.join(root, 'host', 'src', f), 'utf8');
    if (/(walk|readdirSync)\([^\n]*(srcDir|\bSRC\b|(?<!-)\bsrc\b|'host\/src'|'\.\.', 'src'|'src'\))/.test(body)) check(`test file: ${f} scans host/src, so it is in TEST_SCANS`, TEST_SCANS.includes(f.slice(0, -3)));
  }
}

if (fails.length) { for (const f of fails) console.log(`FAIL ${f}`); console.log(`SELFTEST FAILED select-steps ${fails.length} of ${checks} checks`); process.exit(1); }
console.log(`SELFTEST OK select-steps ${checks} checks`);
