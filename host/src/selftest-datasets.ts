// Node-only self-test of the dataset broker (`dataapi.dataset`, API 1.25.0: DatasetBroker over the fake server, its disk copy and the host method):
// node dist/selftest-datasets.js. Requests go to the fake on 127.0.0.1 (fakeai.ts); the clock is the test's, so the refresh floors are exact.
// API 1.27.0: the same broker's second door, the market.hubs pack (`hubPack`, HUB-*): request privacy, the floor and the back-off, the table check;
// HUB-soon-*: the earlier retry past nextBuildAt, waiting the overrun the answer's Date shows (no Retry-After on a 200 or a 304);
// HUB-soon-elapsed-*: the chain measured at the request start; HUB-soon-before-due-*: a client clock ahead, one retry per table before nextBuildAt).
// API 1.37.0 (DEPTH-*, PACKS-*): the third door, the market.depth pack (`depthPack`), and the back-off of both packs without a connection.
// The fixtures are synthetic (the data repo's shapes, no real character, corporation or alliance).
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import type { DatasetResult } from '@eve-cyno/plugin-api';
import { DATASET_FLOOR_MS, DATASET_LIMITS, DATASET_NAMES, DatasetBroker, MARKET_DEPTH, MARKET_HUBS, MARKET_HUBS_LIMITS, MARKET_HUBS_USER_AGENT, parseHubDepth, parseHubTable } from './ai/datasets';
import { MAX_PACK_BYTES } from './datapacks';
import { DATAAPI_ORIGIN } from './ai/dataapi';
import { datasetMissingReply, datasetPath, datasetReply, jsonReply, marketDepthPath, marketDepthTable, marketHubsEtag, marketHubsNotModifiedReply, marketHubsPath, marketHubsReply, marketHubsTable, marketHubsUnavailableReply, notModifiedReply, startFakeAi, type FakeAi, type FakeReply } from './fakeai';
import { Dispatcher, type CallCtx, type MethodDef, type Reply } from './hostapi/registry';
import { registerDatasetMethods } from './hostapi/dataapimethods';
import { FakeCynod } from './hostapi/fakecynod';
import { emptyGranted, type Granted } from './grants';
import type { ManifestV1 } from './manifest';
import { datasetsDir, type PathCtx } from './paths';
import { selftest } from './selfcheck';

const suite = selftest('datasets');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

// Windows without developer mode refuses fs.symlinkSync with EPERM: such a case reports SKIP (never PASS, never FAIL) and the caller does not run its check.
// Returns true when the link exists. Off win32, or on any other error, nothing changes (the error throws).
const symlinkOrSkip = (name: string, target: string, linkPath: string, symlink: (t: string, p: string) => void = fs.symlinkSync, platform: string = process.platform): boolean => {
  try { symlink(target, linkPath); return true; } catch (e) {
    if (platform === 'win32' && (e as { code?: string })?.code === 'EPERM') { console.log(`SKIP ${name}: symlinks need developer mode on Windows`); return false; }
    throw e;
  }
};

{
  const eperm = () => { throw Object.assign(new Error('EPERM: operation not permitted, symlink'), { code: 'EPERM' }); };
  const lines: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
  let made: boolean, other: string;
  try {
    made = symlinkOrSkip('DS-x', 't', 'l', eperm, 'win32');
    try { symlinkOrSkip('DS-x', 't', 'l', eperm, 'linux'); other = 'no throw'; } catch (e) { other = (e as { code?: string }).code ?? 'throw'; }
  } finally { console.log = log; }
  check('DS-symlink-skip: an EPERM symlink on win32 reports a SKIP line, returns false and prints no PASS; off win32 the error still throws',
    made === false && lines.length === 1 && lines[0] === 'SKIP DS-x: symlinks need developer mode on Windows' && other === 'EPERM', JSON.stringify({ lines, other }));
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'datasets-'));
let seq = 0;
const A = 'dev.example.intel', B = 'dev.example.other';
const UA = 'EVE-Cyno/9.9.9-test';
const NOW = 'intel-gates-now', HOUR = 'intel-systems-hour', PROFILE = 'intel-gates-profile';
const NOT_PUBLISHED = 'The data API has not published this dataset yet.';
const UNAVAILABLE = 'The data API is not available right now.';
const T0 = 1_800_000_000_000; // epoch ms
const codeOf = (p: Promise<unknown>): Promise<string> => p.then(() => 'ok', (e: { code?: string }) => String(e?.code));
const j = (x: unknown): string => JSON.stringify(x);

/** A synthetic dataset file of the data repo's shape: format, version, generated_at, the feed age, and rows of public SDE ids only. */
const file = (name: string, tag = 'a', extra: Record<string, unknown> = {}) => ({
  format: name, version: 1, generated_at: '2026-11-14T12:00:00Z', feed: { newest_killmail_time: '2026-11-14T11:59:00Z' },
  rows: [{ system_id: 30000142, kills: 3, top_alliance_id: 2000, tag }], ...extra,
});

type Rig = { b: DatasetBroker; dir: string; clock: { t: number }; logs: string[] };
function rig(fake: FakeAi | { base: string }, dir = path.join(root, `p-${++seq}`, 'datasets')): Rig {
  const clock = { t: T0 }, logs: string[] = [];
  const b = new DatasetBroker({ base: fake.base, dir, now: () => clock.t, userAgent: UA, log: l => logs.push(l) });
  return { b, dir, clock, logs };
}
const okOf = (r: DatasetResult): { data: unknown; fetchedAt: number; stale: boolean; name: string } | null => (r.ok ? r : null);
const reqs = (fake: FakeAi, from: number) => fake.requests.slice(from);
const files = (dir: string): string[] => { try { return fs.readdirSync(dir).sort(); } catch { return []; } };
const readMeta = (dir: string, name: string): { etag?: unknown; fetchedAt?: unknown } => { try { return JSON.parse(fs.readFileSync(path.join(dir, `${name}.meta.json`), 'utf8')); } catch { return {}; } };

