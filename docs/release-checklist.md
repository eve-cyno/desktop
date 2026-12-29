# Release checklist

How a desktop release is made: the signing keys and how to check them, then the steps of every release, then how the plugin index
is made ("The plugin index"). The scripts build, assemble, ask for the signature and verify; none of them uploads, and none of them
ever holds a secret key. A release is signed in the `sign` workflow of `eve-cyno/desktop` on GitHub Actions; the release machine
sends it `latest.json` and checks what comes back. The upload is a manual step. The plugin index is signed only in
`eve-cyno/plugins` ("The plugin index").

Two machines take part:

- the **release machine**: the Linux development machine with this repository (builds the AppImage, assembles, asks for the
  signature, verifies, uploads);
- a **Windows machine** with this repository (builds the installer).

## The signing keys

The app pins minisign public keys per purpose: `release` keys sign the app's release manifest (`latest.json`), `index` keys sign the
plugin marketplace index. Each purpose has a primary and a standby key. The release keys were made on 2026-10-22, the index keys
on 2026-11-20. Nothing is to be done per machine or per release.

| Key | Key id | Fingerprint (SHA-256 of the 32 key bytes) |
|---|---|---|
| `release` | `AFF5AB971948ED90` | `a69aa1ed82ef26febd1970b7fa64cbd479f163a708f63fef4c4766c32d2aea23` |
| `release-standby` | `86D7AE88A951FED3` | `62a498c928d6031f4690d522ad3eddb5e51d59362223267f156e15cec4a192e2` |
| `index` | `38CDA934D4E16F2B` | `e83163d23dcb807af48d0d0477445e84d4d88b076c17a75e76770f908e84b053` |
| `index-standby` | `7DE598B6FEDF1D45` | `7399dfa1977dca0c275e3f17ebdc596fd1304a179b19745714200c1b9fc00b4e` |

The index keys replaced the first index pair, `F5F7F2E299DF08D4` (primary) and `83D78A8AF6B45C0E` (standby), on 2026-11-20; both
are retired. The beta 0.1.0 (tag `desktop-v0.1.0`) still pins the retired index keys, so its Marketplace refuses every index head
signed with the new ones until it is updated; its release keys are unchanged, so its updater still reaches the next release.

A key is known by its fingerprint, not by its id: a key id is a free label (a forged key can carry any id, and a signature made with
it names that id), and the comment line of a `.pub` file is whatever its writer put there. The fingerprint of a `.pub` file is
`sed -n 2p <file> | base64 -d | tail -c +11 | sha256sum` (the line after the comment, decoded, without its 2-byte algorithm and 8-byte
id). The maintainer keeps the ids and fingerprints of the table on paper as well.

- **The public keys** are in `host/src/keys/` and pinned in `PRODUCT_KEYS`
  (`host/src/trustkeys.ts`), primary first. `selftest-minisign` TK-product-keys checks the four ids, the files, and (when the
  maintainer's infrastructure checkout sits beside this one) that they are that repository's own.
- **The secret keys** are never in this repository. The signing workflows hold the primaries as secrets of an environment with
  a required reviewer, and the maintainer keeps an encrypted backup.
- **Signing in `eve-cyno/plugins`.** The `sign` job of `publish.yml` and `resign.yml` there runs only after the maintainer's
  approval. The index tools it runs are the vendored copy of this repository's (`vendor/eve-cyno-host/` there;
  `selftest-market-client` here compares them, `platform-notes.md` "Vendored copy"). Before an index is published, re-vendor from
  the current `main` and run the desktop gates with `EVECYNO_VENDOR_STRICT=1`.
- **Who may sign:** the workflow signs only on `main`, and only for a GitHub login listed in the Actions variable `RELEASE_SIGNERS`
  of `eve-cyno/desktop`. The variable belongs to the repository, not to the environment: the job that reads it has none.
- **Who approves:** the job that holds the release key runs in the environment `signing` of `eve-cyno/desktop`: only `main`, a
  required reviewer, both secrets of the key in the environment and none in the repository. The environment must exist with these
  rules before the workflow is on the public `main`, because GitHub creates a missing one without any rule. A run is good for one
  attempt: a re-run is refused, start a new one.

A safety net: `release-assemble.mjs` and `release-verify.mjs` stop with `REFUSED` when they find a minisign secret key on the
machine they run on: anywhere in this repository, git-ignored files included (the committed test keys excepted), in a release
folder (on Windows also one on another drive), in minisign's default key folder (`~/.minisign`, or `$MINISIGN_CONFIG_DIR`) or in
`~/eve-cyno-keys` (the folder of an earlier, dropped offline key procedure). They follow a link to the file it names, and find a key
whatever its first line says and with or without a UTF-8 byte-order mark, as minisign reads it. They name where the key is, never
its content. Their limits: a file over 4 KiB is not read, and outside this
repository they look at most three folders deep and do not follow a link to a folder.

## Every release

Versions are `x.y.z` (no `v`, no pre-release part), from 0.1.0 on, and each release is greater than the last one: the app ignores
a manifest whose version is not greater than the one it runs. `release/<version>/` (git-ignored) holds a release while it is made.

### 1. Gates

- `cynod/go.mod` requires a tagged `eve-cyno.dev/go/data`, never a pseudo-version. Today it names `v0.12.6` (eve-cyno-data `6aa257c`). A new pin also moves `cynod/tools/sdepack/go.mod` and the `_source.version` of `plugins/fitmanager/test/fixtures/dataapi/appraise-pinned-wording.json`.
- Linux: `EVECYNO_SKIP_CLIPBOARD_GUI=1 ./test.sh --headless` ends with `fail=0` on the commit to release (add `--no-cache` so that `go-build-windows` is built, not skipped as unchanged; `--changed` is never a release gate).
- Linux, real desktop, no EVE client open and no other `test.sh` running: `./test.sh --perf` (or `scripts/pc-gate.sh <checkout> <name> --perf`) ends with `fail=0` on the same commit, and every perf step has a verdict (a run with no perf step ends `FAIL perf-tier: no perf step ran` and exit 2, for example without DISPLAY; a SKIP is no verdict). It is the measurement tier the gate above skips.
- Linux, on a spare machine or user account whose clipboard holds nothing of yours: `./test.sh --gui` (without
  `EVECYNO_SKIP_CLIPBOARD_GUI`), which also runs the clipboard step; that step reads and writes the real clipboard.
