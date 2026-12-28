# Test runner: `--list`, `--only`, a working `--changed`, `--perf`, one flaky retry — Implementation Plan

This is the plan for the test runner's `--list`, `--only`, `--changed`, `--perf` and retry features in `test.sh`. It is a record of how they were built; where it differs from the code, the code is right.

**Goal:** A failing step can be re-checked in minutes (`--only`), `--changed` selects a subset on feature branches, the load-sensitive measurements leave the default run (`--perf`), and the four known-flaky GUI steps get one visible retry, so the 40-46 min suite runs once per merge instead of after every fix.

**Architecture:** `scripts/select-steps.mjs` stays the one step table: it gains `--list`, an `--only` dependency closure and a generic plugin rule. `test.sh` gets two sourced shell libraries with their own selftest, so flags, base choice, the step runner, the perf gate and the retry are tested with stub commands, never by running real steps: `scripts/test-args.sh` (flags, pure) and `scripts/test-steps.sh` (the step runner moved out of `test.sh`). `scripts/changed-paths.sh` gains the base choice and the last-green stamp.

**Tech Stack:** bash (sourced libraries), Node ESM (`select-steps.mjs`, selftests on `node:child_process`), git.

**Spec:** items 1-7 below, scoped on 2026-11-04. The facts this plan relies on, checked against the code of that day:
- `test.sh:39` defaults `CHANGED_BASE=main`; `scripts/changed-paths.sh:9-11` diffs `$base...HEAD` plus staged, unstaged and untracked paths; on a feature branch that is every file the feature branch touched.
- `scripts/select-steps.mjs:106-110`: the first path without a rule returns `mode: 'full'`; there is no rule for `plugins/fitmanager` or `plugins/assets`.
- `.gitignore:1` is `node_modules/`, which does not match the `host/node_modules` symlink of a worktree; no tracked path contains `node_modules`.
- Last full run on `main` (`tmp/test-logs/timings.tsv`, 2026-11-04 13:44): toolchain steps are cheap (`npm-ci` skip 0.004 s, `plugin-api-pack` 0.29 s, `build-host` 1.4 s, `dist-linux` 9.7 s); `map-soak` 125 s, `map-kwin-x11` 83 s, the three dpr reruns ~80 s each, `budget` 65 s, `budget-badges` 67 s (real desktop only).
- Failures over long runs with output: `ui-characters` 19, `multiclient-plugin` 11, `map-plugin-dpr2` 10, `quit-signals` 9, `budget-badges` 4, `budget` 3, `map-kwin-x11` 3, `map-plugin-dpr1.5` 2. `budget` failed on `cpu_pct=45.8` (limit 35) and `map-plugin-dpr1.5` on `MPL-frame-budget` while other test runs were active.

## Decisions

- **Item 1 (`--list`, `--only`).** `--list` prints `ALL_STEPS` of `select-steps.mjs`, one name per line, and exits before the memory cap, the lock and any file write. The table is put in run order (Task 2) except one pair: `plugin-miningledger-build`/`plugin-miningledger` run before `plugin-aichat-build` but stay listed after `plugin-intel`, because that table line is one a parallel branch edits (follow-up after that branch merges). `--only a,b,c*` runs the named steps (a trailing `*` is a prefix) plus what they need, both groups only as needed, headless unless `--desktop`; it is never a gate.
- **Item 2 (`--changed` base).** Default base: the commit `HEAD` named when this checkout's last green full run *started*, kept in `tmp/test-cache/last-green` (git-ignored, per checkout, written only by a full run with `fail=0` and `fixed-known=0`); with no usable stamp, `HEAD`. An explicit `--changed <ref>` keeps today's merge-base meaning. The stamp holds `HEAD` only, not the dirty tree: edits made during or after the run stay uncommitted or become commits after the stamp, so they are always counted. The one miss is a dirty edit present during the green run and later reverted (the tree is then `HEAD`, which never ran as such); accepted, because `--changed` is not a gate. A stamp naming a missing commit counts as no stamp. **Feature branch right after a commit:** no stamp (feature branches do not run the full gate before integration), base `HEAD`, a clean tree selects nothing: `MODE none`, exit 2, and the SELECTED line says why and names `--changed HEAD~1` and `--only`. Acceptable: `--changed` is the check of uncommitted work in progress; committed work is checked with `--changed HEAD~<n>` or `--only`. `--changed` and `--only` imply `--headless` when the GUI group runs; the new `--desktop` flag opts out (needed for `budget`, which skips under headless).
- **Item 3.** `.gitignore`: `node_modules` (no slash). `git ls-files` holds no path with `node_modules`, so no tracked file changes state.
- **Item 4.** A path `plugins/<name>/...` that no explicit rule covers selects `COMMON` plus, when `test.sh` has steps of that plugin, `TOOLCHAIN` and the steps named `plugin-<name>`, `plugin-<name>-*`, `<name>-plugin`, `<name>-plugin-*`, `selftest-<name>`, `selftest-<name>-*` (and `fake-eve` when one of them is in the fake-EVE block). A plugin with no steps (`fitmanager` today) selects `COMMON` only and the SELECTED line says to run its own node tests. The five explicit rules stay (map pulls intel, multiclient pulls the fake EVE). A plugin that ships bundled (named in `host/electron-builder.config.cjs`) must keep an explicit rule; the selftest enforces it.
- **Item 5 (`--perf`).** The failure counts and step timings support it for seven steps: `budget`, `budget-badges` (CPU/PSS measurements), `map-soak` (heap growth over a 2-min soak), `map-kwin-x11`, `map-plugin-dpr1.25`, `map-plugin-dpr1.5`, `map-plugin-dpr2` (the map suite again under other scales, whose frame budgets fail under load). `multiclient-e2e10` stays in the default run: it is functional (the MC10 checks and the demo leg), 34 s, with no recorded failure. The default full run and `--changed` print `SKIP <step>: the --perf tier (./test.sh --perf runs it)` and count `perf-tier=N`; `--only <perf step>` still runs it. `--perf` runs on the real desktop by default (where `budget` measures); `--perf --headless` runs the five that need no real desktop. Saving: about 7.5 min of a headless full run (`budget*` already skip there), about 9.5 min on the desktop, plus the reruns caused by load failures. **Merge gate decision:** the merge gate stays `./test.sh --headless --no-cache`, without `--perf`. `--perf` joins it only for changes that touched the measured areas. Proposed wording (README): "The merge gate is `./test.sh --headless --no-cache` once, after `git rebase main`. When the change touched `plugins/map/**`, `plugins/multiclient/**`, `tools/measure/**`, host code that draws windows, overlays or thumbnails, or a `--perf` step itself, `./test.sh --perf` runs too: on the real desktop, with no EVE client open and no other `test.sh` on the machine (`pgrep -af test.sh`). Before a release `--perf` always runs."
- **Item 6 (retry).** Kept, restricted to an allowlist: `ui-characters`, `multiclient-plugin`, `map-plugin-dpr2`, `quit-signals`. One retry, only after a FAIL that is not a timeout (exit 124), never after KNOWN-FAIL or FIXED-KNOWN. A pass on the retry prints `FLAKY <step>: ...` with the first reason, keeps the first log as `tmp/test-logs/<step>.try1.log`, counts in `flaky=N` (never in `pass=`) and does not fail the exit code; a second failure is one FAIL naming both reasons. `EVECYNO_NO_RETRY=1` turns retries off (for chasing a flake). Masking risk: a real intermittent regression in one of these four steps shows as FLAKY, not FAIL. Mitigation: the allowlist is four named steps pinned by the selftest (any change is a reviewed diff), FLAKY is printed and counted in every SUMMARY, and the merge-gate result must name each FLAKY step. Each of the four still needs its own fix.
- **Item 7.** Each task updates its own `test.sh` header line (the selftest fails if a flag the parser accepts is missing from `--help`); Task 10 rewrites README's test paragraph and the release checklist's gate lines.
- **Not in this plan:** `test.ps1`, a one-gate-at-a-time machine lock and GUI sharding.

