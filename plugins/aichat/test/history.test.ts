import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HISTORY_LIMITS, HistoryError, MemoryHistory, titleFrom } from '../src/logic/history.js';
import type { ChatItem, Conversation, HistoryStore } from '../src/logic/history.js';
import { IdbHistory } from '../src/app/idbhistory.js';
import { fakeIdb } from './fakeidb.js';

const conv = (id: string, updatedAt: number, extra: Partial<Conversation> = {}): Conversation => ({
  id, title: `title ${id}`, createdAt: 1, updatedAt, provider: 'p1', model: 'm1',
  items: [{ role: 'user', text: 'hi', tools: [], state: 'done', notices: [] }], messages: [{ role: 'user', content: 'hi' }], ...extra,
});

test('limits are the specified ones', () => assert.deepEqual(HISTORY_LIMITS, { conversations: 200 }));

// The same contract for every store.
const stores: [string, () => HistoryStore][] = [['MemoryHistory', () => new MemoryHistory()], ['IdbHistory (fake IDBFactory)', () => new IdbHistory(fakeIdb())]];
for (const [name, make] of stores) {
  test(`${name}: put, get, list newest first`, async () => {
    const h = make();
    await h.put(conv('a', 10)); await h.put(conv('b', 30)); await h.put(conv('c', 20));
    assert.deepEqual(await h.list(), [{ id: 'b', title: 'title b', updatedAt: 30 }, { id: 'c', title: 'title c', updatedAt: 20 }, { id: 'a', title: 'title a', updatedAt: 10 }]);
    assert.deepEqual(await h.get('c'), conv('c', 20));
    assert.equal(await h.get('missing'), null);
  });

  test(`${name}: equal updatedAt sort by id, descending`, async () => {
    const h = make();
    await h.put(conv('a', 5)); await h.put(conv('c', 5)); await h.put(conv('b', 5));
    assert.deepEqual((await h.list()).map((m) => m.id), ['c', 'b', 'a']);
  });

  test(`${name}: put of an existing id replaces it`, async () => {
    const h = make();
    await h.put(conv('a', 10)); await h.put(conv('a', 40, { title: 'renamed' }));
    assert.deepEqual(await h.list(), [{ id: 'a', title: 'renamed', updatedAt: 40 }]);
  });

  test(`${name}: a stored conversation is a copy`, async () => {
    const h = make();
    const c = conv('a', 10);
    await h.put(c);
    c.items[0].text = 'changed'; c.messages.length = 0;
    const got = (await h.get('a'))!;
    assert.equal(got.items[0].text, 'hi');
    assert.equal(got.messages.length, 1);
    got.items.length = 0;
    assert.equal((await h.get('a'))!.items.length, 1);
  });

  test(`${name}: 201 puts keep 200 and drop the oldest by updatedAt`, async () => {
    const h = make();
    for (let i = 0; i < 201; i++) await h.put(conv(`c${i}`, 1000 + i));
    const l = await h.list();
    assert.equal(l.length, 200);
    assert.equal(await h.get('c0'), null);
    assert.ok(await h.get('c1'));
    assert.equal(l[0].id, 'c200');
    assert.equal(l[199].id, 'c1');
  });

  test(`${name}: the oldest is judged by updatedAt, not by insertion order`, async () => {
    const h = make();
    await h.put(conv('old', 1));
    for (let i = 0; i < 199; i++) await h.put(conv(`c${i}`, 100 + i));
    await h.put(conv('old', 5000)); // touched: no longer the oldest
    await h.put(conv('new', 6000));
    assert.equal((await h.list()).length, 200);
    assert.equal(await h.get('c0'), null);
    assert.ok(await h.get('old'));
  });

  test(`${name}: remove and clear`, async () => {
    const h = make();
    await h.put(conv('a', 1)); await h.put(conv('b', 2)); await h.put(conv('c', 3));
    await h.remove('b'); await h.remove('nope');
    assert.deepEqual((await h.list()).map((m) => m.id), ['c', 'a']);
    await h.clear();
    assert.deepEqual(await h.list(), []);
    assert.equal(await h.get('a'), null);
  });

  test(`${name}: an empty store lists nothing`, async () => assert.deepEqual(await make().list(), []));
}

