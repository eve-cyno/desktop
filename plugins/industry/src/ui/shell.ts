// The shell page, built from the board plugin-industry-shell.html: the bar, the nav, the storage line, the reset notice and the body that
// hosts the three live panels, Projects (first, the home), Facilities and Prices (Materials and Jobs have no tab: they open per project). New project
// replaces the whole page with the wizard (its own bar and footer) and returns to Projects on Cancel or on a created project. The shell owns the bar and the Fenris
// Creations footer; the panels it hosts draw neither. Every hook, class and state it writes is declared below; test/design.test.ts holds them
// against the board. No HTML strings: text goes through textContent.
import { tickAges } from './ages.js';
import type { FacilityEngine } from '../facilities/model.js';
import type { EsiLane } from '../facilities/prefill.js';
import type { PriceCache } from '../prices/cache.js';
import type { Timer } from '../prices/gateway.js';
import type { FacilityProfile } from '../store/schema.js';
import { StoreError } from '../store/store.js';
import type { Store } from '../store/store.js';
import { el, icon } from './dom.js';
import { mountFacilities } from './facilities.js';
import type { FacilitiesDeps } from './facilities.js';
import { legalFooter } from './legal.js';
import { mountPrices } from './prices.js';
import type { MarketStore } from './market.js';
import type { PricesDeps, PricesEngine, PricesView } from './prices.js';
import { mountProjects } from './projects.js';
import type { ProjectsDeps, ProjectsView } from './projects.js';
import { mountWizard } from './wizard.js';
import type { WizardDeps, WizardView } from './wizard.js';
import { wizardCreate } from '../project/create.js';

export const HOOKS = ['bar', 'nav', 'nav-facilities', 'nav-prices', 'nav-projects', 'storage-banner', 'storage-text', 'storage-meter', 'reset-notice', 'reset-dismiss', 'panel',
  'msg-loading', 'msg-error', 'retry'];
export const CLASSES = ['in-bar', 'in-title', 'in-sub', 'in-tools', 'in-tabs', 'in-tab', 'in-store', 'in-store-msg', 'in-prog', 'in-notice', 'in-panel', 'in-body', 'in-msg', 'in-btn', 'in-ico',
  'in-sk', 'in-skel', 'in-age'];
export const STATES = ['ok', 'warn', 'full'];

export type ShellStore = Pick<Store, 'listFacilities' | 'putFacility' | 'deleteFacility' | 'usage' | 'onReset' | 'getProjectIndex' | 'getFacts' | 'getDraft' | 'putDraft' | 'clearDraft' | 'createProject'>
  & Partial<Pick<Store, 'getSettings' | 'setSettings' | 'getRev' | 'getMarket' | 'setMarket' | 'clearMarket'>>;

/** What the wizard needs besides the Store, which the shell supplies, and the Create and Cancel seams, which it owns. */
export type WizardBase = Omit<WizardDeps, 'store' | 'create' | 'onCancel' | 'storeFull'>;

export interface ShellDeps {
  openStore: () => Promise<ShellStore>;
  engine: FacilityEngine & PricesEngine;
  gateway: EsiLane;
  cache: PriceCache;
  characterId: number;
  /** The structure market reader and the signed-in characters, for the Prices page's "My market". */
  structures?: PricesDeps['structures'];
  roster?: PricesDeps['characters'];
  /** ISO time stamped on a facility prefill. */
  now: () => string;
  nowMs: () => number;
  timer: Timer;
  wizard: WizardBase;
  /** The wizard and its Create seam; tests replace them, the default is the real pair. */
  wizardKit?: { mount: typeof mountWizard; create: typeof wizardCreate };
  /** The host's optional-permissions namespace, for the Facilities structure read; absent when the host has none. */
  permissions?: FacilitiesDeps['permissions'];
  /** The characters and the Assets consumer Facilities reads for the corporation import and "Add structures you used" (item 9). */
  characters?: FacilitiesDeps['characters'];
  assets?: FacilitiesDeps['assets'];
  /** Facilities' mount; tests replace it, the default is the real one. */
  facilitiesKit?: { mount: typeof mountFacilities };
  /** Opens the Build view of one project on the whole page (its own bar, with Back); absent until the runner is wired in boot, then a project card does not open. */
  openBuild?: (root: HTMLElement, projectId: string, onBack: () => void) => void;
  /** Hears each facility profile Facilities saves (the Track session marks the projects that plan with it for Re-plan). */
  onFacilityChange?: (profile: FacilityProfile) => void;
  /** What the Projects view reads from the Track session (answers, held stock, names, the Notifications panel, the characters and clock of the Today Free slots row); read once, when the panel is built. */
  projectsExtra?: () => Partial<Pick<ProjectsDeps, 'runner' | 'onPriorityChange' | 'onStatusChange' | 'held' | 'notify' | 'defaults' | 'typeName' | 'placeName' | 'characters' | 'nowMs'>>;
}

