// A character removed from the vault leaves nothing behind in the plugin: no row in any owned table, no row
// in a view, no value point, no entry in a service answer, no id in the sync report summary. The local rows (saved filters and scopes, custom prices, place names,
// UI state) stay. Two paths: the host's owner delete (the rows go, then the page reloads) and, without it, the plugin's removal guard (hidden at the
// first check, deleted at the first check 10 minutes later).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OWNED_TABLES } from '../src/store/schema.js';
import { CHECK_INTERVAL_MS } from '../src/sync/characters.js';
import { Q20_KEY } from '../src/sync/q20.js';
import { referenceItems } from './helpers/owned.js';
import {
  A, B, ITEM_NAMES, MIN, NAMES, T_START, ask, bootPage, chipTexts, fillOwned, listCount, listTotal, localSnapshot, ownedLeft, pageText, q20Ids, rowsOf, savedMenu, seedLocal, STRUCTURE,
  syncedWorld, advance, type Synced,
} from './helpers/removal-world.js';
import { byClass, elements, makeDom, type FakeNode } from './fakes/dom.js';
import { boot } from '../src/pages/main.js';
import { PATTERN_TIMEOUT_TEXT } from '../src/logic/filter.js';
import { FakeWorker } from './helpers/fake-worker.js';
import { S43, SHELL } from '../src/strings.js';
import { RELATIVE_REDRAW_MS } from '../src/pages/business-page.js';


/** A world after the first sync, with local rows naming both characters, and a row of A in every owned table (the ones a sync leaves empty by hand). */
async function world(): Promise<Synced & { local: ReturnType<typeof localSnapshot>; typeIds: number[] }> {
  const s = await syncedWorld();
  seedLocal(s.h);
  fillOwned(s.h, A);
  assert.deepEqual(Object.keys(ownedLeft(s.h, A)).sort(), [...OWNED_TABLES].sort(), 'precondition: A has a row in every owned table');
  assert.ok(Object.keys(ownedLeft(s.h, B)).length >= 5, 'precondition: B is synced');
  assert.deepEqual(q20Ids(s.h), [A, B], 'precondition: the Q20 summary holds both');
  assert.equal(listCount(s.dom.root), 339, 'precondition: the list shows the items of both (39 + 300)');
  assert.ok(pageText(s.dom.root).includes(NAMES[A]!));
  const typeIds = [...new Set((rowsOf(s.h, 'asset') as { type_id: number }[]).map((r) => Number(r.type_id)))].sort((x, y) => x - y);
  return { ...s, local: localSnapshot(s.h, [Q20_KEY]), typeIds };
}

/** Everything a consumer can see, for the attested pair: A is in no answer, B is as its rows say. */
async function answersHoldOnlyB(s: Awaited<ReturnType<typeof world>>): Promise<void> {
  const status = await ask(s, 'status');
  assert.equal(status.characters, 1);
  assert.equal(status.complete, true);
  const owned = await ask(s, 'owned', { typeIds: s.typeIds, by: 'owner' });
  assert.equal(owned.characters, 1);
  assert.deepEqual(owned.items, referenceItems(s.h.db, [B], s.typeIds, 'owner'));
  assert.ok(owned.items.every((i: { owners: { characterId: number }[] }) => i.owners.every((o) => o.characterId === B)));
  const worth = await ask(s, 'worth', { by: 'owner' });
  assert.equal(worth.characters, 1);
  assert.deepEqual(worth.owners.map((o: { characterId: number }) => o.characterId), [B]);
  assert.equal(JSON.stringify([status, owned, worth]).includes(String(A)), false, 'no answer names A');
}

test('I6: host delete on: the host removes A and deletes its rows, the page reloads; nothing of A is left anywhere, B and the local rows are untouched', { timeout: 120_000 }, async () => {
  const s = await world();
  const bBefore = ownedLeft(s.h, B);
  s.h.characters.set([{ id: B, name: NAMES[B]! }]);
  s.h.db.deleteOwner(A); // the host's owner delete over every owned table, then `reload`
  s.app.stop();
  const dom = makeDom();
  s.app = await bootPage(s.h, dom, s.workers);
  s.dom = dom;
  await advance(s.h, 30_000);
  assert.deepEqual(ownedLeft(s.h, A), {}, 'no owned row of A, value points and owner refs included');
  assert.deepEqual(ownedLeft(s.h, B), bBefore, 'B is untouched');
  assert.equal(listTotal(dom.root), 300, 'the list shows the items of B only');
  // The live filter (seeded "Item contains trit, Owner is one of A, B") comes back from owner_ref with B only; the saved one counts what it lost.
  assert.deepEqual(chipTexts(dom.root), ['Item contains trit', 'Owner is one of 1 character']);
  assert.deepEqual((await savedMenu(s.h, dom.root)).names, ['Minerals of the pair (1 character removed)']);
  assert.ok(!pageText(dom.root).includes(NAMES[A]!) && !pageText(dom.root).includes(ITEM_NAMES.a), 'no name of A or of its items on the page');
  await answersHoldOnlyB(s);
  assert.ok(!q20Ids(s.h).includes(A) && q20Ids(s.h).includes(B), 'the Q20 summary lost A and kept B');
  assert.deepEqual(localSnapshot(s.h, [Q20_KEY]), s.local, 'filters, scopes, custom prices, place names and UI state stay');
  s.app.stop();
});

