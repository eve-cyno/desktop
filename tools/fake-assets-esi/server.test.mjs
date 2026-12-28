// Tests of the fake ESI world (node --test tools/fake-assets-esi/server.test.mjs). Spawns the server on a free port; node built-ins only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

let proc, base;
const get = async (path, init) => { const r = await fetch(base + path, init); const text = await r.text(); return { status: r.status, headers: r.headers, body: text ? JSON.parse(text) : null }; };
const allPages = async (path) => {
  const first = await get(`${path}?page=1`); const n = Number(first.headers.get('x-pages')); let rows = first.body;
  for (let p = 2; p <= n; p++) rows = rows.concat((await get(`${path}?page=${p}`)).body);
  return rows;
};
const DAY = 86_400_000, P1 = 90000101, P2 = 90000102;

before(async () => {
  proc = spawn(process.execPath, [fileURLToPath(new URL('./server.mjs', import.meta.url)), '--port=0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = await new Promise((res, rej) => {
    let buf = ''; proc.stdout.on('data', d => { buf += d; const m = /FAKE_ASSETS_ESI_READY (\d+)/.exec(buf); if (m) res(m[1]); });
    proc.on('exit', c => rej(new Error(`fake exited ${c}`)));
  });
  base = `http://127.0.0.1:${port}`;
});
after(() => { proc?.kill(); });

test('orders/history: 22 closed orders per pilot, paged, ids disjoint from the open list, every one closed inside the last 90 days', async () => {
  for (const id of [P1, P2]) {
    const first = await get(`/characters/${id}/orders/history?page=1`);
    assert.equal(first.status, 200);
    assert.ok(Number(first.headers.get('x-pages')) >= 2);
    assert.equal(Number(first.headers.get('x-pages')), Math.ceil(22 / 10));
    const hist = await allPages(`/characters/${id}/orders/history`);
    assert.equal(hist.length, 22);
    assert.equal(hist.filter(o => o.state === 'expired').length, 18);
    assert.equal(hist.filter(o => o.state === 'cancelled').length, 4);
    assert.equal(new Set(hist.map(o => o.order_id)).size, 22);
    const open = (await get(`/characters/${id}/orders`)).body;
    const openIds = new Set(open.map(o => o.order_id));
    assert.ok(hist.every(o => !openIds.has(o.order_id)));
    // ESI returns an order closed in the last 90 days, whatever its issue date: issued + duration is the end of an expired one, and it lies inside that window
    const ends = hist.map(o => Date.parse(o.issued) + o.duration * DAY);
    assert.ok(ends.every(e => e >= Date.now() - 90 * DAY - 60_000), 'no order closed more than 90 days ago');
    assert.ok(hist.every((o, i) => o.state !== 'expired' || ends[i] <= Date.now()), 'an expired order has reached the end of its duration');
    assert.ok(hist.every(o => Date.parse(o.issued) < Date.now()));
    assert.ok(hist.some(o => (Date.now() - Date.parse(o.issued)) / DAY > 90), 'a long order issued before the window is fine when it closed inside it');
    assert.ok(hist.every(o => typeof o.is_corporation === 'boolean' && typeof o.state === 'string' && o.volume_total >= o.volume_remain));
  }
});

test('orders/history: Expires carries the 3600 s age', async () => {
  const r = await get(`/characters/${P1}/orders/history`);
  const secs = (Date.parse(r.headers.get('expires')) - Date.now()) / 1000;
  assert.ok(secs > 3500 && secs <= 3600, String(secs));
});

test('contracts: M2 set listed, one for_corporation, outstanding exchange and auction, finished', async () => {
  const list = await allPages(`/characters/${P1}/contracts`);
  const m2 = list.filter(c => (c.title ?? '').startsWith('M2 '));
  assert.equal(m2.length, 7);
  assert.ok(m2.some(c => c.for_corporation === true && c.title === 'M2 for corporation'));
  assert.ok(m2.some(c => c.type === 'item_exchange' && c.status === 'outstanding'));
  assert.ok(m2.some(c => c.type === 'auction' && c.status === 'outstanding'));
  assert.ok(m2.some(c => c.status === 'finished' && c.date_completed));
  assert.ok(m2.some(c => c.type === 'courier'));
  assert.equal(new Set(list.map(c => c.contract_id)).size, list.length);
});

