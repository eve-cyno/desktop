// What the main page draws: the design board's settings of the plugin pane in their states. The frame is built once; a render changes the control values,
// the chips and the state texts in place, and rebuilds only the character table, and only when what it shows has changed (a character
// came, a pick or a switch changed). It never runs a timer, never reads the host and never prints: the app (mainapp.ts) hands it a
// state and takes its actions back.
import { captureChord } from '../logic/hotkeys.js';
import type { Scheme } from '../logic/bus.js';
import { group } from '../logic/format.js';
import type { Anchor, Density, RateUnit, Settings } from '../logic/settings.js';
import { SETTINGS_LIMITS } from '../logic/settings.js';
import type { ShipStatus } from '../logic/ship.js';
import { HULLS } from '../tables/tables.js';

export type NumberField = 'offsetX' | 'offsetY' | 'widthPx' | 'tolerancePct' | 'extraWaitS';

/** The Fenris Creations notice of the board (main page only, never the overlay). */
export const FC_NOTICE = 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.';

export interface CharView {
  key: string;
  label: string;
  /** The user's hull pick (a type id of the hull table). */
  pick: number | null;
  /** The stored ESI switch. */
  esiOn: boolean;
  /** The switch can be used: the character's events carry a characterId. */
  esiUsable: boolean;
  esiStatus: ShipStatus;
  /** The name of the hull ESI gave while it is in use, else null. */
  esiHull: string | null;
  /** The base hold of the hull in force, m3. */
  capacity: number | null;
  canReset: boolean;
  /** The character is marked Hauler/Command: Reset all but Hauler/Command leaves its hold alone. */
  orca: boolean;
  /** A message of the last action (ESI declined, no sign-in), shown instead of the usual note; null for none. */
  msg: string | null;
}

/** The result of registering one chord, as the board draws it; `off` is an empty field (no chord). */
export type HotkeyState = 'ok' | 'taken' | 'duplicate' | 'invalid' | 'os_refused' | 'unsupported' | 'portal' | 'off';
/** The two hotkeys of the page. */
export type HotkeyId = 'toggle' | 'reset';

export interface ViewState {
  settings: Settings;
  /** The chip of each hotkey; null while the host has not answered. */
  hotkeys: Readonly<Record<HotkeyId, HotkeyState | null>>;
  overlay: 'on' | 'off' | 'unavailable';
  chars: readonly CharView[];
  /** The optional ESI item: null until read; `available` is false without the permissions namespace. */
  esi: { available: boolean; granted: boolean | null };
  /** Move mode is on: the overlay takes the pointer and shows its edit frame. */
  moving: boolean;
  /** A click-through change failed: the Move field's help line says so, in place of its usual text. */
  moveError?: boolean;
}

export interface Actions {
  /** A hotkey recording began (true) or ended with no chord (false): the app releases the registered bindings for it and registers them again. */
  recording(on: boolean): void;
  /** A number field edited: `final` is false while typing (the app debounces it) and true on change or blur. */
  number(field: NumberField, value: number, final: boolean): void;
  /** A field the user left empty or with something that is no number: show the stored value again. */
  numberBad(): void;
  visible(on: boolean): void;
  anchor(a: Anchor): void;
  density(d: Density): void;
  unit(u: RateUnit): void;
  hull(key: string, typeId: number | null): void;
  esiUse(key: string, on: boolean): void;
  reauth(key: string): void;
  reset(key: string): void;
  /** The Hauler/Command switch of a row flipped. */
  orca(key: string, on: boolean): void;
  /** Reset all but Hauler/Command pressed: Reset hold for every row that can be reset and is not marked. */
  resetAllButOrca(): void;
  allow(): void;
  /** Move overlay pressed: starts move mode, or ends it while it is on. */
  move(): void;
  /** The Opacity range moved (20-100). */
  opacity(v: number): void;
  /** A chord was recorded on a hotkey (a valid chord), or its remove button was pressed ('' unbinds it). */
  chord(id: HotkeyId, text: string): void;
}

