// The reprocessing yield dialog, ported from design/board-m4-reprocess-2026-11-14.html frames S54-1 to S54-8; test/design-m4-reprocess.test.ts compares them.
//
//   .as-scrim > .as-dlg[role=dialog aria-modal aria-labelledby=ry-t]
//     .as-dlg-h   h2#ry-t "Reprocessing yield", Close (.as-ib)
//     .as-dlg-b   p.as-help; div.as-field.as-ryp[role=group aria-label="Where you reprocess"] > span.as-lab, div.as-prefs.as-ryp-s > div.as-pref x steps
//                 (span.as-lab + button.as-btn.sm[aria-haspopup=menu aria-expanded], and while open div.as-menu.as-rym[role=menu aria-label=<step>] >
//                 button.as-mi[role=menuitemradio aria-checked tabindex=-1]), p.as-help; four div.as-field (label.as-lab[for] + input.as-input#ry-o|ry-g|ry-e2|ry-tx
//                 [inputmode=decimal], and after a refused Save p.as-err#<id>-e with aria-invalid + aria-describedby on the input); p.as-help (defaults note)
//     .as-dlg-f   Reset to defaults (.as-btn.as-push), Cancel, Save (.as-btn.primary)
// One id each: the title is `ry-t`, the tax input `ry-tx` and its error `ry-tx-e`.
//
// The picker has four steps as small menu buttons: Place (NPC station, High-sec, Low-sec, Null-sec structure), then Structure and Rig (not for an NPC station) and Implant.
// A pick fills the ore field with the exact yield of the preset (the field shows it to one decimal; the exact value is kept until the user types in the field).
// Typing in the ore field makes the picker read `Custom` and hides the steps after Place; picking a preset again refills the field. Errors show on Save and the
// focus goes to the first field in error. The dialog keeps no data: `onSave` gets the four values and the preset (null for a typed ore value).
// Keys: Esc closes (a menu first), Tab stays inside the dialog, Enter in a field saves; a menu opens with Enter, Space or Down on its button, Up, Down, Home and End move,
// Enter and Space pick, Esc and Tab close it. The focus starts on the ore field and returns to the opener on close.
import { el, icon, clear, dismissOnLeave, type DocLike } from './dom.js';
import { rovingIndex } from './keys.js';
import { S54 } from '../strings.js';
import { DEFAULT_YIELDS, orePresetYield, parseYieldInput, roundOne, type Implant, type OrePreset, type Place, type Rig, type Structure, type Yields } from '../logic/reprocess-presets.js';
import { DEFAULT_PRESET, presetFor, sameYield, type StoredYield } from '../store/reprocess-yield.js';

export interface YieldDialogOpts {
  /** The `.as` root: the scrim becomes its child. */
  host: any;
  /** Put the scrim before this child (the live region, so it stays last). */
  before?: any;
  /** The saved values and the saved preset (null: none saved or typed). The dialog resolves the preset it opens on (`presetFor`). */
  initial: StoredYield;
  onSave(v: StoredYield): void;
  /** Called after the dialog left the DOM (Save, Cancel, Close and Esc all end here). */
  onClose?(): void;
}
export interface YieldDialog { root: any; isOpen: boolean; close(): void }

type StepKey = 'place' | 'structure' | 'rig' | 'implant';
type FieldKey = keyof Yields;
const FIELDS: readonly { key: FieldKey; id: string; err: string; ref: 'ore' | 'gas' | 'other' | 'tax' }[] = [
  { key: 'ore', id: 'ry-o', err: 'ry-o-e', ref: 'ore' }, { key: 'gas', id: 'ry-g', err: 'ry-g-e', ref: 'gas' },
  { key: 'other', id: 'ry-e2', err: 'ry-e2-e', ref: 'other' }, { key: 'tax', id: 'ry-tx', err: 'ry-tx-e', ref: 'tax' },
];
const PLACES: readonly Place[] = ['npc', 'high', 'low', 'null'];
const STRUCTURES: readonly Structure[] = ['athanor', 'tatara'];
const RIGS: readonly Rig[] = ['none', 't1', 't2'];
const IMPLANTS: readonly Implant[] = [0, 1, 2, 4];

