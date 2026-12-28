// The sell book of a type with depth in the fake market (server.mjs `depthTypes`), and its walk. One definition for the shim that answers the book and
// for the expected figure of the industry-builds step, so the two cannot drift apart. The step's own walk (walkCost) is plain BigInt arithmetic; it does
// not use the engine.

/** Three tiers of a sell book: the quantity of each and its price as a percent of the type's flat price. The last one holds more than any build buys. */
export const TIERS = [{ qty: 12, pct: 100 }, { qty: 15, pct: 112 }, { qty: 1_000_000_000, pct: 135 }];

/** The ladder of a type whose flat price is `price` ISK: whole ISK, at least 1, cheapest first. */
export const ladderOf = (price) => TIERS.map((t) => ({ qty: t.qty, price: Math.max(1, Math.round((price * t.pct) / 100)) }));

/** What buying `qty` units costs by walking the ladder from its cheapest step, in hundredths of ISK; null when the ladder holds less. */
export function walkCost(ladder, qty) {
  let left = BigInt(qty);
  let cost = 0n;
  for (const step of ladder) {
    const take = left < BigInt(step.qty) ? left : BigInt(step.qty);
    cost += take * BigInt(step.price) * 100n;
    left -= take;
    if (left === 0n) return cost;
  }
  return null;
}