## Global Constraints

- Every command except `./test.sh` runs with a memory cap, as `systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout <seconds> <cmd>`. `./test.sh` runs bare: it re-runs itself in its own 16G scope; never wrap it in a 2G scope, `EVECYNO_CAPPED`, `CPUQuota` or a `timeout` under 4200 s.
- While working, run focused checks only: the two selftests, `./test.sh --list`, `./test.sh --only <steps touched>`. The full gate is Task 11.
- English everywhere. Commits: conventional (`feat(test): ...`, `refactor(test): ...`, `docs(test): ...`), one per task.
- The regression test lands in the same commit as the change.
- Stay out of the hunks of the parallel branches (Pre-flight below). Never reformat or reorder `select-steps.mjs` lines 16, 21, 22, 26 or the `RULES` entries; never touch `test.sh` lines 262-300 or 740-750 except the one insertion after line 261 in Task 3.
- Selector importers: only `scripts/selftest-select-steps.mjs` imports `scripts/select-steps.mjs` (`grep -rn select-steps.mjs` to confirm before Task 2). 
- No task touches trust, signatures, archives, installer, updater, egress, product persistence or privacy.

## Pre-flight: conflicts with parallel branches (checked 2026-11-04)

`git merge` conflicts only when hunks overlap or touch; one unchanged line between them merges clean (checked on a scratch repo). Hunks of the parallel branches:
- The asset store branch: `select-steps.mjs` lines 16 (`SELFTESTS` + `store`, `storehost`), 22 (+ `store-core-build`, `store-core`), 26 (+ `store`); `test.sh` lines 268-273 (store-core build, the selftest loop) and an insertion after 742 (`store` GUI step).
- The assets plugin branch: `select-steps.mjs` line 21 (+ `plugin-assets-build`, `plugin-assets`, `plugin-assets-harness`) and a new `assets` rule after line 48; `test.sh` insertion after 295.
- The fit manager branch: none of these files.

This plan edits `select-steps.mjs` lines 1-9, 18-19, 24, new code after 73, 101-130; `test.sh` lines 1-95, 97-217 (moved out), one insertion after 261, 1055-1062. Expected rebase result for each branch: **no textual conflict**. Semantic follow-ups after their rebase:
- The asset store branch: add `'selftest-store': ['store-core-build']` to `ONLY_NEEDS` (its selftest reads the store-core build), so `--only selftest-store` builds it.
- The assets plugin branch: nothing required; its explicit `assets` rule wins over the generic one, `plugin-assets-harness` gets `plugin-assets-build` from the `plugin-<n>-*` closure rule.
- The fit manager branch: nothing; `--changed` there selects `COMMON` only plus a hint to run the fitmanager node tests.
- Whichever merges last fixes the miningledger order in `ALL_STEPS` line 21 (one-line follow-up).

## Failure modes to test

1. A green full run while someone edits files during the 45 min: the stamp must be the `HEAD` taken at the start, and later edits must still count as changed (Task 6: `RUN_HEAD` is taken before the unit group; scratch-repo case "stamp, then an uncommitted edit: listed").
2. A stamp that names a commit that is gone (gc, a deleted branch, a garbage line): falls back to `HEAD` with a reason, never to an error or a silent full run (Task 6).
3. `--only` of a step whose prerequisite sits in a build or in the other group (`appimage-fuses`, `no-fake-tokens`, `plugin-map`, `multiclient-plugin`, `ui-shell`): the closure adds `dist-linux`, `e2e-esi`, the `-build` step, `fake-eve`, the toolchain and the unit group (Task 2 and Task 4).
4. `./test.sh --list` or `--only <typo>` while a run holds `tmp/.test.lock`, or from inside a running suite (the new selftest calls `test.sh`): exits before the cap, the lock and the `tmp/.run-start` touch, so it never resets the no-names window of the outer run (Task 3 order check, Task 4 error cases).
5. An allowlisted step that fails twice, or times out: stays FAIL; FLAKY never counts as PASS (Task 9).

