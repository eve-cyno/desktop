// The Assist tab of the Jobs page, as the board plugin-industry-jobs.html draws it (assistView). Off by default: the off state
// computes nothing. On, it lists the engine's proposals (one reason line each, the source "Industry: assist"), the finish lines, the units the
// engine could not place, the characters the cap left out and the Pins capped notice (assist_pins_capped). Nothing is applied here: Accept and Accept all are buttons the user presses, and
// the page (jobs.ts) sends the pins. "Undo pin", the other-projects toggle and the "pinned start times moved" notice have no back end yet: the
// toggle is drawn disabled, the other two are not drawn.
// Every hook, class and state is declared below; test/design.test.ts holds them against the board. No HTML strings.
import { el, icon } from './dom.js';
import { AI_ASSIST_SOURCE, AI_SOURCE, leftOutText } from '../plan/assist.js';
import { note } from './m7.js';
import { dateText } from './lane.js';
import { dur } from './slots.js';
import { activityVariant } from './item.js';
import type { ItemCellOptions } from './item.js';
import { btn, chip } from './wizard-steps.js';
import type { Proposals } from '../track/propose.js';

export const HOOKS = ['assist-toggle', 'assist-off', 'other-wip-toggle', 'assist-list', 'proposal', 'proposal-source', 'proposal-reason', 'proposal-effect', 'proposal-accept',
  'proposal-accept-all', 'proposal-dismiss', 'pin', 'pin-warn', 'slots-unknown', 'assist-finish', 'finish-all', 'finish-single', 'unplaced-list', 'unplaced-row', 'unplaced-reason',
  'assist-left-out', 'assist-warning', 'accept-refused', 'repropose-offer', 'repropose', 'repropose-later', 'replan', 'replan-later', 'slack-note', 'ai-assist-header', 'ai-assist-off', 'proposal-stale'];
export const CLASSES = ['in-sec', 'in-sub', 'in-switch', 'in-sk', 'in-note', 'in-ctl', 'in-grow', 'in-jn', 'in-prop', 'in-prop-h', 'in-prop-a', 'in-facts', 'in-rs', 'in-fin', 'in-chip', 'in-ico'];
export const STATES = ['esi', 'warn'];

export interface AssistState {
  on: boolean;
  /** The proposals shown; undefined while they are being asked for. */
  result: Proposals | { error: string } | null | undefined;
  /** Proposal id (p<index>) to the revision its pin made. */
  pinned: ReadonlyMap<string, number>;
  dismissed: ReadonlySet<string>;
  refused: string | null;
  repropose: boolean;
  busy: boolean;
  /** AI Chat's part of the pane; absent when the page has no AI source. */
  ai?: { flips: readonly AiFlipRow[]; /** AI Chat asked for the assist run shown. */ assist: boolean; /** AI Chat asked while Assist was off. */ off: boolean };
}
/** One AI flip as the pane draws it. `id` is the row's data-id; `stale` when the plan has outrun it. */
/** `split`: how many of the step the head revision buys by a split; accepting the flip replaces the decision whole, which clears it. */
export interface AiFlipRow { id: string; label: string; choice: 'build' | 'buy'; reason: string; stale: boolean; split?: number }
export interface AssistActs {
  toggle(): void; accept(id: string): void; acceptAll(): void; dismiss(id: string): void;
  replan(): void; keep(): void; repropose(): void; later(): void;
  /** One flip's Accept and Dismiss; never part of acceptAll. */
  acceptFlip?(id: string): void; dismissFlip?(id: string): void;
}
export interface AssistOpts {
  /** The page's item cell (its icon loader and clipboard); absent, an unplaced unit stays plain text. */
  item?: (o: ItemCellOptions) => HTMLElement;
  typeName?: ((typeId: number) => string | undefined) | undefined;
  character?: ((id: number) => string | undefined) | undefined;
}

const pad = (n: number): string => String(n).padStart(2, '0');
/** EVE time (UTC): the proposals' clock plus seconds, with the year when it is not the clock's. */
const when = (atMs: number, sec: number): string => { const ms = atMs + sec * 1000, t = new Date(ms); return `${dateText(ms, atMs)} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`; };
// Assist compares with the live plan, the schedule as re-planned now, whose finish the Timeline and the card print too.
const delta = (sec: number): string => (sec > 0 ? `${dur(sec)} earlier than if re-planned now` : sec < 0 ? `${dur(-sec)} later than if re-planned now` : 'no change from a re-plan now');
const OTHER = 'Also look at other projects\' idle slots: off';

