// Main-process side of the typed host IPC. A call is answered only for webContents that were attached as host pages and whose
// calling frame is the page's main frame on eve-host://app/. Handlers get picked, type-checked fields only (that is the
// handler's job); nothing from the page is spread. The Electron wiring (real ipcMain, window creation) is a thin adapter.
import type { ApiErrorCode } from '../errors';
import type { HostCalls, HostEvents, HostReply, WindowId } from '../../shared/hostui';
import { HOST_ORIGIN } from '../hostscheme';

export type IpcEvt = { sender: { id: number }; senderFrame: { url: string; parent: unknown | null } | null };
export type HostIpc = { handle(ch: string, fn: (e: IpcEvt, ...a: unknown[]) => unknown): void };
/** `isDestroyed`: a send that throws on a live page (it is navigating, e.g. a reload) drops nothing; only a destroyed one is dropped. */
export type HostWc = { id: number; send(ch: string, ...a: unknown[]): void; isDestroyed?: () => boolean };

// `busy` is the host pages' own code: a sign-in round is already open.
const API_CODES: ReadonlySet<string> = new Set<ApiErrorCode | 'busy'>(
  ['not_permitted', 'bad_params', 'not_found', 'unavailable', 'timeout', 'rate_limited', 'too_large', 'service_conflict', 'internal', 'busy']);
const MAX_MESSAGE = 200;

/** What the host knows about a call besides its params. `gesture`: the page reported an active user activation (a missing or non-boolean flag is false). */
export type CallMeta = { gesture: boolean };

type Handler = (p: never, from: WindowId, wcId: number, meta: CallMeta) => unknown;

export class HostUiServer {
  private readonly pages = new Map<number, { wc: HostWc; windowId: WindowId }>();
  private readonly handlers = new Map<string, Handler>();
  private readonly log: (s: string) => void;

  constructor(ipc: HostIpc, opts: { log?: (s: string) => void } = {}) {
    this.log = opts.log ?? (() => {});
    ipc.handle('host:call', (e, method, params, gesture) => this.dispatch(e, method, params, gesture === true));
  }

  attach(wc: HostWc, windowId: WindowId): void { this.pages.set(wc.id, { wc, windowId }); }
  detach(wcId: number): void { this.pages.delete(wcId); }

  register<M extends keyof HostCalls>(
    method: M,
    fn: (p: HostCalls[M]['params'], from: WindowId, wcId: number, meta: CallMeta) => HostCalls[M]['result'] | Promise<HostCalls[M]['result']>,
  ): void {
    if (this.handlers.has(method as string)) throw new Error(`host method registered twice: ${method as string}`);
    this.handlers.set(method as string, fn as Handler);
  }

  /** Sends an event to one window's page, or to every attached page. */
  emit<E extends keyof HostEvents>(event: E, data: HostEvents[E], to?: WindowId): void {
    for (const { wc, windowId } of [...this.pages.values()]) {
      if (to !== undefined && windowId !== to) continue;
      try { wc.send('host:event', event, data); }
      catch { // a destroyed webContents never blocks the others; a page that is only reloading keeps its place and hears the next event
        if (wc.isDestroyed === undefined || wc.isDestroyed()) { this.pages.delete(wc.id); this.log('host page dropped: send failed'); }
      }
    }
  }

  private async dispatch(e: IpcEvt, method: unknown, params: unknown, gesture: boolean): Promise<HostReply> {
    const page = this.pages.get(e.sender.id);
    const f = e.senderFrame;
    if (!page || !f || f.parent !== null || !f.url.startsWith(`${HOST_ORIGIN}/`)) {
      this.log('host call refused: sender is not a host page');
      return fail('not_permitted', 'not a host page');
    }
    const fn = typeof method === 'string' ? this.handlers.get(method) : undefined;
    if (!fn) return fail('not_found', 'unknown method');
    try {
      return { ok: true, result: await fn(params as never, page.windowId, e.sender.id, { gesture }) };
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      if (typeof code === 'string' && API_CODES.has(code)) {
        const msg = (err as { message?: unknown }).message;
        return fail(code, (typeof msg === 'string' ? msg : code).slice(0, MAX_MESSAGE));
      }
      this.log(`host call failed: ${method as string}`); // the method only: an error text may carry names
      return fail('internal', 'internal error');
    }
  }
}

const fail = (code: string, message: string): HostReply => ({ ok: false, error: { code, message } });
