// select-steps: maps changed paths to the test.sh steps that `./test.sh --changed` runs. The merge check, not the full gate.
//   git diff --name-only main...HEAD | node scripts/select-steps.mjs [--base <ref>]       prints the verdict (see below)
// --base-kind <given|stamp|head>: test.sh's CHANGED_BASE_KIND; with "stamp" the file is compared with the base commit itself, not the merge base.
// --base <ref>: the ref the paths were diffed against (test.sh passes its --changed base). Only the host/package.json rule uses it, to prove from
// the file's content that its change stays inside the selftest list (selftestListOnly); without it host/package.json runs the full gate.
//   node scripts/select-steps.mjs --list                      prints every step name (ALL_STEPS, the order of the table), one per line
//   node scripts/select-steps.mjs --only <a,b,c*>             the same answer for the named steps (a trailing * is a prefix) plus what they need
//   --only 'industry-layout*' names the four layout parts: industry-layout-wide, industry-layout-560, industry-layout-420, industry-layout-light
// Output: line 1  "SELECTED <n> of <m> steps: <why>"; then one "MODE <full|partial|none>" line; then one "STEP <name>" line per
// selected step (partial mode only). MODE full: every step. none: nothing changed, nothing selected.
// Conservative: anything this table cannot reason about selects everything (the full gate). The one exception to "explicit rules only": a path
// plugins/<name>/... that no rule covers runs that plugin's steps by name (pluginSteps); a plugin the host bundles must keep an explicit rule (the selftest checks).
// The table is the only place that knows which paths belong to which steps. scripts/selftest-select-steps.mjs checks it
// against test.sh (every step named here must appear there) and runs one case per rule.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Every step of test.sh (the opt-in loadtest-* steps are not listed: they run only on request).
const SELFTESTS = ['mcgen', 'cynod', 'hostapi', 'esiquery', 'manifest', 'hotkeys', 'egress', 'paths', 'buildinfo', 'grants', 'namespaces', 'chat', 'windows', 'overlays', 'thumbnails', 'storage', 'exitflush', 'contributions', 'services', 'preload', 'loader', 'popouts', 'desktopentry', 'tray', 'authurl', 'vault', 'clipboard', 'hostui', 'parity', 'windowstate', 'present', 'views', 'prefs', 'palette', 'notify', 'prompts', 'presence', 'characters', 'themes', 'textsize-control', 'homefit', 'toastpos', 'privacy', 'uninstall', 'settingsform', 'minisign', 'fetch', 'packaging', 'logfile', 'hardening', 'updater', 'release', 'sign', 'freeze', 'testhelpers', 'market-index', 'market-client', 'market-sources', 'market-shots', 'zip', 'names', 'hostui-market', 'install', 'revoke', 'plugin-updates', 'devplugin', 'files', 'filesstream', 'multiclient-manifest', 'gamelog', 'universe-pack', 'types-pack', 'datapacks', 'map-manifest', 'portraits', 'typeicons', 'map-themes', 'miningledger-manifest', 'intel-ext', 'ai-providers', 'ai', 'dataapi', 'datasets', 'hostui-ai', 'store', 'storehost', 'storedelete', 'fitengine', 'fitmethods', 'fitproc', 'bundled-grants', 'esiwrite', 'hostguard'];
export const ALL_STEPS = [
  'npm-ci', 'electron-binary', 'licenses', 'deps-clean', 'go-vet', 'go-test', 'go-test-hooks', 'go-engine-sweep', 'go-vet-hooks', 'go-build-windows', 'go-build-windows-hooks', 'shared-sync', 'selftest-select-steps', 'selftest-test-runner', 'selftest-gate-parallel', 'selftest-owner-build', 'eye-longtask', 'public-scan', 'public-scan-test',
  'plugin-api-pack', 'tsc', 'tsc-renderer', 'build-cynod-product', 'build-cynod-test', 'build-host', 'cynod-product-no-hooks',
  ...SELFTESTS.map(t => `selftest-${t}`),
  'icons-current', 'universe-pack-current', 'types-pack-current', 'intel-ships-current', 'plugin-multiclient-build', 'plugin-multiclient', 'plugin-map-build', 'plugin-map', 'plugin-aichat-build', 'plugin-aichat', 'plugin-intel-build', 'plugin-intel', 'plugin-miningledger-build', 'plugin-miningledger', 'plugin-miningoverlay-build', 'plugin-miningoverlay', 'plugin-abyss-build', 'plugin-abyss', 'plugin-fitmanager-build', 'plugin-fitmanager', 'plugin-assets-build', 'plugin-assets', 'plugin-assets-harness', 'plugin-assets-harness-list', 'plugin-assets-harness-restart-never', 'plugin-assets-harness-tabs',
  'gamelog-state-build', 'gamelog-state', 'store-core-build', 'store-core', 'dogma-wasm-build', 'dogma-wasm', 'dogma-wasm-oracle', 'dogma-wasm-gojs', 'industry-wasm-build', 'industry-wasm', 'plugin-industry-build', 'plugin-industry', 'plugin-thera-build', 'plugin-thera',
  'fake-eve', 'sandbox', 'egress', 'logs', 'api-surface', 'services', 'clipboard', 'multiclient', 'badges-probe', 'multiclient-plugin', 'overlay-rect', 'process-model', 'stack-margin',
  'gamelog', 'map-plugin', 'map-persist', 'map-soak', 'map-kwin-x11', 'map-plugin-dpr1.25', 'map-plugin-dpr1.5', 'map-plugin-dpr2', 'map-plugin-dpr3-text150', 'aichat-plugin', 'industry-ai', 'industry-layout-wide', 'industry-layout-560', 'industry-layout-420', 'industry-layout-light', 'industry-builds', 'industry-time', 'intel-plugin', 'assets-hubs', 'miningledger-plugin', 'miningoverlay-plugin', 'abyss-plugin', 'wasm-csp', 'type-icons', 'multiclient-e2e10', 'budget', 'budget-badges', 'budget-mining-overlay', 'budget-wasm', 'budget-abyss', 'budget-industry',
  'tray', 'keypad-grab', 'ui-shell', 'ui-views', 'ui-popout', 'ui-pin', 'ui-notify', 'ui-prompt', 'ui-permwin', 'ui-esiwrite', 'ui-shots', 'characters-seam', 'ui-characters', 'ui-onboarding', 'ui-settings',
  'ui-home', 'ui-rail', 'idle-frames', 'ui-hotkeys', 'ui-privacy', 'ui-plugins', 'hostguard', 'ui-toastpos', 'ui-themes', 'ui-text-size', 'ui-text-size-dpr1.25', 'ui-text-size-dpr2', 'ui-market', 'ui-market-sources', 'miningledger-market', 'intel-market', 'miningoverlay-market', 'abyss-market', 'ui-updates', 'updater', 'market', 'e2e-esi', 'no-fake-tokens', 'files', 'store', 'ai', 'ai-vault', 'fit', 'fitmanager',
  'sb-all-kinds', 'no-names', 'dist-linux', 'test-package-layout', 'appimage-ozone', 'appimage-fuses', 'appimage-debug-refused', 'appimage-desktop-integration',
  'appimage-egress', 'appimage-stack-margin', 'appimage-multiclient', 'appimage-map-packaged', 'quit-signals', 'quit-signals-sigint',
];

