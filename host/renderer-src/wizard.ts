// The add-characters wizard and the re-authorisation dialog (desktop-host-characters.html boards 22 to 29 and 35 to 37). One
// host-modal dialog in the main window, drawn from the boards' `wz-*` templates, on the host layer like the permission prompt (a plugin view
// in the slot is snapshotted and the page below is inert). The host owns the round (`round.*`); this page follows `round.state` and shows
// what it says: add mode walks the board's four steps, re-authorisation mode runs the queue in the same dialog. Cancel never asks. Escape does
// nothing (as the prompt). Every string from the host goes in as text.
import { call, on } from './bridge.js';
import { $, text, tpl, leaveScrim } from './dom.js';
import { press, setColor, setInitials } from './common.js';
import { closeAllPopups, releaseLayer, withLayer } from './layer.js';
import { reauthHook } from './reauthhook.js';
import { holdInert, trap } from './prompt.js';
import type { CharactersView, RoundOutcome, RoundView } from '../shared/hostui';

export type WizardMode = 'add' | 'reauth';
export type Wizard = { open(mode: WizardMode, characterId?: number): void };
/** The first-run wizard lends its dialog to step 5: `back` returns to step 4, `skip` is "Add later" (same action as Skip setup on steps 1-4), `end` is Done or Cancel (the dialog is the caller's to close). */
export type FirstRun = { back(): void; skip(): void; end(): void };

type Screen = 'first' | 'signin' | 'starting' | 'waiting' | 'result' | 'error' | 'timeout' | 'wrong' | 'fatigue';
type Start = { kind: 'add' } | { kind: 'reauth'; characterId?: number; resume?: boolean; /** A plugin asked (characters.open): the host does not pin its item. */ byPlugin?: true;
  /** With byPlugin: the host's number of that ask (`wizard.open`), sent back so the host adds that ask's plugin's scopes. */ ask?: number;
  /** Assets: Settings > Characters' Turn on: the plugin and the line's group whose per-character scopes the host adds (it computes them). */ turnOn?: TurnOn };
type TurnOn = { pluginId: string; group: string };
type ResultRow = { name: string | null; sub: string; label: string; tone: 'ok' | 'warn' | ''; kind: 'done' | 'already' | 'skipped' };
type State = {
  mode: WizardMode; screen: Screen; scrim: HTMLElement;
  round: RoundView | null; last: Start | null; rows: ResultRow[];
  notice: string | null; err: { code: string; detail: string } | null; expect: string | null;
  /** The plugin that asked for this re-authorisation (characters.open), shown as "Asked by <name>."; null when the user asked. */
  asker: string | null;
  /** The host's number of that ask (`wizard.open` `ask`); null when the user asked or the host gave none. */
  ask: number | null;
  scopes: string[] | null; suggest: string[] | null; skipping: boolean;
  fatigue: { plugin: string; added: number; pending: number; ids: number[]; switchCount: number; switchTo: 'allRead' | 'everything' } | null;
  tm: HTMLElement | null; ring: SVGElement | null; total: number;
  first: FirstRun | null;
};

const ROUND_MS_FALLBACK = 180_000;
const CIRCUMFERENCE = 440; // the board's stroke-dasharray
const NAMES_SHOWN = 5;
const ARM_MS = 500; // after the starting screen is drawn, Cancel ignores presses for this long
let armedAt = 0;

let win: HTMLElement;
let S: State | null = null;
let opening = false;
let external = false; // the first-run wizard's steps 1 to 4 are up: no round dialog opens beside them
let held: { round: RoundView | null; outcome?: RoundOutcome }[] = []; // round states that came while the dialog was still rising
let view: CharactersView | null = null;
let timer: number | undefined;
let wakeTimer: number | undefined;

const initialsOf = (name: string): string => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase();
};
const pad = (n: number): string => String(n).padStart(2, '0');
const mmss = (ms: number): string => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${pad(Math.floor(s / 60))}:${pad(s % 60)}`; };
const pending = (): number => view?.vault.queue.pending ?? 0;

// ---- small builders -----------------------------------------------------------------------------------------------------------

function icon(name: string): SVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'i s');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

type Btn = { label: string; primary?: boolean; icon?: string; off?: boolean; run: () => void };
function button(b: Btn): HTMLElement {
  const el = document.createElement('span');
  el.className = b.primary ? 'btn lg g' : 'btn lg'; // class-from-table: the board's two dialog buttons
  if (b.icon) el.append(icon(b.icon));
  el.append(document.createTextNode(b.label));
  press(el, () => { if (!el.classList.contains('dis')) b.run(); });
  if (b.off) { el.classList.add('dis'); el.setAttribute('aria-disabled', 'true'); el.tabIndex = -1; }
  return el;
}

/** Rebuilds the footer: `left` buttons, the spacer, `right` buttons (the board's order). */
function footer(dlg: HTMLElement, left: Btn[], right: Btn[], label?: string): void {
  const f = $(dlg, '.dlg-f');
  const sp = document.createElement('span');
  sp.className = 'sp';
  const lbl = label === undefined ? [] : [Object.assign(document.createElement('span'), { className: 'lbl', textContent: label })]; // the board's "Next: <name>"
  f.replaceChildren(...left.map(button), sp, ...lbl, ...right.map(button));
}

export function header(dlg: HTMLElement, title: string, right: string): void {
  const h = $(dlg, '.dlg-h');
  for (const n of [...h.childNodes]) if (n.nodeType === Node.TEXT_NODE) n.remove();
  h.insertBefore(document.createTextNode(title), h.querySelector('.r'));
  text($(h, '.r'), right);
}

/** The first run has five steps: Text size, Welcome, Plugins, ESI access, Add your characters (the sign-in phase). */
export const FIRST_RUN_TOTAL = 5;
/** The setup title bar and bars of first-run step `n` (the templates of steps 3 to 5 keep the older boards' four-step counters; this sets the right one at run time). */
export function firstRunHeader(dlg: HTMLElement, n: number): void {
  header(dlg, 'Set up EVE-Cyno', `EVE-Cyno host · step ${n} of ${FIRST_RUN_TOTAL}`);
  steps(dlg, FIRST_RUN_TOTAL, n);
}

/** `total` bars of which the first `lit` are on. */
export function steps(dlg: HTMLElement, total: number, lit: number): void {
  const el = $(dlg, '.steps');
  el.replaceChildren(...Array.from({ length: total }, (_, i) => { const b = document.createElement('i'); if (i < lit) b.className = 'on'; return b; }));
  if (total === 4) el.style.removeProperty('grid-template-columns'); else el.style.gridTemplateColumns = `repeat(${total},1fr)`;
}

/** A `.note` (info icon by default) with plain text. */
function note(icn: string, s: string): HTMLElement {
  const n = $(tpl('wz-error'), '.note');
  n.removeAttribute('style');
  n.querySelector('use')?.setAttribute('href', `#i-${icn}`);
  text($(n, 'span'), s);
  return n;
}

