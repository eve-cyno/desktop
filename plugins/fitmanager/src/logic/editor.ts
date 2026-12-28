// Editor document model: one open document, edits that never touch the caller's body, a first edit of a read-only
// source that makes a Local draft, and numbers from the engine with a 50 ms coalescing window, sequence numbers and at most one evaluation in flight.
import type { EngineClient, EngineFit, EngineState, Evaluation, ItemInfo, ModuleState, SkillInput, SkillLevel, SlotGroup, Violation } from '../engine/types.js';
import { trainingListOrOwn } from './trainlist.js';
import type { Badge, Draft, FitBody, LibraryRow, Origin, Provenance } from './model.js';
import { editSummary } from './explain.js';
import { withRealSkillFlag } from './skillbadges.js';
import { plural } from './format.js';
import { t } from './strings.js';
import { railHeader, violationLines, type ViolationLine } from './violations.js';
import { placeSubsystems, subsystemIndex, subsystemKind, subsystemSet, type SubsystemKind, type SubsystemSet } from './subsystems.js';

export type DocSource = 'esi' | 'corporation' | 'alliance' | 'community' | 'local' | 'draft';
export type EditResult = { ok: true } | { ok: false; message: string };
export interface EditorDeps {
  engine: EngineClient;
  clock: { setTimeout(fn: () => void, ms: number): number; clearTimeout(h: number | undefined): void; now(): number };
  newId(): string;
  loadBody(id: string): Promise<FitBody | Draft | null>;
  persist(e: { row: LibraryRow; body: FitBody | Draft; origin?: Origin }): Promise<void> | void;
  /** The pilot the numbers are computed for (the skill source's input); All skills V without it. Read at every evaluation, never kept. */
  skills?(): SkillInput;
  /** Anything else the numbers depend on (the damage pattern of the EHP): when it changes, refresh() computes again. */
  stamp?(): string;
}
export interface EditorDoc { rowId: string; name: string; fit: EngineFit; readOnly: boolean; source: DocSource; draftId: string | null; unresolved: Array<{ line: string }>; comments: string[] }
export interface SlotView { group: SlotGroup; index: number; typeId: number; name: string; state: ModuleState; chargeTypeId?: number; mutated: boolean; note: string | null; badge: Badge | null;
  /** A subsystem's kind (Core, Defensive, Offensive, Propulsion) from its item group; null for every other module and for a subsystem whose group is not known. */
  subKind: SubsystemKind | null }
export interface Numbers {
  state: 'none' | 'computing' | 'shown' | 'unavailable'; seq: number; dimmed: boolean; evaluation: Evaluation | null; valid: boolean | null;
  header: string | null; violations: ViolationLine[]; tags: string[];
}
export interface Editor {
  state(): 'empty' | 'opening' | 'open' | 'notEft'; message(): string | null;
  openRow(row: LibraryRow): Promise<void>; openText(text: string): Promise<void>;
  /** `save`: the new draft is stored at once (a hull picked from the picker), not at its first edit. */
  newFit(hullTypeId: number, name: string, o?: { save?: boolean }): void;
  /** The tags of the open fit's row (none for pasted text, which has no row); setting them on a read-only fit makes a Local draft first, like any edit. */
  tags(): string[]; setTags(tags: readonly string[]): EditResult;
  /** A row changed outside the editor (Move to folder, Rename): the open document must not save the old value back. */
  rowChanged(id: string, patch: { folderId?: string | null; name?: string; tags?: readonly string[] }): void;
  /** A re-import changed the source of the open draft behind the editor's back. The open document takes the mark (and the badge), so the banner shows and the next save keeps it; the new row, or null when nothing changed. */
  markBaseChanged(id: string): LibraryRow | null;
  doc(): EditorDoc | null; banner(): string | null; unresolvedNotice(): string | null; warnings(): string[]; engineNotice(): string | null; retryEngine(): Promise<void>;
  slots(): SlotView[]; numbers(): Numbers;
  /** The skill ids the open fit's hull needs (the violation lines list them first); empty until known. */
  hullSkills(): ReadonlySet<number>; stats(): { requested: number; dropped: number }; summary(): string | null;
  /** A subsystem goes to the slot of its own kind and replaces what is there (the game has one slot per group); `at.index` of a subsystem is ignored. */
  addModule(typeId: number, at?: { group: SlotGroup; index: number }): Promise<EditResult>;
  /** The four subsystem slots of a strategic cruiser with the module in each, the extras the game has no slot for, and the kinds nothing is fitted for; null for a hull without subsystem slots. */
  subsystems(): SubsystemSet<SlotView> | null;
  removeModule(group: SlotGroup, index: number): Promise<EditResult>;
  moveModule(group: SlotGroup, from: number, to: number): Promise<EditResult>;
  nudge(group: SlotGroup, index: number, dir: 'up' | 'down'): Promise<EditResult>;
  chargeChoices(group: SlotGroup, index: number): Promise<{ ok: true; charges: ItemInfo[] } | { ok: false; message: string }>;
  setCharge(group: SlotGroup, index: number, chargeTypeId: number | null): Promise<EditResult>;
  setState(group: SlotGroup, index: number, state: ModuleState): Promise<EditResult>;
  setGroupOverheat(group: SlotGroup, on: boolean): Promise<EditResult>;
  setDrone(typeId: number, patch: { quantity?: number; active?: number }): Promise<EditResult>;
  setCargo(typeId: number, quantity: number): Promise<EditResult>;
  /** Saves the pending (coalescing) edit of the open document now; resolves when every queued save has finished. Called on switching, on page hide and by dispose. */
  flush(): Promise<void>;
  /** "Open draft": the open fit's pending edit is saved, then `fit` becomes a NEW Local draft (never an edit of the open one) and stays open in the editor. */
  adoptFit(fit: EngineFit): Promise<EditResult>;
  /** Rows deleted from the library: when one is the open document, the session closes and the row is never stored again (no pending edit, timer, queued save or engine-ready re-save writes it). */
  discard(ids: readonly string[]): Promise<void>;
  /** The remove of these rows failed: they are still in the library, so their ids leave the discarded set and an edit of a reopened row saves again. */
  undiscard(ids: readonly string[]): void;
  settled(): Promise<void>; dispose(): void;
  /** The skill source changed: evaluates again when the pilot differs from the one the last evaluation used (nothing else changed, nothing is saved). */
  refresh(): void;
}

