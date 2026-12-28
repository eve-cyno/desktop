import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeServices, SERVICE_MAX_BYTES, type ServiceCtx } from './fakes/services.js';

// The services fake validates like the host's broker (host/src/services.ts) against the manifest of plugin.json.
const fail = async (p: Promise<unknown>): Promise<{ code: string; message: string }> =>
  p.then(() => assert.fail('expected a rejection'), (e: { code: string; message: string }) => ({ code: e.code, message: e.message }));
const status = { ready: true, characters: 1, complete: true, asOf: null };
const ids = (n: number, from = 1): number[] => Array.from({ length: n }, (_, i) => from + i);
const setup = (reply: unknown = status) => {
  const s = new FakeServices();
  const seen: { params: unknown; consumer: string; ctx: ServiceCtx }[] = [];
  for (const m of ['status', 'owned', 'worth']) s.handle('assets.owned', m, (params, consumer, ctx) => { seen.push({ params, consumer, ctx }); return reply; });
  return { s, seen };
};

test('the manifest declares assets.owned with status, owned and worth', () => {
  const s = new FakeServices();
  assert.equal(s.iface, 'assets.owned');
  assert.deepEqual(Object.keys(s.methods).sort(), ['owned', 'status', 'worth']);
});
test('handle refuses an interface or method the manifest does not contribute', () => {
  const s = new FakeServices();
  assert.throws(() => s.handle('assets.owned', 'nope', () => ({})));
  assert.throws(() => s.handle('other.iface', 'status', () => ({})));
});
test('a valid call reaches the handler with a JSON copy of the params, the consumer and a copy of the ctx; the result is a JSON copy', async () => {
  const { s, seen } = setup();
  const ctx = { characterIds: [9001, 9002], builtIn: true };
  const params = { characterIds: [9001], extra: undefined };
  const r = await s.call({ consumer: 'dev.evecyno.fitmanager', ctx, method: 'status', params });
  assert.deepEqual(r, status);
  assert.deepEqual(seen[0]!.params, { characterIds: [9001] });
  assert.equal(seen[0]!.consumer, 'dev.evecyno.fitmanager');
  assert.deepEqual(seen[0]!.ctx, ctx);
  assert.notEqual(seen[0]!.ctx, ctx);
  assert.notEqual(seen[0]!.ctx.characterIds, ctx.characterIds);
  assert.deepEqual(s.log, [{ consumer: 'dev.evecyno.fitmanager', ctx, iface: 'assets.owned', method: 'status', outcome: 'ok' }]);
});
test('params default to {}; the default ctx is empty and not built in; ctx null reaches the handler as undefined', async () => {
  const { s, seen } = setup();
  await s.call({ method: 'status' });
  assert.deepEqual(seen[0]!.params, {});
  assert.deepEqual(seen[0]!.ctx, { characterIds: [], builtIn: false });
  await s.call({ method: 'status', ctx: null });
  assert.equal(seen[1]!.ctx, undefined);
});
test('params break the schema: bad_params for an extra property, a duplicate id, 101 ids, a missing required key, a wrong enum, a wrong type', async () => {
  const { s, seen } = setup();
  const bad = async (method: string, params: unknown) => (await fail(s.call({ method, params }))).code;
  assert.equal(await bad('status', { extra: 1 }), 'bad_params');
  assert.equal(await bad('status', { characterIds: [1, 1] }), 'bad_params');
  assert.equal(await bad('status', { characterIds: ids(101) }), 'bad_params');
  assert.equal(await bad('status', { characterIds: [] }), 'bad_params');
  assert.equal(await bad('status', { characterIds: [0] }), 'bad_params');
  assert.equal(await bad('owned', {}), 'bad_params');
  assert.equal(await bad('owned', { typeIds: ids(1001) }), 'bad_params');
  assert.equal(await bad('owned', { typeIds: [34], by: 'place' }), 'bad_params');
  assert.equal(await bad('worth', 'text'), 'bad_params');
  assert.equal(seen.length, 0, 'the handler never ran');
  assert.ok(s.log.every((r) => r.refusal === 'params_invalid'));
  const good = new FakeServices();
  const owned = { asOf: 5, characters: 1, complete: true, items: [{ typeId: 34, quantity: 3 }] };
  good.handle('assets.owned', 'owned', () => owned);
  assert.deepEqual(await good.call({ method: 'owned', params: { typeIds: ids(1000), by: 'total' } }), owned);
});
test('a bad_params message names the place (the host\'s words, as they are)', async () => {
  const { s } = setup();
  const e = await fail(s.call({ method: 'status', params: { characterIds: [1, 1] } }));
  assert.match(e.message, /^\/characterIds: /);
  const extra = await fail(s.call({ method: 'status', params: { k: 1 } }));
  assert.match(extra.message, /k: unknown key$/);
});
test('params over 256 KiB are too_large before the schema', async () => {
  const { s } = setup();
  const e = await fail(s.call({ method: 'status', params: { characterIds: [1], pad: 'x'.repeat(SERVICE_MAX_BYTES) } }));
  assert.equal(e.code, 'too_large');
  assert.equal(s.log[0]!.refusal, 'params_too_large');
  const cyc: Record<string, unknown> = {}; cyc.self = cyc;
  assert.equal((await fail(s.call({ method: 'status', params: cyc }))).code, 'bad_params');
});
test('an unknown method and a method with no handler are not_found', async () => {
  const s = new FakeServices();
  assert.equal((await fail(s.call({ method: 'nope' }))).code, 'not_found');
  assert.equal((await fail(s.call({ method: 'status' }))).code, 'not_found');
});
test('another interface is not_permitted (no consent, no provider)', async () => {
  const { s } = setup();
  assert.equal((await fail(s.call({ iface: 'intel.hostiles', method: 'status' }))).code, 'not_permitted');
});
test('a thrown { code, message } passes only as bad_params, not_found, unavailable or internal; anything else becomes internal', async () => {
  const throwing = (e: unknown) => { const s = new FakeServices(); s.handle('assets.owned', 'status', () => { throw e; }); return s; };
  for (const code of ['bad_params', 'not_found', 'unavailable', 'internal']) {
    const e = await fail(throwing({ code, message: `m-${code}` }).call({ method: 'status' }));
    assert.deepEqual(e, { code, message: `m-${code}` });
  }
  for (const code of ['not_permitted', 'too_large', 'timeout', 'rate_limited', 'service_conflict', 'weird', 7]) {
    assert.equal((await fail(throwing({ code, message: 'm' }).call({ method: 'status' }))).code, 'internal', String(code));
  }
  assert.deepEqual(await fail(throwing(new Error('boom')).call({ method: 'status' })), { code: 'internal', message: 'boom' });
  assert.deepEqual(await fail(throwing({ code: 'internal' }).call({ method: 'status' })), { code: 'internal', message: 'internal error' });
  assert.deepEqual(await fail(throwing(null).call({ method: 'status' })), { code: 'internal', message: 'internal error' });
});
test('a rejected handler promise is treated like a throw; the message is cut at 200 characters', async () => {
  const s = new FakeServices();
  s.handle('assets.owned', 'status', () => Promise.reject({ code: 'unavailable', message: 'u'.repeat(300) }));
  const e = await fail(s.call({ method: 'status' }));
  assert.equal(e.code, 'unavailable');
  assert.equal(e.message.length, 200);
  assert.equal(s.log[0]!.outcome, 'unavailable');
});
test('a result that breaks its schema is internal "service returned an invalid result", and the log says so', async () => {
  for (const bad of [{ ...status, extra: 1 }, { ready: true }, 'text', { ...status, characters: -1 }, null]) {
    const { s } = setup(bad);
    const e = await fail(s.call({ method: 'status' }));
    assert.deepEqual(e, { code: 'internal', message: 'service returned an invalid result' }, JSON.stringify(bad));
    assert.equal(s.log[0]!.refusal, 'result_invalid');
  }
});
test('a handler that returns nothing breaks the result schema', async () => {
  const s = new FakeServices();
  s.handle('assets.owned', 'status', () => undefined);
  assert.equal((await fail(s.call({ method: 'status' }))).code, 'internal');
  assert.equal(s.log[0]!.refusal, 'result_invalid');
});
test('a result over 256 KiB is internal, with the result_too_large refusal in the log; just under passes with none', async () => {
  const mk = (n: number) => ({ asOf: null, characters: 1, complete: true, items: Array.from({ length: n }, (_, i) => ({ typeId: i + 1, quantity: 1 })) });
  const over = new FakeServices();
  over.handle('assets.owned', 'owned', () => mk(12_000));
  assert.ok(JSON.stringify(mk(12_000)).length > SERVICE_MAX_BYTES);
  const e = await fail(over.call({ method: 'owned', params: { typeIds: [1] } }));
  assert.equal(e.code, 'internal');
  assert.equal(over.log[0]!.refusal, 'result_too_large');
  const under = new FakeServices();
  under.handle('assets.owned', 'owned', () => mk(1000));
  await under.call({ method: 'owned', params: { typeIds: [1] } });
  assert.equal(under.log.filter((r) => r.refusal).length, 0);
});
