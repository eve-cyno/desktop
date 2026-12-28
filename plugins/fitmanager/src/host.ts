// The only place the plugin touches the host: the eveCyno global the host injects. Types only come from the API package.
import type { EveCyno, OptionalSet, ServiceCallContext, ServiceCallParams } from '@eve-cyno/plugin-api';
import type { OptionalItems, OptionalSeam, OptionalState } from './adapters/skills.js';
import { IMAGE_HOST } from './logic/hulls.js';

export const api: () => EveCyno = () => (globalThis as unknown as { eveCyno: EveCyno }).eveCyno;

/** The optional items of plugin.json (permissions.optional), written as the host's get() gives them. */
export const SKILLS_SCOPE = 'esi-skills.read_skills.v1';
export const IMPLANTS_SCOPE = 'esi-clones.read_implants.v1';
/** The jump clones (implant sets): a third optional item, switched on or off on its own. */
export const CLONES_SCOPE = 'esi-clones.read_clones.v1';

export type PermissionAnswer = 'granted' | 'declined';
/** The 1.17.0 permissions namespace, as the plugin uses it. A grant change restarts the page, so there is no change event. */
export interface PermissionsPort {
  get(): Promise<{ granted: OptionalSet; declined: OptionalSet }>;
  /** Must be called inside the user's click: no await before it. */
  request(items: OptionalSet): Promise<PermissionAnswer>;
}

/** Everything the manifest lists as optional: what an older host or the dev fake (no permissions namespace) is taken to have granted, so dev builds keep working. */
const ALL_OPTIONAL = (): OptionalSet => ({ esi: [SKILLS_SCOPE, IMPLANTS_SCOPE, CLONES_SCOPE], network: [IMAGE_HOST] });

/**
 * Wraps eveCyno.permissions. A namespace that is truly absent (no global, an older host or the dev fake without it): all optional items count as granted.
 * Anything else that goes wrong (the global throws, get() fails, request() fails) is closed: nothing granted, request declined.
 */
export function permissionsPort(getApi: () => EveCyno | undefined = api): PermissionsPort {
  const ns = (): EveCyno['permissions'] | 'closed' => { try { return getApi()?.permissions; } catch { return 'closed'; } };
  return {
    async get() {
      const p = ns();
      if (p === undefined) return { granted: ALL_OPTIONAL(), declined: {} };
      if (p === 'closed') return { granted: {}, declined: {} };
      try { return await p.get(); } catch { return { granted: {}, declined: {} }; }
    },
    request(items) {
      const p = ns();
      if (p === undefined) return Promise.resolve('granted');
      if (p === 'closed') return Promise.resolve('declined');
      try { return p.request(items).then((a) => (a === 'granted' ? 'granted' : 'declined'), () => 'declined'); } catch { return Promise.resolve('declined'); }
    },
  };
}

export interface PermissionGate {
  /** Settles once get() has answered (never rejects). Until then nothing counts as granted. */
  ready: Promise<void>;
  hasImages(): boolean; hasSkills(): boolean; hasImplants(): boolean; hasClones(): boolean;
  /** Each calls port.request in the same tick: call it from the click handler. */
  requestImages(): Promise<PermissionAnswer>; requestSkills(): Promise<PermissionAnswer>; requestImplants(): Promise<PermissionAnswer>; requestClones(): Promise<PermissionAnswer>;
  /** Skills, implants and/or clones in ONE port.request (one question for the user). */
  requestSkillsAndImplants(items: OptionalItems): Promise<PermissionAnswer>;
}
export function createPermissionGate(port: PermissionsPort = permissionsPort()): PermissionGate {
  let granted: OptionalSet = {};
  const ready = port.get().then((g) => { granted = g.granted; }, () => undefined);
  const hasEsi = (s: string): boolean => granted.esi?.includes(s) === true;
  const ask = (items: OptionalSet, mark: () => void): Promise<PermissionAnswer> => port.request(items).then((a) => { if (a === 'granted') mark(); return a; });
  return {
    ready,
    hasImages: () => granted.network?.includes(IMAGE_HOST) === true,
    hasSkills: () => hasEsi(SKILLS_SCOPE),
    hasImplants: () => hasEsi(IMPLANTS_SCOPE),
    hasClones: () => hasEsi(CLONES_SCOPE),
    requestImages: () => ask({ network: [IMAGE_HOST] }, () => { granted = { ...granted, network: [...(granted.network ?? []), IMAGE_HOST] }; }),
    requestSkills: () => ask({ esi: [SKILLS_SCOPE] }, () => { granted = { ...granted, esi: [...(granted.esi ?? []), SKILLS_SCOPE] }; }),
    requestImplants: () => ask({ esi: [IMPLANTS_SCOPE] }, () => { granted = { ...granted, esi: [...(granted.esi ?? []), IMPLANTS_SCOPE] }; }),
    requestClones: () => ask({ esi: [CLONES_SCOPE] }, () => { granted = { ...granted, esi: [...(granted.esi ?? []), CLONES_SCOPE] }; }),
    requestSkillsAndImplants(items) {
      const scopes = [...(items.skills === true ? [SKILLS_SCOPE] : []), ...(items.implants === true ? [IMPLANTS_SCOPE] : []), ...(items.clones === true ? [CLONES_SCOPE] : [])];
      if (scopes.length === 0) return Promise.resolve('declined');
      return ask({ esi: scopes }, () => { granted = { ...granted, esi: [...new Set([...(granted.esi ?? []), ...scopes])] }; });
    },
  };
}

