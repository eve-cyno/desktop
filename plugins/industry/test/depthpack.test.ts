// The hub order books read from the public file (src/prices/depthpack.ts). Part 1: the reader's rules on the recorded fixture
// (test/fixtures/hub-depth: 37 recorded types of The Forge and made cases, written by plain rules, not by any code under test).
// Part 2: equality. The same orders go through the ESI path (`fetchRegion`, `stationDepth`) and through the file (`take`); the
// ladders, the best buy, `toPriceEntry`, `lineCost` and the real engine must give the same costs at 1 unit, at every step edge, for
// the whole ladder and above it: Jita sell, Jita buy and with a Home. The engine part skips when the engine dist or data pin is missing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import { FakeClock } from './fakes/esi.js';
import { DepthPackReader, FILE_MAX_AGE_MS, OWN_BACKOFF_MS, packOf } from '../src/prices/depthpack.js';
import type { DepthPackPort } from '../src/prices/depthpack.js';
import { fetchRegion, stationDepth } from '../src/prices/depth.js';
import type { Depth, Market, RegionBook } from '../src/prices/depth.js';
import { HUBS, hubOf, toHundredths } from '../src/prices/hubs.js';
import { freshUntil } from '../src/prices/cache.js';
import type { MarketCell, PriceCell } from '../src/prices/cache.js';
import { bidOf, entryOf, homeEntry } from '../src/prices/basis.js';
import { toPriceEntry } from '../src/prices/entry.js';
import type { PriceEntry } from '../src/prices/entry.js';
import { lineCost } from '../src/prices/linecost.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = new URL('../../test/fixtures/hub-depth/', import.meta.url);
const read = (f: string): string => readFileSync(new URL(f, FIX), 'utf8');
const FILE_TEXT = read('expected.depth.json');
const FILE = JSON.parse(FILE_TEXT) as { hubs: Array<Record<string, unknown>> } & Record<string, unknown>;
const FILE_SHA256 = 'ad54fe7a03f52552f978b513aba61de5a15229410aa54ee1ef8af6a2d45cdc84';

const JITA = hubOf('jita'), AMARR = hubOf('amarr');
const JITA_MARKET: Market = { region: JITA.region, station: JITA.station };
const AMARR_MARKET: Market = { region: AMARR.region, station: AMARR.station };
// The fixture's hub times: Jita read 15:55:23, Amarr 15:56:23, built 15:59:23, next build 16:14:23.
const AS_OF = Date.parse('2026-12-27T15:55:23Z');
const NEXT = Date.parse('2026-12-27T16:14:23Z');
const NOW = Date.parse('2026-12-27T16:00:00Z');
const bytes = (o: unknown): Uint8Array => new TextEncoder().encode(typeof o === 'string' ? o : JSON.stringify(o));
const clone = <T>(o: T): T => JSON.parse(JSON.stringify(o)) as T;
const hubSection = (f: typeof FILE, key: string): Record<string, unknown> => f.hubs.find((h) => h.key === key)!;
const typesOf = (h: Record<string, unknown>): { id: number[]; n: number[]; buy: number[]; buyQty: number[] } => h.types as never;

/** A host's `data.getPack` for the depth pack: answers from a list, counts every call. */
class FakePort implements DepthPackPort {
  calls = 0;
  version = 'v1';
  body: Uint8Array | (() => never) = bytes(FILE_TEXT);
  retryAt: number | undefined;
  getPack = (p: { id: string }): Promise<{ version: string; bytes: Uint8Array; retryAt?: number }> => {
    assert.equal(p.id, 'market.depth');
    this.calls++;
    if (typeof this.body === 'function') return Promise.resolve().then(this.body);
    return Promise.resolve({ version: this.version, bytes: this.body, ...(this.retryAt === undefined ? {} : { retryAt: this.retryAt }) });
  };
}
const coded = (code: string, retryAt?: number) => (): never => { throw Object.assign(new Error(code), { code, ...(retryAt === undefined ? {} : { retryAt }) }); };
const reader = (port: FakePort | undefined, hub = JITA, at = NOW) => {
  const clock = new FakeClock(at);
  return { clock, r: new DepthPackReader(port, hub, clock) };
};

