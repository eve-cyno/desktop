// The words of the settings view and the mapping from what the host answered to the lines the view shows. Pure: the DOM is built in pages/settings-view.ts.
// Texts are the design board's (plugin-multiclient-settings), one place for them so a test can pin them.
import type { HotkeyResult } from '@eve-cyno/plugin-api';
import { allBindings, duplicateChords, linuxRisky, parseBindingId, windowsRisky } from './hotkeys.js';
import { LIMITS } from './limits.js';
import { HOLD_DEFAULT_S, STATUS_LIMITS } from './statussettings.js';
import type { Anchor9, CharKey, Profile } from './types.js';
import { HOLD_IDS } from '../vendor/gamelog-state/index.js';
import type { ChipId, HoldId } from '../vendor/gamelog-state/index.js';

export type LineState = 'taken' | 'invalid' | 'os_refused' | 'unsupported' | 'portal' | 'pending' | 'busy' | 'f13' | 'dup' | 'winnum' | 'over64';
export type Icon = 'ok' | 'warn' | 'bad' | 'info';
export interface HotkeyLine { bid: string; state: LineState; label: string; chord: string; text: string; icon: Icon }

const HOTKEY: Record<LineState, { icon: Icon; text: string }> = {
  taken: { icon: 'bad', text: 'Another plugin already uses this key combination.' },
  invalid: { icon: 'bad', text: 'This is not a valid key combination.' },
  os_refused: { icon: 'bad', text: 'The system refused this key. Another program may hold it, or this keyboard has no such key.' },
  unsupported: { icon: 'bad', text: 'Global hotkeys are not available on this system.' },
  pending: { icon: 'info', text: 'Waiting for the desktop to register this key. This can take a moment.' },
  busy: { icon: 'warn', text: 'Not registered yet: the app was too busy. Edit any hotkey to try again.' },
  portal: { icon: 'warn', text: "The desktop has not assigned this key yet. Confirm it in your desktop's shortcut settings." },
  f13: { icon: 'warn', text: 'F13 to F24 often have no key on Linux, so the system may not register this key.' },
  dup: { icon: 'warn', text: 'The same key combination is set for another action in this profile. Only the first one works.' },
  winnum: { icon: 'warn', text: 'Shift with a numpad key does not fire on Windows.' },
  over64: { icon: 'bad', text: `Not registered: at most ${LIMITS.bindings} hotkeys can be active and this one came last. Remove another hotkey to free a slot.` },
};

/** The lines under the hotkey fields: one per problem, keyed by the binding id (never by position). A binding that works has none.
 *  `results` are the host's answers to the last `register`; `pending` = a register call is running (or is being asked again after `rate_limited`); `failedWith` =
 *  that call failed as a whole (then every binding shows the system refusal, or the busy line when the host's call cap refused it for longer than the plugin
 *  asks again: that is no refusal of the key); `overflow` = ids over the 64 limit; `linux` = whether F13-F24 are a Linux risk (a result with path win32 says otherwise). */
export function hotkeyLines(p: Profile, names: Record<CharKey, string>, results: readonly HotkeyResult[], o: { overflow: readonly string[]; pending: boolean; failedWith: string | null; linux: boolean }): HotkeyLine[] {
  const byId = new Map<string, HotkeyResult>();
  for (const r of results) byId.set(r.id, r);
  const dups = new Set(duplicateChords(p));
  const seen = new Set<string>();
  const out: HotkeyLine[] = [];
  for (const b of allBindings(p, names)) {
    const act = parseBindingId(b.id);
    const label = act?.kind === 'activate' && !Object.prototype.hasOwnProperty.call(names, act.key) ? 'Unknown character activate' : b.label;
    const line = (state: LineState): void => { out.push({ bid: b.id, state, label, chord: b.chord ?? '', text: HOTKEY[state].text, icon: HOTKEY[state].icon }); };
    if (b.chord === null) { line('invalid'); continue; }
    const first = !seen.has(b.chord);
    seen.add(b.chord);
    if (!first && dups.has(b.chord)) { line('dup'); continue; } // buildBindings dropped this one
    if (o.overflow.includes(b.id)) { line('over64'); continue; }
    if (o.failedWith !== null) { line(o.failedWith === 'rate_limited' ? 'busy' : 'os_refused'); continue; }
    const r = byId.get(b.id);
    if (r === undefined) { if (o.pending) line('pending'); continue; }
    if (!r.ok) { line(r.reason !== undefined && ['taken', 'invalid', 'os_refused', 'unsupported'].includes(r.reason) ? r.reason : 'os_refused'); continue; }
    if (r.path === 'portal' && r.assigned === false) { line('portal'); continue; }
    if (linuxRisky(b.chord) && o.linux && r.path !== 'win32') line('f13');
    else if (windowsRisky(b.chord)) line('winnum');
  }
  return out;
}

