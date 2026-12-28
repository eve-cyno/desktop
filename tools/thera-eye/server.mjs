// A local FAKE Data API for the Thera UI walk (scripts/owner-eye.sh thera): the one tool `get_thera_connections`, on 127.0.0.1 only, Node built-ins only.
// Never the real service and never EvE-Scout. Set as EVECYNO_TEST_DATAAPI_BASE (test builds only); the real DataApiBroker talks to it.
//   node tools/thera-eye/server.mjs [--port=<n>]      prints `THERA_EYE_READY <port>` once it listens
//   POST /v1/tool/get_thera_connections               the 200 envelope { tool, version, result: { text, data }, attribution } the broker rebuilds,
//                                                     or the HTTP errors it maps: 429 (+ Retry-After) quota, 401 api_key_required, 503 unavailable
//   POST /__control   { scene?, delayMs?, retryAfter? }   scene: normal | eol | wh | cut | empty | old | quota | key | down | bad | m46 (two exits that make the Tanoo to Nardiarang
//                                                     and Tanoo to Vecamia pairs of the scout-m46 walk)
//   GET  /__calls     the requests seen (tool and arguments)
// Row times are relative to the moment of the request, so a row never expires between a scene switch and the shot. All data is invented.
import { createServer } from 'node:http';

const PORT = Number((process.argv.find((a) => a.startsWith('--port=')) ?? '--port=0').split('=')[1]);
const H = 3_600_000, M = 60_000;
const SCENES = ['normal', 'eol', 'wh', 'cut', 'empty', 'old', 'quota', 'key', 'down', 'bad', 'm46'];
const st = { scene: 'normal', delayMs: 0, retryAfter: 90, calls: [] };
const iso = (ms) => new Date(ms).toISOString();

/** One row in the shape of the service's answer (see plugins/thera/test/fixtures.ts). */
function row(now, o) {
  const cls = o.cls ?? 'hs';
  return {
    hub: o.hub ?? 'Thera', hub_signature: o.hubSig, system: o.system, system_id: o.id, system_class: cls,
    security: cls === 'hs' ? 0.9 : cls === 'ls' ? 0.3 : cls === 'ns' ? -0.4 : null,
    sec: o.sec ?? (cls === 'hs' ? '+0.9' : cls === 'ls' ? '+0.3' : cls === 'ns' ? '-0.4' : null),
    region: o.region ?? 'The Forge', signature: o.sig, wormhole_type: o.wh ?? 'K162', max_ship_size: o.size ?? 'xlarge',
    expires_at: iso(now + o.leftMs), remaining_hours: o.leftMs / H, updated_at: iso(now - (o.updAgoMs ?? 2 * M)),
  };
}

const BASE = (now) => [
  row(now, { system: 'Perimeter', id: 30000144, leftMs: 18 * H, hubSig: 'ABC-123', sig: 'KQP-138' }),
  row(now, { hub: 'Turnur', system: 'Sirppala', id: 30002000, sec: '+0.6', region: 'Heimatar', leftMs: 9 * H, hubSig: 'XDR-451', sig: 'TNB-902', size: 'large' }),
  row(now, { system: 'Tama', id: 30002813, cls: 'ls', region: 'The Citadel', leftMs: 11 * H, hubSig: 'QWE-770', sig: 'HLM-441', updAgoMs: 9 * M }),
  row(now, { system: '1DQ1-A', id: 30004759, cls: 'ns', region: 'Delve', leftMs: 22 * H, hubSig: 'LMN-082', sig: 'PRF-660', size: 'capital' }),
  row(now, { hub: 'Turnur', system: 'Aufay', id: 30002726, sec: '+0.8', region: 'Heimatar', leftMs: 6 * H + 20 * M, hubSig: 'TRN-210', sig: 'DAB-312', size: 'medium', updAgoMs: 41 * M }),
  row(now, { system: 'Otela', id: 30000145, region: 'The Forge', leftMs: 15 * H, hubSig: 'ABC-124', sig: 'RVC-509', size: 'small', wh: 'K162' }),
];
const EOL = (now) => [
  row(now, { system: 'Perimeter', id: 30000144, leftMs: 3 * H + 40 * M, hubSig: 'ABC-123', sig: 'KQP-138' }),
  row(now, { hub: 'Turnur', system: 'Sirppala', id: 30002000, sec: '+0.6', region: 'Heimatar', leftMs: 55 * M, hubSig: 'XDR-451', sig: 'TNB-902', size: 'large' }),
  row(now, { system: 'Tama', id: 30002813, cls: 'ls', region: 'The Citadel', leftMs: 12 * M, hubSig: 'QWE-770', sig: 'HLM-441' }),
  row(now, { system: '1DQ1-A', id: 30004759, cls: 'ns', region: 'Delve', leftMs: 20 * H, hubSig: 'LMN-082', sig: 'PRF-660', size: 'capital' }),
  row(now, { system: 'Otela', id: 30000145, leftMs: 2 * M, hubSig: 'ABC-124', sig: 'RVC-509', size: 'small' }),
];
const WH = (now) => [
  ...BASE(now).slice(0, 3),
  row(now, { hub: 'Turnur', system: 'J115422', id: 31000005, cls: 'c5', region: 'Wormhole space', leftMs: 14 * H, hubSig: 'GHJ-390', sig: 'ZUY-215', size: 'medium', wh: 'E545' }),
  row(now, { system: 'J163409', id: 31000112, cls: 'c2', region: 'Wormhole space', leftMs: 7 * H, hubSig: 'GHJ-391', sig: 'MKD-640', size: 'large', wh: 'B274' }),
  row(now, { hub: 'Turnur', system: 'J000102', id: 31000204, cls: 'c1', region: 'Wormhole space', leftMs: 19 * H, hubSig: 'BNP-117', sig: 'VQT-082', size: 'small', wh: 'M267', sec: null }),
];
/** The scout-m46 walk: Odatrik (xlarge) and Vecamia (large) turn Tanoo to Nardiarang from 22 gate jumps into 8, and Tanoo to Vecamia with Vecamia's gate neighbours avoided into 5. */
const M46 = (now) => [
  row(now, { system: 'Odatrik', id: 30002509, sec: '+0.9', region: 'Heimatar', leftMs: 18 * H, hubSig: 'ABC-123', sig: 'KQP-138' }),
  row(now, { system: 'Vecamia', id: 30005195, sec: '+0.8', region: 'Tash-Murkon', leftMs: 9 * H, hubSig: 'QWE-770', sig: 'HLM-441', size: 'large' }),
];
/** Fifty rows of a larger list: the service cuts to the 50 shortest-lived. */
const CUT = (now) => Array.from({ length: 50 }, (_, i) => row(now, {
  hub: i % 3 === 0 ? 'Turnur' : 'Thera', system: `Fixture ${String(i + 1).padStart(2, '0')}`, id: 30010000 + i, cls: ['hs', 'ls', 'ns'][i % 3],
  region: ['The Forge', 'Heimatar', 'Delve', 'Domain'][i % 4], leftMs: (2 + i) * H, hubSig: `HUB-${100 + i}`, sig: `SIG-${200 + i}`, size: ['small', 'medium', 'large', 'xlarge', 'capital'][i % 5],
}));