---

### Task 1: `.gitignore` covers a symlinked `node_modules`

**Files:**
- Modify: `.gitignore:1`
- Test: `scripts/selftest-select-steps.mjs` (the `changed_paths` scratch-repo block, lines 167-208)

- [ ] **Step 1: Write the failing test.** In the `changed_paths` block, after the m2 checks (line 204), copy the repository's real `.gitignore` into the scratch repo, commit it, create a symlink `host/node_modules -> <a scratch dir outside the repo>`, and add:
  `check('a symlinked host/node_modules is ignored by the real .gitignore', !paths().some(p => p.includes('node_modules')), paths().join())`.
- [ ] **Step 2: Run it, expect FAIL** with `host/node_modules` in the detail.
  `systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 300 node scripts/selftest-select-steps.mjs`
- [ ] **Step 3: Change `.gitignore:1` to `node_modules`.** Then confirm no tracked path changes: `git ls-files -ci --exclude-standard | grep node_modules` prints nothing, before and after.
- [ ] **Step 4: Run the selftest, expect `PASS selftest-select-steps`.**
- [ ] **Step 5: Commit** `fix(test): .gitignore ignores a symlinked node_modules (worktrees)`.

### Task 2: Selector `--list` and the `--only` closure; the table in run order

**Files:**
- Modify: `scripts/select-steps.mjs` (header comment 1-9; `ALL_STEPS` lines 18-19 and 24 only; new constants after line 73; CLI 123-130)
- Test: `scripts/selftest-select-steps.mjs`

**Interfaces (Produces):**
- `export const GUI_FIRST = 'fake-eve'` — the first GUI-group step in `ALL_STEPS`.
- `export const FAKE_EVE_BLOCK: string[]` — the list `test.sh` prints SKIP lines for (`test.sh:436`).
- `export const STANDALONE: string[]` — steps that need no build: `licenses`, `deps-clean`, `go-vet`, `go-test`, `go-test-hooks`, `go-vet-hooks`, `go-build-windows`, `go-build-windows-hooks`, `shared-sync`, `selftest-select-steps`, `keypad-grab`.
- `export const DIST_STEPS: string[]` — `test-package-layout`, the nine `appimage-*`, `quit-signals`, `quit-signals-sigint`.
- `export const ONLY_NEEDS: Record<string, string[]> = { 'no-fake-tokens': ['e2e-esi'] }`.
- `export const ONLY_REFUSED: Record<string, string> = { 'sb-all-kinds': 'it checks the SB_ALL lines of every GUI mode of the run: run the full gate' }`.
- `export function onlySelection(names: string[], steps: string[] = ALL_STEPS): { mode: 'partial', why: string, steps: string[] } | { error: string }`.
- CLI: `node scripts/select-steps.mjs --list` prints `ALL_STEPS`, one per line; `node scripts/select-steps.mjs --only <a,b,c*>` prints the usual `SELECTED`/`MODE partial`/`STEP` answer, or `select-steps: <error>` on stderr and exit 2. The existing `--base <ref>` form is unchanged; any other argument shape is the usage error (exit 2).

`onlySelection` rules, in this order: split on commas, drop empties (none left: error `no step named`); a name ending in `*` expands to the steps with that prefix (none: error); an unknown literal is an error `unknown step '<x>'; valid steps: <all, space-separated>`; a name in `ONLY_REFUSED` is an error with its reason. Closure: add `ONLY_NEEDS[x]`; `${x}-build` when that step exists; for `plugin-<n>-<rest>` add `plugin-<n>-build` when it exists; `fake-eve` for any `FAKE_EVE_BLOCK` step; `dist-linux` for any `DIST_STEPS` step; `TOOLCHAIN` plus `plugin-api-pack` for any step not in `STANDALONE` (the host build reads `packages/plugin-api/dist`). Result steps in `ALL_STEPS` order. `why`: `--only <names as given>: <n> named, plus <added, comma-joined> they need` (or `, nothing else needed`). The `steps` parameter exists so the selftest can feed synthetic tables.

Table order: move `'npm-ci'` from line 19 to the front of line 18; on line 24 move `'multiclient-e2e10', 'budget', 'budget-badges'` to after `'miningledger-plugin'`. Nothing else in `ALL_STEPS` moves.

- [ ] **Step 1: Write the failing tests** (new section `// --- --only and --list`):
  - `onlySelection(['ui-shell'])`: partial, has `ui-shell`, `npm-ci`, `build-cynod-product`, `build-cynod-test`, `build-host`, `plugin-api-pack`; lacks `licenses`, `fake-eve`, `dist-linux`.
  - `['plugin-map']` adds `plugin-map-build`; `['appimage-fuses']` adds `dist-linux`; `['multiclient-plugin']` adds `fake-eve`; `['no-fake-tokens']` adds `e2e-esi`; `['go-test']` is exactly `['go-test']`.
  - `['selftest-map*']` holds `selftest-map-manifest`, `selftest-map-themes`; `['zz*']`, `['nope']`, `[]`, `['']` return `error`; the unknown-name error contains `valid steps:` and `ui-shell`; `['sb-all-kinds']` returns an error naming the full gate.
  - Synthetic table: `onlySelection(['plugin-zz-harness'], [...ALL_STEPS, 'plugin-zz-build', 'plugin-zz-harness'])` holds `plugin-zz-build`.
  - CLI: `--list` stdout lines equal `ALL_STEPS`; `--only ui-shell` stdout starts `SELECTED ` and has `MODE partial`; `--only nope` exits 2 with nothing on stdout; `--only` with no value and `--list extra` exit 2.
  - `FAKE_EVE_BLOCK` equals (as a set) the `block` list the selftest already reads from `test.sh` (line 311); `DIST_STEPS` equals the step names of the `skip X "build or dist-linux failed"` lines in `test.sh`; every `STANDALONE`, `ONLY_NEEDS` key and value, and `ONLY_REFUSED` key is in `ALL_STEPS`.
  - Order: `ALL_STEPS[0] === 'npm-ci'`; `indexOf('multiclient-e2e10') > indexOf('miningledger-plugin')`; `budget` and `budget-badges` follow `multiclient-e2e10`.