const HOTKEY_FIELDS: Readonly<Record<HotkeyId, { label: string; help: string; alt: string }>> = {
  toggle: { label: 'Show or hide overlay', help: 'The same as the Show the overlay switch. Nothing is sent to the game.', alt: 'the Show the overlay switch' },
  reset: { label: 'Reset all but Hauler/Command', help: 'The same as the button under the table. Nothing is sent to the game.', alt: 'the Reset all but Hauler/Command button' },
};
const HOTKEY_CHIP: Readonly<Record<HotkeyState, string>> = {
  ok: 'Registered', taken: 'Taken by another program', duplicate: '', invalid: 'Not a valid chord', os_refused: 'The system refused it',
  unsupported: 'Not supported on this desktop', portal: 'Waiting for the desktop to assign it', off: 'Off',
};
/** The line under a refused chord: what to do instead (the board's text; the states it does not draw follow the Abyss pattern). */
function hotkeyHelp(id: HotkeyId, h: HotkeyState): string | null {
  const t = HOTKEY_FIELDS[id];
  switch (h) {
    case 'taken': return `Record another chord, or use ${t.alt}.`;
    case 'duplicate': return 'Record another chord; the other hotkey keeps this one.';
    case 'invalid': return `Record another chord, or use ${t.alt}.`;
    case 'portal': return `Confirm it in the desktop's shortcut dialog, or use ${t.alt}.`;
    case 'os_refused': case 'unsupported': return `Use ${t.alt} instead.`;
    default: return null;
  }
}

interface HotkeyUi { ctl: HTMLElement; chip: HTMLElement; field: HTMLElement; help: HTMLElement | null; helpText: HTMLElement | null; drawn: string | null }

const MOVE_HELP = 'Drag the overlay where you want it, on any screen. Done, or this button again, ends it.';
const MOVE_ERROR = 'The overlay did not respond. Press the button again to retry.';
const SVG = 'http://www.w3.org/2000/svg';
const ANCHORS: ReadonlyArray<[Anchor, string]> = [['tl', 'Top left'], ['tr', 'Top right'], ['bl', 'Bottom left'], ['br', 'Bottom right']];
const DENSITIES: ReadonlyArray<[Density, string]> = [['normal', 'Normal'], ['compact', 'Compact']];
const UNITS: ReadonlyArray<[RateUnit, string]> = [['h', 'm³ per hour'], ['min', 'm³ per minute']];

type Kid = Node | string;
type Seg<T extends string> = { el: HTMLElement; buttons: Array<[T, HTMLElement]> };

export class MainView {
  private readonly chip: HTMLElement;
  private readonly visible: HTMLInputElement;
  private readonly moveBtn: HTMLButtonElement;
  private readonly moveHelp: HTMLElement;
  private readonly opacity: HTMLInputElement;
  private readonly opacityVal: HTMLElement;
  private readonly numbers = new Map<NumberField, HTMLInputElement>();
  private readonly anchor: Seg<Anchor>;
  private readonly density: Seg<Density>;
  private readonly unit: Seg<RateUnit>;
  private readonly table: HTMLElement;
  private readonly allow: HTMLButtonElement;
  private readonly esiChip: HTMLElement;
  private readonly bulkReset: HTMLButtonElement;
  private readonly hk = new Map<HotkeyId, HotkeyUi>();
  private sig = '';
  /** The hotkey that is waiting for its keys, if any. */
  private rec: HotkeyId | null = null;
  private last: ViewState | null = null;
  /** The attribute values render set last, per element: an unchanged one is not set again (as overlayview.attr). */
  private readonly attrs = new WeakMap<Element, Map<string, string>>();

