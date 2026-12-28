// probeFeatures names the host features the plugin needs and the host lacks: the database (`eveCyno.db`), paged ESI reads (`esi.lookup`
// and the metadata of API 1.10), the item data pack (`data` with `sde.types`, API 1.11) and large file saving (`files` stream save, API 1.13).
// Each missing feature draws its own S42 frame.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { probeFeatures, realHost, type HostFeature } from '../src/host.js';
import { startPage } from '../src/pages/main.js';
import { LEGAL } from '../src/strings.js';
import { loadBoard, framesOf, shapeOfBoard, shapeOfFake, diffShapes, textsOf } from './helpers/boards.js';
import { makeDom } from './fakes/dom.js';
import { fakeHost } from './fakes/host.js';

const noop = async (): Promise<never> => { throw new Error('not called'); };
interface Opts { api?: string; db?: boolean; lookup?: boolean; data?: boolean; packVersion?: 'ok' | 'reject' | 'absent'; capsFail?: boolean; files?: boolean; stream?: 'all' | 'none' | 'no-abort' }
/** A hand-made `eveCyno`: everything a 1.13 host has unless the options take a part away. */
function api(o: Opts = {}): any {
  const caps = async () => { if (o.capsFail) throw new Error('no caps'); return { api: o.api ?? '1.13.0', features: { data: o.data !== false, esi: true }, services: {} }; };
  const stream = o.stream ?? 'all';
  return {
    host: { capabilities: caps },
    settings: { get: async () => ({}), onChanged() {} },
    characters: { list: async () => [{ id: 1, name: 'A' }] },
    esi: { get: noop, ...(o.lookup === false ? {} : { lookup: noop }) },
    ...(o.db === false ? {} : { db: { migrate: noop, query: noop, write: noop, usage: noop } }),
    ...(o.files === false ? {} : {
      files: {
        saveText: noop,
        ...(stream === 'none' ? {} : { beginSave: noop, writeChunk: noop, endSave: noop, ...(stream === 'no-abort' ? {} : { abortSave: noop }) }),
      },
    }),
    ...(o.data === false ? {} : {
      data: {
        getPack: noop,
        ...(o.packVersion === 'absent' ? {} : { packVersion: async () => { if (o.packVersion === 'reject') throw Object.assign(new Error('x'), { code: 'unavailable' }); return { id: 'sde.types', version: '1', sha256: '', size: 1 }; } }),
      },
    }),
  };
}

test('probe: a host with all four features reports none missing', async () => {
  assert.deepEqual(await probeFeatures(api()), []);
});

const cases: [string, Opts, HostFeature][] = [
  ['no db namespace', { db: false }, 'the database'],
  ['esi without lookup', { lookup: false }, 'paged ESI reads'],
  ['API 1.9 host (no metadata)', { api: '1.9.0' }, 'paged ESI reads'],
  ['no data namespace', { data: false }, 'the item data pack'],
  ['sde.types refused by packVersion', { packVersion: 'reject' }, 'the item data pack'],
  ['files without beginSave (a 1.12 files namespace)', { stream: 'none' }, 'large file saving'],
  ['stream save without abortSave', { stream: 'no-abort' }, 'large file saving'],
  ['no files namespace', { files: false }, 'large file saving'],
  ['API 1.12 host with the stream methods present', { api: '1.12.0' }, 'large file saving'],
];
for (const [name, o, want] of cases) {
  test(`probe: ${name} -> ${want}`, async () => {
    const missing = await probeFeatures(api(o));
    assert.ok(missing.includes(want), missing.join());
  });
}

test('probe: API 1.10 has paged reads but no sde.types; 1.11 has both; 1.13 adds stream save', async () => {
  assert.deepEqual(await probeFeatures(api({ api: '1.10.0' })), ['the item data pack', 'large file saving']);
  assert.deepEqual(await probeFeatures(api({ api: '1.11.0' })), ['large file saving']);
  assert.deepEqual(await probeFeatures(api({ api: '1.13.0' })), []);
  assert.deepEqual(await probeFeatures(api({ api: '1.100.0' })), [], 'versions compare as numbers');
});

test('probe: several missing at once come in the order database, paged ESI reads, item data pack, large file saving', async () => {
  assert.deepEqual(await probeFeatures(api({ api: '1.9.0', db: false, data: false })), ['the database', 'paged ESI reads', 'the item data pack', 'large file saving']);
  assert.deepEqual(await probeFeatures(api({ db: false, stream: 'none' })), ['the database', 'large file saving']);
});

test('probe: no host at all (a page opened outside EVE-Cyno) lacks all four; a failing capabilities() falls back to what is present', async () => {
  assert.deepEqual(await probeFeatures(undefined), ['the database', 'paged ESI reads', 'the item data pack', 'large file saving']);
  assert.deepEqual(await probeFeatures(api({ capsFail: true })), []);
  assert.deepEqual(await probeFeatures(api({ capsFail: true, db: false })), ['the database']);
  assert.deepEqual(await probeFeatures(api({ capsFail: true, stream: 'none' })), ['large file saving']);
});

