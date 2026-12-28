// The page wiring behind the shell: the status line follows the engine's events, Details opens the sync details dialog with its three hooks wired to the
// engine, the shell's Sync button calls Sync now, and the end of a cycle is announced politely (board-sync): `Sync finished. <n> characters updated.`
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from '../src/pages/main.js';
import { openStore } from '../src/store/store.js';
import { fakeHost } from './fakes/host.js';
import { SCOPE_ASSETS, SCOPE_WALLET, type EsiAssetRow } from './fakes/esi.js';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { textsOf } from './helpers/boards.js';
import { T0, pressStart } from './helpers/rig.js';

const ROW = (id: number): EsiAssetRow => ({ item_id: id, type_id: 34, quantity: 1, location_id: 60003760, location_flag: 'Hangar', location_type: 'station', is_singleton: false });

async function rig(o: { paused?: boolean; chars?: number } = {}) {
  const n = o.chars ?? 1;
  const chars = Array.from({ length: n }, (_, i) => ({ id: i + 1, name: i === 0 ? 'Dask Morrow' : `Char ${i + 1}` }));
  const h = fakeHost({ start: T0, characters: chars, settings: { hourlyDays: 90, syncPaused: o.paused ?? false } });
  for (const c of chars) h.esi.account(c.id, { scopes: [SCOPE_ASSETS, SCOPE_WALLET], assets: [ROW(c.id * 1000), ROW(c.id * 1000 + 1)] });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  await openStore(h.db);
  await pressStart(h);
  const dom = makeDom();
  const app = await boot(h, dom.doc, dom.root);
  return { h, dom, app };
}
const status = (root: FakeNode): string[] => textsOf(byClass(root, 'as-status')[0]!);
const polite = (root: FakeNode): string => (byClass(root, 'as-sr').find((n) => n.getAttribute('aria-live') === 'polite')?.textContent ?? '').trim();
const settle = async (h: { clock: { advance(ms: number): Promise<void> } }, ms = 300_000): Promise<void> => { for (let t = 0; t < ms; t += 1000) await h.clock.advance(1000); };

test('wiring: a full cycle shows Syncing while it runs, then Synced, and announces "Sync finished. 1 character updated." politely', async () => {
  const { h, dom, app } = await rig();
  const seen: string[] = [];
  app.engine!.events.on(() => { void Promise.resolve().then(() => seen.push(status(dom.root).join(' | '))); });
  await settle(h);
  assert.ok(seen.some((s) => /^Syncing 1 of 1 character · Dask Morrow: assets page 1 of 1/.test(s)), seen.join('\n'));
  const last = status(dom.root).join(' | ');
  assert.match(last, /^Synced at .* · 1 character · next update about /, last);
  assert.equal(polite(dom.root), 'Sync finished. 1 character updated.');
  app.stop();
});

test('wiring: cycle-end of 2 characters is announced with its count; the same count is not lost on a repeat', async () => {
  const { h, dom, app } = await rig({ paused: true, chars: 2 });
  await settle(h, 5000);
  app.engine!.events.emit({ type: 'cycle-end', characters: 2, updated: 2, upToDate: false, nextAssetDueAt: null });
  await h.clock.advance(1);
  assert.equal(polite(dom.root), 'Sync finished. 2 characters updated.');
  app.stop();
});

test('wiring: the Sync button in the shell calls Sync now of the engine', async () => {
  const { h, dom, app } = await rig({ paused: true });
  let calls = 0;
  app.engine!.syncNow = async () => { calls++; return 0; };
  const btn = byClass(dom.root, 'as-btn').find((b) => textsOf(b).includes('Sync now'))!;
  btn.click();
  await h.clock.advance(1);
  assert.equal(calls, 1);
  app.stop();
});

test('wiring: Details opens S37; Try again, Sync now and Close reach the engine; the status Details link and the dialog share one dialog', async () => {
  const { h, dom, app } = await rig({ paused: true });
  await settle(h, 5000);
  const tried: unknown[] = [];
  let syncs = 0;
  app.engine!.tryAgain = async (job) => { tried.push(job); return true; };
  app.engine!.syncNow = async () => { syncs++; return 0; };
  // the character needs re-authorising: the re-authorise banner (and its Details button) comes from the persisted row once the engine reports it
  h.db.raw.exec(`UPDATE sync_state SET state = 'reauth', last_ok_at = ${T0 - 3_600_000} WHERE kind = 'assets' AND owner_char_id = 1`);
  app.engine!.events.emit({ type: 'attention', job: { ownerCharId: 1, kind: 'assets', subjectId: 1 }, state: 'error', errorCode: '503' });
  await h.clock.advance(1);
  const dialogs = () => byClass(dom.root, 'as-scrim');
  assert.equal(dialogs().length, 0);
  openDetails(dom.root);
  assert.equal(dialogs().length, 1, 'S37 is open');
  openDetails(dom.root);
  assert.equal(dialogs().length, 1, 'a second Details press does not stack a second dialog');
  // a revoked sign-in is not helped by trying again: its row has no Try again button
  assert.equal(byClass(dialogs()[0]!, 'as-btn').filter((b) => (b.getAttribute('aria-label') ?? '').startsWith('Try again: Dask Morrow, Assets')).length, 0);
  // another job of the character failed: that row has one and it reaches the engine
  const tryBtn = byClass(dialogs()[0]!, 'as-btn').find((b) => (b.getAttribute('aria-label') ?? '').startsWith('Try again: Dask Morrow'))!;
  assert.ok(tryBtn, 'some row has Try again');
  tryBtn.click();
  assert.deepEqual(tried, [{ ownerCharId: 1, kind: 'asset_names', subjectId: 1 }]);
  byClass(dialogs()[0]!, 'primary')[0]!.click();
  assert.equal(syncs, 1);
  byClass(dialogs()[0]!, 'as-ib')[0]!.click();
  assert.equal(dialogs().length, 0, 'Close removes the dialog');
  openDetails(dom.root);
  assert.equal(dialogs().length, 1, 'it opens again after Close');
  app.stop();
});

