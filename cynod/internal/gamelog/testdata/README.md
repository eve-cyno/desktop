# gamelog test fixtures

All fixtures are synthetic: hand-written from the documented formats, with
obviously fake characters (Test Pilot Alpha/Bravo, IDs 90000001/90000002) and
NPC names. No real player data.

Format sources:

- apettey/multi-box, `docs/LOG-FORMATS.md` (file naming, header, UTF-8 vs
  UTF-16LE with a BOM before every appended chat line, combat line shapes):
  https://github.com/apettey/multi-box/blob/main/docs/LOG-FORMATS.md
- EVE University wiki, "EVE logs" (log locations, log families):
  https://wiki.eveuniversity.org/EVE_logs

Wordings the sources do not confirm (hull/capacitor remote reps, incoming
neut, residue, some mining stop lines) are marked
UNVERIFIED in `wording.go`; the fixture lines for them are our best guess and
must be checked against real logs with `cynod logs tail`.

Files:

- `Gamelogs/20260828_160148_90000001.txt` - header with Listener, combat and mining lines.
- `Gamelogs/20260828_170000_90000002.txt` - header without a Listener line (old format).

## Real-shape fixtures (2026-10-29 scan)

`Gamelogs/20261025_181500_90000003.txt` (a mining session: strip miners on a
60 s cycle, two critical successes, a compress line (MiningCompress), cargo full, a depleted
asteroid, undock and jump) and `Gamelogs/20261025_190000_90000004.txt` (a
combat session: NPC damage in with all five hit qualities, misses, drone
damage out, a scramble at the listener, a red NPC neut, remote shield out to a
player and to a structure) take their tag layout and wording from the shapes
seen in a scan of real Gamelogs on 2026-10-29. Every name, ticker, system and
number is invented; no raw line was copied. Listeners are Test Pilot Charlie
and Test Pilot Delta.

## Capture of 2026-10-29, part 1

Player damage in and out (paren form `Name[TICKER](Ship) - Weapon - Quality`),
nosferatu in and out, and warp scramble out and in with the listener as `you`
were played in the capture and match the parser; those phrases are VERIFIED in
`phrases.go`. The cases in `parse_test.go` use invented names. Not yet seen
stay UNVERIFIED: player neut in/out, jam in/out, hull and capacitor reps, dock.

## Capture of 2026-10-29, part 2

Remote shield and armor reps in and out (dash form
`N remote shield boosted to|by Name[TICKER] - Ship - Module`, also amount 0)
match the parser; `RemoteRep.shield.out`, `RemoteRep.armor.out`,
`RemoteRep.in.shield` and `RemoteRep.in.armor` are VERIFIED. Hull and capacitor
reps stay UNVERIFIED.
