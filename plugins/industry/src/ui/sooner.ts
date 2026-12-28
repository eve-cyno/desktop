// Finish sooner. The jobs the engine's critical path names set the date; buying the items of that chain takes their jobs out of
// it. This re-plans once with the chain bought (the caller's `replan` is the same cached full plan the what-if plans use) and reports what the
// finish and the cost would be; the user applies it as one decision change. The final item and a bought or unbuyable node are not on the chain.
import { el } from './dom.js';
import { endOf, totalWithHaul } from './wizard-plan.js';
import type { FPlan } from './wizard-plan.js';
import { lengthText } from './lane.js';
import { iskH } from './pay.js';
import { counted } from '../plural.js';

export const HOOKS: string[] = [];
export const CLASSES = ['in-note', 'in-btn', 'in-dim'];
export const STATES: string[] = [];

export interface Sooner { keys: string[]; plan: FPlan; dEnd: number; dCost: bigint | null }

/** The node keys of the critical path's jobs, in chain order, each once: only nodes the plan can buy (a buy cost, not the final item, not already bought). */
export function chainKeys(plan: FPlan): string[] {
  const byJob = new Map(plan.jobs.map((j) => [j.id, j.node]));
  const byKey = new Map(plan.nodes.map((n) => [n.key, n]));
  const out: string[] = [];
  for (const id of plan.criticalPath) {
    const k = byJob.get(id);
    const n = k === undefined ? undefined : byKey.get(k);
    if (k === undefined || n === undefined || out.includes(k)) continue;
    if (n.depth > 0 && n.activity !== 0 && n.buyCost !== null) out.push(k);
  }
  return out;
}

/** The plan with the chain bought, or null when there is no chain to buy or the re-planned finish is not earlier. */
export async function finishSooner(base: FPlan, replan: (keys: readonly string[]) => Promise<FPlan>): Promise<Sooner | null> {
  const keys = chainKeys(base);
  if (keys.length === 0) return null;
  const plan = await replan(keys);
  const dEnd = endOf(plan) - endOf(base);
  if (dEnd >= 0) return null;
  const a = totalWithHaul(base), b = totalWithHaul(plan);
  return { keys, plan, dEnd, dCost: a === null || b === null ? null : b - a };
}

export interface SoonerOpts { sooner: Sooner; baseTotal: bigint | null; onApply: (keys: string[]) => void }

/** The offer under the tiles: how much sooner, at what cost, and the button that buys the chain. */
export function soonerView(o: SoonerOpts): HTMLElement {
  const { sooner: s } = o;
  const root = el('div', { cls: 'in-note' });
  const cost = s.dCost === null ? 'at a cost the plan could not work out'
    : s.dCost > 0n ? `for ${iskH(s.dCost)} more${o.baseTotal !== null && o.baseTotal > 0n ? ` (+${(Math.round(Number((s.dCost * 1000n) / o.baseTotal)) / 10).toFixed(1)} %)` : ''}`
      : s.dCost < 0n ? `and ${iskH(-s.dCost)} less` : 'at the same cost';
  root.append(el('b', { text: 'Finish sooner' }), document.createTextNode(` · ${lengthText(-s.dEnd)} sooner by buying ${counted(s.keys.length, 'item')} of the jobs that set the date ${cost} · `));
  const b = el('button', { cls: 'in-btn', text: 'Buy them' });
  b.type = 'button';
  b.addEventListener('click', () => { o.onApply([...s.keys]); });
  root.append(b);
  return root;
}
