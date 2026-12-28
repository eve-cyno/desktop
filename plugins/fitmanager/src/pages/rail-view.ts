// The stats rail: the header that always names the skill source, one block per stat group with its own Estimated or
// Not modelled flag from the engine's per-block flags  and a tooltip on hover and focus, the validity block with the violation lines,
// the resource bars of the last evaluation, and the engine states: starting, recomputing ( old numbers dimmed, never mixed with new), stopped with
// Try again, and no engine. mount() fills `host`, the rail pane the editor leaves (EditorView.railHost). The editor calls refresh() after each edit,
// because edits do not notify the app; engine state, app changes and a settling evaluation are followed by the view itself.
// The Demo flag (data-flag="demo") is drawn from the app status of a development build; a release build has no demo status and draws nothing.
import type { App } from '../app/app.js';
import type { DamagePick } from '../app/prefs.js';
import { buttonLabel, checkCustom, DAMAGE_TABS, itemsOf, nameOf, previewOf, tabOf, type DamageTab, type Shares } from '../logic/damagepick.js';
import type { EngineFit, Evaluation, StatBlock, Use } from '../engine/types.js';
import type { Numbers } from '../logic/editor.js';
import { missingSkillView } from '../logic/violations.js';
import { fmtIsk, fmtIskFull, formatNumber, MINUS, plural } from '../logic/format.js';
import type { Prices } from '../logic/prices.js';
import { t, type StringId } from '../logic/strings.js';
import { deltaRows, type DeltaRow } from '../logic/implantdelta.js';
import type { ImplantDetails } from '../logic/implantbonus.js';
import type { ImplantBonusesResult } from '../engine/types.js';
import { el, placeFloat, replace, setAttrs, type Kid } from './dom.js';
import { entriesOf, errLine, implantList, sumBlock, waitLine, wholeSet } from './implantpane.js';
import { cleanLine } from './sanitize.js';
import type { SkillSource, SourceChoice } from '../logic/skillsource.js';
import type { FlyAs } from '../logic/flyas.js';
import { banner, noticeEls, whatIfTable } from './skills-view.js';
import { effectivePilot, implantLabelText, noShownStat, pilotGetsNoImplants, SHEET_BELOW } from './implants-view.js';
import { implantKey, type ImplantChoiceService } from '../logic/implantchoice.js';
import type { WhyCode, WhyView } from './why-view.js';

/** The four custom fields in board order: the strings key (fm.rail.dp.f.*) and the data-dmg value. */
const DP_FIELDS = [['em', 'em'], ['thermal', 'th'], ['kinetic', 'ki'], ['explosive', 'ex']] as const;

export const CLASSES: readonly string[] = [
  'fm-rail', 'fm-rail-h', 'fm-skl', 'fm-blk', 'fm-blk-h', 'is-bad', 'fm-flag', 'fm-res', 'is-over', 'is-soft', 'fm-res-k', 'fm-res-v', 'fm-meter', 'fm-over', 'fm-big', 'fm-kv',
  'fm-viol', 'fm-small', 'fm-muted', 'fm-msg', 'fm-face', 'fm-acts', 'fm-btn', 'is-sm', 'fm-spin', 'fm-sr-only', 'fm-tip', 'fm-chip',
  'fm-menu', 'fm-menu-h', 'fm-mi', 'fm-menu-note', 'is-active', 'fm-impline', 'is-ghost', 'fm-float', 'fm-pop', 'fm-impop', 'fm-impwait', 'fm-impsum-h', 'fm-scrim', 'is-sheet', 'is-up', 'fm-also-h', 'fm-ib', 'fm-hint', 'fm-impsum',
  'fm-lays', 'fm-lay', 'fm-lay-h', 'fm-gauge', 'fm-gauge-k', 'fm-gauge-bar', 'fm-gauge-v',
  'fm-dp-tabs', 'fm-dp-tab', 'fm-dp-custom', 'fm-dp-fields', 'fm-dp-f', 'fm-dp-sum', 'fm-dp-err', 'fm-dp-prev', 'fm-dp-pvt', 'fm-mono',
];
export const ATTRS: Readonly<Record<string, readonly string[]>> = {
  'data-flag': ['nm', 'est', 'demo'], 'data-layer': ['shield', 'armor', 'hull'], 'data-dmg': ['em', 'th', 'ki', 'ex'], 'data-sev': ['soft'], 'data-tone': ['own', 'warn', 'bad'],
  'role': ['menu', 'menuitemradio', 'meter', 'dialog', 'status', 'tablist', 'tab', 'tabpanel', 'img', 'alert'], 'dir': ['auto'], 'title': [], 'type': ['button', 'number'], 'aria-label': [], 'aria-hidden': [], 'aria-valuemin': [], 'aria-valuemax': [], 'aria-valuenow': [], 'aria-busy': [], 'aria-expanded': [], 'aria-haspopup': ['menu', 'dialog'], 'aria-live': [], 'aria-checked': [], 'tabindex': [],
  'aria-selected': [], 'aria-invalid': [], 'aria-describedby': [], 'data-state': ['applied', 'draft'], 'id': ['dp-err'], 'min': [], 'max': [], 'step': [], 'inputmode': [], 'value': [],
};

/** Board wording without a state number is in strings.ts under its proposed id; a view reads it through pt(). */
export type PendingId = StringId;
export const pt = (id: PendingId, p: Readonly<Record<string, string | number>> = {}): string => t(id, p);

export interface RailHooks {
  /** The Why drawer (why-view.mount); without it the lines carry no Why button. */
  why?: WhyView;
  /** The skill source: the header names it and its notices stand under the header. Without it the header says All skills V. */
  source?: SkillSource;
  /** Fly as: while a pilot is chosen the header carries the chip "Fly as" and the line with Reset, and the numbers follow the pilot (the source's `label`). */
  flyas?: Pick<FlyAs, 'note' | 'reset' | 'live' | 'chosen'>;
  /** The implant choice (implant sets, board #rail): the line "Implants: {label}" under the header, and its status messages under it. Without it the rail draws none. */
  implants?: Pick<ImplantChoiceService, 'label' | 'current' | 'unmodelledCount' | 'cloneGone' | 'sets' | 'onChanged' | 'onCloneGone'>;
  /** The Details popover of the implant line (board #rail): the implants of the shown pilot, their bonuses and "With this fit". Without it (or without `implants`) the line has no Details button. */
  implantDetails?: ImplantDetails;
  /** The Skills button of the header (the skill source menu); without it the button is not drawn. */
  openSkills?(): void;
  /** The price of the open fit; absent or off draws nothing. */
  prices?: Pick<Prices, 'state' | 'onChange'>;
  /** The damage pattern of the EHP, kept in ui:v1; without it the Tank block has no picker. */
  damagePattern?: { value(): DamagePick; set(id: DamagePick): void; custom(): Shares; setCustom(shares: Shares): void };
}
export interface RailView { destroy(): void; refresh(): void }

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const field = (o: unknown, k: string): number | undefined => (typeof o === 'object' && o !== null ? num((o as Record<string, unknown>)[k]) : undefined);
const flagField = (o: unknown, k: string): boolean | undefined => {
  const v = typeof o === 'object' && o !== null ? (o as Record<string, unknown>)[k] : undefined;
  return typeof v === 'boolean' ? v : undefined;
};
const BLOCKS: readonly StatBlock[] = ['resources', 'dps', 'tank', 'capacitor', 'navigation', 'targeting', 'drones', 'range'];

