// The pure status-line logic (statusline.ts): sync_state rows + clock -> the S36 lines, the S38 banner, the S39 chip note and the S37 rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statusModel, detailRows, type StatusRow, type StatusInput, type PriceRow, type StorageInput } from '../src/logic/statusline.js';
import * as T from '../src/strings.js';

const Z = Date.parse('2026-11-02T00:00:00Z');
const at = (hm: string): number => Date.parse(`2026-11-02T${hm}:00Z`);
const names = new Map([[1, 'Dask Morrow'], [2, 'Corva Lune'], [3, 'Jory Thane']]);
const NOW = at('14:40');

function row(o: Partial<StatusRow> & Pick<StatusRow, 'ownerCharId' | 'kind'>): StatusRow {
  return { subjectId: o.kind === 'structures' ? 0 : o.ownerCharId, state: 'ok', nextDueAt: at('15:20'), lastOkAt: at('14:20'), lastTryAt: at('14:20'), errorCode: null, errorNote: null, ...o };
}
const okAssets = (id: number, o: Partial<StatusRow> = {}) => row({ ownerCharId: id, kind: 'assets', ...o });
const price: PriceRow = { fetchedAt: NOW - 12 * 60_000, nextDueAt: NOW + 3_600_000, errorCode: null };
function input(rows: StatusRow[], o: Partial<StatusInput> = {}): StatusInput {
  return { rows, price, names, now: NOW, basis: 'local', timeZone: 'UTC', staleHours: 6, syncPaused: false, cycle: null, running: new Set(), upToDate: null, ...o };
}
const texts = (m: ReturnType<typeof statusModel>) => m.lines.map((l) => l.text);

test('synced: time of the last asset swap, character count, earliest next due; prices line below', () => {
  const m = statusModel(input([okAssets(1), okAssets(2, { lastOkAt: at('14:10'), nextDueAt: at('15:10') }), okAssets(3)]));
  assert.deepEqual(texts(m), [T.S36.synced('14:20', 3, '15:10'), T.S36.prices('12 min')]);
  assert.equal(m.banner, null);
  assert.equal(m.lines[0]!.details, false);
  assert.equal(m.lines[0]!.chip, null);
});

test('the UTC basis adds UTC to the times in the sentence and the tooltip names both bases', () => {
  const m = statusModel(input([okAssets(1)], { basis: 'utc', timeZone: 'Europe/Warsaw' }));
  assert.equal(m.lines[0]!.text, T.S36.synced('14:20 UTC', 1, '15:20 UTC'));
  assert.match(m.lines[0]!.text, /^Synced at 14:20 UTC · /);
  assert.match(m.lines[0]!.title ?? '', /2026-11-02 14:20 UTC · 2026-11-02 15:20 local/);
});

test('syncing wins over synced: done = finished + 1, the current character and page', () => {
  const m = statusModel(input([okAssets(1)], { cycle: { characters: 12, finished: 2, who: 'Aster Quill', page: 4, pages: 12 } }));
  assert.equal(m.lines[0]!.text, T.S36.syncing(3, 12, 'Aster Quill', 4, 12));
  assert.equal(m.lines[1]!.text, T.S36.prices('12 min'));
});

test('paused by the setting; Sync now with nothing new: up to date with the earliest next asset update', () => {
  assert.equal(statusModel(input([okAssets(1)], { syncPaused: true })).lines[0]!.text, T.S36.paused);
  const u = statusModel(input([okAssets(1)], { upToDate: { nextAssetDueAt: at('15:20') } }));
  assert.equal(u.lines[0]!.text, T.S36.upToDate('15:20'));
});

test('attention: reauth or scope_missing counts characters, Details on the line, banner with the oldest data time', () => {
  const m = statusModel(input([
    okAssets(1, { state: 'reauth', lastOkAt: at('09:12') }), row({ ownerCharId: 1, kind: 'asset_names', state: 'reauth', lastOkAt: at('09:30') }),
    okAssets(2, { state: 'scope_missing', lastOkAt: at('10:00') }), okAssets(3),
  ]));
  assert.equal(m.lines[0]!.text, T.S36.syncedAttention('14:20', 2));
  assert.equal(m.lines[0]!.details, true);
  assert.deepEqual(m.banner && m.banner.text, T.S38.banner(['Dask Morrow', 'Corva Lune'], '09:12'));
  assert.deepEqual(m.attention.map((a) => [a.ownerCharId, a.who]), [[1, 'Dask Morrow'], [2, 'Corva Lune']]);
});

