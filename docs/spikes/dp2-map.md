# Map plugin spikes

The throwaway code was never merged. Only the numbers and decisions are recorded here. Runs: headless on the private Xvfb display (`scripts/headless.sh npm --prefix host run test:spike-map`), pack `sde.universe` build `3607705_20261012` at the time of the run (522 578 bytes, 5485 systems; the bundled pack is now build `3682781_20261110`: the same 5485 systems (one renamed, Arzad is Starkman) and two more gates), Electron as pinned in `host/package.json`, software raster (no GPU on Xvfb). The run count and the max values of the canvas spike were not recorded.

## Data transport, start time and memory

Method: a test-only host method `test.packBytes` returns `new Uint8Array(readFileSync(universe.json))`; the fixture page calls it 20 times, checks `instanceof Uint8Array` in the main world, hashes with `crypto.subtle` against `manifest.json`, then decodes with the real `decodePack` (`JSON.parse(new TextDecoder().decode(b))` into typed arrays). `test.blob({ mib })` returns a filled `Uint8Array` of 1, 4 and 8 MiB.

Results (run 1 of 3; the other two differ by under 1 ms on p50 and under 2 ms on p95):

| Step | p50 ms | p95 ms |
| --- | --- | --- |
| `test.packBytes` call (port + contextBridge) | 1.0 | 1.5 |
| SHA-256 | 0.3 | 0.7 |
| decode into the typed-array model | 4.8 | 13.4 |
| page ready to decoded (call + sha + decode), n = 20 | 6.0 | 15.6 |
| `open()` to decoded, cold page, n = 5 | 41.7 | 96.4 |

