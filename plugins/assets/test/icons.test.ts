// The item-picture loader: which rows ask, when, and where an answer may be painted. A fake clock and a fake host port drive it; the slots are fake DOM elements.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDom, type FakeNode } from './fakes/dom.js';
import { createIconLoader, typeIconPort, SETTLE_MS, RETRY_MS, MAX_TRIES, type IconClock, type TypeIconCall, type IconVariant } from '../src/view/icons.js';

const PNG = (n: number): string => `data:image/png;base64,AAAA${n}`;

function rig(answer: (typeId: number, variant: IconVariant) => string | null | Promise<string | null> = (t) => PNG(t), o: { inFlight?: number; kept?: number; burst?: number; perSecond?: number; startTokens?: number } = {}) {
  let t = 0;
  let seq = 0;
  const timers = new Map<number, { at: number; f: () => void }>();
  const clock: IconClock = {
    now: () => t,
    setTimeout: (f, ms) => { const id = ++seq; timers.set(id, { at: t + ms, f }); return id; },
    clearTimeout: (h) => { timers.delete(h as number); },
  };
  const asked: Array<{ typeId: number; variant: IconVariant | undefined; size: 32 | 64 | undefined }> = [];
  const gates: Array<() => void> = [];
  const port: TypeIconCall = async (p) => { asked.push({ typeId: p.typeId, variant: p.variant, size: p.size }); return answer(p.typeId, p.variant ?? 'icon'); };
  const loader = createIconLoader(port, { clock, size: () => 32, ...o });
  const { doc } = makeDom();
  const slot = (): FakeNode => loader.slot(doc) as FakeNode;
  /** Moves the clock and runs what is due (timers run in time order), then lets answers settle. */
  async function advance(ms: number): Promise<void> {
    const end = t + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      t = Math.max(t, due[1].at);
      due[1].f();
      await flush();
    }
    t = end;
    await flush();
  }
  const flush = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise<void>((r) => setImmediate(r)); };
  return { loader, slot, asked, advance, flush, gates, timers, now: () => t };
}
const state = (s: FakeNode): string | null => s.getAttribute('data-s');
const src = (s: FakeNode): string | null => (s.firstChild as FakeNode).getAttribute('src');

test('a slot is a decoration: no text, empty alt, hidden from assistive tech', () => {
  const r = rig();
  const s = r.slot();
  assert.equal(s.getAttribute('aria-hidden'), 'true');
  assert.equal(s.textContent, '');
  const img = s.firstChild as FakeNode;
  assert.equal(img.getAttribute('alt'), '');
  assert.equal(img.getAttribute('draggable'), 'false');
  assert.equal(img.getAttribute('src'), null);
  assert.equal(state(s), 'wait');
  assert.equal(s.getAttribute('tabindex'), null);
});

test('a slot that stays asks once and is painted; the question carries the variant and the size', async () => {
  const r = rig();
  const s = r.slot();
  r.loader.bind(s, 587, 'bpc');
  assert.equal(r.asked.length, 0); // not before it settled
  await r.advance(SETTLE_MS);
  assert.deepEqual(r.asked, [{ typeId: 587, variant: 'bpc', size: 32 }]);
  assert.equal(state(s), 'ready');
  assert.equal(src(s), PNG(587));
});

test('binding the same item again changes nothing and asks nothing more', async () => {
  const r = rig();
  const s = r.slot();
  r.loader.bind(s, 34);
  await r.advance(SETTLE_MS);
  r.loader.bind(s, 34);
  r.loader.bind(s, 34);
  await r.advance(5000);
  assert.equal(r.asked.length, 1);
  assert.equal(state(s), 'ready');
});

test('rows flown past by a scroll never ask', async () => {
  const r = rig();
  const s = r.slot();
  for (let id = 1; id <= 50; id++) { r.loader.bind(s, id); await r.advance(10); } // 10 ms per item: never settled
  await r.advance(SETTLE_MS);
  assert.deepEqual(r.asked.map((a) => a.typeId), [50]); // only where it stopped
});

test('a key nobody shows when its turn comes is dropped from the queue', async () => {
  const gate: Array<(v: string | null) => void> = [];
  const r = rig(() => new Promise((res) => { gate.push(res); }), { inFlight: 1 });
  const a = r.slot(), b = r.slot();
  r.loader.bind(a, 1);
  r.loader.bind(b, 2);
  await r.advance(SETTLE_MS); // the newest (2) is on its way, 1 is queued behind it
  assert.deepEqual(r.asked.map((x) => x.typeId), [2]);
  r.loader.bind(a, 3); // 1 is gone from the screen
  gate[0]!(PNG(2));
  await r.advance(0);
  await r.advance(SETTLE_MS); // 3 settles
  gate[1]?.(PNG(3));
  await r.advance(0);
  assert.deepEqual(r.asked.map((x) => x.typeId), [2, 3]); // 1 was never asked
});

