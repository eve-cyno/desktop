// The evecyno.industry fixtures: a Plan engine that echoes every private marker it is given back into its answer (as a real
// engine answers stock taken, job rows, characters and places), projects that carry those markers, a store spy, and the host's service
// validator (newPluginAjv of host/src/manifest.ts), so a test can prove the tools pass none of it on.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeStorage } from './storage.js';
import { P, T0, project } from './runner.js';
import type { Spec } from './runner.js';
import { Store } from '../../src/store/store.js';

// build/test/fakes/ -> the plugin root
const PLUGIN_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// ---- the markers: none of them may ever leave through a tool ----
export const MARK_CHAR = 'MARK-CHAR-7731';
export const MARK_CHAR_ID = 7731;
export const MARK_STOCK = 987654;
export const MARK_STRUCT = 'MARK-STRUCT';
export const MARK_STRUCT_ID = 1_035_000_007_946;
export const MARK_SYSTEM = 30_045_678;
export const OWNED_ME = 7, OWNED_TE = 14;
export const PLAN_ME = 10, PLAN_TE = 20;
export const MARK_STRINGS = [MARK_CHAR, MARK_STRUCT];
export const MARK_NUMBERS = [MARK_CHAR_ID, MARK_STOCK, MARK_STRUCT_ID, MARK_SYSTEM, P, OWNED_ME, OWNED_TE];

export const TARGET = 1000, PART = 1001;
export const TARGET_KEY = `${TARGET}:1`, PART_KEY = `${PART}:1`, LEAF_KEY = '34:0';

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Rec : {});

/** A head-revision input with every private marker in it: stock, an owned blueprint, characters, a structure, a system. Live skills
 * are not stored: the tests hand them to the session and prove the gross runs send ZERO_SKILLS. */
export function markedInput(o: { stock?: boolean; owned?: boolean; partChoice?: string; decidedBy?: string; systemId?: number; taxE4?: number; activityTaxE4?: Record<string, number> } = {}): Rec {
  const stock = o.stock ?? true, owned = o.owned ?? true;
  return {
    targets: [{ typeId: TARGET, quantity: 2 }],
    me: PLAN_ME, te: PLAN_TE,
    ...(stock ? { stockPlaces: [P], reserve: { reserve: true } } : { stockPlaces: [], reserve: { reserve: false } }),
    assignmentUnit: { [TARGET_KEY]: { member: MARK_CHAR, characterId: MARK_CHAR_ID } },
    assistPins: [{ target: TARGET_KEY, characterId: MARK_CHAR_ID }],
    ...(owned ? { blueprints: { [TARGET]: { me: OWNED_ME, te: OWNED_TE, runs: 0, assumed: false } } } : {}),
    facilities: { [MARK_STRUCT]: { structureTypeId: 35827, rigTypeIds: [43920], security: 'low', placeId: MARK_STRUCT_ID, systemId: o.systemId ?? MARK_SYSTEM,
      taxE4: o.taxE4 ?? 1000, ...(o.activityTaxE4 === undefined ? {} : { activityTaxE4: o.activityTaxE4 }) } },
    assign: { manufacturing: MARK_STRUCT },
    decisions: { [PART_KEY]: { choice: o.partChoice ?? (stock ? 'stock' : 'buy'), decidedBy: o.decidedBy ?? 'user' } },
  };
}

/** A store with projects from `specs` (each with the marked input unless the spec gives one). */
export async function markedStore(specs: Spec[], o: { assist?: boolean; storage?: FakeStorage } = {}): Promise<{ store: Store; storage: FakeStorage }> {
  const storage = o.storage ?? new FakeStorage();
  const store = await Store.open(storage, { now: () => T0 });
  for (const s of specs) await project(store, { input: markedInput(), ...s, claim: s.claim ?? MARK_STOCK, place: s.place ?? P });
  if (o.assist === true) await store.setSettings({ ...store.getSettings(), assist: true });
  return { store, storage };
}

