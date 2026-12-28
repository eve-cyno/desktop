// The Blueprints tab on the store (the frames of board-m4-blueprints): the rows of characters and corporations, kinds and values, places through
// containers and corporation divisions, the asset-row fallback of a character without the scope, the corporation states `No role` and `No permission`, the scope, the
// CSV, the kept filter, and `Allow blueprint details` / `Turn on` going through `characters.open({ characterId })` (never a re-authorisation).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBusinessPage, blueprintPlace, corpBlueprintNotes, type BusinessPage } from '../src/pages/business-page.js';
import { makeDom, byClass, elements, type FakeNode } from './fakes/dom.js';
import { textsOf } from './helpers/boards.js';
import { CORP_A, CORP_B, MEMBER_A, MEMBER_B, READER_A, STANDBY_A, rig, type Rig } from './helpers/corp-rig.js';
import { serializeFilter } from '../src/logic/ownerref.js';
import { filterKey, liveFilterRef, liveFilterStatements } from '../src/store/ownerref.js';
import type { FilterSpec } from '../src/logic/filter.js';
import { T } from './fixtures/packs.js';
import { S55, S56 } from '../src/strings.js';
import { BLUEPRINTS_CSV_HEADER } from '../src/logic/business-csv.js';
import { blueprintChainQuery } from '../src/store/queries-blueprints.js';