async function brokerChecks(): Promise<void> {
  const fake = await startFakeAi();
  try {
    // DS-fetch-and-cache: one download, then the copy for the floor; the answer has name, data, fetchedAt and stale
    {
      const r = rig(fake);
      fake.script('GET', datasetPath(NOW), datasetReply(file(NOW)));
      const n = fake.requests.length;
      const one = okOf(await r.b.dataset(A, NOW));
      r.clock.t += DATASET_FLOOR_MS[NOW] - 1;
      const two = okOf(await r.b.dataset(A, NOW));
      check('DS-fetch-and-cache: the first call downloads, a second call inside the 60 s floor sends nothing and answers the same copy',
        !!one && !!two && one.name === NOW && j(one.data) === j(file(NOW)) && one.fetchedAt === T0 && one.stale === false
        && two.fetchedAt === T0 && two.stale === false && j(two.data) === j(file(NOW)) && reqs(fake, n).length === 1
        && j(files(r.dir)) === j([`${NOW}.json`, `${NOW}.meta.json`]), j({ one, n: reqs(fake, n).length, files: files(r.dir) }));
    }

    // DS-etag-304: the ETag goes back as If-None-Match exactly as the server sent it (strong and weak); a 304 renews fetchedAt and keeps the data
    {
      const ok: boolean[] = [], seen: string[] = [];
      for (const etag of ['"0123456789abcdef0123456789abcdef"', 'W/"fedcba9876543210fedcba9876543210"']) {
        const r = rig(fake);
        fake.script('GET', datasetPath(HOUR), datasetReply(file(HOUR), { etag, maxAge: 300 }));
        await r.b.dataset(A, HOUR);
        r.clock.t += DATASET_FLOOR_MS[HOUR];
        fake.script('GET', datasetPath(HOUR), notModifiedReply(etag, 300));
        const n = fake.requests.length;
        const res = okOf(await r.b.dataset(A, HOUR));
        const q = reqs(fake, n);
        seen.push(q[0]?.headers['if-none-match'] ?? '-');
        const meta = readMeta(r.dir, HOUR);
        ok.push(!!res && q.length === 1 && q[0].headers['if-none-match'] === etag && res.fetchedAt === r.clock.t && res.stale === false && j(res.data) === j(file(HOUR))
          && meta.etag === etag && meta.fetchedAt === r.clock.t);
      }
      check('DS-etag-304: the stored ETag is sent back as If-None-Match as returned (strong, and W/ weak); a 304 renews fetchedAt in memory and on disk', ok.every(Boolean), j({ ok, seen }));
    }

    // DS-etag-pattern: an ETag outside the ETAG pattern (too long, a tab, a byte above 0x7e) is never stored and never sent back
    {
      const wrong: string[] = [];
      for (const [what, etag] of [['257 characters', `"${'a'.repeat(255)}"`], ['a tab', '"a\tb"'], ['a byte above 0x7e', '"café"']] as const) {
        const r = rig(fake);
        fake.clear('GET', datasetPath(HOUR));
        fake.script('GET', datasetPath(HOUR), datasetReply(file(HOUR), { etag }));
        const first = await r.b.dataset(A, HOUR);
        const meta = readMeta(r.dir, HOUR);
        r.clock.t += DATASET_FLOOR_MS[HOUR];
        fake.script('GET', datasetPath(HOUR), datasetReply(file(HOUR, 'b')));
        const n = fake.requests.length;
        const second = okOf(await r.b.dataset(A, HOUR));
        const q = reqs(fake, n);
        if (!(first.ok && meta.etag === null && q.length === 1 && q[0].headers['if-none-match'] === undefined && !!second && j(second.data) === j(file(HOUR, 'b')))) {
          wrong.push(`${what}:${j({ first: first.ok, meta: meta.etag, sent: q[0]?.headers['if-none-match'] ?? null, n: q.length })}`);
        }
      }
      check('DS-etag-pattern: an ETag of 257 characters, with a tab or with a byte above 0x7e is stored as null on disk and the next request has no If-None-Match', wrong.length === 0, wrong.join(' ; '));
    }

    // DS-floor-per-name: the floors are the constants (60 s, 300 s, 3600 s), not the server's max-age=5
    {
      const r = rig(fake);
      const names = [NOW, HOUR, PROFILE];
      for (const nm of names) fake.script('GET', datasetPath(nm), datasetReply(file(nm), { maxAge: 5 }));
      const at = (): Record<string, number> => Object.fromEntries(names.map(nm => [nm, fake.requests.filter(q => q.path === datasetPath(nm)).length]));
      const base = at();
      const sweep = async (t: number): Promise<Record<string, number>> => {
        r.clock.t = T0 + t;
        for (const nm of names) { fake.script('GET', datasetPath(nm), notModifiedReply('"x"', 5)); }
        for (const nm of names) await r.b.dataset(A, nm);
        for (const nm of names) fake.clear('GET', datasetPath(nm));
        const now = at();
        return Object.fromEntries(names.map(nm => [nm, now[nm] - base[nm]]));
      };
      const steps: [number, number[]][] = [[0, [1, 1, 1]], [6_000, [1, 1, 1]], [59_999, [1, 1, 1]], [60_000, [2, 1, 1]], [299_999, [3, 1, 1]], [300_000, [3, 2, 1]],
        [3_599_999, [4, 3, 1]], [3_600_000, [4, 3, 2]]];
      const got: string[] = [];
      let good = DATASET_FLOOR_MS[NOW] === 60_000 && DATASET_FLOOR_MS[HOUR] === 300_000 && DATASET_FLOOR_MS[PROFILE] === 3_600_000;
      for (const [t, want] of steps) { const c = await sweep(t); const v = names.map(nm => c[nm]); got.push(`${t}:${v.join('/')}`); if (j(v) !== j(want)) good = false; }
      check('DS-floor-per-name: with max-age=5 on every file, gates-now asks again only after 60 s, systems-hour after 300 s, gates-profile after 3600 s', good, got.join(' '));
    }

    // DS-clock-back: a clock that went back (age < 0) makes the host ask again at once; the floor then counts from that try. A disk copy from the future does the same after a restart.
    {
      const r = rig(fake);
      fake.clear('GET', datasetPath(NOW));
      fake.script('GET', datasetPath(NOW), datasetReply(file(NOW), { etag: '"44444444444444444444444444444444"' }));
      await r.b.dataset(A, NOW);
      r.clock.t = T0 - 1_000; // the wall clock went back one second
      fake.script('GET', datasetPath(NOW), notModifiedReply('"44444444444444444444444444444444"'));
      const n = fake.requests.length;
      const back = okOf(await r.b.dataset(A, NOW));
      const asked = reqs(fake, n);
      r.clock.t = T0 - 1_000 + DATASET_FLOOR_MS[NOW] - 1;
      const m = fake.requests.length;
      const inside = okOf(await r.b.dataset(A, NOW));
      const quiet = reqs(fake, m).length;
      // a restart whose clock is before the kept copy's fetchedAt
      const r2 = rig(fake, r.dir);
      r2.clock.t = T0 - 5_000;
      fake.script('GET', datasetPath(NOW), notModifiedReply('"44444444444444444444444444444444"'));
      const k = fake.requests.length;
      const early = okOf(await r2.b.dataset(B, NOW));
      const askedAfterRestart = reqs(fake, k);
      check('DS-clock-back: with the clock one second before the last try the host asks again (If-None-Match, the 304 sets fetchedAt to the new time), then waits the full floor from that try; a restart before the disk copy\'s fetchedAt asks at once',
        !!back && asked.length === 1 && asked[0].headers['if-none-match'] === '"44444444444444444444444444444444"' && back.fetchedAt === T0 - 1_000 && back.stale === false
        && !!inside && quiet === 0 && inside.fetchedAt === T0 - 1_000 && !!early && askedAfterRestart.length === 1 && early.fetchedAt === T0 - 5_000 && j(early.data) === j(file(NOW)),
        j({ back, asked: asked.length, quiet, early, askedAfterRestart: askedAfterRestart.length }));
    }

    // DS-one-in-flight: two plugins at once share one request per name; another name has its own
    {
      const r = rig(fake);
      fake.script('GET', datasetPath(PROFILE), { ...datasetReply(file(PROFILE)), gapMs: 150 });
      fake.script('GET', datasetPath(NOW), { ...datasetReply(file(NOW)), gapMs: 150 });
      const n = fake.requests.length;
      const [a, b, c] = await Promise.all([r.b.dataset(A, PROFILE), r.b.dataset(B, PROFILE), r.b.dataset(B, NOW)]);
      const q = reqs(fake, n);
      check('DS-one-in-flight: two plugins asking for one name at once make one request and both get the copy; another name is its own request',
        a.ok && b.ok && c.ok && j(okOf(a)?.data) === j(file(PROFILE)) && j(okOf(b)?.data) === j(file(PROFILE)) && q.filter(x => x.path === datasetPath(PROFILE)).length === 1
        && q.filter(x => x.path === datasetPath(NOW)).length === 1 && q.length === 2, j(q.map(x => x.path)));
    }

    // DS-one-in-flight-failure: every waiter on a request that fails gets the same answer (a 500 with a kept copy: the stale copy; a 404: not_published; a 500 without a copy: unavailable)
    {
      const wrong: string[] = [];
      const slow500 = { status: 500, headers: { 'content-type': 'text/plain' }, chunks: ['upstream down'], gapMs: 150 };
      // a kept copy, then a slow 500
      const r = rig(fake);
      fake.clear('GET', datasetPath(HOUR));
      fake.script('GET', datasetPath(HOUR), datasetReply(file(HOUR)));
      await r.b.dataset(A, HOUR);
      r.clock.t += DATASET_FLOOR_MS[HOUR];
      fake.script('GET', datasetPath(HOUR), slow500);
      let n = fake.requests.length;
      const stale = await Promise.all([r.b.dataset(A, HOUR), r.b.dataset(B, HOUR), r.b.dataset(A, HOUR)]);
      const staleWant = { ok: true, name: HOUR, data: file(HOUR), fetchedAt: T0, stale: true };
      if (!(reqs(fake, n).length === 1 && stale.every(x => j(x) === j(staleWant)))) wrong.push(`500 with a copy:${reqs(fake, n).length}:${j(stale)}`);
      // no copy, a slow 404
      const r2 = rig(fake);
      fake.clear('GET', datasetPath(PROFILE));
      fake.script('GET', datasetPath(PROFILE), { ...datasetMissingReply(), gapMs: 150 });
      n = fake.requests.length;
      const missing = await Promise.all([r2.b.dataset(A, PROFILE), r2.b.dataset(B, PROFILE)]);
      if (!(reqs(fake, n).length === 1 && missing.every(x => j(x) === j({ ok: false, reason: 'not_published', message: NOT_PUBLISHED })))) wrong.push(`404:${reqs(fake, n).length}:${j(missing)}`);
      // no copy, a slow 500
      const r3 = rig(fake);
      fake.script('GET', datasetPath(PROFILE), slow500);
      n = fake.requests.length;
      const down = await Promise.all([r3.b.dataset(A, PROFILE), r3.b.dataset(B, PROFILE)]);
      if (!(reqs(fake, n).length === 1 && down.every(x => j(x) === j({ ok: false, reason: 'unavailable', message: UNAVAILABLE })))) wrong.push(`500 no copy:${reqs(fake, n).length}:${j(down)}`);
      check('DS-one-in-flight-failure: callers that wait on one failed request all get the same answer (stale copy, not_published, unavailable), and only one request goes out', wrong.length === 0, wrong.join(' ; '));
    }

    // DS-not-published: a 404 is not_published with the host's sentence
    {
      const r = rig(fake);
      fake.script('GET', datasetPath(NOW), datasetMissingReply());
      const res = await r.b.dataset(A, NOW);
      check('DS-not-published: a 404 answers { ok: false, reason: not_published } with the fixed sentence; nothing is written',
        j(res) === j({ ok: false, reason: 'not_published', message: NOT_PUBLISHED }) && !fs.existsSync(r.dir), j(res));
    }

    // DS-404-drops-copy: a 404 after a success withdraws the file: the copy leaves memory and disk, a later 500 is unavailable (never the withdrawn
    // file, not even as stale), and a restart serves nothing
    {
      const r = rig(fake);
      fake.clear('GET', datasetPath(NOW));
      fake.script('GET', datasetPath(NOW), datasetReply(file(NOW), { etag: '"33333333333333333333333333333333"' }));
      const first = await r.b.dataset(A, NOW);
      const before = files(r.dir);
      r.clock.t += DATASET_FLOOR_MS[NOW];
      fake.script('GET', datasetPath(NOW), datasetMissingReply());
      const gone = await r.b.dataset(A, NOW);
      const afterGone = files(r.dir);
      r.clock.t += DATASET_FLOOR_MS[NOW];
      const n = fake.requests.length;
      const five = await r.b.dataset(A, NOW); // nothing scripted: a 500
      const q = reqs(fake, n);
      const r2 = rig(fake, r.dir);
      r2.clock.t = r.clock.t + 1_000;
      const restarted = await r2.b.dataset(B, NOW); // a 500 again
      r2.clock.t += DATASET_FLOOR_MS[NOW];
      fake.script('GET', datasetPath(NOW), datasetReply(file(NOW), { etag: '"55555555555555555555555555555555"' }));
      const again = await r2.b.dataset(B, NOW); // 200 recreates the pair cleanly
      check('DS-404-drops-copy: 200, then a 404 is not_published and deletes the pair; a 500 after it is unavailable and sends no If-None-Match; a new broker over the directory serves nothing; a later 200 recreates the pair',
        first.ok && before.length === 2 && j(gone) === j({ ok: false, reason: 'not_published', message: NOT_PUBLISHED }) && afterGone.length === 0
        && j(five) === j({ ok: false, reason: 'unavailable', message: UNAVAILABLE }) && q.length === 1 && q[0].headers['if-none-match'] === undefined
        && j(restarted) === j({ ok: false, reason: 'unavailable', message: UNAVAILABLE }) && again.ok && files(r.dir).length === 2, j({ gone, afterGone, five, restarted, again }));
    }

    // DS-format-check: a 200 that is not an object with format === name and an integer version is unavailable; the old copy stays
    {
      const r = rig(fake);
      fake.script('GET', datasetPath(NOW), datasetReply(file(NOW), { etag: '"11111111111111111111111111111111"' }));
      await r.b.dataset(A, NOW);
      const before = files(r.dir).map(f => fs.readFileSync(path.join(r.dir, f), 'utf8'));
      const bad: [string, unknown][] = [['another format', file(HOUR)], ['a fractional version', file(NOW, 'a', { version: 1.5 })], ['a string version', file(NOW, 'a', { version: '1' })],
        ['no format', { version: 1 }], ['a list', [file(NOW)]], ['not JSON', '{"format":'], ['a number', '7']];
      const wrong: string[] = [];
      for (const [what, body] of bad) {
        r.clock.t += DATASET_FLOOR_MS[NOW];
        fake.script('GET', datasetPath(NOW), datasetReply(body));
        const res = await r.b.dataset(A, NOW);
        if (j(res) !== j({ ok: false, reason: 'unavailable', message: UNAVAILABLE })) wrong.push(`${what}:${j(res)}`);
      }
      const after = files(r.dir).map(f => fs.readFileSync(path.join(r.dir, f), 'utf8'));
      // the kept copy is still the one the next 304 refers to
      r.clock.t += DATASET_FLOOR_MS[NOW];
      fake.script('GET', datasetPath(NOW), notModifiedReply('"11111111111111111111111111111111"'));
      const n = fake.requests.length;
      const res = okOf(await r.b.dataset(A, NOW));
      // and with no copy at all, a bad file writes nothing
      const fresh = rig(fake);
      fake.script('GET', datasetPath(NOW), datasetReply(file(HOUR)));
      const none = await fresh.b.dataset(A, NOW);
      check('DS-format-check: a format mismatch, a non-integer version, a non-object or bad JSON is unavailable; the old copy stays (disk unchanged, the next 304 serves it); no copy writes nothing',
        wrong.length === 0 && j(before) === j(after) && before.length === 2 && !!res && j(res.data) === j(file(NOW)) && reqs(fake, n)[0]?.headers['if-none-match'] === '"11111111111111111111111111111111"'
        && j(none) === j({ ok: false, reason: 'unavailable', message: UNAVAILABLE }) && !fs.existsSync(fresh.dir), j({ wrong, res, none }));
    }

    // DS-cap-4MiB: a file over 4 MiB is unavailable and is not kept; one of exactly 4 MiB is fine
    {
      const sized = (name: string, bytes: number): string => {
        const head = JSON.stringify({ format: name, version: 1, pad: '' });
        return head.slice(0, -2) + 'x'.repeat(bytes - head.length) + '"}';
      };
      const MiB4 = 4 * 1024 * 1024, exact = sized(PROFILE, MiB4), over = sized(PROFILE, MiB4 + 1);
      const r = rig(fake);
      fake.script('GET', datasetPath(PROFILE), datasetReply(over));
      const big = await r.b.dataset(A, PROFILE);
      const r2 = rig(fake);
      fake.script('GET', datasetPath(PROFILE), datasetReply(exact));
      const fits = await r2.b.dataset(A, PROFILE);
      check('DS-cap-4MiB: a body of 4 MiB + 1 byte is unavailable and nothing is written; exactly 4 MiB is served',
        DATASET_LIMITS.maxBytes === 4 * 1024 * 1024 && Buffer.byteLength(over) === MiB4 + 1 && Buffer.byteLength(exact) === MiB4
        && j(big) === j({ ok: false, reason: 'unavailable', message: UNAVAILABLE }) && !fs.existsSync(r.dir) && fits.ok && fs.existsSync(path.join(r2.dir, `${PROFILE}.json`)), j(big));
    }

    // DS-stale-on-failure: the server gone after one success: the kept copy, stale; a 5xx the same; no copy is unavailable
    {
      const own = await startFakeAi();
      const r = rig(own);
      own.script('GET', datasetPath(NOW), datasetReply(file(NOW)));
      await r.b.dataset(A, NOW);
      await own.close();
      r.clock.t += DATASET_FLOOR_MS[NOW];
      const down = await r.b.dataset(A, NOW);
      r.clock.t += 1_000;
      const again = await r.b.dataset(A, NOW); // inside the floor of the failed try: the same answer, no new try
      const r5 = rig(fake);
      fake.script('GET', datasetPath(HOUR), datasetReply(file(HOUR)));
      await r5.b.dataset(A, HOUR);
      r5.clock.t += DATASET_FLOOR_MS[HOUR];
      const n = fake.requests.length;
      const five = await r5.b.dataset(A, HOUR); // nothing scripted: the fake answers 500
      const cold = rig({ base: own.base });
      const nothing = await cold.b.dataset(A, NOW);
      const d = okOf(down), a = okOf(again), f = okOf(five);
      check('DS-stale-on-failure: after one success a server that is down (or a 500) answers ok: true, stale: true with the kept copy and its old fetchedAt; without a copy unavailable',
        !!d && d.stale === true && d.fetchedAt === T0 && j(d.data) === j(file(NOW)) && !!a && a.stale === true && !!f && f.stale === true && f.fetchedAt === T0 && reqs(fake, n).length === 1
        && j(nothing) === j({ ok: false, reason: 'unavailable', message: UNAVAILABLE }), j({ down, five, nothing }));
    }

    // DS-disk-restart: a new broker over the same directory serves the kept copy before any request, then revalidates with the stored ETag
    {
      const r = rig(fake);
      fake.script('GET', datasetPath(NOW), datasetReply(file(NOW), { etag: '"22222222222222222222222222222222"' }));
      await r.b.dataset(A, NOW);
      const leftovers = files(r.dir).filter(f => !/^intel-gates-now(\.meta)?\.json$/.test(f));
      const r2 = rig(fake, r.dir);
      r2.clock.t = T0 + 10_000;
      const n = fake.requests.length;
      const first = okOf(await r2.b.dataset(B, NOW));
      const quiet = reqs(fake, n).length;
      r2.clock.t = T0 + DATASET_FLOOR_MS[NOW];
      fake.script('GET', datasetPath(NOW), notModifiedReply('"22222222222222222222222222222222"'));
      const later = okOf(await r2.b.dataset(B, NOW));
      const q = reqs(fake, n);
      const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'ai', 'datasets.ts'), 'utf8');
      check('DS-disk-restart: a new broker serves the disk copy with its fetchedAt and sends nothing inside the floor; after it, If-None-Match is the stored ETag; written by temp file and rename, no temp left',
        !!first && first.fetchedAt === T0 && first.stale === false && j(first.data) === j(file(NOW)) && quiet === 0 && !!later && q.length === 1
        && q[0].headers['if-none-match'] === '"22222222222222222222222222222222"' && later.fetchedAt === T0 + DATASET_FLOOR_MS[NOW] && leftovers.length === 0
        && /writeFileAtomicAsync\(this\.file\(name\)/.test(src) && /writeFileAtomicAsync\(this\.metaFile\(name\)/.test(src), j({ first, quiet, leftovers }));
    }

    // DS-atomic-replace: a refresh replaces each file by rename (a new file), never by writing the old one in place: a hard link to the old file keeps the old bytes
    {
      const r = rig(fake);
      fake.script('GET', datasetPath(NOW), datasetReply(file(NOW, 'a')));
      await r.b.dataset(A, NOW);
      const data = path.join(r.dir, `${NOW}.json`), meta = path.join(r.dir, `${NOW}.meta.json`);
      const oldData = fs.readFileSync(data, 'utf8'), oldMeta = fs.readFileSync(meta, 'utf8');
      fs.linkSync(data, path.join(r.dir, 'old-data.link'));
      fs.linkSync(meta, path.join(r.dir, 'old-meta.link'));
      r.clock.t += DATASET_FLOOR_MS[NOW];
      fake.script('GET', datasetPath(NOW), datasetReply(file(NOW, 'b')));
      const res = okOf(await r.b.dataset(A, NOW));
      check('DS-atomic-replace: a new download replaces the data and the meta by temp file and rename (a hard link to the old files keeps the old bytes), and no temp file is left',
        !!res && j(res.data) === j(file(NOW, 'b')) && fs.readFileSync(path.join(r.dir, 'old-data.link'), 'utf8') === oldData && fs.readFileSync(path.join(r.dir, 'old-meta.link'), 'utf8') === oldMeta
        && fs.readFileSync(data, 'utf8') === JSON.stringify(file(NOW, 'b')) && fs.readFileSync(meta, 'utf8') !== oldMeta && !files(r.dir).some(f => f.endsWith('.tmp')), j(files(r.dir)));
      // a 304 rewrites the meta alone, also by rename
      const metaBefore304 = fs.readFileSync(meta, 'utf8');
      fs.linkSync(meta, path.join(r.dir, 'meta-before-304.link'));
      r.clock.t += DATASET_FLOOR_MS[NOW];
      fake.script('GET', datasetPath(NOW), notModifiedReply('"x"'));
      const kept = okOf(await r.b.dataset(A, NOW));
      check('DS-atomic-replace-304: a 304 replaces the meta by temp file and rename as well (a hard link keeps the meta before it); the data file stays',
        !!kept && kept.fetchedAt === r.clock.t && fs.readFileSync(path.join(r.dir, 'meta-before-304.link'), 'utf8') === metaBefore304 && fs.readFileSync(meta, 'utf8') !== metaBefore304
        && fs.readFileSync(data, 'utf8') === JSON.stringify(file(NOW, 'b')) && !files(r.dir).some(f => f.endsWith('.tmp')), j(files(r.dir)));
    }

    // DS-atomic-symlink: a symlink planted at a temp-like path (the fixed `<file>.tmp`) does not redirect a write: the target outside stays as it was
    {
      const r = rig(fake);
      fake.clear('GET', datasetPath(NOW));
      fake.script('GET', datasetPath(NOW), datasetReply(file(NOW, 'a')));
      await r.b.dataset(A, NOW);
      const outside = path.join(root, `outside-${++seq}`);
      fs.mkdirSync(outside);
      const victims = [path.join(outside, 'victim-data'), path.join(outside, 'victim-meta')];
      for (const v of victims) fs.writeFileSync(v, 'untouched');
      const N1 = 'DS-atomic-symlink';
      if (symlinkOrSkip(N1, victims[0], path.join(r.dir, `${NOW}.json.tmp`)) && symlinkOrSkip(N1, victims[1], path.join(r.dir, `${NOW}.meta.json.tmp`))) {
        r.clock.t += DATASET_FLOOR_MS[NOW];
        fake.script('GET', datasetPath(NOW), datasetReply(file(NOW, 'b')));
        const res = okOf(await r.b.dataset(A, NOW));
        const data = path.join(r.dir, `${NOW}.json`);
        check('DS-atomic-symlink: with symlinks planted at <name>.json.tmp and <name>.meta.json.tmp, a new download writes the pair as regular files and the link targets keep their bytes',
          !!res && j(res.data) === j(file(NOW, 'b')) && victims.every(v => fs.readFileSync(v, 'utf8') === 'untouched') && fs.lstatSync(data).isFile()
          && fs.readFileSync(data, 'utf8') === JSON.stringify(file(NOW, 'b')) && fs.lstatSync(path.join(r.dir, `${NOW}.meta.json`)).isFile(),
          j({ res: !!res, victims: victims.map(v => fs.readFileSync(v, 'utf8').slice(0, 40)) }));
      }
    }

    // DS-temp-cleanup: a load removes the helper's leftover temp files (<name>.json.<pid>.<12 hex>.tmp, <name>.meta.json.<pid>.<12 hex>.tmp) of that name only
    {
      const r = rig(fake);
      fake.clear('GET', datasetPath(NOW));
      fake.script('GET', datasetPath(NOW), datasetReply(file(NOW)));
      await r.b.dataset(A, NOW);
      const outside = path.join(root, `outside-${++seq}`);
      fs.mkdirSync(outside);
      fs.writeFileSync(path.join(outside, 'target'), 'kept');
      const gone = [`${NOW}.json.4242.0123456789ab.tmp`, `${NOW}.meta.json.7.abcdefabcdef.tmp`, `${NOW}.json.8.000000000000.tmp`];
      const stays = [`${HOUR}.json.1.0123456789ab.tmp`, `${NOW}.json.tmp.keep`, `${NOW}.json.x.0123456789ab.tmp`, `${NOW}.json.1.0123456789AB.tmp`, 'notes.txt'];
      fs.writeFileSync(path.join(r.dir, gone[0]), 'partial');
      fs.writeFileSync(path.join(r.dir, gone[1]), 'partial');
      const linked = symlinkOrSkip('DS-temp-cleanup', path.join(outside, 'target'), path.join(r.dir, gone[2]));
      if (!linked) fs.writeFileSync(path.join(r.dir, gone[2]), 'partial');
      for (const f of stays) fs.writeFileSync(path.join(r.dir, f), 'other');
      const r2 = rig(fake, r.dir);
      r2.clock.t = T0 + 1_000;
      const res = okOf(await r2.b.dataset(B, NOW));
      const left = files(r.dir);
      if (linked) check('DS-temp-cleanup: a new broker deletes the leftover temp files of the name it loads (a planted temp-named symlink goes, its target stays) and leaves other names and other files alone',
        !!res && j(res.data) === j(file(NOW)) && gone.every(f => !left.includes(f)) && stays.every(f => left.includes(f)) && left.includes(`${NOW}.json`) && left.includes(`${NOW}.meta.json`)
        && fs.readFileSync(path.join(outside, 'target'), 'utf8') === 'kept', j(left));
    }

    // DS-corrupt-disk: a missing, unreadable or mismatched pair is deleted and treated as empty (no If-None-Match goes out)
    {
      const cases: [string, (dir: string) => void][] = [
        ['meta not JSON', dir => fs.writeFileSync(path.join(dir, `${NOW}.meta.json`), '{oops')],
        ['meta missing', dir => fs.rmSync(path.join(dir, `${NOW}.meta.json`))],
        ['data missing', dir => fs.rmSync(path.join(dir, `${NOW}.json`))],
        ['data not JSON', dir => fs.writeFileSync(path.join(dir, `${NOW}.json`), '{"format":')],
        ['data of another file', dir => fs.writeFileSync(path.join(dir, `${NOW}.json`), JSON.stringify(file(NOW, 'b')))],
        ['data of another format', dir => fs.writeFileSync(path.join(dir, `${NOW}.json`), JSON.stringify(file(HOUR)))],
        ['meta fetchedAt a string', dir => { const m = readMeta(dir, NOW); fs.writeFileSync(path.join(dir, `${NOW}.meta.json`), JSON.stringify({ ...m, fetchedAt: 'yesterday' })); }],
        ['meta etag with a line break', dir => { const m = readMeta(dir, NOW); fs.writeFileSync(path.join(dir, `${NOW}.meta.json`), JSON.stringify({ ...m, etag: '"a"\r\nX-API-Key: k' })); }],
      ];
      const wrong: string[] = [];
      let skipped = false;
      for (const [what, spoil] of cases) {
        const r = rig(fake);
        fake.script('GET', datasetPath(NOW), datasetReply(file(NOW)));
        await r.b.dataset(A, NOW);
        try { spoil(r.dir); } catch { wrong.push(`${what}:no pair to spoil`); continue; }
        const r2 = rig(fake, r.dir);
        const n = fake.requests.length;
        const res = await r2.b.dataset(A, NOW); // nothing scripted: a 500, so only the load can have deleted the bad pair
        const q = reqs(fake, n);
        if (!(j(res) === j({ ok: false, reason: 'unavailable', message: UNAVAILABLE }) && q.length === 1 && q[0].headers['if-none-match'] === undefined && files(r.dir).length === 0)) {
          wrong.push(`${what}:${j(res)}:${q.length}:${files(r.dir).join('|')}`);
        }
      }
      check('DS-corrupt-disk: a bad meta, a lone half, unreadable data, data from another download or format: both files are deleted at load (a 500 follows) and the dataset is unavailable', wrong.length === 0, wrong.join(' ; '));
    }

    // DS-disk-bounded: a half that is not a regular file of at most its cap is never read in full: an oversize data file, an oversize meta, a symlink
    // in place of either half (even to a good copy) or to /dev/zero: the pair is deleted (a link, not its target) and the dataset is empty
    {
      const cases: [string, (dir: string, outside: string) => boolean | void][] = [
        ['data over 4 MiB', dir => fs.truncateSync(path.join(dir, `${NOW}.json`), DATASET_LIMITS.maxBytes + 1)],
        ['meta over its cap', dir => { const m = readMeta(dir, NOW); fs.writeFileSync(path.join(dir, `${NOW}.meta.json`), JSON.stringify({ ...m, pad: 'x'.repeat(8192) })); }],
        ['data a symlink to a good copy', (dir, outside) => { const f = path.join(dir, `${NOW}.json`); fs.renameSync(f, path.join(outside, 'data')); return symlinkOrSkip('DS-disk-bounded', path.join(outside, 'data'), f); }],
        ['meta a symlink to a good copy', (dir, outside) => { const f = path.join(dir, `${NOW}.meta.json`); fs.renameSync(f, path.join(outside, 'meta')); return symlinkOrSkip('DS-disk-bounded', path.join(outside, 'meta'), f); }],
      ];
      if (process.platform !== 'win32') cases.push(['data a symlink to /dev/zero', dir => { const f = path.join(dir, `${NOW}.json`); fs.rmSync(f); return symlinkOrSkip('DS-disk-bounded', '/dev/zero', f); }]);
      const wrong: string[] = [];
      let skipped = false;
      for (const [what, spoil] of cases) {
        const r = rig(fake);
        fake.clear('GET', datasetPath(NOW));
        fake.script('GET', datasetPath(NOW), datasetReply(file(NOW)));
        await r.b.dataset(A, NOW);
        const outside = path.join(root, `outside-${++seq}`);
        fs.mkdirSync(outside);
        if (spoil(r.dir, outside) === false) { skipped = true; continue; } // a symlink case without symlinks: SKIP printed, never counted as a pass
        const kept = files(outside).map(f => fs.readFileSync(path.join(outside, f), 'utf8'));
        const r2 = rig(fake, r.dir);
        const n = fake.requests.length;
        const res = await r2.b.dataset(A, NOW); // nothing scripted: a 500, so only the load can have deleted the bad pair
        const q = reqs(fake, n);
        const keptAfter = files(outside).map(f => fs.readFileSync(path.join(outside, f), 'utf8'));
        if (!(j(res) === j({ ok: false, reason: 'unavailable', message: UNAVAILABLE }) && q.length === 1 && q[0].headers['if-none-match'] === undefined && files(r.dir).length === 0 && j(kept) === j(keptAfter))) {
          wrong.push(`${what}:${j(res)}:${q.length}:${files(r.dir).join('|')}`);
        }
      }
      if (skipped && wrong.length === 0) { /* the SKIP line stands in for the PASS */ } else check('DS-disk-bounded: an oversize data file or meta, or a symlink in place of either half (to a good copy, or to /dev/zero off Windows), deletes the pair at load (link targets kept; a 500 follows) and the dataset is unavailable',
        wrong.length === 0, wrong.join(' ; '));
    }

    // DS-profile-010: a beta 0.1.0 profile (no datasets/) works, and nothing is created until the first 200
    {
      const userData = path.join(root, `profile-010-${++seq}`);
      for (const f of ['ai/settings.json', 'plugins/installed/.keep', 'character-order.json', 'window-state.json']) {
        fs.mkdirSync(path.dirname(path.join(userData, f)), { recursive: true });
        fs.writeFileSync(path.join(userData, f), '{}');
      }
      const ctx: PathCtx = { isPackaged: true, resourcesPath: '/nonexistent', dirname: '/nonexistent', platform: 'linux', env: {}, userData, testBuild: false };
      const dir = datasetsDir(ctx);
      const tree = (): string[] => (fs.readdirSync(userData, { recursive: true }) as string[]).map(String).sort();
      const before = tree();
      const r = rig(fake, dir);
      fake.script('GET', datasetPath(NOW), datasetMissingReply());
      const a = await r.b.dataset(A, NOW);
      r.clock.t += DATASET_FLOOR_MS[NOW];
      const b = await r.b.dataset(A, NOW); // nothing scripted: a 500
      const untouched = j(tree()) === j(before);
      r.clock.t += DATASET_FLOOR_MS[NOW];
      fake.script('GET', datasetPath(NOW), datasetReply(file(NOW)));
      const c = await r.b.dataset(A, NOW);
      check('DS-profile-010: datasetsDir is <userData>/datasets; over a 0.1.0-shaped profile a 404 and a 500 create nothing, the first 200 creates datasets/ with the pair only',
        dir === path.join(userData, 'datasets') && untouched && !a.ok && !b.ok && c.ok && j(files(dir)) === j([`${NOW}.json`, `${NOW}.meta.json`])
        && j(tree().filter(f => !f.startsWith('datasets'))) === j(before), j({ dir, untouched, a, b, c, files: files(dir) }));
    }

    // DS-bad-name: an unknown name is bad_params and nothing is sent
    {
      const r = rig(fake);
      const n = fake.requests.length;
      const codes: string[] = [];
      for (const nm of ['intel-gates', 'intel-gates-now/../x', 'INTEL-GATES-NOW', '', 'intel-gates-now.json', '__proto__', 7, null] as unknown[]) codes.push(await codeOf(r.b.dataset(A, nm as string)));
      check('DS-bad-name: every name outside the three is bad_params and nothing is sent', codes.every(c => c === 'bad_params') && fake.requests.length === n, codes.join());
    }

    // DS-rate-60: 60 calls a minute per plugin, cached answers included; the 61st is rate_limited; another plugin is not affected
    {
      const r = rig(fake);
      fake.script('GET', datasetPath(NOW), datasetReply(file(NOW)));
      const codes: string[] = [];
      for (let i = 0; i < 61; i++) { r.clock.t += 10; codes.push(await codeOf(r.b.dataset(A, NOW))); }
      const other = await codeOf(r.b.dataset(B, NOW));
      r.clock.t += 60_000;
      const later = await codeOf(r.b.dataset(A, NOW));
      check('DS-rate-60: 60 calls in a minute answer (59 of them cached), the 61st is rate_limited, plugin B still answers, and a minute later A answers again',
        DATASET_LIMITS.perMinute === 60 && codes.slice(0, 60).every(c => c === 'ok') && codes[60] === 'rate_limited' && other === 'ok' && later === 'ok', `${codes.filter(c => c === 'ok').length} ok, last ${codes[60]}, B ${other}, later ${later}`);
    }
  } finally { await fake.close(); }
}

