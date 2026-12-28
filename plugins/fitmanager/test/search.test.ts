// Search logic. Was red until src/logic/search.ts existed.
// Red because: src/logic/search.ts does not exist (import fails with ERR_MODULE_NOT_FOUND).
//
// ASSUMED API (src/logic/search.ts):
//   tokenise(input: string): ParsedQuery
//       whitespace-separated; `ship:` `tag:` `source:` `owner:` `fits:` (key case-insensitive) fill the filter fields, values lower-cased, a value may be quoted
//       (tag:"two words"); an empty value is ignored; a `key:value` with another key stays a word; words are lower-cased; the last filter of a kind wins.
//   SearchDoc = { row: LibraryRow; modules: string[]; sourceText: string }       sourceText: the source badge text ("In game", "Local", collection label, community source)
//   matchDoc(doc: SearchDoc, q: ParsedQuery): number
//       0 = no match, higher = better. Every word must hit one of: hull name, fit name, a module name, a tag, source text, author (case-insensitive substring).
//       ship: substring of the hull name; tag: a tag equal (case-insensitive); source: substring of sourceText; owner: equals the root id or is a substring of ownerKey.
//       `fits` filters only through the session's `fits` dependency; matchDoc itself never filters on it. A hit in the fit name or hull name scores above a hit only in a module name.
//   groupResults(hits: SearchHit[]): ResultGroup[]
//       groups in root order (characters, corporation, alliance, community, local), empty groups left out; inside a group, best score first (stable);
//       rows of the same designKey inside one group collapse into one item (the best-scoring row represents it). Order inside a group: score descending, stable.
//   ResultGroup = { root: Root; items: ResultItem[] }
//   ResultItem  = { row: LibraryRow; badge: Badge; copies: number; members: LibraryRow[]; copiesText: string | null }      badge: sourceBadge(row); copiesText: "{n} copies" when n > 1
//   noResultsText(sources: string[], communitySearched: boolean): string          the nothing-found line
//   createSearchSession(deps: { store: Pick<LibraryStore, 'index'>; community?: (q: ParsedQuery) => Promise<SearchHit[]>; communityEnabled?: () => boolean; limit?: number }): SearchSession
//   SearchSession = { type(input: string): Promise<void>; submit(): Promise<void>; view(): SearchView }
//   SearchView = { state: 'idle' | 'local' | 'searching' | 'results'; query: ParsedQuery; notApplied: string[]; groups: ResultGroup[];
//                  communityPrompt: string | null;   // while state is 'local' and community is enabled
//                  notice: string | null;            // the searching line, the community-off line, or the nothing-found line when results are empty
//                }
//   type() asks store.index.query(parsed, limit) only; the community function runs only in submit() (Enter or the community prompt row). Its argument has no `fits` field.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { LibraryRow, ParsedQuery, Root, SearchHit } from '../src/logic/model.js';
import { t } from '../src/logic/strings.js';
import { createSearchSession, groupResults, localQuery, matchDoc, noResultsText, tokenise, type SearchDoc } from '../src/logic/search.js';
import { collectionEntry, communityEntry, esiEntry, localEntry, row } from './storefixtures.js';
import { makeIdbStore } from './harness.js';
import { fmRig } from './rig.js';
import { daOk } from './fakes.js';

const REF = (id: string) => ({ kind: 'local' as const, id });
function lr(id: string, o: Partial<LibraryRow> = {}): LibraryRow {
  return row({ id, hash: `h-${id}`, name: id, provenance: { source: 'local', ref: REF(id) }, ...o });
}
const hit = (r: LibraryRow, score = 1): SearchHit => ({ id: r.id, score, row: r });
const esi = (n: number, o: Partial<LibraryRow> = {}) => lr(`esi-${n}`, { root: 'characters', ownerKey: 'char:1', provenance: { source: 'esi', ref: { kind: 'esi', characterId: 1, fittingId: n } }, ...o });
const com = (n: number, o: Partial<LibraryRow> = {}) => lr(`com-${n}`, { root: 'community', ownerKey: 'src:EVE Workbench', provenance: { source: 'dataapi', ref: { kind: 'dataapi', fitId: `f${n}` }, sourceName: 'EVE Workbench', author: 'Zed' }, ...o });

