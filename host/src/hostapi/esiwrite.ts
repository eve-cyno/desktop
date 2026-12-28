// The host's ESI fitting writes: `esi.saveFitting` and `esi.deleteFitting`. This file is the whole write core:
// the checks and their order, the request the host's confirmation shows, the press rule of that confirmation, the texts of that confirmation, and what
// cynod's answers become for the plugin. Wired in plugins.ts, which registers it with the real EsiWriteDeps (the main-page credits, PER_CHARACTER_SCOPES,
// engineItemNames over the host's fitting engine, main.ts's EsiConfirms through the prompt queue, OsServices.begin); the preload exposes the two calls
// (API 1.24.0); the renderer draws the confirmation and PromptUi feeds ConfirmPress (hostui/esiconfirm.ts). Pure (no Electron).
//
// The gesture rule: no gesture grant. The plugin's call spends one main-page credit (the 1 s credit that
// esi.setWaypoint spends), and that credit only opens the confirmation. The write happens on the user's press IN the confirmation, which counts only
// when ConfirmPress accepts it: a trusted press (the DOM event's isTrusted, and a real Electron input event of the window that draws it) made at least
// ARM_MS after the host sent the confirmation to that window (armed: sent, sent again to another window, or its window gained the focus). The host counts from the
// send, not from the paint: the renderer's own ARM_MS gate, which starts when the page draws it, covers the paint. A reload of the
// host page does not arm the host's ConfirmPress again, and a host webContents made anew is not watched again: no press counts then, so the confirmation can only be
// cancelled (fail-closed). A proposal, a service call or a model never holds a main-page credit.
//
// An ESI write is not idempotent. Each write is sent once and the host never sends it again, not even after rate_limited. An
// answer that leaves the outcome open (cynod's `sent_no_answer`, or a call that left the host and got no answer: RpcError `unanswered`) is
// `{ status: 'unknown' }`: the fitting may exist now, so Fit says "Check the game's fittings before you try again." and reads the list again.
// Only failures before the send are errors a plugin may answer with "try again later". Nothing here logs.
//
// The check order differs from its numbering (7 runs after 9): for a replace and a delete, the host's read of the character's fittings runs after
// the credit is consumed, not before. The read is an ESI call that can take longer than the 1 s credit lives; read first, a slow read would end in
// 'no user gesture' after the user pressed in time. So the press is spent once the call is admitted: a read that then fails (not_found, needs_reauth,
// unavailable) or takes long still costs the plugin its credit, and the confirmation opens when the read is back, however long it took. The write itself still
// waits for the user's press in it. selftest-esiwrite D-fitsave-slow-read pins this.
import type { FitEsiBody } from '@eve-cyno/plugin-api';
import type { EsiWriteView } from '../../shared/hostui';
import type { ApiErrorCode } from '../errors';
import { GESTURE_MS, GestureSource } from '../gesture';
import type { GestureCredits } from '../gesture';
import { optionalOf } from '../optional';
import { allows } from './methods';
import { fail } from './registry';
import type { CallCtx, Dispatcher } from './registry';

export const WRITE_SCOPE = 'esi-fittings.write_fittings.v1';
export const READ_SCOPE = 'esi-fittings.read_fittings.v1';
/** The only ESI write methods this file registers. There is no general POST: the routes are cynod's constants, built from the ids. */
export const ESI_WRITE_METHODS = ['esi.saveFitting', 'esi.deleteFitting'] as const;

// The limits of POST /characters/{character_id}/fittings, as cynod checks them (cynod/internal/broker/fittings.go, from the ESI document): name 1 to 50
// characters, description at most 500, items 1 to 512, counted in code points; the flag enum without "Invalid".
export const NAME_MAX = 50, DESCRIPTION_MAX = 500, ITEMS_MAX = 512;
const FLAG = /^(?:HiSlot[0-7]|MedSlot[0-7]|LoSlot[0-7]|RigSlot[0-2]|SubSystemSlot[0-3]|ServiceSlot[0-7]|Cargo|DroneBay|FighterBay)$/;
/** The most code points of ESI's refusal text a plugin gets (cynod cuts it to the same). */
export const REFUSED_MESSAGE_MAX = 200;

/**
 * cynod's code for an answer after the send that leaves the outcome open: a 5xx, a broken connection, the deadline after the send, a 2xx without a
 * fitting id, an unclear delete (cynod/internal/apperr). `internal` and `timeout` from cynod
 * are failures before the send.
 */
export const SENT_NO_ANSWER = 'sent_no_answer';

// ---- results (the same types as Fit's SaveOutcome and DeleteOutcome, and the API's EsiFittingSaveResult) --------------------------

export type SaveOutcome =
  | { status: 'saved'; fittingId: number; old?: 'deleted' | 'not_deleted' | 'unknown' } | { status: 'cancelled' } | { status: 'needs_reauth' }
  | { status: 'refused'; message: string } | { status: 'unknown' };
export type DeleteOutcome =
  | { status: 'deleted' } | { status: 'cancelled' } | { status: 'needs_reauth' } | { status: 'refused'; message: string } | { status: 'unknown' };

// ---- what the confirmation shows -------------------------------------------------------------------------------------------------------------------------

export type EsiSlot = 'high' | 'mid' | 'low' | 'rig' | 'subsystem' | 'service' | 'drones' | 'fighters' | 'cargo' | 'other';
/** The confirmation's order of the slot groups. */
export const SLOT_ORDER: readonly EsiSlot[] = ['high', 'mid', 'low', 'rig', 'subsystem', 'service', 'drones', 'fighters', 'cargo', 'other'];
/** One ESI item as the confirmation lists it. `name` is the host's name of the type, never plugin text. */
export type EsiWriteLine = { slot: EsiSlot; quantity: number; name: string };

