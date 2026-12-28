// Was red until src/adapters/dataapi.ts existed.
// NOT VERIFIED: the argument names and the `data` shape of list_fits / get_fits (see the header of test/fixtures/dataapi/*.json). These tests pin only
// what is fixed: which tool is called, that nothing is called without an explicit search, the cache, the error mapping, the attribution kept,
// and that no argument holds a character id or name. They never assert an argument key name, except that a copy is fetched by passing its fit id.
// The adapter API pinned here ( texts come from strings.ts):
//   createDataApiAdapter({ dataapi?, settings, clock, online }) -> DataApiAdapter
//     dataapi? { tools, call, status } (undefined = no network grant)   settings { get() } (key communitySearch)   online() -> boolean (navigator.onLine)
//   adapter.search(query: { words: string[]; ship?; tag?; source?; owner?; fits? }) -> SearchOutcome   (the ONLY entry that sends a list_fits call)
//   adapter.fetchCopy(fitId)                   -> { kind: 'copy', eft, name, ship, tags, provenance } | an error outcome (get_fits)
//   adapter.recheck(fitId, sourceName)         -> { kind: 'listed', provenance } | { kind: 'gone', id: 'fm.lb.14', badge, text } | an error outcome (get_fits)
//   adapter.pausedFor()                        -> whole seconds left of a quota pause (0 when none)
//   SearchOutcome = { kind: 'results', hits: Hit[], attribution } | { kind: 'quota' | 'rateLimited' | 'keyRequired' | 'keyRejected' | 'offline' | 'off', id, text, chip?, seconds?, retryAt? }
//   Hit = { fitId, ship, name, tags, provenance: Provenance }   (Provenance of src/logic/model.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { t } from '../src/logic/strings.js';
import { manualClock, T0 } from './clock.js';
import { CHARS, daOk, daRejects, fakeDataApi, fakeSettings, fixture, recorder } from './fakes.js';
import type { DataApiAttribution, DataApiResult } from '@eve-cyno/plugin-api';
import { createDataApiAdapter } from '../src/adapters/dataapi.js';
import { createHostBudget } from '../src/logic/budget.js';

const errors = fixture('dataapi/errors.json');
const listOk = fixture('dataapi/list_fits.ok.json').result;
const listEmpty = fixture('dataapi/list_fits.empty.json').result;
const getNone = fixture('dataapi/get_fits.none.json').result;

function rig(opts: { online?: boolean; communitySearch?: boolean; dataapi?: boolean; pace?: () => Promise<void> } = {}) {
  const clock = manualClock();
  const rec = recorder();
  const dataapi = fakeDataApi(rec);
  const settings = fakeSettings({ communitySearch: opts.communitySearch ?? true }, rec);
  let online = opts.online ?? true;
  const adapter = createDataApiAdapter({ dataapi: opts.dataapi === false ? undefined : dataapi, settings, clock, online: () => online, ...(opts.pace ? { pace: opts.pace } : {}) } as any);
  return { clock, rec, dataapi, settings, adapter, setOnline(v: boolean) { online = v; } };
}
const q = (...words: string[]) => ({ words });
const listCalls = (r: ReturnType<typeof rig>) => r.rec.of('dataapi', 'call').filter((c) => (c.args as { tool: string }).tool === 'list_fits');

test('nothing is sent until an explicit search: building the adapter and reading its state calls no tool', async () => {
  const r = rig();
  assert.equal(r.adapter.pausedFor(), 0);
  await r.clock.advance(60 * 60_000);
  assert.equal(r.rec.of('dataapi').filter((c) => c.method !== 'status').length, 0);
});

