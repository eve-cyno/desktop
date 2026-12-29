// The Gate camps view's model: the rows, their sentences and the map markers. The sentences are fixed copy
// (the data tool's get_gate_camps prints the same ones; both sides pin test/fixtures/gate-camps-wording-cases.json by sha256).
import type { Universe } from '../data/universe.js';
import { within } from './distance.js';
import type { GateRow, GateState, GateStateField, GatesNow, ProfileGate } from './datasets.js';
import type { MapMarker } from './markers.js';

export type Band = 'high' | 'low' | 'null';

/** The one-decimal value EVE shows. The same rule as the Map plugin's `displaySecurity` (plugins/map/src/data/universe.ts): a plugin cannot import another plugin's source. */
export function displaySecurity(trueSec: number): number {
  if (trueSec > 0 && trueSec < 0.05) return 0.1;
  return Math.round(trueSec * 10) / 10 + 0;   // + 0 turns -0 into 0
}
export function secBand(trueSec: number): Band {
  const d = displaySecurity(trueSec);
  return d >= 0.5 ? 'high' : d > 0 ? 'low' : 'null';
}
export const secText = (trueSec: number): string => displaySecurity(trueSec).toFixed(1);
const BAND_WORD: Record<Band, string> = { high: 'high-sec', low: 'low-sec', null: 'null-sec' };

export const STATE_WORD: Record<GateState, string> = {
  likely_camp: 'Likely camp', fight: 'A fight, not a camp', gank: 'Gank pattern (high-sec)', kills: 'Kills, no camp pattern',
};
const RANK: Record<GateState, number> = { kills: 1, gank: 2, likely_camp: 3, fight: 4 };
const isKnown = (s: GateStateField): s is GateState => Object.prototype.hasOwnProperty.call(RANK, s);

/** The four camp states in the order of the pickers (the board's: Fight, Likely camp, Gank pattern, Kills). `possible_camp` is no state: a state this reader does not know is in no set. */
export const CAMP_STATES: readonly GateState[] = ['fight', 'likely_camp', 'gank', 'kills'];
const MARKER_LABEL = { fight: 'fight', likely_camp: 'camp', gank: 'gank' } as const;
export const STATE_LABEL: Record<GateState, string> = { fight: 'Fight', likely_camp: 'Likely camp', gank: 'Gank pattern', kills: 'Kills' };
/** What each picker starts with. The list shows every state (it always did). Route and Roam count every state but `kills`: the one word that says "no camp pattern" (the others come from the pattern rules). */
export const DEFAULT_SHOW_STATES: readonly GateState[] = CAMP_STATES;
export const DEFAULT_AVOID_STATES: readonly GateState[] = ['fight', 'likely_camp', 'gank'];
/** What plugin storage holds for a picker: a JSON array of state names. Unknown names are dropped; a missing value or one that is not an array gives the default; `[]` is a valid choice. In picker order. */
export function parseStates(v: unknown, def: readonly GateState[]): GateState[] {
  return Array.isArray(v) ? CAMP_STATES.filter(s => v.includes(s)) : [...def];
}
/** The checked labels in picker order, joined by ", " (`{labels}` on the board). */
export const labelsOf = (set: readonly string[]): string => CAMP_STATES.filter(s => set.includes(s)).map(s => STATE_LABEL[s]).join(', ');

/** Sort and threshold rank. A state this reader does not know has rank 0: it is in no set, and its row is not shown (as in the data tool). */
export const stateRank = (s: GateStateField): number => (isKnown(s) ? RANK[s] : 0);
/** The state the sentence names: an unknown one reads as `kills` (a row with an unknown state is never listed). */
export const knownState = (s: GateStateField): GateState => (isKnown(s) ? s : 'kills');

export const NO_NAME = 'an alliance not yet named';
export const CAMP_TTL_MS = 120_000;
/** The Map service's limit for a marker's `text` and `text2`: `maxLength: 200` in plugins/map/plugin.json (the marker schema) and "`text` and `text2` at most 200" in plugins/map/README.md. */
export const TEXT_MAX = 200;
/** The age over which the answer says the snapshot is old (the snapshot age). 4 minutes, as the data tool: the p99.9 of the edge age (75 s) + 120 s (host floor plus plugin tick), rounded up to a whole minute.
 *  Measured 2026-11-29 17:16 UTC to 2026-11-30 17:38 UTC: 1,440 polls at 61 s, p50 30 s, p99 59 s, p99.9 75 s, max 101 s, none over 300 s. It was 10 minutes until then.
 *  Out of date is no constant: it is the file's own `window_s`. */
