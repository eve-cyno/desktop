// What the main page draws: the design board's settings pane in its states. The frame is built once; a render changes control
// values, chips and texts in place, and rebuilds only the room detail, and only when what it shows has changed. It runs no timer, never
// reads the host and never prints: the app (mainapp.ts) hands it a state and takes its actions back. Every text is a text node.
import { CHIP_ORDER, RESIST_TYPES, advise, compareRows, weakOf, type BandInfo, type ResistType } from '../logic/advice.js';
import type { Scheme } from '../logic/bus.js';
import { roomCounts } from '../logic/counts.js';
import type { Room } from '../logic/detector.js';
import { captureChord } from '../logic/hotkeys.js';
import type { Anchor, Density, Settings, Weather } from '../logic/settings.js';
import { SETTINGS_LIMITS } from '../logic/settings.js';
import { WIKI_URL, type FamilyNote } from '../tables/families.js';
import { npcFor } from '../tables/tables.js';
import { TIER_NAMES, weatherRow } from '../tables/weather.js';

export type NumberField = 'gapS' | 'offsetX' | 'offsetY' | 'widthPx';

/** The Fenris Creations notice of the board (main page only, never the overlay). */
export const FC_NOTICE = 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.';
/** One community creator the page names: a line of text and the addresses as plain text (`lead` null: the address stands alone on its line). */
export interface Creator { readonly name: string; readonly about: string; readonly lines: ReadonlyArray<{ readonly lead: string | null; readonly url: string }> }
export const COMMUNITY_LEDE = 'The numbers come from the game data, the weather and family texts from the EVE University Wiki. Much of what abyss runners know comes from the people below. If this plugin helps you, support them.';
export const COMMUNITY_NOTE = 'Select an address to copy it. EVE-Cyno is not affiliated with them.';
export const COMMUNITY_CREATORS: readonly Creator[] = [
  { name: 'Gustav Mannfred', about: 'Abyssal guides and tutorials.', lines: [{ lead: 'YouTube ', url: 'https://www.youtube.com/@GustavMannfred' }, { lead: 'Discord (Polarized Wormhole Exploration) ', url: 'https://discord.gg/uHpCVzu' }] },
  { name: 'Abyssal Lurkers', about: "The abyss runners' Discord and the in-game channel Abyssal Lurkers.", lines: [{ lead: 'Discord ', url: 'https://discord.gg/G74jUxTWuj' }] },
  { name: 'Caldari Joans', about: 'Abyss fits and calculators, and the Abyssal Lurkers videos.', lines: [{ lead: 'YouTube ', url: 'https://www.youtube.com/@CaldariJoans' }, { lead: 'Twitch ', url: 'https://www.twitch.tv/caldarijoans' }] },
  { name: 'Abyss Tracker', about: 'Community run statistics and abyss fits.', lines: [{ lead: null, url: 'https://abysstracker.com/' }, { lead: 'It is run by the EVE Workbench team; support it at ', url: 'https://eveworkbench.com/support-us' }] },
];
export const LICENCE_URL = 'https://creativecommons.org/licenses/by-sa/4.0/';
/** The board's names note: it explains the hotkey permission. Its words are the only ones in src that the no-names scan has to let pass. */
export const NAMES_NOTE = 'The hotkey permission lets the host list your open game windows, which carry your character names. This plugin never reads them.';

/** The result of registering the chord, as the board draws it; null while the host has not answered. */
export type HotkeyState = 'ok' | 'taken' | 'invalid' | 'os_refused' | 'unsupported' | 'portal';

export interface DetailRow {
  typeId: number;
  name: string;
  /** "x2", or "x4 of 5". */
  countText: string;
  band: BandInfo;
  /** "thermal, 99 dps", "omni, 10 dps", "no damage". */
  deals: string;
  /** The layer with the most HP. */
  layer: 'Shield' | 'Armor' | 'Hull';
  hp: number;
  resists: Record<ResistType, number>;
  /** The lowest resist, or null for even resists. */
  weak: ResistType | null;
}

const DETAIL_LEDE = 'Every NPC type the log showed in the room, with the resists of its biggest layer. The weak resist is marked.';

export interface ViewState {
  settings: Settings;
  overlay: 'on' | 'off' | 'unavailable';
  logFound: boolean;
  hotkey: HotkeyState | null;
  /** Some key has a room: the New room button and the chord act on it. */
  canNewRoom: boolean;
  /** Move mode is on: the Move overlay button reads Done moving. */
  moving: boolean;
  /** A click-through change failed: the Move field's help line says so, in place of its usual text. */
  moveError?: boolean;
  /** The current room's types, or null with no room. */
  detail: readonly DetailRow[] | null;
  /** How many lines came from NPCs this version does not know (a number only); the Current room text says so when it is above 0. */
  unknownNpc?: number;
  notes: readonly FamilyNote[];
}