// ---------------------------------------------------------------- the fixture

test('the fixture is the recorded one', () => {
  assert.equal(createHash('sha256').update(FILE_TEXT).digest('hex'), FILE_SHA256);
});

test('the grouping of hubs into packs is one constant: every hub is in market.depth', () => {
  for (const h of HUBS) assert.equal(packOf(h), 'market.depth');
});

// ---------------------------------------------------------------- the reader

test('take: a ladder of the file, summed steps whole, the best buy with its units only', async () => {
  const { r } = reader(new FakePort());
  const f = (await r.snapshot())!;
  assert.ok(f);
  const d = f.take(JITA_MARKET, 34)!;
  assert.equal(d.ladder.length, 51);
  assert.equal(d.ladder[0]!.price, 389n);
  assert.equal(d.ladder[1]!.price, 390n);
  assert.ok(d.ladder.every((s, i) => i === 0 || s.price >= d.ladder[i - 1]!.price));
  assert.deepEqual(d.buyLadder, [{ price: 361n, qty: 478489185n }]);
  assert.equal(d.fetchedAt, '2026-12-27T15:55:23.000Z');
  assert.equal(d.expiresAt, new Date(AS_OF + FILE_MAX_AGE_MS).toISOString());
  assert.equal(freshUntil(d), AS_OF + FILE_MAX_AGE_MS);
  assert.equal(f.take(JITA_MARKET, 98244)!.ladder.length, 163, 'the longest recorded ladder');
});

test('take: undefined reads ESI (a skip type, another market); an empty ladder is no orders', async () => {
  const { r } = reader(new FakePort());
  const f = (await r.snapshot())!;
  for (const skip of [900002, 900003, 900007]) assert.equal(f.take(JITA_MARKET, skip), undefined, `skip type ${skip}`);
  assert.equal(f.take({ region: JITA.region, station: 60000004 }, 34), undefined, 'another station of the same region');
  assert.equal(f.take(AMARR_MARKET, 34), undefined, 'the Amarr section is not kept by a Jita reader');
  const none = f.take(JITA_MARKET, 31337)!;
  assert.deepEqual([none.ladder, none.buyLadder], [[], []]);
  const buyOnly = typesOf(hubSection(FILE, 'jita')).n.findIndex((n) => n === 0);
  assert.ok(buyOnly >= 0, 'the fixture has a buys-only type');
  const id = typesOf(hubSection(FILE, 'jita')).id[buyOnly]!;
  const d = f.take(JITA_MARKET, id)!;
  assert.equal(d.ladder.length, 0);
  assert.equal(d.buyLadder!.length, 1);
});

test('only the asked hub\'s section is kept: an Amarr reader answers Amarr and nothing else', async () => {
  const { r } = reader(new FakePort(), AMARR);
  const f = (await r.snapshot())!;
  assert.equal(f.take(AMARR_MARKET, 800001)!.ladder.length, 2);
  assert.equal(f.take(AMARR_MARKET, 800001)!.fetchedAt, '2026-12-27T15:56:23.000Z');
  assert.equal(f.take(JITA_MARKET, 34), undefined);
  assert.equal(f.take(AMARR_MARKET, 800003), undefined, 'skip');
});

test('200 types make one getPack', async () => {
  const port = new FakePort();
  const { r } = reader(port);
  const f = (await r.snapshot({ newer: true }))!;
  const ids = typesOf(hubSection(FILE, 'jita')).id;
  let taken = 0;
  for (let i = 0; i < 200; i++) if (f.take(JITA_MARKET, ids[i % ids.length]!)) taken++;
  assert.equal(taken, 200);
  assert.equal(port.calls, 1);
  await r.snapshot();
  await r.snapshot({ newer: true });
  assert.equal(port.calls, 1, 'the held file is not past its next build time');
});

