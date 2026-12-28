// The New project wizard shell: the bar, the seven-step stepper, the step body and the Back / Next foot, as plugin-industry-wizard.html
// draws them. Steps 1 to 3 live in wizard-steps.ts; the later steps show a placeholder until they land. The disclaimer footer stays last.
import { aging, setText, tickAges } from './ages.js';
import { formulaIds } from './formula-ids.js';
import { el } from './dom.js';
import { IconLoader, bootIconPort } from './item.js';
import { btn, facilityPlaces, inventsOf, msg, newState, parseLines, stepBlueprints, stepWhat, stepWhere, targetsOf } from './wizard-steps.js';
import type { FPlan } from './wizard-plan.js';
import { counted } from '../plural.js';
import type { Ctx, StepView, Target, WizardDeps } from './wizard-steps.js';
import { agoText, moveText, projectName, stepBuild, stepReview, stepStock, stepWho } from './wizard-late.js';
import { basisOf, isStoredV2 } from '../prices/basis.js';
import { copyFor, readDefaults } from '../plan/defaults.js';
import { cappedSplits, createLive, fullPlan, inputOf, liveForCreate, nextPriceEpoch, pooled, priceMove, storedLive, withoutDecisions } from './wizard-plan.js';
import { SkillShare } from './skill-share.js';
import type { WizardDraft } from '../store/schema.js';
import { STAGES } from '../store/stages.js';
import type { Stage } from '../store/stages.js';
import { legalFooter } from './legal.js';
import { capName } from './assume-rows.js';
import { planJobsText } from './codes.js';
import { PlanSizeError, plainText } from '../plan/job-guard.js';
import { STORE_FULL_TEXT } from '../store/budget.js';
import { StoreError } from '../store/store.js';
import { DRAFT_PASTE_CAP } from '../store/validate.js';

export type { WizardDeps } from './wizard-steps.js';

export const HOOKS = ['bar', 'cancel', 'stepper', 'step', 'step-body', 'back', 'next', 'create', 'draft-restored', 'draft-continue', 'draft-discard', 'msg-error', 'store-full', 'partial-plan', 'create-reason'];
export const CLASSES = ['in-bar', 'in-title', 'in-sub', 'in-tools', 'in-btn', 'in-ico', 'in-steps', 'in-step', 'in-wiz', 'in-foot', 'in-grow', 'in-note', 'in-tip', 'in-wchips', 'in-msg', 'in-dim'];
export const STATES: string[] = [];

const NAMES = ['What', 'Where', 'Blueprints', 'Stock', 'Who', 'Build or buy', 'Review'] as const;

export interface WizardSnapshot {
  input: { targets?: Target[]; assign?: Record<string, string>; blueprints?: Record<string, { me: number; te: number; runs: number; assumed: boolean }> };
  picks: { groupProfiles: Record<string, string> };
}
export interface WizardView { ready: Promise<void>; snapshot(): WizardSnapshot; /** Drops the step's listeners and the icon loader; Cancel and a created project call it themselves. */ dispose(): void }