export interface Actions {
  tier(n: number | null): void;
  weather(w: Weather | null): void;
  newRoom(): void;
  /** A chord recorded from the keys the player pressed, or '' when the player removed the chord. */
  chord(chord: string): void;
  /** A recording of the chord started (true), or ended without a chord (false: Esc, blur, a click elsewhere). A recorded chord ends it with `chord`. */
  recording(on: boolean): void;
  /** A number field edited: `final` is false while typing (the app debounces it) and true on change. */
  number(field: NumberField, value: number, final: boolean): void;
  /** A field left empty or with no number: show the stored value again. */
  numberBad(): void;
  autoRooms(on: boolean): void;
  visible(on: boolean): void;
  anchor(a: Anchor): void;
  density(d: Density): void;
  /** Move overlay pressed: starts move mode, or ends it while it is on. */
  move(): void;
  /** The Opacity range moved (20-100). */
  opacity(v: number): void;
}

/** The detail rows of a room: one per type that fired a weapon line, in the HUD order (band, score, name). */
export function detailRows(room: Pick<Room, 'weapons' | 'lastT' | 'seenT'>, tier: number | null = null): DetailRow[] {
  const out: Array<{ sk: { name: string; band: 'kill first' | 'kill next' | 'kill last' | 'unrated'; score: number }; row: DetailRow }> = [];
  for (const c of roomCounts(room)) {
    const n = npcFor(c.typeId, tier);
    if (n === undefined) continue;
    const a = advise(n), w = weakOf(n);
    out.push({
      sk: { name: n.name, band: n.priority.band, score: n.priority.score },
      row: {
        typeId: n.typeId, name: n.name, countText: c.shown < c.max ? `x${String(c.shown)} of ${String(c.max)}` : `x${String(c.shown)}`,
        band: a.band, deals: a.damageText.replace(/^deals /, ''),
        layer: w.layer === 'shield' ? 'Shield' : w.layer === 'armor' ? 'Armor' : 'Hull', hp: n[w.layer].hp, resists: w.resists, weak: w.type,
      },
    });
  }
  out.sort((x, y) => compareRows(x.sk, y.sk));
  return out.map((x) => x.row);
}

const MOVE_HELP = 'Drag the overlay where you want it, on any screen. Done, or this button again, ends it.';
const MOVE_ERROR = 'The overlay did not respond. Press the button again to retry.';
const SVG = 'http://www.w3.org/2000/svg';
const ANCHORS: ReadonlyArray<[Anchor, string]> = [['tl', 'Top left'], ['tr', 'Top right'], ['bl', 'Bottom left'], ['br', 'Bottom right']];
const DENSITIES: ReadonlyArray<[Density, string]> = [['normal', 'Normal'], ['compact', 'Compact']];
const WEATHER_PICK: ReadonlyArray<[Weather | null, string]> = [[null, 'Not set'], ['dark', 'Dark'], ['electrical', 'Electrical'], ['exotic', 'Exotic'], ['firestorm', 'Firestorm'], ['gamma', 'Gamma']];
/** The weather table's order (by name). */
const WEATHER_ROWS: ReadonlyArray<Weather> = ['dark', 'electrical', 'exotic', 'firestorm', 'gamma'];
const WEATHER_HEAD = ['Weather', 'Drops, for everyone', 'Bonus, for everyone', 'Deal'];
const DETAIL_HEAD = ['Type', 'Band', 'Deals', 'Main layer resists'];
const RESIST_ABBR: Readonly<Record<ResistType, string>> = { em: 'EM', thermal: 'TH', kinetic: 'KI', explosive: 'EX' };
const LEGEND: Readonly<Record<string, [string, string]>> = {
  scram: ['SCRAM', 'Warp scrambler'], web: ['WEB', 'Stasis web'], neut: ['NEUT', 'Energy neutralizer'], rr: ['RR', 'Remote repair (armor or shield)'],
  tp: ['TP', 'Target painter'], damp: ['DAMP', 'Sensor dampener'], td: ['TD', 'Tracking disruptor'], gd: ['GD', 'Guidance disruptor'], chain: ['CHAIN', 'Chain lightning'],
};
const HOTKEY: Readonly<Record<HotkeyState, { chip: string; help: string | null }>> = {
  ok: { chip: 'Registered', help: null },
  taken: { chip: 'Taken by another program', help: 'Record another chord, or use the New room button.' },
  invalid: { chip: 'Not a valid chord', help: 'Record another chord, or use the New room button.' },
  os_refused: { chip: 'The system refused it', help: 'Use the New room button instead.' },
  unsupported: { chip: 'Not supported on this desktop', help: 'Use the New room button instead.' },
  portal: { chip: 'Waiting for the desktop to assign it', help: "Confirm it in the desktop's shortcut dialog, or use the New room button." },
};
const ESTIMATE = "A count is the most NPCs of a type seen firing in one log second. It drops only after two later seconds with fewer, so kills lower it and silence alone never does. An NPC that never fired is not seen. Kill order is EVE-Cyno's own heuristic from the game data, not a Fenris Creations value. Tier and weather are your pick. Built from one recorded run, so treat the room split as a good guess.";

