# Development notes

For people who work on the code. A first build is described in the [README](../README.md#build-from-source). Paths in this page start at
the repository root.

## Layout

- `cynod/` - local daemon
- `host/` - desktop host application
- `packages/plugin-api/` - plugin SDK (MIT)
- `tools/` - developer tooling (`tools/fake-eve` is a fake EVE client the runners start with the host's Electron;
  `tools/fake-sso` is a fake EVE SSO and ESI for the end-to-end ESI step; `tools/measure` holds manual startup, memory and
  screenshot-diff scripts, not run by the gates)
- `docs/` - documentation
- `scripts/` - repository scripts (for example `scripts/check-licenses.sh`)
  - `scripts/changed-paths.sh` - sourced by `test.sh`: the paths `./test.sh --changed` looks at, and a strict reader for the selector's answer

## Build and test

### The local gate

Run the full local gate with `./test.sh` (Linux only: it needs GNU `readlink -f`, `setsid` and `timeout -k`) or
`powershell -NoProfile -ExecutionPolicy Bypass -File test.ps1` (Windows).

`./test.sh` skips `go-build-windows` when `cynod/` and the Go version are unchanged since its last PASS; `./test.sh --no-cache` (or `TEST_NO_CACHE=1`) always builds it, and is the form for a release gate. `./test.sh --list` prints the step names; `./test.sh --only <step,...>` runs named steps with their builds (a trailing `*` is a prefix); `./test.sh --changed [BASE]` runs the steps the changed paths can affect (default base: the last green full run of this checkout, else only uncommitted changes); both run headless unless `--desktop`.

A merge runs the tests chosen for the change: `./test.sh --changed main` prints the choice and runs it (`--only` is not a gate). On a `wt/*` branch a full, `--unit`, `--gui` or `--changed` run happens once; a second one is refused unless `--again` is given. The full gate is `./test.sh --headless --no-cache`; it runs on `main` once per batch of merges, before a release and at night.

`scripts/gate-parallel.sh` is an accepted equal form: the same steps in N shards (own worktree and Xvfb each; by default 10, at most one per 3 threads and one per 6 GiB of RAM, `-j N` overrides), with the whole-run checks over all shard logs and one `SUMMARY`. `stack-margin` and `fit` measure time and run after the shards, alone. Up to 5 red steps then run once more, alone; one that passes counts as `FLAKY`, is named in the summary and logged to `~/.local/state/eve-cyno/gate-flaky.tsv` (`EVECYNO_NO_RETRY=1` turns the second run off). `dogma-wasm-oracle` runs only when the engine, `cynod/cmd/dogmawasm`, `packages/dogma-wasm` or the data pin changed, or with `--nightly`.

It tests the committed HEAD and refuses tracked changes. Run `scripts/gate-parallel.sh`; `scripts/gate-parallel.sh --dry-run` prints the plan and runs nothing; `--clean` removes the shard worktrees.

### Performance steps

`./test.sh --perf` holds the measurements the full run skips (`budget`, `budget-badges`, `budget-mining-overlay`, `budget-wasm`, `idle-frames`, `map-soak`, `map-kwin-x11`, the map dpr reruns, among them `map-plugin-dpr3-text150`: OS scale 2 with the text size at 150 %, the largest effective dpr, 3): it runs on the real desktop, alone on the machine, with no EVE client open, and is also run before a merge when a change touched `plugins/map`, `plugins/multiclient`, `tools/measure`, host code that draws windows, overlays or thumbnails, or one of those steps.

Four known-flaky steps get one retry, shown as `FLAKY` and counted in `flaky=` (`EVECYNO_NO_RETRY=1` turns it off).

### Memory cap

`./test.sh` runs itself in a systemd scope with a memory cap (`EVECYNO_TEST_MEMMAX`, default `16G`). There is no CPU limit: the tests use the whole machine. Where that is impossible (no `systemd-run`, no systemd user manager: an SSH login, a container) it prints `info cap: running without a memory cap (<reason>)`; a full run then refuses unless `EVECYNO_NO_CAP=1` is set on purpose, which also turns the cap off on a machine that has one.

### Selftests

Every `selftest-*` step must end with `SELFTEST OK <name> <n> checks` (`<name>` is the step name without `selftest-`); both runners fail a step that exits 0 without exactly one such line.

A selftest gets it from `host/src/selfcheck.ts`: `const t = selftest('<name>')`, `t.check(label, ok)` (or `t.count(ok)` with its own printer), and `t.end()` as the last statement after the last `await`, never in `exit`, `finally` or `catch`.

Await every check-bearing promise before `end()`, and count every failure through `check` or `count`: `end()` overwrites `process.exitCode`. A platform with nothing to check passes a reason: `t.end(reason)`.

There is no CI; local gates are the check. Licence mapping: `bash scripts/check-licenses.sh`.

### The two `cynod` builds

`cynod` builds twice: `go -C cynod build -o bin/product/cynod ./cmd/cynod` is the product sidecar and has no test seams;
`go -C cynod build -tags testhooks -o bin/test/cynod ./cmd/cynod` adds the fake SSO and ESI endpoints and a secrets file
(`EVECYNO_TEST_SSO_METADATA_URL`, `EVECYNO_TEST_ESI_BASE_URL`, `EVECYNO_TEST_SECRETS_FILE`). A test host build (`build:test`)
starts `bin/test`, a product build starts `bin/product`; `scripts/check-cynod-product.sh` proves the product binary lacks the test tag and strings.

### Manual check of the OS capabilities

Manual check mode for the OS capabilities (Linux and Windows, a test build on a desktop session with EVE or the fake EVE running):
`npm --prefix host run test:multiclient-demo` starts `--test=multiclient-demo`. It takes the clients from the window list (real EVE
needs no set-up; the fake EVE needs the `steam_app_8500` window class that `test.sh` sets), and opens one overlay, one live thumbnail
slot and one chord per client (`Control+Alt+Shift+F9` cycles; `Control+Alt+Shift+1`...`0` focus a client, at most 10). It prints
`TEST_FAIL no EVE clients` when the list stays empty, runs until it is killed, and prints no character names.

Flags: `EVECYNO_DEMO_HOTKEY_PATH=portal` (portal path on Linux), `EVECYNO_DEMO_OPACITY` (slot opacity), `EVECYNO_DEMO_BOUNDS=1` (placed and
reported overlay rects). It prints `DEMO_REFUSED <binding> <code>` for a refused chord and `DEMO_SLOT_ERR` for a refused slot.

### Measuring memory and CPU

`tools/measure/mem.sh <pid> [seconds]` measures it (see `docs/platform-notes.md`). `tools/measure/budget.sh <main pid>` measures a demo
whose stdout is a file against the Linux budget (start at most 220 MB PSS, at most 350 MB 20 s after ready, at most 35 % of one core),
prints `BUDGET start_mb=<n> pss_mb=<n> cpu_pct=<n>` and exits 1 over it; `test.sh`'s `budget` step runs it with ten fake clients on the
real desktop only (it skips under `--headless`).

`budget-badges` passes `badges` as a second argument for its relaxed limits (420 / 400 MB, 35 %). `budget-mining-overlay` (the Mining Overlay with ten fake miners) uses the default limits until a profile is set from a real run. `budget-wasm` (the dogma WASM engine in its Worker, no fake EVE) passes the report-only `wasm` profile: it prints the numbers and sets no limit until real runs give them.

With the NVIDIA GL/EGL userspace driver mapped in the tree (`libGLX_nvidia.so*`, `libEGL_nvidia.so*`, `libnvidia-glcore.so*`) the start and PSS limits get +60 MB (start 220 to 280 and PSS 350 to 410; badges start 420 to 480 and PSS 400 to 460) and `budget.sh` prints an `INFO budget: NVIDIA driver mapped` line; measured 2026-11-19, the driver costs about 52 MB (pss 383 vs 331 MB on Mesa, badges 446 vs 394 MB); Mesa machines keep the strict limits.

### Process model

Process model: every build runs Chromium with `process-per-site`, so one plugin's main view and its overlays share a renderer, while
two plugins never do (each has its own partition) and host pages never share one with a plugin. `npm --prefix host run test:process-model`
(the GUI group's `process-model` step) proves it with the PIDs Chromium reports.

### Packaged test runs

Packaged runs (the test package, not the product): `npm --prefix host run dist:linux:test` writes `host/release-test/EVE-Cyno-test.AppImage`
and `dist:win:test` the NSIS test installer plus `win-unpacked`. Same Electron, fuses and asar as the product, so these runs prove what a
`--test=` run from `dist/` cannot. The test package keeps the test switches (the `--test=` modes, the egress test switches, the test
keys); a product package has none of them. `./test.sh` (the GUI group, with a display) runs on the AppImage: `appimage-fuses`,
`appimage-debug-refused`, `appimage-ozone`, `appimage-desktop-integration`, `quit-signals`, `test-package-layout`, and the modes `appimage-egress`,
`appimage-stack-margin` and `appimage-multiclient` (each starts the AppImage with `--test=<mode>` under a throwaway profile and needs
`TEST_PASS`); they skip when the build failed.

`test.ps1 -Packaged` runs `win-fuses`, `win-asar-integrity`, `win-egress`, `win-stack-margin`
and `win-updater-verify` on `release-test\win-unpacked` (Windows: checked on 2026-10-27). `docs/platform-notes.md` ("Distribution facts (overview)") lists the
numbers and the open Windows items.

### Local log

Local log: `<userData>/logs/eve-cyno.log` (3 files of at most 2 MiB; see "Local log file" in `docs/platform-notes.md`); it holds the main
process, `cynod` and `[egress]` lines and is never uploaded. Attach it to a support request on Discord after a look: it carries no character
names, ids or tokens, but read it first.

### End-to-end ESI check

End-to-end ESI check (the `e2e-esi` step of the GUI group, then `no-fake-tokens`): the runner starts `tools/fake-sso/server.mjs` on
`127.0.0.1`, points the test sidecar at it (`EVECYNO_TEST_SSO_METADATA_URL`, `EVECYNO_TEST_ESI_BASE_URL`, `EVECYNO_TEST_SECRETS_FILE`,
`EVECYNO_CALLBACK_PORT`) and runs `npm --prefix host run test:e2e-esi -- --phase=first`, then `--phase=restart`, on one throwaway
profile and sidecar data dir (`tmp/e2e-esi`): sign-ins through a stub browser, the selected-character grant, a refused scope, the 25 s
`esi.get` deadline and its cancel, and the persistent ESI cache across a restart.

`no-fake-tokens` fails when a log of the run holds a
fake token (`FAKE-TOKEN-`). See `tools/fake-sso/README.md`.

### Clipboard check

Clipboard check (a test build; it saves and restores the clipboard text and touches the real clipboard):
`npm --prefix host run test:clipboard` starts `--test=clipboard`. `EVECYNO_SKIP_CLIPBOARD_GUI=1` makes `./test.sh` skip that step
(`SKIP clipboard: EVECYNO_SKIP_CLIPBOARD_GUI=1`); every other step still runs.

## Packages

- **Windows:** `npm --prefix host run dist:win` writes `host/release/EVE-Cyno-<version>-setup.exe`, an assisted installer that installs
  for the current user without admin rights, with desktop and Start-menu shortcuts named EVE-Cyno, and starts the app at the end.
  Uninstalling keeps characters, settings and plugins (a reinstall picks them up). Its "Also delete my EVE-Cyno data (characters,
  settings, plugins)" box, unchecked by default, also deletes the sign-ins in Windows Credential Manager (`cynod vault purge`) and the
  app's folders under `%APPDATA%\eve-cyno-desktop`; an update never does. If a sign-in cannot be removed, the uninstaller still deletes
  the ESI cache (`cynod\esi-cache`) and the Electron profile, says that some sign-ins may still be in Windows Credential Manager (delete
  them there by hand), and keeps `%APPDATA%\eve-cyno-desktop\cynod` with the sign-in list (`characters.json`), which the box names.
  Only this product installer has the box: the test installer (`dist:win:test`) has none, because the box deletes the product's data,
  which a test build never uses (it keeps its own, see below).
- **Linux:** `npm --prefix host run dist:linux` writes `host/release/EVE-Cyno.AppImage` (no version in the name: an in-place update keeps
  it). Its first start adds EVE-Cyno to the app menu with the icon set (`~/.local/share/applications`, `~/.local/share/icons/hicolor`);
  `EVE-Cyno.AppImage --remove-desktop-integration` removes those files again (only the ones the app wrote) and exits.
- Test packages (`dist:linux:test`, `dist:win:test`) are `host/release-test/EVE-Cyno-test.<ext>`; their menu entry stays hidden.
- **Version:** `node scripts/set-version.mjs <x.y.z>` sets `host/package.json` (and the lock's root version); a strict `x.y.z` only.
- **Icons:** `host/build/icon-src/` holds copies of the brand SVGs (`favicon-small.svg` for 16-32 px, set on a dark tile by the script, `app-icon.svg` for 48-512 px);
  `npm --prefix host run icons` draws `host/build/icons/<n>x<n>.png` and `host/renderer/tray.png` with headless Electron (committed;
  rerun when the brand changes). `./test.sh --unit` checks they are current (`icons-current`).
- `cynod vault purge [--service <name>]` deletes the keychain credential of every character the vault index lists, and the AI provider keys
  and the data key its secrets index lists (counts only, exit 0 when nothing is there); the default service is `CYNOD_KEYCHAIN_SERVICE`, else the product's `eve-cyno-desktop`.

## Updates

- **Check.** 60 s after start and every 6 hours the app asks `https://downloads.eve-cyno.dev/desktop/stable/latest.json` and its
  `.minisig`. The requests carry only `User-Agent: EVE-Cyno/<version>`: no query, no cookie, no id. They go through Node's `https` in
  the main process, so a system proxy (`HTTPS_PROXY`) is not used for them.
- **Trust.** The manifest's minisign signature must verify with the release key built into the app, and its trusted comment must name
  the same channel and version. A version not newer than the running one, or older than the newest one already seen, is never
  installed. The downloaded file must have the size and SHA-256 the signed manifest names, when it lands and again right before it is
  installed. A product build without release keys reports "not configured" and sends nothing.
- **Linux (AppImage).** The new file is written next to the AppImage (`.EVE-Cyno.AppImage.update`) and replaces it when you quit
  EVE-Cyno; the path stays, so the menu entry stays valid, and it always holds either the old or the new file. The old file stays as
  `.EVE-Cyno.AppImage.previous` until the new version has run for a minute. A renamed AppImage updates under its own name. On a drive
  without hard links (FAT, exFAT) the old file is copied, so the update needs free space for a third copy; without it nothing changes and
  the next start reports that the install failed.
- **Windows.** The installer is saved under `%APPDATA%\eve-cyno-desktop\electron\updates\` and runs silently for your user when you
  quit (no admin prompt), never while Windows logs off or shuts down. A download that a virus scanner holds is retried for about 9 seconds.
- **Manual.** A read-only AppImage, Linux outside an AppImage, a portable Windows copy or a platform with no release file get one notice
  per version: "EVE-Cyno <version> is out", with the Discord link.
- **Settings.** Settings > Updates has the switches: "Check for updates" (the app's checks and the plugin index's, so plugin updates and
  revocations stop too, and screenshots load only when you ask), "Update automatically" (off still checks and tells you about a new version, but never downloads or installs
  it) and "Update plugins automatically"; **Restart now** installs a downloaded update at once. They are stored in `updates.json` in the
  profile folder (Linux `~/.config/eve-cyno-desktop/electron/`, Windows `%APPDATA%\eve-cyno-desktop\electron\`) as `"check"` and
  `"auto"`, both `true` by default; nobody needs to edit the file. The app also keeps its own state there.
- **Tests.** `host/test/fake-release/server.mjs` serves releases signed with the committed test key on `127.0.0.1`. Test builds use it
  through `EVECYNO_TEST_UPDATE_URL` (an `http://127.0.0.1:<port>/` URL; without it a test build checks nothing) and
  `EVECYNO_TEST_APPIMAGE` (a stand-in for `$APPIMAGE`); product builds ignore both. A test build keeps its own profile (see below), and
  as a second guard its updater state sits apart in `test-updater/` inside that profile (its own `updates.json` and `updates/`), so a
  test release never steers the product's. `node host/dist/selftest-updater.js`, and
  `npm --prefix host run test:updater` (headless: `scripts/headless.sh npm --prefix host run test:updater`).
- **Plugin index.** Right after start and every 4 hours the app asks `https://plugins.eve-cyno.dev/v1/index.json` and its
  `.minisig`, and the catalog the signed index names when it changed, with the same User-Agent and no query, cookie or id. The index
  must verify with the index key built into the app (a release key never does), the catalog must have the size and SHA-256 the
  signed index names, and an index older than one already seen is refused. The verified files stay in `market/` in the profile folder
  and are verified again at every start. "Check for updates" off (`"check": false`) stops these requests too. A plugin's page also asks
  for its screenshots, `shots/<sha256>.png|webp` under the same prefix, each once, only when the page opens: the file is checked (declared size, SHA-256 and
  image header) before it is drawn and kept in `market/shots/` in the profile folder (32 MiB at most, the least recently used go first). With checks off
  they load only after **Load screenshots**. Test builds ask only `EVECYNO_TEST_INDEX_URL`
  (`http://127.0.0.1:<port>/v1/index.json`; without it nothing is sent); `node host/dist/selftest-market-client.js`,
  `scripts/headless.sh npm --prefix host run test:market`.
- **Marketplace, installs, updates and revocation.** With a verified index the Marketplace pages list and install plugins and theme
  packages: the archive (a `.zip` that our own bounded reader unpacks, nothing else) is checked against the signed size and SHA-256,
  unpacked in `<profile>/plugins/staging/`, shown in the permission prompt ("signed"; a copy installed by hand reads "not signed") and
  moved into `<profile>/plugins/installed/` only on Allow. A plain update is applied while the plugin is not running; one that asks for
  more, changes the author or name, or replaces a hand-installed copy waits for Review (Keep keeps the old version, except for a
  revoked one). A revoked plugin is disabled before it starts. Facts: `docs/platform-notes.md` ("Marketplace, plugin updates and Updates page facts"); for users:
  `docs/user-guide.md` ("The marketplace"). By hand: `npm --prefix host run build:test`, then `npm --prefix host run fake-market` (a
  demo index on `127.0.0.1`; `--state offline|unverified|stale` for the failure states) and a test build with `EVECYNO_TEST_INDEX_URL`.
  Index tools for the maintainer: `scripts/index-build.mjs`, `scripts/index-verify.mjs` (`docs/release-checklist.md`, "The plugin index").

## Releases

- `docs/release-checklist.md`: the signing keys and how to check them, the steps of every release and of the plugin index;
  `docs/user-guide.md`: installing, updating and uninstalling, for users.
- **Keys.** The product pins four minisign keys (`host/src/keys/*.pub`, `PRODUCT_KEYS` in `host/src/trustkeys.ts`): release and
  index, each with a standby. The plugin index is signed by the publishing workflows of `eve-cyno/plugins` alone.
- `scripts/release-build.sh <x.y.z>` (Linux, the AppImage) and `scripts/release-build.ps1 <x.y.z>` (Windows, the installer) refuse a working tree with changes, set the version and build the product package only.
  `node scripts/release-assemble.mjs <x.y.z> <AppImage|-> <installer|->` writes `release/<x.y.z>/latest.json` and prints the
  signing and upload commands. `scripts/release-sign.sh <file> release "<trusted comment>"` has the manual workflow
  `.github/workflows/sign.yml` sign the file with the release key, its only purpose (on the head of `main` only, for a login in the
  Actions variable `RELEASE_SIGNERS`). The job that holds the key runs in the environment `signing`, after a reviewer approved it. The
  script first checks that the workflow and the pinned keys on the public `main` equal the checkout's, finds the run by its name
  (version, start of the SHA-256, request id), waits for the approval, checks GitHub's record of it, and writes
  `<file>.minisig` once the signature verifies against the pinned keys. It refuses while another signing run has not ended. When it
  stops earlier, it asks GitHub to cancel the run.
  `node scripts/release-verify.mjs release/<x.y.z>` (or `--live <x.y.z>`) checks a release with the app's own verifier. Nothing
  uploads.
- Tests: `node host/dist/selftest-release.js` (the scripts against fake artifacts, signatures made with the committed test keys, a
  local file server for `--live`, and `release-build.sh` with stub `go` and `npm`), `node host/dist/selftest-sign.js` (the signing
  workflow's rules and its shell steps with a throwaway key, and `release-sign.sh` against a stub `gh`), and `MS-golden` and
  TK-product-keys in `selftest-minisign` (a signature made by the reference minisign tool; the pinned keys).

## Host UI

The host's own windows (main window, pop-outs, toasts) are pages in `host/renderer/host/` (`index.html`, `popout.html`, `toast.html`)
ported from the design boards (`docs/open_design_sync/`); their scripts are `host/renderer-src/`, the main-process side is
`host/src/hostui/` and `host/src/hostlayer.ts`. Plugin views are separate views above the page; a host popup hides the view behind
a snapshot of it (the host layer).

### Characters

Characters: the top bar shows the signed-in characters as chips grouped by the user (a hover card shows presence read from ESI: online, place,
ship, wallet, skill in training), the rail's Characters item opens the overview (rows or cards, also in its own window), "Add characters" and
re-authorisation run in a dialog (one sign-in per character, in the browser), and Settings > Characters holds the ESI access choice, the groups
and removal. A first start shows a short setup wizard once. Sign-in tokens stay in the OS keychain (`cynod`); presence values are cached in the
profile (`presence.json`, `esi-names.json`) and never leave the computer. Details: `docs/platform-notes.md` ("Characters facts").

### Settings and home

Settings (left list, or tabs when the window is narrow): Characters, Hotkeys and thumbnails (app behaviour, the hotkey path, each plugin's hotkeys with their
states, saved thumbnail spots and their reset), Notifications (which monitor and corner the toasts use, a test notification), Privacy (what each plugin may see or
do, with Revoke and Allow), Plugins (enable, mute, uninstall, update; a plugin that declares settings gets a form drawn from its schema), Appearance, Updates (the app's version and the plugin updates, with the update switches) and About. Home shows the
plugins as tiles that scroll under their header and can be reordered by mouse or keyboard; the rail shows a "More" item when they do not fit. Details:
`docs/platform-notes.md` ("Settings pages and home facts").

### UI test modes

UI test modes (a test build on a desktop session; each opens real windows): `npm --prefix host run test:ui-shell`, `test:ui-views`,
`test:ui-popout`, `test:ui-notify`, `test:ui-prompt`, `test:ui-esiwrite`, `test:ui-characters`, `test:ui-onboarding`, `test:ui-settings`, `test:ui-home`, `test:ui-hotkeys`,
`test:ui-toastpos`, `test:ui-privacy`, `test:ui-plugins`, `test:ui-themes`, `test:ui-text-size` (and `test:ui-text-size-dpr125`, `test:ui-text-size-dpr2`: the same mode at those OS scales), `test:ui-market`, `test:ui-market-sources`, `test:ui-updates`. `npm --prefix host run test:ui-shots` writes
one PNG per UI state to `tmp/ui-shots/` (132 of them, 1280x800 and 960x600, fixture plugins and scripted host answers only; it prints the file list).

A test build run by hand with
`EVECYNO_FIXTURES=1` also scans the fixture plugins (`host/test/fixtures/plugins`; a test package carries them in
`resources/app-resources/test-plugins`); modes named `--test=` scan them anyway, and a plain start of a test build or package loads none.
A plain test-build start also asks the sidecar about the tray and the desktop portal, as the product does; the test seams answer only in a mode.

### Where a test build keeps its data

A test build always keeps its own data, apart from the product's: started without `--test=` (`npm --prefix host start`, the test AppImage
or installer) it uses `<appData>/eve-cyno-desktop-test/{electron,cynod}` (`~/.config/...` on Linux, `%APPDATA%\...` on Windows) and the
keychain service `eve-cyno-desktop-test`, so manual checks on a test build start with an empty profile (add characters there once);
a `--test=` mode uses a throwaway profile under tmp and the keychain service `eve-cyno-desktop-test-run`, as the runners do, so no
automated run touches a sign-in made by hand in the test build. It never opens the product's `eve-cyno-desktop` profile or keychain
entries, not even when `EVECYNO_TEST_USER_DATA`, `CYNOD_DATA_DIR` or `CYNOD_KEYCHAIN_SERVICE` name them (it prints
`TEST_PROFILE_REFUSED <variable>`).
Details: `docs/platform-notes.md` ("Where each build keeps its data").
`EVECYNO_SKIP_CLIPBOARD_GUI=1 ./test.sh --gui` skips only the `clipboard` step (it touches the real clipboard) and counts it as a skip.

### Headless GUI runs

Headless GUI runs (no window opens on your desktop, though a mode's tray icon still shows on your panel via the session bus; needs `Xvfb`, `openbox`, `xprop`, `xdotool`): `scripts/headless.sh <command...>` runs
a command on a private Xvfb + openbox display (`DISPLAY` and `EVECYNO_HEADLESS=1` set; it stops what it started), for example
`scripts/headless.sh npm --prefix host run test:ui-shell`. `EVECYNO_SKIP_CLIPBOARD_GUI=1 ./test.sh --headless` runs the whole GUI group
that way; `ui-pin` skips there (it needs KWin). Test profiles are per checkout (`<tmp>/eve-cyno-desktop-test-<hash of the path>`), so
worktrees can run GUI modes at the same time. Details: `docs/platform-notes.md` ("Headless GUI tests (Xvfb + openbox)").

### Acceptance launcher

Acceptance launcher: `scripts/accept-app.sh start|stop|probe --profile <dir>` runs the real host on a throwaway profile inside a bubblewrap sandbox, signed in to fake pilots, for an automated reviewer that drives its window with xdotool. It needs a private display (`scripts/headless.sh`) and never reads your own profile.

## Themes

Settings > Appearance switches the host's look: Cyno (built in) or a theme from a theme package, with an accent per theme and
a font per role (Display, Body, Mono). Users add a package from a file (`theme.json` plus its licence), read the licence in the
details and remove it again; an optional Catppuccin package (Latte, Frappé, Macchiato, Mocha) ships with the app and is off until
added. A theme changes values only (colours, font suggestions, radii), never layout. Plugins read the theme through the
read-only `theme` namespace. The package format is in `docs/theme-packages.md`; how the host applies a theme is in
`docs/platform-notes.md` ("Themes facts"). UI test mode: `npm --prefix host run test:ui-themes`.

## Plugin API v1 (beta)

The plugin SDK is `packages/plugin-api` (`@eve-cyno/plugin-api` 1.37.0; details in its README). A plugin sees only
the namespaces its granted permissions allow: `host` (always), `characters` (with the user's character groups), `esi`, `logs`,
`clipboard` (text changes, off until the user switches a plugin on), `storage`, `commands`,
`settings`, `status`, `tile`, `theme` (1.0.0-beta.5, read-only host theme), `notifications` (1.0.0-beta.4) and `services` (host-brokered calls between plugins), plus the OS capabilities
`windows` (the EVE windows, focus and minimize), `overlays` (a plugin's own always-on-top windows), `thumbnails`
(host-painted live slots in those overlays) and `hotkeys` (global chords). A plugin that needs consent waits for the
host's permission prompt before it starts.
