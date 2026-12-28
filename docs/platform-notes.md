# Platform notes

## Where each build keeps its data

`<appData>` is `~/.config` (or `$XDG_CONFIG_HOME`) on Linux and `%APPDATA%` on Windows. `profileFor` in `host/src/paths.ts` is the
only rule; `main.ts` takes the three values from it and nowhere else.

| Build and start | Electron profile (userData, single-instance lock) | cynod data | Keychain service |
|---|---|---|---|
| Product | `<appData>/eve-cyno-desktop/electron` | `<appData>/eve-cyno-desktop/cynod` | `eve-cyno-desktop` |
| Test build, no `--test=` (`npm start`, test AppImage or installer) | `<appData>/eve-cyno-desktop-test/electron` | `<appData>/eve-cyno-desktop-test/cynod` | `eve-cyno-desktop-test` |
| Test build, `--test=<mode>` | `<tmp>/eve-cyno-desktop-test-<hash>/electron` | `<tmp>/eve-cyno-desktop-test-<hash>/cynod` | `eve-cyno-desktop-test-run` |

- Why (decided 2026-10-22): a plain test-build start used to share the product profile and keychain service, and twice
  test-build code reached product data that way. A test build now never opens the product's data, so characters are added to
  the test build once for manual checks; its first start shows an empty profile (no characters, plugins or added themes). The
  test profile stays between runs. Remove `<appData>/eve-cyno-desktop-test` and the `eve-cyno-desktop-test` keychain entries to reset it.
  Automated runs never use that service: a `--test=` mode defaults to `eve-cyno-desktop-test-run`, and `test.sh`, `test.ps1` and the
  `updater` mode's product start set it explicitly, so a sign-in made by hand in the test build survives every test run.
- A test build without `--test=` also behaves as the product in two more ways (2026-10-23). It scans only the built-in
  and the installed plugins: the fixtures (`host/test/fixtures/plugins` in a checkout, `resources/app-resources/test-plugins` in a test
  package, never `app-resources/plugins`, the built-in directory) are scanned by a `--test=` mode or with `EVECYNO_FIXTURES=1` (`pluginDirs`,
  `fixturesDir`). And it asks cynod whether a tray host is there and which portal version runs, so the no-tray hint and
  "Set trigger in system settings" can show; the tray and portal seams answer only while a mode runs (`probePortFor`).
- Motion in a test build (2026-11-16): the motion level of a profile with no stored choice resolves to Off, so the existing GUI modes stay deterministic under load. Motion checks switch to Full or Reduced explicitly (`testmode-motion.ts` helpers, `setTestDefault(null)`). `EVE_CYNO_TEST_MOTION=follow` turns the Off default off for a whole run (the level then follows the system). A product build ignores it.
- A product build reads none of the overrides and ignores `--test=`. In a test build `EVECYNO_TEST_USER_DATA`, `CYNOD_DATA_DIR`
  and `CYNOD_KEYCHAIN_SERVICE` win as given (the runners set them under `tmp/`), except a value that reaches the product: the
  product root, anything inside it or holding it (either slash and, on Windows, any letter case count; links and junctions are
  followed, dangling ones too), or the service `eve-cyno-desktop` in any case or padding, or `eve-cyno-desktop:<x>` (Credential
  Manager targets are `<service>:<account>`). A directory that is not absolute (it would follow the working directory, and
  Electron's `setPath` refuses it; on Windows a drive and a slash, or a UNC path) or has a `..` segment is refused outright, before it
  is resolved: through a link the system's `..` (the parent of the link's target) and the text's (the link's own parent) are
  different directories. Such a value is ignored with `TEST_PROFILE_REFUSED <variable>` on stderr (the name only) and the default
  above is used.
- The profile, its directory and Electron's switch to it are one guarded step in `main.ts`. If anything in it throws (the default
  itself reaches the product: a tmp dir inside it, a test root that is a link to it; or the directory cannot be made: a file in its
  place, no permission), the start ends at once with exit 1 before any lock, window or sidecar, printing `TEST_PROFILE_UNSAFE <code>`
  in a test build and `PROFILE_UNUSABLE <code>` in the product (`error` when the throw has no code). A start without a `--test=`
  mode (the product always, a test build's plain start) also shows an error box first: title `EVE-Cyno cannot start`, the text
  `EVE-Cyno cannot use its data folder (<code>). Check that the folder exists and that you can write to it, then start EVE-Cyno
  again.` and the folder on its own line (`dialog.showErrorBox`, `profileErrorText` in `paths.ts`), inside its own try/catch so a
  throw from it still ends the start with exit 1. Electron allows the box before `ready`; on Windows it is a message box. **Known
  limit (accepted 2026-10-23):** on Linux Electron writes the box to stderr instead until the app is ready (measured), so a Linux
  start from the menu still shows nothing. Two ways out, neither taken now: the Linux launcher wrapper (`host/scripts/after-pack.cjs`)
  shows a desktop dialog (`zenity`/`kdialog`, when present) when the app exits with `PROFILE_UNUSABLE`; or the start points
  `userData` at a fresh `mkdtemp` folder, waits for `ready` and shows the box there (it needs the rest of `main.ts`'s start to wait
  behind that step). A `--test=` run never shows it. `selftest-paths`
  PF-main-unsafe-exits starts the built host for three such cases with `--test=` and one plain start, and checks the line, the box (or
  its absence) and that nothing was written. Uncaught, such a throw would
  not end the start: Electron runs on with its default userData, `<appData>/eve-cyno-desktop` (the package name, so the product's
  root), and writes its `Crashpad` and GPU cache folders there (measured 2026-10-23 with the guard removed and with the directory
  steps outside it).
- Windows: the test profile is `%APPDATA%\eve-cyno-desktop-test\{electron,cynod}`. Paths with a space or non-ASCII letters in the user
  name are kept as Electron reports them (`selftest-paths` checks `C:\Users\Łukasz Żółć\...`). cynod's Credential Manager targets
  are `eve-cyno-desktop-test:character:<id>` (go-keyring joins service and account with `:`), so they never meet the product's
  `eve-cyno-desktop:character:<id>`.
- Product and test build running at the same time:
  - Single-instance lock: Electron keys it to userData (`SingletonLock` in it on Linux; on Windows Chromium's process singleton also
    finds the running instance by its user-data dir, not measured there). Measured 2026-10-22 on Linux with Electron 44 (headless,
    scratch dirs): a second userData took its own lock while the first ran, the same userData was refused and the first instance saw
    `second-instance`. The two builds therefore never hand each other a start, and two plain test-build starts share one instance.
  - Desktop entry (Linux AppImage): the product writes `dev.evecyno.desktop.desktop` and the icon `dev.evecyno.desktop.png`, the test
    build `dev.evecyno.desktop.test.desktop` and `dev.evecyno.desktop.test.png`; neither build removes an entry
    (`selftest-desktopentry` DE-test-leaves-product).
  - Portal and window class: `CYNOD_APP_ID` and `StartupWMClass` are `dev.evecyno.desktop` and `dev.evecyno.desktop.test`, so the
    GlobalShortcuts portal keeps each build's shortcuts under its own app id.
  - Tray: one icon per process (Electron's StatusNotifierItem on Linux, a notify icon on Windows). On hover the product's says `EVE-Cyno`,
    a test build's `EVE-Cyno Test` (`trayTooltip`), so the two can be told apart.
  - SSO callback: both builds use the fixed port 47811 (the redirect registered with EVE SSO), bound only while a sign-in round runs.
    A round in one build while the other has one open fails at once with `port_busy`; the vault is not touched. Each round's `state` is
    random, so a redirect can never complete the other build's round. The plugin egress proxy uses a free port (`listen(0)`).
  - Hotkeys: a chord one build holds (X11 grab or Windows `RegisterHotKey`) fails in the other, which shows it as "Taken by another
    app" (`other_app`; with the `auto` path Linux tries the portal). The state is not stored, so neither profile changes.

## Windows

Clean-checkout gate, run 2026-10-18 over SSH (non-GUI only; nothing was started, installed or launched).

### Environment

- Windows 11 Pro, Windows PowerShell 5.1 (no pwsh), ExecutionPolicy Unrestricted (not changed; `test.ps1` is run with
  `-ExecutionPolicy Bypass`, which is process-scoped).
- git 2.45.1, go 1.27.0, node 22.13.0, npm 10.9.2. gcc: not present, so `go test` runs without `-race`.
- Electron 44.8.0 (downloaded by electron-builder on first packaging), electron-builder NSIS target.
- Checkout: `C:\Users\<user>\Test Ł\eve-cyno-desktop` (a folder name with a space and a non-ASCII letter), cloned
  from a git bundle of `main` at 0f094fc. `git ls-files --eol` shows `w/lf` for tracked files (`* text=auto eol=lf`).

### Steps

| Step | Result | Duration |
|------|--------|----------|
| `git clone` from bundle | OK, HEAD 0f094fc | seconds |
| `powershell -NoProfile -ExecutionPolicy Bypass -File test.ps1` (before `npm ci`) | pass=6 fail=2 skip=5: `tsc` and `build-host` failed because `host/node_modules` was missing | 28 s |
| `npm --prefix host ci` | OK | 6 s |
| `test.ps1` (unit group) | `SUMMARY pass=13 known-fail=0 fixed-known=0 skip=0 fail=0` | 10 s |
| `npm --prefix host run dist:win` | OK | 32 s |

`test.ps1` had no script bug on Windows; the first run failed only because `npm ci` had not been run. `test.ps1` now
runs an `npm-ci` step on a fresh checkout (it skips the step when the stamp in `host\node_modules` matches
`host\package-lock.json`), and `tsc` comes from `host\node_modules\.bin\tsc.cmd`. The earlier `npm exec -- tsc` had
fetched and run the unrelated registry package `tsc@2.0.4` when `typescript` was not installed locally; that was fixed.
An `electron-binary` step follows `npm-ci` in both runners (2026-11-05): Electron 44's npm package has no install
script, so after `npm ci` the folder `host\node_modules\electron\dist` stays empty until the first `require('electron')`
downloads it. The step makes that call once; the steps that run `dist\electron.exe` (or `dist/electron`) directly skip
with `electron binary missing` when it fails.

### Checkout over an elevated SSH session

A clone made over an elevated SSH session is owned by `BUILTIN\Administrators`, and git then refuses it ("dubious ownership"); `go build` fails with `error obtaining VCS status: exit status 128`. Make the checkout from the session of the user who will build it. For one process only, set `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0=<dir>` (the global git config stays unchanged).

### Test runner memory limit

`test.ps1` has no memory cap: Windows has no `systemd-run`, while `test.sh` runs capped (16G by default). The only limit is
`--max-old-space-size=4096` (a 4 GiB V8 heap) on plain `node` steps (selftests, build scripts); Electron, `go` and `npm` steps
run uncapped, so a runaway one is stopped by its step time limit only. The header of `test.ps1` says the same.

### Installer

- `host/release/EVE-Cyno.exe`, NSIS, 117,951,623 bytes (about 112.5 MiB), with `EVE-Cyno.exe.blockmap`.
  `oneClick=true perMachine=false`. Not run, not installed. (That was the 2026-10-18 build; since the packaging rework (2026-10-26) the installer is assisted and
  named `EVE-Cyno-<version>-setup.exe`, see "Packaging".)
- electron-builder logs "default Electron icon is used" (no application icon set yet) and "signing with signtool.exe"
  lines; no signing certificate is configured, so the binaries are unsigned.

### Deviations

- Go modules for `cynod` resolve from the public proxy; no `go.work` is involved (`GOWORK=off` in `test.ps1`).
- `-race` skipped (no gcc). The GUI group (`-Gui`: sandbox, egress) was not run on this machine.

### Platform capabilities unit run (2026-10-19)

Windows unit run (2026-10-19): PASS over SSH on a fresh clone of `6ff3747`, `pass=29 fail=0` (`-race` skipped, no gcc). The first
attempt could not reach the machine (SSH timed out); it was reachable later the same day. The Windows paths of the platform capabilities work
(`win32.ts`, DWM thumbnails, `RegisterHotKey`, the `SW_SHOWMINNOACTIVE` minimize) were then checked by hand on 5 real clients.

Windows memory with 5 real clients and the multiclient demo: 15 processes, about 1.2 GB working set. Working set counts shared pages once
per process and is not PSS, so it overstates the real cost. The Windows budget is the Linux one (decided 2026-10-28), a reference with no test gate: see "Process model numbers" below.

### Settings pages and home GUI run (2026-10-22)

A manual `test.ps1 -Gui` at `c143b4b` (Windows 11, non-admin PowerShell): 18 GUI modes passed; `ui-views`, `ui-home` and `ui-hotkeys` failed.
No product defect was found; the checks were changed so that the Windows run asserts what Windows should show:

- **Linux-only parts of the Hotkeys page.** The hotkey path, the desktop portal and the no-tray hint are Linux only. On Windows,
  `ui-hotkeys` prints `SKIP <check>: <reason>` for those checks and runs Windows variants instead: `UI-hk-no-tray-hint-win32` (no hint
  even when the tray watcher says there is no tray), `UI-hk-path-absent-win32` (no path slab, switch or portal row) and
  `UI-hk-path-portal-ignored-win32` (a stored Portal leaves every chord on `win32`). The fake backend refuses an F10 chord with Win32
  error 1409 too, so Windows shows `other_app` through the real mapping. `Control+F14` registers on Windows, because VK_F14 is a Windows
  virtual key and the `no_key` value is a state of the X keyboard: four crossed rows on Linux, three on Windows. The variants were checked
  headless on Linux with the hotkey host and the settings page switched to `win32` (a scratch change, not committed).
- **Frame-dispatched events.** `UI-place-resize`, `UI-hidden-stays-hidden` and `UI-scroll-sc` depend on ResizeObserver callbacks and the
  resize and scroll events, which Chromium dispatches only in a rendered frame. In the first run the view stayed at its first slot, which is
  what a page that renders no frame produces (a slot without its ResizeObserver fails with the same bounds headless); the host side was not
  the cause (`UI-open-resize` passed later through the same `view.slot` path). The slot code is unchanged since the host shell run (2026-10-20), where these
  checks failed with the display asleep and passed with it on. The checks now wait for a rendered frame first (`framesRunning` in
  `testmode-ui.ts`). When none comes within 3 s, a window that is shown and not minimised is brought to the front once (`moveTop`,
  `focus`); a window left hidden or minimised is not touched, and the check fails with the state in its detail. Each fallback prints `INFO`
  lines with the page's visibility and the window's state; on Windows they also carry `cover` (`host/src/testmode-wincover.ts`, test builds
  only): `fg`, the foreground window, and `at`, the top-level window at the centre and the four corners (8 px inside) of the content rect,
  each as `self`, `own <class>` (another EVE-Cyno window), `<class> (<image>)` (another app's window class and its process image base name,
  never a title or a path) or `none`. A foreign class there settles H1 below; `self` everywhere with `fg: self` points to H2.
  `UI-place-resize` also requires the view to have moved, so a page that never took the new size cannot pass it. The home scroll helper
  waits for the next frame after it scrolls.
- **The rerun at `fdb16ce`** (`test.ps1 -Only ui-views,ui-home,ui-hotkeys`, 2026-10-22): all three passed. The window drew after it opened
  (`UI-place-resize` passed without the fallback, and ui-home never needed it). After the first programmatic shrink, from 1280x800 to 1200x780, the
  host page went hidden while the window was shown, focused and not minimised: `INFO UI-hidden-stays-hidden: the host page rendered no frame
  in 3348 ms {"vis":"hidden","pageFocus":true,"inner":[1200,780],...,"shown":true,"focused":true,"minimized":false}`; frames ran again after
  the test raised its window. On Windows `focused` and `pageFocus` are activation within the window's own thread (Chromium compares
  `GetActiveWindow()`), not the window's place on top: a process without the foreground right can hold an active window below the user's
  foreground window. Ruled out by that line: EVE-Cyno's own topmost windows (none existed at that point, and `moveTop` raises only within the
  non-topmost band, so a topmost cover would have outlived the raise), display off or session lock (moving a window ends neither), and the
  hidden plugin view (it stayed hidden through the raise). The cause is inferred, not measured. H1, the likely one: a normal window of
  another app (most likely the terminal the run started from) covered the whole 1200x780 window after the shrink, and Chromium rightly
  stopped drawing it. H2, not excluded: the window was on top and Chromium's occlusion state was wrong until the next window event; that
  would be a Chromium defect that predates this branch. No product change follows from it (turning occlusion or background throttling off
  would keep covered windows rendering behind the game clients).
- **Rerunning steps.** `test.ps1 -Only ui-views,ui-home,ui-hotkeys` runs only the named GUI steps after the builds, on the same isolated
  profile, sidecar data dir, keychain service and lock as `-Gui`. A GUI step's own `SKIP` and `INFO` lines show in the console as
  `info <step>: SKIP ...` and `info <step>: INFO ...` (`test.sh` echoes `INFO` lines too). A plain step's `SKIP` lines and a non-zero node:test skip count (`# skip N`, `ℹ skipped N`) are repeated as `info <step>: ...` in both runners. `test.ps1` refuses to run when `tmp`,
  `tmp\electron-user-data` or `tmp\cynod-data` is a junction or symbolic link (Windows PowerShell 5.1's `Remove-Item -Recurse` follows a
  junction into its target).

### Defender false positive in 0.4.0 (2026-12-10)

- **What happened.** On a Windows PC, a few minutes after the 0.4.0 update installed, Windows Defender real-time protection removed
  `resources\app-resources\plugins\dev.evecyno.multiclient\app\hostgroups.js` as `Trojan:Script/ObfusScript.A!ml` (ThreatID
  2147842389, 2026-12-10 22:10:35 UTC). The file is plain compiled TypeScript of 3.5 KB; the verdict is a machine-learning false
  positive. The rest of that plugin folder equalled the installer's by SHA-256 (all 48 files compared, the removed one aside). An on-demand scan of a copy
  (`MpCmdRun.exe -Scan -ScanType 3 -File <copy> -DisableRemediation`) said clean, and the file copied back was not removed again within
  30 s: the verdict is not reproducible on demand.
- **Effect.** `pages/main.js` imported the whole brain statically, so one missing module killed the main page: a blank Multi-client
  pane, no hotkeys, no thumbnails, and nothing in `eve-cyno.log` (a plugin page's console never reaches the host log).
- **Changes (desktop `bb4294bb`, `0c26ab07`, `46577bb1`).** The main page now boots by one dynamic import and shows a boot pane on any
  failure, naming the missing files, also those of the thumbnail and badge pages (`plugins/multiclient/README.md`, "Main page");
  `HostGroups` moved into `app/app.js`, so the flagged bytes no longer ship. Nothing
  can show that a later build, or any other file, will not draw such a verdict. The plugin's 48 files built at `46577bb1` (and at `0c26ab07`)
  scanned clean on demand on the same PC on 2026-12-11, and real-time protection left the copies alone (copies in a scratch folder,
  deleted afterwards); as with the 0.4.0 file, an on-demand result says little about the real-time verdict.
- **Host guard (2026-12-12).** The host now watches every plugin for missing files (`host/src/hostguard.ts`).
  - *Detect.* A file is load-critical when its extension is `.js .mjs .cjs .css .html .htm .wasm` or `.json` (any case). A request from
    a plugin page (`eve-plugin://<id>/...`) for such a file that is not on disk is a miss. A file that exists but cannot be read
    (EACCES) is not a miss, and neither is a folder. A main page that is missing at scan time is a miss too (`page=scan`), but only while
    the plugin folder itself is still there: a folder that vanished during the scan is an uninstall or an update, a plain refusal. For a
    running plugin a whole missing folder does count, because an antivirus can remove one.
  - *Log.* One line per plugin per session in `eve-cyno.log`, written about 2 s after the first miss:
    `PLUGIN_FILES_MISSING <id> page=<page> <name> ... (+N more)`. The page is `main` (the request came from the main page),
    `overlay:<entry>`, `scan`, or `?` (no usable referrer, as for the main page's own load). Names are relative to the plugin folder.
    A name that is not printable, or that would show a private path, prints as `<name>`. At most 5 names show, each cut at 120
    characters; the rest is `(+N more)`.
  - *Notice.* One host notice per plugin per session, severity attention, title "<plugin name> is missing some of its files". It says
    that antivirus software may have removed or quarantined the files, and to restore them from the antivirus quarantine, or to reinstall
    or update the plugin or EVE-Cyno. The host decides 5 s after the first miss.
  - *Quiet rules (the log line is still written).* A developer-folder plugin, or a non-strict root while dev reload is on, gets no
    notice. Neither does a plugin that moved its own tile summary into alert severity at or after the first miss. Multi-client does
    this in its boot pane, so its users see only that pane's text.
  - *Limits.* (1) The first tile summary a plugin sends in a run counts as a move into alert. A plugin whose first summary of a run is an
    alert about something else, sent within 5 s of a miss at its start, gets no host notice; the log line is still written. (2) An
    alert that the plugin replaces within the tile throttle window (2 s) still counts. (3) When Multi-client's own `main.js` is gone, its
    boot pane cannot run: the host notice shows, and the static boot text of `main.html` may show too.
  - *Tests.* `node host/dist/selftest-hostguard.js` (unit); the GUI test mode `npm --prefix host run test:hostguard` (`test.sh` step
    `hostguard`, 11 checks on real packaged plugin copies with files deleted).
- **Not changed.** The other bundled plugins (Map, AI chat, Fit manager, Assets) and the index plugins load their main page through a
  static module graph too: one removed module file still leaves that page blank (Map: its static shell with nothing working; Industry:
  the disclaimer only), and the Abyss and Mining overlays' pages the same. The user now gets the host notice, and the log names the
  files. The release checklist ("Antivirus") compares the installed plugin folders with the build's after a Windows install.

## Linux

### Thumbnail clicks need Wine's pointer grab off (EVE under Proton)

While an EVE client has the focus, Wine's X11 driver keeps an X pointer grab on it, so every click goes to the game even where a
thumbnail is drawn above it (measured 2026-10-19: an X `GrabPointer` probe answers AlreadyGrabbed for as long as EVE is active).
Hotkeys are not affected. To click thumbnails while playing, turn the grab off in the EVE prefix, once, with every EVE client and the
launcher closed:

```
# ~/.steam/steam/steamapps/compatdata/8500/pfx/user.reg  (back it up first)
[Software\\Wine\\X11 Driver]
"GrabFullscreen"="N"
"GrabPointer"="N"
```

Then start EVE again. Steam's Proton settings have no switch for this. The app never edits the game's prefix itself.


Measured 2026-10-19 on CachyOS, KDE Plasma (Wayland session, Electron as an X11 client under XWayland), AMD Ryzen AI MAX+ PRO 395
(32 threads), Electron 44.8.0, test build of main at a working tree (after commit 7867680). Fake EVE with ten windows (`--pilots=P01,...,P10`), the window class set
to `steam_app_8500` as `test.sh` does (`set_fake_eve_class`). This is the fake client (an Electron window per pilot), not real EVE under Proton: the cost of
the real game's windows is not in these numbers.

### Memory and CPU of `--test=multiclient-demo`

The demo opens a fixture plugin (a plugin page with a main view), then 10 overlays, 10 live thumbnail slots (`getDisplayMedia`)
and 11 chords on the X11 path. `tools/measure/mem.sh <main pid> <seconds>` reports PSS summed over the process tree, the process count
and `cpu_pct` (100 = one core, over the wait; pss is read after the wait). "Baseline" is the plugin host with the fixture loaded and
nothing opened yet (window 6 s, taken 1 s after `DEMO_BASELINE`); "ready" is 20 s after `DEMO_READY` (window 30 s).

| Run | Sample | pss_mb | processes | cpu_pct |
|-----|--------|--------|-----------|---------|
| default (site isolation as shipped) | baseline | 175 | 8 | 0.0 |
| default | ready + 20 s | 536 | 28 | 37.6 |
| `EVECYNO_DEV_PROCESS_PER_SITE=1` | baseline | 177 | 8 | 0.2 |
| `EVECYNO_DEV_PROCESS_PER_SITE=1` | ready + 20 s | 277 | 9 | 26.4 |

A first default run read 508 MB / 28 processes at 18.5 % (baseline window overlapping the demo) and 525 MB at 36.1 % at ready; it was
discarded for the baseline but agrees with the table at ready. The fake EVE's own process tree is not counted. (`EVECYNO_DEV_PROCESS_PER_SITE`
was the dev-only switch of the platform capabilities work; it is gone since the 2026-10-26 distribution work, where the switch is on in every build.)

What the table shows: the overlays and slots, not the plugin, cost the memory (about 360 MB and 20 processes for 10 overlay pages in
the default mode). With the switch on, the 10 same-site overlay pages share one renderer: 100 MB above baseline, one extra process,
and about 11 points less CPU. **Decision (2026-10-19):** `process-per-site` on in the product ("Process per
site" below), and the Linux budget from these numbers, checked by `test.sh`'s `budget` step on the real desktop: PSS at most 220 MB at
baseline (175 MB measured plus about 25 %), at most 350 MB 20 s after ready, CPU at most 35 % of one core over 30 s. Windows uses the same numbers
(2026-10-28, after the Windows measurement) as a reference, without a test gate.

### Other Linux facts found in the platform capabilities work

- **Overlay windows are unmanaged.** A `focusable: false` window has no `WM_STATE` and KWin ignores `_NET_WM_STATE` requests for it
  (probe 2026-10-19), so `windows.setAbove` does not exist and nothing asks for `_NET_WM_STATE_ABOVE`.
- **Unmapped chords.** F13-F24 have no keycode on this keymap and `globalShortcut.register` still returns `true`; the host asks
  cynod's `keys.down` first (`bad_params` = unmapped, so `os_refused`). The demo uses `Control+Alt+Shift+F9` and `Control+Alt+Shift+1`...`0`.
- **`getDisplayMedia` works without a prompt** on KDE Wayland / XWayland for a host-chosen source. The `thumbs` session grants only
  `display-capture` with exactly `['video']` (Electron 45; Electron 44 reported `media` with no types, which is now refused), to a registered slot view whose page is `eve-host://thumbs/thumb.html`.
- **The slot page is served by a scheme, not from `file://`** (fixed 2026-10-26). Packaged builds keep the fuse
  `grantFileProtocolExtraPrivileges` off (`host/scripts/fuse-config.cjs`), so Chromium refuses every `file://` load there: the old
  `loadFile(renderer/thumb.html)` failed with `ERR_FILE_NOT_FOUND` and no packaged slot ever drew (Linux capture and the Windows
  `mode=input` view alike); dev and unpacked test runs had the fuse's default and hid it. The page now loads from
  `eve-host://thumbs/thumb.html?mode=capture|input`: the already registered standard+secure `eve-host` scheme, with a second handler
  registered on the `thumbs` session only (`hostscheme.serveThumbPages`). It serves exactly three URLs (the page with either mode, and
  `thumb.js`), GET only, from `dist/renderer/`; every other URL is 404 and every other method 405 before the disk is touched, and no
  path is built from the request. The headers carry the page's own CSP (`THUMB_CSP`, the same string as the meta tag). The host is
  `thumbs`, not `app`, so no `eve-host://app/` check (host IPC, host-page reloads, test classifiers) takes a slot view for a host page;
  the default session's handler is unchanged and refuses the `thumbs` host. The session's request filter allows the same three URLs and
  nothing else. A load failure is no longer swallowed: the view reports `unavailable` and logs the Chromium code, and the test hooks
  (`testState`, `testEndTrack`) reject with `the slot page did not load: ERR_…` instead of a script error from the error page.
  `selftest-thumbnails` checks it (`T-scheme-*`, `T-load-error-*`, `T-perm-url`); the sandbox watch names the page `thumb:thumb`
  (`sb-all-kinds`), and `process-model` tells it from the host pages by its URL.
- **`forcefullyCrashRenderer` (closed 2026-10-26).** `webContents.forcefullyCrashRenderer()` is not always delivered: a bare-Electron
  probe (Electron 44.8.0, X11) with `sandbox: true` gave no `render-process-gone` and the renderer did not exit; with `sandbox: false` the
  same call crashed it (`crashed`). The cause stays unexplained, so the tests no longer depend on it: one helper,
  `crashRenderer(wc, waitMs = 5000)` in `host/src/testhelpers.ts`, calls it, waits 1.5 s for the event and then kills the renderer
  process (`SIGKILL`); it returns `'event'` or `'killed'` and rejects when no event comes in `waitMs`. Every crash in the sandbox,
  multiclient, ui-shell, ui-popout, ui-notify and home modes (`PluginHost.crash`, `crashOverlay`) goes through it; `selftest-testhelpers`
  checks the fallback (`CR-fallback`).
- **Desktop entry.** The test AppImage writes `dev.evecyno.desktop.test.desktop` (`StartupWMClass` measured); the product class
  `dev.evecyno.desktop` is measured too (2026-10-19, see "Vault, ESI broker and clipboard facts"). Since the vault work (2026-10-19) the entry has `Icon=<appId>` and the
  AppImage run copies the brand favicon (32x32) to `$XDG_DATA_HOME/icons/hicolor/32x32/apps/<appId>.png` (only when its bytes differ);
  since the 2026-10-26 distribution work it copies the packaged icon set instead (see "Packaging"). There is no `MimeType` line: production
  sign-in uses the loopback callback.
- **Product package.** `host/release/EVE-Cyno.AppImage` extracted: no `plugin.json` anywhere, no `app-resources/plugins`, and neither
  `dist/nameguard.js` nor any selftest inside `app.asar`.
- **Test package.** `host/release-test/EVE-Cyno-test.AppImage` extracted (2026-10-23): the 14 fixtures in `app-resources/test-plugins/`,
  no `app-resources/plugins` (until then the fixtures shipped there, so a plain start loaded them all as built-in plugins). `test.sh`'s
  `test-package-layout` step checks the unpacked tree after `dist-linux`.

### Known test flake (closed)

`egress: lifecycle: first load did not come up` on a first `--gui` run: did not reproduce in 13 fresh-profile runs nor in any
later run since the run lock removed the most likely cause (two runs sharing `host/dist` and the profile). Closed as not
reproduced (2026-10-26); no retry was added. `lifecycle` failures keep reporting `pid`, `proxyPort` and the registry `state=`, so a new
occurrence carries evidence.

Other test notes (2026-10-26): the sandbox plugin's `allowedHost` fetch makes 5 attempts (5 s each, 3 s apart); `test.sh` and `test.ps1`
probe `https://data.eve-cyno.dev/v1/health` from the host before the GUI group and export `EVECYNO_TEST_NET=up|down`; `down` turns a
failed `allowedHost` into `SKIP allowedHost (network down)` (never a PASS), `up` (or unset) keeps it a FAIL. `selftest-hardening` hangs
about 1 run in 30 inside `process.exit` (Node 24.15, pre-existing, not chased).

### Vault, ESI broker and clipboard facts

- **Product `WM_CLASS`:** measured 2026-10-19: `"dev.evecyno.desktop", "dev.evecyno.desktop"` (product AppImage main window,
  `xprop WM_CLASS`). The same run wrote `Icon=dev.evecyno.desktop` and the 32x32 icon as described above.
- **Product build and SIGTERM (found 2026-10-19):** the product main process kept running after SIGTERM and quit on SIGINT. A desktop
  logout that sends SIGTERM may therefore wait for it; the quit path is still to be checked.
- **Keychain.** Every call runs off the RPC goroutine with a 60 s timeout (an unlock prompt needs the user); the call may still finish
  after the timeout, only its result is dropped. The first probe runs after `serve` starts (off the startup path) with a 5 s timeout.
  A failed probe makes `vault.state` `unavailable`; the probe backs off 60 s, doubling to 15 min, and `vault.retry` probes at once.
  `vault.list` answers `keychain_unavailable` (never an empty list) while the keychain is probing or locked, so a plugin's
  `characters.list` and `esi.get` answer `unavailable` then; the vault gate opens once per process and never closes again.
  Without a keychain only the vault is unavailable; thumbnails, hotkeys and logs keep working.
- **Dead refresh tokens (`needsReauth`).** A refresh that gets 400 `invalid_grant` from the token endpoint, or a keychain without the
  token, marks the character `needsReauth: true` in `characters.json` and in the `vault.list` rows; a successful `Put` (a new sign-in)
  clears it. The host queues a marked character for re-authorization with the scopes it holds, even when nothing is missing, and maps
  `invalid_grant` and `invalid_token` to `unavailable` with the fixed text "re-authorization needed" for plugins. A token endpoint
  that answers 5xx, 429 or does not answer is transient (`sso_unavailable`): nothing is marked.
- **Sign-in rounds.** A round lasts 180 s from `vault.beginAdd`, then ends `timeout`; Skip (`vault.cancel`) ends it at once. The loopback
  listener (`localhost:47811`) opens on `beginAdd` and closes when no round is pending; a busy port answers `port_busy`. The production
  callback is the loopback only (no URL scheme). The system browser opens the canonical authorize URL after the host checked it.
- **Callback page (2026-11-07).** `/callback` answers 200 with one self-contained HTML page (`cynod/internal/vault/callback.html`,
  from the board `desktop-sso-callback.html`): added or re-authorized, a cyno lights and one of five Black Ops renders (picked at random)
  jumps in; already in EVE-Cyno, the ship is on grid; cancelled, failed (with the code), wrong character or link not active, the cyno goes
  out. Headers: `Content-Security-Policy` (`default-src 'none'`, style and script by sha256, `img-src data:`, `base-uri`, `form-action`
  and `frame-ancestors` `'none'`), `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`. Under
  30 KB, no network, system fonts. The page calls `window.close()` after 4 s (success) or 8 s; a browser usually refuses it for a tab no script
  opened (Chromium 2026-11-07: "Scripts may close only the windows that were opened by them."; a tab with a single history entry can be
  closed), so a round can still leave its tab open, with "You can close this tab." on it. The window title is static ("EVE-Cyno sign-in"):
  the character name is on the page only.
- **ESI broker, per plugin.** Cache partition `plugin:<id>`; rate share 20 burst then 1 per second per (plugin, character or public);
  the region order books (`/markets/{region_id}/orders`) have a bucket of their own, 250 burst then 1 per second per plugin, and all plugins
  together 500 burst then 3 per second (ESI's group `market-order` has 12000 tokens per 15 minutes, 2 per successful call and
  5 per 4xx; many other public groups are far smaller, `activity` has 30 and `industry` 150, so all other public routes stay in the small
  `public` bucket);
  4 calls in flight (the shared client allows 16 in flight overall, so one plugin's slow calls cannot hold every slot); error budget 30 non-2xx answers in 60 s pauses the plugin for 60 s (`rate_limited`, `esi.paused` event once per
  pause); a fresh cache hit costs no share. The compatibility date is the manifest's when it is a valid date not after the app
  default, else the app default.
- **cynod environment.** The host starts cynod with an explicit environment: `PATH`, `HOME`, `USER`, `LANG`, `LC_*`, `XDG_*`, `DISPLAY`,
  `WAYLAND_DISPLAY`, `XAUTHORITY` (without it cynod cannot reach X11 on a KDE or GNOME Wayland session), `DBUS_SESSION_BUS_ADDRESS`,
  the proxy variables (`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` and lower-case forms) and `SSL_CERT_FILE`, `SSL_CERT_DIR`; on Windows
  `PATH`, `SystemRoot`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `TEMP`, `TMP`, `OneDrive`, `OneDriveConsumer` and the same proxy and
  certificate variables; plus the `CYNOD_*` the host sets. `EVE_LOGS_DIR` and `CYNOD_ESI_CACHE_MB` (the persistent ESI cache cap in MiB, 16-4096) pass through from the host's environment, and test builds only
  also pass `EVECYNO_CLIENT_ID` and `EVECYNO_CALLBACK_PORT`.
- **Electron 44 clipboard.** The main-process `clipboard` API is async. It has no `availableFormats` and no `writeBuffer`. `has(<mime>)`
  is MIME-level: a native target such as `x-kde-passwordManagerHint` is asked as `electron application/osclipboard;format="<target>"`.
  Only a hint written by Electron was probed; real password managers still need a manual check. macOS delivers no clipboard events
  (fail closed).
- **KWin clipboard bridge (Xwayland).** By KWin's design (not measured here), a Wayland-native copy reaches X11 clients only while an X11
  window is active, so the polling host may see a copy late or not at all while only Wayland windows have focus.

### Host UI facts

- **Frameless main window.** `frame: false` with the host's own title bar. Drag regions come from `host/renderer/host/glue.css`
  (`.tb .drag` drag, `.tb .tb-b` no-drag), not from the design CSS. Move, edge resize, maximise and the WM's tiling are manual
  checks (Linux and Windows); double-click on the title bar to maximise is checked there too.
- **Pin layer under KWin (measured on KDE Plasma 6 / XWayland, Electron 44).** EVE in "Fixed window" mode under Proton carries
  `_NET_WM_STATE_FULLSCREEN`; KWin stacks the active fullscreen client above keep-above windows, so a plain pin (`_NET_WM_STATE_ABOVE`)
  loses (`bbbb`, the control step of `ui-pin`). A window whose `_NET_WM_WINDOW_TYPE` is `[_KDE_NET_WM_WINDOW_TYPE_ON_SCREEN_DISPLAY]`
  stays above it (`AAAA`). Rules found:
  1. The pin type is `[OSD]` alone. Measured: `[OSD, NORMAL]` and `[OSD, NOTIFICATION]` gave `bbbb` for an Electron window. The cause is not
     understood (KWindowSystem's source reads the first supported entry, so a list should work; the early measurements may have been
     confounded by rule 2). `[OSD]` alone is measured good, so the host uses it; unpinned is `[NORMAL]`.
  2. **KWin lays a window out when its own activation or its keep-above changes, not when its type changes.** A live type change on the
     mapped window is stored at once but takes effect in the stacking only after the next such event. After the type landed, the host
     therefore re-asserts keep-above (off, then on) for every flow: pin, unpin, shield drop and restore, restore at start, minimise and
     restore, maximise and restore. `ui-pin` samples with the stand-in active and the pop-out never activated. (An earlier version of the
     notes said "applies at once": wrong; its samples activated the window first.)
  3. Mapped with the type, KWin ignores the requested position (the window appears at the lower centre), so the host sets the type
     after the first show. **KWin also re-places a window of this layer to the lower centre of the active output whenever its size
     changes**; `PinLayer.settle` notices a size change (X pixel size) after a move/resize and moves the window back (X coordinates, cynod), unless
     the window's old place is no longer on any display's work area (an output went away): then the new place is adopted.
     Exception (measured, 1 run in 6 of `ui-pin`): after an unmaximise or restore Electron puts its frame inset back a moment after KWin restored the
     geometry (X window 16/10 px larger, origin moved out by as much), so the anchor taken at the layer call is stale; `PinLayer.expectResize` (called on
     `unmaximize` and `restore`) makes `settle` adopt that one size change instead of undoing it.
  4. KWin does not move, resize, maximise, minimise or close such a window (it is a "special" window): `-webkit-app-region: drag` and the
     edge resize do nothing (xdotool, plain window as control). The title bar's move is host-driven (`window.drag`: pointer down on `.drag`,
     main follows the cursor at 60 Hz until pointer up or Escape, which puts the window back; `windowdrag.ts`); `glue.css` turns the native
     region off while `data-host-drag="1"`. The move uses cynod (`windows.position`/`windows.moveTo`, X coordinates, position only):
     Electron's `setBounds`/`setPosition` change the size by about 1 px per call at a fractional scale factor (measured at 1.25 and 1.5:
     500x300 grew to 784x567 over 200 calls), and any size change makes KWin re-place the window. **Edge resize does not work on a pinned
     window on KDE: unpin to resize** (no host-driven resize, by decision). Minimise and maximise take the window off the layer first
     (the pin stays as keep-above) and put it back on restore; a window saved pinned and maximised starts maximised, off the layer.
  5. Keyboard input and focus work, also while a fullscreen client is active. **No Alt+F4 / WM close on a pinned window** (use the title
     bar's Close); WM minimise and "Show desktop" do not touch it. A pinned window may have no taskbar or Alt+Tab entry (not checked).
  6. `OnScreenDisplayLayer` is above the popup layers: a pinned window covers other applications' Wayland popups, Plasma panel popups and
     critical notifications; only X11 override-redirect windows (toasts, overlays, X11 menus) stay above it. (From the KWin sources, not
     measured here.)
  cynod sets the type (`windows.setPinLayer`, host methods only; KWin detected from `_NET_SUPPORTING_WM_CHECK` -> `_NET_WM_NAME`, a
  read error is retried at the next pin, only a name that is not KWin latches "no"; a window whose `_NET_WM_PID` is not the host's is
  refused with `not_permitted`). A failed call is retried (3 times, 2 s apart) and every window is re-synced when cynod restarts.
  A pop-out is off the layer while maximised, like the main window. A keep-above change the window manager makes (its window menu) is
  followed (pin button, layer, saved pin) when it comes more than 1.5 s after one of the host's own; not while a prompt shields the window.
  Windows and other Linux window managers keep the plain always-on-top. Not measured: a Wayland-native session (the app runs on
  XWayland), a game on another display than the pinned window, mixed scale factors across monitors. The permission-prompt shield drops
  and restores the layer with the pin.
- **Host layer.** A plugin view is a sibling view above the host page, so a host popup (menu, palette, badge list, notification panel,
  permission prompt) cannot sit over it. `HostLayer.raise` captures the shown view (150 ms limit), the page paints it as `<img>` inside
  `.pv`, then the live view is hidden. Hide reasons are kept per view (`layer:<window>`, manual, prompt shield) and the view is shown
  again only when none is left. A layered view still counts as shown for idle and memory suspension.
- **Toasts** are their own frameless, non-focusable windows (`showInactive`) at the `screen-saver` level, the level pinned pop-outs use,
  so they are raised again after a pop-out is pinned or focused and after an overlay is raised. Above borderless EVE still needs a manual check.
  Placement: the stack sits at the bottom right of the work area of the display that holds most of the active EVE client (cynod
  `windows.snapshot`, `active` of `kind === 'client'`, not minimised; asked once per new toast with a 300 ms limit, placements keep their
  creation order), else the main window's corner when it is visible, else the primary work area. The prompt-avoid rule applies to all. A failed
  or late snapshot (sidecar down: the gave-up notice skips the call) falls back silently. A `--test` run never reads the real window list: it
  installs a stand-in. Sizing: the toast page is created hidden, where `requestAnimationFrame` never fires, so it
  measures after `document.fonts.ready` plus one task; the view fits the window on the content view's `bounds-changed` (as the main window,
  see the X11 maximise note below).
- **Memory pressure** reads `MemAvailable / MemTotal` from `/proc/meminfo` on Linux and `process.getSystemMemoryInfo()` (free over
  total) elsewhere; below 10 % available, hidden plugins are suspended. A read failure means no pressure.
- **Host page reset and crashes.** A host page resets its window (parks the views, forgets the slot, `layer.reset`) on `did-navigate`, a committed
  new document, not on `did-start-loading`: a navigation `will-navigate` cancels (a file or link dropped on the page) commits nothing, and the
  pages also cancel `dragover`/`drop`. A host renderer that died (not `clean-exit`) is loaded again, at most three times a minute (`CrashGate`).
  Product builds have no application menu (`applyAppMenu`), so Ctrl+R, Ctrl+Shift+I, Ctrl+W and F11 do nothing in host and plugin windows.
- **X11 pop-out size.** A `setBounds` to the size the window already reports is not passed on to the window manager, and a first
  resize right after the window is created can be dropped (KWin): the `ui-shots` mode nudges the size by one pixel and checks the page's
  `innerWidth`.
- **X11 maximise and restore.** A frameless window on X11 carries Chromium's shadow insets: normal `_GTK_FRAME_EXTENTS` = 16, 16, 10, 32
  (device px at 96 dpi; x1.25 at 125 %) and an X window larger than `getBounds()` by exactly those insets (1312x842 for 1280x800). On maximise the
  property is removed and the X window is the work area (2304x1410 at y=30 on KDE; nothing is drawn off-screen); on restore it comes back. The swap
  produces two `resize` events each way (maximise: bounds 2336x1452, then 2304x1410; restore: 1248x758, then 1280x800). Inside those events
  `getBounds()` is current but `getContentBounds()` and the content view's size are one event behind (2336x1452 while the window is already
  2304x1410), so fitting the view in `resize` left it at the transient size: the page 32 x 42 px larger than the window and clipped at the right and
  bottom after maximise, and 32 x 42 px smaller (white bands at the right and bottom) after restore, until a manual resize fired a fresh event.
  Measured only for this swap (KDE; quick tiling and other window managers not measured). The content view emits `bounds-changed` after each of
  those layouts with the final size, so `MainWindow` and the pop-outs fit (and push the width mode) on `win.contentView` `bounds-changed` and read
  the content view's size (`clientRect`): the real client area on every platform, not `getBounds()` (a maximised frameless Windows window may have an
  invisible frame overhang that `getBounds()` includes: measured on Windows, see below). The insets stay (edge resizing
  is untouched). Pop-outs share the cause (measured: all `PO-geometry-*` steps failed before the fix). `ui-shell` (`UI-geometry-*`) and `ui-popout`
  (`PO-geometry-*`) check, after the maximise or restore
  has landed, that the page and the view fill the client area and that a maximised window lies inside the work area; on Linux also X window minus
  extents against bounds and page (skipped with a logged reason elsewhere). Checked by hand at `--force-device-scale-factor=1.25` too (the ui-shell
  `UI-min-size` and `UI-bounds-persist` px checks are 1:1 and fail by a rounding pixel there). Windows (measured, scale 1, maximised): `getBounds()` {-8,-8,2576,1456}
  (the invisible frame overhang), client/content {0,0,2560,1438} and the page fill it, work area {0,0,2560,1440}: the client is inset 2 px at the
  bottom. The auto-hide taskbar edge as the cause is inferred, not measured. Fractional scale factors and mixed-DPI setups on Windows are
  unmeasured. So the geometry checks require, on
  Linux, client == work area, and elsewhere each client edge within max(2, tol) px of the work area (plus `inWork`).
- **Test profile.** The `ui-*` modes keep one Electron profile between runs: they clear the saved window spots first
  (`clearWindowSpots`: otherwise an aborted run reopens a pop-out in the next mode, and a main spot narrower than 1200 DIP, such as the 1100
  that ui-shell's own `UI-bounds-persist` saves, opens the narrow layout and changes the status labels), use plugin ids of their own or reset prefs and
  tiles, and stub `openExternal`. The prompt mode takes its characters from a test-build seam, never from the vault.
- **Permission prompt shield.** Only what collides is shielded: a host window other than the prompt's whose bounds intersect the
  prompt window's, or that is pinned. A shielded window hides its plugin view, shows `.shield` below the title bar (34 px, inline `top`; the title
  bar's buttons and drag region keep working) and drops its real always-on-top until the shield goes (the user's pin is kept and restored). Plugin
  overlays hide only while the prompt is in front (its window visible, not minimised, focused). Move, resize, pin, minimise, restore, focus, blur and
  pop-outs opening or closing re-evaluate. Toasts sit in a work-area corner clear of the prompt's window while a prompt shows. `inert` covers the scrim
  too. A host page whose crash gate gives up is closed (main: destroyed, the next open creates a fresh one; pop-out: closed, view back in the main window
  hidden, the reopen flag cleared). A pop-out closed because its plugin was switched off or denied keeps its reopen flag. The grant wipe also drops the
  plugin's tile summary, status items, tile context and notifications; a grant record without `provides` (written before the host shell, 2026-10-20) counts as "did not provide",
  so the first settlement of such a plugin that sees names and now provides wipes once.
- **Windows.** The unit run and the GUI steps, the host shell's among them, passed on 2026-10-23 (see "Checked by hand on Windows" below).

### Characters facts

- **Host ESI identity.** The presence service calls cynod's `esi.get` as the reserved id `eve-cyno.host.presence` (version = the app version,
  `granted` = the five presence scopes). The id has its own broker partition, rate share and error budget; the manifest loader refuses any plugin id
  that starts with `eve-cyno.host.` (`bad_manifest`), so no plugin can use it. An `esi.paused` for it reads "EVE-Cyno" in the host notice.
- **Cadence.** Online every 60 s; location and ship every 60 s for online characters, once per start for offline ones; wallet and skill queue every
  300 s plus one refresh when the overview opens. The service spaces its calls at least 1 s apart (20 characters fit one bucket's 1/s share) and polls
  only while a consumer is visible: the main window shown and not minimised, or the overview window open. A field older than 3 times its interval is
  `stale`. A route is called only when the character holds its scope and is not `needsReauth`; otherwise the field reads "not shared".
- **Names cache.** System, constellation, region, type and station names come from public ESI GETs through the same host id and live in
  `<userData>/esi-names.json` (at most 5000 entries, least recently used dropped, written at most once per 5 s). Structures are not looked up (their
  scope is not in the standard bundle): a location in a structure reads "<System>, in a structure". A corrupt cache file is deleted, not moved aside.
- **Presence snapshot.** The last raw values per character, with their times, are kept in `<userData>/presence.json` (written at most once per 30 s
  and on quit; a locked file means memory only). The views show them at once as `stale`; polling replaces them. The file holds the user's wallet and
  location: never logged, never sent. Removing a character drops its entry.
- **The user's order of the characters** (`host/src/characters/order.ts`) applies to every host list (chips, Home pickers, permission prompts, palette, Settings, wizard) and to what plugins read: `characters.list` and the `characterIds` of `characters.groups` come in the user's order (same ids, same shape; `PluginHost` option `characterOrder`, read on every call). Settings > Privacy lists a selected grant's characters in it too. There is no plugin-facing characters change event, so nothing fires on a reorder; a plugin asks again.
- **The overview window.** `view:characters` is a frameless host window (pin, back to main window, minimise, close; no maximise) that reuses the
  overview's templates in the compact form. Its spot persists in `windows.json` under `popouts["view:characters"]` and it reopens at start as a
  pop-out does. It takes part in the pin layer, the prompt shield and the toast anchor. While it is open the rail's Characters item focuses it.
  "Add characters" in it shows the main window and opens the wizard there (the wizard is host-modal in the main window only).
- **Sign-in rounds in the UI.** The add and re-authorisation dialog runs one round at a time on `vault.beginAdd` / `vault.wait`; a re-authorisation
  queue survives a restart (the status row offers the rest). The fatigue screen appears when one plugin's grant queues three or more characters under
  the standard bundle (also under `allRead` when the grant asks a write scope) and offers "Switch to all read-only access (N)", or "Switch to everything, in-game actions too (N)" when the grant asks a write scope, where N is the host-computed number of characters the switch queues.
- **First-run wizard.** Shown once on a profile with no character and no `<userData>/onboarding.json`; "Skip setup" (steps 1-4) or "Add later" (step 5) marks it done. The setup has five steps: Text size, Welcome, plugins, ESI access, sign-in. A page that
  cannot show it (a failed host call) releases the prompt hold without marking it done (`onboarding.finish` with `later`), so it may show at a later
  start.
  Step 5's sign-in also asks the manifest ESI scopes of the plugins still switched on in step 3 that have no grant yet and ask for characters (all or selected), so allowing them afterwards queues no re-authorisation; `needed()` is unchanged.
- **ESI access bundles.** Three, chosen in first-run step 4 and in Settings, Characters, persisted as `{bundle}` in `<userData>/vault-settings.json`
  (an unknown name reads as `standard`; `vault.setBundle` answers `bad_params` for one): `standard` (`esiScopes.standard`, the default), `allRead`
  (`esiScopes.allRead`, every `.read_` scope) and, since 2026-11-07, `everything` (`esiScopes.registered`: the read scopes, the three
  write scopes `esi-ui.write_waypoint.v1`, `esi-ui.open_window.v1`, `esi-fittings.write_fittings.v1`, and the six portal scopes). The bundle only decides
  what a sign-in asks for: a plugin still reaches a scope only through its grant, and each write call (`esi.setWaypoint`, `esi.setWaypoints` (one send of up to 200 waypoints is one click), the window and fit calls) still needs a user
  gesture per call. A switch queues re-authorisation for the characters that miss a scope of the new set (`switchQueueCount(b)` predicts the number;
  the Settings note shows the queue's count). The re-authorisation fatigue screen offers the switch to `allRead`, or to `everything` when the causing plugin's grant asks a write scope (`causeNeedsWrite()`; `allRead` would clear nothing then), and shows under `standard` (also under `allRead` in the write case).
  When a later version registers more scopes (`esiScopes.registered` grows), every character signed in under `everything` (and under `allRead`, if the new scope is a read scope) misses a scope of its bundle after the update, so the next list refresh queues it for re-authorisation.
- **Settings.** Characters (ESI access choice, groups, re-authorise, remove) and About are live; a failed remove, move, group delete or bundle save
  shows one alert line. `vault.setBundle` still applies the choice for the session when the settings file cannot be written, and answers `internal`.
- **Appearance.** Settings > Appearance  draws `appearance.view`: the Cyno card and the themes of every active package, accents when the open theme has variants, the three font roles with their menu and Reset, the installed packages (Licence and refusals, Remove with a confirmation), the bundled offer and Add theme… (the file picker needs the click's user activation). A locked `appearance.json` (busy on Windows, held by another program) shows the controls disabled with a note; a stored theme of a missing package shows Cyno with a fallback note. The Density slab is in the markup and `hidden`: compact density is not built (the design left it out of the settings pages work). Package text only ever reaches the page through `textContent`.
- **Design sync.** `desktop-host.css` is derived, not copied from the Claude Design entry: the entry at etag 1792712057497015 (the base block,
  the appended block of the settings pages work with the `.dlg-l .thumb` scrollbar values, the hover and focus rules, the sticky home scroll line, the
  light-mode focus ring of 2026-10-22, on every focusable control since 2026-10-23)
  merged with `desktop-host.themes-draft.css` (etag 1792512565386504, role tokens) over base 1792510501869518 by `git merge-file`, plus the
  Appearance classes; `tokens.css` is `tokens.themes-draft.css` (etag 1792711873477304 since the light-mode roles of 2026-10-22 and their fallback comment).
  A later sync re-merges; see the 2026-10-21 themes line of `docs/open_design_sync/divergence.md`.
- **Screenshots.** `ui-shots` writes one PNG per state (the total is in "Settings pages and home facts"); 21 of them are the characters layer: chips with a hover card, overview rows and cards, the overview window, the
  add wizard, re-authorisation "1 of 2" and the fatigue screen, Settings Characters, About and the first-run wizard).
- **Manual checks still open.** Linux on a real desktop: `ui-pin` (needs KWin) and the five characters checks; Windows: `test.ps1`, `test.ps1 -Gui`, then the chips and hover cards check and the
  wizard.

### Themes facts

The `theme.json` v1 reference for package authors is `docs/theme-packages.md`; this section records how the host applies a theme.

- **Selector scheme.** On `<html>` of every host page (`host/src/themes/css.ts` `attrsFor`): `data-theme="cyno"` or
  `"pkg:<package id>/<theme id>"`; `data-accent="<variant>"` only when the effective theme has variants (the user's choice for
  that theme, else the theme's default); `data-density="normal"|"compact"`, always set; `data-font-display|body|mono` only for a
  role the user set (otherwise the theme's own suggestion applies). Compact density is not available: `DENSITY_AVAILABLE` is
  `false` in `host/src/themes/service.ts`, so the attribute stays `normal` and `appearance.set` refuses `compact`.
- **Served stylesheet.** The host protocol handler (`host/src/hostscheme.ts`) serves `eve-host://app/themes.css` from memory with
  the same headers as files (the host CSP, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`). Every host page links it
  right after `tokens.css`, so it wins over the Cyno block (same specificity, later sheet). It holds one block per valid theme
  of every active package, ordered by package id and then declared theme order, and one block per accepted variant: both
  `[data-theme="K"][data-accent="V"]` and an `@scope ([data-theme="K"]) to ([data-theme]) { [data-accent="V"] {...} }` form, so a nested
  preview of another theme never inherits the outer theme's variant values. A variant block sets every role any variant of the
  theme touches. Only validated ids and values are written (selectors and declarations must match fixed patterns, else the theme is
  dropped whole). No inline `<style>` and no `insertCSS` reach a host page; the CSP stays `style-src 'self'; style-src-attr
  'unsafe-inline'`. The sheet carries a revision (`css().rev`) that grows only when its text changes.
- **No flash, live changes.** For every `.html` response the handler adds the current attributes to the first `<html ...>` start tag
  (`injectHtmlAttrs`: only `data-*` names, values escaped, an attribute of the same name already on the tag is replaced) plus
  `data-css-rev`, so a page paints themed on its first frame. A getter that throws gives the page the Cyno attributes and an
  empty sheet, and logs one fixed code. A change goes out as the event `appearance.applied {attrs, cssRev}` to every attached host
  page; `host/renderer-src/theme.ts` sets or removes the seven managed attributes (`data-theme`, `data-accent`, `data-density`, `data-motion`, `data-font-display`, `data-font-body`, `data-font-mono`) and, when the revision changed, points the link at
  `themes.css?v=<rev>`, applying the attributes once the sheet loaded (or after 1.5 s). A page asks `appearance.current` once at load
  to catch a change that came while it was loading.
- **Native colours.** Every host window and its host view take the effective `--c-window` (opaque by rule) at creation and on every
  change (`recolor`): main window (`mainwindow.ts`), pop-outs (`popouts.ts`), the characters overview window (`hostviewwindow.ts`), toasts
  (`toasts.ts`); `recolorWindows` in `main.ts` runs them all, one failing group never skips the others. `nativeTheme.themeSource` is set to the effective scheme (`host/src/themes/wire.ts`), so native dialogs, scrollbars and
  `prefers-color-scheme` follow it; scrollbars follow `color-scheme`, which the theme blocks set (`glue.css` no longer sets it).
  Overlay and thumbnail views stay transparent (`#00000000`). Host-drawn overlay or thumbnail chrome must use role tokens.
- **Plugins.** `eveCyno.theme.get` and the event `theme.changed` (main and overlay pages) give a plugin twelve resolved colours, the base
  radius and the font stacks; `colors.own` is the plugin's own palette slot. Identical events are not re-sent. The host injects no
  CSS into plugin pages. Details: `packages/plugin-api/README.md`.
- **Persistence.** `<userData>/appearance.json` (`{version: 1, theme, accents, fonts, density, bundled}`), not `os-settings.json`
  (`host/src/themes/appearancestore.ts`). Writes are atomic; a locked file makes the store read-only for the session; a corrupt file is
  quarantined and the defaults apply. The stored theme applies only when its package is loaded and the theme passed validation;
  otherwise Cyno applies, the stored value is kept (it comes back with its package) and only Settings > Appearance says so. No host
  notice is posted.
- **Packages on disk.** Added copies: `<userData>/themes/<id>/`. Bundled: `app-resources/themes/` in a packaged build,
  `host/themes/` in development (electron-builder copies `themes/`). Bundled packages are off by default and turned on by id in
  `appearance.json`; a file package with the same id shadows the bundled one. At most 16 packages are active.
- **Rules.** Schema and syntax errors refuse a whole package; contrast and request-state failures refuse the variant or theme and the
  rest loads; the log line is `THEME_PACKAGE_REFUSED <id> <reason>` without a path. Thresholds and the request-state distance
  (`REQUEST_MIN_DISTANCE = 0.02`) are in `host/src/themes/contrast.ts` and tabulated in `docs/theme-packages.md`.
- **Parity guard.** `PAR-d5-literals` (`host/src/selftest-parity.ts`) pins the colour literals left in `desktop-host.css`, in inline
  `style=` attributes and in SVG paint attributes of the host pages (every written form: quoted either way, unquoted, spaced, any case;
  a `var()` in an SVG presentation attribute is reported because it cannot resolve there). Each exception has a line in
  `docs/open_design_sync/divergence.md`.
- **Tests.** `selftest-themes` (unit) and `--test=ui-themes` (GUI: packages added and removed through the host calls, the served
  sheet and attributes, every page and window following a switch, Settings > Appearance). Test builds can re-read the settings and
  packages (`restart`); the product cannot.
- **Manual checks still open.** Linux (KDE, test build): the switch Cyno, Mocha, Latte with a pop-out, the overview window on a second monitor, a toast and a permission prompt open (no flash dark; scrollbars and the file picker light), the Latte dashed accents, fonts and Reset, adding a copy of the Catppuccin folder from a file (licence in the details, then remove), a bad colour refused with the field named, and a restart keeping the choice; a visual review of the `lm-*` shots. Windows: `test.ps1` and `test.ps1 -Gui`, then the switch and the add from a file.

### Text size

How the text size setting works in the host (`host/src/textsize.ts`, `textzoom.ts`, `windowmin.ts`). Steps are 90, 100, 110, 125 and 150 %, the factor is the step divided by 100.

- **Isolated per-view zoom.** Every host view (main window, pop-outs, overview window) and every plugin main page is created with `webPreferences: { zoomMode: 'isolated', zoomFactor }` and followed by `textZoom.track` (it sets mode and factor again after each navigation). Isolated mode keeps the factor per `webContents`, so an overlay page, a toast and a thumbnail, which are never tracked, stay at 100 %; the default zoom mode would share the factor by origin and zoom them too. The factor survives a reload and a crash restart (measured on Electron 44.8).
- **devicePixelRatio.** A zoomed view reports OS scale times the factor (OS scale 2 at 150 % gives 3, the largest the product reaches); plugin pages must not assume the OS scale alone. Overlays, toasts and thumbnails report the OS scale. `screenX` is not divided by the zoom, so the host-driven drag keeps `d.sample()` and converts nothing.
- **Window minimum.** The minimum is the base minimum times the factor, rounded up and capped at the work area of the display the window is on (`scaledMin`, `applyWindowMin`). Slot rects the zoomed host page reports in CSS px are scaled by the factor to DIP in `viewslot.ts` (`scaleRect`).
- **MinFollower.** One per host window. It sets the minimum again when the size changes, when the window's `move` events have rested for 250 ms (debounced; it waits further while a host drag runs) on a different work area, and on display events. A window moved to a smaller display only has its minimum capped; it is not shrunk. Back on the large display the minimum, and the window if it is smaller, grow again.
- **openbox.** `setMinimumSize` does not grow a window that is already smaller, so `applyWindowMin` calls `setSize` (or `setBounds` when the growth would leave the work area). Windows of the pin layer grow by size alone after `expectResize`. Tests read sizes back with a 2 px tolerance at a fractional OS scale (1.25).
- **X11 `unmaximize`.** `getBounds()` at the `unmaximize` event may still report the maximised size, so the window is re-fitted on `unmaximize` and `restore` (`regrow`), not read at the event. A maximised or minimised window only gets the new minimum.
- **Key chords.** `textZoom.handleKey` is wired to `before-input-event` of every zoomed view and swallows Ctrl or Cmd with + - = 0 _, so the page never zooms by itself. The test build keeps the default Electron menu, whose zoom accelerators would act on the page; product builds call `applyAppMenu` with the menu null. Ctrl+= stops at the largest step that fits the display; Ctrl+Numpad0 with Num Lock off gives key `Insert` and never reaches the mapper.
- **First-run wizard step.** The first run starts with a Text size step (step 1 of 5; `onboarding.ts` `textStep`, the control is `textsize-control.ts`, shared with Settings, Appearance). A pick is applied live through `appearance.set` and the step repaints in place on `appearance.applied`, so the whole setup after it follows the size at once. "Skip setup" keeps a size already picked: the size is persisted in `appearance.json` when it is picked, and nothing is persisted about the step itself. `onboarding.json` is unchanged from 0.1.0 (a profile with that file keeps the wizard away, byte for byte). A restart in the middle of the wizard reopens it at step 1, with the stored size. A locked `appearance.json` greys the control and the note says so; a step the display cannot hold is greyed.
- **Windows.** `ui-text-size` is in `test.ps1`; the `ui-text-size-dpr1.25` and `ui-text-size-dpr2` variants are not.

### Settings pages and home facts

- **Toast rule** (`host/src/toastanchor.ts` `toastArea`, `stackRects`). The stack always sits in a work area. `toastScreen: 'game'` (default) uses the display holding
  most of the active EVE client, else the display of the focused EVE-Cyno window, else the main window's (its last bounds), else the primary; `'main'` the main window's
  display, else the primary; `'monitor'` the display with the stored id, else the one with the same name and size, else the primary (the page shows the state
  `missing`). `toastCorner` is `tl`, `tr`, `bl` or `br` (default `br`). Offsets from the area's edges: 40 at the side, 40 at the top, 50 at the bottom; 12 between
  toasts; width 420; at most 3 open (`MAX_TOASTS`). The newest toast sits at the corner and older ones stack away from it. While a permission prompt shows, the
  stack takes the first area in that order whose column at the corner is clear of the prompt's window (then every other display, the primary first), else the primary. With the sidecar down there is no window
  list, so `game` falls through to the EVE-Cyno window. The three settings live in `os-settings.json`; "Test notification" posts a sample that is not listed.
- **Hotkey states** (`host/src/hotkeys.ts` `stateOf`, type `HotkeyState` in `host/shared/hostui.d.ts`). The host keeps a reason (`why`) per binding that the plugin API
  never sees. `working`; `other_app` (the X11 grab was refused, Electron's or, for a keypad chord, cynod's `taken`, or Win32 error 1409): "Taken by another app"; `taken` (another plugin holds the chord; the line names
  it); `portal_unassigned` (on the desktop portal with no trigger yet; green only after the portal answers); `no_key` (the keysym is not on this keyboard; for a keypad chord also a keymap without a NumLock modifier, the line naming NumLock);
  `invalid` (not a chord, or the platform has no hotkeys; also a keypad grab cynod refused for another reason, or could not be asked); `portal_limit` (a 33rd portal chord: 32 is the limit); `portal_failed` (the portal bind failed). A
  refused grab or a missing key does not move to the portal under `hotkeyPath: 'x11'`. "Reset" forgets a plugin's saved thumbnail spot (`OverlayManager.forgetSaved`);
  an open overlay moves to the first default cascade spot that no host window or prompt covers.
- **Revoke and Allow** (`host/src/grants.ts` `REVOKE_KINDS`, `host/src/loader.ts` `PluginRegistry.revoke`). Revocable parts: `characters`, `esi`, `network`, `ai`, `gamelogs`,
  `chatlogs`, `gameEvents`, `background`, `services` (the consumed services, used by the Fit manager; Settings > Privacy draws its row while the grant holds a service with a provider, naming the providers, with Revoke, and while it is revoked, with Allow), only those the manifest declares, except `chatlogs`: a plugin that is neither built in nor the first-party exempt install (`host/src/firstpartyallow.ts`) and can send data out (`canSendOut` in `host/src/windowsview.ts`, read on the manifest's request by `requested`: a network host, a consumed service, a provided service, the `ai` permission or the `account` permission) is never asked for chat logs, so its manifest declaring them adds no `chatlogs` row, revoke or Allow (`declaredKinds(m, builtIn, firstPartyExempt)`; the loader passes both answers). A revoke stores the grant minus the kind and records the kind in `GrantRecord.revoked`; `ensureGrant`
  subtracts revoked kinds from a request, so a revoked part never prompts by itself, and a running plugin reloads with the narrowed grant (a Background revoke only stops it
  outliving its view). A Characters revoke is the only one that wipes: the plugin is stopped first, then its partition and its storage are cleared except `__settings` and the host-issued
  `__overlays` (they are kept), and its host texts are cleared; its confirm carries the reset note. A `chatlogs` revoke also clears the channels the user picked (`GrantRecord.chatChannels`). A Hosts revoke covers the whole row. Allow asks through the permission prompt for exactly that
  delta; on Deny the record is untouched, so the kinds stay in `revoked`, and the plugin keeps running. The Revoke link is revealed by an opacity rule on row hover or focus (not `hidden`), so it
  stays in the tab order. A revoke must reach `grants.json` (`GrantStore.setSaved`): when the store is read-only (the file was busy for the whole read at start) or
  the write fails, it is refused `unavailable` before the teardown and the wipe (`GrantStore.writable` is asked first for Characters), the record stays as it was,
  the rows still read granted and a host notice says the permissions file could not be saved. A write that fails after a Characters wipe is refused the same way and
  the plugin runs again under its old grant. Allow keeps the memory-only rule of every other grant write (a lost Allow only asks again).
- **First-party exemption** (2026-11-20; `host/src/firstpartyallow.ts`). One id, `dev.evecyno.intel`, installed from the official index as first-party, is exempt from that `chatlogs` rule although it can send data out: it is asked for `chatlogs`, keeps the Chat logs row, Revoke and Allow, and gets `chat`. The same verdict is the second half of the `data` condition in place of `builtIn` (the pack allowlist stays `dataallow.ts`). It is its own input next to the built-in one and reaches nothing else (`db`, `windows.setBounds`, Claude Code, gesture credits and the pre-granted Background stay built-in only). At prompt time the listing decides (the official index, marked first-party: `firstPartyOf` in the installer, the update's listing, the Marketplace card); at run time the install record does (`PluginRegistry.firstPartyExempt` over `installedPluginRules.originOf`, installed root only, never the developer folder), decided once when the registry entry is registered, from the record and the device and inode the scan took of the folder (no later lstat, so a transient failure cannot make the start's grant drop `chatlogs` and the channel picks), and no record, a private source, a busy or unreadable file, or any doubt means no. Limit: the record check is the folder's device, inode and version only, not a verification of the installed folder at start: a file edited inside the recorded folder at the same version still counts as the official install, and a folder deleted and copied again at the same version can keep its identity on some file systems (a freed inode given again).
- **Uninstall** (`host/src/uninstall.ts`). A plugin is removable only when its directory resolves under the installed-plugins directory; bundled and fixture plugins are not.
  Four idempotent steps: 1 closes its windows (the registry stops and unregisters it, its pop-out closes without a reopen flag, clipboard subscriptions go); 2 removes its
  storage (`<userData>/plugins/<id>/`, the partition's data and cache, and cynod's cached ESI answers of the plugin, `esi.forget`, best effort: a failure logs
  `PLUGIN_UNINSTALL_ESI_FORGET_FAILED <code>` and the step still finishes); 3 forgets its layout and tile (tile, host texts, notifications, prefs, grant, issued keys, clipboard
  flag, pop-out spot; the grant goes in the plugin's grant queue, `forgetGrant`, so after a revoke that is still wiping); 4 removes its files, never following a link.
  Step 4 deletes `<installed root>/<id>` derived from the id, never a path read from a record. A failed
  step stops with its line and Retry resumes there; the unfinished run is kept in `<userData>/uninstall-pending.json`, the registry does not load that id again, and the
  Plugins page lists it as "Uninstall failed" with Retry, also after a restart.
- **Schema form subset** (`host/src/settingsform.ts`; README of the plugin API). Top level `type: object` with at most 32 `properties` (plus `required`, `additionalProperties`
  and annotations); each property is `string`, `number`, `integer` or `boolean` with only `title`, `description`, `default`, `enum` (strings, at most 16), `minimum`, `maximum`,
  `minLength`, `maxLength`, `pattern`, `x-unit` (at most 12 characters), `x-enumLabels`, `x-preview` (`true`, on an enum: a list with a Play button), `x-multiline` (`true`, on a plain string only: a 10-row monospace box, value cap 65536 instead of 4096), `$comment` or `examples`; anything else, and the names `__proto__`, `constructor`
  and `prototype`, is undrawable and shows a panel with a way to report it (the plugin's values stay readable). An enum of up to 4 values draws radios, more a list.
  Text is cleaned of control, bidi and zero-width characters and cut. Save validates every key with Ajv, then writes once and emits one `settings.changed` per key;
  an emptied optional text is stored as unset. The manifest loader still refuses `pattern` and a root `required`, so the form meets them only in pure functions.
- **Thumbnails stay above EVE-Cyno windows** (`host/src/overlays.ts` `setHostRects` and `raiseAll`, wired by `syncHostRects` in `host/src/main.ts`). Decided 2026-10-29,
  replacing the earlier host-cover rule, which hid an overlay under an active EVE-Cyno window: an overlay is never hidden by the main window, a pop-out or the overview
  window. The active host windows' bounds only steer the default cascade spot of a new or reset overlay. Every focus, move, show or hide of a host window raises all shown
  overlays again (`raiseAll`; on Windows every always-on-top level is the same band, so the window that was activated last would otherwise sit on top). A shown permission
  prompt still hides the overlays under it (the prompt's own avoid rect). Toasts keep their own re-raise and stay above the overlays.
- **Home and rail.** The grid scrolls under its header; when the plugins do not fit the rail, the last slot becomes a "N more plugins" item that opens a menu (it scrolls only
  when taller than the window). Tiles reorder by the grip (drag, Esc puts the tile back) or Alt+arrow keys, one list place at a time; the rail follows. A plugin icon is one of
  the host's drawn names (plugin-api README), else the generic one. The plugin colours past the seventh repeat the seven (rose stays reserved). Cursors follow
  `host/renderer/host/glue.css` and `host/src/cursorsel.ts`: `default` everywhere, `pointer` on controls, `grab`/`grabbing` for the tile grip, `not-allowed` on disabled
  controls, `text` in fields.
- **Test seams** (test builds only): the hotkey backend, the tray watcher, the portal dialog, the `displays` list, the installed-plugins directory and an uninstall fault
  are passed to the product start, so these parts of a headless run never reach the session bus, the X server's grabs or the user's plugin folders (the tray icon of a mode still shows on the panel; see Headless GUI tests).
  Each seam except the tray and portal probes falls back to the product's own part when it is not passed. The tray and portal questions are answered from their seams (unknown tray, version 0 without
  them) only while a `--test=` mode runs; a test build started without a mode asks cynod (`probePortFor`, 2026-10-23).
- **Destructive confirms** (`pressArmed`, `host/renderer-src/common.ts`). The primary button of a confirm that deletes or resets (Uninstall and Retry, Revoke, Remove a
  character, Delete group, Reset and Reset all, Remove a theme package) ignores a click, Enter or Space for 500 ms (`CONFIRM_ARM_MS`) after the question shows, as the
  permission prompt does (`ARM_MS`), so the second click of a double click cannot confirm it; the inline confirms keep their opening time across redraws. Cancel and
  Escape act at once (the Hotkeys page's inline Reset confirms got Escape on 2026-10-23). Unlike the prompt, a confirm does not arm again when its
  window regains the focus (accepted as is).
- **Screenshots.** `ui-shots` writes 92 PNGs. The settings pages part (`host/src/testmode-shots-b4c.ts`, run last, on its own fixture plugins) adds 27 (the hotkey fixtures run under the stored path `x11`, as an old settings file has it, so the path slab of the two hotkey shots lights neither Auto nor Portal, and the tray watcher says no tray): Hotkeys and thumbnails (top, the
  five states, narrow), Notifications (default, a chosen monitor with three fake displays, narrow), Privacy (controls with a revealed Revoke, a Hosts revoke confirm, narrow),
  Plugins (a row menu, the uninstall confirm, narrow), a plugin's settings form (pristine, two errors, narrow), Home with twelve plugins (wide, narrow with the More menu),
  the tile reorder (a drag in progress, the keyboard move), the plugin icons (a tile with the generic icon, the full view header) and the light-mode design items of
  2026-10-22 in Cyno, Latte and Mocha (`lm-undrawable-focus-*`: a plugin whose schema cannot be drawn, its Report button reached by Tab; `lm-palette-*`: the
  command palette over it). The gallery's themes shots add `lm-home-latte-red-alert-tile` next to the Mocha one.
- **Manual checks (done 2026-10-22).** Linux KDE (Wayland, app on XWayland): the real-desktop `ui-pin`, a chord another app holds (Portal; "Set trigger in system settings"),
  toasts on 2-3 monitors (unplug the chosen one, Identify), Reset of a stuck thumbnail, Revoke and Allow on a real plugin, uninstall of a manual plugin, 12 plugins
  (scroll, More at 960x600, reorder, cursors) and thumbnails never covering an active host window or a prompt; Windows: `test.ps1 -Gui`, the chord, toast, thumbnail-reset and uninstall checks (a file in use: Retry).
  The check for GNOME without a tray moved to a later release. Finding of the chord check: on Linux under the Auto path a chord whose X11 grab is refused moves to the portal, so
  "Taken by another app" shows only on Windows (or under a stored `x11` path). The other findings have fixes (2026-10-23): a test package loaded its fixtures on a
  plain start, a plain test-build start answered the tray and portal questions from the test seams, and a fast double click could confirm Uninstall (see above).
- **Thumbnail reset on Windows: a dragged thumbnail seemed to stop short of the bottom edge** (Windows 11, two 2560x1440 monitors at 100 %, the multiclient fixture). Not a host
  bug. The host places a slot-holding overlay anywhere fully inside one display's bounds (`insideDisplay`), and the fixture's drag clamps to those bounds, so the overlay
  reaches the bottom edge. The fixture's slot is the overlay minus a 2 DIP border and an 18 DIP label strip, which its page did not paint: the picture ended 20 DIP above
  the overlay's real bottom, the gap seen. The fixture now paints both (a border and a dark strip with its label under the slot; 2026-10-23), so
  the overlay's edge shows. An overlay shorter than twice the taskbar still stops short: `checkBounds` wants half of it in a work area.

### Reproducing the measurement

From `host/` after `npm run build:test`, with `DISPLAY` set and `xdotool` installed. Use throwaway data dirs (`CYNOD_DATA_DIR`,
`EVECYNO_TEST_USER_DATA`, `FAKE_EVE_USER_DATA`, `CYNOD_KEYCHAIN_SERVICE=eve-cyno-desktop-test-run`) as `test.sh` does, and `unset APPIMAGE APPDIR`.

```
before=$(xdotool search --name '^EVE - ' | sort)
(cd ../tools/fake-eve && setsid ../../host/node_modules/.bin/electron . --ozone-platform=x11 \
   --pilots=P01,P02,P03,P04,P05,P06,P07,P08,P09,P10 --logs=/tmp/evelogs --interval=317) &
# when ten new windows exist, give each the Steam/Proton class and export their ids:
FAKE_EVE_IDS=""
for id in $(comm -13 <(echo "$before") <(xdotool search --name '^EVE - ' | sort)); do
  xdotool set_window --class steam_app_8500 --classname steam_app_8500 "$id"; FAKE_EVE_IDS="$FAKE_EVE_IDS $id"
done; export FAKE_EVE_IDS
# the demo prints MAIN_PID, DEMO_BASELINE, then DEMO_READY 10 s later (the demo is the plugin host without the product UI, as in the platform capabilities work)
setsid ./node_modules/.bin/electron . --ozone-platform=x11 --test=multiclient-demo > demo.log &
../tools/measure/mem.sh <MAIN_PID> 6      # after DEMO_BASELINE
../tools/measure/mem.sh <MAIN_PID> 30     # 20 s after DEMO_READY
```

Stop the demo and the fake EVE by the process group of the shell job you started (`kill -- -<pgid>`), never by name. The demo itself
needs no `FAKE_EVE_IDS`; the fake windows only need the class so that cynod lists them as clients.

`tools/measure/budget.sh <MAIN_PID>` does both samples itself: it follows the demo's lines in its stdout file (`/proc/<pid>/fd/1`,
so the demo must write to a file), prints `BUDGET start_mb=<n> pss_mb=<n> cpu_pct=<n>` and exits 1 over 220 MB, 350 MB or 35 % (`budget.sh <pid> badges`, used only by `budget-badges`: 430 MB, 410 MB, 35 %), 2 when
it cannot measure (the demo failed, no `DEMO_READY` within 60 s, the process gone). `test.sh`'s `budget` step (real desktop only; it
skips under `--headless`, and while another EVE client is open) runs this recipe with its own fake EVE of ten pilots and needs
`DEMO_READY overlays=10 slots=10`. With the NVIDIA userspace driver in the tree, only a mapped `libnvidia-glcore.so*` counts (`libGLX_nvidia` or `libEGL_nvidia` alone give nothing), and then each limit gets its own allowance (default start 220 to 252 and PSS 350 to 411; badges start 430 to 491 and PSS 410 to 469, as in `tools/measure/budget.sh`) and `budget.sh` prints an `INFO budget: NVIDIA driver mapped` line. Measured 2026-11-19 on one PC (RTX 4080 vs its AMD iGPU through Mesa), the driver costs up to 56 MB (budget start 242 vs 214-222, pss 382-383 vs 326-332; badges start 474 vs 417-418, pss 446-449 vs 394-395); Mesa machines keep the strict limits.

### Distribution facts (overview)

One place for what the 2026-10-26 distribution work settled; each fact is owned by the section named in its line and is not repeated here beyond a number.

- **Trust.** `host/src/minisign.ts` verifies minisign in TypeScript: only prehashed `ED` signatures (a legacy `Ed` one is
  `legacy_algorithm`), and the global signature over `signature || trusted comment` too. `host/src/blake2b.ts` is the BLAKE2b-512 it needs:
  Electron 44.8.0's BoringSSL answers `Digest method not supported` to `createHash('blake2b512')` (measured 2026-10-21), so
  `selftest-minisign` cross-checks against system Node and `--test=updater` (`UP-electron-verify`) proves the Electron path.
  `trustkeys.ts` pins keys per purpose (release, index; a primary and a standby each); a test build trusts only the test keys, which
  `write-buildinfo.mjs test` writes into `dist/buildinfo.js` (the product's is empty; `PK-no-test-keys`). No key means "unconfigured",
  never "skip verification". `fetchbounded.ts` is the only update network path: Node `https` in main, HTTPS only, no query string,
  cookie or credential, `User-Agent: EVE-Cyno/<version>`, at most 3 redirects (HTTPS and the same origin only), a byte cap and a time
  limit over the whole call, `rejectUnauthorized` always on. Consequence: a system proxy is not used for update checks. The chain
  from manifest to install is in "App updater".
- **Updater and packages.** "App updater", "Packaging", "Packaged hardening". The product pins its four keys since 2026-10-23 and asks
  `MANIFEST_URL` 60 s after start; until the first release is uploaded that is a 404 (`error: unavailable`, one `UPDATER` line).
- **ESI disk tier.** "Persistent ESI cache". Default cap 256 MiB (decided; a quarter per partition; `CYNOD_ESI_CACHE_MB`), replacing
  the earlier plan of "about 64 MB". The log line is `esi-cache entries=<n> bytes=<n> partitions=<n>`. The default stays; the planned measurement was dropped on 2026-11-03, so no measurement is pending.
- **Process model numbers (Linux).**
  - Real desktop, `budget` step, 10 fake clients, 10 overlays, 10 live slots, process per site on, 2026-10-23 at `4086474` (before the
    egress proxy moved out of main): `BUDGET start_mb=165 pss_mb=277 cpu_pct=23.3` against the limits 220 / 350 / 35, PASS.
    The egress utility process adds 25 to 31 MB PSS (headless, 2026-10-26); the budget has not been rerun with it.
  - `process-model` (headless, 2026-10-23): 7 renderers for 5 plugins, a main window with a toast and 2 slot views; 11 without the switch.
  - Windows, manual check (2026-10-28), the packaged test exe's `--test=multiclient-demo` on 10 real EVE clients, 10 overlays and 10 live
    slots, process per site on: private working set 193 MB at start (an upper bound: the sample overlapped the opening), 218 MB 20 s after
    ready, 8 processes, CPU 0.6 % of one core over 30 s (`tools/measure/mem.ps1`; private working set is not PSS, so the numbers are close
    to the Linux ones, not equal). **Decision (2026-10-28):** the Windows budget is the Linux one, 220 MB at start, 350 MB 20 s after
    ready, 35 % CPU, as a reference only: there is no `budget` step in `test.ps1` (it needs real clients, since the fake EVE and xdotool
    are Linux only) and a budget is a test gate, not a limit in the running app: over it nothing is cut or warned, a test run would only
    report it. Open if a Windows gate is ever wanted.
- **Fuses and sandbox.** "Packaged hardening". Asar integrity is not enforced by Electron 44.8.0 on Linux (measured 2026-10-22); the
  Windows step `win-asar-integrity` is a manual run.
- **Logs.** "Local log file": `<userData>/logs/eve-cyno.log`, 3 files of at most 2 MiB, never uploaded, no names, ids, tokens or the
  home directory.
- **Test builds.** A test build keeps its own profile (`eve-cyno-desktop-test`) and keychain service (`eve-cyno-desktop-test`), a
  `--test=` run a throwaway profile and `eve-cyno-desktop-test-run` ("Where each build keeps its data"). The test switches (the
  `--test=` modes, the egress layer override and sensor exclusion, the test keys) stay out of product builds and stay in packaged test
  builds (an amendment to the spec). `egressTestSwitches(testBuild, testMode)` in `paths.ts` decides; `PA-egress-switches` covers it.
- **Known limits and open notes.**
  - A quit that does not go through `quitApp` does not wait for the sidecar on Windows ("App updater", Quit on Windows).
  - Under heavy load (40 busy loops, one stress run) the app once hung at start with no `cynod` line and no plugin start (300 s
    timeout); not investigated. The 10 s egress `START_MS` can refuse a start under the same load (`egress setup failed`); it is a
    constant, not a setting.
  - Host pages share one renderer and every slot view another (accepted).
  - A failed narrowing forget (fewer characters, not none) is lost when the app quits before cynod answers; `esi.keepPartitions`
    covers uninstalls only.
- **Checked by hand on Windows, 2026-10-27:** `test.ps1 -Packaged` (`win-fuses`, `win-asar-integrity`, `win-egress`, `win-stack-margin`,
  `win-updater-verify`) was green, and both NSIS installers (the test installer: per-user install, no UAC prompt, silent update; the
  product installer: per-user install, the data box, the Credential Manager purge) passed.
- **Not run on Windows yet (needs a manual run).** The updater's `.part` retry under an antivirus scanner, the egress utility process by hand (Task Manager kill and restart, an antivirus cold start), packaged thumbnails (`mode=input` page, pointer
  events through a slot), the DWM clamp path with a real client, and the numpad chord with EVE focused.
  Done on Windows: `test.ps1` without a GUI at `e3e6ed5` (63 pass, 0 fail, 1 skip), `test.ps1 -Gui` at `4086474` (every GUI mode
  passed; two test-environment fails went to the later test fixes), the manual check on Windows OK (2026-10-23). A slot larger than its window cannot be reached with a real client (EVE's minimum
  client size is far above any slot); the clamp is covered by `TG` unit checks and `MC-clamp`.

### One cynod per data directory (instance lock)

- `cynod serve` holds an OS file lock on `<cynod data dir>/cynod.lock` from start until it returns: `flock` (LOCK_EX|LOCK_NB) on Linux and macOS,
  `LockFileEx` (exclusive, fail immediately) on Windows (`cynod/internal/instlock`). The kernel drops the lock when the process ends, however it ends
  (SIGKILL, crash, power loss), so the leftover `cynod.lock` file never blocks a start. The file is empty, mode 0600, and is never deleted; the
  uninstaller may leave it. A grandchild process does not keep the lock: Go opens files close-on-exec (`O_CLOEXEC`), so the descriptor is not passed on.
- Why: two cynod processes on one profile both open the ESI disk cache (its start sweep deletes the other's in-flight temp files) and the vault
  files, which assume one writer.
- A start waits up to 6 s (`instanceLockWait`) for a previous instance to let go (a restart races the old process's shutdown: up to 4.5 s, `rpc.HandlerGrace` 1.5 s plus `rotationDrain` 3 s). Still held: `serve` exits 75 with the stderr line `CYNOD_LOCKED another cynod is using this data directory` (no path). The host
  (`CYNOD_EXIT_LOCKED` in `host/src/cynod.ts`) does not restart on 75, emits `cynod.gave_up` with `'locked'` and posts `LOCKED_NOTICE`.
- While `serve` waits for the lock it does not read stdin: on Windows a quit during the wait is killed after `STOP_GRACE_MS` (5 s); `esi.forget` and
  `esi.keepPartitions` (5 s calls) can time out during a contested start and are re-sent by design.
- A lock that cannot be opened (data directory not creatable, a filesystem without locks) logs `instance lock unavailable` with the cause and serve
  continues unlocked, as the other disk features do.
- `cynod sso ...` takes the lock without waiting and refuses while the app's `serve` runs. `vault purge` (the uninstaller), `engine`, `logs` and
  `windows` take none.
- Filesystem caveats: on NFS, CIFS or SMB, `flock` semantics depend on the mount (a lock may be local to the client or ignored). A profile on a
  network share used by two machines at once is out of scope; the data directory is a local profile folder.

### Persistent ESI cache: forget and keep

- cynod keeps ESI answers on disk under `<cynod data dir>/esi-cache/v1/` (public answers only; one partition per plugin, `plugin:<id>`; at most `CYNOD_ESI_CACHE_MB`, default 256 MiB, a quarter per partition). A disk hit is served only after the broker's grant,
  scope and token steps. cynod closes the cache when `serve` returns (`defer` in `serveWith`), whatever ended it.
- **Public answers only (widened 2026-11-10).** No authenticated answer reaches the disk. Every answer cached under a
  scope (`character:<id>`, a corporation) stays in the esi client's memory tier, in every partition: skills, implants, assets, wallet, location, orders,
  contracts, fittings and the rest. The rule is on the scope, not on a path list (`esicache.MemoryOnly`; `Save` refuses when the entry's scope or the scope
  field of its key is not empty), so a route added later is covered. Conditional requests still work: the memory entry keeps the ETag. `Open` deletes every
  stored entry with a non-public scope that an earlier build wrote and logs counts only (`esi-cache purged=<n> purge_failed=<n>`). Only public answers
  (empty scope) are stored and survive a restart. `ForgetPartition` and `Keep` still delete the public answers of a removed plugin. `ForgetScope` and
  `ForgetScopePrefix` find nothing on disk in a running process (nothing scoped is indexed once `Open` has purged); they are kept as defense in depth, and the
  broker's `ForgetCharacter` and `ForgetPluginCharacters` still call them. A file the purge could not delete is outside the index: cynod keeps its path and
  retries at the next forget and at close, and a partition directory it could not list counts as `purge_failed`.
- **Trade-off.** Scoped answers do not survive a restart, so after a start every scoped route is fetched again before its `Expires` (assets: 3600 s). A start
  uses more ESI calls and error budget than the old disk tier did.
- **Two cynods on one data directory.** The host takes Electron's single-instance lock on the profile (`requestSingleInstanceLock`, `host/src/main.ts`; the
  lock lives in the userData that holds cynod's data dir, `host/src/paths.ts`), so two hosts cannot share a profile. cynod itself takes no lock: a cynod started by
  hand on the same data directory with a build from before this fix could write scoped files after the purge. The next `Open` deletes them.
- What is forgotten, and who asks: `vault.remove` forgets the character in every partition (cynod itself). The host (`host/src/esiforget.ts`) sends
  `esi.forget {pluginId}` (the whole partition) from uninstall step 2, and `esi.forget` from a grant change that takes characters away
  (`GrantStore.onChange` hears the record before and after): a Characters revoke, an update to none, or a plugin that saw every character and
  now sees fewer sends `{pluginId, mode: "characters"}` (every `character:*` scope of the partition goes, `Disk.ForgetScopePrefix`; the public
  answers, scope `""`, hold no character data and stay); a selection that loses characters forgets only those (`characterIds`). cynod refuses
  any other `mode`, and `mode` together with `characterIds`. After the first registry scan (`RegistryDeps.onFirstScan`, wired in `PluginHost`
  through `wireEsiCache`) the host sends `esi.keepPartitions` with the registered plugin ids, so a plugin uninstalled while cynod was down, a
  pending uninstall and a plugin that no longer loads lose their cached answers at the next start; the host's own `plugin:eve-cyno.host.*`
  partitions always stay. In the same step it sends `esi.forget {pluginId, mode: "characters"}` for every registered plugin whose grant has no
  characters (no record counts as none), so a revoke or an update to none whose forget failed before the last quit is caught, while a
  public-only plugin keeps its public answers across starts.
- Every id and mode comes from the registry or the grant store, never from a plugin's message. Every call is best effort: a failure logs
  `ESI_FORGET_FAILED <code>` or `ESI_KEEP_FAILED <code>` (no id) and never fails the uninstall, the revoke or the start. The host gives both
  methods 5 s (`CALL_LIMITS`); no answer counts as a failure.
- Retry: a failed grant-change forget is kept in memory (`EsiForgets`) and sent again at every `cynod.started` (a sidecar restart) until it
  succeeds. Failures of one plugin merge (characters add up; `characters` covers them; the whole partition covers everything; past 64
  characters every character); at most 256 plugins are kept, the oldest dropped with `ESI_FORGET_RETRY_DROPPED`. A forget that succeeds by
  any path (a later grant change, the start sweep, the uninstall's forget, which goes through `EsiForgets.send`) clears the kept entry of its
  plugin as far as it covers it (a whole partition stays kept after a `characters` or a list forget; an entry kept after the forget was sent
  stays). The list is not written to disk: a failed narrowing (fewer characters, not none) is lost when the app quits before cynod answers it
  (the first-scan sweep covers only plugins without characters). A failed uninstall forget is not kept: `esi.keepPartitions` at the next start
  catches it.
- Readiness: cynod writes no ready line, and `cynod.started` fires at the process spawn, before cynod reads its stdin (it opens and indexes the
  cache first). A forget that times out (a slow start, a slow disk) is therefore sent again after 10 s, at most 3 delayed rounds in a row
  (`RETRY_LATER`; a success or a cynod start resets the count, and a start replaces a waiting round). `sidecar_down` waits for the next start.
- Windows: a busy `grants.json` at start gives a read-only empty store. A narrowed first write then has no earlier record to compare and
  forgets nothing (noted, not fixed), and the first-scan sweep counts every registered plugin as having no characters, so it drops every
  registered plugin's character answers (`mode: "characters"`; public answers stay). That is the safe direction: only cached answers go, and
  they are fetched again on the next call.
- `esi.keepPartitions` after a transient failure (a plugin that failed to load, an unreadable plugins directory) drops the partitions of the
  plugins it did not see. Only cached ESI answers go; they are fetched again on the next call.
- cynod side: a Save whose file lands after a forget is removed again, also when the cache was closed meanwhile (`disk.go` `write` checks the
  generation before the closed state, and a closed root is reopened for the delete), so the next Open cannot index a forgotten answer.
- Tests: `selftest-uninstall` (UN-esi-forget, UN-esi-forget-best-effort, KP-keep-after-scan), `selftest-grants` (GR-revoke-characters-forgets-esi,
  GR-selected-lost-forgets-esi, GR-all-to-selected-forgets-esi, GR-update-to-none-forgets-esi, GR-forget-retry-on-restart,
  GR-forget-retry-characters, GR-forget-retry-bounded, GR-first-scan-sweep, GR-sweep-keeps-public, GR-forget-covered, GR-forget-retry-later),
  `selftest-cynod` (per-method call limits); cynod side `cynod/internal/esicache` (TestDisk_StaleWriteAfterCloseRemoved,
  TestDisk_ForgetScopePrefix among others), `internal/broker` (ForgetPluginCharacters), `cmd/cynod` (esi.forget with its modes,
  esi.keepPartitions, vault.remove); in
  the e2e-esi restart phase the plugin is registered, so its partition is kept and E2E-cache-fresh still reads a disk hit (the public `/status/` entry; the character's location answer is memory-only, E2E-cache-scoped-refetch).

### Local log file

- `<userData>/logs/eve-cyno.log` (Linux: `~/.config/eve-cyno-desktop/electron/logs/`; Windows: `%APPDATA%\eve-cyno-desktop\electron\logs\`) holds every `console.*` line of the main process and every
  `cynod` stderr line (prefixed `cynod: `), in product and test builds. Each line starts with an ISO-8601 UTC time.
- It rotates when a write would push it past 2 MiB: `.1` becomes `.2` (the old `.2` is dropped), the live file becomes `.1`, a fresh file starts.
  Three files are kept, so the cost is up to 6 MiB on disk (a single line longer than the cap still goes in whole).
- It is never uploaded. A write failure (disk full, read-only or deleted directory) is silent and the next line tries again.
- Lines carry no character names, ids, owner hashes or tokens (the rule for every log). `LogFile` also replaces the home directory with `~` (plain, forward-slash and doubled-backslash forms, and the percent-encoded form a `file:` URL holds, as in an ES module's frame `file:///C:/Users/Pilot%20One/...`; case-insensitive on Windows; a trailing separator in `HOME` is dropped first, so `/home/alpha beta/` still scrubs `cwd /home/alpha beta failed`; a filesystem root is never scrubbed) as a safety net. On Windows the home's 8.3 short form counts as the home too: for each of `os.tmpdir()`, `TEMP` and `TMP` (which often hold `C:\Users\ALPHAB~1\AppData\Local\Temp`), the first as many path components as the home has become an alias when they differ from the home but `fs.realpathSync.native` resolves them to it (`windowsHomeAliases`; the `homeAliases` option of `LogFile` is the test seam). The home goes first, before every other pass of a line (a pass that cuts a path at a space would leave the rest of the user name), and the terminal copy of a warning is the file's text, home scrubbed too; a location under the home stays readable as `~\...`, `~/...`, `file:///~/...` (Windows) or `file://~/...` (POSIX). While `teeConsole` runs, its `LogFile`'s scrubber is the default of every caller that passes none (`safeError`, `scrubRefusal`, `scrubProcessOutput`, the egress process's `wireEgressProc`), so they scrub the same home as the file. Further, the spawn-error line logs the error code only, the vault-unavailable line (cynod) logs the error code and a path-free cause, and the FATAL line logs name, code, message and stack with the home directory scrubbed. In every Node process warning (`(node:<pid>) <type>: ...`, also `[<code>] ` deprecations, `UnhandledPromiseRejectionWarning` with its stack, and a helper process's warning behind its `[egress] ` tag), in the file and in the terminal copy, a URL keeps at most its scheme, and only a real one (http, https, file, data, blob, about, chrome, devtools, ws, wss, ftp, lower-cased; any other scheme-shaped word, such as a plugin's `pilot:`, `1pilot:` or `évé:`, goes whole); a quoted URL goes up to its closing quote, spaces included, and to the end of the line when the line holds no closing quote (an unclosed quote, a line cut at 4 KiB); when that quote is followed by anything but whitespace, punctuation or the end of the line, it was a quote inside the URL (`'.../Pilot O'Neil.html'`) and the rest of the line goes with it; a closing bracket or punctuation after a URL stays. A network target goes too: IPv4 addresses (four octets of at most 255; after a word such as `version`, `Electron` or `node` only a bare dotted quad of single digits stays, `version 1.2.3.4`, while `release 10.0.0.5` and any address with a port, `Electron 10.0.0.5:8443`, go) and IPv6 addresses (compressed or full, bracketed, with a zone or a port), with or without a port; `host:port`, also with non-ASCII labels; the token after a network errno code (`connect ECONNREFUSED <redacted>`, `getaddrinfo ENOTFOUND <redacted>`, also after a tab or several spaces; only real codes such as `ECONN*`, `ENOTFOUND`, `ETIMEDOUT`, `EAI_*`, so `EVENT` stays); and a dotted name after `host`, `Host:`, `hostname:` or `CN:` (`connect to host <redacted>`, TLS's `Host: <redacted> is not in the cert's altnames: <redacted>`); and the value of a dump property that names a target or a part of a URL (`host`, `hostname`, `address`, `ip`, `port`, `servername`, `path`, `dest`, `localAddress`, `localPort`, `remoteAddress`, `remotePort`, `href`, `origin`, `pathname`, `search`, `hash`, `username`, `password`, `url`, `target`, `CN`, `subjectaltname`; case-sensitive, also inline and as JSON, never after a name character, `.`, `:` or a slash, so `node:path:12:3` and `x.host:` stay): `hostname: '<redacted>',`, `port: <redacted>`, `"host":"<redacted>"`, the quotes kept. Limits: a host name without a dot or a port in any other phrasing stays, and so does a frame's function name made only of name characters, dots and spaces (`at secret.example (/app/x.js:1:2)`). Frame lines (`    at ...`) are read as V8 writes them (`at <name> (<location>)`, `at <location>`, `async `, an eval origin `eval at <name> (<origin>), <position>` nested up to four deep; the ` {` Node writes after the last frame of an error with properties of its own stays, and that frame is read as any other: `at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1637:16) {`) and keep only code locations: an absolute path (`/app/dist/main.js:1:2`, `C:\...\app.asar\dist\main.js:1:2`; never `//host` or `\\host`) with line and column, or without spaces; `node:<module>` (lower-case module ids); a `file:///` URL with line and column (an ES module); a relative script name with line and column (`main.js:3:4`, `evalmachine.<anonymous>:1:2`); a WebAssembly frame (`wasm://wasm/<hash>:wasm-function[N]:0x<offset>`); `<anonymous>`, `native`, `unknown location`, `index N`. Any other location becomes `<redacted>`, also with line and column (`secret.example:1:2`, `//secret.example/x.js:1:2`, `\\secret-host\share\x.js:1:2`, `pilot:Pilot_One:1:2`; `file://host/...` keeps only `file://`), and a function name with a colon, a parenthesis, a slash, a hyphen or a quote goes too (`at <redacted> (/app/x.js:1:2)`). Before any pass the terminal control sequences go: a CSI (colours; `ESC [` and the 8-bit CSI), an OSC or other string sequence with its text up to BEL or ST (unterminated: up to the next ESC or the end of the line), every other ESC sequence, a lone `\r`, and every other C0 and C1 control and DEL; tab, `\n`, `\r\n` and a trailing `\r` stay. A child with `FORCE_COLOR` in its environment colours an uncaught exception's dump even on a pipe, and `  hostname: \x1b[32m'secrethost'\x1b[39m,` left the value after `<redacted>[32m` (the bare-token rule stopped at the `[`). Each pass runs once over the whole text and reads only the whole lines within the first 64 KiB of the warning: the rest becomes one `<truncated>` (a first line longer than that leaves `(node:<pid>) <truncated>`), so any warning takes well under 500 ms. The scrub fails closed: when a pass throws anyway (before the cap, a regular expression overflowed V8's backtrack stack on about 4 million characters and the warning reached the file and the terminal raw), the line becomes `(node:<pid>) <redacted>`. A `console.*` call whose arguments cannot be formatted (an `inspect` hook that throws) leaves `<console line dropped: it could not be formatted or scrubbed>` in the file and the terminal, never its raw arguments. Node prints a process warning through `console.error` but reads `console.error` once, at the first warning it prints, and keeps that function, so one warning printed before `teeConsole` (by Electron's startup or a dev preload; a warning raised while `main.ts` loads is printed a tick later, after the tee) would send every later warning around the tee: raw to the terminal, never to the file (seen in Electron 44 main). `teeConsole` therefore replaces Node's printer (the `warning` listener named `onWarning`) with its own, which writes the same text (it honors `--disable-warning` from the command line and `NODE_OPTIONS`, `--no-deprecation`, `--trace-warnings` and `--trace-deprecation`, and adds Node's `--trace-warnings` hint once; after a warning Node printed itself the hint can show twice) through `console.error` as it is at each warning, and its restore puts Node's printer back. Node's printer stays with `--redirect-warnings` on the command line; `--no-warnings` leaves no printer. `--disable-warning` is read from `process.execArgv` and `NODE_OPTIONS`, `--redirect-warnings` from `process.execArgv` only, and in Electron's main Node's flags arrive only through `NODE_OPTIONS` (measured, Electron 44: `electron --disable-warning=X` does not reach Node, `NODE_OPTIONS=--disable-warning=X` does), so a `--redirect-warnings` there is not seen and the warnings go through the tee, scrubbed, instead of to that file; a warning whose fields throw prints `(node:<pid>) <redacted>`. Every line the egress process writes to its stdout or stderr reaches main one line at a time and is scrubbed on its own (`scrubProcessOutput`, behind the `[egress] ` tag), also the lines without the `(node:<pid>)` prefix: an uncaught exception's dump, its frames, an `AggregateError`'s `[errors]`, a `[cause]` and its properties get the same passes as a warning's text, within the first 64 KiB, and fail closed to `<redacted>`; only the `node:<module>:<line>` header of an exception thrown in Node's own code stays as it is. A line over 4 KiB is cut at its last space or tab before 4 KiB, ends in ` <truncated>`, and the rest of that line is dropped, so no token is split in two halves the scrub would miss; the line is scrubbed without that mark, which is put back, so a quoted URL the cut left without its closing quote goes up to the cut. The egress process starts with `NO_COLOR=1` and without `FORCE_COLOR` (`egressProcEnv`; any spelling on Windows), so it prints no colour codes; the scrub strips them anyway. (The plugin store process's `[store]` lines are forwarded the same way but not scrubbed yet; its environment, `storeProcEnv`, is built from scratch and never holds `FORCE_COLOR`.) Electron's `(node:<pid>) electron: Failed to load URL: <url> with error: <code>` (a frame that failed to load) keeps the same scheme rule for its URL (a spec with no kept scheme becomes `<redacted>`), also when it holds spaces; the error code stays when it is a single token at the end of the line, otherwise the rest of the line goes too. That first line is read with plain string searches only and is not cut; the lines after it get the 64 KiB cap. The egress process logs a proxy error as `EGRESS_PROXY_ERROR <class> <code> <syscall>` (`RangeError ERR_SOCKET_BAD_PORT`, `Error ECONNREFUSED connect`), never its message, which names the target a plugin chose; such a line, and only one with exactly that shape (a class name, an upper-case code, a lower-case syscall, or `non-error`), skips the scrub, so the errno rule does not take the syscall for a target (`ECONNREFUSED connect`, not `ECONNREFUSED <redacted>`); a forged one with anything more (`EGRESS_PROXY_ERROR Error connect ECONNREFUSED 10.0.0.5:8443`) is scrubbed. The file opens only once the single-instance lock is held; if a rotation keeps failing the live file stops growing at about twice the cap. The `no-names` step of `test.sh` scans
  `tmp/electron-user-data/logs/eve-cyno.log*` next to `tmp/test-logs`, and fails when `$HOME` appears in it. Code: `host/src/logfile.ts` and `host/src/egresshost.ts`, tests: `host/src/selftest-logfile.ts` and `host/src/selftest-egress.ts` (EGP-output-scrub).

### Packaged hardening

- **Fuses.** `host/scripts/after-pack.cjs` flips them with `@electron/fuses` (pinned devDependency) on the real Electron binary of every
  package, product and test, Linux and Windows, before the Linux launcher wrapper takes the binary's name (`<name>.bin`); electron-builder's
  own `electronFuses` is not used, it would find the wrapper. Off: `runAsNode`, `enableNodeOptionsEnvironmentVariable`,
  `enableNodeCliInspectArguments`, `grantFileProtocolExtraPrivileges`, `loadBrowserProcessSpecificV8Snapshot`. On: `onlyLoadAppFromAsar`,
  `enableEmbeddedAsarIntegrityValidation`. Every other fuse keeps Electron's default, `enableCookieEncryption` (off) on purpose: on Linux it
  would tie start-up to the keychain. `node host/scripts/read-fuses.mjs <binary> [--expect]` prints one `FUSE <name>=<state>` line per fuse;
  `--expect` also checks the values above against `scripts/fuse-config.cjs` and the stock binary of `node_modules`. Steps: `test.sh`
  `appimage-fuses` (the extracted test AppImage), `test.ps1 -Packaged` `win-fuses` (`release-test\win-unpacked`).
- With `runAsNode` off, `ELECTRON_RUN_AS_NODE` does nothing in a package and `child_process.fork()` throws there (use `utilityProcess.fork()`).
  Measured 2026-10-22 on a copy of the stock Electron 44.8.0 binary with only `runAsNode` flipped off: `fork()` throws synchronously with
  `child_process.fork() is not supported when the runAsNode fuse is disabled; use utilityProcess.fork() instead` (no `code`); the stock
  binary forks a Node child that answers over IPC. Only `selftest-minisign` sets `ELECTRON_RUN_AS_NODE`, on the stock `node_modules` binary.
- **Asar integrity on Linux: not enforced by Electron 44.8.0** (measured 2026-10-22). Copies of the extracted test AppImage with both fuses
  on and per-file integrity in the `app.asar` header: one hex digit of a file hash in the header flipped, or one letter in a comment of
  `dist/main.js` flipped; both start normally (`--test=ozone` prints `OZONE x11`, exit 0). Electron takes the expected header hash from
  `Info.plist` on macOS and from an exe resource on Windows (electron-builder writes it there before `afterPack`); Linux has no such place,
  and the per-file checks did not fire either (the flipped letter in `main.js` went unnoticed). So there is no Linux tamper step; the fuse is set anyway (one config for
  both platforms). Windows: `test.ps1 -Packaged` `win-asar-integrity` flips one hex digit of a file hash in the header of a copy of
  `win-unpacked` and expects a non-zero exit within 10 s and no window (a manual run).
- **What asar integrity covers: `resources/app.asar` only.** The expected SHA-256 of its header sits in the exe, and the header holds a
  hash per file packed inside `app.asar`. Nothing covers `resources/app.asar.unpacked` (koffi's native module, which electron-builder
  unpacks), `resources/cynod/cynod.exe` (the sidecar), `resources/icons`, `resources/app-resources/themes`, or the exe itself.
  `win-asar-integrity` changes one bit of the header: the low bit (XOR 1) of the first hex digit of the first `"hash":"` value in the
  header JSON (byte `16 + <index of "hash":"> + 8`; the file hash of the first file entry, so the JSON stays valid), which proves the
  header check only. Whether a changed byte in a file body inside `app.asar`, header untouched, is caught on Windows is not verified
  (on Linux it was not, above); the release checklist has it as a manual check.
- **Sandbox.** `app.enableSandbox()` runs before ready, so every renderer is sandboxed whatever its `webPreferences` say (a pop-out with
  `sandbox: false` still reports `process.sandboxed`; without the call it does not, measured with `ui-popout`). Test builds register a
  session preload on every session (`testmode-sandboxwatch.ts`, not in the product) that reports `process.sandboxed`; each mode's pass
  fails on a "no" or on a loaded page that never reported, and `test.sh` `sb-all-kinds` checks that the GUI group saw the main page, the
  overview, a pop-out, a toast, plugin views and the thumbnail slot. `process.sandboxed` is Electron's renderer mode: it cannot show
  Chromium's OS sandbox. electron-builder's AppImage launcher (`AppRun`) adds `--no-sandbox` when `unshare -Ur true` fails (no
  unprivileged user namespaces), which turns the OS sandbox off on such systems.
- **Debugging switches.** A packaged build given `--remote-debugging-port` (`=<n>` or a separate value) or `--remote-debugging-pipe` prints
  `REFUSED_DEBUG_SWITCH <switch>` and exits 1 before it creates its profile, takes the single-instance lock or starts anything, so a second
  launch with one never reaches the running instance. The running instance's `second-instance` handler ignores such an argv as well
  (`allowSecondInstance`), for a launcher that does not refuse itself: `quit-signals` (SIGTERM round) proves it with the unpackaged test
  build on the same throwaway profile (a dev run refuses nothing), whose `--remote-debugging-port=0` reaches the packaged instance and
  shows no window, while a control launch without the switch shows the main window. Fuses do not cover Chromium's switches. Steps:
  `test.sh` `appimage-debug-refused`, `quit-signals`.
- **Quit signals.** In a product run (no `--test=` mode) SIGTERM, SIGINT and SIGHUP go through the one quit path (`quitApp`: the sidecar
  stops, storage is flushed, exit 0) and log `quit on <signal>`. A step of that path that throws logs `QUIT_STEP_FAILED <step> <code>` (the
  error code only, never the message) and the rest still runs. No module the product ships, except `hardening.ts`, names a quit signal or
  listens on a computed `process` event (`selftest-hardening` QUIT-no-early-listener): one load-time listener would keep Electron's handler. They are registered once the app is ready: Electron 44 on Linux puts its
  own handlers (a graceful `app.quit()`) in place after `main.js`'s first run, so a `process.on` there never fires (measured). Before ready,
  and in every test mode, Electron's own handler stays (the clipboard mode needs its own signal handlers to restore the desktop clipboard).
  Windows has no SIGTERM for Node and SIGINT/SIGHUP only with a console; the registration does not fail there. Test builds print
  `PRODUCT_READY` once the product start resolved. Step: `test.sh` `quit-signals` starts the test AppImage hidden (throwaway profile,
  sidecar data dir and desktop-entry home, the testhooks secrets file, `DBUS_SESSION_BUS_ADDRESS` pointing nowhere so no tray icon reaches
  the desktop's panel, SIGINT reset to its default with `env --default-signal`: a background job of a non-interactive shell starts with it
  ignored; that flag needs coreutils 9.1 or later, and without it the SIGINT round is a visible `SKIP quit-signals-sigint`), sends each signal
  after `PRODUCT_READY` and expects exit 0 within 5 s, its `cynod` and its AppImage mount gone, and the signal's line in the log file.
- `extraResources` never copies an env file (`*.env`, `.env.*`, any case): every entry excludes them (`selftest-packaging` PK-no-env-file).

### Packaging

- **Icons.** `host/build/icon-src/` holds the brand SVGs (from the eve-cyno web repo, `web/brand/`; line 1 of each names its source and the
  sha256 of the byte-for-byte copy below it). `node host/scripts/build-icons.cjs` (`npm --prefix host run icons`) starts the host's
  Electron with `--ozone-platform=headless --ozone-override-screen-size=2048,1024` on a throwaway profile (removed once Electron has
  exited: Chromium writes it until then) and draws every size in one offscreen page (software, scale 1, sRGB), one capture, then crops:
  16-32 px from `favicon-small.svg` (the 64 px C gate cut, on a dark rounded tile the script draws; dark colour scheme forced), 48-512 px from `app-icon.svg` (the 512 px tile). Measured 2026-10-22: three runs give
  identical bytes; without the screen-size switch the headless screen is 1x1 and every capture is 1x1. Each PNG gets two tEXt chunks
  right after IHDR (`X-EVE-Cyno-Generated=true`, `X-EVE-Cyno-Source=<svg>`); `renderer/tray.png` is the 32 px file. `--check` compares
  with the committed files (`test.sh` `icons-current`; Linux only, the raster is this platform's). Linux packages take `build/icons`, Windows
  the 512 px PNG (electron-builder derives the `.ico`; not built here, no Wine). Both packages ship `build/icons/*.png` as `resources/icons`.
- **Desktop integration (AppImage).** An AppImage run copies all eight sizes to `$XDG_DATA_HOME/icons/hicolor/<n>x<n>/apps/<appId>.png`
  (only bytes that differ), then writes the entry. The product entry has `NoDisplay=false` and `Categories=Game;` (in the app menu under
  Games), the test entry `NoDisplay=true`. `--remove-desktop-integration` runs right after the start-up hardening and exits before any
  profile, lock, window or sidecar: it removes this build's entry and icons, but only the ones carrying the marker (the entry's own
  `X-EVE-Cyno-Generated=true` key line, the icon's tEXt chunk), never through a symbolic link (lstat, O_NOFOLLOW), and prints
  `DESKTOP_INTEGRATION_REMOVED <n>`. An icon written by a build before the 2026-10-26 distribution work (the plain 32 px favicon) carries no marker and stays until a
  newer start overwrites it. Steps: `selftest-desktopentry` (DE-*), `test.sh` `appimage-desktop-integration`.
- **NSIS.** `oneClick: false`, `perMachine: false`, `allowElevation: false`, `allowToChangeInstallationDirectory: true`, `createDesktopShortcut`/`createStartMenuShortcut: true`,
  `shortcutName: "${productName}"`, `runAfterFinish: true`, `include: build/installer.nsh`. The test package inherits them except its name,
  `include: null` (no data page: the page deletes the product's profile and keychain entries, which a test build never uses since it
  keeps its own (see "Where each build keeps its data"), so its uninstaller must never offer it; leaving `include` out would fall back to
  `build/installer.nsh`, electron-builder's default name) and `allowToChangeInstallationDirectory: false` (no directory page: the folder
  guard below lives in `installer.nsh`, so a test installer keeps the fixed per-user folder), and
  `installer.nsh` defines its macros only inside `!if "${APP_ID}" == "dev.evecyno.desktop"`.
  electron-builder 26.15.3 knows each option by that name (`app-builder-lib/scheme.json`, checked by PK-nsis). With `perMachine: false` the
  assisted installer shows its install-mode page; without admin rights "for all users" is disabled (`allowElevation: false`), so a user
  install needs no UAC prompt. `allowToChangeInstallationDirectory: true` (2026-11-20) adds the directory page after the install-mode
  page (`assistedInstaller.nsh` `MUI_PAGE_DIRECTORY`); the default stays the per-user folder `%LOCALAPPDATA%\Programs\<app folder>`
  (`multiUser.nsh` `setInstallModePerUser`), and the installer still runs at `RequestExecutionLevel user`, so a folder that needs admin rights
  (for example `C:\Program Files`) cannot be written and nothing elevates: the file copy fails five times (`extractAppPackage.nsh`) and the
  user sees electron-builder's "EVE-Cyno cannot be closed. Please close it manually and click Retry to continue." (`appCannotBeClosed`,
  `messages.yml`), which does not name the real cause. `instFilesPre` appends `\EVE-Cyno` only when the chosen path does not contain
  `EVE-Cyno` anywhere, in any case (`StrContains` with the case-blind `StrCmp`), so `D:\EVE-Cyno`, `D:\Tools\eve-cyno stuff` or a folder under
  `C:\Users\EVE-Cyno-fan\` is used as it is. An update runs the old uninstaller with `--updated`, which moves every file of the install
  folder to `$PLUGINSDIR\old-install` and deletes it (`atomicRMDir`, then `RMDir /r`), and a plain uninstall `RMDir /r`s it too. So the
  folder guard (`installer.nsh` `.onVerifyInstDir`, installer build only) works out the same final folder and refuses it (Next
  stays disabled; the page's top text says why) when it exists, holds anything (hidden files such as `desktop.ini` or `Thumbs.db`
  count), and is not an earlier EVE-Cyno install: neither `Uninstall EVE-Cyno.exe` nor both `EVE-Cyno.exe` and `resources\app.asar`
  are in it. The two-file form covers a partial install: electron-builder copies the uninstaller last (`include/installer.nsh`),
  so a first install cancelled at the `appCannotBeClosed` Retry/Cancel box, or an uninstall whose `RMDir /r` left a locked file, has
  none. A new folder, an empty one and an earlier, possibly partial, install's folder pass; the default per-user folder passes unless
  it holds other leftovers (for example a partial copy without the exe or `app.asar`), and then the user empties it or picks another. The
  guard writes nothing, so it cannot tell a folder the user may not write to (NSIS has no check that does not write). The chosen folder is written to `InstallLocation` (HKCU) and an update reads it back
  (`setInstallModePerUser`) and skips the directory page (`skipPageIfUpdated`), so updates (`/S --updated`) keep it. The uninstaller's data page (`installer.nsh`, macros electron-builder inserts into the uninstaller build
  only): "Also delete my EVE-Cyno data (characters, settings, plugins)", unchecked. Checked, and neither `${Silent}` nor `${isUpdated}`
  (an update or a reinstall runs the old uninstaller with `/S --updated`), it runs `resources\cynod\cynod.exe vault purge --service
  eve-cyno-desktop` with `CYNOD_DATA_DIR=<AppData>\eve-cyno-desktop\cynod` (60 s limit), then `RMDir /r` on
  `<AppData>\eve-cyno-desktop\electron` and, only when the purge exited 0, `...\cynod` (it holds the vault index, the one list of the
  sign-ins left in Credential Manager; on a refused credential, a bad index, a time-out or a missing sidecar it stays and a message box says
  that some sign-ins may still be in Credential Manager, with no path or id and no promise that a later uninstall can retry: the index itself
  may be what failed), then a plain `RMDir` on their parent (gone only when empty). It includes `LogicLib.nsh` and `nsDialogs.nsh` itself
  (guarded): nsDialogs otherwise arrives only with electron-builder's install-mode page. `<AppData>` is
  `$APPDATA` with `SetShellVarContext current`, the folder Electron's `app.getPath('appData')` and Go's `os.UserConfigDir()` name on
  Windows; it must be non-empty and absolute, else nothing is deleted. It runs in the uninstall section before the installed files go, after
  electron-builder's running-app check; no failure aborts the uninstall. Static check: `selftest-packaging` PK-nsis-delete-gated.
  Not tested here (no NSIS compile on this Linux machine: electron-builder builds the uninstaller by running it, which needs Wine on
  Linux). Checked by hand on Windows 2026-10-27 with the product installer.
- **`cynod vault purge [--service <name>]`.** Reads `characters.json` of the data dir (never writes it, never creates the dir) and deletes the
  keychain credential `character:<id>` of each listed character, once per id, ids above zero only, and the AI provider keys and the data key
  (`ai:<id>`, `producta:default`) that `secrets-index.json` lists, which also go when `characters.json` cannot be read; nothing else in the service.
  Prints `purged=<n>` (and `failed=<n>`, exit 1, when the keychain refused one); a missing dir or index is `purged=0`, exit 0; an index that
  cannot be read or parsed deletes no character credential and exits 1 with a path-free error. The service defaults to `CYNOD_KEYCHAIN_SERVICE`, else
  `eve-cyno-desktop`; a test build with `EVECYNO_TEST_SECRETS_FILE` uses that file, as `serve` does. Tests: `purge_test.go` (an in-memory
  keychain, the test service only).
- **Artifacts.** Product `EVE-Cyno-${version}-setup.exe` and `EVE-Cyno.AppImage`; test `EVE-Cyno-test.${ext}` for both (the test config
  overrides the inherited `nsis.artifactName`). PK-artifact-names.
- **Version.** `node scripts/set-version.mjs <x.y.z>`: strict `x.y.z` (no `v`, no leading zero, no pre-release), else exit 2 and no
  change; writes `host/package.json` and the lock's two root `version` fields, as `npm version` does. SV-semver.

### App updater

- **Code.** `host/src/updater/`: `manifest.ts` (constants, the strict schema-1 parser, the version order), `updater.ts` (the `Updater`
  state machine over injected deps, `RELAUNCH_SH`), `apply.ts` (install kind, staging names, `swapAppImage`, `runInstaller`), `wire.ts`
  (the build-kind config, the product start, `quitInstall`); `host/src/hostui/updates.ts` (the `updates.*` host calls of Settings >
  Updates). `main.ts` holds a few lines of wiring; `cynod.ts` gained `running` and a `cynod.exited` event; `wireFlushOnExit` tells the
  updater about `session-end` and `powerMonitor` `shutdown`; `downloadVerified` takes an `AbortSignal`.
- **Keys.** Since 2026-10-23 a product build pins the release keys `AFF5AB971948ED90` (primary) and `86D7AE88A951FED3`
  (standby) and the index keys (`PRODUCT_KEYS`, `host/src/keys/*.pub`): since 2026-11-20 `38CDA934D4E16F2B` (primary) and
  `7DE598B6FEDF1D45` (standby), which replaced the retired first pair `F5F7F2E299DF08D4` and `83D78A8AF6B45C0E`
  (`docs/release-checklist.md`, "The signing keys"). So it is no longer
  `unconfigured`: a product start (packaged, or a product `npm run build` started with Electron) asks `MANIFEST_URL` 60 s after
  start. Until the first release is uploaded that answers 404, which is `error: unavailable` and one `UPDATER` log line. A test
  build still pins only the test keys. Signing: `docs/release-checklist.md` ("The signing keys", step 4).
- **Order of trust.** Manifest and `.minisig` (64 KiB cap each, 30 s), minisign with the release purpose keys only (an index-key
  signature is `unknown_key`), the parser, then the trusted comment must equal `eve-cyno-desktop release stable <version>` of the parsed
  manifest. A signature that does not verify (an index-key one included) or a trusted comment that does not match is `verify_failed`;
  a verified manifest the parser refuses is `bad_manifest`, or `too_large` when a file it lists is over the file cap
  (`updater.ts` `verifiedWith`, the parser's coded error); a manifest or `.minisig` over 64 KiB is `too_large` at the fetch already. None
  of these shows a notice, and the next check retries. File URLs must be canonical and under
  `RELEASE_URL_PREFIX` (a test build: `<fake origin>/desktop/`); the local file name never comes from the URL.
- **Versions.** Older than `updates.json` `seen` (or the same version with an older `released`): `error: rollback`, no notice, and any
  staged file goes. This rule comes first: a mirror turned back to the running release after a newer one was seen reads
  `rollback`, never "Up to date". Otherwise `<=` the running version: `current`. Newer: recorded as `seen`.
- **Install kind.** `appimage` (an AppImage run), `nsis` (`Uninstall <productName>.exe` beside the exe), `dev` (Electron's own binary),
  else `portable`. Linux stages `<dir of $APPIMAGE>/.<basename>.update` (0755); Windows `<state>/updates/EVE-Cyno-<version>-setup.exe` (a test
  build puts its own product name, `EVE-Cyno Test`, in front); both through `.part`. At start: `.part` files and staged files of versions `<=` the running one go; a newer staged file is used only
  when a fresh verified manifest names the same version and SHA-256 and its bytes still hash to it. Once a file hashed right (or streamed in
  verified), its size and mtime are remembered: a recheck while ready reads it again only when they changed (the quit still re-hashes it).
  That in-session hash streams the file (`UpdaterFs.hashFile`, async: never a blocking read of up to 512 MiB on the main thread) and counts
  only when the size and mtime did not move while it ran; a `stop()` or "Update automatically" off that lands meanwhile wins.
  Windows names compare case-insensitively.
- **State folder.** `<state>` is `<userData>` for the product and `<userData>/test-updater` for a test build (`updaterStateDir`).
  A test build's `<userData>` is already its own profile (since 2026-10-22, "Where each build keeps its data"); the folder stays as a second
  guard, so a test-key-verified `seen`, `notified`, `installing` or `staged` never steers the product (nor the product's a test run).
- **"Check for updates" (`setCheck`).** `updates.json` `check`. Off: the check schedule is cancelled and a check in
  flight ends at once (the manifest fetch and the download are aborted, so their sockets close and a `.part` goes; the state goes back to
  `idle` with no error); nothing is asked until it is on again, neither by the schedule, Check now, Download now nor "Update automatically" switched on;
  a ready update stays ready and installs at quit. On (from off): one check at once, then the 6 h schedule. The switch holds for the run
  even when `updates.json` cannot be written. The plugin index checks and the plugin updates follow the same switch,
  and `setCheck` is its only writer: `market/wire.ts` `UpdateCheckSwitch` hears every `setCheck` through `Updater.onCheck` (until the
  first one of the run, and in a `--test=` mode, which has no updater, it reads `updates.json` read only: a file it cannot read is off).
  `wireUpdateCheck` (main.ts, once the updater exists) passes each change on at once: off ends the index check in flight
  (`MarketClient.checkChanged`: its requests aborted, nothing written, the 4 h schedule cancelled) and an automatic plugin or theme
  update download (`PluginUpdates.checkChanged`: aborted, nothing staged or added, the row available again); on runs one index check at
  once and arms its schedule again (also when the client started while off), and the plugin updates look again. The user's own Update,
  Install and the market's Check now are not stopped by the download abort; the market's Check now sends nothing while off.
- **Check now.** Two at once share one check. One that comes while a scheduled check runs waits for it, then one forced check runs
  (the scheduled check does not retry an `install_failed` version); every Check now meanwhile shares that one.
- **Download now (2026-10-28).** With "Update automatically" off a newer release is `available` (no
  download) and the page offers Download now. `Updater.downloadNow()` acts only in `available` with "Check for updates" on, not stopped
  and no check running; otherwise it changes nothing, sends nothing and answers the state. It runs one Check now (`cycle(true)`: the whole
  order of trust and the version rules again, the same requests a check sends, so the egress list is unchanged; an `install_failed`
  version is retried as Check now retries it) in which the release it was pressed for, `lastAvailable` (the updater's own, never a
  version the page names), takes the path `auto` takes: a verified staged file is reused, else `download` fetches, verifies (size,
  SHA-256) and stages it. There is no second verifier. A fresh manifest naming another release shows that one (`available`) and
  downloads nothing; a download that fails ends in the automatic path's error and stages nothing. Presses meanwhile share the run, and
  Check now, the schedule and "Update automatically" switched on join it (`cycle`), so there is never a second download.
  "Update automatically" switched off (from on) or "Check for updates" off end it as they end an automatic download; off when it already
  was off changes nothing. The staged file is `chosen` (in memory, this run only): it stays ready through later checks (rechecked, never
  fetched again unasked; a file that changed goes and the release is `available` again), and Restart now and the quit install it with
  auto off. A `chosen` file left by a session end or a crash is a plain staged file at the next start, which auto off drops at its
  first check (Download now again). Tests: `selftest-updater` `UP-dn-*`, `HU-updates-download-now*`; `--test=ui-updates`
  `UI-up-download-now-*` (a stand-in updater) and `UI-up-dn-real-*` (a real `Updater` against `test/fake-release/server.mjs`).
- **Notices.** One per version and slot (`updates.json` `notified`): `ready` ("EVE-Cyno <v> is ready", "It installs when you quit
  EVE-Cyno."), and `manual` for a release this copy does not install by itself. That slot has two texts: a `manual` state gets
  `UPDATE_MANUAL` ("Download it from Discord: <invite>"), a release `available` with "Update automatically" off gets `UPDATE_AVAILABLE`
  ("Download it in Settings > Updates."); a version gets one of the two, whichever came first (`hostnotices.ts`).
- **Settings > Updates.** `info()` gives the version, the install kind, `auto`, `check` and `latest` (= `seen`, the newest verified
  release; null before any). The host calls (`hostui/updates.ts`, main window only, else `not_permitted`): `updates.app` and
  `updates.checkNow` (answers when the check ended) give `{...info(), state, channel: 'stable'}`; `updates.setAuto {on}` and
  `updates.setCheck {on}` (a boolean, else `bad_params`); `updates.restartNow` (a user gesture, else `not_permitted`) gives
  `{restarting}`; `updates.downloadNow` (a user gesture, else `not_permitted`; it reads no field) answers the view when its run ended,
  or at once outside `available`. Event `updates.app.changed` (main window) on every change of that view. A start without an updater (every `--test=`
  mode) answers `unavailable`. The page's copy of the view type in `shared/hostui.d.ts` must equal the updater's (a type check stops
  the build otherwise).
- **Restart now.** `restartNow()` is true only when the install at quit will run: an update `ready` whose staged file is
  still the verified one (re-hashed only when its size or mtime moved; a changed file goes, state `error: hash_mismatch`), no session
  end, "Update automatically" on or the file staged by Download now in this run. The host call then runs `quitApp`, the tray's Quit. On Linux the install at quit, after the sidecar
  exited, spawns `/bin/sh -c RELAUNCH_SH sh <pid> <$APPIMAGE>` (detached, stdio ignored): it waits for this process to end (at most 10 s,
  0.1 s steps), so the new instance never loses the single-instance lock to the old one, then `exec`s the target, which is an argument
  and never part of the script. Its environment is this process's with the real `XDG_SESSION_TYPE` put back (`sessionEnv`; unset when the
  session had none), not the `x11` that `main.ts` reports for `desktopCapturer`; the link opener (`xdg-open`) gets the same. An install
  that does not happen after Restart now (the staged file changed, `updates.json` cannot be written, the swap failed) still starts the
  unchanged AppImage again, so the user gets the app back (a failed swap then shows `install_failed`); a session end starts nothing.
  Windows keeps the installer's `--force-run`. Known limit: a quit whose wait for the sidecar runs out installs and starts nothing.
- **Windows `.part`.** Its rename and its removal are retried on `EBUSY`, `EPERM` and `EACCES` (10 tries, the waits doubling from 50 ms up
  to 2 s, about 9 s in all: a virus scanner holding the fresh file), then the download is `disk` (`busyPolicy` in `fetchbounded.ts`).
- **Stop.** `stop()` aborts the manifest fetch and the download in flight (`signal` of `fetchBounded` and `downloadVerified`: the requests
  and sockets go at once); nothing changes the state after it. An unexpected throw in a check is `error: disk` with one
  `UPDATER cycle_failed <code>` line (after `stop()` only the line: the state stays).
- **Quit.** `quitInstall` (makeQuit's `exit`): with an update `ready`, it waits for `cynod.exited` (`CYNOD_EXIT_WAIT_MS`, 6 s at most on
  both systems: longer than `STOP_GRACE_MS`, so it never races the sidecar's own stop; else `UPDATER install_skipped cynod_running`), then `installOnQuit`: a session end, `auto: false` (unless Download now staged the file) or a re-hash mismatch skip it (the
  last deletes the file); `installing: <v>` is written; then the AppImage swap (`.<basename>.previous` made from the target by a hard link,
  or a copy where the filesystem has none, then one atomic rename of the staged file onto the target: whatever step a kill lands on, the
  path holds the old or the new file; the copy runs only when the filesystem has room for the AppImage plus 16 MiB, else
  `UPDATER install_failed space ENOSPC` and nothing moves) or the detached `[file, ['/S', '--updated'], {detached: true, stdio: 'ignore'}]`
  (`--force-run` after `restartNow`). Without a ready update the quit is unchanged (on Windows it still waits for the sidecar, below).
- **Quit on Windows.** `kill()` is `TerminateProcess` there, so `Cynod.stop()` closes cynod's stdin instead (serve returns on the EOF and
  drains a token rotation whose caller left, `vault.Drain`) and kills it only if it still runs `STOP_GRACE_MS` (5 s) later. A child of
  a Windows app ends with it, so `quitInstall` waits for the sidecar's exit, `CYNOD_STOP_WAIT_MS` (6 s) at most, with or without an
  update ready (the update wait was 5 s before a later fix and raced the kill). Every window hides when the wait starts, and a second
  start meanwhile is ignored (`second-instance` returns while `quitting`). Only the quit path (`quitApp`: the tray's Quit, a closed main
  window with "close to tray" off, a quit signal in a product run) waits. Any other `app.quit()`, one Electron or the OS starts (a
  test mode's `window-all-closed`, Electron's own signal handler, which a test mode keeps), reaches only the `before-quit` handler
  (`main.ts`), which starts `cynod.stop()` without waiting for it: on Windows the app can end first and take cynod with it, cutting a
  rotation it would have drained (that character may then need a new sign-in). Known limit, not fixed in the 2026-10-26 distribution work.
- **Next start.** `installing` above the running version: `error: install_failed`, and auto mode does not download that version again
  (`checkNow` does); a `.previous` beside the AppImage goes at once (the install did not happen, so it is a copy of the running file,
  maybe cut short by a kill). Otherwise, 60 s with `cynod` up clears `installing` and deletes `.previous` (retried while cynod is down).
- **Logs.** One `UPDATER <phase> [<version>|<reason>]` line per phase change, plus `UPDATER install_skipped|install_failed|installed`
  with codes; never a path or a URL.
- **Tests.** `selftest-updater` (UP-*: the real fetch, download and fs against `test/fake-release/server.mjs`, faked timers, notices
  and spawn; every socket is checked to be 127.0.0.1; the plugin update work adds UP-set-check-*, UP-info-latest, UP-m1-rollback, UP-checknow-joins,
  UP-restart-now*, UP-relaunch-* and HU-updates-*: the relaunch runs the real `/bin/sh` against a stand-in process and a stand-in target
  whose path holds a space, a `$` and a backtick, and the give-up case takes 10 s) and `--test=updater` (UP-electron-verify in Electron's
  main process, whose BoringSSL has no BLAKE2b; UP-electron-restart-now: Restart now from the host call to the relaunch in Electron's
  main process; UP-e2e-appimage: a hidden product start of the test build updates a stand-in AppImage when SIGTERM quits it, about
  70 s). `test.sh` runs both; the GUI step needs a display (`scripts/headless.sh`).
- **Not tested on this Linux machine.** Checked by hand on Windows on 2026-10-27 against the fake release server (the NSIS kind
  detection on a real install, the silent per-user install with `/S --updated`, no UAC prompt). Not covered: the `.part` retry while an
  antivirus scanner holds it (unit-tested with an injected fs only) and the logoff skip. The check is repeated by hand with the first real release.

### Hotkeys: numpad chords and the portal session

- **Bare numpad chords.** `Num0`-`Num9` parse without a modifier (`chords.ts`); a letter or a top-row digit still needs one. The
  key is the keypad digit as NumLock-on sends it and nothing else: `VK_NUMPAD0`-`9` (0x60-0x69, never `VK_SEPARATOR` 0x6C or
  `VK_DECIMAL` 0x6E) with `MOD_NOREPEAT` alone for `RegisterHotKey`, keysyms `KP_0`-`KP_9` (0xffb0-0xffb9) for the X11 grab and
  `keys.down`, `KP_<n>` as the portal's `preferred_trigger` (`CTRL+KP_5` with a modifier). cynod's keymap holds every level of a
  keycode, so `keys.down` finds `KP_5` on keycode 84 whatever the NumLock state.
- **X11, measured 2026-10-23** (Xvfb + openbox, XKB evdev/us, Electron 44.8.0 `globalShortcut` registering `num5`, `num8`,
  `Shift+num5`, `Control+num5`; a scratch Go probe injected keycodes 84 (KP_Begin/KP_5) and 80 (KP_Up/KP_8) through XTEST into a
  focused window of its own). NumLock off: every registered chord took its key (the window got nothing) and none fired. NumLock on:
  all four fired. An unregistered keypad key (keycode 90, KP_0) reached the window in both states. So with Electron's grab a numpad
  chord made that keypad key do nothing in any X11 window while NumLock was off, EVE included.
- **cynod's keypad grab (decided 2026-10-23: "pass it through to the game").** On X11 a keypad chord fires only with NumLock on,
  and with NumLock off the key goes to the focused window, as on Windows. The host sends every live keypad chord to cynod
  (`hotkeys.keypadGrabs {grabs: [{id, keysym, ctrl, alt, shift}]}`, the whole set each call, an empty set releasing all; KP_0-KP_9
  only, at most 128) instead of Electron's grab; every other chord stays on Electron's. cynod grabs on a connection of its own
  (`x11.Grabber`), on the keypad keycode, only in the states that hold the NumLock modifier (read with `GetModifierMapping`), each
  with and without CapsLock (Lock) and ScrollLock (Mod5), the lock combinations Chromium's grab covers; a press is the event
  `hotkey.keypad {id}`, which goes through the X11 repeat gate (`keys.down`) like a grab callback. The path stays `x11`. A keypad
  digit is grabbed only on a key whose first keysym (group 1, level 1) is a keypad keysym (0xff80-0xffbd), the keypad itself: the Neo
  family (KP_0 on the space bar, KP_5 on `r`), cm(azerty) and am(eastern) carry KP_ keysyms on other keys at higher levels, and those
  are never grabbed (`KeypadKeycodes`). A grab another X client holds is `taken` (`other_app`), a missing key `no_key`, a
  keymap without a NumLock modifier `unsupported` (shown as `no_key` naming NumLock), anything else (an internal error, a failed
  call) `invalid`. Under `auto` a key cynod refused (`taken`, `unsupported`, `no_key`) goes to the portal (`KP_<n>`); a failed call or
  an internal error stays on the grab. A restarted sidecar gets the set again, and a grab connection that went away (its event loop
  ended) is replaced at the next set. Proved with the real handlers on
  the runner's Xvfb (`TestKeypadGrab_XTEST`, `test.sh` step `keypad-grab`, XTEST presses into a window of the test's own): NumLock
  off, `Num5` and `Control+Num5` reach the window and do not fire; NumLock on, each fires once and the window does not get the key;
  a key another client holds is `taken`; an empty set lets the key through again.
- **Windows (reasoned, no Windows run yet).** With NumLock off the keypad sends `VK_CLEAR`, `VK_UP` and so on, which a
  `RegisterHotKey(VK_NUMPAD<n>)` does not match: the chord does not fire and the key reaches the game. With NumLock on, Shift and a
  keypad digit make Windows send the NumLock-off key with Shift released, so `Shift+Num<n>` does not fire.
- **Portal spelling.** `KP_<n>`, modifiers `CTRL`, `ALT`, `SHIFT`, letters lower case: unchanged, the manual check on the test
  AppImage. A different spelling changes `portalTrigger` with its regression test.
- **Portal unbind.** cynod's `hotkeys.portalUnbind {}` ends the bound session (`Session.Close`; `true` also without one), and a
  bind still waiting for the system dialog when it comes closes its new session and answers `not_permitted`
  (`portal.Binder`). The host calls it from its bind loop, once, when no portal chord is left and a bind went out since the last
  unbind: the last portal chord released (`clear`, a register without it, the plugin's page gone: reload, crash, stop, disable,
  uninstall) or moved to the grab (`auto`, or the path setting). It never overtakes a bind still waiting. Log line
  `HOTKEY_UNBIND portal`. Before, the session stayed bound until cynod ended, and KDE kept taking those keys.

### Thumbnails: at most 1:1 at runtime, the client area, re-attach

- **The client area.** Every 1:1 rule compares a slot with its window's client area, which is all a thumbnail shows. cynod's
  `windows.snapshot` carries `cw`/`ch` beside the outer `w`/`h`: on Windows `GetClientRect` (DWM paints with `fSourceClientAreaOnly`;
  `GetWindowRect` holds the invisible resize frame and the caption), on X11 the client window's own geometry (`GetGeometry` on the listed
  id; `w`/`h` stay the frame's, `DecorGeometry`). They stay in the host: `toWindowInfo` builds a plugin's window field by field, and
  `bounds` is the outer rectangle as before. **Measured 2026-10-23** (Xvfb + openbox, fake EVE 640x400, `MC-client-size`): outer
  642x427, client 640x400, and the X11 capture's video is 640x400, the client. So on a decorating window manager the outer size let a
  slot magnify by 27 px (6.75 %) vertically; the earlier plan of "Linux `cw = w`" would have kept that. Borderless and fullscreen clients have no
  frame (`cw = w`). A minimized window on Windows has a 0x0 client area; the host ignores a size of 0 and keeps the last one. A listed
  window that is not minimized but has a 0x0 client area (hidden, cloaked) counts as one without a size everywhere: `attach`, `update`
  and `overlays.setBounds` do not refuse a slot for it (it is clamped once the window has a size), as the clamp ignores it.
- **At most 1:1 at runtime.** On every snapshot, and whenever the host places the overlay again, a slot larger than its window's
  client area in physical pixels is drawn at `drawRect` (`thumbgeom.ts`): each dimension at most the window's, centred, offsets floored;
  the whole window, never cropped. Windows: the DWM `rcDestination`; Linux: the video's box inside the slot page (`setDraw`, CSS px,
  size floored so it never exceeds 1:1 after Chromium's pixel snapping). The input view stays the whole slot. The plugin hears
  `thumbnail.state` `live` with `clamped: {width, height}` (DIP) once per change, and `live` without it when the window is large
  enough again; a slot that is not live gets it with its next `live`. A host move of the overlay to a display with a larger scale
  (`overlayResized`, also a DPI change in place) now clamps the same way instead of detaching the slot with `unavailable` (the earlier rule), so a clamped slot survives the display events that follow a resume; a slot that no longer fits inside its overlay is still
  detached. The plugin's own `attach`, `update` and `overlays.setBounds` stay refused when a slot would be larger than its window,
  also while it is clamped. `MC-clamp` proves it on X11 (a fake client resized below its slot, and back).
- **Re-attach after resume.** `powerMonitor` `resume` and `screen` `display-metrics-changed` (after the overlays moved) call
  `ThumbnailManager.reattachAll` through `reattachTrigger`: one re-attach per burst, 500 ms after its last event (a resume brings
  display events too; reason `resume` when the burst held one), and none for a change of the work area alone (a panel shown or hidden).
  Every live slot whose surface is a DWM thumbnail gets a new surface (a new input view and
  `DwmRegisterThumbnail`) at the same window, rectangle, opacity, fps and clamp; the slot stays `live`, so the plugin hears nothing
  unless that fails (`unavailable`). Capture slots (Linux), slots that are not live and hidden overlays' starts are left alone; log line
  `THUMBNAILS reattach <reason> slots=<n> failed=<n>`, written after the new surfaces started, so a registration that fails in that
  start counts as failed. Checked by hand on Windows 2026-10-28 (display change and sleep, 10 real clients, `failed=0`).
- **`unavailable` recovers.** A capture track that ends (its source went away) reports `unavailable`; `update({ slotId, windowId })`
  with the same window starts a new surface. The multiclient fixture does that 2 s after `unavailable`; `MC-unavailable-recovers` ends
  the track through the test-build hook `thumbTestEndTrack` and sees `live` again about 2.1 s later.

### Process per site

- **On in every build.** `hardenStartup` (`host/src/hardening.ts`), which `main.ts` runs at top level before anything else, appends
  Chromium's `process-per-site` switch after `app.enableSandbox()`, packaged or not, product or test; the dev switch of the platform capabilities work
  (`EVECYNO_DEV_PROCESS_PER_SITE`) is gone. `selftest-hardening` (`PPS-*`, `HARD-startup`) checks it. Probes 2026-10-23 (Electron 44.8.0,
  Xvfb): Chromium reads the switch at each navigation (appended after ready, it acted the same), so "before ready" is this code's rule, not
  Chromium's; and it does not copy the switch onto a renderer's command line. A zygote child's `/proc/<pid>/cmdline` is one
  space-joined string (setproctitle), not NUL-separated arguments.
- **What a site is.** Chromium keys a site by scheme and registrable domain (eTLD+1), for a custom standard scheme too:
  `eve-plugin://alpha.example.com` and `eve-plugin://beta.example.com` are one site and share a renderer when they share a partition
  (`process-model` prints that control on every run), while `dev.evecyno.test.ui` and `dev.evecyno.test.ui2` (no public suffix) are two.
  Two plugins are apart because each has its own partition (`persist:plugin-<id>`), and Chromium never puts two partitions (browser
  contexts) in one renderer. A change that made plugins share a partition would let ids of one registrable domain share a renderer;
  `PM-plugins-apart` uses such a pair.
- **What shares a renderer now.** One plugin's main view and all its overlay pages; every host page (`eve-host://app` in the default
  session: the main window, pop-outs, the overview, toasts); every thumbnail slot view (`eve-host://thumbs` in the `thumbs` partition, all plugins). Measured
  (`process-model`, headless, fake EVE, 2026-10-23): 7 renderers for 5 plugins (one of them with 2 overlays), the main window with a toast,
  and 2 slot views; without the switch the same run had 11.
- **Crashes.** A renderer crash reaches every page in it. An overlay page's crash is its plugin's: the main page restarts and every overlay
  closes with no event (`MC-overlay-crash`; plugin-api README). A host page's crash reloads every host page at once and closes the toasts:
  each window's crash gate counts it, so the fourth within a minute gives up every host window together (the pop-out closes, the main
  window is destroyed and the tray opens a fresh one; `ui-prompt` `UI-gave-up-popout-takes-main`). A slot view's crash makes every slot
  report `unavailable`, which the plugins retry. Accepted cost: weaker per-frame isolation inside one plugin; the
  host pages' shared renderer comes with the same switch (it was in the 2026-10-19 measurement).
- **`--test=process-model`** (GUI group, `test.ps1 -Gui`): fixtures ui and ui2, `alpha.example.com` and `beta.example.com` (copies of ui),
  and the multiclient fixture with two overlays (a slot each over the fake EVE; without it, one slot view made through the host's factory,
  never started). Every PID is Chromium's (`getOSProcessId`, with `getProcessId` agreeing), and each must be a live renderer in
  `app.getAppMetrics()` (`Tab`) and, on Linux, in `/proc`. Checks: `PM-switch-on`, `PM-plugins-apart`, `PM-overlays-share`, `PM-host-apart`.
- **Budget** (Linux, real desktop only): see "Memory and CPU of `--test=multiclient-demo`" and "Reproducing the measurement" above;
  `test.sh`'s `budget` step. Linux with the switch on: 165 MB at start and 277 MB PSS, 23.3 % of one core (2026-10-23, before the egress
  proxy moved to its own process; see "Distribution facts (overview)"); Windows: the same numbers as a reference, measured 218 MB 20 s after ready and 0.6 % CPU (2026-10-28), no test gate.

### Egress proxy in its own process

- **Where it runs.** Every plugin's egress proxy (`host/src/egress.ts`, the same policy as before) runs in one utility process,
  `dist/egress-proc.js`, started with `utilityProcess.fork` (service name `EVE-Cyno egress proxy`) by the first plugin start that needs a
  proxy. Main reaches it only through `EgressHost` (`host/src/egresshost.ts`); each plugin start still gets its own proxy on its own
  ephemeral port. `selftest-packaging` `PK-egress-not-in-main` checks that nothing `dist/main.js` requires (the test modes included) reaches
  `dist/egress.js`, and that both packages ship `dist/egress-proc.js` with what it requires (the `dist/*.js` glob). The process's stdout and
  stderr lines reach the main console with an `[egress]` prefix, so the log file keeps them.
- **Messages.** `{op:'start', id, n, mode, allow, lan}` (`allow`: the granted `network` origins; the process turns them into host:port;
  `lan`: the localNetwork state, below; `{op:'reserve', ports}` names the app's own listeners) is
  answered by `{op:'started', id, n, port}` or `{op:'failed', id, n}`; then `{op:'stop', id, n}`, `{op:'watch', id, n, prefix}` and the
  events `{op:'event', id, n, ev, watched?}`. `n` is main's number for one start, so a late answer to a stopped or timed-out start is
  dropped; main never takes the plugin id from the process. A start not answered within 10 s is refused and stopped.
- **Address guard and localNetwork (plugin API 1.36.0).** `lan` is `granted`, `off` (declared, switch off) or `none` (not
  declared). Without `granted`, an address that is not global unicast is refused (`off`: `not_granted`; `none`:
  `blocked_private_address`). With `off` the local origins stay in the CSP, filter and proxy lists, so the request reaches the proxy and
  gets that reason. `http://` to a global unicast or Teredo address is `public_http`, also when only one address of the answer is public.
  `granted` tries the answer's addresses in order; otherwise only the first. A refused CONNECT is 403 (the page sees a `TypeError`), a
  refused http request 403. `host.networkDenial` reads the last reason per origin, dropped when a later request there is allowed.
  An IPv6 literal origin is `<scheme>://*:<port>` in the CSP (filter and proxy hold the exact address; WebTransport is stopped only by
  Chromium opening none while the session has a proxy). `lan` `off` clears the plugin session's HTTP cache at every start, and a clear
  that fails stops the start; an update that removes the permission leaves `none`, which does not clear it.
- **Own listeners, refused at this computer's addresses with any `lan`** (`ReservedPorts`; the same port on another machine is allowed):

| Listener | Port | Named by |
| --- | --- | --- |
| EVE SSO sign-in callback | 47811 | `appListenerPorts` (`hardening.ts`) |
| Each plugin's egress proxy | its `listen(0)` port | the proxy, before the port is told |
| `--remote-debugging-port`, inspector (unpackaged only) | from the start switches | `appListenerPorts` |

- **A crash fails closed.** When the process exits, its ports close (a plugin session that still points at one gets refused
  connections), every pending start is refused, and every plugin that had a proxy is stopped as crashed (`PLUGIN_GONE <id> egress network
  stopped`, view state `crashed`). The process restarts 1 s after its first exit and 30 s after every later one; a plugin start while it
  is down fails (`egress setup failed`); the plugins start again on their next activation. The quit (`before-quit`, the tray's Quit)
  stops the process first, so that exit is no crash.
- **DNS lookups are capped.** A lookup is a getaddrinfo call on libuv's thread pool and holds its slot until it settles. libuv runs at
  most (threads + 1) / 2 getaddrinfo calls at once: 2 with the default pool of 4 (measured, Node 24 and the Electron 44 utility process).
  `spawnEgressProc` starts the egress process with main's environment plus `UV_THREADPOOL_SIZE=16` (and `NO_COLOR=1` without `FORCE_COLOR`, see the log file notes; `egresspool.ts`; libuv reads it once,
  at the first use of the pool, so it goes in utilityProcess.fork's `env`; measured: 8 at once). So at most 8 lookups are in flight in the
  process and 4 per plugin id (one per name per plugin, shared by that plugin's CONNECTs; a plugin stopped and started again keeps its
  count while its old lookups hang). A CONNECT whose new lookup is over a cap waits in a queue in arrival order (a plugin over its own cap
  blocks no other plugin); it counts in the plugin's 32 pending CONNECTs, and its client's close takes it out at once. One 10 s deadline
  covers the wait and the lookup: still waiting, the client gets 403 `dns busy`; lookup still running, 403 `unresolvable`, and the slots
  wait for the lookup. Only a full pending (`too many tunnels`) refuses at once. Tests: `selftest-egress` `EGD-*`, `EGP-dns-cap`;
  `selftest-packaging` `PK-egress-spawn-env`.
- **Session proxy check polls.** `session.setProxy` resolves before the network service's resolver has the new config, so one
  `resolveProxy` right after it could still answer `DIRECT` under CPU load and the plugin failed to start (`appimage-egress` flaked under
  CPU load). `configureEgress` now checks the public URL and the loopback URL through `confirmProxy`
  (`egresshost.ts`, no Electron import): it asks again every 25 ms for up to 2 s while the answer is `DIRECT` or the answer from before
  the `setProxy` (a restarted plugin's persistent partition still names its last proxy port), accepts only exactly the wanted proxy,
  rejects any other answer at once, and at the bound rejects with the same message as before. No path creates the view on a mismatch,
  so it still fails closed; a dropped `<-loopback>` now fails after 2 s instead of at once. Tests: `selftest-egress` `EGC-*`.
- **Test hooks.** `PluginHost.proxyEvents`, `proxyCounts` and `proxyWatched` read main's mirror, fed by the events, which arrive a moment
  after the traffic. A stop also lands a moment later: `--test=egress`'s lifecycle step gives an unloaded proxy's port up to 2 s to close.
- **Test power.** `--test-loopback`, honoured only by a test build, turns the non-global address guard off in the process for
  `selftest-egress`'s loopback upstreams; the app never passes it (`PK-egress-loopback-test-only`).
- **Unit tests.** `selftest-egress` `EGP-*` forks `dist/egress-proc.js` with `child_process.fork` as the utility process's stand-in:
  roundtrip, events, the guard without the test switch, a crash (SIGKILL), the restart backoff (fake timers), stop on unload.
- **GUI check.** `--test=egress`'s lifecycle step also finds the one utility process named `EVE-Cyno egress proxy` (`app.getAppMetrics`),
  checks on Linux that it, not main, holds the proxy's listening socket, kills it, and expects the plugin stopped as crashed, the old port
  refused, the process back and the plugin starting again on it.
- **Memory.** 25 to 31 MB PSS (Linux, headless, `sandbox`/`egress`/`api-surface`/`services`, 2026-10-26). It is a child of main, so the
  budget step (the process tree) counts it.
- **Packaged:** the utility process runs in the AppImage test build (`appimage-egress`, 2026-10-26). **Windows:** `win-egress` passed in a manual `test.ps1 -Packaged` run on 2026-10-27 (one utility process; killed, the plugin stops as crashed, the old port refuses, the process comes back); the check of which process owns the listening port is Linux only. **Not run yet:** kill and restart in Task Manager, a cold first start with an antivirus against `START_MS`.

### Egress matrix additions and stack margin

- **Remote rows.** `--test=egress` adds `EG-speculation-rules` (inline prefetch and prerender rules), `EG-sharedworker`,
  `EG-fenced-frame`, `EG-ice-tcp-remote` (a remote passive TCP host candidate), `EG-udp-remote` (STUN) and `EG-quic-remote` (WebTransport).
  Each aims at TEST-NET-1 `192.0.2.1` (RFC 5737), on its own port per partition. No listener can count them, so the host counts the
  distinct NetLog sockets whose `TCP_CONNECT`, `TCP_CONNECT_ATTEMPT`, `UDP_CONNECT`, `UDP_BYTES_SENT` or `UDP_SEND_ERROR` names
  `192.0.2.1:<port>`. A row passes when the control made at least one socket and `allow-full` and `deny-full` made none. The run prints
  `EGRESS_ROWS`.
- **The resolver rule maps IP literals too.** `MAP * ~NOTFOUND` turns `https://192.0.2.1:21000` into `~notfound` (`ERR_NAME_NOT_RESOLVED`)
  in every partition, the control included. WebRTC is the exception: STUN to an IP literal skips the host resolver. So the product's
  resolver rule also closes HTTP and QUIC to IP literals (observed, not a counted layer: no test row measures it). The egress test excludes `192.0.2.1` along with `*.sensor.invalid`
  (`EGRESS_SENSORS`), so the rows test the per-partition layers without the resolver's help.
- **Linux, Electron 44.8.0 / Chromium 152, headless, 2026-10-26.** Socket counts. The control shows the channel live, and the full stacks
  show 0:

  | channel | control | baseline | deny-only | h2-only | deny-full | allow-full |
  |---|---|---|---|---|---|---|
  | specPrefetch, specPrerender, sharedWorker | 2 each | 0 | 0 | 2 each | 0 | 0 |
  | iceTcpRemote | 1 | 1 | 0 (the proxy saw it) | 1 | 0 (proxy saw it) | 0 (proxy saw it) |
  | udpRemote | 1 | 0 | 1 | 1 | 0 | 0 |
  | quicRemote | 1 | 0 | 0 | 1 | 0 | 0 |

  ICE-TCP goes through the session proxy, so the proxy closes it (`EXPECT_LEAK` baseline/iceTcpRemote, `PROXY_MUST_SEE` iceTcpRemote). The
  proxy does not cover STUN; the WebRTC policy does (`EXPECT_LEAK` deny-only/udpRemote).
- **Fenced frames: not available in Electron 44.** `HTMLFencedFrameElement` and `FencedFrameConfig` exist, but `new FencedFrameConfig()`
  throws `Illegal constructor`, and `sharedStorage.worklet.addModule` fails with `Shared Storage is disabled`. Protected Audience needs
  `Ad-Auction-Allowed` response headers. A plugin with a network grant controls a server that can send them, so this is not a reason
  the frame is closed: CSP `frame-src 'none'` and the proxy still close it. The row reports `not available` with this reason and
  goes into `NOT_PROVEN`. It is never counted as blocked; if a later Electron makes it reachable, the row becomes a normal one.
- **Lookup counters.** `HOST_RESOLVER_MANAGER_JOB_STARTED` and `HOST_RESOLVER_MANAGER_ATTEMPT_STARTED` (instant events, no phase) now
  count as lookups. In the control they fired 12 times each for the sensor names; the run fails if either is 0 there. `allow-full`'s
  plugin-chosen names stay at 0.
- **Mutation checks** (2026-10-26, each a temporary edit, then restored):

  | mutation | result |
  |---|---|
  | `allow-full` with every layer off | all 6 live remote rows fail |
  | `allow-full` without the WebRTC policy | `udpRemote` fails |
  | `allow-full` without the proxy | `iceTcpRemote` fails, and the proxy never sees it |
  | `192.0.2.1` taken out of `EGRESS_SENSORS` | 5 remote controls dead |
  | manager events not counted | both lookup-counter controls dead |
  | fenced-frame unavailability ignored | `CONTROL DEAD` and `NOT RUN`, never `blocked` |

- **Switches.** `egressTestSwitches(testBuild, testMode)` in `paths.ts` gates both:
  - the sensor exclusion in `main.ts`'s `host-resolver-rules`, on only for `egress`;
  - the layer override in `PluginHost.configure`, on in every test build.

  Neither follows `app.isPackaged` any more, so the packaged test build can run the matrix. The product has neither, in any mode.
  `selftest-paths` `PA-egress-switches` covers every dispatchable mode and both gates.
- **Stack margin** (`--test=stack-margin`, `host/src/testmode-stackmargin.ts`).
  - `baseline` is how deep the fixed probe `pad` recurses. `pass` is the deepest padding of `pad` under which an at-cap shape
    (`host/src/manifest-shapes.ts`) still parses, compiles and gives its unpadded call result. The run fails below 0.5.
  - Main-thread trials run warm, in rounds until baseline and control repeat. Worker trials run cold: one fresh `worker_threads` Worker
    per trial, with the validator's `WORKER_OPTIONS`.
  - A control whose work is 60 % of the baseline must come out below 0.5.
  - Linux, headless, two runs, 2026-10-26:

  | thread | baseline | flat | chain | depreq | refs | control |
  |---|---|---|---|---|---|---|
  | main (Electron main) | 12522 | 0.935 | 0.917 | 0.967 | 0.968 | 0.400 |
  | worker (validator options) | 59903-60602 | 0.946-0.954 | 0.905-0.916 | 0.977-0.979 | 0.970-0.983 | 0.370-0.377 |

  Windows has less main-thread stack; `win-stack-margin` (packaged) is still to run.
- **Packaged runs.** Each starts the test build with `--test=<mode>` under a throwaway profile and needs
  `TEST_PASS` and exit 0; `EVECYNO_DEV_RESULTS_DIR` is unset for them, so the results land in the profile's own `<userData>/results`.
  - `test.sh` `appimage-egress`: also needs `results/b-egress.json` with its rows. `appimage-stack-margin`: also needs a `STACK_MARGIN`
    line for the main and for the worker thread. `appimage-multiclient`: the step starts its own fake EVE (own profile) and sets
    `FAKE_EVE_IDS`; the mode's `MC-slot-live` check hears `live` from every slot, with `grantFileProtocolExtraPrivileges` off. Its
    first run failed (`Script failed to execute`: `thumb.html` from `file://` could not load); the page is now served
    from `eve-host://thumbs` on the `thumbs` session (see "The slot page is served by a scheme"), and the step passes. All three skip when the build or `dist-linux` failed, and run only in the GUI group (DISPLAY + xdotool).
  - `test.ps1 -Packaged` `win-egress`, `win-stack-margin` and `win-updater-verify` (the `updater` mode's `UP-electron-verify`; its
    AppImage leg is Linux only) run from `release-test\win-unpacked`.
  - The test package ships what they need: the test-only modules (`testmode-*`, `egress-test`, `manifest-shapes`), and for the updater
    mode `test/fake-release/server.mjs` plus the four committed test keys (`PK-test-updater-files`; the product ships none, and no
    TLS key or fixture rides along). The fake release server runs as `ELECTRON_RUN_AS_NODE` from inside `app.asar`; if the packaged
    run cannot start it, `asarUnpack` for those files is the next step.
- **Linux packaged runs pass** (headless GUI group, 2026-10-26): `appimage-egress`, `appimage-stack-margin` (main 0.917-0.968,
  worker 0.910-0.978, controls 0.400 and 0.375) and `appimage-multiclient` (`MC-slot-live` included). **Windows:** `win-egress`, `win-stack-margin` and `win-updater-verify` passed in a manual `test.ps1 -Packaged` run on 2026-10-27;
  its `STACK_MARGIN` numbers were not recorded and go here after the next run.

### Marketplace, plugin updates and Updates page facts

One place for what the plugin marketplace and updates work settled; code wins on conflict. Code: `host/src/market/` (`client.ts` the index client, `indexformat.ts` the head and
catalog parsers, `zipread.ts`, `names.ts` + `confusables.gen.ts`, `admit.ts` the listing admission, `installer.ts`, `swap.ts`, `records.ts`,
`stagecheck.ts`, `revocation.ts`, `updates.ts`, `wire.ts` the product wiring), the host calls in `host/src/hostui/market.ts` and `hostui/updates.ts`, the pages in
`host/renderer-src/market.ts`, `marketgate.ts`, `identity.ts` and `settings-updates.ts`. The user-facing text is `docs/user-guide.md`
("The marketplace", "The Updates page"); the signing and publishing steps are `docs/release-checklist.md` ("The plugin index").

- **Private sources.** `host/src/market/sources.ts` (`SourceStore`, the sources.json in `market/` of the profile; `MarketSources`, one
  `MarketClient` per source with its own folder, its own pinned keys, the official client's User-Agent, "Check for updates" switch and
  4-hour schedule) and `sourceplugins.ts`; `wire.ts` `appMarketSources` builds them for the app. A private client never gets
  `trustedKeys`: its keys are the one or two the user pasted. The product config stays as it was with sources present (selftest-market-client
  `MC-config-product-with-sources`). A private source's listings are tagged with its id and `firstParty` is set to false before any
  consumer reads them; its theme listings are dropped; its revocations apply only to plugins bound to it. A removed source turns its
  plugins off (disabled cause `source_removed`). Product builds connect to a private source only at public addresses. A private source's state.json holds no ETag (its client is etagless, so no request sends one and none is kept). Fetch window (2026-11-26, `FETCH_WINDOW_MS` = 60 s in `client.ts`): a private source's client starts the sig and the catalog request only within 60 s of the head's 200 (a clock that went back refuses too); past it nothing more is sent, the check ends `offline` (no install block, the next check at `INDEX_EVERY_MS`), the held index stays and the log has `MARKET fetch_window step=<sig|catalog>`, so a source cannot time how long an install sat between its requests; a held catalog needs only the sig check, and the official client has no window (checks `SRC-fetch-window-*`, `selftest-market-sources`). Removing a source prunes its
  cache in `<market>/sources/<id>/` (head, signature, catalog, ETag), while its state.json keeps `seen` and `revocations`. While a source
  binding is busy (the install records held by another process), no source's revocation makes a new hold and the revocation is retried on a timer (`revocation.ts`).
- **Private-source archive requests (2026-11-19).** A source chooses its archive names (free text up to 121 characters) and
  may sign a head per request, so a name in a held catalog can be unique to one install; asked for from a later address (non-2xx answers are
  `unavailable`, not blocks, and the gate stays open up to 90 days) it would tie that address to the install. So a private source's archive
  is asked for only right after this app verified that source's head: `PluginUpdates` downloads by itself only on the look that the
  source's own verified check starts (its client tells `checking`, then `ok`; that look takes the token, so at most once per check), never
  on the load, `checking`, `error` or `stale` looks, nor on a registry, `setAuto` or switch look while an old `ok` is held (the client
  tells its held `ok` again when "Check for updates" changes; only an `ok` right after `checking` counts). Right before that request the
  source's client must still hold the same `ok` (its `checkedAt`) and the check must be at most 60 s old on the injected clock
  (`FRESH_WINDOW_MS`, `stillFresh`; a clock that went back also refuses), else nothing is asked for and the update waits for the next
  verified check (log `MARKET update_wait_check <id>`). The user's install
  (`Installer.run`, after step 1) and an Update that has to download (`userUpdate`, no staged copy of the version on offer) call
  `MarketSources.verifyNow` first: a head that fails, or "Check for updates" off, ends them `offline` with no archive request, and the
  listing and version come from the catalog that check verified (the installer reads its preconditions again after the check). A copy
  staged before makes no request: it still applies by itself, and the user's Update or Review of it does not check the source, so it
  applies with "Check for updates" off and while the source is down. With checks on and the source up, the user's Update of a staged copy applies against the held catalog (up to 4 h old), so a
  revocation published since is not seen before the swap; the automatic apply path already works this way. The official index keeps its behaviour (installs and updates
  from its held verified catalog, also while its head fails): it is the project's own index and names archives by their SHA-256.
  `market.openSource` opens the held catalog's `source` URL on a user click: accepted, and said in the user guide. Known residual (open,
  not fixed): a check skips the catalog fetch when the head names the catalog already held (`client.ts` fetchIndex), etagless private
  clients included, so a source can probe whether this address holds catalog X1 by naming it in a head and watching for a catalog
  request. Tests: selftest-plugin-updates
  `SRC-archive-fresh-*` (a head that fails at a start and at two checks, the user paths, a verified head with a new catalog, a look while
  that `ok` is held, the user's Update with the switch off, the switch off and on in one turn, the next failing check; a staged copy
  applied with the switch off and with the source down; an install from the catalog its own check verified) and
  `PU-official-cached-archive` (the official pin).
- **Vendored copy in `eve-cyno/plugins`.** That repository holds a copy of the host modules and index keys the index tools use
  (`vendor/eve-cyno-host/MANIFEST.json`). `selftest-market-client` compares it with this tree when a sibling `eve-cyno-plugins` checkout
  exists (also through a worktree's git common directory): `TK-index-keys-match-plugins` (the two index `.pub` files, byte for byte, fails on
  a difference) and `TK-vendor-closure-match` (the files named in `MANIFEST.json`; `host/dist/buildinfo.js` is compared with
  `write-buildinfo.mjs product`, because the suite builds the test form). A difference of the closure prints `NOTE DRIFT <files>` and does
  not fail, except with `EVECYNO_VENDOR_STRICT=1` (private-source gates and the publish runbook), where it fails and a missing checkout fails too.
  Without a checkout both print `SKIP`. The fix for a drift is `node tools/vendor-host.mjs` in `eve-cyno-plugins`.
- **Index format.** The signed object is the **head** `v1/index.json` (at most 16 KiB; minisign, the `index` keys, trusted comment
  `eve-cyno-index v1 <generated>`): `{schema: 1, generated, expires, catalog: {url, sha256, size}, flags?}`. The **catalog**
  `v1/catalog/<sha256>.json` (at most 4 MiB) is never signed itself: its size and SHA-256 are checked against the verified head before one byte
  is parsed. Archives are `v1/archives/<sha256>.zip` (at most 32 MiB). Every URL must be canonical and start with the prefix (a test build:
  `http://127.0.0.1:<port>/v1/`, only through `EVECYNO_TEST_INDEX_URL`, and only exactly `<prefix>index.json`). **Amended in the build:** the
  catalog's `generated` may be older than the head's, as instants (a re-signed head names the catalog it signed before); a catalog
  newer than its head is refused. `index-build.mjs --resign` makes a new head over the same catalog (two small uploads). Until
  2026-11-20 `release-sign.sh` refused a head more than 5 minutes ahead of the local clock or more than 24 hours old, a folder that
  holds `TEST-KEY-ONLY.txt` (without `--test-key`), and a folder that holds `CUSTOM-KEY-ONLY.txt` (written by the index tools'
  `--key`, private sources). Since then it refuses every index head: only the publishing workflows of `eve-cyno/plugins` sign one.
  `expires` is required; `generated < expires <= generated + 90 days`; `index-build` writes 60 days. A malformed revocation, a
  duplicate id, a broken structure or a `generated` mismatch refuses the whole index (`bad_index`); one malformed listing is dropped and
  counted (`MARKET catalog dropped=<n>`), and a listing the name rule refuses is dropped the same way. A listing that carries two versions equal
  once lowercased (`1.0.0-RC.1` and `1.0.0-rc.1`; build metadata ignored) is dropped too (`versions: a version is listed twice (letter case)`,
  2026-11-26, check `IX-catalog-version-case`), so no version-built key can collide on a case-insensitive file system; revocations still
  match with `semver.eq`. `index-verify.mjs` fails on any drop.
- **What the app asks `plugins.eve-cyno.dev`.** Right after discovery and every 4 h (`INDEX_EVERY_MS`), one retry after 10 min following a
  failed check (the Marketplace's "Check now" is the same check on request: `market.check` with `manual: true`, which the host answers with the held state,
  without a request, within `MANUAL_CHECK_MIN_MS` = 30 s of a check that ended well; the Retry of a failed check passes no flag and is never held back): `index.json` (ETag; an unchanged head answers 304 and the catalog is not fetched) and `index.json.minisig`, the catalog
  only when its hash changed, an archive only for an install or update the user asked for or an automatic plain update. All through
  `fetchBounded`/`downloadVerified`: HTTPS, `User-Agent: EVE-Cyno/<version>`, no query, cookie or identifier, same-origin redirects, no
  system proxy. 30 s per head, signature and catalog; an archive ends after 60 s without progress. "Check for updates" off stops
  all of it, plugin updates and new revocations included; `checkChanged` aborts a check in flight and re-arms or cancels the timer.
  A screenshot is a fifth kind of request (`market/shots.ts`, see "Marketplace screenshots" below): `${prefix}shots/<sha256>.<png|webp>`
  through `fetchBounded` (the same rules), the byte cap equal to the declared size, 15 s per file (`SHOT_TIMEOUT_MS`), a failed file not asked
  again for 60 s (`SHOT_NEGATIVE_MS`, keyed by name, size and sides). It is made only when a page opens (never for cards, never in the background,
  never at start) and only from the official index. Cache `<userData>/market/shots/<sha256>.<ext>`, 32 MiB (`SHOT_CACHE_BYTES`); every read
  checks size, SHA-256 and header again and deletes a file that fails.
- **Marketplace screenshots (2026-12).** Code: `host/src/market/{indexformat,shotimage,shots}.ts`, `hostui/market.ts`,
  `host/renderer-src/market.ts`; tests `selftest-market-shots`, `selftest-hostui-market`, `ui-market`, and the pages in `ui-shots`.
  - *Entry (source) and catalog.* A version of an entry may carry `screenshots`, 1 to 5 items `{path, caption, width, height, size, sha256}` (a theme version too).
    `path` is relative to the folder of the version's archive `url` and matches `SHOT_PATH_RE` (`^(shots/)?[a-z0-9][a-z0-9-]{0,60}\.(png|webp)$`: no `..`,
    `%`, `?`, `#`, `:`, upper case or subfolder; the `shots/` prefix is optional because a GitHub release asset URL has no folders); `shotUrlOf(archiveUrl, path)`
    makes the URL and throws on a path the rule refuses. The catalog's version carries `screenshots: [{url, sha256, size, width, height, caption}]` with
    `url = <prefix>shots/<sha256>.<png|webp>`, named by the file's own SHA-256 (`SHOT_NAME_RE`). One file can serve many items (an unchanged
    picture in a later version); two items of one version may not share a path or a SHA-256. The catalog stays schema 1.
  - *Limits.* `SHOT_MAX` = 5 per version; `SHOT_MAX_BYTES` = 1 048 576 per file (the protocol cap; the 300 KiB repo policy is check C19 of
    `eve-cyno/plugins`, not a host rule); `SHOT_MIN_SIDE` 320 and `SHOT_MAX_SIDE` 2560 per side; `SHOT_MAX_PIXELS` = 4 194 304 (bounds the decoded
    RGBA at 16 MiB); caption 1 to 120 characters (the manifest display rule). `sniffShot` (`shotimage.ts`, pure, never throws, decodes nothing) reads
    the type and sides from the header: PNG (signature, `IHDR` first, chunks walked to `IDAT`; an `acTL` before it, APNG, is refused) or WebP
    (`RIFF` size equal to the file length minus 8, then `VP8 `, `VP8L` or `VP8X`; the animation flag is refused). The sniffed type must equal the
    extension and the sides the declared ones (the callers check that: the host fetch and cache, `index-build`, `index-verify --archives`).
  - *Lenient in the app, strict in publishing.* A malformed `screenshots` field drops only that version's shots, never the listing, and is counted
    (`Catalog.shotsDropped`, log `MARKET shots-dropped <n>`), so widening a limit later costs an old app the gallery, not the plugin. `shotsProblem`
    names the first failing field; `index-build` and the plugins repo's checks fail on it, so a signed catalog never relies on the drop.
  - *RPC (`hostui/market.ts`).* `market.shot {id, index 0..4}` answers `{state: 'ok', url: 'data:image/<png|webp>;base64,...'}` (the type is the sniffed
    one), `{state: 'off'}` (update checks off, not cached, not allowed) or `{state: 'failed'}`; only bad params (`bad_params`) and an unknown id or
    index (`not_found`) are errors, so a network problem is never an RPC error. `market.shotsAllow {id}` needs `meta.gesture` (else `not_permitted`)
    and allows fetches for that listing until the app quits or the update-check switch changes value. Both are main-window only, take the id by
    value and look the URL up in the held catalog's newest version: the page never names a URL. A `sourceId` (a private source) answers
    `not_found`; the page data of a private listing carries no shots. The host page's CSP stays `img-src 'self' data:`.
  - *Gallery (`renderer-src/market.ts`).* Only on a plugin's page, after the description. Tiles are sized from the declared sides, so nothing shifts;
    at most 2 loads at a time; the state (loading, failed, off, or the data: URL) lives in the page's closure, keyed `<id>@<version>#<index>`.
    States: no shots (no section at all), loading, loaded, one failed tile among loaded ones, off with one **Load screenshots** button, and the larger
    view (a dialog with the picture or its state, caption and "2 of 5"; Left, Right, Escape; focus returns to the tile). A failed shot never blocks the
    page or Install.
  - *Tools.* `index-build.mjs` takes `screenshots: [{file, caption, width, height, size, sha256}]` per source version, checks size, SHA-256 and header,
    and writes `shots/<sha256>.<ext>` once per name; `index-verify.mjs` reads each file once and checks it for every version that names it.
  - *Generator.* `scripts/market-shots.sh <plugin|all> [out-dir]` (opt-in, not a `test.sh` step; `abyss`, `industry`, `intel`, `miningledger`,
    `miningoverlay`) runs the app with `--test=market-shots` on a private Xvfb against fake data only (`host/src/testmode-marketshots.ts`), builds the plugin
    first, captures `NN-<slug>.png`, encodes each with `magick ... -strip -define webp:method=6 -quality 90`, and writes
    `plugins/<id>/market-shots/NN-<slug>.webp` and `manifest.json` (`[{path, caption, width, height, size, sha256}]`). It prints the SHA-256 of each
    file and whether it matches the committed one. The same machine gives the same bytes; another machine, GPU driver, font set or Electron may not,
    so the committed WebP files are the source of truth and a changed byte means a new plugin version (a merged version never changes). The files
    are not part of the plugin archive. `node plugins/<id>/scripts/entry.mjs --entry <entry.json> --url-prefix <prefix> --released <day> --changes <text>
    --shots plugins/<id>/market-shots/manifest.json` puts the manifest into the version block as `screenshots` (the paths become `shots/<file>`; a
    manifest that is not 1 to 5 items of exactly those six fields exits 1).
- **Cache and freshness.** `<userData>/market/{index.json, index.json.minisig, catalog.json, state.json, installed.json}`; the
  cache is verified again at every `load()` (synchronous, before any plugin starts). `state.json` keeps the newest verified
  `seen: {generated, catalog, catalogGenerated?}` (a decrease or the same `generated` with another catalog is `rollback`), `verifiedAt`, the ETag
  (in memory only while it is tied to the held head: set after a successful commit, read at load only when `seen` names the verified head),
  and `blocked`. **Stale** (past `expires` by the local clock): the cached list stays, Install and Update are off, revocations still
  apply. A catalog is committed as `catalog.json`, then its signature, then the head (a crash between leaves the old head with a new signature: `cache_refused`, never a verified-looking mismatch); a crash between them loses cached revocations until the
  next check, which is why `revocations` is recorded in `state.json` (below).
- **The install and update gate (`MarketClient.installGate`).** Installs and updates are off with a reason: `none` (no verified list),
  `stale` (the held head expired), or a **block** kept in `state.json` `blocked` across restarts: `verify_failed` (signature, comment or
  catalog hash), `rollback`, `bad_index`, `too_large`. A block is lifted only by a verified head or by a 304 for the held head; it is written
  only while a list is held and a failed write is retried at the next settle. (The design said a rollback changes nothing; the build closes
  the gate for it too.) The pages draw the reason from `MarketView.gate` and `checksOn`: "Install is off: ..." /
  "Updating is off: ...", fail closed (the page also reads `bad_index` and `too_large` as "could not be verified"); the host decides every call
  (`not_allowed`) and automatic plugin updates stop with it (`PluginUpdates.autoOk`). Revocations keep applying under a closed gate: a closed
  gate gives no authority and the recorded list only grows. `market.changed` is re-sent when the held head expires (a timer capped at 2^31-1).
- **Archives and install.** `.zip`, entries stored or deflate only, no zip64, no encryption, at most 2000 entries and 64 MiB
  unpacked, ratio at most 100:1, every record checked against the central directory (the local records must fill `[0, cdOffset)` exactly, so a
  prepended stub is `overlap@0`; a stored entry with bit 3 is accepted only for size 0 with a signed zero descriptor, the macOS Finder
  case); name rules per segment including the Windows folds (`ſ`/`s`, `ı`/`i`, `µ`/`μ`, `ς`/`σ` collide there), device names, 255 UTF-8 bytes
  per segment. Staging is `<userData>/plugins/staging/<random>/` next to `plugins/installed/` (the swap needs one file system; an installed
  root elsewhere ends `disk`). Steps: `downloadVerified` (listing size and SHA-256), read back and hashed again, `readZip`, extract, `parseManifest`,
  compare with the listing (`listing_mismatch`; permissions after the same normalisation), the loader's own folder checks
  (`stagecheck.ts`, also run by `index-verify --archives`), then the prompt on the **staged** manifest (`source: 'market'`, `recordDeny: false`),
  then Allow: preconditions again, one rename into `installed/<id>`, an install record, `addPluginDir`, start per activation events. A
  failure after the rename moves the folder back and takes the grant back. `built_in` covers a bundled plugin and a theme listing of a
  bundled theme package. The record `{version, sha256, firstParty, dev, ino, at}` makes a folder `market` only while its device, inode
  and version match; the identity is taken **before** the rename; a crash between rename and record leaves the plugin `manual` (accepted).
- **Swap journal and relaunch.** An update replaces the installed folder by a journaled two-rename swap (`swap.ts`): the journal
  `{id, from, to, old}` (relative paths) is written first to `<userData>/plugins/staging/swap.json`, then `T -> T.old` and `staged -> T`, then
  the journal goes; `<id>.old` stays for `rollbackSwap` and goes with the staging folder. `recoverSwap` at start (before any plugin is
  registered) always puts the old version back, deciding by which of the three folders exist; a journal it did not write is never acted on
  (`bad_journal`, and the staging folder stays as it is). On Windows a rename held by a scanner is retried by `busyPolicy` (10 tries, about 9 s;
  the wait is synchronous, so main can stall that long on Windows). **Restart now** relaunches the AppImage through `RELAUNCH_SH` (waits at most
  10 s for the old process, then `exec`s the target given as an argument) with the real `XDG_SESSION_TYPE` put back; an install that does not
  happen after Restart now (staged file changed, swap failed) relaunches the unchanged target; `cynod` gets a 6 s exit wait (`STOP_GRACE` 5 s + 1 s).
  Windows keeps `--force-run`.
- **Persistence.** All under the running build's profile.

  | Data | Where |
  |---|---|
  | Verified head, signature, catalog | `<userData>/market/index.json`, `index.json.minisig`, `catalog.json` |
  | Market state | `<userData>/market/state.json`, atomic: `etag`, `seen {generated, catalog, catalogGenerated?}`, `verifiedAt`, `blocked` (`verify_failed` \| `rollback` \| `bad_index` \| `too_large`), `autoPlugins` (absent = on), `skipped {id: version}` (Keep), `refused {id: version}` (a version the app refused to load after the swap, until a newer one), `notifiedRevoked {id: version \| '*'}`, `staged {id: {version, sha256, dir, dev?, ino?, prev?, auto?}}`, `revocations {generated, catalog, list {id: {versions, reason, date}}}` |
  | Install records | `<userData>/market/installed.json` `{id: {version, sha256, firstParty, dev, ino, at}}` |
  | Staging, a staged update | `<userData>/plugins/staging/<random>/` (removed at start except what the journal or `state.json` `staged` names; `staged[].dir` is `<random>/<id>`) |
  | Swap journal | `<userData>/plugins/staging/swap.json` |
  | "Check for updates", "Update automatically" | `updates.json` `check`, `auto` (the app's file; one switch for the app and the index) |

  `staged[].dev/ino` identify the staged folder, so crash repair applies only to the folder it staged; `prev` is the install record the swap
  replaces (or null), written before every swap (no swap when that write fails), and `auto` says the update applies by itself so its notice is owed.
- **Revocation.** By id over every root (marketplace, manual, bundled), for `'*'` or listed versions; versions match with `semver.eq`
  (so `1.0.0-rc.1` is not `1.0.0`). Disabled with the cause `revoked` before any start (registry `register` checks it; `activate` refuses a
  disabled plugin; `setEnabled(true)` and `allow()` answer `not_permitted`); the proxy stops first, then the page; one notice per id and
  version; nothing is removed; a revoked plugin shows `state: 'revoked'` and never as running or enabled in any page. The applied
  revocations are also recorded in `state.json` `revocations` with the head they came from (merging several entries of one id, no cut at 50
  versions, a reason of up to 200 code points like the parser's), and apply at load while no fresh verified catalog at least that new is held, so
  a lost or refused cache never lifts one; a later verified catalog without the entry does. The match covers a plugin at another spelling of
  its folder path: the installed-root and `strictRoot` checks resolve real paths and **fold case on win32** (Windows case folding is
  unproven: it cannot be tested on Linux). A revoked **added** theme package is removed with no notice (no copy for it); bundled theme
  packages are not revocable. Limits: `apply()` runs on index changes only (a theme added while revoked goes at the next index change); if the
  cache write and the `state.json` write both fail, a new revocation is not on disk until a later write and the plugin can run at the next
  start until the first check succeeds.
- **Plugin updates.** Candidate: the newest listed version above the installed one whose `engines` admit `HOST_API.version`, not
  revoked, not `skipped`/`refused`; installed-root plugins only. **Review needed** when the staged manifest's grant delta is not empty, the grant
  reset would fire, or the update **adds `background: true`** (a later amendment: `bgNew = bgKept && !(record.background ?? false)`;
  `reviewNeeded` and `ensureGrant` both ask on it, which also closes the gap for manual copies; a plugin that asks only for `background` now
  prompts at first start, and legacy same-version records without the field are not asked again). **Identity** (fail closed): when
  the installed copy is not the marketplace's (`records.sourceOf` is not market), or the author or name differs from the installed manifest,
  the update is **Review only**, never applied by itself; `row.identity {manual, author{from,to,lookalike?}, name{...}}`; `lookalike` is
  `foldName(from) === foldName(to) && from !== to` (the name fold), and the prompt names the new author and the marketplace source and spells the
  characters that differ by code point, ASCII included ("U+0069 becomes U+0456"; a double quote inside a value is shown by its code point).
  `newPermissions` is a separate flag on the row, so an identity change never hides "asks for new permissions". **Tags** on tiles, rows and
  cards: `needs review` (permissions, reset or background), `changed` (another author or name, or a manual copy), `looks alike`; precedence
  looks alike > changed > needs review; the version in a 130 px Status tag is cut at its first hyphen (`cutVersion`), the full text is the title,
  and the Updates page shows all of it. A plain update with both switches on is staged, applied while the plugin is stopped or at the next
  start before `startAll` (`confirmStarted` after `startAll` keeps the old version parked until the new one registered; a refused swap
  restores the record, rolls the folder back, re-adds and starts the old one, and marks the version `refused`); with either switch off it waits
  (`staged` shows only with both on). **Update now** (the staged row and tile) is `market.update`: it stops a running plugin and starts the new
  version. **Keep:** the staged copy goes, `skipped[id] = version`, no denied record; a newer version clears it; **Update anyway** is
  `force` and asks again. `keep` is **omitted when the installed version is revoked** (it cannot run): the prompt then offers "Don't allow" and
  "the plugin stays off until you do"; a revoked plugin's fix (an update on a revoked version) is `skipped`-proof (the page passes `force` for a
  skipped fix; Keep is meaningless there). A stale grant record of an id nothing registers asks as an install with no previous version; the
  record only decides the grant reset. Crash edges: the staged entry stores `prev` and `auto` before every swap; repair restores `prev`, never
  drops the parked `<id>.old` while a record write or identity read fails, and repaired automatic swaps post their notice.
  **Gap (open):** a *theme* update (`themeUpdate`) hands the newer package to `ThemePackages.addBytes`, which replaces any added package of
  that id with no author or name check against the installed one (values only, no code, no prompt; low risk). Decide in a later release or add the check.
- **Later fixes (2026-10-27).**
  - *A state.json that cannot be read is no `{}`.* `MarketStateFile.read()` reports `status` (`ok`, `missing`, `busy`, `quarantined`).
    `Installer.recover()` removes staging leftovers only on `ok` or `missing`; `busy` (Windows: another process holds the file after the
    ~250 ms retries) or `quarantined` (corrupt, moved aside) leaves the whole staging folder as it is, the parked `<id>.old` of a swap cut short
    at a start included (log `INSTALL staging_kept state_<status>`). `MarketClient.load()` does not read a busy file as "no block": the gate
    answers `none` (fail closed) until `state.json` reads, retried by `installGate()` at most once a second (`MARKET state_busy`). `Revocations`
    writes nothing (record, notices) until `state.json` reads, retried at every `apply()`; meanwhile the held catalog alone applies.
    `PluginUpdates` keeps a busy view only until the next look and writes no `staged`, `skipped` or `refused` from it; a look under a busy view
    drops, clears, fetches and applies nothing. A corrupt file moved aside reads as `missing` at the next start, so its leftovers go then.
  - *catalog.json is rewritten when it is not the held catalog.* The held catalog is reused for a head that names its hash only while
    `catalog.json` on disk matches the head's size and SHA-256; otherwise it is fetched again and committed, so a failed or lost write heals at
    the next check instead of leaving the next start without a cache.
  - *"Signed" means installed from the marketplace by identity.* A staged folder is swapped in, at a start and on Update,
    only while its device and inode are the ones `state.json` `staged` kept when it was staged and checked (`MARKET update_staged_replaced`;
    the entry goes and the update is fetched again; an entry written without an identity is not compared). After the swap a folder is
    `market` ("signed" in the prompt) while its device, inode and version match its install record. That is an identity, **not a content
    re-verify**: files edited inside the folder keep its inode, and a process running as the same user can rewrite the records too. The marker
    says where the folder came from; it is no defence against local tampering (nothing in the profile is).
  - *A future-dated head : recovery procedure, no client change.* The anti-rollback floor is the newest `generated` seen. A head signed
    with a clock far ahead would make every later head a `rollback`. Capping the floor at load (now + 1 day) does not recover (a correct head is
    generated before the client's now, so it stays below the cap) and any lower cap reopens rollback to older heads; refusing future heads ties
    trust to the user's clock. So the floor stays and the fix is on the signing side: the signer refuses a head more than 5 minutes
    ahead of its clock (`release-sign.sh` until 2026-11-20; since then only `eve-cyno/plugins` signs, whose `sign` job
    refuses such a head) and `index-build --resign` refuses when the head it replaces is not older than the signer's now. If a future-dated head was published
    anyway: (1) do not publish a head with a smaller `generated` (every client that saw the bad one would block installs, `rollback`); (2) sign
    each new head on a machine whose clock is set past the bad `generated` (for example `faketime`), with the usual lifetime, until real time
    passes it; (3) a user who must recover sooner deletes `<userData>/market/` (cache and state: the next check starts from the live head;
    recorded revocations are lost until that check).
  - *A reviewed update that does not end installed takes its grant back first.* `PluginRegistry.replaceFiles` takes `failed`, run
    before the old version starts again (and before an `activate` waiting for the swap goes on) when the swap threw or the registry refused the
    new folder; `PluginUpdates.swapIn` passes the grant undo there. Before, the old version's restart read the new version's grant and could fire
    the grant reset on its own data (v1 provides a service, v2 sees names: proven by `PU-reviewed-undo`, three cases).
  - *Known limit: the review at a start does not see service providers.* `applyStaged` runs before any plugin is registered (
    the old version never starts), and the service broker learns providers at registration, so a staged update whose only change is the provider
    of a service it consumes is applied without review (no "Keep <old>"). There is no bypass: the activation's `ensureGrant` sees the real
    provider and asks; a denial leaves the plugin off, and the broker never routes a call to a provider the grant does not name. Knowing providers
    earlier would need a second discovery pass of every root with the registry's admission rules (not cheap).
  - *updates.json is read on change only.* `updatesCheckOn` stats the file and reads it again only when its mtime or size changed; a
    read that fails (EBUSY) after one succeeded keeps that value, so rows no longer flicker to "off". Before any successful read a busy file is
    still off (fail closed).
  - *Gestures.* `updates.setAuto {on: true}` and `updates.setCheck {on: true}` need the user's gesture, as `market.setAutoPlugins
    {on: true}` (each starts downloads or requests); off needs none. The Updates page calls them from a click or a key, so it always has one.
    `updates.downloadNow`  and `updates.restartNow` need one always.
- **Marketplace page data.** Cards and pages show the listing's permissions as plain words (`permLines`, with provider names for services) and
  short tags (`permTags`: "all characters", "2 scopes", "1 host", "AI"; empty = "no permissions"). The page says "Asks only for what is
  listed here"; the listing carries no `background` or `contributes`, so the **install prompt can show a line the page does not** (read the
  prompt; the neutral copy has no design drawing, divergence.md). The catalog carries no theme count: a theme package reads "Theme package" until
  it is added, then "Theme package · N themes". `market.report` opens the fixed Discord invite and names no plugin; `market.openSource` accepts
  only a catalog entry's `id` and opens its `https:` source (host, no credentials) in the browser. Entry points (top bar, rail, "Add plugin"
  tile, empty Home's button, palette) show only while `market.visible` (a verified list is held).
- **Reserved names and the author marker.** `foldName`: NFKC, lower case, each code point through the confusables table (713
  prototypes, `confusables.gen.ts`, Unicode 18.0.0 data; the Unicode License v3 notice is in `NOTICE`), lower case again, `[a-z0-9]` only. The build
  differs from the design's wording in three accepted ways: an own-case table lookup after NFKC,
  marks dropped via NFD, and several OR-ed readings of each text (four, `names.ts` `readings`); `l` counts as `i` in the reserved forms and
  small capitals read as capitals. Reserved: a folded name equal to the fold of `EVE-Cyno`, `Settings`, `Characters`, `Marketplace` or
  `Home`, or containing the host's mark (`/evei?cyno/`); an author containing the mark is allowed only for bundled plugins and `firstParty`
  listings (`firstParty` counts only for a marketplace source). **Cost:** a real name that contains the mark in a longer word ("Steve Cynon") is refused (a
  deliberate choice); "Horne" (`rn` read as `m`) stays allowed (still undecided). Applied at the catalog (dropped listing), at install
  (`reserved_name`) and at registration of an unmarked plugin in the installed root; `admitInstalled()` is the one shared helper.
- **Screenshots.** `ui-shots` now writes 132 PNGs. The marketplace part (`host/src/testmode-shots-b5b.ts`, run last, after the settings pages part) adds 40 (28 and the gallery's six states, wide and narrow: loaded, its larger view, no shots, off, one failed, and the larger view of a failed one) and
  draws from scripted host answers (`market.view`, `market.entry`, `market.updates`, `updates.app`, `home.list`, `plugins.list`; the product's own
  emitters of the events the pages follow are dropped meanwhile; no fake release server, no archive): the Marketplace list and a plugin page
  (wide, narrow), "not reachable", "not verified", an install running and failed (wide), a revoked plugin's page (wide, narrow), Settings, Updates
  (current wide and narrow, ready, problems, the plugins block), Settings, Plugins with update rows (wide, narrow), Home with an update tile
  and with revoked tiles (wide, narrow), the update prompt with Keep and the one for a copy that is not signed (wide, narrow), and the list, the
  Updates page and the prompt under Latte. The real flows (fake index, real prompt, real swap) are the `market`, `ui-market`, `ui-updates` modes.
- **Manual checks (marketplace work), done 2026-10-27.** Linux KDE with the test AppImage and `npm --prefix host run fake-market`; Windows where
  marked. **Marketplace:** no entry point without `EVECYNO_TEST_INDEX_URL`; with it browse, search, a plugin page, install with the "signed"
  prompt, uninstall, a theme package to Appearance. **Plugin updates:** a plain update applies and posts "<name> updated to <version>"; an
  escalating one shows Review, Keep keeps the old version running, "Update anyway" then Allow updates it. **Revocation:** the demo revokes a
  running plugin (disabled at once, one notice, the revoked tile with Remove, Enable refused; a fixed version lifts it). **Failure states** and
  an offline start: network off at start (cached list, "not reachable"), a tampered catalog ("not verified"), an expired head ("out of date"),
  "Check for updates" off. Also the Updates page (against the fake release server, Restart now relaunches once), the Windows install (update
  with Defender on, Restart now with the NSIS build, `test.ps1 -Gui`) and a signing check (one `sign` run with purpose `index`, key `F5F7F2E299DF08D4`,
  retired on 2026-11-20; nothing uploaded).
- **Not run on Windows yet (marketplace work).** (`selftest-install` now passes on Windows with no SKIP, and `IN-strict-resolved*` and `L-hardlink` pass there; measured 2026-11-06.) The case-folded path checks; the swap's rename retries with a scanner on (install and update with Defender on worked on 2026-10-27; whether a retry fired is not recorded); before the first `setCheck` of
  a run the market reads `updates.json` fail closed while the Updater treats a busy file as on (they can differ on a Windows `EBUSY` until the
  switch is touched). Behaviour left as built: the first `setCheck` of a run always notifies once (one harmless extra check or abort); a
  user's own Update or Install continues when "Check for updates" is switched off (only automatic downloads are aborted); `records.get` cannot
  tell a busy records file from a missing record (`prev` is saved as null in that case).
- **Passed on Windows on 2026-10-27:** the Windows legs of `market` (in-Electron index client, zip reader, in-process install), `ui-market` and `ui-updates` in a manual `test.ps1 -Gui` run, and Restart now with the NSIS build (`--force-run`) by hand.

### Headless GUI tests (Xvfb + openbox)

`scripts/headless.sh <command...>` runs a command on a private X display, so a GUI test never opens a window on the desktop you
work on. It picks a free display number in 90-199 (skipping any with a `/tmp/.X<n>-lock`), starts `Xvfb :<n> -screen 0 2560x1440x24
-crtcs 1@2560x1440 -nolisten tcp` (`-crtcs` only when Xvfb lists it: 26.1 gives the RandR monitor 1280x1024 otherwise) and `openbox`, waits until both answer (`xprop -root`, `_NET_SUPPORTING_WM_CHECK`), prints `HEADLESS :<n>`, runs the
command with `DISPLAY=:<n>` and `EVECYNO_HEADLESS=1`, and stops exactly the command, openbox and Xvfb it started (on exit, Ctrl+C, TERM or HUP, with a bounded wait for the command first)
(the exit code is the command's). It also sets `EVECYNO_HEADLESS_XVFB_PID`; `test.sh` runs the GUI group on `EVECYNO_HEADLESS=1` only when `$DISPLAY` is one of the runner's displays (:90 to :199) and that PID is a live process named `Xvfb` that is named in the lock of `$DISPLAY`, so a stray `EVECYNO_HEADLESS=1` is refused. The session D-Bus stays, so the test-run keychain service (`eve-cyno-desktop-test-run`) and the tray behave as on the desktop.
Needs `Xvfb`, `openbox` and `xprop` (and `xdotool` for the pointer step below); Linux only.

```
scripts/headless.sh npm --prefix host run test:ui-shell
EVECYNO_SKIP_CLIPBOARD_GUI=1 ./test.sh --headless     # unit group, then the whole GUI group on one headless display
```

Profiles are per checkout: a `--test=` run without `EVECYNO_TEST_USER_DATA` / `CYNOD_DATA_DIR` uses
`<tmp>/eve-cyno-desktop-test-<first 8 hex of sha256(host/ path)>/{electron,cynod}`, so two worktrees never share an Electron profile
(and its SingletonLock) or a cynod data dir. `test.sh` keeps its own `tmp/` profiles. Two modes of ONE checkout share that profile (and its SingletonLock) and `host/dist`
(every `npm run test:<mode>` rebuilds it), so they cannot run side by side by default: use separate worktrees, or run
`npm run build:test` once and start each `electron . --ozone-platform=x11 --test=<mode>` with its own `EVECYNO_TEST_USER_DATA` and
`CYNOD_DATA_DIR`. A test build started without `--test=` uses its own persistent profile instead
(`<appData>/eve-cyno-desktop-test`, see "Where each build keeps its data").

The first-run wizard is off in a test build outside the modes that ask for it. `EVECYNO_TEST_ONBOARDING=1` in the environment turns it on for a
hand-started test build (e.g. the test AppImage; for a first-run state, a fresh `EVECYNO_TEST_USER_DATA`); a product build ignores the variable.

The runner starts openbox with `--sm-disable` and runs it and the command without `SESSION_MANAGER` and `WAYLAND_DISPLAY`, so
nothing joins the desktop session. The session D-Bus is kept on purpose: a mode's tray icon still shows on your panel while it runs.
(The packaged `appimage-debug-refused` and `quit-signals` starts are the exception: their bus address leads nowhere, see "Packaged hardening".)

Differences from the real (KWin) desktop, and what the tests do about them:

- `ui-pin` needs KWin's window layering: under `EVECYNO_HEADLESS=1` it logs `SKIP ui-pin: ...`, and `test.sh` counts it as a skip.
- Xvfb parks the pointer at the screen centre, where it sits on a toast and holds it open (hover pauses the timer). The runner moves
  it to the top left corner.
- openbox is not a compositor and has no tray host; the tray mode only needs the StatusNotifier D-Bus side, which the session bus provides.

## Files capability (API 1.1.0)

`eveCyno.files.saveText` / `openText` (and, from 1.13.0, the stream save below) (`host/src/files.ts`, `host/src/hostapi/filesmethods.ts`), behind the `files` permission (a grant
flag). The plugin docs are `FilesNamespace` in `packages/plugin-api/src/index.ts` and the README's "Files (1.1.0)" section.

**Limits.** Text only. At most 1 MiB (`FILES_MAX_BYTES`) as UTF-8 each way, measured on the UTF-8 bytes of the text itself
(`Buffer.byteLength`), not its length. The 2 MiB envelope of one call (`sizecap.ts`, in the preload and again in the dispatcher) is checked
first; it counts a string by its UTF-16 length, which is never more than its UTF-8 bytes, so it never refuses a text the 1 MiB rule accepts
(`F-envelope-never-first`). A lone surrogate in `text` is `bad_params` (UTF-8 cannot hold it; a write would silently turn it into U+FFFD).
`extensions` (save and open): 1 to 4 of the data allowlist `FILES_EXTENSIONS` (`json txt csv md xml yaml yml log`, lower case),
duplicates dropped, default `["txt"]` (a plugin must not get an executable file written with one click on Save;
`cmd`, `bat`, `ps1`, `vbs`, `js`, `hta`, `url`, `lnk`, `desktop`, `html`, `svg`... are `bad_params`). `suggestedName`: the host's one
display-text rule (`isDisplayText`, 64 code points: a character outside the BMP counts once), none of `/ \ : * ? " < > |`, no leading
dot, no trailing dot or whitespace (Windows drops trailing dots and spaces, so `a.json   .cmd.` would really end in `.cmd`), not a Windows
device name (`CON PRN AUX NUL CONIN$ CONOUT$ COM0-9 LPT0-9`, also with the superscript digits 1-3; the part before the first dot, trailing
spaces dropped, any case: `NUL.tar.json` is the device). Its own extension, the part after the last dot, must be ASCII and on the
allowlist in any case (`a.JSON` passes; `a.json.cmd`, `layout.json` + spaces + `.cmd`, `v1.2` do not). A name with no dot gets
`.<first requested extension>` before it goes to the dialog. The user can still type any name in the dialog: that is the user's choice.

**Gesture rule.** `OsServices.mainCredits` is a second `GestureCredits` store, granted only by the `input-event` of a plugin's main page
(the same `GestureSource`: a mouse press or a non-repeating key press). A main-page press grants one credit in both stores; a thumbnail
click (the slot view), a hotkey press (`HotkeyService`) and a press in an overlay page grant only `credits`, so they never open a dialog. A
credit lasts 1000 ms. The order inside each call is fixed: the page (an overlay page is `not_permitted`, nothing
spent), `mainCredits.has`, a dialog of this plugin already up (`rate_limited`, the credit is kept), `consume`, `overlays.hideAll('files')`,
the dialog, the IO, and `restoreAll('files')` in `finally` (also after a dialog or IO failure). `pick` runs before all of it, so a bad
param never costs a credit. `resetPlugin` (reload, crash, stop) forgets the plugin's `mainCredits`; the "dialog up" mark stays until that
dialog closes, so a reloaded page cannot open a second one meanwhile. A plugin with a dialog up counts as held (`PluginHost.isHeld`), so
it is not suspended for idleness while the user is in its dialog. `hideAll` hides every plugin's overlays (reference-counted per reason:
two plugins' dialogs restore once both are closed).

**No paths.** The plugin gets `true`/`false` or the text/`null`, and fixed error messages. The host log gets codes only
(`files: save failed (ENOENT)`, `files: read failed (EACCES)`, `files: save timed out`, `files: the dialog failed`); a dialog's own error
text is never logged.

**IO.** A save goes through `writeFileAtomicAsync` (`atomicfile.ts`): the scheme of `writeFileAtomic` (a temp file next to
the target, mode 0600, `O_EXCL | O_NOFOLLOW`, fsync, rename over the target, on Windows retried while a scanner holds it, then a directory
fsync, not on Windows) with promise-based fs calls, so a slow USB stick or a dead SMB share never freezes the main process
(`F-save-yields`); the synchronous `writeFileAtomic` stays for its other callers. The IO of one call (save or read, not the dialog) is
bounded by `FILES_IO_TIMEOUT_MS` (30 s): then `unavailable`, the overlays come back and the dialog mark is released, so a
hung mount cannot leave the overlays hidden or the plugin `rate_limited`. The hung fs call itself cannot be cancelled: it holds a libuv
thread until the OS gives up, and a write that lands late still replaces the file atomically although the plugin was told `unavailable`. So on Linux the saved file is owner-only
(0600), and a target that is a symlink is replaced by a regular file (the link's target is not written). The bytes are the text as UTF-8,
no BOM, the line endings as the plugin wrote them. An open uses a non-blocking `open` (a FIFO with no writer does not hang the main
process), refuses anything but a regular file (`unavailable`), refuses a size over 1 MiB before reading and reads at most 1 MiB + 1 byte
(a file that grows meanwhile is still `too_large`), then decodes strict UTF-8 (`TextDecoder` with `fatal`: invalid bytes, overlong forms
and encoded surrogates are `unavailable`).

**Stream save (API 1.13.0).** `files.beginSave` / `writeChunk` / `endSave` / `abortSave` (`FilesService`, `files.ts`),
no new permission and no new consent text: it is the `files` grant. `beginSave` is `saveText`'s dialog path (`withDialog`: main page, one gesture,
one dialog, overlays hidden while it is up); then the chunks go over the same call channel, so no MessagePort crosses the preload (the answer of
a chunk is empty). **Caps (decided here): a chunk is at most 1 MiB (`FILES_CHUNK_MAX_BYTES`, `too_large`, stream stays open); a stream is at
most 512 MiB in all (`FILES_STREAM_MAX_BYTES`, `too_large`, stream closed and removed).** The earlier design called the total a proposal and the spec
says 512 MB; we use 512 MiB. The bytes go to `<target>.<pid>.<random>.tmp` (0600, O_EXCL, O_NOFOLLOW) beside the target, are
fsynced and renamed (`renameWithRetryAsync`) on `endSave`; the final path is touched by that rename alone. The temp file goes on `abortSave`, a
write error, over-cap, a write over `FILES_IO_TIMEOUT_MS`, a failed rename, and `FilesService.forget` (called from `PluginHost.stop`, which
every stop, reload and crash restart runs; a dialog still open at that moment opens no stream). One stream per plugin; one call in flight
per stream (`rate_limited`), which is the backpressure: the host holds one chunk, so memory is flat (`S-100MB-flat-memory`: 100 x 1 MiB, rss
and arrayBuffers +0 MiB under the 2 GiB cap). `FilesService.busy` is true while a stream is open (no idle suspension). Not covered: a kill -9 or
power loss of the host leaves one `*.tmp` beside the target (the same as any crash-safe write); the user may delete it. **Storage finding:**
a stream chunk is bytes and the call envelope counts a typed array in bytes (the whole buffer behind the view), so the envelope is exact for
it; `saveText` already measures UTF-8 bytes itself (`V4-text-in-bytes`). The envelope's UTF-16 count for plain strings (`sizecap.ts`, copied
into the preload) is global to every API and is not changed here; a change there needs `selftest-preload`'s table and is a separate item.
Tests: `host/src/selftest-filesstream.ts`.

**BOM and line endings (Windows).** One leading UTF-8 BOM (EF BB BF) is dropped on open, so a file from Notepad's "UTF-8 with BOM" reads
the same as plain UTF-8 (the Notepad default since Windows 10 1903). Notepad's "Unicode" (UTF-16 LE, BOM FF FE) is never valid UTF-8 and is
refused `unavailable`; an "ANSI" file with bytes over 0x7F almost always is refused too (a rare byte run that happens to be valid UTF-8
is read as that UTF-8). Plain ASCII reads the same in every one of these encodings but UTF-16. Line endings are never converted either way: a file edited on Windows usually
comes back with CRLF (`\r\n`), and a file the plugin saved with `\n` stays LF on Windows (Notepad shows LF files correctly since Windows 10
1809). JSON parsing is unaffected (`\r` is JSON whitespace); a plugin that splits lines should split on `/\r?\n/`.

**Dialogs (main.ts `electronFileDialogs`).** Electron's `dialog.showSaveDialog` / `showOpenDialog`, title `<plugin name>: Save file` /
`<plugin name>: Open file`, default folder the user's Documents (`app.getPath('documents')`), the save name `suggestedName` (with its
extension added when it had none), one filter of the requested extensions (`*.json, *.txt`), `showOverwriteConfirmation` for GTK. The parent is the main window while it is shown
(visible and not minimised); otherwise the dialog has no parent.
- Windows: a dialog with a parent is modal to that window and owned by it: it stays in front of the main window, the main window takes no
  input while it is up, and it is hidden when its owner is minimised. That last fact is why a minimised or hidden main window is not
  used as the parent (the dialog would be invisible and the plugin `rate_limited` until it is found). Pop-out windows and the overview
  stay usable while a dialog is up; another plugin may open its own dialog then (the limit is one per plugin).
- Linux: Electron shows the desktop's file chooser (the XDG portal's where the session has one, else GTK's) transient for the parent.
  Whether the dialog adds the filter's extension when the user types a name without one is the dialog's own behaviour; the host does not
  check the extension of the path the user picked (the user names the file; only the plugin's proposal is checked). The overwrite
  question is the dialog's.
- Not checked by an automated test: the real dialogs, their parenting and the Documents default (manual check on KDE and on
  Windows). No automated test opens an OS dialog.

**Seam and tests.** `HostOptions.fileDialogs` (`plugins.ts`): main.ts passes Electron's; without it both calls fail `unavailable` after the
gesture is spent. `FilesService`'s `io` and `ioTimeoutMs` are the IO seam (a test passes an IO that never settles and a 40 ms limit).
`selftest-files` (F-*: fake dialogs, credits and overlays, real files in a temp folder, no path in any output; `F-one-main-grant` reads the
source: exactly one `mainCredits.grant(` outside the test modules, in `plugins.ts` inside `if (main)`, and only `os.ts`, `plugins.ts` and
`files.ts` name the store);
`selftest-namespaces` `N-implemented-wired` (every implemented namespace but `host` has a preload table entry and a dispatcher method, and
PluginHost calls the register functions); `--test=files` (`testmode-files.ts`, FI-*: the multiclient fixture copied with `files: true`
added at copy time and once without, scripted dialogs answering a path in a temp folder, real `sendInputEvent` clicks into the main view
and into an overlay page). `test.sh` runs it as the GUI step `files`; `test.ps1` adds `files` to `$GuiSteps` (not verified on Windows).

## Multi-client plugin: demo and ten-client end-to-end

**Demo with the real plugin.** `--test=multiclient-demo` runs the fixture by default (unchanged: it is what the `budget` step measures). With
`EVECYNO_DEMO_PLUGIN=multiclient` it loads the built plugin (`plugins/multiclient/dist/dev.evecyno.multiclient`, made by
`node plugins/multiclient/scripts/build.mjs`) instead; without the build it ends with `TEST_FAIL plugin not built`. The plugin's own profile decides what it
registers, so on a first start the line is `DEMO_READY overlays=<n> slots=<n> hotkeys=0` (the fixture says one chord per client). It prints
`MAIN_PID`, `DEMO_BASELINE`, and after 10 s `DEMO_READY`, then runs until it is killed; no names are printed. The demo's main window stays hidden.

*Linux* (KDE with real EVE under Proton, or the fake clients of "Reproducing the measurement"):

```
node plugins/multiclient/scripts/build.mjs
EVECYNO_DEMO_PLUGIN=multiclient npm --prefix host run test:multiclient-demo      # leave EVECYNO_DEMO_HOTKEY_PATH unset
```

The demo uses throwaway data under the test profile, so settings changes made in it are not the installed app's. For the installed dev build use the
developer setting instead (manual check: pick `plugins/multiclient/dist/dev.evecyno.multiclient`).

*Windows 11* (a manual procedure, **not yet run**: nothing below was executed on Windows):

- A checkout of the Windows test machine, made in the desktop user's own session. Build over ssh: `npm --prefix host ci`, `npm --prefix host run build:test`,
  `node plugins\multiclient\scripts\build.mjs`.
- A scheduled task with `/IT` (the interactive desktop session) runs `npm --prefix host run test:multiclient-demo` with
  `EVECYNO_DEMO_PLUGIN=multiclient` and `EVECYNO_DEMO_HOTKEY_PATH` unset; its output goes to a file that is read back over ssh. The tester then works with
  the real clients.
- Non-GUI: `powershell -NoProfile -ExecutionPolicy Bypass -File test.ps1` over ssh must be green (`plugin-multiclient` included).
- GUI group: `test.ps1 -Gui -Only files` through the scheduled task. The GUI steps `multiclient`, `multiclient-plugin` and `multiclient-e2e10` skip on Windows
  (they need the fake EVE and `xdotool`); `test.ps1` lists `multiclient-e2e10` last in `$GuiSteps`.

**Fake EVE control file.** `tools/fake-eve` takes `--control=<file>`, polled every 200 ms. The only command is `restart <pilot>`: that window is destroyed and,
600 ms later, a window with the same title opens at the same spot (a client closed and started again: a new X window id, the same character key). Any
other line is ignored with `CONTROL ignored: ...`; neither message carries a pilot name. The file is renamed away before it is read, so a command runs once.
The new window has no Steam/Proton class (Electron sets none): the test mode gives it one with `xdotool set_window`, as `test.sh` does for every fake window.

**Step `multiclient-e2e10`** (`test.sh`; runs under `--headless` too; skips on a real desktop while an EVE client is open; `test.ps1` skips it). Its own
fake EVE (`P01..P10`, the Steam class, a control file) and two legs, each with its own app profile:

1. `--test=multiclient-plugin` with `EVECYNO_MCP_CLIENTS=10` and `EVECYNO_MCP_CONTROL=<file>` runs the `MC10-*` checks against the real plugin:
   `MC10-ready` (10 overlays and 10 slots, every overlay live with its slot, all inside one 20 s budget counted from the start of the check; the plugin is already loaded then), `MC10-cycle-all` (an empty group on `Control+Alt+Shift+F9`: ten presses visit the ten clients once each in
   window-id order), `MC10-activate-each` (`Control+Alt+Shift+1..9,0`), `MC10-restart-rebinds` (control file `restart P07`: new window id, same key, overlay live again at the
   same spot, its chord works; unknown lines change nothing), `MC10-char-switch` (a window renamed to another character whose layout is stored: its overlay opens at its spot, the
   old character's overlay is closed with no slot), `MC10-layout-per-active` (perActive: after activating client 1 and then client 5 all ten overlays are at the stored layout of
   that client, read from the host), `MC10-export-import-other-profile` (all ten layout entries equal after export, a new profile and import), `MC10-no-names` (no pilot name,
   including the character of the switch check, in the run's stdout and stderr or in the app log file written during the run). Per-check times are printed as `INFO`.
2. `--test=multiclient-demo --hidden` with `EVECYNO_DEMO_PLUGIN=multiclient`: `DEMO_READY overlays=10 slots=10 hotkeys=0`.

`EVECYNO_MCP_ONLY=<check>[,<check>]` runs single checks (a filtered run prints `TEST_PARTIAL` and ends in `TEST_FAIL` by design).

**Finding: the host's 100 calls a second per plugin.** The registry gives each plugin a token bucket of 100 calls, refilled at 100 a second, shared by all its pages.
With ten overlay pages and the main page, one change (an activation cost about 50 calls before the final fix, 5 since, see below; a profile switch about 50) can empty it, and the plugin then gets
`rate_limited`. Measured in a ten-client run: 25 calls available right after a plugin start, 100 after 1.5 s idle, 12 right after two activations. Before the fix a
`place`, an `attach` or a storage call refused that way was lost: overlays stayed at their default spots after a profile switch and the settings view went read only.
The overlay page and the Store now ask again (doubling, jittered waits). A check that starts something big first waits until 50 cheap calls in a row pass
(`calm()` in `testmode-mcplugin.ts`).

**Cost of an activation (final fix, computed from the code and pinned by unit tests, not measured; the e2e10 mode has no call counter).** Every activation reaches
every overlay page twice: the host's `windows.changed` (the active flags in the list changed) and the main page's `state`. Before, each of those ran a full round
in each page, starting with `overlays.self()`: with ten clients 20 `self()` calls (40 when the host first reports no EVE window active and then the new one), plus
the press's `windows.list` and `windows.focus`, the main page's `overlays.raise` and two opacity updates, about 25 to 45 calls. Now a `state` whose active window
is unchanged is ignored, a changed one runs a light round (only the slot opacity, and only where it changes), and a window list in which this overlay's own
window (id, kind, key, size), slot and slot state are unchanged does the same. Geometry rounds (with `self()` first) still follow a `place`, a `bind`, a
`config`, a display or theme change, a slot state change, the pointer, a repoint and every retry. One activation with ten clients now costs 3 calls on the main
page (`windows.list`, `windows.focus`, `overlays.raise`; test `I2: an activation by a hotkey costs the main page 3 host calls`) and 2 in the overlay pages (the
opacity of the old and the new active overlay; none at opacity 1; test `I2: an activation across ten overlay pages costs 2 host calls`), so 5 in all; a hide
rule that hides the active client's thumbnail adds 2 visibility updates, and "layout per active character" adds a `place` round in each overlay whose spot
differs. The press keeps its fresh `windows.list`: the host answers it from a new sidecar snapshot, while the event list comes from polling and lags a focus,
so a fast second press read from the events would pick the same target again.
The main page's own start calls are asked again too: `windows.subscribe`, `displays`, `list`, `settings.get`, `overlays.create` and `hotkeys.register` use the
Store's backoff (`app/retry.ts`, 150 .. 2400 ms, jittered). A `register` still refused after it is made again after 5, 15 and 30 s; meanwhile the settings view
shows the waiting line, and only after the last one the `busy` line ("the app was too busy"), never "the system refused". A visibility update refused this way
asks for a later pass after the same backoff (bounded).

**Retries after `rate_limited`.** The overlay page keeps asking at a capped pace (the wait doubles up to 16 x 250 ms, with random extra; there is no
give-up), and never adds a round while its start is still asking by itself; `placed` is reported only once the wanted rect is applied. The Store asks storage calls
again (150 ms .. 2.4 s, jittered); a retrying write drops itself when its key was reset, cleared, deleted or written anew, and a delete is never retried over a newer
write. A snapshot reads at most 4 keys at a time. Hotkey presses ask `windows.list`, `windows.focus` and `windows.minimize` again (60 .. 480 ms) but only inside 900 ms
of the press: the host answers `rate_limited` before it looks at the press's gesture credit (credits last 1000 ms, `host/src/gesture.ts`), so the credit is kept.
Known gap found in a manual check: a press whose calls stay refused for more than 900 ms is dropped (nothing is focused); the next press works. Since the final fix
cycling alone no longer empties the budget (5 calls per activation, so about 20 activations a second; the host drops a repeat of one chord inside 250 ms), so
this needs something else that spends dozens of calls at that moment: a plugin start or reload, a profile switch or an import with ten overlays.
Parked, not fixed: the ten-client grid of `MC10-layout-per-active` and `MC10-export-import-other-profile` assumes a large primary display (two rows of five rects
down to about 700 px and 1500 px across); an installed app running on a real desktop next to the step is not considered (the step skips only when an EVE client is
open); `MC10-char-switch` accepts the old character's overlay as absent or closed without a slot.

## Game events (API 1.2.0)

`eveCyno.gamelog` (`subscribe`, `characters`, `onEvents`) behind the `gameEvents` permission (a grant that lists families: `combat`, `ewar`, `mining`, `notice`). The plugin docs
are `GamelogNamespace` in `packages/plugin-api/src/index.ts`; the user-facing text is "Game events" in `docs/user-guide.md`.

**Data path.** `cynod` (`cynod/internal/gamelog`) polls the Gamelog files, runs the English `Parser` once per line (the sidecar parses, the host never sees a raw line for this
namespace) and sends `gamelog.event` (JSON v1, `wire.go`) next to `gamelog.line`. The host's hub (`host/src/gamelog.ts`) keys each event (`key` = the per-plugin HMAC of the Listener
name, the function `characterKey` in `host/src/windowsview.ts`), filters by the page's families and the grant, applies the names rule and sends batches to each page over its
own port. Never forwarded: unknown lines, raw text, the generic notify text, system and station names; `Notice` is the typed markers `Jump`, `Dock` and `Undock` only. `characterId`
only for a vault character the grant allows (the windows rule); a character outside the vault still gets events, keyed.

**Where the files are.** Windows: `Documents\EVE\logs\Gamelogs` (the Documents folder from the OS, which follows a OneDrive redirect). Linux: the same folder under the Proton prefix
of EVE's Steam app 8500 (`.../steamapps/compatdata/8500/pfx/drive_c/users/steamuser/Documents/EVE/logs/Gamelogs`) or the home folder; `EVE_LOGS_DIR` points at another logs
folder (the tests use it). The tail starts at the end of the files that exist at its first poll; a file that appears later is read from byte 0. The file list is refreshed at most
every 2 s, so a new session file is noticed up to 2 s late.

**Limits.**
- Batches: one every 250 ms per page, at most 4 a second, at most 500 events each. More than 500 in a window keeps the newest 500 and counts the rest in `dropped`.
- The hub rebuilds every event field by field (`pickWire`): an event with a string longer than 128 characters, an unknown kind or enum value, or an extra key is dropped without a message.
- `cynod` queues events for the host in a bounded queue (`logQueueMax` 4096). When the host is slower than that, live events are dropped with a message on `cynod`'s stderr and no marker:
  `dropped` counts only the host's own cap, so it is a lower bound.
- `characters()` lists at most 500 characters; `parsedShare` is the share of the last 200 event lines the parser recognised (1 with none), with `eventLines` as its base. Lines without a
  timestamp are not counted.
- Names, the privacy rule as amended for chat: A plugin that can send data out gets chat only when it is built in, only from channels the user picked; other players' names in a line reach it, and it keeps them in its page. Everywhere else the rule stands as it was.
- Names: a plugin without data-out (no `network`, services, `ai` or `account`) gets `entity` as written; every other plugin gets `entityIsPlayer` and `entityRef` (a per-page counter that resets on reload; the table is cleared past 10 000 distinct entities and numbers are never reused). `ctx.granted` is the page's own fixed copy; every grant change reloads the plugin (loader revoke/allow, restart, `runtime.stop`, `gamelog.forget`, `batcher.stop` drops pending batches), so a plugin that gains data-out loses the page and its subscription. The `sendsOut` check made for every event is defense in depth. Structures count as player-owned.

**Replay.** `subscribe({ replay: 'session' })` asks `cynod` for the current session's history, for that one page only (`gamelog.replay` in `cynod`, at most the last 32 MiB of each session
file, `ReadPrefixLines`). Each tailer marks a cut when it snapshots its offsets; a live event before the cut is already in the replay and is dropped for that page. The page's live events are
held until the replay ends (at most 20 000, the oldest beyond that are counted in `dropped`), then they follow without the `replay` flag. The replay is paced like live events (a batch of at
most 500 every 250 ms) and is not subject to the 500 cap. It ends with a batch carrying `replayEnd: true`, also when it times out (60 s) or `cynod` cannot replay, so `replayEnd` never
promises a complete history. One replay per page at a time. A session file that rotated out between the subscribe and the cut is in neither the replay nor the live events.

**Tail lease.** `cynod` has one client, the host. `TailLease` (`host/src/taillease.ts`) holds the union of what the open pages need and sends `logs.stream {lines, events}` only when that union
changes (`logs.subscribe` wants `lines`, `gamelog.subscribe` wants `events`; closing the last page sends the all-false stop). A restarted `cynod` tails nothing, so `cynod.started` sends the union
again. A subscribe holds the plugin awake as `logs` does. After `CYNOD_GAVE_UP` a subscribe still succeeds and no events arrive.

**Phrase status.** The English wording is in `cynod/internal/gamelog/wording.go`; `EnglishPhrases` in `phrases.go` says for every phrase id whether a real log has shown it (VERIFIED) or not
(UNVERIFIED). A status that depends on an unverified phrase stays off by default. Unverified at the time of this entry: `RemoteRep.hull`, `RemoteRep.in.hull`, `MissOut.plain`, `MissOut.group`,
`NeutIn.by`, `StopHoldFull.orehold`, `StopDepleted.old`, `StopTargetLost.deactivates`, `Notice.Dock`. `TestUserGuideListsUnverified` (`cynod/internal/gamelog/docs_test.go`) fails when the user guide's
"Game events" section lacks an unverified id or lists a verified one, so the guide follows the table; it reads `docs/user-guide.md`, which is outside the Go module, so `go test` may serve a cached
result after only the guide changed: run it with `-count=1`.

**What real logs showed** (a scan of 258 Gamelogs of one player's machine and extra test captures, 22-29 Oct 2026; raw files never enter the repo):
- English clients only; other languages parse to nothing (hence `parsedShare`). Gamelogs need no in-game setting.
- A player is `Name[TICKER] - Ship - Module` or `Name[TICKER](Ship)`; a structure is `Owner - Name 0514[TICKER] - Type`. The parser cuts the entity at the first `[TICKER]`.
- Neut direction is not in the words: the same wording appears for both directions and only the raw colour differs (`0xffe57f7f` for an incoming neut), so `cynod` reads the colour before it strips tags.
- Web, target painter, sensor dampener and tracking disruptor were not seen in any of the 258 real Gamelogs nor in the test captures on 2026-10-29 (each was activated against another client and nothing was logged; failed jam attempts produced no line). The status cannot be shown.
- `Dock` was never seen; only `Undocking from ...` and `Jumping from A to B` are logged, so `Notice.Dock` is UNVERIFIED and probably never arrives.
- Ice mining: a real Blue Ice IV-Grade line was seen on 2026-10-29 (test capture 9): `You mined 1 units of Blue Ice IV-Grade` and `Additional 1 units depleted from asteroid as residue`, the same shape as ore, so the verified MiningYield id covers it. A critical hit on ice has not been seen (its shape is unverified; the ore critical `Critical mining success! You mined an additional N units of <ore>` is verified).
- Mining stop lines are `Your <miner> has completed operations. Ship's cargo hold is full.` and the two `deactivates as ...` forms. `Targeting attempt failed as the designated object is no longer present` also
  happens in combat, so a state machine must not read it as "mining stopped" unless the character mined shortly before (a design rule).

**Test mode.** `--test=gamelog` (`host/src/testmode-gamelog.ts`, `npm --prefix host run test:gamelog`; `test.sh` step `gamelog`, also under `--headless`; `test.ps1` step `gamelog`, through `FakeEveStep`). The step starts its own fake
EVE (`tools/fake-eve`, one pilot `P01`, `--logs`, `--control`) and gives the mode `EVECYNO_GLT_CONTROL` (the control file), `EVECYNO_GLT_PILOT`, and `cynod` its own `EVE_LOGS_DIR` and `CYNOD_DATA_DIR`
(no vault). The new fake-EVE control command `log <pilot> <body>` appends `[ <EVE time now> ] <body>` to that pilot's Gamelog; a line it cannot place is ignored with a message that holds no name. Two
fixture pages (`dev.evecyno.test.gamelog`; a copy with `network` patched into its manifest) check the checks `GLT-namespace`, `GLT-live-event`, `GLT-names-rule`, `GLT-replay`, `GLT-tail-stops` and
`GLT-no-names`. A test hook, `PluginHost.tailWant()`, reads the lease. The mode prints counts and codes only; its fixtures use invented names (`Test Pirate[BAD.]`).

**Windows.** The pure parts (`cynod/internal/gamelog`, `cmd/cynod`) passed `test.ps1` over ssh on a Windows 11 checkout at an early stage of the work; the only failures there were `internal/x11` (not part of this feature) and a
checkout made without `.git`. The `gamelog` GUI step skips on Windows (it needs the fake EVE with a control file, as the multi-client steps do); no GUI run of game events was made on Windows. Open there: the
Gamelog folder through a OneDrive redirect, and EVE's file locking while a session file is written (the tailer only reads and polls).

## Mining Ledger

The plugin `dev.evecyno.miningledger` (`plugins/miningledger/`, its README is the user text and the layout). It is an extended first-party plugin, installed from the Marketplace: the app no longer ships it (`app-resources/plugins` holds the five built-ins only, so `isBuiltInPlugin` is false for it and it gets no built-in grants). It uses no new API: `gamelog` (replay), `dataapi`, `files`, `storage`, `characters`, `theme`. Engine `^1.4` because of `dataapi`.

**Grants and the accepted data-out consequence.** `gameEvents: ["mining"]`, `files: true`, `storage: { quotaMB: 1 }`, `network: ["https://data.eve-cyno.dev"]`, `characters: "all"`. No `esi`, no `logs`. `network` makes the plugin a data-out plugin, so by the names rule (see "Game events" above) it never receives `entity`; the ledger does not use it, which is why this is accepted. Character names come from the `characters: "all"` grant and, failing that, a name the user typed (kept in `storage` by event `key`); the label is otherwise `Client N`. The `miningledger-manifest` step of `test.sh` checks the grants.

**Prices.** Two `dataapi` tools, shapes read from the data API's OpenAPI on 2026-10-31, not from a live call: `get_average_prices` (one call per batch of up to 200 type ids) and `get_market_price` (hub jita, one call per type id). Calls run one at a time; `get_market_price` is paced to 4 per rolling 60 s (`MARKET_PER_WINDOW`, `PACE_WINDOW_MS` in `prices.ts`) because the live limit of 5 a minute is shared with other tools. A failed average call is retried every 60 s (`RETRY_MS`), at most 5 times (`MAX_RETRIES`), then waits for the Refresh prices button; a failed best-sell call only makes that type fall back to the average, with a note. Fetch rule: once after the replay ends (every ore the replay saw), later only for newly seen type ids, no timer. The cache (numbers and ids, with the fetch time) is in `storage`, validated field by field, and shown at once on the next start with "(cached)". Label rule: the line always says "fetched <age> ago" and never "live"; the average carries "Not a sell price."; the line turns amber when the age is over 2 h. A price of 0 or null is no price (a dash, never zero ISK).

**Replay is the only persistence.** The ledger subscribes with `{ families: ['mining'], replay: 'session' }` and rebuilds the session from the host's replay (see "Replay" above); the page shows Rebuilding until `replayEnd`, or until 20 s pass with no replay batch (`REPLAY_FALLBACK_MS` in `main.ts`). `storage` holds the basis, the names, the price cache and `baselineT` (set by Clear session; one millisecond past the latest event time, applied to replayed events too) and nothing else, so nothing is counted twice. Replay is not time ordered across characters, so the reducer is order independent (the session clock is a union of spans). A session file over 32 MiB replays only its last 32 MiB; the page has no note for that yet (one was planned; it is not built).

**Constants and where they are tuned** (`plugins/miningledger/src/ledger.ts`, all starting values, to be tuned on a real fixture): `STAGGER_MS` 3 s (the spec started at 10 s; a real staggered cycle of about 12.5 s chained a whole run into one volley at 10 s, 11.97 h against the old tracker's 17.27), `P0_MS` 180 s until two gaps are stored, bridge `max(2.5 x P, 90 s)` (`BRIDGE_FACTOR`, `BRIDGE_FLOOR_MS`), tail `1.25 x P` (`TAIL_FACTOR`), `PERIOD_WINDOW` 12 gaps and `MAX_GAP_MS` 10 min (P is the p90), session clock window `CLOCK_FREEZE_MS` 15 min, `MIN_RATE_MS` 60 s, `TARGET_LOST_WINDOW_MS` 10 s (a `TargetLost` stop counts only after a yield that recent; it is also logged in combat). The ledger has its own reducer and does not reuse `packages/gamelog-state/src/mining.ts` (two findings are open there). Two ISK/h counters: mining (clock = union of every character's intervals) and session (clock = union of 15 min windows after each event, from the first yield). Rows beyond the total use the character's own mining time for the first and the shared session clock for the second.

**English only, as the rest of game events.** Another language parses to nothing; the page shows "Game logs are in a language the ledger cannot read yet" when some character has at least 20 event lines and under 20 % parsed and none is healthy (`parsedShare`, checked after the replay and every 30 s while no character has produced a line).

**Export.** `files.saveText`, 11 columns in one long table (`session_start,character,ore,units,crit_hits,crit_units,m3,price_isk,value_isk,price_basis,price_as_of`), `(residue)` rows, `(total)` rows per ore, `(rate mining)` and `(rate session)` rows; formula-injection guard on text cells; RFC 4180 quoting.

**Unverified, and the captures that would settle them.** Ore names come from the SDE spelling (`ores.generated.ts`, from the Fuzzwork dump of 2026-10-31, SDE build 3662168, grade names in the `Veldspar II-Grade` style); a name the log prints differently is an unknown ore (units only). Still wanted, each a short capture of the Gamelog:
- Gas: one cycle of gas harvesting (units and the exact line); the table has the gas types (28) and no real line has been seen.
- A critical hit on ice (the ore form is verified, ice is not).
- The current hold-full line: fill a hold while mining and keep the line (`StopHoldFull.orehold` is UNVERIFIED in `EnglishPhrases`).
- The stop lines' exact punctuation (hold full, depleted, deactivates forms), so the parser and the ledger's stop rule agree.
Until then an unread stop line costs a little time (the interval ends by its tail) and an unread yield costs units.

**Test mode.** `--test=miningledger-plugin` (`host/src/testmode-miningledger.ts`, `npm --prefix host run test:miningledger-plugin`; `test.sh` step `miningledger-plugin`). It loads the plugin from its own temp root (a copy of the built folder), never from the app's bundled root. It starts its own fake EVE (two pilots, `P01` and `P02`, `--logs`, `--control`), a fake EVE-Cyno data API on 127.0.0.1 through the real `DataApiBroker` and the built plugin copied from `plugins/miningledger/dist/dev.evecyno.miningledger`; checks `ML-rebuild` (lines written before the page opens; the replayed totals must show, and the Rebuilding state is asserted only when the first poll catches it, a NOTE otherwise) and `ML-rate` (two clients at a 4 s cycle for 4 min, then silence; `data-rate-mining` within 1.5 % of the value computed from the same units and price, `data-rate-session` inside a bound on the elapsed time, not within 1.5 %). It needs a display, runs about 5 minutes, and prints counts and codes only. The pure parts are covered by `node --test 'plugins/miningledger/build/test/*.test.js'` (step `plugin-miningledger`). The step `miningledger-market` (`host/src/testmode-miningledger-market.ts`) drives its install, update and uninstall through the Marketplace pages of the real main window against a fake release server. `test.ps1` runs the build, the node tests and the GUI step through `FakeEveStep`; both Windows steps passed on 1 Nov 2026.

**A copy that no longer matches its install record (2026-11-20).** `InstallRecords.sourceOf` (`market/records.ts`) answers `market` only while the installed folder is the recorded one (device and inode) at the recorded version; any other copy is `manual`. `installedPluginRules` (`market/wire.ts`) then classes it as manual, and a manual plugin authored like the app's own is refused `reserved_author` (the author `EVE-Cyno`) at every start. The refused plugin is not registered, so Settings, Plugins shows no row for it and its Marketplace card shows Install (no Reinstall button). Clicking Install gets `busy` from `Installer.preconditions` (`market/installer.ts`), because the folder `<profile>/plugins/installed/dev.evecyno.miningledger` exists. The word "busy" is never shown: `renderer-src/market.ts` (~:606) draws it as the box "Checking the archive" (`mi-box-checking`, `renderer/host/index.html`) with a full progress bar. Recovery, read from that code and not run end to end: close the app, remove that folder (Linux `~/.config/eve-cyno-desktop/electron/plugins/installed/dev.evecyno.miningledger`, Windows `%APPDATA%\eve-cyno-desktop\electron\plugins\installed\dev.evecyno.miningledger`), start the app, install the plugin again from the Marketplace. The install writes a fresh record over the stale one (`records.set`). Removing the folder by hand touches neither the grant nor the plugin's stored data. No in-app recovery exists: nothing in the app removes a refused folder.

## Mining Overlay

The plugin `dev.evecyno.miningoverlay` (`plugins/miningoverlay/`; its README is the user text and the layout). An extended first-party plugin installed from the Marketplace like the Mining Ledger: the app does not ship it, it gets no built-in grants, and `scripts/set-version.mjs` does not bump it. Engine `^1.29`. Grants: `gameEvents: ["mining", "notice"]`, `overlays: true`, `characters: "all"`, optional `esi: ["esi-location.read_ship_type.v1"]`; no `network`, `files`, `hotkeys` or `notifications`, no storage quota (the default one). One overlay window (`type: 'list'`, click-through) on the primary display, placed from the settings and the height the overlay page measures; overlay pages are not zoomed by the text size setting.

**Move mode, opacity and any display (plugin 0.1.2; no host change).** The plugin owns the drag, the host only gets `overlays.update({ clickThrough })` and `overlays.setBounds`. Move overlay (main page) sets `clickThrough: false`, posts `{ t: 'move' }` on the bus and shows the overlay page's edit frame (a move bar with Done and a width grip on the edge away from the anchor); the overlay page posts `drag` messages (screen coordinates) and `done` back, and the main page turns them into `setBounds`. `setBounds` goes out at most once per 33 ms (`DRAG_RATE_MS`) and never with a call in flight; the end sends the held rect (only when no `setBounds` is in flight after waiting at most 2 s, `SETTLE_MS`; a call that never settles is given up), then saves `display` (id and bounds of the display under the pointer) plus the corner and offsets from `toPlace` in one patch. A drag with no message for 10 s ends like an end message; move mode with no drag message for 60 s ends itself and restores `clickThrough: true`, as do switching the overlay off and the overlay closing. The restore is awaited and retried (`RESTORE_BACKOFF_MS` 250, 750, 2000 ms, 4 tries); if all fail the Move field's help line shows an error (`mo-help` text swapped, no new class) and the button stays on Done moving as the retry. One `ending` flag covers the whole end, so a second press cannot start move mode again meanwhile. Any display needs no host change: `checkBounds` accepts any rect with at least half its area on one display's work area, and the main page reads every display from `windows.displays()`. Settings are v2 (`display`, `opacity`; v1 reads as primary display at 100 %); `pickDisplay` matches id and bounds, id, bounds, else `primary ?? list[0]`, without rewriting the settings. Opacity (20-100 %) is the plugin's own CSS alpha on the panel background: there is no host opacity API, and the host's `clickThrough` window flag is the only host input. Test mode check `MO-move` in `--test=miningoverlay-plugin`.

**Tables and their SDE build.** `src/tables/ores.generated.ts` and `hulls.generated.ts` are written by `scripts/gen-sde.mjs` from the project SDE, build 3687575 (2026-11-11), and committed. Ores: published types in category 25 plus group 711, compressed types left out, with `invTypes.volume`. Hulls: published ships with attribute 1556 `generalMiningHoldCapacity` above 0, 18 types. Gas and ice holds are not modelled. A regenerated table that changes a value (Retriever 27,500 m³, Venture 5,000 m³) fails `test/tables.test.ts` on purpose.

**The stall flicker test.** `test/flicker.test.ts` replays every session of `packages/gamelog-state/test/fixtures/mining-2026-10.json` through the plugin's driver and row mapping and counts rows that go from Stalled back to a working state. Real fleets retarget and unload silent for up to 161 to 169 s. The plugin's default extra wait is 150 s (set 2026-11-20; Multi-client keeps 0): with 0 the fixture flips rows 37 times in 17.3 mining hours (the control case, it proves the counter sees a flicker), with 150 s never, and a synthetic 30-minute silence after a steady 60 s cycle still reaches Stalled. A real stall shows 150 s later than in Multi-client. The plugin adds no hidden hysteresis; only the Extra wait setting hides a pause.

**The clock after the replay.** cynod replays the newest Gamelog of every character at any age. During the replay a key with no live line is read at its newest replayed line (the gamelog-state rule); once a batch carries `replayEnd`, such a key is read at the page clock: this PC's clock minus the lowest lag of the keys with a live line, or the PC clock when no key has one (as gamelog-state does with no events). So a week-old session reads as No data, "silent 10 min" (no tick, and an unlisted key's row goes), and a miner stalled before a page restart (an ESI Allow restarts it) shows Stalled. A PC clock ahead of EVE's while no key has a live line makes such a key's stall show that much earlier: with a 60 s cycle and the default extra wait (deadline 228 s after the last cycle) a miner between cycles shows no false Stalled while the offset is under 168 s. A replayed full hold is judged once, at the first read at the page clock: 10 minutes or more after its "cargo hold is full" line it is forgotten (No data; mining again starts from empty), younger it stays as a live one does.

**Perf rules.** R1: the main page posts to the overlay on a batch of events, a setting change, or the one-second tick, and the tick runs only while the overlay window exists and is visible and a row shows a seconds counter (Mining, Learning or Stalled). R2: the overlay page keeps one element per row and updates text and attributes in place, and the main page sets an attribute only when its value changes; no `requestAnimationFrame`, no interval, no canvas, no endless animation. R3: one overlay window, never one per character. R4: the main page posts nothing but the visibility message while the overlay is hidden, and the overlay page writes no DOM while its document is hidden. The perf step is `budget-mining-overlay` (ten fake clients mining, `--test=miningoverlay-demo`, real desktop only, `tools/measure/budget.sh <pid> miningoverlay`). Budget set 2026-11-23: start <= 248 MB, 20 s PSS <= 233 MB, CPU <= 35 %; with the NVIDIA driver mapped (`libnvidia-glcore`) the allowance is start +82, PSS +86, so 330 / 319 MB. These are measured-plus-margin values, not a design target. The demo prints `DEMO_BASELINE` after the plugin opened its overlay, so the start sample already holds the first shown transparent window (about +17 MB GPU, +11.5 MB renderer); the whole plugin build is 126 KB, so no memory cut is available. Measured on desktop `c8d2d078`, 2026-11-23, an RTX 4080 PC, one run at a time, each `DEMO_READY overlays=1 rows=10 clients=10`: RTX 4080 start 314/312/308 MB, PSS 300/300/296 MB; AMD iGPU via Mesa start 236/236/238 MB, PSS 218/219/220 MB; the laptop (Mesa) start 230-234 MB, PSS 218-223 MB. Base = the largest Mesa value (238 / 223) + 10 MB; allowance = the largest NVIDIA value minus the smallest PC Mesa value + 4 MB. The PC's Mesa runs map `libnvidia-glcore` in the main process as well and get the allowance; only a machine without the NVIDIA driver (the laptop) is held to 248 / 233. If the demo's `DEMO_BASELINE` ever moves before the overlay opens, re-measure and drop the profile (the full header is in `budget.sh`).

**Test modes.** `--test=miningoverlay-plugin` loads the built plugin from its own temp root against a fake EVE (three pilots) and checks the empty states, learning then mining, the one window and the rows; `--test=miningoverlay-market` drives install (the prompt with the optional ESI row, Allow with the scope on) and uninstall through the Marketplace pages against a fake release server; it has no update step. Both need a display. The pure parts run as `node --test 'plugins/miningoverlay/build/test/*.test.js'` (`test.sh` step `plugin-miningoverlay`).

## Abyss Overlay

The plugin `dev.evecyno.abyss` (`plugins/abyss/`; its README is the user text and the layout). An extended first-party plugin installed from the Marketplace like the Mining Overlay: not bundled, no built-in grants, not in `scripts/set-version.mjs`. Grants: `gameEvents: ["combat","ewar","notice"]`, `overlays`, `hotkeys`; no `network`, `characters`, `esi`, `files`, `notifications`, `clipboard`.

**Evidence and its limits.** One run of the game log (2026-11-23: three rooms, one English client, Windows, tier and weather unknown) and two overview screenshots; the findings are in `docs/spikes/abyss-gamelog.md` and the synthetic fixture is `plugins/abyss/test/fixtures/run-2026-11-23.ts` (anchors proven by `test/fixture.test.ts`). Ctrl+A on the overview gave nothing, so there is no overview copy. The log has no jump line inside the Abyss and no room-start marker the plugin can read (the two `N` lines at each first combat are unidentified; `markerOf` returns null in v1, the DR7 path is tested only). Not checked: other tiers or weathers, a second client, Proton, other languages, two consecutive rooms with the same type set. GNOME overlay stacking is not verified (as the Mining Overlay).

**Move mode, opacity and any display (plugin 0.1.2).** The same plugin-side design as the Mining Overlay (see there): Move overlay, edit frame, drag capped at 33 ms, 60 s idle end, settings v2 with `display` and `opacity`, `pickDisplay`, no host change, no host opacity API. Differences: the default spot is now `tl`, offset 24 and 96, width 520 (was top right; a user with no stored settings sees the overlay move once), the Overlay window section comes first on the main page, and the source and licence addresses are plain selectable text (class `ab-src`; the old `.ab-lnk` link and `link()` are gone because a plugin page cannot open an external link). Test mode check `AB-move` in `--test=abyss-plugin`.

**Room rules (`src/logic/detector.ts`, DR1-DR9).** A room opens from the combat gap (setting `gapS`, default 15, range 6 to 60) plus a first line from an NPC type not in the previous room (DR4); presence lines (our fire, neut, nos, ewar) wait for a weapon line (DR5); the New room hotkey or button opens a room at once (DR6); a jump, dock or undock ends the run (DR8); the detector folds its inputs again in `(t, arrival)` order, so arrival order does not change the result (DR9).

**Count rules (`src/logic/counts.ts`, CR1-CR4).** CR1 counts `DamageIn` plus `MissIn` per type per log second; CR2 shows the first second at once; CR3 raises the shown count to the highest second; CR4 lowers it only after two low seconds in a row. Counts are a lower bound. The spike saw counts repeat for three or more cycles; phase-split volleys read low, and a window over the type's SDE `cycle_s` is the planned fix if more runs show splits.

**Privacy rules.** The edge (`src/logic/edge.ts`) matches NPC names against the bundled table (`src/tables/npcs.generated.ts`, from the project SDE by `cynod/tools/sdepack`); players, structures and unmatched names are counted only and never kept. Tests: `hudprivacy`, `noconsole`, `nohost`, `nonode`, `nowindows`, `legal`.

**Wording.** Weather and family texts are adapted from the EVE University Wiki (CC BY-SA 4.0). Wording of 2026-11-23; the four family notes and the Dark lines are not yet checked against the live wiki.

**Timer exception (rule R1, no timer).** The one timer is the game-log retry: while `gamelog.characters()` lists no character it asks again after 5 s, six times, then every 60 s (a chain of `setTimeout`, never an interval) and stops at the first character.

**Gate steps.** `plugin-abyss-build` and `plugin-abyss` (build and the node:test suite), `abyss-plugin` (GUI; `--test=abyss-plugin`, fake EVE), `abyss-market` (the Marketplace summary within its cap), and `budget-abyss`, the twelfth perf step (`--test=abyss-demo`: three fake clients each writing the fixture's room-1 pattern). Profile `abyss` in `tools/measure/budget.sh` enforces start 261 MB, PSS 256 MB (NVIDIA driver allowance +92/+84, so 353/340) and CPU 35 %; measured-plus-margin, not a design target. Measured on desktop 6bcbd53f, 2026-11-23/24, the same PC, 4 NVIDIA runs (start 327-334, PSS 316-322) and 3 Mesa runs (start 246-251, PSS 242-246), each DEMO_READY overlays=1 clients=3 rows=4, CPU 0.3-0.6. Base = the largest Mesa value + 10; allowance = largest NVIDIA value - smallest Mesa value + 4. PSS below start in 6 of 7 runs is systematic (different sample times). An Electron bump means a re-measure.

## The waypoint, the only ESI write (API 1.6.0)

`eveCyno.esi.setWaypoint` is deliberately not a general POST. `Broker.SetWaypoint` builds `POST /ui/autopilot/waypoint` itself with its three query params (no trailing slash; ESI wants all three, and `clear_other_waypoints` and `add_to_beginning` default to false), takes the scope from a constant, and answers 204 with no body. Both the manifest grant and the token must hold the scope; the host never passes a body on. The route stays out of `routes_gen.go`: write scopes are not in `AllRead` (`routes_test.go`), so `esi.get` cannot reach it. It shares `esi.get`'s per-plugin budget and pause and has no cache.

`esi.get` `query` and `esi.lookup` (plugin API 1.10.0). `query` holds at most 4 keys with number or boolean values (strings only on the declared keys below, API 1.34.0); the broker keeps an allow-list per route (`routes_gen.go` query keys): `page` on character assets, wallet journal, orders history and contracts and on corporation assets, orders and orders history; `from_id` on wallet transactions; `include_completed` on character industry jobs; `page` and `include_completed` on corporation jobs; `page` on character and corporation blueprints and on `/markets/structures/{structure_id}`; `page` on `/corporations/{corporation_id}/structures`; `categories` and `search` on `/characters/{character_id}/search`, both required (the only authenticated route with required keys, `queryRequired`: an absent or partial query would be a sure ESI 400 that spends the shared error limit; these are the broker's only string values: `categories` is a comma-separated list of the closed set `structure`, each once, matching the consent text "Search for structures"; `search` is 3 to 100 characters of valid UTF-8 with no control or format character (Cc, Cf), no line or paragraph separator (Zl, Zp) and no leading or trailing space, so a blank term is refused; it is escaped by `url.Values.Encode` so a `&`, `=` or `#` stays inside the one value, and the broker's validation errors never quote it (a transport error carries the URL back to the calling plugin); the host's `esi.get` takes a string only on these two keys of this route since plugin API 1.34.0 (`host/src/hostapi/esiquery.ts`, the broker's rules repeated so the host refuses everything the broker would: the path must match the template segment for segment with a decimal int64 id, both keys are required and no other key is allowed, the same limits counted in code points, and an unpaired surrogate is refused because JSON over IPC would turn it into U+FFFD at the broker; a refusal message names the key, never the value, since the host's refusal log writes it); every other key on every route keeps number or boolean). Public region orders (`/markets/{region_id}/orders`, no token, the public bucket) take their own rule: `type_id` is required (int32, 1 to 2147483647), `page` has the bound of the authenticated paged routes, 1 to 100000, a plugin `order_type` is refused, and the broker appends `order_type=all`. Any other key, a string value or a query on another route is `bad_params`; two pages are two cache entries. The result gains `pages` (`X-Pages`), `lastModified`, `etag`, `expiresAt` (epoch ms or null) and `fromCache`. `esi.lookup` is a closed table, not a general POST: `character_asset_names`, `character_asset_locations`, `corporation_asset_names`, `corporation_asset_locations`, `universe_names`; 1 to 1000 unique positive ids; not cached; the plugin supplies no path, method or scope. Scope labels in the consent text were added for structures, character orders, contracts and jobs.

A 403 on `/universe/structures/{id}` means the character cannot dock there, and a 403 on `/markets/structures/{structure_id}` means the character cannot see that structure's market. Neither is counted in the 30-in-60 s error budget; both count in one shared per-plugin deny window, `StructureDenyBudget` = 20 in 60 s (`cynod/internal/broker/budget.go`), which pauses the plugin like the main budget (desktop `4bc9f60`). The per-plugin rate share (20 burst, then 1 per second per (plugin, character) or (plugin, public) bucket) can stall a holder of more than about 20 to 30 asset pages; the Assets plugin must pace pages or treat a spent share as a short wait. Open; outside the scope of this change.

**Assets and the host's call limit (found in a manual run, 2026-11-07).** The host's 100 calls a second per plugin (`registry.ts` `RATE_PER_SECOND`, see the multi-client finding) is the intended budget and stays; the database queue (32 waiting) is a second, separate limit. Both refuse before anything runs (`rate_limited`, the message is the method's name or `too many database calls`), so sending the same call again is safe, a write too: nothing ran. Order is the caller's: calls sent meanwhile are not held back by the host. The Assets pacer keeps order for calls sent after it has seen the refusal (it holds them until the refused one has gone again); a call already sent when the refusal came is beyond it, so a caller that needs strict order must await each call. During a first sync of two characters the Assets page made about 700 calls with a peak of 132 in one second (engine ticks, sync progress, status line, list): the refusals stopped jobs for the session (`never` rows with no error, the sync progress stuck at `5 of 6`, `Prices: loading`) and paused the plugin as if ESI had paused it. Fix in the plugin: `src/pace.ts` puts every host call of the page through one bucket under the host's (80 a second, burst 40, at most 4 database calls in flight, so the host's 8 MiB cap on waiting bytes holds for 1.5 MB writes) and sends a host-limit refusal again at its place in the queue by call sequence number (50 ms .. 1 s, 10 tries; two jobs refused together keep their order; until the wait ends nothing else is sent after a refusal that names the method, and only database jobs after `too many database calls`); the engine treats a store `rate_limited` as a 1-16 s wait and a host-limit refusal of a runner as a share wait. `test/fakes/ratelimit.ts` puts the plugin fakes behind the host's own `TokenBuckets`; the headless harness fails a fixture on any refusal.

Live test 2026-11-04 11:42Z (one public `GET /status`, compat date 2026-08-18): `Expires` IS sent (Date + 30 s), `Cache-Control: public, max-age=30, must-revalidate, stale-if-error=5`, weak `ETag`, `Last-Modified` sent, `X-Pages` absent on a public route. Not answered: asset page size and `X-Pages` for assets (needs an authenticated call), the industry jobs window (`include_completed`, 90 days). IPC measured through a loopback fake ESI and the real cynod stdio JSON-RPC (median of 5): `esi.get` of 1000 asset rows 156,243 B, about 2-4 ms in cynod, `JSON.parse` 0.45 ms; `esi.lookup` of 1000 names 73,533 B, 1-2 ms; 5000 names as one body 371,933 B, 5-10 ms. All far under the 4 MiB request-line cap and the 64 MiB upstream cap.

The host's order is `pick`, `allows`, `has`, `allowedCharacters`, `consume`, call, so a credit goes only once the call can run: wrong params, an unseen character, a page other than the main page, and a manifest or a token without the scope keep it. A plugin in its ESI pause does spend one: the pause lives in the broker, and a credit lives 1 s anyway. An unseen character and an unknown id answer the same `not_found`. A credit lasts 1 s: a mouse held down longer ends in `not_permitted`, which a plugin reads as "click again". `permtext.ts` splits reads from writes by the `.write_` in the scope, so "Read EVE data" never describes a write.

A write scope in a built-in plugin's manifest puts every selected character in the re-authorization queue; reads keep working meanwhile.

**Kills.** Intel calls only `data.eve-cyno.dev`, through `dataapi`. The server tool `get_recent_kills` (repo `eve-cyno-data`) asks zKillboard, caches 120 s, keeps a stale answer up to 15 min and sends no pilot names. Plugin pages cannot open a browser (`setWindowOpenHandler` denies), so the kill link and the attribution are text.

## Chat channels (API 1.5.0)

`eveCyno.chat` delivers the lines of the channels the user picked. The plugin docs are `ChatNamespace` in `packages/plugin-api/src/index.ts` and the Chat section of its README.

**Picks.** They live in the host, in `GrantRecord.chatChannels`, at most 32 per plugin, and only the picker changes them: `chat.pickChannels` opens a modal through the prompt queue, in the same order as `FilesService.withDialog`, with the names cynod has seen (`chat.channels`, names only, no content). Revoking `chatlogs` clears them. `couldSeeNames` in `reset.ts` counts `chatlogs`, granted or revoked, so a reset wipes what such a plugin kept.

**Access.** `namespacesFor` gives `chat` to a plugin with `chatlogs` that is built in, is the first-party exempt install (the official install of `dev.evecyno.intel`, `firstpartyallow.ts`) or has no way out (`canSendOut`). `requested()` (grants.ts) follows the same rule: a plugin that is neither built in nor first-party exempt and can send data out is never asked for chat channels, the grant never stores `chatlogs`, and its Privacy page has no Chat logs row (`declaredKinds`); revoking its network no longer turns chat on (a new grant is needed after the manifest changes). The consent line of a plugin that can send nothing out and has `files` adds what a saved file can hold: its character names (window features), the names of other players (`gameEvents`) and the chat lines it reads (`chatlogs`). The rule is read again for every batch (`ChatHub.deliver`), which fails closed, and every batch is filtered again by the current picks. A page that ended while cynod answered gets nothing.

**Path.** `cynod` has one list: `chat.stream {channels}` carries the union of the picks of plugins with a subscribed page, sent when the union changes and again after `cynod.started`. It follows Chatlogs files whose header names a picked channel and whose name agrees with the header, from the end of the file: nothing old is read, and a change of picks starts a new run. Lines heard by several clients are one line: the same channel, speaker and text inside 5 s. `EVE System` is dropped there. The host's `Batcher` sends at most 4 batches a second of 500 lines, and `dropped` counts only that cap; an overflow of cynod's queue is logged there. Chat text never reaches a log.

**Nothing old.** Besides starting at the end, `handle` drops a line from before the run by more than 15 minutes, and one more than 2 minutes behind the newest of its channel: a tailer reads a file from byte 0 when it goes away and comes back. A line with no end stops costing memory at 1 MiB (`capPending`), and a name longer than 256 characters drops its line.

**Reset.** `GrantRecord.sawNames` keeps the first half of the grant wipe rule across updates: a version that drops `chatlogs` leaves what the plugin stored, so a later way out still wipes. The bit goes with that wipe.

**State.** `chat.state` reads the headers when asked: `following` means a session of the channel started after the last 11:00 UTC downtime. It knows only what is streamed, so before a subscribe every entry says false. `chat.channelsChanged` waits for cynod to have the union, so a `state()` in answer to it is current.

The words of a line are read as English only. The file name and the header agreed in all 696 files captured on Windows. Open: a Chatlogs folder through a OneDrive redirect.

## Data packs (API 1.3.0)

`eveCyno.data` (`getPack`, `packVersion`, `onPackChanged`) serves a pack the app ships. In 1.3.0 there is one pack, `sde.universe` (the New Eden map: systems, gates, constellations, regions), and two readers, the built-in map plugin and the first-party exempt Intel install (`host/src/firstpartyallow.ts`). The plugin docs are `DataNamespace` in `packages/plugin-api/src/index.ts`.

**Location.** `host/data/<pack id>/` in dev, `resources/app-resources/data/<pack id>/` packaged (`bundledDataDir` in `host/src/paths.ts`; the `extraResources` entry in `host/electron-builder.config.cjs`, inherited by the test package, pinned by `PK-data-pack`). A pack is `manifest.json` (`id`, `format` 1, `version` = the SDE build, `file`, `size`, `sha256`) plus the one JSON file it names. It works offline from the first start.

**Allowlist (two locks).** `permissions.data` exists in every manifest, but `parseManifest` refuses it for any id outside `DATA_ALLOWLIST` (`host/src/dataallow.ts`: `dev.evecyno.map` gets `sde.universe`). The namespace needs no consent. It exists only when the manifest id is allowlisted and declares the pack (`allowedPacks`) AND the host loaded the plugin from the built-in source: `namespacesFor(..., builtIn)` takes the host's own answer (`PluginHost` asks the `isBuiltIn(id)` rule of `main.ts`, the same one the installer and updater use, and the registry's record that the plugin came from a non-installed, non-folder root). A sideloaded, dev-folder or installed plugin with the id `dev.evecyno.map` gets no `data` namespace and `data.getPack` answers `not_permitted` like an unknown method. A `permissions.data` that arrives through the market index parses (`parsePermissions`) but grants nothing to a non-allowlisted id.

**Checks (`host/src/datapacks.ts`).** The manifest must name a plain file (one segment, `[a-z0-9.-]+\.json`), a regular non-link file inside the pack folder, of exactly `size` bytes (at most 16 MiB), with the declared SHA-256 and `format` 1. Any failure is `unavailable` with the message `data pack unavailable`; the log line is `DATAPACK_UNAVAILABLE <id> <reason>` with the reason one of `manifest`, `file`, `size`, `sha256`, `format`. No path appears in either. The size and hash are checked once and the verified bytes are cached; a failure is not cached. `getPack` returns `{ id, version, sha256, size, bytes }` where `bytes` is a fresh `Uint8Array` copy (offset 0, exact length, never a pooled Node Buffer), as an early spike required.

**No update check in v1.** The pack changes only with an app update, so `packVersion` never changes at runtime and `onPackChanged` never fires in 1.3.0.

**Second pack: `sde.types` (Assets plugin, API 1.11.0: the public `DataPackId` union includes it).** `PACK_IDS` is `sde.universe`, `sde.types`; `dev.evecyno.assets` is allowlisted for both, map and intel for `sde.universe` only (`TP-allow-*` in `selftest-types-pack.ts`). The file is `types.json` (format 1, columnar, about 2.0 MB for SDE build 3682781_20261110: 27 589 types (52 of them unpublished), 1 633 groups, 48 categories, 5 211 NPC stations): `categories` `[id, name]`; `groups` `{id, name, category}`; `types` `{id, name, group, volume, packaged, market}` (`null` when the SDE has no value; unpublished types are not in the pack, the reader shows `Unknown type <id>`); `stations` `{id, name, system}`; `containerGroups` (sorted group ids); `unpublished` (sorted type ids, a subset of `types`). The pack never drops a type a player can own: a type of the previous pack (`--prev`, default the pack already in `--out`) that the SDE no longer publishes keeps its SDE row, else its row carried from the previous pack with its group and category, and is listed in `unpublished`. The category of a type is `groups.category[group]`. Container-group rule, derived from the SDE: a group is marked when its category is Celestial (2), Deployable (22) or Starbase (23) and it has a published type with `capacity > 0` and `isRepackable = 1` (25 groups in this build, it includes POS sentries and arrays, so a reader must ask names only for `is_singleton` items); ships are not marked, the reader tests category Ship itself. Measured: `JSON.parse` 6 ms, id index 1.7 ms, 100 000 lookups 4 ms. Rebuild: `node host/scripts/build-types-pack.mjs --sde <sde.sqlite>`; `--check` is `types-pack-current` in `./test.sh --unit`. Two builds give identical bytes (`TP-deterministic`).

**How to rebuild.** `node host/scripts/build-universe-pack.mjs --sde <sde.sqlite>` (the SDE build id comes from `<sde.sqlite>.build`) rewrites `host/data/sde.universe/` deterministically; `--check` verifies the committed pack is consistent (`universe-pack-current` in `./test.sh --unit`). A rebuild moves `version`, `size` and `sha256` together: commit both files.
## Statuses against the fake EVE

The multi-client plugin's status chips, notifications and urgent hotkey run in the real host against the fake EVE: the fake writes the game lines a client would, the real `cynod` tails
them and the real engine (`plugins/multiclient/src/app/status.ts`, `packages/gamelog-state`) turns them into chips. No timing or threshold is shortened for a test.

**The `log` control command.** `tools/fake-eve` with `--logs=<dir>` writes a Gamelog per pilot under `<dir>/Gamelogs` and, with `--control=<file>`, takes
`log <pilot> <body>`: it appends `[ <EVE time now> ] <body>` to that pilot's Gamelog, so a test writes the exact line it wants (the pilot may hold spaces; the longest
pilot name that `log <pilot> ` starts with wins). The file is polled every 200 ms and renamed away before it is read, so write it atomically (a temp file, then `mv`) and
only when the last command was consumed. Point `cynod` at the folder with `EVE_LOGS_DIR=<dir>`. Lines the checks use (invented names, real shapes):

| Status | Line |
|---|---|
| Under attack (120 HP/s, above the 50 HP/s default; one line a second) | `(combat) 120 from Anchoring Testbug - Hits` |
| Tackled (30 s by default after the last line, then gone; the live checks seed their own: `MCP-live-tackle` 20 s; `notify-tackled`, `urgent-3clients` and `fleet` 12 s; band-off, revoked and show-off run on the 30 s default) | `(combat) Warp scramble attempt from Anchoring Testbug to you!` |
| Mining cycle | `(mining) You mined <b>63</b> units of <b>Veldspar</b>` |

**Linux, by hand** (the fake clients of "Reproducing the measurement", the real plugin through the demo):

```
node plugins/multiclient/scripts/build.mjs
(cd tools/fake-eve && setsid ../../host/node_modules/.bin/electron . --ozone-platform=x11 --pilots='Test Pilot 1,Test Pilot 2' \
   --logs=/tmp/evelogs --interval=317 --control=/tmp/evecontrol) &
# give each new 'EVE - ' window the Steam/Proton class (xdotool set_window --class steam_app_8500 --classname steam_app_8500 <id>), then:
EVE_LOGS_DIR=/tmp/evelogs EVECYNO_DEMO_PLUGIN=multiclient npm --prefix host run test:multiclient-demo
printf '%s\n' 'log Test Pilot 2 (combat) Warp scramble attempt from Anchoring Testbug to you!' >/tmp/evecontrol.tmp && mv /tmp/evecontrol.tmp /tmp/evecontrol
```

The chip appears on that pilot's thumbnail within a second or two, and a notification follows unless that client is the active window. The demo's main window
(the settings page) stays hidden; the developer-folder setting of the installed app shows the Statuses section.

**The checks.** `--test=multiclient-plugin` ends with the status phase (`test.sh` gives the step the shared fake EVE's control file as `EVECYNO_MCP_CONTROL` and the logs folder as `EVE_LOGS_DIR`):

- `MCP-status-attack`: 120 HP/s of NPC damage on client 1: its overlay has `data-level="alert"` and the `attack` chip ("Under attack"); client 2's has neither.
- `MCP-status-chip-kept`: the chip node survives a config render and the fight's status updates (an expando set on it is still there), carries the board's `mc-in` fade, and the alert frame has `mc-fr-pulse` unless the system asks for reduced motion (then none).
- `MCP-status-band-off`: label off: no chip, no band, `data-level` still `alert`, the overlay unchanged and the slot where it lies with no band (the status never moves the thumbnail).
- `MCP-notify-tackled`: a scramble at client 2 while client 1 is in front: the `tackled` chip and exactly one notification (`<pilot> is tackled`, severity alert); a scramble at client 1, the
  foreground one, shows its chip and sends nothing.
- `MCP-urgent-hotkey`: `Control+Alt+Shift+F11` bound to "Focus the most urgent client"; client 2 tackled, client 1 in front: one press and client 2 is the active X window.
- `MCP-no-gameevents`: the plugin without the `gameEvents` grant (same id, the permission removed from the manifest): no `eveCyno.gamelog`, thumbnails and names as before, no status on any
  overlay, and the Statuses section shows its "Statuses need the Game events permission" note instead of chip rows.
- `MCP-status-no-names`: neither the run's stdout and stderr nor the app's log file holds a pilot name; `test.sh` scans the whole step log again.

**The live checks (`MCP-live-*`).** Synthetic Gamelogs against the real engine: `host/src/testmode-gamelog-gen.ts` (`LogFeeder`) writes lines at a chosen HP/s, cadence and mining
period through the fake EVE's control file (`log <pilot> <body>`; the fake EVE stamps the EVE time when it appends). The line shapes are the verified ones, pinned against cynod's own
parser by `cynod/internal/gamelog/synthetic_live_test.go` and the unit step `selftest-mcgen` (which also checks the generator's timing). No check waits for a real-life deadline: mining
cycles are 3 to 4 s (a volley is the yields within 1 s, so about 3 s is the smallest cycle the learner reads), and everything that needs minutes runs on the engine's injected clock in
`plugins/multiclient/test/status-engine.test.ts` (stall deadline for several cycles, tolerances and extra waits, chip clearing, a page whose timers run once a minute, a ten-client fleet
with two tackle waves and a fleet stop). The mode prints `INFO <check> <ms> ms` for every check (each includes a plugin restart of 10 to 25 s); measured on the private display: damage about 45 s, tackle about 32 s (24 s measured with the fixed 12 s hold; the check now seeds 20 s, so about 8 s longer, not re-measured), mining 29 s, stall 38 s, stall with extra wait 43 s, band-off 9 s, revoked 11 s, show-off 15 s, urgent-3clients 31 s, fleet 44 s.

- `MCP-live-damage`: 20 HP/s steady is the amber frame and no chip; 200 HP/s is the attack chip with an incoming rate, cleared 5 to 7 s after the last line (limits 3 to 22 s); single 120 HP volleys 3 s apart never raise
  Under attack for 24 s; another player's damage raises it in under 1 s.
- `MCP-live-tackle`: scramble lines raise Tackled in 0.6 s and send one notification (client behind); the check seeds a 20 s hold and the chip clears about 20 s after the last line (limits 17 to 24.5 s; 11.4 s was measured with the old fixed 12 s); a disruption on the foreground
  client shows its chip and sends nothing.
- `MCP-live-mining`: a 4 s cycle with critical and residue lines on one client and a shortened cycle (4 s, then 3 s) on the other for 25 s: neither is ever Mining stalled or stopped,
  both read Mining; a cargo-full line gives Mining stopped within 2 s.
- `MCP-live-stall` and `MCP-live-stall-extra-wait` (extra wait 5 s): four 3 s cycles, tolerance 10 %, then nothing. Mining stalled shows no earlier than the cycle plus the tolerance plus the extra wait
  (3 + 5 = 8 s, or 13 s with the extra wait) after the last yield and within 10 s after that (the engine adds `max(3 s, 2 x lag)`, the 1 Hz tick and the 250 ms post throttle); exactly one
  notification (the client behind), none for the client in front.
- `MCP-live-band-off`: label off keeps the frame, removes the chip, leaves the thumbnail's size and slot as they were.
- `MCP-live-revoked`: Game events revoked while a chip shows (`PluginRegistry.revoke`): no chip, no frame, names, thumbnails and the hotkey stay; allowed again, the chip works.
- `MCP-live-show-off`: "Show statuses" off: no chip, frame or notification, `eveCyno.gamelog` still there; the settings switch turns it on (chip and one notification), and off again (chip gone).
- `MCP-live-urgent-3clients` and `MCP-live-fleet` (step `multiclient-e2e10`, which has the ten fake clients and gives cynod its Gamelog folder). Urgent: client 1 tackled, client 2 under attack, client 3 quiet
  and in front; the chord brings client 1 forward, then (tackle stopped) client 2, and with nothing urgent it changes nothing. Fleet: ten clients mine on a 3 s cycle with critical and residue lines, three get a
  light NPC volley every 2 s; the CPU of the whole app tree (host, renderers, cynod, from `/proc`, percent of one core, every second) is sampled for 6 s with Show statuses off (the lines are written,
  nothing reads them) and then with it on while the cycles are learned, five clients are tackled for 3 s and all miners stop. Assertions: the mean CPU with statuses stays under
  `max(1.5 x baseline mean, baseline mean + 10)` (measured: baseline mean 26.5 %, with statuses 27.9 %, ceiling 39.7 %); every miner reads Mining stalled; no "may have stopped mining" notification (three or more stalls within 10 s of each other are a fleet stop); at most 3
  notifications, all tackled (one wave: the burst of 3).

**Background timer throttling of hidden plugin pages is fixed in the host.** Measured before the fix (2026-10-30, private display, main window hidden, `document.visibilityState` `hidden`, after about 5 min):
a scramble raised Tackled 0.7 s after the first line (events arrive by IPC), but the chip cleared 66.9 s after the last line, because the 1 Hz tick that expires it ran about once a minute; a held 250 ms post and a stall
could be as late. Now `openPage` (host/src/plugins.ts) gives a plugin MAIN page `backgroundThrottling: false` (`pageThrottling` in host/src/pageprefs.ts); overlay pages and host windows keep the default (an overlay is visible while
it exists). Checks: `THR-main-unthrottled` and `THR-overlay-default` (selftest-hardening) and the live step `MC-main-unthrottled` (`getBackgroundThrottling()` is false for the main pages). The 7-minute hidden-window run
was not repeated. The status engine (plugins/multiclient/src/app/status.ts) relies on the host keeping main-page timers unthrottled: its tick and its post throttle are timers, so with timers firing once a minute a held post and the
expiry of a chip are late and no engine change can avoid that; the two engine tests that simulated it were deleted.

**Exception: the map (2026-10-31).** `pageThrottling(true, id)` leaves the built-in map's main page at Chromium's default (`VISIBILITY_AWARE` in host/src/pageprefs.ts; check `THR-map-visibility-aware`). With throttling off Electron keeps `document.visibilityState` at `visible` for a hidden view (measured: `setVisible(false)` on the map's view, state stays `visible`), and the map needs the signal: after 30 minutes hidden it releases its drawing resources (canvas store, cache, card) and keeps the layers (plugins/map/src/app/suspend.ts; the map asks `background: true`, so the idle and memory-pressure suspension skips its page; only the `suspendUnderPressure` opt-in described below parks it). The cost is that the map's timers may run once a minute after about 5 minutes hidden; that delays only the expiry sweep, since reads skip an expired marker by the clock. Check: `MPL-idle-suspend`. What the page calls hidden (measured by `MPL-hidden-window`, headless): `view.setVisible(false)`, a hidden main window (tray mode) and a minimised window all read `hidden`, and a shown window reads `visible` again. It is wider than the host's `countsAsShown` (which treats a view under a host popup as shown): a popup left open over the map for 30 minutes, or (Windows, macOS) a window fully covered by another, also releases the drawing; resuming costs about 30 to 50 ms, so this is benign. `background: true` exempts the map from the ordinary pressure suspension (memwatch.ts) and the idle tick; the drawing goes after 30 minutes hidden, whatever the pressure; the opt-in below is the only way the host parks the page. Decision of 2026-11-03 (API 1.9.0): the map also goes under memory pressure, and only the map. A manifest field `suspendUnderPressure: true` (with `background: true`; the schema accepts it, the API range `^1.9` is needed) lets `suspendUnderPressure()` in host/src/plugins.ts suspend a background plugin that is hidden, hidden for the idle period (30 minutes, measured by the host from the first 60 s tick that sees the view hidden; any show, restore or move of a window that shows the view restarts it (`noteShown`, called from the unhide path and from `syncHostRects` in main.ts); `hiddenSince` in plugins.ts) and held by nothing but a windows subscription, when available memory is below `PRESSURE`. API traffic (such as another plugin's calls to its service) and the windows subscription (the plugin subscribes again when it starts) do not count against it; overlays, thumbnails, hotkeys, log, chat and clipboard subscriptions, file dialogs, the channel picker and service calls in flight still hold it. A caller that probes a suspended plugin's service on a timer starts it again: Intel's map writers therefore ask nothing on the 15 s timer while their layer is empty and the Map answers (`MapWriter.check`); the camps, danger and roam writers each ping once, on the first open of their view and never at mount (`layer.wake`, then `ping`, an empty update), to learn whether the Map is reachable (Intel starts with the app, so a ping at mount would start a Map nobody looked at; the first open of the Roam view first clears the `roam` sub-layer, since areas carry no expiry and the Map keeps a consumer's layers after an Intel restart), and probes every 15 s while the Map is missing (a missing Map answers `not_permitted` or `unavailable`; the host broker logs no line for either). While Intel has live markers its 15 s probe starts the map again after a suspend (new epoch, Intel resends), so under sustained pressure that repeats about every 31 minutes. The whole plugin is suspended (a plugin is one page; there is no smaller part to release). The next use starts it again through its activation event: the layers are gone, the epoch changes and consumers send them again, and the map has no state of its own to lose (storage keeps its settings). A background plugin without the field is never a victim (`pressureVictims` in host/src/memwatch.ts; checks `MEM-victims-background-opt-in`, `M-suspend-under-pressure*` and `MPL-pressure-suspend`); the field without `background: true` is refused (`bad_manifest`). Any plugin that sets the field accepts the same: a restart it can rebuild from.

**Background is pre-granted for bundled plugins (decided 2026-10-31).** `background` is no field of a grant, so the map's `background: true` would have been a new question for every profile (a fresh one, and each one whose record stores `background: false`), and a Deny would have disabled the map and its service. `basisOf` (host/src/grants.ts) now takes `bundled` (the registry's `sourceOf` says `bundled`, i.e. a non-strict built-in root) and then `bgNew` is false: no prompt, no Deny to reach, the record is rewritten with `background: true`. Unchanged: the Privacy Background toggle (a revoke stores `revoked: ['background']`, `bgKept` is false and `suspendIdle` parks the plugin again; a restart does not ask again; allowing it again works), and any non-bundled plugin, market or manual, that asks for `background` is still asked, as is an update (`reviewNeeded` has no bundled case). Hardening: `installedPluginRules` answers `bundled` only when the plugin is outside the installed folder AND `isBuiltIn(id)` (main.ts: its id is in a scanned root that is not the installed one), so a plugin that is merely "not strict" (an installed root that could not be resolved, a dev folder) is `manual` and is asked. Rules: (1) a Deny of the map's Background recorded by an unmerged build (between 5ef266a and 0e47d83 of an unmerged map branch; no released build can hold one) is overridden by the silent path, since the pre-grant runs before the `deniedVersion` check; pinned by `G-bundled-bg-old-deny-overridden`. (2) The pre-grant is stored like any consent (`background: true` in the grant record, keyed by the id) and stays with the id: if a later version drops a bundled id while an installed copy of it exists, that copy keeps running in the background without a question; retiring a bundled id must also forget its grant record. A revoke survives an app update (`G-bundled-bg-revoke-kept-over-update`). Checks: `G-bundled-bg-*`, `G-nonbundled-bg-*` (selftest-grants), `L-bundled-bg-*`, `L-nonbundled-bg-prompts`, `L-e2e-bg-*` with the real `installedPluginRules`, `IN-source-bundled-needs-builtin` (selftest-loader: `startAll` queues no prompt for the built-in map).

**A Deny of a new kind keeps a bundled plugin running (decided 2026-11-06).** Rule: in the update prompt of a bundled plugin, a Deny of a permission kind that the old grant did not hold at all keeps the plugin running and leaves that kind revoked, instead of recording the version as denied and turning the plugin off. The user allows it later from the kind's Allow on Settings > Privacy or with Edit permissions there. It is the same trap the background pre-grant closes: bundled plugins keep version 0.0.1 across manifest changes, so a recorded Deny would hold for every later build and turn off the whole plugin (for the multi-client plugin: thumbnails, hotkeys and statuses) over one new kind (`characters`, for host groups).

Scope. `ensureGrantNow` (host/src/grants.ts) computes `denyRevokes`: the kinds of `DENY_KEEPS` (Characters, ESI, Hosts, AI, Game logs and, since 2026-11-11, Services: the consumed services) that the required part of the delta asks for (`asksKind`) and the old grant holds nothing of, an optional item included (`holdsKind`). A services grant holds only its entries with a provider (2026-11-11): one consented while no provider was installed (provider null) gives the plugin nothing, so when that provider appears the ask is for a new kind and a Deny keeps the plugin running with the services grant unset (the Fit manager that first ran without AI Chat is not turned off once AI Chat is installed). The delta still asks for every new interface, one whose provider is absent included. Game events and Chat logs are left out: a revoked entry of either counts as "could see names" for the data reset (`couldSeeNames`, host/src/reset.ts), which a kind the plugin never held must not do; `background` is pre-granted. The rule applies only when all of these hold: the source is `bundled`; the ask is not a confirming one (`recordDeny: false`, an install or a staged update); there is an old grant shown as `previous` (an update, not a first ask) and it carries no `deniedVersion`; the ask is not optional-only; and those new kinds are everything required that is new, so the request without them has an empty delta over the old grant once the new optional items are set aside. Anything else keeps today's Deny: a widening of a held kind (`delta()`: Characters from selected to all, one more ESI scope or server, another interface, range or provider of a services grant that holds an entry with a provider, a provider that appears beside such an entry included), a new Game events or Chat logs kind, a new flag or quota, an install, a non-bundled plugin, and `reviewNeeded` (market updates have no bundled case). A Deny never wipes and never deletes rows: when the grant the Deny would keep fires the data reset by itself, or would narrow Characters (`narrowedKeep`, a manifest that goes from all to selected), the rule does not apply. A record whose denied version is this version (a plugin turned off by an earlier Deny) is not asked at a start; a newer version is asked, but with the denied version still stored the rule is off and it gets today's Deny; Reconsider on the Home tile, the Allow of a "Not granted" row on Settings > Privacy (it calls the same Reconsider, `plugin.review`) and Edit permissions clear that denial first, and the ask that follows is an ordinary update, so this rule applies to it: a Deny there starts the plugin with the new kind revoked and grants nothing more, and its Privacy row then reads "Revoked by you" instead of "Not granted" (`G-bundled-newkind-reconsider-deny-runs`; `UI-pv-logs-allow-prompt` in ui-privacy, where a fixture reads as bundled in a test build).

Stored state after the Deny. No `deniedVersion`. The record is the manifest's version with the request minus the new kinds (`stripKinds`, so the optional items of those kinds follow rule R-K) and minus the new optional items; the new kinds join `revoked` and the new optional items join `declined`, exactly as a Privacy revoke and a "Not now" store them. A later start reads `revoked` like any user revoke: the request is cut by it before the delta, so nothing is asked again. The Privacy row of each kind is a declared kind in state `revoked`, with Allow; Edit permissions sends the revoked kinds to `allow`, so it offers them too; `reconsider` (Home tile) has no denied version to clear and asks nothing. Nothing persisted changed shape: `revoked`, `declined` and the grant fields are those of the beta 0.1.0 grants file, so no migration is needed. A revoked `services` kind leaves `granted.services` empty, so the broker lists no interface for the plugin (`capabilities().services` is empty: the Fit manager and AI Chat run on their AI-off path). Settings > Privacy draws a Services row (after Hosts) in the revoked state, "Revoked by you" with Allow, and while the grant holds a service with a provider: the providers' names (`PrivacyInput.pluginName`, the registry's manifests) with Revoke, whose plain confirm (`pv-cfm-svc`, no reset) reads "Revoke services for <plugin>?" and "It can no longer use services from <A> and <B>."; the revoke strips the services grant and loads a running plugin again without it. A service granted with no provider and a never granted one have no row.

Open points, decided. (1) Widening: unchanged, a Deny of a widened held kind still turns the plugin off (decided). (2) A bundled update that asks for a new kind and also widens a held kind: today's Deny for the whole ask. The widening still needs the user's answer, and splitting one Deny into "revoke this, deny that" would leave a record that is neither, so the plugin stays off until the user allows the update; the new kind is asked again with it. (3) The Privacy label stays "Revoked by you": the user did refuse the kind in the prompt, the row's Allow and Edit permissions work as for any revoke, and a distinct wording would need the record to remember why a kind is revoked (a new persisted field) or a new row state. (4) The update prompt's lead: the view carries `denyRuns` (host/src/prompts.ts, from the ask's `denyRevokes`), and the lead then reads "If you do not allow it, the plugin keeps running without it. You can allow it later in Settings > Privacy." in place of "If you do not allow it, the plugin stays off until you do.", which every other update in place keeps. When the same ask also shows the data reset row (Allow would clear the stored data, a Deny does not), the row's detail reads "so its stored data is cleared if you allow it." (`resetLine` in host/src/permtext.ts, `ifAllowed`). Copy only: the same elements, buttons ("Don't allow", "Allow update") and styles. Checks: `G-bundled-newkind-*` (among them `-names-kind-deny-off`, `-narrowing-deny-off`, `-allow`, `-allow-selected`, `-background`, `-reconsider-deny-runs`), `G-bundled-widen-*`, `G-nonbundled-newkind-deny-off`, `G-bundled-revoked-kind-not-asked`, the services kind's `G-bundled-newkind-services-*`, `G-bundled-widen-services-*`, `G-bundled-services-provider-appears-*`, `G-bundled-services-null-range-deny-runs`, `G-bundled-services-held-provider-appears-deny-off`, `G-nonbundled-newkind-services-deny-off`, `G-bundled-revoked-services-not-asked` (selftest-grants), `PRV-services-*` (selftest-privacy), `BG-l7-upgrade-*`, `BG-l7-no-ai-word*` and `BG-l7-provider-later-*` on a frozen beta 0.1.0 grants file (selftest-bundled-grants), `REG-services-*` (selftest-loader), `PAR-privacy-services*` (selftest-parity), `IN-prompt-view-deny-runs`, `IN-prompt-view-deny-runs-reset` (selftest-install), `UI-prompt-deny-runs-lead` (ui-prompt).


## Status looks

The multi-client plugin has three status looks (`look` per profile: Chip, Strip, Badges). No plugin API minor was added and `packages/plugin-api` is untouched; every look uses the existing `overlays` and `windowThumbnails` calls.

**Strip geometry.** One combined band (name and status; decided 2026-11-03). `chromeOf` (`plugins/multiclient/src/logic/overlayview.ts`) forces the band for Strip even with the label off; `slotRect` takes it off the picture, so the picture shrinks by one band and stays stretched. The band is capped at `sizeMin.height - 2 * highlight - 9` so the slot stays at least 16x9 (the host minimum); with profile limits (label up to 48 px, band 64) the cap never binds. Hover zoom takes its margins from `slotRect`, so it needs no change.

**Badge overlay facts.** A badge overlay is a second overlay per client, click-through, stacked above its thumbnail. It is open only while the client shows a status (Mining counts, so a mining client keeps it) and closes with it. Cap: 64 host overlays = 32 thumbnails + 32 badges at most. A create the host refuses puts that thumbnail back on Chip until the next status change.

**Probe results (`badges-probe`, `./test.sh --headless`, Xvfb + openbox only).** Click-through passed (a real X click on the badge reached the window below), stacking passed (badge above its thumbnail), the overlay count passed. Finding: on X11, `raise` / `raiseAll` do not restack an overlay that was lowered from outside; the plugin does not rely on them for badges. NOT tested: KDE (Wayland), XWayland, Windows, compositor transparency. Those need manual checks.

**Budget.** `budget-badges` measures the built plugin with Badges on and ten mining clients; `budget` measures the fixture. The two baselines are NOT comparable (the Badges one is taken with the built plugin already loaded: profile store, status engine, hotkeys, thumbnail pages). Measured on a real desktop, 2026-11-04: `budget-badges` start 389 MB, PSS 371 MB at 20 s, CPU 25.5 %; Chip `budget` on the fixture plugin start 200 MB, PSS 301 MB, CPU 23.6 %. Badges therefore exceeded the 220 / 350 MB budget. Decision of 2026-11-04: relax the budget for Badges only. `budget-badges` now runs `tools/measure/budget.sh <pid> badges`: start <= 420 MB, 20 s PSS <= 400 MB, CPU <= 35 %. These are measured-plus-margin values from 2026-11-04, not a design target; the Chip `budget` keeps 220 / 350 / 35 %. The Badges card in Settings made a "More resource consuming" claim from 2026-11-04 until the frame layer (2026-11-26): every look now carries one extra click-through window per shown client, so the card no longer claims extra cost (copy-only board delta). **The figures above were measured before the frame layer; both budgets need a `./test.sh --perf` re-measure on the real desktop (not done yet).** `badges-probe` runs only on the runner's own Xvfb (`./test.sh --headless`, with or without `--gui`) and skips with a reason on the real desktop, where BP-stacking fails with "the X server refused the connection".

**A red budget after a long desktop session is not a regression until it is red after a reboot (2026-11-05).** After 8 days of uptime
`budget` read 48.9-53.1 % CPU and `budget-badges` 54.3 % (limit 35), with PSS in budget. The same harness on b7f5f73 (the commit
of the 23.6 % calibration) read 50.7 and 49.2 %, so the code was not the cause; renderer accessibility
(`--disable-renderer-accessibility`: 52.9 vs 53.1 %), background load (the same ~50 % at load 1.4 and 10.9) and the GPU path
(WebGL on radeonsi through ANGLE, compositing and rasterization `enabled`) were ruled out as well. The split was GPU process ~21 %,
overlay renderer ~16 %, main ~12.5 %. The panel's refresh rate is part of the cost: at 2880x1800@48 instead of @120 the same run read
37.8 % (GPU process 15.2, overlay renderer 10.8, main 10.7). After a reboot (which also brought kernel 7.3.1, Mesa 26.2.6 and
KDE 6.8.2, so the two cannot be told apart) the same main `ef1c359` read `budget` 23.3 % (PSS 311 MB) and `budget-badges` 26.3 %
(start 389 MB, PSS 370 MB): both PASS. The numbers above are for a laptop panel at 120 Hz, scale 1.25. So: when budget
turns red on CPU only, reboot and run `./test.sh --only budget,budget-badges --desktop` once more before looking for a cause in
the code.

## Fit manager plugin (not merged)

The plugin `dev.evecyno.fitmanager` (`plugins/fitmanager/`; its README is the user text, the build and the addendum switch). It manages fits (library tree with five roots, ESI fit read, import and export, editor, compare, local search) and computes no stat itself: numbers come from the engine through the host's `fit` namespace, which the host's fit-engine work will publish (not built yet). Engine `^1.10`; no plugin API minor was added for this. **Fit service (2026-11-12):** the plugin provides the service `evecyno.fit` and consumes `evecyno.aichat` (AI Chat provides it); both answer only built-in consumers (`ctx.builtIn`). This needs one API minor, 1.22.0 `window.onClosed` (section "Plugin window closed"), which ends the character shares when the Fit window closes; the services themselves use the existing `services`, `onService` and `capabilities().services`. Proposals from an ask that read character data are tied to every pilot read: at most one pilot is stored and the host deletes the row by its owner column on removal or revoke; two or more pilots stay in page memory only, never on disk; an ask without character data keeps the NULL owner. The headless check `FM-privacy-disk` (`testmode-fitmanager-ai.ts`) scans the profile for those values and counts a SQLite sidecar (`-wal`, `-shm`, `-journal`) as its database file; its hit-key self-check proves all three suffixes (`-journal` since 2026-11-26). **Asks under Claude Code (2026-11-12):** asks started in the Fit window also run when AI Chat uses Claude Code (`claude-cli`), through the gesture grant of plugin API 1.23.0 (section "Gesture grants"); each such turn runs Claude Code with all its tools and MCP off, and AI Chat's text tool protocol carries the Fit tools.

**Grants.** `characters: "all"`, `esi: ["esi-fittings.read_fittings.v1"]` (read; the required grant has no fitting write: `esi-fittings.write_fittings.v1` is an optional item asked per character), `network: ["https://data.eve-cyno.dev"]` (a data-out plugin by the names rule above), `files: true`, `clipboard: ["read"]`. Settings: `communitySearch`, `autoRefreshEsi`.

**Seams.** `EngineClient` (`src/engine/types.ts`) and `LibraryStore` (`src/store/types.ts`). The fake engine and the IndexedDB stand-in store are development-only (`--dev` build, `buildflags { standin, fakeEngine }`): the shipped build (default and `--release`) has both flags false and no `engine/fake.js`, `engine/faketypes.js`, `store/idb.js` (`test/build.test.ts` checks it). The host store backend (`src/store/hoststore.ts`) runs on the `db` namespace (API 1.12.0, `permissions.database.quotaMB` 256, `engines` `^1.13`; `db` is for built-in plugins, so no allow-list entry is needed: the folder under the bundled plugin root is the rule, `namespaces.ts`). Owned tables (fits, bodies, fits_fts, esi_overlay, origins, proposals, runs, meta; `collections` and `folders` carry no owner), migrations through `db.migrate`. API 1.13.0 delivered both: the host store's `backup()` is `db.backup` (one file, with the host's export text) and `restore()` is `db.restore`; the click calls the host at once, a restore re-runs the migrations on the next call and the app reloads its state; the host cuts the restored rows to the owners the plugin may see. The owner delete on a Characters revoke or character removal is the host's too (`OwnerDeletes`: removal, narrowed selection, revoke, start sweep, restore); the plugin's `purgeAbsentOwners` at the next start of the page stays as a harmless backstop (all owned tables incl. `fits_pending`). Not verified without the real app: the host dialogs and the user-gesture timing, a restore of a file of an older schema, calls in flight during a restore, and the host's delete on a real revoke. Calls are held to the host's caps (2 MiB of params, 100 calls a second, 32 waiting): writes are packed by counted bytes, a refreshed list is staged in `fits_pending` (migration 2) and swapped in by one small write, and a `rate_limited` call is retried with a short backoff. No host UI text exists for a database that was damaged and replaced (only the host notice is specified); the plugin starts with an empty library. A shipped build without `db` and without the stand-in flag shows the "The library could not be opened" alert in place of the tree.

**Built-in and consent.** The Fit manager is a built-in plugin (aichat, assets, fitmanager, map, multiclient; `app-resources/plugins` holds exactly these five, checked by `test-package-layout`; the Mining Ledger and Intel are installed from the Marketplace, not built in; Intel is the first-party exempt install, `host/src/firstpartyallow.ts`). Its first start shows the consent prompt for `characters`, `esi`, `network`, `files`, `clipboard`, `database` and `storage`. The `database` line is shown and granted only for a built-in plugin; a third-party plugin that declares `permissions.database` gets no line and no grant (the built-in-only gate in the store section).

**Switches and caps.** `ADDENDUM_APPROVED` (`src/pages/dom.ts`, `true`) switches the addendum board on: the `menus` CSS group and `data-flag="demo"` (the design test reads the same constant). `limitEngine` (`src/engine/client.ts`) lets 4 engine calls run at once, interactive ones first; `app.ts` wraps the one engine client in it.

**Pending-hash rows.** A fit saved while the engine is away or starting is stored with `hashVersion -1` (hash and designKey `pending:<id>`). A rehash runs at start, on engine ready and on a sdeVersion or hashVersion change; it skips a row the engine refuses and counts it as failed.

**Backup v2.** The stand-in store writes chunked EFT files (at most 1 MiB each) plus a JSON index with a SHA-256 per chunk (v1 is still read). The index is capped at 1 MiB, reached at about 1,700 fits with the stand-in (bench at 5,000 and 20,000: `too_large`). Real-app behaviour: not verified.

**Tests.** `node plugins/fitmanager/scripts/build.mjs`, then `node --test 'plugins/fitmanager/build/test/*.test.js' 'plugins/fitmanager/build/test/gui/*.test.js'`, both capped (`systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 300 ...`). Since the host store work the plugin is the `test.sh`/`test.ps1` step `plugin-fitmanager` (build, then both globs; `scripts/select-steps.mjs` rule `fitmanager` selects it for `plugins/fitmanager/**`). 1500 pass, 0 fail at the last run. Checks that need the real app (real IndexedDB at 20,000 fits, paste, clipboard, FC disclaimer, layouts, ESI read) are in `plugins/fitmanager/docs/in-app-checklist.md`, all not verified.

## Assets plugin as a built-in

`dev.evecyno.assets` ships like the Fit manager: `plugins/assets/scripts/build.mjs --release` (the last plugin build of every `dist:*` script, just before electron-builder) writes `plugins/assets/dist/dev.evecyno.assets/` (plugin.json, main.html, style.css, compiled src with `worker/`; it fails if a test, fake, design or source file or any `.html` but `main.html` got in, or if `main.html` or `worker/worker.js` is missing: the rule is `scripts/release-files.mjs`) and also the marketplace zip; `electron-builder.config.cjs` copies the folder to `app-resources/plugins/dev.evecyno.assets/` in the product and test packages; `set-version.mjs` bumps its plugin.json. There is no host source list of built-ins: built-in means the id is in a scanned root that is not the installed one (`main.ts isBuiltInPlugin`), so the shipped plugin gets the `database` grant request, the `data` packs (it is in `dataallow.ts`) and its `assets.owned` service label (`schemas/service-labels.json`) without a host change. `app-resources/plugins` now holds seven folders (`test-package-layout`, `win-package-layout`). Checks: `PK-builtin-assets*` in `selftest-packaging`, `RN-M3` in `selftest-test-runner`, `BG-plugins`, `BG-assets-builtin` (Assets gets `db`, `data` and services as a built-in, no `db` as any other plugin) and `BG-assets-service` (the `assets.owned` consent label) in `selftest-bundled-grants`; `PK-builtin-assets-release-rule` tests the folder rule. The tests' own build is `build.mjs --release` too (`plugin-assets-build` in `test.sh` and `test.ps1`, run before the selftests): the `build/` output the tests read is the same with or without `--release`, which only adds the folder check, a fresh `dist/` and the zip, so `PK-builtin-assets-release-folder` never reads a stale folder (the runner sets `EVECYNO_REQUIRE_ASSETS_DIST=1` for `selftest-packaging` when that build ran). `plugin-assets` runs on Electron as Node in `test.ps1` like `plugin-fitmanager` (store fake needs `node:sqlite` `setAuthorizer`). Not verified: a real Windows installer.

## claude-cli provider (AI chat, 2026-10-31)

"Claude Code (your own install)" lets a plugin's chat use the `claude` program the user installed and signed in themselves. Code: `host/src/ai/providers/claudecli.ts`; the build flag is the one constant `CLAUDE_CLI_PROVIDER` in `host/src/ai/claudeflag.ts`.

**Legal status.** Anthropic has not confirmed in writing that this use of a personal subscription through `claude -p` is allowed (the question to Anthropic support is unanswered as of 2026-10-31). If Anthropic says no, set `CLAUDE_CLI_PROVIDER` to `false` (the provider and its consent are dropped on load) and remove the provider.

**Argv (spike on Claude Code 2.1.317, 2026-11-03, one real run):** `-p --output-format stream-json --verbose --include-partial-messages --tools "" --no-session-persistence --mcp-config <file> --strict-mcp-config --allowedTools mcp__eve-cyno__* --setting-sources project --model <alias> [--system-prompt-file <path>]`. The prompt goes on stdin, never in argv. The MCP config file (`mcp.json`, mode 0600) sits in the same 0700 temp folder as the system prompt file, holds exactly one http server (`https://data.eve-cyno.dev/v1/mcp`, no header, no key) and is removed after every turn. `--safe-mode` is NOT used: the spike showed it drops the explicit `--mcp-config` (init: `mcp_servers: []`, `tools: []`, the model answers from memory). Without it, `--setting-sources project` (the cwd is the empty fixed folder, so no project settings load) gave init `tools` = the 29 `mcp__eve-cyno__*` tools only, `eve-cyno` `connected`, permission mode `default`, no permission prompt, one `tool_use`/`tool_result` round and a normal reply on the plan login. The constant `CLAUDE_CLI_SAFE_MODE` (`host/src/ai/claudeflag.ts`, now false) can bring `--safe-mode` back.

**The ten guards:**
1. Off by default; turning it on needs a consent text (own install, own Anthropic terms, no affiliation, text goes to Anthropic).
2. Build flag `CLAUDE_CLI_PROVIDER`; no remote switch.
3. The user installs and signs in; the app never installs, updates or drives a sign-in; a missing or signed-out `claude` shows the user's next step.
4. No credential contact: whitelisted env, no API key or token names, no `~/.claude` files read.
5. The `claude` as found (PATH or the path set in Settings; absolute, a regular file; on Windows only `.exe`, a `.cmd` shim is refused); no patching, no auth-restricting flags.
6. Local, one turn at a time (one queue), only user-triggered: an `ai.chat` on this provider spends one gesture credit of the calling plugin (the per-plugin store `os.*` uses: at most 4 held, each valid 1 s, one spent per turn). Credits come from a real mouse or key press in the plugin's page, a global hotkey press of that plugin and a press on its thumbnail, so this limits a hidden page that loops; it does not prove the user meant that very turn. A call without one ends `provider_rejected` with a fixed sentence ("Press Send again"), logs the code only and never starts `claude`, so a hidden page cannot loop it. A plugin reaches it through the host AI service and only by name (policy `all` and `default` never include it; `no_provider` otherwise); the token cap applies. A policy that names it falls back to `default` when the provider is turned off or the build drops it. **Or one turn of a gesture grant (API 1.23.0, 2026-11-12):** an `ai.chat` that carries `gesture` pays with one unit of a grant that a built-in consumer's act handed to this plugin instead of a credit of its own (section "Gesture grants"); a refused grant ends `provider_rejected` with the same sentence and never falls back to the plugin's own credit. Only the Fit manager's Ask and Reply (to AI Chat) can mint one.
7. Built-in tools off (`--tools ""`), only our MCP server on (`--mcp-config` + `--strict-mcp-config` + `--allowedTools mcp__eve-cyno__*`), `--setting-sources project` for every other customization (see the constant), nothing stored (`--no-session-persistence`), empty cwd, prompt on stdin. **Except an ask turn** (a turn that spends a gesture grant, API 1.23.0): no MCP server and no tool at all. Its argv is `-p --output-format stream-json --verbose --include-partial-messages --tools "" --no-session-persistence --safe-mode --setting-sources project --settings <file> --model <alias> [--system-prompt-file <path>]`, with no `--mcp-config`, `--strict-mcp-config` or `--allowedTools`, and no MCP file is written. `--safe-mode` is safe here because there is no MCP config for it to drop (see "Ask mode" below). `--setting-sources project` keeps the user's own settings, and the hooks in them (a prompt-capturing `UserPromptSubmit` hook, say), off even if safe mode stops covering them; the cwd is the empty folder, so the project source loads nothing. Claude Code 2.1.322 accepts both flags together: an argv check with a missing system prompt file answers "System prompt file not found" (the flags parsed) and a bad source value is refused ("Invalid setting source"); no model turn was made for this. `--settings <file>` turns Claude Code's built-in plugins off: see "Built-in plugins" under "Ask mode". **A chat turn** (the MCP-server mode above) passes `--settings <file>` too right after `--allowedTools`, and its init check fails closed on a loaded plugin (`chat plugins=...`); the rest of its argv stays as above. Rounds: a chat keeps `LOOP.maxRounds` 6; an ask runs the user's "Turns per ask" (6, 12 or 16, default 12), which AI Chat reads with `ai.limits()` (plugin API 1.24.0; see "Turns per ask").
8. Clean stop: abort, timeout, turning the provider off and quit kill the child's process group on Linux and macOS (`taskkill /T /F` on Windows; a descendant that moved to its own session can survive); quit kills synchronously. The total, first-byte and idle limits of the HTTP clients apply to the child's stdout, so a silent child frees the queue. No result or non-zero exit maps to the existing errors; logs hold codes only.
   When the app itself dies (SIGKILL, OOM, a crash; 2026-11-06), the turn does not run on: on Linux and macOS `claude` starts under a small `/bin/sh` (`WATCH_SH` in `claudecli.ts`) that leads the process group and holds one extra pipe from the host; a background subshell blocks reading it and, at EOF (the host is gone), sends SIGKILL to its own group (`kill 0`: sh, `claude`, its same-group children, the watcher). No pid is named, so a reused pid is never hit; a normal end kills the watcher, so nothing is left. Cost: one sh and one fork per started process. Checks `CC-main-dies` (`selftest-ai-providers`). On Windows the child is not detached, and libuv puts every non-detached child in its kill-on-close job (`src/win/process.c`, `uv__init_global_job_handle`), so `claude.exe` dies with the host; its own children are outside that job (the job allows silent breakaway) and survive. Measured 2026-11-09 on Windows 11 (NT 10.0.26200) with Electron 44.8.0 as Node playing the app through the real provider code (`claudeCliClient.stream`, `launch`, `shutdown`) and a stand-in `claude.exe` (a small C# program that starts one grandchild with a plain `CreateProcess`, answers init and one text delta, then waits), run as a scheduled task in the user's session: after `taskkill /F /PID <host>` (no `/T`), and after the Task Manager End task equivalent (`taskkill /PID <host>` without `/F` is refused with "This process can only be terminated forcefully", so `Stop-Process -Force`, a TerminateProcess), `claude.exe` was gone at +2 s and its grandchild was still alive at +2 s and +10 s; the quit path (`shutdown()`, the synchronous `taskkill.exe /T /F` by full path, then exit) left nothing at +2 s. Not measured: whether the real Claude Code starts long-lived children in this mode (built-in tools are off and the MCP server is http, so it may start none; a runtime that spawns through libuv, as Bun does, puts its own non-detached children in its own kill-on-close job, so only its detached or plain-`CreateProcess` children would survive). Fix, designed and not built: a `cynod` launcher subcommand on Windows that creates a Job object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` and no breakaway flag (the job calls of `cynod/internal/engine/memcap_windows.go`), puts itself in it (nested under libuv's job), and starts `claude.exe` with the inherited stdio and the same argv, exiting with its code; every descendant then stays in that job and dies when the launcher dies, which dies with the host (or by `taskkill /T /F` as now). It needs the cynod path in `claudecli.ts` (a setter, as `setClaudeCwd`) and a Windows selftest with a compiled stand-in `claude.exe`. Tested with bash as `/bin/sh` only; dash (Debian, Ubuntu) and macOS sh are not measured.
9. Plain-text name "Claude Code (your own install)"; no logo, no endorsement wording.
10. Privacy text in Settings > AI; logs hold provider, model, token counts and error codes only.

**No file reads through the turn's text (2026-11-14).** Claude Code reads a file that the stdin text names as an at-mention (a whitespace-delimited `@<path>`, or `@"<path>"` after a space) and sends its content to the model as a Read result; `--tools ""` and `--safe-mode` do not stop it, the init does not show it, and any text of a turn can carry such a name (a fit name, a description, EFT text, a tool result, a chat line). A probe on Claude Code 2.1.325 (one real chat turn, a temp file holding a random marker) got the marker back. Four layers keep it out: (1) `flatten` puts U+2060 WORD JOINER right before every `@` of every message (`defuse` in `claudecli.ts`), so no `@` starts a mention (the rule needs the `@` at a token start, after `。、？！`, or as `@"` after a space); (2) every turn runs with `CLAUDE_CODE_DISABLE_FILE_MENTIONS=1` (a mention stays a bare reference, nothing is read); (3) the `--settings` file denies Read (`permissions.deny`: `Read`, `Read(//**)`, `Read(~/**)`; Claude Code checks a mentioned path against the Read deny rules, the flag source included); (4) an ask turn also runs with `CLAUDE_CODE_DISABLE_ATTACHMENTS=1`. A chat turn does not get (4): on 2.1.325 it also drops our MCP server's instructions and deferred tool list. Measured 2026-11-14 with the real 2.1.325 binary pointed at a local fake Messages API (no account, no model): without a layer the request held the marker as a Read result in a chat and in an ask turn; each of (1), (2) and (3) alone kept it out of a chat turn, (3) and (4) each alone out of an ask turn, and all layers together out of both, with the chat request still carrying our server's tools. A mention in the system prompt file is not read. Every turn runs with `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` (no CLAUDE.md, the user's home one included). The variables are set on top of the whitelist (`turnEnv`), which drops every `CLAUDE_CODE_*` of the host. Claude Code answers only the plugins that come with the app (`AiService` option `builtIn`, the host's `isBuiltInPlugin`; a test build also counts its `dev.evecyno.*` fixtures): a plugin that is not built in does not see it in `providersFor`, is asked for no gesture, and its turn ends `no_provider` before anything starts (log `ai: claude-cli refused, plugin not built in`). The gate has no end condition: it stays until a later decision removes it. Settings > AI follows the same rule: `ai.plugin.set` refuses Claude Code for a plugin that is not built in (`not_permitted`; a saved choice keeps its value and its cap can change), and the row's `claudeCodeUnavailable` flag drops Claude Code from that plugin's Provider menu, and the select text reads "Claude Code, not available for this plugin" only when the saved choice is already claude-cli (check `HA-builtin-only`, `selftest-hostui-ai`). The reply's text never carries U+2060: the provider strips it from every text delta and from the result's text when that is the reply (`undefuse`; a delta or result of only U+2060 sends no text event; check `CC-undefuse`, `CC-undefuse-result`), since the model may copy the joiner back; the next turn's defuse adds it again. Residuals, verified in the 2.1.325 binary: a managed `allowManagedPermissionRulesOnly: true` ignores the permission rules of `--settings` files (layer 3, the Read deny rules, is gone), and a managed `env` could override the turn switches (layers 2 and 4); chat would then rest on the defuse plus `CLAUDE_CODE_DISABLE_FILE_MENTIONS` (or the defuse alone). Windows was not measured (a typed mention skips the UNC check there; the defuse and the variable apply on every platform). A chat turn (no `ATTACHMENTS`) still turns `@eve-cyno:<uri>` into an MCP resource read; only the defuse stops it (our own server, public data). A chat init without the `tools` list or the `mcp_servers` list fails closed (`chat tools=none`, `chat servers=none`, the failed sentence). Checks: `CC-mention-rule`, `CC-defuse-unit`, `CC-mention-defuse` (ask and chat), `CC-turn-env` (ask and chat), `CCT-settings-read-deny`, `CCT-chat-init-lists` (`selftest-ai-providers`), `CCS-builtin-only` (`selftest-ai`). The canary is `npm --prefix host run livetest:claudecli -- --turn --mention [--ask]` (one real turn, run by hand only): it prints `marker-in-reply` and exits 1 when the marker came back.

**Behaviour.** The provider offers the data API's tools through MCP: Claude Code runs the tool loop itself against the keyless endpoint, its models are `tools: true`, the host drops the plugin's tool list for this kind (`AiService`), the AI Chat plugin offers no list and shows no "No EVE data" warning, and a call of our server shows as a `Used tool: <name>` line in the reply text (until plugin API 1.26.0; since then a `tool` event, see "Turns per ask as a number, and the tool event"), and the attribution of the MCP results (a licence condition) is shown once after the reply as one `Sources: Name <url>; ...` line, read from `tool_use_result._meta["eve-cyno/attribution"]` of the stream (Claude Code 2.1.317 delivers the tool_result text as the first content block only, the structured attribution is in that field; only https urls) (a call of a tool of the EVE server is a `tool` event since plugin API 1.26.0; a call of any other tool is not shown). The calls leave from the user's machine through Claude Code, so the host broker, its per-plugin quota, the broker's round and size limits and the attribution list do not apply to this provider; the keyless tier's own limits do. A result with `permission_denials` and no text ends the turn with the `failed` sentence. `maxTokens` of a request is ignored (print mode has no flag for it; a documented exception in the spec). A turn that fails before its first event records no usage row (the failures are mostly turns that never reached a model, so an estimate would charge the plugin's cap for nothing). Usage is the child's reported usage when its result carries one and a characters / 4 estimate otherwise; every row of this provider is marked estimated and `cli`, and there is no price. The checks: `AC-claude-cli-by-name`, `AC-claude-cli-chat`, `AC-claude-cli-quit` (`--test=aichat-plugin`, fake `claude` from `host/src/fakeclaude.ts`; inside Electron the shim sets `ELECTRON_RUN_AS_NODE`).

**Init check (fail closed).** The stream's `system/init` event is judged when its fields are present: a tool that is not `mcp__eve-cyno__*` (a built-in, another server's, e.g. a claude.ai connector or ToolSearch), our server missing from `mcp_servers` (`--safe-mode` dropped the config) or reported with a status other than `connected`/`pending` ends the turn before any text. A tool problem gives the `failed` sentence, an MCP problem the `dataDown` sentence ("Claude Code could not use the EVE data service"); the host log gets counts and a status word only, never a tool name.

**Memory files above the cwd** (checked 2026-11-04 with real turns, haiku): under `--setting-sources project` Claude Code still reads `CLAUDE.md` from every parent folder of the cwd, and, when the cwd is under the home folder, the user's `~/.claude/CLAUDE.md` too. The provider therefore refuses a turn (`contextAbove` sentence, claude never started) when `CLAUDE.md`, `CLAUDE.local.md`, `.claude/CLAUDE.md` or `.claude/rules` exists in any parent of the cwd, except the user's own home folder (those files are the user's own instructions, not a stranger's). Only the fact is checked; the file's content and path are never read or logged. Selftest `CCT-parent-memory`.

**Not confirmed without a real machine** (manual checks, run by hand only): a big `get_fits` result does not cut the attribution; `--system-prompt-file` is read; the exact auth-failure texts and the AUTH regexes; the `loggedIn` field of `claude auth status --json`; on Windows the `.exe` picker and the `.cmd` refusal (on Windows `selftest-ai-providers` skips every process check, `CC-skipped`). The quit path's `taskkill.exe /T /F` by full path was measured on Windows on 2026-11-09 (above).

## Store service facts (API 1.12.0, 2026-11-04)

The plugin database ("store service"). Shared source `packages/store-core` (its README). Runtime: Electron 45.8.2, Node 24.24.0, SQLite 3.54.1 (from 2026-12-23; before: Electron 44.8.0, Node 24.22.0, SQLite 3.53.4). Linux numbers are from the spike and the probes, and all figures below were measured on Electron 44.8.0 (not re-measured on 45.8.2); Windows numbers are from a run on Windows 11 (NT 10.0.26200, Ryzen 9 7900X, Defender real-time on) over ssh, 2026-11-04.

**SQLite 3.54 (Electron 45.8.2, measured 2026-12-23).**
- The authorizer now sees functions in DEFAULT at CREATE TABLE, at ADD COLUMN and when the default is used (3.54.0 release note), so a denied function in DEFAULT is refused at prepare with `not authorized to use function: X` (code `bad_params`) before `definitionProblem` runs. A planted DEFAULT in a crafted file can no longer run on insert (measured with a scratch probe on 3.54.1, not a committed test). `sqlite_log` changed from INNOCUOUS to DIRECTONLY (flags 0x200800 to 0x80000, not in the release notes), so it cannot appear in a schema (`unsafe use of sqlite_log()`). CHECK and generated columns behave as before; `alterDryRun` and `definitionProblem` still cover them. Inventories: the same 196 functions and 11 modules; compile options add `MAX_SCHEMA=10000000` and move to `COMPILER=clang-24.0.0`.

**Process model.**
- One Electron utility process per plugin that has a database open, forked at the plugin's first `db` call (`spawnStoreProc` in `host/src/plugins.ts`): `serviceName: 'EVE-Cyno database: <id>'`, `stdio: 'pipe'`, `execArgv: ['--max-old-space-size=256']`. Its output reaches main's console as `[store]`.
- `node:sqlite` runs only there; main never opens a plugin database and its require graph never reaches the engine (`PK-store-not-in-main`).
- Fork to ready 56 ms cold on Linux (48 ms on Windows); a message round trip 0.5 ms (0.3 ms); a database open 0.1-0.7 ms (9.8 ms on Windows). Closed after 120 s without a call (interim; `STORE_IDLE_MS`), on plugin stop, suspend, uninstall, memory pressure and quit.
- The process is not sandboxed. Electron offers no sandbox option for a utility process, and Node's `--permission` model is not applied there (`process.permission` is undefined), and `node:sqlite` ignores it where it is. Seccomp is off and the process can read the user's files. This is why `db` is for built-in plugins only (the built-in-only gate below).

**Environment and working directory.**
- `env` is `{ EVECYNO_STORE: '1' }`, plus `SystemRoot` and `windir` copied from main on Windows. It must never be empty: `env: {}` gives the child main's whole environment (130 variables measured), while a non-empty object replaces it (Chromium adds only `DBUS_SESSION_BUS_ADDRESS` on Linux).
- `cwd` is the plugin's `db` directory under `<userData>/plugins/<id>/db/`. The path is built only from an id that passes `isPluginId`; a link there stops the spawn.
- Windows: the probe process started with the same env and cwd reported keys `EVECYNO_STORE`, `SystemRoot`, `windir` only and the right cwd (PASS); the real store opens under that minimal environment (PASS). Limits: on Linux the check reads `/proc/<pid>/environ` of the real process; on Windows it checks a probe process started the same way, because Windows has no `/proc`, so it proves the spawn options, not the real process's block. `DBUS` and the keychain reach are not tested. Long ids (167-character database path) and reserved device names as ids (`con.nul.aux`) open fine on Windows; ids with a leading uppercase letter, a trailing dot or `~1` are refused by the id rule.

**Quota.**
- `PRAGMA max_page_count = quotaMB * 256` (4 KiB pages) on every open and on a quota change. SQL can raise the limit itself (measured: 999999), so the guard denies every form of that pragma and only the host sets it.
- A write past it fails with errcode 13 (`database or disk is full`) and SQLite rolls the whole transaction back; a later delete and insert work. The host maps it to `too_large` when `page_count >= max_page_count - 8`, otherwise to `unavailable` (the disk). Measured: 2041 rows of 4000 bytes in 8 MiB on both platforms.
- The limit counts database pages, not the `-wal` file: an 8 MiB attempt left a 6.6 MB WAL. After a write that leaves the WAL above 4 MiB the engine runs `wal_checkpoint(TRUNCATE)`; `journal_size_limit` is 4 MiB; the WAL is also truncated at close. Disk use is at most the quota, plus one kept damaged copy, plus the WAL of the largest single write.
- A lowered quota cannot go under the current page count: reads and deletes work, growing writes fail `too_large`, and `usage().bytes` can exceed `quotaBytes`.

**Time caps.** There is no interrupt or progress handler in `node:sqlite`, so a runaway statement (a recursive CTE without a stop) never returns. Main starts a timer per posted call and kills the process: `query` 10 s, `write` 30 s, `migrate` 120 s, `usage` 5 s, first open with `quick_check` 60 s, idle close 10 s, stop 2 s. The call fails `timeout`; WAL rolls an open write back at the next open; the waiting calls run on a new process. Kill to exit 4-8 ms on Linux (1.4-1.6 ms on Windows); respawn plus open 32-46 ms (37-45 ms on Windows). Unexpected exits respawn after 0 s, 1 s, 5 s, 30 s; after 5 in 10 minutes the store stays down for that plugin until it starts again.

**Watchdog, and why.** Children do not die with main during a statement. A utility process learns that main is gone from a closed `parentPort`, which is an event on the JS thread; a thread inside a long SQLite call never sees it. Measured on Linux: main killed with a child inside an endless recursive CTE, the child kept running. So `store-proc.ts` starts, at its first `open`, a `worker_threads` worker (off the JS thread) that checks main's pid every 500 ms and kills the process when it is gone (`EPERM` counts as alive). The process installs no SIGTERM handler: `utilityProcess.kill()` sends SIGTERM on POSIX, and a JS handler could run only after the statement. Windows (`--test=store`, taskkill `/F` on main only, no `/T`): the database process follows on its own (PASS). Windows file locks (an open file cannot be deleted): after `utility.kill`, `taskkill` and a kill of main mid-statement the db, wal and shm files are deletable at the exit event (1 ms poll); an orderly close leaves only the db file. Uninstall and wipe wait for the exit before they delete.

**Reply-port bridge.** A page's call goes preload, main's dispatcher (grant, rate 100 a second, size 2 MiB), the store host's FIFO (one call in flight per plugin, at most 32 waiting and 8 MiB of waiting params), the process. The result goes straight from the process to the page's preload over a per-page `MessagePort` (`eve-cyno:store-port`); main gets a small `done` and never copies rows. Rows are arrays plus a column list, structured clone, at most 1 MiB and `limit` rows per call. Measured: 100 000 rows cross the boundary in 40-100 ms on Linux (82 ms on Windows) in 9 pages of 1 MiB; `--test=store` on Windows: a 100 000-row swap 47 ms, keyset paging 88 ms, a 40-page flood (1 377 360 rows) in 1855 ms with main's longest event-loop stall 12 ms (limit 50 ms). A page reload drops its waiting calls (`unavailable`) and the result of a call in flight.

**Built-in-only gate.** `db` exists only for a built-in plugin (the caller's rule and `fromBundledRoot`, as for `data`); test builds treat `dev.evecyno.*` fixtures as built in. A third-party plugin that declares `permissions.database` still loads, gets no consent line and no grant for it, and sees `features.db === false`. Reason: a SQLite memory-safety bug reached by plugin-chosen SQL in an unsandboxed process is a full escape from the plugin sandbox; only reviewed SQL reaches the engine now. Moving to every plugin needs a new decision (a contained WASM engine is the later option).

**Windows results.** Same quota result (2041 rows, errcode 13) and the same FTS5, `setAuthorizer` and authorizer behaviour as Linux. The SQLite compile-options pin first failed on Windows because the compile options list `MUTEX_W32` where Linux lists `MUTEX_PTHREADS`; the pin now ignores the platform mutex option (`ef64465`). System Node 22 on Windows has no `setAuthorizer` (66 of 67 store-core tests failed), so `test.ps1` runs the package on Electron as Node. The full `--test=store` step passes in 10 s. Two skips remain by design: the Privacy row (the design port is the owner-delete half) and a Linux-only `/proc` read.

`plugin-fitmanager` hit the same wall (Windows run 2026-11-05: 111 of 1599 tests failed with "store fake needs Node 24 with node:sqlite setAuthorizer" on system Node 22), so `test.ps1` runs its tests on Electron as Node and only the build stays on system node. `test.sh` needs no change: Linux system Node is 24.

**Open item: PSS against RSS.** The spike saw about 100 MB RSS for one store process on Linux (192 MB working set after the 100 000-row runs; 97-143 MB RSS and 141 MB working set on Windows). The egress process is listed above at 25-31 MB **PSS**. RSS counts the shared Electron pages in every process, PSS splits them, so the two are not comparable and nothing is decided on RSS. Not measured yet: PSS of the store process from `/proc/<pid>/smaps_rollup` (and `privateBytes` on Windows) at open, after a swap, after a large `GROUP BY` and after 60 s idle. The idle-close constant stays at 120 s until then. Rule when measured: PSS at open at most 30 MB gives 600 s; 30-60 MB keeps 120 s; above 60 MB gives 60 s and a budget line here.

**Electron upgrade checklist.** Add "SQLite CVEs between the pinned and the new version" and re-pin the compile-options pin (`packages/store-core/README.md`).

**What the owner deletes work added** (built 2026-11-04, see "Owner deletes facts" below): owner deletes, `whileOpen`, `deleteFiles`, the pending-delete record, `db.backup()` and `db.restore()`, the Privacy `Database` row. Not covered there: the Windows uninstaller's "Also delete my data" option (`host/build/installer.nsh`) removes the whole profile (every database and the pending-delete file) outside the host, so nothing may assume the pending file survives.

## Owner deletes facts (API 1.13.0, 2026-11-04)

Owner deletes for the plugin database: removing a character, narrowing a selection, revoking Characters, uninstalling, the grant wipe and the sweep. Sources: `host/src/ownerdelete.ts`, `host/src/storehost.ts`, `packages/store-core/src/engine.ts`.

- **The record.** `<userData>/pending-store-deletes.json` (`{ version: 1, items }`, atomic writes, at most 256 KiB, 256 plugins, 1000 ids per list). An item holds what is owed for one plugin: `owned` (ids or `all`), `keep` (delete every owner not listed), `file`, `restore`, `sweep`, `vault` (ids whose vault removal is owed), `tries`, `error`. It is written before anything is stopped, so a crash replays at the next start.
- **Order of steps.** Record, stop the plugin, `vault.remove`, delete the rows, restart the plugin, clear the item. If `vault.remove` fails and the id is still in `vault.list`, nothing is deleted, the record is cleared and the plugins restart. Any other failing step keeps the item and sends a host notice; the next start replays it. A replay whose `vault.remove` fails keeps the character's rows. `removeCharacter` retracts and settles the vault debt under the plugin locks; add, step and retract run under one plugin lock.
- **Flags.** `deleting` on the store host's plugin entry stops every call from spawning a process on the file and spares the idle tick. A plugin with an owed delete is held (not started) until it is done; a restore whose drop failed holds the plugin in the store host until the replay. An unreadable record holds every plugin with a database: the start gate fails closed.
- **Unreadable record.** A record that does not parse, has the wrong version or is too big is renamed `pending-store-deletes.json.bad-<ms>`, the user gets a host notice, and the record is rebuilt as restore plus sweep for every plugin with a database. A locked file is not set aside: the gate holds until it reads.
- **Sweep trust rule.** A sweep deletes the rows of every owner the vault list does not hold. It runs only with a trusted `vault.list` answer: an array of integer ids. A non-array answer, one malformed entry or a missing vault is untrusted, the sweep is skipped and stays owed.
- **Restore and backup.** Both need a user gesture and a host dialog. Backup is `VACUUM INTO` a temp file beside the database, copied to the chosen path (exclusive create, then rename). Restore copies the chosen regular file to `restore.tmp` (at most twice the quota), checks it in the store process (`verifyBackup`: this plugin's id, `quick_check`, schema, size) and only then swaps. The check puts the file into the engine's form with `VACUUM INTO restore.tmp.vac` and a rename over `restore.tmp`, never a plain `VACUUM`: a plain one builds a temp database that spills to a temp file past the page cache, and the Windows store process has no `TMP`/`TEMP` (so: no temp files). A failed check removes `restore.tmp*` including the `.vac` copy. The old file and its `-wal` are linked aside as `restore.old` and put back when the rename fails; the swap never leaves `main.sqlite` missing. After the swap the rows of owners the plugin may not see are dropped; with no trusted vault list the restore is refused or stays owed.
- **`restore.old` recovery.** If `main.sqlite` is missing and `restore.old` exists (a crash between the two renames), the next open of that plugin's file renames `restore.old` (and its `-wal`) back to `main.sqlite` before anything else (`recoverMain`). `restore.old` goes away with the database on a whole-file delete.
- **Stream save caps** are in the Files section above; unchanged by the owner deletes work.
- **`secure_delete` and the log.** The engine opens a writable database with `secure_delete=ON`, so freed pages are zeroed; say "deleted", never "overwritten" (old `-wal` frames before a checkpoint and `.corrupt-*` copies are what can remain). Every owner-delete op is one all-or-nothing transaction that ends with `wal_checkpoint(TRUNCATE)` and rejects `busy` when the log could not be truncated, so no deleted row stays in the `-wal`.
- **Compaction after a large delete** (2026-11-09). `usage().bytes` is `page_count - freelist_count` pages, so it always fell after a delete; the file and its `-wal` did not (they stayed at the peak until the store closed; a probe log shows the peak file at `fileBytes` 4808760 against `bytes` 4804608, so the gain is the main file shrinking, and the WAL is truncated after every step). After every commit (write, migrate, owner delete or keep, wipe) the engine checks the free pages: at least 256 (1 MiB) and at least a tenth of `page_count` runs `PRAGMA incremental_vacuum(1024)` steps, each followed by `wal_checkpoint(TRUNCATE)`, for at most 50 ms (the engine's injected clock) on the writer inside the same call, only on a file with `auto_vacuum=INCREMENTAL` (read once at open; any other mode is never compacted); one step frees 1024 pages but can write 2-3 times as many to the WAL (parent, overflow and pointer-map pages), bounded and truncated after every step; the next commit or close takes what is left. No plugin API change. Smaller deletes keep their free pages for the next insert. `incremental_vacuum` needs no temp database and no extra disk (unlike `VACUUM`), every step is its own transaction (a crash keeps the last finished step), and root pages never move, so owned-table identity holds. Measured (SQLite 3.51 under Node 24, Linux NVMe): a 70 MiB file with 90 % deleted, 16 steps of at most 8 ms; a 20k-row delete keeping 2000 rows goes from 4.8 MB `fileBytes` to 0.34 MB, equal to `bytes`. What it does not fix: a delete that leaves pages half full (every second row) frees no pages, so `bytes` stays near the peak; only `VACUUM` repacks pages, and it is not run (temp space, Windows renames).
- **`.corrupt-<ms>` copies and the trade-off.** A damaged database is renamed `main.sqlite.corrupt-<ms>` (with its `-wal`), a fresh one is created, and only the newest copy is kept: it may hold the user's own rows. A delete that names owners removes every `.corrupt-*` copy. A sweep with nothing owed to a named owner keeps the copy: it may be the only copy of the plugin's local rows. Cost: deleted character data can survive in that copy until the next owner delete or a whole-file delete; the damaged notice is always sent.
- **FTS5 and REAL ids.** An owner delete or keep must not wipe the FTS5 rows of other owners when ids are stored as REAL (an FTS5 finding); the no-delete guard runs on real files.
- **Revoke text.** Revoking Characters on a plugin with a database says `Everything <name> read with your characters is deleted. Your own rows in its database stay.` The grant wipe filter still clears `storage.json` except `__settings` and the web partition (decided 2026-11-04).

## Fit engine (API 1.14.0)

Plugin-facing text: `packages/plugin-api/README.md`, section "Fitting engine".

**Hash fields (API 1.15.0).** `parse` gives each fit `line` (1-based header line) and, when the hull resolved, `hash`, `hashVersion` and `designKey`; `hash` answers `designKey`; `fromEsi` answers `hash`, `hashVersion` and `designKey` of the fit it returns. `designKey` is `toEsi` -> `fromEsi` (fitting_id 0) -> `hash`, computed inside the engine (`cynod/internal/engine/hash.go`), so it equals the plugin's former `hashEsi`; it differs from the older `fit.HashESI` for a fit with more than 512 ESI items (`toEsi` drops the tail as `tooMany`). The host passes engine results through unchanged, so only the types, `HOST_API` and the snapshot `api/1.15.0.d.ts` moved. A parse of a 1 MiB paste of small fits can pass the 4 MiB result cap (`too_large`); the new fields add about 190 bytes per resolved fit. Parse answers `too_large` early from a running lower bound of each fit's encoded size (`minEncodedSize`); the real cap check still runs after encoding, `cur.finish()` still hashes each fit before the check, and the check stops after about 4 MiB worth of fits.

**Data `5c39f28` (cynod pin).** `canUse.missing` is direct-only: the engine lists an item's own unmet skills and never the prerequisites of a skill the pilot has trained; the training list is `requiredSkills().all` (data `withPrereqs`: the missing own skills first, then their unmet prerequisites, a skill twice at the higher level). The fit manager uses the training list in these places (`src/logic/trainlist.ts`): the rail's Missing skill lines, the "Cannot fly" list, the Fly as and Compare counts, and the AI tool `character_skill_gaps`. The AI tools `fit_explain` (`missingSkills`) and `fit_evaluate` (`violations`) still return the engine's own-skill violations. A failing `requiredSkills` falls back to the own missing skills (`trainingListOrOwn`); `character_skill_gaps` then sets a `notes` text saying the list holds the own skills only and may be incomplete (`trainingListChecked`, `GAPS_OWN_ONLY_NOTE`); "Can fly: temporary" counts only an item's own (`direct`) expert-system skills, and the fake engine follows the same rule. An offline module reports no CPU or PG, and a charge larger than its module's hold is illegal. The fake still checks charge size by equality, not by the hold. A module that does not cycle (Assault Damage Control, Micro Jump Drive, cloak) stays idle unless its state is `active` or `overheat`; the desktop fit format has only `online`, `offline` and `overheat` (`cynod/internal/engine/convert.go`), so the active effect of such a module no longer counts and the EHP of a fit with an Assault Damage Control changes with this pin. Still open: the missing `active` state. `tank.activeRepPerSec` is local repair only (a remote repairer no longer counts, a hull repairer does).

**Implant bonuses (API 1.21.0).** `fit.implantBonuses({ implants })` answers `{ items, totals, sets, unknown, ignored, engine }`: the bonus rows of 1 to 10 implants as the game lists them, resolved together (`cynod/internal/engine/implantbonuses.go`). The host pick (`pickImplantBonuses`, `hostapi/fitmethods.ts`) takes `implants` only: 1 to 10 integers, each a positive int32; an empty list, an eleventh id, a non-integer or an unknown field is `bad_params`. Same caps as the other fit methods (50 calls a second, 4 in flight, 30 s). The method is in `FIT_METHODS`, the preload list and `FIT_PICKS`; HOST_API, the package, the store stamps, the snapshot `api/1.21.0.d.ts` (1.20.0 pinned by hash), the README and the surface test moved with it. A plugin that calls it asks for `^1.21`. Each total carries `targets` (`[{ kind: 'ship'|'pilot'|'group'|'skill', name? }]`, structured, no wording): the engine groups the carriers of one attribute by their modifier tuples (data module `fit/gofa.implantTotals`), so one attribute can have several totals; `skill` names the SDE skill type, `group` the SDE group (from the engine pack's `groups`), a target with neither and a domain other than ship or character is left out, and a group the pack cannot name too (group 475, one implant); empty when none is left.

**Implant slots and sets (API 1.20.0).** `fit.implantSets` (no parameters, same caps as the other fit methods: 50 calls a second, 4 in flight, 30 s) answers `{ sets, engine }`: the engine derives the 56 set-grade entries once at start from the SDE (`cynod/internal/engine/implantsets.go`, `gofa.ImplantSets`). A set id is `"<set-key attribute id>:<grade>"` in lower case (`"838:mid"`), `"<key>:none"` and `grade: null` for the ungraded Genolution set. `implantSlot` (1 to 10, attribute 331) is on `searchItems` rows (left out when none) and `itemInfo` (`null` when none; AU-79 has slot 79 and gets none), and `searchItems` takes an `implantSlot` filter (`pickSearchItems`: an integer 1 to 10, else `bad_params`). `FIT_METHODS` has 19 names now (`implantBonuses`, API 1.21.0).

**Skill levels, solver and jobs (API 1.16.0).** Host side only; the engine does the work (`cynod/internal/engine`: `solvemethod.go`, `jobs.go`, `requiredskills.go`).
- **Picks** (`hostapi/fitmethods.ts`): `pickSkills` takes `allV`, `allZero` and `levels` with `implants` (at most 1,000 pairs, a skill once, levels 0..5, at most 10 implants). The seven new methods are in `FIT_METHODS` (17 names) and in the preload `fit` entry; `jobsHeld` and `jobDrop` are in neither. `requiredSkills` and `canUse`: 1 to 512 type ids (`bad_params` over, as the engine). `solve`: `policy` with all five fields, at most one gate per stat, `atLeast` 0..100, `target` for `convert` only, prices up to 512. `jobStart`: up to 5,000 pairs, fits times hulls (`too_large` over, whichever list is long; an empty list is `bad_params`), a ref of 1 to 128 bytes once, a hull once. A job id is 32 lower-case hex digits; `jobPage` `limit` 0..50 and `cursor` at most 100 bytes. The calls keep the 30 s limit, the 4 MiB result cap and the per-plugin caps (50 a second, 4 in flight).
- **Levels base (API 1.18.0, engine side)**: `{kind:'levels', levels:[[typeId,level],...], base:'allV'}` counts every skill the pack knows as V unless a pair lists it (level 0 too); `base` `'allZero'` or absent is the 1.16.0 behaviour; any other value is `bad_params` at `skills.base`. The reported kind stays `levels`; `levels: []` on `allV` equals kind `allV` (soft CPU/PG band, no estimated flags). Unknown ids are still ignored and counted.
- **Hull skill floor (data `ae2c7dc`, `6e86447`; engine option `StatsOpts.AbsentHullSkillAtI`, `solve.Request.AbsentHullSkillAtI`).** A hull or subsystem skill that a `levels` pilot does not list counts level I in the numbers, like the game's fitting simulation; `skillOpts` sets the option for kind `levels` only, `allZero` and `allV` never have it (so "All skills 0" is every skill at 0), and `runSolve` passes it to the solver. A skill the pilot lists at 0 is never raised. `requiredSkills`, `canUse` and skill violations still report a missing skill as missing. A what-if override to 0 on a character base is dropped by the plugin (`skillsource.ts`), so there the hull skill is absent and counts I; on the All-skills-V base it is sent as a listed pair and stays 0 (a known issue).
- **Error table.** `bad_params` and `too_large` pass the engine's text when it starts with a field path (`spec.fits[2].ref: listed twice`, `spec: at most 5000 pairs (fits x hulls)`, `fit: fit too large`); any other `too_large` is `fit: result is larger than 4 MiB`. `not_found` is always `jobId: no such job`. `rate_limited` passes `jobs: 4 jobs already wait` or is `fit: too many jobs are waiting`. Everything else is `internal`.
- **Jobs** (`hostapi/fitjobs.ts`): a record `jobId -> { pluginId, gen, last }`; `gen` is `FitEngineLike.generation()`, the number of the engine process that is alive (`undefined` while none is). Another plugin's id is the same `not_found` as an unknown id, and the engine is not called. One job per plugin: before it refuses a second `jobStart` the host asks the engine about the plugin's queued or running job, so an ended job does not block. A job of another generation answers `lost` (last seen queued or running) or `expired` (last seen ended, with the last `unread`); `jobPage` of it is `not_found`, `jobCancel` answers the same `lost` or `expired`. `forget` keeps the jobs; `purge` sends `jobDrop` for the live ones (`FitEngineLike.internal`) and forgets the records, and a `jobStart` in flight at a purge drops the job it made (`unavailable`, `fit: the plugin's jobs were cleared`). `forget` also orphans a `jobStart` in flight (its caller is gone): the start slot is freed so the new page can start, and the reply drops the job and makes no record. A `jobStart` that times out host-side (30 s) is remembered per engine process by request id: its late result is dropped in `FitEngine.onLine`, and a `jobId` in it gets an internal `jobDrop`. At most 16 records per plugin; an active job on the live engine is never dropped; the oldest job with nothing unread goes first, then the oldest ended one, and a trimmed record of the live engine is dropped there too. `FitCaps` (50 a second, 4 in flight) are per page generation: `forget` resets them while job calls survive it. `info()` solver figures are optional in the d.ts (absent when the engine reports none); an `expired` status after an idle stop may lack `endedAt` (the idle check's `noteHeld` has none). `noteHeld` takes a `jobsHeld` answer (the supervisor's idle check) into `last`. `FitEngine.internal`, the idle hold and the `plugins.ts` purge hooks build on these.

**What runs.** `cynod engine` (stdio NDJSON, handshake event `engine.ready`) is one process for all plugins, supervised by `FitEngine` (`host/src/fitengine.ts`). It starts at the first `fit` call, stops after 300 s without a call (estimate), and restarts lazily after a crash with backoff 0, 1, 5, 30 s. Five exits in 10 minutes make it unavailable until the oldest exit leaves the window. A protocol mismatch, an `engine.failed` event, exit 4 or exit 64 (usage error: the engine rejected its flags) while starting is a sticky `failed` until the app restarts; exit 2 (a Go runtime fatal error) is an ordinary crash with back-off. A killed engine is detached at once, so a new one may start before the old one exits. `info()` answers from known metadata and does not keep the engine alive. The engine has no network, vault or ESI access; `cynod serve` is unaffected by an engine crash.

**Memory cap, three layers** (1024 MiB, an estimate, not measured under real load): the engine's own limit and watchdog (exit 3), the host backstop on Linux (reads `VmRSS` from `/proc/<pid>/status` every 5 s, kills over 1.25 times the cap), and a Windows Job object (`memcap_windows.go`, standard `syscall` only: `golang.org/x/sys/windows` imports `net`). The engine only matches pids of its own children.

**Windows memcap contract** (`jobLimitBytes` in `cynod/internal/engine/memcap.go`). The Job limit is `cap + max(cap/4, 160 MiB)`: 1280 MiB for the production cap, 176 MiB for the 16 MiB test cap. (128 MiB until subset format 2, whose pack load grows the heap by 60 to 62 MiB in a fresh product process, measured 2026-12-05; the bound is twice (the pack load plus 8 MiB of startup), so the test allows 72 MiB of growth and measures it in a re-exec'd child, since the leftover of earlier tests inflates an in-process number. Re-measure at every pack bump.) The watchdog polls every 250 ms, while the Job fails a commit at once; the pack load alone holds about 35 to 50 MiB within milliseconds. At the old 1.25 x (20 MiB for a 16 MiB cap) the Job won that race: the Go runtime died with `fatal error: out of memory` (exit 2, GUI gate) or did not exit within 30 s (unit and packaged gates), and the 16 MiB check never saw exit 3. So: the watchdog ends an engine over its cap with exit 3 on every OS; the Job is only the backstop for growth faster than the watchdog sees, and its death is a Go runtime fatal error, exit 2. The host treats 2 and 3 alike, as an ordinary crash with back-off (never sticky). A process never leaves its Job, so an in-process Go test passes its own limit (`Options.limit`) and only re-exec children run under the real Job. Pinned by `TestMemcapReexecExits3` (now on every OS), `TestMemcapJobLimitLeavesTheWatchdogRoom`, `TestMemcapJobMarginCoversThePackLoad`, `TestJobLimitEndsARunawayWithExit2` (the Job on Windows, the same harness under `RLIMIT_AS` on Linux), `FP-memcap-a` and `FE-handshake-engine.failed-event-and-exit-4-fail` (exit 2 and 3 while starting).

**Why the Job death hung on Windows, and the fix** (2026-11-06; Windows, Go 1.27.1, 3 of 3 runs the same). The child under the 144 MiB Job printed `runtime: VirtualAlloc of 16777216 bytes failed with errno=1455` and `fatal error: out of memory` at 0.2 s and then never exited. The failing commit is the Job limit itself: the 46 MiB `peakProcess` was read at setup, before the six 16 MiB slices, and the dump shows `private=144 MiB peakCommit=144 MiB`. The runtime's `exit(2)` takes its `suspendLock` and calls `ExitProcess`; `ExitProcess` first ends every other thread, then needs more stack on the throwing thread, and that stack cannot grow because its pages count against the same spent commit limit, so it raises `Exception 0xc00000fd` (STATUS_STACK_OVERFLOW, PC in ntdll, about 6.4 KiB below the stack top). The runtime's handler (`lastcontinuehandler` then `winthrow`) prints it and calls `exit(2)` again, which waits in `lock2`/`semasleep` for the `suspendLock` its own thread holds. The thread dump shows exactly that: one thread left, in `runtime.exit` > `runtime.lock2` > `WaitForSingleObject`. Not WER (no WerFault process) and not `GOTRACEBACK` (single, the production default, and system take the same path). `JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION` cannot help (the runtime handles the exception), and an in-engine deadman thread cannot either (`ExitProcess` has already ended it). Fix: `exitOnStackOverflow` (`memcap_windows.go`, amd64 assembly in `memcap_windows_amd64.s`), installed by `newMemoryJob`, is a first vectored exception handler that calls `NtTerminateProcess(self, 2)` on STATUS_STACK_OVERFLOW: no Go code, no further stack. The runtime never recovers from a stack overflow, so the only change is a prompt exit 2 instead of a hang. Pinned by `TestJobLimitEndsARunawayWithExit2` (now `GOTRACEBACK=single`) and `TestStackOverflowEndsTheProcessWithExit2` (Windows amd64: a raised STATUS_STACK_OVERFLOW ends the process with exit 2 before the runtime prints it); proven on Windows on 2026-11-06 at 116a7e2b: `TestJobLimitEndsARunawayWithExit2` and `TestStackOverflowEndsTheProcessWithExit2` passed 3 of 3 runs each, and the child exited with status 2 after 0.02 to 0.21 s (before the fix the first test hung in 6 of 7 runs). Trade-off: the handler runs first, so any STATUS_STACK_OVERFLOW in the engine process now exits 2 without the runtime's `Exception ... PC=` line and traceback, including one raised by a non-Go DLL. The engine is pure Go and loads no DLL that catches stack overflows. The harness that found it stays: the child's log is streamed, the Job queried every 500 ms, and a child alive after 45 s has each thread's PC and stack dumped, symbolized, before it is killed.

**Gate, limits, errors.** Manifest `permissions.fit: true`; no Settings > Privacy row (nothing leaves the computer). Per plugin: 50 calls a second, 4 in flight (the fit manager's `limitEngine` paces on its side with the same bucket: 50 calls a second, burst 50; idle work such as rehash, ESI swap-in and import keeps 10 tokens for interactive calls; a `rate_limited` answer is retried 5 times after 20, 50, 120, 250 and 500 ms); `pick` (parameter check) runs before the caps, so bad params cost no token. 30 s per call; params 2 MiB; result line 4 MiB; `parse` text 1 MiB; `itemInfo` 512 ids; `query` and `cursor` limited in bytes. Codes: `bad_params` (field name kept through `toApiError`), `too_large`, `timeout`, `rate_limited`, `unavailable`, `internal`, `not_permitted`. An oversize input line makes the engine exit 1.

**Behaviour calls.** Drones launch from active drones only, in fit order, at most 5; a stack the bandwidth cannot hold is skipped and the next stack still launches (as the stats engine does). `stats.drones`: `active`, `bandwidthUsed` and `dps` count launched drones; `inBay` and `bayUsed` count the whole bay. Service-slot modules are `notFittable`. Code-fence lines (three backticks and an optional language tag, nothing else) are skipped as markup; any other backtick-led line is read as content. Non-finite stats clamp to 0 with `flags.estimated` "not computable for this fit" (never seen on real SDE data); only `capacitor.secondsToEmpty` is `null` (stable capacitor). Skills accept `allV` only in 1.14.0.

**SDE pack.** Embedded at `cynod/internal/engine/sdepack/` (`subset.json.gz` 894,073 bytes, `extras.json.gz` 42,333 bytes, `MANIFEST`), SDE build `3682781_20261110`, 53,924 types. Generator `cynod/tools/sdepack` (own module, deterministic: two runs are byte-identical). Regenerate after an SDE update, then update the host:

```
systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 600 env GOWORK=off go -C cynod/tools/sdepack run . -sde <path to sde.sqlite> -out ../../internal/engine/sdepack
```

**Measured (Linux, 2026-11-06).** `Load` 77 ms, heap 17.9 MB after `Load`. Spawn to ready 78 / 76 / 148 ms and 77 / 78 / 77 ms (`selftest-fitproc`). Idle RSS 46-48 MiB; 59 MiB after 6 evaluations (`--test=fit`, Linux only). `evaluate` about 24 ms warm (Tengu, 20-call mean). Fixture check: `./test.sh --only fit --headless` (Rifter dps 116.886, ehp 2870.74, cpu 99.75/162.5, pg 29.8/51.25). `select-steps` has no rule for fit paths, so a fit-only change runs the full gate.

**Measured on Windows (2026-11-09).** Windows 11 build 26200.9711, desktop `14d95f02`, `cynod.exe engine --mem-cap-mb=1024`, `--test=fit` run with scratch Win32 process checks (not committed). Evaluation 1 gives the Rifter dps 116.886 and ehp 2870.74, identical to Linux. `taskkill /F` on the engine: gone in 328 ms; the next call is ok in 123 ms with a respawn (`unavailable` only for calls in flight or during the restart wait). `SystemRoot=C:\Windows` and `EVECYNO_ENGINE=1` are present in the engine env, so `SystemRoot` is enough. Both engines run in a Job with the 1280 MiB limit. Working set: idle 57.5 MiB, peak 66.9 MiB. **Finding:** when the host passes an env, libuv adds 10 more variables on Windows (`HOMEDRIVE`, `HOMEPATH`, `LOGONSERVER`, `PATH`, `SYSTEMDRIVE`, `TEMP`, `USERDOMAIN`, `USERNAME`, `USERPROFILE`, `WINDIR`), as the `spawn` comment in `fitengine.ts` says. The `fit` step is registered in `test.ps1`; its process checks in `testmode-fit.ts` are still Linux `/proc` only.

## Chromium log level (2026-11-09)

In every build `hardenStartup` sets Chromium `--log-level=3`. That hides Chromium ERROR and WARNING lines logged after JS starts (for example a display lost after startup is silent); ERROR lines before JS starts and FATAL still print. Reason: `display.cc:271` "Frame latency is negative" flooded the journal (2 GB in 2 days). Opt in with `EVE_CYNO_CHROMIUM_LOG=1`, or pass `--log-level=N` or `--enable-logging` (also `ELECTRON_ENABLE_LOGGING`); any of these leaves the level to Chromium or the user. `--v` and `--vmodule` count as user logging too. Tests that grep Chromium stderr (the `--test=ozone` no-DISPLAY check) set `EVE_CYNO_CHROMIUM_LOG=1`.

## Optional permissions (plugin API 1.17.0, 2026-11-09)

A manifest lists optional items in `permissions.optional` (`esi`, `network`, `clipboard`, `notifications`, `localNetwork`; `host/src/manifest.ts` `parseOptional`; a manifest with the key needs `engines.eve-cyno-api` with a lowest version of at least 1.17.0, `optionalEnginesOk`). The plugin-facing contract is in `packages/plugin-api/README.md`, section "Optional permissions (1.17.0)". Host rules:

- **`declined` record (`host/src/grants.ts`).** A grant record may hold `declined`, an `OptionalSet` of the optional items the user switched off or refused. Invariant: `granted` never holds a declined item, and the record is read cut to the manifest's optional items. A malformed `declined` is dropped and the record stays, so the next decision asks again, never wider. The request of a plugin is its required part plus every optional item that is not declined (`requested` stays required-only: the first-run sign-in scopes, the onboarding step 2 lines and the Marketplace lines use it; optional items have `optionalRequested`).
- **Refusal.** A refused question about optional items only (`Not now`, or Allow with every new item switched off) writes `declined` and nothing else: no `deniedVersion`, no teardown, no wipe, and the plugin keeps running. A refused required item turns the plugin off as before (`deniedVersion`). The prompt answer carries a `declined` list that the host reads strictly: an answer that names an item the prompt did not offer, or is inexact, declines every new optional item. Nothing is granted without an explicit Allow. `localNetwork` starts off (`STARTS_OFF` in `host/src/optional.ts`): it is granted only when the answer names it in `turnedOn`, which `PromptUi` takes only for a line the prompt shows. Every other Allow writes it to `declined`.
- **Rule R-K.** A kind operation never moves an optional item. Revoke Hosts (`stripKind('network')`) and the Allow that takes the kind back (`takeKinds`) work on the required items only; optional origins keep their own switches in Settings > Privacy. `privacy.ts` draws a kind row for its required items and one row per optional item after it.
- **The data reset follows the final grant.** The wipe that fires when a plugin that could see names newly gets a way out is decided again on the grant that is stored, not on the full request: an Allow with the trigger origin switched off does not wipe, a later Allow of that origin does.
- **Prompts.** An update or install whose new items are all optional is `optionalOnly`: it offers `Not now` and the plugin stays on. A staged update with a required item new keeps `Keep <version>`, an install keeps `Deny`. Every optional row has a switch and an `Optional` tag; the Allow button names the switches that are off ("Allow with 1 off"). A window under 480x400 other than the main one draws a short notice that sends the user to the main window instead of the prompt, so the prompt's footer is never compact.
- **Runtime calls.** `permissions.get` and `permissions.request` are in `hostapi/registry.ts`; `request` needs the main page and one user gesture and allows one open question per plugin. `allowOptional` and `declineOptional` act on a live record only: a record with a `deniedVersion` is `not_permitted`, a record of another version is `not_found`, and a record that changed while the prompt was open answers `kept` with no write. A change of the granted set restarts the page (`loader.ts`), so the API has no change event.
- **`characters.open`.** Opens the overview window on the Characters page (focused on one character) or starts the re-authorisation of one character; a plugin's re-authorisation shows "Asked by <plugin name>." and is not pinned. One user gesture per call.
- **ESI scopes asked per character (2026-11-11 and 2026-11-14).** The registry list `perCharacter` in `host/src/schemas/esi-scopes.json` (10 scopes; `host/src/selftest-manifest.ts` `PER_CHARACTER_SCOPES.size === 10`), with the map `perCharacterGroups` (scope to group name; it was the single name `perCharacterGroup` earlier), is kept by hand in `cynod/tools/genroutes/main.go` beside `standard`; a Go test pins the committed JSON to the Go list. It holds three groups for Assets plus one for Fit: "corporation data" (seven scopes: the six corporation-role scopes and, later also `esi-corporations.read_blueprints.v1`), "blueprint details" (`esi-characters.read_blueprints.v1`), "structure markets" (`esi-markets.structure_markets.v1`) and "saving fittings" (`esi-fittings.write_fittings.v1`). Each scope is a read scope of the ESI document (`allRead`, 58 in the JSON), except two: `write_fittings` (on `perCharacterWrite`) and `structure_markets`, a registered portal scope admitted through the allow-list `perCharacterPortalRead` in `main.go` (`registered` is 67 in the JSON). `structure_markets` is not a read scope of the document's own read set, so `allRead` does not hold it; only `everything` (`registered`) does. The per-character scopes outside `allRead` are exactly {`write_fittings`, `structure_markets`} (`selftest-manifest.ts` `M-perCharacter-outside-allRead`); none is in `standard`. `host/src/optional.ts` reads the list (`PER_CHARACTER_SCOPES`, `perCharacterGroupOf(scope)`). The mark is the host's, never a manifest's; no plugin API minor.
  - *Which scopes.* Per-character scopes are always asked per character (2026-11-11): asking per character is the scope's property in the registry, never how a plugin lists it. A scope is per-character for a plugin when it is in the list and the plugin's record holds it as granted, whether the manifest lists it optional or required, or no longer lists it (`GrantView.perCharacter`, built by `grantsForVault` in `vaultservice.ts`). Moving a scope from optional to required therefore changes nothing; it never fans out to every covered character. Every other optional ESI scope (Fit's included) is asked of every covered character once allowed.
  - *The automatic ask leaves them out.* The vault reads the grant's `esi` minus `perCharacter` for `needed()`, the add round, `characters().missing`, `switchQueueCount()` and the fatigue screen's cause, so an Allow of these scopes starts no sign-in and queues no character; `plannedScopes` leaves them out of the first sign-in. A bundle that holds them (`allRead`, `everything`) asks them of every character: a character is enabled when its token holds the scope and the plugin holds it as granted. No new grant field, no broker filter: the broker's local `scope_missing` refusal ("character <id> has not granted <scope>") already answers per character.
  - *Two entry points.* Settings > Characters (main window only) draws one line per plugin whose grant covers the character and holds marked scopes, optional or required, that the bundle does not (`characters().optional`), with Turn on while the token lacks them. Turn on sends `round.reauth { characterId, turnOn: <pluginId> }` (with the group of the line pressed, so a plugin that holds two groups has two lines); the host checks the plugin and its cover (`not_found`), that something is lacking (`bad_params`), computes the scopes itself and starts a pinned round. `turnOn` beside `byPlugin` or `resume` is `bad_params`; from the overview window it is `not_permitted`. A plugin's `characters.open({ characterId, reauth: true })` is recorded host-side under a number (`characters/reauthasks.ts`, at most 32, cleared when the dialog closes); `wizard.open` carries the number and the dialog's `round.reauth { characterId, byPlugin: true, ask }` takes the lacking marked scopes of the plugin of that ask that are also in `allRead` (`optionalLacking(..., { reads: true })` in `host/src/vaultservice.ts`), for that character only, unpinned. The re-authorisation therefore never adds `write_fittings` or `structure_markets`; the user switches those on only with Turn on of their group. A second ask for the same character while the dialog shows the first therefore cannot take the first one's round over. The plugin id never comes from the renderer. The dialog lists what the round adds and its reason counts these scopes. A group that gained a scope the sign-in lacks (the character holds some of the group, not all) shows the partial line "<n> more permission(s) needed" (`host/src/characters/model.ts` `moreNeeded`: "1 more permission needed", "2 more permissions needed"), and its Turn on asks only that group's missing scopes, for that one character.
  - *In memory only.* `startReauthFor(characterId, pin, extra)` keeps `extra` beside the queue item (`Map<itemId, { owner, scopes }>`, like the pins), not in `vault-queue.json`, which keeps its 0.1.0 shape. The extra is one plugin's: the same plugin's second ask merges, another plugin's ask replaces it and unpins an item pinned only for the replaced extra, so the dialog's Adds note, which names one plugin, names every scope the round adds. `ensureScopes` cuts `extra` to the marked scopes some covering grant still holds, minus the bundle and the token; a pinned item stays while its cut `extra` is not empty. A restart forgets a failed turn-on, and the Characters page shows Turn on again. The grant record keeps its 0.1.0 shape: a 0.1.0 Assets record against the newer manifest is one optional-only ask (`G-assets-010-*` in selftest-grants).
  - *Prompt text.* A marked optional row reads "Through ESI, only for the characters you turn it on for in Settings > Characters." (`host/src/permtext.ts` `PER_CHARACTER_TEXT[group].detail`; "saving fittings" and "structure markets" have their own details). A prompt with at least one marked optional row switched on, or a marked scope among its new required items (`perCharacterNote.required`; the rule is `host/shared/promptnote.ts`), shows the note `perCharacterNoteText()`: the lead `NOTE_LEAD` ("Allow starts no sign-in.") once, then each group's tail once, in the rows' order (`perCharacterNoteTails`; one group alone reads its whole note). The texts of the groups the Assets manifest adds, exactly as `permtext.ts` has them:
    - "blueprint details", detail: "Through ESI, only for the characters you turn it on for in Settings > Characters." Note: "Allow starts no sign-in. To use it, turn on blueprint details for a character in Settings > Characters: only that character is re-authorised. Characters on All read-only scopes or Everything already have it."
    - "structure markets", detail: "Through ESI, only for the characters you turn it on for in Settings > Characters. A structure’s market is readable only by a character that can dock there." Note: "Allow starts no sign-in. To read the market of a structure, turn on structure markets for a character in Settings > Characters: only that character is re-authorised. Characters on Everything already have it; All read-only scopes does not include it."
    - "corporation data" keeps its earlier note ("... Characters on All read-only scopes or Everything already have them."); an update that asks `esi-corporations.read_blueprints.v1` of a plugin that held another corporation-data scope adds the `again` sentence: "A character that already has corporation data on presses Turn on again to add corporation blueprints."
    Fit's rows and the required ESI row keep their text. A Deny of a required marked scope keeps the required-Deny behaviour, including option (e) for a bundled plugin.
- **Service providers.** The hosts of a service provider include its optional origins (the "can send data out" test reads the required part plus every optional item, declined or not).
- **First adopter.** Fit manager (`plugins/fitmanager/plugin.json`, engines `^1.17`): optional `esi-skills.read_skills.v1`, `esi-clones.read_implants.v1` and `https://images.evetech.net`. Without the image origin it draws silhouettes and initials; Render asks through `permissions.request`.

## Plugin window closed (plugin API 1.22.0, 2026-11-12)

**`window.onClosed` (API 1.22.0).** The `window` namespace is always granted (`ALWAYS_GRANTED`, no manifest permission) and has one event and no methods: `eveCyno.window.onClosed(handler)`, port event `window.closed` with `{}`, the handler called with no argument. It fires when the plugin's own pop-out window is gone for the user: the user closes it (title bar close, `window.control` `close` from `popout:<id>`, or the window manager's close), or its window is dropped after a crash (its host page gave up, `dropFlag`, after the window was shown: the plugin page runs on hidden, so a share it holds must end; 2026-11-12). Either way the view goes back to the main window hidden (close-to-hide). `HostFrame` (`hostframe.ts`) decides it in `onClose` before the release: not when the close comes from "Back to main window" (`backing`), from the host (`close(opts)`, the plugin switched off or uninstalled, or a page that never loaded, marked `byHost`), from a page that gave up before the window was shown (`dropFlag` without `loaded`) or while the app quits (`quitting()`); minimise, hide, blur and the main window's close to the tray never reach `onClose`, and `onClose` runs once per window (`closing`), so a close after a crash or a crash after a close fires nothing more. It then calls `onGone`, which `PopoutManager` (`popouts.ts`) passes to `host.registry.windowClosed(pluginId)` (`PluginRegistry.windowClosed`, `loader.ts`), which sends to that plugin's main page only, when its runtime is ready, and never holds the event (a page that is not running hears nothing later; overlay pages never hear it). A reopen and close fires again. HOST_API, the package, the store stamps, the snapshot `api/1.22.0.d.ts` (1.21.0 pinned by hash), the README and the surface test moved with it; a plugin that listens asks for `^1.22`. Checks: `selftest-popouts.ts` (PW-closed-*, through the real PopoutManager and its registry call: close, not on minimise, hide or blur, own window only, again after reopen, not on Back, a host close or quit; a page that gave up after the window was shown fires once, with no second report from a later close or crash; nothing for a page that gave up before the window was shown or never loaded), `selftest-loader.ts` (REG-window-closed-*), `selftest-namespaces.ts` (NS-window-always, N-window-event, N-window-page), `selftest-freeze.ts` (PA-1-21-0-snapshot-kept).

## Switched-off service providers (2026-11-12)

A provider the registry holds `disabled` (switched off by the user, disabled by its consent, or revoked) is not listed: `PluginRegistry.setState` calls `ServiceBroker.setSwitchedOff`, so `available` (capabilities().services) leaves its interfaces out and a call gets `not_permitted`, the answer of no provider, while its registration stays for consent (`providersFor`) and the interface conflict, so no grant changes; a stopped or suspended provider stays listed and a call starts it (`S-off-*` in selftest-services, `REG-svc-*` in selftest-loader).

## Gesture grants (plugin API 1.23.0, 2026-11-12)

Decision of 2026-11-12 ("the AI Chat row is enough"): a request started in the Fit window works with whatever provider AI Chat uses, Claude Code included, with the same share gate and consent as the other providers. This replaces the earlier "no ask under claude-cli" rule for asks started in the Fit window only; AI Chat's own window keeps its rules.

**Surface (API 1.23.0).** Three optional, additive fields and no new method, event, permission, manifest field or consent text: `ServiceCallParams.gesture` (`'grant'` or `'revoke'`), `ServiceCallContext.gesture` (a string) and `AiChatRequest.gesture` (a string). A plugin that uses any of them asks for `engines.eve-cyno-api` `^1.23`. The `evecyno.aichat` and `evecyno.fit` service schemas stay at 1.0.0. No persisted schema changes. The preload (`preload-plugin.ts` `ctxOf`) copies `inv.gesture` into the handler's context only when it matches `^ug_[0-9a-f]{32}$`; any other value is dropped (`P-gesture-context` in selftest-preload).

**Mint.** The consumer calls `services.call({ interface, method, params, gesture: 'grant' })` in the task of a real press in its main page. The host does not read `isTrusted`: it saw the press itself as an Electron `input-event` on the consumer's main-page webContents, which page script cannot raise. Only when all hold does the call spend one main-page credit (`os.mainCredits`, at most 1 s old) and take a ticket (`GestureGrants.reserve`) in the call's own turn, before its first `await`: the call comes from the main page, the consumer is built in, and the method is in `GRANT_METHODS` (today only `evecyno.aichat` `askStart` and `askReply`). The broker (`ServiceBroker.call`) mints the grant from the ticket right before `service.invoke` is sent, after validation, activation and the last liveness check, and only when the provider is built in too; the token (`ug_` plus 32 hex, 16 random bytes) travels only in that `service.invoke` (`ctx.gesture` in the handler). The consumer never sees it. With no press, no ticket or any other pair the call goes ahead without a grant and is never an error; the provider decides (AI Chat answers `needs_gesture` under Claude Code, which the Fit manager shows with Try again).

**Acts and tickets.** Every grant or revoke call takes an ordering mark in its own turn. An act ends only the pair's grants and tickets that an older act made, so a late-arriving call never ends a newer Ask's grant. A ticket whose grant would have ended meanwhile (window closed, page stop, settings change, newer act) is dead and mints nothing, so an end cannot be outrun by a call still waiting on the vault or the provider's start. `services.call` with `gesture: 'revoke'` ends the pair's older grant and needs no press (the Fit manager sends it with `askCancel`).

**Spend (`ai.chat`).** `pickChat` accepts `gesture` only in the token shape (else `bad_params`, the value never echoed). In the call's own turn: a request that does not run on Claude Code ignores the field and charges nothing, but still starts in ask mode (should the turn reach Claude Code after the queue's wait, it runs with no tool and no MCP server; ask mode changes nothing for another provider); a request on Claude Code with `gesture` calls `GestureGrants.spend(plugin, token)`; a refusal ends the turn `provider_rejected` with the fixed sentence, logs the code word only (`ai: claude-cli refused, grant <unknown|holder|ended|expired|spent|busy>`) and `claude` never starts, with no fallback to the plugin's own credit; an accepted spend runs the stream in ask mode and releases the grant's open turn when the stream ends (also when `start` throws). A request on Claude Code without `gesture` keeps the old rule: one credit of the plugin, normal chat turn with MCP. The grant never reaches `AiService` or a provider client.

| Rule | Value |
|---|---|
| Holder | the provider that received the call; another plugin's spend is refused and ends the grant |
| Turns | the holder's turns per ask (a whole number from 1 to 30; 12 by default), read once at the mint from `AiSettingsStore.askTurnsOf` through `GestureGrants.useTurns`, one unit charged at each `ai.chat` start. Superseded text: API 1.23.0 said 12 (`GRANT_TURNS`, since removed); see "Turns per ask" below |
| Concurrency | one open turn per grant at a time (`busy`) |
| Lifetime | `GRANT_LIFE_MS` = 15 minutes from the mint, checked on the wall clock and on a monotonic clock, at each spend |
| Pair | at most one live grant per (consumer, holder); `GRANT_MAX` = 8 in all, the oldest goes first |
| Scope | the calls in `GRANT_METHODS` (AI Chat's `askStart` and `askReply`; the table is frozen at runtime, so nothing in the process, a test included, can add one), built-in consumer and provider only |

**What ends a grant.** A newer act of the pair (a new grant or a revoke), a Cancel (revoke; it ends the pair's grant even when the call is then refused because the pair no longer resolves: the holder is the plugin registered for the interface, and only that consumer's grants and tickets for that holder end), the consumer's window closing (`PluginRegistry.windowClosed`, also after a crash drop, with the consumer's presses of the last second), either plugin's main page stopping, crashing or reloading (`OsServices.resetPlugin`), Claude Code removed, turned off or set up again (all grants), a change of the holder's AI policy (its grants), and a call failure after the grant was sent (the broker ends exactly the grant it minted). Ended tokens are remembered (64) only to give the refusal code; an older one reads `unknown` and is refused too.

**Counters.** `GestureGrants.counts()` (mints, spends, refusals by code, live grants, waiting tickets) is the seam of the selftests and the GUI test; it holds counts only, never a token. Nothing in the grant code logs.

### Ask mode

A turn that spends a grant runs in ask mode (`StreamMode` `ask`, `UpstreamRequest.providerTools` false, from `AiService.exchange`). Any request that is not explicitly a chat turn is an ask turn in the Claude Code client (fail closed). The argv is in guard 7. The client writes no MCP config, and the init check fails closed in ask mode. Each stream-json line is judged in order (`handle` in `claudecli.ts`): a line that is not a JSON object is skipped; the `result` line is kept; a line about a hook fails the turn (its `type` or `subtype` names a hook, in any case and anywhere in the word, or it is a `system` line other than `init` with a field whose name starts with `hook`), before or after the init; `system/init` must show `tools`, `mcp_servers` and `plugins` as arrays that are empty (an init without `plugins` fails too, `ask plugins=none`; Claude Code 2.1.322 always sends the field); any other `system` line (a status line, say) is skipped, before the init as after it; any other line before the init (a text delta, a message, a stream event) fails the turn (`ask no init`); after the init, a tool block of any kind in an assistant or user message or at a streamed block start fails the turn, and only text deltas are shown. A turn that ends without an error and saw no init fails too. Every failure ends the turn with the `failed` sentence. The host log names counts only (`ask tools=<n> servers=<n>`, `ask plugins=<n>`), never a tool name; the one exception is the id of a Claude Code built-in plugin in the init (`ask plugins=<n> builtin=cc-plugin-<name>@builtin,...`, and `chat plugins=...` the same way: only ids that match `^cc-plugin-[a-z0-9-]{1,64}@builtin$`, so a built-in a later release adds is named), never the name of a plugin the user installed. The environment whitelist, the empty cwd, the memory-files check, the process group, the limits and the usage row are the same as for a chat turn.

**Built-in plugins (Claude Code 2.1.322).** The first real ask failed with `ai: detail claude init: ask plugins=4`. `--safe-mode` turns off the plugins the user installed: none of their hooks, hooks modules, MCP servers or skills load (debug log: "Safe mode: installed plugins are disabled, none of their hooks or hooks modules load; built-in plugins load regardless"), so a prompt-capturing plugin such as claude-mem never sees an ask. The plugins the `claude` binary itself carries load regardless (help: "built-in tools and plugins ... work normally"); in print mode four do: `cc-plugin-agents-md` (AGENTS.md as project instructions; hooks on session start, prompt submit, turn and tool events), `cc-plugin-telemetry` (it only relays other plugins' events, `$.telemetry.log` and `$.telemetry.mark`, as first-party rows; Claude Code's own analytics are not this plugin, see the residuals below), `cc-plugin-plugin-authoring` (one skill) and `cc-plugin-privacy` (a shell-call check). Claude Code reads a built-in's state from `enabledPlugins["<name>@builtin"]` of the active settings, and the flag source (`--settings`) stays active under `--safe-mode` and `--setting-sources project`. So an ask writes `settings.json` (mode 0600, in the same 0700 temp folder as the system prompt, never the cwd, removed after the turn) holding only `enabledPlugins` with `"<name>@builtin": false` for every built-in 2.1.322 registers that a setting can turn off (`ASK_OFF_BUILTINS` in `claudecli.ts`: the four, plus nine that print mode does not load on 2.1.322: mods-guide and you-should-know register in print mode but their own availability check keeps them off on this machine, which can change without a release; tips, mermaid, responsive-mode, diff, easel, claude-platform and claude-test register only in an interactive or remote session), and passes `--settings <file>`. A built-in that a later release adds shows in the init, is named in the host log, and fails the ask closed until it is named in the list. The selftest pins the 13 names literally. Evidence (2026-11-12, Claude Code 2.1.322, init-only probes on a machine with 8 installed plugins enabled, empty scratch cwd, the ask argv with `--input-format stream-json` and one SDK `initialize` control request instead of a prompt, the process group killed after the answer; no prompt, no model call): without `--settings` the debug log reads "Found 5 plugins (4 enabled, 1 disabled)" and loads the four hooks modules; with it, "Found 5 plugins (0 enabled, 5 disabled)", "Registered 0 hooks from 0 plugins", "0 builtin plugin skills", no hooks module, and the same with the text input of a real ask; the `initialize` answer still carries the account fields and the model list (the sign-in is kept). The print-mode init builds `plugins` from the same enabled list the loader logs. In 2.1.322 the init event comes only after the first user message, so the init itself was not observed without a model turn; the next real ask is that check. **Chat turns.** A chat turn gets the same `settings.json` (the same content, mode 0600 in the same 0700 temp folder as its `mcp.json`, removed after the turn on every exit path) and passes `--settings <file>` right after `--allowedTools`, with `CLAUDE_CLI_SAFE_MODE` false or true. Its init check keeps the tools rule and the server rules and adds, in this order: tools as before; `plugins` present, a list and empty (`chat plugins=<n|none|other>`, plus ` builtin=<ids>` when built-in ids are listed, the same words as an ask); our server listed and not failed, as before. A hook line before or after the init fails (`chat hook`), and so does any line but a system line (or the result) before the init, or a turn that ends without an init (`chat no init`). Every new failure gives the failed sentence ("Claude Code did not finish the reply..."); only the `mcp ...` failures keep the data-service sentence. A plugin the user installed is counted, never named. Checks (`selftest-ai-providers`): `CCT-chat-settings-argv`, `CCT-chat-settings-file`, `CCT-chat-plugins-loaded` (the fake ignores the settings: `chat plugins=4` and the four ids), `CCT-chat-plugins-missing`, `CCT-chat-plugins-other`, `CCT-chat-no-init`, `CCT-chat-hook`, `CCT-chat-user-plugin-name-not-logged`, `CCT-chat-init-order`, `CCT-chat-control`; `selftest-ai` `CCS-grant-chat-regression` requires the file. The fake `claude` lists the four built-ins in every chat init unless the settings file turns them off. No real Claude Code chat turn was made for this (an open probe): the first real chat is the check.

**Residuals of ask mode (not closed by the settings file).** (1) `cc-plugin-sec-default` is decided by managed settings only, so it is not in the list: it is seated on a machine with managed settings and for Team and Enterprise organizations unless a managed `prependPlugins` leaves it out, and managed settings-file hooks still run under `--safe-mode`. On such a machine the strict init check fails the ask if the plugin shows; a managed hook would not show in the init. The test machine has no managed settings. (2) Claude Code's own analytics stay on in an ask: `tengu_input_prompt` sends the prompt's length and flags such as `is_negative` and `is_keep_going`, not the prompt text (Claude Code 2.1.322 binary). (3) The OpenTelemetry `user_prompt` event carries the prompt text only when `OTEL_LOG_USER_PROMPTS` is set. The child's environment whitelist drops every `OTEL_*` variable of the host, but a managed settings `env` could set it, and neither the host nor the init would show that. The host sets no `DISABLE_TELEMETRY` or similar variable (its effect on an ask is not verified). **Chat turns.** A chat turn runs with the same child environment whitelist, `--setting-sources project` and settings file, so residuals (1) to (3) apply to it too: a plugin that shows in the init fails the turn (`chat plugins=<n>`), a managed settings-file hook or `prependPlugins` entry would not show, and Claude Code's analytics and a managed `OTEL_LOG_USER_PROMPTS` are outside the host's reach. Unlike an ask, a chat keeps our MCP server and its tools. No real Claude Code chat turn has run with this check yet (an open probe), so the real chat init is unverified.

**Text tool protocol (AI Chat, `plugins/aichat/src/logic/textproto.ts`).** Under Claude Code the host sends a plugin's tools nowhere, so an ask describes them in the system prompt (`toolSection`: three rules, then one JSON line per tool, at most 64) and reads the calls from the model's own reply as `<tool_call>{"name": "...", "arguments": {...}}</tool_call>` blocks. Limits: at most 5 blocks are read per reply (the loop runs 4 and answers the fifth "Too many tool calls"); a block is at most 128 KiB; a name at most 128 characters of letters, digits, `_`, `.` and `-` (a name is echoed back as `Tool result (<name>)`, so a newline in it could forge a `User:` line; the claude-cli client also writes each result label with every other character turned into `_`); arguments an object of depth at most 64 with no own `__proto__` key; a block that cannot be read, or an opening tag with no closing tag, is a call named `invalid_tool` with null arguments, answered with the bad-arguments result and run as nothing. A Claude model sometimes writes its own tool markup as text instead (Sonnet did, 2026-11): that native form is a call too, with the same bounds (the 5 blocks are counted over both forms): `<invoke name="NAME">`, closed by `</invoke>`, its body only `<parameter name="KEY">VALUE</parameter>` items with whitespace between. Accepted variants: any ASCII case of the tag and attribute names; 1 to 16 spaces, tabs, CRs or LFs between the tag name and `name`, 0 to 16 around `=` and before `>` (closing tags too); the value in double quotes, at most 256 characters with no `"`, `<` or `>`. Nothing else: no space after `<` or `</`, no other attribute, no single quotes, no namespace prefix, no self-closing tag. Each value, without the spaces, tabs, CRs and LFs around it (a value on its own line), is read as JSON when it is JSON, else kept as the text. A bare number or boolean stays typed, since the Fit manager has integer and boolean arguments (`limit`, `offset`, `tolerance`, `keepDps`, `keepEhp`, `whatIfs`, `allowRigChanges`, `allowT2toT1`) and its argument check is strict. Known residual: a string argument whose whole text is JSON but not a JSON string (`123`, `true`, `[1]`) arrives as that JSON value. In a Fit manager tool the call gets `invalid_args`. A `propose_fit` title gets "A title is needed.", and an `ask_user` question gets `ok: false`. A `propose_fit` `note` is dropped silently: the proposal is sent without it (`str()` in `askrun.ts`). No write or proposal does anything else, since every Fit manager property has one type and every enum holds strings. The follow-up is typing by the tool schema: `parseCalls` takes a `typeOf` lookup over the offered tools' `inputSchema.properties`, and `readParams` keeps the trimmed text when the schema says `string` (about 10 lines). The name follows the name rule above (else `invalid_tool`); the arguments are null (the name stays) when the body holds text outside the items, an item is unclosed, a key breaks the name rule, is `__proto__` or comes twice, a value holds a native tag, there are more than 64 items, or the whole is deeper than 64. `host/shared/calltags.ts` holds the grammar of both forms and `looksLikeCall`; `host/scripts/sync-shared.mjs` copies it to `plugins/aichat/src/logic/calltags.gen.ts` and `host/src/ai/calltags.gen.ts`, so the parser, `defuse` and the host's count read one grammar. Only the assistant's reply is parsed. Tool results, the Fit manager's domain note, the tool descriptions and the user's request go back through `defuse`: `<tool_call` and `</tool_call` in any case and with up to 16 whitespace characters before and after the `/` are written `<tool-call`, and the `<` of every other tag start `looksLikeCall` flags (see the backstop below: `<invoke`, `<parameter` and `<function_calls`, open or closing, self-closing too, any case, whitespace or a `prefix:` inside; every native tag start among them) is written `‹` (U+2039), in the text as it is and in the text as AI Chat's `cleanMessage` leaves it (bidi controls and tag characters dropped, other control characters made spaces); same length. Every native tag the parser reads starts with such a tag start, so a defused text never holds a call of either form, and `looksLikeCall` finds nothing in it before or after `cleanMessage` (`textproto.test.ts` checks it over every accepted variant, a table of hostile call-like variants and 4000 generated strings). A fit name the model quotes back therefore costs no correction round and never turns the answer into `MARKUP_ANSWER`. `defuse` is not proof against the model itself: a model that writes `‹` back as `<` writes markup of its own, which the backstop handles. The blocks stay in the assistant message's `content` (Claude Code reads no `toolCalls`); the final answer is the last reply without its blocks of either form, and without a `<function_calls>` wrapper that only whitespace separates from a block that was read (a wrapper around nothing read stays, and is markup). Backstop: a reply that holds call markup (`<tool_call`, `<invoke`, `<parameter` or `<function_calls`, open or closing, any case, whitespace or a `prefix:` inside; `looksLikeCall`) but no call the parser could read gets a fixed correction as a user message (`CALL_MARKUP_NOTE`: no tool ran, write each call as a `<tool_call>` block, or answer with no markup) and one more round, at most twice per run (`CALL_MARKUP_FIXES`; each costs a round of the ask's 12, and the last round answers as before). Call markup is never an ask's answer: when the last reply still holds some after its blocks are stripped, the answer is the fixed `MARKUP_ANSWER` ("The model answered with tool call text instead of an answer. Try the request again."). No data API tool is offered in an ask, `contextGet` is never called, and an ask runs the user's "Turns per ask" as its rounds on every provider (a whole number 1 to 30, default 12: AI Chat reads `ai.limits()` once before it builds the prompt, bounded to 2 s, uses `ASK_ROUNDS_DEFAULT` 12 when the read fails on a native ask and 1, the smallest grant, on a Claude Code ask (its grant was minted with the real setting) and keeps that number for the whole ask, a native ask included; a chat of your own keeps 6; for a Claude Code reply AI Chat reads it again for the newest grant, falling back to 1, the smallest grant the host mints, and the last round is capped by what that grant pays for), and one gesture grant pays for as many Claude Code turns as the setting "Turns per ask" (1 to 30, default 12; see "Turns per ask" below), so with the default one grant pays for one ask unless the user replies. As built: the budget (the ask's replies, 12 by default, 4 calls each) is stated in the ask prompt; the last round carries a note to answer now, its calls are never parsed or run (text is the partial answer and ends `done`; calls only, in a `<function_calls>` wrapper or not, end "Stopped after too many steps"), and a native last request keeps `tools`. The ask prompt tells the model to answer in the language of the user's request (the UI stays English; the chat prompt keeps "Answer in English"). Known residuals: the history is not trimmed during a run, so a very large selection (over about 200 fits) can reach the host's 512 KiB request limit (a selection handle is not built yet); an ask keeps spending its grant when the user leaves Fit or hides the app; the setting "Turns per ask" (1 to 30, default 12) has shipped: the grant turns are the setting, and a plugin reads it with `ai.limits` (plugin API 1.24.0).

**Two log lines.** Words, counts and times only, never an argument, a result or a prompt. `service: fit tool=<name> status=<s> class=<c> ms=<n>` (or `code=<error code>` instead of status and class) is written by the service broker when a Fit tool call (`evecyno.fit` `toolsCall`) between two built-in plugins ends; `<name>` is the pack's own tool name when it is a plain lowercase word, else `other`. The existing `ai:` line gains ` blocks=<n>` on an ask-mode Claude Code turn: the count of call openings in the reply, `<tool_call>` and the native `<invoke name="...">` by the shared grammar (`calltags.gen.ts`, `OpeningCounter`: it keeps fewer than 335 characters of the reply, and a tag split across deltas counts once); a chat turn has no `blocks`.

**Checks.** `selftest-services` (grant mint, bounds, tickets, revocations), `selftest-ai` (`CCS-grant-*`, spend, ask-mode argv, init check), `selftest-hostapi`, `selftest-loader`, `selftest-hostui-ai`, `selftest-preload`, AI Chat `textproto.test.ts`, `toolloop.test.ts` and `asks.test.ts`, and the real-host steps `FM-ask-claude-cli`, `FM-ask-claude-cli-cancel` and `FM-ask-claude-cli-close`, and later `FM-ask-claude-cli-many` (one `fit_evaluate_many` call, `blocks=1` then `blocks=0`, one `service: fit tool=fit_evaluate_many status=ok` line), `FM-ask-claude-cli-last` (12 turns of four calls on one grant, the 12th is the partial answer) and `FM-ask-claude-cli-last-bare` (the 12th holds calls only: "Stopped after too many steps") (a fake `claude` scenario `ask-protocol`, whose init lists the four 2.1.322 built-in plugins unless the `--settings` file turns them off; Linux only). Settings file checks: `CCT-ask-settings-content`, `CCT-ask-settings-file`, `CCT-ask-builtins` (the first real failure replayed: the fake ignores the settings, the ask ends `ask plugins=4`) and the "no plugins field", "one built-in plugin listed", "an installed plugin and a new built-in" and "ids that are not built-in vendor ids" cases of `CCT-ask-init-fail-closed` (`selftest-ai-providers`); `CCS-grant-ask-argv` and the GUI step's argv check require `--settings` with that content. A real run (2026-11-12, Claude Code 2.1.322, four real turns) confirmed on the real program: init `tools: []` and `mcp_servers: []` under `--safe-mode --tools ""`; `--system-prompt-file` is read under `--safe-mode`; the sign-in is kept; the text protocol works for haiku and sonnet; `--no-session-persistence` left no transcript for the cwd (the projects folder held the same 25 entries before and after).

## Turns per ask (plugin API 1.24.0, 2026-11-13)

One additive surface, the AI part only: `AiLimits { turnsPerAsk: 6 | 12 | 16 }` and `AiNamespace.limits(): Promise<AiLimits>` (`eveCyno.ai.limits()`). A plugin that uses it asks for `engines.eve-cyno-api` `^1.24`. No new permission, manifest field, event or consent text: `ai.limits` needs the `ai` grant like `ai.providers`, and a plugin without it has no `limits` (`not_permitted`, the reply of an unknown method; `D-ai-limits` in selftest-ai). The `esi` part of 1.24.0 (`saveFitting`, `deleteFitting`) is not declared here: a frozen d.ts never declares a call the preload does not expose, so it ships with the fitting writes, in 1.24.0 or 1.25.0.

**Host.** `ai.limits` (`host/src/hostapi/aimethods.ts`) returns `{ turnsPerAsk }` from `AiService.limitsFor(callerId)`, which is `AiSettingsStore.askTurnsOf(callerId)` (commit 428125ac): the caller's own plugin id, never a param, read on each call, so a change in Settings > AI shows at the next call; 12 for a plugin with no policy, a 0.1.0 profile or a value the store dropped. The preload (`preload-plugin.ts`) lists `limits` in the `ai` namespace. The same number sets how many Claude Code turns one gesture grant pays for (`GestureGrants.useTurns`, wired in `main.ts`); a plugin reads it at the start of an ask and keeps it for that ask.

**Frozen text.** `api/1.23.0.d.ts` stays as it is (its hash is pinned, `PA-1-23-0-snapshot-kept`) and still says "at most 12 turns"; that text is superseded. In `api/1.24.0.d.ts` the first sentence of `ServiceCallContext.gesture` reads: "It pays for at most the provider's turns per ask (AiLimits.turnsPerAsk: 6, 12 or 16, set in Settings > AI; 12 by default) on a provider that needs a user act (Claude Code), one at a time, within 15 minutes, by this plugin only." These changes ship together, because a host ceiling of 6 under AI Chat's 12 rounds would fail asks.

**Settings > AI, typed (2026-11-14).** The select of 6, 12 and 16 is replaced by a typed whole number from 1 to 30 (design snapshot `docs/open_design_sync/desktop-host-settings-ai-turns-html-2026-11-14.html`). The field is a text input in the cap field's look (`host/renderer-src/settings-ai.ts` `turnsLineOf`; its rules are the pure `host/shared/turnsfield.ts`, copied to `src/` and `renderer-src/`): Enter, or leaving the field, with a changed valid number calls `ai.plugin.set` with `askTurns` once; 0, 31, 1.5, text and an empty field are refused on the page (red border, `aria-invalid`, "Enter a whole number from 1 to 30.") and nothing is sent; only digits count (spaces around them are ignored; any comma, such as the Polish "1,5", and a space inside the number are refused); Escape puts the stored number back and the field stays live (only a send ends it, so Enter then blur sends once); ArrowUp and ArrowDown change the typed text by 1 within 1 to 30 (commit stays Enter or blur) and `aria-valuenow` follows a valid typed number; typing 12 removes the stored field (the host does that). The host takes any whole number 1 to 30 (`isAskTurns`, `ASK_TURNS_MIN` and `ASK_TURNS_MAX` in `host/src/gesture.ts`; 6 and 16 saved with the select keep their number). The frozen API text (`AiLimits.turnsPerAsk: 6 | 12 | 16`) still names the old values; the API part follows in a later API version.

**One save, one field (2026-12-24).** `ai.plugin.set` is a patch: the page sends only what the player changed (`providers`, `capTokens` or `askTurns`), and the host merges it into the saved policy in one synchronous step. A policy with no field or an unknown one is `bad_params`; each field sent is checked as before. The Claude Code gate looks at the provider the request names: without `providers` the saved one stays, so such a request can never turn Claude Code on. `ai.prices.set` merges its keys into the user's own prices the same way (256 in all at most; an empty list is `bad_params`; `null` resets). Reason: the row on the page is old until `ai.get` answers (up to 1.5 s with an address lookup), and a save built from it put the old value of another field back. The page shows a sent cap or number of turns until a view with the host's answer is there.

## ESI fitting writes and the host confirmation (plugin API 1.24.0, 2026-11-13)

The `esi` part of 1.24.0: `EsiNamespace.saveFitting(EsiFittingSaveParams): Promise<EsiFittingSaveResult>` and `deleteFitting({ characterId, fittingId }): Promise<EsiFittingDeleteResult>`, with the types `EsiFittingSaveParams`, `EsiFittingSaveResult` and `EsiFittingDeleteResult` (the API texts, pinned by `PA-esiwrite-declared` and `PA-esiwrite-results` in selftest-freeze). With `esi.setWaypoint` and `esi.setWaypoints` these are the only ESI writes; the heading "The waypoint, the only ESI write" above is superseded. A plugin that uses them asks for `^1.24`. No new namespace, event or manifest field; the scope `esi-fittings.write_fittings.v1` is asked as an optional item (`permissions.optional.esi`) and per character (`PER_CHARACTER_SCOPES`).

**Host.** `registerEsiWrite` (`host/src/hostapi/esiwrite.ts`, the whole write core: checks, the request the confirmation shows, the press rule, the answers) is registered by `PluginHost` with `mainCredits` (the main-page credits `esi.setWaypoint` spends), `perCharacter` (`PER_CHARACTER_SCOPES`), `itemNames` (`engineItemNames`: the host's fitting engine `itemInfo`, at most 512 ids a call, caller `eve-cyno.host.esiwrite`, outside the plugin's fit caps; it runs only after the credit was consumed and the plugin marked busy, so a plugin without the fit grant can start the engine at most once per user press, and every refusal of steps 1 to 8 starts nothing), `confirm` (`HostOptions.esiConfirm`; without one the call is `unavailable` after its checks) and `begin` (`OsServices.begin`). The preload posts both methods in the `esi` row. The vault's name of the character, the fittings read (`esi.get` of `/characters/{id}/fittings` in the plugin's own partition, for `replaces` and a delete) and the writes go through cynod; each write is sent once, never again; an answer that leaves the outcome open is `{ status: 'unknown' }`.

**The confirmation (prompt kind `esiWrite`).** `EsiConfirms` (`host/src/hostui/esiconfirm.ts`, made in `main.ts` over the one `PromptQueue`) gives each request one queue entry, a `PromptView` of kind `esiWrite` (`PromptView.esiWrite`: `EsiWriteView` in `host/shared/hostui.d.ts`), and one `ConfirmPress`. It waits behind any open prompt, as a permission prompt does. `PromptUi` draws it in the plugin's own pop-out when that is open, else in the main window (a pop-out under 480x400 draws a short notice, and "Show request" moves it to the main window); the title bar reads "Confirmation · <plugin>". It is never drawn in another plugin's pop-out or in the overview window (2026-11-13). With neither the own pop-out nor the main window open (closed or in the tray), the host opens the main window (`PromptUiDeps.showMain`) and draws it there, also when no host window is open and the queue waits. It answers cancel, and nothing is written, when the main window cannot be opened (`PromptUiDeps.mainAvailable`: the app is quitting) or when the main window drew it, or was opened for it, and the user closes it again. The page (`host/renderer-src/prompt.ts` `showEsiWrite`) draws the confirmation from the templates `esiw-dialog`, `esiw-undo` and `esiw-notice` with text only, Cancel focused first, the confirm button disarmed for ARM_MS (500 ms) after the drawing and after the window gains the focus, and the Saving state once the host says the write runs. It answers `prompt.answer` with `{ id, decision, trusted }` only (`trusted`: the press event's `isTrusted`; any other prompt sends no `trusted`, and a confirmation takes no `selected`, `channels` or `declined`). Escape is Cancel (2026-11-13: the confirmation is a confirmation, not a consent, and Cancel stores nothing, as the host's other confirmations take Escape): a trusted, non-repeated Escape keydown answers `deny`; it listens on the document while the confirmation is on screen (a press beside a button, or on the dimmed confirm button, must not leave the keyboard without Cancel), the confirmation's teardown (`offResize`, run by every close, every next dialog and every redraw) removes it, and a key inside another host dialog's scrim is not the confirmation's; it does nothing in the Saving state, while an answer is on its way, or during a host-driven title-bar drag (where Escape cancels the drag; a window manager's own move takes the key before the page). A press on the confirm button while it is disarmed keeps the keyboard focus on Cancel. A click outside does nothing. A permission prompt still ignores Escape. The dialog is 680 px wide, clamped only in a narrower window.

**The press rule.** `allow` counts only when the entry's `ConfirmPress` accepts it: the DOM event was trusted, a real Electron `input-event` (`mouseDown`, `rawKeyDown`, a lone `keyDown`) of the host page that draws the confirmation came at least ARM_MS after the confirmation was armed, and the answer came within the gesture window of that press. The host arms it when it sends the confirmation to a window (`prompt.show`), sends it again to another window, or that window gains the focus: it counts from the send, not from the paint. The renderer's own ARM_MS gate starts when the page draws the confirmation, so it covers the paint. A reload of the host page does not arm the host's `ConfirmPress` again, and a host webContents that is made anew is not watched again: no press counts then, and the confirmation can only be cancelled (fail-closed). `PromptUi` feeds the entry the drawing, the window's focus and blur, and that page's input events (`PromptUiDeps.watchInput`). A press that does not count leaves the confirmation open (`not_permitted`; the page disarms again and focuses Cancel). `deny` (Cancel) always counts. One answer per entry.

**Cancelled.** An entry with no answer yet answers `cancel`, and nothing is written, when: the user presses Cancel; the plugin's main page stops, crashes or reloads (`OsServices.onReset`, and the call's `begin` is stale); the plugin's prompts are cancelled (it was disabled, revoked or removed); or any grant of the plugin changes (`grants.onChange`, so a character that leaves the grant cannot be written; this over-cancels on purpose). The result closes the confirmation on every outcome (`close()` withdraws the entry); the dialog has no result state (the Fit manager shows the result).

**Not a permission question.** "A prompt of the plugin is open" (`permissions.request`'s `rate_limited`, the tile's Review and consent state, Settings > Privacy's "already asked") leaves confirmations out: `main.ts` asks `prompts.has(id, v => v.kind !== 'esiWrite')`.

**Shown text.** Every string the confirmation shows goes through `esiWriteView`: the plugin's name, the vault's character name, the fitting's name and description, the old fitting's name and the engine's item names lose the bidi and control characters (`cleanShown`) and the invisible marks (`clipInvisible`: format and default-ignorable characters such as zero-width spaces, tag characters and Hangul fillers; an emoji's U+FE0F and the joiner between two pictographs stay; at most 2 combining marks in a row). A name left empty reads "(only invisible characters)"; an empty description is not drawn. The fitting's name and description are written as the confirmation shows them (2026-11-13): `checkFitting` runs `clipInvisible` on both before it counts the code points and checks the name for blank, so a name of invisible marks only (U+FEFF alone included, which Go's `TrimSpace` keeps) is `bad_params` and the credit is kept. The old fitting's name, the delete view and the item names are clipped for display only.

**Checks.** `selftest-prompts` (`PQ-withdraw-*`, `PQ-replace`, `PQ-has-which`, `PQ-front-which`, `PR-esiwrite-*`), `selftest-esiwrite` (`D-esiwrite-clip-invisible`, `D-esiwrite-view`, `D-esiwrite-written-equals-shown`, `D-esiwrite-wired-*`, `D-esiwrite-item-names`), `selftest-parity` (`PAR-snap-b2`, `PAR-esiwrite-*`, `PR-esiwrite-escape`, `PR-esiwrite-escape-doc`, `PR-esiwrite-early-focus`), `selftest-namespaces` (`N-esiwrite-*`, `N-preload-esi-complete`), `selftest-freeze` (`PA-esiwrite-*`), the surface type test. The GUI step `ui-esiwrite` (`host/src/testmode-esiwrite.ts`) runs the confirmation in real windows with real input events, fake cynod calls and fake item names only: `PR-esiwrite-drawn`, `PR-esiwrite-cancel-focus` (Cancel focused first; a real Enter after the arming cancels), `PR-esiwrite-escape` (a replace names the old fitting's ship; a real Escape cancels), `PR-esiwrite-armed` (a real double click before the arming does not confirm; a press after it writes once), `PR-esiwrite-plugin-reload`, `PR-esiwrite-host-reload` (drawn again, disarmed, Cancel focused), `PR-esiwrite-host-reload-escape`, `PR-esiwrite-early-escape` (an early real press on the confirm button leaves the focus on Cancel; a real Escape then cancels once), `PR-esiwrite-escape-body` (with the focus on the page body a real Escape cancels once, a script's Escape does not, a late Escape after the close meets no listener), `PR-esiwrite-grant-change`, `PR-esiwrite-popout`, `PR-esiwrite-notice` and `PR-esiwrite-escape-off` (the confirmation's document Escape listener is there while each confirmation is on screen and gone after every close; the notice has none). It fails for `confirm.focus()` after `cancel.focus()`, for a missing `grants.onChange` cancel in `main.ts` and for a missing `os.onReset` cancel in `plugins.ts`.

**Permission texts and old grants.** `write_fittings` is in the registry's `perCharacter` list, group "saving fittings", so its optional row reads the group's detail from `PER_CHARACTER_TEXT` (`permtext.ts`): "Through ESI. You confirm each save and delete in a host dialog. Only for characters with saving fittings on in Settings > Characters (every character on Everything).", and a prompt with that row shows the group's note. The scope's label is "Save and delete your saved fittings" (`scope-labels.json`). If a manifest listed the scope as required, its row would come from the generic write row of `permtext.ts` (the consent list of the grant, not checked with a prompt): a write scope groups under "Act in your EVE client through ESI" with "Lets the plugin, once per click of yours, for its characters: Save and delete your saved fittings." (no mention of the host dialog; Fit lists it optional, so nothing ships with this text). A 0.1.0 grants file keeps its shape: the newer Fit manifest over an old record is one optional-only ask; Allow adds `write_fittings` to the grant, Not now declines it with no `deniedVersion`, and the next start asks nothing (`G-fit-l8-allow`, `G-fit-l8-not-now`, `G-fit-l8-not-now-silent` in selftest-grants; `BG-l8-no-queue` in selftest-bundled-grants: no character is queued).

## Published datasets, the surface (plugin API 1.25.0, 2026-11-14)

The surface only: `DatasetName` (`'intel-gates-now' | 'intel-systems-hour' | 'intel-gates-profile'`), `DatasetResult` (`{ ok: true; name; data: unknown; fetchedAt; stale }` or `{ ok: false; reason: 'not_published' | 'unavailable'; message }`) and `DataApiNamespace.dataset(params: { name: DatasetName }): Promise<DatasetResult>` (`eveCyno.dataapi.dataset`). A plugin that uses it asks for `engines.eve-cyno-api` `^1.25`. No new permission, manifest field, event or consent text.

**Gate.** None of its own. `dataset` is one more method of the `dataapi` namespace, which exists exactly when the granted `network` holds `https://data.eve-cyno.dev`; a built-in and a non-built-in plugin get it alike (`DS-non-builtin` in `selftest-namespaces`: no built-in-only gate, because the Intel plugin used to ship as a built-in and must not depend on that). The preload row (`host/src/preload-plugin.ts`) posts `{ name }` as the host method `dataapi.dataset`.

**Host.** `DatasetBroker` (`host/src/ai/datasets.ts`), registered by `registerDatasetMethods` (`host/src/hostapi/dataapimethods.ts`) on the `dataapi` feature; main.ts builds one broker for every plugin. `pick` accepts `name` alone and refuses any other key with `bad_params` (`only()`, like every other `dataapi` method; `DS-extra-keys-refused`). The request is `GET <origin>/v1/datasets/<name>.json` through `fetchBounded` (4 MiB, 30 s) with the host User-Agent and the kept ETag as `If-None-Match`, and nothing else: no data key, no plugin id, no query. One request per name is in flight across plugins; the refresh floors (60 s, 300 s, 3600 s, `DATASET_FLOOR_MS`) count from the last try and are never read from `Cache-Control`. A 200 must be an object with `format` equal to the name and an integer `version`, else `unavailable` and the kept copy stays; a 404 is `not_published` and drops the kept copy from memory and disk, so a later failure or an offline start never serves a withdrawn file (`DS-404-drops-copy`); any other failure serves the kept copy with `stale: true`, or `unavailable` without one. Disk: `<userData>/datasets/<name>.json` and `<name>.meta.json` (`{ etag, fetchedAt, sha256 }`), each written by `writeFileAtomicAsync` (`host/src/atomicfile.ts`: a unique `<file>.<pid>.<12 hex>.tmp` opened `O_EXCL | O_NOFOLLOW`, fsync, a rename retried on Windows, a directory fsync); a load first deletes that name's leftover temp files (`<name>.json.<pid>.<hex>.tmp`, `<name>.meta.json.<pid>.<hex>.tmp`) when `datasets/` exists. Each half is `lstat`ed and must be a regular file within its cap (4 MiB data, 4 KiB meta) before it is read, so a symlink (even to a good copy), a device or an oversize file is never read in full. On Windows `O_NOFOLLOW` does not exist, so a symlink swapped in during the lstat-to-open race is followed; the read stays bounded and the sha256 and format checks still apply (an accepted residual). A pair with a missing half, such a half, bad JSON, a wrong format or a SHA-256 that does not match is deleted at load. A 0.1.0 profile has no `datasets/`; it is created at the first 200 (`DS-profile-010`). Tests: `host/src/selftest-datasets.ts`.

**Frozen text.** `api/1.25.0.d.ts` is the snapshot; `api/1.24.0.d.ts` stays as it is and its hash is pinned (`PA-1-24-0-snapshot-kept`). `HOST_API`, the package version and the two store stamps (`host/src/store/engine.gen.ts`, `packages/store-core/src/engine.ts`) move to 1.25.0.

## Turns per ask as a number, and the tool event (plugin API 1.26.0, 2026-11-14)

The plugin API part. Two `ai` types change and nothing else: `AiLimits.turnsPerAsk` is a `number` (a whole number from 1 to 30, 12 by default; it was `6 | 12 | 16`), and `AiEvent` gets the kind `{ id: string; type: 'tool'; name: string }` (a tool the provider ran itself, see the tool event below). A plugin that relies on either asks for `engines.eve-cyno-api` `^1.26`. No new method, permission, manifest field or consent text.

**Older plugins (2026-11-14: 1.24.0 and 1.25.0 are not widened in place).** Widening an output type breaks a reader typed against `6 | 12 | 16`, so the host answers each plugin in the shape its engines range promises. `aiNumberApi(range)` (`host/src/manifest.ts`, `AI_NUMBER_API = '1.26.0'`) is true when the lowest version of the plugin's `engines.eve-cyno-api` (`semver.minVersion`) is 1.26.0 or later; a lower range, a 1.26.0 prerelease, an absent field or a range that does not parse is the older shape (`M-ai-number-api` in selftest-manifest). `ai.limits` passes the caller's range to `AiService.limitsFor`: the 1.26 shape gets the saved number; the older shape gets `olderTurns(n)` (`host/src/ai/service.ts`), the largest of 6, 12 and 16 that is not above `n`, and 6 when `n` is below 6 (`D-ai-limits-older-api` in selftest-ai: every `n` from 1 to 30 for `^1.26`, `>=1.26.0 <2.0.0`, `^1.25`, `^1.24`, `^1.0`, a prerelease, no range and a bad range; the saved number does not move). The saved number is what a gesture grant is minted with (`GestureGrants.useTurns`, unchanged), so from 6 up an older plugin plans no more replies than the grant pays for. Below 6 no value of the old type is small enough; 6 is the smallest it knows. That case never meets a paid grant: a grant is charged only on Claude Code, which only a built-in plugin gets, and every built-in plugin with `ai` declares 1.26 or later (`M-bundled-ai-1-26` in selftest-manifest reads `plugins/*/plugin.json`; AI Chat moves from `^1.24` to `^1.26` in the same commit, or its typed 7 would read 6 again). For a plugin that is not built in the number only bounds its own loop.

**Frozen text.** `api/1.26.0.d.ts` is the snapshot; `api/1.25.0.d.ts` keeps `turnsPerAsk: 6 | 12 | 16` and no `tool` kind, and its hash is pinned (`PA-1-25-0-snapshot-kept`; `PA-ai-1-26` checks both sides). The first sentence of `ServiceCallContext.gesture` now names "a whole number from 1 to 30". `HOST_API`, the package version and the two store stamps (`host/src/store/engine.gen.ts`, `packages/store-core/src/engine.ts`) move to 1.26.0.

**The tool event.** The Claude Code provider (`host/src/ai/providers/claudecli.ts`) no longer writes `\n\nUsed tool: <name>\n\n` as text. For each `tool_use` block of our MCP server in an assistant line (the name starts with `mcp__eve-cyno__`, the whole name matches `/^[\w-]{1,80}$/` and the rest is not empty) it yields one upstream event `{ type: 'tool', name }` with the name after the prefix, once per block id (the same id again is not a second call). No input, no result, no text; a built-in tool, another server's tool and any other block give nothing, as before. The first word of the answer has no blank line before it any more; when the model wrote text before a call, the first text after it starts with a blank line (a new paragraph), since the line that used to separate them is gone. The sources stay the one `Sources: Name <url>; ...` text line after the reply. `AiService` passes the event on as `{ id, type: 'tool', name }` (a fixed shape; a name outside `TOOL_EVENT_NAME` in `host/src/ai/types.ts` is dropped), after the text before it (`Channel.event` flushes the coalesced text first). `ai.chat` (`host/src/hostapi/aimethods.ts`) drops the event for a plugin whose engines range starts below 1.26.0 (`aiNumberApi`), so a plugin typed against 1.25.0 never meets a kind its union does not hold; the rest of its stream is unchanged. The preload forwards `ai.event` as it is. Checks: `CCT-tool-event`, `CCT-tool-event-first`, `CCT-tool-event-once`, `CCT-foreign-tool` (selftest-ai-providers), `AI-tool-event` and `AM-tool-event-gate` (selftest-ai).

## The market.hubs pack and data.refreshPack (plugin API 1.27.0, 2026-11-14)

The plugin API part (the host behaviour is below). `DataPackId` gains `market.hubs`, `data.refreshPack({ id })` returns a `RefreshPackResult` (`{ ok: true, version }`, or `fresh` with `nextAt`, `retry_later` with `retryAt`, `unavailable` with `retryAt`; the times are epoch milliseconds, the host converts the table's `nextBuildAt` and the server's `Retry-After`), and the JSDoc of `EsiGetParams.query` names the broker keys that came while the host said 1.24.0 to 1.26.0 (blueprints and structure market `page`; region orders `type_id`, required, and `page`). No 1.26.0 build on main has them (these landed after it at the same `HOST_API`), so they are guaranteed from 1.27.0 only and an older host may answer `bad_params`. The host behaviour replaced an earlier `data.refreshPack` stub (below). `api/1.27.0.d.ts` is the snapshot; `api/1.26.0.d.ts` is hash pinned (`PA-1-26-0-snapshot-kept`; `PA-pack-1-27` and `PA-esi-query-1-27` check the new text). The `esi.get` README text now says that a call to `/markets/{region_id}/orders` with no query or no `type_id` is `bad_params` and that a 403 on `/markets/structures/{id}` counts in the shared structure deny window of 20 in 60 s (`StructureDenyBudget`, `cynod/internal/broker/budget.go`).

**The retry time.** The status lines "The last update failed; trying again at <time>." and the next `getPack` of a plugin with no copy need the back-off time, and reading it must cost no request. `refreshPack` is not that read: it downloads at once whenever neither `fresh` nor `retry_later` applies. So the time rides on what each pack call already answers: an optional `retryAt` (epoch ms) on `DataPackInfo` (the answers of `getPack` and `packVersion`) while the last download failed, and on the `unavailable` rejection (`HostError.retryAt`) while no copy is held; `packVersion` never downloads. The value is the one `retry_later` answers: the server's `Retry-After`, else the table's period, else 15 min; 60 s and up after a try that got no answer at all. The transport: `unavailableUntil(message, retryAt)` (`host/src/hostapi/registry.ts`) throws a host `unavailable` error whose reply carries `retryAt`; the dispatcher passes it on only for a host error with the code `unavailable` and a whole number of at least 0, and the preload (`host/src/preload-plugin.ts`) keeps it on the rejection under the same rule, so every other rejection is still `{ code, message }`. `data.refreshPack` takes `{ id: 'market.hubs' }` in the types, and `market.depth` too since API 1.37.0. Checks: `PA-esi-query-keys-from-1-27`, `PA-retry-at-1-27` (selftest-freeze), `D-retry-at-passes-on-a-host-unavailable`, `D-retry-at-nowhere-else` (selftest-hostapi), `PRE-retry-at-kept-on-the-rejection` (selftest-preload).

**The host side (2026-11-16).** `market.hubs` joins `PACK_IDS`, the Assets entry of `DATA_ALLOWLIST` (`host/src/dataallow.ts`), the `permissions.data` enum of the manifest schema (`host/src/schemas/manifest.v1.json`; the schema lets any manifest name it, and `parseManifest` refuses it for an id whose allowlist entry lacks it: `M-data-hubs-reserved`, `M-data-hubs-not-for-map`) and `DYNAMIC_PACKS` (`host/src/datapacks.ts`): a downloaded pack has no folder; `DataPacks` hands `get`, `info` and `refresh` to its source, the dataset fetcher's second front door `DatasetBroker.hubPack` (`host/src/ai/datasets.ts`, given by `PluginHost` from `opts.datasets`; without it the pack is `unavailable` and nothing is read or sent). `data.refreshPack` checks `allowed()` like `getPack` (an allowlisted built-in id that declares the pack). The one fetcher has per-name settings (`RULES`): the intel names keep their request byte for byte (`EVE-Cyno/<appVersion>`, no `Accept-Encoding`, 4 MiB); `market-hubs` is not a `DatasetName` (so `dataapi.dataset` refuses it) and asks `GET /v1/datasets/market-hubs.json` with the constant `User-Agent: EVE-Cyno`, `Accept-Encoding: gzip` and the kept public `ETag` as `If-None-Match`, nothing else; the wire body and the inflated body are held to `MAX_PACK_BYTES` (16 MiB, the server's `MarketHubsMaxBytes`), and the time limit is the dataset 30 s. `fetchBounded` has four opt-ins, used only by the downloaded packs (this file and, since API 1.37.0, `hub-depth`): `gzip: { maxBytes }` (inflate while streaming, a cap on the inflated bytes, a body that does not inflate or another `Content-Encoding` is `offline`) and `retryAfter: true` (the `Retry-After` of a non-2xx answer as data), `date: true` (the `Date` of a 200 or a 304 as data, see below) and `noAnswer: true` (marks an `offline` failure where no response came at all, `FB-no-answer`); every other caller sends and gets what it did before (`FB-gzip-not-asked-unchanged`, `FB-date-2xx`). The table is checked all or nothing before use (`parseHubTable`: the server's `hubprices.ValidateJSON` rules, plus a period (`nextBuildAt` - `builtAt`) of at least 5 min and at least one row, as the plugin asks); a bad table, or one older than the held copy, is refused, and the held copy stays in memory and on disk. The bytes are kept raw with their SHA-256 for the pack info; disk is the dataset pair `<userData>/datasets/market-hubs.json` and `.meta.json`, so a 0.1.0 profile starts clean and nothing is written before the first 200. Pull-driven, no host timer: nothing goes out before the first `getPack`; `packVersion` never downloads. A getPack downloads first when no copy and no failed try exist, or the held table is past its `nextBuildAt`, at most once per table period (`nextBuildAt` - `builtAt`): a download made at or after the held table's `nextBuildAt` that brought no newer table (a 304 or the same table) waits that period. The body's times are the server's clock, so the pack is also due one table period after the last try, whatever the body's `nextBuildAt` says: a client clock behind the server, or a table built in the future by a server clock bug, holds the copy one period at most (`HUB-clock-behind`, `HUB-far-future-*`). The period itself comes from the body, so it has a lower bound with a source: `parseHubTable` refuses a table whose period is under 5 min (`MARKET_HUBS_LIMITS.minPeriodMs`), the server's `MinHubPricesEvery` (`eve-cyno-data` `config/config.go`; a correct server never gives less), for a table from the network and for the pair read back from disk (`HUB-period-min`, `HUB-period-min-restore`, two `HUB-bad-table` variants). Accepted risk: there is no upper cap with a source, so a table with a far-future `nextBuildAt` (a long period) is held that long, because the server is trusted over TLS. A 304 is a success: it clears `retryAt` and keeps the copy and its version. After a failed try `retryAt` is the server's `Retry-After` (delta seconds or an HTTP date, when it names a later time), else the held table's period, else 15 min; there is no minimum. A try that got no response at all waits 60 s instead, doubling with each such try in a row up to that period (since API 1.37.0, next section). Before `retryAt` a getPack sends nothing: it answers the held copy with `retryAt`, or with no copy rejects at once with `unavailableUntil` (the only caller of it, `HUB-unavailable-until-scope`). A clock that went back (now before the last try) asks again, as the intel names do. `refreshPack` refuses `retry_later` before `retryAt` and `fresh` while a table is held and no download is due, and otherwise downloads at once, joining a running download. It never bypasses the floor (an earlier build downloaded on a press past `nextBuildAt` even after a 304; that was reversed): `nextAt` is the time the floor opens, `Date.parse(nextBuildAt)` when the last try came before it, else the last try plus one table period, and never later than that (`HUB-refresh-after-304`, `HUB-refresh-after-200`). A table older than the held one is refused, unless the held `builtAt` is more than one table period after now (a server clock bug): then the corrected table replaces it; within one period (a client clock a little behind the server) the held table still counts and an older one is refused (`HUB-older-near-future`). The preload keeps `retryAt` only on an `unavailable` rejection. The fake route is in `host/src/fakeai.ts` (`marketHubsPath`, `marketHubsTable`, `marketHubsReply` with optional gzip, `marketHubsUnavailableReply`). A hub pair on disk whose body is not its sha256, or matches it but is not a hub table, is deleted whole at start (`HUB-restore-corrupt`); a gzip answer that stalls is `timeout` (`FB-gzip-stall`). Tests: `HUB-*` (selftest-datasets), `DP-hubs-*` (selftest-datapacks), `M-data-hubs-*`, `DA-hubs-only-assets`, `M-bundled-parse` and `M-bundled-assets-data` (selftest-manifest; the last two parse the real `plugin.json` files through the loader's reader), `FB-gzip-*`, `FB-retry-after` (selftest-fetch), `PRE-retry-at-only-on-unavailable`, `TP-pack-ids`.

**The earlier retry (2026-11-16, revised 2026-11-17).** Past the held table's `nextBuildAt`, before the next table is published, the server answers the held table (a 200 or a 304) with `Cache-Control: max-age=0`: a due answer. Before this change the host read that answer as "the same copy" and waited one table period, so a client that asked at `nextBuildAt` while the build still ran got the next table a period late, close to its own `nextBuildAt`. Rounds 1 and 2 read the server's `Retry-After` on such an answer (the seconds to the builder's planned end, then the overrun so far). The revision drops that: the live Cloudflare edge drops `Retry-After` on a 200 or a 304 of `market-hubs.json` (it merges the `Cache-Control` of a 304 but not its `Retry-After`, and a stored 200 would replay a stale one), so the data API stops sending it there (eve-cyno-data v0.12.2; it keeps the 503 `Retry-After` before the first build), and the host reads none (2026-11-17). Now `fetchBounded`'s `date: true` opt-in hands back the `Date` header of a 200 or a 304 (`FB-date-2xx`; `retryAfter: true` again reads a non-2xx answer only, and every other caller gets what it got before this change), and the dataset fetcher (`soonOf` in `host/src/ai/datasets.ts`) waits w = max(1, min(900, ceil((Date - nextBuildAt) / 1000))) seconds from the local time of the answer and allows the next download then: the server's own overrun formula from server fields, with no margin of the host's own. `nextBuildAt` is that of the table held after the answer (a 304, the same table, or a newer table already past its own `nextBuildAt`), and the local time must be at or after `nextBuildAt` (`hubOpensAt` uses the earlier time only then); the answer is due when its `Date` is at or after `nextBuildAt` too (a `Date` before it: the one client-clock retry, next paragraph). Only the `Date` gives the overrun, never the local clock. A `Date` that is missing, not an HTTP date in the IMF-fixdate form (`answerDateAt`, the form the route and the edge send; no other form is guessed), or more than one table period before or after `nextBuildAt` gives no earlier retry: the floor stands. The wait is at least 1 s (`MARKET_HUBS_LIMITS.soonMinMs`), at most 900 s (`soonMaxMs`, the route's longest `max-age`, `memoryMaxAgeMax` in `eve-cyno-data` `dataapi/datasets_memory.go`), and the time must be before the floor (the answer plus one table period). The retry chain stays: the first such answer of a table starts its chain (`soon`: the table version, the time of that answer, the time of the retry it named; in memory only), and a later due answer of the same table names another earlier retry only when it comes at or after the chain's first retry, its wait is at least the time from that first retry to the request's start (next paragraph), and the time is before the chain's first answer plus one table period. The waits at least double, so a table gets about log2(period / 1 s) + 3 requests at most from its first due answer to its floor (12 for a 10- or 15-minute period, `HUB-soon-repeat-bound`), and a `Date` that does not move cannot make a client poll (an overrun that stays 1 s: three earlier retries, then the floor); the route's own answers, dated their own time, are followed as the overrun grows (waits of 1, 1, 2, 4, 8, ... s: a build that ends 25 s late is fetched 32 s after `nextBuildAt`, `HUB-soon-follow`). A clock that went back before the first retry names no further one (a negative time since it would pass any wait). The time is exposed without a new API shape: `getPack`'s answer carries it as `retryAt` (the Assets runner already calls again at the larger of `nextBuildAt` and `retryAt`, `plugins/assets/src/sync/hubpack-run.ts`), and `refreshPack`'s `fresh` refusal names it as `nextAt` (the floor opens then); `packVersion` leaves it out, because it is the read for the status line "The last update failed; trying again at <time>." and nothing failed. A failure at an earlier retry starts the normal back-off and clears the earlier time; the table's chain does not start again after it. Tests: `HUB-soon`, `HUB-soon-200`, `HUB-soon-date`, `HUB-soon-retry-after-ignored`, `HUB-soon-cap`, `HUB-soon-invalid`, `HUB-soon-fails`, `HUB-soon-before-next-build`, `HUB-soon-repeat`, `HUB-soon-repeat-next-table`, `HUB-soon-follow`, `HUB-soon-repeat-constant`, `HUB-soon-repeat-cap`, `HUB-soon-repeat-fails`, `HUB-soon-repeat-bound`, `HUB-soon-repeat-clock-back` (selftest-datasets; the revision replaced `HUB-soon-overrun` with `HUB-soon-follow`, `HUB-soon-once` went earlier), `FB-date-2xx` (selftest-fetch, replacing `FB-retry-after-2xx`), `PA-retry-at-soon-1-27` (selftest-freeze), the runner's `schedule (F1c)` test (Assets). The fake route's due answers are `marketHubsReply(..., { date })` and `marketHubsNotModifiedReply(etag, { date })` (`host/src/fakeai.ts`: `max-age` 0, the `Date`, no `Retry-After`); without `date` a hub reply has no `Date` at all (`FakeReply.noDate`), so no test reads the wall clock.

**The earlier retry, two later fixes (2026-11-18).** First: the chain measured the time since its first retry at the answer (`at`), so the time a request was out counted against the server's wait, and a chain the server's waits kept up with could end one request early (the next table then came a period late). `soonOf(t0, at, date, s)` now measures it at the request's start `t0`: a later due answer names another retry only when `t0` is at or after the chain's first retry and the wait is at least `t0` - first; the wait still runs from `at`. The bound holds from the request starts: the next request starts at or after `at` + w >= `t0` + (`t0` - first), so the time since the first retry at least doubles from one request start to the next (`HUB-soon-elapsed-from-request-start`; `HUB-soon-elapsed-bound`: with each answer 0.5 s after its request, the least-wait server gets 11 requests, under the 12 of `HUB-soon-repeat-bound`). Second: a client clock ahead of the server's by more than the `Date`'s second asks at its own `nextBuildAt` and gets an answer dated before it; before this fix it waited a full period, so every later table came one period late. Now such an answer (the local clock past `nextBuildAt`, the `Date` before it by at most one table period) names an earlier retry after the time left by the server's clock, w = max(1, min(900, ceil((nextBuildAt - Date) / 1000))) seconds from the answer: only the `Date` and the table's own `nextBuildAt`, the same bounds as the overrun, no margin of the host's own (the 900 s cap is the route's own: its `max-age` before `nextBuildAt` is at most 900 s, `memoryMaxAgeMax`). It is named once per table version (`Slot.soonEarly`, in memory only), and it is no due answer: the chain (`soon`) starts only at an answer at or past `nextBuildAt` by its `Date`, so the chain's doubling and its first answer + one period cap keep their meaning. A table gets one request more at most: 13 for the least-wait server after one such answer, 2 for a server whose `Date` stays before `nextBuildAt` (`HUB-soon-before-due-bound`), 5 for a constant overrun after one (`HUB-soon-before-due-chain`). An answer dated `nextBuildAt` itself is due (`HUB-soon-before-due-boundary`). `getPack` names that time as `retryAt` and `refreshPack` as `nextAt`, as for a due answer; the Assets runner calls at the larger of `nextBuildAt` and `retryAt`, so it follows without a change. Tests: `HUB-soon-before-due`, `HUB-soon-before-due-once`, `HUB-soon-before-due-chain`, `HUB-soon-before-due-boundary`, `HUB-soon-before-due-cap`, `HUB-soon-before-due-bound`; `HUB-soon-invalid` now refuses a `Date` more than one period before `nextBuildAt` instead of 1 s before it.

## The market.depth pack (plugin API 1.37.0, 2026-12-27)

`market.depth` is the order-book file of the hubs, `GET /v1/datasets/hub-depth.json`: per hub and type every sell price step with its units, and the best buy. The types and the shape are in `packages/plugin-api` (`MarketDepthFile`), the snapshot is `api/1.37.0.d.ts`.

**Privacy.** The app now makes a second fixed request to the data API besides the hub price table, the same for everybody, and it says nothing of the hub, a type or the player: a GET of the fixed path with the constant `User-Agent: EVE-Cyno`, `Accept-Encoding: gzip` and, when a copy is held, its public `ETag`. No query, no body, no plugin id, no app version (`DEPTH-privacy`). It goes out only when a plugin asks for the pack, never on a timer.

**One fetcher, two files.** The hub table code of `host/src/ai/datasets.ts` takes the file name; `PACK_FILES` lists the two files with their packs, and each has its own door (`hubPack`, `depthPack`), its own state and its own pair in `<userData>/datasets/`. The floor, the back-off, the earlier retry, the 16 MiB cap on the wire body and the inflated body, the refusal of an older file and the 404 that drops the copy are the same code. The 16 MiB leave room above the 10 MB the file is expected to have. `parseHubDepth` checks the whole file with the rules of the server's `hubprices.ValidateDepthJSON`, plus a period of at least 5 min and at least one type; a file that breaks one rule is refused and the held copy stays (`DEPTH-bad-file`). About 20 ms for 10 MB. `host/test/fixtures/hub-depth/expected.depth.json` is the file the data API's tests expect of its builder; its SHA-256 is pinned (`DEPTH-fixture`).

**Who may read it.** No manifest declares `market.depth`: `parseManifest` refuses it as an unknown pack (`M-data-depth-not-declared`). It comes with `market.hubs` for the ids in `COMPANION_PACKS` (`host/src/dataallow.ts`), today Industry only; `mayReadPack` decides for `getPack`, `packVersion` and `refreshPack`, and every other plugin gets `not_permitted`. So the manifest of a plugin that reads the pack does not change, and an older host loads it and answers `bad_params` for the pack.

**No connection.** Before, a try without a connection waited a whole table period like a refusal of the server. Now a try that got no response at all waits 60 s (`MARKET_HUBS_LIMITS.offlineRetryMs`), doubling with each such try in a row, up to the period (`PACKS-offline-backoff`). A response of any kind means the server was asked: a cut body, a body that does not inflate, another `Content-Encoding` or a redirect that leads nowhere waits the whole period and starts the row again (`PACKS-answer-full-period`); so does a timeout. This holds for both files. The count lives in memory only.

## ThemeInfo.motion (plugin API 1.28.0, 2026-11-17)

`ThemeInfo` gains `motion: 'full' | 'reduced' | 'off'`, always the resolved level: the user's stored choice when there is one, else `reduced` when the system asks for it (`prefers-reduced-motion`) and `full` otherwise (`AppearanceService.pluginInfo` copies `effective().motion`; the test-build default of Off resolves the same way). `theme.get()` answers it and `theme.onChanged` sends it; the service emits once per resolved change and nothing when a system change is hidden by a stored choice, so a plugin hears one `theme.changed` per level change (`TI-motion-level`, `TI-motion-changed-once`, `TI-motion-no-change-no-event`, `TI-motion-set-once` in selftest-themes). The host sends the field to every plugin whatever its engines range: an added output field breaks no older type, so unlike 1.26.0 nothing is answered by range. A plugin that reads it asks for `^1.28`. `api/1.28.0.d.ts` is the snapshot; `api/1.27.0.d.ts` is hash pinned (`PA-1-27-0-snapshot-kept`; `PA-theme-motion-1-28` checks the new text). `HOST_API`, the package version and the two store stamps move to 1.28.0.

## Window moves, window classes and the hotkey trigger (plugin API 1.29.0, 2026-11-18)

This entry is the API contract; the host side landed in the following commits (cynod, hotkeys, windows), and the last paragraphs say what the host answers. `api/1.29.0.d.ts` is the snapshot; `api/1.28.0.d.ts` is hash pinned (`PA-1-28-0-snapshot-kept`; `PA-windows-move-1-29`, `PA-window-class-1-29` and `PA-hotkey-trigger-1-29` check the new text). `HOST_API`, the package version and the two store stamps move to 1.29.0. A plugin that uses any of it asks for `^1.29`.

**The surface.** `windows.setBounds({ items })` moves and resizes `client` and `login` windows to an outer rectangle in DIP (the shape of `WindowInfo.bounds`) and answers one `WindowBoundsResult` per item, in order: `ok` with the bounds read back from the system, or `ok: false` with `minimized`, `maximized` (full screen included), `refused`, `gone` or `off_display`. One window's outcome never fails the call; only its shape and rights do, before any move and with the user's act kept (`bad_params`, `too_large` above 64 items, `not_permitted`, `unavailable`). `windows.moveSupport()` answers `{ supported: true }` or `{ supported: false, why: 'wayland' | 'platform' }`. `WindowInfo.windowClass` is the entry of the user's extra window classes (Settings > Hotkeys and thumbnails) that an `other` window matched, as the user spelled it, and `windows.extraClasses()` lists the entries; neither ever carries a window title. `HotkeyBinding.trigger` is `'press'` (the default) or `'release'`; `HotkeyResult.trigger` says when an `ok` binding that asked for one fires on this host. No new permission kind and no new `Feature`: the three methods need window control (`windowThumbnails`, `hotkeys` or `overlays`), like `focus`.

**Rights and the gesture rule (2026-11-17).** `setBounds` is for built-in plugins only in 1.29.0 (the `db` pattern; opening it later needs a host rule and a prompt line, no API change), from the main page only, and only on a user act of its own: a mouse press or a non-repeating key press in the plugin's main page, or a press of one of its hotkeys, at most 1 s before the call. A thumbnail press or a press in an overlay page does not count, unlike for `focus`. One act pays for one call. The host never moves a window on its own and never activates, raises or minimizes one in this call. `windowClass` and `extraClasses` follow the same rule as `character` (`canSendOut`, `host/src/windowsview.ts`): a plugin with a network host, a consumed or provided service, `ai` or `account` gets neither, because the classes name the user's other programs.

**Per OS (the contract, decided 2026-11-18).** Windows and Linux sessions with an X display move windows: cynod sends `SetWindowPos` (`SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_ASYNCWINDOWPOS`) on Windows and an EWMH `_NET_MOVERESIZE_WINDOW` request (source 2) on X11. A Linux session counts as Wayland when `WAYLAND_DISPLAY` is set (an empty value counts as unset); `XDG_SESSION_TYPE` is ignored, because the headless runner (`scripts/headless.sh`) unsets `WAYLAND_DISPLAY` but keeps an inherited `XDG_SESSION_TYPE=wayland` while the product runs on Xvfb (`SESSION-rule` in selftest-windows pins that environment). main.ts reads the session once (`windowSession(process.env)`, `host/src/oswindows.ts`). On a Wayland session EVE runs as an XWayland window, and the host moves it: `moveSupport()` answers `{ supported: true }` while the one constant `WAYLAND_XWAYLAND_MOVE` (`host/src/oswindows.ts`) is `true`; set to `false`, a Wayland session answers `{ supported: false, why: 'wayland' }` and `setBounds` is `unavailable` (the one-line switch if a manual check on a KDE Wayland desktop fails). A Linux session without an X display moves nothing (`wayland` on a Wayland session, else `platform`). macOS lists no windows and says `platform`. A `release` binding fires on key-up on the Windows path and on the X11 path (the Electron grab and cynod's keypad grab); on the desktop's shortcut portal it fires on press in 1.29.0, and its result says `trigger: 'press'`. On Windows, `setBounds` also leaves a borderless full-screen window in place (`3d4ec7f0`): a window with no caption (`WS_CAPTION` clear) whose outer rectangle exactly covers its monitor counts as maximized, full screen included; the Win32 calls are unverified on a real Windows host until a manual check.

**The XWayland measurement (2026-11-18).** In the nested KWin of `scripts/kwin-wayland.sh` (a Wayland session with Xwayland, scale 1 and 1.25; nothing of the desktop session is touched), KWin honours `_NET_MOVERESIZE_WINDOW` for XWayland windows. KWin does not reparent them: the frame cynod measures is 0x0, so the outer rectangle is the client rectangle and the compositor's decoration (title bar) lies outside it. With NorthWest gravity such a window landed one title bar (36 px) below the asked rectangle; with Static gravity it lands exactly, at scale 1 and 1.25. cynod therefore asks NorthWest for a window with a frame and Static for one without. The test is cynod's `TestSetBounds_X11` (`cynod/cmd/cynod/setbounds_x11_linux_test.go`): it runs under the Xvfb and openbox of `scripts/headless.sh` in `go-test`, and inside the nested KWin only on request (`CYNOD_MOVE_NESTED=1`). So on a KWin Wayland session `WindowInfo.bounds` is the client rectangle and `setBounds` takes the same convention (the doc comments of `moveSupport` and `setBounds` say so); a position saved there and restored there lands where it was.

**What the host answers.** `extraClasses` returns the user's extra window classes, in their order, to a plugin that cannot send data out, and `not_permitted` to one that can (`D-extraclasses-send-out` in selftest-hostapi, `MV-extra-classes` in selftest-windows). `WindowInfo.windowClass` is cynod's matched entry (the snapshot's `extra` on `other` windows only), set under the same rule, never on a `client` or `login` window and never the title (`WV-window-class`). `moveSupport` answers as the paragraph above says (`MOVE-support`, `D-movesupport`, `MV-wayland-on`, `MV-wayland-off`). `setBounds` checks, in this order and each before any move with the act kept: window control, the main page, a built-in plugin (`PluginHost.isBuiltIn`; `window moves are for built-in plugins`), a move credit (`no user gesture`), `moveSupport()` (`unavailable`), then one fresh snapshot: a listed `other` window among the items fails the call (`only EVE windows can be moved`), an unlisted id is `gone` and a rectangle that overlaps no display's bounds is `off_display` in its own result, and a rectangle beyond cynod's range once converted to physical pixels (x and y in -32768 to 32767, a size of 1 to 32767) is `bad_params`. Only then is the credit spent and cynod asked, once, for every remaining item (`windows.setBounds {items: [{id, x, y, w, h}], extra}`, the outer rectangle in physical pixels: Electron `screen.dipToScreenRect` on Windows, the pure `dipToPxLinux`, the inverse of `pxToDipLinux`, on Linux; `GEO-dip-px-round-trip`). cynod's `minimized`, `maximized` and `gone` pass through, its `failed` is `refused`. Each item cynod moved is read back: a fresh snapshot after 150 ms, at most 3 reads, compared in DIP. Within 2 DIP of the target is `ok` with the read bounds (a window already in place, the DIP-px rounding); a window that moved elsewhere is `ok` with the bounds it has once two reads agree, or at the last read; one still where it was after the last read is `refused` (`MV-per-item`, `MV-refused`, `MV-already-at-target`, `MV-moved-elsewhere`, `MV-rounding`, `MV-slow-window-manager`). The move credit is its own store (`OsServices.moveCredits`, 1 s and at most 4, as `gesture.ts`): a press in the plugin's main page grants it (`OsServices.pagePress`, called from the page's `input-event` in plugins.ts) and so does a delivered press of one of its hotkeys (`HotkeyService`, wired in os.ts); a thumbnail press or a press in an overlay page never does. `forgetPresses` (the plugin's own window closing: Alt+F4 is a key press on that page) and `resetPlugin` clear it (`MV-no-gesture`, `MV-thumbnail-credit-refused`, `MV-overlay-press-no-move-credit`, `MV-overlay-page-call`, `MV-main-page-credit`, `MV-one-act-one-call`, `MV-hotkey-credit`, `MV-not-built-in`, `MV-forget-presses`, `MV-reset-plugin`). Nothing here activates, raises or minimizes a window, and the host never calls it on its own.

**What the hotkey service does.** A binding with `trigger: 'release'` starts a watch of the chord's own key at the press and delivers once, when a read says the key is up: the X11 grab and cynod's keypad grab read `keys.down`, Windows reads `GetAsyncKeyState(vk)` after `WM_HOTKEY`. The release is the gesture: one delivery gives one gesture credit and one move credit. A first read that fails or does not answer within 250 ms fires the binding at once, as a press (`HOTKEY release unreadable`); a key held longer than 10 s fires nothing. The portal path fires on press and the result says `trigger: 'press'`. A result carries `trigger` only when the binding asked for one and is `ok`. `press` (the default) keeps the code path of 1.28.0.

## WebAssembly in plugin pages (plugin API 1.30.0, 2026-11-23)

API 1.30.0 is a manifest-only minor: `api/1.30.0.d.ts` equals `api/1.29.0.d.ts` after LF normalisation (the 1.9.0 rule, `PA-1-30-0-equals-1-29-0`), and `PA-manifest-keys` pins which API version added each top-level manifest key.

**The field.** `"wasm": true` in `plugin.json` (`host/src/manifest.ts`, `ManifestV1.wasm?: true`). `wasm: false` parses and is dropped from the canonical manifest, as `background: false` is. The key needs `engines.eve-cyno-api` with a lowest version of at least 1.30.0 (`WASM_API`, `wasmEnginesOk`, the same helper as the optional-permissions rule), with either value: `^1.30` passes, `^1.29` and `^1.0` are `bad_manifest`. A host below 1.30.0 refuses the key as an unknown one, so the engines range is what keeps the plugin off such hosts.

**The CSP.** `csp(g, { wasm })` in `host/src/plugincsp.ts` has a required second parameter. With `wasm: true` the only change is `script-src 'self' 'wasm-unsafe-eval'`; every other directive is byte-identical, and `'unsafe-eval'` never appears. `plugins.ts` makes the one call, from `spec.manifest.wasm === true`, in the single `eve-plugin` handler, so every response of that plugin carries the policy: pages, overlay pages, pop-outs, Worker scripts and the `.wasm` file. It applies to that plugin only and is built from the manifest of the version that runs; nothing is stored, so a version without the field has no directive at its next start. JavaScript `eval`, `new Function` and string timers stay blocked, and `blob:` and `data:` Workers stay refused (`worker-src` falls back to `script-src 'self'`). Checks: selftest-grants `CSP-wasm-*`, and the GUI step `wasm-csp`, which runs a plugin with the field and one without in the same host.

**Contrast with `background`.** `background` is a grant: it has a consent line and a switch, Privacy lists it, a record holds it, and revoking it changes what the host does. `wasm` is none of these. It is not a permission, not a `RevokeKind`, has no switch and no Privacy row, and adds no grant or install record field. The user is shown one information line, and the host's behaviour follows the manifest.

**The prompt line.** Install, update, Home and the plugin badge list show "Run compiled code (WebAssembly)" once per view (`wasmLine` in `permtext.ts`, added by `buildPromptView` in `prompts.ts`; the `real()` filter keeps it out of the delta, the optional rows and `unchanged`). Detail text: the plugin can run WebAssembly inside its sandbox and gets no access beyond its other permissions. When the plugin can send data out, the line adds that it could run code it did not ship with. The reach is read per site: on the install and update prompts it counts every optional item as on (`wasmReach` in `grants.ts`, so an optional network origin gives the sentence; the market's context builds its reach the same way, but draws no WebAssembly line); Home (`hostui/home.ts`) reads the plugin's current grant; the first-run list (`main.ts`) reads only the required part. For a plugin that does not come from the official index it adds "It comes from <source>, which EVE-Cyno does not review." (`wasmSourceText`: a private source by its name, "your Developer folder", or "a file you installed"; no sentence for the official index, a bundled plugin or an ask that names no source). The market card has no such line, because the signed catalog carries no `wasm` field; the install prompt draws it from the downloaded manifest.

**Reviewed update only on gain with a way out.** `wasmGainReviewed(next, installed)` (`grants.ts`) is true when the new version has `wasm` and a way out, and the installed one did not have both. Then the update is a reviewed update (the Updates tag "needs review", a prompt with the line marked new), and Deny keeps the installed version through the existing Keep path. A gain without a way out, and a version that keeps both, is a plain update. The verdict is read from the staged and the registered manifests; no record field holds it. A way out is what `canSendOut` (`windowsview.ts`) says, the predicate the other rules use: a network origin (an optional one counts), a consumed or a provided service, `ai` or `account`.

**The manual-copy hole.** The plan accepts that a plugin copied by hand into the plugins folder, or run from the Developer folder, gets no human review: the official index flags every added `wasm: true` version for a maintainer, and a private source or a file copy has no maintainer by design (POLICY.md "Private sources"; `wasm: true` is allowed on every route). The host does not refuse it; its prompt names the route in the line ("a file you installed", "your Developer folder"). Because nothing is stored, the gain review exists only on the update path, where both manifests are at hand: a plugin.json edited in place, or a folder replaced by hand, takes `wasm` at its next start with no comparison. The trust text is the prompt line. A silent manual gain opens no prompt, so there the Home and badge-list line is the only text the user sees.

**Remote code.** Chromium's CSP gates compilation, not the byte source, so a plugin with a way in could compile bytes it fetched. The host cannot tell them from shipped ones. Such code runs with exactly the page's power (the same sandbox, preload checks and egress), so it adds speed and opacity to review, not reach. The rule for the official index is that every `.wasm` is built from public source named in the entry's `source` and that the plugin compiles only files inside its archive; a reviewer checks it.

**`@eve-cyno/dogma-wasm` and the idle Worker.** The package (`packages/dogma-wasm`, first-party archives only) runs the engine in a Worker of the plugin page. `idleMs` defaults to 60,000 ms (`Infinity` turns it off): an idle Worker ends after that and the next call starts a new one (about 0.7 s). `disposeOnHidden` (default true) is inert on third-party main pages: plugin main pages run with background throttling off and never turn hidden, and only the host's visibility-aware built-in pages do, so on a third-party page `idleMs` is what frees the memory.

**Memory** (the `budget-wasm` demo and the oracle; renderer PSS (Mesa) in MB, Go figures in MiB): the renderer is 41 MB at baseline, 146 to 169 MB with the engine ready, 203 MB after the solves, and 56 MB after the Worker ended. The Go heap holds 126 MiB after 12 solves. The oracle's peak linear memory is 168 to 172 MiB, and the client watermark `WASM_MEM_WATERMARK_BYTES` is 268,435,456 (256 MiB), above which the Worker is recycled after an answer. The module declares no memory maximum, so the 30 s call timeout, the Go memory limit in `main_js.go` and the watermark are the bounds. `budget-wasm` is the eleventh perf step and a real one: its limits are set (set 2026-11-23): start 322 MB, PSS 471 MB, CPU 35 %; with the NVIDIA driver mapped 365 and 514 (allowance +43 each). They are measured plus margin, not a design target (measured on an RTX 4080 PC: start 345-349, PSS 492-497; Mesa start 310-312, PSS 458-461; CPU 0.0-0.1). PSS and CPU come from the 30 s window 20 s after `DEMO_SOLVE_DONE`, the post-solve plateau with the Worker alive and idle. The demo's own verdicts (`PASS BW-*`, `FAIL BW-*`, `TEST_PASS`) reach the step verdict, so a failed `BW-*` check fails the step. The step also fails when the run does not count or cannot be measured: no `MAIN_PID` within 180 s, a `DEMO_READY` line other than `worker=1 info=1 evaluates=15`, or `budget.sh` exiting 2 (for example no `DEMO_SOLVE_DONE` within 120 s).

**Downgrade.** An app below API 1.30.0 refuses a manifest with `wasm` as `bad_manifest`, so the plugin does not load; its data stays as for any refused plugin.

## Damage presets for every use and custom weights (plugin API 1.31.0, 2026-11-28)

API 1.31.0 is a types-only minor (`api/1.31.0.d.ts`; `api/1.30.0.d.ts` is kept and its hash pinned, `PA-1-30-0-snapshot-kept`). `FitDamagePatternId` has 29 ids in four categories: General (`uniform`, `em`, `thermal`, `kinetic`, `explosive`), PvE (`angel`, `blood`, `guristas`, `sansha`, `serpentis`, `rogueDrones`), Abyss (nine `abyss*` ids) and PvP (nine `pvp*` ids, one named L charge each); `PA-fit-damage-presets-1-31` pins the union and its doc. A preset is a split derived from the SDE by the engine; like the generic patterns it changes the EHP figure only. The same version adds `FitDamageWeights` and `damageWeights` on `FitEvaluateOptions` (so on the solve options and the job spec's `options` too): a custom incoming split, any non-negative finite numbers normalised by their sum (`PA-fit-damage-weights-1-31` pins the types and the doc). The host does not own the list or the semantics: `fitmethods.ts` checks only the shape of `options.damagePattern` (an id of 1 to 32 characters: a lower-case first letter, then letters, digits and underscores) and of `options.damageWeights` (exactly the four keys, each a finite number; the path is `options.damageWeights` or `options.damageWeights.<key>`, `spec.options...` for a job). The engine answers `bad_params` for an unknown id, a negative weight, a sum of 0, and both `damagePattern` and `damageWeights`. A plugin that uses the new ids or `damageWeights` declares `^1.31` and still loads on a 1.31.0 host; a host on 1.31.0 with an older engine refuses them at the engine.

**Engine (`cynod` data pin `50bce08`).** `checkDamage` in `cynod/internal/engine/solvemethod.go` is the one place that checks the damage options of `evaluate`, `solve` and a job spec, and passes the weights on as `StatsOpts.DamageWeights` and `solve.Request.DamageWeights`; the data module normalises them. Its `bad_params` messages: `options.damageWeights.<em|thermal|kinetic|explosive>: missing`, `...: not a finite number of at least 0`, `options.damageWeights: the weights must sum to more than 0` and `options.damageWeights: not together with options.damagePattern` (for a job the path in front of the colon carries the `spec.` prefix; the text after it stays as written here); an unknown id stays `options.damagePattern: not one of <the 29 ids>`. No cache key or job identity holds the damage options. `TestDamagePatternIDsFixtureMatchesData` compares the plugin fixture `plugins/fitmanager/test/fixtures/damagepattern-ids.json` (ids, order, categories) with the pinned data module, so a pin bump that changes the preset list fails there until the fixture, `FitDamagePatternId` and the picker follow.

## First-party exemption in the service attestation (plugin API 1.32.0, 2026-12-03)

API 1.32.0 adds one field and nothing else (`api/1.32.0.d.ts`; `api/1.31.0.d.ts` is kept and its hash pinned). `ServiceCallContext.firstParty` (host side `ServiceAttest.firstParty` in `services.ts`) is the host's attestation, next to `characterIds` and `builtIn`, that the consumer of a `services.call` is the official first-party install of an id on `FIRST_PARTY_ALLOWLIST` (`firstpartyallow.ts`). `hostapi/methods.ts` fills it from `registry.firstPartyExempt(id)` and the preload maps it into the handler's context; it is built from picked fields, so nothing of the params reaches it. It is false for a built-in plugin (the verdict is the registry's first-party verdict, never `builtIn`), so a provider that accepts both kinds of consumer checks `builtIn || firstParty`. The mark only says who the consumer is: the provider decides what it unlocks.

The list now holds `dev.evecyno.industry` as well as `dev.evecyno.intel`, under the same origin rule (the official index, `firstParty`, the install record's device, inode and version; a dev folder, a sideloaded or private copy and a replaced folder are never exempt). The exemption covers exactly three rules: `chat` (`chatlogs` kept in the request), `data` (the pack allowlist `DATA_ALLOWLIST` stays; Industry asks for `market.hubs`) and the service attestation. It never covers `db` (a database grant is asked and decided like any plugin's), `windows.setBounds`, Claude Code, the gesture credits or the pre-granted Background: those stay built-in only. Tests: `REG-industry-*` (`selftest-loader.ts`), `N-first-party-list-exact` and `N-first-party-rule-industry` (`selftest-namespaces.ts`), the attestation checks in `selftest-services.ts` and `selftest-hostapi.ts`, and `PA-1-31-0-snapshot-kept` in `selftest-freeze.ts`.

**Downgrade.** A plugin that reads `ctx.firstParty` declares `^1.32`; on an older host it is not loaded. Older plugins ignore the field.

## Egress attestation in the service context (plugin API 1.33.0, 2026-12-07)

API 1.33.0 adds two fields and one type (`api/1.33.0.d.ts`; `api/1.32.0.d.ts` is kept and its hash pinned). `ServiceCallContext.canSendOut` and `ServiceCallContext.egress` tell a provider the ways the consumer of a `services.call` could send what it gets out of the app. `egress` is a sorted list of `EgressPath`: `account`, `ai`, `network` (an origin), `provides` (the consumer contributes services of its own), `services` (it consumes an interface another provider serves). `canSendOut` is true exactly when the list is not empty.

**Where it comes from.** `egressOf` (`egress-attest.ts`) reads the consumer's declared manifest, required and optional items alike (`declaredReach` in `grants.ts`), never the grant, so a later grant cannot widen the answer without a new version. The five paths are the one `canSendOut` predicate of `windowsview.ts` (`sendOutPaths`), with `services` taken relative to the called provider: an interface that provider serves itself is no way out when it asks. In-game chat (`chatlogs`), ESI fitting writes, the clipboard, files and game logs are deliberately no path (decided 2026-12-07, which dropped an earlier `chat` path): the user confirms each fitting write on the confirmation dialog, and the clipboard and files are user-driven and local. Do not add them back without a new decision. `hostapi/methods.ts` passes the registered manifest as `ServiceAttest.declared`; the broker (`services.ts`) derives both fields at the invoke; the preload checks them and freezes the context it builds (`contextBridge` hands the handler a copy, so a plugin sees an unfrozen list; the API docs do not promise a frozen one).

**Item pictures are no path (2026-12-08).** images.typeIcon is not plugin egress; the side channel is accepted with bounds. Every plugin has the `images` namespace (`ALWAYS_GRANTED`), so a plugin with no network can make the host fetch a picture from Fenris Creations' image server, and the type ids it asks for could encode bits. It is no `EgressPath` because the host builds the URL to one fixed origin and the plugin only picks a key from a closed public set: a published type id of the `sde.types` pack (27 589 ids), a variant of 3 and a size of 2, about 165k keys or 17.3 bits a request. The ESI broker already sends plugin-chosen type ids to the same party. The one hard bound is the rate (`typeicons.ts`): per plugin a burst of 64 network fetches, then 8 a second, 4 in flight host-wide, and no request at all while "Item images" is off. The bound does not cover request timing, which also carries bits; the rate is per plugin, so K plugins get K times it (host-wide only 4 in flight); the buckets are in memory, so an app restart gives a fresh burst. The disk cache is no bound and is not claimed as one: it keeps about 4 096 files (swept every 256 writes) of the ~165k keys and evicts the oldest write first; a failed cache write fetches again; and a failed fetch is asked again when its negative-cache entry expires (404 after 24 h, other failures after 60 s), and a plugin can pick ids that 404. So a key can leave the machine more than once in 30 days. `egressOf` of a manifest with no network stays `[]` (`SV-egress-images`, `selftest-services`). Do not add an `images` path without a new decision.

**Fail closed.** A missing manifest in the attestation, and in the preload a missing, malformed or contradicting pair (not a sorted list of known paths, or `canSendOut` disagreeing with it), reads as `canSendOut: true` with every path, never false. Checks: `SV-egress` (`selftest-services`), `P-egress-*` (`selftest-preload`), `PA-service-attest-egress-1-33` and `PA-1-33-0-snapshot-kept` (`selftest-freeze`), `PU-wasm-reach-provides-update` (`selftest-plugin-updates`: a staged `contributes.services` makes `wasmReach` true on update) and `PU-wasm-reach-industry-real` (Industry's real manifest already has `wasmReach` true through its consumed Assets services, so its update raises no new review).

**Downgrade.** A plugin that reads `ctx.canSendOut` or `ctx.egress` declares `^1.33`; on an older host it is not loaded. Older plugins ignore the fields.

## Item images and string ESI query values (plugin API 1.34.0, 2026-12-08)

Plugin API 1.34.0 adds the `images` namespace and lets `esi.get` take string query values on declared routes.

**`images.typeIcon`.** `eveCyno.images.typeIcon({ typeId, variant?, size? })` answers an item picture as a `data:image/png;base64,` or `data:image/jpeg;base64,` URL, or `null`. `variant` is `icon` (default), `bp` or `bpc`; `size` is 32 or 64 (default 64). A non-integer `typeId`, another `variant` or another `size` is `bad_params`; an id outside 1 to 2^31-1 or not in the `sde.types` pack is `null` with no request. The namespace is in `ALWAYS_GRANTED` (`host/src/namespaces.ts`): every plugin has it with no permission and no `network`, and `capabilities().features.images` is `true`. The method is `host/src/hostapi/imagesmethods.ts`; the fetcher and cache are `host/src/typeicons.ts`.

**Side-channel bounds.** Only the host talks to images.evetech.net, so a plugin cannot use the namespace to reach the network: at most 4 fetches in flight host-wide, one per (id, variant, size); a per-plugin bucket of 64 network fetches, refilled at 8 a second (an empty bucket answers `null` at once; a cache hit, a negative-cache hit and joining a fetch in flight cost nothing); at most 64 KiB per picture, and only PNG or JPEG bytes; a picture on disk is reused without a request for at most 30 days, within the cap of about 4 096 files (swept every 256 writes) and 48 MiB; a 404 is not asked again for 24 hours, another failure for 60 seconds.

**Item images setting.** The global "Item images" switch (Settings > Privacy, on by default) gates every request. Off, the host makes no request and still serves pictures already on disk. It is stored as `itemImages` in `<userData>/os-settings.json`. App 0.4.0 ignores the key when it reads the file but rewrites the whole file from the fields it knows when the user changes a window, hotkey or toast setting; after such a change on 0.4.0 the key is gone, and upgrading again turns "Item images" back on (the default). Without such a change the key survives the downgrade and the switch stays off.

**Follow-up.** `host/src/plugins.ts` (~line 421, `wireTypeIcons`) reads the 2.6 MB `sde.types/types.json` for the type ids: `typeIdsFromPack` parses it synchronously with `JSON.parse` on the main process, and `DataPacks` keeps the buffer cached after the id set is built.

**Types and snapshot.** `Feature` (so `Namespace`) gains `images`; the host-local `HostFeature`/`HostNamespace` aliases that carried it ahead of the release are gone. `ImagesNamespace`, `TypeIconParams` and `TypeIconVariant` are new, and `EveCyno.images` is optional. `EsiGetParams.query` widens to `Record<string, number | boolean | string>`; the broker accepts a string only on `/characters/{character_id}/search` (`search`, `categories`) and keeps every other key a number or a boolean, and `page` on `/corporations/{corporation_id}/structures` is new. `api/1.34.0.d.ts` is the frozen snapshot; `api/1.33.0.d.ts` is now pinned by its SHA-256 in `host/src/selftest-freeze.ts`. `HOST_API.version` (`host/src/manifest.ts`, `packages/store-core/src/engine.ts`, generated `host/src/store/engine.gen.ts`) and `packages/plugin-api/package.json` are 1.34.0.

**Downgrade.** On a host before 1.34.0 `eveCyno.images` is absent. Industry stays on `^1.33` and tests `typeof eveCyno.images?.typeIcon === 'function'`, drawing no picture when it is false; any plugin may do the same instead of declaring `^1.34`. A plugin that sends the new string query keys or the structures `page` key declares `^1.34`; an older host answers `bad_params` for them.

## Compression game event (plugin API 1.35.0, 2026-12-14)

Plugin API 1.35.0 adds the game event kind `MiningCompress` to the `mining` family and nothing else. Compressing in space writes a notify line, `Successfully compressed Blue Ice into 9 Compressed Blue Ice.` (captured in game 2026-12-14; the real-shape fixture 90000003 holds the same shape for Veldspar). cynod parses it as `MiningCompress` with `ore` the raw ore and `amount` the compressed units made (`cynod/internal/gamelog`, phrase id `MiningCompress`, Verified); before 1.35.0 the line fell through to a generic notice and was dropped. The host's `FAMILY_OF` maps it to `mining` and `AMOUNT_KINDS` reads an absent amount as 0 (`host/src/gamelog.ts`, check GL-mining-compress).

**Types and snapshot.** `GameEventKind` gains `'MiningCompress'`; the docs of `GameEventFamily`, `GameEvent.amount` and `GameEvent.ore` say what it carries. `api/1.35.0.d.ts` is the frozen snapshot; `api/1.34.0.d.ts` is now pinned by its SHA-256 in `host/src/selftest-freeze.ts`. `HOST_API.version` (`host/src/manifest.ts`, `packages/store-core/src/engine.ts`, generated `host/src/store/engine.gen.ts`) and `packages/plugin-api/package.json` are 1.35.0.

**Downgrade.** A host before 1.35.0 never sends the kind, so a plugin may keep a lower engines floor; the mining overlay does, and on an older host its hold estimate simply does not drop on a compress.
