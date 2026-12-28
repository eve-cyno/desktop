# Dogma WASM build spike

Date: 2026-11-20. All code written for this spike is throwaway and not committed. Some names in the recorded commands and code were changed for publication.

## Verdict

- Both targets build and run the full engine protocol v1 (variant b) in Electron 44.8.0 (Chromium) with a CSP that adds
  `'wasm-unsafe-eval'`, in a Worker and on the main thread. Without `'wasm-unsafe-eval'` both fail with `CompileError` (control run).
- Responses are byte-equal to the native engine run through `cmd/wasmspike` with `engine.Options{}` (not the product binary; the real build must compare against `cynod engine`) on 52 of 53 requests with `GOOS=js`; the one difference is `info.workers`
  (8 native, 1 in WASM), which is by design. `GOOS=wasip1` shows the same plus one request cancelled by the batch harness (see below).
- TinyGo was not needed: size is 8.7 MB raw and 3.0 MB gzip, inside the host limits (16 MiB per served file, 32 MiB per archive).
- Speed is about 4.0x slower than native on `evaluate` (the earlier "1.5-3x" was an estimate and is too low). 307-318 ms warm per fit
  in WASM against 80 ms native for the engine protocol. Instantiate plus engine load is about 0.7 s.
- Recommendation: `GOOS=js GOARCH=wasm`. See "Recommendation".

## Sizes (bytes)

Go 1.27.4 (`go version go1.27.4-X:nodwarf5 linux/amd64`), plain `go build`, no `-ldflags`, no `wasm-opt`. gzip is `gzip -9`, brotli is `brotli -q 11`.

| Build | Target | Pack | Raw | gzip | brotli |
|---|---|---|---|---|---|
| a: `fit/gofa` + `dogma`, SDE subset only | js | embedded | 6,694,238 | 2,462,041 | 2,044,687 |
| a: same | js | loaded beside (`subset.json.gz`, 894,073 bytes, fetched by the page) | 5,800,103 | 1,573,051 | 1,156,427 |
| b: full engine protocol (`engine.Run`, 19 methods) | js | embedded (subset + extras, 937,862 bytes gzip) | 8,728,462 | 3,017,818 | 2,447,286 |
| b: same | wasip1 | embedded | 8,679,786 | 3,007,355 | 2,437,337 |

- `wasm_exec.js` of Go 1.27.4: 16,992 bytes (BSD-3-Clause). wasip1 needs a WASI shim that Go does not ship; the spike's shim is 17
  imports and about 35 lines (the module imports only `sched_yield`, `proc_exit`, `args_*`, `environ_*`, `clock_time_get`, `fd_write`,
  `fd_read`, `fd_close`, `fd_fdstat_get`, `fd_fdstat_set_flags`, `fd_prestat_*`, `random_get`, `poll_oneoff`).
- Pack embedded vs loaded (variant a): loading the pack beside saves 894,135 bytes raw and 888,990 bytes gzip and 888,260 bytes brotli
  of the wasm; the browser then downloads the pack as a separate file (894,073 bytes). Variant b was measured embedded only, because
  `engine.Load(Pack)` is public but `engine.Run` calls the unexported `loadEmbedded`; a loaded-beside b needs a change inside
  `cynod/internal/engine` (not measured).
- Native references (same sources): `cynod` product binary 20,096,191 bytes; spike `b-native` 7,634,985 bytes.

## Instantiate time and memory (headless Electron 44.8.0, X11 display, `show:false`, test CSP)

Test CSP (header): `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'self'`. Pages and wasm are
served from a throwaway `127.0.0.1` HTTP server in the Electron main process. Times in ms, single run each, same machine
(32 threads, the capped scope). `engine load` is the pack decode inside Go (gzip, JSON, indexes); native is 155 ms (b) and 132 ms (a).