test('search calls list_fits once and maps hits with attribution and author kept in Provenance', async () => {
  const r = rig();
  const out = await r.adapter.search(q('gila'));
  assert.equal(out.kind, 'results');
  assert.equal(listCalls(r).length, 1);
  assert.equal(out.hits.length, 3);
  const [h1, , h3] = out.hits;
  assert.equal(h1.fitId, 'fx-gila-001');
  assert.equal(h1.ship, 'Gila');
  assert.equal(h1.name, 'Synthetic Gila Alpha');
  assert.deepEqual(h1.tags, ['pve']);
  assert.equal(h1.provenance.source, 'dataapi');
  assert.deepEqual(h1.provenance.ref, { kind: 'dataapi', fitId: 'fx-gila-001' });
  assert.equal(h1.provenance.author, 'Fixture Author One');
  assert.equal(h1.provenance.sourceName, 'workbench');
  assert.equal(h1.provenance.sourceUrl, 'https://example.invalid/workbench/fx-gila-001');
  assert.equal(h1.provenance.license, 'Test License 1.0');
  assert.deepEqual(h1.provenance.attribution, listOk.attribution, 'the attribution objects of the answer are kept whole');
  assert.equal(h1.provenance.fetchedAt, new Date(T0).toISOString());
  assert.equal(h3.provenance.author, undefined, 'author only when known');
  assert.equal(h3.provenance.sourceName, 'workbench');
  assert.ok(h3.provenance.license);
  assert.deepEqual(out.attribution, listOk.attribution);
});

test('an empty answer is results with no hits (SR-3 is the search session\'s text, not the adapter\'s)', async () => {
  const r = rig();
  r.dataapi.script('list_fits', daOk(listEmpty));
  const out = await r.adapter.search(q('nothing'));
  assert.equal(out.kind, 'results');
  assert.deepEqual(out.hits, []);
});

test('page-memory cache: the same query again is not sent again', async () => {
  const r = rig();
  await r.adapter.search(q('gila'));
  await r.adapter.search(q('gila'));
  assert.equal(listCalls(r).length, 1);
  await r.adapter.search({ words: ['gila'], tag: 'pve' });
  assert.equal(listCalls(r).length, 2, 'a different filter is a different query');
});

test('LRU of 50: the 51st distinct query drops the least recently used; a read refreshes an entry', async () => {
  const r = rig();
  for (let i = 0; i < 50; i++) await r.adapter.search(q(`w${i}`));
  assert.equal(listCalls(r).length, 50);
  await r.adapter.search(q('w0'));                    // hit: w0 becomes the most recent
  assert.equal(listCalls(r).length, 50);
  await r.adapter.search(q('w50'));                   // 51st: evicts w1, not w0
  assert.equal(listCalls(r).length, 51);
  await r.adapter.search(q('w0'));
  assert.equal(listCalls(r).length, 51, 'w0 survived');
  await r.adapter.search(q('w1'));
  assert.equal(listCalls(r).length, 52, 'w1 was evicted');
});

test('failures are not cached', async () => {
  const r = rig();
  r.dataapi.script('list_fits', daOk(errors.unavailable), daOk(listOk));
  assert.equal((await r.adapter.search(q('gila'))).kind, 'offline');
  assert.equal((await r.adapter.search(q('gila'))).kind, 'results');
  assert.equal(listCalls(r).length, 2);
});

test('SR-4: quota -> paused chip and text with the retryAfterSec countdown (keyless: both sentences)', async () => {
  const r = rig();
  r.dataapi.script('list_fits', daOk(errors.quota));
  const out = await r.adapter.search(q('gila'));
  assert.equal(out.kind, 'quota');
  assert.equal(out.id, 'fm.sr.4');
  assert.equal(out.seconds, 120);
  assert.equal(out.retryAt, T0 + 120_000);
  assert.equal(out.chip, t('fm.chip.communityPaused', { seconds: 120 }));
  assert.equal(out.text, t('fm.sr.4', { seconds: 120 }));
  assert.equal(r.adapter.pausedFor(), 120);
  await r.clock.advance(30_000);
  assert.equal(r.adapter.pausedFor(), 90);
  await r.clock.advance(200_000);
  assert.equal(r.adapter.pausedFor(), 0);
});

test('SR-4 with a data key: the first sentence only', async () => {
  const r = rig();
  r.dataapi.setKeyed(true);
  r.dataapi.script('list_fits', daOk(errors.quota));
  const out = await r.adapter.search(q('gila'));
  assert.equal(out.id, 'fm.sr.4.keyed');
  assert.equal(out.text, t('fm.sr.4.keyed', { seconds: 120 }));
});

