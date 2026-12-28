// Node-only self-test of the Product A broker (the `dataapi` namespace: DataApiBroker over the fake server, and the host methods): node dist/selftest-dataapi.js
// The data key is a sentinel in a vault stand-in; no reply, log line or error may ever hold it. Requests go to the fake on 127.0.0.1 (fakeai.ts).
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AiSettingsStore } from './ai/settings';
import { VaultSecrets } from './ai/secrets';
import { DataApiBroker, DATAAPI_LIMITS, DATAAPI_ORIGIN } from './ai/dataapi';
import { FakeCynod } from './hostapi/fakecynod';
import { Dispatcher, type CallCtx, type Reply } from './hostapi/registry';
import { registerDataApiMethods } from './hostapi/dataapimethods';
import { emptyGranted, type Granted } from './grants';
import type { ManifestV1 } from './manifest';
import { AI_MAX_TOOLS } from './ai/types';
import { jsonReply, mcpToolsReply, startFakeAi, toolReply, type FakeAi, type FakeReply } from './fakeai';
import type { DataApiResult } from '@eve-cyno/plugin-api';
import { selftest } from './selfcheck';

const suite = selftest('dataapi');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

const SENTINEL = 'pa-key-SENTINEL-0123456789';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataapi-'));
let seq = 0;
const A = 'plug.a', B = 'plug.b';
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 2000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (cond()) return true; await sleep(10); }
  return cond();
}
/** The code of the error a promise rejects with, or 'ok'. */
const codeOf = (p: Promise<unknown>): Promise<string> => p.then(() => 'ok', (e: { code?: string }) => String(e?.code));
const stall = (): FakeReply => ({ chunks: ['x'], stallAfter: 0 }); // no headers, ever
const mcpTool = (name: string, extra: Record<string, unknown> = {}) => ({ name, description: `the ${name} tool`, inputSchema: { type: 'object', properties: { q: { type: 'string' } } }, ...extra });

type Rig = { b: DataApiBroker; settings: AiSettingsStore; cy: FakeCynod; logs: string[]; secretGets: () => number; clock: { t: number } };
function rig(fake: FakeAi, o: { keyed?: boolean; base?: string; vault?: (p: unknown) => unknown } = {}): Rig {
  const settings = new AiSettingsStore(path.join(dir, `s-${++seq}`, 'ai', 'settings.json'));
  if (o.keyed !== false) settings.setDataKeySet(true);
  const cy = new FakeCynod();
  cy.handlers['vault.secretGet'] = o.vault ?? (p => { const { ns, id } = p as { ns: string; id: string }; return { value: ns === 'producta' && id === 'default' ? SENTINEL : null }; });
  const logs: string[] = [], clock = { t: 1_000_000 };
  const b = new DataApiBroker({ base: o.base ?? fake.base, secrets: new VaultSecrets(cy), settings, log: l => { logs.push(l); allLogs.push(l); }, now: () => clock.t });
  return { b, settings, cy, logs, clock, secretGets: () => cy.calls.filter(c => c.method === 'vault.secretGet').length };
}
const allLogs: string[] = [];
const allReplies: string[] = []; // every result and every error message a plugin could see
const note = (x: unknown): void => { allReplies.push(typeof x === 'string' ? x : JSON.stringify(x)); };
async function callOk(r: Rig, tool = 'appraise', args: Record<string, unknown> = { q: 'tritanium' }, plugin = A): Promise<DataApiResult> {
  const res = await r.b.call(plugin, tool, args);
  note(res);
  return res;
}
const failure = (x: DataApiResult): { reason: string; message: string; retryAfterSec?: number } => (x.ok ? { reason: 'ok', message: '' } : x);

const OK_ATTR = [{ name: 'EVE Static Data Export (via Fuzzwork)', url: 'https://www.fuzzwork.co.uk/dump/', license: 'Fenris Creations game data under the EVE Developer License Agreement; converted by Fuzzwork Enterprises' }];

