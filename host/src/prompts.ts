// The consent queue and the permission prompt's view. Pure (no Electron): the host window that shows the prompt is the caller's
// (hostui/prompt.ts). One prompt is current at a time, first in first out, or one permissions window (the batchable asks of a start-up run,
// answered at once); a prompt waits while no host window is visible; a plugin that goes away takes its prompts with it (the asker gets
// `unavailable`, which is not a decision).
import { paletteClass } from './appearance';
import { coded } from './errors';
import { delta, emptyGranted, itemsIn, wasmGainReviewed, wasmReach, withItems, withoutItems } from './grants';
import { PER_CHARACTER_SCOPES, fromKeys, optionalKeys, perCharacterGroupOf } from './optional';
import type { Answer, Granted, PermissionPrompter, SourceIndex } from './grants';
import { OFFICIAL_SOURCE_NAME } from './hostui/sourceview';
import { NOTE_LEAD, backgroundLine, optionalLine, perCharacterNoteTails, perCharacterNoteText, permLines, resetLine, shownHost, wasmLine } from './permtext';
import type { ManifestV1 } from './manifest';
import type { CharacterGroup } from './groups';
import type { PermLine, PromptView, UpdateIdentity } from '../shared/hostui';
import type { ChannelAsk } from './chat';

/**
 * `batch` (grants.ts GrantAsk): the ask comes from the start-up run (loader.ts `startAll`) and may join the permissions window; absent
 * on every other ask (reconsider, setEnabled, activate, a lift, a Marketplace install). It only reaches the presentation layer: grants semantics do not read it.
 */
export type AskRequest = Parameters<PermissionPrompter['ask']>[0];
export type { Answer };

/** The most members a permissions window holds (hostui/prompt.ts checks an answer's length against it); further batchable asks wait for the next window. */
export const MAX_BATCH = 64;

type Entry<T> = { id: string; pluginId: string; item: T; batchable: boolean; resolve(a: Answer): void; reject(e: unknown): void };
export type Current<T> = { id: string; pluginId: string; item: T };
/** The permissions window: the batchable asks of one start-up run answered at once. `id` changes whenever a member leaves or is replaced (the page re-arms its lock). */
export type Batch<T> = { id: string; items: T[]; ids: string[] };

export class PromptQueue<T> {
  private waiting: Entry<T>[] = [];
  private cur: Entry<T> | null = null;
  private announced: Entry<T> | null = null; // the current prompt the listeners last heard about
  private batch: { id: string; members: Entry<T>[] } | null = null; // the open window (never at the same time as `cur`)
  private announcedBatch: string | null = null; // the id of the window the batch listeners last heard about
  private visible = true;
  private holds = new Set<string>(); // reasons the queue shows nothing (the first-run wizard is open)
  private gathering = false; // a batchable entry came in this macrotask: a batchable head is not taken before the defer runs (never a hold on `cur`)
  private formable: () => boolean = () => true;
  private lastFormable = true; // the value of `formable()` at the last settle (recheck compares with it)
  private seq = 0;
  private bseq = 0;
  private served = 0; // prompts answered since the queue was last idle: the "N" of "N of M" counts from the first prompt of a run (a window counts once)
  private currentFns: ((c: Current<T> | null) => void)[] = [];
  private changeFns: (() => void)[] = [];
  private batchFns: ((b: Batch<T> | null) => void)[] = [];
  private readonly defer: (fn: () => void) => void;

  /** `defer` runs its function at the end of the macrotask (default `setImmediate`): the gather of a start-up run waits for it. Tests pass a manual one. */
  constructor(o: { defer?: (fn: () => void) => void } = {}) {
    this.defer = o.defer ?? (fn => { setImmediate(fn); });
  }

  /** A fresh prompt id (the caller builds its view with it, then enqueues). */
  reserve(): string { return `p${++this.seq}`; }

  /** `batchable` (UiPrompter, isBatchable): the entry may join a permissions window with the other batchable entries of its macrotask. */
  enqueue(pluginId: string, item: T, id: string = this.reserve(), o?: { batchable?: boolean }): Promise<Answer> {
    return new Promise<Answer>((resolve, reject) => {
      const batchable = o?.batchable === true;
      this.waiting.push({ id, pluginId, item, batchable, resolve, reject });
      if (batchable && !this.gathering) {
        this.gathering = true;
        this.defer(() => { this.gathering = false; this.settle(); });
      }
      this.settle();
    });
  }