// ---- previews of other programs (board-mc-rest-settings-2026-11-17) ----------------------------------------------------------------------
export const OTHER_COPY = {
  label: 'Show previews of other programs',
  sub: "Adds a thumbnail for each window of the programs you listed in Settings → Hotkeys and thumbnails. The label is the program's window class, never its window title.",
  listed: 'Listed programs (change them in Settings → Hotkeys and thumbnails):',
  none: 'No program is listed yet. Add window classes in Settings → Hotkeys and thumbnails, and their windows show here.',
} as const;

// ---- Fire hotkeys on key release (board-mc-rest-settings-2026-11-17) ----------------------------------------------------------------------
export const RELEASE_COPY = {
  label: 'Fire hotkeys on key release',
  sub: 'A hotkey fires when you let go of its key, instead of when you press it.',
  /** Some registered chords use the desktop's shortcut portal and fire on press. */
  some: (n: number): string => `${n} ${n === 1 ? 'hotkey uses' : 'hotkeys use'} your desktop's shortcut portal and fire on key press.`,
  all: "Your desktop's shortcut portal fires these hotkeys on key press.",
  mark: 'fires on press',
} as const;
export interface ReleaseState { on: boolean; disabled: boolean; note: string; /** binding ids that were asked to fire on release and fire on press */ press: ReadonlySet<string> }
/** The switch, its line and the chords that carry the "fires on press" mark. The mark and the lines exist only while the setting is on (a release was asked for) and only from
 *  the host's answer: a registered chord (ok) whose result says `trigger: 'press'`. Nothing registered yet, a register still running or a failed one: no line, no mark. */
export function releaseState(p: Profile, results: readonly HotkeyResult[], o: { pending: boolean; failedWith: string | null }): ReleaseState {
  const on = p.hotkeyTrigger === 'release';
  const none: ReleaseState = { on, disabled: false, note: '', press: new Set() };
  if (!on || o.pending || o.failedWith !== null) return none;
  const reg = results.filter((r) => r.ok);
  const press = new Set(reg.filter((r) => r.trigger === 'press').map((r) => r.id));
  if (reg.length === 0 || press.size === 0) return none;
  const every = press.size === reg.length;
  return { on, disabled: every, note: every ? RELEASE_COPY.all : RELEASE_COPY.some(press.size), press };
}

// ---- profile bar -------------------------------------------------------------------------------------------------------------------------------------
export type ProfileLineState = 'loading' | 'name_empty' | 'name_dup' | 'last' | 'newer' | 'invalid' | 'save_failed';
const PROFILE: Record<ProfileLineState, { icon: Icon; text: string }> = {
  loading: { icon: 'info', text: 'Reading the saved settings…' },
  name_empty: { icon: 'warn', text: 'Enter a name.' },
  name_dup: { icon: 'warn', text: 'Another profile already has this name.' },
  last: { icon: 'warn', text: 'A profile is always kept, so the last one cannot be deleted.' },
  newer: { icon: 'warn', text: 'This profile was saved by a newer version of the plugin. It is left unchanged and cannot be edited here.' },
  invalid: { icon: 'warn', text: 'The saved profile could not be read. It is left unchanged and cannot be edited here.' },
  save_failed: { icon: 'bad', text: 'Your last change could not be saved. It stays on screen but is lost when the plugin restarts.' },
};
export function profileLine(state: ProfileLineState): { state: string; icon: Icon; text: string } { return { state: state === 'loading' ? 'info' : state, ...PROFILE[state] }; }

/** Where a chord is among the chips of its own field, from the binding ids of those chips (g0.f1 is the second Next chord of group 0). -1 when it is not there. */
export function chordIndexOf(bids: readonly string[], bid: string): number { return bids.indexOf(bid); }