test('SR-5: a rejected rate_limited -> too many searches this minute', async () => {
  const r = rig();
  r.dataapi.script('list_fits', daRejects('rate_limited'));
  const out = await r.adapter.search(q('gila'));
  assert.deepEqual([out.kind, out.id, out.text], ['rateLimited', 'fm.sr.5', t('fm.sr.5')]);
});

test('SR-6: key_required -> free text needs a data key', async () => {
  const r = rig();
  r.dataapi.script('list_fits', daOk(errors.key_required));
  const out = await r.adapter.search(q('free text'));
  assert.deepEqual([out.kind, out.id, out.text], ['keyRequired', 'fm.sr.6', t('fm.sr.6')]);
});

test('SR-7: key_rejected -> the data key was rejected', async () => {
  const r = rig();
  r.dataapi.script('list_fits', daOk(errors.key_rejected));
  const out = await r.adapter.search(q('gila'));
  assert.deepEqual([out.kind, out.id, out.text], ['keyRejected', 'fm.sr.7', t('fm.sr.7')]);
});

test('SR-8: unavailable (resolved or rejected) and offline -> offline chip and text', async () => {
  const r = rig();
  r.dataapi.script('list_fits', daOk(errors.unavailable));
  let out = await r.adapter.search(q('a'));
  assert.deepEqual([out.kind, out.id, out.text, out.chip], ['offline', 'fm.sr.8', t('fm.sr.8'), t('fm.chip.offline')]);
  r.dataapi.script('list_fits', daRejects('unavailable'));
  out = await r.adapter.search(q('b'));
  assert.equal(out.kind, 'offline');
  const off = rig({ online: false });
  out = await off.adapter.search(q('c'));
  assert.equal(out.kind, 'offline');
  assert.equal(listCalls(off).length, 0, 'offline: nothing is sent');
});

test('SR-12: the setting off -> no call at all; turning it on again searches', async () => {
  const r = rig({ communitySearch: false });
  const out = await r.adapter.search(q('gila'));
  assert.deepEqual([out.kind, out.id, out.text], ['off', 'fm.sr.12', t('fm.sr.12')]);
  assert.equal(r.rec.of('dataapi', 'call').length, 0);
  r.settings.set('communitySearch', true);
  await r.clock.flush();
  assert.equal((await r.adapter.search(q('gila'))).kind, 'results');
});

test('fetchCopy asks get_fits for the fit id and keeps attribution and author', async () => {
  const r = rig();
  const copy = await r.adapter.fetchCopy('fx-gila-001');
  assert.equal(copy.kind, 'copy');
  const call = r.rec.of('dataapi', 'call').find((c) => (c.args as { tool: string }).tool === 'get_fits')!.args as { arguments: Record<string, unknown> };
  assert.ok(Object.values(call.arguments).includes('fx-gila-001'), 'the fit id goes in the arguments');
  assert.match(copy.eft, /^\[Gila, Synthetic Gila Alpha\]/);
  assert.equal(copy.provenance.author, 'Fixture Author One');
  assert.equal(copy.provenance.sourceUrl, 'https://example.invalid/workbench/fx-gila-001');
  assert.equal(copy.provenance.license, 'Test License 1.0');
  assert.ok(copy.provenance.attribution && copy.provenance.attribution.length >= 1);
  assert.deepEqual(copy.provenance.ref, { kind: 'dataapi', fitId: 'fx-gila-001' });
});

test('LB-14: a copy the server no longer lists -> No longer listed badge and the text; a listed copy stays quiet', async () => {
  const r = rig();
  r.dataapi.script('get_fits', daOk(getNone));
  const gone = await r.adapter.recheck('fx-gila-001', 'Fixture Workbench');
  assert.equal(gone.kind, 'gone');
  assert.equal(gone.id, 'fm.lb.14');
  assert.equal(gone.badge, t('fm.bd.noLongerListed'));
  assert.equal(gone.text, t('fm.lb.14', { source: 'Fixture Workbench' }));
  const r2 = rig();
  const listed = await r2.adapter.recheck('fx-gila-001', 'Fixture Workbench');
  assert.equal(listed.kind, 'listed');
  assert.equal(listed.provenance.author, 'Fixture Author One');
});

