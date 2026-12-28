// The broker pauses the whole plugin at its 20th 403 in 60 s on /universe/structures and /markets/structures together (cynod
// internal/broker budget.go StructureDenyBudget). Every Industry reader that can meet them shares one window of failed answers
// (src/facilities/budget.ts): the used-structures reader, the editor's single reads, the market picker's name read and the structure-market reader.
// These tests drive all of them at once against routes that answer only 403 and count what the broker would see.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import { FakeClock } from './fakes/esi.js';
import { FAILED_MAX, FAILED_WINDOW_MS, closeSlot, freeSlot, takeSlot } from '../src/facilities/budget.js';
import type { Slot } from '../src/facilities/budget.js';
import { resetReadersForTests } from '../src/facilities/corp.js';
import { usedStructures } from '../src/facilities/used.js';
import type { StructureEsi } from '../src/facilities/prefill.js';
import type { JobRow } from '../src/assets/types.js';
import { STRUCTURE_FAILED_SHARE, StructureMarkets } from '../src/prices/structure.js';
import type { StructureDeps, StructureLane } from '../src/prices/structure.js';

beforeEach(resetReadersForTests);

const BUDGET_GO = join(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..'), 'cynod', 'internal', 'broker', 'budget.go');

const BROKER_DENY_BUDGET = 20; // cynod budget.go StructureDenyBudget
const BROKER_WINDOW_MS = 60_000; // cynod budget.go ErrorWindow
const T0 = 1_800_000_000_000;

test('pin: the broker budgets these tests count against are budget.go\'s, and the shared window stays under both', () => {
  const src = readFileSync(BUDGET_GO, 'utf8');
  const deny = /^\s*StructureDenyBudget\s*=\s*(\d+)\s*$/m.exec(src);
  const errors = /^\s*ErrorBudget\s*=\s*(\d+)\b/m.exec(src);
  const window = /^\s*ErrorWindow\s*=\s*(\d+)\s*\*\s*time\.Second\b/m.exec(src);
  assert.ok(deny && errors && window, 'StructureDenyBudget, ErrorBudget and ErrorWindow in budget.go');
  assert.equal(BROKER_DENY_BUDGET, Number(deny[1]));
  assert.equal(BROKER_WINDOW_MS, Number(window[1]) * 1000);
  assert.ok(FAILED_MAX < BROKER_DENY_BUDGET && FAILED_MAX < Number(errors[1]));
  assert.ok(FAILED_WINDOW_MS >= BROKER_WINDOW_MS);
  assert.ok(STRUCTURE_FAILED_SHARE < FAILED_MAX);
});
/** One failed answer in the shared window: a slot taken and closed at `now`. */
const failSlot = (now: number): void => { const t = takeSlot(now); assert.ok('open' in t, 'a slot is free'); closeSlot(t, now); };
const S = (n: number): number => 1_035_000_000_000 + n;
const CHARS = Array.from({ length: 40 }, (_, i) => 90_000_001 + i);

const forbidden = (): EsiResult => ({ status: 403, body: null, pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false });

/** The most 403s any 60 s broker window saw. */
function worstMinute(times: number[]): number {
  let worst = 0;
  for (const t of times) worst = Math.max(worst, times.filter((x) => x >= t && x < t + BROKER_WINDOW_MS).length);
  return worst;
}

/** The market route's answer: an EsiResult, or an Error the host throws. */
type Reply = (p: EsiGetParams) => EsiResult | Error;

function rig(latencyMs = 100, reply: Reply = forbidden, windowNow?: () => number) {
  const clock = new FakeClock(T0);
  const denied: Array<{ at: number; who: 'market' | 'used' | 'editor' }> = [];
  const asked: EsiGetParams[] = [];
  const lane: StructureLane = {
    get: (_lane, p: EsiGetParams) => new Promise((res, rej) => {
      asked.push(p);
      clock.set(() => {
        const r = reply(p);
        if (r instanceof Error) { rej(r); return; }
        if (r.status === 403) denied.push({ at: clock.now(), who: 'market' });
        res(r);
      }, latencyMs);
    }),
  };
  // The window clock is the test's fake clock (epoch-based like `clock`) unless a test gives its own.
  const deps: StructureDeps = { gateway: lane, clock, granted: async () => true, characters: () => CHARS, windowNow: windowNow ?? clock.now };
  const market = new StructureMarkets(deps);
  const usedEsi: StructureEsi = {
    granted: async () => true,
    get: async () => { denied.push({ at: clock.now(), who: 'used' }); return forbidden(); },
  };
  const jobs = Array.from({ length: 400 }, (_, i) => ({
    jobId: i + 1, activity: 1, blueprintTypeId: 1, productTypeId: 2, runs: 1, licensedRuns: 1, status: 'active', startAt: 1, endAt: 2,
    facilityId: S(i + 1), placeId: S(i + 1), holder: 'char', ownerKey: 'char:1', installedByCountedCharacter: true,
  })) as JobRow[];
  const assets = { jobs: async () => ({ ok: true as const, value: { asOf: 1, rows: jobs } }) };
  let cursor = 0;
  const used = async (): Promise<void> => {
    const r = await usedStructures(assets, usedEsi, [], cursor, { catalog: { structures: [] }, now: clock.now });
    if (r.more !== null) cursor = r.more;
  };
  // The editor's structure read as ui/facilities.ts readStructure does it: a slot first; with none free it sends nothing.
  const editor = (): void => {
    const t = takeSlot(clock.now());
    if (!('open' in t)) return;
    denied.push({ at: clock.now(), who: 'editor' });
    closeSlot(t, clock.now());
  };
  return { clock, denied, asked, market, used, editor };
}

test('all readers together never reach the broker 403 budget in any 60 s, with market reads in flight at once', async () => {
  const { clock, denied, market, used, editor } = rig();
  let structure = 10_000;
  for (let round = 0; round < 40; round++) {
    // A burst of market reads on distinct structures, all out at once, beside a used-structures press and, now and then, an editor read.
    const out = Array.from({ length: 8 }, () => market.request(S(structure++), [34]));
    await clock.advance(0);
    if (round % 3 === 0) editor();
    await used();
    await clock.advance(200);
    await Promise.all(out);
    await clock.advance(round % 5 === 0 ? 20_000 : 4_000);
  }
  const who = (w: string): number => denied.filter((d) => d.who === w).length;
  assert.ok(who('market') > 0 && who('used') > 0, `both readers met 403s: market ${who('market')}, used ${who('used')}`);
  assert.ok(who('editor') > 0, 'the editor met 403s');
  const worst = worstMinute(denied.map((d) => d.at));
  assert.ok(worst < BROKER_DENY_BUDGET, `the worst minute held ${worst} 403s`);
  // Every reader takes a slot, the editor included, so together they keep the shared window.
  assert.ok(worst <= FAILED_MAX, `all readers held ${worst} 403s in one minute, over the shared window's ${FAILED_MAX}`);
});

test('later pages refused in parallel, over many structures at once, keep to the market share in any 60 s', async () => {
  const first: EsiResult = { status: 200, body: [], pages: 12, lastModified: null, etag: null, expiresAt: null, fromCache: false };
  const { clock, denied, market } = rig(100, (p) => (p.query?.page === undefined ? first : forbidden()));
  for (let round = 0; round < 20; round++) {
    const out = Array.from({ length: 4 }, (_, i) => market.request(S(30_000 + round * 4 + i), [34]));
    for (let i = 0; i < 10; i++) await clock.advance(1_000);
    await Promise.all(out);
  }
  assert.ok(denied.length > STRUCTURE_FAILED_SHARE, `${denied.length} refused`);
  assert.ok(worstMinute(denied.map((d) => d.at)) <= STRUCTURE_FAILED_SHARE);
});

test(`the market reader keeps at most ${STRUCTURE_FAILED_SHARE} failed answers of the window: the facilities readers always find the rest`, async () => {
  const { clock, denied, market } = rig(0);
  for (let i = 0; i < 30; i++) {
    const r = market.request(S(20_000 + i), [34]);
    await clock.advance(0);
    await r;
  }
  assert.equal(denied.length, STRUCTURE_FAILED_SHARE, 'sequential market reads stop at the share');
  const c = market.cell(S(20_000 + 29), 34)!; // the latest read (only MAX_HELD_STRUCTURES are held)
  assert.equal(c.state, 'failed');
  assert.equal(c.error!.code, 'deny_limit');
  assert.equal(c.retryAt, new Date(T0 + FAILED_WINDOW_MS).toISOString());
  for (let i = 0; i < FAILED_MAX - STRUCTURE_FAILED_SHARE; i++) assert.ok(!('waitMs' in takeSlot(clock.now())), `facilities slot ${i + 1} is free`);
  assert.ok('waitMs' in takeSlot(clock.now()), 'the window is full');
});

test('a full shared window pauses the market reader: deny_limit with retryAt, nothing asked', async () => {
  const { clock, denied, market } = rig(0);
  for (let i = 0; i < FAILED_MAX; i++) failSlot(clock.now());
  await clock.advance(1_000);
  const r = market.request(S(30_000), [34]);
  await clock.advance(0);
  await r;
  assert.equal(denied.length, 0);
  const c = market.cell(S(30_000), 34)!;
  assert.equal(c.error!.code, 'deny_limit');
  assert.equal(c.retryAt, new Date(T0 + FAILED_WINDOW_MS).toISOString());
});

test('a character the host refuses without asking ESI gives its slot back', async () => {
  const refused = Object.assign(new Error('the token lacks the scope'), { code: 'not_permitted' });
  const { clock, asked, market } = rig(0, () => refused);
  for (let i = 0; i < 3; i++) {
    const r = market.request(S(40_000 + i), [34]);
    await clock.advance(0);
    await r;
  }
  assert.equal(asked.length, 3 * CHARS.length, 'every character was tried');
  assert.equal(market.cell(S(40_002), 34)!.state, 'no_character');
  for (let i = 0; i < FAILED_MAX; i++) assert.ok(!('waitMs' in takeSlot(clock.now())), `slot ${i + 1} is free`);
});

test('a later page with no free slot asks nothing more: the read is failed deny_limit with retryAt', async () => {
  const page = (n: number): EsiResult => ({
    status: 200, body: [{ order_id: n, type_id: 34, location_id: S(50_000), is_buy_order: false, price: 4.5, volume_remain: 10 }],
    pages: 2, lastModified: null, etag: null, expiresAt: null, fromCache: false,
  });
  // Another reader takes the slot page 1 gives back before page 2 asks: two microtasks after the answer, page 1's slot is freed first.
  const { clock, asked, market } = rig(1_000, (p) => {
    const n = Number(p.query?.page ?? 1);
    if (n === 1) queueMicrotask(() => queueMicrotask(() => failSlot(clock.now())));
    return page(n);
  });
  const r = market.request(S(50_000), [34]);
  await clock.advance(0);
  for (let i = 0; i < FAILED_MAX - 1; i++) failSlot(clock.now()); // with page 1 out, the window is full
  await clock.advance(1_000);
  await r;
  assert.equal(asked.length, 1, 'page 2 is never asked');
  const c = market.cell(S(50_000), 34)!;
  assert.equal(c.state, 'failed');
  assert.equal(c.error!.code, 'deny_limit');
  assert.equal(c.retryAt, new Date(T0 + FAILED_WINDOW_MS).toISOString());
});

test('the market share survives a window clock that jumps back: held, but for at most one window from the jump', async () => {
  let w = 5_000_000;
  const { clock, denied, market } = rig(0, forbidden, () => w);
  const ask = async (n: number): Promise<void> => { const r = market.request(S(60_000 + n), [34]); await clock.advance(0); await r; };
  for (let i = 0; i < STRUCTURE_FAILED_SHARE; i++) await ask(i);
  assert.equal(denied.length, STRUCTURE_FAILED_SHARE);
  w -= 3_600_000;
  await ask(10);
  assert.equal(denied.length, STRUCTURE_FAILED_SHARE, 'still held after the jump');
  const c = market.cell(S(60_010), 34)!;
  assert.equal(c.error!.code, 'deny_limit');
  assert.equal(c.retryAt, new Date(T0 + FAILED_WINDOW_MS).toISOString(), 'one full window from the jump, not an hour more');
  w += FAILED_WINDOW_MS - 1;
  await clock.advance(FAILED_WINDOW_MS);
  await ask(11);
  assert.equal(denied.length, STRUCTURE_FAILED_SHARE, 'not before the window ends');
  w += 1;
  await ask(12);
  assert.equal(denied.length, STRUCTURE_FAILED_SHARE + 1, 'free once it ends');
});

const healthy = (p: EsiGetParams): EsiResult => ({
  status: 200,
  body: [{ order_id: 1, type_id: 34, location_id: Number(p.path.split('/')[3]), is_buy_order: false, price: 4.5, volume_remain: 10 }],
  pages: 1, lastModified: null, etag: null, expiresAt: null, fromCache: false,
});

test(`market reads in flight at once hold at most ${STRUCTURE_FAILED_SHARE} slots: the facilities readers still find the rest`, async () => {
  const { clock, asked, market } = rig(1_000, healthy);
  const out = Array.from({ length: 8 }, (_, i) => market.request(S(70_000 + i), [34]));
  await clock.advance(0);
  assert.equal(asked.length, STRUCTURE_FAILED_SHARE, 'only the share is out');
  const held: Slot[] = [];
  for (let i = 0; i < FAILED_MAX - STRUCTURE_FAILED_SHARE; i++) {
    const t = takeSlot(clock.now());
    assert.ok('open' in t, `facilities slot ${i + 1} is free`);
    held.push(t);
  }
  assert.ok('waitMs' in takeSlot(clock.now()), 'the window is full');
  for (const s of held) freeSlot(s);
  await clock.advance(1_000);
  await clock.advance(1_000);
  await Promise.all(out);
  assert.equal(asked.length, 8, 'every market was asked once');
  for (let i = 0; i < 8; i++) {
    const c = market.cell(S(70_000 + i), 34)!;
    assert.equal(c.state, 'ok', `market ${i + 1} is read, not paused`);
    assert.equal(c.error, undefined);
  }
});

test('reads waiting on the share are refused once the share holds only failed answers: deny_limit until the oldest leaves', async () => {
  const { clock, denied, asked, market } = rig(1_000);
  const out = Array.from({ length: 8 }, (_, i) => market.request(S(80_000 + i), [34]));
  await clock.advance(0);
  assert.equal(asked.length, STRUCTURE_FAILED_SHARE);
  await clock.advance(1_000);
  await Promise.all(out);
  assert.equal(denied.length, STRUCTURE_FAILED_SHARE, 'the waiting reads asked nothing');
  const c = market.cell(S(80_007), 34)!;
  assert.equal(c.error!.code, 'deny_limit');
  assert.equal(c.retryAt, new Date(T0 + 1_000 + FAILED_WINDOW_MS).toISOString());
});

test('character list changes while reads wait: the waiting reads of the old list send nothing, a read for the new list does', async () => {
  const clock = new FakeClock(T0);
  const asked: EsiGetParams[] = [];
  const empty = (): EsiResult => ({ status: 200, body: [], pages: 1, lastModified: null, etag: null, expiresAt: null, fromCache: false });
  const lane: StructureLane = {
    get: (_lane, p: EsiGetParams) => new Promise((res) => { asked.push(p); clock.set(() => res(empty()), 1_000); }),
  };
  let chars = [CHARS[0]!];
  const market = new StructureMarkets({ gateway: lane, clock, granted: async () => true, characters: () => chars, windowNow: clock.now });
  const out = Array.from({ length: 8 }, (_, i) => market.request(S(95_000 + i), [34]));
  await clock.advance(0);
  assert.equal(asked.length, STRUCTURE_FAILED_SHARE, 'the share is full of requests still out; the rest wait');
  chars = [CHARS[1]!];
  // Enough time for any woken read to be answered too, so a wrong send shows as a count, not a hang.
  for (let i = 0; i < 4; i++) await clock.advance(1_000);
  await Promise.all(out);
  assert.equal(asked.length, STRUCTURE_FAILED_SHARE, 'no waiting read sent a request for the old character');
  assert.ok(asked.every((p) => p.characterId === CHARS[0]));
  const r = market.request(S(95_000), [34]);
  await clock.advance(0);
  await clock.advance(1_000);
  await r;
  assert.equal(asked.length, STRUCTURE_FAILED_SHARE + 1);
  assert.equal(asked.at(-1)!.characterId, CHARS[1]);
  assert.equal(market.cell(S(95_000), 34)!.state, 'ok');
  for (let i = 0; i < FAILED_MAX; i++) assert.ok(!('waitMs' in takeSlot(clock.now())), `slot ${i + 1} is free: no slot is left open`);
});

test('no_access with a character still open waits for the shared window too, not only for the market share', async () => {
  const { clock, denied, market } = rig(0);
  for (let i = 0; i < FAILED_MAX - 1; i++) failSlot(clock.now());
  await clock.advance(1_000);
  const r = market.request(S(90_000), [34]);
  await clock.advance(0);
  await r;
  assert.equal(denied.length, 1, 'the 403 took the last slot');
  const c = market.cell(S(90_000), 34)!;
  assert.equal(c.state, 'no_access');
  assert.equal(c.retryAt, new Date(T0 + FAILED_WINDOW_MS).toISOString(), 'the next character waits until the oldest failure leaves');
});