/** The line of a re-authorisation a plugin asked for (characters.open): the host's words around the plugin's name. */
/** The longest plugin name the line shows (the host cuts it too, main.ts capName): 40 characters, then an ellipsis. */
const NAME_CAP = 40;
const capName = (name: string): string => {
  const one = [...name.replace(/\s+/g, ' ').trim()];
  return one.length <= NAME_CAP ? one.join('') : `${one.slice(0, NAME_CAP - 1).join('').trimEnd()}\u2026`;
};
export const askedBy = (name: string): string => `Asked by ${capName(name)}.`;
/** The "Asked by <name>." note: the name goes in as text (never markup) and is capped (exported for the GUI test). */
export const askedByNote = (name: string): HTMLElement => note('info', askedBy(name));
/** Assets: what a turn-on or a plugin's characters.open adds to this sign-in. */
function addsNote(a: { plugin: string; scopes: string[] }): HTMLElement {
  const n = $(tpl('wz-reauth-adds'), '.note');
  text($(n, 'span'), `Adds for ${a.plugin}: ${a.scopes.join(', ')}. Every permission it holds stays.`);
  return n;
}

function reopenLink(label: HTMLElement): void {
  label.style.cursor = ''; // the pointer comes from glue.css (role="button")
  press(label, () => { if (S?.round) void call('round.reopen', { roundId: S.round.roundId }).catch(() => {}); });
}

// ---- the screens --------------------------------------------------------------------------------------------------------------

function bodyOf(dlg: HTMLElement): HTMLElement { return $(dlg, '.dlg-b'); }

/** The title bar and bars of the add wizard. One count per flow, never backwards: the first run keeps its setup header (step 5 of 5) through the whole sign-in phase;
 *  the standalone wizard counts steps 1 to 3 in its first round, and a later round (rows already hold a result) says "round N" with the bars kept full. */
function addHeader(dlg: HTMLElement, step: number): void {
  const st = S;
  if (st?.first) { firstRunHeader(dlg, FIRST_RUN_TOTAL); return; }
  const round = st ? (step === 3 ? st.rows.length : st.rows.length + 1) : 1; // the result shows the round just run, a wait screen the one under way
  if (st && step > 1 && round > 1) { header(dlg, 'Add characters', `EVE-Cyno host · round ${round}`); steps(dlg, 3, 3); return; }
  header(dlg, 'Add characters', `EVE-Cyno host · step ${step} of 3`);
  steps(dlg, 3, step);
}

/** The title bar and bars of a re-authorisation dialog: "<index> of <total>" while a round or the queue is shown. */
function reauthHeader(dlg: HTMLElement, right?: string): void {
  const p = S?.round?.progress;
  header(dlg, 'Re-authorise characters', right ?? (p ? `EVE-Cyno host · ${p.index} of ${p.total}` : `EVE-Cyno host · ${pending()} queued`));
}

/** The scope line of the sign-in (steps 1 and 4). Up to 12 labels are listed as they are; a wider set is one summary of the read permissions (only the two wide bundles may call it "every"; else a count with the first three as examples), then the actions by label. */
const READ_LABEL = /^(Read|Search|Track) /;
const lower = (l: string): string => l.charAt(0).toLowerCase() + l.slice(1);
/** The examples of a long read list: the ones users know, in this order (location, ship, skills, wallet), as they are named in the list; else the first three labels. */
const EXAMPLES = ['location', 'ship', 'skills', 'wallet'];
export function examples(reads: string[]): string {
  const plain = reads.map(l => lower(l.replace(READ_LABEL, '').replace(/^your /i, '')));
  const found = EXAMPLES.filter(e => plain.some(p => p === e || p === `current ${e}`));
  return (found.length > 0 ? found : plain.slice(0, 3)).join(', ');
}
/** The sign-in's scope sentence: one sentence, so only its first label keeps its capital. */
export function scopeLine(labels: string[], bundle?: string): string {
  const reads = labels.filter(l => READ_LABEL.test(l));
  if (reads.length <= 12) return `${labels.map((l, i) => i === 0 ? l : lower(l)).join(', ')}.`;
  const acts = labels.filter(l => !READ_LABEL.test(l));
  const wide = bundle === 'allRead' || bundle === 'everything';
  const eg = examples(reads);
  const head = wide ? `Every read permission (${reads.length}).` : `${reads.length} read permissions (e.g. ${eg}).`;
  return `${head}${acts.length > 0 ? ` Only when you click: ${acts.map(lower).join(', ')}.` : ''}`;
}

