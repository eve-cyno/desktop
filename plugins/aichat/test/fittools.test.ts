import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FitTools, servicesFitPort } from '../src/app/fittools.js';
import { FakeFit, FakeServices, fitPack } from './fakes.js';

const reserved = new Set(['market_price', 'system_info']);
const mk = (fit: FakeFit | null, now = () => 1_000) => new FitTools(fit, now);

test('no port: no fit tools, no notice (Fit manager is not part of this session)', async () => {
  assert.deepEqual(await mk(null).load(reserved), { tools: [], domainNote: '', notice: false });
});

test('not listed by the host and never loaded: no tools and no notice, and no pack is fetched', async () => {
  const f = new FakeFit();
  f.listed = false;
  assert.deepEqual(await mk(f).load(reserved), { tools: [], domainNote: '', notice: false });
  assert.equal(f.packCalls, 0);
});

test('the pack is fetched lazily at the first load and cached afterwards', async () => {
  const f = new FakeFit();
  const t = mk(f);
  assert.equal(f.packCalls, 0, 'constructing and holding the port calls nothing');
  const a = await t.load(reserved);
  assert.deepEqual(a.tools.map((x) => x.name), ['fit_list', 'character_skill_gaps']);
  assert.equal(a.notice, false);
  await t.load(reserved);
  await t.load(reserved);
  assert.equal(f.packCalls, 1);
});

test('two loads at once make one pack call', async () => {
  const f = new FakeFit();
  const t = mk(f);
  await Promise.all([t.load(reserved), t.load(reserved)]);
  assert.equal(f.packCalls, 1);
});

test('the data tool names are dropped from the pack on every load', async () => {
  const f = new FakeFit();
  f.pack = fitPack({ tools: [{ name: 'market_price', description: 'd', privacy: 'public', inputSchema: { type: 'object' } }, { name: 'fit_list', description: 'd', privacy: 'library', inputSchema: { type: 'object' } }] });
  const t = mk(f);
  assert.deepEqual((await t.load(reserved)).tools.map((x) => x.name), ['fit_list']);
  assert.deepEqual((await t.load(new Set())).tools.map((x) => x.name), ['market_price', 'fit_list'], 'the cache keeps the whole pack, the filter is per load');
});

test('a bad pack is ignored with the notice; the next load within a minute does not ask again, one after a minute does', async () => {
  const f = new FakeFit();
  f.pack = fitPack({ packVersion: 2 });
  let now = 1_000;
  const t = mk(f, () => now);
  assert.deepEqual(await t.load(reserved), { tools: [], domainNote: '', notice: true });
  now += 59_000;
  assert.equal((await t.load(reserved)).notice, true);
  assert.equal(f.packCalls, 1);
  f.pack = fitPack();
  now += 2_000;
  const r = await t.load(reserved);
  assert.equal(f.packCalls, 2);
  assert.equal(r.notice, false);
  assert.equal(r.tools.length, 2);
});

test('a pack call that throws (unavailable, not_found, timeout) is the same notice', async () => {
  for (const code of ['unavailable', 'not_found', 'timeout', 'internal']) {
    const f = new FakeFit();
    f.pack = Object.assign(new Error('x'), { code });
    assert.deepEqual(await mk(f).load(reserved), { tools: [], domainNote: '', notice: true }, code);
  }
});

test('Fit manager listed before and gone now: the notice shows, the tools are not offered; back again: offered again from the cache', async () => {
  const f = new FakeFit();
  const t = mk(f);
  await t.load(reserved);
  f.listed = false;
  assert.deepEqual(await t.load(reserved), { tools: [], domainNote: '', notice: true });
  f.listed = true;
  const r = await t.load(reserved);
  assert.equal(r.tools.length, 2);
  assert.equal(f.packCalls, 1);
});

test('the capability check throwing counts as not listed', async () => {
  const f = new FakeFit();
  f.available = () => Promise.reject(new Error('x'));
  assert.deepEqual(await mk(f).load(reserved), { tools: [], domainNote: '', notice: false });
});