test('contract items: included and requested, blueprint copy, 403, 404, unknown id', async () => {
  const list = await allPages(`/characters/${P1}/contracts`);
  const byTitle = (t) => list.find(c => c.title === t).contract_id;
  const ex = await get(`/characters/${P1}/contracts/${byTitle('M2 exchange outstanding')}/items`);
  assert.equal(ex.status, 200);
  assert.ok(ex.body.some(i => i.is_included === true) && ex.body.some(i => i.is_included === false));
  assert.ok(ex.body.some(i => i.raw_quantity === -2));
  assert.ok(ex.body.every(i => Number.isInteger(i.record_id) && Number.isInteger(i.type_id) && Number.isInteger(i.quantity) && typeof i.is_included === 'boolean'));
  const au = await get(`/characters/${P1}/contracts/${byTitle('M2 auction outstanding')}/items`);
  assert.ok(au.status === 200 && au.body.length >= 1);
  const co = await get(`/characters/${P1}/contracts/${byTitle('M2 courier outstanding')}/items`);
  assert.equal(co.status, 200);
  assert.equal((await get(`/characters/${P1}/contracts/${byTitle('M2 items 403')}/items`)).status, 403);
  assert.equal((await get(`/characters/${P1}/contracts/${byTitle('M2 items 404')}/items`)).status, 404);
  assert.equal((await get(`/characters/${P1}/contracts/1/items`)).status, 404);
  // the same call twice answers the same items
  assert.deepEqual((await get(`/characters/${P1}/contracts/${byTitle('M2 exchange outstanding')}/items`)).body, ex.body);
});

test('contract items: the fail control still answers 5xx', async () => {
  const list = await allPages(`/characters/${P2}/contracts`);
  const id = list.find(c => c.title === 'M2 exchange outstanding').contract_id;
  await fetch(`${base}/__control`, { method: 'POST', body: JSON.stringify({ fail: { match: '/items$', status: 503, times: 1 } }) });
  assert.equal((await get(`/characters/${P2}/contracts/${id}/items`)).status, 503);
  assert.equal((await get(`/characters/${P2}/contracts/${id}/items`)).status, 200);
  await fetch(`${base}/__control`, { method: 'POST', body: JSON.stringify({ fail: null }) });
});

test('wallet history spans more than a year; journal and transactions stay newest first', async () => {
  const j = await allPages(`/characters/${P1}/wallet/journal`);
  const dates = j.map(r => Date.parse(r.date));
  assert.ok(dates.every((d, i) => i === 0 || d <= dates[i - 1]));
  assert.ok((Date.now() - dates[dates.length - 1]) / DAY > 365);
  assert.equal(new Set(j.map(r => r.id)).size, j.length);
  const tx = []; let from = null;
  for (;;) { const r = (await get(`/characters/${P1}/wallet/transactions${from ? `?from_id=${from}` : ''}`)).body; if (!r.length) break; tx.push(...r); from = r[r.length - 1].transaction_id; }
  assert.equal(new Set(tx.map(t => t.transaction_id)).size, tx.length);
  assert.ok((Date.now() - Math.min(...tx.map(t => Date.parse(t.date)))) / DAY > 365);
});

test('assets: stockpile set (same type in several places, in a container, in cargo, fitted)', async () => {
  const rows = await allPages(`/characters/${P1}/assets`);
  const SHIELD = 3841;
  const mine = rows.filter(r => r.type_id === SHIELD);
  const places = new Set(mine.filter(r => r.location_flag === 'Hangar' && r.location_type !== 'item').map(r => r.location_id));
  assert.ok(places.size >= 3);
  assert.ok(mine.some(r => /^MedSlot\d+$/.test(r.location_flag) && r.location_type === 'item'), 'fitted');
  assert.ok(mine.some(r => r.location_flag === 'Unlocked'), 'in a container');
  assert.ok(mine.some(r => r.location_flag === 'Cargo'), 'in a ship cargo hold');
  assert.equal(new Set(rows.map(r => r.item_id)).size, rows.length);
});

test('__world counts history and items; M1 lists keep their sizes', async () => {
  const w = (await get('/__world')).body;
  assert.equal(w[P1].history, 22); assert.ok(w[P1].items > 0);
  assert.equal(w[P1].orders, 26); assert.equal(w[P2].orders, 7); assert.equal(w[P1].jobs, 18); assert.equal(w[P1].contracts, 97);
});

