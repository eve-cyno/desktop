// Pure part: paged-run decisions. The run itself (assets-run.test.ts) is tested with the engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ASSET_PAGE_SIZE, EXPIRES_READ_ALLOWANCE_MAX_MS, EXPIRES_SPREAD_MS, SHARE_RETRY_MAX, cacheHorizon, countMatches, endsAtNotFound, expiresSpread, expiryWait,
  needsCountProbe, pageErrorAction, pageSizeOf,
  pagesDigest, pastCacheWindow, planFailure, runConsistent, sameSnapshot, snapshotLastModified, withCount, type PageRead,
} from '../src/logic/pages.js';
import { RATE_SHARE_MESSAGE, type Outcome } from '../src/logic/backoff.js';
import { FakeClock } from './fakes/clock.js';
import { FakeEsi, SCOPE_ASSETS } from './fakes/esi.js';
import { generate } from './fixtures/assets.js';

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const half = () => 0.5; // jitter 30 000 ms

test('expiresAt less than 5 s away: wait until it has passed (+1 s) and read page 1 again; at most twice', () => {
  assert.deepEqual(expiryWait({ expiresAt: NOW + 3000, now: NOW, restarts: 0 }), { action: 'restart', waitMs: 4000 });
  assert.deepEqual(expiryWait({ expiresAt: NOW + 3000, now: NOW, restarts: 1 }), { action: 'restart', waitMs: 4000 });
  assert.deepEqual(expiryWait({ expiresAt: NOW + 3000, now: NOW, restarts: 2 }), { action: 'proceed' }, 'bounded: go on with the page in hand');
  assert.deepEqual(expiryWait({ expiresAt: NOW - 2000, now: NOW, restarts: 0 }), { action: 'restart', waitMs: 0 }, 'already past: no wait beyond the 1 s margin that has gone');
});

test('expiresAt 5 s or more away, or null: proceed', () => {
  assert.deepEqual(expiryWait({ expiresAt: NOW + 5000, now: NOW, restarts: 0 }), { action: 'proceed' });
  assert.deepEqual(expiryWait({ expiresAt: NOW + 3_600_000, now: NOW, restarts: 0 }), { action: 'proceed' });
  assert.deepEqual(expiryWait({ expiresAt: null, now: NOW, restarts: 0 }), { action: 'proceed' });
});

test('pages digest: page count and every ETag in page order; no digest without every ETag', () => {
  const d = pagesDigest(3, ['"a"', '"b"', '"c"']);
  assert.ok(d !== null && d.startsWith('p3-'));
  assert.equal(pagesDigest(3, ['"a"', '"b"', '"c"']), d, 'stable');
  assert.notEqual(pagesDigest(3, ['"a"', '"c"', '"b"']), d, 'order counts');
  assert.notEqual(pagesDigest(3, ['"a"', '"b"', '"d"']), d, 'the last page counts');
  assert.notEqual(pagesDigest(2, ['"a"', '"b"']), pagesDigest(3, ['"a"', '"b"', '"c"']));
  assert.notEqual(pagesDigest(2, ['"a","b"', '']), pagesDigest(2, ['"a"', '"b",""']), 'no ambiguity between joined ETags');
  assert.equal(pagesDigest(3, ['"a"', null, '"c"']), null, 'a page without an ETag: no proof');
  assert.equal(pagesDigest(3, ['"a"', '"b"']), null, 'every page');
});

test('same snapshot: a completed run on record with the same page count and digest only', () => {
  const row = { lastOkAt: 2000, pages: 3, etag: 'p3-x' };
  assert.equal(sameSnapshot(row, 3, 'p3-x'), true);
  assert.equal(sameSnapshot(row, 3, 'p3-y'), false);
  assert.equal(sameSnapshot(row, 4, 'p3-x'), false);
  assert.equal(sameSnapshot({ ...row, lastOkAt: null }, 3, 'p3-x'), false, 'no completed run yet');
  assert.equal(sameSnapshot({ ...row, etag: null }, 3, null), false, 'no digest, no proof');
});

