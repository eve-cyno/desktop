// The settings view: the only view of the plugin, drawn into #mc-root of main.html. Glue only: markup, classes, data-t hooks and states are the design board's
// (design/plugin-multiclient-settings-*), the choices are in app/ and logic/. Every control is a function of the Store's profile, so a redraw after any change
// is safe; the focus is put back on the control it was on.
//
// Deviations from the board, on purpose: (1) the "Include login windows" row of a cycle group is omitted - the field is dead (logins stay outside cycle groups, the
// login chord rotates them) and a control that does nothing is not shipped; (2) the texts that name a wrong path ("EVE-Cyno Settings → Multi-client", "Allow it in Settings → Plugins") are corrected, see settingstext.ts;
// (3) a storage problem (nothing could be read) uses the profile line with the state "invalid" and the code "unread", plus a Retry button without a hook.
// Statuses: (4) the board's data-t hooks are all written (its hook list names them since 2026-10-31). (5) A Notify row of a hidden chip is disabled with the board's disabled-row pattern and says "Notify needs the status shown." (title and hidden text;
// the board has no such state). (6) STATUS_STORED: a newer or unreadable stored status document disables the section and shows a line the board does not have.
// (7) The mute switch is disabled without the Game events permission and while that document is read only.
// Status looks (board 2026-11-03): (8) the Status look row is disabled without the Game events permission with its own sentence (the board draws only the Show statuses off state).
import type { FilesNamespace, ThemeInfo } from '@eve-cyno/plugin-api';
import type { MainApp } from '../app/app.js';
import { cleanProfileName } from '../app/store.js';
import { LIMITS, OUTLINE_DEFAULT, PLACEHOLDER_DEFAULT } from '../logic/limits.js';
import { captureChord, SUGGESTED } from '../logic/hotkeys.js';
import { newProfileId } from '../logic/profile.js';
import { effectiveOrder, forget, hostKeysOf, resetOrder, rowsOf, setChords, setOrder, shownList, type Row } from '../logic/linked.js';
import { OTHER_COPY, POSITIONS_COPY, RELEASE_COPY, releaseState, type ReleaseState, APP_NOTE, GROUPS_SUB, REGIONS_COPY, SELECTION_COPY, UNDO_NOTE, regionDocked, regionFault, regionFitText, regionsLimit, selectionText, undoRowText, HOSTGROUPS, LEGAL, LOOK_COPY, backupLine, chordIndexOf, hotkeyLines, labelAnchorOf, NOFILES, profileLine, STATUS_CHIP_SUB, STATUS_COPY, STATUS_HOLD, STATUS_NOTIFY, STATUS_STORED, holdIdOf, holdNumber, isHoldNumber, statusNumber, type BackupLine, type HotkeyLine, type Icon, type ProfileLineState, type StatusNumber } from '../logic/settingstext.js';
import { STATUS_LIMITS, type StatusSettings } from '../logic/statussettings.js';
import { chipIcon, chipTitle, chipWord } from '../logic/statustext.js';
import { exportDocWithReport, importDoc } from '../logic/transfer.js';
import type { Anchor9, CharKey, LinkedOverride, Profile, Rect, StatusLook, WindowLite } from '../logic/types.js';
import { themeVars } from '../logic/overlayview.js';
import { CHIP_ORDER, HOLD_IDS, VERIFIED } from '../vendor/gamelog-state/index.js';
import type { ChipId, HoldId } from '../vendor/gamelog-state/index.js';
import { realTimers, type Timers } from '../app/visibility.js';

// What this view writes, for the board parity test (test/design.test.ts): nothing outside these lists may appear in the markup.
const CLASSES = ['mc-add', 'mc-anchor', 'mc-badge', 'mc-bar', 'mc-barres', 'mc-body', 'mc-btn', 'mc-c-center', 'mc-c-chords', 'mc-chord', 'mc-chords', 'mc-cname', 'mc-colcell', 'mc-color', 'mc-confirm', 'mc-ctl', 'mc-danger', 'mc-dot', 'mc-drop', 'mc-empty', 'mc-empty-flush', 'mc-empty-line', 'mc-full', 'mc-geo', 'mc-grp', 'mc-grp-b', 'mc-grp-h', 'mc-handle', 'mc-help', 'mc-hex', 'mc-hkrow', 'mc-ic', 'mc-ico', 'mc-inp', 'mc-lbl', 'mc-lbl-inline', 'mc-legal', 'mc-look', 'mc-look-band', 'mc-look-d', 'mc-look-name', 'mc-look-opt', 'mc-look-pv', 'mc-look-st', 'mc-look-t', 'mc-look-tag', 'mc-mem', 'mc-memadd', 'mc-map', 'mc-map-d', 'mc-map-r', 'mc-mems', 'mc-mname', 'mc-more', 'mc-none', 'mc-note', 'mc-num', 'mc-pri', 'mc-range', 'mc-res', 'mc-res-sub', 'mc-resl', 'mc-roval', 'mc-row', 'mc-scope', 'mc-sec', 'mc-sec-h', 'mc-sel', 'mc-sh', 'mc-sm', 'mc-sp', 'mc-sr', 'mc-stcell', 'mc-stchip', 'mc-sub', 'mc-sug', 'mc-swatch', 'mc-tbl', 'mc-tblwrap', 'mc-th', 'mc-tog', 'mc-tr', 'mc-tres', 'mc-unit', 'mc-val', 'mc-wide', 'mc-x'];
const HOOKS = ['backup-nofiles', 'backup-res', 'char-chips', 'char-chords', 'char-color', 'char-color-input', 'char-color-reset', 'char-color-set', 'char-hide', 'char-mute', 'char-name', 'char-ph', 'char-ph-color', 'char-row', 'char-skip', 'char-status', 'char-table', 'char-zoom-anchor', 'chars-empty', 'chars-note', 'chip-on', 'chip-row', 'chord', 'chord-capture', 'chord-record', 'chord-remove', 'export', 'extrawait', 'extrawait-row', 'fires-on-press', 'frame-on', 'frame-row-on', 'global-hide-delay', 'global-snap', 'global-zoom', 'global-zoom-factor', 'group', 'group-backward', 'group-delete', 'group-empty', 'group-forward', 'group-members', 'group-name', 'group-new', 'group-suggest', 'groups-empty', 'groups-limit', 'hide-active', 'hide-login', 'hide-unless-eve', 'hk-ctrl-note', 'hk-hide', 'hk-login', 'hk-minall', 'hk-restore', 'hk-undo', 'hk-urgent', 'hl-color', 'hl-on', 'hl-width', 'hold-attack', 'hold-jammed', 'hold-miningStalled', 'hold-miningStopped', 'hold-note', 'hold-repaired', 'hold-row', 'hold-tackled', 'hostgroup-forget', 'hostgroup-gone', 'hostgroup-gone-note', 'hostgroup-members-note', 'hostgroup-members-unknown', 'hostgroup-order-reset', 'hostgroups-empty', 'hostgroups-error', 'hostgroups-full', 'hostgroups-limit', 'hostgroups-nopermission', 'hostgroups-res', 'hostgroups-retry', 'hostgroups-scope', 'hotkey-release', 'hotkey-res', 'import', 'label-anchor', 'label-bg', 'label-bg-opacity', 'label-color', 'label-font', 'label-outline-color', 'label-outline-width', 'label-px', 'label-show', 'layout-off-cancel', 'layout-off-confirm', 'layout-off-ok', 'layout-per-active', 'layout-reset', 'layout-reset-cancel', 'layout-reset-confirm', 'layout-reset-ok', 'lock', 'look', 'look-note', 'look-row', 'member', 'member-add', 'member-down', 'member-drop', 'member-handle', 'member-offline', 'member-remove', 'member-skipped', 'member-up', 'mouse-help', 'notify-attack', 'notify-jammed', 'notify-miningStalled', 'notify-miningStopped', 'notify-note', 'notify-on', 'notify-repaired', 'notify-row', 'notify-row-on', 'notify-tackled', 'opacity', 'other-class', 'other-classes', 'other-noclass', 'other-row', 'other-show', 'ph-all', 'ph-color', 'positions-res', 'positions-restore', 'positions-restore-row', 'positions-save', 'positions-save-row', 'positions-saved', 'profile-accent', 'profile-bar', 'profile-clone', 'profile-delete', 'profile-delete-cancel', 'profile-delete-confirm', 'profile-delete-ok', 'profile-limit', 'profile-name', 'profile-new', 'profile-rename', 'profile-rename-cancel', 'profile-rename-ok', 'profile-res', 'profile-select', 'profile-swatch', 'region', 'region-box', 'region-count', 'region-delete', 'region-empty', 'region-fit', 'region-h', 'region-map', 'region-members', 'region-name', 'region-new', 'region-rect', 'region-res', 'region-w', 'region-x', 'region-y', 'regions-empty', 'regions-limit', 'release-note', 'release-row', 'scope-app', 'sec-backup', 'sec-characters', 'sec-groups', 'sec-hostgroups', 'sec-hotkeys', 'sec-positions', 'sec-regions', 'sec-statuses', 'sec-thumbnails', 'selection-clear', 'selection-count', 'selection-row', 'size-h', 'size-reset', 'size-w', 'status-chip', 'status-detail', 'status-more', 'status-none', 'status-res', 'statuses-nopermission', 'statuses-note', 'statuses-on', 'statuses-row-on', 'thot', 'thot-row', 'tolerance', 'tolerance-row', 'undo', 'undo-note', 'undo-row', 'unverified', 'unverified-row', 'unverified-show', 'zoom-anchor'];
const STATES = ['busy', 'disabled', 'dragging', 'err', 'info', 'invalid', 'name_dup', 'name_empty', 'newer', 'offline', 'ok', 'online', 'overfull', 'partial', 'readonly', 'recording', 'save_failed', 'unavail'];

/** The part of a display the Regions section needs. */
export interface ViewDisplay { bounds: Rect; primary?: boolean }
export interface ViewEve { windows?: { displays(): Promise<ViewDisplay[]>; onDisplaysChanged(h: (d: ViewDisplay[]) => void): void; extraClasses?(): Promise<string[]> }; files?: FilesNamespace; theme?: { get(): Promise<ThemeInfo>; onChanged(h: (t: ThemeInfo) => void): void } }
/** `verified` replaces the vendored VERIFIED map (a test seam: in v1 every chip is verified); `timers` and `now` are the clock of the status tick and of the number debounce. */
export interface ViewDeps { app: MainApp; eve: ViewEve; linux?: boolean; verified?: Readonly<Record<ChipId, boolean>>; timers?: Timers<unknown>; now?: () => number }

type Target = { k: 'grp'; gid: string; d: 'f' | 'b' } | { k: 'lnk'; host: string; d: 'f' | 'b' } | { k: 'act'; key: CharKey } | { k: 'login' } | { k: 'minall' } | { k: 'hide' } | { k: 'urgent' } | { k: 'undo' } | { k: 'restore' };
const ANCHORS9: readonly Anchor9[] = ['tl', 't', 'tr', 'l', 'c', 'r', 'bl', 'b', 'br'];
const ANCHORS6 = ['tl', 't', 'tr', 'bl', 'b', 'br'] as const;
const ANCHOR_NAME: Record<Anchor9, string> = { tl: 'top left', t: 'top', tr: 'top right', l: 'left', c: 'centre', r: 'right', bl: 'bottom left', b: 'bottom', br: 'bottom right' };
const NUMBER_PAUSE_MS = 400; // a typed status number is judged this long after the last key (setStatusSettings writes at once)
const TICK_MS = 1000;
const NOTIFY_IDS = new Set<string>(STATUS_NOTIFY.map((n) => n.id));
const isHoldField = (t: string): t is `hold-${HoldId}` => t.startsWith('hold-') && (HOLD_IDS as readonly string[]).includes(t.slice(5));
const isChipId = (v: unknown): v is ChipId => typeof v === 'string' && (CHIP_ORDER as readonly string[]).includes(v);
const SMALL_SIZE_NOTE = 'Resize one thumbnail with the mouse wheel; it keeps its own size.';
const MOUSE_HELP: [string, string][] = [['Click', 'Show that client'], ['Ctrl+click', 'Minimize that client'], ['Ctrl+Shift+click', 'Return to the last program that was not EVE'], ['Shift+click', 'Skip or include the character when cycling, until the plugin restarts'], ['Shift+right-click', 'Select or deselect the thumbnail (a drag with Shift moves it without snap)'], ['Right-drag', 'Move (Shift: no snap). Dragging a selected thumbnail moves every selected one'], ['Wheel', 'Resize. With a selection, resizes every selected thumbnail by the same factor']];

const esc = (s: unknown): string => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const ico = (n: string): string => `<svg class="mc-ico" aria-hidden="true" focusable="false"><use href="#mc-i-${n}"/></svg>`;
const clamp = (n: number, [lo, hi]: readonly [number, number] | readonly number[]): number => Math.min(Math.max(n, lo), hi);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const codeOf = (e: unknown): string => { const c = (e as { code?: unknown } | null)?.code; return typeof c === 'string' && c !== '' ? c : 'error'; };
const tog = (on: boolean, label: string, t: string, off = false): string => `<button class="mc-tog" type="button" role="switch" aria-checked="${on}" aria-label="${esc(label)}" data-t="${t}"${off ? ' disabled' : ''}></button>`;
/** The caller must pass an escaped label: it is written into aria-label as is. */
const color = (v: string, label: string, t: string, off = false): string => `<label class="mc-color"><input type="color" value="${esc(v)}" aria-label="${label}" data-t="${t}"${off ? ' disabled' : ''}><span class="mc-hex">${esc(v)}</span></label>`;
const ZOOM_ANCHOR_TEXT = Object.fromEntries(ANCHORS9.map((a) => [a, ANCHOR_NAME[a].charAt(0).toUpperCase() + ANCHOR_NAME[a].slice(1)])) as Record<Anchor9, string>;
const PH_ALL_TITLE = 'Colour box instead of live previews is on for every client (Thumbnails, Visibility).';
/** `lead` is written before the disabled state (the 2026-11-17 board puts data-t first), `attrs` after it (the older status boards put data-state first). */
const row = (label: string, sub: string, ctl: string, o: { scope?: boolean; off?: boolean; extra?: string; attrs?: string; lead?: string } = {}): string =>
  `<div class="mc-row"${o.lead ?? ''}${o.off ? ' data-state="disabled"' : ''}${o.attrs ?? ''}><div class="mc-lbl"><b>${label}</b>${o.scope ? '<span class="mc-scope" data-t="scope-app">App setting</span>' : ''}${sub !== '' ? `<span class="mc-sub">${sub}</span>` : ''}</div><div class="mc-ctl">${ctl}</div>${o.extra ?? ''}</div>`;
const chooser = (n: number): string => (n === 1 ? 'character' : 'characters');

function anchorGroup(t: string, label: string, set: readonly Anchor9[], current: Anchor9, off: boolean): string {
  return `<span class="mc-anchor" role="radiogroup" aria-label="${label}" data-t="${t}">${set.map((a) =>
    `<button type="button" role="radio" data-anchor="${a}" aria-checked="${a === current}" tabindex="${a === current ? 0 : -1}" aria-label="${ANCHOR_NAME[a]}"${off ? ' disabled' : ''}></button>`).join('')}</span>`;
}

const LOOKS: readonly StatusLook[] = ['chip', 'strip', 'badges'];
const isLook = (v: unknown): v is StatusLook => typeof v === 'string' && (LOOKS as readonly string[]).includes(v);
/** The fixed preview of a look card (the board's: it does not follow the label settings). */
function lookPreview(look: StatusLook): string {
  const st = (chip: string, sym: string, word: string, corner = ''): string => `<span class="mc-look-st" data-chip="${chip}"${corner !== '' ? ` data-corner="${corner}"` : ''}>${ico(sym)}${word}</span>`;
  const band = (inner: string): string => `<span class="mc-look-band"><span class="mc-look-name">Test Pilot 1</span>${inner}</span>`;
  const inner = look === 'chip' ? band(st('tackled', 'tackle', 'Tackled')) : look === 'strip' ? band(st('tackled', 'tackle', 'Tackled +1')) : `${st('tackled', 'tackle', 'Tackled', 'tl')}${st('miningStopped', 'stop', 'Mining stopped', 'tr')}${band('')}`;
  return `<span class="mc-look-pv" data-look="${look}" aria-hidden="true">${inner}</span>`;
}
/** The Status look row: a radiogroup of three cards (roving tabindex), the board's markup. `off` disables the cards and keeps the choice; `why` is the extra sentence. */
function lookRow(current: StatusLook, off: boolean, why: string): string {
  const cards = LOOKS.map((l) => {
    const o = LOOK_COPY.options[l];
    return `<button class="mc-look-opt" type="button" role="radio" aria-checked="${l === current}" tabindex="${l === current ? 0 : -1}" data-look="${l}"${off ? ' disabled' : ''}>${lookPreview(l)}<span class="mc-look-t">${o.title}${l === 'chip' ? '<span class="mc-look-tag">Default</span>' : ''}</span><span class="mc-look-d">${o.desc}</span></button>`;
  }).join('');
  return `<h3 class="mc-sh">Status</h3><div class="mc-row" data-t="look-row"${off ? ' data-state="disabled"' : ''}><div class="mc-lbl mc-full"><b>${LOOK_COPY.label}</b><span class="mc-sub">${LOOK_COPY.sub}${why}</span></div>`
    + `<div class="mc-look" role="radiogroup" aria-label="${LOOK_COPY.label}" data-t="look">${cards}</div></div><p class="mc-note" data-t="look-note">${LOOK_COPY.note}</p>`;
}

