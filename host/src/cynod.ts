// Spawns and supervises the Go sidecar; one JSON object per line on its stdio.
import { spawn, ChildProcess } from 'node:child_process';
import readline from 'node:readline';
import { EventEmitter } from 'node:events';
import { sidecarEnv } from './sidecarenv';

/**
 * `unanswered`: the request left the host and no answer came (the host's own limit ran out, or cynod exited with the call open), so the sidecar may
 * have done the work. Set only by `call` itself, never for a call that was not sent; the fitting writes read it (hostapi/esiwrite.ts), because a
 * write that may have reached ESI is never sent again.
 */
export type RpcError = { code: string; message: string; unanswered?: true };
/** The rejection of a call the sidecar did not answer within the host's limit for it. */
export const callTimeout = (method: string): RpcError => ({ code: 'timeout', message: `${method} timed out`, unanswered: true });
type Pending = { resolve: (v: unknown) => void; reject: (e: RpcError) => void; timer?: NodeJS.Timeout };

// A call that gets no answer fails after this long. A call that legitimately waits (vault.wait: the user signs in in a
// browser) has its own entry in CALL_LIMITS below (0: none).
export const DEFAULT_CALL_TIMEOUT_MS = 30_000;
// Methods the sidecar legitimately answers late, with the limit the host gives them (0: none, the sidecar has its own).
// hotkeys.portalBind: the user may have to confirm a system dialog; the sidecar waits up to 2 min for it.
// vault.refresh waits on a keychain call, which cynod bounds at 60 s (a late answer would otherwise read as a timeout for a call that
// then succeeds). vault.remove first waits for a token refresh of that character to end, its rotation included (the SSO's token request
// and JWKS fetch at 20 s each, the keychain write at 60 s: about 100 s), then deletes the keychain entry (60 s): 170 s.
// The vault secret get/set/delete calls (AI provider and data API keys) wait on a keychain call too: 65 s, above the 60 s keychain bound.
// vault.wait is bounded by the caller (VaultService passes its own limit).
// esi.get and esi.lookup: cynod ends every call by its own deadline (broker.CallDeadline, 25 s) and answers timeout; the host waits longer, and a Go
// test (TestCallDeadlineBelowHostLimit) reads this constant to check the gap is at least 2 s.
export const ESI_GET_HOST_LIMIT_MS = 30_000;
// esi.forget and esi.keepPartitions: best effort; a forget that does not answer within 5 s counts as failed and is sent again after a
// short delay and at the next cynod start (esiforget.ts EsiForgets), so a stuck disk does not hold a revoke or the start for 30 s.
// esi.saveFitting and esi.deleteFitting: cynod ends them by the same CallDeadline as esi.get, so they get the same host limit. A write the
// host stops waiting for is `unanswered` (RpcError) and is never sent again.
const CALL_LIMITS: Record<string, number> = { 'hotkeys.portalBind': 150_000, 'vault.wait': 0, 'vault.remove': 170_000, 'vault.refresh': 150_000, 'esi.get': ESI_GET_HOST_LIMIT_MS, 'esi.lookup': ESI_GET_HOST_LIMIT_MS,
  'esi.setWaypoint': ESI_GET_HOST_LIMIT_MS, 'esi.saveFitting': ESI_GET_HOST_LIMIT_MS, 'esi.deleteFitting': ESI_GET_HOST_LIMIT_MS,
  'esi.forget': 5_000, 'esi.keepPartitions': 5_000, 'vault.secretGet': 65_000, 'vault.secretSet': 65_000, 'vault.secretDelete': 65_000 };
// The notification that tells cynod the host stopped waiting for a request (cynod/internal/rpc CancelMethod): cynod cancels that
// request's handler and answers neither it nor the notification.
const CANCEL_METHOD = '$/cancel';
// Windows: how long stop() lets cynod end on its own after its stdin is closed before it kills it. cynod's serve returns on the EOF
// within rpc.HandlerGrace (1.5 s) and drains a token rotation for at most 3 s (cmd/cynod rotationDrain).
export const STOP_GRACE_MS = 5_000;
export const timeoutFor = (method: string): number => Object.hasOwn(CALL_LIMITS, method) ? CALL_LIMITS[method] : DEFAULT_CALL_TIMEOUT_MS;

// Restart n (1-based) waits 500 ms * 2^(n-1), at most 30 s. After MAX_RESTARTS restarts without a reset the supervisor
// stops; calls then fail with sidecar_down. A run of RESET_UPTIME_MS or more resets the counter.
export const restartDelay = (n: number): number => Math.min(500 * 2 ** (n - 1), 30_000);
const MAX_RESTARTS = 5;
const RESET_UPTIME_MS = 60_000;
/** `cynod serve` exits with this when another cynod holds the data directory (cmd/cynod exitLocked): a restart would find the same lock, so none is tried. */
export const CYNOD_EXIT_LOCKED = 75;

export class Cynod extends EventEmitter {
  private proc?: ChildProcess;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private restarts = 0;
  private stopping = false;
  private alive = false;
  private restartTimer?: NodeJS.Timeout;
  private ending?: ChildProcess; // Windows: the process whose stdin stop() closed