test('a late answer is not painted into a pooled slot that now shows another item', async () => {
  const gate = new Map<number, (v: string | null) => void>();
  const r = rig((t) => new Promise((res) => { gate.set(t, res); }));
  const s = r.slot();
  r.loader.bind(s, 10);
  await r.advance(SETTLE_MS);
  r.loader.bind(s, 20); // the pooled row moved on
  gate.get(10)!(PNG(10)); // the old answer comes in late
  await r.advance(0);
  assert.equal(state(s), 'wait');
  assert.equal(src(s), null);
  await r.advance(SETTLE_MS);
  gate.get(20)!(PNG(20));
  await r.advance(0);
  assert.equal(src(s), PNG(20));
  // and the old answer was kept for the next time the row shows item 10
  r.loader.bind(s, 10);
  assert.equal(src(s), PNG(10));
  assert.equal(r.asked.length, 2);
});

test('rebinding a painted slot to an item without a picture clears the old picture at once', async () => {
  const r = rig((t) => (t === 2 ? null : PNG(t)));
  const s = r.slot();
  r.loader.bind(s, 1);
  await r.advance(SETTLE_MS);
  assert.equal(src(s), PNG(1));
  r.loader.bind(s, 2);
  assert.equal(src(s), null);
  assert.equal(state(s), 'wait');
  r.loader.bind(s, null);
  assert.equal(state(s), 'none');
  r.loader.bind(s, 0);
  assert.equal(state(s), 'none');
});

test('one question serves every slot that shows the item', async () => {
  const r = rig();
  const a = r.slot(), b = r.slot(), c = r.slot();
  for (const s of [a, b, c]) r.loader.bind(s, 77);
  await r.advance(SETTLE_MS);
  assert.equal(r.asked.length, 1);
  for (const s of [a, b, c]) assert.equal(src(s), PNG(77));
});

test('a variant is its own key: the original and the copy are asked separately', async () => {
  const r = rig();
  const a = r.slot(), b = r.slot();
  r.loader.bind(a, 5, 'bp');
  r.loader.bind(b, 5, 'bpc');
  await r.advance(SETTLE_MS);
  assert.deepEqual(r.asked.map((x) => x.variant).sort(), ['bp', 'bpc']);
});

test('the host asks at most `inFlight` questions at once', async () => {
  let open = 0, peak = 0;
  const r = rig(async () => { open++; peak = Math.max(peak, open); await new Promise((x) => setImmediate(x)); open--; return PNG(1); }, { inFlight: 2 });
  for (let i = 1; i <= 9; i++) r.loader.bind(r.slot(), i);
  await r.advance(SETTLE_MS);
  for (let i = 0; i < 10; i++) await r.flush();
  assert.equal(r.asked.length, 9);
  assert.ok(peak <= 2, `peak ${peak}`);
});

test('an empty host bucket (null) is asked again after a growing pause while the row stays', async () => {
  let calls = 0;
  const r = rig((t) => (++calls < 3 ? null : PNG(t)));
  const s = r.slot();
  r.loader.bind(s, 9);
  await r.advance(SETTLE_MS);
  assert.equal(calls, 1);
  assert.equal(state(s), 'none');
  await r.advance(RETRY_MS[0]! - 1);
  assert.equal(calls, 1);
  await r.advance(1 + SETTLE_MS);
  assert.equal(calls, 2); // second null
  await r.advance(RETRY_MS[1]! - 1);
  assert.equal(calls, 2);
  await r.advance(1 + SETTLE_MS);
  assert.equal(calls, 3);
  assert.equal(state(s), 'ready');
  assert.equal(src(s), PNG(9));
});

test('a real "no picture" does not loop: at most MAX_TRIES questions, then never again', async () => {
  const r = rig(() => null);
  const s = r.slot();
  r.loader.bind(s, 4);
  await r.advance(10 * 60_000);
  assert.equal(r.asked.length, MAX_TRIES);
  assert.equal(state(s), 'none');
  assert.equal(r.timers.size, 0, 'no timer left behind');
  // scrolling away and back does not start it again
  const t = r.slot();
  r.loader.bind(t, 4);
  await r.advance(60_000);
  assert.equal(r.asked.length, MAX_TRIES);
  assert.equal(state(t), 'none');
});

test('a retry is not sent when no slot shows the item any more', async () => {
  const r = rig(() => null);
  const s = r.slot();
  r.loader.bind(s, 4);
  await r.advance(SETTLE_MS);
  assert.equal(r.asked.length, 1);
  r.loader.bind(s, 5); // scrolled away
  await r.advance(RETRY_MS[0]! + 10);
  assert.deepEqual(r.asked.map((x) => x.typeId).filter((x) => x === 4), [4]);
});

test('a slot that left the page (isConnected false) does not ask', async () => {
  const r = rig();
  const s = r.slot() as FakeNode & { isConnected?: boolean };
  r.loader.bind(s, 3);
  s.isConnected = false; // the tree repainted: this element is gone
  await r.advance(SETTLE_MS * 3);
  assert.equal(r.asked.length, 0);
});

