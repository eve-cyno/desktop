// Fake EVE SSO and fake ESI for the end-to-end tests: one HTTP server on 127.0.0.1, Node built-ins only.
//   node tools/fake-sso/server.mjs [--port=<n>]      (0, the default: a free port)
// Prints `FAKE_SSO_READY <port>` once it listens, and nothing else on a good run: never a token, a code, a name or an id.
// SIGTERM and SIGINT stop it (exit 0).
//
// SSO: the metadata document names the production issuer and authorization_endpoint (the host's authorize-URL check,
// stays strict; the test's browser stub swaps this origin in) and this server's own token and JWKS endpoints. The authorize step
// signs in the pilot `next` names and redirects to the loopback callback; the token endpoint checks PKCE (S256) and rotates
// refresh tokens (a spent one answers invalid_grant). Access tokens are RS256 JWTs with iss login.eveonline.com; refresh tokens
// and codes start with FAKE-TOKEN-, which test.sh's no-fake-tokens step looks for in every log of the run.
// ESI: /status/, /characters/{id}/location/ and /characters/{id}/online/ (with or without the trailing slash; the Bearer token's
// sub must name {id} and its scp hold the route's scope), with Date, Expires (Date + expiresIn), ETag and 304 on If-None-Match.
// Control: POST /__control {next?, accessTtl?: <1..1199 s lifetime of the access tokens issued from now on>, revoke?: [<pilot ids whose refresh tokens answer invalid_grant: a revoked sign-in>], expiresIn?, delay?: {path, ms} | [{path, ms}, ...] | null, fail?: {path, status, times?} | null, move?: {id, system}}
// and GET /__stats (per path: requests, ok, notModified, ifNoneMatch, inFlightMax, closedEarly, failed). `fail` answers an ESI route with an error status
// (401, 403, 420, 429, 500 or 503; `times` answers, default until cleared); `move` sets a pilot's solar system. See README.md.
import { createHash, generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto';
import { createServer } from 'node:http';

const arg = (name, dflt) => (process.argv.find(a => a.startsWith(`--${name}=`)) ?? `--${name}=${dflt}`).split('=').slice(1).join('=');
const PORT = Number(arg('port', '0'));

// The fake's pilots: fixtures, no real account. The names are the ones test.sh's no-names step and host/src/nameguard.ts look for.
const PILOTS = new Map([
  [90000101, { name: 'Pilot One', owner: 'fake-owner-hash-1', system: 30000142 }],
  [90000102, { name: 'Ąśka Test', owner: 'fake-owner-hash-2', system: 30002187 }],
]);
// Fit manager fixtures: three invented pilots with skills and implants, served on /characters/{id}/skills, /implants and /clones.
// They sign in through the same authorize step as the two above (control `next`). No real account, no real player data.
//   90000201 Alpha Fixture: the active level is below the trained one (an Alpha clone): Caldari Frigate trained V, active IV, so it cannot fly the Hawk
//   90000202 Beta Fixture:  an expert system: Assault Frigates is trained 0 and active I, so it can fly the Hawk only while the system lasts
//   90000203 Gamma Fixture: plain, active equals trained, enough for the Hawk
// The base set is every skill the Hawk of the Fit manager's GUI check needs (the engine's requiredSkills of the hull and its modules, SDE 3682781), at V so the fit stays inside CPU and PG.
const HAWK_SKILLS = [3330, 3327, 3413, 3392, 3318, 3300, 3425, 3402, 3450, 3449, 3435, 3426, 3319, 20209, 3320].map(id => [id, 5]).concat([[12095, 1]]); // all V but Assault Frigates I, the Hawk's own skill
const skillRow = (id, active, trained = active) => ({ skill_id: id, active_skill_level: active, trained_skill_level: trained, skillpoints_in_skill: 256000 * trained + 1000 + (id % 997) });
const skillSet = (change) => {
  const skills = HAWK_SKILLS.map(([id, lv]) => change(id, lv) ?? skillRow(id, lv));
  return { skills, total_sp: skills.reduce((n, k) => n + k.skillpoints_in_skill, 0), unallocated_sp: 0 };
};
const SKILL_PILOTS = new Map([
  [90000201, { name: 'Alpha Fixture', owner: 'fake-owner-hash-201', skills: skillSet((id, lv) => id === 3330 ? skillRow(id, 4, 5) : id === 12095 ? skillRow(id, 1, 3) : null), implants: [] }],
  [90000202, { name: 'Beta Fixture', owner: 'fake-owner-hash-202', skills: skillSet((id, lv) => id === 12095 ? skillRow(id, 1, 0) : null), implants: [] }],
  // Gamma Fixture also has jump clones (implant sets): the active clone has one implant, 10209 Memory Augmentation - Improved (slot 2, a skill training attribute: no stat of a fit changes), so every number of the existing checks stays as it was; the privacy walk searches the disk and the page storage for it. The clone carries the location fields ESI sends
  // (the plugin must drop them); 27105 is Zainou 'Gnome' Shield Management SM-701, 10208 Memory Augmentation - Standard, 10221 Cybernetic Subprocessor - Standard (real type ids of the SDE).
  [90000203, { name: 'Gamma Fixture', owner: 'fake-owner-hash-203', skills: skillSet(() => null), implants: [10209], clones: {
    home_location: { location_id: 60003760, location_type: 'station' },
    jump_clones: [
      { jump_clone_id: 9100001, name: 'FMR tank', location_id: 60003760, location_type: 'station', implants: [27105, 10208, 10221] },
      { jump_clone_id: 9100002, location_id: 1000000000001, location_type: 'structure', implants: [] },
      // FMR-implants (placeFloat, live pane): ten implants, one per slot (Low-grade Snake Alpha..Omega 33959-33964, then DN-701, DS-801, DR-901, DD-1001), an invented name
      { jump_clone_id: 9100003, name: 'FMR ten', location_id: 60003760, location_type: 'station', implants: [33959, 33960, 33963, 33961, 33962, 33964, 54534, 54537, 54540, 54543] },
    ],
    last_clone_jump_date: '2026-10-01T10:00:00Z', last_station_change_date: '2026-09-01T10:00:00Z',
  } }],
  // Plain pilots: A-D for the Industry owner-eye shots (EVECYNO_EYE_PARTS=owner4 of host/src/testmode-industry-eye.ts), E-S (up to 90000222) for the
  // Industry eye steps, which open a world with 22 pilots (host/src/testmode-industry-world.ts).
  ...Array.from('ABCDEFGHIJKLMNOPQRS', (n, i) => [90000204 + i, { name: `Pilot ${n}`, owner: `fake-owner-hash-${204 + i}`, skills: skillSet(() => null), implants: [] }]),
]);
for (const [id, p] of SKILL_PILOTS) PILOTS.set(id, { name: p.name, owner: p.owner, system: 30000142 });
const SKILL_ROUTE_SCOPE = { skills: 'esi-skills.read_skills.v1', implants: 'esi-clones.read_implants.v1', clones: 'esi-clones.read_clones.v1' };
const ROUTE_SCOPE = { location: 'esi-location.read_location.v1', online: 'esi-location.read_online.v1' };
const ACCESS_LIFETIME_S = 1199; // as the EVE SSO

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
// The access tokens' header is fixed: {"alg":"RS256","kid":"fake-sso-1","typ":"JWT"}, so every one of them starts with the
// base64url segment eyJhbGciOiJSUzI1NiIsImtpZCI6ImZha2Utc3NvLTEiLCJ0eXAiOiJKV1QifQ, which the runners' no-fake-tokens step looks
// for (the FAKE-TOKEN- in a token's jti is base64url-encoded, out of a plain scan's sight). Change them together.
const KID = 'fake-sso-1';
const b64u = b => Buffer.from(b).toString('base64url');
const secret = kind => `FAKE-TOKEN-${kind}-${randomBytes(18).toString('hex')}`;

const state = { next: 90000101, expiresIn: 60, delays: new Map(), fail: null, accessTtl: ACCESS_LIFETIME_S, revoked: new Set() }; // fail: { path, status, left } // delays: path -> ms
const codes = new Map();    // code -> { challenge, clientId, redirectUri, scopes, charId }
const refreshes = new Map(); // refresh token -> { charId, clientId, scopes, spent }
const stats = new Map();    // path -> counters

const statsOf = p => {
  let s = stats.get(p);
  if (!s) stats.set(p, (s = { requests: 0, ok: 0, notModified: 0, ifNoneMatch: 0, inFlight: 0, inFlightMax: 0, closedEarly: 0, failed: 0 }));
  return s;
};

const jwt = (charId, clientId, scopes) => {
  const p = PILOTS.get(charId);
  const now = Math.floor(Date.now() / 1000);
  const head = b64u(JSON.stringify({ alg: 'RS256', kid: KID, typ: 'JWT' }));
  const body = b64u(JSON.stringify({
    scp: scopes, jti: secret('A'), kid: KID, sub: `CHARACTER:EVE:${charId}`, azp: clientId, tenant: 'tranquility', tier: 'live',
    region: 'world', aud: [clientId, 'EVE Online'], name: p.name, owner: p.owner, exp: now + state.accessTtl, iat: now, iss: 'login.eveonline.com',
  }));
  return `${head}.${body}.${b64u(sign('sha256', Buffer.from(`${head}.${body}`), privateKey))}`;
};

// The claims of an access token this server signed and that has not expired, or null.
const claimsOf = raw => {
  const parts = String(raw ?? '').split('.');
  if (parts.length !== 3) return null;
  try {
    if (!verify('sha256', Buffer.from(`${parts[0]}.${parts[1]}`), publicKey, Buffer.from(parts[2], 'base64url'))) return null;
    const c = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return typeof c.exp === 'number' && c.exp > Date.now() / 1000 && c.iss === 'login.eveonline.com' ? c : null;
  } catch { return null; }
};

const send = (res, status, body, headers = {}) => {
  const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(text);
};
const readBody = req => new Promise((resolve, reject) => {
  const chunks = [];
  let n = 0;
  req.on('data', c => { n += c.length; if (n > 65536) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
  req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  req.on('error', reject);
});
const tokenError = (res, error) => send(res, 400, { error, error_description: error });

const issue = (res, charId, clientId, scopes, keep) => {
  const rt = secret('R');
  refreshes.set(rt, { charId, clientId, scopes: keep ?? scopes, spent: false });
  send(res, 200, { access_token: jwt(charId, clientId, scopes), expires_in: state.accessTtl, token_type: 'Bearer', refresh_token: rt });
};

async function token(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'method' });
  const f = new URLSearchParams(await readBody(req));
  const clientId = f.get('client_id') ?? '';
  if (f.get('grant_type') === 'authorization_code') {
    const c = codes.get(f.get('code') ?? '');
    codes.delete(f.get('code') ?? ''); // a code is good once
    if (!c || c.clientId !== clientId) return tokenError(res, 'invalid_grant');
    if (createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') !== c.challenge) return tokenError(res, 'invalid_grant');
    return issue(res, c.charId, clientId, c.scopes);
  }
  if (f.get('grant_type') === 'refresh_token') {
    const r = refreshes.get(f.get('refresh_token') ?? '');
    if (!r || r.spent || r.clientId !== clientId || state.revoked.has(r.charId)) return tokenError(res, 'invalid_grant');
    const want = (f.get('scope') ?? '').split(' ').filter(Boolean);
    if (want.some(s => !r.scopes.includes(s))) return tokenError(res, 'invalid_scope');
    r.spent = true; // rotated: the token sent is spent once this answer is sent
    return issue(res, r.charId, clientId, want.length > 0 ? want : r.scopes, r.scopes);
  }
  return tokenError(res, 'unsupported_grant_type');
}

function authorize(url, res) {
  const q = url.searchParams;
  const redirect = q.get('redirect_uri') ?? '';
  let cb;
  try { cb = new URL(redirect); } catch { return send(res, 400, { error: 'invalid_request' }); }
  if (q.get('response_type') !== 'code' || q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge') || !q.get('state') ||
    !q.get('client_id') || cb.protocol !== 'http:' || cb.hostname !== 'localhost' || cb.pathname !== '/callback') {
    return send(res, 400, { error: 'invalid_request' });
  }
  const code = secret('C');
  codes.set(code, { challenge: q.get('code_challenge'), clientId: q.get('client_id'), redirectUri: redirect, scopes: (q.get('scope') ?? '').split(' ').filter(Boolean), charId: state.next });
  cb.searchParams.set('code', code);
  cb.searchParams.set('state', q.get('state'));
  res.writeHead(302, { Location: cb.href });
  res.end();
}

// One ESI answer with the cache headers; 304 when If-None-Match names the current ETag.
function esiAnswer(req, res, s, body, priv) {
  const text = JSON.stringify(body);
  const etag = `"${createHash('sha256').update(text).digest('hex').slice(0, 32)}"`;
  const date = new Date(Math.floor(Date.now() / 1000) * 1000);
  const headers = { Date: date.toUTCString(), Expires: new Date(date.getTime() + state.expiresIn * 1000).toUTCString(), ETag: etag,
    'Cache-Control': priv ? 'private' : 'public' };
  const inm = req.headers['if-none-match'];
  if (inm !== undefined) s.ifNoneMatch++;
  if (inm === etag) { s.notModified++; res.writeHead(304, headers); res.end(); return; }
  s.ok++;
  send(res, 200, text, headers);
}

// /characters/{id}/skills and /implants (same checks as the routes below: a good token for {id} with the route's scope; 404 for a pilot without a fixture).
function esiSkills(req, res, path, s) {
  const m = /^\/characters\/(\d+)\/(skills|implants|clones)\/$/.exec(path);
  const id = Number(m[1]);
  const c = claimsOf((req.headers.authorization ?? '').replace(/^Bearer /, ''));
  if (!c) return send(res, 401, { error: 'authentication failure' });
  if (c.sub !== `CHARACTER:EVE:${id}` || !PILOTS.has(id)) return send(res, 403, { error: 'token not valid for this character' });
  const scp = Array.isArray(c.scp) ? c.scp : [c.scp];
  if (!scp.includes(SKILL_ROUTE_SCOPE[m[2]])) return send(res, 403, { error: 'token not valid for scope' });
  const p = SKILL_PILOTS.get(id);
  if (!p) return send(res, 404, { error: 'Not found' });
  return esiAnswer(req, res, s, m[2] === 'skills' ? p.skills : m[2] === 'implants' ? p.implants : (p.clones ?? { jump_clones: [] }), true);
}

function esi(req, res, path, s) {
  if (path === '/status/') return esiAnswer(req, res, s, { players: 23456, server_version: '3000000', start_time: '2026-10-01T11:00:00Z' }, false);
  if (/^\/characters\/\d+\/(skills|implants|clones)\/$/.test(path)) return esiSkills(req, res, path, s);
  // Public market reads of the Industry plugin (industry-ai): the adjusted prices, and a hub's order book with no orders.
  if (path === '/markets/prices/') return esiAnswer(req, res, s, [{ type_id: 34, adjusted_price: 5, average_price: 5 }, { type_id: 587, adjusted_price: 1000000, average_price: 1000000 }], false);
  if (/^\/markets\/\d+\/orders\/$/.test(path)) return esiAnswer(req, res, s, [], false);
  const m = /^\/characters\/(\d+)\/(location|online)\/$/.exec(path);
  if (!m) return send(res, 404, { error: 'Not found' });
  const id = Number(m[1]);
  const c = claimsOf((req.headers.authorization ?? '').replace(/^Bearer /, ''));
  if (!c) return send(res, 401, { error: 'authentication failure' });
  if (c.sub !== `CHARACTER:EVE:${id}` || !PILOTS.has(id)) return send(res, 403, { error: 'token not valid for this character' });
  const scp = Array.isArray(c.scp) ? c.scp : [c.scp];
  if (!scp.includes(ROUTE_SCOPE[m[2]])) return send(res, 403, { error: 'token not valid for scope' });
  if (m[2] === 'location') return esiAnswer(req, res, s, { solar_system_id: PILOTS.get(id).system }, true);
  return esiAnswer(req, res, s, { online: true, last_login: '2026-10-20T18:00:00Z', last_logout: '2026-10-20T17:00:00Z', logins: 42 }, true);
}

async function control(req, res) {
  if (req.method === 'GET' && req.url === '/__stats') {
    return send(res, 200, Object.fromEntries([...stats].map(([p, s]) => [p, { requests: s.requests, ok: s.ok, notModified: s.notModified,
      ifNoneMatch: s.ifNoneMatch, inFlightMax: s.inFlightMax, closedEarly: s.closedEarly, failed: s.failed }])));
  }
  if (req.method !== 'POST' || req.url !== '/__control') return send(res, 404, { error: 'Not found' });
  let c;
  try { c = JSON.parse(await readBody(req)); } catch { return send(res, 400, { error: 'bad json' }); }
  if (c === null || typeof c !== 'object') return send(res, 400, { error: 'bad control' });
  if ('next' in c) { if (!PILOTS.has(c.next)) return send(res, 400, { error: 'unknown pilot' }); state.next = c.next; }
  if ('accessTtl' in c) { if (!Number.isInteger(c.accessTtl) || c.accessTtl < 1 || c.accessTtl > ACCESS_LIFETIME_S) return send(res, 400, { error: 'bad accessTtl' }); state.accessTtl = c.accessTtl; }
  if ('revoke' in c) { if (!Array.isArray(c.revoke) || !c.revoke.every(id => PILOTS.has(id))) return send(res, 400, { error: 'bad revoke' }); state.revoked = new Set(c.revoke); }
  if ('expiresIn' in c) { if (!Number.isInteger(c.expiresIn) || c.expiresIn < 0 || c.expiresIn > 86400) return send(res, 400, { error: 'bad expiresIn' }); state.expiresIn = c.expiresIn; }
  if ('delay' in c) {
    const list = c.delay === null ? [] : Array.isArray(c.delay) ? c.delay : [c.delay];
    const good = d => d !== null && typeof d === 'object' && typeof d.path === 'string' && d.path.startsWith('/') && Number.isInteger(d.ms) && d.ms >= 0 && d.ms <= 600_000;
    if (list.length > 8 || !list.every(good)) return send(res, 400, { error: 'bad delay' });
    state.delays = new Map(list.map(d => [routeKey(d.path), d.ms])); // replaces the last control's delays; null clears them
  }
  // Validate every field first, then apply: a refused control changes nothing.
  let nextFail;
  if ('fail' in c) {
    const f = c.fail;
    if (f === null) nextFail = null;
    else {
      const good = f !== undefined && typeof f === 'object' && typeof f.path === 'string' && f.path.startsWith('/characters/') && [401, 403, 420, 429, 500, 503].includes(f.status) &&
        (f.times === undefined || (Number.isInteger(f.times) && f.times >= 1 && f.times <= 1000));
      if (!good) return send(res, 400, { error: 'bad fail' });
      nextFail = { path: routeKey(f.path), status: f.status, left: f.times ?? Infinity };
    }
  }
  if ('move' in c) {
    const m = c.move;
    if (m === null || typeof m !== 'object' || !PILOTS.has(m.id) || !Number.isInteger(m.system) || m.system < 30000000 || m.system > 32000000) return send(res, 400, { error: 'bad move' });
  }
  if (nextFail !== undefined) state.fail = nextFail;
  if ('move' in c) PILOTS.get(c.move.id).system = c.move.system;
  return send(res, 200, { ok: true });
}

// A path as the statistics and the delays name it: an SSO path as it is, an ESI route as ESI documents it, with the trailing
// slash (the esi package sends none).
const routeKey = p => (p === '/.well-known/oauth-authorization-server' || p.startsWith('/v2/') || p.startsWith('/oauth/') || p.endsWith('/') ? p : `${p}/`);

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname.startsWith('/__')) { control(req, res).catch(() => send(res, 500, { error: 'internal' })); return; }
  const path = routeKey(url.pathname);
  const s = statsOf(path);
  s.requests++;
  s.inFlightMax = Math.max(s.inFlightMax, ++s.inFlight);
  let timer;
  res.on('close', () => {
    s.inFlight--;
    if (!res.writableEnded) s.closedEarly++; // the client went away before the answer (a cancelled request)
    clearTimeout(timer);
  });
  const run = () => {
    if (path === '/.well-known/oauth-authorization-server') {
      const origin = `http://127.0.0.1:${server.address().port}`;
      return send(res, 200, { issuer: 'https://login.eveonline.com', authorization_endpoint: 'https://login.eveonline.com/v2/oauth/authorize',
        token_endpoint: `${origin}/v2/oauth/token`, jwks_uri: `${origin}/oauth/jwks`, response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'] });
    }
    if (path === '/v2/oauth/authorize') return authorize(url, res);
    if (path === '/v2/oauth/token') return token(req, res).catch(() => send(res, 500, { error: 'internal' }));
    if (path === '/oauth/jwks') {
      const k = publicKey.export({ format: 'jwk' });
      return send(res, 200, { keys: [{ kty: 'RSA', n: k.n, e: k.e, kid: KID, alg: 'RS256', use: 'sig' }] });
    }
    if (req.method !== 'GET') return send(res, 405, { error: 'method' });
    if (state.fail !== null && state.fail.path === path && state.fail.left > 0) {
      state.fail.left--; s.failed++;
      return send(res, state.fail.status, { error: 'forced failure' }, state.fail.status === 429 ? { 'Retry-After': '1' } : {});
    }
    return esi(req, res, path, s);
  };
  const wait = state.delays.get(path);
  if (wait !== undefined) timer = setTimeout(run, wait);
  else run();
});
server.requestTimeout = 0; // a delayed answer may take minutes; the client decides when to give up
server.listen(PORT, '127.0.0.1', () => console.log(`FAKE_SSO_READY ${server.address().port}`));
server.on('error', e => { console.error('FAKE_SSO_FAILED', e.code ?? 'error'); process.exit(1); });
const stop = () => { server.close(); server.closeAllConnections(); process.exit(0); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