test('A3: a gone fit found by an earlier search names its source by display name (regression)', async () => {
  const r = rig();
  const out = await r.adapter.search(q('gila'));
  assert.equal(out.kind, 'results');
  r.dataapi.script('get_fits', daOk(getNone));
  const gone = await r.adapter.fetchCopy('fx-gila-001');
  assert.equal(gone.kind, 'gone');
  assert.equal(gone.text, 'EVE Workbench no longer lists this fit. Your copy stays.');
});

test('A3: a gone fit with no prior search falls back to Community', async () => {
  const r = rig();
  r.dataapi.script('get_fits', daOk(getNone));
  const gone = await r.adapter.fetchCopy('fx-gila-001');
  assert.equal(gone.kind, 'gone');
  assert.equal(gone.text, 'Community no longer lists this fit. Your copy stays.');
});

test('A3: a listed abysstracker fit without EFT names Abyss Tracker', async () => {
  const r = rig();
  r.dataapi.script('get_fits', daOk({ ok: true, tool: 'get_fits', text: '', data: { fits: [{ fit_id: 'fx-abyss-1', name: 'A', ship_name: 'Gila', attribution: { source: 'abysstracker' } }] }, attribution: [] } as never));
  const gone = await r.adapter.fetchCopy('fx-abyss-1');
  assert.equal(gone.kind, 'gone');
  assert.equal(gone.text, 'Abyss Tracker no longer lists this fit. Your copy stays.');
});

const listWith = (fit: Record<string, unknown>) => ({ ok: true, tool: 'list_fits', text: '', data: { fits: [{ fit_id: 'fx-dup-1', name: 'D', ship_name: 'Gila', ...fit }] }, attribution: [] } as never);

test('A3: a gone fit takes its source from the newest cached hit that has one (regression)', async () => {
  const r = rig();
  r.dataapi.script('list_fits', daOk(listWith({})));
  assert.equal((await r.adapter.search(q('old'))).kind, 'results');
  r.dataapi.script('list_fits', daOk(listWith({ attribution: { source: 'workbench' } })));
  assert.equal((await r.adapter.search(q('new'))).kind, 'results');
  r.dataapi.script('get_fits', daOk(getNone));
  const gone = await r.adapter.fetchCopy('fx-dup-1');
  assert.equal(gone.kind, 'gone');
  assert.equal(gone.text, 'EVE Workbench no longer lists this fit. Your copy stays.');
});

test('A3: the newest cached source wins, and a cache hit moves its result set to the newest slot (regression)', async () => {
  const r = rig();
  r.dataapi.script('list_fits', daOk(listWith({ attribution: { source: 'abysstracker' } })));
  assert.equal((await r.adapter.search(q('old'))).kind, 'results');
  r.dataapi.script('list_fits', daOk(listWith({ attribution: { source: 'workbench' } })));
  assert.equal((await r.adapter.search(q('new'))).kind, 'results');
  r.dataapi.script('get_fits', daOk(getNone));
  const first = await r.adapter.fetchCopy('fx-dup-1');
  assert.equal(first.kind, 'gone');
  assert.equal(first.text, 'EVE Workbench no longer lists this fit. Your copy stays.');
  const before = listCalls(r).length;
  assert.equal((await r.adapter.search(q('old'))).kind, 'results');
  assert.equal(listCalls(r).length, before, 'the third search is a cache hit');
  r.dataapi.script('get_fits', daOk(getNone));
  const second = await r.adapter.fetchCopy('fx-dup-1');
  assert.equal(second.kind, 'gone');
  assert.equal(second.text, 'Abyss Tracker no longer lists this fit. Your copy stays.');
});

test('A3: a listed fit without EFT and a top-level source only names that source', async () => {
  const r = rig();
  r.dataapi.script('get_fits', daOk({ ok: true, tool: 'get_fits', text: '', data: { fits: [{ fit_id: 'fx-abyss-2', name: 'A', ship_name: 'Gila', source: 'abysstracker' }] }, attribution: [] } as never));
  const gone = await r.adapter.fetchCopy('fx-abyss-2');
  assert.equal(gone.kind, 'gone');
  assert.equal(gone.text, 'Abyss Tracker no longer lists this fit. Your copy stays.');
});