interface Row { k: string; v: string }
/** Stat rows of one block, read from the engine's stats; only fields that are numbers are drawn (the engine is published, API 1.14+). */
export function rowsOf(block: StatBlock, ev: Evaluation): { big?: string; rows: Row[] } {
  const s = ev.stats;
  const n = (v: number, unit?: PendingId): string => (unit === undefined ? formatNumber(v) : pt(unit, { n: formatNumber(v) }));
  const rows: Row[] = [];
  const floored = (v: number | undefined, digits = 0): number | undefined => (v === undefined ? undefined : floorTo(v, digits));
  const add = (k: PendingId, v: number | undefined, unit?: PendingId): void => { if (v !== undefined) rows.push({ k: pt(k), v: n(v, unit) }); };
  switch (block) {
    case 'dps': {
      const total = field(s.dps, 'total') ?? num(s.dps);
      add('fm.rail.k.volley', num(s.volley));
      if ((field(s.drones, 'active') ?? 0) > 0) add('fm.rail.k.droneVolley', field(s.drones, 'volley'));   // 1.19.0; drawn only with launched drones
      add('fm.rail.k.weapons', field(s.dps, 'weapons'), 'fm.rail.dps');
      add('fm.rail.k.drones', field(s.dps, 'drones'), 'fm.rail.dps');
      return total === undefined ? { rows } : { big: pt('fm.rail.dps', { n: formatNumber(total) }), rows };
    }
    case 'tank': {
      const ehp = floored(field(s.tank, 'ehp'));
      return ehp === undefined ? { rows } : { big: pt('fm.rail.ehp', { n: formatNumber(ehp) }), rows };
    }
    case 'capacitor': {
      add('fm.rail.k.capacity', floored(field(s.capacitor, 'capacity')), 'fm.rail.u.gj');
      add('fm.rail.k.rechargeSec', field(s.capacitor, 'rechargeSec'), 'fm.rail.u.s');
      const stable = flagField(s.capacitor, 'stable');
      if (stable !== undefined) rows.push({ k: pt('fm.rail.k.stable'), v: pt(stable ? 'fm.rail.k.stableYes' : 'fm.rail.k.stableNo') });
      if (stable === true) add('fm.rail.k.stablePct', field(s.capacitor, 'stablePct'), 'fm.rail.u.pct');
      else add('fm.rail.k.secondsToEmpty', floored(field(s.capacitor, 'secondsToEmpty')), 'fm.rail.u.s');   // null when stable
      // The game's Δ row (API 1.21.0). Not drawn when the block is Not modelled (the engine's percent says nothing then) or the engine sends no Δ (older engine).
      const dg = field(s.capacitor, 'deltaGJps'); const dp = field(s.capacitor, 'deltaPct');
      const nm = (ev.flags?.unmodelled ?? []).some((u) => u.affects.includes('capacitor'));
      if (!nm && dg !== undefined && dp !== undefined) rows.push({ k: pt('fm.rail.k.delta'), v: pt('fm.rail.u.delta', { n: signedDelta(dg), p: signedDelta(dp) }) });
      return { rows };
    }
    case 'navigation':
      add('fm.rail.k.speed', field(s.navigation, 'speed'), 'fm.rail.u.ms');
      add('fm.rail.k.alignTime', floored(field(s.navigation, 'alignTime'), 2), 'fm.rail.u.s');
      add('fm.rail.k.signatureRadius', field(s.navigation, 'signatureRadius'), 'fm.rail.u.m');
      return { rows };
    case 'targeting': {
      const lock = field(s.targeting, 'lockRange');
      add('fm.rail.k.lockRange', lock === undefined ? undefined : Math.round(lock / 100) / 10, 'fm.rail.u.km');
      add('fm.rail.k.scanResolution', floored(field(s.targeting, 'scanResolution')), 'fm.rail.u.mm');
      add('fm.rail.k.maxTargets', field(s.targeting, 'maxLockedTargets'));
      return { rows };
    }
    case 'drones':
      add('fm.rail.k.droneDps', field(s.drones, 'dps'), 'fm.rail.dps');
      add('fm.rail.k.droneCount', field(s.drones, 'inBay'));
      add('fm.rail.k.droneActive', field(s.drones, 'active'));
      add('fm.rail.k.droneMaxActive', field(s.drones, 'maxActive'));
      const pair = (k: PendingId, used: number | undefined, avail: number | undefined): void => {
        if (used !== undefined && avail !== undefined) rows.push({ k: pt(k), v: pt('fm.rail.u.of', { used: formatNumber(used), avail: formatNumber(avail) }) });
      };
      pair('fm.rail.k.droneBandwidth', field(s.drones, 'bandwidthUsed'), field(s.drones, 'bandwidthAvail'));
      pair('fm.rail.k.droneBay', field(s.drones, 'bayUsed'), field(s.drones, 'bayAvail'));
      return { rows };
    case 'range': {
      const km = (m: number): number => Math.round(m / 100) / 10;
      for (const w of Array.isArray(s.range) ? s.range : []) {   // one pair of rows per weapon group: { weapon, optimal, falloff }
        const optimal = num(w.optimal); const falloff = num(w.falloff);
        if (optimal !== undefined) rows.push({ k: pt('fm.rail.k.optimalOf', { weapon: String(w.weapon) }), v: pt('fm.rail.u.km', { n: formatNumber(km(optimal)) }) });
        if (falloff !== undefined && falloff !== 0) rows.push({ k: pt('fm.rail.k.falloffOf', { weapon: String(w.weapon) }), v: pt('fm.rail.u.km', { n: formatNumber(km(falloff)) }) });
      }
      return { rows };
    }
    default: return { rows };
  }
}

/** One tank layer of the rail: hit points and, when the engine sends them (API 1.19.0), four resists. */
export interface TankLayer { layer: 'shield' | 'armor' | 'hull'; hp: number; resists: { dmg: 'em' | 'th' | 'ki' | 'ex'; exact: number; shown: number }[] }
/**
 * The whole percent the EVE client prints for a resist fraction: 100 - floor(100 x resonance), so the resist is rounded
 * up (reference fit, checked in game 2026-11-10: armor 72.28 shows 73, 63.96 shows 64, 50.10 shows 51). The epsilon keeps
 * a float such as 0.30000000000000004 from tipping a whole number over.
 */
export const gamePct = (resist: number): number => Math.min(100, Math.max(0, Math.ceil(100 * resist - 1e-9)));
/**
 * The client floors what it shows for hit points (each layer and EHP), capacitor GJ, scan resolution and align time
 * (Hawk screenshot, 2026-11-10: 1,168.8 HP shows 1,168; 718.8 mm shows 718; align 5.625 s shows 5.62;
 * capacity 507.875 shows 507). `digits` is the decimals kept; the epsilon keeps 5.6199999999 from losing a hundredth.
 */
export const floorTo = (v: number, digits = 0): number => { const k = 10 ** digits; return Math.floor(v * k + 1e-9) / k; };
const nf1 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/**
 * A signed Δ figure of the capacitor row: U+002B on a gain, U+2212 on a loss, no sign at exactly 0. One decimal, rounded half away
 * from zero (the epsilon keeps 1.15 from rounding down); a figure that is not zero but under 0.1 keeps two decimals ("+0.04"), so a dry
 * capacitor never reads 0.0.
 */