interface Scope { members: number[] | null; corp: number | null }
const BP = T.drakeBpc;
async function page(r: Rig, scope: Scope = { members: null, corp: null }) {
  const dom = makeDom();
  const root = dom.doc.createElement('div') as unknown as FakeNode; root.setAttribute('class', 'as');
  const main = dom.doc.createElement('div') as unknown as FakeNode; main.setAttribute('class', 'as-main'); main.setAttribute('role', 'tabpanel');
  root.appendChild(main); dom.root.appendChild(root);
  const p = createBusinessPage({ host: r.h, store: r.store, doc: dom.doc, shell: { main, root, announcer: { polite: () => undefined, region: null } } as never, events: r.engine.events, scope: { members: () => scope.members, corp: () => scope.corp } as never });
  const flush = async (): Promise<void> => { await r.h.clock.advance(200); for (let i = 0; i < 40; i++) await new Promise((res) => setImmediate(res)); };
  return { page: p, main, flush, dom };
}
type X = Awaited<ReturnType<typeof page>>;
const bp = (r: Rig, o: { owner: number; kind?: 'char' | 'corp'; holder?: number; item: number; type?: number; loc: number; flag?: string; q: number; me?: number; te?: number; runs?: number }): void => {
  r.h.db.raw.prepare('INSERT INTO blueprint (owner_char_id, holder_kind, holder_id, item_id, type_id, location_id, location_flag, quantity, me, te, runs) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(o.owner, o.kind ?? 'char', o.holder ?? o.owner, o.item, o.type ?? BP, o.loc, o.flag ?? 'Hangar', o.q, o.me ?? 10, o.te ?? 20, o.runs ?? -1);
};
/** A sync_state row of `kind` for (owner, subject) by copying the columns of the owner's `jobs` row. */
const state = (r: Rig, owner: number, kind: string, subject: number, patch: Record<string, string | number | null> = {}): void => {
  const cols = (r.h.db.raw.prepare('PRAGMA table_info(sync_state)').all() as { name: string }[]).map((c) => c.name);
  const src = (r.h.db.raw.prepare("SELECT * FROM sync_state WHERE owner_char_id = ? AND kind = 'jobs' LIMIT 1").get(owner) ?? r.h.db.raw.prepare("SELECT * FROM sync_state WHERE kind = 'jobs' LIMIT 1").get()) as Record<string, string | number | null>;
  const row: Record<string, string | number | null> = { ...src, owner_char_id: owner, kind, subject_id: subject, state: 'ok', next_due_at: r.h.clock.now(), fails: 0, last_ok_at: r.h.clock.now(), error_code: null, ...patch };
  r.h.db.raw.prepare(`INSERT OR REPLACE INTO sync_state (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => row[c] ?? null));
};
const price = (r: Rig, type: number, avg: number): void => {
  r.h.db.raw.prepare('UPDATE price_book SET fetched_at = ?, data_as_of = ? WHERE id = 1').run(r.h.clock.now(), r.h.clock.now());
  r.h.db.raw.prepare('INSERT OR REPLACE INTO price (type_id, average, adjusted) VALUES (?, ?, ?)').run(type, avg, avg);
};
const rowsOf = (m: FakeNode): string[][] => byClass(m, 'as-row').filter((x) => x.getAttribute('class') === 'as-row').map((x) => byClass(x, 'as-cell').map((c) => textsOf(c).join('')));
const COLS = { name: 0, kind: 1, me: 2, te: 3, runs: 4, owner: 5, place: 6, value: 7 };
const count = (m: FakeNode): string => byClass(m, 'as-count')[0]?.textContent ?? '';
const button = (m: FakeNode, text: string): FakeNode | undefined => elements(m).find((n) => n.tagName === 'button' && n.textContent === text);

test('a world with blueprints: personal and corporation rows, kinds, ME TE runs, owner, place and value', async () => {
  const r = await rig();
  price(r, BP, 1_000_000);
  bp(r, { owner: READER_A, item: 1, loc: 60003760, q: -1, me: 10, te: 20 });
  bp(r, { owner: READER_A, item: 2, loc: 60003760, q: -2, me: 9, te: 18, runs: 12 });
  bp(r, { owner: READER_A, item: 3, loc: 60003760, q: 3, me: 0, te: 0 });
  bp(r, { owner: READER_A, kind: 'corp', holder: CORP_A, item: 4, loc: 1_000_004, flag: 'Unlocked', q: -1, me: 2, te: 4 });
  state(r, READER_A, 'blueprints', READER_A);
  state(r, READER_A, 'corp_blueprints', CORP_A);
  const x = await page(r);
  x.page.show('blueprints'); await x.flush();
  assert.equal(count(x.main), '4 blueprints');
  const rows = rowsOf(x.main);
  assert.equal(rows.length, 4);
  const kinds = rows.map((c) => c[COLS.kind]).sort();
  assert.deepEqual(kinds, ['3 originals', 'Copy', 'Original', 'Original']);
  const copy = rows.find((c) => c[COLS.kind] === 'Copy')!;
  assert.deepEqual([copy[COLS.me], copy[COLS.te], copy[COLS.runs]], ['9', '18', '12']);
  assert.equal(copy[COLS.value], '~0est.', 'a copy is valued at 0 ISK, estimated');
  const stack = rows.find((c) => c[COLS.kind] === '3 originals')!;
  assert.equal(stack[COLS.value], '3.0 M', 'a stack counts every original');
  const original = rows.find((c) => c[COLS.kind] === 'Original' && c[COLS.owner] === `Test Pilot ${READER_A}`)!;
  assert.equal(original[COLS.runs], '–', 'an original has no runs');
  assert.equal(original[COLS.value], '1.0 M');
  const corp = rows.find((c) => c[COLS.owner] === 'Corp: Testcorp Alpha')!;
  assert.match(corp[COLS.place]!, /Ammo › Alpha Spare Parts$/, corp[COLS.place]); // division 2 carries its custom hangar name
  assert.match(textsOf(byClass(x.main, 'as-foot')[0]!).join('|'), /^Value:\|5\.0 M\|/, 'the foot sums the rows shown: 1 M + 0 + 3 M + 1 M');
  x.page.stop();
});

test('the foot: 5 M ISK and the title holds the full figure', async () => {
  const r = await rig();
  price(r, BP, 1_000_000);
  bp(r, { owner: READER_A, item: 1, loc: 60003760, q: -1 });
  bp(r, { owner: READER_A, item: 3, loc: 60003760, q: 3 });
  bp(r, { owner: READER_A, item: 2, loc: 60003760, q: -2, runs: 4 });
  state(r, READER_A, 'blueprints', READER_A);
  const x = await page(r);
  x.page.show('blueprints'); await x.flush();
  const foot = byClass(x.main, 'as-foot')[0]!;
  assert.deepEqual(elements(foot).filter((n) => n.getAttribute('title')).map((n) => n.getAttribute('title')), ['4,000,000 ISK']);
  assert.equal(byClass(foot, 'as-note')[0]!.textContent, S55.note);
  x.page.stop();
});

test('scope: a scope of characters shows no corporation row; a corporation scope shows only that corporation', async () => {
  const r = await rig();
  bp(r, { owner: READER_A, item: 1, loc: 60003760, q: -1 });
  bp(r, { owner: READER_A, kind: 'corp', holder: CORP_A, item: 4, loc: 60003760, q: -1 });
  state(r, READER_A, 'blueprints', READER_A);
  state(r, READER_A, 'corp_blueprints', CORP_A);
  const chars = await page(r, { members: [READER_A], corp: null });
  chars.page.show('blueprints'); await chars.flush();
  assert.deepEqual(rowsOf(chars.main).map((c) => c[COLS.owner]), [`Test Pilot ${READER_A}`]);
  chars.page.stop();
  const one = await page(r, { members: [CORP_A], corp: CORP_A });
  one.page.show('blueprints'); await one.flush();
  assert.deepEqual(rowsOf(one.main).map((c) => c[COLS.owner]), ['Corp: Testcorp Alpha']);
  one.page.stop();
});

test('S56: a character without the blueprint scope shows its asset rows of blueprint types without ME, TE and runs; the banner and the action', async () => {
  const r = await rig();
  r.h.db.raw.prepare('INSERT INTO asset (owner_char_id, holder_kind, holder_id, item_id, type_id, quantity, location_id, location_type, location_flag, is_singleton, is_copy, parent_item_id, root_id, root_type, depth) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 1, ?, NULL, ?, ?, 0)')
    .run(MEMBER_A, 'char', MEMBER_A, 777, BP, 60003760, 'station', 'Hangar', 0, 60003760, 'station');
  r.h.db.raw.prepare('INSERT INTO asset (owner_char_id, holder_kind, holder_id, item_id, type_id, quantity, location_id, location_type, location_flag, is_singleton, is_copy, parent_item_id, root_id, root_type, depth) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 1, ?, NULL, ?, ?, 0)')
    .run(MEMBER_A, 'char', MEMBER_A, 778, BP, 60003760, 'station', 'Hangar', 1, 60003760, 'station');
  state(r, MEMBER_A, 'blueprints', MEMBER_A, { state: 'scope_missing', last_ok_at: null });
  const x = await page(r, { members: [MEMBER_A], corp: null });
  x.page.show('blueprints'); await x.flush();
  const rows = rowsOf(x.main);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((c) => c[COLS.kind]).sort(), ['Copy', 'Original']);
  assert.ok(rows.every((c) => c[COLS.me] === '–' && c[COLS.te] === '–' && c[COLS.runs] === '–'));
  assert.equal(elements(x.main).filter((n) => n.tagName === 'span' && n.getAttribute('title') === S56.dashTitle).length, 6);
  assert.equal(textsOf(byClass(x.main, 'as-banner')[0]!)[0], S56.banner(1, '1 character'));
  assert.equal(byClass(x.main, 'as-banner').length, 1);
  x.page.stop();
});

test('carry (c): Allow blueprint details goes through characters.open({ characterId }), one call, and never asks to re-authorise', async () => {
  const r = await rig();
  state(r, MEMBER_A, 'blueprints', MEMBER_A, { state: 'scope_missing', last_ok_at: null });
  state(r, MEMBER_B, 'blueprints', MEMBER_B, { state: 'scope_missing', last_ok_at: null });
  const x = await page(r, { members: [MEMBER_A], corp: null });
  x.page.show('blueprints'); await x.flush();
  const allow = button(x.main, S56.allow)!;
  assert.ok(allow);
  assert.equal(allow.getAttribute('aria-haspopup'), null, 'one character: no menu');
  allow.click();
  await x.flush();
  assert.deepEqual(r.h.characters.opened, [{ characterId: MEMBER_A }]);
  assert.ok(r.h.characters.opened.every((c) => !('reauth' in c)), 'reauth is absent');
  x.page.stop();
});

test('carry (c): with several characters the action opens a menu, one item per character, and the pick opens that character', async () => {
  const r = await rig();
  state(r, MEMBER_A, 'blueprints', MEMBER_A, { state: 'scope_missing', last_ok_at: null });
  state(r, MEMBER_B, 'blueprints', MEMBER_B, { state: 'scope_missing', last_ok_at: null });
  const x = await page(r, { members: [MEMBER_A, MEMBER_B], corp: null });
  x.page.show('blueprints'); await x.flush();
  assert.equal(textsOf(byClass(x.main, 'as-banner')[0]!)[0], S56.banner(2, '2 characters'));
  button(x.main, S56.allow)!.click();
  const items = byClass(x.main, 'as-menu')[0]!.childNodes as FakeNode[];
  assert.deepEqual(items.map((i) => i.textContent), [`Test Pilot ${MEMBER_A}…`, `Test Pilot ${MEMBER_B}…`]);
  items[1]!.click();
  await x.flush();
  assert.deepEqual(r.h.characters.opened, [{ characterId: MEMBER_B }]);
  x.page.stop();
});

test('S55: a corporation whose reader has no role shows No role; one whose reader lacks the scope shows No permission with Turn on for that reader', async () => {
  const r = await rig();
  bp(r, { owner: READER_A, item: 1, loc: 60003760, q: -1 });
  state(r, READER_A, 'blueprints', READER_A);
  state(r, READER_A, 'corp_blueprints', CORP_A, { state: 'scope_missing', last_ok_at: null });
  state(r, MEMBER_B, 'corp_blueprints', CORP_B, { state: 'no_role', last_ok_at: null });
  const x = await page(r);
  x.page.show('blueprints'); await x.flush();
  const list = byClass(x.main, 'as-bpn')[0]!;
  assert.deepEqual(textsOf(list).filter((t) => t !== ''), ['Corp: Testcorp Alpha', 'No permission', 'Turn on', 'Corp: Testcorp Beta', 'No role']);
  assert.equal(byClass(x.main, 'as-banner').length, 1, 'every corporation in scope is unreadable: the banner');
  assert.equal(textsOf(byClass(x.main, 'as-banner')[0]!)[0], S55.notRead('2 corporations'));
  assert.equal(elements(list).find((n) => n.getAttribute('title')?.startsWith('Corporation blueprints are not allowed yet'))!.getAttribute('title'), S55.noPermissionTitle(`Test Pilot ${READER_A}`));
  button(x.main, S55.turnOn)!.click();
  await x.flush();
  assert.deepEqual(r.h.characters.opened, [{ characterId: READER_A }]);
  x.page.stop();
});

test('corpBlueprintNotes: a corporation with an ok read has no line; No permission wins over No role; pending or errors give none', () => {
  const names = new Map([[1, 'Corp: A'], [2, 'Corp: B'], [3, 'Corp: C'], [4, 'Corp: D']]);
  const chars = new Map([[10, 'Ann'], [11, 'Bob']]);
  const rows = [
    { owner_char_id: 10, subject_id: 1, state: 'ok' }, { owner_char_id: 11, subject_id: 1, state: 'no_role' },
    { owner_char_id: 10, subject_id: 2, state: 'no_role' }, { owner_char_id: 11, subject_id: 2, state: 'scope_missing' },
    { owner_char_id: 10, subject_id: 3, state: 'no_role' }, { owner_char_id: 10, subject_id: 4, state: 'error' },
  ];
  assert.deepEqual(corpBlueprintNotes(rows, [1, 2, 3, 4], { names, chars }), [
    { name: 'Corp: B', state: 'no_permission', reader: 'Bob', readerId: 11 }, { name: 'Corp: C', state: 'no_role', reader: null, readerId: null },
  ]);
});

test('blueprintPlace: a container in a corporation office gives Division n then the container; a plain hangar is the station only', () => {
  const chain = new Map([
    ['1:5:100', { loc: 90, flag: 'CorpSAG2', type: 3296, name: 'Spare' }],
    ['1:5:90', { loc: 60003760, flag: 'OfficeFolder', type: 27, name: null }],
    ['1:5:101', { loc: 60003760, flag: 'Hangar', type: 3296, name: null }],
  ]);
  const row = (loc: number, flag: string) => ({ owner_char_id: 1, holder_id: 5, location_id: loc, location_flag: flag });
  assert.deepEqual(blueprintPlace(row(100, 'Unlocked'), { packs: null, chain }), { root: 60003760, steps: ['Division 2', 'Spare'] });
  assert.deepEqual(blueprintPlace(row(101, 'Unlocked'), { packs: null, chain }), { root: 60003760, steps: ['Unknown type 3296'] });
  assert.deepEqual(blueprintPlace(row(60003760, 'Hangar'), { packs: null, chain }), { root: 60003760, steps: [] });
});

test('kept filter: Kind is Copy shows 1 of n blueprints and the chip; the foot sums the rows shown', async () => {
  const r = await rig();
  price(r, BP, 1_000_000);
  bp(r, { owner: READER_A, item: 1, loc: 60003760, q: -1 });
  bp(r, { owner: READER_A, item: 2, loc: 60003760, q: -2, runs: 5 });
  bp(r, { owner: READER_A, item: 3, loc: 60003760, q: -1 });
  state(r, READER_A, 'blueprints', READER_A);
  const spec: FilterSpec = { all: [{ col: 'kind', cond: { type: 'text', op: 'is', value: 'Copy' } }] };
  const s = serializeFilter(spec, liveFilterRef('blueprints'));
  await r.store.write('test.filter', liveFilterStatements(filterKey('blueprints'), 'blueprints', s.json, s.refs));
  const x = await page(r);
  x.page.show('blueprints'); await x.flush();
  assert.equal(count(x.main), '1 of 3 blueprints');
  assert.deepEqual(byClass(x.main, 'as-chip').map((c) => c.textContent), ['Kind is Copy']);
  assert.equal(rowsOf(x.main).length, 1);
  assert.deepEqual(elements(byClass(x.main, 'as-foot')[0]!).filter((n) => n.getAttribute('title')).map((n) => n.getAttribute('title')), ['0 ISK']);
  x.page.stop();
});

test('CSV: the Blueprints header and one line per row shown, raw values (no figures formatted)', async () => {
  const r = await rig();
  price(r, BP, 1_000_000);
  bp(r, { owner: READER_A, item: 1, loc: 60003760, q: 3, me: 5, te: 6 });
  bp(r, { owner: READER_A, item: 2, loc: 60003760, q: -2, me: 1, te: 2, runs: 7 });
  state(r, READER_A, 'blueprints', READER_A);
  const x = await page(r);
  x.page.show('blueprints'); await x.flush();
  const ev = x.page.exportView()!;
  assert.ok(ev);
  const src = ev.source(false);
  assert.deepEqual(src.header, [...BLUEPRINTS_CSV_HEADER]);
  const out: unknown[][] = [];
  for await (const w of src.windows()) for (const row of w) out.push(row as unknown[]);
  assert.deepEqual(out.map((c) => c.slice(0, 6)), [['Drake Blueprint', 'original', 3, 5, 6, null], ['Drake Blueprint', 'copy', null, 1, 2, 7]]);
  assert.deepEqual(out.map((c) => c[8]), [3_000_000, 0]);
  x.page.stop();
});

test('a run of the blueprints kind that ended ok reads the tab again', async () => {
  const r = await rig();
  state(r, READER_A, 'blueprints', READER_A);
  const x = await page(r);
  x.page.show('blueprints'); await x.flush();
  assert.equal(rowsOf(x.main).length, 0);
  assert.deepEqual(textsOf(byClass(x.main, 'as-empty')[0]!), [S55.empty]);
  bp(r, { owner: READER_A, item: 1, loc: 60003760, q: -1 });
  (r.engine.events as unknown as { emit(e: unknown): void }).emit({ type: 'run-end', result: 'ok', job: { kind: 'blueprints', ownerCharId: READER_A, subjectId: READER_A } });
  await x.flush();
  assert.equal(rowsOf(x.main).length, 1);
  x.page.stop();
});

test('an owner the host no longer lists has no blueprint in the tab', async () => {
  const r = await rig();
  bp(r, { owner: READER_A, item: 1, loc: 60003760, q: -1 });
  bp(r, { owner: STANDBY_A, item: 2, loc: 60003760, q: -1 });
  state(r, READER_A, 'blueprints', READER_A); state(r, STANDBY_A, 'blueprints', STANDBY_A);
  const x = await page(r);
  x.page.show('blueprints'); await x.flush();
  assert.equal(rowsOf(x.main).length, 2);
  r.h.characters.set([{ id: READER_A, name: `Test Pilot ${READER_A}` }]);
  x.page.refresh(); await x.flush();
  assert.deepEqual(rowsOf(x.main).map((c) => c[COLS.owner]), [`Test Pilot ${READER_A}`]);
  x.page.stop();
});

const asset = (r: Rig, o: { owner: number; item: number; copy?: boolean; loc?: number; flag?: string; parent?: number | null }): void => {
  r.h.db.raw.prepare('INSERT INTO asset (owner_char_id, holder_kind, holder_id, item_id, type_id, quantity, location_id, location_type, location_flag, is_singleton, is_copy, parent_item_id, root_id, root_type, depth) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 1, ?, NULL, ?, ?, 0)')
    .run(o.owner, 'char', o.owner, o.item, BP, o.loc ?? 60003760, 'station', o.flag ?? 'Hangar', o.copy ? 1 : 0, o.loc ?? 60003760, 'station');
};

test('review 1: a copy is valued at its own custom price (variant copy), for a stored blueprint and for an asset-fallback copy', async () => {
  const r = await rig();
  price(r, BP, 1_000_000);
  r.h.db.raw.prepare("INSERT INTO custom_price VALUES (?, 'copy', 5000000, 1)").run(BP);
  bp(r, { owner: READER_A, item: 1, loc: 60003760, q: -2, runs: 5 });
  bp(r, { owner: READER_A, item: 2, loc: 60003760, q: -1 });
  asset(r, { owner: MEMBER_A, item: 777, copy: true });
  state(r, READER_A, 'blueprints', READER_A);
  state(r, MEMBER_A, 'blueprints', MEMBER_A, { state: 'scope_missing', last_ok_at: null });
  const x = await page(r, { members: [READER_A, MEMBER_A], corp: null });
  x.page.show('blueprints'); await x.flush();
  const rows = rowsOf(x.main);
  assert.deepEqual(rows.filter((c) => c[COLS.kind] === 'Copy').map((c) => c[COLS.value]), ['5.0 Mcustom', '5.0 Mcustom'], 'both copies at the custom price');
  assert.equal(rows.find((c) => c[COLS.kind] === 'Original')![COLS.value], '1.0 M', 'an original keeps the market price');
  x.page.stop();
});

test('review 3: after the scope goes (the runner deleted that character\'s rows) the tab shows the S56 asset fallback, the banner and Allow', async () => {
  const r = await rig();
  asset(r, { owner: MEMBER_A, item: 777 });
  bp(r, { owner: MEMBER_A, item: 777, loc: 60003760, q: -1, me: 10, te: 20 });
  state(r, MEMBER_A, 'blueprints', MEMBER_A);
  const x = await page(r, { members: [MEMBER_A], corp: null });
  x.page.show('blueprints'); await x.flush();
  assert.equal(rowsOf(x.main)[0]![COLS.me], '10');
  assert.equal(byClass(x.main, 'as-banner').length, 0);
  r.h.db.raw.prepare("DELETE FROM blueprint WHERE holder_kind = 'char' AND owner_char_id = ?").run(MEMBER_A);
  r.h.db.raw.prepare("UPDATE sync_state SET state = 'scope_missing', last_ok_at = NULL WHERE kind = 'blueprints' AND owner_char_id = ?").run(MEMBER_A);
  (r.engine.events as unknown as { emit(e: unknown): void }).emit({ type: 'run-end', result: 'failed', state: 'scope_missing', errorCode: null, job: { kind: 'blueprints', ownerCharId: MEMBER_A, subjectId: MEMBER_A } });
  await x.flush();
  assert.equal(rowsOf(x.main)[0]![COLS.me], '–', 'ME is not known any more');
  assert.equal(textsOf(byClass(x.main, 'as-banner')[0]!)[0], S56.banner(1, '1 character'));
  assert.ok(button(x.main, S56.allow));
  x.page.stop();
});

test('review 3b: a failed run-end flagged incomplete (state error, as the engine sends it) re-reads the open tab (BP-8 banner shows without another kind ending ok)', async () => {
  const r = await rig();
  bp(r, { owner: MEMBER_A, item: 778, loc: 60003760, q: -1, me: 10, te: 20 });
  state(r, MEMBER_A, 'blueprints', MEMBER_A);
  const x = await page(r, { members: [MEMBER_A], corp: null });
  x.page.show('blueprints'); await x.flush();
  assert.equal(byClass(x.main, 'as-banner').length, 0);
  r.h.db.raw.prepare("UPDATE sync_state SET state = 'incomplete', error_code = 'unavailable' WHERE kind = 'blueprints' AND owner_char_id = ?").run(MEMBER_A);
  (r.engine.events as unknown as { emit(e: unknown): void }).emit({ type: 'run-end', result: 'failed', state: 'error', errorCode: '503', incomplete: true, note: 'page 2 of 3', job: { kind: 'blueprints', ownerCharId: MEMBER_A, subjectId: MEMBER_A } });
  await x.flush();
  assert.ok(byClass(x.main, 'as-banner').length > 0, 'the partly-read banner is drawn');
  x.page.stop();
});

test('review minor: a corporation division with a custom hangar name shows it in the place', async () => {
  const r = await rig();
  r.h.db.raw.prepare("INSERT OR REPLACE INTO corp_division (owner_char_id, corporation_id, kind, division, name) VALUES (?, ?, 'hangar', 2, 'Spare hangar')").run(READER_A, CORP_A);
  bp(r, { owner: READER_A, kind: 'corp', holder: CORP_A, item: 4, loc: 1_000_004, flag: 'Unlocked', q: -1 });
  state(r, READER_A, 'corp_blueprints', CORP_A);
  const x = await page(r);
  x.page.show('blueprints'); await x.flush();
  const corp = rowsOf(x.main).find((c) => c[COLS.owner] === 'Corp: Testcorp Alpha')!;
  assert.match(corp[COLS.place]!, /Spare hangar › Alpha Spare Parts$/, corp[COLS.place]);
  x.page.stop();
});

test('review minor: the chain walks only the listed owners\' blueprints', async () => {
  const r = await rig();
  asset(r, { owner: READER_A, item: 90 });
  asset(r, { owner: STANDBY_A, item: 91 });
  bp(r, { owner: READER_A, item: 1, loc: 90, q: -1 });
  bp(r, { owner: STANDBY_A, item: 2, loc: 91, q: -1 });
  const all = (await r.store.all(blueprintChainQuery([READER_A, STANDBY_A]))).rows.map((c) => Number(c[2])).sort();
  assert.deepEqual(all, [90, 91]);
  const one = (await r.store.all(blueprintChainQuery([READER_A]))).rows.map((c) => Number(c[2]));
  assert.deepEqual(one, [90], 'the unlisted owner\'s container is not walked');
});
