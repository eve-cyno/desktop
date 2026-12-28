// Switching the `timeBasis` setting redraws every time and marker of the view that is open, with no reload; an export does not change.
// Orders and Jobs (business-page) and the Worth legend (worth-page) read the setting on each draw; the page redraws when the setting changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDom, byClass, elements, type FakeNode } from './fakes/dom.js';
import { textsOf } from './helpers/boards.js';
import { fakeHost } from './fakes/host.js';
import { openStore } from '../src/store/store.js';
import { EventBus } from '../src/sync/events.js';
import { createBusinessPage } from '../src/pages/business-page.js';
import { buildCsv, ITEMS_CSV_HEADER } from '../src/logic/csv.js';
import { ListEngine } from '../src/worker/engine.js';
import type { ExportRowsReply, HolderChunkMsg } from '../src/worker/protocol.js';
import { streamCsv, windowedSource } from '../src/pages/export.js';
import { FakeFiles } from './fakes/files.js';
import { STATION_IDS, T as TYPES, typesPackBytes, universePackBytes } from './fixtures/packs.js';
import { seedWorth, worthFixture, CHAR_A, CHAR_B, T0 } from './fixtures/worth.js';

async function rig(timeZone = 'Europe/Warsaw') {
  const h = fakeHost({ start: T0, characters: [{ id: CHAR_A, name: 'Aster' }, { id: CHAR_B, name: 'Corva' }], timeZone });
  const store = await openStore(h.db);
  seedWorth(h.db, worthFixture());
  const dom = makeDom();
  const main = dom.doc.createElement('div') as unknown as FakeNode;
  dom.root.appendChild(main);
  const page = createBusinessPage({ host: h, store, doc: dom.doc, shell: { main, announcer: { polite: () => {} } } as never, events: new EventBus() });
  const flush = async (): Promise<void> => { await h.clock.advance(200); for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
  return { h, main, page, flush };
}
const headers = (main: FakeNode): string[] => byClass(main, 'as-colhead').map((c) => textsOf(c).join('')).concat(elements(main).filter((e) => e.getAttribute('role') === 'columnheader').map((e) => textsOf(e).join('')));
const times = (main: FakeNode): { text: string; datetime: string | null }[] => elements(main).filter((e) => e.tagName === 'time').map((e) => ({ text: textsOf(e).join(''), datetime: e.getAttribute('datetime') }));

test('I16: Orders redraws the Issued header and every <time> when timeBasis changes', async () => {
  const r = await rig();
  r.page.show('orders');
  await r.flush();
  const before = times(r.main);
  assert.ok(before.length > 0, 'the open view has time markers');
  assert.ok(!headers(r.main).some((t) => t.includes('(UTC)')), 'local basis: no (UTC) in a header');

  r.h.settings.set('timeBasis', 'utc');
  await r.flush();
  assert.ok(headers(r.main).some((t) => t === 'Issued (UTC)'), 'the Issued header names the basis');
  const after = times(r.main);
  assert.equal(after.length, before.length);
  assert.notDeepEqual(after.map((t) => t.text), before.map((t) => t.text), 'Warsaw is not UTC: the texts moved');
  assert.deepEqual(after.map((t) => t.datetime), before.map((t) => t.datetime), 'the instants did not');

  r.h.settings.set('timeBasis', 'local');
  await r.flush();
  assert.deepEqual(times(r.main).map((t) => t.text), before.map((t) => t.text), 'back to local: the first texts');
  r.page.stop();
});

test('I16: Jobs redraws its times when timeBasis changes', async () => {
  const r = await rig();
  r.page.show('jobs');
  await r.flush();
  const before = times(r.main).map((t) => t.text);
  assert.ok(before.length > 0);
  r.h.settings.set('timeBasis', 'utc');
  await r.flush();
  assert.notDeepEqual(times(r.main).map((t) => t.text), before);
  r.page.stop();
});

test('I16: another setting does not redraw the open view', async () => {
  const r = await rig();
  r.page.show('orders');
  await r.flush();
  const node = byClass(r.main, 'as-grid')[0];
  r.h.settings.set('priceStaleHours', 3);
  await r.flush();
  assert.equal(byClass(r.main, 'as-grid')[0], node, 'same grid node: not rebuilt');
  r.page.stop();
});

test('I16: an export is byte-identical in both bases', () => {
  const row = ['Aster', 'character', 'Tritanium', null, 34, 'g', 'c', 5, 0.01, 'Jita', 1, 'Jita', 'The Forge', null, 'Hangar', 0, 0, 5, 25, 'ok', 'sell', { utcMs: T0 }, { utcMs: T0 - 3_600_000 }, 7] as const;
  const local = buildCsv(ITEMS_CSV_HEADER, [row], { basis: 'local', timeZone: 'Europe/Warsaw' });
  const utc = buildCsv(ITEMS_CSV_HEADER, [row], { basis: 'utc', timeZone: 'Europe/Warsaw' });
  assert.equal(Buffer.compare(Buffer.from(local), Buffer.from(utc)), 0);
  // T0 of the worth fixture is not in 2026: the time cell is checked against T0 itself, in ISO UTC to the second.
  assert.ok(local.includes(`,${new Date(T0).toISOString().slice(0, 19)}Z,`), 'price_as_of is T0 in ISO UTC');
});

test('I16: the engine\'s export is byte-identical before and after a switch of timeBasis (export-rows, the stream save)', async () => {
  const NOW = Date.parse('2026-11-03T22:30:00Z'), N = 50;
  const buf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  const e = new ListEngine();
  e.run({ type: 'init', types: buf(typesPackBytes()), universe: buf(universePackBytes()), timeZone: 'Europe/Warsaw', timeBasis: 'local', now: NOW });
  e.run({ type: 'places', roots: STATION_IDS.map((id, i) => ({ id, kind: 'station' as const, label: `Station ${i}`, systemId: null })) });
  e.run({ type: 'holders', holders: [{ idx: 0, ownerId: 9001, name: 'Alpha', attention: false, dataAsOf: NOW - 3_600_000 }] });
  e.run({ type: 'load-begin', gen: 1, total: N });
  const m: HolderChunkMsg = {
    type: 'holder-chunk', gen: 1, holder: 0, itemId: new Float64Array(N), typeId: new Int32Array(N), quantity: new Float64Array(N), locationId: new Float64Array(N),
    rootId: new Float64Array(N), rootType: new Uint8Array(N), flag: new Uint16Array(N), flagNames: ['Hangar'], bits: new Uint8Array(N), depth: new Uint8Array(N), names: [],
  };
  for (let i = 0; i < N; i++) {
    m.itemId[i] = 1_000_000 + i; m.typeId[i] = i % 2 === 0 ? TYPES.tritanium : TYPES.rifter; m.quantity[i] = 1 + i;
    m.rootId[i] = STATION_IDS[i % STATION_IDS.length]!; m.locationId[i] = m.rootId[i]!;
  }
  e.run(m);
  e.run({ type: 'load-end', gen: 1 });
  e.run({
    type: 'prices', typeIds: Int32Array.of(TYPES.tritanium), average: Float64Array.of(5), adjusted: Float64Array.of(5.5), fetchedAt: NOW - 600_000, staleHours: 6, failed: false,
    custom: [{ typeId: TYPES.rifter, variant: 'item', isk: 1e6, setAt: NOW - 7_200_000 }],
  });
  assert.equal(e.run({ type: 'query', gen: 2, sort: [{ col: 'itemId', dir: 'asc' }] })[0]!.type, 'result');
  const exportOnce = async (): Promise<{ sha: string; text: string }> => {
    const files = new FakeFiles();
    files.gesture();
    const source = windowedSource({
      tab: 'items', header: ITEMS_CSV_HEADER, ranges: [[0, N - 1]], listCount: N, window: 7,
      rowsAt: async (start, count) => e.run({ type: 'export-rows', gen: 2, start, count })[0] as ExportRowsReply,
    });
    assert.deepEqual(await streamCsv({ files, source, now: NOW, basis: 'utc', timeZone: 'Europe/Warsaw' }).done, { kind: 'saved', rows: N });
    return { sha: files.files[0]!.sha256, text: files.files[0]!.text() };
  };
  const local = await exportOnce();
  e.run({ type: 'settings', timeBasis: 'utc', staleHours: 6, now: NOW });
  const utc = await exportOnce();
  assert.equal(utc.sha, local.sha, 'the same bytes in both bases');
  assert.ok(local.text.includes(`,${new Date(NOW - 3_600_000).toISOString().slice(0, 19)}Z,`), 'data_as_of in ISO UTC');
});
