// A scripted stand-in for an AI provider, for the selftests (test builds only: the product package leaves dist/fakeai.js out, PK-no-fakeai).
// It listens on 127.0.0.1 only, records every request, and answers each method+path from a FIFO of scripted replies. A reply writes its
// chunks with a pause between them and can go silent after some of them (a stalled provider); nothing here ever reaches a real provider.
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as http from 'node:http';
import type * as net from 'node:net';
import { gzipSync } from 'node:zlib';
import { TEST_BUILD } from './buildinfo';

/**
 * `chunks` are written in order (a Buffer is written as it is, so a test can cut a multi-byte character between two chunks) (the headers go out with the first one, so no chunk means no headers). `gapMs` waits before each chunk. `stallAfter`: after that many chunks the reply stays open and silent.
 * `noDate`: Node's own `Date` header (the wall clock) is left out; a `date` in `headers` still goes out (the hub table replies, whose `Date` the host reads).
 * `drop`: the socket is destroyed after the chunks instead of a proper end: a body cut in the middle, or with no chunk no answer at all.
 */
export type FakeReply = { status?: number; headers?: Record<string, string>; chunks: (string | Buffer)[]; gapMs?: number; stallAfter?: number; noDate?: boolean; drop?: boolean };
export type FakeAi = {
  base: string;
  requests: { method: string; path: string; headers: Record<string, string>; body: unknown }[];
  script(method: string, path: string, reply: FakeReply): void;
  /** Drops the replies still scripted for a route (a test that needs the next request to find none). */
  clear(method: string, path: string): void;
  closedSockets(): number;
  close(): Promise<void>;
};

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

// The Product A (data.eve-cyno.dev) endpoints are scripted on the same server: `POST /v1/tool/<name>` answers one JSON body, and
// `POST /v1/mcp` answers a JSON-RPC `tools/list` as plain JSON, with no `initialize` first (what the real endpoint did, see dataapi.ts).
/** A JSON reply: one chunk, `application/json`. */
export const jsonReply = (body: unknown, status = 200, headers: Record<string, string> = {}): FakeReply =>
  ({ status, headers: { 'content-type': 'application/json', ...headers }, chunks: [typeof body === 'string' ? body : JSON.stringify(body)] });
/** The 200 envelope of `POST /v1/tool/<name>`. */
export const toolReply = (tool: string, text: string, data: unknown = null, attribution: unknown[] = []): FakeReply =>
  jsonReply({ tool, version: '1', result: { text, data }, attribution });
/** The JSON-RPC answer of `tools/list`. */
export const mcpToolsReply = (tools: unknown[]): FakeReply => jsonReply({ jsonrpc: '2.0', id: 1, result: { ttlMs: 0, cacheScope: 'public', tools } });

// The dataset route of the data API, `GET /v1/datasets/<name>.json` (the intel goldens are `intelDatasetReplies`): a 200 has a strong ETag
// (32 hex, quoted) and a Cache-Control max-age, a 304 has no body, an error is no-store. The real server compares If-None-Match weakly; here each
// reply is scripted, so a test checks the header it received and scripts the 304 itself.
/** The path of one dataset file. */
export const datasetPath = (name: string): string => `/v1/datasets/${name}.json`;
/** The strong ETag the data API gives a file: the first 32 hex characters of its SHA-256, quoted. */
export const datasetEtag = (body: string | Buffer): string => `"${createHash('sha256').update(body).digest('hex').slice(0, 32)}"`;
/** A 200 of the dataset route: `body` as JSON text (a string or Buffer goes as it is), its strong ETag (or `etag`), `max-age` 60 unless given. */
export const datasetReply = (body: unknown, o: { etag?: string; maxAge?: number } = {}): FakeReply => {
  const text = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  return { status: 200, headers: { 'content-type': 'application/json', etag: o.etag ?? datasetEtag(text), 'cache-control': `public, max-age=${o.maxAge ?? 60}` }, chunks: [text] };
};
/** A 304 of the dataset route: headers, no body. */
export const notModifiedReply = (etag: string, maxAge = 60): FakeReply => ({ status: 304, headers: { etag, 'cache-control': `public, max-age=${maxAge}` }, chunks: [] });
/** The dataset route's 404 for a file not published yet (no-store, as every error of the data API). */
export const datasetMissingReply = (): FakeReply => jsonReply({ error: { code: 'not_found', message: 'dataset not published' } }, 404, { 'cache-control': 'no-store' });

