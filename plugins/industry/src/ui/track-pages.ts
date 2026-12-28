// The Track pages: Build, Jobs, Tree and Materials, each mounted on the whole page with what the Track session
// gives it. One page is open at a time. Each mount draws into its own box under the root, so a view that is still finishing a refresh
// after it was replaced draws into a box no longer on the page.
//
// - The recompute offer is read from the session when the page opens. A run after which the offer changed (a recompute saved, or the
//   versions became known) opens the page again, so the offer goes or shows; any other run, and any run while Prices is open (it shows no offer), leaves the page alone.
// - Tree: Re-plan opens Build and Show materials opens Materials, each with Back to the Tree; Change priority goes to Projects.
import { tickAges } from './ages.js';
import { readOwnedTypes } from '../assets/client.js';
import type { AssetsSource } from '../assets/client.js';
import type { Store } from '../store/store.js';
import type { Assume } from '../store/schema.js';
import type { Recompute, TrackSession } from '../track/session.js';
import { mountBuild } from './build.js';
import { mountJobs } from './jobs.js';
import { mountMaterials } from './materials.js';
import { mountPrices } from './prices.js';
import type { PricesDeps } from './prices.js';
import type { InvT } from './assume-rows.js';
import { basisOf, homeOf, storedBasis } from '../prices/basis.js';
import { copyFor, readDefaults } from '../plan/defaults.js';
import { THIRTY_DAYS_S } from '../plan/longest.js';
import { storedSplit } from '../track/accept.js';
import { myMarketName } from './market.js';
import type { MarketDeps } from './market.js';
import { el } from './dom.js';
import { btn } from './wizard-steps.js';
import { legalFooter } from './legal.js';
import type { MaterialsDeps } from './materials.js';
import { projNav } from './proj-nav.js';
import type { ProjPage } from './proj-nav.js';
import { mountTree } from './tree.js';

export type PageKind = 'build' | 'jobs' | 'tree' | 'materials' | 'prices';
export type OpenPage = (root: HTMLElement, projectId: string, onBack: () => void) => void;

export interface TrackPagesDeps {
  readonly session: TrackSession;
  readonly store: Store;
  readonly assets: AssetsSource;
  readonly nowMs: () => number;
  readonly characters: ReadonlyArray<{ id: number; name: string }>;
  /** Leaves the page for Projects with the priority editor open on the project. */
  readonly showPriority?: (projectId: string) => void;
  /** The price reads and My market of Materials and Build. Absent: neither page shows prices. */
  readonly cache?: MaterialsDeps['cache'];
  readonly structures?: MaterialsDeps['structures'];
  readonly permissions?: MaterialsDeps['permissions'];
  readonly roster?: MaterialsDeps['characters'];
  readonly gateway?: MaterialsDeps['gateway'];
  /** The project Prices page: the product search needs the engine's recipes and the timer that redraws the ages. Absent: no page. */
  readonly engine?: PricesDeps['engine'];
  readonly timer?: PricesDeps['timer'];
}

export type TrackPages = Record<'openBuild' | 'openJobs' | 'openTree' | 'openMaterials' | 'openPrices', OpenPage>;

/** A stored input's invention levels, when it holds three whole numbers (the Invention skills row shows them until a change). */
function headInv(input: unknown): InvT | undefined {
  const v = (input as { invention?: unknown } | undefined)?.invention;
  if (typeof v !== 'object' || v === null) return undefined;
  const { science1, science2, encryption } = v as Record<string, unknown>;
  return Number.isInteger(science1) && Number.isInteger(science2) && Number.isInteger(encryption)
    ? { science1: science1 as number, science2: science2 as number, encryption: encryption as number } : undefined;
}