| Build, context | fetch | compile | instantiate | ready (b: `engine.ready`; a: runtime up) | pack load / engine load | total to ready | wasm linear memory | renderer working set after run |
|---|---|---|---|---|---|---|---|---|
| b js, main | 25.8 | 11.7 | 1.3 | 707.0 | 662 (engine) | 745.8 | 94.0 MiB | 276 MiB |
| b js, Worker | 20.4 | 6.4 | 1.1 | 692.8 | 653 (engine) | 720.7 | 100.3 MiB | 276 MiB |
| b wasip1, main | 18.9 | 6.2 | 1.0 | 687.9 (empty-stdin run) | 599 (engine) | n/a | 91.7 MiB | 277 MiB |
| b wasip1, Worker | 17.9 | 6.8 | 0.9 | 675.4 (empty-stdin run) | 613 (engine) | n/a | 91.7 MiB | 283 MiB |
| a js embedded, main | 17.2 | 5.5 | 0.9 | 20.2 | 606.5 (`w0load`) | 43.8 + 606.5 | 94.3 MiB | 265 MiB |
| a js embedded, Worker | 36.6 | 6.2 | 1.0 | 20.5 | 615.4 | 64.3 + 615.4 | 94.3 MiB | 263 MiB |
| a js loaded, main | 19.0 | 6.2 | 1.0 | 19.5 | 611.9 (+ pack fetch 6.2) | 45.7 + 611.9 | 81.9 MiB | 254 MiB |
| a js loaded, Worker | 13.4 | 6.6 | 0.8 | 19.2 | 594.8 (+ pack fetch 5.4) | 40.0 + 594.8 | 81.9 MiB | 255 MiB |

- "wasm linear memory" is `instance.exports.mem.buffer.byteLength` after the whole run; Go never shrinks it, so it equals the peak
  of linear memory. "Renderer working set" is Electron `app.getAppMetrics()` type `Tab` (the Worker lives in that process). The control
  run with a page that loads no wasm (CSP without `'wasm-unsafe-eval'`) shows `Tab` at 145 MiB (main) and 148 MiB (Worker), so WASM costs
  about 110-135 MiB resident on top of the page. Peak working set of the wasip1 Worker run was 358 MiB (`peakWorkingSetSize`).
  Peak memory of the Go heap inside the 94 MiB alone is not measured separately.
- `crossOriginIsolated` was false in every run; none of this needs `SharedArrayBuffer`.
- The page JS heap (`usedJSHeapSize`, main thread) was 12-15 MiB; not available in a Worker (reported 0.0).

## Evaluate latency, 12-fit golden corpus against native

Corpus: the 12-fit golden corpus exists (`eve-cyno-data/testdata/golden/gofa/corpus.json`) but this spike did not use it (the full comparison must). The spike used every `.eft` under `cynod/internal/engine/testdata/fits`
(8 files, one of them with two fits) and `cynod/internal/engine/testdata/solve` (`ref1..6`): 14 files, 15 fits (not 12). Requests are
the engine's own protocol: `parse` of each file, then `evaluate` and `validate` per parsed fit (skills `allV`), then one each of
`info`, `hash`, `render`, `searchItems`, `itemInfo`, `requiredSkills`, `canUse`, `toEsi`, `solve` (refit): 53 requests in the file
`requests.json` (scratch). Native = `cynod/cmd/wasmspike` built natively, same `engine.Run`, 8 workers, over a pipe from Node.
Latency is the round trip per request. Warm = 5 repeats per fit after the first call, median of 75 values.

| Measure | Native | WASM js, main | WASM js, Worker | WASM wasip1 (batch) |
|---|---|---|---|---|
| `evaluate`, first call per fit, median | 79.3 ms | 326.3 ms | 313.4 ms | not separable (batch) |
| `evaluate`, first call per fit, max | 94.6 ms | 365.4 ms | 349.2 ms | n/a |
| `evaluate`, warm, median | 79.7 ms | 317.8 ms (3.99x) | 307.2 ms (3.85x) | 313.8 ms main, 314.4 ms Worker (3.94x, mean of 75 in one batch minus the empty run) |
| `evaluate`, warm, max | 101.8 ms | 369.9 ms | 370.3 ms | n/a |
| `solve` refit of Rifter | 43 ms | 212 ms | 170 ms | cancelled (see below) |
| All 53 requests, summed | 1,861 ms | 7,726 ms | 7,294 ms | 7,905 ms main, 7,821 ms Worker (one batch, includes load) |

