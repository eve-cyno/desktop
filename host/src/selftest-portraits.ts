// Node-only self-test of the portrait fetcher: node dist/selftest-portraits.js
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Portraits, PORTRAIT_NEGATIVE_MS, PORTRAIT_TTL_MS } from './portraits';
import type { FetchResult } from './fetchbounded';
import { selftest } from './selfcheck';

const suite = selftest('portraits');
const check = (label: string, ok: boolean, extra = '') => { suite.count(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`); };

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'portraits-'));
let t = 1_800_000_000_000;
const urls: string[] = []; const queries: (string | undefined)[] = [];
let answer: FetchResult = { ok: true, status: 200, body: PNG, etag: null };
const mk = (sub: string) => new Portraits({ dir: path.join(dir, sub), now: () => t, fetch: async (url, o) => { urls.push(url); queries.push((o as { query?: string }).query); return answer; } });

async function main() {
  const p = mk('a');
  const u = await p.get(90000101);
  check('PT-fetch-data-url', u === `data:image/png;base64,${PNG.toString('base64')}` && urls.length === 1 && urls[0] === 'https://images.evetech.net/characters/90000101/portrait', String(u).slice(0, 40));
  check('PT-asks-small-size', queries[0] === '?size=128', String(queries[0]));
  await p.get(90000101);
  check('PT-cache-hit-no-second-fetch', urls.length === 1);
  const p2 = new Portraits({ dir: path.join(dir, 'a'), now: () => t, fetch: async (url) => { urls.push(url); return answer; } });
  await p2.get(90000101);
  check('PT-cache-survives-restart', urls.length === 1);
  t += PORTRAIT_TTL_MS + 1000;
  answer = { ok: true, status: 200, body: JPG, etag: null };
  const j = await p.get(90000101);
  check('PT-cache-expiry-refetch', urls.length === 2 && j === `data:image/jpeg;base64,${JPG.toString('base64')}`);
  const names = fs.readdirSync(path.join(dir, 'a'));
  check('PT-files-named-by-hash', names.length === 1 && !names[0].includes('90000101') && /^[0-9a-f]{32}\.img$/.test(names[0]), names.join(','));

  const off = mk('b'); answer = { ok: false, error: 'offline' };
  check('PT-offline-null', (await off.get(5)) === null && urls.length === 3);
  await off.get(5);
  check('PT-negative-cache-60s: no second fetch inside a minute', urls.length === 3);
  t += PORTRAIT_NEGATIVE_MS + 1;
  answer = { ok: true, status: 200, body: PNG, etag: null };
  check('PT-retry-after-a-minute', (await off.get(5)) !== null && urls.length === 4);

  const big = mk('c'); answer = { ok: false, error: 'too_large' };
  check('PT-too-large-null', (await big.get(7)) === null);
  const wrong = mk('d'); answer = { ok: true, status: 200, body: Buffer.from('<svg/>'), etag: null };
  check('PT-wrong-type-null', (await wrong.get(7)) === null && !fs.existsSync(path.join(dir, 'd')));

  const n = urls.length; const bad = mk('e');
  const results = await Promise.all([0, -1, 1.5, NaN, 2 ** 31 + 1, Infinity].map(i => bad.get(i)));
  check('PT-bad-id-no-fetch', results.every(r => r === null) && urls.length === n);

  // No id in anything printed during a failing fetch.
  const logs: string[] = []; const orig = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = (...a: unknown[]) => { logs.push(a.join(' ')); };
  const quiet = new Portraits({ dir: path.join(dir, 'f'), now: () => t, fetch: async () => { throw new Error('boom 123456789'); } });
  await quiet.get(123456789);
  console.log = orig.log; console.warn = orig.warn; console.error = orig.error;
  check('PT-no-id-in-log', logs.every(l => !l.includes('123456789')), logs.join('|'));

  const fg = mk('g'); answer = { ok: true, status: 200, body: PNG, etag: null };
  await fg.get(11); const c = urls.length; fg.forget(11); await fg.get(11);
  check('PT-forget-refetches', urls.length === c + 1);
  // forget() while the fetch is on its way: the image is not written back; retain() removes the files of ids it is not given.
  const rc = mk('r'); answer = { ok: true, status: 200, body: PNG, etag: null };
  await rc.get(21); await rc.get(22);
  rc.retain([21]);
  const nr = urls.length; await rc.get(21); const kept = urls.length === nr; await rc.get(22);
  check('PT-retain-drops-others', fs.readdirSync(path.join(dir, 'r')).length === 2 && kept && urls.length === nr + 1, 'id 21 stayed cached, id 22 was fetched again');
  const race: Portraits = new Portraits({ dir: path.join(dir, 'race'), now: () => t, fetch: async () => { race.forget(31); return answer; } });
  const raced = await race.get(31);
  check('PT-forget-during-fetch-not-written', raced !== null && !(fs.existsSync(path.join(dir, 'race')) && fs.readdirSync(path.join(dir, 'race')).length > 0));
  fs.rmSync(dir, { recursive: true, force: true });
  suite.end();
  process.exit();
}
main().catch(e => { console.log('FAIL PT-run: ' + String((e as Error).message).slice(0, 200)); process.exit(1); });
