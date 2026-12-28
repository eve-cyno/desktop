// node --test tools/industry-eye/server.test.mjs: the fake ESI and Data API shim of the Industry UI walk.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

let upstream, shim, base;

before(async () => {
  upstream = createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ upstream: req.url })); });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  shim = spawn(process.execPath, [fileURLToPath(new URL('./server.mjs', import.meta.url)), `--upstream=${upstream.address().port}`], { stdio: ['ignore', 'pipe', 'inherit'] });
  const [line] = await once(shim.stdout, 'data');
  const port = /^INDUSTRY_EYE_READY (\d+)/.exec(String(line))[1];
  base = `http://127.0.0.1:${port}`;
});
after(() => { shim.kill('SIGTERM'); upstream.close(); upstream.closeAllConnections(); });

const get = async (path) => { const r = await fetch(base + path); return { status: r.status, headers: r.headers, body: await r.json() }; };
const set = async (body) => { const r = await fetch(`${base}/__eye`, { method: 'POST', body: JSON.stringify(body) }); assert.equal(r.status, 200); };

test('routes the shim does not own go to the upstream fake', async () => {
  assert.equal((await get('/characters/90000201/online/')).body.upstream, '/characters/90000201/online/');
  assert.equal((await get('/characters/90000101/skills/')).body.upstream, '/characters/90000101/skills/');
});

test('the hub table lists the chain types in order and leaves the unpriced ones null', async () => {
  await set({ hubTypes: [587, 34, 35], unpriced: [35] });
  const { status, headers, body } = await get('/v1/datasets/market-hubs.json');
  assert.equal(status, 200);
  assert.match(headers.get('etag'), /^W\/"[0-9a-f]{32}"$/);
  assert.deepEqual(body.hubs.map((h) => h.key), ['jita', 'amarr', 'dodixie', 'rens', 'hek']);
  assert.deepEqual(body.hubs[0].types.id, [34, 35, 587]);
  assert.equal(body.hubs[0].types.sell[1], null);
  assert.ok(body.hubs[0].types.sell[0] > 0);
  assert.equal((await get('/markets/10000002/orders/?type_id=35')).body.length, 0);
  assert.equal((await get('/markets/10000002/orders/?type_id=34')).body.filter((o) => !o.is_buy_order)[0].location_id, 60003760);
});

test('every column of the hub table has one length, as the host checks it', async () => {
  const { body } = await get('/v1/datasets/market-hubs.json');
  for (const h of body.hubs) assert.deepEqual(Object.values(h.types).map((c) => c.length), [3, 3, 3, 3, 3]);
});

test('the order-book file is absent until the walk asks for it, and is no unknown path', async () => {
  assert.equal((await get('/v1/datasets/hub-depth.json')).status, 404);
  assert.deepEqual((await get('/__eye')).body.unknown, []);
});

test('the order-book file holds the same orders as the ESI books: every step and the best buy, at each hub', async () => {
  await set({ hubTypes: [587, 34, 35], unpriced: [35], depthTypes: [587], hubPct: { amarr: 110 }, homePct: { 60009000: 90 }, depthFile: 'ok' });
  const { status, headers, body } = await get('/v1/datasets/hub-depth.json');
  assert.equal(status, 200);
  assert.match(headers.get('etag'), /^W\/"[0-9a-f]{32}"$/);
  assert.equal(body.format, 'hub-depth');
  assert.ok(Date.now() - Date.parse(body.builtAt) < 30 * 60_000 && Date.parse(body.nextBuildAt) > Date.now());
  assert.deepEqual(body.hubs.map((h) => h.key), ['jita', 'amarr', 'dodixie', 'rens', 'hek']);
  for (const h of body.hubs) {
    assert.deepEqual(h.types.id, [34, 587]); // 35 has no order
    assert.deepEqual(h.types.n, [1, 3]);
    let at = 0;
    for (const [i, id] of h.types.id.entries()) {
      const esi = (await get(`/markets/${h.region}/orders/?type_id=${id}`)).body.filter((o) => o.location_id === h.station);
      const sells = esi.filter((o) => !o.is_buy_order), buy = esi.find((o) => o.is_buy_order);
      const steps = h.steps.price.slice(at, at + h.types.n[i]).map((p, k) => [p, h.steps.qty[at + k]]);
      assert.deepEqual(steps, sells.map((o) => [Math.round(o.price * 100), o.volume_remain]));
      assert.deepEqual([h.types.buy[i], h.types.buyQty[i]], [Math.round(buy.price * 100), buy.volume_remain]);
      at += h.types.n[i];
    }
    assert.equal(at, h.steps.price.length);
  }
  await set({ market: 'down' });
  assert.equal((await get('/v1/datasets/hub-depth.json')).status, 503);
  await set({ market: 'ok', depthFile: 'none', depthTypes: [], hubPct: { amarr: 100 }, homePct: { 60009000: 0 } });
});