- [ ] **Step 2: Run the selftest, expect FAIL** (import errors for the new names count as the failure).
- [ ] **Step 3: Implement** the constants, `onlySelection`, the CLI forms and the two order moves; update the header comment (lines 1-9) to name the two new CLI forms.
- [ ] **Step 4: Run the selftest, expect PASS.** Also: `systemd-run ... timeout 60 node scripts/select-steps.mjs --only appimage-fuses` shows `dist-linux` in a STEP line.
- [ ] **Step 5: Commit** `feat(test): select-steps --list and an --only dependency closure`.

### Task 3: `scripts/test-args.sh`, the `selftest-test-runner` step, `./test.sh --list`

**Files:**
- Create: `scripts/test-args.sh`, `scripts/selftest-test-runner.mjs`
- Modify: `test.sh` (header; the parse block 39-52 moves above the memory-cap block 20-24; one line after 261), `scripts/select-steps.mjs` (line 18: `'selftest-test-runner'` after `'selftest-select-steps'`; `STANDALONE` gains it), `scripts/selftest-select-steps.mjs` (the step-name probe at line 91 also exempts `selftest-test-runner`)

**Interfaces (Produces):**
- `parse_test_args "$@"` (sourced, no side effects but the variables): sets `want_unit want_gui want_headless want_desktop CHANGED CHANGED_BASE NO_CACHE LIST HELP ONLY ONLY_LIST PERF` (all `0`/empty by default; `CHANGED_BASE` empty means "choose", Task 6). Reads `TEST_NO_CACHE` as today. On a bad argument prints `test.sh: <reason>` to stderr and returns 2. In this task it knows the existing flags plus `--list`; Tasks 4 and 8 add theirs.
- `scripts/selftest-test-runner.mjs`: prints `PASS selftest-test-runner` or one `FAIL <check>` line each and exits 1. Helper `args(...a)` runs `bash -c '. scripts/test-args.sh; parse_test_args "$@"; echo "rc=$? u=$want_unit g=$want_gui h=$want_headless ..."' _ ...a`.
- `test.sh` order at the top: header, `set -uo pipefail`, `unset APPIMAGE APPDIR`, `cd`, `ARGV=("$@")`, source `scripts/test-args.sh`, `parse_test_args "$@" || exit 2`, `HELP` prints the header and exits 0, `LIST` runs `node scripts/select-steps.mjs --list` and exits with its status; only then the memory-cap re-exec (unchanged, still `"$@"`), `ROOT=`, the `mkdir`, `RUN_STAMP`.
- New step in the unit group, after `selftest-select-steps`: `run selftest-test-runner node scripts/selftest-test-runner.mjs`.

- [ ] **Step 1: Write the failing tests** in `scripts/selftest-test-runner.mjs`:
  - `args()` → `rc=0 u=0 g=0`; `args('--unit','--gui','--headless','--no-cache')` sets the four; `args('--changed')` → `CHANGED=1`, base empty; `args('--changed','HEAD~2')` → base `HEAD~2`; `args('--changed','--unit')` → base empty, unit 1; `args('--bogus')` → `rc=2`; `TEST_NO_CACHE=1` → `NO_CACHE=1`, `TEST_NO_CACHE=0` → 0; `args('--list')` → `LIST=1`.
  - Help covers flags: every `--<flag>)` case label in `scripts/test-args.sh` except `--help` appears in the `./test.sh --help` output (Tasks 4, 6, 8 and 9 keep this green by adding their header lines).
  - `./test.sh --list` (spawned with `EVECYNO_NO_CAP=1`) exits 0 and its stdout equals `node scripts/select-steps.mjs --list`.
  - Order (failure mode 4): in `test.sh`, the `parse_test_args` call and the `LIST` exit come before `systemd-run`, `RUN_STAMP=` and `flock -n 9`.
  - `ALL_STEPS` (imported) contains `selftest-test-runner`.
- [ ] **Step 2: Run, expect FAIL** (`scripts/test-args.sh` missing).
  `systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 300 node scripts/selftest-test-runner.mjs`
- [ ] **Step 3: Implement** `scripts/test-args.sh`, the `test.sh` reorder and the new step; add to the header: `#   ./test.sh --list          print every step name (the order of the step table) and exit; takes no lock, writes nothing`.
- [ ] **Step 4: Run both selftests, expect PASS**; then `./test.sh --list | head -3` (bare) prints `npm-ci`, `licenses`, `deps-clean`; then `./test.sh --unit --help` still prints the header.
- [ ] **Step 5: Commit** `feat(test): test.sh --list; flag parsing moves to scripts/test-args.sh with its own selftest`.

### Task 4: `./test.sh --only` and `--desktop`

**Files:**
- Modify: `scripts/test-args.sh`, `test.sh` (lines 53-95 and 1056-1062), `scripts/selftest-test-runner.mjs`, `scripts/selftest-select-steps.mjs` (the SUMMARY text check at line 332)

**Interfaces:**
- Consumes: `onlySelection` via the CLI `--only` (Task 2); `parse_selection` (`scripts/changed-paths.sh`, unchanged).
- Produces (in `scripts/test-args.sh`):
  - `parse_test_args` accepts `--only <list>` (`ONLY=1`, `ONLY_LIST=<list>`; a missing value or one starting with `-` is an error) and `--desktop` (`want_desktop=1`). Errors: two of `--changed`/`--only`; `--unit` or `--gui` with `--only` (`--only picks its groups itself`); `--desktop` with `--headless`.
  - `only_groups "<SEL_STEPS>" "<list text>"`: sets `want_unit=1` when a selected step comes before `fake-eve` in the list, `want_gui=1` when one comes at or after it.
  - `finish_flags`: both groups when neither is set; then `want_headless=1` when `(CHANGED or ONLY) and want_gui and not want_desktop and not want_headless` (Task 6 relies on the `CHANGED` half).
  - `summary_marker`: prints ` (--changed: not a merge gate)`, ` (--only: not a gate)`, or nothing.