test('probe: the headless harness host (test/harness) is a 1.13 host with stream save, so its page boots instead of showing S42', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const preload = readFileSync(join(here, '..', '..', 'test', 'harness', 'preload.cjs'), 'utf8');
  const world = readFileSync(join(here, '..', '..', 'test', 'harness', 'world.mjs'), 'utf8');
  for (const f of ['saveText', 'beginSave', 'writeChunk', 'endSave', 'abortSave']) assert.match(preload, new RegExp(`\\b${f}: `), f);
  assert.match(world, /'host\.capabilities': \(\) => \(\{ api: '1\.13\.0'/);
});

const sync = loadBoard('sync');
/** The last child of a root must be the Fenris footer (legal board); takes it out so the rest compares with the older boards. */
function takeLegal(page: { childNodes: any[]; removeChild(n: any): any }): void {
  const last = page.childNodes[page.childNodes.length - 1];
  assert.equal(last.getAttribute('class'), 'as-legal', 'the footer is the last child');
  assert.equal(last.textContent, LEGAL.fenris);
  page.removeChild(last);
}
const S42_FRAME: Record<HostFeature, number> = { 'the database': 0, 'paged ESI reads': 1, 'the item data pack': 2, 'large file saving': 3 };
for (const feature of ['the database', 'paged ESI reads', 'the item data pack', 'large file saving'] as const) {
  test(`S42: ${feature} missing -> the page shows that frame and starts nothing`, async () => {
    const h = fakeHost({ characters: [{ id: 1, name: 'A' }] });
    const dom = makeDom();
    const app = await startPage({ host: h, missing: [feature], doc: dom.doc, mount: dom.root });
    const frame = framesOf(sync, 'S42')[S42_FRAME[feature]]!;
    assert.equal(app.screen(), 'missing');
    assert.equal(app.engine, null);
    takeLegal(dom.root.childNodes[0]!); // the board frame is the page without the footer of the legal board
    assert.deepEqual(diffShapes(shapeOfBoard(frame.root, { ids: false }), shapeOfFake(dom.root.childNodes[0]!, { ids: false })), []);
    assert.deepEqual(textsOf(dom.root), textsOf(frame.root));
    assert.equal(h.db.writes.length, 0, 'no store call');
    assert.equal(h.esi.requests.length, 0, 'no ESI call');
  });
}

test('S42: with several features missing the first of them is named', async () => {
  const dom = makeDom();
  await startPage({ host: fakeHost(), missing: ['paged ESI reads', 'the item data pack'], doc: dom.doc, mount: dom.root });
  assert.ok(textsOf(dom.root).includes('This version of EVE-Cyno lacks paged ESI reads, which Assets needs. Update EVE-Cyno.'));
});

test('S41 cannot open (frame 6.2, last banner): a database that does not open leaves the banner alone and starts nothing', async () => {
  const h = fakeHost({ characters: [{ id: 1, name: 'A' }] });
  const broken = { ...h, db: new Proxy({}, { get: () => async () => { throw new Error('disk I/O error'); } }) } as unknown as typeof h;
  const dom = makeDom();
  const app = await startPage({ host: broken, missing: [], doc: dom.doc, mount: dom.root });
  assert.equal(app.engine, null);
  takeLegal(dom.root.childNodes[0]!);
  assert.deepEqual(textsOf(dom.root), ['Assets cannot open its database. Syncing is paused until EVE-Cyno is restarted.']);
  assert.equal(h.esi.requests.length, 0, 'no ESI call');
});

test('realHost: adapts the namespaces (esi.get with query and metadata, esi.lookup, db, data, characters, settings) and binds clock and rand', async () => {
  const seen: unknown[] = [];
  const eve: any = api();
  eve.esi.get = async (p: unknown) => { seen.push(['get', p]); return { status: 200, body: [], pages: 3, lastModified: 5, etag: 'e', expiresAt: 9, fromCache: false }; };
  eve.esi.lookup = async (p: unknown) => { seen.push(['lookup', p]); return { status: 200, body: [] }; };
  eve.db.query = async (p: unknown) => { seen.push(['query', p]); return { columns: ['a'], rows: [[1]], cursor: null }; };
  eve.data.getPack = async (p: unknown) => { seen.push(['pack', p]); return { id: 'sde.types', version: 'v', sha256: '', size: 1, bytes: new Uint8Array(1) }; };
  const host = realHost(eve);
  const r = await host.esi.get({ characterId: 1, path: '/characters/1/assets', query: { page: 2 } });
  assert.equal(r.pages, 3); assert.equal(r.fromCache, false);
  await host.esi.lookup({ kind: 'character_asset_names', characterId: 1, ids: [5] });
  assert.deepEqual((await host.db.query({ sql: 'select 1' })).rows, [[1]]);
  assert.equal((await host.data.getPack({ id: 'sde.types' })).version, 'v');
  assert.deepEqual(await host.characters.list(), [{ id: 1, name: 'A' }]);
  assert.deepEqual(seen[0], ['get', { characterId: 1, path: '/characters/1/assets', query: { page: 2 } }]);
  assert.deepEqual(seen[1], ['lookup', { kind: 'character_asset_names', characterId: 1, ids: [5] }]);
  assert.equal(typeof host.clock.now(), 'number');
  assert.equal(typeof host.clock.timeZone, 'string');
  const x = host.rand(); assert.ok(x >= 0 && x < 1);
  const t = host.clock.setTimeout(() => {}, 10_000); host.clock.clearTimeout(t);
});

test('realHost: db.write sends the request alone; the name (the second argument) never reaches the host, which accepts only `statements`', async () => {
  const calls: unknown[][] = [];
  const eve: any = api();
  eve.db.write = async (...a: unknown[]) => { calls.push(a); return { changes: [1] }; };
  const host = realHost(eve);
  const statements = [{ sql: 'DELETE FROM t', params: [] }];
  assert.deepEqual(await host.db.write({ statements }, 'assets.swap'), { changes: [1] });
  assert.deepEqual(calls, [[{ statements }]]);
});

test('realHost: the P2 ports pass straight through (stream save, services.handle with ctx, tile, status, characters.groups, db backup/restore/usage)', async () => {
  const seen: unknown[] = [];
  const eve: any = api();
  const rec = (name: string, ret: unknown) => async (...a: unknown[]) => { seen.push([name, ...a]); return ret; };
  eve.files = { saveText: rec('saveText', true), beginSave: rec('beginSave', true), writeChunk: rec('writeChunk', undefined), endSave: rec('endSave', undefined), abortSave: rec('abortSave', undefined) };
  let handler: ((p: unknown, c: string, ctx: unknown) => unknown) | undefined;
  eve.services = { handle: (i: string, m: string, h: typeof handler) => { seen.push(['handle', i, m]); handler = h; }, call: noop };
  eve.tile = { setSummary: rec('setSummary', undefined), setContext: noop };
  eve.status = { set: rec('status.set', true) };
  eve.characters.groups = rec('groups', [{ id: 'g', name: 'Main', characterIds: [1] }]);
  eve.db.backup = rec('backup', true);
  eve.db.restore = rec('restore', false);
  eve.db.usage = rec('usage', { bytes: 1, quotaBytes: 2, fileBytes: 3, quarantinedAt: null });
  const host = realHost(eve);

  const bytes = new Uint8Array([1, 2]);
  assert.equal(await host.files!.beginSave!({ suggestedName: 'assets.csv', extensions: ['csv'] }), true);
  await host.files!.writeChunk!({ data: bytes });
  await host.files!.endSave!();
  await host.files!.abortSave!();
  host.services!.handle('assets.owned', 'status', (p, consumer, ctx) => ({ p, consumer, ctx }));
  assert.deepEqual(await handler!({ a: 1 }, 'dev.evecyno.fitmanager', { characterIds: [1], builtIn: true }),
    { p: { a: 1 }, consumer: 'dev.evecyno.fitmanager', ctx: { characterIds: [1], builtIn: true } });
  await host.tile!.setSummary({ title: 'Assets', lines: ['x'] });
  assert.equal(await host.status!.set({ id: 'sync', text: 'Synced' }), true);
  assert.deepEqual(await host.characters.groups!(), [{ id: 'g', name: 'Main', characterIds: [1] }]);
  assert.equal(await host.db.backup!(), true);
  assert.equal(await host.db.restore!(), false);
  assert.deepEqual(await host.db.usage(), { bytes: 1, quotaBytes: 2, fileBytes: 3, quarantinedAt: null });
  assert.deepEqual(seen, [
    ['beginSave', { suggestedName: 'assets.csv', extensions: ['csv'] }], ['writeChunk', { data: bytes }], ['endSave'], ['abortSave'],
    ['handle', 'assets.owned', 'status'], ['setSummary', { title: 'Assets', lines: ['x'] }], ['status.set', { id: 'sync', text: 'Synced' }],
    ['groups'], ['backup'], ['restore'], ['usage'],
  ]);
});

test('realHost: a host without a P2 namespace or method leaves that port (or method) out instead of a stub that throws later', () => {
  const eve: any = api({ stream: 'no-abort' });
  const host = realHost(eve);
  assert.equal(host.services, undefined);
  assert.equal(host.tile, undefined);
  assert.equal(host.status, undefined);
  assert.equal(host.characters.groups, undefined);
  assert.equal(host.db.backup, undefined);
  assert.equal(host.db.restore, undefined);
  assert.equal(typeof host.files!.saveText, 'function');
  assert.equal(host.files!.beginSave, undefined, 'stream save only with all four methods');
  assert.equal(realHost(api({ files: false })).files, undefined);
});

test('legal: the Fenris text is the host About page text, byte for byte', () => {
  assert.equal(LEGAL.fenris, 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.');
});