  /**
   * "Review": the plugin's waiting prompt is the next one shown (with `which`, its first one whose item it accepts). The prompt on screen is never replaced: a
   * plugin in the open window is a no-op (it is on screen; `has` answers true for it), and an entry moved to the head shows after the window.
   */
  front(pluginId: string, which?: (item: T) => boolean): void {
    const hit = (e: Entry<T>): boolean => e.pluginId === pluginId && (which === undefined || which(e.item));
    if (this.batch?.members.some(hit)) return;
    const i = this.waiting.findIndex(hit);
    if (i < 0) return;
    const [e] = this.waiting.splice(i, 1);
    this.waiting.unshift(e);
    this.settle();
  }

  /** Drops every prompt of the plugin, the one on screen (or in the window) included; each asker is rejected with `unavailable`. */
  cancel(pluginId: string): void {
    const inBatch = this.batch?.members.filter(e => e.pluginId === pluginId) ?? [];
    const gone = [...(this.cur?.pluginId === pluginId ? [this.cur] : []), ...inBatch, ...this.waiting.filter(e => e.pluginId === pluginId)];
    if (gone.length === 0) return;
    this.waiting = this.waiting.filter(e => e.pluginId !== pluginId);
    if (this.cur?.pluginId === pluginId) this.cur = null;
    if (inBatch.length > 0) this.shrink(e => e.pluginId !== pluginId);
    for (const e of gone) e.reject(coded('unavailable', 'prompt cancelled'));
    this.settle();
  }

  /** The plugin has a prompt on screen, in the open window or waiting; with `which`, one whose item it accepts (main.ts: a permission question, not an ESI write confirmation). */
  has(pluginId: string, which?: (item: T) => boolean): boolean {
    const hit = (e: Entry<T>): boolean => e.pluginId === pluginId && (which === undefined || which(e.item));
    return (this.cur !== null && hit(this.cur)) || (this.batch?.members.some(hit) ?? false) || this.waiting.some(hit);
  }

  /**
   * Takes one prompt out by id, on screen, in the open window or waiting, and gives its asker `a` (an ESI write confirmation closes this way on every result).
   * An id that is not in the line is ignored. The prompt on screen leaves as an answered one does; a window member leaves the window (a new window id).
   */
  withdraw(id: string, a: Answer): void {
    if (this.cur?.id === id) { this.answer(id, a); return; }
    const m = this.batch?.members.find(e => e.id === id);
    if (m) { this.shrink(e => e !== m); m.resolve(a); this.settle(); return; }
    const i = this.waiting.findIndex(e => e.id === id);
    if (i < 0) return;
    const [e] = this.waiting.splice(i, 1);
    e.resolve(a);
    this.settle();
  }

  /** Replaces the item of one prompt by id (the Saving state of an ESI write confirmation); the change listeners hear it, a window member re-arms the window. An unknown id is ignored. */
  replace(id: string, item: T): void {
    const m = this.batch?.members.find(x => x.id === id);
    const e = this.cur?.id === id ? this.cur : m ?? this.waiting.find(x => x.id === id);
    if (!e) return;
    e.item = item;
    if (m && this.batch) this.batch.id = this.batchId();
    this.settle();
  }

  /**
   * Where the current prompt (or the open window, one place) stands in this run of prompts: `n` is its place (answered ones + 1), `of` the run's size now (answered +
   * current + waiting). A run ends when nothing is current or waiting, so a later prompt starts again at 1. Every entry is a plugin's prompt (install, update, runtime or
   * channels). null: none current.
   */
  place(): { n: number; of: number } | null { return this.cur || this.batch ? { n: this.served + 1, of: this.served + 1 + this.waiting.length } : null; }

