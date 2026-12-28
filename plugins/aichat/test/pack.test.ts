import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PACK_LIMITS, validatePack } from '../src/logic/pack.js';
import { fitPack } from './fakes.js';

const none = new Set<string>();
const tool = (name: string, extra: Record<string, unknown> = {}) => ({ name, description: 'd', privacy: 'library', inputSchema: { type: 'object' }, ...extra });
const withTools = (...tools: unknown[]) => fitPack({ tools });

test('limits are the specified ones', () => {
  assert.deepEqual(PACK_LIMITS, { bytes: 16 * 1024, description: 400, note: 1500, tools: 64 });
});

test('a valid pack gives its tools as AI tools and its domain note', () => {
  const r = validatePack(fitPack(), none);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual(r.pack.tools.map((t) => t.name), ['fit_list', 'character_skill_gaps']);
  assert.deepEqual(Object.keys(r.pack.tools[0]).sort(), ['description', 'inputSchema', 'name']);
  assert.equal(r.pack.domainNote, 'These tools compute fits with the game engine.');
});

test('only version 1 is accepted: an unknown major is refused', () => {
  for (const v of [2, 0, '1', null, undefined]) assert.equal(validatePack(fitPack({ packVersion: v }), none).ok, false, String(v));
});

test('not an object, or a wrong shape, is refused', () => {
  for (const raw of [null, 'x', 3, [], {}, fitPack({ tools: 'x' }), fitPack({ domainNote: 5 }), fitPack({ interface: 'evecyno.other' }), fitPack({ provider: 'dev.other' })]) {
    assert.equal(validatePack(raw, none).ok, false, JSON.stringify(raw)?.slice(0, 40));
  }
});

test('a pack over 16 KiB serialised is refused; one at the limit is not', () => {
  const big = (n: number) => fitPack({ domainNote: 'x'.repeat(10), padding: 'y'.repeat(n) });
  const base = JSON.stringify(big(0)).length;
  assert.equal(validatePack(big(PACK_LIMITS.bytes - base), none).ok, true);
  assert.equal(validatePack(big(PACK_LIMITS.bytes - base + 1), none).ok, false);
});

test('the byte size counts UTF-8 bytes, not characters', () => {
  const base = JSON.stringify(fitPack({ padding: '' })).length;
  const n = Math.floor((PACK_LIMITS.bytes - base) / 3) + 1; // n three-byte characters push it over
  assert.equal(validatePack(fitPack({ padding: '€'.repeat(n) }), none).ok, false);
});

test('a domain note over 1,500 characters is refused', () => {
  assert.equal(validatePack(fitPack({ domainNote: 'x'.repeat(1500) }), none).ok, true);
  assert.equal(validatePack(fitPack({ domainNote: 'x'.repeat(1501) }), none).ok, false);
});

test('a tool with a bad name, description, class or schema is dropped, the others stay', () => {
  const r = validatePack(withTools(
    tool('ok_one'), tool('Bad'), tool('1x'), tool('has-dash'), tool(''), tool('a'.repeat(65)), tool('a'.repeat(64)),
    tool('long_desc', { description: 'x'.repeat(401) }), tool('edge_desc', { description: 'x'.repeat(400) }), tool('no_desc', { description: undefined }),
    tool('bad_class', { privacy: 'secret' }), tool('no_class', { privacy: undefined }), tool('bad_schema', { inputSchema: 'x' }), tool('arr_schema', { inputSchema: [] }), tool('str_schema', { inputSchema: { type: 'string' } }), tool('no_type', { inputSchema: {} }), tool('invalid_tool'),
    tool('public_one', { privacy: 'public' }), tool('char_one', { privacy: 'character' }), 5, null,
  ), none);
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.pack.tools.map((t) => t.name), ['ok_one', 'a'.repeat(64), 'edge_desc', 'public_one', 'char_one']);
});

test('a name equal to a data tool (or a hub tool) drops the fit tool; a repeated name keeps the first', () => {
  const r = validatePack(withTools(tool('market_price'), tool('fit_list'), tool('propose_fit'), tool('fit_list', { description: 'second' })), new Set(['market_price', 'propose_fit']));
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.pack.tools.map((t) => [t.name, t.description]), [['fit_list', 'd']]);
});

test('more than 64 tools: the first 64 stay', () => {
  const r = validatePack(withTools(...Array.from({ length: 70 }, (_, i) => tool(`t_${i}`))), none);
  assert.ok(r.ok);
  if (r.ok) assert.equal(r.pack.tools.length, 64);
});

test('a pack with no usable tool is refused', () => {
  assert.equal(validatePack(withTools(), none).ok, false);
  assert.equal(validatePack(withTools(tool('market_price')), new Set(['market_price'])).ok, false);
});

test('a schema deeper than the host takes is dropped (a chat request with it would be refused)', () => {
  let deep: Record<string, unknown> = { type: 'string' };
  for (let i = 0; i < 70; i++) deep = { type: 'object', properties: { a: deep } };
  const r = validatePack(withTools(tool('deep', { inputSchema: deep }), tool('flat')), none);
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.pack.tools.map((t) => t.name), ['flat']);
});

// ---- a second pack ----
import { INDUSTRY_EXPECT } from '../src/logic/pack.js';
import { industryPack } from './fakes.js';

test('IND-M9: an Industry pack validates against the Industry expectation and not against Fit\'s (and the reverse)', () => {
  const r = validatePack(industryPack(), none, INDUSTRY_EXPECT);
  assert.equal(r.ok, true);
  if (r.ok) assert.deepEqual(r.pack.tools.map((t) => t.name), ['industry_plan_summary', 'industry_explain_job']);
  assert.equal(validatePack(industryPack(), none).ok, false, 'Fit expectation refuses an Industry pack');
  assert.equal(validatePack(fitPack(), none, INDUSTRY_EXPECT).ok, false, 'Industry expectation refuses a Fit pack');
  assert.equal(validatePack(industryPack({ provider: 'dev.other' }), none, INDUSTRY_EXPECT).ok, false);
});

test('IND-M9: an Industry tool without the industry_ prefix, or with a reserved name, is dropped alone', () => {
  const t = (name: string) => ({ name, description: 'd', privacy: 'library', inputSchema: { type: 'object' } });
  const r = validatePack(industryPack({ tools: [t('fit_list'), t('industry_a'), t('industry_market'), t('industry_a')] }), new Set(['industry_market']), INDUSTRY_EXPECT);
  assert.equal(r.ok, true);
  if (r.ok) assert.deepEqual(r.pack.tools.map((x) => x.name), ['industry_a']);
  assert.equal(validatePack(industryPack({ tools: [t('fit_list')] }), none, INDUSTRY_EXPECT).ok, false, 'no usable tool: refused whole');
});