type Kid = Node | string;
type Seg<T> = { el: HTMLElement; buttons: Array<[T, HTMLElement]> };

const capital = (s: string): string => (s === '' ? s : s[0]!.toUpperCase() + s.slice(1));
/** The three cells of a weather row, from the one string of tables/weather.ts. */
function weatherCells(w: Weather, tier: number | null): [string, string, string] {
  const line = weatherRow(w, tier);
  const parts = line.slice(line.indexOf(': ') + 2).split('; ');
  return [capital(parts[0] ?? ''), parts[1] ?? '', capital((parts[2] ?? '').replace(/^deal: /, ''))];
}
const num1 = (x: number): string => String(Math.round(x * 10) / 10);
const grouped = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

export class MainView {
  private readonly stateChip: HTMLElement;
  private readonly logChip: HTMLElement;
  private readonly visible: HTMLInputElement;
  private readonly auto: HTMLInputElement;
  private readonly numbers = new Map<NumberField, HTMLInputElement>();
  private readonly tier: Seg<number>;
  private readonly weather: Seg<Weather | null>;
  private readonly anchor: Seg<Anchor>;
  private readonly density: Seg<Density>;
  private readonly moveBtn: HTMLButtonElement;
  private readonly moveHelp: HTMLElement;
  private readonly opacity: HTMLInputElement;
  private readonly opacityVal: HTMLElement;
  private readonly tierName: HTMLElement;
  private readonly weatherCells: HTMLElement[][] = [];
  private readonly weatherRows: HTMLElement[] = [];
  private readonly newRoom: HTMLButtonElement;
  private readonly chordCtl: HTMLElement;
  private readonly chordField: HTMLElement;
  private chordChip: HTMLElement | null = null;
  private chordHelp: HTMLElement | null = null;
  /** What the control row shows now: the chord and whether it waits for keys; rebuilt only when it changes. */
  private chordDrawn: string | null = null;
  private recording_ = false;
  /** The result the chip and help show; undefined: nothing drawn yet or the row was rebuilt. */
  private hotkeyShown: HotkeyState | null | undefined = undefined;
  private readonly detail: HTMLElement;
  private readonly detailSection: HTMLElement;
  private readonly detailLede: HTMLElement;
  private fams: HTMLElement | null = null;
  private detailSig = '';
  private notesSig = '';
  private last: ViewState | null = null;
  /** The attribute values render set last, per element: an unchanged one is not set again. */
  private readonly attrs = new WeakMap<Element, Map<string, string>>();