const rowsOf = (scene, now) => scene === 'eol' ? EOL(now) : scene === 'wh' ? WH(now) : scene === 'cut' ? CUT(now) : scene === 'm46' ? M46(now) : scene === 'empty' ? []
  : scene === 'old' ? BASE(now).map((r) => ({ ...r, updated_at: iso(now - 50 * M) })) : BASE(now);

const send = (res, status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
const read = (req) => new Promise((r) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => { try { r(JSON.parse(Buffer.concat(c).toString('utf8') || '{}')); } catch { r({}); } }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = createServer(async (req, res) => {
  if (req.url === '/__calls') return send(res, 200, st.calls);
  const body = await read(req);
  if (req.url === '/__control') {
    if (body.scene !== undefined) { if (!SCENES.includes(body.scene)) return send(res, 400, { error: 'unknown scene' }); st.scene = body.scene; }
    if (typeof body.delayMs === 'number') st.delayMs = body.delayMs;
    if (typeof body.retryAfter === 'number') st.retryAfter = body.retryAfter;
    return send(res, 200, { ok: true, scene: st.scene, calls: st.calls.length });
  }
  if (req.method !== 'POST') return send(res, 404, { error: 'not found' });
  if (req.url === '/v1/mcp') return send(res, 200, { jsonrpc: '2.0', id: body.id ?? 1, result: { tools: [{ name: 'get_thera_connections', description: 'Open Thera and Turnur connections.', inputSchema: { type: 'object', properties: { hub: { type: 'string' }, limit: { type: 'number' } } } }] } });
  if (req.url !== '/v1/tool/get_thera_connections') return send(res, 404, { error: 'not found' });
  st.calls.push({ tool: 'get_thera_connections', args: body, scene: st.scene });
  if (st.delayMs > 0) await sleep(st.delayMs);
  if (st.scene === 'quota') return send(res, 429, { error: { code: 'rate_limited' } }, { 'retry-after': String(st.retryAfter) });
  if (st.scene === 'key') return send(res, 401, { error: { code: 'api_key_required' } });
  if (st.scene === 'down') return send(res, 503, { error: { code: 'unavailable' } });
  const now = Date.now();
  if (st.scene === 'bad') return send(res, 200, { tool: 'get_thera_connections', version: '1', result: { text: '', data: { as_of: iso(now) } }, attribution: [] });
  const connections = rowsOf(st.scene, now);
  const total = st.scene === 'cut' ? 73 : connections.length;
  const data = { as_of: iso(now), hub: body.hub ?? 'all', total, shown: connections.length, left_out: total - connections.length, connections };
  return send(res, 200, { tool: 'get_thera_connections', version: '1', result: { text: `${connections.length} connections`, data }, attribution: [{ name: 'EvE-Scout', url: 'https://www.eve-scout.com', license: 'Test License' }] });
});
server.listen(PORT, '127.0.0.1', () => console.log(`THERA_EYE_READY ${server.address().port}`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
