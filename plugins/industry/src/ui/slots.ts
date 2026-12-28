// The Slots view of the Jobs page, as the board plugin-industry-jobs.html draws it (states "Slots per character and pool",
// "Slots unknown", "Error: jobs scope missing"): per pool and character the slots in use, the free ones and when the next job ends.
//
// Used counts the character's slot-holding ESI jobs (active, paused, ready) in the pool. The total is the character's slot count read from its
// skills (the runner's live sources); a character whose skills were not read counts as one slot per pool and says so. Every signed-in
// character is in the pool (Track counts every one): there is no stored pool per project. When the jobs read failed, every
// character is out of the pool with "Jobs not read": Assets has no per-character jobs signal yet (asOfByOwner).
// Every hook, class and state is declared below; test/design.test.ts holds them against the board. No HTML strings.
import type { JobRow } from '../assets/types.js';
import { poolOfActivity, SLOT_HOLDING_STATUSES } from '../plan/slots.js';
import type { Pool, SlotCount } from '../plan/slots.js';
import { aging, setText } from './ages.js';
import { el } from './dom.js';
import { span } from './m7.js';
import { counted } from '../plural.js';

export const HOOKS = ['slot-pools', 'slot-pool', 'slot-row', 'pool-total', 'pool-chip', 'slots-unknown', 'slot-used', 'slot-free', 'slot-next', 'jobs-not-read', 'slack-note'];
export const CLASSES = ['in-grp', 'in-row', 'in-cols', 'in-sl', 'in-row-main', 'in-name', 'in-chip', 'in-num', 'in-prog', 'in-dim', 'in-note', 'in-jn'];
export const STATES = ['esi', 'manual', 'warn'];

export interface SlotsDeps {
  characters: ReadonlyArray<{ id: number; name: string }>;
  /** Each character's slot totals, read from its skills; a character missing here counts one slot per pool. */
  slots?: ReadonlyMap<number, SlotCount>;
  /** The slot-holding job rows; null when the jobs could not be read. */
  rows: readonly JobRow[] | null;
  nowMs: number;
}

export const POOLS: ReadonlyArray<readonly [string, Pool, string]> = [['mfg', 'manufacturing', 'Manufacturing'], ['rea', 'reactions', 'Reactions'], ['sci', 'science', 'Science']];

/** A duration as the board writes it: "42 min", "6 h", "5 h 20 min", "1 d 9 h". */
export function dur(sec: number): string {
  const min = Math.max(1, Math.round(sec / 60));
  if (min < 60) return `${min} min`;
  if (min < 24 * 60) { const h = Math.floor(min / 60), r = min % 60; return r === 0 ? `${h} h` : `${h} h ${r} min`; }
  return span(sec);
}

const chipOf = (t: string, s: string, text: string, title?: string): HTMLElement => {
  const c = el('span', { cls: 'in-chip', t, text });
  c.setAttribute('data-s', s);
  if (title !== undefined) c.setAttribute('title', title);
  return c;
};
const labelled = (e: HTMLElement, l: string): HTMLElement => { e.setAttribute('data-l', l); return e; };

/**
 * One character's use of one pool: its slot total (one when its skills were not read, `known` false), its slot-holding job rows in the pool
 * and the free slots left. The Slots view and the Today Free slots row both count with it.
 */
export function slotUse(charId: number, pool: Pool, slots: ReadonlyMap<number, SlotCount> | undefined, rows: readonly JobRow[]): { known: SlotCount | undefined; max: number; mine: JobRow[]; free: number } {
  const known = slots?.get(charId);
  const max = known === undefined ? 1 : known[pool];
  const mine = rows.filter((j) => j.holder === 'char' && j.ownerKey === String(charId) && SLOT_HOLDING_STATUSES.includes(j.status) && poolOfActivity(j.activity) === pool);
  return { known, max, mine, free: Math.max(0, max - mine.length) };
}

