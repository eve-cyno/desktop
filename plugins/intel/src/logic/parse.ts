// One chat or pasted line to what it says. Pure. The shapes come from a week of real intel channels; two spaces usually mark the boundary of a
// dragged link, so they are a hint, not a rule. Pilot names are held for counting only: lower-cased here, and nothing in Intel shows them or sends them on.
import type { Universe } from '../data/universe.js';
import type { ShipTable } from '../data/ships.js';
import { resolveWord, type Confidence, type Resolved } from './resolve.js';

export type Flag = 'nv' | 'ess' | 'gate' | 'spike' | 'bubble' | 'gatecamp' | 'docked' | 'dscan' | 'link';
export type LineKind = 'report' | 'clear' | 'follow-up' | 'question' | 'chatter';
export interface ShipCount { typeId: number; name: string; group: string; count: number }
export interface ParsedLine {
  kind: LineKind;
  system: number;              // universe index, -1 when none is settled
  confidence: Confidence;
  candidates: number[];
  pilots: string[];
  plus: number | null;
  ships: ShipCount[];
  flags: Flag[];
  fromLast?: boolean;          // the line names no system: `system` is the speaker's last one
}
export interface ParseCtx { u: Universe; ships: ShipTable; trusted: ReadonlySet<number>; lastSystem: number /* the speaker's system in the last 120 s, or -1 */ }

type Kind = 'other' | 'system' | 'ship' | 'keyword' | 'number' | 'plus';
interface Word { raw: string; lower: string; kind: Kind; clr?: boolean; res?: Resolved }