export const OLD_AFTER_MS = 240_000;
export const BEHIND_TEXT = ' The killmail feed may be behind.';
/** The camp window a file without `camp_window_s` was written with (the writer's `campWindow` before the field existed). */
const DEFAULT_CAMP_S = 3600;

/** A name from the file is hostile input: control characters (terminal escapes, bells) go; markup stays text for the page, which only uses textContent. */
export const clean = (s: string): string => s.replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const minutes = (fromIso: string, toMs: number, limit: number): number => Math.max(0, Math.min(limit, Math.floor((toMs - Date.parse(fromIso)) / 60_000)));
const hhmm = (ms: number): string => new Date(ms).toISOString().slice(11, 16);
const dated = (ms: number): string => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');

/** `s` within `max` UTF-16 units: as is, or cut and ended with `…` (never in the middle of a surrogate pair). */
export function cutText(s: string, max: number): string {
  if (s.length <= max) return s;
  let end = max - 1;
  if (end > 0 && s.charCodeAt(end - 1) >= 0xd800 && s.charCodeAt(end - 1) <= 0xdbff) end--;
  return `${s.slice(0, end)}…`;
}

export type Freshness = 'current' | 'old' | 'out_of_date';
/** `ms` is now minus `generated_at`, never below 0: a clock behind the file reads as current, however far. Out of date is an age past the file's `window_s` (seconds): past it no kill in the file is inside its own window. */
export function snapshotAge(generatedAt: string, nowMs: number, windowS: number): { kind: Freshness; ms: number } {
  const raw = nowMs - Date.parse(generatedAt);
  const ms = Number.isFinite(raw) ? Math.max(0, raw) : 0;
  return { kind: ms > windowS * 1000 ? 'out_of_date' : ms > OLD_AFTER_MS ? 'old' : 'current', ms };
}
/** The killmail feed may be behind: the newest killmail trails `generated_at` by more than `delay_p90_s` (the delay in which zKillboard published 9 in 10 kills), or by more than `window_s` when the file
 *  reports no p90 (past it no kill in the file is inside its own window). Exactly the threshold is not behind. The data tool applies the same rule. */
export function feedBehind(g: GatesNow): boolean {
  const newest = g.feed.newest_killmail_time === null ? NaN : Date.parse(g.feed.newest_killmail_time);
  if (!Number.isFinite(newest)) return false;
  const p90 = g.feed.delay_p90_s;
  const limitS = typeof p90 === 'number' && Number.isFinite(p90) ? p90 : g.window_s;
  return Date.parse(g.generated_at) - newest > limitS * 1000;
}
/** Whole minutes and whole hours, floored; "min" and "h" are abbreviations and never take a plural. */
export const oldSentence = (ageMs: number): string => `This snapshot is ${Math.floor(ageMs / 60_000)} min old; camps may have changed.`;
/** The out-of-date age as the data tool's `outOfDateAge` words it: whole minutes under an hour (at least 1; a file with a window under an hour goes out of date within it), whole hours from 3600 s up. */
const outOfDateAge = (ageMs: number): string => (ageMs < 3_600_000 ? `${Math.max(1, Math.floor(ageMs / 60_000))} min` : `${Math.floor(ageMs / 3_600_000)} h`);
export const outOfDateSentence = (ageMs: number): string => `Gate camp data is out of date (last update ${outOfDateAge(ageMs)} ago).`;

/** The two windows the sentences read: the camp window (`camp_window_s`, 3600 when the file has none) for the fight facts and a row's 60-minute counts, and the file's `window_s` for a row that holds only older kills. */
export interface RowWindows { campS: number; windowS: number }
export const rowWindows = (g: { window_s: number; camp_window_s?: number }): RowWindows => ({
  campS: typeof g.camp_window_s === 'number' && Number.isFinite(g.camp_window_s) && g.camp_window_s > 0 ? g.camp_window_s : DEFAULT_CAMP_S, windowS: g.window_s,
});
// Never "0 min": a window under a minute reads as 1 min. The data tool has the same floor since v0.12.0.
const wholeMin = (s: number): number => Math.max(1, Math.floor(s / 60));
/** The file's `window_s` as the tool names it: whole hours when it is a multiple of 3600 ("2 hours"), else whole minutes, at least 1 ("30 min"). */
export const windowPhrase = (windowS: number): string => (windowS % 3600 === 0 ? plural(Math.max(1, windowS / 3600), 'hour', 'hours') : `${wholeMin(windowS)} min`);

export interface RowNames { from: string; to: string; sec: number }

