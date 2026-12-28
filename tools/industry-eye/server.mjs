// The fake ESI and Data API of the Industry UI walk (scripts/owner-eye.sh industry): one HTTP server on 127.0.0.1, Node
// built-ins only (and depth.mjs beside it), set as the test host's ESI base and Data API base. SSO stays with tools/fake-sso (the SSO metadata URL points
// straight at it); every route this file does not own is passed on to it, so its token and scope checks still apply.
//   node tools/industry-eye/server.mjs --upstream=<fake-sso port> [--port=<n>]
// Prints `INDUSTRY_EYE_READY <port>` once it listens. The walk drives it with POST /__eye:
//   { hubTypes?: [typeId], unpriced?: [typeId], market?: 'ok'|'down'|'slow', skills?: {characterId: [[skillId, level]]},
//     corp?: 'ok'|'empty'|'npc'|'fail'|'slow', delayMs?: n, delayPath?: '<route prefix>', ordersTtl?: seconds, depthTypes?: [typeId],
//     hubPct?: {hubKey: percent of Jita's price}, structPct?: {structureId: percent of Jita's sell price, 0 = empty book},
//     depthFile?: 'none'|'ok' (the hubs' order-book file: 'none', the default, answers 404 and the plugin reads each book from ESI; 'ok' serves the ESI books as one file),
//     homePct?: {stationId: percent of Jita's price; only the fixture station 60009000 has a book, 0 or unset = empty}, noVolume?: [typeId] (those types answer 404 on /universe/types/{id}/) }
// GET /__eye returns the paths asked for that no route answered. All data is invented.
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { fileURLToPath } from 'node:url';
import { ladderOf } from './depth.mjs';

const arg = (name, dflt) => (process.argv.find((a) => a.startsWith(`--${name}=`)) ?? `--${name}=${dflt}`).split('=').slice(1).join('=');
const PORT = Number(arg('port', '0'));
const UPSTREAM = Number(arg('upstream', '0'));

const HUBS = [['jita', 10000002, 60003760], ['amarr', 10000043, 60008494], ['dodixie', 10000032, 60011866], ['rens', 10000030, 60004588], ['hek', 10000042, 60005686]];
const CORP = 98000001;
const NPC_CORP = 1000125;
const SYSTEM = 30004756; // 0-HDC8, Delve
const FIXTURE_SYSTEM = 30000144; // Perimeter
const FIXTURE_STATION = 60009000; // a non-hub NPC station, so a Home market can be a station and not a hub
const STRUCTURES = [
  { structure_id: 1045000000001, type_id: 35827, system_id: SYSTEM, name: '0-HDC8 - Fixture Sotiyo', rigs: [37180], services: ['Manufacturing (Capitals)', 'Manufacturing (Standard)'] },
  { structure_id: 1045000000002, type_id: 35836, system_id: SYSTEM, name: '0-HDC8 - Fixture Tatara', rigs: [], services: ['Composite Reactions'] },
  // not seeded by the walk, so a corporation import adds it
  { structure_id: 1045000000003, type_id: 35835, system_id: SYSTEM, name: '0-HDC8 - Fixture Athanor', rigs: [], services: ['Reprocessing'] },
];

const state = { hubTypes: [34, 35, 36, 37, 38, 39, 40], unpriced: new Set(), market: 'ok', corp: 'ok', delayMs: 0, delayPath: null, skills: new Map(), ordersTtl: 5, hubPct: new Map(), structPct: new Map(), homePct: new Map(), noVolume: new Set(), depthTypes: new Set(), depthFile: 'none' };
const unknown = new Set();
const builtAt = new Date(Date.now() - 20 * 60_000).toISOString().replace(/\.\d+Z$/, 'Z');

/** Round figures near the game's mineral prices, Tritanium to Megacyte: most of a small hull is minerals, so its total stays plausible. */
const MINERALS = new Map([[34, 5], [35, 12], [36, 70], [37, 150], [38, 800], [39, 1500], [40, 2500]]);

/** An invented price in ISK, the same on every run. */
export const priceOf = (type) => (state.unpriced.has(type) ? null : MINERALS.get(type) ?? 5 + (type * 7919) % 90000);
/** The adjusted price of /markets/prices/ in ISK. */
export const adjustedOf = (type) => priceOf(type) ?? 10;
/** The cost index of /industry/systems/ for an engine activity id, the same in both systems. */
const INDEX_ACTIVITIES = [[1, 'manufacturing'], [3, 'researching_time_efficiency'], [4, 'researching_material_efficiency'], [5, 'copying'], [8, 'invention'], [11, 'reaction']];
export const costIndexOf = (activity) => 0.02 + INDEX_ACTIVITIES.findIndex(([id]) => id === activity) * 0.001;
/** The same price at one hub: `hubPct` (percent of Jita's, default 100) lets a Home market differ from Jita. Whole ISK, at least 1. */
const priceAt = (type, key) => { const p = priceOf(type); return p === null ? null : Math.max(1, Math.round((p * (state.hubPct.get(key) ?? 100)) / 100)); };

