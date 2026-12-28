// The Tree view of one project, as the board plugin-industry-tree.html draws it: the plan's nodes in pre-order as rows (item, job, need,
// stock, make, the decision and a state taken from tracking), the scope, stage and search filters, a detail panel with the recipe and where the numbers
// come from, and at most 60 rows drawn at a time. The decision column is read-only here: no seam writes a decision yet, so Build, Buy and Stock show
// what the plan did and nothing recomputes. Reads come from the runner (plan, tracked jobs, ages) and Assets (whether stock can be read at all).
// Every hook, class and state is declared below; test/design.test.ts holds them against the board. No HTML strings.
import type { AssetsSource } from '../assets/client.js';
import type { UnavailableState } from '../assets/types.js';
import { engineStage } from '../plan/labels.js';
import type { Stage } from '../plan/labels.js';
import { STAGES } from '../store/stages.js';
import type { Store } from '../store/store.js';
import type { Runner } from '../track/runner.js';
import { el, icon } from './dom.js';
import { projNav } from './proj-nav.js';
import type { ProjPage } from './proj-nav.js';
import { legalFooter } from './legal.js';
import { agesBlock, fmtInt, list, num, officialNotice, pageNotice, rebaselineNotice, rec, str } from './m7.js';
import { btn, chip, msg, plainError, savedErrText as errText } from './wizard-steps.js';
import { warningText } from './wizard-plan.js';
import { IconLoader, bootIconPort, itemCell, kindVariant } from './item.js';
import type { ItemCellOptions } from './item.js';
import { placeOf } from './materials.js';
import { counted } from '../plural.js';

const IN_STOCK = ['in', 'stock'].join('-');   // the board's state id; written joined so it is not read as a class name
export const HOOKS = ['bar', 'back', 'tree-head', 'tree-count', 'filter-bar', 'scope-toggle', 'filter-chip', 'stage-chips', 'tree-search', 'tree-list', 'tree-header', 'tree-row',
  'row-toggle', 'row-below', 'row-need', 'row-stock', 'row-make', 'row-state', 'row-note', 'rig-note', 'decision', 'row-more', 'tree-footer', 'large-tree-note', 'tree-detail', 'detail-recipe',
  'detail-explain', 'detail-actions', 'detail-close', 'detail-materials', 'msg-loading', 'msg-empty', 'msg-error', 'msg-noshare', 'new-project', 'open-assets', 'retry',
  'replan-prompt', 'replan', 'change-priority', 'age-jobs', 'age-stock', 'age-combined', 'age-src', 'rebaseline-notice', 'rebaseline-dismiss', 'official-install', 'official-help', 'official-scope'];
export const CLASSES = ['in-bar', 'in-title', 'in-sub', 'in-tools', 'in-btn', 'in-body', 'in-th', 'in-th-row', 'in-fb', 'in-seg', 'in-input', 'in-grow', 'in-stages', 'in-stage',
  'in-rows', 'in-tree', 'in-cols', 'in-tr', 'in-head', 'in-row', 'in-row-main', 'in-it', 'in-ind', 'in-tg', 'in-tg-gap', 'in-name', 'in-cnt', 'in-dim', 'in-num', 'in-toggle',
  'in-chip', 'in-more', 'in-tree-foot', 'in-dtl', 'in-dtl-cols', 'in-lab', 'in-rcp', 'in-wchips', 'in-msg', 'in-sk', 'in-skel', 'in-ages', 'in-age', 'in-agesum', 'in-agesrc',
  'in-notice', 'in-nact', 'in-ms', 'in-ico', 'in-note', 'in-rn', 'in-hint'];
export const STATES = ['planned', 'blocked', 'ready-to-start', 'running', 'paused', 'ready', 'delivered', 'cancelled', 'done', 'skipped', 'to-buy', IN_STOCK];

