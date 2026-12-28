// The composition root: builds the plugin's dependencies from the host API and mounts the shell on the page root. No product logic
// lives here; every rule sits in the module it wires (store/, prices/, facilities/, ui/). src/main.ts calls boot() on load; tests
// call it with a fake host.
//
// The Track session starts once the store opens, when the engine can Track: one runner for the page, ticking from boot, with the
// views it feeds (Projects' summaries, Next lines and Today panel; Build, Jobs, Tree, Materials), the notifications after each run and the
// Re-plan prompt a facility profile edit raises. The skills it plans with are read once per session from ESI, merged over the
// characters the host shows; a read that fails counts no skills for that character.
import type { EsiGetParams, EsiResult, EveCyno } from '@eve-cyno/plugin-api';
import { engine as loadEngine } from './engine.js';
import type { FacilityEngine } from './facilities/model.js';
import type { Clock } from './prices/bucket.js';
import { PriceCache } from './prices/cache.js';
import { apiAtLeast } from './prices/bucket.js';
import { EsiGateway, MARKET_ORDER_SHARE_API } from './prices/gateway.js';
import { volumesOf, type VolumeEngine } from './prices/volume.js';
import type { EsiPort, Timer } from './prices/gateway.js';
import { createAssetsSource, readOwnedTypes } from './assets/client.js';
import { esiSkillsReader } from './plan/esi-skills.js';
import type { Digest } from './plan/canonical.js';
import { assistCharacters, createCharLive } from './track/char-live.js';
import { FeeSource } from './prices/fees.js';
import { Store } from './store/store.js';
import type { PricesEngine } from './ui/prices.js';
import { mountShell } from './ui/shell.js';
import type { ShellDeps, ShellView } from './ui/shell.js';
import { mountDefaults } from './ui/defaults-panel.js';
import { mountNotify } from './ui/notify-settings.js';
import { createTrackPages } from './ui/track-pages.js';
import type { TrackPages } from './ui/track-pages.js';
import { ZERO_SKILLS } from './ui/wizard-steps.js';
import type { WizardClient } from './ui/wizard-steps.js';
import { createTrackSession } from './track/session.js';
import { cachePrices } from './project/reprice-prices.js';
import type { TrackSession } from './track/session.js';
import { startTheme } from './ui/theme.js';
import type { ThemeTarget } from './ui/theme.js';
import type { PriceCell } from './prices/cache.js';
import { serve } from './service/accept.js';
import { getPack } from './service/pack.js';
import { createIndustryRefs } from './service/refs.js';
import { createIndustryTools } from './service/tools.js';
import type { IndustryTools } from './service/tools.js';
import { STRUCTURE_MARKETS_SCOPE, StructureMarkets } from './prices/structure.js';
import type { Roster } from './ui/market.js';
import { yieldTask } from './ui/yield.js';

/** The engine as the shell reads it; `plan` is optional so a test engine without one still boots (the wizard then shows the planning failure). */
export type BootEngine = FacilityEngine & PricesEngine & { plan?(p: Record<string, unknown>): Promise<unknown>; track?(p: unknown): Promise<unknown>; assist?(p: unknown): Promise<unknown>; volumes?(p: unknown): Promise<unknown> };

/** Test seams over the Track session: the session once the store opened, and the four pages, each opened on the whole page. */
export interface BootTrack {
  session(): TrackSession | null;
  openBuild(projectId: string): void;
  openJobs(projectId: string): void;
  openTree(projectId: string): void;
  openMaterials(projectId: string): void;
  openPrices(projectId: string): void;
}

export interface BootOptions {
  /** The engine; by default the engine client from engine.ts, loaded on the first call. */
  engine?: BootEngine;
  clock?: Clock;
  timer?: Timer;
  /** Where the theme goes: :root and the `.in` root. By default the page's <html> and `root`. */
  themeTarget?: ThemeTarget;
  /** Test seam: the wizard and its Create seam, passed on to the shell. */
  wizardKit?: ShellDeps['wizardKit'];
  /** Test seam: Facilities' mount, passed on to the shell. */
  facilitiesKit?: ShellDeps['facilitiesKit'];
  /** Test seam: the hash behind the Track session's revisions (inputsHash); by default SHA-256 through crypto.subtle. */
  digest?: Digest;
}