- The main world receives an intact `Uint8Array` (`Object.prototype.toString` = `[object Uint8Array]`, `instanceof Uint8Array` true); every one of the 20 hashes and byte counts equals `manifest.json`.
- Blobs: 1 MiB 2.9 ms, 4 MiB 3.9 ms, 8 MiB 6.9 ms, all intact (first and last byte checked).
- Renderer working set (`app.getAppMetrics()`, matched by the view's `getOSProcessId()`): one cold page, before 101.6 MiB, after one decode 118.7 MiB, delta 17.1 MiB (3 runs: 14.7 to 17.1 MiB). A page that decodes 20 times and holds three blobs rises by 100 to 120 MiB (buffer churn, not retained data).
- Stop rules: p95 open to decoded 96 ms (limit 1000), memory delta 17 MiB (limit 300), one transport works. None tripped.

Decisions:

- **Transport form: `bytes`.** `data.getPack` returns `bytes: Uint8Array` (no `text` fallback).
- **`START_BUDGET_MS` = 100** (in-page page-ready -> decoded budget; 2 x p95(page ready to decoded) = 31.2 ms, rounded up to 100 ms). Cold `open()` to decoded measured 96 ms at p95 including the page load, so a 100 ms budget for the data step alone is wide. The whole cold `host.open -> ready` check (`MPL-start-budget`) uses 500 ms (raised from 300 ms: the first cold run after a fresh build took about 320 ms, steady state is about 145 ms; the check catches a pathology, not drift): the spike cold open p95 of 96 ms is the max of n = 5, and the real plugin has a bigger bundle, handlers and the host-side sha check. Also, the n = 20 p95 equals the max of 20 (the first, cold-JIT call), and later cold opens may reuse Chromium's spare renderer.
- **Memory delta: 17 MiB** per plugin renderer for one decoded universe (info only). This is the data only, not checked with a forced GC. At dpr 2 the on-screen canvas plus the cache canvas add about 2 x 25.6 MB.
- **Shape caveat.** The transport spike sent a bare `Uint8Array`; the real shape nests it in `{ id, version, sha256, size, bytes }` (untested). The host must return `new Uint8Array(readFileSync(...))` with byteOffset 0, not a pooled Buffer.

## Service limits against the map's contract

Method: `host/src/loadtest-mapservice.ts` (opt-in: `npm --prefix host run test:load-map` or `EVECYNO_LOAD_TESTS=1 ./test.sh --unit`; run headless, node only). The real `ServiceBroker` and the real validator worker, the map's real contributed schemas from `plugins/map/plugin.json`, a fake provider that answers each invoke with the sample result after a hold time. Default limits (20 calls/s per consumer and provider, 8 in flight, 256 KiB, 250 ms validation budget). One Linux machine, so a slower machine will measure higher; none of these numbers is a guarantee for one.

Payload sizes: 1000 markers with no free text are 151.8 KB, with 40 chars of text 191.8 KB, and 260.8 KB is the most 1000 markers can carry under the cap (about 200 chars of text each). Markers with the full 200 + 200 chars of text are about 563 B each, so a call fits about 460 of them.

| Check | Result |
| --- | --- |
| `LM-validate-256k` (setLayer just under 256 KiB, 30 runs after 5 warm-up) | PASS, p50 1.6 ms, p95 1.7 ms, max 2.3 ms (limit 100 ms) |
| validate 64 KiB / 128 KiB (INFO) | p95 1.7 ms / 1.5 ms |
| validate 1000 markers, 40 chars of text (INFO) | p50 1.5 ms, p95 1.9 ms |
| `LM-intel-sustained` (4 calls/s x 25 markers, 30 s) | PASS, 120 calls ok, 0 rate_limited, p95 7.3 ms |
| `LM-burst-in-flight` (9 at once, provider holds 200 ms) | PASS, ok = 8, rate_limited = 1 |
| `LM-no-breaker` (eight 256 KiB calls at once) | PASS, all ok, 229 ms for all eight; the next 256 KiB call is ok (203 ms, no breaker open) |
| Busy layer, full 1000-marker setLayer (192 KB) at 5, 10 and 20 calls/s, 10 s each (INFO) | 0 refused at all three rates, p95 24 ms (20 ms of it the fake provider's hold) |
| Same, 1000 markers with full text (563 KB) | `too_large` on every call (cap is 262144 bytes; correct and immediate, p95 1 ms) |
| Delta use: one 1000-marker setLayer, then updateMarkers of 25 at 10/s, 10 s (INFO) | all ok, p95 21 ms |

Stop rule: `LM-validate-256k` and `LM-intel-sustained` both pass, so no escalation. Host limits and the API are unchanged.

Verdict on the layer-per-call model (a consumer sends its whole layer with `setLayer`): it holds against a busy layer. Validation took about 2 ms at 256 KiB on a text-heavy payload (the markers' free text); the value-dense worst case (about 25k integers, for example 16 routes x 512 legs, area ids, or 1000 markers x 8 one-character tags) was not measured, so the factor of 100 under the 250 ms budget holds for text-heavy payloads only. The byte cap is the limit that bound in these tests. The call rate was never exercised above 20 calls/s; what bound in the 9-at-once test was the 8-in-flight cap, not the rate limit. At 20 full setLayer calls/s with 1000 markers, nothing was refused (3.8 MB/s of JSON through the broker); the only way to hit a limit is to send more than 256 KiB, which a 1000-marker layer does only if every marker carries about 200+ chars of free text, so a consumer with long texts must keep to about 460 markers per call or use `updateMarkers` for the rest.

A 1000-marker layer with expiry: `expiresAt` is evaluated in the map, so expiry needs no call at all; a consumer re-sends only when the content changes. The sustained cost of a rate-limited consumer (20/s) is no problem for the broker. Open points for the real map (not measured here, because the provider is fake): the map's own handling time for a 1000-marker `setLayer` (`MPL-busy-layer` measures the draw side) and the 8-in-flight cap when a provider takes longer than 200 ms per call (a provider that needs 1 s per call and is sent 20 calls/s refuses the ninth call in flight with `rate_limited`, so a consumer should keep one `setLayer` in flight per layer). Not too weak for v1: no case here needs pub/sub or a higher limit.

## Canvas performance with the whole universe

Method: a 1600 x 1000 canvas in a plugin page (software raster on Xvfb), 5228 drawn nodes and 6943 gates at universe fit, each case over 120 frames at dpr 1 and dpr 2 (`--force-device-scale-factor=2`). Every frame ends with a 1 px `getImageData`, so the time includes the raster. These are software-raster timings on Xvfb with forced readback per frame. They exclude compositing and present of the 3200 x 2000 backing store, and a GPU canvas can flip to software on `getImageData` readback. Many Linux users run software raster on slower CPUs. The full-vs-cached choice still holds (2.6x over the 8 ms rule). Nodes are batched per security band (one path per band), gates are one path. Cases: full redraw; the same plus 500 marker rings; zoom x8 around Jita with labels of the visible nodes (culled to the viewport); cached static layer (offscreen canvas) blit plus the dynamic ring layer, with a 20 x 12 px pan jitter per frame; 10 000 hit-grid queries (`HitGrid`, 10 px radius).

| Case (p50 / p95 ms) | dpr 1 | dpr 2 |
| --- | --- | --- |
| full redraw | 4.3 / 5.0 | 17.4 / 20.9 |
| full redraw + 500 rings | 7.3 / 7.7 | 21.6 / 24.1 |
| zoom x8 with labels | 1.0 / 1.1 | 5.4 / 6.5 |
| cached blit + 500 rings | 2.9 / 3.2 | 5.6 / 6.5 |
| 10 000 hit queries, total | 33.5 ms | 32.0 ms |

Hit queries: 3.3 us each, p95 of a 100-query batch 0.4 to 0.5 ms. The cached layer builds in 1.5 to 2.4 ms, but that is recording only (no flush). The real rebuild is about the full-redraw raster (17.4 to 20.9 ms at dpr 2), so one dropped frame per zoom settle, accepted. The scaled blit during the 120 ms zoom window was not measured (the spike blits 1:1 at integer offsets). The renderer must oversize the cache or rebuild on pan end, and measure the rebuild at dpr 2.

Labels: names placed right of the node, 10 px sans-serif, around Jita. Colliding labels as a share of visible labels, by on-screen median neighbour distance: 20 px 80 %, 30 px 50 %, 40 px 9 %, 50 px 8 %, 60 px 1 %, 75 px 0 %, 90 px and 120 px 0 %. The captured PNGs agree: at 30 px names overprint in every dense cluster, at 60 px the Jita view reads cleanly with no overlap.

Stop rule: the cached blit p95 is 6.5 ms (limit 16 ms). Not tripped.

Decisions:

- **Draw strategy: `cached`.** Full redraw at dpr 2 is 20.9 ms p95 (limit 8 ms). Static layer redrawn 120 ms after the last zoom step, pan by blit, dynamic layer every frame.
- **`FRAME_BUDGET_MS` = 16** = max(16, 2 x 6.5 ms). It is a draw work-time budget per frame (the canvas spike's metric), not an rAF interval budget (a vsync is about 16.7 ms). `MPL-busy-layer` measures draw work time p95 <= 16.
- **`label-min` = 60 px** (first value, 1 % collisions; 40 px still shows 9 %).
  - Limitation: at 900 x 600 only about 9 of 65 regions show labels at fit (Fountain 35 px, median region 45 px); at 1600 x 1000 60 of 65 (Fountain exactly 60). The universe view needs zoom 12.2x at 1600 x 1000 and 21.1x at 900 x 600.
  - The collision rates (1 % / 9 % / 50 % at 60 / 40 / 30 px) come from one viewport around Jita, with widths estimated at 5.4 px per char (not `measureText`). Uppercase null-sec names at 10 px are wider, so collisions are underestimated.

Not measured: the real `LayerStore.setLayer` and the page's sync cost for 1000 markers (the load test uses a fake provider that answers with the sample result), so the ~24 ms p95 per 1000-marker call is the broker and validator path only.
