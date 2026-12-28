// The expected numbers of the five builds of builds.json: total, longest time, number of jobs. No plugin code is used here.
//   - Jobs and quantities: a direct call of the industry engine with the inputs of builds.json.
//   - Total: own arithmetic on the fake's prices (server.mjs): purchases after stock, the fee of each job (feeOf) and one copy of each reaction
//     formula, because the fixture pilots own none. Hauling is off.
//   - Seconds: own arithmetic from the recipe's base time and the skill, structure and rig factors (secondsOf), placed by an own scheduler
//     (schedule). With one pilot its end is the end of the direct call. With several, the caller gives the pilot of each job, taken from the plan
//     under test: this proves the times and the slots, not that the assignment is a good one.
// All ISK amounts are BigInt hundredths, all rates ten-thousandths.
import { readFileSync } from 'node:fs';
import { adjustedOf, costIndexOf, priceOf } from './server.mjs';

export const BUILDS = JSON.parse(readFileSync(new URL('./builds.json', import.meta.url), 'utf8'));
const FIRST_PILOT = 90000201;
const ACTIVITIES = [1, 3, 4, 5, 8, 11];
const REACTION = 11;
const TEN = 10_000n;
const THIRTY_DAYS = 2_592_000;
/** The game's own limits on one job: 30 days and the blueprint's maximum runs. */
const LIMITS = { thirtyDays: true, maxProductionLimit: true };

/**
 * The fee constants, from the game's rules, not from the engine's answer. SCC surcharge: 4 % of the item value (patch 21.06, 2024-02-01).
 * A copy or an invention job is worth 2 % of its blueprint's manufacturing value (EVE Ref, JOB_COST_BASE_RATE; UNVERIFIED in the game).
 */
export const FEE = { scc: 400, scienceBase: 200 };

const ceilDiv = (n, d) => (n + d - 1n) / d;
const halfUp = (n, d) => (2n * n + d) / (2n * d);
const isk = (v) => BigInt(Math.round(v * 100));

/** One build with its pilots written out: `levels` is skill id to level, `slots` the hand-written slots. */
export function buildOf(name) {
  const b = BUILDS.builds[name];
  let id = FIRST_PILOT;
  const pilots = b.pilotGroups.flatMap((g) => Array.from({ length: g.count }, () => {
    const set = BUILDS.skillSets[g.skills];
    const levels = new Map(BUILDS.otherSkills.map((s) => [s, set.others]));
    for (const [s, l] of [...Object.entries(set.levels), ...Object.entries(g.slotLevels)]) levels.set(Number(s), l);
    return { id: id++, levels, slots: g.slots };
  }));
  return { name, ...b, pilots };
}

/** The key in `facilities` of the place an activity runs at: science runs where manufacturing does. */
const placeOf = (build, activity) => (activity === REACTION ? build.reactions : build.manufacturing);