export function createTrackPages(d: TrackPagesDeps): TrackPages {
  let current: { kind: PageKind; root: HTMLElement; id: string; onBack: () => void; home: () => void; versions: string | undefined } | null = null;

  d.session.onRun(() => {
    const c = current;
    // Prices shows no offer, and opening it again would drop the line of the change that made the offer go.
    if (c === null || c.kind === 'prices' || d.session.recompute(c.id)?.versions === c.versions) return;
    open(c.kind, c.root, c.id, c.onBack, c.home);
  });

  /** `home` is where the project's own pages (the sub-nav) go Back to: Projects. `onBack` is the one page's, Tree for a page opened from Tree. */
  // The Jobs page listens to the session's proposals, and each run proposes again while a listener is there; Build and Materials listen to
  // the price reads, Tree and Jobs load item icons: opening another page, or leaving the pages, stops it.
  let leavePage: (() => void) | undefined;
  let stopAges: (() => void) | undefined;
  const leave = (): void => { const f = leavePage; leavePage = undefined; stopAges?.(); stopAges = undefined; f?.(); };
  /** The project's Home: from the head revision's price basis, read once per head revision (a re-price, a saved change or Undo moves the head); never the stored default Home. */
  function homeRo(id: string): NonNullable<MarketDeps['readOnly']> {
    // Read once per head revision: a revision read parses the whole stored plan, and a page asks on every redraw.
    let at: { rev: number; v: ReturnType<typeof homeOf> } | null = null;
    const market = (): ReturnType<typeof homeOf> => {
      const head = d.store.getProjectIndex().find((p) => p.id === id);
      if (head === undefined) return homeOf(basisOf({}));
      if (at === null || at.rev !== head.headRev) at = { rev: head.headRev, v: homeOf(basisOf(d.store.getRev(id, head.headRev)?.input ?? {})) };
      return at.v;
    };
    return { id: 'project', market, pointer: 'Change for this project in Assumptions' };
  }
  /** The formulas nobody owns, asked as a re-price asks (every pilot, and the corporation where it is shared), with the names their recipes give. */
  async function formulasToBuy(typeIds: readonly number[]): Promise<ReadonlyMap<number, string> | null> {
    const owned = await readOwnedTypes(d.assets, typeIds, d.characters.map((c) => c.id));
    if (owned === null) return null;
    return new Map(await Promise.all(typeIds.filter((t) => !owned.has(t)).map(async (typeId) => {
      return [typeId, await readName(typeId) ?? `Type ${typeId}`] as const;
    })));
  }

  /** A type's name from the game data, for one the session has not learned; undefined when it cannot be read. */
  async function readName(typeId: number): Promise<string | undefined> {
    const name = ((await d.engine?.recipe({ typeId }).catch(() => null)) as { name?: unknown } | null | undefined)?.name;
    return typeof name === 'string' && name !== '' ? name : undefined;
  }
  /** Whether the project invents, its started and delivered jobs with it (a re-plan's preview leaves those out); undefined before Track has run. */
  function invents(id: string): boolean | undefined {
    const run = d.session.runner.latest(id);
    if (run?.ok !== true) return undefined;
    const head = d.store.getProjectIndex().find((p) => p.id === id);
    const rev = head === undefined ? null : d.store.getRev(id, head.headRev);
    const jobs = (run.result as { jobs?: unknown }).jobs;
    const keys = [
      ...(Array.isArray(jobs) ? jobs : []).map((j) => String((j as { id?: unknown } | null)?.id)),
      ...run.carried.map((c) => c.jobKey), ...Object.keys(rev?.jobFloors ?? {}), ...Object.keys(rev?.basis?.carried ?? {}), ...Object.keys(rev?.basis?.frozen?.attempts ?? {}),
    ];
    return keys.some((k) => k.split(':')[1] === '8');
  }

  function open(kind: PageKind, root: HTMLElement, id: string, onBack: () => void, home: () => void = onBack): void {
    leave();
    // Without the engine, the price reads or the timer there is no Prices page: its item goes to Materials, which reads the same prices.
    if (kind === 'prices' && (d.engine === undefined || d.cache === undefined || d.timer === undefined)) kind = 'materials';
    const box = document.createElement('div');
    root.replaceChildren(box);
    if (kind !== 'prices') stopAges = tickAges(box, d.nowMs, d.timer); // Prices has its own tick
    const offer: Recompute | undefined = d.session.recompute(id);
    current = { kind, root, id, onBack, home, versions: offer?.versions };
    const back = (): void => { current = null; leave(); onBack(); };
    const toTree = (): void => open('tree', root, id, home, home);
    const onNav = (to: ProjPage): void => open(to, root, id, home, home);
    const s = d.session;
    const base = { runner: s.runner, store: d.store, projectId: id, nowMs: d.nowMs, typeName: s.typeName, onBack: back, onNav };
    const recompute = offer === undefined ? {} : { recompute: offer };
    if (kind === 'build') {
      const build = mountBuild(box, {
        ...base, ...recompute, characters: d.characters, placeName: s.placeName, assets: d.assets,
        replan: s.replan(id), replanReason: () => s.replanReason(id),
        ...(d.cache === undefined ? {} : { cache: d.cache, readOnly: homeRo(id), hub: d.store.getSettings?.().hub ?? 'jita' }),
        ...(d.structures === undefined ? {} : { structures: d.structures }), ...(d.roster === undefined ? {} : { roster: d.roster }),
      });
      leavePage = build.dispose;
    } else if (kind === 'jobs') {
      const jobs = mountJobs(box, {
        ...base, ...recompute, characters: d.characters, assets: d.assets, livePlan: () => s.livePlan(id), readName,
        assist: {
          on: () => d.store.getSettings().assist === true,
          setOn: (on) => d.store.setSettings({ ...d.store.getSettings(), assist: on }),
          proposals: () => s.proposals(id),
          accept: (key, pins) => s.accept(id, key, pins),
          onProposals: (fn) => s.onProposals((pid, p) => { if (pid === id) fn(p); }),
          ai: {
            flips: () => { const a = s.aiProposals(id); return { rev: a.rev, flips: a.list() }; },
            requested: (key) => s.aiProposals(id).requestedBy(key) === 'ai',
            askedWhileOff: () => s.aiProposals(id).askedWhileOff(),
            splitOf: (stepKey) => storedSplit(d.store, id, stepKey),
            accept: (stepKey) => s.acceptFlip(id, stepKey),
            dismiss: (stepKey) => { s.aiProposals(id).drop(stepKey); },
            onChange: (fn) => s.onAiProposals((pid) => { if (pid === id) fn(); }),
          },
        },
      });
      leavePage = jobs.unmount;
    } else if (kind === 'tree') {
      const tree = mountTree(box, {
        ...base, assets: d.assets, reserved: s.reserved(id),
        onReplan: () => open('build', root, id, toTree, home),
        onShowMaterials: () => open('materials', root, id, toTree, home),
        ...(d.showPriority === undefined ? {} : { onChangePriority: (pid: string) => { current = null; leave(); d.showPriority!(pid); } }),
      });
      leavePage = tree.dispose;
    } else if (kind === 'prices') {
      const hub = d.store.getSettings?.().hub ?? 'jita';
      const mine = d.store.getMarket?.() ?? null;
      const head = d.store.getProjectIndex().find((p) => p.id === id);
      const input = head === undefined ? undefined : d.store.getRev(id, head.headRev)?.input;
      const first = Array.isArray(input?.targets) ? (input.targets as unknown[])[0] : undefined;
      const tid = typeof first === 'object' && first !== null ? (first as { typeId?: unknown }).typeId : undefined;
      const product = typeof tid === 'number' && head !== undefined ? { typeId: tid, name: s.typeName(tid) ?? '' } : undefined; // '' (a project made a moment ago): the page names it from the game data
      const defaultsRead = readDefaults(d.store);
      const bar = el('div', { cls: 'in-bar', t: 'bar' });
      const tools = el('div', { cls: 'in-tools' });
      tools.append(btn('back', 'Projects', { ico: 'back', on: back }));
      bar.append(el('span', { cls: 'in-title', text: 'Industry' }), el('span', { cls: 'in-sub', text: product === undefined ? 'Prices' : `Prices \u00b7 ${head!.name}` }), tools);
      let assumeAt: { rev: number; v: Assume } | null = null;
      let invAt: { rev: number; v: InvT | undefined } | null = null;
      // One revision read per head revision serves both (assume and invention levels).
      let headAt: { rev: number; r: ReturnType<typeof d.store.getRev> } | null = null;
      const headRevision = (rev: number): ReturnType<typeof d.store.getRev> => {
        if (headAt === null || headAt.rev !== rev) headAt = { rev, r: d.store.getRev(id, rev) };
        return headAt.r;
      };
      const prices = mountPrices(box, {
        engine: d.engine!, cache: d.cache!, nowMs: d.nowMs, timer: d.timer!, hub,
        ...(d.structures === undefined ? {} : { structures: d.structures }), ...(d.permissions === undefined ? {} : { permissions: d.permissions }),
        ...(d.roster === undefined ? {} : { characters: d.roster }), ...(d.gateway === undefined ? {} : { gateway: d.gateway }),
        store: d.store, readOnly: homeRo(id),
        project: {
          basis: storedBasis(basisOf(input ?? {})),
          // The raw stored value (Undo of "Use my defaults" sends it back as it was) and the current price defaults as a v2 basis.
          stored: input?.priceBasis === undefined ? undefined : structuredClone(input.priceBasis),
          ...(defaultsRead === null ? {} : { defaults: copyFor(defaultsRead.defaults, defaultsRead.market, defaultsRead.hub).priceBasis }),
          ...(mine === null || mine.kind === 'structure' ? {} : { market: { basis: { v: 1 as const, side: 'market' as const, hub, market: mine }, name: myMarketName(d.store, hub) } }),
          // The head revision's cost total (hundredths of ISK, a string in its summary): the change line of a re-price reads it before and after.
          total: () => {
            const c = d.store.getProjectIndex().find((p) => p.id === id)?.summary?.costTotal;
            return typeof c === 'string' && /^\d+$/.test(c) ? BigInt(c) : null;
          },
          chrome: [bar, projNav('prices', onNav)],
          ...(product === undefined ? {} : { product }),
          reprice: async (basis) => {
            const r = await s.reprice(id, basis);
            return r.ok ? { ok: true, ...(r.notes === undefined ? {} : { notes: r.notes }) } : { ok: false, message: r.message };
          },
          // The Longest job row reads the head revision's assumptions and summary, and changes them through the re-plan seam.
          // The assumptions are read once per head revision (every redraw asks; a revision read parses the whole stored plan).
          assume: () => {
            const h = d.store.getProjectIndex().find((p) => p.id === id);
            if (h === undefined) return { longestJobS: THIRTY_DAYS_S, fromSlots: true };
            if (assumeAt === null || assumeAt.rev !== h.headRev) assumeAt = { rev: h.headRev, v: headRevision(h.headRev)?.assume ?? { longestJobS: THIRTY_DAYS_S, fromSlots: true } };
            return assumeAt.v;
          },
          summary: () => d.store.getProjectIndex().find((p) => p.id === id)?.summary,
          replan: s.replan(id),
          typeName: (t) => s.typeName(t) ?? `Type ${t}`,
          // The head revision (a moved head drops the Longest job counts), the Slots per pilot row's pilots and defaults,
          // and the Invention skills row's levels (the head input's triple; Reset reads your pilots' skills).
          rev: () => d.store.getProjectIndex().find((p) => p.id === id)?.headRev ?? 0,
          pilots: () => d.characters.map((c) => ({ id: c.id, name: c.name })),
          defaultSlots: () => readDefaults(d.store)?.defaults.slotLimits,
          inventionDefault: () => s.inventionDefault(id),
          invents: () => invents(id),
          // Read per head revision, as assume() is: a head moved by a saved change, an Undo or a re-plan from Build brings its own levels.
          get headInvention(): InvT | undefined {
            const h = d.store.getProjectIndex().find((p) => p.id === id);
            if (h === undefined) return undefined;
            if (invAt === null || invAt.rev !== h.headRev) invAt = { rev: h.headRev, v: headInv(headRevision(h.headRev)?.input) };
            return invAt.v;
          },
        },
      });
      box.append(legalFooter(box)); // the panel draws none of its own: the shell's Prices tab has the shell's
      leavePage = prices.dispose;
    } else {
      const materials = mountMaterials(box, {
        ...base, formulasToBuy, assets: d.assets, reserved: s.reserved(id),
        ...(d.cache === undefined ? {} : { cache: d.cache, readOnly: homeRo(id), hub: d.store.getSettings?.().hub ?? 'jita' }), ...(d.structures === undefined ? {} : { structures: d.structures }),
        ...(d.permissions === undefined ? {} : { permissions: d.permissions }), ...(d.roster === undefined ? {} : { characters: d.roster }),
        ...(d.gateway === undefined ? {} : { gateway: d.gateway }),
        ...(d.showPriority === undefined ? {} : { onChangePriority: (pid: string) => { current = null; leave(); d.showPriority!(pid); } }),
      });
      leavePage = materials.dispose;
    }
  }

  return {
    openBuild: (root, id, onBack) => open('build', root, id, onBack),
    openJobs: (root, id, onBack) => open('jobs', root, id, onBack),
    openTree: (root, id, onBack) => open('tree', root, id, onBack),
    openMaterials: (root, id, onBack) => open('materials', root, id, onBack),
    openPrices: (root, id, onBack) => open('prices', root, id, onBack),
  };
}