  /** The single prompt on screen; null while none is, and while a window is open. */
  current(): Current<T> | null { return this.cur ? { id: this.cur.id, pluginId: this.cur.pluginId, item: this.cur.item } : null; }
  /**
   * The prompt that is current (the window's first member while a window is open: it is on screen), or else the first one waiting (it becomes current once a host
   * window shows and no hold is on); null when the line is empty.
   */
  next(): Current<T> | null {
    const e = this.batch?.members[0] ?? this.cur ?? this.waiting[0];
    return e ? { id: e.id, pluginId: e.pluginId, item: e.item } : null;
  }
  /** The open permissions window (copies), or null. */
  currentBatch(): Batch<T> | null {
    const b = this.batch;
    return b ? { id: b.id, items: b.members.map(e => e.item), ids: b.members.map(e => e.id) } : null;
  }

  /** Nothing is current while no host window is visible; the prompt on screen (or the window's members, in order) goes back to the front of the line. */
  setVisible(on: boolean): void {
    if (this.visible === on) return;
    this.visible = on;
    this.settle();
  }

  /** Nothing is current while any hold is on (the first-run wizard); the prompt on screen (or the window's members) goes back to the front of the line. */
  hold(reason: string): void { if (this.holds.has(reason)) return; this.holds.add(reason); this.settle(); }
  /** The hold of `reason` ends; the queue shows its prompts again (a window forms again) when no other hold is on. */
  release(reason: string): void { if (this.holds.delete(reason)) this.settle(); }

  /** Whether a permissions window may form now (hostui/prompt.ts: the main window is open). Read at every settle; default: always. */
  /** It relies on recheck(): the queue reads `fn` only when it settles, so a change of its answer with no other change needs a recheck() to take effect. */
  setFormable(fn: () => boolean): void { this.formable = fn; }
  /** `formable()` may have changed with no other change (a host window opened or closed): the queue settles only when it differs from its value at the last settle. */
  recheck(): void { if (this.canForm() !== this.lastFormable) this.settle(); }
  /** `formable()`, where a throw counts as false: a failing check must not stall the line (the asks show one by one). */
  private canForm(): boolean { try { return this.formable() === true; } catch { return false; } }

  /** The answer to the current prompt; an id that is not the current one is ignored. */
  answer(id: string, a: Answer): void {
    const e = this.cur;
    if (!e || e.id !== id) return;
    this.cur = null;
    this.served++;
    e.resolve(a);
    this.settle();
  }

  /**
   * The answer to the open window: each member gets its own answer from `answers` (by prompt id). false, and nothing resolved: `batchId` is not the open window's id
   * (a stale or unknown one), or `answers` does not hold exactly the window's ids. The window counts as one answered place.
   */
  answerBatch(batchId: string, answers: ReadonlyMap<string, Answer>): boolean {
    const b = this.batch;
    if (!b || b.id !== batchId) return false;
    if (answers.size !== b.members.length || !b.members.every(e => answers.has(e.id))) return false;
    this.batch = null;
    this.served++;
    for (const e of b.members) e.resolve(answers.get(e.id)!);
    this.settle();
    return true;
  }

  /** `fn` hears every change of the current prompt (null: none), once per change. */
  onCurrent(fn: (c: Current<T> | null) => void): void { this.currentFns.push(fn); }
  /** `fn` hears every change of who is waiting or current. */
  onChange(fn: () => void): void { this.changeFns.push(fn); }
  /** `fn` hears every change of the open window, once per change: it forms, it gets a new id, or it closes (null). */
  onBatch(fn: (b: Batch<T> | null) => void): void { this.batchFns.push(fn); }

  private batchId(): string { return `b-${++this.bseq}`; }

  /** The open window keeps the members `keep` accepts: two or more re-arm it (a new id), one shows alone as a single prompt, none closes it. */
  private shrink(keep: (e: Entry<T>) => boolean): void {
    const b = this.batch;
    if (!b) return;
    const left = b.members.filter(keep);
    if (left.length >= 2) { this.batch = { id: this.batchId(), members: left }; return; }
    this.batch = null;
    // The window was open, so the queue is: the one left shows at once, alone, as the current prompt. It does not go back to the front of the line on purpose:
    // there a later batchable ask could form a new window around it.
    if (left.length === 1) this.cur = left[0];
  }