- `test.sh`: when `ONLY_LIST` is set, right after the `LIST` exit (before the cap): `sel_out=$(node scripts/select-steps.mjs --only "$ONLY_LIST") || exit 2`, `parse_selection "$sel_out"` (a bad answer: exit 2, never "run all"), `only_groups "$SEL_STEPS" "$(node scripts/select-steps.mjs --list)"`; then `finish_flags`. The headless re-exec (line 68) becomes `exec "$ROOT/scripts/headless.sh" "$ROOT/test.sh" "${ARGV[@]}"`; the "no effect without the GUI group" note prints only for an explicit `--headless`. After the lock: under `ONLY` print `$SEL_HEAD (--only)`. `sel_ok` prints its `not selected by --changed` line only under `CHANGED`; it always counts `n_unsel`. SUMMARY: `echo "SUMMARY$(summary_marker) pass=..."` with ` not-selected=$n_unsel` under `CHANGED` or `ONLY`.

- [ ] **Step 1: Write the failing tests** (`selftest-test-runner.mjs`):
  - parse: `--only ui-shell` sets `ONLY=1 ONLY_LIST=ui-shell`; `--only` alone, `--only --unit`, `--only a --changed`, `--only a --gui`, `--desktop --headless` → `rc=2`.
  - `only_groups` with a list `a b fake-eve c`: `" a "` → unit only; `" c "` → gui only; `" a c "` → both.
  - `finish_flags`: `--only` with gui → `h=1`; `--only --desktop` → `h=0`; `--only` unit-only → `h=0`; `--changed` → `h=1`; plain → `u=1 g=1 h=0`.
  - `summary_marker` for the three cases.
  - `./test.sh --only nope` and `./test.sh --only sb-all-kinds` (spawned, `EVECYNO_NO_CAP=1`) exit 2, print `valid steps:` resp. `full gate` on stderr, and leave `tmp/.run-start` unmodified (compare mtime).
  - Region check (selftest-select-steps, uses `scanSteps`): every step scanned between `# ---- unit group` and `# set_fake_eve_class` sits before `GUI_FIRST` in `ALL_STEPS`; every step scanned after `# ---- GUI group` sits at or after it, except `TOOLCHAIN`.
  - Update the line-332 check to `testSh.includes('echo "SUMMARY$(summary_marker) pass=')`.
- [ ] **Step 2: Run both selftests, expect FAIL.**
- [ ] **Step 3: Implement.** Header line: `#   ./test.sh --only S[,S...] only the named steps (a trailing * is a prefix) plus the builds they need; headless unless --desktop; NOT a gate`, and `#   --desktop                 with --changed or --only: run the GUI group on the real desktop (budget needs it)`.
- [ ] **Step 4: Run both selftests, expect PASS.** Focused real runs (bare): `./test.sh --only selftest-select-steps,selftest-test-runner` ends `SUMMARY (--only: not a gate) pass=... fail=0` and starts no Xvfb; `./test.sh --only ui-shell` runs headless and ends with `fail=0`; neither prints a `not selected` line.
- [ ] **Step 5: Commit** `feat(test): test.sh --only <steps> with their builds, and --desktop`.

### Task 5: Move the step runner into `scripts/test-steps.sh` (no behaviour change)

**Files:**
- Create: `scripts/test-steps.sh`
- Modify: `test.sh` (lines 90-217 leave, except `run_go_build_windows`, `known_re`, the cache source, `stop_fake`, `on_signal` and the traps, which stay), `scripts/selftest-test-runner.mjs`

**Interfaces (Produces):** `scripts/test-steps.sh` defines functions only: `steps_init` (sets `TIMINGS=$LOGS/timings.tsv`, truncates it, `T_START`, `T_LAST`, zeroes `n_pass n_fail n_known n_fixed n_skip n_unsel`), `sel_has`, `sel_ok`, `now_ms`, `tick`, `pass`, `fail`, `skip`, `kill_group`, `exec_step`, `run_lim`, `run`, `run_long`, `run_test`. It reads the caller's `LOGS LIMIT BUILD_LIMIT STEP_LIMIT SEL_ALL SEL_STEPS CHANGED ONLY` and calls the caller's `known_re`. Bodies move byte-identical (check with `git diff --color-moved=dimmed-zebra`); `test.sh` sources it and calls `steps_init` where the counters and `TIMINGS` were set.

- [ ] **Step 1: Write the failing tests** (`// --- step runner (stubs)` section; each case sources `scripts/test-steps.sh` in `bash -c` with `LOGS=<scratch>`, `LIMIT=5`, `SEL_ALL=1`, a stub `known_re` that returns `'^$.'`, except where noted, then prints the counters):
  - `run ok true` → stdout has `PASS ok` and `TIME ok `; `n_pass=1`.
  - `run bad bash -c 'echo FAIL x; exit 3'` → `FAIL bad: exit 3; FAIL x`; `n_fail=1`.
  - `LIMIT=1 run slow sleep 5` → `(timeout)`.
  - `run_test m bash -c 'echo TEST_PASS'` → `PASS m`; `echo TEST_PARTIAL a; echo TEST_PASS` → also `  info m: TEST_PARTIAL a`; `echo TEST_FAIL r; exit 1` → `FAIL m: r`; with `known_re` returning `^r$` → `KNOWN-FAIL m: r`.
  - `SEL_ALL=0 SEL_STEPS=" x " CHANGED=1`: `sel_ok y` prints `SKIP y: not selected by --changed`, `n_unsel=1`; with `ONLY=1` it prints nothing and still counts.
  - `tmp/test-logs`-style file `$LOGS/timings.tsv` holds one row per verdict.
