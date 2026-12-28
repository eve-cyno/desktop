import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AiMessage } from '@eve-cyno/plugin-api';
import { HOST_LIMITS, estimateTokens, requestBytes, trimToContext } from '../src/logic/trim.js';

const user = (content: string): AiMessage => ({ role: 'user', content });
const asst = (content: string): AiMessage => ({ role: 'assistant', content });
const call = (id: string, content: string): AiMessage[] => [
  { role: 'assistant', content: '', toolCalls: [{ callId: id, name: 'market_price', arguments: { type: 'Rifter' } }] },
  { role: 'tool', callId: id, name: 'market_price', content },
];
const chat = (n: number, len = 200): AiMessage[] => Array.from({ length: n }, (_, i) => (i % 2 === 0 ? user(`q${i} ${'x'.repeat(len)}`) : asst(`a${i} ${'y'.repeat(len)}`)));

/** Every tool message follows an assistant message that made its call; every call is answered. */
function paired(ms: AiMessage[]): boolean {
  for (let i = 0; i < ms.length; i++) {
    const m = ms[i];
    if (m.role === 'tool') {
      let j = i - 1;
      while (j >= 0 && ms[j].role === 'tool') j--;
      const a = ms[j];
      if (!a || a.role !== 'assistant' || !a.toolCalls?.some((c) => c.callId === m.callId)) return false;
    }
    if (m.role === 'assistant' && m.toolCalls) for (const c of m.toolCalls) if (!ms.slice(i + 1).some((x) => x.role === 'tool' && x.callId === c.callId)) return false;
  }
  return true;
}
const lastUser = (ms: AiMessage[]) => ms.filter((m) => m.role === 'user').at(-1);

test('host limits are the ones aimethods.ts enforces', () => assert.deepEqual(HOST_LIMITS, { messages: 200, bytes: 512 * 1024 }));

test('300 messages in 8000 tokens with 2000 reserved: older ones dropped, estimate within 6000, last user kept', () => {
  const ms = [...chat(299), user('the last question')];
  const r = trimToContext(ms, 8000, 2000);
  assert.ok(r.dropped > 0);
  assert.equal(r.dropped, ms.length - r.messages.length);
  assert.ok(estimateTokens(r.messages) <= 6000, String(estimateTokens(r.messages)));
  assert.equal(lastUser(r.messages), lastUser(ms));
  assert.deepEqual(r.messages, ms.slice(ms.length - r.messages.length)); // a suffix: oldest dropped first
  assert.ok(paired(r.messages));
});

test('the estimate is ceil(chars / 4) per message', () => {
  assert.equal(estimateTokens([user('abcde')]), 2);
  assert.equal(estimateTokens([user('abcd'), asst('')]), 1);
  assert.equal(estimateTokens([user('a'.repeat(9)), asst('b'.repeat(9))]), 6);
});

test('maxContext null keeps the last 40 messages', () => {
  const ms = [...chat(99), user('last')];
  const r = trimToContext(ms, null, 2000);
  assert.equal(r.messages.length, 40);
  assert.equal(r.dropped, 60);
  assert.deepEqual(r.messages, ms.slice(60));
});

test('a conversation that fits is returned whole with dropped 0', () => {
  const ms = chat(10, 20);
  assert.deepEqual(trimToContext(ms, 8000, 2000), { messages: ms, dropped: 0, over: false });
  assert.deepEqual(trimToContext(ms, null, 2000).dropped, 0);
});

test('a whole tool group is kept, as the exact slice, when it fits', () => {
  const ms: AiMessage[] = [user('old question'), asst('old answer'), user('q'), ...call('a', 'result a'), asst('between'), user('last'), ...call('b', 'result b')];
  // budget for the last 6 messages (user 'q' .. end) but not for the two before them: the cut falls between units
  const need = estimateTokens(ms.slice(2));
  const r = trimToContext(ms, need + 10, 10);
  assert.deepEqual(r.messages, ms.slice(2));
  assert.equal(r.dropped, 2);
  // one token short for the whole tail: 'q' goes, and the list must start at a user message again (group a and 'between' are dropped with it)
  const r2 = trimToContext(ms, need - 1 + 10, 10);
  assert.deepEqual(r2.messages, ms.slice(-3));
  assert.equal(r2.dropped, 6);
  assert.ok(paired(r2.messages));
});

test('nothing dropped returns a copy, not the same array', () => {
  const ms = chat(4, 10);
  const r = trimToContext(ms, 8000, 1000);
  assert.deepEqual(r.messages, ms);
  assert.notEqual(r.messages, ms);
  assert.notEqual(trimToContext(ms, null, 0).messages, ms);
});

test('an empty list stays empty', () => assert.deepEqual(trimToContext([], 8000, 2000), { messages: [], dropped: 0, over: false }));

test('a trimmed list starts at a user message', () => {
  const ms = [...chat(60), user('end')];
  for (const max of [3000, 4000, 5000, 6500]) {
    const r = trimToContext(ms, max, 1000);
    assert.equal(r.messages[0].role, 'user', `maxContext ${max}`);
  }
});

test('the last user message is kept when it alone is larger than the budget; it is reported as over', () => {
  const big = user('z'.repeat(40_000));
  const r = trimToContext([...chat(10), big], 4000, 1000);
  assert.deepEqual(r.messages, [big]);
  assert.equal(r.dropped, 10);
  assert.equal(r.over, true);
});

test('a tool group is never split by the token budget', () => {
  // 20 groups of 4000 chars each (1000 tokens); every budget from 1 to 24 groups must give only whole groups
  const groups = Array.from({ length: 20 }, (_, i) => call(`c${i}`, 'r'.repeat(4000)));
  const ms: AiMessage[] = [user('start'), ...groups.flat(), user('then?')];
  for (let tokens = 1500; tokens < 24_000; tokens += 700) {
    const r = trimToContext(ms, tokens + 500, 500);
    assert.ok(paired(r.messages), `budget ${tokens}`);
    assert.equal(lastUser(r.messages), lastUser(ms));
  }
});