describe('tokenise', () => {
  test('free words are lower-cased and split on whitespace', () => {
    assert.deepEqual(tokenise('  Gila   PvE '), { words: ['gila', 'pve'] });
    assert.deepEqual(tokenise(''), { words: [] });
  });

  test('the five filters fill their fields; the rest stay words', () => {
    const q = tokenise('Nano ship:Gila tag:PvE source:Workbench owner:Alliance fits:Alice');
    assert.deepEqual(q, { words: ['nano'], ship: 'gila', tag: 'pve', source: 'workbench', owner: 'alliance', fits: 'alice' });
  });

  test('filter keys ignore case, empty values are dropped, unknown keys stay words, quotes keep spaces, the last filter wins', () => {
    assert.equal(tokenise('SHIP:Gila').ship, 'gila');
    assert.deepEqual(tokenise('ship: gila'), { words: ['gila'] });
    assert.deepEqual(tokenise('foo:bar').words, ['foo:bar']);
    assert.equal(tokenise('tag:"my tag"').tag, 'my tag');
    assert.equal(tokenise('tag:a tag:b').tag, 'b');
  });
});

describe('matchDoc: ship, fit name, module, tag, source, author', () => {
  const doc = (o: Partial<LibraryRow> = {}, modules = ['Heavy Neutron Blaster II', 'Damage Control II'], sourceText = 'EVE Workbench'): SearchDoc =>
    ({ row: lr('g', { name: 'Ratting build', hullName: 'Gila', tags: ['pve', 'abyss'], provenance: { source: 'dataapi', ref: { kind: 'dataapi', fitId: 'x' }, author: 'Zed Author', sourceName: 'EVE Workbench' }, ...o }), modules, sourceText });

  test('a word hits any of the six fields', () => {
    for (const w of ['gila', 'ratting', 'neutron', 'abyss', 'workbench', 'zed']) assert.ok(matchDoc(doc(), tokenise(w)) > 0, w);
    assert.equal(matchDoc(doc(), tokenise('rifter')), 0);
  });

  test('all words must match (AND), each in some field', () => {
    assert.ok(matchDoc(doc(), tokenise('gila damage')) > 0);
    assert.equal(matchDoc(doc(), tokenise('gila rifter')), 0);
    assert.ok(matchDoc(doc(), tokenise('')) > 0, 'no words and no filters match everything');
  });

  test('filters: ship, tag, source, owner narrow; fits never narrows', () => {
    assert.ok(matchDoc(doc(), tokenise('ship:gila')) > 0);
    assert.equal(matchDoc(doc(), tokenise('ship:rifter')), 0);
    assert.ok(matchDoc(doc(), tokenise('tag:PVE')) > 0);
    assert.equal(matchDoc(doc(), tokenise('tag:pv')), 0, 'a tag matches whole');
    assert.ok(matchDoc(doc(), tokenise('source:workbench')) > 0);
    assert.equal(matchDoc(doc(), tokenise('source:abysstracker')), 0);
    assert.equal(matchDoc(doc(), tokenise('owner:alliance')), 0);
    assert.ok(matchDoc(doc({ root: 'alliance', ownerKey: 'coll:c1' }), tokenise('owner:alliance')) > 0);
    assert.ok(matchDoc(doc(), tokenise('gila fits:Nobody')) > 0);
  });

  test('a hit in the name or the ship scores above a hit only in a module', () => {
    const byName = doc({ name: 'Blaster boat', hullName: 'Rifter' }, ['Damage Control II']);
    const byModule = doc({ name: 'Other', hullName: 'Rifter' }, ['Heavy Neutron Blaster II']);
    assert.ok(matchDoc(byName, tokenise('blaster')) > matchDoc(byModule, tokenise('blaster')));
    assert.ok(matchDoc(byModule, tokenise('blaster')) > 0);
  });
});

