// Value-point retention and its banner, on the real store engine and the page.
//  - the SQL of the thinning equals planThinning (logic/retention.ts) on the same points, in one write, with the banner count as its changed hourly rows;
//  - hourlyDays lowered from 90 to 30 with a year of hourly points: the banner texts, `Not now` keeps every point, `Thin now` leaves daily points only
//    beyond 30 days and shows the after-text; the failure line; raising and lowering with nothing to thin apply silently; the daily run moves the boundary
//    with no question and waits while an asset run is in flight.
// Invariant checked throughout: nothing is deleted without `Thin now` except the daily boundary move (points older than the APPLIED window).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, type App } from '../src/pages/main.js';
import { openStore } from '../src/store/store.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { textsOf } from './helpers/boards.js';
import { T0, HOUR, pressStart } from './helpers/rig.js';
import { planThinning, type ValuePointRef } from '../src/logic/retention.js';
import { createRetention, settingDays, thinWrite, thinnedOf, THIN_EVERY_MS } from '../src/sync/retention-run.js';
import { S48 } from '../src/strings.js';

const DAY = 86_400_000;
const A = 1, B = 2, X = 77; // X: a holder that is not a character (a holder id under two owners)

type Row = [owner: number, holder: number, takenAt: number, tier: 'hour' | 'day'];
function seed(h: FakeHost, rows: readonly Row[]): void {
  const st = h.db.raw.prepare(`INSERT INTO value_point (owner_char_id, holder_kind, holder_id, taken_at, tier, items_isk, wallet_isk, sell_orders_isk, escrow_isk,
    contracts_isk, items, priced, price_as_of) VALUES (?, 'char', ?, ?, ?, 1, 0, 0, 0, 0, 1, 1, NULL)`);
  h.db.raw.exec('BEGIN');
  for (const [o, hd, t, tier] of rows) st.run(o, hd, t, tier);
  h.db.raw.exec('COMMIT');
}
const points = (h: FakeHost): Row[] =>
  (h.db.raw.prepare('SELECT owner_char_id, holder_id, taken_at, tier FROM value_point ORDER BY owner_char_id, holder_id, taken_at').all() as any[])
    .map((r) => [Number(r.owner_char_id), Number(r.holder_id), Number(r.taken_at), r.tier]);
/**
 * Equal row lists, compared without a full diff: a failing deepEqual on a year of points (17,520 rows) builds a diff that ran past the 2 GB test cap.
 * A failure reports the two counts and the first row that differs.
 */
function sameRows(actual: readonly unknown[], expected: readonly unknown[], msg = 'rows'): void {
  const i = actual.findIndex((r, k) => JSON.stringify(r) !== JSON.stringify(expected[k]));
  const at = i === -1 && actual.length !== expected.length ? Math.min(actual.length, expected.length) : i;
  assert.deepEqual({ count: actual.length, at, row: actual[at] ?? null }, { count: expected.length, at: -1, row: expected[at] ?? null }, msg);
}
const refs = (rows: readonly Row[]): ValuePointRef[] => rows.map(([o, hd, t, tier]) => ({ ownerId: o, holderKind: 'char', holderId: hd, takenAt: t, tier }));
const meta = (h: FakeHost): Record<string, string> =>
  Object.fromEntries((h.db.raw.prepare('SELECT key, value FROM meta').all() as any[]).map((r) => [r.key, r.value]));
const deletes = (h: FakeHost): string[] => h.db.writes.filter((w) => w.sql.some((s) => /DELETE FROM value_point/.test(s))).map((w) => w.name);

/** A year of hourly points for A and B, the newest one hour before T0. */
const YEAR: Row[] = [A, B].flatMap((c) => Array.from({ length: 365 * 24 }, (_, i) => [c, c, T0 - (i + 1) * HOUR, 'hour'] as Row));