/** The three intel files of the data API, by dataset name; the refresh floor of each is its `max-age` (60 s, 5 min, 1 h). */
export type IntelDatasetName = 'intel-gates-now' | 'intel-systems-hour' | 'intel-gates-profile';
const INTEL_MAX_AGE: Record<IntelDatasetName, number> = { 'intel-gates-now': 60, 'intel-systems-hour': 300, 'intel-gates-profile': 3600 };
/**
 * The golden file of each dataset, read from `dir` (`plugins/intel/test/fixtures`) and served byte for byte: the same type and headers the real route sends
 * (`application/json`, `nosniff`, a strong ETag, the public `max-age` of the file). A reply is used once, like every scripted reply.
 */
export const intelDatasetReplies = (dir: string): Record<IntelDatasetName, FakeReply> => {
  const reply = (name: IntelDatasetName): FakeReply => {
    const r = datasetReply(fs.readFileSync(path.join(dir, `${name}.v1.golden.json`)), { maxAge: INTEL_MAX_AGE[name] });
    return { ...r, headers: { ...r.headers, 'x-content-type-options': 'nosniff' } };
  };
  return { 'intel-gates-now': reply('intel-gates-now'), 'intel-systems-hour': reply('intel-systems-hour'), 'intel-gates-profile': reply('intel-gates-profile') };
};

// The hub price table of the data API (the `market.hubs` pack): the in-memory dataset `GET /v1/datasets/market-hubs.json`. The real route (eve-cyno-data
// dataapi/datasets_memory.go) sends a weak ETag, `Vary: Accept-Encoding`, gzip when asked, `max-age` until `nextBuildAt` (at most 900; 0 once it is reached: a due answer, whose
// `Date` the host reads for the earlier retry), and before its first build a 503 `unavailable` with `Retry-After` and no-store. Here each reply is scripted (a test checks the request headers itself). The table is synthetic: five hubs, public type ids.
/** The path of the hub table. */
export const marketHubsPath = datasetPath('market-hubs');
/** The five hubs of the table, in the server's order (`hubprices.Hubs()`). */
export const MARKET_HUB_LIST = [
  { key: 'jita', region: 10000002, station: 60003760 }, { key: 'amarr', region: 10000043, station: 60008494 }, { key: 'dodixie', region: 10000032, station: 60011866 },
  { key: 'rens', region: 10000030, station: 60004588 }, { key: 'hek', region: 10000042, station: 60005686 },
] as const;
/** A table of the hub table's shape: `builtAt` and `nextBuildAt` (UTC, whole seconds), two types a hub (Tritanium 34 and Pyerite 35), `sell` of Tritanium shifted by `tag`. */
export const marketHubsTable = (o: { builtAt: string; nextBuildAt: string; tag?: number }): Record<string, unknown> => ({
  format: 'market-hubs', version: 1, builtAt: o.builtAt, nextBuildAt: o.nextBuildAt, source: 'ESI /markets/{region_id}/orders',
  hubs: MARKET_HUB_LIST.map(h => ({ ...h, asOf: o.builtAt, types: { id: [34, 35], sell: [4.2 + (o.tag ?? 0), 9.1], buy: [4, null], sellVolume: [1_200_000_000, 5000], buyVolume: [900_000_000, 0] } })),
});
// The order books of the hubs (the `market.depth` pack): `GET /v1/datasets/hub-depth.json`, the same route as the hub table, so its replies are the hub table's helpers below.
/** The path of the order-book file. */
export const marketDepthPath = datasetPath('hub-depth');
/** A small order-book file: every hub with two sell steps of Tritanium (34; the first price shifted by `tag` hundredths), Pyerite (35) with buys only, and one type in `skip`. */
export const marketDepthTable = (o: { builtAt: string; nextBuildAt: string; tag?: number }): Record<string, unknown> => ({
  format: 'hub-depth', version: 1, builtAt: o.builtAt, nextBuildAt: o.nextBuildAt, source: 'ESI /markets/{region_id}/orders',
  hubs: MARKET_HUB_LIST.map(h => ({
    ...h, asOf: o.builtAt, skip: [36], types: { id: [34, 35], n: [2, 0], buy: [361, 900], buyQty: [5000, 70] }, steps: { price: [420 + (o.tag ?? 0), 5], qty: [1000, 250_000] },
  })),
});
/** The weak ETag of the in-memory dataset: the first 32 hex characters of the body's SHA-256, as `W/"..."`. */
export const marketHubsEtag = (body: string | Buffer): string => `W/${datasetEtag(body)}`;
/** The `Date` header of a hub reply: epoch ms as an HTTP date (IMF-fixdate, what the route and the edge send), or a string as it is (a garbled header). */
const hubDate = (d: number | string): string => (typeof d === 'number' ? new Date(d).toUTCString() : d);
/**
 * A 200 of the hub table: the JSON text (gzip-compressed with `gzip`), its weak ETag (or `etag`), `Vary: Accept-Encoding`, `max-age` 900 unless given. `date`: the answer's
 * `Date` (the server clock, epoch ms, or a raw header value); with no `maxAge` given it is the route's due answer at or after the table's `nextBuildAt` (`max-age` 0). The route
 * sends no `Retry-After` on a 200 or a 304 (eve-cyno-data v0.12.2: the Cloudflare edge drops it there), and neither does this. Without `date` the reply has no `Date` header
 * at all (`noDate`), so no test depends on the wall clock.
 */