test('requests at the same time share one getPack', async () => {
  const port = new FakePort();
  const { r } = reader(port);
  const all = await Promise.all([r.snapshot(), r.snapshot({ newer: true }), r.snapshot()]);
  assert.ok(all.every((f) => f !== null));
  assert.equal(port.calls, 1);
});

test('a newer file is taken only when asked for and past the held next build time; without newer the held file stays', async () => {
  const port = new FakePort();
  const { r, clock } = reader(port);
  const first = (await r.snapshot())!;
  await clock.advance(NEXT - NOW + 1000); // 16:14:24, the held file is 19 minutes old
  const newer = clone(FILE);
  hubSection(newer, 'jita').asOf = '2026-12-27T16:10:00Z';
  newer.builtAt = '2026-12-27T16:14:30Z';
  newer.nextBuildAt = '2026-12-27T16:29:30Z';
  port.version = 'v2';
  port.body = bytes(newer);
  assert.equal(await r.snapshot(), first, 'a request without newer keeps the held file and asks nothing');
  assert.equal(port.calls, 1);
  const second = (await r.snapshot({ newer: true }))!;
  assert.notEqual(second, first);
  assert.equal(port.calls, 2);
  assert.equal(second.take(JITA_MARKET, 34)!.fetchedAt, '2026-12-27T16:10:00.000Z');
  assert.equal(await r.snapshot({ newer: true }), second, 'not past the new next build time');
  assert.equal(port.calls, 2);
});

test('no getPack before a retryAt the host named', async () => {
  const port = new FakePort();
  const { r, clock } = reader(port);
  await r.snapshot();
  await clock.advance(NEXT - NOW + 1000);
  port.retryAt = clock.now() + 120_000;
  await r.snapshot({ newer: true }); // the host answers with the same copy and a time
  assert.equal(port.calls, 2);
  for (let i = 0; i < 3; i++) await r.snapshot({ newer: true });
  assert.equal(port.calls, 2, 'asked nothing before the time');
  await clock.advance(120_001);
  await r.snapshot({ newer: true });
  assert.equal(port.calls, 3);
});

test('a failure with a retryAt waits for it, one without waits a minute (newer skips that minute)', async () => {
  const port = new FakePort();
  port.body = coded('unavailable', NOW + 90_000);
  const { r, clock } = reader(port);
  assert.equal(await r.snapshot(), null);
  assert.equal(await r.snapshot({ newer: true }), null);
  assert.equal(port.calls, 1);
  await clock.advance(90_001);
  port.body = bytes(FILE_TEXT);
  assert.ok(await r.snapshot());
  assert.equal(port.calls, 2);

  const p2 = new FakePort();
  p2.body = coded('timeout');
  const b = reader(p2);
  assert.equal(await b.r.snapshot(), null);
  assert.equal(await b.r.snapshot(), null);
  assert.equal(p2.calls, 1, 'a request without newer does not ask again within the minute');
  assert.equal(await b.r.snapshot({ newer: true }), null);
  assert.equal(p2.calls, 2, 'the Refresh button may');
  await b.clock.advance(OWN_BACKOFF_MS + 1);
  p2.body = bytes(FILE_TEXT);
  assert.ok(await b.r.snapshot());
});

test('an older host answers bad_params: remembered for the session', async () => {
  const port = new FakePort();
  port.body = coded('bad_params');
  const { r, clock } = reader(port);
  assert.equal(await r.snapshot(), null);
  await clock.advance(3_600_000);
  port.body = bytes(FILE_TEXT);
  assert.equal(await r.snapshot({ newer: true }), null);
  assert.equal(port.calls, 1);
});