const read = (lastModified: number | null, fromCache = false, pages: number | null = 3): PageRead => ({ lastModified, pages, etag: '"e"', fromCache, expiresAt: null });

test('run consistency, past the cache window: the fresh pages share one Last-Modified; a revalidated page keeps its own', () => {
  assert.equal(runConsistent([read(5000), read(5000), read(5000)], true), true);
  assert.equal(runConsistent([read(5000), read(4000, true), read(3000, true)], true), true, 'a change on page 1 only');
  assert.equal(runConsistent([read(4000, true), read(4000, true), read(5000)], true), true, 'a change on page 3 only');
  assert.equal(runConsistent([read(4000, true), read(4000, true), read(4000, true)], true), true, 'every page revalidated');
  assert.equal(runConsistent([read(5000), read(6000), read(4000, true)], true), false, 'two fresh pages of two generations');
  assert.equal(runConsistent([read(5000), read(5000, false, 4), read(5000)], true), false, 'another X-Pages');
  assert.equal(runConsistent([read(5000), read(null, true), read(5000)], true), false, 'a page without Last-Modified');
  assert.equal(runConsistent([], true), false);
});

test('run consistency, inside the cache window: every page shares one Last-Modified, a cached one too', () => {
  assert.equal(runConsistent([read(5000, true), read(5000, true), read(5000)], false), true);
  assert.equal(runConsistent([read(5000), read(4000, true), read(4000, true)], false), false, 'a cache hit may be an older generation');
  assert.equal(runConsistent([read(5000), read(5000), read(5000, false, 2)], false), false);
});

// One ESI generation has one Expires (the broker refreshes Expires on a 304), so the pages exempt from the Last-Modified test must share it.
const H = 3_600_000;
const at = (lastModified: number, fromCache: boolean, expiresAt: number | null): PageRead => ({ lastModified, pages: 2, etag: '"e"', fromCache, expiresAt });

test('run consistency (F8), past the cache window: a run that crosses an ESI generation fails, one generation passes', () => {
  const L0 = NOW - H;
  const L1 = NOW;
  // page 1 a 304 of generation G0 (Expires L1), then ESI moves to G1 and page 2 is read fresh (Expires L1 + 1 h)
  assert.equal(runConsistent([at(L0, true, L1), at(L1, false, L1 + H)], true, NOW - 1000), false, 'a 304 of G0 and a fresh page of G1');
  assert.equal(runConsistent([at(L0, true, L1), at(L1, false, L1 + H)], true), false, 'the default runStart counts every Expires');
  // the plugin restarted (the in-memory horizon is gone): page 1 a plain cache hit of an aborted run, page 2 fresh of the next generation
  assert.equal(runConsistent([at(L0, true, L1 - 5000), at(L1, false, L1 + H)], true, NOW - 10_000), false, 'a cache hit of G0 and a fresh page of G1');
  assert.equal(runConsistent([at(L0, true, L1 + H), at(L1, false, L1 + H + 2000)], true, NOW - 1000), true, 'one generation: the 304 and the fresh page share Expires');
  assert.equal(runConsistent([at(L0, true, L1 + H), at(L0, true, L1 + H + 60_000)], true, NOW), true, '60 s apart: clock noise');
  assert.equal(runConsistent([at(L0, true, L1 + H), at(L0, true, L1 + H + 60_001)], true, NOW), false);
  assert.equal(runConsistent([at(L0, true, null), at(L1, false, L1 + H)], true, NOW), true, 'a 304 without Expires stays exempt');
  assert.equal(runConsistent([at(L0, true, NOW - 1), at(L1, false, L1 + H)], true, NOW), true, 'an Expires not past the run start (a stale header kept by a 304) is not counted');
  assert.equal(runConsistent([at(L1, true, L1), at(L1, false, L1 + H)], false, NOW - 1000), true, 'inside the cache window the one Last-Modified rule decides alone');
});