function cancelBtn(): Btn { return { label: 'Cancel', run: cancel }; }

function suggestLine(names: string[]): HTMLElement {
  const p = document.createElement('p');
  p.className = 'note2';
  const shown = names.slice(0, NAMES_SHOWN).join(', ');
  p.dataset.suggest = 'true';
  p.textContent = `${names.length} not authorised: ${shown}${names.length > NAMES_SHOWN ? ` and ${names.length - NAMES_SHOWN} more` : ''}`;
  return p;
}

function signInScreen(st: State): HTMLElement {
  const dlg = $(tpl('wz-step1'), '.dlg');
  addHeader(dlg, 1);
  if (st.scopes && st.scopes.length > 0) {
    const req = $(dlg, '.req');
    text($(req, '.d'), scopeLine(st.scopes, view?.vault.bundle));
    req.querySelector('.m')?.remove(); // the board's mono list names five scope ids; the labels above are what this round asks
  }
  if (st.suggest && st.suggest.length > 0) bodyOf(dlg).append(suggestLine(st.suggest));
  footer(dlg, [cancelBtn()], [{ label: 'Sign in', primary: true, icon: 'pop', run: () => void startRound({ kind: 'add' }) }]);
  return dlg;
}

/** First run, step 5 (C:21): Sign in continues as the add wizard's waiting and result screens. */
function firstScreen(st: State): HTMLElement {
  const dlg = $(tpl('ob-step4'), '.dlg');
  firstRunHeader(dlg, FIRST_RUN_TOTAL);
  const req = $(dlg, '.req');
  req.querySelector('.m')?.remove(); // the board's mono list names plugins that may not be installed; the labels of the scopes the round will ask for replace it
  if (st.scopes && st.scopes.length > 0) text($(req, '.d'), scopeLine(st.scopes, view?.vault.bundle));
  const first = st.first!;
  footer(dlg, [{ label: 'Add later', run: () => { clearInterval(timer); S = null; first.skip(); } }], [
    { label: 'Back', run: () => { clearInterval(timer); S = null; first.back(); } },
    { label: 'Sign in', primary: true, icon: 'pop', run: () => void startRound({ kind: 'add' }) },
  ]);
  return dlg;
}

/** The ring and the countdown of a waiting dialog: `tm` is "mm:ss" to the round's deadline. */
function wireRing(st: State, dlg: HTMLElement, round: RoundView | null): void {
  st.tm = $(dlg, '.ring .tm');
  st.ring = dlg.querySelector<SVGElement>('.ring circle:nth-of-type(2)');
  st.total = round ? Math.max(1000, round.deadline - Date.now()) : ROUND_MS_FALLBACK;
  tick();
}

function tick(): void {
  const st = S;
  if (!st || !st.tm) return;
  if (!st.round) { text(st.tm, '--:--'); return; }
  const left = st.round.deadline - Date.now();
  text(st.tm, mmss(left));
  if (st.ring) st.ring.setAttribute('stroke-dashoffset', String(Math.round(CIRCUMFERENCE * (1 - Math.max(0, Math.min(1, left / st.total))))));
  st.tm.style.color = left <= 0 ? 'var(--c-warn-text)' : '';
}

function startingScreen(st: State): HTMLElement {
  const dlg = $(tpl(st.mode === 'add' ? 'wz-step2' : 'wz-reauth'), '.dlg');
  if (st.mode === 'add') addHeader(dlg, 2); else { reauthHeader(dlg); steps(dlg, Math.max(1, pending()), 1); text($(dlg, '.steplab'), 'Starting'); $(dlg, '.hr').remove(); }
  text($(dlg, 'h2'), 'Opening the browser');
  text($(dlg, '.lead'), 'Waiting for your keychain and the EVE sign-in page.');
  dlg.querySelector('.dlg-b > div[style*="center"]')?.remove();
  $(dlg, '.note').remove();
  wireRing(st, dlg, null);
  footer(dlg, [{ label: 'Cancel', run: () => { if (Date.now() >= armedAt) cancel(); } }], []);
  armedAt = Date.now() + ARM_MS; // a second Enter or click meant for the button that opened this screen ("Try again") does not hit Cancel
  return dlg;
}

function groupNameOf(name: string): string | null {
  const c = view?.characters.find(x => x.name === name);
  if (!c) return null;
  return view?.groups.find(g => g.characterIds.includes(c.id) && !g.virtual)?.name ?? null;
}