test('minerals cost about what they cost in game, so plan totals read as plausible ISK', async () => {
  await set({ hubTypes: [34, 40], unpriced: [] });
  const { body } = await get('/v1/datasets/market-hubs.json');
  assert.ok(body.hubs[0].types.sell[0] < 10);
  assert.ok(body.hubs[0].types.sell[1] > 1000);
});

test('a market that is down answers 503 for the table and the order books', async () => {
  await set({ market: 'down' });
  assert.equal((await get('/v1/datasets/market-hubs.json')).status, 503);
  assert.equal((await get('/markets/10000002/orders/?type_id=34')).status, 503);
  await set({ market: 'ok' });
});

test('skills of a fixture pilot can be replaced', async () => {
  await set({ skills: { 90000201: [[3380, 5]] } });
  assert.deepEqual((await get('/characters/90000201/skills/')).body.skills, [{ skill_id: 3380, active_skill_level: 5, trained_skill_level: 5, skillpoints_in_skill: 1280000 }]);
});

test('the corporation routes follow the corp mode', async () => {
  await set({ corp: 'ok' });
  assert.equal((await get('/characters/90000201/')).body.corporation_id, 98000001);
  assert.equal((await get('/corporations/98000001/structures/')).body.length, 3);
  const assets = await get('/corporations/98000001/assets/?page=1');
  assert.equal(assets.headers.get('x-pages'), '1');
  await set({ corp: 'empty' });
  assert.equal((await get('/corporations/98000001/structures/')).body.length, 0);
  await set({ corp: 'npc' });
  assert.equal((await get('/characters/90000201/')).body.corporation_id, 1000125);
  await set({ corp: 'fail' });
  assert.equal((await get('/corporations/98000001/structures/')).status, 500);
});

test('every one of the 22 fixture pilots is in the fixture corporation', async () => {
  await set({ corp: 'ok' });
  for (const id of [90000201, 90000209, 90000210, 90000222]) assert.equal((await get(`/characters/${id}/`)).body.corporation_id, 98000001, `pilot ${id}`);
  assert.equal((await get('/characters/90000223/')).body.upstream, '/characters/90000223/');
});

test('order books expire after 5 s unless the walk asks for longer', async () => {
  await set({ hubTypes: [34], unpriced: [], market: 'ok' });
  const life = async () => { const r = await get('/markets/10000002/orders/?type_id=34'); return (Date.parse(r.headers.get('expires')) - Date.parse(r.headers.get('date'))) / 1000; };
  assert.ok(await life() <= 6);
  await set({ ordersTtl: 300 });
  assert.ok(await life() >= 299);
  await set({ ordersTtl: 5 });
});

test('hubPct moves one hub\'s prices off Jita, in the table and in the order books, and 100 puts them back', async () => {
  await set({ hubTypes: [34, 40], unpriced: [], hubPct: { amarr: 80 } });
  const { body } = await get('/v1/datasets/market-hubs.json');
  const hub = (k) => body.hubs.find((h) => h.key === k).types;
  assert.equal(hub('jita').sell[0], 5);
  assert.equal(hub('amarr').sell[0], 4);
  assert.equal(hub('amarr').sell[1], 2000);
  assert.equal(hub('amarr').buy[1], 1840);
  const ask = async (region) => (await get(`/markets/${region}/orders/?type_id=40`)).body.find((o) => !o.is_buy_order).price;
  assert.equal(await ask(10000002), 2500);
  assert.equal(await ask(10000043), 2000);
  await set({ hubPct: { amarr: 100 } });
  assert.equal(await ask(10000043), 2500);
});

test('universe types answer a packaged volume and a volume, the same on every ask', async () => {
  const a = await get('/universe/types/34/');
  assert.equal(a.status, 200);
  assert.equal(a.body.type_id, 34);
  assert.equal(a.body.packaged_volume, 0.01);
  assert.ok(a.body.volume >= a.body.packaged_volume);
  const b = await get('/universe/types/12005/');
  assert.equal(b.status, 200);
  assert.ok(b.body.packaged_volume > 0);
  assert.deepEqual((await get('/universe/types/12005/')).body, b.body);
});

test('an id in noVolume answers 404 and is not logged as an unknown path; an empty list puts it back', async () => {
  await set({ noVolume: [34] });
  assert.equal((await get('/universe/types/34/')).status, 404);
  assert.equal((await get('/universe/types/35/')).status, 200);
  assert.ok(!(await (await fetch(`${base}/__eye`)).json()).unknown.some((u) => u.includes('/universe/types/')));
  await set({ noVolume: [] });
  assert.equal((await get('/universe/types/34/')).status, 200);
});

