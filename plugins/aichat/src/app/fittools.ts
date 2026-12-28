// The Fit manager's tools as the AI Chat window uses them (`evecyno.fit`). Nothing here runs at start: the pack is fetched at the first turn that offers
// tools, kept for the page's life and filtered against the data tool names on every turn. A pack that cannot be had (service gone, call failed, pack refused) is asked for again after a
// minute at the earliest, so a dead service does not start the Fit page on every message. `notice` is true when Fit manager was (or is) there and its tools are not usable now; a
// Fit manager the host does not list and that never answered says nothing. This file never logs and never keeps a tool result.
import type { AiTool, HostNamespace, ServicesNamespace } from '@eve-cyno/plugin-api';
import { validatePack } from '../logic/pack.js';

export const FIT_IFACE = 'evecyno.fit';
/** How long a failed pack call waits before the next one. */
export const RETRY_MS = 60_000;
/** The most of the overview that is inlined (the hub's own result cap). */
export const CONTEXT_CHARS = 16_000;

/** What the app needs of the service: the host lists it (consent given and the provider installed and in range), the pack, and a tool call. */
export interface FitPort {
  available(): Promise<boolean>;
  packGet(): Promise<unknown>;
  toolsCall(tool: string, args: Record<string, unknown>): Promise<unknown>;
  contextGet(params: Record<string, unknown>): Promise<unknown>;
  sharedCharacters(): Promise<unknown>;
}

/** The port on the real host; null when the page has no services namespace or no host namespace (not granted). */
export function servicesFitPort(host: Pick<HostNamespace, 'capabilities'> | undefined, services: ServicesNamespace | undefined): FitPort | null {
  if (host === undefined || services === undefined) return null;
  return {
    available: async () => (await host.capabilities()).services[FIT_IFACE] !== undefined,
    packGet: () => services.call({ interface: FIT_IFACE, method: 'packGet', params: {} }),
    toolsCall: (tool, args) => services.call({ interface: FIT_IFACE, method: 'toolsCall', params: { tool, args } }),
    contextGet: (params) => services.call({ interface: FIT_IFACE, method: 'contextGet', params }),
    sharedCharacters: () => services.call({ interface: FIT_IFACE, method: 'sharedCharacters', params: {} }),
  };
}

export type FitLoad = { tools: AiTool[]; domainNote: string; notice: boolean };
const NONE = (notice: boolean): FitLoad => ({ tools: [], domainNote: '', notice });

export class FitTools {
  private raw: unknown = undefined;
  private failedAt: number | null = null;
  private inflight: Promise<void> | null = null;
  private context: string | null = null;
  private contextAt: number | null = null;

  constructor(private port: FitPort | null, private now: () => number = Date.now) {}

  /** False when the page has no service: `load` has nothing to wait for and the caller can skip it (no await, so a send stays synchronous). */
  get present(): boolean { return this.port !== null; }

  /** `reserved`: the names of the data tools and the hub's own tools; a fit tool with one of them is dropped. */
  async load(reserved: ReadonlySet<string>): Promise<FitLoad> {
    const port = this.port;
    if (port === null) return NONE(false);
    let listed = false;
    try { listed = await port.available(); } catch { listed = false; }
    if (!listed) return NONE(this.raw !== undefined);
    if (this.raw === undefined) {
      if (this.failedAt !== null && this.now() - this.failedAt < RETRY_MS) return NONE(true);
      this.inflight ??= this.loadPack(port).finally(() => { this.inflight = null; });
      await this.inflight;
      if (this.raw === undefined) return NONE(true);
    }
    const v = validatePack(this.raw, reserved);
    return v.ok ? { tools: v.pack.tools, domainNote: v.pack.domainNote, notice: false } : NONE(true);
  }

  private async loadPack(port: FitPort): Promise<void> {
    try {
      const raw = await port.packGet();
      if (validatePack(raw, new Set()).ok) { this.raw = raw; this.failedAt = null; } else this.failedAt = this.now();
    } catch { this.failedAt = this.now(); }
  }

  /**
   * For `claude-cli` (whose tools the plugin cannot offer): asks the Fit manager for its overview, at most once a minute, and keeps the text. The caller does not wait for it
   * where a click's gesture credit is running. Only `{ task: 'overview' }` is sent: never an argument, never a character. Never throws; a failure keeps the last text.
   */
  prefetchContext(): Promise<void> {
    const port = this.port;
    if (port === null) return Promise.resolve();
    if (this.contextAt !== null && this.now() - this.contextAt < RETRY_MS) return Promise.resolve();
    this.contextAt = this.now();
    return (async () => {
      try {
        if (!(await port.available())) return;
        const r = await port.contextGet({ task: 'overview' });
        const o = r !== null && typeof r === 'object' ? (r as Record<string, unknown>) : null;
        if (o !== null && o.status === 'ok' && typeof o.text === 'string') this.context = o.text.slice(0, CONTEXT_CHARS);
      } catch { /* the overview is a courtesy */ }
    })();
  }
  /** The last overview text, or null. */
  contextText(): string | null { return this.context; }

  /** True only when the service is listed and says at least one character is shared now. No service, not listed, a refusal, a failure or an odd answer: nothing is shared. */
  async anyShared(): Promise<boolean> {
    const port = this.port;
    if (port === null) return false;
    try {
      if (!(await port.available())) return false;
      const r = await port.sharedCharacters();
      const list = r !== null && typeof r === 'object' ? (r as Record<string, unknown>).characters : undefined;
      return Array.isArray(list) && list.length > 0;
    } catch { return false; }
  }

  /**
   * The refs of the characters shared now ([] when none, or when the service is absent, refuses, fails or answers oddly). A pilot without a usable ref is counted by its label, so
   * that a pilot switched off still shows as missing from the set.
   */
  async sharedRefs(): Promise<string[]> {
    const port = this.port;
    if (port === null) return [];
    try {
      if (!(await port.available())) return [];
      const r = await port.sharedCharacters();
      const list = r !== null && typeof r === 'object' ? (r as Record<string, unknown>).characters : undefined;
      if (!Array.isArray(list)) return [];
      return list.map((c, i) => {
        const o = c !== null && typeof c === 'object' ? (c as Record<string, unknown>) : {};
        return typeof o.ref === 'string' && o.ref !== '' ? o.ref : typeof o.label === 'string' && o.label !== '' ? `label:${o.label}` : `index:${i}`;
      });
    } catch { return []; }
  }

  call(tool: string, args: Record<string, unknown>): Promise<unknown> {
    if (this.port === null) return Promise.reject(Object.assign(new Error('unavailable'), { code: 'unavailable' }));
    return this.port.toolsCall(tool, args);
  }
}