  constructor(private readonly doc: Document, private readonly root: HTMLElement, private readonly act: Actions) {
    this.stateChip = this.span('ab-chip', 'Overlay on', 'state-chip'); this.stateChip.setAttribute('data-s', 'on');
    this.logChip = this.span('ab-chip', 'Game log found', 'log-chip'); this.logChip.setAttribute('data-s', 'on');
    const bar = this.div('ab-bar', this.span('ab-title', 'Abyss Overlay'), this.stateChip, this.logChip);

    // Your run
    this.tier = this.seg('Tier', 'tier', [0, 1, 2, 3, 4, 5, 6].map((n): [number, string] => [n, String(n)]), (n) => { this.act.tier(this.last?.settings.tier === n ? null : n); });
    this.tier.buttons.forEach(([n, b]) => { b.setAttribute('title', TIER_NAMES[n] ?? ''); });
    this.tierName = this.span('ab-unit', 'not set', 'tier-name');
    this.weather = this.seg('Weather', 'weather', WEATHER_PICK, (w) => { this.act.weather(w); });
    const wt = this.div('ab-tbl ab-wt', this.head(WEATHER_HEAD));
    wt.setAttribute('data-t', 'weather-table'); wt.setAttribute('role', 'list');
    for (const w of WEATHER_ROWS) {
      const cells = [this.span('ab-nm', capital(w)), this.span('', ''), this.span('', ''), this.span('', '')];
      const row = this.div('ab-tr', ...cells);
      row.setAttribute('role', 'listitem'); row.setAttribute('data-t', 'weather-row');
      this.weatherCells.push(cells); this.weatherRows.push(row);
      wt.appendChild(row);
    }
    const sec1 = this.section('Your run',
      this.el('p', 'ab-lede', 'The game log does not say which filament you used. Pick the tier and the weather; the overlay uses them for its weather line.'),
      this.field('Tier', '0 Tranquil to 6 Cataclysmic.', this.tier.el, this.tierName),
      this.field('Weather', "The effect named in the site's description.", this.weather.el), wt);

    // Rooms
    this.newRoom = this.doc.createElement('button') as HTMLButtonElement;
    this.newRoom.setAttribute('class', 'ab-btn'); this.newRoom.setAttribute('type', 'button'); this.newRoom.setAttribute('data-primary', ''); this.newRoom.setAttribute('data-t', 'new-room');
    this.newRoom.appendChild(this.icon('ab-i-room')); this.newRoom.appendChild(this.doc.createTextNode('New room'));
    this.newRoom.addEventListener('click', () => { this.act.newRoom(); });
    this.chordCtl = this.div('ab-ctl');
    this.chordField = this.div('ab-field', this.span('ab-lbl', 'Hotkey', undefined, this.span('ab-help', 'Starts the next room in this overlay. Nothing is sent to the game.')), this.chordCtl);
    // A chord is recorded from the keys pressed: capturing listeners see the key before the page does, and a click elsewhere or the window
    // losing focus ends the wait.
    doc.addEventListener('keydown', (e) => { this.onKey(e as KeyboardEvent); }, true);
    doc.addEventListener('click', (e) => { this.onClick(e); }, true);
    doc.defaultView?.addEventListener('blur', () => { this.cancelRecording(); });
    const gap = this.num('gapS', 'Pause before a new room in seconds', 'gap'); gap.setAttribute('inputmode', 'numeric');
    this.auto = this.input('checkbox', 'auto-rooms');
    this.auto.addEventListener('change', () => { this.act.autoRooms(this.auto.checked); });
    const sec2 = this.section('Rooms',
      this.el('p', 'ab-lede', "A room starts when an NPC type that was not in the last room fires after a pause. A run has three rooms and lasts at most 20 minutes; a fourth room starts a new run at room 1. The overlay shows one client's room."),
      this.field('New room', 'Use it when a room did not split on its own, for example two rooms with the same NPCs. After room 3 it starts a new run at room 1.', this.newRoom),
      this.chordField,
      this.field('Pause before a new room', '6 to 60 s, default 15. The longest pause inside a room seen so far was 5 s; the gaps between rooms were 36 and 61 s.', gap, this.unitText('s')),
      this.field('Split rooms by itself', 'Off: only New room and the hotkey start a room.', this.el('label', 'ab-sw', this.auto, this.el('i', ''), this.el('b', '', 'Start rooms automatically'))));

    // Overlay window
    this.visible = this.input('checkbox', 'toggle-visible');
    this.visible.addEventListener('change', () => { this.act.visible(this.visible.checked); });
    this.anchor = this.seg('Anchor', 'anchor', ANCHORS, (a) => { this.act.anchor(a); });
    this.density = this.seg('Density', 'density', DENSITIES, (d) => { this.act.density(d); });
    this.moveHelp = this.span('ab-help', MOVE_HELP);
    this.moveBtn = this.button('Move overlay', 'move-overlay');
    this.moveBtn.setAttribute('aria-pressed', 'false');
    this.moveBtn.addEventListener('click', () => { this.act.move(); });
    this.opacity = this.input('range', 'opacity');
    this.opacity.setAttribute('class', 'ab-rng');
    const [olo, ohi] = SETTINGS_LIMITS.opacity;
    this.opacity.setAttribute('min', String(olo)); this.opacity.setAttribute('max', String(ohi)); this.opacity.setAttribute('step', '1');
    this.opacity.setAttribute('value', '100'); this.opacity.setAttribute('aria-label', 'Opacity');
    this.opacity.value = '100';
    this.opacity.addEventListener('input', () => { const v = Number(this.opacity.value); if (Number.isFinite(v)) this.act.opacity(v); });
    this.opacityVal = this.span('ab-unit', '100 %', 'opacity-val');
    const sec3 = this.section('Overlay window',
      this.field('Visible', 'An always-on-top list, click-through, display only.', this.el('label', 'ab-sw', this.visible, this.el('i', ''), this.el('b', '', 'Show the overlay'))),
      this.field('Position', 'Screen corner, then the offset from it.', this.anchor.el),
      this.field('Offset', null, this.num('offsetX', 'Offset X', 'offset-x'), this.unitText('px'), this.num('offsetY', 'Offset Y', 'offset-y'), this.unitText('px')),
      this.div('ab-field', this.span('ab-lbl', 'Move', undefined, this.moveHelp), this.div('ab-ctl', this.moveBtn)),
      this.field('Size', '340 to 560 px. The height follows the number of rows.', this.num('widthPx', 'Width in pixels', 'width-px'), this.unitText('px wide')),
      this.field('Opacity', '20 to 100 %. The panel background lets the game show through; text, bars and borders stay solid.', this.opacity, this.opacityVal),
      this.field('Density', null, this.density.el));

    // Current room
    const legend = this.el('dl', 'ab-key');
    legend.setAttribute('data-t', 'chip-legend'); legend.setAttribute('aria-label', 'EWAR chips on the overlay');
    for (const k of CHIP_ORDER) {
      const [label, text] = LEGEND[k]!;
      const ew = this.span('ab-ew', label); ew.setAttribute('data-k', k);
      legend.appendChild(this.el('div', '', this.el('dt', '', ew), this.el('dd', '', text)));
    }
    this.detail = this.div('ab-tbl', null);
    this.detail.setAttribute('data-t', 'room-detail'); this.detail.setAttribute('role', 'list');
    this.detailLede = this.el('p', 'ab-lede', DETAIL_LEDE);
    this.detailSection = this.section('Current room', this.detailLede, legend, this.detail);

    // About the numbers
    const estimate = this.div('ab-note', this.icon('ab-i-info'), this.span('', null, undefined, this.el('b', '', 'Lower bound.'), ` ${ESTIMATE}`));
    estimate.setAttribute('data-t', 'estimate-note');
    const priv = this.div('ab-priv', this.icon('ab-i-lock'), this.span('', 'The plugin reads your game log and sends nothing anywhere. It keeps no log lines: only these settings are stored.'));
    priv.setAttribute('data-t', 'privacy');
    const names = this.div('ab-note', this.icon('ab-i-info'), this.span('', NAMES_NOTE));
    names.setAttribute('data-t', 'names-note');
    const no = this.el('ul', 'ab-no', this.el('li', '', 'No screen reading.'), this.el('li', '', 'No input to the game: it only displays.'), this.el('li', '', 'No sounds or notifications.'));
    no.setAttribute('data-t', 'limits'); no.setAttribute('aria-label', 'What it does not do');
    const attr = this.el('p', 'ab-attr', 'Weather and family texts are adapted from the EVE University Wiki (', this.src(WIKI_URL), '), licensed CC BY-SA 4.0 (', this.src(LICENCE_URL), ').');
    attr.setAttribute('data-t', 'attribution');
    const sec5 = this.section('About the numbers', estimate, priv, names, no, attr);

    // Abyss community: static text, drawn once (render() does not touch it); the addresses are plain text, no link and no handler.
    const fams = this.div('ab-fams', ...COMMUNITY_CREATORS.map((c) => {
      const fam = this.div('ab-fam', this.el('b', 'ab-fam-h', c.name), this.span('', c.about),
        ...c.lines.map((l) => l.lead === null ? this.src(l.url) : this.span('', l.lead, undefined, this.src(l.url))));
      fam.setAttribute('data-t', 'creator');
      return fam;
    }));
    fams.setAttribute('data-t', 'creators');
    const cnote = this.el('p', 'ab-attr', COMMUNITY_NOTE);
    cnote.setAttribute('data-t', 'community-note');
    const sec6 = this.section('Abyss community', this.el('p', 'ab-lede', COMMUNITY_LEDE), fams, cnote);
    sec6.setAttribute('data-t', 'community'); sec6.setAttribute('aria-label', 'Abyss community');

    const body = this.div('ab-body', sec3, sec1, sec2, this.detailSection, sec5, sec6);
    const foot = this.el('footer', 'ab-legal', FC_NOTICE);
    foot.setAttribute('role', 'contentinfo'); foot.setAttribute('data-t', 'fc-notice');
    this.root.appendChild(bar); this.root.appendChild(body); this.root.appendChild(foot);
  }