const WINDOW_MS = 50;
/** hashVersion of a row saved while the engine could not hash it: never equals a real version, so needsRehash() (identity.ts) selects it. */
export const PENDING_HASH_VERSION = -1;
const AWAY = new Set(['absent', 'unavailable', 'timeout']);
const GROUPS: SlotGroup[] = ['high', 'mid', 'low', 'rig', 'subsystem', 'service'];
const OK: EditResult = { ok: true };
const fail = (message: string): EditResult => ({ ok: false, message });

interface Cur {
  row: LibraryRow | null; name: string; description: string; fit: EngineFit; unresolved: Array<{ line: string }>; comments: string[];
  /** Parse warnings of a fit opened from pasted text; empty for every other source (not persisted). */
  warnings: string[];
  readOnly: boolean; source: DocSource; draftId: string | null;
  derivedFrom: Draft['derivedFrom']; reason: Draft['reason']; baseChanged: boolean; origin: Origin | null;
  /** The last save had no engine hash: the row holds a pending marker (hashVersion -1) until a save with the engine succeeds. */
  pendingHash: boolean; saveFailed: boolean;
}

function sourceOf(row: LibraryRow): DocSource {
  if (row.kind === 'draft') return 'draft';
  if (row.provenance.source === 'esi') return 'esi';
  return row.root === 'corporation' || row.root === 'alliance' || row.root === 'community' ? row.root : 'local';
}

/** Modules without an index get the lowest free indexes of their group, in order. */
function compact(fit: EngineFit): EngineFit {
  const out = structuredClone(fit);
  for (const g of GROUPS) {
    const taken = new Set(out.modules.filter((m) => m.group === g && m.index !== null).map((m) => m.index));
    let next = 0;
    for (const m of out.modules) {
      if (m.group !== g || m.index !== null) continue;
      while (taken.has(next)) next++;
      m.index = next; taken.add(next);
    }
  }
  return out;
}

