// The batch Convert dialog: the setup (target hulls by class or picked, the report baseline, the two
// options, the estimate), the running view with its counts by outcome, Cancel, and the end: the report table with the warning rows, cancelled, the engine stopped (with
// Resume), over the limit and results expired (Run them again). The job runs in the engine; the runner (logic/batchrun.ts) turns result pages into drafts as they are
// read. Skills and every per-pair figure live in page memory and go nowhere else. Names and engine words are untrusted: they are written with textContent (setUntrusted) only.
import type { EngineClient, FitJobStatus } from '../engine/types.js';
import {
  byClass, pickableHulls, counted, flyableHulls, loadHulls, progressPct, progressText, setupModel, warningFlags,
  type BatchForm, type BatchFit, type BatchSource, type HullRef,
} from '../logic/batch.js';
import { openRuns, type ActiveRun, type PairSummary, type Runner, type Standing } from '../logic/batchrun.js';
import { plural } from '../logic/format.js';
import type { Folder, Run } from '../logic/model.js';
import { initialForm, baselineWord, warningLines } from '../logic/solver.js';
import { t } from '../logic/strings.js';
import { button, openDialog, type Dialog } from './dialog.js';
import { el, replace, setAttrs, setStyle, type Kid } from './dom.js';
import { cleanLine, setUntrusted } from './sanitize.js';
import { warningList, type SolverPilot } from './solver-view.js';

export const CLASSES: readonly string[] = [
  'fm-small', 'fm-field', 'fm-filter', 'fm-fchip', 'fm-opts', 'fm-opt', 'fm-hint', 'fm-prog', 'fm-meter', 'fm-msg', 'fm-btn', 'is-pri', 'is-sm', 'fm-toast', 'fm-tbl', 'fm-sort', 'fm-bdg',
  'is-warns', 'fm-lines', 'fm-warns', 'n',
];
export const ATTRS: Readonly<Record<string, readonly string[]>> = {
  'role': ['dialog', 'alertdialog', 'status', 'alert'], 'type': ['radio', 'checkbox', 'button'], 'data-tone': ['ok', 'warn', 'bad', 'own'], 'aria-pressed': [], 'aria-hidden': [],
  'aria-sort': ['ascending', 'descending'], 'dir': ['auto'], 'colspan': [], 'name': [], 'checked': [], 'value': [], 'disabled': [],
};

/** How often a running job is asked for its counts. */
export const POLL_MS = 1000;

export interface BatchHooks {
  engine: Pick<EngineClient, 'info' | 'searchItems' | 'canUse'>;
  runner: Runner;
  /** The shown character, or null (then the dialog does not open). */
  pilot(): SolverPilot | null;
  clock?: { setTimeout(fn: () => void, ms: number): number; clearTimeout(h: number | undefined): void };
  /** "Open results": the tree shows the results folder. */
  openFolder?(folderId: string): void;
  /** A page that comes back finds the runs of an earlier page here. */
  recoverable?: {
    runs(): Promise<Run[]>;
    /** The library side of a run: its folder, its fits as they are now, the hulls it targeted. Null when the folder is gone. */
    attach(run: Run): Promise<{ folder: Folder; fits: BatchFit[]; hulls: HullRef[] } | null>;
  };
}
export interface BatchOpen {
  /** Picked hulls: the targets are exactly these (no class chips, no canUse filter). */
  hulls?: readonly HullRef[];
}
export interface BatchView {
  open(source: BatchSource, o?: BatchOpen): void;
  /** A page that comes back: shows the engine-stopped or expired view (or the report or cancelled view) for the first run of the shown character that still has pairs to read. Resolves true when it showed one. */
  recover(): Promise<boolean>;
  close(): void;
  destroy(): void;
}

type SortCol = 'changes' | 'dps' | 'ehp';
interface Sort { col: SortCol; desc: boolean }