function waitingScreen(st: State): HTMLElement {
  const r = st.round!;
  const dlg = $(tpl(r.kind === 'add' ? 'wz-step2' : 'wz-reauth'), '.dlg');
  if (r.kind === 'add') {
    addHeader(dlg, 2);
    const nt = $(dlg, '.note');
    // "Each round times out after 3 minutes. Skip to keep the characters already added. Browser tab closed? <Reopen the sign-in page>"
    const link = $(nt, 'b');
    reopenLink(link);
    if (st.rows.some(x => x.kind === 'done')) { // round 2 or later: another game account is reached with Switch user on the EVE page (as in a re-authorisation)
      const sw = document.createElement('b');
      sw.textContent = 'Switch user';
      $(nt, 'span').replaceChildren(document.createTextNode('Each round times out after 3 minutes. Skip to keep the characters already added. Another game account? Choose '), sw, document.createTextNode(' on the EVE page. Browser tab closed? '), link);
    }
    if (st.notice) nt.before(note('info', st.notice));
  } else {
    reauthHeader(dlg);
    const p = r.progress;
    steps(dlg, Math.max(1, p?.total ?? 1), p?.index ?? 1);
    text($(dlg, '.steplab'), p ? `Character ${p.index} of ${p.total}` : 'Character 1 of 1');
    const who = r.expect ?? 'the character';
    text($(dlg, 'h2'), `Pick ${who}`);
    const hr = $(dlg, '.hr');
    const c = view?.characters.find(x => x.name === r.expect);
    setInitials($(hr, '.av'), initialsOf(r.expect ?? '?'));
    text($(hr, '.gr b'), r.expect ?? 'Character');
    // The host's reason (rounds.ts reauthReason) also counts the per-character scopes a turn-on adds, whose sign-in is valid (Assets).
    const why = r.reason ?? (c && c.missing.length > 0 ? 'more access needed' : 'sign-in no longer valid');
    text($(hr, '.sub'), `${groupNameOf(r.expect ?? '') ?? 'Characters'} · ${why}`);
    const nt = $(dlg, '.note');
    const span = $(nt, 'span');
    const link = document.createElement('b');
    link.style.color = 'var(--c-ice)';
    link.textContent = 'Reopen the sign-in page';
    const sw = document.createElement('b');
    sw.textContent = 'Switch user';
    span.replaceChildren(document.createTextNode(`Each round times out after 3 minutes. ${who} on another game account? Choose `), sw, document.createTextNode(' on the EVE page. Browser tab closed? '), link);
    reopenLink(link);
    if (r.adds) nt.before(addsNote(r.adds)); // the Adds note, then the Asked by note
    if (st.asker) nt.before(askedByNote(st.asker));
    if (st.notice) nt.before(note('info', st.notice));
  }
  wireRing(st, dlg, r);
  footer(dlg, [cancelBtn()], [{ label: 'Skip', off: st.skipping, run: () => skip(r.roundId) }], r.kind === 'reauth' && r.next ? `Next: ${r.next}` : undefined); // the host names a next character only when the dialog will go on to it
  return dlg;
}

function rowEl(r: ResultRow): HTMLElement {
  const el = $(tpl('wz-result-row'), '.hr');
  const av = $(el, '.av');
  setInitials(av, r.name === null ? '–' : initialsOf(r.name));
  av.classList.toggle('on', r.tone === 'ok');
  text($(el, '.gr b'), r.name ?? 'Sign-in round');
  text($(el, '.sub'), r.sub);
  const tag = $(el, '.tag');
  tag.className = r.tone === '' ? 'tag' : `tag ${r.tone}`; // class-from-table: 'tag', 'tag ok', 'tag warn'
  text(tag, r.label);
  return el;
}

function leadOf(st: State): { text: string; nothing: boolean } {
  const n = (k: ResultRow['kind']): number => st.rows.filter(r => r.kind === k).length;
  const done = n('done'), already = n('already'), skipped = n('skipped');
  const parts = st.mode === 'add'
    ? [done > 0 ? `${done} added` : '', already > 0 ? `${already} already added` : '', skipped > 0 ? `${skipped} skipped` : '']
    : [done > 0 ? `${done} re-authorised` : '', skipped > 0 ? `${skipped} skipped` : ''];
  const nothing = done + already === 0;
  if (nothing) return { text: st.mode === 'add' ? 'Nothing added.' : 'Nothing re-authorised.', nothing };
  return { text: `${parts.filter(Boolean).join(', ')}.`, nothing };
}

function resultScreen(st: State): HTMLElement {
  const dlg = $(tpl(st.mode === 'add' ? 'wz-step3' : 'wz-reauth-done'), '.dlg');
  if (st.mode === 'add') addHeader(dlg, 3);
  else { header(dlg, 'Re-authorise characters', 'EVE-Cyno host · done'); steps(dlg, Math.max(1, st.rows.length), Math.max(1, st.rows.length)); }
  const lead = leadOf(st);
  text($(dlg, '.lead'), lead.text);
  const b = bodyOf(dlg);
  for (const r of [...b.querySelectorAll('.hr')]) r.remove();
  b.append(...st.rows.map(rowEl));
  if (lead.nothing && st.mode === 'add') b.append(note('info', 'No character was authorised in this round. Skipped and timed-out rounds add nothing and change nothing.'));
  b.style.maxHeight = `${Math.max(160, st.scrim.clientHeight - 150)}px`; // more rows scroll inside the dialog body (C:37)
  b.classList.add('scroll');
  const done: Btn = { label: 'Done', primary: true, run: close };
  if (st.mode === 'add') {
    const again: Btn = lead.nothing
      ? { label: 'Sign in again', primary: true, icon: 'pop', run: () => void startRound({ kind: 'add' }) }
      : { label: 'Add another character', primary: true, icon: 'uplus', run: () => void startRound({ kind: 'add' }) };
    footer(dlg, [again], [done]);
  } else footer(dlg, [], [done]);
  return dlg;
}

