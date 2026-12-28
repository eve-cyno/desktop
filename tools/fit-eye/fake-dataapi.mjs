// A local FAKE Product A (data.eve-cyno.dev) for the Fit manager UI walk (scripts/owner-eye.sh fit). Never the real service; listens on 127.0.0.1 only.
// Prints `FAKE_DATAAPI_READY <port>` once it listens. The host mode hands the port to the real DataApiBroker (EVECYNO_TEST_DATAAPI_BASE, test builds only).
//   POST /v1/mcp          JSON-RPC tools/list -> the tools of plugins/fitmanager/test/fixtures/dataapi/tools.json
//   POST /v1/tool/<name>  the 200 envelope { tool, version, result: { text, data }, attribution } the broker rebuilds:
//                           list_fits    the community fits set by the control (filtered by q / ship_name / tag / source)
//                           get_fits     one fit by fit_id (with its EFT when include_eft); a fit in `gone` is not listed any more
//                           appraise_items  the REAL answer text of test/fixtures/dataapi/appraise-real-1.json (captured 2026-11-09 from the deployed service)
//   POST /__control       { mode?: 'ok'|'quota'|'key_required'|'key_rejected'|'unavailable', retryAfter?: <s>, delayMs?: <ms>, fits?: [...], gone?: [<fit_id>] }
// The error modes answer the HTTP statuses the broker maps to the six reasons (429 quota, 401 api_key_required / invalid_api_key, 503 unavailable).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'plugins', 'fitmanager', 'test', 'fixtures', 'dataapi');
const tools = JSON.parse(fs.readFileSync(path.join(FIX, 'tools.json'), 'utf8')).tools;
const real = JSON.parse(fs.readFileSync(path.join(FIX, 'appraise-real-1.json'), 'utf8')).result;
const APPRAISE_TEXT = real.content[0].text;
const APPRAISE_ATTR = real._meta['eve-cyno/attribution'];

const st = { mode: 'ok', retryAfter: 120, delayMs: 0, fits: [], gone: new Set(), calls: [] };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const send = (res, status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
const read = req => new Promise(r => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => { try { r(JSON.parse(Buffer.concat(c).toString('utf8') || '{}')); } catch { r({}); } }); });
const publicFit = (f, eft) => { const { eft: _e, ...rest } = f; return eft ? { ...rest, eft: f.eft } : rest; };
const attributionOf = fits => { const seen = new Map(); for (const f of fits) if (f.attribution) seen.set(f.attribution.source, { name: f.attribution.source, url: f.attribution.source_url.replace(/\/[^/]*$/, ''), license: f.attribution.license ?? 'Test License' }); return [...seen.values()]; };

const server = http.createServer(async (req, res) => {
  const body = await read(req);
  if (req.url === '/__control') {
    if (body.mode !== undefined) st.mode = body.mode;
    if (body.retryAfter !== undefined) st.retryAfter = body.retryAfter;
    if (body.delayMs !== undefined) st.delayMs = body.delayMs;
    if (Array.isArray(body.fits)) st.fits = body.fits;
    if (Array.isArray(body.gone)) st.gone = new Set(body.gone);
    return send(res, 200, { ok: true, calls: st.calls.length });
  }
  if (req.url === '/__calls') return send(res, 200, st.calls);
  if (req.method !== 'POST') return send(res, 404, { error: 'not found' });
  if (req.url === '/v1/mcp') return send(res, 200, { jsonrpc: '2.0', id: body.id ?? 1, result: { ttlMs: 0, cacheScope: 'public', tools } });
  const m = /^\/v1\/tool\/([a-z0-9_]+)$/.exec(req.url ?? '');
  if (!m) return send(res, 404, { error: 'not found' });
  const tool = m[1];
  st.calls.push({ tool, args: body });
  if (st.delayMs > 0) await sleep(st.delayMs);
  if (st.mode === 'quota') return send(res, 429, { error: { code: 'rate_limited' } }, { 'retry-after': String(st.retryAfter) });
  if (st.mode === 'key_required') return send(res, 401, { error: { code: 'api_key_required' } });
  if (st.mode === 'key_rejected') return send(res, 401, { error: { code: 'invalid_api_key' } });
  if (st.mode === 'unavailable') return send(res, 503, { error: { code: 'unavailable' } });
  const envelope = (text, data, attribution) => send(res, 200, { tool, version: '1', result: { text, data }, attribution });
  if (tool === 'appraise_items') return envelope(APPRAISE_TEXT, null, APPRAISE_ATTR);
  if (tool === 'list_fits') {
    const words = String(body.q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const hits = st.fits.filter(f => !st.gone.has(f.fit_id)
      && words.every(w => `${f.ship_name} ${f.name} ${(f.tags ?? []).join(' ')} ${f.source} ${f.author ?? ''}`.toLowerCase().includes(w))
      && (!body.ship_name || f.ship_name.toLowerCase() === String(body.ship_name).toLowerCase())
      && (!body.tag || (f.tags ?? []).includes(body.tag)) && (!body.source || f.source === body.source));
    const text = `${hits.length} fits (total ${hits.length})\n` + hits.map((f, i) => `${i + 1}. ${f.ship_name} - ${f.name} | ${(f.tags ?? []).join(',')} | ${f.source_url}`).join('\n');
    return envelope(text, { total: hits.length, fits: hits.map(f => publicFit(f, false)) }, attributionOf(hits));
  }
  if (tool === 'get_fits') {
    const f = st.fits.find(x => x.fit_id === body.fit_id && !st.gone.has(x.fit_id));
    if (!f) return envelope('0 fits', { total: 0, fits: [] }, []);
    return envelope(body.include_eft ? f.eft : `${f.ship_name} - ${f.name}`, { total: 1, fits: [publicFit(f, body.include_eft === true)] }, attributionOf([f]));
  }
  return send(res, 404, { error: { code: 'unknown_tool' } });
});
server.listen(0, '127.0.0.1', () => console.log(`FAKE_DATAAPI_READY ${server.address().port}`));
