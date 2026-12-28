# Abyss game-log spike and overview copy spike

Date of the flight: 2026-11-23. Scope: ONE Abyssal run, three rooms, Windows, one client, English client. This is a reduced
spike: the wider one (three runs over two weathers and tiers 1 to 3) was not flown. Every finding below is "seen in one run". Tier and weather are not known to this note, and nothing here says whether other
tiers or weathers differ.

Input: the output of `plugins/abyss/tools/spike/scan-abyss.mjs --logs Gamelogs --dates 20261123 --pastes <paste folder> --align`: codes, seconds and indices into the 119-name SDE NPC table only, no names. Ground truth for rooms 1 and 2
comes from two overview screenshots taken during the run (room 1 at 20:11:01 UTC, room 2 at 20:14:17 UTC), read by SDE
type. Room 3 has no screenshot. The main client file in the scan is `F 14` (896 tokens). The file name, character id and every
entity text stay out of this note.

Code reminder (scan tool README): `MI` = a miss against us, `MO` = our miss, `DI` = damage to us, `DO` = damage we deal, `NI` = neut
in, `N` = a notice line, `T` = a target or module line, `JUMP` = a jump line. The number after the code is the NPC index in the table.
This run shows no `WI`, `JI`, `SI` or `RI` lines.

## The overview copy did not work in this run

The three pastes are empty: `P 1 346 0 0 0`, `P 2 355 0 0 0`, `P 3 362 0 0 0` (aligned modification time in seconds, bytes, rows,
columns). The pilot reports that Ctrl+A does not select overview rows. The modification times are within 16 s of each other and about
380 s before room 1's first combat (739 s aligned), while the rooms start 193 and 210 s apart: the files were saved before the run, not
one per room. So the pilot's report is the only evidence, and it covers Ctrl+A only. No overview text exists to measure: no columns, no
row count, no size against the host's 16 KiB clipboard cap.

Verdict: the overview clipboard path is not usable as planned (one client, one run). Other ways to select rows were not tried. The
tracker does not use an overview paste; it does not need one, see the counts below. The screenshots (196 s apart, first combats 193 s apart)
were taken at room starts, so the counts below are compared at full strength.

## What the game log records

1. No jump line inside the Abyss. The three `JUMP` lines (182, 224 and 254 s) are the travel before the filament. Entering the Abyss
   writes no line either (nothing from 254 to 737 s), so the seconds from room arrival to first combat cannot be answered
   from the log. Nothing in the scan marks the move from one room to the next.
2. Room-start marker: undecided without the notice wording. The `N` lines near the room starts:

   | room | first combat | `N` lines near it |
   |---|---|---|
   | 1 | 737 s | none before it; `N` at 741 and 745 (+4, +8 s) |
   | 2 | 930 s | `N` at 930 and 934 (+0, +4 s) |
   | 3 | 1140 s | `N` at 1144 and 1149 (+4, +9 s) |

   No `N` line comes before the first combat, so no marker that precedes combat exists. But every room has exactly two `N` lines within
   0 to 9 s of its first combat, while the rest of a room has about 0.3 to 0.6 `N` lines per 10 s. That burst may be a room-start marker
   (it would tell a pause from a new room, and separate two rooms with the same NPC types) or module notices at combat start. Only the
   text tells. Next step: run `--wording` on the existing log (no new flight) and share only lines the pilot approves. A
   text that appears 3 or 6 times in `F 14` is the candidate. `--wording` prints deduplicated text with counts but no seconds, and only
   notify and none lines; if that stays unclear, a flag that prints the `N` wording within 10 s of each combat start decides it.
3. NPC types appear in the first seconds of combat:
   - room 1: first combat 737 s; Strikeneedle Tessella (104) and Sparkneedle Tessella (96) at 737, Striking Leshak (108) at 746
     (damage in), Blinding Leshak (15) at 746: 4 of 4 types by +9 s;
   - room 2: first combat 930 s; Devoted Smith (23) and Devoted Fisher (17) at 930, Devoted Knight (20) at 932: 3 of 3 types by +2 s;
   - room 3 (no screenshot): first combat 1140 s; Gazedimmer Tessella (54) and Spotlighter Tessella (97) at 1140, Bathyic Abyssal
     Overmind (8) first line at 1146: 3 types by +6 s, completeness unknown.
   The log gives the NPC type set of the two checked rooms within 9 s of the first combat.