// ---- backup ------------------------------------------------------------------------------------------------------------------------------------------
export type BackupLine = { op: 'import' | 'export'; state: 'ok' | 'err' | 'busy' | 'info'; code: string; icon: Icon; text: string; sub: string };
type BackupIn =
  | { op: 'import' | 'export'; code: string; have?: number }
  | { op: 'import'; ok: { profiles: number; layouts: number; remapped: number; dropped: number; linkedDropped?: number } }
  | { op: 'export'; ok: { omitted: { profiles: number; layouts: number; capped?: number }; left?: number } };
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const NOTHING = 'Nothing was changed.';
/** The Fenris Creations disclaimer (board-legal-footers-2026-11-10, L-MC): the text of footer.mc-legal, the same in every plugin and the host. */
export const LEGAL = 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.';

/** The board says "Allow it in Settings → Plugins → Multi-client"; that is wrong: file access is given by the install or update permission prompt. */
export const NOFILES = { text: 'File access was not granted to this plugin.', sub: 'Reinstall or update the plugin and allow file access when asked.' };
/** The board's app-setting line names "EVE-Cyno Settings → Multi-client"; the real path is Settings → Plugins → Multi-client. */
export const APP_NOTE = ' Change in Settings → Plugins → Multi-client.';
const WINDOW = 'The dialog opens only right after a click or key press in this window.';

/** The result line of an export or import, from importDoc's error codes, the files error codes, or the counts of a success. */
export function backupLine(r: BackupIn): BackupLine {
  const line = (state: BackupLine['state'], code: string, icon: Icon, text: string, sub = ''): BackupLine => ({ op: r.op, state, code, icon, text, sub });
  if ('ok' in r) {
    if ('omitted' in r.ok) {
      const o = r.ok.omitted;
      const left = o.profiles + o.layouts > 0 ? ` Left out to stay under 1 MiB: ${[o.profiles > 0 ? plural(o.profiles, 'profile', 'profiles') : '', o.layouts > 0 ? plural(o.layouts, 'layout', 'layouts') : ''].filter(Boolean).join(', ')}.` : '';
      const cap = o.capped ?? 0;
      const capped = cap > 0 ? ` ${plural(cap, 'layout', 'layouts')} over the limit of ${LIMITS.overlays + 1} per profile ${cap === 1 ? 'was' : 'were'} left out.` : '';
      const unread = (r.ok.left ?? 0) > 0 ? ` ${plural(r.ok.left ?? 0, 'profile', 'profiles')} that ${(r.ok.left ?? 0) === 1 ? 'is' : 'are'} unreadable or from a newer version ${(r.ok.left ?? 0) === 1 ? 'was' : 'were'} left out.` : '';
      return line('ok', '', 'ok', 'Layout saved.', `The file lists character names.${left}${capped}${unread}`);
    }
    const m = r.ok;
    const bits = [m.remapped > 0 ? `${plural(m.remapped, 'character', 'characters')} matched by name.` : '', m.dropped > 0 ? `${plural(m.dropped, 'entry', 'entries')} ${m.dropped === 1 ? 'was' : 'were'} left out (no matching character, invalid, or over a limit).` : '', (m.linkedDropped ?? 0) > 0 ? `Hotkeys and order of ${plural(m.linkedDropped ?? 0, 'character group', 'character groups')} from EVE-Cyno were not imported: this EVE-Cyno has no matching group.` : ''].filter(Boolean);
    return line('ok', '', 'ok', `Imported ${plural(m.profiles, 'profile', 'profiles')} with ${plural(m.layouts, 'layout', 'layouts')}.`, bits.join(' '));
  }
  const c = r.code;
  if (c === 'rate_limited') return line('busy', c, 'warn', 'A file dialog is already open.');
  if (c === 'not_permitted') return line('busy', c, 'warn', 'Press the button once more to open the file dialog.', WINDOW);
  if (r.op === 'export') return line('err', c, 'bad', 'The file could not be written. Nothing was saved.');
  const none = (text: string): BackupLine => line('err', c, 'bad', text, NOTHING);
  switch (c) {
    case 'full': return none(`You have ${String(r.have ?? LIMITS.profiles)} of ${LIMITS.profiles} profiles. Delete one to import.`);
    case 'too_large': return none('That file is larger than 1 MiB, so it cannot be a layout file.');
    case 'not_json': return none('That file is not valid JSON.');
    case 'wrong_format': return none('That is not an EVE-Cyno multi-client layout file.');
    case 'newer_version': return none('That file was written by a newer version of this plugin. Update the plugin and try again.');
    case 'empty': return none('That file holds no profiles.');
    case 'unavailable': return none('That file could not be read as text.');
    case 'save_failed': return none('Your profiles could not be saved.');
    case 'readonly': return none('The stored profile is read-only, so nothing was imported.');
    default: return none('That file could not be imported.');
  }
}