test('404 drops the held file; a damaged file, no namespace and no answer give null', async () => {
  const port = new FakePort();
  const { r, clock } = reader(port);
  assert.ok(await r.snapshot());
  await clock.advance(NEXT - NOW + 1000);
  port.body = coded('not_found');
  assert.equal(await r.snapshot({ newer: true }), null);
  assert.equal(await r.snapshot(), null, 'the copy is gone, not served from memory');

  assert.equal(await reader(undefined).r.snapshot(), null);
  for (const [name, body] of [['not JSON', bytes('{"format":')], ['empty', bytes('')], ['another format', bytes({ ...FILE, format: 'market-hubs' })], ['another version', bytes({ ...FILE, version: 2 })]] as const) {
    const p = new FakePort();
    p.body = body;
    assert.equal(await reader(p).r.snapshot(), null, name);
  }
});

test('a damaged newer file leaves no price: null, and the held one is not used for it', async () => {
  const port = new FakePort();
  const { r, clock } = reader(port);
  assert.ok(await r.snapshot());
  await clock.advance(NEXT - NOW + 1000);
  port.version = 'v2';
  port.body = bytes('{"broken');
  assert.equal(await r.snapshot({ newer: true }), null);
  assert.equal(await r.snapshot(), null, 'no request without newer asks again inside the wait');
  assert.equal(port.calls, 2);
});

test('a file the reader refuses: a skip type in types, asOf after builtAt, unsorted ids, short arrays, a type with a buy and no units', async () => {
  const cases: Array<[string, (f: typeof FILE) => void]> = [
    ['skip type in types', (f) => { (hubSection(f, 'jita').skip as number[]).push(typesOf(hubSection(f, 'jita')).id[0]!); }],
    ['asOf after builtAt', (f) => { hubSection(f, 'jita').asOf = '2026-12-27T15:59:24Z'; }],
    ['asOf after builtAt in another hub', (f) => { hubSection(f, 'amarr').asOf = '2026-12-27T16:00:00Z'; }],
    ['ids not ascending', (f) => { typesOf(hubSection(f, 'jita')).id.reverse(); }],
    ['n and steps disagree', (f) => { typesOf(hubSection(f, 'jita')).n[0]!++; }],
    ['buy without units', (f) => { typesOf(hubSection(f, 'jita')).buyQty[0] = 0; }],
    ['a step of 0 units', (f) => { ((hubSection(f, 'jita').steps as { qty: number[] }).qty)[0] = 0; }],
    ['a first price of 0', (f) => { ((hubSection(f, 'jita').steps as { price: number[] }).price)[0] = 0; }],
    ['a price in text', (f) => { ((hubSection(f, 'jita').steps as { price: unknown[] }).price)[1] = '5'; }],
    ['unknown hub', (f) => { hubSection(f, 'amarr').key = 'nowhere'; }],
    ['wrong station', (f) => { hubSection(f, 'jita').station = 1; }],
    ['same hub twice', (f) => { f.hubs.push(clone(hubSection(f, 'amarr'))); }],
    ['no time', (f) => { delete f.nextBuildAt; }],
    ['no hubs', (f) => { f.hubs = []; }],
  ];
  for (const [name, edit] of cases) {
    const f = clone(FILE);
    edit(f);
    const p = new FakePort();
    p.body = bytes(f);
    assert.equal(await reader(p).r.snapshot(), null, name);
  }
});

test('a hub that is not in the file has no ladder: null, the file itself is fine', async () => {
  const f = clone(FILE);
  f.hubs = f.hubs.filter((h) => h.key !== 'jita');
  const p = new FakePort();
  p.body = bytes(f);
  assert.equal(await reader(p).r.snapshot(), null);
  assert.ok(await reader(p, AMARR).r.snapshot());
});