const moreOf = (g: GateRow): number => (Number.isFinite(g.groups) ? Math.max(0, g.groups - g.attackers.length) : 0);
const allianceParts = (g: GateRow): string[] => g.attackers.map(a => `${a.name === '' ? NO_NAME : clean(a.name)} (${a.kills})`);
/** `A (2), B (1), 2 more alliances and attackers in no alliance (3)`: the named alliances joined by commas, then the "more" part, and the no-alliance part after an "and". */
export function attackersText(g: GateRow): string {
  const list = allianceParts(g).join(', ');
  const more = moreOf(g) > 0 ? plural(moreOf(g), 'more alliance', 'more alliances') : '';
  const none = g.no_alliance_kills > 0 ? `attackers in no alliance (${g.no_alliance_kills})` : '';
  const pre = (sep: string): string => (list === '' ? '' : list + sep);
  if (more !== '' && none !== '') return `${pre(', ')}${more} and ${none}`;
  if (more !== '') return `${pre(' and ')}${more}`;
  if (none !== '') return `${pre(' and ')}${none}`;
  return list;
}
/** The row's attackers column and the marker text: a plain comma list, as on the board. */
export const attackersList = (g: GateRow): string => [...allianceParts(g), ...(moreOf(g) > 0 ? [plural(moreOf(g), 'more alliance', 'more alliances')] : []), ...(g.no_alliance_kills > 0 ? [`no alliance (${g.no_alliance_kills})`] : [])].join(', ');

export function rowText(g: GateRow, names: RowNames, generatedAt: string, win: RowWindows): string {
  const snap = Date.parse(generatedAt);
  const campMin = wholeMin(win.campS), windowMin = wholeMin(win.windowS);
  const head = `${clean(names.from)} > ${clean(names.to)} gate in ${clean(names.from)} (${secText(names.sec)} ${BAND_WORD[secBand(names.sec)]})`;
  const word = STATE_WORD[knownState(g.state)];
  if (g.ship_kills_60m === 0 && g.ship_kills_120m === 0 && g.pod_kills_120m === 0 && g.structure_kills_60m > 0) {
    return `${head}: ${plural(g.structure_kills_60m, 'structure kill', 'structure kills')} in the last ${minutes(g.first_kill, snap, campMin)} min. ${word}.`;
  }
  const recent = g.ship_kills_60m > 0;
  const n = recent ? g.ship_kills_60m : g.ship_kills_120m, p = recent ? g.pod_kills_60m : g.pod_kills_120m;
  // A fight with ship kills in the camp window names ships, pods and structure kills together over that window; every other row with a structure kill gets the fight facts after its state word.
  const fightCounts = g.state === 'fight' && g.structure_kills_60m > 0 && recent;
  const st = plural(g.structure_kills_60m, 'structure kill', 'structure kills');
  const counts = fightCounts
    ? `${plural(n, 'ship kill', 'ship kills')}${p > 0 ? `, ${plural(p, 'pod', 'pods')}` : ''} and ${st} in the last ${campMin} min`
    : `${plural(n, 'ship kill', 'ship kills')}${p > 0 ? ` and ${plural(p, 'pod', 'pods')}` : ''} in the last ${minutes(g.first_kill, snap, recent ? campMin : windowMin)} min`;
  const by = attackersText(g);
  const extra = !fightCounts && g.structure_kills_60m > 0 && (g.state === 'likely_camp' || g.state === 'gank' || g.state === 'fight') ? ` Also a fight pattern in the last ${campMin} min: ${st}.` : '';
  return `${head}: ${counts}${by === '' ? '' : `, by ${by}`}.${g.dictor_hic ? ' Interdictor or HIC seen.' : ''} ${word}.${extra}`;
}

/** Footer lines 1 to 3. The credit (line 4) is the file's own `credit`, which the page shows. Line 1 alone is the footer of an empty or below-threshold answer.
 *  A snapshot past its `window_s` gets one dated line (the out-of-date sentence already gives the age). */
export function footerText(g: GatesNow, nowMs: number): string[] {
  const gen = Date.parse(g.generated_at);
  const newest = g.feed.newest_killmail_time === null ? NaN : Date.parse(g.feed.newest_killmail_time);
  const behind = feedBehind(g) ? BEHIND_TEXT : '';
  if (snapshotAge(g.generated_at, nowMs, g.window_s).kind === 'out_of_date') {
    const snapshot = `snapshot ${dated(gen)} UTC.`;
    return [Number.isFinite(newest) ? `Kills up to ${dated(newest)} UTC; ${snapshot}${behind}` : `No kill has reached the feed yet; ${snapshot}`];
  }
  const snapshot = `snapshot ${hhmm(gen)} UTC.`;
  const lines: string[] = [];
  if (!Number.isFinite(newest)) lines.push(`No kill has reached the feed yet; ${snapshot}`);
  else lines.push(`Kills up to ${hhmm(newest)} UTC (${nowMs < newest ? 'just now' : `${Math.floor((nowMs - newest) / 60_000)} min ago`}); ${snapshot}${behind}`);
  if (g.feed.delay_p50_s !== null) {
    const d = Math.floor(g.feed.delay_p50_s / 60 + 0.5);
    lines.push(`zKillboard published kills a median of ${d === 0 ? 'under 1' : d} min after they happened (last 24 hours).`);
  }
  lines.push('Only kills that reached zKillboard count; a camp that kills nothing is invisible.');
  return lines;
}