function hubTable() {
  const types = [...state.hubTypes].sort((a, b) => a - b);
  const volume = types.map((t) => (priceOf(t) === null ? 0 : 1_000_000_000));
  const column = (key) => {
    const sell = types.map((t) => priceAt(t, key));
    return { id: types, sell, buy: sell.map((p) => (p === null ? null : Math.round(p * 92) / 100)), sellVolume: volume, buyVolume: volume };
  };
  return {
    format: 'market-hubs', version: 1, builtAt, nextBuildAt: new Date(Date.parse(builtAt) + 3_600_000).toISOString().replace(/\.\d+Z$/, 'Z'), source: 'fixture',
    hubs: HUBS.map(([key, region, station]) => ({ key, region, station, asOf: builtAt, types: column(key) })),
  };
}

/** An invented packaged volume in m3, the same on every run: minerals 0.01, everything else 0.01 to 0.5. */
const packagedOf = (type) => (MINERALS.has(type) ? 0.01 : Math.round(1 + (type % 50)) / 100);

const send = (res, status, body, headers = {}) => {
  const text = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(text);
};

/** An ESI answer with the cache headers the broker reads; a short life, so a mode change is seen on the next ask. */
function esi(req, res, body, extra = {}) {
  const etag = `"${createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 32)}"`;
  const date = new Date(Math.floor(Date.now() / 1000) * 1000);
  const headers = { Date: date.toUTCString(), Expires: new Date(date.getTime() + 5000).toUTCString(), ETag: etag, ...extra };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return; }
  send(res, 200, body, headers);
}

function proxy(req, res) {
  const up = request({ host: '127.0.0.1', port: UPSTREAM, method: req.method, path: req.url, headers: req.headers }, (a) => {
    if (a.statusCode === 404) unknown.add(req.url);
    res.writeHead(a.statusCode ?? 502, a.headers);
    a.pipe(res);
  });
  up.on('error', () => send(res, 502, { error: 'upstream' }));
  req.pipe(up);
}

/** A structure's sell book: every priced hub type at `structPct` percent of Jita's price (the walk sets it; unset or 0 keeps the book empty). */
function structOrders(id) {
  const pct = state.structPct.get(id) ?? 0;
  if (pct <= 0) return [];
  return state.hubTypes.flatMap((type) => {
    const p = priceOf(type);
    return p === null ? [] : [{ type_id: type, location_id: id, system_id: 30004756, is_buy_order: false, price: Math.max(1, Math.round((p * pct) / 100)), volume_remain: 1_000_000_000, volume_total: 1_000_000_000, order_id: 7_000_000_000 + type, min_volume: 1, range: 'region', duration: 90, issued: builtAt }];
  });
}

/** The fixture station's orders for one type: a sell and a buy at `homePct` percent of Jita's price (unset or 0 = none). Ids sit apart from the hub's (6e9) and the structures' (7e9). */
function homeOrders(type) {
  const pct = state.homePct.get(FIXTURE_STATION) ?? 0;
  const p = priceOf(type);
  if (pct <= 0 || p === null || !state.hubTypes.includes(type)) return [];
  const sell = Math.max(1, Math.round((p * pct) / 100));
  const row = (is_buy_order, price, order_id) => ({ type_id: type, location_id: FIXTURE_STATION, system_id: FIXTURE_SYSTEM, is_buy_order, price, volume_remain: 1_000_000_000, volume_total: 1_000_000_000, order_id, min_volume: 1, range: 'region', duration: 90, issued: builtAt });
  return [row(false, sell, 8_000_000_000 + type * 2), row(true, Math.round(sell * 92) / 100, 8_000_000_001 + type * 2)];
}

/** The sell book of a type at one hub, cheapest first: a depth type has it in tiers (depth.mjs) instead of one level; the buy side stays one level. */
const sellSteps = (type, p) => (state.depthTypes.has(type) && p !== null ? ladderOf(p) : [{ price: p, qty: 1_000_000_000 }]);