/** Engine params of a build with no plugin in between. A single pilot is named on every item in `nodes`, so his slots order the jobs. */
export function paramsOf(build, typeIds, nodes = [], prices = priceOf, splits = {}) {
  const [first] = build.pilots;
  const at = (id) => first.levels.get(id) ?? 0;
  const named = { industry: at(3380), advancedIndustry: at(3388), reactions: at(45746), science: at(3402), research: at(3403), metallurgy: at(3409) };
  const own = new Set([3380, 3388, 45746, 3402, 3403, 3409]);
  const skills = { ...named, levels: Object.fromEntries([...first.levels].filter(([id, l]) => l > 0 && !own.has(id))) };
  const used = ACTIVITIES.filter((a) => placeOf(build, a) !== undefined);
  const one = build.pilots.length === 1 && nodes.length > 0;
  const facilities = {};
  for (const key of new Set(used.map((a) => placeOf(build, a)))) {
    const { label: _, structureId, ...f } = BUILDS.facilities[key];
    facilities[key] = { ...f, placeId: structureId };
  }
  const home = BUILDS.facilities[build.manufacturing ?? build.reactions];
  return {
    targets: build.targets.map((t) => ({ ...t, goal: 'build' })),
    split: LIMITS, ...(Object.keys(splits).length > 0 ? { splits } : {}),
    facilities, assign: Object.fromEntries(used.map((a) => [`activity:${a}`, placeOf(build, a)])), skills,
    ...(build.buy === undefined ? {} : { decisions: Object.fromEntries(build.buy.map((k) => [k, { choice: 'buy', decidedBy: 'user' }])) }),
    ...(build.invention === undefined ? {} : { invention: { enabled: true, ...build.invention, decryptorTypeId: 0 } }),
    ...(build.stock === undefined ? {} : { stockPlaces: [home.structureId] }),
    ...(one ? { assignmentUnit: Object.fromEntries(nodes.map((n) => [n, { characterId: first.id }])) } : {}),
    snapshots: {
      prices: Object.fromEntries(typeIds.map((t) => [t, { unit: Number(isk(prices(t))), source: 'depth' }])),
      adjustedPrices: Object.fromEntries(typeIds.map((t) => [t, Number(isk(adjustedOf(t)))])),
      indices: { [home.systemId]: Object.fromEntries(ACTIVITIES.map((a) => [a, indexE4(a)])) },
      ...(build.stock === undefined ? {} : { stock: { [home.structureId]: Object.fromEntries(build.stock.map((s) => [s.typeId, s.quantity])) } }),
      ...(one ? { slots: { [first.id]: first.slots }, skills: { [first.id]: skills } } : {}),
    },
  };
}

const indexE4 = (activity) => Math.round(costIndexOf(activity) * 10_000);

/**
 * The fee of one job in hundredths, rounded once, half up:
 *   fee = value x (cost index x structure cost factor + facility tax + SCC surcharge)
 * The index part is the only one a structure makes cheaper. Source: Fenris Creations' Viridian industry changes and patch 21.06 for the surcharge; the
 * value of the job is in valueOf. The fixture has no rig that lowers a cost, and no alpha pilot.
 */
export const feeOf = ({ value, indexE4: i, structureE4, taxE4 }) => halfUp(value * (BigInt(i) * BigInt(structureE4) + BigInt(taxE4 + FEE.scc) * TEN), TEN * TEN);

/** The recipe that values a job: its own, or for a science job the manufacturing one of the blueprint. An invention job counts the Tech II blueprint it invents. */
const valuedBy = (job, recipes) => recipes.of(job.activity === 8 ? job.typeId : job.blueprintTypeId, job.activity === REACTION ? REACTION : 1);

/** Estimated item value: base quantities (no material efficiency) x runs x adjusted price. A copy or invention job counts 2 % of the manufacturing value of its blueprint. */
function valueOf(job, recipes) {
  const own = job.activity === 1 || job.activity === REACTION;
  const full = valuedBy(job, recipes).inputs.reduce((s, x) => s + BigInt(x.quantity) * BigInt(job.runs) * isk(adjustedOf(x.typeId)), 0n);
  return own ? full : halfUp(full * BigInt(FEE.scienceBase), TEN);
}

/** The exact seconds of one run as a fraction: base time x blueprint TE x structure x rigs x skills. An invented blueprint has TE 4, every other one here TE 0. */
function runTimeOf(job, node, pilot, build, recipes, catalog) {
  const recipe = recipes.of(job.blueprintTypeId, job.activity);
  const place = BUILDS.facilities[placeOf(build, job.activity)];
  const structure = catalog.structures.find((s) => s.typeId === place.structureTypeId);
  let n = BigInt(recipe.seconds) * (recipes.invented.has(job.blueprintTypeId) && job.activity === 1 ? 96n : 100n);
  let d = 100n;
  const times = (e4, scale = 10_000) => { n *= BigInt(e4); d *= BigInt(scale); };
  times((job.activity === REACTION ? structure.reactionTimeE4 : structure.timeE4) || 10_000);
  for (const id of place.rigTypeIds) {
    const rig = catalog.rigs.find((r) => r.typeId === id);
    for (const s of rig.sources.filter((x) => x.kind === 'time' && x.activity === job.activity)) {
      const f = catalog.filters.find((x) => x.id === s.filterId);
      // The bonus is in 1/10,000 of a percent; the security factor multiplies it.
      if ((f.groups ?? []).includes(node.groupId) || (f.categories ?? []).includes(node.categoryId)) times(10_000_000_000 + s.bonusE4 * rig[`${place.security}E4`], 10_000_000_000);
    }
  }
  // e4 is the percent per level in 1/10,000.
  for (const s of [...recipe.skills, ...(recipe.timeSkills ?? [])]) times(1_000_000 + s.e4 * (pilot.levels.get(s.typeId) ?? 0), 1_000_000);
  return { n, d };
}
/** Job seconds: the runs times the exact time of one run, rounded up once. */
const secondsOf = (runs, t) => Number(ceilDiv(BigInt(runs) * t.n, t.d));