/** The label picker has six places (top and bottom, left centre right): a stored l/c/r is shown as the bottom place of its column. */
export function labelAnchorOf(a: Anchor9): 'tl' | 't' | 'tr' | 'bl' | 'b' | 'br' {
  if (a === 'l') return 'bl';
  if (a === 'c') return 'b';
  if (a === 'r') return 'br';
  return a;
}

// ---- character groups from EVE-Cyno (board-host-groups-2026-11-06) ---------------------------------------------------------------
/** The words of the section "Character groups from EVE-Cyno". `>` and the curly apostrophe are the board's characters. */
export const HOSTGROUPS = {
  h2: 'Character groups from EVE-Cyno',
  scope: 'From EVE-Cyno',
  p: 'Groups you make in EVE-Cyno (Settings > Characters) show here, ready for Next and Previous hotkeys. Members come from EVE-Cyno; the cycle order and the hotkeys are kept per profile.',
  noPermission: { h: 'Character groups need the Characters permission', p: 'EVE-Cyno can pass this plugin the character groups you made in Settings > Characters, so you can cycle through them here. Allow Characters for this plugin in EVE-Cyno’s plugin settings.' },
  empty: { h: 'No character groups yet', p: 'Make a group in EVE-Cyno (Settings > Characters) and it shows here, ready for hotkeys.' },
  error: { h: 'Character groups could not be read', p: 'EVE-Cyno could not list your character groups (the character vault may be locked). They show again when it can be read.', retry: 'Retry' },
  last: 'Character groups could not be read just now; this is the last list.',
  gone: 'Not in EVE-Cyno now',
  forget: 'Forget group',
  goneNote: 'This group was deleted or emptied in EVE-Cyno, or this plugin may not see its members. Its hotkeys and order are kept and come back with the group. Until then its hotkeys stay taken: the game does not get those keys, and a press does nothing.',
  unknown: 'Members show when EVE-Cyno lists this group.',
  membersNote: 'Add or remove members in EVE-Cyno: Settings > Characters.',
  orderReset: 'Use the EVE-Cyno order',
  full: `At most ${LIMITS.linked} character groups keep their own order or hotkeys. Forget a group that is not in EVE-Cyno now, or clear the hotkeys and the order of one, to free a place.`,
  nameLabel: 'Group name, set in EVE-Cyno',
  /** "<shown> of <N> groups shown" */
  limit: (shown: number, n: number): string => `${shown} of ${n} groups shown`,
} as const;
/** The Cycle groups section's subtitle (changed with the host groups board). */
export const GROUPS_SUB = 'Each group has its own members, order and next/previous hotkeys. A hotkey switches one client per press. Groups made in EVE-Cyno are listed below.';

// ---- statuses ----------------------------------------------------------------------------------------------------------------------------------------
export type StatusNumber = 'thot' | 'tolerance' | 'extrawait' | `hold-${HoldId}`;
export const holdNumber = (id: HoldId): StatusNumber => `hold-${id}`;
export const isHoldNumber = (t: StatusNumber): t is `hold-${HoldId}` => t.startsWith('hold-');
/** The hold id of a hold number field (`hold-tackled` gives `tackled`). */
export const holdIdOf = (t: `hold-${HoldId}`): HoldId => t.slice(5) as HoldId;
/** The chip word of a hold row, as the board writes it (the label of the row and the start of its error line). */
const HOLD_WORD: Readonly<Record<HoldId, string>> = { tackled: 'Tackled', attack: 'Under attack', jammed: 'Jammed', miningStopped: 'Mining stopped', miningStalled: 'Mining stalled', repaired: 'Being repaired' };
const STATUS_NUMBER: Record<StatusNumber, { label: string; range: readonly [number, number] }> = {
  ...(Object.fromEntries(HOLD_IDS.map((id) => [holdNumber(id), { label: `${HOLD_WORD[id]} hold`, range: STATUS_LIMITS.holdS[id] }])) as Record<`hold-${HoldId}`, { label: string; range: readonly [number, number] }>),
  thot: { label: 'Under attack threshold', range: STATUS_LIMITS.tHot },
  tolerance: { label: 'Mining stall tolerance', range: STATUS_LIMITS.tolerancePct },
  extrawait: { label: 'Extra wait', range: STATUS_LIMITS.stallExtraWaitS },
};
const SHOWN_MAX = 12;
/** What was typed in a status number field: a whole number in range (a fraction is rounded), or the board's error line. `shown` is the typed text as the line quotes it. */
export function statusNumber(t: StatusNumber, raw: string): { ok: true; value: number } | { ok: false; label: string; shown: string; text: string } {
  const { label, range: [lo, hi] } = STATUS_NUMBER[t];
  const typed = raw.trim();
  const n = typed === '' ? NaN : Number(typed);
  const v = Math.round(n);
  if (Number.isFinite(n) && v >= lo && v <= hi) return { ok: true, value: v };
  return { ok: false, label, shown: typed.length > SHOWN_MAX ? `${typed.slice(0, SHOWN_MAX)}…` : typed, text: `Enter a number from ${lo} to ${hi}.` };
}