export interface ShellView {
  ready: Promise<void>;
  /** Draws Projects again from the index (after a Track run); does nothing while a page or the wizard holds the root. */
  refreshProjects(): void;
  /** Leaves any page for Projects and opens the priority editor on the project. */
  showPriority(projectId: string): void;
  /** Gives the whole page to `fn`, like Build; the `back` it gets returns to Projects. */
  openPage(fn: (root: HTMLElement, back: () => void) => void): void;
}

type Tab = 'projects' | 'facilities' | 'prices';
const LIVE: [Tab, string][] = [['facilities', 'Facilities'], ['prices', 'Prices'], ['projects', 'Projects']];
const STORAGE_MSG: Record<string, string> = {
  warn: 'Storage is getting full. Existing projects keep working.',
  full: 'Storage is full. New projects are refused until space is freed; existing projects keep working.',
};
const RESET_TEXT = 'One saved item was unreadable and was moved aside; it was reset to empty. The rest of your data is unchanged.';
/** A store that can keep "My market"; the Prices page draws no picker without one. */
const marketStore = (s: ShellStore): s is ShellStore & MarketStore => s.getMarket !== undefined && s.setMarket !== undefined && s.clearMarket !== undefined;
const mb = (n: number): string => `${(n / 1_000_000).toFixed(1)} MB`;