  /** `data-scheme` of the page (the board's theme line). */
  setScheme(s: Scheme): void { this.root.setAttribute('data-scheme', s); }

  /** Draws the state: values and texts in place; the room detail and the family notes only when they changed. */
  render(s: ViewState): void {
    this.last = s;
    const st = s.settings;
    this.setText(this.stateChip, s.overlay === 'on' ? 'Overlay on' : s.overlay === 'off' ? 'Overlay off' : 'Overlay not available');
    this.attr(this.stateChip, 'data-s', s.overlay === 'on' ? 'on' : 'warn');
    this.setText(this.logChip, s.logFound ? 'Game log found' : 'No game log found');
    this.attr(this.logChip, 'data-s', s.logFound ? 'on' : 'warn');
    this.visible.checked = st.visible;
    this.auto.checked = st.autoRooms;
    for (const [f, input] of this.numbers) if (this.doc.activeElement !== input && input.value !== String(st[f])) input.value = String(st[f]);
    this.press(this.tier, st.tier); this.press(this.weather, st.weather); this.press(this.anchor, st.anchor); this.press(this.density, st.density);
    this.setText(this.tierName, st.tier === null ? 'not set' : (TIER_NAMES[st.tier] ?? 'not set'));
    WEATHER_ROWS.forEach((w, i) => {
      const c = weatherCells(w, st.tier);
      for (let k = 0; k < 3; k++) this.setText(this.weatherCells[i]![k + 1]!, c[k]!);
      this.flag(this.weatherRows[i]!, 'aria-current', st.weather === w);
    });
    this.newRoom.disabled = !s.canNewRoom;
    const op = String(st.opacity);
    if (this.doc.activeElement !== this.opacity && this.opacity.value !== op) this.opacity.value = op;
    this.setText(this.opacityVal, `${op} %`);
    this.moveBtn.disabled = s.overlay !== 'on';
    this.attr(this.moveBtn, 'aria-pressed', s.moving ? 'true' : 'false');
    this.setText(this.moveBtn, s.moving ? 'Done moving' : 'Move overlay');
    this.setText(this.moveHelp, s.moveError === true ? MOVE_ERROR : MOVE_HELP);
    const un = s.unknownNpc ?? 0;
    this.setText(this.detailLede, un > 0 ? `${DETAIL_LEDE} ${String(un)} ${un === 1 ? 'line came' : 'lines came'} from NPCs this version does not know.` : DETAIL_LEDE);
    this.renderChord(st.chord);
    this.renderHotkey(st.chord === '' ? null : s.hotkey);
    this.renderDetail(s);
  }