/** The stored status settings cannot be edited: the board has no line for it, so this reuses the profile line's wording. */
export const STATUS_STORED: Record<'newer' | 'invalid', string> = {
  newer: 'The saved status settings were written by a newer version of the plugin. They are left unchanged and cannot be edited here.',
  invalid: 'The saved status settings could not be read. They are left unchanged and cannot be edited here.',
};

/** The words of the Statuses section and of the Status look row, the board 'plugin-multiclient-settings' of 2026-11-03. */
export const STATUS_COPY = {
  sub: 'Chips and notifications built from each client’s game log.',
  chipsNote: 'How a thumbnail shows its status is the profile’s Status look (Thumbnails): one chip in the name band, a status strip, or corner badges. The Characters table lists every status. While Show status frame is on, the border shows the level in every look: dashed red for tackled or under attack, dotted amber for light incoming damage, jammed, mining stopped or stalled.',
  noPermission: { h: 'Statuses need the Game events permission', p: 'EVE-Cyno reads your EVE game logs and passes this plugin combat, electronic warfare and mining events, so it can show which clients are tackled, under attack or have stopped mining. Allow Game events for this plugin in EVE-Cyno’s plugin settings.' },
  showFrame: { label: 'Show status frame', sub: 'The coloured border on a thumbnail: dashed red for tackled or under attack, dotted amber for light incoming damage, jammed, mining stopped or stalled. Off keeps the chips and the notifications.' },
  unverifiedTitle: 'The log lines this status depends on have not been seen in a real log yet.',
  unverifiedHint: ' Not shown until “Show unverified statuses” is on.',
  unverifiedRow: { label: 'Show unverified statuses', sub: 'Also shows statuses whose log lines have not been seen in a real log. They may be wrong or miss events.' },
  showStatuses: { label: 'Show statuses', sub: 'Turn all status chips, frames and notifications off without revoking Game events.' },
  thot: { label: 'Under attack threshold', sub: 'Incoming damage per second that raises Under attack. Lower catches more, higher ignores minor NPC damage. 10 to 2000, default 50.', aria: 'Under attack threshold in HP per second', unit: 'HP/s' },
  tolerance: { label: 'Mining stall tolerance', sub: 'Extra wait, as a share of the usual cycle, before Mining stalled shows. 10 to 100 %, default 25.', aria: 'Mining stall tolerance in percent', unit: '%' },
  extraWait: { label: 'Extra wait', sub: 'Extra seconds to wait, on top of the tolerance, before Mining stalled shows, for example to ride out unloading. 0 to 600, default 0.', aria: 'Extra wait in seconds', unit: 's' },
  notifyOn: { label: 'Send notifications', sub: 'One notification each time a status starts, for each character. None for the client in the foreground.' },
  notifyNeedsChip: 'Notify needs the status shown.',
  holdNote: 'How long a status stays shown after the log last confirmed it, so a short gap does not make a chip flicker. A hold needs its status shown.',
  holdNeedsChip: 'Hold needs the status shown.',
  notifyNote: 'The host shows at most 3 notifications at once, then one every 10 seconds.',
  urgent: { label: 'Focus the most urgent client', sub: 'Brings forward the client with the most urgent status. On a tie, the client that has had its status longest.' },
  charsNote: ' Status shows the most urgent chip; point at it for the rest. A muted character sends no status notifications; its chip stays.',
  labelHelp: ' With the name hidden, Chip and Badges drop the band and Strip keeps it for the status.',
  mutedTitle: 'Mute status notifications for this character',
  cell: { permission: 'Needs permission', none: 'Nothing to report', engaged: 'Light incoming damage', noClient: 'No client' },
} as const;