/** The slot pools and the two notes under them, board order. */
export function slotsView(d: SlotsDeps): HTMLElement[] {
  const pools = el('div', { t: 'slot-pools' });
  const read = d.rows !== null;
  for (const [id, pool, label] of POOLS) {
    const p = el('div', { t: 'slot-pool' });
    p.setAttribute('data-id', id);
    const rows: HTMLElement[] = [];
    const inPool: string[] = [];
    let used = 0, total = 0;
    for (const c of d.characters) {
      const r = el('div', { cls: 'in-row', t: 'slot-row' });
      r.setAttribute('data-id', `${id}-${c.id}`);
      const main = el('div', { cls: 'in-cols in-sl in-row-main' });
      const who = el('span');
      who.append(el('span', { cls: 'in-name', text: c.name }), document.createTextNode(' '));
      if (!read) {
        who.append(chipOf('pool-chip', 'manual', 'Out of pool'), document.createTextNode(' '),
          chipOf('jobs-not-read', 'warn', 'Jobs not read', 'This character does not allow Industry to read its industry jobs. Sign it in again in Settings > Characters.'));
        main.append(who, labelled(el('span', { cls: 'in-dim', text: '—' }), 'Used'), el('span'), labelled(el('span', { cls: 'in-dim', text: '—' }), 'Free'),
          labelled(el('span', { cls: 'in-dim', t: 'slot-next', text: 'jobs not read' }), 'Next'));
        r.append(main);
        rows.push(r);
        continue;
      }
      const { known, max, mine, free } = slotUse(c.id, pool, d.slots, d.rows!);
      const u = mine.length;
      inPool.push(c.name);
      used += Math.min(u, max);
      total += max;
      who.append(chipOf('pool-chip', 'esi', 'In pool'));
      if (known === undefined) who.append(document.createTextNode(' '), chipOf('slots-unknown', 'warn', 'Slots unknown, 1 assumed', 'Skills not readable; counted as one slot per pool'));
      const prog = el('div', { cls: 'in-prog' });
      prog.setAttribute('data-ok', u > 0 ? '0' : '1');
      const bar = el('i');
      bar.setAttribute('style', `width:${max === 0 ? 100 : Math.min(100, Math.round(u / max * 100))}%`);
      prog.append(bar);
      const fr = labelled(el('span'), 'Free'), next = el('span', { cls: 'in-dim', t: 'slot-next' });
      fr.append(el('span', { cls: 'in-num', t: 'slot-free', text: free > 0 ? `${free} free now` : '0 free' }));
      main.append(who, labelled(el('span', { cls: 'in-num', t: 'slot-used', text: `${u}/${max}` }), 'Used'), prog, fr,
        labelled(aging(next, d.nowMs, (now) => setText(next, nextText(mine, now))), 'Next'));
      r.append(main);
      if (known === undefined && u > max) {
        const n = el('p', { cls: 'in-note in-jn', text: `${counted(u, 'job')} run, more than the 1 slot assumed. The plan will not schedule onto this character until skills are read.` });
        n.setAttribute('data-k', 'warn');
        r.append(n);
      }
      rows.push(r);
    }
    const grp = el('div', { cls: 'in-grp' });
    const names = inPool.length === 0 ? 'Pool' : `Pool (${inPool.join(' + ')})`;
    grp.append(el('b', { text: label }), el('span', { t: 'pool-total', text: `${names}: ${used} of ${total} used, ${total - used} free` }));
    p.append(grp, ...rows);
    pools.append(p);
  }
  return [pools,
    el('p', { cls: 'in-note in-jn', text: 'Max 11 per character and pool. Idle slots are shown as free now; only characters in the pool receive proposals.' }),
    el('p', { cls: 'in-note in-jn', t: 'slack-note', text: "Slack counts each character's job slots, and a busy slot from the time it frees. A job with no character, or whose character's slots are unknown, is counted as if it had a free slot." })];
}

/** "idle" with no job; else when the next running job ends; else the state the board names for a job that holds a slot without running. */
function nextText(mine: readonly JobRow[], now: number): string {
  if (mine.length === 0) return 'idle';
  const ends = mine.filter((j) => j.status === 'active' && j.endAt !== null && j.endAt > now).map((j) => j.endAt!);
  if (ends.length > 0) return `next job ends in ${dur((Math.min(...ends) - now) / 1000)}`;
  return mine.some((j) => j.status === 'ready' || (j.status === 'active' && j.endAt !== null)) ? 'Ready to deliver' : 'Paused';
}

/** Draws the Slots view into `root`. */
export function mountSlots(root: HTMLElement, d: SlotsDeps): void {
  root.replaceChildren(...slotsView(d));
}