  private startedAt = 0;
  private clock = (): number => (this.opts.now ?? (() => performance.now()))();
  /** The data directory this sidecar was started with: the host's resolved profile path (paths.ts profileFor, handed in by main.ts). */
  get dataDir(): string | undefined { return this.env.CYNOD_DATA_DIR; }
  constructor(private bin: string, private env: Record<string, string>,
    private opts: { setTimer?: (fn: () => void, ms: number) => NodeJS.Timeout; now?: () => number; testBuild?: boolean; onStderr?: (line: string) => void; platform?: NodeJS.Platform } = {}) { super(); }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const p = spawn(this.bin, ['serve'], { env: sidecarEnv(process.platform, process.env, this.env, this.opts.testBuild === true), stdio: ['pipe', 'pipe', 'pipe'] });
      this.proc = p;
      this.alive = true;
      this.startedAt = this.clock();
      // An EPIPE on a dead child must never become an uncaught exception in main.
      p.stdin!.on('error', e => console.error('[cynod] stdin:', e.message));
      readline.createInterface({ input: p.stdout! }).on('line', l => this.onLine(l));
      readline.createInterface({ input: p.stderr! }).on('line', l => (this.opts.onStderr ?? (x => console.error('[cynod]', x)))(l));
      p.once('spawn', () => { resolve(); this.emit('cynod.started'); });
      p.once('error', reject);
      p.once('exit', code => {
        this.alive = false;
        // A call still open was sent: cynod may have done it before it went away (unanswered).
        for (const w of this.pending.values()) { clearTimeout(w.timer); w.reject({ code: 'sidecar_down', message: `cynod exited (${code})`, unanswered: true }); }
        this.pending.clear();
        this.emit('cynod.exited'); // the quit path waits for it before an update replaces the sidecar's files (updater/wire.ts)
        if (!this.stopping && code === CYNOD_EXIT_LOCKED) { console.error('CYNOD_LOCKED'); this.emit('cynod.gave_up', 'locked'); return; }
        if (!this.stopping && this.clock() - this.startedAt >= RESET_UPTIME_MS) this.restarts = 0;
        if (!this.stopping && this.restarts >= MAX_RESTARTS) { console.error('CYNOD_GAVE_UP'); this.emit('cynod.gave_up'); }
        if (!this.stopping && this.restarts < MAX_RESTARTS) {
          this.restarts++;
          console.error(`CYNOD_RESTART ${this.restarts}`);
          this.restartTimer = (this.opts.setTimer ?? setTimeout as (fn: () => void, ms: number) => NodeJS.Timeout)(() => {
            this.restartTimer = undefined;
            if (this.stopping) return;
            this.start().catch(e => console.error('[cynod] start failed:', (e as NodeJS.ErrnoException)?.code ?? 'unknown')); // the code only: the error carries the binary's path
          }, restartDelay(this.restarts));
        }
      });
    });
  }

  call<T>(method: string, params: unknown = {}, timeoutMs: number = timeoutFor(method)): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const stdin = this.proc?.stdin;
      if (!this.alive || !stdin || !stdin.writable) {
        reject({ code: 'sidecar_down', message: 'cynod is not running' });
        return;
      }
      const w: Pending = { resolve: v => resolve(v as T), reject };
      if (timeoutMs > 0) {
        w.timer = setTimeout(() => {
          this.pending.delete(id); // a late reply finds no entry and is ignored
          this.sendCancel(id);
          reject(callTimeout(method));
        }, timeoutMs);
        w.timer.unref();
      }
      this.pending.set(id, w);
      stdin.write(JSON.stringify({ id, method, params }) + '\n', err => {
        if (!err) return;
        clearTimeout(w.timer);
        this.pending.delete(id);
        reject({ code: 'sidecar_down', message: `cynod write failed: ${err.message}` });
      });
    });
  }

  // Once the host stops waiting for request id, cynod ends its handler. Best effort: a pipe that is gone needs no cancel (cynod
  // with it), and a write error is already logged by the stdin error listener.
  private sendCancel(id: number) {
    const stdin = this.proc?.stdin;
    if (!this.alive || !stdin || !stdin.writable) return;
    stdin.write(JSON.stringify({ id: 0, method: CANCEL_METHOD, params: { id } }) + '\n', () => {});
  }

  private onLine(line: string) {
    let m: { id?: number; result?: unknown; error?: RpcError; event?: string; data?: unknown };
    try { m = JSON.parse(line); } catch { console.error(`[cynod] non-JSON stdout (${line.length} chars)`); return; }
    if (m.event) { this.emit(m.event, m.data); return; }
    const w = m.id !== undefined ? this.pending.get(m.id) : undefined;
    if (!w) return;
    this.pending.delete(m.id!);
    clearTimeout(w.timer);
    if (m.error) w.reject(m.error); else w.resolve(m.result);
  }

  /** The sidecar process runs (spawned and not exited). */
  get running(): boolean { return this.alive; }

  /**
   * Stops the sidecar for good (no restart) and resolves once its process has exited (at once when none runs). cynod's own stop drains a
   * token rotation whose caller left (vault.Drain), so the stop must reach cynod as a request, never as a kill:
   * - Linux: SIGTERM (`kill()`), which cynod's signal handler turns into that stop. The process may outlive the app; nothing waits.
   * - Windows: `kill()` is TerminateProcess, so cynod's stdin is closed instead (serve returns on the EOF); it is killed only if it still
   *   runs STOP_GRACE_MS later. A second call changes nothing. The app's quit waits for the exit (quitInstall), since a child of a Windows
   *   app ends with it.
   */
  stop(): Promise<void> {
    this.stopping = true;
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = undefined; }
    const p = this.proc;
    if (!p || !this.alive) return Promise.resolve();
    const exited = new Promise<void>(r => p.once('exit', () => r()));
    if ((this.opts.platform ?? process.platform) !== 'win32') { p.kill(); return exited; }
    if (this.ending === p) return exited;
    this.ending = p;
    p.stdin?.end();
    const t = (this.opts.setTimer ?? setTimeout as (fn: () => void, ms: number) => NodeJS.Timeout)(() => { if (this.alive && this.proc === p) p.kill(); }, STOP_GRACE_MS);
    void exited.then(() => clearTimeout(t));
    return exited;
  }
}