  private settle(): void {
    const open = this.visible && this.holds.size === 0;
    const formable = this.canForm();
    this.lastFormable = formable;
    if (!this.cur && !this.batch && this.waiting.length === 0) this.served = 0; // idle: the next prompt starts a new run
    if (this.cur && !open) { this.waiting.unshift(this.cur); this.cur = null; }
    if (this.batch && (!open || !formable)) { this.waiting.unshift(...this.batch.members); this.batch = null; }
    if (!this.cur && !this.batch && open) {
      const head = this.waiting[0];
      if (head === undefined) { /* nothing waits */ } else if (!head.batchable) this.cur = this.waiting.shift() ?? null;
      else if (!this.gathering) {
        const take = formable ? this.waiting.filter(e => e.batchable).slice(0, MAX_BATCH) : [];
        if (take.length >= 2) {
          this.waiting = this.waiting.filter(e => !take.includes(e));
          this.batch = { id: this.batchId(), members: take };
        } else this.cur = this.waiting.shift() ?? null;
      }
    }
    if (this.cur !== this.announced) {
      this.announced = this.cur;
      for (const fn of [...this.currentFns]) { try { fn(this.current()); } catch { /* a listener must not stop the queue */ } }
    }
    const bid = this.batch?.id ?? null;
    if (bid !== this.announcedBatch) {
      this.announcedBatch = bid;
      for (const fn of [...this.batchFns]) { try { fn(this.currentBatch()); } catch { /* idem */ } }
    }
    for (const fn of [...this.changeFns]) { try { fn(); } catch { /* idem */ } }
  }
}

export type ViewCtx = {
  id: string; colorClass: string;
  /** The plugin's view is shown when it asks (a runtime request). */
  viewShown: boolean;
  /** The manifest sets `suspendUnderPressure`: the Background line says the host may stop the plugin when memory runs low. */
  suspendUnderPressure?: boolean;
  /**
   * The permission lines of `g`, a part of the whole grant `whole` (no `background` line: the view adds it). `reach`: the whole with every new optional item on, which
   * names who data could reach (permtext.ts PermCtx `reach`).
   */
  lines: (g: Granted, whole: Granted, reach: Granted) => PermLine[];
  /**
   * API 1.30.0: the manifest the prompt is about sets `wasm`; absent: it does not. The view adds the WebAssembly line once, after the required
   * rows and before the optional ones, never from `lines` and never in Unchanged since. `reach`: the reach sentence (grants.ts wasmReach); `gained`: a
   * staged update whose registered version lacks it (the line is new on an update prompt, like a new background); `source`: the source sentence's words (wasmSourceText).
   */
  wasm?: { reach: boolean; gained: boolean; source: string | null };
};

/** A copy of an update's identity change (the page never holds the request's own objects). */
const identityCopy = (i: UpdateIdentity): UpdateIdentity => ({
  manual: i.manual, ...(i.author ? { author: { ...i.author } } : {}), ...(i.name ? { name: { ...i.name } } : {}),
});

/** Whether the per-character note shows and its words; the page reads the same rules (host/shared/promptnote.ts). */
export { perCharacterNoteShown, perCharacterNoteWords } from './promptnote.gen';

/** What the page draws for a request (pure). */
/** The Source row's fields of a view: the host names the official index itself; no index named, no fields (the page draws no row). */
function sourceRowOf(x: SourceIndex | undefined): Pick<PromptView, 'sourceKind' | 'sourceName'> {
  if (x === undefined) return {};
  return x.kind === 'official' ? { sourceKind: 'official', sourceName: OFFICIAL_SOURCE_NAME } : { sourceKind: 'private', sourceName: x.name };
}