const realClock: Clock = { now: () => Date.now() };
const realTimer: Timer = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

/** The engine's Volumes op as the volume reader wants it (m3 by type); undefined when the engine has no such op. */
const engineVolumesOf = (e: BootEngine): VolumeEngine | undefined => {
  const op = e.volumes;
  if (op === undefined) return undefined;
  return async (ids) => {
    const r = (await op.call(e, { typeIds: [...ids] })) as { volumes?: readonly { typeId: number; volumeE4: number }[] };
    return new Map((r.volumes ?? []).map((v) => [v.typeId, v.volumeE4 / 10000] as const));
  };
};

/** Delegates each call to the engine client, which loads (Worker and WASM) on the first call, not at boot. */
const lazyEngine = (): BootEngine => ({
  catalog: (p?: unknown) => loadEngine().then((c) => c.catalog(p)),
  facilityTerms: (p: unknown) => loadEngine().then((c) => c.facilityTerms(p)),
  search: (p) => loadEngine().then((c) => c.search(p)),
  recipe: (p) => loadEngine().then((c) => c.recipe(p)),
  plan: (p) => loadEngine().then((c) => c.plan(p)),
  track: (p) => loadEngine().then((c) => c.track(p)),
  assist: (p) => loadEngine().then((c) => c.assist(p)),
  volumes: (p) => loadEngine().then((c) => c.volumes(p)),
});

const unavailable = (message: string): Error & { code: 'unavailable' } => Object.assign(new Error(message), { code: 'unavailable' as const });

/** The characters the host lets this plugin see; none when there are none or the host has no `characters`. */
async function characterList(host: EveCyno): Promise<ReadonlyArray<{ id: number; name: string }>> {
  try { return ((await host.characters?.list()) ?? []).map((c) => ({ id: c.id, name: c.name })); } catch { return []; }
}

/** The characters for the structure market: the host's order, read again on demand (it sends no change event). A failed read keeps the last list. */
function characterRoster(host: EveCyno, first: ReadonlyArray<{ id: number; name: string }>): Roster {
  let list = first;
  return {
    list: () => list,
    refresh: async () => {
      try { list = ((await host.characters?.list()) ?? []).map((c) => ({ id: c.id, name: c.name })); } catch { /* the last list stays */ }
    },
  };
}

/**
 * Builds the store, the ESI gateway, the price cache and the engine from `host`, then mounts the shell on `root`.
 * `ready` settles once the first character is known and the shell has opened its store.
 */