test('A3: the listed fit\'s own source wins over a cached hit with a different source', async () => {
  const r = rig();
  r.dataapi.script('list_fits', daOk(listWith({ attribution: { source: 'workbench' } })));
  await r.adapter.search(q('x'));
  r.dataapi.script('get_fits', daOk({ ok: true, tool: 'get_fits', text: '', data: { fits: [{ fit_id: 'fx-dup-1', name: 'D', ship_name: 'Gila', attribution: { source: 'abysstracker' } }] }, attribution: [] } as never));
  const gone = await r.adapter.fetchCopy('fx-dup-1');
  assert.equal(gone.kind, 'gone');
  assert.equal(gone.text, 'Abyss Tracker no longer lists this fit. Your copy stays.');
});

test('A3: recheck names the display name of a known key and leaves an unknown key unchanged', async () => {
  const r = rig();
  r.dataapi.script('get_fits', daOk(getNone));
  const a = await r.adapter.recheck('x', 'workbench');
  assert.equal(a.kind, 'gone');
  assert.equal(a.text, 'EVE Workbench no longer lists this fit. Your copy stays.');
  const b = await r.adapter.recheck('x', 'Fixture Workbench');
  assert.equal(b.kind, 'gone');
  assert.equal(b.text, 'Fixture Workbench no longer lists this fit. Your copy stays.');
});

test('A3: no gone text starts with a space', async () => {
  const r = rig();
  r.dataapi.script('get_fits', daOk(getNone));
  for (const o of [await r.adapter.fetchCopy('nope'), await r.adapter.recheck('nope', ''), await r.adapter.recheck('nope', 'workbench')]) {
    assert.equal(o.kind, 'gone');
    assert.ok(!o.text.startsWith(' '), o.text);
  }
});

test('a failed recheck is never read as "gone"', async () => {
  const r = rig();
  r.dataapi.script('get_fits', daOk(errors.unavailable));
  const out = await r.adapter.recheck('fx-gila-001', 'Fixture Workbench');
  assert.notEqual(out.kind, 'gone');
  assert.equal(out.kind, 'offline');
});

test('privacy: no argument holds a character id or name, and the local fits:/owner: filters are not sent', async () => {
  const r = rig();
  await r.adapter.search({ words: ['gila'], ship: 'Gila', tag: 'pve', source: 'workbench', owner: 'alliance', fits: CHARS[0].name } as any);
  await r.adapter.fetchCopy('fx-gila-001');
  await r.adapter.recheck('fx-gila-001', 'Fixture Workbench');
  const calls = r.rec.of('dataapi', 'call');
  assert.ok(calls.length >= 3);
  for (const c of calls) {
    const json = JSON.stringify((c.args as { arguments: unknown }).arguments);
    for (const ch of CHARS) {
      assert.ok(!json.includes(String(ch.id)), `character id in ${json}`);
      assert.ok(!json.includes(ch.name), `character name in ${json}`);
    }
    const keys = Object.keys((c.args as { arguments: Record<string, unknown> }).arguments);
    assert.ok(!keys.includes('fits') && !keys.includes('owner'), `local filter sent: ${keys}`);
  }
});

// ---- appraise. The answer is text. Pinned against REAL answers of the deployed data API (captured 2026-11-09, test/fixtures/dataapi/appraise-real-*.json). ----
interface RealFx { result: { _meta: { 'eve-cyno/attribution': DataApiAttribution[] }; content: Array<{ type: string; text: string }> } }
const real1 = fixture<RealFx>('dataapi/appraise-real-1.json');
const real2 = fixture<RealFx>('dataapi/appraise-real-2-allunknown.json');
/** The host's `text` is the answer; whether it holds the second content item (the sources line) is not known here, so both forms are read. */
const asResult = (fx: RealFx, joined = false): DataApiResult => ({ ok: true, tool: 'appraise_items', data: null, attribution: fx.result._meta['eve-cyno/attribution'], text: (joined ? fx.result.content : fx.result.content.slice(0, 1)).map((c) => c.text).join('\n') });
const appraiseCalls = (r: ReturnType<typeof rig>) => r.rec.of('dataapi', 'call').filter((c) => (c.args as { tool: string }).tool === 'appraise_items');
const textResult = (text: string): DataApiResult => ({ ok: true, tool: 'appraise_items', data: null, attribution: [], text });
const answer = (total: string, rows: string[], left = ''): DataApiResult => textResult([`**Estimated value (ESI average prices): ${total} ISK**`, "Source: EVE's average price per item from ESI (GET /markets/prices), as of 2026-11-09 14:45 UTC, refreshed once a day.", ...rows, ...(left === '' ? [] : [`Not recognised as EVE items (left out): ${left}`])].join('\n'));
const nameLines = (n: number): string[] => Array.from({ length: n }, (_, i) => `Item ${i + 1} x1`);

