// What the best-price marks rely on, against the real engine. `completeOf` (src/ui/wizard-plan.ts) takes a fee read that answered as
// complete, also when it lacks an adjusted price of one type or the cost index of the system. That gives no wrong mark only because the engine
// then leaves `buildCost` out of the nodes concerned. Skips when the engine dist is not built.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineHelper, oracleLine } from './fakes/oracle.js';

const SYSTEM = 30000142, OTHER_SYSTEM = 30002187;
const TRITANIUM = 34, ISHTAR = 12005, VEXOR = 626, RAM = 11478, FERMIONIC = 17317;
interface Node { key: string; typeId: number; kind: string; buildCost?: number }
interface Plan { nodes: Node[]; buyList: Array<{ typeId: number }>; warnings?: Array<{ code: string; typeId?: number }> }
interface Snap { prices: Record<number, unknown>; adjustedPrices: Record<number, bigint>; indices: Record<number, Record<number, number>> }

test('real engine: a node without all its fees has no buildCost, when an adjusted price or the index row is missing', { timeout: 300_000 }, async (t) => {
  const h = await engineHelper();
  if (h.missingDist() !== '' || h.missingData() !== '') { t.skip('no engine dist or data pin'); return; }
  const base = (JSON.parse(oracleLine(h, 'plan-assignment-unit')) as { params: Record<string, unknown> }).params;
  const at = (f: unknown): object => ({ ...(f as object), systemId: SYSTEM });
  const params = { ...base, manufacturing: at(base.manufacturing), reactions: at(base.reactions) };
  const { client } = await h.realClient();
  try {
    const run = (snap: Partial<Snap>): Promise<Plan> => client.plan({ ...params, snapshots: { ...(base.snapshots as object), ...snap } }) as Promise<Plan>;
    const codes = (p: Plan): string[] => (p.warnings ?? []).map((w) => w.code);
    const built = (p: Plan): Node[] => p.nodes.filter((n) => n.kind !== 'leaf');
    // A full read first: an adjusted price for every type of the plan, and for those only the fees need (the engine names them).
    const bare = await run({});
    const types = new Set([...bare.nodes, ...bare.buyList].map((n) => n.typeId));
    const prices = Object.fromEntries([...types].map((x) => [x, { unit: 100_000n, source: 'top' }]));
    const adjustedPrices: Record<number, bigint> = Object.fromEntries([...types].map((x) => [x, 90_000n]));
    const indices = { [SYSTEM]: { 1: 500, 3: 500, 4: 500, 5: 500, 8: 500, 11: 500 } };
    let full = await run({ prices, adjustedPrices, indices });
    for (const w of full.warnings ?? []) if (w.code === 'adjusted_price_missing') adjustedPrices[w.typeId!] = 90_000n;
    full = await run({ prices, adjustedPrices, indices });
    assert.ok(built(full).length > 1, JSON.stringify(full.nodes.map((n) => [n.key, n.kind])));
    assert.deepEqual(built(full).filter((n) => typeof n.buildCost !== 'number').map((n) => n.key), [], `with a full read every built node has one; ${codes(full).join()}`);

    // Tritanium goes into the Vexor and the R.A.M. (the hull above them has no figure either); the reactions do not use it and keep theirs.
    const { [TRITANIUM]: _gone, ...rest } = adjustedPrices;
    const noPrice = await run({ prices, adjustedPrices: rest, indices });
    assert.deepEqual((noPrice.warnings ?? []).filter((w) => w.code === 'adjusted_price_missing').map((w) => w.typeId), [TRITANIUM]);
    const costOf = (p: Plan, type: number): number | undefined => { const n = built(p).find((x) => x.typeId === type); assert.ok(n, `type ${type} is built`); return n.buildCost; };
    for (const type of [ISHTAR, VEXOR, RAM]) assert.equal(costOf(noPrice, type), undefined, `no adjusted price: type ${type} has no buildCost`);
    assert.equal(costOf(noPrice, FERMIONIC), costOf(full, FERMIONIC), 'a job without that input keeps its buildCost');

    const noRow = await run({ prices, adjustedPrices, indices: { [OTHER_SYSTEM]: indices[SYSTEM]! } });
    assert.ok(codes(noRow).includes('index_missing'));
    assert.deepEqual(built(noRow).filter((n) => n.buildCost !== undefined).map((n) => n.key), [], 'no index row: no built node has a buildCost');
  } finally { client.dispose(); }
});