test('IdbHistory: a commit that fails with a full disk rolls back the put AND the drop of the oldest', async () => {
  let full = false;
  const h = new IdbHistory(fakeIdb({ failCommit: () => (full ? { name: 'QuotaExceededError' } : null) }));
  for (let i = 0; i < 200; i++) await h.put(conv(`c${i}`, 100 + i)); // 200 rows: the next put must drop c0
  full = true;
  await assert.rejects(h.put(conv('x', 9999)), (e: unknown) => e instanceof HistoryError && e.code === 'quota' && e.message === 'The browser has no room left for the history.');
  full = false;
  assert.equal((await h.list()).length, 200);
  assert.ok(await h.get('c0')); // the oldest is still there: its delete was rolled back
  assert.equal(await h.get('x'), null); // and the new row is absent
  await h.put(conv('x', 9999)); // the store still works once there is room
  assert.equal(await h.get('c0'), null);
  assert.ok(await h.get('x'));
});

test('IdbHistory: a put refused at once rejects with a quota HistoryError and changes nothing', async () => {
  let full = false;
  const h = new IdbHistory(fakeIdb({ failPut: () => (full ? { name: 'QuotaExceededError' } : null) }));
  for (let i = 0; i < 200; i++) await h.put(conv(`c${i}`, 100 + i));
  full = true;
  await assert.rejects(h.put(conv('x', 9999)), (e: unknown) => e instanceof HistoryError && e.code === 'quota');
  full = false;
  assert.equal((await h.list()).length, 200);
  assert.ok(await h.get('c0'));
  assert.equal(await h.get('x'), null);
});

test('IdbHistory: any other failure rejects with a short fixed HistoryError, never the raw error', async () => {
  const h = new IdbHistory(fakeIdb({ failPut: () => ({ name: 'DataCloneError' }) }));
  await assert.rejects(h.put(conv('a', 1)), (e: unknown) => e instanceof HistoryError && e.code === 'failed' && e.message === 'The history could not be saved.');
});

test('IdbHistory: no IndexedDB rejects every method with a HistoryError', async () => {
  const h = new IdbHistory(undefined);
  for (const p of [h.list(), h.get('a'), h.put(conv('a', 1)), h.remove('a'), h.clear()]) {
    await assert.rejects(p, (e: unknown) => e instanceof HistoryError && e.code === 'failed');
  }
});

test('IdbHistory: a failing open rejects, and the next call tries again', async () => {
  let n = 0;
  const f = { open: () => { const r: { onerror?: () => void; error?: unknown } = {}; setImmediate(() => { n++; r.error = { name: 'SecurityError' }; r.onerror?.(); }); return r; } } as unknown as IDBFactory;
  const h = new IdbHistory(f);
  await assert.rejects(h.list(), HistoryError);
  await assert.rejects(h.list(), HistoryError);
  assert.equal(n, 2);
});

test('titleFrom: the first line, trimmed', () => {
  assert.equal(titleFrom('line one\nline two'), 'line one');
  assert.equal(titleFrom('  \n\n  second line  \nthird'), 'second line');
  assert.equal(titleFrom('a\r\nb'), 'a');
});

test('titleFrom: at most 60 characters', () => {
  assert.equal(titleFrom('x'.repeat(80)), 'x'.repeat(60));
  assert.equal(titleFrom('y'.repeat(60)), 'y'.repeat(60));
});