describe('grouping, source badges, copies (SR-9)', () => {
  test('a community result badge shows the display name of the stored key, with no support note', () => {
    const mk = (key: string) => com(key === 'workbench' ? 7 : 8, { designKey: `dk-${key}`, provenance: { source: 'dataapi', ref: { kind: 'dataapi', fitId: 'f7' }, sourceName: key, author: 'Zed' } });
    const g = groupResults([hit(mk('abysstracker'), 3), hit(mk('workbench'), 2)]);
    const badges = g[0]!.items.map((i) => i.badge);
    assert.deepEqual(badges.map((b) => b.text).sort(), ['Abyss Tracker', 'EVE Workbench']);
    for (const x of ['fm.cr', 'support-us', 'not affiliated']) assert.ok(!JSON.stringify(badges).includes(x), x);
  });

  test('groups follow the root order, empty ones are left out, every item has its source badge', () => {
    const groups = groupResults([hit(lr('l1'), 5), hit(com(1), 4), hit(esi(1), 3)]);
    assert.deepEqual(groups.map((g) => g.root), ['characters', 'community', 'local'] satisfies Root[]);
    assert.deepEqual(groups.map((g) => g.items[0]!.badge.text), ['In game', 'EVE Workbench', 'Local']);
  });

  test('inside a group the best score comes first (stable for equal scores)', () => {
    const g = groupResults([hit(lr('a'), 9), hit(lr('b'), 7), hit(lr('c'), 8), hit(lr('d'), 7)]);
    assert.deepEqual(g[0]!.items.map((i) => i.row.id), ['a', 'c', 'b', 'd']);
  });

  test('copies with one designKey collapse into one item with "{n} copies"; the best-scoring row represents them', () => {
    const items = groupResults([
      hit(lr('a', { designKey: 'dk1' }), 3), hit(lr('b', { designKey: 'dk1' }), 9), hit(lr('c', { designKey: 'dk1' }), 5), hit(lr('d', { designKey: 'dk2' }), 4),
    ])[0]!.items;
    assert.equal(items.length, 2);
    const merged = items.find((i) => i.copies === 3)!;
    assert.equal(merged.row.id, 'b'); assert.deepEqual(merged.members.map((m) => m.id).sort(), ['a', 'b', 'c']);
    assert.equal(merged.copiesText, '3 copies');
    const single = items.find((i) => i.copies === 1)!;
    assert.equal(single.copiesText, null); assert.equal(single.members.length, 1);
  });

  test('SR-3 text names the places searched, and says when community was not searched', () => {
    assert.equal(noResultsText(['Local'], false), 'Nothing found in Local. Community was not searched.');
    assert.equal(noResultsText(['Local', 'Community'], true), 'Nothing found in Local and Community.');
  });
});

describe('GP-M5 owner:<character name>', () => {
  const doc = (o: Partial<LibraryRow>): SearchDoc => ({ row: lr('g', { name: 'Build', ...o }), modules: [], sourceText: '' });
  const who = (v: string): string | null => (v === 'alice' ? 'char:12' : v === 'alice smith' ? 'char:13' : null);
  test('a character name resolves to its key; an unknown name matches nothing; the key is exact', () => {
    const d = doc({ root: 'characters', ownerKey: 'char:12' });
    assert.equal(matchDoc(d, tokenise('owner:Alice')), 0, 'without a resolver the name matches no key');
    assert.ok(matchDoc(d, tokenise('owner:Alice'), who) > 0);
    assert.ok(matchDoc(doc({ root: 'characters', ownerKey: 'char:13' }), tokenise('owner:Alice Smith'), who) > 0);
    assert.equal(matchDoc(d, tokenise('owner:Bob'), who), 0);
    assert.equal(matchDoc(doc({ root: 'characters', ownerKey: 'char:123' }), tokenise('owner:Alice'), who), 0, 'char:12 is not char:123');
    assert.ok(matchDoc(doc({ root: 'alliance', ownerKey: 'coll:c1' }), tokenise('owner:alliance'), who) > 0, 'a root name stays a root');
  });
  test('Opus review of the fit manager package, Minor 3: a character named like a root plus a word resolves whole; owner:local stays the root', async () => {
    const hero = (v: string): string | null => (v === 'local hero' ? 'char:7' : null);
    assert.ok(matchDoc(doc({ root: 'characters', ownerKey: 'char:7' }), tokenise('owner:Local Hero'), hero) > 0);
    assert.ok(matchDoc(doc({ root: 'local', ownerKey: 'local' }), tokenise('owner:local'), hero) > 0, 'the root name is still the root');
    assert.equal(matchDoc(doc({ root: 'characters', ownerKey: 'char:7' }), tokenise('owner:local'), hero), 0);
    const seen: Array<{ owner?: string; words: string[] }> = [];
    const store = { index: { async query(q: ParsedQuery) { seen.push({ ...(q.owner ? { owner: q.owner } : {}), words: q.words }); return []; }, async rebuild() {} } };
    const session = createSearchSession({ store, resolveOwner: hero });
    await session.type('owner:Local Hero'); await session.type('owner:local nano');
    assert.deepEqual(seen, [{ owner: 'char:7', words: [] }, { owner: 'local', words: ['nano'] }]);
  });
  test('the session hands the index the resolved key', async () => {
    const seen: Array<string | undefined> = [];
    const store = { index: { async query(q: ParsedQuery) { seen.push(q.owner); return []; }, async rebuild() {} } };
    const session = createSearchSession({ store, resolveOwner: who });
    await session.type('owner:Alice'); await session.type('owner:Bob'); await session.type('owner:alliance');
    assert.deepEqual(seen, ['char:12', 'bob', 'alliance']);
  });
});

