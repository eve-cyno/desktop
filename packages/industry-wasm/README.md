# @eve-cyno/industry-wasm

The EVE-Cyno industry engine (`cmd/industry-wasm` of [eve-cyno-data](https://github.com/eve-cyno/eve-cyno-data), engine 2.7.0, commit `1de5543`) built as a WebAssembly module with its data pack embedded, for the Industry plugin, plus a Worker (`worker.js`) and a typed page client (`client.js`). Private package; first-party archives only.

Licences: `dist/LICENSE` is the PolyForm Strict License 1.0.0 (as in dogma-wasm) and covers `worker.js` and `client.js`. The engine code inside `industry.wasm` is MIT (eve-cyno-data); its text is in `dist/NOTICE`, not in `LICENSE`. The embedded pack is Fenris Creations SDE data under the EVE Developer License Agreement; `dist/NOTICE` says so with the disclaimer, then carries the data repo's MIT `LICENSE` and `NOTICE` at `1de5543` and Go's BSD-3-Clause licence (`licenses/GO-LICENSE`, for `wasm_exec.js` and the runtime).

EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.

## Build

```
node packages/industry-wasm/scripts/build.mjs [--skip-repro]
```

Inputs (environment):

- `EVE_CYNO_DATA`: the eve-cyno-data checkout (default the sibling checkout `../eve-cyno-data` next to this repo). It must hold commit `1de5543012aa3e78092ce39b4838e9797c158b76` (`1de5543`); the build pins the full hash. The build never builds in it or writes to it: it exports the commit with `git archive` into a scratch directory.
- `EVE_CYNO_INDUSTRY_SDE`: the SDE SQLite file (default `~/.cache/eve-cyno-sde/<build of the pin>/sde.sqlite` when it is there, else `<data>/data/sde/sde.sqlite`). Its `<file>.build` label must be `3857798_20261217`, the SDE build of the engine's goldens.
- The Go toolchain on `PATH` (`GOTOOLCHAIN=local`; the build never downloads a toolchain). A toolchain older than the `go` line of the data repo's `go.mod` at the pin exits 2.

Steps:

1. Export `1de5543`, build the pack with `go run ./cmd/industrypack -sde <sde> -out industry/embedded/pack.json.gz` in the export.
2. Check that only the Go standard library and `eve-cyno.dev/go/data` are linked (so the licence list in `NOTICE` and `MANIFEST.json` is complete).
3. `GOOS=js GOARCH=wasm go build -trimpath -buildvcs=false -tags industrypack ./cmd/industry-wasm`, twice: the second from a second export with an empty `GOCACHE`. The module hashes must agree. `--skip-repro` builds once and records `reproducible: false`; use it only while iterating.
4. Run one `Info` line through `wasm_exec.js` in Node and require engine version `2.7.0`, SDE build `3857798_20261217` and pack hash `39e7df6881f44fdeee25282c49bd940b4d8700c82257dae78054cb2d3d8cd9cd`. The pack hash is the SHA-256 of the uncompressed pack JSON as the engine reports it; the `.gz` bytes are never pinned, because gzip output can change across Go versions.

Exit codes: 0 success; 2 a missing input (the message names the variable or the tool); 1 a pin mismatch, a reproducibility mismatch or a failed step.

Output (`dist/`, git-ignored; the module is built from source, never committed). The seven files are overwritten by name; the folder is never deleted:

- `industry.wasm`: the module.
- `wasm_exec.js`: copied from `$(go env GOROOT)/lib/wasm/` (else `misc/wasm/`).
- `worker.js`: copied from `src/`. `client.js`: `src/client.ts` compiled with `host/node_modules/typescript` (one file, no import).
- `MANIFEST.json`: `package`, `version`, `engineVersion`, `dataCommit` (`1de5543`), `dataCommitFull`, `sdeBuild`, `packSha256`, `module`, `moduleBytes`, `moduleSha256`, `wasmExec`, `wasmExecSha256`, `goVersion`, `licences` (module, version, licence), `goos`, `goarch`, `buildTags`, `reproducible`, `protocol` (1: one JSON request line in, one JSON response line out, `industryHandle`), `sourceCommit`, `dirty`.
- `LICENSE` (the package's own, PolyForm Strict) and `NOTICE` (package notice, data repo `LICENSE` and `NOTICE` at `1de5543`, Go licence).

The Go version is part of the pin: another toolchain gives another `moduleSha256`. That is recorded in `MANIFEST.json`, not a failure; the `Info` check is what pins the engine and its data.

## Scratch safety

`scripts/safe-scratch.mjs` makes the build's scratch directory (`mktemp -d` under the OS temp dir). Its `remove(path)` deletes only the root or a path inside it: it refuses a relative path, any `..` segment, a path outside the root and a path whose real path (symlinks followed) is outside the root. `dispose()` removes the root. The build deletes nothing else.

## Client

`new IndustryClient({workerUrl, timeoutMs?, idleMs?, maxParamsBytes?, maxResultBytes?, memoryWatermarkBytes?})` with `info()`, `catalog(p)`, `search(p)`, `recipe(p)`, `plan(p)`, `facilityTerms(p)`, `track(p)`, `assist(p)`, `volumes(p)` and `raw(line)`. One call at a time, FIFO; the Worker starts on the first call, ends after `idleMs` (60 s) idle, after a call past `timeoutMs` (30 s, `timeout`) and when its memory is above the watermark after an answer. Params above 2 MiB are `too_large` without reaching the Worker; an answer above 4 MiB is `too_large` too; the watermark is 256 MiB of Wasm memory (see Memory for the measurements). Errors are `IndustryError {code, message}`: `timeout`, `too_large`, `worker_failed`, `cancelled`, `unavailable` (with `reason`), or the engine's own code.

Integers beyond 2^53 are exact: a `bigint` in params is written as a bare integer literal, and an integer literal above `Number.MAX_SAFE_INTEGER` in an answer is returned as a `bigint` (read from the source text, so it needs a runtime with `JSON.parse` source access: Node 22+, Electron/Chromium 114+).

## Memory

Measured with `node scripts/measure.mjs 10` (ten runs of each of the five golden plans in one Worker, no watermark kill, Node 24.15.0 worker_threads shim, engine 2.3.0 at the pin `6513577`, module sha256 `73c13b6b…`, source commit `806bee3c` plus the re-pin, 2026-12-07): the Wasm linear memory is 6.0 MiB after load and **30.3 MiB at its peak** (it only grows, and stops there after the first run of the largest plan); the process RSS (Node plus the Worker) peaks at **151 MiB**. The largest golden answer is 99 KiB (the previous engine pin, 2.2.0: 30.3 MiB, 150 MiB, 99 KiB). These limits (30 s, 2 MiB params, 4 MiB result, 256 MiB watermark) are therefore not raised: the watermark has about 8x headroom over the largest golden plan, and the result limit about 40x. Re-run the script after an engine bump.

Assist, measured with `node scripts/measure.mjs assist` (on the engine 2.2.0 build, 2026-12-06; not re-run for 2.3.0, whose changes are in Track; one call per row in one Worker; every character has all skills at 5 and 10 free slots in each pool; inputs: the `assist-ishtar-two` line and the five golden plan inputs):

| Characters | Params | Slowest call (input) | Largest answer | Wasm memory |
|---|---|---|---|---|
| 25 | 12 KiB | 0.58 s (assist-ishtar-two) | 12 KiB | 56.3 MiB |
| 50 | 24 KiB | 1.30 s (golden-revelation) | 12 KiB | 56.3 MiB |
| 100 | 46 KiB | 2.68 s (golden-avatar) | 12 KiB | 56.3 MiB |
| 200 | 92 KiB | 5.24 s (golden-avatar) | 12 KiB | 56.3 MiB |

The time grows linearly with the character count. At the engine's own bound of 200 characters a call stays under a fifth of `CALL_TIMEOUT_MS` (30 s) and under 5% of the 2 MiB params limit, so the plugin's character cap is 200; the client limits are not raised. Peak process RSS over the Assist run: 177 MiB.

## Big integers

Every integer above 2^53 in the answers (114 across the 50 oracle lines) reaches the caller as a `bigint` with the exact value; `ops.test.mjs` checks this (asserts the count of 114) against the integer tokens of the raw text. This package has no screen-level formatter: rendering a `bigint` (ISK, volumes) belongs to the plugin's formatting layer, which must take `bigint` and never convert through `Number`.

## Tests

```
node scripts/test.mjs        # tsc, then every test/*.test.mjs
REQUIRE_DATA=1 node scripts/test.mjs   # the same, but a skipped (data-dependent) test fails the run
```

- `safe-scratch`, `limits`: unit tests (no data needed).
- `minify`: the string-aware JSON minifier and raw-member scanner the golden compare uses.
- `worker`, `goldens`, `ops`, `track`, `assist`: run the real module through the Node shim; they skip with a reason when `dist/`, the data checkout at the pinned commit (`EVE_CYNO_DATA`) or the SDE (`EVE_CYNO_INDUSTRY_SDE`, label `3857798_20261217`) is missing. `goldens` compares the raw `result` text of each of the five `golden-*` plans byte for byte with the minified golden file at the pin; `ops` runs the eight ops through the typed client and compares all 50 oracle lines with a native runner built from the same pin. `track` checks that `track(p)` sends the `Track` op, that `Info` reports engine 2.7.0 and lists the nine ops with `Volumes` last, compares the sixteen `track-*` oracle lines with the native runner on their own, and checks that a busy slot in `busyUntil` delays the first job on it. `assist` checks that `assist(p)` sends the `Assist` op, compares the seven `assist-*` lines and `plan-assignment-unit`, `plan-assist-pins` with the native runner, and checks that `assist-bad-pins` and `assist-empty-characters` reach `client.assist` as `bad_request` with the native message.

Run heavy steps through `cap <seconds> <command>` (a memory limit, no CPU limit). `test.sh` registers two steps: `industry-wasm-build` (the build; a missing data checkout or SDE fails it with a message naming the variable, it never skips) and `industry-wasm` (`scripts/test.mjs`, run only when the build passed). The data-dependent tests need the local data checkout and the SDE; a machine without them cannot build.

## Layout

- `src/`: `worker.js`, `client.ts`, `protocol.ts`.
- `scripts/`: `build.mjs`, `measure.mjs`, `safe-scratch.mjs`, `sde-path.mjs`, `test.mjs`.
- `test/`: the tests named above, `helpers/`, and `node-worker-shim.mjs` (Worker on `worker_threads`).
- `dist/`: build output, git-ignored.

## Stale `dist/`

`dist/MANIFEST.json` records `sourceCommit`. A commit that touches `packages/industry-wasm` after that commit makes the shipped `dist/` stale. The plugin build (`plugins/industry/scripts/build.mjs`) only warns about it; `--release` refuses it. Rebuild this package before `plugins/industry/scripts/build.mjs --release`.
