// The lines under "Send to EVE": one per character, from the host's esi.setWaypoints answer. Pure; names are the user's own characters, shown through textContent.
import type { EsiWaypointsResult } from '@eve-cyno/plugin-api';

export const TOO_LONG_TEXT = 'Too long to send every jump: the game picks its own path and may cross an avoided system or Zarzakh.';
export interface ResultLine { kind: 'ok' | 'partial' | 'failed'; text: string }

/** One rule for every count in a text: "1 jump", "2 jumps". */
export const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** `total`: how many waypoints were asked for each character. */
export function resultLines(results: EsiWaypointsResult, names: ReadonlyMap<number, string>, total: number): ResultLine[] {
  return results.map(r => {
    const name = names.get(r.characterId) ?? 'A character';
    if (r.ok) return { kind: 'ok', text: `${name} sent` };
    if (r.code === 'not_permitted' && r.sent === 0) return { kind: 'failed', text: `${name} needs re-authorisation` };
    const why = r.code === 'rate_limited' ? 'ESI is busy. Send again.' : r.code === 'not_permitted' ? 'needs re-authorisation.' : r.code === 'unavailable' ? 'the character is unavailable. Send again.' : 'ESI did not take the next one. Send again.';
    if (r.sent === 0) return { kind: 'failed', text: `${name} not sent, ${why}` };
    return { kind: 'partial', text: `${name} ${r.sent} of ${total} sent, ${why}` };
  });
}

// ---- the toast: what pages/toast-view.ts draws. Pure; every text is copied from the route menu design. ----------------------------

export type ToastKind = 'ok' | 'partial' | 'failed' | 'info';
export type ToastIcon = 'check' | 'alert' | 'route' | 'info';
/** `disabled`: why the button cannot be used (shown, no call), or null. */
export interface ToastAct { id: 'undo' | 'details' | 'again' | 'rest' | 'show' | 'back'; label: string; disabled: string | null }
export interface ToastSpec { kind: ToastKind; icon: ToastIcon; text: string; small: string | null; lines: ResultLine[]; acts: ToastAct[]; /** Details starts expanded. */ expanded: boolean }

/** The facts of a finished send that the toast needs (app/menuactions.ts `Outcome` of kind `sent` fits). */
export interface SentFacts {
  destination: string; hops: 'every' | 'destination'; waypoints: number; fell: object | null; total: number; attempted: number;
  okIds: readonly number[]; okNames: readonly string[]; lines: ResultLine[]; error: string | null;
  again: { ids: readonly number[] } | null; rest: object | null; restCount: number;
  /** Names of group members left out because they are offline (the game ignores a route sent to an offline character). */
  left?: readonly string[];
  /** Forced to every jump, but past the host's limits: the destination went. */
  tooLong?: true;
}

const act = (id: ToastAct['id'], label: string, disabled: string | null = null): ToastAct => ({ id, label, disabled });
const FELL = 'Sent as the destination: no route for every jump.';
const LEFT_NAMES = 3;   // more names than this read as a count
/** "Left out, offline: A, B" (up to three names), "Left out, offline: 4 characters" above that; null when nobody was left out. */
export function leftLine(left: readonly string[] | undefined): string | null {
  if (!left || left.length === 0) return null;
  return `Left out, offline: ${left.length > LEFT_NAMES ? count(left.length, 'character') : left.join(', ')}`;
}

/** A send from the menu or a shortcut, or its Send again / Send to the other n. */
export function sentToast(o: SentFacts): ToastSpec {
  const ok = o.okIds.length, undo = ok > 0 ? [act('undo', 'Undo')] : [];
  const long = o.tooLong === true && ok > 0;   // this replaces the "no route for every jump" line: it says what the game may do
  const small = [long ? TOO_LONG_TEXT : o.fell ? FELL : null, leftLine(o.left)].filter((x): x is string => x !== null).join(' ') || null;
  if (o.error !== null) return { kind: 'failed', icon: 'alert', text: o.error, small, lines: [], acts: [], expanded: false };
  const again = o.again && o.again.ids.length ? [act('again', `Send again (${o.again.ids.length})`)] : [];
  if (o.rest) {
    return { kind: 'partial', icon: 'alert', text: `Sent to ${ok} of ${o.total}. The host takes 20 at a time.`, small, lines: o.lines, expanded: again.length > 0, acts: [...again, act('rest', `Send to the other ${o.restCount}`), ...undo] };
  }
  if (ok < o.attempted) {
    return { kind: ok === 0 ? 'failed' : 'partial', icon: 'alert', text: `${o.destination} sent to ${ok} of ${count(o.attempted, 'character')}.`, small, lines: o.lines, expanded: true, acts: [...again, ...undo] };
  }
  const done = long ? { kind: 'partial' as const, icon: 'alert' as const } : { kind: 'ok' as const, icon: 'check' as const };   // the warning stays on screen
  if (ok === 1) return { ...done, text: `${o.destination} sent to ${o.okNames[0]}.`, small, lines: [], expanded: false, acts: undo };
  const text = o.hops === 'every' ? `Route to ${o.destination} sent to ${ok} characters, ${count(o.waypoints, 'waypoint')} each.` : `${o.destination} sent to ${ok} characters.`;
  return { ...done, text, small, lines: o.lines, expanded: false, acts: [...undo, act('details', 'Details')] };
}

/** Shift+click or Route to: only the route was drawn. */
export function routedToast(o: { destination: string; from: string; jumps: number }): ToastSpec {
  return { kind: 'info', icon: 'route', text: `Route to ${o.destination}: ${count(o.jumps, 'jump')} from ${o.from}.`, small: null, lines: [], acts: [act('show', 'Show list')], expanded: false };
}

/** A sentence with no buttons: the busy, credit lost, no character, nobody online, no start and refused texts. */
export function messageToast(text: string, kind: 'failed' | 'info' = 'failed'): ToastSpec {
  return { kind, icon: kind === 'failed' ? 'alert' : 'info', text, small: null, lines: [], acts: [], expanded: false };
}

/** After Undo went through. */
export function undoneToast(n: number, left?: readonly string[], tooLong = false): ToastSpec {
  const small = [tooLong ? TOO_LONG_TEXT : null, leftLine(left)].filter((x): x is string => x !== null).join(' ') || null;
  return { kind: tooLong ? 'partial' : 'ok', icon: tooLong ? 'alert' : 'check', text: `Back to the earlier route for ${count(n, 'character')}.`, small, lines: [], acts: [], expanded: false };
}

/** Undo pressed and the earlier routes differ: one button per route; `missing` names the characters without one. A disabled button carries its reason. */
export function chooserToast(o: { heading: string; buttons: readonly { label: string; disabled: string | null }[]; missing: string | null }, tooLong = false): ToastSpec {
  const small = [tooLong ? TOO_LONG_TEXT : null, o.missing].filter((x): x is string => x !== null).join(' ') || null;
  return { kind: 'info', icon: 'info', text: o.heading, small, lines: [], acts: o.buttons.map(b => act('back', b.label, b.disabled)), expanded: false };
}