/** The recipe activities of every job of a plan, by blueprint and activity. */
async function recipesOf(client, jobs) {
  const held = new Map();
  for (const id of new Set(jobs.flatMap((j) => (j.activity === 8 ? [j.blueprintTypeId, j.typeId] : [j.blueprintTypeId])))) held.set(id, (await client.recipe({ typeId: id })).activities);
  return {
    invented: new Set(jobs.filter((j) => j.activity === 8).map((j) => j.typeId)),
    of(blueprintId, activity) {
      const a = held.get(blueprintId)?.find((x) => x.activity === activity && x.blueprintId === blueprintId);
      if (a === undefined) throw new Error(`no recipe of blueprint ${blueprintId}, activity ${activity}`);
      return a;
    },
  };
}

/**
 * The expected numbers of one build. `total` is what the project pays after stock, `beforeStock` the same without the stock. `jobs` holds each
 * job with its own fee and seconds, and `answer` the direct engine call. `priceOf` replaces the fake's market price.
 */
export async function expectedOf(client, name, o = {}) {
  const prices = o.priceOf ?? priceOf;
  const catalog = await client.catalog();
  const build = buildOf(name);
  const bare = await client.plan(paramsOf(build, []));
  const recipes = await recipesOf(client, bare.jobs);
  // Prices for every item of the plan, and for the base materials that value an invention or copy job.
  const typeIds = [...new Set([...bare.nodes.map((n) => n.typeId), ...bare.jobs.flatMap((j) => valuedBy(j, recipes).inputs.map((x) => x.typeId))])];
  const timeOf = (j, node) => runTimeOf(j, node, build.pilots[0], build, recipes, catalog);
  // The longest job: the most whole runs that fit it. At 30 days the game's own limit holds.
  const splits = {};
  if (build.longestJobS < THIRTY_DAYS) {
    for (const n of bare.nodes.filter((x) => x.jobIds.length > 0 && [1, REACTION].includes(x.activity))) {
      const t = timeOf(bare.jobs.find((j) => j.id === n.jobIds[0]), n);
      splits[n.key] = { ...LIMITS, maxRuns: Math.max(1, Number((BigInt(build.longestJobS) * t.d) / t.n)) };
    }
  }
  const answer = await client.plan(paramsOf(build, typeIds, bare.nodes.filter((n) => n.jobIds.length > 0).map((n) => n.key), prices, splits));
  const nodeOf = new Map(answer.nodes.flatMap((n) => n.jobIds.map((id) => [id, n])));
  const jobs = answer.jobs.map((j) => {
    const place = BUILDS.facilities[placeOf(build, j.activity)];
    const structureE4 = catalog.structures.find((s) => s.typeId === place.structureTypeId).costE4 || 10_000;
    return {
      id: j.id, typeId: j.typeId, activity: j.activity, blueprintTypeId: j.blueprintTypeId, runs: j.runs, needs: j.needs, node: nodeOf.get(j.id).key,
      seconds: secondsOf(j.runs, timeOf(j, nodeOf.get(j.id))),
      fee: feeOf({ value: valueOf(j, recipes), indexE4: indexE4(j.activity), structureE4, taxE4: place.taxE4 }),
    };
  });
  const made = new Set(answer.nodes.filter((n) => n.jobIds.length > 0).map((n) => n.typeId));
  const stock = new Map((build.stock ?? []).map((s) => [s.typeId, s.quantity]));
  const buy = answer.nodes.filter((n) => !made.has(n.typeId)).map((n) => ({ typeId: n.typeId, quantity: Math.max(0, n.demand - (stock.get(n.typeId) ?? 0)), used: Math.min(n.demand, stock.get(n.typeId) ?? 0) })).sort((a, b) => a.typeId - b.typeId);
  const cost = (key) => buy.reduce((s, x) => s + BigInt(x[key]) * isk(prices(x.typeId)), 0n);
  const purchases = cost('quantity');
  const stockValue = cost('used');
  const fees = jobs.reduce((s, j) => s + j.fee, 0n);
  const formulas = [...new Set(jobs.filter((j) => j.activity === REACTION).map((j) => j.blueprintTypeId))].reduce((s, id) => s + isk(prices(id)), 0n);
  const total = purchases + fees + formulas;
  return { name, build, answer, jobs, buy: buy.map(({ typeId, quantity }) => ({ typeId, quantity })), purchases, stockValue, fees, formulas, total, beforeStock: total + stockValue };
}

