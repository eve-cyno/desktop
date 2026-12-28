// The reaction formulas a plan would have to buy. A formula is one when every node its blueprint serves is a reaction; it is
// "to buy" when the pilots' blueprint read succeeded and none of them, nor a corporation whose data the player shares with Industry, owns it. With the read unavailable ownership is unknown and none is listed.
import type { Ctx, Target } from './wizard-steps.js';
import { bpModel, rowsFor } from './wizard-steps.js';

export const HOOKS: string[] = [];
export const CLASSES: string[] = [];
export const STATES: string[] = [];

/** The formulas not owned, as `{typeId, name}`; the caller keeps those whose reaction node the final plan still builds. */
export async function formulaIds(c: Ctx, targets: Target[]): Promise<Array<{ typeId: number; name: string; nodes: readonly string[] }>> {
  const bm = await bpModel(c, targets);
  if (!bm.av.ok) return [];
  return bm.list.filter((b) => b.formula && rowsFor(bm.av, b.id).length === 0 && !bm.corp.has(b.id)).map((b) => ({ typeId: b.id, name: b.name, nodes: c.s.bpNodes.get(b.id) ?? [] }));
}

/**
 * The blueprints could not be read from Assets (not shared, Assets absent or failed: the answer is not ok): every formula is then left out of the total.
 * A read that throws is unread too (the caller's catch); one still running is awaited, never taken for unread.
 */
export const formulasUnread = async (c: Ctx, targets: Target[]): Promise<boolean> => !(await bpModel(c, targets)).av.ok;
