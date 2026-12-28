import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AiEvent } from '@eve-cyno/plugin-api';
import { AiStreams } from '../src/logic/stream.js';
import { FakeAi, end, text, rejection } from './fakes.js';

async function collect(it: AsyncIterable<AiEvent>): Promise<AiEvent[]> {
  const out: AiEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}
const req = { messages: [{ role: 'user' as const, content: 'hi' }] };

test('two concurrent streams get their own events', async () => {
  const ai = new FakeAi((r) => [text(`for ${r.id}`), end('stop')]);
  const streams = new AiStreams(ai);
  const a = streams.open(req), b = streams.open(req);
  assert.notEqual(a.id, b.id);
  const [ea, eb] = await Promise.all([collect(a.events), collect(b.events)]);
  assert.deepEqual(ea, [{ id: a.id, type: 'text', delta: `for ${a.id}` }, { id: a.id, type: 'end', reason: 'stop' }]);
  assert.deepEqual(eb, [{ id: b.id, type: 'text', delta: `for ${b.id}` }, { id: b.id, type: 'end', reason: 'stop' }]);
  assert.equal(ai.requests.length, 2, 'chat is called once per stream');
  assert.equal(ai.requests[0].id, a.id);
});

test('abort() calls ai.abort once and the iterator ends after end aborted', async () => {
  const ai = new FakeAi([[text('so far')]]); // never ends by itself
  const s = new AiStreams(ai).open(req);
  const seen: AiEvent[] = [];
  for await (const e of s.events) {
    seen.push(e);
    if (e.type === 'text') { await s.abort(); await s.abort(); }
  }
  assert.deepEqual(ai.aborts, [s.id]);
  assert.deepEqual(seen.map((e) => e.type), ['text', 'end']);
  assert.deepEqual(seen[1], { id: s.id, type: 'end', reason: 'aborted' });
});

test('error then end error both arrive', async () => {
  const ai = new FakeAi([[{ type: 'error', code: 'provider_unreachable', message: 'down' }, end('error')]]);
  const events = await collect(new AiStreams(ai).open(req).events);
  assert.deepEqual(events.map((e) => e.type), ['error', 'end']);
  assert.equal((events[1] as { reason: string }).reason, 'error');
});

test('events for an unknown id are ignored', async () => {
  const ai = new FakeAi([[text('mine'), end('stop')]]);
  const s = new AiStreams(ai).open(req);
  ai.emit({ id: 'other-page-stream', type: 'text', delta: 'not mine' });
  ai.emit({ id: 'other-page-stream', type: 'end', reason: 'stop' });
  assert.deepEqual((await collect(s.events)).map((e) => e.type), ['text', 'end']);
});

test('events after the end of a stream are ignored', async () => {
  const ai = new FakeAi([[end('stop')]]);
  const s = new AiStreams(ai).open(req);
  const events = await collect(s.events);
  ai.emit({ id: s.id, type: 'text', delta: 'late' });
  assert.equal(events.length, 1);
});

test('a rejected chat is thrown from the iterator, with its code, and abort() is then a no-op', async () => {
  const ai = new FakeAi(() => rejection('rate_limited'));
  const s = new AiStreams(ai).open(req);
  await assert.rejects(collect(s.events), (e: { code?: string }) => e.code === 'rate_limited');
  await s.abort();
  assert.deepEqual(ai.aborts, []);
});

test('abort() after the end is safe and does not call the host', async () => {
  const ai = new FakeAi([[end('stop')]]);
  const s = new AiStreams(ai).open(req);
  await collect(s.events);
  await s.abort();
  assert.deepEqual(ai.aborts, []);
});

test('abort() never throws, even when the host rejects', async () => {
  const ai = new FakeAi([[text('x')]]);
  ai.abort = async () => { throw rejection('bad_params'); };
  const s = new AiStreams(ai).open(req);
  await s.abort();
});

test('leaving the loop early aborts the stream', async () => {
  const ai = new FakeAi([[text('a'), text('b')]]);
  const s = new AiStreams(ai).open(req);
  for await (const e of s.events) { void e; break; }
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(ai.aborts, [s.id]);
});

test('ids are unique and use only the characters the host accepts', () => {
  const streams = new AiStreams(new FakeAi(() => new Error('unused')));
  const ids = new Set(Array.from({ length: 50 }, () => streams.open(req).id));
  assert.equal(ids.size, 50);
  for (const id of ids) assert.match(id, /^[A-Za-z0-9_-]{1,64}$/);
});

test('no route is left after an end or a failed start', async () => {
  const ai = new FakeAi([[end('stop')], undefined as never]);
  const streams = new AiStreams(ai);
  await collect(streams.open(req).events);
  assert.equal(streams.routeCount, 0);
  const bad = streams.open(req);
  await assert.rejects(collect(bad.events));
  assert.equal(streams.routeCount, 0);
});

test('events that arrive before the consumer starts are kept', async () => {
  const ai = new FakeAi([[text('a'), text('b'), end('stop')]]);
  const s = new AiStreams(ai).open(req);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual((await collect(s.events)).map((e) => e.type), ['text', 'text', 'end']);
});

test('a reused id fails only the new stream; the open one goes on', async () => {
  const ai = new FakeAi([[text('a'), end('stop')]]);
  const streams = new AiStreams(ai, () => 'same');
  const first = streams.open(req), second = streams.open(req);
  await assert.rejects(collect(second.events), (e: { code?: string }) => e.code === 'bad_params');
  assert.deepEqual((await collect(first.events)).map((e) => e.type), ['text', 'end']);
  assert.equal(ai.requests.length, 1);
  assert.equal(streams.routeCount, 0);
});