async function page(o: { setting: number; applied: number | string | null; rows?: readonly Row[]; host?: FakeHost }) {
  const h = o.host ?? fakeHost({ start: T0, characters: [{ id: A, name: 'Dask Morrow' }, { id: B, name: 'Corva Lune' }], settings: { hourlyDays: o.setting, syncPaused: true } });
  if (!o.host) {
    await openStore(h.db);
    await pressStart(h);
    if (o.applied !== null) h.db.raw.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('hourly_days_applied', ?)").run(String(o.applied));
    seed(h, o.rows ?? []);
  }
  const dom = makeDom();
  const app = await boot(h, dom.doc, dom.root);
  await h.clock.advance(1);
  return { h, dom, app };
}
// Asserts on the banner compare `bannerOf(...) !== undefined` as a boolean: a failing compare of a fake node prints its parent cycles without bound.
const bannerOf = (root: FakeNode): FakeNode | undefined => byClass(root, 'as-banner').find((b) => b.getAttribute('role') === 'region');
const btn = (b: FakeNode, text: string): FakeNode => byClass(b, 'as-btn').find((x) => x.textContent === text)!;
const statusTexts = (root: FakeNode): string[] => textsOf(byClass(root, 'as-status')[0]!);
const stop = (app: App): void => app.stop();

// ---- the SQL against the oracle --------------------------------------------------------------------------------------------------
test('U20 SQL: one write thins exactly as planThinning; the changed hourly rows are the plan\'s count; a second run changes nothing', async () => {
  const h = fakeHost({ start: T0 });
  const store = await openStore(h.db);
  const d0 = Math.floor((T0 - 100 * DAY) / DAY) * DAY; // a UTC midnight 100 days back
  const rows: Row[] = [
    [A, A, d0 + 1 * HOUR, 'hour'], [A, A, d0 + 5 * HOUR, 'hour'], [A, A, d0 + DAY - 1, 'hour'], // one UTC day: the last ms stays
    [A, A, d0 + DAY, 'hour'], [A, A, d0 + DAY + 2 * HOUR, 'hour'],                            // next UTC day starts at 00:00:00.000
    [A, A, d0 + 2 * DAY + 3 * HOUR, 'day'], [A, A, d0 + 2 * DAY + 9 * HOUR, 'hour'],           // a day point replaced by a later old hourly point
    [A, A, d0 + 3 * DAY + 3 * HOUR, 'hour'], [A, A, d0 + 3 * DAY + 9 * HOUR, 'day'],           // an old hourly point replaced by a later day point
    [A, A, d0 - 40 * DAY, 'day'],                                                              // a day point with no old hourly point: kept
    [B, B, d0 + 1 * HOUR, 'hour'], [B, B, d0 + 23 * HOUR, 'hour'],                             // B's own group of the same day
    [B, B, T0 - 90 * DAY, 'hour'],                                                             // exactly at the 90-day edge: inside
    [B, B, T0 - 90 * DAY - 1, 'hour'], [B, B, T0 - 90 * DAY - 2, 'hour'],                      // just outside; same day as the edge point
    [A, A, T0 - HOUR, 'hour'], [B, B, T0 - 10 * DAY, 'hour'],                                  // inside the window
    // One owner with two holders (A/A and A/X) and one holder under two owners (A/X and B/X), all on the same UTC day d0. Each pair is its
    // own group: without the owner or the holder predicate two groups merge and keep one point where the rule keeps two.
    [A, X, d0 + 3 * HOUR, 'hour'], [A, X, d0 + 7 * HOUR, 'hour'],
    [B, X, d0 + 4 * HOUR, 'hour'], [B, X, d0 + 6 * HOUR, 'hour'],
  ];
  seed(h, rows);
  const before = points(h);
  const plan = planThinning(refs(before), T0, 90);
  const k = (o: number, hd: number, t: number): string => `${o}:${hd}:${t}`;
  const gone = new Set(plan.remove.map((p) => k(p.ownerId, p.holderId, p.takenAt))), up = new Set(plan.promote.map((p) => k(p.ownerId, p.holderId, p.takenAt)));
  const want = before.filter(([o, hd, t]) => !gone.has(k(o, hd, t))).map(([o, hd, t, tier]) => [o, hd, t, up.has(k(o, hd, t)) ? 'day' : tier]);
  // The three groups of d0 keep one point each: A/A at the last ms of the day, A/X at 07:00, B/X at 06:00.
  const d0Kept = want.filter(([, , t]) => (t as number) >= d0 && (t as number) < d0 + DAY).map(([o, hd, t]) => k(o as number, hd as number, t as number));
  assert.deepEqual(d0Kept, [k(A, A, d0 + DAY - 1), k(A, X, d0 + 7 * HOUR), k(B, B, d0 + 23 * HOUR), k(B, X, d0 + 6 * HOUR)]);
  const w = thinWrite(T0, 90);
  const writesBefore = h.db.writes.length;
  const changes = await store.write(w.name, w.statements);
  assert.equal(h.db.writes.length - writesBefore, 1, 'one write');
  sameRows(points(h), want);
  assert.equal(thinnedOf(changes), plan.thinned);
  assert.ok(plan.thinned >= 10 && plan.remove.length >= 6, `the case thins something: ${plan.thinned}`);
  const again = await store.write(w.name, w.statements);
  assert.deepEqual(again, [0, 0, 0]);
  sameRows(points(h), want);
});