function lineHtml(t: string, state: string, icon: Icon, body: string, attrs = ''): string {
  return `<p class="mc-res" role="status" data-t="${t}"${attrs} data-state="${state}">${ico(icon)}<span>${body}</span></p>`;
}
const hkLine = (l: HotkeyLine): string => lineHtml('hotkey-res', l.state, l.icon, `<b>${esc(l.chord !== '' ? `${l.label}: ${l.chord}` : l.label)}</b> ${esc(l.text)}`, ` data-bid="${esc(l.bid)}"`);

interface Ui {
  rename: boolean; renameVal: string; deleteAsk: boolean; resetAsk: boolean; offAsk: boolean;
  profileMsg: ProfileLineState | null; deleteId: string | null; rec: Target | null; backup: BackupLine | null; busy: boolean;
  /** What was typed in the area fields of a region and was refused (not on one display, or not a valid area), by region id: drawn until the next accepted edit. */
  regionDraft: Record<string, { rect: Rect; kind: 'display' | 'shape' }>;
}
/** A linked group as last drawn: what an action on it is bound to (like gids/mkeys for own groups). */
interface LView { host: string; name: string; state: 'live' | 'dormant' | 'unread'; entry?: LinkedOverride; rows: Row[]; hostKeys: CharKey[]; locked: boolean }
type FocusKey = { t: string; i: number; bid: string | null; gid: string | null; anchor: string | null; start: number | null; end: number | null };

export class SettingsView {
  private ui: Ui = { rename: false, renameVal: '', deleteAsk: false, deleteId: null, resetAsk: false, offAsk: false, profileMsg: null, rec: null, backup: null, busy: false, regionDraft: {} };
  private q: Promise<unknown> = Promise.resolve();
  private dirty = false;
  private stamp = 0; // changes with every store event: the export text prepared for an older stamp is stale
  private prepared: { stamp: number; text: string; omitted: { profiles: number; layouts: number; capped: number }; left: number } | null = null;
  private preparing: Promise<void> | null = null;
  private chars: { key: CharKey; name: string; online: boolean; characterId?: number }[] = [];
  private groupChars: { key: CharKey; name: string }[] = [];
  private pending: (() => HTMLElement | null) | null = null; // where the focus goes after the next draw
  private drag: { gid: string; region?: true; host?: string; key: string; from: number; li: HTMLElement; drop: HTMLElement; to: number } | null = null;
  private theme: ThemeInfo | null = null;
  private sig = '';
  private rel: ReleaseState = { on: false, disabled: false, note: '', press: new Set() }; // the switch, its line and the chords that fire on press, from the last render
  private gids: string[] = []; // group ids and member keys as last drawn: an action is bound to these, not to a position that may have moved
  private mkeys: string[][] = [];
  private lview: LView[] = []; // the linked groups as last drawn, after the own groups in the page
  private hostMore = { shownLive: 0, liveTotal: 0, hidden: 0 };
  private readonly timers: Timers<unknown>;
  private draft: Partial<Record<StatusNumber, string>> = {}; // what was typed in a status number field and is not stored (yet, or because it is out of range)
  private numT: Partial<Record<StatusNumber, unknown>> = {};
  private stSig = ''; // what the status cells show, as last drawn (without clocks)
  private stTitles: string[] = [];
  private displays: ViewDisplay[] = []; // sorted left to right, then top to bottom
  private extra: string[] | null = null; // the host's extra window classes, once read
  private rids: string[] = []; // region ids as last drawn
  private rmem: string[][] = []; // the members of each region as last drawn (dock order): an action is bound to these, not to a position that may have moved