/** A round that could not start, or ended in an error: the board's "before a round" dialogs (C:29). */
function errorScreen(st: State): HTMLElement {
  const dlg = $(tpl('wz-error'), '.dlg');
  const e = st.err ?? { code: 'internal', detail: 'The sign-in failed.' };
  if (st.first) firstRunHeader(dlg, FIRST_RUN_TOTAL); // the sign-in failed in the first run: its setup header, not the add wizard's
  else if (st.mode === 'add') { header(dlg, 'Add characters', 'EVE-Cyno host · step 1 of 3'); steps(dlg, 3, 1); } else { reauthHeader(dlg); steps(dlg, Math.max(1, pending()), 1); }
  const lock = $(dlg, '.note');
  switch (e.code) {
    case 'keychain_unavailable':
      text($(dlg, 'h2'), 'Your keychain is locked');
      text($(dlg, '.lead'), 'Unlock your keychain, then try again.');
      break; // the board's note (lock icon) stays
    case 'port_busy':
      text($(dlg, 'h2'), 'The sign-in port is busy');
      text($(dlg, '.lead'), 'Another program is using the local port that receives the EVE sign-in. Close it or wait a minute, then try again.');
      lock.remove();
      break;
    case 'sso_unavailable':
      text($(dlg, 'h2'), 'EVE sign-in is unreachable');
      text($(dlg, '.lead'), 'login.eveonline.com does not answer. Characters you already added keep working; try again later.');
      lock.remove();
      break;
    case 'vault_corrupt':
      text($(dlg, 'h2'), 'Your character list could not be read');
      text($(dlg, '.lead'), 'The file may be damaged. The Characters page offers to set it aside and start empty.');
      lock.remove();
      break;
    default:
      text($(dlg, 'h2'), e.code === 'internal' ? 'The sign-in could not be started' : 'The sign-in failed');
      text($(dlg, '.lead'), e.detail);
      lock.remove();
  }
  const last = st.last ?? singleTarget(st);
  footer(dlg, [cancelBtn()], [{ label: 'Try again', primary: true, icon: 'refresh', run: () => { if (last) void startRound(retryOf(last)); else if (st.mode === 'add') { st.screen = st.first ? 'first' : 'signin'; render(); } else cancel(); } }]);
  return dlg;
}

/** Re-authorisation stopped on a timeout or a wrong character: the item stays queued; Skip ends the dialog with it still queued. */
function stoppedScreen(st: State, wrong: boolean): HTMLElement {
  const dlg = $(tpl(wrong ? 'wz-reauth-wrong' : 'wz-timeout'), '.dlg');
  reauthHeader(dlg, `EVE-Cyno host · ${pending()} queued`);
  steps(dlg, Math.max(1, pending()), 1);
  const who = st.expect ?? 'the character';
  if (wrong) {
    text($(dlg, '.lead'), `You picked another character; pick ${who}.`);
    text($(dlg, 'h2'), 'Wrong character');
    setInitials($(dlg, '.hr .av'), initialsOf(who));
    text($(dlg, '.hr .gr b'), who);
    text($(dlg, '.hr .sub'), `${groupNameOf(who) ?? 'Characters'} · sign-in no longer valid`);
    const span = $(dlg, '.note span');
    const sw = document.createElement('b');
    sw.textContent = 'Switch user';
    span.replaceChildren(document.createTextNode(`The EVE page signs in whoever is selected there. ${who} on another game account? Choose `), sw, document.createTextNode(' first.'));
  } else {
    text($(dlg, '.lead'), 'No character was authorised within 3 minutes.');
    st.tm = $(dlg, '.ring .tm');
  }
  if (st.skipping) text($(dlg, '.lead'), 'Skipping this character.'); // the click is answered at once; the next screen follows the host's word
  footer(dlg, [cancelBtn()], [
    { label: 'Skip', off: st.skipping, run: () => skipStopped(st) },
    { label: 'Sign in again', primary: true, icon: 'pop', off: st.skipping, run: () => { const again = st.last ?? singleTarget(st); if (again) void startRound(retryOf(again)); else cancel(); } },
  ]);
  return dlg;
}

/** The character a round was started for, when it was started for one; for a round another surface opened, found by the expected name. */
function singleTarget(st: State): Start | null {
  if (st.last) return st.last;
  if (st.mode === 'add') return { kind: 'add' };
  const c = st.expect === null ? undefined : view?.characters.find(x => x.name === st.expect);
  return c ? { kind: 'reauth', characterId: c.id } : null;
}

/** The character the stopped screen is about: the one the last round expected, else the one a single re-authorisation was started for. */
function stoppedId(st: State): number | undefined {
  const byName = st.expect === null ? undefined : view?.characters.find(x => x.name === st.expect)?.id;
  if (byName !== undefined) return byName;
  return st.last?.kind === 'reauth' ? st.last.characterId : undefined;
}

/**
 * Skip on a stopped screen: the host skips the stopped item, named by id, and, for a queue run, the next pending item starts in this
 * dialog. Without an id the page does not guess (the host would skip the head of the queue): the dialog closes and the queue stays as it is.
 */
function skipStopped(st: State): void {
  if (st.skipping) return;
  const characterId = stoppedId(st);
  if (characterId === undefined) { cancel(); return; }
  const chain = st.last?.kind === 'reauth' && st.last.characterId === undefined;
  st.skipping = true;
  render();
  void call('round.skipStopped', { chain, characterId }).catch(() => { if (S === st) { st.skipping = false; render(); } });
}

