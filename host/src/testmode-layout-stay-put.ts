/**
 * The industry-layout step's check of Build or buy on a narrow window: the change line grows and shrinks, and the control just pressed (Build/Buy,
 * Pace, Longest job, Undo) must stay at its place on screen within 1 px, so that a second press cannot hit another row. Undo of the last change takes the
 * button away: then the bottom of the line stays, so the second press lands on the line's text and not on a control below it. At the very top of the
 * page no scroll can move the content further down: that shift is logged and accepted.
 */
import { J, sleep } from './testmode-industry-world';

export interface StayPutKit {
  page: <T>(expr: string) => Promise<T>;
  settle: () => Promise<void>;
  resize: (width: number, height: number) => Promise<void>;
  log: (line: string) => void;
  fails: string[];
}

/** Where the page is scrolled to before the press: the control in the middle, the change line near the top, or the change line just above the view. */
type Place = 'centre' | 'line-in' | 'line-out';

interface Spot { top: number; lineHeight: number; lineShown: boolean; shown: boolean; scrollTop: number; maxScroll: number }

/** The measure of the control `sel` (of the line's bottom when the control is gone). */
const spotJs = (sel: string): string => `(() => {
  const line = document.querySelector('[data-t="change-line"]');
  let sc = line.parentElement; while (!['auto', 'scroll'].includes(getComputedStyle(sc).overflowY)) sc = sc.parentElement;
  const v = sc.getBoundingClientRect(), l = line.getBoundingClientRect(), e = document.querySelector(${J(sel)}), r = e?.getBoundingClientRect();
  return { top: r ? r.top : l.bottom, lineHeight: l.height, lineShown: l.bottom > v.top && l.top < v.bottom, shown: r ? r.bottom > v.top && r.top < v.bottom : false, scrollTop: sc.scrollTop, maxScroll: sc.scrollHeight - sc.clientHeight };
})()`;

/** Scrolls to `place`, then presses `sel` as a player does: the control takes the focus. Yields the spot before and right after the press. */
const pressJs = (sel: string, place: Place, gone: boolean): string => `(async () => {
  const b = document.querySelector(${J(sel)}), line = document.querySelector('[data-t="change-line"]');
  let sc = line.parentElement; while (!['auto', 'scroll'].includes(getComputedStyle(sc).overflowY)) sc = sc.parentElement;
  const v = sc.getBoundingClientRect(), l = line.getBoundingClientRect();
  if (${J(place)} === 'centre') b.scrollIntoView({ block: 'center' });
  else sc.scrollTop += ${J(place)} === 'line-in' ? l.top - v.top - 200 : l.bottom - v.top + 1;
  // The page is still: the spot of the control is the same over two looks 150 ms apart (a plan or a scroll that is still landing would move it under the press).
  let last = null;
  for (let n = 0; n < 40; n++) {
    await new Promise((done) => setTimeout(done, 150));
    const s = ${spotJs(sel)};
    if (last !== null && Math.abs(s.top - last.top) < 0.5 && s.scrollTop === last.scrollTop && s.lineHeight === last.lineHeight) break;
    last = s;
  }
  const before = ${spotJs(sel)};
  if (${gone}) before.top = line.getBoundingClientRect().bottom;
  b.focus({ preventScroll: true });
  b.click();
  await new Promise((done) => setTimeout(done, 0));
  return { before, now: ${spotJs(sel)} };
})()`;

export async function checkStayPut(kit: StayPutKit, widths: readonly number[], height: number): Promise<void> {
  const { page, settle, resize, log, fails } = kit;
  /** `last`: the press that takes its own control away (Undo of the only change). */
  const press = async (width: number, what: string, sel: string, place: Place, last = false): Promise<void> => {
    const name = `stays put ${width}px ${what}`;
    // A press before may still be on its way (a plan under load): the control is waited for, up to 15 s, before it counts as missing.
    for (let n = 0; n < 60 && await page<boolean>(`!!document.querySelector(${J(sel)})`) !== true; n++) await sleep(250);
    if (await page<boolean>(`!!document.querySelector(${J(sel)})`) !== true) { fails.push(`${name}: no control ${sel}`); return; }
    const { before, now } = await page<{ before: Spot; now: Spot }>(pressJs(sel, place, last));
    await settle();
    const after = await page<Spot>(spotJs(sel));
    if (!last && !before.shown) fails.push(`${name}: the control was not on screen at the press`);
    const shifts = [now.top - before.top, after.top - before.top];
    const atTop = shifts.every((d, i) => Math.abs(d) <= 1 || (d < 0 && [now, after][i]!.scrollTop < 1));
    const held = shifts.every((d) => Math.abs(d) <= 1);
    log(`SHIFT ${width}px ${what}: ${shifts.map((d) => d.toFixed(1)).join(' then ')} px; line ${before.lineHeight.toFixed(0)} to ${after.lineHeight.toFixed(0)} px, ${before.lineShown ? 'in view' : 'scrolled out'}; scroll ${before.scrollTop.toFixed(0)} to ${after.scrollTop.toFixed(0)}${!held && atTop ? '; at the top of the page, accepted' : ''}`);
    if (!held && !atTop) fails.push(`${name}: the control moved by ${shifts.map((d) => d.toFixed(1)).join(' then ')} px`);
  };
  /** The selector of the Buy button of the first group row still on Build. */
  const buyButton = async (): Promise<string> => {
    const id = await page<string>(`[...document.querySelectorAll('[data-t="decision-row"] [data-t="decision-toggle"]')].find((t) => t.querySelectorAll('button')[0].getAttribute('aria-pressed') === 'true').getAttribute('data-id')`);
    return `[data-t="decision-row"] [data-t="decision-toggle"][data-id="${id}"] button:nth-of-type(2)`;
  };
  const otherCap = async (): Promise<string> => `[data-t="maxjob-pick"][data-v="${await page<string>(`document.querySelector('[data-t="maxjob-pick"][aria-pressed="false"]').getAttribute('data-v')`)}"]`;
  const undo = '[data-t="change-undo"]';
  /** The number of changes the line counts (0 when it is idle). */
  const changes = (): Promise<number> => page<number>(`Number(/(\\d+) change/.exec(document.querySelector('[data-t="change-line"]')?.textContent ?? '')?.[1] ?? 0)`);
  for (const width of widths) {
    await resize(width, height);
    await page(`document.querySelector('[data-t="change-reset"]')?.click()`);
    await sleep(300);
    await settle();
    await press(width, 'Buy', await buyButton(), 'centre');
    await press(width, 'Buy again', await buyButton(), 'centre');
    await press(width, 'Fastest', '[data-t="pace-pick"][data-v="fast"]', 'line-in');
    await press(width, 'Longest job, line scrolled out', await otherCap(), 'line-out');
    // Undo is pressed as often as the line says there are changes: Fastest sets a change only when it finds a better cap, so a count fixed in the test would
    // press the last Undo under the label of another one (and a press whose control goes away would be measured as a move).
    for (let n = await changes(); n > 0; n = await changes()) await press(width, n === 1 ? 'Undo of the last change' : `Undo with ${n} changes`, undo, 'line-in', n === 1);
    // Reset takes its button away and the line goes back to its idle text, which wraps; the rows below stay where they are.
    await press(width, 'Buy for Reset', await buyButton(), 'centre');
    await press(width, 'Buy again for Reset', await buyButton(), 'centre');
    await press(width, 'Reset', '[data-t="change-reset"]', 'line-in', true);
  }
}