async function brokerChecks(): Promise<void> {
  const fake = await startFakeAi();
  const tool = (name: string) => `/v1/tool/${name}`;
  const since = (n: number) => fake.requests.slice(n);
  try {
    // DA-key-header
    {
      const r = rig(fake);
      fake.script('POST', tool('appraise'), toolReply('appraise', 'one')); fake.script('POST', tool('appraise'), toolReply('appraise', 'two'));
      const n = fake.requests.length;
      const one = await callOk(r), two = await callOk(r);
      const reqs = since(n);
      const gets = r.cy.calls.filter(c => c.method === 'vault.secretGet');
      check('DA-key-header: with dataKeySet each request carries X-API-Key: <sentinel>; two calls make two vault.secretGet { ns: producta, id: default }; no reply holds the sentinel',
        one.ok && two.ok && reqs.length === 2 && reqs.every(q => q.headers['x-api-key'] === SENTINEL && q.method === 'POST' && q.headers['content-type'] === 'application/json')
        && gets.length === 2 && gets.every(c => JSON.stringify(c.params) === JSON.stringify({ ns: 'producta', id: 'default' })) && !JSON.stringify([one, two]).includes(SENTINEL)
        && JSON.stringify(reqs[0].body) === JSON.stringify({ q: 'tritanium' }), JSON.stringify(reqs.map(q => q.headers['x-api-key'])));
      // never cached: the key changing between two calls is seen by the second
      let current = 'first-key-0001';
      const r2 = rig(fake, { vault: () => ({ value: current }) });
      fake.script('POST', tool('appraise'), toolReply('appraise', 'a')); fake.script('POST', tool('appraise'), toolReply('appraise', 'b'));
      const m = fake.requests.length;
      await callOk(r2); current = 'second-key-0002'; await callOk(r2);
      check('DA-key-not-cached: a changed key is used by the next request', since(m).map(q => q.headers['x-api-key']).join() === 'first-key-0001,second-key-0002');
    }

    // DA-keyless
    {
      const r = rig(fake, { keyed: false });
      fake.script('POST', tool('appraise'), toolReply('appraise', 'free'));
      const n = fake.requests.length;
      const res = await callOk(r);
      const q = since(n)[0];
      check('DA-keyless: no X-API-Key header, no vault read, the call works', res.ok && q !== undefined && !('x-api-key' in q.headers) && r.secretGets() === 0, JSON.stringify(q?.headers));
    }

    // DA-envelope
    {
      const r = rig(fake);
      fake.script('POST', tool('appraise'), toolReply('appraise', 'Total 12 ISK', { total: 12, items: [{ n: 'Tritanium', q: 3 }] }, OK_ATTR));
      const res = await callOk(r);
      check('DA-envelope: 200 gives { ok, tool, text, data, attribution } exactly', JSON.stringify(res) === JSON.stringify({ ok: true, tool: 'appraise', text: 'Total 12 ISK', data: { total: 12, items: [{ n: 'Tritanium', q: 3 }] }, attribution: OK_ATTR }), JSON.stringify(res));
      // a server's extra fields are not passed on, and a missing `data` is null
      fake.script('POST', tool('appraise'), jsonReply({ tool: 'other', version: '1', result: { text: 't', extra: 1 }, attribution: [{ name: 'n', url: 'https://x.example/', license: 'l', secret: 'S' }], debug: 'D' }));
      const res2 = await callOk(r);
      check('DA-envelope: only the known fields pass; the tool is the requested one; data defaults to null', JSON.stringify(res2) === JSON.stringify({ ok: true, tool: 'appraise', text: 't', data: null, attribution: [{ name: 'n', url: 'https://x.example/', license: 'l' }] }), JSON.stringify(res2));
    }

    // DA-429, DA-retry-after
    {
      const r = rig(fake), k = rig(fake, { keyed: false });
      fake.script('POST', tool('appraise'), jsonReply({ error: { code: 'quota_exceeded', message: 'SERVER-TEXT-429' } }, 429, { 'retry-after': '30' }));
      const res = await callOk(r);
      check('DA-429: Retry-After 30 gives { ok: false, reason: quota, retryAfterSec: 30 }, the message starts "Product A quota reached" and (keyed) does not ask for a key',
        !res.ok && res.reason === 'quota' && res.retryAfterSec === 30 && res.message.startsWith('Product A quota reached') && !res.message.includes('Settings > AI') && !res.message.includes('SERVER-TEXT'), JSON.stringify(res));
      fake.script('POST', tool('appraise'), jsonReply({ error: 'quota' }, 429, { 'retry-after': '30' }));
      const free = await callOk(k);
      check('DA-429: keyless, the message adds "Add a free data key in Settings > AI."', !free.ok && free.reason === 'quota' && free.message === 'Product A quota reached. Add a free data key in Settings > AI.', JSON.stringify(free));
      const table: [string | undefined, number | undefined][] = [['30', 30], ['0', 1], ['99999', 3600], ['3600', 3600], ['1', 1], ['Wed, 21 Oct 2026 07:28:00 GMT', undefined], ['-5', undefined], ['1.5', undefined], ['abc', undefined], ['', undefined], ['1e3', undefined], ['99999999999999999999', undefined], [undefined, undefined]];
      const got: unknown[] = [];
      for (const [h, want] of table) {
        fake.script('POST', tool('appraise'), jsonReply({}, 429, h === undefined ? {} : { 'retry-after': h }));
        const x = failure(await callOk(r));
        got.push([h, x.reason === 'quota' && x.retryAfterSec === want && ('retryAfterSec' in x) === (want !== undefined)]);
      }
      check('DA-retry-after: only a whole number of seconds counts, clamped to 1..3600; a date, a sign, a fraction or text gives no retryAfterSec', got.every(g => (g as unknown[])[1] === true), JSON.stringify(got.filter(g => (g as unknown[])[1] !== true)));
    }

    // DA-status-map
    {
      const r = rig(fake), k = rig(fake, { keyed: false });
      const e = (status: number, body: unknown, headers: Record<string, string> = {}) => jsonReply(body, status, headers);
      const cases: [string, FakeReply, string, Rig][] = [
        ['401 invalid_api_key', e(401, { error: { code: 'invalid_api_key', message: 'SERVER-TEXT' } }), 'key_rejected', r],
        ['401 api_key_required', e(401, { error: { code: 'api_key_required', message: 'SERVER-TEXT' } }), 'key_required', k],
        ['401 invalid_api_key (flat error string)', e(401, { error: 'invalid_api_key' }), 'key_rejected', r],
        ['401 api_key_required (flat code)', e(401, { code: 'api_key_required' }), 'key_required', k],
        ['403 key_not_permitted', e(403, { error: { code: 'key_not_permitted' } }), 'key_rejected', r],
        ['403 tool_disabled', e(403, { error: { code: 'tool_disabled' } }), 'not_found', r],
        ['404', e(404, { error: { code: 'not_found' } }), 'not_found', r],
        ['400', e(400, { error: { code: 'bad_request' } }), 'bad_arguments', r],
        ['422', e(422, { error: { code: 'invalid_arguments', message: 'SERVER-TEXT' } }), 'bad_arguments', r],
        ['503', e(503, { error: 'down' }), 'unavailable', r],
        ['500', e(500, 'boom'), 'unavailable', r],
        ['502 with an html body', e(502, '<html>bad gateway</html>'), 'unavailable', r],
        ['403 with no known code', e(403, 'forbidden'), 'unavailable', r],
        ['401 with no known code, keyed', e(401, 'nope'), 'key_rejected', r],
        ['401 with no known code, keyless', e(401, ''), 'key_required', k],
        ['302 redirect', e(302, '', { location: 'https://evil.example/' }), 'unavailable', r],
        ['204', { status: 204, chunks: [] }, 'unavailable', r],
      ];
      const bad: string[] = [];
      for (const [what, reply, want, rg] of cases) {
        fake.script('POST', tool('appraise'), reply);
        const x = failure(await callOk(rg));
        if (x.reason !== want || x.message === '' || x.message.includes('SERVER-TEXT') || x.message.includes('evil.example') || /<html/.test(x.message)) bad.push(`${what} -> ${x.reason}`);
      }
      check('DA-status-map: 401/403/404/400/422/5xx/redirect map to the reasons of the brief, the message is a fixed sentence (never server text)', bad.length === 0, bad.join('; '));
    }

    // DA-rate
    {
      const r = rig(fake);
      for (let i = 0; i < 60; i++) fake.script('POST', tool('appraise'), toolReply('appraise', String(i)));
      let okCount = 0;
      for (let i = 0; i < 60; i++) if ((await callOk(r)).ok) okCount++;
      const n = fake.requests.length;
      const sixty1 = await codeOf(r.b.call(A, 'appraise', { q: 'x' }));
      const other = await (async () => { fake.script('POST', tool('appraise'), toolReply('appraise', 'b')); return (await callOk(r, 'appraise', {}, B)).ok; })();
      check('DA-rate: the 61st call in a minute is rate_limited with no request sent (and another plugin is not limited)', okCount === 60 && sixty1 === 'rate_limited' && fake.requests.length === n + 1 && other, `${okCount} ${sixty1} ${fake.requests.length - n}`);
      r.clock.t += 59_000;
      const still = await codeOf(r.b.call(A, 'appraise', {}));
      r.clock.t += 1_001;
      fake.script('POST', tool('appraise'), toolReply('appraise', 'again'));
      const again = (await callOk(r)).ok;
      check('DA-rate: the window slides (still limited at 59 s, free after a minute)', still === 'rate_limited' && again);
      // concurrency: 4 stalled calls, a 5th is refused with nothing sent; a freed slot is usable again
      const c = rig(fake);
      for (let i = 0; i < 4; i++) fake.script('POST', tool('slow'), stall());
      const before = fake.requests.length;
      const held = Array.from({ length: 4 }, () => c.b.call(A, 'slow', {}));
      await until(() => fake.requests.length === before + 4);
      const fifth = await codeOf(c.b.call(A, 'slow', {}));
      fake.script('POST', tool('slow'), stall());
      const otherPlugin = c.b.call(B, 'slow', {}); // its own 4 slots
      await until(() => fake.requests.length === before + 5);
      check('DA-rate: the 5th concurrent call is rate_limited with no request sent', fifth === 'rate_limited' && fake.requests.length === before + 5, `${fifth} ${fake.requests.length - before}`);
      c.b.forget(A); c.b.forget(B);
      const ends = await Promise.all([...held, otherPlugin]);
      note(ends);
      check('DA-rate: a call that ends frees its slot (forget ended the stalled ones as unavailable)', ends.every(x => !x.ok && x.reason === 'unavailable'));
      fake.script('POST', tool('slow'), toolReply('slow', 'free'));
      check('DA-rate: after the stalled calls ended a new call goes through', (await callOk(c, 'slow')).ok);
    }

    // DA-args-size, DA-tool-name, DA-no-pollution
    {
      const r = rig(fake);
      const n = fake.requests.length;
      const sized = (bytes: number): Record<string, unknown> => ({ a: 'x'.repeat(bytes - 8) }); // {"a":"…"} is 8 bytes plus the value
      const over = await codeOf(r.b.call(A, 'appraise', sized(64 * 1024 + 1)));
      const huge = await codeOf(r.b.call(A, 'appraise', { a: 'y'.repeat(5 * 1024 * 1024) }));
      fake.script('POST', tool('appraise'), toolReply('appraise', 'edge'));
      const edge = await r.b.call(A, 'appraise', sized(64 * 1024));
      check('DA-args-size: arguments over 64 KiB as JSON are bad_params with no request; exactly 64 KiB is sent', over === 'bad_params' && huge === 'bad_params' && edge.ok && fake.requests.length === n + 1, `${over} ${huge} ${edge.ok}`);
      const names = ['../x', 'a/b', 'A', 'Appraise', '', 'a b', 'a-b', 'a.b', 'a'.repeat(65), 'a\u0000b', 'é', 'x?y=1', '%2e%2e', 'a\n'];
      const got: string[] = [];
      for (const t of names) got.push(await codeOf(r.b.call(A, t, {})));
      const nonString = await codeOf(r.b.call(A, 7 as unknown as string, {}));
      fake.script('POST', tool('a'.repeat(64)), toolReply('a'.repeat(64), 'ok'));
      fake.script('POST', tool('a_9'), toolReply('a_9', 'ok'));
      const good = [(await r.b.call(A, 'a'.repeat(64), {})).ok, (await r.b.call(A, 'a_9', {})).ok];
      check('DA-tool-name: a tool name outside [a-z0-9_]{1,64} is bad_params with no request', got.every(c => c === 'bad_params') && nonString === 'bad_params' && good.every(Boolean) && fake.requests.length === n + 3, got.join());
      const polluted = JSON.parse('{"__proto__":{"admin":true}}') as Record<string, unknown>;
      const nested = JSON.parse('{"a":[{"b":{"__proto__":{"x":1}}}]}') as Record<string, unknown>;
      const cyc: Record<string, unknown> = {}; cyc.self = cyc;
      const bad: [string, unknown][] = [
        ['own __proto__', polluted], ['nested __proto__', nested], ['a cycle', cyc], ['NaN', { a: NaN }], ['Infinity', { a: Infinity }], ['a BigInt', { a: 1n }],
        ['a Map', { a: new Map() }], ['a class instance', new (class X { a = 1; })()], ['a Date', { a: new Date(0) }], ['a typed array', { a: new Uint8Array(3) }], ['a hole', { a: new Array(3) }],
        ['null', null], ['a list', []], ['a string', 'x'], ['a number', 3], ['undefined', undefined], ['a function', () => 1],
        ['Object.create(proto)', Object.create({ inherited: 1 })], ['deeper than 64', (() => { let o: Record<string, unknown> = {}; const root = o; for (let i = 0; i < 70; i++) { const c: Record<string, unknown> = {}; o.n = c; o = c; } return root; })()],
      ];
      const m = fake.requests.length;
      const wrong: string[] = [];
      for (const [what, v] of bad) { const c = await codeOf(r.b.call(A, 'appraise', v as Record<string, unknown>)); if (c !== 'bad_params') wrong.push(`${what}:${c}`); }
      check('DA-no-pollution: a prototype-pollution key, a non-JSON value or a non-object is bad_params with no request', wrong.length === 0 && fake.requests.length === m, wrong.join());
      // what goes upstream is a fresh copy: a getter is read once into plain JSON
      fake.script('POST', tool('appraise'), toolReply('appraise', 'ok'));
      let reads = 0;
      const withGetter = { get a() { reads++; return 'v'; } };
      const m2 = fake.requests.length;
      await callOk(r, 'appraise', withGetter);
      check('DA-args-copy: the request body is the JSON of the arguments (a getter is read into plain data)', JSON.stringify(since(m2)[0]?.body) === '{"a":"v"}' && reads >= 1, `${reads}`);
    }

    // DA-result-size
    {
      const r = rig(fake);
      fake.script('POST', tool('appraise'), jsonReply(JSON.stringify({ tool: 'appraise', version: '1', result: { text: 'BODY-SENTINEL-' + 'z'.repeat(2 * 1024 * 1024), data: null }, attribution: [] })));
      const big = failure(await callOk(r));
      const edge = 'z'.repeat(DATAAPI_LIMITS.resultBytes - 120);
      fake.script('POST', tool('appraise'), toolReply('appraise', edge));
      const fits = await callOk(r);
      check('DA-result-size: a 2 MiB body is unavailable (and its text is not in the message); a body just under 1 MiB is fine', big.reason === 'unavailable' && !big.message.includes('BODY-SENTINEL') && fits.ok && fits.text.length === edge.length, big.reason);
    }

    // DA-bad-envelope
    {
      const r = rig(fake);
      const env = (o: Record<string, unknown> = {}) => ({ tool: 'appraise', version: '1', result: { text: 't', data: null }, attribution: OK_ATTR, ...o });
      const hostile: [string, FakeReply][] = [
        ['not JSON', jsonReply('SERVER-TEXT <html>')], ['empty body', jsonReply('')], ['a list', jsonReply('[]')], ['null', jsonReply('null')], ['a string', jsonReply('"x"')],
        ['no result', jsonReply(env({ result: undefined }))], ['result a string', jsonReply(env({ result: 'x' }))], ['text a number', jsonReply(env({ result: { text: 5, data: null } }))],
        ['text missing', jsonReply(env({ result: { data: null } }))], ['attribution missing', jsonReply(env({ attribution: undefined }))], ['attribution an object', jsonReply(env({ attribution: { name: 'n', url: 'u', license: 'l' } }))],
        ['attribution entry without license', jsonReply(env({ attribution: [{ name: 'n', url: 'https://x.example/' }] }))], ['attribution entry a string', jsonReply(env({ attribution: ['x'] }))],
        ['attribution name a number', jsonReply(env({ attribution: [{ name: 1, url: 'https://x.example/', license: 'l' }] }))],
        ['attribution url javascript:', jsonReply(env({ attribution: [{ name: 'n', url: 'javascript:alert(1)', license: 'l' }] }))],
        ['attribution url a relative path', jsonReply(env({ attribution: [{ name: 'n', url: '/x', license: 'l' }] }))],
        ['33 attribution entries', jsonReply(env({ attribution: Array.from({ length: 33 }, () => OK_ATTR[0]) }))],
        ['an attribution name of 300 characters', jsonReply(env({ attribution: [{ name: 'n'.repeat(300), url: 'https://x.example/', license: 'l' }] }))],
      ];
      const bad: string[] = [];
      for (const [what, reply] of hostile) {
        fake.script('POST', tool('appraise'), reply);
        const x = failure(await callOk(r));
        if (x.reason !== 'unavailable' || x.message.includes('SERVER-TEXT') || /<html/.test(x.message)) bad.push(`${what} -> ${x.reason}`);
      }
      check('DA-bad-envelope: a 200 that is not the envelope (text, attribution of { name, url, license } strings) is unavailable with a fixed message', bad.length === 0, bad.join('; '));
      // 32 entries, 256-character strings and an https URL are fine
      fake.script('POST', tool('appraise'), jsonReply(env({ attribution: Array.from({ length: 32 }, () => ({ name: 'n'.repeat(256), url: 'http://x.example/' + 'p'.repeat(100), license: 'l'.repeat(256) })) })));
      check('DA-bad-envelope: the limits themselves are accepted', (await callOk(r)).ok);
    }

    // DA-echo: a server that sends the key back in a 200 reply never gets it to the plugin
    {
      const r = rig(fake);
      const env = (o: Record<string, unknown>) => ({ tool: 'appraise', version: '1', result: { text: 't', data: null }, attribution: OK_ATTR, ...o });
      const echoes: [string, unknown][] = [
        ['text', env({ result: { text: `your key is ${SENTINEL}`, data: null } })],
        ['text (only the key)', env({ result: { text: SENTINEL, data: null } })],
        ['nested data', env({ result: { text: 't', data: { a: [{ b: { c: `x${SENTINEL}y` } }] } } })],
        ['an object key in data', env({ result: { text: 't', data: { [SENTINEL]: 1 } } })],
        ['an attribution name', env({ attribution: [{ name: SENTINEL, url: 'https://x.example/', license: 'l' }] })],
        ['an attribution url', env({ attribution: [{ name: 'n', url: `https://x.example/?k=${SENTINEL}`, license: 'l' }] })],
        ['a field the plugin would not get', env({ debug: { header: SENTINEL } })],
        ['the key written with \\u escapes', JSON.stringify(env({ result: { text: [...SENTINEL].map(c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')).join(''), data: null } })).split('\\\\u').join('\\u')],
      ];
      const bad: string[] = [];
      for (const [what, body] of echoes) {
        fake.script('POST', tool('appraise'), jsonReply(body));
        const x = await callOk(r);
        if (x.ok || x.reason !== 'unavailable' || x.message !== 'The data API is not available right now.' || JSON.stringify(x).includes(SENTINEL)) bad.push(what);
      }
      check('DA-echo: the key echoed by the server (text, nested data, a data key, attribution, an unused field, \\u escapes) is unavailable with the fixed sentence, never the content', bad.length === 0, bad.join(', '));
      check('DA-echo: the log says status=echo and holds no key', r.logs.filter(l => / status=echo /.test(l)).length === echoes.length && !r.logs.join('\n').includes(SENTINEL));
      fake.script('POST', tool('appraise'), toolReply('appraise', 'all fine', { n: 1 }, OK_ATTR));
      check('DA-echo: a normal reply still works', (await callOk(r)).ok);
      // a key shorter than 4 characters is not looked for (it would match anything)
      const short = rig(fake, { vault: () => ({ value: 'abc' }) });
      fake.script('POST', tool('appraise'), toolReply('appraise', 'has abc inside'));
      check('DA-echo: a key shorter than 4 characters is not checked for', (await callOk(short)).ok);
      // keyless: no key, nothing to echo
      const free = rig(fake, { keyed: false });
      fake.script('POST', tool('appraise'), toolReply('appraise', 'mentions pa-key-OTHER-5555'));
      check('DA-echo: a keyless request has no key to find (nothing is flagged)', (await callOk(free)).ok);
      // the tool list is checked the same way, and a refused list is not cached
      const t = rig(fake);
      fake.script('POST', '/v1/mcp', mcpToolsReply([mcpTool('appraise', { description: `use key ${SENTINEL}` })]));
      const code = await t.b.tools(A).then(() => 'ok', e => `${(e as { code?: string }).code}|${(e as Error).message}`);
      fake.script('POST', '/v1/mcp', mcpToolsReply([mcpTool('appraise')]));
      const m = fake.requests.length;
      const again = await t.b.tools(A);
      note(code);
      check('DA-tools-echo: a tool list that holds the key is unavailable (fixed message) and not cached', code.startsWith('unavailable|') && !code.includes(SENTINEL) && again.length === 1 && since(m).length === 1 && t.logs.some(l => /tool=tools\/list status=echo /.test(l)), code);
    }

    // DA-clock-back: the rate window survives the system clock going back (the default clock is monotonic, and a window from the future is dropped)
    {
      const r = rig(fake);
      for (let i = 0; i < 60; i++) fake.script('POST', tool('appraise'), toolReply('appraise', 'x'));
      for (let i = 0; i < 60; i++) await r.b.call(A, 'appraise', {});
      const limited = await codeOf(r.b.call(A, 'appraise', {}));
      r.clock.t -= 3_600_000; // an hour back
      fake.script('POST', tool('appraise'), toolReply('appraise', 'x'));
      const back = await codeOf(r.b.call(A, 'appraise', {}));
      check('DA-clock-back: a clock that jumps back an hour does not lock the plugin out', limited === 'rate_limited' && back === 'ok', `${limited} ${back}`);
      // the tool list kept before the jump is not served for "negative" ages
      const c = rig(fake);
      fake.script('POST', '/v1/mcp', mcpToolsReply([mcpTool('appraise')]));
      await c.b.tools(A);
      c.clock.t -= 3_600_000;
      fake.script('POST', '/v1/mcp', mcpToolsReply([mcpTool('appraise')]));
      const n = fake.requests.length;
      await c.b.tools(A);
      check('DA-clock-back: a tool list cached before a backward jump is fetched again', since(n).length === 1);
    }

    // DA-tools-empty: an empty list is returned but not kept
    {
      const r = rig(fake);
      fake.script('POST', '/v1/mcp', mcpToolsReply([{ name: 'Bad Name', description: 'd', inputSchema: {} }, 'x']));
      fake.script('POST', '/v1/mcp', mcpToolsReply([mcpTool('appraise')]));
      const n = fake.requests.length;
      const first = await r.b.tools(A), second = await r.b.tools(A), third = await r.b.tools(A);
      check('DA-tools-empty: a list with no valid tool is returned empty and not cached (the next call asks again); a real list is cached', first.length === 0 && second.length === 1 && third.length === 1 && since(n).length === 2, `${first.length} ${second.length} ${since(n).length}`);
    }

    // DA-network
    {
      const r = rig(fake);
      const n = fake.requests.length;
      // nothing scripted: the fake answers 500; a dead port gives a network error
      const down = rig(fake, { base: 'http://127.0.0.1:1' });
      const x = failure(await callOk(down));
      const y = failure(await callOk(r));
      check('DA-network: a refused connection and an unscripted 500 are unavailable', x.reason === 'unavailable' && y.reason === 'unavailable' && fake.requests.length === n + 1, `${x.reason} ${y.reason}`);
      // a timeout: the server never answers; DATAAPI_LIMITS.timeoutMs is 30 s, so only the constant is checked here (the abort path is DA-stop-aborts)
      check('DA-limits: the limits are the documented ones', DATAAPI_LIMITS.perMinute === 60 && DATAAPI_LIMITS.inFlight === 4 && DATAAPI_LIMITS.argsBytes === 65536 && DATAAPI_LIMITS.resultBytes === 1048576 && DATAAPI_LIMITS.timeoutMs === 30_000 && DATAAPI_LIMITS.toolsTtlMs === 21_600_000 && DATAAPI_ORIGIN === 'https://data.eve-cyno.dev');
      // a key is never sent over http to a host outside this machine: requestStream refuses (not_local) before a connection
      const remote = rig(fake, { base: 'http://93.184.216.34' });
      const z = failure(await callOk(remote));
      check('DA-key-http: with a keyed setting a non-local http base is unavailable (no connection, the key goes nowhere)', z.reason === 'unavailable' && !z.message.includes(SENTINEL));
    }

    // DA-keychain
    {
      const locked = rig(fake, { vault: () => { throw Object.assign(new Error('the OS keychain is not available: VAULT-DETAIL'), { code: 'keychain_unavailable' }); } });
      const other = rig(fake, { vault: () => { throw Object.assign(new Error('boom VAULT-DETAIL'), { code: 'internal' }); } });
      const missing = rig(fake, { vault: () => ({}) });
      const n = fake.requests.length;
      const a = failure(await callOk(locked)), b = failure(await callOk(other)), c = failure(await callOk(missing));
      check('DA-keychain: a keychain that cannot be read is unavailable with a fixed sentence (no vault text), a key that is not stored is key_required; nothing goes upstream',
        a.reason === 'unavailable' && b.reason === 'unavailable' && c.reason === 'key_required' && ![a, b, c].some(x => x.message.includes('VAULT-DETAIL') || x.message.includes('keychain_unavailable')) && fake.requests.length === n, JSON.stringify([a, b, c]));
    }

    // DA-tools-limit: the server lists 100 tools; ai.chat refuses more than AI_MAX_TOOLS (64), so the broker hands on the first 64 valid ones, in order
    {
      const r = rig(fake);
      const hundred = Array.from({ length: 100 }, (_, i) => mcpTool(`tool_${i}`));
      hundred.splice(3, 0, mcpTool('Bad Name')); // an invalid name is skipped, not counted
      fake.script('POST', '/v1/mcp', mcpToolsReply(hundred));
      const got = await r.b.tools(A);
      check('DA-tools-limit: 100 tools from the server give exactly 64 (the ai.chat limit), the first valid ones in order',
        AI_MAX_TOOLS === 64 && got.length === AI_MAX_TOOLS && got.every((t, i) => t.name === `tool_${i}`), `${got.length} ${got[got.length - 1]?.name}`);
      check('DA-tools-limit-log: the cut is logged once, with no tool name', r.logs.filter(l => /status=cut64/.test(l)).length === 1 && !r.logs.some(l => /tool_\d/.test(l)), JSON.stringify(r.logs));
      fake.script('POST', '/v1/mcp', mcpToolsReply(Array.from({ length: 64 }, (_, i) => mcpTool(`tool_${i}`))));
      r.clock.t += DATAAPI_LIMITS.toolsTtlMs;
      check('DA-tools-limit: exactly 64 tools pass whole (the edge)', (await r.b.tools(A)).length === 64);
    }

    // DA-tools-cache, DA-tools-fail, DA-tools-shared
    {
      const r = rig(fake);
      fake.script('POST', '/v1/mcp', mcpToolsReply([mcpTool('appraise', { annotations: { readOnlyHint: true }, extra: 'E' }), mcpTool('route')]));
      const n = fake.requests.length;
      const one = await r.b.tools(A), two = await r.b.tools(B);
      const reqs = since(n);
      note([one, two]);
      check('DA-tools-cache: tools() twice (two plugins) is one MCP request; entries are { name, description, inputSchema } only', reqs.length === 1 && one.length === 2 && JSON.stringify(one) === JSON.stringify(two)
        && JSON.stringify(Object.keys(one[0]).sort()) === '["description","inputSchema","name"]' && (reqs[0].body as { method?: string; jsonrpc?: string }).method === 'tools/list' && (reqs[0].body as { jsonrpc?: string }).jsonrpc === '2.0', JSON.stringify(reqs.map(q => q.body)));
      check('DA-tools-key: with dataKeySet the tool list request carries the key (read from the vault for that fetch); the list itself is shared', reqs[0].headers['x-api-key'] === SENTINEL && r.secretGets() === 1 && !JSON.stringify([one, two]).includes(SENTINEL));
      r.clock.t += DATAAPI_LIMITS.toolsTtlMs - 1;
      await r.b.tools(A);
      const before = since(n).length;
      r.clock.t += 1;
      fake.script('POST', '/v1/mcp', mcpToolsReply([mcpTool('appraise')]));
      const three = await r.b.tools(A);
      check('DA-tools-cache: one request until the TTL (6 h), a second after it', before === 1 && since(n).length === 2 && three.length === 1);
      check('DA-tools-key: two uncached fetches read the vault twice (never cached), each request carries the key', r.secretGets() === 2 && since(n).every(q => q.headers['x-api-key'] === SENTINEL));
      // a key that cannot be read does not cost the plugin its tools: the fetch goes out keyless
      for (const [what, vault] of [['a locked keychain', () => { throw Object.assign(new Error('VAULT-DETAIL'), { code: 'keychain_unavailable' }); }], ['an unreadable vault', () => { throw Object.assign(new Error('VAULT-DETAIL'), { code: 'internal' }); }], ['no stored key', () => ({})]] as [string, () => unknown][]) {
        const k = rig(fake, { vault });
        fake.script('POST', '/v1/mcp', mcpToolsReply([mcpTool('appraise')]));
        const m = fake.requests.length;
        const got = await k.b.tools(A).then(l => l.map(t => t.name).join(), e => 'ERR ' + (e as { code?: string }).code);
        check(`DA-tools-key-fallback: ${what} gives a keyless fetch and the tools`, got === 'appraise' && since(m).length === 1 && !('x-api-key' in since(m)[0].headers), got);
      }
      const free = rig(fake, { keyed: false });
      fake.script('POST', '/v1/mcp', mcpToolsReply([mcpTool('appraise')]));
      const m2 = fake.requests.length;
      await free.b.tools(A);
      check('DA-tools-key: without dataKeySet the tool list request is keyless and reads no vault', !('x-api-key' in since(m2)[0].headers) && free.secretGets() === 0);

      // the list is public: a wrong key (401 or 403) retries keyless and still gives the tools
      for (const status of [401, 403]) {
        const w = rig(fake);
        fake.script('POST', '/v1/mcp', jsonReply({ error: 'bad key' }, status));
        fake.script('POST', '/v1/mcp', mcpToolsReply([mcpTool('appraise')]));
        const m3 = fake.requests.length;
        const got = await w.b.tools(A).then(l => l.map(t => t.name).join(), e => 'ERR ' + (e as { code?: string }).code);
        check(`DA-tools-wrong-key: a ${status} on the list with a key retries without the key and gives the tools`,
          got === 'appraise' && since(m3).length === 2 && since(m3)[0].headers['x-api-key'] === SENTINEL && !('x-api-key' in since(m3)[1].headers), got);
      }
      // failures are coded unavailable and not cached
      const f = rig(fake);
      const n2 = fake.requests.length;
      fake.script('POST', '/v1/mcp', jsonReply({ error: 'down' }, 503));
      const e1 = await codeOf(f.b.tools(A));
      fake.script('POST', '/v1/mcp', mcpToolsReply([mcpTool('appraise')]));
      const ok2 = await f.b.tools(A);
      check('DA-tools-fail: a failed fetch is unavailable and is not cached (the next call asks again)', e1 === 'unavailable' && ok2.length === 1 && since(n2).length === 2, e1);
      const hostile: [string, FakeReply][] = [
        ['not JSON', jsonReply('SERVER-TEXT')], ['a JSON-RPC error', jsonReply({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'SERVER-TEXT' } })], ['no tools', jsonReply({ jsonrpc: '2.0', id: 1, result: {} })],
        ['tools an object', jsonReply({ jsonrpc: '2.0', id: 1, result: { tools: {} } })], ['a list', jsonReply('[]')], ['a 2 MiB list', jsonReply(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [mcpTool('x', { description: 'd'.repeat(2 * 1024 * 1024) })] } }))],
        ['text/event-stream', { status: 200, headers: { 'content-type': 'text/event-stream' }, chunks: [`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [mcpTool('x')] } })}\n\n`] }],
      ];
      const bad: string[] = [];
      for (const [what, reply] of hostile) {
        fake.script('POST', '/v1/mcp', reply);
        const h = rig(fake);
        let msg = '', code = '';
        try { await h.b.tools(A); } catch (e) { code = String((e as { code?: string }).code); msg = String((e as Error).message); }
        if (code !== 'unavailable' || msg.includes('SERVER-TEXT') || msg === '') bad.push(`${what}:${code}`);
      }
      check('DA-tools-fail: a reply that is not a tools/list result is unavailable with a fixed message', bad.length === 0, bad.join('; '));
      // entries that are not tools are left out, a bad name too
      fake.script('POST', '/v1/mcp', mcpToolsReply([mcpTool('ok_tool'), mcpTool('Bad Name'), { name: 'no_schema', description: 'd' }, { name: 'sch_list', description: 'd', inputSchema: [] }, { name: 'desc_num', description: 5, inputSchema: {} }, 'x', null, mcpTool('../x'), { name: 'proto', description: 'd', inputSchema: JSON.parse('{"__proto__":{"a":1}}') }]));
      const filtered = await rig(fake).b.tools(A);
      check('DA-tools-shape: an entry without a valid name, description or plain-JSON inputSchema is left out', filtered.map(t => t.name).join() === 'ok_tool', filtered.map(t => t.name).join());

      // concurrent first calls share one request
      const s = rig(fake);
      const n3 = fake.requests.length;
      fake.script('POST', '/v1/mcp', { ...mcpToolsReply([mcpTool('appraise')]), gapMs: 150 });
      const [p1, p2, p3] = await Promise.all([s.b.tools(A), s.b.tools(A), s.b.tools(B)]);
      check('DA-tools-shared: concurrent first tools() calls (two plugins) share one request', since(n3).length === 1 && p1.length === 1 && p2.length === 1 && p3.length === 1, `${since(n3).length}`);
      // a failure reaches every sharer and is still not cached
      const s2 = rig(fake);
      const n4 = fake.requests.length;
      fake.script('POST', '/v1/mcp', { ...jsonReply({}, 503), gapMs: 100 });
      const codes = await Promise.all([codeOf(s2.b.tools(A)), codeOf(s2.b.tools(B))]);
      fake.script('POST', '/v1/mcp', mcpToolsReply([mcpTool('appraise')]));
      const after = await s2.b.tools(A);
      check('DA-tools-shared: sharers of a failed fetch all get unavailable, and the next call asks again', codes.join() === 'unavailable,unavailable' && since(n4).length === 2 && after.length === 1, codes.join());
      // the fetch counts against the plugin's minute
      const lim = rig(fake);
      for (let i = 0; i < 60; i++) fake.script('POST', '/v1/mcp', jsonReply({}, 503));
      for (let i = 0; i < 60; i++) await codeOf(lim.b.tools(A));
      const n5 = fake.requests.length;
      const sixty1 = await codeOf(lim.b.tools(A));
      check('DA-tools-rate: uncached tools() fetches count against the 60 calls a minute; the 61st is rate_limited with no request', sixty1 === 'rate_limited' && fake.requests.length === n5);
    }

    // DA-stop-aborts
    {
      const r = rig(fake);
      fake.script('POST', tool('slow'), stall());
      const n = fake.requests.length, closed = fake.closedSockets();
      const pending = r.b.call(A, 'slow', {});
      await until(() => fake.requests.length === n + 1);
      const t0 = Date.now();
      r.b.forget(A);
      const res = failure(await pending);
      const gone = await until(() => fake.closedSockets() > closed, 1000);
      check('DA-stop-aborts: forget(plugin) ends its in-flight call as unavailable and closes the upstream request', res.reason === 'unavailable' && gone && Date.now() - t0 < 1500, `${res.reason} ${gone}`);
      // a call that was waiting for the key when the plugin stopped sends nothing
      const slowKey = rig(fake, { vault: () => new Promise(resolve => setTimeout(() => resolve({ value: SENTINEL }), 100)) });
      const m = fake.requests.length;
      const waiting = slowKey.b.call(A, 'slow', {});
      await sleep(20);
      slowKey.b.forget(A);
      const w = failure(await waiting);
      await sleep(150);
      check('DA-stop-aborts: a plugin stopped while its key is being read sends no request', w.reason === 'unavailable' && fake.requests.length === m);
      // forget clears the rate state
      const full = rig(fake);
      for (let i = 0; i < 60; i++) fake.script('POST', tool('appraise'), toolReply('appraise', 'x'));
      for (let i = 0; i < 60; i++) await full.b.call(A, 'appraise', {});
      const limited = await codeOf(full.b.call(A, 'appraise', {}));
      full.b.forget(A);
      fake.script('POST', tool('appraise'), toolReply('appraise', 'x'));
      const fresh = await codeOf(full.b.call(A, 'appraise', {}));
      check('DA-forget-rate: forget(plugin) clears the plugin\'s rate state', limited === 'rate_limited' && fresh === 'ok', `${limited} ${fresh}`);
      // abortAll keeps the rate window (a page reload does not reset the minute)
      const keep = rig(fake);
      for (let i = 0; i < 60; i++) fake.script('POST', tool('appraise'), toolReply('appraise', 'x'));
      for (let i = 0; i < 60; i++) await keep.b.call(A, 'appraise', {});
      keep.b.abortAll(A);
      check('DA-abort-all: abortAll(plugin) keeps the rate window', (await codeOf(keep.b.call(A, 'appraise', {}))) === 'rate_limited');
    }

    // DA-status
    {
      const yes = rig(fake), no = rig(fake, { keyed: false });
      check('DA-status: status() is { keyed } from the setting, with no vault read', JSON.stringify(yes.b.status()) === '{"keyed":true}' && JSON.stringify(no.b.status()) === '{"keyed":false}' && yes.secretGets() === 0);
    }
  } finally { await fake.close(); }
}

// ---- the host methods: Dispatcher -> registerDataApiMethods -> DataApiBroker ----
const man = (id: string): ManifestV1 => ({ id, version: '1.0.0', esiCompatibilityDate: '2026-05-01' } as unknown as ManifestV1);
const grant = (network: string[]): Granted => ({ ...emptyGranted(), network });
const ctxFor = (id: string, network: string[]): CallCtx => ({ manifest: man(id), granted: grant(network), cynod: new FakeCynod(), emit: () => undefined });

async function methodChecks(): Promise<void> {
  const fake = await startFakeAi();
  try {
    const r = rig(fake);
    const d = new Dispatcher();
    registerDataApiMethods(d, r.b);
    const call = (c: CallCtx, method: string, params?: unknown): Promise<Reply> => d.dispatch(c, { id: 1, method, params });
    const yes = ctxFor(A, [DATAAPI_ORIGIN]);
    const n = fake.requests.length;

    // DA-ungranted: the same reply as an unknown method, and nothing sent
    const calls: [string, unknown][] = [['dataapi.tools', undefined], ['dataapi.call', { tool: 'appraise', arguments: {} }], ['dataapi.status', undefined]];
    const refused: Reply[] = [];
    for (const net of [[], ['https://other.example'], [DATAAPI_ORIGIN + '/'], ['https://data.eve-cyno.dev:8443'], ['http://data.eve-cyno.dev']]) {
      const c = ctxFor(A, net);
      for (const [m, p] of calls) refused.push(await call(c, m, p));
    }
    const unknown = await call(ctxFor(A, []), 'dataapi.nothing');
    check('DA-ungranted: without https://data.eve-cyno.dev in the granted network every dataapi method is not_permitted, the same reply as an unknown method, and nothing is sent',
      refused.length === 15 && refused.every((x, i) => x.error?.code === 'not_permitted' && x.error.message === calls[i % 3][0]) && unknown.error?.code === 'not_permitted' && unknown.error.message === 'dataapi.nothing' && fake.requests.length === n && r.secretGets() === 0, JSON.stringify(refused[0]));

    // DA-methods
    fake.script('POST', '/v1/mcp', mcpToolsReply([mcpTool('appraise')]));
    fake.script('POST', '/v1/tool/appraise', toolReply('appraise', 'Total 5 ISK', { total: 5 }, OK_ATTR));
    const tools = await call(yes, 'dataapi.tools');
    const res = await call(yes, 'dataapi.call', { tool: 'appraise', arguments: { q: 'x' } });
    const st = await call(yes, 'dataapi.status');
    for (const x of [tools, res, st]) note(x);
    check('DA-methods: with the grant tools / call / status work and return the broker\'s shapes',
      (tools.result as { name: string }[])?.[0]?.name === 'appraise' && (res.result as { ok?: boolean; text?: string })?.ok === true && (res.result as { text?: string }).text === 'Total 5 ISK' && JSON.stringify(st.result) === '{"keyed":true}', JSON.stringify([tools, res, st]));

    // DA-method-params: the shape errors, from the plugin's side
    const m = fake.requests.length;
    const bad: [string, unknown][] = [
      ['no params', undefined], ['null', null], ['a list', []], ['a string', 'appraise'], ['no arguments', { tool: 'appraise' }], ['no tool', { arguments: {} }], ['tool a number', { tool: 7, arguments: {} }],
      ['arguments a list', { tool: 'appraise', arguments: [] }], ['arguments null', { tool: 'appraise', arguments: null }], ['arguments a string', { tool: 'appraise', arguments: '{}' }],
      ['an unknown field', { tool: 'appraise', arguments: {}, apiKey: 'x' }], ['a bad tool name', { tool: '../x', arguments: {} }], ['a __proto__ key', { tool: 'appraise', arguments: JSON.parse('{"__proto__":{"a":1}}') }],
      ['arguments over 64 KiB', { tool: 'appraise', arguments: { a: 'x'.repeat(70 * 1024) } }],
    ];
    const wrong: string[] = [];
    for (const [what, p] of bad) { const x = await call(yes, 'dataapi.call', p); if (x.error?.code !== 'bad_params') wrong.push(`${what}:${x.error?.code ?? 'ok'}`); }
    check('DA-method-params: every shape error of dataapi.call is bad_params and nothing is sent', wrong.length === 0 && fake.requests.length === m, wrong.join());

    // a rate_limited error crosses the dispatcher as rate_limited
    const lim = rig(fake);
    const d2 = new Dispatcher();
    registerDataApiMethods(d2, lim.b);
    for (let i = 0; i < 4; i++) fake.script('POST', '/v1/tool/slow', stall());
    const k = fake.requests.length;
    const held = Array.from({ length: 4 }, () => d2.dispatch(yes, { id: 1, method: 'dataapi.call', params: { tool: 'slow', arguments: {} } }));
    await until(() => fake.requests.length === k + 4);
    const fifth = await d2.dispatch(yes, { id: 2, method: 'dataapi.call', params: { tool: 'slow', arguments: {} } });
    lim.b.forget(A);
    await Promise.all(held);
    check('DA-method-rate: the 5th concurrent dataapi.call is the error rate_limited', fifth.error?.code === 'rate_limited' && fake.requests.length === k + 4, JSON.stringify(fifth));
  } finally { await fake.close(); }
}

// ---- cross-cutting: logs, secrets, source rules ----
function wideChecks(): void {
  const shape = /^dataapi: plugin=\S+ tool=\S+ status=\S+ ms=\d+$/;
  const bad = allLogs.filter(l => !shape.test(l));
  const joined = allLogs.join('\n');
  check('DA-log: every line is "dataapi: plugin=<id> tool=<name> status=<code> ms=<n>"; no argument value, no key, no server text', allLogs.length > 40 && bad.length === 0 && !/tritanium|SERVER-TEXT|SENTINEL|first-key|second-key/.test(joined)
    && allLogs.some(l => / status=200 /.test(l)) && allLogs.some(l => / status=429 /.test(l)) && allLogs.some(l => / tool=tools\/list /.test(l)), `${allLogs.length} ${bad.slice(0, 3).join('|')}`);
  const replies = allReplies.join('\n');
  check('DA-no-key-anywhere: no result or error a plugin could see holds the key, a vault text or a server message', replies.length > 1000 && !replies.includes(SENTINEL) && !replies.includes('first-key') && !/VAULT-DETAIL|SERVER-TEXT|BODY-SENTINEL/.test(replies), `${replies.length}`);

  const src = (f: string): string => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
  const da = src('ai/dataapi.ts'), main = src('main.ts');
  // The base override exists in test builds only: the broker takes it under TEST_BUILD, main.ts reads the variable under TEST_BUILD, and the request is never `trusted`.
  check('DA-clock-monotonic: the default clock of the rate window is monotonic, not the wall clock', /o\.now \?\? \(\(\) => performance\.now\(\)\)/.test(da) && !/o\.now \?\? Date\.now/.test(da));
  check('DA-base-test-only: the test base exists in test builds only, the key never rides a trusted request', /TEST_BUILD \? o\.base : DATAAPI_ORIGIN/.test(da) && /TEST_BUILD && process\.env\.EVECYNO_TEST_DATAAPI_BASE/.test(main)
    && !da.includes('EVECYNO_TEST_DATAAPI_BASE') && /trusted: false/.test(da) && !/trusted: true/.test(da));
}

async function main(): Promise<void> {
  try {
    await brokerChecks();
    await methodChecks();
    wideChecks();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  suite.end();
  process.exit();
}
void main();