// ---- numbers a reader takes for bugs ----------------------------------------------------------------------------------------
const REGION_OF = { 60003760: 10000002, 60008494: 10000043, 60004588: 10000030, 1035466617946: 10000002, 60011866: 10000032, 60003754: 10000002, 60008875: 10000043 };
const PLEX = 44992, INJECTOR = 40520;
test('owner-eye 5: contract items carry plausible quantities (PLEX small, an injector one at a time)', async () => {
  for (const id of [P1, P2]) {
    const list = await allPages(`/characters/${id}/contracts`);
    for (const c of list) {
      const r = await get(`/characters/${id}/contracts/${c.contract_id}/items`);
      if (r.status !== 200) continue;
      for (const i of r.body) {
        if (i.type_id === PLEX) assert.ok(i.quantity <= 500, `PLEX ${i.quantity} in ${c.contract_id}`);
        if (i.type_id === INJECTOR) assert.equal(i.quantity, 1);
        assert.ok(i.quantity >= 1);
      }
    }
  }
});
test('owner-eye 5: no transaction is a pile of injectors or an absurd value', async () => {
  for (const id of [P1, P2]) {
    const tx = []; let from = null;
    for (;;) { const r = (await get(`/characters/${id}/wallet/transactions${from ? `?from_id=${from}` : ''}`)).body; if (!r.length) break; tx.push(...r); from = r[r.length - 1].transaction_id; }
    assert.ok(tx.length > 100);
    for (const t of tx) {
      if (t.type_id === INJECTOR) assert.ok(t.quantity <= 3, `injectors ${t.quantity}`);
      if (t.type_id === PLEX) assert.ok(t.quantity <= 500, `PLEX ${t.quantity}`);
      assert.ok(t.quantity * t.unit_price <= 5e9, `value ${t.quantity * t.unit_price}`);
    }
  }
});
test('owner-eye 5: industry jobs end in the past once finished, in the future while active, and the blueprint makes the product', async () => {
  const BP = { 24699: 24698, 24703: 24702 };
  for (const id of [P1, P2]) {
    const jobs = (await get(`/characters/${id}/industry/jobs?include_completed=true`)).body;
    assert.ok(jobs.length >= 5);
    for (const j of jobs) {
      const end = Date.parse(j.end_date);
      if (['delivered', 'ready', 'cancelled'].includes(j.status)) assert.ok(end <= Date.now(), `${j.status} job ends ${j.end_date}`);
      if (j.status === 'active') assert.ok(end > Date.now(), `active job ends ${j.end_date}`);
      if (j.completed_date) assert.ok(Date.parse(j.completed_date) <= Date.now());
      assert.equal(BP[j.blueprint_type_id], j.product_type_id, `blueprint ${j.blueprint_type_id} makes ${j.product_type_id}`);
    }
  }
});
test('owner-eye 5: an order lies in the region of its station, open and closed', async () => {
  for (const id of [P1, P2]) {
    const rows = [...(await get(`/characters/${id}/orders`)).body, ...(await allPages(`/characters/${id}/orders/history`))];
    for (const o of rows) assert.equal(o.region_id, REGION_OF[o.location_id], `order ${o.order_id} at ${o.location_id}`);
  }
});
test('owner-eye 5: a Market journal entry reads sold with money in and bought with money out', async () => {
  for (const id of [P1, P2]) {
    const j = (await allPages(`/characters/${id}/wallet/journal`)).filter(r => r.ref_type === 'market_transaction' && /^Market: /.test(r.description));
    assert.ok(j.length > 5);
    for (const r of j) { if (/ sold$/.test(r.description)) assert.ok(r.amount > 0, r.description); else { assert.match(r.description, / bought$/); assert.ok(r.amount < 0); } }
  }
});

// ---- two synthetic corporations
const CA = 9_990_000_001, CB = 9_990_000_002;
const ctl = (body) => fetch(base + '/__control', { method: 'POST', body: JSON.stringify(body) });

test('M3 public page and roles: Pilot One is in Alpha with Director, Pilot Two in Beta with no roles; ids are from the made-up range', async () => {
  const a = await get(`/characters/${P1}`), b = await get(`/characters/${P2}`);
  assert.equal(a.body.corporation_id, CA); assert.equal(b.body.corporation_id, CB);
  assert.deepEqual((await get(`/characters/${P1}/roles`)).body.roles, ['Director', 'Accountant']);
  assert.deepEqual((await get(`/characters/${P2}/roles`)).body.roles, []);
  assert.ok(CA > 9_000_000_000 && CB > 9_000_000_000);
  const names = (await get('/universe/names', { method: 'POST', body: JSON.stringify([CA, CB]) })).body;
  assert.deepEqual(names.map(n => n.name), ['Testcorp Alpha', 'Testcorp Beta']);
});

