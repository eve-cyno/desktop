// The item-picture loader against the host's real TypeIcons class (bucket of 64 network fetches with 8 a second, a disk cache that costs nothing, a memory of failures), with a
// fake network and one fake clock. The cases are the ones a list or a scroll meets on the first day (nothing on disk) and on the second (everything on disk).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TypeIcons } from '@eve-cyno/host/typeicons.js';
import { makeDom, type FakeNode } from './fakes/dom.js';
import { picVariant, type PicVariant } from '../src/logic/pictures.js';
import { createIconLoader, type IconClock, type IconLoader } from '../src/view/icons.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const IDS = new Set<number>(Array.from({ length: 6000 }, (_, i) => i + 1));

function world(o: { disk?: (id: number) => boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'icons-host-'));
  let t = 1_800_000_000_000, seq = 0;
  const timers = new Map<number, { at: number; f: () => void }>();
  const clock: IconClock = { now: () => t, setTimeout: (f, ms) => { timers.set(++seq, { at: t + ms, f }); return seq; }, clearTimeout: (h) => { timers.delete(h as number); } };
  const net = { down: false, calls: 0, missing: new Set<number>() };
  const fetch = async (url: string): Promise<unknown> => {
    net.calls++;
    const id = Number(/\/types\/(\d+)\//.exec(url)![1]);
    if (net.down) return { ok: false, error: 'offline' };
    if (net.missing.has(id)) return { ok: false, status: 404, error: 'http_status' };
    return { ok: true, status: 200, body: PNG, etag: null };
  };
  const mkHost = (): TypeIcons => new TypeIcons({ fetch: fetch as never, dir, now: () => t, typeIds: async () => IDS, enabled: () => true });
  // the pictures already on disk: written through other plugins' buckets, so they do not touch the bucket under test
  const seed = async (ids: number[]): Promise<void> => {
    const h = mkHost();
    for (const [i, id] of ids.entries()) await h.get(`seed${Math.floor(i / 60)}`, { typeId: id, variant: 'icon', size: 32 });
  };
  const host = mkHost();
  const flush = async (): Promise<void> => { for (let i = 0; i < 12; i++) await Promise.resolve(); await new Promise<void>((x) => setImmediate(x)); };
  async function advance(ms: number): Promise<void> {
    const end = t + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]); t = Math.max(t, due[1].at); due[1].f(); await flush();
    }
    t = end; await flush();
  }
  const page = (h: TypeIcons = host): { loader: IconLoader; bind(ids: number[], variant?: (id: number) => PicVariant): FakeNode[] } => {
    const loader = createIconLoader((p) => h.get('assets', p), { clock, size: () => 32 });
    const { doc } = makeDom();
    return { loader, bind: (ids, variant) => ids.map((id) => { const s = loader.slot(doc) as FakeNode; loader.bind(s, id, variant?.(id)); return s; }) };
  };
  return { host, mkHost, seed, advance, page, net, now: () => t, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const ready = (s: FakeNode): boolean => s.getAttribute('data-s') === 'ready';
const range = (from: number, n: number): number[] => Array.from({ length: n }, (_, i) => from + i);

test('case 1: everything on disk, 40 new types every 1.5 s: every screen is full before the next one', async () => {
  const w = world();
  await w.seed(range(1, 480));
  const p = w.page(w.mkHost());
  for (let screen = 0; screen < 12; screen++) {
    const slots = p.bind(range(1 + screen * 40, 40));
    await w.advance(1500);
    assert.equal(slots.filter(ready).length, 40, `screen ${screen}`);
  }
  p.loader.dispose(); w.done();
});

test('case 2: nothing on disk, 800 types in one list: all appear and none is given up', async () => {
  const w = world();
  const p = w.page();
  const slots = p.bind(range(1, 800));
  for (let s = 0; s < 400 && !slots.every(ready); s++) await w.advance(1000);
  assert.equal(slots.filter((s) => !ready(s)).length, 0);
  p.loader.dispose(); w.done();
});

test('case 3: nothing on disk, 30 grid rows bound while a list of 400 is waiting: the rows are full within 6 s', async () => {
  const w = world();
  const p = w.page();
  const list = p.bind(range(1, 400));
  await w.advance(1000); // the first 64 are fetched, the bucket is dry
  const rows = p.bind(range(1001, 30));
  for (let s = 0; s < 6; s++) await w.advance(1000);
  assert.equal(rows.filter((x) => !ready(x)).length, 0, 'the rows on screen are full within 6 s');
  for (let s = 0; s < 400 && !list.every(ready); s++) await w.advance(1000);
  assert.equal(list.filter((s) => !ready(s)).length, 0, 'the list fills in the end');
  p.loader.dispose(); w.done();
});

test('case 4: half of the pictures on disk: all appear', async () => {
  const w = world();
  await w.seed(range(1, 400).filter((i) => i % 2 === 0));
  const p = w.page(w.mkHost());
  const slots = p.bind(range(1, 400));
  for (let s = 0; s < 200 && !slots.every(ready); s++) await w.advance(1000);
  assert.equal(slots.filter((s) => !ready(s)).length, 0);
  p.loader.dispose(); w.done();
});

test('case 5: two pages on one bucket: both lists fill', async () => {
  const w = world();
  const a = w.page(), b = w.page();
  const sa = a.bind(range(1, 300)), sb = b.bind(range(1001, 300));
  for (let s = 0; s < 600 && !(sa.every(ready) && sb.every(ready)); s++) await w.advance(1000);
  assert.equal(sa.filter((s) => !ready(s)).length + sb.filter((s) => !ready(s)).length, 0);
  a.loader.dispose(); b.loader.dispose(); w.done();
});

test('case 6: offline for 30 s, then back: the visible rows fill without a click', async () => {
  const w = world();
  w.net.down = true;
  const p = w.page();
  const slots = p.bind(range(1, 30));
  await w.advance(30_000);
  assert.equal(slots.filter(ready).length, 0);
  w.net.down = false;
  for (let s = 0; s < 120 && !slots.every(ready); s++) await w.advance(1000);
  assert.equal(slots.filter((s) => !ready(s)).length, 0);
  p.loader.dispose(); w.done();
});

test('case 7: types the image server does not have are not asked for ever while others fill', async () => {
  const w = world();
  for (let i = 5; i <= 400; i += 5) w.net.missing.add(i);
  const p = w.page();
  const slots = p.bind(range(1, 400));
  for (let s = 0; s < 400; s++) await w.advance(1000);
  const have = slots.filter(ready).length;
  assert.equal(have, 400 - 80, 'every picture that exists appears');
  const calls = w.net.calls;
  await w.advance(300_000);
  assert.ok(w.net.calls - calls <= 80, `the missing ones are not asked in a loop (${w.net.calls - calls} calls in 300 s)`);
  p.loader.dispose(); w.done();
});

test('case 8: warm, 40 rows with 10 SKINs mid-screen: the 30 others are full within 1 s and no SKIN is asked for', async () => {
  const w = world();
  const skins = new Set(range(16, 10));
  await w.seed(range(1, 40).filter((i) => !skins.has(i)));
  const calls = w.net.calls;
  const p = w.page(w.mkHost());
  const slots = p.bind(range(1, 40), (id) => picVariant(skins.has(id) ? 91 : 4));
  await w.advance(1000);
  assert.equal(slots.filter(ready).length, 30);
  assert.equal(slots.filter((s) => s.getAttribute('data-s') === 'none').length, 10, 'a SKIN shows the placeholder');
  assert.equal(w.net.calls, calls, 'nothing was asked for the SKINs');
  assert.equal(picVariant(34), 'none', 'a relic has no picture either');
  p.loader.dispose(); w.done();
});

test('case 9: warm, 40 rows with 10 unknown picture-less types mid-screen: the 30 others are full within 1 s', async () => {
  const w = world();
  const bare = new Set(range(16, 10));
  for (const id of bare) w.net.missing.add(id);
  await w.seed(range(1, 40).filter((i) => !bare.has(i)));
  const p = w.page(w.mkHost());
  const slots = p.bind(range(1, 40));
  await w.advance(1000);
  assert.equal(slots.filter(ready).length, 30);
  for (let s = 0; s < 300; s++) await w.advance(1000);
  assert.equal(slots.filter(ready).length, 30);
  assert.equal(slots.filter((s) => s.getAttribute('data-s') === 'none').length, 10, 'they end as the placeholder');
  p.loader.dispose(); w.done();
});
