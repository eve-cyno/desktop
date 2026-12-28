# Route to ESI waypoints: design

This is the design of "Send to EVE": the map plugin puts a found route into the game's autopilot. It is a record of how the feature was designed.

Date 2026-11-03. Plugin `dev.evecyno.map`, host plugin API 1.8.0. Status: draft as written before the build. **(decided)** marks a requirement that was given; everything else is a design choice and is listed again in section 9.

## 1. Intent

The Route panel of the map finds a gate route. Today the user then flies it by hand, or copies system names into the game. The goal is one button that puts the route into the game's autopilot, for one character, several characters, or a whole character group (multiboxing is the main use: three or four clients that must all go to the same place).

Why it is a feature of its own: a second ESI write needs a new host API version (1.8.0), a new scope in the map manifest (`esi-ui.write_waypoint.v1`), and re-consent plus re-authorisation of every character. Those are visible to the user and cannot be a side effect of a map polish commit.

## 2. Goals, non-goals, anti-goals

Goals
- "Send to EVE" in the Route panel for the route on show.
- Targets: one or more characters, or a character group. One user click is one gesture for the whole batch.
- Default: send the **destination only** **(decided)**. Option: send every system of the route as a waypoint **(decided)**.
- "Use route of X": reuse the route the map last sent to another character **(decided)**. ESI cannot read a character's autopilot route, so the map remembers what it sent.
- Partial failure is shown per character, never hidden: "Alt 2 needs re-authorisation" next to the ones that worked.

Non-goals
- Reading the autopilot route of a character (ESI has no such endpoint).
- Sending routes from other plugins' layers (Intel keeps its own `esi.setWaypoint`, unchanged).
- Jump bridges in the autopilot. The game's autopilot does not use the user's bridge network; "every system" waypoints make it follow the same systems, bridge hops included, only as far as the game's own route between two waypoints does.
- Any other ESI write. `esi.setWaypoints` is the second and last write, and it is still not a general POST.

Anti-goals (a technically working result that is a failure)
- A send that happens without a click in the map's own main page.
- A batch that silently skips a character or half-sends a character's route.
- Any new scope prompt that appears before the user has asked to send anything. The scope is in the manifest from the UI commit on, so the re-consent happens once, at update.

## 3. Constraints (checked in the code)

- `esi.setWaypoint` exists since API 1.6.0 (`host/src/hostapi/methods.ts`): main page only, a gesture credit held (`mainCredits.has`) and spent (`consume`) only after the character, manifest and token-scope checks passed. cynod's broker (`cynod/internal/broker/broker.go` `SetWaypoint`) owns the scope check and the POST to `/ui/autopilot/waypoint`.
- A gesture credit lasts 1000 ms and the plugin holds at most 4 (`host/src/gesture.ts`). So a batch must be one credit, not one per call, or four characters with two hops each would fail on the second.
- Host API is 1.7.0 now (`HOST_API` in `host/src/manifest.ts`; `characters.portrait`). The snapshot rule: `packages/plugin-api/api/1.7.0.d.ts` is frozen and pinned by sha in `selftest-freeze.ts`; 1.8.0 adds a new snapshot.
- Plugin storage values are at most 1 MiB; the store is quota-limited.
- `characters.groups()` already narrows groups to the characters the plugin may see. A plugin never learns a character it may not see.
- Map manifest today: `permissions.esi: ["esi-location.read_location.v1"]`, `engines.eve-cyno-api: ^1.7`.
- Tests run as single checks in a memory-capped scope.

## 4. Host API 1.8.0: `esi.setWaypoints`

```ts
setWaypoints(params: EsiWaypointsParams): Promise<EsiWaypointsResult>;

interface EsiWaypointsParams {
  characterIds: number[];            // 1..20, unique, positive integers
  destinationIds: number[];          // 1..50, positive integers, in the order to visit
  clearOtherWaypoints?: boolean;     // default false; applies to the FIRST destination of each character only
}
type EsiWaypointsResult = Array<
  | { characterId: number; ok: true }
  | { characterId: number; ok: false; code: 'not_permitted' | 'rate_limited' | 'unavailable' | 'failed'; message: string; sent: number }
>;                                    // one entry per characterId, in the order given
```

