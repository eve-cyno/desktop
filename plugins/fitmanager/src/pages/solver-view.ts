// The Fix, Downgrade and Convert dialogs (board-solver, board-solver-warnings).
// The dialog is the request: it opens prefilled with the fallback every time and remembers nothing; Find sends the policy of the form. The result names
// its baseline, lists the warnings (one line per Officer module, one capacitor line with its train lines) and opens as a Local draft. Skills, results and names live in page
// memory and go nowhere else. Text from the engine and names are untrusted: they are written with textContent (setUntrusted) only, never as markup.
import type { EngineClient, EngineFit, Evaluation, SkillInput, SolveParams } from '../engine/types.js';
import { formatNumber } from '../logic/format.js';
import {
  baselineWord, initialForm, nofitHint, policyOf, resultModel, titleId, toleranceOf, typeIdsOf,
  type Form, type Kind, type ResultModel, type WarnLine,
} from '../logic/solver.js';
import type { FitSolveResult } from '../engine/types.js';
import { t } from '../logic/strings.js';
import { button, openDialog, type Dialog } from './dialog.js';
import { el, replace, setAttrs, type Kid } from './dom.js';
import { cleanLine, setUntrusted } from './sanitize.js';

export const CLASSES: readonly string[] = [
  'fm-small', 'fm-shipn', 'fm-field', 'fm-lvl', 'fm-opts', 'fm-opt', 'fm-tbl', 'fm-hint', 'fm-prog', 'fm-spin', 'fm-msg', 'fm-diff', 'fm-meta', 'fm-lines', 'fm-warns', 'n',
  'fm-btn', 'is-pri', 'is-sm',
];
export const ATTRS: Readonly<Record<string, readonly string[]>> = {
  'role': ['dialog', 'alertdialog', 'status'], 'type': ['radio', 'checkbox', 'button'], 'data-op': ['in', 'out'], 'data-tone': ['warn'], 'dir': ['auto'],
  'name': [], 'checked': [], 'value': [], 'aria-label': [], 'aria-hidden': [], 'disabled': [],
};

/** The pilot the numbers are for: the character shown through Fly as, else the Skills choice (13.1). Its skills are the caller's page memory. */
export interface SolverPilot { id: number; name: string; /** The label "{name} · as of {time}". */ label: string; input: SkillInput }
export interface SolverHooks {
  engine: Pick<EngineClient, 'solve' | 'evaluate' | 'itemInfo'>;
  /** The fit open in the editor, or null. */
  fit(): { fit: EngineFit; name: string; hullName: string } | null;
  /** The shown character, or null (then the dialogs do not open). */
  pilot(): SolverPilot | null;
  /** "Open draft": the result becomes a new Local draft and opens. True when it did. */
  openDraft(fit: EngineFit): Promise<boolean>;
  /** "Compare": the result becomes a new Local draft and the compare view opens with the original and the draft. True when it did. Absent: no such button. */
  compare?(fit: EngineFit): Promise<boolean>;
  /** The `[typeId, isk]` pairs of the open fit for ties (privacy: the open fit's items only); empty when prices are off. Absent: none are sent. */
  prices?: { pairs(fit: EngineFit): Promise<Array<[number, number]>> };
  clock?: { setTimeout(fn: () => void, ms: number): number; clearTimeout(h: number | undefined): void };
}
/** How long Find waits for the prices of the open fit (an uncached appraise goes through the data API and its pace); later, the solve starts without them. */
export const PRICES_WAIT_MS = 1500;
export interface SolveOpen {
  /** Convert only: the hull the fit moves to (its name stands in the ship slot of the first line). */
  hull?: { typeId: number; name: string };
}
export interface SolverView {
  /** Opens the dialog of `kind` for the open fit and the shown character. Ignored without both, and for Convert without a target hull. */
  open(kind: Kind, o?: SolveOpen): void;
  close(): void;
  destroy(): void;
}

const ALL_V: SkillInput = { kind: 'allV' };

/** The warning list: marks and sentences, the sentences as text only. Drawn by the caller only when `lines` is not empty. */
export function warningList(doc: Document, lines: readonly WarnLine[]): HTMLElement {
  const items = lines.map((l) => {
    const span = el(doc, 'span');
    setUntrusted(span, l.text);
    return el(doc, 'li', {}, el(doc, 'i', { attrs: { 'aria-hidden': true }, text: l.mark }), span);
  });
  return el(doc, 'ul', { cls: ['fm-lines', 'fm-warns'] }, ...items);
}