// ---- the host method: Dispatcher -> registerDatasetMethods -> DatasetBroker ----
const man = (id: string): ManifestV1 => ({ id, version: '1.0.0', esiCompatibilityDate: '2026-05-01' } as unknown as ManifestV1);
const grant = (network: string[]): Granted => ({ ...emptyGranted(), network });
const ctxFor = (id: string, network: string[]): CallCtx => ({ manifest: man(id), granted: grant(network), cynod: new FakeCynod(), emit: () => undefined });

// ---- the hub price table: the market.hubs pack door of the same fetcher ----
const P15 = 15 * 60_000, P10 = 10 * 60_000;
const iso = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
/** A table built at `at` whose next build is `period` later. */
const hubBody = (at: number, period = P15, tag = 0): Record<string, unknown> => marketHubsTable({ builtAt: iso(at), nextBuildAt: iso(at + period), tag });
const hubText = (at: number, period = P15, tag = 0): string => JSON.stringify(hubBody(at, period, tag));
type HubErr = { code?: string; message?: string; retryAt?: unknown };
const rejection = (p: Promise<unknown>): Promise<HubErr | 'resolved'> => p.then(() => 'resolved' as const, (e: HubErr) => ({ code: e?.code, message: e?.message, retryAt: e?.retryAt }));
const hubReqs = (fake: FakeAi, from = 0) => fake.requests.slice(from).filter(q => q.path === marketHubsPath);
const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');
const fileBytes = (dir: string): string => j(files(dir).map(f => [f, sha(fs.readFileSync(path.join(dir, f)))]));

/** Runs one check block; an exception in it is that block's FAIL, not the end of the run. */
async function guard(label: string, block: () => Promise<void>): Promise<void> {
  try { await block(); } catch (e) { check(`${label}: the block threw`, false, String((e as { code?: string; message?: string })?.code ?? (e as Error)?.message ?? e)); }
}

