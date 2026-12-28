# Route to ESI waypoints Implementation Plan

This is the implementation plan for "Send to EVE" in the map plugin (the found route goes to the game's autopilot). It is a record of how the feature was built.

**Goal:** The map's Route panel sends the found route to the game's autopilot for one or more characters, through a new host method `esi.setWaypoints` (plugin API 1.8.0).

**Architecture:** The host loops the existing cynod `esi.setWaypoint` per character and per destination under one gesture credit and returns one result per character. The map plugin keeps pure logic (route to destination ids, last-sent store, result lines) apart from the panel glue; the panel waits for the final design board.

**Tech Stack:** TypeScript (host selftests run with the Electron test harness, plugin unit tests with `node --test`), Go cynod unchanged.

**Spec:** `docs/superpowers/specs/2026-11-03-dp2-route-esi-design.md`. Board: `plugins/map/design/board-route-esi-2026-11-03.html`.

## Global Constraints

- Plugin API after this plan: `HOST_API.version` `1.8.0`; `packages/plugin-api/api/1.7.0.d.ts` stays byte-identical and gets a pinned sha in `host/src/selftest-freeze.ts`.
- `esi.setWaypoints` limits: `characterIds` 1..20 unique positive integers; `destinationIds` 1..50 positive integers; `characterIds.length * destinationIds.length <= 200`.
- One gesture credit per batch, consumed only after every whole-call check passed.
- `clearOtherWaypoints` applies to the first destination of a character only; `addToBeginning` is always `false`.
- Unseen or unknown character: whole call `not_found`. Missing manifest scope: whole call `not_permitted`. Missing token scope: per-character entry.
- `esi.setWaypoint` (1.6.0) is unchanged; Intel keeps using it.
- Map manifest scope and `^1.8` engine move with the UI task only (the user's re-consent happens once).
- Test runs are single checks under a memory cap: `systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout <seconds> <cmd>`.

## Failure modes to test

- A character removed from the vault between pick and send: its entry fails, the others still go (test in Task 1).
- The same character id twice in `characterIds`: `bad_params`, no credit spent (Task 1).
- A failure in the middle of one character's route: `sent` counts waypoints that reached the game, later characters continue (Task 1).
- A route of one system, or a path with a bridge hop, in `waypointPlan` (Task 2).
- Corrupt or old `sentRoutes` storage: ignored, never throws (Task 2).

---

### Task 1: Host `esi.setWaypoints` and API 1.8.0 (no board needed)

**Files:**
- Modify: `host/src/hostapi/methods.ts` (new method next to `esi.setWaypoint`, ~line 188), `host/src/preload-plugin.ts:137` (`esi.methods`), `host/src/manifest.ts` (`HOST_API` to 1.8.0), `host/src/selftest-hostapi.ts`, `host/src/selftest-freeze.ts`, `host/src/selftest-manifest.ts`, `host/src/selftest-namespaces.ts`, `host/src/hostapi/fakecynod.ts` (only if the fake needs a scripted failure per character)
- Create: `packages/plugin-api/api/1.8.0.d.ts` (copy of `1.7.0.d.ts` plus the new types)
- Modify: `packages/plugin-api/src/index.ts`, `packages/plugin-api/package.json` (1.8.0), `packages/plugin-api/README.md`, `packages/plugin-api/test/surface.ts`
- Precedent to copy the touch list from: the commit that added API 1.7.0 (`feat(api): characters.portrait (1.7.0)`)

**Interfaces:**
- Produces: `EsiNamespace.setWaypoints(params: EsiWaypointsParams): Promise<EsiWaypointsResult>`, with
  `EsiWaypointsParams = { characterIds: number[]; destinationIds: number[]; clearOtherWaypoints?: boolean }` and
  `EsiWaypointsResult = Array<{ characterId: number; ok: true } | { characterId: number; ok: false; code: 'not_permitted' | 'rate_limited' | 'unavailable' | 'failed'; message: string; sent: number }>`.

- [ ] **Step 1: Write the failing selftests** in `host/src/selftest-hostapi.ts` after the `D-waypoint-*` block, same fixtures: `D-waypoints-no-gesture` (`not_permitted|no user gesture`, no cynod call), `D-waypoints-one-credit` (one gesture, 2 characters x 3 destinations gives 6 cynod `esi.setWaypoint` calls and the next call has no credit), `D-waypoints-order-and-flags` (per character the calls go in destination order, `clearOtherWaypoints` true only on the first when asked, `addToBeginning` false on all), `D-waypoints-bad` (empty lists, duplicate character id, 21 characters, 51 destinations, 201 calls, non-integer id, unknown field: all `bad_params` and the credit is still held), `D-waypoints-unseen` (character outside the grant: whole call `not_found`, no cynod call, credit held), `D-waypoints-no-manifest-scope` (`not_permitted`), `D-waypoints-token-scope-per-character` (vault row without the scope gives `{ok:false, code:'not_permitted', sent:0}` while the other character is `ok:true`), `D-waypoints-mid-failure` (cynod handler throws `rate_limited` on the 2nd call of character A: A is `{ok:false, code:'rate_limited', sent:1}`, B still `ok:true`), `D-waypoints-result-order` (results follow `characterIds`), `D-waypoints-main-page-only` (overlay page: `not_permitted`).
- [ ] **Step 2: Run** the hostapi selftest under the memory cap (find the exact command in `scripts/` or `package.json`, `selftest-hostapi`); expect the new checks FAIL with an unknown method.
- [ ] **Step 3: Implement** `esi.setWaypoints` in `methods.ts`: `pick` validates params (field whitelist, limits in Global Constraints); `run` order is main page, `allows` for every character (else `not_found`), `mainCredits.has`, one `vault.list` call, manifest scope, then `consume` once, then the loop. Per cynod error map `code` to the result codes; any other error is `failed`. No new time limit: each cynod call keeps its own.
- [ ] **Step 4: Add the API surface**: copy `1.7.0.d.ts` to `1.8.0.d.ts` and add the types and method with the doc comment of the spec section 4; `index.ts` re-exports; bump `package.json`, `HOST_API`, `PA-version`, `M-host-api` and the caps check in the selftests; pin the 1.7.0 sha in `selftest-freeze.ts` (compute with `sha256sum` on the LF file); add `setWaypoints` to `preload-plugin.ts` `esi.methods` and to `selftest-namespaces.ts`; one call in `packages/plugin-api/test/surface.ts`; one README line.
- [ ] **Step 5: Run** the hostapi, freeze, manifest and namespaces selftests and the plugin-api type check, each alone under the memory cap; expect all PASS, none skipped.
- [ ] **Step 6: Commit** `feat(api): esi.setWaypoints, several characters and destinations under one gesture (1.8.0)`.

### Task 2: Map pure logic (no board needed)

**Files:**
- Create: `plugins/map/src/logic/waypoints.ts`, `plugins/map/src/logic/sentroutes.ts`, `plugins/map/src/logic/sendresult.ts`
- Test: `plugins/map/test/waypoints.test.ts`, `plugins/map/test/sentroutes.test.ts`, `plugins/map/test/sendresult.test.ts` (follow the existing test files in `plugins/map/test/` for runner and imports)

**Interfaces:**
- Produces:
  - `waypointPlan(u: Universe, path: readonly number[], hops: 'destination' | 'every'): { ok: true; ids: number[] } | { ok: false; reason: 'no_route' | 'too_long' }` (`ids` are system ids; `every` is `path[1..]`, more than `MAX_WAYPOINTS = 50` is `too_long`; fewer than 2 systems is `no_route`).
  - `interface SentRoute { from: number; to: number; mode: RouteMode; avoid: number[]; useJb: boolean; hops: 'destination' | 'every'; at: number }`; `type SentRoutes = Record<string, SentRoute>` keyed by character id as string.
  - `recordSent(store: SentRoutes, characterIds: readonly number[], entry: SentRoute): SentRoutes` (cap `MAX_SENT = 100`, oldest by `at` dropped); `forgetSent(store: SentRoutes, visible: ReadonlySet<number>): SentRoutes`; `parseSent(raw: unknown): SentRoutes` (drops malformed entries, never throws).
  - `resultLines(results: EsiWaypointsResult, names: ReadonlyMap<number, string>, total: number): { kind: 'ok' | 'partial' | 'failed'; text: string }[]` (text as in board 3: `sent`, `2 of 5 sent, ESI is busy. Send again.`, `needs re-authorisation`).

- [ ] **Step 1: Write the failing tests**: `waypointPlan` destination (`[to]`), every (path without start), path of one system (`no_route`), 51 systems with `every` (`too_long`), 51 systems with `destination` (ok); `recordSent` overwrites a character, caps at 100 and drops the oldest; `forgetSent` removes invisible characters; `parseSent` of `null`, a string, an entry with a bad field, a valid entry; `resultLines` for all-ok, a `sent: 2` rate-limited entry (`2 of 5 sent`), a `not_permitted` entry with `sent: 0` (`needs re-authorisation`).
- [ ] **Step 2: Run** `npm --prefix plugins/map test` restricted to the three files under the memory cap; expect FAIL (modules missing).
- [ ] **Step 3: Implement** the three modules from the signatures above. No DOM, no host calls.
- [ ] **Step 4: Run** the three files, then the whole map unit suite once; expect PASS.
- [ ] **Step 5: Commit** `feat(map): waypoint plan, sent-route store and result lines (pure logic for Send to EVE)`.

### Task 3: Panel, prefs, manifest, e2e (waits for the final board)

**Files:** `plugins/map/src/pages/route-view.ts`, new `plugins/map/src/pages/send-view.ts`, `plugins/map/src/app/prefs.ts`, `plugins/map/src/app/app.ts` (storage key `sentRoutes`), `plugins/map/plugin.json` (`permissions.esi` gets `esi-ui.write_waypoint.v1`, `engines.eve-cyno-api` `^1.8`), `plugins/map/test/manifest.test.ts`, `plugins/map/test/testmode-mapplugin.ts`, the map CSS, the test host's `esi.setWaypoints` double.

- [ ] **Step 1**: once the board is final, split into steps per board (1 panel, 2 picker, 3 results, 4 every jump, 5 use route of, 6 edge states). Each gets a testmode check `MPL-send-*` against the test host double.
- [ ] **Step 2**: manifest and consent change in the same commit as the first visible button.
- [ ] **Step 3**: run only the new `--only=MPL-send-*` checks, then `MPL-os-input` untouched; commit per board.

### Task 4: Docs and review (after Task 3)

- [ ] Map README section "Send to EVE", user guide line (`docs/user-guide.md`), `docs/platform-notes.md` if the gesture rule is mentioned there.
- [ ] One review of the whole change; fix findings in separate commits.

## Self-review

Spec coverage: section 4 is Task 1, 5.1 is Task 2, 5.2 and 5.3 are Task 3, section 7 tests are spread over Tasks 1-3, section 6 needs no code beyond the store in Task 2. Names match across tasks (`EsiWaypointsResult` is used in `resultLines`). The plan is shorter than the spec.