test('expires spread: max - min of the Expires past the run start; null without one', () => {
  assert.equal(expiresSpread([at(1, true, NOW + 5000), at(1, false, NOW + 2000), at(1, false, null)], NOW), 3000);
  assert.equal(expiresSpread([at(1, true, NOW - 5), at(1, false, NOW + 2000)], NOW), 0);
  assert.equal(expiresSpread([at(1, true, null)], NOW), null);
  assert.equal(expiresSpread([], NOW), null);
  assert.equal(EXPIRES_SPREAD_MS, 60_000);
});

test('page-count probe (F8): only when every page came from the broker cache and the last page is full', () => {
  const c = (fromCache: boolean): PageRead => ({ lastModified: 1, pages: 3, etag: '"e"', fromCache, expiresAt: null });
  const S = ASSET_PAGE_SIZE;
  assert.equal(needsCountProbe([c(true), c(true), c(true)], [500, 500, 500], S), true, 'a 304 keeps the X-Pages of its last 200: page 4 may exist');
  assert.equal(needsCountProbe([c(true), c(true), c(true)], [500, 500, 499], S), false, 'a short last page ends the list');
  assert.equal(needsCountProbe([c(true), c(true), c(false)], [500, 500, 500], S), false, 'a fresh page carries the live X-Pages, equal to page 1\'s');
  assert.equal(needsCountProbe([c(true)], [S], S), true, 'one page: the run\'s page size');
  assert.equal(needsCountProbe([c(true)], [S - 1], S), false);
  assert.equal(needsCountProbe([c(true)], [0], S), false, 'an empty list');
  assert.equal(needsCountProbe([], [], S), false);
  assert.equal(pageSizeOf([500, 3], S), 500);
  assert.equal(pageSizeOf([7], S), S);
  assert.equal(ASSET_PAGE_SIZE, 1000, 'ESI\'s page size, the production run\'s');
});

test('page size (F9 M2): one page is checked against the run\'s page size, not ESI\'s; more pages against page 1\'s rows', () => {
  const c: PageRead = { lastModified: 1, pages: 1, etag: '"e"', fromCache: true, expiresAt: null };
  assert.equal(pageSizeOf([7], 20), 20);
  assert.equal(pageSizeOf([20, 3], 50), 20);
  assert.equal(needsCountProbe([c], [20], 20), true, 'a full single page of the fake\'s size: page 2 may exist');
  assert.equal(needsCountProbe([c], [19], 20), false);
});

test('a 404 after page m (F9 I1, no fresh page named the count): the end of the list after a short page; after a full one only with more proof', () => {
  const end = (rows: number[], o: { storedPages?: number | null; repeated?: boolean } = {}): boolean =>
    endsAtNotFound({ rows, pageSize: 20, storedPages: o.storedPages ?? null, repeated: o.repeated ?? false });
  assert.equal(end([20, 19]), true, 'page 2 is short: its own body ends the list');
  assert.equal(end([20, 0]), true, 'an empty page ends it too');
  assert.equal(end([7]), true, 'one short page');
  assert.equal(end([20, 20]), false, 'a full page then a 404: maybe a passing fault on a page that exists');
  assert.equal(end([20, 20], { storedPages: 3 }), false, 'the stored snapshot holds page 3');
  assert.equal(end([20, 20], { storedPages: 2 }), true, 'the stored snapshot ends at page 2 already: the count stands, as after the probe');
  assert.equal(end([20, 20], { storedPages: 3, repeated: true }), true, 'the run before met the same 404');
  assert.equal(end([20]), false, 'one full page');
  assert.equal(end([]), false, 'a 404 on page 1 is the run\'s failure');
});