  constructor(private readonly doc: Document, private readonly root: HTMLElement, private readonly act: Actions) {
    const d = this.doc;
    this.chip = this.span('mo-chip', 'Overlay on', 'state-chip');
    this.chip.setAttribute('data-s', 'on');
    const bar = this.div('mo-bar', this.span('mo-title', 'Mining Overlay'), this.chip);

    this.visible = this.input('checkbox', 'toggle-visible');
    this.visible.addEventListener('change', () => { this.act.visible(this.visible.checked); });
    const sw = this.el('label', 'mo-sw', this.visible, this.el('i', ''), this.el('b', '', 'Show the overlay'));
    this.anchor = this.seg('Anchor', 'anchor', ANCHORS, (a) => { this.act.anchor(a); });
    this.density = this.seg('Density', 'density', DENSITIES, (v) => { this.act.density(v); });
    this.unit = this.seg('Rate unit', 'unit-rate', UNITS, (u) => { this.act.unit(u); });
    const ox = this.num('offsetX', 'Offset X', 'offset-x'), oy = this.num('offsetY', 'Offset Y', 'offset-y');
    const wd = this.num('widthPx', 'Width in pixels', 'width-px');
    this.moveHelp = this.span('mo-help', MOVE_HELP);
    this.moveBtn = this.button('Move overlay', 'move-overlay');
    this.moveBtn.setAttribute('aria-pressed', 'false');
    this.moveBtn.addEventListener('click', () => { this.act.move(); });
    this.opacity = this.input('range', 'opacity');
    this.opacity.setAttribute('class', 'mo-rng');
    const [olo, ohi] = SETTINGS_LIMITS.opacity;
    this.opacity.setAttribute('min', String(olo)); this.opacity.setAttribute('max', String(ohi)); this.opacity.setAttribute('step', '1');
    this.opacity.setAttribute('value', '100'); this.opacity.setAttribute('aria-label', 'Opacity');
    this.opacity.value = '100';
    this.opacity.addEventListener('input', () => { const v = Number(this.opacity.value); if (Number.isFinite(v)) this.act.opacity(v); });
    this.opacityVal = this.span('mo-unit', '100 %', 'opacity-val');
    const sec1 = this.section('Overlay window',
      this.field('Visible', 'An always-on-top list, click-through, display only.', sw),
      this.field('Position', 'Screen corner, then the offset from it.', this.anchor.el),
      this.field('Offset', null, ox, this.unitText('px'), oy, this.unitText('px')),
      this.div('mo-field', this.span('mo-lbl', 'Move', undefined, this.moveHelp), this.div('mo-ctl', this.moveBtn)),
      this.field('Size', '340 to 560 px. The height follows the number of rows.', wd, this.unitText('px wide')),
      this.field('Opacity', '20 to 100 %. The panel background lets the game show through; text, bars and borders stay solid.', this.opacity, this.opacityVal),
      this.field('Density', null, this.density.el),
      this.field('Units', null, this.unit.el));

    const sec1b = this.section('Hotkeys', this.hotkeyField('toggle'), this.hotkeyField('reset'));
    // Recording: a capturing key listener swallows every key while a hotkey waits, a click anywhere but on a Record or Change button
    // cancels it, and so does the window losing focus (the keys then go to another program).
    d.addEventListener('keydown', (e) => { this.onKey(e as KeyboardEvent); }, true);
    d.addEventListener('click', (e) => { this.onClick(e); }, true);
    d.defaultView?.addEventListener('blur', () => { this.cancelRecording(); });

    this.table = this.div('mo-tbl', null);
    this.table.setAttribute('data-t', 'characters');
    this.table.setAttribute('role', 'list');
    this.allow = this.button('Allow', 'esi-allow');
    this.allow.addEventListener('click', () => { this.act.allow(); });
    this.esiChip = this.span('mo-chip', 'Checking', 'esi-state');
    const perm = this.div('mo-perm',
      this.span('', null, undefined, this.el('b', '', 'Ship type from ESI'), this.span('mo-tag', 'Optional')),
      this.el('code', '', 'esi-location.read_ship_type.v1'),
      this.span('mo-help', 'The install prompt offers this permission as an optional row, switched on by default. If you switched it off there, Allow asks again. It is asked once for the whole plugin, never per character; the plugin then reads the ship type only for the characters you turn on in the table. You can decline: the hull pick keeps working. Allowing it gives the plugin no other access.'),
      this.div('mo-ctl', this.allow, this.esiChip));
    perm.setAttribute('data-t', 'esi-permission');
    const resetNote = this.div('mo-note', this.icon('mo-i-reset'), this.span('', 'A full hold stays full until the ship undocks, you press Reset hold, or the character mines again; the estimate then restarts from empty. Reset hold sets it to empty now. After unloading into an Orca or a hauler, mark that character Hauler/Command and press Reset all but Hauler/Command.'));
    resetNote.setAttribute('data-t', 'reset-note');
    this.bulkReset = this.doc.createElement('button') as HTMLButtonElement;
    this.bulkReset.setAttribute('class', 'mo-btn');
    this.bulkReset.setAttribute('type', 'button');
    this.bulkReset.setAttribute('data-t', 'reset-all-but-orca');
    this.bulkReset.appendChild(this.icon('mo-i-reset'));
    this.bulkReset.appendChild(this.doc.createTextNode('Reset all but Hauler/Command'));
    this.bulkReset.disabled = true;
    this.bulkReset.addEventListener('click', () => { this.act.resetAllButOrca(); });
    const sec2 = this.section('Hold per character',
      this.el('p', 'mo-lede', 'The overlay needs the hull to size the hold. Pick it here, or let the plugin read the ship type from ESI.'),
      this.table, this.div('mo-ctl', this.bulkReset), perm, resetNote);

    const tol = this.num('tolerancePct', 'Stall tolerance in percent', 'tolerance'), ext = this.num('extraWaitS', 'Extra wait in seconds', 'extrawait');
    tol.setAttribute('inputmode', 'numeric'); ext.setAttribute('inputmode', 'numeric');
    const sec3 = this.section('When a character counts as stalled',
      this.el('p', 'mo-lede', 'A guess: no mining cycle for the learned cycle plus the tolerance, the extra wait and the log lag. A deliberate stop looks the same. The fields are those of Multi-client; only the Extra wait default differs.'),
      this.field('Stall tolerance', 'Extra wait, as a share of the learned cycle, before Stalled shows. 10 to 100 %, default 25.', tol, this.unitText('%')),
      this.field('Extra wait', 'Seconds added to every deadline, for miners that retarget or unload. 0 to 600 s, default 150 (Multi-client: 0).', ext, this.unitText('s')));

    const estimate = this.div('mo-note', this.icon('mo-i-info'), this.span('', null, undefined, this.el('b', '', 'Estimate.'),
      ' The game log gives units; the plugin turns them into m³ with its own table of ore volumes from the game data, and compares them with the hull’s base hold. Skills and rigs are not applied, so the real hold can be larger. The cycle time is learned from your own cycles.'));
    estimate.setAttribute('data-t', 'estimate-note');
    const priv = this.div('mo-priv', this.icon('mo-i-lock'), this.span('', 'The plugin sends nothing; with the optional ESI permission EVE-Cyno asks ESI for that character’s ship type.'));
    priv.setAttribute('data-t', 'privacy');
    const no = this.el('ul', 'mo-no', this.el('li', '', 'No screen reading.'), this.el('li', '', 'No input to the game: it only displays.'));
    no.setAttribute('aria-label', 'What it does not do');
    const sec4 = this.section('About the numbers', estimate, priv, no);

    const body = this.div('mo-body', sec1, sec1b, sec2, sec3, sec4);
    const foot = this.el('footer', 'mo-legal', FC_NOTICE);
    foot.setAttribute('role', 'contentinfo');
    foot.setAttribute('data-t', 'fc-notice');
    this.root.appendChild(bar); this.root.appendChild(body); this.root.appendChild(foot);
  }

