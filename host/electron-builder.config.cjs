// Product build: no test hooks, no fixture plugins. The test build (electron-builder.test.cjs) extends this.
// The icon set of build/icons (scripts/build-icons.cjs), an assisted per-user NSIS installer with build/installer.nsh (the uninstaller's
// opt-in data removal), EVE-Cyno-${version}-setup.exe and an unversioned EVE-Cyno.AppImage (the in-place update keeps the name).
// No extraResources entry copies an env file (a stray .env with secrets next to the sidecar or a theme), in any letter case: PK-no-env-file.
const NO_ENV = ['!**/*.[Ee][Nn][Vv]', '!**/.[Ee][Nn][Vv].*'];
module.exports = {
  "appId": "dev.evecyno.desktop",
  "productName": "EVE-Cyno",
  "artifactName": "EVE-Cyno.${ext}", // the AppImage; the installer names itself below
  "afterPack": "scripts/after-pack.cjs",
  "directories": {
    "output": "release"
  },
  "files": [
    "dist/*.js",
    "dist/ai/*.js",
    "dist/ai/providers/*.js",
    "dist/characters/*.js",
    "dist/hostapi/*.js",
    "dist/hostui/*.js",
    "dist/market/*.js",
    "dist/themes/*.js",
    "dist/updater/*.js",
    "dist/store/*.js",
    "dist/renderer/**",
    "dist/schemas/*.json",
    "package.json",
    "!dist/selftest-*.js",
    "!dist/loadtest-*.js",
    "!dist/livetest-*.js",
    "!dist/store/guard-table.gen.js",
    "!dist/store/guard-run.gen.js",
    "!dist/nameguard.js",
    "!dist/selfcheck.js",
    "!dist/manifest-shapes.js",
    "!dist/hostapi/fakecynod.js",
    "!dist/fakeai.js",
    "!dist/fakeclaude.js",
    "!dist/testmode-*.js",
    "!dist/testmodes.js",
    "!dist/egress-test.js",
    "!dist/clipboardtest.js",
    "!dist/symlinktest.js",
    "!test/**",
    "!test/fixtures/**"
  ],
  "extraResources": [
    {
      "from": "../cynod/bin/product/",
      "to": "cynod/",
      "filter": ["**/*", ...NO_ENV]
    },
    {
      // The icon set the desktop integration copies into the user's icon theme (resources/icons; desktopentry.ts).
      "from": "build/icons/",
      "to": "icons/",
      "filter": ["*.png", ...NO_ENV]
    },
    {
      "from": "themes/",
      "to": "app-resources/themes/",
      "filter": [
        "**/theme.json",
        "**/LICENSE*",
        ...NO_ENV
      ]
    },
    {
      // The built-in multi-client plugin: the folder plugins/multiclient/scripts/build.mjs writes (the dist:* scripts run it with
      // --release first), under app-resources/plugins/, the built-in plugins directory every start scans (paths.ts builtinPluginsDir).
      // PK-builtin-multiclient.
      "from": "../plugins/multiclient/dist/dev.evecyno.multiclient/",
      "to": "app-resources/plugins/dev.evecyno.multiclient/",
      "filter": ["**/*", ...NO_ENV]
    },
    {
      // The built-in map plugin: plugins/map/scripts/build.mjs --release (run first by the dist:* scripts) writes this folder. PK-builtin-map.
      "from": "../plugins/map/dist/dev.evecyno.map/",
      "to": "app-resources/plugins/dev.evecyno.map/",
      "filter": ["**/*", ...NO_ENV]
    },
    {
      // The built-in AI chat plugin: plugins/aichat/scripts/build.mjs --release (run first by the dist:* scripts) writes this folder. PK-builtin-aichat.
      "from": "../plugins/aichat/dist/dev.evecyno.aichat/",
      "to": "app-resources/plugins/dev.evecyno.aichat/",
      "filter": ["**/*", ...NO_ENV]
    },
    {
      // The built-in Fit manager plugin: plugins/fitmanager/scripts/build.mjs --release (run first by the dist:* scripts) writes this folder,
      // the shipped variant (no fake engine, no IndexedDB store). PK-builtin-fitmanager.
      "from": "../plugins/fitmanager/dist/dev.evecyno.fitmanager/",
      "to": "app-resources/plugins/dev.evecyno.fitmanager/",
      "filter": ["**/*", ...NO_ENV]
    },
    {
      // The built-in Assets plugin: plugins/assets/scripts/build.mjs --release (the last plugin build of the dist:* scripts, just before electron-builder) writes this folder: plugin.json, main.html,
      // style.css and the compiled src (pages, worker); no tests, design boards or build/ copy. PK-builtin-assets.
      "from": "../plugins/assets/dist/dev.evecyno.assets/",
      "to": "app-resources/plugins/dev.evecyno.assets/",
      "filter": ["**/*", ...NO_ENV]
    },
    {
      // The host data packs (API 1.3.0): host/data/sde.universe/ (manifest.json + universe.json, built by host/scripts/build-universe-pack.mjs)
      // under app-resources/data/, where paths.ts bundledDataDir looks. PK-data-pack.
      "from": "data/sde.universe/",
      "to": "app-resources/data/sde.universe/",
      "filter": ["**/*", ...NO_ENV]
    },
    {
      // host/data/sde.types/ (types.json + manifest.json, built by host/scripts/build-types-pack.mjs), same place. PK-data-pack.
      "from": "data/sde.types/",
      "to": "app-resources/data/sde.types/",
      "filter": ["**/*", ...NO_ENV]
    }
  ],
  "linux": {
    "target": [
      "AppImage"
    ],
    "category": "Game",
    "icon": "build/icons"
  },
  "win": {
    "target": [
      "nsis"
    ],
    "icon": "build/icons/512x512.png" // electron-builder derives the .ico
  },
  // Assisted, per user, no admin, with a directory page (tester request 2026-11-20); shortcuts named after productName; the app starts at the end. The uninstaller's data page:
  // build/installer.nsh (selftest-packaging PK-nsis, PK-nsis-delete-gated).
  "nsis": {
    "oneClick": false,
    "perMachine": false,
    "allowElevation": false,
    "allowToChangeInstallationDirectory": true,
    "createDesktopShortcut": true,
    "createStartMenuShortcut": true,
    "shortcutName": "${productName}",
    "runAfterFinish": true,
    "include": "build/installer.nsh",
    "artifactName": "EVE-Cyno-${version}-setup.${ext}"
  }
};
