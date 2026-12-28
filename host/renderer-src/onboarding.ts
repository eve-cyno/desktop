// The first-run wizard (desktop-host-characters.html boards 18 to 21, desktop-onboarding-text-size.html): one host-modal dialog in the main window on the same shell as the
// add-characters wizard (`openModal`). Step 1 the text size (the Settings control, applied live), step 2 welcome, step 3 the plugins to start with, step 4 how much ESI access, step 5 the add wizard's
// sign-in (lent by wizard.ts, which carries the round and Done). Steps 3 to 5 get their "step N of 5" counter at run time (`firstRunHeader`; their templates stay the older boards'). "Skip setup" on every step ends it. The wizard grants nothing: the permission
// prompts of the plugins wait in the host's queue until it closes. Every string from the host goes in as text.
import { call, on } from './bridge.js';
import { $, text, tpl } from './dom.js';
import { press, setColor } from './common.js';
import { trap } from './prompt.js';
import { closeModal, enterFirstRun, firstRunHeader, openModal, setExternalModal, whenIdle } from './wizard.js';
import { TS_KEEPS, TS_LOCKED, TS_POINTER, paintTextSize, viewReader, wireTextSize } from './textsize-control.js';
import type { AppearanceView, OnboardingPlugin, VaultView } from '../shared/hostui';

type Bundle = VaultView['bundle'];
/** Step 4's options in board order. */
const BUNDLES: readonly Bundle[] = ['standard', 'allRead', 'everything'];

let scrim: HTMLElement | null = null;
let plugins: OnboardingPlugin[] = [];
let bundle: Bundle = 'standard'; // the choice on screen; the default is least privilege
let applied: Bundle = 'standard'; // what the host holds now

/** Wires the board's static buttons (matched by their label) so the markup stays the board's. */
function wire(dlg: HTMLElement, actions: Record<string, () => void>): void {
  for (const b of dlg.querySelectorAll<HTMLElement>('.dlg-f .btn')) {
    const run = actions[(b.textContent ?? '').trim()];
    if (run) press(b, run);
  }
}

let stepOff: (() => void) | null = null; // what the step on screen listens to; the next step (or the end) lets go of it

function show(dlg: HTMLElement): void {
  stepOff?.();
  stepOff = null;
  if (!scrim) return;
  scrim.replaceChildren(dlg);
  trap(dlg);
  (dlg.querySelector<HTMLElement>('.dlg-f .btn.g[tabindex="0"]') ?? dlg.querySelector<HTMLElement>('.dlg-f [tabindex="0"]') ?? dlg).focus(); // the primary action, never the irreversible "Skip setup"
}

/** Step 1: the Settings text size control on the board's template, applied live (`appearance.set`) and repainted in place when the host says it changed (the same nodes, so the focus and the dialog's trap stay). */
function textStep(): void {
  fitList = null;
  const dlg = $(tpl('ob-textsize'), '.dlg');
  let view: AppearanceView | null = null;
  let first = true;
  const note = $(dlg, '[data-ts-note]');
  const draw = (v: AppearanceView | null): void => {
    view = v;
    note.textContent = TS_KEEPS + paintTextSize(dlg, v) + (v?.readOnly ? ` ${TS_LOCKED}` : TS_POINTER); // a locked profile says so instead of pointing at Settings
    if (v && first) { // the step exists for this choice: the focus moves from Continue to the selected segment, once, unless the user already moved it
      first = false;
      const at = document.activeElement;
      if (!at || at === document.body || at === dlg || at.closest('.dlg-f')) dlg.querySelector<HTMLElement>('[data-ts-set].on')?.focus();
    }
    fitList?.();
  };
  // A failed read before any answer draws "unknown" (no segment selected, every one pickable), never the template's 100: a size of 150 stored would make 100 unpickable.
  const refresh = viewReader(() => call('appearance.view', {}), draw, () => !dlg.isConnected, () => { if (view === null) draw(null); });
  wireTextSize(dlg, () => view, pct => { void call('appearance.set', { textSize: pct }).catch(() => {}).then(() => refresh()); });
  wire(dlg, { 'Skip setup': () => void finish(true), Continue: welcome });
  show(dlg);
  const body = $(dlg, '.dlg-b');
  fitList = () => fit(dlg, body);
  fitList();
  stepOff = on('appearance.applied', () => { void refresh(); });
  void refresh();
}

function welcome(): void {
  fitList = null;
  const dlg = $(tpl('ob-step1'), '.dlg');
  wire(dlg, { 'Skip setup': () => void finish(true), Back: textStep, Continue: () => void pluginsStep() });
  show(dlg);
}

async function pluginsStep(): Promise<void> {
  try { plugins = await call('onboarding.plugins', {}); } catch { plugins = []; }
  if (!scrim) return;
  const dlg = $(tpl('ob-step2'), '.dlg');
  firstRunHeader(dlg, 3);
  const slab = $(dlg, '.slab');
  for (const old of slab.querySelectorAll('.hr')) old.remove();
  slab.append(...plugins.map(rowOf));
  wire(dlg, { 'Skip setup': () => void finish(true), Back: welcome, Continue: choice });
  show(dlg);
  fitList = () => fit(dlg, slab);
  fitList();
}