export function mountWizard(root: HTMLElement, deps: WizardDeps): WizardView {
  const s = newState();
  // A new project starts from the defaults (a restored draft overrides them below); a store without settings keeps no basis.
  const seed = readDefaults(deps.store);
  if (seed !== null) { const copy = copyFor(seed.defaults, seed.market, seed.hub); s.basis = copy.priceBasis; s.assume = copy.assume; }
  s.profiles = deps.store.listFacilities();
  const legal = legalFooter(root);
  let step = 1;
  let view: StepView = { blocked: () => true };
  const icons = new IconLoader(bootIconPort());
  let gone = false;
  const stopAges = tickAges(root, () => deps.clock.now(), deps.ageTimer);
  const dispose = (): void => { if (gone) return; gone = true; stopAges(); share?.dispose(); view.dispose?.(); icons.dispose(); };

  const bar = el('div', { cls: 'in-bar', t: 'bar' });
  const tools = el('div', { cls: 'in-tools' });
  tools.append(btn('cancel', 'Cancel', { on: () => { dispose(); deps.onCancel?.(); } }));
  bar.append(el('span', { cls: 'in-title', text: 'Industry' }), el('span', { cls: 'in-sub', text: 'New project' }), tools);
  const stepper = el('div', { cls: 'in-steps', t: 'stepper' });
  stepper.setAttribute('role', 'list');
  const notice = el('div');
  const body = el('div', { cls: 'in-wiz', t: 'step-body' });
  const foot = el('div', { cls: 'in-foot' });

  const drawStepper = (): void => {
    stepper.replaceChildren(...NAMES.map((name, i) => {
      const n = i + 1;
      const x = el('div', { cls: 'in-step', t: 'step' });
      x.setAttribute('data-id', String(n)); x.setAttribute('role', 'listitem');
      if (n === step) x.setAttribute('aria-current', 'step');
      if (n < step) x.setAttribute('data-done', '1');
      x.append(el('i', { text: n < step ? '✓' : String(n) }), el('span', { text: name }));
      return x;
    }));
  };
  const drawFoot = (): void => {
    const kids: HTMLElement[] = [];
    if (step > 1) kids.push(btn('back', 'Back', { ico: 'back', off: creating, on: () => go(step - 1) }));
    kids.push(el('span', { cls: 'in-grow' }));
    const note = step !== 7 ? null : rereading !== null ? { t: 'create-reason', text: rereading === 0 ? 'Creating the project with the new total.' : `Waiting for ${counted(rereading, 'order book')} to be read again. The project gets the new total.` } : view.note?.() ?? null;
    if (note !== null) kids.push(el('span', { cls: 'in-dim', t: note.t, text: note.text }));
    if (step < 7) kids.push(btn('next', 'Next', { pri: true, off: view.blocked(), on: () => go(step + 1) }));
    else {
      const off = view.blocked() || view.busy?.() === true || creating || created;
      const b = btn('create', view.busy?.() === true ? 'Planning…' : 'Create project', { pri: true, off, on: () => void create() });
      const why = off ? view.reason?.() ?? null : null;
      if (why !== null) b.setAttribute('title', why);
      kids.push(b);
    }
    foot.replaceChildren(...kids);
  };
  let creating = false;
  /** While Create reads old order books again: how many it still waits for; 0 from the last answer until Create ends, null when it read none. */
  let rereading: number | null = null;
  /** True once the project exists: Create stays disabled, so a second click makes no duplicate. */
  let created = false;
  /** The create seam: `deps.create` makes the project; the draft goes only after it succeeds. */
  async function create(): Promise<void> {
    const targets = targetsOf(s);
    if (targets === undefined || deps.create === undefined || created || creating) return;
    creating = true; drawFoot();
    if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
    try {
      // Whether the plan needs invention decides the saved input; a failed question fails the Create (the `fullPlan(...).catch` below would hide it).
      await inventsOf(ctx, targets);
      const d = draftOf();
      const was = view.shown?.() ?? null;
      const { lv, reread } = await liveForCreate(ctx, (n) => { if (n !== (rereading ?? 0)) { rereading = n; drawFoot(); } });
      // The accepted pins count from the live read's now, which create() rebases to revision 1's createdAt.
      // What Create saves is what Review priced, without the decisions on items with no price; the draft keeps them.
      // The plan on screen is the one stored, unless old order books were read again: the foot has said that the total is a new one then.
      const planned = (reread ? null : view.shown?.() ?? null) ?? await fullPlan(ctx).catch((e: unknown) => { if (e instanceof PlanSizeError) throw e; return null; });
      // A plan refused past the 5,000 jobs a saved plan holds is never created; the failure message names the count, the draft stays.
      if (planned !== null && planned.capTotal !== null) throw new Error(planJobsText(capName(s.assume.longestJobS), planned.capTotal.jobs ?? undefined));
      const input = cappedSplits(withoutDecisions(inputOf(ctx, targets), planned?.unpriced ?? []), planned?.nodes ?? []) as WizardDraft['input'];
      dropUnbuilt(input, planned);
      // The pool, so a Track re-plan places the job pins again. A draft holds no job pin of the user: `own` starts empty.
      const assume = structuredClone(s.assume);
      if (planned !== null && planned.pool.length > 0) assume.spread = { pilots: [...planned.pool], own: [] };
      // And the plan's own job pins, after the user's; a draft never holds them.
      if (planned !== null && planned.pins.length > 0) (input as Record<string, unknown>).assistPins = [...((input.assistPins ?? []) as unknown[]), ...structuredClone(planned.pins)];
      // The saved input carries the final pass's splits (the longest job's cut); revision 1 keeps them so a replay needs no pass.
      if (planned !== null && Object.keys(planned.splits).length > 0) (input as Record<string, unknown>).splits = structuredClone(planned.splits);
      // And its load assignment, so a Track re-plan knows the project was spread (its pool is read back from it).
      if (planned !== null && Object.keys(planned.assignment).length > 0) (input as Record<string, unknown>).assignmentUnit = structuredClone(planned.assignment);
      // Old books that were read again moved the total of Review: the page that shows the new project says so.
      const moved = reread && was !== null && planned !== null ? moveText(priceMove(ctx, was, planned)) : null;
      const news = moved === null ? undefined : moved === '' ? 'with newer prices' : `with newer prices: ${moved}`;
      await deps.create({ name: d.name, input, picks: d.picks, profiles: s.profiles, live: (planned === null ? null : storedLive(ctx, planned)) ?? createLive(ctx, lv.live), assume, formulas: await formulaIds(ctx, targets).catch(() => []) }, news);
      created = true;
      closed = true; // no save may follow the clear: a late timer would bring the finished draft back
      dispose();
      if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
      // The project exists now: a draft that cannot be cleared stays behind (offered again later), but it is no creation error.
      try { await deps.store.clearDraft(); } catch { /* nothing is lost */ }
    } catch (e) {
      body.append(msg('error', 'msg-error', 'The project could not be created', plainText(e)));
    } finally { creating = false; rereading = null; drawFoot(); }
  }
  /**
   * Drops the accepted pins whose item the decided plan no longer builds (its node, or one above it, set to Buy after the accept); stage
   * pins stay. A target names `<typeId>:<activity>` first. Without the plan the pins stay as they are and Create reports the engine's answer.
   */
  function dropUnbuilt(input: WizardDraft['input'], planned: FPlan | null): void {
    const pins = input.assistPins as Array<{ target: string }> | undefined;
    if (pins === undefined || planned === null) return;
    const built = new Set(planned.jobs.map((j) => `${j.typeId}:${j.activity}`));
    const kept = pins.filter((p) => (STAGES as readonly string[]).includes(p.target) || built.has(p.target.split(':').slice(0, 2).join(':')));
    if (kept.length === 0) delete input.assistPins; else input.assistPins = kept as typeof input.assistPins;
  }
  /** The draft of the state: user choices and ESI ids only, never a derived answer, stock row, job row or skill. */
  function draftOf(): WizardDraft {
    const targets = targetsOf(s) ?? [];
    // The pasted text stays as typed (within the Store's cap) so a restored several-item project resolves again after one edit on step 1.
    const keepPaste = s.paste.trim() !== '' && s.paste.length <= DRAFT_PASTE_CAP;
    const now = deps.clock.now();
    const input = inputOf(ctx, targets) as WizardDraft['input'];
    // The level of an owned blueprint is read again when the draft is continued; kept here it would come back as one the user typed.
    const typed = Object.entries(input.blueprints ?? {}).filter(([, b]) => (b as { assumed?: unknown }).assumed === true);
    if (typed.length > 0) input.blueprints = Object.fromEntries(typed) as typeof input.blueprints; else delete input.blueprints;
    return { v: 1, ord: 3, step: step as WizardDraft['step'], savedAt: new Date(now).toISOString(), name: projectName(s),
      input,
      picks: { placeIds: [...s.places], characterIds: pooled(ctx), groupProfiles: { ...s.pick }, ...(keepPaste ? { paste: s.paste, fmt: s.fmt } : {}) },
      assume: structuredClone(s.assume) };
  }
  // A store_full refusal of the draft shows the store-full message on every step (the board: between the stepper and the step body). Next stays
  // enabled, the draft stays in memory and the next save retries. Review skips it when deps.storeFull's own message is already there.
  let saveFailed = false;
  let closed = false;
  const drawNotice = (): void => {
    const show = saveFailed && !(step === 7 && deps.storeFull?.() === true);
    notice.replaceChildren(...(show ? [msg('error', 'store-full', 'Cannot create the project', STORE_FULL_TEXT)] : []));
  };
  function saveNow(): Promise<boolean> {
    if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
    if (closed || targetsOf(s) === undefined) return Promise.resolve(false);
    let put: Promise<unknown>;
    try { put = deps.store.putDraft(draftOf()); } catch (e) { put = Promise.reject(e); }
    return put.then(() => { if (saveFailed) { saveFailed = false; drawNotice(); } return true; }, (e: unknown) => { saveFailed = e instanceof StoreError && e.code === 'store_full'; drawNotice(); return false; });
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Keystrokes save after a wait (deps.debounceMs, 300 by default; 0 saves at once); a step change saves at once. */
  function save(): void {
    const ms = deps.debounceMs ?? 300;
    if (ms <= 0) { void saveNow(); return; }
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => { void saveNow(); }, ms);
  }
  // The skill reads of this visit are shared by the steps, failed ones included; the plans and reads made without skills that have come since are dropped.
  const share = deps.esi === undefined ? null : new SkillShare(deps.esi, deps.clock, deps.timer, () => creating);
  const signIn = deps.signIn;
  const stepDeps: WizardDeps = share === null ? deps : { ...deps, esi: share, ...(signIn === undefined ? {} : { signIn: (id?: number) => { if (id !== undefined) share.signIn(id); signIn(id); } }) };
  const ctx: Ctx = { deps: stepDeps, s, icons, changed: () => { save(); drawFoot(); }, flush: () => saveNow(), go: (n) => go(n) };

  share?.onNew(() => { s.pilots = null; nextPriceEpoch(ctx); });

  function go(n: number): void {
    view.dispose?.();
    step = n;
    s.pilots = null;
    if (n === 7 || s.live?.untilStep === true) { s.fulls = new Map(); s.live = null; }
    // The first step change drops the draft banner: by then saveNow has replaced the stored draft with the current work.
    if (booted) draftBar.replaceChildren();
    body.setAttribute('data-id', String(n));
    body.replaceChildren();
    view = n === 1 ? stepWhat(ctx, body) : n === 2 ? stepWhere(ctx, body) : n === 3 ? stepBlueprints(ctx, body) : n === 4 ? stepStock(ctx, body)
      : n === 5 ? stepWho(ctx, body) : n === 6 ? stepBuild(ctx, body) : stepReview(ctx, body);
    drawStepper(); drawFoot(); drawNotice();
    saveNow();
  }

  let booted = false;
  go(1);
  const read = readDraft(deps.store.getDraft());
  const stored = read === null ? null : read.draft;
  const draftBar = el('div');
  booted = true;
  if (stored !== null) {
    const bar2 = el('div', { cls: 'in-tip', t: 'draft-restored' });
    const one = stored.input.targets as Target[] | undefined;
    const qty = one !== undefined && one.length === 1 ? ` × ${one[0]!.quantity}` : '';
    const said = el('span');
    bar2.append(said);
    aging(bar2, deps.clock.now(), (at) => setText(said, `You have a draft: ${stored.name}${qty}, saved ${agoText(at - Date.parse(stored.savedAt))} at step ${stored.step}, ${NAMES[stored.step - 1]}.`));
    const acts = el('div', { cls: 'in-wchips' });
    acts.append(btn('draft-continue', 'Continue', { pri: true, on: () => {
      const replaced = restore(stored, read!.seen);
      draftBar.replaceChildren();
      go(stored.step);
      // Said where the banner was; the next step change drops it with the banner.
      if (replaced) draftBar.append(el('p', { cls: 'in-note', text: 'Earlier pilot suggestions were replaced: each job now goes to the earliest free slot. Stage pins stay.' }));
    } }),
      btn('draft-discard', 'Discard', { bad: true, on: () => {
        // Only the draft the banner showed: a save since then holds the user's current work (its savedAt differs).
        const now = readDraft(deps.store.getDraft());
        if (now !== null && now.draft.savedAt === stored.savedAt) void deps.store.clearDraft().catch(() => {});
        draftBar.replaceChildren();
      } }));
    bar2.append(acts);
    draftBar.append(bar2);
  }
  /** Puts the draft's choices back; true when item or job pins of the draft were left out. */
  function restore(d: WizardDraft, seen: boolean): boolean {
    const i = d.input;
    const targets = (Array.isArray(i.targets) ? i.targets : []) as Target[];
    if (targets.length === 1) { s.selected = { typeId: targets[0]!.typeId, name: d.name, group: null }; s.qty = String(targets[0]!.quantity); s.goal = targets[0]!.goal; }
    else if (targets.length > 1) {
      s.goal = targets[0]!.goal;
      const paste = d.picks.paste;
      const names = paste === undefined ? [] : parseLines(paste, d.picks.fmt ?? 'multibuy').flatMap((l) => (l.name === undefined ? [] : [l.name]));
      if (paste !== undefined && names.length === targets.length) {
        // The user's own text comes back, so a later edit on step 1 re-resolves it like any paste.
        s.fmt = d.picks.fmt ?? 'multibuy'; s.paste = paste;
        s.rows = targets.map((t, k) => ({ label: `${names[k]!} × ${t.quantity}`, name: names[k]!, target: t }));
      } else {
        s.rows = targets.map((t) => ({ label: `Type ${t.typeId} × ${t.quantity}`, target: t }));
        s.paste = s.rows.map((r) => r.label).join('\n');
      }
    }
    s.pi = i.pi === 'planned' ? 'planned' : 'bought';
    if (d.assume !== undefined) s.assume = structuredClone(d.assume); // absent: the seeded assume stays
    const dec = i.decisions as Record<string, { choice?: string; buyQuantity?: unknown }> | undefined;
    s.dec = new Set(Object.entries(dec ?? {}).filter(([, v]) => v?.choice === 'buy').map(([k]) => k));
    // A split comes back only on a built node with a positive whole number; on a bought one it is a leftover and is dropped.
    s.buyQty = new Map(Object.entries(dec ?? {}).flatMap(([k, v]) => (v?.choice === 'build' && Number.isSafeInteger(v.buyQuantity) && (v.buyQuantity as number) > 0 ? [[k, v.buyQuantity as number] as [string, number]] : [])));
    s.places = [...d.picks.placeIds];
    const rv = i.reserve as { countBuilt?: boolean; reserve?: boolean } | undefined;
    s.countBuilt = rv?.countBuilt === true; s.reserve = rv?.reserve === true;
    // The basis the stored input names (market and hub included) is kept as it was: the note on Review says what the project was priced at, not what is picked now.
    // A v2 basis (a switch, Home, haul, default markers) is the basis of this draft whole: the wizard goes on from it, so nothing is "old".
    const was = basisOf(i);
    const b = (i as { priceBasis?: unknown }).priceBasis;
    if (isStoredV2(b)) { s.basis = structuredClone(b); s.oldBasis = null; }
    else {
      // A v1 basis, or a v2 without a valid `from`, is an older project's: the seed goes and the old-basis note says what it was. No basis at all keeps the seed.
      if (b !== undefined) s.basis = null;
      s.oldBasis = was.side === 'sell' ? null : was;
    }
    s.pick = { ...d.picks.groupProfiles };
    // A draft saved on or past the Stock step already shows the user's choice of facility places: the stored places decide (`seen`, from readDraft).
    s.facSeen = new Set(seen ? facilityPlaces(s).map((f) => f.placeId) : []);
    s.out = new Set(deps.characters.map((x) => x.id).filter((id) => !d.picks.characterIds.includes(id)));
    // Only stage pins come back: an item or job pin held a whole item on one pilot, and the plan now puts each job on a slot.
    s.pins = new Map();
    let replaced = false;
    for (const p of (Array.isArray(i.assistPins) ? i.assistPins : []) as Array<{ target?: unknown; characterId?: unknown; startAfter?: unknown }>) {
      if (typeof p.target !== 'string' || typeof p.characterId !== 'number') continue;
      if ((STAGES as readonly string[]).includes(p.target) && p.startAfter === undefined) s.pins.set(p.target as Stage, p.characterId);
      else replaced = true;
    }
    const bps = i.blueprints as Record<string, { me: number; te: number }> | undefined;
    s.assumed = new Map(); s.assumedIds = [];
    for (const [id, b] of Object.entries(bps ?? {})) { s.assumed.set(Number(id), { me: String(b.me), te: String(b.te) }); s.assumedIds.push(Number(id)); }
    return replaced;
  }
  root.replaceChildren(bar, draftBar, stepper, notice, body, foot, legal);

  return {
    ready: Promise.resolve(),
    dispose,
    snapshot(): WizardSnapshot {
      const input: WizardSnapshot['input'] = {};
      const targets = targetsOf(s);
      if (targets !== undefined) input.targets = targets;
      if (Object.keys(s.pick).length > 0) input.assign = { ...s.pick };
      const blueprints: NonNullable<WizardSnapshot['input']['blueprints']> = {};
      for (const id of s.assumedIds) {
        const a = s.assumed.get(id);
        if (a !== undefined && /^\d+$/.test(a.me.trim()) && /^\d+$/.test(a.te.trim())) blueprints[String(id)] = { me: Number(a.me), te: Number(a.te), runs: 0, assumed: true };
      }
      if (Object.keys(blueprints).length > 0) input.blueprints = blueprints;
      return { input, picks: { groupProfiles: { ...s.pick } } };
    },
  };
}