export function buildPromptView(req: AskRequest, ctx: ViewCtx): PromptView {
  const upd = req.previous !== undefined;
  const mark = (l: PermLine): PermLine => (upd && req.by === undefined ? { ...l, new: true } : l); // an ask about optional items of an installed plugin (`by`) is a request, not an update: nothing is "new"
  // Optional items: the new ones get a line each (and a switch) after the required lines; the required lines hold none of them.
  const newOptional = itemsIn(req.delta, req.optional ?? {});
  // Both lists are parts of the requested grant: the names facts read the whole of it, not the part drawn. The new optional items are left out of that whole
  // (every switch off is the worst case), so a row may overstate what the plugin sees (a way out it has only when a switch is on) and never understates it. Who the
  // data could reach is named from the whole with them (every switch on, `reach`), so that text never understates either.
  const whole = withoutItems(req.requested, newOptional);
  const real = (g: Granted): PermLine[] => ctx.lines(g, whole, req.requested).filter(l => l.kind !== 'background' && l.kind !== 'wasm'); // the view adds both itself, once
  // The kinds grants.ts pre-granted get no line, neither among the asked lines nor under Unchanged. The guard is never computed again here.
  const pre = new Set<string>(req.preGranted ?? []);
  const notPre = (ls: PermLine[]): PermLine[] => (pre.size === 0 ? ls : ls.filter(l => !pre.has(l.kind)));
  const optKeys = optionalKeys(newOptional);
  // Asked about localNetwork alone: its row also lists the servers the plugin declares, which the switch is about.
  const sole = req.optionalOnly === true && optKeys.length === 1 && optKeys[0] === 'localNetwork';
  const optLines = optKeys.flatMap(key => {
    const one = real(withItems(emptyGranted(), fromKeys([key])))[0];
    const l = optionalLine(key, one);
    return l === null ? [] : [mark(sole ? { ...l, mono: req.requested.network.map(shownHost) } : l)];
  });
  const wasm = ctx.wasm === undefined ? [] : [wasmLine({ reach: ctx.wasm.reach, source: ctx.wasm.source })].map(l => (ctx.wasm?.gained === true ? mark(l) : l));
  const lines: PermLine[] = [
    // A notice about what happens to the stored data, not a permission: never "new". Where only optional items are asked in place, the plugin did not ask (no `by`) and no optional
    // item alone fires the reset (no `resetWhen`), the required part fires it: a refusal keeps the update and clears the data too (grants.ts), so the row says it is cleared either way
    // An ask whose Deny keeps the plugin running (`denyRevokes`, option e) clears nothing on a Deny: the row says the data is cleared if the user allows it.
    ...(req.reset ? [resetLine(req.plugin.name, req.optionalOnly === true && req.by === undefined && (req.resetWhen === undefined || req.resetWhen.length === 0), (req.denyRevokes?.length ?? 0) > 0)] : []),
    ...notPre(real(withoutItems(req.delta, newOptional))).map(mark),
    ...wasm, // after the required rows, before the optional ones; new only when the update gains it
    ...optLines,
    ...(req.background ? [req.previous?.background === true ? backgroundLine(ctx.suspendUnderPressure) : mark(backgroundLine(ctx.suspendUnderPressure))] : []), // new only when the plugin did not run in the background before
  ];
  const asked = req.delta.characters !== 'none';
  // One note in every prompt with a marked optional row (install, update, a later request, a Privacy switch), drawn while one of them is on. A marked
  // scope asked as required is per character too: Allow starts no sign-in for it either, so the note shows whatever the switches.
  const perKeys = optLines.flatMap(l => (l.perCharacter && l.optional ? [l.optional.key] : []));
  const perReq = withoutItems(req.delta, newOptional).esi.filter(s => PER_CHARACTER_SCOPES.has(s));
  const perRequired = perReq.length > 0;
  // The note's words follow the groups of the marked scopes (corporation data, saving fittings), each once, in the rows' order.
  const perScopes = [...perReq, ...(fromKeys(perKeys).esi ?? [])];
  // The note split per group, so the page shows the words of the groups whose rows are on (perCharacterNoteWords); every group on
  // reads `text`, the whole note.
  // Each group's text is its tail; the lead shows once before the groups that are on. Every grant of an installed plugin (an update, a
  // permissions.request ask by the plugin, a Privacy switch by the user) also passes the scopes the plugin held before (`previous`), so a
  // group that gains a scope carries its Turn on again sentence. An install has no `previous`: no sentence.
  const groupOfKey = (key: string): string | undefined => perCharacterGroupOf(fromKeys([key]).esi?.[0] ?? '');
  const heldBefore = req.previous?.granted.esi ?? [];
  const perGroups = perCharacterNoteTails(perScopes, heldBefore).map(({ group: g, text }) => ({
    text, keys: perKeys.filter(k => groupOfKey(k) === g),
    ...(perReq.some(s => perCharacterGroupOf(s) === g) ? { required: true as const } : {}),
  }));
  return {
    id: ctx.id, pluginId: req.plugin.id, name: req.plugin.name, ...(req.plugin.author !== undefined ? { author: req.plugin.author } : {}), version: req.plugin.version,
    colorClass: ctx.colorClass, kind: ctx.viewShown ? 'runtime' : upd ? 'update' : 'install',
    lines, unchanged: notPre(real(delta(req.delta, req.requested))),
    ...(req.previous ? { previousVersion: req.previous.version } : {}),
    charactersAsked: asked, ...(asked ? { charactersLevel: req.delta.characters === 'all' ? 'all' as const : 'selected' as const } : {}),
    ...(req.source !== undefined ? { source: req.source } : {}), ...(req.keep !== undefined ? { keepVersion: req.keep } : {}),
    ...sourceRowOf(req.sourceIndex), // The index as the host named it
    ...(req.identity !== undefined ? { identity: identityCopy(req.identity) } : {}),
    ...(req.by !== undefined ? { by: req.by } : {}), ...(req.optionalOnly === true ? { optionalOnly: true as const } : {}), ...(req.resetWhen !== undefined && req.resetWhen.length > 0 ? { resetWhen: [...req.resetWhen] } : {}),
    ...(req.denyRevokes !== undefined && req.denyRevokes.length > 0 ? { denyRuns: true as const } : {}), // option e: a Deny keeps the plugin running (the lead says so)
    ...(perKeys.length > 0 || perRequired ? { perCharacterNote: { text: perCharacterNoteText(perScopes, heldBefore), lead: NOTE_LEAD, keys: perKeys, ...(perRequired ? { required: true as const } : {}), groups: perGroups } } : {}),
  };
}