Behaviour
1. Same gates as `setWaypoint`: main page only; every character must be visible to the plugin, else the **whole call** is `not_found` (the same answer as for an unknown character, so the call tells nothing about characters the plugin may not see); the manifest lists the scope, else `not_permitted` for the whole call.
2. Param errors (`bad_params`) and the above are checked before the gesture credit is touched, so a wrong call keeps the click. Exactly **one** credit is consumed, after all whole-call checks pass and before the first ESI call.
3. Per character, in order: for each destination, one cynod `esi.setWaypoint`. The first has `clearOtherWaypoints` as given, the rest have it `false`; `addToBeginning` is always `false` (appending in order is what a route is). A character whose token lacks the scope (known from `vault.list`) is not sent at all and gets `{ok:false, code:'not_permitted', message: '...re-authorise it', sent: 0}`.
4. The first failing call of a character stops that character (`sent` says how many waypoints reached the game, so the UI can say "2 of 5 sent"), and the loop goes on with the next character. A failure of one character never fails the call.
5. Characters run one after the other, not in parallel, so the host never has 20 concurrent writes to ESI. Total calls are capped: `characterIds.length * destinationIds.length <= 200` (`bad_params` above that).
6. The time limit is per cynod call (`CALL_LIMITS['esi.setWaypoint']`, 30 s each); the dispatcher has no total limit per method, so the batch needs no new limit entry (checked in `registry.ts` while building: the first draft of this spec planned one).
6a. (Added after review.) cynod gives a plugin 20 ESI tokens per character, refilled at one a second, so a long route spends them at once. The host waits 1.1 s and tries a `rate_limited` waypoint again, at most twice per waypoint; a route of 50 hops takes about 30 s per character. The panel shows "Sending…" meanwhile.
7. No new data leaves the machine: ids only, to ESI, through the existing broker.

`setWaypoint` (1.6.0) stays as it is. Intel keeps using it.

Capability and docs: `caps.features.esi` stays one feature; `preload-plugin.ts` lists `setWaypoints` under `esi`; README of `packages/plugin-api` gets the 1.8.0 line; `surface.ts` type test gets a call.

## 5. Map plugin

### 5.1 Pure logic (no board needed)

- `logic/waypoints.ts`: `waypointPlan(path, hops: 'destination' | 'every')` turns the found path (system indices, from..to) into destination ids. `destination`: `[to]`. `every`: every system after the start (index 1..n); more than 50 systems is refused with a reason, never cut (a half route is the anti-goal). A route with fewer than 2 systems yields nothing.
- `logic/sentroutes.ts`: the store of what was last sent per character: `{ characterId -> { from, to, mode, avoid, useJb, hops, at } }` (system ids, small). `record(store, ids, entry)`, `forget(store, existingCharacterIds)` (drops characters the plugin no longer sees), `pick(store, characterId)`, cap 100 characters, `parse(raw)` that ignores anything malformed (storage is plugin-owned but old versions must not break a new one). Lives in plugin storage under one key (`sentRoutes`).
- `logic/sendresult.ts`: turns the `EsiWaypointsResult` plus the character names into the lines the panel shows ("Hophib: 5 of 5", "Alt 2: needs re-authorisation", "Alt 3: 2 of 5 sent, rate limited").

### 5.2 UI (needs the board)

Added to the Route panel, below the rows, visible once a route is on show (see the board):
- **Send to EVE** split button: main part sends with the saved targets; the arrow opens the target picker.
- Target picker: a list of characters with checkboxes and, above it, the user's groups as chips that tick their members. Remembered in the map's prefs.
- A switch "Every jump as a waypoint", off by default **(decided)**; remembered.
- Result list under the button, one line per character, kept until the route changes or Clear route.
- "Use route of" menu: characters that have a stored route; choosing one fills From, To, mode, avoid list, bridges switch and the hop switch and finds the route (not a send).
- States: no characters granted; no character has the scope (button explains and points to Characters); scope missing for some (those rows say so); route too long for "every jump" (the switch is off and says why); no gesture (cannot happen from a click, but the host error is mapped to a line).