test('U20 SQL: the holder kind is part of the group: a char holder and a corp holder with the same id and owner keep a point each (review I)', async () => {
  const h = fakeHost({ start: T0 });
  const store = await openStore(h.db);
  const d0 = Math.floor((T0 - 100 * DAY) / DAY) * DAY;
  const st = h.db.raw.prepare(`INSERT INTO value_point (owner_char_id, holder_kind, holder_id, taken_at, tier, items_isk, wallet_isk, sell_orders_isk, escrow_isk,
    contracts_isk, items, priced, price_as_of) VALUES (?, ?, ?, ?, 'hour', 1, 0, 0, 0, 0, 1, 1, NULL)`);
  for (const [kind, t] of [['char', d0 + 2 * HOUR], ['char', d0 + 5 * HOUR], ['corp', d0 + 3 * HOUR], ['corp', d0 + 4 * HOUR]] as const) st.run(A, kind, X, t);
  const w = thinWrite(T0, 90);
  await store.write(w.name, w.statements);
  const left = (h.db.raw.prepare('SELECT holder_kind, taken_at, tier FROM value_point ORDER BY holder_kind, taken_at').all() as any[]).map((r) => [r.holder_kind, Number(r.taken_at), r.tier]);
  assert.deepEqual(left, [['char', d0 + 5 * HOUR, 'day'], ['corp', d0 + 4 * HOUR, 'day']]);
});

test('U20 SQL: the day is the UTC day in any time zone (TZ is not read)', async () => {
  const tz = process.env.TZ;
  process.env.TZ = 'Europe/Warsaw';
  try {
    const h = fakeHost({ start: T0 });
    const store = await openStore(h.db);
    const d0 = Math.floor((T0 - 100 * DAY) / DAY) * DAY;
    // 22:30 and 23:30 UTC of one day, 00:30 UTC of the next: in Warsaw all three are the same calendar day.
    seed(h, [[A, A, d0 + 22.5 * HOUR, 'hour'], [A, A, d0 + 23.5 * HOUR, 'hour'], [A, A, d0 + 24.5 * HOUR, 'hour']]);
    const w = thinWrite(T0, 90);
    await store.write(w.name, w.statements);
    assert.deepEqual(points(h), [[A, A, d0 + 23.5 * HOUR, 'day'], [A, A, d0 + 24.5 * HOUR, 'day']]);
  } finally {
    if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;
  }
});