/**
 * The words of the WebAssembly line's source sentence, by the route the ask names: a private source by the name the Source row
 * shows (sourceRowOf), a copy from the Developer folder (`fromFolder`) and any other manual copy by fixed words. null (no sentence): the official index, a bundled
 * plugin, a market copy whose index the ask does not name, and an ask that names no source (a Privacy re-ask): the line never names a source the host did not.
 */
export function wasmSourceText(req: Pick<AskRequest, 'source' | 'sourceIndex'>, fromFolder: boolean): string | null {
  if (req.source === undefined || req.source === 'bundled') return null;
  if (req.sourceIndex !== undefined) return req.sourceIndex.kind === 'private' ? req.sourceIndex.name : null;
  if (fromFolder) return 'your Developer folder';
  return req.source === 'manual' ? 'a file you installed' : null;
}

/**
 * The product's prompt view (main.ts): the request's own staged manifest when it names one of the same id (an install or a staged update,
 * grants.ts `staged`: the registry holds no manifest of it yet, or the older version), else the registry's. A staged ask is never a
 * runtime one (the plugin's shown view is the installed copy, not the version asked about). A plugin with neither throws `unavailable`:
 * the ask fails, which is not the user's answer. `fromFolder` (main.ts: the Developer folder's plugin) names that route in the WebAssembly line.
 */
export function productPromptView(d: {
  reserve(): string; manifestOf(id: string): ManifestV1 | undefined; isViewShown(id: string): boolean; colorClass(m: ManifestV1): string; fromFolder?(id: string): boolean;
}): (req: AskRequest) => PromptView {
  return req => {
    const staged = req.staged !== undefined && req.staged.id === req.plugin.id ? req.staged : undefined;
    const registered = d.manifestOf(req.plugin.id);
    const m = staged ?? registered;
    if (!m) throw coded('unavailable', 'plugin is not registered');
    // The line follows the manifest asked about; it is gained when a staged copy turns it on over the registered version, or makes
    // outside code possible over a registered version that had it with no way out (grants.ts wasmGainReviewed).
    const wasm = m.wasm === true ? {
      wasm: {
        reach: wasmReach(m), source: wasmSourceText(req, d.fromFolder?.(m.id) === true),
        gained: staged !== undefined && registered !== undefined && (registered.wasm !== true || wasmGainReviewed(m, registered)),
      },
    } : {};
    return buildPromptView(req, {
      id: d.reserve(), colorClass: d.colorClass(m), viewShown: staged === undefined && d.isViewShown(m.id), suspendUnderPressure: m.suspendUnderPressure === true, ...wasm,
      lines: (g, whole, reach) => permLines(g, {
        background: false, wasm: false, providers: req.providers, provides: (m.contributes.services?.length ?? 0) > 0,
        providerNames: pid => d.manifestOf(pid)?.name ?? pid, characterCount: () => null, whole, reach,
      }),
    });
  };
}

