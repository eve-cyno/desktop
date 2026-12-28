import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IndustryTools, servicesIndustryPort } from '../src/app/industrytools.js';
import { RETRY_MS } from '../src/app/fittools.js';
import { FakeIndustry, FakeServices, fitPack, industryPack } from './fakes.js';

const reserved = new Set(['market_price']);
const mk = (i: FakeIndustry | null, now = () => 1_000) => new IndustryTools(i, now);

test('no port: no tools, no notice', async () => {
  assert.equal(mk(null).present, false);
  assert.deepEqual(await mk(null).load(reserved), { tools: [], domainNote: '', notice: false });
});

test('not listed and never loaded: no tools, no notice, no pack fetched (an Industry that is not installed, or whose grant has no provider)', async () => {
  const i = new FakeIndustry();
  i.listed = false;
  assert.deepEqual(await mk(i).load(reserved), { tools: [], domainNote: '', notice: false });
  assert.equal(i.packCalls, 0);
});

test('the pack is fetched lazily at the first load and cached', async () => {
  const i = new FakeIndustry();
  const t = mk(i);
  assert.equal(i.packCalls, 0);
  const a = await t.load(reserved);
  assert.deepEqual(a.tools.map((x) => x.name), ['industry_plan_summary', 'industry_explain_job']);
  assert.equal(a.domainNote, 'Industry plans manufacturing.');
  await t.load(reserved);
  assert.equal(i.packCalls, 1);
});

test('a Fit pack from the Industry service is refused with a notice, and asked again only after the retry delay', async () => {
  const i = new FakeIndustry();
  i.pack = fitPack();
  let now = 1_000;
  const t = mk(i, () => now);
  assert.deepEqual(await t.load(reserved), { tools: [], domainNote: '', notice: true });
  now += RETRY_MS - 1;
  await t.load(reserved);
  assert.equal(i.packCalls, 1);
  i.pack = industryPack();
  now += 1;
  assert.equal((await t.load(reserved)).tools.length, 2);
  assert.equal(i.packCalls, 2);
});

test('a service that was there and is gone gives the notice; a throwing pack call gives the notice', async () => {
  const i = new FakeIndustry();
  const t = mk(i);
  await t.load(reserved);
  i.listed = false;
  assert.deepEqual(await t.load(reserved), { tools: [], domainNote: '', notice: true });
  const j = new FakeIndustry();
  j.pack = new Error('boom');
  assert.equal((await mk(j).load(reserved)).notice, true);
});

test('the real port: listed means capabilities().services has evecyno.industry; calls go to evecyno.industry by method', async () => {
  const s = new FakeServices();
  const host = { capabilities: async () => ({ api: '1.33.0', features: {}, services: { 'evecyno.industry': '1.0.0' } }) } as never;
  const port = servicesIndustryPort(host, s as never)!;
  assert.equal(await port.available(), true);
  await port.packGet();
  await port.toolsCall('industry_plan_summary', { projectRef: 'p_0123456789abcdef' });
  assert.deepEqual(s.calls, [
    { interface: 'evecyno.industry', method: 'packGet', params: {} },
    { interface: 'evecyno.industry', method: 'toolsCall', params: { tool: 'industry_plan_summary', args: { projectRef: 'p_0123456789abcdef' } } },
  ]);
  assert.equal(servicesIndustryPort(undefined, s as never), null);
  assert.equal(servicesIndustryPort(host, undefined), null);
  const none = servicesIndustryPort({ capabilities: async () => ({ api: '1', features: {}, services: {} }) } as never, s as never)!;
  assert.equal(await none.available(), false);
});

test('call without a port rejects as unavailable', async () => {
  await assert.rejects(mk(null).call('industry_plan_summary', {}), { code: 'unavailable' });
});