describe('search session (5.1)', () => {
  function rig(opts: { localHits?: SearchHit[]; enabled?: boolean } = {}) {
    const localCalls: Array<{ q: ParsedQuery; limit: number }> = [];
    const communityCalls: ParsedQuery[] = [];
    let release: ((h: SearchHit[]) => void) | undefined;
    const store = { index: { async query(q: ParsedQuery, limit: number) { localCalls.push({ q, limit }); return opts.localHits ?? []; }, async rebuild() {} } };
    const community = (q: ParsedQuery) => { communityCalls.push(q); return new Promise<SearchHit[]>((res) => { release = res; }); };
    const session = createSearchSession({ store, community, communityEnabled: () => opts.enabled ?? true });
    return { session, localCalls, communityCalls, finish: (h: SearchHit[]) => release!(h) };
  }
  const tick = () => new Promise<void>((r) => setImmediate(r));

  test('7: refresh() asks the index again with the same query: rows that disappeared go, new matches come, community rows and the state stay; idle stays idle', async () => {
    let hits: SearchHit[] = [hit(lr('a', { hullName: 'Gila' }), 2), hit(lr('b', { hullName: 'Gila' }), 2)];
    const calls: ParsedQuery[] = [];
    const store = { index: { async query(q: ParsedQuery) { calls.push(q); return hits; }, async rebuild() {} } };
    const session = createSearchSession({ store, community: async () => [hit(com(1), 7)], communityEnabled: () => true });
    await session.refresh(); assert.equal(calls.length, 0, 'idle: nothing asked'); assert.equal(session.view().state, 'idle');
    await session.type('gila'); await session.submit();
    hits = [hit(lr('b', { hullName: 'Gila' }), 2), hit(lr('c', { hullName: 'Gila' }), 2)];
    await session.refresh();
    const v = session.view();
    assert.equal(calls.length, 2); assert.deepEqual(calls[1], calls[0]);
    assert.equal(v.state, 'results');
    assert.deepEqual(v.groups.find((g) => g.root === 'local')!.items.map((i) => i.row.id), ['b', 'c']);
    assert.equal(v.groups.some((g) => g.root === 'community'), true, 'the community results stay');
  });
  test('7: refresh() drops its answer when the user typed meanwhile', async () => {
    const waits: Array<(h: SearchHit[]) => void> = [];
    const store = { index: { query(): Promise<SearchHit[]> { return new Promise((r) => { waits.push(r); }); }, async rebuild() {} } };
    const session = createSearchSession({ store });
    const t0 = session.type('gila'); await tick(); waits[0]!([hit(lr('a', { hullName: 'Gila' }), 2)]); await t0;
    const p = session.refresh(); await tick();
    const q = session.type('rifter'); await tick();
    waits[1]!([hit(lr('stale', { hullName: 'Gila' }), 2)]); await p;
    waits[2]!([hit(lr('fresh', { hullName: 'Rifter' }), 2)]); await q;
    assert.deepEqual(session.view().groups.flatMap((g) => g.items.map((i) => i.row.id)), ['fresh']);
  });

  test('empty input is idle and asks nothing', async () => {
    const r = rig(); await r.session.type('   ');
    assert.equal(r.session.view().state, 'idle'); assert.equal(r.localCalls.length, 0);
  });

  test('typing shows local results at once, parsed, with the SR-1 row; community is not called', async () => {
    const r = rig({ localHits: [hit(lr('a', { hullName: 'Gila' }), 2)] });
    await r.session.type('gila tag:pve');
    const v = r.session.view();
    assert.equal(v.state, 'local');
    assert.equal(r.localCalls.length, 1); assert.deepEqual(r.localCalls[0]!.q, { words: ['gila'], tag: 'pve' }); assert.ok(r.localCalls[0]!.limit > 0);
    assert.equal(r.communityCalls.length, 0);
    assert.deepEqual(v.groups.map((g) => g.root), ['local']);
    assert.equal(v.communityPrompt, "Search community fits for 'gila tag:pve'");
  });

  test('fits: is parsed and reported as not applied; it never reaches the community call', async () => {
    const r = rig();
    await r.session.type('gila fits:Alice');
    assert.deepEqual(r.session.view().notApplied, ['fits']);
    assert.equal(r.session.view().query.fits, 'alice');
    const p = r.session.submit(); await tick();
    assert.equal(r.communityCalls.length, 1);
    assert.ok(!('fits' in r.communityCalls[0]!), 'no character name in a community argument');
    r.finish([]); await p;
    assert.deepEqual(rig().session.view().notApplied, []);
  });

  test('Enter starts the community search: SR-2 while it runs with the local results kept; then the merged result', async () => {
    const r = rig({ localHits: [hit(lr('a'), 2)] });
    await r.session.type('gila');
    const p = r.session.submit(); await tick();
    let v = r.session.view();
    assert.equal(v.state, 'searching'); assert.equal(v.notice, 'Searching community fits…');
    assert.equal(v.communityPrompt, null);
    assert.deepEqual(v.groups.map((g) => g.root), ['local'], 'local results stay on screen');
    r.finish([hit(com(1), 7)]); await p;
    v = r.session.view();
    assert.equal(v.state, 'results'); assert.equal(v.notice, null);
    assert.deepEqual(v.groups.map((g) => g.root), ['community', 'local']);
    assert.equal(v.groups[0]!.items[0]!.badge.text, 'EVE Workbench');
  });

  test('a community copy of a design already in the community group collapses with it (SR-9)', async () => {
    const r = rig({ localHits: [hit(com(1, { designKey: 'dk' }), 2)] });
    await r.session.type('gila');
    const p = r.session.submit(); await tick(); r.finish([hit(com(2, { designKey: 'dk' }), 6)]); await p;
    const items = r.session.view().groups.find((g) => g.root === 'community')!.items;
    assert.equal(items.length, 1); assert.equal(items[0]!.copies, 2); assert.equal(items[0]!.copiesText, '2 copies');
  });

  test('typing again goes back to local results and drops the community hits', async () => {
    const r = rig({ localHits: [hit(lr('a'), 2)] });
    await r.session.type('gila');
    const p = r.session.submit(); await tick(); r.finish([hit(com(1), 7)]); await p;
    await r.session.type('gil');
    const v = r.session.view();
    assert.equal(v.state, 'local'); assert.deepEqual(v.groups.map((g) => g.root), ['local']);
  });

  test('nothing anywhere gives SR-3 with the places searched', async () => {
    const r = rig();
    await r.session.type('zzz');
    const p = r.session.submit(); await tick(); r.finish([]); await p;
    assert.equal(r.session.view().notice, 'Nothing found in Local and Community.');
  });

  test('community search off in Settings: Enter does not call it and SR-12 shows', async () => {
    const r = rig({ enabled: false, localHits: [hit(lr('a'), 1)] });
    await r.session.type('gila');
    assert.equal(r.session.view().communityPrompt, null);
    await r.session.submit();
    assert.equal(r.communityCalls.length, 0);
    assert.equal(r.session.view().notice, t('fm.sr.12'));
    assert.equal(r.session.view().groups.length, 1);
  });
});