/** The hubs' order-book file, fresh at every read: the same orders `orders` answers for each hub station, in hundredths of ISK. */
function hubDepth() {
  const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
  const built = iso(Date.now() - 60_000);
  return {
    format: 'hub-depth', version: 1, builtAt: built, nextBuildAt: iso(Date.now() + 30 * 60_000), source: 'fixture',
    hubs: HUBS.map(([key, region, station]) => {
      const id = [...new Set(state.hubTypes)].sort((a, b) => a - b).filter((t) => priceAt(t, key) !== null);
      const books = id.map((t) => sellSteps(t, priceAt(t, key)));
      const steps = books.flat();
      return {
        key, region, station, asOf: built, skip: [],
        types: { id, n: books.map((b) => b.length), buy: id.map((t) => Math.round(priceAt(t, key) * 92)), buyQty: id.map(() => 1_000_000_000) },
        steps: { price: steps.map((x) => x.price * 100), qty: steps.map((x) => x.qty) },
      };
    }),
  };
}

function orders(res, req, type, station) {
  const p = priceAt(type, HUBS.find((h) => h[2] === station)?.[0]);
  const sells = sellSteps(type, p).map((t, i) => (
    { type_id: type, location_id: station, system_id: 30000142, is_buy_order: false, price: t.price, volume_remain: t.qty, volume_total: t.qty, order_id: (i === 0 ? 6_000_000_000 + type * 2 : 5_000_000_000 + type * 10 + i), min_volume: 1, range: 'region', duration: 90, issued: builtAt }));
  const list = p === null || !state.hubTypes.includes(type) ? [] : [
    ...sells,
    { type_id: type, location_id: station, system_id: 30000142, is_buy_order: true, price: Math.round(p * 92) / 100, volume_remain: 1_000_000_000, volume_total: 1_000_000_000, order_id: 6_000_000_001 + type * 2, min_volume: 1, range: 'region', duration: 90, issued: builtAt },
  ];
  if (station === 60003760) list.push(...homeOrders(type));
  // Longer than the default when the walk needs a long price read to complete: the plugin expires a depth read with its Expires header.
  esi(req, res, list, { 'X-Pages': '1', Expires: new Date(Date.now() + state.ordersTtl * 1000).toUTCString() });
}

function control(req, res) {
  if (req.method === 'GET') return send(res, 200, { unknown: [...unknown] });
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    let c;
    try { c = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res, 400, { error: 'bad json' }); }
    if (c.hubTypes) state.hubTypes = c.hubTypes;
    if (c.unpriced) state.unpriced = new Set(c.unpriced);
    for (const k of ['market', 'corp', 'delayPath', 'depthFile']) if (k in c) state[k] = c[k];
    if ('delayMs' in c) state.delayMs = c.delayMs;
    if (c.noVolume) state.noVolume = new Set(c.noVolume);
    if ('ordersTtl' in c) state.ordersTtl = c.ordersTtl;
    if (c.depthTypes) state.depthTypes = new Set(c.depthTypes);
    for (const [k, v] of Object.entries(c.hubPct ?? {})) state.hubPct.set(k, Number(v));
    for (const [k, v] of Object.entries(c.structPct ?? {})) state.structPct.set(Number(k), Number(v));
    for (const [k, v] of Object.entries(c.homePct ?? {})) state.homePct.set(Number(k), Number(v));
    for (const [id, rows] of Object.entries(c.skills ?? {})) state.skills.set(Number(id), rows);
    return send(res, 200, { ok: true });
  });
}

/** A dataset as the Data API answers it. */
function dataset(res, table) {
  const etag = `W/"${createHash('sha256').update(JSON.stringify(table)).digest('hex').slice(0, 32)}"`;
  return send(res, 200, table, { 'X-Content-Type-Options': 'nosniff', Vary: 'Accept-Encoding', ETag: etag, 'Cache-Control': 'public, max-age=900' });
}