test('a tool group is never split by the null rule (last 40)', () => {
  // 21 groups = 42 messages after one user message: a plain cut at 40 would start on a tool message
  const ms: AiMessage[] = [user('start'), ...Array.from({ length: 21 }, (_, i) => call(`c${i}`, 'ok')).flat(), user('last')];
  const r = trimToContext(ms, null, 0);
  assert.ok(paired(r.messages));
  assert.ok(r.messages.length <= 40);
  assert.equal(lastUser(r.messages), lastUser(ms));
});

test('the pending tool round of the last user message is kept whole, even over the budget', () => {
  const ms: AiMessage[] = [...chat(20), user('q'), ...call('a', 'r'.repeat(20_000)), ...call('b', 'r'.repeat(20_000))];
  const r = trimToContext(ms, 6000, 1000);
  assert.deepEqual(r.messages, ms.slice(20));
  assert.equal(r.over, true);
  assert.ok(paired(r.messages));
});

test('an answer-less tool message at the front (broken history) is never kept', () => {
  const ms: AiMessage[] = [{ role: 'tool', callId: 'x', name: 'n', content: 'orphan' }, user('hi'), asst('hello'), user('again')];
  const r = trimToContext(ms, 8000, 1000);
  assert.deepEqual(r.messages, ms.slice(1));
  assert.equal(r.dropped, 1);
  assert.ok(paired(r.messages));
});

// ---- the host's own limits: 200 messages, 512 KiB of UTF-8 text ----

test('more than 200 messages with a huge maxContext: at most 200 go out, last user kept', () => {
  const ms = [...chat(499, 4), user('last')];
  const r = trimToContext(ms, 10_000_000, 1000);
  assert.ok(r.messages.length <= 200);
  assert.equal(r.messages.length, 200);
  assert.equal(r.dropped, 300);
  assert.equal(lastUser(r.messages), lastUser(ms));
  assert.equal(r.over, false);
});

test('the 200-message cap never splits a tool group', () => {
  // 70 turns of 4 messages (280), then the last user message and 2 more groups: the plain cut at 200 falls inside a group (the null rule: at 40)
  const ms: AiMessage[] = [...Array.from({ length: 70 }, (_, i) => [user(`q${i}`), ...call(`c${i}`, 'ok'), asst('done')]).flat(), user('last'), ...call('p', 'ok'), ...call('q', 'ok')];
  for (const max of [10_000_000, null]) {
    const r = trimToContext(ms, max, 0);
    assert.ok(r.messages.length <= 200, String(max));
    assert.ok(paired(r.messages), String(max));
    assert.equal(lastUser(r.messages), lastUser(ms));
  }
});

test('multi-byte text over 512 KiB is trimmed by UTF-8 bytes, not by characters', () => {
  // 3-byte characters: 60 messages of 10 000 characters = 1.8 MB of bytes, but only 600 000 characters (150 000 estimated tokens)
  const ms: AiMessage[] = [];
  for (let i = 0; i < 60; i++) ms.push(i % 2 === 0 ? user('€'.repeat(10_000)) : asst('€'.repeat(10_000)));
  ms.push(user('last'));
  const r = trimToContext(ms, 10_000_000, 1000);
  assert.ok(r.dropped > 0);
  assert.ok(requestBytes(r.messages) <= HOST_LIMITS.bytes, String(requestBytes(r.messages)));
  assert.equal(lastUser(r.messages), lastUser(ms));
  assert.equal(r.over, false);
});

test('24 tool results of 16 000 three-byte characters stay under 512 KiB and keep pairs', () => {
  const ms: AiMessage[] = [...Array.from({ length: 24 }, (_, i) => [user(`q${i}`), ...call(`c${i}`, '€'.repeat(16_000))]).flat(), user('last')];
  const r = trimToContext(ms, 10_000_000, 1000);
  assert.ok(requestBytes(r.messages) <= HOST_LIMITS.bytes);
  assert.ok(paired(r.messages));
  assert.ok(r.dropped > 0);
  assert.ok(r.messages.length > 10); // about ten whole turns fit, not just the last question
});

test('fixedBytes (system prompt, tools) come off the byte budget', () => {
  const ms: AiMessage[] = [];
  for (let i = 0; i < 30; i++) ms.push(i % 2 === 0 ? user('x'.repeat(10_000)) : asst('y'.repeat(10_000)));
  ms.push(user('last'));
  const a = trimToContext(ms, 10_000_000, 0);
  assert.equal(a.dropped, 0); // 300 KB fits
  const b = trimToContext(ms, 10_000_000, 0, { fixedBytes: 300_000 });
  assert.ok(b.dropped > 0);
  assert.ok(requestBytes(b.messages) + 300_000 <= HOST_LIMITS.bytes);
});

test('requestBytes counts what the host counts: text, call ids, names and the JSON of the arguments, in UTF-8', () => {
  assert.equal(requestBytes([user('€')]), 3);
  assert.equal(requestBytes([user('\u{1F680}')]), 4); // a surrogate pair is 4 bytes, not 6
  const [a, t] = call('c1', 'ok');
  assert.equal(requestBytes([a]), 0 + 2 + 12 + JSON.stringify({ type: 'Rifter' }).length);
  assert.equal(requestBytes([t]), 2 + 2 + 12);
  assert.equal(requestBytes([{ role: 'assistant', content: '', toolCalls: [{ callId: 'c', name: 'n', arguments: null }] }]), 1 + 1 + 4);
});
