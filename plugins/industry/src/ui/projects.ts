// The Projects home, as the board plugin-industry-projects.html draws it, embedded in the shell (no bar of its own, no footer):
// the Active / Planned / Done tabs  and one card per project. A card is read from the Store's index entry alone: the name, the qty,
// the state chip, the stage chips and a Delivered chip (job counts per stage, done 0 until tracked), "N of M jobs delivered", the revision, the
// plan's finish time and total cost. A card reads no jobs for these; it adds the Next line of a card and the Today panel from the runner's latest
// answers (the `runner` seam: boot wires it later; without it neither is drawn). There is no slot line and no materials or running part,
// and the created date comes from the index entry (card-created, no schema change). The status controls are: Pause, Resume, Mark done (status
// archived, chip "Done (manual)") and Delete behind a confirm. Text goes through textContent; every hook, class and state is declared below.
import type { ProjectEntry } from '../store/schema.js';
import type { Store } from '../store/store.js';
import { parseIsk } from '../store/isk.js';
import { blockReason } from './codes.js';
import type { Runner } from '../track/runner.js';
import { projectOrder } from '../track/order.js';
import { reservesStock } from '../track/reserve.js';
import { atLeastText } from '../track/result.js';
import { aging, setText } from './ages.js';
import { el, icon, iskShort } from './dom.js';
import { IconLoader, bootIconPort, itemCell, itemThumb } from './item.js';
import { fmtInt, list, num, rec, str } from './m7.js';
import { btn, msg, STAGE_NAME } from './wizard-steps.js';
import { iskFull } from './prices.js';
import { dur, POOLS, slotUse } from './slots.js';
import { counted } from '../plural.js';

export const HOOKS = ['tab-active', 'tab-planned', 'tab-done', 'new-project', 'open-planned', 'msg-empty', 'project-card', 'card-title', 'card-qty', 'card-state', 'card-stages', 'card-stage',
  'card-progress', 'card-finish', 'card-created', 'estimate-chip', 'card-formulas', 'card-cost', 'card-next', 'today-panel', 'today-row',
  'change-priority', 'priority-editor', 'priority-row', 'priority-up', 'priority-down', 'priority-moved', 'priority-keys', 'priority-save', 'priority-cancel', 'priority-reserve',
  'priority-why', 'priority-single', 'priority-empty', 'priority-close', 'notify-open', 'defaults-open',
  'card-actions', 'project-pause', 'project-resume', 'project-done', 'project-delete', 'card-paused-note', 'card-done-note', 'delete-confirm', 'delete-confirm-yes', 'delete-cancel'];
export const CLASSES = ['in-tabs', 'in-tab', 'in-cards', 'in-card', 'in-card-top', 'in-name', 'in-mono', 'in-muted', 'in-chip', 'in-cstages', 'in-cs', 'in-prog', 'in-card-meta',
  'in-btn', 'in-ico', 'in-msg', 'in-card-next', 'in-today', 'in-today-row', 'in-verb', 'in-dim',
  'in-ovl', 'in-ovl-under', 'in-box', 'in-why', 'in-prio', 'in-ibtn', 'in-bact', 'in-note', 'in-ms'];
export const STATES = ['done', 'active', 'planned', 'running', 'paused', 'delivered', 'esi', 'manual'];

export type ProjectsTab = 'active' | 'planned' | 'done';
export interface ProjectsDeps {
  /** `getSettings` gives the project order (`priority`); without it the order is the creation order. */
  store: Pick<Store, 'getProjectIndex' | 'getFacts'> & Partial<Pick<Store, 'getSettings' | 'setSettings' | 'getRev' | 'setStatus' | 'deleteProject'>>;
  /**
   * The runner's latest answers: the Next line of a card and the Today panel read `next` from them. Absent: neither is drawn. `context` gives
   * the live sources of a project's last Track call, which the Today Free slots row counts; absent, the row is not drawn.
   */
  runner?: Pick<Runner, 'latest'> & Partial<Pick<Runner, 'context'>>;
  /** The signed-in characters, named in the Today Free slots row; absent or empty, the row is not drawn. */
  characters?: ReadonlyArray<{ id: number; name: string }>;
  /**
   * The project's Assist proposals, read only when `Settings.assist` is on: the Free slots row names the jobs Assist would hand
   * to a character with slots free. Nothing is written. Absent, null, undefined or an error: the row is the plain one.
   */
  suggest?: (projectId: string) => Promise<{ key: string; proposals: ReadonlyArray<{ member: string; kind: string }> } | { error: string } | null | undefined>;
  /** The clock of the Free slots row's "next frees in"; absent, the row is not drawn. */
  nowMs?: () => number;
  /** Called once after a new project order is saved: the reserve order changed, so the host runs Track at once instead of at the next tick. */
  onPriorityChange?: () => void;
  /** Called once after a project is paused, resumed, marked done or deleted: its claims change, so the host runs Track at once. */
  onStatusChange?: () => void;
  /**
   * Stock of the project that a project higher in the order holds (the Tree's `reserved`, per project): `units` of `of` units of `typeId` in stock,
   * held by the projects named in `by`, highest first. Absent or null: nothing is held. It draws the Today "Reserved" row and the editor's reason line.
   */
  held?: (projectId: string) => { typeId: number; units: number; of: number; by: readonly string[] } | null;
  /** The Notifications settings panel (`mountNotify`'s section): the bar's Notifications button shows it before the tabs and hides it again. Absent: no button. */
  notify?: HTMLElement;
  /** The Defaults panel (`mountDefaults`'s section): the bar's Defaults button shows it before the notification panel and hides it again. Absent: no button. */
  defaults?: HTMLElement;
  typeName?: (typeId: number) => string | undefined;
  /** The copy-name button's clipboard write; absent, the page's own. */
  copy?: (text: string) => boolean;
  placeName?: (placeId: number) => string | undefined;
  /** The bar's `.in-tools` of the host page, where the board puts New project. The view fills it, and empties it when there are no projects. */
  tools: HTMLElement;
  /** Opens the New project wizard. */
  onNew: () => void;
  /** Opens the Build view of a project (its card title); absent when the host has no runner, then the title does nothing. */
  onOpen?: (projectId: string) => void;
}
export interface ProjectsView {
  /** Another page or tab takes the screen: the icon loader stops and nothing draws until `refresh`, which starts a new one. */
  leave(): void;
  /** Re-reads the index and draws it, on `tab` when given. `made`: what the card of the project just created says after "Created", until `leave`. */
  refresh(tab?: ProjectsTab, made?: { readonly id: string; readonly text: string }): void;
  /** Opens the priority editor, on `projectId` when given. */
  openPriority(projectId?: string): void;
}