test('age: a hub read older than 30 minutes or more than 5 minutes ahead of this clock is not used', async () => {
  const port = new FakePort();
  const { r, clock } = reader(port, JITA, AS_OF + FILE_MAX_AGE_MS);
  assert.ok(await r.snapshot(), 'exactly 30 minutes old');
  await clock.advance(1);
  assert.equal(await r.snapshot(), null, '30 minutes and a millisecond');
  const ahead = reader(new FakePort(), JITA, AS_OF - 5 * 60_000);
  assert.ok(await ahead.r.snapshot(), 'exactly 5 minutes ahead');
  const further = reader(new FakePort(), JITA, AS_OF - 5 * 60_000 - 1);
  assert.equal(await further.r.snapshot(), null);
});

test('decimal rounding vectors agree with the ones the file is rounded by', () => {
  for (const v of JSON.parse(read('rounding.json')) as Array<{ text: string; hundredths: string | null }>) {
    assert.equal(toHundredths(Number(v.text))?.toString() ?? null, v.hundredths, v.text);
  }
});

// ---------------------------------------------------------------- equality with the ESI path

type Rec = { order_id: number; type_id: number; location_id: number; price: number; volume_remain: number; is_buy_order: boolean };
const PAGES: Rec[][] = [JSON.parse(read('orders.page1.json')) as Rec[], JSON.parse(read('orders.page2.json')) as Rec[]];
const AMARR_ORDERS = JSON.parse(read('orders.amarr.json')) as Rec[];

/** The recorded orders of one type as ESI pages: what the file's pages say, one page per recorded page. */
function esiFor(pages: Rec[][], region: number, clock: FakeClock) {
  return {
    get(_lane: number, p: EsiGetParams): Promise<EsiResult> {
      assert.equal(p.path, `/markets/${region}/orders`);
      const type = Number(p.query!.type_id), page = Number(p.query!.page);
      return Promise.resolve({ status: 200, pages: pages.length, expiresAt: clock.now() + 300_000, body: pages[page - 1]!.filter((o) => o.type_id === type) } as unknown as EsiResult);
    },
  };
}
async function esiDepth(pages: Rec[][], market: Market, typeId: number): Promise<ReturnType<typeof stationDepth>> {
  const clock = new FakeClock(NOW);
  const read = await fetchRegion(esiFor(pages, market.region, clock), clock, 1, market.region, typeId);
  if (!read.ok) return read;
  return stationDepth(read.book as RegionBook, market.station);
}
const cell = (typeId: number, depth: Depth): PriceCell => ({ typeId, state: 'depth', pending: false, depth });
const mcell = (typeId: number, depth: Depth): MarketCell => ({ typeId, pending: false, depth });

/** Equal prices summed, cheapest first: what the file holds, from any ladder. */
function summed(l: ReadonlyArray<{ price: bigint; qty: bigint }>): Array<[bigint, bigint]> {
  const m = new Map<bigint, bigint>();
  for (const s of l) m.set(s.price, (m.get(s.price) ?? 0n) + s.qty);
  return [...m].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}
/** The best buy and the units at exactly that price, from a buy ladder; null when there is none. */
function bestBuy(l: ReadonlyArray<{ price: bigint; qty: bigint }> | undefined): [bigint, bigint] | null {
  if (!l || l.length === 0) return null;
  const top = l[0]!.price;
  return [top, l.filter((s) => s.price === top).reduce((a, s) => a + s.qty, 0n)];
}

