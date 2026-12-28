// The window states of board-states and the status line of board-library: the status line with its dot, offline (the line says so), the development
// stand-in's second line, store full (a banner with Back up library), library not opened (the library could not be opened: the alert in the tree place) and
// first run (also on the stand-in after a revoke: the message in the editor place with the three actions and Restore backup).
// Pure builders of board markup from the app's state; the shell places them. Wording: strings.ts. The bd-tag labels of the boards are not ported.
import type { AppState } from '../app/app.js';
import { joinNames } from '../logic/ask.js';
import { t } from '../logic/strings.js';
import { MAX_COMPARE } from '../logic/tree.js';
import { button } from './dialog.js';
import { el } from './dom.js';

export const CLASSES: readonly string[] = [
  'fm-status', 'fm-dot', 'fm-spin', 'fm-banner', 'fm-acts', 'fm-btn', 'is-sm', 'is-pri', 'fm-pane', 'fm-tree-pane', 'fm-ed-pane', 'fm-ph', 'fm-msg', 'fm-empty',
];
export const ATTRS: Readonly<Record<string, readonly string[]>> = {
  'role': ['status', 'alert'], 'aria-hidden': [], 'aria-label': [], 'type': ['button'], 'data-tone': ['ok', 'warn', 'bad'],
};

export type Tone = 'ok' | 'warn' | 'bad';

/** The dot of the status line (board library, status variants): bad when the engine stopped, warn while it starts, a character needs re-authorisation or the community is paused. */
export function statusTone(s: AppState): Tone {
  const st = s.status;
  if (st.engine === t('fm.st.1.engine.stopped')) return 'bad';
  const community = [t('fm.st.1.community.key'), t('fm.st.1.community.trial'), t('fm.st.1.community.off')];
  if (st.engine === t('fm.st.1.engine.starting') || !community.includes(st.community) || s.characters.list.some((c) => c.state.kind === 'reauth')) return 'warn';
  return st.demo !== null ? 'warn' : 'ok';             // the demo numbers are not real results; the words carry the state, the dot is warn
}

/** `spin`: a refresh of the in-game fittings runs; the spinner takes the dot's place. */
function line(doc: Document, tone: Tone, text: string, spin = false): HTMLElement {
  const mark = spin ? el(doc, 'span', { cls: 'fm-spin', attrs: { 'aria-hidden': true } }) : el(doc, 'span', { cls: 'fm-dot', attrs: { 'data-tone': tone, 'aria-hidden': true } });
  return el(doc, 'footer', { cls: 'fm-status', attrs: { role: 'status' } }, mark, el(doc, 'span', { text }));
}

/** The status line with the engine word replaced by the demo text on the fake engine (dev builds): a copy-only change, no new element. A release build has demo null. */
function st1Text(st: AppState['status']): string {
  if (st.demo === null || st.engine !== t('fm.st.1.engine.ready')) return st.text;          // starting and stopped say so: no demo numbers are shown then
  const tail = `Engine: ${st.engine}`;
  return st.text.endsWith(tail) ? `${st.text.slice(0, -tail.length)}${st.demo}` : `${st.text} · ${st.demo}`;
}

/** The characters shared with AI Chat in this page session, and the action that stops all of it. */
export interface ShareLine { names: readonly string[]; stop(trusted: boolean): void }
function shareLine(doc: Document, share: ShareLine): HTMLElement {
  const stop = button(doc, t('fm.st.2.act'), { sm: true, on: () => undefined });
  stop.addEventListener('click', (e) => { share.stop(e.isTrusted === true); });
  return el(doc, 'footer', { cls: 'fm-status', attrs: { role: 'status' } }, el(doc, 'span', { text: t('fm.st.2', { names: joinNames(share.names) }) }), stop);
}

/** The status line, or the offline line in its place while offline; then the stand-in line. */
export function statusLines(doc: Document, s: AppState, share?: ShareLine): HTMLElement[] {
  const out = [s.offline ? line(doc, 'warn', t('fm.lb.10')) : line(doc, statusTone(s), st1Text(s.status), s.refreshing === true)];
  if (share !== undefined && share.names.length > 0) out.push(shareLine(doc, share));
  if (s.backend === 'standin') out.push(line(doc, 'warn', t('fm.st.3')));
  // Compare holds 2 to 4 fits; with more picked it is off and this line says why (no dot: it is a reason, not a state)
  if ((s.picks?.length ?? 0) > MAX_COMPARE) out.push(el(doc, 'footer', { cls: 'fm-status', attrs: { role: 'status' } }, el(doc, 'span', { text: t('fm.cp.2', { n: s.picks.length }) })));
  return out;
}

/** The write failed for space; the edit stays on screen. */
export function fullBanner(doc: Document, s: AppState, onBackup: () => void): HTMLElement | null {
  const f = s.full;
  if (f === null) return null;
  return el(doc, 'div', { cls: 'fm-banner', attrs: { 'data-tone': 'bad', role: 'alert' } }, el(doc, 'p', { text: f.text }),
    el(doc, 'div', { cls: 'fm-acts' }, button(doc, f.action, { sm: true, on: onBackup })));
}

/** The tree pane with the alert instead of the tree. */
export function failedPane(doc: Document, s: AppState): HTMLElement {
  return el(doc, 'section', { cls: ['fm-pane', 'fm-tree-pane'], attrs: { 'aria-label': t('fm.lb.pane') } }, el(doc, 'div', { cls: 'fm-ph', text: t('fm.lb.pane') }),
    el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': 'bad', role: 'alert' } }, el(doc, 'p', { text: s.library.text })));
}

export interface EmptyActions { paste(): void; open(): void; search(): void; restore(): void; /** New fit and Pick ship: both open the hull picker, as in the non-empty layout. */ newFit(): void; pick(): void }
/** The editor pane of an empty library. */
export function emptyPane(doc: Document, a: EmptyActions): HTMLElement {
  return el(doc, 'section', { cls: ['fm-pane', 'fm-ed-pane'], attrs: { 'aria-label': t('fm.ed.lbl.paneEditor') } },
    el(doc, 'div', { cls: 'fm-empty', attrs: { role: 'status' } },
      el(doc, 'h3', { text: t('fm.lb.empty.title') }), el(doc, 'p', { text: t('fm.lb.empty.hint') }),
      el(doc, 'div', { cls: 'fm-acts' },
        button(doc, t('fm.lb.empty.act.paste'), { pri: true, on: a.paste }), button(doc, t('fm.lb.empty.act.open'), { on: a.open }), button(doc, t('fm.lb.empty.act.search'), { on: a.search }),
        button(doc, t('fm.mn.10.new'), { on: a.newFit }), button(doc, t('fm.ed.1.act.pick'), { on: a.pick })),
      el(doc, 'p', { text: t('fm.lb.empty.restore') }),
      el(doc, 'div', { cls: 'fm-acts' }, button(doc, t('fm.lb.empty.act.restore'), { sm: true, on: a.restore }))));
}