### 5.3 Manifest and consent

`plugin.json`: `permissions.esi` gets `esi-ui.write_waypoint.v1`; `engines.eve-cyno-api` becomes `^1.8`. The host's consent flow for a changed permission list and the per-character re-authorisation are the existing ones (`esi-scopes.json` and `scope-labels.json` already know the scope; the Intel work in 1.6.0 added the label). A character that has not granted the scope is not broken: only its row in the send result says so.

## 6. Data and privacy

- Sent routes hold system ids and options, no names, no positions. Stored in the map's plugin storage on the machine, never sent anywhere.
- The send goes plugin -> host (ids) -> cynod -> ESI. The plugin never sees tokens.

## 7. Tests

- Host: selftest-hostapi checks `D-waypoints-*`: no gesture, one credit for a batch of many calls, credit kept on `bad_params`, order of the cynod calls, `clearOtherWaypoints` only on the first destination, `addToBeginning` false, scope missing for one character gives a per-character entry and the others still go, unknown or unseen character fails the whole call, manifest without scope, cap of 200, a failure in the middle stops that character only, results in input order. Freeze and manifest selftests for the 1.8.0 snapshot and the 1.7.0 pin.
- Plugin API: `surface.ts` type test; `selftest-namespaces` method list.
- Map unit tests: `waypointPlan` (destination, every, bridge hop path, 50 limit, path of one system), `sentroutes` (record, cap, forget, malformed storage), `sendresult` lines.
- Map plugin e2e (`testmode-mapplugin.ts`) for the panel: once the board is final, with the host test double of `esi.setWaypoints`.
- Run order: single checks only, `systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout <s> <cmd>`.

## 8. Order of work

1. Spec, board, plan. The board is final before the UI is built.
2. Host API 1.8.0 and its selftests. No board needed.
3. Map pure logic and unit tests. No board needed.
4. After the board is final: manifest, panel, prefs, e2e, docs.
5. Review of the whole diff before any merge.

## 9. Design choices

1. Result per character instead of all-or-nothing, with `sent` counts.
2. Limits 20 characters, 50 destinations, 200 calls.
3. `clearOtherWaypoints` applies to the first destination only; `addToBeginning` is never used.
4. Unseen or unknown character fails the whole call (`not_found`); a missing scope is per character.
5. "Every jump" with a route over 50 systems is refused, not shortened.
6. Characters are sent one after the other.
7. The scope goes into the manifest with the UI commit, not with the host commit, so no build between them asks for re-consent without a button to use it.
8. Groups are resolved in the plugin (`characters.groups()`), the host method takes ids only.
9. Sent routes are kept for 100 characters at most and forgotten for characters the plugin no longer sees.
10. The old route-of-X entry stores the search inputs (ends, mode, avoid, bridges), not the path, so reusing it re-finds the route with today's bridge network.

11. The panel sends with `clearOtherWaypoints: true`: a route sent from the map replaces the autopilot of the character, so sending twice gives the same route. (The API default stays false.)
12. No pre-send knowledge of which characters lack the scope: `characters.list()` has no scopes, so "needs re-authorisation" shows in the result lines only. Board 6's "no character has the scope" state therefore cannot appear before a send.
13. The plugin also treats characters x waypoints over 200 as "every jump off" (the host would refuse the call), with the reason on the switch.
14. A route over 50 systems with the every-jump switch on goes as its destination; the switch shows off with the reason and keeps the saved choice.

## 10. Open questions

- Is 50 waypoints enough for "every jump" (the longest gate route in New Eden is about 80 jumps)? If not: raise the cap (the game accepts more) or allow splitting at a lower security band.
- Should "Send to EVE" send the route as found (path) or only the ends when "destination" is chosen, if the in-game autopilot preference (shortest / safer) differs from the map's mode? The design sends the ends and says so in the board; the user switches on "Every jump" when they want the map's path exactly.
