// Node-only self-test of the bounded HTTPS fetch and the verified download, against a local http and a self-signed https server:
// node dist/selftest-fetch.js
import * as http from 'node:http';
import * as https from 'node:https';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as crypto from 'node:crypto';
import type { AddressInfo, Socket } from 'node:net';
import path from 'node:path';
import * as zlib from 'node:zlib';
import { fetchBounded, downloadVerified, busyPolicy, requestStream, StreamFailure } from './fetchbounded';
import { isLocalAddress, resolveHost, type HostAnswer, type LookupAll } from './ai/localaddr';
import { isPublicAddress } from './ai/publicaddr';
import { trySymlink } from './symlinktest';
import { startFakeAi } from './fakeai';
import { selftest } from './selfcheck';

const fsp = fs.promises as unknown as { open: typeof fs.promises.open };

const suite = selftest('fetch');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

const keys = path.resolve(__dirname, '../test/keys');
const cert = fs.readFileSync(path.join(keys, 'tls.crt')), key = fs.readFileSync(path.join(keys, 'tls.key'));
const UA = 'EVE-Cyno/1.2.3';
const GZ_TEXT = JSON.stringify({ format: 'market-hubs', note: 'x'.repeat(5000) });
const GZ_BOMB = 4 << 20; // 4 MiB of spaces: a few KiB on the wire
const SOON_DATE = 'Fri, 15 Jan 2027 08:10:20 GMT'; // the Date of the /soon answers: an HTTP date as the route sends it
const file = crypto.randomBytes(5000);
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

type Seen = { url: string; headers: http.IncomingHttpHeaders };
const seen: Seen[] = [];
let bigClosed = false, redirClosed = false, slowAbortClosed = false;
const bigFile = crypto.randomBytes(512 * 1024);
let httpPort = 0, httpsPort = 0;

const handler: http.RequestListener = (req, res) => {
  seen.push({ url: req.url ?? '', headers: req.headers });
  const u = req.url ?? '';
  if (u === '/ok') { res.writeHead(200, { ETag: '"e1"' }); res.end('hello'); return; }
  if (u === '/etag') {
    if (req.headers['if-none-match'] === '"e1"') { res.writeHead(304); res.end(); } else { res.writeHead(200, { ETag: '"e1"' }); res.end('fresh'); }
    return;
  }
  if (u === '/big') {
    req.socket.on('close', () => { bigClosed = true; });
    res.writeHead(200);
    const t = setInterval(() => { if (res.destroyed) { clearInterval(t); return; } res.write(Buffer.alloc(4096)); }, 1);
    res.on('close', () => clearInterval(t));
    return;
  }
  if (u === '/slow') { return; }
  if (u === '/slow-abort') { req.socket.on('close', () => { slowAbortClosed = true; }); return; }
  if (u === '/redir-endless') {
    req.socket.on('close', () => { redirClosed = true; });
    res.writeHead(302, { Location: '/ok' });
    const t = setInterval(() => { if (res.destroyed) { clearInterval(t); return; } res.write(Buffer.alloc(65536)); }, 1);
    res.on('close', () => clearInterval(t));
    return;
  }
  if (u === '/redir-slow') { res.writeHead(302, { Location: '/slow' }); res.end(); return; }
  if (u === '/redir-other-origin') { res.writeHead(302, { Location: `https://localhost:${httpsPort}/ok` }); res.end(); return; }
  if (u === '/bigfile') {
    res.writeHead(200, { 'Content-Length': bigFile.length });
    let off = 0;
    const t = setInterval(() => { if (res.destroyed) { clearInterval(t); return; } res.write(bigFile.subarray(off, off + 65536)); off += 65536; if (off >= bigFile.length) { clearInterval(t); res.end(); } }, 2);
    return;
  }
  if (u === '/redir-http') { res.writeHead(302, { Location: `http://127.0.0.1:${httpPort}/ok` }); res.end(); return; }
  const chain = /^\/chain\/(\d+)$/.exec(u);
  if (chain) {
    const n = Number(chain[1]);
    if (n > 0) { res.writeHead(302, { Location: `/chain/${n - 1}` }); res.end(); } else { res.writeHead(200); res.end('end'); }
    return;
  }
  if (u === '/file') { res.writeHead(200, { 'Content-Length': file.length }); res.end(file); return; }
  if (u === '/missing') { res.writeHead(404); res.end('no'); return; }
  // gzip bodies and a Retry-After (fetchBounded's opt-ins). /gz sends gzip whatever the request said (so a call without the opt-in shows it gets the bytes as before).
  if (u === '/gz') { const z = zlib.gzipSync(GZ_TEXT); res.writeHead(200, { 'content-encoding': 'gzip', 'content-length': String(z.length), etag: '"g1"' }); res.end(z); return; }
  if (u === '/gz-bomb') { const z = zlib.gzipSync(Buffer.alloc(GZ_BOMB, 0x20)); res.writeHead(200, { 'content-encoding': 'gzip', 'content-length': String(z.length) }); res.end(z); return; }
  if (u === '/gz-broken') { const z = zlib.gzipSync(GZ_TEXT); z[z.length - 5] ^= 0xff; res.writeHead(200, { 'content-encoding': 'gzip' }); res.end(z); return; }
  if (u === '/drop') { req.socket.destroy(); return; }
  if (u === '/redir-drop') { res.writeHead(302, { Location: '/drop' }); res.end(); return; }
  if (u === '/cut') { res.writeHead(200, { 'content-length': '100' }); res.write('part', () => res.destroy()); return; }
  if (u === '/br') { res.writeHead(200, { 'content-encoding': 'br' }); res.end('x'); return; }
  if (u === '/plain-json') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(GZ_TEXT); return; }
  if (u === '/busy') { res.writeHead(503, { 'retry-after': '120', 'cache-control': 'no-store' }); res.end('{}'); return; }
  // A 200 or a 304 of the hub route past `nextBuildAt` carries its `Date` (the server clock), which the host reads for the earlier retry. It also
  // sends a `Retry-After` here, which the data API no longer does on a 200 or a 304 (v0.12.2): fetchBounded must not hand it back on a success.
  if (u === '/soon') {
    const h = { etag: '"s1"', date: SOON_DATE, 'retry-after': '40' };
    if (req.headers['if-none-match'] === '"s1"') { res.writeHead(304, h); res.end(); } else { res.writeHead(200, h); res.end('table'); }
    return;
  }
  if (u === '/no-date') { res.sendDate = false; res.writeHead(200, { etag: '"n1"' }); res.end('table'); return; }
  res.writeHead(404); res.end();
};

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

