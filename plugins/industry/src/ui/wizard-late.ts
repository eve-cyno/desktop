// Steps 4 to 7 of the New project wizard, Build or buy, Stock, Who and Review, as plugin-industry-wizard.html draws them.
// Every step draws into the body the shell hands it. Reads (plan, stock, skills, running jobs) are live and kept for the session only; the
// wizard state holds user choices and ESI ids, and that is all the draft saves.
import { el, grp, icon, iskShort } from './dom.js';
import { dur } from './slots.js';
import { slotLaneView } from './slot-lane.js';
import type { By } from './slot-lane.js';
import { startListView } from './start-list.js';
import { dropCopied, hubPrices, itemCell, priceCell } from './item.js';
import { MyMarketControl, myMarketName, nameOf } from './market.js';
import { slotBad } from './defaults-panel.js';
import { INV_KEYS, capName, haulText as haulTextOf, invBad, invText, slotText } from './assume-rows.js';
import type { InvT } from './assume-rows.js';
import { DRAWER_FIELDS, drawerView, pricesRow, redrawDrawer, setupLine, widthOf } from './assume-drawer.js';
import type { SlotPilotOpts } from './assume-drawer.js';
import { invalid } from './defaults-panel.js';
import { fixedOf } from '../prices/haul.js';
import { STAGES, labelNodes } from '../plan/labels.js';
import type { Label, Stage } from '../plan/labels.js';
import { FAILED_RETRY_MS, ageMs, freshUntil, type MarketCell, type PriceCell } from '../prices/cache.js';
import { STORE_FULL_TEXT } from '../store/budget.js';
import { HUB_NAMES, iskFull } from './prices.js';
import { LABELS_MANY, capJobsText, overCapText, planJobsText, readFailure, uncutText } from './codes.js';
import { copyRunsOf } from '../plan/flip-levels.js';
import { THIRTY_DAYS_S } from '../plan/longest.js';
import { PlanSizeError, planErrTitle } from '../plan/job-guard.js';
import type { SlotCount } from '../plan/slots.js';
import { haulFromDefaults, readDefaults } from '../plan/defaults.js';
import { OFFICIAL, STAGE_NAME, bpModel, btn, chip, errText, facilityPlaces, groupWords, head, plainError, sentence, lab, msg, outsideRows, planNodes, rowsFor, skeleton, targetsOf, toggle, whereGroups } from './wizard-steps.js';
import type { Assume, MyMarket, SlotLimits } from '../store/schema.js';
import type { Ctx, Group, PlanNode, StepView } from './wizard-steps.js';
import { assumeKey, covered, days, dayText, endOf, fullPlan, homeBooks, homeLanded, homeSince, inputOf, keepHomeFailures, booksOld, booksRead, nextBookEnd, oldBooks, planProv, pricedFrom, pricedPart, priceMove, readsAt, rowsPlan, samePricesAs, sameProvAs, totalWithHaul, volumesLate, expiredHub, liveAfterRead, MARKET_READ_MS, REVIEW_FIRST_MS, liveOf, pilotsOf, planLike, marketCellOf, nextPriceEpoch, pooled, PLACEMENT_CODES, stateAt } from './wizard-plan.js';
import { HUB_LABEL, heldCost, marketReady, shortfallOf, withSide } from '../prices/basis.js';
import type { BasisFrom, Haul, StoredBasisV2 } from '../prices/basis.js';
import { noEntryWhy, type NoEntryWhy } from '../prices/entry.js';
import { duration } from '../plan/assist.js';
import { laneView, lengthText } from './lane.js';
import { createM1 } from './m1.js';
import type { M1At } from './m1.js';
import { stayPut } from './stay-put.js';
import { hubStockPrice, stockLines, sumAll } from './pay.js';
import { formulaNotes } from './formulas.js';
import { ageless, agedText, aging, setOld, setText } from './ages.js';
import { basisText, unhauledText } from './basis-text.js';
import { AGAIN, BG_IDLE_MS, planQueue } from './plan-queue.js';
import { buildTree, rawList, rawView, treeList, treeNote, treeRow, viewBar, visibleTree } from './wizard-views.js';
import type { TreeNode, View } from './wizard-views.js';
import { bestOf, buildHint, closeNote } from './close.js';
import { buildsOf, buyGroup, decidedAlone, ownersOf, setOwners } from './group-buys.js';
import type { FormulaPart } from './close.js';
import type { BestMark, BuildHint } from './close.js';
import type { FJob, FNode, FPlan, PilotRead, PriceMove } from './wizard-plan.js';
import { homeNote, homeProgress, homeRead } from './home-line.js';
import { bookRetry, unrefTimer } from './book-retry.js';
import { counted } from '../plural.js';
import type { Timer } from '../prices/gateway.js';
import { busy, finishNote } from './busy.js';

export const HOOKS = ['busy', 'busy-text', 'busy-note', 'toast-error', 'toast-retry', 'decision-row', 'decision-toggle', 'cost-build', 'cost-buy', 'price-age', 'depth-fallback', 'hub-failed', 'retry', 'not-needed', 'not-needed-list', 'days-added', 'stock-place', 'stock-count-built', 'stock-reserve', 'stock-row', 'review-buy', 'privacy-line', 'age-stock', 'stock-state', 'official-state', 'pilot-pick', 'pilot-total', 'skills-state', 'sign-in', 'assist-note', 'review-summary', 'review-stage', 'review-check', 'blocked-step', 'edit-places', 'blocked-note', 'not-planned', 'assumed-more', 'assumed-list', 'outside-more', 'outside-list', 'blocked-amounts', 'stage-state', 'plan-state', 'msg-error', 'msg-loading', 'store-full', 'edit-facility', 'facility-places', 'facility-consent', 'price-progress', 'estimate-chip', 'cost-note', 'pin-stage', 'price-basis-line', 'old-basis-line', 'px-legend', 'cost-buy-b', 'cost-buy-m', 'total-market', 'basis-fallback', 'shortfall', 'shortfall-line', 'shortfall-sell', 'shortfall-buy', 'buy-totals', 'total-buy', 'total-alt', 'stock-cover', 'group-expand', 'decision-item', 'from-stock-chip', 'partial-line', 'noprice-line', 'split', 'split-qty', 'split-range', 'bought-chip', 'bought-line', 'assume-overcap', 'assume-capjobs', 'haul-off-notice', 'haul-tile', 'haul-topup', 'haul-flag', 'haul-unknown', 'buy-source', 'build-hint', 'finish-effect', 'stock-market', 'hint-note', 'home-scope-note', 'plan-gap', 'pilot-count', 'pilot-select-all', 'pilot-select-none', 'pilot-order', 'pilots', 'best-legend', 'best-mark'];
export const CLASSES = ['in-busy', 'in-lined', 'in-link', 'ind-lvls', 'in-blk', 'in-name', 'in-dim', 'in-mono', 'in-num', 'in-wchips', 'in-note', 'in-age', 'in-places', 'in-check', 'in-tiles', 'in-tile', 'in-lab', 'in-big', 'in-prog', 'in-rows', 'in-cols', 'in-row', 'in-w5', 'in-w7', 'in-w10', 'in-w11', 'in-w13', 'in-bbhint', 'in-bbfin', 'in-mkt', 'in-wpx', 'in-tot', 'in-subline', 'in-toggle', 'in-ico', 'in-toast', 'in-btn', 'in-m1', 'in-setup', 'in-card', 'in-pick', 'in-tl', 'in-n', 'in-chip', 'in-assist', 'in-xp', 'in-itemrow', 'in-split', 'in-err', 'in-notice', 'in-nact', 'ind-sub', 'ind-tile-wide', 'ind-src', 'in-pilot-head', 'in-pilot-order', 'in-pilots', 'in-best', 'in-part', 'in-tie', 'in-key'];
/** The Where group of a blocked node, drawn as one blocked row (`collapsed`) only when every node of the group that is needed is blocked. */
export interface BlockedGroup { text: string; placement: boolean; idle: Set<number>; under: Set<number>; keys: Set<string>; collapsed: boolean }
export function blockedView(groups: Group[], base: FPlan): { groups: Map<string, BlockedGroup>; underBlocked: Set<number> } {
  const out = new Map<string, BlockedGroup>();
  const underBlocked = new Set<number>();
  for (const b of base.blocked) {
    const bn = base.nodes.find((n) => n.key === b.node) ?? base.nodes.find((n) => n.typeId === b.typeId);
    const under = base.under.get(b.node) ?? new Set<number>();
    // The inputs nobody needs stay out of the stock fold even when the blocked node is in no group.
    for (const n of base.nodes) if (n.demand <= 0 && under.has(n.typeId)) underBlocked.add(n.typeId);
    const g = bn === undefined ? undefined : groups.find((x) => x.keys.includes(bn.key));
    if (bn === undefined || g === undefined) continue;
    const entry = out.get(g.id) ?? { text: b.code === 'supercap_requires_sotiyo' ? 'needs a Sotiyo in null security space' : b.text, placement: true, idle: new Set<number>(), under: new Set<number>(), keys: new Set<string>(), collapsed: false };
    out.set(g.id, entry);
    entry.placement = entry.placement && PLACEMENT_CODES.has(b.code);
    entry.keys.add(bn.key);
    for (const t of under) entry.under.add(t);
    for (const n of base.nodes) if (n.demand <= 0 && under.has(n.typeId)) entry.idle.add(n.typeId);
  }
  for (const g of groups) {
    const e = out.get(g.id);
    if (e === undefined) continue;
    const needed = g.keys.map((k) => base.nodes.find((n) => n.key === k)).filter((n) => n !== undefined && n.demand > 0);
    e.collapsed = needed.length > 0 && needed.every((n) => e.keys.has(n!.key));
  }
  return { groups: out, underBlocked };
}

/** The sub-line of a row planned without its invention (a plan past the job limit). */
const NO_INVENTION = 'Invention is not counted while the plan needs more than 5,000 jobs.';

export const STATES = ['warn', 'unknown', 'manual', 'esi', 'blocked'];

// The board draws this message through its msg('loading', ...) helper at run time, so the literal kind is not in its markup the design gate scans.
const LOADING = 'loading';
/** A plan made for a comparison: when it ends, what the project costs with it as far as it is priced and what has no price (null: not known), the priced formulas in that cost, and the prices it was made with. */
interface PlanEnd { end: number; cost: ReturnType<typeof pricedPart>; formulas: ReadonlyMap<number, bigint>; at: string }
/** What the project's cost rises by when a row is bought in place of built (the saving of Build), and the formulas only its Build has to buy, which are part of it. */
interface Saving { isk: bigint; formula: FormulaPart | null }
/** What Buy does to a row in place of Build: the seconds the finish comes sooner and the saving, at the prices `at`. Null: no answer. `lost`: new prices changed what Buy takes or the jobs, so the days are gone and the saving stands until the new one is in. */
interface Flip { days: number | null; saving: Saving | null; at: string | null; lost?: true }
/** Sets the best-price marks of a row for its hint. */
type Marker = (hint: BuildHint, saving: Saving | null) => void;
/** The formulas `build` buys and `bought` does not. */
const formulaPart = (build: PlanEnd, bought: PlanEnd): FormulaPart | null => {
  const only = [...build.formulas].filter(([id]) => !bought.formulas.has(id));
  return only.length === 0 ? null : { n: only.length, cost: only.reduce((x, [, isk]) => x + isk, 0n) };
};
const OLD_STOCK_MS = 2 * 3_600_000;
/** The wait after the last requested price before Build or buy re-plans from the new prices (ms). */
export const REPRICE_MS = 3000;
/** In these waits (15 s): while prices still land, the time from the first new one to a re-plan, and how long none may land before they count as standing still. */
const REPRICE_WAITS = 5;
/** In these waits (30 s): a group with a row that has no price at all stops waiting for it once none has landed for this long (a price call that hangs fails after 20 s, so the 15 s are too short). */
const GIVE_UP_WAITS = 10;
/**
 * Whether two plans have the same job set, which is what the finish dates come from: the same rows, and the same jobs on the same pilots, as long and
 * at the same times. Prices are not in it, but for a Buy: one without a price is left out of the plans. Which rows a group's Buy takes is up to that
 * group's date alone (`buyKeys`). The engine counts a running job's end from the clock, so between two reads of the clock a job that waits for
 * a slot starts sooner by the time that passed (whole seconds): that is the same job set.
 */
const sameJobs = (a: FPlan, b: FPlan): boolean => {
  const rows = (p: FPlan): string => JSON.stringify([p.nodes.map((n) => [n.key, n.demand, n.stock, n.buyCost === null && drawnDec.get(p)?.has(n.key) === true]), p.jobs.map((j) => [j.node, j.characterId, j.seconds])]);
  const from = pricedFrom(a)?.now, to = pricedFrom(b)?.now;
  const passed = from === undefined || to === undefined ? 0 : Math.max(0, (to - from) / 1000);
  const near = (x: number, y: number): boolean => y - x <= 1 && x - y <= passed + 1;
  return rows(a) === rows(b) && a.jobs.every((j, i) => near(j.start, b.jobs[i]!.start) && near(j.end, b.jobs[i]!.end));
};
// Quantities grouped like the money (grp, a space by threes): one number format on every step.
const nf = (n: number): string => Number.isInteger(n) ? `${n < 0 ? '-' : ''}${grp(String(Math.abs(n)))}` : String(n);