Variant a (`fit.ParseEFT` plus `gofa.Stats` only, no engine layer), in-process timers, 14 files, 5 warm repeats each, median:

| | Native `a-native` | WASM js embedded, main | embedded, Worker | loaded, main | loaded, Worker |
|---|---|---|---|---|---|
| per fit, warm | 39.67 ms | 157.9 ms (3.98x) | 158.3 ms (3.99x) | 156.6 ms (3.95x) | 158.0 ms (3.98x) |
| per fit, first call | 39.26 ms | 157.9 ms | 158.8 ms | 156.0 ms | 159.3 ms |

The main thread blocks for the whole `evaluate` (about 0.3 s per fit in b), so a plugin must run the module in a Worker.

## Byte equality (oracle dry run)

Command shape: the same 53 request lines to native and to WASM, response lines compared after removing the leading `"id":N,` (ids
differ between runs because native replayed parses). The data module's `acceptance-vectors.json` is acceptance-rule data (fixture
for `fit/solve` and the plugin), not engine requests, so it was not sent; the engine's golden fits stand in. A full comparison with the
vector file is still to be done.

| Run | Byte-equal | Differences |
|---|---|---|
| b js, main vs native | 52 / 53 | `info`: `workers` 1 vs 8 |
| b js, Worker vs native | 52 / 53 | same |
| b wasip1, main vs native | 51 / 53 | `info` as above; `solve refit` answered `context canceled` |
| b wasip1, Worker vs native | 51 / 53 | same |
| a js (4 builds) vs `a-native` | 14 / 14 each | none |

js main and js Worker are equal to each other on 52 / 53 (the same `info` line). The `info.workers` field must be excluded by the comparison
(or the WASM build must report the native count). The wasip1 `solve` loss is a harness effect: the engine cancels in-flight requests when
stdin ends (`rpc.Serve` returns at EOF; same on native with an immediate EOF), and a synchronous WASI shim can give stdin only as one
buffer that ends. All other requests (51 of 53 byte-equal; the second miss is `info`) were answered correctly.

## Findings the real build must handle

1. wasip1 has no interactive stdin in a page. Go's single-threaded wasm scheduler stops while `fd_read` blocks. A request/response
   loop over wasip1 needs a non-blocking stdin plus a `poll_oneoff` that waits (Worker + `Atomics.wait`, so `SharedArrayBuffer` and
   cross-origin isolation headers) or a batch model (one run per batch). Not built and not measured.
2. `GOOS=js` needs a small Go `main` that bridges `engine.Run` (reads a stream) to `handle(line)`; the spike used an `io.Pipe` and a
   callback `cynoOut(line)`; a real build wraps it as a Promise per request id.
3. Engine load costs 0.6-0.7 s in WASM (0.155 s native) every time a Worker starts, so keep one Worker alive per plugin page.
4. The `info` response reports `workers: 1`. `evaluate` does not use the 8-worker pool (only solve and jobs do), and variant a, which has no pool, shows the same 3.98x, so the slowdown comes from WASM itself, not from the pool.
5. Memory: about 82-100 MiB of linear memory plus a page; with the control subtracted, 110-135 MiB resident. The overlay envelope
   (`budget`: 350 MB at 20 s after ready) is for the whole host, so a plugin that loads the module should be given its own number
   when `budget` gets a WASM step. Not measured against the budget step.
6. `'wasm-unsafe-eval'` is the only CSP change the page needed (test CSP above); `WebAssembly.compile` of the module and
   `new Worker(url)` both worked under `worker-src 'self'`. Plugin CSP today is `script-src 'self'` (`host/src/plugincsp.ts:7`).

## Recommendation: `GOOS=js GOARCH=wasm`

Evidence: same size (8,728,462 vs 8,679,786 bytes raw, 0.6 % apart), same latency (307-318 ms vs 314 ms warm), same memory (94-100 MiB
vs 91.7 MiB) and same byte equality, but only the js target answers one request at a time: the Go runtime ships `wasm_exec.js` and
calls back into JS, so a Promise per request id works without a custom WASI shim, without `SharedArrayBuffer`, and without COOP/COEP
headers. wasip1 costs a 35-line shim now and a blocking-stdin design (finding 1) later, and a batch run cancels its last request at EOF.
wasip1 would only win if a non-browser WASI host (wasmtime, Node `node:wasi`) were a goal; it is not a goal.