/** One plugin's grant queued 3 or more characters under the standard bundle. */
function fatigueScreen(st: State): HTMLElement {
  const dlg = $(tpl('wz-fatigue'), '.dlg');
  const f = st.fatigue ?? { plugin: 'A plugin', added: pending(), pending: pending(), ids: [], switchCount: pending(), switchTo: 'allRead' as const };
  header(dlg, 'Re-authorise characters', `EVE-Cyno host · ${f.pending} queued`);
  const pbox = $(dlg, '.pbox');
  setColor(pbox, 'c-fit');
  text($(pbox, 'b'), f.plugin);
  text($(pbox, '.sub'), 'now needs more access');
  const writes = f.switchTo === 'everything'; // the grant asks a write scope
  text($(dlg, '.lead'), `${writes ? 'You allowed it to do more.' : 'You allowed it to read more.'} Each of these characters signs in once more in the browser.`);
  if (writes) text($(dlg, '.note span'), 'Either way each character signs in once now; after switching, plugins that only read or act on your click never ask again.');
  // The headline, the stack and the names line are the same characters: the ones this plugin's grant queued that still need it.
  const names = (view?.characters ?? []).filter(c => c.needsReauth && f.ids.includes(c.id)).map(c => c.name);
  text($(dlg, 'h2'), `${f.plugin} needs more access for ${names.length > 0 ? names.length : f.added} characters.`);
  const stack = $(dlg, '.stack');
  stack.replaceChildren(...names.slice(0, 6).map(n => {
    const a = document.createElement('span');
    a.className = 'av mini on';
    a.textContent = initialsOf(n)[0];
    return a;
  }));
  const more = names.length - NAMES_SHOWN;
  text($(dlg, '.hr .sub'), names.length === 0 ? `${f.added} characters` : `${names.slice(0, NAMES_SHOWN).join(', ')}${more > 0 ? ` and ${more} more` : ''}`);
  const go = (): void => void startRound({ kind: 'reauth' });
  footer(dlg, [{ label: 'Later', run: cancel }], [
    { label: f.switchTo === 'everything' ? `Switch to everything, in-game actions too (${f.switchCount})` : `Switch to all read-only access (${f.switchCount})`, run: () => void call('vault.setBundle', { bundle: f.switchTo }).then(go, () => { st.notice = 'The setting could not be saved.'; render(); }) },
    { label: `Re-authorise ${f.pending}`, primary: true, run: go },
  ]);
  return dlg;
}

// ---- the dialog's life --------------------------------------------------------------------------------------------------------

function render(): void {
  const st = S;
  if (!st) return;
  clearInterval(timer);
  st.tm = null;
  st.ring = null;
  let dlg: HTMLElement;
  switch (st.screen) {
    case 'first': dlg = firstScreen(st); break;
    case 'signin': dlg = signInScreen(st); break;
    case 'starting': dlg = startingScreen(st); break;
    case 'waiting': dlg = st.round ? waitingScreen(st) : startingScreen(st); break;
    case 'result': dlg = resultScreen(st); break;
    case 'error': dlg = errorScreen(st); break;
    case 'timeout': dlg = stoppedScreen(st, false); break;
    case 'wrong': dlg = stoppedScreen(st, true); break;
    case 'fatigue': dlg = fatigueScreen(st); break;
  }
  if (st.asker && st.mode === 'reauth' && st.screen !== 'waiting') bodyOf(dlg).append(askedByNote(st.asker));
  if (st.notice && st.screen !== 'waiting') bodyOf(dlg).append(note('info', st.notice));
  st.scrim.replaceChildren(dlg);
  const tm = st.tm as HTMLElement | null; // set by the screen builder above
  if (tm) {
    if (st.screen === 'timeout') { text(tm, '00:00'); tm.style.color = 'var(--c-warn-text)'; } else { tick(); timer = window.setInterval(tick, 250); }
  }
  trap(dlg);
  (dlg.querySelector<HTMLElement>('.dlg-f .btn.g[tabindex="0"]') ?? dlg.querySelector<HTMLElement>('.dlg-f [tabindex="0"]') ?? dlg).focus();
}

/**
 * The host-modal shell, shared with the first-run wizard: the layer is raised (a plugin view in the slot is snapshotted), the page below is
 * inert, a scrim is up and the host hides the plugin overlays. null: a permission prompt kept it away for too long.
 */
export async function openModal(): Promise<HTMLElement | null> {
  closeAllPopups(); // a menu, the palette or a hover card never stays open beside a dialog
  for (let i = 0; i < 25; i++) { // a permission prompt on screen holds the dialog back until it is answered
    try {
      const made: { scrim: HTMLElement | null } = { scrim: null };
      await withLayer(() => {
        const scrim = $(tpl('scrim-below'), '.scrim');
        win.append(scrim);
        holdInert(win, true);
        made.scrim = scrim;
      });
      void call('wizard.state', { open: true }).catch(() => {});
      return made.scrim;
    } catch { await new Promise<void>(r => { wakeTimer = window.setTimeout(r, 400); }); }
  }
  return null;
}

/** Takes the shell down (the other half of `openModal`). */
export function closeModal(scrim: HTMLElement): void {
  leaveScrim(scrim);
  holdInert(win, false);
  releaseLayer();
  void call('wizard.state', { open: false }).catch(() => {});
}

/** Resolves once no add wizard dialog is open or opening (the first-run wizard never opens beside one). */
export async function whenIdle(): Promise<void> {
  while (S !== null || opening) await new Promise<void>(r => setTimeout(r, 200));
}

/** While the first-run wizard's steps 1 to 4 are up, no round dialog opens beside them. */
export function setExternalModal(on: boolean): void { external = on; }

async function mount(mode: WizardMode): Promise<State | null> {
  if (S) return S;
  if (opening || external) return null;
  opening = true;
  held = [];
  try {
    const scrim = await openModal();
    if (!scrim) return null;
    S = newState(mode, scrim);
    return S;
  } finally { opening = false; }
}

function newState(mode: WizardMode, scrim: HTMLElement): State {
  return {
    mode, screen: 'signin', scrim, round: null, last: null, rows: [], notice: null, err: null, expect: null, asker: null, ask: null, scopes: null,
    suggest: null, skipping: false, fatigue: null, tm: null, ring: null, total: ROUND_MS_FALLBACK, first: null,
  };
}

/** The first-run wizard's step 5 on the scrim it already holds: the add wizard from its sign-in screen (C:21), then its waiting and result screens. */
export function enterFirstRun(scrim: HTMLElement, hooks: FirstRun): void {
  clearInterval(timer);
  const st = newState('add', scrim);
  st.first = hooks;
  st.screen = 'first';
  S = st;
  render();
  void Promise.all([call('round.scopes', {}), call('characters.view', {}).catch(() => null)]).then(([l, v]) => { if (S === st) { if (v) view = v; st.scopes = l; if (st.screen === 'first') render(); } }).catch(() => {});
}

