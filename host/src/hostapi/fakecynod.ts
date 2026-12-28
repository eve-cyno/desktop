// A scripted stand-in for the sidecar, used by the dispatcher tests. Records every call exactly as sent.
import { EventEmitter } from 'node:events';
import { ServiceBroker } from '../services';
import { callTimeout } from '../cynod';
import type { Snapshot } from '../windowsview';
export type FakeCall = { method: string; params: unknown };

export class FakeCynod extends EventEmitter {
  calls: FakeCall[] = [];
  vault: { id: number; name: string }[];
  hang = new Set<string>(); // methods that do not answer until release()
  held: (() => void)[] = [];
  handlers: Record<string, (params: unknown) => unknown> = {};
  /** Methods the sidecar never answers: the call is recorded, then rejects after `noAnswerMs` exactly as Cynod.call does when its limit runs out (`unanswered`). */
  noAnswer = new Set<string>();
  noAnswerMs = 0;
  /** The fitting id the next esi.saveFitting answers (cynod: ESI's `fitting_id`); each save takes the next one. */
  nextFittingId = 500_001;

  /** What `windows.snapshot` answers (set it to script the desktop). Titles of `other` windows are blank, as in cynod. */
  desktop: Snapshot = { windows: [], active: 0 };

  constructor(vault: { id: number; name: string }[] = []) { super(); this.vault = vault; }

  /** vault.* scripting: `vaultStatus` answers vault.state (retry flips `retryFixes` into available); `vaultFull` overrides vault.list;
   * `beginAdd` answers vault.beginAdd; vault.wait answers the next of `waitResults` at once, else hangs until finishWait or vault.cancel. */
  vaultStatus: { available: boolean; reason?: string } = { available: true };
  retryFixes = false;
  vaultFull?: { id: number; name: string; scopes: string[]; addedAt: string; refreshedAt: string; needsReauth?: boolean }[]; // RFC 3339 strings, as cynod sends
  beginAdd: (params: unknown) => { attemptId: string; authorizeUrl: string; deadline: number } = () => {
    const q = new URLSearchParams({ response_type: 'code', client_id: 'cid', redirect_uri: 'http://localhost:47811/callback', code_challenge_method: 'S256', code_challenge: 'x', state: 's' });
    return { attemptId: `a${++this.attemptSeq}`, authorizeUrl: `https://login.eveonline.com/v2/oauth/authorize?${q}`, deadline: Date.now() + 180_000 };
  };
  waitResults: Record<string, unknown>[] = [];
  private attemptSeq = 0;
  private waiting = new Map<string, (r: Record<string, unknown>) => void>();
  finishWait(attemptId: string, r: Record<string, unknown> = {}): void { this.waiting.get(attemptId)?.({ attemptId, duplicate: false, ...r }); this.waiting.delete(attemptId); }
  /** The attempt ids with a vault.wait still hanging. */
  waits(): string[] { return [...this.waiting.keys()]; }

  async call<T>(method: string, params?: unknown): Promise<T> {
    this.calls.push({ method, params });
    if (method === 'vault.wait' && !this.handlers[method]) {
      const id = (params as { attemptId: string }).attemptId;
      const next = this.waitResults.shift();
      if (next) return { attemptId: id, duplicate: false, ...next } as T;
      return new Promise<T>(r => this.waiting.set(id, r as (v: Record<string, unknown>) => void));
    }
    if (method === 'vault.cancel' && !this.handlers[method]) { this.finishWait((params as { attemptId: string }).attemptId, { code: 'skipped' }); return true as T; }
    if (this.noAnswer.has(method)) return new Promise<T>((_, reject) => setTimeout(() => reject(callTimeout(method)), this.noAnswerMs));
    // A held call answers with what the vault held when it was made, but only once release() is called (never, if not).
    if (this.hang.has(method)) {
      const snap = this.answer(method, params);
      return new Promise<T>(r => this.held.push(() => r(snap as T)));
    }
    return this.answer(method, params) as T;
  }

  release(): void { const h = this.held; this.held = []; h.forEach(f => f()); }

  private answer(method: string, params: unknown): unknown {
    if (method === 'vault.remove' && !this.handlers[method]) return true;
    if (method === 'vault.state' && !this.handlers[method]) return { ...this.vaultStatus };
    if (method === 'vault.retry' && !this.handlers[method]) { if (this.retryFixes) this.vaultStatus = { available: true }; return true; }
    if (method === 'vault.beginAdd' && !this.handlers[method]) return this.beginAdd(params);
    // While the keychain is probing or locked cynod answers vault.list with keychain_unavailable (never an empty list).
    if (method === 'vault.list' && !this.handlers[method] && !this.vaultStatus.available && this.vaultStatus.reason !== 'sso_unavailable') {
      throw Object.assign(new Error('the OS keychain is not available'), { code: 'keychain_unavailable' });
    }
    if (method === 'vault.list' && this.vaultFull && !this.handlers[method]) return this.vaultFull.map(c => ({ ...c }));
    if (method === 'logs.localCharacters' && !this.handlers[method]) return [];
    if (method === 'vault.list' && !this.handlers[method]) return this.vault.map(c => ({ ...c, scopes: ['s'] }));
    const h = this.handlers[method];
    if (h) return h(params);
    // As cynod answers (broker.GetResult) plus the rate and error-limit data that must never reach a plugin.
    // The paths cynod's broker refuses with bad_params (cynod/internal/broker/broker.go, Broker.get): the fake must not pass what the real one does not.
    if (method === 'esi.get' && !this.handlers[method]) {
      const path = (params as { path?: unknown } | null)?.path;
      if (typeof path === 'string' && (path.includes('..') || path.includes('//') || /[?#]/.test(path) || !path.startsWith('/') || /[\x00-\x1f\x7f]/.test(path) || path.endsWith('/'))) {
        throw Object.assign(new Error(`invalid ESI path ${JSON.stringify(path)}${path.endsWith('/') ? ': trailing slash' : ''}`), { code: 'bad_params' });
      }
    }
    if (method === 'esi.get') return { status: 200, body: { ok: true }, pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false, revalidated: false, errorLimitRemain: '99' };
    if (method === 'esi.lookup') return { status: 200, body: [] };
    if (method === 'logs.subscribe' || method === 'logs.stream' || method === 'chat.stream') return true;
    if (method === 'chat.channels' || method === 'chat.state') return [];
    if (method === 'esi.setWaypoint' || method === 'esi.forget' || method === 'esi.keepPartitions') return true; // as cynod; a handler (above) scripts a failure
    // The fitting writes as cynod answers them (cmd/cynod registerFittings); a handler scripts a failure ({ code: 'refused' | 'sent_no_answer' | ... }).
    if (method === 'esi.saveFitting') return { fittingId: this.nextFittingId++ };
    if (method === 'esi.deleteFitting') return true;
    if (method === 'windows.snapshot') return structuredClone(this.desktop);
    if (method === 'windows.watch' || method === 'windows.focus' || method === 'windows.minimize' || method === 'windows.focusOther') return true;
    throw Object.assign(new Error('unscripted'), { code: 'unsupported' });
  }
}

/** A broker with no provider that can start: for tests that register the host methods but do not exercise services. */
export const noServices = (): ServiceBroker => new ServiceBroker({ activate: async () => { throw new Error('no provider'); } });