test('answers are kept (oldest out) so the next draw paints at once', async () => {
  const r = rig(undefined, { kept: 2 });
  const s = r.slot();
  for (const id of [1, 2, 3]) { r.loader.bind(s, id); await r.advance(SETTLE_MS); }
  assert.equal(r.asked.length, 3);
  r.loader.bind(s, 3); r.loader.bind(s, 2);
  assert.equal(src(s), PNG(2)); // kept, no question
  r.loader.bind(s, 1);
  assert.equal(src(s), null); // pushed out
  assert.equal(r.asked.length, 3);
});

test('a refusal or a bad answer of the host is a null, never an exception, never a source', async () => {
  const bad = typeIconPort({ images: { typeIcon: async () => 'javascript:alert(1)' } })!;
  assert.equal(await bad({ typeId: 1 }), null);
  const boom = typeIconPort({ images: { typeIcon: async () => { throw new Error('rate_limited'); } } })!;
  assert.equal(await boom({ typeId: 1 }), null);
  const sync = typeIconPort({ images: { typeIcon: () => { throw new Error('x'); } } })!;
  assert.equal(await sync({ typeId: 1 }), null);
  const ok = typeIconPort({ images: { typeIcon: async () => PNG(1) } })!;
  assert.equal(await ok({ typeId: 1 }), PNG(1));
  const r = rig(() => 'http://evil/x.png');
  const s = r.slot();
  r.loader.bind(s, 1);
  await r.advance(SETTLE_MS);
  assert.equal(src(s), null);
});

test('an image that fails to load falls back to the quiet placeholder', async () => {
  const r = rig();
  const s = r.slot();
  r.loader.bind(s, 1);
  await r.advance(SETTLE_MS);
  (s.firstChild as FakeNode).fire('error');
  assert.equal(state(s), 'none');
  assert.equal(src(s), null);
});

test('dispose: no timer, no question, no late paint', async () => {
  const gate: Array<(v: string | null) => void> = [];
  const r = rig(() => new Promise((res) => { gate.push(res); }));
  const a = r.slot(), b = r.slot();
  r.loader.bind(a, 1);
  await r.advance(SETTLE_MS);
  r.loader.bind(b, 2);
  r.loader.dispose();
  gate[0]!(PNG(1));
  await r.advance(60_000);
  assert.equal(src(a), null);
  assert.equal(r.asked.length, 1);
  assert.equal(r.timers.size, 0);
  r.loader.bind(b, 3); // ignored after dispose
  await r.advance(SETTLE_MS * 2);
  assert.equal(r.asked.length, 1);
});

test('a host without images: no port, not enabled, no slot', () => {
  assert.equal(typeIconPort({}), null);
  assert.equal(typeIconPort({ images: {} }), null);
  assert.equal(typeIconPort(undefined), null);
  const l = createIconLoader(null);
  assert.equal(l.enabled, false);
  assert.throws(() => l.slot(makeDom().doc));
  l.bind({} as never, 1);
  l.dispose();
});

test('a detached slot dropped from the queue can bind the same item again (the pump forgets its key)', async () => {
  const gate: Array<(v: string | null) => void> = [];
  const r = rig(() => new Promise((res) => { gate.push(res); }), { inFlight: 1 });
  const s = r.slot() as FakeNode & { isConnected?: boolean }, o = r.slot();
  r.loader.bind(s, 7);
  r.loader.bind(o, 1);
  await r.advance(SETTLE_MS + 10); // 1 (newest) is on its way, 7 waits in the queue
  s.isConnected = false; // a quick tab change: the element left the page while its question waited
  gate[0]!(PNG(1));
  await r.advance(0);
  assert.deepEqual(r.asked.map((x) => x.typeId), [1]); // 7 was dropped, not asked
  s.isConnected = true; // the same element is back and shows the same item
  r.loader.bind(s, 7);
  await r.advance(SETTLE_MS + 10);
  gate[1]?.(PNG(7));
  await r.advance(0);
  assert.deepEqual(r.asked.map((x) => x.typeId), [1, 7]);
  assert.equal(state(s), 'ready');
});

test('a detached slot dropped by settled() can bind the same item again', async () => {
  const r = rig();
  const s = r.slot() as FakeNode & { isConnected?: boolean };
  r.loader.bind(s, 8);
  s.isConnected = false;
  await r.advance(SETTLE_MS * 3);
  assert.equal(r.asked.length, 0);
  s.isConnected = true;
  r.loader.bind(s, 8);
  await r.advance(SETTLE_MS * 3);
  assert.deepEqual(r.asked.map((x) => x.typeId), [8]);
});

test('the last pause is longer than the 60 s the host remembers a failure', () => {
  assert.ok(RETRY_MS.at(-1)! > 60_000);
});