async function hubChecks(): Promise<void> {
  const fake = await startFakeAi();
  try {
    // HUB-not-a-dataset: market-hubs is not a DatasetName; through dataapi.dataset it is an unknown name (bad_params), and nothing is sent
    await guard('HUB-not-a-dataset', async () => {
      const r = rig(fake);
      const n = fake.requests.length;
      const codes = [await codeOf(r.b.dataset(A, MARKET_HUBS)), await codeOf(r.b.dataset(A, 'market.hubs')), await codeOf(r.b.dataset(A, 'market-hubs.json'))];
      check('HUB-not-a-dataset: market-hubs (and market.hubs, market-hubs.json) through dataapi.dataset is bad_params, DATASET_NAMES has only the intel names, nothing is sent',
        codes.every(c => c === 'bad_params') && j(DATASET_NAMES) === j([NOW, HOUR, PROFILE]) && fake.requests.length === n, codes.join());
    });

    // HUB-lazy: nothing is sent before the first getPack: not at construction, not for packVersion, not for an intel dataset call; the first getPack sends one request
    await guard('HUB-lazy', async () => {
      const r = rig(fake);
      const n = fake.requests.length;
      const info = await rejection(r.b.hubPack.info());
      fake.script('GET', datasetPath(NOW), datasetReply(file(NOW)));
      await r.b.dataset(A, NOW);
      const before = hubReqs(fake, n).length, intel = fake.requests.length - n;
      fake.script('GET', marketHubsPath, marketHubsReply(hubText(T0)));
      const got = await r.b.hubPack.get();
      check('HUB-lazy (H2.3): construction, packVersion and an intel call send no hub request (packVersion rejects unavailable without retryAt); the first getPack sends one',
        info !== 'resolved' && info.code === 'unavailable' && info.retryAt === undefined && before === 0 && intel === 1 && hubReqs(fake, n).length === 1 && got.version === iso(T0),
        j({ info, before, intel }));
    });

    // HUB-first-get: the copy is the raw bytes with their SHA-256 and size; the version is builtAt as the table gave it; gzip on the wire, inflated before use
    await guard('HUB-first-get', async () => {
      const r = rig(fake);
      const text = hubText(T0);
      fake.script('GET', marketHubsPath, marketHubsReply(text, { gzip: true }));
      const n = fake.requests.length;
      const got = await r.b.hubPack.get();
      const info = await r.b.hubPack.info();
      const q = hubReqs(fake, n);
      check('HUB-first-get: getPack answers { id, version = builtAt, sha256 and size of the inflated bytes, bytes } with no retryAt; packVersion the same without bytes; the bytes are a fresh Uint8Array',
        got.id === 'market.hubs' && got.version === iso(T0) && got.sha256 === sha(text) && got.size === Buffer.byteLength(text) && Buffer.from(got.bytes).toString() === text
        && !('retryAt' in got) && got.bytes.byteOffset === 0 && !Buffer.isBuffer(got.bytes) && j(info) === j({ id: 'market.hubs', version: iso(T0), sha256: sha(text), size: Buffer.byteLength(text) }) && q.length === 1,
        j({ info, n: q.length }));
      const again = await r.b.hubPack.get();
      check('HUB-copy-per-call: each getPack gets its own copy of the bytes', again.bytes !== got.bytes && again.bytes.buffer !== got.bytes.buffer && Buffer.from(again.bytes).toString() === text);
    });

    // The privacy rule: two profiles (different folders, different host versions, different callers) send byte-identical requests
    await guard('H2.1 and the privacy rule', async () => {
      const one = rig(fake, path.join(root, 'profile-one', 'datasets'));
      const two = rig(fake, path.join(root, 'profile-two-other-user', 'datasets'));
      const b1 = new DatasetBroker({ base: fake.base, dir: one.dir, now: () => one.clock.t, userAgent: 'EVE-Cyno/0.1.0' });
      const b2 = new DatasetBroker({ base: fake.base, dir: two.dir, now: () => two.clock.t, userAgent: 'EVE-Cyno/9.9.9-other' });
      const text = hubText(T0);
      const n = fake.requests.length;
      fake.script('GET', marketHubsPath, marketHubsReply(text));
      await b1.hubPack.get();
      fake.script('GET', marketHubsPath, marketHubsReply(text));
      await b2.hubPack.get();
      one.clock.t = two.clock.t = T0 + P15;
      fake.script('GET', marketHubsPath, notModifiedReply(marketHubsEtag(text), 900));
      await b1.hubPack.get();
      fake.script('GET', marketHubsPath, notModifiedReply(marketHubsEtag(text), 900));
      await b2.hubPack.get();
      const q = hubReqs(fake, n).map(x => j({ method: x.method, path: x.path, headers: x.headers, body: x.body }));
      const wire = j(fake.requests.slice(n));
      const h = hubReqs(fake, n)[0]?.headers ?? {};
      check('HUB-two-profiles-identical (H2.1): the first request of each profile is byte-identical, and so is the revalidation (the same public ETag); the User-Agent is the constant, not the host version',
        q.length === 4 && q[0] === q[1] && q[2] === q[3] && h['user-agent'] === MARKET_HUBS_USER_AGENT && MARKET_HUBS_USER_AGENT === 'EVE-Cyno'
        && hubReqs(fake, n)[2].headers['if-none-match'] === marketHubsEtag(text), q.join('\n').slice(0, 600));
      check('HUB-privacy: the request is a GET of the fixed path with no query and no body, and only host, user-agent, accept, accept-encoding, connection (and If-None-Match on a revalidation); no plugin id, profile folder or host version in it',
        hubReqs(fake, n).every(x => x.method === 'GET' && x.path === '/v1/datasets/market-hubs.json' && x.body === null && x.headers['x-api-key'] === undefined && x.headers.cookie === undefined
          && x.headers.accept === '*/*' && x.headers['accept-encoding'] === 'gzip' && Object.keys(x.headers).filter(k => k !== 'if-none-match').sort().join() === 'accept,accept-encoding,connection,host,user-agent')
        && !/profile-one|profile-two|other-user|0\.1\.0|9\.9\.9|dev\.example/.test(wire), wire.slice(0, 400));
    });

    // HUB-intel-unchanged: an intel request is what it was before the hub door: host, user-agent (the host's versioned one), accept, connection; no Accept-Encoding
    await guard('HUB-intel-unchanged', async () => {
      const r = rig(fake);
      fake.script('GET', datasetPath(PROFILE), datasetReply(file(PROFILE)));
      const n = fake.requests.length;
      await r.b.dataset(A, PROFILE);
      const h = fake.requests[n]?.headers ?? {};
      check('HUB-intel-unchanged: an intel dataset request still has exactly accept, connection, host and the host User-Agent (no Accept-Encoding, no Retry-After reading)',
        Object.keys(h).sort().join() === 'accept,connection,host,user-agent' && h['user-agent'] === UA && h.accept === '*/*', j(h));
    });

    // HUB-fresh: inside the held table's nextBuildAt getPack sends nothing and refreshPack refuses fresh with nextAt = the body's nextBuildAt (epoch ms)
    await guard('HUB-fresh', async () => {
      const r = rig(fake);
      fake.script('GET', marketHubsPath, marketHubsReply(hubText(T0, P10)));
      await r.b.hubPack.get();
      const n = fake.requests.length;
      r.clock.t = T0 + P10 - 1;
      const got = await r.b.hubPack.get();
      const refresh = await r.b.hubPack.refresh();
      check('HUB-fresh: one ms before nextBuildAt getPack answers the copy and refreshPack answers { ok: false, reason: fresh, nextAt: Date.parse(nextBuildAt) }; neither sends a request',
        got.version === iso(T0) && j(refresh) === j({ ok: false, reason: 'fresh', nextAt: Date.parse(iso(T0 + P10)) }) && fake.requests.length === n, j(refresh));
    });

    // HUB-floor: at nextBuildAt getPack downloads; a 304 is a success (no retryAt, the copy and its version stay); the next download waits the table period after it
    await guard('HUB-floor', async () => {
      const r = rig(fake);
      const text = hubText(T0, P10);
      r.clock.t = T0 + 120_000; // the first copy is downloaded 2 min into the table's period
      fake.script('GET', marketHubsPath, marketHubsReply(text));
      await r.b.hubPack.get();
      const steps: string[] = [];
      const at = async (t: number, reply: FakeReply | null): Promise<string> => {
        r.clock.t = t;
        if (reply) fake.script('GET', marketHubsPath, reply);
        const n = hubReqs(fake).length;
        const g = await r.b.hubPack.get();
        fake.clear('GET', marketHubsPath);
        const s = `${t - T0}:${hubReqs(fake).length - n}:${g.version === iso(T0) ? 'v0' : g.version === iso(T0 + P10) ? 'v1' : g.version}:${g.retryAt ?? '-'}`;
        steps.push(s);
        return s;
      };
      const nm = marketHubsNotModifiedReply(marketHubsEtag(text)); // no Date (not the wall clock): no earlier retry (HUB-soon-*)
      await at(T0 + P10 - 1, nm);           // fresh: nothing
      await at(T0 + P10, nm);               // due (the copy came before nextBuildAt): a 304
      await at(T0 + P10 + 1, nm);           // the floor: a 304 at nextBuildAt brought no newer table
      await at(T0 + 2 * P10 - 1, nm);       // still inside the period after that 304
      await at(T0 + 2 * P10, marketHubsReply(hubText(T0 + P10, P10))); // a period after the 304: downloads, a newer table
      await at(T0 + 2 * P10 + 1, nm);       // the new table is fresh until T0 + 2 * P10 + P10
      const meta = readMeta(r.dir, MARKET_HUBS);
      check('HUB-floor (H2.5): the first download before nextBuildAt does not delay the next; at nextBuildAt a 304 keeps the copy and version with no retryAt; then nothing for one table period (10 min from the body); then the new table',
        j(steps) === j([`${P10 - 1}:0:v0:-`, `${P10}:1:v0:-`, `${P10 + 1}:0:v0:-`, `${2 * P10 - 1}:0:v0:-`, `${2 * P10}:1:v1:-`, `${2 * P10 + 1}:0:v1:-`]) && meta.fetchedAt === T0 + 2 * P10,
        steps.join(' '));
    });

    // HUB-backoff-no-copy: no copy and a 503 with Retry-After: getPack and packVersion reject unavailable with retryAt; before it getPack rejects at once and sends nothing
    await guard('HUB-backoff-no-copy', async () => {
      const r = rig(fake);
      fake.script('GET', marketHubsPath, marketHubsUnavailableReply('120'));
      const first = await rejection(r.b.hubPack.get());
      const n = fake.requests.length;
      r.clock.t = T0 + 119_999;
      fake.script('GET', marketHubsPath, marketHubsReply(hubText(T0)));
      const early = await rejection(r.b.hubPack.get());
      const info = await rejection(r.b.hubPack.info());
      const refresh = await r.b.hubPack.refresh();
      const sentEarly = fake.requests.length - n;
      r.clock.t = T0 + 120_000;
      const late = await r.b.hubPack.get();
      const want = { code: 'unavailable', message: 'data pack unavailable', retryAt: T0 + 120_000 };
      check('HUB-backoff-no-copy (H2.5): a 503 with Retry-After: 120 rejects { unavailable, retryAt = then + 120 s }; 1 ms before it getPack and packVersion reject the same at once, refreshPack is retry_later, nothing is sent; at retryAt getPack downloads',
        j(first) === j(want) && j(early) === j(want) && j(info) === j(want) && j(refresh) === j({ ok: false, reason: 'retry_later', retryAt: T0 + 120_000 }) && sentEarly === 0
        && late.version === iso(T0) && !('retryAt' in late) && fake.requests.length - n === 1, j({ first, early, info, refresh, sentEarly }));
    });

    // HUB-backoff-default: no copy and no Retry-After (a 500, the server gone): the hub build period, 15 min; no 60 s minimum anywhere
    await guard('HUB-backoff-default', async () => {
      const ok: string[] = [];
      for (const [what, reply] of [['500', jsonReply({ error: 'x' }, 500)], ['503 without Retry-After', marketHubsUnavailableReply()], ['Retry-After 0', marketHubsUnavailableReply('0')],
        ['Retry-After in the past', marketHubsUnavailableReply('Thu, 01 Jan 2026 00:00:00 GMT')], ['Retry-After not a time', marketHubsUnavailableReply('soon')]] as const) {
        const r = rig(fake);
        fake.script('GET', marketHubsPath, reply);
        const e = await rejection(r.b.hubPack.get());
        if (e === 'resolved' || e.retryAt !== T0 + MARKET_HUBS_LIMITS.defaultPeriodMs) ok.push(`${what}:${j(e)}`);
      }
      const off = rig({ base: 'http://127.0.0.1:9' });
      const e = await rejection(off.b.hubPack.get());
      if (e === 'resolved' || e.retryAt !== T0 + 60_000) ok.push(`offline:${j(e)}`);
      check('HUB-backoff-default (H2.5): with no copy, a 500, a 503 without Retry-After, a Retry-After of 0, in the past or not a time back off the hub build period (15 min = 900 000 ms); no server at all backs off 60 s',
        ok.length === 0 && MARKET_HUBS_LIMITS.defaultPeriodMs === 900_000, ok.join(' ; '));
      const r = rig(fake);
      fake.script('GET', marketHubsPath, marketHubsUnavailableReply('1'));
      const short = await rejection(r.b.hubPack.get());
      const date = rig(fake);
      fake.script('GET', marketHubsPath, marketHubsUnavailableReply(new Date(T0 + 45_000).toUTCString()));
      const dated = await rejection(date.b.hubPack.get());
      check('HUB-backoff-retry-after (items 29-30): Retry-After: 1 gives retryAt one second on (no 60 s minimum); an HTTP date gives that time',
        short !== 'resolved' && short.retryAt === T0 + 1000 && dated !== 'resolved' && dated.retryAt === T0 + 45_000, j([short, dated]));
    });

    // HUB-backoff-with-copy: a held table and a failed download at nextBuildAt: the copy answers with retryAt = then + the table's own period (10 min from the body)
    await guard('HUB-backoff-with-copy', async () => {
      const r = rig(fake);
      fake.script('GET', marketHubsPath, marketHubsReply(hubText(T0, P10)));
      await r.b.hubPack.get();
      r.clock.t = T0 + P10;
      fake.script('GET', marketHubsPath, jsonReply({ error: 'x' }, 500));
      const failed = await r.b.hubPack.get();
      const n = fake.requests.length;
      r.clock.t = T0 + 2 * P10 - 1;
      const inside = await r.b.hubPack.get();
      const info = await r.b.hubPack.info();
      const refresh = await r.b.hubPack.refresh();
      const sent = fake.requests.length - n;
      r.clock.t = T0 + 2 * P10;
      fake.script('GET', marketHubsPath, marketHubsReply(hubText(T0 + P10, P10)));
      const after = await r.b.hubPack.get();
      const afterInfo = await r.b.hubPack.info();
      check('HUB-backoff-with-copy (H2.5): after a 500 at nextBuildAt getPack and packVersion answer the held copy with retryAt = then + 10 min; inside it nothing is sent and refreshPack is retry_later; at retryAt the next table, and retryAt is gone',
        failed.version === iso(T0) && failed.retryAt === T0 + 2 * P10 && inside.retryAt === T0 + 2 * P10 && info.retryAt === T0 + 2 * P10 && j(refresh) === j({ ok: false, reason: 'retry_later', retryAt: T0 + 2 * P10 })
        && sent === 0 && after.version === iso(T0 + P10) && !('retryAt' in after) && !('retryAt' in afterInfo), j({ failed: failed.retryAt, refresh, sent, after: after.version }));
    });

    // HUB-bad-table: a bad table is refused whole, the held copy stays in memory and on disk, and the back-off starts
    await guard('HUB-bad-table', async () => {
      const good = hubBody(T0, P10);
      const variants: [string, (b: Record<string, unknown>) => unknown][] = [
        ['not JSON', () => '{"format":"market-hubs",'], ['another format', b => ({ ...b, format: 'intel-gates-now' })], ['version 2', b => ({ ...b, version: 2 })],
        ['version "1"', b => ({ ...b, version: '1' })], ['builtAt not UTC', b => ({ ...b, builtAt: '2027-01-15T08:00:00+01:00' })],
        ['nextBuildAt not after builtAt', b => ({ ...b, nextBuildAt: b.builtAt })],
        ['a period of 1 s', b => ({ ...b, nextBuildAt: iso(Date.parse(b.builtAt as string) + 1000) })],
        ['a period 1 s under 5 min', b => ({ ...b, nextBuildAt: iso(Date.parse(b.builtAt as string) + 5 * 60_000 - 1000) })],
        ['four hubs', b => ({ ...b, hubs: (b.hubs as unknown[]).slice(0, 4) })], ['hubs out of order', b => ({ ...b, hubs: [...(b.hubs as unknown[])].reverse() })],
        ['a wrong station', b => ({ ...b, hubs: (b.hubs as Record<string, unknown>[]).map((h, i) => (i === 2 ? { ...h, station: 60011867 } : h)) })],
        ['a bad asOf', b => ({ ...b, hubs: (b.hubs as Record<string, unknown>[]).map((h, i) => (i === 4 ? { ...h, asOf: 'yesterday' } : h)) })],
        ...(['ids not ascending', 'a price of 0', 'a negative volume', 'a fractional volume', 'columns of two lengths', 'a type id of 0'] as const).map((what): [string, (b: Record<string, unknown>) => unknown] => [what, b => ({
          ...b, hubs: (b.hubs as Record<string, unknown>[]).map((h, i) => {
            if (i !== 1) return h;
            const t = { ...(h.types as Record<string, unknown[]>) };
            if (what === 'ids not ascending') t.id = [35, 34];
            if (what === 'a price of 0') t.sell = [0, 9.1];
            if (what === 'a negative volume') t.sellVolume = [-1, 5000];
            if (what === 'a fractional volume') t.buyVolume = [0.5, 0];
            if (what === 'columns of two lengths') t.buy = [4];
            if (what === 'a type id of 0') t.id = [0, 35];
            return { ...h, types: t };
          }),
        })]),
        ['no rows at all', b => ({ ...b, hubs: (b.hubs as Record<string, unknown>[]).map(h => ({ ...h, types: { id: [], sell: [], buy: [], sellVolume: [], buyVolume: [] } })) })],
        ['an older table', () => hubBody(T0 - P10, P10)],
      ];
      const wrong: string[] = [];
      for (const [what, make] of variants) {
        const r = rig(fake);
        fake.script('GET', marketHubsPath, marketHubsReply(JSON.stringify(good)));
        const before = await r.b.hubPack.get();
        const disk = fileBytes(r.dir);
        r.clock.t = T0 + P10;
        const bad = make(good);
        fake.script('GET', marketHubsPath, marketHubsReply(typeof bad === 'string' ? bad : JSON.stringify(bad)));
        const after = await r.b.hubPack.get();
        const restart = new DatasetBroker({ base: fake.base, dir: r.dir, now: () => r.clock.t - P10 + 1, userAgent: UA });
        const kept = await restart.hubPack.info();
        if (!(after.version === before.version && after.sha256 === before.sha256 && Buffer.from(after.bytes).equals(Buffer.from(before.bytes)) && after.retryAt === T0 + 2 * P10
          && fileBytes(r.dir) === disk && kept.sha256 === before.sha256)) wrong.push(`${what}:${j({ v: after.version, retryAt: after.retryAt, disk: fileBytes(r.dir) === disk })}`);
      }
      const none = rig(fake);
      fake.script('GET', marketHubsPath, marketHubsReply(JSON.stringify({ ...good, version: 2 })));
      const noCopy = await rejection(none.b.hubPack.get());
      check(`HUB-bad-table (H2.2): each of ${variants.length} bad tables is refused whole: the held copy (bytes, sha256, version) answers with retryAt, both files on disk keep their bytes, a restart serves the old copy; with no copy a bad table is unavailable with retryAt and nothing is written`,
        wrong.length === 0 && noCopy !== 'resolved' && noCopy.code === 'unavailable' && noCopy.retryAt === T0 + P15 && files(none.dir).length === 0, wrong.join(' ; ') || j(noCopy));
    });

    // HUB-cap-16MiB and gzip: a body that inflates past 16 MiB is refused (the old copy stays); the cap is the host pack cap, the server's MarketHubsMaxBytes
    await guard('HUB-cap-16MiB and gzip', async () => {
      const r = rig(fake);
      fake.script('GET', marketHubsPath, marketHubsReply(hubText(T0, P10), { gzip: true }));
      await r.b.hubPack.get();
      r.clock.t = T0 + P10;
      const bomb = zlib.gzipSync(Buffer.alloc(MAX_PACK_BYTES + 1, 0x20));
      fake.script('GET', marketHubsPath, { status: 200, headers: { 'content-type': 'application/json', 'content-encoding': 'gzip', etag: 'W/"b"' }, chunks: [bomb] });
      const after = await r.b.hubPack.get();
      check('HUB-cap-16MiB: MARKET_HUBS_LIMITS.maxBytes is MAX_PACK_BYTES (16 MiB); a gzip body of a few KiB that inflates to 16 MiB + 1 byte is too_large: the old copy answers with retryAt',
        MARKET_HUBS_LIMITS.maxBytes === MAX_PACK_BYTES && MAX_PACK_BYTES === 16 * 1024 * 1024 && bomb.length < 100_000 && after.version === iso(T0) && after.retryAt === T0 + 2 * P10
        && r.logs.some(l => l === `datasets: name=${MARKET_HUBS} status=too_large ms=0`), j(r.logs));
    });

    // HUB-refresh: past nextBuildAt the button downloads at once (joining a download already running); a failure answers unavailable with retryAt
    await guard('HUB-refresh', async () => {
      const r = rig(fake);
      fake.script('GET', marketHubsPath, marketHubsReply(hubText(T0, P10)));
      await r.b.hubPack.get();
      r.clock.t = T0 + P10;
      fake.script('GET', marketHubsPath, { ...marketHubsReply(hubText(T0 + P10, P10)), gapMs: 50 });
      const n = fake.requests.length;
      const [a, b, g] = await Promise.all([r.b.hubPack.refresh(), r.b.hubPack.refresh(), r.b.hubPack.get()]);
      const joined = fake.requests.length - n;
      r.clock.t = T0 + 2 * P10;
      fake.script('GET', marketHubsPath, marketHubsUnavailableReply('30'));
      const failed = await r.b.hubPack.refresh();
      const later = await r.b.hubPack.refresh();
      check('HUB-refresh: past nextBuildAt two presses and a getPack at once share one download and answer { ok: true, version }; a 503 with Retry-After: 30 answers unavailable with retryAt, the next press retry_later with the same time',
        j(a) === j({ ok: true, version: iso(T0 + P10) }) && j(b) === j(a) && g.version === iso(T0 + P10) && joined === 1
        && j(failed) === j({ ok: false, reason: 'unavailable', retryAt: T0 + 2 * P10 + 30_000 }) && j(later) === j({ ok: false, reason: 'retry_later', retryAt: T0 + 2 * P10 + 30_000 }), j({ a, b, joined, failed, later }));
      // The button never bypasses the floor. After a 304 at nextBuildAt getPack waits one table period, and so does
      // refreshPack: it refuses fresh with nextAt = the time the floor opens (that 304 + the table period) and sends nothing; at that time it downloads
      const s = rig(fake);
      const text = hubText(T0, P10);
      fake.script('GET', marketHubsPath, marketHubsReply(text));
      await s.b.hubPack.get();
      s.clock.t = T0 + P10;
      fake.script('GET', marketHubsPath, marketHubsNotModifiedReply(marketHubsEtag(text))); // no Date: no earlier retry (HUB-soon-*)
      await s.b.hubPack.get();
      s.clock.t = T0 + P10 + 1000;
      fake.script('GET', marketHubsPath, marketHubsReply(hubText(T0 + P10, P10)));
      const m = fake.requests.length;
      const pressed = await s.b.hubPack.refresh();
      const pressedAgain = await s.b.hubPack.refresh();
      s.clock.t = T0 + 2 * P10 - 1;
      const lastMs = await s.b.hubPack.refresh();
      const sent304 = fake.requests.length - m;
      s.clock.t = T0 + 2 * P10;
      const opened = await s.b.hubPack.refresh();
      const fresh304 = { ok: false, reason: 'fresh', nextAt: T0 + 2 * P10 };
      check('HUB-refresh-after-304 (H2 review, Important 1): after a 304 at nextBuildAt a press a second later, again, and 1 ms before the floor opens refuses { fresh, nextAt = the 304 + the table period } and sends nothing; at that time the press downloads the newer table',
        j(pressed) === j(fresh304) && j(pressedAgain) === j(fresh304) && j(lastMs) === j(fresh304) && sent304 === 0
        && j(opened) === j({ ok: true, version: iso(T0 + P10) }) && fake.requests.length - m === 1, j({ pressed, lastMs, sent304, opened }));
      fake.clear('GET', marketHubsPath);

      // The same for a 200 at or past nextBuildAt that brought no newer table (the same table again, e.g. no ETag kept) and for a newer table that is itself already
      // past its nextBuildAt (the client asked late, the server's build is late): the floor counts from that download
      const u = rig(fake);
      fake.script('GET', marketHubsPath, marketHubsReply(text, { etag: '' }));
      await u.b.hubPack.get();
      u.clock.t = T0 + P10;
      fake.script('GET', marketHubsPath, marketHubsReply(text, { etag: '' }));
      const same = await u.b.hubPack.get();
      u.clock.t = T0 + P10 + 1000;
      const k = fake.requests.length;
      const pressedSame = await u.b.hubPack.refresh();
      const gotSame = await u.b.hubPack.get();
      const sentSame = fake.requests.length - k;
      const w = rig(fake);
      fake.script('GET', marketHubsPath, marketHubsReply(text));
      await w.b.hubPack.get();
      w.clock.t = T0 + 3 * P10;
      fake.script('GET', marketHubsPath, marketHubsReply(hubText(T0 + P10, P10)));
      const late = await w.b.hubPack.get();
      w.clock.t = T0 + 3 * P10 + 1000;
      const q = fake.requests.length;
      const pressedLate = await w.b.hubPack.refresh();
      const sentLate = fake.requests.length - q;
      fake.clear('GET', marketHubsPath);
      check('HUB-refresh-after-200 (H2 review, Important 1): a 200 at nextBuildAt with the same table, or at 3 periods with a newer table already past its nextBuildAt, starts the floor: a press a second later refuses { fresh, nextAt = that 200 + the table period }, getPack sends nothing either',
        same.version === iso(T0) && j(pressedSame) === j({ ok: false, reason: 'fresh', nextAt: T0 + 2 * P10 }) && gotSame.version === iso(T0) && sentSame === 0
        && late.version === iso(T0 + P10) && j(pressedLate) === j({ ok: false, reason: 'fresh', nextAt: T0 + 4 * P10 }) && sentLate === 0, j({ pressedSame, sentSame, pressedLate, sentLate }));
    });

    // Past the held table's nextBuildAt, before the next table is out, the server answers the held table (a 304, or the same 200) with `max-age=0`: a due
    // answer. Since 2026-11-17 the host reads no Retry-After there (the Cloudflare edge drops it on a 200 or a 304, so the data API stopped sending it, v0.12.2). It
    // waits w = max(1, min(900, ceil((Date - nextBuildAt) / 1000))) seconds from the answer and asks again: the overrun so far by the server's own clock (the answer's
    // `Date` header), at most 900 s and less than one table period. getPack's answer carries that time as `retryAt` (the schedule), refreshPack's `fresh` as `nextAt` (the
    // button); packVersion does not (no failure line). A later due answer of the same table may name another (HUB-soon-repeat-*).
    await guard('HUB-soon', async () => {
      const N = T0 + P10, text = hubText(T0, P10), next = hubText(N + 30_000, P10);
      const r = rig(fake);
      r.clock.t = T0 + 120_000;
      fake.script('GET', marketHubsPath, marketHubsReply(text));
      await r.b.hubPack.get();
      r.clock.t = N;
      fake.script('GET', marketHubsPath, marketHubsNotModifiedReply(marketHubsEtag(text), { date: N + 40_000 }));
      const n = hubReqs(fake).length;
      const at304 = await r.b.hubPack.get();
      const info = await r.b.hubPack.info();
      const sent304 = hubReqs(fake).length - n;
      r.clock.t = N + 39_999;
      fake.script('GET', marketHubsPath, marketHubsReply(next));
      const early = await r.b.hubPack.get();
      const pressed = await r.b.hubPack.refresh();
      const sentEarly = hubReqs(fake).length - n - sent304;
      r.clock.t = N + 40_000;
      const retried = await r.b.hubPack.get();
      const sentRetry = hubReqs(fake).length - n - sent304 - sentEarly;
      r.clock.t = N + 41_000;
      const after = await r.b.hubPack.refresh();
      const meta = readMeta(r.dir, MARKET_HUBS);
      check('HUB-soon (F1c round 3): a 304 at nextBuildAt dated 40 s after it keeps the copy and sets getPack\'s retryAt to +40 s (packVersion has none); 1 ms before it nothing is sent and refreshPack is fresh with nextAt +40 s; at +40 s getPack downloads the new table once, which then counts its own nextBuildAt',
        at304.version === iso(T0) && at304.retryAt === N + 40_000 && !('retryAt' in info) && sent304 === 1
        && early.version === iso(T0) && early.retryAt === N + 40_000 && j(pressed) === j({ ok: false, reason: 'fresh', nextAt: N + 40_000 }) && sentEarly === 0
        && retried.version === iso(N + 30_000) && !('retryAt' in retried) && sentRetry === 1 && meta.fetchedAt === N + 40_000
        && j(after) === j({ ok: false, reason: 'fresh', nextAt: N + 30_000 + P10 }), j({ at304: at304.retryAt, info, sent304, early: early.retryAt, pressed, sentEarly, retried: retried.version, sentRetry, after }));
      fake.clear('GET', marketHubsPath);

      // The same for a 200 of the same table at nextBuildAt (no ETag kept), and for a newer table that is itself already past its nextBuildAt (the client asked 40 s
      // after it): the overrun is counted from the nextBuildAt of the table held after the answer
      const N2 = T0 + 2 * P10;
      const variants: [string, number, FakeReply, string][] = [
        ['same table 200', N, marketHubsReply(text, { etag: '', date: N + 40_000 }), iso(T0)],
        ['newer table past its nextBuildAt', N2 + 40_000, marketHubsReply(hubText(T0 + P10, P10), { date: N2 + 40_000 }), iso(T0 + P10)],
      ];
      const wrong: string[] = [];
      for (const [what, at, reply, version] of variants) {
        const u = rig(fake);
        fake.script('GET', marketHubsPath, marketHubsReply(text, { etag: '' }));
        await u.b.hubPack.get();
        u.clock.t = at;
        fake.script('GET', marketHubsPath, reply);
        const m = hubReqs(fake).length;
        const got = await u.b.hubPack.get();
        u.clock.t = at + 39_999;
        const hold = await u.b.hubPack.get();
        const press = await u.b.hubPack.refresh();
        const sentHold = hubReqs(fake).length - m;
        u.clock.t = at + 40_000;
        fake.script('GET', marketHubsPath, marketHubsReply(hubText(at + 30_000, P10)));
        const again = await u.b.hubPack.get();
        if (!(got.version === version && got.retryAt === at + 40_000 && hold.retryAt === at + 40_000 && j(press) === j({ ok: false, reason: 'fresh', nextAt: at + 40_000 })
          && sentHold === 1 && again.version === iso(at + 30_000) && hubReqs(fake).length - m === 2)) wrong.push(`${what}:${j({ got: got.retryAt, press, sentHold, again: again.version })}`);
        fake.clear('GET', marketHubsPath);
      }
      check('HUB-soon-200 (F1c round 3): a 200 dated 40 s after the nextBuildAt of the table it leaves held (the same table at nextBuildAt, or a newer table already past its own) allows the next download 40 s after the answer, not before',
        wrong.length === 0, wrong.join(' ; '));
    });

    /** One due answer on a fresh rig holding `text` (downloaded at T0): the answer at `at` with `reply`, then a press. [retryAt or null, the press, requests sent]. */
    const dueOnce = async (text: string, at: number, reply: FakeReply): Promise<unknown[]> => {
      const r = rig(fake);
      fake.script('GET', marketHubsPath, marketHubsReply(text));
      await r.b.hubPack.get();
      r.clock.t = at;
      fake.script('GET', marketHubsPath, reply);
      const m = hubReqs(fake).length;
      const g = await r.b.hubPack.get();
      const p = await r.b.hubPack.refresh();
      fake.clear('GET', marketHubsPath);
      return [g.retryAt ?? null, p, hubReqs(fake).length - m];
    };
    const fresh = (nextAt: number) => ({ ok: false, reason: 'fresh', nextAt });
    const withHeader = (reply: FakeReply, k: string, v: string): FakeReply => ({ ...reply, headers: { ...reply.headers, [k]: v } });

    // The wait is the overrun by the answer's Date, never by the local clock; the retry time is the local answer time plus that wait
    await guard('HUB-soon-date', async () => {
      const N = T0 + P10, text = hubText(T0, P10), tag = marketHubsEtag(text);
      const got = [
        await dueOnce(text, N, marketHubsNotModifiedReply(tag, { date: N + 20_000 })),
        await dueOnce(text, N + 100_000, marketHubsNotModifiedReply(tag, { date: N + 20_000 })),
        await dueOnce(text, N + 5000, marketHubsNotModifiedReply(tag, { date: N })),
        await dueOnce(text, N, marketHubsNotModifiedReply(tag, { date: N + 1000 })),
      ];
      const want = [[N + 20_000, fresh(N + 20_000), 1], [N + 120_000, fresh(N + 120_000), 1], [N + 6000, fresh(N + 6000), 1], [N + 1000, fresh(N + 1000), 1]];
      check('HUB-soon-date (F1c round 3): a due 304 dated nextBuildAt + 20 s at nextBuildAt retries at +20 s; the same Date with the local clock 100 s on waits 20 s, not 100 (+120 s); dated nextBuildAt itself waits the least, 1 s; dated + 1 s waits 1 s',
        j(got) === j(want), j(got));
    });

    // A Retry-After on a 200 or a 304 is not read (the edge drops it, the data API no longer sends it): it neither moves the retry the Date names nor makes one without a Date
    await guard('HUB-soon-retry-after-ignored', async () => {
      const N = T0 + P10, text = hubText(T0, P10), tag = marketHubsEtag(text);
      const got = [
        await dueOnce(text, N, withHeader(marketHubsNotModifiedReply(tag, { date: N + 20_000 }), 'retry-after', '5')),
        await dueOnce(text, N, withHeader(marketHubsNotModifiedReply(tag), 'retry-after', '5')),
        await dueOnce(text, N, withHeader(marketHubsReply(text, { date: N + 20_000 }), 'retry-after', '5')),
        await dueOnce(text, N, withHeader(marketHubsReply(text, { maxAge: 0 }), 'retry-after', '40')),
      ];
      const want = [[N + 20_000, fresh(N + 20_000), 1], [null, fresh(N + P10), 1], [N + 20_000, fresh(N + 20_000), 1], [null, fresh(N + P10), 1]];
      check('HUB-soon-retry-after-ignored (F1c round 3): Retry-After 5 on a 304 or a 200 dated nextBuildAt + 20 s leaves the retry at +20 s; Retry-After 5 or 40 on one without a Date names no retry (the floor, the answer + the table period)',
        j(got) === j(want), j(got));
    });

    // The wait is at most 900 s (the route's longest max-age) and less than one table period; a Date more than one table period after nextBuildAt is not believed
    await guard('HUB-soon-cap', async () => {
      const P20 = 2 * P10, text20 = hubText(T0, P20), tag20 = marketHubsEtag(text20), N20 = T0 + P20;
      const N = T0 + P10, text = hubText(T0, P10), tag = marketHubsEtag(text);
      const over = (t: string, tg: string, n: number, s: number) => dueOnce(t, n + s * 1000, marketHubsNotModifiedReply(tg, { date: n + s * 1000 }));
      const got = [await over(text20, tag20, N20, 1000), await over(text20, tag20, N20, 1200), await over(text20, tag20, N20, 1201), await over(text, tag, N, 599), await over(text, tag, N, 600)];
      const want = [
        [N20 + 1_900_000, fresh(N20 + 1_900_000), 1], [N20 + 2_100_000, fresh(N20 + 2_100_000), 1], [null, fresh(N20 + 1_201_000 + P20), 1],
        [N + 1_198_000, fresh(N + 1_198_000), 1], [null, fresh(N + 600_000 + P10), 1],
      ];
      check('HUB-soon-cap (F1c round 3): a 20-minute table dated 1000 s or 1200 s (one period) past nextBuildAt waits 900 s, dated 1201 s names no retry; a 10-minute table dated 599 s waits 599 s, dated 600 s (one period) names none',
        MARKET_HUBS_LIMITS.soonMaxMs === 900_000 && j(got) === j(want), j(got));
    });

    // A missing, garbled or implausible Date names no earlier retry: the floor stays the answer + the table period
    await guard('HUB-soon-invalid', async () => {
      const N = T0 + P10, text = hubText(T0, P10), tag = marketHubsEtag(text), at = N + 30_000;
      const http = (ms: number) => new Date(ms).toUTCString();
      const cases: [string, FakeReply][] = [
        ['no Date', marketHubsNotModifiedReply(tag)], ['soon', marketHubsNotModifiedReply(tag, { date: 'soon' })],
        ['seconds', marketHubsNotModifiedReply(tag, { date: String((N + 20_000) / 1000) })], ['ISO 8601', marketHubsNotModifiedReply(tag, { date: new Date(N + 20_000).toISOString() })],
        ['RFC 850', marketHubsNotModifiedReply(tag, { date: 'Monday, 16-Nov-26 23:37:12 GMT' })], ['asctime', marketHubsNotModifiedReply(tag, { date: 'Mon Nov 16 23:37:12 2026' })],
        ['UTC for GMT', marketHubsNotModifiedReply(tag, { date: http(N + 20_000).replace('GMT', 'UTC') })], ['trailing text', marketHubsNotModifiedReply(tag, { date: `${http(N + 20_000)} x` })],
        ['a period and 1 s before nextBuildAt', marketHubsNotModifiedReply(tag, { date: N - P10 - 1000 })], ['a day before', marketHubsNotModifiedReply(tag, { date: N - 86_400_000 })],
        ['year 9999', marketHubsNotModifiedReply(tag, { date: 'Fri, 31 Dec 9999 23:59:59 GMT' })],
        ['no Date on a 200', marketHubsReply(text, { maxAge: 0 })],
      ];
      const wrong: string[] = [];
      for (const [what, reply] of cases) {
        const got = await dueOnce(text, at, reply);
        if (j(got) !== j([null, fresh(at + P10), 1])) wrong.push(`${what}:${j(got)}`);
      }
      // A 20-minute table: its 900 s cap is below its period, so a Date more than one period before nextBuildAt is refused by that limit alone (on the 10-minute table
      // above the wait would also reach the period)
      const P20 = 2 * P10, text20 = hubText(T0, P20), tag20 = marketHubsEtag(text20), at20 = T0 + P20 + 30_000;
      for (const [what, date] of [['20 min: a period and 1 s before nextBuildAt', T0 - 1000], ['20 min: a day before', T0 + P20 - 86_400_000]] as const) {
        const got = await dueOnce(text20, at20, marketHubsNotModifiedReply(tag20, { date }));
        if (j(got) !== j([null, fresh(at20 + P20), 1])) wrong.push(`${what}:${j(got)}`);
      }
      check('HUB-soon-invalid (F1c round 3): no Date, one that is not an HTTP date (soon, seconds, ISO 8601, UTC, trailing text), one more than a period before nextBuildAt (a period and 1 s, a day; on a 10- and a 20-minute table, A-11b), or one more than a period after it (year 9999): no retryAt, the floor is the answer + the period',
        wrong.length === 0, wrong.join(' ; '));
    });

    // The earlier retry repeats while the server's wait keeps up. After an earlier retry, another due answer of the same table allows one more
    // only when it comes at or after the table's first earlier retry, its wait is at least the time since that first retry, and the time is before the table's first
    // due answer plus one table period (besides the first retry's rules). So the waits at least double and a table gets about log2(period / 1 s) + 3 requests at most
    // from its first due answer to its floor. `soon` runs one getPack at `at` with `reply` scripted, then a press (a refusal sends nothing): what the plugin sees, as
    // [seconds after N, version, retryAt, the press].
    const soonRig = async (text: string) => {
      const r = rig(fake);
      fake.script('GET', marketHubsPath, marketHubsReply(text));
      await r.b.hubPack.get();
      return r;
    };
    const soon = async (r: Rig, N: number, at: number, reply: FakeReply): Promise<unknown[]> => {
      r.clock.t = at;
      fake.script('GET', marketHubsPath, reply);
      const g = await r.b.hubPack.get();
      const p = await r.b.hubPack.refresh();
      return [(at - N) / 1000, g.version, g.retryAt ?? null, p];
    };

    // The sequence: dated +20 s at nextBuildAt (wait 20 s), then dated +45 s at the retry (wait 45 s, 0 s after the first retry: taken), then the same Date
    // again (an overrun that stays 45 s): 45 s after the first retry, taken; 90 s after it, not: the floor of one table period from that answer, and the new table there
    await guard('HUB-soon-repeat', async () => {
      const N = T0 + P10, text = hubText(T0, P10), tag = marketHubsEtag(text), at = (s: number) => marketHubsNotModifiedReply(tag, { date: N + s * 1000 });
      const r = await soonRig(text);
      const n = hubReqs(fake).length;
      const a = await soon(r, N, N, at(20));
      r.clock.t = N + 19_999;
      const before = await r.b.hubPack.get();
      const b = await soon(r, N, N + 20_000, at(45));
      const c = await soon(r, N, N + 65_000, at(45));
      const d = await soon(r, N, N + 110_000, at(45));
      r.clock.t = N + 111_000;
      const notEarly = await r.b.hubPack.get();
      const sentBefore = hubReqs(fake).length - n;
      const e = await soon(r, N, N + 110_000 + P10, marketHubsReply(hubText(N + P10, P10)));
      fake.clear('GET', marketHubsPath);
      const want = [[0, iso(T0), N + 20_000, fresh(N + 20_000)], [20, iso(T0), N + 65_000, fresh(N + 65_000)], [65, iso(T0), N + 110_000, fresh(N + 110_000)],
        [110, iso(T0), null, fresh(N + 110_000 + P10)], [110 + P10 / 1000, iso(N + P10), null, fresh(N + 2 * P10)]];
      check('HUB-soon-repeat (F1c round 3): dated +20 s at nextBuildAt (retry +20 s), +45 s at +20 s (taken: +65 s), +45 s at +65 s (taken: +110 s), +45 s at +110 s (not taken: the floor, +110 s + the table period); nothing in between; the new table at the floor',
        j([a, b, c, d, e]) === j(want) && before.retryAt === N + 20_000 && !('retryAt' in notEarly) && sentBefore === 4 && hubReqs(fake).length - n === 5, j({ got: [a, b, c, d, e], sentBefore }));
    });

    // The chain belongs to one table: after table V1's chain (dated +20 s, then +45 s taken, then a stale +20 s at +65 s: the floor) the next table V2 starts a fresh chain at
    // its own nextBuildAt (not held to V1's first retry, nor to V1's cap), and V2's own later answers are judged against V2's first retry (the same three)
    await guard('HUB-soon-repeat-next-table', async () => {
      const N = T0 + P10, text = hubText(T0, P10), tag = marketHubsEtag(text), text2 = hubText(N + P10, P10), tag2 = marketHubsEtag(text2), N2 = N + 2 * P10;
      const r = await soonRig(text);
      const a = await soon(r, N, N, marketHubsNotModifiedReply(tag, { date: N + 20_000 }));
      const b = await soon(r, N, N + 20_000, marketHubsNotModifiedReply(tag, { date: N + 45_000 }));
      const c = await soon(r, N, N + 65_000, marketHubsNotModifiedReply(tag, { date: N + 20_000 }));
      const d = await soon(r, N, N + 65_000 + P10, marketHubsReply(text2));
      const e = await soon(r, N2, N2, marketHubsNotModifiedReply(tag2, { date: N2 + 20_000 }));
      const f = await soon(r, N2, N2 + 20_000, marketHubsNotModifiedReply(tag2, { date: N2 + 45_000 }));
      const g = await soon(r, N2, N2 + 65_000, marketHubsNotModifiedReply(tag2, { date: N2 + 20_000 }));
      fake.clear('GET', marketHubsPath);
      const want = [[0, iso(T0), N + 20_000, fresh(N + 20_000)], [20, iso(T0), N + 65_000, fresh(N + 65_000)], [65, iso(T0), null, fresh(N + 65_000 + P10)],
        [65 + P10 / 1000, iso(N + P10), null, fresh(N2)],
        [0, iso(N + P10), N2 + 20_000, fresh(N2 + 20_000)], [20, iso(N + P10), N2 + 65_000, fresh(N2 + 65_000)], [65, iso(N + P10), null, fresh(N2 + 65_000 + P10)]];
      check('HUB-soon-repeat-next-table (F1c round 3): after table V1\'s chain, V2\'s 304 dated +20 s at its nextBuildAt sets retryAt and refreshPack nextAt +20 s (a fresh chain), then +45 s at +20 s is taken (+65 s) and a stale +20 s at +65 s is not (the floor)',
        j([a, b, c, d, e, f, g]) === j(want), j({ got: [a, b, c, d, e, f, g] }));
    });

    // The route itself (its Date is the answer time, the client clock in step) for a build that ends 25 s after nextBuildAt: the waits are the overrun so far, so the client
    // asks at +0, 1, 2, 4, 8, 16, 32 s and gets the new table at +32 s, not a table period late; nothing 1 ms before a retry
    await guard('HUB-soon-follow', async () => {
      const N = T0 + P10, text = hubText(T0, P10), tag = marketHubsEtag(text), published = N + 25_000;
      const r = await soonRig(text);
      const n = hubReqs(fake).length;
      const got: unknown[] = [];
      let at = N, early = 'none';
      for (let i = 0; i < 12; i++) {
        const reply = at >= published ? marketHubsReply(hubText(N, P10)) : marketHubsNotModifiedReply(tag, { date: at });
        const s = await soon(r, N, at, reply);
        got.push(s);
        if (s[2] === null) break;
        r.clock.t = (s[2] as number) - 1;
        const g = await r.b.hubPack.get();
        if (hubReqs(fake).length - n !== got.length) early = `a request at ${(r.clock.t - N) / 1000} s: ${j(g)}`;
        at = s[2] as number;
      }
      fake.clear('GET', marketHubsPath);
      const want = [[0, iso(T0), N + 1000, fresh(N + 1000)], [1, iso(T0), N + 2000, fresh(N + 2000)], [2, iso(T0), N + 4000, fresh(N + 4000)], [4, iso(T0), N + 8000, fresh(N + 8000)],
        [8, iso(T0), N + 16_000, fresh(N + 16_000)], [16, iso(T0), N + 32_000, fresh(N + 32_000)], [32, iso(N), null, fresh(N + P10)]];
      check('HUB-soon-follow (F1c round 3): the route\'s due answers dated their own time, the next table out at +25 s: the client asks at +0, 1, 2, 4, 8, 16, 32 s and gets the new table at +32 s; nothing 1 ms before a retry',
        j(got) === j(want) && early === 'none' && hubReqs(fake).length - n === 7, j({ got, early }));
    });

    // An overrun that stays 1 s (a Date that does not move) cannot make a client poll: retries at +1, +2 and +3 s (the waits 1 s >= 0 s and 1 s >= 1 s since the first
    // retry), not at +4 s (1 s < 2 s); then nothing for a table period, though the plugin asks every second; past the first due answer + one period no earlier retry again
    await guard('HUB-soon-repeat-constant', async () => {
      const N = T0 + P10, text = hubText(T0, P10), tag = marketHubsEtag(text), one = () => marketHubsNotModifiedReply(tag, { date: N + 1000 });
      const r = await soonRig(text);
      const n = hubReqs(fake).length;
      const got = [await soon(r, N, N, one()), await soon(r, N, N + 1000, one()), await soon(r, N, N + 2000, one()), await soon(r, N, N + 3000, one())];
      let polled = 0;
      for (let t = N + 4000; t < N + 3000 + P10; t += 1000) { r.clock.t = t; await r.b.hubPack.get(); polled++; }
      const sentPolling = hubReqs(fake).length - n;
      const later = await soon(r, N, N + 3000 + P10, one());
      fake.clear('GET', marketHubsPath);
      const want = [[0, iso(T0), N + 1000, fresh(N + 1000)], [1, iso(T0), N + 2000, fresh(N + 2000)], [2, iso(T0), N + 3000, fresh(N + 3000)], [3, iso(T0), null, fresh(N + 3000 + P10)]];
      check('HUB-soon-repeat-constant (F1c round 3): dated nextBuildAt + 1 s every time: retries at +1, +2, +3 s, then the floor (+3 s + the table period) with no request for a getPack every second; at the floor no earlier retry (past the first due answer + the period)',
        j(got) === j(want) && polled === P10 / 1000 - 1 && sentPolling === 4 && j(later) === j([3 + P10 / 1000, iso(T0), null, fresh(N + 3000 + 2 * P10)]) && hubReqs(fake).length - n === 5,
        j({ got, sentPolling, later }));
    });

    // The cap of a repeated retry is the table's first due answer plus one period (not the answer plus one period, nor the first retry plus one period): a wait of 349 s
    // from +250 s is +599 s, taken; 350 s is +600 s, the first due answer + the period, not taken (the floor from +250 s)
    await guard('HUB-soon-repeat-cap', async () => {
      const N = T0 + P10, text = hubText(T0, P10), tag = marketHubsEtag(text), dated = (s: number) => marketHubsNotModifiedReply(tag, { date: N + s * 1000 });
      const got: unknown[] = [];
      for (const last of [349, 350]) {
        const r = await soonRig(text);
        got.push([await soon(r, N, N, dated(100)), await soon(r, N, N + 100_000, dated(150)), await soon(r, N, N + 250_000, dated(last))]);
      }
      fake.clear('GET', marketHubsPath);
      const head = [[0, iso(T0), N + 100_000, fresh(N + 100_000)], [100, iso(T0), N + 250_000, fresh(N + 250_000)]];
      const want = [[...head, [250, iso(T0), N + 599_000, fresh(N + 599_000)]], [...head, [250, iso(T0), null, fresh(N + 250_000 + P10)]]];
      check('HUB-soon-repeat-cap (F1c round 3): dated +100 s, +150 s, then +349 s at +250 s gives +599 s (before the first due answer + the 600 s period); +350 s gives +600 s, refused: the floor +250 s + the period',
        j(got) === j(want), j(got));
    });

    // A failure at a repeated retry starts the normal back-off (the table period from that try) and clears the earlier time; the table's chain does not start again
    // after the back-off (past its first due answer + one period)
    await guard('HUB-soon-repeat-fails', async () => {
      const N = T0 + P10, text = hubText(T0, P10), tag = marketHubsEtag(text);
      const r = await soonRig(text);
      const a = await soon(r, N, N, marketHubsNotModifiedReply(tag, { date: N + 20_000 }));
      const b = await soon(r, N, N + 20_000, marketHubsNotModifiedReply(tag, { date: N + 21_000 }));
      r.clock.t = N + 41_000;
      fake.script('GET', marketHubsPath, jsonReply({ error: 'x' }, 500));
      const failed = await r.b.hubPack.get();
      const info = await r.b.hubPack.info();
      const pressed = await r.b.hubPack.refresh();
      const back = N + 41_000 + P10;
      const after = await soon(r, N, back, marketHubsNotModifiedReply(tag, { date: N + 1000 }));
      fake.clear('GET', marketHubsPath);
      check('HUB-soon-repeat-fails (F1c round 3): a 500 at the second earlier retry (+41 s): getPack and packVersion answer the back-off retryAt (+41 s + the period), refreshPack retry_later; after it a 304 dated +1 s names no earlier retry',
        a[2] === N + 20_000 && b[2] === N + 41_000 && failed.retryAt === back && info.retryAt === back && j(pressed) === j({ ok: false, reason: 'retry_later', retryAt: back })
        && j(after) === j([41 + P10 / 1000, iso(T0), null, fresh(back + P10)]), j({ a, b, failed: failed.retryAt, info: info.retryAt, pressed, after }));
    });

    // The bound: a server whose Date names the least wait the rule takes (1 s, then the time since the first retry), and the route itself (dated the answer time) for a
    // build that never ends: 12 and 11 requests from the first due answer until its + one period (600 s), then the floor
    await guard('HUB-soon-repeat-bound', async () => {
      const N = T0 + P10, text = hubText(T0, P10), tag = marketHubsEtag(text);
      const run = async (date: (at: number) => number): Promise<{ times: number[]; floor: unknown }> => {
        const r = await soonRig(text);
        const times: number[] = [];
        let at = N, floor: unknown = null;
        for (let i = 0; i < 40; i++) {
          const s = await soon(r, N, at, marketHubsNotModifiedReply(tag, { date: date(at) }));
          times.push(s[0] as number);
          if (s[2] === null) { floor = s[3]; break; }
          at = s[2] as number;
        }
        return { times, floor };
      };
      const least = await run(at => N + 1000 * Math.max(1, Math.ceil((at - (N + 1000)) / 1000)));
      const route = await run(at => at);
      fake.clear('GET', marketHubsPath);
      check('HUB-soon-repeat-bound (F1c round 3): the least wait the rule takes asks at +0, 1, 2, 3, 5, 9, 17, 33, 65, 129, 257, 513 s; the route for a build that never ends at +0, 1, 2, 4, 8, 16, 32, 64, 128, 256, 512 s; each then waits the floor',
        j(least.times) === j([0, 1, 2, 3, 5, 9, 17, 33, 65, 129, 257, 513]) && j(least.floor) === j(fresh(N + 513_000 + P10))
        && j(route.times) === j([0, 1, 2, 4, 8, 16, 32, 64, 128, 256, 512]) && j(route.floor) === j(fresh(N + 512_000 + P10)), j({ least, route }));
    });

    // A clock that went back before the table's first earlier retry asks at once (as before), and that answer names no repeated retry: a negative time since the first
    // retry would pass any wait, and a client set back an hour would then ask every few seconds for that hour
    await guard('HUB-soon-repeat-clock-back', async () => {
      const N = T0 + P10, text = hubText(T0, P10), tag = marketHubsEtag(text);
      const r = await soonRig(text);
      const a = await soon(r, N, N, marketHubsNotModifiedReply(tag, { date: N + 20_000 }));
      const b = await soon(r, N, N + 20_000, marketHubsNotModifiedReply(tag, { date: N + 21_000 }));
      const n = hubReqs(fake).length;
      const back = await soon(r, N, N + 10_000, marketHubsNotModifiedReply(tag, { date: N + 22_000 }));
      fake.clear('GET', marketHubsPath);
      check('HUB-soon-repeat-clock-back (F1c round 3): after retries named at +20 and +41 s the clock goes back to +10 s: getPack asks at once, and the 304 dated +22 s names no earlier retry (the floor, +10 s + the period)',
        a[2] === N + 20_000 && b[2] === N + 41_000 && hubReqs(fake).length - n === 1 && j(back) === j([10, iso(T0), null, fresh(N + 10_000 + P10)]), j({ a, b, back }));
    });

    // The chain measures the time since its first earlier retry at the request's start (t0), not at the answer (at), so the time a request is out
    // does not end a chain the server's waits keep up with; the wait still runs from the answer. `lagRig`'s clock moves `lag` ms while each request is out (t0 and at
    // are that far apart), and it holds `text` downloaded at T0 (its answer at T0 + lag).
    const lagRig = async (text: string, lag: number): Promise<Rig> => {
      const clock = { t: T0 }, logs: string[] = [], dir = path.join(root, `p-${++seq}`, 'datasets');
      let seen = fake.requests.length;
      const now = (): number => { if (fake.requests.length !== seen) { seen = fake.requests.length; clock.t += lag; } return clock.t; };
      const r: Rig = { b: new DatasetBroker({ base: fake.base, dir, now, userAgent: UA, log: l => logs.push(l) }), dir, clock, logs };
      fake.script('GET', marketHubsPath, marketHubsReply(text));
      await r.b.hubPack.get();
      return r;
    };
    await guard('HUB-soon-elapsed-from-request-start', async () => {
      const N = T0 + P10, text = hubText(T0, P10), tag = marketHubsEtag(text), dated = (s: number) => marketHubsNotModifiedReply(tag, { date: N + s * 1000 });
      const r = await lagRig(text, 500);
      const n = hubReqs(fake).length;
      const a = await soon(r, N, N, dated(20)); // asked at N, answered at N + 0.5 s: the first earlier retry at N + 20.5 s
      const b = await soon(r, N, N + 20_500, dated(20)); // at the first retry: 0 s since it, wait 20 s from the answer (N + 21 s): N + 41 s
      const c = await soon(r, N, N + 41_500, dated(21)); // 21 s since the first retry at the request start (21.5 s at the answer), wait 21 s: taken, N + 42 s + 21 s
      const back = await soon(r, N, N + 20_250, dated(22)); // the clock back to 0.25 s before the first retry, the answer 0.25 s after it: a negative time since it, none
      fake.clear('GET', marketHubsPath);
      const want = [[0, iso(T0), N + 20_500, fresh(N + 20_500)], [20.5, iso(T0), N + 41_000, fresh(N + 41_000)], [41.5, iso(T0), N + 63_000, fresh(N + 63_000)],
        [20.25, iso(T0), null, fresh(N + 20_750 + P10)]];
      check('HUB-soon-elapsed-from-request-start (A-11): each answer 0.5 s after its request; dated +20 s at N (retry +20.5 s), +20 s at +20.5 s (+41 s), +21 s at +41.5 s, 21 s after the first retry at the request start: taken (+63 s); the clock back to 0.25 s before the first retry names none (the floor)',
        j([a, b, c, back]) === j(want) && hubReqs(fake).length - n === 4, j({ got: [a, b, c, back] }));

      // The bound under the same lag: a server whose Date names the least wait the rule takes (1 s, then the time since the first retry at the request start, in whole
      // seconds) gets 11 requests from the first due answer (12 without a lag, HUB-soon-repeat-bound), then the floor
      const q = await lagRig(text, 500);
      const times: number[] = [];
      let at = N, floor: unknown = null;
      for (let i = 0; i < 40; i++) {
        const s = await soon(q, N, at, marketHubsNotModifiedReply(tag, { date: N + 1000 * Math.max(1, Math.ceil((at - (N + 1500)) / 1000)) }));
        times.push(s[0] as number);
        if (s[2] === null) { floor = s[3]; break; }
        at = s[2] as number;
      }
      fake.clear('GET', marketHubsPath);
      check('HUB-soon-elapsed-bound (A-11): answers 0.5 s after their requests, the least wait the rule takes asks at +0, 1.5, 3, 5.5, 10, 19.5, 38, 75.5, 150, 299.5, 598 s, then waits the floor',
        j(times) === j([0, 1.5, 3, 5.5, 10, 19.5, 38, 75.5, 150, 299.5, 598]) && j(floor) === j(fresh(N + 598_500 + P10)), j({ times, floor }));
    });

    // A client clock ahead of the server's asks at its own nextBuildAt and gets an answer dated before nextBuildAt. The host then
    // waits the time left by the server's clock, nextBuildAt - Date (the rule of the overrun: the Date's whole seconds, at least 1 s, at most 900 s, less than one table
    // period, a Date at most one table period before nextBuildAt), once per table version; the chain of HUB-soon-repeat starts only at an answer at or past
    // nextBuildAt by the Date. Without this rule such an answer waited a full period, so every table came one period late.
    await guard('HUB-soon-before-due', async () => {
      const N = T0 + P10, text = hubText(T0, P10), tag = marketHubsEtag(text), next = hubText(N + 1000, P10);
      const r = await soonRig(text);
      r.clock.t = N;
      fake.script('GET', marketHubsPath, marketHubsNotModifiedReply(tag, { date: N - 2000 }));
      const n = hubReqs(fake).length;
      const got = await r.b.hubPack.get();
      const info = await r.b.hubPack.info();
      r.clock.t = N + 1999;
      fake.script('GET', marketHubsPath, marketHubsReply(next));
      const early = await r.b.hubPack.get();
      const pressed = await r.b.hubPack.refresh();
      const sentEarly = hubReqs(fake).length - n;
      r.clock.t = N + 2000;
      const retried = await r.b.hubPack.get();
      const sent = hubReqs(fake).length - n;
      fake.clear('GET', marketHubsPath);
      check('HUB-soon-before-due (A-11b): with the local clock at nextBuildAt, a 304 dated 2 s before it keeps the copy and sets getPack\'s retryAt to +2 s (packVersion has none); 1 ms before it nothing is sent and refreshPack is fresh with nextAt +2 s; at +2 s getPack downloads the new table',
        got.version === iso(T0) && got.retryAt === N + 2000 && !('retryAt' in info) && early.retryAt === N + 2000 && j(pressed) === j(fresh(N + 2000)) && sentEarly === 1
        && retried.version === iso(N + 1000) && !('retryAt' in retried) && sent === 2, j({ got: got.retryAt, info, early: early.retryAt, pressed, sentEarly, retried: retried.version, sent }));
    });

    // Once per table version: a second answer of the same table dated before its nextBuildAt names none (also a period later), while the next table has its own one
    await guard('HUB-soon-before-due-once', async () => {
      const N = T0 + P10, text = hubText(T0, P10), tag = marketHubsEtag(text), text2 = hubText(N + P10, P10), tag2 = marketHubsEtag(text2), N2 = N + 2 * P10;
      const r = await soonRig(text);
      const a = await soon(r, N, N, marketHubsNotModifiedReply(tag, { date: N - 2000 }));
      const b = await soon(r, N, N + 2000, marketHubsNotModifiedReply(tag, { date: N - 1000 }));
      const c = await soon(r, N, N + 2000 + P10, marketHubsNotModifiedReply(tag, { date: N - 1000 }));
      const d = await soon(r, N, N + 2000 + 2 * P10, marketHubsReply(text2));
      const e = await soon(r, N, N + 2000 + 3 * P10, marketHubsNotModifiedReply(tag2, { date: N2 - 3000 }));
      fake.clear('GET', marketHubsPath);
      const want = [[0, iso(T0), N + 2000, fresh(N + 2000)], [2, iso(T0), null, fresh(N + 2000 + P10)], [2 + P10 / 1000, iso(T0), null, fresh(N + 2000 + 2 * P10)],
        [2 + 2 * P10 / 1000, iso(N + P10), null, fresh(N + 2000 + 3 * P10)], [2 + 3 * P10 / 1000, iso(N + P10), N + 5000 + 3 * P10, fresh(N + 5000 + 3 * P10)]];
      check('HUB-soon-before-due-once (A-11b): dated -2 s at nextBuildAt (retry +2 s), then -1 s at +2 s and again a period later: no retry (the floor); the next table, dated 3 s before its own nextBuildAt, gets its own retry (+3 s)',
        j([a, b, c, d, e]) === j(want), j({ got: [a, b, c, d, e] }));
    });

    // The chain starts at the first answer at or past nextBuildAt by the Date, not at the one before it: after a 304 dated -2 s, an overrun that stays 1 s gets the
    // retries of HUB-soon-repeat-constant (+3, +4, +5 s from a chain whose first retry is +3 s), so the table gets exactly one request more, then the floor
    await guard('HUB-soon-before-due-chain', async () => {
      const N = T0 + P10, text = hubText(T0, P10), tag = marketHubsEtag(text), dated = (ms: number) => marketHubsNotModifiedReply(tag, { date: ms });
      const r = await soonRig(text);
      const n = hubReqs(fake).length;
      const got = [await soon(r, N, N, dated(N - 2000)), await soon(r, N, N + 2000, dated(N + 1000)), await soon(r, N, N + 3000, dated(N + 1000)),
        await soon(r, N, N + 4000, dated(N + 1000)), await soon(r, N, N + 5000, dated(N + 1000))];
      fake.clear('GET', marketHubsPath);
      const want = [[0, iso(T0), N + 2000, fresh(N + 2000)], [2, iso(T0), N + 3000, fresh(N + 3000)], [3, iso(T0), N + 4000, fresh(N + 4000)], [4, iso(T0), N + 5000, fresh(N + 5000)],
        [5, iso(T0), null, fresh(N + 5000 + P10)]];
      check('HUB-soon-before-due-chain (A-11b): dated -2 s at nextBuildAt (retry +2 s), then nextBuildAt + 1 s every time: retries at +3, +4, +5 s, then the floor (+5 s + the period); five requests, the four of a constant Date plus the one before nextBuildAt',
        j(got) === j(want) && hubReqs(fake).length - n === 5, j({ got }));

      // The boundary: an answer dated nextBuildAt itself is due (the server answers max-age=0 from then on), so it starts the chain and is not the one retry before it:
      // dated nextBuildAt every time gives retries at +1, +2, +3 s (the waits 1 s >= 0 s and 1 s >= 1 s since the first retry), then the floor
      const u = await soonRig(text);
      const at = [await soon(u, N, N, dated(N)), await soon(u, N, N + 1000, dated(N)), await soon(u, N, N + 2000, dated(N)), await soon(u, N, N + 3000, dated(N))];
      fake.clear('GET', marketHubsPath);
      const wantAt = [[0, iso(T0), N + 1000, fresh(N + 1000)], [1, iso(T0), N + 2000, fresh(N + 2000)], [2, iso(T0), N + 3000, fresh(N + 3000)], [3, iso(T0), null, fresh(N + 3000 + P10)]];
      check('HUB-soon-before-due-boundary (A-11b): dated nextBuildAt itself every time is due, not before it: retries at +1, +2, +3 s, then the floor',
        j(at) === j(wantAt), j({ at }));
    });

    // The wait before nextBuildAt has the bounds of the overrun: at most 900 s, less than one table period, and a Date more than one table period before nextBuildAt is not believed
    await guard('HUB-soon-before-due-cap', async () => {
      const P20 = 2 * P10, text20 = hubText(T0, P20), tag20 = marketHubsEtag(text20), N20 = T0 + P20;
      const N = T0 + P10, text = hubText(T0, P10), tag = marketHubsEtag(text);
      const ahead = (t: string, tg: string, n: number, s: number) => dueOnce(t, n, marketHubsNotModifiedReply(tg, { date: n - s * 1000 }));
      const got = [await ahead(text20, tag20, N20, 1000), await ahead(text20, tag20, N20, 1200), await ahead(text20, tag20, N20, 1201), await ahead(text, tag, N, 599), await ahead(text, tag, N, 600)];
      const want = [
        [N20 + 900_000, fresh(N20 + 900_000), 1], [N20 + 900_000, fresh(N20 + 900_000), 1], [null, fresh(N20 + P20), 1],
        [N + 599_000, fresh(N + 599_000), 1], [null, fresh(N + P10), 1],
      ];
      check('HUB-soon-before-due-cap (A-11b): a 20-minute table dated 1000 s or 1200 s (one period) before nextBuildAt waits 900 s, dated 1201 s before names no retry; a 10-minute table dated 599 s before waits 599 s, 600 s (one period) names none',
        j(got) === j(want), j(got));
    });

    // The bound with the retry before nextBuildAt: the least-wait server of HUB-soon-repeat-bound after one answer dated 1 s before nextBuildAt gets 13 requests (12 + 1),
    // and a server whose Date stays 1 s before nextBuildAt gets 2, then the floor
    await guard('HUB-soon-before-due-bound', async () => {
      const N = T0 + P10, text = hubText(T0, P10), tag = marketHubsEtag(text);
      const run = async (date: (at: number) => number): Promise<{ times: number[]; floor: unknown }> => {
        const r = await soonRig(text);
        const times: number[] = [];
        let at = N, floor: unknown = null;
        for (let i = 0; i < 40; i++) {
          const s = await soon(r, N, at, marketHubsNotModifiedReply(tag, { date: date(at) }));
          times.push(s[0] as number);
          if (s[2] === null) { floor = s[3]; break; }
          at = s[2] as number;
        }
        return { times, floor };
      };
      const least = await run(at => (at === N ? N - 1000 : N + 1000 * Math.max(1, Math.ceil((at - (N + 2000)) / 1000))));
      const before = await run(() => N - 1000);
      fake.clear('GET', marketHubsPath);
      check('HUB-soon-before-due-bound (A-11b): dated -1 s at nextBuildAt, then the least wait the rule takes: +0, 1, 2, 3, 4, 6, 10, 18, 34, 66, 130, 258, 514 s, then the floor; dated -1 s every time: +0, 1 s, then the floor',
        j(least.times) === j([0, 1, 2, 3, 4, 6, 10, 18, 34, 66, 130, 258, 514]) && j(least.floor) === j(fresh(N + 514_000 + P10))
        && j(before.times) === j([0, 1]) && j(before.floor) === j(fresh(N + 1000 + P10)), j({ least, before }));
    });

    // The earlier retry fails (a 500): the failure's back-off answers (the table period from that try), not the passed earlier time
    await guard('HUB-soon-fails', async () => {
      const N = T0 + P10, text = hubText(T0, P10);
      const r = rig(fake);
      fake.script('GET', marketHubsPath, marketHubsReply(text));
      await r.b.hubPack.get();
      r.clock.t = N;
      fake.script('GET', marketHubsPath, marketHubsNotModifiedReply(marketHubsEtag(text), { date: N + 40_000 }));
      await r.b.hubPack.get();
      r.clock.t = N + 40_000;
      fake.script('GET', marketHubsPath, jsonReply({ error: 'x' }, 500));
      const failed = await r.b.hubPack.get();
      const info = await r.b.hubPack.info();
      const pressed = await r.b.hubPack.refresh();
      fake.clear('GET', marketHubsPath);
      const back = N + 40_000 + P10;
      check('HUB-soon-fails (F1c): a 500 at the earlier retry: getPack and packVersion answer the copy with the back-off retryAt (that try + the table period), refreshPack is retry_later until then',
        failed.version === iso(T0) && failed.retryAt === back && info.retryAt === back && j(pressed) === j({ ok: false, reason: 'retry_later', retryAt: back }), j({ failed: failed.retryAt, info: info.retryAt, pressed }));
    });

    // A 304 before the held table's nextBuildAt by the local clock (here: the client clock behind the server, so the floor of one period opens first) names no earlier
    // retry, even dated past nextBuildAt by the server: the host's floor counts the local clock (hubOpensAt), and the earlier retry needs both clocks past nextBuildAt
    await guard('HUB-soon-before-next-build', async () => {
      const BEHIND = 3_600_000, text = hubText(T0, P10);
      const r = rig(fake);
      r.clock.t = T0 - BEHIND;
      fake.script('GET', marketHubsPath, marketHubsReply(text));
      await r.b.hubPack.get();
      r.clock.t = T0 - BEHIND + P10;
      fake.script('GET', marketHubsPath, marketHubsNotModifiedReply(marketHubsEtag(text), { date: T0 + P10 + 40_000 }));
      const n = hubReqs(fake).length;
      const got = await r.b.hubPack.get();
      r.clock.t = T0 - BEHIND + P10 + 40_000;
      const later = await r.b.hubPack.get();
      const press = await r.b.hubPack.refresh();
      fake.clear('GET', marketHubsPath);
      check('HUB-soon-before-next-build (F1c): a 304 dated nextBuildAt + 40 s before the held table\'s nextBuildAt by the local clock changes nothing: no retryAt, nothing at +40 s, the floor is the 304 + the table period',
        !('retryAt' in got) && !('retryAt' in later) && j(press) === j({ ok: false, reason: 'fresh', nextAt: T0 - BEHIND + 2 * P10 }) && hubReqs(fake).length - n === 1, j({ got: got.retryAt, press }));
    });

    // The body's times are the server's clock, not the client's. The pack is also due one table period after the last download, so a client clock
    // that is behind the server cannot hold the table until the server's nextBuildAt comes by the client's clock
    await guard('HUB-clock-behind', async () => {
      const r = rig(fake);
      const BEHIND = 3_600_000; // the client clock is one hour behind the server
      const text = hubText(T0, P10);
      r.clock.t = T0 - BEHIND;
      fake.script('GET', marketHubsPath, marketHubsReply(text));
      await r.b.hubPack.get();
      r.clock.t = T0 - BEHIND + P10 - 1;
      const n = fake.requests.length;
      const early = await r.b.hubPack.get();
      const pressed = await r.b.hubPack.refresh();
      const sentEarly = fake.requests.length - n;
      r.clock.t = T0 - BEHIND + P10;
      fake.script('GET', marketHubsPath, marketHubsNotModifiedReply(marketHubsEtag(text)));
      const due = await r.b.hubPack.get();
      const sentDue = fake.requests.length - n;
      r.clock.t = T0 - BEHIND + P10 + 1000;
      const next = await r.b.hubPack.refresh();
      fake.clear('GET', marketHubsPath);
      check('HUB-clock-behind (H2 review, Minor 2): with the client clock an hour behind, nothing is sent for one table period after the download (refreshPack fresh with nextAt = the download + the period), then getPack downloads (a 304); the next press is fresh until a period after that',
        early.version === iso(T0) && j(pressed) === j({ ok: false, reason: 'fresh', nextAt: T0 - BEHIND + P10 }) && sentEarly === 0 && due.version === iso(T0) && !('retryAt' in due) && sentDue === 1
        && j(next) === j({ ok: false, reason: 'fresh', nextAt: T0 - BEHIND + 2 * P10 }), j({ pressed, sentEarly, sentDue, next }));
    });

    // A table from a server clock bug (builtAt far in the future) is held at most one table period: then it is replaced by a correct table, which
    // the older-table check lets in because the held builtAt is later than now (a table from the future is no measure of "older")
    const FAR = T0 + 365 * 86_400_000;
    await guard('HUB-far-future-replaced', async () => {
      const r = rig(fake);
      fake.script('GET', marketHubsPath, marketHubsReply(hubText(FAR, P10)));
      const held = await r.b.hubPack.get();
      r.clock.t = T0 + P10 - 1;
      const n = fake.requests.length;
      const pressed = await r.b.hubPack.refresh();
      const sentEarly = fake.requests.length - n;
      r.clock.t = T0 + P10;
      const fixedText = hubText(T0 + P10 - 60_000, P10);
      fake.script('GET', marketHubsPath, marketHubsReply(fixedText));
      const fixed = await r.b.hubPack.get();
      const meta = readMeta(r.dir, MARKET_HUBS) as { sha256?: unknown };
      fake.clear('GET', marketHubsPath);
      check('HUB-far-future-replaced (H2 review, Minor 2): a held table built a year ahead is fresh for one table period after its download (nextAt = the download + the period, nothing sent), then a correct table replaces it, in memory and on disk, with no retryAt',
        held.version === iso(FAR) && j(pressed) === j({ ok: false, reason: 'fresh', nextAt: T0 + P10 }) && sentEarly === 0 && fixed.version === iso(T0 + P10 - 60_000) && !('retryAt' in fixed)
        && fake.requests.length - n === 1 && meta.sha256 === sha(fixedText), j({ held: held.version, pressed, sentEarly, fixed: fixed.version, retryAt: fixed.retryAt }));
    });

    // The same across a restart: the far-future pair on disk does not block the next download beyond one table period from its fetchedAt
    await guard('HUB-far-future-restart', async () => {
      const r = rig(fake);
      fake.script('GET', marketHubsPath, marketHubsReply(hubText(FAR, P10)));
      await r.b.hubPack.get();
      const clock = { t: T0 + P10 - 1 };
      const restart = new DatasetBroker({ base: fake.base, dir: r.dir, now: () => clock.t, userAgent: UA });
      const n = fake.requests.length;
      const kept = await restart.hubPack.get();
      const pressed = await restart.hubPack.refresh();
      const sentEarly = fake.requests.length - n;
      clock.t = T0 + P10;
      fake.script('GET', marketHubsPath, marketHubsReply(hubText(T0 + P10, P10)));
      const fixed = await restart.hubPack.refresh();
      const later = new DatasetBroker({ base: fake.base, dir: r.dir, now: () => T0 + P10 + 1000, userAgent: UA });
      const afterRestart = await later.hubPack.info();
      const second = rig(fake);
      fake.script('GET', marketHubsPath, marketHubsReply(hubText(FAR, P10)));
      await second.b.hubPack.get();
      const days = new DatasetBroker({ base: fake.base, dir: second.dir, now: () => T0 + 2 * 86_400_000, userAgent: UA });
      const m = fake.requests.length;
      fake.script('GET', marketHubsPath, marketHubsReply(hubText(T0 + 2 * 86_400_000 - 60_000, P10)));
      const daysLater = await days.hubPack.get();
      fake.clear('GET', marketHubsPath);
      check('HUB-far-future-restart (H2 review, Minor 2): after a restart over a far-future pair nothing is sent and the press is fresh until one table period after its fetchedAt; then the press downloads the correct table (a later restart serves it); two days on getPack downloads at once',
        kept.version === iso(FAR) && j(pressed) === j({ ok: false, reason: 'fresh', nextAt: T0 + P10 }) && sentEarly === 0 && j(fixed) === j({ ok: true, version: iso(T0 + P10) })
        && afterRestart.version === iso(T0 + P10) && daysLater.version === iso(T0 + 2 * 86_400_000 - 60_000) && fake.requests.length - m === 1, j({ pressed, sentEarly, fixed, after: afterRestart.version, days: daysLater.version }));
    });

    // The table period (nextBuildAt - builtAt) is the floor and the back-off, so it has a lower bound with a source: the server's
    // MinHubPricesEvery (eve-cyno-data config/config.go), 5 min. A correct server always gives at least that; a shorter one is a bad table
    await guard('HUB-period-min', async () => {
      const at = (period: number) => parseHubTable(Buffer.from(hubText(T0, period)));
      const five = at(5 * 60_000), under = at(5 * 60_000 - 1000), one = at(1000);
      check('HUB-period-min (H2 re-review, Minor 1): MARKET_HUBS_LIMITS.minPeriodMs is 5 min (MinHubPricesEvery); parseHubTable takes a period of exactly 5 min and refuses 1 s under it and 1 s',
        MARKET_HUBS_LIMITS.minPeriodMs === 5 * 60_000 && five?.nextBuildAt === T0 + 5 * 60_000 && under === null && one === null, j({ five, under, one }));
    });

    // The same bound when the pair is read back from disk: a pair whose body matches its sha256 but has a period under 5 min is deleted whole at start
    await guard('HUB-period-min-restore', async () => {
      const r = rig(fake);
      fake.script('GET', marketHubsPath, marketHubsReply(hubText(T0, P10)));
      await r.b.hubPack.get();
      const short = hubText(T0, 1000);
      fs.writeFileSync(path.join(r.dir, `${MARKET_HUBS}.json`), short);
      fs.writeFileSync(path.join(r.dir, `${MARKET_HUBS}.meta.json`), JSON.stringify({ etag: null, fetchedAt: T0, sha256: sha(short) }));
      const restart = new DatasetBroker({ base: fake.base, dir: r.dir, now: () => T0 + 1000, userAgent: UA });
      const n = fake.requests.length;
      const info = await rejection(restart.hubPack.info());
      const left = files(r.dir), sent = fake.requests.length - n;
      fake.clear('GET', marketHubsPath);
      check('HUB-period-min-restore (H2 re-review, Minor 1): a hub pair on disk whose table has a period of 1 s (its sha256 matches) is deleted whole at start: packVersion rejects unavailable with no retryAt, nothing is sent',
        info !== 'resolved' && info.code === 'unavailable' && info.retryAt === undefined && left.length === 0 && sent === 0, j({ info, left, sent }));
    });

    // The older-table check is skipped only when the held builtAt is more than one table period ahead of now. A held table
    // a little ahead (a client clock 15 min behind the server, a 10 min period) is still a measure: an older table that comes at the next try is refused
    await guard('HUB-older-near-future', async () => {
      const r = rig(fake);
      const BEHIND = 15 * 60_000;
      r.clock.t = T0 - BEHIND;
      fake.script('GET', marketHubsPath, marketHubsReply(hubText(T0, P10)));
      const held = await r.b.hubPack.get();
      const disk = fileBytes(r.dir);
      r.clock.t = T0 - BEHIND + P10; // due one period after the download; the held builtAt is 5 min ahead of now, within one period
      const n = fake.requests.length;
      fake.script('GET', marketHubsPath, marketHubsReply(hubText(T0 - P10, P10)));
      const after = await r.b.hubPack.get();
      fake.clear('GET', marketHubsPath);
      check('HUB-older-near-future (H2 re-review, Minor 2): a held table built 5 min ahead of the client clock is not replaced by an older table: the copy stays in memory and on disk, retryAt = the try + the period',
        held.version === iso(T0) && after.version === iso(T0) && after.retryAt === T0 - BEHIND + 2 * P10 && fileBytes(r.dir) === disk && fake.requests.length - n === 1
        && r.logs.some(l => l.startsWith(`datasets: name=${MARKET_HUBS} status=older`)), j({ v: after.version, retryAt: after.retryAt, logs: r.logs.slice(-2) }));
    });

    // A corrupt hub pair on disk (restore): a body that is not the meta's sha256, and a body that matches it but is not a hub table. Each start
    // deletes both halves and starts clean: packVersion rejects with no retryAt, nothing is sent, and the next getPack downloads a fresh pair
    await guard('HUB-restore-corrupt', async () => {
      const wrong: string[] = [];
      const bad = JSON.stringify({ ...hubBody(T0, P10), version: 2 });
      const cases: [string, (dir: string) => void][] = [
        ['sha256 mismatch', dir => fs.writeFileSync(path.join(dir, `${MARKET_HUBS}.json`), hubText(T0, P10, 1))],
        ['sha256 matches, not a hub table', dir => {
          fs.writeFileSync(path.join(dir, `${MARKET_HUBS}.json`), bad);
          fs.writeFileSync(path.join(dir, `${MARKET_HUBS}.meta.json`), JSON.stringify({ etag: null, fetchedAt: T0, sha256: sha(bad) }));
        }],
      ];
      for (const [what, spoil] of cases) {
        const r = rig(fake);
        fake.script('GET', marketHubsPath, marketHubsReply(hubText(T0, P10)));
        await r.b.hubPack.get();
        spoil(r.dir);
        const restart = new DatasetBroker({ base: fake.base, dir: r.dir, now: () => T0 + 1000, userAgent: UA });
        const n = fake.requests.length;
        const info = await rejection(restart.hubPack.info());
        const left = files(r.dir), sent = fake.requests.length - n;
        const text = hubText(T0, P10, 2);
        fake.script('GET', marketHubsPath, marketHubsReply(text));
        const got = await restart.hubPack.get();
        const meta = readMeta(r.dir, MARKET_HUBS) as { sha256?: unknown; etag?: unknown };
        if (!(info !== 'resolved' && info.code === 'unavailable' && info.retryAt === undefined && left.length === 0 && sent === 0
          && got.sha256 === sha(text) && fake.requests.length - n === 1 && j(files(r.dir)) === j([`${MARKET_HUBS}.json`, `${MARKET_HUBS}.meta.json`]) && meta.sha256 === sha(text)
          && hubReqs(fake, n)[0]?.headers['if-none-match'] === undefined)) wrong.push(`${what}:${j({ info, left, sent })}`);
      }
      fake.clear('GET', marketHubsPath);
      check('HUB-restore-corrupt (H2 review, Minor 3): a hub pair whose body is not its sha256, or matches it but is not a hub table, is deleted whole at start (packVersion rejects with no retryAt, nothing sent); the next getPack downloads with no If-None-Match and writes a fresh pair',
        wrong.length === 0, wrong.join(' ; '));
    });

    // H2.4: a beta 0.1.0 profile (no datasets/ folder) starts clean: no copy, nothing created by packVersion or a failure, the first 200 creates the pair only
    await guard('H2.4', async () => {
      const ud = path.join(root, 'profile-010');
      fs.mkdirSync(ud, { recursive: true });
      fs.writeFileSync(path.join(ud, 'host-settings.json'), '{}');
      const dir = datasetsDir({ userData: ud } as PathCtx);
      const r = rig(fake, dir);
      const info = await rejection(r.b.hubPack.info());
      fake.script('GET', marketHubsPath, marketHubsUnavailableReply('60'));
      const failed = await rejection(r.b.hubPack.get());
      const afterFail = fs.readdirSync(ud).sort();
      r.clock.t = T0 + 60_000;
      fake.script('GET', marketHubsPath, marketHubsReply(hubText(T0, P15)));
      await r.b.hubPack.get();
      const restart = new DatasetBroker({ base: fake.base, dir, now: () => T0 + 120_000, userAgent: UA });
      const n = fake.requests.length;
      const served = await restart.hubPack.get();
      check('HUB-profile-010 (H2.4): over a 0.1.0-shaped profile packVersion rejects (no retryAt), a 503 rejects with retryAt and creates nothing; the first 200 creates datasets/ with the pair only; a restart serves it with no request',
        info !== 'resolved' && info.code === 'unavailable' && info.retryAt === undefined && failed !== 'resolved' && failed.retryAt === T0 + 60_000 && j(afterFail) === j(['host-settings.json'])
        && j(files(dir)) === j([`${MARKET_HUBS}.json`, `${MARKET_HUBS}.meta.json`]) && served.version === iso(T0) && fake.requests.length === n, j({ info, failed, afterFail, files: files(dir) }));
    });
  } finally { await fake.close(); }
}