/** The slot kind an activity takes. */
const KIND = { 1: 'manufacturing', 3: 'science', 4: 'science', 5: 'science', 8: 'science', 11: 'reactions' };
const byJob = (a, b) => a.typeId - b.typeId || a.activity - b.activity || a.ordinal - b.ordinal;

/**
 * Places the jobs of `expected` on the pilots `pilotOf` names (job id to character id): of the jobs whose needs are placed, the one with the
 * longest chain of work behind it goes first (ties by type, activity, number), into the first free slot of its pilot, after its needs end. A
 * need {node, through} is the item's jobs 0..through. Throws when a job has no pilot or a pilot runs more jobs at a time than he has slots.
 */
export function schedule(expected, pilotOf) {
  const pilots = new Map(expected.build.pilots.map((p) => [p.id, p]));
  const jobs = expected.jobs.map((j) => ({ ...j, ordinal: Number(j.id.split(':')[2]), start: 0, end: 0 }));
  const byNode = Map.groupBy([...jobs].sort((a, b) => a.ordinal - b.ordinal), (j) => j.node);
  const needs = new Map(jobs.map((j) => [j, j.needs.flatMap((n) => byNode.get(n.node).slice(0, n.through + 1))]));
  const waiting = new Map(jobs.map((j) => [j, []]));
  for (const [j, list] of needs) for (const n of list) waiting.get(n).push(j);
  const chain = new Map();
  const chainOf = (j) => { if (!chain.has(j)) chain.set(j, j.seconds + Math.max(0, ...waiting.get(j).map(chainOf))); return chain.get(j); };
  const free = new Map();
  const left = new Set(jobs);
  while (left.size > 0) {
    const [j] = [...left].filter((x) => needs.get(x).every((n) => !left.has(n))).sort((a, b) => chainOf(b) - chainOf(a) || byJob(a, b));
    if (j === undefined) throw new Error('the jobs need each other');
    const pilot = pilots.get(pilotOf.get(j.id));
    if (pilot === undefined) throw new Error(`${j.id} has no pilot of the build`);
    const key = `${pilot.id}:${KIND[j.activity]}`;
    if (!free.has(key)) free.set(key, Array(pilot.slots[KIND[j.activity]]).fill(0));
    const slots = free.get(key);
    const at = slots.indexOf(Math.min(...slots));
    j.start = Math.max(slots[at], ...needs.get(j).map((n) => n.end));
    j.end = j.start + j.seconds;
    j.characterId = pilot.id;
    slots[at] = j.end;
    left.delete(j);
  }
  overSlots(jobs, expected.build);
  return { end: Math.max(...jobs.map((j) => j.end)), jobs };
}

/** Throws when a pilot runs more jobs of one kind at the same time than he has slots. Takes the jobs of any plan ({characterId, activity, start, end}). */
export function overSlots(jobs, build) {
  for (const p of build.pilots) {
    for (const [kind, n] of Object.entries(p.slots)) {
      const own = jobs.filter((j) => j.characterId === p.id && KIND[j.activity] === kind);
      for (const j of own) {
        const running = own.filter((x) => x.start <= j.start && j.start < x.end).length;
        if (running > n) throw new Error(`pilot ${p.id} runs ${running} ${kind} jobs at ${j.start} s and has ${n} slots`);
      }
    }
  }
}
