// The Worth switch follows the scope's mask; maskOf keeps corporation holders out of a scope of characters; Orders and Jobs offer
// `Corp: <name>` as an owner (in memory only); one help line for several off corporations; one holder per corporation (its reader's).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maskOf } from '../src/pages/scope-state.js';
import { createWorthPage, REFRESH_DEBOUNCE_MS, type WorthFeed } from '../src/pages/worth-page.js';
import { readHolders, type HolderInfo } from '../src/pages/list-feed.js';
import { takeValuePointsForAll } from '../src/sync/valuepoint.js';
import { createBusinessPage } from '../src/pages/business-page.js';
import { openScopeMenu, type CorpMenuEntry } from '../src/view/scope.js';
import { makeDom, byClass, elements, type FakeNode } from './fakes/dom.js';
import { el } from '../src/view/dom.js';
import { CORP_A, READER_A, STANDBY_A, rig, type Rig } from './helpers/corp-rig.js';
import { filterKey, liveFilterRef, liveFilterStatements } from '../src/store/ownerref.js';
import { serializeFilter } from '../src/logic/ownerref.js';

async function world(): Promise<{ r: Rig; holders: HolderInfo[] }> {
  const r = await rig();
  r.h.db.raw.prepare("INSERT INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at, last_ok_at, data_as_of) VALUES (?, 'assets', ?, 'ok', 1, 1, 1)").run(READER_A, READER_A);
  return { r, holders: await readHolders(r.store, r.chars) };
}

test('maskOf: a scope of the reader leaves the corporation holder out; a corporation scope is that holder alone; null is every holder', async () => {
  const { holders } = await world();
  const person = holders.find((h) => h.corpRank === undefined)!, corp = holders.find((h) => h.corpRank !== undefined)!;
  assert.equal(corp.ownerCharId, READER_A, 'the corporation holder is owned by the reader the scope names');
  assert.deepEqual(maskOf([READER_A], holders), [person.idx]);
  assert.deepEqual(maskOf([CORP_A], holders, CORP_A), [corp.idx]);
  assert.deepEqual(maskOf([READER_A], holders, CORP_A), [corp.idx]);
  assert.equal(maskOf(null, holders), null);
});

test('Worth: with a scope of characters the switch and the corporation note are gone and a stored corp sums the characters; with the corporation in the scope they show', async () => {
  const { r, holders } = await world();
  const person = holders.find((h) => h.corpRank === undefined)!, corp = holders.find((h) => h.corpRank !== undefined)!;
  r.h.db.raw.prepare("INSERT INTO ui_state (key, value) VALUES ('worth:of', 'corp')").run();
  const msgs: { mask: number[] }[] = [];
  const feed: WorthFeed = { client: { worth: (m) => msgs.push(m as never), onMessage: () => undefined }, holders, scope: { mask: [person.idx], characters: 1 } };
  const { doc, root } = makeDom();
  const page = createWorthPage({ host: r.h, store: r.store, doc, shell: { main: root, activeTab: 'worth' } as never, events: r.engine.events, feed: () => feed });
  const tick = async (): Promise<void> => { for (let i = 0; i < 5; i++) await r.h.clock.advance(REFRESH_DEBOUNCE_MS); };
  page.show(); await tick();
  assert.equal(byClass(root, 'as-wsw').length, 0);
  assert.deepEqual(msgs.at(-1)!.mask, [person.idx], 'the stored Corporation sums nothing of the characters');
  feed.scope = { mask: [person.idx, corp.idx], characters: 1 };
  page.dataChanged(); await tick();
  assert.equal(byClass(root, 'as-wsw').length, 1);
  assert.deepEqual(msgs.at(-1)!.mask, [corp.idx]);
  page.stop();
});

test('holders: a former reader\'s kept corp_assets row adds no second holder and no value point; the reader\'s does', async () => {
  const { r } = await world();
  r.h.db.raw.prepare("INSERT INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at, last_ok_at, data_as_of) VALUES (?, 'corp_assets', ?, 'no_role', 1, 1, 1)").run(STANDBY_A, CORP_A);
  const holders = await readHolders(r.store, r.chars);
  assert.equal(holders.filter((h) => h.holderId === CORP_A).length, 1);
  assert.equal(holders.find((h) => h.holderId === CORP_A)!.ownerCharId, READER_A);
  r.h.db.raw.prepare('UPDATE price_book SET fetched_at = ?, data_as_of = ? WHERE id = 1').run(r.h.clock.now(), r.h.clock.now());
  await takeValuePointsForAll(r.store, r.h.clock.now());
  assert.equal((r.h.db.raw.prepare("SELECT count(*) AS n FROM value_point WHERE holder_kind = 'corp' AND owner_char_id = ?").get(STANDBY_A) as { n: number }).n, 0);
});