/** What each chip row says (the chip is the label). */
export const STATUS_CHIP_SUB: Readonly<Record<ChipId, string>> = {
  tackled: 'A warp scrambler or disruptor holds this ship.',
  attack: 'Incoming damage above the threshold below, or any damage from another player. Repairs received show beside it, as in 120 in / 80 rep.',
  jammed: 'Electronic warfare blocks target locks.',
  miningStopped: 'The log says why: the ore hold is full, the asteroid is depleted or the target was lost.',
  miningStalled: 'A guess: no mining line for the usual cycle plus the tolerance and the extra wait below. A deliberate stop looks the same.',
  repaired: 'Remote repairs arrive and Under attack is not showing. Hull repair lines are not confirmed in a real log yet, so the number can read low.',
  miningActive: 'Mining cycles are coming in. Shown while nothing more urgent is.',
  quiet: 'No log line for 10 minutes while the client is open.',
  unsupported: 'Most log lines are not recognised, for example when the game runs in another language.',
};

/** The hold rows (the board of 2026-11-11): the chip word is the label, `sub` the range and default; the aria text and the unit are the same for all. */
export const STATUS_HOLD: Readonly<Record<HoldId, { label: string; sub: string; aria: string }>> = Object.fromEntries(HOLD_IDS.map((id) => {
  const text: Record<HoldId, string> = {
    tackled: 'How long Tackled stays after the last scrambler or disruptor line.',
    attack: 'How long Under attack stays after the last damage line. 0 ends it with the status.',
    jammed: 'How long Jammed stays after the last jam line.',
    miningStopped: 'How long Mining stopped stays after the log says the mining stopped.',
    miningStalled: 'How long Mining stalled stays once it is raised.',
    repaired: 'How long Being repaired stays after the last remote repair line. 0 ends it with the status.',
  };
  const [lo, hi] = STATUS_LIMITS.holdS[id];
  return [id, { label: HOLD_WORD[id], sub: `${text[id]} ${lo} to ${hi} s, default ${HOLD_DEFAULT_S[id]}.`, aria: `${HOLD_WORD[id]} hold in seconds` }];
})) as Record<HoldId, { label: string; sub: string; aria: string }>;

/** The statuses that notify, in the order of the board, with the sub text of their switch. Mining, Quiet and Log not readable send nothing. */
export const STATUS_NOTIFY: readonly { id: ChipId; sub: string }[] = [
  { id: 'tackled', sub: 'A warp scrambler or disruptor holds the ship.' },
  { id: 'attack', sub: 'Incoming damage passes the threshold above, or another player shoots.' },
  { id: 'jammed', sub: 'Electronic warfare blocks target locks.' },
  { id: 'miningStopped', sub: 'The hold is full, the asteroid is depleted or the target was lost.' },
  { id: 'miningStalled', sub: 'A miner missed its cycle. A deliberate stop looks the same: mute that character in Characters.' },
  { id: 'repaired', sub: 'Remote repairs arrive while Under attack is not showing.' },
];

/** The Status look row (Thumbnails, Status), the board of 2026-11-03. The two disabled sentences: the first is the board's, the second is the same sentence for a missing permission (the board has no such state). */
export const LOOK_COPY = {
  label: 'Status look',
  sub: 'How a thumbnail shows its client’s status. Saved with this profile.',
  subOff: ' Show statuses is off, so no look is drawn; the choice is kept.',
  subNoPermission: ' Statuses need the Game events permission, so no look is drawn; the choice is kept.',
  note: 'While Show status frame is on, every look keeps the coloured border (dashed red, dotted amber) and the same words. Point at a thumbnail for the whole status; the Characters table lists every status.',
  options: {
    chip: { title: 'Chip', desc: 'One chip after the name in the label band, the most urgent status. With the name hidden only the border shows it.' },
    strip: { title: 'Strip', desc: 'The band stays, also with the name hidden, and carries the name and the status. The picture is one band shorter.' },
    badges: { title: 'Badges', desc: 'Badges in the corners of the picture, on a layer that clicks pass through. The badges show only while the client has a status.' },
  },
} as const;