export function signedDelta(v: number): string {
  if (v === 0 || !Number.isFinite(v)) return nf1.format(0);
  const a = Math.max(Math.abs(v), 0.01);                  // a nonzero figure never reads zero: under 0.005 it keeps its sign at 0.01
  const body = a < 0.1 ? nf2.format(Math.round(a * 100 + 1e-9) / 100) : nf1.format(Math.round(a * 10 + 1e-9) / 10);
  return (v > 0 ? '+' : MINUS) + body;
}
const LAYERS = ['shield', 'armor', 'hull'] as const;
const RESIST_KEYS = [['em', 'em'], ['th', 'therm'], ['ki', 'kin'], ['ex', 'exp']] as const;
/** Layers with a number of hit points; a layer whose resists are absent or not numbers keeps its HP row without gauges. */
export function layersOf(ev: Evaluation): TankLayer[] {
  const out: TankLayer[] = [];
  const tank = ev.stats.tank as unknown;
  for (const layer of LAYERS) {
    const l = typeof tank === 'object' && tank !== null ? (tank as Record<string, unknown>)[layer] : undefined;
    const hp = field(l, 'hp');
    if (hp === undefined) continue;
    const r = typeof l === 'object' && l !== null ? (l as Record<string, unknown>).resists : undefined;
    const resists: TankLayer['resists'] = [];
    for (const [dmg, key] of RESIST_KEYS) {
      const v = field(r, key);
      if (v !== undefined) resists.push({ dmg, exact: v, shown: gamePct(v) });
    }
    out.push({ layer, hp, resists: resists.length === RESIST_KEYS.length ? resists : [] });
  }
  return out;
}

