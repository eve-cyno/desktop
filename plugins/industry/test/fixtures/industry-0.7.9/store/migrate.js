// Schema migration for the Industry store. A store with no keys gets `meta` and nothing else; a store from a newer schema is
// refused untouched (an older plugin must not rewrite data it cannot read). A step n -> n+1 is added here with its own test.
import { SETTINGS_KEY } from './keys.js';
import { SCHEMA_VERSION } from './schema.js';
import { validateMeta } from './validate.js';
export const MIGRATIONS = {
    // 1 -> 2: identity. Schema 2 only widens what the facility validator accepts (ESI may fill rigTypeIds, services and label), so
    // every schema-1 value is valid at 2 and nothing is rewritten; the bump keeps 0.1.0 from quarantining schema-2 profiles.
    1: () => new Map(),
    // 2 -> 3: strips `splitRule` from the settings value (no build ever wrote it, but a value holding it would fail the schema-3
    // validator and the whole settings key would be quarantined, own prices and hub with it). Writes only when the field is present,
    // so a re-run on its own output writes nothing. Every other schema-2 value is valid at 3: the new fields are optional.
    // With meta missing or corrupt no step runs, so a schema-2 settings value that still holds splitRule is quarantined whole (kept in its quarantine copy, not lost).
    2: (values) => {
        const s = values.get(SETTINGS_KEY);
        if (typeof s !== 'object' || s === null || Array.isArray(s) || !Object.hasOwn(s, 'splitRule'))
            return new Map();
        const { splitRule: _dropped, ...rest } = s;
        return new Map([[SETTINGS_KEY, rest]]);
    },
    // 3 -> 4: identity. Schema 4 only adds the optional `assume.spread`, so every schema-3 value is valid at 4; the bump keeps 0.7.0
    // from quarantining a revision that carries it.
    3: () => new Map(),
};
export function readMeta(values, metaKey, version = SCHEMA_VERSION) {
    if (!values.has(metaKey))
        return { kind: 'missing' };
    const v = values.get(metaKey);
    const schema = typeof v === 'object' && v !== null ? v.schema : undefined;
    if (Number.isSafeInteger(schema) && schema > version)
        return { kind: 'newer', schema: schema };
    if (validateMeta(v).length)
        return { kind: 'corrupt', value: v };
    return { kind: 'ok', meta: v };
}
export const freshMeta = (at, version = SCHEMA_VERSION) => ({ schema: version, createdAt: at, quotaBytesSeen: 0 });
/** The migration steps from `from` up to `version`, in order. Throws when a step is missing. */
export function stepsFrom(from, version = SCHEMA_VERSION, steps = MIGRATIONS) {
    const out = [];
    for (let n = from; n < version; n++) {
        const s = steps[n];
        if (!s)
            throw new Error(`no migration from schema ${n}`);
        out.push(s);
    }
    return out;
}