  constructor(private root: HTMLElement, private d: ViewDeps) {
    const { app } = d;
    this.timers = d.timers ?? (realTimers as unknown as Timers<unknown>);
    root.addEventListener('click', (e) => this.onClick(e));
    root.addEventListener('change', (e) => this.onChange(e));
    root.addEventListener('input', (e) => this.onInput(e));
    root.addEventListener('keydown', (e) => this.onKeyRoot(e as KeyboardEvent));
    root.addEventListener('pointerdown', (e) => this.onPointerDown(e as PointerEvent));
    root.addEventListener('pointercancel', () => this.cancelDrag());
    root.addEventListener('lostpointercapture', () => this.cancelDrag());
    root.addEventListener('pointerenter', (e) => { if ((e.target as HTMLElement).closest?.('[data-t="export"]')) void this.prepare(); }, true);
    root.addEventListener('focusin', (e) => { if ((e.target as HTMLElement).closest?.('[data-t="export"]')) void this.prepare(); });
    document.addEventListener('keydown', (e) => { const recording = this.ui.rec !== null; this.onKeyCapture(e); if (!recording) this.onKeyUndo(e); }, true);
    document.addEventListener('pointermove', (e) => this.onPointerMove(e));
    document.addEventListener('pointerup', (e) => this.onPointerUp(e));
    document.addEventListener('pointercancel', () => this.cancelDrag());
    // A layout event (every drag of a thumbnail) changes nothing this view shows; the window list changes often, so the view redraws only when what it shows changed.
    app.store.onChange((e) => {
      this.stamp++;
      if (e === 'layout') return;
      if (e === 'profile') { this.ui.deleteAsk = false; this.ui.deleteId = null; this.ui.regionDraft = {}; } // a Delete confirm belongs to the profile it was asked for
      this.schedule();
    });
    app.onChange(() => { const sig = this.shownSig(); if (sig === this.sig) return; this.sig = sig; this.stamp++; this.schedule(); });
    const setDisplays = (list: ViewDisplay[]): void => { this.displays = [...list].sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y); this.schedule(); };
    if (d.eve.windows !== undefined) { void d.eve.windows.displays().then(setDisplays, () => undefined); d.eve.windows.onDisplaysChanged(setDisplays); }
    this.loadExtra();
    app.hotkeys.onResults(() => this.schedule());
    app.hotkeys.onBusy(() => this.schedule());
    if (d.eve.theme !== undefined) {
      void d.eve.theme.get().then((t) => this.applyTheme(t), () => undefined);
      d.eve.theme.onChanged((t) => this.applyTheme(t));
    }
    this.render();
    if (app.status !== null) this.armTick();
  }

  // ---- theme ----------------------------------------------------------------------------------------------------------------------------
  private applyTheme(t: ThemeInfo): void {
    this.theme = t;
    for (const [k, v] of Object.entries(themeVars(t))) document.documentElement.style.setProperty(k, v);
    document.documentElement.style.colorScheme = t.scheme;
    this.schedule();
  }

  // ---- state ----------------------------------------------------------------------------------------------------------------------------
  private get store(): MainApp['store'] { return this.d.app.store; }
  private get p(): Profile { return this.store.profile(); }
  /** The whole view is read only: the stored profile is newer or unreadable, the profile index is unreadable, or nothing could be read. */
  private get readonly(): boolean { const s = this.store.status(); return !this.store.isLoaded() || s.profile !== 'ok' || s.index !== 'ok' || s.error !== null; }
  private nameOf(key: CharKey): string { return this.chars.find((c) => c.key === key)?.name || 'Unknown character'; }

  /** What the app tells the view that is not in the Store: the characters (name, online), the skip set and the app settings. */
  private shownSig(): string { const h = this.d.app.hostGroups; return JSON.stringify([this.d.app.characters(), this.d.app.skippedKeys(), this.d.app.settings(), this.d.app.undoDescription(), this.d.app.positions.signature(), this.d.app.selection(), this.d.app.regions().map((r) => [r.id, this.d.app.regionInfo(r.id)]), h.available ? [h.state(), h.answer()] : null]); }

  private schedule(): void {
    if (this.dirty) return;
    this.dirty = true;
    queueMicrotask(() => { this.dirty = false; this.render(); });
  }

  /** Changes the profile through the Store (validated, written at once; the app registers the hotkeys and tells the overlays). Edits queue up. */
  private edit(fn: (p: Profile) => void, then?: () => Promise<void>): Promise<void> {
    const run = async (): Promise<void> => {
      if (this.readonly) return;
      try {
        await this.store.updateProfile((p) => { fn(p); return p; }); // on the copy taken at the write's turn, behind a name sync in flight
        this.ui.profileMsg = null;
        if (then !== undefined) await then();
      } catch { this.ui.profileMsg = 'save_failed'; }
      this.schedule();
    };
    const r = this.q.then(run, run);
    this.q = r;
    return r;
  }
  private act(fn: () => Promise<unknown>): Promise<void> {
    const run = async (): Promise<void> => {
      try { await fn(); this.ui.profileMsg = null; } catch (e) {
        const c = codeOf(e);
        this.ui.profileMsg = c === 'last' ? 'last' : c === 'name_empty' || c === 'name_dup' ? c : c === 'limit' || c === 'unknown' ? null : 'save_failed';
      }
      this.schedule();
    };
    const r = this.q.then(run, run);
    this.q = r;
    return r;
  }

  // ---- drawing --------------------------------------------------------------------------------------------------------------------------
  private render(): void {
    const fk = this.focusKey();
    const ro = this.readonly;
    this.sig = this.shownSig();
    this.gids = this.p.groups.map((g) => g.id);
    this.rids = this.d.app.regions().map((r) => r.id);
    this.rmem = this.rids.map((id) => this.d.app.regionInfo(id)?.members ?? []);
    this.mkeys = this.p.groups.map((g) => g.members.slice());
    this.chars = this.d.app.characters().sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name) || (a.key < b.key ? -1 : 1));
    this.groupChars = this.chars.map((c) => ({ key: c.key, name: c.name }));
    this.linkedView();
    const lines = hotkeyLines(this.p, this.store.names(), this.d.app.hotkeys.results(), {
      overflow: this.d.app.hotkeys.overflow(), pending: this.d.app.hotkeys.busy(), failedWith: this.d.app.hotkeys.failedWith(), linux: this.d.linux ?? /Linux/.test(navigator.userAgent),
    });
    const by = new Map<string, HotkeyLine>(lines.map((l) => [l.bid, l]));
    this.rel = releaseState(this.p, this.d.app.hotkeys.results(), { pending: this.d.app.hotkeys.busy(), failedWith: this.d.app.hotkeys.failedWith() });
    this.root.setAttribute('data-density', this.theme?.density === 'compact' ? 'compact' : 'normal');
    if (ro) this.root.setAttribute('data-state', 'readonly'); else this.root.removeAttribute('data-state');
    this.root.style.setProperty('--mc-accent', this.p.accent);
    this.root.innerHTML = this.bar() + `<div class="mc-body"${ro ? ' aria-disabled="true" inert' : ''}>${this.thumbnails()}${this.regionsSection()}${this.positionsSection()}${this.characters(by)}${this.groups(by)}${this.hostGroups(by)}${this.statuses()}${this.hotkeys(by)}${this.backup()}</div><footer class="mc-legal" role="contentinfo">${LEGAL}</footer>`;
    this.restoreFocus(fk);
  }

  private bar(): string {
    const p = this.p, s = this.store.status(), ro = this.readonly;
    const profiles = this.store.profiles();
    const lock = !this.store.isLoaded() || s.error !== null || s.index !== 'ok'; // switching and New are safe from a newer or unreadable profile (the way out of it), not from these
    const full = profiles.length >= LIMITS.profiles;
    const head = `<span class="mc-lbl-inline">Profile</span><span class="mc-swatch" data-t="profile-swatch" style="--mc-accent:${esc(p.accent)}" aria-hidden="true"></span>`;
    let msg: ProfileLineState | null = this.ui.profileMsg;
    let extra = '';
    if (s.error !== null) { msg = 'invalid'; extra = ' data-code="unread"'; }
    else if (!this.store.isLoaded()) msg = 'loading';
    else if (s.profile === 'newer') msg = 'newer';
    else if (s.profile === 'invalid' || s.index === 'invalid') msg = 'invalid';
    else if (s.write !== null && msg === null) msg = 'save_failed';
    else if (msg === null && profiles.length <= 1) msg = 'last';
    if (this.ui.rename) {
      const bad = this.store.nameProblem(this.ui.renameVal);
      if (bad !== null) msg = bad;
      const input = `<input class="mc-inp mc-wide" type="text" value="${esc(this.ui.renameVal)}" maxlength="${LIMITS.nameChars}" aria-label="Profile name" data-t="profile-name">`;
      return `<header class="mc-bar" data-t="profile-bar">${head}${input}<button class="mc-btn mc-pri" type="button" data-t="profile-rename-ok"${bad !== null ? ' disabled' : ''}>Save name</button><button class="mc-btn" type="button" data-t="profile-rename-cancel">Cancel</button></header>${this.barRes(msg, extra)}`;
    }
    const select = `<select class="mc-sel" aria-label="Profile" data-t="profile-select"${lock ? ' disabled' : ''}>${profiles.map((x) => `<option value="${esc(x.id)}"${x.id === this.store.activeId() ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`;
    if (this.ui.deleteAsk) {
      return `<header class="mc-bar" data-t="profile-bar">${head}${select}<span class="mc-confirm" data-t="profile-delete-confirm" role="alertdialog" aria-label="Delete profile"><span>Delete "${esc(p.name)}" and its layouts and hotkeys?</span><button class="mc-btn mc-danger" type="button" data-t="profile-delete-ok">${ico('x')}Delete</button><button class="mc-btn" type="button" data-t="profile-delete-cancel">Keep</button></span></header>${this.barRes(msg, extra)}`;
    }
    const b = (t: string, text: string, off: boolean, cls = ''): string => `<button class="mc-btn${cls}" type="button" data-t="${t}"${off ? ' disabled' : ''}>${text}</button>`;
    return `<header class="mc-bar" data-t="profile-bar">${head}${select}${b('profile-new', 'New', lock || full)}${b('profile-clone', 'Clone', ro || full)}${b('profile-rename', 'Rename', ro)}${b('profile-delete', `${ico('x')}Delete`, ro || profiles.length <= 1, ' mc-danger')}<span class="mc-sp"></span>${full ? `<span class="mc-badge" data-t="profile-limit">${LIMITS.profiles} of ${LIMITS.profiles} profiles</span>` : ''}<label class="mc-color"><input type="color" value="${esc(p.accent)}" aria-label="Profile accent" data-t="profile-accent"${ro ? ' disabled' : ''}><span class="mc-hex">${esc(p.accent)}</span></label></header>${this.barRes(msg, extra)}`;
  }
  private barRes(state: ProfileLineState | null, extra: string): string {
    if (state === null) return '';
    const l = profileLine(state);
    const retry = this.store.status().error !== null ? ` <button class="mc-btn mc-sm" type="button">Retry</button>` : '';
    const text = extra !== '' ? `The plugin could not read its saved settings (${esc(this.store.status().error ?? '')}). Nothing is changed until it can.` : esc(l.text);
    return `<div class="mc-barres">${lineHtml('profile-res', l.state, l.icon, text + retry, extra)}</div>`;
  }

  private thumbnails(): string {
    const p = this.p, g = this.d.app.settings();
    const customs = Object.keys(p.sizes).length;
    const size = `<input class="mc-inp mc-num" type="number" inputmode="numeric" value="${p.size.width}" aria-label="Width" data-t="size-w" min="${LIMITS.sizeMin.width}" max="${LIMITS.sizeMax.width}"><span class="mc-unit">×</span><input class="mc-inp mc-num" type="number" inputmode="numeric" value="${p.size.height}" aria-label="Height" data-t="size-h" min="${LIMITS.sizeMin.height}" max="${LIMITS.sizeMax.height}"><span class="mc-unit">px</span><button class="mc-btn mc-sm" type="button" data-t="size-reset"${customs === 0 ? ' disabled' : ''}>Reset ${customs} custom ${customs === 1 ? 'size' : 'sizes'}</button>`;
    const pct = Math.round(p.opacity * 100);
    const range = (v: number, lo: number, hi: number, label: string, t: string, unit: string, off = false): string => `<input class="mc-range" type="range" min="${lo}" max="${hi}" value="${v}" aria-label="${label}" data-t="${t}"${off ? ' disabled' : ''}><span class="mc-val">${v}${unit}</span>`;
    const confirm = (t: string, label: string, text: string, ok: string, okT: string, noT: string): string =>
      `<span class="mc-confirm" data-t="${t}" role="alertdialog" aria-label="${label}"><span>${text}</span><button class="mc-btn mc-danger" type="button" data-t="${okT}">${ico('x')}${ok}</button><button class="mc-btn" type="button" data-t="${noT}">Keep</button></span>`;
    const n = this.store.perActiveCount();
    const ow = p.label.outlineWidth ?? 0;
    const ph = p.placeholder;
    // Strip keeps its band with the name hidden, so the band rows stay enabled; Label colour colours only the name
    const labelOff = !p.label.show && p.look !== 'strip', nameOff = !p.label.show, hlOff = !p.highlight.on, zoomOff = !g.zoomOnHover;
    const layoutCtl = this.ui.offAsk ? confirm('layout-off-confirm', 'Turn off per-character layouts', `Delete the layouts of ${n} ${chooser(n)}?`, 'Turn off', 'layout-off-ok', 'layout-off-cancel') : tog(p.layoutMode === 'perActive', 'Separate layout for each active character', 'layout-per-active');
    const resetCtl = this.ui.resetAsk ? confirm('layout-reset-confirm', 'Reset layout', 'Move every thumbnail back to its starting place?', 'Reset', 'layout-reset-ok', 'layout-reset-cancel') : `<button class="mc-btn" type="button" data-t="layout-reset">Reset layout</button>`;
    const lookOff = this.d.app.status === null || !this.store.statusSettings().show;
    const lookWhy = this.d.app.status === null ? LOOK_COPY.subNoPermission : lookOff ? LOOK_COPY.subOff : '';
    const help = `<details class="mc-help" data-t="mouse-help"><summary>Mouse controls on a thumbnail</summary><dl>${MOUSE_HELP.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl></details>`;
    return `<section class="mc-sec" data-t="sec-thumbnails"><div class="mc-sec-h"><h2>Thumbnails</h2><p>Look and behaviour of the live previews.</p></div>`
      + `<h3 class="mc-sh">Size and position</h3>`
      + row('Thumbnail size', `Width ${LIMITS.sizeMin.width} to ${LIMITS.sizeMax.width}, height ${LIMITS.sizeMin.height} to ${LIMITS.sizeMax.height}. ${SMALL_SIZE_NOTE}`, size)
      + row('Inactive thumbnail opacity', 'The active or hovered thumbnail is always fully visible.', range(pct, 20, 100, 'Inactive thumbnail opacity', 'opacity', '%'))
      + row('Snap to neighbours and screen edges', `Hold Shift while dragging to skip snapping once.${APP_NOTE}`, `<span class="mc-roval" data-t="global-snap">${g.snap ? 'On' : 'Off'}</span>`, { scope: true })
      + row('Zoom on hover', `Enlarge a thumbnail while the pointer is over it.${APP_NOTE}`, `<span class="mc-roval" data-t="global-zoom">${g.zoomOnHover ? 'On' : 'Off'}</span>`, { scope: true })
      + row('Zoom factor', `${LIMITS.zoomFactor[0]} to ${LIMITS.zoomFactor[1]} times the thumbnail size, never larger than the game window.${APP_NOTE}`, `<span class="mc-roval" data-t="global-zoom-factor">${g.zoomFactor}×</span>`, { scope: true })
      + row('Zoom anchor', 'The point of the thumbnail that stays put while it grows.', anchorGroup('zoom-anchor', 'Zoom anchor', ANCHORS9, p.zoomAnchor, zoomOff), { off: zoomOff })
      + row('Lock thumbnail position', 'Stops moving and resizing with the mouse. Clicks still work.', tog(p.locked, 'Lock thumbnail position', 'lock'))
      + `<h3 class="mc-sh">Label</h3>`
      + row('Show character name', `Written in a band above or below each thumbnail. Login windows show "Login 1", "Login 2". A skipped character keeps a band for its marker.${STATUS_COPY.labelHelp}`, tog(p.label.show, 'Show character name', 'label-show'))
      + row('Label position', 'Top puts the band above the picture, bottom below it. The band is outside the picture and never covers it.', anchorGroup('label-anchor', 'Label position', ANCHORS6, labelAnchorOf(p.label.anchor), labelOff), { off: labelOff })
      + row('Label colour', '', color(p.label.color, 'Label colour', 'label-color', nameOff), { off: nameOff })
      + row('Label background', '', color(p.label.bg, 'Label background', 'label-bg', labelOff), { off: labelOff })
      + row('Label background opacity', '0 % makes the band transparent.', range(p.label.bgOpacity, LIMITS.bandOpacity[0], LIMITS.bandOpacity[1], 'Label background opacity', 'label-bg-opacity', '%', labelOff), { off: labelOff })
      + row('Label outline width', '0 to 4 px. 0 draws no outline.', `<input class="mc-inp mc-num" type="number" inputmode="numeric" value="${ow}" aria-label="Label outline width" data-t="label-outline-width" min="0" max="${LIMITS.outlineWidth[1]}"${nameOff ? ' disabled' : ''}><span class="mc-unit">px</span>`, { off: nameOff })
      + row('Label outline colour', '', color(p.label.outlineColor ?? OUTLINE_DEFAULT.color, 'Label outline colour', 'label-outline-color', nameOff || ow === 0), { off: nameOff || ow === 0 })
      + row('Label font', 'A font installed on this computer. Empty uses the default.', `<input class="mc-inp mc-wide" type="text" value="${esc(p.label.font)}" maxlength="64" aria-label="Label font" data-t="label-font"${labelOff ? ' disabled' : ''}>`, { off: labelOff })
      + row('Label size', '8 to 48 px. The band grows with it.', `<input class="mc-inp mc-num" type="number" inputmode="numeric" value="${p.label.px}" aria-label="Label size" data-t="label-px" min="8" max="48"${labelOff ? ' disabled' : ''}><span class="mc-unit">px</span>`, { off: labelOff })
      + lookRow(p.look, lookOff, lookWhy)
      + `<h3 class="mc-sh">Highlight</h3>`
      + row('Highlight the active client', 'A coloured border around the thumbnail of the focused client. The border space stays reserved when this is off.', tog(p.highlight.on, 'Highlight the active client', 'hl-on'))
      + row('Border width', '1 to 6 px.', range(p.highlight.width, 1, 6, 'Border width', 'hl-width', ' px', hlOff), { off: hlOff })
      + row('Border colour', 'Characters can use their own colour in the list below.', color(p.highlight.color, 'Highlight colour', 'hl-color', hlOff), { off: hlOff })
      + `<h3 class="mc-sh">Visibility</h3>`
      + row("Hide the active client's thumbnail", '', tog(p.hide.activeClient, 'Hide the active client thumbnail', 'hide-active'))
      + row('Show only while an EVE client is active', 'All thumbnails hide when another program is in front.', tog(p.hide.onlyWhenEveActive, 'Show only while an EVE client is active', 'hide-unless-eve'))
      + row('Hide delay', `How long thumbnails stay after you leave EVE.${APP_NOTE}`, `<span class="mc-roval" data-t="global-hide-delay">${g.hideDelayMs} ms</span>`, { scope: true })
      + row('Hide login window thumbnails', '', tog(p.hide.login, 'Hide login window thumbnails', 'hide-login'))
      + this.otherRow(p)
      + row('Colour box instead of live previews', 'Saves GPU. Covers login windows too. Name band and highlight stay; clicks, drags and hotkeys work as before.', color(ph?.color ?? PLACEHOLDER_DEFAULT.color, 'Box colour', 'ph-color', !ph?.all) + tog(ph?.all === true, 'Colour box instead of live previews', 'ph-all'))
      + `<h3 class="mc-sh">Layout</h3>`
      + row('Separate layout for each active character', 'Every character you switch to keeps its own arrangement of all thumbnails. Turning this off deletes those layouts.', layoutCtl)
      + row('Reset layout', p.layoutMode === 'perActive' ? 'Resets the layout of the active character only.' : 'Puts the thumbnails of the current layout back in their starting cascade.', resetCtl)
      + this.selectionRow() + this.undoRows() + help + `</section>`;
  }

  /** The Show previews of other programs row: the switch, and while it is on the programs the user listed in the host's settings (read only) or the pointer line. */
  private otherRow(p: Profile): string {
    const on = p.other?.show === true;
    const ex = this.extra;
    const extra = !on || ex === null ? '' : ex.length === 0
      ? `<p class="mc-empty-line mc-full" data-t="other-noclass">${OTHER_COPY.none}</p>`
      : `<div class="mc-full" data-t="other-classes"><span class="mc-sub">${OTHER_COPY.listed}</span> <span class="mc-chords" style="justify-content:flex-start;margin-top:6px">${ex.map((c) => `<span class="mc-badge" data-t="other-class">${esc(c)}</span>`).join('')}</span></div>`;
    return row(OTHER_COPY.label, OTHER_COPY.sub, tog(on, OTHER_COPY.label, 'other-show'), { lead: ' data-t="other-row"', extra });
  }

  /** Reads the user's extra window classes (a plugin that may not get them, or a host without the call, sees none). */
  private loadExtra(): void {
    const f = this.d.eve.windows?.extraClasses;
    if (f === undefined) return;
    void f.call(this.d.eve.windows).then((l) => { this.extra = l.filter((c) => typeof c === 'string'); this.schedule(); }, () => { this.extra = []; this.schedule(); });
  }

  /** The Select thumbnails row: the count of the group selection and a button that clears it. A locked profile selects nothing. */
  private selectionRow(): string {
    const n = this.d.app.selection().length, locked = this.p.locked;
    const sub = locked ? SELECTION_COPY.locked : SELECTION_COPY.sub;
    const badge = `<span class="mc-badge" data-t="selection-count"${!locked && n > 0 ? ' data-state="online"' : ''}>${selectionText(n, locked)}</span>`;
    return row(SELECTION_COPY.label, sub, `${badge}<button class="mc-btn" type="button" data-t="selection-clear"${locked || n === 0 ? ' disabled' : ''}>${SELECTION_COPY.clear}</button>`, { off: locked, lead: ' data-t="selection-row"' });
  }

  /** The Undo row and its hint; the text names the character, the count or the region of the step (MainApp.undoDescription). */
  private undoRows(): string {
    const t = undoRowText(this.d.app.undoDescription());
    return row(esc(t.title), esc(t.sub), `<button class="mc-btn" type="button" data-t="undo"${t.disabled ? ' disabled' : ''}>Undo</button>`, { off: t.disabled, lead: ' data-t="undo-row"' })
      + `<p class="mc-note" data-t="undo-note">${UNDO_NOTE}</p>`;
  }

  /** Ctrl+Z in this page undoes the last edit, unless a text field has focus (it keeps its own undo) or a hotkey is being recorded. The key is Z by its letter, or by its place
   *  (e.code) on a layout whose letter is not Latin. */
  private onKeyUndo(e: KeyboardEvent): void {
    const isZ = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() === 'z' : e.code === 'KeyZ';
    if (this.ui.rec !== null || !isZ || !e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return;
    const el = e.target as (HTMLElement & { type?: string }) | null;
    const tag = el?.tagName ?? '';
    if (tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable === true || (tag === 'INPUT' && !/^(checkbox|radio|range|color|button)$/.test(el?.type ?? 'text'))) return;
    if (this.d.app.undo()) e.preventDefault();
  }

  // ---- regions (board 2026-11-17) --------------------------------------------------------------------------------------------------------------
  /** The Regions section: one card per region (name, area, the members in tile order, an add select), the fit line, the displays mini-map and the limit. */
  /** The name of a docked thumbnail: the character's, "Login N" for a login spot (MainApp.memberName). */
  private memberLabel(key: string): string { return this.d.app.memberName(key) || 'Unknown character'; }

  private regionsSection(): string {
    const app = this.d.app, list = app.regions();
    const ds = this.displays.map((d) => d.bounds);
    const head = `<div class="mc-sec-h"><h2>Regions</h2><p>${REGIONS_COPY.sub}</p></div>`;
    const faultOf = (id: string, rect: Rect): { x: boolean; y: boolean; width: boolean; height: boolean } | 'shape' | null => {
      const d = this.ui.regionDraft[id];
      if (d !== undefined) return d.kind === 'shape' ? 'shape' : regionFault(d.rect, ds) ?? { x: true, y: true, width: true, height: true };
      return regionFault(rect, ds);
    };
    const shown = (r: { id: string; rect: Rect }): Rect => this.ui.regionDraft[r.id]?.rect ?? r.rect;
    const bad = new Set(list.filter((r) => faultOf(r.id, r.rect) !== null).map((r) => r.id));
    const cards = list.map((r) => {
      const info = app.regionInfo(r.id);
      const members = info?.members ?? [];
      const rect = shown(r), fault = faultOf(r.id, r.rect);
      const num = (t: string, label: string, v: number, f: keyof NonNullable<Exclude<typeof fault, 'shape'>>, unit = 'px'): string =>
        `<label><span>${label}</span><input class="mc-inp mc-num" type="number" inputmode="numeric" value="${v}" aria-label="${label}" data-t="${t}"${fault !== null && fault !== 'shape' && fault[f] ? ' aria-invalid="true"' : ''}><span class="mc-unit">${unit}</span></label>`;
      const geo = `<div class="mc-geo" data-t="region-rect">${num('region-x', 'X', rect.x, 'x')}${num('region-y', 'Y', rect.y, 'y')}${num('region-w', 'Width', rect.width, 'width')}${num('region-h', 'Height', rect.height, 'height')}</div>`;
      let line = '';
      if (fault !== null) {
        const w = fault === 'shape' ? REGIONS_COPY.shape : REGIONS_COPY.display;
        line = lineHtml('region-res', 'err', 'bad', `<b>${w.head}</b>${w.text}`);
      } else if (info !== null && members.length > 0 && members.length >= info.capacity) {
        const over = members.length > info.capacity;
        line = `<p class="mc-res" role="status" data-t="region-fit"${over ? ' data-state="overfull"' : ''}>${ico(over ? 'warn' : 'info')}<span>${esc(regionFitText(info.capacity, info.unplaced.map((k) => this.memberLabel(k))))}</span></p>`;
      }
      const mem = members.map((k, i) => {
        const nm = esc(this.memberLabel(k));
        return `<li class="mc-mem" data-t="member"><span class="mc-handle" data-t="member-handle" aria-label="Drag to reorder ${nm}" role="img">${ico('grip')}</span><span class="mc-mname">${nm}</span>`
          + `<button class="mc-btn mc-ic" type="button" data-t="member-up" aria-label="Move ${nm} up"${i === 0 ? ' disabled' : ''}>${ico('up')}</button>`
          + `<button class="mc-btn mc-ic" type="button" data-t="member-down" aria-label="Move ${nm} down"${i === members.length - 1 ? ' disabled' : ''}>${ico('down')}</button>`
          + `<button class="mc-btn mc-ic" type="button" data-t="member-remove" aria-label="Remove ${nm} from the region">${ico('x')}</button></li>`;
      }).join('');
      const free = this.groupChars.filter((c) => !members.includes(c.key) && this.chars.some((x) => x.key === c.key && x.online));
      const add = `<div class="mc-memadd"><select class="mc-sel" aria-label="Add a thumbnail to ${esc(r.name)}" data-t="member-add"${free.length === 0 ? ' disabled' : ''}><option value="">${REGIONS_COPY.add}</option>${free.map((c) => `<option value="${esc(c.key)}">${esc(c.name || 'Unknown character')}</option>`).join('')}</select></div>`;
      return `<div class="mc-grp" data-t="region"><div class="mc-grp-h"><input class="mc-inp" type="text" value="${esc(r.name)}" maxlength="${LIMITS.nameChars}" aria-label="Region name" data-t="region-name"><span class="mc-badge" data-t="region-count">${regionDocked(members.length)}</span><button class="mc-btn mc-danger" type="button" data-t="region-delete">${ico('x')}${REGIONS_COPY.deleteRegion}</button></div>`
        + `<div class="mc-grp-b"><div><h3>${REGIONS_COPY.area}</h3>${geo}${line}</div>`
        + `<div><h3>${REGIONS_COPY.members}</h3>${members.length === 0 ? `<p class="mc-empty-line" data-t="region-empty">${REGIONS_COPY.nothing}</p>` : `<ul class="mc-mems" data-t="region-members">${mem}</ul>`}${add}</div></div></div>`;
    }).join('');
    const body = list.length === 0 ? `<div class="mc-empty mc-empty-flush" data-t="regions-empty">${ico('info')}<div><h3>${REGIONS_COPY.emptyH}</h3><p>${REGIONS_COPY.emptyP}</p></div></div>` : this.regionMap(list, bad, shown) + cards;
    const full = list.length >= LIMITS.regions;
    return `<section class="mc-sec" data-t="sec-regions">${head}${body}<div class="mc-add"><button class="mc-btn" type="button" data-t="region-new"${full ? ' disabled' : ''}>${ico('plus')}${REGIONS_COPY.newRegion}</button><span class="mc-badge" data-t="regions-limit">${regionsLimit(list.length)}</span></div></section>`;
  }

  /** The displays and the regions on them to scale; shown when there is more than one display or more than one region (the board draws it for those). A region that is not fully on one display is dashed red. */
  private regionMap(list: { id: string; name: string; rect: Rect }[], bad: ReadonlySet<string>, shown: (r: { id: string; rect: Rect }) => Rect): string {
    const ds = this.displays.map((d) => d.bounds);
    if (ds.length === 0 || (ds.length < 2 && list.length < 2)) return '';
    const x0 = Math.min(...ds.map((d) => d.x)), y0 = Math.min(...ds.map((d) => d.y));
    const w = Math.max(...ds.map((d) => d.x + d.width)) - x0, h = Math.max(...ds.map((d) => d.y + d.height)) - y0;
    const pc = (v: number, of: number): string => `${((v / of) * 100).toFixed(3)}%`;
    const box = (r: Rect): string => `left:${pc(r.x - x0, w)};top:${pc(r.y - y0, h)};width:${pc(r.width, w)};height:${pc(r.height, h)}`;
    const disp = ds.map((d, i) => `<div class="mc-map-d" style="${box(d)}">Display ${i + 1}</div>`).join('');
    const regs = list.map((r) => `<div class="mc-map-r" data-t="region-box"${bad.has(r.id) ? ' data-state="err"' : ''} style="${box(shown(r))}" title="${esc(r.name)}">${esc(r.name)}</div>`).join('');
    return `<div class="mc-map" data-t="region-map" role="img" aria-label="${REGIONS_COPY.mapLabel}" style="aspect-ratio:${w}/${h}">${disp}${regs}</div>`;
  }

  /** The area of a new region: on the first (primary) display, inset 40 px, as large as fits. */
  private newRegionRect(): Rect {
    const d = (this.displays.find((x) => x.primary === true) ?? this.displays[0])?.bounds;
    if (d === undefined) return { x: 40, y: 40, width: 400, height: 225 };
    const width = Math.max(1, Math.min(400, d.width - 80)), height = Math.max(1, Math.min(225, d.height - 80));
    return { x: d.x + Math.min(40, Math.max(0, d.width - width)), y: d.y + Math.min(40, Math.max(0, d.height - height)), width, height };
  }

  /** A region edit, queued behind the profile edits. A refused rect is kept as typed and drawn with its error line; a refused add or an unreadable store says nothing more. */
  private regionOp(run: () => Promise<{ ok: true } | { ok: false; error: string }>, onErr?: (error: string) => void): void {
    const step = async (): Promise<void> => {
      if (this.readonly) return;
      try {
        const res = await run();
        if (res.ok) this.ui.profileMsg = null; else if (res.error === 'storage') this.ui.profileMsg = 'save_failed'; else onErr?.(res.error);
      } catch { this.ui.profileMsg = 'save_failed'; }
      this.schedule();
    };
    const r = this.q.then(step, step);
    this.q = r;
  }

  private regionId(el: Element): string | null { return this.rids[this.index(el, 'region')] ?? null; }

  private regionNew(): void {
    const names = new Set(this.d.app.regions().map((r) => r.name.toLowerCase()));
    let i = names.size + 1;
    while (names.has(`region ${i}`)) i++;
    this.regionOp(() => this.d.app.addRegion(`Region ${i}`, this.newRegionRect()));
  }

  private regionMemberAdd(el: HTMLInputElement | HTMLSelectElement): void {
    const id = this.regionId(el), key = el.value, n = this.index(el, 'region');
    if (id === null || key === '') return;
    this.pending = () => this.root.querySelectorAll<HTMLElement>('[data-t="member-add"]')[n] ?? null;
    this.regionOp(() => this.d.app.assign(key, id));
  }

  /** Remove, up or down on a member of a region. The member is the one drawn at that place (the snapshot of the last draw), never the live list. */
  private regionMemberAction(btn: HTMLElement, t: string): void {
    const li = btn.closest('[data-t="member"]'), n = this.index(btn, 'region'), id = this.rids[n];
    if (li === null || id === undefined) return;
    const at = [...(li.parentElement?.querySelectorAll('[data-t="member"]') ?? [])].indexOf(li);
    const key = this.rmem[n]?.[at];
    if (key === undefined) return;
    if (t === 'member-remove') this.regionOp(() => this.d.app.assign(key, null));
    else this.regionOp(() => this.d.app.moveMember(id, key, t === 'member-up' ? at - 1 : at + 1));
  }

  private regionRect(el: Element): void {
    const id = this.regionId(el), card = el.closest('[data-t="region"]');
    if (id === null || card === null) return;
    const v = (t: string): number => { const f = card.querySelector<HTMLInputElement>(`[data-t="${t}"]`); return f === null || f.value.trim() === '' ? NaN : Math.round(Number(f.value)); };
    const rect = { x: v('region-x'), y: v('region-y'), width: v('region-w'), height: v('region-h') };
    if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) { this.schedule(); return; } // an empty field is not an area: the last one is drawn again
    if (!(rect.width > 0 && rect.height > 0)) { this.ui.regionDraft[id] = { rect, kind: 'shape' }; this.schedule(); return; }
    if (regionFault(rect, this.displays.map((d) => d.bounds)) !== null) { this.ui.regionDraft[id] = { rect, kind: 'display' }; this.schedule(); return; }
    this.regionOp(async () => {
      const res = await this.d.app.updateRegion(id, { rect });
      if (res.ok) delete this.ui.regionDraft[id];
      return res;
    }, (error) => { if (error === 'rect') this.ui.regionDraft[id] = { rect, kind: 'display' }; }); // the size is above 0 here, so the app refused it for its size or place: the display line is the one that fits
  }

  private chipsHtml(t: string, list: string[], bids: string[], by: Map<string, HotkeyLine>, key: string, label: string, off = false): string {
    const rec = this.ui.rec !== null && this.keyOf(this.ui.rec) === key;
    const chips = list.map((c, i) => {
      const l = by.get(bids[i]);
      const press = this.rel.press.has(bids[i]);
      const state = l !== undefined ? l.state : press ? 'portal' : null; // the amber edge of the existing state portal: this chord fires on press although a release was asked for
      return `<span class="mc-chord" data-t="chord"${state !== null ? ` data-state="${state}"` : ''} data-bid="${esc(bids[i])}">${esc(c)}<button class="mc-x" type="button" data-t="chord-remove" aria-label="Remove ${esc(c)}">${ico('x')}</button></span>${press ? `<span class="mc-badge" data-t="fires-on-press">${RELEASE_COPY.mark}</span>` : ''}`;
    }).join('');
    const none = list.length === 0 && !rec ? '<span class="mc-none">None</span>' : '';
    const tail = rec ? '<span class="mc-chord" data-t="chord-capture" data-state="recording" role="status">Press a key combination. Esc cancels.</span>' : `<button class="mc-btn mc-sm" type="button" data-t="chord-record"${list.length >= LIMITS.chordsPerAction || off ? ' disabled' : ''}>Record</button>`;
    return `<span class="mc-chords" data-t="${t}">${none}${chips}${tail}</span>`;
  }
  private keyOf(t: Target): string { return t.k === 'grp' ? `g${this.gids.indexOf(t.gid)}.${t.d}` : t.k === 'lnk' ? `h.${t.host}.${t.d}` : t.k === 'act' ? `act.${t.key}` : t.k; }
  private resHtml(bids: string[], by: Map<string, HotkeyLine>, cls: string): string {
    const ls = bids.map((b) => by.get(b)).filter((l): l is HotkeyLine => l !== undefined);
    return ls.length === 0 ? '' : `<div class="${cls}">${ls.map(hkLine).join('')}</div>`;
  }

  private characters(by: Map<string, HotkeyLine>): string {
    const p = this.p, zoomOff = !this.d.app.settings().zoomOnHover, ph = p.placeholder;
    const head = '<div class="mc-sec-h"><h2>Characters</h2><p>Every character seen on this install. One hotkey activates one character.</p></div>';
    this.stSig = '[]'; // what the tick compares with: no character, no cell (the tick must not redraw a page that shows none)
    this.stTitles = [];
    if (this.chars.length === 0) return `<section class="mc-sec" data-t="sec-characters">${head}<div class="mc-empty" data-t="chars-empty" role="status">${ico('nocap')}<div><h3>No EVE client found</h3><p>Start EVE Online. Each client gets a thumbnail here as soon as its window opens.</p></div></div></section>`;
    const skipped = new Set(this.d.app.skippedKeys());
    const ss = this.store.statusSettings();
    const muteOff = this.d.app.status === null || this.store.statusSettingsProblem() !== null;
    const infos = this.chars.map((c) => this.cellInfo(c));
    this.stSig = JSON.stringify(infos.map((i) => i.key));
    this.stTitles = infos.map((i) => i.title);
    const rows = this.chars.map((c, at) => {
      const list = p.bindings.activate[c.key] ?? [];
      const bids = list.map((_, i) => (i === 0 ? `act.${c.key}` : `act.${c.key}.${i}`));
      const n = esc(c.name || 'Unknown character');
      const own = Object.prototype.hasOwnProperty.call(p.highlight.perChar, c.key) ? p.highlight.perChar[c.key] : null;
      const col = own !== null
        ? `<span class="mc-colcell" data-t="char-color"><label class="mc-color"><input type="color" value="${esc(own)}" aria-label="Highlight colour of ${n}" data-t="char-color-input"><span class="mc-hex">${esc(own)}</span></label><button class="mc-btn mc-sm mc-ic" type="button" data-t="char-color-reset" aria-label="Use the profile colour">${ico('x')}</button></span>`
        : `<span class="mc-colcell" data-t="char-color"><span class="mc-none">Profile colour</span><button class="mc-btn mc-sm" type="button" data-t="char-color-set">Set</button></span>`;
      const za = p.zoomAnchors !== undefined && Object.prototype.hasOwnProperty.call(p.zoomAnchors, c.key) ? p.zoomAnchors[c.key] : '';
      const zoomSel = `<select class="mc-sel" aria-label="Zoom anchor of ${n}" data-t="char-zoom-anchor"${zoomOff ? ' disabled' : ''}>`
        + [['', 'Profile'] as const, ...ANCHORS9.map((a) => [a, ZOOM_ANCHOR_TEXT[a]] as const)].map(([v, t]) => `<option value="${v}"${v === za ? ' selected' : ''}>${t}</option>`).join('') + '</select>';
      const phOwn = ph !== undefined && Object.prototype.hasOwnProperty.call(ph.chars, c.key) ? ph.chars[c.key] : null;
      const phCell = `<span class="mc-colcell">${tog(ph?.all === true || phOwn !== null, `Show a colour box instead of the live preview of ${c.name || 'Unknown character'}`, 'char-ph', ph?.all === true)}${color(phOwn ?? ph?.color ?? PLACEHOLDER_DEFAULT.color, `Box colour of ${n}`, 'char-ph-color', phOwn === null)}</span>`;
      const st = c.online ? 'online' : 'offline';
      return `<div class="mc-tr" role="row" data-t="char-row" data-state="${st}"><div role="cell"><div class="mc-cname" data-t="char-name"><span class="mc-dot" data-state="${st}" aria-hidden="true"></span><span>${n}</span><span class="mc-badge" data-t="char-status" data-state="${st}">${c.online ? 'Online' : 'Not running'}</span></div></div>`
        + `<div role="cell">${infos[at].html}</div>`
        + `<div role="cell" class="mc-c-chords">${this.chipsHtml('char-chords', list, bids, by, `act.${c.key}`, c.name).replace('class="mc-chords"', 'class="mc-chords mc-c-chords"')}</div>`
        + `<div role="cell">${col}</div>`
        + `<div role="cell">${zoomSel}</div>`
        + `<div role="cell"${ph?.all ? ` title="${PH_ALL_TITLE}"` : ''}>${phCell}</div>`
        + `<div role="cell" class="mc-c-center">${tog(p.hide.chars.includes(c.key), `Hide thumbnail of ${c.name || 'Unknown character'}`, 'char-hide')}</div>`
        + `<div role="cell" class="mc-c-center">${tog(skipped.has(c.key), `Skip ${c.name || 'Unknown character'} when cycling`, 'char-skip')}</div>`
        + `<div role="cell" class="mc-c-center">${tog(ss.muted.includes(c.key), `Mute notifications of ${c.name || 'Unknown character'}`, 'char-mute', muteOff)}</div></div>`
        + (this.resHtml(bids, by, 'mc-tres').replace('<div class="mc-tres">', '<div class="mc-tres" role="row">'));
    }).join('');
    return `<section class="mc-sec" data-t="sec-characters">${head}<div class="mc-tblwrap"><div class="mc-tbl" data-t="char-table" role="table" aria-label="Characters"><div class="mc-tr mc-th" role="row"><div role="columnheader">Character</div><div role="columnheader">Status</div><div role="columnheader">Activate hotkey</div><div role="columnheader">Highlight colour</div><div role="columnheader">Zoom anchor</div><div role="columnheader" title="Show a colour box instead of the live preview">Colour box</div><div role="columnheader" class="mc-c-center">Hidden</div><div role="columnheader" class="mc-c-center">Skip now</div><div role="columnheader" class="mc-c-center" title="${STATUS_COPY.mutedTitle}">Muted</div></div>${rows}</div></div>`
      + `<p class="mc-note" data-t="chars-note">Names are shared by every profile on this install. "Skip now" takes a character out of every cycle group until the plugin restarts; the order is kept. Hidden characters have no thumbnail but still cycle and take hotkeys.${STATUS_COPY.charsNote}</p></section>`;
  }

  private groups(by: Map<string, HotkeyLine>): string {
    const p = this.p;
    const skipped = new Set(this.d.app.skippedKeys());
    const online = new Set(this.chars.filter((c) => c.online).map((c) => c.key));
    const head = `<div class="mc-sec-h"><h2>Cycle groups</h2><p>${GROUPS_SUB}</p></div>`;
    const body = p.groups.length === 0
      ? `<div class="mc-empty mc-empty-flush" data-t="groups-empty">${ico('info')}<div><h3>No groups yet</h3><p>Make a group to cycle through some of your clients with Next and Previous hotkeys. Without a group, hotkeys can still activate one character each.</p></div></div>`
      : p.groups.map((g, n) => {
        const mem = g.members.length === 0 ? '<li class="mc-empty-line" data-t="group-empty">No members. This group cycles through every client.</li>' : g.members.map((k, i) => {
          const nm = esc(this.nameOf(k));
          const off = !online.has(k);
          return `<li class="mc-mem" data-t="member"${off ? ' data-state="offline"' : ''}><span class="mc-handle" data-t="member-handle" aria-label="Drag to reorder ${nm}" role="img">${ico('grip')}</span><span class="mc-mname">${nm}</span>`
            + (skipped.has(k) ? `<span class="mc-badge" data-t="member-skipped">${ico('skip')} Skipped</span>` : '') + (off ? '<span class="mc-badge" data-t="member-offline">Not running</span>' : '')
            + `<button class="mc-btn mc-ic" type="button" data-t="member-up" aria-label="Move ${nm} up"${i === 0 ? ' disabled' : ''}>${ico('up')}</button>`
            + `<button class="mc-btn mc-ic" type="button" data-t="member-down" aria-label="Move ${nm} down"${i === g.members.length - 1 ? ' disabled' : ''}>${ico('down')}</button>`
            + `<button class="mc-btn mc-ic" type="button" data-t="member-remove" aria-label="Remove ${nm} from the group">${ico('x')}</button></li>`;
        }).join('');
        const free = this.groupChars.filter((c) => !g.members.includes(c.key));
        const add = `<div class="mc-memadd"><select class="mc-sel" aria-label="Add a character" data-t="member-add"${g.members.length >= LIMITS.members || free.length === 0 ? ' disabled' : ''}><option value="">Add a character…</option>${free.map((c) => `<option value="${esc(c.key)}">${esc(c.name || 'Unknown character')}</option>`).join('')}</select></div>`;
        const fb = g.forward.map((_, i) => `g${n}.f${i}`), bb = g.backward.map((_, i) => `g${n}.b${i}`);
        const sug = g.forward.length === 0 && g.backward.length === 0 && this.ui.rec === null ? `<div class="mc-hkrow"><span></span><button class="mc-sug" type="button" data-t="group-suggest">${ico('plus')}Use ${SUGGESTED.forward} / ${SUGGESTED.backward}</button></div>` : '';
        return `<div class="mc-grp" data-t="group"><div class="mc-grp-h"><input class="mc-inp" type="text" value="${esc(g.name)}" maxlength="${LIMITS.nameChars}" aria-label="Group name" data-t="group-name"><button class="mc-btn mc-danger" type="button" data-t="group-delete">${ico('x')}Delete group</button></div>`
          + `<div class="mc-grp-b"><div><h3>Members, in cycle order</h3><ul class="mc-mems" data-t="group-members">${mem}</ul>${add}</div>`
          + `<div><h3>Hotkeys</h3><div class="mc-hkrow"><span>Next</span>${this.chipsHtml('group-forward', g.forward, fb, by, `g${n}.f`, g.name)}</div><div class="mc-hkrow"><span>Previous</span>${this.chipsHtml('group-backward', g.backward, bb, by, `g${n}.b`, g.name)}</div>${sug}${this.resHtml([...fb, ...bb], by, 'mc-resl')}</div></div></div>`;
      }).join('');
    const full = p.groups.length >= LIMITS.groups;
    return `<section class="mc-sec" data-t="sec-groups">${head}${body}<div class="mc-add"><button class="mc-btn" type="button" data-t="group-new"${full ? ' disabled' : ''}>${ico('plus')}New group</button>${full ? `<span class="mc-badge" data-t="groups-limit">${LIMITS.groups} of ${LIMITS.groups} groups</span>` : ''}</div></section>`;
  }

  // ---- character groups from EVE-Cyno (linked groups) -----------------------------------------------------------------------------------------
  /** The client windows the view knows, as WindowLite for the member resolution (the characterId of a client window is carried, so a member resolves by id first, then by remembered name, as the hotkey dispatch does). */
  private winLite(): WindowLite[] {
    return this.chars.filter((c) => c.online).map((c, i) => ({ id: i + 1, kind: 'client' as const, key: c.key, ...(c.characterId !== undefined ? { characterId: c.characterId } : {}), active: false, minimized: false, bounds: { x: 0, y: 0, width: 0, height: 0 } }));
  }
  /** The linked groups to draw, from the cached host answer and the profile's entries; what an action on them is bound to. */
  private linkedView(): void {
    this.lview = [];
    this.hostMore = { shownLive: 0, liveTotal: 0, hidden: 0 };
    const hg = this.d.app.hostGroups;
    if (!hg.available) return;
    const entries = this.p.linked ?? [];
    const sl = shownList(hg.answer(), entries);
    this.hostMore = { shownLive: sl.shownLive, liveTotal: sl.liveTotal, hidden: sl.hidden };
    const wins = this.winLite(), names = this.store.names();
    this.lview = sl.items.map((it) => {
      const rows = it.state === 'live' && it.group !== undefined ? effectiveOrder(rowsOf(it.group, wins, names), it.entry) : [];
      const hostKeys = it.state === 'live' && it.group !== undefined ? hostKeysOf(it.group, wins, names) : [];
      return { host: it.host, name: it.name, state: it.state, ...(it.entry ? { entry: it.entry } : {}), rows, hostKeys, locked: it.entry === undefined && entries.length >= LIMITS.linked };
    });
  }
  /** The linked group an element is in, as last drawn. */
  private linkOf(el: Element): LView | null { const i = this.groupOf(el) - this.gids.length; return i >= 0 ? this.lview[i] ?? null : null; }
  /** The order a linked group shows, as keys (a member with no window or remembered name has no place in it). */
  private keysOf(v: LView): CharKey[] { return v.rows.map((r) => r.key).filter((k): k is CharKey => k !== null); }
  /** Writes the linked list of a profile copy; an empty list is no `linked` at all (the profile keeps its 0.1.0 shape). */
  private putLinked(q: Profile, next: LinkedOverride[] | null): void {
    if (next === null) return; // a new entry would pass the cap: nothing changes
    if (next.length === 0) delete q.linked; else q.linked = next;
  }
  private differs(v: LView): boolean { return v.entry !== undefined && v.entry.order.length > 0 && JSON.stringify(this.keysOf(v)) !== JSON.stringify(v.hostKeys); }

  private hostGroups(by: Map<string, HotkeyLine>): string {
    const hg = this.d.app.hostGroups;
    const H = HOSTGROUPS;
    const open = `<section class="mc-sec" data-t="sec-hostgroups"><div class="mc-sec-h"><h2>${H.h2}</h2><span class="mc-scope" data-t="hostgroups-scope">${H.scope}</span><p>${H.p}</p></div>`;
    if (!hg.available) return `${open}<div class="mc-empty" data-t="hostgroups-nopermission" role="status">${ico('lock')}<div><h3>${H.noPermission.h}</h3><p>${H.noPermission.p}</p></div></div></section>`;
    const st = hg.state(), cached = hg.answer() !== null;
    let top = '';
    if (st === 'failed' && !cached) top = `<div class="mc-empty" data-t="hostgroups-error" role="status">${ico('warn')}<div><h3>${H.error.h}</h3><p>${H.error.p}</p><button class="mc-btn mc-sm" type="button" data-t="hostgroups-retry">${H.error.retry}</button></div></div>`;
    else if (st === 'failed') top = `<p class="mc-res" role="status" data-state="err" data-t="hostgroups-res">${ico('warn')}<span>${H.last}</span></p>`;
    else if (this.lview.length === 0 && st === 'ok') top = `<div class="mc-empty mc-empty-flush" data-t="hostgroups-empty">${ico('info')}<div><h3>${H.empty.h}</h3><p>${H.empty.p}</p></div></div>`;
    const full = (this.p.linked?.length ?? 0) >= LIMITS.linked ? `<p class="mc-note" data-t="hostgroups-full">${H.full}</p>` : '';
    const groups = this.lview.map((v) => this.linkedGroup(v, by)).join('');
    const more = this.hostMore.hidden > 0 ? `<div class="mc-add"><span class="mc-badge" data-t="hostgroups-limit">${H.limit(this.hostMore.shownLive, this.hostMore.liveTotal)}</span></div>` : '';
    return `${open}${top}${full}${groups}${more}</section>`;
  }

  private linkedGroup(v: LView, by: Map<string, HotkeyLine>): string {
    const H = HOSTGROUPS;
    const e = v.entry;
    const gone = v.state === 'dormant';
    const skipped = new Set(this.d.app.skippedKeys());
    const online = new Set(this.chars.filter((c) => c.online).map((c) => c.key));
    const head = `<div class="mc-grp-h"><input class="mc-inp" type="text" value="${esc(v.name)}" disabled aria-label="${H.nameLabel}" data-t="group-name">`
      + (gone ? `<span class="mc-badge" data-t="hostgroup-gone">${H.gone}</span><button class="mc-btn mc-danger" type="button" data-t="hostgroup-forget">${ico('x')}${H.forget}</button>` : '') + '</div>'
      + (gone ? `<p class="mc-note" data-t="hostgroup-gone-note">${H.goneNote}</p>` : '');
    let members: string;
    if (v.state !== 'live') members = `<ul class="mc-mems" data-t="group-members"><li class="mc-empty-line" data-t="hostgroup-members-unknown">${H.unknown}</li></ul>`;
    else {
      const lis = v.rows.map((r, i) => {
        const nm = esc(r.name || 'Unknown character');
        const off = r.key === null || !online.has(r.key);
        const dead = v.locked || r.key === null;
        return `<li class="mc-mem" data-t="member"${off ? ' data-state="offline"' : ''}><span class="mc-handle" data-t="member-handle" aria-label="Drag to reorder ${nm}" role="img">${ico('grip')}</span><span class="mc-mname">${nm}</span>`
          + (r.key !== null && skipped.has(r.key) ? `<span class="mc-badge" data-t="member-skipped">${ico('skip')} Skipped</span>` : '') + (off ? '<span class="mc-badge" data-t="member-offline">Not running</span>' : '')
          + `<button class="mc-btn mc-ic" type="button" data-t="member-up" aria-label="Move ${nm} up"${i === 0 || dead || v.rows[i - 1].key === null ? ' disabled' : ''}>${ico('up')}</button>`
          + `<button class="mc-btn mc-ic" type="button" data-t="member-down" aria-label="Move ${nm} down"${i >= v.rows.length - 1 || dead || v.rows[i + 1].key === null ? ' disabled' : ''}>${ico('down')}</button></li>`;
      }).join('');
      members = `<ul class="mc-mems" data-t="group-members">${lis}</ul>` + (this.differs(v) ? `<button class="mc-btn mc-sm" type="button" data-t="hostgroup-order-reset">${H.orderReset}</button>` : '')
        + `<p class="mc-note" data-t="hostgroup-members-note">${H.membersNote}</p>`;
    }
    const fb = (e?.forward ?? []).map((_, i) => `h.${v.host}.f${i}`), bb = (e?.backward ?? []).map((_, i) => `h.${v.host}.b${i}`);
    const sug = v.state === 'live' && !v.locked && fb.length === 0 && bb.length === 0 && this.ui.rec === null ? `<div class="mc-hkrow"><span></span><button class="mc-sug" type="button" data-t="group-suggest">${ico('plus')}Use ${SUGGESTED.forward} / ${SUGGESTED.backward}</button></div>` : '';
    return `<div class="mc-grp" data-t="group">${head}<div class="mc-grp-b"><div><h3>Members, in cycle order</h3>${members}</div>`
      + `<div><h3>Hotkeys</h3><div class="mc-hkrow"><span>Next</span>${this.chipsHtml('group-forward', e?.forward ?? [], fb, by, `h.${v.host}.f`, v.name, v.locked)}</div><div class="mc-hkrow"><span>Previous</span>${this.chipsHtml('group-backward', e?.backward ?? [], bb, by, `h.${v.host}.b`, v.name, v.locked)}</div>${sug}${this.resHtml([...fb, ...bb], by, 'mc-resl')}</div></div></div>`;
  }

  /** Move a member of a linked group one place: the order of the entry is written (the entry is created by the first move). */
  private linkedMove(btn: HTMLElement, t: 'member-up' | 'member-down'): void {
    const v = this.linkOf(btn), i = this.memberIn(btn);
    if (v === null || v.locked || v.state !== 'live' || v.rows[i]?.key == null) return;
    const j = t === 'member-up' ? i - 1 : i + 1;
    if (j < 0 || j >= v.rows.length || v.rows[j].key === null) return;
    const keys = v.rows.map((r) => r.key);
    [keys[i], keys[j]] = [keys[j], keys[i]];
    const gi = this.gids.length + this.lview.indexOf(v);
    this.pending = () => {
      const li = [...(this.root.querySelectorAll('[data-t="group"]')[gi]?.querySelectorAll('[data-t="member"]') ?? [])][j];
      return (li?.querySelector(`[data-t="${t}"]:not([disabled])`) ?? li?.querySelector('[data-t="member-up"]:not([disabled]),[data-t="member-down"]:not([disabled])') ?? null) as HTMLElement | null;
    };
    void this.edit((q) => { this.putLinked(q, setOrder(q.linked ?? [], v.host, v.name, keys.filter((k): k is CharKey => k !== null), v.hostKeys)); });
  }

  // ---- statuses --------------------------------------------------------------------------------------------------------------------------
  private get nowMs(): number { return (this.d.now ?? Date.now)(); }
  private get verified(): Readonly<Record<ChipId, boolean>> { return this.d.verified ?? VERIFIED; }

  /** What the Status cell of a character shows: its markup, the tooltip, and `key` = what is drawn without the clocks (a change of it redraws the table). */
  private cellInfo(c: { key: CharKey; online: boolean }): { html: string; key: string; title: string; plain: string } {
    const none = (text: string): { html: string; key: string; title: string; plain: string } => ({ html: `<span class="mc-none" data-t="status-none">${text}</span>`, key: text, title: '', plain: '' });
    const status = this.d.app.status;
    if (status === null) return none(STATUS_COPY.cell.permission);
    if (!c.online) return none(STATUS_COPY.cell.noClient);
    const v = status.view(c.key);
    if (v === null || (v.chip === null && v.frame !== 'attention')) return none(STATUS_COPY.cell.none);
    if (v.chip === null) return none(STATUS_COPY.cell.engaged); // combat is engaged, no chip names it
    const title = chipTitle(v, this.nowMs);
    const plain = title.replace(/\n/g, ' ');
    const n = v.more.length;
    const more = n === 0 ? '' : `<span class="mc-more" data-t="status-more"><span aria-hidden="true">+${n}</span><span class="mc-sr"> and ${n} more</span></span>`;
    return {
      html: `<span class="mc-stcell" data-t="char-chips" title="${esc(title).replace(/\n/g, '&#10;')}"><span class="mc-stchip" data-chip="${v.chip.id}" data-t="status-chip">${ico(chipIcon(v.chip.id).replace(/^mc-i-/, ''))}${chipWord(v.chip.id)}</span>${more}<span class="mc-sr" data-t="status-detail">${esc(plain)}</span></span>`,
      key: JSON.stringify([v.chip.id, v.more, v.late]), title, plain,
    };
  }

  private armTick(): void { this.timers.set(() => { this.tick(); this.armTick(); }, TICK_MS); }
  /** Once a second: a change of what the cells show redraws; otherwise only the clock in a tooltip (a stalled miner) is rewritten in place. */
  private tick(): void {
    const infos = this.chars.map((c) => this.cellInfo(c));
    if (JSON.stringify(infos.map((i) => i.key)) !== this.stSig) { this.schedule(); return; }
    const rows = this.root.querySelectorAll('[data-t="char-row"]');
    infos.forEach((i, n) => {
      if (i.title === '' || i.title === this.stTitles[n]) return;
      const cell = rows[n]?.querySelector('[data-t="char-chips"]');
      if (cell === null || cell === undefined) return;
      cell.setAttribute('title', i.title);
      if (cell.lastElementChild !== null) cell.lastElementChild.textContent = i.plain;
      this.stTitles[n] = i.title;
    });
  }

  private statuses(): string {
    const head = `<div class="mc-sec-h"><h2>Statuses</h2><span class="mc-scope" data-t="scope-app">App setting</span><p>${STATUS_COPY.sub}</p></div>`;
    if (this.d.app.status === null) {
      const n = STATUS_COPY.noPermission;
      return `<section class="mc-sec" data-t="sec-statuses">${head}<div class="mc-empty" data-t="statuses-nopermission" role="status">${ico('lock')}<div><h3>${n.h}</h3><p>${n.p}</p></div></div></section>`;
    }
    const ss = this.store.statusSettings();
    const problem = this.store.statusSettingsProblem();
    const off = problem !== null;
    const dim = off || !ss.show; // Show statuses off: every row below the master row is disabled
    const unverified = CHIP_ORDER.filter((id) => this.verified[id] === false);
    const chips = CHIP_ORDER.map((id) => {
      const hint = this.verified[id] === false && !ss.unverified ? STATUS_COPY.unverifiedHint : '';
      const badge = this.verified[id] === false ? `<span class="mc-badge" data-t="unverified" title="${STATUS_COPY.unverifiedTitle}">Unverified</span>` : '';
      return `<div class="mc-row"${dim ? ' data-state="disabled"' : ''} data-t="chip-row" data-chip="${id}"><div class="mc-lbl"><span class="mc-stchip" data-chip="${id}">${ico(chipIcon(id).replace(/^mc-i-/, ''))}${chipWord(id)}</span>${badge}<span class="mc-sub">${STATUS_CHIP_SUB[id]}${hint}</span></div><div class="mc-ctl">${tog(ss.chips[id], `Show ${chipWord(id)} on thumbnails`, 'chip-on', dim)}</div></div>`;
    }).join('');
    const unverifiedRow = unverified.length === 0 ? '' : row(STATUS_COPY.unverifiedRow.label, STATUS_COPY.unverifiedRow.sub, tog(ss.unverified, STATUS_COPY.unverifiedRow.label, 'unverified-show', dim), { off: dim, attrs: ' data-t="unverified-row"' });
    /** A number row: the field (judged against the draft), its unit and the invalid line. `dead` disables row and field; `hint` is the title and screen-reader text of a row that waits for its chip. */
    const numberRow = (t: StatusNumber, c: { label: string; sub: string; aria: string; unit: string }, value: number, [min, max]: readonly [number, number], dead: boolean, attrs: string, hint = ''): string => {
      const typed = this.draft[t];
      const bad = typed === undefined ? null : statusNumber(t, typed);
      const shown = typed ?? String(value);
      const ctl = `<input class="mc-inp mc-num" type="number" inputmode="numeric" value="${esc(shown)}" min="${min}" max="${max}" aria-label="${c.aria}" data-t="${t}"${bad !== null && !bad.ok ? ' aria-invalid="true"' : ''}${dead ? ' disabled' : ''}><span class="mc-unit">${c.unit}</span>`;
      const line = bad === null || bad.ok ? '' : `<div class="mc-resl">${lineHtml('status-res', 'invalid', 'bad', `<b>${esc(bad.label)}${bad.shown !== '' ? `: ${esc(bad.shown)}` : ''}</b> ${bad.text}`)}</div>`;
      return row(c.label, c.sub + (hint !== '' ? `<span class="mc-sr"> ${hint}</span>` : ''), ctl, { off: dead, attrs, extra: line });
    };
    const num = (t: 'thot' | 'tolerance' | 'extrawait', value: number, min: number, max: number): string =>
      numberRow(t, t === 'thot' ? STATUS_COPY.thot : t === 'tolerance' ? STATUS_COPY.tolerance : STATUS_COPY.extraWait, value, [min, max], dim, ` data-t="${t}-row"`);
    const holds = HOLD_IDS.map((id) => {
      const hidden = !ss.chips[id]; // a hidden chip is never raised: its hold would never apply
      const hint = hidden ? STATUS_COPY.holdNeedsChip : '';
      return numberRow(holdNumber(id), { ...STATUS_HOLD[id], unit: 's' }, ss.holdS[id], STATUS_LIMITS.holdS[id], dim || hidden, ` data-t="hold-row" data-chip="${id}"${hidden ? ` title="${hint}"` : ''}`, hint);
    }).join('');
    const masterOff = dim || !ss.notify.on;
    const notify = STATUS_NOTIFY.map((n) => {
      const hidden = !ss.chips[n.id]; // a hidden chip raises no transition: its notification would never come
      const dead = masterOff || hidden;
      const hint = hidden ? STATUS_COPY.notifyNeedsChip : '';
      return row(chipWord(n.id), n.sub + (hidden ? `<span class="mc-sr"> ${hint}</span>` : ''), tog(ss.notify.per[n.id], `Notify for ${chipWord(n.id)}`, `notify-${n.id}`, dead), { off: dead, attrs: ` data-t="notify-row" data-chip="${n.id}"${hidden ? ` title="${hint}"` : ''}` });
    }).join('');
    const stored = problem === null ? '' : `<div class="mc-barres">${lineHtml('status-res', problem, 'warn', STATUS_STORED[problem])}</div>`;
    return `<section class="mc-sec" data-t="sec-statuses">${head}${stored}${row(STATUS_COPY.showStatuses.label, STATUS_COPY.showStatuses.sub, tog(ss.show, STATUS_COPY.showStatuses.label, 'statuses-on', off), { attrs: ' data-t="statuses-row-on"' })}${row(STATUS_COPY.showFrame.label, STATUS_COPY.showFrame.sub, tog(ss.frame, STATUS_COPY.showFrame.label, 'frame-on', dim), { off: dim, attrs: ' data-t="frame-row-on"' })}<h3 class="mc-sh">Chips on thumbnails</h3><p class="mc-note" data-t="statuses-note">${STATUS_COPY.chipsNote}</p>${chips}${unverifiedRow}`
      + `<h3 class="mc-sh">Sensitivity</h3>${num('thot', ss.tHot, STATUS_LIMITS.tHot[0], STATUS_LIMITS.tHot[1])}${num('tolerance', ss.tolerancePct, STATUS_LIMITS.tolerancePct[0], STATUS_LIMITS.tolerancePct[1])}${num('extrawait', ss.stallExtraWaitS, STATUS_LIMITS.stallExtraWaitS[0], STATUS_LIMITS.stallExtraWaitS[1])}`
      + `<h3 class="mc-sh">Hold times</h3><p class="mc-note" data-t="hold-note">${STATUS_COPY.holdNote}</p>${holds}`
      + `<h3 class="mc-sh">Notifications</h3>${row(STATUS_COPY.notifyOn.label, STATUS_COPY.notifyOn.sub, tog(ss.notify.on, STATUS_COPY.notifyOn.label, 'notify-on', dim), { off: dim, attrs: ' data-t="notify-row-on"' })}${notify}<p class="mc-note" data-t="notify-note">${STATUS_COPY.notifyNote}</p></section>`;
  }

  /** Changes the status settings through the Store (validated, written at once). Edits queue up with the profile's. A change that changes nothing is not written. */
  private editStatus(fn: (s: StatusSettings) => void): Promise<void> {
    const run = async (): Promise<void> => {
      if (this.store.statusSettingsProblem() !== null) { this.schedule(); return; }
      const s = this.store.statusSettings();
      const before = JSON.stringify(s);
      fn(s);
      try {
        if (JSON.stringify(s) !== before) await this.store.setStatusSettings(s);
        this.ui.profileMsg = null;
      } catch { this.ui.profileMsg = 'save_failed'; }
      this.schedule();
    };
    const r = this.q.then(run, run);
    this.q = r;
    return r;
  }
  /** A status number field: `typed` is judged when the pause after the last key ends, or at once on `change` (Enter, leaving the field). Out of range shows the board line and stores nothing. */
  private numberTyped(t: StatusNumber, typed: string, at: 'pause' | 'now'): void {
    this.draft[t] = typed;
    if (this.numT[t] !== undefined) { this.timers.clear(this.numT[t]); delete this.numT[t]; }
    if (at === 'pause') { this.numT[t] = this.timers.set(() => { delete this.numT[t]; this.commitNumber(t); }, NUMBER_PAUSE_MS); return; }
    this.commitNumber(t);
  }
  private commitNumber(t: StatusNumber): void {
    const typed = this.draft[t];
    if (typed === undefined) return;
    const r = statusNumber(t, typed);
    if (!r.ok) { this.schedule(); return; } // the draft stays: the field keeps what was typed and the line says why
    delete this.draft[t];
    void this.editStatus((s) => { if (isHoldNumber(t)) s.holdS[holdIdOf(t)] = r.value; else if (t === 'thot') s.tHot = r.value; else if (t === 'tolerance') s.tolerancePct = r.value; else s.stallExtraWaitS = r.value; });
  }

  /** Save and restore the EVE client window positions. Restore is disabled with nothing saved or when the host does not move windows (then the board's line says why). */
  private positionsSection(): string {
    const pos = this.d.app.positions, saved = pos.saved(), sup = pos.support();
    const off = !pos.canRestore();
    const stat = saved === null ? `<span class="mc-none" data-t="positions-saved">${POSITIONS_COPY.none}</span>` : `<span class="mc-roval" data-t="positions-saved">${POSITIONS_COPY.saved(saved.count, saved.at)}</span>`;
    const lines = sup === 'wayland' || sup === 'platform' ? [lineHtml('positions-res', 'unavail', 'warn', esc(POSITIONS_COPY.unavailable[sup]))]
      : pos.lines().map((l) => lineHtml('positions-res', l.state, l.state === 'ok' ? 'ok' : 'warn', esc(l.text)));
    return `<section class="mc-sec" data-t="sec-positions"><div class="mc-sec-h"><h2>${POSITIONS_COPY.h2}</h2><p>${POSITIONS_COPY.lead}</p></div>`
      + row(POSITIONS_COPY.saveLabel, POSITIONS_COPY.saveSub, `${stat}<button class="mc-btn" type="button" data-t="positions-save">${POSITIONS_COPY.saveLabel}</button>`, { lead: ' data-t="positions-save-row"' })
      + row(POSITIONS_COPY.restoreLabel, POSITIONS_COPY.restoreSub, `<button class="mc-btn" type="button" data-t="positions-restore"${off ? ' disabled' : ''}>${POSITIONS_COPY.restoreLabel}</button>`,
        { lead: ' data-t="positions-restore-row"', off, extra: lines.length === 0 ? '' : `<div class="mc-resl">${lines.join('')}</div>` })
      + '</section>';
  }

  private hotkeys(by: Map<string, HotkeyLine>): string {
    const p = this.p;
    const one = (label: string, sub: string, t: string, list: string[], kind: string): string => {
      const bids = list.map((_, i) => `${kind}.${i}`);
      return row(label, sub, this.chipsHtml(t, list, bids, by, kind, label), { extra: this.resHtml(bids, by, 'mc-resl') });
    };
    const rel = this.rel;
    const relRow = row(RELEASE_COPY.label, RELEASE_COPY.sub, tog(rel.on, RELEASE_COPY.label, 'hotkey-release', rel.disabled), { lead: ' data-t="release-row"', off: rel.disabled, extra: rel.note === '' ? '' : `<span class="mc-sub mc-full" data-t="release-note">${esc(rel.note)}</span>` });
    return `<section class="mc-sec" data-t="sec-hotkeys"><div class="mc-sec-h"><h2>Other hotkeys</h2><p>Global keys. A key is taken by the plugin and not passed on to the game.</p></div>`
      + relRow
      + one('Cycle login windows', 'Rotates through the windows at the login screen.', 'hk-login', p.bindings.loginCycle, 'login')
      + one('Minimize all clients', 'The active client is minimized last.', 'hk-minall', p.bindings.minimizeAll, 'minall')
      + one('Hide all thumbnails', 'A toggle: press again to bring them back.', 'hk-hide', p.bindings.toggleHide, 'hide')
      + one(STATUS_COPY.urgent.label, STATUS_COPY.urgent.sub, 'hk-urgent', p.bindings.focusUrgent, 'urgent')
      + one('Undo the last thumbnail edit', 'Same as the Undo row in Layout: takes back the last move, resize, skip or dock, once.', 'hk-undo', p.bindings.undo ?? [], 'undo')
      + one(POSITIONS_COPY.hotkeyLabel, POSITIONS_COPY.hotkeySub, 'hk-restore', p.bindings.restorePositions ?? [], 'restore')
      + `<p class="mc-note" data-t="hk-ctrl-note">A hotkey does not fire while Ctrl is held unless that exact combination with Ctrl is also set. Add both if you hold Ctrl in the game (for example <kbd>F14</kbd> and <kbd>Control+F14</kbd>).</p></section>`;
  }

  private backup(): string {
    const files = this.d.eve.files;
    const off = files === undefined || this.ui.busy || this.readonly;
    const b = this.ui.backup;
    const res = b === null ? '' : `<div class="mc-resl">${lineHtml('backup-res', b.state, b.icon, `${esc(b.text)}${b.sub !== '' ? `<span class="mc-res-sub">${esc(b.sub)}</span>` : ''}`, ` data-op="${b.op}"${b.code !== '' ? ` data-code="${esc(b.code)}"` : ''}`)}</div>`;
    const nofiles = files === undefined ? `<div class="mc-resl">${lineHtml('backup-nofiles', 'info', 'info', `${NOFILES.text}<span class="mc-res-sub">${NOFILES.sub}</span>`)}</div>` : '';
    return `<section class="mc-sec" data-t="sec-backup"><div class="mc-sec-h"><h2>Backup</h2><p>Export and import your layout.</p></div>`
      + row('Back up or move your setup', 'Saves all profiles, layouts, cycle groups and hotkeys to a file you choose. The file also lists character names, so another install can match them. Import adds the profiles in the file and never replaces yours.',
        `<button class="mc-btn" type="button" data-t="export"${off ? ' disabled' : ''}>Export layout…</button><button class="mc-btn" type="button" data-t="import"${off ? ' disabled' : ''}>Import layout…</button>`)
      + nofiles + res + `</section>`;
  }

  // ---- focus ----------------------------------------------------------------------------------------------------------------------------
  private focusKey(): FocusKey | null {
    const el = document.activeElement as HTMLElement | null;
    if (el === null || !this.root.contains(el)) return null;
    const grp = el.closest('[data-t="zoom-anchor"],[data-t="label-anchor"],[data-t="look"]');
    const t = grp !== null ? (grp.getAttribute('data-t') as string) : el.getAttribute('data-t') ?? el.closest('[data-t]')?.getAttribute('data-t') ?? '';
    if (t === '') return null;
    const all = [...this.root.querySelectorAll(`[data-t="${t}"]${grp !== null ? '' : ''}`)];
    const target = grp ?? el.closest(`[data-t="${t}"]`);
    const input = el as HTMLInputElement;
    const text = el instanceof HTMLInputElement && (input.type === 'text' || input.type === 'number');
    return { t, i: Math.max(0, all.indexOf(target as Element)), bid: el.closest('[data-bid]')?.getAttribute('data-bid') ?? null, gid: this.gidOf(el), anchor: grp !== null ? el.getAttribute('data-anchor') ?? el.getAttribute('data-look') : null, start: text ? input.selectionStart : null, end: text ? input.selectionEnd : null };
  }
  private restoreFocus(fk: FocusKey | null): void {
    const want = this.pending;
    this.pending = null;
    if (want !== null) { const el = want(); if (el !== null) { el.focus(); return; } }
    if (fk === null) return;
    const scope = fk.gid !== null && this.gids.includes(fk.gid) ? this.root.querySelectorAll('[data-t="group"]')[this.gids.indexOf(fk.gid)] ?? this.root : this.root;
    const byId = fk.bid !== null ? scope.querySelector(`[data-bid="${fk.bid}"] [data-t="${fk.t}"]`) : null;
    const host = (byId ?? this.root.querySelectorAll(`[data-t="${fk.t}"]`)[fk.i]) as HTMLElement | undefined;
    if (host === undefined) return;
    const el = fk.anchor !== null ? host.querySelector(`[data-anchor="${fk.anchor}"],button[data-look="${fk.anchor}"]`) as HTMLElement | null : host;
    if (el === null || (el as HTMLButtonElement).disabled) return;
    el.focus();
    if (el instanceof HTMLInputElement && el.type === 'number') { const v = el.value; el.value = ''; el.value = v; return; } // no selection API on a number input: setting the value again puts the caret at the end (the old one is lost with the old element)
    if (fk.start !== null && el instanceof HTMLInputElement) { try { el.setSelectionRange(fk.start, fk.end ?? fk.start); } catch { /* an input type without selection */ } }
  }
  private focusT(t: string, i = 0): void { this.pending = () => this.root.querySelectorAll<HTMLElement>(`[data-t="${t}"]`)[i] ?? null; }

  // ---- finding what an event is about ----------------------------------------------------------------------------------------------------
  private index(el: Element, t: string): number { return [...this.root.querySelectorAll(`[data-t="${t}"]`)].indexOf(el.closest(`[data-t="${t}"]`) as Element); }
  private groupOf(el: Element): number { return this.index(el, 'group'); }
  /** The id of the group an element is in, as last drawn. */
  private gidOf(el: Element): string | null { return this.gids[this.groupOf(el)] ?? null; }
  /** The position of a member within ITS group (not within the page). */
  private memberIn(li: Element): number { return [...(li.closest('[data-t="group"]')?.querySelectorAll('[data-t="member"]') ?? [])].indexOf(li.closest('[data-t="member"]') as Element); }
  private targetOf(el: Element): Target | null {
    const c = el.closest('[data-t="group-forward"],[data-t="group-backward"],[data-t="hk-login"],[data-t="hk-minall"],[data-t="hk-hide"],[data-t="hk-urgent"],[data-t="hk-undo"],[data-t="hk-restore"],[data-t="char-chords"]');
    if (c === null) return null;
    switch (c.getAttribute('data-t')) {
      case 'group-forward': case 'group-backward': {
        const d = c.getAttribute('data-t') === 'group-forward' ? 'f' : 'b';
        const lv = this.linkOf(c);
        if (lv !== null) return { k: 'lnk', host: lv.host, d };
        const gid = this.gidOf(c);
        return gid === null ? null : { k: 'grp', gid, d };
      }
      case 'hk-login': return { k: 'login' };
      case 'hk-minall': return { k: 'minall' };
      case 'hk-hide': return { k: 'hide' };
      case 'hk-urgent': return { k: 'urgent' };
      case 'hk-undo': return { k: 'undo' };
      case 'hk-restore': return { k: 'restore' };
      default: { const ch = this.chars[this.index(c, 'char-row')]; return ch === undefined ? null : { k: 'act', key: ch.key }; }
    }
  }
  private listOf(p: Profile, t: Target): string[] {
    switch (t.k) {
      case 'grp': return (t.d === 'f' ? p.groups.find((g) => g.id === t.gid)?.forward : p.groups.find((g) => g.id === t.gid)?.backward) ?? [];
      case 'lnk': { const e = p.linked?.find((x) => x.host === t.host); return (t.d === 'f' ? e?.forward : e?.backward) ?? []; }
      case 'act': return p.bindings.activate[t.key] ?? [];
      case 'login': return p.bindings.loginCycle;
      case 'minall': return p.bindings.minimizeAll;
      case 'urgent': return p.bindings.focusUrgent;
      case 'undo': return p.bindings.undo ?? [];
      case 'restore': return p.bindings.restorePositions ?? [];
      default: return p.bindings.toggleHide;
    }
  }
  private setList(p: Profile, t: Target, l: string[]): void {
    switch (t.k) {
      case 'grp': { const g = p.groups.find((x) => x.id === t.gid); if (g !== undefined) { if (t.d === 'f') g.forward = l; else g.backward = l; } break; }
      case 'lnk': { const v = this.lview.find((x) => x.host === t.host); if (v !== undefined) this.putLinked(p, setChords(p.linked ?? [], v.host, v.name, t.d === 'f' ? 1 : -1, l, v.hostKeys)); break; }
      case 'act': if (l.length === 0) delete p.bindings.activate[t.key]; else p.bindings.activate[t.key] = l; break;
      case 'login': p.bindings.loginCycle = l; break;
      case 'minall': p.bindings.minimizeAll = l; break;
      case 'urgent': p.bindings.focusUrgent = l; break;
      case 'undo': if (l.length === 0) delete p.bindings.undo; else p.bindings.undo = l; break;
      case 'restore': if (l.length === 0) delete p.bindings.restorePositions; else p.bindings.restorePositions = l; break;
      default: p.bindings.toggleHide = l;
    }
  }
  private recordSlot(t: Target): string { return t.k === 'grp' || t.k === 'lnk' ? `${t.d === 'f' ? 'group-forward' : 'group-backward'}` : t.k === 'act' ? 'char-chords' : t.k === 'login' ? 'hk-login' : t.k === 'minall' ? 'hk-minall' : t.k === 'urgent' ? 'hk-urgent' : t.k === 'undo' ? 'hk-undo' : t.k === 'restore' ? 'hk-restore' : 'hk-hide'; }

  /** Gives the focus back to the Record button of a chord field (or its last chip's remove button when the field is full). */
  private focusRecord(t: Target): void {
    const slot = this.recordSlot(t);
    this.pending = () => {
      const hosts = [...this.root.querySelectorAll(`[data-t="${slot}"]`)];
      const host = (t.k === 'grp' ? hosts.filter((h) => this.gidOf(h) === t.gid)[0] : t.k === 'lnk' ? hosts.filter((h) => this.linkOf(h)?.host === t.host)[0] : t.k === 'act' ? hosts[this.chars.findIndex((c) => c.key === t.key)] : hosts[0]) as HTMLElement | undefined;
      return (host?.querySelector('[data-t="chord-record"]:not([disabled])') ?? host?.querySelector('[data-t="chord-remove"]:last-of-type') ?? null) as HTMLElement | null;
    };
  }

  // ---- events ---------------------------------------------------------------------------------------------------------------------------
  private onClick(e: Event): void {
    const el = e.target as HTMLElement;
    const btn = el.closest('button');
    if (this.ui.rec !== null && btn?.getAttribute('data-t') !== 'chord-record') { this.ui.rec = null; this.schedule(); } // a click elsewhere ends the recording
    if (btn === null || btn.disabled) return;
    const t = btn.getAttribute('data-t');
    if (btn.getAttribute('role') === 'radio') { void (btn.getAttribute('data-look') !== null ? this.pickLook(btn) : this.pickAnchor(btn)); return; }
    if (t === null) { if (btn.closest('[data-t="profile-res"]') !== null) void this.d.app.reload().then(() => this.schedule()); return; }
    const p = this.p;
    if ((t === 'member-remove' || t === 'member-up' || t === 'member-down') && btn.closest('[data-t="region"]') !== null) { this.regionMemberAction(btn, t); return; }
    switch (t) {
      case 'region-new': this.regionNew(); break;
      // Row 53: both run in this click. The Restore call to the host is made inside restore(), before this handler returns (no await on the way: the host's gesture credit is 1 s).
      case 'positions-save': void this.d.app.positions.save(); break;
      case 'positions-restore': this.d.app.positions.restore(); break;
      case 'region-delete': { const id = this.regionId(btn); if (id !== null) { this.regionOp(() => this.d.app.removeRegion(id)); delete this.ui.regionDraft[id]; } break; }
      case 'selection-clear': this.d.app.clearSelection(); break;
      case 'profile-new': void this.act(() => this.d.app.createProfile({})); break;
      case 'profile-clone': void this.act(() => this.d.app.createProfile({ clone: true })); break;
      case 'profile-rename': this.ui.rename = true; this.ui.renameVal = p.name; this.focusT('profile-name'); this.schedule(); break;
      case 'profile-rename-cancel': this.ui.rename = false; this.focusT('profile-rename'); this.schedule(); break;
      case 'profile-rename-ok': void this.saveName(); break;
      case 'profile-delete':
        if (this.store.profileIds().length <= 1) { this.ui.profileMsg = 'last'; this.schedule(); } else { this.ui.deleteAsk = true; this.ui.deleteId = this.store.activeId(); this.focusT('profile-delete-cancel'); this.schedule(); }
        break;
      case 'profile-delete-cancel': this.ui.deleteAsk = false; this.ui.deleteId = null; this.focusT('profile-delete'); this.schedule(); break;
      case 'profile-delete-ok': { // once: the confirm is gone at once, a second press finds no id
        const id = this.ui.deleteId;
        this.ui.deleteAsk = false; this.ui.deleteId = null; this.focusT('profile-select'); this.schedule();
        if (id !== null) void this.act(() => this.d.app.deleteProfile(id));
        break;
      }
      case 'size-reset': void this.edit((q) => { q.sizes = {}; }, () => this.d.app.applyProfileSizes()); break;
      case 'lock': void this.edit((q) => { q.locked = !q.locked; }); break;
      case 'label-show': void this.edit((q) => { q.label.show = !q.label.show; }); break;
      case 'hotkey-release': if (!this.rel.disabled) void this.edit((q) => { if (q.hotkeyTrigger === 'release') delete q.hotkeyTrigger; else q.hotkeyTrigger = 'release'; }); break;
      case 'hl-on': void this.edit((q) => { q.highlight.on = !q.highlight.on; }); break;
      case 'hide-active': void this.edit((q) => { q.hide.activeClient = !q.hide.activeClient; }); break;
      case 'hide-unless-eve': void this.edit((q) => { q.hide.onlyWhenEveActive = !q.hide.onlyWhenEveActive; }); break;
      case 'other-show': { const turningOn = p.other?.show !== true; void this.edit((q) => { if (q.other?.show === true) delete q.other; else q.other = { show: true }; }); if (turningOn) this.loadExtra(); break; }
      case 'hide-login': void this.edit((q) => { q.hide.login = !q.hide.login; }); break;
      case 'layout-per-active':
        if (p.layoutMode === 'perActive' && this.store.perActiveCount() > 0) { this.ui.offAsk = true; this.focusT('layout-off-cancel'); this.schedule(); }
        else if (p.layoutMode === 'perActive') void this.act(() => this.d.app.turnOffPerActive());
        else void this.edit((q) => { q.layoutMode = 'perActive'; });
        break;
      case 'layout-off-cancel': this.ui.offAsk = false; this.focusT('layout-per-active'); this.schedule(); break;
      case 'layout-off-ok': if (!this.ui.offAsk) break; this.ui.offAsk = false; this.focusT('layout-per-active'); this.schedule(); void this.act(() => this.d.app.turnOffPerActive()); break;
      case 'layout-reset': this.ui.resetAsk = true; this.focusT('layout-reset-cancel'); this.schedule(); break;
      case 'layout-reset-cancel': this.ui.resetAsk = false; this.focusT('layout-reset'); this.schedule(); break;
      case 'undo': this.d.app.undo(); break;
      case 'layout-reset-ok': if (!this.ui.resetAsk) break; this.ui.resetAsk = false; this.focusT('layout-reset'); this.schedule(); void this.act(() => this.d.app.resetLayout()); break;
      case 'char-hide': { const c = this.chars[this.index(btn, 'char-row')]; if (c !== undefined) void this.edit((q) => { q.hide.chars = q.hide.chars.includes(c.key) ? q.hide.chars.filter((k) => k !== c.key) : [...q.hide.chars, c.key]; }); break; }
      case 'char-skip': { const c = this.chars[this.index(btn, 'char-row')]; if (c !== undefined) this.d.app.toggleSkipKey(c.key); break; }
      case 'char-color-set': { const c = this.chars[this.index(btn, 'char-row')]; if (c !== undefined) void this.edit((q) => { q.highlight.perChar[c.key] = q.highlight.color; }); break; }
      case 'char-ph': {
        const c = this.chars[this.index(btn, 'char-row')];
        if (c !== undefined) void this.edit((q) => {
          const ph = q.placeholder ?? (q.placeholder = { all: false, color: PLACEHOLDER_DEFAULT.color, chars: {} });
          if (ph.all) return;
          if (Object.prototype.hasOwnProperty.call(ph.chars, c.key)) delete ph.chars[c.key]; else ph.chars[c.key] = ph.color;
          this.tidyPh(q);
        });
        break;
      }
      case 'ph-all': void this.edit((q) => { const ph = q.placeholder ?? (q.placeholder = { all: false, color: PLACEHOLDER_DEFAULT.color, chars: {} }); ph.all = !ph.all; this.tidyPh(q); }); break;
      case 'char-color-reset': { const c = this.chars[this.index(btn, 'char-row')]; if (c !== undefined) void this.edit((q) => { delete q.highlight.perChar[c.key]; }); break; }
      case 'group-new': void this.edit((q) => {
        if (q.groups.length >= LIMITS.groups) return;
        const names = new Set(q.groups.map((g) => g.name.toLowerCase()));
        let i = q.groups.length + 1;
        while (names.has(`group ${i}`)) i++;
        q.groups.push({ id: newProfileId(q.groups.map((g) => g.id)), name: `Group ${i}`, members: [], forward: [], backward: [], includeLogin: false });
      }); break;
      case 'hostgroups-retry': this.d.app.hostGroups.retry(); break;
      case 'hostgroup-forget': { const v = this.linkOf(btn); if (v !== null) void this.edit((q) => { this.putLinked(q, forget(q.linked ?? [], v.host)); }); break; }
      case 'hostgroup-order-reset': { const v = this.linkOf(btn); if (v !== null) void this.edit((q) => { this.putLinked(q, resetOrder(q.linked ?? [], v.host, v.hostKeys)); }); break; }
      case 'group-delete': { const gid = this.gidOf(btn); void this.edit((q) => { q.groups = q.groups.filter((g) => g.id !== gid); }); break; }
      case 'group-suggest': {
        const v = this.linkOf(btn);
        if (v !== null) {
          void this.edit((q) => {
            const e = q.linked?.find((x) => x.host === v.host);
            if (e !== undefined && (e.forward.length > 0 || e.backward.length > 0)) return;
            const a = setChords(q.linked ?? [], v.host, v.name, 1, [SUGGESTED.forward], v.hostKeys);
            this.putLinked(q, a === null ? null : setChords(a, v.host, v.name, -1, [SUGGESTED.backward], v.hostKeys));
          });
          break;
        }
        const gid = this.gidOf(btn); void this.edit((q) => { const g = q.groups.find((x) => x.id === gid); if (g !== undefined && g.forward.length === 0 && g.backward.length === 0) { g.forward = [SUGGESTED.forward]; g.backward = [SUGGESTED.backward]; } }); break; }
      case 'member-up': case 'member-down': case 'member-remove': if (this.linkOf(btn) !== null) { if (t !== 'member-remove') this.linkedMove(btn, t); } else this.memberAction(btn, t); break;
      case 'chip-on': { const id = btn.closest('[data-chip]')?.getAttribute('data-chip'); if (isChipId(id)) void this.editStatus((q) => { q.chips[id] = !q.chips[id]; }); break; }
      case 'frame-on': void this.editStatus((q) => { q.frame = !q.frame; }); break;
      case 'unverified-show': void this.editStatus((q) => { q.unverified = !q.unverified; }); break;
      case 'statuses-on': void this.editStatus((q) => { q.show = !q.show; }); break;
      case 'notify-on': void this.editStatus((q) => { q.notify.on = !q.notify.on; }); break;
      case 'char-mute': { const c = this.chars[this.index(btn, 'char-row')]; if (c !== undefined) void this.editStatus((q) => { q.muted = q.muted.includes(c.key) ? q.muted.filter((k) => k !== c.key) : [...q.muted, c.key]; }); break; }
      case 'chord-record': { const tg = this.targetOf(btn); if (tg !== null) { this.ui.rec = tg; this.schedule(); } break; }
      case 'chord-remove': this.removeChord(btn); break;
      case 'export': this.exportLayout(); break;
      case 'import': this.importLayout(); break;
      default: {
        const m = /^notify-(\w+)$/.exec(t);
        if (m !== null && NOTIFY_IDS.has(m[1]) && isChipId(m[1])) { const id = m[1]; void this.editStatus((q) => { q.notify.per[id] = !q.notify.per[id]; }); }
      }
    }
  }

  private async saveName(): Promise<void> {
    const name = this.ui.renameVal;
    const bad = this.store.nameProblem(name);
    if (bad !== null) { this.ui.profileMsg = bad; this.schedule(); return; }
    this.ui.rename = false;
    this.focusT('profile-rename');
    await this.act(() => this.store.renameProfile(name));
  }

  private async pickLook(btn: HTMLElement): Promise<void> {
    const l = btn.getAttribute('data-look');
    if (!isLook(l)) return;
    this.pending = () => this.root.querySelector(`[data-t="look"] button[data-look="${l}"]`);
    await this.edit((q) => { q.look = l; });
  }

  private async pickAnchor(btn: HTMLElement): Promise<void> {
    const grp = btn.closest('[data-t]') as HTMLElement | null;
    const a = btn.getAttribute('data-anchor') as Anchor9 | null;
    if (grp === null || a === null) return;
    if (grp.getAttribute('data-t') === 'zoom-anchor') await this.edit((q) => { q.zoomAnchor = a; });
    else if (grp.getAttribute('data-t') === 'label-anchor') await this.edit((q) => { q.label.anchor = a; });
  }

  private memberAction(btn: HTMLElement, t: string): void {
    const n = this.groupOf(btn), gid = this.gidOf(btn);
    const i = this.memberIn(btn);
    const key = this.mkeys[n]?.[i];
    if (gid === null || key === undefined) return;
    // the focus follows the moved member (its button may be disabled at an end: the other direction then); read when the view is drawn again
    this.pending = () => {
      const gi = this.p.groups.findIndex((g) => g.id === gid);
      const g = this.p.groups[gi];
      const lis = [...(this.root.querySelectorAll('[data-t="group"]')[gi]?.querySelectorAll('[data-t="member"]') ?? [])];
      const at = t === 'member-remove' ? Math.min(i, (g?.members.length ?? 1) - 1) : Math.max(g?.members.indexOf(key) ?? 0, 0);
      const li = lis[Math.max(at, 0)];
      const b = li?.querySelector(`[data-t="${t}"]:not([disabled])`) ?? li?.querySelector('[data-t="member-up"]:not([disabled]),[data-t="member-down"]:not([disabled])') ?? null;
      return (b ?? this.root.querySelectorAll('[data-t="member-add"]')[gi] ?? null) as HTMLElement | null;
    };
    void this.edit((q) => {
      const g = q.groups.find((x) => x.id === gid);
      const at = g === undefined ? -1 : g.members.indexOf(key);
      if (g === undefined || at < 0) return;
      if (t === 'member-remove') g.members.splice(at, 1);
      else { const j = t === 'member-up' ? at - 1 : at + 1; if (j >= 0 && j < g.members.length) { const [m] = g.members.splice(at, 1); g.members.splice(j, 0, m); } }
    });
  }

  private removeChord(btn: HTMLElement): void {
    const chip = btn.closest('[data-t="chord"]');
    const tg = this.targetOf(btn);
    if (chip === null || tg === null) return;
    const i = chordIndexOf([...(chip.parentElement?.querySelectorAll('[data-t="chord"]') ?? [])].map((c) => c.getAttribute('data-bid') ?? ''), chip.getAttribute('data-bid') ?? ''); // its place among the chips of its own field
    if (i < 0) return;
    this.focusRecord(tg);
    void this.edit((q) => { const l = this.listOf(q, tg).slice(); l.splice(i, 1); this.setList(q, tg, l); });
  }

  /** A placeholder that says nothing (all off, default colour, no characters) is removed, not stored. */
  private tidyPh(q: Profile): void {
    const ph = q.placeholder;
    if (ph !== undefined && !ph.all && ph.color === PLACEHOLDER_DEFAULT.color && Object.keys(ph.chars).length === 0) delete q.placeholder;
  }

  private onChange(e: Event): void {
    const el = e.target as HTMLInputElement | HTMLSelectElement;
    const t = el.getAttribute('data-t');
    if (t === null) return;
    const num = (): number => Number((el as HTMLInputElement).value);
    if (isHoldField(t)) { this.numberTyped(holdNumber(t.slice(5) as HoldId), el.value, 'now'); return; }
    switch (t) {
      case 'profile-select': void this.act(() => this.d.app.switchProfile(el.value)); break;
      case 'profile-accent': void this.edit((q) => { q.accent = (el as HTMLInputElement).value; }); break;
      case 'size-w': case 'size-h': {
        const v = Math.round(num());
        if (el.value.trim() === '' || !Number.isFinite(v)) { this.schedule(); break; } // an empty field is not a size: the old value is drawn again
        void this.edit((q) => { if (t === 'size-w') q.size.width = clamp(v, [LIMITS.sizeMin.width, LIMITS.sizeMax.width]); else q.size.height = clamp(v, [LIMITS.sizeMin.height, LIMITS.sizeMax.height]); }, () => this.d.app.applyProfileSizes());
        break;
      }
      case 'opacity': { const v = num() / 100; void this.edit((q) => { q.opacity = clamp(v, LIMITS.opacity); }); break; }
      case 'label-color': void this.edit((q) => { q.label.color = el.value; }); break;
      case 'thot': case 'tolerance': case 'extrawait': this.numberTyped(t, el.value, 'now'); break;
      case 'label-bg': void this.edit((q) => { q.label.bg = el.value; }); break;
      case 'label-bg-opacity': { const v = Math.round(num()); if (Number.isFinite(v)) void this.edit((q) => { q.label.bgOpacity = clamp(v, LIMITS.bandOpacity); }); break; }
      case 'label-font': void this.edit((q) => { q.label.font = el.value.trim() === '' ? 'sans-serif' : el.value.slice(0, 64); }); break;
      case 'label-px': { const v = Math.round(num()); if (el.value.trim() !== '' && Number.isFinite(v)) void this.edit((q) => { q.label.px = clamp(v, [8, 48]); }); else this.schedule(); break; }
      case 'hl-width': { const v = Math.round(num()); void this.edit((q) => { q.highlight.width = clamp(v, LIMITS.highlightWidth); }); break; }
      case 'hl-color': void this.edit((q) => { q.highlight.color = el.value; }); break;
      case 'char-zoom-anchor': {
        const c = this.chars[this.index(el, 'char-row')], v = el.value;
        if (c === undefined || (v !== '' && !ANCHORS9.includes(v as Anchor9))) { this.schedule(); break; }
        void this.edit((q) => {
          if (v === '') { if (q.zoomAnchors !== undefined) { delete q.zoomAnchors[c.key]; if (Object.keys(q.zoomAnchors).length === 0) delete q.zoomAnchors; } }
          else (q.zoomAnchors ??= {})[c.key] = v as Anchor9;
        });
        break;
      }
      case 'char-ph-color': { const c = this.chars[this.index(el, 'char-row')]; if (c !== undefined) void this.edit((q) => { if (q.placeholder !== undefined && Object.prototype.hasOwnProperty.call(q.placeholder.chars, c.key)) q.placeholder.chars[c.key] = el.value; }); break; }
      case 'ph-color': void this.edit((q) => { const ph = q.placeholder ?? (q.placeholder = { all: false, color: PLACEHOLDER_DEFAULT.color, chars: {} }); ph.color = el.value; this.tidyPh(q); }); break;
      case 'label-outline-color': void this.edit((q) => { if ((q.label.outlineWidth ?? 0) > 0) q.label.outlineColor = el.value; }); break;
      case 'label-outline-width': {
        const v = Math.round(num());
        if (el.value.trim() === '' || !Number.isFinite(v)) { this.schedule(); break; }
        void this.edit((q) => { const w = clamp(v, LIMITS.outlineWidth); if (w === 0) { delete q.label.outlineWidth; delete q.label.outlineColor; } else q.label.outlineWidth = w; });
        break;
      }
      case 'char-color-input': { const c = this.chars[this.index(el, 'char-row')]; if (c !== undefined) void this.edit((q) => { q.highlight.perChar[c.key] = el.value; }); break; }
      case 'group-name': { const gid = this.gidOf(el); const v = cleanProfileName(el.value); void this.edit((q) => { const g = q.groups.find((x) => x.id === gid); if (v !== '' && g !== undefined) g.name = v; }); break; }
      case 'region-name': { const id = this.regionId(el), v = cleanProfileName(el.value); if (id !== null && v !== '') this.regionOp(() => this.d.app.updateRegion(id, { name: v })); else this.schedule(); break; }
      case 'region-x': case 'region-y': case 'region-w': case 'region-h': this.regionRect(el); break;
      case 'member-add': {
        if (el.closest('[data-t="region"]') !== null) { this.regionMemberAdd(el); break; }
        const n = this.groupOf(el), gid = this.gidOf(el);
        const key = el.value;
        if (key === '') break;
        this.pending = () => this.root.querySelectorAll<HTMLElement>('[data-t="member-add"]')[n] ?? null;
        void this.edit((q) => { const g = q.groups.find((x) => x.id === gid); if (g !== undefined && !g.members.includes(key) && g.members.length < LIMITS.members) g.members.push(key); });
        break;
      }
      default: break;
    }
  }

  private onInput(e: Event): void {
    const el = e.target as HTMLInputElement;
    const t = el.getAttribute('data-t');
    if (t === 'profile-name') { // no redraw per keystroke (an input method's composition would break): the Save button follows, the rest is drawn on Save or Enter
      this.ui.renameVal = el.value;
      const ok = this.root.querySelector<HTMLButtonElement>('[data-t="profile-rename-ok"]');
      if (ok !== null) ok.disabled = this.store.nameProblem(el.value) !== null;
    }
    else if (t === 'thot' || t === 'tolerance' || t === 'extrawait') this.numberTyped(t, el.value, 'pause');
    else if (t !== null && isHoldField(t)) this.numberTyped(holdNumber(t.slice(5) as HoldId), el.value, 'pause');
    else if (t === 'opacity' || t === 'hl-width' || t === 'label-bg-opacity') { const v = el.nextElementSibling; if (v !== null) v.textContent = `${el.value}${t === 'hl-width' ? ' px' : '%'}`; }
  }

  private onKeyRoot(e: KeyboardEvent): void {
    const el = e.target as HTMLElement;
    if (e.key === 'Escape') {
      if (this.ui.deleteAsk) { this.ui.deleteAsk = false; this.focusT('profile-delete'); this.schedule(); e.preventDefault(); }
      else if (this.ui.resetAsk) { this.ui.resetAsk = false; this.focusT('layout-reset'); this.schedule(); e.preventDefault(); }
      else if (this.ui.offAsk) { this.ui.offAsk = false; this.focusT('layout-per-active'); this.schedule(); e.preventDefault(); }
      else if (this.ui.rename) { this.ui.rename = false; this.focusT('profile-rename'); this.schedule(); e.preventDefault(); }
      return;
    }
    if (e.key === 'Enter' && el.getAttribute('data-t') === 'profile-name') { e.preventDefault(); void this.saveName(); return; }
    if (el.getAttribute('role') === 'radio' && /^Arrow(Left|Right|Up|Down)$/.test(e.key)) {
      const radios = [...(el.parentElement?.querySelectorAll('[role="radio"]:not([disabled])') ?? [])] as HTMLElement[];
      const i = radios.indexOf(el);
      const j = (i + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1) + radios.length) % radios.length;
      e.preventDefault();
      if (radios[j] !== undefined && radios[j].getAttribute('data-look') !== null) { void this.pickLook(radios[j]); return; } // the Status look cards (pickLook keeps the focus on the new card)
      if (radios[j] !== undefined) {
        const g = el.parentElement?.getAttribute('data-t'), a = radios[j].getAttribute('data-anchor');
        this.pending = () => this.root.querySelector(`[data-t="${g}"] [data-anchor="${a}"]`);
        void this.pickAnchor(radios[j]);
      }
    }
  }

  /** While a chord is being recorded every key press is the chord's: Esc alone cancels, a lone modifier waits for the key, the first full chord is added. */
  private onKeyCapture(e: KeyboardEvent): void {
    if (this.drag !== null && e.key === 'Escape') { this.cancelDrag(); e.preventDefault(); return; }
    const tg = this.ui.rec;
    if (tg === null) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) { this.ui.rec = null; this.focusRecord(tg); this.schedule(); return; }
    const chord = captureChord({ key: e.key, code: e.code !== '' ? e.code : /^F([1-9]|1[0-9]|2[0-4])$/.test(e.key) ? e.key : '', ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, metaKey: e.metaKey, repeat: e.repeat });
    if (chord === null) return;
    this.ui.rec = null;
    this.focusRecord(tg);
    void this.edit((q) => { const l = this.listOf(q, tg); if (!l.includes(chord) && l.length < LIMITS.chordsPerAction) this.setList(q, tg, [...l, chord]); });
    this.schedule();
  }

  // ---- reordering members by dragging the handle (the buttons are the keyboard route) --------------------------------------------------------
  private onPointerDown(e: PointerEvent): void {
    const h = (e.target as HTMLElement).closest('[data-t="member-handle"]');
    if (h === null || e.button !== 0 || this.readonly) return;
    const li = h.closest('[data-t="member"]') as HTMLElement | null;
    if (li === null) return;
    const rn = this.index(li, 'region');
    if (li.closest('[data-t="region"]') !== null) {
      const at = [...(li.parentElement?.querySelectorAll('[data-t="member"]') ?? [])].indexOf(li);
      const rkey = this.rmem[rn]?.[at], rid = this.rids[rn];
      if (rkey === undefined || rid === undefined) return;
      this.beginDrag({ gid: rid, region: true, key: rkey }, li, at);
      this.capture(h, e);
      e.preventDefault();
      return;
    }
    const lv = this.linkOf(li);
    const gid = lv !== null ? lv.host : this.gidOf(li);
    const lis = [...(li.parentElement?.querySelectorAll('[data-t="member"]') ?? [])];
    const key = lv !== null ? (lv.locked || lv.state !== 'live' ? undefined : lv.rows[lis.indexOf(li)]?.key ?? undefined) : this.mkeys[this.groupOf(li)]?.[lis.indexOf(li)];
    if (gid === null || key === undefined) return;
    this.beginDrag({ gid, ...(lv !== null ? { host: lv.host } : {}), key }, li, lis.indexOf(li));
    this.capture(h, e);
    e.preventDefault();
  }
  /** Keeps the pointer events on the handle while the button is down (not in a fake DOM). */
  private capture(h: Element, e: PointerEvent): void { try { (h as HTMLElement).setPointerCapture?.(e.pointerId); } catch { /* the pointer is gone */ } }
  private beginDrag(who: { gid: string; region?: true; host?: string; key: string }, li: HTMLElement, at: number): void {
    const drop = document.createElement('li');
    drop.className = 'mc-drop';
    drop.setAttribute('data-t', 'member-drop');
    drop.setAttribute('aria-hidden', 'true');
    li.setAttribute('data-state', 'dragging');
    li.after(drop);
    this.drag = { ...who, from: at, li, drop, to: at };
  }
  /** Ends a drag without moving anything (Escape, pointercancel, a lost capture, a release outside the window, or the dragged row gone from the page). */
  private cancelDrag(): void {
    const d = this.drag;
    if (d === null) return;
    this.drag = null;
    d.drop.remove();
    d.li.removeAttribute('data-state');
  }
  private onPointerMove(e: PointerEvent): void {
    const d = this.drag;
    if (d === null) return;
    if (e.buttons === 0 || !this.root.contains(d.li)) { this.cancelDrag(); return; } // the button was released outside the window, or a redraw took the row out of the page
    const ul = d.li.parentElement;
    if (ul === null) return;
    const lis = [...ul.querySelectorAll('[data-t="member"]')] as HTMLElement[];
    let to = lis.length;
    for (let i = 0; i < lis.length; i++) { const r = lis[i].getBoundingClientRect(); if (e.clientY < r.top + r.height / 2) { to = i; break; } }
    d.to = to;
    const ref = lis[to];
    if (ref === undefined) ul.append(d.drop); else if (ref !== d.li) ref.before(d.drop);
  }
  private onPointerUp(_e: PointerEvent): void {
    const d = this.drag;
    if (d === null) return;
    if (!this.root.contains(d.li)) { this.cancelDrag(); return; }
    this.drag = null;
    d.drop.remove();
    d.li.removeAttribute('data-state');
    const to = d.to > d.from ? d.to - 1 : d.to; // the dragged item leaves its place first
    if (to === d.from) return;
    if (d.region === true) { const id = d.gid, key = d.key; this.regionOp(() => this.d.app.moveMember(id, key, to)); return; }
    if (d.host !== undefined) {
      const v = this.lview.find((x) => x.host === d.host);
      if (v === undefined) return;
      const keys = v.rows.map((r) => r.key);
      const [m] = keys.splice(d.from, 1);
      keys.splice(Math.min(Math.max(to, 0), keys.length), 0, m);
      void this.edit((q) => { this.putLinked(q, setOrder(q.linked ?? [], v.host, v.name, keys.filter((k): k is CharKey => k !== null), v.hostKeys)); });
      return;
    }
    void this.edit((q) => { const g = q.groups.find((x) => x.id === d.gid); const at = g === undefined ? -1 : g.members.indexOf(d.key); if (g === undefined || at < 0) return; const [m] = g.members.splice(at, 1); g.members.splice(Math.min(Math.max(to, 0), g.members.length), 0, m); });
  }

  // ---- backup: the files calls are made from the click handler itself ------------------------------------------------------------------------
  /** Makes the export text for the state of NOW: when something changed while it was being made, it is made again (a few tries). */
  private async prepare(): Promise<void> {
    for (let tries = 0; tries < 4 && this.prepared?.stamp !== this.stamp; tries++) {
      if (this.preparing === null) {
        const stamp = this.stamp;
        this.preparing = this.store.snapshot().then((s) => {
          const r = exportDocWithReport(s);
          this.prepared = { stamp, text: r.text, omitted: r.omitted, left: s.left };
        }).catch(() => { this.prepared = null; }).finally(() => { this.preparing = null; });
      }
      await this.preparing;
    }
  }

  private exportLayout(): void {
    const files = this.d.eve.files;
    if (files === undefined || this.ui.busy) return;
    this.ui.busy = true;
    this.ui.backup = null;
    this.schedule();
    const go = async (): Promise<void> => {
      // The text is prepared while the pointer is over the button, so this usually runs at once inside the click (the host wants a click or key press at most 1 s before).
      const text = (): { text: string; omitted: { profiles: number; layouts: number; capped: number }; left: number } | null => (this.prepared?.stamp === this.stamp ? this.prepared : null);
      let ready = text();
      if (ready === null) { await this.prepare(); ready = text(); }
      if (ready === null) { this.ui.backup = backupLine({ op: 'export', code: 'unavailable' }); return; }
      try {
        const saved = await files.saveText({ suggestedName: 'multiclient-layout.json', text: ready.text, extensions: ['json'] });
        this.ui.backup = saved ? backupLine({ op: 'export', ok: { omitted: ready.omitted, left: ready.left } }) : null;
      } catch (err) { this.ui.backup = backupLine({ op: 'export', code: codeOf(err) }); }
    };
    void go().finally(() => { this.ui.busy = false; this.schedule(); });
  }

  private importLayout(): void {
    const files = this.d.eve.files;
    if (files === undefined || this.ui.busy) return;
    const have = this.store.profileIds().length;
    this.ui.backup = null;
    if (have >= LIMITS.profiles) { this.ui.backup = backupLine({ op: 'import', code: 'full', have }); this.schedule(); return; }
    this.ui.busy = true;
    this.schedule();
    const go = async (): Promise<void> => {
      let text: string | null;
      try { text = await files.openText({ extensions: ['json'] }); } catch (err) { this.ui.backup = backupLine({ op: 'import', code: codeOf(err) }); return; }
      if (text === null) return; // cancelled
      const r = importDoc(text, { takenProfileIds: this.store.profileIds(), takenProfileNames: this.store.profiles().map((x) => x.name), localNames: this.store.names(), hostGroups: this.d.app.hostGroups.importGroups() });
      if (!r.ok) { this.ui.backup = backupLine({ op: 'import', code: r.error }); return; }
      try {
        const res = await this.d.app.importProfiles(r.profiles, r.layouts);
        // what the Store kept, not what the file offered: the line counts the layouts that were stored and every entry left out on the way
        this.ui.backup = backupLine({ op: 'import', ok: { profiles: res.ids.length, layouts: res.layouts, remapped: r.remapped, dropped: r.dropped + res.dropped, linkedDropped: r.linkedDropped } });
      } catch (err) {
        const c = codeOf(err);
        this.ui.backup = backupLine({ op: 'import', code: c === 'limit' ? 'full' : c === 'readonly' || c === 'unread' || c === 'index' ? 'readonly' : 'save_failed', have: this.store.profileIds().length });
      }
    };
    void go().finally(() => { this.ui.busy = false; this.schedule(); });
  }
}

export function mountSettings(root: HTMLElement, deps: ViewDeps): SettingsView { return new SettingsView(root, deps); }

// The board's lists, kept in the module so the parity test can read them.
export const BOARD_LISTS = { CLASSES, HOOKS, STATES };