// ---- Undo row of the Layout card (board 2026-11-17) ----------------------------------------------------------------------------
export type UndoKind = 'move' | 'resize' | 'skip' | 'unskip' | 'dock' | 'undock';
/** What the row needs to name the edit: `name` = the character, `count` = how many thumbnails (more than 1 = a group edit), `region` = the region of a dock or undock. */
export interface UndoInput { kind: UndoKind; name?: string; count?: number; region?: string }
export const UNDO_NOTE = 'Ctrl+Z in this page undoes the same step while no text field has focus. The step is forgotten when you switch profile, import, reset the layout, change the layout mode or close the thumbnails.';
/** The label and sub line of the Undo row. Without a name or count the row says "a thumbnail" or "a character". */
export function undoRowText(u: UndoInput | null): { title: string; sub: string; disabled: boolean } {
  if (u === null) return { title: 'Undo', sub: 'Nothing to undo yet. The last move, resize, skip or dock can be taken back, once.', disabled: true };
  const many = (u.count ?? 1) > 1;
  const who = many ? `${u.count} thumbnails` : (u.name ?? 'a thumbnail');
  const ch = u.name ?? 'a character';
  const tail = ' Ctrl+Z does the same.';
  const r = (title: string, sub: string) => ({ title: `Undo: ${title}`, sub: sub + tail, disabled: false });
  switch (u.kind) {
    case 'move': return r(`moved ${who}`, many ? 'Puts the thumbnails back where they were.' : 'Puts the thumbnail back where it was.');
    case 'resize': return r(`resized ${who}`, many ? 'Puts the thumbnails back to their old sizes.' : 'Puts the thumbnail back to its old size.');
    case 'skip': return r(`skipped ${ch}`, 'Puts the character back into the cycle.');
    case 'unskip': return r(`included ${ch}`, 'Skips the character again.');
    case 'dock': return r(`docked ${u.name ?? 'a thumbnail'}${u.region === undefined ? '' : ` in ${u.region}`}`, 'Puts the thumbnail back where it was before the dock.');
    case 'undock': return r(`undocked ${u.name ?? 'a thumbnail'}${u.region === undefined ? '' : ` from ${u.region}`}`, `Docks the thumbnail in ${u.region ?? 'its region'} again.`);
  }
}

// ---- Regions section and the selection row (board 2026-11-17) -------------------------------------------------------------
/** The words of the Regions section. The limit is LIMITS.regions, never a literal. */
export const REGIONS_COPY = {
  sub: 'Screen areas for docked thumbnails. A thumbnail docked in a region is tiled with the others there.',
  emptyH: 'No regions yet',
  emptyP: 'A region is an area of your screen. Thumbnails docked in it fill it as a grid, in the order you set. Make one, then drag a thumbnail onto it or add it from the list.',
  area: 'Area',
  members: 'Docked thumbnails, in tile order',
  nothing: 'Nothing docked here. Drag a thumbnail onto the region, or add one below.',
  add: 'Add a thumbnail…',
  newRegion: 'New region',
  deleteRegion: 'Delete region',
  mapLabel: 'Your displays and the regions on them',
  display: { head: 'Not fully on one display.', text: ' A region must lie fully inside one display. Change X, Y, Width or Height.' },
  /** Not on the board: the shape rule of the app (finite whole numbers, a width and height above 0, within the limits) refused the rect. */
  shape: { head: 'Not a valid area.', text: ' Use a width and height above 0.' },
} as const;
/** "<n> of <LIMITS.regions> regions" */
export const regionsLimit = (n: number): string => `${n} of ${LIMITS.regions} regions`;
/** "<n> docked" */
export const regionDocked = (n: number): string => `${n} docked`;
/** "A", "A and B", "A, B and C" */
export function nameList(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}
/** The fit line of a region: how many thumbnails it fits at the smallest size and, when some do not, which ones keep their own places. */
export function regionFitText(fits: number, unplaced: readonly string[]): string {
  const base = `This region fits ${fits} ${fits === 1 ? 'thumbnail' : 'thumbnails'}.`;
  if (unplaced.length === 0) return base;
  return `${base} ${nameList(unplaced)} ${unplaced.length === 1 ? 'keeps its own place' : 'keep their own places'} until it is larger.`;
}

interface Box { x: number; y: number; width: number; height: number }
/** Which fields of a region's rect keep it from lying fully inside one display; null when it does (or when no display is known: the host's rule then decides).
 *  The display is the one the rect overlaps most; a rect that overlaps none flags all four fields. */