test('a transient error is not attention; the banner needs a data time', () => {
  assert.equal(statusModel(input([okAssets(1, { state: 'error', errorCode: '502' })])).banner, null);
  const none = statusModel(input([okAssets(1, { state: 'reauth', lastOkAt: null }), okAssets(2)]));
  assert.equal(none.banner, null);
  assert.equal(none.lines[0]!.details, true);
});

test('incomplete chip: the note of S39 for a failed page, a changed list and a store failure', () => {
  const page = statusModel(input([okAssets(1, { state: 'incomplete', errorNote: 'page 7 of 12', lastOkAt: at('13:20'), nextDueAt: at('14:35') })]));
  assert.deepEqual(page.lines[0]!.chip, { text: T.S39.chip, note: T.S39.pageFailed(7, 12, '13:20', '14:35') });
  const changed = statusModel(input([okAssets(1, { state: 'incomplete', errorNote: 'changed', nextDueAt: at('14:31') })]));
  assert.equal(changed.lines[0]!.chip!.note, T.S39.changedWhileRead('14:31'));
  const store = statusModel(input([okAssets(1, { state: 'incomplete', errorNote: 'store', nextDueAt: at('14:25') })]));
  assert.equal(store.lines[0]!.chip!.note, T.S39.storeFailed('14:25'));
  const busy = statusModel(input([okAssets(1, { state: 'incomplete', errorNote: 'store', errorCode: 'busy', nextDueAt: at('14:25') })]));
  assert.equal(busy.lines[0]!.chip!.note, 'The local database was busy, so the last update is not saved yet. Assets tries again at 14:25.');
});

test('prices line: stale past the setting, absent without a book', () => {
  const stale = statusModel(input([okAssets(1)], { price: { ...price, fetchedAt: NOW - 7 * 3_600_000 } }));
  assert.equal(stale.lines[1]!.text, T.S36.pricesStale('7 h'));
  assert.equal(statusModel(input([okAssets(1)], { price: null })).lines.length, 1);
  // a book that was never fetched is the loading line, or the not-available line once the first fetch failed (S26)
  assert.equal(statusModel(input([okAssets(1)], { price: { fetchedAt: null, nextDueAt: NOW, errorCode: '503' } })).lines[1]!.text, T.S26.notAvailable);
});

test('nothing synced yet: no sync line', () => {
  const m = statusModel(input([okAssets(1, { state: 'never', lastOkAt: null })]));
  assert.deepEqual(texts(m), [T.S36.prices('12 min')]);
});

// ---- S37 rows ---------------------------------------------------------------------------------------------------------------------
const dr = (rows: StatusRow[], o: Partial<StatusInput> = {}) => detailRows(input(rows, o));
const find = (g: ReturnType<typeof detailRows>, who: string, data: string) => g.groups.find((x) => x.who === who)!.rows.find((r) => r.data === data)!;

test('details: a group per character with Assets, Names, Places, in character order; Prices last', () => {
  const g = dr([okAssets(2), row({ ownerCharId: 2, kind: 'asset_names' }), row({ ownerCharId: 2, kind: 'structures' }), okAssets(1)]);
  assert.deepEqual(g.groups.map((x) => x.who), ['Dask Morrow', 'Corva Lune']);
  assert.deepEqual(g.groups[1]!.rows.map((r) => r.data), ['Assets', 'Names', 'Places']);
  assert.equal(g.prices!.data, 'Prices');
});

test('details: state, tone, icon, times and Try again per persisted state', () => {
  const rows = [
    okAssets(1, { state: 'reauth', lastOkAt: at('09:12'), nextDueAt: at('14:27') }),
    okAssets(2, { state: 'incomplete', errorNote: 'page 7 of 12', lastOkAt: at('13:20'), nextDueAt: at('14:35') }),
    row({ ownerCharId: 2, kind: 'structures', state: 'scope_missing', lastOkAt: null, nextDueAt: at('14:30') }),
    row({ ownerCharId: 2, kind: 'asset_names', lastOkAt: at('13:21'), nextDueAt: at('15:21') }),
    okAssets(3, { state: 'error', errorCode: '502', nextDueAt: at('14:21') }),
  ];
  const g = dr(rows);
  const r1 = find(g, 'Dask Morrow', 'Assets');
  assert.deepEqual([r1.state, r1.tone, r1.icon, r1.last, r1.next, r1.note, r1.tryAgain], [T.S37.state.needsReauth, 'warn', 'key', '09:12', '–', T.S37.noteReauth('Dask Morrow'), false]);
  // a revoked sign-in is not helped by trying again: no Try again, no retry time, on every kind of the character
  for (const kind of ['asset_names', 'structures', 'wallet', 'orders'] as const) {
    const x = dr([okAssets(1), row({ ownerCharId: 1, kind, state: 'reauth', lastOkAt: at('09:12'), nextDueAt: at('14:27') })]).groups[0]!.rows.find((q) => q.job?.kind === kind)!;
    assert.deepEqual([x.state, x.tryAgain, x.next], [T.S37.state.needsReauth, false, '–'], kind);
  }
  const r2 = find(g, 'Corva Lune', 'Assets');
  assert.deepEqual([r2.state, r2.icon, r2.note], [T.S37.state.incomplete, 'alert', T.S39.pageFailed(7, 12, '13:20', '14:35')]);
  const r3 = find(g, 'Corva Lune', 'Places');
  assert.deepEqual([r3.state, r3.icon, r3.last, r3.note], [T.S37.state.notGranted, 'lock', '–', T.S37.notePlacesNotGranted('Corva Lune')]);
  const r4 = find(g, 'Corva Lune', 'Names');
  assert.deepEqual([r4.state, r4.tone, r4.icon, r4.next, r4.note, r4.tryAgain], [T.S37.state.current, 'ok', 'check', '–', '', false]);
  const r5 = find(g, 'Jory Thane', 'Assets');
  assert.deepEqual([r5.state, r5.tone, r5.icon, r5.note], [T.S37.state.error, 'bad', 'err', T.S37.noteEsiError(502)]);
});

