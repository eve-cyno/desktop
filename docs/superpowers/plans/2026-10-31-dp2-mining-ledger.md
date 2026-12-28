# Mining Ledger Implementation Plan

This is the implementation plan for the Mining Ledger plugin. It is a record of how the feature was built; where it differs from the code, the code is right.

**Goal:** Ship `plugins/miningledger/` (id `dev.evecyno.miningledger`), a bundled plugin that turns the host's typed `mining` events into a live session view with ISK/h over mining time and over the session clock.

**Architecture:** A pure reducer (`ledger.ts`) turns events into a `Session`; `prices.ts` brokers two price bases through `eveCyno.dataapi`; `summary.ts` joins session, prices, ore table and names into one view model that `view.ts` renders and `csv.ts` exports. `main.ts` is the only file that touches `eveCyno`. Persistence of totals is the host's `replay: 'session'`; `storage` holds only settings, names, price cache and `baselineT`.

**Tech Stack:** TypeScript (host's `tsc`), `node:test` on the build output, plain DOM, no runtime dependency. Imports of `@eve-cyno/plugin-api` are type-only (`test/nohost.test.ts` enforces it).

**Spec:** `docs/superpowers/specs/2026-10-31-dp2-mining-ledger-design.md` (the source of truth). Template plugins: `plugins/multiclient/`, `plugins/map/`. Board (UI source): `plugin-miningledger.html`, snapshots in `plugins/miningledger/design/` (Task 8 waits for the updated board).

## Working rules

- Every test, build or stress command runs in its own memory-capped scope. Template, with `<s>` the timeout in seconds:
  `systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout <s> <cmd>`
  Commands below are written out in full; a run killed by the cap is a finding to look into, not noise to retry.
- The gate while working is `./test.sh --changed` (also wrapped; see Task 1 step 7). GUI runs (`--test=...`, `npm run test:*` that opens Electron) take over the desktop, so they are run by hand.
- Plugin test run pattern (after a build): `systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 120 node --test plugins/miningledger/build/test/<name>.test.js`. Build: `systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 300 node plugins/miningledger/scripts/build.mjs`. Called `BUILD` and `TEST <name>` below.
- All times inside `src/` are milliseconds since epoch (`GameEvent.t` is already ms). The tracker fixture is in seconds; tests convert.

## Global Constraints

- Manifest: `engines: { "eve-cyno-api": "^1.4" }`; permissions exactly `gameEvents: ["mining"]`, `files: true`, `storage` (quota 1 MB), `network: ["https://data.eve-cyno.dev"]`, `characters: "all"`. No `esi`, no `logs`, no services.
- Plugin id `dev.evecyno.miningledger`, name `Mining Ledger` (host name guard: no "eve-cyno" in the name, no `author`). Own `plugin.json`, own archive script, layout as `plugins/multiclient/`. Imports only `@eve-cyno/plugin-api` (types). No vendoring of `packages/gamelog-state`: the ledger does not reuse the tracker.
- Constants (starting values, named exports of `ledger.ts`): `STAGGER_MS = 10_000`, `P0_MS = 180_000`, bridge `= max(2.5 x P, 90_000)` (`450_000` before `P` is known), tail `= 1.25 x P`, `PERIOD_WINDOW = 12` gaps, gaps over `600_000` not stored, `CLOCK_FREEZE_MS = 900_000`, `MIN_RATE_MS = 60_000`, `TargetLost` ends mining only if the character yielded within `10_000` ms.
- Prices: one `get_average_prices` call (up to 200 type ids) plus one `get_market_price` call per type id (`hub: jita`, field `best_sell_isk`) at session start; later new ores get one batched call for new ids only; a failed call is retried once a minute, at most 5 times, then waits for **Refresh prices**. One price per type id for the whole session. Label always says "fetched", never "live"; amber over 2 hours. Default toggle `Average`.
- Residue is never added to units or ISK; crit lines add units and never open or extend a cycle group; unknown ore: units counted, m3 and ISK dash, note "N ore types are not priced".
- Readiness: a rate shows only when its clock is at least 60 s, else a dash. No prices: ISK and both ISK/h show a dash; ore and m3 stay.
- English log wording only; the view shows the language state (spec section 8). Export: `files.saveText`, `suggestedName: 'mining-ledger-<local date>.csv'`, `extensions: ['csv']`, `\n`, RFC 4180, columns `session_start,character,ore,units,crit_hits,crit_units,m3,price_isk,value_isk,price_basis,price_as_of`.
- Accessibility: row toggles are `button`s with `aria-expanded`; price line and empty states `role="status"`; state words, not colour alone.

## Failure modes to test

Failure modes the spec implies but a straight reading of its tests misses, most likely first. Each has a test in the task named.

1. Out-of-order and skewed time: an event with `t` earlier than the character's last yield, `now` (machine clock) earlier than `lastEventT`, equal-second events. Expect: no negative interval, no NaN, no throw (Task 4).
2. A character that only logged crit or residue lines (no plain yield): expect a row with units from the crit, zero mining time, dashes for rates, no interval (Task 3, 4).
3. Some ores priced, some not, or a price of 0: expect priced ores summed, a visible "N ore types are not priced" note, no `Infinity` or `NaN` rate when mining time is 0 (Task 5, 6).
4. CSV formula injection and quoting: a character name from the vault or typed by the user that starts with `=`, `+`, `-`, `@`, tab or CR, or holds `,`, `"`, newline (Task 6).
5. Markup injection and corrupt storage: a name or an ore string with `<img onerror=...>` must render as text; `storage` holding junk, a wrong type, or over 200 names must be ignored or capped, never throw (Task 7, 8).

---

## File structure

```
plugins/miningledger/
  plugin.json package.json tsconfig.json README.md
  scripts/{build,archive,zip,gen-ores}.mjs
  src/ledger.ts          pure reducer (events -> Session, clocks, intervals)
  src/ores.generated.ts  generated table; src/ores.ts  lookup helpers
  src/prices.ts          dataapi calls, retry, cache, labels
  src/summary.ts         Session + prices + ores + names -> ViewModel (added to the spec layout: shared by view and csv)
  src/csv.ts             ViewModel -> CSV text
  src/main.ts            wiring (only file using the eveCyno global; src/host.ts holds the accessor as in multiclient)
  src/view.ts            ViewModel -> DOM (markup from the board)
  static/main.html static/style.css
  design/plugin-miningledger-html-<date>.html   board snapshot (Task 8)
  test/*.test.ts  test/fixtures.ts  test/nohost.ts  test/nohost.test.ts
```

---

### Task 1: Plugin skeleton, manifest, build/archive, registration

**Files:**
- Create: `plugins/miningledger/{plugin.json,package.json,tsconfig.json}`, `plugins/miningledger/scripts/{build,archive,zip}.mjs` (copy from `plugins/map/scripts/`, change the plugin folder name; no vendor step), `plugins/miningledger/src/host.ts` (copy of multiclient's accessor), `plugins/miningledger/src/main.ts` (stub: empty module), `plugins/miningledger/static/main.html` (stub page loading `main.js`), `plugins/miningledger/test/{nohost.ts,nohost.test.ts,manifest.test.ts}`, `host/src/selftest-miningledger-manifest.ts`
- Modify (registration, exact files): `host/electron-builder.config.cjs` (extraResources entry from `../plugins/miningledger/dist/dev.evecyno.miningledger/` to `app-resources/plugins/dev.evecyno.miningledger/`, same filter as the map entry); `host/package.json` (the four `dist:*` scripts: add `node ../plugins/miningledger/scripts/build.mjs --release &&` before `electron-builder`; `test:selftests`: add `node dist/selftest-miningledger-manifest.js`); `host/src/selftest-packaging.ts` (a `PK-builtin-miningledger` block beside `PK-builtin-map`, and the `SV-plugin-version` fixture lists `plugins/miningledger`); `scripts/set-version.mjs` (`bump('miningledger', .../plugins/miningledger/plugin.json)`, header comment); `scripts/select-steps.mjs` (`SELFTESTS` gets `miningledger-manifest`; `ALL_STEPS` gets `plugin-miningledger-build`, `plugin-miningledger`; a `RULES` entry `miningledger` with `paths: [/^plugins\/miningledger\//]`, steps `[...COMMON, ...TOOLCHAIN, 'plugin-miningledger-build', 'plugin-miningledger', 'selftest-miningledger*']`); `scripts/selftest-select-steps.mjs` (a `miningledger only` check like the multiclient one); `test.sh` (after the `plugin-map` pair near line 285: `plugin-miningledger-build` / `plugin-miningledger` with `run_long`/`run`; the selftest list near line 268; the `app-resources/plugins` listing check near lines 695-696 gains `dev.evecyno.miningledger`, sorted order `aichat map miningledger multiclient`); `test.ps1` (selftest list near line 245; plugin pair near line 257).
- Test: `plugins/miningledger/test/manifest.test.ts`, `test/nohost.test.ts`

**Interfaces:**
- Produces: a building plugin whose `dist/dev.evecyno.miningledger/` holds `plugin.json`, `main.html`, compiled `main.js`; `BUILD` and `TEST <name>` commands from the header; `host/src/selftest-miningledger-manifest.ts` exports nothing (a selftest script like `selftest-map-manifest.ts`: parses `plugins/miningledger/plugin.json` with the host's `parseManifest`, prints `PASS`/`FAIL` lines the way its neighbours do).

- [ ] **Step 1: Write failing tests.** `manifest.test.ts` (model: multiclient's): asserts `m.id === 'dev.evecyno.miningledger'`, `m.engines['eve-cyno-api'] === '^1.4'`, `Object.keys(m.permissions).sort()` equals `['characters','files','gameEvents','network','storage']`, `gameEvents` deep-equals `['mining']`, `characters === 'all'`, `network` deep-equals `['https://data.eve-cyno.dev']`, `esi`/`logs`/`services` undefined, name passes `!/eve.?cyno/i`, no `author`. `nohost.test.ts` and `nohost.ts`: copy multiclient's.
- [ ] **Step 2: Run `BUILD`; expect failure** (no plugin.json yet).
- [ ] **Step 3: Create the plugin files.** `plugin.json`: `main: "main.html"`, `activationEvents: ["onStartup"]`, an icon from the set the host accepts (check `plugins/map/plugin.json`), `contributes` with no settings in v1. Storage quota: read how `permissions.storage` is spelled in the manifest parser (`host/src/manifest.ts`) and set 1 MB with that spelling.
- [ ] **Step 4: Write `selftest-miningledger-manifest.ts`** modelled on `selftest-map-manifest.ts` (checks: the host parses the manifest, `characters` is `all`, `network` holds the data host, no `esi`).
- [ ] **Step 5: Do the registration edits** listed under Modify.
- [ ] **Step 6: `BUILD`, then `TEST manifest`, `TEST nohost`. Expected: PASS.** Then build the host selftests and run the two new ones: `systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 300 npm --prefix host run build:test` then `... timeout 120 node host/dist/selftest-miningledger-manifest.js`, `... node host/dist/selftest-packaging.js`, `... node scripts/selftest-select-steps.mjs`. Expected: all PASS.
- [ ] **Step 7: Gate:** `systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 600 ./test.sh --changed`. Expected: the selected steps pass or skip with a stated reason; no GUI step runs.
- [ ] **Step 8: Commit** `feat(miningledger): plugin skeleton, manifest, build and bundled registration`.

---

### Task 2: Ore table generator, generated file, lookup

**Files:**
- Create: `plugins/miningledger/scripts/gen-ores.mjs`, `plugins/miningledger/src/ores.generated.ts`, `plugins/miningledger/src/ores.ts`, `plugins/miningledger/test/ores.test.ts`

**Interfaces:**
- Produces (`ores.generated.ts`): `export const ORES: readonly { name: string; typeId: number; volume: number; group: 'ore' | 'ice' | 'gas' }[]`. Produces (`ores.ts`): `export function oreInfo(name: string): { typeId: number; volume: number; group: 'ore' | 'ice' | 'gas' } | null` (exact, case-sensitive match on the log's ore name; trims nothing).

- [ ] **Step 1: Write the failing test** `ores.test.ts`: every row has `volume > 0` and an integer `typeId > 0`; names unique; `oreInfo('Veldspar')` is non-null with `group === 'ore'`; `oreInfo('Dense Veldspar')`, `oreInfo('Concentrated Veldspar')`, `oreInfo('Blue Ice IV-Grade')` hold (name verified against the capture in `docs/platform-notes.md` line ~1615: ice name may carry a grade suffix, use the exact spelling the log shows); `oreInfo('Nonesuch') === null`; table has at least 60 rows.
- [ ] **Step 2: BUILD, `TEST ores`; expect FAIL** (module missing).
- [ ] **Step 3: Source choice.** The repo has only the `sde.universe` pack (no type volumes), so the source is Fuzzwork's `invTypes` dump. Implement `gen-ores.mjs --in <invTypes.csv|json>` (reads a local file; a `--fetch` flag downloads it, and is the only network use) selecting categories asteroids and ice (and gas groups) plus all grade variants, writing `ores.generated.ts` sorted by `typeId` with a header comment naming the source and date. Run it once under the memory cap (`timeout 120 node plugins/miningledger/scripts/gen-ores.mjs --fetch`) and commit the output. If the download is impossible, stop (do not hand-type volumes).
- [ ] **Step 4: Implement `oreInfo`** over a `Map` built once from `ORES`.
- [ ] **Step 5: BUILD, `TEST ores`; expect PASS.**
- [ ] **Step 6: Commit** `feat(miningledger): generated ore volume table`.

---

### Task 3: `ledger.ts` part A: events, yields, crit, residue, units, m3

**Files:**
- Create: `plugins/miningledger/src/ledger.ts`, `plugins/miningledger/test/fixtures.ts`, `plugins/miningledger/test/ledger-basic.test.ts`

**Interfaces:**
- Produces:
  - `export type LedgerEvent = { key: string; t: number; kind: 'MiningYield' | 'MiningResidue' | 'MiningStop'; amount?: number; ore?: string; crit?: boolean; stop?: 'HoldFull' | 'AsteroidDepleted' | 'TargetLost'; characterId?: number }` (structurally a subset of `GameEvent`; other kinds are filtered by `main.ts`).
  - `export interface OreTally { units: number; critUnits: number; critHits: number }`
  - `export interface CharacterLedger { key: string; characterId?: number; ores: Map<string, OreTally>; residueUnits: number; lastYieldT: number | null; intervals: Array<[number, number]>; state: 'mining' | 'stopped' | 'idle'; stopReason?: string }` (internal group/period fields are added in Task 4 behind the same type)
  - `export interface Session { baselineT: number | null; firstYieldT: number | null; lastEventT: number | null; characters: Map<string, CharacterLedger> }`
  - `export function createSession(): Session`
  - `export function applyEvent(s: Session, e: LedgerEvent): void` (mutates; events before `baselineT` are ignored)
  - `export function unitsOf(c: CharacterLedger, ore?: string): number` (plain + crit units, residue excluded)
- Consumes: `fixtures.ts` helpers you write here: `y(key, tSec, ore?, units?)`, `crit(...)`, `residue(...)`, `stop(...)` returning `LedgerEvent`s (t in seconds in the helper signature, ms in the object).

- [ ] **Step 1: Replay-semantics spike (code read, no GUI).** Read `host/src/gamelog.ts` and `cynod/internal/gamelog/` for how `replay: 'session'` orders events across characters (per character in file order, or merged by `t`?) and how live events held during replay are released. Write the result as a 5-line comment at the top of `ledger.ts`. If the order across characters is not by `t`, the reducer must not assume it (Task 4 tests cover interleaving). The live confirmation is part of Task 9 and needs a GUI run.
- [ ] **Step 2: Write failing tests** in `ledger-basic.test.ts`:
  - a plain yield of 63 Veldspar: `unitsOf === 63`, `firstYieldT` equals its `t`, `lastEventT` set.
  - a crit line of 21 on the same ore adds 21 units, `critHits === 1`, `critUnits === 21`, and does not change `lastYieldT`.
  - a residue line (no `ore`) adds to `residueUnits` and never to `unitsOf`.
  - `MiningStop` with `HoldFull` sets `state === 'stopped'`, `stopReason === 'HoldFull'`.
  - two keys make two `CharacterLedger`s; `firstYieldT` is the earliest yield of any key.
  - failure mode 2: a key with only a crit line and a residue line has `unitsOf === critUnits`, `firstYieldT` stays `null` for that key's session unless another key yielded, `lastYieldT === null`, `intervals` empty, no throw.
  - an event with `t < baselineT` is ignored.
  - an unknown ore string is tallied under its name (no throw); `amount` undefined or negative is ignored.
- [ ] **Step 3: BUILD, `TEST ledger-basic`; expect FAIL.**
- [ ] **Step 4: Implement** the types and functions above. Crit and residue update `lastEventT` but never `lastYieldT`, `firstYieldT`, or any cycle group.
- [ ] **Step 5: BUILD, `TEST ledger-basic`; expect PASS.**
- [ ] **Step 6: Commit** `feat(miningledger): ledger reducer, yields, crit, residue`.

---

### Task 4: `ledger.ts` part B: cycle groups, period, bridge, intervals, clocks, New session, regression and real fixture

**Files:**
- Modify: `plugins/miningledger/src/ledger.ts`
- Create: `plugins/miningledger/test/ledger-cycle.test.ts`, `plugins/miningledger/test/ledger-fixture.test.ts`, `plugins/miningledger/test/ledger-clock.test.ts`

**Interfaces:**
- Consumes: Task 3 types and fixtures helpers.
- Produces (all exported from `ledger.ts`):
  - constants listed under Global Constraints (`STAGGER_MS`, `P0_MS`, `BRIDGE_FLOOR_MS`, `BRIDGE_FACTOR`, `TAIL_FACTOR`, `PERIOD_WINDOW`, `MAX_GAP_MS`, `CLOCK_FREEZE_MS`, `MIN_RATE_MS`, `TARGET_LOST_RECENT_MS`)
  - `export function periodMs(c: CharacterLedger): number | null` (p90 of the last 12 stored group-start gaps; `null` until 2 gaps are stored)
  - `export function characterMiningMs(c: CharacterLedger, nowMs: number): number`
  - `export function miningTimeMs(s: Session, nowMs: number): number` (length of the union over characters)
  - `export function sessionClockMs(s: Session, nowMs: number): number` (`firstYieldT` to `min(now, lastEventT + CLOCK_FREEZE_MS)`; 0 when no yield)
  - `export function newSession(s: Session, latestT: number): void` (sets `baselineT = latestT`, clears characters, `firstYieldT`, `lastEventT`)
  - `export function p90(xs: readonly number[]): number` (nearest-rank; own copy, not imported)
  - Open interval while live counts up to `min(now, lastGroupStart + TAIL_FACTOR x P)` with `P = periodMs ?? P0_MS`.

- [ ] **Step 1: Write failing tests** `ledger-cycle.test.ts` (build event streams with helpers; `nowMs` far after the last event unless stated):
  - Stagger regression, each asserting `periodMs === 180_000`, `characterMiningMs` covers first group start to last group start plus `1.25 x 180_000` within 1 s, and the character has exactly one interval: three modules 2 s apart on a 180 s cycle (yields at 0, 2, 4, 180, 182, 184, ... for 40 cycles); four modules; a 20 s / 40 s two-level stagger pattern (groups every 20 s and every 40 s offset: expect `periodMs` equals the larger regular gap, intervals unsplit); a 300 s ice cycle (expect `periodMs === 300_000`, one interval).
  - a gap of exactly `bridge` (max(2.5 x P, 90 s)) extends the interval and counts the gap; a gap of `bridge + 1 s` starts a new interval and the stretch is not counted; before `P` is known the bridge is 450 s.
  - groups: yields 180, 182, 184 are one group (one gap stored), a crit line at 183 does not extend the group.
  - gaps over 600 s and gaps spanning a stop line are not stored (assert `periodMs` unchanged).
  - `MiningStop` `HoldFull` ends the interval at the stop time; a yield after it opens a new interval. `TargetLost` 5 s after a yield ends it; `TargetLost` 60 s after the last yield does not change intervals (state stays `mining`).
  - two characters mining at the same time count once in `miningTimeMs`, each counts fully in `characterMiningMs`; non-overlapping characters add.
  - open interval live: `nowMs = lastGroupStart + 30 s` counts 30 s, `nowMs` huge counts only up to the tail.
  - failure mode 1: an event with `t` earlier than the character's last yield (clock step back) and equal-second events never give a negative or NaN duration; `nowMs < lastEventT` gives `sessionClockMs >= 0`; shuffled cross-character interleave gives the same `miningTimeMs` as sorted order.
- [ ] **Step 2:** `ledger-clock.test.ts`: session clock freezes at `lastEventT + 900_000` for large `now`; a new event resumes it; `newSession` then replay of older events (t below baseline) changes nothing, newer events count; replay equals live (the same list applied in one call batch vs one at a time gives identical `Session` JSON via a small `snapshot(s)` helper in fixtures); readiness is the caller's rule, so assert here only that clocks under 60 s are returned unmodified.
- [ ] **Step 3:** `ledger-fixture.test.ts`: load `packages/gamelog-state/test/fixtures/mining-2026-10.json` (path from the test's `build/test/` up to the repo: `../../../../packages/gamelog-state/test/fixtures/mining-2026-10.json`, as `plugins/map/test` resolves its fixtures; confirm depth). Map codes: `Y` plain yield (amount 100, ore Veldspar), `C` crit (amount 10), `J`/`U` ignored, `S:<reason>` stop; seconds to ms; one key per session, `now` far in the future. Pre-step: in a scratch script outside the repo (scratchpad dir), compute the tracker's mining hours per `packages/gamelog-state/test/mining.test.ts` lines 420-440 and pin the total as `TRACKER_HOURS` (3 decimals) in the test. Assert `sum(characterMiningMs)/3.6e6` is within 5 % of `TRACKER_HOURS` and between 17 and 18; assert the number of intervals per session is at most (number of stop lines in it + 1), i.e. zero spurious breaks inside a normal run. If the 5 % claim fails, tune only the starting constants the spec marks tunable and record the change in the spec's section 6 note via a one-line comment in the test.
- [ ] **Step 4: BUILD, `TEST ledger-cycle`, `TEST ledger-clock`, `TEST ledger-fixture`; expect FAIL.**
- [ ] **Step 5: Implement.** Per character keep `groupStart`, `lastGroupStart`, `gaps: number[]` (capped at 12 stored), the open interval; group membership by gap to the previous yield `<= STAGGER_MS`. `periodMs` uses `p90`. Intervals are `[start, end]` closed on stop or on a bridge break at `lastGroupStart + 1.25 x P`. Keep the algorithm in this file only; no DOM, no host calls.
- [ ] **Step 6: BUILD, run all three; expect PASS, plus `TEST ledger-basic` still PASS.**
- [ ] **Step 7: Commit** `feat(miningledger): cycle groups, bridge intervals, clocks, new session`.

---

### Task 5: `prices.ts`: dataapi calls, fetch rule, retries, cache, labels

**Files:**
- Create: `plugins/miningledger/src/prices.ts`, `plugins/miningledger/test/prices.test.ts`, `plugins/miningledger/test/fixtures-prices.ts`

**Interfaces:**
- Consumes: `oreInfo` (Task 2) is not used here; callers pass type ids.
- Produces:
  - `export type Basis = 'average' | 'jita'`
  - `export interface PriceBook { average: Map<number, number>; jita: Map<number, number>; jitaFallback: Set<number>; asOf: number | null; fetchedAt: number | null; unresolved: number[] }`
  - `export interface PriceDeps { call(p: { tool: string; arguments: Record<string, unknown> }): Promise<DataApiResultLike>; now(): number; setTimeout(fn: () => void, ms: number): unknown; clearTimeout(h: unknown): void; load(): Promise<unknown>; save(v: unknown): Promise<void>; onChange(): void }` where `DataApiResultLike` is the `ok:true|false` shape of the API's `DataApiResult` (type import).
  - `export function createPrices(d: PriceDeps | null): Prices` (`null` when `eveCyno.dataapi` is absent: everything reports `none`)
  - `Prices`: `ensure(typeIds: number[]): Promise<void>` (call at session start and for newly seen ids; fetches only ids not yet in the book), `refresh(typeIds: number[]): Promise<void>` (the button; resets the retry count), `book(): PriceBook`, `price(typeId: number, basis: Basis): { isk: number | null; fallback: boolean }`, `status(): 'none' | 'loading' | 'ok' | 'retrying' | 'failed'`, `label(basis: Basis): { text: string; stale: boolean } | null`, `loadCache(): Promise<void>`.
  - Exact label texts: `Prices: ESI average, fetched <age> ago. Not a sell price.` and `Prices: Jita best sell, fetched <age> ago.`; `stale` is true when age is over `2 * 3600_000` ms; a cache-loaded book adds ` (cached)` before the period.
- Constants: `RETRY_MS = 60_000`, `MAX_RETRIES = 5`, `AVERAGE_BATCH = 200`.

- [ ] **Step 1: Pin the tool shapes.** The arguments and result of `get_average_prices` and `get_market_price` are not in this repo. Obtain the real `inputSchema` and one sample result of each (run `eveCyno.dataapi.tools()` / one call, or read them from the data API's published tool list) and save them verbatim in `fixtures-prices.ts`. Keep all argument building and result parsing in two small functions (`averageArgs/parseAverage`, `marketArgs/parseMarket`) so a shape change touches only them. If the shapes cannot be obtained, stop; do not guess field names. Treat `upstream_busy` as whatever the real refusal looks like in the sample (an `ok:false`, or a field in `data`).
- [ ] **Step 2: Write failing tests** (fake `call` that records calls, fake timers, in-memory `load/save`):
  - `ensure([1,2,3])` makes exactly one average call carrying all three ids and one market call per id with `hub: 'jita'`; the book holds both bases; `status() === 'ok'`.
  - `ensure` with 250 ids splits the average call at 200.
  - `unresolved` ids are in `book().unresolved`, `price()` gives `isk: null` for them; a price of `0` is treated as no price (failure mode 3).
  - a refused or failed best-sell call for one id: `price(id,'jita')` returns the average with `fallback: true`, others unchanged.
  - a failed average call: `status() === 'retrying'`, a retry fires after 60 000 ms and not before; after 5 failed retries `status() === 'failed'` and no timer is pending; `refresh()` then calls again and resets the count; a success mid-way stops retrying.
  - an ore first seen later: `ensure([4])` calls only for id 4 (one average call with `[4]`, one market call); ids already priced are not requested again.
  - `save` is called after success with the book and `fetchedAt`; `loadCache()` shows it at once with `status() === 'ok'` and the label carrying `(cached)`; a fresh `ensure` still fetches. Corrupt cache (wrong types, junk) is ignored without throwing (failure mode 5).
  - label: `average` and `jita` texts exactly as above with ages `5 min`, `2 h`; `stale` false at 2 h exactly, true at 2 h + 1 s.
  - `createPrices(null)`: `status() === 'none'`, `price()` null, `label()` null, `ensure()` resolves, no throw. Rate-limited `call` rejections (the namespace rejects with `rate_limited`) count as a failed call and retry.
- [ ] **Step 3: BUILD, `TEST prices`; expect FAIL.**
- [ ] **Step 4: Implement `createPrices`.** Market calls run sequentially (shared limit is 5 per minute, 4 in flight at most; do not parallelize). Age formatting: minutes under 90 min, else hours, one decimal never.
- [ ] **Step 5: BUILD, `TEST prices`; expect PASS.**
- [ ] **Step 6: Commit** `feat(miningledger): dataapi prices with retry, cache and honest labels`.

(Review point from spec section 12: `plugin.json` and `prices.ts` are reviewed after this task.)

---

### Task 6: `summary.ts` and `csv.ts`

**Files:**
- Create: `plugins/miningledger/src/summary.ts`, `plugins/miningledger/src/csv.ts`, `plugins/miningledger/test/summary.test.ts`, `plugins/miningledger/test/csv.test.ts`

**Interfaces:**
- Consumes: Task 3-4 ledger exports, Task 5 `Prices`/`Basis`, Task 2 `oreInfo`.
- Produces (`summary.ts`):
  - `export interface OreRow { ore: string; units: number; m3: number | null; isk: number | null; critHits: number; share: number; priced: boolean }`
  - `export interface CharRow { key: string; label: string; state: CharacterLedger['state']; stopReason?: string; units: number; m3: number; isk: number | null; iskPerHourMining: number | null; iskPerHourSession: number | null; residueUnits: number; ores: OreRow[] }`
  - `export interface ViewModel { startT: number | null; chars: CharRow[]; totals: { isk: number | null; units: number; m3: number; residueUnits: number }; iskPerHourMining: number | null; iskPerHourSession: number | null; miningMs: number; sessionMs: number; unpricedOreTypes: number; basis: Basis; priceLabel: { text: string; stale: boolean } | null; priceStatus: ReturnType<Prices['status']> }`
  - `export function summarize(s: Session, p: Prices, basis: Basis, nowMs: number, names: (key: string, characterId?: number) => string | null): ViewModel` (label: vault or stored name, else `Client N` numbered by first yield order; rate is `null` when its clock is under `MIN_RATE_MS` or ISK is `null`; per-character session rate uses the shared session clock; unpriced = ore unknown to the table or without a price).
  - `export function ore m3` uses `oreInfo(ore).volume`; unknown ore gives `m3: null`, `isk: null`, `priced: false`, units kept.
- Produces (`csv.ts`): `export function toCsv(vm: ViewModel, sessionStartLocal: string, basis: Basis, asOf: number | null): string` and `export function csvName(d: Date): string` returning `mining-ledger-YYYY-MM-DD.csv` in local time. Header exactly the Global Constraints columns; rows: one per character and ore; per character one `(residue)` row (units set, price and value empty); one `(total)` character row per ore; final rows `(rate mining)` and `(rate session)` with the number in `value_isk`; `\n` line ends, no trailing blank line beyond the final `\n`; numbers with `.` decimals, m3 with 2, ISK integer.

- [ ] **Step 1: Write failing tests.**
  `summary.test.ts`: per-character session ISK/h values sum to the total session rate; mining rate uses own mining time; clocks under 60 s give `null`; no prices gives `isk: null`, both rates `null`, units and m3 intact; partial prices (one priced ore, one unknown ore) gives totals from the priced ore only, `unpricedOreTypes === 1`, rate not `NaN`/`Infinity` even with zero mining time (failure mode 3); a price of 0 counts as unpriced; the basis toggle changes ISK and keeps units; names callback `null` gives `Client 1`, `Client 2` in first-yield order; share per ore sums to 1 for a row with units.
  `csv.test.ts`: header exact; RFC 4180 quoting for `,` `"` and newline in a character label; formula guard: a label starting with `=`, `+`, `-`, `@`, tab or CR is emitted with a leading `'` (failure mode 4); `\n` endings; the `(residue)`, `(total)`, `(rate mining)`, `(rate session)` rows; empty price cells when unpriced; `csvName(new Date(2026, 9, 31))` is `mining-ledger-2026-10-31.csv`; output under 1 MiB for 16 characters x 40 ores.
- [ ] **Step 2: BUILD, `TEST summary`, `TEST csv`; expect FAIL.**
- [ ] **Step 3: Implement** both files; `summary.ts` is pure (no `Date.now`, `nowMs` is a parameter).
- [ ] **Step 4: BUILD, run both; expect PASS.**
- [ ] **Step 5: Commit** `feat(miningledger): view model and CSV export`.

---

### Task 7: `main.ts` wiring

**Files:**
- Modify: `plugins/miningledger/src/main.ts`, `plugins/miningledger/src/host.ts`
- Create: `plugins/miningledger/src/store.ts` (settings, names, price cache, `baselineT` in `storage`), `plugins/miningledger/test/store.test.ts`, `plugins/miningledger/test/mainapp.test.ts` (fake `eveCyno`, model: `plugins/multiclient/test/mainapp.test.ts`)

**Interfaces:**
- Consumes: Tasks 3-6.
- Produces (`store.ts`): `export interface StorageLike { get(p:{key:string}):Promise<unknown>; set(p:{key:string;value:unknown}):Promise<true>; delete(p:{key:string}):Promise<boolean> }`; `export function createStore(s: StorageLike | null): { loadNames(): Promise<Record<string,string>>; saveName(key: string, name: string): Promise<void>; loadBaseline(): Promise<number | null>; saveBaseline(t: number | null): Promise<void>; loadBasis(): Promise<Basis>; saveBasis(b: Basis): Promise<void>; priceCacheIO: { load(): Promise<unknown>; save(v: unknown): Promise<void> } }`. Keys: `names`, `baselineT`, `basis`, `prices`. Names capped at 200 entries and 60 chars each; control characters stripped; junk values yield defaults (failure mode 5).
- Produces (`main.ts`): `export function start(api: EveCyno, root: HTMLElement, clock: { now(): number; setInterval(fn: () => void, ms: number): unknown }): Promise<{ stop(): void }>` and a module-level call that runs it with the real globals. It does: read `api.gamelog` (absent: render the plain "grant revoked" state through `view`); `await api.gamelog.subscribe({ families: ['mining'], replay: 'session' })`; `api.gamelog.onEvents(batch)` applies `MiningYield|MiningResidue|MiningStop` events to the `Session` (kind filter, `key` guard), sets "Rebuilding" until a batch with `replayEnd`, then calls `prices.ensure` once with type ids of ores seen (`oreInfo`), and for later new ores ensures the new ids; `dropped > 0` outside replay sets the "may be low" note; `api.characters.list()` maps `id` to name for events with `characterId`; a re-render each second via `clock.setInterval`; actions `newSession()` (uses latest event time, saves baseline), `exportCsv()` (`api.files.saveText({ suggestedName: csvName(new Date()), text, extensions: ['csv'] })`, only from a click handler), `refreshPrices()`, `setBasis(b)`, `nameIt(key, name)`; theme via `api.theme` (follow `plugins/multiclient/src/main.ts` for the colour variable application); language state from `api.gamelog.characters()` (`parsedShare < 0.2` with `eventLines >= 20` selects "Game logs are in a language the ledger cannot read yet."); `baselineT` restored at start so replay ignores older events.

- [ ] **Step 1: Write failing tests.** `store.test.ts`: round trips; junk or wrong-type stored values give defaults; 250 names are cut to 200; a name over 60 chars is cut; `null` storage gives in-memory defaults without throwing. `mainapp.test.ts` (fake api with scripted batches, fake clock): replay batches then `replayEnd` leave state `rebuilding` then `live`; prices are requested once after `replayEnd` with the type ids of replayed ores (and not before); a live start (no replay events) requests at the first yield; a later new ore requests only its id; `replay: 'session'` and `families: ['mining']` are what `subscribe` received; a vault `characterId` resolves to the `characters.list()` name and that name appears in the rendered root text; unnamed key shows `Client 1` and `nameIt` stores it; `newSession` stores `baselineT` and clears totals, a restart with that stored baseline ignores older replay events; export calls `saveText` once with the `.csv` name and `extensions: ['csv']`; `gamelog` absent renders the revoked message and does not throw; `dropped: 3` live shows the note; `characters()` with `parsedShare 0` and `eventLines 50` shows the language message; failure mode 5: a character name `<img src=x onerror=alert(1)>` renders as text (no `img` element in the root).
- [ ] **Step 2: BUILD, `TEST store`, `TEST mainapp`; expect FAIL.** (`view.ts` does not exist yet: `mainapp.test.ts` runs against a minimal text renderer injected through `start`'s `render` option, `render(vm: ViewModel, ui: UiState) => void`, defaulting to `view.ts`'s once Task 8 lands. Add that optional parameter to `start`.)
- [ ] **Step 3: Implement** `store.ts`, `main.ts`. `main.ts` is the only file reading the `eveCyno` global (through `host.ts`).
- [ ] **Step 4: BUILD, run both; expect PASS; `TEST nohost` still PASS.**
- [ ] **Step 5: Commit** `feat(miningledger): wire gamelog, prices, storage, export and theme`.

---

### Task 8: `view.ts`, `style.css`, `main.html` (GATE: board updated)

**Gate:** do not start until the design board carries the spec section 7 deviations (New session instead of Pause clock; `Average | Jita sell` toggle; Refresh prices button; notes for unpriced ores, "earlier part not replayed", price-fetch-failed line). Tasks 1-7 and 9 do not depend on it, except that `main.ts` renders through `view.ts` by default; until then Task 7's injected renderer is used.

**Files:**
- Create: `plugins/miningledger/design/plugin-miningledger-html-<YYYY-MM-DD>.html` (snapshot of the updated board, as `plugins/multiclient/design/*` do), `plugins/miningledger/static/style.css`, `plugins/miningledger/src/view.ts`, `plugins/miningledger/test/design.test.ts`, `plugins/miningledger/test/view.test.ts`
- Modify: `plugins/miningledger/static/main.html` (sprite, markup root, `<link rel="stylesheet" href="style.css">`, script tag as the multiclient page does), `plugins/miningledger/src/main.ts` (default `render` = `view.render`)

**Interfaces:**
- Consumes: `ViewModel` (Task 6).
- Produces: `export interface UiState { expanded: Set<string>; state: 'rebuilding' | 'live' | 'waiting' | 'revoked' | 'language'; notes: string[]; basis: Basis }`; `export function render(root: HTMLElement, vm: ViewModel, ui: UiState, actions: { newSession(): void; exportCsv(): void; refreshPrices(): void; setBasis(b: Basis): void; toggleRow(key: string): void; nameIt(key: string): void }): void`. Markup follows the board's renderer output; ids and classes use the board's `ml-` prefix.

- [ ] **Step 1: Write failing tests.** `design.test.ts` (model: `plugins/multiclient/test/design.test.ts`): `static/style.css` equals the snapshot's plugin CSS block byte for byte (same cut markers as multiclient: from `<style>\n` to the `board scaffolding only` comment); the sprite in `main.html` equals the snapshot's sprite. `view.test.ts` (fake DOM as the multiclient view tests use): row toggle is a `button` with `aria-expanded` that flips; price line and empty states carry `role="status"`; state words appear (live, stopped, rebuilding, waiting) not only colour classes; a rate of `null` renders a dash; an ore table row per ore plus the residue line "Residue (lost from the rock)"; a name or ore string with markup is set as text only (failure mode 5); the amber class is on the price line when `priceLabel.stale`; the toggle marks the current basis `aria-pressed`.
- [ ] **Step 2: BUILD, `TEST design`, `TEST view`; expect FAIL.**
- [ ] **Step 3: Port** CSS byte for byte, markup from the board; implement `render` with DOM APIs and `textContent` (no `innerHTML` with data).
- [ ] **Step 4: BUILD, run both plus `TEST mainapp` and `TEST nohost`; expect PASS.**
- [ ] **Step 5: Commit** `feat(miningledger): view, styles and page from the design board`.

---

### Task 9: Live check with the test-mode feeder

**Files:**
- Create: `host/src/testmode-miningledger.ts` (mode `--test=miningledger-plugin`, model: `host/src/testmode-mapplugin.ts` for loading the built plugin from `plugins/miningledger/dist/dev.evecyno.miningledger` and `host/src/testmode-mcplugin.ts` for driving `LogFeeder`)
- Modify: `host/src/testmode-dispatch.ts` (`case 'miningledger-plugin'`), `host/package.json` (`test:miningledger-plugin`), `scripts/select-steps.mjs` (`ALL_STEPS` gets `miningledger-plugin`; add it to the `miningledger` rule), `test.sh` (a step block beside `aichat-plugin`, needs the plugin build first), `test.ps1` (Linux-only skip is not needed: no xdotool; mirror `aichat-plugin` if present there, else a `Write-Skip`), `scripts/selftest-select-steps.mjs`
- Test: the mode itself; plus a non-GUI `plugins/miningledger/test/feeder-shape.test.ts`

**Interfaces:**
- Consumes: `LogFeeder` from `host/src/testmode-gamelog-gen.ts` (`mining(i, periodMs, opts)`, `put`, `stopAll`), the built plugin.
- Produces: a mode printing `TEST_PASS`/`TEST_FAIL <check>: <why>` lines like its neighbours. Checks: `ML-rate`: two clients mining at a 4 s cycle (modules 2 s apart per client is not needed), after a fixed run the read ISK/h (from `data-*` attributes the view sets on its root: `data-rate-mining`, `data-rate-session`; add these to `view.ts` in this task if the board port lacks them) is within 1 % of the value computed from the same synthetic units and the price used (the mode serves fixed prices by stubbing `dataapi` through the test host's existing fake, or asserts units/m3 only if the host cannot stub it; decide by reading `host/src/dataapi*.ts` and say which in the commit body); `ML-rebuild`: lines written before the plugin opens show the Rebuilding state, then Live with the replayed totals; writes only under the test-mode temp directory.

- [ ] **Step 1: Write the failing non-GUI test** `feeder-shape.test.ts`: the lines `line.mined(units)` and `line.crit()` and `line.residue()` from the feeder, hand-copied into `test/fixtures.ts` as strings, match the wording the spec cites (parse.go 290-299: "You mined N units of Ore", "Critical mining success! You mined an additional N units of Ore", "Additional N units depleted from asteroid as residue"); this pins the synthetic text against drift (no host import).
- [ ] **Step 2: Write the test mode, dispatch case, script and step registration.**
- [ ] **Step 3: Build the host test build and the plugin (both capped), run only non-GUI checks:** `systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 300 npm --prefix host run build:test`, `BUILD`, `TEST feeder-shape`, `... timeout 120 node scripts/selftest-select-steps.mjs`. Expected: PASS.
- [ ] **Step 4: GUI run, by hand.** `npm --prefix host run test:miningledger-plugin` needs a display. `ML-rebuild` confirms or refutes the code-read replay check of Task 3 step 1.
- [ ] **Step 5: Commit** `test(miningledger): live check mode against the log feeder`.

---

### Task 10: README, platform notes, roadmap row

**Files:**
- Create: `plugins/miningledger/README.md` (sections as `plugins/multiclient/README.md`: what it does, permissions and why (each grant, the data-out consequence of `network` next to `characters`, no `esi`), the numbers (two ISK/h counters, mining time rule, session clock freeze, price basis and its honest label, not a sale value), English logs only, export columns, New session, Refresh prices)
- Modify: `docs/platform-notes.md` (a new section `## Mining Ledger` after `## Game events (API 1.2.0)` and before `## Data packs`: grants and the accepted data-out consequence, price source and label rule, replay as the only persistence, constants and where they are tuned, the capture asks: gas, crit on ice, current hold-full line, the test mode and the GUI step), `docs/release-checklist.md` only if it lists the bundled plugins' `plugin.json` files (line 145 lists multiclient alone; if map is absent there too, leave it).

**Interfaces:** none (documentation).

- [ ] **Step 1: Write the README and the platform-notes section** from the spec sections 3, 5, 6, 8, 9 (prose, not terse; state the unverified items: crit on ice, gas, stop-line punctuation).
- [ ] **Step 2: Run the licenses and packaging checks the docs feed:** `systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 600 ./test.sh --changed`. Expected: selected steps pass or skip with a stated reason (docs and `*.md` widen the selection to the full gate by the rules in `scripts/select-steps.mjs`; if it selects more than the plugin and doc steps, run only `licenses` and the packaging selftest by name and leave the rest to the full run).
- [ ] **Step 3: Commit** `docs(miningledger): README and platform notes`.

---

## Self-review

- **Spec coverage:** goals 1 and 2: Tasks 4, 6, 8; goal 3: Task 6/8 (ore table per character); goal 4: Task 7 (`replay: 'session'`, Rebuilding); goal 5: Task 6/7; goal 6: Tasks 1, 5; section 4 names and crit/residue/stop rules Tasks 3, 4, 7; section 5 prices and volumes Tasks 2, 5; section 6 constants, clocks, New session, idempotence Tasks 4, 7; section 7 UI and the board gate Task 8; section 8 states Task 7, 8; section 9 export Task 6; section 10 layout and registration Task 1; section 11 tests: LS-1 regression and real fixture Task 4, prices Task 5, csv Task 6, live check Task 9; section 12 docs Task 10. `characters: "all"` and the extra consent line: Task 1 manifest test.
- **Known unknowns left explicit, not guessed:** the two dataapi tool shapes (Task 5 step 1 stops if unobtainable); the Fuzzwork download (Task 2 step 3 stops if blocked); storage-quota manifest spelling (Task 1 step 3 reads the parser); replay order across characters (Task 3 step 1).
- **Types:** `Session`, `CharacterLedger`, `LedgerEvent` (Task 3) are what Tasks 4, 6, 7 use; `Basis`, `Prices` (Task 5) match `summarize` and `main.ts`; `ViewModel` (Task 6) matches `render` (Task 8); `UiState`/`render` option on `start` (Task 7) matches Task 8.
- **Dependencies:** Tasks 2, 3-4, 5 are independent of each other and of the board (Tasks 3 and 4 are sequential); 6 needs 2-5; 7 needs 6; 8 needs 7 and the board gate; 9 needs 7 (8 for the data attributes); 10 last.
