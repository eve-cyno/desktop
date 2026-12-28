// Once the feed has set a status text and later has nothing to say (the last character removed, a backup without a sync restored), the old
// `Assets: synced <time>` must be replaced by `Assets: not synced`. A first push with nothing to say also sets `Assets: not synced`: the host keeps the text of an earlier session across a page reload and a plugin restart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { surfaceFeed, ITEM_ID } from '../src/pages/surface-feed.js';
import { S46 } from '../src/strings.js';
import type { StatusInput, StatusRow } from '../src/logic/statusline.js';

const NOW = 1_800_000_000_000;
const row = (id: number): StatusRow => ({ ownerCharId: id, kind: 'assets', subjectId: id, state: 'ok', lastOkAt: NOW - 60_000, lastTryAt: NOW - 60_000, errorCode: null, nextDueAt: null } as unknown as StatusRow);
const input = (ids: number[]): StatusInput => ({ rows: ids.map(row), price: null, names: new Map(ids.map((i) => [i, `C${i}`])), now: NOW, basis: 'utc', timeZone: 'UTC', staleHours: 6, syncPaused: false, cycle: null, running: new Set(), upToDate: null });

function rig() {
  const sets: Array<{ id: string; text: string }> = [];
  let t = NOW;
  const host = {
    tile: { setSummary: async () => undefined },
    status: { set: async (v: { id: string; text: string }) => { sets.push(v); } },
    clock: { now: () => t, setTimeout: () => 0, clearTimeout: () => undefined, timeZone: 'UTC' },
  };
  const store = { all: async () => ({ rows: [] }) };
  return { sets, feed: surfaceFeed(host as never, store as never) };
}

test('L-2: a push with nothing to say after a synced text replaces the stale text; a first push with nothing says not synced, once', async () => {
  const r = rig();
  await r.feed.update(input([]));
  assert.deepEqual(r.sets, [{ id: ITEM_ID, text: S46.item.notSynced }], 'a stale text of an earlier session goes at boot');
  await r.feed.update(input([1, 2]));
  assert.equal(r.sets.length, 2);
  assert.match(r.sets[1]!.text, /^Assets: synced /);
  await r.feed.update(input([]));
  assert.deepEqual(r.sets.at(-1), { id: ITEM_ID, text: S46.item.notSynced });
  assert.equal(r.sets.length, 3);
  await r.feed.update(input([]));
  assert.equal(r.sets.length, 3, 'said once');
});
