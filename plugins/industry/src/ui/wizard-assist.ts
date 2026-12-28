// Assist on the wizard's draft. The Who step asks Assist on the draft input (the plan
// input with the pins accepted so far) and accepts proposals into the draft's assistPins: one by one or all at once. Nothing here touches
// the DOM or the Store; the draft keeps the accepted pins, and Create stores them in revision 1.
import { assistCall, toView } from '../plan/assist.js';
import type { SlotLimits } from '../store/schema.js';
import type { AssistCharacter, AssistClient, AssistNames, AssistPin, AssistResult, AssistView } from '../plan/assist.js';
import { fromDraft } from '../plan/input.js';
import type { DraftLike } from '../plan/input.js';
import type { Pool } from '../plan/slots.js';
import type { Live } from '../plan/snapshots.js';
import { ACCEPT_NOTHING, ACCEPT_TOO_MANY, withPins } from '../track/accept.js';
import { ASSIST_PINS_MAX } from '../store/validate.js';

/** The pins the user accepted on the Who step, and the moment (ms) their startAfter counts from. */
export interface Accepted { pins: AssistPin[]; at: number }

/**
 * The accepted pins with `add` accepted at `now`: the kept pins rebased from `cur.at` to `now`, a kept pin of a target that a new pin
 * names dropped, the new pins appended. `others` are the targets of the stage pins that stay beside them (a stage pin an accepted pin does
 * not replace still counts toward the cap). Refused with nothing to accept, or past ASSIST_PINS_MAX pins.
 */
export function acceptInto(cur: Accepted, now: number, add: readonly AssistPin[], others: readonly string[] = []): Accepted | { error: string } {
  if (add.length === 0) return { error: ACCEPT_NOTHING };
  const pins = withPins({ assistPins: cur.pins }, cur.at, now, add).assistPins ?? [];
  const named = new Set(pins.map((p) => p.target));
  if (pins.length + new Set(others.filter((t) => !named.has(t))).size > ASSIST_PINS_MAX) return { error: ACCEPT_TOO_MANY };
  return { pins, at: now };
}

/** The Assist view of a draft on the live reads: the stored input of the draft, the characters capped at 200, the pools it needs. */
export async function draftAssist(client: AssistClient, draft: DraftLike, live: Live, characters: readonly AssistCharacter[],
  o: { pools?: readonly Pool[]; names?: AssistNames; slotLimits?: SlotLimits } = {}): Promise<AssistView> {
  const call = assistCall(fromDraft(draft), live, characters, {
    ...(o.pools === undefined ? {} : { pools: o.pools }), ...(o.slotLimits === undefined ? {} : { slotLimits: o.slotLimits }),
  });
  const r = await client.assist(call.params) as AssistResult;
  return toView(r, { leftOut: call.leftOut, ...(o.names === undefined ? {} : { names: o.names }) });
}
