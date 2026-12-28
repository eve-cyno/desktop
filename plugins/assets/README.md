# Assets

A local copy of everything your characters own, read through ESI: a flat list, a tree by place, and search. A built-in plugin of the EVE-Cyno desktop app (plugin id `dev.evecyno.assets`).

## Status

- Bundled as a built-in plugin in every release: the host's `dist:*` scripts run `node plugins/assets/scripts/build.mjs --release` (the last plugin build, just before electron-builder) and electron-builder ships `plugins/assets/dist/dev.evecyno.assets/` to `app-resources/plugins/dev.evecyno.assets/` (the runtime only: plugin.json, main.html, style.css, the compiled src; no tests, fakes or design boards). The id's presence in that folder is what makes it built-in, so it gets `db`, the `assets.owned` service and the `sde.*` packs.
- The first-run sign-in of the app now also asks for Assets' 6 ESI scopes, so a new character needs no re-authorisation for it.
- Corporation data is optional and per character: see Corporation data below.
- The pages exist: list, tree, search, filters, the scope menu, worth and prices, the business tables (orders, jobs, wallet, contracts), export and the data dialog.
- The `assets.owned` service (`status`, `owned`, `worth`; totals only, no item, location or name ever) is served from `src/service/owned.ts`, registered first in `startPage`. A caller is answered only when the host attests it as built in or first party, and its plugin id is on the allowlist `ALLOWED_CONSUMERS` (`src/service/accept.ts`), which holds only `dev.evecyno.industry`. A sideloaded copy with the same id is refused. Every service runs the same check order (attestation, accept rule, sharing setting, store, params, reads, size guard), kept in `src/service/common.ts`.
- The `assets.stock` service 1.1.0 (`stockAt`, `places`) is served from `src/service/stock.ts`, registered beside `assets.owned` with the same accept rule. `stockAt` answers quantities per type, place, owner and a coarse flag class (`hangar`, `container`, `ship`, `deliveries`; `src/logic/flagclass.ts`); `places` lists the places that hold counted stock, named as on the Assets pages. Since 1.1.0 `stockAt` also answers `asOfByOwner`, the snapshot time of each counted owner (or null) beside the oldest one, `asOf`; the `assets.industry` service 1.1.0 adds `installerId` to a corporation job row whose installer is a counted character. No item id, ESI flag or item name is ever answered, fitted modules never count, and only character holdings count so far. Its sharing setting is `shareStock` (only the boolean true turns it on; an absent value is off). An answer that would exceed the size guard is refused, never cut.

## Privacy

The plugin has no `network` permission. Holdings are kept in the plugin's own database inside the app (quota 1 GB) and nothing leaves the machine. It reads ESI through the host's broker, the SDE packs `sde.types` and `sde.universe` through the host's data port, and writes files only through the host's save dialog (`files`). First run shows the first-run screens (what it reads, Start) before any sync begins.

## Sync engine rules

One timer per character and endpoint, set from the ESI cache ages, plus a jitter of 0 to 60 s. Assets sync one character at a time, with at most 3 asset pages and 4 calls in flight in total. Every run reads all pages. A snapshot is swapped in one transaction, and only when all pages are consistent (the freshly read pages share one page count and one Last-Modified, and pages answered from the cache stay within one Expires generation); a partial sync never replaces stored rows. When the ETags of all pages equal the stored ones, the data is marked up to date without a swap. Failures back off. A failed call leaves its code and a short text (ids, URLs and paths removed) in the job's row; the sync window shows them with Try again, the first-sync screen shows `Assets: error.` and the reason in plain words (the code and stored text only in the tooltip) with a Try again button in place of `Assets: waiting`, and a missing price list is said in plain words too. The host also logs each refused call (method, plugin, code, scrubbed text; one line a minute per method and code). Structure lookups that ESI refuses (403) are cached negatively for 6 h and run at most 5 a minute. At start, due jobs that have a finished snapshot are spread over the first minute; a job that never synced (no snapshot yet, for example a first sync cut short by a restart) is not spread and starts on the first tick. After sleep or a long gap the engine resumes by wall clock. A character that disappears from the host's list is hidden at once, and its rows are deleted only after a second check at least 10 minutes later (removal guard).