/** The store as the tools see it, recording every method called on it. */
export function storeSpy(store: Store): { store: Store; calls: string[] } {
  const calls: string[] = [];
  const spy = new Proxy(store, {
    get(t, k, r) {
      const v = Reflect.get(t, k, r) as unknown;
      if (typeof v !== 'function') return v;
      return (...a: unknown[]) => { calls.push(String(k)); return (v as (...x: unknown[]) => unknown).apply(t, a); };
    },
  });
  return { store: spy, calls };
}

/**
 * A Plan engine that answers like the real one and echoes back every private thing in its params: stock taken from the stock places and
 * snapshot, the job's character and facility, the owned blueprint's levels, the skills (time and makespan), the facilities. Cost is
 * there only when the call carries adjusted prices (a priced run); `fail` makes every Plan call throw.
 */
export function markedEngine(o: { fail?: boolean } = {}) {
  const calls: Rec[] = [];
  return {
    calls,
    async plan(p: Rec): Promise<unknown> {
      calls.push(p);
      if (o.fail === true) throw new Error('engine down');
      const t = rec(((p.targets as unknown[] | undefined) ?? [])[0]);
      const qty = typeof t.quantity === 'number' ? t.quantity : 1;
      const bp = rec(rec(p.blueprints)[TARGET]);
      const me = typeof bp.me === 'number' ? bp.me : (typeof p.me === 'number' ? p.me : 0);
      const te = typeof bp.te === 'number' ? bp.te : (typeof p.te === 'number' ? p.te : 0);
      const industry = typeof rec(p.skills).industry === 'number' ? rec(p.skills).industry as number : 0;
      const snap = rec(p.snapshots);
      const stockPlaces = (p.stockPlaces as unknown[] | undefined) ?? [];
      const taken = stockPlaces.length > 0 || snap.stock !== undefined ? MARK_STOCK : 0;
      const partChoice = rec(rec(p.decisions)[PART_KEY]).choice;
      // With no decision the engine's policy decides: the Part is built unless stock covers it.
      const partBuilt = partChoice === 'build' || (partChoice === undefined && taken === 0);
      // As the engine: the cost index is the snapshot's row for the facility's system and activity 1 (none: index_missing, the plan is
      // incomplete and the job has no fee); the tax is the facility's activityTaxE4 for activity 1, else its taxE4, else 0.
      const fac = rec(rec(p.facilities)[MARK_STRUCT]);
      const ix = rec(rec(snap.indices)[String(fac.systemId)])['1'];
      const indexMissing = typeof ix !== 'number';
      const actTax = rec(fac.activityTaxE4)['1'];
      const tax = typeof actTax === 'number' ? actTax : (typeof fac.taxE4 === 'number' ? fac.taxE4 : 0);
      const fee = { eiv: 100_000_000, index: indexMissing ? 0 : ix, structureCost: 9500, rigCost: 10_000, tax, scc: 400, alpha: 0, total: 0 };
      // Total = HalfUp(EIV x (Index x SC x RC + Tax + SCC + Alpha)), rates in ten-thousandths: index 5% and tax 10% give 1,000,000.00 x (0.05 x 0.95 + 0.1 + 0.04) = 187,500.00
      fee.total = indexMissing ? 0 : Math.round(fee.eiv * (fee.index * fee.structureCost * fee.rigCost / 1e12 + (fee.tax + fee.scc + fee.alpha) / 1e4));
      const job = (key: string, runs: number) => ({
        id: `${key}:0`, runs, me, te, facility: MARK_STRUCT, characterId: MARK_CHAR_ID, member: MARK_CHAR,
        material: { me, structureE4: 9900, securityE4: 10_000, rigs: 1, rigOverlap: false, rigFactorsE10: [9_800_000_000] },
        time: { te, skillsE4: 10_000 - 400 * industry, structureE4: 8500, securityE4: 10_000, rigs: 1, rigFactorsE10: [8_000_000_000] },
        fee: { ...fee }, place: MARK_STRUCT_ID, systemId: MARK_SYSTEM,
      });
      const jobs = [job(TARGET_KEY, qty), ...(partBuilt ? [job(PART_KEY, qty)] : [])];
      const nodes = [
        { key: TARGET_KEY, typeId: TARGET, activity: 1, kind: 'manufacturing', stage: 'capital-components', name: 'Widget', jobIds: [jobs[0]!.id], me, te },
        { key: PART_KEY, typeId: PART, activity: 1, kind: 'manufacturing', stage: 'components', name: 'Part', jobIds: partBuilt ? [`${PART_KEY}:0`] : [], me, te },
        { key: LEAF_KEY, typeId: 34, activity: 0, kind: 'leaf', name: 'Tritanium', jobIds: [] },
      ];
      const priced = snap.adjustedPrices !== undefined;
      const buy = 500_000_000 + (partChoice === 'stock' ? -1 : 0) - taken * 100;
      const totals = {
        jobs: jobs.length, manufacturingRuns: qty * jobs.length, reactionRuns: 0, schematicCycles: 0, inventionAttempts: 0, incomplete: indexMissing,
        ...(priced ? { cost: { buy, fees: fee.total * jobs.length, total: buy + fee.total * jobs.length, perUnit: [{ typeId: TARGET, quantity: qty, cost: Math.round((buy + fee.total) / qty) }] } } : {}),
      };
      return {
        engineVersion: '2.3.0', sdeBuild: '3700000_20261201', targets: [{ typeId: TARGET, quantity: qty }], nodes, jobs, totals,
        makespan: Math.round(18_000 * (1 - 0.04 * industry)),
        buyList: [{ typeId: 34, quantity: MARK_STOCK }], stockTaken: taken > 0 ? [{ typeId: 34, place: P, quantity: taken }] : [],
        haulList: [{ from: MARK_STRUCT_ID, systemId: MARK_SYSTEM }], slotLoad: [{ member: MARK_CHAR, characterId: MARK_CHAR_ID }],
        skillsUsed: p.skills, facilities: p.facilities, owned: p.blueprints,
      };
    },
  };
}