test('details: error notes from the error code; running is Syncing, a due job in an open cycle is Waiting, never is Never synced', () => {
  const e = (code: string) => find(dr([okAssets(1, { state: 'error', errorCode: code })]), 'Dask Morrow', 'Assets').note;
  assert.equal(e('timeout'), T.S37.noteTimeout);
  assert.equal(e('unavailable'), T.S37.noteUnreachable);
  assert.equal(e('503'), T.S37.noteEsiError(503));
  const cyc = { characters: 2, finished: 0, who: 'Dask Morrow', page: 1, pages: 2 };
  const g = dr([okAssets(1, { lastOkAt: at('13:20') }), row({ ownerCharId: 1, kind: 'asset_names', lastOkAt: at('13:21'), nextDueAt: at('14:00') }),
    row({ ownerCharId: 1, kind: 'structures', state: 'never', lastOkAt: null, nextDueAt: at('14:21') })], { running: new Set(['1/assets/1']), cycle: cyc });
  const a = find(g, 'Dask Morrow', 'Assets');
  assert.deepEqual([a.state, a.tone, a.icon, a.next, a.tryAgain], [T.S37.state.syncing, 'own', 'sync', '–', false]);
  const n = find(g, 'Dask Morrow', 'Names');
  assert.deepEqual([n.state, n.icon, n.tone, n.tryAgain], [T.S37.state.waiting, 'clock', null, true]);
  const p = find(g, 'Dask Morrow', 'Places');
  assert.deepEqual([p.state, p.icon, p.last, p.next, p.tryAgain], [T.S37.state.neverSynced, 'minus', '–', '14:21', true]);
});

test('details: the UTC basis puts UTC in the column headers and the cells; the cell title holds both bases', () => {
  const g = dr([okAssets(1)], { basis: 'utc', timeZone: 'Europe/Warsaw' });
  assert.equal(g.lastHeader, 'Last update (UTC)');
  assert.equal(g.nextHeader, 'Next (UTC)');
  const r = find(g, 'Dask Morrow', 'Assets');
  assert.equal(r.last, '14:20');
  assert.equal(r.lastTitle, '2026-11-02 14:20 UTC · 2026-11-02 15:20 local');
});

