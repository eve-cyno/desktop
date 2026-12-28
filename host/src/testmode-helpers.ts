// Helpers shared by the test modes that run in Electron but are decided by plain logic, so a node selftest can check them
// (selftest-testhelpers.ts). No electron import at run time: only types.
import fs from 'node:fs';
import path from 'node:path';
import type { WebContents } from 'electron';

// ---- allowedHost: did the network, not the app, fail? ----------------------------------------------------------------------------
// test.sh and test.ps1 probe https://data.eve-cyno.dev/v1/health from the host before the GUI group and export EVECYNO_TEST_NET=up|down.
// The sandbox plugin's `allowedHost` fetch is a positive control for the allowed network host. When the host itself cannot reach the
// internet, a failed fetch proves nothing: it is a SKIP (never a PASS). When the network is up (or nothing was said), it is a FAIL.
export type AllowedHostVerdict = { kind: 'ok' } | { kind: 'skip'; line: string } | { kind: 'fail'; why: string };
export function classifyAllowedHost(net: string | undefined, report: string | undefined): AllowedHostVerdict {
  if (report !== undefined && report.startsWith('ok')) return { kind: 'ok' };
  if (net === 'down') return { kind: 'skip', line: 'SKIP allowedHost (network down)' };
  return { kind: 'fail', why: `allowedHost=${report ?? 'missing'}` };
}

// ---- one way to crash a renderer ---------------------------------------------------------------------------------------------------
// forcefullyCrashRenderer alone is not always delivered (docs/platform-notes.md): when no `render-process-gone` comes within the grace,
// the renderer process is killed. Resolves 'event' when the crash came by itself, 'killed' when the kill was needed; rejects when the
// event never comes within waitMs (the caller's check then fails with that text).
export const CRASH_GRACE_MS = 1500;
export type CrashOptions = { graceMs?: number; kill?: (pid: number) => void };
export function crashRenderer(wc: WebContents, waitMs = 5000, o: CrashOptions = {}): Promise<'event' | 'killed'> {
  const graceMs = Math.min(o.graceMs ?? CRASH_GRACE_MS, waitMs);
  const kill = o.kill ?? ((pid: number) => { process.kill(pid, 'SIGKILL'); });
  return new Promise((resolve, reject) => {
    let how: 'event' | 'killed' = 'event';
    let settled = false;
    const timers: NodeJS.Timeout[] = [];
    const finish = (f: () => void): void => { if (settled) return; settled = true; timers.forEach(clearTimeout); try { wc.off('render-process-gone', onGone); } catch { /* the web contents is already destroyed */ } f(); };
    const onGone = (): void => finish(() => resolve(how));
    wc.on('render-process-gone', onGone);
    const pid = wc.getOSProcessId();
    wc.forcefullyCrashRenderer();
    timers.push(setTimeout(() => {
      how = 'killed';
      if (pid > 0 && pid !== process.pid) { try { kill(pid); } catch { /* already gone (ESRCH) */ } }
    }, graceMs));
    timers.push(setTimeout(() => finish(() => reject(new Error(`no render-process-gone within ${waitMs} ms`))), waitMs));
  });
}

// ---- the log lines of this run only -----------------------------------------------------------------------------------------------
// All GUI steps of one test.sh run share one profile, so logs/eve-cyno.log (and .1/.2 after a rotation) also holds the lines of earlier
// steps (e.g. cynod and other stderr lines that hold a fake server's URL). A step that scans the log for its own fake server's
// address or key must look at its own lines only: LogFile writes `${new Date().toISOString()} ${line}`, a 24-character prefix that sorts
// as time. Lines before `startIso` and lines without that prefix are dropped; a missing dir or file gives ''.
export function runLogLines(logsDir: string, startIso: string): string {
  const kept: string[] = [];
  // Read order: newest file first. A rotation between two reads renames .log to .1 and .1 to .2; reading oldest first could then skip the
  // old .log (this run's newest lines). Newest first can only read a line twice, which is harmless for `includes` scans.
  for (const f of ['eve-cyno.log', 'eve-cyno.log.1', 'eve-cyno.log.2']) {
    let text = '';
    try { text = fs.readFileSync(path.join(logsDir, f), 'utf8'); } catch { /* no such file */ }
    for (const line of text.split('\n')) if (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/.test(line) && line.slice(0, 24) >= startIso) kept.push(line);
  }
  return kept.join('\n');
}