- Windows: `test.ps1`, `test.ps1 -Gui` and `test.ps1 -Packaged` pass on the same commit.
- Mining Ledger is not bundled any more: it ships only through the plugin index (an entry version, `plugins/miningledger/README.md` "Distribution"). A desktop release neither builds nor bumps it.
- Intel is not bundled any more: it ships only through the plugin index (entry `dev.evecyno.intel`, own version in `plugins/intel/plugin.json`). A desktop release neither builds nor bumps it. Any byte change of its archive needs a new version and entry version.
- Mining Overlay is not bundled and not in `scripts/set-version.mjs`: like the ledger it ships only through the plugin index (`plugins/miningoverlay/README.md` "Distribution"). A plugin release is `node plugins/miningoverlay/scripts/build.mjs --release` (writes `dist/dev.evecyno.miningoverlay-<version>.zip`), `node plugins/miningoverlay/scripts/entry.mjs` (prints the archive's sha256 and size, and with `--entry` adds the version block to the Marketplace entry), the upload of the archive, then the entry PR to the plugins repository. Any byte change of the archive needs a new version in `plugin.json` and `package.json`.
- Marketplace screenshots of a plugin version (any plugin that ships through the index): the files are `plugins/<id>/market-shots/*.webp` with their `manifest.json` (`scripts/market-shots.sh`; the committed files are the source of truth). The entry block comes from `node plugins/<id>/scripts/entry.mjs --entry <entry.json> --url-prefix <prefix> --released <day> --changes <text> --shots plugins/<id>/market-shots/manifest.json`. The shots go up in the same step as the archive, next to it: `https://downloads.eve-cyno.dev/plugins/<id>/<version>/shots/<name>.webp`, and their size and sha256 are checked against the entry as the archive's are, before the entry PR merges. A merged version never gains shots later: they ship with a new version.
- The archive upload is a step only the maintainer can do, made before the entry PR: the maintainer uploads `dev.evecyno.miningoverlay-<version>.zip` to `downloads.eve-cyno.dev` at the path the entry's `url` names (`plugins/dev.evecyno.miningoverlay/<version>/`), then the sha256 of the uploaded file is checked against the entry's `sha256` and `size` before the PR merges. The entry goes live at the next `publish.yml` run.
- Abyss Overlay is not bundled and not in `scripts/set-version.mjs`: it ships only through the plugin index (`plugins/abyss/README.md` "Distribution"), like the Mining Overlay. A plugin release is `node plugins/abyss/scripts/build.mjs --release` (writes `dist/dev.evecyno.abyss-<version>.zip`), `node plugins/abyss/scripts/entry.mjs` (prints the sha256 and size; `--entry` adds the version block), the maintainer's archive upload to the path the entry's `url` names (`plugins/dev.evecyno.abyss/<version>/`) with the sha256 and size checked before the entry PR merges, then the entry PR. Any byte change needs a new version in `plugin.json` and `package.json`. Gate steps: `plugin-abyss-build`, `plugin-abyss`, `abyss-plugin`, `abyss-market`; `budget-abyss` is the twelfth `--perf` step: limits start 261 MB, PSS 256 MB (NVIDIA 353/340), CPU 35 %, measured on desktop 6bcbd53f 2026-11-23/24 (4 NVIDIA and 3 Mesa runs); an Electron bump means a re-measure.
- First release without the bundle: the `--notes` text of that release must mention the move (the Mining Ledger and Intel now install from the Marketplace, and Intel's alarms stop until it is installed), and before the cut the live head `https://plugins.eve-cyno.dev/v1/index.json` must list `dev.evecyno.miningledger` and `dev.evecyno.intel`, each with its archive answering on the mirror users download from, `https://plugins.eve-cyno.dev/v1/archives/` (`node scripts/index-verify.mjs --live --archives`, the form of step 5 of the plugin index).

### 2. Build

- **Bundled game data.** `scripts/release-build.sh`, `scripts/release-build.ps1` and `node plugins/industry/scripts/build.mjs --release` (the Industry plugin) first run `node scripts/game-data.mjs check <desktop|industry>`: it reads `sde_build` from `https://data.eve-cyno.dev/v1/health` and refuses a pack of that release that is older. The desktop installer carries the fit engine pack of cynod, `host/data/sde.types` and `host/data/sde.universe`; the Industry archive carries the systems table made from `host/data/sde.universe` and the Industry WASM. It also refuses when the service cannot be read or a pack is missing. When it refuses:
  - refresh the data with `node scripts/refresh-game-data.mjs <build>` (the production build the check prints), commit it, run the gates again and build;
  - or, when the release must not wait, set `EVE_CYNO_STALE_DATA_REASON="<why>"` for that one command (PowerShell: `$env:EVE_CYNO_STALE_DATA_REASON = '<why>'`, removed afterwards). The check prints the reason with the builds and lets the release go on.
- **Refreshing the game data** (`node scripts/refresh-game-data.mjs <build> [--report <file>]`, build like `3857798_20261217`):
  - Needs the eve-cyno-data checkout (`EVE_CYNO_DATA`, default `../eve-cyno-data`) with `sde/pinned_build.txt`. The SDE comes from `~/.cache/eve-cyno-sde/<build>/`, built there with the data repo's `go run ./cmd/sde` when missing; a build Fuzzwork no longer keeps cannot be built.
  - Rebuilds the fit engine pack, `host/data/sde.types` and `sde.universe`, the Intel ship list and the Mining Overlay and Mining Ledger tables, moves the pin file of the data checkout (commit that there) and prints what changed for a player (`--report` keeps the full lists).
  - The Industry engine pins move only when the data checkout's HEAD holds reference results for the build (`sde/pinned_build.txt` naming the build, `industry/testdata/goldens/<build>/`, `PinnedPackSHA` in `industry/golden/golden.go`). Otherwise the command names what is missing and exits 3; commit the reference results in eve-cyno-data and run it again. Until then `plugins/assets/test/sde-pack-builds.test.ts` stays red: the packs and the Industry pin name different builds.
  - Read the report: a changed constant of `plugins/assets/src/logic/reprocess-presets.ts` is listed and corrected by hand. `plugins/abyss/src/tables/npcs.generated.ts` is not rebuilt by this command.
  - A plugin whose files changed needs a new version before its next release (see the Marketplace bullets above).
- Linux: `scripts/release-build.sh <version>`. It refuses a working tree with any change or untracked file, sets the version
  (`scripts/set-version.mjs`), builds the product sidecar and `npm --prefix host run dist:linux` (never a test build), and prints
  `BUILT host/release/EVE-Cyno.AppImage  <size> bytes  sha256 <hash>` and the next commands:
  - commit the version: `git commit -m "release: desktop <version>" -- host/package.json host/package-lock.json plugins/multiclient/plugin.json plugins/map/plugin.json plugins/aichat/plugin.json plugins/fitmanager/plugin.json plugins/assets/plugin.json plugins/assets/src/sync/q20.ts`
    (set-version writes the version of every bundled plugin listed there; Intel has its own version, like the Mining Ledger; `dist:linux` builds each with `build.mjs --release` first, the Assets plugin
    among them: `plugins/assets/dist/dev.evecyno.assets/` is what ships to `app-resources/plugins/dev.evecyno.assets/`, `PK-builtin-assets`);
  - tag it locally: `git tag -a desktop-v<version> -m "EVE-Cyno desktop <version>"`.
- Windows: the tag `desktop-v<version>` is local to the release machine, and `release-build.ps1` builds only a HEAD that this tag
  points at (`git tag --points-at HEAD`). Bring the tag and its commit over in a git bundle, without pushing anything:
  - on the release machine, from the repository root:

    ```
    git bundle create ../desktop-v<version>.bundle desktop-v<version>
    git rev-parse "desktop-v<version>^{commit}"
    ```

  - copy `desktop-v<version>.bundle` to the Windows machine, and there, in a clean checkout of this repository (PowerShell):

    ```
    git fetch <path>\desktop-v<version>.bundle "refs/tags/desktop-v<version>:refs/tags/desktop-v<version>"
    git checkout desktop-v<version>
    git rev-parse HEAD
    ```

    The two `rev-parse` lines must print the same commit.
  - then `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\release-build.ps1 <version>`. It follows the same rules,
    refuses a HEAD that `desktop-v<version>` does not point at (and any file `set-version` would change there), and runs
    `dist:win`. Copy `host\release\EVE-Cyno-<version>-setup.exe` to the release machine (keep its name).
- Write the two `BUILT` lines (size and SHA-256 of the AppImage and of the installer) on paper as each machine prints them: you
  compare them with `latest.json` in "4. Sign" below.

### 3. Assemble

```
node scripts/release-assemble.mjs <version> host/release/EVE-Cyno.AppImage <path>/EVE-Cyno-<version>-setup.exe [--notes notes.txt]
```

- It copies both files into `release/<version>/`, hashes the copies and writes `latest.json` (schema 1, channel `stable`, the
  release time, the notes, and per platform the URL `https://downloads.eve-cyno.dev/desktop/<version>/<name>`, the size and the
  SHA-256). It parses the manifest back with the app's own parser before it keeps it.
- `-` in place of a file leaves that platform out; its users get a "new version" notice instead of an update.
- The notes come from `--notes` (plain text, at most 2000 characters), else `EVE-Cyno <version>`.
- It refuses a version other than `host/package.json`'s, a test package (`EVE-Cyno-test.*`), an installer of another version, a
  file that is not an AppImage or a Windows executable, a link, and an existing `release/<version>/`.
- It prints the signing command (`scripts/release-sign.sh`), the verify command and the upload commands (below), each path relative
  to the repository root and quoted for the shell (so the release folder must be on the repository's drive).

### 4. Sign, through the signing workflow

1. Read `release/<version>/latest.json` before you ask for a signature (`less release/<version>/latest.json`):
   - `"version"` is the version you release;
   - `"files"` has one entry per platform you built (`"linux-x64"`, `"win32-x64"`), each URL is
     `https://downloads.eve-cyno.dev/desktop/<version>/` plus `EVE-Cyno.AppImage` or `EVE-Cyno-<version>-setup.exe`;
   - each `"size"` and `"sha256"` equals the `BUILT` line on your paper for that file;
   - `"notes"` is the text you meant.

   If anything differs, do not sign.
2. Sign it, from the repository root (the command `release-assemble.mjs` printed):

   ```
   scripts/release-sign.sh release/<version>/latest.json release "eve-cyno-desktop release stable <version>"
   ```

   It needs `gh` signed in with write access to `eve-cyno/desktop` (a dispatch needs it), your login in `RELEASE_SIGNERS`, a
   built host, and the phone that approves at hand. It refuses before anything leaves the machine when the trusted
   comment is not exactly that one for the manifest's
   version, when the file is not a manifest the app accepts, is too large (GitHub takes at most 65,535 characters of workflow inputs
   and the file goes as base64, so about 49 KB of file at most; a `latest.json` is a few KB), already has a `.minisig`, or when
   `host/dist` pins other keys than `host/src/keys/` (build the host again). It also refuses when `.github/workflows/sign.yml`,
   `host/src/keys/release.pub` or `host/src/keys/release-standby.pub` on the public `main` differs from this checkout: bring both to
   the same commit first. And it refuses while another run of the `sign` workflow has not ended, and prints its link: approve, reject
   or cancel that one first. Then it starts the `sign` workflow, always on `main`,
   with the file, its version, its SHA-256 and a fresh request id, finds that run by its name
   (`sign <version> <first 16 characters of the SHA-256> <request id>`) and checks on every poll that it is
   a run of `.github/workflows/sign.yml` on `main` started by `workflow_dispatch`, on the
   commit it compared (a fresh run carries the workflow's own name,
   `sign`, for a few seconds before GitHub sets its run-name: the script waits 60 s at most for it, and refuses a run that keeps
   that name or carries another one), waits for it, checks that GitHub's record of the run holds an approval for the environment
   `signing` (an environment without a reviewer signs at once, and that signature is refused), downloads its only artifact (the
   signature, kept 1 day) and verifies it with the app's own verifier against the release keys this checkout pins, with that trusted
   comment. Only then it writes `release/<version>/latest.json.minisig` (a temp file in that folder, renamed without replacing
   anything) and ends with
   `SIGNED latest.json.minisig (release key AFF5AB971948ED90, run <id>, trusted comment "eve-cyno-desktop release stable <version>")`.

   The workflow has two jobs. `check` has no secret: it refuses any ref but the head of `main`, a re-run, any login not in
   `RELEASE_SIGNERS`, and a version or a SHA-256 that is not the file's, and writes what would be signed to the run's summary. `sign`
   waits for the approval, checks the file's SHA-256 again, checks that minisign is
   Ubuntu's package from the Ubuntu archive, signs with the release key of the environment, and verifies the signature against
   `host/src/keys/release.pub` of `main` before it uploads it: `main` must pin the same keys as this checkout. That verify step
   catches a wrong or swapped secret.
   `latest.json` is public: it appears in the run's log.
3. Approve it. The script prints one line and waits, 4 hours at most:

   ```
   APPROVE ON THE PHONE   sign #<number>   version <version>   sha256 <8 characters> <8 characters> ...   request <id>   commit <8 characters>   <link to the run>
   ```

   GitHub asks the reviewer on the phone. The screen there must show the same `sign #<number>`, and a job named
   `sign <version> <first 16 characters of the SHA-256>` with the same version and the same 16 characters. The link opens the run: its
   name also has the request id, and its summary the whole SHA-256 and the files. Approve only then. Reject a request that
   differs, or that comes when no release is being signed: somebody else started it.
4. A `FAIL` line names the step that failed, and nothing was written. A rejected run ends as failed. A run that failed shows why with
   `gh run view <id> -R eve-cyno/desktop --log-failed`; a cancelled or failed run leaves nothing to clean up. When the script stops
   before the run ended (Ctrl-C, or no approval in time), it asks GitHub to cancel the run (`CANCEL REQUESTED`), which takes a
   moment. A lost connection does not stop it: it reads the run again until the 4 hours are over,
   and tries the read of the approvals and the download 5 times each. A `WARN` line names a run that may
   still ask for the approval: reject it. After a crash or a power cut the script can neither cancel nor warn: reject that request on
   the phone. Fix the cause and run the command again, which makes a new request.
5. `latest.json` must not change after signing (the next step checks it).

### 5. Verify before the upload

```
node scripts/release-verify.mjs release/<version>
```

It checks, with the app's own code: the signature with the pinned release keys only (an index-key signature fails), the parser,
the trusted comment, the version, and each file's URL, size and SHA-256. It prints one `PASS` or `FAIL` line per check (a `FAIL`
names the file) and ends with `VERIFY OK <version>` (exit 0) or `VERIFY FAILED <n>` (exit 1). Upload only after `VERIFY OK`.

### 6. Checks before the upload (each line names its OS)

- **Updates**
  - Linux: `npm --prefix host run test:updater` on the release commit passes (headless:
    `scripts/headless.sh npm --prefix host run test:updater`): this commit's updater verifies, downloads and swaps in a next
    version from the local fake release server, so the release can update itself.
- **Marketplace and plugin updates** (a test build against the fake index: `npm --prefix host run build:test`, then
  `npm --prefix host run fake-market`, which prints the index address and ends with Ctrl-C; start the test build or the test AppImage on a
  throwaway profile with `EVECYNO_TEST_INDEX_URL=<that address>`; `--state offline|unverified|stale` serves the failure states). The
  product build has no index to ask until one is published, so these runs are the only look at the pages.
  - Linux: without `EVECYNO_TEST_INDEX_URL` no marketplace entry point shows (top bar, rail, "Add plugin" tile, palette). With it: browse,
    search, a plugin page, Install through the prompt that says "signed", then uninstall; the theme package lands in Settings,
    Appearance with no prompt.
  - Linux: an update. A plain one applies and posts "<name> updated to <version>"; one that asks for more shows Review, **Keep** keeps
    the old version running, **Update anyway** then Allow updates it; no Keep is offered when the installed version is revoked.
  - Linux: a revocation. The fake index revokes a running plugin: it is disabled at once, one notice, the tile reads "Revoked" with
    Remove, Enable is refused, and a fixed version lifts it. Restart with the revocation cached: the plugin never starts.
  - Linux: an offline start and the failure states. Network off at start (the cached list shows, "Plugin list not reachable", Install
    off), a tampered catalog ("not verified"), an expired head ("out of date"), and "Check for updates" off (no request reaches the
    fake server; the pages say so). Settings, Updates against the fake release server: checking, available with the auto switch
    off, downloading, ready, **Restart now** (the AppImage starts again once, with no "already running"), "Check for updates" off.
  - Windows: install and update a plugin with the virus scanner on (the renames retry for about 9 seconds), **Restart now** with the
    NSIS build (`--force-run`), and `test.ps1 -Gui` with `market`, `ui-market` and `ui-updates`.
  - Neither OS: no check of the index key here. Since 2026-11-20 the index is signed only in `eve-cyno/plugins` ("The plugin
    index"), so no `sign` run of this repository can use that key.
    The end-to-end check of the index key is on the plugins side: the first publish run in `eve-cyno/plugins` must verify key id
    38CDA934D4E16F2B.
- **Desktops**
  - Linux: HiDPI at 125 % and 150 % scale: text, thumbnails and overlays sharp and in place.
  - Linux, GNOME and COSMIC VMs with the fake EVE (`tools/fake-eve`): the no-tray case (closing hides EVE-Cyno, a second start
    brings it back), hotkeys through the portal with a 30-chord layout (every chord registers and fires), overlays above a
    fullscreen client.
- **Real clients**
  - Windows: with Developer Mode on, `test.ps1 -Gui`: the `sandbox` mode's `symlinkEscape` probe reports `blocked`.
  - Linux, real EVE under Proton: a client on its login screen is listed as `login`; a minimized (iconic) client reports
    `minimized`.
  - Windows: thumbnails come back after sleep and resume, and after a display change.
- **Security and lifecycle**
  - Linux and Windows: with a real password manager (KDE: one that sets `x-kde-passwordManagerHint`; Windows: one that sets
    `ExcludeClipboardContentFromMonitorProcessing`), copy a password: no plugin receives it.
  - Windows, asar integrity, on copies of the installed folder:
    - Flip one hex digit of a file hash in the `app.asar` header (what `test.ps1 -Packaged` `win-asar-integrity` does: the low bit
      of the first digit of the first `"hash":"` value in the header JSON): EVE-Cyno does not start.
    - In a fresh copy, change one letter in a comment of `dist/main.js` inside `app.asar`, header untouched, note whether EVE-Cyno
      starts and record the result in `docs/platform-notes.md` ("Packaged hardening").
  - Linux: log out of the desktop session with EVE-Cyno running: the logout does not wait for it, and the next start is clean.
  - Windows, the product installer (back up `%APPDATA%\eve-cyno-desktop` first, or use a profile without real characters):
    - uninstall with "Also delete my EVE-Cyno data" unchecked, then install again: characters and settings are back;
    - uninstall with it checked: `%APPDATA%\eve-cyno-desktop` is gone, and so are the `eve-cyno-desktop:character:…` entries in
      Credential Manager;
    - an update (the silent install at quit) never shows the box and never deletes data.
  - Linux and Windows: the host UI areas this release changed (hotkeys, toasts on several monitors, thumbnail reset, plugin
    permissions, plugin uninstall, Home with many plugins, thumbnails never covering the main window or a pinned pop-out).
- **Antivirus.** In desktop 0.4.0 Windows Defender removed `app-resources\plugins\dev.evecyno.multiclient\app\hostgroups.js` as
  `Trojan:Script/ObfusScript.A!ml`, a false positive, minutes after the update installed, and the Multi-client pane stayed blank.
  Details: `docs/platform-notes.md`, "Defender false positive in 0.4.0". This step catches the same thing before users do.
  - Windows, Defender real-time protection on as it ships (never turned off, no exclusion): install the release's installer, and
    separately update to it from the previous release; wait 5 minutes after each, then compare the installed plugin folders with the
    build's, file by file, in PowerShell on the Windows build machine (`$b` is the install folder, by default
    `$env:LOCALAPPDATA\Programs\EVE-Cyno`):

    ```
    $a = (Resolve-Path host\release\win-unpacked\resources\app-resources\plugins).Path
    $b = "$env:LOCALAPPDATA\Programs\EVE-Cyno\resources\app-resources\plugins"
    $list = { param($r) Get-ChildItem -Recurse -File $r | ForEach-Object { $_.FullName.Substring($r.Length) + ' ' + (Get-FileHash $_.FullName).Hash } }
    Compare-Object (& $list $a) (& $list $b)
    Get-MpThreatDetection | Where-Object { $_.InitialDetectionTime -gt (Get-Date).AddHours(-2) } | Format-List InitialDetectionTime, ThreatID, Resources
    ```

    `Compare-Object` prints nothing when the folders are equal; a `<=` line is a file the install lacks. Any missing file, or a
    detection that names an EVE-Cyno path, stops the upload: note the file, the ThreatID and the verdict name and report them to the maintainer. Never add an exclusion to
    make the check pass.
  - After the waits, search `eve-cyno.log` for `PLUGIN_FILES_MISSING`. Any line is a finding: name the plugin and the files in the
    release notes of the run.
  - Windows: open the Multi-client page after that install: the settings view shows, not the boot pane ("Multi-client could not start").

### 7. Upload (by hand)

The upload needs the uploader's own Cloudflare login (`npx wrangler login`) or credentials in `.env` (git-ignored, like every
`.env.*`); never in a script, a committed file or a saved command line. Set `EVECYNO_RELEASE_BUCKET` to the downloads bucket's
name, then run the commands `release-assemble.mjs` printed, from the repository root, in their order:

1. the artifacts: `desktop/<version>/EVE-Cyno.AppImage` and `desktop/<version>/EVE-Cyno-<version>-setup.exe`;
2. `desktop/stable/latest.json.minisig`, with `--cache-control=no-cache`;
3. `desktop/stable/latest.json`, last, with `--cache-control=no-cache`.

Why this order: a manifest never names a file that is not there yet, and an app that reads between the last two uploads sees a
manifest and signature that do not match, so it shows nothing and checks again later.

Then verify what is published (it reads, writes nothing, and also requires `Cache-Control: no-cache` on the two manifest files):

```
node scripts/release-verify.mjs --live <version>
```

### 8. After the upload

- Linux and Windows: install the previous release, start it and wait for the update (60 s after start): the notice
  "EVE-Cyno <version> is ready", then quit. Linux: the AppImage keeps its path and menu entry, the next start is the new version,
  and `.EVE-Cyno.AppImage.previous` is gone a minute later. Windows: no admin prompt, the shortcuts stay, "Installed apps" shows
  the new version, characters and settings are still there.
- Linux: a minute after start, the new version logs `UPDATER current` in its log file (it finds itself current).
- Windows, a stock Windows VM never used for development (SmartScreen on): download the installer from its published URL with a
  browser (a browser download is what SmartScreen judges) and run it. Note the warning and the way past it; the user guide must say
  the same.
- The public download page (`web/desktop/index.html` in eve-cyno-web, https://desktop.eve-cyno.dev/) offers a fixed version: set the version,
  the four links, the file name, both sizes and both SHA-256 values from the new `latest.json`, the same values in
  `tests/integration/test_desktop_page.py` (`_RELEASE_COPY` and the page test), then deploy the web repo.
- Announce on Discord with the download links and the two SHA-256 values; the announcement carries the disclaimer: "EVE Online
  and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations."
- Keep the local tag `desktop-v<version>`.
- A bad release is withdrawn by publishing a higher version, never by publishing an older manifest again: an app that saw the newer one
  shows `error: rollback` for an older one and stays where it is.

## The plugin index

The first signed index was published on 2026-11-20; `plugins.eve-cyno.dev` serves it and released versions read it. This section
is how an index is made.

**Where the index is signed.** The index is built, signed and uploaded in `eve-cyno/plugins`: its publishing workflows
(`publish.yml` for new content and revocations, `resign.yml` before `expires`) build the catalog and the head with the tools of
this repository (vendored there: `index-build.mjs --head-from`, `index-verify.mjs`), and their `sign` job runs in the Actions
environment `index` of `eve-cyno/plugins` after the maintainer's approval. The steps below are the reference for those tools, not a
signing path of this repository: since 2026-11-20 `sign.yml` signs with the release key only and `release-sign.sh` refuses purpose
`index`. While `eve-cyno/plugins` or its Actions are unusable, no new head is signed, so no new listing or revocation is published:
the published index stays, and past its `expires` the app turns Install and Update off ("7. Re-sign before `expires`").

What the app reads, all under `https://plugins.eve-cyno.dev/v1/`:

- `index.json`, the **head**: a few hundred bytes (at most 16 KiB), signed by the `index` key (in `eve-cyno/plugins` only) with the
  trusted comment `eve-cyno-index v1 <generated>`. It carries `generated` and `expires` (both `YYYY-MM-DDTHH:MM:SSZ`; `expires` is
  after `generated` and at most 90 days later) and names the catalog by URL, size and SHA-256. `flags` (at most 32 booleans) is
  reserved: the first desktop release acts on none. The app verifies it with the index keys only (a release-key signature fails).
- `catalog/<sha256>.json`, the **catalog** (at most 4 MiB): the listings and the revocations. It is never signed itself: the app
  checks its size and SHA-256 against the verified head before it reads a byte of it. Its `generated` is not later than the head's
  (a built index has the same time in both; a re-signed head names the catalog it signed before).
- `archives/<sha256>.zip`, the **archives** (at most 32 MiB each), each named by its SHA-256.
- `shots/<sha256>.<png|webp>`, the **screenshots** (at most 1 MiB each, the protocol cap), each named by its SHA-256. The app asks for one only when a
  plugin's page opens (and, with update checks off, only after the user presses Load screenshots), checks its size, SHA-256 and header, and keeps it in
  its cache. A catalog version carries 1 to 5; a malformed list drops that version's pictures in the app, never the listing, and the tools refuse it.
- A head and its catalog that the app refuses keep the app on the index it has. A malformed revocation, a duplicate id or a broken
  structure refuses the whole index; a malformed listing is dropped (the rest stays). The tools below refuse both, so a published
  index never relies on the drop.

`release-index/` (git-ignored) holds an index folder while it is made.

### 1. The source

One JSON file (keep it outside this repository or in `release-index/`), with the archives as local files next to it:

```
{
  "plugins": [
    { "id": "dev.example.intel", "type": "plugin", "name": "Intel Board", "author": "Example Author", "firstParty": false,
      "summary": "Intel reports on a map", "description": "Reads chat logs.\nShows reports.", "categories": ["intel"],
      "source": "https://github.com/example/intel",
      "versions": [
        { "version": "1.1.0", "released": "2026-10-20", "changes": "Faster.", "archive": "zips/intel-1.1.0.zip",
          "engines": "^1.0.0", "permissions": { "characters": "selected", "network": ["https://api.example.com"] } } ] },
    { "id": "dev.example.themes", "type": "theme", "name": "Dusk Themes", "author": "Example Author", "summary": "Two dark themes",
      "description": "", "categories": ["themes"], "source": null,
      "versions": [ { "version": "2.0.0", "released": "2026-10-10", "changes": "", "archive": "zips/themes-2.0.0.zip" } ] }
  ],
  "revoked": [ { "id": "dev.example.bad", "versions": "*", "reason": "Sends chat logs to a third party", "date": "2026-10-22" } ],
  "flags": {}
}
```

- `type` is `plugin` or `theme`; ids follow the plugin id rule and are unique across both. `name` and `author` are one line of at
  most 60 characters, `summary` one line of at most 120, `description` at most 4000 and `changes` at most 2000 characters (lines
  split by `\n`). `categories`: at most 4 of `intel`, `industry`, `fleet`, `fitting`, `logistics`, `tools`, `themes`. `source` is an
  `https:` URL (at most 300 characters) or `null`. `firstParty` (default `false`) is for EVE-Cyno's own plugins.
- `versions`: 1 to 50, **newest first**; `released` is `YYYY-MM-DD`; `archive` is the path of the `.zip`, relative to the source
  file. A plugin version also has `engines` (a semver range of the plugin API) and `permissions` (the `permissions` object of its
  `plugin.json`; the app compares the two at install). A theme version has neither.
- A revocation names an id (a plugin, bundled ones included, or an added theme package), `versions` (`"*"` or a list of versions),
  a one-line `reason` of at most 200 characters, and a `date` (`YYYY-MM-DD`). To revoke, add one here and go through steps 2 to 6.

### 2. Build

```
node scripts/index-build.mjs <source.json> release-index/<name> [--lifetime-days <1-90>]
```

- It copies each archive to `archives/<sha256>.zip`, writes the catalog to `catalog/<sha256>.json` and the head to `index.json`:
  `generated` is now, `expires` 60 days later (`--lifetime-days` sets 1 to 90).
- It parses the head and the catalog back with the app's own parser before it keeps anything, and refuses (`REFUSED`, nothing kept)
  a source the app would read otherwise: a listing the app would drop (it names the listing and the field), an unknown type or
  category, versions not newest first, a malformed revocation, a duplicate id, a missing archive, an existing folder.
- It never signs and never uploads. It prints the signing command, the verify command and the upload commands, in their order, each
  path relative to the repository root and quoted for the shell (so the index folder must be on the repository's drive).

### 3. Read the head

`less release-index/<name>/index.json`: `generated` is the time you built it, `expires` the date you meant, `catalog.url` is
`https://plugins.eve-cyno.dev/v1/catalog/` plus the `sha256` beside it, and `sha256` and `size` are the ones `BUILT` printed for
the catalog file; `flags` holds only what you meant. Read the catalog too: the listings and the revocations you meant, and nothing
else. If anything differs, do not sign.

### 4. Sign

The index is signed only in `eve-cyno/plugins` (its `sign` job, environment `index`, after the maintainer's approval), with
the trusted comment `eve-cyno-index v1 <generated of that head>`. This repository has no index signing path since 2026-11-20 (see
"Where the index is signed" above). For the product prefix `index-build.mjs` still prints a `scripts/release-sign.sh ... index ...`
command from the time it had one: `release-sign.sh` refuses it before anything leaves the machine (a usage error that names
`eve-cyno/plugins`), and nothing is signed. (A head dated ahead would make the app refuse every later head as a rollback until that
time, so the signer refuses one more than 5 minutes ahead of its clock.) Nothing in the folder may change after signing.

### 5. Verify before the upload

```
node scripts/index-verify.mjs release-index/<name> --archives
```

It checks, with the app's own code: the signature with the pinned index keys only, the head parser, the trusted comment, that the
head's `generated` is not in the future (more than 5 minutes ahead of this machine's clock; with `--live` also of the server's
`Date` header) and the head has not expired, the catalog's size and SHA-256 against the head, the catalog parser with no listing
dropped, no type ignored and no category removed, no listing the app's admission drops (an id that starts with a Windows device
name; a name or author that reads as the host's, unless the listing is first-party), and each archive's size and SHA-256 (each
archive read once, also when several listings name it, and dropped before the next). With `--archives` it also reads each archive as
the app does (the zip reader) and runs the installer's own staged checks on a plugin archive, unpacked into a temp folder that is
removed at once: `plugin.json` at the root and within the loader's 256 KiB cap, its id, version, name, author, engines and permissions
compared with the listing, and the loader's checks of the folder (`main` a regular file inside it, no link, no hard link); a theme's
`theme.json` (id, version, name, author) is compared with the listing too. A `FAIL` names the listing and the field or check: the app
refuses such an install (`listing_mismatch`, `archive`). One `PASS` or `FAIL` line per check (a `FAIL` names the file); `INDEX VERIFY OK <generated>` (exit 0)
or `INDEX VERIFY FAILED <n>` (exit 1). Upload only after `INDEX VERIFY OK`.

Then compare the folder with the index that is published now (reads only: the live head, its signature and its one catalog):

```
node scripts/index-verify.mjs release-index/<name> --live
```

It fails when the folder's head or catalog `generated` is older than the published one, or equal with another catalog. A stale folder (an
old build, or a re-sign of an old copy) is a rollback for every app that holds the published index: the app refuses the head, keeps
installs and updates off and shows "Plugin list not verified" until a newer head is published. It warns (the exit code stays 0) for each
published revocation the folder lacks: uploading it lifts that revocation, so be sure you meant it. HTTP 404 on the published head is a
first publish (a note). Any other failure to read the published index fails the run: the folder could not be compared.

### 6. Upload (by hand)

With the uploader's own Cloudflare login, `EVECYNO_INDEX_BUCKET` set to the bucket behind `plugins.eve-cyno.dev`, from the
repository root, the commands `index-build.mjs` printed, in their order:

1. the archives `v1/archives/<sha256>.zip` and the catalog `v1/catalog/<sha256>.json`, with
   `--cache-control="public, max-age=31536000, immutable"` (each is named by its content, so it never changes in place);
2. `v1/index.json.minisig`, with `--cache-control=no-cache`;
3. `v1/index.json`, last, with `--cache-control=no-cache`.

A head never names a file that is not there yet (the archives and the catalog go first). The last two uploads cannot be one step, though:
R2 replaces two files, so for the seconds between them the published signature does not match the published head, in whichever order they
go. Run the two commands back to back. An app that checks in that window gets `verify_failed`: it keeps the list and the revocations it
holds and shows "Plugin list not verified", but Install and Update are off, and that block is kept in `state.json` (across a restart) until
a later check verifies a head. It retries once 10 minutes later, then every 4 hours. If the second upload fails, a signature without its
head fails every check the same way: upload the head again at once. The order signature first, head last is the one the printed
commands use; there is no safer one. Then verify what is published, straight away (it reads only, writes nothing but that temp folder, and
also requires `Cache-Control: no-cache` on the head and its signature):

```
node scripts/index-verify.mjs --live --archives
```

### 7. Re-sign before `expires`

Past `expires` (by its own clock) the app keeps showing the cached catalog and keeps applying its revocations, but turns Install and
Update off until a newer head verifies. So once an index is published, re-sign its head before it expires (at least every 60
days). When the listings or revocations change, build a new index instead (steps 1 to 6).

```
node scripts/index-build.mjs --resign release-index/<published> release-index/<new> [--lifetime-days <1-90>]
```

- `release-index/<published>` is the folder of the index that is published now, with its `index.json.minisig`. It verifies that head
  with the pinned index keys first (it refuses a folder whose head does not verify), then the one catalog file that head names (its
  size and SHA-256; no other file under `catalog/` is read) and each archive the catalog names.
- `release-index/<new>` gets the same catalog and archives and a new head: `generated` now, `expires` 60 days later, the same
  catalog URL, size and SHA-256, the same flags.
- Then steps 3 to 5 as above (the `--live` comparison there is the check that the folder is not older than the published index: re-signing
  a stale copy is a rollback), and upload **only** `v1/index.json.minisig`, then `v1/index.json` (both `--cache-control=no-cache`; the
  command prints those two, back to back, with the same window as in step 6): the catalog and the archives are published already and do
  not change. An app that holds the catalog downloads nothing more than the head and its signature.
- `--test-key` (selftests only) verifies the folder's head with the committed TEST index key instead. The new folder then holds
  `TEST-KEY-ONLY.txt`, the printed sign and verify commands carry `--test-key`, and `release-sign.sh` refuses to have that folder's
  head signed with the product keys (since 2026-11-20 it refuses every index head).

### 8. Another prefix, another key, a head for a built catalog

For the test location of `eve-cyno/plugins` (`https://plugins.eve-cyno.dev/test/v1/`, signed with a throwaway key made in the run),
for a private source's operator, and for the publishing workflows. The app itself reads only `https://plugins.eve-cyno.dev/v1/` with
the pinned index keys.

- `--prefix <URL>` (`index-build.mjs` and `index-verify.mjs`, any form): every URL of the index is under that folder instead. It is a
  canonical folder URL (ending in `/`; no user, query or fragment) over `https`, or over `http` on `127.0.0.1` only (a local test
  server). The upload keys follow its path (`test/v1/...`); `index-verify.mjs --live --prefix <URL>` reads from it. For another
  prefix `index-build.mjs` prints the trusted comment to sign with instead of a `release-sign.sh` command (which signs no index
  head for any prefix since 2026-11-20).
- `--key <pub file>` (once or twice: a primary and a standby): the index is for those minisign public keys. `index-verify.mjs`
  verifies with them only (never the pinned keys, never with `--test-key`); `index-build.mjs --resign` verifies the signed head with
  them. A release key, the same key twice or more than two keys is a usage error. A folder `index-build.mjs` writes with `--key`, and
  one `index-verify.mjs` verifies with `--key`, gets `CUSTOM-KEY-ONLY.txt` first; `release-sign.sh` refuses to have a head in such a
  folder signed, with or without `--test-key` (since 2026-11-20 it refuses every index head).
- `index-build.mjs --head-from <unsigned folder> [--lifetime-days <1-90>] [--prefix <URL>] [--key <pub file>]` writes `index.json` in
  place, for the one catalog file the folder holds (`catalog/<sha256>.json`, built elsewhere: the publishing workflows' catalog
  builder): `generated` now, `expires` 60 days later, that catalog's URL, size and SHA-256, no flags. Nothing else in the folder
  changes, and `archives/` is not read. It refuses (nothing written) a folder that holds a signature (`*.minisig`) or a head
  already, no catalog file or more than one, a catalog whose SHA-256 does not match its name, a catalog the app refuses, one with a
  listing the app would drop, ignore or change, or that its admission drops (as `index-verify.mjs` step 5 above), and a catalog
  `generated` after now.

## Key compromise and rotation

Every rotation goes through an app release: the keys an installed version trusts are the ones pinned in it (`PRODUCT_KEYS` in
`host/src/trustkeys.ts`, with the `.pub` files in `host/src/keys/`). App releases are always signed with a release key; index keys
sign only the marketplace index.

The maintainer's procedures for a lost or exposed secret key are kept outside this repository. A release that changes the keys is
made as usual ("Every release"), with the two rules below.

**Who verifies what.** A signature must verify against the keys the installed versions pin. The workflow checks it against
`host/src/keys/<purpose>.pub` of the ref it runs on, and `release-sign.sh` against the keys its own checkout pins. So in a rotation,
`<purpose>.pub` of that ref and the keys of that checkout must hold the key that signs.

**The key change** is a commit of its own, made before the release it goes out with (`release-build.sh` builds only a clean tree and
raises the version itself): the `.pub` files in `host/src/keys/` (copied from the maintainer's key store, already
changed), `PRODUCT_KEYS`, `PRODUCT_KEY_IDS` in `selftest-minisign.ts`, the key ids and fingerprints of "The signing keys" here and
on the maintainer's paper copy, and, for release keys, the keys listed in `docs/user-guide.md` ("Check a download"). `./test.sh --unit` holds them
together (the fingerprints here excepted: check them with the command under "The signing keys").