// ---- lowering hourlyDays ------------------------------------------------------------------------------------------------------------------------
test('I15 90 -> 30 with a year of hourly points: the start moves only the 90-day boundary, S48 asks with the count; Not now keeps every point', async () => {
  const { h, dom, app } = await page({ setting: 30, applied: 90, rows: YEAR });
  const after = points(h);
  // The boundary move: beyond 90 days one point a day per holder; nothing inside 90 days changed.
  const inside90 = YEAR.filter(([, , t]) => t >= T0 - 90 * DAY);
  sameRows(after.filter(([, , t]) => t >= T0 - 90 * DAY), [...inside90].sort((x, y) => x[0] - y[0] || x[2] - y[2]), 'nothing inside 90 days changed');
  assert.ok(after.filter(([, , t]) => t < T0 - 90 * DAY).every(([, , , tier]) => tier === 'day'));
  // The count: hourly points older than 30 days (and not older than 90): 60 days x 24 x 2 holders.
  const n = 60 * 24 * 2;
  const b = bannerOf(dom.root)!;
  assert.ok(b, 'S48 shows');
  assert.deepEqual(textsOf(b as any), [S48.lowered(90, 30, '2,880'), S48.until(90), S48.thinNow, S48.notNow]);
  assert.equal(n, 2880);
  assert.equal(b.getAttribute('aria-label'), 'Value point retention');
  // No focus taken; the banner follows the status line, before the body.
  assert.equal(dom.doc.focusLog.some((f) => b.contains(f)), false);
  const shellRoot = b.parentNode!;
  const order = shellRoot.childNodes.map((c) => c.getAttribute('class'));
  assert.equal(order.indexOf('as-banner'), order.indexOf('as-status') + 1);
  assert.equal(meta(h).hourly_days_applied, '90', 'nothing applied yet');

  btn(b, S48.notNow).focus();
  btn(b, S48.notNow).click();
  await h.clock.advance(1);
  assert.equal(bannerOf(dom.root) !== undefined, false);
  assert.equal(dom.doc.activeElement?.getAttribute('role'), 'tab', 'focus moves to the next stop, the selected tab, when the banner goes');
  assert.equal(dom.doc.activeElement?.getAttribute('aria-selected'), 'true');
  sameRows(points(h), after, 'Not now keeps every point');
  assert.match(meta(h).thin_asked_at!, new RegExp(`^${T0 + 1}@30$`));
  assert.equal(meta(h).hourly_days_applied, '90');

  // The daily run a day later: the 90-day boundary moves by one day, no question (asked less than 7 days ago); hourly points 30-89 days old stay.
  await h.clock.advance(THIN_EVERY_MS);
  assert.equal(bannerOf(dom.root) !== undefined, false);
  // The timer was armed at T0: it fired at T0 + 24 h with the applied 90 days. Every hourly point inside that boundary is still there.
  const edge = T0 + DAY - 90 * DAY;
  const hourly = (rows: Row[]) => rows.filter(([, , t, tier]) => tier === 'hour' && t >= edge);
  sameRows(hourly(points(h)), hourly(after), 'only the boundary moved');
  assert.ok(points(h).every(([, , t, tier]) => tier === 'day' || t >= edge));
  // 7 days after Not now: asks again, on the dot.
  for (let i = 0; i < 5; i++) await h.clock.advance(THIN_EVERY_MS);
  await h.clock.advance(THIN_EVERY_MS - 2);
  assert.equal(bannerOf(dom.root) !== undefined, false, '1 ms before 7 days');
  await h.clock.advance(2);
  assert.ok(bannerOf(dom.root), 'asks again after 7 days');
  stop(app);
});

test('I15 Thin now: one write; daily points only beyond 30 days, one per holder and UTC day; the after-text; the applied window is 30', async () => {
  const { h, dom, app } = await page({ setting: 30, applied: 90, rows: YEAR });
  const before = points(h);
  // The question was counted at T0 (the start); Thin now thins as of that instant, so it thins the count the banner showed.
  const plan = planThinning(refs(before), T0, 30);
  const writes = h.db.writes.length;
  btn(bannerOf(dom.root)!, S48.thinNow).click();
  await h.clock.advance(1);
  const thinWrites = h.db.writes.slice(writes).filter((w) => w.sql.some((s) => /value_point/.test(s)));
  assert.deepEqual(thinWrites.map((w) => w.name), ['value.thinNow'], 'one write');
  assert.ok(h.db.writes.slice(writes).find((w) => w.name === 'value.thinNow')!.sql.some((s) => /hourly_days_applied/.test(s)), 'the window is set in the same write');
  const after = points(h);
  const cut = T0 - 30 * DAY;
  assert.ok(after.filter(([, , t]) => t < cut).every(([, , , tier]) => tier === 'day'));
  const days = after.filter(([, , t]) => t < cut).map(([o, , t]) => `${o}:${Math.floor(t / DAY)}`);
  assert.equal(new Set(days).size, days.length, 'one point per holder and UTC day');
  sameRows(after.filter(([, , t]) => t >= cut), before.filter(([, , t]) => t >= cut), 'inside 30 days untouched');
  assert.equal(plan.thinned, 2880);
  assert.ok(statusTexts(dom.root).includes(S48.thinned('2,880', 30)), statusTexts(dom.root).join('|'));
  assert.equal(bannerOf(dom.root) !== undefined, false);
  assert.equal(meta(h).hourly_days_applied, '30');
  assert.equal(meta(h).thin_asked_at, undefined);
  stop(app);
});