test('wiring M2: Details does nothing while the export menu is open', async () => {
  const { h, dom, app } = await rig({ paused: true });
  await settle(h, 5000);
  h.db.raw.exec(`UPDATE sync_state SET state = 'reauth', last_ok_at = ${T0 - 3_600_000} WHERE kind = 'assets' AND owner_char_id = 1`);
  app.engine!.events.emit({ type: 'attention', job: { ownerCharId: 1, kind: 'assets', subjectId: 1 }, state: 'error', errorCode: '503' });
  await h.clock.advance(1);
  const exp = byClass(dom.root, 'as-btn').find((b) => textsOf(b).includes('Export'))!;
  exp.click();
  assert.equal(byClass(dom.root, 'as-menu').length, 1, 'precondition: the export menu is open');
  openDetails(dom.root);
  assert.equal(byClass(dom.root, 'as-scrim').length, 0, 'no S37 over the open menu');
  app.stop();
});

test('wiring M2: the list page and the business tabs share one packs loader: the page side reads and decodes the packs once', async () => {
  const { h, dom, app } = await rig();
  await settle(h, 120_000);
  const tab = byClass(dom.root, 'as-tab').find((b) => b.textContent === 'Orders');
  assert.ok(tab, 'the Orders tab is on the page');
  tab.click();
  await settle(h, 5000);
  // the engine's own index (main.ts packLoader) is one read; the list page and the business tabs together are one more, not two
  assert.equal(h.data.calls.filter((c) => c === 'sde.types').length, 2);
  assert.equal(h.data.calls.filter((c) => c === 'sde.universe').length, 2);
  app.stop();
});

/** Presses Details: the link in the status line or the button in the banner. */
function openDetails(root: FakeNode): void {
  const link = byClass(root, 'as-link').find((b) => b.textContent === 'Details') ?? byClass(root, 'as-btn').find((b) => b.textContent === 'Details');
  assert.ok(link, 'a Details control is on the page');
  link.click();
}

test('round 4: the price age in the status line moves on with the clock (every minute), so it agrees with the Worth legend', async () => {
  const { h, dom, app } = await rig();
  await settle(h, 60_000);
  const priceLine = (): string => status(dom.root).find((t) => t.startsWith('Prices:')) ?? '';
  assert.match(priceLine(), /fetched (just now|\d+ min ago)/, priceLine());
  await settle(h, 120_000);
  for (let k = 0; k < 3; k++) {
    const before = priceLine();
    await settle(h, 61_000);
    assert.notEqual(priceLine(), before, `a minute later the age text has changed (${before})`);
  }
  app.stop();
});

test('round 5 C1: a page torn down while the status tick is refreshing does not arm the tick again', async () => {
  const { h, app } = await rig();
  await settle(h, 5_000);
  const clock = h.clock as unknown as { setTimeout(f: () => void, ms: number): unknown };
  const orig = clock.setTimeout.bind(clock);
  const ticks: Array<() => void> = [];
  clock.setTimeout = (f, ms) => { if (ms === 60_000) ticks.push(f); return orig(f, ms); };
  await settle(h, 61_000); // a tick fires and re-arms: one captured arm
  const armed = ticks.length;
  assert.ok(armed >= 1, 'the tick re-arms while the page lives');
  ticks[armed - 1]!(); // the next tick runs by hand: its refresh is now in flight
  app.stop();
  await settle(h, 5_000);
  assert.equal(ticks.length, armed, 'no new tick after the page was disposed');
});

test('wiring R3: the entry of a job stopped for this session shows in the status line, and its Try again reaches the engine with that job', async () => {
  const { h, dom, app } = await rig({ paused: true });
  await settle(h, 5000);
  const tried: unknown[] = [];
  app.engine!.tryAgain = async (job) => { tried.push(job); return true; };
  const snap = app.engine!.snapshot.bind(app.engine!);
  const job = { ownerCharId: 1, kind: 'wallet' as const, subjectId: 1 };
  app.engine!.snapshot = () => ({ ...snap(), stopped: [{ job, by: 'store', code: 'internal', note: null }] });
  app.engine!.events.emit({ type: 'run-end', job, result: 'failed', state: null, errorCode: 'internal', note: 'store' });
  await h.clock.advance(1);
  assert.ok(status(dom.root).includes('Dask Morrow: Wallet is stopped for this session. Assets could not save the last update.'), status(dom.root).join(' | '));
  byClass(byClass(dom.root, 'as-status')[0]!, 'as-btn').find((b) => textsOf(b).includes('Try again'))!.click();
  assert.deepEqual(tried, [job]);
  app.stop();
});
