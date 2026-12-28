// Schema migration for the Industry store. A store with no keys gets `meta` and nothing else; a store from a newer schema is
// refused untouched (an older plugin must not rewrite data it cannot read). A step n -> n+1 is added here with its own test.
import { SETTINGS_KEY } from './keys.js';
import { SCHEMA_VERSION } from './schema.js';
import type { Meta } from './schema.js';
import { validateMeta } from './validate.js';

/**
 * Step contract (Store.load runs the steps on the raw stored values, then validates):
 * - A step must be idempotent. Migrated data is committed before `meta`; a meta write the host refused stays pending in memory and,
 *   if the session ends first, the next open re-runs the step on the already migrated data.
 * - A migrated value that fails its validator is quarantined from the RAW stored copy. When the key has no stored raw copy (a step
 *   that creates it), or a step renames A to B and B is invalid, the raw A is deleted with no quarantine copy and is lost.
 *   TODO when the first step that renames a key lands: keep the raw source of a renamed key until its target validates.
 * - Load commits migrated rows before `meta`, so a step can meet its own output (and rows changed since) again; a delete also waits
 *   for a pending schema-moving `meta` for that reason (Store.flushMeta). Step 2, the first that writes data, is idempotent for it.
 */
/** Steps keyed by the version they start from. Each returns the writes (key -> value, null = delete) that bring the data to n+1. */
export type Step = (values: ReadonlyMap<string, unknown>) => Map<string, unknown | null>;
export const MIGRATIONS: Record<number, Step> = {
  // 1 -> 2: identity. Schema 2 only widens what the facility validator accepts (ESI may fill rigTypeIds, services and label), so
  // every schema-1 value is valid at 2 and nothing is rewritten; the bump keeps 0.1.0 from quarantining schema-2 profiles.
  1: () => new Map(),
  // 2 -> 3: strips `splitRule` from the settings value (no build ever wrote it, but a value holding it would fail the schema-3
  // validator and the whole settings key would be quarantined, own prices and hub with it). Writes only when the field is present,
  // so a re-run on its own output writes nothing. Every other schema-2 value is valid at 3: the new fields are optional.
  // With meta missing or corrupt no step runs, so a schema-2 settings value that still holds splitRule is quarantined whole (kept in its quarantine copy, not lost).
  2: (values) => {
    const s = values.get(SETTINGS_KEY);
    if (typeof s !== 'object' || s === null || Array.isArray(s) || !Object.hasOwn(s, 'splitRule')) return new Map();
    const { splitRule: _dropped, ...rest } = s as Record<string, unknown>;
    return new Map([[SETTINGS_KEY, rest]]);
  },
  // 3 -> 4: identity. Schema 4 only adds the optional `assume.spread`, so every schema-3 value is valid at 4; the bump keeps 0.7.0
  // from quarantining a revision that carries it.
  3: () => new Map(),
  // 4 -> 5: identity. Schema 5 only adds the optional `summary.costLacks`, so every schema-4 value is valid at 5, and a total stored
  // before it stays without a mark; the bump keeps 0.7.9 from quarantining the project index.
  4: () => new Map(),
};

export type MetaState =
  | { kind: 'missing' }              // a new store (or one the host reset after a corrupt file), or meta lost: write a fresh one
  | { kind: 'corrupt'; value: unknown }
  | { kind: 'newer'; schema: number }
  | { kind: 'ok'; meta: Meta };

export function readMeta(values: ReadonlyMap<string, unknown>, metaKey: string, version = SCHEMA_VERSION): MetaState {
  if (!values.has(metaKey)) return { kind: 'missing' };
  const v = values.get(metaKey);
  const schema = typeof v === 'object' && v !== null ? (v as { schema?: unknown }).schema : undefined;
  if (Number.isSafeInteger(schema) && (schema as number) > version) return { kind: 'newer', schema: schema as number };
  if (validateMeta(v).length) return { kind: 'corrupt', value: v };
  return { kind: 'ok', meta: v as Meta };
}

export const freshMeta = (at: string, version = SCHEMA_VERSION): Meta => ({ schema: version, createdAt: at, quotaBytesSeen: 0 });

/** The migration steps from `from` up to `version`, in order. Throws when a step is missing. */
export function stepsFrom(from: number, version = SCHEMA_VERSION, steps: Record<number, Step> = MIGRATIONS): Step[] {
  const out: Step[] = [];
  for (let n = from; n < version; n++) {
    const s = steps[n];
    if (!s) throw new Error(`no migration from schema ${n}`);
    out.push(s);
  }
  return out;
}