/**
 * The request the host's confirmation shows. `characterName` is the vault's name, never plugin text. `pluginName` is the manifest's name.
 * The ship and every line are named by the host (EsiWriteDeps.itemNames). `pluginName`, `fitting.name`, `fitting.description` and `old.name` passed
 * through cleanShown; the renderer still sets every string with textContent. save and replace show the plugin's fitting (what is written,
 * exactly); replace adds `old`, the fitting as the host read it; delete shows the fitting as the host read it. `old.shipName`:
 * the host's name of the old fitting's ship, so a replace names the fitting it deletes beyond its name (same-named
 * fittings are common); left out when the engine does not know the type (the confirmation then shows the name alone, nothing invented).
 */
export type EsiWriteConfirm = {
  pluginId: string; pluginName: string; characterId: number; characterName: string; action: 'save' | 'replace' | 'delete';
  fitting: { name: string; description: string; shipName: string; lines: EsiWriteLine[] };
  old?: { name: string; shipName?: string };
};

/**
 * One open confirmation, as EsiWriteDeps.confirm opens it.
 * - `answer`: 'go' only once ConfirmPress accepted a press of the confirm button; 'cancel' for Cancel, Escape, the plugin's page stopping or
 *   reloading, the plugin leaving, the character leaving its grant; 'unshown' when the host could not show it after it was queued (the main
 *   window opened for it failed to open), which the call answers with CANNOT_SHOW. A rejection counts as 'cancel'.
 * - `saving()`: the write runs; the confirmation shows "Saving…" ("Deleting…" for a delete), buttons disabled.
 * - `close()`: the confirmation closes. Called exactly once, on every result (the dialog has no result state: Fit shows the outcome).
 */
export type EsiConfirmHandle = { answer: Promise<'go' | 'cancel' | 'unshown'>; saving(): void; close(): void };
/** The error message of a write whose confirmation the host cannot show (code `unavailable`): nothing is written. */
export const CANNOT_SHOW = 'the host cannot show its confirmation now';

/**
 * What is connected (the plugin host, plugins.ts, beside registerPermissionsMethods):
 * - `mainCredits`: `() => this.os.mainCredits` (the store esi.setWaypoint spends; credits come only from a real input event in the main page).
 * - `perCharacter`: `s => PER_CHARACTER_SCOPES.has(s)` from host/src/optional.ts, once the registry marks write_fittings. False for
 *   write_fittings means this host would fan the scope out to every character: the calls are refused (`unavailable`) until the mark is there.
 * - `itemNames`: the host engine's names of type ids (fitengine itemInfo); a type it does not know is shown as "Unknown item (type N)".
 * - `confirm`: the confirmation through the one prompt queue (PromptView kind 'esiWrite'), with a ConfirmPress per open confirmation fed by the window that draws
 *   it; it resolves 'cancel' when the plugin's page stops or reloads, the plugin stops, or the character leaves the grant.
 * - `begin`: `id => this.os.begin(id)` (OsServices.begin): a page that reloaded or stopped while the call ran gets `cancelled` and nothing is written.
 *   Required: without it neither stale check (before the confirmation opens, after its answer) could run.
 * The vault (`vault.list`), the fittings read (`esi.get` of /characters/{id}/fittings in the plugin's own partition) and the writes go through
 * `ctx.cynod`, as esi.setWaypoint's do.
 */
export type EsiWriteDeps = {
  mainCredits(): GestureCredits;
  perCharacter(scope: string): boolean;
  itemNames(typeIds: readonly number[]): Promise<ReadonlyMap<number, string>>;
  confirm(req: EsiWriteConfirm): EsiConfirmHandle;
  begin(pluginId: string): { stale(): boolean };
  /** Milliseconds clock for the memory of written and deleted fittings (default Date.now); tests give a fake one. */
  now?(): number;
};

/**
 * How long the host remembers a fitting it wrote or deleted: ESI caches a character's fittings for
 * 300 s, so a read right after a write can still show the old list. Until a read agrees or this time passes, a deleted id is hidden from the list the
 * host reads and a written one is added to it.
 */
export const RECENT_MS = 300_000;

// ---- shown text --------------------------------------------------------------------------------------------------------------------------

// Bidi controls (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069) and the C0 and C1 control characters with DEL.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩]/g;
/** Plugin text as the host shows it: the bidi and control characters removed. Markup stays plain characters (the renderer uses textContent). */
export const cleanShown = (s: string): string => s.replace(HIDDEN, '');
const codePoints = (s: string): number => [...s].length;

/** The confirmation's host texts. `undo` is the delete's warning line. */
export function esiWriteTexts(r: EsiWriteConfirm): { title: string; lead: string; thenDeletes?: string; undo?: string; source: string; confirm: string; cancel: string; busy: string } {
  const del = r.action === 'delete';
  return {
    title: del ? 'Delete from game' : 'Save to game',
    lead: del ? `${r.pluginName} wants to delete this fitting from ${r.characterName}:` : `${r.pluginName} wants to save this fitting to ${r.characterName}:`,
    ...(r.action === 'replace' && r.old ? { thenDeletes: r.old.shipName !== undefined
      ? `Then deletes ‘${r.old.name}’ (${r.old.shipName}) from ${r.characterName}.`
      : `Then deletes ‘${r.old.name}’ from ${r.characterName}.` } : {}),
    ...(del ? { undo: 'This cannot be undone here.' } : {}),
    source: del ? 'EVE-Cyno read this fitting from the game.' : `EVE-Cyno named the ship and every line. The name and description come from ${r.pluginName}.`,
    confirm: del ? 'Delete' : r.action === 'replace' ? 'Save and delete old' : 'Save to game',
    cancel: 'Cancel',
    busy: del ? 'Deleting…' : 'Saving…',
  };
}

// ---- what the confirmation draws ------------------------------------------------------------------------------------------------------------------