test('the real fixtures are what the capture said: the first line, the Source line, rows by value, the left-out line, and the all-unknown form', () => {
  const t1 = real1.result.content[0]!.text.split('\n');
  assert.equal(t1[0], '**Estimated value (ESI average prices): 354,001.10 ISK**');
  assert.match(t1[1]!, /^Source: EVE's average price per item from ESI /);
  assert.deepEqual(t1.slice(2, 5).map((l) => l.startsWith('  ')), [true, true, true]);
  assert.equal(t1[5], 'Not recognised as EVE items (left out): Not A Real Item x1');
  assert.match(real2.result.content[0]!.text, /^No estimate \(ESI average prices\): none of the 1 entry names a known EVE item \(Zzzz Fake Module x1\)\./);
});

// The wording of the other answers comes from the data module's formatter at the pinned version (test/fixtures/dataapi/appraise-pinned-wording.json); the cynod test
// TestAppraiseWordingMatchesDataModule fails when the module no longer says it. The plugin cannot read the module here (no Go tree in the Node test environment).
const pinned = fixture<{ verbatim: Record<string, { text: string }> }>('dataapi/appraise-pinned-wording.json').verbatim;
const say = (id: string): string => pinned[id]!.text;
const pinnedLines = {
  leftOut: [say('total'), say('source') + say('source2'), say('row'), say('noPrice'), say('unknown')].join('\n'),
  nonePriced: [say('nonePriced'), say('noPrice')].join('\n'),
  unavailable503: `${say('unavailable503')} ${say('retry')}`,
};

test('appraise (pinned wording): a priced answer with an unpriced item and an unknown one counts both as left out', async () => {
  const r = rig(); r.dataapi.script('appraise_items', daOk(textResult(pinnedLines.leftOut)));
  assert.deepEqual(await r.adapter.appraise(['Alpha x4', 'Beta x3', 'Gamma 5']), { kind: 'priced', total: 10, unpriced: 2, units: [{ name: 'Alpha', unit: 2.5 }], source: 'ESI average prices' });
});

test('appraise (pinned wording): "none of these items has an ESI average price" is a chunk with nothing priced; with a priced chunk beside it the price stands', async () => {
  const alone = rig(); alone.dataapi.script('appraise_items', daOk(textResult(pinnedLines.nonePriced)));
  assert.deepEqual(await alone.adapter.appraise(['Beta x3']), { kind: 'unavailable' });
  const lines = nameLines(26);                                                                // two chunks: 25 and 1
  const both = rig(); both.dataapi.script('appraise_items', daOk(textResult(pinnedLines.leftOut)), daOk(textResult(pinnedLines.nonePriced)));
  assert.deepEqual(await both.adapter.appraise(lines), { kind: 'priced', total: 10, unpriced: 3, units: [{ name: 'Alpha', unit: 2.5 }], source: 'ESI average prices' });
});

test('appraise (pinned wording): the HTTP 503 answer is unavailable', async () => {
  const r = rig(); r.dataapi.script('appraise_items', daOk(textResult(pinnedLines.unavailable503)));
  assert.deepEqual(await r.adapter.appraise(['Hull x1']), { kind: 'unavailable' });
});

test('appraise sends the lines as the one argument `items`, joined by newlines, and nothing else', async () => {
  const r = rig(); r.dataapi.script('appraise_items', daOk(asResult(real1)));
  await r.adapter.appraise(['Rifter x1', '200mm AutoCannon I x2']);
  const [c] = appraiseCalls(r);
  assert.deepEqual(c!.args, { tool: 'appraise_items', arguments: { items: 'Rifter x1\n200mm AutoCannon I x2' } });
});

for (const joined of [false, true]) {
  test(`appraise reads the REAL mixed answer (${joined ? 'with' : 'without'} the Sources line): total, rows, the unknown item, the source name`, async () => {
    const r = rig(); r.dataapi.script('appraise_items', daOk(asResult(real1, joined)));
    const o = await r.adapter.appraise(['Rifter x1', '200mm AutoCannon I x2', 'Tritanium x5', 'Not A Real Item x1']);
    assert.deepEqual(o, {
      kind: 'priced', total: 354_001.1, unpriced: 1, source: 'ESI average prices',
      units: [{ name: 'Rifter', unit: 306_732.36 }, { name: '200mm AutoCannon I', unit: 23_624.92 }, { name: 'Tritanium', unit: 3.78 }],
    });
  });
}

test('appraise: the REAL all-unknown answer has nothing priced, so the price is unavailable', async () => {
  const r = rig(); r.dataapi.script('appraise_items', daOk(asResult(real2)));
  assert.deepEqual(await r.adapter.appraise(['Zzzz Fake Module x1']), { kind: 'unavailable' });
  assert.equal(appraiseCalls(r).length, 1);
});

test('appraise: all priced has none left out; decimals are read; an answer without a source name has no source', async () => {
  const r = rig(); r.dataapi.script('appraise_items', daOk(textResult('**Estimated value (): 1,000.50 ISK**\n  Hull x1 @ 1,000.50 = 1,000.50 ISK')));
  assert.deepEqual(await r.adapter.appraise(['Hull x1']), { kind: 'priced', total: 1000.5, unpriced: 0, units: [{ name: 'Hull', unit: 1000.5 }] });
});

test('appraise: the left-out line may end with "and K more" and counts each entry', async () => {
  const r = rig(); r.dataapi.script('appraise_items', daOk(answer('10.00', ['  Hull x1 @ 10.00 = 10.00 ISK'], 'A x1; B x2; and 3 more')));
  const o = await r.adapter.appraise(['Hull x1']);
  assert.equal(o.kind === 'priced' && o.unpriced, 5);
});

test('appraise: a failure text, an unreadable answer, a failure, a quota, offline and a missing grant are all "unavailable"', async () => {
  for (const step of [daOk(textResult('No estimate (ESI average prices): the prices are unavailable right now (HTTP 503). Try again in a few minutes.')), daOk(textResult('something else')),
    daOk(errors.unavailable), daOk(errors.quota), daOk(errors.key_required), daRejects('rate_limited'), daRejects('unavailable')]) {
    const r = rig(); r.dataapi.script('appraise_items', step);
    assert.deepEqual(await r.adapter.appraise(['Hull x1']), { kind: 'unavailable' });
  }
  const off = rig({ online: false }); assert.deepEqual(await off.adapter.appraise(['Hull x1']), { kind: 'unavailable' }); assert.equal(appraiseCalls(off).length, 0);
  const none = rig({ dataapi: false }); assert.deepEqual(await none.adapter.appraise(['Hull x1']), { kind: 'unavailable' });
});

// A fit with more than 25 distinct types: lines go in chunks of 25 (one call each), the answers are summed, nothing partial.
test('appraise: 25 lines are one call; 26 are two (25 and 1); 60 are three (25, 25, 10)', async () => {
  for (const [n, sizes] of [[25, [25]], [26, [25, 1]], [60, [25, 25, 10]]] as const) {
    const r = rig(); r.dataapi.script('appraise_items', daOk(answer('1.00', ['  Item 1 @ 1.00 = 1.00 ISK'])));
    await r.adapter.appraise(nameLines(n));
    assert.deepEqual(appraiseCalls(r).map((c) => String(((c.args as { arguments: { items: string } }).arguments).items).split('\n').length), [...sizes], String(n));
  }
});

test('appraise: the chunk answers are summed (total, unpriced, rows), with no combined line and the first source name', async () => {
  const r = rig();
  r.dataapi.script('appraise_items',
    daOk(answer('100.10', ['  Item 1 x1 @ 100.10 = 100.10 ISK'], 'Gone x1')),
    daOk(answer('200.20', ['  Item 26 x1 @ 200.20 = 200.20 ISK'], 'Gone2 x1; Gone3 x1')),
    daOk(answer('0.30', ['  Item 51 x1 @ 0.30 = 0.30 ISK'])));
  const o = await r.adapter.appraise(nameLines(60));
  assert.deepEqual(o, { kind: 'priced', total: 300.6, unpriced: 3, source: 'ESI average prices', units: [{ name: 'Item 1', unit: 100.1 }, { name: 'Item 26', unit: 200.2 }, { name: 'Item 51', unit: 0.3 }] });
  assert.equal(appraiseCalls(r).length, 3);
});

test('appraise: a chunk with no recognised item adds its entries to "no price" and the others still count', async () => {
  const r = rig(); r.dataapi.script('appraise_items', daOk(answer('5.00', ['  Item 1 x1 @ 5.00 = 5.00 ISK'])), daOk(asResult(real2)));
  const o = await r.adapter.appraise(nameLines(30));
  assert.deepEqual(o, { kind: 'priced', total: 5, unpriced: 1, source: 'ESI average prices', units: [{ name: 'Item 1', unit: 5 }] });
});

test('appraise: if one chunk fails, the whole price is unavailable (no partial figure) and the later chunks are not sent', async () => {
  for (const bad of [daOk(errors.unavailable), daOk(errors.quota), daRejects('unavailable'), daRejects('rate_limited'), daOk(textResult('something else'))]) {
    const r = rig(); r.dataapi.script('appraise_items', daOk(answer('5.00', ['  Item 1 x1 @ 5.00 = 5.00 ISK'])), bad, daOk(answer('7.00', ['  Item 51 x1 @ 7.00 = 7.00 ISK'])));
    assert.deepEqual(await r.adapter.appraise(nameLines(60)), { kind: 'unavailable' });
    assert.equal(appraiseCalls(r).length, 2, 'the third chunk is not sent');
  }
});

test('appraise: each chunk waits for the budget first (pace before every call, in order)', async () => {
  const events: string[] = [];
  const r = rig({ pace: async () => { events.push('pace'); } });
  r.dataapi.script('appraise_items', daOk(answer('1.00', ['  Item 1 x1 @ 1.00 = 1.00 ISK'])));
  const real = r.dataapi.call; r.dataapi.call = async (p) => { events.push('call'); return real(p); };
  await r.adapter.appraise(nameLines(60));
  assert.deepEqual(events, ['pace', 'call', 'pace', 'call', 'pace', 'call']);
});

test('appraise: with the real host budget the second and third chunk wait for the bucket (sleeps happen before the calls)', async () => {
  let t = 0; const sleeps: number[] = [];
  const budget = createHostBudget({ now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; }, startTokens: 100 });
  const r = rig({ pace: () => budget.room(1) });
  r.dataapi.script('appraise_items', daOk(answer('1.00', ['  Item 1 x1 @ 1.00 = 1.00 ISK'])));
  const real = r.dataapi.call; r.dataapi.call = async (p) => { budget.note(); return real(p); };
  budget.note(); for (let i = 0; i < 40; i++) budget.note();                    // the bucket is low: bulk work leaves 70
  await r.adapter.appraise(nameLines(60));
  assert.ok(sleeps.length > 0, 'the budget made the chunks wait');
  assert.equal(appraiseCalls(r).length, 3);
});

test('appraise sends nothing for an empty list, and does not need the community search setting', async () => {
  const r = rig({ communitySearch: false }); r.dataapi.script('appraise_items', daOk(asResult(real1)));
  assert.deepEqual(await r.adapter.appraise([]), { kind: 'unavailable' });
  assert.equal(appraiseCalls(r).length, 0);
  assert.equal((await r.adapter.appraise(['Rifter x1'])).kind, 'priced');
});

test('appraise during a quota pause sends nothing', async () => {
  const r = rig(); r.dataapi.script('appraise_items', daOk(errors.quota));
  await r.adapter.appraise(['Hull x1']);
  assert.ok(r.adapter.pausedFor() > 0);
  assert.deepEqual(await r.adapter.appraise(['Hull x1']), { kind: 'unavailable' });
  assert.equal(appraiseCalls(r).length, 1);
});