- [ ] **Step 2: Run, expect FAIL** (no `scripts/test-steps.sh`).
- [ ] **Step 3: Move the code.**
- [ ] **Step 4: Run both selftests, expect PASS.** Focused real runs (bare): `./test.sh --only selftest-test-runner,go-vet` and `./test.sh --only ui-shell,tray` end with `fail=0`.
- [ ] **Step 5: Commit** `refactor(test): the step runner moves to scripts/test-steps.sh (selftested with stubs)`.

### Task 6: `--changed` base: the last green full run, else `HEAD`

**Files:**
- Modify: `scripts/changed-paths.sh`, `scripts/test-args.sh` (`is_full_run`), `test.sh` (the `--changed` block, after the lock: `RUN_HEAD`; GUI-group entry: `gui_ran=1`; the end: the stamp), `scripts/selftest-select-steps.mjs` (the `changed_paths` scratch-repo block), `scripts/selftest-test-runner.mjs`

**Interfaces (Produces):**
- `changed_base <explicit ref or empty> <stamp file>` (in `changed-paths.sh`): sets `CHANGED_BASE` and `CHANGED_BASE_WHY`. Explicit → that ref, why `given`. Else a stamp whose first line is a 40- or 64-hex id that `git cat-file -e <id>^{commit}` accepts → that id, why `the last green full run of this checkout (<12 hex>, <stamp date>)`. Else `HEAD`, why `no green full run recorded in this checkout: only uncommitted and untracked changes count (committed work: --changed HEAD~1, or --only)`; a rejected stamp adds `; the recorded commit is gone`.
- `record_green <stamp file> <commit id>`: refuses an id that is not 40/64 hex (return 1); `mkdir -p`, writes `<id>\n` to a temp file in the same directory, `mv` over the stamp.
- `is_full_run` (in `test-args.sh`): 0 iff `want_unit && want_gui && !CHANGED && !ONLY && !PERF`.
- `test.sh`: `RUN_HEAD=$(git rev-parse -q --verify 'HEAD^{commit}' 2>/dev/null)` right after `flock -n 9` succeeds; `changed_base "$CHANGED_BASE" "$ROOT/tmp/test-cache/last-green"` before `changed_paths`; the SELECTED line ends `(--changed <base>: <why>)`; the "git diff failed" branch keeps running everything. After SUMMARY, before the exit lines: when `is_full_run`, `gui_ran=1`, `n_fail == 0`, `n_fixed == 0`, `n_pass > 0` and `RUN_HEAD` is set, `record_green` and print `info last-green: <12 hex> recorded (the default base of --changed)`. `--changed` implies headless through `finish_flags` (Task 4).

- [ ] **Step 1: Write the failing tests** (scratch repo in `selftest-select-steps.mjs`, reusing `git` and `paths()`):
  - No stamp file → base `HEAD`, why starts `no green full run`; clean tree → `changed_paths HEAD` empty, `select` mode `none` (the branch-after-commit case).
  - `record_green` of commit A; commit B touching `plugins/map/src/b.ts`; `changed_base '' stamp` → A; `changed_paths A` lists only `plugins/map/src/b.ts`; then an unstaged edit of `host/src/other.ts` → listed too (failure mode 1).
  - Stamp holding `0000…` (40 zeros), `garbage`, an empty file, a 39-hex line → base `HEAD`, why mentions `gone` for the well-formed missing id (failure mode 2).
  - Explicit `main` → base `main`, why `given`.
  - `record_green stamp nothex` → status 1, stamp unchanged.
  - (`selftest-test-runner`) `is_full_run` true for no flags, false for `--changed`, `--only x`, `--unit`, `--gui`; `test.sh` text: `RUN_HEAD=` comes after `flock -n 9` and before `# ---- unit group`; `record_green` appears once, inside an `is_full_run` condition; `CHANGED_BASE=main` no longer appears.
- [ ] **Step 2: Run both selftests, expect FAIL.**
- [ ] **Step 3: Implement.** Header lines 4-5 become:
  `#   ./test.sh --changed [BASE]  a quick check, NOT a merge gate: the steps scripts/select-steps.mjs maps from the paths changed since BASE (default: the HEAD of this checkout's last green full run, kept in tmp/test-cache/last-green; without one HEAD, so only uncommitted and untracked changes count) plus uncommitted and untracked ones; headless unless --desktop; a path it cannot reason about runs everything; nothing selected exits 2`
  and keep the existing second line about the packaged and dpr steps.
- [ ] **Step 4: Run both selftests, expect PASS.** Focused real run (bare, in this worktree, which has no stamp): `./test.sh --changed` prints `SELECTED ... (--changed HEAD: no green full run recorded ...)` and, on a clean tree, exits 2 with no step run.
- [ ] **Step 5: Commit** `feat(test): --changed defaults to the last green full run of the checkout, else HEAD; runs headless`.

### Task 7: Generic `plugins/<name>/**` rule

**Files:**
- Modify: `scripts/select-steps.mjs` (new function after the Task 2 constants; `select()` lines 101-116)
- Test: `scripts/selftest-select-steps.mjs`

**Interfaces (Produces):**
- `export function pluginSteps(name: string, steps: string[] = ALL_STEPS): string[]` — the steps of that plugin by name: `plugin-<n>`, `plugin-<n>-*`, `<n>-plugin`, `<n>-plugin-*`, `selftest-<n>`, `selftest-<n>-*` (the `-` is the boundary: `ab` never takes `plugin-abc`).
- In `select()`: when no `RULES` entry covers a path and it matches `/^plugins\/([a-z0-9][a-z0-9-]*)\//`, the path is covered by a generic hit `plugins/<n>`; the selection adds `COMMON`, and when `pluginSteps(n)` is non-empty also `TOOLCHAIN`, those steps, and `fake-eve` if one is in `FAKE_EVE_BLOCK`. `why`: `only plugins/<n> changed` (joined with other labels as today); a plugin with no steps adds ` (plugins/<n> has no test.sh steps: run its own tests, for example node --test plugins/<n>/build/test/*.test.js)`. A path directly under `plugins/` (`plugins/README.md`) still selects the full gate.