/** requestStream and the local-address rule: a plain http server on loopback (the AI endpoint stand-in) and the https server above for the test CA. */
async function streamChecks(conns: Set<Socket>): Promise<void> {
  type Got = { method?: string; url?: string; headers: http.IncomingHttpHeaders; body: string };
  const got: Got[] = [];
  let targetHits = 0, abortClosed = false;
  const srv = http.createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', c => parts.push(c as Buffer));
    req.on('end', () => {
      const u = req.url ?? '';
      got.push({ method: req.method, url: u, headers: req.headers, body: Buffer.concat(parts).toString() });
      if (u === '/echo') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('one'); setTimeout(() => res.write('two'), 60); setTimeout(() => { res.write('three'); res.end(); }, 120);
        return;
      }
      if (u === '/ok') { res.writeHead(200); res.end('hello'); return; }
      if (u === '/ok?limit=1000') { res.writeHead(200); res.end('paged'); return; }
      if (u === '/redir') { res.writeHead(302, { Location: '/target' }); res.end(); return; }
      if (u === '/target') { targetHits++; res.writeHead(200); res.end('x'); return; }
      if (u === '/429') { res.writeHead(429, { 'Retry-After': '30', 'X-Secret': 's3', 'Set-Cookie': 'c=1' }); res.end('slow down'); return; }
      if (u === '/401') { res.writeHead(401); res.end('e'.repeat(10 * 1024)); return; }
      if (u === '/stall') { res.writeHead(200); res.write('a'); return; }
      if (u === '/late') { setTimeout(() => { if (!res.destroyed) { res.writeHead(200); res.end('late'); } }, 300); return; }
      if (u === '/over') { res.writeHead(200); res.write(Buffer.alloc(4096)); res.write(Buffer.alloc(4096)); res.write(Buffer.alloc(4096)); return; }
      if (u === '/abort') {
        req.socket.on('close', () => { abortClosed = true; });
        res.writeHead(200); res.write('first');
        const t = setInterval(() => { if (res.destroyed) { clearInterval(t); return; } res.write('more'); }, 20);
        res.on('close', () => clearInterval(t));
        return;
      }
      res.writeHead(404); res.end();
    });
  });
  srv.on('connection', c => { conns.add(c); c.on('close', () => conns.delete(c)); });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as AddressInfo).port;
  const S = (p: string) => `http://127.0.0.1:${port}${p}`;
  const base = { method: 'GET' as const, userAgent: UA, maxBytes: 1 << 20, firstByteMs: 2000, idleMs: 2000, totalMs: 5000 };
  const collect = async (b: AsyncIterable<Buffer>): Promise<Buffer[]> => { const out: Buffer[] = []; for await (const c of b) out.push(Buffer.from(c)); return out; };
  const failure = async (b: AsyncIterable<Buffer>): Promise<string> => {
    try { await collect(b); return 'none'; } catch (e) { return e instanceof StreamFailure ? e.code : `other:${String(e)}`; }
  };
  try {
    {
      const body = JSON.stringify({ model: 'm', stream: true });
      got.length = 0;
      const r = await requestStream({ ...base, url: S('/echo'), method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': 'k-test' }, body });
      const chunks = r.ok ? await collect(r.body) : [];
      const g = got[0];
      check('FS-post-body-headers', r.ok && r.status === 200 && g?.method === 'POST' && g.body === body && g.headers['x-api-key'] === 'k-test' && g.headers['content-type'] === 'application/json'
        && g.headers['user-agent'] === UA && g.headers['content-length'] === String(Buffer.byteLength(body))
        && chunks.map(c => c.toString()).join('|') === 'one|two|three', JSON.stringify({ r: r.ok, g, chunks: chunks.map(c => c.toString()) }));
    }
    {
      // `query` is the calling client's fixed text (a page size); the URL itself still may not carry one
      got.length = 0;
      const ok = await requestStream({ ...base, url: S('/ok'), query: '?limit=1000' });
      const text = ok.ok ? Buffer.concat(await collect(ok.body)).toString() : '';
      const inUrl = await requestStream({ ...base, url: S('/ok?limit=1000') });
      const evil = await Promise.all(['?a=1&b b', 'limit=1', '?x=1#y', '?', `?${'a'.repeat(70)}`].map(q => requestStream({ ...base, url: S('/ok'), query: q })));
      check('FS-query: a fixed query goes on the path; a query in the url, or a query with other characters, is bad_url and nothing is sent',
        ok.ok && text === 'paged' && got[0]?.url === '/ok?limit=1000' && !inUrl.ok && inUrl.error === 'bad_url' && evil.every(r => !r.ok && r.error === 'bad_url') && got.length === 1, JSON.stringify({ g: got.map(x => x.url), e: evil.map(r => r.ok) }));
    }
    {
      targetHits = 0;
      const r = await requestStream({ ...base, url: S('/redir') });
      await sleep(100);
      check('FS-no-redirect', !r.ok && r.error === 'http_status' && r.status === 302 && targetHits === 0, `${JSON.stringify(r)} hits=${targetHits}`);
    }
    {
      // A non-2xx failure carries the Retry-After header and no other: nothing else of the response is handed on.
      const r = await requestStream({ ...base, url: S('/429') }), n = await requestStream({ ...base, url: S('/401') });
      check('FS-non-2xx-retry-after-only', !r.ok && r.error === 'http_status' && r.status === 429 && JSON.stringify(r.headers) === '{"retry-after":"30"}'
        && !n.ok && JSON.stringify(n.headers ?? {}) === '{}', JSON.stringify([r, n.ok ? n : { ...n, text: n.text?.length }]));
    }
    {
      const r = await requestStream({ ...base, url: S('/401') });
      check('FS-non-2xx-text', !r.ok && r.error === 'http_status' && r.status === 401 && r.text?.length === 4096, JSON.stringify(r.ok ? r : { ...r, text: r.text?.length }));
    }
    {
      const t0 = Date.now();
      const r = await requestStream({ ...base, url: S('/stall'), idleMs: 200 });
      const first: string[] = [];
      let code = 'none';
      if (r.ok) { try { for await (const c of r.body) first.push(c.toString()); } catch (e) { code = e instanceof StreamFailure ? e.code : 'other'; } }
      check('FS-idle-timeout', r.ok && first.join('') === 'a' && code === 'timeout' && Date.now() - t0 < 1000, `${code} ${first.join('')} ${Date.now() - t0}ms`);
    }
    {
      const t0 = Date.now();
      const r = await requestStream({ ...base, url: S('/late'), firstByteMs: 200 });
      check('FS-first-byte', !r.ok && r.error === 'timeout' && Date.now() - t0 < 1000, JSON.stringify(r));
    }
    {
      const r = await requestStream({ ...base, url: S('/over'), maxBytes: 5000 });
      check('FS-max-bytes', r.ok && await failure(r.body) === 'too_large', JSON.stringify(r.ok));
    }
    {
      abortClosed = false;
      const ac = new AbortController();
      const r = await requestStream({ ...base, url: S('/abort'), signal: ac.signal });
      let code = 'none', n = 0;
      if (r.ok) { try { for await (const _ of r.body) { if (++n === 1) { ac.abort(); } } } catch (e) { code = e instanceof StreamFailure ? e.code : 'other'; } }
      const t0 = Date.now();
      while (!abortClosed && Date.now() - t0 < 500) await sleep(10);
      check('FS-abort', r.ok && code === 'aborted' && abortClosed, `${code} closed=${abortClosed}`);
      const pre = await requestStream({ ...base, url: S('/ok'), signal: AbortSignal.abort() });
      check('FS-abort-before', !pre.ok && pre.error === 'aborted', JSON.stringify(pre));
    }
    {
      const r = await requestStream({ ...base, url: S('/ok') });
      check('FS-http-local', r.ok && r.status === 200 && (await collect(r.body)).map(c => c.toString()).join('') === 'hello', JSON.stringify(r.ok));
      const s = await requestStream({ ...base, url: `https://127.0.0.1:${httpsPort}/ok`, testCa: cert });
      check('FS-https-ok', s.ok && (await collect(s.body)).map(c => c.toString()).join('') === 'hello', JSON.stringify(s.ok));
      const noCa = await requestStream({ ...base, url: `https://127.0.0.1:${httpsPort}/ok` });
      check('FS-untrusted-cert-offline', !noCa.ok && noCa.error === 'offline', JSON.stringify(noCa));
      const q = await requestStream({ ...base, url: S('/ok?x=1') });
      const c = await requestStream({ ...base, url: `http://u:p@127.0.0.1:${port}/ok` });
      const f = await requestStream({ ...base, url: 'file:///etc/passwd' });
      check('FS-bad-urls', !q.ok && q.error === 'bad_url' && !c.ok && c.error === 'bad_url' && !f.ok && f.error === 'bad_url', JSON.stringify([q, c, f]));
    }
    {
      // The request options are captured; the call itself is steered to the local server, so "sent" is observable without leaving the machine.
      const httpMod = require('node:http') as { request: typeof http.request }; // the real module: fetchbounded's import reads `request` from it at each call
      const real = httpMod.request;
      const opts: http.RequestOptions[] = [];
      httpMod.request = ((o: http.RequestOptions, ...rest: unknown[]) => {
        opts.push(o);
        return (real as (...a: unknown[]) => http.ClientRequest)({ ...o, lookup: undefined, hostname: '127.0.0.1', port }, ...rest);
      }) as typeof http.request;
      try {
        const stub = (answers: { address: string; family: 4 | 6 }[]) => { let calls = 0; const f: LookupAll = async () => { calls++; return calls === 1 ? answers : [{ address: '8.8.8.8', family: 4 }]; }; return { f, calls: () => calls }; };
        const remote = stub([{ address: '93.184.216.34', family: 4 }]);
        got.length = 0;
        const nl = await requestStream({ ...base, url: `http://ollama.lan:${port}/ok`, lookup: remote.f });
        check('FS-not-local', !nl.ok && nl.error === 'not_local' && got.length === 0 && opts.length === 0, JSON.stringify(nl));
        const tr = stub([{ address: '93.184.216.34', family: 4 }]);
        const t = await requestStream({ ...base, url: `http://ollama.lan:${port}/ok`, lookup: tr.f, trusted: true });
        const pin = opts[0]?.lookup ? await new Promise<string>(res => (opts[0].lookup as unknown as (h: string, o: object, cb: (e: null, a: string, f: number) => void) => void)('ollama.lan', {}, (_e, a) => res(a))) : '';
        check('FS-trusted-sent', t.ok && got.length === 1 && opts.length === 1 && pin === '93.184.216.34' && tr.calls() === 1, JSON.stringify({ ok: t.ok, got: got.length, pin }));

        opts.length = 0; got.length = 0;
        const pinned = stub([{ address: '127.0.0.1', family: 4 }]);
        const p = await requestStream({ ...base, url: `http://pinned.lan:${port}/ok`, lookup: pinned.f });
        const lk = opts[0]?.lookup ? await new Promise<string>(res => (opts[0].lookup as unknown as (h: string, o: object, cb: (e: null, a: string, f: number) => void) => void)('pinned.lan', {}, (_e, a) => res(a))) : '';
        check('FS-pinned-address', p.ok && got.length === 1 && lk === '127.0.0.1' && pinned.calls() === 1, JSON.stringify({ ok: p.ok, got: got.length, lk, calls: pinned.calls() }));

        opts.length = 0; got.length = 0;
        const mixed = stub([{ address: '127.0.0.1', family: 4 }, { address: '8.8.8.8', family: 4 }]);
        const m = await requestStream({ ...base, url: `http://mixed.lan:${port}/ok`, lookup: mixed.f });
        check('FS-mixed-answers', !m.ok && m.error === 'not_local' && got.length === 0, JSON.stringify(m));

        const dead: LookupAll = async () => { throw new Error('ENOTFOUND'); };
        const nx = await requestStream({ ...base, url: `http://nx.lan:${port}/ok`, lookup: dead });
        check('FS-unresolvable-offline', !nx.ok && nx.error === 'offline', JSON.stringify(nx));
      } finally { httpMod.request = real; }
    }
    {
      // No patching: the server listens on 127.0.0.1 only, so the ::1 answer is refused and the socket falls back to the next checked address.
      const both: LookupAll = async () => [{ address: '::1', family: 6 }, { address: '127.0.0.1', family: 4 }];
      got.length = 0;
      const fb = await requestStream({ ...base, url: `http://localhost.test:${port}/ok`, lookup: both });
      check('FS-localhost-fallback', fb.ok && got.length === 1 && (await collect(fb.body)).map(c => c.toString()).join('') === 'hello', JSON.stringify(fb.ok ? fb.ok : fb));
      const real = await resolveHost('localhost');
      if (real.ok && real.addresses.some(a => a.family === 6) && real.addresses.some(a => a.family === 4)) {
        got.length = 0;
        const rl = await requestStream({ ...base, url: `http://localhost:${port}/ok` });
        check('FS-localhost-real-name', rl.ok && got.length === 1, JSON.stringify(rl.ok ? rl.ok : rl));
      } else console.log('SKIP FS-localhost-real-name: this machine resolves localhost to one address family only');
    }
    {
      const hostile = await requestStream({ ...base, url: S('/echo'), method: 'POST', body: 'abc', headers: { Host: 'evil.example', 'Content-Length': '1', 'Transfer-Encoding': 'chunked', Connection: 'keep-alive', 'user-agent': 'x', 'X-Api-Key': 'k' } });
      if (hostile.ok) await collect(hostile.body);
      const g = got[got.length - 1];
      check('FS-caller-headers-stripped', hostile.ok && g?.body === 'abc' && g.headers.host === `127.0.0.1:${port}` && g.headers['content-length'] === '3' && g.headers['transfer-encoding'] === undefined
        && g.headers['user-agent'] === UA && g.headers['x-api-key'] === 'k', JSON.stringify(g?.headers));
    }
    {
      const yes = ['127.0.0.1', '127.255.0.1', '::1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '100.101.102.103', '100.127.255.255', 'fd00::1', 'fc00::1', 'fe80::1', 'febf::1', '::ffff:192.168.1.1', '::ffff:c0a8:101', '::ffff:127.0.0.1', 'fe80::1%eth0'];
      const no = ['172.32.0.1', '172.15.255.255', '8.8.8.8', '169.254.169.254', '0.0.0.0', '100.128.0.1', '100.63.255.255', '2001:4860::8888', 'fec0::1', '::', '::ffff:8.8.8.8', '::ffff:169.254.169.254', 'ollama.lan', ''];
      const badYes = yes.filter(a => !isLocalAddress(a)), badNo = no.filter(a => isLocalAddress(a));
      check('LA-ranges', badYes.length === 0 && badNo.length === 0, JSON.stringify({ badYes, badNo }));
      const lone = await resolveHost('x.lan', async () => [{ address: '10.0.0.5', family: 4 }]);
      const none = await resolveHost('x.lan', async () => []);
      const bad = await resolveHost('', async () => [{ address: '10.0.0.5', family: 4 }]);
      const lit = await resolveHost('127.0.0.1');
      const v6 = await resolveHost('[::1]');
      check('LA-resolve-host', lone.ok && lone.local && lone.address === '10.0.0.5' && !none.ok && none.error === 'offline' && !bad.ok && bad.error === 'bad_url'
        && lit.ok && lit.local && v6.ok && v6.local && v6.family === 6, JSON.stringify([lone, none, bad, lit, v6]));
    }
  } finally { srv.close(); }
}

/**
 * The public-address allowlist of a private plugin source, one case per block (refused, and a neighbour accepted), and the
 * `publicOnly` option of fetchBounded and downloadVerified: one lookup, every answer checked, the socket (redirect hops included)
 * connecting only to the checked addresses.
 */
async function publicChecks(dir: string): Promise<void> {
  const blocks: [string, string[], string[]][] = [
    // IPv4 (IANA IPv4 Special-Purpose Address Space, plus multicast)
    ['v4-0/8', ['0.0.0.0', '0.1.2.3', '0.255.255.255'], ['1.0.0.1']],
    ['v4-10/8', ['10.0.0.1', '10.255.255.255'], ['9.255.255.255', '11.0.0.1']],
    ['v4-100.64/10', ['100.64.0.1', '100.127.255.255'], ['100.63.255.255', '100.128.0.0']],
    ['v4-127/8', ['127.0.0.1', '127.255.255.255'], ['126.255.255.255', '128.0.0.1']],
    ['v4-169.254/16', ['169.254.169.254', '169.254.0.1'], ['169.253.255.255', '169.255.0.1']],
    ['v4-172.16/12', ['172.16.0.1', '172.31.255.255'], ['172.15.255.255', '172.32.0.0']],
    ['v4-192.0.0/24', ['192.0.0.1', '192.0.0.9', '192.0.0.170', '192.0.0.255'], ['191.255.255.255', '192.0.1.1']],
    ['v4-192.0.2/24', ['192.0.2.1', '192.0.2.255'], ['192.0.3.1']],
    ['v4-192.88.99/24', ['192.88.99.1', '192.88.99.2'], ['192.88.98.255', '192.88.100.1']],
    ['v4-192.168/16', ['192.168.0.1', '192.168.255.255'], ['192.167.255.255', '192.169.0.1']],
    ['v4-198.18/15', ['198.18.0.1', '198.19.255.255'], ['198.17.255.255', '198.20.0.1']],
    ['v4-198.51.100/24', ['198.51.100.7'], ['198.51.99.255', '198.51.101.1']],
    ['v4-203.0.113/24', ['203.0.113.7'], ['203.0.112.255', '203.0.114.1']],
    ['v4-224/4', ['224.0.0.1', '239.255.255.255'], ['223.255.255.255']],
    ['v4-240/4', ['240.0.0.1', '254.255.255.255'], ['223.255.255.254']],
    ['v4-255.255.255.255', ['255.255.255.255'], ['223.0.0.1']],
    ['v4-registry-global (AS112, AMT and AS112 direct stay public)', [], ['192.31.196.1', '192.52.193.1', '192.175.48.1', '8.8.8.8', '93.184.216.34']],
    // IPv6: one rule, 2000::/3 only, then the refused blocks inside it (IANA IPv6 Special-Purpose Address Space)
    ['v6-outside-2000::/3', ['::', '::1', '1fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', '4000::1', '100::1', '100:0:0:1::1', '5f00::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'fec0::1', 'ff02::1'], ['2000::1', '3ffe::1']],
    ['v6-2001::/23', ['2001::1', '2001:0:4136:e378::1', '2001:1::1', '2001:2::1', '2001:3::1', '2001:4:112::1', '2001:20::1', '2001:1ff:ffff:ffff::1'], ['2001:200::1', '2001:4860:4860::8888']],
    ['v6-2001:db8::/32', ['2001:db8::1', '2001:db8:ffff::1'], ['2001:db7:ffff::1', '2001:db9::1']],
    ['v6-2002::/16', ['2002::1', '2002:c0a8:101::1'], ['2001:ffff::1', '2003::1']],
    ['v6-3fff::/20', ['3fff::1', '3fff:fff:ffff::1'], ['3ffe:ffff::1', '3fff:1000::1']],
    ['v6-registry-global (AS112 direct stays public)', [], ['2620:4f:8000::1', '2a00:1450:4001::1', '[2001:4860:4860::8888]']],
  ];
  for (const [name, refused, accepted] of blocks) {
    const badRefused = refused.filter(a => isPublicAddress(a)), badAccepted = accepted.filter(a => !isPublicAddress(a));
    check(`PA-${name}`, badRefused.length === 0 && badAccepted.length === 0, JSON.stringify({ badRefused, badAccepted }));
  }
  {
    // No unmapping: an IPv4-mapped, IPv4-compatible or NAT64 form is refused whatever IPv4 address it carries, a public one included.
    const forms = ['::ffff:10.0.0.1', '::ffff:a00:1', '::ffff:8.8.8.8', '::ffff:808:808', '::ffff:0:8.8.8.8', '::8.8.8.8', '::808:808', '64:ff9b::10.0.0.1', '64:ff9b::a00:1', '64:ff9b::8.8.8.8', '64:ff9b:1::8.8.8.8', '0:0:0:0:0:ffff:7f00:1'];
    const bad = forms.filter(a => isPublicAddress(a));
    check('PA-v6-mapped-and-nat64: every IPv4-mapped, IPv4-compatible and NAT64 form is refused, a public IPv4 address inside included', bad.length === 0, JSON.stringify(bad));
    const junk = ['', 'src.example', '1.2.3', '1.2.3.4.5', '01.2.3.4', '8.8.8.08', '2001:4860::8888%eth0', 'fe80::1%eth0', '2001:4860::8888::1', ' 8.8.8.8', '[8.8.8.8', undefined, null, 42];
    const badJunk = junk.filter(a => isPublicAddress(a as string));
    check('PA-not-an-address: a name, a malformed address, a zone id or a non-string is never public', badJunk.length === 0, JSON.stringify(badJunk));
    // isLocalAddress keeps its own rule (the AI endpoints): 169.254/16 and 0.0.0.0 are not local, the IPv4-mapped forms of a local address are.
    const local = { '169.254.169.254': false, '0.0.0.0': false, '::ffff:192.168.1.1': true, '::ffff:c0a8:101': true, '100.64.0.1': true, 'fe80::1%eth0': true, 'fec0::1': false, '8.8.8.8': false };
    const drift = Object.entries(local).filter(([a, v]) => isLocalAddress(a) !== v);
    check('PA-islocal-unchanged: isLocalAddress answers as before on the addresses where the two rules differ', drift.length === 0, JSON.stringify(drift));
  }

  // The option's network side. https.request is patched for these cases only: the options a call builds are recorded, and the socket's
  // lookup goes through the call's own (pinned) lookup, whose answer is recorded and then replaced by the loopback test server.
  const httpsMod = require('node:https') as { request: typeof https.request }; // the real module: fetchbounded's import reads `request` from it at each call
  const real = httpsMod.request;
  type Cb = (err: Error | null, a?: unknown, f?: number) => void;
  type Lookup = (h: string, o: { all?: boolean }, cb: Cb) => void;
  const sent: { host: string | null | undefined; pinned: boolean }[] = [];
  const handed: string[][] = []; // per socket: the addresses its lookup handed over
  httpsMod.request = ((o: https.RequestOptions, ...rest: unknown[]) => {
    const pin = o.lookup as unknown as Lookup | undefined;
    sent.push({ host: o.hostname, pinned: typeof pin === 'function' });
    const via: Lookup = (h, lo, cb) => {
      if (typeof pin !== 'function') { cb(new Error('no pinned lookup')); return; }
      pin(h, lo, (err, a) => {
        if (err) { cb(err); return; }
        handed.push(Array.isArray(a) ? (a as HostAnswer[]).map(x => x.address) : [String(a)]);
        if (lo?.all) cb(null, [{ address: '127.0.0.1', family: 4 }]); else cb(null, '127.0.0.1', 4);
      });
    };
    return (real as (...a: unknown[]) => http.ClientRequest)({ ...o, port: httpsPort, ca: cert, checkServerIdentity: () => undefined, lookup: via }, ...rest);
  }) as typeof https.request;
  const stub = (first: HostAnswer[], later: HostAnswer[] = [{ address: '10.0.0.1', family: 4 }]) => {
    let calls = 0;
    const f: LookupAll = async () => (++calls === 1 ? first : later);
    return { f, calls: () => calls };
  };
  const PUB: HostAnswer[] = [{ address: '2001:4860:4860::8888', family: 6 }, { address: '93.184.216.34', family: 4 }];
  const o = { maxBytes: 1 << 20, timeoutMs: 5000, userAgent: UA };
  const reset = () => { sent.length = 0; handed.length = 0; };
  try {
    {
      reset();
      const s = stub(PUB);
      const r = await fetchBounded('https://src.example/ok', { ...o, publicOnly: { lookup: s.f } });
      check('PA-socket-pinned: one lookup; the socket connects through the call\'s own lookup, which hands over exactly the checked addresses',
        r.ok && r.status === 200 && r.body.toString() === 'hello' && s.calls() === 1 && sent.length === 1 && sent[0].pinned && sent[0].host === 'src.example'
        && JSON.stringify(handed) === JSON.stringify([PUB.map(a => a.address)]), JSON.stringify({ r: r.ok, calls: s.calls(), sent, handed }));
    }
    {
      // A rebinding resolver: public at the first lookup, private at any later one. Every hop connects to the first answer.
      reset();
      const s = stub([PUB[1]]);
      const r = await fetchBounded('https://src.example/chain/2', { ...o, publicOnly: { lookup: s.f } });
      check('PA-redirect-pinned: every redirect hop connects to the addresses checked at the first lookup, never to a new lookup',
        r.ok && r.status === 200 && r.body.toString() === 'end' && s.calls() === 1 && sent.length === 3 && sent.every(x => x.pinned)
        && handed.length === 3 && handed.every(h => JSON.stringify(h) === '["93.184.216.34"]'), JSON.stringify({ r: r.ok, calls: s.calls(), sent, handed }));
    }
    {
      reset();
      const mixed = stub([{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }]);
      const r = await fetchBounded('https://src.example/ok', { ...o, publicOnly: { lookup: mixed.f } });
      const late = stub([{ address: '8.8.8.8', family: 4 }, { address: 'fd00::1', family: 6 }]);
      const r2 = await fetchBounded('https://src.example/ok', { ...o, publicOnly: { lookup: late.f } });
      check('PA-mixed-refused: one non-public answer among public ones refuses the call before any request', !r.ok && r.error === 'not_public' && !r2.ok && r2.error === 'not_public'
        && sent.length === 0 && mixed.calls() === 1, JSON.stringify({ r, r2, sent }));
    }
    {
      reset();
      const answers: HostAnswer[][] = [[{ address: '::ffff:10.0.0.1', family: 6 }], [{ address: '::ffff:8.8.8.8', family: 6 }], [{ address: '64:ff9b::a00:1', family: 6 }], [{ address: '64:ff9b::808:808', family: 6 }], [{ address: '169.254.169.254', family: 4 }]];
      const rs = await Promise.all(answers.map(a => fetchBounded('https://src.example/ok', { ...o, publicOnly: { lookup: stub(a).f } })));
      check('PA-mapped-answer-refused: an IPv4-mapped or NAT64 answer (of a private or a public address) and the metadata address are not_public, nothing sent',
        rs.every(r => !r.ok && r.error === 'not_public') && sent.length === 0, JSON.stringify({ rs, sent }));
    }
    {
      reset();
      const s = stub(PUB);
      const lit = await Promise.all(['https://10.0.0.1/ok', 'https://127.0.0.1/ok', 'https://[::ffff:a00:1]/ok', 'https://[fd00::1]/ok'].map(u => fetchBounded(u, { ...o, publicOnly: { lookup: s.f } })));
      check('PA-literal: an IP literal is checked as it stands (no lookup), and a non-public one is not_public', lit.every(r => !r.ok && r.error === 'not_public') && s.calls() === 0 && sent.length === 0, JSON.stringify({ lit, calls: s.calls() }));
    }
    {
      reset();
      const dead: LookupAll = async () => { throw new Error('ENOTFOUND'); };
      const empty: LookupAll = async () => [];
      const nx = await fetchBounded('https://src.example/ok', { ...o, publicOnly: { lookup: dead } });
      const none = await fetchBounded('https://src.example/ok', { ...o, publicOnly: { lookup: empty } });
      // A call that never settles reads 'hung' after 3 s here, so a missing stop is a FAIL line, not a stuck run.
      const within = async <T>(p: Promise<T>, ms: number): Promise<T | 'hung'> => {
        let timer: NodeJS.Timeout | undefined;
        try { return await Promise.race([p, new Promise<'hung'>(r => { timer = setTimeout(() => r('hung'), ms); })]); } finally { clearTimeout(timer); }
      };
      const t0 = Date.now();
      const hang = await within(fetchBounded('https://src.example/ok', { ...o, timeoutMs: 300, publicOnly: { lookup: () => new Promise(() => {}) } }), 3000);
      const took = Date.now() - t0;
      const ac = new AbortController(), t1 = Date.now();
      setTimeout(() => ac.abort(), 100);
      const ab = await within(fetchBounded('https://src.example/ok', { ...o, signal: ac.signal, publicOnly: { lookup: () => new Promise(() => {}) } }), 3000);
      const tookAb = Date.now() - t1;
      check('PA-lookup-failures: a failed or empty lookup is offline; a lookup that hangs ends at the time limit (timeout) or the signal (offline); nothing sent',
        !nx.ok && nx.error === 'offline' && !none.ok && none.error === 'offline' && hang !== 'hung' && !hang.ok && hang.error === 'timeout' && took < 3000
        && ab !== 'hung' && !ab.ok && ab.error === 'offline' && tookAb < 3000 && sent.length === 0,
        JSON.stringify({ nx, none, hang, took, ab, tookAb }));
    }
    {
      reset();
      const s = stub([PUB[1]]);
      const dest = path.join(dir, 'pa.bin');
      const ok = await downloadVerified('https://src.example/file', dest, { size: file.length, sha256: sha(file), idleTimeoutMs: 3000, userAgent: UA, publicOnly: { lookup: s.f } });
      const okPinned = ok.ok && fs.readFileSync(dest).equals(file) && s.calls() === 1 && sent.length === 1 && sent[0].pinned && JSON.stringify(handed) === '[["93.184.216.34"]]';
      reset();
      const bad = path.join(dir, 'pa-bad.bin');
      const no = await downloadVerified('https://src.example/file', bad, { size: file.length, sha256: sha(file), idleTimeoutMs: 3000, userAgent: UA, publicOnly: { lookup: stub([{ address: '192.168.1.10', family: 4 }]).f } });
      check('PA-download: downloadVerified takes the same option (pinned socket; a non-public answer is not_public, no .part, nothing sent)',
        okPinned && !no.ok && no.error === 'not_public' && !fs.existsSync(bad) && !fs.existsSync(bad + '.part') && sent.length === 0, JSON.stringify({ ok, okPinned, no, sent }));
    }
    {
      reset();
      const r = await fetchBounded('https://src.example/ok', o);
      check('PA-off-unchanged: without the option a call sets no lookup of its own (the system resolver, as before)', sent.length === 1 && !sent[0].pinned && !r.ok, JSON.stringify({ sent, r }));
    }
  } finally { httpsMod.request = real; }
}

async function main(): Promise<void> {
  const srvHttp = http.createServer(handler), srvHttps = https.createServer({ cert, key }, handler);
  const conns = new Set<Socket>();
  for (const s of [srvHttp, srvHttps]) { s.on('connection', c => { conns.add(c); c.on('close', () => conns.delete(c)); }); }
  await new Promise<void>(r => srvHttp.listen(0, '127.0.0.1', r));
  await new Promise<void>(r => srvHttps.listen(0, '127.0.0.1', r));
  httpPort = (srvHttp.address() as AddressInfo).port; httpsPort = (srvHttps.address() as AddressInfo).port;
  const H = (p: string) => `https://127.0.0.1:${httpsPort}${p}`, L = (p: string) => `http://127.0.0.1:${httpPort}${p}`;
  const o = { maxBytes: 1 << 20, timeoutMs: 5000, userAgent: UA, testCa: cert };

  try {
    const plain = await fetchBounded(L('/ok'), o);
    check('FB-https-only', !plain.ok && plain.error === 'bad_url', JSON.stringify(plain));
    const f = await fetchBounded('file:///etc/passwd', { ...o, allowLoopbackHttp: true });
    check('FB-file-refused', !f.ok && f.error === 'bad_url', JSON.stringify(f));
    const s = await fetchBounded(H('/ok'), o);
    check('FB-https-ok', s.ok && s.status === 200 && s.body.toString() === 'hello' && s.etag === '"e1"', JSON.stringify(s));
    seen.length = 0;
    await fetchBounded(H('/ok'), { ...o, query: '?size=128' });
    const sentQ = seen.map(x => x.url), n0 = seen.length;
    const badQ = await Promise.all(['?a=b c', '?x=%00', 'size=1', '?' + 'a'.repeat(70)].map(q => fetchBounded(H('/ok'), { ...o, query: q })));
    const inUrlQ = await fetchBounded(H('/ok?size=1'), o);
    check('FB-query: a fixed query goes on the path; a bad one, or a query in the url, is bad_url and nothing is sent', sentQ[0] === '/ok?size=128' && badQ.every(r => !r.ok && r.error === 'bad_url') && !inUrlQ.ok && inUrlQ.error === 'bad_url' && seen.length === n0, JSON.stringify({ sentQ, n: seen.length - n0 }));
    const noCa = await fetchBounded(H('/ok'), { ...o, testCa: undefined });
    check('FB-untrusted-cert-offline', !noCa.ok && noCa.error === 'offline', JSON.stringify(noCa));
    const lp = await fetchBounded(L('/ok'), { ...o, allowLoopbackHttp: true });
    check('FB-loopback-http-test', lp.ok && lp.status === 200, JSON.stringify(lp));
    const lan = await fetchBounded('http://10.0.0.1/', { ...o, allowLoopbackHttp: true });
    check('FB-lan-http-still-bad-url', !lan.ok && lan.error === 'bad_url', JSON.stringify(lan));
    check('FB-query-refused', (await fetchBounded(H('/ok?x=1'), o) as { error?: string }).error === 'bad_url');
    check('FB-credentials-refused', (await fetchBounded(`https://u:p@127.0.0.1:${httpsPort}/ok`, o) as { error?: string }).error === 'bad_url');
    check('FB-garbage-url', (await fetchBounded('not a url', o) as { error?: string }).error === 'bad_url');

    const cap = await fetchBounded(H('/big'), { ...o, maxBytes: 20000 });
    await new Promise(r => setTimeout(r, 200));
    check('FB-cap', !cap.ok && cap.error === 'too_large' && bigClosed, `${JSON.stringify(cap)} closed=${bigClosed}`);
    const cl = await fetchBounded(H('/file'), { ...o, maxBytes: 100 });
    check('FB-cap-content-length', !cl.ok && cl.error === 'too_large', JSON.stringify(cl));

    const rh = await fetchBounded(H('/redir-http'), o);
    check('FB-redirect-to-http-refused', !rh.ok && rh.error === 'bad_url', JSON.stringify(rh));
    const c3 = await fetchBounded(H('/chain/3'), o);
    check('FB-redirect-3-hops-ok', c3.ok && c3.status === 200 && c3.body.toString() === 'end', JSON.stringify(c3));
    const c4 = await fetchBounded(H('/chain/4'), o);
    check('FB-redirect-limit', !c4.ok && c4.error === 'http_status', JSON.stringify(c4));

    const rec = await fetchBounded(H('/redir-endless'), { ...o, timeoutMs: 3000 });
    await new Promise(r => setTimeout(r, 300));
    check('FB-redirect-body-bounded', rec.ok && rec.status === 200 && rec.body.toString() === 'hello' && redirClosed, `${JSON.stringify(rec)} closed=${redirClosed}`);
    const xo = await fetchBounded(H('/redir-other-origin'), o);
    check('FB-redirect-cross-origin-refused', !xo.ok && xo.error === 'bad_url', JSON.stringify(xo));
    const t1 = Date.now();
    const rs = await fetchBounded(H('/redir-slow'), { ...o, timeoutMs: 400 });
    check('FB-timeout-covers-redirects', !rs.ok && rs.error === 'timeout' && Date.now() - t1 < 3000, JSON.stringify(rs));
    {
      const saved = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
      const env = await fetchBounded(H('/ok'), { ...o, testCa: undefined });
      if (saved === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; else process.env.NODE_TLS_REJECT_UNAUTHORIZED = saved;
      check('FB-env-cannot-disable-tls', !env.ok && env.error === 'offline', JSON.stringify(env));
    }

    seen.length = 0;
    const et = await fetchBounded(H('/etag'), { ...o, etag: '"e1"' });
    check('FB-304', et.ok && et.status === 304 && seen[0]?.headers['if-none-match'] === '"e1"', JSON.stringify(et));
    const nf = await fetchBounded(H('/missing'), o);
    check('FB-http-status', !nf.ok && nf.error === 'http_status' && nf.status === 404, JSON.stringify(nf));
    const t0 = Date.now();
    const to = await fetchBounded(H('/slow'), { ...o, timeoutMs: 300 });
    check('FB-timeout', !to.ok && to.error === 'timeout' && Date.now() - t0 < 3000, JSON.stringify(to));
    const off = await fetchBounded('https://127.0.0.1:1/', o);
    check('FB-offline', !off.ok && off.error === 'offline', JSON.stringify(off));

    seen.length = 0;
    await fetchBounded(H('/ok'), o);
    const h = seen[0];
    check('FB-no-identifiers', !!h && !h.url.includes('?') && h.headers.cookie === undefined && h.headers['user-agent'] === UA && h.headers.authorization === undefined && h.headers.referer === undefined, JSON.stringify(h));

    // The opt-in gzip and Retry-After of fetchBounded. Without them a call sends and gets exactly what it did before.
    {
      seen.length = 0;
      const plain = await fetchBounded(H('/gz'), o);
      const plainHdr = seen[0]?.headers ?? {};
      check('FB-gzip-not-asked-unchanged: without the opt-in no Accept-Encoding goes out (the headers are host, user-agent, accept and connection only) and a gzip body comes back as sent, not inflated',
        plain.ok && plain.status === 200 && plain.body.equals(zlib.gzipSync(GZ_TEXT)) && plainHdr['accept-encoding'] === undefined
        && Object.keys(plainHdr).sort().join() === 'accept,connection,host,user-agent', JSON.stringify(plainHdr));
      seen.length = 0;
      const gz = await fetchBounded(H('/gz'), { ...o, gzip: { maxBytes: 1 << 20 } });
      check('FB-gzip: with the opt-in the request says Accept-Encoding: gzip and the body comes back inflated, with its ETag',
        gz.ok && gz.status === 200 && gz.body.toString() === GZ_TEXT && gz.etag === '"g1"' && seen[0]?.headers['accept-encoding'] === 'gzip', JSON.stringify(gz.ok && gz.status === 200 ? { n: gz.body.length } : gz));
      const id = await fetchBounded(H('/plain-json'), { ...o, gzip: { maxBytes: 1 << 20 } });
      const idCap = await fetchBounded(H('/plain-json'), { ...o, gzip: { maxBytes: GZ_TEXT.length - 1 } });
      check('FB-gzip-identity: an answer without Content-Encoding is the body as sent, held to the gzip cap as well', id.ok && id.status === 200 && id.body.toString() === GZ_TEXT
        && !idCap.ok && idCap.error === 'too_large', JSON.stringify([id.ok, idCap]));
      const exact = await fetchBounded(H('/gz'), { ...o, gzip: { maxBytes: GZ_TEXT.length } });
      const over = await fetchBounded(H('/gz'), { ...o, gzip: { maxBytes: GZ_TEXT.length - 1 } });
      const bomb = await fetchBounded(H('/gz-bomb'), { ...o, gzip: { maxBytes: 1 << 20 } });
      check('FB-gzip-cap: the inflated body is held to the gzip cap (exactly the cap passes, one byte under refuses, 4 MiB inflated from a few KiB is too_large)',
        exact.ok && !over.ok && over.error === 'too_large' && !bomb.ok && bomb.error === 'too_large', JSON.stringify([exact.ok, over, bomb]));
      const wire = await fetchBounded(H('/gz-bomb'), { ...o, maxBytes: 100, gzip: { maxBytes: 8 << 20 } });
      check('FB-gzip-wire-cap: the wire bytes are still held to maxBytes', !wire.ok && wire.error === 'too_large', JSON.stringify(wire));
      const broken = await fetchBounded(H('/gz-broken'), { ...o, gzip: { maxBytes: 1 << 20 } });
      const br = await fetchBounded(H('/br'), { ...o, gzip: { maxBytes: 1 << 20 } });
      check('FB-gzip-bad: a gzip body that does not inflate, or another Content-Encoding, is offline', !broken.ok && broken.error === 'offline' && !br.ok && br.error === 'offline', JSON.stringify([broken, br]));
      const asked = { ...o, noAnswer: true, gzip: { maxBytes: 1 << 20 } };
      const na = [await fetchBounded(H('/drop'), asked), await fetchBounded(H('/drop'), o), await fetchBounded(H('/cut'), asked), await fetchBounded(H('/redir-drop'), asked),
        await fetchBounded(H('/gz-broken'), asked), await fetchBounded(H('/br'), asked), await fetchBounded(H('/busy'), asked)].map(r => JSON.stringify(r)).join(' ');
      const off = '{"ok":false,"error":"offline"}';
      check('FB-no-answer: with noAnswer an offline failure says so when no answer arrived; a cut body, a redirect to a dead end, a body that cannot be read and a status do not, and without the opt-in nothing changes',
        na === ['{"ok":false,"error":"offline","noAnswer":true}', off, off, off, off, off, '{"ok":false,"error":"http_status","status":503}'].join(' '), na);
      const busy = await fetchBounded(H('/busy'), { ...o, retryAfter: true });
      const busyPlain = await fetchBounded(H('/busy'), o);
      check('FB-retry-after: with retryAfter a non-2xx answer hands back its Retry-After as data; without it the failure is { ok, error, status } as before',
        JSON.stringify(busy) === '{"ok":false,"error":"http_status","status":503,"retryAfter":"120"}' && JSON.stringify(busyPlain) === '{"ok":false,"error":"http_status","status":503}', JSON.stringify([busy, busyPlain]));
      // The Retry-After of a 200 or a 304 is never handed back (the Cloudflare edge drops it there, so the data API stopped sending it, v0.12.2),
      // whatever the call asks; the `date: true` opt-in (the hub table only) hands back the answer's Date on a 200 or a 304, nothing on a failure. Without either a call
      // gets exactly what it got before the `date` opt-in (the other callers of fetchBounded).
      const body = (r: Awaited<ReturnType<typeof fetchBounded>>): unknown => (r.ok && r.status === 200 ? { ...r, body: r.body.toString() } : r);
      const s = (r: Awaited<ReturnType<typeof fetchBounded>>): string => JSON.stringify(body(r));
      const got = {
        ra200: s(await fetchBounded(H('/soon'), { ...o, retryAfter: true })), ra304: s(await fetchBounded(H('/soon'), { ...o, retryAfter: true, etag: '"s1"' })),
        plain200: s(await fetchBounded(H('/soon'), o)), plain304: s(await fetchBounded(H('/soon'), { ...o, etag: '"s1"' })),
        date200: s(await fetchBounded(H('/soon'), { ...o, date: true })), date304: s(await fetchBounded(H('/soon'), { ...o, date: true, etag: '"s1"' })),
        both304: s(await fetchBounded(H('/soon'), { ...o, date: true, retryAfter: true, etag: '"s1"' })),
        noDate: s(await fetchBounded(H('/no-date'), { ...o, date: true })),
        busyDate: s(await fetchBounded(H('/busy'), { ...o, date: true })), busyBoth: s(await fetchBounded(H('/busy'), { ...o, date: true, retryAfter: true })),
      };
      const d = JSON.stringify(SOON_DATE);
      const want = {
        ra200: '{"ok":true,"status":200,"body":"table","etag":"\\"s1\\""}', ra304: '{"ok":true,"status":304}',
        plain200: '{"ok":true,"status":200,"body":"table","etag":"\\"s1\\""}', plain304: '{"ok":true,"status":304}',
        date200: `{"ok":true,"status":200,"body":"table","etag":"\\"s1\\"","date":${d}}`, date304: `{"ok":true,"status":304,"date":${d}}`, both304: `{"ok":true,"status":304,"date":${d}}`,
        noDate: '{"ok":true,"status":200,"body":"table","etag":"\\"n1\\""}',
        busyDate: '{"ok":false,"error":"http_status","status":503}', busyBoth: '{"ok":false,"error":"http_status","status":503,"retryAfter":"120"}',
      };
      check('FB-date-2xx (F1c round 3): retryAfter never hands back the Retry-After of a 200 or a 304; date hands back the Date of a 200 or a 304 (none when the answer has none, none on a failure); without either both are exactly what they were',
        JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got));

      // The gzip path under a stall (the fakeai `stallAfter`). The server sends the headers and half the gzip stream, or the whole stream
      // without ending the response, and then nothing: the call's time limit ends it as `timeout`, the inflater with it; it never hangs and never answers ok.
      const fake = await startFakeAi();
      try {
        const z = zlib.gzipSync(GZ_TEXT), cut = Math.floor(z.length / 2);
        const gzHeaders = { 'content-type': 'application/json', 'content-encoding': 'gzip' };
        fake.script('GET', '/gz-stall-mid', { status: 200, headers: gzHeaders, chunks: [z.subarray(0, cut), z.subarray(cut)], stallAfter: 1 });
        fake.script('GET', '/gz-stall-end', { status: 200, headers: gzHeaders, chunks: [z], stallAfter: 1 });
        const within = async <T>(p: Promise<T>, ms: number): Promise<T | 'hung'> => {
          let timer: NodeJS.Timeout | undefined;
          try { return await Promise.race([p, new Promise<'hung'>(r => { timer = setTimeout(() => r('hung'), ms); })]); } finally { clearTimeout(timer); }
        };
        const go = (p: string) => within(fetchBounded(`${fake.base}${p}`, { userAgent: UA, allowLoopbackHttp: true, maxBytes: 1 << 20, timeoutMs: 300, gzip: { maxBytes: 1 << 20 } }), 5000);
        const t1 = Date.now();
        const mid = await go('/gz-stall-mid');
        const end = await go('/gz-stall-end');
        const took = Date.now() - t1;
        const sent = fake.requests.filter(q => q.path.startsWith('/gz-stall')).map(q => q.headers['accept-encoding']);
        check('FB-gzip-stall (H2 review, Minor 3): a gzip answer that stalls mid-stream, or after the whole stream with no end, is timeout within the time limit (300 ms), never ok and never a hang',
          JSON.stringify(mid) === '{"ok":false,"error":"timeout"}' && JSON.stringify(end) === '{"ok":false,"error":"timeout"}' && took < 3000 && JSON.stringify(sent) === '["gzip","gzip"]',
          JSON.stringify({ mid, end, took, sent }));
      } finally { await fake.close(); }
    }

    // downloadVerified (plain loopback http: the signature takes no CA).
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-selftest-'));
    const d = { size: file.length, sha256: sha(file), idleTimeoutMs: 3000, userAgent: UA, allowLoopbackHttp: true };
    const dest = path.join(dir, 'ok.bin');
    const prog: number[] = [];
    const ok = await downloadVerified(L('/file'), dest, { ...d, onProgress: n => prog.push(n) });
    check('FB-download-ok', ok.ok && fs.readFileSync(dest).equals(file) && !fs.existsSync(dest + '.part'), JSON.stringify(ok));
    check('FB-progress', prog.length > 0 && prog.every((n, i) => i === 0 || n >= prog[i - 1]) && prog[prog.length - 1] === file.length, JSON.stringify(prog));
    {
      const dbig = path.join(dir, 'big.bin'), pr: number[] = [];
      const r = await downloadVerified(L('/bigfile'), dbig, { ...d, size: bigFile.length, sha256: sha(bigFile), onProgress: n => pr.push(n) });
      check('FB-progress-multichunk', r.ok && pr.length >= 4 && pr.every((n, i) => i === 0 || n > pr[i - 1]) && pr[pr.length - 1] === bigFile.length && fs.readFileSync(dbig).equals(bigFile), `${JSON.stringify(r)} chunks=${pr.length}`);
      const thrown = await downloadVerified(L('/file'), path.join(dir, 'thrown.bin'), { ...d, onProgress: () => { throw new Error('boom'); } });
      check('FB-onprogress-throw-contained', thrown.ok, JSON.stringify(thrown));
    }
    const bad = path.join(dir, 'bad.bin');
    const hm = await downloadVerified(L('/file'), bad, { ...d, sha256: '0'.repeat(64) });
    check('FB-hash-mismatch-deletes-part', !hm.ok && hm.error === 'hash_mismatch' && !fs.existsSync(bad) && !fs.existsSync(bad + '.part'), JSON.stringify(hm));
    const sm = await downloadVerified(L('/file'), bad, { ...d, size: file.length - 1 });
    check('FB-size-mismatch', !sm.ok && sm.error === 'size_mismatch' && !fs.existsSync(bad) && !fs.existsSync(bad + '.part'), JSON.stringify(sm));
    const sm2 = await downloadVerified(L('/file'), bad, { ...d, size: file.length + 1 });
    check('FB-size-mismatch-short', !sm2.ok && sm2.error === 'size_mismatch' && !fs.existsSync(bad + '.part'), JSON.stringify(sm2));
    const dh = await downloadVerified(H('/file'), bad, d);
    check('FB-download-https-only-no-ca-offline', !dh.ok && !fs.existsSync(bad + '.part'), JSON.stringify(dh));
    const dp = await downloadVerified('http://10.0.0.1/x', bad, d);
    check('FB-download-bad-url', !dp.ok && dp.error === 'bad_url', JSON.stringify(dp));
    const dm = await downloadVerified(L('/missing'), bad, d);
    check('FB-download-http-status', !dm.ok && dm.error === 'http_status', JSON.stringify(dm));
    const dd = await downloadVerified(L('/file'), path.join(dir, 'nodir', 'x.bin'), d);
    check('FB-download-disk', !dd.ok && dd.error === 'disk', JSON.stringify(dd));
    {
      // An abort (the updater stops at quit) ends the transfer at once and removes the .part: before the response, and mid-body.
      const ac = new AbortController(), t0 = Date.now();
      setTimeout(() => ac.abort(), 100);
      const a1 = await downloadVerified(L('/slow'), bad, { ...d, idleTimeoutMs: 10000, signal: ac.signal });
      const ac2 = new AbortController(), ab = path.join(dir, 'abort.bin');
      let partSeen = false;
      const a2 = await downloadVerified(L('/bigfile'), ab, { ...d, size: bigFile.length, sha256: sha(bigFile), idleTimeoutMs: 10000, signal: ac2.signal, onProgress: () => { partSeen = fs.existsSync(ab + '.part'); ac2.abort(); } });
      const a3 = await downloadVerified(L('/file'), ab, { ...d, signal: AbortSignal.abort() });
      check('FB-download-abort', !a1.ok && a1.error === 'offline' && Date.now() - t0 < 3000 && !fs.existsSync(bad + '.part') && partSeen && !a2.ok && a2.error === 'offline'
        && !fs.existsSync(ab) && !fs.existsSync(ab + '.part') && !a3.ok && !fs.existsSync(ab), JSON.stringify([a1, a2, a3, partSeen]));
    }
    {
      // fetchBounded takes the same signal: the request goes at once (its socket closes) and the call answers offline.
      const ac = new AbortController(), t0 = Date.now();
      setTimeout(() => ac.abort(), 100);
      const fa = await fetchBounded(H('/slow-abort'), { ...o, timeoutMs: 10000, signal: ac.signal });
      await new Promise(r => setTimeout(r, 200));
      const pre = await fetchBounded(H('/ok'), { ...o, signal: AbortSignal.abort() });
      check('FB-fetch-abort', !fa.ok && fa.error === 'offline' && Date.now() - t0 < 3000 && slowAbortClosed && !pre.ok && pre.error === 'offline', JSON.stringify([fa, pre, slowAbortClosed]));
    }
    {
      // On Windows a scanner may hold the fresh .part for a moment: its rename and its removal are retried on EBUSY, EPERM and
      // EACCES (busyPolicy.tries in all), then the download is `disk`. Elsewhere, and for any other error, there is no retry.
      const fpr = fs.promises as unknown as { rename: typeof fs.promises.rename; rm: typeof fs.promises.rm };
      const realRename = fpr.rename, realRm = fpr.rm;
      const saved = { ...busyPolicy };
      const waits: number[] = [];
      Object.assign(busyPolicy, { win32: true, tries: 4, sleep: async (ms: number) => { waits.push(ms); } });
      const failing = (code: string, times: number, real: (...a: never[]) => Promise<unknown>) => {
        let n = 0;
        return Object.assign(async (...a: never[]) => { n++; if (n <= times) throw Object.assign(new Error(`${code} x`), { code }); return real(...a); }, { calls: () => n });
      };
      try {
        const r1 = failing('EBUSY', 2, realRename as never);
        fpr.rename = r1 as unknown as typeof fpr.rename;
        const ok1 = await downloadVerified(L('/file'), path.join(dir, 'busy1.bin'), d);
        const okRetry = ok1.ok && r1.calls() === 3 && fs.existsSync(path.join(dir, 'busy1.bin')) && waits.length === 2;
        const r2 = failing('EPERM', 99, realRename as never);
        fpr.rename = r2 as unknown as typeof fpr.rename;
        const ok2 = await downloadVerified(L('/file'), path.join(dir, 'busy2.bin'), d);
        const okGiveUp = !ok2.ok && ok2.error === 'disk' && r2.calls() === 4 && !fs.existsSync(path.join(dir, 'busy2.bin.part'));
        const r3 = failing('ENOSPC', 99, realRename as never);
        fpr.rename = r3 as unknown as typeof fpr.rename;
        const ok3 = await downloadVerified(L('/file'), path.join(dir, 'busy3.bin'), d);
        const okOther = !ok3.ok && ok3.error === 'disk' && r3.calls() === 1;
        fpr.rename = realRename;
        Object.assign(busyPolicy, { win32: false });
        const r4 = failing('EBUSY', 99, realRename as never);
        fpr.rename = r4 as unknown as typeof fpr.rename;
        const ok4 = await downloadVerified(L('/file'), path.join(dir, 'busy4.bin'), d);
        const okNotWin = !ok4.ok && ok4.error === 'disk' && r4.calls() === 1;
        fpr.rename = realRename;
        check('FB-busy-retry', okRetry && okGiveUp && okOther && okNotWin, JSON.stringify({ okRetry, okGiveUp, okOther, okNotWin, calls: [r1.calls(), r2.calls(), r3.calls(), r4.calls()], waits }));
        // The removal of a failed .part is retried the same way (a hash mismatch, while a scanner holds the file): the removal before the
        // open succeeds (call 1), the one after the mismatch fails twice (calls 2-3) and then goes (call 4).
        Object.assign(busyPolicy, { win32: true });
        let rmCalls = 0;
        fpr.rm = (async (...a: Parameters<typeof realRm>) => { rmCalls++; if (rmCalls === 2 || rmCalls === 3) throw Object.assign(new Error('EACCES x'), { code: 'EACCES' }); return realRm(...a); }) as typeof fpr.rm;
        const hm = await downloadVerified(L('/file'), path.join(dir, 'busy5.bin'), { ...d, sha256: '0'.repeat(64) });
        check('FB-busy-retry-part-removal', !hm.ok && hm.error === 'hash_mismatch' && rmCalls === 4 && !fs.existsSync(path.join(dir, 'busy5.bin.part')), JSON.stringify({ hm, rmCalls }));
        // The product's window (its own tries, not the 4 set above) covers a virus scan of a fresh installer: waits double from
        // 50 ms up to 2 s each, about 9 s in all and never more than 10 s, then `disk`.
        Object.assign(busyPolicy, { win32: true, tries: saved.tries });
        waits.length = 0;
        fpr.rm = realRm;
        const r6 = failing('EBUSY', 999, realRename as never);
        fpr.rename = r6 as unknown as typeof fpr.rename;
        const ok6 = await downloadVerified(L('/file'), path.join(dir, 'busy6.bin'), d);
        fpr.rename = realRename;
        const total = waits.reduce((a, b) => a + b, 0);
        check('FB-busy-retry-window', !ok6.ok && ok6.error === 'disk' && r6.calls() === saved.tries && waits.length === saved.tries - 1 && total >= 8000 && total <= 10000
          && Math.max(...waits) <= 2000 && waits[0] === 50 && waits.every((w, i) => i === 0 || w >= waits[i - 1]), JSON.stringify({ calls: r6.calls(), waits, total }));
      } finally { fpr.rename = realRename; fpr.rm = realRm; Object.assign(busyPolicy, saved); }
    }
    const ds = await downloadVerified(L('/slow'), bad, { ...d, idleTimeoutMs: 300 });
    check('FB-download-idle-timeout', !ds.ok && ds.error === 'timeout' && !fs.existsSync(bad + '.part'), JSON.stringify(ds));
    {
      // The async writes honour short counts, and a handle that lies about its writes is caught by the size check before the rename.
      const real = fsp.open;
      let zeroCalls = 0;
      const wrap = (mode: 'short' | 'zero' | 'lie') => {
        fsp.open = (async (...a: Parameters<typeof real>) => {
          const fh = await real(...a);
          const w = fh.write.bind(fh) as (...x: unknown[]) => Promise<{ bytesWritten: number }>;
          (fh as unknown as { write: unknown }).write = async (buf: Buffer, off: number, len: number) => {
            if (mode === 'short') return w(buf, off, Math.min(len, 7));
            if (mode === 'zero') {
              // Counted: a loop that retries a zero count would spin forever, so the 2nd call fails the run instead.
              if (++zeroCalls > 1) throw new Error('zero-count write retried');
              return { bytesWritten: 0, buffer: buf };
            }
            const r = await w(buf, off, Math.max(0, len - 1)); // wrote one byte less, claims all
            return { bytesWritten: len, buffer: r && buf };
          };
          return fh;
        }) as typeof real;
      };
      try {
        wrap('short');
        const ss = path.join(dir, 'short.bin');
        const rs2 = await downloadVerified(L('/file'), ss, d);
        check('FB-short-write-completed', rs2.ok && fs.readFileSync(ss).equals(file) && !fs.existsSync(ss + '.part'), JSON.stringify(rs2));
        wrap('zero');
        const rz = await downloadVerified(L('/file'), path.join(dir, 'zero.bin'), d);
        check('FB-zero-write-disk', zeroCalls === 1 && !rz.ok && rz.error === 'disk' && !fs.existsSync(path.join(dir, 'zero.bin')) && !fs.existsSync(path.join(dir, 'zero.bin.part')), JSON.stringify(rz));
        wrap('lie');
        const rl = await downloadVerified(L('/file'), path.join(dir, 'lie.bin'), d);
        check('FB-short-write-disk', !rl.ok && rl.error === 'disk' && !fs.existsSync(path.join(dir, 'lie.bin')) && !fs.existsSync(path.join(dir, 'lie.bin.part')), JSON.stringify(rl));
      } finally { fsp.open = real; }
      if (trySymlink(path.join(dir, 'victim'), path.join(dir, 'link.bin.part'), 'FB-stale-part-and-symlink-replaced')) {
        const rp = await downloadVerified(L('/file'), path.join(dir, 'link.bin'), d);
        check('FB-stale-part-and-symlink-replaced', rp.ok && !fs.existsSync(path.join(dir, 'victim')) && fs.readFileSync(path.join(dir, 'link.bin')).equals(file), JSON.stringify(rp));
      }
    }
    await publicChecks(dir);
    fs.rmSync(dir, { recursive: true, force: true });

    await streamChecks(conns);
  } finally {
    for (const c of conns) c.destroy();
    srvHttp.close(); srvHttps.close();
  }
  suite.end();
  process.exit();
}
void main();
