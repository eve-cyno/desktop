// Test build: the product config plus the fixture plugins the --test= modes load. Never shipped to users.
// Own output dir, appId, productName and artifact name, so a test package never overwrites or installs over the product.
const base = require('./electron-builder.config.cjs');

module.exports = {
  ...base,
  appId: 'dev.evecyno.desktop.test',
  productName: 'EVE-Cyno Test',
  artifactName: 'EVE-Cyno-test.${ext}',
  extraMetadata: { desktopName: 'dev.evecyno.desktop.test.desktop' }, // own Wayland app_id and portal/scheme target, not the product's
  directories: { ...base.directories, output: 'release-test' },
  // The product's installer options and the test name, but no data page (include: null; leaving the key out would fall back to
  // build/installer.nsh): the data page deletes the product's profile and keychain service, which a test build never uses (it keeps
  // its own, paths.ts profileFor), so the test uninstaller must never offer it. installer.nsh also defines its
  // macros for the product appId only. No directory page either: the folder guard that refuses a non-empty folder lives in that
  // installer.nsh, so a test installer keeps the fixed per-user folder.
  nsis: { ...base.nsis, include: null, allowToChangeInstallationDirectory: false, artifactName: 'EVE-Cyno-test.${ext}' },
  // The test modes, the scripted cynod, the fake AI provider and the name guard: the product package leaves them out (selftest-packaging.ts).
  // win-updater-verify (the updater mode's UP-electron-verify) runs the fake release server and signs with the committed test keys, so
  // a test package carries both (the product's `!test/**` stays out of this list; the matching `!test/fixtures/**` is kept).
  files: [
    ...base.files.filter(f => !/^!dist\/(testmode|egress-test|clipboardtest|symlinktest|nameguard|selfcheck|manifest-shapes|hostapi\/fakecynod|fakeai|fakeclaude)/.test(f) && f !== '!test/**'),
    'test/fake-release/server.mjs',
    'test/keys/test-release.key', 'test/keys/test-release.pub', 'test/keys/test-index.key', 'test/keys/test-index.pub',
  ],
  extraResources: [
    // The sidecar with the testhooks tag replaces the product one; no product sidecar ships in a test package.
    ...base.extraResources.map(r => (r.to === 'cynod/' ? { ...r, from: '../cynod/bin/test/' } : r)),
    // Their own directory: app-resources/plugins is the built-in plugins directory, which a plain start scans (paths.ts fixturesDir).
    // No env file, as in the base config (PK-no-env-file).
    { from: 'test/fixtures/plugins/', to: 'app-resources/test-plugins/', filter: ['**/*', '!**/*.[Ee][Nn][Vv]', '!**/.[Ee][Nn][Vv].*'] },
  ],
};
