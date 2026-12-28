// A fake release server for the updater's and the marketplace's tests (selftest-updater.ts, selftest-market-index.ts, the `updater` test
// mode). Test only: nothing ships it.
//   node test/fake-release/server.mjs        (or Electron with ELECTRON_RUN_AS_NODE=1)
// - Binds 127.0.0.1 on a free port (or FAKE_RELEASE_PORT, so that a restarted server keeps the address a cached index was made for) and prints one line: `FAKE_RELEASE <port> <token>`. It ends when its stdin closes (the test that
//   started it is gone) or on a termination signal, so it never outlives its test.
// - Serves /desktop/stable/latest.json, its .minisig and the files under /desktop/ the scenario names. It signs with the committed TEST
//   keys only (test/keys/test-release.key, test-index.key; each checked against its .pub before use). No product key exists on a
//   development machine, and this script has no way to be given another key.
// - The plugin index under /v1/, from `scenario.index`:
//     { head?: {...}, headRaw?: <base64>, catalog?: {...}, catalogRaw?: <base64>, catalogMode?, catalogStatus?, signWith?: 'index' |
//       'release' | 'garbage', comment?, etag?, headStatus?, sigStatus?, headHold?, archives?: { <name>: <file spec> }, shots?: { <name>: <file spec> } }
//   /v1/index.json is the head: `head` as JSON (its `catalog` filled in with the served catalog's URL, SHA-256 and size when absent) or
//   `headRaw`; with `etag` it carries that ETag, and a request whose If-None-Match equals it gets 304 and no body. With `headHold` a head
//   request waits, unanswered, until a scenario without it is set: it is then answered from that scenario.
//   /v1/index.json.minisig signs the head with the TEST index key (`signWith: 'release'`: the TEST release key), with the comment
//   `comment` or `eve-cyno-index v1 <head.generated>`. /v1/catalog/<sha256>.json serves the catalog under its own SHA-256 only
//   (`catalogMode` 'wrong' flips its first byte; the other file modes work too). /v1/archives/<name> serves `archives[name]`; /v1/shots/<name> serves `shots[name]` the same way
//   (the marketplace screenshots: the name is `<sha256>.<png|webp>`; the file modes work too; any other name is 404).
//   The URLs it fills into a head are http://127.0.0.1:<port>/v1/..., the prefix a test build's index client uses.
// - Private plugin sources: `scenario.sources = { <name>: <the same shape as scenario.index> }` serves each one under /src/<name>/
//   (index.json, index.json.minisig, catalog/<sha256>.json, archives/<file>); the URLs in its head start with http://127.0.0.1:<port>/src/<name>/,
//   the prefix its client pins. It signs with a key of its own, made when first asked for (a throwaway ed25519 key kept in memory; nothing is
//   written, no real key can be given): GET /__control/source-key/<name> returns {line}, the public key line to paste into the Add dialog.
//   `signWith` there: 'own' (default), 'other' (the key of <name>-other, a key the source does not serve), 'index', 'release', 'garbage'.
// - POST /__control (header X-Control-Token: <token>) sets the scenario; GET /__control/log returns the requests seen since the last
//   POST /__control/clear. Control requests are not logged. Only the process that started the server knows the token.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
// The host's own BLAKE2b (Electron's BoringSSL has none): the build (dist/) exists whenever a test runs.
const { blake2b512 } = require(path.join(here, '..', '..', 'dist', 'blake2b.js'));
const keysDir = path.join(here, '..', 'keys');

/** A committed minisign test secret (54 header bytes, key id, 64-byte secret = seed || public key), checked against its .pub file. */
function testKey(name) {
  const body = Buffer.from(fs.readFileSync(path.join(keysDir, `${name}.key`), 'utf8').split(/\r?\n/)[1], 'base64');
  const id = body.subarray(54, 62), seed = body.subarray(62, 94), pub = body.subarray(94, 126);
  const pubLine = fs.readFileSync(path.join(keysDir, `${name}.pub`), 'utf8').split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('untrusted comment:'))[0];
  const pubBytes = Buffer.from(pubLine, 'base64');
  if (!pubBytes.subarray(2, 10).equals(id) || !pubBytes.subarray(10, 42).equals(pub)) throw new Error(`${name}: the secret does not match its .pub`);
  const priv = crypto.createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', d: seed.toString('base64url'), x: pub.toString('base64url') }, format: 'jwk' });
  return { id, priv };
}
const KEYS = { release: testKey('test-release'), index: testKey('test-index') };

function sign(data, key, trusted) {
  const sig = crypto.sign(null, blake2b512(data), key.priv);
  const global = crypto.sign(null, Buffer.concat([sig, Buffer.from(trusted, 'utf8')]), key.priv);
  return ['untrusted comment: signature from the fake release server (test key)', Buffer.concat([Buffer.from('ED'), key.id, sig]).toString('base64'),
    `trusted comment: ${trusted}`, global.toString('base64'), ''].join('\n');
}