/** The plugin list (step 3) and the body of step 4 scroll inside the dialog when the window is short, so Skip setup, Back and Continue stay in reach (divergence.md). */
let fitList: (() => void) | null = null;
function fit(dlg: HTMLElement, slab: HTMLElement): void {
  if (!scrim || !dlg.isConnected) return;
  slab.style.maxHeight = '';
  const chrome = dlg.offsetHeight - slab.offsetHeight;
  slab.style.maxHeight = `${Math.max(120, scrim.clientHeight - chrome - 24)}px`;
  // The host scrollbar only while the slab overflows: `.scroll` keeps a gutter free on the right even when nothing scrolls, which made step 1 ten pixels narrower than the Welcome step.
  slab.classList.remove('scroll');
  if (slab.scrollHeight > slab.clientHeight + 1) slab.classList.add('scroll');
}
window.addEventListener('resize', () => fitList?.());

/** One plugin row of step 3 (exported for the GUI test, which draws rows of its own). */
export function rowOf(p: OnboardingPlugin): HTMLElement {
  const row = $(tpl('ob-plugin-row'), '.hr');
  setColor(row, p.colorClass);
  text($(row, '.gr b'), p.name);
  text($(row, '.sub'), p.description);
  const sum = $(row, '.sum');
  // A plugin whose only items are optional asks for nothing the user must allow: "Nothing required"; one with no items at all keeps "Asks for Nothing" (2026-11-10)
  if (!p.summary && p.optionalOnly === true) { text($(sum, '.sl'), 'Nothing required'); sum.querySelector('span:not(.sl)')?.remove(); }
  else text(sum.querySelector('span:not(.sl)')!, p.summary || 'Nothing');
  const tog = $(row, '.tog');
  const paint = (): void => { tog.classList.toggle('on', p.on); tog.setAttribute('aria-checked', String(p.on)); };
  tog.setAttribute('role', 'checkbox'); // keyboard access (divergence.md): the board's switch is a bare span
  tog.setAttribute('aria-label', p.name);
  const flip = (): void => {
    const to = !p.on;
    p.on = to;
    paint();
    void call('onboarding.setPlugin', { id: p.id, on: to }).catch(() => { p.on = !to; paint(); });
  };
  press(tog, flip);
  tog.setAttribute('role', 'checkbox'); // `press` sets role=button
  paint();
  return row;
}

function choice(): void {
  const dlg = $(tpl('ob-step3'), '.dlg');
  firstRunHeader(dlg, 4);
  const opts = [...dlg.querySelectorAll<HTMLElement>('.opt')];
  const values = BUNDLES;
  const paint = (): void => opts.forEach((o, i) => {
    const on = values[i] === bundle;
    o.classList.toggle('on', on);
    o.querySelector('.rad')?.classList.toggle('on', on);
    o.setAttribute('aria-pressed', String(on));
  });
  opts.forEach((o, i) => press(o, () => { bundle = values[i]; paint(); }));
  paint();
  wire(dlg, { 'Skip setup': () => void finish(true), Back: () => void pluginsStep(), Continue: () => void toCharacters() });
  show(dlg);
  const body = $(dlg, '.dlg-b');
  fitList = () => fit(dlg, body);
  fitList();
}

async function toCharacters(): Promise<void> {
  if (bundle !== applied) {
    try { await call('vault.setBundle', { bundle }); applied = bundle; } catch { /* the choice stays on screen; Settings changes it later */ }
  }
  if (!scrim) return;
  enterFirstRun(scrim, { back: choice, skip: () => void finish(true), end: () => void finish(false) });
}

async function finish(skipped: boolean): Promise<void> {
  const s = scrim;
  if (!s) return;
  scrim = null;
  fitList = null;
  stepOff?.();
  stepOff = null;
  closeModal(s);
  setExternalModal(false);
  await call('onboarding.finish', { skipped }).catch(() => {}); // after the dialog is down: a prompt that was waiting rises over a free page
}

/** The page cannot show the wizard: release the prompts' hold without marking the run done, so the wizard may show at a later start. */
const giveUp = (): Promise<void> => call('onboarding.finish', { skipped: true, later: true }).then(() => {}, () => {});

/** Asks the host whether this is the first run and opens the wizard when it is. */
export async function initOnboarding(): Promise<void> {
  let show: boolean;
  try { show = (await call('onboarding.state', {})).show; } catch { await giveUp(); return; }
  if (!show || scrim) return;
  setExternalModal(true); // no add wizard opens from here on; one that is already up closes first (the decision can take seconds on a slow keychain)
  await whenIdle();
  try { show = (await call('onboarding.state', {})).show; } catch { setExternalModal(false); await giveUp(); return; } // a character may have been added meanwhile
  if (!show) { setExternalModal(false); return; }
  try { // the host holds the screen's idea of the bundle (a re-shown wizard may follow a wider choice)
    const b = (await call('characters.view', {})).vault.bundle;
    bundle = applied = BUNDLES.includes(b) ? b : 'standard';
  } catch { bundle = applied = 'standard'; }
  const s = await openModal();
  if (!s) { setExternalModal(false); await giveUp(); return; }
  scrim = s;
  textStep();
}