/**
 * The stored draft when it has the wizard's shape; anything else is no draft. A draft is reopened on the screen it was saved on, whatever
 * the step order that wrote it: no `ord` (before 0.3.0: What, Where, Blueprints, Build or buy, Stock, Who, Review) reopens a saved 4 or 5 at Stock
 * (4, which needs no load) and a saved 6 at Who (5); `ord` 2 (Stock, Build or buy, Who, Review) swaps 5 and 6; `ord` 3 (this order) keeps its step.
 * `seen` says whether the user had already seen the Stock step's facility places (the stored places then decide).
 */
function readDraft(raw: unknown): { draft: WizardDraft; seen: boolean } | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const d = raw as Partial<WizardDraft>;
  if (d.v !== 1 || typeof d.step !== 'number' || d.step < 1 || d.step > 7 || typeof d.savedAt !== 'string' || typeof d.name !== 'string') return null;
  if (typeof d.input !== 'object' || d.input === null || typeof d.picks !== 'object' || d.picks === null) return null;
  const saved = d.step;
  const step = d.ord === 3 ? saved : d.ord === 2 ? (saved === 5 ? 6 : saved === 6 ? 5 : saved) : (saved === 5 ? 4 : saved === 6 ? 5 : saved);
  // Past Stock the places were seen; the old Stock (5 before 0.3.0) was the step that shows them, so it counts too.
  const seen = d.ord === undefined ? saved >= 5 : step >= 5;
  return { draft: { ...(d as WizardDraft), step: step as WizardDraft['step'] }, seen };
}