export const marketHubsReply = (body: unknown, o: { etag?: string; maxAge?: number; gzip?: boolean; date?: number | string } = {}): FakeReply => {
  const text = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  const headers: Record<string, string> = {
    'content-type': 'application/json', 'x-content-type-options': 'nosniff', vary: 'Accept-Encoding', etag: o.etag ?? marketHubsEtag(text),
    'cache-control': `public, max-age=${o.maxAge ?? (o.date !== undefined ? 0 : 900)}`,
  };
  if (o.gzip) headers['content-encoding'] = 'gzip';
  if (o.date !== undefined) headers.date = hubDate(o.date);
  return { status: 200, headers, chunks: [o.gzip ? gzipSync(text) : text], noDate: true };
};
/** A 304 of the hub table (no body): its weak ETag, `Vary: Accept-Encoding`, `max-age` 0 unless given, and `Date` when given (as `marketHubsReply`; no `Date` otherwise, no `Retry-After`). */
export const marketHubsNotModifiedReply = (etag: string, o: { maxAge?: number; date?: number | string } = {}): FakeReply => ({
  status: 304, chunks: [], noDate: true,
  headers: { vary: 'Accept-Encoding', etag, 'cache-control': `public, max-age=${o.maxAge ?? 0}`, ...(o.date !== undefined ? { date: hubDate(o.date) } : {}) },
});
/** The route's 503 before the first build: no-store, `Retry-After` when given (the real route always sends one). */
export const marketHubsUnavailableReply = (retryAfter?: string): FakeReply =>
  jsonReply({ error: { code: 'unavailable', message: 'this dataset has not been built yet; retry shortly' } }, 503, { 'cache-control': 'no-store', ...(retryAfter !== undefined ? { 'retry-after': retryAfter } : {}) });