// Invisible marks: format characters (Cf: zero-width spaces, word joiner, soft hyphen, invisible operators, U+FEFF, the interlinear annotation marks)
// and the default-ignorable code points (tag characters U+E0000 to U+E0FFF, variation selectors, fillers such as U+3164 and U+115F). Two emoji
// characters stay where an emoji needs them, as the manifest's display rule allows them (manifest.ts displayProblem): U+FE0E or U+FE0F right
// after a base character, and U+200D between two pictographic characters. Combining marks stay, at most MAX_MARKS in a row (no stacked
// "zalgo" text that grows out of its line).
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
const PICT = /\p{Extended_Pictographic}/u;
const BASE = /[\p{L}\p{N}\p{S}\p{P}\p{Extended_Pictographic}]/u;
const MARK = /\p{M}/u;
/** The most combining marks in a row a confirmation string keeps (the manifest's display rule allows as many). */
export const MAX_MARKS = 2;
/**
 * A string as the confirmation shows it: cleanShown, then every invisible mark (zero-width, tag, default-ignorable) clipped, the emoji
 * exceptions kept, and combining marks cut to MAX_MARKS in a row. checkFitting runs it on the name and description written, so the fitting saved
 * is the one the confirmation shows; the other strings (the old name, the delete view, the item names) are clipped for display only.
 */
export function clipInvisible(s: string): string {
  const cps = [...cleanShown(s)];
  let out = '';
  let prevBase = false, prevPict = false, marks = 0;
  for (let i = 0; i < cps.length; i++) {
    const c = cps[i];
    if (c === '\uFE0E' || c === '\uFE0F') { if (prevBase) out += c; prevBase = false; continue; }
    if (c === '\u200D') { if (prevPict && PICT.test(cps[i + 1] ?? '')) out += c; prevBase = false; prevPict = false; continue; }
    if (INVISIBLE.test(c)) continue;
    if (MARK.test(c)) {
      if (++marks > MAX_MARKS) continue;
      prevBase = false;
    } else { marks = 0; prevBase = BASE.test(c); prevPict = PICT.test(c); }
    out += c;
  }
  return out;
}
/** What the confirmation shows for a plugin string that held only invisible marks (a name that would otherwise be drawn empty). */
export const ONLY_INVISIBLE = '(only invisible characters)';
const shownText = (s: string, required: boolean): string => {
  const c = clipInvisible(s);
  return required && c.trim() === '' && s !== '' ? ONLY_INVISIBLE : c;
};
/** A name as the confirmation shows it: clipInvisible, or ONLY_INVISIBLE when nothing visible is left. */
export const shownName = (s: string): string => shownText(s, true);

/**
 * The request as the confirmation draws it (PromptView.esiWrite): every string through clipInvisible (the plugin's name, the vault's character name, the fitting's
 * name and description, the old name and the old ship's name, the engine's names), and the host texts built from those clipped strings. A name that held only invisible
 * marks reads ONLY_INVISIBLE; a description that did reads empty (the confirmation then draws no description).
 */
export function esiWriteView(r: EsiWriteConfirm): EsiWriteView {
  const shown: EsiWriteConfirm = {
    pluginId: r.pluginId, characterId: r.characterId, action: r.action,
    pluginName: shownText(r.pluginName, true), characterName: shownText(r.characterName, true),
    fitting: {
      name: shownText(r.fitting.name, true), description: shownText(r.fitting.description, false), shipName: shownText(r.fitting.shipName, true),
      lines: r.fitting.lines.map(l => ({ slot: l.slot, quantity: l.quantity, name: shownText(l.name, true) })),
    },
    ...(r.old !== undefined ? { old: { name: shownText(r.old.name, true), ...(r.old.shipName !== undefined ? { shipName: shownText(r.old.shipName, true) } : {}) } } : {}),
  };
  return {
    action: shown.action, characterName: shown.characterName, fitting: shown.fitting, ...(shown.old !== undefined ? { old: shown.old } : {}), texts: esiWriteTexts(shown),
  };
}

// ---- the item names ----------------------------------------------------------------------------------------------------------------

/** The most type ids one `itemInfo` call of the engine takes (fitmethods.ts pickItemInfo: over 512 is too_large). */
export const ITEM_INFO_MAX = 512;
/** How long one `itemInfo` read of the host may take (the engine's own call limit, fitengine.ts FIT_CALL_MS: a cold start counts in it). */
export const ITEM_NAMES_MS = 30_000;
/** The engine caller name of the host's reads for the confirmation: not a plugin id (no plugin cap, and a plugin's reset does not drop it; the write's own stale check does). */
export const ITEM_NAMES_CALLER = 'eve-cyno.host.esiwrite';
/** The one engine method EsiWriteDeps.itemNames needs (FitEngineLike's `call`). */
export type ItemInfoEngine = { call(method: 'itemInfo', params: unknown, opts: { pluginId: string; timeoutMs: number }): Promise<unknown> };

/**
 * EsiWriteDeps.itemNames as the host wires it (plugins.ts): the engine's names of the ship and the lines, in calls of at most ITEM_INFO_MAX ids. A type the
 * engine does not know, or an answer row that is not a name, is left out (registerEsiWrite names it "Unknown item (type N)"); no engine, or a call that
 * fails, throws (the call then fails with `unavailable` before the confirmation opens, and nothing is written).
 */
export async function engineItemNames(engine: ItemInfoEngine | undefined, typeIds: readonly number[]): Promise<ReadonlyMap<number, string>> {
  if (engine === undefined) throw fail('unavailable', 'the fitting engine is not available');
  const out = new Map<number, string>();
  for (let i = 0; i < typeIds.length; i += ITEM_INFO_MAX) {
    const res = await engine.call('itemInfo', { typeIds: typeIds.slice(i, i + ITEM_INFO_MAX) }, { pluginId: ITEM_NAMES_CALLER, timeoutMs: ITEM_NAMES_MS });
    const items = isObj(res) && Array.isArray(res.items) ? res.items : [];
    for (const it of items) if (isObj(it) && posInt(it.typeId) && typeof it.name === 'string' && it.name !== '') out.set(it.typeId, it.name);
  }
  return out;
}