export function boot(host: EveCyno, root: HTMLElement, o: BootOptions = {}): { ready: Promise<void>; track: BootTrack } {
  const clock = o.clock ?? realClock;
  const timer = o.timer ?? realTimer;
  const characters = characterList(host);
  const character = characters.then((l) => l[0]?.id ?? 0);
  const html = root.ownerDocument?.documentElement;
  // No document (a stub root): no theme target, nothing to style. A theme failure never blocks the plugin.
  const target = o.themeTarget ?? (html ? { html, root } : null);
  const themed = target ? startTheme(host, target).catch(() => undefined) : Promise.resolve();
  // ESI without a character or without the namespace fails each call with a coded error, which the panels show as a reason.
  const esi: EsiPort = {
    get: async (p: EsiGetParams): Promise<EsiResult> => {
      if (!host.esi) throw unavailable('ESI is not available to this plugin');
      if (!(await character)) throw unavailable('No character is available to this plugin');
      return host.esi.get(p);
    },
  };
  // The host tells its version by a call; until it answers (or when it does not) the gateway goes at the pace of an older host.
  const orderShare = Promise.resolve().then(async () => apiAtLeast((await host.host?.capabilities())?.api, MARKET_ORDER_SHARE_API));
  const gateway = new EsiGateway({ esi, clock, timer, orderShare });
  let session: TrackSession | null = null;
  let pages: TrackPages | null = null;
  let shell: ShellView | null = null;
  // evecyno.industry: answered from boot on, for AI Chat only (service/accept.ts). The tools need the store, so a call that comes
  // before it opened waits for boot, and one with no store answers no_engine. Refs live as long as this page.
  const refs = createIndustryRefs();
  let tools: IndustryTools | null = null;
  let openProjectId: string | null = null;
  const page = (k: keyof TrackPages) => (id: string): void => {
    const p = pages;
    if (p !== null) shell?.openPage((r, back) => p[k](r, id, back));
  };
  const toolsReady: { p: Promise<unknown> } = { p: Promise.resolve() };
  serve(host.services, {
    packGet: () => getPack(),
    toolsCall: async (p) => {
      await toolsReady.p.catch(() => undefined);
      return tools === null ? { status: 'no_engine', class: 'library' } : tools.call(p);
    },
  });
  const ready = Promise.all([character, characters, themed]).then(async ([characterId, list]) => {
    const cache = new PriceCache({ gateway, ...(host.data ? { data: host.data } : {}), clock, timer, characterId });
    const engine = o.engine ?? lazyEngine();
    // The structure market shares the gateway and its clock with public depth; the grant is the host's live one, not the manifest's.
    // Nothing here ever disposes the gateway (it lives as long as the page), so the reader is not disposed either.
    const roster = characterRoster(host, list);
    const structures = new StructureMarkets({
      gateway, clock,
      granted: async () => (await host.permissions?.get())?.granted.esi?.includes(STRUCTURE_MARKETS_SCOPE) ?? false,
      characters: () => roster.list().map((c) => c.id),
    });
    // The wizard plans through the same engine, with the live reads it needs: each pooled character's ESI skills on lane 1 and
    // the public fee reads (adjusted prices, cost indices) on lane 2. A read that fails or is missing never blocks the plan: Review names it.
    const client: WizardClient = { ...engine, plan: (p) => engine.plan ? engine.plan(p) : Promise.reject(unavailable('This copy of Industry cannot work out plans. Install Industry again.')) };
    const live = { esi: esiSkillsReader(gateway, clock), fees: new FeeSource({ gateway, clock, characterId }) };
    // Sign-in opens the host's main window from the click (one user gesture per call): a character's re-authorisation dialog, or the
    // Characters page when no character is named. The host's answer says nothing about what the user does next, so it is not shown.
    const chars = host.characters;
    const signIn = chars?.open === undefined ? {} : {
      signIn: (id?: number): void => { void (id === undefined ? chars.open() : chars.open({ characterId: id, reauth: true })).catch(() => undefined); },
    };
    const engineTrack = engine.track;
    const engineVolumes = engineVolumesOf(engine);
    const engineAssist = engine.assist;
    const assets = createAssetsSource(host.services);
    let notify: HTMLElement | undefined;
    let defaults: HTMLElement | undefined;
    /** Track's live sources, read once and shared; a read with a failed pilot is not kept (src/track/char-live.ts). */
    const charLive = createCharLive({ list, esi: live.esi, zero: () => ({ ...ZERO_SKILLS }) });
    /** The session starts with the first store that opens (a retry after a refused open starts it then), and only once. */
    const startTrack = (store: Store): void => {
      if (session !== null || engineTrack === undefined || engine.plan === undefined) return;
      const plan = engine.plan.bind(engine);
      session = createTrackSession({
        store, assets, clock, timer, api: host,
        client: { plan, track: (p) => engineTrack.call(engine, p), recipe: (p) => engine.recipe(p as never), search: (p) => engine.search(p as never) },
        // Assist: the engine call, and the characters whose skills the run read (no read of its own, nothing stored).
        ...(engineAssist === undefined ? {} : { assist: { assist: (p: Record<string, unknown>) => engineAssist.call(engine, p) } }),
        characters: (l) => assistCharacters(list, l),
        assistNames: { character: (id) => list.find((c) => c.id === id)?.name },
        live: charLive,
        // A re-price plans with the price cache's cells (my market's too) and the fee reads, waited on while the gateway answers.
        prices: cachePrices({
          cache, fees: live.fees, structures, hub: () => store.getSettings().hub ?? 'jita', timer, volumes: (ids) => volumesOf(gateway, ids, characterId, engineVolumes),
          progress: () => gateway.answered(), now: () => clock.now(),
          // Every pilot and every place, as the wizard asks (ui/wizard-steps.ts bpModel).
          ownedBlueprints: (ids) => readOwnedTypes(assets, ids, list.map((c) => c.id)),
        }),
        ...(o.digest === undefined ? {} : { digest: o.digest }),
      });
      notify = mountNotify({ api: host, store }).el;
      defaults = mountDefaults({
        store, pilots: () => roster.list(), cache, hub: store.getSettings().hub ?? 'jita', structures, characters: roster, gateway,
        ...(host.permissions ? { permissions: host.permissions } : {}),
      }).el;
      const s = session;
      pages = createTrackPages({ session: s, store, assets, nowMs: () => clock.now(), characters: list, showPriority: (id) => shell?.showPriority(id),
        cache, structures, roster, gateway, engine, timer, ...(host.permissions ? { permissions: host.permissions } : {}),
      });
      s.onRun(() => shell?.refreshProjects());
      s.runner.start();
    };
    /** The industry tools on the opened store: the engine's Plan call, the session's Assist, and the public price reads (never stock or skills). */
    const startTools = (store: Store): void => {
      if (tools !== null) return;
      const plan = engine.plan?.bind(engine);
      tools = createIndustryTools({
        store, refs, now: () => clock.now(),
        engine: plan === undefined ? null : { plan },
        recipe: (p) => engine.recipe(p as never),
        openProject: () => openProjectId,
        session: () => session,
        prices: async (typeIds) => {
          await cache.request(typeIds).catch(() => undefined);
          const prices = typeIds.map((t) => cache.cell(t)).filter((c): c is PriceCell => c !== undefined);
          const adj = await live.fees.adjustedPrices().catch(() => null);
          // No cost indices: the gross run plans every system at index 0 (tools.ts), so its fees tell no location.
          return { prices, ...(adj !== null && adj.ok ? { adjustedPrices: adj.data } : {}) };
        },
      });
    };
    const track = engineTrack === undefined || engine.plan === undefined ? {} : {
      // The project open in Build is industry_plan_summary's default until the user goes back.
      openBuild: (r: HTMLElement, id: string, back: () => void) => {
        openProjectId = id;
        return pages?.openBuild(r, id, () => { if (openProjectId === id) openProjectId = null; back(); });
      },
      onFacilityChange: (p: Parameters<NonNullable<ShellDeps['onFacilityChange']>>[0]) => session?.facilityChanged(p),
      projectsExtra: () => {
        const s = session;
        if (s === null) return {};
        return { runner: s.runner, onPriorityChange: () => { void s.runner.runOnce().catch(() => undefined); }, onStatusChange: () => { void s.runner.runOnce().catch(() => undefined); }, held: s.held, typeName: s.typeName, placeName: s.placeName, characters: list, nowMs: () => clock.now(), suggest: (id: string) => s.proposals(id), ...(notify === undefined ? {} : { notify }), ...(defaults === undefined ? {} : { defaults }) };
      },
    };
    shell = mountShell(root, {
      openStore: async () => {
        const s = await Store.open(host.storage);
        cache.useHub(s.getSettings().hub ?? 'jita');
        startTools(s); startTrack(s); return s;
      },
      engine,
      ...(o.wizardKit ? { wizardKit: o.wizardKit } : {}),
      ...(o.facilitiesKit ? { facilitiesKit: o.facilitiesKit } : {}),
      ...track,
      wizard: { client, breathe: yieldTask, assets, prices: cache, clock, characters: list, ...live, reserved: () => session?.runner.reservedAll(), volumes: (ids: readonly number[]) => volumesOf(gateway, ids, characterId, engineVolumes), ...signIn },
      gateway, cache, characterId, structures, roster,
      now: () => new Date(clock.now()).toISOString(),
      nowMs: () => clock.now(),
      timer,
      ...(host.permissions ? { permissions: host.permissions } : {}),
      // Item 9: the corporation import reads the corporations of these characters, "Add structures you used" the facilities of your jobs.
      characters: list, assets,
    });
    await shell.ready;
  });
  toolsReady.p = ready;
  const track: BootTrack = {
    session: () => session,
    openBuild: page('openBuild'), openJobs: page('openJobs'), openTree: page('openTree'), openMaterials: page('openMaterials'), openPrices: page('openPrices'),
  };
  return { ready, track };
}