/** "just now", "N min ago", "N h ago", "N d ago". */
function agoText(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.floor(h / 24)} d ago`;
}
export { agoText };

/** The name a project gets: the picked item, or the first pasted item and a count. */
export function projectName(s: Ctx['s']): string {
  let name: string;
  if (s.paste.trim() !== '' && s.rows.length > 0) {
    const first = s.rows[0]!;
    const one = first.name ?? (first.target !== undefined ? `Type ${first.target.typeId}` : 'Project');
    name = s.rows.length === 1 ? one : `${one} + ${s.rows.length - 1} more`;
  } else name = s.selected?.name ?? 'Project';
  return name.slice(0, 100);
}

// ---- small parts ---------------------------------------------------------------------------------------------------------------------------
function check(t: string, id: string, label: string, on: boolean, flip: (v: boolean) => void): HTMLElement {
  const x = el('span', { cls: 'in-check', t });
  x.setAttribute('data-id', id); x.setAttribute('role', 'checkbox'); x.setAttribute('aria-checked', on ? 'true' : 'false');
  const mark = el('i', { text: on ? '✓' : '' });
  x.append(mark, document.createTextNode(label));
  x.addEventListener('click', () => {
    const v = x.getAttribute('aria-checked') !== 'true';
    x.setAttribute('aria-checked', v ? 'true' : 'false'); mark.textContent = v ? '✓' : '';
    flip(v);
  });
  return x;
}
function table(cls: string, heads: string[], rows: HTMLElement[], num?: readonly number[]): HTMLElement {
  const t = el('div', { cls: 'in-rows' });
  t.append(head(cls, heads, num), ...rows);
  return t;
}
function row(cls: string, t: string, id: string, heads: string[], cells: HTMLElement[]): HTMLElement {
  const r = el('div', { cls: `in-cols ${cls} in-row`, t });
  r.setAttribute('data-id', id);
  r.append(...cells.map((x, i) => lab(heads[i] ?? '', x)));
  return r;
}
/**
 * Stacked (main.css) a cell reads "<data-l>: <value>". A cell with nothing to show, or whose value already begins with that label, has none.
 */
const stackLabel = (cell: HTMLElement, label: string): void => {
  const v = cell.textContent ?? '';
  if (v === '' || v.startsWith(label)) cell.removeAttribute('data-l'); else cell.setAttribute('data-l', label);
};
/** Rule A: a table cell or tile shows short ISK and keeps the full figure (hundredths of ISK) in its title. */
/** True when the node is, or sits inside, a control of the row (a button, input, select, link, label or radio) below the row itself. */
const insideControl = (from: Node | null, row: Node): boolean => {
  for (let n: Node | null = from; n !== null && n !== row; n = n.parentNode) {
    const e = n as HTMLElement;
    if (['BUTTON', 'INPUT', 'SELECT', 'A', 'LABEL'].includes((e.tagName ?? '').toUpperCase()) || e.getAttribute?.('role') === 'radio') return true;
  }
  return false;
};
const iskCell = (node: HTMLElement, h: bigint | null): HTMLElement => { if (h !== null) node.setAttribute('title', `${iskFull(h)} ISK`); return node; };
const iskShortH = (h: bigint | null): string => iskShort(h === null ? null : Number(h) / 100);
/** The finish effect: what the finish date moves by if the row is built (+) or bought (the saving, −); empty where it does not move. */
export const finText = (diff: number, pick: 'build' | 'buy' | null): string => {
  // days() rounds to 0.1 d: a difference that would print as 0 d is no effect.
  if (days(Math.abs(diff)) === '0') return '';
  if (pick === 'buy') return diff > 0 ? `Finish \u2212${days(diff)} d if bought` : `Finish +${days(-diff)} d if bought`;
  return diff > 0 ? `Finish +${days(diff)} d if built` : '';
};
/** The quantity of type `c` that the jobs of node `m` take (`FPlan.takes`). */
const takeOf = (plan: FPlan, m: FNode, c: number): bigint => plan.takes.get(m.key)?.get(c) ?? 0n;
/** The quantity of `n` the built rows of its group take: it is already inside their build cost, so the group does not buy it again. */
const takenBy = (plan: FPlan, built: readonly FNode[], n: FNode): number => built.reduce((a, m) => (m === n ? a : a + Number(takeOf(plan, m, n.typeId))), 0);
/** HalfUp(x * t / d) in BigInt. */
const halfUp = (x: bigint, t: bigint, d: bigint): bigint => (2n * x * t + d) / (2n * d);
/**
 * The Build total of a group: the build costs of its built rows, less what the engine rolled into a parent's build cost from a child that is itself
 * a row (that child's share, `take / demand` of its build cost, rounded half up once per pair). Null while one build cost is missing.
 */
const groupBuild = (plan: FPlan, built: readonly FNode[]): bigint | null => {
  const sum = sumAll(built.map((n) => n.buildCost));
  if (sum === null) return null;
  let out = sum;
  for (const m of built) for (const c of built) {
    if (c === m || c.buildCost === null || c.demand <= 0) continue;
    const t = takeOf(plan, m, c.typeId);
    if (t > 0n) out -= halfUp(c.buildCost, t, BigInt(c.demand));
  }
  return out;
};

/** Runs `fn` now when the wait is 0, else after the wait; a new call replaces a pending one. */
function debouncer(c: Ctx): { run(fn: () => void): void; stop(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    run(fn) {
      const ms = c.deps.debounceMs ?? 300;
      if (timer !== undefined) clearTimeout(timer);
      if (ms <= 0) { timer = undefined; fn(); } else timer = setTimeout(fn, ms);
    },
    stop() { if (timer !== undefined) clearTimeout(timer); timer = undefined; },
  };
}
/** The slots the project may use: a pilot's count, cut to the limit set for the project where there is one. */
const capSlots = (total: SlotCount, limit: Partial<SlotCount> | undefined): SlotCount => ({
  manufacturing: Math.min(total.manufacturing, limit?.manufacturing ?? total.manufacturing),
  science: Math.min(total.science, limit?.science ?? total.science),
  reactions: Math.min(total.reactions, limit?.reactions ?? total.reactions),
});
async function labelsOf(c: Ctx): Promise<{ nodes: PlanNode[]; labels: Map<number, Label>; groups: Group[] }> {
  const targets = targetsOf(c.s);
  if (targets === undefined) throw new Error('The project has no usable target.');
  const nodes = await planNodes(c, targets);
  const labels = await labelNodes(nodes, c.deps.client);
  return { nodes, labels, groups: whereGroups(nodes, labels) };
}
/** `labels` with the nodes of `plan` it lacks: the blueprints to copy or invent, which only the plan itself has. */
async function withPlanLabels(c: Ctx, labels: ReadonlyMap<number, Label>, plan: FPlan): Promise<Map<number, Label>> {
  return new Map([...await labelNodes(plan.nodes.filter((n) => !labels.has(n.typeId)), c.deps.client), ...labels]);
}
/** The keys of a drawn plan's nodes that only the all-build plan has: the nodes below a bought node, which the decided plan leaves out. */
const ghosts = new WeakMap<FPlan, ReadonlySet<string>>();
/** The open groups of the time lane, per wizard visit: the state of the wizard owns the set. */
const laneOpenOf = new WeakMap<object, Set<string>>();
const ghostOf = (plan: FPlan, key: string): boolean => ghosts.get(plan)?.has(key) === true;
/**
 * The all-build plan of a drawn plan that has bought nodes: the Tree draws what hangs below a bought node from its edges, as ghost rows (a type shared
 * with a built parent is live there), and the best-price marks judge a bought node's Build cost by it.
 */
const allBuild = new WeakMap<FPlan, FPlan>();
/**
 * The Buy set a drawn plan was made from. The player's choice may be newer: the plan on screen stays until the re-plan lands, and longer when it fails.
 * Not read from `planProv`, which a plan of rows only does not have.
 */
const drawnDec = new WeakMap<FPlan, ReadonlySet<string>>();
/** The nodes of a plan by type, in the plan's order; made once per plan. */
const byType = new WeakMap<FPlan, ReadonlyMap<number, readonly FNode[]>>();
const nodesOf = (plan: FPlan, typeId: number): readonly FNode[] => {
  let m = byType.get(plan);
  if (m === undefined) {
    const out = new Map<number, FNode[]>();
    for (const n of plan.nodes) { const l = out.get(n.typeId); if (l === undefined) out.set(n.typeId, [n]); else l.push(n); }
    byType.set(plan, m = out);
  }
  return m.get(typeId) ?? [];
};
/** The plan, or only its rows (`tooMany` says why) when it is refused for its size. */
const orRows = (c: Ctx, buy: ReadonlySet<string>): Promise<FPlan> =>
  fullPlan(c, buy).catch((e: unknown) => { if (e instanceof PlanSizeError) return rowsPlan(c, buy, e); throw e; });
/**
 * The plan Build or buy draws: the plan with the user's decisions. The nodes below a bought node are not in it; they stay as rows from the cached
 * all-build plan (the same cache the what-if plans use), marked in `ghosts`, so a parent set back to Build shows them without a fresh plan.
 */
async function decidedPlan(c: Ctx): Promise<FPlan> {
  // Taken once: the state may move on while a plan is made.
  const buy: ReadonlySet<string> = new Set(c.s.dec);
  const dec = await orRows(c, buy);
  drawnDec.set(dec, buy);
  if (buy.size === 0) return dec;
  // The all-build plan only adds the ghost rows: when it is too large, its rows alone do.
  const full = await orRows(c, new Set());
  const have = new Set(dec.nodes.map((n) => n.key));
  const gone = full.nodes.filter((n) => !have.has(n.key));
  // A bought node whose inputs all stay live under another parent has no gone node, but the Tree still draws them below it as ghost rows.
  if (gone.length === 0 && ![...buy].some((k) => (full.takes.get(k)?.size ?? 0) > 0)) return dec;
  const merged: FPlan = { ...dec, nodes: [...dec.nodes, ...gone] };
  ghosts.set(merged, new Set(gone.map((n) => n.key)));
  allBuild.set(merged, full);
  drawnDec.set(merged, buy);
  sameProvAs(merged, dec);
  samePricesAs(merged, dec);
  return merged;
}
/** The plan nodes of a group a Buy choice applies to: those the plan can buy and the stock does not cover whole. A node below a bought node is not decided. */
const buyKeys = (g: Group, plan: FPlan): string[] => g.keys.filter((k) => !ghostOf(plan, k) && plan.nodes.some((n) => n.key === k && n.buyCost !== null && !covered(n)));
/** Sets a toggle's pressed button in place (no redraw). */
const setToggle = (host: HTMLElement, active: number): void => {
  [...host.childNodes].forEach((b, j) => (b as HTMLElement).setAttribute('aria-pressed', j === active ? 'true' : 'false'));
};
/** The group Build or Buy toggle's state: all eligible keys bought, none, or a mix. */
const groupState = (dec: ReadonlySet<string>, keys: readonly string[]): 'build' | 'buy' | 'mixed' => {
  const picked = keys.filter((k) => dec.has(k)).length;
  return picked === 0 ? 'build' : picked === keys.length ? 'buy' : 'mixed';
};
/** The hint of a split item, and of a group with items on both sides. */
const PART_BOUGHT = 'Part bought, part built';
/** Items computed at once for Days added; the rest wait until they scroll into view (or until the first ones are done). */
export const ITEM_DAYS_EAGER = 12;
/** The wait for one Time view plan call, ms. */
const GANTT_TIMEOUT_MS = 30000;
/** The one "Prices: n of m" count Build or buy and Review share: the hub's depth reads (my market is never waited for). */
const progressOf = (c: Ctx, base: { typeIds: Iterable<number> }, current = false): { n: number; m: number } | null => {
  // Only the types liveOf asked the cache for (a PI node has no cell), counted as read once their depth landed: an expiry does not undo it.
  const ids = [...new Set(base.typeIds)];
  const count = c.deps.prices.readCount ?? c.deps.prices.settledCount;
  return count === undefined || ids.length === 0 ? null : count.call(c.deps.prices, ids, current);
};

/** A first load of Build or buy shorter than this shows the skeleton only, ms. */
const FIRST_WORDS_MS = 1_000;
/** The status line stands empty in the page this long before it gets its text: a screen reader speaks a change, not a line that arrives with its text. */
const FIRST_SPEAK_MS = 100;
/** The count is spoken at most this often, ms. */
const FIRST_SPEAK_EVERY_MS = 30_000;
const FIRST_TEXT = 'Reading prices from the order book…';
/** The first load of Build or buy in words (board frames 112 and 113): what it waits for and how many prices are read, above the skeleton. */
function firstLoadBlock(timer: Timer, progress: () => { n: number; m: number } | null, show: (block: HTMLElement) => void): { start(): void; refresh(): void; stop(): void } {
  let handle: unknown = null, block: HTMLElement | null = null;
  let count: HTMLElement | null = null, fill: HTMLElement | null = null;
  // The highest count shown over `of` types. The cache can take a read back during the load (a failed type's hold ends, a depth grows old); the shown count does not fall.
  let high = 0, of = 0;
  const status = el('span');
  status.setAttribute('role', 'status');
  status.setAttribute('style', 'position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)');
  const later = (fn: () => void, ms: number): void => { handle = timer.set(() => { handle = null; fn(); }, ms); };
  const refresh = (): void => {
    const pg = block === null ? null : progress();
    // No count is shown before the types are known.
    if (block === null || pg === null || pg.m === 0) return;
    if (count === null || fill === null) {
      count = el('p', { cls: 'in-age', t: 'price-progress' });
      fill = el('i');
      const bar = el('div', { cls: 'in-prog', t: 'msg-loading' });
      bar.setAttribute('style', 'flex:1 1 120px');
      bar.append(fill);
      const wrap = el('div', { cls: 'in-wchips' });
      wrap.append(count, bar);
      block.insertBefore(wrap, status);
    }
    high = pg.m === of ? Math.max(high, pg.n) : pg.n;
    of = pg.m;
    count.textContent = `${high} of ${of} prices read`;
    fill.setAttribute('style', `width:${Math.round((high / of) * 100)}%`);
  };
  const speak = (): void => {
    refresh();
    const text = `Planning. ${FIRST_TEXT}${count === null ? '' : ` ${count.textContent}.`}`;
    if (status.textContent !== text) status.textContent = text;
    later(speak, FIRST_SPEAK_EVERY_MS);
  };
  return {
    /** Starts the wait; a load that takes over from one still waiting goes on with its block and its timer. */
    start: () => {
      if (handle !== null) return;
      later(() => {
        block = msg(LOADING, 'plan-state', 'Planning', FIRST_TEXT);
        block.append(status);
        refresh();
        show(block);
        later(speak, FIRST_SPEAK_MS);
      }, FIRST_WORDS_MS);
    },
    refresh,
    stop: () => { if (handle !== null) timer.clear(handle); handle = null; block = count = fill = null; high = of = 0; status.textContent = ''; },
  };
}

/** The price progress line with its bar; Build or buy and Review (market read pending) draw the same one. */
const progressBlock = (pg: { n: number; m: number }, failed = 0, hubFailed = false): HTMLElement[] => {
  const bar = el('div', { cls: 'in-prog', t: 'msg-loading' });
  bar.setAttribute('style', 'flex:1 1 120px');
  const fill = el('i');
  fill.setAttribute('style', `width:${Math.round((pg.n / pg.m) * 100)}%`);
  bar.append(fill);
  const wrap = el('div', { cls: 'in-wchips' });
  // The count of a failed read is apart; those cells are settled but were not read from the order book.
  wrap.append(el('p', { cls: 'in-age', t: 'price-progress', text: failed > 0 ? `Prices: ${pg.n - failed} of ${pg.m} read, ${failed} failed` : `Prices: ${pg.n} of ${pg.m} read from the order book` }), bar);
  if (hubFailed) wrap.append(chip('hub-failed', 'blocked', 'Hub prices not read'));
  return [wrap];
};
/** the progress line once every read has settled and some failed: the count apart, the chip, no bar. */
const failedBlock = (pg: { n: number; m: number }, failed: number): HTMLElement[] => {
  const wrap = el('div', { cls: 'in-wchips' });
  wrap.append(el('p', { cls: 'in-age', t: 'price-progress', text: `Prices: ${pg.n - failed} of ${pg.m} read, ${failed} failed` }), chip('hub-failed', 'blocked', 'Hub prices not read'));
  return [wrap];
};
/** The types of the plan whose hub depth read ended in a failure. */
const hubFailedIds = (c: Ctx, base: FPlan): number[] =>
  [...new Set(base.nodes.map((n) => n.typeId))].filter((t) => { const x = c.deps.prices.cell?.(t); return x !== undefined && x.state === 'failed' && !x.pending; });
/** The wait in the sibling Try again button of the Prices page (`prices.ts`): the time of day the cache asks again, "HH:MM UTC". */
const utcAt = (ms: number): string => `${new Date(ms).toISOString().slice(11, 16)} UTC`;
/** When the cache asks the failed hub cells again (it holds each for FAILED_RETRY_MS after its failure); the earliest, or null with no time on any. */
const hubRetryAt = (c: Ctx, ids: readonly number[]): number | null => {
  const at = ids.map((t) => Date.parse(c.deps.prices.cell?.(t)?.error?.at ?? '')).filter((x) => Number.isFinite(x));
  return at.length === 0 ? null : Math.min(...at) + FAILED_RETRY_MS;
};
/** The hub read failed; the plan uses what has been read, and Try again asks for the failed cells once the cache's hold is over (as Try again on the Prices page). */
const hubError = (hub: string, again: () => void, retryAt: number | null, now: number, failed: ReadonlyArray<PriceCell | undefined>): HTMLElement => {
  // A book read before stays in use (withStale), so only a type without one is an estimate.
  const kept = failed.flatMap((x) => (x?.depth === undefined ? [] : [Date.parse(x.depth.fetchedAt)]));
  const used = (at: number): string => kept.length === 0 ? 'are estimates' : `use the order books read ${agoText(at - Math.min(...kept))}${kept.length < failed.length ? ', and estimates where none was read' : ''}`;
  const wait = retryAt !== null && now < retryAt;
  const text = (at: number): string => `Costs below ${used(at)}. Next stays enabled, and the plan uses what has been read.${wait ? ` It tries again at ${utcAt(retryAt)}.` : ' It tries again every minute.'}`;
  const m = msg('error', 'msg-error', `The ${hub} prices could not be read`, text(now), btn('retry', 'Try again', { off: wait, on: again }));
  return aging(m, now, (at) => setText(m.childNodes[1]!, text(at)));
};
/** The progress area: the bar while reads run, the failed count apart, or nothing. */
const progressArea = (c: Ctx, base: FPlan): HTMLElement[] => {
  const hub = progressOf(c, base);
  if (hub === null) return [];
  // The books of the hub and of Home, as the first load counts them.
  const home = homeRead(c, base), pg = { n: hub.n + home.n, m: hub.m + home.m };
  const k = Math.min(hubFailedIds(c, base).length, hub.n), failed = k + home.failed;
  return pg.n < pg.m ? progressBlock(pg, failed, k > 0) : k > 0 ? failedBlock(pg, failed) : [];
};
/** Hub depth that expired is read again on entry; each counts until it has landed or failed. */
const waitProgress = (c: Ctx, hubWait: readonly number[] = []): HTMLElement[] => {
  const hubLeft = hubWait.length === 0 || c.deps.prices.settledCount === undefined ? 0 : hubWait.length - c.deps.prices.settledCount(hubWait).n;
  return hubLeft > 0 ? progressBlock({ n: hubWait.length - hubLeft, m: hubWait.length }) : [];
};
/** What the figures wait for: a volume is named only while one the plan hauls with is not read (`volumesLate`). */
const waitsFor = (volumes: boolean): string => (volumes ? 'order book or volume' : 'order book');
/** `books`: how many of the plan's order books are still out, for a page that counts them. */
const estimateText = (volumes: boolean, books?: { out: number; of: number }): string => {
  if (books === undefined || books.out === 0 || books.of < 2) return `Estimates until the ${waitsFor(volumes)} is read`;
  const left = books.out === books.of ? `${books.of} order books` : `the ${books.out === 1 ? 'last' : `last ${books.out}`} of ${books.of} order books`;
  return `Estimates until ${left}${volumes ? ' and the item volumes are' : books.out === 1 ? ' is' : ' are'} read`;
};
/** The mark when nothing is being read, but books in the total are past their age; the title says what to do. */
const OLD_BOOKS = 'Estimate: some order books are old';
const estimateChipRow = (volumes: boolean): HTMLElement => {
  const wrap = el('div', { cls: 'in-wchips' });
  wrap.append(chip('estimate-chip', 'esi', estimateText(volumes)));
  return wrap;
};
/** What to do about books that are past their age: the wizard reads none again by itself while a page is open. */
const OLD_BUILD = 'Some order books are old now. Opening Review reads them again.';
const OLD_REVIEW = 'Some order books are old now. Go Back, then open Review again to read them.';
/** The end of the line that names the age of the prices on Build or buy, once books in the total are old. */
const oldTail = (hub: boolean): string => (hub ? ', now old. Opening Review reads them again.' : '. Some Home orders are old now. Opening Review reads them again.');
/** How newer prices moved a total, as "470 M → 516 M ISK"; null when the short figures are the same, '' when only the fact is sure. */
export const moveText = (m: PriceMove | null): string | null => {
  if (m === null || m === 'newer') return m === null ? null : '';
  const a = iskShortH(m.from), b = iskShortH(m.to);
  return a === b ? null : `${a.replace(/ ISK$/, '')}${m.estimate ? ' (an estimate)' : ''} \u2192 ${b}`;
};
/** What Review was priced at (`basis`), the age of the oldest order book in the total and, once some are old, how to read them again. */
function pricedText(c: Ctx, plan: FPlan, basis: string, now: number): string {
  const read = booksRead(plan), old = oldBooks(c, plan), at = Math.min(read.hub ?? Infinity, read.home ?? Infinity), oldAt = Math.min(old.hub ?? Infinity, old.home ?? Infinity);
  // A basis of one market takes the age as its own; else the age is not said of a market it does not belong to.
  if (oldAt === Infinity) return at === Infinity ? `Priced at ${basis}.` : /[,;]/.test(basis) ? `Priced at ${basis}. Order books read ${agoText(now - at)}.` : `Priced at ${basis}, read ${agoText(now - at)}.`;
  return oldAt === at && !/[,;]/.test(basis) ? `Priced at ${basis}, read ${agoText(now - oldAt)}, now old. Go Back, then open Review again.`
    : `Priced at ${basis}. Some order books, read ${agoText(now - oldAt)}, are old now. Go Back, then open Review again.`;
}
/** Calls `old` once a book in the total of `plan` is past its age, at once when one is already; one timer, for the next book to get there. The result stops it. */
function whenBooksOld(c: Ctx, plan: FPlan, old: () => void): () => void {
  const timer = c.deps.timer ?? unrefTimer;
  let h: unknown = null;
  const look = (): void => {
    h = null;
    if (booksOld(c, plan)) { old(); return; }
    const at = nextBookEnd(c, plan);
    if (at !== null) h = timer.set(look, at - c.deps.clock.now());
  };
  look();
  return () => { if (h !== null) timer.clear(h); h = null; };
}
const estimateTail = (volumes: boolean): HTMLElement[] => [estimateChipRow(volumes), el('p', { cls: 'in-note', t: 'cost-note', text: `Rows show estimates first; each price is replaced as its ${waitsFor(volumes)} arrives. Next stays enabled, and the plan uses what has been read.` })];

// ---- step 4: Build or buy ------------------------------------------------------------------------------------------------------------------
/** A failed re-plan, as the in-place error and the toast both name it. */
const PLAN_FAILED = 'The plan could not be updated.';
const PRICES_FAILED = 'The prices could not be updated.';
/** What a caller adds to a change: `landed` runs when it takes (at once or on a Retry), ahead of its draw; `retry` is what the toast's Retry does to make it again, from the values in
 *  effect then; `key` names the setting when it is a part of its row (one slot count): the same name its waiting commit has. */
interface ApplyHooks { landed?: () => void; retry?: () => Promise<unknown> | void; key?: string }
/** A step that failed and is still owed: how the error names it, its reason, and what makes it again. */
interface FailedStep { title: string; err: string; run: () => Promise<unknown> | void }
/** The project the changes of Build or buy were made on: the plan input without what the change line itself records, and the pilots in the pool. */
const changesKey = (c: Ctx): string => {
  const { decisions: _d, priceBasis: _b, ...rest } = inputOf(c, targetsOf(c.s) ?? [], new Set(), null);
  return JSON.stringify([rest, pooled(c)]);
};
export function stepBuild(c: Ctx, body: HTMLElement): StepView {
  const { s, deps } = c;
  // The hub the price cache reads, by its short name.
  const hubKey = deps.hub ?? 'jita';
  const hub = HUB_NAMES[hubKey].split(' ')[0]!;
  let dead = false, seq = 0, loading = true, failure = '';
  /** The draft's Home: this step names it read-only; the stored default Home is edited on Projects > Defaults only. */
  const draftHome = (): MyMarket | null => s.basis?.home ?? null;
  const homeStore = { getMarket: draftHome };
  // The groups whose items are shown (session only).
  const open = new Set<string>();
  let drawn: { groups: Group[]; base: FPlan; labels: Map<number, Label> } | null = null;
  const wait = debouncer(c);
  // What this step asks the engine for, and when. A plan the player waits for goes first; the finish dates wait until the player
  // is idle, one at a time. Without a debounce (tests) the idle wait is one microtask.
  const q = planQueue({
    setTimer: (fn, ms) => {
      if (ms > 0) return { h: setTimeout(fn, ms) };
      const off = { off: false };
      queueMicrotask(() => { if (!off.off) fn(); });
      return off;
    },
    clearTimer: (x) => { const t = x as { h?: ReturnType<typeof setTimeout>; off?: boolean }; if (t.h !== undefined) clearTimeout(t.h); else t.off = true; },
    idleMs: Math.min(BG_IDLE_MS, deps.debounceMs ?? BG_IDLE_MS),
    pick: (keys) => nextDate(keys),
  });
  // What the step says about its work. The slot is one node for the whole step: every draw puts it into its new view bar, so
  // screen readers hear a text once. The table on screen is marked only while the player waits for a plan, not for the finish dates.
  const work = busy({ now: () => performance.now(), setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (h) => { clearTimeout(h as ReturnType<typeof setTimeout>); } });
  const busySlot = el('span', { cls: 'in-busy', t: 'busy' });
  const busyText = el('span', { t: 'busy-text' });
  busyText.setAttribute('role', 'status'); busyText.setAttribute('aria-live', 'polite'); busyText.setAttribute('aria-atomic', 'true');
  const busyNote = el('span', { t: 'busy-note' });
  busySlot.append(busyText, busyNote);
  let busyTable: HTMLElement | null = null;
  const paintBusy = (): void => {
    const v = work.view();
    if (busyText.textContent !== v.text) busyText.textContent = v.text;
    if (busyNote.textContent !== v.note) busyNote.textContent = v.note;
    if (v.text !== '') busyTable?.setAttribute('aria-busy', 'true'); else busyTable?.removeAttribute('aria-busy');
  };
  work.on(paintBusy);
  // A bump sets the count to nothing while the date at work runs on: "0 of 0" says nothing, so the note ends (`busy` keeps it up to the next text).
  q.on(() => { const p = q.pending(); work.note(p.bg > 0 && p.bgTotal > 0 ? finishNote(p.bgDone, p.bgTotal) : null); });
  /** The last request that ended on screen, drawn or failed. While `seq` is past it, a plan is on its way. */
  let doneSeq = 0;
  /** The latest plan is on screen, or has failed: what it answered is over. A decision or a price that still waits for its timer goes on. */
  const planned = (): void => {
    doneSeq = seq;
    if (!baseStale) work.end('plan');
    // A plan made for something else has read the new prices too: nothing is left to wait for.
    if (repriceTimer !== undefined && drawn !== null && !repriceDue(drawn.base)) { clearTimeout(repriceTimer); repriceTimer = undefined; }
    // What landed while a price re-plan ran goes into one more, after a pause in which the finish dates get their turn.
    if (again && repriceTimer === undefined && drawn !== null && repriceDue(drawn.base)) {
      work.start('reprice');
      repriceBy = performance.now() + landMs;
      startReprice(waitMs);
    }
    again = false;
    if (repriceTimer === undefined) work.end('reprice');
    datesGo();
  };
  let gen = 0;
  /** The finish dates queued or at work in this generation, and the group dates it has (null: asked, no answer or none in time). */
  const queued = new Set<string>();
  const groupDays = new Map<string, Flip>();
  /** When the plan with these Buys ends (`endKey`) and what it costs, in this generation: a finish date that starts again, after a re-plan for new prices, does not make it again. */
  const ends = new Map<string, PlanEnd>();
  /** The job set has changed, or may have: the finish dates asked for before it are not started any more. New prices alone do not do this (`reprice`). */
  const bump = (): void => { gen = q.bump(); queued.clear(); due.clear(); held.clear(); groupDays.clear(); ends.clear(); };
  /** The names and the plan of the state now: what the player waits for. */
  const planNow = (): Promise<{ groups: Group[]; labels: Map<number, Label>; base: FPlan }> => q.fg(async () => {
    const { groups, labels } = await labelsOf(c);
    const base = await decidedPlan(c);
    return { groups, labels: await withPlanLabels(c, labels, base), base };
  });
  let repriceTimer: ReturnType<typeof setTimeout> | undefined;
  const startReprice = (ms: number): void => { repriceTimer = setTimeout(() => { repriceTimer = undefined; void reprice(); }, ms); };
  /** The latest plan asked for new prices, and whether another was due while it ran: it is never dropped for a newer price, as on a large plan none would then end while prices land. */
  let priceSeq = 0, again = false;
  /** A price re-plan runs, and no change by the player has overtaken it. */
  const repricing = (): boolean => priceSeq === seq && seq !== doneSeq;
  // Prices land one by one, over minutes on a large plan. The days and savings are worked out from the first estimates as soon as the player is idle.
  // A re-plan leaves them on screen, and what its prices made out of date (`due`) is worked out once more when the prices stand still: until all have
  // landed, or none has for `landMs` (`stalled`).
  const waitMs = deps.repriceMs ?? REPRICE_MS, landMs = waitMs * REPRICE_WAITS, giveUpMs = waitMs * GIVE_UP_WAITS;
  let repriceBy = 0, landed = -1, stalled = false, gaveUp = false;
  let stallTimer: ReturnType<typeof setTimeout> | undefined, giveUpTimer: ReturnType<typeof setTimeout> | undefined;
  /** Some price the plan asked for has not been read, and prices still land. */
  const landing = (): boolean => {
    if (drawn === null || stalled) return false;
    const p = progressOf(c, drawn.base);
    return p !== null && p.n < p.m;
  };
  /** Another re-plan for new prices is due, runs or will come. */
  const moving = (): boolean => repriceTimer !== undefined || repricing() || landing();
  /** The finish dates of older prices (`stale`): they wait for the prices to stand still. */
  const due = new Set<string>();
  /** The groups (by id) that wait for the first price of a row: with it Buy takes one more row. */
  const held = new Set<string>();
  /** The price of this type is not in the plan yet: not read (an estimate may still turn into no price), or landed since. A failed one is settled. */
  const unsettled = (t: number, base: FPlan): boolean => {
    const was = base.priced.get(t);
    if (was === 'depth' || was === 'failed' || !base.typeIds.includes(t)) return false;
    const now = deps.prices.cell?.(t)?.state;
    if (now === 'depth' || now === 'failed') return true;
    return (deps.prices.readCount ?? deps.prices.settledCount)?.call(deps.prices, [t]).n === 0;
  };
  /** Whether a row of the group has no price at all and one may still come into the plan: a re-plan is due or runs, or prices land. */
  const groupWaits = (id: string): boolean => {
    const base = drawn?.base, g = drawn?.groups.find((x) => x.id === id);
    if (base === undefined || g === undefined || base.tooMany !== undefined) return false;
    if (repriceTimer === undefined && !repricing()) {
      const p = gaveUp ? null : progressOf(c, base);
      if (p === null || p.n >= p.m) return false;
    }
    return base.nodes.some((n) => g.keys.includes(n.key) && !ghostOf(base, n.key) && n.buyCost === null && !covered(n) && unsettled(n.typeId, base));
  };
  /** Asks for them once nothing holds them up. */
  const datesGo = (): void => {
    const redo = due.size > 0 && !moving();
    if (!redo && ![...held].some((id) => !groupWaits(id))) return;
    if (redo) due.clear();
    // Those that still wait are held again.
    held.clear();
    refreshAll();
  };
  /** Follows the count of read prices: each change starts the wait for the next one anew. */
  const watchLanding = (): void => {
    const n = drawn === null ? -1 : progressOf(c, drawn.base)?.n ?? -1;
    if (n === landed) return;
    landed = n; stalled = false; gaveUp = false;
    if (stallTimer !== undefined) clearTimeout(stallTimer);
    if (giveUpTimer !== undefined) clearTimeout(giveUpTimer);
    stallTimer = giveUpTimer = undefined;
    if (!landing()) return;
    stallTimer = setTimeout(() => { stallTimer = undefined; stalled = true; datesGo(); }, landMs);
    (stallTimer as { unref?(): void }).unref?.();
    giveUpTimer = setTimeout(() => { giveUpTimer = undefined; gaveUp = true; datesGo(); }, giveUpMs);
    (giveUpTimer as { unref?(): void }).unref?.();
  };
  // The Try again hold timer; the default is unref'd so it never keeps a process alive.
  const holdTimerDefault: Timer = { set: (fn, ms) => { const h = setTimeout(fn, ms); (h as { unref?(): void }).unref?.(); return h; }, clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };
  const holdTimerSet = (fn: () => void, ms: number): unknown => (deps.timer ?? holdTimerDefault).set(fn, ms);
  const holdTimerClear = (h: unknown): void => (deps.timer ?? holdTimerDefault).clear(h);
  let holdTimer: unknown = null;
  /** Ends the wait for the books of the plan on screen to get old. */
  let endAge: () => void = () => undefined;
  const heading = el('h3', { text: 'Build or buy' });
  let waiting = skeleton();
  body.replaceChildren(heading, waiting);
  const unhold = stayPut(body);
  // The words stand above the skeleton already on screen, only while the step has had no plan at all (a re-plan shows the skeleton only).
  let planSeen = false;
  /** The plan waits for the books of the hub and of Home, so the count holds both. */
  const firstCount = (): { n: number; m: number } | null => {
    const ids = s.live?.reading ?? [], hubRead = progressOf(c, { typeIds: ids }, true);
    if (hubRead === null) return null;
    const home = homeProgress(c, ids);
    return { n: hubRead.n + home.n, m: hubRead.m + home.m };
  };
  const first = firstLoadBlock(deps.timer ?? holdTimerDefault, firstCount, (block) => body.insertBefore(block, waiting));
  // The same My market mount as Review, read-only: the draft's Home, changed in Assumptions. It reads the plan's types and redraws M; the plan never waits for it.
  const mp = deps.prices;
  const market: MyMarketControl | null = mp.cell !== undefined && mp.requestMarket !== undefined && mp.marketCell !== undefined
    ? new MyMarketControl({
      cache: { cell: (t) => mp.cell!(t), requestMarket: mp.requestMarket.bind(mp), marketCell: mp.marketCell.bind(mp) }, hub: hubKey,
      readOnly: { id: 'draft-build', market: draftHome, pointer: 'Change in Assumptions' }, ...(deps.structures === undefined ? {} : { structures: deps.structures }),
      ...(deps.roster === undefined ? {} : { characters: deps.roster }),
      ...(deps.gateway === undefined ? {} : { gateway: deps.gateway }), ...(deps.permissions === undefined ? {} : { permissions: deps.permissions }),
    }, () => (drawn === null ? [] : [...drawn.base.typeIds]), () => redrawM())
    : null;
  // The Home row's picker, the same control in bound mode. Each pick goes through the one apply path of the Assumptions panel;
  // the market key is never written. The draft is stored before the consent question, because a grant restarts the page.
  const homeCtl: MyMarketControl | null = mp.cell !== undefined && mp.requestMarket !== undefined && mp.marketCell !== undefined
    ? new MyMarketControl({
      cache: { cell: (t) => mp.cell!(t), requestMarket: mp.requestMarket.bind(mp), marketCell: mp.marketCell.bind(mp) }, hub: hubKey,
      bound: {
        value: draftHome, flush: () => c.flush?.() ?? Promise.resolve(true), facilities: () => deps.store.listFacilities(),
        onPick: (m, how, again) => onHomePick(m, how, again),
      },
      ...(deps.structures === undefined ? {} : { structures: deps.structures }), ...(deps.roster === undefined ? {} : { characters: deps.roster }),
      ...(deps.gateway === undefined ? {} : { gateway: deps.gateway }), ...(deps.permissions === undefined ? {} : { permissions: deps.permissions }),
    }, () => [], () => { if (!dead && drawn !== null && !assumeBusy) drawAssume(drawn.base); })
    : null;

  let notNeededOpen = false;
  // The time lane. The row a bar click or a row click selected (a node key) and the host the lane is drawn in. Its "was N d" is the
  // one the tiles show (m1's baseline).
  let laneSel: string | null = null;
  let laneHost: HTMLElement | null = null;
  /** The lane groups the player opened: kept over every redraw and re-plan of this page, and over a visit to another step (in memory only, nothing is stored). */
  const laneOpen = laneOpenOf.get(c.s) ?? new Set<string>();
  laneOpenOf.set(c.s, laneOpen);
  const laneNames = (labels: ReadonlyMap<number, Label>): Map<number, string> => new Map([...labels].flatMap(([id, l]) => (l.name === null ? [] : [[id, l.name] as const])));
  // The tiles, the change line, the pace selector and Finish sooner, drawn above the lane (their state lives in m1.ts).
  const basisAt = (a: Readonly<Record<string, unknown>>): StoredBasisV2 | null => (a.basis === null ? null : { ...(a.basis as StoredBasisV2), from: a.from as BasisFrom });
  const m1 = createM1({
    now: () => deps.clock.now(), hub, cell: (t) => deps.prices.cell?.(t),
    getDec: () => s.dec, setDec: (d, by, qty) => {
      const to = new Set(d); setOwners(to, by ?? ownersOf(s.dec)); s.dec = to;
      if (qty === undefined) return;
      // A refused text goes with the quantity it stood on.
      for (const k of new Set([...s.buyQty.keys(), ...qty.keys()])) if (s.buyQty.get(k) !== qty.get(k)) pendingBad.delete(k);
      s.buyQty = new Map(qty);
      for (const sync of splitReg.values()) sync();
    },
    getCap: () => s.assume.longestJobS,
    // While Reset is on its way the pace selector commits nothing (m1): a cap set then is Reset's own.
    setCap: (cap) => {
      if (!m1.resetting()) return applyCap(cap ?? THIRTY_DAYS_S, false);
      // Reset starts with the longest job: a failure from here on is a failure of the Reset.
      resetShown = planErrShown;
      // It overrides every setting that failed before it. The one Retry makes again does not: what is still owed then failed after it.
      if (!redoing) { failed.clear(); showFailed(); }
      return ownReset(() => applyCap(cap ?? THIRTY_DAYS_S, false));
    },
    madeOf: (p) => planProv(p) ?? { dec: new Set(s.dec), qty: new Map(s.buyQty), assume: assumeKey(s), epoch: s.priceEpoch }, replan: (d) => q.fg(() => fullPlan(c, d)), decided: () => decided(),
    // The state a change is recorded with, and the plan for a state the page never drew (two changes inside one re-plan's wait):
    // the plan Build or buy draws, made with that state in place of the state now.
    // The "from your defaults" markers are a part of their own, one key per row: a row Reset put back then differs from its default in
    // its own marker only, not in the marker of a row Reset could not put back.
    state: () => ({ dec: s.dec, by: ownersOf(s.dec), qty: s.buyQty, a: { assume: s.assume, basis: s.basis === null ? null : { ...s.basis, from: undefined }, from: s.basis?.from } }),
    keyOf: (a) => assumeKey({ assume: a.assume as Assume, basis: basisAt(a) }),
    // A closed page asks the engine for nothing (m1 asks again after a failed answer).
    planAt: (st) => (dead ? Promise.reject(new Error('The page is closed')) : q.fg(async () => {
      const p = await decidedPlan({ ...c, s: stateAt(s, { dec: st.dec, ...(st.qty === undefined ? {} : { qty: st.qty }), assume: st.a.assume, basis: basisAt(st.a) }) });
      // Only the rows of a plan past the job limit: it has no finish date or cost to compare.
      if (p.tooMany !== undefined) throw p.tooMany;
      return p;
    })),
    resetAssume: async () => { await resetAssume(); resetDecides = failed.has('reset'); },
    // The row of a change off its default now: the same conditions Reset puts a row back on (`resetAssume`). The pace selector has no default.
    offDefault: (n) => {
      switch ((n as Note).row) {
        case 'prices': return s.basis?.from.side === false;
        case 'home': return s.basis?.from.home === false;
        case 'hauling': return s.basis?.from.haul === false;
        case 'slots': return !s.assume.fromSlots;
        case 'invention': return s.assume.invention !== undefined && !s.assume.invention.fromSkills;
        default: return null;
      }
    },
    width: () => body.clientWidth,
    ghosts: (p) => ghosts.get(p)?.size ?? 0, isGhost: ghostOf, timeoutMs: deps.ganttTimeoutMs ?? GANTT_TIMEOUT_MS,
  });
  /** The group of the lane whose expander has the focus (null when none has). */
  const heldExpander = (): string | null => {
    const held = (document as { activeElement?: Element | null }).activeElement;
    return held !== null && held !== undefined && laneHost?.contains(held) === true && held.classList.contains('in-xp') ? held.getAttribute('data-id') : null;
  };
  const focusExpander = (id: string | null): void => {
    if (id !== null) laneHost?.querySelectorAll<HTMLElement>('.in-xp').forEach((x) => { if (x.getAttribute('data-id') === id) x.focus({ preventScroll: true }); });
  };
  const drawLane = (): void => {
    if (laneHost === null || drawn === null) return;
    m1.update(drawn.base, laneNames(drawn.labels));
    // A re-plan draws the lane again: the expander that had the focus gets it back.
    const heldId = heldExpander();
    laneHost.replaceChildren(laneView({ plan: drawn.base, names: laneNames(drawn.labels), now: deps.clock.now(), selected: laneSel, open: laneOpen, was: m1.wasEnd(), onSelect: selectRow }));
    focusExpander(heldId);
  };
  /** Select a row of the table (or clear it on a second pick): the lane lights its jobs, the row is marked. */
  const selectRow = (key: string): void => {
    laneSel = laneSel === key ? null : key;
    drawLane();
    for (const r of [...body.querySelectorAll('[data-t="decision-item"]'), ...body.querySelectorAll('[data-t="tree-row"]')]) if (r.getAttribute('data-key') !== null || r.getAttribute('data-t') === 'decision-item') r.setAttribute('aria-selected', r.getAttribute('data-key') === laneSel ? 'true' : 'false');
  };

  /** A row that shows what its click does: the finish cell, and the hint, marks and note (`undefined`: the saving is not known yet). `part`: the row stands on both sides, so its hint names no saving. */
  interface FlipCell { fin: HTMLElement; show: (saving: Saving | null | undefined) => 'build' | 'buy' | null; part: (on: boolean) => void }
  /** The finish effect and the saving of each group row, written once the two plans are in. */
  const finReg = new Map<string, FlipCell>();
  /**
   * One finish date in the background: the days and the cost between the plans `sets` names, asked one after the other. `still` says whether the date is
   * wanted as asked; a date that is not, or whose generation has passed, is dropped and `done` is not called. `redo`: only the saving is out of date.
   */
  interface DateJob { key: string; redo: () => boolean; start: () => boolean; still: () => boolean; sets: () => readonly [ReadonlySet<string>, ReadonlySet<string>]; done: (f: Flip) => void }
  const endKey = (buy: ReadonlySet<string>): string => JSON.stringify([[...buy].sort(), [...s.buyQty], assumeKey(s)]);
  /** The prices a plan was made with: a saving is of the plan on screen only when these are the same. */
  const pricesOf = (p: FPlan): string => `${planProv(p)?.epoch ?? ''}|${pricedFrom(p)?.reads ?? ''}`;
  /** New prices have come since. With the same jobs the days still hold; the saving stands until the new one is in. */
  const stale = (f: Flip): boolean => f.lost === true || (drawn !== null && f.days !== null && f.at !== pricesOf(drawn.base));
  /** The days on screen hold. */
  const kept = (f: Flip | undefined): boolean => f !== undefined && f.lost !== true;
  /** The answer to a job; one that failed for its saving alone keeps the days it had. */
  const answered = (was: Flip | undefined, f: Flip): Flip => (f.days === null && was !== undefined ? { ...f, days: was.days } : f);
  /** `base` is the plan on screen: its prices count, not those landed since, which no row shows yet. */
  const endWith = async (buy: ReadonlySet<string>, base: FPlan): Promise<PlanEnd> => {
    const key = endKey(buy), g = gen, had = ends.get(key), at = pricesOf(base);
    if (had !== undefined && had.at === at) return had;
    const plan = await planLike(c, buy, base);
    const formulas = new Map((plan.formulas?.lines ?? []).flatMap((l) => (l.cost === null ? [] : [[l.typeId, l.cost] as const])));
    const end = { end: endOf(plan), cost: pricedPart(plan), formulas, at };
    if (g === gen) ends.set(key, end);
    return end;
  };
  const askDate = (d: DateJob): void => {
    // A plan past the job limit has no finish date to compare with.
    if (queued.has(d.key) || drawn?.base.tooMany !== undefined) return;
    // The first answer does not wait for the prices: it is made of the estimates.
    const wait = (): boolean => d.redo() && moving();
    if (wait()) { due.add(d.key); return; }
    due.delete(d.key);
    queued.add(d.key);
    const g = gen;
    const live = (): boolean => !dead && g === gen && d.still();
    // The key goes back once, where the outcome is decided and not when the job has ended: a price re-plan that fails in between asks for a date
    // without an answer again, and by the end of this job the key may belong to that newer ask.
    let mine = true;
    const giveBack = (): void => { if (mine && g === gen) queued.delete(d.key); mine = false; };
    const drop = (): 'end' => { giveBack(); return 'end'; };
    void q.bg(g, async (): Promise<typeof AGAIN | 'again' | 'end' | 'done'> => {
      if (!live() || !d.start()) return drop();
      if (wait()) return 'again';
      let late = false;
      const work = async (): Promise<Flip | typeof AGAIN | 'end'> => {
        const at: PlanEnd[] = [], sets = d.sets(), base = drawn?.base;
        if (base === undefined) return drop();
        const asked = sets.map(endKey).join();
        for (const buy of sets) {
          const end = await endWith(buy, base);
          if (late || !live()) return drop();
          // A plan the player waits for has come: it goes first, and may change the jobs. The ends are kept, so starting again makes no plan twice.
          // So it does when a re-plan has come and gone meanwhile and an item with a first price has joined the Buy.
          if (q.pending().fg > 0 || d.sets().map(endKey).join() !== asked) return AGAIN;
          at.push(end);
        }
        const [build, bought] = [at[0]!, at[1]!];
        return {
          days: build.end - bought.end, // Two plans that lack the same prices for the same units still compare; a switch that changes what has no price claims no saving.
          saving: build.cost === null || bought.cost === null || build.cost.lacks !== bought.cost.lacks || build.at !== bought.at ? null
            : { isk: bought.cost.total - build.cost.total, formula: formulaPart(build, bought) },
          at: build.at === bought.at ? build.at : null,
        };
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      // A plan that never answers must not stall the dates after it: past the Time view's limit this one is given up.
      const limit = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error('The plan did not answer in time.')), deps.ganttTimeoutMs ?? GANTT_TIMEOUT_MS); });
      const out = await Promise.race([work(), limit]).catch(() => null);
      late = true;
      clearTimeout(timer);
      if (out === AGAIN || out === 'end') return out;
      if (!live()) return drop();
      giveBack();
      const f: Flip = out ?? { days: null, saving: null, at: drawn === null ? null : pricesOf(drawn.base) };
      d.done(f);
      // New prices came while its plans were made.
      if (stale(f)) askDate(d);
      return 'done';
    }, d.key).catch((e: unknown) => { console.error('industry: a finish date failed', e); return 'end' as const; }).then((r) => {
      // Also after an error: a key left here would never be asked for again in this generation.
      giveBack();
      if (g !== gen || r === 'done') return;
      if (r === 'again') askDate(d);
      // Dropped without a date: its cell must not go on waiting.
      else if (r === 'end' && !dead) { paintGroupDays(); paintItemDays(); }
    });
  };
  /** A finish cell: its text, or the words of a date that is on its way. */
  const setFin = (fin: HTMLElement, text: string, waiting: boolean): void => {
    fin.textContent = waiting ? 'Finish: working…' : text;
    if (waiting) fin.setAttribute('data-s', 'wait'); else fin.removeAttribute('data-s');
    // The hint cell around it may have been empty until now.
    if (fin.parentNode !== null) stackLabel(fin.parentNode as HTMLElement, 'Hint');
  };
  const paintFlip = (x: FlipCell, f: Flip | undefined, waiting: boolean): void => {
    const pick = x.show(f?.saving);
    setFin(x.fin, f === undefined || f.days === null ? '' : finText(f.days, pick), (f === undefined || f.lost === true) && waiting);
  };
  /** The group has items on both sides (its toggle reads a mix), or a split one: neither side is the plan on screen, so no switch of the whole group says what a click saves. */
  const onBothSides = (id: string): boolean => {
    const keys = groupReg.find((g) => g.id === id)?.keys;
    return keys !== undefined && (groupState(s.dec, keys) === 'mixed' || keys.some((k) => splitOf(k) > 0));
  };
  /** The groups whose hint says so now. */
  const partShown = new Set<string>();
  const paintGroup = (id: string, x: FlipCell): void => {
    const part = onBothSides(id);
    x.part(part);
    if (part) { partShown.add(id); setFin(x.fin, '', false); return; }
    partShown.delete(id);
    paintFlip(x, groupDays.get(id), held.has(id) || queued.has(`group|${id}`));
  };
  const paintGroupDays = (): void => { for (const [id, x] of finReg) paintGroup(id, x); };
  const refreshDays = (groups: Group[], base: FPlan): void => {
    const blocked = blockedView(groups, base).groups;
    for (const g of groups) {
      if (blocked.get(g.id)?.collapsed === true) continue; // a blocked group draws no finish effect
      // The rows may be drawn again before the turn comes: the keys are those of the plan on screen then.
      const keysNow = (): string[] => { const now = drawn?.groups.find((x) => x.id === g.id); return drawn === null || now === undefined ? [] : buyKeys(now, drawn.base); };
      if (onBothSides(g.id)) { groupDays.delete(g.id); held.delete(g.id); due.delete(`group|${g.id}`); continue; }
      const had = groupDays.get(g.id);
      if (had !== undefined && !stale(had)) continue;
      // Also with no price at all so far: the first one gives it a date.
      if (groupWaits(g.id)) { held.add(g.id); continue; }
      held.delete(g.id);
      if (buyKeys(g, base).length === 0) { groupDays.delete(g.id); continue; }
      askDate({
        key: `group|${g.id}`, redo: () => kept(groupDays.get(g.id)), start: () => finReg.has(g.id) && keysNow().length > 0,
        // A re-plan may have brought a row without a price since: then the date waits again.
        still: () => { if (onBothSides(g.id)) return false; if (!groupWaits(g.id)) return true; held.add(g.id); return false; },
        sets: () => {
          const build = new Set(s.dec), buy = new Set(s.dec);
          const keys = keysNow();
          for (const k of buildsOf(s.dec, g.id, keys)) build.delete(k);
          for (const k of keys) buy.add(k);
          return [build, buy];
        },
        // No answer is kept too: a draw in this generation must not wait for a hung plan again.
        done: (f) => { groupDays.set(g.id, answered(groupDays.get(g.id), f)); paintGroupDays(); },
      });
    }
    paintGroupDays();
  };

  // Days added per item, computed lazily: one at a time for the items of open groups, cached per the other decisions (new prices keep them while the job set stays);
  // a collapsed group's items are skipped when their turn comes (the one at work finishes and is cached). The first ITEM_DAYS_EAGER wait for nothing; later ones wait
  // until they scroll into view where IntersectionObserver exists, else until the earlier ones are done. `nextDate` says whose turn it is.
  const itemDays = new Map<string, Flip>();
  /** The price epoch and the settings `itemDays` belong to. A plan of others that nobody compared (it overtook a price re-plan, or the price side was switched) drops them. */
  let daysOf = '';
  const madeWith = (p: FPlan): string => { const of = planProv(p); return `${of?.epoch}|${of?.assume}`; };
  // The view is session state only; a chip click redraws from the last result and never touches the decisions or the engine.
  let view: View = 'stage';
  // A key can show on several rows (the Tree draws a shared type under each parent): every registry below holds a list per key and follows the visible view only.
  const itemCells = new Map<string, FlipCell[]>();
  // Tree view state: the collapsed paths (view-local, kept across view switches and re-plans) and the rows on screen.
  const collapsed = new Set<string>();
  let treeVis: TreeNode[] = [];
  // The rows on the screen now, and those that were at any time; an item goes by its key, a group's own row by `group|<id>`.
  const visible = new Set<string>(), seen = new Set<string>();
  /** The finish cells on the page and their rows, and those of them on the screen. */
  const cellKeys = new Map<unknown, string>(), cellsOn = new Set<unknown>();
  /** The row whose Build or Buy was pressed last. */
  let flipped: string | null = null;
  let io: { observe(e: unknown): void; disconnect(): void } | undefined;
  // A split changes the plan the days come from, so it is part of the key: the user's other splits, and the item's own (its Build brings it back).
  const splitsKey = (own: string): string => [...s.buyQty].filter(([k]) => k === own || !s.dec.has(k)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, q]) => `${k}=${q}`).join(',');
  const dayKeyOf = (k: string): string => `${s.assume.longestJobS}|${[...s.dec].filter((x) => x !== k).sort().join(',')}|${splitsKey(k)}|${k}`;
  const paintItem = (k: string, xs: readonly FlipCell[]): void => {
    const nd = drawn?.base.nodes.find((n) => n.key === k);
    if (nd === undefined || nd.buyCost === null || (drawn !== null && ghostOf(drawn.base, k)) || covered(nd)) { for (const x of xs) paintFlip(x, undefined, false); return; }
    const dk = dayKeyOf(k), f = itemDays.get(dk);
    for (const x of xs) paintFlip(x, f, queued.has(dk));
  };
  const paintItemDays = (): void => { for (const [k, xs] of itemCells) paintItem(k, xs); };
  const wanted = (): string[] => {
    // Raw builds no table, so no row is on screen to price or to time.
    if (drawn === null || view === 'raw') return [];
    const out: string[] = [];
    let n = 0;
    const inGroup = new Set(drawn.groups.flatMap((g) => g.keys));
    // The Tree walks the rows on screen; By stage the items of the open groups.
    const keys = view === 'tree' ? [...new Set(treeVis.filter((t) => t.by === null).map((t) => t.key).filter((k) => inGroup.has(k)))] : null;
    for (const g of keys === null ? drawn.groups : [{ id: '', keys }]) {
      if (keys === null && !open.has(g.id)) continue;
      for (const k of g.keys) {
        const nd = drawn.base.nodes.find((x) => x.key === k);
        if (nd === undefined || nd.buyCost === null || covered(nd) || ghostOf(drawn.base, k)) continue;
        // The Tree's split row shows no Finish value (it has the Bought chip), so it takes no slot and no plans.
        if (view === 'tree' && nd.demand > nd.stock && splitOf(k) > 0) continue;
        n++;
        const had = itemDays.get(dayKeyOf(k));
        if (had !== undefined && !stale(had)) continue;
        if (n <= ITEM_DAYS_EAGER || io === undefined || seen.has(k)) out.push(k);
      }
    }
    return out;
  };
  /** The rows of the view on screen, from the top: By stage a group's own row and, when it is open, its items. */
  const rowsNow = (): string[] => (drawn === null || view === 'raw' ? [] : view === 'tree' ? treeVis.map((t) => t.key)
    : drawn.groups.flatMap((g) => [`group|${g.id}`, ...(open.has(g.id) ? g.keys : [])]));
  /**
   * Which of the dates in line (their job keys) is made next. The rows on the screen go first, from the one just pressed outwards, else from the top;
   * then the groups and the first ITEM_DAYS_EAGER items, then the rows that were on the screen before, both in the order they were asked for.
   * It is asked at every start, so a scroll moves the line and starts nothing again.
   */
  const nextDate = (keys: ReadonlyArray<string | undefined>): number => {
    if (visible.size === 0) return 0;
    const rows = rowsNow(), from = flipped !== null && visible.has(flipped) ? Math.max(0, rows.indexOf(flipped)) : 0;
    const far = new Map<string, number>();
    rows.forEach((k, i) => { if (visible.has(k)) { const at = k.startsWith('group|') ? k : dayKeyOf(k); far.set(at, Math.min(far.get(at) ?? Infinity, Math.abs(i - from))); } });
    let best = 0, least = Infinity;
    keys.forEach((k, i) => { const d = far.get(k ?? '') ?? Infinity; if (d < least) { best = i; least = d; } });
    return best;
  };
  /** Asks for the date of every item on screen that has none. */
  const pump = (): void => {
    if (dead) return;
    for (const k of wanted()) {
      const dk = dayKeyOf(k);
      askDate({
        key: dk, redo: () => kept(itemDays.get(dk)), start: () => wanted().includes(k), still: () => dayKeyOf(k) === dk,
        sets: () => {
          const build = new Set(s.dec); build.delete(k);
          return [build, new Set(build).add(k)];
        },
        // The dash of a plan without an answer is kept for this plan and these decisions (no retry loop on a hung engine).
        done: (f) => { itemDays.set(dk, answered(itemDays.get(dk), f)); paintItemDays(); },
      });
    }
    paintItemDays();
  };
  // In-place state: the toggles and notes drawn now, so a click updates them without drawing the rows again.
  let groupReg: Array<{ id: string; host: HTMLElement; keys: string[] }> = [];
  let itemReg = new Map<string, HTMLElement[]>();
  let partialReg = new Map<string, { k: string; el: HTMLElement; n: { stock: number; demand: number } }>();
  let splitReg = new Map<string, () => void>();
  let splitInputs = new Map<string, HTMLInputElement>();
  /** The raw text a split input was last refused for (a board frame), per key: a redraw a valid edit queued rebuilds the input and must not lose it. */
  const pendingBad = new Map<string, string>();
  /**
   * How many of an item are bought by a split: none once the whole item is Buy. The quantity stays in `s.buyQty` then (`inputOf` leaves it out), so
   * Build and Undo bring it back as it was.
   */
  const splitOf = (k: string): number => (s.dec.has(k) ? 0 : s.buyQty.get(k) ?? 0);
  /** The one Build or Buy of an item, whichever view it is pressed in: By stage and the Tree both end here. */
  const setItemDecision = (key: string, buy: boolean): void => {
    decidedAlone(s.dec, key);
    if (buy) { s.dec.add(key); pendingBad.delete(key); } else s.dec.delete(key);
    flipped = key;
    decided();
  };
  const partialText = (k: string, n: { stock: number; demand: number }): string => {
    const left = n.demand - n.stock, q = Math.min(splitOf(k), left);
    return `${nf(n.stock)} from stock · ${q > 0 ? `build ${nf(left - q)} / buy ${nf(q)}` : `${s.dec.has(k) ? 'buy' : 'build'} ${nf(left)}`}`;
  };
  const syncToggles = (): void => {
    for (const g of groupReg) {
      const st = groupState(s.dec, g.keys);
      setToggle(g.host, st === 'buy' ? 1 : 0);
      if (st === 'mixed') g.host.setAttribute('data-state', 'mixed'); else g.host.removeAttribute('data-state');
    }
    for (const [k, hs] of itemReg) for (const h of hs) setToggle(h, s.dec.has(k) ? 1 : 0);
    // A group that has come to stand on both sides, or does no more, says so with its toggle.
    for (const [id, x] of finReg) if (partShown.has(id) || onBothSides(id)) paintGroup(id, x);
    for (const p of partialReg.values()) p.el.textContent = partialText(p.k, p.n);
    for (const sync of splitReg.values()) sync();
  };
  /**
   * The split of one item (a board frame): "Buy N of M, build the rest". It stands under the row while the item is Build; once N is above 0
   * the chip takes the toggle's place and a line says what is bought and built. Entering 0 or nothing takes the split back; a value over what
   * is left shows what is left and says so; the quantity itself stays, for when more is left again. The control is kept while it is shown, so typing never loses the caret.
   */
  const splitControl = (n: FNode, name: string, cell: HTMLElement): HTMLElement => {
    const left = n.demand - n.stock;
    const host = el('div');
    const input = el('input', { cls: 'in-input in-mono', t: 'split-qty' });
    input.setAttribute('inputmode', 'numeric');
    input.setAttribute('aria-label', `Quantity to buy, 0 to ${nf(left)}`);
    let bad = false, shown = '', last = '', stored: number | undefined;
    /** The field as the stored split says. One above what is left (a parent split, a Buy above it or more stock since): the engine buys min(q, left), so show that and say so. */
    const fill = (): void => {
      const q = stored = s.buyQty.get(n.key);
      bad = q !== undefined && q > left;
      input.value = q === undefined ? '' : bad ? nf(left) : String(q);
      last = input.value.replace(/[,\s]/g, '');
    };
    fill();
    // A text the user typed that was refused stays across the redraw, while it is still refused at this limit and no whole-item Buy dropped the split.
    const refused = pendingBad.get(n.key);
    if (refused !== undefined) {
      const rr = refused.replace(/[,\s]/g, '');
      if (!s.dec.has(n.key) && ((rr !== '' && !/^\d+$/.test(rr)) || Number(rr) > left)) { input.value = refused; last = rr; bad = true; } else pendingBad.delete(n.key);
    }
    splitInputs.set(n.key, input);
    const ctl = el('div');
    const span = el('span', { cls: 'in-split', t: 'split' });
    span.append(document.createTextNode('Buy '), input, document.createTextNode(` of ${nf(left)}, build the rest`));
    const range = el('span', { cls: 'in-dim in-mono', t: 'split-range', text: `Allowed: 0 to ${nf(left)}` });
    range.setAttribute('style', 'margin-left:12px;color:var(--in-text-dim);font-size:12px');
    const err = el('span', { cls: 'in-err', t: 'msg-error', text: `Enter a quantity from 0 to ${nf(left)}.` });
    err.setAttribute('style', 'margin-left:12px');
    ctl.append(span, range);
    const line = el('p', { cls: 'in-note', t: 'bought-line' });
    const chipEl = chip('bought-chip', 'manual', '');
    const icon = cell.childNodes[0];
    const tg = itemReg.get(n.key)?.[0];
    const sync = (): void => {
      // Undo and Reset put another quantity in place than the one typed here.
      if (s.buyQty.get(n.key) !== stored) fill();
      const q = Math.min(splitOf(n.key), left), buy = s.dec.has(n.key);
      const text = `Bought ${nf(q)} · built ${nf(left - q)}`;
      chipEl.textContent = text; line.textContent = `${name}: ${text}`;
      // Rebuild the parts only when the shape on screen changes, so the input keeps focus while the user types.
      const want = `${buy ? 'b' : 'c'}${q > 0 ? 's' : ''}`;
      if (want !== shown) {
        shown = want;
        host.replaceChildren(...(buy ? [] : [ctl, ...(q > 0 ? [line] : [])]));
        // The host is the row-list child that carries the sub-line indent, so the split line and the Bought line stand under the row's name.
        if (buy) { host.removeAttribute('class'); fill(); } else host.setAttribute('class', 'in-subline');
        if (tg !== undefined) { const keep = [...cell.childNodes].filter((x) => x !== icon && x !== tg && x !== chipEl); cell.replaceChildren(...(icon !== undefined ? [icon] : []), q > 0 ? chipEl : tg, ...keep); }
      }
      if (bad && !buy) { if (err.parentNode === null) ctl.append(err); } else err.remove();
      if (bad) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
    };
    const apply = (): void => {
      const raw = input.value.replace(/[,\s]/g, '');
      // The 'change' that follows an 'input' with the same text has nothing new to say: it must not wipe the error the input showed.
      if (raw === last) return;
      last = raw;
      // Not a quantity, or above what is left (a board frame): the typed text stays, the field and the message say why, the old split stands.
      if ((raw !== '' && !/^\d+$/.test(raw)) || Number(raw) > left) { bad = true; pendingBad.set(n.key, input.value); sync(); return; }
      const q = raw === '' ? 0 : Number(raw);
      bad = false; pendingBad.delete(n.key);
      if (q > 0) s.buyQty.set(n.key, q); else s.buyQty.delete(n.key);
      stored = s.buyQty.get(n.key);
      baseStale = true;
      sync();
      decided();
    };
    input.addEventListener('input', apply);
    input.addEventListener('change', apply);
    splitReg.set(n.key, sync);
    sync();
    return host;
  };
  const refreshAll = (): void => {
    if (dead || drawn === null) return;
    // Only By stage has group finish cells; the Tree and Raw hold none.
    if (view === 'stage') refreshDays(drawn.groups, drawn.base);
    pump();
  };
  // A toggle updates the screen at once and runs the plans after the debounce, so a burst of clicks makes one set of plan calls.
  // A split changes what the base plan costs (buy and build cost, shortfall, totals, item days), so it also draws the rows again from a new base
  // plan. One debounced step: a burst of edits makes one base plan and the draw that follows, and a toggle in the burst cannot lose the flag.
  let baseStale = false;
  // A draw replaces the rows and moves the picker's nodes; either blurs a focused control. Keep the focus where the user is: a split input
  // (the new one gets the focus and the caret) or a node the draw re-attached (focused again if it is still in the step).
  const keepFocus = (run: () => void): void => {
    const active = (document as { activeElement?: unknown }).activeElement;
    const [focused, typing] = [...splitInputs].find(([, i]) => active === i) ?? [];
    const caret = typing === undefined ? undefined : [typing.selectionStart, typing.selectionEnd] as const;
    // A Build or Buy toggle: remember its row (or group) and button, and give the focus to the same button of the new table.
    const idx = (h: HTMLElement): number => [...h.childNodes].indexOf(active as ChildNode);
    const hasActive = (h: HTMLElement): boolean => active !== null && active !== undefined && idx(h) >= 0;
    const itemHit = [...itemReg].flatMap(([k, hs]) => hs.map((h, j) => [k, h, j] as const)).find(([, h]) => hasActive(h));
    const groupHit = itemHit === undefined ? groupReg.find((g) => hasActive(g.host)) : undefined;
    const tgPos: { item: string | null; group: string | null; i: number; j: number } | undefined = itemHit !== undefined ? { item: itemHit[0], group: null, i: idx(itemHit[1]), j: itemHit[2] } : groupHit !== undefined ? { item: null, group: groupHit.host.getAttribute('data-id'), i: idx(groupHit.host), j: 0 } : undefined;
    run();
    if (tgPos !== undefined) {
      const host = tgPos.item !== null ? itemReg.get(tgPos.item)?.[tgPos.j] : groupReg.find((g) => g.host.getAttribute('data-id') === tgPos.group)?.host;
      (host?.childNodes[tgPos.i] as HTMLElement | undefined)?.focus();
      return;
    }
    const again = focused === undefined ? undefined : splitInputs.get(focused);
    if (again !== undefined) {
      again.focus();
      const len = again.value.length;
      again.setSelectionRange?.(Math.min(caret?.[0] ?? len, len), Math.min(caret?.[1] ?? len, len));
    } else if (focused === undefined && active !== null && active !== undefined && (document as { activeElement?: unknown }).activeElement !== active
      && (body as { contains?(n: unknown): boolean }).contains?.(active) === true) (active as { focus?(): void }).focus?.();
  };
  // The error toast says what the in-place message says, to a player scrolled away from it. It is the step's last child, where the sticky
  // style keeps it at the bottom of the view, so every draw puts it there again.
  let errToast: HTMLElement | null = null;
  const dropErrorToast = (): void => { errToast?.remove(); errToast = null; };
  /** The step body's content. A toast on screen is never moved: a screen reader announces an alert that is put in again. */
  const setBody = (...nodes: HTMLElement[]): void => redrawDrawer(assumeHost, () => {
    if (errToast === null || !body.contains(errToast)) { body.replaceChildren(...nodes); return; }
    for (const n of Array.from(body.childNodes) as HTMLElement[]) if (n !== errToast) n.remove();
    for (const n of nodes) body.insertBefore(n, errToast);
  });
  const viewChips = (): HTMLElement[] => Array.from(body.querySelectorAll<HTMLElement>('[data-t="view-chip"]'));
  const errorToast = (title: string): void => {
    dropCopied();
    dropErrorToast();
    const t = el('div', { cls: 'in-toast', t: 'toast-error' });
    t.setAttribute('data-k', 'error');
    t.setAttribute('role', 'alert');
    const again: HTMLButtonElement = btn('toast-retry', 'Retry', { on: () => {
      // A change or a Reset on its way takes no second one: the toast stays for a later press.
      if (dead || assumeBusy || m1.resetting()) return;
      const held = (document as { activeElement?: unknown }).activeElement === again;
      dropErrorToast();
      // The pressed button is gone: the keyboard goes to the view it is on.
      if (held) viewChips().find((x) => x.getAttribute('aria-pressed') === 'true')?.focus({ preventScroll: true });
      void retryFailed();
    } });
    t.append(icon('alert', 'in-ico'), el('span', { text: title }), again);
    errToast = t;
    body.append(t);
  };
  /**
   * Every step that failed and is still owed, in the order made, by its setting (`plan`: a re-plan or new prices; `reset`: the whole Reset). A
   * setting or a Reset was put back when it failed, so no plan drawn since holds it: it leaves only when it takes, when the setting is chosen again,
   * or when a Reset overrides it; a Reset leaves too when the player decides or sets something after it. A re-plan leaves with the next plan drawn.
   * The last one is the one said; Retry makes them all.
   */
  const failed = new Map<string, FailedStep>();
  /** The step the toast on screen names: the same one is not announced twice. */
  let toastOf: FailedStep | null = null;
  /** Retry is at work: nothing is said until it ends. `redoing`: it is starting the Reset it makes again. */
  let retrying = false, redoing = false;
  /** Says the last failure still owed, in the progress area (every later draw says it again) and by the toast; with none, the toast goes. */
  const showFailed = (): void => {
    const last = retrying ? undefined : [...failed.values()].pop();
    planErr = last?.err ?? '';
    planErrHead = last?.title ?? PLAN_FAILED;
    if (last === undefined) dropErrorToast();
    else if (errToast === null || toastOf !== last) {
      progressHost.replaceChildren(msg('error', 'msg-error', planErrHead, planErr));
      errorToast(planErrHead);
      toastOf = last;
    }
  };
  /** The player chose the value in effect: nothing to plan, and the choice that failed on this setting is not owed any more. What Reset sets is no choice of the player's. */
  const notOwed = (key: string): void => {
    if (m1.resetting() || !failed.delete(key)) return;
    showFailed();
    if (drawn !== null) drawProgress(drawn.base);
  };
  const drawProgress = (base: FPlan): void => { progressHost.replaceChildren(...progressArea(c, base), ...(planErr === '' ? [] : [msg('error', 'msg-error', planErrHead, planErr)])); };
  /** Makes every step still owed again, in order, one at a time. A commit the player makes meanwhile waits for the end (`drain`) and wins over the step of its setting. */
  const retryFailed = async (): Promise<void> => {
    retrying = true; retryCleared = false;
    try {
      for (const key of [...failed.keys()]) {
        // A closed page, or a change of the player's own on its way: the rest stays owed.
        if (dead || assumeBusy || drawn === null) break;
        if (pending.has(key)) failed.delete(key);
        const step = failed.get(key);
        // A step before it has made it already (the plan of a setting is the re-plan too), or it is overridden.
        if (step === undefined) continue;
        await step.run();
        // The picker starts its change and does not wait for it.
        if (assumeBusy) await new Promise<void>((done) => { onIdle = done; });
        // What failed after a Reset must stay after it: made now, the next Retry's Reset would take it back.
        if (key === 'reset' && failed.has('reset')) break;
      }
    } finally { retrying = false; retryCleared = false; }
    if (dead) return;
    showFailed();
    drain();
  };
  /** Runs the whole Reset again; done when the line has taken it (`decided`). */
  const redoReset = (): Promise<void> => new Promise((done) => {
    resetDone = done;
    redoing = true;
    try { m1.reset(); } finally { redoing = false; }
  });
  /** A re-plan that was not drawn. A Reset still owed plans again itself: it stays the step to repeat, with a title of the plan update, not of the prices. */
  const replanFailed = (title: string, e: unknown): void => {
    const err = errText(e);
    if (failed.has('reset')) { failed.set('reset', { title: PLAN_FAILED, err, run: redoReset }); showFailed(); return; }
    // The last one now; while Retry runs it keeps its place.
    if (!retrying) failed.delete('plan');
    failed.set('plan', { title, err, run: () => redrawBase(title === PRICES_FAILED) });
    showFailed();
  };
  /** The plan is drawn again: a re-plan that failed is not owed any more. A setting or a Reset that failed is not in this plan: it stays owed. */
  const replanned = (): void => { failed.delete('plan'); showFailed(); };
  /** `priced`: a new price asked for this re-plan, so a failure names the prices. */
  const redrawBase = async (priced = false): Promise<void> => {
    // Nothing to redraw: a load reads the plan, or it has failed and Retry reads it.
    if (dead || drawn === null) { planned(); return; }
    const my = ++seq;
    if (priced) priceSeq = my;
    // Marked before the bump: the dates end there, and the slot must not go blank in between.
    work.start(priced ? 'reprice' : 'plan');
    bump();
    itemDays.clear();
    try {
      const { groups, labels, base } = await planNow();
      if (dead || my !== seq) return;
      replanned();
      keepFocus(() => draw(groups, base, labels));
      planned();
    } catch (e) {
      if (dead || my !== seq) return;
      planned();
      replanFailed(priced ? PRICES_FAILED : PLAN_FAILED, e);
      // The rows stay: the dates dropped above are asked for again.
      refreshAll();
    }
  };
  // The hold ends here, before anything is asked: a base plan taken as a foreground job keeps the dates waiting by itself.
  const settle = (): void => { q.release(); if (baseStale) { baseStale = false; void redrawBase(); } else refreshAll(); };
  const decided = (): void => {
    // The line's own decision ends the Reset; one of the player's after a failed Reset takes it off what is owed.
    if (!m1.resetting()) { if (resetDecides) resetDecides = false; else failed.delete('reset'); resetDone?.(); resetDone = null; }
    work.start('plan');
    bump(); q.hold();
    m1.decisions();
    c.changed();
    // The split cells are rebuilt around their toggle, which blurs it: give the focus back to the control the user pressed.
    const active = (document as { activeElement?: unknown }).activeElement as { focus?(): void } | null | undefined;
    syncToggles();
    if (active !== null && active !== undefined && (document as { activeElement?: unknown }).activeElement !== active) active.focus?.();
    baseStale = true; wait.run(settle);
  };

  let progressHost: HTMLElement = el('div');
  // The plan is priced at the hub's sell; B (the hub's best bid) and M (my market) are read-only comparisons. The totals: S, B, and M when a
  // market is set. M is what my market's sell ladder fills plus the shortfall at the hub's sell; it never changes the plan.
  type Mv = { v: bigint | null; s: 'ok' | 'read' | 'off' };
  // What a market price event refills in place (the M cells, the total of my market, the shortfall chips); each returns whether it still reads.
  let mRefills: Array<() => boolean> = [];
  const buyTotals = (base: FPlan, m: Exclude<MyMarket, { kind: 'structure' }> | null, structure: boolean, now: number): HTMLElement[] => {
    const want = new Map<number, number>();
    for (const b of base.buy) want.set(b.typeId, (want.get(b.typeId) ?? 0) + b.quantity);
    let sell = 0n, bid = 0n, priced = true;
    for (const [typeId, qty] of want) {
      if (!Number.isSafeInteger(qty)) { priced = false; continue; }
      const sf = shortfallOf({ typeId, qty }, { hub: deps.prices.cell?.(typeId), market: undefined }, now);
      if (sf.sell === null || sf.buy === null) { priced = false; continue; }
      sell += sf.sell; bid += sf.buy;
    }
    if (!priced || want.size === 0) return [];
    // M of the whole buy list, from the market as it stands at `t`.
    const mTotal = (t: number): { mk: Mv; held: bigint } => {
      let held = 0n, mk: Mv = { v: 0n, s: 'ok' };
      for (const [typeId, qty] of want) {
        const one = marketValue(typeId, qty, m, structure, t);
        if (one.s !== 'ok') mk = mk.s === 'off' || one.s === 'off' ? { v: null, s: 'off' } : { v: null, s: 'read' };
        else if (mk.s === 'ok') held += one.v ?? 0n;
      }
      return { mk, held };
    };
    const tot = el('div', { cls: 'in-tot', t: 'buy-totals' });
    const a = el('p', { t: 'total-buy' });
    a.append(document.createTextNode(`Buy total at ${hub} sell `), iskCell(el('b', { cls: 'in-mono', text: iskShortH(sell) }), sell));
    const b = el('p', { cls: 'in-dim', t: 'total-alt' });
    b.append(document.createTextNode(`At ${hub} buy: `), iskCell(el('span', { cls: 'in-mono', text: iskShortH(bid) }), bid));
    tot.append(a, b);
    if (m !== null || structure) {
      const name = myMarketName(homeStore, hubKey);
      const p = el('p', { cls: 'in-dim', t: 'total-market' });
      const fillTotal = (t: number): boolean => {
        const { mk, held } = mTotal(t);
        const parts: Array<HTMLElement | Text> = [document.createTextNode(`At ${name}: `)];
        if (mk.s === 'ok') parts.push(iskCell(el('span', { cls: 'in-mono', text: iskShortH(held) }), held), document.createTextNode(` (sell orders there, the shortfall at ${hub} sell)`));
        else if (mk.s === 'read') parts.push(el('span', { cls: 'in-mono', text: '…' }), document.createTextNode(' (reading)'));
        else parts.push(el('span', { cls: 'in-mono', text: '—' }));
        p.replaceChildren(...parts);
        return mk.s === 'read';
      };
      fillTotal(now);
      mRefills.push(() => fillTotal(deps.clock.now()));
      tot.append(p);
    }
    return [tot];
  };
  // M of one line: what my market's sell ladder fills plus the rest at the hub's sell. Still being read: `read`; no prices from it: `off`.
  // A structure's cell comes from its own reader (the control's view, as Review reads it); a station or hub market from the price cache.
  const marketValue = (typeId: number, qty: number, m: Exclude<MyMarket, { kind: 'structure' }> | null, structure: boolean, now: number): Mv => {
    if (!Number.isSafeInteger(qty)) return { v: null, s: 'off' };
    let mc: MarketCell | undefined;
    if (structure) {
      const mine = market?.view(typeId).mine;
      mc = mine === undefined ? undefined : { typeId, pending: mine.pending === true, ...(mine.depth ? { depth: mine.depth } : {}) };
      if (mc === undefined) return { v: null, s: 'off' };
      // The control reports no cell as "not pending, no depth", the same as a failed read. Before the first read starts nothing is held and the control shows
      // no banner (no sign-in or scope problem): the orders are still to come, so M reads "reading" (the structures reader's change signal refills it).
      if (!mc.pending && mc.depth === undefined && mine?.error === undefined) {
        const sid = draftHome();
        if (deps.structures !== undefined && sid?.kind === 'structure' && deps.structures.cell(sid.structureId, typeId) === undefined && market?.marketReadable() === true) return { v: null, s: 'read' };
      }
    } else if (m === null) return { v: null, s: 'off' };
    else mc = marketCellOf(c, m, typeId);
    if (mc === undefined || mc.pending) return { v: null, s: 'read' };
    if (!marketReady(mc, now)) return { v: null, s: 'off' };
    const sf = shortfallOf({ typeId, qty }, { hub: deps.prices.cell?.(typeId), market: mc }, now);
    return sf.sell === null ? { v: null, s: 'off' } : { v: heldCost({ qty }, mc) + sf.sell, s: 'ok' };
  };


  // The setup line, the Prices row and the Assumptions drawer (the board's .in-m1 group). The cap lives in s.assume.longestJobS
  // (a draft field, changed by the pace buttons); a cap the engine cannot plan (more than 100,000 jobs for one node) is refused and the old one stays.
  const assumeHost = el('div', { cls: 'in-m1' });
  assumeHost.setAttribute('data-w', widthOf(body.clientWidth));
  let capErr = '', drawerOpen = false;
  /** The pilots' own slot counts for the drawer (max values), read once in the background. */
  let pilotMax: Map<number, PilotRead> | null = null;
  let pilotMaxAsked = false;
  // The error of a change that could not be re-planned: kept here so every later draw of the progress area shows it again (a waiting entry's draw would drop it).
  let planErr = '';
  let planErrHead: string = PLAN_FAILED;
  /** A Reset has failed, and the line's own decision after it is still to come. */
  let resetDecides = false;
  /** The reason of the last change that did not take. */
  let failText = '';
  /** How many times a failed change put its reason on screen (`planErr` in the progress area); a Home pick that was not applied and moved it needs no notice of the picker. */
  let planErrShown = 0;
  /** `planErrShown` when the Reset on its way began. */
  let resetShown = 0;
  // One change note at a time, drawn inside the row whose data-id is `row`; its Undo runs `undo`, which writes no new note. Its line is `head`
  // (what changed) and `tail` (its effect, from the plan before it to the plan it made): m1 joins them once both plans are known.
  type Note = { row: string; head: () => string; tail: (from: FPlan, to: FPlan) => string; undo: () => Promise<void> };
  let undoNote: Note | null = null;
  /** The note whose own Undo is running now (set only while its apply starts): the change it makes is that note's revert. */
  let undoing: Note | null = null;
  /** Retry's hooks: called when the line has taken the Reset it runs, and when the change on its way has ended. */
  let resetDone: (() => void) | null = null, onIdle: (() => void) | null = null;
  /** The first change Retry makes has cleared the alert and the change line; the next ones leave what it says. */
  let retryCleared = false;
  const noteOf = (row: string, head: () => string, tail: (from: FPlan, to: FPlan) => string, again: () => Promise<void>): Note => {
    const n: Note = { row, head, tail, undo: () => { undoing = n; try { return again(); } finally { undoing = null; } } };
    return n;
  };
  let assumeBusy = false;
  /**
   * A commit made while a change is in flight or while the plan is read (`drawn` is null) is kept, not dropped: one entry per key (the last
   * commit of a key wins and keeps the key's place), run in commit order, one at a time, once the panel is idle. `drain` runs the first one;
   * the end of a change and the end of a read that drew a plan call it. A page that is left takes the player's own over unplanned (`leave`).
   * An entry that runs from the queue (`draining`) does not clear the alert, the error or the change line the entries before it left: they stay
   * until the user's own next commit. One exception: the marker-only Prices reset (`resetSide`, the side already is the default one) drops
   * the drawer's Undo even while draining, because it would bring the old marker back over the reset; m1's change stack keeps its entries.
   */
  // Each entry keeps its place among the player's changes from its click (`m1.reserve`), so a Buy made while it waits is newer than it.
  // `ends`: set on an entry Reset queued (its own Longest job or Prices reset waiting for a change in flight): called when it has run, so Reset is
  // done only after it (`resetWaits`) and what it sets is Reset's, not a change of its own. A player's entry has none.
  const pending = new Map<string, { run: () => Promise<unknown>; at: number; ends: Array<() => void> | null }>();
  /** True while one of Reset's own applies is being started (`ownReset`): an entry it queues is Reset's. */
  let byReset = false;
  const resetWaits: Array<Promise<void>> = [];
  const ownReset = <T>(f: () => T): T => { byReset = true; try { return f(); } finally { byReset = false; } };
  /** `locked`: the commit comes from a row that a busy change locks (Home, Hauling, Slots, Invention): it waits only while no plan is drawn; a commit on it while busy stays ignored.
   *  Reset's own reset of a locked row is no player commit: it waits like any other, or the change it sets back stays in effect. */
  const defer = (key: string, run: () => Promise<unknown>, locked = false): boolean => {
    if (dead || leaving || !(drawn === null || (assumeBusy && (!locked || byReset)))) return false;
    // An entry that takes the place of one of Reset's keeps its waiters, so Reset is never left waiting for an entry that is gone.
    let ends = pending.get(key)?.ends ?? null;
    if (byReset) { const e = ends ?? []; ends = e; resetWaits.push(new Promise<void>((r) => { e.push(r); })); }
    pending.set(key, { run, at: m1.reserve(), ends });
    return true;
  };
  /** Reset overrides a commit the player queued before it: that entry is dropped, Reset's own stay (a commit made while Reset is on its way is not taken at all). */
  const dropQueued = (): void => { for (const [k, v] of pending) if (v.ends === null) pending.delete(k); };
  let draining = false;
  /** The page is being left: a change is set and listed, not planned (Review plans it). */
  let leaving = false;
  /** No change can be made now: one is on its way or no plan is drawn, unless the page is being left. */
  const shutNow = (): boolean => !leaving && (assumeBusy || drawn === null);
  /** The place of the entry running from the queue: the change it applies takes it (`applyChange`). */
  let drainAt: number | undefined;
  const drain = (): void => {
    // Retry makes its steps first; a Reset runs its own entries meanwhile.
    if (draining || dead || assumeBusy || drawn === null || (retrying && !m1.resetting())) return;
    const first = pending.entries().next();
    if (first.done === true) return;
    pending.delete(first.value[0]);
    draining = true;
    drainAt = first.value[1].at;
    // The entry may throw before it returns its promise: that must neither escape nor stall the queue.
    const ends = first.value[1].ends ?? [];
    const settled = (): void => { draining = false; drainAt = undefined; for (const f of ends) f(); drain(); };
    let run: Promise<unknown>;
    try { run = Promise.resolve(first.value[1].run()); } catch (e) { run = Promise.reject(e); }
    void run.then(settled, settled);
  };
  /** The page is left with choices still waiting: each is made now, in order, so the draft and the change line have it. What Reset queued is Reset's (`m1.handOver`). */
  const leave = (): void => {
    leaving = true;
    for (const { run, at, ends } of pending.values()) if (ends === null) { drainAt = at; void run().catch(() => undefined); }
    drainAt = undefined;
    pending.clear();
  };
  // While a change is applied: the controls lockRows disabled (every draw in the meantime adds its own).
  let busyLocked: HTMLElement[] = [];
  const costOf = (p: FPlan): string => iskShortH(totalWithHaul(p));
  /** The figures of a change that moved: one that reads the same before and after is left out. */
  const totals = (a: FPlan, b: FPlan): string => (costOf(a) === costOf(b) ? '' : `Total ${costOf(a)} → ${costOf(b)}`);
  const effects = (a: FPlan, b: FPlan, withCost = true): string => {
    const x = dur(endOf(a)), y = dur(endOf(b));
    return [x === y ? '' : `finish ${x} → ${y}`, a.jobCount === b.jobCount ? '' : `jobs ${a.jobCount} → ${b.jobCount}`, withCost ? totals(a, b) : ''].filter((p) => p !== '').join(' · ');
  };
  /**
   * Disables every control the Home, Hauling and Slots rows hold now (the picker's nodes live across draws, so they are found where they sit)
   * while a change is being planned; returns the ones it disabled. The change keeps them in busyLocked, and so does every draw of the panel
   * while the change is in flight (a Prices switch, a price arrival), so a row drawn again stays locked; the end of the change enables them
   * all. Closing the drawer changes nothing, so its Close stays on. A control that was disabled already (for its own reason: a v1 draft, an invalid hauling form) is not taken and stays disabled.
   */
  const lockRows = (): HTMLElement[] => {
    const out: HTMLElement[] = [];
    const walk = (n: HTMLElement): void => {
      if (['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'].includes(n.tagName) && !n.hasAttribute('disabled') && n.getAttribute('data-t') !== 'drawer-close') { n.setAttribute('disabled', ''); out.push(n); }
      for (const k of Array.from(n.childNodes)) walk(k as HTMLElement);
    };
    for (const r of Array.from(assumeHost.childNodes) as HTMLElement[]) if (r.getAttribute?.('data-id') === 'drawer') walk(r);
    return out;
  };
  /**
   * The one apply path of an assumption row: `mutate` sets the new value and returns what puts the old one back; the plan is made again; a
   * `refuse` text (the engine cannot plan it) puts the old value back and shows the alert; a failure puts it back and shows the error. 
   * the change is handed to m1 when it is made (before its plan), so the order of the changes is the order the player made them, whatever order
   * their plans arrive in; one that does not take leaves m1 again. A change that took (and is not an undo) leaves a note with `head`, `tail` and
   * `again` as its Undo.
   */
  const applyChange = async (a: {
    row: string; undo: boolean; mutate: () => () => void;
    head: () => string; tail: (from: FPlan, to: FPlan) => string; refuse?: (base: FPlan, labels: Map<number, Label>) => string | null; again: () => Promise<void>;
  } & ApplyHooks): Promise<void> => {
    // A closed page plans nothing more: Reset's next own reset, run after the page closed, is not started.
    if (dead) return;
    if (leaving) { m1.settle(); a.mutate(); m1.noting(noteOf(a.row, a.head, a.tail, a.again), drainAt); a.landed?.(); return; }
    if (assumeBusy || drawn === null) return;
    // The note this apply undoes (read before any await: its Undo sets it only while the apply starts): m1 drops that change, and only that one.
    const reverts = a.undo ? undoing : null;
    // A change run from the queue takes the place of its click; a change made now, the next place.
    const at = draining ? drainAt : undefined;
    drainAt = undefined;
    assumeBusy = true;
    if (!draining && !retryCleared) { capErr = ''; undoNote = null; }
    retryCleared = retrying;
    assumeHost.setAttribute('aria-busy', 'true');
    busyLocked.push(...lockRows());
    // A plan on its way (a decision, new prices) is dropped by this change: if the change fails, that plan is still owed.
    const overtook = doneSeq !== seq;
    const my = ++seq;
    // What moved before this change without a change of its own (a lost price's Buy dropped) is not part of it.
    m1.settle();
    const wasOver = drawn.base.tooMany !== undefined;
    const back0 = a.mutate();
    work.start('settings');
    bump();
    let note: Note | null = null;
    let restore: (() => void) | null = null;
    if (reverts !== null) restore = m1.reverting(reverts);
    else if (!a.undo) { note = noteOf(a.row, a.head, a.tail, a.again); m1.noting(note, at); }
    else m1.settle();
    let put = false;
    const back = (): void => {
      if (put) return;
      put = true;
      back0();
      bump();
      if (note !== null) m1.dropped(note); else if (restore !== null) restore(); else m1.settle();
    };
    // A later draw (a decision, a price) may overtake this one: the state still settles, only the drawing is left to that later draw.
    let superseded = false, owed = false;
    try {
      const now = await planNow();
      const { groups, labels } = now;
      let base = now.base;
      if (dead) return;
      superseded = my !== seq;
      // A change that takes the plan past the job limit does not take; past it already, it does (it may be what brings the plan back under).
      if (base.tooMany !== undefined && !wasOver) throw base.tooMany;
      const refused = a.refuse?.(base, labels) ?? null;
      if (refused !== null) {
        capErr = refused;
        back();
        if (!superseded) {
          base = await q.fg(() => decidedPlan(c));
          if (dead) return;
          superseded = my !== seq;
        }
      } else if (reverts !== null) {
        if (undoNote === reverts) undoNote = null;
      } else if (note !== null) {
        undoNote = note;
      }
      if (refused === null) a.landed?.();
      // Reset answers for its own changes as a whole. A setting the player made since a failed Reset must not be taken back by it.
      if (!m1.resetting()) { failed.delete(a.key ?? a.row); if (refused === null) failed.delete('reset'); }
      if (!superseded) { replanned(); draw(groups, base, labels); }
    } catch (e) {
      // The page is closed: the draft, planned again by the step on screen, keeps the change, and so does the line on the way back.
      if (dead) return;
      back();
      const err = errText(e), key = a.key ?? a.row;
      // Retry makes the same change again; an Undo keeps naming the note it takes back.
      if (!m1.resetting()) {
        if (!retrying) failed.delete(key);
        failed.set(key, { title: PLAN_FAILED, err, run: a.retry ?? (reverts !== null ? () => reverts.undo() : () => applyChange(a)) });
      }
      // Overtaken, it is said too: the plan drawn instead does not hold it.
      failText = err;
      planErrShown += 1;
      showFailed();
      if (my === seq) {
        // The pressed button may have moved ahead of the basis that was put back.
        if (drawn !== null) drawAssume(drawn.base);
        // A decision that still waits for its timer makes that plan itself.
        owed = overtook && !baseStale;
        // The change is undone and the rows stay: the dates it dropped are asked for again.
        if (!owed) refreshAll();
      }
      superseded = my !== seq;
    } finally {
      assumeBusy = false; assumeHost.removeAttribute('aria-busy');
      for (const x of busyLocked) x.removeAttribute('disabled');
      busyLocked = [];
    }
    c.changed();
    // An overtaking load left no plan drawn (`drawn` is null while it reads): it read the value this call has just settled, so it reads again.
    if (superseded && !dead) void (drawn === null ? load() : redrawBase()); else if (owed) void redrawBase(); else planned();
    drain();
    // After the next queued change has started, so the text stays through a row of them.
    if (!assumeBusy) work.end('settings');
    onIdle?.(); onIdle = null;
  };
  const capRefused = (cap: number) => (base: FPlan, labels: Map<number, Label>): string | null => {
    // The plan would pass the 5,000 jobs a saved plan holds (base is then pass 1's plan): refused like the per-node limit.
    if (base.capTotal !== null) return planJobsText(capName(cap), base.capTotal.jobs ?? undefined);
    if (base.capJobs.length === 0) return null;
    const key = base.capJobs[0]!;
    const nd = base.nodes.find((n) => n.key === key);
    return capJobsText(nd === undefined ? key : (labels.get(nd.typeId)?.name ?? `Type ${nd.typeId}`), capName(cap));
  };
  const applyCap = async (cap: number, undo: boolean): Promise<void> => {
    if (!undo && defer('longest', () => applyCap(cap, false))) return;
    const prev = s.assume.longestJobS;
    if (shutNow()) return;
    if (cap === prev) {
      if (leaving || drawn === null) return;
      notOwed('longest');
      // The current option again (after a refusal too): nothing to plan; the alert goes, the panel is drawn again.
      if (capErr !== '' && !draining) { capErr = ''; drawAssume(drawn.base); c.changed(); } else drawAssume(drawn.base);
      return;
    }
    await applyChange({
      row: 'longest', undo,
      mutate: () => { s.assume.longestJobS = cap; itemDays.clear(); return () => { s.assume.longestJobS = prev; }; },
      head: () => `Longest job: ${capName(prev)} → ${capName(cap)}`, tail: (was, base) => effects(was, base, false),
      refuse: capRefused(cap),
      again: () => applyCap(prev, true), ...(undo ? {} : { retry: () => applyCap(cap, false) }),
    });
  };
  // The Prices row. The side the plan is priced at is the basis' side (sell when there is no basis); a switch applies at once.
  const sideOf = (): 'sell' | 'buy' => (s.basis?.side === 'buy' ? 'buy' : 'sell');
  const sideName = (side: 'sell' | 'buy'): string => `${hub} ${side}`;
  /**
   * What the Undo of a change to `row` puts in place: the basis in effect then, with that row and its "from your defaults" marker as they
   * were before the change. Another row may have moved since (Reset put it back): it stays as it is. Without a v2 basis on either side the
   * one from before the change goes back whole.
   */
  const undoneBasis = (prev: StoredBasisV2 | null, row: string): StoredBasisV2 | null => {
    const now = s.basis;
    if (prev === null || now === null || prev.v !== 2 || now.v !== 2) return prev;
    const out = structuredClone(now);
    if (row === 'home') {
      if (prev.home === undefined) delete out.home; else out.home = structuredClone(prev.home);
      out.from = { ...out.from, home: prev.from.home };
    } else if (row === 'hauling') {
      if (prev.haul === undefined) delete out.haul; else out.haul = { ...prev.haul };
      out.from = { ...out.from, haul: prev.from.haul };
    } else {
      out.side = prev.side;
      out.from = { ...out.from, side: prev.from.side };
    }
    return out;
  };
  /** Puts `next` (a whole basis, or none) in place of the held one and plans again; Undo puts that row back as it was (`undoneBasis`). */
  const applyBasis = async (next: StoredBasisV2 | null, undo: boolean, row = 'prices', head?: () => string, hooks: ApplyHooks = {}): Promise<void> => {
    if (shutNow()) {
      // Nothing is planned: the toggle already moved its pressed button, so the panel is drawn again from the basis.
      if (drawn !== null) drawAssume(drawn.base);
      return;
    }
    const prev = s.basis === null ? null : structuredClone(s.basis);
    const from = sideOf(), to: 'sell' | 'buy' = next?.side === 'buy' ? 'buy' : 'sell';
    await applyChange({
      row, undo, ...hooks,
      mutate: () => { s.basis = next === null ? null : structuredClone(next); return () => { s.basis = prev; }; },
      head: head ?? (() => `Price basis: ${sideName(from)} → ${sideName(to)}`), tail: totals,
      // An Undo that will run makes a pick still pending in the picker stale; one pressed while busy changes nothing, so the pick stays.
      again: () => { if (row === 'home' && !assumeBusy && drawn !== null) homeCtl?.drop(); return applyBasis(undoneBasis(prev, row), true, row); },
    });
  };
  const switchSide = (side: 'sell' | 'buy'): Promise<void> => {
    // Reset is on its way and sets the side back: a switch made meanwhile is not applied (it would vanish into "was"); the row shows the side held.
    if (m1.resetting()) {
      if (drawn !== null) drawAssume(drawn.base);
      return Promise.resolve();
    }
    // Before the same-side check: a later commit of the row replaces the waiting one, so the last one wins even when it is the side now held.
    if (defer('prices', () => switchSide(side))) {
      // The toggle already moved its pressed button: the rows are drawn again from the basis until the waiting switch runs.
      if (drawn !== null) drawAssume(drawn.base);
      return Promise.resolve();
    }
    if (side === sideOf()) { notOwed('prices'); return Promise.resolve(); }
    const hooks: ApplyHooks = { retry: () => switchSide(side) };
    const held = s.basis === null ? undefined : structuredClone(s.basis);
    const next = (held === undefined ? undefined : withSide(held, side)) as StoredBasisV2 | undefined;
    if (next === undefined || next.v !== 2) {
      return applyBasis({ v: 2, side, hub: hubKey, from: { side: false, home: true, haul: true } }, false, 'prices', undefined, hooks);
    }
    next.from = { ...next.from, side: false };
    return applyBasis(next, false, 'prices', undefined, hooks);
  };
  // Reset goes to the default side (Settings.defaults.side, read now; sell when none). The Prices row is not locked while a re-plan is in
  // flight, so a reset pressed then waits like a toggle (the same key: the last of the two wins).
  const resetSide = (): Promise<void> => {
    if (defer('prices', resetSide)) return Promise.resolve();
    if ((assumeBusy && !leaving) || s.basis === null) return Promise.resolve();
    const target: 'sell' | 'buy' = readDefaults(deps.store)?.defaults.side === 'buy' ? 'buy' : 'sell';
    const next: StoredBasisV2 = { ...structuredClone(s.basis), side: target, from: { ...s.basis.from, side: true } };
    if (sideOf() === target) {
      // The side already is the default one: only the marker changes, nothing to plan again. No plan moves, so the change stack keeps every
      // change (a note still listed is still in effect); only the drawer's own Undo goes, since it would bring the old marker back.
      s.basis = next;
      undoNote = null;
      c.changed();
      if (drawn !== null) drawAssume(drawn.base);
      return Promise.resolve();
    }
    return applyBasis(next, false);
  };
  // ---- The Home, Hauling and Slots rows. A project's own copy is edited here and never on Projects > Defaults; each edit is
  // applied at once through applyBasis or applyChange (a change line with Undo) and clears its "from your defaults" mark.
  let homeOpen = false;
  /** What was typed in the drawer's Home structure field and not yet turned into a Home; it goes to the picker as its query and stays in the field. */
  let homeTyped = '';
  /** The text of that field before it is applied (Enter, or the field is left). */
  const homeHalf = new Map<string, string>();
  /** The last Home picked or dropped in this session: the first button of the Home toggle names it again. */
  let lastHome: MyMarket | null = null;
  const haulTyped = new Map<string, string>();
  /** The haul the hauling fields were last drawn from: when the haul in effect is another one (taken, undone, reset, put back), the fields are drawn from it. */
  let haulDrawn = 'null';
  const slotTyped = new Map<string, string>();
  const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  const homeName = (m: MyMarket | null | undefined): string => (m === null || m === undefined ? 'Not used' : nameOf(m));
  const haulText = (h: Haul | undefined): string => haulTextOf(h, 'Not included');
  /** Sets the draft's Home (none: Not used) through the shared basis apply; true when the draft has it afterwards. */
  const applyHome = async (home: MyMarket | null, fromHome: boolean, undo: boolean, own = false, retry: ApplyHooks['retry'] = () => applyHome(home, fromHome, undo, own)): Promise<boolean> => {
    if (!own && !undo && defer('home', () => applyHome(home, fromHome, false), true)) return false;
    const cur = s.basis;
    if (cur === null) return false;
    homeTyped = ''; homeHalf.clear();
    // A Home change that is not the picker's own makes an answer still pending in the picker stale. One pressed while a change is applied is
    // not applied (applyBasis returns), so it drops nothing.
    if (!own && !assumeBusy && drawn !== null) homeCtl?.drop();
    const before = cur.home ?? null;
    const next: StoredBasisV2 = structuredClone(cur);
    next.from = { ...cur.from, home: fromHome };
    if (home === null) delete next.home; else next.home = structuredClone(home);
    // The toggle's candidate follows only a Home the draft really has: kept when the change takes, at once or on a Retry, ahead of its draw.
    const landed = (): void => {
      if (before !== null) lastHome = before;
      if (home !== null) lastHome = home;
    };
    await applyBasis(next, undo, 'home', () => `Home market: ${homeName(before)} → ${homeName(home)}`, { landed, retry });
    return sameJson(s.basis?.home ?? null, home);
  };
  /** The Home and its marker as they were when the picker's last structure pick started, and what that pick put in: what a declined consent restores. */
  let homePick: { home: MyMarket | null; fromHome: boolean; picked: MyMarket | null; lastHome: MyMarket | null; note?: Note | null } | null = null;
  /**
   * The picker's calls. A late answer (a name read, a declined consent) only acts while the draft's Home still is the one the pick made;
   * otherwise it is dropped (true: nothing to report). A revert puts back the Home and marker from before the pick.
   */
  const onHomePick = async (m: MyMarket | null, how: 'pick' | 'revert' | 'rename', again?: () => void): Promise<boolean | 'shown'> => {
    const cur = s.basis;
    const apply = async (home: MyMarket | null, fromHome: boolean): Promise<boolean | 'shown'> => {
      const shown = planErrShown;
      const ok = await applyHome(home, fromHome, how !== 'pick', true, again);
      return ok ? true : planErrShown !== shown ? 'shown' : false;
    };
    if (how === 'pick') {
      const snap = cur === null ? null : {
        home: cur.home === undefined ? null : structuredClone(cur.home), fromHome: cur.from.home, picked: m === null ? null : structuredClone(m),
        lastHome: lastHome === null ? null : structuredClone(lastHome), note: null as Note | null,
      };
      homePick = snap;
      const out = await apply(m, false);
      // The note the pick left: a declined consent reverts that change.
      if (snap !== null && homePick === snap) snap.note = undoNote?.row === 'home' ? undoNote : null;
      return out;
    }
    if (cur === null) return true;
    if (how === 'rename') {
      if (m?.kind !== 'structure' || cur.home?.kind !== 'structure' || cur.home.structureId !== m.structureId) return true;
      return apply(m, false);
    }
    const snap = homePick;
    if (snap === null || !sameJson(cur.home ?? null, snap.picked)) return true;
    undoing = snap.note ?? null;
    let run: Promise<boolean | 'shown'>;
    try { run = apply(snap.home, snap.fromHome); } finally { undoing = null; }
    const ok = await run;
    // The toggle's candidate goes back to the one from before the pick, not the declined structure.
    if (!sameJson(lastHome, snap.lastHome)) {
      lastHome = snap.lastHome;
      if (!assumeBusy && drawn !== null) drawAssume(drawn.base);
    }
    return ok;
  };
  const applyHaul = async (haul: Haul | undefined, fromHaul: boolean, undo: boolean): Promise<void> => {
    if (!undo && defer('hauling', () => applyHaul(haul, fromHaul, false), true)) return;
    const cur = s.basis;
    if (cur === null) return;
    const before = cur.haul;
    const next: StoredBasisV2 = structuredClone(cur);
    next.from = { ...cur.from, haul: fromHaul };
    if (haul === undefined) delete next.haul; else next.haul = { ...haul };
    await applyBasis(next, undo, 'hauling', () => `Hauling: ${haulText(before)} → ${haulText(haul)}`, { retry: () => applyHaul(haul, fromHaul, undo) });
  };
  const setSlots = (limits: SlotLimits | undefined, fromSlots: boolean): void => {
    const a = { ...s.assume, fromSlots };
    if (limits === undefined) delete a.slotLimits; else a.slotLimits = limits;
    s.assume = a;
  };
  const applySlots = async (limits: SlotLimits | undefined, fromSlots: boolean, head: () => string, undo: boolean, hooks: ApplyHooks = {}, undone?: () => SlotLimits | undefined): Promise<void> => {
    if (!undo && defer('slots', () => applySlots(limits, fromSlots, head, false), true)) return;
    if (shutNow()) return;
    const prevLimits = s.assume.slotLimits === undefined ? undefined : structuredClone(s.assume.slotLimits);
    const prevFrom = s.assume.fromSlots;
    await applyChange({
      row: 'slots', undo, ...hooks,
      mutate: () => { setSlots(limits === undefined ? undefined : structuredClone(limits), fromSlots); itemDays.clear(); return () => { setSlots(prevLimits, prevFrom); }; },
      head, tail: (was, base) => effects(was, base),
      // Another count may have moved since (Retry of an Undo that failed): only this one goes back.
      again: () => (undone === undefined || sameJson(s.assume.slotLimits, limits)
        ? applySlots(prevLimits, prevFrom, head, true, keyed(hooks)) : applySlots(undone(), false, head, true, keyed(hooks))),
    });
  };
  /** The hooks of an Undo: its setting's name only, since Retry of an Undo runs the note's own. */
  const keyed = (h: ApplyHooks): ApplyHooks => (h.key === undefined ? {} : { key: h.key });
  const pilotName = (id: number): string => deps.characters.find((x) => x.id === id)?.name ?? `Character ${id}`;
  const SLOT_NAME = { reactions: 'Reactions', manufacturing: 'Manufacturing', science: 'Science' } as const;
  const commitSlot = (id: number, kind: keyof typeof SLOT_NAME, text: string, cell: HTMLInputElement): void => {
    const key = `${id}:${kind}`;
    slotTyped.set(key, text);
    const k = kind;
    // An invalid value: the field is marked and the text stays; nothing is applied.
    if (slotBad(text)) { cell.setAttribute('aria-invalid', 'true'); return; }
    cell.removeAttribute('aria-invalid');
    // While no plan is drawn the commit waits (the typed text stays); while a change is applied nothing is committed, the draw that ends it shows the text.
    if (defer(`slots:${key}`, () => { commitSlot(id, kind, text, cell); return Promise.resolve(); }, true)) return;
    if (shutNow()) return;
    slotTyped.delete(key);
    const t = text.trim();
    const before = s.assume.slotLimits?.[String(id)]?.[k];
    // The value the project already has: nothing to apply, no change line.
    if ((t === '' ? undefined : Number(t)) === before) { cell.value = before === undefined ? '' : String(before); notOwed(`slots:${key}`); return; }
    void setSlot(id, kind, t === '' ? undefined : Number(t));
  };
  /** Sets one count (undefined: none) in the limits in effect; Retry sets it in the limits of its own time. */
  const setSlot = (id: number, kind: keyof typeof SLOT_NAME, after: number | undefined): Promise<void> => {
    const before = s.assume.slotLimits?.[String(id)]?.[kind];
    const having = (v: number | undefined): SlotLimits | undefined => {
      const limits: SlotLimits = structuredClone(s.assume.slotLimits ?? {});
      const mine = (limits[String(id)] ??= {});
      if (v === undefined) delete mine[kind]; else mine[kind] = v;
      if (Object.keys(mine).length === 0) delete limits[String(id)];
      return Object.keys(limits).length === 0 ? undefined : limits;
    };
    return applySlots(having(after), false, () => `Slots per pilot: ${pilotName(id)} ${SLOT_NAME[kind].toLowerCase()} ${slotText(before)} → ${slotText(after)}`, false,
      { key: `slots:${id}:${kind}`, retry: () => setSlot(id, kind, after) }, () => having(before));
  };
  const resetSlots = (): Promise<void> => {
    const d = readDefaults(deps.store)?.defaults.slotLimits;
    return applySlots(d === undefined ? undefined : structuredClone(d), true, () => 'Slots per pilot: back to your defaults', false);
  };
  const resetHome = async (): Promise<void> => {
    // While a change is in flight Reset's own reset waits for it, the marker-only one too: written now, a refused or failed change would
    // put its whole old basis back, the old marker with it.
    if (defer('home', resetHome, true)) return;
    const cur = s.basis;
    if (cur === null) return;
    const target = readDefaults(deps.store)?.market ?? null;
    if (sameJson(cur.home ?? null, target)) {
      // The Home already is the default one: only the marker changes, nothing to plan again.
      s.basis = { ...structuredClone(cur), from: { ...cur.from, home: true } };
      c.changed();
      return;
    }
    await applyHome(target, true, false);
  };
  const resetHaul = async (): Promise<void> => {
    // While a change is in flight Reset's own reset waits for it, the marker-only one too: written now, a refused or failed change would
    // put its whole old basis back, the old marker with it.
    if (defer('hauling', resetHaul, true)) return;
    const cur = s.basis;
    if (cur === null) return;
    const target = haulFromDefaults(readDefaults(deps.store)?.defaults.haul);
    if (sameJson(cur.haul ?? null, target ?? null)) {
      s.basis = { ...structuredClone(cur), from: { ...cur.from, haul: true } };
      c.changed();
      return;
    }
    await applyHaul(target, true, false);
  };
  /** Applies the four typed hauling fields: all four valid and filled make a haul, all four empty leave hauling out, anything else waits. */
  const commitHaul = (): void => {
    const r = typedHaul(haulTyped);
    if (r === null) return;
    if (sameJson(r.haul ?? null, s.basis?.haul ?? null)) { notOwed('hauling'); return; }
    haulTyped.clear();
    void applyHaul(r.haul, false, false);
  };
  // The Invention skills row, now a section of the drawer. The shown triple is the project's own when set, else the pilots' lowest levels.
  const invTyped = new Map<string, string>();
  const invNow = (): InvT => {
    const a = s.assume.invention ?? s.invDefault ?? { science1: 0, science2: 0, encryption: 0 };
    return { science1: a.science1, science2: a.science2, encryption: a.encryption };
  };
  const setInv = (v: Assume['invention']): void => {
    const a = { ...s.assume };
    if (v === undefined) delete a.invention; else a.invention = v;
    s.assume = a;
  };
  const applyInv = async (next: Assume['invention'], head: () => string, undo: boolean, hooks: ApplyHooks = {}, undone?: () => Assume['invention']): Promise<void> => {
    if (!undo && defer('invention', () => applyInv(next, head, false), true)) return;
    if (shutNow()) return;
    const prev = s.assume.invention === undefined ? undefined : { ...s.assume.invention };
    await applyChange({
      row: 'invention', undo, ...hooks,
      mutate: () => { setInv(next === undefined ? undefined : { ...next }); itemDays.clear(); return () => { setInv(prev); }; },
      head, tail: (was, base) => effects(was, base),
      again: () => applyInv(undone === undefined || sameJson(s.assume.invention, next) ? prev : undone(), head, true, keyed(hooks)),
    });
  };
  const commitInv = (i: number, text: string, cell: HTMLInputElement): void => {
    const key = `inv:${i}`;
    invTyped.set(key, text);
    if (invBad(text)) { cell.setAttribute('aria-invalid', 'true'); return; }
    if (defer(`invention:${i}`, () => { commitInv(i, text, cell); return Promise.resolve(); }, true)) return;
    if (shutNow()) return;
    invTyped.delete(key);
    const value = Number(text.trim());
    if (invNow()[INV_KEYS[i]!] === value) { cell.value = String(value); cell.removeAttribute('aria-invalid'); notOwed(`invention:${i}`); return; }
    void setInvLevel(i, value);
  };
  /** Sets one level in the triple in effect; Retry sets it in the triple of its own time. */
  const setInvLevel = (i: number, value: number): Promise<void> => {
    const before = invNow();
    const having = (v: number): InvT & { fromSkills: boolean } => ({ ...invNow(), [INV_KEYS[i]!]: v, fromSkills: false });
    const after = having(value);
    return applyInv(after, () => `Invention skills: ${invText(before)} → ${invText(after)}`, false,
      { key: `invention:${i}`, retry: () => setInvLevel(i, value) }, () => having(before[INV_KEYS[i]!]));
  };
  const resetInv = async (): Promise<void> => {
    const before = invNow();
    await applyInv(undefined, () => `Invention skills: ${invText(before)} → ${invText(s.invDefault ?? { science1: 0, science2: 0, encryption: 0 })}`, false);
  };
  /** The one Reset of the change line: puts every changed assumption (side, Home, hauling, slots) back to the defaults, then draws once. */
  const resetAssume = async (): Promise<void> => {
    dropQueued();
    // A closed page sets nothing back, a marker included: what is still off stays on the line (`m1.handOver`).
    if (!dead && s.basis?.from.side === false) await ownReset(resetSide);
    if (!dead && s.basis?.from.home === false) await ownReset(resetHome);
    if (!dead && s.basis?.from.haul === false) await ownReset(resetHaul);
    if (!s.assume.fromSlots) await ownReset(resetSlots);
    if (s.assume.invention !== undefined && !s.assume.invention.fromSkills) await ownReset(resetInv);
    // Reset's own applies that wait for a change in flight run before Reset is done: what they set is not recorded as changes.
    while (resetWaits.length > 0) await Promise.all(resetWaits.splice(0));
    if (dead) return;
    undoNote = null;
    // A row's own Retry would redo that row only: what is owed is the whole Reset, and it plans again itself.
    if (planErrShown !== resetShown) { failed.delete('plan'); failed.set('reset', { title: PLAN_FAILED, err: failText, run: redoReset }); }
    else failed.delete('reset');
    showFailed();
    c.changed();
  };
  /**
   * The note of a change made before this page was built (Review and Back): what it says and its Undo follow from the states around it (`at`),
   * so no row needs an Undo of its own here.
   */
  const revive = (row: string, at: () => M1At | null): Note => {
    type St = M1At['was'];
    const assumeOf = (st: St): Assume => st.a.assume as Assume;
    const invOf = (st: St): InvT => assumeOf(st).invention ?? s.invDefault ?? { science1: 0, science2: 0, encryption: 0 };
    const sideIn = (st: St): string => sideName(basisAt(st.a)?.side === 'buy' ? 'buy' : 'sell');
    /** The counts a change of Slots per pilot set, each with its value before and after. */
    const counts = ({ was, made }: M1At): Array<{ id: string; kind: keyof typeof SLOT_NAME; from: number | undefined; to: number | undefined }> => {
      const a = assumeOf(was).slotLimits ?? {}, b = assumeOf(made).slotLimits ?? {};
      return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((id) => (Object.keys(SLOT_NAME) as Array<keyof typeof SLOT_NAME>)
        .map((kind) => ({ id, kind, from: a[id]?.[kind], to: b[id]?.[kind] })).filter((x) => x.from !== x.to));
    };
    const words = (x: M1At): string => {
      const { was, made } = x;
      switch (row) {
        case 'longest': return `Longest job: ${capName(assumeOf(was).longestJobS)} → ${capName(assumeOf(made).longestJobS)}`;
        case 'home': return `Home market: ${homeName(basisAt(was.a)?.home)} → ${homeName(basisAt(made.a)?.home)}`;
        case 'hauling': return `Hauling: ${haulText(basisAt(was.a)?.haul)} → ${haulText(basisAt(made.a)?.haul)}`;
        case 'slots': return `Slots per pilot: ${counts(x).map((n) => `${pilotName(Number(n.id))} ${SLOT_NAME[n.kind].toLowerCase()} ${slotText(n.from)} → ${slotText(n.to)}`).join(', ')}`;
        case 'invention': return `Invention skills: ${invText(invOf(was))} → ${invText(invOf(made))}`;
        default: return `Price basis: ${sideIn(was)} → ${sideIn(made)}`;
      }
    };
    /** The assumptions its Undo puts in place. Another count or level may have moved since (Retry of an Undo that failed): only this one goes back. */
    const undone = (x: M1At): Assume => {
      const out = structuredClone(assumeOf(x.back)), made = assumeOf(x.made);
      if (row === 'slots' && !sameJson(s.assume.slotLimits, made.slotLimits)) {
        const limits: SlotLimits = structuredClone(s.assume.slotLimits ?? {});
        for (const n of counts(x)) {
          const mine = (limits[n.id] ??= {});
          if (n.from === undefined) delete mine[n.kind]; else mine[n.kind] = n.from;
          if (Object.keys(mine).length === 0) delete limits[n.id];
        }
        if (Object.keys(limits).length === 0) delete out.slotLimits; else out.slotLimits = limits;
        out.fromSlots = false;
      }
      if (row === 'invention' && !sameJson(s.assume.invention, made.invention)) {
        const a = invOf(x.was), b = invOf(x.made), v = invNow();
        for (const k of INV_KEYS) if (a[k] !== b[k]) v[k] = a[k];
        out.invention = { ...v, fromSkills: false };
      }
      return out;
    };
    // The words of a change already off the line (its Undo is on its way) are the last ones it had.
    let said = '';
    const head = (): string => { const x = at(); if (x !== null) said = words(x); return said; };
    const tail = (was: FPlan, base: FPlan): string => (row === 'longest' ? effects(was, base, false) : row === 'slots' || row === 'invention' ? effects(was, base) : totals(was, base));
    return noteOf(row, head, tail, () => {
      const x = at();
      if (x === null || assumeBusy || drawn === null) return Promise.resolve();
      if (row === 'home') homeCtl?.drop();
      const assume = undone(x), basis = basisAt(x.back.a);
      return applyChange({
        row, undo: true, head, tail, again: () => Promise.resolve(),
        mutate: () => { const a = s.assume, b = s.basis; s.assume = assume; s.basis = basis; itemDays.clear(); return () => { s.assume = a; s.basis = b; }; },
        ...(row === 'longest' ? { refuse: capRefused(assume.longestJobS) } : {}),
      });
    });
  };
  const loadPilotMax = (): void => {
    if (pilotMaxAsked || dead) return;
    pilotMaxAsked = true;
    void pilotsOf(c).then((m) => { pilotMax = m; if (!dead && drawn !== null && drawerOpen && !assumeBusy) drawAssume(drawn.base); }, () => undefined);
  };
  /** The setup line, the Prices row and, while it is open, the Assumptions drawer; the cap alerts sit under the row. */
  /** Closing the drawer by any road drops its picker entry, typed text and notice. */
  const closeDrawer = (): void => { drawerOpen = false; homeOpen = false; homeTyped = ''; homeHalf.clear(); homeCtl?.cancelEntry(); invTyped.clear(); if (homeCtl !== null) homeCtl.notice = ''; };
  const drawAssume = (base: FPlan): void => {
    assumeHost.setAttribute('data-w', widthOf(body.clientWidth));
    const cur = s.assume.longestJobS;
    const v2 = s.basis !== null;
    const homeNow = s.basis?.home ?? null;
    const kids: HTMLElement[] = [];
    kids.push(setupLine({
      pilots: pooled(c).map(pilotName), facilities: facilityPlaces(s).map((x) => x.name), side: sideOf(), hub, home: homeNow === null ? null : nameOf(homeNow),
      onChange: () => { c.go?.(2); },
    }));
    kids.push(pricesRow({
      side: sideOf(), hub, open: drawerOpen,
      onSide: (side) => { void switchSide(side); }, onHeld: (side) => { void switchSide(side); },
      onOpen: () => { if (drawerOpen) closeDrawer(); else { drawerOpen = true; loadPilotMax(); } if (drawn !== null) drawAssume(drawn.base); },
    }));
    if (base.overCap.length > 0) {
      // One run of the longest job: its seconds over its runs, not the whole job. An invention or copy job is never cut: it has its own sentence.
      const runOf = (js: readonly { seconds: number; runs: number }[]): number => js.reduce((m, j) => Math.max(m, Math.ceil(j.seconds / Math.max(1, j.runs))), 0);
      const cuttable = base.overCap.filter((j) => j.activity === 1 || j.activity === 11), uncut = base.overCap.filter((j) => j.activity !== 1 && j.activity !== 11);
      const parts = [...(cuttable.length > 0 ? [overCapText(cuttable.length, capName(cur), duration(runOf(cuttable)))] : []),
        ...(uncut.length > 0 ? [uncutText(uncut.length, capName(cur), duration(Math.max(...uncut.map((j) => j.seconds))))] : [])];
      const p = el('p', { cls: 'in-note', t: 'assume-overcap', text: parts.join(' ') });
      p.setAttribute('data-k', 'warn');
      kids.push(p);
    }
    // A stored cap the plan refuses (no change applied it) is shown the same way and blocks Next.
    const capShown = capErr !== '' ? capErr : base.capTotal !== null ? planJobsText(capName(cur), base.capTotal.jobs ?? undefined) : '';
    if (capShown !== '') { const e = el('p', { cls: 'in-err', t: 'assume-capjobs', text: capShown }); e.setAttribute('role', 'alert'); kids.push(e); }
    if (drawerOpen) {
      const cand = homeNow ?? lastHome ?? readDefaults(deps.store)?.market ?? null;
      const picker: HTMLElement[] = [];
      if (homeOpen && v2 && homeCtl !== null) {
        homeCtl.sync();
        if (homeCtl.label !== null) picker.push(homeCtl.label);
        const en = homeCtl.entryEl(); if (en !== null) picker.push(en);
        const bn = homeCtl.bannerEl(); if (bn !== null) picker.push(bn);
        // What the picker says about a pick (not saved, access declined, a number is needed), as the Build or buy picker shows it.
        if (homeCtl.notice !== '') { const note = el('p', { cls: 'in-note', text: homeCtl.notice }); note.setAttribute('role', 'status'); picker.push(note); }
      }
      const pilots: SlotPilotOpts[] = pooled(c).map((id) => ({ id, name: pilotName(id), max: pilotMax?.get(id)?.total ?? null }));
      const haulNow = JSON.stringify(s.basis?.haul ?? null);
      if (haulNow !== haulDrawn) { haulTyped.clear(); haulDrawn = haulNow; }
      const drawer = drawerView({
        haul: s.basis?.haul, haulTyped, onHaul: commitHaul,
        pilots, limits: s.assume.slotLimits ?? {}, slotTyped,
        onSlot: (id, kind, text, cell) => { commitSlot(id, kind, text, cell); },
        homeName: cand === null ? null : nameOf(cand), homeUsed: homeNow !== null,
        onHomeUse: (use) => {
          if (!use) { if (homeNow !== null) void applyHome(null, false, false); else notOwed('home'); return; }
          if (cand === null) { homeOpen = true; if (drawn !== null) drawAssume(drawn.base); return; }
          void applyHome(cand, false, false);
        },
        homeStructure: homeTyped !== '' ? homeTyped : homeNow?.kind === 'structure' ? homeNow.name : '', homeHalf,
        onHomeStructure: (text) => {
          if (text.trim() === '') { homeTyped = ''; homeOpen = false; homeCtl?.cancelEntry(); if (homeNow !== null) void applyHome(null, false, false); else { notOwed('home'); if (drawn !== null) drawAssume(drawn.base); } return; }
          // Typed text opens the picker with that text as its query, and stays in the field.
          homeTyped = text.trim();
          homeOpen = true;
          homeCtl?.suggest(homeTyped);
          if (drawn !== null) drawAssume(drawn.base);
        },
        ...(s.invents === true ? { inv: { levels: invNow(), typed: invTyped, fromDefaults: s.assume.invention === undefined || s.assume.invention.fromSkills, onCommit: (i: number, t: string, cell: HTMLInputElement) => commitInv(i, t, cell) } } : {}),
        homePicker: picker, formulas: base.formulas,
        fromDefaults: { haul: s.basis?.from.haul !== false, slots: s.assume.fromSlots, home: s.basis?.from.home !== false },
        onClose: () => { closeDrawer(); if (drawn !== null) drawAssume(drawn.base); },
        // A change being applied locks the rows (lockRows); a draft with no stored basis keeps hauling and Home off, slots and Invention skills on.
        disabled: false, noBasis: !v2,
      });
      const wrap = el('div');
      wrap.setAttribute('data-id', 'drawer');
      wrap.append(drawer);
      kids.push(wrap);
    }
    redrawDrawer(assumeHost, () => assumeHost.replaceChildren(...kids));
    // A draw while a change is applied (a Prices switch, a price arrival): the drawer is locked too; the end of the change enables it.
    if (assumeBusy) busyLocked.push(...lockRows());
  };
  const draw = (groups: Group[], base: FPlan, labels: Map<number, Label>): void => {
    // The whole step is drawn again, the lane too: an expander of it that has the focus gets it back.
    const laneFocus = heldExpander();
    // The view chips are replaced below: a focused one keeps the keyboard.
    const active = (document as { activeElement?: { getAttribute?(n: string): string | null } | null }).activeElement;
    const chipId = active?.getAttribute?.('data-t') === 'view-chip' ? active.getAttribute?.('data-id') ?? null : null;
    drawAssume(base);
    mRefills = []; groupReg = []; itemReg = new Map(); partialReg = new Map(); splitReg = new Map(); splitInputs = new Map(); itemCells.clear(); cellKeys.clear(); cellsOn.clear(); finReg.clear(); treeVis = []; io?.disconnect();
    const now = deps.clock.now();
    const ages = [...new Set(base.nodes.map((n) => n.typeId))].map((t) => deps.prices.cell?.(t)).filter((x) => x !== undefined)
      // A book past its age is still the one the plan uses.
      .map((x) => (x!.depth !== undefined ? now - Date.parse(x!.depth.fetchedAt) : ageMs(x!, now))).filter((x): x is number => x !== null);
    const age = el('p', { cls: 'in-age', t: 'price-age', text: 'Prices not read' });
    /** Draws the age line; once books in the total are old it says so and what reads them again. */
    let drawAge = (_t: number): void => undefined;
    if (ages.length > 0) {
      const at = now - Math.max(...ages);
      drawAge = (t) => {
        const old = oldBooks(c, base), is = old.hub !== undefined || old.home !== undefined;
        setText(age, `${hub} prices read ${agoText(t - at)}${is ? oldTail(old.hub !== undefined) : ''}`);
        setOld(age, is);
      };
      aging(age, now, drawAge);
    }
    // While some order books are still being read the age line gives way to "N of M read" with a bar; at N = M it comes back.
    const pg = progressOf(c, base);
    const reading = pg !== null && pg.n < pg.m;
    /** The figures are estimates: books of the hub or of Home are out (the plan does not wait for Home, and is made again when it lands), or a volume it hauls with is not read. */
    const estimates = reading || (s.homeRead !== null && homeSince(c, base).out) || volumesLate(c, base);
    const hubFailed = hubFailedIds(c, base);
    const pi = toggle(el('span', { cls: 'in-toggle', t: 'decision-toggle' }), ['PI bought', 'PI planned'], s.pi === 'planned' ? 1 : 0, (i) => {
      s.pi = i === 1 ? 'planned' : 'bought';
      c.changed();
      void load();
    });
    pi.setAttribute('data-id', 'pi');
    // My market is set here too, beside the price age (board irHead); the picker shares the store with Prices.
    market?.sync();
    const top = el('div', { cls: 'in-wchips' });
    top.append(...(market === null || market.label === null ? [] : [market.label]), ...(reading || hubFailed.length > 0 ? [] : [age]), pi, el('span', { cls: 'in-dim in-mono', text: counted(base.nodes.length, 'step') }));
    // The pick's notice (a station whose region could not be read, a pick not saved) is drawn as Prices and Materials draw it.
    const noticeEl = market === null || market.notice === '' ? [] : [el('p', { cls: 'in-note', text: market.notice })];
    for (const n of noticeEl) n.setAttribute('role', 'status');
    const mState = market === null ? [] : [...(market.entryEl() === null ? [] : [market.entryEl()!]), ...(market.bannerEl() === null ? [] : [market.bannerEl()!]), ...noticeEl];
    progressHost = el('div');
    progressHost.append(...progressArea(c, base), ...(planErr === '' ? [] : [msg('error', 'msg-error', planErrHead, planErr)]));

    // The plan is priced at the hub's sell; B and M are comparisons. M follows the draft's Home and never blocks the plan.
    const myM = draftHome();
    const structure = myM !== null && myM.kind === 'structure';
    const mkt: Exclude<MyMarket, { kind: 'structure' }> | null = myM === null || myM.kind === 'structure' ? null : myM;
    const hasMarket = myM !== null;
    const mkName = hasMarket ? myMarketName(homeStore, hubKey) : '';
    let anyReading = false;
    const heads = ['Group', 'Build cost', 'Buy S', 'Buy B', 'Buy M', 'From stock', 'Build time', 'Hint'];
    // Where an unpriced item was looked for, named as the Prices page names the hub, and why each book gave nothing: the hub's
    // reason from its entry (noEntryWhy), my market's from its own read. The Buy title names every book looked in, as the board draws it.
    const noPriceWhere = (): string => `No price at ${HUB_NAMES[hubKey]}`;
    const NO_PRICE_WHY = { no_sell_orders: 'no sell orders', stale: 'the price read is out of date', unread: 'the order book could not be read' } as const;
    // One book's state for a type: priced (it has an entry), or not with its reason; null reason when it is not known why (no cell at all).
    type Book = { name: string; priced: boolean; why: NoEntryWhy | null };
    const hubBook = (typeId: number): Book => {
      const x = deps.prices.cell?.(typeId);
      const why = x === undefined ? null : noEntryWhy(x, now);
      return { name: HUB_NAMES[hubKey], priced: x !== undefined && why === null, why };
    };
    // The line names only the books with no price, each with its own reason; one shared reason reads as the board draws it, after the
    // names.
    const noPriceText = (typeId: number): string => {
      const books = [hubBook(typeId)];
      const gone = books.filter((b) => !b.priced);
      const named = gone.length > 0 ? gone : books;
      const why0 = named[0]!.why;
      if (named.every((b) => b.why === why0)) return `No price at ${named.map((b) => b.name).join(' or ')}${why0 === null ? '' : `: ${NO_PRICE_WHY[why0]}`}, so it is built.`;
      return `No price at ${named.map((b) => `${b.name}${b.why === null ? '' : ` (${NO_PRICE_WHY[b.why]})`}`).join(' or ')}, so it is built.`;
    };
    // An item with no price draws as built. A Buy kept for it (a restored draft, a Buy taken before the price went) is dropped only
    // when the absence is certain: every book looked in was read and has no sell order. An unread or expired read may come back with a
    // price, so the Buy stays and the row draws Build with its reason meanwhile. No re-plan here: the cells drawn below read the pruned set; calling load() from inside load()'s draw would leave the step loading.
    const certain = (typeId: number): boolean => [hubBook(typeId)].every((b) => b.why === 'no_sell_orders');
    const lost = groups.flatMap((g) => g.keys).filter((k) => s.dec.has(k) && base.nodes.some((n) => n.key === k && n.buyCost === null && !covered(n) && certain(n.typeId)));
    if (lost.length > 0) {
      // A split of it has no price either.
      for (const k of lost) { s.dec.delete(k); decidedAlone(s.dec, k); s.buyQty.delete(k); }
      c.changed();
      // The base plan drawn here still holds the old decisions: the draw is made again once this one is on screen (no load() from inside the draw).
      baseStale = true;
    }
    // S (the engine's hub sell cost, the plan's price), B (the hub's best bid, the sell price where a type has no bid) and M (my market) of a set of lines.
    // `hub`: the quantity is priced by the hub sell walk whatever the Home basis (a row a built row of its group partly takes).
    type Line = { typeId: number; qty: number; sell: bigint | null; own?: bigint | null; hub?: true };
    const lineBid = (l: Line): { v: bigint | null; fallback: boolean } => {
      if (l.qty <= 0) return { v: 0n, fallback: false };
      if (!Number.isSafeInteger(l.qty)) return { v: null, fallback: false };
      const sf = shortfallOf({ typeId: l.typeId, qty: l.qty }, { hub: deps.prices.cell?.(l.typeId), market: undefined }, now);
      return { v: sf.buy, fallback: sf.buyFallback && sf.buy !== null };
    };
    // One item's own buy line, on its row and in the Tree: what its Buy buys, all the plan needs of it after the stock, at the engine's buy cost. Also when
    // built rows of its group are made from it: they need the units all the same, so a Buy of the item is never cheaper than this, and never 0 ISK.
    const itemLine = (n: FNode): Line => ({ typeId: n.typeId, qty: Math.max(0, n.demand - n.stock), sell: n.buyCost, own: n.buyCost });
    // An item's part of its group's buy figure: without what the built rows of the group take of it, which goes when those are bought too. Untouched, the
    // engine's buy cost stands; reduced, the hub's sell ladder prices the smaller quantity.
    const buyLine = (plan: FPlan, built: readonly FNode[], n: FNode): Line => {
      const need = Math.max(0, n.demand - n.stock);
      const qty = Math.max(0, n.demand - n.stock - takenBy(plan, built, n));
      if (qty === need) return { typeId: n.typeId, qty, sell: n.buyCost, own: n.buyCost };
      if (qty <= 0) return { typeId: n.typeId, qty, sell: 0n };
      const sell = Number.isSafeInteger(qty) ? shortfallOf({ typeId: n.typeId, qty }, { hub: deps.prices.cell?.(n.typeId), market: undefined }, now).sell : null;
      return { typeId: n.typeId, qty, sell, hub: true };
    };
    // A plain number cell: no S, B or M letter, the head names the column.
    const pxv = (t: string, text: string, title: string | null, state?: string): HTMLElement => {
      const x = el('span', { cls: 'in-mono in-num', t });
      setPx(x, text, title, state);
      return x;
    };
    // The same cell refilled in place: its node, and so the focus around it, stays.
    const setPx = (x: HTMLElement, text: string, title: string | null, state?: string): void => {
      if (state !== undefined) x.setAttribute('data-s', state); else x.removeAttribute('data-s');
      if (title !== null) x.setAttribute('title', title); else x.removeAttribute('title');
      x.replaceChildren(document.createTextNode(text));
    };
    const full = (name: string, v: bigint | null): string | null => (v === null ? null : `${name}: ${iskFull(v)} ISK`);
    // Where the bought quantity comes from: Home, the hub (plus the haul when hauling is on), or both with the units of each.
    // How many of the bought units my market fills, under a Home basis that splits them; null when there is no such split.
    const homeSplit = (lines: Line[]): { units: number; total: number } | null => {
      if (base.home === null || base.home.atHub) return null;
      const fill = base.home.fill;
      let total = 0, units = 0;
      for (const l of lines) {
        if (l.qty <= 0) continue;
        total += l.qty;
        // A line priced at the hub walk (partly taken by a built row) takes nothing from Home: its number is the hub's.
        if (l.hub !== true) units += Math.min(l.qty, Number(fill.get(l.typeId) ?? 0n));
      }
      return { units, total };
    };
    const sourceText = (lines: Line[]): string | null => {
      if (lines.every((l) => l.qty <= 0)) return null;
      const h0 = s.basis !== null ? HUB_LABEL[s.basis.hub] ?? hub : hub;
      const j = base.haul !== null ? `${h0} + haul` : h0;
      if (base.home === null) return j;
      const split = homeSplit(lines);
      if (split === null) return 'Home';
      const { units: home, total } = split;
      if (home === 0) return j;
      if (home >= total) return 'Home';
      // A no-break space joins each label to its number and fills the label's own spaces, so a narrow cell breaks the line only at the separator.
      return `Home\u00a0${grp(String(home))} · ${j.replace(/ /g, '\u00a0')}\u00a0${grp(String(total - home))}`;
    };
    // The plan's price basis. The engine's cost is at the hub's sell, or at the bid under side buy, or at Home when Home is set.
    // The basis of the plan on screen, not of the state: a switched side counts once the plan made with it is drawn.
    const drawnFrom = pricedFrom(base);
    const buySide = (drawnFrom?.side ?? s.basis?.side) === 'buy';
    const basisName = buySide ? `${hub} buy` : base.home !== null ? 'Home' : `${hub} sell`;
    // One basis for the hint, its note and the brackets: the engine's plan cost, which is what You pay follows. Its figure sits in the S cell (B under side buy).
    const basisCol = buySide ? 'Buy B' : 'Buy S';
    // A bracket cell: the market value of the stock a cell shows as 0 or "From stock", at the plan's basis. Stock itself counts 0 ISK in every cost.
    const mktSpan = (v: bigint | null): HTMLElement | null => (v === null ? null : el('span', { cls: 'in-mkt', t: 'stock-market', text: `(market ${iskShortH(v)})` }));
    type Brk = { s: bigint | null; b: bigint | null; m: bigint | null; plan: bigint | null };
    const brkOf = (ns: readonly FNode[], t: number): Brk => {
      // The stock the plan uses is at most the demand (as You pay counts it): the one list of pay.ts stockLines.
      const ok = stockLines(ns);
      const price = hubStockPrice((x) => deps.prices.cell?.(x), t);
      const sv = sumAll(ok.map((l) => price(l).sell)), bv = sumAll(ok.map((l) => price(l).buy));
      const mv = hasMarket ? sumAll(ok.map((l) => marketValue(l.typeId, l.qty, mkt, structure, t).v)) : null;
      return { s: sv, b: bv, m: mv, plan: buySide ? bv : sv };
    };
    const COVERED_TIME = 'Covered by stock: nothing to build';
    const rawSell = (l: Line): bigint | null => {
      if (l.qty <= 0) return 0n;
      if (!Number.isSafeInteger(l.qty)) return null;
      return shortfallOf({ typeId: l.typeId, qty: l.qty }, { hub: deps.prices.cell?.(l.typeId), market: undefined }, now).sell;
    };
    // The engine's plan cost of a set of lines: the one price basis of the hints (S, or B under side buy).
    const planOf = (lines: Line[]): bigint | null => (buySide ? sumAll(lines.map((l) => (l.own !== undefined ? l.own : lineBid(l).v))) : sumAll(lines.map((l) => l.sell)));
    type Buy = { cells: HTMLElement[]; plan: bigint | null; src: string | null };
    // S, B and M as three cells. `brk`, given for a fully covered row, adds the market value of its stock to each cell's 0.
    const buyCells = (lines: Line[], brkAt?: (t: number) => Brk): Buy => {
      const none = (t: string): HTMLElement => pxv(t, '—', null);
      const mNone = (): HTMLElement => pxv('cost-buy-m', '—', hasMarket ? null : 'No market is set');
      // No line to buy (every row of the group is below a bought node): nothing is bought here.
      if (lines.length === 0) return { cells: [none('cost-buy'), none('cost-buy-b'), mNone()], plan: null, src: null };
      // Under side buy the engine's cost is the plan's price at the bid: it goes in the B cell, and the S cell holds the raw hub sell walk, so no S or "Jita sell" cell holds a buy-priced number.
      const sv = sumAll(lines.map((l) => (buySide ? rawSell(l) : l.sell)));
      const bv = sumAll(lines.map((l) => (buySide && l.own !== undefined ? l.own : lineBid(l).v)));
      // The S title names where this row's units are bought, as its "Bought at" line does: Home, the hub, or both. Under side buy S holds the raw hub sell walk.
      const src = sourceText(lines);
      const sName = buySide || src === null || base.home === null ? `${hub} sell` : src === 'Home' ? 'Home sell' : src.startsWith('Home ') ? `Home + ${hub} sell` : `${hub} sell`;
      const cs = [pxv('cost-buy', iskShortH(sv), full(sName, sv)), pxv('cost-buy-b', iskShortH(bv), full(`${hub} buy`, bv))];
      if (hasMarket) {
        const mx = pxv('cost-buy-m', '', null);
        const fillM = (t: number): boolean => {
          const ms = lines.filter((l) => l.qty > 0).map((l) => marketValue(l.typeId, l.qty, mkt, structure, t));
          if (ms.some((x) => x.s === 'off')) { setPx(mx, '—', `No prices from ${mkName}`, 'off'); return false; }
          if (ms.some((x) => x.s === 'read')) { setPx(mx, '…', `Reading ${mkName}`, 'estimate'); return true; }
          const mv = ms.reduce<bigint>((a, x) => a + (x.v ?? 0n), 0n);
          setPx(mx, iskShortH(mv), full(mkName, mv));
          // The refill drops the bracket with the text: it follows the same read.
          const bm = brkAt === undefined ? null : mktSpan(brkAt(t).m);
          if (bm !== null) mx.append(bm);
          return false;
        };
        if (fillM(now)) anyReading = true;
        mRefills.push(() => fillM(deps.clock.now()));
        cs.push(mx);
      } else cs.push(mNone());
      if (brkAt !== undefined) { const brk = brkAt(now); [brk.s, brk.b].forEach((v, i) => { const m = mktSpan(v); if (m !== null) cs[i]!.append(m); }); }
      return { cells: cs, plan: buySide ? bv : sv, src };
    };
    // The best-price colours. `onPlanBasis` says whether the two figures of a row may be compared, `bestOf` (close.ts) which one wins.
    const hubLabel = s.basis !== null ? HUB_LABEL[s.basis.hub] ?? hub : hub;
    const qtyOf = (plan: FPlan): Map<number, number> => new Map(plan.buy.map((b) => [b.typeId, b.quantity]));
    const nodeByKey = new Map(base.nodes.map((n) => [n.key, n]));
    const whole = allBuild.get(base);
    const wholeByKey = new Map((whole?.nodes ?? []).map((n) => [n.key, n]));
    const baseBuy = qtyOf(base), wholeBuy = whole === undefined ? null : qtyOf(whole);
    // What is bought is what the drawn plan buys: the figures are its own, also after the player chose again.
    const drawnBuy = drawnDec.get(base) ?? s.dec;
    /**
     * The one rule of the best-price marks, for every row type: a mark compares two figures of the drawn plan, both on its price basis. False when
     * either side is not (a line priced at the present hub walk, an estimate, a price still being read, a book too old or too short for the units, a
     * missing bid, a Build cost without its invention, a Home market, item volume or job fees that were not read) or when nothing says what a side is made of. A missing mark is fine, a false one is not.
     * `keys` are the nodes the Build figure is of, `lines` what the Buy figure is of.
     */
    const onPlanBasis = (keys: readonly string[], lines: readonly Line[]): boolean => {
      if (drawnFrom === undefined) return false;
      const homeUnits = (plan: FPlan, typeId: number, qty: number): number => Math.min(qty, plan.home === null || plan.home.atHub ? 0 : Number(plan.home.fill.get(typeId) ?? 0n));
      // The price the plan read for `hubQty` units at the hub, at the clock of the plan. It may have landed, moved or run out since: the figure is still the same.
      const sure = (typeId: number, hubQty: number): boolean => {
        if (!drawnFrom.complete.has(typeId)) return false;
        const cell = drawnFrom.cells.get(typeId);
        const d = cell?.depth !== undefined && drawnFrom.now < freshUntil(cell.depth) ? cell.depth : undefined;
        // Without a book the plan could use, a read still out would move the figure; with one, the read out (its estimate) was not in it.
        if (d === undefined && cell !== undefined && (cell.pending || cell.state === 'queued')) return false;
        if (hubQty <= 0) return true;
        if (d === undefined) return false;
        return buySide ? d.buyLadder?.[0] !== undefined : d.ladder.reduce((a, l) => a + l.qty, 0n) >= BigInt(hubQty);
      };
      const seen = new Map<FPlan, Set<string>>([[base, new Set()]]);
      // The Build side of a node: every material the plan buys for it, through the parts it builds on the way.
      const buildSure = (plan: FPlan, buys: ReadonlyMap<number, number>, key: string): boolean => {
        const been = seen.get(plan) ?? new Set<string>();
        seen.set(plan, been);
        if (been.has(key)) return true;
        been.add(key);
        if (plan.noInvention?.has(key) === true) return false;
        for (const t of plan.takes.get(key)?.keys() ?? []) {
          // Also of an input the plan takes from stock or builds: the job that uses it has fees, read or not.
          if (!drawnFrom.complete.has(t)) return false;
          const q = buys.get(t);
          if (q !== undefined && !sure(t, q - homeUnits(plan, t, q))) return false;
          for (const child of nodesOf(plan, t)) {
            if (child.activity === 0 || ghostOf(plan, child.key)) continue;
            // The all-build plan builds a part the player buys; the Build cost above it counts that part at its buy price.
            const bought = plan !== base && drawnBuy.has(child.key) && !base.unpriced.includes(child.key);
            if (!(bought ? sure(t, Math.max(0, child.demand - child.stock)) : buildSure(plan, buys, child.key))) return false;
          }
        }
        // An item's Build cost counts the invention of its blueprint, and that one the copies it uses up; neither is an input of the job.
        const by = (plan === base ? nodeByKey : wholeByKey).get(key)?.activity === 8 ? 5 : 8;
        return [...(plan.blueprints?.get(key) ?? [])].every((bp) => nodesOf(plan, bp).every((n) => n.activity !== by || ghostOf(plan, n.key) || buildSure(plan, buys, n.key)));
      };
      // The engine keeps the Build cost of a bought node, but the decided plan has no inputs for it: such a node is walked in the all-build plan.
      return lines.every((l) => l.qty <= 0 || (l.hub !== true && sure(l.typeId, l.qty - homeUnits(base, l.typeId, l.qty))))
        && keys.every((key) => (base.noInvention?.has(key) === true ? false
          : nodeByKey.get(key)?.activity !== 0 ? buildSure(base, baseBuy, key)
            : whole !== undefined && wholeBuy !== null && (whole.takes.get(key)?.size ?? 0) > 0 && buildSure(whole, wholeBuy, key)));
    };
    const GLYPH: Record<BestMark, string> = { best: '✓', part: '◐', tie: '=' };
    /** Marks a cost cell; the answer takes the mark off again. */
    const markCell = (cell: HTMLElement, kind: BestMark, title: string): (() => void) => {
      cell.className = `${cell.className} in-${kind}`;
      const glyph = el('span', { t: 'best-mark', text: GLYPH[kind] });
      glyph.setAttribute('aria-hidden', 'true');
      cell.insertBefore(glyph, cell.firstChild);
      // The cell's own hover (the Jobs and Materials split, the price source) stays under the verdict.
      const own = cell.getAttribute('title');
      cell.setAttribute('title', own === null || own === '' ? title : `${title}\n${own}`);
      return () => {
        cell.className = cell.className.split(' ').filter((x) => x !== `in-${kind}`).join(' ');
        glyph.remove();
        if (own === null) cell.removeAttribute('title'); else cell.setAttribute('title', own);
      };
    };
    type MarkIn = {
      build: HTMLElement; buy: HTMLElement; buyShown: boolean;
      blank: boolean; fully: boolean; blocked: boolean;
      /** The nodes the Build figure is of, and the lines the Buy figure is of (`onPlanBasis`). */
      keys: readonly string[]; lines: Line[]; src: string | null;
      /** The figures the cells show: a mark is only for the two that were compared. */
      shown: { b: bigint | null; y: bigint | null };
      /** The two compared figures, and what the player chose (null: no single choice). */
      b: bigint | null; y: bigint | null; chose: 'build' | 'buy' | null;
    };
    /** The marks of a row: the answer sets them for a hint and the saving it names, in place of those set before. */
    const bestMarks = (i: MarkIn): Marker => {
      const home = homeSplit(i.lines);
      const onBasis = i.shown.b === i.b && i.shown.y === i.y && onPlanBasis(i.keys, i.lines);
      let undo: Array<() => void> = [];
      return (hint, saving) => {
        for (const f of undo) f();
        undo = [];
        const best = bestOf({ hint, blank: i.blank, fully: i.fully, blocked: i.blocked, onBasis, home, buyShown: i.buyShown });
        const more = saving === null ? '' : iskShortH(saving.isk < 0n ? -saving.isk : saving.isk);
        // The Build cost cell does not hold the formulas: the verdict names them.
        const f = saving?.formula ?? null;
        const needs = f === null ? '' : `. Building also needs ${f.n === 1 ? 'a reaction formula' : `${f.n} reaction formulas`} (${iskShortH(f.cost)})`;
        if (best.build !== null) {
          const t = best.build === 'tie' ? 'Same cost to build and to buy' : 'Best price: build';
          undo.push(markCell(i.build, best.build, best.build === 'best' && i.chose === 'buy' ? `${t}. You chose Buy: it costs ${more} more${needs}` : `${t}${needs}`));
        }
        if (best.buy !== null) {
          // A home market at the hub has a haul of zero: nothing is hauled, and the legend names none.
          const haul = base.haul !== null && base.home?.atHub !== true ? ' + haul' : '';
          const t = best.buy === 'tie' ? 'Same cost to build and to buy'
            : best.buy === 'part' ? `Best price: buy; the home market has ${grp(String(home!.units))} of ${grp(String(home!.total))} at a good price, the rest from ${hubLabel}${haul}`
              // A home market at the hub has no split; under the buy side its figure is the hub's bid, which the last branch names.
              : i.src === 'Home' && !(buySide && home === null) ? 'Best price: buy at the home market'
                : buySide ? `Best price: buy at ${hubLabel} buy${haul}` : `Best price: buy at ${hubLabel} sell${haul}`;
          undo.push(markCell(i.buy, best.buy, best.buy !== 'tie' && i.chose === 'build' ? `${t}. You chose Build: it costs ${more} more${needs}` : `${t}${needs}`));
        }
      };
    };
    const isBlocked = (n: FNode): boolean => underBlocked.has(n.typeId) || (base.blocked ?? []).some((x) => x.node === n.key || x.typeId === n.typeId);
    const chosen = (n: FNode): 'build' | 'buy' | null => (s.dec.has(n.key) ? 'buy' : splitOf(n.key) > 0 ? null : 'build');
    const feeOf = (js: readonly FJob[]): bigint | null => (js.some((j) => j.fee !== undefined) ? js.reduce<bigint>((a, j) => a + (j.fee?.total ?? 0n), 0n) : null);
    // The Build cost cell: the sum of job fees and materials (stock counts 0). The hover splits it; a covered or part covered row adds the stock it used.
    const buildCostCell = (v: bigint | null, js: readonly FJob[], brk: Brk | null, fully = false): HTMLElement => {
      const cell = el('span', { cls: 'in-mono in-num', t: 'cost-build', text: iskShortH(v) });
      // A fully covered row shows 0: the market value of its stock sits in brackets in the cell.
      const bm = fully && v !== null && brk !== null ? mktSpan(brk.plan) : null;
      if (bm !== null) cell.append(bm);
      const jobs = feeOf(js);
      const stockPart = brk === null || brk.plan === null ? '' : ` · Stock used 0 ISK (market ${iskShortH(brk.plan)})`;
      if (v === null) return cell;
      if (jobs === null && stockPart === '') return iskCell(cell, v);
      // A plan refused for its size has no jobs, so its fees are not known: the whole cost, not split.
      if (base.tooMany !== undefined) { cell.setAttribute('title', `${iskFull(v)} ISK${stockPart}`); return cell; }
      const j = jobs ?? 0n;
      cell.setAttribute('title', `Jobs ${iskFull(j)} ISK · Materials ${iskFull(v > j ? v - j : 0n)} ISK${stockPart}`);
      return cell;
    };
    const stockCell = (cover: string, have: number, need: number, brk: Brk | null): HTMLElement => {
      const x = el('span', { cls: 'in-mono in-num', t: 'stock-cover', text: cover === 'none' ? '—' : cover === 'full' ? 'From stock' : `${nf(have)} of ${nf(need)}` });
      x.setAttribute('data-s', cover);
      const m = brk === null || cover === 'none' ? null : mktSpan(brk.plan);
      if (m !== null) x.append(m);
      return x;
    };
    /** Rows of a refused plan made without invention: their build cost is not the real one, so nothing is compared with it. */
    const lacksInvention = (n: FNode): boolean => base.noInvention?.has(n.key) === true;
    /**
     * The hint of a row. Its saving is what the whole project's cost moves by when the row changes sides, from the two plans of its finish effect: the
     * row's own Build and Buy cost cannot say it, as the engine shares the cost of a common input by the unit and real jobs run whole runs. Until
     * both plans are in, the row claims nothing. `y` (the Buy cost) only sizes the saving (a close call is under 5 %). A plan refused for its size has
     * no such plans: its hint compares the two figures of the row. `marks` and `onHint` follow the hint.
     */
    const hintCell = (b: bigint | null, y: bigint | null, o: { fully?: boolean; blank?: boolean; marks?: Marker | null; onHint?: (at: { buildCost: bigint; buyCost: bigint } | null) => void }): { cell: HTMLElement } & FlipCell => {
      const cell = el('span', { cls: 'in-bbhint', t: 'build-hint' });
      const fin = el('span', { cls: 'in-bbfin', t: 'finish-effect' });
      cell.append(fin);
      let words: Text | null = null;
      const say = (k: BuildHint['k'], text: string): void => {
        cell.setAttribute('data-k', k);
        words?.remove();
        words = text === '' ? null : document.createTextNode(text);
        if (words !== null) cell.insertBefore(words, fin);
      };
      let parted = false;
      const partOf = (enter: () => void, leave: () => void) => (on: boolean): void => {
        if (on === parted) return;
        parted = on;
        if (on) { enter(); say('none', PART_BOUGHT); } else leave();
      };
      const none = (text: string) => { say('none', text); return { cell, fin, show: () => null, part: partOf(() => undefined, () => say('none', text)) }; };
      if (o.blank === true) return none('');
      if (o.fully === true) return none('Covered by stock');
      if (b === null || y === null) return none(buildHint(b, y).text);
      let now: Saving | null | undefined, pick: 'build' | 'buy' | null = null;
      const paint = (saving: Saving | null | undefined): void => {
        const at = saving ? { buildCost: y - saving.isk, buyCost: y } : null;
        const h: BuildHint = at !== null ? buildHint(at.buildCost, at.buyCost, saving?.formula) : { k: 'none', text: saving === null ? 'No total to compare' : '', pick: null, tie: false };
        say(h.k, h.text);
        pick = h.pick;
        o.marks?.(h, saving ?? null);
        o.onHint?.(at);
      };
      const fixed = base.tooMany === undefined ? undefined : { isk: y - b, formula: null };
      paint(fixed);
      return { cell, fin, show: (saving) => {
        if (fixed === undefined && saving !== now) { now = saving; paint(saving); }
        return pick;
      },
      // The marks follow the saving; those of a plan too large to compare come from the two figures of the row, and stay.
      part: partOf(() => { if (fixed === undefined) { now = undefined; paint(now); } }, () => paint(fixed)) };
    };
    const notNeeded = (names: string[]): HTMLElement[] => {
      if (names.length === 0) return [];
      const b = el('button', { cls: 'in-link', t: 'not-needed', text: `Covered by stock, not needed: ${counted(names.length, 'item')}` });
      b.setAttribute('type', 'button');
      b.setAttribute('aria-expanded', notNeededOpen ? 'true' : 'false');
      b.addEventListener('click', () => { notNeededOpen = !notNeededOpen; draw(groups, base, labels); });
      const host = el('div');
      host.append(b);
      if (notNeededOpen) host.append(el('p', { cls: 'in-note', t: 'not-needed-list', text: names.join(', ') }));
      return [host];
    };
    let itemNo = 0;
    const idleIds = new Set<number>();
    // A node the engine could not plan is named on its group's row, and the inputs under it that nobody needs (the engine lists them with demand 0)
    // are counted there, not in the stock fold. The plan has no edges: the subtree comes from the recipe inputs (base.under), not from the node order.
    const neededTypes = new Set(base.nodes.filter((n) => n.demand > 0).map((n) => n.typeId));
    const { groups: blockedGroups, underBlocked } = blockedView(groups, base);
    // The blocked note of a group: what the stage row draws, and what the Tree and Raw views show above their lists.
    const blockedBlk = (blockedRow: BlockedGroup, stage: Group['stage']): HTMLElement => {
      const blk = el('span', { cls: 'in-blk', t: 'blocked-note' });
      blk.append(el('span', { text: `Blocked: ${blockedRow.text}` }));
      if (blockedRow.placement) {
        const edit = el('button', { cls: 'in-link', t: 'edit-places', text: 'Edit places' });
        edit.setAttribute('type', 'button');
        edit.addEventListener('click', () => c.go?.(2));
        blk.append(edit);
      }
      const gone = [...blockedRow.idle].filter((t) => !neededTypes.has(t)).length;
      if (gone > 0) blk.append(el('span', { cls: 'in-dim', t: 'not-planned', text: `${counted(gone, 'input')} ${gone === 1 ? 'is' : 'are'} not planned while ${blockedRow.collapsed ? '' : 'part of '}${STAGE_NAME[stage]} is blocked` }));
      return blk;
    };
    const blockedAbove: HTMLElement[] = [...blockedGroups].map(([id, e]) => {
      const g = groups.find((x) => x.id === id)!;
      const h = el('div', { cls: 'in-wchips' });
      h.append(el('span', { cls: 'in-name', text: g.label }), blockedBlk(e, g.stage));
      return h;
    });
    // Raw and the Tree draw no table: nothing below registers a row, an observer or a refill for it.
    const flat = view !== 'stage';
    const rows = flat ? [] : groups.flatMap((g, i) => {
      const nodes = g.keys.map((k) => base.nodes.find((n) => n.key === k)).filter((n) => n !== undefined);
      const blockedRow = blockedGroups.get(g.id);
      if (blockedRow !== undefined && blockedRow.collapsed) {
        // Demand-0 nodes of the group that are not under the blocked node are idle like any other.
        for (const n of nodes) if (n.demand <= 0 && !blockedRow.under.has(n.typeId)) idleIds.add(n.typeId);
        const r = el('div', { cls: 'in-cols in-w13 in-row', t: 'decision-row' });
        r.setAttribute('data-id', `d${i}`);
        const blk = blockedBlk(blockedRow, g.stage);
        const nameCell = el('span', { cls: 'in-wchips' });
        nameCell.append(el('span', { cls: 'in-name', text: g.label }));
        r.append(lab('Group', nameCell), blk);
        return [r];
      }
      // An item nobody needs folds into the one row below the table; a group of such items has nothing to decide. Display only: the decisions are untouched.
      for (const n of nodes) if (n.demand <= 0) idleIds.add(n.typeId);
      if (nodes.every((n) => n.demand <= 0)) return [];
      const first = el('span', { cls: 'in-wchips' });
      const keys = buyKeys(g, base);
      // A row below a bought node feeds no group figure: the stock cover counts the rows the plan builds or buys.
      const real = nodes.filter((n) => !ghostOf(base, n.key));
      const need = real.reduce((a, n) => a + n.demand, 0);
      const have = real.reduce((a, n) => a + n.stock, 0);
      const cover = have <= 0 || need <= 0 ? 'none' : have >= need ? 'full' : 'part';
      const isOpen = open.has(g.id);
      const xp = el('button', { cls: 'in-btn in-xp', t: 'group-expand', text: isOpen ? '▾' : '▸' });
      xp.setAttribute('type', 'button');
      xp.setAttribute('data-id', g.id);
      xp.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      xp.setAttribute('aria-label', `${isOpen ? 'Hide' : 'Show'} items of ${groupWords(g)}`);
      xp.addEventListener('click', () => { if (open.has(g.id)) open.delete(g.id); else open.add(g.id); draw(groups, base, labels); });
      first.append(xp, el('span', { cls: 'in-name', text: g.label }));
      if (keys.length > 0 && cover !== 'full') {
        // The toggle's state counts the items the table shows; a Buy kept on an item nobody needs (hidden) must not read as a mix. Clicks still set every key.
        const shown = keys.filter((k) => nodes.some((n) => n.key === k && n.demand > 0));
        const st = groupState(s.dec, shown.length > 0 ? shown : keys);
        const tg = toggle(el('span', { cls: 'in-toggle', t: 'decision-toggle' }), ['Build', 'Buy'], st === 'buy' ? 1 : 0, (n) => {
          if (n === 1) { buyGroup(s.dec, g.id, keys); for (const k of keys) pendingBad.delete(k); }
          else for (const k of buildsOf(s.dec, g.id, keys)) { s.dec.delete(k); decidedAlone(s.dec, k); }
          flipped = `group|${g.id}`;
          decided();
        });
        tg.setAttribute('data-id', g.id);
        if (st === 'mixed') tg.setAttribute('data-state', 'mixed');
        groupReg.push({ id: g.id, host: tg, keys: shown.length > 0 ? shown : keys });
        first.append(tg);
      }
      const built = nodes.filter((n) => !ghostOf(base, n.key) && n.activity !== 0);
      // A row below a bought node is not bought: it stays out of the group's buy figures and its no-buy-orders count.
      const lines: Line[] = nodes.filter((n) => !ghostOf(base, n.key)).map((n) => buyLine(base, built, n));
      const groupJobs = base.jobs.filter((j) => g.typeIds.includes(j.typeId));
      const brkG = cover === 'none' ? null : brkOf(real, now);
      const gBuy = buyCells(lines, cover === 'full' ? (t) => brkOf(real, t) : undefined);
      // A floor: the depth read ended on the estimate. A failed read has its own chip. A type whose read still runs shows the estimate chip instead.
      if (lines.some((l) => { const x = deps.prices.cell?.(l.typeId); return x !== undefined && (x.state === 'estimate' && !x.pending); })) first.append(chip('depth-fallback', 'warn', 'top of book'));
      const noBid = new Set(lines.filter((l) => lineBid(l).fallback).map((l) => l.typeId)).size;
      const gSpan = spanOf(groupJobs);
      const dayCell = el('span', { cls: 'in-mono in-num', t: 'days-added', text: gSpan === null ? '—' : dayText(gSpan.sec) });
      if (gSpan !== null) dayCell.setAttribute('title', `First job start to last job end of the stage: ${dayText(gSpan.sec)}, on the slots you have`);
      else if (cover === 'full') dayCell.setAttribute('title', COVERED_TIME);
      // Stock comes before this step, so each group shows how much of its need the stock covers; a group fully covered has nothing to decide.
      const stock = stockCell(cover, have, need, brkG);
      const gv = built.length === 0 ? null : groupBuild(base, built);
      // The hint compares what building the group would cost with the buy price, also when the group is bought now.
      // One node with no build cost leaves the group without a Build total: nothing is compared then, for a part of the group would read as the whole.
      // No unit left to buy (the parent rows take it all) is no hint. A node whose build cost lacks its invention is left out of both sides: it reads
      // too cheap to build. A group of only such nodes has no hint.
      const unpriced = real.some((n) => n.buildCost === null);
      const fair = (n: FNode): boolean => !unpriced && !lacksInvention(n);
      const priced = real.filter(fair);
      const pricedLines = lines.filter((_, i) => fair(real[i]!));
      const gUnfair = priced.length === 0 && real.some(lacksInvention);
      const gNoBuy = lines.every((l) => l.qty <= 0);
      if (gBuy.src !== null) first.append(el('span', { cls: 'ind-src', t: 'buy-source', text: gBuy.src }));
      const gBuildCell = buildCostCell(gv, groupJobs, cover === 'none' ? null : brkG, cover === 'full');
      const gb = priced.length > 0 ? groupBuild(base, priced) : null;
      const gy = priced.length > 0 ? planOf(pricedLines) : null;
      const shownKeys = keys.filter((k) => nodes.some((n) => n.key === k && n.demand > 0));
      const gChose = cover === 'full' || shownKeys.length === 0 ? null : shownKeys.every((k) => s.dec.has(k)) ? 'buy' : shownKeys.some((k) => s.dec.has(k) || splitOf(k) > 0) ? null : 'build';
      const gMarks = bestMarks({
        build: gBuildCell, buy: gBuy.cells[buySide ? 1 : 0]!, buyShown: true,
        blank: gNoBuy, fully: cover === 'full', blocked: real.some(isBlocked),
        keys: built.map((n) => n.key), lines, src: gBuy.src, shown: { b: gv, y: gBuy.plan },
        b: gb, y: gy, chose: gChose,
      });
      const gHint = hintCell(gb, gy, { fully: cover === 'full', blank: (gNoBuy || gUnfair) && cover !== 'full', marks: gMarks });
      finReg.set(g.id, gHint);
      cellKeys.set(gHint.fin, `group|${g.id}`);
      io?.observe(gHint.fin);
      const out: HTMLElement[] = [row('in-w13', 'decision-row', `d${i}`, heads, [first, gBuildCell, gBuy.cells[0]!, gBuy.cells[1]!, gBuy.cells[2]!, stock, dayCell, gHint.cell])];
      stackLabel(stock, 'From stock');
      stackLabel(gHint.cell, 'Hint');
      if (noBid > 0) {
        const nb = el('p', { cls: 'in-note in-subline', t: 'basis-fallback', text: `${hub} buy: ${counted(noBid, 'type')} here ${noBid === 1 ? 'has' : 'have'} no buy orders; B prices ${noBid === 1 ? 'it' : 'them'} at sell.` });
        nb.setAttribute('data-k', 'warn');
        out.push(nb);
      }
      if (!isOpen) return out;
      // The items of an open group, each with its own Build or Buy. Days added belongs to the group, so an item row leaves that cell empty.
      for (const n of nodes) {
        if (n.demand <= 0) continue;
        const nCover = n.stock <= 0 || n.demand <= 0 ? 'none' : n.stock >= n.demand ? 'full' : 'part';
        const id = `i${itemNo++}`;
        const cell = el('span', { cls: 'in-wchips' });
        cell.append(itemCell(c.icons, { typeId: n.typeId, name: labels.get(n.typeId)?.name ?? `Type ${n.typeId}` }));
        if (ghostOf(base, n.key)) {
          // Below a bought node: the plan does not build it and there is nothing to decide here until the node above is built again; it says nothing of its stock either.
        } else if (nCover === 'full') cell.append(chip('from-stock-chip', 'manual', 'From stock'));
        else if (n.buyCost !== null) {
          const itg = toggle(el('span', { cls: 'in-toggle', t: 'decision-toggle' }), ['Build', 'Buy'], s.dec.has(n.key) ? 1 : 0, (v) => setItemDecision(n.key, v === 1));
          itg.setAttribute('data-id', id);
          itemReg.set(n.key, [itg]);
          cell.append(itg);
        } else {
          // No price at my market or the hub. The row keeps its place and shows it is built; Buy cannot be chosen, and the line below says why.
          const ntg = toggle(el('span', { cls: 'in-toggle', t: 'decision-toggle' }), ['Build', 'Buy'], 0, () => undefined);
          ntg.setAttribute('data-id', id);
          const buyBtn = ntg.childNodes[1] as HTMLElement;
          buyBtn.setAttribute('disabled', '');
          buyBtn.setAttribute('title', noPriceWhere());
          cell.append(ntg);
        }
        const brkN = nCover === 'none' ? null : brkOf([n], now);
        const nStock = stockCell(nCover, n.stock, n.demand, brkN);
        const nLine: Line = itemLine(n);
        const nBuy = buyCells(ghostOf(base, n.key) ? [] : [nLine], nCover === 'full' ? (t) => brkOf([n], t) : undefined);
        // The shortfall chip: what my market cannot fill is priced from the hub; its line sits under the row.
        let shortLine: HTMLElement | null = null, shortChip: HTMLElement | null = null;
        const buildShort = (t: number): void => {
          shortLine = null; shortChip = null;
          if (mkt === null || nLine.qty <= 0 || !Number.isSafeInteger(nLine.qty)) return;
          const mc = marketCellOf(c, mkt, n.typeId);
          if (!marketReady(mc, t)) return;
          const sf = shortfallOf({ typeId: n.typeId, qty: nLine.qty }, { hub: deps.prices.cell?.(n.typeId), market: mc }, t);
          if (sf.short <= 0n) return;
          const sh = Number(sf.short);
          shortChip = chip('shortfall', 'warn', `${nf(sh)} short`);
          shortChip.setAttribute('data-qty', String(sh));
          shortLine = el('p', { cls: 'in-note in-subline', t: 'shortfall-line' });
          shortLine.append(document.createTextNode(`${nf(sh)} of ${nf(nLine.qty)} not on the ${mkName} market: from ${hub} at sell `), el('span', { cls: 'in-mono', t: 'shortfall-sell', text: iskFull(sf.sell) }),
            document.createTextNode(' · at buy '), el('span', { cls: 'in-mono', t: 'shortfall-buy', text: iskFull(sf.buy) }));
          // The hub has no price, so the engine prices the rest at the last order of this market's ladder: a floor, said on the line.
          if (sf.sell === null && (mc?.depth?.ladder.length ?? 0) > 0) shortLine.append(document.createTextNode(`. The rest is priced at the last ${mkName} order, so the cost is a floor.`));
        };
        // A node below a bought node is not bought or built: no buy figures, no shortfall, nothing to split or compare.
        const under = ghostOf(base, n.key);
        if (!under) buildShort(now);
        if (shortChip !== null) cell.append(shortChip);
        const nJobs = base.jobs.filter((j) => j.node === n.key);
        const nSpan = spanOf(nJobs);
        const dcell = el('span', { cls: 'in-mono in-num', t: 'days-added', text: nSpan === null || under ? '—' : dayText(nSpan.sec) });
        if (nSpan !== null && !under) dcell.setAttribute('title', `${nJobs.length} ${nJobs.length === 1 ? 'job' : 'jobs'}, ${dayText(nSpan.work)} of work`);
        else if (nCover === 'full' && !under) dcell.setAttribute('title', COVERED_TIME);
        // Both costs cover the net need (demand less stock), each unit at what it costs in this plan. They size the hint; the saving it names is the project's.
        const nBv = under ? null : nCover === 'full' ? 0n : n.buildCost;
        const nBuildCell = buildCostCell(under ? null : n.buildCost, nJobs, nCover === 'none' || under ? null : brkN, nCover === 'full');
        const uninvented = lacksInvention(n);
        const nMarks = under ? null : bestMarks({
          build: nBuildCell, buy: nBuy.cells[buySide ? 1 : 0]!, buyShown: true,
          blank: nLine.qty <= 0, fully: nCover === 'full', blocked: isBlocked(n),
          keys: [n.key], lines: [nLine], src: nBuy.src, shown: { b: n.buildCost, y: nBuy.plan },
          b: nBv, y: nBuy.plan, chose: chosen(n),
        });
        const splitHost = !under && nCover !== 'full' && n.buyCost !== null && n.demand > n.stock ? splitControl(n, labels.get(n.typeId)?.name ?? `Type ${n.typeId}`, cell) : null;
        // The note of a close call follows the hint, under the split.
        let closing: HTMLElement | null = null;
        const nHint = hintCell(nBv, under ? null : nBuy.plan, {
          fully: nCover === 'full' && !under, blank: under || (nCover !== 'full' && (nLine.qty <= 0 || lacksInvention(n))), marks: nMarks,
          onHint: (at) => {
            closing?.remove();
            closing = at === null ? null : closeNote(at, s.dec.has(n.key));
            if (closing !== null) splitHost?.parentNode?.insertBefore(closing, splitHost.nextSibling);
          },
        });
        cellKeys.set(nHint.fin, n.key);
        itemCells.set(n.key, [nHint]);
        // The first ones too: any row on the screen goes ahead of the others.
        io?.observe(nHint.fin);
        const r = row(under ? 'in-w13 in-itemrow in-dim' : 'in-w13 in-itemrow', 'decision-item', id, heads, [cell, nBuildCell, under ? pxv('cost-buy', '—', null) : nBuy.cells[0]!, nBuy.cells[1]!, nBuy.cells[2]!, nStock, dcell, nHint.cell]);
        stackLabel(nStock, 'From stock');
        stackLabel(nHint.cell, 'Hint');
        r.setAttribute('data-key', n.key);
        r.setAttribute('aria-selected', laneSel === n.key ? 'true' : 'false');
        r.addEventListener('click', (e) => { if (!insideControl(e.target as Node | null, r)) selectRow(n.key); });
        out.push(r);
        if (shortLine !== null) out.push(shortLine);
        // Where the bought units come from, a quiet line under the row, only on a row that is bought (a Buy, or a split that buys part): a row set to Build buys nothing.
        if (nBuy.src !== null && !under && (s.dec.has(n.key) || splitOf(n.key) > 0)) out.push(el('p', { cls: 'in-note in-subline', t: 'buy-source', text: `Bought at: ${nBuy.src}` }));
        // A market price event: the chip and its line follow in place (the row stays, so does the focus around it).
        if (mkt !== null) mRefills.push(() => {
          (shortChip as HTMLElement | null)?.remove(); (shortLine as HTMLElement | null)?.remove();
          buildShort(deps.clock.now());
          if (shortChip !== null) cell.append(shortChip);
          if (shortLine !== null && r.parentNode !== null) r.parentNode.insertBefore(shortLine, r.nextSibling);
          return false;
        });
        if (splitHost !== null) out.push(splitHost);
        if (closing !== null) out.push(closing as HTMLElement);
        if (!under && nCover !== 'full' && n.buyCost === null) out.push(el('p', { cls: 'in-note in-subline', t: 'noprice-line', text: noPriceText(n.typeId) }));
        if (!under && nCover !== 'full' && uninvented) out.push(el('p', { cls: 'in-note in-subline', t: 'noprice-line', text: NO_INVENTION }));
        if (nCover === 'part' && !under) {
          const pl = el('p', { cls: 'in-note in-subline', t: 'partial-line', text: partialText(n.key, n) });
          partialReg.set(n.key, { k: n.key, el: pl, n });
          out.push(pl);
        }
      }
      return out;
    });
    const short = flat ? [] : buyTotals(base, mkt, structure, now);
    const holdAt = hubFailed.length > 0 ? hubRetryAt(c, hubFailed) : null;
    const hubErr = hubFailed.length > 0 ? [hubError(HUB_NAMES[hubKey], () => { void readMarket().catch(() => undefined); void Promise.resolve(deps.prices.request?.(hubFailed)).then(() => redrawBase(true), () => redrawBase(true)); }, holdAt, now, hubFailed.map((t) => deps.prices.cell?.(t)))] : [];
    // The button comes back when the hold is over, with no price event to draw it: one timer for the earliest.
    if (holdTimer !== null) { holdTimerClear(holdTimer); holdTimer = null; }
    if (holdAt !== null && now < holdAt) holdTimer = holdTimerSet(() => { holdTimer = null; if (!dead && drawn !== null) void redrawBase(true); }, holdAt - now);
    const note = el('p', { cls: 'in-note', text: `Buy S, B and M walk the order book to the quantity you need; a row marked top of book had too little depth and uses the best price only, so treat it as a floor.` });
    const marks: HTMLElement[] = estimates ? estimateTail(volumesLate(c, base)) : [];
    // One entry per type, and a type that another node still needs shows as a row there, so it is not listed as not needed.
    const idleNames = [...new Set([...idleIds].filter((t) => !neededTypes.has(t) && !underBlocked.has(t)).map((t) => labels.get(t)?.name ?? `Type ${t}`))];
    const tbl = flat ? null : table('in-w13', heads, rows);
    if (tbl !== null) tbl.className = 'in-rows in-lined';
    const hintNote = el('p', { cls: 'in-note', t: 'hint-note', text: `A hint says how much less the whole project costs with the row on that side; Buy is at the plan's price basis (here ${basisName}, the ${basisCol} column). Jobs make whole runs and a reaction formula you do not own is counted, so it can differ from the row's two costs. An item's Buy covers every unit it needs, also those other rows of its group use, so items do not add up to the group. Hints are advice only: Build and Buy stay as you set them. A difference under 5 % is a close call. Build time is the row's own time on the slots it gets; "Finish" is shown only where building or buying moves the finish date.` });
    // Board irBob: the buy head carries the full names of S, B and M in its title.
    const heads3 = tbl?.childNodes[0]?.childNodes;
    (heads3?.[2] as HTMLElement | undefined)?.setAttribute('title', !buySide && base.home !== null ? `Home sell, ${hub} sell for what Home cannot fill` : `${hub} sell`);
    (heads3?.[3] as HTMLElement | undefined)?.setAttribute('title', `${hub} buy`);
    (heads3?.[4] as HTMLElement | undefined)?.setAttribute('title', hasMarket ? mkName : 'No market is set');
    mReading = anyReading;
    const scopeNote = homeSays.draw(base);
    const gapNotes = (base.gaps?.says ?? []).map((text) => el('p', { cls: 'in-note', t: 'plan-gap', text }));
    homeUnder = top;
    // The lane is always visible: one plan, drawn from the same result as the rows below. The wrapper carries the group's scope (.in-m1).
    // Past the job limit there is no plan to draw them from: the note says why, and the rows below stay so items can be marked Buy.
    laneHost = base.tooMany === undefined ? el('div', { cls: 'in-m1' }) : null;
    laneHost?.setAttribute('data-w', widthOf(body.clientWidth));
    const figures = laneHost === null ? [msg('error', 'msg-error', 'The plan is too large', base.tooMany!.message)] : [m1.host, laneHost];
    const bar = viewBar(view, (v) => {
      view = v;
      if (drawn === null) return;
      draw(drawn.groups, drawn.base, drawn.labels);
      // The redraw replaced the bar, and with it the focused chip: the keyboard stays on the chip it pressed.
      for (const x of Array.from(body.querySelectorAll<HTMLElement>('[data-t="view-chip"]'))) if (x.getAttribute('data-id') === v) x.focus();
    }, busySlot);
    const legend = (): HTMLElement => {
      const key = (cls: string, glyph: string, text: string): HTMLElement => {
        const x = el('span', { cls: `in-key ${cls}` });
        const g = el('span', { t: 'best-mark', text: glyph });
        g.setAttribute('aria-hidden', 'true');
        x.append(g, document.createTextNode(text));
        return x;
      };
      const hubAt = `${hubLabel} ${buySide ? 'buy' : 'sell'}`, haul = base.haul !== null ? ' + haul' : '';
      // As `pricedOf`: on either side a home market away from the hub comes before the landed hub price; nothing is hauled from one at the hub.
      const basis = base.home === null ? `${hubAt}${haul}`
        : !base.home.atHub ? `home market, then ${hubAt}${haul}` : buySide ? hubAt : 'home market sell';
      const p = el('p', { cls: 'in-note', t: 'best-legend' });
      p.append(key('in-best', GLYPH.best, 'Best price'), ...(base.home !== null && !base.home.atHub ? [key('in-part', GLYPH.part, 'Best price, part from the home market')] : []),
        el('span', { text: `Colours mark the side with the lower project cost; Buy is at the price the plan buys at (${basis})` }));
      return p;
    };
    // The Tree. The rows are the plan's takes; a Build or Buy goes through setItemDecision, as in the table.
    // The ghost, stock-covered, no-price and split rows of the states board go here.
    const treeEls: HTMLElement[] = [];
    if (view === 'tree') {
      const roots = buildTree(base.nodes, base.takes, allBuild.has(base) ? { all: allBuild.get(base)!.takes, bought: (k) => s.dec.has(k) } : undefined);
      treeVis = visibleTree(roots, collapsed);
      const groupOf = new Map<string, Group>();
      for (const g of groups) for (const k of g.keys) groupOf.set(k, g);
      treeVis.forEach((tn, at) => {
        const n = tn.node;
        const name = labels.get(n.typeId)?.name ?? `Type ${n.typeId}`;
        const g = groupOf.get(n.key);
        const toggleAt = (): void => {
          if (collapsed.has(tn.path)) collapsed.delete(tn.path); else collapsed.add(tn.path);
          if (drawn === null) return;
          draw(drawn.groups, drawn.base, drawn.labels);
          // The redraw replaced the chevron: the keyboard stays on the one pressed (a row above it is never moved by it).
          (body.querySelectorAll('[data-t="tree-row"]')[at]?.querySelectorAll('[data-t="row-toggle"]')[0] as HTMLElement | undefined)?.focus();
        };
        if (tn.by !== null) {
          // A ghost row (frame 64): the plan does not build it, because the node above is bought. Nothing is priced, timed, decided or registered for it.
          const why = `Not built: ${labels.get(tn.by.typeId)?.name ?? `Type ${tn.by.typeId}`} is bought`;
          const dim = (x: HTMLElement): HTMLElement => { x.className = 'in-num'; x.setAttribute('data-dim', '1'); return x; };
          const gCost = dim(el('span', { t: 'cost-build', text: '—' }));
          gCost.setAttribute('title', why);
          const gHint = el('span', { cls: 'in-bbhint', t: 'build-hint', text: why });
          gHint.setAttribute('data-k', 'none');
          treeEls.push(treeRow({ t: tn, name, icons: c.icons, open: !collapsed.has(tn.path), onToggle: toggleAt, cells: [gCost, dim(pxv('cost-buy', '—', null)), dim(el('span', { t: 'days-added', text: '—' })), el('span', { cls: 'in-dim', t: 'decision-off', text: '—' }), gHint] }));
          return;
        }
        // A raw input (no group, no table row) is only bought: its decision cell is empty.
        const nCover = n.stock <= 0 || n.demand <= 0 ? 'none' : n.stock >= n.demand ? 'full' : 'part';
        const brkN = nCover === 'none' ? null : brkOf([n], now);
        const nLine = itemLine(n);
        const nBuy = buyCells([nLine], nCover === 'full' ? (t) => brkOf([n], t) : undefined);
        const nJobs = base.jobs.filter((j) => j.node === n.key);
        const nSpan = spanOf(nJobs);
        const buildC = buildCostCell(n.buildCost, nJobs, brkN, nCover === 'full');
        const buyC = nBuy.cells[0]!;
        const days = el('span', { t: 'days-added', text: nSpan === null || nCover === 'full' ? '—' : dayText(nSpan.sec) });
        if (nSpan !== null && nCover !== 'full') days.setAttribute('title', `${nJobs.length} ${nJobs.length === 1 ? 'job' : 'jobs'}, ${dayText(nSpan.work)} of work`);
        else if (nCover === 'full') days.setAttribute('title', COVERED_TIME);
        for (const x of [buildC, buyC]) x.className = 'in-num';
        days.className = 'in-num';
        let decision: HTMLElement;
        let hint = hintCell(null, null, { blank: true });
        const lines: HTMLElement[] = [];
        const isFull: boolean = nCover === 'full';
        const noPrice = g !== undefined && nCover !== 'full' && n.buyCost === null;
        const bought = nCover !== 'full' && n.buyCost !== null && n.demand > n.stock && splitOf(n.key) > 0;
        if (nCover === 'full') decision = chip('from-stock-chip', 'manual', 'From stock');
        else if (bought) {
          // The split (frame 67): the chip takes the toggle's place, as in the table; the quantity is set there.
          const q = Math.min(splitOf(n.key), n.demand - n.stock);
          decision = chip('bought-chip', 'manual', `Bought ${nf(q)} · built ${nf(n.demand - n.stock - q)}`);
        } else if (g !== undefined && n.buyCost !== null) {
          decision = toggle(el('span', { cls: 'in-toggle', t: 'decision' }), ['Build', 'Buy'], s.dec.has(n.key) ? 1 : 0, (v) => setItemDecision(n.key, v === 1));
          decision.setAttribute('data-id', name);
          itemReg.set(n.key, [...itemReg.get(n.key) ?? [], decision]);
        } else if (g !== undefined) {
          decision = toggle(el('span', { cls: 'in-toggle', t: 'decision' }), ['Build', 'Buy'], 0, () => undefined);
          decision.setAttribute('data-id', name);
          (decision.childNodes[1] as HTMLElement).setAttribute('disabled', '');
          (decision.childNodes[1] as HTMLElement).setAttribute('title', noPriceWhere());
        } else decision = el('span', { cls: 'in-dim', t: 'decision-off', text: '—' });
        if (g !== undefined || isFull) {
          const marks = g === undefined || isFull ? null : bestMarks({
            build: buildC, buy: buyC, buyShown: !buySide,
            blank: bought || nLine.qty <= 0, fully: false, blocked: isBlocked(n),
            keys: [n.key], lines: [nLine], src: nBuy.src, shown: { b: n.buildCost, y: nBuy.plan },
            b: n.buildCost, y: nBuy.plan, chose: chosen(n),
          });
          hint = hintCell(isFull ? 0n : n.buildCost, nBuy.plan, { fully: isFull, blank: bought || (!isFull && (nLine.qty <= 0 || lacksInvention(n))), marks });
          if (bought) hint.cell.replaceChildren(document.createTextNode(PART_BOUGHT));
          else {
            // A split row's finish span left the page with the replaced children: it is neither registered nor observed.
            cellKeys.set(hint.fin, n.key);
            itemCells.set(n.key, [...itemCells.get(n.key) ?? [], hint]);
            // Every registered fin is observed (an eager one too, harmlessly): wanted() counts its own order, so no local counter can match it.
            if (io !== undefined) io.observe(hint.fin);
          }
        }
        const uninvented = lacksInvention(n);
        if (noPrice) lines.push(el('p', { cls: 'in-note in-subline', t: 'noprice-line', text: noPriceText(n.typeId) }));
        if (uninvented && !isFull && g !== undefined) lines.push(el('p', { cls: 'in-note in-subline', t: 'noprice-line', text: NO_INVENTION }));
        if (nCover === 'part' && g !== undefined) {
          const pl = el('p', { cls: 'in-note in-subline', t: 'partial-line', text: partialText(n.key, n) });
          partialReg.set(tn.path, { k: n.key, el: pl, n });
          lines.push(pl);
        }
        const r = treeRow({ t: tn, name, icons: c.icons, open: !collapsed.has(tn.path), cells: [buildC, buyC, days, decision, hint.cell], onToggle: toggleAt, lines });
        stackLabel(hint.cell, 'Hint');
        r.setAttribute('data-key', n.key);
        r.setAttribute('aria-selected', laneSel === n.key ? 'true' : 'false');
        r.addEventListener('click', (e) => { if (!insideControl(e.target as Node | null, r)) selectRow(n.key); });
        treeEls.push(r);
      });
    }
    let belowMarks: HTMLElement | undefined = note;
    if (view === 'tree') {
      busyTable = treeList(treeEls);
      setBody(heading, assumeHost, ...gapNotes, ...scopeNote, top, ...mState, progressHost, ...hubErr, ...figures, bar, legend(), ...blockedAbove, ...marks, busyTable, treeNote());
      belowMarks = busyTable;
    } else if (view === 'raw') {
      const list = rawList({
        buy: base.buy, nodes: base.nodes, isGhost: (k) => ghostOf(base, k),
        name: (t) => labels.get(t)?.name ?? `Type ${t}`,
        sell: (t, q) => shortfallOf({ typeId: t, qty: q }, { hub: deps.prices.cell?.(t), market: undefined }, now).sell,
        bracket: (ns) => brkOf(ns, now).plan,
      });
      const raw = rawView(list, c.icons, hub, buySide ? 'buy' : 'sell', { blocked: base.blocked.length > 0, reading });
      busyTable = raw.find((x) => x.className === 'in-rows in-lined') ?? null;
      setBody(heading, assumeHost, ...gapNotes, ...scopeNote, top, ...mState, progressHost, ...hubErr, ...figures, bar, ...blockedAbove, ...marks, ...raw);
      belowMarks = raw[0];
    } else {
      busyTable = tbl;
      setBody(heading, assumeHost, ...gapNotes, ...scopeNote, top, ...mState, progressHost, ...hubErr, ...figures, bar, legend(), hintNote, tbl!, ...notNeeded(idleNames), ...short, ...marks, note);
    }
    // Books that get old while the page is open bring the mark in place, with no redraw: only a player's step reads or plans again.
    endAge();
    endAge = whenBooksOld(c, base, () => {
      if (marks[0] === undefined) { marks[0] = estimateChipRow(false); setText(marks[0].childNodes[0]!, OLD_BOOKS); belowMarks?.parentNode?.insertBefore(marks[0], belowMarks); }
      (marks[0].childNodes[0] as HTMLElement).setAttribute('title', OLD_BUILD);
      drawAge(deps.clock.now());
    });
    paintBusy();
    mSeen = mShape();
    // A redraw whose plan turns the job-cap refusal on or off (a re-price, a base redraw) changes what Next allows; the foot is told then only.
    const refusedNow = (p: FPlan): boolean => p.capTotal !== null || p.tooMany !== undefined;
    const wasRefused = drawn !== null && refusedNow(drawn.base);
    if (daysOf !== madeWith(base)) { itemDays.clear(); daysOf = madeWith(base); }
    drawn = { groups, base, labels };
    s.paid = base;
    // One may have landed while this plan was being made.
    queueMicrotask(useReads);
    books.watch();
    watchLanding();
    drawLane();
    focusExpander(laneFocus);
    // The decisions changed without a click: as after one, the dates wait for the debounce.
    if (lost.length > 0) { work.start('plan'); bump(); q.hold(); wait.run(settle); }
    if (!flat) refreshDays(groups, base);
    pump();
    if (errToast !== null && !body.contains(errToast)) body.append(errToast);
    if (chipId !== null) viewChips().find((x) => x.getAttribute('data-id') === chipId)?.focus({ preventScroll: true });
    if (wasRefused !== refusedNow(base)) c.changed();
  };

  /** The line about Home prices that are not Home prices, above the lane's top row. */
  let homeUnder: HTMLElement | null = null;
  const homeSays = homeNote(c, (text) => el('p', { cls: 'in-note', t: 'home-scope-note', text }), (p) => { homeUnder?.parentNode?.insertBefore(p, homeUnder); });
  /** Reads the draft's Home market for M; the plan is made again when it lands with a book the plan has not. */
  const readMarket = async (): Promise<void> => { await market?.demand(); if (!dead && drawn !== null) homeLanded(c, drawn.base); };
  async function load(): Promise<void> {
    const my = ++seq;
    bump();
    loading = true; failure = ''; drawn = null; laneHost = null; itemDays.clear();
    // A first load that takes over from another keeps what is on screen, the words included.
    if (!body.contains(waiting)) { waiting = skeleton(); body.replaceChildren(heading, waiting); }
    if (!planSeen) first.start();
    skillsNew = false;
    try {
      const { groups, labels, base } = await planNow();
      if (dead || my !== seq) return;
      loading = false; planSeen = true; first.stop();
      replanned();
      draw(groups, base, labels);
      planned();
      // A book that landed while this plan was being made raises no event any more.
      pricesLanded();
      useSkills();
      // My market is read for the plan's types after the plan is drawn; it changes M, and the plan when it is the draft's Home.
      void readMarket().catch(() => undefined);
    } catch (e) {
      if (dead || my !== seq) return;
      loading = false; failure = errText(e); first.stop();
      planned();
      body.replaceChildren(heading, msg('error', 'msg-error', planErrTitle(e, 'The plan could not be read'), failure));
    }
    c.changed();
    drain();
  }
  // A price change redraws the progress line at once. The plan is re-run only when a type the plan priced from an estimate (or not at all) has
  // since settled (depth read or failed): REPRICE_MS after the last requested price, and every REPRICE_WAITS times that while prices still land. The re-plan does not start the reads again, so
  // it raises no price event of its own and the loop ends. The toggles live in s.dec, so the redraw keeps them. The epoch is part of the
  // plan keys: a bump drops the cached plans and the live read. The finish dates, done, at work or
  // queued, stay when the new plan has the same job set (`sameJobs`), but for a group whose Buy takes other rows; else all are worked out again, as the jobs share the pilots' slots. A saving stays until the new one is in.
  const settledSince = (base: FPlan): boolean => {
    // A type liveOf priced with no cell when the plan was made counts as unsettled: its depth landing later is a change too. Only those types:
    // the plan's other nodes (PI P0-P3) are never priced, so a cell on one must not keep this true.
    for (const t of base.typeIds) {
      const was = base.priced.get(t);
      if (was === 'depth' || was === 'failed') continue;
      const now = deps.prices.cell?.(t);
      // A read out again after a failure still carries that failure.
      if (now?.state === 'depth' || (now?.state === 'failed' && !now.pending)) return true;
    }
    return false;
  };
  // A Home or item volume read the drawn plan stopped waiting for: when it lands the plan is made again with it, in the same price epoch (a new
  // one would ask for it again). At most once per drawn plan, so a plan that fails is not made again by every redraw.
  const readsLanded = (base: FPlan): boolean => { const from = pricedFrom(base); return from !== undefined && from.reads !== readsAt(s); };
  const replannedFor = new WeakSet<FPlan>();
  const readsDue = (base: FPlan): boolean => readsLanded(base) && !replannedFor.has(base);
  /** Something the plan on screen was made without has landed. */
  const repriceDue = (base: FPlan): boolean => skillsNew || booksNew || settledSince(base) || readsDue(base);
  /** Pilots' skills that had failed were read: the plan is made again with them (the wizard has dropped what was made without). */
  let skillsNew = false;
  /** Prices or job fees that had failed were read by themselves (book-retry.ts). */
  let booksNew = false;
  const useSkills = (): void => {
    if (dead || drawn === null || (!skillsNew && !booksNew)) return;
    work.start('reprice');
    void reprice();
  };
  const offSkills = deps.esi?.onNew?.(() => { skillsNew = true; pilotMaxAsked = false; if (drawerOpen) loadPilotMax(); useSkills(); });
  const books = bookRetry(c, () => drawn?.base ?? null, () => { booksNew = true; useSkills(); });
  const useReads = (): void => {
    if (dead || drawn === null || !readsDue(drawn.base)) return;
    work.start('reprice');
    void reprice();
  };
  s.onRead = useReads;
  const reprice = async (): Promise<void> => {
    if (!dead && repricing()) { again = true; return; }
    // Another plan has read these prices already, or a load is about to.
    if (dead || drawn === null || !repriceDue(drawn.base)) { work.end('reprice'); datesGo(); return; }
    const my = priceSeq = ++seq;
    replannedFor.add(drawn.base);
    /** A date without an answer in time is asked for again. That of a group whose Buy takes other rows in the plan `now` is lost, and so is every one when its jobs are others (`all`). */
    const retry = (now?: { groups: Group[]; base: FPlan }, all = false): void => {
      const buys = (x: { groups: Group[]; base: FPlan } | null | undefined, id: string): string => { const g = x?.groups.find((y) => y.id === id); return !x || g === undefined ? '' : buyKeys(g, x.base).join(); };
      const lose = (days: Map<string, Flip>, k: string, f: Flip): void => { if (f.saving === null) days.delete(k); else days.set(k, { ...f, days: null, lost: true }); };
      for (const [id, f] of [...groupDays]) {
        if (f.days === null && f.lost !== true) groupDays.delete(id);
        else if (all || (now !== undefined && buys(now, id) !== buys(drawn, id))) lose(groupDays, id, f);
      }
      if (all) for (const [k, f] of [...itemDays]) lose(itemDays, k, f);
    };
    skillsNew = false;
    // What still fails at Home has its own retry (book-retry.ts), so this plan does not ask for it: with ESI down every Home book would be read again and again.
    if (booksNew || settledSince(drawn.base)) { nextPriceEpoch(c); keepHomeFailures(c, drawn.base.typeIds); }
    booksNew = false;
    try {
      const { groups, labels, base } = await planNow();
      if (dead || my !== seq) return;
      replanned();
      const same = drawn !== null && sameJobs(drawn.base, base), had = [...groupDays];
      if (!same) { bump(); for (const [id, f] of had) groupDays.set(id, f); }
      retry({ groups, base }, !same);
      daysOf = madeWith(base);
      draw(groups, base, labels);
      planned();
    } catch (e) {
      // The rows on screen keep their numbers; the error is said once.
      if (dead || my !== seq) return;
      planned();
      replanFailed(PRICES_FAILED, e);
      // The rows stay, with the dates they have.
      retry();
      refreshAll();
    }
  };
  let mReading = false, mQueued = false;
  // What the step draws of the market control besides M's numbers: the draft's Home, the notice, and the control's own nodes (the label, the entry, the banner).
  // While these are what the last draw saw, a market event only refills M in place; when one changed, the step is drawn again.
  const mShape = (): { key: string; nodes: unknown[] } => ({
    key: JSON.stringify([draftHome(), market?.notice ?? '']),
    nodes: market === null ? [] : [market.label, market.entryEl(), market.bannerEl()],
  });
  let mSeen: { key: string; nodes: unknown[] } = { key: '', nodes: [] };
  const redrawM = (): void => {
    if (mQueued) return;
    mQueued = true;
    queueMicrotask(() => {
      mQueued = false;
      if (dead || drawn === null) return;
      market?.sync();
      const now = mShape();
      if (now.key !== mSeen.key || now.nodes.length !== mSeen.nodes.length || now.nodes.some((x, i) => x !== mSeen.nodes[i])) { const d = drawn; keepFocus(() => draw(d.groups, d.base, d.labels)); return; }
      // M's cells, the total of my market and the shortfall chips follow in place; nothing else is replaced, so a focused input keeps its focus.
      mReading = mRefills.map((f) => f()).some(Boolean);
    });
  };
  const off = deps.prices.on?.(() => {
    if (dead) return;
    if (drawn === null) { first.refresh(); return; }
    drawProgress(drawn.base);
    // The tiles say why You pay is a dash, so they follow the prices too, ahead of the re-plan.
    m1.prices();
    // My market landing redraws M only (never a re-plan); one redraw per burst of events.
    if (mReading) redrawM();
    watchLanding();
    pricesLanded();
  });
  /** The plan is made again soon, when the one on screen lacks a price that has settled since. */
  function pricesLanded(): void {
    if (drawn === null || !settledSince(drawn.base)) { datesGo(); return; }
    const now = performance.now();
    if (repriceTimer === undefined) repriceBy = now + landMs; else clearTimeout(repriceTimer);
    work.start('reprice');
    // More prices to come: the time of the re-plan stands. All read: soon after the last one.
    const left = Math.max(0, repriceBy - now);
    startReprice(landing() ? left : Math.min(waitMs, left));
  }
  // A structure market's orders arrive on their own reader; they change M only (never a re-plan).
  const offStructures = deps.structures?.on(() => { if (dead) return; if (drawn === null) { first.refresh(); return; } drawProgress(drawn.base); redrawM(); });
  const IO = (globalThis as { IntersectionObserver?: new (cb: (es: Array<{ isIntersecting: boolean; target: unknown }>) => void) => { observe(e: unknown): void; disconnect(): void } }).IntersectionObserver;
  if (typeof IO === 'function') {
    io = new IO((es) => {
      for (const e of es) {
        const k = cellKeys.get(e.target);
        if (k === undefined) continue;
        if (e.isIntersecting) { cellsOn.add(e.target); visible.add(k); seen.add(k); continue; }
        // In the Tree an item can have several rows: it has left the screen when none of them is on it.
        cellsOn.delete(e.target);
        if (![...cellsOn].some((x) => cellKeys.get(x) === k)) visible.delete(k);
      }
      pump();
    });
  }
  const left = s.changes;
  s.changes = null;
  if (left !== null && left.key === changesKey(c)) m1.takeOver(left, revive);
  void load();
  // Next never waits for the depth: only the first plan (built from estimates) blocks it.
  return { blocked: () => loading || failure !== '' || capErr !== '' || (drawn !== null && (drawn.base.capTotal !== null || drawn.base.tooMany !== undefined)), dispose: () => { leave(); const over = m1.handOver(); s.changes = over === null ? null : { ...over, key: changesKey(c) }; dead = true; first.stop(); homeSays.stop(); books.stop(); if (s.onRead === useReads) s.onRead = null; work.dispose(); paintBusy(); q.dispose(); m1.dispose(); unhold(); wait.stop(); io?.disconnect(); off?.(); offStructures?.(); offSkills?.(); market?.dispose(); homeCtl?.dispose(); if (repriceTimer !== undefined) clearTimeout(repriceTimer); if (stallTimer !== undefined) clearTimeout(stallTimer); if (giveUpTimer !== undefined) clearTimeout(giveUpTimer); if (holdTimer !== null) holdTimerClear(holdTimer); endAge(); } };
}

// ---- step 5: Stock -------------------------------------------------------------------------------------------------------------------------
export function stepStock(c: Ctx, body: HTMLElement): StepView {
  const { s, deps } = c;
  let dead = false, seq = 0;
  const heading = el('h3', { text: 'Stock' });
  const age = el('p', { cls: 'in-age', t: 'age-stock', text: 'Stock not read' });
  const stockHost = el('div');
  const notice = el('div');
  const privacy = el('p', { cls: 'in-note', t: 'privacy-line' });
  privacy.append(icon('lock', 'in-ico'), document.createTextNode(' Industry sees quantities only at the places you tick. Holdings stay on this computer; nothing derived from them is sent to a server or an AI.'));
  body.replaceChildren(heading, skeleton());

  const refresh = async (): Promise<void> => {
    const my = ++seq;
    if (s.places.length === 0) { ageless(age); age.textContent = 'Stock not read'; age.removeAttribute('data-old'); stockHost.replaceChildren(); notice.replaceChildren(); return; }
    try {
      const lv = await liveOf(c);
      const [plan, info] = await Promise.all([fullPlan(c).catch(() => null), labelsOf(c).catch(() => null)]);
      if (plan !== null && info !== null) info.labels = await withPlanLabels(c, info.labels, plan);
      if (dead || my !== seq) return;
      if (lv.stock !== null && !lv.stock.ok) {
        ageless(age); age.textContent = 'Stock not read'; age.removeAttribute('data-old'); stockHost.replaceChildren();
        notice.replaceChildren(msg('warn', 'stock-state', 'Stock could not be read', `${sentence(plainError(lv.stock.message))} The plan counts nothing as owned.`));
        return;
      }
      notice.replaceChildren();
      const asOf = lv.stockAsOf;
      if (asOf === null) { ageless(age); age.textContent = 'Stock read'; age.removeAttribute('data-old'); }
      else aging(age, deps.clock.now(), (at) => { setText(age, `Stock read ${agoText(at - asOf)}`); setOld(age, at - asOf > OLD_STOCK_MS); });
      const qty = new Map<number, number>();
      for (const r of lv.stockRows) qty.set(r.typeId, (qty.get(r.typeId) ?? 0) + r.quantity);
      const heads = ['Item', 'In stock', 'Set aside'];
      const rows = [...qty].map(([t, q], i) => {
        const reserved = plan === null ? null : plan.nodes.filter((n) => n.typeId === t).reduce((a, n) => a + n.stock, 0);
        return row('in-w7', 'stock-row', `s${i}`, heads, [itemCell(c.icons, { typeId: t, name: info?.labels.get(t)?.name ?? `Type ${t}` }),
          el('span', { cls: 'in-mono in-num', text: nf(q) }), el('span', { cls: 'in-mono in-num', text: reserved === null ? '—' : nf(reserved) })]);
      });
      stockHost.replaceChildren(table('in-w7', heads, rows, [1, 2]));
    } catch (e) {
      if (dead || my !== seq) return;
      age.textContent = 'Stock not read'; stockHost.replaceChildren();
      notice.replaceChildren(msg('warn', 'stock-state', 'Stock could not be read', errText(e)));
    }
  };

  void (async () => {
    const pr = await deps.assets.places({ characterIds: pooled(c) }).catch((e: unknown) => ({ ok: false as const, state: 'failed' as const, message: errText(e) }));
    if (dead) return;
    const topRow = el('div', { cls: 'in-wchips' });
    topRow.append(age);
    if (!pr.ok) {
      const m = pr.state === 'not-official'
        ? msg('warn', 'official-state', 'Needs the official install', `${OFFICIAL} Industry cannot read your stock from this install, so the plan counts nothing as owned. You can still create the project.`)
        : pr.state === 'sharing-off'
          ? msg('off', 'stock-state', 'Sharing is off in Assets', 'Industry reads your stock through Assets, and Assets is not sharing it. Turn sharing on in Assets to count what you own. Until then the plan counts nothing as owned. This is not an error: you can go on.')
          : msg('warn', 'stock-state', 'Stock cannot be read', `${sentence(plainError(pr.message))} The plan counts nothing as owned. You can go on.`);
      body.replaceChildren(heading, topRow, m, privacy);
      return;
    }
    topRow.append(el('span', { cls: 'in-dim', text: 'Refreshed by the host (Assets) every hour. Industry adds no load of its own.' }));
    // The plan's facility places are offered pre-ticked once, under the consent line: a new build site holds nothing yet, so Assets
    // does not list it. Only where the user sees them: with Assets off nothing is ticked behind the user's back.
    const facs = facilityPlaces(s);
    const fresh = facs.filter((f) => !s.facSeen.has(f.placeId));
    for (const f of fresh) { s.facSeen.add(f.placeId); if (!s.places.includes(f.placeId)) s.places.push(f.placeId); }
    if (fresh.length > 0) c.changed();
    const list = el('div', { cls: 'in-places' });
    // A place can sit in both lists; its checks flip together.
    const boxes: Array<{ placeId: number; x: HTMLElement }> = [];
    const flip = (placeId: number, v: boolean): void => {
      const keep = new Set(s.places);
      if (v) keep.add(placeId); else keep.delete(placeId);
      s.places = [...pr.value.places.map((x) => x.placeId).filter((x) => keep.has(x)), ...[...keep].filter((x) => !pr.value.places.some((y) => y.placeId === x))];
      for (const b of boxes) if (b.placeId === placeId) { b.x.setAttribute('aria-checked', v ? 'true' : 'false'); b.x.firstChild!.textContent = v ? '✓' : ''; }
      c.changed();
      void refresh();
    };
    pr.value.places.forEach((p, i) => {
      const x = check('stock-place', `p${i}`, p.name, s.places.includes(p.placeId), (v) => flip(p.placeId, v));
      boxes.push({ placeId: p.placeId, x }); list.append(x);
    });
    let facList: HTMLElement | null = null;
    if (facs.length > 0) {
      facList = el('div', { cls: 'in-places', t: 'facility-places' });
      facList.append(el('span', { cls: 'in-dim', text: 'Facilities of this plan. Pre-ticked so the plan counts what already sits where it builds.' }));
      facs.forEach((f, i) => {
        const x = check('stock-place', `f${i}`, f.name, s.places.includes(f.placeId), (v) => flip(f.placeId, v));
        x.setAttribute('data-s', 'facility');
        boxes.push({ placeId: f.placeId, x }); facList!.append(x);
      });
      const consent = el('p', { cls: 'in-note', t: 'facility-consent' });
      consent.append(icon('lock', 'in-ico'), document.createTextNode(' Ticking a facility lets Industry read the quantities you hold there through Assets. Untick it and that place is not read. Nothing leaves this computer.'));
      facList.append(consent);
    }
    const opts = el('div', { cls: 'in-wchips' });
    opts.append(
      check('stock-count-built', 'built', 'Count parts already built', s.countBuilt, (v) => { s.countBuilt = v; c.changed(); void refresh(); }),
      check('stock-reserve', 'reserve', 'Reserve stock for this project', s.reserve, (v) => { s.reserve = v; c.changed(); void refresh(); }));
    body.replaceChildren(heading, topRow, list, ...(facList === null ? [] : [facList]), opts, notice, stockHost, privacy);
    void refresh();
  })();
  return { blocked: () => false, dispose: () => { dead = true; } };
}

// ---- step 6: Who ---------------------------------------------------------------------------------------------------------------------------
export function stepWho(c: Ctx, body: HTMLElement): StepView {
  const { s, deps } = c;
  let dead = false, seq = 0;
  const heading = el('h3', { text: 'Who builds?' });
  // One retry asks for every pilot whose read failed, so all the buttons wait for it. The skills it brings draw the step again (onNew).
  let retrying = false;
  const retryOff = (off: boolean): void => { retrying = off; for (const b of body.querySelectorAll('[data-t="retry"]')) (b as HTMLButtonElement).disabled = off; };
  const retrySkills = (): void => { retryOff(true); void deps.esi?.again?.().then(() => { if (!dead) retryOff(false); }); };
  const offSkills = deps.esi?.onNew?.(() => void load());
  body.replaceChildren(heading, skeleton());

  async function load(): Promise<void> {
    const my = ++seq;
    try {
      const lv = await liveOf(c);
      const pilots = await pilotsOf(c);
      const targets = targetsOf(s);
      const nodes = targets === undefined ? [] : await planNodes(c, targets).catch((): PlanNode[] => []);
      if (dead || my !== seq) return;
      const stages = STAGES.filter((st) => nodes.some((n) => n.stage === st));
      const official = lv.jobsAvail !== null && !lv.jobsAvail.ok && lv.jobsAvail.state === 'not-official';
      const kids: HTMLElement[] = [heading];
      kids.push(whoCard(pilots, lv.slots !== null));
      if (official) kids.push(msg('warn', 'official-state', 'Running jobs are unavailable', `${OFFICIAL} Industry cannot read your characters' running jobs from this install, so free slots cannot be counted: the plan counts every slot as free. Characters, skills and pins work as usual.`));
      else if (lv.jobsAvail !== null && !lv.jobsAvail.ok) kids.push(msg('error', 'msg-error', 'Running jobs could not be read', `${sentence(plainError(lv.jobsAvail.message))} The plan counts every slot as free.`));
      if (deps.characters.length === 0) {
        kids.push(msg('warn', 'skills-state', 'No character is signed in', 'Industry reads skills, running jobs and fees for a signed-in character. The plan counts no skill bonuses, 1 slot per pool and no job fees until you sign in.',
          btn('sign-in', 'Sign in', { on: () => deps.signIn?.() })));
      }
      for (const ch of deps.characters) {
        const st = lv.skill.byChar.get(ch.id);
        const code = lv.skill.codes.get(ch.id);
        if (st === 'no-scope') {
          kids.push(msg('warn', 'skills-state', `Skills cannot be read for ${ch.name}`, 'The character has not allowed Industry to read its skills. Industry counts 1 slot per pool and no skill bonuses for this character until you sign in again.',
            btn('sign-in', 'Sign in again', { on: () => deps.signIn?.(ch.id) })));
        } else if (st === 'reauth') {
          kids.push(msg('warn', 'skills-state', `Skills cannot be read for ${ch.name}`, `The character's sign-in has ended or no longer allows reading skills. Industry counts 1 slot per pool and no skill bonuses for this character until you sign in again.`,
            btn('sign-in', 'Sign in again', { on: () => deps.signIn?.(ch.id) })));
        } else if (st === 'failed') {
          kids.push(msg('warn', 'skills-state', `Skills cannot be read for ${ch.name}`, `The read failed: ${readFailure(code ?? '')}. Industry counts 1 slot per pool and no skill bonuses for this character. It tries again every minute.`,
            ...(deps.esi?.again === undefined ? [] : [btn('retry', 'Try again', { off: retrying, on: retrySkills })])));
        }
      }
      const about = el('p', { cls: 'in-note', t: 'assist-note', text: 'The plan spreads every job over the free slots of the ticked pilots. Pin a stage to a character below to keep it on one pilot.' });
      kids.push(about);
      if (stages.length > 0) kids.push(pinChips(stages));
      body.replaceChildren(...kids);
      // Copy and invention need Science: when no ticked pilot has it, and the skills of all are read, those jobs get no pilot. Only the drawn plan knows whether it has
      // such jobs (`nodes` is asked without invention, and an owned copy needs none), so it is asked in this case alone, after the step is drawn.
      const pool = pooled(c).map((id) => pilots.get(id));
      if (pool.length === 0 || !pool.every((p) => p?.skills === true && !p.science)) return;
      const plan = await fullPlan(c).catch(() => null);
      if (dead || my !== seq || plan === null || !plan.jobs.some((j) => j.activity === 5 || j.activity === 8)) return;
      body.insertBefore(msg('warn', 'skills-state', 'No pilot in the pool has Science', 'Copy and invention jobs need Science, so they get no pilot; their times assume the best-trained character in your pool.'), about);
    } catch (e) {
      if (dead || my !== seq) return;
      body.replaceChildren(heading, msg('error', 'msg-error', 'Characters could not be read', errText(e)));
    }
  }
  /** The board's "1 · Who builds" card: one tick box per signed-in pilot with its slots, and the slot sums of the ticked pilots. */
  function whoCard(pilots: ReadonlyMap<number, PilotRead>, jobsRead: boolean): HTMLElement {
    const card = el('section', { cls: 'in-card' });
    const h = el('h3');
    h.append(el('span', { cls: 'in-lab', text: '1 · Who' }), document.createTextNode(' builds'));
    const count = el('span', { cls: 'in-tl', t: 'pilot-count' });
    const setAll = (on: boolean): void => {
      for (const ch of deps.characters) { if (on) s.out.delete(ch.id); else s.out.add(ch.id); }
      c.changed();
      void load();
    };
    const bulk = el('span', { cls: 'in-wchips' });
    bulk.append(btn('pilot-select-all', 'Select all', { on: () => setAll(true) }), btn('pilot-select-none', 'Select none', { on: () => setAll(false) }));
    const head = el('div', { cls: 'in-pilot-head' });
    head.append(h, count, bulk);
    card.append(head, el('p', { cls: 'in-tl in-pilot-order', t: 'pilot-order', text: 'Pilots with the most slots come first.' }));
    const grid = el('div', { cls: 'in-pilots', t: 'pilots' });
    card.append(grid);
    const sum = { reactions: 0, manufacturing: 0 };
    const slotsOf = (id: number): number => { const t = pilots.get(id)?.total ?? { manufacturing: 1, science: 1, reactions: 1 }; return t.manufacturing + t.science + t.reactions; };
    const ordered = deps.characters.map((ch, i) => ({ ch, i })).sort((a, b) => slotsOf(b.ch.id) - slotsOf(a.ch.id) || (a.ch.name < b.ch.name ? -1 : a.ch.name > b.ch.name ? 1 : 0));
    count.textContent = `${deps.characters.filter((ch) => !s.out.has(ch.id)).length} of ${deps.characters.length} selected`;
    ordered.forEach(({ ch, i }) => {
      const pr = pilots.get(ch.id);
      const on = !s.out.has(ch.id);
      const box = el('input', { t: 'pilot-pick' }) as HTMLInputElement;
      box.type = 'checkbox'; box.checked = on;
      box.setAttribute('data-v', `c${i}`);
      box.addEventListener('change', () => {
        if (box.checked) s.out.delete(ch.id); else s.out.add(ch.id);
        c.changed();
        void load();
      });
      const tot = pr?.total ?? { manufacturing: 1, science: 1, reactions: 1 };
      const free = pr?.free ?? null;
      const of = (k: 'manufacturing' | 'reactions' | 'science'): string => (free === null ? `${tot[k]}` : `${free[k]}/${tot[k]}`);
      const l1 = pr?.skills === true ? `Manufacturing ${of('manufacturing')} · Reactions ${of('reactions')} · Science ${of('science')}` : 'Skills not read';
      const fr = free ?? tot;
      const l2 = !on ? 'not used unless ticked' : `${fr.reactions} reaction slots · ${fr.manufacturing} manufacturing · ${fr.science} science`;
      if (on) { sum.reactions += pr?.reacts === false ? 0 : fr.reactions; sum.manufacturing += fr.manufacturing; }
      const text = el('span');
      text.append(el('b', { text: ch.name }), el('span', { cls: 'in-tl', text: l1 }), el('span', { cls: 'in-tl', text: l2 }));
      if (on && free === null && jobsRead === false) text.setAttribute('data-s', 'unknown');
      const lab = el('label', { cls: 'in-pick' });
      lab.append(box, text);
      grid.append(lab);
    });
    const total = el('p', { cls: 'in-tl', t: 'pilot-total' });
    total.setAttribute('style', 'margin:6px 0 0');
    total.append(document.createTextNode('Together: '), el('b', { cls: 'in-n', text: String(sum.reactions) }), document.createTextNode(' reaction slots, '),
      el('b', { cls: 'in-n', text: String(sum.manufacturing) }), document.createTextNode(' manufacturing slots.'));
    card.append(total);
    const setup = el('div', { cls: 'in-setup' });
    setup.append(card);
    const wrap = el('div', { cls: 'in-m1' });
    wrap.setAttribute('data-w', body.clientWidth > 0 && body.clientWidth <= 420 ? 's' : 'm');
    wrap.append(setup);
    return wrap;
  }
  /** The board's pin-stage chips, one per stage of the plan. A click pins the stage to the next pooled character; past the last it clears. */
  function pinChips(stages: readonly Stage[]): HTMLElement {
    const row = el('div', { cls: 'in-wchips' });
    row.append(el('span', { cls: 'in-dim', text: 'Pin a stage to a pooled character:' }));
    const pool = pooled(c);
    for (const st of stages) {
      const who = s.pins.get(st);
      const name = who === undefined || !pool.includes(who) ? undefined : deps.characters.find((x) => x.id === who)?.name;
      const pin = el('span', { cls: 'in-chip', t: 'pin-stage' });
      pin.setAttribute('data-id', st);
      if (name !== undefined) pin.setAttribute('data-s', 'manual');
      pin.append(icon('pin', 'in-ico'), document.createTextNode(` ${STAGE_NAME[st]}${name === undefined ? '' : ` → ${name}`}`));
      // the board draws a span chip: role and tabindex make it a keyboard button without an element or class the board lacks
      pin.setAttribute('role', 'button');
      pin.setAttribute('tabindex', '0');
      const press = (): void => {
        const nextId = pool[name === undefined ? 0 : pool.indexOf(who!) + 1];
        if (nextId === undefined) s.pins.delete(st); else s.pins.set(st, nextId);
        c.changed();
        void load();
      };
      pin.addEventListener('click', press);
      pin.addEventListener('keydown', (ev) => {
        const e = ev as KeyboardEvent;
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        press();
      });
      row.append(pin);
    }
    return row;
  }
  void load();
  return { blocked: () => false, dispose: () => { dead = true; offSkills?.(); } };
}

