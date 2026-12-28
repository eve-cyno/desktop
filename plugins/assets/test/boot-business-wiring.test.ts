// Boot-level wiring of the business tabs: the prune refreshes the open business tab (main.ts `pruned: () => business.refresh()`), and the page's minute timer
// reads the open business tab again (business-page.ts armTick). Both are checked through the page `boot` builds, by what the tab reads from the database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from '../src/pages/main.js';
import { openStore } from '../src/store/store.js';
import { fakeHost } from './fakes/host.js';
import { makeDom, byClass, type FakeNode, type FakeDocument } from './fakes/dom.js';
import { FakeWorker } from './helpers/fake-worker.js';
import { T0, pressStart } from './helpers/rig.js';
import { seedWorth, worthFixture, CHAR_A, CHAR_B } from './fixtures/worth.js';

const MB = 1024 * 1024;
async function rig(usageBytes: number) {
  const h = fakeHost({ start: T0, characters: [{ id: CHAR_A, name: 'Aster' }, { id: CHAR_B, name: 'Corva' }], timeZone: 'UTC' });
  (h.db as unknown as { usage: () => Promise<{ bytes: number; quotaBytes: number }> }).usage = async () => ({ bytes: usageBytes, quotaBytes: 1024 * MB });
  await openStore(h.db);
  await pressStart(h);
  seedWorth(h.db, worthFixture());
  // a finished journal entry far older than every prune choice
  h.db.raw.prepare('INSERT INTO journal (owner_char_id, holder_id, division, id, at, ref_type, amount, balance, description, reason) VALUES (?1, ?1, 1, 77, ?2, ?3, 1, 1, ?4, ?5)')
    .run(CHAR_A, T0 - 800 * 86_400_000, 'player_trading', 'old entry', '');
  const journalReads: number[] = [];
  const query = h.db.query.bind(h.db);
  h.db.query = ((p: { sql: string }) => { if (/^SELECT owner_char_id, holder_id, division, id, at, ref_type/.test(p.sql)) journalReads.push(h.clock.now()); return query(p as never); }) as typeof h.db.query;
  const dom = makeDom();
  const app = await boot(h, dom.doc, dom.root, { list: { createWorker: () => new FakeWorker() } });
  const r = { h, dom, app, doc: dom.doc as FakeDocument, root: dom.root, journalReads };
  await settle(r, 10_000);
  return r;
}
type Rig = Awaited<ReturnType<typeof rig>>;
const settle = async (r: Pick<Rig, 'h'>, ms: number): Promise<void> => { for (let t = 0; t < ms; t += 1000) await r.h.clock.advance(1000); };
function press(doc: FakeDocument, target: FakeNode, key: string, mods: { ctrlKey?: boolean }): void {
  let stopped = false;
  const ev = { type: 'keydown', key, target, defaultPrevented: false, ...mods, preventDefault() { ev.defaultPrevented = true; }, stopPropagation() { stopped = true; } };
  for (let n: FakeNode | null = target; n && !stopped; n = n.parentNode) for (const f of n.listeners.get('keydown') ?? []) f(ev as never);
  if (!stopped) for (const f of doc.listeners.get('keydown') ?? []) f(ev as never);
}
const walletTab = async (r: Rig): Promise<void> => {
  const tab = byClass(r.root, 'as-tab')[0]!;
  tab.focus();
  press(r.doc, tab, '8', { ctrlKey: true });
  await settle(r, 3_000);
};

test('boot: Delete in the S29 banner reads the open business tab again (the prune refreshes it)', async () => {
  const r = await rig(840 * MB);
  await walletTab(r);
  assert.equal(byClass(r.root, 'as-tab')[7]!.getAttribute('aria-selected'), 'true', 'Wallet is open');
  const banner = byClass(r.root, 'as-banner').find((b) => b.textContent.includes('Assets uses 840 MB'));
  assert.ok(banner, 'the S29 question shows at 82 %');
  const before = r.journalReads.length;
  assert.ok(before > 0, 'the Wallet tab read the journal');
  byClass(banner!, 'danger')[0]!.click();
  await settle(r, 2_000); // inside one minute: the page timer has not fired
  assert.equal(Number((r.h.db.raw.prepare('SELECT COUNT(*) AS n FROM journal WHERE id = 77').get() as { n: number }).n), 0, 'the old entry is pruned');
  assert.ok(r.journalReads.length > before, 'the open tab read the journal again after the prune');
  r.app.stop();
});

test('boot: the minute redraw reads the open business tab again at least once a minute, and a hidden tab is not read', async () => {
  const r = await rig(100 * MB);
  await walletTab(r);
  const from = r.h.clock.now() - 3_000; // the tab was shown in the 3 s just settled
  await settle(r, 190_000);
  const times = r.journalReads.filter((t) => t >= from);
  assert.ok(times.length >= 3, `three minutes, at least three reads (got ${times.length})`);
  // other events (a sync run ending) also read the tab; the page timer alone guarantees a read within every minute (RELATIVE_REDRAW_MS)
  const gaps = times.map((t, i) => t - (i === 0 ? from : times[i - 1]!)).concat(r.h.clock.now() - times.at(-1)!);
  assert.ok(Math.max(...gaps) <= 61_000, `no gap above a minute between reads: ${gaps.join(', ')}`);
  // leaving the tab stops the reads
  const tab = byClass(r.root, 'as-tab')[0]!;
  tab.focus();
  press(r.doc, tab, '1', { ctrlKey: true });
  await settle(r, 3_000);
  const b = r.journalReads.length;
  await settle(r, 130_000);
  assert.equal(r.journalReads.length, b, 'a hidden tab is not read');
  r.app.stop();
});