type Runs = Pick<Runner, 'latest' | 'asks' | 'answer' | 'runOnce' | 'noticeSeen'>;
export interface TreeDeps {
  /** The clipboard write of the copy-name buttons; the default is `ui/item.ts`'s own. */
  copy?: (text: string) => boolean;
  runner: Runs;
  store: Pick<Store, 'getProjectIndex'>;
  projectId: string;
  nowMs: () => number;
  typeName?: (typeId: number) => string | undefined;
  /** Read once to learn whether stock can be read at all: "sharing-off" and "not-official" change what the view says. */
  assets: Pick<AssetsSource, 'places'>;
  /** The units of a type that higher-priority projects reserve, and their names in priority order; null when none. Boot wires it from the runner. */
  reserved?: (typeId: number) => { units: number; by: readonly string[] } | null;
  /** Asks for a new revision of the plan (the Re-plan button of the prompt). Absent: the prompt is not drawn. */
  onReplan?: () => void;
  /** Opens the priority editor of the Projects view for this project. Absent: no Change priority button. */
  onChangePriority?: (projectId: string) => void;
  onBack?: () => void;
  /** The project sub-nav: open another page of the same project. */
  onNav?: (to: ProjPage) => void;
  onShowMaterials?: () => void;
  onNewProject?: () => void;
  onOpenAssets?: () => void;
  onHelp?: () => void;
}
export interface TreeView { ready: Promise<void>; refresh(): Promise<void>; dispose(): void }

const PAGE = 60;
const STATE_TEXT: Record<string, string> = { planned: 'Planned', blocked: 'Blocked', 'ready-to-start': 'Materials ready', running: 'Running', paused: 'Paused', ready: 'Ready to deliver',
  delivered: 'Delivered', cancelled: 'Cancelled', done: 'Done (manual)', skipped: 'Skipped', 'to-buy': 'To buy', [IN_STOCK]: 'In stock' };
const STAGE_ID: Record<Stage | 'delivered', string> = { invention: 'invention', pi: 'pi', reactions: 'reactions', components: 'components', 'capital-components': 'capital',
  'hull-assembly': 'hull', delivered: 'delivered' };
const STAGE_TEXT: Record<Stage | 'delivered', string> = { invention: 'Invention', pi: 'PI', reactions: 'Reactions', components: 'Components', 'capital-components': 'Capital components',
  'hull-assembly': 'Hull assembly', delivered: 'Delivered' };
const JOB_TEXT: Record<string, string> = { manufacturing: 'Manufacture', reaction: 'Reaction', invention: 'Invention', copy: 'Copying', research: 'Research', schematic: 'Planet' };
const ACTIVE_ORDER = ['running', 'ready', 'paused', 'blocked', 'ready-to-start', 'planned'];
const ENDED = new Set(['delivered', 'done', 'skipped', 'cancelled']);

interface TNode {
  key: string; typeId: number; name: string | null; kind: string; depth: number; groupId: number | null; categoryId: number | null; stage: Stage | null;
  demand: number; stock: number; wip: number; runs: number; produced: number; surplus: number; jobIds: string[]; below: number;
}
type Filter = 'all' | 'open';

