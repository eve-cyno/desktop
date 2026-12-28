# Mining Ledger: design

This is the design of the Mining Ledger plugin, which shows mined ore, its value and ISK per hour. It is a record of how the feature was designed.

Date: 2026-10-31. Status: all open questions were settled on 2026-10-31.

Inputs: plugin API 1.4.0, `cynod/internal/gamelog/{wording,parse}.go`, `docs/platform-notes.md` (game log section), the design board (snapshots in `plugins/miningledger/design/`).

Convention in this document: **Decided** marks a requirement that was given. **Call** marks a design default that may be overturned.

## 1. Intent

A miner runs one to several clients and wants one number: ISK per hour. The Mining Ledger is a separate bundled plugin (`plugins/miningledger/`, id `dev.evecyno.miningledger`) that turns the typed `mining` events the host already streams into a live session view: what each character mined, what it is worth, and how fast ISK comes in.

Why now: the host already has the `gameEvents` grant and `eveCyno.gamelog` (API 1.2.0). Nothing consumes the mining events except the multi-client status chip.

## 2. Goals, non-goals, anti-goals

Goals (v1):
- Goal 1: Live session view: total and per character, ore units by ore, m3, ISK, ISK/h.
- Goal 2: Two ISK/h counters (Decided): the large one over mining time (the clock stops when no character mines), the small one over the session clock (wall time). Each character row shows both.
- Goal 3: What each character mined is readable per character, by ore (Decided).
- Goal 4: Late start: the session is rebuilt with `replay: 'session'`.
- Goal 5: CSV export through the `files` namespace.
- Goal 6: Prices without a character and without `esi` (Call, section 5). The plugin holds `characters` only for names (Decided, section 4).

Non-goals (v1, decided): per-character history across sessions, corporation ledger, refining or compression value, sound alerts, overlay on thumbnails, ESI `/characters/{id}/mining` reconcile.

Anti-goals: a number that looks exact and is not. The ISK figure is labelled with its source and age and is never called a sale value. No plugin reads log files. No other pilot's name is requested or shown. No boost guessing.

## 3. Constraints

- Plugin API: no change. Needed fields exist: `GameEvent.key`, `.t`, `.kind` (`MiningYield`, `MiningResidue`, `MiningStop`), `.amount`, `.ore`, `.crit`, `.stop`, `.replay`; `GameEventBatch.replayEnd`, `.dropped`; `eveCyno.gamelog.characters()`.
- Manifest: `engines: { "eve-cyno-api": "^1.4" }` (uses `dataapi`; `^1.2` would do for gamelog alone). Permissions: `gameEvents: ["mining"]`, `files: true`, `storage` (quota 1 MB), `network: ["https://data.eve-cyno.dev"]` (needed by `dataapi`), `characters: "all"` (names, section 4). No `esi`.
- English log wording only. A client in another language parses to nothing; the view shows that state (section 8).
- Imports only `@eve-cyno/plugin-api`. Own `plugin.json`, own archive script, same layout as `plugins/multiclient/`.
- Data-out accounting: `network` counts as data-out. Consequence, accepted: the plugin never receives `entity` names (it does not need them).
- Test and build commands run with a memory cap; `./test.sh --changed` while working.

## 4. What the events give, and what they do not (verified in code, 2026-10-31)