// ---- the press rule of the confirmation ----------------------------------------------------------------------------------------------------------------

/** A press on the confirm button counts only this long after the host sent the confirmation to its window, sent it again, or the window gained the focus. The
 * renderer's own ARM_MS counts from its drawing, so a press also waits for the paint. */
export const ARM_MS = 500;
/** The real input event behind a 'go' is at most this old when the renderer's answer arrives (the gesture credit's life). */
export const PRESS_MS = GESTURE_MS;

/**
 * The main process's check of one open confirmation (one is made per open confirmation and fed). The renderer's own rule (`press()` with ARM_MS) is
 * not enough on its own: here a 'go' counts only when
 *   - the renderer says the DOM event was trusted (`isTrusted`),
 *   - the confirmation has been armed: ARM_MS after `arm()` (PromptUi sent it to a window, sent it again to another window) or `focused()`; `blurred()` disarms.
 *     `arm()` runs at the send, not the paint (the renderer's ARM_MS gate covers the paint),
 *   - a real Electron input event of the window that draws the confirmation (`input()`: a mouse press or a non-repeat key press, GestureSource's rule) came after
 *     the arming and at most PRESS_MS before the answer, so the press that opened the confirmation (a double click, a held Enter) never confirms it,
 *   - and no answer was taken yet: one 'go' per confirmation; after it nothing counts (it is Saving).
 * 'cancel' always counts before that (it writes nothing).
 */
export class ConfirmPress {
  private armedAt = Infinity; // not drawn yet: no press counts
  private pressAt = -Infinity; // the last real press since the arming
  private done = false;
  private readonly source: GestureSource;
  constructor(private readonly now: () => number = () => performance.now()) { this.source = new GestureSource(now); }

  /** The confirmation was sent to a window, or sent again to another one (moved to the main window): a press counts from ARM_MS on. */
  arm(): void { this.armedAt = this.now() + ARM_MS; this.pressAt = -Infinity; }
  /** The window that draws it gained the focus: the click that activated it never answers. */
  focused(): void { this.arm(); }
  /** The window lost the focus: nothing counts until it gains it again. */
  blurred(): void { this.armedAt = Infinity; this.pressAt = -Infinity; }
  /** Every Electron `input-event` of the webContents that draws the confirmation. */
  input(e: { type?: unknown; modifiers?: unknown } | null | undefined): void {
    if (!this.source.accept(e)) return;
    const t = this.now();
    if (t >= this.armedAt) this.pressAt = t;
  }
  /** The renderer's answer; true when it counts (the caller then resolves the handle's `answer` with it). */
  answer(a: 'go' | 'cancel', trusted: boolean): boolean {
    if (this.done) return false;
    if (a === 'cancel') { this.done = true; return true; }
    const t = this.now();
    if (trusted !== true || t < this.armedAt || this.pressAt < this.armedAt || t - this.pressAt > PRESS_MS) return false;
    this.done = true;
    return true;
  }
}

// ---- params ------------------------------------------------------------------------------------------------------------------------------

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const posInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
/** The most an id or a quantity of a fitting write may be: cynod's validID (fittings.go maxFittingInt, math.MaxInt32; ESI's ids are 32-bit). */
export const FITTING_INT_MAX = 2 ** 31 - 1;
const fitInt = (v: unknown): v is number => posInt(v) && v <= FITTING_INT_MAX;
// Go's unicode.IsSpace, which cynod's checkFitting trims the name with (strings.TrimSpace): the White_Space property. Not JavaScript's trim(), which
// also drops U+FEFF and keeps U+0085.
const BLANK = /^[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]*$/;
const exactly = (o: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o, k));
const FIT_KEYS = ['name', 'description', 'ship_type_id', 'items'] as const;
const ITEM_KEYS = ['type_id', 'flag', 'quantity'] as const;
const SAVE_FIELDS: ReadonlySet<string> = new Set(['characterId', 'fitting', 'replaces']);
const DELETE_FIELDS: ReadonlySet<string> = new Set(['characterId', 'fittingId']);
const TEXT_RAW_MAX = 4096; // UTF-16 units: a cheap bound before the code points are counted

/**
 * A fitting as `fit.toEsi` gives it (FitEsiBody), within cynod's limits, or null. Exactly the four keys and, per item, exactly
 * type_id, flag and quantity: no plugin-supplied name or any other field. The name and description come back through clipInvisible (cleanShown,
 * then the invisible marks the confirmation clips) and are counted after it, so what is written is what the confirmation shows, character for
 * character. Every check cynod's checkFitting makes is made here too, so a fitting cynod would refuse is bad_params before the press is spent: a
 * name blank after clipping (Go's white space only; a name of only invisible marks is blank, the credit is kept), and the ship, every type_id
 * and every quantity 1 to FITTING_INT_MAX.
 */
export function checkFitting(raw: unknown): FitEsiBody | null {
  if (!isObj(raw) || !exactly(raw, FIT_KEYS)) return null;
  const { name, description, ship_type_id: ship, items } = raw;
  if (typeof name !== 'string' || typeof description !== 'string' || name.length > TEXT_RAW_MAX || description.length > TEXT_RAW_MAX) return null;
  // A line break in the description becomes a space: cleanShown would delete it and join the two words.
  const n = clipInvisible(name), d = clipInvisible(description.replace(/\r\n|[\r\n\t\v\f]/g, ' '));
  if (BLANK.test(n) || codePoints(n) > NAME_MAX || codePoints(d) > DESCRIPTION_MAX || !fitInt(ship)) return null;
  if (!Array.isArray(items) || items.length < 1 || items.length > ITEMS_MAX) return null;
  const out: FitEsiBody['items'] = [];
  for (const it of items) {
    if (!isObj(it) || !exactly(it, ITEM_KEYS) || !fitInt(it.type_id) || !fitInt(it.quantity) || typeof it.flag !== 'string' || !FLAG.test(it.flag)) return null;
    out.push({ type_id: it.type_id, flag: it.flag, quantity: it.quantity });
  }
  return { name: n, description: d, ship_type_id: ship, items: out };
}