export function mountTree(root: HTMLElement, d: TreeDeps): TreeView {
  const foot = legalFooter(root);
  const st = {
    error: null as string | null, loaded: false, dismissed: false, notice: undefined as string | undefined, scope: 'all' as Filter, stage: null as string | null, q: '', sel: null as string | null,
    limit: PAGE, collapsed: new Set<string>(), stock: 'ok' as 'ok' | UnavailableState,
  };
  const search = el('input', { cls: 'in-input', t: 'tree-search' });
  search.setAttribute('placeholder', 'Search items');
  search.setAttribute('aria-label', 'Search items');
  search.addEventListener('input', () => { st.q = search.value; st.limit = PAGE; draw(); search.focus(); });
  const names = new Map<number, string>();   // pack names of the plan's own nodes, for the inputs a detail lists
  const nameOfType = (id: number): string => names.get(id) ?? d.typeName?.(id) ?? `Type ${id}`;
  const tn = (n: TNode): string => n.name ?? nameOfType(n.typeId);
  /** The plan's rig warnings by type, read in draw; a built node of that type carries them as its rig note. */
  let rigs = new Map<number, string>();

  // ---- the data ------------------------------------------------------------------------------------------------------------------------
  function nodesOf(res: Record<string, unknown>): TNode[] {
    const raw = list(rec(res.plan).nodes).map(rec);
    const out: TNode[] = raw.map((n) => ({
      key: str(n.key) ?? `${num(n.typeId) ?? 0}:${num(n.activity) ?? 0}`, typeId: num(n.typeId) ?? 0, name: str(n.name), kind: str(n.kind) ?? '', depth: num(n.depth) ?? 0,
      groupId: num(n.groupId) || null, categoryId: num(n.categoryId) || null, stage: engineStage(n), demand: num(n.demand) ?? 0, stock: num(n.stock) ?? 0, wip: num(n.wip) ?? 0, runs: num(n.runs) ?? 0,
      produced: num(n.produced) ?? 0, surplus: num(n.surplus) ?? 0, jobIds: list(n.jobIds).filter((x): x is string => typeof x === 'string'), below: 0,
    }));
    for (const n of out) if (n.name !== null) names.set(n.typeId, n.name);
    out.forEach((n, i) => { let k = 0; for (let j = i + 1; j < out.length && out[j]!.depth > n.depth; j++) k++; n.below = k; });
    return out;
  }
  const jobStates = (res: Record<string, unknown>): Map<string, string> => {
    const m = new Map<string, string>();
    for (const j of list(res.jobs).map(rec)) { const id = str(j.id), s = str(j.state); if (id !== null && s !== null) m.set(id, s); }
    return m;
  };
  function stateOf(n: TNode, js: Map<string, string>): string {
    if (n.jobIds.length === 0) return buyOf(n) > 0 ? 'to-buy' : IN_STOCK;
    const states = n.jobIds.map((id) => js.get(id) ?? 'planned');
    const active = states.filter((s) => !ENDED.has(s));
    if (active.length === 0) return states.some((s) => s === 'delivered' || s === 'done') ? 'delivered' : 'cancelled';
    return ACTIVE_ORDER.find((s) => active.includes(s)) ?? 'planned';
  }
  /** What a part with no jobs still buys: the demand less the stock and the running jobs that meet it (the engine's own netting). */
  function buyOf(n: TNode): number { return n.jobIds.length === 0 ? Math.max(0, n.demand - n.stock - n.wip) : 0; }

  // ---- the page ------------------------------------------------------------------------------------------------------------------------
  const bar = (): HTMLElement => {
    const b = el('div', { cls: 'in-bar', t: 'bar' });
    const tools = el('div', { cls: 'in-tools' });
    tools.append(btn('back', 'Projects', { ico: 'back', on: () => d.onBack?.() }));
    b.append(el('span', { cls: 'in-title', text: 'Industry' }), el('span', { cls: 'in-sub', text: 'Tree' }), tools);
    return b;
  };
  const loading = (): HTMLElement => {
    const sk = el('div', { cls: 'in-sk', t: 'msg-loading' });
    sk.setAttribute('aria-busy', 'true');
    for (let i = 0; i < 6; i++) sk.append(el('div', { cls: 'in-skel' }));
    return sk;
  };
  const retry = (): HTMLElement => btn('retry', 'Try again', { on: () => { void refresh(); } });

  const icons = new IconLoader(bootIconPort());
  let disposed = false;
  const item = (o: ItemCellOptions): HTMLSpanElement => itemCell(icons, d.copy === undefined ? o : { ...o, copy: d.copy });

  function head(res: Record<string, unknown>, nodes: TNode[]): HTMLElement {
    const entry = d.store.getProjectIndex().find((e) => e.id === d.projectId);
    const h = el('div', { cls: 'in-th', t: 'tree-head' });
    const title = el('h3', { text: `${entry?.name ?? 'Project'}${entry?.summary.qty === undefined ? '' : ` × ${entry.summary.qty}`} · revision ${entry?.headRev ?? num(res.rev) ?? 0}` });
    const goal = nodes.find((n) => n.depth === 0);
    h.append(goal === undefined ? title : item({ typeId: goal.typeId, name: tn(goal), variant: kindVariant(goal.kind), nameEl: title }));
    const row = el('div', { cls: 'in-th-row' });
    const leaves = nodes.filter((n) => n.below === 0).length;
    const depth = nodes.reduce((m, n) => Math.max(m, n.depth), 0);
    const pi = nodes.some((n) => n.kind === 'schematic') ? 'planned' : 'bought';
    const count = el('span', { cls: 'in-sub', t: 'tree-count', text: `${counted(nodes.length, 'step')}, ${counted(leaves, 'bought item')}` });
    count.setAttribute('title', `Planetary materials: ${pi}. Longest chain: ${counted(depth + 1, 'step')}.`);
    row.append(count);
    row.append(agesBlock(num(res.jobsAsOf) ?? 0, st.stock === 'ok' || st.stock === 'sharing-off' ? num(res.stockAsOf) ?? 0 : 0, d.nowMs()));
    h.append(row);
    return h;
  }

  function filterBar(counts: Map<string, number>, labels: Map<string, string>): HTMLElement {
    const fb = el('div', { cls: 'in-fb', t: 'filter-bar' });
    const seg = el('span', { cls: 'in-seg', t: 'scope-toggle' });
    for (const [id, label] of [['all', 'Everything'], ['open', 'Only open work']] as const) {
      const b = el('button', { t: 'filter-chip', text: label });
      b.setAttribute('data-id', id);
      b.setAttribute('aria-pressed', String(st.scope === id));
      b.addEventListener('click', () => { st.scope = id; st.limit = PAGE; draw(); });
      seg.append(b);
    }
    fb.append(seg, search, el('span', { cls: 'in-grow' }));
    const stages = el('div', { cls: 'in-stages', t: 'stage-chips' });
    for (const [id, n] of counts) {
      const b = el('button', { cls: 'in-stage', t: 'filter-chip' });
      b.setAttribute('data-id', `stage-${id}`);
      b.setAttribute('aria-pressed', String(st.stage === id));
      b.append(document.createTextNode(`${labels.get(id) ?? id} `), el('small', { text: String(n) }));
      b.addEventListener('click', () => { st.stage = st.stage === id ? null : id; st.limit = PAGE; draw(); });
      stages.append(b);
    }
    fb.append(stages);
    return fb;
  }

  /** Enter and Space press the focused control and must not reach the row; every other key goes on up. */
  const pressOnly = (e: Event): void => { const k = (e as KeyboardEvent).key; if (k === 'Enter' || k === ' ') e.stopPropagation(); };

  function decision(n: TNode, root0: boolean): HTMLElement {
    if (root0) { const g = el('span', { cls: 'in-dim', text: 'Goal' }); g.setAttribute('data-l', 'Decision'); return g; }
    const t = el('span', { cls: 'in-toggle', t: 'decision' });
    t.setAttribute('data-id', n.key);
    t.setAttribute('data-ro', '1');
    t.setAttribute('data-l', 'Decision');
    const build = n.jobIds.length > 0 || n.below > 0;
    // The pressed one agrees with the state chip (stateOf): jobs mean Build, a need still to buy means Buy, a need the stock meets means Stock.
    const chosen = n.jobIds.length > 0 ? 0 : buyOf(n) > 0 ? 1 : 2;
    for (const [i, label] of (build ? ['Build', 'Buy', 'Stock'] : ['Buy']).entries()) {
      const b = el('button', { text: label });
      b.setAttribute('data-id', label.toLowerCase());   // a redraw finds the same button again
      b.setAttribute('aria-pressed', String(build ? i === chosen : true));
      // Read-only: a click on a chip does nothing, and does not reach the row (which would open the detail panel).
      b.addEventListener('click', (e) => e.stopPropagation());
      b.addEventListener('keydown', pressOnly);
      t.append(b);
    }
    t.addEventListener('click', (e) => e.stopPropagation());   // nor a click in the gap between the buttons
    return t;
  }

  function row(n: TNode, depth: number, state: string, canStock: boolean): HTMLElement {
    const r = el('div', { cls: 'in-row', t: 'tree-row' });
    r.setAttribute('data-id', n.key);
    r.setAttribute('data-depth', String(depth));
    r.setAttribute('tabindex', '0');
    if (st.sel === n.key) r.setAttribute('aria-selected', 'true');
    const toggle = (): void => { st.sel = st.sel === n.key ? null : n.key; draw(); };
    r.addEventListener('click', toggle);
    r.addEventListener('keydown', (e) => { const k = (e as KeyboardEvent).key; if (k === 'Enter' || k === ' ') { e.preventDefault(); toggle(); } });
    const main = el('div', { cls: 'in-cols in-tr in-row-main' });
    const it = el('span', { cls: 'in-it' });
    it.append(el('span', { cls: 'in-ind' }));
    if (n.below > 0) {
      const open = !st.collapsed.has(n.key);
      const tg = el('button', { cls: 'in-tg', t: 'row-toggle' });
      tg.setAttribute('data-id', n.key);
      tg.setAttribute('aria-expanded', String(open));
      tg.setAttribute('aria-label', `${open ? 'Collapse' : 'Expand'} ${tn(n)}`);
      tg.append(icon('chev', 'in-ico'));
      tg.addEventListener('click', (e) => { e.stopPropagation(); if (open) st.collapsed.add(n.key); else st.collapsed.delete(n.key); draw(); });
      tg.addEventListener('keydown', pressOnly);
      it.append(tg);
    } else it.append(el('span', { cls: 'in-tg-gap' }));
    const name = el('span', { cls: 'in-name', text: tn(n) });
    name.setAttribute('title', tn(n));
    const cell = item({ typeId: n.typeId, name: tn(n), variant: kindVariant(n.kind), nameEl: name });
    cell.addEventListener('keydown', pressOnly); // Enter and Space press the copy button; they do not open the row
    it.append(cell);
    if (n.below > 0) { const c = el('span', { cls: 'in-cnt', t: 'row-below', text: `+${n.below}` }); c.setAttribute('title', `${counted(n.below, 'step')} below`); it.append(c); }
    main.append(it);
    const job = el('span', { cls: 'in-dim', text: n.jobIds.length > 0 || n.kind === 'schematic' ? JOB_TEXT[n.kind] ?? '—' : '—' });
    job.setAttribute('data-l', 'Job');
    const need = el('span', { cls: 'in-num', t: 'row-need', text: fmtInt(n.demand) });
    need.setAttribute('data-l', 'Need');
    const stock = el('span', { cls: 'in-num', t: 'row-stock', text: canStock ? fmtInt(n.stock) : '—' });
    stock.setAttribute('data-l', 'Stock');
    const buy = buyOf(n);
    const makeText = n.jobIds.length === 0 ? (buy > 0 ? `buy ${fmtInt(buy)}` : '—') : n.jobIds.length === 1 ? `1 × ${fmtInt(n.runs)}` : counted(n.jobIds.length, 'job');
    const make = el('span', { cls: 'in-num', t: 'row-make', text: makeText });
    make.setAttribute('data-l', 'Make');
    if (makeText === '—' || makeText.startsWith('buy')) make.setAttribute('data-dim', '1');
    const stc = el('span');
    stc.setAttribute('data-l', 'State');
    stc.append(chip('row-state', state, STATE_TEXT[state] ?? state));
    main.append(job, need, stock, make, decision(n, n.depth === 0), stc);
    r.append(main);
    const held = canStock ? d.reserved?.(n.typeId) ?? null : null;
    if (held !== null && held.units > 0 && held.by.length > 0) {
      const note = el('p', { cls: 'in-note in-rn', t: 'row-note', text: `Stock ${fmtInt(n.stock)} of ${fmtInt(n.stock + held.units)}: ${fmtInt(held.units)} set aside for ${held.by.join(', ')} (higher priority).` });
      note.setAttribute('data-k', 'bad');
      r.append(note);
    }
    const rig = n.jobIds.length > 0 ? rigs.get(n.typeId) : undefined;
    if (rig !== undefined) {
      const note = el('p', { cls: 'in-note in-rn', t: 'rig-note', text: rig });
      note.setAttribute('data-k', 'warn');
      r.append(note);
    }
    return r;
  }

  function detail(n: TNode, res: Record<string, unknown>, stage: string): HTMLElement {
    const box = el('div', { cls: 'in-dtl', t: 'tree-detail' });
    box.append(item({ typeId: n.typeId, name: tn(n), variant: kindVariant(n.kind), nameEl: el('h3', { text: `${tn(n)} · ${stage}` }) }));
    const cols = el('div', { cls: 'in-dtl-cols' });
    const rec0 = el('div', { t: 'detail-recipe' });
    const planJobs = list(rec(res.plan).jobs).map(rec).filter((j) => n.jobIds.includes(str(j.id) ?? ''));
    const inputs = new Map<number, number>();
    for (const j of planJobs) for (const i of list(j.inputs).map(rec)) { const t = num(i.typeId), q = num(i.quantity); if (t !== null && q !== null) inputs.set(t, (inputs.get(t) ?? 0) + q); }
    rec0.append(el('span', { cls: 'in-lab', text: `Inputs for ${counted(n.runs, 'run', undefined, fmtInt(n.runs))}` }));
    if (inputs.size === 0) rec0.append(el('p', { cls: 'in-dim', text: 'Nothing to make: this part is bought.' }));
    else {
      const ul = el('ul', { cls: 'in-rcp' });
      for (const [t, q] of inputs) {
        const li = el('li');
        // A type can have several nodes; the copy or invention one says the input is a blueprint copy.
        const same = list(rec(res.plan).nodes).map(rec).filter((x) => x.typeId === t);
        const kind = (same.find((x) => x.kind === 'copy' || x.kind === 'invention') ?? same[0])?.kind;
        li.append(item({ typeId: t, name: nameOfType(t), variant: kindVariant(kind), nameEl: el('span', { text: nameOfType(t) }) }), el('span', { text: fmtInt(q) }));
        ul.append(li);
      }
      rec0.append(ul);
    }
    const why = el('div', { t: 'detail-explain' });
    why.append(el('span', { cls: 'in-lab', text: 'Where the numbers come from' }));
    const dl = el('dl');
    const add = (k: string, v: string): void => { dl.append(el('dt', { text: k }), el('dd', { text: v })); };
    add(`Need ${fmtInt(n.demand)}`, n.jobIds.length > 0
      ? `${counted(n.jobIds.length, 'job')} make ${fmtInt(n.produced)} in ${counted(n.runs, 'run', undefined, fmtInt(n.runs))}${n.surplus > 0 ? `, ${fmtInt(n.surplus)} left over` : ''}.`
      : 'The jobs above ask for this much.');
    add(`Stock ${fmtInt(n.stock)}`, st.stock === 'ok' ? 'What the shared places hold.' : 'Stock is not read, so nothing counts as held.');
    add(`Make ${n.jobIds.length === 0 ? 'nothing' : counted(n.jobIds.length, 'job')}`, n.jobIds.length === 0 ? `${fmtInt(buyOf(n))} to buy.` : `${counted(n.runs, 'run', undefined, fmtInt(n.runs))} in all.`);
    add('Decision', 'Build keeps the jobs. Buy drops them and adds the units to the Materials buy list. This view only shows what the plan did.');
    why.append(dl);
    cols.append(rec0, why);
    box.append(cols);
    const acts = el('div', { cls: 'in-wchips', t: 'detail-actions' });
    acts.append(btn('detail-close', 'Close', { on: () => { st.sel = null; draw(); } }), btn('detail-materials', 'Show in Materials', { on: () => d.onShowMaterials?.() }));
    box.append(acts);
    return box;
  }

  function tree(res: Record<string, unknown>, nodes: TNode[]): HTMLElement[] {
    const js = jobStates(res);
    const states = nodes.map((n) => stateOf(n, js));
    const stages = nodes.map((n, i): string | null => (states[i] === 'delivered' ? 'delivered' : n.stage));
    const counts = new Map<string, number>();
    const labels = new Map<string, string>();
    for (const s of [...STAGES, 'delivered'] as const) {
      const c = stages.filter((x) => x === s).length;
      if (c > 0) { counts.set(STAGE_ID[s], c); labels.set(STAGE_ID[s], STAGE_TEXT[s]); }
    }
    const ids = stages.map((s) => (s === null ? null : STAGE_ID[s as Stage | 'delivered']));
    const q = st.q.trim().toLowerCase();
    const matchesQ = (i: number): boolean => {
      if (nodes[i]!.depth === 0 && q !== '') return true;
      for (let j = i; j < nodes.length && (j === i || nodes[j]!.depth > nodes[i]!.depth); j++) if (tn(nodes[j]!).toLowerCase().includes(q)) return true;
      return false;
    };
    const shown: number[] = [];
    let hide = -1;
    nodes.forEach((n, i) => {
      if (hide >= 0 && n.depth > hide) return;
      hide = st.collapsed.has(n.key) ? n.depth : -1;
      if (st.stage !== null && ids[i] !== st.stage) return;
      if (st.scope === 'open' && n.depth > 0 && (states[i] === 'delivered' || states[i] === IN_STOCK)) return;
      if (q !== '' && !matchesQ(i)) return;
      shown.push(i);
    });
    const base = st.stage === null || shown.length === 0 ? 0 : Math.min(...shown.map((i) => nodes[i]!.depth));
    const drawn = shown.slice(0, st.limit);
    const canStock = st.stock === 'ok' || st.stock === 'sharing-off';
    const kids: HTMLElement[] = [head(res, nodes), filterBar(counts, labels)];
    const rows = el('div', { cls: 'in-rows in-tree', t: 'tree-list' });
    const hd = el('div', { cls: 'in-cols in-tr in-head', t: 'tree-header' });
    for (const [label, num0] of [['Item', false], ['Job', false], ['Need', true], ['Stock', true], ['Make', true], ['Decision', false], ['State', false]] as const) {
      hd.append(el('span', { cls: num0 ? 'in-num' : undefined, text: label }));
    }
    rows.append(hd);
    for (const i of drawn) rows.append(row(nodes[i]!, nodes[i]!.depth - base, states[i]!, canStock));
    const heldRow = canStock && d.reserved !== undefined && drawn.some((i) => { const h = d.reserved!(nodes[i]!.typeId); return h !== null && h.units > 0 && h.by.length > 0; });
    const rest = shown.length - drawn.length;
    if (rest > 0) {
      const more = el('button', { cls: 'in-more', t: 'row-more', text: `${rest} more rows below; narrow the list with a stage chip or the search` });
      more.addEventListener('click', () => { st.limit += PAGE; draw(); });
      rows.append(more);
    }
    kids.push(rows);
    const sel = st.sel === null ? -1 : nodes.findIndex((n) => n.key === st.sel);
    if (sel >= 0) kids.push(detail(nodes[sel]!, res, stages[sel] === null ? 'Bought' : STAGE_TEXT[stages[sel] as Stage | 'delivered']));
    const tf = el('div', { cls: 'in-tree-foot', t: 'tree-footer' });
    tf.append(el('span', { text: `Showing ${drawn.length} of ${counted(nodes.length, 'step')}` }));
    if (rest > 0) tf.append(el('span', { t: 'large-tree-note', text: `Large tree: ${PAGE} rows are drawn at a time.` }));
    kids.push(tf);
    kids.push(...hint(res, heldRow));
    return kids;
  }

  /** The board's .in-hint under the tree: the Re-plan prompt when the run drifted or the engine suggested a re-plan, and Change priority beside it
   *  (or alone, when a drawn row's stock is reserved by a higher-priority project). Each part needs its own dep; none: nothing is drawn. */
  function hint(res: Record<string, unknown>, heldRow: boolean): HTMLElement[] {
    const prio = d.onChangePriority === undefined ? null : btn('change-priority', 'Change priority', { on: () => d.onChangePriority?.(d.projectId) });
    const drifted = list(res.drift).map(rec).some((x) => typeof x.node === 'string' && typeof x.basisRuns === 'number' && typeof x.liveRuns === 'number')
      || list(res.warnings).some((w) => rec(w).code === 'replan_suggested');
    if (d.onReplan !== undefined && drifted) {
      const rev = d.store.getProjectIndex().find((e) => e.id === d.projectId)?.headRev ?? num(res.rev) ?? 0;
      const h = el('div', { cls: 'in-hint', t: 'replan-prompt' });
      const why = el('span');
      why.append(el('b', { text: 'Re-plan?' }), el('span', { text: ` Revision ${rev} keeps its job list. Re-plan creates revision ${rev + 1}.` }));
      h.append(why, btn('replan', 'Re-plan', { pri: true, on: () => d.onReplan?.() }));
      if (prio !== null) h.append(prio);
      return [h];
    }
    if (prio !== null && heldRow) {
      const h = el('div', { cls: 'in-hint' });
      h.append(el('span', { text: 'A higher-priority project holds some of this stock.' }), prio);
      return [h];
    }
    return [];
  }

  /** A redraw replaces every node: the focus goes back to the same control of the same row. */
  function draw(): void {
    if (disposed) return;
    const held = document.activeElement as HTMLElement | null;
    const at = held !== null && root.contains(held) ? placeOf(root, held) : null;
    paint();
    if (at === null || root.contains(held)) return;
    ([...root.querySelectorAll('[data-t]'), ...root.querySelectorAll('[data-id]')] as HTMLElement[]).find((n) => placeOf(root, n) === at)?.focus();
  }

  function paint(): void {
    const run = d.runner.latest(d.projectId);
    const page: HTMLElement[] = [bar(), projNav('tree', d.onNav)];
    const notes: HTMLElement[] = [];
    const res = run !== undefined && run.ok ? rec(run.result) : {};
    const nodes = nodesOf(res);
    rigs = new Map();
    for (const w of list(rec(res.plan).warnings).map(rec)) {
      const id = num(w.typeId), t = typeof w.code === 'string' && w.code.startsWith('rig_') ? warningText(w) : null;
      if (id !== null && t !== null) rigs.set(id, rigs.has(id) ? `${rigs.get(id)!} ${t}.` : `${t}.`);
    }
    if (!st.loaded) page.push(loading());
    else if (run !== undefined && !run.ok) { const b = el('div', { cls: 'in-body' }); b.append(msg('error', 'msg-error', 'Could not read the plan', plainError(run.error), retry())); page.push(b); }
    else if (run === undefined && st.error !== null) { const b = el('div', { cls: 'in-body' }); b.append(msg('error', 'msg-error', 'Could not read the plan', plainError(st.error), retry())); page.push(b); }
    else if (run === undefined || nodes.length === 0) {
      const b = el('div', { cls: 'in-body' });
      b.append(msg('empty', 'msg-empty', 'No plan yet', 'Create a project and its tree appears here: every part, what you hold and what is left to make.', btn('new-project', 'New project', { pri: true, on: () => d.onNewProject?.() })));
      page.push(b);
    } else {
      if (st.error !== null) notes.push(msg('error', 'msg-error', 'That did not work', plainError(st.error), retry()));
      if (st.stock === 'not-official') notes.push(officialNotice('Tree: the plan is drawn as usual; on-hand quantities are not shown.', () => d.onHelp?.()));
      { const rn = pageNotice(st, run, d.runner, d.projectId); if (rn !== undefined) notes.push(rebaselineNotice(rn, () => { st.dismissed = true; draw(); })); }
      if (st.stock === 'sharing-off') {
        notes.push(msg('warn', 'msg-noshare', 'Sharing is off in Assets', 'Industry sees quantities only at the places you tick. Nothing is ticked, so Stock reads 0 on every row and nothing counts as in stock.',
          btn('open-assets', 'Open Assets', { on: () => d.onOpenAssets?.() })));
      }
      if (notes.length > 0) { const b = el('div', { cls: 'in-body' }); b.append(...notes); page.push(b); }
      page.push(...tree(res, nodes));
    }
    root.replaceChildren(...page, foot);
  }

  // ---- reads ---------------------------------------------------------------------------------------------------------------------------
  async function readStock(): Promise<void> {
    try { const a = await d.assets.places(); st.stock = a.ok ? 'ok' : a.state; } catch { st.stock = 'failed'; }
  }
  /** Reads the plan and the stock again. A failed read keeps its message across the next draw. */
  async function refresh(): Promise<void> {
    try { await d.runner.runOnce({ also: [d.projectId] }); st.error = null; } catch (e) { st.error = errText(e); }
    await readStock();
    st.loaded = true;
    draw();
  }

  draw();
  const ready = (async (): Promise<void> => {
    await readStock();
    st.loaded = true;
    if (d.runner.latest(d.projectId) === undefined) await refresh(); else draw();
  })();
  return { ready, refresh, dispose: () => { disposed = true; icons.dispose(); } };
}