/** No figure sorts last, whichever way the column goes. */
export function sortRows(rows: readonly PairSummary[], s: Sort): PairSummary[] {
  const v = (r: PairSummary): number | null => (s.col === 'changes' ? r.changes : s.col === 'dps' ? r.dpsPct : r.ehpPct);
  return [...rows].sort((a, b) => {
    const x = v(a); const y = v(b);
    if (x === null && y === null) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return s.desc ? y - x : x - y;
  });
}

export function mount(doc: Document, host: HTMLElement, hooks: BatchHooks): BatchView {
  const timers = hooks.clock ?? { setTimeout: (fn: () => void, ms: number) => globalThis.setTimeout(fn, ms) as unknown as number, clearTimeout: (h: number | undefined) => { if (h !== undefined) globalThis.clearTimeout(h); } };
  let dlg: Dialog | null = null;
  let session = 0;                                  // a new open or a close makes older answers stale
  let pollTimer: number | undefined;
  let onEnd: (() => void) | null = null;           // what closing the dialog does once it shows the end of a run: the run is closed, so a page that comes back does not offer it again

  const untrusted = (tag: 'p' | 'span', text: string, cls?: string): HTMLElement => {
    const e = el(doc, tag, cls === undefined ? {} : { cls });
    setUntrusted(e, text);
    return e;
  };
  const codeOf = (e: unknown): string => { const c = (e as { code?: unknown } | null)?.code; return typeof c === 'string' && c.trim() !== '' ? c : 'unavailable'; };

  /** One dialog for the pilot; `source` is null for a run of an earlier page. */
  function launch(pilot: SolverPilot, source: BatchSource | null, o: BatchOpen) {
    close();
    const mine = ++session;
    const live = (): boolean => session === mine && dlg !== null;
    const title = cleanLine(t('fm.sv.title.convert', { name: pilot.name }));
    const d: Dialog = openDialog(doc, host, { title, label: title, top: true, onClose: () => { if (session !== mine) return; if (running && active !== null) void cancelAndClose(active); else close(); } });
    dlg = d;
    const form: BatchForm = (({ baseline, allowT2toT1, allowRigChanges }) => ({ baseline, allowT2toT1, allowRigChanges }))(initialForm('convert'));
    let info: Awaited<ReturnType<EngineClient['info']>> | null = null;
    let flyable: HullRef[] = o.hulls !== undefined ? [...o.hulls] : [];
    let classes = new Set<string>();                // chosen class names (or, for picked hulls, chosen type ids as strings)
    let loaded = o.hulls !== undefined;
    let failed: string | null = null;               // the code of a start that could not happen
    let active: ActiveRun | null = null;
    let running = false;                            // the running view is on screen: its only action is Cancel, and X or Esc do the same
    let fitsAgain: BatchFit[] = source?.fits ?? [];
    const picked = o.hulls !== undefined;
    const keyOf = (h: HullRef): string => (picked ? String(h.typeId) : h.hullClass);
    const chosen = (): HullRef[] => flyable.filter((h) => classes.has(keyOf(h)));
    const usable = (): number => { const seen = new Set<string>(); for (const f of source?.fits ?? []) if (f.ref !== '' && new TextEncoder().encode(f.ref).length <= 128) seen.add(f.ref); return seen.size; };

    // ------------------------------------------------------------ setup and over the limit
    function showSetup(): void {
      if (!live() || source === null) return;
      running = false;
      const kids: Kid[] = [];
      if (failed !== null) kids.push(el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': 'warn', role: 'status' } }, untrusted('p', t('fm.sv.err', { code: failed }))));
      kids.push(untrusted('p', t('fm.sv.7.from', { label: source.label, fits: counted(usable(), 'fm.sv.7.fit') }), 'fm-small'));
      let find: HTMLButtonElement | null = null;
      const line = el(doc, 'div');
      const refresh = (): void => {
        const m = setupModel({ name: pilot.name, fits: usable(), hulls: chosen().length, info });
        const next = m.tooLong
          ? el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': 'bad', role: 'alert' } }, untrusted('p', m.text))
          : untrusted('p', m.text);
        if (!m.tooLong) setAttrs(next, { role: 'status' });
        replace(line, [next]);
        if (find !== null) setAttrs(find, { disabled: m.canStart && loaded ? undefined : true });
      };
      // Target hulls (13.3): one chip for all, one per class; picked hulls get a chip each.
      const chips = el(doc, 'div', { cls: 'fm-filter' });
      const groups = picked ? flyable.map((h) => ({ key: keyOf(h), label: h.name })) : byClass(flyable).map((c) => ({ key: c.hullClass, label: c.hullClass }));
      const drawChips = (): void => {
        const all = groups.length > 0 && groups.every((g) => classes.has(g.key));
        const chip = (label: string, on: boolean, click: () => void): HTMLElement => {
          const b = el(doc, 'button', { cls: 'fm-fchip', attrs: { type: 'button', 'aria-pressed': on } });
          setUntrusted(b, label);
          b.addEventListener('click', () => { click(); drawChips(); refresh(); });
          return b;
        };
        const kidsOf: HTMLElement[] = [];
        if (!picked) kidsOf.push(chip(t('fm.sv.7.all', { name: pilot.name }), all, () => { classes = all ? new Set() : new Set(groups.map((g) => g.key)); }));
        for (const g of groups) kidsOf.push(chip(g.label, classes.has(g.key), () => { if (classes.has(g.key)) classes.delete(g.key); else classes.add(g.key); }));
        replace(chips, kidsOf);
      };
      drawChips();
      kids.push(el(doc, 'div', { cls: 'fm-field' }, el(doc, 'span', { text: t('fm.sv.7.targets') }), chips));
      const hint = untrusted('p', t('fm.sv.1.convert.hint', { baseline: baselineWord(form.baseline) }), 'fm-hint');
      const radio = (value: 'flown' | 'designed', text: string): HTMLElement => {
        const input = el(doc, 'input', { attrs: { type: 'radio', name: 'sv7-base', value, checked: form.baseline === value ? true : undefined } });
        input.addEventListener('click', () => { form.baseline = value; setUntrusted(hint, t('fm.sv.1.convert.hint', { baseline: baselineWord(form.baseline) })); });
        return el(doc, 'label', { cls: 'fm-opt' }, input, untrusted('span', text));
      };
      kids.push(el(doc, 'fieldset', { cls: 'fm-opts' }, el(doc, 'legend', { text: t('fm.sv.1.report') }),
        radio('flown', t('fm.sv.1.flown', { name: pilot.name })), radio('designed', t('fm.sv.1.designed'))), hint);
      const check = (text: string, on: boolean, set: (v: boolean) => void): HTMLElement => {
        const input = el(doc, 'input', { attrs: { type: 'checkbox', checked: on ? true : undefined } });
        let state = on;
        input.addEventListener('click', () => { state = !state; set(state); });
        return el(doc, 'label', { cls: 'fm-opt' }, input, el(doc, 'span', { text }));
      };
      kids.push(el(doc, 'fieldset', { cls: 'fm-opts' }, el(doc, 'legend', { text: t('fm.sv.1.options') }),
        check(t('fm.sv.1.opt.t2'), form.allowT2toT1, (v) => { form.allowT2toT1 = v; }), check(t('fm.sv.1.opt.rigs'), form.allowRigChanges, (v) => { form.allowRigChanges = v; })));
      kids.push(el(doc, 'p', { cls: 'fm-hint', text: t('fm.sv.1.opt.t2.hint') }));
      kids.push(line);
      replace(d.body, kids);
      find = button(doc, t('fm.sv.7.act.start'), { pri: true, disabled: true, on: () => { void start(); } });
      replace(d.foot, [button(doc, t('fm.sv.1.act.cancel'), { on: close }), find]);
      refresh();
      d.settle();
    }

    // ------------------------------------------------------------ the call and the running view
    async function start(): Promise<void> {
      if (source === null) return;
      const targets = chosen();
      if (usable() === 0 || targets.length === 0) return;
      failed = null;
      showRunning(null);
      let run: ActiveRun;
      try { run = await hooks.runner.begin({ characterId: pilot.id, skills: pilot.input, form: { ...form }, fits: source.fits, hulls: targets }); } catch (e) {
        if (live()) { failed = codeOf(e); showSetup(); }
        return;
      }
      if (!live()) { void run.cancel(); void run.close().catch(() => undefined); return; }   // Cancel or X pressed while begin() was in flight: the job is let go and the run closed, so nothing offers it again
      active = run;
      void poll();
    }

    let meter: HTMLElement | null = null; let text: HTMLElement | null = null;
    function showRunning(s: Pick<FitJobStatus, 'done' | 'total' | 'counts'> | null): void {
      if (!live()) return;
      running = true;
      if (text === null || meter === null || !d.body.contains(text)) {
        text = el(doc, 'span');
        meter = el(doc, 'span', { cls: 'fm-meter', attrs: { 'aria-hidden': true } }, el(doc, 'i', { style: { '--v-x': '0' } }));
        replace(d.body, [el(doc, 'div', { cls: 'fm-prog', attrs: { role: 'status' } }, text, meter)]);
        replace(d.foot, [button(doc, t('fm.sv.1.act.cancel'), { on: () => { void cancel(); } })]);
        d.settle();
      }
      const view = s ?? { done: 0, total: 0, counts: { ok: 0, ok_with_downgrades: 0, no_candidate: 0, uncertain: 0 } };
      setUntrusted(text, progressText(view));
      const bar = meter.children[0] as HTMLElement | undefined;                              // the same <i> each poll: the bar grows (a rebuilt one would jump)
      if (bar === undefined) meter.appendChild(el(doc, 'i', { style: { '--v-x': String(progressPct(view) / 100) } })); else setStyle(bar, { '--v-x': String(progressPct(view) / 100) });
    }

    let pollSeq = 0;                                       // the newest poll (or Cancel) owns the dialog: an older one that is still reading pages draws nothing and starts no timer
    async function poll(): Promise<void> {
      pollTimer = undefined;
      const run = active;
      if (!live() || run === null) return;
      const mine = ++pollSeq;
      let st: Standing;
      try {
        st = await run.standing();
        if (st.kind === 'running') {
          if (mine === pollSeq && live()) showRunning(st.status);      // the counts first: the pages below can take as long as the job runs
          await run.drain().catch((e: unknown) => { if (codeOf(e) !== 'not_found') throw e; });   // pages as they come: nothing is lost if the page closes
        }
      } catch (e) {
        if (live() && mine === pollSeq) {   // the status or a page cannot be read: the job is let go (best effort) and the dialog shows the code
          failed = codeOf(e); void run.cancel(); void run.close().catch(() => undefined); active = null;
          if (source !== null) showSetup(); else showMessage(t('fm.sv.err', { code: failed }));
        }
        return;
      }
      if (!live() || mine !== pollSeq) return;
      show(run, st);
    }

    function show(run: ActiveRun, st: Standing): void {
      switch (st.kind) {
        case 'running':
          showRunning(st.status);
          pollTimer = timers.setTimeout(() => { void poll(); }, POLL_MS);
          return;
        case 'done': showDone(run); return;
        case 'cancelled': {
          const kept = run.tally().drafts;
          showToast('own', t(plural(kept, { one: 'fm.sv.10.one', other: 'fm.sv.10.other' }) as 'fm.sv.10.one', { done: st.status.done, p: st.status.total, ok: kept }), null, run);
          return;
        }
        case 'failed': showToast('bad', t('fm.sv.15'), againAction(run, t('fm.sv.13.act')), run); return;           // the job itself stopped: its own line, not the solver's error code
        case 'lost': showToast('bad', t('fm.sv.11', { done: st.done, p: st.total }), againAction(run, t('fm.sv.11.act')), run); return;   // a page that goes away offers it again; Close by hand ends it (that view offers only Resume, and nothing forbids dismissing it)
        case 'expired': showToast('warn', t(plural(st.unread, { one: 'fm.sv.13.one', other: 'fm.sv.13.other' }) as 'fm.sv.13.one', { n: st.unread }), againAction(run, t('fm.sv.13.act')), run); return;
      }
    }

    /** X or Esc on the running view: what Cancel does, then the dialog goes (the job is let go and the run closed when the engine says cancelled; a job that ended meanwhile is read as Cancel reads it). */
    async function cancelAndClose(run: ActiveRun): Promise<void> {
      pollSeq++;
      if (pollTimer !== undefined) { timers.clearTimeout(pollTimer); pollTimer = undefined; }
      running = false;
      close();
      await run.cancel();
      try { const st = await run.standing(); if (st.kind === 'cancelled') await run.close().catch(() => undefined); } catch { /* the engine cannot be asked: the run stays for the next page */ }
    }
    async function cancel(): Promise<void> {
      pollSeq++;
      if (pollTimer !== undefined) { timers.clearTimeout(pollTimer); pollTimer = undefined; }
      const run = active;
      if (run === null) { if (session === mine) close(); return; }
      await run.cancel();
      try { const st = await run.standing(); if (st.kind === 'cancelled') await run.close().catch(() => undefined); if (live()) show(run, st); } catch (e) { if (live()) showMessage(t('fm.sv.err', { code: codeOf(e) })); }
    }

    // ------------------------------------------------------------ cancelled, engine stopped, results expired
    /** Resume (engine stopped) and Run them again (results expired): the pilot of the run starts a new job for the pairs not read. Not offered when another character is shown. */
    function againAction(run: ActiveRun, label: string): (() => HTMLElement) | null {
      if (pilot.id !== run.run().characterId || fitsAgain.length === 0) return null;
      return () => {
        let busy = false;                                   // one press starts one job: a second press would be rate_limited and its error would hide the running view
        const b = button(doc, label, {
          sm: true, pri: true, on: () => {
            if (busy) return;
            busy = true; setAttrs(b, { disabled: true });
            active = run; onEnd = null;
            void run.again(pilot.input, fitsAgain).then((started) => {
              if (!live()) { if (started) { void run.cancel(); void run.close().catch(() => undefined); } return; }   // X or Esc while this call was in flight: the job it started is let go and the run closed, as for begin()
              if (started) { showRunning(null); void poll(); } else showMessage(t('fm.sv.err', { code: 'not_found' }));
            }).catch((e: unknown) => { if (live()) showMessage(t('fm.sv.err', { code: codeOf(e) })); });
          },
        });
        return b;
      };
    }
    function showToast(tone: 'own' | 'bad' | 'warn', msg: string, action: (() => HTMLElement) | null, ends: ActiveRun | null = null): void {
      if (!live()) return;
      running = false;
      onEnd = ends === null ? null : () => { void ends.close().catch(() => undefined); };
      const kids: Kid[] = [untrusted('p', msg)];
      if (action !== null) kids.push(action());
      replace(d.body, [el(doc, 'div', { cls: 'fm-toast', attrs: { 'data-tone': tone, role: 'status' } }, ...kids)]);
      replace(d.foot, [button(doc, t('fm.sv.act.close'), { on: close })]);
      d.settle();
    }
    function showMessage(msg: string): void {
      if (!live()) return;
      running = false;
      replace(d.body, [el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': 'warn', role: 'status' } }, untrusted('p', msg))]);
      replace(d.foot, [button(doc, t('fm.sv.act.close'), { on: close })]);
      d.settle();
    }

    // ------------------------------------------------------------ the report with its warning rows
    function badge(tone: 'ok' | 'warn' | 'bad', icon: string, label: string): HTMLElement {
      return el(doc, 'span', { cls: 'fm-bdg', attrs: { 'data-tone': tone } }, el(doc, 'i', { attrs: { 'aria-hidden': true }, text: icon }), label);
    }
    function rowsOf(r: PairSummary, run: ActiveRun): HTMLElement[] {
      const outcome = r.status === 'ok' || r.status === 'ok_with_downgrades' ? badge('ok', '✓', t('fm.sv.9.out.found'))      // the engine never emits ok_with_downgrades; a status that still came is a found fit
        : r.status === 'uncertain' ? badge('warn', '!', t('fm.sv.9.out.uncertain')) : badge('bad', '×', t('fm.sv.9.out.nofit'));
      const lines = r.status === 'no_candidate' ? [] : warningLines(r.warnings, run.nameOf);
      const flags = r.status === 'no_candidate' ? [] : warningFlags(r.warnings);
      const cells: Kid[] = [outcome];
      for (const f of flags) cells.push(' ', badge('warn', '!', t(f === 'officer' ? 'fm.sv.9.flag.officer' : 'fm.sv.9.flag.capacitor')));
      const fit = el(doc, 'td', { attrs: { dir: 'auto' } }); setUntrusted(fit, r.fitName);
      const hull = el(doc, 'td'); setUntrusted(hull, r.hullName);
      const main = el(doc, 'tr', {}, fit, hull, el(doc, 'td', {}, ...cells),
        el(doc, 'td', { cls: 'n', text: String(r.changes) }), el(doc, 'td', { cls: 'n', text: r.dDps ?? '–' }), el(doc, 'td', { cls: 'n', text: r.dEhp ?? '–' }));
      if (lines.length === 0) return [main];
      return [main, el(doc, 'tr', { cls: 'is-warns' }, el(doc, 'td', { attrs: { colspan: 6 } }, warningList(doc, lines)))];   // the warning row joins the row above and sorts with it
    }
    function showDone(run: ActiveRun): void {
      if (!live()) return;
      running = false;
      d.rename(cleanLine(t('fm.sv.9.title')));
      const tally = run.tally();
      let sort: Sort = { col: 'dps', desc: true };
      const head = untrusted('p', t(plural(tally.drafts, { one: 'fm.sv.9.one', other: 'fm.sv.9.other' }) as 'fm.sv.9.one', { ok: tally.drafts, folder: run.folder.name, nc: tally.noFit, u: tally.uncertain }));
      setAttrs(head, { role: 'status' });
      const note = el(doc, 'p', { cls: 'fm-small', text: t('fm.sv.9.note', { baseline: baselineWord(run.run().policy.baseline) }) });
      const table = el(doc, 'table', { cls: 'fm-tbl' });
      const sortBtn = (col: SortCol, label: string): HTMLElement => {
        const b = el(doc, 'button', { cls: 'fm-sort', attrs: { type: 'button', 'aria-sort': sort.col === col ? (sort.desc ? 'descending' : 'ascending') : undefined }, text: label });
        b.addEventListener('click', () => { sort = { col, desc: sort.col === col ? !sort.desc : true }; draw(); });
        return b;
      };
      const draw = (): void => {
        replace(table, [
          el(doc, 'thead', {}, el(doc, 'tr', {},
            el(doc, 'th', { text: t('fm.sv.9.col.fit') }), el(doc, 'th', { text: t('fm.sv.9.col.hull') }), el(doc, 'th', { text: t('fm.sv.9.col.outcome') }),
            el(doc, 'th', { cls: 'n' }, sortBtn('changes', t('fm.sv.9.col.changes'))), el(doc, 'th', { cls: 'n' }, sortBtn('dps', t('fm.sv.9.col.dps'))), el(doc, 'th', { cls: 'n' }, sortBtn('ehp', t('fm.sv.9.col.ehp'))))),
          el(doc, 'tbody', {}, ...sortRows(run.rows(), sort).flatMap((r) => rowsOf(r, run))),
        ]);
      };
      draw();
      replace(d.body, [head, note, el(doc, 'div', {}, table)]);
      replace(d.foot, [button(doc, t('fm.sv.act.close'), { on: close }),
        button(doc, t('fm.sv.9.act.open'), { pri: true, on: () => { hooks.openFolder?.(run.folder.id); close(); } })]);
      d.settle();
    }

    return {
      setup: async (): Promise<void> => {
        let sourceClasses = new Set<string>();           // the classes of the hulls the source fits are on, read from the full list (before the flyable filter)
        const [i, hulls] = await Promise.all([
          hooks.engine.info().catch(() => null),
          picked ? Promise.resolve(flyable) : loadHulls(hooks.engine).then((all) => {
            const own = new Set((source?.fits ?? []).map((f) => f.fit.hullTypeId));
            sourceClasses = new Set(all.filter((h) => own.has(h.typeId)).map((h) => h.hullClass));
            return flyableHulls(hooks.engine, pilot.input, pickableHulls(all));
          }).catch(() => [] as HullRef[]),
        ]);
        if (!live()) return;
        info = i; flyable = [...hulls]; loaded = true;
        const all = flyable.map(keyOf);
        const own = all.filter((k) => sourceClasses.has(k));
        classes = new Set(own.length > 0 ? own : all);   // the source's own classes start checked; none flyable (or none known): every class, as before
        showSetup();
      },
      adopt: (run: ActiveRun, fits: BatchFit[]): void => { active = run; running = true; fitsAgain = fits; void poll(); },
    };
  }

  function open(source: BatchSource, o: BatchOpen = {}): void {
    const pilot = hooks.pilot();
    if (pilot === null) return;
    void launch(pilot, source, o).setup();
  }

  async function recover(): Promise<boolean> {
    const rec = hooks.recoverable; const pilot = hooks.pilot();
    if (rec === undefined || pilot === null || dlg !== null) return false;
    const mine = session;
    // the user opened or closed a dialog while this was reading: it is theirs, never launched over; another character shown meanwhile has its own pass (the shell asks again for it)
    const stale = (): boolean => session !== mine || dlg !== null || hooks.pilot()?.id !== pilot.id;
    const found = await rec.runs();
    if (stale()) return false;
    const run = openRuns(found).find((r) => r.characterId === pilot.id);
    if (run === undefined) return false;
    const data = await rec.attach(run);
    if (stale()) return false;
    // The folder is gone: the drafts have nowhere to land. The job is let go (closeRun cancels it, best effort) so it does not hold the host's one job slot.
    if (data === null) { await hooks.runner.closeRun(run).catch(() => undefined); return false; }
    const have = new Set(data.fits.map((f) => f.ref));
    const done = new Set(run.read.map(([r, h]) => `${h}\u0000${r}`));
    const runnable = run.refs.some((r) => have.has(r) && run.hulls.some((h) => !done.has(`${h}\u0000${r}`)));
    const active = hooks.runner.attach(run, data.folder, data.fits, data.hulls);
    if (!runnable) {
      // No fit of the pairs not read is left, so nothing can be run again. A job that is still running, or that ended with pages unread, still has drafts to read (and a slot to give back):
      // it is shown as before. Only a run the engine has lost, or whose results expired, has nothing left to show.
      let st: Standing | null = null;
      try { st = await active.standing(); } catch { return false; }                 // the engine cannot be asked now: the run stays for the next page
      if (stale()) return false;
      if (st.kind === 'lost' || st.kind === 'expired') { await hooks.runner.closeRun(run).catch(() => undefined); return false; }
    }
    launch(pilot, null, {}).adopt(active, data.fits);
    return true;
  }

  function close(): void {
    const end = onEnd; onEnd = null;
    end?.();
    session++;
    if (pollTimer !== undefined) { timers.clearTimeout(pollTimer); pollTimer = undefined; }
    dlg?.close();
    dlg = null;
  }

  /** The page is torn down: the dialog goes, but a run it showed was not dismissed by the user, so it is not closed. */
  function destroy(): void { onEnd = null; close(); }

  return { open, recover, close, destroy };
}