## Exact commands

Scope wrapper (`cap.sh`, scratch): `systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 -p CPUQuota=800% nice -n 10 timeout <s> <cmd>`.

```
# variant b (in cynod/cmd/wasmspike, untracked; main_js.go pipes engine.Run to cynoSend/cynoOut, main_wasip1.go uses os.Stdin/os.Stdout)
cap.sh 600 env GOOS=js GOARCH=wasm go build -o out/b-js.wasm ./cmd/wasmspike
cap.sh 600 env GOOS=wasip1 GOARCH=wasm go build -o out/b-wasip1.wasm ./cmd/wasmspike
cap.sh 600 go build -o out/b-native ./cmd/wasmspike
# variant a (scratch module requiring eve-cyno.dev/go/data v0.8.1-0.20261111125145-afdef55ebb31; GOFLAGS=-mod=mod GOPROXY=off)
cap.sh 600 env GOOS=js GOARCH=wasm go build -tags embedpack -o out/a-embed-js.wasm .
cap.sh 600 env GOOS=js GOARCH=wasm go build -o out/a-load-js.wasm .
# sizes
gzip -9 -c f.wasm | wc -c ; brotli -q 11 -c f.wasm | wc -c
# Electron 44.8.0 page (the electron binary in host/node_modules), CFG in {b-js,a-embed-js,a-load-js,b-wasip1}, MODE in {main,worker}
CFG=b-js MODE=worker cap.sh 300 electron main.js
# control: CSP="default-src 'none'; script-src 'self'; connect-src 'self'; worker-src 'self'"
```

No network access was needed: Go modules came from the local module cache, Electron from an installed `host/node_modules`. No neural-network
inference, no `test.sh`. TinyGo is not installed and was not tried.

## Not measured

- A native `cynod engine` with the Worker-style interactive wasip1 stdin (finding 1).
- Variant b with the pack loaded beside (needs an engine change).
- Peak Go heap separate from linear memory; the 16 MiB-per-file and 32 MiB-per-archive limits were checked only by size
  (8.7 MB raw, 3.0 MB gzip), not by building an archive.
- The acceptance-vectors file as engine requests, and the effect of `-ldflags="-s -w"` or `wasm-opt` on size.
- Windows and macOS (Linux only).

## Addendum: custom-scheme probe (2026-11-23)

The probe is throwaway scratch, not committed; this addendum is its only output.

### Setup

- Electron 44.8.0 (Chromium 152.0.7977.167), the binary in `host/node_modules/electron`, read only; Xvfb display,
  hidden `BrowserWindow`. Renderer sandbox on (no `--no-sandbox`, unlike the first spike).
- Scheme: the product's single `protocol.registerSchemesAsPrivileged` call (`eve-plugin` and `eve-host`, each `standard`, `secure`,
  `supportFetchAPI`; `host/src/hostscheme.ts`). Page webPreferences as a plugin main page (`host/src/plugins.ts:1108`): partition
  `persist:plugin-dev.evecyno.probe`, `sandbox`, `contextIsolation`, no Node, no `webviewTag`, `backgroundThrottling: false`. No preload.
- Handler: `ses.protocol.handle('eve-plugin', ...)` shaped like `plugins.ts:784-810`: host check, the product Content-Type table
  (`.wasm` is `application/wasm`, `host/src/loader.ts`), `X-Content-Type-Options: nosniff`, the CSP header on every response, the body
  as a `ReadableStream` in 256 KiB chunks. No webRequest filter and no egress proxy, so CSP alone decides the remote checks below.
- CSP: the string the product's compiled `csp()` returns (`host/src/plugincsp.ts`), for an empty grant:
  `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`
  ("off"), and the same with `script-src 'self' 'wasm-unsafe-eval'` ("on"). The "grant" variants pass one granted origin (a local
  HTTP server that sends `Access-Control-Allow-Origin: *`), so `connect-src` and `img-src` name it. Two split variants put the token on
  one response type only: "split-html" (the document only) and "split-js" (Worker scripts only).