test('Expires spread bound (F9 I2): the read time of the run widens it (Expires per answer), up to half the cache time; a crossing still fails', () => {
  const H = 3_600_000;
  const start = NOW;
  // 100 pages read over 81 s, each answer stamped with its own Expires (answer time + 1 h)
  const perAnswer: PageRead[] = Array.from({ length: 100 }, (_, i) => ({ lastModified: 1, pages: 100, etag: '"e"', fromCache: i < 99, expiresAt: start + 1000 + i * 810 + H }));
  const last = start + 1000 + 99 * 810;
  assert.ok(expiresSpread(perAnswer, start)! > EXPIRES_SPREAD_MS, 'the spread is past the fixed 60 s');
  assert.equal(runConsistent(perAnswer, true, start, last), true, 'one generation read over 81 s');
  assert.equal(runConsistent(perAnswer, true, start), false, 'without the read time the fixed bound decides alone');
  // page 1 a 304 of G0, the other pages fresh of G1 one cache time later
  const crossing = perAnswer.map((r, i) => (i === 0 ? r : { ...r, fromCache: false, expiresAt: r.expiresAt! + H }));
  assert.equal(runConsistent(crossing, true, start, last), false, 'a generation crossing still fails');
  // a very long run: the allowance stops at half the cache time, so a crossing never passes
  const long: PageRead[] = [{ ...perAnswer[0]! }, { ...perAnswer[1]!, fromCache: false, expiresAt: perAnswer[0]!.expiresAt! + H }];
  assert.equal(runConsistent(long, true, start, start + 2 * H), false, 'the allowance is capped');
  assert.equal(EXPIRES_READ_ALLOWANCE_MAX_MS, 30 * 60_000);
  assert.equal(runConsistent([{ ...perAnswer[0]! }, { ...perAnswer[1]!, expiresAt: perAnswer[0]!.expiresAt! + EXPIRES_SPREAD_MS + 29 * 60_000 }], true, start, start + 2 * H), true,
    'up to the cap');
});

test('a run read past page 1\'s X-Pages (F8): cached pages count with the pages read, a fresh page must carry that count', () => {
  const p = (pages: number, fromCache: boolean): PageRead => ({ lastModified: 1, pages, etag: '"e"', fromCache, expiresAt: null });
  assert.deepEqual(withCount([p(2, true), p(2, true), p(3, false)], 3).map(x => x.pages), [3, 3, 3]);
  assert.equal(runConsistent(withCount([p(2, true), p(2, true), p(3, false)], 3), true), true);
  assert.equal(runConsistent(withCount([p(2, true), p(2, true), p(4, false)], 3), true), false, 'a fresh page says the list holds 4 pages');
  assert.equal(runConsistent(withCount([p(2, true), p(2, true), p(2, true)], 3), true), true, 'the probed page from the cache');
});

test('cache horizon: the latest expiresAt of the answers (an answer without one counts with its arrival); past it every cached page is a revalidation', () => {
  let h: number | null = null;
  h = cacheHorizon(h, { expiresAt: NOW + 3_600_000, at: NOW });
  h = cacheHorizon(h, { expiresAt: NOW + 3_500_000, at: NOW + 100 });
  assert.equal(h, NOW + 3_600_000);
  assert.equal(cacheHorizon(null, { expiresAt: null, at: NOW }), NOW, 'no Expires: the broker keeps nothing');
  assert.equal(pastCacheWindow(NOW + 3_600_000, NOW + 3_600_000), true);
  assert.equal(pastCacheWindow(NOW + 3_599_999, NOW + 3_600_000), false);
  assert.equal(pastCacheWindow(NOW, null), false, 'no earlier read on record: not proven');
});

test('snapshot Last-Modified: the newest of its pages', () => {
  assert.equal(snapshotLastModified([read(4000, true), read(5000), read(3000, true)]), 5000);
  assert.equal(snapshotLastModified([read(null)]), null);
});

test('count check: a duplicate id loses a row at INSERT OR IGNORE and the counts differ', () => {
  assert.equal(countMatches(2500, 2500), true);
  assert.equal(countMatches(2499, 2500), false);
  assert.equal(countMatches(0, 0), true);
});