test('M3 Alpha: offices with division folders, a named container, a ship in space; seven named hangar and wallet divisions (one blank each); orders and jobs', async () => {
  const rows = await allPages(`/corporations/${CA}/assets`);
  const offices = rows.filter(r => r.location_flag === 'OfficeFolder');
  assert.equal(offices.length, 2);
  const flags = new Set(rows.filter(r => offices.some(o => o.item_id === r.location_id)).map(r => r.location_flag));
  assert.deepEqual([...flags].sort(), ['CorpSAG1', 'CorpSAG2', 'CorpSAG3', 'CorpSAG4', 'CorpSAG5', 'CorpSAG6', 'CorpSAG7']);
  assert.ok(rows.some(r => r.location_type === 'solar_system'));
  assert.equal(new Set(rows.map(r => r.item_id)).size, rows.length);
  const names = (await get(`/corporations/${CA}/assets/names`, { method: 'POST', body: JSON.stringify(rows.map(r => r.item_id)) })).body;
  assert.equal(names.length, 1);
  const d = (await get(`/corporations/${CA}/divisions`)).body;
  assert.equal(d.hangar.length, 7); assert.equal(d.wallet.length, 7);
  assert.equal(d.hangar.filter(x => x.name === undefined).length, 1); assert.equal(d.wallet.filter(x => x.name === undefined).length, 1);
  const w = (await get(`/corporations/${CA}/wallets`)).body;
  assert.equal(w.length, 7); assert.ok(w.every(x => Number.isFinite(x.balance)));
  const orders = (await get(`/corporations/${CA}/orders`)).body; assert.equal(orders.length, 9); assert.ok(orders.every(o => o.is_corporation && o.wallet_division >= 1));
  const jobs = (await get(`/corporations/${CA}/industry/jobs?include_completed=true`)).body; assert.equal(jobs.length, 6);
  assert.equal((await get(`/corporations/${CA}/industry/jobs`)).body.length, 4);
});

test('M3 roles gate: Beta has no role holder (403), a forbidden corporation answers 403, accounts control moves a pilot; Expires follows expiresIn', async () => {
  assert.equal((await get(`/corporations/${CB}/divisions`)).status, 403);
  assert.equal((await get(`/corporations/${CA}/divisions`)).status, 200);
  await ctl({ corpForbid: [CA] });
  assert.equal((await get(`/corporations/${CA}/wallets`)).status, 403);
  await ctl({ corpForbid: null });
  await ctl({ accounts: { [P1]: { roles: [] } } });
  assert.equal((await get(`/corporations/${CA}/divisions`)).status, 403);
  assert.deepEqual((await get(`/characters/${P1}/roles`)).body.roles, []);
  await ctl({ accounts: { [P1]: null } });
  assert.equal((await get(`/corporations/${CA}/divisions`)).status, 200);
  await ctl({ accounts: { [P1]: { corporationId: 1000127 } } });
  assert.equal((await get(`/characters/${P1}`)).body.corporation_id, 1000127);
  await ctl({ accounts: { [P1]: null }, expiresIn: 7 });
  const secs = (Date.parse((await get(`/characters/${P1}/roles`)).headers.get('expires')) - Date.now()) / 1000;
  assert.ok(secs > 4 && secs <= 7, String(secs));
  await ctl({ expiresIn: null, identityExpiresIn: 9 });
  const idn = (Date.parse((await get(`/characters/${P1}/roles`)).headers.get('expires')) - Date.now()) / 1000;
  assert.ok(idn > 6 && idn <= 9, String(idn));
  const pubShort = (Date.parse((await get(`/characters/${P1}`)).headers.get('expires')) - Date.now()) / 1000;
  assert.ok(pubShort > 6 && pubShort <= 9, String(pubShort));
  const other = (Date.parse((await get(`/corporations/${CA}/wallets`)).headers.get('expires')) - Date.now()) / 1000;
  assert.ok(other > 200, String(other)); // the other routes keep their own age
  await ctl({ identityExpiresIn: null });
  const pub = (Date.parse((await get(`/characters/${P1}`)).headers.get('expires')) - Date.now()) / 1000;
  assert.ok(pub > 80_000, String(pub));
});