- Module: the variant b js build from above (8,728,462 bytes, SHA-256 `3c3fbc54...`) and its `wasm_exec.js` (Go 1.27.4),
  served as `dogma.wasm`; not rebuilt. Contexts: the page, a classic Worker (`importScripts('wasm_exec.js', ...)`) and a module Worker
  (`import './wasm_exec.js'` as a side-effect module), all from `eve-plugin://dev.evecyno.probe/`.
- Every run: `systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 -p CPUQuota=800% nice -n 10 timeout 300` then `xvfb-run -a electron main.js`. Machine load from other jobs on the machine was not controlled.

### Results: CSP and scheme (each cell: page / classic Worker / module Worker)

| Check | off | on | off-grant | on-grant | split-html | split-js |
|---|---|---|---|---|---|---|
| `WebAssembly.compile` (8-byte empty module) | CE / CE / CE | ok / ok / ok | CE / CE / CE | ok / ok / ok | ok / CE / CE | CE / ok / ok |
| `new WebAssembly.Module(bytes)` | CE / CE / CE | ok / ok / ok | CE / CE / CE | ok / ok / ok | ok / CE / CE | CE / ok / ok |
| `WebAssembly.instantiate(bytes)` | CE / CE / CE | ok / ok / ok | CE / CE / CE | ok / ok / ok | ok / CE / CE | CE / ok / ok |
| `compileStreaming(fetch('dogma.wasm'))` | CE / CE / CE | ok / ok / ok | CE / CE / CE | ok / ok / ok | ok / CE / CE | CE / ok / ok |
| `instantiateStreaming(fetch('dogma.wasm'), go.importObject)` | CE / CE / CE | ok / ok / ok | CE / CE / CE | ok / ok / ok | ok / CE / CE | CE / ok / ok |
| `eval('1')`, `new Function('return 1')` | EvalError everywhere | EvalError everywhere | EvalError everywhere | EvalError everywhere | EvalError everywhere | EvalError everywhere |
| `setTimeout('globalThis.__wc = 1')` | not run (all) | not run (all) | not run (all) | not run (all) | not run (all) | not run (all) |
| same-origin Worker `new Worker('ping.js')` (nested in Workers) | ok (all) | ok (all) | ok (all) | ok (all) | ok (all) | ok (all) |
| `blob:` and `data:` Worker | refused (all) | refused (all) | refused (all) | refused (all) | refused (all) | refused (all) |
| fetch from the granted origin | refused (all) | refused (all) | ok (all) | ok (all) | refused (all) | refused (all) |
| `WebAssembly.compile` of those fetched bytes | n/a | n/a | CE (all) | ok (all) | n/a | n/a |
| fetch from an origin not in `connect-src` | refused (all) | refused (all) | refused (all) | refused (all) | refused (all) | refused (all) |

CE is `CompileError`. In every context `isSecureContext` is true, the origin is `eve-plugin://dev.evecyno.probe` and `crossOriginIsolated`
is false.

- The token is the only change the page and both Worker forms need. No scheme privilege beyond the product's three is needed, and
  `instantiateStreaming` works with the product's `application/wasm` type, `nosniff` and a chunked stream body.
- A dedicated Worker, classic or module, obeys the CSP of its own script response, not the page's (the split runs). So the per-plugin
  rule holds only because the handler sends the header on every response, Worker scripts included.
- `eval`, `new Function` and string timers stay blocked with the token. A string `setTimeout` throws nothing: its code does not run and a
  `script-src` violation is reported. `blob:` and `data:` Workers are refused in the page and inside Workers. The console names the
  rule ("'worker-src' was not explicitly set, so 'script-src' is used as a fallback"). The `Worker` object fires an `error` event with an
  empty message, and the creating context gets a `securitypolicyviolation` event with `effectiveDirective` `worker-src`.
- Remote bytes: without a grant, `connect-src 'self'` refuses the fetch. With a granted origin the bytes arrive and compile once the
  token is there; without the token they do not compile. An origin outside `connect-src` is refused in every case.