function close(): void {
  const st = S;
  if (!st) return;
  clearInterval(timer);
  S = null;
  if (st.first) { st.first.end(); return; } // the first-run wizard closes its own dialog
  closeModal(st.scrim);
}

/** Cancel never asks: the open round is skipped, a start still under way is ended, the rest of a queue stays queued. */
function cancel(): void {
  const st = S;
  if (st && (st.round || st.screen === 'starting' || st.screen === 'waiting')) void call('round.cancel', {}).catch(() => {});
  close();
}

function skip(roundId: string): void {
  const st = S;
  if (!st || st.skipping) return;
  st.skipping = true;
  render();
  void call('round.skip', { roundId }).catch(() => { if (S === st) { st.skipping = false; render(); } });
}

/** Try again / Sign in again: a chain keeps its run (the host reopens the stopped item), it does not start a new one. */
const retryOf = (how: Start): Start => (how.kind === 'reauth' && how.characterId === undefined ? { ...how, resume: true } : how);

async function startRound(how: Start): Promise<void> {
  const st = S;
  if (!st) return;
  st.last = how;
  st.screen = 'starting';
  st.round = null;
  st.notice = null;
  st.err = null;
  st.skipping = false;
  st.mode = how.kind;
  render();
  try {
    const r = how.kind === 'add' ? await call('round.start', { kind: 'add' })
      : await call('round.reauth', how.characterId === undefined ? (how.resume ? { resume: true } : {})
        : { characterId: how.characterId, ...(how.byPlugin ? { byPlugin: true, ...(how.ask !== undefined ? { ask: how.ask } : {}) } : {}), ...(how.turnOn !== undefined ? { turnOn: how.turnOn.pluginId, group: how.turnOn.group } : {}) });
    if (S !== st) return;
    if (r === null) {
      // Nothing opened: a failure arrives as an outcome right behind this answer (the cached pending count may still lack the running item, so it
      // decides nothing). No outcome and no round: a re-authorisation had nothing pending, an add start is reported as an error.
      window.setTimeout(() => {
        if (S !== st || st.screen !== 'starting' || st.round) return;
        if (how.kind === 'reauth') { close(); return; }
        st.err = { code: 'internal', detail: 'The sign-in could not be started.' }; st.screen = 'error'; render();
      }, 600);
    }
  } catch (e) {
    if (S !== st) return;
    const code = (e as { code?: unknown } | null)?.code;
    if (code === 'busy') { // a round is open already (another page started it): show it, with the line
      st.notice = 'A sign-in is already open.';
      const cur = await call('round.current', {}).catch(() => null);
      if (S !== st) return;
      if (cur) { st.round = cur; st.mode = cur.kind; st.screen = 'waiting'; } else if (st.mode === 'add') st.screen = st.first ? 'first' : 'signin'; else { cancel(); return; }
    } else {
      st.err = { code: typeof code === 'string' ? code : 'internal', detail: 'The sign-in could not be started.' };
      st.screen = 'error';
    }
    render();
  }
}

// ---- the host's word ----------------------------------------------------------------------------------------------------------

function rowOf(st: State, o: RoundOutcome): ResultRow | null {
  const reauth = st.mode === 'reauth';
  const who = reauth ? (st.expect ?? 'Character') : (o.name ?? null);
  switch (o.result) {
    case 'added': return { name: who ?? o.name ?? null, sub: reauth ? 'Location, ship and wallet shared again' : 'Added to EVE-Cyno', label: reauth ? 'Re-authorised' : 'Added', tone: 'ok', kind: 'done' };
    case 'already': return { name: who ?? o.name ?? null, sub: reauth ? 'Signed in again' : 'No change', label: reauth ? 'Re-authorised' : 'Already added', tone: reauth ? 'ok' : '', kind: reauth ? 'done' : 'already' };
    case 'skipped': return { name: reauth ? who : null, sub: reauth ? 'Skipped' : 'Skipped, you can add later', label: 'Skipped', tone: 'warn', kind: 'skipped' };
    case 'denied': return { name: reauth ? who : null, sub: 'You declined access on the EVE login page', label: 'Skipped', tone: 'warn', kind: 'skipped' };
    case 'timeout': return reauth ? null : { name: null, sub: 'Timed out, you can add later', label: 'Skipped', tone: 'warn', kind: 'skipped' };
    default: return null; // wrong_character and errors have their own screens
  }
}

function onRoundState(ev: { round: RoundView | null; outcome?: RoundOutcome }): void {
  const st = S;
  if (!st) {
    if (opening) held.push(ev);
    else if (ev.round) void openForRound(ev.round);
    return;
  }
  const o = ev.outcome;
  if (o) {
    const row = rowOf(st, o);
    if (row) st.rows.push(row);
  }
  if (ev.round) {
    st.round = ev.round;
    st.mode = ev.round.kind;
    st.expect = ev.round.expect ?? st.expect;
    st.skipping = false;
    st.screen = 'waiting';
    st.notice = null;
    render();
    return;
  }
  st.round = null;
  st.skipping = false;
  if (!o) return;
  switch (o.result) {
    case 'timeout': st.screen = st.mode === 'reauth' ? 'timeout' : 'result'; break;
    case 'wrong_character': st.screen = 'wrong'; break;
    case 'error': st.err = { code: o.code ?? 'internal', detail: o.detail }; st.screen = 'error'; break;
    default: st.screen = 'result';
  }
  render();
}

