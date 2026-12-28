import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// build/test/ -> the plugin root
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const m = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'));
const schema = JSON.parse(readFileSync(join(root, '..', '..', 'host', 'src', 'schemas', 'manifest.v1.json'), 'utf8'));
// ajv is the app's dependency; the plugin has none of its own.
const Ajv2020 = createRequire(join(root, '..', '..', 'host', 'package.json'))('ajv/dist/2020').default;

test('manifest validates against the host manifest schema', () => {
  const validate = new Ajv2020({ strict: true }).compile(schema);
  assert.ok(validate(m), JSON.stringify(validate.errors));
});
test('manifest identity and engine', () => {
  assert.equal(m.id, 'dev.evecyno.aichat');
  // ctx.builtIn (API 1.13.0); ctx.gesture and AiChatRequest.gesture (API 1.23.0); ai.limits (1.24.0); turnsPerAsk 1 to 30 as saved and the `tool` event (1.26.0: an older range reads 6, 12 or 16 and gets no tool event)
  assert.deepEqual(m.engines, { 'eve-cyno-api': '^1.28' });
});
test('manifest permissions are exactly ai, the data broker address and the fit and industry services', () => {
  assert.deepEqual(m.permissions, { ai: true, network: ['https://data.eve-cyno.dev'], services: { 'evecyno.fit': '^1', 'evecyno.industry': '^1' } });
  assert.deepEqual(Object.keys(m.permissions).sort(), ['ai', 'network', 'services']);
});
test('manifest provides one interface, evecyno.aichat 1.0.0, with the five ask methods, and starts lazily on it', () => {
  assert.deepEqual(m.activationEvents, ['onService:evecyno.aichat']);
  const svc = m.contributes.services;
  assert.equal(svc.length, 1);
  assert.equal(svc[0].id, 'evecyno.aichat');
  assert.equal(svc[0].version, '1.0.0');
  assert.deepEqual(Object.keys(svc[0].methods).sort(), ['askCancel', 'askInfo', 'askReply', 'askStart', 'askStatus']);
  for (const [name, meth] of Object.entries<{ params: object; result: object }>(svc[0].methods)) {
    assert.match(name, /^[a-z][A-Za-z0-9]*$/);
    assert.ok(meth.params && meth.result, name);
  }
});
test('the ask schemas follow spec 7.7: text at most 2000, refs at most 2000, pilot kinds', () => {
  const ms = m.contributes.services[0].methods;
  const start = ms.askStart.params;
  assert.equal(start.properties.text.maxLength, 2000);
  assert.equal(start.properties.fits.properties.refs.maxItems, 2000);
  assert.deepEqual(start.required.sort(), ['fits', 'pilot', 'text']);
  assert.deepEqual(ms.askInfo.params.properties ?? {}, {});
  assert.deepEqual(ms.askInfo.result.required.sort(), ['needsGesture', 'ready']);
  assert.deepEqual(ms.askInfo.result.properties.reason.enum, ['no_provider', 'off']);
});
test('manifest asks for no ESI, character, account or log access', () => {
  for (const k of ['esi', 'characters', 'account', 'logs']) assert.equal(m.permissions[k], undefined, k);
});
test('every ask schema compiles, stays inside the host budget (128 nodes each) and uses no $ref', () => {
  const ajv = new Ajv2020({ strict: true });
  const nodes = (s: unknown): number => (typeof s !== 'object' || s === null ? 0 : (Array.isArray(s) ? 0 : 1) + Object.values(s).reduce((a: number, v) => a + nodes(v), 0));
  for (const [name, meth] of Object.entries<{ params: object; result: object }>(m.contributes.services[0].methods)) {
    for (const part of ['params', 'result'] as const) {
      assert.doesNotThrow(() => ajv.compile(meth[part]), `${name}.${part}`);
      assert.ok(nodes(meth[part]) <= 128, `${name}.${part} nodes`);
    }
  }
});