describe('L3 review #18: an unquoted multi-word filter value stays one value', () => {
  test('fits: and owner: take the words up to the next filter; free words after a root-name owner stay free', () => {
    assert.deepEqual(tokenise('fits:Alice Smith'), { words: [], fits: 'alice smith' });
    assert.deepEqual(tokenise('fits: Alice Smith nano'), { words: [], fits: 'alice smith nano' });
    assert.deepEqual(tokenise('fits:Alice Smith ship:Gila nano'), { words: ['nano'], fits: 'alice smith', ship: 'gila' });
    assert.deepEqual(tokenise('nano fits:Alice Smith tag:pve'), { words: ['nano'], fits: 'alice smith', tag: 'pve' });
    assert.deepEqual(tokenise('owner:Alice Smith'), { words: [], owner: 'alice smith' });
    assert.deepEqual(tokenise('owner:alliance'), { words: [], owner: 'alliance' });
    assert.deepEqual(tokenise('nano owner:"Alice Smith"'), { words: ['nano'], owner: 'alice smith' });
    assert.deepEqual(tokenise('ship:Gila nano'), { words: ['nano'], ship: 'gila' });
  });
  test('the community function gets no part of a typed `fits:<name>` or `owner:<name>` (the live schema may carry q; the fake drops it, so the query itself is checked)', async () => {
    const seen: ParsedQuery[] = [];
    const store = { index: { async query() { return []; }, async rebuild() {} } };
    const session = createSearchSession({ store, community: async (q) => { seen.push(q); return []; } });
    for (const input of ['fits:Fixture Pilot A', 'fits:Fixture Pilot A gila', 'owner:Fixture Pilot B', 'owner:"Fixture Pilot B" gila']) { await session.type(input); await session.submit(); }
    assert.deepEqual(seen.map((q) => q.words), [[], [], [], []]);   // the words after a naming filter belong to its value
    for (const q of seen) { assert.ok(!('fits' in q)); assert.doesNotMatch(JSON.stringify({ ...q, owner: undefined }).toLowerCase(), /pilot|fixture/); }
  });
  test('the community call of a typed `fits:<character name>` carries no part of the name (data API recorder)', async () => {
    const x = await fmRig({ esi: 'none' });
    try {
      x.dataapi.script('get_fits', daOk({ ok: true, tool: 'get_fits', text: '', data: { total: 0, fits: [] }, attribution: [] } as never));
      for (const q of ['fits:Fixture Pilot A', 'fits:Fixture Pilot A gila', 'owner:Fixture Pilot B']) {
        await x.app.searchType(q); await x.settle(); await x.app.searchSubmit(); await x.settle(); await x.clock.advance(120_000);
      }
      const calls = x.rec.of('dataapi', 'call');
      for (const c of calls) assert.doesNotMatch(JSON.stringify(c.args).toLowerCase(), /fixture|pilot|smith/);
    } finally { x.done(); }
  });
});