const id = (r: Record<string, unknown>, k: string): number => {
  const v = r[k];
  if (!posInt(v)) throw fail('bad_params', `${k} must be a positive integer`);
  return v;
};
const fields = (raw: unknown, allowed: ReadonlySet<string>): Record<string, unknown> => {
  if (!isObj(raw)) throw fail('bad_params', 'params must be an object');
  for (const k of Object.keys(raw)) if (!allowed.has(k)) throw fail('bad_params', `unknown field ${k}`);
  return raw;
};

// ---- cynod's answers ---------------------------------------------------------------------------------------------------------------------

/**
 * What a failed write call becomes (pure, exported for the selftest's table):
 * - `sent_no_answer`, or `unanswered` on the rejection (the host's limit ran out or cynod exited with the call open): `unknown`;
 * - `refused` (ESI 400/422): `refused` with ESI's text, cleaned and cut to REFUSED_MESSAGE_MAX code points. cynod's error message on the wire is
 *   `refused: <text>` (rpc.go sends err.Error(), apperr's `code: msg`); that prefix is dropped first, so the plugin gets ESI's text alone;
 * - `scope_missing` (the token, or ESI's 401/403), and `invalid_grant` or `invalid_token` (the sign-in is dead: the vault's token step): `needs_reauth`;
 * - `rate_limited` (ESI's 420/429 or cynod's budget: ESI did not run it), `not_found` (a delete's 404), `unknown_character`, `timeout` (cynod's
 *   deadline before the send) and every other code (`internal` before the send, the vault's codes, a sidecar that was not running): an error the
 *   plugin gets (rate_limited, not_found, not_found, timeout, unavailable). `raw` is cynod's code. Both deletes read a 404 (`raw` not_found) as
 *   gone already: the standalone delete answers `{ status: 'deleted' }`, the replace's delete `old: 'deleted'`.
 */
export type WriteFailure =
  | { kind: 'unknown' } | { kind: 'refused'; message: string } | { kind: 'reauth' } | { kind: 'error'; code: ApiErrorCode; message: string; raw: string };
const REFUSED_PREFIX = 'refused: ';
export function writeFailure(e: unknown): WriteFailure {
  const r = isObj(e) ? e : {};
  const raw = typeof r.code === 'string' ? r.code : '';
  if (raw === SENT_NO_ANSWER || r.unanswered === true) return { kind: 'unknown' };
  switch (raw) {
    case 'refused': {
      const wire = typeof r.message === 'string' ? r.message.slice(0, TEXT_RAW_MAX) : '';
      const bare = wire.startsWith(REFUSED_PREFIX) ? wire.slice(REFUSED_PREFIX.length) : wire;
      const text = [...cleanShown(bare).trim()].slice(0, REFUSED_MESSAGE_MAX).join('').trim();
      return { kind: 'refused', message: text === '' ? 'ESI refused it' : text };
    }
    case 'scope_missing': case 'invalid_grant': case 'invalid_token': return { kind: 'reauth' };
    case 'rate_limited': return { kind: 'error', code: 'rate_limited', message: 'ESI asked to slow down; nothing was sent', raw };
    case 'not_found': return { kind: 'error', code: 'not_found', message: 'fitting', raw };
    case 'unknown_character': return { kind: 'error', code: 'not_found', message: 'character', raw };
    case 'timeout': return { kind: 'error', code: 'timeout', message: 'timed out before the request was sent', raw };
    default: return { kind: 'error', code: 'unavailable', message: 'service unavailable', raw };
  }
}
/** A failure as the method's answer: a result, or a thrown error the dispatcher passes on. */
function settle(e: unknown): { status: 'refused'; message: string } | { status: 'needs_reauth' } | { status: 'unknown' } {
  const f = writeFailure(e);
  if (f.kind === 'error') throw fail(f.code, f.message);
  return f.kind === 'refused' ? { status: 'refused', message: f.message } : f.kind === 'reauth' ? { status: 'needs_reauth' } : { status: 'unknown' };
}

// ---- the host's read of the character's fittings ------------------------------------------------------------------------------------------

type ReadFitting = { fittingId: number; name: string; description: string; shipTypeId: number; items: { type_id: number; flag: string; quantity: number }[] };
function readFitting(v: unknown): ReadFitting | null {
  if (!isObj(v) || !posInt(v.fitting_id) || typeof v.name !== 'string' || !posInt(v.ship_type_id) || !Array.isArray(v.items)) return null;
  const items: ReadFitting['items'] = [];
  for (const it of v.items) {
    if (!isObj(it) || !posInt(it.type_id) || !posInt(it.quantity) || typeof it.flag !== 'string') return null;
    items.push({ type_id: it.type_id, flag: it.flag, quantity: it.quantity });
  }
  return { fittingId: v.fitting_id, name: v.name.slice(0, TEXT_RAW_MAX), description: typeof v.description === 'string' ? v.description.slice(0, TEXT_RAW_MAX) : '', shipTypeId: v.ship_type_id, items };
}

// ---- lines -------------------------------------------------------------------------------------------------------------------------------

