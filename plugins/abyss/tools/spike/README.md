# Abyss spike scan tool

Read-only Node tool for the Abyss overlay spikes.
It writes nothing and prints no file name, character id, pilot name, ticker or entity text. Raw logs and pastes never enter a
repository. The player runs it; the output is codes, seconds and indices only.

## Usage

PowerShell (Windows):

```
node scan-abyss.mjs --logs "$env:USERPROFILE\Documents\EVE\logs\Gamelogs" --dates 20261121,20261122 --pastes "$env:USERPROFILE\Documents\abyss-pastes" --align
node scan-abyss.mjs --pastes "$env:USERPROFILE\Documents\abyss-pastes"
node scan-abyss.mjs --wording --logs "$env:USERPROFILE\Documents\EVE\logs\Gamelogs" --dates 20261121
```

Files are picked by the `YYYYMMDD_` name prefix. If OneDrive redirects Documents, the path is under `%OneDrive%\Documents`
(check where EVE's "Gamelogs" folder really is). Paste times are file modification times from the PC clock, the log times are
EVE time (UTC): sync the PC clock first (`w32tm /resync`), or `--align` offsets are off by the clock error.

## Output

- `F <n>`: session file number `n` (sorted by name; the name itself is never printed; with `--align`: `F <n> <seconds>`, the file's
  first line relative to the earliest session or paste, to line logs up with pastes).
- `L <tokens>`: one line per file, space-separated `<seconds since the file's first line>:<code>[:<npc>]`.
  `<npc>` is the index in `npc-table.json` (the 119 SDE NPC names of `abyss_data.json`), or `?` for a player, structure, drone or
  unknown name.
- Codes: `DI DO` damage in/out, `MI MO` miss, `NI NO` neut, `SI SO` nos (SO = we drain: "drained from"), `WI WO` warp scramble or
  disruption, `JI JO` jam, `RI RO` remote rep, `JUMP`, `UNDOCK`, `T` a `deactivates` or `designated object` line, `N` other notify/None/question/hint/info line, `O` anything else.
- `P <room> <seconds> <bytes> <rows> <columns>` per paste `.txt` (rooms numbered by file modification time; seconds since the first
  paste; columns = most tab-separated cells in any row), then `PN <room> <npc indices...>` (one per matched row, any cell equal to
  an SDE name). Other rows are only counted in `<rows>`.
- `--wording`: unknown `(notify)` and `(None)` lines (including `T`, `deactivates` and `designated object` lines), deduplicated,
  `<count>\t<text>`, at most 40 lines (the rest is counted on stderr). Redacted: tags, `<url=showinfo:...>` links, digits (`#`),
  every Listener of every scanned file (whole name, each name word, any case), `[TICKER]` forms with up to 3 preceding words,
  `Ship // Name CORP /` forms, and SDE NPC names (`<npc>`). A line that still holds a Capitalised word outside a small known list
  starts with `!`.
  **NOT redacted:** names of players who are not a Listener and carry no ticker, corporation and alliance names, system, station and
  constellation names, ship and module names, anything else free text. Read every line before passing anything on.

SO/SI (nos) mappings are VERIFIED per `cynod/internal/gamelog/phrases.go` (NosIn, NosOut). Only the neut "by" form
(`NeutIn.by`) is UNVERIFIED; incoming neuts are otherwise told by the line colour.

## Regenerate the table

```
node gen-npc-table.mjs ../../../../../eve-cyno-data/abyss/abyss_data.json > npc-table.json
```

## Tests

`node --test plugins/abyss/tools/spike/test/*.test.mjs` (synthetic fixtures with invented pilots).