test('S48 failure: the write fails, nothing is deleted, the failure line shows; no banner until the next start, which asks again', async () => {
  const { h, dom, app } = await page({ setting: 30, applied: 90, rows: YEAR });
  const before = points(h);
  h.db.failNext({ match: 'value.thinNow', code: 'internal' });
  btn(bannerOf(dom.root)!, S48.thinNow).click();
  await h.clock.advance(1);
  sameRows(points(h), before);
  const line = byClass(dom.root, 'as-sline').find((p) => p.textContent === S48.failed);
  assert.ok(line, statusTexts(dom.root).join('|'));
  assert.equal(line!.getAttribute('data-tone'), 'bad');
  assert.equal(bannerOf(dom.root) !== undefined, false);
  await h.clock.advance(THIN_EVERY_MS);
  assert.equal(bannerOf(dom.root) !== undefined, false, 'not asked again in this session');
  assert.equal(meta(h).hourly_days_applied, '90');
  stop(app);
  const again = await page({ setting: 30, applied: 90, host: h });
  assert.ok(bannerOf(again.dom.root), 'the next start asks again');
  stop(again.app);
});

test('U18 raising applies at once; lowering with nothing to thin applies silently; neither deletes', async () => {
  const recent: Row[] = Array.from({ length: 24 * 20 }, (_, i) => [A, A, T0 - (i + 1) * HOUR, 'hour']);
  const up = await page({ setting: 120, applied: 90, rows: recent });
  assert.equal(bannerOf(up.dom.root) !== undefined, false);
  assert.equal(meta(up.h).hourly_days_applied, '120');
  assert.deepEqual(deletes(up.h).filter((n) => n !== 'value.thin'), []);
  assert.equal(points(up.h).length, recent.length);
  stop(up.app);
  const down = await page({ setting: 30, applied: 90, rows: recent });
  assert.equal(bannerOf(down.dom.root) !== undefined, false);
  assert.equal(meta(down.h).hourly_days_applied, '30');
  assert.equal(points(down.h).length, recent.length);
  stop(down.app);
});

test('U18 a change of the setting while open: lowering asks; Not now; the next change asks again; raising back removes the banner', async () => {
  const { h, dom, app } = await page({ setting: 90, applied: 90, rows: YEAR });
  assert.equal(bannerOf(dom.root) !== undefined, false);
  h.settings.set('hourlyDays', 30);
  await h.clock.advance(1);
  assert.ok(bannerOf(dom.root));
  btn(bannerOf(dom.root)!, S48.notNow).click();
  await h.clock.advance(1);
  assert.equal(bannerOf(dom.root) !== undefined, false);
  h.settings.set('hourlyDays', 45);
  await h.clock.advance(1);
  const b = bannerOf(dom.root)!;
  assert.ok(b, 'the next change asks again');
  assert.match(textsOf(b as any)[0]!, /^You lowered "Keep hourly value points for" from 90 to 45 days\. 2,16\d hourly points older than 45 days/);
  h.settings.set('hourlyDays', 90);
  await h.clock.advance(1);
  assert.equal(bannerOf(dom.root) !== undefined, false);
  stop(app);
});

test('P2-D16 the daily run: moves the applied boundary with no question, and waits while an asset run is in flight', async () => {
  const old: Row[] = [[A, A, T0 - 95 * DAY, 'hour'], [A, A, T0 - 95 * DAY + HOUR, 'hour'], [A, A, T0 - 89 * DAY - 2 * HOUR, 'hour'], [A, A, T0 - 89 * DAY - HOUR, 'hour']];
  const { h, dom, app } = await page({ setting: 90, applied: 90, rows: old });
  assert.equal(bannerOf(dom.root) !== undefined, false);
  assert.deepEqual(points(h).map(([, , , tier]) => tier), ['day', 'hour', 'hour'], 'the start thinned beyond 90 days');
  // An asset run starts; the 24-hour timer fires while it runs: nothing is thinned until it ends.
  const job = { ownerCharId: A, kind: 'assets' as const, subjectId: A };
  app.engine!.events.emit({ type: 'run-start', job });
  const n = h.db.writes.length;
  await h.clock.advance(THIN_EVERY_MS);
  assert.deepEqual(h.db.writes.slice(n).filter((w) => w.name === 'value.thin'), []);
  assert.deepEqual(points(h).map(([, , , tier]) => tier), ['day', 'hour', 'hour']);
  app.engine!.events.emit({ type: 'run-end', job, result: 'ok', state: 'ok', errorCode: null });
  await h.clock.advance(1);
  assert.deepEqual(points(h).map(([, , t, tier]) => [t, tier]), [[T0 - 95 * DAY + HOUR, 'day'], [T0 - 89 * DAY - HOUR, 'day']]);
  stop(app);
});