test('details: a refused call is said in plain words (no raw code, no blame on ESI); the code stays in the title', () => {
  const noteOf = (state: Partial<StatusRow>) => find(dr([okAssets(1, { state: 'error', ...state })]), 'Dask Morrow', 'Assets');
  const a = noteOf({ errorCode: 'bad_params', errorNote: 'invalid ESI path' });
  assert.equal(a.note, 'EVE-Cyno sent a request ESI cannot accept.');
  assert.equal(a.noteTitle, 'bad_params: invalid ESI path');
  assert.equal(a.tryAgain, true);
  assert.equal(noteOf({ errorCode: 'bad_params' }).noteTitle, 'bad_params');
  const words: [string, string][] = [
    ['not_permitted', 'This plugin is not allowed to read that.'], ['not_found', 'The character is not known to EVE-Cyno.'],
    ['rate_limited', "EVE-Cyno is slowing this plugin's calls down."], ['bad_book', 'The price list from ESI could not be read.'],
    ['internal', 'EVE-Cyno failed internally.'], ['sidecar_down', 'EVE-Cyno could not complete the request.'],
  ];
  for (const [code, text] of words) {
    const n = noteOf({ errorCode: code, errorNote: 'x' });
    assert.equal(n.note, text, code);
    assert.ok(!new RegExp(`\\b${code}\\b`).test(n.note) && !/refused/i.test(n.note), `no raw code in ${n.note}`);
  }
  assert.equal(noteOf({ errorCode: 'internal', errorNote: 'malformed asset page' }).note, "ESI's answer could not be read.", 'a malformed page is not a host failure');
  assert.equal(noteOf({ errorCode: '503', errorNote: 'x' }).note, T.S37.noteEsiError(503), 'a status keeps its words');
  assert.equal(noteOf({ errorCode: '503', errorNote: 'x' }).noteTitle, null);
  assert.equal(noteOf({ errorCode: 'timeout' }).noteTitle, null);
  const p = dr([okAssets(1)], { price: { fetchedAt: null, nextDueAt: at('14:50'), errorCode: 'bad_params' } }).prices!;
  assert.equal(p.note, 'EVE-Cyno sent a request ESI cannot accept.');
  const line = (code: string) => statusModel(input([okAssets(1)], { price: { fetchedAt: null, nextDueAt: NOW, errorCode: code } })).lines[1]!.text;
  assert.equal(line('bad_params'), T.S26.notAvailableWhy('EVE-Cyno sent a request ESI cannot accept', true));
  assert.ok(/Try now/.test(line('bad_params')) && !/until ESI answers/.test(line('bad_params')) && !line('bad_params').includes('bad_params'), line('bad_params'));
  assert.ok(!line('bad_book').includes('bad_book') && /price list from ESI could not be read/.test(line('bad_book')), line('bad_book'));
  assert.equal(line('503'), T.S26.notAvailable);
});

test('details: the prices row reads the price book', () => {
  assert.deepEqual([dr([okAssets(1)]).prices!.state, dr([okAssets(1)]).prices!.last], [T.S37.state.current, '14:28']);
  const err = dr([okAssets(1)], { price: { fetchedAt: null, nextDueAt: at('14:50'), errorCode: '503' } }).prices!;
  assert.deepEqual([err.state, err.note, err.tryAgain, err.next], [T.S37.state.error, T.S37.noteEsiError(503), true, '14:50']);
  assert.equal(dr([okAssets(1)], { price: null }).prices!.state, T.S37.state.neverSynced);
});

test('details: the prices row has a real label for its character and a reason when it was never loaded, never a dash', () => {
  const none = dr([okAssets(1)], { price: null }).prices!;
  assert.deepEqual([none.who, none.note], [T.S37.pricesWho, T.S37.pricesNever]);
  const empty = dr([okAssets(1)], { price: { fetchedAt: null, nextDueAt: at('14:50'), errorCode: null } }).prices!;
  assert.deepEqual([empty.who, empty.note], ['All characters', 'Not loaded yet.']);
  assert.notEqual(dr([okAssets(1)]).prices!.who, '–');
});

test('the prices lines read "fetched just now", never "just now ago"; a real age keeps "ago"', () => {
  assert.equal(T.S36.prices('just now'), 'Prices: ESI average, fetched just now. Not a sell price.');
  assert.equal(T.S36.pricesStale('just now'), 'Prices: ESI average, fetched just now, stale. Not a sell price.');
  assert.equal(T.S36.prices('12 min'), 'Prices: ESI average, fetched 12 min ago. Not a sell price.');
  assert.equal(T.S36.pricesStale('7 h'), 'Prices: ESI average, fetched 7 h ago, stale. Not a sell price.');
  const m = statusModel(input([okAssets(1)], { price: { ...price, fetchedAt: NOW - 5_000 } }));
  assert.equal(m.lines.at(-1)!.text, 'Prices: ESI average, fetched just now. Not a sell price.');
});

// Attention = reauth on any kind, or scope_missing on an asset kind. A business scope the user never granted is not the character's problem.
test('a missing business scope is not attention; reauth on a business kind is', () => {
  const business = ['wallet', 'journal', 'transactions', 'orders', 'jobs', 'contracts'] as const;
  const missing = statusModel(input([
    okAssets(1), ...business.map((kind) => row({ ownerCharId: 1, kind, state: 'scope_missing', lastOkAt: null })),
  ]));
  assert.deepEqual(missing.attention, []);
  assert.equal(missing.banner, null);
  assert.equal(missing.lines[0]!.text, T.S36.synced('14:20', 1, '15:20'));
  assert.equal(missing.lines[0]!.details, false);
  const dead = statusModel(input([okAssets(1), row({ ownerCharId: 1, kind: 'wallet', state: 'reauth', lastOkAt: at('09:00') })]));
  assert.deepEqual(dead.attention.map((a) => a.ownerCharId), [1]);
  assert.equal(dead.lines[0]!.text, T.S36.syncedAttention('14:20', 1));
});