export function mountShell(root: HTMLElement, d: ShellDeps): ShellView {
  const legal = legalFooter(root);
  /** The error of the last failed open, to tell a newer store apart from a refused one. */
  let openError: unknown;
  let status: 'loading' | 'ready' | 'error' = 'loading';
  let store: ShellStore | null = null;
  let tab: Tab = 'projects';
  let wizard = false;
  /** The mounted wizard, until the page is taken back: dropping it ends its price listeners. */
  let wiz: WizardView | null = null;
  let projects: ProjectsView | null = null;
  const kit = d.wizardKit ?? { mount: mountWizard, create: wizardCreate };
  let resetSeen = false;
  const panels = new Map<Tab, HTMLElement>();
  /** The Prices page once its tab was opened; it is paused while it is not on screen. */
  let prices: PricesView | null = null;
  const body = el('div', { cls: 'in-body' });
  /** The bar's tools, kept across renders so the Projects view can fill it; only the Projects tab leaves anything in it. */
  const tools = el('div', { cls: 'in-tools' });

  const msg = (kind: string, t: string, title: string, text: string, extra?: HTMLElement): HTMLElement => {
    const m = el('div', { cls: 'in-msg', t });
    m.setAttribute('data-k', kind);
    m.append(el('b', { text: title }), el('span', { text }));
    if (extra) m.append(extra);
    return m;
  };

  function nav(): HTMLElement {
    const n = el('div', { cls: 'in-tabs', t: 'nav' });
    n.setAttribute('role', 'tablist');
    for (const [id, label] of LIVE) {
      const b = el('button', { cls: 'in-tab', t: `nav-${id}`, text: label });
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(tab === id));
      b.addEventListener('click', () => select(id));
      n.append(b);
    }
    return n;
  }

  function banner(s: ShellStore): HTMLElement {
    const u = s.usage();
    const pct = Math.floor((u.bytes / u.basis) * 100);
    const b = el('div', { cls: 'in-store', t: 'storage-banner' });
    b.setAttribute('data-s', u.level);
    b.setAttribute('role', u.level === 'ok' ? 'status' : 'alert');
    b.append(el('span', { t: 'storage-text', text: `Storage ${mb(u.bytes)} of ${mb(u.basis)} (${pct}%)` }));
    const meter = el('div', { cls: 'in-prog', t: 'storage-meter' });
    const fill = el('i');
    fill.setAttribute('style', `width:${Math.min(pct, 100)}%`);
    meter.append(fill);
    b.append(meter);
    const m = STORAGE_MSG[u.level];
    if (m !== undefined) b.append(el('span', { cls: 'in-store-msg', text: m }));
    return b;
  }

  function notice(): HTMLElement {
    const n = el('div', { cls: 'in-notice', t: 'reset-notice' });
    n.setAttribute('data-k', 'warn');
    n.setAttribute('role', 'status');
    const x = el('button', { cls: 'in-btn', t: 'reset-dismiss', text: 'Dismiss' });
    x.type = 'button';
    x.addEventListener('click', () => { resetSeen = false; render(); });
    n.append(el('span', { text: RESET_TEXT }), x);
    return n;
  }

  /** One panel per tab, built on first use and kept: switching tabs moves the element in and out of the body, so a Facilities draft survives a visit to Prices. */
  function panelOf(id: Tab, s: ShellStore): HTMLElement {
    let p = panels.get(id);
    if (p) return p;
    p = el('div', { cls: 'in-panel', t: 'panel' });
    p.setAttribute('data-id', id);
    panels.set(id, p);
    if (id === 'projects') projects = mountProjects(p, { store: s, onNew: openWizard, tools, ...(d.openBuild ? { onOpen: openBuild } : {}), ...(d.projectsExtra?.() ?? {}) });
    else if (id === 'facilities') void (d.facilitiesKit?.mount ?? mountFacilities)(p, {
      store: d.onFacilityChange === undefined ? s : facilityStore(s, d.onFacilityChange), engine: d.engine, gateway: d.gateway, characterId: d.characterId, now: d.now, embedded: true,
      ...(d.permissions ? { permissions: d.permissions } : {}),
      ...(d.characters ? { characters: d.characters } : {}),
      ...(d.assets ? { assets: d.assets } : {}),
    }).ready;
    else prices = mountPrices(p, {
      engine: d.engine, cache: d.cache, nowMs: d.nowMs, timer: d.timer, gateway: d.gateway, hub: s.getSettings?.().hub ?? 'jita',
      ...(marketStore(s) ? { store: s } : {}), ...(d.structures ? { structures: d.structures } : {}),
      ...(d.roster ? { characters: d.roster } : {}), ...(d.permissions ? { permissions: d.permissions } : {}),
    });
    return p;
  }

  function select(id: Tab): void {
    if (tab === 'projects' && id !== 'projects') projects?.leave();
    tab = id;
    if (id === 'projects') projects?.refresh();
    render();
  }

  function dropWizard(): void {
    wiz?.dispose();
    wiz = null;
  }

  /** The New project wizard takes the whole page (its own bar and footer); Cancel and a created project both come back to Projects. */
  function openWizard(): void {
    const s = store!;
    wizard = true;
    endAges();
    prices?.pause();
    projects?.leave();
    const create = kit.create({ store: s, client: d.wizard.client, clock: d.wizard.clock, ...(d.wizard.reserved === undefined ? {} : { reserved: d.wizard.reserved }) });
    const back = (planned: boolean, made?: { id: string; text: string }): void => {
      dropWizard();
      wizard = false;
      tab = 'projects';
      panelOf('projects', s);
      projects?.refresh(planned ? 'planned' : undefined, made);
      render();
    };
    wiz = kit.mount(root, {
      ...d.wizard, ageTimer: d.timer, store: s, storeFull: () => s.usage().level === 'full', onCancel: () => back(false), hub: s.getSettings?.().hub ?? 'jita',
      ...(marketStore(s) ? { market: s } : {}), ...(d.structures ? { structures: d.structures } : {}), ...(d.roster ? { roster: d.roster } : {}),
      gateway: d.gateway, ...(d.permissions ? { permissions: d.permissions } : {}),
      create: async (request, news) => { const id = await create(request); back(true, news === undefined ? undefined : { id, text: news }); return id; },
    });
  }

  /** A page (Build, Jobs, Tree, Materials) takes the whole page like the wizard; its Back returns to Projects. */
  function openPage(fn: (root: HTMLElement, back: () => void) => void): void {
    const s = store!;
    dropWizard();
    wizard = true;
    endAges();
    prices?.pause();
    projects?.leave();
    fn(root, () => {
      wizard = false;
      tab = 'projects';
      panelOf('projects', s);
      projects?.refresh();
      render();
    });
  }

  function openBuild(projectId: string): void {
    openPage((r, back) => d.openBuild!(r, projectId, back));
  }

  function showPriority(projectId: string): void {
    if (status !== 'ready') return;
    dropWizard();
    wizard = false;
    tab = 'projects';
    panelOf('projects', store!);
    projects?.refresh();
    render();
    projects?.openPriority(projectId);
  }

  /** The times of Projects and Facilities run while their tab is on screen (Prices has its own tick). */
  let stopAges: (() => void) | undefined;
  const endAges = (): void => { stopAges?.(); stopAges = undefined; };

  function render(): void {
    if (wizard) return;
    endAges();
    if (tab !== 'prices') prices?.pause();
    const bar = el('div', { cls: 'in-bar', t: 'bar' });
    bar.append(el('span', { cls: 'in-title', text: 'Industry' }), tools);
    const parts: HTMLElement[] = [bar];
    if (status === 'loading') {
      const sk = el('div', { cls: 'in-sk', t: 'msg-loading' });
      sk.setAttribute('aria-busy', 'true');
      for (let i = 0; i < 3; i++) sk.append(el('div', { cls: 'in-skel' }));
      tools.replaceChildren();
      body.replaceChildren(sk, el('p', { cls: 'in-age', text: 'Opening local storage…' }));
    } else if (status === 'error') {
      const retry = el('button', { cls: 'in-btn', t: 'retry' });
      retry.type = 'button';
      retry.append(icon('retry', 'in-ico'), document.createTextNode('Try again'));
      retry.addEventListener('click', () => { void open(); });
      tools.replaceChildren();
      // A store written by a newer schema is refused untouched (store.ts schema_newer): say so, since Try again alone cannot open it.
      const newer = openError instanceof StoreError && openError.code === 'schema_newer';
      const text = newer
        ? 'This data was saved by a newer version of Industry. Update Industry to open it. Nothing was changed.'
        : 'The host refused the storage request. Nothing was changed. Facilities and Prices are unavailable until storage opens.';
      body.replaceChildren(msg('error', 'msg-error', 'Local storage cannot be opened', text, retry));
    } else {
      const s = store!;
      if (tab !== 'projects') tools.replaceChildren();
      parts.push(nav(), banner(s));
      if (resetSeen) parts.push(notice());
      body.replaceChildren(panelOf(tab, s));
      if (tab === 'prices') prices?.resume();
      if (tab !== 'prices') stopAges = tickAges(body, d.nowMs, d.timer);
    }
    root.replaceChildren(...parts, body, legal);
  }

  async function open(): Promise<void> {
    status = 'loading';
    openError = undefined;
    render();
    try {
      const s = await d.openStore();
      s.onReset(() => { resetSeen = true; render(); });
      store = s;
      tab = 'projects';
      status = 'ready';
    } catch (e) { openError = e; status = 'error'; }
    render();
  }

  return {
    ready: open(),
    refreshProjects: () => { if (!wizard && status === 'ready' && tab === 'projects') projects?.refresh(); },
    showPriority,
    openPage: (fn) => { if (status === 'ready') openPage(fn); },
  };
}

/** The store Facilities writes through, telling `changed` about each saved profile once the store has it. */
function facilityStore(s: ShellStore, changed: (p: FacilityProfile) => void): FacilitiesDeps['store'] {
  return {
    listFacilities: () => s.listFacilities(),
    putFacility: async (p) => { await s.putFacility(p); changed(p); },
    deleteFacility: (id) => s.deleteFacility(id),
  };
}