/** What came while the dialog was rising is applied now, in order (a round that ended meanwhile shows its result at once). */
function replayHeld(): void {
  const evs = held;
  held = [];
  for (const e of evs) onRoundState(e);
}

async function openForRound(round: RoundView): Promise<void> {
  const st = await mount(round.kind);
  if (!st) return;
  st.mode = round.kind;
  st.round = round;
  st.expect = round.expect ?? null;
  st.screen = 'waiting';
  if (!st.last) st.last = singleTarget(st); // a round another surface started: its retries repeat that start, never the whole queue
  render();
  replayHeld();
}

/** A dialog that shows an end state (a result or a stopped screen) and has no round: a new request replaces it. */
const idleEnd = (st: State): boolean => !st.round && !st.first && (st.screen === 'result' || st.screen === 'error' || st.screen === 'timeout' || st.screen === 'wrong');

/** `by`: a plugin asked for this re-authorisation (characters.open), by its name (the host's word). */
function openWizard(mode: WizardMode, characterId?: number, by?: string, turnOn?: TurnOn, ask?: number): void {
  if (external) return; // the first-run wizard is up and has its own step for this
  void (async () => {
    const st = S;
    if (st && idleEnd(st)) { // a re-authorisation asked for while the dialog shows a result: it switches to the new request, never drops it
      try { view = await call('characters.view', {}); } catch { /* the cached view stays */ }
      if (S !== st || !idleEnd(st) || (mode === 'reauth' && characterId === undefined && pending() === 0)) return;
      Object.assign(st, { rows: [], err: null, expect: null, last: null, notice: null, skipping: false, fatigue: null, suggest: null });
      await begin(st, mode, characterId, by, turnOn, ask);
      return;
    }
    if (st) { // already open: show it again, with the line when a round is open
      if (st.round || st.screen === 'starting') st.notice = 'A sign-in is already open.';
      else if (mode === 'reauth') st.notice = 'Finish or cancel this dialog first, then ask again.'; // never dropped without a word (an add dialog on its first screens)
      render();
      return;
    }
    try { view = await call('characters.view', {}); } catch { /* the cached view stays */ }
    const cur = await call('round.current', {}).catch(() => null);
    if (cur) { await openForRound(cur); if (S) { S.notice = 'A sign-in is already open.'; render(); } return; }
    if (mode === 'reauth' && characterId === undefined && pending() === 0) return;
    const made = await mount(mode);
    if (!made) return;
    await begin(made, mode, characterId, by, turnOn, ask);
  })();
}

/** The first screen of a request on a dialog that is up. */
async function begin(made: State, mode: WizardMode, characterId?: number, by?: string, turnOn?: TurnOn, ask?: number): Promise<void> {
  made.asker = mode === 'reauth' && characterId !== undefined && by !== undefined ? by : null;
  made.ask = made.asker !== null && ask !== undefined ? ask : null;
  if (mode === 'add') {
    made.mode = 'add';
    made.screen = 'signin';
    render();
    replayHeld();
    void call('round.scopes', {}).then(l => { if (S === made) { made.scopes = l; if (made.screen === 'signin') render(); } }).catch(() => {});
    void call('characters.suggestions', {}).then(names => {
      if (S !== made) return;
      made.suggest = names;
      if (made.screen === 'signin' && names.length > 0 && !made.scrim.querySelector('[data-suggest]')) bodyOf(made.scrim).append(suggestLine(names));
    }).catch(() => {});
    return;
  }
  if (characterId !== undefined) {
    made.mode = 'reauth'; held = [];
    await startRound({ kind: 'reauth', characterId, ...(made.asker !== null ? { byPlugin: true as const, ...(made.ask !== null ? { ask: made.ask } : {}) } : turnOn !== undefined ? { turnOn } : {}) });
    return;
  }
  const cause = view?.vault.queue.cause;
  if (cause && cause.added >= 3 && (view?.vault.bundle === 'standard' || (view?.vault.bundle === 'allRead' && cause.switchTo === 'everything'))) {
    made.fatigue = { plugin: cause.plugin, added: cause.added, pending: pending(), ids: cause.characterIds, switchCount: cause.switchCount, switchTo: cause.switchTo };
    made.screen = 'fatigue';
    made.mode = 'reauth';
    render();
    replayHeld();
    return;
  }
  made.mode = 'reauth';
  held = [];
  await startRound({ kind: 'reauth' });
}

/** Starts the dialog's listeners. The events are subscribed before anything is awaited. */
export function initWizard(root: HTMLElement): Wizard {
  win = root;
  on('round.state', onRoundState);
  on('characters.changed', v => { view = v; });
  reauthHook.run = id => openWizard('reauth', id);
  reauthHook.turnOn = (id, pluginId, group) => openWizard('reauth', id, undefined, { pluginId, group });
  on('wizard.open', d => openWizard(d.mode === 'reauth' ? 'reauth' : 'add', typeof d.characterId === 'number' ? d.characterId : undefined, typeof d.by === 'string' ? d.by : undefined, undefined, typeof d.ask === 'number' ? d.ask : undefined));
  void call('wizard.pending', {}).then(w => { if (w) openWizard(w.mode, w.characterId, w.by, undefined, w.ask); }).catch(() => {}); // a request made while this page was loading
  void call('wizard.state', { open: false }).catch(() => {}); // a page that has just loaded has no dialog: the overlays come back
  void call('characters.view', {}).then(v => { view = view ?? v; }).catch(() => {});
  void call('round.current', {}).then(r => { if (r && !S) void openForRound(r); }).catch(() => {}); // a reloaded page shows the round that is still open
  return { open: openWizard };
}

window.addEventListener('pagehide', () => { clearInterval(timer); clearTimeout(wakeTimer); });