- A plain yield: `MiningYield`, `amount` = units, `ore` = name, no `crit`.
- A critical hit is a separate line: `MiningYield` with `crit: true`, `amount` = the extra units only, `ore` set (parse.go:290-296; wording: "Critical mining success! You mined an additional N units of Ore", VERIFIED). The game prints it next to the normal line, so a crit is additive. It is not a volley and does not count toward the cycle.
- Residue: `MiningResidue`, `amount` = units, **no `ore`** (parse.go:297-299). Residue cannot be attributed to an ore from the event. It is kept per character, as one line. *Changed 2026-12-14: it is now booked to the ore of the character's latest yield and valued; see the note under "Units and ISK" (line 91).*
- Stops: `MiningStop` with `stop` = `HoldFull` | `AsteroidDepleted` | `TargetLost`. `TargetLost` also fires in combat (see the platform notes): it ends mining time only when the character yielded within the last 10 s.
- Ice: same shape as ore (VERIFIED, Blue Ice IV-Grade, 2026-10-29). A crit on ice has not been seen: UNVERIFIED, handled by the same rule. Gas: not seen; any unknown ore name is counted by units and shown with an "unpriced" flag (section 5), so gas degrades to units only.
- Names: events carry `key`, never a character name. `key` is an HMAC of the Listener name: one key per character, stable for this plugin, so two clients on one character cannot exist and a relog keeps the key. `characterId` appears only for a vault character the grant allows, and without the `characters` permission no API returns a name. **Decided:** names come from the vault. The manifest asks `permissions.characters: "all"` (every character is already in EVE-Cyno); the host then adds `characterId` to events of those characters and `eveCyno.characters.list()` maps `id` to `name`. A client that is not in the vault (no `characterId`) shows "Client N" with a **Name it** action (name stored in `storage`, keyed by `key`). Consequence, accepted: the plugin holds `characters` next to `network`, so it carries the host's data-out accounting for characters (platform notes, privacy rules) and shows one more consent line. It still has no `esi` grant. (Call: `all`, not `selected`, so every mining character resolves; the user can narrow it in the host.)
- Replay scope: `replay: 'session'` replays the current session file of each character (one Gamelog file per Listener, at most the last 32 MiB each). The ledger session is the union over characters: `firstYieldT` is the earliest yield of any character, so a client that logs in later simply starts later. A character whose log file rotated between subscribe and replay is missing from both replay and live (platform notes); the build starts with an early check of replay semantics on the test-mode feeder before the reducer is finalised.
- Timestamps: `t` has 1 s resolution. A replayed event has `replay: true`; its `rx` is the replay start and must not be used for time.

Parser capture status: the shapes the ledger uses are VERIFIED except the crit-on-ice shape and the stop-line punctuation. The ledger needs no new phrase. Log captures still wanted (they do not block the build): a log with gas, a crit on ice, and a hold-full stop with the current client text.

## 5. Prices and volumes

**Volumes (m3 per unit): bundled table.** A generated file `plugins/miningledger/src/ores.generated.ts`: ore name, type id, volume per unit, group (ore, ice, gas). Source: the SDE via the data pack if the repo has one, else Fuzzwork. A script `scripts/gen-ores.mjs` writes it; a test checks that every row has a positive volume and a unique name. Why not `get_type_info`: it spends the live ESI budget (5 calls/min) and costs a call per ore. Covers base, concentrated and dense variants and all ice. (Call.)

**Prices: `dataapi` tool `get_average_prices`**, one call for all type ids seen (up to 200), refreshed daily on the server, no live budget. Result: `as_of`, `prices`, `unresolved`. It is an average of recent trades, not an order price. (Call, default.)

**Both bases, fetched once (Decided: average plus best sell, a rough figure, one request at session start, not exact to the minute).** The plugin also reads **Jita best sell** through `get_market_price` (`hub: jita`, `best_sell_isk`): one call per type id under the shared 5 calls/min limit, so a typical start (3 to 8 ores) takes under two minutes. A bar toggle `Average | Jita sell` switches which basis every ISK figure uses; both sets are kept. (Call: the default toggle position is `Average`, because it is steady and needs one call.) A type id whose best-sell call is refused (`upstream_busy`) or fails shows the average for that ore on the Jita sell basis and is flagged in the price line.