  /** Puts the stored values back into the number fields (after a bad edit). */
  restoreNumbers(): void {
    if (this.last === null) return;
    for (const [f, input] of this.numbers) input.value = String(this.last.settings[f]);
  }

  // ---- recording the chord ---------------------------------------------------------------------------------------------------

  /** True while the chord waits for its keys: the page ignores the registered hotkey then. */
  get recording(): boolean { return this.recording_; }

  private startRecording(): void { if (!this.recording_) { this.recording_ = true; this.redrawChord(); this.act.recording(true); } }
  private cancelRecording(refocus = false): void {
    if (!this.recording_) return;
    this.recording_ = false; this.redrawChord(); this.act.recording(false);
    if (refocus) this.focusRecord();
  }
  /** The focus goes back to the Record or Change button (the row was rebuilt, so it is looked up again). */
  private focusRecord(): void { (this.chordCtl.querySelectorAll('[data-t="chord-record"]')[0] as HTMLElement | undefined)?.focus(); }
  private redrawChord(): void {
    if (this.last === null) return;
    this.renderChord(this.last.settings.chord);
    this.renderHotkey(this.last.settings.chord === '' ? null : this.last.hotkey);
  }
  private onKey(e: KeyboardEvent): void {
    if (!this.recording_) return;
    e.preventDefault(); e.stopPropagation();
    if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) { this.cancelRecording(true); return; }
    // An F key can arrive with an empty code: its name is then the key.
    const chord = captureChord({ key: e.key, code: e.code !== '' && typeof e.code === 'string' ? e.code : /^F([1-9]|1[0-9]|2[0-4])$/.test(e.key) ? e.key : '', ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, metaKey: e.metaKey, repeat: e.repeat });
    if (chord === null) return; // a modifier alone, auto-repeat, Meta or a key outside the grammar: keep waiting
    this.recording_ = false;
    this.redrawChord();
    this.act.chord(chord);
    this.focusRecord();
  }
  private onClick(e: Event): void {
    if (!this.recording_) return;
    const t = (e.target as Element | null)?.getAttribute?.('data-t') ?? '';
    if (t === 'chord-record' || t === 'chord-capture') return;
    this.cancelRecording();
  }

  /** The control row: waiting for keys, the chord with its remove button and Change, or None and Record. The result chip follows (renderHotkey). */
  private renderChord(chord: string): void {
    const sig = `${chord}|${this.recording_ ? 'rec' : ''}`;
    if (this.chordDrawn === sig) return;
    this.chordDrawn = sig;
    // The rebuild drops the chip with the rest of the row and the help line goes with it; renderHotkey draws them again.
    this.chordChip = null;
    if (this.chordHelp !== null) { this.chordField.removeChild(this.chordHelp); this.chordHelp = null; }
    this.hotkeyShown = undefined;
    while (this.chordCtl.firstChild !== null) this.chordCtl.removeChild(this.chordCtl.firstChild);
    if (this.recording_) {
      const cap = this.span('ab-chord', 'Press a key combination. Esc cancels.', 'chord-capture');
      cap.setAttribute('data-state', 'recording'); cap.setAttribute('role', 'status');
      this.chordCtl.appendChild(cap);
      return;
    }
    const rec = this.button(chord === '' ? 'Record' : 'Change', 'chord-record');
    rec.addEventListener('click', () => { this.startRecording(); });
    if (chord === '') this.chordCtl.append(this.span('ab-none', 'None'), rec);
    else {
      const x = this.el('button', 'ab-x', '\u00d7');
      x.setAttribute('type', 'button'); x.setAttribute('data-t', 'chord-remove'); x.setAttribute('aria-label', `Remove ${chord}`);
      x.addEventListener('click', () => { this.act.chord(''); });
      this.chordCtl.append(this.span('ab-chord', chord, 'chord', x), rec);
    }
  }

  // ---- the hotkey result -----------------------------------------------------------------------------------------------------

  private renderHotkey(h: HotkeyState | null): void {
    if (h === this.hotkeyShown) return;
    this.hotkeyShown = h;
    if (this.chordChip !== null) { this.chordCtl.removeChild(this.chordChip); this.chordChip = null; }
    if (this.chordHelp !== null) { this.chordField.removeChild(this.chordHelp); this.chordHelp = null; }
    if (h === null || this.recording_) return;
    const t = HOTKEY[h];
    const chip = this.span('ab-chip', t.chip, 'chord-state');
    chip.setAttribute('data-s', h === 'ok' ? 'on' : 'warn'); chip.setAttribute('data-r', h);
    this.chordCtl.appendChild(chip); this.chordChip = chip;
    if (t.help !== null) {
      const help = this.span('ab-help ab-help-row', t.help, 'chord-help');
      this.chordField.appendChild(help); this.chordHelp = help;
    }
  }

  // ---- the room detail -------------------------------------------------------------------------------------------------------

  private renderDetail(s: ViewState): void {
    const sig = JSON.stringify(s.detail);
    if (sig !== this.detailSig) {
      this.detailSig = sig;
      while (this.detail.firstChild !== null) this.detail.removeChild(this.detail.firstChild);
      if (s.detail === null || s.detail.length === 0) {
        if (s.detail === null) {
          const empty = this.div('ab-lede', 'No room yet. A room shows here with its types, their weak resists and a note per family.');
          empty.setAttribute('data-t', 'detail-empty');
          this.detail.appendChild(empty);
        }
      } else {
        const head = this.head(DETAIL_HEAD); head.setAttribute('class', 'ab-tr ab-dtr');
        this.detail.appendChild(head);
        for (const r of s.detail) this.detail.appendChild(this.detailRow(r));
      }
    }
    const nsig = JSON.stringify(s.notes);
    if (nsig === this.notesSig) return;
    this.notesSig = nsig;
    if (this.fams !== null) { this.detailSection.removeChild(this.fams); this.fams = null; }
    if (s.notes.length === 0) return;
    const f = this.div('ab-fams', this.span('ab-cap', 'Family notes ', undefined, this.span('ab-tag', 'CC BY-SA 4.0')));
    f.setAttribute('data-t', 'family-notes');
    for (const n of s.notes) {
      const src = this.span('ab-src', `EVE University Wiki, Abyssal Deadspace, ${n.url}`, 'family-src');
      const note = this.div('ab-fam', this.el('b', 'ab-fam-h', n.family), this.span('', n.text), src);
      note.setAttribute('data-t', 'family-note');
      f.appendChild(note);
    }
    this.detailSection.appendChild(f); this.fams = f;
  }

  private detailRow(r: DetailRow): HTMLElement {
    // The band colour is the [data-band] rule of main.html, not a style on the element.
    const band = this.span('ab-bd', null, 'band', this.icon(`ab-i-${r.band.key}`), this.span('', r.band.word));
    band.setAttribute('data-band', r.band.key);
    const res = this.span('ab-res', null, 'resists', this.span('ab-res-l', r.layer));
    res.setAttribute('aria-label', `${r.layer} resists, ${grouped(r.hp)} HP`);
    for (const t of RESIST_TYPES) {
      const c = this.span('', `${RESIST_ABBR[t]} ${num1(r.resists[t])}`);
      c.setAttribute('data-res', t);
      if (r.weak === t) c.setAttribute('data-weak', '1');
      res.appendChild(c);
    }
    if (r.weak === null) res.appendChild(this.span('ab-even', 'even resists', 'even'));
    const row = this.div('ab-tr ab-dtr', this.span('ab-nm', r.name, undefined, this.span('ab-tag', r.countText)), band, this.span('', r.deals), res);
    row.setAttribute('role', 'listitem'); row.setAttribute('data-t', 'detail-row');
    return row;
  }

  // ---- building blocks -------------------------------------------------------------------------------------------------------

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
  /** A span with text (`text` null: none; an empty text still has its text node, so setText can fill it), an optional data-t and more children. */
  private span(cls: string, text: string | null, t?: string, ...more: Array<Kid | null>): HTMLElement {
    const e = this.el('span', cls, text);
    if (t !== undefined) e.setAttribute('data-t', t);
    this.kids(e, more);
    return e;
  }
  /** A source or licence address as plain text: a plugin page cannot open a link, so it is written out and can be selected. */
  private src(url: string): HTMLElement { return this.el('span', 'ab-src', url); }
  private button(text: string, t: string): HTMLButtonElement {
    const b = this.doc.createElement('button') as HTMLButtonElement;
    b.setAttribute('class', 'ab-btn'); b.setAttribute('type', 'button'); b.setAttribute('data-t', t);
    b.appendChild(this.doc.createTextNode(text));
    return b;
  }
  private unitText(text: string): HTMLElement { return this.span('ab-unit', text); }
  private icon(id: string): HTMLElement {
    const svg = this.doc.createElementNS(SVG, 'svg') as unknown as HTMLElement;
    svg.setAttribute('class', 'ab-ico'); svg.setAttribute('aria-hidden', 'true');
    const use = this.doc.createElementNS(SVG, 'use');
    use.setAttribute('href', `#${id}`);
    svg.appendChild(use);
    return svg;
  }
  private head(cells: readonly string[]): HTMLElement {
    const h = this.div('ab-tr', ...cells.map((c) => this.span('', c)));
    h.setAttribute('data-head', ''); h.setAttribute('aria-hidden', 'true');
    return h;
  }
  private section(title: string, ...kids: HTMLElement[]): HTMLElement { return this.el('section', 'ab-sec', this.el('h3', 'ab-h', title), ...kids); }
  private field(label: string, help: string | null, ...ctl: HTMLElement[]): HTMLElement {
    return this.div('ab-field', this.span('ab-lbl', label, undefined, help === null ? null : this.span('ab-help', help)), this.div('ab-ctl', ...ctl));
  }
  private input(type: string, t: string): HTMLInputElement {
    const i = this.doc.createElement('input') as HTMLInputElement;
    i.setAttribute('type', type); i.setAttribute('data-t', t);
    return i;
  }
  private num(field: NumberField, aria: string, t: string): HTMLInputElement {
    const i = this.input('number', t);
    i.setAttribute('class', 'ab-num'); i.setAttribute('aria-label', aria);
    const [lo, hi] = SETTINGS_LIMITS[field];
    if (field === 'widthPx' || field === 'gapS') { i.setAttribute('min', String(lo)); i.setAttribute('max', String(hi)); }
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
  private seg<T>(aria: string, t: string, items: ReadonlyArray<[T, string]>, pick: (v: T) => void): Seg<T> {
    const el = this.doc.createElement('span');
    el.setAttribute('class', 'ab-seg'); el.setAttribute('role', 'group'); el.setAttribute('aria-label', aria); el.setAttribute('data-t', t);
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
  private press<T>(s: Seg<T>, v: T | null): void {
    for (const [k, b] of s.buttons) this.attr(b, 'aria-pressed', k === v ? 'true' : 'false');
  }
  /** `name="true"` while `on`, no attribute otherwise. */
  private flag(e: Element, name: string, on: boolean): void {
    if (on) { this.attr(e, name, 'true'); return; }
    const m = this.attrs.get(e);
    if (m !== undefined && m.delete(name)) e.removeAttribute(name);
  }
  private attr(e: Element, name: string, v: string): void {
    let m = this.attrs.get(e);
    if (m === undefined) { m = new Map(); this.attrs.set(e, m); }
    if (m.get(name) === v) return;
    m.set(name, v);
    e.setAttribute(name, v);
  }
}