describe('L3 round 2 E3: a character name never reaches the data API', () => {
  const inputs: Array<[string, ParsedQuery]> = [
    ['owner:Local Hero', { words: [], owner: 'local hero' }],
    ['owner:Community Spirit', { words: [], owner: 'community spirit' }],
    ['owner:"Alice" Smith', { words: [], owner: 'alice smith' }],
    ['fits:"Alice"Smith', { words: [], fits: 'alicesmith' }],
    ['fits:"Alice" Smith', { words: [], fits: 'alice smith' }],
    ['nano owner:alliance', { words: ['nano'], owner: 'alliance' }],
  ];
  test('tokenise gives the whole value to owner: and fits:', () => {
    for (const [input, want] of inputs) assert.deepEqual(tokenise(input), want, input);
  });
  test('a root name is a root only as the whole value; the local index still gets root + words', () => {
    assert.deepEqual(localQuery(tokenise('owner:alliance nano')), { words: ['nano'], owner: 'alliance' });
    assert.deepEqual(localQuery(tokenise('owner:Local Hero')), { words: ['hero'], owner: 'local' });
    assert.deepEqual(localQuery(tokenise('owner:alliance')), { words: [], owner: 'alliance' });
  });
  test('the community call receives no part of the name, and no free word', async () => {
    const seen: ParsedQuery[] = [];
    const store = { index: { async query() { return []; }, async rebuild() {} } };
    const session = createSearchSession({ store, community: async (q) => { seen.push(q); return []; } });
    for (const [input] of inputs.slice(0, 5)) { await session.type(input); await session.submit(); }
    for (const q of seen) { assert.deepEqual(q.words, []); assert.ok(!('fits' in q)); }
    assert.deepEqual(seen.map((q) => q.owner), ['local hero', 'community spirit', 'alice smith', undefined, undefined]);
  });
  test('the data API recorder sees no part of the names', async () => {
    const x = await fmRig({ esi: 'none' });
    try {
      x.dataapi.script('get_fits', daOk({ ok: true, tool: 'get_fits', text: '', data: { total: 0, fits: [] }, attribution: [] } as never));
      for (const [q] of inputs.slice(0, 5)) { await x.app.searchType(q); await x.settle(); await x.app.searchSubmit(); await x.settle(); await x.clock.advance(120_000); }
      for (const c of x.rec.of('dataapi', 'call')) assert.doesNotMatch(JSON.stringify(c.args).toLowerCase(), /hero|spirit|alice|smith|local|community/);
    } finally { x.done(); }
  });
});