/** A throwaway minisign key made in this run, per name: the public line is what the Add dialog is given. Memory only. */
const srcKeys = new Map();
function srcKey(name) {
  let k = srcKeys.get(name);
  if (!k) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const id = crypto.randomBytes(8);
    const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
    k = { id, priv: privateKey, line: Buffer.concat([Buffer.from('Ed', 'latin1'), id, pub]).toString('base64') };
    srcKeys.set(name, k);
  }
  return k;
}

const token = crypto.randomBytes(16).toString('hex');
let scenario = {};
let seen = [];
let heldHeads = []; // head requests waiting while `index.headHold` is set
/** Answers the held head requests from the scenario now set, once it no longer holds them. */
function releaseHeads() {
  if (scenario.index?.headHold) return;
  const held = heldHeads;
  heldHeads = [];
  for (const { req, res } of held) if (!res.destroyed && !serveIndex(req, res, '/v1/index.json')) { res.writeHead(404); res.end(); }
}

const manifestBytes = () => {
  if (typeof scenario.manifestRaw === 'string') return Buffer.from(scenario.manifestRaw, 'base64');
  return Buffer.from(JSON.stringify(scenario.manifest ?? {}), 'utf8');
};
const commentOf = () => {
  if (typeof scenario.comment === 'string') return scenario.comment;
  const m = scenario.manifest ?? {};
  return `eve-cyno-desktop release ${m.channel ?? 'stable'} ${m.version ?? '0.0.0'}`;
};

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
/** The /v1/ objects of the scenario's index, made per request: the catalog bytes, the head bytes and the head's trusted comment. */
function indexObjects(ix, base) {
  if (!ix || typeof ix !== 'object') return null;
  const catalog = typeof ix.catalogRaw === 'string' ? Buffer.from(ix.catalogRaw, 'base64') : Buffer.from(JSON.stringify(ix.catalog ?? {}), 'utf8');
  const catSha = sha256(catalog);
  let head, generated = '';
  if (typeof ix.headRaw === 'string') {
    head = Buffer.from(ix.headRaw, 'base64');
    try { generated = String(JSON.parse(head.toString('utf8')).generated ?? ''); } catch { /* a broken head: the comment names no time */ }
  } else {
    const h = { ...(ix.head ?? {}) };
    if (h.catalog === undefined) h.catalog = { url: `http://127.0.0.1:${server.address().port}${base}catalog/${catSha}.json`, sha256: catSha, size: catalog.length };
    head = Buffer.from(JSON.stringify(h), 'utf8');
    generated = String(h.generated ?? '');
  }
  return { ix, catalog, catSha, head, comment: typeof ix.comment === 'string' ? ix.comment : `eve-cyno-index v1 ${generated}` };
}
/** Answers a /v1/ request from the scenario's index; false when it names nothing there. */
function serveIndex(req, res, p, ix = scenario.index, base = '/v1/', src = null) {
  const o = indexObjects(ix, base);
  if (!o) return false;
  if (p === `${base}index.json`) {
    if (ix.headHold && src === null) { heldHeads.push({ req, res }); return true; }
    if (ix.headStatus) { res.writeHead(ix.headStatus); res.end(); return true; }
    const etag = typeof ix.etag === 'string' ? { ETag: ix.etag } : {};
    if (ix.etag && req.headers['if-none-match'] === ix.etag) { res.writeHead(304, etag); res.end(); return true; }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': o.head.length, ...etag }); res.end(o.head); return true;
  }
  if (p === `${base}index.json.minisig`) {
    if (ix.sigStatus) { res.writeHead(ix.sigStatus); res.end(); return true; }
    const key = src === null ? (ix.signWith === 'release' ? KEYS.release : KEYS.index)
      : ix.signWith === 'release' ? KEYS.release : ix.signWith === 'index' ? KEYS.index : ix.signWith === 'other' ? srcKey(`${src}-other`) : srcKey(src);
    const text = ix.signWith === 'garbage' ? 'not a signature\n' : sign(o.head, key, o.comment);
    res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end(text); return true;
  }
  if (p === `${base}catalog/${o.catSha}.json`) {
    serveFile(req, res, { data: o.catalog.toString('base64'), mode: ix.catalogMode, status: ix.catalogStatus });
    return true;
  }
  const name = p.startsWith(`${base}archives/`) ? p.slice(`${base}archives/`.length) : null;
  if (name !== null && ix.archives && typeof ix.archives === 'object' && Object.hasOwn(ix.archives, name)) { serveFile(req, res, ix.archives[name]); return true; }
  const shot = p.startsWith(`${base}shots/`) ? p.slice(`${base}shots/`.length) : null;
  if (shot !== null && ix.shots && typeof ix.shots === 'object' && Object.hasOwn(ix.shots, shot)) { serveFile(req, res, ix.shots[shot]); return true; }
  return false;
}