test('I6: host delete off: the guard hides A at its next check and deletes every row 10 minutes later; nothing of A comes back; the local rows stay', { timeout: 120_000 }, async () => {
  const s = await world();
  const bBefore = ownedLeft(s.h, B);
  const local = localSnapshot(s.h, [Q20_KEY, 'filter:items']);
  // The saved filter of the pair is loaded: the page holds an owner condition with A and B in memory (and as live owner_ref rows).
  byClass((await savedMenu(s.h, s.dom.root)).node, 'as-mi')[0]!.click();
  await advance(s.h, 3000);
  assert.deepEqual(chipTexts(s.dom.root), ['Item contains trit', 'Owner is one of 2 characters']);
  s.h.characters.set([{ id: B, name: NAMES[B]! }]);
  // The service reads the list on every call: A is gone from the answers at once, before the guard runs.
  await answersHoldOnlyB(s);
  // The guard checks every 10 minutes from boot (T_START): the first check after the removal hides A (rows still stored, the view drops them).
  const worker = s.workers.at(-1)!;
  const sent = worker.queries.length;
  await advance(s.h, T_START + CHECK_INTERVAL_MS + MIN - s.h.clock.now());
  assert.ok(Object.keys(ownedLeft(s.h, A)).length > 0, 'hidden, not yet deleted');
  assert.ok(!q20Ids(s.h).includes(A), 'the Q20 summary drops A when it is hidden');
  assert.equal(listTotal(s.dom.root), 300, 'the list drops the hidden owner');
  assert.ok(!pageText(s.dom.root).includes(NAMES[A]!));
  // The filter on screen drops A too: the chip counts B only and no query after the hide sends A's id to the Worker.
  assert.deepEqual(chipTexts(s.dom.root), ['Item contains trit', 'Owner is one of 1 character']);
  const after = worker.queries.slice(sent);
  assert.ok(after.length > 0, 'the page asked again after the hide');
  assert.ok(after.every((q) => !q.includes(String(A))) && after.at(-1)!.includes(String(B)), after.join('\n'));
  assert.match(String(rowsOf(s.h, 'ui_state', "WHERE key = 'filter:items'")[0]!.value), /"n":1\}/, 'the live filter is kept with one owner: a later Save… reports no loss');
  // The next check (10 minutes on) deletes every owned row of A.
  await advance(s.h, T_START + 2 * CHECK_INTERVAL_MS + MIN - s.h.clock.now());
  assert.deepEqual(ownedLeft(s.h, A), {}, 'no owned row of A, value points and owner refs included');
  assert.deepEqual((await savedMenu(s.h, s.dom.root)).names, ['Minerals of the pair (1 character removed)'], 'the saved filter reports the loss');
  // Adding it to the filter writes the live filter again: A is not written back (the page keeps the owners it still lists).
  byClass(byClass(s.dom.root, 'as-sfm')[0]!, 'as-mi')[0]!.fire('click', { ctrlKey: true } as never);
  await advance(s.h, 3000);
  // Ctrl adds the saved entries after the current ones: the saved owner condition comes back with B only.
  assert.deepEqual(chipTexts(s.dom.root), ['Item contains trit', 'Owner is one of 1 character', 'Item contains trit', 'Owner is one of 1 character']);
  assert.deepEqual(ownedLeft(s.h, A), {}, 'a filter write after the delete brings no row of A back');
  // Nothing of A comes back: the engine no longer syncs it, the value-point timer writes none for it.
  await advance(s.h, 15 * MIN, 5000);
  assert.deepEqual(ownedLeft(s.h, A), {});
  assert.ok(Object.keys(ownedLeft(s.h, B)).length >= Object.keys(bBefore).length, 'B is still there');
  assert.equal(listTotal(s.dom.root), 300);
  await answersHoldOnlyB(s);
  assert.ok(!q20Ids(s.h).includes(A));
  assert.deepEqual(localSnapshot(s.h, [Q20_KEY, 'filter:items']), local, 'filters, scopes, custom prices, place names and UI state stay (the live filter was changed on purpose)');
  s.app.stop();
});