const MAX_COUNT = 999;
const URL = /(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(?:info|com|net|org)\/\S*/gi;
const KILL_LINE = /^(?:kill|победа):/i;        // a pasted killmail link: a victim, not a hostile
const KEYWORDS = new Map<string, Flag | 'clr'>([
  ['nv', 'nv'], ['clr', 'clr'], ['clear', 'clr'], ['ess', 'ess'], ['gate', 'gate'], ['gates', 'gate'], ['spike', 'spike'],
  ['bubble', 'bubble'], ['bubbles', 'bubble'], ['bubbling', 'bubble'], ['gatecamp', 'gatecamp'], ['docked', 'docked'], ['dscan', 'dscan'],
]);
// Words that open a remark, not a name.
const NOT_PILOT = new Set(['still', 'in', 'on', 'at', 'to', 'the', 'and', 'back', 'possible', 'possibly', 'reported', 'jumped', 'left', 'warping', 'heading', 'not', 'no', 'is']);
const CLEAR_FILLER = new Set(['is', 'all', 'now']);   // `G95F-H is clear`
const NEGATION = new Set(['not', 'no']);

const clean = (w: string): string => w.replace(/^[.,;:!?()[\]"']+/, '').replace(/[.,;:!?()[\]"'*]+$/, '');
const toWords = (part: string): Word[] => part.split(/\s+/).map(clean).filter(w => w === '+' || /[\p{L}\p{N}]/u.test(w)).map(raw => ({ raw, lower: raw.toLowerCase(), kind: 'other' as Kind }));
const blank = (kind: LineKind, flags: Flag[] = []): ParsedLine => ({ kind, system: -1, confidence: 'none', candidates: [], pilots: [], plus: null, ships: [], flags });
const asCount = (s: string): number | null => { const n = Number(s); return Number.isInteger(n) && n > 0 && n <= MAX_COUNT ? n : null; };

function stripUrls(text: string, flags: Set<Flag>): string {
  return text.replace(URL, m => { flags.add('link'); if (/dscan/i.test(m)) flags.add('dscan'); return ' '; });
}

function markKeywords(ws: Word[], flags: Set<Flag>): void {
  ws.forEach((w, i) => {
    if (w.lower === 'no' && ws[i + 1]?.lower === 'visual') { w.kind = 'keyword'; ws[i + 1].kind = 'keyword'; flags.add('nv'); return; }
    const k = KEYWORDS.get(w.lower);
    if (k === undefined) return;
    w.kind = 'keyword';
    if (k === 'clr') w.clr = true; else flags.add(k);
  });
}

/** `+7`, `+3ish`, `+ 7`, `40+`. The first one in a line counts. */
function markPlus(ws: Word[], current: number | null): number | null {
  let plus = current;
  ws.forEach((w, i) => {
    let n: number | null = null;
    const a = /^\+(\d+)[a-z]*$/.exec(w.lower); const b = /^(\d+)\+$/.exec(w.lower);
    if (a !== null) n = asCount(a[1]);
    else if (b !== null) n = asCount(b[1]);
    else if (w.lower === '+' && ws[i + 1] !== undefined && /^\d+$/.test(ws[i + 1].lower)) { n = asCount(ws[i + 1].lower); if (n !== null) { ws[i + 1].kind = 'plus'; w.kind = 'plus'; } }
    else if (a === null && b === null) return;
    if (a !== null || b !== null) w.kind = 'plus';
    if (plus === null && n !== null) plus = n;
  });
  return plus;
}

/** Every word that can be a system, marked; a name of up to three words first. */
function markSystems(ws: Word[], ctx: ParseCtx, found: Resolved[]): void {
  for (let i = 0; i < ws.length; i++) {
    if (ws[i].kind !== 'other') continue;
    let hit = false;
    for (let n = Math.min(3, ws.length - i); n >= 2 && !hit; n--) {
      const slice = ws.slice(i, i + n);
      const name = slice.map(w => w.lower).join(' ');
      if (slice.every(w => w.kind === 'other') && ctx.u.byName.has(name)) {
        const r = resolveWord(ctx.u, name, ctx.trusted);
        if (r !== null) { found.push(r); for (const w of slice) { w.kind = 'system'; w.res = r; } i += n - 1; hit = true; }
      }
    }
    if (hit) continue;
    const r = resolveWord(ctx.u, ws[i].lower, ctx.trusted);
    if (r !== null) { found.push(r); ws[i].kind = 'system'; ws[i].res = r; }
  }
}

function markShips(ws: Word[], ctx: ParseCtx, ships: Map<number, ShipCount>): void {
  for (let i = 0; i < ws.length; i++) {
    if (ws[i].kind !== 'other') continue;
    for (let n = Math.min(ctx.ships.longest, ws.length - i); n >= 1; n--) {
      const slice = ws.slice(i, i + n);
      if (!slice.every(w => w.kind === 'other')) continue;
      const s = ctx.ships.byWord.get(slice.map(w => w.lower).join(' '));
      if (s === undefined) continue;
      const before = ws[i - 1];
      const m = before !== undefined && before.kind === 'other' ? /^(\d+)x?$/.exec(before.lower) : null;
      const count = (m !== null ? asCount(m[1]) : null) ?? 1;
      if (m !== null) before.kind = 'number';
      for (const w of slice) w.kind = 'ship';
      const had = ships.get(s.typeId);
      ships.set(s.typeId, { typeId: s.typeId, name: s.name, group: s.group, count: (had?.count ?? 0) + count });
      i += n - 1;
      break;
    }
  }
}

/**
 * A part is cut at system words, and in each piece the run of leftover words before the first ship, number, +N or keyword is one pilot.
 * Words after a ship or a number belong to it.
 */
function pilotsIn(parts: Word[][], into: Set<string>): void {
  const flush = (run: string[]): void => {
    if (run.length > 0 && !NOT_PILOT.has(run[0])) into.add(run.join(' '));
    run.length = 0;
  };
  for (const ws of parts) {
    const run: string[] = [];
    let closed = false;
    for (const w of ws) {
      if (w.kind === 'system') { flush(run); closed = false; }
      else if (w.kind === 'other') { if (/^\d+x?$/.test(w.lower)) { flush(run); closed = true; } else if (!closed) run.push(w.lower); }
      else { flush(run); closed = true; }
    }
    flush(run);
  }
}

/** The first exact name, else the first name settled by the channel's regions, else the first uncertain one. */
function pick(found: Resolved[]): Resolved | null {
  return found.find(r => r.confidence === 'exact') ?? found.find(r => r.confidence === 'region') ?? found[0] ?? null;
}

/** The system a `clr` speaks of: the name beside it. 635 of 832 real lines read `G95F-H clr`; a `clear` anywhere else in a line says nothing about a system. */
function clearedSystem(ws: Word[]): Resolved | null {
  for (let i = 0; i < ws.length; i++) {
    if (ws[i].clr !== true || NEGATION.has(ws[i - 1]?.lower)) continue;
    let k = i - 1;
    while (k >= 0 && CLEAR_FILLER.has(ws[k].lower)) k--;
    const near = ws[k]?.res ?? ws[i + 1]?.res;
    if (near !== undefined) return near;
  }
  return null;
}

export function parseLine(text: string, ctx: ParseCtx): ParsedLine {
  const line = text.trim();
  if (line === '') return blank('chatter');
  if (line.endsWith('?')) return blank('question');
  const flagSet = new Set<Flag>();
  const body = stripUrls(line, flagSet).trim();
  if (KILL_LINE.test(body)) return blank('chatter');

  const parts = body.split(/ {2,}/).map(toWords).filter(p => p.length > 0);
  let plus: number | null = null;
  const found: Resolved[] = []; const shipMap = new Map<number, ShipCount>(); const pilots = new Set<string>();
  for (const ws of parts) { markKeywords(ws, flagSet); plus = markPlus(ws, plus); }
  for (const ws of parts) markSystems(ws, ctx, found);
  for (const ws of parts) markShips(ws, ctx, shipMap);
  // `G95F-H  Clear Skies nv`: a column that opens with `clear` and goes on in a capitalised plain word is a name.
  for (const ws of parts.slice(1)) {
    const next = ws[1];
    if (ws[0].lower === 'clear' && next?.kind === 'other' && /^\p{Lu}/u.test(next.raw) && !CLEAR_FILLER.has(next.lower)) { ws[0].clr = false; ws[0].kind = 'other'; }
  }
  pilotsIn(parts, pilots);

  const flags = [...flagSet]; const ships = [...shipMap.values()];
  const base = { pilots: [...pilots], plus, ships, flags };
  // `Clear Skies +5` is a pilot, and a line with a second system and ships reports the first one.
  const words = parts.flat();
  const cleared = plus === null && (ships.length === 0 || found.length === 1) ? clearedSystem(words) : null;
  if (cleared !== null) return { ...base, kind: 'clear', system: cleared.index, confidence: cleared.confidence, candidates: cleared.candidates };
  const chosen = pick(found);
  if (chosen !== null) return { ...base, kind: 'report', system: chosen.index, confidence: chosen.confidence, candidates: chosen.candidates };
  const onlyClr = words.length === 1 && words[0].clr === true;
  const says = ships.length > 0 || plus !== null || flags.some(f => f !== 'link');
  if (ctx.lastSystem >= 0 && (onlyClr || says)) return { ...base, kind: onlyClr ? 'clear' : 'follow-up', system: ctx.lastSystem, confidence: 'exact', candidates: [ctx.lastSystem], fromLast: true };
  return blank('chatter');
}