test('M4 region book: type_id is required, order_type=all is accepted, the book holds the pilots\' orders of that region and type paged by 5 (first page without page)', async () => {
  assert.equal((await get('/markets/10000002/orders')).status, 400);
  assert.equal((await get('/markets/10000002/orders?type_id=34&order_type=all')).status, 200, 'the broker appends order_type=all to every book read');
  assert.equal((await get('/markets/10000002/orders?type_id=34&order_type=buy')).status, 400);
  assert.equal((await get('/markets/10000002/orders?order_type=all')).status, 400, 'no type_id: 400');
  const open = Object.values((await Promise.all([P1, P2].map(id => get(`/characters/${id}/orders`)))).flatMap(r => r.body));
  const mine = open.find(o => o.region_id === 10000002);
  assert.ok(mine);
  const first = await get(`/markets/10000002/orders?type_id=${mine.type_id}`);
  assert.equal(first.status, 200);
  const n = Number(first.headers.get('x-pages'));
  let rows = first.body;
  for (let p = 2; p <= n; p++) rows = rows.concat((await get(`/markets/10000002/orders?type_id=${mine.type_id}&page=${p}`)).body);
  assert.ok(rows.some(o => o.order_id === mine.order_id), 'the pilot\'s own order is in the book');
  assert.ok(rows.every(o => o.type_id === mine.type_id));
  assert.ok(rows.every(o => Number.isInteger(o.system_id)), 'every book row names its system');
  const age = (Date.parse(first.headers.get('expires')) - Date.now()) / 1000;
  assert.ok(age > 280 && age <= 300, `the book is cached 300 s, got ${age}`);
  assert.equal((await get(`/markets/10000002/orders?type_id=${mine.type_id}&page=${n + 1}`)).status, 404);
});

test('M4 structure market: `page` only, the pilots\' open orders at the structure paged by 5 with the 300 s age, 403 at the forbidden structure, 404 at one with no order', async () => {
  const all = (await Promise.all([P1, P2].map(id => get(`/characters/${id}/orders`)))).flatMap(r => r.body);
  const sid = all.find(o => o.location_id > 1e12 && o.location_id !== 1039999999999)?.location_id;
  assert.ok(sid, 'a pilot has an order at a structure');
  assert.equal((await get(`/markets/structures/${sid}?type_id=34`)).status, 400, 'no type_id on this route');
  const first = await get(`/markets/structures/${sid}`);
  assert.equal(first.status, 200);
  const n = Number(first.headers.get('x-pages'));
  let rows = first.body;
  for (let p = 2; p <= n; p++) rows = rows.concat((await get(`/markets/structures/${sid}?page=${p}`)).body);
  assert.ok(rows.every(o => o.location_id === sid));
  assert.ok(all.filter(o => o.location_id === sid).every(m => rows.some(o => o.order_id === m.order_id)), 'every own order at the structure is in its market');
  assert.ok(new Set(rows.map(o => o.type_id)).size > 1 || rows.length > 5, 'one read set holds every type');
  const age = (Date.parse(first.headers.get('expires')) - Date.now()) / 1000;
  assert.ok(age > 280 && age <= 300, `the structure market is cached 300 s, got ${age}`);
  assert.equal((await get(`/markets/structures/${sid}?page=${n + 1}`)).status, 404);
  assert.equal((await get('/markets/structures/1039999999999')).status, 403);
  assert.equal((await get('/markets/structures/1000000000001')).status, 404);
});

test('M4 watchable NPC stations: pilot one has open orders at two REAL non-hub stations of the SDE (Perimeter, Ashab), with their region, system and SDE name', async () => {
  const types = JSON.parse(readFileSync(new URL('../../host/data/sde.types/types.json', import.meta.url), 'utf8'));
  const sde = new Map(types.stations.id.map((id, i) => [id, { name: types.stations.name[i], system: types.stations.system[i] }]));
  const want = { 60003754: { region: 10000002, system: 30000144 }, 60008875: { region: 10000043, system: 30003491 } };
  const rows = (await get(`/characters/${P1}/orders`)).body.filter(o => want[o.location_id] !== undefined);
  assert.deepEqual([...new Set(rows.map(o => o.location_id))].sort(), [60003754, 60008875], 'orders 2 and 11 sit at the two stations');
  for (const o of rows) assert.equal(o.region_id, want[o.location_id].region);
  for (const id of [60003754, 60008875]) assert.equal(sde.get(id)?.system, want[id].system, `${id} is in sde.types in its system`);
  const names = (await get('/universe/names', { method: 'POST', body: JSON.stringify([60003754, 60008875]) })).body;
  assert.deepEqual(names.map(n => [n.id, n.category, n.name]).sort((a, b) => a[0] - b[0]), [60003754, 60008875].map(id => [id, 'station', sde.get(id).name]));
  // They moved from the Perimeter structure, so every hub keeps the order count of the world before the public region book was added (Jita 6, Amarr 7, Rens 6).
  const all = (await get(`/characters/${P1}/orders`)).body;
  assert.deepEqual([60003760, 60008494, 60004588].map(h => all.filter(o => o.location_id === h).length), [6, 7, 6]);
  const book = (await get(`/markets/10000002/orders?type_id=${rows.find(o => o.location_id === 60003754).type_id}`)).body;
  assert.ok(book.some(o => o.location_id === 60003754 && o.system_id === 30000144), 'the region book names the station\'s system');
});
