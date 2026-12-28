import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// build/test/ -> the plugin root
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const m = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'));
type Schema = boolean | { [k: string]: unknown };
const svc = m.contributes?.services?.find((s: { id: string }) => s.id === 'evecyno.industry');

// The host counts a node for every schema, boolean ones too (host/src/manifest.ts SchemaBudget.walk): same walk here.
const MAP = ['properties', 'patternProperties', '$defs', 'dependentSchemas'], ONE = ['items', 'additionalProperties', 'not', 'if', 'then', 'else', 'contains', 'unevaluatedProperties', 'propertyNames'], ARR = ['anyOf', 'allOf', 'oneOf', 'prefixItems'];
function walk(node: Schema, path: string, visit: (n: { [k: string]: unknown }, path: string) => void): number {
  let count = 1;
  if (typeof node === 'boolean') return count;
  visit(node, path);
  for (const [k, v] of Object.entries(node)) {
    if (MAP.includes(k) && v && typeof v === 'object') for (const [name, c] of Object.entries(v)) count += walk(c as Schema, `${path}/${k}/${name}`, visit);
    else if (ARR.includes(k) && Array.isArray(v)) v.forEach((c, i) => { count += walk(c as Schema, `${path}/${k}/${i}`, visit); });
    else if (ONE.includes(k) && (typeof v === 'object' || typeof v === 'boolean')) count += walk(v as Schema, `${path}/${k}`, visit);
  }
  return count;
}

test('evecyno.industry 1.0.0 declares exactly packGet and toolsCall', () => {
  assert.ok(svc, 'contributes.services has evecyno.industry');
  assert.equal(svc.version, '1.0.0');
  assert.deepEqual(Object.keys(svc.methods).sort(), ['packGet', 'toolsCall']);
  assert.equal(m.engines['eve-cyno-api'], '^1.33');
});

test('every object node of every method schema has additionalProperties:false', () => {
  const bad: string[] = [];
  for (const [name, meth] of Object.entries(svc.methods as Record<string, { params: Schema; result: Schema }>)) {
    for (const side of ['params', 'result'] as const) {
      // Two nodes stay open by design: a tool's inputSchema in the pack (a JSON Schema of its own) and toolsCall's args (each tool
      // checks its own args and answers bad_params).
      walk(meth[side], `${name}.${side}`, (n, p) => {
        if (n.type === 'object' && n.additionalProperties !== false && !p.endsWith('/args') && !p.endsWith('/$defs/Tool/properties/inputSchema')) bad.push(p);
      });
    }
  }
  assert.deepEqual(bad, []);
});

test('toolsCall result: class is const library at every node that names it, and nothing else', () => {
  const classes: unknown[] = [];
  walk(svc.methods.toolsCall.result, 'result', (n, p) => { if (p.endsWith('/properties/class')) classes.push(n); });
  assert.ok(classes.length >= 2);
  for (const c of classes) assert.deepEqual(c, { const: 'library' });
  assert.ok(!JSON.stringify(svc.methods.toolsCall.result).includes('"character"'));
  assert.ok(!JSON.stringify(svc.methods.toolsCall.result).includes('"public"'));
});

test('toolsCall result is an anyOf of the four tool data shapes plus one error shape', () => {
  const r = svc.methods.toolsCall.result;
  assert.equal(r.anyOf.length, 2);
  const ok = r.anyOf[0].properties, err = r.anyOf[1].properties;
  assert.deepEqual(ok.status, { const: 'ok' });
  assert.equal(ok.data.anyOf.length, 4);
  assert.deepEqual(err.status.enum, ['not_found', 'stale', 'assist_off', 'busy', 'limit', 'no_project', 'no_engine']);
  assert.ok(!('data' in err));
});

test('node count stays inside the host cap of 128 for each method schema', () => {
  for (const [name, meth] of Object.entries(svc.methods as Record<string, { params: Schema; result: Schema }>)) {
    for (const side of ['params', 'result'] as const) assert.ok(walk(meth[side], '', () => {}) <= 128, `${name}.${side}`);
  }
});

test('privacy (plan 11.1): no holdings, character, skill, slot, job-row or blueprint-ownership fields in the result schema', () => {
  const names = new Set<string>();
  walk(svc.methods.toolsCall.result, 'result', (n) => { for (const k of Object.keys((n.properties ?? {}) as object)) names.add(k); });
  const banned = /^(stock|wip|surplus|produced|buyList|haulList|stockTaken|characterId|characterIds|character|member|skill|skills|skillsE4|slot|slots|slotLoad|slotPeak|job|jobRows|jobList|meSource|teSource|facilityName|systemName|systemId|location)$/;
  const hits = [...names].filter((k) => banned.test(k));
  assert.deepEqual(hits, []);
  // the `jobs` count is the plan total (totals.jobs), never a row list
  const totals = svc.methods.toolsCall.result.anyOf[0].properties.data.anyOf[0].properties.totals.properties;
  assert.deepEqual(totals.jobs, { type: 'integer', minimum: 0 });
  assert.ok(!JSON.stringify(svc.methods.toolsCall.result).includes('"stock"'), 'no stock choice value: a stock decision goes out as supply');
  const choice = svc.methods.toolsCall.result.anyOf[0].properties.data.anyOf[0].properties.steps.items.properties.choice;
  assert.deepEqual(choice.enum, ['build', 'supply']);
});

test('explain_job carries nothing a location can be read from: no fee term, no index, no security, no system', () => {
  const ex = svc.methods.toolsCall.result.anyOf[0].properties.data.anyOf[1].properties;
  assert.deepEqual(Object.keys(ex.perRun.properties).sort(), ['materialFactorE4', 'rigsE4', 'structureE4', 'timeFactorE4']);
  assert.deepEqual(Object.keys(ex.facility.properties), ['kind']);
  const names = new Set<string>();
  walk(svc.methods.toolsCall.result, 'result', (n) => { for (const k of Object.keys((n.properties ?? {}) as object)) names.add(k); });
  assert.deepEqual([...names].filter((k) => /^(feeIsk|eiv|index|costIndex|security|securityE4|tax|scc|alpha|system|region|place|placeId|structureId|stationId)$/.test(k)), []);
});

test('explain_job carries plan input me/te and no blueprint-source marker', () => {
  const ex = svc.methods.toolsCall.result.anyOf[0].properties.data.anyOf[1].properties;
  assert.deepEqual(Object.keys(ex.planInput.properties).sort(), ['me', 'te']);
  assert.ok(!JSON.stringify(ex).includes('Source'));
  assert.ok(!JSON.stringify(ex).includes('owned') && !JSON.stringify(ex).includes('assumed'));
});

test('summary stages: the stage item is an enum of exactly the plugin STAGES (capital-components is 18 characters)', async () => {
  const { STAGES } = await import('../src/store/stages.js');
  const st = svc.methods.toolsCall.result.anyOf[0].properties.data.anyOf[0].properties.stages.items.properties.stage;
  assert.deepEqual(st, { enum: [...STAGES] });
});