// ---- a bad stored window, the stale count, a missing count, a future `Not now`, the setting as a window, the first run ----------
/** Hourly points of one UTC day 100 days back (3) and one 10 days back. */
const oldDay = (): Row[] => {
  const d0 = Math.floor((T0 - 100 * DAY) / DAY) * DAY;
  return [[A, A, d0 + 1 * HOUR, 'hour'], [A, A, d0 + 2 * HOUR, 'hour'], [A, A, d0 + 3 * HOUR, 'hour'], [A, A, T0 - 10 * DAY, 'hour']];
};
const thinWrites = (h: FakeHost): string[] => h.db.writes.map((w) => w.name).filter((n) => n === 'value.thin' || n === 'value.thinNow');

for (const bad of ['0', '', 'abc', '-5', '30.5']) {
  test(`review I: a stored window of ${JSON.stringify(bad)} thins nothing, at the start or a day later; S48 asks as if 365 days were applied`, async () => {
    const rows = oldDay();
    const { h, dom, app } = await page({ setting: 90, applied: bad, rows });
    await h.clock.advance(THIN_EVERY_MS);
    sameRows(points(h), [...rows], 'every point is still there');
    assert.deepEqual(thinWrites(h), [], 'no thinning ran');
    const b = bannerOf(dom.root);
    assert.ok(b, 'S48 asks');
    assert.equal(textsOf(b as any)[0], S48.lowered(365, 90, '3'));
    assert.equal(meta(h).hourly_days_applied, bad, 'nothing applied without an answer');
    stop(app);
  });
}

test('review I: the setting reads as a window of 7-365 whole days; any other value reads as the default 90', () => {
  for (const v of [7, 30, 365, '45']) assert.equal(settingDays(v), Number(v));
  for (const v of ['', false, 0, 3, 6, 366, 400, 30.5, 'abc', null, undefined, true]) assert.equal(settingDays(v), 90, JSON.stringify(v) ?? String(v));
});

test('review I: the thinning after the last asset run decides again, so Thin now thins the count S48 shows (U18)', async () => {
  const rows: Row[] = Array.from({ length: 100 * 24 }, (_, i) => [A, A, T0 - (i + 1) * HOUR, 'hour']);
  const { h, dom, app } = await page({ setting: 30, applied: 90, rows });
  const job = { ownerCharId: A, kind: 'assets' as const, subjectId: A };
  app.engine!.events.emit({ type: 'run-start', job });
  // The daily cycle waits for the run but asks again with the count of now; the thinning at run-end then turns more old hourly points to day points.
  await h.clock.advance(THIN_EVERY_MS);
  app.engine!.events.emit({ type: 'run-end', job, result: 'ok', state: 'ok', errorCode: null });
  await h.clock.advance(1);
  assert.ok(thinWrites(h).filter((n) => n === 'value.thin').length >= 2, 'the start and the run-end thinned');
  const b = bannerOf(dom.root)!;
  assert.ok(b, 'S48 asks');
  const shown = /(\d[\d,]*) hourly points/.exec(textsOf(b as any)[0]!)![1]!;
  btn(b, S48.thinNow).click();
  await h.clock.advance(1);
  assert.ok(statusTexts(dom.root).includes(S48.thinned(shown, 30)), `${shown}: ${statusTexts(dom.root).join('|')}`);
  stop(app);
});

