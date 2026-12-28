// The contributed schemas of plugin.json (contributes.settings, every service method's params and result) against the host's own schema rule
// (host/src/manifest.ts SchemaBudget: the keyword ALLOWLIST, the walked sub-schema positions, the node caps). The host refuses the whole manifest
// on one keyword it does not allow (`pattern`, `patternProperties`, `format`, ...): a release once carried six `pattern` keywords that every
// plugin test passed and the host's parseManifest refused (selftest-bundled-grants BG-assets, selftest-manifest M-bundled-parse).
// The host module imports ajv, semver and JSON modules and cannot load in this build, so the rule is read from its source text at test time:
// a keyword added to or taken from the host allowlist changes this test with it, never a copy kept here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// build/test/ -> the plugin root
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const m = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'));
const hostSrc = readFileSync(join(root, '..', '..', 'host', 'src', 'manifest.ts'), 'utf8');

/** The string items of `const NAME = new Set([...])` in the host source. */
function hostSet(name: string): Set<string> {
  const body = new RegExp(`const ${name} = new Set\\(\\[([\\s\\S]*?)\\]\\)`).exec(hostSrc);
  assert.ok(body, `host/src/manifest.ts declares ${name}`);
  const items = [...body[1].replace(/\/\/[^\n]*/g, '').matchAll(/'([^']+)'/g)].map((x) => x[1]);
  assert.ok(items.length > 0, `${name} has items`);
  return new Set(items);
}
function hostNumber(name: string): number {
  const v = new RegExp(`const ${name} = (\\d+);`).exec(hostSrc);
  assert.ok(v, `host/src/manifest.ts declares ${name}`);
  return Number(v[1]);
}

const ALLOWED = hostSet('ALLOWED');
const SUB_ONE = hostSet('SUB_ONE');
const SUB_ARR = hostSet('SUB_ARR');
const SUB_MAP = hostSet('SUB_MAP');
const MAX_SCHEMA_NODES = hostNumber('MAX_SCHEMA_NODES');
const MAX_NODES = hostNumber('MAX_NODES');
const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The host walk: every keyword at every schema position must be allowed; returns the node count (true and false count, as in the host). */
function walk(node: unknown, ptr: string, problems: string[]): number {
  if (typeof node === 'boolean') return 1;
  if (!isMap(node)) return 0;
  let n = 1;
  for (const [k, v] of Object.entries(node)) {
    if (!ALLOWED.has(k)) problems.push(`${ptr}: keyword "${k}" is not allowed in a contributed schema`);
    if (k === 'dependentRequired' && isMap(v)) for (const names of Object.values(v)) n += 1 + (Array.isArray(names) ? names.length : 0);
    if (k === '$ref') continue;
    if (SUB_MAP.has(k) && isMap(v)) for (const [name, child] of Object.entries(v)) n += walk(child, `${ptr}/${k}/${name}`, problems);
    else if (SUB_ARR.has(k) && Array.isArray(v)) v.forEach((child, i) => { n += walk(child, `${ptr}/${k}/${i}`, problems); });
    else if (SUB_ONE.has(k)) n += walk(v, `${ptr}/${k}`, problems);
  }
  return n;
}

/** Every contributed schema of a manifest, as the host's parseInner hands them to SchemaBudget.check. */
function contributed(man: any): { field: string; schema: unknown }[] {
  const out: { field: string; schema: unknown }[] = [];
  if (man.contributes?.settings !== undefined) out.push({ field: 'contributes.settings', schema: man.contributes.settings });
  (man.contributes?.services ?? []).forEach((s: any, i: number) => {
    for (const [name, meth] of Object.entries<any>(s.methods ?? {})) {
      out.push({ field: `contributes.services[${i}].methods.${name}.params`, schema: meth.params });
      out.push({ field: `contributes.services[${i}].methods.${name}.result`, schema: meth.result });
    }
  });
  return out;
}

test('the rule read from the host is the one it enforces: pattern, patternProperties and format are refused, type and enum allowed', () => {
  for (const k of ['pattern', 'patternProperties', 'format']) assert.ok(!ALLOWED.has(k), k);
  for (const k of ['type', 'enum', 'maxLength', 'properties', 'items']) assert.ok(ALLOWED.has(k), k);
  const problems: string[] = [];
  walk({ type: 'object', properties: { a: { type: 'array', items: { type: 'string', pattern: '^x$' } } } }, '', problems);
  assert.deepEqual(problems, ['/properties/a/items: keyword "pattern" is not allowed in a contributed schema']);
});

test('every contributed schema of plugin.json uses only keywords the host allows, within the host node caps', () => {
  const schemas = contributed(m);
  assert.ok(schemas.length >= 14, `found the service schemas (${schemas.length})`);
  const problems: string[] = [];
  let total = 0;
  for (const { field, schema } of schemas) {
    const own: string[] = [];
    const nodes = walk(schema, '', own);
    problems.push(...own.map((p) => `${field}${p}`));
    if (nodes > MAX_SCHEMA_NODES) problems.push(`${field}: ${nodes} nodes, more than ${MAX_SCHEMA_NODES}`);
    total += nodes;
  }
  if (total > MAX_NODES) problems.push(`all contributed schemas: ${total} nodes, more than ${MAX_NODES}`);
  assert.deepEqual(problems, []);
});