/** The tab's badge: "off", or the number of proposals. */
export const badge = (s: Pick<AssistState, 'on' | 'result'> & { flips?: number }): string => {
  if (!s.on) return 'off';
  const n = (s.flips ?? 0) + (s.result !== undefined && s.result !== null && !('error' in s.result) ? s.result.proposals.length : 0);
  return s.result === undefined || s.result === null || 'error' in s.result ? (n > 0 ? String(n) : '') : String(n);
};

function aiOff(): HTMLElement {
  const p = el('p', { cls: 'in-note', t: 'ai-assist-off', text: `${AI_SOURCE} asked for suggestions and Assist is off. Turn Assist on above to see them; nothing is computed until you do.` });
  p.setAttribute('data-k', 'warn');
  return p;
}

function sw(t: string, label: string, text: string, on: boolean, click?: () => void): HTMLElement {
  const w = el('span', { cls: 'in-switch', t });
  const b = el('button');
  b.setAttribute('role', 'switch');
  b.setAttribute('aria-checked', String(on));
  b.setAttribute('aria-label', label);
  if (click === undefined) b.setAttribute('disabled', ''); else b.addEventListener('click', click);
  w.append(b, document.createTextNode(text));
  return w;
}

export const idOf = (i: number): string => `p${i}`;

/** The target is a node key "<typeId>:<activityId>" or a job id "<typeId>:<activityId>:<ordinal>": it names the item, never a run count. */
function title(p: Proposals['proposals'][number], at: number, o: AssistOpts): string {
  const tid = Number(p.pin.target.split(':')[0]);
  const name = (Number.isInteger(tid) ? o.typeName?.(tid) : undefined) ?? p.pin.target;
  return p.kind === 'pin'
    ? `Pin ${name} to ${p.member}${p.pin.startAfter === undefined || p.pin.startAfter <= 0 ? '' : ` at ${when(at, p.pin.startAfter)}`}`
    : `Start ${name} on ${p.member}`;
}

/** An unplaced unit. Its target is a node key, "<typeId>:<activityId>": with the type named, the item cell; else the key as it is. */
function unit(u: Proposals['unplaced'][number], o: AssistOpts): HTMLElement {
  const key = /^(\d+):(\d+)/.exec(u.target);
  const name = key === null ? undefined : o.typeName?.(Number(key[1]));
  const label = name ?? u.target;
  const b = el('b', { text: u.character === undefined ? label : `${label} (${u.character})` });
  return name === undefined || o.item === undefined ? b : o.item({ typeId: Number(key![1]), name, variant: activityVariant(Number(key![2])), nameEl: b });
}

const flipTitle = (f: AiFlipRow): string => `${f.label}: ${f.choice === 'buy' ? 'Buy' : 'Build'}`;

/** An AI Chat flip: the engine rows' markup with the source "AI Chat"; a stale one is greyed and cannot be accepted. */
function flipRow(f: AiFlipRow, s: AssistState, a: AssistActs): HTMLElement {
  const row = el('div', { cls: 'in-prop', t: 'proposal' });
  row.setAttribute('data-id', f.id);
  row.setAttribute('data-kind', 'flip');
  if (f.stale) row.setAttribute('data-stale', '1');
  const h = el('div', { cls: 'in-prop-h' });
  h.append(el('b', { text: flipTitle(f) }), chip('proposal-source', 'esi', AI_SOURCE));
  row.append(h);
  if (f.reason !== '') {
    const why = el('ul', { cls: 'in-facts in-rs' });
    const li = el('li', { cls: 'in-note', t: 'proposal-reason', text: `Reason given by ${AI_SOURCE}: ${f.reason}` });
    li.setAttribute('data-code', 'ai_reason');
    why.append(li);
    row.append(why);
  }
  row.append(el('p', { cls: 'in-note', t: 'proposal-effect', text: `Nothing changes until you accept. Accepting makes this step ${f.choice === 'buy' ? 'a buy' : 'a build'} in a new revision.${f.split !== undefined && f.split > 0 ? ` This applies to all of the item; the ${f.split.toLocaleString('en-US')} bought is cleared.` : ''}` }));
  if (f.stale) row.append(el('p', { cls: 'in-note', t: 'proposal-stale', text: 'The plan changed; this suggestion was dropped.' }));
  const acts = el('div', { cls: 'in-prop-a' });
  acts.append(btn('proposal-accept', `Accept: ${f.choice === 'buy' ? 'Buy' : 'Build'} it`, { pri: true, id: f.id, off: f.stale || s.busy, on: () => a.acceptFlip?.(f.id) }), btn('proposal-dismiss', 'Dismiss', { id: f.id, on: () => a.dismissFlip?.(f.id) }));
  row.append(acts);
  return row;
}