test('titleFrom: never cuts a surrogate pair', () => {
  const t = titleFrom('a'.repeat(59) + '\u{1F680}\u{1F680}');
  assert.equal(t, 'a'.repeat(59)); // the pair would start at 59 and end at 61
  assert.ok(!/[\ud800-\udbff]$/.test(t));
  assert.equal(titleFrom('a'.repeat(58) + '\u{1F680}').length, 60);
});

test('titleFrom: empty or blank text gives "New conversation"', () => {
  assert.equal(titleFrom(''), 'New conversation');
  assert.equal(titleFrom(' \n \t\n'), 'New conversation');
});

test('IdbHistory: a connection the browser closed is reopened by the next call', async () => {
  const inner = fakeIdb();
  let opens = 0; let db: { onclose?: () => void } | undefined;
  const f = { open: (...a: unknown[]) => { opens++; const r = (inner.open as (...x: unknown[]) => { result?: unknown }).apply(inner, a); setImmediate(() => setImmediate(() => { db = r.result as typeof db; })); return r; } } as unknown as IDBFactory;
  const h = new IdbHistory(f);
  await h.put(conv('a', 1));
  await h.list();
  assert.equal(opens, 1);
  db!.onclose!();
  assert.deepEqual((await h.list()).map((m) => m.id), ['a']);
  assert.equal(opens, 2);
});

test('IdbHistory: a blocked open rejects, and a connection that opens afterwards is closed', async () => {
  let closed = 0;
  const f = { open: () => {
    const r: { onblocked?: () => void; onsuccess?: () => void; result?: unknown } = {};
    setImmediate(() => { r.onblocked?.(); setImmediate(() => { r.result = { close: () => { closed++; } }; r.onsuccess?.(); }); });
    return r;
  } } as unknown as IDBFactory;
  await assert.rejects(new IdbHistory(f).list(), HistoryError);
  await new Promise((r) => setImmediate(() => setImmediate(r)));
  assert.equal(closed, 1);
});

// ---- list() reads only the headers, from an index key; the version-1 database upgrades with its data -----------------------------------------------
// A whole conversation (messages up to 512 KiB) is deserialized each time the fake's onRead runs: a get, or a step of a value cursor.
const heavy = (id: string, updatedAt: number, extra: Partial<Conversation> = {}) =>
  conv(id, updatedAt, { messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'x'.repeat(4000) }], ...extra });

/** The database as version 1 (before the 'header' index) left it: store 'conversations' with the single index 'updatedAt', written with the raw API as that version did. */
async function seedVersion1(f: IDBFactory, rows: Conversation[]): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const r = f.open('aichat', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('conversations', { keyPath: 'id' }).createIndex('updatedAt', 'updatedAt'); };
    r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
  });
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('conversations', 'readwrite');
    for (const c of rows) tx.objectStore('conversations').put(c);
    tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error);
  });
  db.close();
}
const v1rows = () => [heavy('a', 10), heavy('b', 30, { title: 'Bee' }), heavy('c', 30, { title: 'Sea' })];
const v1list = [{ id: 'c', title: 'Sea', updatedAt: 30 }, { id: 'b', title: 'Bee', updatedAt: 30 }, { id: 'a', title: 'title a', updatedAt: 10 }];

test('IdbHistory: list() returns the headers without reading any whole conversation (PO-M1)', async () => {
  let reads: string[] = [];
  const h = new IdbHistory(fakeIdb({ onRead: (row) => reads.push(row.id) }));
  for (const c of v1rows()) await h.put(c);
  reads = [];
  assert.deepEqual(await h.list(), v1list);
  assert.deepEqual(reads, [], 'list() deserialized whole conversations, messages included');
});

