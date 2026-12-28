// Proposals inbox. Pure logic: the stored record, its limits, the owner rule, the card state and the grouping by ask.
// A proposal carries NO numbers: the page recomputes DPS and EHP when it shows a card. The card state is computed, never stored.
// Answers to an ask (a model reply with no proposal) are not proposals and have no place in this record: they live in page memory only, and the page cuts them to ANSWER_MAX.
import type { FitBody } from './model.js';
import type { SourceChoice } from './skillsource.js';
import { cleanLine, cleanText } from '../pages/sanitize.js';

export const MAX_PENDING = 50;                     // past it the oldest goes
export const KEEP_MS = 7 * 24 * 3600 * 1000;       // pending proposals are kept 7 days
export const TITLE_MAX = 120;
export const NOTE_MAX = 2000;
export const ANSWER_MAX = 2000;                    // used by the page that shows an answer
/** Model text inside the stored body: the name is cut to 120; on the EFT path description, comments and unresolved lines share ONE budget (capModelText). */
export const BODY_NAME_MAX = 120;
export const MODEL_TEXT_MAX = 2000;

export type ProposalKind = 'refit' | 'downgrade' | 'convert' | 'edit';
/** The skill basis the proposal was made under: the page's source choice without What if (levels are never stored). */
export type ProposalSkill = Exclude<SourceChoice, { kind: 'whatIf' }>;

/** Fallback-rule origin: the solver ran under the engine's fallback rule, because no rule was asked for. Set by Fit from the scratch draft a solver tool made, never from what the model sends. */
export interface ProposalPolicy { from: 'fallback'; kind: 'refit' | 'downgrade' | 'convert'; baseline: 'flown' | 'designed' }

export interface Proposal {
  id: string;
  /** The ask of the Fit window that produced it; the ask text is never stored, so a card group reads "Asked {time}" after a restart. */
  askId?: string;
  askedAt?: number;
  title: string;                                   // model text, at most 120 characters, one line
  kind: ProposalKind;
  /** The fit it was based on. `libraryId` is set only while the base is a row Fit can check; an in-game base of another character is kept as hash and name only. */
  base?: { libraryId?: string; hash: string; name: string };
  body: FitBody;
  skill: ProposalSkill;
  policy?: ProposalPolicy;
  note?: string;                                   // model text, at most 2,000 characters, shown as quoted untrusted text
  /** Every character whose data the row was made from (an ask that read character results, a draft or base held by a pilot). Set only when it adds to the skill/base character or stands in for it; absent in rows older than this field.
   *  A STORED row names at most ONE pilot here (it stands in for the owner column, which the host deletes on removal). A row tied to two or more pilots lives in page memory only and is never written to a store (MAX_STORED_TIES). */
  heldBy?: number[];
  consumer: string;
  createdAt: number;
}

const ESI_ID = /^esi\/(\d+)\//;
const baseCharacter = (p: Pick<Proposal, 'base'>): number | null => {
  const m = p.base?.libraryId === undefined ? null : ESI_ID.exec(p.base.libraryId);
  return m ? Number(m[1]) : null;
};

/** The owner id: the skill character, else the character of an in-game base, else the first pilot the row is held by (an ask that read character data), else NULL (All V or All 0 on a local base, no character data read). */
export function ownerOf(p: Pick<Proposal, 'skill' | 'base'> & { heldBy?: readonly number[] | undefined }): number | null {
  return p.skill.kind === 'character' ? p.skill.characterId : baseCharacter(p) ?? p.heldBy?.[0] ?? null;
}

/** Every character the row is tied to: its owner and each pilot in `heldBy`. The row goes when any of them goes. */
export function tiedTo(p: Pick<Proposal, 'skill' | 'base'> & { heldBy?: readonly number[] | undefined }): number[] {
  const o = ownerOf(p);
  return [...new Set([...(o === null ? [] : [o]), ...(p.skill.kind === 'character' ? [p.skill.characterId] : []), ...(p.heldBy ?? [])])];
}

/** The ids of the rows tied to a character that is not in `present`: the owner column is one id, so the host's owner delete finds only the first pilot; the start sweep finds the rest. */
export function tiedToAbsent(list: readonly Proposal[], present: readonly number[]): string[] {
  const here = new Set(present);
  return list.filter((p) => !heldByUsable(p) || tiedTo(p).some((id) => !here.has(id))).map((p) => p.id);
}