const SLOT_PREFIX: Readonly<Record<string, EsiSlot>> = { HiSlot: 'high', MedSlot: 'mid', LoSlot: 'low', RigSlot: 'rig', SubSystemSlot: 'subsystem', ServiceSlot: 'service' };
const BAY: Readonly<Record<string, EsiSlot>> = { DroneBay: 'drones', FighterBay: 'fighters', Cargo: 'cargo' };
function slotOf(flag: string): { slot: EsiSlot; n: number } {
  const m = /^([A-Za-z]+Slot)(\d)$/.exec(flag);
  if (m && Object.hasOwn(SLOT_PREFIX, m[1])) return { slot: SLOT_PREFIX[m[1]], n: Number(m[2]) };
  return { slot: Object.hasOwn(BAY, flag) ? BAY[flag] : 'other', n: 0 };
}
/** One line per ESI item, grouped in the confirmation's slot order, by slot number inside a group, else in the fitting's order. */
function linesOf(items: readonly { type_id: number; flag: string; quantity: number }[], nameOf: (typeId: number) => string): EsiWriteLine[] {
  return items.map((it, i) => ({ it, i, ...slotOf(it.flag) }))
    .sort((a, b) => SLOT_ORDER.indexOf(a.slot) - SLOT_ORDER.indexOf(b.slot) || a.n - b.n || a.i - b.i)
    .map(x => ({ slot: x.slot, quantity: x.it.quantity, name: nameOf(x.it.type_id) }));
}

// ---- the methods -------------------------------------------------------------------------------------------------------------------------

const noGesture = () => fail('not_permitted', 'no user gesture');

/**
 * Registers esi.saveFitting and esi.deleteFitting. Check order of both (every check up to 8 keeps the credit; has first, consume last, as
 * esi.setWaypoint):
 *   1. not the main page: not_permitted;
 *   2. params (pick, before run): bad_params;
 *   3. no main-page credit: not_permitted 'no user gesture';
 *   4. write_fittings not in the manifest's permissions.optional.esi or not granted: not_permitted; the registry does not mark it per character
 *      (mark missing): unavailable; with `replaces`, and for a delete, read_fittings not in permissions.esi or not granted: not_permitted;
 *   5. a character this plugin may not see, or one the vault does not hold: not_found;
 *   6. the vault's token lacks write_fittings (or, with `replaces` and for a delete, read_fittings), or needs a sign-in: { status: 'needs_reauth' };
 *   8. a write of this plugin is open (a confirmation on screen or a write in flight): rate_limited;
 *   9. the credit is consumed (else not_permitted 'no user gesture'); from here the plugin's press is spent;
 *   7. with `replaces`, and for a delete: the host reads the character's fittings; an id not among them: not_found. This read is an ESI call that
 *      can outlast the 1 s credit, so it runs after the consume (running 7 before 9 would turn a slow read into 'no user gesture');
 *  10. the confirmation (deps.confirm) with the host's names; cancel, or a page that went away: { status: 'cancelled' }, nothing written; a confirmation that the host cannot
 *      show (deps.confirm throws, or the answer is 'unshown'): unavailable CANNOT_SHOW, nothing written;
 *  11. the write: save, then for a replace with a good save the delete, each sent once (see writeFailure). A save whose outcome is open never runs
 *      the delete. The replace's delete gives `old`: deleted (also when ESI says the old one is already gone, 404), not_deleted, or unknown. A
 *      standalone delete that ESI answers 404 is `deleted` too (gone already).
 */
