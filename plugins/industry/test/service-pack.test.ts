// The tool pack of evecyno.industry: its limits, the tool names, library class, and that packGet's answer passes the host's validator.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PACK, getPack, TOOL_NAMES, REASON_MAX } from '../src/service/pack.js';
import { pluginAjv, serviceSchemas } from './fakes/service.js';

test('pack limits: at most 16 KiB, a description 400 characters, the domain note 1,500, a template 300', () => {
  assert.ok(new TextEncoder().encode(JSON.stringify(PACK)).length <= 16 * 1024);
  for (const t of PACK.tools) assert.ok(t.description.length <= 400, t.name);
  assert.ok(PACK.domainNote.length <= 1500, `${PACK.domainNote.length}`);
  for (const t of PACK.templates) assert.ok(t.text.length <= 300, t.id);
});

test('the pack names the four industry_* tools, every one library class with a closed input schema', () => {
  assert.deepEqual(PACK.tools.map((t) => t.name), [...TOOL_NAMES]);
  assert.deepEqual([...TOOL_NAMES], ['industry_plan_summary', 'industry_explain_job', 'industry_propose', 'industry_run_assist']);
  for (const t of PACK.tools) {
    assert.equal(t.privacy, 'library');
    assert.equal(t.inputSchema.additionalProperties, false, t.name);
  }
  const propose = PACK.tools.find((t) => t.name === 'industry_propose')!.inputSchema.properties as Record<string, Record<string, unknown>>;
  assert.equal(propose.reason!.maxLength, REASON_MAX);
  assert.equal(REASON_MAX, 200);
  assert.deepEqual(propose.choice!.enum, ['build', 'buy']);
  assert.equal(PACK.interface, 'evecyno.industry');
  assert.equal(PACK.provider, 'dev.evecyno.industry');
});

test('templates fill only declared slots and name only pack tools', () => {
  for (const t of PACK.templates) {
    const used = [...t.text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(used)].sort(), [...t.slots].sort(), t.id);
    for (const n of t.text.match(/industry_\w+/g) ?? []) assert.ok((TOOL_NAMES as readonly string[]).includes(n), n);
  }
});

test('the domain note claims only what the wire does: gross totals, build or supply, ME/TE as plan input, nothing held or owned', () => {
  const n = PACK.domainNote;
  for (const s of ['as if nothing were in stock', 'without the system cost index', 'build or supply', 'plan input', 'library class']) assert.ok(n.includes(s), s);
  assert.ok(!/meSource|teSource|owned levels/i.test(n));
});

test('packGet answers the pack, and the host validator accepts it', () => {
  assert.equal(getPack(), PACK);
  const v = pluginAjv().compile(serviceSchemas().packGet.result);
  const pack = JSON.parse(JSON.stringify(getPack())) as Record<string, unknown> & { tools: Record<string, unknown>[]; templates: Record<string, unknown>[] };
  assert.ok(v(pack), JSON.stringify(v.errors));
  // Closed: an extra key on the pack, a tool or a template is refused; a tool's own inputSchema stays free.
  assert.ok(!v({ ...pack, extra: 1 }), 'an extra pack key');
  assert.ok(!v({ ...pack, tools: [{ ...pack.tools[0], extra: 1 }] }), 'an extra tool key');
  assert.ok(!v({ ...pack, templates: [{ ...pack.templates[0], extra: 1 }] }), 'an extra template key');
  assert.ok(v({ ...pack, tools: [{ ...pack.tools[0], inputSchema: { type: 'object', anything: true } }] }), 'inputSchema stays free');
});
