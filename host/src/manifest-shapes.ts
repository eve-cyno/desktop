// Test-only: the at-cap manifest shapes that cost the most stack. selftest-manifest.ts parses, compiles and calls them in a cold process
// (M-stack-*); the stack-margin mode (testmode-stackmargin.ts) measures how much stack they leave in the main thread and in the
// validator's worker. Neither the product start nor the product package needs this file.

export type Obj = Record<string, unknown>;
export const base = (over: Obj = {}): Obj => ({
  id: 'dev.evecyno.t', name: 'Test plugin', version: '1.0.0', engines: { 'eve-cyno-api': '^1.0' }, main: 'index.html', ...over,
});
export const svc = (params: object, extra: Obj = {}) => ({ contributes: { services: [{ id: 'intel.hostiles', version: '1.0.0', methods: { list: { params, result: { type: 'object' } } }, ...extra }] } });
export const names = (n: number) => Array.from({ length: n }, (_, i) => `p${i}`);
export const strProps = (n: number) => Object.fromEntries(names(n).map(k => [k, { type: 'string' }]));

// Stack: the costliest shapes at the node (128) and depth (16) caps. A cold ajv uses the most stack and Windows has less
// of it than Linux.
export const NODES = 128, DEPTH = 16;
const heavy = (a: unknown): Obj => ({
  type: 'object', required: ['b'], minProperties: 1, maxProperties: 9, properties: { b: { type: 'string' } },
  dependentRequired: { b: ['b'] }, propertyNames: { maxLength: 9 }, unevaluatedProperties: a,
});
export const stackShapes: Record<string, () => Obj> = {
  // root, 126 properties and unevaluatedProperties false (which checks every property name in one expression)
  flat: () => ({ type: 'object', properties: strProps(NODES - 2), unevaluatedProperties: false }),
  // 15 levels of 5 nodes down to depth 16, each evaluating the next through unevaluatedProperties; siblings fill the rest
  chain: () => {
    let s: unknown = false;
    for (let d = 1; d < DEPTH; d++) s = heavy(s);
    return { type: 'object', properties: { ...strProps(NODES - 3 - (DEPTH - 1) * 5), zz: s }, unevaluatedProperties: false };
  },
  depreq: () => ({ type: 'object', dependentRequired: { a: names(NODES - 2) } }),
  refs: () => ({
    type: 'object', properties: Object.fromEntries(names(64).map(k => [k, { $ref: '#/$defs/d' }])),
    $defs: { d: { type: 'object', properties: strProps(NODES - 67), unevaluatedProperties: false } },
  }),
};
/** The value each stack shape is called with: 64 properties, so the `refs` shape reaches its $defs function too. */
export const stackValue = (): Obj => Object.fromEntries(names(64).map(k => [k, {}]));