describe('L3 review #8: owner: through the real stand-in index', () => {
  test('owner:<root> and owner:<ownerKey part> find rows through the search session', async () => {
    const store = await makeIdbStore();
    const a = esiEntry(90000001, 7, { name: 'Needle E' }); const c = collectionEntry('c1', 1, { name: 'Needle C', root: 'alliance', ownerKey: 'coll:c1' });
    const k = collectionEntry('c2', 1, { name: 'Needle K', root: 'corporation', ownerKey: 'coll:c2' });
    const m = communityEntry('cf-1', { name: 'Needle M' }); const l = localEntry('Needle L');
    await store.put([c, k, m, l]);
    await store.replaceCharacterList(90000001, [{ row: a.row, body: a.body as never }], '2026-11-04T12:00:00.000Z');
    const session = createSearchSession({ store });
    const find = async (q: string): Promise<string[]> => { await session.type(q); return session.view().groups.flatMap((g) => g.items.map((i) => i.row.name)).sort(); };
    assert.deepEqual(await find('owner:alliance needle'), ['Needle C']);
    assert.deepEqual(await find('owner:corporation needle'), ['Needle K']);
    assert.deepEqual(await find('owner:characters needle'), ['Needle E']);
    assert.deepEqual(await find('owner:community needle'), ['Needle M']);
    assert.deepEqual(await find('owner:local needle'), ['Needle L']);
    assert.deepEqual(await find('owner:char:90000001'), ['Needle E']);
    assert.deepEqual(await find('owner:coll:c2'), ['Needle K']);
    assert.deepEqual(await find('owner:nobody needle'), []);
  });
});

// ------------------------------------------------------------------------------------------------ fits:<name>

