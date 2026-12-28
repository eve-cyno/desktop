// The proposals dock controller: what the dock shows, as a model the view draws. VIEW ONLY here: cards are computed (checking, pending, bad, uncertain, stale,
// accepted) from the stored proposals and from evaluations the page makes itself (a proposal carries no numbers). The actions are the person's: Accept as draft, Preview, Reject,
// Dismiss all, an answer's Dismiss and the share prompt all need a trusted event (isTrusted), and no service method reaches any of them.
// AI-off: the controller is built with the app and only listens. Until a proposal is stored or AI Chat answered askInfo ready it makes no engine call, no store read and no model;
// `visible` is false and the view draws nothing. Page memory only: the ask text of the session, the answers, the collapse of a group, the accepted marks and the
// cache of the evaluations. The only stored thing is the pin (`dockPinned` in ui:v1, written by the app).
import type { EngineClient, EngineFit, Evaluation, SkillInput } from '../engine/types.js';
import { draftFromProposal } from '../logic/accept.js';
import { buildCompare, capsOf, statsFromEvaluation, type CompareTable, type StatKey } from '../logic/compare.js';
import type { HullRef } from '../logic/batch.js';
import type { ChangeLine } from '../logic/solver.js';
import type { Proposal, ProposalSkill } from '../logic/proposals.js';
import { ANSWER_MAX, cardState, cleanPolicy, groupByAsk, ownerOf, stripProposal, type CardState } from '../logic/proposals.js';
import { sv14Line } from '../logic/solver.js';
import { askTime, changeCount, changedTypeIds, consumerName, countText, cutAsk, figuresLine, figuresOf, moduleChanges, type Figures } from '../logic/dock.js';
import { t } from '../logic/strings.js';
import { violationLines } from '../logic/violations.js';
import { cleanLine, cleanText } from '../pages/sanitize.js';
import type { SkillSource } from '../logic/skillsource.js';
import type { LibraryStore } from '../store/types.js';
import type { Assist } from './assist.js';
import type { AskClient } from './askclient.js';

/** The buttons of a card: a ready card and an uncertain one have the first three, a bad one and a stale one the same with Accept disabled, an accepted one Open draft, a checking one none. */
export type CardAction = 'preview' | 'accept' | 'reject' | 'open';
export interface CardModel {
  id: string;
  state: CardState;
  actions: CardAction[];
  /** Bad and stale cards draw Accept as draft, disabled. */
  acceptDisabled: boolean;
  /** Model text: draw with textContent and dir="auto". */
  title: string;
  /** "From {consumer} · {skill}"; null on an accepted card. */
  meta: string | null;
  /** The sentence under the title: a bad, uncertain, stale or accepted card (checking has none: the view draws its own checking layout). */
  line: string | null;
  /** The figures line of a ready card. */
  figures: string | null;
  /** The model's note, a quote (untrusted). */
  note: string | null;
  /** On a ready card: the rule the solver ran under when no rule was asked for; null for every other card. */
  rule: string | null;
}
export interface GroupHeader {
  /** The accessible name of the group: "Asked {time}". */
  label: string;
  /** The text of the header as drawn: "Asked {time}: '{text}'" in the session (the text cut at 80), "Asked {time}" after a restart. */
  text: string;
  /** In the session the whole request, for the tooltip, and the sentence with the whole request for the screen-reader span. Null after a restart (the text is never stored). */
  full: string | null;
  sr: string | null;
  count: string;
  collapsed: boolean;
}
export interface GroupModel { key: string; header: GroupHeader | null; cards: CardModel[] }
/** The line of a finished batch the model started. Its results are not in the library: the card has no action, no Open results. */
export interface BatchModel { askId: string; text: string }
/** The share prompt: the person is named by the display name, never by the id. `id` is for the action only and is never drawn. */
export interface ShareModel { id: number; text: string }
/** The Preview (board-proposals, board-compare): the proposal beside its base, both under the proposal's skills, computed here. */
export interface PreviewModel {
  id: string;
  /** The header: the ship, the proposal's title, and whether Accept as draft is offered. */
  ship: string; name: string; canAccept: boolean;
  /** Accept as draft is drawn but cannot be pressed (bad and stale cards). */
  acceptDisabled: boolean;
  skillLabel: string;
  /** One column per fit shown: the base and the proposal, or the proposal alone when there is no base. */
  subs: string[];
  /** False: the proposal is shown alone (no base to put it beside). */
  hasBase: boolean;
  /** The card's count of changes (drones included). */
  count: number;
  /** Real-skill numbers: the Estimated flag. */
  estimated: boolean;
  /** The All skills V sentence when the pilot's skills could not be read and the numbers are All skills V; else null. */
  note: string | null;
  changes: ChangeLine[];
  table: CompareTable;
  caps: Array<Partial<Record<StatKey, number>>>;
}
export interface AnswerModel { askId: string; meta: string; text: string }
export interface DockModel {
  /** With `visible: false` nothing is drawn. */
  visible: boolean;
  pinned: boolean;
  /** Something new arrived that the user has not acknowledged. */
  removedOldest: boolean;
  /** Pinned and nothing to show. */
  empty: boolean;
  groups: GroupModel[];
  batches: BatchModel[];
  answers: AnswerModel[];
  /** Share prompt cards, oldest request first. */
  shares: ShareModel[];
  /** The open Preview, or null. */
  preview: PreviewModel | null;
}