async function methodChecks(): Promise<void> {
  const fake = await startFakeAi();
  try {
    const r = rig(fake);
    const seen: unknown[][] = [];
    class Spy extends DatasetBroker { override dataset(...a: [string, string]): Promise<DatasetResult> { seen.push(a); return super.dataset(...a); } }
    const spy = new Spy({ base: fake.base, dir: r.dir, now: () => r.clock.t, userAgent: UA });
    const defs = new Map<string, MethodDef<unknown, unknown>>();
    class Recorder extends Dispatcher { override register<P, R>(def: MethodDef<P, R>): void { defs.set(def.name, def as unknown as MethodDef<unknown, unknown>); super.register(def); } }
    const d = new Recorder();
    registerDatasetMethods(d, spy);
    const call = (c: CallCtx, method: string, params?: unknown): Promise<Reply> => d.dispatch(c, { id: 1, method, params });
    const yes = ctxFor(A, [DATAAPI_ORIGIN]);
    const def = defs.get('dataapi.dataset');

    // gate: the dataapi feature (the granted network holds the data API origin), else the reply of an unknown method
    const n0 = fake.requests.length;
    const refused = await Promise.all([[], ['https://other.example'], [DATAAPI_ORIGIN + '/'], ['http://data.eve-cyno.dev']].map(net => call(ctxFor(A, net), 'dataapi.dataset', { name: NOW })));
    check('DS-method-gate: dataapi.dataset is registered with feature dataapi; without the data API origin in the granted network it is not_permitted and nothing is sent',
      def?.feature === 'dataapi' && refused.every(x => x.error?.code === 'not_permitted' && x.error.message === 'dataapi.dataset') && fake.requests.length === n0, j(refused[0]));

    // DS-no-key-no-id, and the extra keys: pick accepts only { name } and refuses any other key
    fake.script('GET', datasetPath(NOW), datasetReply(file(NOW)));
    fake.script('GET', datasetPath(HOUR), datasetReply(file(HOUR)));
    const n = fake.requests.length;
    const plain = await call(yes, 'dataapi.dataset', { name: NOW });
    const plainHour = await call(yes, 'dataapi.dataset', { name: HOUR });
    const extras: Record<string, unknown> = { id: 'evil.plugin.id', pluginId: A, url: 'https://evil.example/x', origin: 'https://evil.example', base: 'https://evil.example',
      headers: { 'X-API-Key': 'EXTRA-KEY-SENTINEL' }, apiKey: 'EXTRA-KEY-SENTINEL', query: '?a=1', etag: '"forged"' };
    const k = fake.requests.length;
    const refusedExtra: string[] = [];
    for (const [key, value] of Object.entries(extras)) refusedExtra.push((await call(yes, 'dataapi.dataset', { name: PROFILE, [key]: value })).error?.code ?? 'ok');
    const withAll = await call(yes, 'dataapi.dataset', { name: PROFILE, ...extras });
    const sentForExtra = fake.requests.length - k;
    const q = reqs(fake, n);
    const pickCode = (p: unknown): string => { if (!def) return 'no def'; try { return j(def.pick(p)); } catch (e) { return String((e as { code?: string })?.code); } };
    const wire = j(q);
    check('DS-no-key-no-id: each request is a GET of /v1/datasets/<name>.json with no query, no body, no X-API-Key, no plugin id anywhere, and the host User-Agent',
      plain.result !== undefined && (plain.result as DatasetResult).ok === true && q.length === 2 && q.every((x, i) => x.method === 'GET' && x.path === datasetPath(i === 0 ? NOW : HOUR) && !x.path.includes('?')
        && x.body === null && x.headers['x-api-key'] === undefined && x.headers['user-agent'] === UA && x.headers['if-none-match'] === undefined)
      && !wire.includes(A) && !wire.includes('dev.example'), wire.slice(0, 400));
    check('DS-extra-keys-refused: pick accepts { name } alone; params with any other key (an id, a URL, an origin, headers, a key, a query, an ETag) are bad_params, the broker is not called and nothing is sent',
      pickCode({ name: HOUR }) === j({ name: HOUR }) && pickCode({ name: HOUR, url: 'https://evil.example/x' }) === 'bad_params' && (plainHour.result as DatasetResult)?.ok === true
      && refusedExtra.length === Object.keys(extras).length && refusedExtra.every(c => c === 'bad_params') && withAll.error?.code === 'bad_params' && sentForExtra === 0
      && seen.length === 2 && seen.every(a => a.length === 2 && a[0] === A) && seen[1][1] === HOUR && !/evil|EXTRA-KEY-SENTINEL|forged|\?a=1/.test(wire),
      j({ refusedExtra, withAll, seen, sentForExtra }));

    // DS-bad-name through the method: a name that is not a string or not one of the three, or no object at all, is bad_params; nothing is sent
    const m = fake.requests.length;
    const bad: unknown[] = [undefined, null, [], 'intel-gates-now', {}, { name: 7 }, { name: 'intel-gates' }, { name: '../intel-gates-now' }];
    const codes: string[] = [];
    for (const p of bad) codes.push((await call(yes, 'dataapi.dataset', p)).error?.code ?? 'ok');
    check('DS-bad-name-method: through the dispatcher every bad params shape or unknown name is bad_params and nothing is sent', codes.every(c => c === 'bad_params') && fake.requests.length === m, codes.join());

    // rate_limited crosses the dispatcher as rate_limited
    const lim = rig(fake);
    const d2 = new Dispatcher();
    registerDatasetMethods(d2, lim.b);
    fake.script('GET', datasetPath(NOW), datasetReply(file(NOW)));
    for (let i = 0; i < DATASET_LIMITS.perMinute; i++) await lim.b.dataset(A, NOW);
    const over = await d2.dispatch(yes, { id: 2, method: 'dataapi.dataset', params: { name: NOW } });
    check('DS-method-rate: the 61st call in a minute is the error rate_limited through the dispatcher', over.error?.code === 'rate_limited', j(over));
  } finally { await fake.close(); }
}

