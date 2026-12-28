// The editor pane: header, banners, the Fly as strip, the ring (pointer view) and the accessible slot list (arrows,
// Enter opens the module menu, Delete removes, Ctrl+Up and Ctrl+Down move a module within its group, Ctrl+H overheats), the overheat bar, drones and cargo,
// the unresolved lines, empty and not-EFT states, the draft and read-only notes, the attribution footer and the
// Base changed banner with its three choices. The module menu is menus.ts, the module browser is browser-view.ts.
// The stats rail is not here: mount() leaves an empty rail pane (`railHost`) for rail-view. Pick ship / New fit is not built: the empty and not-EFT states draw no such control.
import type { App } from '../app/app.js';
import type { EditResult, Editor, SlotView } from '../logic/editor.js';
import type { EngineFit, Evaluation, ItemInfo, SlotGroup } from '../engine/types.js';
import { formatNumber } from '../logic/format.js';
import { markersOf } from '../logic/markers.js';
import type { LibraryRow, Provenance } from '../logic/model.js';
import { S, t } from '../logic/strings.js';
import { SUPPORT_ACTION, SUPPORT_URL, sourceLabel, supportNote, supportSourceOf } from '../logic/sources.js';
import { iconUrl, loadHullIndex, pictures, readHullMode, renderUrl, saveHullMode, silhouetteUrl, validTypeId, type HullIndex, type HullMode } from '../logic/hulls.js';
import { MAIN_BOX, ringLayout, type Tier } from '../logic/ringlayout.js';
import { SUBSYSTEM_SLOTS, subsystemIndex, emptyText, extraNameText, extraText, removeLabel, removeText, filledText, kindCode, missingText, type SubsystemKind, type SubsystemSet } from '../logic/subsystems.js';
import { placeTip, type Box } from '../logic/tipplace.js';
import { DATA_VALUES, el, image, placeFloat, setAttrs, setStyle, svg } from './dom.js';
import { createBrowser, type Browser } from './browser-view.js';
import { mountStrip } from './flyas-view.js';
import { implantsDepsOf, mountImplants } from './implants-view.js';
import { slotMenu, type SlotMenu } from './menus.js';
import { create as createTags, type TagsView } from './tags-view.js';
import { cleanLine, setUntrusted } from './sanitize.js';

export const CLASSES: readonly string[] = [
  'fm-pane', 'fm-float', 'fm-ed-pane', 'fm-rail-pane', 'fm-ed', 'fm-ed-h', 'fm-ed-ship', 'fm-ed-name', 'fm-ed-tools', 'fm-ed-sub', 'fm-ed-b', 'fm-ed-bw', 'is-list', 'fm-saved', 'fm-bdg', 'fm-tabs', 'fm-tab',
  'fm-btn', 'is-sm', 'is-pri', 'fm-empty', 'fm-acts', 'fm-banner', 'fm-toast', 'fm-fly', 'fm-fly-h', 'fm-fly-t', 'fm-fly-cur', 'fm-face', 'fm-meta',
  'fm-stage', 'fm-ring', 'fm-ring-cap', 'fm-ring-disc', 'fm-hullsvg', 'fm-hull', 'fm-hull-img', 'fm-hull-pick', 'fm-hull-seg', 'fm-hull-mode', 'fm-hull-note', 'is-dense', 'is-down', 'fm-mico', 'is-pic', 'is-sil', 'is-render', 'is-tip', 'fm-slot', 'fm-slot-nm', 'fm-chg', 'is-none', 'fm-muted', 'fm-tier-l', 'is-empty', 'is-off', 'is-oh', 'is-bad', 'is-hot', 'fm-ohbar', 'fm-ohchip',
  'fm-sl', 'fm-slg', 'fm-slr', 'fm-sli', 'fm-slb', 'fm-sln', 'fm-slc', 'fm-sls', 'fm-q', 'fm-sr-only', 'fm-scroll', 'fm-eft', 'fm-attr', 'fm-url', 'fm-lines', 'fm-warns',
];
export const ATTRS: Readonly<Record<string, readonly string[]>> = {
  'data-tier': ['h', 'm', 'l', 'r', 'd', 's'],
  'data-state': ['online', 'overheat'],
  'data-tone': ['own', 'warn', 'ok', 'bad'],
  'data-mode': ['silhouette', 'render'],
  'data-faction': ['amarr', 'angel', 'bloodraider', 'caldari', 'default', 'edencom', 'gallente', 'guristas', 'minmatar', 'mordu', 'ore', 'pirate', 'serpentis', 'sansha', 'sistersofeve', 'special', 'triglavian'],
  'role': [],
  'type': [],
  'tabindex': [],
  'dir': ['auto'],
  'aria-label': [],
  'aria-hidden': [],
  'aria-selected': [],
  'aria-expanded': [],
  'aria-pressed': [],
  'aria-disabled': [],
  'aria-live': [],
  'title': [],
};

/** Board wording that has no spec text id; the texts are in strings.ts. */
export const EDITOR_LABELS = {
  paneEditor: t('fm.ed.lbl.paneEditor'),
  paneStats: t('fm.ed.lbl.paneStats'),
  ed1Title: t('fm.ed.lbl.ed1Title'),
  ed7Title: t('fm.ed.lbl.ed7Title'),
  tabsLabel: t('fm.ed.lbl.tabsLabel'),
  ring: t('fm.ed.lbl.ring'),
  hullRender: t('fm.ed.lbl.hullRender'),
  hullSil: t('fm.ed.lbl.hullSil'),
  hullPick: t('fm.ed.lbl.hullPick'),
  hullRenderDown: t('fm.ed.lbl.hullRenderDown'),
  imagesNeedAllow: t('fm.ed.lbl.imagesNeedAllow'),
  list: t('fm.ed.lbl.list'),
  modules: t('fm.ed.lbl.modules'),
  copyEft: t('fm.ed.lbl.copyEft'),
  slots: t('fm.ed.lbl.slots'),
  overheatBar: t('fm.ed.lbl.overheatBar'),
  overheatTitle: t('fm.ed.lbl.overheatTitle'),
  all: t('fm.ed.lbl.all'),
  dps: t('fm.ed.lbl.dps'),
  ehp: t('fm.ed.lbl.ehp'),
  cpu: t('fm.ed.lbl.cpu'),
  pg: t('fm.ed.lbl.pg'),
  groups: {
    high: t('fm.ed.lbl.groups.high'),
    mid: t('fm.ed.lbl.groups.mid'),
    low: t('fm.ed.lbl.groups.low'),
    rig: t('fm.ed.lbl.groups.rig'),
    subsystem: t('fm.ed.lbl.groups.subsystem'),
    service: t('fm.ed.lbl.groups.service'),
  },
  tiers: {
    high: t('fm.ed.lbl.tiers.high'),
    mid: t('fm.ed.lbl.tiers.mid'),
    low: t('fm.ed.lbl.tiers.low'),
    rig: t('fm.ed.lbl.tiers.rig'),
  },
  letters: {
    high: t('fm.ed.lbl.letters.high'),
    mid: t('fm.ed.lbl.letters.mid'),
    low: t('fm.ed.lbl.letters.low'),
    rig: t('fm.ed.lbl.letters.rig'),
    subsystem: t('fm.ed.lbl.letters.subsystem'),
    service: t('fm.ed.lbl.letters.service'),
    drone: t('fm.ed.lbl.letters.drone'),
    cargo: t('fm.ed.lbl.letters.cargo'),
  },
  slotWord: {
    high: t('fm.ed.lbl.slotWord.high'),
    mid: t('fm.ed.lbl.slotWord.mid'),
    low: t('fm.ed.lbl.slotWord.low'),
    rig: t('fm.ed.lbl.slotWord.rig'),
    subsystem: t('fm.ed.lbl.slotWord.subsystem'),
    service: t('fm.ed.lbl.slotWord.service'),
  },
  drones: t('fm.ed.lbl.drones'),
  cargo: t('fm.ed.lbl.cargo'),
  emptySlot: S['fm.ed.lbl.emptySlot'],
  activeOf: S['fm.ed.lbl.activeOf'],
  inBay: t('fm.ed.lbl.inBay'),
  times: t('fm.ed.lbl.times'),
  chargeArrow: t('fm.ed.lbl.chargeArrow'),
  noCharge: t('fm.ed.lbl.noCharge'),
  noChargeLine: t('fm.menu.noCharge'),
  online: t('fm.ed.lbl.online'),
  offline: t('fm.ed.lbl.offline'),
  overheated: t('fm.ed.lbl.overheated'),
  gOnline: t('fm.ed.lbl.gOnline'),
  gOffline: t('fm.ed.lbl.gOffline'),
  gOverheat: t('fm.ed.lbl.gOverheat'),
  gEmpty: t('fm.ed.lbl.gEmpty'),
  iconDraft: t('fm.ed.lbl.iconDraft'),
  iconBase: t('fm.ed.lbl.iconBase'),
  iconSource: t('fm.ed.lbl.iconSource'),
  iconOk: t('fm.ed.lbl.iconOk'),
  iconBad: t('fm.ed.lbl.iconBad'),
  iconWarn: t('fm.ed.lbl.iconWarn'),
  separator: t('fm.ed.lbl.separator'),
} as const;

/** Whether the image server origin is granted (it is an optional permission). `request` must be called inside the user's click. Absent: closed (no evetech img); host.ts decides for older hosts. */
export interface ImageGate { has(): boolean; request(): Promise<'granted' | 'declined'> }
export interface EditorView { destroy(): void; railHost: HTMLElement; /** "Open in module browser": opens the module browser (or focuses its search when open). */ openBrowser(): void }
/** The editor toolbar acts for the character shown through Fly as (else the Skills choice). `target` is that character, or null (no buttons). Convert is also a menu entry; the toolbar entry (when `convert` is given) opens the hull picker for its target. */
/** The toolbar's Save to game opens the save dialog with the click event; the dialog opens only for a trusted one. Absent: no such button. */
export interface EditorSaveGame { open(ev: { readonly isTrusted: boolean }): void }
export interface EditorSolver { target(): { name: string } | null; open(kind: 'refit' | 'downgrade'): void; /** "Convert for {name}…": the hull picker, then the Convert dialog. Absent: no toolbar entry. */ convert?(): void }