// ---- S26 price line --------------------------------------------------------------------------------------------------------
const priceLine = (p: PriceRow | null, o: Partial<StatusInput> = {}) => statusModel(input([okAssets(1)], { price: p, ...o })).lines[1]!;

test('S26: the five variants, their tone, icon and Try now', () => {
  const fresh = priceLine(price);
  assert.deepEqual([fresh.text, fresh.tone ?? null, fresh.icon ?? null, fresh.action ?? null], [T.S36.prices('12 min'), null, null, null]);
  const stale = priceLine({ ...price, fetchedAt: NOW - 7 * 3_600_000 });
  assert.deepEqual([stale.text, stale.tone, stale.icon, stale.action], [T.S36.pricesStale('7 h'), 'warn', 'clock', 'try-now']);
  const loading = priceLine({ fetchedAt: null, nextDueAt: NOW, errorCode: null });
  assert.deepEqual([loading.text, loading.tone ?? null, loading.icon ?? null, loading.action ?? null], [T.S26.loading, null, null, null]);
  const none = priceLine({ fetchedAt: null, nextDueAt: at('14:50'), errorCode: '503' });
  assert.deepEqual([none.text, none.tone, none.icon, none.action], [T.S26.notAvailable, 'warn', 'alert', 'try-now']);
  const failed = priceLine({ fetchedAt: at('13:05'), nextDueAt: at('14:35'), errorCode: 'timeout' });
  assert.deepEqual([failed.text, failed.tone, failed.icon, failed.action], [T.S26.failed('13:05', '14:35'), 'warn', 'alert', 'try-now']);
});

test('S26: a failed update wins over stale; a fresh book with a failed update is the failed variant too', () => {
  const old = priceLine({ fetchedAt: NOW - 9 * 3_600_000, nextDueAt: at('14:50'), errorCode: '502' });
  assert.equal(old.text, T.S26.failed('05:40', '14:50'));
  assert.equal(priceLine({ ...price, errorCode: '502' }).text, T.S26.failed('14:28', '15:40'));
});

test('S26: in the UTC basis the failed variant carries UTC after both times and marks them', () => {
  const l = priceLine({ fetchedAt: at('13:05'), nextDueAt: at('14:35'), errorCode: '503' }, { basis: 'utc', timeZone: 'Europe/Warsaw' });
  assert.equal(l.text, T.S26.failed('13:05 UTC', '14:35 UTC'));
  assert.deepEqual(l.times!.map((t) => t.text), ['13:05', '14:35']);
});

// ---- S36 UTC basis ----------------------------------------------------------------------------------------------------------
test('S36 UTC basis: each time of the sync line is marked with its instant and the both-bases tooltip, UTC first', () => {
  const m = statusModel(input([okAssets(1)], { basis: 'utc', timeZone: 'Europe/Warsaw' }));
  assert.deepEqual(m.lines[0]!.times, [
    { text: '14:20', iso: '2026-11-02T14:20:00Z', title: '2026-11-02 14:20 UTC · 2026-11-02 15:20 local' },
    { text: '15:20', iso: '2026-11-02T15:20:00Z', title: '2026-11-02 15:20 UTC · 2026-11-02 16:20 local' },
  ]);
  assert.equal(statusModel(input([okAssets(1)])).lines[0]!.times, undefined, 'the local basis draws plain text');
  const up = statusModel(input([okAssets(1)], { basis: 'utc', upToDate: { nextAssetDueAt: at('15:20') } }));
  assert.deepEqual(up.lines[0]!.times!.map((t) => t.text), ['15:20']);
});

// ---- S40 ESI trouble --------------------------------------------------------------------------------------------------------
const err = (code: string, o: Partial<StatusRow> = {}) => okAssets(1, { state: 'error', errorCode: code, lastOkAt: at('13:20'), nextDueAt: at('14:35'), ...o });

test('S40: not answering for a 5xx or a timeout, cannot reach for the rest; warn tone with the alert icon; a Details link opens the sync window (B4 F7)', () => {
  for (const code of ['502', '503', 'timeout']) {
    const l = statusModel(input([err(code)])).lines[0]!;
    assert.deepEqual([l.text, l.tone, l.icon, l.details, l.chip], [T.S40.notAnswering('13:20', '14:35'), 'warn', 'alert', true, null], code);
  }
  for (const code of ['unavailable', 'internal']) {
    assert.equal(statusModel(input([err(code)])).lines[0]!.text, T.S40.unreachable('13:20', '14:35'), code);
  }
  assert.equal(statusModel(input([err('503')], { basis: 'utc' })).lines[0]!.text, T.S40.notAnswering('13:20 UTC', '14:35 UTC'));
});