// ---- the order books of the hubs: the market.depth pack door of the same fetcher (API 1.37.0) ----
const depthBody = (at: number, period = P15, tag = 0): Record<string, unknown> => marketDepthTable({ builtAt: iso(at), nextBuildAt: iso(at + period), tag });
const depthText = (at: number, period = P15, tag = 0): string => JSON.stringify(depthBody(at, period, tag));
/** The file the data API's own tests expect from its builder, byte for byte (two hubs, 60 types; some of them made up). */
const DEPTH_FIXTURE = path.join(__dirname, '..', 'test', 'fixtures', 'hub-depth', 'expected.depth.json');
const DEPTH_FIXTURE_SHA = 'ad54fe7a03f52552f978b513aba61de5a15229410aa54ee1ef8af6a2d45cdc84';
type DepthHub = { key: string; region: number; station: number; asOf: string; skip: unknown[]; types: Record<'id' | 'n' | 'buy' | 'buyQty', unknown[]>; steps: Record<'price' | 'qty', unknown[]> };
type DepthBody = Record<string, unknown> & { builtAt: string; hubs: DepthHub[] };
/** The small file with one change in it. */
const changed = (edit: (b: DepthBody) => void, period = P10): string => { const b = JSON.parse(depthText(T0, period)) as DepthBody; edit(b); return JSON.stringify(b); };