function serveFile(req, res, spec) {
  const data = Buffer.from(spec.data ?? '', 'base64');
  if (spec.status) { res.writeHead(spec.status); res.end(); return; }
  if (spec.redirect) { res.writeHead(302, { Location: spec.redirect }); res.end(); return; }
  const mode = spec.mode ?? 'ok';
  if (mode === 'wrong') { const w = Buffer.from(data); if (w.length) w[0] ^= 0xff; res.writeHead(200, { 'Content-Length': w.length }); res.end(w); return; }
  if (mode === 'grow') { res.writeHead(200); res.end(Buffer.concat([data, Buffer.alloc(4096, 7)])); return; } // no Content-Length: more than declared
  if (mode === 'truncate') { res.writeHead(200, { 'Content-Length': data.length }); res.write(data.subarray(0, data.length >> 1), () => req.socket.destroy()); return; }
  if (mode === 'stall') { res.writeHead(200, { 'Content-Length': data.length }); res.write(data.subarray(0, Math.min(65536, data.length >> 1))); return; } // holds the rest until the client goes
  if (mode === 'slow') {
    res.writeHead(200, { 'Content-Length': data.length });
    let off = 0;
    const t = setInterval(() => {
      if (res.destroyed) { clearInterval(t); return; }
      res.write(data.subarray(off, off + 16384)); off += 16384;
      if (off >= data.length) { clearInterval(t); res.end(); }
    }, 15);
    res.on('close', () => clearInterval(t));
    return;
  }
  res.writeHead(200, { 'Content-Length': data.length });
  res.end(data);
}

const server = http.createServer((req, res) => {
  const raw = req.url ?? '/';
  const q = raw.indexOf('?');
  const p = q < 0 ? raw : raw.slice(0, q);
  if (p === '/__control' || p.startsWith('/__control/')) {
    if (req.headers['x-control-token'] !== token) { res.writeHead(403); res.end(); return; }
    if (req.method === 'GET' && p === '/__control/log') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(seen)); return; }
    if (req.method === 'GET' && p.startsWith('/__control/source-key/')) {
      const k = srcKey(decodeURIComponent(p.slice('/__control/source-key/'.length)));
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ line: k.line })); return;
    }
    if (req.method === 'POST' && p === '/__control/clear') { seen = []; res.writeHead(204); res.end(); return; }
    if (req.method === 'POST' && p === '/__control') {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        try { scenario = JSON.parse(Buffer.concat(chunks).toString('utf8')); res.writeHead(204); res.end(); releaseHeads(); }
        catch { res.writeHead(400); res.end(); }
      });
      return;
    }
    res.writeHead(404); res.end(); return;
  }
  seen.push({ method: req.method, path: p, query: q >= 0, ua: req.headers['user-agent'] ?? null, cookie: req.headers.cookie !== undefined,
    authorization: req.headers.authorization !== undefined, referer: req.headers.referer !== undefined, host: req.headers.host ?? null,
    ifNoneMatch: req.headers['if-none-match'] ?? null });
  if (req.method !== 'GET') { res.writeHead(405); res.end(); return; }
  if (p === '/desktop/stable/latest.json') {
    if (scenario.manifestStatus) { res.writeHead(scenario.manifestStatus); res.end(); return; }
    if (scenario.manifestStall) { // headers, then nothing: the client must end the call; its socket closing is logged
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.write('{');
      req.socket.once('close', () => seen.push({ event: 'closed', path: p }));
      return;
    }
    if (scenario.manifestRedirect) { res.writeHead(302, { Location: scenario.manifestRedirect }); res.end(); return; }
    let body = manifestBytes();
    if (scenario.tamper) body = Buffer.concat([body, Buffer.from(' ')]); // the signature below covers the bytes before this change
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length }); res.end(body); return;
  }
  if (p === '/desktop/stable/latest.json.minisig') {
    if (scenario.sigStatus) { res.writeHead(scenario.sigStatus); res.end(); return; }
    const key = scenario.sign === 'index' ? KEYS.index : KEYS.release;
    const text = scenario.sign === 'garbage' ? 'not a signature\n' : sign(manifestBytes(), key, commentOf());
    res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end(text); return;
  }
  if (p.startsWith('/v1/') && serveIndex(req, res, p)) return;
  const sm = /^\/src\/([a-z0-9-]+)\//.exec(p);
  if (sm && scenario.sources && Object.hasOwn(scenario.sources, sm[1]) && serveIndex(req, res, p, scenario.sources[sm[1]], sm[0], sm[1])) return;
  const spec = scenario.files?.[p];
  if (spec) { serveFile(req, res, spec); return; }
  res.writeHead(404); res.end();
});

const conns = new Set();
server.on('connection', c => { conns.add(c); c.on('close', () => conns.delete(c)); });
const quit = () => { for (const c of conns) c.destroy(); server.close(); process.exit(0); };
server.listen(Number(process.env.FAKE_RELEASE_PORT) || 0, '127.0.0.1', () => { console.log(`FAKE_RELEASE ${server.address().port} ${token}`); });
process.stdin.on('end', quit);
process.stdin.on('close', quit);
process.stdin.resume();
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, quit);