test('S40: an error row of a business kind also turns the line; a row that never synced has no data time and keeps the synced line', () => {
  const wallet = row({ ownerCharId: 1, kind: 'wallet', state: 'error', errorCode: '502', lastOkAt: at('14:16'), nextDueAt: at('14:21') });
  assert.equal(statusModel(input([okAssets(1), wallet])).lines[0]!.text, T.S40.someData('14:16', '14:21'), 'one failed wallet call is not "ESI is not answering"');
  assert.equal(statusModel(input([row({ ownerCharId: 1, kind: 'assets', state: 'error', errorCode: '502', lastOkAt: at('14:16'), nextDueAt: at('14:21') }), wallet])).lines[0]!.text, T.S40.notAnswering('14:16', '14:21'), 'a failed asset call is');
  const fresh = row({ ownerCharId: 1, kind: 'orders', state: 'error', errorCode: '502', lastOkAt: null });
  assert.equal(statusModel(input([okAssets(1), fresh])).lines[0]!.text, T.S36.synced('14:20', 1, '15:20'));
});

test('S40: the paused line counts the seconds left and wins over the cycle; the setting pause wins over it', () => {
  const p = statusModel(input([okAssets(1)], { pausedUntil: NOW + 41_200, cycle: { characters: 2, finished: 0, who: null, page: 1, pages: 1 } })).lines[0]!;
  assert.deepEqual([p.text, p.tone, p.icon], [T.S40.paused(42), 'warn', 'pause']);
  assert.equal(statusModel(input([okAssets(1)], { pausedUntil: NOW - 1 })).lines[0]!.text, T.S36.synced('14:20', 1, '15:20'));
  assert.equal(statusModel(input([okAssets(1)], { pausedUntil: NOW + 5_000, syncPaused: true })).lines[0]!.text, T.S36.paused);
});

test('S40: an open cycle and Up to date outrank a plain error row; an error row is not attention', () => {
  assert.equal(statusModel(input([err('503')], { cycle: { characters: 2, finished: 0, who: 'X', page: 1, pages: 2 } })).lines[0]!.text, T.S36.syncing(1, 2, 'X', 1, 2));
  assert.equal(statusModel(input([err('503')], { upToDate: { nextAssetDueAt: at('15:20') } })).lines[0]!.text, T.S40.notAnswering('13:20', '14:35'));
  assert.deepEqual(statusModel(input([err('503')])).attention, []);
});

// ---- S41 database -----------------------------------------------------------------------------------------------------------
const MB = 1024 * 1024;
const store = (o: Partial<StorageInput> = {}): StorageInput => ({ usage: { bytes: 100 * MB, quotaBytes: 1024 * MB }, fullAt: null, openFailed: false, ...o });
const banner = (s: StorageInput | null, rows: StatusRow[] = [okAssets(1)]) => statusModel(input(rows, { storage: s })).storage;

test('S41: nothing below 80 %, the near-full banner from 80 %', () => {
  assert.equal(banner(store()), null);
  assert.equal(banner(null), null);
  assert.equal(banner(store({ usage: { bytes: 819 * MB, quotaBytes: 1024 * MB } })), null);
  assert.deepEqual(banner(store({ usage: { bytes: 840 * MB, quotaBytes: 1024 * MB } })), { tone: 'warn', icon: 'db', text: T.S41.nearFull('840', '1,024'), button: false });
});

test('S41: full when a history write was refused or the file reached the quota; the button is Data and backup', () => {
  const want = { tone: 'bad', icon: 'db', text: T.S41.full('1,024'), button: true };
  assert.deepEqual(banner(store({ fullAt: at('14:00') })), want);
  assert.deepEqual(banner(store({ usage: { bytes: 1024 * MB, quotaBytes: 1024 * MB } })), want);
});

test('S41: a failed save (store note on an incomplete row) is the write-failed banner with the retry time; the database that cannot be opened is the last one', () => {
  const failed = okAssets(1, { state: 'incomplete', errorNote: 'store', nextDueAt: at('14:25') });
  assert.deepEqual(banner(store(), [failed]), { tone: 'warn', icon: 'alert', text: T.S41.writeFailed('14:25'), button: false });
  const busy = okAssets(1, { state: 'incomplete', errorNote: 'store', errorCode: 'busy', nextDueAt: at('14:25') });
  assert.equal(banner(store(), [busy])!.text, 'The local database was busy, so the last update is not saved yet. Assets tries again at 14:25.');
  assert.deepEqual(banner(store({ openFailed: true, usage: null }), []), { tone: 'bad', icon: 'alert', text: T.S41.cannotOpen, button: false });
});

