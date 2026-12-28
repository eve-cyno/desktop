// Settings > Plugins > a plugin's settings. The plugin's own JSON schema becomes a form that EVE-Cyno draws: the host answers
// `plugin.settingsForm` with the fields (or "none", or "undrawable"), the page clones the templates `pf-*` (board fragments of the plugin form snapshot) and
// binds them. It keeps the user's edits only; a save sends the edited keys alone (`plugin.saveSettings`) and shows the host's own messages. Every title, label,
// help line, unit and error comes from a plugin or the host and goes in as text, never as HTML. The messages the page shows while the user types are the
// host's rules (`formrules.gen.ts`, one copy of shared/formrules.ts), run over the full set of drawn values: a field with no default and no stored value reads
// "Required." on a fresh form.
import { call, on } from './bridge.js';
import { $, tpl } from './dom.js';
import { press, setColor, setLabel } from './common.js';
import { fieldErrors, rangeText } from './formrules.gen.js';
import { place } from './inplace.js';
import { clamp, present } from './menus.js';
import type { FormField, FormView } from '../shared/hostui';
import type { PageContext, PageHandle } from './settings.js';

const INPUT_STYLE = 'flex:1;min-width:0;background:none;border:0;outline:0;color:inherit;font:inherit;padding:0';
const NARROW_COLS = '180px minmax(0,1fr)';
const SAVE_FAILED = 'The settings could not be saved.';
const BAD = 'var(--c-bad)';