const GROUPS: readonly SlotGroup[] = ['high', 'mid', 'low', 'rig', 'subsystem', 'service'];
const TIER: Record<SlotGroup, 'h' | 'm' | 'l' | 'r' | 's'> = { high: 'h', mid: 'm', low: 'l', rig: 'r', subsystem: 's', service: 's' };
// The ring: where the slots sit and how big a chip is comes from logic/ringlayout.ts.
type RingGroup = Tier;
const RING_GROUPS: readonly RingGroup[] = ['high', 'mid', 'low', 'rig'];
const SECTIONS = ['empty', 'header', 'sub', 'tags', 'notags', 'ro', 'unr', 'warn', 'base', 'fly', 'body', 'eft', 'menu', 'browser', 'toast', 'attr', 'support', 'live'] as const;
type Section = typeof SECTIONS[number];

interface RowRef { key: string; el: HTMLElement; group?: SlotGroup; index?: number; drone?: number; cargo?: number }
interface Toast { tone: 'warn' | 'own'; text: string; action?: { label: string; run(): void }; rowId?: string }
/** How long an own (ok) toast stays; a warn toast stays until the next action. The page clock; without one the toast stays. */
export const TOAST_MS = 7000;
export interface ToastClock { setTimeout(fn: () => void, ms: number): number; clearTimeout(handle: number | undefined): void }

const fill = (tpl: string, vars: Record<string, string | number>): string => tpl.replace(/\{(\w+)\}/g, (_m, k: string) => String(vars[k]));
const slotKey = (g: SlotGroup, i: number): string => `${g}:${i}`;

/** The page's own storage for view choices (the hull picture mode); absent or throwing storage means the choice is not kept. */
const storageOf = (doc: Document): Storage | undefined => { try { return doc.defaultView?.localStorage ?? undefined; } catch { return undefined; } };