export function mount(doc: Document, host: HTMLElement, hooks: SolverHooks): SolverView {
  let dlg: Dialog | null = null;
  let session = 0;                 // a new open or a close makes older answers stale

  const untrusted = (tag: 'p' | 'span' | 'h4', text: string, cls?: string | string[]): HTMLElement => {
    const e = el(doc, tag, cls === undefined ? {} : { cls });
    setUntrusted(e, text);
    return e;
  };
  const rowOf = (label: string, hint: string | null, n: { dps: number; ehp: number } | null): HTMLElement => {
    const first = el(doc, 'td');
    setUntrusted(first, label);
    if (hint !== null) first.appendChild(el(doc, 'span', { cls: 'fm-hint', text: ` ${hint}` }));
    return el(doc, 'tr', {}, first,
      el(doc, 'td', { cls: 'n', text: n === null ? '–' : formatNumber(Math.round(n.dps)) }), el(doc, 'td', { cls: 'n', text: n === null ? '–' : formatNumber(Math.round(n.ehp)) }));
  };
  const baselineTable = (name: string, flown: { dps: number; ehp: number } | null, designed: { dps: number; ehp: number } | null, hint: string | null): HTMLElement =>
    el(doc, 'table', { cls: 'fm-tbl' },
      el(doc, 'thead', {}, el(doc, 'tr', {}, el(doc, 'th', { text: t('fm.sv.1.col.baseline') }), el(doc, 'th', { cls: 'n', text: t('fm.sv.1.col.dps') }), el(doc, 'th', { cls: 'n', text: t('fm.sv.1.col.ehp') }))),
      el(doc, 'tbody', {}, rowOf(t('fm.sv.1.flown', { name }), hint, flown), rowOf(t('fm.sv.1.designed'), null, designed)));

  function open(kind: Kind, o: SolveOpen = {}): void {
    const cur0 = hooks.fit(); const pilot0 = hooks.pilot();
    if (cur0 === null || pilot0 === null || (kind === 'convert' && o.hull === undefined)) return;
    const cur = cur0; const pilot = pilot0;
    close();
    const mine = ++session;
    const live = (): boolean => session === mine && dlg !== null;
    const fit = structuredClone(cur.fit);                    // the fit as it was when the dialog opened: the request is about this one
    const skills = pilot.input;
    const title = cleanLine(t(titleId(kind), { name: pilot.name }));
    const form: Form = initialForm(kind);                    // the fallback, every time; nothing is read from anywhere
    let flown: Evaluation | null = null; let designed: Evaluation | null = null;
    let tableHost: HTMLElement | null = null;
    let modelOf: ResultModel | null = null;
    let role: 'dialog' | 'alertdialog' = 'dialog';
    let failed: string | null = null;                        // the code of a solve that could not run: the request form shows it where a result would be

    const makeDialog = (r: 'dialog' | 'alertdialog'): Dialog => {
      dlg?.close();
      role = r;
      const d = openDialog(doc, host, { title, label: title, role: r, top: true, onClose: () => { if (session === mine) close(); } });
      dlg = d;
      return d;
    };
    makeDialog('dialog');

    const numbersOf = (ev: Evaluation | null): { dps: number; ehp: number } | null => (ev === null ? null : { dps: ev.stats.dps.total, ehp: ev.stats.tank.ehp });
    const formTable = (): HTMLElement => baselineTable(pilot.name, numbersOf(flown), numbersOf(designed), flown === null ? null : nofitHint(flown));
    // The two baselines of the request form: the open fit under the character's skills and under all V. A failed call leaves the cell as a dash.
    void Promise.all([
      hooks.engine.evaluate(fit, skills, undefined, 'now').catch(() => null),
      hooks.engine.evaluate(fit, ALL_V, undefined, 'now').catch(() => null),
    ]).then(([f, d]) => {
      if (!live()) return;
      flown = f; designed = d;
      if (tableHost !== null && modelOf === null) { replace(tableHost, [formTable()]); }
    });

    // ------------------------------------------------------------ the request form
    function showForm(): void {
      const d = role === 'dialog' ? dlg! : makeDialog('dialog');
      modelOf = null;
      const radio = (value: 'flown' | 'designed', text: string): HTMLElement => {
        const input = el(doc, 'input', { attrs: { type: 'radio', name: 'sv-baseline', value, checked: form.baseline === value ? true : undefined } });
        input.addEventListener('click', () => { form.baseline = value; if (convertHint) setUntrusted(convertHint, t('fm.sv.1.convert.hint', { baseline: baselineWord(form.baseline) })); });
        return el(doc, 'label', { cls: 'fm-opt' }, input, untrusted('span', text));
      };
      const check = (text: string, on: boolean, set: (v: boolean) => void): HTMLElement => {
        const input = el(doc, 'input', { attrs: { type: 'checkbox', checked: on ? true : undefined } });
        let state = on;
        input.addEventListener('click', () => { state = !state; set(state); });
        return el(doc, 'label', { cls: 'fm-opt' }, input, el(doc, 'span', { text }));
      };
      let convertHint: HTMLElement | null = null;
      let find: HTMLButtonElement | null = null;
      const kids: Kid[] = [];
      if (failed !== null) kids.push(el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': 'warn', role: 'status' } }, untrusted('p', t('fm.sv.err', { code: failed }))));
      const small = el(doc, 'p', { cls: 'fm-small' });
      const ship = el(doc, 'span', { cls: 'fm-shipn' });
      setUntrusted(ship, kind === 'convert' ? o.hull!.name : cur.hullName);
      small.append(ship, doc.createTextNode(' '));
      const rest = el(doc, 'span');
      setUntrusted(rest, t('fm.sv.1.from', { fit: cur.name, label: pilot.label }));
      small.append(rest);
      kids.push(small);
      if (kind === 'refit') {
        const tol = el(doc, 'input', { cls: 'fm-lvl', attrs: { value: String(form.tolerance), 'aria-label': t('fm.sv.1.tol'), maxlength: 3 } });
        tol.addEventListener('input', () => {
          const n = toleranceOf(tol.value);
          if (n !== null) form.tolerance = n;
          if (find !== null) setAttrs(find, { disabled: n === null ? true : undefined });
        });
        kids.push(el(doc, 'div', { cls: 'fm-field' }, el(doc, 'span', {}, `${t('fm.sv.1.keep.pre')} `, tol, ` ${t('fm.sv.1.keep.post')}`)));
      }
      kids.push(el(doc, 'fieldset', { cls: 'fm-opts' }, el(doc, 'legend', { text: t(kind === 'convert' ? 'fm.sv.1.report' : 'fm.sv.1.baseline') }),
        radio('flown', t('fm.sv.1.flown', { name: pilot.name })), radio('designed', t('fm.sv.1.designed'))));
      tableHost = el(doc, 'div', {}, formTable());
      kids.push(tableHost);
      if (kind === 'convert') {
        convertHint = untrusted('p', t('fm.sv.1.convert.hint', { baseline: baselineWord(form.baseline) }), 'fm-hint');
        kids.push(convertHint);
      }
      // "Allow T2 to T1 swaps" only where it still means something: Convert. Fix and Downgrade send allowT2toT1: true and show no such box.
      const opts: Kid[] = [el(doc, 'legend', { text: t('fm.sv.1.options') })];
      // The hint's text starts "Off:": it describes the unchecked state, so it shows only while the box is unchecked (126); no text exists for the checked state.
      let t2Hint: HTMLElement | null = null;
      if (kind === 'convert') opts.push(check(t('fm.sv.1.opt.t2'), form.allowT2toT1, (v) => { form.allowT2toT1 = v; if (t2Hint) t2Hint.hidden = v; }));
      opts.push(check(t('fm.sv.1.opt.rigs'), form.allowRigChanges, (v) => { form.allowRigChanges = v; }));
      kids.push(el(doc, 'fieldset', { cls: 'fm-opts' }, ...opts));
      if (kind === 'convert') { t2Hint = el(doc, 'p', { cls: 'fm-hint', text: t('fm.sv.1.opt.t2.hint') }); t2Hint.hidden = form.allowT2toT1; kids.push(t2Hint); }
      replace(d.body, kids);
      find = button(doc, t('fm.sv.1.act.find'), { pri: true, on: () => { void run(); } });
      replace(d.foot, [button(doc, t('fm.sv.1.act.cancel'), { on: close }), find]);
      d.settle();
    }

    // ------------------------------------------------------------ computing and the call
    async function run(): Promise<void> {
      const d = role === 'dialog' ? dlg! : makeDialog('dialog');
      failed = null;
      replace(d.body, [el(doc, 'div', { cls: 'fm-prog', attrs: { role: 'status' } },
        el(doc, 'span', {}, el(doc, 'span', { cls: 'fm-spin', attrs: { 'aria-hidden': true } }), ` ${t('fm.sv.2')}`))]);
      replace(d.foot, [button(doc, t('fm.sv.1.act.cancel'), { on: close })]);
      d.settle();
      let pairs: Array<[number, number]> = [];
      if (hooks.prices !== undefined) {
        const timers = hooks.clock ?? { setTimeout: (fn: () => void, ms: number) => globalThis.setTimeout(fn, ms) as unknown as number, clearTimeout: (h: number | undefined) => { if (h !== undefined) globalThis.clearTimeout(h); } };
        let timer: number | undefined;
        const late = new Promise<null>((res) => { timer = timers.setTimeout(() => res(null), PRICES_WAIT_MS); });
        try { pairs = (await Promise.race([hooks.prices.pairs(fit).catch(() => null), late])) ?? []; } finally { timers.clearTimeout(timer); }   // no prices (off, failed or late): the solve still runs
      }
      if (!live()) return;
      const params: SolveParams = { kind, fit: structuredClone(fit), skills, policy: policyOf(kind, form), ...(kind === 'convert' ? { target: { hullTypeId: o.hull!.typeId } } : {}), ...(pairs.length > 0 ? { options: { prices: pairs } } : {}) };
      let result: FitSolveResult;
      try { result = await hooks.engine.solve(params, 'now'); } catch (e) {   // back to the request, with the engine's error code where the result would be
        if (live()) { const c = (e as { code?: unknown } | null)?.code; failed = typeof c === 'string' && c.trim() !== '' ? c : 'unavailable'; showForm(); }
        return;
      }
      if (!live()) return;
      let names = new Map<number, { name: string }>();
      try { names = await hooks.engine.itemInfo(typeIdsOf(result)); } catch { /* names fall back to the type id; a train line without a name is dropped */ }
      if (!live()) return;
      showResult(result, resultModel({ kind, name: pilot.name, hullName: kind === 'convert' ? o.hull!.name : cur.hullName, result, nameOf: (id) => names.get(id)?.name }));
    }

    // ------------------------------------------------------------ the result
    function showResult(result: FitSolveResult, m: ResultModel): void {
      const d = m.variant === 'none' ? makeDialog('alertdialog') : role === 'dialog' ? dlg! : makeDialog('dialog');
      modelOf = m;
      const kids: Kid[] = [];
      if (m.variant === 'found') {
        if (m.summary !== null) { const p = untrusted('p', m.summary); setAttrs(p, { role: 'status' }); kids.push(p); }
      } else {
        kids.push(el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': 'warn', role: 'status' } }, ...m.messages.map((x) => untrusted('p', x))));
        if (m.time !== null) kids.push(el(doc, 'p', { cls: 'fm-hint', text: m.time }));
      }
      if (m.warnings.length > 0) kids.push(warningList(doc, m.warnings));
      if (m.changes.length > 0) {
        kids.push(el(doc, 'ul', { cls: 'fm-diff', attrs: { 'aria-label': t('fm.sv.changes') } }, ...m.changes.map((c) =>
          el(doc, 'li', { attrs: { 'data-op': c.op } }, untrusted('span', c.name), el(doc, 'span', { cls: 'fm-meta', text: c.slot })))));
      }
      if (m.variant === 'found') kids.push(baselineTable(pilot.name, numbers(result.baseline.flown), numbers(result.baseline.designed), flown === null ? null : nofitHint(flown)));
      if (m.sv14 !== null) kids.push(untrusted('p', m.sv14, 'fm-small'));
      replace(d.body, kids);
      const acts: HTMLElement[] = [button(doc, t('fm.sv.act.close'), { on: close })];
      let making = false;                                   // one press makes one draft; a second press before the first settles would make another
      const openIt = (fitOut: EngineFit | null, text: string, pri: boolean): void => {
        if (fitOut === null) return;
        acts.push(button(doc, text, { pri, on: () => {
          if (making) return;
          making = true;
          void hooks.openDraft(structuredClone(fitOut)).then((ok) => { if (ok && session === mine) close(); }).catch(() => undefined).finally(() => { making = false; });
        } }));
      };
      const compareIt = (fitOut: EngineFit | null): void => {
        if (fitOut === null || hooks.compare === undefined) return;
        const compare = hooks.compare;
        acts.push(button(doc, t('fm.sv.act.compare'), { on: () => {
          if (making) return;
          making = true;
          void compare(structuredClone(fitOut)).then((ok) => { if (ok && session === mine) close(); }).catch(() => undefined).finally(() => { making = false; });
        } }));
      };
      if (m.variant === 'none') {
        openIt(m.closest, t('fm.sv.act.closest'), false);
        if (kind === 'refit') acts.push(button(doc, t('fm.sv.act.lower'), { pri: true, on: () => { showForm(); } }));
      } else if (kind !== 'convert' && result.changes.length === 0) {
        // The engine found the fit as it is (0 changes): a draft or a compare of an identical fit is nothing to offer. Convert is different: the fit is new on another hull.
      } else { compareIt(m.fit); openIt(m.fit, t('fm.sv.act.open'), true); }
      replace(d.foot, acts);
      d.settle();
    }
    const numbers = (n: { dps: number; ehp: number }): { dps: number; ehp: number } => n;

    showForm();
  }

  function close(): void {
    session++;
    dlg?.close();
    dlg = null;
  }

  return { open, close, destroy: close };
}