export interface Dock {
  model(): DockModel;
  subscribe(fn: () => void): () => void;
  /** Keep open. */
  setPinned(on: boolean): void;
  /** Close: hides the dock until something new arrives; acknowledges the new-arrival signal. */
  close(): void;
  /** Collapse and Expand of one group (`key` is the group's key). */
  toggleGroup(key: string): void;
  /** The ask field tells the dock the request it sent, for the header of a group. Page memory; the dock keeps the last 20. */
  noteAsk(askId: string, text: string): void;
  /** A card is accepted: page memory. `draftId` is the row Open draft opens. */
  noteAccepted(proposalId: string, draftName: string, draftId?: string): void;
  /** Accept as draft. The person's click only (`trusted`). The engine computes the proposal again and decides; true when exactly one Local draft was made. */
  accept(proposalId: string, trusted: boolean): Promise<boolean>;
  /** Reject: the stored row goes. Trusted only. */
  reject(proposalId: string, trusted: boolean): Promise<boolean>;
  /** Dismiss all of one ask (`key` is the group's key). Trusted only. */
  dismissGroup(key: string, trusted: boolean): Promise<boolean>;
  /** Dismiss of an answer. Trusted only; page memory. */
  dismissAnswer(askId: string, trusted: boolean): boolean;
  /** Share prompt: Share until Fit manager closes. Trusted only; goes through the same gate as the switch in Skills. */
  share(characterId: number, trusted: boolean): boolean;
  /** Share prompt: Not now. */
  notNow(characterId: number): void;
  /** Preview: opens the proposal beside its base. False when there is no base to put it beside. */
  preview(proposalId: string): Promise<boolean>;
  closePreview(): void;
  /** Open draft. */
  openDraft(proposalId: string): Promise<boolean>;
  /** Show in dock and F6: opens a dock that Close hid. Never touches the pin. */
  open(): void;
  /** Something the controller cannot see changed (the pin was restored): the view draws again. */
  refresh(): void;
  /** The tree reloaded: the base fit of each shown card is looked at again (the card may be stale). */
  recheck(): void;
  stop(): void;
}

export interface DockDeps {
  assist: Assist;
  ask: Pick<AskClient, 'state' | 'subscribe' | 'listed'>;
  engine: EngineClient;
  skills: Pick<SkillSource, 'inputFor' | 'snapshot' | 'read' | 'onChange'>;
  /** The open store, or null before the start and after the stop. */
  store(): LibraryStore | null;
  characters(): Array<{ id: number; name: string }>;
  formatTime(ms: number): string;
  now(): number;
  pinned(): boolean;
  setPinned(on: boolean): void;
  /** For Accept as draft: a new id, the hull list (the draft row names its ship), the tree reload that follows a store write, and Open draft. */
  newId(): string;
  hulls(): Promise<HullRef[]>;
  reload(): Promise<void>;
  openDraft(rowId: string): Promise<void>;
}