test('S41: order of precedence is cannot open, full, write failed, near full; the S38 banner stays in its own field', () => {
  const failed = okAssets(1, { state: 'incomplete', errorNote: 'store', nextDueAt: at('14:25') });
  const near = { bytes: 900 * MB, quotaBytes: 1024 * MB };
  assert.equal(banner(store({ openFailed: true, fullAt: 1, usage: near }), [failed])!.text, T.S41.cannotOpen);
  assert.equal(banner(store({ fullAt: 1, usage: near }), [failed])!.text, T.S41.full('1,024'));
  assert.equal(banner(store({ usage: near }), [failed])!.text, T.S41.writeFailed('14:25'));
  assert.equal(banner(store({ usage: near }))!.text, T.S41.nearFull('900', '1,024'));
  const dead = statusModel(input([okAssets(1, { state: 'reauth', lastOkAt: at('09:12') })], { storage: store({ fullAt: 1 }) }));
  assert.ok(dead.banner && dead.storage);
});

// ---- S37 business rows and the folded Names row -----------------------------------------------------------------------------
const BUSINESS = ['wallet', 'journal', 'transactions', 'orders', 'jobs', 'contracts'] as const;
const LABEL = { wallet: 'Wallet', journal: 'Journal', transactions: 'Transactions', orders: 'Orders', jobs: 'Jobs', contracts: 'Contracts' } as const;

test('details: Wallet, Journal, Transactions, Orders, Jobs, Contracts follow Assets, Names, Places in this order', () => {
  const rows = [...BUSINESS.slice().reverse().map((kind) => row({ ownerCharId: 1, kind })), row({ ownerCharId: 1, kind: 'structures' }), row({ ownerCharId: 1, kind: 'asset_names' }), okAssets(1)];
  assert.deepEqual(dr(rows).groups[0]!.rows.map((r) => r.data), ['Assets', 'Names', 'Places', 'Wallet', 'Journal', 'Transactions', 'Orders', 'Jobs', 'Contracts']);
});

test('details: a business row shows its Next time when current, and the state, tone and icon of a persisted state', () => {
  const g = dr([row({ ownerCharId: 1, kind: 'wallet', lastOkAt: at('14:18'), nextDueAt: at('14:42') }), row({ ownerCharId: 1, kind: 'journal', state: 'paused', lastOkAt: at('13:40'), nextDueAt: at('14:22') })]);
  const w = find(g, 'Dask Morrow', 'Wallet');
  assert.deepEqual([w.state, w.tone, w.last, w.next, w.note, w.tryAgain], [T.S37.state.current, 'ok', '14:18', '14:42', '', false]);
  const j = find(g, 'Dask Morrow', 'Journal');
  assert.deepEqual([j.state, j.tone, j.icon, j.next, j.tryAgain], [T.S37.state.paused, 'warn', 'pause', '14:22', true]);
  assert.deepEqual(w.job, { ownerCharId: 1, kind: 'wallet', subjectId: 1 });
});

test('details: a business error carries the ESI note; a missing scope carries the S38 data word of its kind and the row is not attention', () => {
  const words = { wallet: 'its wallet', journal: 'its wallet', transactions: 'its wallet', orders: 'orders', jobs: 'industry jobs', contracts: 'contracts' } as const;
  const rows = BUSINESS.map((kind) => row({ ownerCharId: 2, kind, state: 'scope_missing', lastOkAt: null, nextDueAt: at('14:30') }));
  const g = dr(rows);
  for (const kind of BUSINESS) {
    const r = find(g, 'Corva Lune', LABEL[kind]);
    assert.deepEqual([r.state, r.icon, r.last, r.note], [T.S37.state.notGranted, 'lock', '–', `Corva Lune has not allowed reading ${words[kind]}. Re-authorise it in Characters to add it.`], kind);
  }
  const e = find(dr([row({ ownerCharId: 2, kind: 'wallet', state: 'error', errorCode: '502', lastOkAt: at('14:16'), nextDueAt: at('14:21') })]), 'Corva Lune', 'Wallet');
  assert.deepEqual([e.state, e.tone, e.note], [T.S37.state.error, 'bad', T.S37.noteEsiError(502)]);
});