// ---- the host's service validator ----

interface AjvLike {
  addKeyword(def: { keyword: string; schemaType: string }): AjvLike;
  compile(schema: unknown): ((v: unknown) => boolean) & { errors?: unknown };
}
type AjvCtor = new (o: Record<string, unknown>) => AjvLike;
const Ajv2020 = (createRequire(join(PLUGIN_ROOT, '..', '..', 'host', 'package.json'))('ajv/dist/2020') as { default: AjvCtor }).default;

/** newPluginAjv() of host/src/manifest.ts: the validator the host runs on every service result. */
export function pluginAjv(): AjvLike {
  return new Ajv2020({ strict: true, inlineRefs: false, loopEnum: 8, loopRequired: 8, logger: false })
    .addKeyword({ keyword: 'x-unit', schemaType: 'string' }).addKeyword({ keyword: 'x-enumLabels', schemaType: 'array' })
    .addKeyword({ keyword: 'x-multiline', schemaType: 'boolean' }).addKeyword({ keyword: 'x-preview', schemaType: 'boolean' });
}

/** The declared schemas of evecyno.industry (plugin.json). */
export function serviceSchemas(): { packGet: { params: unknown; result: unknown }; toolsCall: { params: unknown; result: unknown } } {
  const m = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'plugin.json'), 'utf8')) as { contributes: { services: { id: string; methods: never }[] } };
  return m.contributes.services.find((s) => s.id === 'evecyno.industry')!.methods;
}

/** Every number in a value, at any depth. */
export function numbersIn(v: unknown, out: number[] = []): number[] {
  if (typeof v === 'number') out.push(v);
  else if (Array.isArray(v)) for (const x of v) numbersIn(x, out);
  else if (typeof v === 'object' && v !== null) for (const x of Object.values(v)) numbersIn(x, out);
  return out;
}
