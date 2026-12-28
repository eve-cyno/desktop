// The Wallet Journal filter over 100 000 rows: a `contains` and a date entry, run on the page by the tab's filter (no Worker). The time is printed, not gated;
// the answer is checked and the run must finish inside the large-test timeout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDom } from './fakes/dom.js';
import { createTabFilter, journalRow } from '../src/pages/business-filter.js';
import { serializeFilter } from '../src/logic/ownerref.js';
import { liveFilterRef } from '../src/store/ownerref.js';
import type { Store } from '../src/store/store.js';
import type { JournalLine } from '../src/view/wallet.js';

const NOW = Date.UTC(2026, 10, 9, 14, 20);
const N = 100_000;
const TYPES = ['player_trading', 'contract_price', 'bounty_prizes', 'market_transaction', 'player_donation'];

test('FL: 100 000 journal rows, Type contains Contract and Time in the last 30 days', async () => {
  const { doc, root } = makeDom();
  const spec = {
    all: [
      { col: 'type', cond: { type: 'text' as const, op: 'contains' as const, value: 'contract' } },
      { col: 'time', cond: { type: 'date' as const, op: 'lastDays' as const, n: 30 } },
    ],
  };
  const json = serializeFilter(spec, liveFilterRef('journal')).json;
  const store = { async all(q: { name: string }) { return q.name === 'filter.live.load' ? { columns: ['value'], rows: [[json]] } : { columns: [], rows: [] }; }, async write() { return []; } } as unknown as Store;
  const tf = createTabFilter({ doc, store, clock: { now: () => NOW }, view: 'journal', tab: 'Wallet', root: () => root, before: () => null, announce: () => undefined, isDead: () => false, changed: () => undefined });
  await tf.load();
  tf.sync([{ id: 1, name: 'Aster' }], { basis: 'local', now: NOW, timeZone: 'UTC' });
  const lines: JournalLine[] = Array.from({ length: N }, (_, i) => ({
    id: i + 1, owner: 'Aster', at: NOW - i * 60_000, refType: TYPES[i % TYPES.length]!, amount: i, balance: i, description: null, reason: null,
  }));
  const t0 = performance.now();
  const pass = tf.pass(lines, journalRow);
  const ms = Math.round(performance.now() - t0);
  const want = lines.filter((l) => l.refType === 'contract_price' && l.at >= NOW - 30 * 86_400_000).length;
  assert.equal(pass?.size, want);
  assert.ok(want > 0 && want < N);
  console.log(`business-filter large: ${N} journal rows, contains + date entry: ${ms} ms, ${want} rows pass`);
});