  /** `data-scheme` of the page (the board's theme line). */
  setScheme(s: Scheme): void { this.root.setAttribute('data-scheme', s); }

  /** Draws the state: values in place, the character table only when it changed. */
  render(s: ViewState): void {
    this.last = s;
    const st = s.settings;
    this.setText(this.chip, s.overlay === 'on' ? 'Overlay on' : s.overlay === 'off' ? 'Overlay off' : 'Overlay not available');
    this.attr(this.chip, 'data-s', s.overlay === 'on' ? 'on' : 'warn');
    this.visible.checked = st.visible;
    for (const [f, input] of this.numbers) if (this.doc.activeElement !== input && input.value !== String(st[f])) input.value = String(st[f]);
    this.press(this.anchor, st.anchor); this.press(this.density, st.density); this.press(this.unit, st.unit);
    const op = String(st.opacity);
    if (this.doc.activeElement !== this.opacity && this.opacity.value !== op) this.opacity.value = op;
    this.setText(this.opacityVal, `${op} %`);
    this.moveBtn.disabled = s.overlay !== 'on';
    this.attr(this.moveBtn, 'aria-pressed', s.moving ? 'true' : 'false');
    this.setText(this.moveBtn, s.moving ? 'Done moving' : 'Move overlay');
    this.setText(this.moveHelp, s.moveError === true ? MOVE_ERROR : MOVE_HELP);

    const e = s.esi;
    this.allow.disabled = !e.available || e.granted !== false;
    this.setText(this.allow, e.granted === true ? 'Allowed' : 'Allow');
    this.setText(this.esiChip, !e.available ? 'Not available' : e.granted === true ? 'Asked once' : e.granted === false ? 'Not allowed' : 'Checking');
    this.attr(this.esiChip, 'data-s', e.granted === true ? 'on' : 'warn');

    this.bulkReset.disabled = !s.chars.some((c) => c.canReset && !c.orca);
    this.attr(this.bulkReset, 'title', s.chars.some((c) => c.orca)
      ? 'Resets the hold of every character in the table except those marked Hauler/Command'
      : 'No character is marked Hauler/Command: resets the hold of every character in the table');

    this.renderHotkey('toggle', st.chordToggle, s.hotkeys.toggle);
    this.renderHotkey('reset', st.chordReset, s.hotkeys.reset);

    const sig = JSON.stringify(s.chars);
    if (sig === this.sig) return;
    this.sig = sig;
    this.buildTable(s.chars);
  }