describe('fits:<character> applies locally to local and community results (SR-10, 24.1)', () => {
  const calls: Array<{ name: string; ids: string[] }> = [];
  type Answer = Set<string> | { pass: Set<string>; unchecked: number } | null;
  function rig(fits: (name: string, rows: LibraryRow[]) => Promise<Answer>, localHits: SearchHit[], remote: SearchHit[] = []) {
    const communityCalls: ParsedQuery[] = [];
    const store = { index: { async query() { return localHits; }, async rebuild() {} } };
    const session = createSearchSession({
      store, community: async (q) => { communityCalls.push(q); return remote; }, communityEnabled: () => true,
      fits: async (name, rows) => { calls.push({ name, ids: rows.map((r) => r.id) }); const a = await fits(name, rows); return a instanceof Set ? { pass: a, unchecked: 0 } : a; },
    });
    return { session, communityCalls };
  }
  const ids = (s: ReturnType<typeof createSearchSession>) => s.view().groups.flatMap((g) => g.items.flatMap((i) => i.members.map((m) => m.id))).sort();

  test('local results keep only the fits the character can fly; fits: is applied, not reported', async () => {
    calls.length = 0;
    const a = lr('a', { designKey: 'ka' }); const b = lr('b', { designKey: 'kb' }); const c = lr('c', { designKey: 'kc' });
    const r = rig(async () => new Set(['a', 'c']), [hit(a), hit(b), hit(c)]);
    await r.session.type('fits:Fixture Pilot A');
    assert.deepEqual(ids(r.session), ['a', 'c']);
    assert.deepEqual(r.session.view().notApplied, []);
    assert.deepEqual(calls, [{ name: 'fixture pilot a', ids: ['a', 'b', 'c'] }], 'the filter gets the lower-cased value and every local row once');
  });

  test('community results are filtered after they arrive, from the same filter; the name never reaches the community call', async () => {
    const a = lr('a', { designKey: 'ka' }); const x = com(1, { designKey: 'kx' }); const y = com(2, { designKey: 'ky' });
    const r = rig(async (_n, rows) => new Set(rows.filter((q) => q.id !== 'com-2' && q.id !== 'b').map((q) => q.id)), [hit(a), hit(lr('b', { designKey: 'kb' }))], [hit(x), hit(y)]);
    await r.session.type('nano fits:Fixture Pilot A'); await r.session.submit();
    assert.deepEqual(ids(r.session), ['a', 'com-1']);
    assert.equal(r.communityCalls.length, 1); assert.ok(!('fits' in r.communityCalls[0]!));
    assert.doesNotMatch(JSON.stringify(r.communityCalls).toLowerCase(), /fixture|pilot/);
  });

  test('a filter that cannot answer (unknown character, skills not read, engine down) leaves the results as they are and keeps the not applied note', async () => {
    const a = lr('a', { designKey: 'ka' }); const b = lr('b', { designKey: 'kb' });
    const r = rig(async () => null, [hit(a), hit(b)]);
    await r.session.type('fits:Nobody');
    assert.deepEqual(ids(r.session), ['a', 'b']);
    assert.deepEqual(r.session.view().notApplied, ['fits']);
  });

  // Count line of fits:<name>: "{n} results could not be checked and are not shown." / "1 result could not be checked and is not shown."
  test('rows the filter could not check: 0 shows no line, 1 the singular, n the plural; the count adds up over local and community', async () => {
    const a = lr('a', { designKey: 'ka' }); const b = lr('b', { designKey: 'kb' });
    const zero = rig(async () => ({ pass: new Set(['a', 'b']), unchecked: 0 }), [hit(a), hit(b)]);
    await zero.session.type('fits:Fixture Pilot A');
    assert.equal(zero.session.view().unchecked, 0); assert.equal(zero.session.view().uncheckedText, null);
    const one = rig(async () => ({ pass: new Set(['a']), unchecked: 1 }), [hit(a), hit(b)]);
    await one.session.type('fits:Fixture Pilot A');
    assert.equal(one.session.view().unchecked, 1); assert.equal(one.session.view().uncheckedText, '1 result could not be checked and is not shown.');
    const three = rig(async (_n, rows) => ({ pass: new Set<string>(), unchecked: rows[0]!.root === 'community' ? 1 : 2 }), [hit(a)], [hit(com(1, { designKey: 'kx' }))]);
    await three.session.type('nano fits:Fixture Pilot A'); await three.session.submit();
    assert.equal(three.session.view().unchecked, 3); assert.equal(three.session.view().uncheckedText, '3 results could not be checked and are not shown.');
    await three.session.type('nano fits:Fixture Pilot A');
    assert.equal(three.session.view().unchecked, 2, 'a new query starts the count again (the community step is gone)');
  });

  test('a hidden row counts once: the same row in the local and the community pass is one, a row that is shown is none, true and false rows are none', async () => {
    const a = lr('a', { designKey: 'ka' }); const b = lr('b', { designKey: 'kb' }); const c = lr('c', { designKey: 'kc' }); const d = lr('d', { designKey: 'kd' });
    // a: true, b: false (cannot fly), c: unchecked, d: unchecked; the community call answers a, c, d again
    const answer = async (_n: string, rows: LibraryRow[]) => {
      const unchecked = new Set(rows.map((r) => r.id).filter((id) => id === 'c' || id === 'd'));
      return { pass: new Set(rows.map((r) => r.id).filter((id) => id === 'a')), unchecked: unchecked.size, uncheckedIds: unchecked };
    };
    const r = rig(answer as never, [hit(a), hit(b), hit(c), hit(d)], [hit(a), hit(c), hit(d)]);
    await r.session.type('nano fits:Fixture Pilot A');
    assert.equal(r.session.view().unchecked, 2);
    await r.session.submit();
    assert.deepEqual(ids(r.session), ['a']);
    assert.equal(r.session.view().unchecked, 2, 'c and d are hidden in both passes: counted once each, not four');
    assert.equal(r.session.view().uncheckedText, '2 results could not be checked and are not shown.');
  });

  test('the unfiltered fallback keeps the not applied note and shows no count line', async () => {
    const r = rig(async () => null, [hit(lr('a', { designKey: 'ka' }))]);
    await r.session.type('fits:Nobody');
    assert.deepEqual(r.session.view().notApplied, ['fits']);
    assert.equal(r.session.view().unchecked, 0); assert.equal(r.session.view().uncheckedText, null);
  });

  test('a query without fits: never calls the filter; a filter that throws counts as unable', async () => {
    calls.length = 0;
    const a = lr('a', { designKey: 'ka' });
    const r = rig(async () => new Set(), [hit(a)]);
    await r.session.type('gila'); assert.equal(calls.length, 0); assert.deepEqual(ids(r.session), ['a']);
    const boom = rig(async () => { throw new Error('engine'); }, [hit(a)]);
    await boom.session.type('fits:x'); assert.deepEqual(ids(boom.session), ['a']); assert.deepEqual(boom.session.view().notApplied, ['fits']);
  });

  test('a newer query wins over a filter still running', async () => {
    const a = lr('a', { designKey: 'ka' });
    let release!: (s: Set<string>) => void;
    const r = rig((n) => (n === 'slow' ? new Promise<Set<string>>((res) => { release = res; }) : Promise.resolve(new Set(['a']))), [hit(a)]);
    const first = r.session.type('fits:slow');
    await new Promise<void>((res) => setImmediate(res));             // the slow filter is running
    await r.session.type('fits:fast');
    release(new Set());
    await first;
    assert.deepEqual(ids(r.session), ['a'], 'the stale answer (empty) was dropped');
  });
});