/** The adapters' seam over the gate: the three ESI scopes (skills, implants, clones) are three optional items; an ask names the items it wants and goes out as ONE request. */
export function optionalSeam(gate: Pick<PermissionGate, 'hasSkills' | 'hasImplants' | 'hasClones' | 'requestSkillsAndImplants'>): OptionalSeam {
  const state = (): OptionalState => ({ skills: gate.hasSkills(), implants: gate.hasImplants(), clones: gate.hasClones() });
  return { state, request: async (items) => { await gate.requestSkillsAndImplants(items); return state(); } };
}

/** The services namespace as the plugin uses it. */
export interface ServicesPort {
  /** True when the host gave this plugin a services namespace. False: every other method is inert. */
  readonly present: boolean;
  /** Provider side: answers a method of an interface this plugin contributes. Without a namespace, nothing is registered. */
  handle(iface: string, method: string, handler: (params: unknown, consumer: string, ctx: ServiceCallContext) => unknown | Promise<unknown>): void;
  /** Consumer side. Without a namespace it rejects with `unavailable` (no host call is made). */
  call(params: ServiceCallParams): Promise<unknown>;
  /** The interfaces `capabilities().services` lists (id to version), or {} when there is no namespace or the host fails. One host call, made only when this is called. */
  available(): Promise<Record<string, string>>;
}

/**
 * Wraps eveCyno.services. A namespace that is absent (not granted, an older host, the dev fake): an inert port, which touches nothing else of the host, so a page without AI Chat
 * behaves as before (24.6). A host that throws is closed the same way.
 */
export function servicesPort(getApi: () => EveCyno | undefined = api): ServicesPort {
  const ns = (): EveCyno['services'] => { try { return getApi()?.services; } catch { return undefined; } };
  const gone = (): Promise<never> => Promise.reject(Object.assign(new Error('Services are not available.'), { code: 'unavailable' }));
  return {
    get present() { return ns() !== undefined; },
    handle(iface, method, handler) { const s = ns(); if (s === undefined) return; try { s.handle(iface, method, handler); } catch { /* the host refused the registration: calls to it fail there */ } },
    call(params) { const s = ns(); if (s === undefined) return gone(); try { return s.call(params); } catch { return gone(); } },
    async available() {
      if (ns() === undefined) return {};
      try {
        const caps = await getApi()!.host.capabilities();
        const list = (caps as { services?: unknown } | null)?.services;
        return list !== null && typeof list === 'object' && !Array.isArray(list) ? { ...(list as Record<string, string>) } : {};
      } catch { return {}; }
    },
  };
}

/** The 1.22.0 window namespace: the user closed the plugin's own window. An older host has no namespace: nothing is registered and nothing throws. */
export interface WindowPort { onClosed(fn: () => void): void }
export function windowPort(getApi: () => EveCyno | undefined = api): WindowPort {
  return {
    onClosed(fn) {
      try {
        const w = (getApi() as unknown as { window?: { onClosed?: (h: () => void) => void } } | undefined)?.window;
        if (typeof w?.onClosed === 'function') w.onClosed(() => { try { fn(); } catch { /* a listener never reaches the host */ } });
      } catch { /* no window namespace */ }
    },
  };
}