export const emptySentence = (scope: string, windowS: number): string => `No kills seen on gates of ${scope} in the last ${windowPhrase(windowS)}. That is not proof of safety: only kills that reached zKillboard count.`;

/** The trim sentence of a trimmed gates file (the Gate camps banner and the data tool's line); null when the file is not trimmed or the collector dropped no gates (only systems). */
export function trimLine(g: GatesNow): string | null {
  if (g.trimmed !== true) return null;
  if (typeof g.trimmed_gates !== 'number') return 'More gates with kills only, anywhere in New Eden, may be missing: the collector trimmed the snapshot to keep it small.';
  if (g.trimmed_gates <= 0) return null;
  return `${plural(g.trimmed_gates, 'more gate', 'more gates')} with kills only, anywhere in New Eden, not listed: the collector trimmed the snapshot to keep it small.`;
}

/** The 28-day sentence: `Ship kills on {kill_days} of the last {history_days} days, busiest HH:00-HH:00 UTC ({hour_max} of {ship_kills}).`. `{ship_kills}` is the row's field, never a sum of `hours`.
 *  No busiest part when the maximum is shared by two or more hours (no tie-break), is 0, or `hours` is not 24 counts. A file without `kill_days` counts ship kills instead.
 *  A gate missing from a trimmed profile says so; from an untrimmed one it reads `No ship kills in the {N}-day profile up to {window_end} UTC.` (plain without a parsable `window_end`). */
export function profileText(p: ProfileGate | undefined, historyDays: number, trimmed = false, windowEnd?: string): string {
  if (p === undefined) {
    if (trimmed) return 'No profile for this gate: the profile was trimmed to keep it small.';
    // The open row has a recent kill that is usually newer than the profile, so "0 of the last N days" would contradict it: say what the profile holds, up to its own window_end.
    const end = typeof windowEnd === 'string' ? Date.parse(windowEnd) : NaN;
    return Number.isFinite(end) ? `No ship kills in the ${historyDays}-day profile up to ${dated(end)} UTC.` : `No ship kills in the ${historyDays}-day profile.`;
  }
  if (typeof p.kill_days !== 'number') return `${plural(p.ship_kills, 'ship kill', 'ship kills')} in the last ${historyDays} days.`;
  const days = `Ship kills on ${p.kill_days} of the last ${historyDays} days`;
  const hours = p.hours;
  if (!Array.isArray(hours) || hours.length !== 24 || !hours.every(v => typeof v === 'number' && Number.isFinite(v))) return `${days}.`;
  const best = Math.max(...hours);
  if (best <= 0 || hours.filter(v => v === best).length !== 1) return `${days}.`;
  const hour = hours.indexOf(best);
  const h = (n: number): string => `${String(n % 24).padStart(2, '0')}:00`;
  return `${days}, busiest ${h(hour)}-${h(hour + 1)} UTC (${best} of ${p.ship_kills}).`;
}

export interface CampRow {
  from: number; to: number; fromName: string; toName: string; sec: number; band: Band; state: GateState; text: string; jumps: number | null;
  gate: GateRow; attackers: string;
}

const ALL_THE_WAY = 1 << 16;

const num = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v);
/** A row of a file this reader trusts only as far as it checks: anything not shaped like a gate row is skipped, never thrown on. */
export function wellFormed(g: unknown): g is GateRow {
  if (typeof g !== 'object' || g === null) return false;
  const r = g as Record<string, unknown>;
  return num(r.system_id) && num(r.to_system_id) && typeof r.state === 'string'
    && num(r.ship_kills_60m) && num(r.ship_kills_120m) && num(r.pod_kills_60m) && num(r.pod_kills_120m) && num(r.structure_kills_60m) && num(r.no_alliance_kills)
    && typeof r.first_kill === 'string' && typeof r.last_kill === 'string' && Number.isFinite(Date.parse(r.first_kill)) && Number.isFinite(Date.parse(r.last_kill))
    && Array.isArray(r.attackers) && r.attackers.every(a => typeof a === 'object' && a !== null && typeof (a as Record<string, unknown>).name === 'string' && num((a as Record<string, unknown>).kills));
}