/**
 * The four typed hauling fields of the drawer as a haul: null while they do not make one yet (an invalid field, or some filled and some empty),
 * `{haul: undefined}` when all four are empty (hauling left out). The minimum reward is typed in M ISK and stored in hundredths of ISK.
 */
function typedHaul(typed: ReadonlyMap<string, string>): { haul: Haul | undefined } | null {
  const v = (id: string): string => (typed.get(id) ?? '').trim();
  if (DRAWER_FIELDS.some((f) => invalid(f, v(f.id)))) return null;
  const filled = DRAWER_FIELDS.filter((f) => v(f.id) !== '').length;
  if (filled === 0) return { haul: undefined };
  if (filled !== DRAWER_FIELDS.length) return null;
  const rateH = fixedOf(v('rate'), 100, 'up'), feeE4 = fixedOf(v('fee'), 100, 'up'), maxM3E4 = fixedOf(v('maxvol'), 10_000, 'down');
  const minRewardH = fixedOf(v('minreward'), 100_000_000, 'up');
  if (rateH === undefined || feeE4 === undefined || maxM3E4 === undefined || minRewardH === undefined || feeE4 > 10_000 || maxM3E4 === 0) return null;
  return { haul: { rateH, feeE4, maxM3E4, minRewardH } };
}