type Ref = {
  f: FormField; fld: HTMLElement; fc: HTMLElement; hlp: HTMLElement | null; err: HTMLElement | null;
  /** Writes the widget from the current value (not while the user types in it). */
  sync(): void;
  /** The control that takes the keyboard. */
  ctl: HTMLElement;
};

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export function mountPluginFormPage(page: HTMLElement, ctx: PageContext): PageHandle {
  const id = ctx.arg() ?? '';
  let gone = false;
  let nodes: Node[] = [];
  let view: (FormView & { kind: 'form' }) | null = null;
  let refs: Ref[] = [];
  const edits = new Map<string, unknown>();
  const hostErrors = new Map<string, string>(); // the host's message for a key, until that field is edited
  let loose: string | null = null; // a host message for something that is no field, or a failed call
  let playNote: string | null = null; // what the last Play left in `loose`: the next heard Play clears that, and nothing else
  let saving = false;
  let sumEl: HTMLElement | null = null;
  let slab: HTMLElement | null = null;
  let foot: HTMLElement | null = null;
  let note: HTMLElement | null = null;
  let sph: HTMLElement | null = null;
  let buttons: HTMLElement[] = []; // Revert and Save: in the footer (wide) or in the header (narrow)

  const leave = (): void => { ctx.navigate('plugins'); };
  const clear = (): void => { for (const n of nodes) (n as ChildNode).remove(); nodes = []; refs = []; view = null; sph = sumEl = slab = foot = note = null; buttons = []; };
  const show = (...n: Node[]): void => { page.append(...n); nodes.push(...n); };

  // ---- the header and the states without a form --------------------------------------------------------------------------------------------------

  /** Fills the board's `.sph`: the way back, the dot and the name, the version. */
  function fillHead(sph: HTMLElement, v: FormView, sub: string): void {
    const back = $(sph, '.btn');
    back.dataset.focus = 'back';
    back.setAttribute('aria-label', 'Back to Plugins');
    press(back, leave);
    setColor($(sph, '.pn2'), v.colorClass);
    $(sph, '.pname').textContent = v.name;
    $(sph, '.psub').textContent = sub;
  }

  function drawNone(v: FormView): void {
    const slabEl = $(tpl('pf-none'), '.slab');
    fillHead($(slabEl, '.sph'), v, `v${v.version}`);
    show(slabEl);
  }

  function drawUndrawable(v: FormView): void {
    const el = $(tpl('pf-undrawable'), '.slab');
    $(el, 'p').textContent = `The settings schema of ${v.name} is not valid, so EVE-Cyno cannot draw its form. ${v.name} keeps running with the settings it has.`;
    const [report, back] = [...el.querySelectorAll<HTMLElement>('.hp-b .btn')];
    report.dataset.focus = 'report';
    back.dataset.focus = 'back';
    press(report, () => { void call('plugin.report', { id }).catch(() => {}); });
    press(back, leave);
    show(el);
  }

  // ---- the values ---------------------------------------------------------------------------------------------------------------------------------

  const cur = (f: FormField): unknown => (edits.has(f.key) ? edits.get(f.key) : f.value);
  /** Every drawn field with its current value, as the host rule sees it (a missing value is `undefined`). */
  function values(): Record<string, unknown> {
    const o: Record<string, unknown> = {};
    for (const r of refs) Object.defineProperty(o, r.f.key, { value: cur(r.f), enumerable: true, writable: true, configurable: true });
    return o;
  }
  const same = (f: FormField, v: unknown): boolean => (f.widget === 'text' ? (f.value ?? '') === v : f.value === v);
  function setEdit(f: FormField, v: unknown): void {
    if (same(f, v)) edits.delete(f.key); else edits.set(f.key, v);
    hostErrors.delete(f.key);
    loose = null;
    savedFoot = false;
  }
  let savedFoot = false;

  // ---- the fields ---------------------------------------------------------------------------------------------------------------------------------

  /** The board's select with Play (form states, 5): the plugin hears the form as it stands, and nothing is saved. */
  function addPlay(f: FormField, sel: HTMLElement): void {
    const play = $(tpl('pf-play'), '.btn');
    play.setAttribute('aria-label', `Play ${f.label}`);
    play.dataset.focus = `play-${f.key}`;
    press(play, () => {
      void call('plugin.previewSetting', { id, key: f.key, values: values() }).then(r => (r.heard ? null : `${view?.name ?? 'The plugin'} is not running, so nothing played.`), () => 'Nothing played. Pick a value first.').then(note => {
        if (gone || (note === null && loose !== playNote)) return;
        loose = playNote = note;
        update();
      });
    });
    const row = document.createElement('div');
    row.className = 'row';
    sel.replaceWith(row);
    row.append(sel, play);
  }

  function fieldNode(f: FormField): Ref {
    const fld = $(tpl(`pf-fld-${f.widget}`), '.fld');
    const fc = $(fld, '.fc');
    $(fld, '.fl b').textContent = f.label;
    const dflt = $(fld, '.dflt');
    if (f.defaultText !== undefined) dflt.textContent = f.defaultText; else dflt.remove();
    let hlp: HTMLElement | null = $(fld, '.hlp');
    if (f.help !== undefined) hlp.textContent = f.help; else { hlp.remove(); hlp = null; }
    const ref: Ref = { f, fld, fc, hlp, err: null, sync: () => {}, ctl: fld };
    const edit = (v: unknown): void => { setEdit(f, v); update(); };
    const textInput = (inp: HTMLElement, parse: (raw: string) => unknown, shown: () => string, mode?: string): HTMLInputElement => {
      const input = document.createElement('input');
      input.setAttribute('data-repo-only', 'true');
      input.style.cssText = INPUT_STYLE;
      input.setAttribute('aria-label', f.label);
      input.autocomplete = 'off';
      input.spellcheck = false;
      if (mode) input.inputMode = mode as HTMLInputElement['inputMode'];
      for (const n of [...inp.childNodes]) if (n.nodeType === Node.TEXT_NODE) n.remove();
      inp.prepend(input);
      input.addEventListener('input', () => edit(parse(input.value)));
      input.addEventListener('focus', () => { inp.classList.add('f'); });
      input.addEventListener('blur', () => { inp.classList.remove('f'); });
      ref.sync = () => { input.value = shown(); };
      ref.ctl = input;
      return input;
    };
    if (f.widget === 'text' && f.multiline) {
      // `x-multiline`: a monospace box of 10 rows in the same field frame (the jump bridge list of the map plugin); the text goes in as a value, never as HTML.
      const inp = $(fld, '.inp');
      const area = document.createElement('textarea');
      area.setAttribute('data-repo-only', 'true');
      area.style.cssText = `${INPUT_STYLE};width:100%;resize:vertical;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.4;white-space:pre;overflow:auto`;
      area.rows = 10;
      area.setAttribute('aria-label', f.label);
      area.autocomplete = 'off';
      area.spellcheck = false;
      area.wrap = 'off';
      for (const n of [...inp.childNodes]) if (n.nodeType === Node.TEXT_NODE) n.remove();
      inp.style.cssText = 'width:min(560px,100%);height:auto;align-items:flex-start;padding-top:6px;padding-bottom:6px';
      inp.prepend(area);
      area.addEventListener('input', () => edit(area.value));
      area.addEventListener('focus', () => { inp.classList.add('f'); });
      area.addEventListener('blur', () => { inp.classList.remove('f'); });
      ref.sync = () => { area.value = typeof cur(f) === 'string' ? (cur(f) as string) : ''; };
      ref.ctl = area;
    } else if (f.widget === 'text') {
      textInput($(fld, '.inp'), raw => raw, () => (typeof cur(f) === 'string' ? (cur(f) as string) : ''));
    } else if (f.widget === 'number') {
      const inp = $(fld, '.inp');
      const u = $(inp, '.u');
      if (f.unit !== undefined) u.textContent = f.unit; else u.remove();
      const num = $(fld, '.num');
      const range = rangeText(f);
      if (range !== undefined) num.textContent = range; else num.remove();
      textInput(inp, raw => { const t = raw.trim(); return t === '' ? undefined : /^[+-]?(\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : NaN; }, () => { const v = cur(f); return typeof v === 'number' && Number.isFinite(v) ? String(v) : ''; }, f.integer ? 'numeric' : 'decimal');
    } else if (f.widget === 'toggle') {
      const tog = $(fld, '.tog');
      const lbl = $(fld, '.lbl');
      press(tog, () => { edit(cur(f) !== true); ref.sync(); });
      tog.setAttribute('role', 'checkbox'); // `press` sets role=button
      tog.setAttribute('aria-label', f.label);
      ref.sync = () => { const on_ = cur(f) === true; tog.classList.toggle('on', on_); tog.setAttribute('aria-checked', String(on_)); lbl.textContent = on_ ? 'On' : 'Off'; };
      ref.ctl = tog;
    } else if (f.widget === 'radios') {
      const row = $(fld, '.row');
      row.setAttribute('role', 'radiogroup');
      row.setAttribute('aria-label', f.label);
      const proto = row.firstElementChild as HTMLElement;
      const opts = (f.options ?? []).map(o => {
        const el = proto.cloneNode(true) as HTMLElement;
        setLabel(el, o.label);
        press(el, () => { edit(o.value); ref.sync(); });
        el.setAttribute('role', 'radio');
        el.dataset.focus = `fld-${f.key}:${(f.options ?? []).findIndex(x => x.value === o.value)}`; // a layout switch redraws the page: the option keeps the focus
        el.addEventListener('keydown', e => {
          const k = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
          if (k === 0 || e.target !== el) return;
          e.preventDefault();
          const n = (f.options ?? []).length;
          const i = ((f.options ?? []).findIndex(x => x.value === o.value) + k + n) % n;
          edit((f.options ?? [])[i].value);
          ref.sync();
          opts[i].focus({ preventScroll: true });
        });
        return el;
      });
      row.replaceChildren(...opts);
      ref.sync = () => {
        const at = (f.options ?? []).findIndex(o => o.value === cur(f));
        opts.forEach((el, i) => {
          $(el, '.rad').classList.toggle('on', i === at);
          el.setAttribute('aria-checked', String(i === at));
          el.tabIndex = i === at || (at < 0 && i === 0) ? 0 : -1;
        });
      };
      ref.ctl = opts[0] ?? row;
    } else { // select
      const sel = $(fld, '.sel');
      sel.setAttribute('aria-label', f.label);
      sel.setAttribute('aria-haspopup', 'menu');
      const label = (): string => (f.options ?? []).find(o => o.value === cur(f))?.label ?? '';
      ref.sync = () => { (sel.firstChild as Text).data = label(); };
      press(sel, () => { void openSelect(f, sel, v => { edit(v); ref.sync(); }); });
      ref.ctl = sel;
      if (f.preview === true) addPlay(f, sel);
    }
    if (f.widget !== 'radios') ref.ctl.dataset.focus = `fld-${f.key}`; // a layout switch redraws the page: the field keeps the focus
    ref.sync();
    return ref;
  }

  /** The `.sel` opens the board's `.menu`: the field's label as the head and one item per value (the page's own `pg-menu` fragment, emptied of its items). */
  async function openSelect(f: FormField, from: HTMLElement, pick: (v: string) => void): Promise<void> {
    const menu = $(tpl('pg-menu'), '.menu');
    setLabel($(menu, '.mh'), f.label);
    const proto = $(menu, '.mi').cloneNode(true) as HTMLElement;
    proto.querySelector('svg')?.remove();
    proto.classList.remove('on', 'dg');
    for (const n of [...menu.querySelectorAll('.mi, .ms')]) n.remove();
    const options = f.options ?? [];
    options.forEach((o, i) => {
      const mi = proto.cloneNode(true) as HTMLElement;
      setLabel(mi, o.label);
      mi.dataset.act = String(i);
      menu.append(mi);
    });
    await present(menu, from, m => {
      const b = from.getBoundingClientRect();
      m.style.right = '';
      m.style.left = `${b.left}px`;
      m.style.top = `${b.bottom + 4}px`;
      m.style.minWidth = `${Math.max(120, b.width)}px`;
      clamp(m);
    }, act => { const o = options[Number(act)]; if (o) pick(o.value); }).catch(() => {});
  }

  // ---- the state of the page ----------------------------------------------------------------------------------------------------------------------

  function setDis(btn: HTMLElement, dis: boolean): void {
    btn.classList.toggle('dis', dis);
    if (dis) btn.setAttribute('aria-disabled', 'true'); else btn.removeAttribute('aria-disabled');
  }

  /** The messages: this page's rule over every drawn value, then the host's own for a key it refused. */
  function problems(): Map<string, string> {
    const local = fieldErrors(view?.fields ?? [], values());
    const out = new Map<string, string>();
    for (const r of refs) {
      const m = Object.hasOwn(local, r.f.key) ? local[r.f.key] : hostErrors.get(r.f.key);
      if (m !== undefined) out.set(r.f.key, m);
    }
    return out;
  }

  /** Redraws what depends on the values (field marks, messages, the summary, the footer) without touching a control the user is typing in. */
  function update(): void {
    if (gone || !view || !slab) return;
    const bad = problems();
    for (const r of refs) {
      const m = bad.get(r.f.key);
      r.fld.classList.toggle('bad', m !== undefined);
      r.fld.classList.toggle('ed', m === undefined && edits.has(r.f.key));
      if (r.ctl instanceof HTMLInputElement || r.ctl instanceof HTMLTextAreaElement) { if (m !== undefined) r.ctl.setAttribute('aria-invalid', 'true'); else r.ctl.removeAttribute('aria-invalid'); }
      if (m !== undefined) {
        if (!r.err) { r.err = $(tpl('pf-err'), '.err'); r.fc.insertBefore(r.err, r.hlp); }
        r.err.lastChild!.textContent = m; // the host's or the rule's message, as text
      } else if (r.err) { r.err.remove(); r.err = null; }
    }
    const n = bad.size;
    if (n > 0) {
      if (!sumEl) { sumEl = $(tpl('pf-sum-bad'), '.sum'); slab.before(sumEl); }
      sumEl.lastElementChild!.textContent = `${plural(n, 'field', 'fields')} ${n === 1 ? 'needs' : 'need'} attention`;
    } else if (sumEl) { sumEl.remove(); sumEl = null; }
    const changed = edits.size;
    showFoot(savedFoot && changed === 0 && n === 0 && loose === null ? 'pf-saved' : 'pf-foot');
    const [revert, save] = buttons;
    setDis(revert, changed === 0 || saving);
    setDis(save, changed === 0 || n > 0 || saving);
    if (!note) return;
    const text = loose ?? (n > 0 ? `${plural(n, 'field', 'fields')} ${n === 1 ? 'needs' : 'need'} attention` : changed > 0 ? plural(changed, 'change', 'changes') : 'No changes');
    note.textContent = text;
    note.style.color = loose !== null || n > 0 ? BAD : '';
  }

  /** The footer of the board for the state: `pf-foot` (Revert, Save, the note, Restore defaults), or `pf-saved` (the Saved tag and "<name> uses the new settings now."). */
  let footId = '';
  function showFoot(tid: 'pf-foot' | 'pf-saved'): void {
    if (footId === tid) return;
    const el = $(tpl(tid), '.ffoot');
    for (const b of el.querySelectorAll(':scope > .btn')) b.remove(); // `buttons` stand in for them
    if (tid === 'pf-saved') { // the board's Saved line has no Restore defaults; it stays reachable (divergence), as the same two bytes of the pristine footer
      $(el, '.note2').textContent = `${view?.name ?? ''} uses the new settings now.`;
      el.append(...[...$(tpl('pf-foot'), '.ffoot').children].slice(-2));
      note = null;
    } else note = $(el, '.note2');
    const lnk = $(el, '.lnk');
    lnk.dataset.focus = 'defaults';
    press(lnk, restoreDefaults);
    const had = foot?.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.focus : undefined;
    const old = foot;
    if (old) { old.before(el); nodes[nodes.indexOf(old)] = el; } else show(el);
    foot = el;
    footId = tid;
    fit(); // Revert and Save move over from the old footer
    old?.remove();
    if (had) restoreFocus(had);
  }

  function doRevert(): void {
    if (edits.size === 0) return;
    edits.clear(); hostErrors.clear(); loose = null; savedFoot = false;
    for (const r of refs) r.sync();
    update();
  }

  function restoreDefaults(): void {
    for (const r of refs) if (r.f.default !== undefined) setEdit(r.f, r.f.default);
    for (const r of refs) r.sync();
    update();
  }

  function doSave(): void {
    if (saving || edits.size === 0 || problems().size > 0) return;
    const send: Record<string, unknown> = {};
    for (const r of refs) {
      if (!edits.has(r.f.key)) continue;
      let v = edits.get(r.f.key);
      if (r.f.widget === 'text' && v === '' && !r.f.required) v = null; // an optional text emptied is unset
      Object.defineProperty(send, r.f.key, { value: v, enumerable: true, writable: true, configurable: true });
    }
    saving = true;
    update();
    call('plugin.saveSettings', { id, values: send }).then(res => {
      saving = false;
      if (gone) return;
      const errors = res.errors && typeof res.errors === 'object' ? Object.entries(res.errors) : [];
      if (errors.length === 0) { load(true); return; }
      hostErrors.clear(); loose = null;
      for (const [k, m] of errors) {
        if (typeof m !== 'string') continue;
        if (refs.some(r => r.f.key === k)) hostErrors.set(k, m); else loose = m;
      }
      update();
    }, (e: unknown) => {
      saving = false;
      if (gone) return;
      if ((e as { code?: string })?.code === 'not_found') { leave(); return; }
      loose = SAVE_FAILED;
      update();
    });
  }

  // ---- the form -----------------------------------------------------------------------------------------------------------------------------------

  function drawForm(v: FormView & { kind: 'form' }, saved: boolean): void {
    view = v;
    edits.clear(); hostErrors.clear(); loose = null; savedFoot = saved; footId = '';
    const head = tpl('pf-page');
    sph = $(head, '.sph');
    fillHead(sph, v, '');
    const [revert, save] = buttons = [...tpl('pf-foot').querySelectorAll<HTMLElement>('.ffoot > .btn')];
    revert.dataset.focus = 'revert'; save.dataset.focus = 'save';
    press(revert, doRevert); press(save, doSave);
    slab = $(head, '.slab');
    refs = v.fields.map(fieldNode);
    slab.append(...refs.map(r => r.fld));
    show(...head.childNodes);
    update();
    restoreFocus(wasFocus);
    wasFocus = null;
  }

  /** Puts the drawn form into the arrangement of the width in use: the wide form has Revert and Save in the footer, the narrow one in the header, with its own
   *  label column and text input. The same nodes in both, so an edit, the focus and a message stay through a change of width. */
  function fit(): void {
    if (!view || !sph || !foot) return;
    const narrow = ctx.narrow();
    const board = $(tpl(narrow ? 'pf-page-narrow' : 'pf-page'), '.sph');
    sph.style.cssText = board.style.cssText;
    $(sph, '.pname').style.cssText = $(board, '.pname').style.cssText;
    $(sph, '.psub').textContent = narrow ? `v${view.version}` : `v${view.version} · drawn by EVE-Cyno from the plugin schema`;
    sph.querySelector(':scope > .sp')?.remove();
    if (narrow) sph.append($(board, ':scope > .sp'));
    for (const b of buttons) b.classList.toggle('sm', narrow);
    const [revert, save] = buttons;
    if (narrow) { place(sph, revert); place(sph, save); } else { place(foot, save, foot.querySelector(':scope > :not(.btn)')); place(foot, revert, save); }
    for (const { f, fld } of refs) {
      fld.style.gridTemplateColumns = narrow ? NARROW_COLS : '';
      if (f.widget === 'text') $(fld, '.inp').style.width = narrow ? '300px' : $(tpl('pf-fld-text'), '.inp').style.width; // the narrow board draws the text input 300 wide
    }
  }

  let wasFocus: string | null = null;
  /** The control that had the focus (by its `data-focus`) takes it again; a disabled Save hands it to Restore defaults. The way
   *  back takes it only when nothing holds it (the page was opened from a row that is gone now): never from a control outside the page. */
  function restoreFocus(key: string | null): void {
    const want = key === 'save' || key === 'revert' ? [key, 'defaults'] : key !== null ? [key] : [];
    for (const k of want) {
      const el = page.querySelector<HTMLElement>(`[data-focus="${CSS.escape(k)}"]`);
      if (el && !el.classList.contains('dis')) { el.focus({ preventScroll: true }); return; }
    }
    const a = document.activeElement;
    if (a === null || a === document.body || a === page) page.querySelector<HTMLElement>('.sph .btn, .hp-b .btn')?.focus({ preventScroll: true });
  }

  function load(saved = false): void {
    call('plugin.settingsForm', { id }).then(v => {
      if (gone) return;
      const a = document.activeElement as HTMLElement | null;
      wasFocus = a && page.contains(a) ? a.dataset.focus ?? null : null;
      clear();
      if (v.kind === 'form') drawForm(v, saved);
      else if (v.kind === 'none') drawNone(v);
      else drawUndrawable(v);
    }, () => { if (!gone) leave(); }); // the plugin is gone
  }

  // The head of the page: the shell's `Settings` eyebrow reads as the board's.
  const eyebrow = (): void => { const eb = page.querySelector<HTMLElement>('.eb'); if (eb) eb.textContent = 'Settings · Plugins'; };
  eyebrow();
  load();
  const off = on('plugins.changed', rows => { if (!gone && !rows.some(r => r.id === id)) leave(); });

  return {
    relayout(): void { fit(); eyebrow(); },
    destroy(): void {
      gone = true;
      off();
      clear();
    },
  };
}