test('the real port: listed means capabilities().services has evecyno.fit; calls go to evecyno.fit by method', async () => {
  const svc = new FakeServices();
  svc.call = async (p) => { svc.calls.push(p); return { echo: p.method }; };
  const host = { capabilities: async () => ({ api: '1.22.0', features: {}, services: { 'evecyno.fit': '1.0.0' } }) } as never;
  const port = servicesFitPort(host, svc as never)!;
  assert.equal(await port.available(), true);
  assert.deepEqual(await port.packGet(), { echo: 'packGet' });
  assert.deepEqual(await port.toolsCall('fit_list', { limit: 3 }), { echo: 'toolsCall' });
  assert.deepEqual(svc.calls, [
    { interface: 'evecyno.fit', method: 'packGet', params: {} },
    { interface: 'evecyno.fit', method: 'toolsCall', params: { tool: 'fit_list', args: { limit: 3 } } },
  ]);
  const none = servicesFitPort({ capabilities: async () => ({ api: '1.22.0', features: {}, services: {} }) } as never, svc as never)!;
  assert.equal(await none.available(), false);
  assert.equal(servicesFitPort(host, undefined), null);
  assert.equal(servicesFitPort(undefined, svc as never), null);
});

test('building the port or the tools never calls the service (R6: AI Chat start calls nothing on evecyno.fit)', async () => {
  const svc = new FakeServices();
  const host = { capabilities: async () => ({ api: '1.22.0', features: {}, services: { 'evecyno.fit': '1.0.0' } }) } as never;
  const t = new FitTools(servicesFitPort(host, svc as never), () => 0);
  assert.ok(t);
  assert.deepEqual(svc.calls, []);
});

// ---- overview prefetch -----------------------------------------------------------------------------------------------------------------------------------------
test('F1: prefetchContext asks contextGet({ task: overview }) once a minute, keeps the text, and never throws', async () => {
  const f = new FakeFit();
  let now = 1_000;
  const t = mk(f, () => now);
  assert.equal(t.contextText(), null);
  await t.prefetchContext();
  assert.deepEqual(f.contextCalls, [{ task: 'overview' }]);
  assert.equal(t.contextText(), 'Library overview: 3 fits.');
  now += 59_000;
  await t.prefetchContext();
  assert.equal(f.contextCalls.length, 1);
  now += 2_000;
  f.context = new Error('x');
  await t.prefetchContext();
  assert.equal(f.contextCalls.length, 2);
  assert.equal(t.contextText(), 'Library overview: 3 fits.', 'a failed refresh keeps the last good text');
});

test('F1: the text is cut at 16,000 characters; a non-ok or non-string answer is ignored; an unlisted Fit manager is not asked', async () => {
  const f = new FakeFit();
  f.context = { status: 'ok', text: 'x'.repeat(20_000), data: {} };
  const t = mk(f);
  await t.prefetchContext();
  assert.equal(t.contextText()!.length, 16_000);
  for (const bad of [{ status: 'not_found', text: 'leak', data: {} }, { status: 'ok', text: 5 }, { status: 'ok' }, 'junk', null]) {
    const h = new FakeFit();
    h.context = bad;
    const v = mk(h);
    await v.prefetchContext();
    assert.equal(h.contextCalls.length, 1);
    assert.equal(v.contextText(), null, JSON.stringify(bad));
  }
  const g = new FakeFit();
  g.listed = false;
  const u = mk(g);
  await u.prefetchContext();
  assert.equal(g.contextCalls.length, 0);
  assert.equal(u.contextText(), null);
});

test('F1: servicesFitPort sends contextGet through the service call', async () => {
  const s = new FakeServices();
  const port = servicesFitPort({ capabilities: async () => ({ services: {} }) } as never, s as never)!;
  await port.contextGet({ task: 'overview' });
  assert.deepEqual(s.calls, [{ interface: 'evecyno.fit', method: 'contextGet', params: { task: 'overview' } }]);
});