/** One row per gate in a system the universe knows, in one of the `states` (a state this reader does not know is in no set, so it never shows). A destination it does not know is named by its id. Jumps from the nearest origin (universe indices); with no origin the rows sort by state. */
export function campRows(g: GatesNow, u: Universe, origins: number[], states: readonly string[] = CAMP_STATES): CampRow[] {
  const dist = origins.length === 0 ? null : within(u, origins, ALL_THE_WAY);
  const win = rowWindows(g);
  const rows: CampRow[] = [];
  for (const gate of Array.isArray(g.gates) ? g.gates : []) {
    if (!wellFormed(gate)) continue;
    const a = u.byId.get(gate.system_id), b = u.byId.get(gate.to_system_id);
    if (a === undefined || stateRank(gate.state) === 0 || !states.includes(gate.state)) continue;
    const sec = u.security[a], toName = b === undefined ? String(gate.to_system_id) : u.names[b];
    rows.push({
      from: gate.system_id, to: gate.to_system_id, fromName: u.names[a], toName, sec, band: secBand(sec), state: knownState(gate.state),
      text: rowText(gate, { from: u.names[a], to: toName, sec }, g.generated_at, win), jumps: dist === null ? null : (dist.get(a) ?? null), gate, attackers: attackersList(gate),
    });
  }
  const j = (r: CampRow): number => r.jumps ?? Infinity;
  return rows.sort((x, y) => (j(x) === j(y) ? 0 : j(x) < j(y) ? -1 : 1) || stateRank(y.state) - stateRank(x.state) || y.gate.ship_kills_60m - x.gate.ship_kills_60m || x.from - y.from || x.to - y.to);
}

/** The gates the data tool counts as "below": a well-formed row of a system the universe knows whose state is not in `states`, a state this reader does not know included. */
export function belowCount(g: GatesNow, u: Universe, states: readonly string[]): number {
  let n = 0;
  for (const gate of Array.isArray(g.gates) ? g.gates : []) if (wellFormed(gate) && u.byId.has(gate.system_id) && !states.includes(gate.state)) n++;
  return n;
}

/** The marker text of one system: its gate parts joined by "; ", within the Map's 200. Whole gate parts are dropped from the end and the text says how many: `; {N} more gate{s}`. A first part that does not fit by itself is cut with `…`. */
function markerText(parts: string[]): string {
  const more = (n: number): string => `; ${plural(n, 'more gate', 'more gates')}`;
  for (let k = parts.length; k >= 1; k--) {
    const t = parts.slice(0, k).join('; ') + (k < parts.length ? more(parts.length - k) : '');
    if (t.length <= TEXT_MAX) return t;
  }
  const tail = parts.length > 1 ? more(parts.length - 1) : '';
  return cutText(parts[0], TEXT_MAX - tail.length) + tail;
}

/** The time a kill marker stands for: the newest readable one of `lastKills`, never later than now; now when none is readable. */
export function killTime(lastKills: readonly string[], nowMs: number): number {
  const times = lastKills.map(t => Date.parse(t)).filter(Number.isFinite);
  return times.length === 0 ? nowMs : Math.min(nowMs, Math.max(...times));
}

/** One `info` marker per camped system among the listed rows (the rows the picker lets through), naming its gates and alliances and labelled by the worst of them. A `kills` row (kills, no camp
 *  pattern) stays in the list and gets no marker. `at` is the newest last kill of those gates (the Map card shows the time since it); the expiry is renewed by each refresh. */
export function campMarkers(rows: CampRow[], nowMs: number): MapMarker[] {
  const bySystem = new Map<number, CampRow[]>();
  for (const r of rows) if (r.state !== 'kills') bySystem.set(r.from, [...(bySystem.get(r.from) ?? []), r]);
  const out: MapMarker[] = [];
  for (const [system, rs] of bySystem) {
    const text = markerText(rs.map(r => `Gate to ${r.toName}${r.attackers === '' ? '' : `: ${r.attackers}`}`));
    const worst = rs.reduce((w, r) => (stateRank(r.state) > stateRank(w) ? r.state : w), rs[0].state);
    out.push({ id: `c${system}`, system, kind: 'info', count: 0, label: MARKER_LABEL[worst as 'fight' | 'likely_camp' | 'gank'], text, at: killTime(rs.map(r => r.gate.last_kill), nowMs), expiresAt: nowMs + CAMP_TTL_MS });
  }
  return out;
}