/** The most pilots a row may be tied to and still be written to a store: the host deletes by ONE owner column. A row tied to more lives in page memory (the page stops on every removal, revoke and sweep). */
export const MAX_STORED_TIES = 1;
/** The most pilots a proposal may be tied to at all. */
export const MAX_TIES = 64;

/** The stored `heldBy` is checked (a profile row is data from disk) and fails CLOSED: absent is `ids: null`; a list that is empty, over 64 or holds anything but a safe integer is `ok: false`, never "no tie". */
export function cleanHeldBy(v: unknown): { ok: true; ids: number[] | null } | { ok: false } {
  if (v === undefined) return { ok: true, ids: null };
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_TIES) return { ok: false };
  return v.every((x) => typeof x === 'number' && Number.isSafeInteger(x)) ? { ok: true, ids: [...new Set(v as number[])] } : { ok: false };
}

/** True when the row's stored `heldBy` (if any) is usable. A row that fails this is dropped whole, never read as a NULL-owner row. */
export const heldByUsable = (p: Pick<Proposal, 'heldBy'>): boolean => cleanHeldBy(p.heldBy).ok;

export const CHARACTER_MARK = '[character]';
/** `s` with every listed character name replaced by a mark (case-insensitive, whole list). */
export function stripNames(s: string, names: Iterable<string>): string {
  let out = s;
  for (const l of names) if (l.trim() !== '') out = out.replace(new RegExp(l.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), CHARACTER_MARK);
  return out;
}
/** The proposal with every listed name removed from the text a NULL-owner draft would copy: title, note, base name, name, description, comments, unresolved lines. */
export function stripProposal(p: Proposal, names: readonly string[]): Proposal {
  const f = (x: string): string => stripNames(x, names);
  const b = p.body;
  return {
    ...p, title: f(p.title), ...(p.note === undefined ? {} : { note: f(p.note) }), ...(p.base ? { base: { ...p.base, name: f(p.base.name) } } : {}),
    body: { ...b, name: f(b.name), description: f(b.description), comments: b.comments.map(f), unresolved: b.unresolved.map((u) => ({ line: f(u.line) })) },
  };
}

const cut = (s: string, max: number): string => { const a = Array.from(s); return a.length <= max ? s : a.slice(0, max).join(''); };

/** A body sanitised: name cut to 120, every text field cleaned. No other count is cut here: a draft's comments are the user's own library text. Never changes its input. */
export function capBody(b: FitBody): FitBody {
  return {
    ...b,
    name: cut(cleanLine(b.name), BODY_NAME_MAX),
    description: cleanText(b.description),
    comments: b.comments.map((c) => cleanLine(c)),
    unresolved: b.unresolved.map((u) => ({ line: cleanLine(u.line) })),
  };
}

/** The EFT path (text a model wrote): description, comments and unresolved lines together hold at most MODEL_TEXT_MAX characters, taken in that order; empty lines are dropped. */
export function capModelText(b: FitBody): FitBody {
  let left = MODEL_TEXT_MAX;
  const take = (s: string): string => { const t = cut(s, left); left -= Array.from(t).length; return t; };
  const description = take(cleanText(b.description));
  const comments: string[] = [];
  for (const c of b.comments) { const t = take(cleanLine(c)); if (t !== '') comments.push(t); }
  const unresolved: Array<{ line: string }> = [];
  for (const u of b.unresolved) { const t = take(cleanLine(u.line)); if (t !== '') unresolved.push({ line: t }); }
  return { ...b, name: cut(cleanLine(b.name), BODY_NAME_MAX), description, comments, unresolved };
}

/** The stored `policy` is checked key by key (a profile row is data from disk): anything but the exact shape is dropped, and the card then says nothing about a rule. */
export function cleanPolicy(v: unknown): ProposalPolicy | null {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length !== 3 || !keys.includes('from') || !keys.includes('kind') || !keys.includes('baseline')) return null;
  if (o['from'] !== 'fallback') return null;
  const kind = o['kind']; const baseline = o['baseline'];
  if (kind !== 'refit' && kind !== 'downgrade' && kind !== 'convert') return null;
  if (baseline !== 'flown' && baseline !== 'designed') return null;
  return { from: 'fallback', kind, baseline };
}

