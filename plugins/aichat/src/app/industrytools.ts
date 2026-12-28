// Industry's tools as the AI Chat window uses them (`evecyno.industry`): the pack of the Fit pattern (fittools.ts) on the same wire (`packGet`, `toolsCall`). Nothing here runs
// at start: the pack is fetched at the first turn that offers tools, kept for the page's life and filtered against the reserved names (data tools, hub tools, Fit's tools) on every
// turn. A pack that cannot be had (service gone, call failed, pack refused) is asked for again after a minute at the earliest. `notice` is true when Industry was (or is) there and its
// tools are not usable now; an Industry the host does not list and that never answered says nothing. Industry only ever answers `library` class: the tool loop refuses any other class
// (`PackCaller.libraryOnly`). This file never logs and never keeps a tool result. Egress, as for Fit: a result goes to the model the user chose, under the user's AI provider choice.
import type { AiTool, HostNamespace, ServicesNamespace } from '@eve-cyno/plugin-api';
import { INDUSTRY_EXPECT, validatePack } from '../logic/pack.js';
import { RETRY_MS } from './fittools.js';

export const INDUSTRY_IFACE = 'evecyno.industry';

/** What the app needs of the service: the host lists it (consent given and the provider installed and in range), the pack, and a tool call. */
export interface IndustryPort {
  available(): Promise<boolean>;
  packGet(): Promise<unknown>;
  toolsCall(tool: string, args: Record<string, unknown>): Promise<unknown>;
}

/** The port on the real host; null when the page has no services namespace or no host namespace (not granted). */
export function servicesIndustryPort(host: Pick<HostNamespace, 'capabilities'> | undefined, services: ServicesNamespace | undefined): IndustryPort | null {
  if (host === undefined || services === undefined) return null;
  return {
    available: async () => (await host.capabilities()).services[INDUSTRY_IFACE] !== undefined,
    packGet: () => services.call({ interface: INDUSTRY_IFACE, method: 'packGet', params: {} }),
    toolsCall: (tool, args) => services.call({ interface: INDUSTRY_IFACE, method: 'toolsCall', params: { tool, args } }),
  };
}

export type IndustryLoad = { tools: AiTool[]; domainNote: string; notice: boolean };
const NONE = (notice: boolean): IndustryLoad => ({ tools: [], domainNote: '', notice });

export class IndustryTools {
  private raw: unknown = undefined;
  private failedAt: number | null = null;
  private inflight: Promise<void> | null = null;

  constructor(private port: IndustryPort | null, private now: () => number = Date.now) {}

  /** False when the page has no service: `load` has nothing to wait for and the caller can skip it. */
  get present(): boolean { return this.port !== null; }

  /** `reserved`: the names of the data tools, the hub's own tools and Fit's tools; an Industry tool with one of them is dropped. */
  async load(reserved: ReadonlySet<string>): Promise<IndustryLoad> {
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
    const v = validatePack(this.raw, reserved, INDUSTRY_EXPECT);
    return v.ok ? { tools: v.pack.tools, domainNote: v.pack.domainNote, notice: false } : NONE(true);
  }

  private async loadPack(port: IndustryPort): Promise<void> {
    try {
      const raw = await port.packGet();
      if (validatePack(raw, new Set(), INDUSTRY_EXPECT).ok) { this.raw = raw; this.failedAt = null; } else this.failedAt = this.now();
    } catch { this.failedAt = this.now(); }
  }

  call(tool: string, args: Record<string, unknown>): Promise<unknown> {
    if (this.port === null) return Promise.reject(Object.assign(new Error('unavailable'), { code: 'unavailable' }));
    return this.port.toolsCall(tool, args);
  }
}
