// Names, groups and stages of plan nodes of the build.
//
// The stage is the engine's own PlanNode.stage (engine 2.2.0, industry/plan_assign.go:45, the stage table moved into the engine;
// a comparison over 17 plans and 1 979 nodes found no difference). A node with no stage, or one this version does not know, has none:
// there is no fallback table in the plugin.
//
// nodeLabel reads the name, groupId and categoryId that the engine puts on each PlanNode from the pack (empty and 0 for a
// type the pack does not list), with no engine call. A blueprint node (invention, copy, research: its typeId is a blueprint) takes the
// name only, so groupId and categoryId stay null with no warning; one the pack does not name
// is named by one Recipe call. A build node the pack does not name shows the type id (name null) with label-no-name, never a guess.
//
// A node without those fields (a caller's own node shape) is still looked up once per client (one client per session): Recipe(typeId)
// gives the exact name, then Search {text: name, kind: 'any', limit: 50} gives the hit with the same typeId and its group and category.
// There is never a Search by numeric text. All label lookups live here.

import { STAGES } from '../store/stages.js';
import type { Stage } from '../store/stages.js';
export { STAGES };
export type { Stage };

export type LabelWarning = 'label-no-name' | 'label-no-group';
export interface Label { name: string | null; groupId: number | null; categoryId: number | null; stage: Stage | null; warning?: LabelWarning }

/** What labels read of a PlanNode; name, groupId and categoryId are the engine's. */
export interface LabelNode {
  readonly typeId: number; readonly kind: string; readonly depth: number;
  readonly name?: string; readonly groupId?: number; readonly categoryId?: number;
  /** The engine PlanNode.stage (2.2.0, industry/plan_assign.go:45); absent or unknown means no stage. */
  readonly stage?: string;
}

export interface LabelClient {
  recipe(p: { typeId: number }): Promise<unknown>;
  search(p: { text: string; kind: 'any'; limit: number }): Promise<unknown>;
}

const SEARCH_LIMIT = 50;
const BLUEPRINT_KINDS = new Set(['invention', 'copy', 'research']);

/** The stage the engine put on a node (PlanNode.stage, engine 2.2.0); null when absent or a name this version does not know. */
export function engineStage(n: { readonly stage?: unknown }): Stage | null {
  return typeof n.stage === 'string' && (STAGES as readonly string[]).includes(n.stage) ? (n.stage as Stage) : null;
}

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

type Lookup = Omit<Label, 'stage'> & { transient?: true };

/**
 * The label of a node from its own engine fields, or null when an engine call must name it: a blueprint node with no name, or a
 * node without the fields. A groupId or categoryId of 0 is none.
 */
export function nodeLabel(n: LabelNode): Omit<Label, 'stage'> | null {
  if (typeof n.name !== 'string') return null;
  const name = n.name.trim() !== '' ? n.name : null;
  if (BLUEPRINT_KINDS.has(n.kind)) return name === null ? null : { name, groupId: null, categoryId: null };
  if (name === null) return { name: null, groupId: null, categoryId: null, warning: 'label-no-name' };
  const groupId = isId(n.groupId) && n.groupId > 0 ? n.groupId : null;
  const categoryId = isId(n.categoryId) && n.categoryId > 0 ? n.categoryId : null;
  return groupId === null || categoryId === null ? { name, groupId: null, categoryId: null, warning: 'label-no-group' } : { name, groupId, categoryId };
}
const sessions = new WeakMap<LabelClient, Map<number, Promise<Lookup>>>();


async function lookup(client: LabelClient, typeId: number, nameOnly: boolean): Promise<Lookup> {
  let recipe: unknown;
  try {
    recipe = await client.recipe({ typeId });
  } catch {
    return { name: null, groupId: null, categoryId: null, warning: 'label-no-name', transient: true };
  }
  const name = isRec(recipe) && typeof recipe.name === 'string' && recipe.name.trim() !== '' ? recipe.name : null;
  if (name === null) return { name: null, groupId: null, categoryId: null, warning: 'label-no-name' };
  if (nameOnly || (isRec(recipe) && recipe.blueprint === true)) return { name, groupId: null, categoryId: null };
  const none: Lookup = { name, groupId: null, categoryId: null, warning: 'label-no-group' };
  if (/^\d+$/.test(name.trim())) return none; // a numeric text would also match the type-id bucket
  let hits: unknown;
  try {
    hits = await client.search({ text: name, kind: 'any', limit: SEARCH_LIMIT });
  } catch {
    return { ...none, transient: true }; // a failed Search may be transient, like a failed Recipe
  }
  const hit = Array.isArray(hits) ? hits.find((h) => isRec(h) && h.typeId === typeId) : undefined;
  if (!isRec(hit) || !isId(hit.group) || !isId(hit.category)) return none;
  return { name, groupId: hit.group, categoryId: hit.category };
}

/**
 * The label of each distinct node typeId. A typeId's lookup is cached for the client (a session); a lookup that throws is dropped from the
 * cache so the next call asks again, and so is a Recipe call that failed. The stage follows the first node of that typeId in `nodes`.
 */
export async function labelNodes(nodes: readonly LabelNode[], client: LabelClient): Promise<Map<number, Label>> {
  let cache = sessions.get(client);
  if (cache === undefined) sessions.set(client, (cache = new Map()));
  const first = new Map<number, LabelNode>();
  for (const n of nodes) if (!first.has(n.typeId)) first.set(n.typeId, n);
  const out = new Map<number, Label>();
  for (const [typeId, n] of first) {
    const own = nodeLabel(n);
    if (own !== null) {
      out.set(typeId, { ...own, stage: engineStage(n) });
      continue;
    }
    let p = cache.get(typeId);
    if (p === undefined) {
      p = lookup(client, typeId, BLUEPRINT_KINDS.has(n.kind));
      cache.set(typeId, p);
    }
    let l: Lookup;
    try {
      l = await p;
    } catch (e) {
      cache.delete(typeId);
      throw e;
    }
    if (l.transient) cache.delete(typeId); // a failed Recipe call may be transient
    out.set(typeId, { name: l.name, groupId: l.groupId, categoryId: l.categoryId, stage: engineStage(n), ...(l.warning ? { warning: l.warning } : {}) });
  }
  return out;
}