// ---- the Anthropic Messages SSE wire (POST /v1/messages), as much of it as the end-to-end runs need ----
const sse = (type: string, data: Record<string, unknown>): string => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
export const anthropicWire = {
  start: (input = 10): string => sse('message_start', { message: { usage: { input_tokens: input, output_tokens: 1 } } }),
  text: (t: string, index = 0): string => sse('content_block_delta', { index, delta: { type: 'text_delta', text: t } }),
  /** A whole tool_use block: start, the arguments in two fragments, stop. */
  toolUse: (index: number, id: string, name: string, args: unknown): string => {
    const json = JSON.stringify(args), cut = Math.floor(json.length / 2);
    return sse('content_block_start', { index, content_block: { type: 'tool_use', id, name, input: {} } })
      + sse('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: json.slice(0, cut) } })
      + sse('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: json.slice(cut) } })
      + sse('content_block_stop', { index });
  },
  finish: (reason: 'end_turn' | 'tool_use' | 'max_tokens', out = 5): string => sse('message_delta', { delta: { stop_reason: reason }, usage: { output_tokens: out } }) + sse('message_stop', {}),
  error: (type: string, message: string): string => sse('error', { error: { type, message } }),
};

// ---- the OpenAI-compatible Chat Completions SSE wire (POST {base}/chat/completions) ----
const chunk = (delta: Record<string, unknown>, finish: string | null = null): string => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
export const openaiWire = {
  text: (t: string): string => chunk({ content: t }),
  /** A tool call: the id and name first, the arguments in two fragments. */
  toolCall: (index: number, id: string, name: string, args: unknown): string => {
    const json = JSON.stringify(args), cut = Math.floor(json.length / 2);
    return chunk({ tool_calls: [{ index, id, type: 'function', function: { name, arguments: '' } }] })
      + chunk({ tool_calls: [{ index, function: { arguments: json.slice(0, cut) } }] })
      + chunk({ tool_calls: [{ index, function: { arguments: json.slice(cut) } }] });
  },
  finish: (reason: 'stop' | 'tool_calls' | 'length', input = 10, out = 5): string =>
    chunk({}, reason) + `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: input, completion_tokens: out } })}\n\ndata: [DONE]\n\n`,
};

/** http on 127.0.0.1:0. A request with no scripted reply gets a 500. `body` of a recorded request is the parsed JSON, or the text when it is not JSON, or null when empty. */
export async function startFakeAi(): Promise<FakeAi> {
  if (!TEST_BUILD) throw new Error('fakeai is for test builds only');
  const scripts = new Map<string, FakeReply[]>();
  const requests: FakeAi['requests'] = [];
  const sockets = new Set<net.Socket>();
  let closed = 0;

  const play = async (res: http.ServerResponse, r: FakeReply): Promise<void> => {
    let gone = false;
    res.on('close', () => { gone = true; });
    res.statusCode = r.status ?? 200;
    if (r.noDate) res.sendDate = false;
    const headers = { 'content-type': 'text/event-stream', ...r.headers };
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    for (let i = 0; i < r.chunks.length; i++) {
      if (r.stallAfter !== undefined && i >= r.stallAfter) return;
      if (r.gapMs) await sleep(r.gapMs);
      if (gone) return;
      if (r.drop) await new Promise<void>(sent => { res.write(r.chunks[i], () => sent()); }); // on the wire before the socket goes
      else res.write(r.chunks[i]);
    }
    if (r.stallAfter !== undefined && r.stallAfter >= r.chunks.length) return;
    if (r.drop) { res.destroy(); return; }
    if (!gone) res.end();
  };

  const server = http.createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => {
      const text = Buffer.concat(parts).toString('utf8');
      let body: unknown = null;
      if (text !== '') { try { body = JSON.parse(text); } catch { body = text; } }
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(', ') : v;
      const method = req.method ?? '', path = req.url ?? '';
      requests.push({ method, path, headers, body });
      const reply = scripts.get(`${method} ${path.split('?')[0]}`)?.shift(); // a client's fixed query (?limit=1000) is recorded but does not pick the script
      if (!reply) { res.statusCode = 500; res.end('fakeai: nothing scripted'); return; }
      void play(res, reply);
    });
  });
  server.on('connection', s => { sockets.add(s); s.on('close', () => { sockets.delete(s); closed++; }); });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = (server.address() as net.AddressInfo).port;

  return {
    base: `http://127.0.0.1:${port}`,
    requests,
    script(method, path, reply) { const k = `${method} ${path}`; scripts.set(k, [...(scripts.get(k) ?? []), reply]); },
    clear(method, path) { scripts.delete(`${method} ${path}`); },
    closedSockets: () => closed,
    close: () => new Promise<void>(resolve => { for (const s of sockets) s.destroy(); server.close(() => resolve()); }),
  };
}
