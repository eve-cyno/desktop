// The start list of the Review page, as the board plugin-industry-wizard.html draws it (frame startList, hook start-list): what
// to install and when, one line per pilot, start day and item ("Day 0 · Pilot A · install Carbon Fiber × 10 jobs of 21 d"), and a "Copy as text"
// button that copies exactly the lines shown. The lines come from the engine's own jobs (FJob start, characterId and member); jobs of the same
// item, length and day count as one line. Without a known pilot the line names none. Copy runs inside the click (copyInGesture); when the
// page refuses, a read-only field with the same text is selected, as on the materials page.
import { el } from './dom.js';
import { focusField } from './item.js';
import { btn } from './wizard-steps.js';
import { copyInGesture } from './m7.js';
import { lengthText } from './lane.js';
import { pilotOf } from './slot-lane.js';
import { counted } from '../plural.js';
import type { FPlan } from './wizard-plan.js';

export const HOOKS = ['start-list', 'start-copy', 'toast', 'copy-fallback', 'copy-field', 'copy-close'];
export const CLASSES = ['in-m1', 'in-step', 'in-tl', 'in-btn', 'in-sm', 'in-toast', 'in-copy', 'in-copyf', 'in-bact', 'in-next', 'in-lab'];
export const STATES: string[] = [];

const D = 86_400;
const TOAST_MS = 2_500;

export interface StartLine { day: number; pilot: string | null; typeId: number; name: string; activity: number; seconds: number; jobs: number; start: number }

/** The plan's jobs, one line per pilot, start day, item, activity and length, sorted by day, then pilot (his first start that day), then start. */
export function startLines(plan: FPlan, names: ReadonlyMap<number, string>, pilots: ReadonlyArray<{ id: number; name: string }>): StartLine[] {
  const by = new Map<string, StartLine>();
  for (const j of plan.jobs) {
    const day = Math.floor(j.start / D);
    const pilot = pilotOf(j, pilots);
    const key = `${day}|${pilot ?? ''}|${j.typeId}|${j.activity}|${j.seconds}`;
    const l = by.get(key);
    if (l === undefined) by.set(key, { day, pilot, typeId: j.typeId, name: names.get(j.typeId) ?? `Type ${j.typeId}`, activity: j.activity, seconds: j.seconds, jobs: 1, start: j.start });
    else { l.jobs += 1; l.start = Math.min(l.start, j.start); }
  }
  // Within a day a player logs in one pilot after the other: each pilot's lines stand together, the pilot who starts first comes first.
  // His lines go by their first start; at the same start a copy comes before an invention, and both before what is built from them.
  const lines = [...by.values()];
  const first = new Map<string, number>();
  const at = (l: StartLine): string => `${l.day}|${l.pilot ?? ''}`;
  for (const l of lines) first.set(at(l), Math.min(first.get(at(l)) ?? l.start, l.start));
  const rank = (l: StartLine): number => (l.activity === 5 ? 0 : l.activity === 8 ? 1 : 2);
  return lines.sort((a, b) => a.day - b.day || first.get(at(a))! - first.get(at(b))! || (a.pilot ?? '').localeCompare(b.pilot ?? '') || a.start - b.start || rank(a) - rank(b) || a.name.localeCompare(b.name) || a.seconds - b.seconds);
}

/** The text of each line: "Day 0 · Pilot A · install Carbon Fiber × 10 jobs of 21 d". */
export const startText = (lines: readonly StartLine[]): string[] =>
  lines.map((l) => [`Day ${l.day}`, ...(l.pilot === null ? [] : [l.pilot]), `${l.activity === 8 ? 'invent' : 'install'} ${l.name} × ${counted(l.jobs, 'job')} of ${lengthText(l.seconds)}`].join(' · '));

