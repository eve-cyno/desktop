// The split of one item by quantity (engine 2.4.0 NodeDecision.buyQuantity): the engine accepts `buyQuantity` only
// on a node that is built, and refuses the WHOLE plan with bad_request when a node bought or taken from stock still carries one. Every
// place that writes or reads stored decisions therefore passes them through here, so a leftover split never reaches the engine.

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * One decision with `buyQuantity` dropped when the node is bought or taken from stock. A built node, and one with no choice or an empty one
 * (the engine accepts `choice: ""` with a split), keeps it. The decision is not changed; a clean one is returned as it is.
 */
export function splitOnlyIfBuilt<D>(d: D): D {
  if (!isRec(d) || !('buyQuantity' in d) || d.choice !== 'buy' && d.choice !== 'stock') return d;
  const { buyQuantity: _drop, ...rest } = d;
  return rest as D;
}

/** The decisions map with every leftover split dropped (see splitOnlyIfBuilt). */
export function dropStaleSplits<M extends Record<string, unknown>>(decisions: M): M {
  return Object.fromEntries(Object.entries(decisions).map(([k, d]) => [k, splitOnlyIfBuilt(d)])) as M;
}

/**
 * The `splits` map with every key dropped whose node the decisions buy or take from stock: the engine warns `input_not_used` on a split
 * key that is not a built manufacturing or reaction node (the counterpart of dropStaleSplits, which cleans decisions). Not changed.
 */
export function dropStaleSplitKeys<S extends Record<string, unknown>>(splits: S, decisions: unknown): S {
  const d = isRec(decisions) ? decisions : {};
  return Object.fromEntries(Object.entries(splits).filter(([k]) => { const c = isRec(d[k]) ? d[k].choice : undefined; return c !== 'buy' && c !== 'stock'; })) as S;
}

/** Every plan splits its jobs at the 30-day cap and the blueprint's max production limit (engine 2.6.0 SplitPolicy). */
export const ALWAYS_SPLIT = { thirtyDays: true, maxProductionLimit: true } as const;