export function mount(doc: Document, host: HTMLElement, app: App, hooks: RailHooks = {}): RailView {
  let dead = false;
  let watching = false;
  let tip: string | null = null;                     // "<block>:<est|nm>" of the open tooltip
  let pendingFocus: string | null = null;
  let dpOpen = false;                                // the damage pattern menu is open (page state of the rail)
  let dpTab: DamageTab | null = null;                // the tab shown while it is open; it starts on the tab of the pick and a tab switch never changes the pick
  let dpDraft: string[] | null = null;               // the four field texts of an invalid custom edit (not applied); null while the fields show the stored split
  let showAllMissing = false;                        // Show all: page state of the rail, reset when another fit opens (below)
  let missingFor = '';
  const keys = new Map<Element, string>();           // focusable element -> key, rebuilt on every render
  const whyUnsub = hooks.why?.onChange((_cur, prev) => { if (_cur === null && prev !== null) pendingFocus = `why:${prev}`; render(); });

  const engineState = (): ReturnType<ReturnType<App['engine']>['state']> => app.engine().state();
  const tracked = <E extends HTMLElement>(key: string, e: E): E => { keys.set(e, key); return e; };

  function demoFlag(): HTMLElement {
    const b = tracked('flag:demo', el(doc, 'button', { cls: 'fm-flag', attrs: { type: 'button', 'data-flag': 'demo', 'aria-label': pt('fm.rail.flag.label', { flag: t('fm.ed.demo') }) }, text: t('fm.ed.demo') }));
    const hide = (): void => { for (const x of host.querySelectorAll('.fm-tip')) x.remove(); tip = null; };
    const show = (): void => {
      hide(); tip = 'demo';
      const head = b.parentNode;
      head?.parentNode?.insertBefore(el(doc, 'div', { cls: 'fm-tip', attrs: { role: 'tooltip' }, text: t('fm.mn.12.tip') }), head.nextSibling);
    };
    b.addEventListener('mouseenter', show); b.addEventListener('focus', show);
    b.addEventListener('mouseleave', hide); b.addEventListener('blur', hide);
    b.addEventListener('click', () => { if (tip === 'demo') hide(); else show(); });
    b.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Escape') hide(); });
    return b;
  }

  function header(extra: Kid[] = []): HTMLElement {
    const skills = hooks.openSkills === undefined ? null : tracked('skills', el(doc, 'button', { cls: ['fm-btn', 'is-sm'], attrs: { type: 'button', 'aria-haspopup': 'menu' }, text: pt('fm.rail.act.skills') }));
    skills?.addEventListener('click', () => hooks.openSkills?.());
    const label = hooks.source?.label() ?? { text: t('fm.ed.9.allV'), face: null };
    // The demo engine (development builds) is a flag next to the skills label, with a tooltip; a release build has no demo and draws none.
    const demo = app.state().status?.demo ? demoFlag() : null;
    const flying = hooks.flyas?.note() ?? null;
    const chip = flying === null ? null : el(doc, 'span', { cls: 'fm-chip', attrs: { 'data-tone': 'own', title: flying.chip } }, el(doc, 'i', { attrs: { 'aria-hidden': true }, text: '◆' }), flying.chip);
    return el(doc, 'header', { cls: 'fm-rail-h' }, el(doc, 'span', { cls: 'fm-skl' },
      label.face === null ? null : el(doc, 'span', { cls: 'fm-face', attrs: { 'aria-hidden': true }, text: label.face }), el(doc, 'span', { attrs: { dir: 'auto', title: label.text }, text: label.text })), demo, chip, ...extra, skills);
  }
  const shownPilot = (): SourceChoice | null => hooks.source === undefined ? null : effectivePilot(hooks.source);
  /** "Implants: {label}" under the header, with the Details button (the popover below) when the app gives the details. */
  function implantLine(): Kid {
    const c = hooks.implants;
    if (c === undefined) return null;
    let details: HTMLElement | null = null;
    if (hooks.implantDetails !== undefined) {
      details = tracked('imp:details', el(doc, 'button', { cls: ['fm-btn', 'is-ghost', 'is-sm'], attrs: { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': pop !== null, 'aria-label': t('fm.imp.rail.show.label') }, text: t('fm.imp.rail.show') }));
      details.addEventListener('click', () => { if (pop !== null) closePop(true); else openPop(); });
    }
    detailsBtn = details;
    return el(doc, 'p', { cls: 'fm-impline' }, el(doc, 'span', { attrs: { dir: 'auto' }, text: t('fm.imp.btn', { label: implantLabelText(c, shownPilot()) }) }), details);
  }

  // ---- the Details popover of the implant line (board #rail) ----------------------------------------------------------------------------------------
  // A float (a bottom sheet below 560 px) in the window root, outside the rail's host, so a new rendering of the rail does not remove it. role="dialog" with a name, focus moves in on open, Escape closes and
  // returns focus to the button. Order: Whole set, "With this fit", the slot list. "With this fit" costs ONE evaluation of the open fit without implants at the idle priority, only while the popover is open.
  type FitState = { ev: Evaluation | null; kind: 'loading' | 'failed' | 'ok'; rows: DeltaRow[] };
  type BonusState = { key: string; kind: 'loading' } | { key: string; kind: 'failed' } | { key: string; kind: 'ok'; r: ImplantBonusesResult };
  interface Pop { outer: HTMLElement; box: HTMLElement; sheet: boolean; region: HTMLElement; sig: string; regionSig: string; off: () => void }
  let pop: Pop | null = null;
  let detailsBtn: HTMLElement | null = null;
  let popSeq = 0;                                    // an answer of an older read, or after a close, is dropped
  let bonusState: BonusState | null = null;
  let fitState: FitState = { ev: null, kind: 'loading', rows: [] };
  const rootOf = (): HTMLElement => (host.closest('.fm') as HTMLElement | null) ?? doc.body;

  function openPop(): void {
    const d = hooks.implantDetails;
    if (d === undefined || detailsBtn === null || pop !== null) return;
    const root = rootOf();
    const w = root.clientWidth;
    const sheet = w > 0 && w < SHEET_BELOW;
    const box = el(doc, 'div', { cls: ['fm-pop', 'fm-impop'], attrs: { role: 'dialog', 'aria-label': t('fm.imp.rail.show.label'), tabindex: -1 } });
    const outer = el(doc, 'div', { cls: sheet ? ['fm-scrim', 'is-sheet'] : 'fm-float' }, box);
    const region = el(doc, 'div', { cls: 'fm-impsum', attrs: { role: 'status' } });
    const away = (e: Event): void => {
      const target = e.target as Node | null;
      if (target === null || pop === null) return;
      if (sheet ? target === outer : !outer.contains(target) && !(detailsBtn?.contains(target) ?? false)) closePop(false);
    };
    doc.addEventListener('mousedown', away);
    box.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePop(true); }
      else if (e.key === 'Tab') { e.preventDefault(); closePop(true); }       // the popover is not modal: Tab leaves it, back to the button
    });
    pop = { outer, box, sheet, region, sig: '', regionSig: '', off: () => doc.removeEventListener('mousedown', away) };
    root.appendChild(outer);
    detailsBtn.setAttribute('aria-expanded', 'true');
    bonusState = null; fitState = { ev: null, kind: 'loading', rows: [] };
    syncPop();
    box.focus();
  }
  function closePop(focusBtn: boolean): void {
    if (pop === null) return;
    pop.off(); pop.outer.remove(); pop = null;
    popSeq++; bonusState = null; fitState = { ev: null, kind: 'loading', rows: [] };
    detailsBtn?.setAttribute('aria-expanded', 'false');
    if (focusBtn) detailsBtn?.focus();
  }

  /** Reads what the popover needs (the bonuses of the implants, the evaluation without them) and draws it. Called when it opens and after each rendering of the rail. */
  function syncPop(): void {
    const d = hooks.implantDetails;
    if (pop === null) return;
    if (d === undefined || detailsBtn === null || !host.contains(detailsBtn)) {
      const inside = pop.box.contains(doc.activeElement as Node | null);
      closePop(false);
      if (inside) { host.setAttribute('tabindex', '-1'); host.focus(); }       // the button went away with the focus inside: the rail keeps it
      return;
    }
    const ids = [...d.ids()];
    if (ids.length > 0) {
      const key = implantKey(ids);
      if (bonusState === null || bonusState.key !== key) {
        bonusState = { key, kind: 'loading' };
        const my = ++popSeq;
        d.bonuses.get(ids).then((r) => { if (pop !== null && my === popSeq) { bonusState = { key, kind: 'ok', r }; readFit(d); paintPop(); } },
          () => { if (pop !== null && my === popSeq) { bonusState = { key, kind: 'failed' }; paintPop(); } });
      }
      if (bonusState.kind === 'ok') readFit(d);              // "With this fit" is drawn under the bonuses only: no second evaluation while they load or when they failed
    }
    paintPop();
  }
  /** "With this fit": the rail's evaluation against one without implants, read once per rail evaluation while the popover is open. */
  function readFit(d: ImplantDetails): void {
    const ed = app.editor();
    const n = ed !== null && ed.state() === 'open' ? ed.numbers() : null;
    const fit = ed?.doc()?.fit;
    if (n === null || fit === undefined) { fitState = { ev: null, kind: 'loading', rows: [] }; return; }
    if (n.state === 'unavailable') { fitState = { ev: null, kind: 'failed', rows: [] }; return; }
    const ev = n.state === 'shown' ? n.evaluation : null;
    if (ev === null) { if (fitState.ev !== null || fitState.kind !== 'loading') fitState = { ev: null, kind: 'loading', rows: [] }; return; }
    if (fitState.ev === ev) return;
    fitState = { ev, kind: 'loading', rows: [] };
    const seq = popSeq;
    d.evaluateWithout(structuredClone(fit)).then((without) => {
      if (pop === null || fitState.ev !== ev || seq !== popSeq) return;
      fitState = { ev, kind: 'ok', rows: deltaRows(ev, without) }; paintPop();
    }, () => {
      if (pop === null || fitState.ev !== ev || seq !== popSeq) return;
      fitState = { ev, kind: 'failed', rows: [] }; paintPop();
    });
  }
  /** Draws the popover: Whole set, With this fit (its region keeps its node, so the states are announced), then the slot list. A rail rendering that changes none of it leaves the nodes alone (a screen reader says nothing again). */
  function paintPop(): void {
    const d = hooks.implantDetails;
    if (pop === null || d === undefined) return;
    const { box, region } = pop;
    const ids = d.ids();
    const answer = ids.length > 0 && bonusState !== null && bonusState.kind === 'ok' ? bonusState.r : null;
    const hasFit = answer !== null && fitShown();
    const sig = `${pop.sheet}|${ids.length}|${bonusState === null ? '-' : `${bonusState.kind}:${bonusState.key}`}|${hasFit}`;
    if (sig !== pop.sig) {
      pop.sig = sig;
      const had = box.contains(doc.activeElement as Node | null);
      const kids: Kid[] = [];
      let closeBtn: HTMLElement | null = null;
      if (pop.sheet) {
        closeBtn = el(doc, 'button', { cls: 'fm-ib', attrs: { type: 'button', 'aria-label': t('fm.ed.21.act.close') } }, el(doc, 'span', { attrs: { 'aria-hidden': true }, text: '×' }));
        closeBtn.addEventListener('click', () => closePop(true));
        kids.push(el(doc, 'div', { cls: 'fm-also-h' }, el(doc, 'span', { attrs: { dir: 'auto' }, text: t('fm.imp.rail.show.label') }), closeBtn));
      }
      if (ids.length === 0) kids.push(el(doc, 'p', { text: t('fm.imp.pop.none') }));
      else if (bonusState === null || bonusState.kind === 'loading') kids.push(waitLine(doc));
      else if (bonusState.kind === 'failed') kids.push(errLine(doc));
      else if (answer !== null) {
        kids.push(wholeSet(doc, answer));
        if (hasFit) kids.push(region);
        kids.push(implantList(doc, entriesOf(answer), { lines: true }));
      }
      replace(box, kids);
      if (had && !box.contains(doc.activeElement as Node | null)) (closeBtn ?? box).focus();
    }
    if (hasFit) fillRegion();
    if (!pop.sheet) placeFloat(pop.outer, rootOf(), detailsBtn ?? host);
  }
  /** True when the popover shows "With this fit": an open fit, and implants for this pilot. */
  function fitShown(): boolean {
    const ed = app.editor();
    return ed !== null && ed.state() === 'open' && hooks.implantDetails !== undefined;
  }
  /** Fills the status region of "With this fit". The children are built again only when what they say changed. */
  function fillRegion(): void {
    const { region } = pop!;
    const sig = `${fitState.kind}|${fitState.rows.map((r) => r.text).join('\n')}`;
    if (sig === pop!.regionSig && region.childNodes.length > 0) return;
    pop!.regionSig = sig;
    const flag = el(doc, 'span', { cls: 'fm-flag', attrs: { 'data-flag': 'est' }, text: t('fm.ed.10') });
    const state: Kid = fitState.kind === 'loading' ? el(doc, 'p', { cls: 'fm-impwait' }, el(doc, 'span', { cls: 'fm-spin', attrs: { 'aria-hidden': true } }), t('fm.imp.fit.loading'))
      : fitState.kind === 'failed' ? errLine(doc, t('fm.imp.fit.failed'))
        : fitState.rows.length === 0 ? el(doc, 'p', { text: t('fm.imp.fit.none') }) : null;
    region.textContent = '';
    region.appendChild(el(doc, 'p', { cls: 'fm-impsum-h' }, t('fm.imp.fit.title'), flag));
    region.appendChild(el(doc, 'p', { cls: 'fm-hint', text: t('fm.imp.fit.note') }));
    if (state !== null) region.appendChild(state);
    else for (const r of fitState.rows) region.appendChild(el(doc, 'p', { text: r.text }));
  }
  /** The clone's pilot is gone, a set the engine knows in part, and a set that changes no shown stat: one status message each. */
  function implantNotes(): Kid[] {
    const c = hooks.implants;
    if (c === undefined) return [];
    const say = (tone: 'own' | 'warn', text: string): HTMLElement => el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': tone, role: 'status' } }, el(doc, 'p', { text }));
    const out: Kid[] = [];
    if (c.cloneGone()) out.push(say('warn', t('fm.imp.gone')));
    const cur = c.current();
    const bad = c.unmodelledCount();
    if (bad > 0 && (cur.kind === 'set' || cur.kind === 'custom')) {
      const n = cur.kind === 'custom' ? Object.keys(cur.slots).length : c.sets()?.find((s) => s.id === cur.setId)?.members.length ?? bad;
      out.push(say('warn', t('fm.imp.partial', { k: n - bad, n, set: cleanLine(cur.kind === 'custom' ? cur.name : cur.setName) })));
    }
    if (cur.kind === 'set' && noShownStat(c.sets()?.find((s) => s.id === cur.setId)?.family)) out.push(say('own', t('fm.imp.nostat', { set: cleanLine(cur.setName) })));
    return out;
  }
  /** The rail line adds ", with {implants}" whenever the implant choice is not the active clones. */
  function flyLine(note: NonNullable<ReturnType<NonNullable<typeof hooks.flyas>['note']>>): string {
    const c = hooks.implants;
    if (c === undefined || c.current().kind === 'active' || pilotGetsNoImplants(c, shownPilot())) return note.line;
    const implants = implantLabelText(c, shownPilot());
    // A jump clone of another character does not reach the shown pilot: its label falls back to "Active clones", and "with Active clones" is not said.
    return implants === t('fm.imp.l.active') ? note.line : t('fm.fa.3.line.imp', { label: note.label, implants, source: note.source });
  }
  /** The line under the header while a pilot is chosen, with Reset; and the session's polite line ("Showing {label}."). */
  function flyNotes(): Kid[] {
    const f = hooks.flyas;
    if (f === undefined) return [];
    const note = f.note(); const live = f.live();
    const reset = note === null ? null : tracked('fly-reset', el(doc, 'button', { cls: ['fm-btn', 'is-sm'], attrs: { type: 'button' }, text: pt('fm.fa.3.reset') }));
    reset?.addEventListener('click', () => f.reset());
    return [note === null ? null : el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': 'own', role: 'status' } }, el(doc, 'p', { text: flyLine(note) }), el(doc, 'div', { cls: 'fm-acts' }, reset)),
      live === '' ? null : el(doc, 'span', { cls: 'fm-sr-only', attrs: { role: 'status' }, text: live })];
  }
  const message = (tone: 'own' | 'warn' | 'bad', role: 'status' | 'alert', body: string, spin: boolean, actions: Kid = null): HTMLElement =>
    el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': tone, role } },
      el(doc, 'p', {}, spin ? el(doc, 'span', { cls: 'fm-spin', attrs: { 'aria-hidden': true } }) : null, spin ? ` ${body}` : body), actions);

  function tipFor(block: StatBlock, kind: 'est' | 'nm', ev: Evaluation): HTMLElement {
    const items = kind === 'est' ? ev.flags.estimated.filter((f) => f.block === block).map((f) => f.reason) : ev.flags.unmodelled.filter((u) => u.affects.includes(block)).map((u) => u.what);
    return el(doc, 'div', { cls: 'fm-tip', attrs: { role: 'tooltip' } }, el(doc, 'b', { text: kind === 'est' ? t('fm.ed.10') : t('fm.ed.11') }),
      el(doc, 'ul', {}, ...[...new Set(items)].map((i) => el(doc, 'li', { text: i }))));
  }

  /** The flag buttons of one block. The tooltip is inserted and removed in place (no re-render), so a blur during a focus move cannot detach the new target. */
  function flagButtons(block: StatBlock, ev: Evaluation, blk: HTMLElement): HTMLElement[] {
    const out: HTMLElement[] = [];
    const kinds: Array<'est' | 'nm'> = [];
    if (ev.flags.estimated.some((f) => f.block === block)) kinds.push('est');
    if (ev.flags.unmodelled.some((u) => u.affects.includes(block))) kinds.push('nm');
    for (const kind of kinds) {
      const key = `${block}:${kind}`;
      const word = kind === 'est' ? t('fm.ed.10') : t('fm.ed.11');
      const b = tracked(`flag:${key}`, el(doc, 'button', { cls: 'fm-flag', attrs: { type: 'button', 'data-flag': kind, 'aria-label': pt('fm.rail.flag.label', { flag: word }) }, text: word }));
      const hide = (): void => { for (const x of host.querySelectorAll('.fm-tip')) x.remove(); tip = null; };
      const show = (): void => { hide(); tip = key; blk.appendChild(tipFor(block, kind, ev)); };
      b.addEventListener('mouseenter', show); b.addEventListener('focus', show);
      b.addEventListener('mouseleave', hide); b.addEventListener('blur', hide);
      b.addEventListener('click', () => { if (tip === key) hide(); else show(); });
      b.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Escape') hide(); });
      out.push(b);
    }
    return out;
  }

  function block(block: StatBlock, ev: Evaluation, body: Kid[], cls: string[] = []): HTMLElement {
    const blk = el(doc, 'div', { cls: ['fm-blk', ...cls] });
    const h = el(doc, 'h3', { cls: 'fm-blk-h' }, pt(`fm.rail.title.${block}` as PendingId));
    blk.appendChild(h);
    for (const b of flagButtons(block, ev, blk)) h.appendChild(b);
    for (const k of body) if (k !== null && k !== undefined && k !== false) blk.appendChild(typeof k === 'string' ? doc.createTextNode(k) : k);
    const open = tip !== null && tip.startsWith(`${block}:`) ? (tip.endsWith(':est') ? 'est' : 'nm') : null;
    if (open !== null && h.querySelector(`[data-flag="${open}"]`) !== null) blk.appendChild(tipFor(block, open, ev));
    return blk;
  }

  const kvRow = (k: string, v: string): HTMLElement => el(doc, 'div', { cls: 'fm-kv' }, el(doc, 'span', { text: k }), el(doc, 'b', { text: v }));
  /** A used / capacity row that is over capacity (hardpoints, drone bandwidth, drone bay) carries the same flag as CPU and powergrid: red value and "over by". */
  const useRow = (k: string, u: Use, unit: string): HTMLElement => {
    const over = Math.round((u.used - u.capacity) * 100) / 100;
    const row = kvRow(k, useText(u, unit));
    if (over <= 0) return row;
    row.classList.add('is-over');
    row.appendChild(el(doc, 'span', { cls: 'fm-over' }, el(doc, 'span', { attrs: { 'aria-hidden': true }, text: pt('fm.rail.overGlyph') }), pt('fm.rail.over', { over: formatNumber(over) })));
    return row;
  };
  const useText = (u: Use, unit: string): string => `${formatNumber(u.used)} / ${formatNumber(u.capacity)}${unit === '' ? '' : ` ${unit}`}`;

  function resourcesBlock(ev: Evaluation): HTMLElement {
    const r = ev.resources;
    const sev = (code: string): 'hard' | 'soft' | null => {
      const v = ev.violations.filter((x) => x.code === code);
      return v.length === 0 ? null : v.some((x) => x.severity === 'hard') ? 'hard' : 'soft';
    };
    const bars = (['cpu', 'pg', 'calibration'] as const).map((code) => {
      const u = r[code]; const unit = t(`fm.un.${code}`); const bad = sev(code);
      const pct = u.capacity > 0 ? Math.min(100, Math.round((u.used / u.capacity) * 100)) : u.used > 0 ? 100 : 0;
      return el(doc, 'div', { cls: ['fm-res', bad === 'hard' && 'is-over', bad === 'soft' && 'is-soft'] },
        el(doc, 'span', { cls: 'fm-res-k', text: t(`fm.res.${code}`) }),
        el(doc, 'span', { cls: 'fm-res-v' }, el(doc, 'b', { text: formatNumber(u.used) }), ` / ${formatNumber(u.capacity)}${unit === '' ? '' : ` ${unit}`}`),
        el(doc, 'span', { cls: 'fm-meter', attrs: { 'aria-hidden': true } }, el(doc, 'i', { style: { '--v-x': String(pct / 100) } })),
        bad === null ? null : el(doc, 'span', { cls: 'fm-over' }, el(doc, 'span', { attrs: { 'aria-hidden': true }, text: pt('fm.rail.overGlyph') }),
          pt('fm.rail.over', { over: formatNumber(Math.round((u.used - u.capacity) * 100) / 100) })));
    });
    const others: Array<[string, Use, string]> = [
      [t('fm.res.turrets'), r.turrets, ''], [t('fm.res.launchers'), r.launchers, ''],
      [t('fm.res.droneBandwidth'), r.droneBandwidth, t('fm.un.droneBandwidth')], [t('fm.res.droneBay'), r.droneBay, t('fm.un.droneBay')],
    ];
    const kvs = others.filter(([, u]) => u.capacity > 0 || u.used > 0).map(([k, u, unit]) => useRow(k, u, unit));
    return block('resources', ev, [...bars, ...kvs]);
  }

  /** The custom split panel (four fields, the sum, the error, the preview bar and its line). An invalid edit repaints the parts under the fields in place, so the focused field keeps its caret. */
  function customPanel(dp: NonNullable<RailHooks['damagePattern']>, cur: DamagePick): HTMLElement {
    const wrap = el(doc, 'div', { cls: 'fm-dp-custom' });
    const start = (dpDraft ?? dp.custom().map(String)).slice(0, 4);
    const fields = DP_FIELDS.map(([key, dmg], i) => {
      const type = t(`fm.rail.dp.f.${key}` as StringId);
      const input = tracked(`dp:in:${i}`, el(doc, 'input', { cls: 'fm-mono', attrs: { type: 'number', min: 0, max: 100, step: 1, inputmode: 'numeric', value: start[i] ?? '0', 'aria-label': t('fm.rail.dp.share', { type }) } }));
      return { dmg, type, input };
    });
    wrap.appendChild(el(doc, 'div', { cls: 'fm-dp-fields' }, ...fields.map((f) => el(doc, 'label', { cls: 'fm-dp-f', attrs: { 'data-dmg': f.dmg } }, el(doc, 'span', { text: f.type }), f.input))));
    let tail: HTMLElement[] = [];
    const paint = (vals: readonly string[]): void => {
      const nums = vals.map((v) => Number(v));
      const res = checkCustom(nums);
      const bad = !res.ok;
      // Applied only when Custom is the pick and the fields are a valid split; a valid stored split while a preset is the pick is a preview.
      const applied = res.ok && cur === 'custom';
      const sum = res.ok ? 100 : res.sum;
      for (const f of fields) setAttrs(f.input, { 'aria-invalid': bad ? true : undefined, 'aria-describedby': bad ? 'dp-err' : undefined });
      for (const x of tail) x.remove();
      const prev = previewOf(nums);
      const split = t('fm.rail.dp.split', { em: prev[0], th: prev[1], ki: prev[2], ex: prev[3] });
      const made: (HTMLElement | null)[] = [
        el(doc, 'div', { cls: 'fm-dp-sum', attrs: { 'data-tone': bad ? 'bad' : undefined } }, el(doc, 'span', { text: t('fm.rail.dp.sum') }), el(doc, 'b', { text: t('fm.rail.dp.sumval', { n: sum }) })),
        bad ? el(doc, 'p', { cls: 'fm-dp-err', attrs: { id: 'dp-err', role: 'alert' }, text: res.ok ? '' : res.reason === 'range' ? t('fm.rail.dp.err.range') : t('fm.rail.dp.err', { n: sum }) }) : null,
        el(doc, 'div', { cls: 'fm-dp-prev', attrs: { role: 'img', 'aria-label': t('fm.rail.dp.prev'), 'data-state': applied ? 'applied' : 'draft' } },
          ...DP_FIELDS.map(([, dmg], i) => el(doc, 'i', { attrs: { 'data-dmg': dmg }, style: { '--v': `${prev[i]}%` } }))),
        el(doc, 'p', { cls: 'fm-dp-pvt', text: t(applied ? 'fm.rail.dp.applied' : 'fm.rail.dp.draft', { split }) }),
      ];
      tail = made.filter((x) => x !== null);
      for (const x of tail) wrap.appendChild(x);
    };
    paint(start);
    fields.forEach((f, i) => f.input.addEventListener('input', () => {
      const vals = fields.map((g) => g.input.value);
      const res = checkCustom(vals.map((v) => Number(v)));
      if (res.ok) { dpDraft = null; pendingFocus = `dp:in:${i}`; dp.setCustom(res.shares); render(); }
      else { dpDraft = vals; paint(vals); }
    }));
    return wrap;
  }

  /** The damage pattern row and button, and the tabbed menu under it ( one tab per group, a radio menu per tab, the Custom split panel on the last). */
  function damagePicker(): Kid[] {
    const dp = hooks.damagePattern;
    if (dp === undefined) return [];
    const cur = dp.value();
    const btn = tracked('dp:btn', el(doc, 'button', { cls: ['fm-btn', 'is-sm'], attrs: { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': dpOpen }, text: t('fm.rail.dp.btn', { label: buttonLabel(cur, dp.custom()) }) }));
    const row = el(doc, 'div', { cls: 'fm-kv' }, el(doc, 'span', { text: t('fm.rail.dp.label') }), btn);
    const close = (focus: string | null): void => { dpOpen = false; dpDraft = null; pendingFocus = focus; render(); };
    btn.addEventListener('click', () => {
      if (dpOpen) { close('dp:btn'); return; }
      dpOpen = true; dpTab = tabOf(cur); dpDraft = null; pendingFocus = `dp:tab:${dpTab}`; render();
    });
    if (!dpOpen) return [row];
    const tab = dpTab ?? tabOf(cur);
    const label = (x: DamageTab): string => t(`fm.rail.dp.tab.${x}` as StringId);
    const tabs = DAMAGE_TABS.map((x) => {
      const b = tracked(`dp:tab:${x}`, el(doc, 'button', { cls: 'fm-dp-tab', attrs: { type: 'button', role: 'tab', 'aria-selected': x === tab, tabindex: x === tab ? 0 : -1 }, text: label(x) }));
      b.addEventListener('click', () => { dpTab = x; pendingFocus = `dp:tab:${x}`; render(); });
      return b;
    });
    const items: HTMLElement[] = itemsOf(tab).map((id) => {
      const b = tracked(`dp:item:${id}`, el(doc, 'button', { cls: 'fm-mi', attrs: { type: 'button', role: 'menuitemradio', 'aria-checked': id === cur } }, el(doc, 'span', { text: nameOf(id) })));
      b.addEventListener('click', () => { close('dp:btn'); dp.set(id); render(); });
      return b;
    });
    const suffix = tab === 'pve' || tab === 'abyss' || tab === 'pvp' ? ` ${t(`fm.rail.dp.note.${tab}` as StringId)}` : '';
    const menu = el(doc, 'div', { cls: 'fm-menu', attrs: { role: 'dialog', 'aria-label': t('fm.rail.dp.title') } },
      el(doc, 'div', { cls: 'fm-menu-h', text: t('fm.rail.dp.title') }),
      el(doc, 'div', { cls: 'fm-dp-tabs', attrs: { role: 'tablist', 'aria-label': t('fm.rail.dp.tabs') } }, ...tabs),
      el(doc, 'div', { attrs: { role: 'tabpanel', 'aria-label': label(tab) } },
        el(doc, 'div', { attrs: { role: 'menu', 'aria-label': t('fm.rail.dp.presets', { tab: label(tab) }) } }, ...items),
        tab === 'custom' ? customPanel(dp, cur) : null),
      el(doc, 'hr'), el(doc, 'p', { cls: 'fm-menu-note', style: { 'padding-left': '10px' }, text: `${t('fm.rail.dp.note')}${suffix}` }));
    const move = (to: number): void => { items[(to + items.length) % items.length]?.focus(); };
    const stops = (): HTMLElement[] => [...tabs.filter((b) => b.getAttribute('tabindex') === '0'), ...items, ...Array.from(menu.querySelectorAll<HTMLElement>('input'))];
    menu.addEventListener('keydown', (e: KeyboardEvent) => {
      const at = items.indexOf(doc.activeElement as HTMLElement);
      const onTab = (tabs as HTMLElement[]).indexOf(doc.activeElement as HTMLElement);
      switch (e.key) {
        case 'ArrowLeft': case 'ArrowRight': {
          if (onTab < 0) break;
          e.preventDefault();
          dpTab = DAMAGE_TABS[(onTab + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length]!; pendingFocus = `dp:tab:${dpTab}`; render();
          break;
        }
        case 'ArrowDown': if (at < 0) break; e.preventDefault(); move(at + 1); break;
        case 'ArrowUp': if (at < 0) break; e.preventDefault(); move(at - 1); break;
        case 'Home': if (at < 0) break; e.preventDefault(); move(0); break;
        case 'End': if (at < 0) break; e.preventDefault(); move(items.length - 1); break;
        case 'Enter': case ' ': if (at < 0) break; e.preventDefault(); items[at]?.click(); break;
        case 'Escape': e.preventDefault(); e.stopPropagation(); close('dp:btn'); break;
        case 'Tab': {
          const list = stops(), i = list.indexOf(doc.activeElement as HTMLElement);
          if (i >= 0 && (e.shiftKey ? i === 0 : i === list.length - 1)) close(null);
          break;
        }
        default: break;
      }
    });
    return [row, menu];
  }

  /**
   * One wrapper `.fm-lays` with a column per layer (Shield | Armor | Hull side by side), its HP under the name and four gauges filled to the exact resist; the gauge text is
   * the whole percent the game prints, its title the value with one decimal, and the gauge is a meter of that whole percent. U+200B after each comma of the HP lets a capital figure break there.
   */
  function layerEls(ev: Evaluation): HTMLElement[] {
    const layers = layersOf(ev);
    if (layers.length === 0) return [];
    const cols = layers.map((l) => {
      const name = t(`fm.rail.layer.${l.layer}` as StringId);
      const gauges = l.resists.map((r) => {
        const exact = Math.round(r.exact * 1000) / 10;
        const type = t(`fm.rail.dmg.${r.dmg}` as StringId);
        return el(doc, 'div', { cls: 'fm-gauge', attrs: { 'data-dmg': r.dmg, 'role': 'meter', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': r.shown, 'aria-label': t('fm.rail.gauge', { layer: name, type, n: r.shown }) } },
          el(doc, 'span', { cls: 'fm-gauge-k', text: type }),
          el(doc, 'span', { cls: 'fm-gauge-bar', attrs: { 'aria-hidden': true } }, el(doc, 'i', { style: { '--v': `${exact.toFixed(1)}%` } })),
          el(doc, 'b', { cls: 'fm-gauge-v', attrs: { title: `${exact.toFixed(1)}%` }, text: `${r.shown}%` }));
      });
      return el(doc, 'div', { cls: 'fm-lay', attrs: { 'data-layer': l.layer } },
        el(doc, 'div', { cls: 'fm-lay-h' }, el(doc, 'span', { text: name }), el(doc, 'b', { text: t('fm.rail.hp', { n: formatNumber(floorTo(l.hp)).replace(/,/g, ',\u200b') }) })), ...gauges);
    });
    return [el(doc, 'div', { cls: 'fm-lays' }, ...cols)];
  }

  function statBlocks(ev: Evaluation): HTMLElement[] {
    const out: HTMLElement[] = [resourcesBlock(ev)];
    for (const b of BLOCKS.filter((x) => x !== 'resources')) {
      const { big, rows } = rowsOf(b, ev);
      if (big === undefined && rows.length === 0) continue;
      const bigEl = big === undefined ? null : el(doc, 'div', { cls: 'fm-big', attrs: { title: b === 'dps' ? t('fm.ed.20.tip') : undefined }, text: big });
      out.push(block(b, ev, [bigEl, ...(b === 'tank' && bigEl !== null ? damagePicker() : []), ...(b === 'tank' ? layerEls(ev) : []), ...rows.map((r) => kvRow(r.k, r.v))]));
    }
    return out;
  }

  /** The price block. `off` draws nothing: no heading, no hint. */
  function priceBlock(fit: EngineFit): HTMLElement | null {
    const p = hooks.prices?.state(fit);
    if (p === undefined || p.kind === 'off') return null;
    const note = p.kind === 'ready' && p.source !== undefined && p.source !== '' ? t('fm.pr.estimate.src', { source: p.source }) : t('fm.pr.estimate');     // the name comes from the answer, never fixed here
    const estimate = el(doc, 'p', { cls: ['fm-small', 'fm-muted'], text: note });
    const head = el(doc, 'h3', { cls: 'fm-blk-h', text: t('fm.pr.title') });
    if (p.kind === 'unavailable') return el(doc, 'div', { cls: 'fm-blk' }, head, el(doc, 'p', { cls: 'fm-small', text: t('fm.pr.none') }));
    if (p.kind === 'loading') return el(doc, 'div', { cls: 'fm-blk' }, head, el(doc, 'div', { cls: 'fm-big', text: t('fm.pr.loading') }), estimate);
    const left = p.unpriced > 0 ? el(doc, 'p', { cls: ['fm-small', 'fm-muted'], text: t(plural(p.unpriced, { one: 'fm.pr.left.one', other: 'fm.pr.left.other' }) as 'fm.pr.left.one', { n: p.unpriced }) }) : null;
    return el(doc, 'div', { cls: 'fm-blk' }, head,
      el(doc, 'div', { cls: 'fm-big', attrs: { title: fmtIskFull(p.total) } }, `${t('fm.pr.value', { isk: fmtIsk(p.total) })} `, el(doc, 'small', { text: t('fm.pr.unit') })), estimate, left);
  }

  function validity(n: Numbers): HTMLElement | null {
    if (n.header === null) return null;
    const why = hooks.why;
    const view = missingSkillView(n.violations, { hullSkills: app.editor()?.hullSkills() ?? new Set<number>(), expanded: showAllMissing });
    const items = view.lines.map((l) => {
      const li = el(doc, 'li', { attrs: { 'data-sev': l.severity === 'soft' ? 'soft' : undefined } });
      const code = l.resource;
      if (why === undefined || code === null) { li.textContent = l.text; return li; }
      const b = tracked(`why:${code}`, el(doc, 'button', { cls: ['fm-btn', 'is-sm'], attrs: { type: 'button', 'aria-expanded': why.current() === code }, text: pt('fm.rail.act.why') }));
      b.addEventListener('click', () => { if (why.current() === code) why.close(); else why.open(code as WhyCode); });
      li.appendChild(el(doc, 'span', {}, `${l.text} `, b));
      return li;
    });
    let more: HTMLElement | null = null;
    if (view.moreText !== null) {
      const all = tracked('missing:all', el(doc, 'button', { cls: ['fm-btn', 'is-sm'], attrs: { type: 'button' }, text: t('fm.ed.8.showAll') }));
      all.addEventListener('click', () => { showAllMissing = true; pendingFocus = null; render(); });
      more = el(doc, 'div', { cls: 'fm-acts' }, el(doc, 'span', { cls: 'fm-small', text: view.moreText }), all);
    }
    return el(doc, 'div', { cls: ['fm-blk', 'is-bad'], attrs: { role: 'alert' } }, el(doc, 'h3', { cls: 'fm-blk-h', text: n.header }), items.length === 0 ? null : el(doc, 'ul', { cls: 'fm-viol' }, ...items), more);
  }

  function render(): void {
    if (dead) return;
    const active = doc.activeElement;
    const focusKey = pendingFocus ?? (active === null ? undefined : keys.get(active as Element));
    pendingFocus = null;
    keys.clear();
    const ed = app.editor();
    const es = engineState();
    const open = ed !== null && ed.state() === 'open';
    const docKey = open ? ed.doc()?.rowId ?? '' : '';
    if (docKey !== missingFor) { missingFor = docKey; showAllMissing = false; }
    const kids: Kid[] = [];
    if (es === 'absent') kids.push(header(), message('warn', 'status', t('fm.ed.5'), false));
    else if (es === 'starting') kids.push(header(), message('own', 'status', t('fm.ed.2'), true));
    else if (es === 'stopped') {
      const retry = tracked('retry', el(doc, 'button', { cls: ['fm-btn', 'is-sm'], attrs: { type: 'button' }, text: t('fm.ed.4.act.retry') }));
      retry.addEventListener('click', () => { void app.engine().info().catch(() => undefined); });
      kids.push(header(), message('bad', 'alert', t('fm.ed.4'), false, el(doc, 'div', { cls: 'fm-acts' }, retry)));
    } else if (!open || ed === null) kids.push(header());
    else {
      const n = ed.numbers();
      if (n.state === 'unavailable') {
        const retry = tracked('retry', el(doc, 'button', { cls: ['fm-btn', 'is-sm'], attrs: { type: 'button' }, text: t('fm.ed.4.act.retry') }));
        retry.addEventListener('click', () => { void app.engine().info().catch(() => undefined); });
        kids.push(header(), message('bad', 'alert', t('fm.ed.4'), false, el(doc, 'div', { cls: 'fm-acts' }, retry)));
      } else {
        const busy = n.state === 'computing' || (n.state === 'none' && n.evaluation === null);
        const spin = busy ? [el(doc, 'span', { cls: 'fm-spin', attrs: { 'aria-hidden': true } }), el(doc, 'span', { cls: 'fm-sr-only', attrs: { role: 'status' }, text: t('fm.ed.3.sr') })] : [];
        const ev = n.evaluation;
        const fit = ed.doc()?.fit;
        const blocks = ev === null ? [] : [validity(n), ...statBlocks(ev), fit === undefined ? null : priceBlock(fit)];
        const src = hooks.source;
        const flying = hooks.flyas?.chosen() != null;                                  // a chosen pilot hides the what-if (its numbers are the pilot's)
        const rows = !flying && src?.whatIf() != null && fit !== undefined ? src.whatIfRows(fit) : null;
        const whatIf: Kid[] = flying || src?.whatIf() == null ? [] : [banner(doc, src), rows === null ? null : whatIfTable(doc, src, rows, tracked)];
        kids.push(el(doc, 'div', { cls: 'fm-rail', attrs: { 'aria-busy': busy ? true : undefined } }, header(spin), implantLine(), ...flyNotes(), ...implantNotes(), ...noticeEls(doc, hooks.source?.notices(ev) ?? []), ...whatIf, ...blocks));
      }
    }
    replace(host, kids);
    if (focusKey !== undefined) for (const [e, k] of keys) if (k === focusKey) { (e as HTMLElement).focus(); break; }
    if (pop !== null) syncPop();
  }

  /** While an evaluation is pending, render again when it settles. */
  function watch(): void {
    const ed = app.editor();
    if (ed === null || watching || dead || ed.state() !== 'open' || ed.numbers().state !== 'computing') return;
    watching = true;
    void ed.settled().then(() => { watching = false; if (!dead) { render(); watch(); } });
  }
  const again = (): void => { render(); watch(); hooks.why?.refresh(); };

  const unsubApp = app.subscribe(again);
  const unsubSource = hooks.source?.onChange(again);
  const unsubImplants = [hooks.implants?.onChanged(again), hooks.implants?.onCloneGone(again)];
  const unsubPrices = hooks.prices?.onChange(again);
  // The rail is mounted before app.start() creates the editor, so on stopped -> ready (or starting -> ready) this handler runs BEFORE the editor's own: render once
  // now, then once more after the editor has started its evaluation, so the rail shows "Updating stats" and then the numbers instead of staying blank.
  const unsubEngine = app.engine().onState(() => { again(); void Promise.resolve().then(() => { if (!dead) again(); }); });
  again();
  return {
    refresh: again,
    destroy() { dead = true; unsubApp(); unsubSource?.(); for (const u of unsubImplants) u?.(); unsubPrices?.(); unsubEngine(); whyUnsub?.(); closePop(false); replace(host, []); },
  };
}
