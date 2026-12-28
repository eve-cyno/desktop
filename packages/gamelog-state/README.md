# gamelog-state

Pure TypeScript state machines over the typed game events of `eveCyno.gamelog` (plugin API 1.2.0). The multi-client plugin vendors `src/` at build time. The sources import only relative modules and types from `@eve-cyno/plugin-api`: no Node, no host.

Build and test (uses the app's TypeScript):

    node packages/gamelog-state/scripts/build.mjs
    node --test 'packages/gamelog-state/build/test/*.test.js'

`src/time.ts` holds the log-time base: `LagTracker` estimates the lag between a log line's time and its arrival and gives "now" in log time.

`src/mining.ts` holds `MiningTracker`: volleys, the learned cycle, tolerance and grace, and the `learning`, `active`, `late`, `stalled`, `stopped` and `abandoned` states. It errs towards `learning` and `active`: a false "mining stalled" is the failure to avoid. Its `MINING` values are tuned on `test/fixtures/mining-2026-10.json` (timings only: seconds and codes, no names).

`src/status.ts` holds `CharacterState`, the reducer the plugins use: it feeds the three trackers above, turns them into a `StatusView` (chips in priority order, frame level, `late`) and reports the rising edges of alert and attention chips with `take()`. Events with `replay: true` build state but never raise a transition. All chip times are log time. `view()` or `take()` must be called at least once a second. Chips whose phrases are unverified (`VERIFIED`) stay off unless `unverified` is set; in v1 every chip is verified.

Times in a `StatusView` are log time. `CharacterState.lagMs()`, `toPc(logMs)` and `toLog(pcMs)` convert to and from this PC's clock (offset 0 before the first live event). Before that event a view is as of the newest replayed event. Notifications come from `take()`, never from `frame`.

Holds: `StateOptions.holdMs` (`HoldId`: tackled, attack, jammed, miningStopped, miningStalled, repaired; `HOLD_IDS`) sets how long each chip stays, in ms of log time. Without options the engine keeps `HOLD_DEFAULT_MS`: tackled 12 s and jammed 20 s from the last scramble, disruptor or jam line (a changed value applies to a flag still running; a chip that already ended stays ended when its hold is raised), attack and repaired 0 (they end with their state), mining stopped and stalled 10 min (the abandon time). Under attack stays for its hold after the last damage line seen while the window was hot (later sub-threshold damage does not extend it); Being repaired for its hold after the last remote rep line; the mining chips clear at their start plus the hold. `CombatSnapshot` gains `lastDamageIn` and `lastRepIn`.