function route(req, res, path, query) {
  if (path === '/v1/datasets/market-hubs.json') {
    if (state.market === 'down') return send(res, 503, { error: { code: 'unavailable', message: 'this dataset has not been built yet; retry shortly' } }, { 'Cache-Control': 'no-store', 'Retry-After': '60' });
    return dataset(res, hubTable());
  }
  if (path === '/v1/datasets/hub-depth.json') {
    if (state.market === 'down') return send(res, 503, { error: { code: 'unavailable', message: 'this dataset has not been built yet; retry shortly' } }, { 'Cache-Control': 'no-store', 'Retry-After': '60' });
    if (state.depthFile !== 'ok') return send(res, 404, { error: { code: 'not_found', message: 'no such dataset' } });
    return dataset(res, hubDepth());
  }
  let m;
  if ((m = /^\/markets\/(\d+)\/orders\/$/.exec(path))) {
    if (state.market === 'down') return send(res, 503, { error: 'market down' });
    return orders(res, req, Number(query.get('type_id')), HUBS.find((h) => h[1] === Number(m[1]))?.[2] ?? 60003760);
  }
  if ((m = /^\/markets\/structures\/(\d+)\/$/.exec(path))) return esi(req, res, structOrders(Number(m[1])), { 'X-Pages': '1' });
  if ((m = /^\/universe\/types\/(\d+)\/$/.exec(path))) {
    const id = Number(m[1]);
    if (state.noVolume.has(id)) return send(res, 404, { error: 'type not found' });
    return esi(req, res, { type_id: id, name: `Type ${id}`, packaged_volume: packagedOf(id), volume: packagedOf(id) * 4 });
  }
  if (path === '/markets/prices/') return esi(req, res, state.hubTypes.map((t) => ({ type_id: t, adjusted_price: adjustedOf(t), average_price: priceOf(t) ?? 10 })));
  if (path === '/industry/systems/') {
    return esi(req, res, [SYSTEM, 30000142].map((s) => ({ solar_system_id: s, cost_indices: INDEX_ACTIVITIES.map(([id, activity]) => ({ activity, cost_index: costIndexOf(id) })) })));
  }
  if ((m = /^\/universe\/systems\/(\d+)\/$/.exec(path))) return esi(req, res, { system_id: Number(m[1]), security_status: Number(m[1]) === 30000142 ? 0.946 : -0.7, constellation_id: 20000696, stations: Number(m[1]) === 30000142 ? [60003760] : Number(m[1]) === FIXTURE_SYSTEM ? [FIXTURE_STATION] : [] });
  if (/^\/universe\/constellations\/\d+\/$/.test(path)) return esi(req, res, { region_id: 10000002 });
  if ((m = /^\/universe\/stations\/(\d+)\/$/.exec(path))) return esi(req, res, Number(m[1]) === FIXTURE_STATION ? { name: 'Perimeter II - Moon 1 - Fixture Station', system_id: FIXTURE_SYSTEM } : { name: 'Jita IV - Moon 4 - Caldari Navy Assembly Plant', system_id: 30000142 });
  if ((m = /^\/universe\/structures\/(\d+)\/$/.exec(path))) {
    const s = STRUCTURES.find((x) => x.structure_id === Number(m[1]));
    return s ? esi(req, res, { name: s.name, type_id: s.type_id, solar_system_id: s.system_id }) : send(res, 403, { error: 'forbidden' });
  }
  if ((m = /^\/characters\/(\d+)\/skills\/$/.exec(path)) && state.skills.has(Number(m[1]))) {
    const skills = state.skills.get(Number(m[1])).map(([skill_id, level]) => ({ skill_id, active_skill_level: level, trained_skill_level: level, skillpoints_in_skill: 256000 * level }));
    return esi(req, res, { skills, total_sp: skills.reduce((n, s) => n + s.skillpoints_in_skill, 0), unallocated_sp: 0 });
  }
  if (/^\/characters\/900002(0\d|1\d|2[0-2])\/$/.test(path)) return esi(req, res, { corporation_id: state.corp === 'npc' ? NPC_CORP : CORP, name: 'Fixture' });
  if (/^\/corporations\/\d+\/$/.test(path)) return esi(req, res, { name: 'Fixture Industrial Corp' });
  if (/^\/corporations\/\d+\/structures\/$/.test(path)) {
    if (state.corp === 'fail') return send(res, 500, { error: 'forced failure' });
    return esi(req, res, state.corp === 'empty' ? [] : STRUCTURES.map((s) => ({ structure_id: s.structure_id, type_id: s.type_id, system_id: s.system_id, corporation_id: CORP, name: s.name, services: s.services.map((name) => ({ name, state: 'online' })) })), { 'X-Pages': '1' });
  }
  if (/^\/corporations\/\d+\/assets\/$/.test(path)) {
    const rows = STRUCTURES.flatMap((s, i) => s.rigs.map((type_id, j) => ({ item_id: 7_000_000 + i * 10 + j, location_id: s.structure_id, location_flag: `RigSlot${j}`, location_type: 'item', type_id, quantity: 1, is_singleton: true })));
    return esi(req, res, rows, { 'X-Pages': '1', 'Last-Modified': new Date(Date.parse(builtAt)).toUTCString() });
  }
  return proxy(req, res);
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname === '/__eye') return control(req, res);
  const path = url.pathname.startsWith('/v1/') || url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`;
  const slow = state.delayMs > 0 && state.delayPath !== null && path.startsWith(state.delayPath);
  if (!slow) return route(req, res, path, url.searchParams);
  const timer = setTimeout(() => route(req, res, path, url.searchParams), state.delayMs);
  res.on('close', () => clearTimeout(timer));
  return undefined;
});
server.requestTimeout = 0;
// Imported for its prices (builds-expected.mjs), this file starts no server.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) { // realpath: the selftest runs it through a symlinked tools folder
  server.listen(PORT, '127.0.0.1', () => console.log(`INDUSTRY_EYE_READY ${server.address().port}`));
  const stop = () => { server.close(); server.closeAllConnections(); process.exit(0); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