for (const [what, rows] of [['no row', []], ['a non-numeric value', [['x']]], ['NULL', [[null]]]] as const) {
  test(`review I: a count that returns ${what} is a failure: nothing is applied and nothing is asked`, async () => {
    const h = fakeHost({ start: T0, settings: { hourlyDays: 30 } });
    const real = await openStore(h.db);
    h.db.raw.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('hourly_days_applied', '90')").run();
    seed(h, oldDay());
    const store = { all: (q: Parameters<typeof real.all>[0]) => (q.name === 'retention.count' ? Promise.resolve({ rows: rows as any }) : real.all(q)), write: real.write.bind(real) } as any;
    const asks: unknown[] = [];
    const r = createRetention({ store, settings: h.settings, clock: h.clock, onAsk: (d) => { if (d !== null) asks.push(d); } });
    await r.start();
    assert.equal(meta(h).hourly_days_applied, '90');
    assert.deepEqual(asks, []);
    r.stop();
  });
}

test('review I: a `Not now` stored in the future reads as now: no timer past 24 h (a delay over 2^31-1 ms fires at once in a browser), no banner', async () => {
  const h = fakeHost({ start: T0, characters: [{ id: A, name: 'Dask Morrow' }], settings: { hourlyDays: 30, syncPaused: true } });
  await openStore(h.db);
  await pressStart(h);
  h.db.raw.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('hourly_days_applied', '90')").run();
  h.db.raw.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('thin_asked_at', ?)").run(`${T0 + 400 * DAY}@30`);
  seed(h, [[A, A, T0 - 40 * DAY, 'hour']]);
  const delays: number[] = [];
  const set = h.clock.setTimeout.bind(h.clock);
  h.clock.setTimeout = (f: () => void, ms: number) => { delays.push(ms); return set(f, ms); };
  const { dom, app } = await page({ setting: 30, applied: 90, host: h });
  assert.equal(bannerOf(dom.root) !== undefined, false, 'waits');
  assert.ok(Math.max(...delays) <= THIN_EVERY_MS, `the longest timer: ${Math.max(...delays)} ms`);
  // A day later the recheck decides again and waits again: one more timer of at most a day, no burst.
  const n = delays.length;
  await h.clock.advance(THIN_EVERY_MS);
  assert.equal(bannerOf(dom.root) !== undefined, false, 'still waits');
  assert.ok(delays.slice(n).every((ms) => ms <= THIN_EVERY_MS), delays.slice(n).join(','));
  stop(app);
});

test('review I2: a `Not now` stored in the future is rewritten to now once, so S48 asks again 7 days later, not when the stored time comes', async () => {
  const h = fakeHost({ start: T0, characters: [{ id: A, name: 'Dask Morrow' }], settings: { hourlyDays: 30, syncPaused: true } });
  await openStore(h.db);
  await pressStart(h);
  h.db.raw.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('hourly_days_applied', '90')").run();
  h.db.raw.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('thin_asked_at', ?)").run(`${T0 + 400 * DAY}@30`);
  const rows: Row[] = [[A, A, T0 - 40 * DAY, 'hour']];
  seed(h, rows);
  const { dom, app } = await page({ setting: 30, applied: 90, host: h });
  // The start decided at T0: the stored time is now T0, in one write; the 7 days count from there.
  assert.equal(meta(h).thin_asked_at, `${T0}@30`, 'the future time is rewritten to the time of the decision');
  const rewrites = (): number => h.db.writes.filter((w) => w.name === 'retention.notNow').length;
  assert.equal(rewrites(), 1);
  assert.equal(bannerOf(dom.root) !== undefined, false, 'waits');
  await h.clock.advance(7 * DAY - 2); // T0 + 7 days - 1 ms
  assert.equal(bannerOf(dom.root) !== undefined, false, '1 ms before 7 days');
  assert.equal(meta(h).thin_asked_at, `${T0}@30`, 'the later decisions keep the rewritten time');
  assert.equal(rewrites(), 1, 'rewritten once');
  await h.clock.advance(2); // T0 + 7 days + 1 ms
  const b = bannerOf(dom.root);
  assert.ok(b, 'asks again 7 days after the rewrite');
  assert.equal(textsOf(b as any)[0], S48.lowered(90, 30, '1'));
  sameRows(points(h), [...rows], 'nothing deleted without Thin now');
  stop(app);
});