export function mount(doc: Document, host: HTMLElement, app: App, opts: { storage?: Pick<Storage, 'getItem' | 'setItem'>; hullIndex?: HullIndex | null | Promise<HullIndex | null>; solver?: EditorSolver; images?: ImageGate; pick?: { open(): void }; clock?: ToastClock; reveal?: (row: LibraryRow) => void; onBackup?: () => void; saveGame?: EditorSaveGame } = {}): EditorView {
  const L = EDITOR_LABELS;
  const root = el(doc, 'div', { cls: 'fm-ed' });
  const pane = el(doc, 'section', { cls: ['fm-pane', 'fm-ed-pane'], attrs: { 'aria-label': L.paneEditor } }, root);
  const railHost = el(doc, 'section', { cls: ['fm-pane', 'fm-rail-pane'], attrs: { 'aria-label': L.paneStats } });
  host.appendChild(pane);
  host.appendChild(railHost);

  let dead = false;
  let view: 'ring' | 'list' = 'ring';
  const store = opts.storage ?? storageOf(doc);
  const images: ImageGate = opts.images ?? { has: () => false, request: async () => 'declined' };
  let imagesNote = false; let renderAsk = false;                               // a Render request was declined or refused: the note names the image server
  let hullMode: HullMode = images.has() ? readHullMode(store) : 'silhouette';   // without the origin the saved Render choice waits (not overwritten)          // the saved choice; the silhouette is the default
  // hulls/index.json (typeId -> faction): a hull with no entry goes straight to the star (no request that can only fail); undefined = still being read, null = unreadable (a file is tried)
  let hullIdx: HullIndex | null | undefined;
  {
    const win = doc.defaultView;
    const src = opts.hullIndex !== undefined ? opts.hullIndex : win != null && typeof win.fetch === 'function' ? loadHullIndex(win.fetch.bind(win)) : null;
    if (src instanceof Promise) void src.then((i) => { hullIdx = i; if (!dead) rebuildBody(); }, () => { hullIdx = null; if (!dead) rebuildBody(); });
    else hullIdx = src;
  }
  let tipKey: string | null = null;                     // the ring slot whose name tip shows (one at a time: the one entered or focused last)
  const angleOf = new Map<string, number>();
  let selKey: string | null = null;
  let rows: RowRef[] = [];
  const ringEls = new Map<string, HTMLElement>();
  let ringOrder: string[] = [];                       // the ring slots in ring order (the arrow keys walk it)
  let ringKey: string | null = null;                  // the one ring slot in the tab order (roving tabindex)
  let menuFromRing = false;                           // the open slot menu was opened from a ring slot: focus goes back there
  let hoverKey: string | null = null; let focusKey: string | null = null;
  let markers = new Map<string, string>();
  let listBox: HTMLElement | null = null;
  let modulesBtn: HTMLElement | null = null;
  let browser: Browser | null = null;
  let menu: { ui: SlotMenu; key: string; off(): void } | null = null;
  let toast: Toast | null = null;
  let toastTimer: number | undefined;
  /** Every toast goes through here: it belongs to the fit that was open, and an own toast closes itself after TOAST_MS. */
  function setToast(next: Toast | null): void {
    opts.clock?.clearTimeout(toastTimer); toastTimer = undefined;
    toast = next === null ? null : { ...next, rowId: ed()?.doc()?.rowId };
    const mine = toast;
    if (mine !== null && mine.tone === 'own' && opts.clock) toastTimer = opts.clock.setTimeout(() => { toastTimer = undefined; if (toast === mine) { toast = null; render(); } }, TOAST_MS);
  }
  let liveText = ''; let announce = false;
  let watching = false;
  const names = new Map<number, ItemInfo>();
  const asked = new Set<number>();
  const liveEl = el(doc, 'div', { cls: 'fm-sr-only', attrs: { role: 'status', 'aria-live': 'polite' } });
  const nodes = new Map<Section, HTMLElement>();
  const sigs = new Map<Section, string>();
  // whether the open draft's in-game link is gone. Asked after each render of a draft; a changed answer renders again.
  const gone = new Map<string, boolean>(); const asking = new Set<string>();
  function askOrigin(id: string): void {
    if (asking.has(id)) return;
    asking.add(id);
    void app.originGone(id).then((v) => { asking.delete(id); if (!dead && (gone.get(id) ?? false) !== v) { gone.set(id, v); render(); } }, () => { asking.delete(id); });
  }

  const ed = (): Editor | null => app.editor();
  let tagsView: TagsView | null = null;
  const engine = app.engine();
  // The Fly as strip: its own model (page memory) and its own redraw; the editor only tells it which fit is open.
  const strip = app.flyas().strip();
  const stripHost = el(doc, 'div');
  const implantsDeps = implantsDepsOf(app, opts.onBackup === undefined ? {} : { onBackup: opts.onBackup });
  const implantsCtl = implantsDeps === null ? undefined : mountImplants(doc, implantsDeps);
  const stripView = mountStrip(doc, stripHost, strip, { ...(implantsCtl === undefined ? {} : { implants: implantsCtl }), onChoose: (key) => { app.flyas().choose(key); }, onCompareAll: () => app.compareAcross(strip, app.editor()?.doc()?.name ?? '') });

  // ---- sections: each one is rebuilt only when its signature changes, so a focused element elsewhere keeps its place ----------------------------
  function put(name: Section, node: HTMLElement | null): void {
    const old = nodes.get(name);
    if (old === node) return;
    old?.remove();
    nodes.delete(name);
    if (node === null) return;
    let ref: HTMLElement | null = null;
    for (let i = SECTIONS.indexOf(name) + 1; i < SECTIONS.length && ref === null; i++) ref = nodes.get(SECTIONS[i]!) ?? null;
    root.insertBefore(node, ref);
    nodes.set(name, node);
  }
  function section(name: Section, sig: string, build: () => HTMLElement | null): void {
    if (sigs.get(name) === sig) return;
    sigs.set(name, sig);
    put(name, build());
  }

  // ---- data -------------------------------------------------------------------------------------------------------------------------------------
  function wantNames(ids: number[]): void {
    const need = [...new Set(ids)].filter((id) => !names.has(id) && !asked.has(id));
    if (need.length === 0) return;
    for (const id of need) asked.add(id);
    void engine.itemInfo(need).then((m) => { for (const [k, v] of m) names.set(k, v); if (!dead) render(); }, () => undefined);
  }
  const nameOf = (id: number): string => names.get(id)?.name ?? `#${id}`;
  const hullName = (): string => { const d = ed()?.doc(); return d === null || d === undefined ? '' : (names.get(d.fit.hullTypeId)?.name ?? ''); };
  const targetOf = (): { group: SlotGroup; index: number } | null => {
    const r = rows.find((x) => x.key === selKey);
    return r?.group !== undefined && r.index !== undefined ? { group: r.group, index: r.index } : null;
  };
  const badKeys = (ev: Evaluation | null, slots: SlotView[]): Set<string> => {
    const out = new Set<string>();
    for (const v of ev?.violations ?? []) {
      if (v.code === 'subsystemMissing' || v.code === 'subsystemDuplicate') continue;     // these are about a kind, not about the module in its slot: the Subsystems rows and slots flag them from the set
      const s = v.subject;
      if (!s) continue;
      if (s.group !== undefined && s.index !== undefined && s.index !== null) out.add(slotKey(s.group, s.index));
      else for (const m of slots) if (m.typeId === s.typeId) out.add(slotKey(m.group, m.index));
    }
    return out;
  };
  const canOverheat = (m: SlotView): boolean => names.get(m.typeId)?.canOverheat === true;
  /** The module takes a charge (the engine lists charges for it): its corner box is always drawn. */
  const canTakeCharge = (m: SlotView): boolean => (names.get(m.typeId)?.chargeTypeIds.length ?? 0) > 0;
  /**
   * The charge box of a slot: a solid box when a charge is loaded, the dashed "No charge" box when the module takes one and has none, nothing otherwise.
   * `icon`: the charge icon goes inside (the ring, when the images grant is on and the ring is not dense); the box is fill only without it, and always in the list.
   */
  function chargeBox(m: SlotView | undefined, icon: boolean): HTMLElement | null {
    if (m === undefined || (m.chargeTypeId === undefined && !canTakeCharge(m))) return null;
    const pic = icon && m.chargeTypeId !== undefined ? iconPic(m.chargeTypeId, false) : null;
    const box = el(doc, 'span', { cls: ['fm-chg', m.chargeTypeId === undefined && 'is-none'] }, pic?.img);
    pic?.bind(box);
    return box;
  }

  // ---- actions ----------------------------------------------------------------------------------------------------------------------------------
  async function act(p: Promise<EditResult>): Promise<boolean> {
    const r = await p;
    setToast(r.ok ? null : { tone: 'warn', text: r.message });
    announce = r.ok;
    render();
    browser?.refresh();
    watch();
    return r.ok;
  }
  function watch(): void {
    const e = ed();
    if (e === null || watching || dead || e.numbers().state !== 'computing') return;
    watching = true;
    void e.settled().then(() => { watching = false; if (!dead) { render(); watch(); } });
  }
  function focusRow(key: string | null): void {
    const r = rows.find((x) => x.key === key) ?? rows[0];
    if (r) { selKey = r.key; applySel(); r.el.focus(); }
  }
  /**
   * Brings a list row into view by scrolling the list itself (never an ancestor on hover or focus: in the stacked layout scrollIntoView would scroll the whole page and take the ring off screen).
   * `page`: when the list does not scroll by itself (below 900 px the editor pane has the height of its content and the page scrolls, main.css), the row is brought into view
   * through its nearest scrolling ancestor; no focus change, no animation.
   */
  function revealRow(key: string, page = false): void {
    const row = rows.find((x) => x.key === key)?.el;
    const box = listBox;
    if (row === undefined || box === null) return;
    if (box.scrollHeight <= box.clientHeight) { if (page) row.scrollIntoView?.({ block: 'nearest', behavior: 'auto' }); return; }
    if (typeof row.getBoundingClientRect !== 'function') return;
    const r = row.getBoundingClientRect(); const b = box.getBoundingClientRect();
    if (r.top < b.top) box.scrollTop -= b.top - r.top; else if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom;
  }
  function focusRing(key: string | null): void {
    const k = key !== null && ringEls.has(key) ? key : (ringKey !== null && ringEls.has(ringKey) ? ringKey : ringOrder[0] ?? null);
    if (k !== null) ringEls.get(k)?.focus();
  }
  /** Roving tabindex: exactly one ring slot is in the tab order; the arrow keys move between the slots in ring order. */
  function applyRingTab(): void {
    if (ringKey === null || !ringEls.has(ringKey)) ringKey = ringOrder[0] ?? null;
    for (const [k, e] of ringEls) e.setAttribute('tabindex', k === ringKey ? '0' : '-1');
  }
  function applySel(): void {
    if (!rows.some((r) => r.key === selKey)) selKey = rows[0]?.key ?? null;
    for (const r of rows) { const on = r.key === selKey; r.el.setAttribute('tabindex', on ? '0' : '-1'); r.el.setAttribute('aria-selected', String(on)); }
  }

  let menuOpens = 0;
  function closeMenu(restore: boolean): void {
    const key = menu?.key ?? null;
    menu?.off();
    menu = null;
    put('menu', null); sigs.set('menu', 'closed');
    if (restore) { if (menuFromRing && key !== null && ringEls.has(key)) focusRing(key); else focusRow(key); }
  }
  async function openMenu(r: RowRef): Promise<void> {
    const e = ed();
    const m = e?.slots().find((x) => x.group === r.group && x.index === r.index);
    if (!e || !m || r.group === undefined || r.index === undefined) return;
    const g = r.group; const i = r.index;
    const mine = ++menuOpens;                                                    // a second open while the charges load replaces the first: only the newest builds a menu
    const choices = await e.chargeChoices(g, i);
    if (dead || mine !== menuOpens) return;
    if (menu !== null) closeMenu(false);                                         // one open menu: its listeners go with it
    const ui = slotMenu(doc, {
      name: m.name,
      charges: choices.ok ? { ok: true, items: choices.charges.map((c) => ({ typeId: c.typeId, name: c.name, checked: c.typeId === m.chargeTypeId })), none: { checked: m.chargeTypeId === undefined } } : { ok: false },
      state: m.state, canOverheat: canOverheat(m), rig: g === 'rig',
      on: {
        charge: (id) => { closeMenu(true); void act(e.setCharge(g, i, id)); },
        state: (s) => { closeMenu(true); void act(e.setState(g, i, s)); },
        remove: () => { closeMenu(true); void act(e.removeModule(g, i)); },
      },
    }, (why) => closeMenu(why === 'escape'));
    // Esc and a press outside close the menu with no change (the slot keeps its charge); Esc inside the menu is its own, this one covers the focus being elsewhere
    const away = (ev: Event): void => { const at = ev.target as Node | null; if (menu?.ui === ui && at !== null && !float.contains(at)) closeMenu(false); };
    const esc = (ev: KeyboardEvent): void => { if (menu?.ui === ui && ev.key === 'Escape') { ev.preventDefault(); closeMenu(true); } };
    doc.addEventListener('mousedown', away); doc.addEventListener('keydown', esc);
    menu = { ui, key: r.key, off: () => { doc.removeEventListener('mousedown', away); doc.removeEventListener('keydown', esc); } };
    const float = el(doc, 'div', { cls: 'fm-float' }, ui.el);                    // a popover at the slot row, not a sheet under the editor
    put('menu', float); sigs.set('menu', 'open');
    placeFloat(float, (root.closest('.fm') ?? root) as HTMLElement, r.el);
    ui.focusFirst();
  }
  function closeBrowser(restore: boolean): void {
    browser?.destroy(); browser = null;
    put('browser', null); sigs.set('browser', 'closed');
    sigs.delete('header'); render();
    if (restore) modulesBtn?.focus();
  }
  /** The module fitted in the selected slot (a filled subsystem slot); null for an empty slot and for any other group. */
  const installedAt = (): { typeId: number; name: string; group: SlotGroup; index: number } | null => {
    const tg = targetOf();
    const m = tg === null || tg.group !== 'subsystem' ? undefined : ed()?.slots().find((x) => x.group === tg.group && x.index === tg.index);
    return m === undefined || tg === null ? null : { typeId: m.typeId, name: m.name, group: tg.group, index: tg.index };
  };
  function openBrowser(followSlot = false): void {
    if (browser) { if (followSlot) browser.retarget(); browser.focusSearch(); return; }          // open on another slot: the target and the kind filter follow the selection
    browser = createBrowser({
      app, doc, target: targetOf, hullName,
      fit: () => ed()?.doc()?.fit ?? null,
      async add(typeId, slot) { const e = ed(); if (e === null) return; const t0 = targetOf(); await act(e.addModule(typeId, t0 !== null && t0.group === slot ? t0 : undefined)); },
      installed: installedAt,
      async remove(slot) { const e = ed(); if (e !== null && e.slots().some((m) => m.group === slot.group && m.index === slot.index && m.typeId === slot.typeId)) await act(e.removeModule(slot.group, slot.index)); },
      close: () => closeBrowser(true),
    });
    put('browser', browser.el); sigs.set('browser', 'open');
    sigs.delete('header'); render();
    browser.focusSearch();
  }
  function activate(r: RowRef, fromRing = false): void {
    menuFromRing = fromRing;
    selKey = r.key; applySel();
    if (r.group === undefined || r.index === undefined) return;
    const filled = ed()?.slots().some((m) => m.group === r.group && m.index === r.index) === true;
    if (filled && r.group !== 'subsystem') void openMenu(r); else openBrowser(true);     // a filled subsystem slot opens the browser for its kind: a pick replaces in one step
  }
  const itemOf = (): { name: string; fit: EngineFit; provenance: Provenance } | null => {
    const d = ed()?.doc();
    if (!d) return null;
    return { name: d.name, fit: d.fit, provenance: app.editorRow()?.provenance ?? { source: 'local', ref: { kind: 'local', id: d.rowId } } };
  };
  async function copyEft(): Promise<void> {
    const item = itemOf();
    if (!item) return;
    const out = await app.copyEft(item);
    if (dead) return;
    if (out.kind === 'copied') {
      setToast({ tone: 'own', text: out.message, ...(out.action === undefined ? {} : { action: { label: t(out.action), run: () => { void app.copyAttribution(item).then((o) => { if (o.kind === 'copied') { setToast({ tone: 'own', text: o.message }); render(); } }); } } }) });
    } else {
      setToast({ tone: 'warn', text: t('fm.ex.fail.copy') });
    }
    render();
  }
  async function resolve(choice: 'useTheirs' | 'keepMine' | 'keepBoth'): Promise<void> {
    const id = ed()?.doc()?.draftId;
    if (!id) return;
    const res = await app[choice](id);
    if (dead) return;
    if (res.kind !== 'done') { setToast({ tone: 'warn', text: t(res.kind === 'missing' ? 'fm.lb.13.missing' : 'fm.lb.13.fail') }); render(); return; }
    const row = app.editorRow();
    if (row !== null && res.ids[0] === row.id) await app.openRow({ ...row, badges: row.badges.filter((b) => b.kind !== 'baseChanged') });
  }
  async function overheat(groups: readonly SlotGroup[], on: boolean): Promise<void> {
    const e = ed();
    if (!e) return;
    for (const g of groups) if (!(await act(e.setGroupOverheat(g, on)))) return;
  }

  // ---- keyboard in the slot list ----------------------------------------------------------------------------------------------------------------
  async function onListKey(ev: KeyboardEvent): Promise<void> {
    const e = ed();
    const at = rows.findIndex((r) => r.el === (ev.target as Node | null) || r.el.contains(ev.target as Node | null));
    const r = rows[at];
    if (!e || !r) return;
    if ((ev.target as HTMLElement | null)?.tagName?.toLowerCase() === 'button') return;      // a button inside a row (the Remove of an extra subsystem) keeps its own keys: Enter presses it, Delete is not the row's
    const mod = r.group !== undefined && r.index !== undefined ? e.slots().find((m) => m.group === r.group && m.index === r.index) : undefined;
    const go = (to: number): void => { const n = rows[Math.max(0, Math.min(rows.length - 1, to))]; if (n) focusRow(n.key); };
    if ((ev.key === 'ArrowUp' || ev.key === 'ArrowDown') && ev.ctrlKey === true) {
      ev.preventDefault();
      if (mod && r.group !== undefined && r.index !== undefined) {
        if (r.group === 'subsystem') return;                    // a subsystem sits in the slot of its kind: nothing to move, no success, no focus change
        const to = slotKey(r.group, ev.key === 'ArrowUp' ? r.index - 1 : r.index + 1);
        const ok = await act(e.nudge(r.group, r.index, ev.key === 'ArrowUp' ? 'up' : 'down'));
        focusRow(ok && rows.some((x) => x.key === to) ? to : r.key);
      }
      return;
    }
    switch (ev.key) {
      case 'ArrowDown': ev.preventDefault(); go(at + 1); break;
      case 'ArrowUp': ev.preventDefault(); go(at - 1); break;
      case 'Home': ev.preventDefault(); go(0); break;
      case 'End': ev.preventDefault(); go(rows.length - 1); break;
      case 'Enter': ev.preventDefault(); activate(r); break;
      case 'Delete': case 'Backspace': {
        ev.preventDefault();
        const keep = selKey;
        let ok = false;
        if (mod && r.group !== undefined && r.index !== undefined) ok = await act(e.removeModule(r.group, r.index));
        else if (r.drone !== undefined) ok = await act(e.setDrone(r.drone, { quantity: 0 }));
        else if (r.cargo !== undefined) ok = await act(e.setCargo(r.cargo, 0));
        if (ok) { if (!rows.some((x) => x.key === keep)) go(Math.min(at, rows.length - 1)); else focusRow(keep); }
        break;
      }
      default:
        if ((ev.key === 'h' || ev.key === 'H') && ev.ctrlKey === true && mod && r.group !== undefined && r.index !== undefined) {
          ev.preventDefault();
          await act(e.setState(r.group, r.index, mod.state === 'overheat' ? 'online' : 'overheat'));
        }
    }
  }

  // ---- builders ---------------------------------------------------------------------------------------------------------------------------------
  const btn = (label: string, run: () => void, cls: string[] = ['fm-btn', 'is-sm'], attrs: Record<string, string | boolean | undefined> = {}): HTMLElement => {
    const b = el(doc, 'button', { cls, attrs, text: label });
    b.addEventListener('click', run);
    return b;
  };
  const badge = (tone: 'own' | 'warn' | 'ok' | 'bad' | null, icon: string, text: string, untrusted = false): HTMLElement => {
    const b = el(doc, 'span', { cls: 'fm-bdg', attrs: { 'data-tone': tone } }, el(doc, 'i', { attrs: { 'aria-hidden': true }, text: icon }));
    if (!untrusted) b.appendChild(doc.createTextNode(text));
    else { const s = el(doc, 'span'); setUntrusted(s, text); b.appendChild(s); }
    return b;
  };

  function buildEmpty(state: 'empty' | 'opening' | 'notEft', message: string): HTMLElement {
    const notEft = state === 'notEft';
    const pick = !notEft && state === 'empty' && opts.pick !== undefined ? opts.pick : null;          // Pick ship opens the hull picker
    const acts = notEft ? [el(doc, 'div', { cls: 'fm-acts' }, btn(t('fm.im.1.title'), () => { void app.importOpen(); }, ['fm-btn']))]
      : pick === null ? [] : [el(doc, 'div', { cls: 'fm-acts' }, btn(t('fm.ed.1.act.pick'), () => { pick.open(); }, ['fm-btn', 'is-pri']))];
    return el(doc, 'div', { cls: 'fm-empty', attrs: { role: notEft ? 'alert' : 'status' } },
      el(doc, 'h3', { text: notEft ? L.ed7Title : L.ed1Title }), el(doc, 'p', { text: pick === null ? message : t('fm.ed.1') }), ...acts);
  }

  function buildHeader(e: Editor): HTMLElement {
    const d = e.doc()!;
    const row = app.editorRow();
    const name = el(doc, 'span', { cls: 'fm-ed-name' });
    setUntrusted(name, d.name);
    const kids: Array<HTMLElement | null> = [el(doc, 'span', { cls: 'fm-ed-ship', text: hullName() }), name];
    if (d.source === 'draft') kids.push(badge('own', L.iconDraft, t('fm.bd.draft')));
    if (row?.badges.some((b) => b.kind === 'baseChanged')) kids.push(badge('warn', L.iconBase, t('fm.bd.baseChanged')));
    const p = row?.provenance;
    if (d.source === 'community' || (p?.sourceName !== undefined && d.source !== 'draft')) kids.push(badge(null, L.iconSource, sourceLabel(p?.sourceName) ?? t('fm.tr.community'), true));
    else if (d.source === 'esi') kids.push(badge(null, L.iconSource, t('fm.bd.source.game')));
    const tab = (id: 'ring' | 'list', label: string): HTMLElement =>
      btn(label, () => { if (view !== id) { view = id; sigs.delete('body'); sigs.delete('header'); render(); } }, ['fm-tab'], { role: 'tab', 'aria-selected': view === id });
    kids.push(el(doc, 'div', { cls: 'fm-tabs', attrs: { role: 'tablist', 'aria-label': L.tabsLabel } }, tab('ring', L.ring), tab('list', L.list)));
    modulesBtn = btn(L.modules, () => { if (browser) closeBrowser(false); else openBrowser(); }, ['fm-btn', 'is-sm'], { 'aria-expanded': browser !== null });
    const who = opts.solver?.target() ?? null;
    // the pilot buttons are cut with an ellipsis when the header is narrow (the whole text is the tooltip); Modules and Copy EFT keep their place at the right
    const solve = who === null ? [] : (['refit', 'downgrade'] as const).map((k) => { const label = cleanLine(t(k === 'refit' ? 'fm.sv.title.fix' : 'fm.sv.title.downgrade', { name: who.name })); return btn(label, () => opts.solver!.open(k), ['fm-btn', 'is-sm'], { title: label }); });
    const conv = who === null || opts.solver?.convert === undefined ? [] : [(() => { const label = cleanLine(t('fm.mn.convert', { name: who.name })); return btn(label, () => opts.solver!.convert!(), ['fm-btn', 'is-sm'], { title: label }); })()];
    // Save to game stands last, after Copy EFT; its click event goes to the dialog, which opens only for the user's own (trusted) click.
    const saveGame = opts.saveGame;
    const toGame = saveGame === undefined ? [] : [(() => { const b = el(doc, 'button', { cls: ['fm-btn', 'is-sm'], text: t('fm.sg.1.act.save') }); b.addEventListener('click', (ev) => { saveGame.open(ev); }); return b; })()];
    kids.push(el(doc, 'div', { cls: 'fm-ed-tools' }, ...solve, ...conv, modulesBtn, btn(L.copyEft, () => { void copyEft(); }), ...toGame));
    return el(doc, 'header', { cls: 'fm-ed-h' }, ...kids);
  }

  const letterOf = (g: SlotGroup): string => L.letters[g];
  /** A ring slot and its list row light together while either is hovered or focused (hover and focus are tracked apart, so one leaving does not dim the other). */
  function applyHot(): void {
    const on = (k: string): boolean => k === hoverKey || k === focusKey;
    for (const [k, e] of ringEls) e.classList.toggle('is-hot', on(k));
    for (const r of rows) r.el.classList.toggle('is-hot', on(r.key));
  }
  /** One name tip at a time, on the ring slot entered or focused last, placed by tipplace.ts off every neighbour (or, on a crowded stage, where it covers the least); only a stage too small for it shows no tip (the lit list row names the slot). */
  function applyTip(): void {
    for (const e of ringEls.values()) e.classList.remove('is-tip');
    const s = tipKey === null ? undefined : ringEls.get(tipKey);
    const nm = s?.querySelector<HTMLElement>('.fm-slot-nm') ?? null;
    if (s === undefined || nm === null) return;
    s.classList.add('is-tip');
    const ring = s.parentElement, stage = ring?.parentElement ?? null;
    const rb = ring?.getBoundingClientRect();
    if (ring === null || stage === null || rb === undefined || rb.width === 0) return;      // no layout (a hidden page): the tip keeps its default place
    const box = (e: Element, w?: number): Box => { const b = e.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, ...(w === undefined ? {} : { w }) }; };
    const nb = nm.getBoundingClientRect();
    const others = [...ringEls.values()].filter((x) => x !== s).map((x) => box(x, x.classList.contains('is-empty') ? 0.5 : 3));
    for (const sel of ['.fm-hull-pick', '.fm-ohbar']) { const e = stage.querySelector(sel); if (e !== null) others.push(box(e, 30)); }
    const labels = [...ring.querySelectorAll('.fm-tier-l')].filter((e) => getComputedStyle(e).display !== 'none').map((e) => box(e));
    const p = placeTip({ slot: box(s), tip: { w: nb.width, h: nb.height }, stage: box(stage), avoid: others, soft: labels, angle: angleOf.get(tipKey!) ?? 0, maxGap: Math.max(12, 0.08 * rb.width) });
    if (!p.show) { s.classList.remove('is-tip'); return; }
    setStyle(nm, { '--tx': `${p.tx.toFixed(1)}px`, '--ty': `${p.ty.toFixed(1)}px` });
  }
  function setHover(key: string, on: boolean): void { if (on) { hoverKey = key; tipKey = key; revealRow(key); } else if (hoverKey === key) { hoverKey = null; if (tipKey === key) tipKey = focusKey; } applyHot(); applyTip(); }
  function setFocus(key: string, on: boolean): void { if (on) { focusKey = key; tipKey = key; } else if (focusKey === key) { focusKey = null; if (tipKey === key) tipKey = hoverKey; } applyHot(); applyTip(); }
  const markerOf = (name: string): string => markers.get(name) ?? name.slice(0, 3).toUpperCase();
  function stateCell(s: SlotView['state']): HTMLElement {
    const glyph = s === 'online' ? L.gOnline : s === 'overheat' ? L.gOverheat : L.gOffline;
    const word = s === 'online' ? L.online : s === 'overheat' ? L.overheated : L.offline;
    return el(doc, 'span', { cls: 'fm-sls', attrs: { 'data-state': s === 'offline' ? undefined : s } },
      el(doc, 'span', { attrs: { 'aria-hidden': true }, text: glyph }), el(doc, 'span', { cls: 'fm-sr-only', text: word }));
  }
  /**
   * The module icon over a chip (the marker text stays underneath: it is what shows until the icon has loaded, and for good when it fails, offline or with the grant denied).
   * The img is absolute and invisible until it has loaded (is-pic on it and on its chip), so the chip never changes size. A failed id is not asked again this session.
   * `pic.img` goes into the chip as a child (before anything that must paint above it); `pic.bind(chip)` then tells the picture which chip it sits on.
   */
  function iconPic(typeId: number, lazy: boolean): { img: HTMLElement | null; bind(chip: HTMLElement): void } {
    const src = iconUrl(typeId);
    if (src === null || !images.has() || pictures.iconDown.has(typeId)) return { img: null, bind() { /* no icon */ } };
    let chip: HTMLElement | null = null;
    const shown = (): void => { img.classList.add('is-pic'); chip?.classList.add('is-pic'); };
    const img = image(doc, {
      cls: 'fm-mico', src, lazy,
      onLoad: () => { pictures.iconOk.add(typeId); shown(); },
      onError: () => { pictures.iconDown.add(typeId); pictures.iconOk.delete(typeId); img.remove(); chip?.classList.remove('is-pic'); },
    });
    if (pictures.iconOk.has(typeId)) img.classList.add('is-pic');   // seen loading this session: the browser has it, so a rebuild shows it at once, no flash of initials
    return { img, bind(c) { chip = c; if (img.classList.contains('is-pic')) c.classList.add('is-pic'); } };
  }
  function slotRow(r: Omit<RowRef, 'el'>, o: { tier?: 'h' | 'm' | 'l' | 'r' | 'd' | 's'; empty?: boolean; bad?: boolean; letter: string; icon?: number; body: HTMLElement[]; tail?: HTMLElement; chg?: HTMLElement | null }): RowRef {
    const pic = o.icon === undefined ? null : iconPic(o.icon, true);
    const chip = el(doc, 'span', { cls: 'fm-sli', attrs: { 'aria-hidden': true }, text: o.letter }, pic?.img, o.chg);
    pic?.bind(chip);
    const e = el(doc, 'div', {
      cls: ['fm-slr', o.empty === true && 'is-empty', o.bad === true && 'is-bad'],
      attrs: { 'data-tier': o.tier, role: 'option', tabindex: -1, 'aria-selected': false },
    }, chip, el(doc, 'div', { cls: 'fm-slb' }, ...o.body), o.tail);
    const ref: RowRef = { ...r, el: e };
    e.addEventListener('focus', () => { selKey = ref.key; applySel(); });
    e.addEventListener('click', () => activate(ref));
    for (const [ev, on] of [['mouseenter', true], ['mouseleave', false]] as const) e.addEventListener(ev, () => setHover(ref.key, on));
    for (const [ev, on] of [['focus', true], ['blur', false]] as const) e.addEventListener(ev, () => setFocus(ref.key, on));
    return ref;
  }
  const head = (label: string, right: string | null, tier?: 'h' | 'm' | 'l' | 'r' | 'd' | 's'): HTMLElement =>
    el(doc, 'div', { cls: 'fm-slg', attrs: { 'data-tier': tier, role: 'presentation' } }, el(doc, 'span', { text: label }), right === null ? null : el(doc, 'span', { text: right }));

  /**
   * The kinds a strategic cruiser still lacks, flagged on the ring and in the list. A hull with no subsystem at all is not flagged slot by slot (the engine's check is skipped
   * for a hull with nothing fitted, and the board draws it plain); the markers come once a subsystem is fitted, as on the board.
   */
  const flaggedKinds = (set: SubsystemSet<SlotView>): Set<SubsystemKind> => new Set(set.slots.some((s) => s.module !== null) || set.extras.length > 0 ? set.missing : []);
  /** The list rows of a strategic cruiser's Subsystems group: one row per kind in the game order, each starting with the group name; the extras (no slot) follow, flagged. */
  function subsystemRows(set: SubsystemSet<SlotView>, cap: number | null, bad: Set<string>, kids: HTMLElement[], refs: RowRef[]): void {
    const flag = flaggedKinds(set);
    const filled = set.slots.filter((s) => s.module !== null).length + set.extras.length;      // every subsystem the engine counts, extras included
    kids.push(head(L.groups.subsystem, cap === null ? String(filled) : `${filled} / ${cap}`, 's'));
    const add = (ref: RowRef): void => { refs.push(ref); kids.push(ref.el); };
    const extrasOf = (kind: SubsystemKind | null): SlotView[] => set.extras.filter((x) => x.subKind === kind);
    const placed = new Set<SlotView>();
    for (const s of set.slots) {
      const key = slotKey('subsystem', s.index);
      const m = s.module;
      if (m === null) {
        const body = [el(doc, 'div', { cls: 'fm-sln', text: emptyText(s.kind) })];
        if (flag.has(s.kind)) body.push(el(doc, 'div', { cls: 'fm-slc' }, badge('bad', L.iconBad, missingText(s.kind))));
        add(slotRow({ key, group: 'subsystem', index: s.index }, { tier: 's', empty: true, bad: flag.has(s.kind), letter: kindCode(s.kind), body }));
      } else {
        const mine = extrasOf(s.kind);
        mine.forEach((x) => placed.add(x));
        add(subsystemRow(key, m, s.kind, bad.has(key), mine));
      }
    }
    // an extra of a kind with no slot module (cannot happen once the slots are placed) sits on the first filled row, so none is hidden
    const stray = set.extras.filter((x) => !placed.has(x));
    if (stray.length > 0) { const first = refs.find((r) => r.group === 'subsystem' && !r.el.classList.contains('is-empty')); if (first) for (const x of stray) first.el.querySelector('.fm-slb')?.appendChild(extraNote(x, null)); }
  }
  /** The note of an extra subsystem on its group's row: the rule, the module's name and a Remove action. The click never activates the row. */
  function extraNote(x: SlotView, kind: SubsystemKind | null): HTMLElement {
    const full = (kind === null ? '' : `${extraText(kind)}. `) + extraNameText(x.name);
    const note = el(doc, 'div', { cls: 'fm-slc', attrs: { title: full } }, el(doc, 'span', { text: full + ' ' }));
    const b = btn(removeText(), () => { const e = ed(); if (e !== null) void act(e.removeModule('subsystem', x.index)); }, ['fm-btn', 'is-sm'], { 'aria-label': removeLabel(x.name) });
    b.addEventListener('click', (ev) => ev.stopPropagation());
    note.appendChild(b);
    return note;
  }
  function subsystemRow(key: string, m: SlotView, kind: SubsystemKind | null, bad: boolean, extras: SlotView[]): RowRef {
    const text = kind === null ? m.name : filledText(kind, m.name);
    const body = [el(doc, 'div', { cls: 'fm-sln', text, attrs: { title: text } }), ...extras.map((x) => extraNote(x, kind))];
    return slotRow({ key, group: 'subsystem', index: m.index }, { tier: 's', bad, letter: markerOf(m.name), icon: m.typeId, body, tail: stateCell(m.state) });
  }

  /**
   * A missing or an extra subsystem (the "Core subsystem missing" row, the "second Defensive" row) can sit below the fold of a short list: when such a problem appears, the list scrolls
   * to its first row (the list itself, never the page). The problem is also a rail line and a status line, so the row is never the only carrier.
   */
  let subProblem = ''; let bodyDoc = '';
  function showSubsystemProblem(e: Editor): void {
    const set = e.subsystems();
    const keys = set === null ? [] : [...set.slots.filter((s) => s.module === null && flaggedKinds(set).has(s.kind)).map((s) => slotKey('subsystem', s.index)), ...set.extras.map((m) => slotKey('subsystem', m.subKind === null ? m.index : subsystemIndex(m.subKind)))];
    const sig = keys.join('|');
    if (sig === subProblem) return;
    subProblem = sig;
    if (keys.length > 0) revealRow(keys[0]!, true);
  }

  function buildList(e: Editor): { box: HTMLElement; refs: RowRef[] } {
    const d = e.doc()!;
    const slots = e.slots();
    const ev = e.numbers().evaluation;
    const bad = badKeys(ev, slots);
    const refs: RowRef[] = [];
    const kids: HTMLElement[] = [];
    for (const g of GROUPS) {
      const mods = slots.filter((m) => m.group === g);
      const cap = ev?.resources.slots[g]?.capacity ?? 0;
      const n = Math.max(cap, ...mods.map((m) => m.index + 1), 0);
      if (n === 0) continue;
      const subs = g === 'subsystem' ? e.subsystems() : null;
      if (subs !== null) { subsystemRows(subs, ev !== null && cap > 0 ? cap : null, bad, kids, refs); continue; }
      kids.push(head(L.groups[g], ev && cap > 0 ? `${mods.length} / ${cap}` : String(mods.length), TIER[g]));
      for (let i = 0; i < n; i++) {
        const m = mods.find((x) => x.index === i);
        const key = slotKey(g, i);
        if (!m) {
          const ref = slotRow({ key, group: g, index: i }, { tier: TIER[g], empty: true, letter: letterOf(g), body: [el(doc, 'div', { cls: 'fm-sln', text: fill(L.emptySlot, { slot: L.slotWord[g] }) })] });
          refs.push(ref); kids.push(ref.el);
          continue;
        }
        const noCharge = m.chargeTypeId === undefined && canTakeCharge(m);                                  // a launcher or turret with nothing loaded says so
        const body = [noCharge ? el(doc, 'div', { cls: 'fm-sln', attrs: { title: m.name } }, `${m.name} `, el(doc, 'span', { cls: 'fm-muted', text: L.noCharge }))
          : el(doc, 'div', { cls: 'fm-sln', text: m.name, attrs: { title: m.name } })];                  // a long name is cut at the end: the tooltip carries it whole, tier included
        if (m.chargeTypeId !== undefined) body.push(el(doc, 'div', { cls: 'fm-slc', text: `${L.chargeArrow}${nameOf(m.chargeTypeId)}` }));
        else if (noCharge) body.push(el(doc, 'div', { cls: ['fm-slc', 'fm-muted'], text: `${L.chargeArrow}${L.noChargeLine}` }));
        if (m.mutated) body.push(el(doc, 'div', { cls: 'fm-slc' }, badge('warn', L.iconWarn, t('fm.bd.mutated')), ' ', m.note ?? t('fm.ed.18')));
        const ref = slotRow({ key, group: g, index: i }, { tier: TIER[g], bad: bad.has(key), letter: markerOf(m.name), icon: m.typeId, body, tail: stateCell(m.state), chg: chargeBox(m, false) });
        refs.push(ref); kids.push(ref.el);
      }
    }
    if (d.fit.drones.length > 0) {
      const bw = ev?.resources.droneBandwidth;
      kids.push(head(L.drones, bw ? `${formatNumber(bw.used)} / ${formatNumber(bw.capacity, 'Mbit/s')}` : null, 'd'));
      for (const dr of d.fit.drones) {
        const state = dr.active > 0 ? fill(L.activeOf, { active: dr.active, n: dr.quantity }) : L.inBay;
        const ref = slotRow({ key: `drone:${dr.typeId}`, drone: dr.typeId }, {
          tier: 'd', letter: L.letters.drone, body: [el(doc, 'div', { cls: 'fm-sln', text: nameOf(dr.typeId) }), el(doc, 'div', { cls: 'fm-slc', text: state })],
          tail: el(doc, 'span', { cls: 'fm-q', text: `${L.times}${formatNumber(dr.quantity)}` }),
        });
        refs.push(ref); kids.push(ref.el);
      }
    }
    if (d.fit.cargo.length > 0) {
      kids.push(head(L.cargo, null));
      for (const c of d.fit.cargo) {
        const ref = slotRow({ key: `cargo:${c.typeId}`, cargo: c.typeId }, {
          letter: L.letters.cargo, body: [el(doc, 'div', { cls: 'fm-sln', text: nameOf(c.typeId) })], tail: el(doc, 'span', { cls: 'fm-q', text: `${L.times}${formatNumber(c.quantity)}` }),
        });
        refs.push(ref); kids.push(ref.el);
      }
    }
    const box = el(doc, 'div', { cls: 'fm-sl', attrs: { role: 'listbox', 'aria-label': L.slots } }, ...kids);
    box.addEventListener('keydown', (ev) => { void onListKey(ev); });
    return { box, refs };
  }

  /** The accessible name of a slot: the module, its charge, its state, and that it does not fit. */
  function slotName(m: SlotView, over: boolean): string {
    const parts = [m.name];
    if (m.chargeTypeId !== undefined) parts.push(nameOf(m.chargeTypeId)); else if (canTakeCharge(m)) parts.push(L.noCharge);
    if (m.state === 'overheat') parts.push(L.overheated); else if (m.state === 'offline') parts.push(L.offline);
    if (over) parts.push(t('fm.bd.doesNotFit').toLowerCase());
    return parts.join(', ');
  }
  const rebuildBody = (): void => { sigs.delete('body'); render(); };
  /** The picture in the ring centre: the faction silhouette (default) or, on request, the game render in a round crop; the generic star for a hull with no usable picture. A picture that fails is remembered and the view is built again without it. */
  function buildHull(hullId: number | undefined): HTMLElement | SVGElement {
    const star = (): SVGElement => svg(doc, { viewBox: '0 0 100 120', cls: 'fm-hullsvg' }, [
      { d: 'M50 4 62 40 86 54 70 70 66 110 50 98 34 110 30 70 14 54 38 40Z', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.5' },
      { d: 'M50 30v60', stroke: 'currentColor', 'stroke-width': '1.5' },
    ]);
    if (!validTypeId(hullId)) return star();
    const render = hullMode === 'render' && images.has() && !pictures.renderDown.has(hullId) ? renderUrl(hullId) : null;
    if (render !== null) {
      return el(doc, 'span', { cls: 'fm-hull' }, image(doc, { cls: ['fm-hull-img', 'is-render'], src: render,
        onError: () => { pictures.renderDown.add(hullId); liveText = liveText === L.hullRenderDown ? `${L.hullRenderDown}\u00a0` : L.hullRenderDown; rebuildBody(); } }));   // a second failure changes the text, so the region announces it again
    }
    if (hullIdx === undefined) return el(doc, 'span', { cls: 'fm-hull' });         // the index is still being read: nothing yet (the silhouette follows)
    const faction = hullIdx?.[String(hullId)];
    const sil = silhouetteUrl(hullId);
    if (sil === null || pictures.silhouetteDown.has(hullId) || (hullIdx !== null && faction === undefined)) return star();
    const img = image(doc, { cls: ['fm-hull-img', 'is-sil'], src: sil, onError: () => { pictures.silhouetteDown.add(hullId); rebuildBody(); } });
    if (faction !== undefined && DATA_VALUES['data-faction']!.includes(faction)) setAttrs(img, { 'data-faction': faction });
    return el(doc, 'span', { cls: 'fm-hull' }, img);
  }
  /** The choice between the silhouette and the game render: a two-part switch above the ring (it moves with the ring), with a quiet line above it when the render could not be had. The choice is kept in the page's storage. */
  function buildHullPick(hullId: number | undefined): HTMLElement | null {
    if (!validTypeId(hullId)) return null;
    const part = (mode: HullMode, label: string): HTMLElement => btn(label, () => {
      if (mode === 'render' && !images.has()) {
        // One gesture: the request goes out inside this click, one at a time. Allow restarts the page (the choice is saved first, so the render shows after it);
        // declined or refused puts back what was stored before the click and leaves the silhouette.
        if (renderAsk) return;
        const before = readHullMode(store);
        renderAsk = true;
        saveHullMode(store, 'render');
        const done = (ok: boolean): void => {
          renderAsk = false;
          if (dead) return;
          if (ok && images.has()) { hullMode = 'render'; imagesNote = false; pictures.renderDown.delete(hullId); }
          else { saveHullMode(store, before); imagesNote = true; }
          rebuildBody();
        };
        void images.request().then((a) => done(a === 'granted'), () => done(false));
        return;
      }
      if (mode === 'silhouette' && imagesNote) { imagesNote = false; if (hullMode === mode) { rebuildBody(); return; } }
      if (hullMode === mode) {
        if (mode === 'render' && pictures.renderDown.has(hullId)) { pictures.renderDown.delete(hullId); rebuildBody(); }     // the pressed Render asks again in place
        return;
      }
      hullMode = mode;
      imagesNote = false;
      saveHullMode(store, hullMode);
      if (mode === 'render') pictures.renderDown.delete(hullId);        // asked again: the network may be back
      rebuildBody();
    }, mode === 'render' && hullMode === 'render' && pictures.renderDown.has(hullId) ? ['fm-hull-mode', 'is-down'] : ['fm-hull-mode'], { type: 'button', 'data-mode': mode, 'aria-pressed': hullMode === mode });
    const note = imagesNote && !images.has() ? el(doc, 'span', { cls: 'fm-hull-note', text: L.imagesNeedAllow })
      : hullMode === 'render' && pictures.renderDown.has(hullId) ? el(doc, 'span', { cls: 'fm-hull-note', text: L.hullRenderDown }) : null;
    return el(doc, 'div', { cls: 'fm-hull-pick' }, note, el(doc, 'div', { cls: 'fm-hull-seg', attrs: { role: 'group', 'aria-label': L.hullPick } }, part('silhouette', L.hullSil), part('render', L.hullRender)));
  }
  function buildRing(e: Editor): HTMLElement {
    const slots = e.slots();
    const ev = e.numbers().evaluation;
    const bad = badKeys(ev, slots);
    ringEls.clear(); ringOrder = []; angleOf.clear(); tipKey = hoverKey ?? focusKey;
    const count = (g: RingGroup): number => { const mods = slots.filter((m) => m.group === g); return Math.max(ev?.resources.slots[g]?.capacity ?? 0, ...mods.map((m) => m.index + 1), 0); };
    const subs = e.subsystems();
    const lay = ringLayout({ high: count('high'), mid: count('mid'), low: count('low'), rig: count('rig') }, subs === null ? 0 : SUBSYSTEM_SLOTS);
    const sizes: Record<string, string> = {};
    if (lay.main < MAIN_BOX) sizes['--fm-sk'] = String(Math.round(lay.main * 10000) / 10000);
    const ring = el(doc, 'div', { cls: lay.main < MAIN_BOX ? ['fm-ring', 'is-dense'] : 'fm-ring', attrs: { role: 'group', 'aria-label': L.ring }, style: sizes },
      el(doc, 'span', { cls: 'fm-ring-cap' }), el(doc, 'span', { cls: 'fm-ring-disc' }), buildHull(e.doc()?.fit.hullTypeId), buildHullPick(e.doc()?.fit.hullTypeId));
    const addSlot = (key: string, a: number, o: { tier: 'h' | 'm' | 'l' | 'r' | 's'; m: SlotView | undefined; label: string; text: string; bad: boolean; tip: boolean }): void => {
      const m = o.m;
      angleOf.set(key, a);
      const pic = m ? iconPic(m.typeId, false) : null;
      const s = el(doc, 'span', {
        cls: ['fm-slot', !m && 'is-empty', m?.state === 'offline' && 'is-off', m?.state === 'overheat' && 'is-oh', o.bad && 'is-bad'],
        attrs: { 'data-tier': o.tier, role: 'button', tabindex: -1, 'aria-label': o.label }, style: { '--a': `${a}deg` }, text: o.text,
      }, pic?.img, chargeBox(m, lay.main >= MAIN_BOX),
      o.tip ? el(doc, 'span', { cls: 'fm-slot-nm', attrs: { 'aria-hidden': true }, text: o.label }) : null);
      pic?.bind(s);
      ringEls.set(key, s); ringOrder.push(key); ring.appendChild(s);
      const open = (): void => { const r = rows.find((x) => x.key === key); if (r) activate(r, true); };
      s.addEventListener('click', open);
      s.addEventListener('keydown', (ev) => {
        const at = ringOrder.indexOf(key);
        const to = ev.key === 'ArrowRight' || ev.key === 'ArrowDown' ? ringOrder[(at + 1) % ringOrder.length] : ev.key === 'ArrowLeft' || ev.key === 'ArrowUp' ? ringOrder[(at - 1 + ringOrder.length) % ringOrder.length]
          : ev.key === 'Home' ? ringOrder[0] : ev.key === 'End' ? ringOrder[ringOrder.length - 1] : undefined;
        if (to !== undefined) { ev.preventDefault(); ringEls.get(to)?.focus(); return; }
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); }
      });
      for (const [evn, on] of [['mouseenter', true], ['mouseleave', false]] as const) s.addEventListener(evn, () => setHover(key, on));
      s.addEventListener('focus', () => {
        ringKey = key; applyRingTab(); setFocus(key, true);
        revealRow(key);
      });
      s.addEventListener('blur', () => setFocus(key, false));
    };
    for (const g of RING_GROUPS) {
      const mods = slots.filter((m) => m.group === g);
      const n = count(g);
      if (n === 0) continue;
      for (let i = 0; i < n; i++) {
        const m = mods.find((x) => x.index === i);
        const key = slotKey(g, i);
        addSlot(key, lay.angles[g][i]!, { tier: TIER[g] as 'h' | 'm' | 'l' | 'r', m, label: m ? slotName(m, bad.has(key)) : fill(L.emptySlot, { slot: L.slotWord[g] }), text: m ? markerOf(m.name) : L.gEmpty, bad: m !== undefined && bad.has(key), tip: m !== undefined });
      }
      ring.appendChild(el(doc, 'span', { cls: 'fm-tier-l', attrs: { 'data-tier': TIER[g], 'aria-hidden': true }, style: { '--a': `${lay.labels[g] ?? 0}deg` }, text: L.tiers[g] }));
    }
    if (subs !== null && lay.sub !== undefined) {         // a strategic cruiser: the four subsystem slots on the left arc, Core on top; an empty one shows its group code
      const flag = flaggedKinds(subs);
      const badMods = badKeys(ev, slots);
      for (const s of subs.slots) {
        const key = slotKey('subsystem', s.index);
        const m = s.module ?? undefined;
        const bad = m === undefined ? flag.has(s.kind) : badMods.has(key);
        const label = m ? filledText(s.kind, slotName(m, bad)) : bad ? `${emptyText(s.kind)}, ${missingText(s.kind)}` : emptyText(s.kind);
        addSlot(key, lay.sub[s.index]!, { tier: 's', m, label, text: m ? markerOf(m.name) : kindCode(s.kind), bad, tip: true });
      }
      ring.appendChild(el(doc, 'span', { cls: 'fm-tier-l', attrs: { 'data-tier': 's', 'aria-hidden': true }, style: { '--a': `${lay.subLabel ?? 270}deg` }, text: t('fm.ring.sub.label') }));
    }
    applyRingTab();
    return ring;
  }
  function buildOverheatBar(e: Editor): HTMLElement {
    const slots = e.slots();
    const state = (gs: readonly SlotGroup[]): { pressed: boolean; disabled: boolean } => {
      const oh = slots.filter((m) => gs.includes(m.group) && canOverheat(m));
      return { pressed: oh.length > 0 && oh.every((m) => m.state === 'overheat'), disabled: oh.length === 0 };
    };
    const chip = (label: string, gs: readonly SlotGroup[]): HTMLElement => {
      const s = state(gs);
      const b = el(doc, 'button', { cls: 'fm-ohchip', attrs: { 'aria-pressed': s.pressed, 'aria-disabled': s.disabled ? true : undefined }, text: label });
      b.addEventListener('click', () => { if (!s.disabled) void overheat(gs, !s.pressed); });
      return b;
    };
    return el(doc, 'div', { cls: 'fm-ohbar', attrs: { role: 'toolbar', 'aria-label': L.overheatBar } }, el(doc, 'span', { text: L.overheatTitle }),
      chip(L.all, ['high', 'mid', 'low']), chip(L.groups.high.split(' ')[0]!, ['high']), chip(L.groups.mid.split(' ')[0]!, ['mid']), chip(L.groups.low.split(' ')[0]!, ['low']));
  }

  function buildBody(e: Editor): HTMLElement {
    const built = buildList(e);
    rows = built.refs; listBox = built.box;
    applySel();
    ringEls.clear(); ringOrder = [];
    const inner = view === 'list' ? el(doc, 'div', { cls: ['fm-ed-b', 'is-list'] }, built.box)
      : el(doc, 'div', { cls: 'fm-ed-b' }, el(doc, 'div', { cls: 'fm-stage' }, buildRing(e), buildOverheatBar(e)), built.box);
    const out = el(doc, 'div', { cls: 'fm-ed-bw' }, inner);
    applyHot();
    return out;
  }

  function buildBanner(text: string, tone: 'own' | 'warn', extra: HTMLElement[] = []): HTMLElement {
    return el(doc, 'div', { cls: 'fm-banner', attrs: { 'data-tone': tone, role: 'status' } }, el(doc, 'p', { text }), ...extra);
  }
  /** The engine's parse warnings, one banner holding the list (no text of its own); untrusted sentences, drawn like an unresolved line. */
  function buildWarnings(lines: string[]): HTMLElement {
    const items = lines.map((w) => { const span = el(doc, 'span'); setUntrusted(span, w); return el(doc, 'li', {}, el(doc, 'i', { attrs: { 'aria-hidden': true }, text: '!' }), span); });
    return el(doc, 'div', { cls: 'fm-banner', attrs: { 'data-tone': 'warn', role: 'status' } }, el(doc, 'ul', { cls: ['fm-lines', 'fm-warns'] }, ...items));
  }
  function buildToast(x: Toast): HTMLElement {
    const kids: HTMLElement[] = [el(doc, 'p', { text: x.text })];
    if (x.action) kids.push(el(doc, 'div', { cls: 'fm-acts' }, btn(x.action.label, x.action.run)));
    return el(doc, 'div', { cls: 'fm-toast', attrs: { 'data-tone': x.tone, role: 'status' } }, ...kids);
  }
  function buildUnresolved(lines: Array<{ line: string }>): HTMLElement {
    const pre = el(doc, 'pre', { cls: 'fm-eft' });
    for (const l of lines) { const m = el(doc, 'mark'); setUntrusted(m, l.line); pre.appendChild(m); pre.appendChild(doc.createTextNode('\n')); }
    return el(doc, 'div', { cls: 'fm-scroll' }, pre);
  }
  function attribution(): { text: string; url: string | null } | null {
    const p = app.editorRow()?.provenance;
    if (!p || (p.sourceName === undefined && p.author === undefined && p.license === undefined && p.sourceUrl === undefined)) return null;
    const parts = t('fm.ed.19', { source: sourceLabel(p.sourceName) ?? p.sourceUrl ?? '', author: p.author ?? '', license: p.license ?? '' })
      .split(L.separator).map((x) => x.trim()).filter((x) => x !== '' && x !== 'by' && x !== 'Source:');
    return { text: parts.join(L.separator), url: p.sourceUrl ?? null };
  }
  function buildAttribution(a: { text: string; url: string | null }): HTMLElement {
    const text = el(doc, 'span');
    setUntrusted(text, a.text);
    const kids: HTMLElement[] = [text];
    if (a.url !== null) {
      const url = el(doc, 'span', { cls: 'fm-url' });
      setUntrusted(url, a.url);
      const link = a.url;
      kids.push(url, btn(t('fm.ed.19.act.copyLink'), () => {
        const item = itemOf();
        if (item) void app.copyAttribution({ name: '', fit: item.fit, provenance: { source: 'local', ref: { kind: 'local', id: '' }, sourceUrl: link } });
      }));
    }
    return el(doc, 'footer', { cls: 'fm-attr' }, ...kids);
  }

  function buildSupport(key: NonNullable<ReturnType<typeof supportSourceOf>>): HTMLElement {
    const n = supportNote(key);
    return el(doc, 'footer', { cls: 'fm-attr' }, el(doc, 'span', { text: t(n.lead) }), el(doc, 'span', { cls: 'fm-url', text: SUPPORT_URL }), el(doc, 'span', { text: t(n.tail) }),
      btn(t(SUPPORT_ACTION), () => {
        const item = itemOf();
        if (item) void app.copyAttribution({ name: '', fit: item.fit, provenance: { source: 'local', ref: { kind: 'local', id: '' }, sourceUrl: SUPPORT_URL } });
      }));
  }

  // ---- render -----------------------------------------------------------------------------------------------------------------------------------
  function render(): void {
    if (dead) return;
    const e = ed();
    const state = e?.state() ?? 'empty';
    const doc0 = state === 'open' ? e!.doc() : null;
    const act0 = doc.activeElement as Node | null;
    const listFocus = listBox !== null && act0 !== null && listBox.contains(act0);
    const modeFocus = act0 !== null && (act0 as HTMLElement).classList?.contains('fm-hull-mode') ? ((act0 as HTMLElement).getAttribute('data-mode') ?? null) : null;   // a rebuilt picture switch keeps the focus
    const ringFocus = act0 !== null && [...ringEls.values()].some((x) => x === act0 || x.contains(act0));

    if (!e || doc0 === null) {
      if (menu) { menu.off(); menu = null; }
      if (browser) { browser.destroy(); browser = null; }
      if (toast !== null) setToast(null);
      rows = []; listBox = null; modulesBtn = null; subProblem = ''; strip.setFit(null);
      for (const s of SECTIONS) if (s !== 'empty') { sigs.delete(s); put(s, null); }
      section('empty', `${state}|${e?.message() ?? ''}`, () => buildEmpty(state === 'open' ? 'empty' : state, e?.message() ?? t('fm.ed.1.empty')));
      return;
    }
    put('empty', null); sigs.delete('empty');
    if (toast !== null && toast.rowId !== doc0.rowId) setToast(null);          // a notice about one fit does not stand over another
    const slots = e.slots();
    markers = markersOf(slots.map((m) => m.name));
    const nums = e.numbers();
    wantNames([doc0.fit.hullTypeId, ...slots.flatMap((m) => (m.chargeTypeId === undefined ? [m.typeId] : [m.typeId, m.chargeTypeId])), ...doc0.fit.drones.map((x) => x.typeId), ...doc0.fit.cargo.map((x) => x.typeId)]);
    strip.setFit(doc0.fit, doc0.rowId);
    const row = app.editorRow();
    const baseChanged = row?.badges.some((b) => b.kind === 'baseChanged') === true;
    const attr = attribution();
    if (announce && nums.state === 'shown') { liveText = e.summary() ?? ''; announce = false; }

    section('header', JSON.stringify([hullName(), doc0.name, doc0.source, baseChanged, row?.provenance.sourceName ?? null, view, browser !== null, opts.solver?.target()?.name ?? null]), () => buildHeader(e));
    const isDraft = doc0.source === 'draft' && !doc0.readOnly;
    if (isDraft && doc0.draftId) askOrigin(doc0.draftId);
    const originGone = isDraft && doc0.draftId !== null && gone.get(doc0.draftId) === true;
    const reveal = opts.reveal;
    const tagOn = app.editorRow() !== null && (!doc0.readOnly || doc0.source === 'esi');
    const noTags = app.editorRow() !== null && !tagOn && doc0.readOnly;
    section('sub', `${isDraft}|${originGone}|${reveal !== undefined}`, () => (isDraft
      ? el(doc, 'div', { cls: 'fm-ed-sub' }, el(doc, 'span', { cls: 'fm-saved', text: e.banner() ?? t('fm.ed.12') }),
        reveal === undefined ? null : btn(t('fm.ed.12.show'), () => { const r = app.editorRow(); if (r !== null) reveal(r); }), originGone ? el(doc, 'span', { text: t('fm.lb.25') }) : null) : null));
    // the tags of a Local fit, a draft or an in-game fit (the overlay, no draft); the view is kept so the field keeps its text and focus while the editor draws again.
    if (tagOn) {
      tagsView ??= createTags(doc, () => pane, {
        tags: () => ed()?.tags() ?? [], key: () => ed()?.doc()?.rowId ?? '', library: () => app.tree()?.filterOptions().tags ?? [],
        set: (tags) => {
          const d = ed()?.doc(); const r = app.editorRow();
          if (d?.source === 'esi' && r !== null) { ed()?.rowChanged(r.id, { tags }); app.ops().setTags(r, tags).catch(() => { setToast({ tone: 'warn', text: t('fm.sr.11.saveFailed') }); render(); }); }
          else ed()?.setTags(tags);
        },
      });
      tagsView.update();
    }
    put('tags', tagOn ? tagsView!.el : null);
    section('notags', String(noTags), () => (noTags ? el(doc, 'div', { cls: 'fm-ed-sub' }, el(doc, 'span', { cls: 'fm-muted', text: t('fm.ed.13.notags') })) : null));
    section('ro', String(doc0.readOnly), () => (doc0.readOnly ? buildBanner(e.banner() ?? t('fm.ed.13'), 'own') : null));
    section('unr', e.unresolvedNotice() ?? '', () => { const n = e.unresolvedNotice(); return n === null ? null : buildBanner(n, 'warn'); });
    section('warn', JSON.stringify(e.warnings()), () => { const w = e.warnings(); return w.length === 0 ? null : buildWarnings(w); });
    section('base', `${baseChanged}|${doc0.draftId}`, () => (baseChanged ? buildBanner(t('fm.lb.13'), 'warn', [el(doc, 'div', { cls: 'fm-acts' },
      btn(t('fm.lb.13.act.useTheirs'), () => { void resolve('useTheirs'); }), btn(t('fm.lb.13.act.keepMine'), () => { void resolve('keepMine'); }),
      btn(t('fm.lb.13.act.keepBoth'), () => { void resolve('keepBoth'); }))]) : null));
    put('fly', stripHost);
    const capSig = GROUPS.map((g) => nums.evaluation?.resources.slots[g]?.capacity ?? 0).join(',');
    const bw = nums.evaluation?.resources.droneBandwidth;
    const bodySig = JSON.stringify([view, hullMode, imagesNote, images.has(), [...pictures.renderDown], [...pictures.silhouetteDown], slots, capSig, [...badKeys(nums.evaluation, slots)], doc0.fit.drones, doc0.fit.cargo, bw ?? null, [...names.keys()].length, slots.map((m) => canOverheat(m))]);
    if (sigs.get('body') !== bodySig) {
      sigs.set('body', bodySig);
      const keepTop = listBox !== null && bodyDoc === doc0.rowId ? listBox.scrollTop : 0;       // the list is built again on every change: it keeps its place for the same fit
      bodyDoc = doc0.rowId;
      put('body', buildBody(e));
      if (listBox !== null && keepTop > 0) listBox.scrollTop = keepTop;
      showSubsystemProblem(e);
      if (listFocus) focusRow(selKey);
      else if (ringFocus) focusRing(ringKey);
      else if (modeFocus !== null) pane.querySelector<HTMLElement>(`.fm-hull-mode[data-mode="${modeFocus}"]`)?.focus();
      applyTip();
    }
    section('eft', JSON.stringify(doc0.unresolved), () => (doc0.unresolved.length === 0 ? null : buildUnresolved(doc0.unresolved)));
    section('toast', JSON.stringify(toast === null ? null : [toast.tone, toast.text, toast.action?.label ?? null]), () => (toast === null ? null : buildToast(toast)));
    section('attr', JSON.stringify(attr), () => (attr === null ? null : buildAttribution(attr)));
    const supportKey = attr === null ? null : supportSourceOf(row?.provenance);
    section('support', String(supportKey), () => (supportKey === null ? null : buildSupport(supportKey)));
    if (liveEl.textContent !== liveText) liveEl.textContent = liveText;
    put('live', liveEl);
    if (!rows.some((r) => r.key === selKey)) applySel();
  }

  // Escape closes the menu (menus.ts handles its own) and then the browser, and returns focus to the opener.
  root.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && browser !== null && menu === null) { ev.preventDefault(); setToast(null); closeBrowser(true); }
  });
  const unsubSolver: Array<() => void> = [];
  if (opts.solver !== undefined) {                                    // the shown character changes with the Skills choice and Fly as, which do not notify the app
    const again = (): void => { sigs.delete('header'); render(); };
    unsubSolver.push(app.skills().onChange(again), app.flyas().onChange(again));
  }
  const unsub = app.subscribe(() => {
    const open = ed()?.state() === 'open';
    if (!open && menu) closeMenu(false);
    render();
    watch();
  });
  render();
  watch();

  return {
    railHost,
    openBrowser: () => openBrowser(),
    destroy() {
      dead = true;
      opts.clock?.clearTimeout(toastTimer);
      unsub();
      menu?.off(); menu = null;
      for (const u of unsubSolver) u();
      stripView.destroy(); implantsCtl?.destroy(); strip.destroy();
      browser?.destroy();
      pane.remove();
      railHost.remove();
    },
  };
}