interface Entry {
  figures: Figures;
  base: Figures | null;
  changes: number | null;
  violation: string | null;
  /** What the page asked the skill source for when this entry was made (the JSON of `inputFor`, 'null' for a pilot whose skills are not held): the entry is redone only when this changes. */
  asked: string;
  /** The pilot's skills could not be read: the numbers are under All skills V. */
  unread: boolean;
  /** The hash of the base row today: null when the row is gone, absent when the proposal has no library base. */
  baseNow?: string | null;
}

const MAX_TEXTS = 20;
/** A share prompt card ignores Share for this long after it first appeared. */
const SHARE_GRACE_MS = 1000;

export function createDock(deps: DockDeps): Dock {
  const listeners = new Set<() => void>();
  const entries = new Map<string, Entry>();
  const running = new Set<string>();
  const readTried = new Set<number>();
  const texts = new Map<string, string>();
  /** An accepted card is page memory: the stored row is gone once the draft is written, so the card keeps its own copy of the proposal. */
  const accepted = new Map<string, { name: string; draftId?: string; proposal?: Proposal }>();
  const shownAt = new Map<number, number>();
  const dismissed = new Set<string>();
  const accepting = new Set<string>();
  let previewing: { id: string; model: PreviewModel; draft: Proposal } | null = null;
  let previewToken = 0;
  const collapsed = new Set<string>();
  const answeredAt = new Map<string, number>();
  const seen = new Set<string>();
  let closed = false;
  let stopped = false;

  const emit = (): void => { for (const fn of [...listeners]) { try { fn(); } catch { /* a view's error never reaches the controller */ } } };

  /** The skill source turns the stored CHOICE into the engine's input (the one place that does); null for a character whose skills are not held. */
  const inputOf = (s: ProposalSkill): SkillInput | null => deps.skills.inputFor(s);

  async function names(fit: EngineFit, ev: Evaluation): Promise<Map<number, string>> {
    const ids = new Set<number>([fit.hullTypeId, ...fit.modules.flatMap((m) => [m.typeId, ...(m.chargeTypeId === undefined ? [] : [m.chargeTypeId])])]);
    for (const v of ev.violations) { if (v.subject) ids.add(v.subject.typeId); if (v.skill) ids.add(v.skill.typeId); }
    try { const info = await deps.engine.itemInfo([...ids].filter((i) => i > 0)); return new Map([...info].map(([k, v]) => [k, v.name])); } catch { return new Map(); }
  }

  const askedOf = (p: Proposal): string => JSON.stringify(inputOf(p.skill));

  /** True when the proposal should be tried again (its pilot's skills were just read, or the input changed while it ran). */
  async function compute(p: Proposal): Promise<boolean> {
    const asked = askedOf(p);
    let input = inputOf(p.skill);
    let unread = false;
    if (input === null) {
      // a character whose skills are not held: read them once (the user shared this character for this proposal; the read is the same as choosing it in Skills)
      if (p.skill.kind === 'character' && !readTried.has(p.skill.characterId)) {
        readTried.add(p.skill.characterId);
        try { await deps.skills.read(p.skill.characterId); } catch { /* the second look below takes All skills V */ }
        return true;
      }
      // the one read failed (or there is no character to read): the numbers are All skills V and the card says so; the first success of a later read redoes the card
      input = { kind: 'allV' }; unread = true;
    }
    const store = deps.store();
    const ev = await deps.engine.evaluate(p.body.fit, input, undefined, 'idle');
    let baseNow: string | null | undefined;
    let base: Figures | null = null; let changes: number | null = null;
    const libraryId = p.base?.libraryId;
    if (libraryId !== undefined && store !== null) {
      const row = (await store.rowsByIds([libraryId]))[0];
      baseNow = row === undefined ? null : row.hash;
      if (row !== undefined) {
        const body = await store.body(libraryId);
        if (body !== null) {
          base = figuresOf(await deps.engine.evaluate(body.fit, input, undefined, 'idle'));
          changes = changeCount(body.fit, p.body.fit);
        }
      }
    }
    const figures = figuresOf(ev);
    let violation: string | null = null;
    if (!figures.valid) {
      const lookup = await names(p.body.fit, ev);
      const lines = violationLines(ev.violations.filter((v) => v.severity === 'hard'), { fit: p.body.fit, name: (id) => lookup.get(id) });
      violation = lines[0]?.text ?? null;                                         // null: no line to name (the card then says only that it does not fit)
    }
    if (stopped) return false;
    if (askedOf(p) !== asked) return true;                                        // the pilot's skills changed while this ran
    entries.set(p.id, { figures, base, changes, violation, asked, unread, ...(baseNow === undefined ? {} : { baseNow }) });
    return false;
  }

  /** Starts the evaluation of every stored proposal that has none. Idle until there is one. */
  async function sync(): Promise<void> {
    if (stopped) return;
    const todo = deps.assist.state().inbox.filter((p) => !entries.has(p.id) && !running.has(p.id));
    for (const p of todo) {
      running.add(p.id);
      void (async () => {
        let again = false;
        try { again = await compute(p); } catch { /* the engine is down or the store failed: the card stays checking until the next sync */ } finally { running.delete(p.id); }
        if (stopped) return;
        if (again) void sync();
        emit();
      })();
    }
  }

  const skillName = (s: ProposalSkill): string => {
    if (s.kind !== 'character') return t(s.kind === 'allV' ? 'fm.ed.9.allV' : 'fm.ed.9.allZero');
    const who = deps.characters().find((c) => c.id === s.characterId);
    return who === undefined ? t('fm.dk.char.unknown') : cleanLine(who.name);              // a pilot the page does not list: a neutral string, never the id
  };
  const skillLabel = (s: ProposalSkill): string => {
    if (s.kind === 'allV') return t('fm.ed.9.allV');
    if (s.kind === 'allZero') return t('fm.ed.9.allZero');
    const who = deps.characters().find((c) => c.id === s.characterId);
    const name = who === undefined ? t('fm.dk.char.unknown') : cleanLine(who.name);   // a pilot the page does not list: never labelled All skills V (a wrong basis), and never the id
    const snap = who === undefined ? null : deps.skills.snapshot(s.characterId);
    return snap === null ? name : t('fm.ed.9.char', { name, time: deps.formatTime(snap.asOf) });
  };

  /** The solver rule on a ready card, from the stored `policy` checked again here (a profile row is data from disk). */
  function ruleOf(p: Proposal): string | null {
    const pol = cleanPolicy(p.policy);
    if (pol === null) return null;
    return sv14Line(pol.kind, pol.baseline);
  }

  function cardOf(p: Proposal): CardModel {
    const e = entries.get(p.id);
    const done = accepted.has(p.id);
    const state = cardState(p, {
      ...(e === undefined ? {} : { check: { valid: e.figures.valid, uncertain: e.figures.effect !== null || e.unread } }),
      ...(e === undefined || e.baseNow === undefined ? {} : { baseNow: e.baseNow }),
      accepted: done,
    });
    const meta = state === 'accepted' ? null : t('fm.dk.3.meta', { consumer: consumerName(p.consumer), skill: skillLabel(p.skill) });
    let line: string | null = null;
    if (state === 'accepted') line = t('fm.dk.6', { name: cleanLine(accepted.get(p.id)?.name ?? '') });
    else if (state === 'stale') line = t('fm.dk.7');
    else if (state === 'bad') line = e?.violation ? t('fm.dk.4', { violation: e.violation }) : `${t('fm.ed.8.header')}.`;
    else if (state === 'uncertain') line = e?.unread === true ? t('fm.sk.4', { name: skillName(p.skill) }) : t('fm.dk.5', { effect: e?.figures.effect ?? '' });
    const figures = state === 'pending' && e !== undefined && e.base !== null && e.changes !== null ? figuresLine(e.changes, e.base, e.figures) : null;
    const actions: CardAction[] = state === 'accepted' ? ['open'] : state === 'checking' ? [] : ['preview', 'accept', 'reject'];
    return {
      id: p.id, state, actions, acceptDisabled: state === 'bad' || state === 'stale', title: p.title, meta, line, figures, note: state === 'pending' && p.note !== undefined && p.note.trim() !== '' ? p.note : null,
      rule: state === 'pending' || state === 'uncertain' ? ruleOf(p) : null,
    };
  }

  function answersOf(inboxAsks: ReadonlySet<string>): AnswerModel[] {
    const out: AnswerModel[] = [];
    for (const u of deps.assist.state().asks) {
      if (u.state !== 'done' || u.jobId !== undefined || inboxAsks.has(u.askId) || dismissed.has(u.askId)) continue;
      const text = cleanText(u.answer ?? '').trim();
      if (text === '') continue;
      const at = answeredAt.get(u.askId) ?? deps.now();
      out.push({ askId: u.askId, meta: t('fm.dk.13.m', { consumer: consumerName('dev.evecyno.aichat'), time: askTime(at, deps.now(), deps.formatTime) }), text: Array.from(text).slice(0, ANSWER_MAX).join('') });
    }
    return out.reverse();
  }

  function batchesOf(): BatchModel[] {
    const s = deps.ask.state();
    const askId = s.ask?.askId;
    if (askId === undefined || s.ask?.jobId === undefined || s.job === null || s.job.state !== 'done') return [];
    const title = texts.has(askId) ? cutAsk(texts.get(askId)!).shown : consumerName('dev.evecyno.aichat');
    return [{ askId, text: t('fm.dk.8', { title, ok: String(s.job.withFit), nc: String(s.job.noFit) }) }];
  }

  /** The share prompt: one card per character a consumer asked for and the person has not answered. A character the page does not list gets no card (it cannot be named, so it cannot be consented to). */
  function sharesOf(): ShareModel[] {
    const out: ShareModel[] = [];
    const asked = deps.assist.state().shareRequests;
    for (const id of [...shownAt.keys()]) if (!asked.includes(id)) shownAt.delete(id);
    for (const id of asked) {
      const who = deps.characters().find((c) => c.id === id);
      if (who === undefined) continue;
      if (!shownAt.has(id)) shownAt.set(id, deps.now());
      out.push({ id, text: t('fm.dk.9', { consumer: consumerName('dev.evecyno.aichat'), name: cleanLine(who.name) }) });
    }
    return out;
  }

  /** The Preview of what is still in the inbox; Accept is offered only for a card that can be accepted now. */
  function previewOf(): PreviewModel | null {
    if (previewing === null) return null;
    const p = deps.assist.state().inbox.find((x) => x.id === previewing!.id) ?? accepted.get(previewing.id)?.proposal;
    if (p === undefined) return null;
    const st = cardOf(p).state;
    return { ...previewing.model, canAccept: st === 'pending' || st === 'uncertain', acceptDisabled: st === 'bad' || st === 'stale' };
  }

  /** The pinned empty dock needs the signal that draws the ask bar (AI Chat is listed), not askInfo ready: a dock a user pinned stays on a window whose AI Chat cannot answer yet. */
  const aiListed = (): boolean => deps.ask.listed();

  /** A proposal, answer or batch the dock has not shown before opens a dock that was closed. */
  function reopen(ids: string[]): void {
    let fresh = false;
    for (const id of ids) if (!seen.has(id)) { seen.add(id); fresh = true; }
    if (fresh) closed = false;
  }

  /** Rows that left the inbox (Reject, Dismiss all): their cards' page memory goes with them, and so does a Preview of one of them. */
  function forget(ids: readonly string[]): void {
    for (const id of ids) { entries.delete(id); accepted.delete(id); running.delete(id); if (previewing?.id === id) { previewing = null; previewToken++; } }
  }

  const dock: Dock = {
    model() {
      const st = deps.assist.state();
      const listed = [...st.inbox, ...[...accepted.values()].flatMap((a) => (a.proposal !== undefined && !st.inbox.some((p) => p.id === a.proposal!.id) ? [a.proposal] : []))];
      const inboxAsks = new Set(listed.flatMap((p) => (p.askId === undefined ? [] : [p.askId])));
      const now = deps.now();
      const groups: GroupModel[] = groupByAsk(listed).map((g) => {
        const key = g.askId ?? '';
        const cards = g.items.map(cardOf);
        if (g.askId === null) return { key, header: null, cards };
        const when = askTime(g.askedAt ?? g.items[0]!.createdAt, now, deps.formatTime);
        const typed = texts.get(g.askId);
        const cut = typed === undefined ? null : cutAsk(typed);
        return {
          key, cards,
          header: {
            label: t('fm.dk.14.restart', { time: when }),
            text: cut === null ? t('fm.dk.14.restart', { time: when }) : t('fm.dk.14.text', { time: when, text: cut.shown }),
            full: cut === null ? null : cut.full, sr: cut === null ? null : t('fm.dk.14.text', { time: when, text: cut.full }), count: countText(g.items.length), collapsed: collapsed.has(key),
          },
        };
      });
      const batches = batchesOf();
      const answers = answersOf(inboxAsks);
      const shares = sharesOf();
      const content = groups.length + batches.length + answers.length + shares.length > 0;
      const pinned = deps.pinned();
      const visible = !closed && (content || (pinned && aiListed()));
      return { visible, pinned, removedOldest: st.removedOldest, empty: visible && !content, groups, batches, answers, shares, preview: visible ? previewOf() : null };
    },
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    setPinned(on) { if (deps.pinned() === on) return; deps.setPinned(on); emit(); },
    close() { closed = true; deps.assist.ackRemoved(); emit(); },
    toggleGroup(key) { if (collapsed.has(key)) collapsed.delete(key); else collapsed.add(key); emit(); },
    noteAsk(askId, text) {
      texts.delete(askId); texts.set(askId, text);
      while (texts.size > MAX_TEXTS) texts.delete(texts.keys().next().value as string);
      emit();
    },
    noteAccepted(id, name, draftId) {
      const p = deps.assist.state().inbox.find((x) => x.id === id) ?? accepted.get(id)?.proposal;
      accepted.set(id, { name, ...(draftId === undefined ? {} : { draftId }), ...(p === undefined ? {} : { proposal: p }) }); emit();
    },
    async accept(id, trusted) {
      if (!trusted || stopped || accepting.has(id) || accepted.has(id)) return false;
      const here = (): Proposal | undefined => deps.assist.state().inbox.find((x) => x.id === id);
      const p = here();
      const store = deps.store();
      if (p === undefined || store === null) return false;
      const s0 = cardOf(p).state;
      if (s0 !== 'pending' && s0 !== 'uncertain') return false;
      accepting.add(id);
      try {
        // the engine decides again, here and now, under the proposal's skills (All skills V only where the card says so): nothing on the card is taken on trust
        const input = inputOf(p.skill) ?? { kind: 'allV' as const };
        const written = { ...p.body.fit, cargo: [], implants: [] };                 // what Accept writes (accept.ts): the evaluation, the hash and the search names are of this fit
        const ev = await deps.engine.evaluate(written, input);
        if (!figuresOf(ev).valid) { entries.delete(id); void sync(); emit(); return false; }
        const libraryId = p.base?.libraryId;
        const baseRow = libraryId === undefined ? null : (await store.rowsByIds([libraryId]))[0] ?? null;
        if (libraryId !== undefined && (baseRow === null || baseRow.hash !== p.base!.hash)) {
          const e = entries.get(id); if (e !== undefined) e.baseNow = baseRow === null ? null : baseRow.hash;
          emit(); return false;                                                    // out of date (stale): nothing is made
        }
        const hash = await deps.engine.hash(written);
        const hull = (await deps.hulls().catch(() => [] as HullRef[])).find((h) => h.typeId === p.body.fit.hullTypeId) ?? null;
        const nowIso = new Date(deps.now()).toISOString();
        const draftId = deps.newId();
        // a row held by a pilot may carry that pilot's name; the draft is a NULL-owner Local row, so every name the page knows is stripped first
        const known = [...deps.characters().map((c) => c.name), ...deps.assist.state().shared.map((c) => c.label)];
        const made = draftFromProposal({ proposal: ownerOf(p) === null ? p : stripProposal(p, known), id: draftId, now: nowIso, hash, base: baseRow, hull: hull === null ? null : { name: hull.name, hullClass: hull.hullClass }, runId: p.askId ?? p.id });
        const ids = [...new Set([...p.body.fit.modules.flatMap((m) => [m.typeId, ...(m.chargeTypeId === undefined ? [] : [m.chargeTypeId])]), ...p.body.fit.drones.map((d) => d.typeId)])].filter((i) => i > 0);
        let names: string[] = [];
        try { const info = await deps.engine.itemInfo(ids); names = [...new Set(ids.flatMap((i) => { const n = info.get(i)?.name; return n === undefined ? [] : [n]; }))]; } catch { /* the draft is found by its other words */ }
        if (stopped || here() === undefined) return false;                          // rejected or dismissed while the engine worked: no draft after the row is gone
        const res = await store.put([{ row: made.row, body: made.body, owner: null, names }]);
        if (res.added === 0) return false;
        if (made.origin !== null) await store.origins.put(made.origin, made.origin.characterId);
        await deps.reload().catch(() => undefined);
        if (stopped) return true;
        if (previewing?.id === id) previewing = null;
        dock.noteAccepted(id, made.row.name, made.row.id);                          // the card keeps its copy; then the stored row goes (+1 draft, -that row)
        await deps.assist.removeProposals([id]);
        return true;
      } catch { return false; } finally { accepting.delete(id); }
    },
    async reject(id, trusted) {
      if (!trusted || stopped) return false;
      const gone = await deps.assist.removeProposals([id]);
      if (gone.length === 0) return false;
      forget(gone);
      return true;
    },
    async dismissGroup(key, trusted) {
      if (!trusted || stopped) return false;
      const ids = deps.assist.state().inbox.filter((p) => (p.askId ?? '') === key).map((p) => p.id);
      if (ids.length === 0) return false;
      const gone = await deps.assist.removeProposals(ids);
      forget(gone);
      return gone.length > 0;
    },
    dismissAnswer(askId, trusted) {
      if (!trusted || stopped) return false;
      dismissed.add(askId); emit();
      return true;
    },
    share(characterId, trusted) {
      if (!trusted || stopped) return false;
      const since = shownAt.get(characterId);
      if (since !== undefined && deps.now() - since < SHARE_GRACE_MS) return false;       // a card that just appeared takes no click: it must not jump under the pointer
      return deps.assist.setShared(characterId, true, true);
    },
    notNow(characterId) { if (!stopped) deps.assist.dismissRequest(characterId); },
    async preview(id) {
      if (stopped) return false;
      const p = deps.assist.state().inbox.find((x) => x.id === id) ?? accepted.get(id)?.proposal;
      const store = deps.store();
      if (p === undefined || store === null) return false;
      const token = ++previewToken;
      try {
        const libraryId = p.base?.libraryId;
        const baseBody = libraryId === undefined ? null : await store.body(libraryId);
        const held = inputOf(p.skill);                                              // null: the pilot's skills are not held, the numbers are All skills V
        const input = held ?? { kind: 'allV' as const };
        const evNext = await deps.engine.evaluate(p.body.fit, input);
        const evBase = baseBody === null ? null : await deps.engine.evaluate(baseBody.fit, input);
        const from: EngineFit = baseBody?.fit ?? { ...p.body.fit, modules: [], drones: [], cargo: [] };       // no base: every line is an addition
        let info = new Map<number, string>();
        try { info = new Map([...(await deps.engine.itemInfo(changedTypeIds(from, p.body.fit)))].map(([k, v]) => [k, v.name])); } catch { /* a line then names the type id; the table is the engine's */ }
        const ship = (await deps.hulls().catch(() => [] as HullRef[])).find((h) => h.typeId === p.body.fit.hullTypeId)?.name ?? '';
        if (stopped || token !== previewToken) return false;
        const unread = held === null && p.skill.kind === 'character';
        const label = unread ? t('fm.ed.9.allV') : skillLabel(p.skill);              // the basis the numbers really have
        const baseName = cleanLine(p.base?.name ?? '');
        const valid = (e: Evaluation): boolean => !e.violations.some((v) => v.severity === 'hard');
        const cols = [
          ...(evBase === null ? [] : [{ id: 'base', name: t('fm.dk.pv.base'), valid: valid(evBase), stats: statsFromEvaluation(evBase) }]),
          { id: 'proposal', name: t('fm.dk.pv.proposal'), valid: valid(evNext), stats: statsFromEvaluation(evNext) },
        ];
        const changes = moduleChanges(from, p.body.fit, (i) => info.get(i) || `#${i}`);
        previewing = {
          id, draft: p,
          model: {
            id, ship: cleanLine(ship), name: p.title, canAccept: false, acceptDisabled: false, skillLabel: label, hasBase: baseBody !== null,
            subs: baseBody === null ? [label] : [baseName === '' ? label : `${baseName} · ${label}`, label],
            count: baseBody === null ? changes.length : changeCount(baseBody.fit, p.body.fit), estimated: p.skill.kind === 'character' && !unread,
            note: unread ? t('fm.sk.4', { name: skillName(p.skill) }) : null,
            changes, table: buildCompare(cols), caps: [...(evBase === null ? [] : [capsOf(evBase)]), capsOf(evNext)],
          },
        };
        closed = false; emit();
        return true;
      } catch { return false; }
    },
    closePreview() { if (previewing === null) return; previewing = null; previewToken++; emit(); },
    async openDraft(id) {
      const draftId = accepted.get(id)?.draftId;
      if (draftId === undefined || stopped) return false;
      try { await deps.openDraft(draftId); return true; } catch { return false; }
    },
    open() { if (!closed) return; closed = false; emit(); },
    refresh() { emit(); },
    recheck() {
      if (stopped) return;
      const store = deps.store();
      const targets = deps.assist.state().inbox.filter((p) => p.base?.libraryId !== undefined && entries.has(p.id));
      if (store === null || targets.length === 0) return;
      void (async () => {
        let changed = false;
        for (const p of targets) {
          const e = entries.get(p.id);
          let row;
          try { row = (await store.rowsByIds([p.base!.libraryId!]))[0]; } catch { return; }
          const now = row === undefined ? null : row.hash;
          if (e !== undefined && e.baseNow !== now) { e.baseNow = now; changed = true; }
        }
        if (changed && !stopped) emit();
      })();
    },
    stop() { stopped = true; entries.clear(); running.clear(); listeners.clear(); offs.forEach((f) => f()); },
  };

  const onChange = (): void => {
    if (stopped) return;
    const st = deps.assist.state();
    for (const u of st.asks) if (u.state === 'done' && !answeredAt.has(u.askId)) answeredAt.set(u.askId, deps.now());
    const b = batchesOf();
    reopen([...st.shareRequests.map((id) => `s:${id}`), ...st.inbox.map((p) => `p:${p.id}`), ...st.asks.filter((u) => u.state === 'done' && (u.answer ?? '') !== '').map((u) => `a:${u.askId}`), ...b.map((x) => `b:${x.askId}`)]);
    if (st.inbox.length > 0) void sync();
    emit();
  };
  const offs: Array<() => void> = [
    deps.assist.subscribe(onChange),
    deps.engine.onState((st) => { if (st === 'ready' && !stopped) void sync(); }),
    deps.ask.subscribe(onChange),
    deps.skills.onChange(() => {
      // only a card whose pilot input changed is computed again (the others keep their node and their numbers)
      if (stopped || entries.size === 0) return;
      let any = false;
      for (const p of deps.assist.state().inbox) { const e = entries.get(p.id); if (e !== undefined && e.asked !== askedOf(p)) { entries.delete(p.id); any = true; } }
      if (!any) return;
      void sync(); emit();
    }),
  ];
  return dock;
}
