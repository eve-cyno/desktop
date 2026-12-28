// Schema migration for the Industry store. A store with no keys gets `meta` and nothing else; a store from a newer schema is
// refused untouched (an older plugin must not rewrite data it cannot read). Version 1 is the first schema, so the table of steps is
// empty; a step n -> n+1 is added here with its own test when schema 2 comes.
import { SCHEMA_VERSION } from './schema.js';
import { validateMeta } from './validate.js';
export const MIGRATIONS = {};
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