export function createEditor(deps: EditorDeps): Editor {
  const { engine, clock } = deps;
  let st: 'empty' | 'opening' | 'open' | 'notEft' = 'empty';
  let cur: Cur | null = null;
  let token = 0;
  const infos = new Map<number, ItemInfo>();
  const hullSkills = new Map<number, Set<number>>();

  // numbers
  let ver = 0; let seqCounter = 0; let shownSeq = 0;
  let evaluation: Evaluation | null = null; let shownFit: EngineFit | null = null; let failed = false;
  let inflight = false; let again = false; let timer: number | undefined; let learning = 0;
  let usedSkills = '';
  const prereq = new WeakMap<Evaluation, Violation[]>();     // the unmet prerequisites of the missing skills, keyed by the evaluation they were asked for (the training list, same rule as the Fly as strip): a late answer can only land on its own evaluation
  let requested = 0; let dropped = 0; let saving: Promise<void> = Promise.resolve(); let saves = 0;
  const discarded = new Set<string>();            // ids of deleted rows: a save that is queued or comes later for one of them is dropped
  let dirty: Cur | null = null; const pendingDocs = new Set<Cur>(); const capByHull = new Map<number, Partial<Record<SlotGroup, number>>>();
  let waiters: Array<() => void> = [];
  const wake = (): void => { const w = waiters; waiters = []; w.forEach((f) => f()); };

  async function ensureInfo(ids: number[]): Promise<boolean> {
    const need = [...new Set(ids)].filter((i) => !infos.has(i));
    if (need.length === 0) return true;
    try { for (const [k, v] of await engine.itemInfo(need)) infos.set(k, v); } catch { return false; }
    return need.every((i) => infos.has(i));
  }
  const idsOf = (f: EngineFit): number[] => [f.hullTypeId, ...f.modules.flatMap((m) => (m.chargeTypeId === undefined ? [m.typeId] : [m.typeId, m.chargeTypeId])), ...f.drones.map((d) => d.typeId), ...f.cargo.map((c) => c.typeId)];
  const nameOf = (id: number): string | undefined => infos.get(id)?.name;
  const kindOf = (id: number): SubsystemKind | null => subsystemKind(infos.get(id)?.group);

  // ---------------------------------------------------------------- evaluation
  function launch(): void {
    inflight = true; again = false;
    const reqVer = ver; const snap = structuredClone(cur!.fit); const seq = ++seqCounter; requested++;
    const skills = deps.skills?.() ?? { kind: 'allV' as const };
    usedSkills = JSON.stringify(skills) + (deps.stamp?.() ?? '');
    engine.evaluate(snap, skills, undefined, 'now').then((ev) => withRealSkillFlag(ev, skills), () => null).then((ev) => {
      inflight = false;
      if (reqVer !== ver) {
        dropped++;
        if (timer === undefined) requestEval();
      } else {
        failed = ev === null; evaluation = ev; shownFit = snap; shownSeq = seq;
        if (ev !== null) capByHull.set(snap.hullTypeId, Object.fromEntries(GROUPS.map((g) => [g, ev.resources.slots[g]?.capacity])) as Partial<Record<SlotGroup, number>>);
        if (ev !== null && ev.violations.length > 0) {      // names for the violation lines (items, skills) and the hull's skills: the numbers stay "computing" until they are in
          learning++;
          void learn(ev, snap, skills).finally(() => { learning--; wake(); });
        }
      }
      wake();
    });
  }
  /**
   * The unmet prerequisites of the missing skills: the engine names only the items' own skills (data 102b8f3), the rail lists the training list like the Fly as strip
   * (data `withPrereqs`). Each is one more `skill` violation (the same line as an own skill); an own skill keeps one line at its highest level in missingSkillView.
   * A failing requiredSkills leaves the own skills only.
   */
  async function prereqsOf(ev: Evaluation, skills: SkillInput): Promise<Violation[]> {
    const own = ev.violations.filter((v) => v.code === 'skill' && v.skill !== undefined);
    if (own.length === 0) return [];
    const top = new Map<number, number>();
    for (const v of own) top.set(v.skill!.typeId, Math.max(top.get(v.skill!.typeId) ?? 0, v.skill!.needs));
    const list = await trainingListOrOwn(engine, skills, own.map((v) => ({ typeId: v.skill!.typeId, needs: v.skill!.needs as SkillLevel, has: v.skill!.has as SkillLevel })), 'now');
    return list.filter((m) => m.needs > (top.get(m.typeId) ?? 0)).map((m) => ({ code: 'skill' as const, severity: own[0]!.severity, skill: { typeId: m.typeId, needs: m.needs, has: m.has } }));
  }
  /** The names the violation lines need (their items and skills) and, for a Missing skill list, the skills the hull itself needs (those go first). A failure leaves ids as names. */
  async function learn(ev: Evaluation, fit: EngineFit, skills: SkillInput): Promise<void> {
    const extra = await prereqsOf(ev, skills);
    prereq.set(ev, extra);
    const ids = [...ev.violations, ...extra].flatMap((v) => [...(v.subject === undefined ? [] : [v.subject.typeId]), ...(v.skill === undefined ? [] : [v.skill.typeId])]);
    if (ids.length > 0) await ensureInfo(ids);
    if (ev.violations.some((v) => v.code === 'skill') && !hullSkills.has(fit.hullTypeId)) {
      try {
        const r = await engine.requiredSkills([fit.hullTypeId], 'now');
        hullSkills.set(fit.hullTypeId, new Set(r.items.flatMap((i) => i.all.map(([id]) => id))));
      } catch { /* the list keeps the engine's order */ }
    }
  }
  function requestEval(): void {
    if (cur === null || engine.state() !== 'ready') return;
    if (inflight) { again = true; return; }
    launch();
  }
  function schedule(): void {
    ver++;
    dirty = cur;                                  // the document this edit belongs to: the timer saves this one, never whatever is open when it fires
    if (timer !== undefined) return;
    timer = clock.setTimeout(() => { timer = undefined; const d = dirty; dirty = null; requestEval(); if (d !== null) void save(d); }, WINDOW_MS);
  }
  /** Saves the pending coalesced edit now (before another document opens, on dispose, on page hide). Keeps no timer. */
  function flushPending(): Promise<void> {
    if (timer !== undefined) { clock.clearTimeout(timer); timer = undefined; }
    const d = dirty; dirty = null;
    if (d !== null) void save(d);
    return saving;
  }
  /**
   * Hash and design key from the engine. An engine that is away (absent, unavailable, timeout) gives a pending marker (hashVersion -1, a key no other row shares) that the
   * next save with an engine replaces. Any other refusal (bad_params, too_large, rate_limited) rejects: the save fails and shows the save error, never a permanent pending row.
   */
  async function identityOf(fit: EngineFit, id: string): Promise<{ hash: string; hashVersion: number; designKey: string; pending: boolean }> {
    try {
      const h = await engine.hash(fit);          // one call: the hash, its version and the design key (API 1.15.0)
      return { hash: h.hash, hashVersion: h.hashVersion, designKey: h.designKey, pending: false };
    } catch (e) {
      if (!AWAY.has((e as { code?: string } | null)?.code ?? '')) throw e;
      return { hash: `pending:${id}`, hashVersion: PENDING_HASH_VERSION, designKey: `pending:${id}`, pending: true };
    }
  }
  function save(c: Cur): Promise<void> {
    if (c.row === null || discarded.has(c.row.id)) return Promise.resolve();
    const fit = structuredClone(c.fit);          // the document as it is now; later edits save again
    const snapshot = { name: c.name, description: c.description, unresolved: structuredClone(c.unresolved), comments: [...c.comments], derivedFrom: c.derivedFrom, reason: c.reason, baseChanged: c.baseChanged, row: c.row };
    saves++;
    saving = saving.then(async () => {
      if (discarded.has(snapshot.row.id)) return;   // deleted while this save waited in the queue
      const origin = c.origin;                   // read when the save runs and cleared only after the store took it: a failed save keeps the link
      const idn = await identityOf(fit, snapshot.row.id);
      const row: LibraryRow = { ...snapshot.row, name: snapshot.name, hash: idn.hash, hashVersion: idn.hashVersion, designKey: idn.designKey, updatedAt: new Date(clock.now()).toISOString() };
      if (row.hullName === '' && await ensureInfo([fit.hullTypeId])) { const i = infos.get(fit.hullTypeId)!; row.hullName = i.name; row.hullClass = i.group; }
      const base: FitBody = { id: row.id, name: snapshot.name, description: snapshot.description, fit, unresolved: snapshot.unresolved, comments: snapshot.comments };
      const body: FitBody | Draft = row.kind === 'draft' ? { ...base, derivedFrom: snapshot.derivedFrom, reason: snapshot.reason, baseChanged: snapshot.baseChanged } : base;
      if (discarded.has(snapshot.row.id)) return;   // deleted while the hash or the item names were read
      await deps.persist(origin === null ? { row, body } : { row, body, origin });
      if (c.origin === origin) c.origin = null;
      c.saveFailed = false;
      if (idn.pending) pendingDocs.add(c); else pendingDocs.delete(c);
      c.pendingHash = idn.pending;
    }).catch(() => { c.saveFailed = true; }).then(() => { saves--; wake(); });
    return saving;
  }
  /** Item info that could not be read when the fit opened (engine away) is read now; the subsystems then go to their slots (the document is not changed otherwise and not saved by this). */
  function renormalise(): void {
    const c = cur;
    if (c === null) return;
    const ids = c.fit.modules.filter((m) => m.group === 'subsystem').map((m) => m.typeId);
    if (ids.length === 0 || ids.every((i) => infos.has(i))) return;
    void ensureInfo(ids).then((ok) => {
      if (!ok || cur !== c) return;
      const next = structuredClone(c.fit);
      placeSubsystems(next.modules, kindOf);
      if (JSON.stringify(next.modules) === JSON.stringify(c.fit.modules)) { wake(); return; }
      c.fit = next; ver++; requestEval(); wake();
    });
  }
  const unsub = engine.onState((s: EngineState) => {
    if (s === 'stopped') { ver++; evaluation = null; shownFit = null; failed = false; }
    if (s === 'ready') { renormalise(); requestEval(); for (const c of [...pendingDocs]) void save(c); }   // documents saved without a hash get their real one now
    wake();
  });

  // ---------------------------------------------------------------- opening
  async function begin(next: Cur, my: number): Promise<void> {
    await ensureInfo(idsOf(next.fit));
    if (my !== token) return;                  // a later open (or new fit) started while the item names were read: this one is stale
    placeSubsystems(next.fit.modules, kindOf);   // an import may carry the subsystems in any order or twice: each kind to its slot, a second of a kind to an index past the four (kept, flagged)
    cur = next; evaluation = null; shownFit = null; failed = false; ver++; st = 'open';
    requestEval();
  }
  async function openRow(row: LibraryRow): Promise<void> {
    void flushPending();
    const my = ++token; st = 'opening'; cur = null;
    const b = await deps.loadBody(row.id);
    if (my !== token) return;
    if (b === null) { st = 'empty'; return; }
    const source = sourceOf(row); const d = b as Partial<Draft>;
    await begin({
      row, name: b.name, description: b.description, fit: compact(b.fit), unresolved: structuredClone(b.unresolved), comments: [...b.comments], warnings: [],
      readOnly: source === 'esi' || source === 'corporation' || source === 'alliance' || source === 'community', source, draftId: source === 'draft' ? row.id : null,
      derivedFrom: d.derivedFrom ?? null, reason: d.reason ?? 'edit', baseChanged: d.baseChanged ?? false, origin: null, pendingHash: false, saveFailed: false,
    }, my);
  }
  async function openText(text: string): Promise<void> {
    void flushPending();
    const my = ++token; st = 'opening'; cur = null;
    let first;
    try { first = (await engine.parse(text)).fits[0]; } catch { first = undefined; }
    if (my !== token) return;
    if (first === undefined) { st = 'notEft'; return; }
    await begin({
      row: null, name: first.name, description: '', fit: compact(first.fit), unresolved: first.unresolved.map((u) => ({ line: u.text })), comments: [...first.comments], warnings: [...first.warnings],
      readOnly: false, source: 'local', draftId: null, derivedFrom: null, reason: 'edit', baseChanged: false, origin: null, pendingHash: false, saveFailed: false,
    }, my);
  }
  function newFit(hullTypeId: number, name: string, o: { save?: boolean } = {}): void {
    void flushPending();
    token++;
    const id = deps.newId(); const now = new Date(clock.now()).toISOString();
    const row: LibraryRow = {
      id, root: 'local', ownerKey: 'local', folderId: null, name, hullTypeId, hullName: '', hullClass: '', tags: [], hash: '', hashVersion: 0, designKey: '',
      kind: 'draft', badges: [], provenance: { source: 'local', ref: { kind: 'local', id } }, createdAt: now, updatedAt: now,
    };
    cur = { row, name, description: '', fit: { hullTypeId, modules: [], drones: [], cargo: [], implants: [] }, unresolved: [], comments: [], warnings: [],
      readOnly: false, source: 'draft', draftId: id, derivedFrom: null, reason: 'new', baseChanged: false, origin: null, pendingHash: false, saveFailed: false };
    evaluation = null; shownFit = null; failed = false; ver++; st = 'open';
    void ensureInfo([hullTypeId]).then(() => wake());
    requestEval();
    if (o.save === true) schedule();
  }

  // ---------------------------------------------------------------- editing
  function makeDraft(c: Cur): void {
    const src = c.row!; const p = src.provenance; const id = deps.newId(); const now = new Date(clock.now()).toISOString();
    const prov: Provenance = { source: 'local', ref: { kind: 'local', id } };
    if (p.author !== undefined) prov.author = p.author;
    if (p.sourceName !== undefined) prov.sourceName = p.sourceName;
    if (p.sourceUrl !== undefined) prov.sourceUrl = p.sourceUrl;
    if (p.license !== undefined) prov.license = p.license;
    if (p.attribution !== undefined) prov.attribution = structuredClone(p.attribution);
    const ref = p.ref;
    c.origin = ref.kind === 'esi' ? { id, characterId: ref.characterId, fittingId: ref.fittingId, baseHash: src.hash } : null;
    c.derivedFrom = ref.kind === 'esi' ? null : { ref, baseHash: src.hash };
    c.row = { ...src, id, root: 'local', ownerKey: 'local', folderId: null, kind: 'draft', badges: [], provenance: prov, createdAt: now, updatedAt: now };
    c.reason = 'edit'; c.baseChanged = false; c.source = 'draft'; c.draftId = id; c.readOnly = false;
  }
  function commit(next: EngineFit): EditResult {
    const c = cur!;
    if (c.readOnly) makeDraft(c);
    c.fit = next;
    schedule();
    return OK;
  }
  /** Runs `fn` on a copy of the fit; `fn` returns an error message, or null when it changed the copy. */
  async function edit(ids: number[], fn: (f: EngineFit) => string | null | false): Promise<EditResult> {
    if (cur === null || st !== 'open') return fail(t('fm.ed.1'));
    const c0 = cur;
    if (!(await ensureInfo(ids))) return fail(t('fm.ed.4'));
    if (cur !== c0 || st !== 'open') return fail(t('fm.ed.1'));     // another document was opened while the item data was read
    const next = structuredClone(cur.fit);
    const r = fn(next);
    if (typeof r === 'string') return fail(r);
    if (r !== false) placeSubsystems(next.modules, kindOf);      // one subsystem per slot after any edit: removing the one in a slot lets a second of its kind move into it
    return r === false ? OK : commit(next);
  }
  // Before the first evaluation of a hull nothing says how many slots there are (ItemInfo has no slot counts): then unlimited. Any earlier evaluation of the same hull is remembered.
  const capacity = (g: SlotGroup): number => evaluation?.resources.slots[g]?.capacity ?? (cur ? capByHull.get(cur.fit.hullTypeId)?.[g] : undefined) ?? Infinity;
  const noFree = (g: SlotGroup): string => t('fm.ed.16', { slot: g });
  const find = (f: EngineFit, g: SlotGroup, i: number) => f.modules.find((m) => m.group === g && m.index === i);

  const addModule: Editor['addModule'] = (typeId, at) => edit([typeId], (f) => {
    const info = infos.get(typeId)!;
    if (info.slot === null || (at !== undefined && at.group !== info.slot)) return t('fm.vi.notFittable', { item: info.name });
    const g = info.slot;
    if (g === 'subsystem') {
      const kind = kindOf(typeId);
      if (kind !== null) {          // one slot per group, like the game: the module takes its kind's slot (whatever target was asked) and the one there leaves the fit
        const own = subsystemIndex(kind);
        if (own >= capacity(g)) return noFree(g);
        f.modules = f.modules.filter((m) => !(m.group === g && m.index === own));
        f.modules.push({ group: g, index: own, typeId, state: 'online' });
        return null;
      }
    }
    let index = at?.index ?? 0;
    if (at === undefined) while (find(f, g, index)) index++;
    if (index >= capacity(g)) return noFree(g);
    f.modules = f.modules.filter((m) => !(m.group === g && m.index === index));
    f.modules.push({ group: g, index, typeId, state: 'online' });
    return null;
  });
  const removeModule: Editor['removeModule'] = (g, i) => edit([], (f) => {
    if (!find(f, g, i)) return false;
    f.modules = f.modules.filter((m) => !(m.group === g && m.index === i));
    return null;
  });
  const moveModule: Editor['moveModule'] = (g, from, to) => edit([], (f) => {
    if (g === 'subsystem') return false;          // a subsystem sits in the slot of its kind
    const a = find(f, g, from);
    if (!a) return t('fm.ed.16', { slot: g });
    if (to === from) return false;
    if (to < 0 || to >= capacity(g)) return noFree(g);
    const b = find(f, g, to);
    if (b) b.index = from;
    a.index = to;
    return null;
  });
  const nudge: Editor['nudge'] = (g, i, dir) => {
    const to = dir === 'up' ? i - 1 : i + 1;
    if (g === 'subsystem' || to < 0 || to >= capacity(g)) return Promise.resolve(OK);
    return moveModule(g, i, to);
  };
  async function chargeChoices(g: SlotGroup, i: number): ReturnType<Editor['chargeChoices']> {
    const m = cur && find(cur.fit, g, i);
    if (!m) return { ok: false, message: t('fm.ed.14') };
    if (!(await ensureInfo([m.typeId]))) return { ok: false, message: t('fm.ed.4') };
    const ids = infos.get(m.typeId)!.chargeTypeIds;
    if (ids.length === 0 || !(await ensureInfo(ids))) return { ok: false, message: t('fm.ed.14') };
    return { ok: true, charges: ids.map((x) => infos.get(x)!) };
  }
  const setCharge: Editor['setCharge'] = async (g, i, chargeTypeId) => {
    const m = cur && find(cur.fit, g, i);
    if (m && chargeTypeId !== null) await ensureInfo([chargeTypeId]);
    return edit(m ? [m.typeId] : [], (f) => {
      const x = find(f, g, i);
      if (!x) return t('fm.ed.14');
      if (chargeTypeId === null) { delete x.chargeTypeId; return null; }
      if (!infos.get(x.typeId)!.chargeTypeIds.includes(chargeTypeId)) return t('fm.vi.charge', { charge: nameOf(chargeTypeId) ?? `#${chargeTypeId}`, module: nameOf(x.typeId) ?? `#${x.typeId}` });
      x.chargeTypeId = chargeTypeId;
      return null;
    });
  };
  const setState: Editor['setState'] = (g, i, state) => {
    const m = cur && find(cur.fit, g, i);
    return edit(m ? [m.typeId] : [], (f) => {
      const x = find(f, g, i);
      if (!x) return t('fm.ed.16', { slot: g });
      if (state === 'overheat' && !infos.get(x.typeId)!.canOverheat) return t('fm.ed.15');
      if (x.state === state) return false;
      x.state = state;
      return null;
    });
  };
  const setGroupOverheat: Editor['setGroupOverheat'] = (g, on) => edit(cur ? cur.fit.modules.filter((m) => m.group === g).map((m) => m.typeId) : [], (f) => {
    let changed = false;
    for (const m of f.modules) {
      if (m.group !== g) continue;
      if (on && m.state !== 'overheat' && infos.get(m.typeId)!.canOverheat) { m.state = 'overheat'; changed = true; }
      if (!on && m.state === 'overheat') { m.state = 'online'; changed = true; }
    }
    return changed ? null : false;
  });
  const setDrone: Editor['setDrone'] = (typeId, patch) => edit([typeId], (f) => {
    const d = f.drones.find((x) => x.typeId === typeId);
    const quantity = Math.floor(patch.quantity ?? d?.quantity ?? 0);
    if (quantity <= 0) {
      if (!d) return false;
      f.drones = f.drones.filter((x) => x !== d);
      return null;
    }
    const active = Math.max(0, Math.min(quantity, Math.floor(patch.active ?? (d ? d.active : quantity))));
    if (d) { d.quantity = quantity; d.active = active; } else f.drones.push({ typeId, quantity, active });
    return null;
  });
  const setCargo: Editor['setCargo'] = (typeId, quantity) => edit([typeId], (f) => {
    const c = f.cargo.find((x) => x.typeId === typeId);
    if (quantity <= 0) {
      if (!c) return false;
      f.cargo = f.cargo.filter((x) => x !== c);
      return null;
    }
    if (c) c.quantity = quantity; else f.cargo.push({ typeId, quantity });
    return null;
  });

  // ---------------------------------------------------------------- views
  function numbers(): Numbers {
    const es = engine.state();
    const pending = inflight || timer !== undefined || again || learning > 0;
    const state: Numbers['state'] = cur === null || es === 'absent' || es === 'starting' ? 'none' : es === 'stopped' || failed ? 'unavailable' : pending ? 'computing' : evaluation ? 'shown' : 'none';
    const ev = state === 'unavailable' ? null : evaluation;
    const valid = ev === null ? null : ev.violations.length === 0;
    const violations = ev === null || shownFit === null ? [] : violationLines([...ev.violations, ...(prereq.get(ev) ?? [])], { fit: shownFit, name: nameOf, group: (n) => infos.get(n)?.group });
    const tags: string[] = [];
    if (ev && ev.flags.estimated.length > 0) tags.push(t('fm.ed.10'));
    if (ev && ev.flags.unmodelled.length > 0) tags.push(t('fm.ed.11'));
    return { state, seq: shownSeq, dimmed: state === 'computing' && ev !== null, evaluation: ev, valid, header: valid === false && ev !== null ? railHeader(ev.violations) : null, violations, tags };
  }

  function slotViews(): SlotView[] {
    if (cur === null) return [];
    const rank = (g: SlotGroup): number => GROUPS.indexOf(g);
    return cur.fit.modules.filter((m) => m.index !== null).sort((a, b) => rank(a.group) - rank(b.group) || a.index! - b.index!).map((m) => ({
      group: m.group, index: m.index!, typeId: m.typeId, name: nameOf(m.typeId) ?? `#${m.typeId}`, state: m.state,
      ...(m.chargeTypeId === undefined ? {} : { chargeTypeId: m.chargeTypeId }),
      mutated: m.mutated === true, note: m.mutated === true ? t('fm.ed.18') : null,
      badge: m.mutated === true ? { kind: 'mutated', text: t('fm.bd.mutated') } : null,
      subKind: m.group === 'subsystem' ? kindOf(m.typeId) : null,
    }));
  }

  return {
    state: () => st,
    message: () => (st === 'empty' ? t('fm.ed.1.empty') : st === 'notEft' ? t('fm.ed.7') : null),
    openRow, openText, newFit,
    tags: () => (cur === null || st !== 'open' || cur.row === null ? [] : [...cur.row.tags]),
    setTags(tags) {
      if (cur === null || st !== 'open' || cur.row === null) return fail(t('fm.ed.1'));
      if (cur.readOnly) makeDraft(cur);
      cur.row = { ...cur.row!, tags: [...tags] };
      schedule();
      return OK;
    },
    rowChanged(id, patch) {
      if (cur === null || cur.row === null || cur.row.id !== id) return;
      cur.row = { ...cur.row, ...(patch.tags === undefined ? {} : { tags: [...patch.tags] }), ...(patch.folderId === undefined ? {} : { folderId: patch.folderId }), ...(patch.name === undefined ? {} : { name: patch.name }) };
      if (patch.name !== undefined) cur.name = patch.name;
    },
    markBaseChanged(id) {
      if (cur === null || cur.row === null || cur.row.id !== id || cur.row.kind !== 'draft' || cur.baseChanged) return null;
      cur.baseChanged = true;
      cur.row = { ...cur.row, badges: [...cur.row.badges.filter((b) => b.kind !== 'baseChanged'), { kind: 'baseChanged', text: t('fm.bd.baseChanged') }] };
      wake();
      return cur.row;
    },
    doc: () => (cur === null || st !== 'open' ? null : {
      rowId: cur.row?.id ?? '', name: cur.name, fit: structuredClone(cur.fit), readOnly: cur.readOnly, source: cur.source, draftId: cur.draftId,
      unresolved: structuredClone(cur.unresolved), comments: [...cur.comments],
    }),
    banner: () => (cur === null || st !== 'open' ? null : cur.saveFailed ? t('fm.sr.11.saveFailed') : cur.readOnly ? t('fm.ed.13') : cur.source === 'draft' ? t('fm.ed.12') : null),
    unresolvedNotice: () => (cur === null || st !== 'open' || cur.unresolved.length === 0 ? null : t(plural(cur.unresolved.length, { one: 'fm.ed.6.one', other: 'fm.ed.6' }) as 'fm.ed.6', { n: cur.unresolved.length })),
    warnings: () => (cur === null || st !== 'open' ? [] : [...cur.warnings]),
    engineNotice: () => { const s = engine.state(); return s === 'absent' ? t('fm.ed.5') : s === 'starting' ? t('fm.ed.2') : s === 'stopped' ? t('fm.ed.4') : null; },
    retryEngine: async () => { try { await engine.info(); } catch { /* the state callback reports it */ } },
    slots: slotViews,
    subsystems: () => {
      if (cur === null || st !== 'open') return null;
      const cap = evaluation?.resources.slots.subsystem?.capacity ?? capByHull.get(cur.fit.hullTypeId)?.subsystem;
      if (!(cap !== undefined && cap > 0)) return null;           // only a hull with subsystem slots gets the four (a non-T3 hull with an imported subsystem keeps the generic rows)
      const views = slotViews().filter((m) => m.group === 'subsystem');
      if (views.some((m) => m.subKind === null)) return null;     // a kind that is not known yet (item info not read): nothing is claimed missing
      return subsystemSet(views, (id) => kindOf(id));
    },
    numbers, hullSkills: () => (cur === null ? new Set<number>() : hullSkills.get(cur.fit.hullTypeId) ?? new Set<number>()), stats: () => ({ requested, dropped }),
    summary: () => (evaluation === null ? null : editSummary(evaluation)),
    addModule, removeModule, moveModule, nudge, chargeChoices, setCharge, setState, setGroupOverheat, setDrone, setCargo,
    flush: flushPending,
    undiscard(ids) { for (const id of ids) discarded.delete(id); },
    discard(ids) {
      for (const id of ids) discarded.add(id);
      const c = cur;
      if (c === null || c.row === null || !ids.includes(c.row.id)) return saving;   // the in-flight save is still awaited: the caller removes the rows only after it ended
      if (dirty === c) dirty = null;
      pendingDocs.delete(c);
      if (timer !== undefined && dirty === null) { clock.clearTimeout(timer); timer = undefined; }
      token++; cur = null; st = 'empty'; evaluation = null; shownFit = null; failed = false; ver++;
      wake();
      return saving;
    },
    async adoptFit(fit) {
      if (cur === null || st !== 'open') return fail(t('fm.ed.1'));
      const c0 = cur;
      await flushPending();
      await ensureInfo(fit.modules.filter((m) => m.group === 'subsystem').map((m) => m.typeId));
      if (cur !== c0 || st !== 'open') return fail(t('fm.ed.1'));
      if (c0.row !== null) makeDraft(c0);            // a new row from the open one: the source stays as it was (pasted text has no row: it is edited in place)
      c0.fit = structuredClone(fit);
      placeSubsystems(c0.fit.modules, kindOf);
      if (c0.row !== null && c0.row.hullTypeId !== fit.hullTypeId) c0.row = { ...c0.row, hullTypeId: fit.hullTypeId, hullName: '', hullClass: '' };   // the row names the hull of its fit; save() fills the name and class
      schedule();
      return OK;
    },
    settled: async () => { while (timer !== undefined || inflight || again || saves > 0 || learning > 0) await new Promise<void>((r) => { waiters.push(r); }); },
    dispose: () => { void flushPending(); unsub(); },
    refresh() {
      if (cur === null || JSON.stringify(deps.skills?.() ?? { kind: 'allV' }) + (deps.stamp?.() ?? '') === usedSkills) return;
      ver++;                                          // the numbers on screen belong to another pilot: an answer in flight is dropped
      requestEval();
    },
  };
}