export function regionFault(rect: Box, displays: readonly Box[]): { x: boolean; y: boolean; width: boolean; height: boolean } | null {
  if (displays.length === 0) return null;
  const overlap = (d: Box): number => Math.max(0, Math.min(rect.x + rect.width, d.x + d.width) - Math.max(rect.x, d.x)) * Math.max(0, Math.min(rect.y + rect.height, d.y + d.height) - Math.max(rect.y, d.y));
  let best = displays[0];
  for (const d of displays) if (overlap(d) > overlap(best)) best = d;
  if (overlap(best) === 0) return { x: true, y: true, width: true, height: true };
  const h = rect.x < best.x || rect.x + rect.width > best.x + best.width;
  const v = rect.y < best.y || rect.y + rect.height > best.y + best.height;
  return h || v ? { x: h, y: v, width: h, height: v } : null;
}

/** The Select thumbnails row of the Layout card. */
export const SELECTION_COPY = {
  label: 'Select thumbnails',
  sub: 'Shift+right-click a thumbnail to select it. Dragging a selected thumbnail moves every selected one; scrolling over one resizes them all.',
  locked: 'Thumbnail positions are locked, so nothing can be selected. Unlock them in Size and position.',
  clear: 'Clear selection',
} as const;
/** The badge of the selection row. */
export function selectionText(n: number, locked: boolean): string { return locked ? 'Positions locked' : n === 0 ? 'None selected' : `${n} selected`; }

// ---- EVE window positions (board-mc-rest-settings-2026-11-17) ---------------------------------------------------------------------------------
export const POSITIONS_COPY = {
  h2: 'EVE window positions',
  lead: 'Put your game windows back where you had them.',
  saveLabel: 'Save positions',
  saveSub: 'Remembers where each running EVE client window is now. Minimized windows are left out. Stored on this computer only.',
  none: 'Nothing saved yet',
  restoreLabel: 'Restore positions',
  restoreSub: 'Moves each saved client window back to where it was saved. Only EVE client windows move, and only when you press this button or its hotkey: nothing is clicked or typed, and no window is brought forward, minimized or maximized.',
  hotkeyLabel: 'Restore EVE window positions',
  hotkeySub: 'Same as the Restore positions button. A window moves only when you press this key.',
  /** `clients saved at HH:MM` (local time of the save). */
  saved: (n: number, at: number): string => { const d = new Date(at); return `${n} ${n === 1 ? 'client' : 'clients'} saved at ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; },
  /** Wayland is the board's line; the others are not on the board (a system where the host does not move windows, or a support answer that failed). */
  unavailable: { wayland: 'Restoring positions is not available on a Wayland session. You can still save positions.', platform: 'Restoring positions is not available on this system. You can still save positions.' },
  /** A call that failed as a whole (not on the board). */
  failed: 'Positions could not be restored.',
} as const;
export type PositionsLine = { state: 'ok' | 'partial'; text: string };
/** The result lines of one Restore. `saved` clients were asked for, `missing` of them were not listed at all (closed); `results` is what the host answered for the rest.
 *  Everything restored: one `ok` line. Otherwise "Restored a of n" with the reasons (minimized, maximized, not moved, off every screen), then one line for closed clients (not listed, or `gone`). */
export function positionsLines(saved: number, missing: number, results: readonly { ok: boolean; reason?: string }[]): PositionsLine[] {
  const count = (r: string): number => results.filter((x) => !x.ok && x.reason === r).length;
  const done = results.filter((x) => x.ok).length;
  const closed = missing + count('gone');
  const clients = (n: number): string => `${n} ${n === 1 ? 'client' : 'clients'}`;
  const out: PositionsLine[] = [];
  if (done === saved) return [{ state: 'ok', text: `Restored ${clients(done)}.` }];
  if (done > 0 || closed < saved) {
    const parts = ([['minimized', 'is minimized'], ['maximized', 'is maximized'], ['refused', 'was not moved'], ['off_display', 'is off every screen']] as const)
      .filter(([r]) => count(r) > 0).map(([r, w]) => `${count(r)} ${w}`);
    out.push({ state: 'partial', text: `Restored ${done} of ${saved}${parts.length > 0 ? `: ${parts.join(', ')}` : ''}.` });
  }
  if (closed > 0) out.push({ state: 'partial', text: `${clients(closed)} ${closed === 1 ? 'is' : 'are'} closed.` });
  return out;
}