async function depthChecks(): Promise<void> {
  const fake = await startFakeAi();
  try {
    await guard('DEPTH-not-a-dataset', async () => {
      const r = rig(fake), n = fake.requests.length;
      const codes = [await codeOf(r.b.dataset(A, MARKET_DEPTH)), await codeOf(r.b.dataset(A, 'market.depth'))];
      const info = await rejection(r.b.depthPack.info());
      check('DEPTH-not-a-dataset: hub-depth and market.depth through dataapi.dataset are bad_params, packVersion without a copy is unavailable, and nothing is sent before the first getPack',
        codes.join() === 'bad_params,bad_params' && info !== 'resolved' && info.code === 'unavailable' && info.retryAt === undefined && fake.requests.length === n, j({ codes, info }));
    });

    // The request is fixed: two profiles, two host versions, a copy held or not of the other file. Nothing of the player, the hub or a type is in it.
    await guard('DEPTH-privacy', async () => {
      const n = fake.requests.length;
      const text = depthText(T0, P10);
      for (const [dir, ua] of [['profile-one', 'EVE-Cyno/0.1.0'], ['profile-two-other-user', 'EVE-Cyno/9.9.9']] as const) {
        const b = new DatasetBroker({ base: fake.base, dir: path.join(root, `depth-${dir}`, 'datasets'), now: () => T0, userAgent: ua });
        fake.script('GET', marketDepthPath, marketHubsReply(text, { gzip: true }));
        await b.depthPack.get();
      }
      const later = new DatasetBroker({ base: fake.base, dir: path.join(root, 'depth-profile-one', 'datasets'), now: () => T0 + P10, userAgent: 'EVE-Cyno/0.1.0' });
      fake.script('GET', marketDepthPath, marketHubsNotModifiedReply(marketHubsEtag(text)));
      await later.depthPack.get();
      const q = fake.requests.slice(n);
      const names = (i: number): string => Object.keys(q[i].headers).sort().join();
      check('DEPTH-privacy: two profiles send the same request, a GET of /v1/datasets/hub-depth.json with no query and no body and only accept, accept-encoding, connection, host and the constant User-Agent; a later one adds the public ETag as If-None-Match',
        q.length === 3 && j([q[0].method, q[0].path, q[0].headers, q[0].body]) === j([q[1].method, q[1].path, q[1].headers, q[1].body])
        && q.every(x => x.method === 'GET' && x.path === '/v1/datasets/hub-depth.json' && x.body === null && x.headers['user-agent'] === MARKET_HUBS_USER_AGENT && x.headers['accept-encoding'] === 'gzip')
        && names(0) === 'accept,accept-encoding,connection,host,user-agent' && names(2) === 'accept,accept-encoding,connection,host,if-none-match,user-agent'
        && q[2].headers['if-none-match'] === marketHubsEtag(text), j(q.map(x => x.headers)));
    });

    await guard('DEPTH-fixture', async () => {
      const bytes = fs.readFileSync(DEPTH_FIXTURE);
      const t = parseHubDepth(bytes);
      const r = rig(fake);
      fake.script('GET', marketDepthPath, marketHubsReply(bytes, { gzip: true }));
      const got = await r.b.depthPack.get();
      const again = await rig(fake, r.dir).b.depthPack.info();
      check('DEPTH-fixture: the file the data API expects of its own builder (SHA-256 pinned) is accepted, and getPack answers its bytes, SHA-256, size and builtAt as the version; a restart reads the same from disk',
        sha(bytes) === DEPTH_FIXTURE_SHA && j(t) === j({ version: '2026-12-27T15:59:23Z', builtAt: Date.parse('2026-12-27T15:59:23Z'), nextBuildAt: Date.parse('2026-12-27T16:14:23Z') })
        && got.id === 'market.depth' && got.version === '2026-12-27T15:59:23Z' && got.sha256 === DEPTH_FIXTURE_SHA && got.size === bytes.length && Buffer.from(got.bytes).equals(bytes)
        && j(files(r.dir)) === j(['hub-depth.json', 'hub-depth.meta.json']) && again.id === 'market.depth' && again.sha256 === DEPTH_FIXTURE_SHA, j({ sha: sha(bytes), t, id: got.id, v: got.version }));
    });

    // The two files know nothing of each other: a state of one never shows on the other
    await guard('DEPTH-own-slot', async () => {
      const r = rig(fake), n = fake.requests.length;
      fake.script('GET', marketHubsPath, marketHubsReply(hubText(T0, P10)));
      fake.script('GET', marketDepthPath, jsonReply({ error: 'x' }, 500));
      const hubs = await r.b.hubPack.get();
      const depth = await rejection(r.b.depthPack.get());
      const hubsAfter = await r.b.hubPack.info();
      const paths = fake.requests.slice(n).map(x => x.path).join();
      r.clock.t = T0 + P15;
      fake.script('GET', marketDepthPath, marketHubsReply(depthText(T0 + P15, P10)));
      const late = await r.b.depthPack.get();
      check('DEPTH-own-slot: a failed depth download backs off alone (15 min without a copy and without Retry-After); the hub table is served without retryAt, one request each; both pairs lie side by side on disk',
        hubs.id === 'market.hubs' && !('retryAt' in hubsAfter) && depth !== 'resolved' && depth.code === 'unavailable' && depth.retryAt === T0 + P15 && paths === `${marketHubsPath},${marketDepthPath}`
        && late.id === 'market.depth' && files(r.dir).join() === 'hub-depth.json,hub-depth.meta.json,market-hubs.json,market-hubs.meta.json', j({ depth, paths, files: files(r.dir) }));
    });

    await guard('DEPTH-floor', async () => {
      const r = rig(fake);
      fake.script('GET', marketDepthPath, marketHubsReply(depthText(T0, P10)));
      await r.b.depthPack.get();
      const n = fake.requests.length;
      r.clock.t = T0 + P10 - 1;
      const fresh = await r.b.depthPack.refresh();
      await r.b.depthPack.get();
      const early = fake.requests.length - n;
      r.clock.t = T0 + P10;
      fake.script('GET', marketDepthPath, marketHubsReply(depthText(T0 + P10, P10)));
      const next = await r.b.depthPack.refresh();
      check('DEPTH-floor: before nextBuildAt refreshPack is fresh with that time and nothing is sent; at nextBuildAt it downloads',
        j(fresh) === j({ ok: false, reason: 'fresh', nextAt: T0 + P10 }) && early === 0 && j(next) === j({ ok: true, version: iso(T0 + P10) }), j({ fresh, early, next }));
    });

    // Every rule of the file, one change at a time: refused whole, the held copy stays in memory and on disk
    await guard('DEPTH-bad-file', async () => {
      const variants: [string, string][] = [
        ['not JSON', '{"format":"hub-depth",'], ['the hub table', hubText(T0, P10)],
        ['version 2', changed(b => { b.version = 2; })], ['builtAt not UTC', changed(b => { b.builtAt = '2027-01-15T08:00:00+01:00'; })],
        ['a period 1 s under 5 min', changed(b => { b.nextBuildAt = iso(T0 + 5 * 60_000 - 1000); })],
        ['no hubs', changed(b => { b.hubs = []; })], ['hubs out of order', changed(b => { b.hubs.reverse(); })], ['a hub twice', changed(b => { b.hubs[1] = b.hubs[0]; })],
        ['six hubs', changed(b => { b.hubs.push(b.hubs[4]); })], ['an unknown hub', changed(b => { b.hubs[4].key = 'perimeter'; })],
        ['a wrong region', changed(b => { b.hubs[1].region = 10000002; })], ['a wrong station', changed(b => { b.hubs[2].station = 60011867; })],
        ['asOf not a time', changed(b => { b.hubs[3].asOf = 'yesterday'; })], ['asOf after builtAt', changed(b => { b.hubs[3].asOf = iso(T0 + 1000); })],
        ['skip not a list', changed(b => { (b.hubs[0] as Record<string, unknown>).skip = null; })], ['skip not ascending', changed(b => { b.hubs[0].skip = [37, 36]; })],
        ['a skip id twice', changed(b => { b.hubs[0].skip = [36, 36]; })], ['a skip id of 0', changed(b => { b.hubs[0].skip = [0, 36]; })],
        ['a type in skip and in types', changed(b => { b.hubs[0].skip = [35]; })],
        ['ids not ascending', changed(b => { b.hubs[0].types.id = [35, 34]; })], ['a type id twice', changed(b => { b.hubs[0].types.id = [34, 34]; })],
        ['a type id of 0', changed(b => { b.hubs[0].types.id = [0, 35]; })], ['a type id as text', changed(b => { b.hubs[0].types.id = ['34', 35]; })],
        ['n one short', changed(b => { b.hubs[0].types.n = [2]; })], ['buy one short', changed(b => { b.hubs[0].types.buy = [361]; })], ['buyQty one long', changed(b => { b.hubs[0].types.buyQty = [1, 1, 1]; })],
        ['price and qty of two lengths', changed(b => { b.hubs[0].steps.qty = [1000]; })],
        ['n past the steps', changed(b => { b.hubs[0].types.n = [3, 0]; })], ['a step no type owns', changed(b => { b.hubs[0].types.n = [1, 0]; })],
        ['n negative', changed(b => { b.hubs[0].types.n = [3, -1]; })], ['n a fraction', changed(b => { b.hubs[0].types.n = [1.5, 0.5]; })],
        ['a first price of 0', changed(b => { b.hubs[0].steps.price = [0, 5]; })], ['a second price that does not rise', changed(b => { b.hubs[0].steps.price = [420, 0]; })],
        ['a price that falls', changed(b => { b.hubs[0].steps.price = [420, -5]; })], ['a price in ISK with a fraction', changed(b => { b.hubs[0].steps.price = [4.2, 5]; })],
        ['a price as text', changed(b => { b.hubs[0].steps.price = ['420', 5]; })],
        ['a first price over 10^15', changed(b => { b.hubs[0].steps.price = [1e15 + 1, 5]; })], ['a running price over 10^15', changed(b => { b.hubs[0].steps.price = [1e15, 1]; })],
        ['a quantity of 0', changed(b => { b.hubs[0].steps.qty = [0, 250_000]; })], ['a quantity past the safe integers', changed(b => { b.hubs[0].steps.qty = [2 ** 53, 250_000]; })],
        ['a buy price with no units', changed(b => { b.hubs[0].types.buyQty = [0, 70]; })], ['buy units with no price', changed(b => { b.hubs[0].types.buy = [0, 900]; })],
        ['a buy over 10^15', changed(b => { b.hubs[0].types.buy = [1e15 + 1, 900]; })], ['a type with neither side', changed(b => { b.hubs[0].types.buy = [361, 0]; b.hubs[0].types.buyQty = [5000, 0]; })],
        ['a fault in the last hub only', changed(b => { b.hubs[4].steps.qty = [1000, 0]; })],
        ['no type at all', changed(b => { for (const h of b.hubs) { h.types = { id: [], n: [], buy: [], buyQty: [] }; h.steps = { price: [], qty: [] }; } })],
        ['an older file', depthText(T0 - P10, P10)],
      ];
      const accepted: string[] = [];
      for (const [what, edit] of [['unchanged', () => undefined], ['one hub', b => { b.hubs = [b.hubs[3]]; }], ['a price of 10^15', b => { b.hubs[0].steps.price = [1e15 - 1, 1]; }],
        ['no buy', b => { b.hubs[0].types.buy = [0, 900]; b.hubs[0].types.buyQty = [0, 70]; }]] as [string, (b: DepthBody) => void][]) if (parseHubDepth(Buffer.from(changed(edit))) === null) accepted.push(what);
      const wrong: string[] = [];
      for (const [what, bad] of variants) {
        const r = rig(fake);
        fake.script('GET', marketDepthPath, marketHubsReply(depthText(T0, P10)));
        const before = await r.b.depthPack.get();
        const disk = fileBytes(r.dir);
        r.clock.t = T0 + P10;
        fake.script('GET', marketDepthPath, marketHubsReply(bad));
        const after = await r.b.depthPack.get();
        const kept = await new DatasetBroker({ base: fake.base, dir: r.dir, now: () => T0 + 1, userAgent: UA }).depthPack.info();
        if (!(Buffer.from(after.bytes).equals(Buffer.from(before.bytes)) && after.version === before.version && after.retryAt === T0 + 2 * P10 && fileBytes(r.dir) === disk && kept.sha256 === before.sha256
          && r.logs.at(-1)?.includes(what === 'an older file' ? 'status=older' : 'status=invalid'))) wrong.push(`${what}:${j({ v: after.version, retryAt: after.retryAt, log: r.logs.at(-1) })}`);
      }
      const none = rig(fake);
      fake.script('GET', marketDepthPath, marketHubsReply(variants[2][1]));
      const noCopy = await rejection(none.b.depthPack.get());
      check(`DEPTH-bad-file: each of ${variants.length} bad files is refused whole: the held copy answers with retryAt, both files on disk keep their bytes, a restart serves the old copy; with no copy the pack is unavailable and nothing is written`,
        wrong.length === 0 && noCopy !== 'resolved' && noCopy.code === 'unavailable' && files(none.dir).length === 0, wrong.join(' ; ') || j(noCopy));
      check('DEPTH-good-edges: the same small file unchanged, with one hub, with a price of exactly 10^15 hundredths and with a type nobody buys is accepted', accepted.length === 0, accepted.join());
    });

    await guard('DEPTH-too-large', async () => {
      const r = rig(fake);
      fake.script('GET', marketDepthPath, marketHubsReply(depthText(T0, P10)));
      await r.b.depthPack.get();
      const disk = fileBytes(r.dir);
      r.clock.t = T0 + P10;
      fake.script('GET', marketDepthPath, marketHubsReply(Buffer.alloc(MAX_PACK_BYTES + 1, 0x20), { gzip: true }));
      const after = await r.b.depthPack.get();
      const room = depthText(T0 + 2 * P10, P10) + ' '.repeat(12 * 1024 * 1024);
      r.clock.t = T0 + 2 * P10;
      fake.script('GET', marketDepthPath, marketHubsReply(room, { gzip: true }));
      const big = await r.b.depthPack.get();
      check('DEPTH-too-large: a body that inflates past 16 MiB is refused and the held copy stays in memory and on disk; one of 12 MiB is taken',
        after.version === iso(T0) && after.retryAt === T0 + 2 * P10 && r.logs.some(l => l === `datasets: name=${MARKET_DEPTH} status=too_large ms=0`) && disk.length > 0
        && big.version === iso(T0 + 2 * P10) && big.size === room.length, j({ v: after.version, logs: r.logs, big: big.version }));
    });

    await guard('DEPTH-404', async () => {
      const r = rig(fake);
      fake.script('GET', marketHubsPath, marketHubsReply(hubText(T0, P10)));
      await r.b.hubPack.get();
      fake.script('GET', marketDepthPath, marketHubsReply(depthText(T0, P10)));
      await r.b.depthPack.get();
      r.clock.t = T0 + P10;
      fake.script('GET', marketDepthPath, datasetMissingReply());
      const gone = await rejection(r.b.depthPack.get());
      const restart = await rejection(new DatasetBroker({ base: fake.base, dir: r.dir, now: () => T0 + P10, userAgent: UA }).depthPack.info());
      check('DEPTH-404: a 404 withdraws the file: the copy leaves memory and disk, getPack is unavailable with retryAt one period on, and the hub table stays',
        gone !== 'resolved' && gone.code === 'unavailable' && gone.retryAt === T0 + 2 * P10 && restart !== 'resolved' && files(r.dir).join() === 'market-hubs.json,market-hubs.meta.json', j({ gone, restart, files: files(r.dir) }));
    });

    // No connection: 60 s, then twice as long each time, up to the period; the same for both files
    await guard('PACKS-offline-backoff', async () => {
      const out: string[] = [];
      for (const [what, pick, at, text] of [['hubs', (b: DatasetBroker) => b.hubPack, marketHubsPath, hubText], ['depth', (b: DatasetBroker) => b.depthPack, marketDepthPath, depthText]] as const) {
        const waits = async (r: Rig, n: number): Promise<number[]> => {
          const got: number[] = [];
          for (let i = 0; i < n; i++) {
            fake.script('GET', at, { chunks: [], drop: true }); // the connection ends with no answer, like a refused one
            const e = await pick(r.b).get().then(v => v.retryAt, (x: HubErr) => x.retryAt as number);
            got.push((e ?? 0) - r.clock.t);
            const sent = fake.requests.length;
            r.clock.t = (e ?? 0) - 1;
            await pick(r.b).get().catch(() => undefined);
            if (fake.requests.length !== sent) out.push(`${what}: asked before retryAt`);
            r.clock.t += 1;
          }
          return got;
        };
        const r = rig(fake);
        const none = await waits(r, 6);
        fake.script('GET', at, jsonReply({ error: 'x' }, 500)); // a server answered: the row ends, the period stands
        const server = await rejection(pick(r.b).get());
        const period = server === 'resolved' ? 0 : (server.retryAt as number) - r.clock.t;
        r.clock.t += period;
        const again = await waits(r, 2);
        fake.script('GET', at, marketHubsReply(text(r.clock.t, P10)));
        await pick(r.b).get();
        r.clock.t += P10;
        const held = await waits(r, 6);
        const s = (ms: number[]): string => ms.map(x => x / 1000).join();
        if (s(none) !== '60,120,240,480,900,900' || period !== P15 || s(again) !== '60,120' || s(held) !== '60,120,240,480,600,600') out.push(`${what}: ${j({ none: s(none), period, again: s(again), held: s(held) })}`);
        const refused = await rejection(pick(rig({ base: 'http://127.0.0.1:9' }).b).get());
        if (refused === 'resolved' || refused.retryAt !== T0 + 60_000) out.push(`${what}: refused connection ${j(refused)}`);
      }
      check('PACKS-offline-backoff: for both files a failure for want of a connection waits 60 s, doubling with each in a row up to the period (15 min without a copy, 10 min of the held file); an answer of the server or a success starts the row again; nothing is sent before retryAt',
        out.length === 0, out.join(' ; '));
    });

    // A server that answered was asked: whatever is wrong with its answer, the whole period stands, also in a row of tries without a connection
    await guard('PACKS-answer-full-period', async () => {
      const out: string[] = [];
      for (const [what, pick, at, text] of [['hubs', (b: DatasetBroker) => b.hubPack, marketHubsPath, hubText], ['depth', (b: DatasetBroker) => b.depthPack, marketDepthPath, depthText]] as const) {
        const body = text(T0, P10), z = zlib.gzipSync(body), half = Math.floor(z.length / 2);
        const bad = Buffer.from(z);
        bad[bad.length - 5] ^= 0xff;
        const gz = { 'content-encoding': 'gzip' };
        const answers: [string, FakeReply[]][] = [
          ['a cut body', [{ chunks: [body.slice(0, 100)], drop: true }]],
          ['a cut gzip body', [{ headers: gz, chunks: [z.subarray(0, half)], drop: true }]],
          ['a gzip body that does not inflate', [{ headers: gz, chunks: [bad] }]],
          ['another Content-Encoding', [{ headers: { 'content-encoding': 'br' }, chunks: ['x'] }]],
          ['a redirect, then no connection', [{ status: 302, headers: { location: at }, chunks: ['x'] }, { chunks: [], drop: true }]],
        ];
        for (const [name, replies] of answers) {
          for (const held of [false, true]) {
            const r = rig(fake);
            if (held) { fake.script('GET', at, marketHubsReply(body)); await pick(r.b).get(); r.clock.t = T0 + P10; }
            const wait = async (rs: FakeReply[]): Promise<number> => {
              for (const x of rs) fake.script('GET', at, x);
              const until = await pick(r.b).get().then(v => v.retryAt, (x: HubErr) => x.retryAt as number);
              const ms = (until ?? 0) - r.clock.t;
              r.clock.t += ms;
              return ms / 1000;
            };
            const none: FakeReply[] = [{ chunks: [], drop: true }];
            const got = [await wait(replies), await wait(none), await wait(none), await wait(replies), await wait(none)].join();
            const p = held ? 600 : 900;
            if (got !== `${p},60,120,${p},60`) out.push(`${what}, ${name}, ${held ? 'held' : 'no copy'}: ${got}`);
          }
        }
      }
      check('PACKS-answer-full-period: for both files a cut body, a body that does not inflate, another Content-Encoding and a redirect that leads nowhere wait the whole period (15 min without a copy, 10 min of the held file) and end the row of tries without an answer',
        out.length === 0, out.join(' ; '));
    });

    // The copy restored from disk holds the file's bytes, not a buffer of the 16 MiB cap
    await guard('PACKS-restore-size', async () => {
      const out: string[] = [];
      for (const [name, pick, at, text] of [['market-hubs', (b: DatasetBroker) => b.hubPack, marketHubsPath, hubText], ['hub-depth', (b: DatasetBroker) => b.depthPack, marketDepthPath, depthText]] as const) {
        const r = rig(fake), body = text(T0, P10);
        fake.script('GET', at, marketHubsReply(body));
        await pick(r.b).get();
        const again = new DatasetBroker({ base: fake.base, dir: r.dir, now: () => T0, userAgent: UA });
        const info = await pick(again).info();
        const kept = (again as unknown as { slots: Map<string, { copy: { body: Buffer } | null }> }).slots.get(name)?.copy?.body;
        if (info.sha256 !== sha(body) || !kept || kept.toString() !== body || kept.buffer.byteLength > Buffer.byteLength(body) + 1) out.push(`${name}: file ${Buffer.byteLength(body)}, held ${kept?.buffer.byteLength}`);
      }
      check('PACKS-restore-size: a pack restored from disk holds a buffer of the size of its file, not of the cap', out.length === 0, out.join(' ; '));
    });
  } finally { await fake.close(); }
}