/** The text of a field: one decimal as the board shows it (`90.6`, `95.0`), a zero as `0`. The exact value stays beside it until the user types. */
export const fieldText = (x: number): string => (x === 0 ? '0' : roundOne(x).toFixed(1));

/** What a step offers: the words and the checked index of the preset, in menu order. */
function stepOf(step: StepKey, p: OrePreset | null): { label: string; words: string[]; checked: number; shown: string | null } {
  const L = S54;
  if (step === 'place') return { label: L.steps.place, words: PLACES.map((x) => L.place[x]), checked: p ? PLACES.indexOf(p.place) : -1, shown: p ? L.place[p.place] : L.custom };
  if (step === 'structure') return { label: L.steps.structure, words: STRUCTURES.map((x) => L.structure[x]), checked: p?.structure ? STRUCTURES.indexOf(p.structure) : -1, shown: p?.structure ? L.structure[p.structure] : null };
  if (step === 'rig') return { label: L.steps.rig, words: RIGS.map((x) => L.rig[x]), checked: p?.rig ? RIGS.indexOf(p.rig) : -1, shown: p?.rig ? L.rig[p.rig] : null };
  return { label: L.steps.implant, words: IMPLANTS.map((x) => L.implant[x]), checked: p ? IMPLANTS.indexOf(p.implant) : -1, shown: p ? L.implant[p.implant] : null };
}