4. Counts are in the log after all. The first reading was "types, not counts". But a room's first volley puts one line per NPC in the
   same second, so the number of identical weapon lines (`MI` plus `DI`, per type, per second) equals the NPC count of that type:

   | room | type | lines in the first volley | screenshot count |
   |---|---|---|---|
   | 1 | Sparkneedle Tessella (96) | 5 (MI at 737) | 5 |
   | 1 | Strikeneedle Tessella (104) | 1 | 1 |
   | 1 | Striking Leshak (108) | 2 (DI at 746) | 2 |
   | 1 | Blinding Leshak (15) | 1 | 1 |
   | 2 | Devoted Smith (23) | 3 (MI at 930) | 3 |
   | 2 | Devoted Fisher (17) | 2 | 2 |
   | 2 | Devoted Knight (20) | 2 (MI at 932) | 2 |

   Seven of seven types match. Support: each count repeats for three or more cycles (96: 5 at 737, 739, 741; 108: 2 at 746, 751, 756;
   23: 3 at 930, 935, 940), and counts drop as kills land (96 falls to 4 at 843). Caveats: count `MI` and `DI` together, because mixed
   volleys split across codes (type 96 at 863 s is 3 `MI` and 1 `DI`; type 23 at 975 s is 2 `MI` and 1 `DI`); `NI` lines are not weapon
   lines (type 23 neuts twice per cycle while 3 still deal damage); the rule is a lower bound, since an NPC that does not shoot in the
   first cycle does not appear; a type that stops firing is not proof it died (104 stops at 783 s but takes our fire at 886 to 894 s).
   Room 3 reads as Gazedimmer Tessella 2, Spotlighter Tessella 1, Overmind 1 by the same rule; not verified against a screenshot.
5. Room changes show as a combat gap and a new type set. Gaps: room 1 to 2: last combat 894 s, first line of room 2 at 930 s (36 s);
   room 2 to 3: 1079 to 1140 s (61 s). In all three rooms the longest pause inside a room is 5 s, so any threshold from 6 to 35 s
   separates the rooms of this run. The type sets of the rooms are disjoint (96/104/108/15, then 23/17/20, then 54/97/8). A gap alone
   is not a safe signal; a first line from an NPC type not in the previous room is stronger. Only two room changes in one run support
   this. Not covered: two consecutive rooms with the same type set; a pilot who leaves NPCs alive and so still takes fire after the
   exit is used (the gap shrinks to the transit time); a type that starts shooting late in the same room after a pause (here the
   Leshaks first fire at +9 s and the Overmind at +6 s). The last two are from game knowledge, not shown by the data.
6. Not tested: whether the cache, extraction nodes and conduit show in the scan (the `DO:?` lines at 812, 990, 1024 and 1163 s may be
   such objects, the scan cannot tell); a second client, a different tier or weather, Linux or Proton, other languages. The
   listener's own name is redacted by design in the scan, so the file cannot say which client was the main one beyond `F 14`.

## Verdict

- Game log: answered for one run, except the marker. The log gives each room's NPC types within 9 s and, with the first-volley rule, their
  counts; it has no jump line inside the Abyss and no pre-combat marker. The starting rule for a new room: a combat gap (threshold to
  be set in the tracker, 6 to 35 s fits this run) plus a first line from a type not seen in the previous room, with the hotkey or button to
  start a room overriding it.
- Overview: Ctrl+A on the overview gave nothing in this run. The tracker has no overview paste. The fallback (the user presses a
  button or a hotkey to start a room) stays.
- A `notice` event kind in the plugin API: OPEN. The two-line `N` burst at each room's first combat decides it, and only the
  `--wording` text can say what those lines are.
- Synthetic fixture for the tracker: `plugins/abyss/test/fixtures/run-2026-11-23.ts` (anchors proven by `plugins/abyss/test/fixture.test.ts`).
- Limits to carry into the tracker: one run (three rooms), one client, unknown tier and weather; the first-volley count and the new-type rule
  need a check on more runs.