test('a page 5xx or a timeout fails the run at once', () => {
  assert.deepEqual(pageErrorAction({ kind: 'http', status: 503 }, 0), { action: 'fail' });
  assert.deepEqual(pageErrorAction({ kind: 'reject', code: 'timeout' }, 0), { action: 'fail' });
  assert.deepEqual(pageErrorAction({ kind: 'reject', code: 'rate_limited', message: 'plugin paused after too many ESI errors' }, 0), { action: 'fail' }, 'a plugin pause is not a share wait');
});

test('"plugin rate share exhausted": wait briefly and ask THE SAME page again, with the real refusal of the broker fake', async () => {
  const clock = new FakeClock(NOW);
  const esi = new FakeEsi(clock, { latencyMs: 0, cacheAgeMs: null });
  esi.account(7, { scopes: [SCOPE_ASSETS], assets: generate(50, 3) });
  const read = (page: number) => esi.get({ characterId: 7, path: '/characters/7/assets', query: { page } });
  for (let i = 0; i < 20; i++) await read(1); // the burst of 20
  let refusal: Outcome | null = null;
  try { await read(1); } catch (e) { refusal = { kind: 'reject', code: (e as { code: 'rate_limited' }).code, message: (e as Error).message }; }
  assert.ok(refusal, 'the 21st call is refused');
  assert.equal((refusal as Extract<Outcome, { kind: 'reject' }>).message, RATE_SHARE_MESSAGE);
  const act = pageErrorAction(refusal, 0);
  assert.equal(act.action, 'retry-same-page');
  if (act.action !== 'retry-same-page') return;
  assert.ok(act.waitMs >= 1000 && act.waitMs <= 5000, `waitMs ${act.waitMs}`);
  await clock.advance(act.waitMs);
  const again = await read(1);
  assert.equal(again.status, 200, 'the same page succeeds after the wait');
});

test('share waits are bounded: after SHARE_RETRY_MAX refusals of one page the run fails', () => {
  const share: Outcome = { kind: 'reject', code: 'rate_limited', message: RATE_SHARE_MESSAGE };
  assert.equal(pageErrorAction(share, SHARE_RETRY_MAX - 1).action, 'retry-same-page');
  assert.deepEqual(pageErrorAction(share, SHARE_RETRY_MAX), { action: 'fail' });
});

test('failure plan, page 1 error: the state of classify, no note, no incomplete', () => {
  const env = { now: NOW, rand: half, fails: 0, expiresAt: null, timerS: 3600 };
  const reauth = planFailure({ reason: 'page', k: 1, n: 64, outcome: { kind: 'reject', code: 'unavailable', message: 're-authorization needed' } }, env);
  assert.equal(reauth.state, 'reauth');
  assert.equal(reauth.errorNote, null);
  assert.equal(reauth.errorCode, 'unavailable');
  assert.equal(reauth.fails, 1);
  assert.equal(reauth.nextDueAt, NOW + 15 * MIN);
  const e503 = planFailure({ reason: 'page', k: 1, n: 1, outcome: { kind: 'http', status: 503 } }, env);
  assert.equal(e503.state, 'error');
  assert.equal(e503.errorCode, '503');
});