/** What quantities to price: 1, each step edge (the edge, one under, one over), the whole ladder, above it. */
function quantitiesOf(ladder: ReadonlyArray<[bigint, bigint]>): bigint[] {
  const out = new Set<bigint>([1n, 2n]);
  let c = 0n;
  for (const [, q] of ladder) {
    c += q;
    for (const e of [c - 1n, c, c + 1n]) if (e >= 1n) out.add(e);
  }
  out.add(c * 2n + 7n);
  return [...out].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

interface Pair { type: number; file: Depth | undefined; esi: Depth | undefined; skipped: boolean }
let jitaPairs: Pair[] | null = null;
async function pairsOfJita(): Promise<Pair[]> {
  if (jitaPairs) return jitaPairs;
  const f = (await reader(new FakePort()).r.snapshot())!;
  const out: Pair[] = [];
  const everyType = [...new Set([...PAGES.flat().map((o) => o.type_id)])].sort((a, b) => a - b);
  for (const type of everyType) {
    const file = f.take(JITA_MARKET, type);
    const e = await esiDepth(PAGES, JITA_MARKET, type);
    out.push({ type, file, esi: e.ok ? e.depth : undefined, skipped: file === undefined });
  }
  jitaPairs = out;
  return out;
}

test('equality: the ladder, the best buy and its units of every recorded type, file against ESI', async () => {
  const pairs = await pairsOfJita();
  assert.ok(pairs.length >= 40, `${pairs.length} types`);
  let compared = 0;
  for (const p of pairs) {
    if (p.skipped) { assert.ok([900002, 900003, 900007].includes(p.type), `type ${p.type} is skip only by design`); continue; }
    assert.ok(p.esi, `type ${p.type}: the ESI path reads it`);
    assert.deepEqual(summed(p.file!.ladder), summed(p.esi.ladder), `type ${p.type} sell ladder`);
    assert.deepEqual(bestBuy(p.file!.buyLadder), bestBuy(p.esi.buyLadder), `type ${p.type} best buy and its units`);
    assert.ok(p.file!.buyLadder!.length <= 1, 'the best buy and no more');
    compared++;
  }
  assert.ok(compared >= 30, `${compared} types compared`);
  const skipped = pairs.filter((p) => p.skipped).map((p) => p.type);
  // Every type in neither list reads as no orders from the file, and the ESI path agrees.
  assert.ok(pairs.some((p) => !p.skipped && p.file!.ladder.length === 0 && p.esi!.ladder.length === 0), 'a type with no sell order');
  assert.deepEqual(skipped.sort((a, b) => a - b), [900002, 900003, 900007]);
});

test('equality: the cost of every type at 1 unit, at each step edge, for the whole ladder and above it, Jita sell and Jita buy', async () => {
  const pairs = await pairsOfJita();
  let lines = 0;
  for (const p of pairs) {
    if (p.skipped) continue;
    const fc = cell(p.type, p.file!), ec = cell(p.type, p.esi!);
    const sellF = toPriceEntry(fc, NOW), sellE = toPriceEntry(ec, NOW);
    assert.equal(sellF === null, sellE === null, `type ${p.type} has a price at both or at none`);
    if (sellF && sellE) {
      assert.equal(sellF.unit, sellE.unit, `type ${p.type} unit`);
      for (const q of quantitiesOf(summed(p.esi!.ladder))) {
        assert.deepEqual(lineCost(sellF, q), lineCost(sellE, q), `type ${p.type} sell, quantity ${q}`);
        lines++;
      }
    }
    const bf = bidOf(fc, NOW), be = bidOf(ec, NOW);
    assert.equal(bf, be, `type ${p.type} best buy`);
    const buy = { side: 'buy', hub: 'jita' } as never;
    const af = entryOf(buy, fc, undefined, NOW), ae = entryOf(buy, ec, undefined, NOW);
    assert.equal(af === null, ae === null);
    if (af && ae) for (const q of [1n, 2n, 10n, 1000n, 123_456_789n]) { assert.deepEqual(lineCost(af.entry, q), lineCost(ae.entry, q), `type ${p.type} buy, quantity ${q}`); lines++; }
  }
  assert.ok(lines > 1500, `${lines} lines compared`);
});

// A made Home: the Amarr section's two priced types, named as types the Jita file holds (11399 and 25624 have a ladder there, and the
// engine buys them), so the Home's cheap steps and the Jita entry as `rest` meet on real ladders. The file is edited in the test.
const HOME_MAP: Record<number, number> = { 800001: 11399, 800002: 25624, 800003: 41 };
function homeFile(): Uint8Array {
  const f = clone(FILE);
  const a = hubSection(f, 'amarr');
  const t = typesOf(a);
  t.id = t.id.map((i) => HOME_MAP[i]!);
  a.skip = (a.skip as number[]).map((i) => HOME_MAP[i]!);
  return bytes(f);
}
const HOME_PAGES: Rec[][] = [AMARR_ORDERS.map((o) => ({ ...o, type_id: HOME_MAP[o.type_id] ?? o.type_id }))];

interface HomePair { type: number; file: PriceEntry | null; esi: PriceEntry | null; hubFile: PriceEntry | null; hubEsi: PriceEntry | null }
async function homePairs(): Promise<HomePair[]> {
  const port = new FakePort();
  port.body = homeFile();
  const jita = (await reader(new FakePort()).r.snapshot())!;
  const home = (await reader(port, AMARR).r.snapshot())!;
  const out: HomePair[] = [];
  for (const type of [11399, 25624, 34, 41, 31337]) {
    const hubFile = jita.take(JITA_MARKET, type)!;
    const hubEsi = await esiDepth(PAGES, JITA_MARKET, type);
    const homeFile = home.take(AMARR_MARKET, type);
    const homeEsi = await esiDepth(HOME_PAGES, AMARR_MARKET, type);
    if (homeFile === undefined) { assert.ok(!homeEsi.ok || type === 41, `type ${type}: skip at Home`); continue; }
    assert.ok(hubEsi.ok && homeEsi.ok);
    const jf = toPriceEntry(cell(type, hubFile), NOW), je = toPriceEntry(cell(type, hubEsi.depth), NOW);
    out.push({ type, hubFile: jf, hubEsi: je, file: homeEntry(mcell(type, homeFile), jf, NOW), esi: homeEntry(mcell(type, homeEsi.depth), je, NOW) });
  }
  return out;
}

test('equality: with a Home, the Home entry (cheap steps and the hub as rest) costs the same from the file as from ESI', async () => {
  const pairs = await homePairs();
  assert.ok(pairs.some((p) => p.file?.rest !== undefined), 'a type where Home is cheaper than the hub and the hub is the rest');
  let lines = 0;
  for (const p of pairs) {
    assert.equal(p.file === null, p.esi === null, `type ${p.type}`);
    if (!p.file || !p.esi) continue;
    const ladder = summed([...(p.esi.ladder ?? []), ...(p.esi.rest?.ladder ?? [])]);
    for (const q of quantitiesOf(ladder)) { assert.deepEqual(lineCost(p.file, q), lineCost(p.esi, q), `type ${p.type} Home, quantity ${q}`); lines++; }
  }
  assert.ok(lines > 100, `${lines} lines`);
});

// ---------------------------------------------------------------- equality on the real engine

test('equality on the real engine: the engine charges the same for the file\'s entries as for ESI\'s, and as lineCost says', { timeout: 1_800_000 }, async (t) => {
  const helper = join(HERE, '..', '..', '..', '..', 'packages', 'industry-wasm', 'test', 'helpers', 'engine.mjs');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const h: any = await import(pathToFileURL(helper).href);
  if (h.missingDist() !== '' || h.missingData() !== '') { t.skip('no engine dist or data pin'); return; }
  const params = (JSON.parse((h.requestLines('requests.ndjson') as string[]).find((l) => l.startsWith('{"id":"plan-assignment-unit"'))!) as { params: Record<string, unknown> }).params;
  const { client } = await h.realClient();
  type Answer = { buyList: Array<{ typeId: number; quantity: number; cost?: number }> };
  /** One plan buys each type at one quantity (a target the engine does not build lands in its buy list as it is). */
  async function charge(entries: ReadonlyMap<number, PriceEntry>, qty: ReadonlyMap<number, bigint>): Promise<Map<number, bigint | undefined>> {
    const targets = [...qty].map(([typeId, q]) => ({ typeId, quantity: Number(q) }));
    const a = await client.plan({ ...params, assignmentUnit: undefined, targets, snapshots: { ...(params.snapshots as object), prices: Object.fromEntries(entries) } }) as Answer;
    return new Map(a.buyList.map((b) => [b.typeId, b.cost === undefined ? undefined : BigInt(b.cost)]));
  }
  const compare = async (what: string, files: Map<number, PriceEntry>, esis: Map<number, PriceEntry>, ladders: Map<number, bigint[]>): Promise<number> => {
    const depth = Math.max(...[...ladders.values()].map((l) => l.length));
    let n = 0;
    for (let k = 0; k < depth; k++) {
      const qty = new Map([...ladders].filter(([, l]) => l[k] !== undefined).map(([ty, l]) => [ty, l[k]!] as const));
      const [cf, ce] = [await charge(files, qty), await charge(esis, qty)];
      for (const [ty, q] of qty) {
        assert.equal(cf.get(ty), ce.get(ty), `${what}: type ${ty}, quantity ${q}: the engine charges the file and ESI alike`);
        const mine = lineCost(files.get(ty)!, q).cost;
        assert.equal(cf.get(ty) === undefined ? null : cf.get(ty), mine, `${what}: type ${ty}, quantity ${q}: lineCost agrees with the engine`);
        n++;
      }
    }
    return n;
  };
  try {
    // The types the engine buys as they are (a type it builds is not bought itself): the minerals and the two deep books.
    const ENGINE = [34, 35, 36, 37, 38, 39, 40, 41, 11399, 25624];
    const pairs = (await pairsOfJita()).filter((p) => ENGINE.includes(p.type) && !p.skipped);
    const sellF = new Map<number, PriceEntry>(), sellE = new Map<number, PriceEntry>(), buyF = new Map<number, PriceEntry>(), buyE = new Map<number, PriceEntry>();
    const sellQ = new Map<number, bigint[]>(), buyQ = new Map<number, bigint[]>();
    for (const p of pairs) {
      const sf = toPriceEntry(cell(p.type, p.file!), NOW), se = toPriceEntry(cell(p.type, p.esi!), NOW);
      if (sf && se) { sellF.set(p.type, sf); sellE.set(p.type, se); sellQ.set(p.type, quantitiesOf(summed(p.esi!.ladder))); }
      const bf = bidOf(cell(p.type, p.file!), NOW), be = bidOf(cell(p.type, p.esi!), NOW);
      if (bf !== null && be !== null) { buyF.set(p.type, { unit: bf, source: 'top' }); buyE.set(p.type, { unit: be, source: 'top' }); buyQ.set(p.type, [1n, 10n, 100_000n, 123_456_789n]); }
    }
    assert.ok(sellF.size >= 8, `${sellF.size} types the engine buys`);
    const nSell = await compare('Jita sell', sellF, sellE, sellQ);
    const nBuy = await compare('Jita buy', buyF, buyE, buyQ);
    const home = (await homePairs()).filter((p) => p.file && p.esi && ENGINE.includes(p.type));
    const homeF = new Map(home.map((p) => [p.type, p.file!] as const)), homeE = new Map(home.map((p) => [p.type, p.esi!] as const));
    assert.ok(home.length >= 1);
    const nHome = await compare('Home', homeF, homeE, new Map(home.map((p) => [p.type, quantitiesOf(summed([...(p.esi!.ladder ?? []), ...(p.esi!.rest?.ladder ?? [])]))] as const)));
    console.log(`engine: ${nSell} sell, ${nBuy} buy, ${nHome} Home lines; types ${[...sellF.keys()].join(',')}`);
    assert.ok(nSell > 400 && nBuy >= 30 && nHome > 30);
  } finally {
    client.dispose();
  }
});