/**
 * The product's prompter over `queue`, its view from productPromptView with the plugin host `host()` (read at each ask: the host is made
 * after the prompter) and the plugin palette (main.ts and the market test mode make it here, once).
 */
export function productPrompter(
  queue: PromptQueue<PromptView>, host: () => { registry: { manifestOf(id: string): ManifestV1 | undefined }; isViewShown(id: string): boolean } | undefined,
  fromFolder?: (id: string) => boolean,
): UiPrompter {
  return new UiPrompter({
    queue,
    view: productPromptView({
      reserve: () => queue.reserve(), manifestOf: id => host()?.registry.manifestOf(id), isViewShown: id => host()?.isViewShown(id) ?? false, colorClass: paletteClass,
      ...(fromFolder ? { fromFolder } : {}),
    }),
  });
}

/** The channel picker through the same queue: it waits like any prompt, in the same place, and goes with its plugin. The view holds the seen names and only host pages read it. */
export function productChannelAsk(queue: PromptQueue<PromptView>, host: () => { registry: { manifestOf(id: string): ManifestV1 | undefined; sourceOf(id: string): PromptView['source'] } } | undefined): ChannelAsk {
  return (pluginId, seen, picked) => {
    const m = host()?.registry.manifestOf(pluginId);
    if (!m) throw coded('unavailable', 'plugin is not registered');
    const id = queue.reserve();
    const source = host()?.registry.sourceOf(pluginId);
    return queue.enqueue(pluginId, {
      id, pluginId, name: m.name, ...(m.author !== undefined ? { author: m.author } : {}), version: m.version, colorClass: paletteClass(m), kind: 'channels',
      lines: [], unchanged: [], charactersAsked: false, channels: { seen: [...seen], picked: [...picked] }, ...(source !== undefined ? { source } : {}),
    }, id);
  };
}

/** The product's prompter: the request goes into the queue and the user's answer comes back. */
export class UiPrompter implements PermissionPrompter {
  constructor(private readonly d: { queue: PromptQueue<PromptView>; view: (req: AskRequest) => PromptView }) {}
  ask(req: AskRequest): Promise<Answer> {
    const v = this.d.view(req);
    return this.d.queue.enqueue(req.plugin.id, v, v.id, isBatchable(req, v) ? { batchable: true } : undefined);
  }
}

/**
 * Whether an ask may join the permissions window: a start-up ask (`batch`) about an install or an update (never a runtime ask or the
 * channel picker; which host window is open is `formable()`'s question, at show time), with no reset row, no identity change, no ask about optional items (`by`,
 * `optionalOnly`) and not a confirmation of an action the user started (`staged`). An update whose Deny keeps the plugin running (`denyRuns`) stays batchable.
 */
export function isBatchable(req: AskRequest, view: PromptView): boolean {
  return req.batch === true && (view.kind === 'install' || view.kind === 'update')
    && req.reset !== true && (req.resetWhen?.length ?? 0) === 0 && view.resetWhen === undefined && !view.lines.some(l => l.kind === 'reset')
    && req.identity === undefined && view.identity === undefined && req.by === undefined && view.by === undefined
    && req.staged === undefined && req.optionalOnly !== true && view.optionalOnly !== true && view.channels === undefined;
}

/** The picker's groups: the user's groups with the characters the vault knows, then the ungrouped ones under "Characters". */
export function groupCharacters(chars: readonly { id: number; name: string }[], groups: readonly CharacterGroup[]): { name: string; characters: { id: number; name: string }[] }[] {
  const byId = new Map(chars.map(c => [c.id, c]));
  const used = new Set<number>();
  const out: { name: string; characters: { id: number; name: string }[] }[] = [];
  for (const g of groups) {
    const members = g.characterIds.filter(id => byId.has(id)).map(id => { used.add(id); return { id, name: byId.get(id)!.name }; });
    if (members.length > 0) out.push({ name: g.name, characters: members });
  }
  const rest = chars.filter(c => !used.has(c.id)).map(c => ({ id: c.id, name: c.name }));
  if (rest.length > 0) out.push({ name: 'Characters', characters: rest });
  return out;
}