function proposalRow(p: Proposals['proposals'][number], i: number, r: Proposals, s: AssistState, a: AssistActs, o: AssistOpts): HTMLElement {
  const id = idOf(i), rev = s.pinned.get(id);
  const row = el('div', { cls: 'in-prop', t: 'proposal' });
  row.setAttribute('data-id', id);
  row.setAttribute('data-kind', p.kind);
  if (rev !== undefined) row.setAttribute('data-pinned', '1');
  const h = el('div', { cls: 'in-prop-h' });
  h.append(el('b', { text: title(p, r.at, o) }), chip('proposal-source', 'esi', s.ai?.assist === true ? AI_ASSIST_SOURCE : r.source));
  if (p.codes.includes('slots_unknown')) {
    const c = chip('slots-unknown', 'warn', 'Slots unknown, 1 assumed');
    c.setAttribute('title', 'Skills not readable; counted as one slot per pool');
    h.append(c);
  }
  const why = el('ul', { cls: 'in-facts in-rs' });
  p.reasons.forEach((text, k) => { const li = el('li', { cls: 'in-note', t: 'proposal-reason', text }); li.setAttribute('data-code', p.codes[k] ?? ''); why.append(li); });
  const acts = el('div', { cls: 'in-prop-a' });
  if (rev !== undefined) {
    const c = chip('pin', 'esi', '');
    c.append(icon('pin', 'in-ico'), document.createTextNode(` Pinned, revision ${rev}`));
    acts.append(c);
  } else {
    acts.append(btn('proposal-accept', 'Accept: pin it', { pri: true, id, off: s.busy, on: () => a.accept(id) }), btn('proposal-dismiss', 'Dismiss', { id, on: () => a.dismiss(id) }));
  }
  for (const w of p.warnings) { const c = chip('pin-warn', 'warn', w); c.setAttribute('data-code', 'assist_pin_delayed'); acts.append(c); }
  row.append(h, why, el('p', { cls: 'in-note', t: 'proposal-effect', text: p.effect < 0 ? `Finishes ${dur(-p.effect)} sooner than the next-best character.` : p.effect > 0 ? `Finishes ${dur(p.effect)} later than the next-best character.` : 'Finishes at the same time as the next-best character.' }), acts);
  return row;
}