## Corporation data

Assets can also keep a local copy of what your corporations own: their assets (by office and hangar division), market orders, industry jobs and wallet balances. It is optional and off until you turn it on.

**What it reads.** Six more ESI scopes, all read-only: the character's corporation roles, and the corporation's assets, divisions, orders, industry jobs and wallets. The manifest lists them as optional. The host asks for them per character, not for every character.

**Turning it on.** Allow in the permission prompt (or in Settings > Privacy) signs nothing in: it only grants the plugin the right to ask. To read a corporation, turn on corporation data for one of its characters in Settings > Characters. Only that character is re-authorised. Characters on All read-only scopes or Everything already have the scopes. Until a character is turned on, Assets makes no corporation call for it and the host answers `not_permitted` with no ESI request.

**If the grant is declined.** Only the public character read runs (the character's corporation, from the public page). It gives the Corporations list in the scope menu the names of your corporations, shown as off with the action Allow corporation data. No corporation row is read or stored.

**One reader per corporation.** A corporation is read by one of your turned-on characters at a time, its reader. The first reader is the first turned-on character, in the host's list order, whose roles allow a read. Director reads every kind; Accountant reads wallets; Factory Manager reads jobs. A character that holds no role for a kind makes no call for it (the kind shows as needing a Director). When the reader loses the role or the scope, or ESI answers 403, the next character that holds the role takes over, and the Sync details name both. A new reader replaces all of the corporation's rows, so its value history starts again. Corporation rows are owned by the reader's character id, like any other owned row; they are never mixed into the answers of `assets.owned` or the personal views.

**Where it shows.** `Corp: <name>` in the scope menu and as an owner in Orders, Jobs, Wallet and Sync details; the corporation's offices in the tree by place; Worth of Personal, Corporation or Both (default Both).

**Removing it.** Revoking Characters in Settings > Privacy wipes the owned tables, so the corporation rows go with the personal ones; local rows (views, saved filters, stockpiles) stay. Removing the reader's character from the vault deletes that corporation's rows after the removal guard. Clear its data (in the scope menu, after a confirmation) deletes the rows of that one corporation only; the reader reads it again at its next roles run unless you turn corporation data off.

**Privacy.** The same rules as for personal data: nothing leaves the machine, and no log line names a corporation, a character, an id or an amount (checked with a corporation sync by `m3-exit.mjs`).

## Layout of `src/`

| Folder | Holds |
|---|---|
| `sync/` | engine, runners, the paged assets run, names, structures and prices runs, characters guard, the ESI wrapper, the sync report |
| `store/` | schema v1 and migrations, queries, the store adapter |
| `logic/` | pure decisions: pages, back-off, scheduler, tree, search, places, prices, format, status line |
| `worker/` | the module Worker that holds the column set: filter, sort, search, tree, totals |
| `view/` | DOM builders for the page (grid, tree, status, first run, details, keys) |
| `pages/` | page wiring: main, list loader and feed, copy, the sync report page |
| `strings.ts` | every user-visible string |

`host.ts` and `ports.ts` are the thin ports to the host's `eveCyno` global. `static/` holds `main.html` and `style.css`, derived from the design boards by `scripts/port-css.mjs` (`--check` exits 1 on drift).

## Build and test

Run from the repo root. Run anything that can grow without bound under a memory cap.

    node plugins/assets/scripts/build.mjs
    node plugins/assets/scripts/test.mjs            # fast suite
    node plugins/assets/scripts/test.mjs --large    # *.large.test.ts, one at a time
    node plugins/assets/scripts/archive.mjs         # marketplace zip of dist/dev.evecyno.assets/

The installable folder is `plugins/assets/dist/dev.evecyno.assets/`. `npm test` in the plugin folder builds and runs the fast suite. `./test.sh` runs the build, the fast suite and two harness fixtures as `plugin-assets*`. Never run the full `./test.sh` for a small change. `test/real-broker.test.ts` replays a first sync through the real cynod test sidecar: build it first with `go -C cynod build -tags testhooks -o bin/test/cynod ./cmd/cynod`, or run `./test.sh --only plugin-assets`, which does.

Fakes (`test/fakes/`): a store fake that is an adapter over the real engine of `packages/store-core` (same guard, caps and cursor), an ESI broker fake (pages, ETag, Expires, errors, lookups), and a data fake (packs). There are also fakes for characters, clock, settings, host and DOM.

## Acceptance scripts

    systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 1800 node plugins/assets/scripts/m1-exit.mjs

`m1-exit.mjs`, `m2-exit.mjs` and `m3-exit.mjs` (`npm run exit:m1`, `exit:m2` and `exit:m3` in the plugin folder) share one runner (`scripts/exit-run.mjs`). Each builds once, runs its test files with `node --test` (the large ones with `--test-concurrency=1`) and prints one line per criterion. `PASS`: all its test files passed. `FAIL`: a test failed; the script exits non-zero. `NOT BUILT`: a test file of the criterion is missing from `build/test`. Test output of a failing file goes to stderr. The second covers history, contracts, order states, stockpiles and the business views; the third covers corporation data. Both use the store fake and the ESI fakes.

The tests cannot make these checks; do them by hand:

- `location.reload()` after Restore and after Delete everything works in a real plugin page.
- Delete everything on a database near its quota.
- The host proof `selftest-storedelete` (the per-owner delete tests here only cover the fakes).
- The corporation rows in a real host with the fake ESI, and the Allow and Turn on prompts.

## Harness

`scripts/harness.mjs` boots the built page in headless Electron against the fakes. Fixtures: `first-run`, `no-characters`, `list`, `large`. Screenshots go to `--screens <dir>`.

    systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 300 host/node_modules/electron/dist/electron --ozone-platform=headless plugins/assets/scripts/harness.mjs --fixture list

`--fixture large --measure` writes 1 000 000 synthetic rows and checks the gates (it takes minutes; use `MemoryMax=4G`). It is manual and not part of `test.sh`:

    systemd-run --user --scope -q -p MemoryMax=4G -p MemorySwapMax=0 timeout 300 host/node_modules/electron/dist/electron --ozone-platform=headless plugins/assets/scripts/harness.mjs --fixture large --measure

Measured once on a development machine: 43 B per row in the column set (gate 48), 38 row elements in the DOM (gate 80), +0.2 MB page heap at 1,000,000 rows (gate 16 MB), sort 273 ms, search 229 ms (includes the 150 ms debounce), a window jump 5 to 10 ms.

The `assets.owned` large test times an `owned` call with 1 000 type ids over 1 000 000 asset rows (target 1 s, not gated):

    systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 1200 node --test --test-concurrency=1 plugins/assets/build/test/l6-owned.large.test.js

Measured once on a development machine: 221.7 ms for the call, after seeding the rows in 2.1 s.

## Sync report

The plugin records a local run summary in its own `ui_state` table. It holds numbers only: pages per run, rows, first-sync time, the Hangar vs ShipHangar histogram, Last-Modified and ETag consistency, and probes. No item names, no character names, no ids; characters appear as c1, c2.

To get it out, run the command "Assets: save sync report" (id `sync-report`) from the host's command palette (Ctrl+K). The status line then says "Sync report ready. Press any key or click here to save it." The next key press (not only Tab, Shift, Ctrl, Alt or Meta) or click in the plugin page, within 60 seconds, opens the host's save dialog (`files.saveText` needs a user gesture). The file is plain text (`assets-sync-report-<UTC date>.txt`).

## Running it from a source checkout

A release package carries the plugin as a built-in; a source checkout does not, and `permissions.database` is given to built-in plugins only (a plugin from the Developer folder is not built-in). So the plugin has to be copied into the test host's `host/plugins/` folder, where the host counts it as built-in. Steps on Linux (host dependencies installed):

1. Close the installed EVE-Cyno app (the sign-in callback port 47811 is shared).
2. Build and copy the plugin into the test host:
   `npm --prefix host ci && go -C cynod build -tags testhooks -o bin/test/cynod ./cmd/cynod && node plugins/assets/scripts/build.mjs && mkdir -p host/plugins && rm -rf host/plugins/dev.evecyno.assets && cp -r plugins/assets/dist/dev.evecyno.assets host/plugins/`
   (Copy, do not symlink: the loader refuses a symlinked plugin folder. `host/plugins/` is not git-ignored: never commit it.)
3. Start the real window: `npm --prefix host start`. It builds the test host and uses its own empty profile (`~/.config/eve-cyno-desktop-test`, own keychain entry), so your normal app data is not touched.
4. The first start shows the Assets permission dialog. Scroll the list to its end (mouse wheel or End key) and click Allow (not "selected characters only").
5. Add your characters (top left "Add characters", or Settings > Characters): sign in each one in the browser with the real EVE sign-in. If the plugin later says a scope is missing, remove that character and add it again (the plugin asks for six ESI scopes; the first sign-in may not ask for them all).
6. Open Assets (home tile or rail icon). On the welcome screen (Start is focused) press Start.
7. Wait for the first sync to finish (a progress screen, then the list with "N items"). A large account takes many minutes: three asset pages at a time, structure lookups at five a minute.

When you are done, clean up with `rm -rf host/plugins/dev.evecyno.assets`.

Windows (not run, same idea): `go -C cynod build -tags testhooks -o bin/test/cynod.exe ./cmd/cynod`, `xcopy /E /I plugins\assets\dist\dev.evecyno.assets host\plugins\dev.evecyno.assets`, `npm --prefix host start`; the profile is `%APPDATA%\eve-cyno-desktop-test`, and the `--ozone-platform=x11` flag in the `start` script is Linux-only (its effect on Windows is not checked).

Observed in the real host: `navigator.clipboard.writeText` is refused (the plugin session refuses all permission requests), so Ctrl+C and Copy announce "Could not copy"; `files.saveText` without a user gesture is refused with `not_permitted`, which is why the report saves on the next key press or click.

## Stockpiles: units in industry jobs

The stockpile count "Items in industry jobs" (`jobQtyQuery`, `src/store/queries-stockpile.ts`) counts, for each running manufacturing job, runs times the units one run of its blueprint makes. The quantity comes from the `sde.types` data pack: its optional `manufacturing` key (columns `blueprint`, `product`, `quantity`; built from the SDE `industryActivityProducts` by `host/scripts/build-types-pack.mjs`) is read through `TypesPack.manufacturingOf` and `manufacturingFor`. A job whose blueprint is not in the pack (ESI sent no blueprint type, the pack is from before the key, the pack failed to load, or the blueprint has several products and the pack keeps the lowest product id: the quantity applies only to a job of that pack product) counts runs times 1, so it can be under-counted and is never over-counted.

## Known limits

- The broker's 304 keeps the old X-Pages (`esi/client.go` `entry.revalidated` in the data repository). A run whose pages all came from cache probes past a full last page.
- Open questions about ESI paging behaviour, and the sync report fields that answer each, are in the comment block at the top of `src/logic/pages.ts`.
- Clipboard: the plugin session refuses every permission, so Ctrl+C announces a failure. A host-side copy path is needed.
- `<time>` elements and the tooltip with both time bases exist only in the status line.

## Measurements

- 100 000-row filter timings: name contains 10 ms; quantity + place + yes/no 6 ms; pattern + any-of 49 ms.
- 100 000-row business-filter timing (`business-filter.large.test.ts`): contains + date entry 50 ms, 8,640 rows pass.
- CSV export peak RSS (`i13-export.test.ts`): 196 MiB for 100 000 rows (15 chunks).
- History query (`l20-history.large.test.ts`; 30 owners x 365 days, store fake, windowed SQL thinned to one point per holder and UTC day for 1 year and All; query + bucketize; target 200 ms, gate 1 s): hourlyDays 365 (262 800 rows stored): 7 days 30 ms, 30 days 135 ms, 90 days 582 ms, 1 year 366 ms, All 364 ms. hourlyDays 90 (73 050 rows): 7 days 22 ms, 30 days 110 ms, 90 days 528 ms, 1 year 134 ms, All 131 ms. The 90-day range (hourly, 64 800 rows) misses the 200 ms target and passes the 1 s gate.