const TABS: ReadonlyArray<readonly [ProjectsTab, string]> = [['active', 'Active'], ['planned', 'Planned'], ['done', 'Done']];
const CHIP: Record<string, string> = { planned: 'Planned', running: 'Running', paused: 'Paused', delivered: 'Delivered', done: 'Done (manual)' };
const EMPTY_FIRST = ['No projects yet', 'Plan a build from a ship or a component. The wizard walks you through it.'] as const;
const NO_ACTIVE = ['No active projects', 'A project is active once Industry sees a job of it in your ESI jobs. Your new projects are waiting in Planned.'] as const;

const finished = (p: ProjectEntry): boolean => p.status === 'done' || p.status === 'archived';

/** The state chip: a linked job makes an active project Running, `paused` stays paused, done is Delivered, archived is "Done (manual)". */
function stateOf(p: ProjectEntry, linked: boolean): keyof typeof CHIP {
  if (p.status === 'done') return 'delivered';
  if (p.status === 'archived') return 'done';
  if (p.status === 'paused') return 'paused';
  return linked ? 'running' : 'planned';
}

/** The card's cost: the short figure, the exact one (`1,234.50 ISK`) in its title; a dash while the cost is unknown. */
function costCell(hundredths: string | undefined): HTMLElement {
  if (hundredths === undefined) return el('span', { t: 'card-cost', text: '—' });
  const h = parseIsk(hundredths);
  const c = el('span', { t: 'card-cost', text: iskShort(Number(h) / 100) });
  c.setAttribute('title', `${iskFull(h)} ISK`);
  return c;
}

/** The chip of a stored total made before `books` order books were read; its title says why and what reads them. */
function estimateChip(books: number): HTMLElement {
  const c = el('span', { cls: 'in-chip', t: 'estimate-chip', text: 'Estimate' });
  c.setAttribute('data-s', 'esi');
  c.setAttribute('title', `The order ${books === 1 ? 'book' : 'books'} of ${counted(books, 'item')} ${books === 1 ? 'was' : 'were'} not read when this total was made. Re-price on the Prices page reads ${books === 1 ? 'it' : 'them'}.`);
  return c;
}

/** "Dec 21"; with the year ("Jan 4, 2027") when the date's UTC year is not the UTC year of `nowMs`. */
const finishText = (at: string, nowMs: number): string | null => {
  const ms = Date.parse(at);
  if (Number.isNaN(ms)) return null;
  const t = new Date(ms);
  const other = t.getUTCFullYear() !== new Date(nowMs).getUTCFullYear();
  return t.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(other ? { year: 'numeric' as const } : {}), timeZone: 'UTC' });
};

/** "1 unit", "40 units"; several targets say "N items"; nothing is invented when the summary holds no number. The summary cannot tell a ship from another end product (the engine's hull-assembly stage is any manufacturing at depth 0), so it never says "hulls". */
function qtyText(s: ProjectEntry['summary']): string | null {
  if (s.targetCount !== undefined && s.targetCount > 1) return counted(s.targetCount, 'item');
  if (s.qty === undefined) return null;
  return `${s.qty.toLocaleString('en-US')} unit${s.qty === 1 ? '' : 's'}`;
}

interface Step { kind: string; jobs: number; typeId: number; quantity: number | null; to: number | null; reason: string | null }
/** The verbs a Today row draws, by next-step kind; a kind not here (the engine's invention steps) draws no row. */
const VERB: Record<string, string> = { deliver: 'Deliver', start: 'Start', haul: 'Haul', buy: 'Buy', blocked: 'Blocked' };
const POOL_WORD: Record<string, string> = { manufacturing: 'manufacturing', reactions: 'reaction', science: 'science' };
/** The most pilots the Free slots row lists one by one. */
const LISTED_PILOTS = 5;
const jobsOf = (n: number): string => `${n} job${n === 1 ? '' : 's'}`;