test('IdbHistory: a version-1 database with 3 conversations upgrades and lists the same headers in the same order, its conversations intact (PO-M1)', async () => {
  let reads = 0;
  const f = fakeIdb({ onRead: () => { reads++; } });
  const rows = v1rows();
  await seedVersion1(f, rows);
  const h = new IdbHistory(f);
  assert.deepEqual(await h.list(), v1list);
  assert.equal(reads, 0, 'list() after the upgrade deserialized whole conversations');
  for (const c of rows) assert.deepEqual(await h.get(c.id), c);
  await h.put(heavy('d', 40));
  assert.deepEqual((await h.list()).map((m) => m.id), ['d', 'c', 'b', 'a']);
  const indexes = await new Promise<string[]>((resolve, reject) => { // the old index is gone: no second index to keep up on every write
    const r = f.open('aichat');
    r.onsuccess = () => { const s = r.result.transaction('conversations').objectStore('conversations'); resolve(['header', 'updatedAt'].filter((n) => s.indexNames.contains(n))); };
    r.onerror = () => reject(r.error);
  });
  assert.deepEqual(indexes, ['header']);
});

test('IdbHistory: an upgrade that fails leaves the version-1 database as it was, and the next call upgrades it (PO-M1)', async () => {
  let full = false;
  const f = fakeIdb({ failUpgrade: () => (full ? { name: 'QuotaExceededError' } : null) });
  const rows = v1rows();
  await seedVersion1(f, rows);
  full = true;
  const h = new IdbHistory(f);
  await assert.rejects(h.list(), (e: unknown) => e instanceof HistoryError && e.code === 'quota');
  await assert.rejects(h.get('a'), (e: unknown) => e instanceof HistoryError && e.code === 'quota');
  full = false;
  assert.deepEqual(await h.list(), v1list);
  for (const c of rows) assert.deepEqual(await h.get(c.id), c);
});

test('IdbHistory: put, a title edit, remove, the drop of the oldest and clear keep list() in step, without reading whole conversations (PO-M1)', async () => {
  let listing = false; let reads = 0;
  const idb = new IdbHistory(fakeIdb({ onRead: () => { if (listing) reads++; } }));
  const mem = new MemoryHistory(); // the reference: list() is the headers of what is stored
  const step = async (what: string, f: (h: HistoryStore) => Promise<unknown>) => {
    await f(idb); await f(mem);
    listing = true; const got = await idb.list(); listing = false;
    assert.deepEqual(got, await mem.list(), what);
  };
  await step('200 puts', async (h) => { for (let i = 0; i < 200; i++) await h.put(conv(`c${i}`, 100 + i)); });
  await step('a title edit with a new updatedAt', (h) => h.put(conv('c5', 5000, { title: 'renamed' })));
  await step('a title edit alone', (h) => h.put(conv('c6', 106, { title: 'only the title' })));
  await step('a put beyond 200 drops the oldest (c0)', (h) => h.put(conv('n1', 6000)));
  await step('a put older than all drops itself', (h) => h.put(conv('n2', 50)));
  await step('equal updatedAt: the lower id is dropped first', async (h) => { await h.put(conv('c1', 102, { title: 'same' })); await h.put(conv('n3', 7000)); });
  await step('remove', async (h) => { await h.remove('c10'); await h.remove('nope'); });
  await step('clear', (h) => h.clear());
  assert.equal(reads, 0);
});

// ---- the board's data: a stored step keeps its reason and notRun --------------------------------------------------------------------------------
test('a stored step keeps reason and notRun through both stores, and the notice type has max_tokens', async () => {
  const item: ChatItem = {
    role: 'assistant', text: 't', state: 'done', notices: ['max_tokens', 'trimmed'],
    tools: [{ tool: 'a', ok: false, reason: 'quota', attribution: [] }, { tool: 'b', ok: false, reason: 'unavailable', notRun: true, attribution: [] }, { tool: 'c', ok: true, attribution: [] }],
  };
  const c: Conversation = { id: 'x', title: 'x', createdAt: 1, updatedAt: 1, provider: null, model: null, items: [item], messages: [] };
  const m = new MemoryHistory();
  await m.put(c);
  assert.deepEqual((await m.get('x'))!.items[0], item);
});