/** What the inbox stores: text sanitised and cut, an empty note dropped, an in-game base of a character that is not the owner reduced to hash and name. Never changes its input. */
export function clean(p: Proposal): Proposal {
  const { note, base, policy, heldBy, ...rest } = p;
  const out: Proposal = { ...rest, title: cut(cleanLine(p.title), TITLE_MAX), body: capBody(p.body) };
  const n = note === undefined ? '' : cut(cleanText(note), NOTE_MAX);
  if (n.trim() !== '') out.note = n;
  const pol = cleanPolicy(policy);
  if (pol !== null) out.policy = pol;
  const hb = cleanHeldBy(heldBy);
  if (!hb.ok) throw new Error('heldBy is not usable');                      // fail closed: never a NULL-owner row
  const held = hb.ids;
  if (held !== null) out.heldBy = held;
  if (base) {
    const tied = tiedTo({ skill: p.skill, base, ...(held === null ? {} : { heldBy: held }) });
    const bc = baseCharacter(p);
    const keepId = base.libraryId !== undefined && (bc === null || tied.includes(bc));
    out.base = { ...(keepId ? { libraryId: base.libraryId } : {}), hash: base.hash, name: cleanLine(base.name) };
  }
  return out;
}

/** Drops what is 7 days old or older. */
export function prune(list: readonly Proposal[], now: number): Proposal[] {
  return list.filter((p) => now - p.createdAt < KEEP_MS);
}

/**
 * Adds one proposal (replacing the same id), prunes, and keeps the newest 50. `removedOldest` means a still-valid proposal was dropped for the cap.
 * `dropped` holds the ids of every row that left the list (expired or over the cap), so the caller can delete them from the store.
 */
export function add(list: readonly Proposal[], p: Proposal, now: number): { list: Proposal[]; removedOldest: boolean; dropped: string[] } {
  const live = prune(list, now).filter((x) => x.id !== p.id);
  const mine = clean(p);
  const others = live.map((x, i) => ({ x, i })).sort((a, b) => a.x.createdAt - b.x.createdAt || a.i - b.i).map((e) => e.x);
  const over = Math.max(0, others.length + 1 - MAX_PENDING);
  // the new row is always kept (a clock that stepped back must not lose it); the oldest of the others go
  const out = [...others.slice(over), mine].map((x, i) => ({ x, i })).sort((a, b) => a.x.createdAt - b.x.createdAt || a.i - b.i).map((e) => e.x);
  const present = new Set(out.map((x) => x.id));
  return { list: out, removedOldest: over > 0, dropped: list.filter((x) => !present.has(x.id)).map((x) => x.id) };
}

export type CardState = 'checking' | 'pending' | 'bad' | 'uncertain' | 'stale' | 'accepted';
export interface Check { valid: boolean; uncertain: boolean }
/**
 * The state of a card. `check` is the page's recomputation (absent: still checking). `baseNow` is the hash of the base row today: null when the row is gone,
 * undefined when not looked up. Stale needs a library id on the base; accepted is page memory.
 */
export function cardState(p: Pick<Proposal, 'base'>, ctx: { check?: Check; baseNow?: string | null; accepted?: boolean }): CardState {
  if (ctx.accepted === true) return 'accepted';
  if (p.base?.libraryId !== undefined && ctx.baseNow !== undefined && ctx.baseNow !== p.base.hash) return 'stale';
  if (!ctx.check) return 'checking';
  if (!ctx.check.valid) return 'bad';
  return ctx.check.uncertain ? 'uncertain' : 'pending';
}

export interface AskGroup { askId: string | null; askedAt: number | null; items: Proposal[] }
/** Cards of one ask together, in arrival order; groups newest first; the cards with no ask are one group last-ordered by their own time. */
export function groupByAsk(list: readonly Proposal[]): AskGroup[] {
  const groups = new Map<string | null, AskGroup>();
  for (const p of [...list].sort((a, b) => a.createdAt - b.createdAt)) {
    const key = p.askId ?? null;
    let g = groups.get(key);
    if (!g) { g = { askId: key, askedAt: key === null ? null : (p.askedAt ?? null), items: [] }; groups.set(key, g); }
    g.items.push(p);
  }
  const newest = (g: AskGroup): number => g.items[g.items.length - 1]!.createdAt;
  return [...groups.values()].sort((a, b) => newest(b) - newest(a));
}