- Fetch rule (Decided): no periodic refresh. When the session starts (after `replayEnd`, for every ore the replay saw, or at the first yield on a live start) the plugin makes one `get_average_prices` call and the best-sell calls. An ore first seen later gets one extra batched call for the new type ids only. A failed call is retried once a minute, at most 5 times, then waits for **Refresh prices** (a button in the bar; also the way to re-price a long session). One price per type id for the whole session: ISK is `units x that price`, no per-yield price history.
- Label: the price line reads `Prices: ESI average, fetched <age> ago. Not a sell price.` or `Prices: Jita best sell, fetched <age> ago.` (always "fetched", never "live"). It turns amber when the age is over 2 hours.
- No prices (`dataapi` unreachable, no network grant, `unresolved`): ISK cells show a dash, both ISK/h counters show a dash, ore and m3 stay. The last good prices are cached in `storage` with their fetch time and shown at once on the next start (marked with their age); a fresh start still fetches.
- `dataapi` needs a free data key only for higher limits; the plugin works keyless (`dataapi.status().keyed` is not required).
- Unknown ore name (not in the table): units counted, m3 and ISK dash for that row, a one-line note "N ore types are not priced".

## 6. Data model and algorithms

Pure TypeScript module `src/ledger.ts`, no DOM, no host calls: input is events in order, output is a `Session` view. Fixture-tested.

```
Session {
  baselineT: number | null            // New session: events with t < baselineT are ignored
  firstYieldT: number | null
  lastEventT: number | null
  characters: Map<key, CharacterLedger>
}
CharacterLedger {
  key; ores: Map<ore, { units, critUnits, critHits }>; residueUnits; lastYieldT;
  intervals: Array<[start, end]>      // active mining intervals
  state: 'mining' | 'stopped' | 'idle'; stopReason?
}
```