/** The pane's children (the tabs and the page frame are the page's). `result` is a loaded answer, never an error here (the page draws that). */
export function assistPane(s: AssistState, a: AssistActs, o: AssistOpts = {}): HTMLElement[] {
  const head = el('div', { cls: 'in-sec' });
  head.append(el('h3', { text: 'Assist' }), el('span', { cls: 'in-sub', text: 'Proposals only. Nothing changes until you accept one.' }), sw('assist-toggle', 'Assist', `Assist: ${s.on ? 'on' : 'off'}`, s.on, () => a.toggle()));
  if (!s.on) {
    const off = el('div', { cls: 'in-sk', t: 'assist-off' });
    off.append(
      el('p', { cls: 'in-note', text: 'Assist is off, as it is by default. When you turn it on Industry works out proposals: who should run each job and which starts to pin. Every proposal states its reasons, one line each, and its source.' }),
      el('p', { cls: 'in-note', text: 'Industry never applies a proposal itself.' }),
      ...(s.ai?.off === true ? [aiOff()] : []),
      sw('other-wip-toggle', 'Use other projects idle slots', OTHER, false));
    return [head, off];
  }
  const r = s.result;
  const out: HTMLElement[] = [head];
  const flips = s.ai?.flips ?? [];
  if (r === undefined || r === null || 'error' in r) {
    if (flips.length > 0) { const l = el('div', { t: 'assist-list' }); for (const f of flips) l.append(flipRow(f, s, a)); out.push(l); }
    return out;
  }
  const shown = r.proposals.map((p, i) => ({ p, i, id: idOf(i) })).filter((x) => !s.dismissed.has(x.id));
  const open = shown.filter((x) => !s.pinned.has(x.id));
  const ctl = el('div', { cls: 'in-ctl' });
  const names = [...new Set(shown.map((x) => x.p.member))];
  ctl.append(sw('other-wip-toggle', 'Use other projects idle slots', OTHER, false),
    el('span', { cls: 'in-sub', text: `${shown.length} proposal${shown.length === 1 ? '' : 's'}${names.length === 0 ? '' : ` for ${names.join(' and ')}`}` }),
    el('span', { cls: 'in-grow' }));
  if (open.length > 0) ctl.append(btn('proposal-accept-all', `Accept all (${open.length})`, { pri: true, off: s.busy, on: () => a.acceptAll() }));
  out.push(ctl);
  if (r.leftOut > 0) {
    const l = el('p', { cls: 'in-note in-jn', t: 'assist-left-out', text: leftOutText(r.leftOut) });
    l.setAttribute('data-k', 'warn');
    out.push(l);
  }
  if (s.refused !== null) out.push(note('warn', 'accept-refused', 'Accept refused', s.refused, [btn('replan', 'Re-plan', { pri: true, on: () => a.replan() }), btn('replan-later', 'Keep this revision', { on: () => a.keep() })]));
  if (s.repropose) out.push(note('', 'repropose-offer', 'Better proposals may exist', 'The plan or the free slots changed after these proposals were made. Nothing changes until you accept; the list below stays as it is until you ask again.', [btn('repropose', 'Re-propose', { pri: true, on: () => a.repropose() }), btn('repropose-later', 'Not now', { on: () => a.later() })]));
  for (const w of r.warnings.filter((x) => x.code === 'assist_pins_capped')) {
    const n = note('warn', 'assist-warning', 'Pins capped', `${w.text} The proposals below ignore the rest; remove pins you no longer need to bring the count under the cap.`);
    n.setAttribute('data-code', w.code);
    out.push(n);
  }
  if (s.ai?.assist === true) out.push(el('p', { cls: 'in-sub', t: 'ai-assist-header', text: `${AI_SOURCE} asked Industry to run assist` }));
  const list = el('div', { t: 'assist-list' });
  for (const f of flips) list.append(flipRow(f, s, a));
  for (const x of shown) list.append(proposalRow(x.p, x.i, r, s, a, o));
  out.push(list);
  const fin = el('div', { cls: 'in-fin', t: 'assist-finish' });
  const all = el('span', { t: 'finish-all' });
  all.append(document.createTextNode('All proposals accepted: finish '), el('b', { text: when(r.at, r.finishAll) }), document.createTextNode(`, ${delta(r.finish - r.finishAll)}`));
  const who = r.single === undefined ? undefined : o.character?.(r.single) ?? `character ${r.single}`;
  fin.append(all, el('span', { t: 'finish-single', text: who === undefined ? 'No one character can build it all alone.' : `${who} alone: ${when(r.at, r.finishSingle)}, ${delta(r.finish - r.finishSingle)}` }));
  out.push(fin);
  out.push(el('p', { cls: 'in-note in-jn', t: 'slack-note', text: "Slack counts each character's job slots, and a busy slot from the time it frees. A job with no character, or whose character's slots are unknown, is counted as if it had a free slot." }));
  if (r.unplaced.length > 0) {
    const sec = el('div', { cls: 'in-sec' });
    sec.append(el('h3', { text: 'Not placed' }), el('span', { cls: 'in-sub', text: 'Industry found no character for these. Nothing is proposed for them.' }));
    const ul = el('div', { t: 'unplaced-list' });
    r.unplaced.forEach((u, i) => {
      const row = el('div', { cls: 'in-prop', t: 'unplaced-row' });
      row.setAttribute('data-id', `u${i + 1}`);
      const h = el('div', { cls: 'in-prop-h' });
      h.append(unit(u, o));
      const code = u.codes[0] ?? '';
      const c = chip('unplaced-reason', 'warn', code === 'no_pool' ? 'Not in a pool' : 'No skill');
      c.setAttribute('data-code', code);
      h.append(c);
      row.append(h, el('p', { cls: 'in-note', text: u.reasons.join(' ') }));
      ul.append(row);
    });
    out.push(sec, ul);
  }
  return out;
}