- Error shape: a CSP refusal is a `CompileError` whose message says "'unsafe-eval' is not an allowed source of script", even though
  the missing token is `'wasm-unsafe-eval'`. Without the token, `compileStreaming(fetch(<refused URL>))` also reports `CompileError`,
  not the fetch error. A client should key on the error name, not on the message text.

### Results: instantiate time and memory (token on, empty grant, the 53 requests above plus 75 warm `evaluate`)

Times in ms. "stream" is `instantiateStreaming` (fetch, compile and instantiate in one call); "bytes" is the shape of the first spike (fetch to
`arrayBuffer`, `compile`, `instantiate`). Ready is `go.run` to `engine.ready`; engine load is its `loadMs`. Stream rows: median of 3
runs, range in brackets. Bytes rows: 1 run.

| Context | stream | fetch / compile / instantiate (bytes) | ready | engine load | total to ready | warm `evaluate` median | 53 requests summed |
|---|---|---|---|---|---|---|---|
| page, stream | 21.0 (20.9-22.0) | | 702.2 (679.3-720.0) | 656 | 723.2 (701.4-741.0) | 317.2 | 7,530 |
| classic Worker, stream | 20.2 (19.3-20.9) | | 680.9 (673.3-748.7) | 639 | 701.2 (694.2-768.0) | 309.4 | 7,367 |
| module Worker, stream | 19.7 (19.1-21.9) | | 688.6 (683.1-707.6) | 645 | 708.3 (705.0-726.7) | 313.0 | 7,445 |
| page, bytes | | 15.6 / 7.3 / 1.0 | 692.2 | 651 | 716.2 | 312.3 | 7,473 |
| classic Worker, bytes | | 13.3 / 7.2 / 1.0 | 687.8 | 646 | 709.3 | 325.9 | 7,562 |
| module Worker, bytes | | 21.9 / 7.5 / 1.0 | 719.7 | 670 | 750.1 | 316.5 | 7,621 |

| Memory | page | classic Worker | module Worker |
|---|---|---|---|
| wasm linear memory at `engine.ready` | 70.5 MiB | 70.5 MiB | 70.5 MiB |
| wasm linear memory after the run (all 4 runs) | 94.0-99.3 MiB | 94.0-100.3 MiB | 94.0-101.0 MiB |
| renderer (`Tab`) working set after the run, token on (4 runs) | 230-236 MiB | 234-238 MiB | 229-241 MiB |
| renderer working set, control (token off, compile refused, 1 run) | 91 MiB | 94 MiB | 93 MiB |
| difference | +139-145 MiB | +140-144 MiB | +136-148 MiB |

- The times match the first spike (720.7 ms Worker and 745.8 ms main, total to ready over http) within run-to-run spread; the scheme and the stream body add nothing measurable.
  Engine load (631-702 ms) still dominates; fetch plus compile plus instantiate is about 20 ms.
- Every one of the 12 token-on runs answered the 53 requests byte for byte as the first spike's Worker run did (SHA-256 per response line, ids
  stripped as above), so the scheme and the CSP change no answer.
- The resident cost under Xvfb is +136-148 MiB over the control, above the first spike's +110-135 MiB on the X11 desktop. The display and the
  control differ (the first spike's control was 145-148 MiB), so `budget-wasm` on the real desktop decides the number; none is set here.

### Verdict for the real build

- Client: the classic Worker stays the default; the module Worker works as well (`wasm_exec.js` imported as a side-effect module).
- Scheme: no privilege change; `hostscheme.ts` stays unchanged. The CSP change is the one `script-src` token, applied per response.
- Nothing here contradicts the design. The split runs back the header-on-every-response mechanism. The error-shape notes above are
  inputs for the client (reason `compile` from `CompileError` by name) and for the tests (`WC-blob-worker` checks the violation event
  or the missing message, not the error text; `WC-eval` checks string timers by effect).
- Not covered: the product preload, the webRequest filter and the egress proxy (both refuse remote origins as a second layer), the
  serve budget, Windows and macOS. GUI step `wasm-csp` runs the real `plugins.ts` path.