test('structPct gives one structure sell orders at that percent of Jita, and an unset structure stays empty', async () => {
  await set({ hubTypes: [34, 40], unpriced: [] });
  assert.deepEqual((await get('/markets/structures/1045000000001/')).body, []);
  await set({ structPct: { 1045000000001: 90 } });
  const rows = (await get('/markets/structures/1045000000001/')).body;
  assert.deepEqual(rows.map((o) => o.type_id).sort((a, b) => a - b), [34, 40]);
  assert.equal(rows.find((o) => o.type_id === 40).price, 2250);
  assert.ok(rows.every((o) => o.location_id === 1045000000001 && o.is_buy_order === false));
  assert.deepEqual((await get('/markets/structures/1045000000002/')).body, []);
  await set({ structPct: { 1045000000001: 0 } });
  assert.deepEqual((await get('/markets/structures/1045000000001/')).body, []);
});

test('system 30000144 lists the fixture station 60009000; every other system keeps its answer', async () => {
  assert.deepEqual((await get('/universe/systems/30000144/')).body.stations, [60009000]);
  assert.deepEqual((await get('/universe/systems/30000142/')).body.stations, [60003760]);
  assert.deepEqual((await get('/universe/systems/30004756/')).body.stations, []);
});

test('a station answers its own name and system by id; Jita IV keeps its answer', async () => {
  assert.deepEqual((await get('/universe/stations/60009000/')).body, { name: 'Perimeter II - Moon 1 - Fixture Station', system_id: 30000144 });
  assert.deepEqual((await get('/universe/stations/60003760/')).body, { name: 'Jita IV - Moon 4 - Caldari Navy Assembly Plant', system_id: 30000142 });
});

test('homePct gives station 60009000 one sell and one buy order per priced type at that percent of Jita; unset or 0 keeps its book empty', async () => {
  await set({ hubTypes: [34, 40], unpriced: [], homePct: { 60009000: 0 } });
  const at = async (type) => (await get(`/markets/10000002/orders/?type_id=${type}`)).body;
  assert.equal((await at(40)).filter((o) => o.location_id === 60009000).length, 0);
  await set({ homePct: { 60009000: 85 } });
  const rows = await at(40);
  const mine = rows.filter((o) => o.location_id === 60009000);
  assert.equal(mine.length, 2);
  assert.equal(mine.find((o) => !o.is_buy_order).price, 2125);
  assert.equal(mine.find((o) => o.is_buy_order).price, 1955);
  assert.ok(mine.every((o) => o.type_id === 40 && o.system_id === 30000144));
  assert.equal(rows.filter((o) => o.location_id === 60003760).length, 2);
  assert.equal(new Set(rows.map((o) => o.order_id)).size, rows.length);
  assert.ok(mine.every((o) => o.order_id !== 6_000_000_000 + 40 * 2 && o.order_id !== 7_000_000_000 + 40));
  assert.equal((await get('/markets/10000043/orders/?type_id=40')).body.filter((o) => o.location_id === 60009000).length, 0);
  await set({ unpriced: [40] });
  assert.deepEqual(await at(40), []);
  await set({ unpriced: [], homePct: { 60009000: 0 } });
  assert.equal((await at(40)).filter((o) => o.location_id === 60009000).length, 0);
});

test('a depth type answers its Jita sell book in the tiers of depth.mjs; every other type keeps one level; depthTypes empty ends it', async () => {
  const { ladderOf, walkCost } = await import('./depth.mjs');
  await set({ hubTypes: [34, 587], unpriced: [], depthTypes: [587] });
  const book = async (type) => (await get(`/markets/10000002/orders/?type_id=${type}`)).body.filter((o) => !o.is_buy_order && o.location_id === 60003760);
  const rows = await book(587);
  const ladder = ladderOf(58458);
  assert.deepEqual(rows.map((o) => [o.price, o.volume_remain]).sort((a, b) => a[0] - b[0]), ladder.map((t) => [t.price, t.qty]));
  assert.equal(new Set(rows.map((o) => o.order_id)).size, ladder.length);
  assert.equal((await book(34)).length, 1);
  // 12 at the flat price, 15 at 112 %, 13 at 135 %
  assert.equal(walkCost(ladder, 40), 12n * 58458n * 100n + 15n * 65473n * 100n + 13n * 78918n * 100n);
  assert.equal(walkCost([{ qty: 5, price: 1 }], 6), null);
  await set({ depthTypes: [] });
  assert.equal((await book(587)).length, 1);
});