test('failure plan, page 31 of 64 answers 503: incomplete, note, ladder 60 s then 5 min', () => {
  const out: Outcome = { kind: 'http', status: 503 };
  const p0 = planFailure({ reason: 'page', k: 31, n: 64, outcome: out }, { now: NOW, rand: half, fails: 0, expiresAt: null, timerS: 3600 });
  assert.equal(p0.state, 'incomplete');
  assert.equal(p0.errorNote, 'page 31 of 64');
  assert.equal(p0.errorCode, '503');
  assert.equal(p0.fails, 1);
  assert.equal(p0.nextDueAt, NOW + MIN);
  const p1 = planFailure({ reason: 'page', k: 31, n: 64, outcome: out }, { now: NOW, rand: half, fails: 1, expiresAt: null, timerS: 3600 });
  assert.equal(p1.nextDueAt, NOW + 5 * MIN);
  assert.equal(p1.fails, 2);
  const to = planFailure({ reason: 'page', k: 2, n: 3, outcome: { kind: 'reject', code: 'timeout' } }, { now: NOW, rand: half, fails: 0, expiresAt: null, timerS: 3600 });
  assert.deepEqual([to.state, to.errorNote, to.errorCode, to.nextDueAt], ['incomplete', 'page 2 of 3', 'timeout', NOW + 30_000]);
});

test('failure plan (F7b), a lost scope or token at any page keeps the classified state, no page note, 15 min', () => {
  const env = { now: NOW, rand: half, fails: 2, expiresAt: null, timerS: 3600 };
  const scope = planFailure({ reason: 'page', k: 3, n: 64, outcome: { kind: 'reject', code: 'not_permitted', message: 'character 1 has not granted esi-assets.read_assets.v1; re-authorise it' } }, env);
  assert.deepEqual([scope.state, scope.errorNote, scope.errorCode, scope.fails, scope.nextDueAt], ['scope_missing', null, 'not_permitted', 3, NOW + 15 * MIN]);
  const token = planFailure({ reason: 'page', k: 64, n: 64, outcome: { kind: 'reject', code: 'unavailable', message: 're-authorization needed' } }, env);
  assert.deepEqual([token.state, token.errorNote, token.errorCode, token.nextDueAt, token.decision?.scope], ['reauth', null, 'unavailable', NOW + 15 * MIN, 'character']);
  const other = planFailure({ reason: 'page', k: 3, n: 64, outcome: { kind: 'reject', code: 'unavailable', message: 'host restarting' } }, env);
  assert.deepEqual([other.state, other.errorNote], ['incomplete', 'page 3 of 64'], 'any other unavailable stays a note on the page');
});

test('failure plan, changed: as after a success, max(fetchedAt + timer, the latest page expiresAt) + jitter, every time', () => {
  const env = (fails: number, expiresAt: number | null, fetchedAt?: number) => ({ now: NOW, rand: half, fails, expiresAt, timerS: 3600, ...(fetchedAt !== undefined ? { fetchedAt } : {}) });
  const c0 = planFailure({ reason: 'changed' }, env(0, NOW + 3_700_000, NOW - 5000));
  assert.deepEqual([c0.state, c0.errorNote, c0.errorCode, c0.fails, c0.nextDueAt], ['incomplete', 'changed', 'changed', 1, NOW + 3_700_000 + 30_000]);
  assert.equal(planFailure({ reason: 'changed' }, env(0, NOW + 120_000, NOW - 5000)).nextDueAt, NOW - 5000 + 3600_000 + 30_000, 'the timer when the cache expires sooner');
  assert.equal(planFailure({ reason: 'changed' }, env(0, null)).nextDueAt, NOW + 3600_000 + 30_000, 'fetchedAt defaults to now');
  assert.equal(planFailure({ reason: 'changed' }, env(3, NOW + 3_700_000, NOW)).nextDueAt, NOW + 3_700_000 + 30_000, 'not a ladder');
});

test('failure plan, conflict: one retry at expiresAt + jitter (or now + 60 s), then the timer rule', () => {
  const env = (fails: number, expiresAt: number | null) => ({ now: NOW, rand: half, fails, expiresAt, timerS: 3600 });
  const k0 = planFailure({ reason: 'conflict' }, env(0, null));
  assert.deepEqual([k0.state, k0.errorNote, k0.errorCode, k0.nextDueAt], ['incomplete', 'changed', 'conflict', NOW + MIN + 30_000]);
  assert.equal(planFailure({ reason: 'conflict' }, env(2, null)).nextDueAt, NOW + 3600_000 + 30_000);
});