/** What the lines of the first start day leave for later: the next start day, the jobs that finish by then and the jobs still to install; null when the first day has them all. */
export function nextAfter(plan: FPlan): { day: number; finish: number; more: number } | null {
  if (plan.jobs.length === 0) return null;
  const first = Math.min(...plan.jobs.map((j) => Math.floor(j.start / D)));
  const later = plan.jobs.filter((j) => Math.floor(j.start / D) > first);
  if (later.length === 0) return null;
  const day = Math.min(...later.map((j) => Math.floor(j.start / D)));
  const at = day * D;
  return { day, finish: plan.jobs.filter((j) => Math.floor(j.start / D) === first && j.start + j.seconds <= at + D - 1).length, more: later.length };
}

export interface StartListOpts {
  plan: FPlan;
  names: ReadonlyMap<number, string>;
  pilots: ReadonlyArray<{ id: number; name: string }>;
  /** Copies `text` inside the click; false when the page refused. Default: copyInGesture. */
  copy?: (text: string) => boolean;
}

export function startListView(o: StartListOpts): HTMLElement {
  const copy = o.copy ?? copyInGesture;
  // The first jobs: the lines of the first start day. The later ones come with the Next line and the project's own reminders.
  const all0 = startLines(o.plan, o.names, o.pilots);
  const text = startText(all0.filter((l) => l.day === (all0[0]?.day ?? 0)));
  const next = nextAfter(o.plan);
  const root = el('div', { cls: 'in-m1', t: 'start-list' });
  let toast: HTMLElement | null = null;
  let fallback: HTMLElement | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = (): void => { toast?.remove(); fallback?.remove(); toast = null; fallback = null; };

  const step = el('div', { cls: 'in-step' });
  const h = el('h4');
  if (text.length === 0) {
    h.textContent = '2 · Install the first jobs';
    step.append(h, el('p', { cls: 'in-tl', text: 'No jobs to install: everything is bought or in stock.' }));
    root.append(step);
    return root;
  }
  const all = text.join('\n');
  const onCopy = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    clear();
    if (copy(all)) {
      toast = el('span', { cls: 'in-toast', t: 'toast', text: `Copied ${counted(text.length, 'line')}` });
      toast.setAttribute('role', 'status');
      step.append(toast);
      timer = setTimeout(() => { toast?.remove(); toast = null; }, TOAST_MS);
      (timer as { unref?: () => void }).unref?.();
      return;
    }
    const box = el('div', { cls: 'in-copy', t: 'copy-fallback' });
    box.setAttribute('role', 'status');
    const ta = el('textarea', { cls: 'in-copyf', t: 'copy-field' });
    ta.value = all;
    ta.setAttribute('readonly', '');
    ta.setAttribute('rows', String(Math.min(8, text.length + 1)));
    ta.setAttribute('aria-label', 'Start list, selected for copying');
    const acts = el('span', { cls: 'in-bact' });
    acts.append(btn('copy-close', 'Close', { on: clear }));
    box.append(el('b', { text: 'Copy did not go through.' }), el('span', { text: 'The start list below is selected. Press Ctrl+C to copy it.' }), ta, acts);
    fallback = box;
    step.append(box);
    queueMicrotask(() => { try { focusField(ta); } catch { /* the field is still selectable by hand */ } });
  };
  const copyBtn = btn('start-copy', 'Copy as text', { on: onCopy });
  copyBtn.className = 'in-btn in-sm';
  h.append(document.createTextNode('2 · Install the first jobs '), copyBtn);
  step.append(h, ...text.map((t) => el('p', { cls: 'in-tl', text: t })));
  if (next !== null) {
    const nx = el('div', { cls: 'in-next' });
    nx.append(el('span', { cls: 'in-lab', text: 'Next' }), document.createTextNode(` Day ${next.day}: ${counted(next.finish, 'job')} finish, ${next.more} more to install.`));
    step.append(nx);
  }
  step.append(el('p', { cls: 'in-tl', text: 'The project keeps this plan; Cyno tells you when a step is due.' }));
  root.append(step);
  return root;
}