- [ ] **Step 1: Write the failing tests:**
  - `sel('plugins/fitmanager/src/a.ts')`: partial, steps exactly `licenses,no-names`, `why` contains `no test.sh steps`.
  - Synthetic: `pluginSteps('zz', [...ALL_STEPS, 'plugin-zz-build', 'plugin-zz', 'plugin-zz-harness', 'zz-plugin', 'selftest-zz-manifest', 'plugin-zzz'])` equals the first five and not `plugin-zzz`.
  - `sel('plugins/map/a.ts')` is unchanged (still holds `intel-plugin`: the explicit rule wins); `sel('plugins/fitmanager/a.ts', 'plugins/map/b.ts')` is the union; `sel('plugins/fitmanager/a.ts', 'host/src/main.ts')` is full; `sel('plugins/README.md')` stays full (keep it in the line-23 loop).
  - Every plugin directory bundled by `host/electron-builder.config.cjs` (`/\.\.\/plugins\/([a-z0-9-]+)\/dist\//g`) has an explicit `RULES` entry whose `paths` match `plugins/<n>/x.ts`.
  - For each directory in `plugins/` (read at test time), the generic or explicit selection keeps the existing invariants: `-build` siblings and `fake-eve` with block steps.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Update the selector header's "Conservative" sentence: a plugin path no explicit rule covers runs that plugin's steps by name.
- [ ] **Step 4: Run the selftest, expect PASS.** `printf 'plugins/fitmanager/src/a.ts\0' | systemd-run ... timeout 60 node scripts/select-steps.mjs` prints `SELECTED 2 of ...`.
- [ ] **Step 5: Commit** `feat(test): --changed maps plugins/<name>/** to that plugin's steps by name`.

### Task 8: The `--perf` tier

**Files:**
- Modify: `test.sh` (a `PERF_STEPS` literal near the top, after the parse; the `--perf` selection; SUMMARY), `scripts/test-args.sh`, `scripts/test-steps.sh` (`sel_ok`, `sel_has`, `steps_init`), `scripts/selftest-test-runner.mjs`

**Interfaces (Produces):**
- `test.sh`: `PERF_STEPS=" budget budget-badges map-soak map-kwin-x11 map-plugin-dpr1.25 map-plugin-dpr1.5 map-plugin-dpr2 "`, with a comment naming why each is there (measurement or a load-sensitive scale rerun) and the merge-gate rule from the Decisions.
- `parse_test_args` accepts `--perf` (`PERF=1`); errors: with `--changed` or `--only`, with `--unit` or `--gui`. `--perf --headless` is allowed. `finish_flags` never implies headless for `PERF`. `summary_marker` prints ` (--perf)` for it. `is_full_run` already excludes it.
- `test.sh`: under `PERF`, `ONLY_LIST` is the comma form of `PERF_STEPS` and goes through the Task 4 selection path (selection, groups, re-exec forwarding).
- `scripts/test-steps.sh`: `sel_ok <step>` and `sel_has <step>` first apply the tier: when neither `ONLY` nor `PERF` is set and the step is in `PERF_STEPS`, `sel_has` fails and `sel_ok` prints `SKIP <step>: the --perf tier (./test.sh --perf runs it)`, counts `n_perf`, and returns 1. `steps_init` zeroes `n_perf`.
- SUMMARY appends ` perf-tier=$n_perf` when it is above 0; the "nothing ran" exit-2 sum includes `n_perf`.

- [ ] **Step 1: Write the failing tests:**
  - parse: `--perf` → `PERF=1`; `--perf --changed`, `--perf --only x`, `--perf --unit` → `rc=2`; `--perf` → `finish_flags` leaves `h=0`; `--perf --headless` → `h=1`; `summary_marker` → ` (--perf)`.
  - stubs: `PERF_STEPS=" p "`, `SEL_ALL=1`: `sel_ok p` prints the tier SKIP and `n_perf=1`; `sel_ok q` runs; with `ONLY=1 SEL_ALL=0 SEL_STEPS=" p "` `sel_ok p` runs; with `PERF=1` likewise; `sel_has p` fails in the default mode.
  - `test.sh` text: the `PERF_STEPS` literal is exactly the seven names above (pins the decision); each is in `ALL_STEPS`; `multiclient-e2e10` is not in it.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Header line: `#   ./test.sh --perf          only the measurement tier (budget, budget-badges, map-soak, map-kwin-x11, map-plugin-dpr1.25/1.5/2), which the full run and --changed skip; real desktop unless --headless (budget needs it); run it alone, no EVE client open`.
- [ ] **Step 4: Run both selftests, expect PASS.** Focused real run (bare): `./test.sh --only map-plugin-dpr1.25` still runs that step (named steps bypass the tier) and ends `fail=0`. Do not run `--perf` here (Task 11 does).
- [ ] **Step 5: Commit** `feat(test): --perf tier; the full run and --changed skip the seven measurement steps`.

### Task 9: One retry for allowlisted flaky GUI steps (FLAKY)

**Files:**
- Modify: `scripts/test-steps.sh` (`run_lim`, `run_test`, new `flaky`), `test.sh` (a `RETRY_STEPS` literal next to `PERF_STEPS`; SUMMARY), `scripts/selftest-test-runner.mjs`