export function mountProjects(root: HTMLElement, d: ProjectsDeps): ProjectsView {
  let tab: ProjectsTab = 'active';
  /** The open priority editor: the order being edited (never written before Save), the selected project, the reason line, the opener's hook. */
  let pr: { order: string[]; sel: string | null; moved: string | null; dirty: boolean; busy: boolean; why: ReturnType<NonNullable<ProjectsDeps['held']>>; opener: [string, string | null] } | null = null;
  /** The control that gets focus after the next draw: a hook and its id (null: the first one of that hook). */
  let focusKey: [string, string | null] | null = null;
  let nOpen = false;
  let dOpen = false;
  const canPrio = d.store.getSettings !== undefined && d.store.setSettings !== undefined;
  /** The open delete dialog: the project, the host's refusal when there was one, and whether the delete runs. */
  // the name is taken when the dialog opens: a delete that took the index entry and then failed must still name the project
  let del: { id: string; name: string; err: string | null; busy: boolean } | null = null;
  const canCtl = d.store.setStatus !== undefined && d.store.deleteProject !== undefined;

  function split(): Record<ProjectsTab, ProjectEntry[]> {
    const out: Record<ProjectsTab, ProjectEntry[]> = { active: [], planned: [], done: [] };
    for (const p of d.store.getProjectIndex()) {
      const linked = !finished(p) && d.store.getFacts(p.id).some((f) => f.kind === 'job_linked');
      out[finished(p) ? 'done' : linked ? 'active' : 'planned'].push(p);
    }
    for (const k of Object.keys(out) as ProjectsTab[]) out[k].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
    return out;
  }

  const tn = (id: number): string => d.typeName?.(id) ?? `Type ${id}`;
  const pn = (id: number | null): string => (id === null ? '—' : d.placeName?.(id) ?? `Place ${id}`);

  /** The next steps of a project's latest answer, in the engine's order; [] when the run is missing or failed. */
  function stepsOf(id: string): Step[] {
    const run = d.runner?.latest(id);
    if (run === undefined || !run.ok) return [];
    return list(rec(run.result).next).map(rec).map((r) => ({ kind: str(r.kind) ?? '', jobs: list(r.jobIds).length, typeId: num(r.typeId) ?? 0, quantity: num(r.quantity), to: num(r.to), reason: str(r.reason) }));
  }
  /** What a step says, without the verb: "3 jobs of Plates", "Tritanium to Home", "84,000 Tritanium", "Plates · reason". */
  function what(s: Step, jobs = s.jobs): string {
    switch (s.kind) {
      case 'deliver': case 'start': return `${jobsOf(jobs)} of ${tn(s.typeId)}`;
      case 'haul': return `${tn(s.typeId)} to ${pn(s.to)}`;
      case 'buy': return `${s.quantity === null ? '' : `${fmtInt(s.quantity)} `}${tn(s.typeId)}`;
      default: return s.reason === null ? tn(s.typeId) : `${tn(s.typeId)} · ${blockReason(s.reason)}`;
    }
  }

  /**
   * The Today Free slots row: per signed-in character the slots free now in each pool, counted like the Slots view from the
   * live sources of the first active project's last Track call, and when the next running job frees one. Not drawn without the jobs read,
   * without characters or a clock, or when nothing is free and nothing runs. With Settings.assist on and proposals read, a character's line adds "Suggest the N jobs." and the tag reads "assist on".
   * With more than LISTED_PILOTS pilots with free slots the row gives their sums and lists only pilots with a suggestion, as many as that.
   */
  function slotsRow(active: ProjectEntry[]): HTMLElement | null {
    const chars = d.characters ?? [];
    if (d.nowMs === undefined || chars.length === 0 || d.runner?.context === undefined) return null;
    const src = active.map((p) => ({ id: p.id, live: d.runner!.context!(p.id)?.live })).find((x) => x.live !== undefined);
    const live = src?.live;
    const jobs = live?.jobs;
    if (src === undefined || live === undefined || jobs === undefined) return null;
    const now = d.nowMs();
    const lines: string[] = [], picked: string[] = [];
    const sum = new Map(POOLS.map(([, pool]) => [pool, 0]));
    const sg = suggested(src.id);
    const ends: number[] = [];
    for (const c of chars) {
      const parts: string[] = [];
      let n = 0;
      for (const [, pool] of POOLS) {
        const u = slotUse(c.id, pool, live.slots, jobs);
        for (const j of u.mine) if (j.status === 'active' && j.endAt !== null && j.endAt > now) ends.push(j.endAt);
        if (u.free > 0) { parts.push(`${u.free} ${POOL_WORD[pool]}`); n = u.free; sum.set(pool, (sum.get(pool) ?? 0) + u.free); }
      }
      if (parts.length > 0) {
        const k = sg.get(c.name) ?? 0;
        const line = `${c.name}: ${parts.join(', ')} slot${parts.length === 1 && n === 1 ? '' : 's'} free.${k > 0 ? ` Suggest the ${counted(k, 'job')}.` : ''}`;
        lines.push(line);
        if (k > 0) picked.push(line);
      }
    }
    // More pilots than the row can list: their sums, then the first few with a suggestion.
    const more = picked.length - LISTED_PILOTS;
    const said = lines.length <= LISTED_PILOTS ? lines : [
      `${lines.length} pilots: ${[...sum].filter(([, n]) => n > 0).map(([pool, n]) => `${n} ${POOL_WORD[pool]}`).join(', ')} slots free.`,
      ...picked.slice(0, LISTED_PILOTS), ...(more > 0 ? [`And ${counted(more, 'more pilot')} with suggestions.`] : []),
    ];
    if (lines.length === 0 && ends.length === 0) return null;
    const row = el('div', { cls: 'in-today-row', t: 'today-row' });
    row.setAttribute('data-g', 'slots');
    row.setAttribute('data-id', 'slots');
    const verb = el('span', { cls: 'in-verb', text: 'Free slots' }), frees = el('span', { cls: 'in-dim in-mono' });
    verb.setAttribute('data-g', 'slots');
    row.append(verb, el('span', { text: lines.length === 0 ? 'No slots free.' : said.join(' ') }),
      picked.length > 0 ? el('span', { cls: 'in-dim in-mono', text: 'assist on' }) : aging(frees, now, (at) => {
        const next = Math.min(...ends.filter((x) => x > at));
        setText(frees, next === Infinity ? '' : `next frees in ${dur((next - at) / 1000)}`);
      }));
    return row;
  }

  /** The Assist suggestions by character name, from the proposals of the project the Free slots row counts for. An error answer is kept for ERROR_KEPT_MS. */
  const sugg: { key: string; by: Map<string, number> } = { key: '', by: new Map() };
  const ERROR_KEPT_MS = 60_000;
  let asked = '';
  let failed: number | null = null;
  function suggested(id: string): Map<string, number> {
    if (d.suggest === undefined || d.store.getSettings?.().assist !== true) return new Map();
    if (asked !== id) { asked = id; sugg.key = ''; sugg.by = new Map(); failed = null; }
    if (failed !== null && (d.nowMs?.() ?? 0) - failed < ERROR_KEPT_MS) return sugg.by;
    void d.suggest(id).then((r) => {
      if (asked !== id || r === null || r === undefined) return;
      const by = new Map<string, number>();
      if (!('error' in r)) for (const x of r.proposals) if (x.kind === 'assign') by.set(x.member, (by.get(x.member) ?? 0) + 1);
      failed = 'error' in r ? (d.nowMs?.() ?? 0) : null;
      const key = 'error' in r ? 'error' : r.key;
      if (key === sugg.key) return;
      sugg.key = key; sugg.by = by;
      draw();
    }, () => undefined);
    return sugg.by;
  }

  function todayPanel(active: ProjectEntry[]): HTMLElement | null {
    const rows: HTMLElement[] = [];
    for (const p of projectOrder(active.filter((p) => p.status === 'active'), d.store.getSettings?.() ?? {})) {
      const groups = new Map<string, Step[]>();
      for (const s of stepsOf(p.id)) groups.set(s.kind, [...(groups.get(s.kind) ?? []), s]);
      const h = d.held?.(p.id) ?? null;
      if (h !== null && h.units > 0 && h.by.length > 0) {
        const row = el('div', { cls: 'in-today-row', t: 'today-row' });
        row.setAttribute('data-g', 'blocked');
        row.setAttribute('data-id', 'reserved');
        const verb = el('span', { cls: 'in-verb', text: 'Set aside' });
        verb.setAttribute('data-g', 'blocked');
        row.append(verb, el('span', { text: `${p.name}: ${fmtInt(h.units)} of ${fmtInt(h.of)} ${tn(h.typeId)} in stock are set aside for ${h.by.join(', ')}, which ${h.by.length > 1 ? 'are' : 'is'} higher in priority.` }));
        if (canPrio) row.append(btn('change-priority', 'Change priority', { id: p.id, on: () => openPriority(p.id) }));
        rows.push(row);
      }
      for (const [kind, steps] of groups) {
        if (VERB[kind] === undefined) continue;
        const first = steps[0]!;
        const row = el('div', { cls: 'in-today-row', t: 'today-row' });
        row.setAttribute('data-g', kind);
        row.setAttribute('data-id', kind);
        const verb = el('span', { cls: 'in-verb', text: VERB[kind] });
        verb.setAttribute('data-g', kind);
        const jobs = kind === 'deliver' || kind === 'start' ? steps.reduce((n, x) => n + x.jobs, 0) : first.jobs;
        row.append(verb, el('span', { text: `${p.name}: ${what(first, jobs)}` }), el('span', { cls: 'in-dim in-mono', text: kind === 'deliver' ? 'now' : kind === 'start' ? 'materials ready' : '' }));
        rows.push(row);
      }
    }
    // The Free slots row also stands alone: free slots are worth a line on a day with no step to take.
    const slots = slotsRow(active);
    if (rows.length === 0 && slots === null) return null;
    if (slots !== null) {
      const at = rows.reduce((n, r, i) => (['deliver', 'start'].includes(r.getAttribute('data-g') ?? '') ? i + 1 : n), 0);
      rows.splice(at, 0, slots);
    }
    const panel = el('div', { cls: 'in-today', t: 'today-panel' });
    panel.append(el('h3', { text: 'Today, across projects' }), ...rows);
    return panel;
  }

  // ---- item cells: one icon loader from a draw until `leave` ----
  let icons: IconLoader | null = null;
  /** True from `leave` to `refresh`: an await that ends in between must not draw, or the hidden view would make a new loader. */
  let left = false;
  /** What the card of the project just created says after "Created"; in memory only, until `leave`. */
  let news: { readonly id: string; readonly text: string } | null = null;
  const loader = (): IconLoader => (icons ??= new IconLoader(bootIconPort()));
  // getRev copies the whole revision (up to 1 MiB), so what a draw needs of a head revision is read once per `id:headRev`.
  const heads = new Map<string, { typeId: number | null; reserve: unknown }>();
  function headFacts(p: ProjectEntry): { typeId: number | null; reserve: unknown } {
    const key = `${p.id}:${p.headRev}`;
    const kept = heads.get(key);
    if (kept !== undefined) return kept;
    const rev = d.store.getRev?.(p.id, p.headRev);
    const input = rec(rev?.input);
    const targets = list(input.targets).map(rec);
    const facts = { typeId: targets.length === 1 ? num(targets[0]!.typeId) : null, reserve: input.reserve };
    if (rev) heads.set(key, facts);
    return facts;
  }
  /** The item of a one-target project, from its head revision; null (several targets, no revision, no name yet) keeps the plain title. */
  function product(p: ProjectEntry): { typeId: number; name: string } | null {
    const { typeId } = headFacts(p);
    const name = typeId === null ? undefined : d.typeName?.(typeId);
    return typeId === null || name === undefined ? null : { typeId, name };
  }

  function card(p: ProjectEntry): HTMLElement {
    const s = p.summary;
    const linked = !finished(p) && d.store.getFacts(p.id).some((f) => f.kind === 'job_linked');
    const c = el('div', { cls: 'in-card', t: 'project-card' });
    c.setAttribute('data-id', p.id);
    const top = el('div', { cls: 'in-card-top' });
    const name = el('button', { cls: 'in-name', t: 'card-title', text: p.name });
    name.type = 'button';
    name.setAttribute('title', p.name); // the CSS ellipsis shortens a long name; the tooltip keeps it whole
    if (d.onOpen) name.addEventListener('click', () => d.onOpen!(p.id));
    const goal = product(p);
    top.append(goal === null ? name : itemCell(loader(), { ...goal, nameEl: name, ...(d.copy === undefined ? {} : { copy: d.copy }) }));
    const qty = qtyText(s);
    if (qty !== null) top.append(el('span', { cls: 'in-mono in-muted', t: 'card-qty', text: qty }));
    const st = stateOf(p, linked);
    const chip = el('span', { cls: 'in-chip', t: 'card-state', text: CHIP[st]! });
    chip.setAttribute('data-s', st);
    top.append(chip);
    c.append(top);

    const stages = s.stages ?? [];
    if (stages.length > 0) {
      const row = el('div', { cls: 'in-cstages', t: 'card-stages' });
      let first = true;
      const chipOf = (label: string, done: number, total: number): void => {
        const finishedStage = done >= total;
        const state = finishedStage ? 'done' : first ? 'active' : 'todo';
        if (!finishedStage) first = false;
        const x = el('span', { cls: 'in-cs', t: 'card-stage', text: `${label} ${done}/${total}` });
        x.setAttribute('data-id', label);
        x.setAttribute('data-s', state);
        row.append(x);
      };
      for (const x of stages) chipOf(STAGE_NAME[x.kind], x.done, x.total);
      chipOf('Delivered', 0, s.jobsTotal ?? 0);
      c.append(row);
    }

    const body = el('div');
    const meta = el('div', { cls: 'in-card-meta' });
    if (s.jobsTotal !== undefined) {
      const bar = el('div', { cls: 'in-prog', t: 'card-progress' });
      bar.setAttribute('data-ok', '0');
      const fill = el('i');
      fill.setAttribute('style', 'width:0%');
      bar.append(fill);
      body.append(bar);
      meta.append(el('span', { text: `0 of ${counted(s.jobsTotal, 'job')} delivered` }));
    }
    if (p.headRev > 1) meta.append(el('span', { text: `Revision ${p.headRev}` }));
    const fin = s.finishAt === undefined || p.status === 'done' || p.status === 'archived' ? null : finishText(s.finishAt, d.nowMs?.() ?? Date.now());
    if (fin !== null) meta.append(el('span', { t: 'card-finish', text: `Finish ${atLeastText(s.finishAtLeast) || 'about '}${fin}` }));
    const made = finishText(p.createdAt, d.nowMs?.() ?? Date.now());
    const created = [made, news?.id === p.id ? news.text : null].filter((x) => x !== null);
    if (created.length > 0) meta.append(el('span', { cls: 'in-dim', t: 'card-created', text: `Created ${created.join(' ')}` }));
    // IND estimate mark: the stored total was made before every order book was read (absent claims nothing), and the formulas it left out.
    const lacks = s.costTotal === undefined ? undefined : s.costLacks;
    // The amount and the chip share one line; the formula line takes the next one, whatever the width.
    if (lacks?.books === undefined) meta.append(costCell(s.costTotal));
    else {
      const money = el('span');
      money.append(costCell(s.costTotal), document.createTextNode(' '), estimateChip(lacks.books));
      meta.append(money);
    }
    if (lacks?.formulas !== undefined) {
      const f = el('span', { t: 'card-formulas', text: `${counted(lacks.formulas, 'formula')} not priced, left out of the total` });
      f.setAttribute('style', 'flex-basis:100%');
      meta.append(f);
    }
    body.append(meta);
    c.append(body);
    // a finished project has nothing next, whatever the runner's last answer still holds
    const next = finished(p) ? undefined : stepsOf(p.id)[0];
    if (next !== undefined) {
      const line = el('div', { cls: 'in-card-next', t: 'card-next' });
      line.append(icon('chev', 'in-ico'), el('span', { text: `${VERB[next.kind] ?? next.kind} ${what(next)}` }));
      c.append(line);
    }
    if (canCtl) c.append(...controls(p));
    return c;
  }

  // ---- pause, resume, mark done and delete (the board's frames) ----
  const NOTE: Partial<Record<ProjectEntry['status'], readonly [string, string, string]>> = {
    paused: ['card-paused-note', 'clock', 'Paused. Industry stops tracking this project and sets nothing aside for it. Resume to track it again.'],
    archived: ['card-done-note', 'check', 'Marked done by you. Nothing is set aside.'],
  };
  const ACT = { pause: ['project-pause', 'Pause', 'paused'], resume: ['project-resume', 'Resume', 'active'], done: ['project-done', 'Mark done', 'archived'] } as const;

  /** The card's note (paused, or marked done by hand) and its control row: the status decides which controls it has. */
  function controls(p: ProjectEntry): HTMLElement[] {
    const out: HTMLElement[] = [];
    const n = NOTE[p.status];
    if (n !== undefined) { const x = el('div', { cls: 'in-card-next', t: n[0] }); x.append(icon(n[1], 'in-ico'), el('span', { text: n[2] })); out.push(x); }
    const set = p.status === 'paused' ? (['resume'] as const) : finished(p) ? ([] as const) : (['pause', 'done'] as const);
    const row = el('div', { cls: 'in-bact', t: 'card-actions' });
    for (const a of set) { const [t, label, to] = ACT[a]; row.append(btn(t, label, { id: p.id, on: () => { void setStatus(p.id, to); } })); }
    row.append(btn('project-delete', 'Delete', { id: p.id, bad: true, on: () => { del = { id: p.id, name: p.name, err: null, busy: false }; focusKey = ['delete-cancel', null]; draw(); } }));
    out.push(row);
    return out;
  }

  async function setStatus(id: string, status: 'active' | 'paused' | 'archived'): Promise<void> {
    try { await d.store.setStatus!(id, status); } catch { draw(); return; }
    try { d.onStatusChange?.(); } catch { /* a run request never fails the change */ }
    draw();
  }

  function closeDelete(): void {
    if (del === null) return;
    focusKey = ['project-delete', del.id];
    del = null;
    draw();
  }

  async function confirmDelete(): Promise<void> {
    const x = del;
    if (x === null || x.busy) return;
    x.busy = true;
    try {
      await d.store.deleteProject!(x.id);
    } catch (e) {
      x.busy = false;
      x.err = e instanceof Error && e.message !== '' ? e.message : 'Could not delete the project.';
      draw();
      return;
    }
    del = null;
    try { d.onStatusChange?.(); } catch { /* a run request never fails the delete */ }
    draw();
  }

  function deleteBox(): HTMLElement {
    const x = del!;
    const b = el('div', { cls: 'in-box', t: 'delete-confirm' });
    b.setAttribute('data-id', x.id);
    b.setAttribute('role', 'dialog');
    b.setAttribute('aria-modal', 'true');
    b.setAttribute('aria-label', 'Delete project');
    // a refused delete says so in the dialog's own line (copy-only, no element the board lacks); Delete project tries again
    const say = el('span', { text: x.err === null ? 'This removes the project and its history from this computer. Jobs in the game are not touched. It cannot be undone.'
      : `The delete did not finish: ${x.err}. Delete project tries again. Jobs in the game are not touched.` });
    b.append(el('h3', { text: `Delete ${x.name}?` }), say);
    const row = el('div', { cls: 'in-bact' });
    row.append(btn('delete-cancel', 'Cancel', { on: closeDelete }), btn('delete-confirm-yes', 'Delete project', { bad: true, id: x.id, off: x.busy, on: () => { void confirmDelete(); } }));
    b.append(row);
    b.addEventListener('keydown', (ev) => { const e = ev as KeyboardEvent; if (e.key === 'Escape') { e.preventDefault(); closeDelete(); } });
    return b;
  }

  // ---- the priority editor (the board's Change priority) ----
  const editable = (): ProjectEntry[] => d.store.getProjectIndex().filter((p) => !finished(p));

  function openPriority(projectId?: string): void {
    if (!canPrio) return;
    const order = projectOrder(editable(), d.store.getSettings!()).map((p) => p.id);
    const sel = projectId !== undefined && order.includes(projectId) ? projectId : order[0] ?? null;
    const a = document.activeElement;
    const t = a?.getAttribute('data-t') ?? null;
    pr = { order, sel, moved: null, dirty: false, busy: false, why: sel !== null && projectId === sel ? d.held?.(sel) ?? null : null, opener: t === null ? ['change-priority', null] : [t, a!.getAttribute('data-id')] };
    focusKey = null;
    draw();
  }

  function closePriority(): void {
    if (pr === null) return;
    focusKey = pr.opener;
    pr = null;
    draw();
  }

  function move(id: string, dir: -1 | 1): void {
    if (pr === null) return;
    const i = pr.order.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= pr.order.length) return;
    [pr.order[i], pr.order[j]] = [pr.order[j]!, pr.order[i]!];
    pr.sel = id;
    pr.dirty = true;
    pr.moved = `${nameOf(id)} moved to ${j + 1} of ${pr.order.length}. Save order to keep it.`;
    focusKey = [dir < 0 ? 'priority-up' : 'priority-down', id];
    draw();
  }

  const nameOf = (id: string): string => d.store.getProjectIndex().find((e) => e.id === id)?.name ?? id;

  async function savePriority(): Promise<void> {
    const p = pr;
    if (p === null || !p.dirty || p.busy) return;
    p.busy = true;
    try {
      const cur = d.store.getSettings!();
      // ids that are not listed (finished projects) keep their place after the listed ones
      await d.store.setSettings!({ ...cur, priority: [...p.order, ...(cur.priority ?? []).filter((id) => !p.order.includes(id))] });
    } catch (e) {
      p.busy = false;
      p.moved = e instanceof Error && e.message !== '' ? e.message : 'Could not save the order.';
      draw();
      return;
    }
    p.busy = false;
    try { d.onPriorityChange?.(); } catch { /* a run request never fails the save */ }
    closePriority();
  }

  function reserveChip(p: ProjectEntry): HTMLElement {
    const on = reservesStock(p, { reserve: headFacts(p).reserve });
    const c = el('span', { cls: 'in-chip', t: 'priority-reserve', text: on ? 'Reserves' : 'No reserve' });
    c.setAttribute('data-s', on ? 'esi' : 'manual');
    return c;
  }

  function priorityRow(p: ProjectEntry, i: number, n: number, sel: boolean): HTMLElement {
    const li = el('li');
    li.setAttribute('role', 'option');
    li.setAttribute('data-t', 'priority-row');
    li.setAttribute('data-id', p.id);
    li.setAttribute('aria-selected', String(sel));
    li.setAttribute('tabindex', '-1');
    li.addEventListener('click', () => { if (pr !== null && pr.sel !== p.id) { pr.sel = p.id; focusKey = null; draw(); } });
    const linked = d.store.getFacts(p.id).some((f) => f.kind === 'job_linked');
    const qty = qtyText(p.summary);
    const sub = [qty, stateOf(p, linked)].filter((x) => x !== null).join(' · ');
    const name = el('span');
    const title = el('span', { cls: 'in-name', text: p.name }), second = el('span', { cls: 'in-ms', text: sub });
    const made = product(p);
    if (made === null) {
      name.append(title, second);
    } else { // the item group without its copy button: the card title has it
      const cell = el('span', { cls: 'in-item', t: 'item' }), text = el('span', { cls: 'in-itx' }), line = el('span', { cls: 'in-itn' });
      line.append(title);
      text.append(line, second);
      cell.append(itemThumb(loader(), made.typeId), text);
      name.append(cell);
    }
    const acts = el('span', { cls: 'in-bact' });
    const arrow = (t: string, text: string, label: string, off: boolean, dir: -1 | 1): HTMLButtonElement => {
      const b = el('button', { cls: 'in-btn in-ibtn', t, text });
      b.type = 'button';
      b.setAttribute('data-id', p.id);
      b.setAttribute('aria-label', `Move ${p.name} ${label}`);
      if (off) b.setAttribute('disabled', ''); else b.addEventListener('click', () => move(p.id, dir));
      return b;
    };
    acts.append(reserveChip(p), arrow('priority-up', '↑', 'up', i === 0, -1), arrow('priority-down', '↓', 'down', i === n - 1, 1));
    li.append(el('span', { text: String(i + 1) }), name, acts);
    return li;
  }

  function priorityBox(): HTMLElement {
    const p = pr!;
    const b = el('div', { cls: 'in-box', t: 'priority-editor' });
    b.setAttribute('role', 'dialog');
    b.setAttribute('aria-modal', 'true');
    b.setAttribute('aria-label', 'Change priority');
    b.append(el('h3', { text: 'Change priority' }), el('span', { text: 'Higher projects take free stock and slots first. Nothing moves until you save.' }));
    const bact = (...kids: HTMLElement[]): HTMLElement => { const x = el('div', { cls: 'in-bact' }); x.append(...kids); return x; };
    const close = btn('priority-close', 'Close', { pri: true, on: closePriority });
    const n = p.order.length;
    if (n === 0) {
      b.append(msg('empty', 'priority-empty', 'No projects to order', 'Priority decides which project takes free stock first. A project you plan shows here.'), bact(close));
    } else {
      if (p.why !== null && p.sel !== null) {
        const w = el('p', { cls: 'in-why', t: 'priority-why' });
        const text = el('span');
        const name = nameOf(p.sel);
        text.append(el('b', { text: `${name} is short ${fmtInt(p.why.units)} ${tn(p.why.typeId)}.` }),
          el('span', { text: ` ${p.why.by.join(', ')} ${p.why.by.length > 1 ? 'are' : 'is'} higher in priority and reserves them. Move ${name} up to let it take free stock first.` }));
        w.append(icon('alert', 'in-ico'), text);
        b.append(w);
      }
      const ol = el('ol', { cls: 'in-prio' });
      ol.setAttribute('role', 'listbox');
      ol.setAttribute('aria-label', 'Projects, highest priority first');
      ol.setAttribute('tabindex', '0');
      const byId = new Map(d.store.getProjectIndex().map((e) => [e.id, e]));
      ol.append(...p.order.flatMap((id, i) => { const e = byId.get(id); return e === undefined ? [] : [priorityRow(e, i, n, id === p.sel)]; }));
      b.append(ol);
      if (n === 1) {
        b.append(el('p', { cls: 'in-note', t: 'priority-single', text: `${nameOf(p.order[0]!)} is the only project, so it is first. Order matters once a second project is planned.` }), bact(close));
      } else {
        if (p.moved !== null) { const m = el('p', { cls: 'in-note', t: 'priority-moved', text: p.moved }); m.setAttribute('role', 'status'); b.append(m); }
        b.append(el('p', { cls: 'in-note', text: 'Reserves: an active project with Reserve on holds free stock, in this order. No reserve: a planned project, or Reserve is off.' }),
          el('p', { cls: 'in-note', t: 'priority-keys', text: 'Keyboard: ↑ and ↓ select a project, Alt+↑ and Alt+↓ move it, Enter saves, Esc cancels.' }),
          bact(btn('priority-cancel', 'Cancel', { on: closePriority }), btn('priority-save', 'Save order', { pri: true, off: !p.dirty, on: () => { void savePriority(); } })));
      }
    }
    b.addEventListener('keydown', (ev) => {
      const e = ev as KeyboardEvent;
      if (e.key === 'Escape') { e.preventDefault(); closePriority(); return; }
      const dir = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
      if (dir !== 0 && pr !== null && pr.sel !== null) {
        e.preventDefault();
        if (e.altKey) { move(pr.sel, dir); return; }
        const j = pr.order.indexOf(pr.sel) + dir;
        if (j >= 0 && j < pr.order.length) { pr.sel = pr.order[j]!; focusKey = null; draw(); }
        return;
      }
      if (e.key === 'Enter' && ((e.target as Element | null)?.tagName ?? '').toLowerCase() !== 'button') { e.preventDefault(); void savePriority(); }
    });
    return b;
  }

  /** Puts focus where the last action says: the control `focusKey` names, else the open editor's list. */
  function settleFocus(): void {
    const k = focusKey;
    focusKey = null;
    const at = (t: string, id: string | null): HTMLElement | undefined => [...Array.from(d.tools.querySelectorAll('[data-t]')), ...Array.from(root.querySelectorAll('[data-t]'))]
      .find((n) => n.getAttribute('data-t') === t && (id === null || n.getAttribute('data-id') === id) && !n.hasAttribute('disabled')) as HTMLElement | undefined;
    const hit = k === null ? undefined : at(k[0], k[1]);
    if (hit !== undefined) {
      // The Defaults panel's price toggle is a group: focus goes to the pressed side.
      const pressed = hit.getAttribute('data-t') === 'defaults-side' ? hit.querySelector('[aria-pressed="true"]') as HTMLElement | undefined : undefined;
      (pressed ?? hit).focus();
      return;
    }
    if (pr !== null) (root.querySelector('[role="listbox"]') as HTMLElement | null)?.focus();
  }

  /** The bar's Notifications button: it shows or hides the settings panel; opening it puts focus on the panel's switch. */
  function notifyButton(): HTMLElement {
    const b = btn('notify-open', 'Notifications', { ico: 'clock', on: () => { nOpen = !nOpen; focusKey = nOpen ? ['notify-toggle', null] : ['notify-open', null]; draw(); } });
    b.setAttribute('aria-expanded', String(nOpen));
    return b;
  }

  /** The bar's Defaults button: it shows or hides the defaults panel; opening it puts focus on the pressed price side. */
  function defaultsButton(): HTMLElement {
    const b = btn('defaults-open', 'Defaults', { on: () => { dOpen = !dOpen; focusKey = dOpen ? ['defaults-side', null] : ['defaults-open', null]; draw(); } });
    b.setAttribute('aria-expanded', String(dOpen));
    return b;
  }

  function draw(): void {
    if (left) return;
    const groups = split();
    const total = groups.active.length + groups.planned.length + groups.done.length;
    const kids: HTMLElement[] = [];
    d.tools.replaceChildren(...(total > 0 ? [btn('new-project', 'New project', { pri: true, ico: 'plus', on: d.onNew })] : []),
      ...(canPrio ? [btn('change-priority', 'Change priority', { on: () => openPriority() })] : []),
      ...(d.notify !== undefined ? [notifyButton()] : []),
      ...(d.defaults !== undefined ? [defaultsButton()] : []));
    const tabs = el('div', { cls: 'in-tabs' });
    tabs.setAttribute('role', 'tablist');
    for (const [id, label] of TABS) {
      const b = el('button', { cls: 'in-tab', t: `tab-${id}` });
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(tab === id));
      b.append(document.createTextNode(`${label} `), el('small', { text: String(groups[id].length) }));
      b.addEventListener('click', () => { tab = id; draw(); });
      tabs.append(b);
    }
    if (dOpen && d.defaults !== undefined) kids.push(d.defaults);
    if (nOpen && d.notify !== undefined) kids.push(d.notify);
    kids.push(tabs);
    if (total === 0) {
      kids.push(msg('empty', 'msg-empty', EMPTY_FIRST[0], EMPTY_FIRST[1], btn('new-project', 'New project', { pri: true, on: d.onNew })));
    } else if (tab === 'active' && groups.active.length === 0) {
      kids.push(msg('empty', 'msg-empty', NO_ACTIVE[0], NO_ACTIVE[1], btn('open-planned', 'Open Planned', { on: () => { tab = 'planned'; draw(); } })));
    } else {
      const panel = tab === 'active' ? todayPanel(groups.active) : null;
      if (panel !== null) kids.push(panel);
      const cards = el('div', { cls: 'in-cards' });
      cards.append(...groups[tab].map(card));
      kids.push(cards);
    }
    if (pr === null && del === null) {
      root.replaceChildren(...kids);
    } else {
      const ovl = el('div', { cls: 'in-ovl' });
      const under = el('div', { cls: 'in-ovl-under' });
      under.setAttribute('aria-hidden', 'true');
      under.setAttribute('inert', '');
      under.append(...kids);
      ovl.append(under, pr !== null ? priorityBox() : deleteBox());
      root.replaceChildren(ovl);
    }
    settleFocus();
  }

  draw();
  return {
    refresh(next, made) { left = false; if (made !== undefined) news = made; if (next !== undefined) tab = next; draw(); },
    openPriority,
    leave() { left = true; news = null; icons?.dispose(); icons = null; },
  };
}