// ---- the filter drops a removed owner on apply, load and mount, never under an open entry dialog ----------------
const ui = {
  scrim: (root: FakeNode): FakeNode | undefined => byClass(root, 'as-scrim')[0],
  button: (n: FakeNode, text: string): FakeNode => elements(n).find((x) => x.tagName === 'button' && x.textContent === text)!,
  select(n: FakeNode, label: string): void {
    const s = elements(n).filter((x) => x.tagName === 'select')[0]!;
    s.value = s.childNodes.find((o) => o.textContent === label)!.getAttribute('value')!;
    s.fire('change');
  },
};
/** The dialog of `+ Filter`, filled by `fill`, applied. */
async function addEntry(s: Synced, fill: (d: FakeNode) => void): Promise<void> {
  ui.button(s.dom.root, '+ Filter').click();
  const d = ui.scrim(s.dom.root)!.childNodes[0]!;
  fill(d);
  ui.button(d, 'Apply').click();
  await advance(s.h, 3000);
}
const itemHas = (v: string) => (d: FakeNode): void => { ui.select(d, 'Item'); elements(d).filter((x) => x.tagName === 'input')[0]!.value = v; };
/** The removal guard's first check after A left the host's list: A is hidden (its rows, owner refs included, stay for 10 minutes). */
async function hideA(s: Synced): Promise<void> {
  s.h.characters.set([{ id: B, name: NAMES[B]! }]);
  await advance(s.h, T_START + CHECK_INTERVAL_MS + MIN - s.h.clock.now());
  assert.ok(Object.keys(ownedLeft(s.h, A)).length > 0, 'precondition: hidden, not yet deleted');
}
/** The filter "Owner is one of A", "Item contains trit", "Item contains pyer"; the entry dialog open on the second chip with the value "tritanium"; then A is hidden. */
async function dialogOverHide(): Promise<{ s: Synced; d: FakeNode; sent: number }> {
  const s = await syncedWorld();
  await addEntry(s, (d) => {
    ui.select(d, 'Owner');
    (elements(d).filter((x) => x.tagName === 'input' && x.getAttribute('type') === 'checkbox')[0] as unknown as { checked: boolean }).checked = true; // Aria Vex (A)
  });
  await addEntry(s, itemHas('trit'));
  await addEntry(s, itemHas('pyer'));
  assert.deepEqual(chipTexts(s.dom.root), ['Owner is one of 1 character', 'Item contains trit', 'Item contains pyer']);
  byClass(s.dom.root, 'as-chip')[1]!.click();
  const d = ui.scrim(s.dom.root)!.childNodes[0]!;
  elements(d).filter((x) => x.tagName === 'input')[0]!.value = 'tritanium';
  const sent = s.workers.at(-1)!.queries.length;
  await hideA(s);
  assert.ok(ui.scrim(s.dom.root), 'precondition: the dialog is still open');
  return { s, d, sent };
}
const noAAfter = (s: Synced, sent: number): void => {
  const after = s.workers.at(-1)!.queries.slice(sent);
  assert.ok(after.length > 0, 'the page asked again');
  assert.ok(after.every((q) => !q.includes(String(A))), after.join('\n'));
};

test('I6 J2: a hide under an open entry dialog: Apply replaces the entry the dialog was opened on; the others stay; no query names A', { timeout: 120_000 }, async () => {
  const { s, d, sent } = await dialogOverHide();
  ui.button(d, 'Apply').click();
  await advance(s.h, 3000);
  assert.equal(ui.scrim(s.dom.root), undefined, 'the dialog closed');
  assert.deepEqual(chipTexts(s.dom.root), ['Item contains tritanium', 'Item contains pyer']);
  noAAfter(s, sent);
  s.app.stop();
});

test('I6 J2: a hide under an open entry dialog: Remove takes off the entry the dialog was opened on', { timeout: 120_000 }, async () => {
  const { s, d, sent } = await dialogOverHide();
  ui.button(d, 'Remove').click();
  await advance(s.h, 3000);
  assert.deepEqual(chipTexts(s.dom.root), ['Item contains pyer']);
  noAAfter(s, sent);
  s.app.stop();
});