test('scope menu: two off corporations draw one help line with one id, and every off entry is described by it', () => {
  const { doc, root } = makeDom();
  const anchor = el(doc, 'button', { type: 'button' }, ['All']);
  root.appendChild(anchor);
  const off = (id: number, name: string): CorpMenuEntry => ({ id, name, state: 'off', reader: null, enabled: [], dataAt: null });
  openScopeMenu(doc, {
    host: root, before: null, anchor, view: 'items', all: true, groups: [], saved: [], characters: [{ id: 1, name: 'Aster Quill' }], checked: 'all', corporations: [off(5, 'One'), off(6, 'Two')], onPick: () => undefined, onClose: () => undefined,
  } as never);
  const helps = byClass(root as FakeNode, 'as-mhelp');
  assert.equal(helps.length, 1);
  const withHelp = elements(root as FakeNode).filter((n) => n.getAttribute('aria-describedby') === 'cp-help');
  assert.equal(withHelp.length, 2);
});

test('Orders: the owner choices include Corp: <name>; a filter on the corporation shows its rows', async () => {
  const r = await rig();
  const doc = makeDom().doc;
  const main = doc.createElement('div'); main.setAttribute('class', 'as-main'); main.setAttribute('role', 'tabpanel');
  const rootEl = doc.createElement('div'); rootEl.appendChild(main);
  const s = serializeFilter({ all: [{ col: 'owner', cond: { type: 'owner', op: 'oneOf', ownerIds: [CORP_A] } }] }, liveFilterRef('orders'));
  await r.store.write('test.filter', liveFilterStatements(filterKey('orders'), 'orders', s.json, s.refs));
  const page = createBusinessPage({ host: r.h, store: r.store, doc, shell: { main, root: rootEl, announcer: { polite: () => undefined, region: null } } as never, events: r.engine.events });
  page.show('orders');
  await r.h.clock.advance(200); for (let i = 0; i < 40; i++) await new Promise((res) => setImmediate(res));
  const count = byClass(main as FakeNode, 'as-count')[0]?.textContent ?? '';
  assert.match(count, /^3 of 3 orders/, count);
  page.stop();
});

test('Worth: a corporation scope sums its holder whatever worth:of says, and draws no switch', async () => {
  const { r, holders } = await world();
  const corp = holders.find((h) => h.corpRank !== undefined)!;
  r.h.db.raw.prepare("INSERT INTO ui_state (key, value) VALUES ('worth:of', 'personal')").run();
  const msgs: { mask: number[] }[] = [];
  const feed: WorthFeed = { client: { worth: (m) => msgs.push(m as never), onMessage: () => undefined }, holders, scope: { mask: [corp.idx], characters: 1 } };
  const { doc, root } = makeDom();
  const page = createWorthPage({ host: r.h, store: r.store, doc, shell: { main: root, activeTab: 'worth' } as never, events: r.engine.events, feed: () => feed });
  const tick = async (): Promise<void> => { for (let i = 0; i < 5; i++) await r.h.clock.advance(REFRESH_DEBOUNCE_MS); };
  page.show(); await tick();
  assert.deepEqual(msgs.at(-1)!.mask, [corp.idx], 'the corporation holder is summed, not nothing');
  assert.equal(byClass(root, 'as-wsw').length, 0, 'no Personal / Corporation / Both switch for a corporation alone');
  page.stop();
});

test('Orders: a live filter that names a corporation reports it as lost at the next start (never stored, P3), with the removed-character wording', async () => {
  const r = await rig();
  const doc = makeDom().doc;
  const main = doc.createElement('div'); main.setAttribute('class', 'as-main'); main.setAttribute('role', 'tabpanel');
  const rootEl = doc.createElement('div'); rootEl.appendChild(main);
  const s = serializeFilter({ all: [{ col: 'owner', cond: { type: 'owner', op: 'oneOf', ownerIds: [CORP_A] } }] }, liveFilterRef('orders'));
  await r.store.write('test.filter', liveFilterStatements(filterKey('orders'), 'orders', s.json, [])); // as the page writes it: the count, no corporation ref
  const said: string[] = [];
  const page = createBusinessPage({ host: r.h, store: r.store, doc, shell: { main, root: rootEl, announcer: { polite: (t: string) => said.push(t), region: null } } as never, events: r.engine.events });
  page.show('orders');
  await r.h.clock.advance(200); for (let i = 0; i < 40; i++) await new Promise((res) => setImmediate(res));
  assert.ok(said.includes('(1 character removed)'), said.join(' | '));
  page.stop();
});