**Interfaces (Produces):**
- `test.sh`: `RETRY_STEPS=" ui-characters multiclient-plugin map-plugin-dpr2 quit-signals "` with a comment: one retry each, each has an open flake to fix, never extend without one.
- `scripts/test-steps.sh`: `run_lim` and `run_test` compute their verdict without printing first (split each into the run and a `judge` part that sets `VERDICT` = `PASS|FAIL|KNOWN-FAIL|FIXED-KNOWN|SKIP` and `REASON`), then: when `VERDICT=FAIL`, `RC != 124`, the step is in `RETRY_STEPS` and `EVECYNO_NO_RETRY` is not `1`: move the log to `$LOGS/<step>.try1.log`, print `RETRY <step>: <first reason>`, run the step once more and judge again. A pass then is `flaky <step> <first reason>`: prints `FLAKY <step>: failed once (<first reason>), passed on the retry; first log tmp/test-logs/<step>.try1.log`, counts `n_flaky`, `tick <step> FLAKY`. A second FAIL is one `fail` whose reason is `<second reason> (the first try failed too: <first reason>)`. Every other verdict prints exactly as before. `steps_init` zeroes `n_flaky`.
- SUMMARY: `... skip=$n_skip flaky=$n_flaky fail=$n_fail ...`; FLAKY does not change the exit code; the "nothing ran" sum and the last-green condition count it as run, not as failed.

- [ ] **Step 1: Write the failing tests** (stubs; the command fails on its first call and passes on the next through a counter file):
  - allowlisted `run_test` (TEST_FAIL then TEST_PASS) → `FLAKY`, `n_flaky=1`, `n_pass=0`, `n_fail=0`, the `.try1.log` exists, `timings.tsv` has one `FLAKY` row.
  - allowlisted `run` (exit 1 then exit 0) → `FLAKY`.
  - allowlisted, fails twice → one `FAIL` line containing `the first try failed too`, `n_fail=1`, `n_flaky=0` (failure mode 5).
  - not allowlisted, fails once → `FAIL`, the command ran once (counter 1).
  - allowlisted with `LIMIT=1` and `sleep 5` → `FAIL ... (timeout)`, ran once.
  - allowlisted KNOWN-FAIL (stub `known_re`) → `KNOWN-FAIL`, ran once.
  - `EVECYNO_NO_RETRY=1` → `FAIL`, ran once.
  - `test.sh` text: `RETRY_STEPS` is exactly the four names; SUMMARY prints `flaky=` before `fail=`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Header: replace the "Prints PASS / FAIL / ..." line with one that names FLAKY and RETRY, `flaky=` in SUMMARY and `EVECYNO_NO_RETRY=1`.
- [ ] **Step 4: Run both selftests, expect PASS.** Focused real run (bare): `./test.sh --only ui-characters` ends `fail=0` (`flaky=0` or `1`; report which).
- [ ] **Step 5: Commit** `feat(test): one retry for four known-flaky GUI steps, reported as FLAKY`.

### Task 10: README and release checklist

**Files:**
- Modify: `README.md` (line 21, the "Build and test" paragraph), `docs/release-checklist.md` (section "1. Gates", line 135), `scripts/selftest-test-runner.mjs`

- [ ] **Step 1: Write the failing test:** README contains `./test.sh --headless --no-cache` as the merge gate and names `--only`, `--list`, `--perf` and `--changed`; the release checklist's Gates section names `./test.sh --perf`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Write the text.** README line 21 becomes (keep the `go-build-windows` cache sentence before it):
  "`./test.sh --list` prints the step names; `./test.sh --only <step,...>` runs named steps with their builds (a trailing `*` is a prefix); `./test.sh --changed [BASE]` runs the steps the changed paths can affect (default base: the last green full run of this checkout, else only uncommitted changes); both run headless unless `--desktop`, and neither is a gate. The merge gate is `./test.sh --headless --no-cache` (about 40 minutes), once per merge. `./test.sh --perf` holds the measurements the full run skips (`budget`, `budget-badges`, `map-soak`, `map-kwin-x11`, the map dpr reruns): it runs on the real desktop, alone on the machine, with no EVE client open, and joins the merge gate when a change touched `plugins/map`, `plugins/multiclient`, `tools/measure`, host code that draws windows, overlays or thumbnails, or one of those steps. Four known-flaky steps get one retry, shown as `FLAKY` and counted in `flaky=` (`EVECYNO_NO_RETRY=1` turns it off)."
  Release checklist, after the line-135 bullet: "- Linux, real desktop, no EVE client open and no other `test.sh` running: `./test.sh --perf` ends with `fail=0` on the same commit (the measurement tier the gate above skips)." Also drop "`--changed` is never a release gate" duplication only if the sentence reads wrong; do not touch other sections.
- [ ] **Step 4: Run the selftest, expect PASS;** then the readers of these files (bare): `./test.sh --only licenses,selftest-packaging,selftest-release` ends `fail=0`; `./test.sh --help` reads as one consistent usage block (no flag described twice, no stale `default main`).
- [ ] **Step 5: Commit** `docs(test): README and release checklist name --list, --only, --changed's base, --perf and FLAKY`.

### Task 11: Merge-point gate

- [ ] **Step 1: Machine idle.** `pgrep -af test.sh` shows no other run (another checkout's full gate makes the timing and the load-sensitive steps meaningless). If one runs, wait; do not start a second.
- [ ] **Step 2: Full gate**, bare, in the background: `./test.sh --headless --no-cache > tmp/gate.log 2>&1`. Expect `SUMMARY pass=... fail=0` with `perf-tier=7` (the tier check comes before the `budget*` real-desktop check), `info last-green: <sha> recorded`, and `tmp/test-cache/last-green` equal to `git rev-parse HEAD`. Note any FLAKY step.
- [ ] **Step 3: `--changed` after the gate:** `./test.sh --changed` prints `(--changed <sha>: the last green full run ...)`, selects nothing on a clean tree, exits 2.
- [ ] **Step 4: Perf tier:** `./test.sh --perf --headless` ends `SUMMARY (--perf) ... fail=0` with `budget` and `budget-badges` skipped as real-desktop-only. The real-desktop `./test.sh --perf` (the budgets) needs an idle desktop.
- [ ] **Step 5: Record** the three SUMMARY lines, the SLOWEST block of Step 2, and the wall time against the 43 min baseline. Red step: re-run it with `./test.sh --only <step>`; repeat the full gate only if the fix touched `test.sh` or `scripts/test-*.sh`.