// A plugin-only change needs the toolchain (the GUI steps run the built host) and the plugin's own steps. A name ending in "*" is a prefix that
// is resolved against ALL_STEPS: "selftest-map*" selects selftest-map-manifest and selftest-map-themes. A NEW step with such a prefix is selected only
// after it is added to ALL_STEPS; scripts/selftest-select-steps.mjs fails until it is (every step test.sh can run must be in ALL_STEPS).
// electron-binary (after npm-ci) fetches host/node_modules/electron/dist, which npm ci leaves out and several steps call directly.
export const TOOLCHAIN = ['npm-ci', 'electron-binary', 'build-cynod-product', 'build-cynod-test', 'build-host'];
// Whole-tree checks that cost almost nothing run in every selection: licenses scans every tracked file (the forbidden address), public-scan
// every tracked file for internal ids and private data (npm-ci: it reads code with the TypeScript package), no-names scans this run's logs.
const COMMON = ['npm-ci', 'licenses', 'public-scan', 'no-names'];
// A rule's label names it in the SELECTED line. needsProof: a path of the rule counts only when the caller proved its change (select's second
// argument); an unproven one is not covered and runs the full gate.
export const RULES = [
  { name: 'map', label: 'plugins/map', sample: 'plugins/map/x.ts', paths: [/^plugins\/map\//, /^host\/src\/testmode-mapplugin\.ts$/],
    // one device pixel ratio only (1): the dpr1.25, dpr1.5, dpr2 and dpr3-text150 reruns and the nested KWin run stay with the full gate
    steps: [...COMMON, ...TOOLCHAIN, 'selftest-bundled-grants', 'plugin-map-build', 'plugin-map', 'map-plugin', 'map-persist', 'map-soak', 'selftest-map*', 'ui-plugins', 'plugin-intel-build', 'plugin-intel', 'intel-plugin', 'intel-market',
      // selftest-intel-ext registers the Map's plugin.json as the evecyno.map provider
      'selftest-intel-ext',
      // testmode-mapplugin.ts is part of every test mode's host, and selftest-paths scans every host/src/*.ts for forbidden calls and profile paths
      'selftest-paths'] },
  { name: 'aichat', label: 'plugins/aichat', sample: 'plugins/aichat/x.ts', paths: [/^plugins\/aichat\//], steps: [...COMMON, ...TOOLCHAIN, 'selftest-bundled-grants', 'plugin-aichat-build', 'plugin-aichat', 'aichat-plugin', 'fitmanager', 'industry-ai'] },
  { name: 'intel', label: 'plugins/intel', sample: 'plugins/intel/x.ts', paths: [/^plugins\/intel\//], steps: [...COMMON, ...TOOLCHAIN, 'selftest-bundled-grants', 'intel-ships-current', 'plugin-intel-build', 'plugin-intel', 'intel-plugin', 'intel-market', 'selftest-intel-ext'] },
  { name: 'miningledger', label: 'plugins/miningledger', sample: 'plugins/miningledger/x.ts', paths: [/^plugins\/miningledger\//],
    steps: [...COMMON, ...TOOLCHAIN, 'selftest-bundled-grants', 'plugin-miningledger-build', 'plugin-miningledger', 'selftest-miningledger*', 'miningledger-plugin', 'miningledger-market', 'hostguard'] },
  // The perf step budget-mining-overlay is not selected here (the measurement tier is never part of a --changed run); testmode-miningoverlay.ts is the host side of the three modes.
  { name: 'miningoverlay', label: 'plugins/miningoverlay', sample: 'plugins/miningoverlay/x.ts', paths: [/^plugins\/miningoverlay\//, /^host\/src\/testmode-miningoverlay\.ts$/],
    steps: [...COMMON, ...TOOLCHAIN, 'selftest-bundled-grants', 'selftest-manifest', 'plugin-miningoverlay-build', 'plugin-miningoverlay', 'miningoverlay-plugin', 'miningoverlay-market',
      // testmode-miningoverlay.ts is part of every test mode's host, and selftest-paths scans every host/src/*.ts for forbidden calls and profile paths
      'selftest-paths'] },
  // The perf step budget-abyss is not selected here either (the measurement tier is never part of a --changed run); testmode-abyss.ts is the host side of the three modes.
  { name: 'abyss', label: 'plugins/abyss', sample: 'plugins/abyss/x.ts', paths: [/^plugins\/abyss\//, /^host\/src\/testmode-abyss\.ts$/],
    steps: [...COMMON, ...TOOLCHAIN, 'selftest-bundled-grants', 'selftest-manifest', 'plugin-abyss-build', 'plugin-abyss', 'abyss-plugin', 'abyss-market',
      // testmode-abyss.ts is part of every test mode's host, and selftest-paths scans every host/src/*.ts for forbidden calls and profile paths
      'selftest-paths'] },
  { name: 'assets', label: 'plugins/assets', sample: 'plugins/assets/x.ts', paths: [/^plugins\/assets\//],
    steps: [...COMMON, ...TOOLCHAIN, 'selftest-bundled-grants', 'selftest-packaging', 'plugin-assets-build', 'plugin-assets', 'plugin-assets-harness', 'plugin-assets-harness-list', 'plugin-assets-harness-restart-never', 'plugin-assets-harness-tabs', 'assets-hubs'] },
  { name: 'fitmanager', label: 'plugins/fitmanager', sample: 'plugins/fitmanager/x.ts', paths: [/^plugins\/fitmanager\//], steps: [...COMMON, ...TOOLCHAIN, 'selftest-bundled-grants', 'plugin-fitmanager-build', 'plugin-fitmanager', 'fitmanager',
      // testmode-textsize.ts builds the Fit manager plugin: the three text size variants run on its files (as under fit-host)
      'ui-text-size', 'ui-text-size-dpr1.25', 'ui-text-size-dpr2'] },
  { name: 'multiclient', label: 'plugins/multiclient', sample: 'plugins/multiclient/x.ts', paths: [/^plugins\/multiclient\//],
    steps: [...COMMON, ...TOOLCHAIN, 'selftest-bundled-grants', 'plugin-multiclient-build', 'plugin-multiclient', 'selftest-multiclient*', 'fake-eve', 'multiclient-plugin', 'multiclient-e2e10', 'hostguard'] },
  // The fit engine in Go. Not selftest-cynod: engine code runs only under `cynod engine`, and the package init (regexes, the embed) is compiled by go-test.
  // Packaged steps are never selected by --changed. packages/plugin-api stays on the full gate (all API types live in one file).
  { name: 'fit-engine', label: 'cynod/internal/engine', sample: 'cynod/internal/engine/evaluate.go', paths: [/^cynod\/internal\/engine\//, /^cynod\/cmd\/cynod\/engine(_test)?\.go$/],
    steps: [...COMMON, ...TOOLCHAIN,
      // the package and cmd/cynod/engine.go are in both builds: the testhooks binary contains the engine
      'go-vet', 'go-test', 'go-test-hooks', 'go-engine-sweep', 'go-vet-hooks',
      // memcap_windows.go: the cross-build is its only Linux check
      'go-build-windows', 'go-build-windows-hooks',
      // a new import could pull a monorepo module
      'deps-clean',
      // the product binary embeds the engine and sdepack
      'cynod-product-no-hooks',
      // the real `cynod engine` binary, then end to end in the real host
      'selftest-fitproc', 'fit', 'fitmanager',
      // the same engine package compiled to js/wasm: build, then the byte-for-byte oracle against the product binary, and the data module tests under js
      'dogma-wasm-build', 'dogma-wasm-oracle', 'dogma-wasm-gojs'] },
  // The WASM build of the engine and its client package: the build, the package tests, the oracle, the Go tests under js and the GUI CSP step.
  { name: 'dogma-wasm', label: 'packages/dogma-wasm', sample: 'packages/dogma-wasm/src/client.ts', paths: [/^packages\/dogma-wasm\//, /^cynod\/cmd\/dogmawasm\//],
    steps: [...COMMON, ...TOOLCHAIN, 'dogma-wasm-build', 'dogma-wasm', 'dogma-wasm-oracle', 'dogma-wasm-gojs', 'wasm-csp'] },
  { name: 'thera', label: 'plugins/thera', sample: 'plugins/thera/x.ts', paths: [/^plugins\/thera\//], steps: [...COMMON, ...TOOLCHAIN, 'selftest-bundled-grants', 'selftest-manifest', 'plugin-thera-build', 'plugin-thera'] },
  // The Industry plugin and the industry engine's wasm client package: the plugin build reads packages/industry-wasm/dist, so both run the wasm build and its tests, then the plugin build and tests.
  // Without this rule plugins/industry took the generic plugin path (no industry-wasm-build, so the plugin built against a missing or stale dist) and packages/industry-wasm ran the full gate.
  { name: 'industry', label: 'plugins/industry or packages/industry-wasm', sample: 'plugins/industry/x.ts', paths: [/^plugins\/industry\//, /^packages\/industry-wasm\//],
    steps: [...COMMON, ...TOOLCHAIN, 'selftest-bundled-grants', 'industry-wasm-build', 'industry-wasm', 'plugin-industry-build', 'plugin-industry', 'industry-ai', 'industry-layout-wide', 'industry-layout-560', 'industry-layout-420', 'industry-layout-light', 'industry-builds', 'industry-time'] },
  // The fake ESI and Data API of the Industry GUI steps (and of the UI walk in scripts/owner-eye.sh, which no step runs).
  { name: 'industry-eye', label: 'tools/industry-eye', sample: 'tools/industry-eye/server.mjs', paths: [/^tools\/industry-eye\//], steps: [...COMMON, ...TOOLCHAIN, 'industry-wasm-build', 'industry-layout-wide', 'industry-layout-560', 'industry-layout-420', 'industry-layout-light', 'industry-builds', 'industry-time'] },
  // The wasm-csp test mode and its two fixture plugins: the GUI step on the built package, no other dogma-wasm step. selftest-paths scans every host/src/*.ts for forbidden calls and profile paths.
  // The host guard: its test mode and the module (the mode copies the built Mining Ledger and Multi-client). selftest-paths scans every host/src/*.ts for forbidden calls and profile paths.
  { name: 'hostguard', label: 'the host guard', sample: 'host/src/testmode-hostguard.ts', paths: [/^host\/src\/(testmode-|selftest-)?hostguard\.ts$/],
    steps: [...COMMON, ...TOOLCHAIN, 'selftest-hostguard', 'plugin-miningledger-build', 'plugin-multiclient-build', 'hostguard', 'selftest-paths'] },
  { name: 'wasm-csp', label: 'the wasm-csp test mode', sample: 'host/src/testmode-wasmcsp.ts', paths: [/^host\/src\/testmode-wasmcsp\.ts$/, /^host\/test\/fixtures\/wasm-csp\//],
    steps: [...COMMON, ...TOOLCHAIN, 'dogma-wasm-build', 'wasm-csp', 'selftest-paths'] },
  // The type-icons test mode and its fixture plugin: the GUI step on the built host. selftest-paths scans every host/src/*.ts for forbidden calls and profile paths.
  { name: 'type-icons', label: 'the type-icons test mode', sample: 'host/src/testmode-type-icons.ts', paths: [/^host\/src\/testmode-type-icons\.ts$/, /^host\/test\/fixtures\/type-icons\//],
    steps: [...COMMON, ...TOOLCHAIN, 'type-icons', 'selftest-paths'] },
  // The host side of the fit engine, each file by name (a new fit file runs the full gate until it is added here). Not rail-fit.gen.ts or selftest-homefit.ts (not engine code);
  // the wiring files (plugins.ts, main.ts, grants.ts, manifest.ts, permtext.ts, the preload) stay on the full gate. tsc and plugin-api-pack are covered by build-host (build:test).
  { name: 'fit-host', label: 'the host fit engine files', sample: 'host/src/fitengine.ts',
    paths: [/^host\/src\/fitengine\.ts$/, /^host\/src\/hostapi\/fitmethods\.ts$/, /^host\/src\/testmode-fit(manager)?\.ts$/, /^host\/src\/selftest-fit(engine|methods|proc)\.ts$/, /^host\/test\/fixtures\/plugins\/dev\.evecyno\.test\.fit\//],
    steps: [...COMMON, ...TOOLCHAIN, 'selftest-fitengine', 'selftest-fitmethods', 'selftest-fitproc',
      // registers the real registerFitMethods; the N-implemented list names fit
      'selftest-namespaces',
      // scans every host/src/*.ts for forbidden calls and profile paths
      'selftest-paths',
      // the product require graph from main.js reaches fitengine.js and hostapi/fitmethods.js (they must ship), it scans src for forks,
      // and PK-artifact-names scans every host/src/*.ts
      'selftest-packaging',
      // F-one-main-grant and F-main-credits-users scan every product source file under host/src (fitengine.ts, fitmethods.ts included) for main-page credit grants
      'selftest-files',
      // scans the built product dist/*.js (fitengine.js, fitmethods.js included) and host/src for hardening patterns
      'selftest-hardening',
      // SL-one-helper scans every selftest-*.ts, selftest-fit*.ts included, for a hand-rolled symlink EPERM handler
      'selftest-testhelpers',
      // main.ts imports fitengine at start; the shipped Fit manager runs on the same engine files
      'fit', 'fitmanager',
      // testmode-textsize.ts imports testmode-fitmanager.ts and builds the Fit manager plugin: the three text size variants run on the same files
      'ui-text-size', 'ui-text-size-dpr1.25', 'ui-text-size-dpr2'] },
  // The bundled plugins' asks against the host namespaces their source reads (selftest-bundled-grants): any plugin source or manifest change can add an ungranted call, so every plugin rule
  // above carries the step; the selftest file itself runs it with the scans of host/src/*.ts that read every file there.
  { name: 'bundled-grants', label: 'host/src/selftest-bundled-grants.ts', sample: 'host/src/selftest-bundled-grants.ts', paths: [/^host\/src\/selftest-bundled-grants\.ts$/],
    steps: [...COMMON, ...TOOLCHAIN, 'selftest-bundled-grants', 'selftest-paths', 'selftest-packaging', 'selftest-hardening', 'selftest-testhelpers'] },
  // The Claude Design snapshots: selftest-parity reads the whole folder (host pages against the boards), ui-settings reads the AI settings board (SET-ai-hooks-drawn), selftest-prompts reads divergence.md (P4-divergence-line), selftest-sign (SW-no-index-secret-here) walks every file under docs/, scripts/ and .github/.
  { name: 'design-snapshots', label: 'docs/open_design_sync', sample: 'docs/open_design_sync/x.html', paths: [/^docs\/open_design_sync\//],
    steps: [...COMMON, ...TOOLCHAIN, 'selftest-parity', 'ui-settings', 'selftest-prompts', 'selftest-sign'] },
  // The documents a step reads, each by name (a new document runs the full gate until it is added here with its readers):
  //   docs/user-guide.md          go-test and go-test-hooks (cynod/internal/gamelog/docs_test.go), selftest-minisign, selftest-packaging
  //   docs/theme-packages.md      selftest-themes, selftest-freeze
  //   docs/release-checklist.md   selftest-release, selftest-packaging, selftest-test-runner
  //   docs/platform-notes.md      selftest-packaging
  //   README.md                   licenses (in COMMON), selftest-packaging, selftest-sign
  //   docs/development.md         selftest-packaging, selftest-test-runner
  //   docs/open_design_sync/divergence.md   selftest-prompts (rule design-snapshots)
  //   packages/plugin-api/README.md   selftest-freeze, plugin-api-pack (a file of the packed package)
  // selftest-release also scans every repository file for a secret key, so it runs for each of them.
  { name: 'docs', label: 'the docs that steps read', sample: 'docs/user-guide.md',
    paths: [/^docs\/(user-guide|theme-packages|release-checklist|platform-notes|development)\.md$/, /^README\.md$/, /^packages\/plugin-api\/README\.md$/],
    steps: [...COMMON, ...TOOLCHAIN, 'go-test', 'go-test-hooks', 'plugin-api-pack', 'selftest-minisign', 'selftest-packaging', 'selftest-themes', 'selftest-freeze', 'selftest-release', 'selftest-sign', 'selftest-test-runner'] },
  // selftest-sign (SW-no-index-secret-here) also walks every file under scripts/, so it runs here too.
  // The test selector itself: scripts/changed-paths.sh and scripts/select-steps.mjs are read only by the runner selftests, and gate-parallel.sh and gate-plan.mjs (the parallel gate) only by selftest-gate-parallel (test.sh sources changed-paths.sh and runs select-steps.mjs
  // before any step, but no product step reads either). Not test.sh or scripts/test-steps.sh: they run every step, so a change there keeps the full gate.
  { name: 'selector', label: 'the test selector', sample: 'scripts/select-steps.mjs',
    paths: [/^scripts\/(changed-paths\.sh|select-steps\.mjs|selftest-select-steps\.mjs|selftest-test-runner\.mjs|gate-parallel\.sh|gate-plan\.mjs|selftest-gate-parallel\.mjs)$/],
    steps: [...COMMON, ...TOOLCHAIN, 'selftest-select-steps', 'selftest-test-runner', 'selftest-gate-parallel', 'selftest-sign'] },
  // The build script for manual testing (scripts/owner-test-build.sh) and its selftest: nothing else reads them.
  { name: 'owner-build', label: 'the owner test build script', sample: 'scripts/owner-test-build.sh',
    paths: [/^scripts\/(owner-test-build\.sh|selftest-owner-build\.mjs)$/],
    steps: [...COMMON, 'selftest-select-steps', 'selftest-owner-build'] },
  // The scan for internal ids and private data, the comments-only check and the reader they share: only their own tests read them (and selftest-sign, see above).
  { name: 'public-scan', label: 'the public scan and the comments check', sample: 'scripts/public-scan.mjs',
    paths: [/^scripts\/(public-scan\.mjs|public-scan-allow\.json|comments-check\.mjs|test-public-scan\.mjs|test-comments-check\.mjs|lib\/comments\.mjs|lib\/gospans\/.+)$/],
    steps: [...COMMON, ...TOOLCHAIN, 'public-scan-test', 'selftest-sign'] },
  // host/package.json, only when its change stays inside scripts["test:selftests"] (proven from the content by selftestListOnly): that list names the
  // node selftests for `npm run test:selftests`; test.sh never reads it (it runs each selftest-<t> by name). Every selftest and the builds run.
  // Any other change (dependencies, another script: every GUI step runs one, main, name, version) runs the full gate, and so does package-lock.json.
  { name: 'selftest-list', label: 'host/package.json test:selftests', sample: 'host/package.json', needsProof: true, paths: [/^host\/package\.json$/],
    steps: [...COMMON, ...TOOLCHAIN, 'selftest-*'] },
];
// Paths that no test step reads (the lane notes in .superpowers/): they do not widen a plugin-only change. Only COMMON runs for them (licenses scans tracked notes too). docs/** and
// *.md are NOT neutral: real steps read them (licenses scans every file), so only the ones the docs and design-snapshots rules name are narrowed; any other runs the full gate.
export const NEUTRAL = [/^\.superpowers\//];

// host/src/testmode-<x>.ts and selftest-<x>.ts that no rule above names run their own steps (testFileSteps), read from the sources:
// every file that imports <x> at run time (test files only; any other importer: the full gate), the modes testmode-dispatch.ts starts from
// those files, the self tests among them and those that name the file, and the self tests that scan the whole source tree (TEST_SCANS).
// A quoted file name ('testmode-x.js' as a preload or a child process) counts as an import; a test outside host/src that reads one is in READERS.
export const TEST_FILE = /^host\/src\/((?:testmode|selftest)-[a-z0-9-]+)\.ts$/;
export const TEST_SCANS = ['selftest-paths', 'selftest-packaging', 'selftest-hardening', 'selftest-testhelpers', 'selftest-files', 'selftest-grants', 'selftest-datasets', 'selftest-egress', 'selftest-release', 'selftest-select-steps', 'selftest-ai'];
// The modes whose step does not carry the mode's name. [] : no step of the merge check runs the mode: opt-in walks, pictures, and map-packaged
// (only appimage-map-packaged runs it, and --changed never builds the packaged app). The build and the scans are their check.
export const MODE_STEPS = {
  'multiclient-plugin': ['multiclient-plugin', 'multiclient-e2e10'],
  'multiclient-demo': ['multiclient-e2e10', 'budget', 'budget-badges'],
  'miningoverlay-demo': ['budget-mining-overlay'],
  'abyss-demo': ['budget-abyss'],
  'map-plugin': ['map-plugin', 'map-persist', 'map-soak', 'map-kwin-x11', 'map-plugin-dpr1.25', 'map-plugin-dpr1.5', 'map-plugin-dpr2', 'map-plugin-dpr3-text150'],
  'ui-text-size': ['ui-text-size', 'ui-text-size-dpr1.25', 'ui-text-size-dpr2'],
  'store-orphan': ['store'],
  'map-packaged': [], 'map-demo': [], 'memory': [], 'market-shots': [], 'assets-shots': [], 'assets-host-shots': [], 'industry-consent-shots': [],
  'owner-eye': [], 'owner-eye-fit': [], 'owner-eye-thera': [], 'owner-eye-industry': [], 'owner-eye-ot3d': [], 'owner-eye-scout-m46': [], 'owner-eye-sources': [],
};
// Tests outside host/src that read a test file as text, so a change to it must run them too. selftest-select-steps searches the tree for such readers.
export const READERS = {
  'testmode-industry-eye': ['eye-longtask'], // host/scripts/test-eye-longtask.mjs
  'testmode-industry-world': ['eye-longtask'], // the same test reads it
  'testmode-gamelog-gen': ['plugin-miningledger-build', 'plugin-miningledger'], // plugins/miningledger/test/feeder-shape.test.ts
  'testmode-budgetindustry': ['industry-wasm-build', 'plugin-industry-build', 'plugin-industry'], // plugins/industry/test/fakes/perfhook.ts
  'testmode-layout-rules': ['plugin-assets-build', 'plugin-assets-harness-tabs'], // plugins/assets/scripts/harness.mjs
};
export const modeSteps = mode => MODE_STEPS[mode] ?? (ALL_STEPS.includes(mode) ? [mode] : null);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// runtimeImports(text): the relative modules a source loads at run time (an `import type` is erased, tsc in build-host checks it).
export function runtimeImports(text) {
  const out = [];
  for (const m of text.matchAll(/^(?:import|export)\s+(type\s+)?[^;'"]*?\bfrom\s+['"](\.[^'"]+)['"]/gm)) if (!m[1]) out.push(m[2]);
  for (const m of text.matchAll(/(?:^import\s+|\bimport\(\s*)['"](\.[^'"]+)['"]/gm)) out.push(m[1]);
  return out;
}

// namedModules(text): the test files a source names in a quoted string ('testmode-x.js', './selftest-y'): loaded or read by name, not imported.
export const namedModules = text => [...text.replace(/\bfrom\s+['"][^'"]*['"]|\bimport\(\s*['"][^'"]*['"]|^import\s+['"][^'"]*['"]/gm, '').matchAll(/['"`](?:\.\/)?((?:testmode|selftest)-[a-z0-9-]+)(?:\.js|\.ts)?['"`]/g)].map(m => m[1]);

// dispatchModes(text, files): the modes of testmode-dispatch.ts that call something one of `files` (module names) exports; null when the
// dispatcher uses it outside a `case` line (at load, for every mode).
export function dispatchModes(text, files) {
  const symbols = [];
  for (const m of text.matchAll(/^import\s+\{([^}]*)\}\s+from\s+'\.\/([^']+)';/gm)) {
    if (files.has(m[2])) symbols.push(...m[1].split(',').map(x => x.trim()).filter(x => x && !x.startsWith('type ')).map(x => x.split(/\s+as\s+/).pop()));
  }
  const modes = new Set();
  for (const line of text.split('\n')) {
    if (/^import\s/.test(line)) continue;
    const code = line.replace(/\/\/.*$/, '');
    for (const sym of symbols) {
      if (!new RegExp(`\\b${sym}\\b`).test(code)) continue;
      const c = /^\s*case '([a-z0-9-]+)':/.exec(code);
      if (!c) return null;
      modes.add(c[1]);
    }
  }
  return [...modes];
}

// testFileSteps(p, root) -> the steps for one test source, or null: not one, or something this cannot reason about.
// othersOnly: for a path a rule already covers, without the steps of the file's own mode (the rule names those): the scans and what other readers add.
export function testFileSteps(p, root = ROOT, othersOnly = false) {
  const target = TEST_FILE.exec(p)?.[1];
  if (!target) return null;
  const src = path.join(root, 'host', 'src');
  const importers = new Map(); // module -> modules that load it
  const text = new Map();
  try {
    for (const f of fs.readdirSync(src, { recursive: true })) {
      const rel = String(f).replace(/\\/g, '/');
      if (rel.endsWith('.ts')) text.set(rel.slice(0, -3), fs.readFileSync(path.join(src, rel), 'utf8'));
    }
  } catch { return null; }
  if (!text.has(target)) return null; // deleted or renamed
  const loads = (dep, by) => (importers.get(dep) ?? importers.set(dep, new Set()).get(dep)).add(by);
  for (const [name, body] of text) {
    for (const spec of runtimeImports(body)) loads(path.posix.join(path.posix.dirname(name), spec), name);
    if (name.startsWith('loadtest-')) continue; // opt-in load tests start self tests by name; no default step runs them
    for (const dep of namedModules(body)) if (dep !== name) loads(dep, name);
  }
  const closure = new Set([target]);
  for (const name of closure) { // the set grows while it is walked
    for (const up of importers.get(name) ?? []) {
      if (up === 'testmode-dispatch') continue;
      if (!/^(testmode|selftest)-/.test(up)) return null; // product code or a shared helper loads it
      closure.add(up);
    }
  }
  if (target === 'testmode-dispatch') return null;
  if (othersOnly) closure.delete(target);
  const modes = dispatchModes(text.get('testmode-dispatch') ?? '', closure);
  if (modes === null) return null;
  const steps = new Set(TEST_SCANS);
  for (const mode of modes) {
    const s = modeSteps(mode);
    if (s === null) return null;
    s.forEach(x => steps.add(x));
  }
  const named = new RegExp(`\\b${target}(?![a-z0-9-])`);
  for (const [name, body] of text) {
    if (name.startsWith('selftest-') && (closure.has(name) || named.test(body))) steps.add(name);
  }
  for (const name of closure) (READERS[name] ?? []).forEach(x => steps.add(x));
  if (steps.has('e2e-esi')) steps.add('no-fake-tokens'); // the scan of that run's logs for a leaked token
  return ALL_STEPS.filter(s => steps.has(s)); // a self test file with no step of its own adds only the scans
}

// selftestListOnly(base, cwd): true only when host/package.json at the merge base of <base> and HEAD and the file in the working tree (so committed,
// staged and unstaged changes all count) parse as JSON and are the same once scripts["test:selftests"] is left out. Any doubt (a git error, a missing
// or unparsable file, no scripts object, a reordered key) is false: the full gate.
// kind 'stamp' (test.sh's last-green commit, which need not be an ancestor of HEAD): the stamp's own copy is the "before", no merge base.
export function selftestListOnly(base, cwd = process.cwd(), kind = 'given') {
  try {
    const git = a => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
    const mb = kind === 'stamp' ? base : git(['merge-base', base, 'HEAD']).trim();
    const rest = text => {
      const j = JSON.parse(text);
      if (!j || typeof j !== 'object' || Array.isArray(j) || !j.scripts || typeof j.scripts !== 'object' || Array.isArray(j.scripts)) return null;
      const { 'test:selftests': _list, ...scripts } = j.scripts;
      return JSON.stringify({ ...j, scripts });
    };
    const before = rest(git(['show', `${mb}:host/package.json`]));
    const after = rest(fs.readFileSync(path.join(cwd, 'host', 'package.json'), 'utf8'));
    return before !== null && before === after;
  } catch { return false; }
}

// ruleProblems(rules, steps): a literal entry that is not a step, or a "*" prefix that matches no step. select() drops such entries silently, so they are checked here.
export const ruleProblems = (rules, steps) => rules.flatMap(r => r.steps.flatMap(p => p.endsWith('*')
  ? (steps.some(s => s.startsWith(p.slice(0, -1))) ? [] : [`${r.name}: no step matches ${p}`])
  : (steps.includes(p) ? [] : [`${r.name}: ${p} is not a step`])));

// The parallel full gate (scripts/gate-plan.mjs) plans every step of ALL_STEPS except these:
// PERF_STEPS: the measurement tier (literal in test.sh, checked by selftest-test-runner); WHOLE_RUN: the checks that scan every log of one run, so they run once over all shards' logs after the merge;
// NO_VERDICT: quit-signals-sigint is a round of quit-signals, test.sh prints no verdict line for it.
export const PERF_STEPS = ['budget', 'budget-badges', 'budget-mining-overlay', 'budget-wasm', 'budget-abyss', 'budget-industry', 'idle-frames', 'map-soak', 'map-kwin-x11', 'map-plugin-dpr1.25', 'map-plugin-dpr1.5', 'map-plugin-dpr2', 'map-plugin-dpr3-text150'];
export const WHOLE_RUN = ['no-fake-tokens', 'sb-all-kinds', 'no-names'];
export const NO_VERDICT = ['quit-signals-sigint'];
export const gateSteps = (steps = ALL_STEPS) => steps.filter(s => !PERF_STEPS.includes(s) && !WHOLE_RUN.includes(s) && !NO_VERDICT.includes(s));

// --only: the named steps plus what they need. GUI_FIRST is the first step of the GUI group in ALL_STEPS; the steps before it are the unit group.
export const GUI_FIRST = 'fake-eve';
// The steps test.sh prints SKIP lines for when the fake EVE is not up (test.sh: the `for _s in sandbox ...` line).
export const FAKE_EVE_BLOCK = ['sandbox', 'egress', 'logs', 'api-surface', 'services', 'clipboard', 'multiclient', 'multiclient-plugin', 'overlay-rect', 'process-model', 'stack-margin', 'multiclient-e2e10', 'budget', 'budget-badges', 'budget-mining-overlay', 'badges-probe'];
// Steps that need no build at all (no host build, no plugin-api pack).
export const STANDALONE = ['licenses', 'deps-clean', 'go-vet', 'go-test', 'go-test-hooks', 'go-engine-sweep', 'go-vet-hooks', 'go-build-windows', 'go-build-windows-hooks', 'shared-sync', 'selftest-select-steps', 'selftest-test-runner', 'selftest-gate-parallel', 'selftest-owner-build', 'eye-longtask', 'public-scan', 'public-scan-test', 'keypad-grab', 'dogma-wasm-gojs'];
// Steps that run on the dist-linux build.
export const DIST_STEPS = ['test-package-layout', 'appimage-ozone', 'appimage-fuses', 'appimage-debug-refused', 'appimage-desktop-integration', 'appimage-egress', 'appimage-stack-margin', 'appimage-multiclient', 'appimage-map-packaged', 'quit-signals', 'quit-signals-sigint'];
// Prerequisites the name rules cannot see.
// quit-signals-sigint is the SIGINT round of quit-signals (test.sh runs no step of that name), so naming it runs its parent
export const ONLY_NEEDS = { 'public-scan': ['npm-ci'], 'public-scan-test': ['npm-ci'], 'no-fake-tokens': ['e2e-esi'], 'quit-signals-sigint': ['quit-signals'], 'selftest-store': ['store-core-build'], 'selftest-packaging': ['plugin-assets-build'], 'dogma-wasm-oracle': ['dogma-wasm-build'], 'wasm-csp': ['dogma-wasm-build'], 'plugin-industry-build': ['industry-wasm-build'], 'plugin-industry': ['industry-wasm-build'], 'industry-ai': ['industry-wasm-build'], 'industry-builds': ['industry-wasm-build'], 'industry-layout-wide': ['industry-wasm-build'], 'industry-layout-560': ['industry-wasm-build'], 'industry-layout-420': ['industry-wasm-build'], 'industry-layout-light': ['industry-wasm-build'], 'industry-time': ['industry-wasm-build'], 'budget-industry': ['industry-wasm-build'] }; // selftest-store runs the node:test suite that store-core-build writes to packages/store-core/build/test; selftest-packaging checks the built folders under plugins/, which plugin-assets-build --release writes; the oracle and wasm-csp read packages/dogma-wasm/build/dist, which dogma-wasm-build writes; the Industry plugin build reads packages/industry-wasm/dist, which industry-wasm-build writes (budget-industry builds the plugin itself, so --perf and --only budget-industry need it too)
export const ONLY_REFUSED = {
  'sb-all-kinds': 'it checks the SB_ALL lines of every GUI mode of the run: run the full gate',
  'no-names': 'it scans only the logs this run wrote, so on its own it checks nothing: run the full gate',
};

// onlySelection(names, steps): the --only answer, or { error }. `steps` lets the selftest feed synthetic tables.
export function onlySelection(names, steps = ALL_STEPS) {
  const given = names.map(n => n.trim()).filter(Boolean);
  if (given.length === 0) return { error: 'no step named' };
  const picked = new Set();
  for (const n of given) {
    if (n.endsWith('*')) {
      const hits = steps.filter(s => s.startsWith(n.slice(0, -1)));
      if (hits.length === 0) return { error: `no step matches '${n}'; valid steps: ${steps.join(' ')}` };
      hits.forEach(h => picked.add(h));
    } else if (!steps.includes(n)) return { error: `unknown step '${n}'; valid steps: ${steps.join(' ')}` };
    else picked.add(n);
  }
  for (const x of picked) if (ONLY_REFUSED[x]) return { error: `${x}: ${ONLY_REFUSED[x]}` };
  const all = new Set(picked);
  const add = n => { if (steps.includes(n)) all.add(n); };
  for (const x of picked) {
    (ONLY_NEEDS[x] ?? []).forEach(add);
    add(`${x}-build`);
    const m = /^plugin-([a-z0-9]+)-.+/.exec(x);
    if (m) add(`plugin-${m[1]}-build`);
    if (FAKE_EVE_BLOCK.includes(x)) add('fake-eve');
    if (DIST_STEPS.includes(x)) add('dist-linux');
    if (!STANDALONE.includes(x)) { TOOLCHAIN.forEach(add); add('plugin-api-pack'); }
  }
  const out = steps.filter(s => all.has(s));
  const added = out.filter(s => !picked.has(s));
  return { mode: 'partial', why: `--only ${names.join(',')}: ${picked.size} named, ${added.length ? `plus ${added.join(', ')} they need` : 'nothing else needed'}`, steps: out };
}

const expand = pats => ALL_STEPS.filter(s => pats.some(p => (p.endsWith('*') ? s.startsWith(p.slice(0, -1)) : s === p)));

// pluginSteps(name, steps): the steps of one plugin by name: plugin-<n>, plugin-<n>-*, <n>-plugin, <n>-plugin-*, selftest-<n>, selftest-<n>-* (the `-` is the boundary).
export function pluginSteps(name, steps = ALL_STEPS) {
  return steps.filter(s => [`plugin-${name}`, `${name}-plugin`, `selftest-${name}`].some(b => s === b || s.startsWith(`${b}-`)));
}
const PLUGIN_PATH = /^plugins\/([a-z0-9][a-z0-9-]*)\//;

// select(paths, proven) -> { mode: 'full' | 'partial' | 'none', why, steps: string[] }. proven: the paths whose change a needsProof rule may take.
// testSteps: testFileSteps, replaced by the selftest.
export function select(paths, proven = new Set(), testSteps = testFileSteps) {
  const list = paths.map(p => p.replace(/[\r\n]+$/, '').replace(/\\/g, '/')).filter(Boolean);
  if (list.length === 0) return { mode: 'none', why: 'no changed files', steps: [] };
  const hit = new Set();
  const generic = new Set(); // plugins/<name> that no explicit rule covers
  const own = new Set(); // the steps of changed test files (testFileSteps)
  const testFiles = [];
  for (const p of list) {
    if (NEUTRAL.some(re => re.test(p))) continue;
    const rule = RULES.find(r => r.paths.some(re => re.test(p)) && (!r.needsProof || proven.has(p)));
    const gm = rule ? null : PLUGIN_PATH.exec(p);
    if (gm) { generic.add(gm[1]); continue; }
    if (!rule) {
      const t = testSteps(p);
      if (t) { t.forEach(x => own.add(x)); testFiles.push(p); continue; }
      return { mode: 'full', why: `${p} is not covered by a narrower rule: the full gate`, steps: ALL_STEPS.slice() };
    }
    hit.add(rule.name);
    // a rule names the steps of its area; a test file is also read by the source scans, and another mode's self test may import it
    if (TEST_FILE.test(p)) {
      const extra = testSteps(p, undefined, true) ?? TEST_SCANS;
      extra.forEach(x => own.add(x));
      const named = expand(rule.steps);
      if (extra.some(x => !TEST_SCANS.includes(x) && !named.includes(x))) testFiles.push(p); // the why line names the file only when it adds to the rule and the scans
    }
  }
  if (hit.size === 0 && generic.size === 0 && own.size === 0) return { mode: 'partial', why: 'only .superpowers/ changed: just the whole-tree checks', steps: ALL_STEPS.filter(s => COMMON.includes(s)) };
  const rules = RULES.filter(r => hit.has(r.name));
  const wanted = rules.flatMap(r => r.steps);
  const labels = rules.map(r => r.label);
  const hints = [];
  if (own.size) {
    // what --only would add for these steps (the builds, the fake EVE), plus the whole-tree checks
    const res = onlySelection([...own]);
    if ('error' in res) return { mode: 'full', why: `${res.error}: the full gate`, steps: ALL_STEPS.slice() };
    wanted.push(...res.steps, ...COMMON);
    if (testFiles.length) labels.push(`the test file${testFiles.length > 1 ? 's' : ''} ${testFiles.map(f => path.posix.basename(f)).join(', ')}`);
  }
  for (const n of generic) {
    const own = pluginSteps(n);
    wanted.push(...TOOLCHAIN, 'selftest-bundled-grants');   // any plugin source or manifest change can add an ungranted host call
    wanted.push(...COMMON);
    labels.push(`plugins/${n}`);
    if (own.length === 0) { hints.push(`plugins/${n} has no test.sh steps: run its own tests, for example node --test plugins/${n}/build/test/*.test.js`); continue; }
    wanted.push(...TOOLCHAIN, ...own);
    if (own.some(x => FAKE_EVE_BLOCK.includes(x))) wanted.push(GUI_FIRST);
  }
  const steps = ALL_STEPS.filter(s => expand(wanted).includes(s));
  return { mode: 'partial', why: `only ${labels.join(' + ')} changed${hints.map(h => ` (${h})`).join('')}`, steps };
}

export function render(res) {
  const n = res.mode === 'full' ? ALL_STEPS.length : res.steps.length;
  return [`SELECTED ${n} of ${ALL_STEPS.length} steps: ${res.why}`, `MODE ${res.mode}`, ...(res.mode === 'partial' ? res.steps.map(s => `STEP ${s}`) : [])].join('\n') + '\n';
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === '--list' && args.length === 1) { process.stdout.write(ALL_STEPS.join('\n') + '\n'); process.exit(0); }
  if (args[0] === '--only' && args.length === 2 && args[1] && !args[1].startsWith('-')) {
    const res = onlySelection(args[1].split(','));
    if ('error' in res) { console.error(`select-steps: ${res.error}`); process.exit(2); }
    process.stdout.write(render(res)); process.exit(0);
  }
  const base = args[0] === '--base' && args[1] ? args[1] : null;
  const kind = base && args.length === 4 && args[2] === '--base-kind' ? args[3] : 'given';
  if (args.length > 0 && !(base && (args.length === 2 || (args.length === 4 && ['given', 'stamp', 'head'].includes(kind))))) { console.error('usage: node scripts/select-steps.mjs [--base <ref> [--base-kind given|stamp|head]] | --list | --only <a,b,c*>  (the changed paths on stdin for the first form)'); process.exit(2); }
  const paths = fs.readFileSync(0, 'utf8').split(/\0|\n/);
  const proven = new Set(base && paths.some(p => p.replace(/[\r\n]+$/, '').replace(/\\/g, '/') === 'host/package.json') && selftestListOnly(base, process.cwd(), kind) ? ['host/package.json'] : []);
  process.stdout.write(render(select(paths, proven)));
}