/** Which data-frame figure MPL-frame-budget judges against the (always 16 ms) FRAME_BUDGET_MS, from `app.getGPUFeatureStatus()['2d_canvas']`.
 *  `enabled*`: a hardware canvas, so the probe's 1 px getImageData is a GPU flush and sync (pipeline latency, not main-thread cost): judge `work` (field 2 minus field 4, recording without the readback).
 *  `disabled_*` / `unavailable_*`: a software canvas, where the readback forces the raster on the main thread: judge `frames` (field 2, the readback included).
 *  Anything else (undefined, '', an unknown word) is null: the check fails, it never guesses. */
export function frameBudgetMetric(gpu2d: string | undefined): 'work' | 'frames' | null {
  if (typeof gpu2d !== 'string') return null;
  if (gpu2d.startsWith('enabled')) return 'work';
  if (gpu2d.startsWith('disabled_') || gpu2d.startsWith('unavailable_')) return 'frames';
  return null;
}

/** `app.getGPUFeatureStatus()` returns placeholders (`disabled_software` / `disabled_off`) until the GPU process sends its first feature info (`gpu-info-update`, about 60-100 ms after ready).
 *  The status is settled only when an update was seen AND `app.getAppMetrics()` lists a GPU process. */
export function gpuStatusSettled(sawUpdate: boolean, gpuProcs: number): boolean {
  return sawUpdate && gpuProcs > 0;
}

/** The budget of MPL-frame-budget's motion kinds (ease, cross-fade, layer fade) above a page dpr of 2.5 (map-plugin-dpr3-text150: OS scale 2 x text size 150 % = dpr 3).
 *  Why it is not 16 there: the probe itself. Its 1 px getImageData after every frame moves the Map's canvas and its cache to a CPU bitmap (Chromium's readback
 *  fallback), while the bitmap a fade starts from is a new canvas that stays on the GPU, so every fade frame reads that bitmap back from the GPU. Traces on the
 *  PC (RTX 4080, desktop b41ef45e, 2026-11-21): per fade frame DoReadbackARGBImagePixels about 7 ms and DoWritePixels 2-3.4 ms on the GPU main thread, the page
 *  waiting about 11 ms in WaitForGetOffset, at dpr 2 and dpr 3 alike. At dpr 2 the wait falls in the readback (field 4, not judged); at dpr 3 Chromium flushes the
 *  CPU canvas inside drawImage, so it can fall in the recording that `work` judges: layer fade `work` p95 16.3 (a --perf run at a8d901c5), 15.5, 5.6, 15.5,
 *  15.7 ms over five dpr 3 runs, frame max 16.6 ms; dpr 2 p95 2.6-2.7. With the probe never on, the same layer fades at dpr 3 keep every canvas on the GPU and draw in
 *  about 0.1 ms per frame at p50 (n3 shows two 11-14 ms frames at each fade start, probably rebuild frames, not proven), at the display's 10 ms interval.
 *  Budget: the highest frame seen (16.6 ms) plus 20 %, rounded up to a whole ms.
 *  Only the hardware-canvas metric `work` gets the raise. The evidence above covers that path alone. On a software canvas (metric `frames`) there is no GPU snapshot
 *  readback: the figure is real raster cost, so the budget stays 16 ms at every dpr.
 *  The ease never takes the snapshot path (dpr 3 ease p95 4.3-4.5 ms) and would pass 16 ms; it stays in the raise for simplicity (one budget for all three motion kinds). */
export const HIGH_DPR_MOTION_BUDGET_MS = 20;
/** FRAME_BUDGET_MS up to a page dpr of 2.5, HIGH_DPR_MOTION_BUDGET_MS above it and only at metric `work` (a larger base is kept). At metric `frames` the base stays at every dpr. A dpr that is not a number keeps the base. */
export function motionFrameBudgetMs(frameBudgetMs: number, pageDpr: number, metric: 'work' | 'frames'): number {
  return metric === 'work' && pageDpr > 2.5 ? Math.max(frameBudgetMs, HIGH_DPR_MOTION_BUDGET_MS) : frameBudgetMs;
}
/** A motion kind's judged p95 against motionFrameBudgetMs; a p95 that is not a number fails (NaN compares false). */
export function motionWithinBudget(p95: number, frameBudgetMs: number, pageDpr: number, metric: 'work' | 'frames'): boolean {
  return p95 <= motionFrameBudgetMs(frameBudgetMs, pageDpr, metric);
}