export function registerEsiWrite(d: Dispatcher, deps: EsiWriteDeps): void {
  const busy = new Set<string>(); // plugins with a write open: from the consume to the result
  const now = deps.now ?? (() => performance.now());   // monotonic: a clock jump cannot end or extend the memory
  // What this host wrote and deleted lately. The staleness is ESI's cache of the character's list, not a plugin's: `gone` is kept per character (every plugin
  // sees a deleted fitting as gone) and by time only (ids are never reused, and a cached older snapshot may still list it after a fresher read did not); `made` is
  // kept per plugin and character (it is that plugin's fitting) and ends when a read lists the id or after RECENT_MS. Both are pruned on every write and read.
  const gone = new Map<number, Map<number, number>>();                       // characterId -> fittingId -> when deleted
  const made = new Map<string, Map<number, { at: number; f: ReadFitting }>>(); // `${pluginId}|${characterId}` -> fittingId -> {when, fitting}
  const prune = (): void => {
    const t = now();
    for (const [c, m] of [...gone]) { for (const [id, at] of [...m]) if (t - at > RECENT_MS) m.delete(id); if (m.size === 0) gone.delete(c); }
    for (const [k, m] of [...made]) { for (const [id, e] of [...m]) if (t - e.at > RECENT_MS) m.delete(id); if (m.size === 0) made.delete(k); }
  };
  /** The list as ESI gave it, corrected by what this host did lately: a deleted fitting stays hidden and a saved one that ESI does not list yet is added, for 300 s. */
  const overlay = (ctx: CallCtx, characterId: number, list: ReadFitting[]): ReadFitting[] => {
    prune();
    const g = gone.get(characterId);
    const m = made.get(`${ctx.manifest.id}|${characterId}`);
    const ids = new Set(list.map(f => f.fittingId));
    if (m !== undefined) { for (const id of [...m.keys()]) if (ids.has(id)) m.delete(id); }          // a read that lists it agrees
    const out = g === undefined ? list : list.filter(f => !g.has(f.fittingId));
    if (m !== undefined) for (const e of m.values()) if (g === undefined || !g.has(e.f.fittingId)) out.push(e.f);
    return out;
  };
  const wasDeleted = (ctx: CallCtx, characterId: number, fittingId: number): void => {
    prune();
    made.get(`${ctx.manifest.id}|${characterId}`)?.delete(fittingId);
    let g = gone.get(characterId);
    if (g === undefined) { g = new Map(); gone.set(characterId, g); }
    g.set(fittingId, now());
  };
  const wasMade = (ctx: CallCtx, characterId: number, f: ReadFitting): void => {
    prune();
    const k = `${ctx.manifest.id}|${characterId}`;
    let m = made.get(k);
    if (m === undefined) { m = new Map(); made.set(k, m); }
    m.set(f.fittingId, { at: now(), f });
  };

  // Step 4.
  const mayWrite = (ctx: CallCtx, needsRead: boolean): void => {
    const optional = optionalOf(ctx.manifest).esi ?? [];
    if (!optional.includes(WRITE_SCOPE) || !ctx.granted.esi.includes(WRITE_SCOPE)) throw fail('not_permitted', 'the plugin may not save fittings');
    if (!deps.perCharacter(WRITE_SCOPE)) throw fail('unavailable', 'saving fittings is not set up on this host');
    if (needsRead && (!(ctx.manifest.permissions.esi ?? []).includes(READ_SCOPE) || !ctx.granted.esi.includes(READ_SCOPE))) {
      throw fail('not_permitted', `replacing or deleting a fitting needs ${READ_SCOPE}`);
    }
  };

  // Steps 5 and 6: the vault's row (its name is the one the confirmation shows), or null when the token lacks a scope the call needs.
  const character = async (ctx: CallCtx, characterId: number, needsRead: boolean): Promise<{ name: string } | null> => {
    const notFound = fail('not_found', 'character');
    if (!allows(ctx)(characterId)) throw notFound;
    const rows = await ctx.cynod.call<unknown>('vault.list');
    const row = Array.isArray(rows) ? rows.find((c): c is Record<string, unknown> => isObj(c) && c.id === characterId) : undefined;
    if (row === undefined || typeof row.name !== 'string') throw notFound;
    const scopes = Array.isArray(row.scopes) ? row.scopes : []; // no list: fail closed
    if (row.needsReauth === true || !scopes.includes(WRITE_SCOPE) || (needsRead && !scopes.includes(READ_SCOPE))) return null;
    return { name: row.name };
  };

  // Step 7: the character's fittings as the host reads them (the plugin's own esi.get path and partition), or null for needs_reauth.
  const fittingsOf = async (ctx: CallCtx, characterId: number): Promise<ReadFitting[] | null> => {
    let res: unknown;
    try {
      res = await ctx.cynod.call('esi.get', {
        characterId, path: `/characters/${characterId}/fittings`, granted: [...ctx.granted.esi],
        pluginId: ctx.manifest.id, pluginVersion: ctx.manifest.version, compatDate: ctx.manifest.esiCompatibilityDate ?? '',
      });
    } catch (e) {
      const c = isObj(e) ? e.code : undefined;
      if (c === 'scope_missing' || c === 'invalid_grant' || c === 'invalid_token') return null;
      if (c === 'unknown_character') throw fail('not_found', 'character');
      if (c === 'rate_limited') throw fail('rate_limited', 'ESI asked to slow down; nothing was sent');
      throw fail('unavailable', 'the fittings could not be read');
    }
    if (!isObj(res) || res.status !== 200 || !Array.isArray(res.body)) throw fail('unavailable', 'the fittings could not be read');
    const out: ReadFitting[] = [];
    for (const v of res.body) {
      const f = readFitting(v);
      if (f === null) throw fail('unavailable', 'the fittings could not be read');
      out.push(f);
    }
    return overlay(ctx, characterId, out);
  };

  // Step 10's request.
  const request = async (ctx: CallCtx, who: { name: string }, characterId: number, action: EsiWriteConfirm['action'],
    f: { name: string; description: string; shipTypeId: number; items: readonly { type_id: number; flag: string; quantity: number }[] }, old?: ReadFitting): Promise<EsiWriteConfirm> => {
    let names: ReadonlyMap<number, string>;
    const ids = [f.shipTypeId, ...f.items.map(i => i.type_id), ...(old !== undefined ? [old.shipTypeId] : [])];
    try { names = await deps.itemNames([...new Set(ids)]); } catch { throw fail('unavailable', 'the item names could not be read'); }
    const known = (t: number): string => { const n = names.get(t); return typeof n === 'string' ? cleanShown(n) : ''; };
    const nameOf = (t: number): string => known(t) || `Unknown item (type ${t})`;
    const oldShip = old !== undefined ? known(old.shipTypeId) : '';
    return {
      pluginId: ctx.manifest.id, pluginName: cleanShown(ctx.manifest.name), characterId, characterName: cleanShown(who.name), action,
      fitting: { name: cleanShown(f.name), description: cleanShown(f.description), shipName: nameOf(f.shipTypeId), lines: linesOf(f.items, nameOf) },
      // The old fitting's ship as the engine names it; no name: the old fitting is named alone (nothing invented).
      ...(old !== undefined ? { old: { name: cleanShown(old.name), ...(oldShip !== '' ? { shipName: oldShip } : {}) } } : {}),
    };
  };

  // Steps 10 and 11: the confirmation, then the write on 'go'. It closes on every result. A confirmation the host cannot show, at once or after it was queued
  // ('unshown'), is unavailable; nothing is written.
  const confirmed = async <R>(live: { stale(): boolean }, req: EsiWriteConfirm, write: () => Promise<R>): Promise<R | { status: 'cancelled' }> => {
    if (live.stale()) return { status: 'cancelled' };
    let h: EsiConfirmHandle;
    try { h = deps.confirm(req); } catch { throw fail('unavailable', CANNOT_SHOW); }
    try {
      const a = await h.answer.catch(() => 'cancel' as const);
      if (a === 'unshown' && !live.stale()) throw fail('unavailable', CANNOT_SHOW);
      if (a !== 'go' || live.stale()) return { status: 'cancelled' };
      h.saving();
      return await write();
    } finally { h.close(); }
  };

  const cynodParams = (ctx: CallCtx) => ({ pluginId: ctx.manifest.id, pluginVersion: ctx.manifest.version, compatDate: ctx.manifest.esiCompatibilityDate ?? '', granted: [...ctx.granted.esi] });

  // Steps 1 to 9 of both methods; `then` runs with the credit spent and the plugin marked busy.
  const admitted = async <R>(ctx: CallCtx, characterId: number, needsRead: boolean, then: (who: { name: string }, live: { stale(): boolean }) => Promise<R>): Promise<R | { status: 'needs_reauth' }> => {
    const pluginId = ctx.manifest.id;
    const live = deps.begin(pluginId);
    if ((ctx.page?.key ?? 'main') !== 'main') throw fail('not_permitted', 'fittings are written from the main page');
    const credits = deps.mainCredits();
    if (!credits.has(pluginId)) throw noGesture();
    mayWrite(ctx, needsRead);
    const who = await character(ctx, characterId, needsRead);
    if (who === null) return { status: 'needs_reauth' };
    if (busy.has(pluginId)) throw fail('rate_limited', 'a fitting write of this plugin is open');
    if (!credits.consume(pluginId)) throw noGesture();
    busy.add(pluginId); // in the same turn as the check above: a second call sees it
    try { return await then(who, live); } finally { busy.delete(pluginId); }
  };

  d.register({
    name: 'esi.saveFitting', feature: 'esi',
    pick(raw) {
      const r = fields(raw, SAVE_FIELDS);
      const characterId = id(r, 'characterId');
      const fitting = checkFitting(r.fitting);
      if (fitting === null) throw fail('bad_params', `fitting must be a FitEsiBody as fit.toEsi gives it: name 1 to ${NAME_MAX} characters, description at most ${DESCRIPTION_MAX}, 1 to ${ITEMS_MAX} items of type_id, flag and quantity`);
      return { characterId, fitting, ...(r.replaces !== undefined ? { replaces: id(r, 'replaces') } : {}) };
    },
    run: (ctx, p) => admitted<SaveOutcome>(ctx, p.characterId, p.replaces !== undefined, async (who, live) => {
      let old: ReadFitting | undefined;
      if (p.replaces !== undefined) {
        const list = await fittingsOf(ctx, p.characterId);
        if (list === null) return { status: 'needs_reauth' };
        old = list.find(f => f.fittingId === p.replaces);
        if (old === undefined) throw fail('not_found', 'fitting');
      }
      const f = p.fitting;
      const req = await request(ctx, who, p.characterId, old !== undefined ? 'replace' : 'save', { name: f.name, description: f.description, shipTypeId: f.ship_type_id, items: f.items }, old);
      return confirmed<SaveOutcome>(live, req, async () => {
        let res: unknown;
        try {
          res = await ctx.cynod.call('esi.saveFitting', {
            ...cynodParams(ctx), characterId: p.characterId, name: f.name, description: f.description, shipTypeId: f.ship_type_id,
            items: f.items.map(i => ({ type_id: i.type_id, flag: i.flag, quantity: i.quantity })),
          });
        } catch (e) { return settle(e); }
        const fittingId = isObj(res) ? res.fittingId : undefined;
        if (!posInt(fittingId)) return { status: 'unknown' }; // cynod said yes without an id: the fitting may exist
        wasMade(ctx, p.characterId, { fittingId, name: f.name, description: f.description, shipTypeId: f.ship_type_id, items: f.items.map(i => ({ type_id: i.type_id, flag: i.flag, quantity: i.quantity })) });
        if (old === undefined) return { status: 'saved', fittingId };
        try {
          await ctx.cynod.call('esi.deleteFitting', { ...cynodParams(ctx), characterId: p.characterId, fittingId: old.fittingId });
          wasDeleted(ctx, p.characterId, old.fittingId);
          return { status: 'saved', fittingId, old: 'deleted' };
        } catch (e) {
          const w = writeFailure(e);
          // A 404: the old one is already gone, which is what the user confirmed (Fit reads the list again after a save).
          const gone = w.kind === 'error' && w.raw === 'not_found';
          if (gone) wasDeleted(ctx, p.characterId, old.fittingId);
          return { status: 'saved', fittingId, old: w.kind === 'unknown' ? 'unknown' : gone ? 'deleted' : 'not_deleted' };
        }
      });
    }),
  });

  d.register({
    name: 'esi.deleteFitting', feature: 'esi',
    pick(raw) {
      const r = fields(raw, DELETE_FIELDS);
      return { characterId: id(r, 'characterId'), fittingId: id(r, 'fittingId') };
    },
    run: (ctx, p) => admitted<DeleteOutcome>(ctx, p.characterId, true, async (who, live) => {
      const list = await fittingsOf(ctx, p.characterId);
      if (list === null) return { status: 'needs_reauth' };
      const f = list.find(x => x.fittingId === p.fittingId);
      if (f === undefined) throw fail('not_found', 'fitting');
      const req = await request(ctx, who, p.characterId, 'delete', f);
      return confirmed<DeleteOutcome>(live, req, async () => {
        try {
          await ctx.cynod.call('esi.deleteFitting', { ...cynodParams(ctx), characterId: p.characterId, fittingId: f.fittingId });
          wasDeleted(ctx, p.characterId, f.fittingId);
          return { status: 'deleted' };
        } catch (e) {
          // A 404 after the user confirmed: the fitting is already gone, which is what the user confirmed (as the replace's old delete reads it).
          // The plugin gets `deleted` and reads its list again; `unknown_character` (also not_found for the plugin) stays an error.
          const w = writeFailure(e);
          if (w.kind === 'error' && w.raw === 'not_found') { wasDeleted(ctx, p.characterId, f.fittingId); return { status: 'deleted' }; }
          return settle(e);
        }
      });
    }),
  });
}