  /** True while a hotkey waits for its keys: the page ignores the registered hotkeys then. */
  get recording(): boolean { return this.rec !== null; }

  private startRecording(id: HotkeyId): void {
    if (this.rec === id) return;
    const first = this.rec === null;
    this.rec = id; this.redrawHotkeys();
    if (first) this.act.recording(true);
  }
  private cancelRecording(refocus = false): void {
    const id = this.rec;
    if (id === null) return;
    this.rec = null; this.redrawHotkeys();
    this.act.recording(false);
    if (refocus) this.focusRecord(id);
  }
  /** After a recording the keyboard stays on that hotkey's Record or Change button. */
  private focusRecord(id: HotkeyId): void { (this.hk.get(id)?.ctl.querySelectorAll(`[data-t="chord-record-${id}"]`)[0] as HTMLElement | undefined)?.focus(); }
  private redrawHotkeys(): void {
    const s = this.last;
    if (s === null) return;
    this.renderHotkey('toggle', s.settings.chordToggle, s.hotkeys.toggle);
    this.renderHotkey('reset', s.settings.chordReset, s.hotkeys.reset);
  }
  private onKey(e: KeyboardEvent): void {
    const id = this.rec;
    if (id === null) return;
    e.preventDefault(); e.stopPropagation();
    if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) { this.cancelRecording(true); return; }
    // An F key can arrive with an empty code: its name is then the key.
    const chord = captureChord({ key: e.key, code: e.code !== '' && typeof e.code === 'string' ? e.code : /^F([1-9]|1[0-9]|2[0-4])$/.test(e.key) ? e.key : '', ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, metaKey: e.metaKey, repeat: e.repeat });
    if (chord === null) return; // a modifier alone, auto-repeat, Meta or a key outside the grammar: keep waiting
    this.rec = null;
    this.redrawHotkeys();
    this.act.chord(id, chord);
    this.focusRecord(id);
  }
  private onClick(e: Event): void {
    if (this.rec === null) return;
    const t = (e.target as Element | null)?.getAttribute?.('data-t') ?? '';
    if (t.startsWith('chord-record-') || t.startsWith('chord-capture-')) return;
    this.cancelRecording();
  }

  /** One hotkey of the Hotkeys section: the chord (or None), Record or Change, and the chip (data-t chord-<id>, chord-remove-, chord-record-, chord-state-). */
  private hotkeyField(id: HotkeyId): HTMLElement {
    const f = HOTKEY_FIELDS[id];
    const chip = this.span('mo-chip', 'Off', `chord-state-${id}`);
    chip.setAttribute('data-s', 'off');
    const ctl = this.div('mo-ctl');
    const field = this.div('mo-field', this.span('mo-lbl', f.label, undefined, this.span('mo-help', f.help)), ctl);
    this.hk.set(id, { ctl, chip, field, help: null, helpText: null, drawn: null });
    return field;
  }

  /** The children of a hotkey's control row: waiting for keys, a chord with its remove button and Change, or None and Record. */
  private buildCtl(id: HotkeyId, chord: string, recording: boolean, u: HotkeyUi): void {
    while (u.ctl.firstChild !== null) u.ctl.removeChild(u.ctl.firstChild);
    if (recording) {
      const cap = this.span('mo-chord', 'Press a key combination. Esc cancels.', `chord-capture-${id}`);
      cap.setAttribute('data-state', 'recording'); cap.setAttribute('role', 'status');
      u.ctl.appendChild(cap);
      return;
    }
    const rec = this.button(chord === '' ? 'Record' : 'Change', `chord-record-${id}`);
    rec.addEventListener('click', () => { this.startRecording(id); });
    if (chord === '') u.ctl.append(this.span('mo-none', 'None'), rec);
    else {
      const x = this.el('button', 'mo-x', '\u00d7');
      x.setAttribute('type', 'button'); x.setAttribute('data-t', `chord-remove-${id}`); x.setAttribute('aria-label', `Remove ${chord}`);
      x.addEventListener('click', () => { this.act.chord(id, ''); });
      u.ctl.append(this.span('mo-chord', chord, `chord-${id}`, x), rec);
    }
    u.ctl.appendChild(u.chip);
  }

  /** Draws one hotkey: the control row (rebuilt when the chord or the recording changes), the chip and the help line under a refused chord. */
  private renderHotkey(id: HotkeyId, chord: string, state: HotkeyState | null): void {
    const u = this.hk.get(id)!;
    const recording = this.rec === id;
    const sig = `${chord}|${recording ? 'rec' : ''}`;
    if (u.drawn !== sig) { u.drawn = sig; this.buildCtl(id, chord, recording, u); }
    const s: HotkeyState = state ?? 'off';
    // A duplicate names the hotkey that holds the chord (the board's "Used by Show or hide overlay").
    this.setText(u.chip, state === null ? 'Checking' : s === 'duplicate' ? `Used by ${HOTKEY_FIELDS[id === 'toggle' ? 'reset' : 'toggle'].label}` : HOTKEY_CHIP[s]);
    this.attr(u.chip, 'data-s', s === 'ok' ? 'on' : s === 'off' ? 'off' : 'warn');
    const help = state === null || recording ? null : hotkeyHelp(id, s);
    if (help === null) {
      if (u.help !== null) { u.field.parentNode?.removeChild(u.help); u.help = null; u.helpText = null; }
      return;
    }
    if (u.help === null) {
      u.helpText = this.span('mo-help', help, `chord-help-${id}`);
      u.help = this.div('mo-field', this.span('', null), u.helpText);
      u.field.parentNode?.insertBefore(u.help, u.field.nextSibling);
    } else this.setText(u.helpText!, help);
  }

  /** The next render rebuilds the character table (a switch the user flipped may need to flip back). */
  invalidate(): void { this.sig = ''; }

  /** Puts the stored values back into the number fields (after a bad edit). */
  restoreNumbers(): void {
    if (this.last === null) return;
    for (const [f, input] of this.numbers) input.value = String(this.last.settings[f]);
  }

  // ---- the table ------------------------------------------------------------------------------------------------------------

  private buildTable(chars: readonly CharView[]): void {
    const t = this.table;
    while (t.firstChild !== null) t.removeChild(t.firstChild);
    const head = this.div('mo-tr', this.span('', 'Character'), this.span('', 'Hull'), this.span('', 'Hold, est.'), this.span('', ''));
    head.setAttribute('data-head', '');
    head.setAttribute('aria-hidden', 'true');
    t.appendChild(head);
    if (chars.length === 0) {
      const empty = this.el('p', 'mo-lede', 'No character yet. A character appears here when a game log shows a mining cycle.');
      empty.setAttribute('data-t', 'characters-empty');
      t.appendChild(empty);
    }
    for (const c of chars) t.appendChild(this.charRow(c));
  }

  private charRow(c: CharView): HTMLElement {
    const row = this.div('mo-tr', this.span('mo-nm', c.label));
    row.setAttribute('role', 'listitem');
    row.setAttribute('data-t', 'char-row');

    const src = this.span('mo-src', null);
    const viaEsi = c.esiOn && c.esiStatus === 'ok' && c.esiHull !== null;
    if (viaEsi) src.appendChild(this.span('', null, undefined, `${c.esiHull!} `, this.span('mo-tag', 'ESI')));
    else {
      const sel = this.doc.createElement('select') as HTMLSelectElement;
      sel.setAttribute('class', 'mo-sel');
      sel.setAttribute('data-t', 'hull-select');
      sel.setAttribute('aria-label', `Hull of ${c.label}`);
      const none = this.doc.createElement('option') as HTMLOptionElement;
      none.setAttribute('value', '');
      none.appendChild(this.doc.createTextNode('Pick a hull'));
      sel.appendChild(none);
      for (const h of HULLS) {
        const o = this.doc.createElement('option') as HTMLOptionElement;
        o.setAttribute('value', String(h.typeId));
        o.appendChild(this.doc.createTextNode(h.name));
        sel.appendChild(o);
      }
      sel.value = c.pick === null ? '' : String(c.pick);
      sel.addEventListener('change', () => { const n = Number(sel.value); this.act.hull(c.key, sel.value === '' || !Number.isSafeInteger(n) ? null : n); });
      src.appendChild(sel);
    }
    src.appendChild(this.el('small', '', this.sourceNote(c, viaEsi)));
    if (c.esiOn && c.esiStatus === 'reauth') {
      const b = this.doc.createElement('button') as HTMLButtonElement;
      b.setAttribute('class', 'mo-btn');
      b.setAttribute('type', 'button');
      b.setAttribute('data-t', 'esi-reauth');
      b.appendChild(this.doc.createTextNode('Re-authorise'));
      b.addEventListener('click', () => { this.act.reauth(c.key); });
      src.appendChild(b);
    }
    const use = this.input('checkbox', 'esi-use');
    use.setAttribute('aria-label', `Use ESI ship type for ${c.label}`);
    use.checked = c.esiOn;
    use.disabled = !c.esiUsable && !c.esiOn;
    use.addEventListener('change', () => { this.act.esiUse(c.key, use.checked); });
    src.appendChild(this.el('label', 'mo-sw', use, this.el('i', ''), this.el('b', '', 'Use ESI ship type')));
    const orca = this.input('checkbox', 'orca');
    orca.setAttribute('aria-label', `Hauler/Command: ${c.label}`);
    orca.checked = c.orca;
    orca.addEventListener('change', () => { this.act.orca(c.key, orca.checked); });
    src.appendChild(this.el('label', 'mo-sw', orca, this.el('i', ''), this.el('b', '', 'Hauler/Command')));
    row.appendChild(src);

    row.appendChild(this.span('mo-cap', c.capacity === null ? '–' : `~ ${group(c.capacity)} m³ est.`));
    const rb = this.doc.createElement('button') as HTMLButtonElement;
    rb.setAttribute('class', 'mo-btn');
    rb.setAttribute('type', 'button');
    rb.setAttribute('data-t', 'reset-hold');
    rb.disabled = !c.canReset;
    rb.appendChild(this.icon('mo-i-reset'));
    rb.appendChild(this.doc.createTextNode('Reset hold'));
    rb.addEventListener('click', () => { this.act.reset(c.key); });
    row.appendChild(rb);
    return row;
  }

  private sourceNote(c: CharView, viaEsi: boolean): string {
    if (c.msg !== null) return c.msg;
    if (viaEsi) return 'Ship type from ESI.';
    if (c.esiOn) {
      switch (c.esiStatus) {
        case 'reading': return 'Reading the ship type from ESI.';
        case 'declined': return 'ESI is not allowed for this plugin: your pick is used.';
        case 'reauth': return 'ESI needs this character signed in again.';
        case 'error': return 'ESI gave no ship type: no hold estimate. Turn the switch off to use your pick.';
        case 'ok': return 'ESI gave a ship that is no mining hull: no hold estimate.';
        default: break;
      }
    }
    if (c.pick !== null) return c.esiUsable ? 'Your pick.' : 'Your pick. ESI needs a character signed in to EVE-Cyno.';
    return c.esiUsable ? 'No hull set: the row shows no hold estimate.' : 'No hull set: the row shows no hold estimate. ESI needs a character signed in to EVE-Cyno.';
  }

  // ---- building blocks ------------------------------------------------------------------------------------------------------

  private setText(e: HTMLElement, v: string): void { const t = e.firstChild as Text | null; if (t !== null && t.data !== v) t.data = v; }
  private kids(e: HTMLElement, kids: ReadonlyArray<Kid | null>): void {
    for (const k of kids) if (k !== null) e.appendChild(typeof k === 'string' ? this.doc.createTextNode(k) : k);
  }
  private el(tag: string, cls: string, ...kids: Array<Kid | null>): HTMLElement {
    const e = this.doc.createElement(tag);
    if (cls !== '') e.setAttribute('class', cls);
    this.kids(e, kids);
    return e;
  }
  private div(cls: string, ...kids: Array<Kid | null>): HTMLElement { return this.el('div', cls, ...kids); }
  /** A span with text (`text` null: none), an optional data-t and more children. */
  private span(cls: string, text: string | null, t?: string, ...more: Array<Kid | null>): HTMLElement {
    const e = this.el('span', cls, text);
    if (t !== undefined) e.setAttribute('data-t', t);
    this.kids(e, more);
    return e;
  }
  private unitText(text: string): HTMLElement { return this.span('mo-unit', text); }
  private icon(id: string): HTMLElement {
    const svg = this.doc.createElementNS(SVG, 'svg') as unknown as HTMLElement;
    svg.setAttribute('class', 'mo-ico'); svg.setAttribute('aria-hidden', 'true');
    const use = this.doc.createElementNS(SVG, 'use');
    use.setAttribute('href', `#${id}`);
    svg.appendChild(use);
    return svg;
  }
  private section(title: string, ...kids: HTMLElement[]): HTMLElement {
    return this.el('section', 'mo-sec', this.el('h3', 'mo-h', title), ...kids);
  }
  private field(label: string, help: string | null, ...ctl: HTMLElement[]): HTMLElement {
    const lbl = this.span('mo-lbl', label, undefined, help === null ? null : this.span("mo-help", help));
    return this.div('mo-field', lbl, this.div('mo-ctl', ...ctl));
  }
  /** A `.mo-btn` button with its text and data-t. */
  private button(text: string, t: string): HTMLButtonElement {
    const b = this.doc.createElement('button') as HTMLButtonElement;
    b.setAttribute('class', 'mo-btn');
    b.setAttribute('type', 'button');
    b.setAttribute('data-t', t);
    b.appendChild(this.doc.createTextNode(text));
    return b;
  }
  private input(type: string, t: string): HTMLInputElement {
    const i = this.doc.createElement('input') as HTMLInputElement;
    i.setAttribute('type', type);
    i.setAttribute('data-t', t);
    return i;
  }
  private num(field: NumberField, aria: string, t: string): HTMLInputElement {
    const i = this.input('number', t);
    i.setAttribute('class', 'mo-num');
    i.setAttribute('aria-label', aria);
    const [lo, hi] = SETTINGS_LIMITS[field];
    if (field === 'widthPx' || field === 'tolerancePct' || field === 'extraWaitS') { i.setAttribute('min', String(lo)); i.setAttribute('max', String(hi)); }
    const read = (final: boolean): void => {
      const v = i.value.trim() === '' ? NaN : Number(i.value);
      if (Number.isFinite(v)) this.act.number(field, v, final);
      else if (final) this.act.numberBad();
    };
    i.addEventListener('input', () => { read(false); });
    i.addEventListener('change', () => { read(true); });
    this.numbers.set(field, i);
    return i;
  }
  private seg<T extends string>(aria: string, t: string, items: ReadonlyArray<[T, string]>, pick: (v: T) => void): Seg<T> {
    const el = this.doc.createElement('span');
    el.setAttribute('class', 'mo-seg'); el.setAttribute('role', 'group'); el.setAttribute('aria-label', aria); el.setAttribute('data-t', t);
    const buttons: Array<[T, HTMLElement]> = [];
    for (const [v, text] of items) {
      const b = this.doc.createElement('button');
      b.setAttribute('type', 'button'); b.setAttribute('aria-pressed', 'false');
      b.appendChild(this.doc.createTextNode(text));
      b.addEventListener('click', () => { pick(v); });
      el.appendChild(b);
      buttons.push([v, b]);
    }
    return { el, buttons };
  }
  private press<T extends string>(s: Seg<T>, v: T): void {
    for (const [k, b] of s.buttons) this.attr(b, 'aria-pressed', k === v ? 'true' : 'false');
  }
  private attr(e: Element, name: string, v: string): void {
    let m = this.attrs.get(e);
    if (m === undefined) { m = new Map(); this.attrs.set(e, m); }
    if (m.get(name) === v) return;
    m.set(name, v);
    e.setAttribute(name, v);
  }
}