test('I6 J2: a hide under an open entry dialog: Cancel leaves the filter without A once the dialog is closed', { timeout: 120_000 }, async () => {
  const { s, d, sent } = await dialogOverHide();
  ui.button(d, 'Cancel').click();
  await advance(s.h, 3000);
  assert.deepEqual(chipTexts(s.dom.root), ['Item contains trit', 'Item contains pyer']);
  noAAfter(s, sent);
  assert.match(String(rowsOf(s.h, 'ui_state', "WHERE key = 'filter:items'")[0]!.value), /^\{"all":\[\{"col":"name"/, 'the live filter is kept without the owner entry');
  s.app.stop();
});

test('I6 J2: Load during the hide-to-delete window: the saved owner refs of A still exist, the filter on screen and the query hold B only', { timeout: 120_000 }, async () => {
  const s = await world();
  await hideA(s);
  const sent = s.workers.at(-1)!.queries.length;
  const m = await savedMenu(s.h, s.dom.root);
  assert.deepEqual(m.names, ['Minerals of the pair'], 'precondition: the refs of A are still there (no loss counted)');
  byClass(m.node, 'as-mi')[0]!.click();
  await advance(s.h, 3000);
  assert.deepEqual(chipTexts(s.dom.root), ['Item contains trit', 'Owner is one of 1 character']);
  noAAfter(s, sent);
  assert.match(String(rowsOf(s.h, 'ui_state', "WHERE key = 'filter:items'")[0]!.value), /"n":1\}/);
  s.app.stop();
});

test('I6 J2: mount with A no longer listed but its live owner refs still stored: the first list already holds B only', { timeout: 120_000 }, async () => {
  const s = await world(); // seedLocal: the live filter "Item contains trit, Owner is one of A, B" with owner refs of both
  s.app.stop();
  s.h.characters.set([{ id: B, name: NAMES[B]! }]);
  const dom = makeDom();
  const workers: FakeWorker[] = [];
  let first: string[] | null = null;
  const app = await boot(s.h, dom.doc, dom.root, { list: { createWorker: () => {
    const w = new FakeWorker();
    workers.push(w);
    let page: ((e: { data: unknown }) => void) | null = null;
    Object.defineProperty(w, 'onmessage', {
      get: () => page,
      set: (f: typeof page) => { page = f && ((e) => { f(e); if (first === null && (e.data as { type?: string }).type === 'result') first = chipTexts(dom.root); }); },
    });
    return w;
  } } });
  await advance(s.h, 30_000);
  assert.deepEqual(first, ['Item contains trit', 'Owner is one of 1 character'], 'the chips of the first answer');
  assert.ok(workers.length > 0 && workers.every((w) => w.queries.every((q) => !q.includes(String(A)))), workers.flatMap((w) => w.queries).join('\n'));
  assert.deepEqual(chipTexts(dom.root), ['Item contains trit', 'Owner is one of 1 character']);
  app.stop();
});

test('I6 J2: the query without A fails: the filter that comes back is the last good one without A', { timeout: 120_000 }, async () => {
  const s = await world();
  byClass((await savedMenu(s.h, s.dom.root)).node, 'as-mi')[0]!.click();
  await advance(s.h, 3000);
  assert.deepEqual(chipTexts(s.dom.root), ['Item contains trit', 'Owner is one of 2 characters'], 'precondition: the last good filter names A and B');
  const w = s.workers.at(-1)!;
  await advance(s.h, T_START + CHECK_INTERVAL_MS - 5000 - s.h.clock.now());
  // From here the Worker holds the queries, as a Worker stuck in a pattern that runs away; the list client's watchdog stops it and
  // answers the newest query as pattern_timeout, as the Worker answers a pattern that ran too long; a fresh Worker takes the next queries.
  const held: { gen: number; conds?: unknown }[] = [];
  w.postMessage = (m: unknown): void => { if ((m as { type?: string }).type === 'query') held.push(m as never); };
  await hideA(s);
  assert.ok(held.length > 0, 'precondition: the page asked again after the hide');
  assert.ok(w.terminated && s.workers.at(-1) !== w, 'the watchdog replaced the stuck Worker');
  await advance(s.h, 3000);
  assert.deepEqual(chipTexts(s.dom.root), ['Item contains trit', 'Owner is one of 1 character']);
  assert.ok(held.every((q) => !JSON.stringify(q.conds ?? null).includes(String(A))), 'no held query names A');
  noAAfter(s, 0);
  s.app.stop();
});

test('I6 J2: a hide under an open entry dialog, then the Worker stops the applied pattern: the dialog stays on its entry, the next Apply replaces it', { timeout: 120_000 }, async () => {
  const { s, d, sent } = await dialogOverHide();
  const w = s.workers.at(-1)!;
  const held: { gen: number }[] = [];
  const post = w.postMessage.bind(w);
  let hold = true;
  w.postMessage = (m: unknown): void => { if (hold && (m as { type?: string }).type === 'query') held.push(m as never); else post(m); };
  ui.button(d, 'Apply').click();
  await advance(s.h, 1000);
  assert.equal(held.length, 1, 'precondition: Apply asked once');
  hold = false;
  w.onmessage!({ data: { type: 'error', gen: held[0]!.gen, code: 'pattern_timeout', text: PATTERN_TIMEOUT_TEXT } });
  await advance(s.h, 3000);
  assert.ok(ui.scrim(s.dom.root), 'the dialog stays open on the sentence');
  ui.button(d, 'Apply').click();
  await advance(s.h, 3000);
  assert.equal(ui.scrim(s.dom.root), undefined, 'the dialog closed');
  assert.deepEqual(chipTexts(s.dom.root), ['Item contains tritanium', 'Item contains pyer']);
  noAAfter(s, sent);
  s.app.stop();
});

/** A whole-number occurrence of `id` in `text` (not part of a longer number). */
const holdsId = (text: string, id: number): boolean => new RegExp(`(^|\\D)${id}(\\D|$)`).test(text);
const tabOf = (root: FakeNode, label: string): FakeNode => byClass(root, 'as-tab').find((t) => t.textContent.includes(label))!;
/** Ctrl+E, then "This view as CSV…": the file the Export menu writes for the shown tab; '' when the tab shows no row (the entry is disabled, no file). */
async function exportShown(s: Synced): Promise<string> {
  const doc = (s.dom as ReturnType<typeof makeDom>).doc;
  const before = s.h.files.files.length;
  const ctrlE = (): void => { for (const f of doc.listeners.get('keydown') ?? []) f({ key: 'e', ctrlKey: true, target: doc.activeElement, defaultPrevented: false, preventDefault() {} } as never); };
  ctrlE();
  const entry = byClass(byClass(s.dom.root, 'as-menu')[0]!, 'as-mi').find((b) => b.textContent.startsWith(S43.thisView))!;
  if (entry.getAttribute('aria-disabled') === 'true') { ctrlE(); return ''; }
  s.h.files.gesture();
  entry.click();
  await advance(s.h, 2000, 100);
  assert.equal(s.h.files.files.length, before + 1, 'the export wrote a file');
  return s.h.files.files.at(-1)!.text();
}

/**
 * The Orders tab opened 30 s before the guard's next check (every CHECK_INTERVAL_MS from boot at T_START): its read is drawn then, so its 60 s tick
 * (RELATIVE_REDRAW_MS) is due 30 s after the check, and a read of the tab in the second around the check is the guard's onHide refresh (main.ts) alone.
 */
async function showOrdersBeforeCheck(s: Synced): Promise<number> {
  const check = T_START + CHECK_INTERVAL_MS;
  assert.ok(s.h.clock.now() < check - 30_000 - RELATIVE_REDRAW_MS, 'precondition: the first sync ended well before the guard\'s check');
  await advance(s.h, check - 30_000 - s.h.clock.now());
  tabOf(s.dom.root, SHELL.tabs.orders).click();
  await advance(s.h, 2000);
  return check;
}

test('I6: host delete off: once the guard hides A, the business tabs (Orders, Jobs, Blueprints, Wallet, Contracts) and their CSV hold nothing of A, by name or by id; the open tab reads again at once', { timeout: 120_000 }, async () => {
  const s = await syncedWorld();
  const check = await showOrdersBeforeCheck(s);
  const main = (): string => byClass(s.dom.root, 'as-main')[0]!.textContent;
  assert.ok(main().includes(NAMES[A]!), 'precondition: Orders shows the orders of A');
  assert.ok((await exportShown(s)).includes(NAMES[A]!), 'precondition: the Orders CSV holds A');
  await advance(s.h, check - 1000 - s.h.clock.now(), 500);
  assert.ok(main().includes(NAMES[A]!), 'precondition: just before the check, A is listed and shown');
  s.h.characters.set([{ id: B, name: NAMES[B]! }]);
  // The guard's check hides A; the Orders tab stays open and reads again, at once: A's holders leave the list (its data change) and the guard's onHide
  // refreshes the tab (main.ts; the next test proves that path alone). No tick of the tab and no run of its kind is due in these 2.5 s.
  await advance(s.h, 2500, 500);
  assert.ok(!main().includes(NAMES[A]!) && !holdsId(main(), A), `Orders drops A at the guard's hide: ${main()}`);
  assert.ok(Object.keys(ownedLeft(s.h, A)).length > 0, 'hidden, not yet deleted');
  for (const label of [SHELL.tabs.orders, SHELL.tabs.jobs, SHELL.tabs.blueprints, SHELL.tabs.wallet, SHELL.tabs.contracts]) {
    if (label !== SHELL.tabs.orders) { tabOf(s.dom.root, label).click(); await advance(s.h, 2000, 500); }
    const text = main();
    assert.ok(!text.includes(NAMES[A]!) && !holdsId(text, A), `${label} shows nothing of A: ${text}`);
    const csv = await exportShown(s);
    assert.ok(!csv.includes(NAMES[A]!) && !holdsId(csv, A), `the ${label} CSV holds nothing of A:\n${csv}`);
  }
  s.app.stop();
});

test('I6: the guard\'s hide reads the open business tab again even for a character with no assets (no holder of the list drops, so only the guard tells the tab)', { timeout: 120_000 }, async () => {
  const s = await syncedWorld();
  const D = 9003, NAME_D = 'Dain Orr';
  // D sells one item and holds no asset: it is in the Orders tab, never a holder of the list.
  const order = rowsOf(s.h, 'market_order', `WHERE owner_char_id = ${A} AND state = 'open' AND is_corporation = 0`)[0]!;
  const row = { ...order, owner_char_id: D, holder_id: D, order_id: 77_000_001 };
  s.h.db.raw.prepare(`INSERT INTO market_order (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row));
  s.h.characters.set([A, B, D].map((id) => ({ id, name: id === D ? NAME_D : NAMES[id]! })));
  const check = await showOrdersBeforeCheck(s);
  const main = (): string => byClass(s.dom.root, 'as-main')[0]!.textContent;
  assert.ok(main().includes(NAME_D), 'precondition: Orders shows the order of D');
  await advance(s.h, check - 1000 - s.h.clock.now(), 500);
  assert.ok(main().includes(NAME_D), 'precondition: just before the check, D is listed and shown');
  s.h.characters.set([A, B].map((id) => ({ id, name: NAMES[id]! })));
  // No tick of the tab and no run of its kind is due in these 2.5 s, and D holds no asset: only the guard's onHide reads the tab again.
  await advance(s.h, 2500, 500);
  assert.ok(rowsOf(s.h, 'market_order', `WHERE owner_char_id = ${D}`).length > 0, 'hidden, not yet deleted');
  assert.ok(!main().includes(NAME_D) && !holdsId(main(), D), `Orders drops D at the guard's hide: ${main()}`);
  assert.ok(main().includes(NAMES[A]!), 'A is still listed');
  s.app.stop();
});

test('I6 M2: Save… in the window between a hide and the pruned answer does not count the removed owner in the saved filter', { timeout: 120_000 }, async () => {
  const { s, d } = await dialogOverHide();
  ui.button(d, 'Cancel').click();
  // The prune after the close is a microtask and its answer another: the last good filter still names A when Save… opens.
  ui.button(s.dom.root, 'Save…').click();
  const dlg = ui.scrim(s.dom.root)!.childNodes[0]!;
  elements(dlg).filter((x) => x.tagName === 'input')[0]!.value = 'No ghost';
  ui.button(dlg, 'Save').click();
  await advance(s.h, 3000);
  const row = rowsOf(s.h, 'saved_filter', "WHERE name = 'No ghost'")[0];
  assert.ok(row, 'the filter was saved');
  assert.ok(!String(row.spec).includes('"owner"'), `the saved filter holds no owner condition: ${String(row.spec)}`);
  s.app.stop();
});

// ---- no place label and no Export menu outlive the guard's hide (an owner the host no longer lists is hidden at once) ----
/** Runs to 1 s before the guard's next check (every CHECK_INTERVAL_MS from boot at T_START); no tick or run of the shown tab falls in the next 2.5 s. */
async function beforeCheck(s: Synced): Promise<void> {
  await advance(s.h, T_START + CHECK_INTERVAL_MS - 1000 - s.h.clock.now(), 500);
}
const pressCtrlE = (s: Synced): void => {
  const doc = (s.dom as ReturnType<typeof makeDom>).doc;
  for (const f of doc.listeners.get('keydown') ?? []) f({ key: 'e', ctrlKey: true, target: doc.activeElement, defaultPrevented: false, preventDefault() {} } as never);
};
/** The Export menu is opened on the shown tab, then the guard hides A: the menu is gone, and no CSV of the view it was opened on can be written. */
async function menuOverHide(s: Synced): Promise<void> {
  await beforeCheck(s);
  pressCtrlE(s);
  const menu = byClass(s.dom.root, 'as-menu')[0];
  assert.ok(menu, 'precondition: the Export menu is open');
  const entry = byClass(menu, 'as-mi').find((b) => b.textContent.startsWith(S43.thisView))!;
  assert.notEqual(entry.getAttribute('aria-disabled'), 'true', 'precondition: the view has rows (of A too)');
  s.h.characters.set([{ id: B, name: NAMES[B]! }]);
  await advance(s.h, 2500, 500);
  assert.ok(Object.keys(ownedLeft(s.h, A)).length > 0, 'hidden, not yet deleted');
  const files = s.h.files.files.length;
  if (byClass(s.dom.root, 'as-menu').length > 0) { s.h.files.gesture(); entry.click(); await advance(s.h, 2000, 100); }
  assert.equal(s.h.files.files.length, files, 'no file of the view the menu was opened on (it may hold A)');
  assert.equal(byClass(s.dom.root, 'as-menu').length, 0, 'the guard\'s hide closed the menu');
  const csv = await exportShown(s);
  assert.ok(!csv.includes(NAMES[A]!) && !holdsId(csv, A), `a menu opened after the hide exports nothing of A:\n${csv}`);
}

test('I6 S: an Export menu of the Items tab opened before the guard hides A is closed at the hide: no CSV is picked from it', { timeout: 120_000 }, async () => {
  const s = await syncedWorld();
  await menuOverHide(s);
  s.app.stop();
});

test('I6 S: an Export menu of the Orders tab opened before the guard hides A is closed at the hide: no CSV is picked from it', { timeout: 120_000 }, async () => {
  const s = await syncedWorld();
  await showOrdersBeforeCheck(s);
  assert.ok(byClass(s.dom.root, 'as-main')[0]!.textContent.includes(NAMES[A]!), 'precondition: Orders shows the orders of A');
  await menuOverHide(s);
  s.app.stop();
});

test('I6 S: the guard\'s hide sends the list Worker its places again, and no place takes its name from the hidden owner\'s structure lookup', { timeout: 120_000 }, async () => {
  const s = await syncedWorld();
  assert.equal(rowsOf(s.h, 'structure', `WHERE owner_char_id = ${A} AND structure_id = ${STRUCTURE} AND state = 'ok'`).length, 1, 'precondition: A resolved the structure');
  assert.equal(rowsOf(s.h, 'structure', `WHERE owner_char_id = ${B}`).length, 0, 'precondition: B has no structure row');
  await beforeCheck(s);
  const w = s.workers.at(-1)!;
  const sent: { id: number; label: string }[][] = [];
  const post = w.postMessage.bind(w);
  w.postMessage = (m: unknown): void => { if ((m as { type?: string }).type === 'places') sent.push((m as { roots: { id: number; label: string }[] }).roots); post(m); };
  s.h.characters.set([{ id: B, name: NAMES[B]! }]);
  await advance(s.h, 2500, 500);
  assert.ok(Object.keys(ownedLeft(s.h, A)).length > 0, 'hidden, not yet deleted');
  assert.ok(sent.length > 0, 'the hide sent the places again (else the Worker keeps the old labels until a structures run)');
  const last = sent.at(-1)!;
  assert.ok(last.some((r) => r.id === STRUCTURE), 'precondition: the root is still stored (A is hidden, not deleted)');
  assert.ok(last.every((r) => !r.label.includes('Keepstar')), JSON.stringify(last.find((r) => r.id === STRUCTURE)));
  s.app.stop();
});

// ---- no stale place send, no throw in the hide hook that skips the drops, no list export or copy while a removed holder drops ----
const PLACE_NAMES_SQL = 'SELECT location_id, name, system_id FROM place_name';
const HOLDERS_SQL_START = 'SELECT s.owner_char_id, s.subject_id, s.data_as_of';
/** Holds the next read whose SQL starts with `sql` (default: the place names of readPlaces) until `release()`; every other read passes. */
function holdRead(s: Synced, sql = PLACE_NAMES_SQL): { release(): void; held(): boolean } {
  const query = s.h.db.query.bind(s.h.db);
  let armed = true, held = false, open: () => void = () => {};
  const gate = new Promise<void>((r) => { open = r; });
  s.h.db.query = async (p) => {
    if (armed && p.sql.startsWith(sql)) { armed = false; held = true; await gate; }
    return query(p);
  };
  return { release: () => open(), held: () => held };
}
function recordPlaces(s: Synced): { id: number; label: string }[][] {
  const w = s.workers.at(-1)!;
  const sent: { id: number; label: string }[][] = [];
  const post = w.postMessage.bind(w);
  w.postMessage = (m: unknown): void => { if ((m as { type?: string }).type === 'places') sent.push((m as { roots: { id: number; label: string }[] }).roots); post(m); };
  return sent;
}

test('I6 T: a places read started before the guard hides A and answered after the hide\'s own send sends nothing: the last places hold no name of A\'s lookup', { timeout: 120_000 }, async () => {
  const s = await syncedWorld();
  await beforeCheck(s);
  const sent = recordPlaces(s);
  const hold = holdRead(s);
  void s.app.engine!.events.emit({ type: 'run-end', result: 'ok', job: { kind: 'structures', ownerCharId: B, subjectId: B } } as never);
  await advance(s.h, 10, 10);
  assert.ok(hold.held(), 'precondition: the structures run\'s places read (both owners listed) is held');
  s.h.characters.set([{ id: B, name: NAMES[B]! }]);
  await advance(s.h, 2500, 500);
  assert.ok(sent.length > 0, 'precondition: the hide sent its places');
  hold.release();
  await advance(s.h, 2000, 500);
  const last = sent.at(-1)!;
  assert.ok(last.some((r) => r.id === STRUCTURE), 'precondition: the root is still stored (A is hidden, not deleted)');
  assert.ok(last.every((r) => !r.label.includes('Keepstar')), JSON.stringify(last.find((r) => r.id === STRUCTURE)));
  s.app.stop();
});

test('I6 T: an Export menu whose close throws at the hide does not stop the drops: the list holds B only', { timeout: 120_000 }, async () => {
  const s = await syncedWorld();
  await beforeCheck(s);
  pressCtrlE(s);
  assert.ok(byClass(s.dom.root, 'as-menu')[0], 'precondition: the Export menu is open');
  const btn = elements(s.dom.root).find((n) => n.getAttribute('aria-haspopup') === 'menu' && n.getAttribute('aria-expanded') === 'true')!;
  (btn as unknown as { focus(): void }).focus = () => { throw new Error('focus refused'); };
  s.h.characters.set([{ id: B, name: NAMES[B]! }]);
  await advance(s.h, 2500, 500);
  assert.equal(listCount(s.dom.root), 300, 'the list holds the 300 items of B only');
  assert.ok(!pageText(s.dom.root).includes(NAMES[A]!));
  s.app.stop();
});

test('I6 T: while the hide reads the holders again (A\'s rows still in the Worker), the Export menu offers no view and Ctrl+C copies nothing', { timeout: 120_000 }, async () => {
  const s = await syncedWorld();
  await beforeCheck(s);
  const written: string[] = [];
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async (t: string) => { written.push(t); } } }, configurable: true, writable: true });
  try {
    const hold = holdRead(s, HOLDERS_SQL_START);
    s.h.characters.set([{ id: B, name: NAMES[B]! }]);
    await advance(s.h, 2500, 500);
    assert.ok(hold.held(), 'precondition: the hide\'s holders read is held (nothing of A has left the Worker)');
    const grid = byClass(s.dom.root, 'as-grid')[0]!;
    grid.fire('keydown', { key: 'a', ctrlKey: true } as never);
    grid.fire('keydown', { key: 'c', ctrlKey: true } as never);
    await advance(s.h, 2000, 100);
    assert.equal(written.length, 0, 'no copy while the drop runs');
    pressCtrlE(s);
    const entry = byClass(byClass(s.dom.root, 'as-menu')[0]!, 'as-mi').find((b) => b.textContent.startsWith(S43.thisView))!;
    assert.equal(entry.getAttribute('aria-disabled'), 'true', 'no view to export while the drop runs');
    pressCtrlE(s);
    hold.release();
    await advance(s.h, 2000, 500);
    const csv = await exportShown(s);
    assert.ok(csv !== '' && !csv.includes(NAMES[A]!) && !holdsId(csv, A), 'once dropped, the view exports B only');
  } finally {
    if (had) Object.defineProperty(globalThis, 'navigator', had); else delete (globalThis as { navigator?: unknown }).navigator;
  }
  s.app.stop();
});