test('review I2: a failed rewrite of a future `Not now` deletes nothing and does not loop: one try per decision, no banner', async () => {
  const h = fakeHost({ start: T0, settings: { hourlyDays: 30 } });
  const real = await openStore(h.db);
  h.db.raw.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('hourly_days_applied', '90')").run();
  h.db.raw.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('thin_asked_at', ?)").run(`${T0 + 400 * DAY}@30`);
  const rows: Row[] = [[A, A, T0 - 40 * DAY, 'hour']];
  seed(h, rows);
  let tries = 0;
  const store = {
    all: real.all.bind(real),
    write: (name: string, st: any) => (name === 'retention.notNow' ? (tries++, Promise.reject(new Error('disk full'))) : real.write(name, st)),
  } as any;
  const asks: unknown[] = [];
  const r = createRetention({ store, settings: h.settings, clock: h.clock, onAsk: (d) => { if (d !== null) asks.push(d); } });
  await r.start();
  assert.equal(tries, 1, 'one try at the start');
  await h.clock.advance(THIN_EVERY_MS);
  assert.ok(tries <= 3, `tries in a day: ${tries}`);
  assert.deepEqual(asks, [], 'no banner: the stored time still reads as now');
  assert.equal(meta(h).thin_asked_at, `${T0 + 400 * DAY}@30`, 'nothing else wrote the key');
  sameRows(points(h), [...rows], 'nothing deleted');
  assert.deepEqual(thinWrites(h).filter((n) => n === 'value.thinNow'), []);
  r.stop();
});

/** The welcome on a fresh store with the given hourlyDays; Start pressed. */
async function firstRun(hourlyDays: unknown, rows: readonly Row[] = []) {
  const h = fakeHost({ start: T0, characters: [{ id: A, name: 'Dask Morrow' }], settings: { hourlyDays, syncPaused: true } });
  await openStore(h.db);
  seed(h, rows);
  const dom = makeDom();
  const app = await boot(h, dom.doc, dom.root);
  byClass(dom.root, 'as-btn').find((x) => x.textContent === 'Start first sync')!.click();
  await h.clock.advance(1);
  return { h, dom, app };
}

for (const v of [0, '', 3, 30.5]) {
  test(`review I: Start stores the setting as a window: hourlyDays ${JSON.stringify(v)} is stored as 90`, async () => {
    const { h, app } = await firstRun(v);
    assert.equal(meta(h).hourly_days_applied, '90');
    stop(app);
  });
}

test('review I: on the first run the retention follows the engine from its start: an asset run in flight when Open Assets is pressed defers the thinning', async () => {
  const rows = oldDay();
  const { h, dom, app } = await firstRun(90, rows);
  assert.equal(app.screen(), 'first-sync');
  const job = { ownerCharId: A, kind: 'assets' as const, subjectId: A };
  app.engine!.events.emit({ type: 'run-start', job });
  // Open Assets while the run is in flight (the button is fired directly: the fake ESI has no data to finish a character).
  byClass(dom.root, 'as-btn').find((x) => x.textContent === 'Open Assets')!.fire('click');
  await h.clock.advance(1);
  assert.equal(app.screen(), 'shell');
  assert.deepEqual(thinWrites(h), [], 'no thinning while the run is in flight');
  sameRows(points(h), [...rows]);
  app.engine!.events.emit({ type: 'run-end', job, result: 'ok', state: 'ok', errorCode: null });
  await h.clock.advance(1);
  assert.deepEqual(thinWrites(h), ['value.thin'], 'the thinning runs when the run ends');
  stop(app);
});

test('polish 10 (round 4): while the host offers no hourlyDays key, the applied window stays: no question, no apply, whatever the stored value', async () => {
  const h = fakeHost({ start: T0, settings: {} });
  const real = await openStore(h.db);
  h.db.raw.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('hourly_days_applied', '365')").run();
  seed(h, [[A, A, T0 - 200 * DAY, 'hour'], [A, A, T0 - 100 * DAY, 'hour']]);
  const asks: unknown[] = [];
  const r = createRetention({ store: real, settings: h.settings, clock: h.clock, onAsk: (d) => asks.push(d) });
  await r.cycle();
  assert.deepEqual(asks, [null]);
  assert.equal(meta(h).hourly_days_applied, '365');
  assert.equal(points(h).length, 2);
  r.stop();
});