test('details: the Names row folds asset_names and names, the worst state wins and its job is the Try again target', () => {
  const nm = (kind: 'asset_names' | 'names', o: Partial<StatusRow> = {}) => row({ ownerCharId: 1, kind, ...o });
  const one = (rows: StatusRow[]) => dr(rows).groups[0]!.rows.filter((r) => r.data === 'Names');
  // both current: one row, the asset_names one
  let r = one([nm('asset_names'), nm('names')]);
  assert.equal(r.length, 1);
  assert.deepEqual([r[0]!.state, r[0]!.job!.kind], [T.S37.state.current, 'asset_names']);
  // names failed: the error shows, with its note and its job
  r = one([nm('asset_names'), nm('names', { state: 'error', errorCode: '503', lastOkAt: at('14:00'), nextDueAt: at('14:50') })]);
  assert.deepEqual([r[0]!.state, r[0]!.note, r[0]!.job!.kind, r[0]!.tone, r[0]!.next], [T.S37.state.error, T.S37.noteEsiError(503), 'names', 'bad', '14:50']);
  // reauth outranks error; error outranks not granted; not granted outranks current
  assert.equal(one([nm('asset_names', { state: 'error', errorCode: '503' }), nm('names', { state: 'reauth' })])[0]!.state, T.S37.state.needsReauth);
  assert.equal(one([nm('asset_names', { state: 'scope_missing', lastOkAt: null }), nm('names', { state: 'error', errorCode: '503' })])[0]!.state, T.S37.state.error);
  assert.equal(one([nm('asset_names'), nm('names', { state: 'scope_missing', lastOkAt: null })])[0]!.state, T.S37.state.notGranted);
  // only a names row: still one Names row; a running names job shows Syncing
  assert.equal(one([nm('names')]).length, 1);
  const running = dr([nm('asset_names'), nm('names')], { running: new Set(['1/names/1']) }).groups[0]!.rows.find((x) => x.data === 'Names')!;
  assert.equal(running.state, T.S37.state.syncing);
});

test('details: a reauth of the names job alone is attention (any kind); a names row never adds a second Names row', () => {
  const m = statusModel(input([okAssets(1), row({ ownerCharId: 1, kind: 'names', state: 'reauth', lastOkAt: at('09:00') })]));
  assert.deepEqual(m.attention.map((a) => a.ownerCharId), [1]);
});

test('one character that needs attention is said in the singular (B4 F6 shot: "1 characters need attention")', () => {
  assert.equal(T.S36.syncedAttention('14:20', 1), 'Synced at 14:20 · 1 character needs attention');
  assert.equal(T.S38.banner(['Dask Morrow'], '14:20'), 'Re-authorise Dask Morrow in Settings > Characters. Data from 14:20.');
  assert.equal(T.S38.banner(['Dask Morrow', 'Corva Lune'], '14:20'), 'Re-authorise Dask Morrow and Corva Lune in Settings > Characters. Data from 14:20.');
  assert.equal(T.S38.banner(['A', 'B', 'C'], '14:20'), 'Re-authorise A, B and C in Settings > Characters. Data from 14:20.');
  assert.equal(T.S38.banner(['A', 'B', 'C', 'D', 'E'], '14:20'), 'Re-authorise A, B and 3 more in Settings > Characters. Data from 14:20.');
});

test('every count of one is in the singular: characters, items, hourly points, rows, materials', () => {
  assert.equal(T.S36.synced('10:40 UTC', 1, '11:40 UTC'), 'Synced at 10:40 UTC · 1 character · next update about 11:40 UTC');
  assert.equal(T.S36.synced('10:40 UTC', 2, '11:40 UTC'), 'Synced at 10:40 UTC · 2 characters · next update about 11:40 UTC');
  const one = [
    T.S36.syncedPartial('10:40', 1, 1, '11:40'), T.S36.syncing(0, 1, '', 1, 1), T.S36.syncingBlueprints(0, 1, '', 1, 1), T.S36.finished(1), T.S04.banner(0, 1), T.S03.assetsDone('1'), T.S03.announceRead('A', '1'),
    `1${T.S06.countItems('1')}`, `0${T.S06.countOf('1')}`, T.S07.announce('0', '1'), T.S07.announceAll('1'), T.S23COV.partialChars('0', '1'), T.S48.lowered(90, 30, '1'), T.S48.thinned('1', 30), T.S43.saving(0, 1), T.S55.partly(1, 1), T.S53.priced('1', '1'),
  ];
  for (const t of one) assert.doesNotMatch(t, /\b1 (characters|items|hourly points|rows|materials)\b/, t);
  assert.equal(T.S06.countItems('0') + T.S06.countItems('1,284'), ' items items');
  assert.equal(T.S23COV.partialChars('0', '1'), 'Partial: 0 of 1 character is synced.');
  assert.equal(T.S23COV.partialChars('1', '3'), 'Partial: 1 of 3 characters are synced.');
});