// ---- wiring and source rules ----
function wideChecks(): void {
  const src = (f: string): string => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
  const ds = src('ai/datasets.ts'), plugins = src('plugins.ts'), main = src('main.ts');
  check('DS-wired: PluginHost registers registerDatasetMethods next to registerDataApiMethods; main.ts builds the broker over datasetsDir() with the test-only base',
    /if \(opts\.datasets\) registerDatasetMethods\(this\.dispatcher, opts\.datasets\);/.test(plugins) && /new DatasetBroker\(\{ base: \(TEST_BUILD && process\.env\.EVECYNO_TEST_DATAAPI_BASE\) \|\| DATAAPI_ORIGIN, dir: datasetsDir\(\)/.test(main));
  check('DS-base-test-only: the product always asks the real origin; no key, vault or plugin id in the broker; fetchBounded is the transport',
    /TEST_BUILD \? o\.base : DATAAPI_ORIGIN/.test(ds) && !/X-API-Key|secrets|vault|requestStream/i.test(ds.replace(/^\s*\/\/.*$/gm, '')) && /fetchBounded\(/.test(ds) && !ds.includes('EVECYNO_TEST_DATAAPI_BASE'));
  // Code only: comment lines and trailing // comments dropped.
  const code = (t: string): string => t.split('\n').filter(l => !/^\s*(\/\/|\/\*\*|\*)/.test(l)).map(l => l.replace(/\s\/\/ .*$/, '')).join('\n');
  check('HUB-wired: PluginHost gives DataPacks the broker\'s hub door as the market.hubs source, and only when it has the broker',
    /new DataPacks\(opts\.dataDir \?\? bundledDataDir\(\), readCapped, opts\.datasets \? \{ 'market\.hubs': opts\.datasets\.hubPack \} : \{\}\)/.test(plugins));
  check('DEPTH-wired: PluginHost gives the broker\'s depth door as the source of market.depth, and only when it has the broker',
    /if \(opts\.datasets\) packs\.setSource\('market\.depth', opts\.datasets\.depthPack\);/.test(plugins));
  check('HUB-no-timer (P0-D3): the fetcher keeps no timer (no setTimeout or setInterval in ai/datasets.ts) and main.ts starts nothing for the hub table',
    !/setTimeout|setInterval/.test(code(ds)) && !/hubPack|market-hubs|market\.hubs/.test(code(main)));
  // unavailableUntil (the rejection that carries retryAt) is thrown by the market.hubs pack path only.
  const calls: string[] = [];
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f);
      else if (e.name.endsWith('.ts') && !e.name.startsWith('selftest-')) {
        const lines = code(fs.readFileSync(f, 'utf8')).split('\n');
        lines.forEach(l => { if (/unavailableUntil\(/.test(l)) calls.push(`${path.relative(path.join(__dirname, '..', 'src'), f)}:${l.trim()}`); });
      }
    }
  };
  walk(path.join(__dirname, '..', 'src'));
  const hubInfo = ds.slice(ds.indexOf('private hubInfoOf('), ds.indexOf('private clockBack('));
  check('HUB-unavailable-until-scope: outside the selftests unavailableUntil( is called once, in the hub door\'s hubInfoOf (ai/datasets.ts), and nowhere else',
    calls.length === 1 && calls[0].startsWith(path.join('ai', 'datasets.ts') + ':') && /unavailableUntil\(PACK_UNAVAILABLE, s\.retryAt\)/.test(hubInfo), calls.join(' ; '));
}

async function main(): Promise<void> {
  try {
    await brokerChecks();
    await methodChecks();
    await hubChecks();
    await depthChecks();
    wideChecks();
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  suite.end();
  process.exit();
}
void main();