- **Own rule, not the tracker (the tracker has two known defects: a module stagger learned as the cycle, and false stall-then-resume episodes).** The ledger does not reuse `packages/gamelog-state/src/mining.ts`. Checked 2026-10-31: no fix for either defect exists yet. The ledger needs mining time, not a stall alarm, so it uses its own reducer with a rule that cannot learn a module stagger as the cycle. If a fixed shared helper lands later, swapping it in is optional and outside v1. A first draft of this rule (p90 of gaps between 1 s volleys, holdover floor 20 s) had the same defect and is replaced by the rule below.
- **Cycle groups.** Yields of one character whose gaps are at most `STAGGER = 3 s` (chained) form one group; a group is a time point, its first yield. Several modules started by hand 2 to 3 s apart (yields at 180, 182, 184) are one group, so the 2 s stagger is never a period. (Tuned from 10 s to 3 s on 2026-10-31: the real fixture has a staggered cycle of about 12.5 s that chains a whole run into one group at 10 s. Known cost: modules started more than 3 s apart, or a cycle of 3 s or less, form separate groups; the first learning window then self-corrects once a regular gap is stored.) Crit and residue lines never open or extend a group.
- **Period `P`.** The p90 of the last 12 gaps between group starts. Gaps over 10 min, and gaps that span a stop line, are not stored. Unknown until 2 gaps are stored; until then `P0 = 180 s` (a strip miner cycle, an ice harvester is longer and is covered by the bridge). Two modules on different cycle lengths (20 s / 40 s pattern) give gaps of both lengths; the p90 is the larger regular one.
- **Active intervals.** A new group extends the character's interval when its gap to the previous group start is at most `bridge = max(2.5 x P, 90 s)` (before `P` is known: 450 s); the gap then counts as mining. A longer gap ends the old interval and starts a new one; the unmatched stretch is not counted. An interval ends at `lastGroupStart + 1.25 x P` (the tail after the last volley). A `MiningStop` ends it at the stop time (`TargetLost` only per section 4); a yield after a stop opens a new interval. There is no stall state, so the 38 false stall-then-resume episodes of the tracker have no equivalent: a late volley inside the bridge does not split the interval. (Call: all constants are starting values; tune on the real fixture and the capture.)
- **Open interval while live.** The current interval is counted up to `min(now, lastGroupStart + 1.25 x P)`, so the large counter never runs ahead of the evidence; it is final once that time passes or a stop line arrives.
- **Mining time (large counter).** Length of the union of all characters' intervals, so two characters mining at once count once. Per character: the length of its own intervals.
- **Session clock (small counter).** The length of the union of the windows `[t, t + 15 min]` over every event time `t` of every character, from `firstYieldT`, clamped at `now`. So after 15 min of silence from every character the clock freezes (the game closed or everyone docked) and the silence beyond 15 min is never counted; a new event resumes it from that event. Gaps shorter than 15 min count in full, including time when nobody mines: that is the point of the effective counter. The union makes it independent of event order (replay is per Listener, not time ordered). (Decided: freeze after 15 min, resume at the next event.)
- **ISK/h, mining:** `totalISK / miningTime`. **ISK/h, session:** `totalISK / sessionClock`. Per-character rows: ISK/h mining uses that character's own mining time; ISK/h session uses the shared session clock, so the per-character session values sum to the total. Rate is shown only when its clock is at least 60 s (else a dash).
- **Units and ISK.** `units = sum of plain yields + crit extra units`. `ISK = units x price(ore)`. Residue is never added to units or ISK: it is shown as its own line "Residue (lost from the rock)" with units only. *Changed 2026-12-14: the line now also shows m3, ISK and share (residue over mined plus residue, units), attributed to the ore of the character's latest yield; still never added to units or ISK totals.*
- **m3.** `units x volume(ore)`.
- **Idempotence and replay.** The session is a pure function of the event stream. Persisted state is not totals: the host's replay is the persistence (it replays the current session file, at most 32 MiB, losslessly, then goes live). On start the plugin subscribes with `{ families: ['mining'], replay: 'session' }`, feeds replayed events to the same reducer, and shows the "Rebuilding" state until `replayEnd`. `storage` holds only: settings, character names (by `key`), the price cache, `baselineT`. This avoids double counting by construction. (Call; storage or IndexedDB for totals was the alternative. If a replay window can be shorter than the session, e.g. a game log over 32 MiB, the view shows a one-line note "Earlier part of this session was not replayed".)
- **New session** (button, replaces the board's "Pause clock", Call): sets `baselineT` to the latest event time and clears the view; events older than it are ignored on replay. There is no manual pause: the mining clock already stops by itself.
- **Batches.** Events arrive in 250 ms batches; `dropped > 0` outside replay is shown as a one-line note, totals are marked "may be low".
- **Several characters in a fleet.** The log is what it is: no boost modelling, no shared-yield correction.

## 7. UI

The board `plugin-miningledger.html` (snapshots in `plugins/miningledger/design/`) is the design source; it was reviewed on 2026-10-31. The plugin CSS is ported byte for byte; markup follows the board's renderer output. Deviations to take back through the board before porting: the **Pause clock** button becomes **New session**; an `Average | Jita sell` toggle and a **Refresh prices** button join the bar; the board gains the notes for unpriced ores, "earlier part not replayed" and a price-fetch-failed line.

Layout, top to bottom: bar (title, state, New session, Export CSV); hero (large ISK/h mining time; small ISK/h session with the session clock); totals strip (ISK, units, m3, residue); price line; rows per character (units, m3, ISK, ISK/h mining, ISK/h session), each expandable to the ore table (ore, units, m3, ISK, crit hits, share) and the residue line. States: live, a character stopped, old prices, no prices, waiting for the first yield, rebuilding, narrow, light.

Accessibility: row toggles are buttons with `aria-expanded`; state words, not colour alone; the price line and empty states are `role="status"`; keyboard focus visible.

## 8. Other states

- No client has produced a parsed line (English only): the waiting state says the ledger needs English game logs. `gamelog.characters()` with `parsedShare` near 0 and many `eventLines` selects a message "Game logs are in a language the ledger cannot read yet."
- Grant revoked: `eveCyno.gamelog` is absent; the view shows a plain message (the host reloads the plugin on any grant change).
- `dataapi` absent (no network grant): same as no prices.

## 9. Export

`files.saveText` with `suggestedName: 'mining-ledger-<local date>.csv'`, extension `csv`, UTF-8, `\n`, RFC 4180 quoting. Two sections in one file are not CSV, so two files are avoided: one table, long format, one row per character and ore:

`session_start,character,ore,units,crit_hits,crit_units,m3,price_isk,value_isk,price_basis,price_as_of`

plus one row per character with `ore = (residue)`, units set, price empty (*changed 2026-12-14: `m3` and `value_isk` are now filled, a loss and not mined value; unattributed residue adds no m3 or value*), and one row `character = (total)` per ore. Rates (ISK/h) go into a final row group with `ore = (rate mining)` and `(rate session)` in the `value_isk` column. Character label is the vault name, the stored name, or `Client N`. Clicking Export is the user gesture the host requires.

## 10. File layout

```
plugins/miningledger/
  plugin.json  package.json  tsconfig.json  README.md
  scripts/{build,archive,zip}.mjs  scripts/gen-ores.mjs
  src/ledger.ts       pure reducer (section 6)
  src/prices.ts       dataapi calls, cache, refresh, fallback
  src/ores.generated.ts
  src/csv.ts
  src/main.ts         wiring: gamelog, storage, dataapi, files, theme
  src/view.ts         markup from the board
  static/main.html  static/style.css
  test/*.test.ts      fixtures from real log lines (anonymised)
```

Also: register the bundled plugin wherever `multiclient` and `map` are (installer list, test.sh steps, platform notes section, roadmap row).

## 11. Tests

- Stagger regression: three modules started 2 s apart on a 180 s cycle (yields at 0, 2, 4, 180, 182, 184, ...): `P` is 180 s, mining time covers the whole run, no false gap. Same with four modules, with a 20 s / 40 s two-level stagger, and with a 300 s ice cycle.
- Real data: replay the sessions of `packages/gamelog-state/test/fixtures/mining-2026-10.json` (17 mining hours, the data behind the false-stall defect) through the ledger; assert mining time is within 5 % of the tracker's hours minus the gaps that span a stop line (the tracker counts those, the ledger never does: a gap across a hold-full or depleted stop is not mining; measured 2026-10-31: tracker 17.274 h, of which 1.440 h span stop lines, ledger 15.736 h) and that no interval splits inside a normal run (zero spurious interval breaks at the default constants).
- `ledger.ts`: yield, crit additive, residue as own line, cycle groups, period and bridge, stop reasons (`TargetLost` with and without a recent yield), union of overlapping characters, session clock freeze after 15 min, `New session` baseline, replay equals live (the same event list in replay and live gives identical totals), unknown ore.
- `prices.ts`: batch call, unresolved ids, fallback average on `upstream_busy`, cache load, stale label, no-network.
- `csv.ts`: quoting, section rows, number formats.
- Fixtures: lines from the verified captures of 2026-10-29 (including residue and ice).
- A live check with `host/src/testmode-gamelog-gen.ts` (`LogFeeder`): synthetic mining lines at a 4 s cycle for two clients, assert ISK/h within 1 % of the computed value, and the Rebuilding state on a late start. Writes only to the test-mode temp directory. GUI runs take over the desktop, so they are run by hand.

## 12. Review, merge, docs

The code that touches grants and prices (manifest, `prices.ts`, `dataapi` use) is reviewed first, then the whole change. Rebase on `main` before every merge. Docs: plugin README, a platform-notes section (grants, data-out consequence, price source and its honest label).

## 13. Left to the build

Order: update the design board and review the changes, while the logic work (`ledger.ts`, `prices.ts`, `csv.ts`, ore table) runs in parallel; `view.ts`, `style.css` and `main.html` wait for the board.

Component names and file internals inside the layout above; exact CSS and markup port from the board; the Fuzzwork-or-pack choice for the ore table source; test names; the precise Polish-free English UI strings not given here (use the board's wording).

## 14. Open questions (answered by Calls above unless overturned)

1. (Settled 2026-10-31: both bases, one fetch at session start; default toggle position `Average` is a Call.)
2. (Settled 2026-10-31: the session clock freezes after 15 min of silence.)
3. (Settled 2026-10-31: replay is the only persistence of totals.)
4. Captures wanted when convenient: gas, crit on ice, current hold-full line.
(Settled on 2026-10-31: character names come from the vault through `characters: "all"`.)