/** The time a set of jobs takes: first job start to last job end, and the work in it (the sum of the job times). Build or buy and Review both show it. */
const spanOf = (js: readonly FJob[]): { sec: number; work: number } | null => {
  if (js.length === 0) return null;
  let start = Infinity, end = -Infinity, work = 0;
  for (const j of js) { start = Math.min(start, j.start); end = Math.max(end, j.end); work += j.seconds; }
  return { sec: end - start, work };
};

/** Whose skills the job times count: the pilot's own on a job that has one, the best of the pool on the others. */
const timesText = (jobs: readonly FJob[]): string => {
  const alone = jobs.filter((j) => j.characterId === undefined).length;
  if (alone === jobs.length) return 'All times assume the best-trained character in your pool.';
  return `Each job's time counts the skills of the character who runs it.${alone === 0 ? '' : ' A job without a character assumes the best-trained one in your pool.'}`;
};

// ---- step 7: Review ------------------------------------------------------------------------------------------------------------------------
export function stepReview(c: Ctx, body: HTMLElement): StepView {
  const { s, deps } = c;
  /** The draft's Home, read-only on Review; changed in Assumptions (Build or buy). */
  const draftHome = (): MyMarket | null => s.basis?.home ?? null;
  let dead = false, state: 'busy' | 'fail' | 'ok' = 'busy';
  let assumedOpen = false, outsideOpen = false;
  /** The grouping of the slot timeline, kept over a redraw. */
  let slotsBy: By = 'pilot';
  const leave = new AbortController();
  const heading = el('h3', { text: 'Review' });
  const full = (): boolean => deps.storeFull?.() === true;
  /** One target is named in an item cell; a project of several items stays a sentence. */
  const summary = (): HTMLElement => {
    const targets = targetsOf(s);
    const name = projectName(s);
    const rest = ` · PI ${s.pi === 'planned' ? 'planned' : 'bought'} · pool of ${pooled(c).length}`;
    if (targets?.length !== 1) return el('p', { text: `${name}${rest}` });
    const p = el('p');
    // One name span for the whole line (as on the board): the copy button follows it, so no 24px gap after "× 1".
    p.append(itemCell(c.icons, { typeId: targets[0]!.typeId, name, nameEl: el('span', { text: `${name} × ${grp(String(targets[0]!.quantity))}${rest}` }) }));
    return p;
  };

  // The buy rows' prices: read once when the table is shown; price events only redraw the price hosts.
  const hubKey = deps.hub ?? 'jita';
  const hubName = HUB_NAMES[hubKey].split(' ')[0]!;
  /** Why Create is off when the plan has no jobs; and what Create makes when blocked nodes keep some of the plan out. */
  let zeroWhy: string | null = null; let partialWhy: string | null = null;
  /** Why Create is off when the plan is refused past the 5,000 jobs a saved plan holds (the plan is pass 1's; FPlan.capTotal). */
  let capWhy: string | null = null;
  /** Plans under way that replace a zero-job or partial plan: while any runs, Create is off and shows no reason (the old plan's answer is gone, the new one not yet in). */
  let replans = 0;
  const offs: Array<() => void> = [];
  /** The wait for the books of the plan on screen (`watchLate`). Not in `offs`: a drawing clears those. */
  let endLate = (): void => undefined, checkLate = (): void => undefined;
  /** Ends the wait for the books of the plan on screen to get old. */
  let endAge: () => void = () => undefined;
  /** Draws the line that says what the plan on screen is priced at. */
  let drawBasis = (_now: number): void => undefined;
  let placeHome: (chip: HTMLElement) => void = () => undefined;
  const homeSays = homeNote(c, (text) => chip('review-check', 'warn', text), (x) => placeHome(x));
  /** The Home books are out and none has landed for deps.lateHomeMs: the figures stand, and the line about Home prices says what they lack. `held` is what had landed when the time began. */
  const homeLate: { is: boolean; held: string | null; timer?: ReturnType<typeof setTimeout> } = { is: false, held: null };
  const homeWaits = (out: boolean, held: string): boolean => {
    if (!out || homeLate.held !== held) { clearTimeout(homeLate.timer); homeLate.is = false; homeLate.held = null; }
    if (!out) return false;
    if (homeLate.held === null) {
      homeLate.held = held;
      homeLate.timer = setTimeout(() => { homeLate.is = true; checkLate(); }, deps.lateHomeMs ?? MARKET_READ_MS);
    }
    return !homeLate.is;
  };
  /** Pilots' skills that had failed were read: Review is planned and drawn again with them, once nothing else is being planned (watchLate). */
  let skillsNew = false;
  /** The plan on screen, and whether prices or job fees that had failed were read by themselves since (book-retry.ts). */
  let onScreen: FPlan | null = null, booksNew = false;
  const useSkills = (): boolean => {
    if ((!skillsNew && !booksNew) || dead || rbusy || state !== 'ok') return false;
    endLate();
    if (booksNew && onScreen !== null) { nextPriceEpoch(c); keepHomeFailures(c, onScreen.typeIds); }
    skillsNew = booksNew = false;
    // Create waits for the drawing, so a project never gets other skills than Review showed.
    replans++;
    c.changed();
    void drawPlan(false).catch(fail).then(() => { replans--; if (!dead) c.changed(); });
    return true;
  };
  const offSkills = c.deps.esi?.onNew?.(() => { skillsNew = true; pilotMaxAsked = false; if (drawerOpen) loadPilotMax(); useSkills(); });
  const books = bookRetry(c, () => onScreen, () => { booksNew = true; useSkills(); });
  /** The number of the newest drawing (`drawPlan`). */
  let drawing = 0;
  let market: MyMarketControl | null = null;
  let hosts: Array<{ typeId: number; quantity: number; host: HTMLElement }> = [];
  const shown = (): number[] => hosts.map((h) => h.typeId);
  const drawPrices = (): void => {
    if (dead) return;
    for (const h of hosts) {
      const x = deps.prices.cell?.(h.typeId);
      const view = market?.view(h.typeId) ?? { marketName: myMarketName({ getMarket: draftHome }, hubKey) };
      const mine = view;
      const known = x?.estimate || x?.buyOnly || x?.depth || mine.mine?.depth;
      const active = document.activeElement;
      const focused = active !== null && h.host.contains(active);
      h.host.replaceChildren(...(known ? [priceCell({ hubName, need: BigInt(h.quantity), now: deps.clock.now(),
        hub: hubPrices(x), ...mine, ...(draftHome() ? {} : { noMine: true }) })] : []));
      if (focused) h.host.querySelector<HTMLElement>('[data-t="px"]')?.focus();
    }
  };
  // A line larger than one contract carries a flag, a line with no packaged volume says so; both sit beside the price host, which a redraw empties.
  const priceCol = (typeId: number, host: HTMLElement, haul: FPlan['haul']): HTMLElement => {
    const col = el('span');
    if (haul !== null && haul.big.has(typeId)) { const w = el('span', { cls: 'in-wchips' }); w.append(host, chip('haul-flag', 'warn', 'Larger than one contract')); col.append(w); return col; }
    if (haul !== null && haul.unknown.has(typeId)) { col.append(host, el('span', { cls: 'ind-sub', t: 'haul-unknown', text: 'Volume unknown, not hauled' })); return col; }
    return host;
  };
  const buyTable = (buy: FPlan['buy'], formulas: ReadonlyMap<number, string>, labels: Map<number, Label>, haul: FPlan['haul'], askFailed: boolean): HTMLElement[] => {
    const { request, cell, requestMarket, marketCell, on } = deps.prices;
    if (cell !== undefined && requestMarket !== undefined && marketCell !== undefined) {
      market = new MyMarketControl({
        cache: { cell: (t) => deps.prices.cell!(t), requestMarket: requestMarket.bind(deps.prices), marketCell: marketCell.bind(deps.prices) }, hub: hubKey,
        readOnly: { id: 'draft', market: draftHome, pointer: 'Change in Assumptions (Build or buy)' }, ...(deps.structures === undefined ? {} : { structures: deps.structures }),
        ...(deps.roster === undefined ? {} : { characters: deps.roster }),
      }, shown, drawPrices);
    }
    // The head is short; the full names sit in its title and in the legend under the table (board pxHd and pxLegend).
    const mkName = draftHome() ? market?.view(buy[0]!.typeId).marketName ?? myMarketName({ getMarket: draftHome }, hubKey) : null;
    const legend = `S ${hubName} sell · B ${hubName} buy${mkName === null ? '' : ` · M ${mkName}`}`;
    const heads = ['Buy', 'Quantity', `Price (S · B${mkName === null ? '' : ' · M'})`];
    hosts = [];
    const rows = buy.map((b, i) => {
      const host = el('span');
      // Only a whole quantity converts to the BigInt a price is walked for; any other row keeps an empty price cell.
      if (Number.isSafeInteger(b.quantity)) hosts.push({ ...b, host });
      return row('in-wpx', 'review-buy', `y${i}`, heads, [itemCell(c.icons, { typeId: b.typeId, name: labels.get(b.typeId)?.name ?? formulas.get(b.typeId) ?? `Type ${b.typeId}` }),
        el('span', { cls: 'in-mono in-num', text: Number.isInteger(b.quantity) ? grp(String(b.quantity)) : String(b.quantity) }), priceCol(b.typeId, host, haul)]);
    });
    if (cell !== undefined) {
      for (const off of [on?.call(deps.prices, drawPrices), deps.structures?.on(drawPrices)]) if (off !== undefined) offs.push(off);
      drawPrices();
      if (request !== undefined) void Promise.resolve(request.call(deps.prices, askFailed ? shown() : shown().filter((t) => deps.prices.cell!(t)?.error === undefined))).then(drawPrices, drawPrices);
      if (askFailed) void market?.demand().catch(() => undefined);
    }
    const tbl = table('in-wpx', heads, rows);
    // Board pxHd: the third head is a span that carries the full names in its title.
    const third = tbl.childNodes[0]?.childNodes[2] as HTMLElement | undefined;
    if (third !== undefined) { const inner = el('span', { text: heads[2]! }); inner.setAttribute('title', legend); third.replaceChildren(inner); }
    // The draft's Home, read-only, with where to change it, above the buy table.
    return [...(market?.label == null ? [] : [market.label]), tbl, el('p', { cls: 'in-note', t: 'px-legend', text: legend })];
  };
  const storeMsg = (): HTMLElement[] => (full() ? [msg('error', 'store-full', 'Cannot create the project', STORE_FULL_TEXT)] : []);
  // On Review: the same setup line, Prices row and Assumptions drawer as Build or buy (board bodyM1Rev). Review keeps no change line:
  // a change is applied to the draft, the plan is made again, and a plan that cannot be made puts the old value back.
  const setupHost = el('div', { cls: 'in-m1' });
  const drawerHost = el('div', { cls: 'in-m1' });
  let drawerOpen = false, rbusy = false, planErr = '';
  /** The formulas of the plan Review last drew: the drawer's formulas line names them (they are counted in the total above). */
  let reviewFormulas: FPlan['formulas'];
  let pilotMax: Map<number, PilotRead> | null = null, pilotMaxAsked = false;
  const haulTyped = new Map<string, string>(), slotTyped = new Map<string, string>(), invTyped = new Map<string, string>();
  /** The hauling the drawer's texts were drawn from: another one (a change applied or put back) shows its own numbers. */
  let haulDrawn = 'null';
  const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  const sideOf = (): 'sell' | 'buy' => (s.basis?.side === 'buy' ? 'buy' : 'sell');
  const pilotName = (id: number): string => deps.characters.find((x) => x.id === id)?.name ?? `Character ${id}`;
  const invNow = (): InvT => {
    const a = s.assume.invention ?? s.invDefault ?? { science1: 0, science2: 0, encryption: 0 };
    return { science1: a.science1, science2: a.science2, encryption: a.encryption };
  };
  const loadPilotMax = (): void => {
    if (pilotMaxAsked || dead) return;
    pilotMaxAsked = true;
    void pilotsOf(c).then((m) => { pilotMax = m; if (!dead && drawerOpen && !rbusy) drawSetup(); }, () => undefined);
  };
  /** The one apply path: `mutate` changes the draft and returns what puts it back; the plan is made again; a plan that fails puts the old value back and says so. */
  const reApply = async (mutate: () => () => void, readAgain = false): Promise<void> => {
    if (rbusy || state !== 'ok' || dead) return;
    rbusy = true; planErr = '';
    drawSetup();
    const back = mutate();
    // Create waits for the plan of this change (`blocked`); the foot says so at once.
    c.changed();
    try {
      if (readAgain) await liveAfterRead(c, leave.signal, deps.reviewFirstMs ?? REVIEW_FIRST_MS);
      await drawPlan();
    } catch (e) {
      back();
      planErr = errText(e);
      try { await drawPlan(); } catch (e2) { rbusy = false; fail(e2); c.changed(); return; }
    } finally { rbusy = false; }
    if (dead) return;
    drawSetup();
    c.changed();
    if (!useSkills()) checkLate();
  };
  const setBasis = (next: StoredBasisV2): (() => void) => {
    const prev = s.basis === null ? null : structuredClone(s.basis);
    s.basis = next;
    return () => { s.basis = prev; };
  };
  const rSide = (side: 'sell' | 'buy'): void => {
    if (side === sideOf() || rbusy) { drawSetup(); return; }
    const held = s.basis === null ? undefined : structuredClone(s.basis);
    const made = (held === undefined ? undefined : withSide(held, side)) as StoredBasisV2 | undefined;
    const next: StoredBasisV2 = made === undefined || made.v !== 2 ? { v: 2, side, hub: hubKey, from: { side: false, home: true, haul: true } } : { ...made, from: { ...made.from, side: false } };
    // The other side prices everything anew: what failed is asked again, as on entering Review.
    void reApply(() => setBasis(next), true);
  };
  const rHaul = (): void => {
    const r = typedHaul(haulTyped);
    const cur = s.basis;
    if (r === null || cur === null || rbusy || sameJson(r.haul ?? null, cur.haul ?? null)) return;
    haulTyped.clear();
    const next: StoredBasisV2 = structuredClone(cur);
    next.from = { ...cur.from, haul: false };
    if (r.haul === undefined) delete next.haul; else next.haul = { ...r.haul };
    void reApply(() => setBasis(next));
  };
  const rHome = (home: MyMarket | null): void => {
    const cur = s.basis;
    if (cur === null || rbusy || sameJson(cur.home ?? null, home)) return;
    const next: StoredBasisV2 = structuredClone(cur);
    next.from = { ...cur.from, home: false };
    if (home === null) delete next.home; else next.home = structuredClone(home);
    void reApply(() => setBasis(next));
  };
  const rSlot = (id: number, kind: 'reactions' | 'manufacturing' | 'science', text: string, cell: HTMLInputElement): void => {
    const key = `${id}:${kind}`;
    slotTyped.set(key, text);
    if (slotBad(text)) { cell.setAttribute('aria-invalid', 'true'); return; }
    cell.removeAttribute('aria-invalid');
    if (rbusy) return;
    slotTyped.delete(key);
    const t = text.trim();
    const before = s.assume.slotLimits?.[String(id)]?.[kind];
    if ((t === '' ? undefined : Number(t)) === before) { cell.value = before === undefined ? '' : String(before); return; }
    const limits: SlotLimits = structuredClone(s.assume.slotLimits ?? {});
    const mine = (limits[String(id)] ??= {});
    if (t === '') delete mine[kind]; else mine[kind] = Number(t);
    if (Object.keys(mine).length === 0) delete limits[String(id)];
    const prevLimits = s.assume.slotLimits === undefined ? undefined : structuredClone(s.assume.slotLimits), prevFrom = s.assume.fromSlots;
    const put = (l: SlotLimits | undefined, from: boolean): void => { const a = { ...s.assume, fromSlots: from }; if (l === undefined) delete a.slotLimits; else a.slotLimits = l; s.assume = a; };
    void reApply(() => { put(Object.keys(limits).length === 0 ? undefined : limits, false); return () => put(prevLimits, prevFrom); });
  };
  const rInv = (i: number, text: string, cell: HTMLInputElement): void => {
    const key = `inv:${i}`;
    invTyped.set(key, text);
    if (invBad(text)) { cell.setAttribute('aria-invalid', 'true'); return; }
    if (rbusy) return;
    invTyped.delete(key);
    const before = invNow();
    const value = Number(text.trim());
    if (before[INV_KEYS[i]!] === value) { cell.value = String(value); cell.removeAttribute('aria-invalid'); return; }
    const prev = s.assume.invention === undefined ? undefined : { ...s.assume.invention };
    const put = (v: Assume['invention']): void => { const a = { ...s.assume }; if (v === undefined) delete a.invention; else a.invention = v; s.assume = a; };
    void reApply(() => { put({ ...before, [INV_KEYS[i]!]: value, fromSkills: false }); return () => put(prev); });
  };
  /** The setup line and Prices row (after the summary) and, while it is open, the drawer (the last block of the page). */
  const drawSetup = (): void => {
    if (dead) return;
    const w = widthOf(body.clientWidth);
    setupHost.setAttribute('data-w', w); drawerHost.setAttribute('data-w', w);
    const homeNow = s.basis?.home ?? null;
    const top: HTMLElement[] = [
      setupLine({ pilots: pooled(c).map(pilotName), facilities: facilityPlaces(s).map((x) => x.name), side: sideOf(), hub: hubName, home: homeNow === null ? null : nameOf(homeNow), onChange: () => { c.go?.(2); } }),
      pricesRow({ side: sideOf(), hub: hubName, open: drawerOpen, onSide: rSide,
        onOpen: () => { drawerOpen = !drawerOpen; if (drawerOpen) loadPilotMax(); else invTyped.clear(); drawSetup(); } }),
    ];
    if (planErr !== '') { const e = el('p', { cls: 'in-err', t: 'msg-error', text: planErr }); e.setAttribute('role', 'alert'); top.push(e); }
    setupHost.replaceChildren(...top);
    if (!drawerOpen) { drawerHost.replaceChildren(); return; }
    const cand = homeNow ?? readDefaults(deps.store)?.market ?? null;
    const v2 = s.basis !== null;
    const pilots: SlotPilotOpts[] = pooled(c).map((id) => ({ id, name: pilotName(id), max: pilotMax?.get(id)?.total ?? null }));
    const haulNow = JSON.stringify(s.basis?.haul ?? null);
    if (haulNow !== haulDrawn) { haulTyped.clear(); haulDrawn = haulNow; }
    const drawer = drawerView({
      haul: s.basis?.haul, haulTyped, onHaul: rHaul,
      pilots, limits: s.assume.slotLimits ?? {}, slotTyped, onSlot: rSlot,
      homeName: cand === null ? null : nameOf(cand), homeUsed: homeNow !== null,
      onHomeUse: (use) => { if (!use) rHome(null); else if (cand !== null) rHome(cand); },
      homeStructure: homeNow?.kind === 'structure' ? homeNow.name : '',
      // The structure picker lives on Build or buy; here the field only shows the Home, and the pointer says where to change it.
      onHomeStructure: () => undefined, homeReadOnly: 'Change the home structure on Build or buy',
      homePicker: [], formulas: reviewFormulas,
      ...(s.invents === true ? { inv: { levels: invNow(), typed: invTyped, fromDefaults: s.assume.invention === undefined || s.assume.invention.fromSkills, onCommit: rInv } } : {}),
      fromDefaults: { haul: s.basis?.from.haul !== false, slots: s.assume.fromSlots, home: s.basis?.from.home !== false },
      onClose: () => { drawerOpen = false; invTyped.clear(); drawSetup(); },
      disabled: rbusy, noBasis: !v2,
    });
    const wrap = el('div');
    wrap.setAttribute('data-id', 'drawer');
    wrap.append(drawer);
    redrawDrawer(drawerHost, () => drawerHost.replaceChildren(wrap));
  };
  const busy = el('div', { cls: 'in-prog', t: 'msg-loading' });
  busy.append(el('i'));
  // While the plan waits for hub depth, the cells it waits for are counted above Planning, as Build or buy does.
  const loadHost = el('div');
  body.replaceChildren(heading, summary(), ...storeMsg(), loadHost, msg(LOADING, 'plan-state', 'Planning', 'Walking the blueprint tree…', busy));

  void (async () => {
    try {
      // Entering Review drops the live read, so hub depth that expired since Build is read again here. The plan waits for that read and for the cells another
      // read is still fetching (at most deps.marketTimeoutMs) and is read at the new epoch, or Review would show stale numbers and never plan
      // again; a read that does not land in time leaves its cells to the pending and failed lines below. My market is not waited for: the plan is priced at the hub.
      const lv0 = await liveOf(c, false);
      // Hub depth that expired since Build or buy is read again by liveAfterRead below (or, when its read is already out, waited for); the block counts only the hub's expired depth, my market's cells are not waited for.
      const hubWait = expiredHub(c, lv0.typeIds, true);
      if (dead) return;
      let offLoad: (() => void) | undefined;
      if (hubWait.length > 0) {
        const drawLoad = (): void => { if (!dead) loadHost.replaceChildren(...waitProgress(c, hubWait)); };
        drawLoad();
        offLoad = deps.prices.on?.call(deps.prices, drawLoad);
        if (offLoad !== undefined) offs.push(offLoad);
      }
      try { await liveAfterRead(c, leave.signal, deps.reviewFirstMs ?? REVIEW_FIRST_MS, true); } finally {
        if (offLoad !== undefined) { offLoad(); const i = offs.indexOf(offLoad); if (i >= 0) offs.splice(i, 1); }
      }
      if (dead) return;
      await drawPlan();
    } catch (e) {
      fail(e);
    }
    c.changed();
  })();
  function fail(e: unknown): void {
    if (dead) return;
    state = 'fail';
    // No facility changes a plan's size: the message itself says what to do.
    body.replaceChildren(heading, summary(), ...storeMsg(), e instanceof PlanSizeError ? msg('error', 'msg-error', planErrTitle(e, 'Plan failed'), errText(e)) : msg('error', 'msg-error', 'Plan failed', `${sentence(errText(e))} Edit the facility, then plan again.`,
      btn('edit-facility', 'Edit facility', { on: () => c.go?.(2) })));
  }
  // The hub books of the plan on screen, and its Home books (homeSince). A book is out while it is read and the plan has no depth for it; it has moved when it landed or
  // failed after the plan was priced. Once none is out and one has moved, Review is planned once more at a new price epoch and drawn again.
  const bookOut = (t: number): boolean => { const x = deps.prices.cell?.(t); return x?.pending === true && x.state !== 'depth'; };
  /** The order books of `plan`, those of a second Home market beside the hub's, and how many of them are out. */
  const booksLeft = (plan: FPlan): { out: number; of: number } => {
    const own = pricedFrom(plan)?.pin.live.ownPrices ?? {};
    const home = [...homeBooks(c, plan.typeIds.filter((t) => !Object.hasOwn(own, String(t)))).values()];
    return { out: plan.typeIds.filter(bookOut).length + home.filter((x) => x.pending).length, of: plan.typeIds.filter((t) => deps.prices.cell?.(t) !== undefined).length + home.length };
  };
  const bookMoved = (plan: FPlan, failed: boolean) => (t: number): boolean => {
    const x = deps.prices.cell?.(t), from = pricedFrom(plan);
    if (x === undefined || from === undefined) return false;
    const was = from.cells.get(t);
    return (x.state === 'depth' && was?.state !== 'depth') || x.depth?.fetchedAt !== was?.depth?.fetchedAt || (failed && x.error?.at !== was?.error?.at) || (x.depthReason === 'depth_too_large') !== (was?.depthReason === 'depth_too_large');
  };
  /** Each drawing starts it for its own plan, in place of the last one; it ends when it fires, when nothing is left to wait for, and with the step. */
  function watchLate(plan: FPlan, tiles: HTMLElement): void {
    endLate();
    // The mark of Build or buy, right after the total: on while a book is out, until the drawing that has them all (or the last one failed), and
    // while a volume the plan hauls with is not read, also when that read failed; it comes back when a book gets old with the page open.
    const mark = estimateChipRow(volumesLate(c, plan));
    let waiting = false;
    /** `on`: something is out. Without it the mark stays for old books alone. */
    const showMark = (on: boolean): void => {
      waiting = on;
      const old = booksOld(c, plan);
      if (!on && !old) { mark.remove(); return; }
      if (old) (mark.childNodes[0] as HTMLElement).setAttribute('title', OLD_REVIEW); else (mark.childNodes[0] as HTMLElement).removeAttribute('title');
      setText(mark.childNodes[0]!, on ? estimateText(volumesLate(c, plan), booksLeft(plan)) : OLD_BOOKS);
      if (mark.parentNode === null && tiles.parentNode === body) body.insertBefore(mark, tiles.nextSibling);
    };
    endAge();
    endAge = whenBooksOld(c, plan, () => { showMark(waiting); drawBasis(deps.clock.now()); });
    let off: (() => void) | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    endLate = () => { off?.(); clearTimeout(timer); endLate = checkLate = () => undefined; };
    const check = (last: boolean): void => {
      clearTimeout(timer);
      // A change being planned draws first and checks again: its plan may still have been priced before the books landed.
      if (dead || rbusy || state !== 'ok') return;
      const home = homeSince(c, plan), late = volumesLate(c, plan);
      const waits = homeWaits(home.out, home.held) || plan.typeIds.some(bookOut);
      const landed = home.landed || plan.typeIds.some(bookMoved(plan, false)), moved = home.moved || plan.typeIds.some(bookMoved(plan, true));
      const volumesLanded = pricedFrom(plan)?.pin.volumeVer !== s.volumeVer;
      const listen = (): void => {
        if (off !== undefined) return;
        const offs = [deps.prices.on?.call(deps.prices, checkLate), deps.structures?.on(checkLate)];
        off = () => { for (const x of offs) x?.(); };
        // A structure read that is dropped (the characters changed) tells no listener, nor does a volume.
        void s.homeRead?.then(() => checkLate());
        void s.volumeRead?.then(() => checkLate());
      };
      // Late Home books: the mark goes, and what landed meanwhile is drawn now.
      if (waits || (home.out && !landed && !volumesLanded)) { showMark(waits || late); listen(); return; }
      if (!moved && !volumesLanded) {
        // Volumes alone may take long, so a book that lands meanwhile is not kept waiting for them.
        if (late && s.volumeRead !== null) { showMark(true); listen(); return; }
        // Between a type's estimate and the start of its book nothing is pending for a moment, so an end without news is asked for twice.
        if (last) { showMark(late); endLate(); } else timer = setTimeout(() => check(true), 0);
        return;
      }
      endLate();
      // Volumes alone are planned with in the same price epoch: a new one would ask again for those without an answer.
      if (moved) {
        nextPriceEpoch(c);
        // Failures alone ask nothing again: with ESI down each drawing would find failed types that are due, wait for them, and draw once more without end.
        if (!landed || home.out) keepHomeFailures(c, plan.typeIds);
      }
      void drawPlan(landed).catch(fail).then(() => { if (!dead) c.changed(); });
    };
    checkLate = () => check(false);
    if (!useSkills()) checkLate();
  }
  /**
   * Draws Review from a new plan. When the last plan had no jobs or was partial, its reasons go with it, and until this plan has drawn Create stays off
   * (`replans`): clearing the reasons alone would turn Create on while the engine is still asked, and a click would plan again and store no job.
   * Two can run at once (landed books, then a change); only the newest draws, and only its error counts. `askFailed`: the buy table asks
   * the prices whose last read failed again, and my market.
   */
  async function drawPlan(askFailed = true): Promise<void> {
    const my = ++drawing;
    try { await drawPlanAs(my, askFailed); } catch (e) { if (my === drawing) throw e; }
  }
  async function drawPlanAs(my: number, askFailed: boolean): Promise<void> {
    const again = zeroWhy !== null || partialWhy !== null || capWhy !== null;
    if (!again) { await drawPlanNow(my, askFailed); return; }
    try {
      replans++;
      zeroWhy = null; partialWhy = null; capWhy = null; c.changed();
      await drawPlanNow(my, askFailed);
    } finally { replans--; if (!dead) c.changed(); }
  }
  async function drawPlanNow(my: number, askFailed: boolean): Promise<void> {
    const plan = await fullPlan(c);
    const info = await labelsOf(c);
    info.labels = await withPlanLabels(c, info.labels, plan);
    const targets = targetsOf(s)!;
    const bm = await bpModel(c, targets);
    const nodeOf = new Map((await planNodes(c, targets)).map((n) => [n.key, n] as const));
    if (dead || my !== drawing) return;
    reviewFormulas = plan.formulas;
    // A second draw  replaces the first: the subscriptions and the market control of the old view go with it.
    for (const off of offs.splice(0)) off();
    market?.dispose(); market = null;
    state = 'ok';
    const kids: HTMLElement[] = [heading, summary(), setupHost, ...storeMsg()];
    // A node the engine could not plan is named, with the way back to Where; its stage is counted nowhere.
    const blockedAt = plan.blocked.map((b) => ({ ...b, stage: info.labels.get(b.typeId)?.stage ?? null, name: info.labels.get(b.typeId)?.name ?? `Type ${b.typeId}` }));
    const stageName = (b: { stage: Stage | null }): string => (b.stage === null ? 'A step' : STAGE_NAME[b.stage]);
    /** A stage name inside a sentence: 'A step' loses its capital. */
    const midName = (b: { stage: Stage | null }): string => (b.stage === null ? 'a step' : STAGE_NAME[b.stage]);
    const blockedStages = [...new Set(blockedAt.map(midName))];
    const notCounted = blockedStages.length === 0 ? null : `Not counted while ${blockedStages.join(' and ')} ${blockedStages.length === 1 ? 'is' : 'are'} blocked.`;
    zeroWhy = plan.jobCount > 0 ? null : blockedAt.length > 0 ? `The plan builds nothing: ${stageName(blockedAt[0]!)} (${blockedAt[0]!.name}) is blocked.` : 'The plan builds nothing.';
    const allPlacement = blockedAt.every((b) => PLACEMENT_CODES.has(b.code));
    // The cap is the project's own (fullPlan planned with it); Review never changes it.
    capWhy = plan.capTotal !== null ? planJobsText(capName(s.assume.longestJobS), plan.capTotal.jobs ?? undefined) : null;
    partialWhy = plan.jobCount > 0 && blockedAt.length > 0 ? `Creates a project for the parts; ${blockedStages.join(' and ')} stays blocked${allPlacement ? ' until its place can build it' : ''}.` : null;
    // One message per stage and code, in the order the engine named them: a stage with thirty blocked reactions says so once, with the first named.
    const groups: Array<{ first: (typeof blockedAt)[number]; n: number }> = [];
    for (const b of blockedAt) {
      const g = groups.find((x) => x.first.stage === b.stage && x.first.code === b.code);
      if (g === undefined) groups.push({ first: b, n: 1 }); else g.n++;
    }
    kids.push(...groups.map(({ first: b, n }) => {
      const many = n > 1;
      const title = `${stageName(b)} (${b.name}${many ? ` and ${n - 1} more` : ''}) is blocked`;
      // Only a placement block is fixed in Where; the other codes (a job limit, a cycle, an unreachable confidence) name the cause and nothing more.
      if (!PLACEMENT_CODES.has(b.code)) return msg('warn', 'blocked-step', title, `${b.text}.`);
      const sotiyo = b.code === 'supercap_requires_sotiyo';
      const lead = sotiyo ? (many ? 'Titans or supercarriers need a Sotiyo in null security space. ' : 'A titan or supercarrier needs a Sotiyo in null security space. ') : `${many ? LABELS_MANY[b.code] ?? b.text : b.text}. `;
      const tail = plan.jobCount === 0
        ? (sotiyo ? (many ? 'Nothing else is planned until they have one; pick a null-sec Sotiyo for them in Where.' : 'Nothing else is planned until it has one; pick a null-sec Sotiyo for it in Where.') : many ? 'Nothing else is planned until they have a place that can build them; pick one in Where.' : 'Nothing else is planned until it has a place that can build it; pick one in Where.')
        : (sotiyo ? (many ? 'Their parts are planned; pick a null-sec Sotiyo for the hulls in Where.' : 'Its parts are planned; pick a null-sec Sotiyo for the hull in Where.') : many ? 'Their parts are planned; pick a place that can build them in Where.' : 'Its parts are planned; pick a place that can build it in Where.');
      return msg('warn', 'blocked-step', title, lead + tail, btn('edit-places', 'Edit places', { on: () => c.go?.(2) }));
    }));
    const tiles = el('div', { cls: 'in-tiles', t: 'review-summary' });
    const tile = (l: string, v: string, full?: bigint | null, why?: string | null): HTMLElement => {
      const x = el('div', { cls: 'in-tile' }); const big = el('span', { cls: 'in-big', text: v });
      x.append(el('span', { cls: 'in-lab', text: l }), iskCell(big, full ?? null));
      if (why !== null && why !== undefined) big.setAttribute('title', why);
      return x;
    };
    const off = notCounted !== null;
    // What the total leaves out about formulas, in the words Build or buy uses (formulaNotes).
    tiles.append(tile('Jobs', String(plan.jobCount)), tile('Cost after stock', off ? '—' : iskShortH(totalWithHaul(plan)), off ? null : totalWithHaul(plan), notCounted),
      tile('Fees (included)', off ? '—' : iskShortH(plan.cost?.fees ?? null), off ? null : plan.cost?.fees ?? null, notCounted), tile('Done in', plan.jobCount === 0 ? '—' : lengthText(endOf(plan)), null, blockedStages.length === 0 || plan.jobCount === 0 ? null : `The blocked ${blockedStages.join(' and ')} ${blockedStages.length === 1 ? 'is' : 'are'} not counted.`));
    const hl = plan.haul;
    if (hl !== null) {
      const m3 = (hl.m3E4 + 9999n) / 10000n;
      const wide = el('div', { cls: 'in-tile ind-tile-wide', t: 'haul-tile' });
      wide.append(el('span', { cls: 'in-lab', text: 'Hauling' }), el('span', { cls: 'in-big', text: `${counted(hl.contracts, 'contract', undefined, grp(String(hl.contracts)))} · ${grp(String(m3))} m³` }), el('span', { cls: 'ind-sub', text: 'Included in the prices above' }));
      if (hl.topUp > 0n) wide.append(el('span', { cls: 'ind-sub', t: 'haul-topup', text: `Minimum reward top-up +${iskShortH(hl.topUp)}` }));
      tiles.append(wide);
    }
    const unhauled = hl === null ? unhauledText(plan, hubName) : null;
    if (unhauled !== null) kids.push(msg('warn', 'haul-off-notice', 'Hauling not included', unhauled));
    kids.push(tiles);
    for (const note of formulaNotes(plan)) kids.push(el('p', { cls: 'in-note', text: note }));
    kids.push(el('p', { cls: 'in-note', t: 'plan-state', text: plan.jobCount === 0 && blockedAt.length > 0
      ? `No jobs planned; ${counted(blockedAt.length, 'step')} ${blockedAt.length === 1 ? 'is' : 'are'} blocked.`
      : `${counted(plan.jobCount, 'job')}, ${counted(plan.nodes.length, 'step')}. ${timesText(plan.jobs)}` }));
    // The plan is priced at its basis (sell, unless the project says buy); B and M are comparison. A restored draft or project that was stored at another basis opens at sell and says so once.
    const basisNow = basisText(plan, hubName, s.basis?.side === 'buy' ? 'buy' : 'sell');
    const basisLine = el('p', { cls: 'in-note', t: 'price-basis-line' });
    // The total of Build or buy was moved by the prices read on the way here. Once these are old too the line says only that.
    const moved = s.paid === null ? null : moveText(priceMove(c, s.paid, plan));
    const movedLine = moved === null ? '' : moved === '' ? ' Newer prices were read.' : ` Newer prices: ${moved}.`;
    drawBasis = (now) => { const old = booksOld(c, plan); setText(basisLine, `${pricedText(c, plan, basisNow, now)}${old ? '' : movedLine}`); if (old) basisLine.setAttribute('data-k', 'warn'); else basisLine.removeAttribute('data-k'); };
    kids.push(aging(basisLine, deps.clock.now(), drawBasis));
    if (s.oldBasis !== null) {
      const was = s.oldBasis.side === 'buy' ? `${HUB_NAMES[s.oldBasis.hub].split(' ')[0]!} buy` : myMarketName({ getMarket: () => s.oldBasis?.market ?? null }, s.oldBasis.hub);
      const oldLine = el('p', { cls: 'in-note', t: 'old-basis-line', text: `This project was priced at ${was}; the new plan is priced at ${basisNow}.` });
      oldLine.setAttribute('data-k', 'warn');
      kids.push(oldLine);
    }
    // Only a placement block changes with the place; a job limit or a cycle does not, so it gets no promise (the tiles name the stage already).
    if (off && plan.jobCount > 0 && allPlacement) kids.push(el('p', { cls: 'in-note', t: 'blocked-amounts', text: `Amounts for ${blockedStages.join(' and ')} follow ${blockedStages.length === 1 ? 'its' : 'their'} place; they change when you pick one that can build ${blockedStages.length === 1 ? 'it' : 'them'}.` }));
    const heads = ['Stage', 'Jobs', 'Duration'];
    // The stage's time as Build or buy's "Build time" shows it; the work of its jobs is in the hover.
    const stageTime = (jobs: readonly FJob[]): HTMLElement => {
      const span = spanOf(jobs)!;
      const cell = el('span', { cls: 'in-mono', text: dayText(span.sec) });
      cell.setAttribute('title', `First job start to last job end of the stage: ${dayText(span.sec)}; ${counted(jobs.length, 'job')}, ${dayText(span.work)} of work`);
      return cell;
    };
    const rows: HTMLElement[] = [];
    // A copy or invention job names a blueprint, which has no stage label: its own stage counts, so the rows add up to the jobs tile. Copy has its own row.
    const copies = plan.jobs.filter((j) => j.activity === 5);
    if (copies.length > 0) rows.push(row('in-w7', 'review-stage', `r${rows.length}`, heads, [el('span', { cls: 'in-name', text: 'Copying' }), el('span', { cls: 'in-mono in-num', text: String(copies.length) }), stageTime(copies)]));
    for (const st of STAGES) {
      const jobs = plan.jobs.filter((j) => j.activity !== 5 && (info.labels.get(j.typeId)?.stage ?? j.stage) === st);
      if (blockedAt.some((b) => b.stage === st)) {
        // A blocked node leaves its own step out, not the stage's other jobs: those keep their count and time beside the chip.
        const third = el('span');
        if (jobs.length > 0) third.append(stageTime(jobs), document.createTextNode(' '));
        third.append(chip('stage-state', 'blocked', 'Blocked'));
        rows.push(row('in-w7', 'review-stage', `r${rows.length}`, heads, [el('span', { cls: 'in-name', text: STAGE_NAME[st] }), el('span', { cls: 'in-mono in-num', text: jobs.length > 0 ? String(jobs.length) : '—' }), third]));
        continue;
      }
      if (jobs.length === 0) continue;
      rows.push(row('in-w7', 'review-stage', `r${rows.length}`, heads, [el('span', { cls: 'in-name', text: STAGE_NAME[st] }),
        el('span', { cls: 'in-mono in-num', text: String(jobs.length) }), stageTime(jobs)]));
    }
    kids.push(table('in-w7', heads, rows, [1]));
    // The formulas the total charges are bought like the materials, one of each; one with no price is not in the total, and its note above says so.
    const charged = (plan.formulas?.lines ?? []).filter((l) => l.cost !== null);
    const buys = [...plan.buy, ...charged.map((l) => ({ typeId: l.typeId, quantity: 1 }))];
    if (buys.length > 0) kids.push(...buyTable(buys, new Map(charged.map((l) => [l.typeId, l.name] as const)), info.labels, plan.haul, askFailed));
    const checks = el('div', { cls: 'in-wchips' });
    let nChecks = 0;
    const shown: { assumed: HTMLElement | null; outside: HTMLElement | null } = { assumed: null, outside: null };
    const addCheck = (text: string): void => {
      const k = chip('review-check', 'warn', '');
      checks.append(aging(k, deps.clock.now(), (at) => setText(k, agedText(text, at, agoText))));
      nChecks++;
    };
    // A names toggle works in place (no new plan, so the price subscription and the focus stay): it flips its closure flag, then sets its own text and
    // aria-expanded and adds or removes its list. The flags live in stepReview, so a later draw keeps them.
    const addMore = (t: string, open: () => boolean, set: (v: boolean) => void, listT: string, names: string, ref: () => ChildNode | null): void => {
      const more = el('button', { cls: 'in-link', t, text: open() ? 'Hide names' : 'Show names' });
      more.setAttribute('type', 'button');
      more.setAttribute('aria-expanded', open() ? 'true' : 'false');
      const list = (): HTMLElement => el('p', { cls: 'in-note', t: listT, text: names });
      let node: HTMLElement | null = open() ? list() : null;
      const mine = t === 'assumed-more' ? 'assumed' : 'outside';
      shown[mine] = node;
      more.addEventListener('click', () => {
        set(!open());
        more.textContent = open() ? 'Hide names' : 'Show names';
        more.setAttribute('aria-expanded', open() ? 'true' : 'false');
        if (node !== null) { node.remove(); node = null; } else { node = list(); checks.parentNode?.insertBefore(node, ref()); }
        shown[mine] = node;
      });
      checks.append(more);
    };
    // The target's own blueprint keeps its chip; the others are one summary chip with the names behind a link (the not-needed pattern).
    const nodesOf = (id: number): PlanNode[] => (s.bpNodes.get(id) ?? []).flatMap((k) => nodeOf.get(k) ?? []);
    const others: Array<{ name: string; formula: boolean; me: string; te: string }> = [];
    for (const id of s.assumedIds) {
      const a = s.assumed.get(id);
      if (a === undefined) continue;
      const name = bm.list.find((x) => x.id === id)?.name ?? `Blueprint ${id}`;
      const ns = nodesOf(id);
      if (ns.some((n) => targets.some((t) => t.typeId === n.typeId))) addCheck(`${name} assumed: ME ${a.me} / TE ${a.te}`);
      else others.push({ name, formula: ns.some((n) => n.activity === 11), me: a.me, te: a.te });
    }
    const forms = others.filter((o) => o.formula).length;
    const bps = others.filter((o) => !o.formula);
    if (others.length > 0) {
      const same = bps.every((o) => o.me === bps[0]!.me && o.te === bps[0]!.te);
      const at = same ? `ME ${bps[0]?.me} / TE ${bps[0]?.te}` : 'the ME / TE set in Blueprints';
      addCheck(bps.length === 0 ? `${counted(forms, 'reaction formula')} you do not own ${forms === 1 ? 'is' : 'are'} assumed`
        : forms === 0 ? `${counted(bps.length, 'blueprint')} you do not own ${bps.length === 1 ? 'is' : 'are'} assumed at ${at}`
          : `${others.length} blueprints and formulas you do not own are assumed (blueprints at ${at})`);
      addMore('assumed-more', () => assumedOpen, (v) => { assumedOpen = v; }, 'assumed-list', others.map((o) => o.name).join(', '), () => checks.nextSibling);
    }
    if (s.places.length > 0) {
      const outside: Array<{ name: string; formula: boolean }> = [];
      for (const b of bm.list) {
        const rs = rowsFor(bm.av, b.id);
        if (rs.length > 0 && !rs.some((r) => s.places.includes(r.placeId))) outside.push({ name: b.name, formula: nodesOf(b.id).some((n) => n.activity === 11) });
      }
      if (outside.length === 1) addCheck(`${outside[0]!.name} is outside the places you ticked`);
      else if (outside.length > 1) {
        const nForms = outside.filter((o) => o.formula).length;
        const what = nForms === 0 ? `${counted(outside.length, 'blueprint')} you own are` : nForms === outside.length ? `${counted(outside.length, 'reaction formula')} you own are` : `${outside.length} blueprints and formulas you own are`;
        addCheck(`${what} outside the places you ticked`);
        // After assumed-list when that is open, else straight after the checks.
        addMore('outside-more', () => outsideOpen, (v) => { outsideOpen = v; }, 'outside-list', outside.map((o) => o.name).join(', '), () => (shown.assumed?.parentNode != null ? shown.assumed.nextSibling : checks.nextSibling));
      }
    }
    // The plan runs on a blueprint owned elsewhere as if its runs had no limit, so copies that hold fewer are said here (the engine says it of those at a ticked place).
    const short = bm.list.filter((b) => {
      if (b.formula || s.assumedIds.includes(b.id) || plan.nodes.some((n) => n.kind === 'invention' && n.typeId === b.id)) return false;
      const held = copyRunsOf(outsideRows(s, bm, b.id), b.id);
      const keys = s.bpNodes.get(b.id) ?? [];
      return held !== null && plan.nodes.reduce((sum, n) => sum + (n.activity === 1 && keys.includes(n.key) ? n.runs ?? 0 : 0), 0) > held;
    });
    if (short.length > 0) addCheck(`Your copies of ${short.length === 1 ? short[0]!.name : `${short.length} blueprints`} have too few runs; the rest are planned at the same ME / TE`);
    const blockedTexts = new Set(plan.blocked.map((b) => b.text));
    for (const w of plan.warnings) if (!blockedTexts.has(w) && !plan.internal.includes(w)) addCheck(w);
    for (const w of plan.checks) addCheck(w);
    const checksAt = kids.length;
    if (nChecks > 0) kids.push(checks);
    if (shown.assumed !== null) kids.push(shown.assumed);
    if (shown.outside !== null) kids.push(shown.outside);
    const slots = await slotSections(plan, info.labels);
    if (dead || my !== drawing) return;
    // Drawn last, so the line on screen follows its own plan until this one replaces it. It may appear later: the checks then come where they would be.
    const homeChip = homeSays.draw(plan);
    checks.append(...homeChip);
    if (nChecks === 0 && homeChip.length > 0) kids.splice(checksAt, 0, checks);
    placeHome = (x) => { checks.append(x); if (checks.parentNode === null) body.insertBefore(checks, slots[0] ?? null); };
    kids.push(...slots);
    kids.push(drawerHost);
    // The books may land while the user is in the Assumptions drawer.
    redrawDrawer(drawerHost, () => { drawSetup(); body.replaceChildren(...kids); });
    onScreen = plan;
    books.watch();
    watchLate(plan, tiles);
  }
  /**
   * The slot timeline (By pilot or By item) and the start list, after the checks (board Review frame). The pilots are the pool's, with the slot
   * counts the Who step shows; a pilot read that fails leaves the lane to the jobs' own members. An official install cannot read running jobs: the same
   * notice as the Who step says so above the lane.
   */
  async function slotSections(plan: FPlan, labels: ReadonlyMap<number, Label>): Promise<HTMLElement[]> {
    const read = await pilotsOf(c).catch(() => new Map<number, PilotRead>());
    const inPool = new Set(pooled(c));
    const pilots = deps.characters.filter((ch) => inPool.has(ch.id) && read.has(ch.id)).map((ch) => ({ id: ch.id, name: ch.name, slots: capSlots(read.get(ch.id)!.total, s.assume.slotLimits?.[String(ch.id)]), inGame: read.get(ch.id)!.total }));
    const names = new Map([...labels].flatMap(([id, l]) => (l.name === null ? [] : [[id, l.name] as const])));
    const lv = await liveOf(c).catch(() => null);
    const official = lv !== null && lv.jobsAvail !== null && !lv.jobsAvail.ok && lv.jobsAvail.state === 'not-official';
    const sl = el('div', { cls: 'in-m1' });
    sl.append(el('h3', { text: 'Slots' }));
    if (official) sl.append(msg('warn', 'official-state', 'Running jobs are unavailable', `${OFFICIAL} Industry cannot read your characters' running jobs from this install, so free slots cannot be counted.`));
    sl.append(slotLaneView({ plan, names, pilots, now: deps.clock.now(), by: slotsBy, onBy: (b) => { slotsBy = b; } }));
    return [sl, el('h3', { text: 'Start list' }), startListView({ plan, names, pilots })];
  }
  // A disabled Create says why in its title; while planning, the button label says it.
  const reason = (): string | null => {
    if (full()) return STORE_FULL_TEXT;
    if (state === 'fail') return 'The plan failed, so Create is off.';
    if (replans > 0 || rbusy) return null;
    return capWhy ?? zeroWhy;
  };
  const note = (): { t: string; text: string } | null => state !== 'ok' || replans > 0 || rbusy ? null : capWhy !== null ? { t: 'create-reason', text: capWhy } : zeroWhy !== null ? { t: 'create-reason', text: zeroWhy } : partialWhy !== null && !full() ? { t: 'partial-plan', text: partialWhy } : null;
  return { blocked: () => state !== 'ok' || full() || capWhy !== null || zeroWhy !== null || replans > 0 || rbusy, reason, note, busy: () => state === 'busy' || rbusy, shown: () => (rbusy || replans > 0 || state !== 'ok' ? null : onScreen), dispose: () => { dead = true; leave.abort(); offSkills?.(); endLate(); endAge(); books.stop(); clearTimeout(homeLate.timer); homeSays.stop(); market?.dispose(); for (const off of offs.splice(0)) off(); } };
}