export function openYieldDialog<D2 extends DocLike>(doc: D2, o: YieldDialogOpts): YieldDialog {
  const d = doc as any;
  const opener = d.activeElement ?? null;
  const L = S54;

  // ---- state: the exact values, the picked preset (null = Custom) and the preset the steps start from after a Custom ----
  const exact: Record<FieldKey, number | null> = { ore: o.initial.yields.ore, gas: o.initial.yields.gas, other: o.initial.yields.other, tax: o.initial.yields.tax };
  let preset: OrePreset | null = presetFor(o.initial.yields.ore, o.initial.preset);
  let last: OrePreset = preset ?? DEFAULT_PRESET;
  let openMenu: { step: StepKey; menu: any; items: any[]; button: any; stop: () => void } | null = null;
  const inputs = {} as Record<FieldKey, any>;
  const fields = {} as Record<FieldKey, any>;

  // ---- the fields ----
  for (const f of FIELDS) {
    const input = el(doc, 'input', { class: 'as-input', id: f.id, inputmode: 'decimal', value: fieldText(exact[f.key]!) });
    input.value = fieldText(exact[f.key]!);
    inputs[f.key] = input;
    fields[f.key] = el(doc, 'div', { class: 'as-field' }, [el(doc, 'label', { class: 'as-lab', for: f.id }, [L.fields[f.ref]]), input]);
    input.addEventListener('input', () => {
      exact[f.key] = null;
      if (f.key === 'ore' && preset !== null) { preset = null; paintPicker(null); }
      paintNote();
    });
    input.addEventListener('keydown', (e: any) => { if (e.key === 'Enter') { e.preventDefault?.(); save(); } });
  }

  // ---- the picker ----
  const prefs = el(doc, 'div', { class: 'as-prefs as-ryp-s' });
  const group = el(doc, 'div', { class: 'as-field as-ryp', role: 'group', 'aria-label': L.where }, [el(doc, 'span', { class: 'as-lab' }, [L.where]), prefs, el(doc, 'p', { class: 'as-help' }, [L.pickerNote])]);

  function closeMenu(focus = true): void {
    if (!openMenu) return;
    const m = openMenu;
    openMenu = null;
    m.stop();
    m.menu.remove();
    m.button.setAttribute('aria-expanded', 'false');
    if (focus) m.button.focus?.();
  }

  /** A pick of a step: the new preset fills the ore field with its exact value. */
  function pick(step: StepKey, i: number): void {
    const base: OrePreset = preset ?? last;
    let next: OrePreset;
    if (step === 'place') {
      const place = PLACES[i]!;
      next = place === 'npc' ? { place, implant: base.implant } : { place, structure: base.structure ?? DEFAULT_PRESET.structure!, rig: base.rig ?? DEFAULT_PRESET.rig!, implant: base.implant };
    } else if (step === 'structure') next = { ...base, structure: STRUCTURES[i]! };
    else if (step === 'rig') next = { ...base, rig: RIGS[i]! };
    else next = { ...base, implant: IMPLANTS[i]! };
    closeMenu(false);
    preset = last = next;
    exact.ore = orePresetYield(next);
    inputs.ore.value = fieldText(exact.ore);
    inputs.ore.setAttribute('value', inputs.ore.value);
    paintPicker(step);
    paintNote();
  }

  function openStep(step: StepKey, button: any, host: any): void {
    closeMenu(false);
    const s = stepOf(step, preset);
    const items = s.words.map((w, i) => {
      const b = el(doc, 'button', { type: 'button', class: 'as-mi', role: 'menuitemradio', 'aria-checked': String(i === s.checked), tabindex: '-1', onclick: () => pick(step, i) }, [w]);
      b.addEventListener('keydown', (e: any) => onMenuKey(e, i));
      return b;
    });
    const menu = el(doc, 'div', { class: 'as-menu as-rym', role: 'menu', 'aria-label': s.label }, items);
    host.appendChild(menu);
    button.setAttribute('aria-expanded', 'true');
    const stop = dismissOnLeave(doc, menu, [button], () => openMenu !== null, (focus) => closeMenu(focus));
    openMenu = { step, menu, items, button, stop };
    items[Math.max(0, s.checked)]?.focus?.();
  }

  function onMenuKey(e: any, i: number): void {
    if (!openMenu) return;
    if (e.key === 'Escape') { e.preventDefault?.(); e.stopPropagation?.(); closeMenu(); return; }
    if (e.key === 'Tab') return; // dismissOnLeave closes and puts the focus on the button
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault?.(); pick(openMenu.step, i); return; }
    const to = rovingIndex(e.key, i, openMenu.items.length);
    if (to === null) return;
    e.preventDefault?.();
    openMenu.items[to].focus?.();
  }

  /** Draws the steps for `p`; `focus` names the step button that gets the focus back (a pick rebuilt the buttons). */
  function paintPicker(focus: StepKey | null): void {
    closeMenu(false);
    clear(prefs);
    const steps: StepKey[] = preset === null ? ['place'] : preset.place === 'npc' ? ['place', 'implant'] : ['place', 'structure', 'rig', 'implant'];
    let target: any = null;
    for (const step of steps) {
      const s = stepOf(step, preset);
      const pref = el(doc, 'div', { class: 'as-pref' });
      const btn = el(doc, 'button', {
        type: 'button', class: 'as-btn sm', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
        onclick: () => { if (openMenu?.step === step) closeMenu(); else openStep(step, btn, pref); },
        onkeydown: (e: any) => { if (e.key === 'ArrowDown' && openMenu?.step !== step) { e.preventDefault?.(); openStep(step, btn, pref); } },
      }, [s.shown ?? '', icon(doc, 'down')]);
      pref.appendChild(el(doc, 'span', { class: 'as-lab' }, [s.label]));
      pref.appendChild(btn);
      prefs.appendChild(pref);
      if (step === focus) target = btn;
    }
    target?.focus?.();
  }

  // ---- the defaults note under the fields: while the four values are the best-case ones ----
  const note = el(doc, 'p', { class: 'as-help' }, [L.defaultsNote]);
  function atDefaults(): boolean {
    return FIELDS.every((f) => {
      const v = exact[f.key] ?? (() => { const r = parseYieldInput(inputs[f.key].value); return r.ok ? r.value : Number.NaN; })();
      return sameYield(v, DEFAULT_YIELDS[f.key]);
    });
  }
  function paintNote(): void {
    if (atDefaults()) { if (note.parentNode !== body) body.appendChild(note); } else if (note.parentNode === body) body.removeChild(note);
  }

  // ---- Reset, Save ----
  function showErrors(bad: Set<FieldKey>): void {
    for (const f of FIELDS) {
      const input = inputs[f.key], box = fields[f.key];
      const old = Array.from<any>(box.childNodes).find((c) => c.nodeType === 1 && c.getAttribute('class') === 'as-err');
      if (old) box.removeChild(old);
      if (bad.has(f.key)) {
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', f.err);
        box.appendChild(el(doc, 'p', { class: 'as-err', id: f.err }, [L.error]));
      } else { input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby'); }
    }
  }
  function reset(): void {
    closeMenu(false);
    for (const f of FIELDS) {
      exact[f.key] = DEFAULT_YIELDS[f.key];
      inputs[f.key].value = fieldText(DEFAULT_YIELDS[f.key]);
      inputs[f.key].setAttribute('value', inputs[f.key].value);
    }
    preset = last = DEFAULT_PRESET;
    showErrors(new Set());
    paintPicker(null);
    paintNote();
  }
  function save(): void {
    closeMenu(false);
    const got = {} as Yields;
    const bad = new Set<FieldKey>();
    for (const f of FIELDS) {
      // a value the user did not touch is the exact one (a preset's full value, not its one-decimal text)
      const e = exact[f.key];
      if (e !== null) { got[f.key] = e; continue; }
      const r = parseYieldInput(inputs[f.key].value);
      if (r.ok) got[f.key] = r.value; else bad.add(f.key);
    }
    showErrors(bad);
    const first = FIELDS.find((f) => bad.has(f.key));
    if (first) { inputs[first.key].focus?.(); return; }
    o.onSave({ yields: got, preset: exact.ore !== null ? preset : null });
    api.close();
  }

  // ---- the dialog ----
  const closeBtn = el(doc, 'button', { type: 'button', class: 'as-ib', 'aria-label': L.close, onclick: () => api.close() }, [icon(doc, 'close')]);
  const head = el(doc, 'div', { class: 'as-dlg-h' }, [el(doc, 'h2', { id: 'ry-t' }, [L.title]), closeBtn]);
  const body = el(doc, 'div', { class: 'as-dlg-b' }, [el(doc, 'p', { class: 'as-help' }, [L.help]), group, fields.ore, fields.gas, fields.other, fields.tax]);
  const foot = el(doc, 'div', { class: 'as-dlg-f' }, [
    el(doc, 'button', { type: 'button', class: 'as-btn as-push', onclick: reset }, [L.reset]),
    el(doc, 'button', { type: 'button', class: 'as-btn', onclick: () => api.close() }, [L.cancel]),
    el(doc, 'button', { type: 'button', class: 'as-btn primary', onclick: save }, [L.save]),
  ]);
  const dlg = el(doc, 'div', { class: 'as-dlg', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'ry-t' }, [head, body, foot]);
  const scrim = el(doc, 'div', { class: 'as-scrim' }, [dlg]);

  const focusables = (): any[] => {
    const out: any[] = [];
    const walk = (n: any): void => {
      for (const c of n.childNodes) {
        if (c.nodeType !== 1) continue;
        const tag = String(c.tagName).toLowerCase();
        if ((tag === 'button' || tag === 'input') && !c.hasAttribute('disabled') && c.getAttribute('tabindex') !== '-1') out.push(c);
        walk(c);
      }
    };
    walk(dlg);
    return out;
  };
  scrim.addEventListener('keydown', (e: any) => {
    if (e.key === 'Escape') { e.preventDefault?.(); e.stopPropagation?.(); api.close(); return; }
    if (e.key !== 'Tab') return;
    const list = focusables();
    if (list.length === 0) return;
    const at = list.indexOf(d.activeElement);
    const next = e.shiftKey ? (at <= 0 ? list.length - 1 : at - 1) : (at < 0 || at === list.length - 1 ? 0 : at + 1);
    e.preventDefault?.();
    list[next].focus();
  });

  paintPicker(null);
  paintNote();
  o.host.insertBefore(scrim, o.before ?? null);
  inputs.ore.focus();

  const api: YieldDialog = {
    root: scrim, isOpen: true,
    close() {
      if (!api.isOpen) return;
      api.isOpen = false;
      closeMenu(false);
      scrim.remove();
      opener?.focus?.();
      o.onClose?.();
    },
  };
  return api;
}
