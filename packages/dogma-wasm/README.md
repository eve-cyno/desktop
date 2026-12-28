# @eve-cyno/dogma-wasm

The EVE-Cyno dogma engine (`cynod/cmd/dogmawasm`) built as a WebAssembly module for plugin pages. Private package; first-party archives only.

EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.

## Build

```
node packages/dogma-wasm/scripts/build.mjs [--out <dir>] [--skip-repro]
npm --prefix host ci                                   # once: the build and the tests use the host's tsc
host/node_modules/.bin/tsc -p packages/dogma-wasm/tsconfig.json
node --test packages/dogma-wasm/test/*.test.mjs
```

Output (default `build/dist/`, git-ignored; the module is built from source, never committed):

- `dogma.wasm`: `GOOS=js GOARCH=wasm go build -trimpath -buildvcs=false`. The build runs twice, the second time with an empty Go cache, and fails unless both hashes agree.
- `worker.js` (the classic Worker script, `src/worker.js` unchanged) and `client.js` (`src/client.ts` compiled by the host's `tsc`; one file, no import).
- `wasm_exec.js`: copied from `$(go env GOROOT)/lib/wasm/` at build time.
- `MANIFEST.json`: `package`, the SHA-256 and size of the module and of `wasm_exec.js`, `engineVersion` (`1+<data module version>`), `sdeVersion`, `hashVersion`, `goVersion`, `sourceCommit`, `dirty`, `dataModule`, `licences`.
- `LICENSE` (PolyForm Strict 1.0.0, the desktop `LICENSE` byte for byte) and `NOTICE` (the notices in this folder plus the licence text of every linked module and of Go).

`licenses/GO-LICENSE` is Go's BSD-3-Clause text (the Go distribution on some systems ships none).

## Use

Copy `build/dist/` into the plugin archive (for example under `vendor/dogma-wasm/`), keep its files together (the Worker loads `wasm_exec.js` and `dogma.wasm` by relative URL), and declare `wasm: true` in the manifest (API 1.30.0).

```js
import { createDogmaWasm } from './vendor/dogma-wasm/client.js';
const manifest = await (await fetch('./vendor/dogma-wasm/MANIFEST.json')).json();
const dogma = createDogmaWasm({ manifest, workerUrl: new URL('./vendor/dogma-wasm/worker.js', import.meta.url) });
const fits = await dogma.parse({ text });
```

`dogma` has the methods of `eveCyno.fit` (`@eve-cyno/plugin-api` `FitNamespace`) without the four job methods, with the same params and result shapes, plus `cancel()`, `dispose()` and `state()` (`idle`, `starting`, `ready`, `failed`). `info()` answers from `engine.ready` and an engine `info` call and is always `state: 'ready'`.

- **One request at a time.** Calls queue (FIFO) and go to the Worker one by one; each gets its own Promise.
- **First-use load.** No Worker exists before the first call. Loading takes about 0.7 s in a Worker, and that wait counts against the first call's 30 s.
- **One client per page.** Create it in the main page, never per overlay. `dispose()` ends it. An idle Worker ends after `idleMs` (default 60,000 ms; `Infinity` turns this off). A hidden page also keeps no Worker (`disposeOnHidden`, default true): it is terminated at once when idle, otherwise when the queue drains. Plugin main pages run with background throttling off and never turn hidden (only the host's visibility-aware built-ins do), so on them `idleMs` is what frees the 105-162 MB.
- **Cancel.** `cancel()` terminates the Worker (the engine has no way to stop a running solve), rejects the call in flight with `cancelled` and keeps the queue; the next call starts a new Worker (about 0.7 s).
- **Memory.** Go never gives linear memory back, so after an answer that leaves the Worker above the watermark (`memWatermarkBytes`) the Worker is terminated and the next call starts a new one. The package constant `WASM_MEM_WATERMARK_BYTES` is 268,435,456 (256 MiB): 1.5 times the 168 MiB peak the oracle measured, rounded up to 16 MiB.
- **Errors.** Each rejection has `{ code, message }`; engine errors pass through the host's closed table. Local codes: `unavailable` with `reason` `compile` (the page is not allowed to compile WebAssembly: no `wasm: true`, or a CSP that refuses it), `start` (a file is missing or the Worker did not start), `engine` (the engine stopped; the next call starts it again, a second stop before any call completes makes the client `failed`), `manifest` (`engine.ready` disagrees with the MANIFEST the client was given) or `disposed`; `timeout`, `cancelled`, `too_large`. After `compile`, `start` and `manifest` every call rejects `unavailable` and no Worker is started again. A consumer falls back to the host `fit` service on `unavailable`. A refusal of the page's CSP is told apart by the error name (`CompileError`), never by its text.

## Limits

- **Request limits**, applied before anything is sent, as the host applies them: params at most 2 MiB (`too_large`, `params: the request is larger than the fitting engine takes`); `parse` `text` at most 1 MiB of UTF-8 (`too_large`); `itemInfo` `typeIds` at most 512 (`too_large`). The 2 MiB cap keeps every line well under the 4 MiB minus 64 KiB the engine reads, so no separate line check exists. A result line over 4 MiB is the engine's `too_large`.
- **Checks the host does and the client does not.** The host validates every field of the params (`bad_params` with the field path) before the engine sees them. The client sends what it is given: the engine refuses what it must refuse, but the message may differ from the host's for params the host rejects early (a C0 control character in `text`, an unknown field, a bad id).
- **Time.** Each call has 30 s (`timeout`; the Worker is terminated and restarted on the next call). WebAssembly runs about 4 times slower than native (`evaluate` 307 ms warm in a Worker against 80 ms native; `solve` refit 170 ms against 43 ms). A solve that takes about 7 s natively therefore reaches the 30 s timeout here. Long solves and batches belong on the host `fit` service and its jobs, which this client does not offer.
- **One engine, one thread.** A long call blocks the calls behind it; it is for single fits, not live typing.
- **Memory.** Linear memory is 70 MiB at start and only grows; the watermark above recycles the Worker.
- **Declared memory.** The module declares one memory of at least 82 pages (5.125 MiB) and no maximum (read from the memory section of `dogma.wasm`, 2026-11-23), so nothing inside the module bounds growth: the 30 s call timeout, the Go memory limit in `main_js.go` and the client watermark do.
- **Oracle.** The package's answers are compared with the native `cynod engine` over the same requests; byte-equal is the rule, any difference is fixed at its source. The comparison needs the Go toolchain and runs in the desktop gate, not in the consumer.
- **Licence of what ships.** `NOTICE` carries the licence text of every module linked into `dogma.wasm` and of Go (and `wasm_exec.js`); ship it with the module. Plugin archives that carry this package are first-party: it is not offered to third-party plugins.

## Running the checks

- Fast: `npm --prefix host ci` once, then `npm test` in this package (type check with `tsc`, the client, Worker, oracle-library and build/MANIFEST tests; it builds the module, which needs Go).
- Oracle: `npm run test:oracle` compares every answer of the native `cynod engine` with the module's. It needs `build/dist` from `scripts/build.mjs` and a native binary built from the same commit: a fresh `cynod/bin/product/cynod` (run `build-cynod-product` first) or `DOGMA_ORACLE_CYNOD`. Build the native side with `GOAMD64=v1` (the product default; the native build pins it so no float operation is fused differently) and `GOWORK=off`. The run takes about 550 s (552 s measured): give its step a cap of at least 900 s.
- Go under js: `GOOS=js GOARCH=wasm go test -exec="$EXEC" ./cmd/dogmawasm/` and `... eve-cyno.dev/go/data/dogma` from `cynod`, with `GOFLAGS=-mod=readonly GOPROXY=off GOWORK=off`. `wasm_exec.js` refuses a process whose arguments plus environment exceed 8192 bytes, so `EXEC` is the toolchain wrapper with a reduced environment: `EXEC="env -i PATH=$PATH HOME=/nonexistent $(go env GOROOT)/lib/wasm/go_js_wasm_exec"`. Result of 2026-11-23 on Go 1.27.4: `go vet` and `go test` of `cmd/dogmawasm` pass natively and under js (the acceptance-vector test included), and the data module's `dogma` package passes under js.

## Licence

PolyForm Strict License 1.0.0, see `LICENSE`. Contact: Discord https://discord.gg/XZzkH38dt9.
