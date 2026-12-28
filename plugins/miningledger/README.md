# Mining Ledger

Mining ore, volume and ISK per session and per hour, for every character you play on this computer. A plugin for the EVE-Cyno desktop app (plugin id `dev.evecyno.miningledger`).

The sources import nothing from the app: only types from `@eve-cyno/plugin-api`, and at run time the `eveCyno` global the app injects.

Build and test (uses the app's TypeScript):

    node plugins/miningledger/scripts/build.mjs
    node --test 'plugins/miningledger/build/test/*.test.js'

The installable folder is `plugins/miningledger/dist/dev.evecyno.miningledger/`. `test.sh` runs the build and the node tests as the steps `plugin-miningledger-build` and `plugin-miningledger`, and the plugin in the real host as `miningledger-plugin` (see "Test mode" below).

## Distribution

The app does not ship this plugin: it is an extended first-party plugin, installed and updated from the Marketplace. It is not a built-in plugin and gets no built-in grants. Uninstalling it from the Marketplace removes the plugin's data. The build in `dist/` is for the tests and for making the release archive.

## Version and release archive

The plugin's version is its own: `plugin.json` `version` (and `package.json`, kept equal by hand). `scripts/set-version.mjs` does not bump it, so it no longer follows the app's version. The author is `EVE-Cyno` (a first-party plugin of the Marketplace).

A Marketplace release is a stored zip of the installable folder, `dist/<id>-<version>.zip`, with `plugin.json` at the archive root:

    node plugins/miningledger/scripts/build.mjs --release     # tsc, dist/<id>/, then the archive (or run scripts/archive.mjs on its own)
    node plugins/miningledger/scripts/entry.mjs               # prints the zip's sha256 and size
    node plugins/miningledger/scripts/entry.mjs --entry <entry.json> --url-prefix <https prefix> --released <YYYY-MM-DD> --changes <text>

The same files give the same archive (fixed order and time). `entry.mjs` with `--entry` refuses a skeleton whose type, name or author disagree with plugin.json, and adds the version block (`version`, `released`, `changes`, `engines`, `permissions` copied from `plugin.json`, `url` = the prefix plus the zip name, `sha256`, `size`; with `--shots <manifest.json>` also `screenshots`, from `market-shots/manifest.json`) at the top of `versions` in the Marketplace entry file. It refuses a version already in the file and a zip over 33554432 bytes, and leaves the file as it was. Then upload the zip to the URL the block names; the entry file goes to the plugins repository for review. Output lines name no path.

## Layout

- `src/ledger.ts`: the pure reducer (no DOM, no host calls). Events in, a `Session` out; the constants are at the top of the file.
- `src/prices.ts`: the `dataapi` calls, the fetch rule, retries, pacing, the cache and the price label.
- `src/summary.ts`: `Session` and prices into the view model (rows, totals, the two ISK/h counters).
- `src/csv.ts`: the export. `src/store.ts`: storage (names, baseline, basis, price cache). `src/ores.generated.ts`: volumes and type ids, written by `scripts/gen-ores.mjs` from the SDE.
- `src/main.ts`: the wiring (subscribe, replay, ticks, actions). `src/view.ts`: the page, built on the design board's markup.

## Using it (user section)

What it does. The ledger reads your game logs and adds up what each of your characters mines: ore by type, units, volume in m³, ISK, critical hits, and the residue lost from the rock (units, m³, ISK and share). Two ISK per hour counters show how well the session went. Open it from the plugin's page in EVE-Cyno (Plugins, Mining Ledger). It needs no setting in the game; the Gamelogs are written anyway.

Permissions and why:

- `gameEvents` (mining only): reads what your game logs say about mining (yields, residue, and the lines that say a miner stopped) for the characters you play on this computer. It never sees chat or the raw log files.
- `characters` (all): the names of your characters, so a row can say who mined. Without a name a row reads "Client 1", "Client 2" and so on, and you can type a name for it yourself.
- `network` (`https://data.eve-cyno.dev`): the price lookup. This is the only place the plugin talks to anything outside this computer, and it asks for the prices of the ore types it has seen (type ids and the Jita hub), never a character name, a log line or a number you mined. If you set a data key in the app, the app adds it to the request.
- `files`: Export saves the session to a CSV file you pick. The plugin sees a dialog's text only, never a path or a file name, and each dialog needs a click on its button.
- `storage` (1 MB): your settings, the names you gave, the last good prices and the point where you pressed Clear session. Never the totals (see "Replay").

There is no `esi` grant and no `logs` grant: the ledger never reads raw log lines, and it never calls ESI itself (the prices come through the data API).

Data-out consequence. The app counts `network` as data going out, and a plugin that can send data out is not given player names for the other side of a log line (`entity`). The ledger does not need them, so nothing is lost; it also means that the ledger, unlike a plugin with no `network` grant, never receives that field. Your own characters' names come from the `characters` grant.

### The numbers

Two ISK/h counters sit beside the totals. Both are total ISK divided by a clock:

- ISK/h mining: the clock is the time you were actually mining. A character is mining from its first volley until a stop line or until the usual cycle plus a margin has passed after its last volley. Several modules started by hand a few seconds apart count as one volley, so a stagger is never mistaken for the cycle. A pause shorter than the bridge (2.5 times the cycle, at least 90 s) is counted as mining; a longer one is not. Two characters mining at the same time count once. A character's own row uses that character's own mining time.
- ISK/h session: the clock is the session clock. It counts from the first yield, and it counts the time between volleys, unloading and short pauses in full. It freezes 15 minutes after the last event of any character, so a game left open overnight or everyone docked does not drag the rate down, and it resumes at the next event. Every row uses this same clock, so the per-character values add up to the total.
- A rate shows a dash until its clock has reached 60 s, and while the ISK is unknown.

The constants (all starting values, tuned on a real log; they are at the top of `src/ledger.ts`): modules at most 3 s apart form one volley (`STAGGER_MS`); a cycle is assumed to be 180 s until two are seen (`P0_MS`); the bridge is the larger of 2.5 times the cycle and 90 s; an interval ends 1.25 times the cycle after its last volley (`TAIL_FACTOR`); the cycle is the 90th percentile of the last 12 gaps, and gaps over 10 minutes are not stored; `CLOCK_FREEZE_MS` is 15 minutes; `MIN_RATE_MS` is 60 s. A "target lost" line only ends mining when that character yielded within the last 10 s, because the game prints it in combat too.

Units are plain yields plus the extra units of critical hits. Residue is shown on its own line ("Residue (lost from the rock)") with units, m³, ISK and its share (residue over mined plus residue, in units), and never added to units, volume or ISK totals. A residue log line names no ore, so it is booked to the ore of that character's latest yield; residue before any yield counts in units only (the m³ and ISK then read "at least"). The ISK uses the same price and basis as the ore rows, so an unpriced ore gives no ISK. It is valued only to show the loss: residue is not in your hold. The attribution is verified only for the single-laser ice case; multi-module volleys on different ores are not verified. Volume is units times the volume per unit from a table built into the plugin (every ore grade and all ice; gas is in the table too).

### Prices

ISK is units times one price per ore type for the whole session; there is no price history. The plugin fetches once when the session is rebuilt (or at the first yield), not on a timer: one call for the ESI average of all the ore types seen, then one call per type for the Jita best sell. The Jita calls run in this order: compressed ore ids first, then mineral ids, then a raw ore id only when its compressed form has no usable Jita sell (or it has no compressed form). "Usable" is the same outlier rule as below: a compressed sell above twice the minerals' value does not skip the raw call. When the raw call is skipped, an older raw sell from the cache or an earlier fetch is dropped, so the raw ore shows its average, flagged. Ores seen later get their own extra calls. The button Refresh prices fetches again, which is how you re-price a long session.

Compressed price: compressing keeps the units, so one compressed unit is one mined unit (only the volume differs), and raw moon ores barely trade while their compressed forms do. So a type is valued at its compressed form's price on the chosen basis when that is usable, else at the raw type's price, else (Jita basis) at the averages. The outlier guard below applies to each candidate, compressed first; gas has no mineral value, so no guard applies to it and any compressed gas sell is usable (the raw Jita call is then skipped). The ore row title says "priced as Compressed X" and one note explains it. The compressed type id of each type is generated by `scripts/gen-ores.mjs`, only where compressing is 1 to 1: ore and ice need a published `Compressed <name>` type with the same portion size (100 for ore grades, 1 for the 12 mapped ice types) and the same reprocessing materials; gas has no materials, so it needs a published `Compressed <name>` type in the group "Compressed Gas" with the same portion size (1) and exactly 10 % of the raw volume. Of 247 types, 221 are mapped: 182 of 205 ores, 12 of 14 ice types (Azure Ice and Crystalline Icicle have no compressed type) and 27 of 28 gas types (Hiemal Tricarboxyl Vapor has none). Source for the volume rule and the decompression loss: the EVE University Wiki page "Compression" (https://wiki.eveuniversity.org/Compression, CC-BY-SA). Selling compressed gas loses nothing; only decompressing it loses some gas, which is why gas is priced as its compressed form without a loss factor.

The bar's toggle picks the basis for every ISK figure: Average or Jita sell (Average is the default). The price line says what you are looking at and how old it is, always as "fetched", never as "live":

- `Prices: ESI average, fetched 12 min ago. Not a sell price.` The average is an average of recent trades, not an order you can fill.
- `Prices: Jita best sell, fetched 12 min ago.`

The line gains "(cached)" when the prices were read from the last session's cache, and turns amber when they are over 2 hours old. The market calls are paced to 4 per 60 s, so a start with a handful of ores takes a minute or two to complete the Jita side. When the best sell of one ore is missing or refused, that ore shows its average on the Jita basis and a note names it. When the average call fails, it is retried every 60 s, at most 5 times, and then waits for Refresh prices; until prices arrive the ISK cells and both counters show a dash, and ore and volume still show. An ore that is not in the table counts units only; the page says how many types are not priced.

These are rough figures. They are not what you would get selling the ore, and the plugin makes no claim that they are.

### Reprocessed value

Each ore row, each character total and the totals carry a second value: what the ore would be worth as minerals after reprocessing, on the same price basis as the ISK column (Average or Jita sell). The assumption is shown on the page and is fixed:

> Reprocessed: full yield 90.63 % (all skills V, RX-804 implant, Tatara with a T2 reprocessing rig in null-sec), no structure tax. Whole portions only; the remainder stays ore at the ore price.

- Portions are `floor(units / portionSize)`. Per material the plugin computes `floor(qty * portions * yield)` over the whole stack (not per portion). The remainder (units that do not fill a portion) stays ore and is valued at the ore price. An ore with no price (for example a moon ore nobody has traded) leaves its remainder unvalued: the value is then the minerals only and reads "at least" (it is complete when nothing is left over). A missing mineral price still leaves the value empty.
- Types with no entry in the generated reprocess table show a dash and count raw (their ISK value) in the sums. The table holds ledger types with materials and a published processing skill, so gas, ice and ore without materials, types with an unpublished skill, and unknown ores are absent.
- Compare marker: the higher of the two values gets a marker, only when both are known; none while a price is partial, pending or a fallback, and none when the two read the same at the displayed precision (0.01 M). It is a comparison, not advice.
- Outlier guard (Jita basis): a reprocessable ore whose minerals are all priced ignores its Jita best sell when it is above twice the minerals' value per unit at 100 % yield (a lone troll order). The ore then behaves as if it had no Jita sell: the average if there is one, else unpriced. The residue and the remainder use the same guarded price. A note says "Jita sell ignored for ...". An unpriced ore whose minerals are priced gets "No market price for ...: ISK leaves it out, Reprocessed values its minerals."
- Below the price notes a "Reprocesses to" table lists what the whole session's ore turns into: each product with its quantity, unit price and ISK (highest ISK first, unpriced products show a dash), the part portions that stay ore, the ore that cannot be reprocessed (both at the ore price) and a total, which is the Reprocessed figure of the totals.
- An open character shows under each ore row what that character's stack reprocesses to (quantity, product and ISK) and the units that stay ore.
- The hero ISK/h stays raw. There is no reprocessed ISK/h.
- The totals can be higher than the sum of the character rows, because stacks of the same ore are pooled across characters before the portions are cut.
- Mineral prices come from the same two price calls (extra type ids added). A mineral without a price or one still loading gets a note, and the Reprocessed value (ore row, character row and totals tile) reads "at least" while a mineral is unpriced or its Jita sell is still loading. A mineral priced on the average because its Jita sell failed gets the same note as an ore does ("Jita sell unavailable for ...: average shown") and no "at least".
- The yield table is generated at build time from the SDE dump (Fuzzwork, Last-Modified 2026-12-17; the header names the source, no build number).
- No new permission.

### Sessions, replay and Clear session

The ledger keeps no totals. The app replays the current game session file to the plugin when it starts (at most the last 32 MiB of each session file), and the ledger rebuilds the same numbers from those events; the page says "Rebuilding the session from the game log" until the replay ends. So restarting the plugin, or starting it after the game, loses nothing from each character's current session file (its last 32 MiB), and nothing can be counted twice. A relog (a crash, a character switch) starts a new log file, and the earlier file is not replayed: its yields are lost on a restart. If a replay shows nothing for 20 s the page stops waiting.

Clear session clears the view (a session starts by itself with the first yield; the button only resets the counters, so it is off until the plugin has seen an event) and sets a baseline: events up to the latest one seen are ignored from then on, also when the log is replayed later. The baseline is kept in storage. There is no manual pause; the mining clock stops by itself, and the session clock freezes after 15 minutes of silence.

### English game logs only

The ledger understands the English game client's log wording. In another language the lines are not understood: the page waits, and says "Game logs are in a language the ledger cannot read yet" once enough event lines have been seen and few of them were understood. If the app drops events (more than it can pass on at once), the page says totals may be low.

### Export

Export saves one CSV file (`mining-ledger-YYYY-MM-DD.csv`, local date), UTF-8, `\n` line ends, RFC 4180 quoting; a text cell that would start a spreadsheet formula gets a leading apostrophe. One long table, one row per character and ore:

    session_start,character,ore,units,crit_hits,crit_units,m3,price_isk,value_isk,price_basis,price_as_of,reprocessed_value_isk,reprocessed_price_basis,remainder_units,price_form

After a character's ore rows comes one row with `ore = (residue)`: `units`, `m3` and `value_isk` filled as on the ore rows, the other columns empty (older files had units only; the row shape is unchanged). Those m3 and value_isk are a loss, not mined value: do not sum them with the ore rows. Unattributed residue (before the first yield) adds 0.00 m3 and no value. Then one row per ore with `character = (total)`. Then the two rows `(rate mining)` and `(rate session)` (the ISK/h value is in `value_isk`). The file ends with one row per reprocessing product, `character = (product)`: `ore` is the product name, `units` its quantity from the whole session's ore, `price_isk` and `value_isk` its unit price and ISK, with `price_basis` and `price_as_of` as on the ore rows (all four empty for an unpriced product). The `(product)` values are another view of the ore already listed: do not sum them with the ore rows. `price_basis` is `average` or `jita_best_sell` (`average` where the Jita price fell back; the two rate rows say `mixed`, with an empty date, when the Jita basis has ores on the average); `price_as_of` is the average snapshot's date on `average` rows and the date the prices were fetched on `jita_best_sell` rows; price and value are empty for an unpriced ore. The last four columns: `reprocessed_value_isk` (whole ISK), `reprocessed_price_basis` (`average`, `jita_best_sell`, `mixed`, or `partial` when the ore is unpriced and its remainder is left out: the value is a lower bound) and `remainder_units` (units left over after whole portions) and `price_form` (`compressed` when the ore row is priced at its compressed form, `ore` when at the raw ore, empty when unpriced). The `(residue)` rows and the two rate rows leave them empty. Clicking Export is the gesture the app needs to open the save dialog.

### What is not verified

These are decisions made without a real log line to check, and they are the first places to look when a number seems off:

- A critical hit on ice. The ore critical (`Critical mining success! You mined an additional N units of <ore>`) is verified; on ice it has not been seen, so ice crits may not count.
- Gas. The gas types are in the table and the plugin counts gas lines when the log has them, but no real gas harvesting line has been captured.
- Stop-line punctuation. A stop line ends mining at once; if the game's punctuation differs from what the parser expects, the line is not read and the interval ends by its tail instead (a little later, never lost).
- The current hold-full line. The wording was seen in an older log; whether the current client prints the same is not confirmed.
- Ore names. The table uses the SDE spelling, which is what the log prints, such as `Veldspar II-Grade`. An ore the game names differently counts as an unknown ore (units only, no ISK). Moon ore ids 92565-92568 were renamed (now Flawed Raspite, Flawed Polycrase, Flawed Moissanite, Flawed Kangite); X-Grade log lines resolve to ids 97559-97562 and Z-Grade to 96286, 96288, 96289, 96290.
- Reprocessed value, where to floor. The plugin floors each material over the whole stack; whether the game floors per portion is not confirmed (Veldspar x1000 would give 3620, not 3625).
- Whether the remainder returns unchanged in the game, and whether the T2 rig covers moon ore.
- The layout at a narrow width (480 px and below) has not been looked at in a render.
- The SDE build number of the dump behind the yield table (only its Last-Modified date, 2026-12-17, is known).

The capture asks (what to record in game to settle these) are in docs/platform-notes.md, "Mining Ledger".

Linux and Windows: nothing platform specific; the Gamelog folder is the app's (see "Game events" in docs/user-guide.md). The GUI test step runs on Linux and Windows against a fake EVE; the plugin has not met a real client on Windows.

## Test mode

`./test.sh --only miningledger-plugin` runs the plugin in the real host (a rebuild from lines written before it opens, then two clients mining at a 4 s cycle for 4 minutes against a served price, ISK/h compared with a computed value). It needs a display and takes about 5 minutes. `./test.sh --only miningledger-market` installs, updates and uninstalls the plugin through the Marketplace pages of the real main window against a fake release server.
