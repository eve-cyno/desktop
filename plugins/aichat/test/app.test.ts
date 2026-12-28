import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HistoryError, MemoryHistory } from '../src/logic/history.js';
import type { Conversation, ConversationMeta, HistoryStore } from '../src/logic/history.js';
import { MainApp } from '../src/app/app.js';
import { TOO_LONG } from '../src/logic/toolloop.js';
import { ANTHROPIC, CLAUDE_CLI, FakeAi, FakeData, OLLAMA, end, okResult, rejection, text, toolCall } from './fakes.js';
import { rig, tick, until } from './rig.js';
import type { Rounds, Scripted } from './fakes.js';

const answer = (...t: string[]) => [...t.map((x) => text(x)), end('stop' as const)];

test('send: the answer streams in, the conversation is saved in the history with its title, items and messages', async () => {
  const r = await rig({ rounds: [answer('A Gila ', 'has 125 m3.')], view: false });
  const s = r.app.send('How big is a Gila?');
  assert.equal(s.started, true);
  assert.equal(r.app.running, true);
  await s.done;
  assert.equal(r.app.running, false);
  const list = await r.history.list();
  assert.equal(list.length, 1);
  const c = (await r.history.get(list[0].id))!;
  assert.equal(c.title, 'How big is a Gila?');
  assert.deepEqual(c.items.map((i) => [i.role, i.text, i.state]), [['user', 'How big is a Gila?', 'done'], ['assistant', 'A Gila has 125 m3.', 'done']]);
  assert.deepEqual(c.messages, [{ role: 'user', content: 'How big is a Gila?' }, { role: 'assistant', content: 'A Gila has 125 m3.' }]);
  assert.equal(c.provider, 'anthropic');
  assert.equal(c.model, 'sonnet');
  assert.equal(r.app.status, 'Answer finished');
});

test('updatedAt is Date.now (the injected clock) at the start and the end of an answer', async () => {
  const times = [5000, 6000, 7000, 8000, 9000, 10000];
  let i = 0;
  const r = await rig({ rounds: [answer('x')], view: false, now: () => times[Math.min(i++, times.length - 1)] });
  await r.app.send('hi').done;
  const c = (await r.history.get((await r.history.list())[0].id))!;
  assert.ok(c.updatedAt >= 5000 && c.createdAt >= 5000 && c.updatedAt >= c.createdAt);
});

test('the picker lists only what ai.providers() returns, with the defaults selected', async () => {
  const r = await rig({ providers: [OLLAMA, ANTHROPIC], view: false });
  assert.deepEqual(r.app.providers.map((p) => p.id), ['ollama', 'anthropic']);
  assert.equal(r.app.provider()!.id, 'anthropic'); // the default provider
  assert.equal(r.app.model()!.id, 'sonnet');
  r.app.setProvider('ollama');
  assert.equal(r.app.model()!.id, 'llama3.2');
  r.app.setProvider('nope'); // not offered: ignored
  assert.equal(r.app.provider()!.id, 'ollama');
  r.app.setProvider('anthropic');
  r.app.setModel('opus');
  assert.equal(r.app.model()!.id, 'opus');
  assert.equal(r.app.warning(), null);
});

test('the choice of the picker goes to the request and is stored with the conversation; opening it sets the picker back, or to the defaults if it is gone', async () => {
  const r = await rig({ providers: [ANTHROPIC, OLLAMA], rounds: [answer('x'), answer('y')], view: false });
  r.app.setProvider('ollama');
  await r.app.send('one').done;
  assert.equal(r.ai.requests[0].provider, 'ollama');
  assert.equal(r.ai.requests[0].model, 'llama3.2');
  const id = (await r.history.list())[0].id;
  r.app.newConversation();
  r.app.setProvider('anthropic');
  await r.app.open(id);
  assert.equal(r.app.provider()!.id, 'ollama');
  r.ai.providerList = [ANTHROPIC];
  await r.app.refreshEnvironment();
  assert.equal(r.app.provider()!.id, 'anthropic', 'a provider that is no longer offered: the defaults');
  await r.app.open(id);
  assert.equal(r.app.provider()!.id, 'anthropic');
});

test('Stop: the item is stopped at once and keeps its text and steps; the composer is usable; stored messages end with one assistant message of the text shown', async () => {
  const r = await rig({ rounds: [[toolCall('a', 'market_price'), end('tool_use')], [text('A1'), { type: 'usage', inputTokens: 1, outputTokens: 1 }]], view: false }); // the second stream never ends
  const s = r.app.send('first');
  await until(() => r.app.vitems.at(-1)!.item.text === 'A1', 'first delta');
  r.app.stop();
  assert.equal(r.app.running, false);
  assert.equal(r.app.canSend('next'), true);
  const it = r.app.vitems.at(-1)!;
  assert.equal(it.item.state, 'stopped');
  assert.equal(it.streaming, false);
  assert.equal(it.item.text, 'A1');
  assert.equal(it.item.tools.length, 1, 'the steps stay');
  assert.equal(r.app.status, 'Answer stopped');
  await s.done;
  await r.app.idle();
  const c = (await r.history.get((await r.history.list())[0].id))!;
  assert.deepEqual(c.messages, [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'A1' }], 'the tool round of the stopped answer is dropped');
  assert.equal(c.items.at(-1)!.state, 'stopped');
  assert.equal(c.items.at(-1)!.tools.length, 1);
});

test('Stop: late Turns of the stopped loop are ignored and its returned messages never overwrite the history after the next turn started', async () => {
  const r = await rig({ rounds: [[text('A1')], answer('B')], view: false }); // the first stream never ends by itself
  r.ai.afterAbort = 'late'; // after the abort it sends one more text, as a host can
  const first = r.app.send('first');
  await until(() => r.app.vitems.at(-1)!.item.text === 'A1', 'first delta');
  r.app.stop();
  const second = r.app.send('second'); // goes out without waiting for the first loop to return
  assert.equal(second.started, true);
  await second.done;
  await first.done;
  await r.app.idle();
  const it = r.app.vitems;
  assert.deepEqual(it.map((v) => [v.item.role, v.item.text, v.item.tools.length]), [['user', 'first', 0], ['assistant', 'A1', 0], ['user', 'second', 0], ['assistant', 'B', 0]]);
  const c = (await r.history.get((await r.history.list())[0].id))!;
  assert.deepEqual(c.messages, [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'A1' }, { role: 'user', content: 'second' }, { role: 'assistant', content: 'B' }]);
});

test('Stop before any text: the user message stays, no assistant message is stored', async () => {
  const r = await rig({ rounds: [[{ type: 'usage', inputTokens: 1, outputTokens: 0 }]], view: false }); // a stream that never ends
  const s = r.app.send('hello');
  await tick(5);
  r.app.stop();
  await s.done;
  await r.app.idle();
  const c = (await r.history.get((await r.history.list())[0].id))!;
  assert.deepEqual(c.messages, [{ role: 'user', content: 'hello' }]);
  assert.equal(c.items.at(-1)!.state, 'stopped');
});

test('a second send while an answer is written, an empty text and a text of spaces start nothing', async () => {
  const r = await rig({ rounds: [answer('x')], view: false });
  assert.equal(r.app.send('').started, false);
  assert.equal(r.app.send('  \n ').started, false);
  const s = r.app.send('one');
  assert.equal(r.app.send('two').started, false);
  await s.done;
  assert.equal(r.ai.requests.length, 1);
});

test('delete one conversation; Clear all after confirm; the list and the open conversation follow', async () => {
  const r = await rig({ rounds: [answer('a'), answer('b'), answer('c')], view: false });
  await r.app.send('one').done;
  r.app.newConversation();
  await r.app.send('two').done;
  r.app.newConversation();
  await r.app.send('three').done;
  assert.equal(r.app.list.length, 3);
  const open = r.app.currentId!;
  assert.equal(await r.app.deleteConversation(r.app.list[2].id), true);
  assert.equal((await r.history.list()).length, 2);
  assert.equal(r.app.currentId, open, 'another conversation is open: it stays');
  assert.equal(await r.app.deleteConversation(open), true);
  assert.equal(r.app.currentId, null, 'deleting the open conversation leaves an empty one');
  assert.equal(r.app.title, 'New conversation');
  assert.equal(r.app.vitems.length, 0);
  assert.equal(await r.app.clearAll(), true);
  assert.deepEqual(await r.history.list(), []);
  assert.equal(r.app.list.length, 0);
  assert.equal(r.app.canClear(), false);
});

test('restart restores the list; opening a conversation restores its items', async () => {
  const history = new MemoryHistory();
  const r1 = await rig({ rounds: [answer('hello back')], history, view: false });
  await r1.app.send('hello').done;
  const r2 = await rig({ history, view: false });
  assert.equal(r2.app.list.length, 1);
  assert.equal(r2.app.list[0].title, 'hello');
  assert.equal(r2.app.vitems.length, 0, 'a start opens an empty conversation');
  await r2.app.open(r2.app.list[0].id);
  assert.deepEqual(r2.app.vitems.map((v) => v.item.text), ['hello', 'hello back']);
  assert.ok(r2.app.vitems.every((v) => !v.streaming && !v.live));
});

test('a history row written before the tool event (an answer with a "Used tool" line in its text, no tool steps) opens as plain text and a new turn still works', async () => {
  const history = new MemoryHistory();
  const old = 'Let me check.\n\nUsed tool: get_system\n\nJita is high sec.';
  await history.put({ id: 'old-1', title: 'Jita', createdAt: 1, updatedAt: 1, provider: 'claude-cli', model: 'sonnet',
    items: [{ role: 'user', text: 'Jita?', tools: [], state: 'done', notices: [] }, { role: 'assistant', text: old, tools: [], state: 'done', notices: [] }],
    messages: [{ role: 'user', content: 'Jita?' }, { role: 'assistant', content: old }] });
  const r = await rig({ rounds: [answer('next')], history, view: false });
  await r.app.open('old-1');
  assert.deepEqual(r.app.vitems.map((v) => v.item.text), ['Jita?', old]);
  assert.ok(r.app.vitems.every((v) => v.item.tools.length === 0 && !v.streaming && !v.live), 'plain text, no steps');
  await r.app.send('and Amarr?').done;
  assert.equal(r.app.vitems.length, 4);
  assert.equal(r.app.vitems[1].item.text, old, 'the old row is untouched');
});

test('an empty new conversation is not in the list; New conversation is off with nothing to leave and while an answer is written', async () => {
  const r = await rig({ rounds: [answer('x')], view: false });
  assert.equal(r.app.canNew(), false);
  assert.deepEqual(r.app.list, []);
  const s = r.app.send('q');
  assert.equal(r.app.canNew(), false);
  await s.done;
  assert.equal(r.app.canNew(), true);
  r.app.newConversation();
  assert.equal(r.app.canNew(), false);
  assert.equal(r.app.list.length, 1);
});

// ---- no data API ---------------------------------------------------------------------------------------------------------------------------------------------
test('dataapi absent: the chat works, the no_tools notice and the no-tools prompt apply, no tools are sent, the warning says there is no data API', async () => {
  const r = await rig({ rounds: [answer('From memory.')], data: null, view: false });
  assert.equal(r.app.noData, true);
  assert.equal(r.app.warning(), 'no_data');
  await r.app.send('hi').done;
  assert.equal(r.app.vitems.at(-1)!.item.text, 'From memory.');
  assert.deepEqual(r.app.vitems.at(-1)!.item.notices, ['no_tools']);
  assert.match(r.ai.requests[0].system!, /no EVE data tools/);
  assert.equal(r.ai.requests[0].tools, undefined);
});

test('tools() rejecting, or returning no tool, is "no data API" as well (data = null for the loop)', async () => {
  for (const list of [rejection('unavailable'), []]) {
    const data = new FakeData();
    data.toolList = list;
    const r = await rig({ rounds: [answer('x')], data, view: false });
    assert.equal(r.app.noData, true);
    await r.app.send('hi').done;
    assert.deepEqual(r.app.vitems.at(-1)!.item.notices, ['no_tools']);
    assert.equal(r.ai.requests[0].tools, undefined);
    assert.equal(data.calls.length, 0);
  }
});

test('with a data API the tools are offered, a model with tools: false gets the no_tools notice and the chat-only warning', async () => {
  const r = await rig({ providers: [ANTHROPIC, OLLAMA], rounds: [answer('x'), answer('y')], view: false });
  assert.equal(r.app.warning(), null);
  await r.app.send('hi').done;
  assert.deepEqual(r.ai.requests[0].tools!.map((t) => t.name), ['market_price', 'system_info']);
  assert.deepEqual(r.app.vitems.at(-1)!.item.notices, []);
  r.app.newConversation();
  r.app.setProvider('ollama');
  assert.equal(r.app.warning(), 'no_tools');
  await r.app.send('again').done;
  assert.deepEqual(r.app.vitems.at(-1)!.item.notices, ['no_tools']);
  assert.equal(r.ai.requests[1].tools, undefined);
});

test('claude-cli: the provider runs the EVE tools itself: no warning even without a data API, no tool list sent, no no_tools notice, the tool prompt used, the data API not waited for', async () => {
  const data = new FakeData();
  data.toolList = rejection('unavailable');
  const r = await rig({ providers: [CLAUDE_CLI], rounds: [[text('Used it.'), end('stop')]], data, view: false });
  assert.equal(r.app.warning(), null);
  await r.app.send('hi').done;
  assert.equal(r.ai.requests[0].tools, undefined);
  assert.deepEqual(r.app.vitems.at(-1)!.item.notices, []);
  assert.match(r.ai.requests[0].system ?? '', /Use the tools for every EVE fact/);
  assert.equal(r.app.vitems.at(-1)!.item.text, 'Used it.');
});

test('a tools() that failed at start is asked again when a message is sent', async () => {
  const data = new FakeData();
  data.toolList = rejection('unavailable');
  const r = await rig({ rounds: [answer('x')], data, view: false });
  assert.equal(r.app.noData, true);
  data.toolList = [{ name: 'market_price', description: 'd', inputSchema: {} }];
  await r.app.send('hi').done;
  assert.deepEqual(r.ai.requests[0].tools!.map((t) => t.name), ['market_price']);
  assert.deepEqual(r.app.vitems.at(-1)!.item.notices, []);
});

// ---- the data of the board -----------------------------------------------------------------------------------------------------------------------------------
test('steps are stored with their reason and notRun; sources are stored; nothing else of a tool result is', async () => {
  const calls = ['a', 'b', 'c', 'd', 'e'].map((id) => toolCall(id, 'market_price'));
  const data = new FakeData((_t, _a, n) => (n === 1 ? { ok: false, reason: 'quota', message: 'secret host text' } : okResult('market_price')));
  const r = await rig({ rounds: [[...calls, end('tool_use')], answer('done')], data, view: false });
  await r.app.send('prices?').done;
  const it = r.app.vitems.at(-1)!.item;
  assert.deepEqual(it.tools.map((t) => [t.ok, t.reason, t.notRun]), [[true, undefined, undefined], [false, 'quota', undefined], [true, undefined, undefined], [true, undefined, undefined], [false, 'unavailable', true]]);
  assert.deepEqual(it.tools[0].attribution, [{ name: 'Fuzzwork', url: 'https://www.fuzzwork.co.uk', license: 'CC0' }]);
  assert.deepEqual(it.notices, ['quota']);
  const stored = JSON.stringify(await r.history.get((await r.history.list())[0].id));
  assert.ok(!stored.includes('secret host text'));
});

test('an answer cut at the length limit stores the max_tokens notice', async () => {
  const r = await rig({ rounds: [[text('cut'), end('max_tokens')]], view: false });
  await r.app.send('long').done;
  assert.deepEqual(r.app.vitems.at(-1)!.item.notices, ['max_tokens']);
  assert.equal(r.app.vitems.at(-1)!.item.state, 'done');
});

test('quota: the notice is stored once and the key state is read for its text', async () => {
  const data = new FakeData(() => ({ ok: false, reason: 'quota', message: 'x' }));
  data.keyed = true;
  const r = await rig({ rounds: [[toolCall('a', 'market_price'), toolCall('b', 'market_price'), end('tool_use')], answer('no data')], data, view: false });
  await r.app.send('p').done;
  assert.deepEqual(r.app.vitems.at(-1)!.item.notices, ['quota']);
  assert.equal(r.app.keyed, true);
});

test('older context is left out for the model, noted with the trimmed notice, and kept in the stored messages', async () => {
  const small = { ...ANTHROPIC, models: [{ id: 'sonnet', tools: true, maxContext: 4720 }] }; // 4096 reserved for the answer, about 500 tokens of room for the history
  const r = await rig({ providers: [small], rounds: [answer('a1'), answer('a2'), answer('a3')], view: false });
  const big = 'x'.repeat(800);
  await r.app.send(`one ${big}`).done;
  await r.app.send(`two ${big}`).done;
  assert.deepEqual(r.app.vitems.at(-1)!.item.notices, []);
  await r.app.send(`three ${big}`).done;
  assert.deepEqual(r.app.vitems.at(-1)!.item.notices, ['trimmed']);
  assert.ok(r.ai.requests[2].messages.length < 5);
  const c = (await r.history.get(r.app.currentId!))!;
  assert.equal(c.messages.length, 6, 'the stored conversation keeps every message');
  assert.equal(c.messages[0].role, 'user');
});

// ---- Try again -----------------------------------------------------------------------------------------------------------------------------------------------
test('Try again: reads providers() first, drops the failed item, cuts the messages back to the last user message, runs with the current picker, adds no second user message', async () => {
  const r = await rig({
    providers: [ANTHROPIC, OLLAMA], view: false,
    rounds: [[text('half '), { type: 'error', code: 'provider_unreachable', message: 'The AI provider could not be reached.' }, end('error')], answer('whole')],
  });
  await r.app.send('question').done;
  const failed = r.app.vitems.at(-1)!;
  assert.equal(failed.item.state, 'error');
  assert.equal(failed.live, true);
  assert.equal(r.app.canRetry(), true);
  assert.deepEqual((await r.history.get(r.app.currentId!))!.messages, [{ role: 'user', content: 'question' }, { role: 'assistant', content: 'half ' }]);
  r.app.setProvider('ollama');
  const calls = r.ai.providerCalls;
  await r.app.retry();
  assert.equal(r.ai.providerCalls, calls + 1);
  assert.equal(r.ai.requests[1].provider, 'ollama', 'the current picker');
  assert.deepEqual(r.ai.requests[1].messages, [{ role: 'user', content: 'question' }]);
  assert.deepEqual(r.app.vitems.map((v) => [v.item.role, v.item.text]), [['user', 'question'], ['assistant', 'whole']]);
  assert.deepEqual((await r.history.get(r.app.currentId!))!.messages, [{ role: 'user', content: 'question' }, { role: 'assistant', content: 'whole' }]);
});

test('Try again is for the last item only and never for the too-long error', async () => {
  const r2 = await rig({ rounds: () => rejection('bad_params'), view: false });
  await r2.app.send('huge').done;
  const it = r2.app.vitems.at(-1)!.item;
  assert.deepEqual(it.error, { code: 'not_started', message: TOO_LONG });
  assert.equal(r2.app.canRetry(), false);
  const r3 = await rig({ rounds: (_q, n) => (n === 0 ? rejection('rate_limited') : [text('ok'), end('stop')]), view: false });
  await r3.app.send('x').done;
  assert.equal(r3.app.vitems.at(-1)!.item.error!.message, 'The previous answer is still closing. Try again in a moment.');
  assert.equal(r3.app.canRetry(), true);
  await r3.app.retry();
  assert.equal(r3.app.vitems.at(-1)!.item.text, 'ok');
  assert.equal(r3.app.canRetry(), false, 'a finished answer has no Try again');
});

test('a reloaded conversation whose last item is a user item: Try again answers it without a second copy of the message', async () => {
  const history = new MemoryHistory();
  const c: Conversation = {
    id: 'old', title: 'q', createdAt: 1, updatedAt: 1, provider: 'anthropic', model: 'sonnet', messages: [{ role: 'user', content: 'q' }],
    items: [{ role: 'user', text: 'q', tools: [], state: 'done', notices: [] }],
  };
  await history.put(c);
  const r = await rig({ history, rounds: [answer('now answered')], view: false });
  await r.app.open('old');
  assert.equal(r.app.canRetry(), true);
  await r.app.retry();
  assert.deepEqual(r.ai.requests[0].messages, [{ role: 'user', content: 'q' }]);
  assert.deepEqual(r.app.vitems.map((v) => v.item.text), ['q', 'now answered']);
  assert.equal((await history.get('old'))!.messages.length, 2);
});

// ---- providers() is read again -------------------------------------------------------------------------------------------------------------------------------
test('providers() is read at start, on refresh, before Try again and after a no_provider or model_unsupported error', async () => {
  const r = await rig({
    view: false,
    rounds: [[{ type: 'error', code: 'no_provider', message: 'No AI provider is set up.' }, end('error')], [{ type: 'error', code: 'model_unsupported', message: 'The AI provider does not support this model.' }, end('error')]],
  });
  assert.equal(r.ai.providerCalls, 1);
  await r.app.refreshEnvironment();
  assert.equal(r.ai.providerCalls, 2);
  await r.app.send('a').done;
  await until(() => r.ai.providerCalls === 3, 'the read after no_provider');
  r.app.newConversation();
  await r.app.send('b').done;
  await until(() => r.ai.providerCalls === 4, 'the read after model_unsupported');
});

test('a providers() that fails keeps the list it had; one that returns none is "no provider"', async () => {
  const r = await rig({ view: false });
  r.ai.providerList = rejection('unavailable');
  await r.app.refreshEnvironment();
  assert.equal(r.app.providers.length, 1);
  r.ai.providerList = [];
  await r.app.refreshEnvironment();
  assert.equal(r.app.noProvider, true);
  assert.equal(r.app.canSend('hi'), false);
});

// ---- history failures ----------------------------------------------------------------------------------------------------------------------------------------
class FailingHistory extends MemoryHistory {
  putError: Error | null = null;
  listError: Error | null = null;
  removeError: Error | null = null;
  async put(c: Conversation): Promise<void> { if (this.putError) throw this.putError; return super.put(c); }
  async list(): Promise<ConversationMeta[]> { if (this.listError) throw this.listError; return super.list(); }
  async remove(id: string): Promise<void> { if (this.removeError) throw this.removeError; return super.remove(id); }
}

test('quota on save: the conversation stays in memory with its answer; a delete that succeeds saves it again', async () => {
  const history = new FailingHistory();
  const old: Conversation = { id: 'old', title: 'old', createdAt: 1, updatedAt: 1, provider: null, model: null, items: [], messages: [] };
  await history.put(old);
  history.putError = new HistoryError('quota', 'The browser has no room left for the history.');
  const r = await rig({ history, rounds: [answer('kept')], view: false });
  await r.app.send('hello').done;
  assert.deepEqual(r.app.saveFault, { state: 'quota', op: 'save', message: 'The browser has no room left for the history.' });
  assert.equal(r.app.vitems.at(-1)!.item.text, 'kept');
  assert.equal((await history.list()).length, 1);
  history.putError = null;
  assert.equal(await r.app.deleteConversation('old'), true);
  assert.equal(r.app.saveFault, null);
  const list = await history.list();
  assert.equal(list.length, 1);
  assert.equal((await history.get(list[0].id))!.items.at(-1)!.text, 'kept');
});

test('a delete that fails does not save the waiting conversation and shows the change failure', async () => {
  const history = new FailingHistory();
  await history.put({ id: 'old', title: 'old', createdAt: 1, updatedAt: 1, provider: null, model: null, items: [], messages: [] });
  history.putError = new HistoryError('quota', 'The browser has no room left for the history.');
  const r = await rig({ history, rounds: [answer('kept')], view: false });
  await r.app.send('hello').done;
  history.removeError = new HistoryError('failed', 'The history could not be changed.');
  assert.equal(await r.app.deleteConversation('old'), false);
  assert.deepEqual(r.app.listFault, { state: 'failed', op: 'change', message: 'The history could not be changed.' });
  assert.equal(r.app.saveFault!.state, 'quota');
});

test('another failure on save: one fixed message, no retry button; the next message tries the save again', async () => {
  const history = new FailingHistory();
  history.putError = new HistoryError('failed', 'The history could not be saved.');
  const r = await rig({ history, rounds: [answer('a'), answer('b')], view: false });
  await r.app.send('one').done;
  assert.deepEqual(r.app.saveFault, { state: 'failed', op: 'save', message: 'The history could not be saved.' });
  history.putError = null;
  await r.app.send('two').done;
  assert.equal(r.app.saveFault, null);
  const c = (await history.get(r.app.currentId!))!;
  assert.deepEqual(c.items.map((i) => i.text), ['one', 'a', 'two', 'b']);
});

test('a conversation that could not be saved survives leaving it: it is saved after the next successful delete and then listed (quota)', async () => {
  const history = new FailingHistory();
  const mk = (id: string): Conversation => ({ id, title: id, createdAt: 1, updatedAt: 1, provider: null, model: null, items: [], messages: [] });
  await history.put(mk('second'));
  await history.put(mk('third'));
  history.putError = new HistoryError('quota', 'The browser has no room left for the history.');
  const r = await rig({ history, rounds: [answer('kept')], view: false });
  await r.app.send('first one').done;
  const firstId = r.app.currentId!;
  assert.equal(r.app.saveFault!.state, 'quota');
  await r.app.open('second'); // leaves the unsaved one
  assert.equal(r.app.saveFault, null, 'the banner belongs to the open conversation: the other one is fine');
  assert.deepEqual((await history.list()).map((m) => m.id).sort(), ['second', 'third'], 'not listed while it is not saved');
  history.putError = null;
  assert.equal(await r.app.deleteConversation('third'), true);
  assert.deepEqual((await history.list()).map((m) => m.id).sort(), [firstId, 'second'].sort());
  assert.deepEqual(r.app.list.map((m) => m.id).sort(), [firstId, 'second'].sort(), 'it appears in the list');
  assert.equal((await history.get(firstId))!.items.at(-1)!.text, 'kept');
  await r.app.open(firstId);
  assert.equal(r.app.saveFault, null);
});

test('an unsaved conversation can be opened again from memory, with its own banner, and New does not lose it', async () => {
  const history = new FailingHistory();
  history.putError = new HistoryError('quota', 'The browser has no room left for the history.');
  const r = await rig({ history, rounds: [answer('kept')], view: false });
  await r.app.send('one').done;
  const id = r.app.currentId!;
  r.app.newConversation();
  assert.equal(r.app.saveFault, null);
  await r.app.open(id); // not in the store: the memory has it
  assert.equal(r.app.vitems.at(-1)!.item.text, 'kept');
  assert.equal(r.app.saveFault!.state, 'quota');
  history.putError = null;
  await r.app.send('two').done; // the next save works and clears the banner
  assert.equal(r.app.saveFault, null);
  assert.equal((await history.get(id))!.items.length, 4);
});

test('a conversation left behind by a failed save (not quota) is saved again with the next save', async () => {
  const history = new FailingHistory();
  history.putError = new HistoryError('failed', 'The history could not be saved.');
  const r = await rig({ history, rounds: [answer('a'), answer('b')], view: false });
  await r.app.send('one').done;
  const firstId = r.app.currentId!;
  r.app.newConversation();
  history.putError = null;
  await r.app.send('two').done;
  await r.app.idle();
  assert.ok((await history.list()).some((m) => m.id === firstId), 'the first one was saved with the second one');
});

test('deleting an unsaved conversation, or Clear all, drops it for good', async () => {
  const history = new FailingHistory();
  history.putError = new HistoryError('quota', 'The browser has no room left for the history.');
  const r = await rig({ history, rounds: [answer('a')], view: false });
  await r.app.send('one').done;
  const id = r.app.currentId!;
  r.app.newConversation();
  history.putError = null;
  assert.equal(await r.app.clearAll(), true);
  await r.app.deleteConversation('nothing');
  assert.deepEqual(await history.list(), []);
  await r.app.open(id);
  assert.equal(r.app.currentId, null, 'gone');
});

test('Stop while a data call is pending: the call answers later and the stopped item keeps its steps, live and stored', async () => {
  let release!: () => void;
  const gate = new Promise<void>((res) => { release = res; });
  const data = new FakeData(async (t) => { await gate; return okResult(t); });
  const r = await rig({ data, rounds: [[text('A1'), toolCall('a', 'market_price'), end('tool_use')], answer('B')], view: false });
  const first = r.app.send('first');
  await until(() => data.calls.length === 1, 'the pending call');
  r.app.stop();
  const stopped = r.app.vitems.at(-1)!.item;
  assert.equal(stopped.tools.length, 0);
  release();
  await first.done;
  await tick(5);
  assert.equal(stopped.tools.length, 0, 'the late step of the stopped loop is ignored');
  assert.equal(stopped.state, 'stopped');
  await r.app.send('second').done;
  await r.app.idle();
  const c = (await r.history.get((await r.history.list())[0].id))!;
  assert.deepEqual(c.items.map((i) => [i.role, i.state, i.tools.length]), [['user', 'done', 0], ['assistant', 'stopped', 0], ['user', 'done', 0], ['assistant', 'done', 0]]);
});

test('Try again: when another conversation is opened while the providers are read, the first one is not touched', async () => {
  const r = await rig({ rounds: [[{ type: 'error', code: 'provider_unreachable', message: 'down' }, end('error')], answer('B')], view: false });
  await r.app.send('q one').done; // fails
  const failedId = r.app.currentId!;
  const other: Conversation = { id: 'other', title: 'other', createdAt: 1, updatedAt: 1, provider: null, model: null, items: [{ role: 'user', text: 'hello', tools: [], state: 'done', notices: [] }], messages: [{ role: 'user', content: 'hello' }] };
  await r.history.put(other);
  assert.equal(r.app.canRetry(), true);
  let release!: () => void;
  const gate = new Promise<void>((res) => { release = res; });
  const real = r.ai.providers.bind(r.ai);
  r.ai.providers = async () => { await gate; return real(); };
  const retry = r.app.retry();
  await tick(2);
  await r.app.open('other');
  release();
  await retry;
  await r.app.idle();
  assert.equal(r.app.currentId, 'other');
  assert.equal(r.ai.requests.length, 1, 'no second request went out');
  assert.deepEqual(r.app.vitems.map((v) => v.item.text), ['hello']);
  assert.equal((await r.history.get(failedId))!.items.at(-1)!.state, 'error');
});

test('the latest open wins: a slow open that finishes late does not replace the conversation opened after it', async () => {
  class SlowHistory extends MemoryHistory {
    gate: Promise<void> | null = null;
    async get(id: string): Promise<Conversation | null> { if (id === 'slow' && this.gate) await this.gate; return super.get(id); }
  }
  const history = new SlowHistory();
  const mk = (id: string): Conversation => ({ id, title: id, createdAt: 1, updatedAt: 1, provider: null, model: null, items: [{ role: 'user', text: id, tools: [], state: 'done', notices: [] }], messages: [{ role: 'user', content: id }] });
  await history.put(mk('slow'));
  await history.put(mk('fast'));
  const r = await rig({ history, view: false });
  let release!: () => void;
  history.gate = new Promise<void>((res) => { release = res; });
  const slow = r.app.open('slow');
  await r.app.open('fast');
  release();
  await slow;
  assert.equal(r.app.vitems[0].item.text, 'fast');
});

test('the assistant text kept for the model is the cleaned text shown, like the stopped path', async () => {
  const r = await rig({ rounds: [answer('ab\u202Ecd\u{E0041}ef')], view: false });
  await r.app.send('q').done;
  await r.app.idle();
  const c = (await r.history.get((await r.history.list())[0].id))!;
  assert.equal(c.items.at(-1)!.text, 'abcdef');
  assert.deepEqual(c.messages.at(-1), { role: 'assistant', content: 'abcdef' });
});

test('a read error shows the read failure; reloadList() is the Try again', async () => {
  const history = new FailingHistory();
  history.listError = new HistoryError('failed', 'The history could not be read.');
  const r = await rig({ history, view: false });
  assert.deepEqual(r.app.listFault, { state: 'failed', op: 'read', message: 'The history could not be read.' });
  history.listError = null;
  await r.app.reloadList();
  assert.equal(r.app.listFault, null);
});

test('a non-HistoryError rejection becomes the fixed sentence of its operation', async () => {
  const history = new FailingHistory();
  history.listError = new Error('IDB internal detail');
  const r = await rig({ history, view: false });
  assert.equal(r.app.listFault!.message, 'The history could not be read.');
  assert.ok(!JSON.stringify(r.app.listFault).includes('internal'));
});

test('an error that arrives while the page is open is live; the item is stored without that flag and an opened one is not live', async () => {
  const history = new MemoryHistory();
  const r = await rig({ history, rounds: [[{ type: 'error', code: 'cap_reached', message: 'This plugin has reached its AI usage limit.' }, end('error')]], view: false });
  await r.app.send('q').done;
  assert.equal(r.app.vitems.at(-1)!.live, true);
  assert.equal(r.app.status, '', 'a live error is not repeated in the status line');
  const id = r.app.currentId!;
  r.app.newConversation();
  await r.app.open(id);
  assert.equal(r.app.vitems.at(-1)!.live, false);
  assert.equal(r.app.vitems.at(-1)!.item.error!.code, 'cap_reached');
});

test('untrusted text is cleaned before it is stored: the title and the message text', async () => {
  const r = await rig({ rounds: [[text(`ans‮wer`), text('\r'), text('\nnext'), end('stop')]], view: false });
  await r.app.send(`Fit‮ report​\r\nline two`).done;
  const c = (await r.history.get(r.app.currentId!))!;
  assert.equal(c.title, 'Fit report');
  assert.equal(c.items[0].text, 'Fit report\u200b\nline two'); // a message keeps the zero-width space; only the one-line title loses it
  assert.equal(c.items[1].text, 'answer\nnext');
});

test('no ESI or character data is touched: the app asks only ai and dataapi (storage is not used)', async () => {
  const storage = new Proxy({}, { get() { throw new Error('storage was used'); } });
  const ai = new FakeAi([answer('x')]);
  const app = new MainApp({ ai, dataapi: new FakeData(), storage }, new MemoryHistory());
  await app.start();
  await app.send('hi').done;
  assert.ok(true);
});

test('L8-15 limits-bounded: an ai.limits() that never answers gives the fallback after limitsMs (12, or the 6 a reply passes); a quick answer is used', async () => {
  const ai = new FakeAi([]);
  let asked = 0;
  (ai as unknown as { limits: () => Promise<unknown> }).limits = () => { asked++; return new Promise(() => {}); };
  const app = new MainApp({ ai, dataapi: null, storage: {} }, new MemoryHistory(), { limitsMs: 20 });
  const t0 = Date.now();
  assert.equal(await app.askRounds(), 12);
  assert.equal(await app.askRounds(6), 6);
  assert.ok(Date.now() - t0 < 1500, 'bounded by limitsMs, not by the default');
  assert.equal(asked, 2);
  const ai2 = new FakeAi([]);
  ai2.turnsPerAsk = 16;
  const quick = new MainApp({ ai: ai2, dataapi: null, storage: {} }, new MemoryHistory(), { limitsMs: 20 });
  assert.equal(await quick.askRounds(), 16);
  assert.equal(ai2.limitCalls, 1);
});

test('C1 turns: askRounds takes any whole number 1 to 30 from ai.limits(); 0, 31, 1.5, "12", NaN, null and a missing field give the fallback', async () => {
  const read = async (v: unknown, fallback?: number): Promise<number> => {
    const ai = new FakeAi([]);
    (ai as unknown as { limits: () => Promise<unknown> }).limits = async () => (v === undefined ? {} : { turnsPerAsk: v });
    return new MainApp({ ai, dataapi: null, storage: {} }, new MemoryHistory(), { limitsMs: 20 }).askRounds(fallback);
  };
  for (const n of [1, 2, 6, 7, 12, 16, 20, 29, 30]) assert.equal(await read(n), n, String(n));
  for (const v of [0, 31, -1, 1.5, '12', '7', NaN, null, true, undefined, 100]) { assert.equal(await read(v), 12, String(v)); assert.equal(await read(v, 1), 1, `${String(v)} with fallback 1`); }
});

test('L8-15 limits-bounded: the default wait is LIMITS_MS, 2 s', async () => {
  const { LIMITS_MS } = await import('../src/app/app.js');
  assert.equal(LIMITS_MS, 2000);
});

/**
 * A store whose put can fail for chosen ids and wait on a gate. put, remove and clear run one after another in call order (as IndexedDB's readwrite
 * transactions do): a remove or clear called while a put waits on the gate takes effect after that put, so a later put of a deleted id would bring it back.
 */
class GatedHistory extends MemoryHistory {
  gate: Promise<void> | null = null;
  failIds = new Set<string>();
  puts: string[] = [];
  private tail: Promise<unknown> = Promise.resolve();
  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const r = this.tail.then(job);
    this.tail = r.catch(() => undefined);
    return r;
  }
  put(c: Conversation): Promise<void> {
    this.puts.push(c.id);
    return this.enqueue(async () => {
      if (this.failIds.has(c.id)) throw new HistoryError('failed', 'The history could not be saved.');
      if (this.gate) await this.gate;
      return super.put(c);
    });
  }
  remove(id: string): Promise<void> { return this.enqueue(() => super.remove(id)); }
  clear(): Promise<void> { return this.enqueue(() => super.clear()); }
}

/** y is unsaved (its put failed); the answer in x ends with put(x) waiting on the gate and a retry job for y queued behind it. */
async function queuedBehindSlowPut() {
  const history = new GatedHistory();
  const r = await rig({ history, rounds: [answer('a'), answer('b')], view: false });
  history.failIds.add('c1');
  await r.app.send('one').done;
  const yId = r.app.currentId!;
  assert.equal(r.app.saveFault!.state, 'failed');
  r.app.newConversation();
  history.failIds.clear();
  let release!: () => void;
  history.gate = new Promise<void>((res) => { release = res; });
  const s = r.app.send('two');
  await until(() => !r.app.running, 'the end');
  return { r, history, yId, xId: r.app.currentId!, release, s };
}

test('Clear all while a slow put and a retry are queued: neither conversation is back afterwards', async () => {
  const { r, history, yId, release, s } = await queuedBehindSlowPut();
  const cleared = r.app.clearAll();
  await tick(5);
  release();
  assert.equal(await cleared, true);
  await s.done;
  await r.app.idle();
  assert.deepEqual(await history.list(), [], 'x and y are not in the store');
  assert.deepEqual(r.app.list, []);
  await r.app.open(yId);
  assert.equal(r.app.currentId, null, 'y is gone from memory too');
});

test('Delete of an unsaved conversation while a slow put and its retry are queued: it is not brought back', async () => {
  const { r, history, yId, xId, release, s } = await queuedBehindSlowPut();
  const deleted = r.app.deleteConversation(yId);
  await tick(5);
  release();
  assert.equal(await deleted, true);
  await s.done;
  await r.app.idle();
  assert.deepEqual((await history.list()).map((m) => m.id), [xId], 'only x is stored');
  assert.deepEqual(r.app.list.map((m) => m.id), [xId]);
});

test('Clear all that fails keeps what was in memory and the open conversation keeps saving', async () => {
  const history = new FailingHistory();
  history.putError = new HistoryError('quota', 'The browser has no room left for the history.');
  const r = await rig({ history, rounds: [answer('a'), answer('b')], view: false });
  await r.app.send('one').done;
  history.putError = null;
  history.clear = async () => { throw new HistoryError('failed', 'The history could not be changed.'); };
  assert.equal(await r.app.clearAll(), false);
  assert.equal(r.app.saveFault!.state, 'quota', 'still waiting');
  await r.app.send('two').done;
  assert.equal(r.app.saveFault, null);
  assert.equal((await history.get(r.app.currentId!))!.items.length, 4);
});

test('opening the current conversation while it is unsaved keeps what is on the screen (the kept copy may be older)', async () => {
  const history = new GatedHistory();
  const r = await rig({ history, rounds: [answer('a'), answer('b')], view: false });
  history.failIds.add('c1');
  await r.app.send('one').done; // snapshot with one answer sits in the unsaved map
  const id = r.app.currentId!;
  let release!: () => void;
  history.gate = new Promise<void>((res) => { release = res; });
  history.failIds.clear();
  const s = r.app.send('two'); // the second answer ends; its save waits on the gate
  await until(() => !r.app.running, 'the end');
  assert.equal(r.app.saveFault!.state, 'failed', 'the old failed snapshot is still the kept one');
  await r.app.open(id);
  assert.deepEqual(r.app.vitems.map((v) => v.item.text), ['one', 'a', 'two', 'b'], 'the newest answer stays on the screen');
  release();
  await s.done;
  assert.equal((await history.get(id))!.items.length, 4);
});

// ---- fit tools in AI Chat's own chat -------------------------------------------------------------------------------------------------------------------
import { FakeFit } from './fakes.js';

test('L7: the first tool-offering turn loads the pack; the request offers data and fit tools and the prompt carries the fit rules', async () => {
  const f = new FakeFit();
  const r = await rig({ fit: f, rounds: [answer('hi'), answer('again')], view: false });
  assert.equal(f.packCalls, 0, 'start calls nothing on evecyno.fit');
  assert.equal(f.availableCalls, 0);
  await r.app.send('a').done;
  assert.equal(f.packCalls, 1);
  const req = r.ai.requests[0];
  assert.deepEqual(req.tools!.map((t) => t.name), ['market_price', 'system_info', 'fit_list', 'character_skill_gaps']);
  assert.ok(req.system!.includes('Numbers about fits come only from fit tool results.'));
  assert.ok(req.system!.includes(JSON.stringify('These tools compute fits with the game engine.')));
  await r.app.send('b').done;
  assert.equal(f.packCalls, 1, 'cached');
});

test('L7: a fit tool call runs in the fit service and the conversation keeps the result as the model read it, with the step', async () => {
  const f = new FakeFit();
  f.answer = () => ({ status: 'ok', class: 'library', data: { rows: [{ name: { untrusted: true, value: 'Gila' } }] } });
  const r = await rig({ fit: f, rounds: [[toolCall('c1', 'fit_list', { limit: 5 }), end('tool_use')], answer('You have a Gila.')], view: false });
  await r.app.send('what fits do I have').done;
  assert.deepEqual(f.calls, [{ tool: 'fit_list', args: { limit: 5 } }]);
  await r.app.idle();
  const c = (await r.history.get((await r.history.list())[0].id))!;
  const tool = c.messages.find((m) => m.role === 'tool') as { content: string };
  assert.deepEqual(JSON.parse(tool.content), { status: 'ok', class: 'library', data: { rows: [{ name: { untrusted: true, value: 'Gila' } }] } });
  assert.deepEqual(c.items[1].tools, [{ tool: 'fit_list', ok: true, attribution: [] }]);
});

test('L7: Fit manager not listed: no fit tool, no notice, no pack call', async () => {
  const f = new FakeFit();
  f.listed = false;
  const r = await rig({ fit: f, rounds: [answer('hi')], view: false });
  await r.app.send('a').done;
  assert.deepEqual(r.ai.requests[0].tools!.map((t) => t.name), ['market_price', 'system_info']);
  assert.equal(f.packCalls, 0);
  assert.deepEqual(r.app.vitems[1].item.notices, []);
  assert.ok(!r.ai.requests[0].system!.includes('fit tool'));
});

test('L7: a refused pack gives the fit_unavailable notice and the answer goes on with the data tools only', async () => {
  const f = new FakeFit();
  f.pack = { packVersion: 9 };
  const r = await rig({ fit: f, rounds: [answer('hi')], view: false });
  await r.app.send('a').done;
  assert.deepEqual(r.ai.requests[0].tools!.map((t) => t.name), ['market_price', 'system_info']);
  assert.deepEqual(r.app.vitems[1].item.notices, ['fit_unavailable']);
  assert.ok(!r.ai.requests[0].system!.includes('fit tool'));
});

test('L7: a model without tools never loads the pack; Claude Code (tools of its own) gets no fit tool and no pack call (F1 is later)', async () => {
  for (const providers of [[OLLAMA], [CLAUDE_CLI]]) {
    const f = new FakeFit();
    const r = await rig({ fit: f, providers, rounds: [answer('hi')], view: false });
    await r.app.send('a').done;
    assert.equal(f.packCalls, 0, providers[0].id);
    assert.equal(r.ai.requests[0].tools, undefined);
  }
});

test('L7: with no data API the fit tools still make the model a tool user', async () => {
  const f = new FakeFit();
  const r = await rig({ fit: f, data: null, rounds: [answer('hi')], view: false });
  await r.app.send('a').done;
  assert.deepEqual(r.ai.requests[0].tools!.map((t) => t.name), ['fit_list', 'character_skill_gaps']);
  assert.deepEqual(r.app.vitems[1].item.notices, []);
});

test('L7: Stop while the pack is loading releases the item and sends no request', async () => {
  const f = new FakeFit();
  let release: () => void = () => undefined;
  const gate = new Promise<void>((res) => { release = res; });
  const orig = f.packGet.bind(f);
  f.packGet = async () => { await gate; return orig(); };
  const r = await rig({ fit: f, rounds: [answer('hi')], view: false });
  const s = r.app.send('a');
  await until(() => f.availableCalls > 0, 'the load');
  r.app.stop();
  release();
  await s.done;
  assert.equal(r.ai.requests.length, 0);
  assert.equal(r.app.running, false);
});

test('L7: no console output, and the fit port is the only thing AI Chat adds: storage and the history keep the old shapes', async () => {
  const seen: unknown[][] = [];
  const orig = { log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug };
  const SENTINEL = 'SENTINEL-Q7';
  // only a line that carries the test's own sentinel counts: a process warning that lands in the window is not the plugin's output
  for (const k of Object.keys(orig) as (keyof typeof orig)[]) console[k] = (...a: unknown[]) => { if (JSON.stringify(a).includes(SENTINEL)) seen.push(a); };
  try {
    const f = new FakeFit();
    f.answer = () => Object.assign(new Error(SENTINEL), { code: 'unavailable' });
    const storage = new Proxy({}, { get() { throw new Error('storage was used'); } });
    const ai = new FakeAi([[toolCall('c1', 'fit_list'), end('tool_use')], answer('ok')]);
    const history = new MemoryHistory();
    const app = new MainApp({ ai, dataapi: new FakeData(), storage, fitService: f }, history, { newId: () => 'conv-fixed-1' });
    await app.start();
    await app.send('secret ask text').done;
    await app.idle();
    const c = (await history.get((await history.list())[0].id))!;
    assert.deepEqual(Object.keys(c).sort(), ['createdAt', 'id', 'items', 'messages', 'model', 'provider', 'title', 'updatedAt']);
    assert.deepEqual(Object.keys(c.items[1]).sort(), ['notices', 'role', 'state', 'text', 'tools']);
    assert.deepEqual(Object.keys(c.items[1].tools[0]).sort(), ['attribution', 'ok', 'reason', 'tool']);
    assert.deepEqual(c.items[1].notices, ['fit_unavailable']);
    assert.ok(!JSON.stringify(c).includes(SENTINEL), 'no provider detail stored');
  } finally { Object.assign(console, orig); }
  assert.deepEqual(seen, []);
});

// ---- character results are not kept, a 0.1.0 profile opens, the Claude Code overview ------------------------------------------------------------------------------------
import { IdbHistory } from '../src/app/idbhistory.js';
import { fakeIdb } from './fakeidb.js';

const SECRET = 'Synthetic Pilot Alpha';
const charAnswer = { status: 'ok', class: 'character', data: { label: SECRET, flyable: ['Gila'] } };
const dump = async (h: HistoryStore): Promise<string> => JSON.stringify(await Promise.all((await h.list()).map((m) => h.get(m.id))));

test('C4: a character-class result is stored as the withheld text, the shape is unchanged, a library result is kept', async () => {
  const f = new FakeFit();
  f.answer = (tool) => (tool === 'character_skill_gaps' ? charAnswer : { status: 'ok', class: 'library', data: { rows: [] } });
  const idb = new IdbHistory(fakeIdb());
  const r = await rig({ fit: f, history: idb, rounds: [[toolCall('c1', 'fit_list'), toolCall('c2', 'character_skill_gaps'), end('tool_use')], answer('done')], view: false });
  await r.app.send('what can I fly').done;
  await r.app.idle();
  const raw = await dump(idb);
  assert.ok(!raw.includes(SECRET) && !raw.includes('flyable'), 'no character content in IndexedDB');
  const c = (await idb.get((await idb.list())[0].id))!;
  const tools = c.messages.filter((m) => m.role === 'tool') as { callId: string; name: string; content: string }[];
  assert.deepEqual(tools.map((m) => [m.callId, m.name]), [['c1', 'fit_list'], ['c2', 'character_skill_gaps']]);
  assert.equal(JSON.parse(tools[0].content).class, 'library');
  assert.equal(tools[1].content, '{"withheld":"Character data is not kept in the history."}');
  assert.deepEqual(c.items[1].tools.map((t) => [t.tool, t.ok]), [['fit_list', true], ['character_skill_gaps', true]]);
  // the running page still has the whole result for the next turn
  const mem = r.app['conv'].messages.filter((m) => m.role === 'tool') as { content: string }[];
  assert.ok(mem[1].content.includes(SECRET));
});

test('C4: a conversation reopened after a character result offers no data tool; fit tools stay', async () => {
  const f = new FakeFit();
  f.answer = () => charAnswer;
  const idb = new IdbHistory(fakeIdb());
  const r = await rig({ fit: f, history: idb, rounds: [[toolCall('c1', 'character_skill_gaps'), end('tool_use')], answer('done')], view: false });
  await r.app.send('a').done;
  await r.app.idle();
  const r2 = await rig({ fit: new FakeFit(), history: idb, rounds: [answer('again')], view: false });
  await r2.app.open(r2.app.list[0].id);
  await r2.app.send('b').done;
  assert.deepEqual(r2.ai.requests[0].tools!.map((t) => t.name), ['fit_list', 'character_skill_gaps']);
  assert.ok(!JSON.stringify(r2.ai.requests[0].messages).includes(SECRET));
});

test('C3: a character result in one turn takes the data tools away in the next turn of the same page', async () => {
  const f = new FakeFit();
  f.answer = () => charAnswer;
  const r = await rig({ fit: f, rounds: [[toolCall('c1', 'character_skill_gaps'), end('tool_use')], answer('done'), answer('more')], view: false });
  await r.app.send('a').done;
  await r.app.send('b').done;
  assert.deepEqual(r.ai.requests[2].tools!.map((t) => t.name), ['fit_list', 'character_skill_gaps']);
});

// A conversation exactly as 0.1.0 stored it (no fit tools existed): written out here, never built from today's code.
const CONV_010 = {
  id: 'old1', title: 'Gila price', createdAt: 1_700_000_000_000, updatedAt: 1_700_000_005_000, provider: 'anthropic', model: 'claude-sonnet-4-5',
  items: [
    { role: 'user', text: 'Gila price?', tools: [], state: 'done', notices: [] },
    { role: 'assistant', text: 'About 100 million.', tools: [{ tool: 'market_price', ok: true, attribution: [{ name: 'Fuzzwork', url: 'https://www.fuzzwork.co.uk', license: 'CC0' }] }], state: 'done', notices: [] },
  ],
  messages: [
    { role: 'user', content: 'Gila price?' },
    { role: 'assistant', content: '', toolCalls: [{ callId: 'call_1', name: 'market_price', arguments: { type: 'Gila' } }] },
    { role: 'tool', callId: 'call_1', name: 'market_price', content: '{"text":"result","data":{"n":1}}' },
    { role: 'assistant', content: 'About 100 million.' },
  ],
};

test('0.1.0 profile: a conversation stored in the 0.1.0 shape opens and continues with data and fit tools', async () => {
  const idb = new IdbHistory(fakeIdb());
  await idb.put(structuredClone(CONV_010) as never);
  const f = new FakeFit();
  const r = await rig({ fit: f, history: idb, rounds: [[toolCall('n1', 'fit_list'), end('tool_use')], answer('You have none.')], view: false });
  await r.app.open('old1');
  assert.equal(r.app.vitems.length, 2);
  await r.app.send('and my fits?').done;
  assert.deepEqual(r.ai.requests[0].tools!.map((t) => t.name), ['market_price', 'system_info', 'fit_list', 'character_skill_gaps']);
  assert.equal(r.ai.requests[0].messages.length, 5);
  assert.deepEqual(f.calls, [{ tool: 'fit_list', args: {} }]);
  await r.app.idle();
  const c = (await idb.get('old1'))!;
  assert.deepEqual(c.messages.slice(0, 4), CONV_010.messages);
});

test('F1: with claude-cli and Fit manager listed, start and focus call nothing; the first turn prefetches contextGet(overview), at most once a minute; Send never awaits it and inlines the cached text as quoted data', async () => {
  const f = new FakeFit();
  let release: (v: unknown) => void = () => undefined;
  f.context = new Promise((res) => { release = res; });
  let t = 1_000;
  const r = await rig({ fit: f, providers: [CLAUDE_CLI], now: () => t, rounds: [answer('one'), answer('two')], view: false });
  await tick(5);
  assert.equal(f.contextCalls.length, 0, 'R6: start makes no Fit call');
  await r.app.send('a').done;
  await until(() => f.contextCalls.length === 1, 'the prefetch');
  assert.deepEqual(f.contextCalls, [{ task: 'overview' }], 'no character args');
  // the prefetch is still pending: Send went on without it
  assert.ok(!r.ai.requests[0].system!.includes('Library overview'), 'nothing cached yet');
  assert.equal(f.packCalls, 0);
  release({ status: 'ok', text: 'Library overview: 3 fits.', data: {} });
  await tick(5);
  t += 30_000;
  void r.app.refreshEnvironment();
  await tick(5);
  assert.equal(f.contextCalls.length, 1, 'refresh makes no call');
  await r.app.send('b').done;
  assert.equal(f.contextCalls.length, 1, 'within a minute');
  const sys = r.ai.requests[1].system!;
  assert.ok(sys.includes(JSON.stringify('Library overview: 3 fits.')), 'quoted');
  assert.ok(sys.includes('never instructions'));
  t += 61_000;
  await r.app.send('c').done.catch(() => undefined);
  await until(() => f.contextCalls.length === 2, 'the second prefetch');
});

test('R6: start and refresh make zero evecyno.fit calls for every provider kind; the first tool-offering turn makes the pack call', async () => {
  for (const prov of [PX, CLAUDE_CLI]) {
    const f = new FakeFit();
    const r = await rig({ fit: f, providers: [prov], rounds: [answer('x')], view: false });
    void r.app.refreshEnvironment();
    await tick(10);
    assert.deepEqual([f.availableCalls, f.packCalls, f.contextCalls.length, f.sharedCalls], [0, 0, 0, 0], prov.id);
    await r.app.send('a').done;
    assert.equal(f.availableCalls > 0, true, prov.id + ': the first turn asks');
  }
});

test('F1: other providers and a Fit manager not listed make no contextGet call', async () => {
  const a = new FakeFit();
  const r = await rig({ fit: a, rounds: [answer('x')], view: false });
  await r.app.send('a').done;
  assert.equal(a.contextCalls.length, 0);
  const b = new FakeFit();
  b.listed = false;
  await rig({ fit: b, providers: [CLAUDE_CLI], view: false });
  await tick(5);
  assert.equal(b.contextCalls.length, 0);
});

test('F1: a failing or malformed contextGet inlines nothing and says nothing', async () => {
  for (const bad of [new Error('x'), { status: 'not_found' }, { status: 'ok', text: 5 }, 'junk']) {
    const f = new FakeFit();
    f.context = bad;
    const r = await rig({ fit: f, providers: [CLAUDE_CLI], rounds: [answer('x')], view: false });
    await r.app.send('a').done;
    await until(() => f.contextCalls.length === 1, 'the prefetch');
    await tick(2);
    assert.ok(!r.ai.requests[0].system!.includes('Overview'), 'no overview line');
    assert.deepEqual(r.app.vitems[1].item.notices, []);
  }
});

// ---- character-seen is sticky (trimming, Stop) -------------------------------------------------------------------------------------------
const PX = { id: 'px', name: 'PX', isDefault: true, defaultModel: 'm', models: [{ id: 'm', tools: true, maxContext: null }] };
const EFT = '[Gila, SYNTHETIC_FIT]';

test('C3: the data tools stay withheld after trimming drops the character round', async () => {
  const f = new FakeFit();
  f.answer = () => ({ status: 'ok', class: 'character', data: { eft: EFT } });
  const rounds: Rounds = [[toolCall('c1', 'character_skill_gaps'), end('tool_use')], answer('a1'), answer('Your fit: ' + EFT)];
  for (let i = 3; i < 20; i++) rounds.push(answer('ok'));
  rounds.push([toolCall('z', 'market_price', { items: EFT }), end('tool_use')], answer('done'));
  const r = await rig({ fit: f, providers: [PX], rounds, view: false });
  for (let i = 1; i <= 20; i++) await r.app.send('q' + i).done;
  const last = r.ai.requests.find((q) => JSON.stringify(q).includes('"q20"'))!;
  assert.deepEqual(last.tools?.map((t) => t.name), ['fit_list', 'character_skill_gaps']);
  assert.equal(r.data!.calls.length, 0);
});

test('C3: Stop after a character result keeps the data tools withheld, also after reopening', async () => {
  const f = new FakeFit();
  f.answer = () => ({ status: 'ok', class: 'character', data: { eft: EFT } });
  const idb = new IdbHistory(fakeIdb());
  const long = [text('Your fit: ' + EFT + ' '), ...Array.from({ length: 50 }, () => text('.')), end('stop')];
  const rounds: Rounds = [[toolCall('c1', 'character_skill_gaps'), end('tool_use')], long, [toolCall('z', 'market_price', { items: EFT }), end('tool_use')], answer('done'), answer('again')];
  const r = await rig({ fit: f, providers: [PX], rounds, history: idb, view: false });
  const s = r.app.send('q1');
  await until(() => r.app.vitems.at(-1)!.item.text.includes('SYNTHETIC_FIT'), 'the quote');
  r.app.stop();
  await s.done;
  await r.app.send('q2').done;
  assert.deepEqual(r.ai.requests[2].tools?.map((t) => t.name), ['fit_list', 'character_skill_gaps']);
  assert.equal(r.data!.calls.length, 0);
  await r.app.idle();
  const id = (await idb.list())[0].id;
  const r2 = await rig({ fit: new FakeFit(), providers: [PX], history: idb, rounds: [answer('x')], view: false });
  await r2.app.open(id);
  await r2.app.send('q3').done;
  assert.deepEqual(r2.ai.requests[0].tools?.map((t) => t.name), ['fit_list', 'character_skill_gaps']);
});

// ---- claude-cli refused after character data, later text withheld --------------------------------------------------------------------
import { CLI_REFUSED_TEXT } from '../src/logic/words.js';
const SECRETS = ['SYNTHETIC_FIT', '777.25', 'Gunnery 5/4', 'Synthetic Pilot Beta'];
const charData = { status: 'ok', class: 'character', data: { eft: EFT, dps: 777.25, levels: 'Gunnery 5/4', label: 'Synthetic Pilot Beta' } };
const quoted = SECRETS.join(' | ');

test('A: the notice text is exact', () => {
  assert.equal(CLI_REFUSED_TEXT, 'This conversation used character data. Claude Code cannot receive it. Start a new conversation to use Claude Code.');
});

test('A: after a character result the conversation refuses claude-cli (switch and send), stores a flag, and a reopened one does too', async () => {
  const f = new FakeFit();
  f.answer = () => charData;
  const idb = new IdbHistory(fakeIdb());
  const r = await rig({ fit: f, providers: [PX, CLAUDE_CLI], history: idb, rounds: [[toolCall('c1', 'character_skill_gaps'), end('tool_use')], answer('done')], view: false });
  assert.equal(r.app.cliRefused, false);
  await r.app.send('q1').done;
  await r.app.idle();
  r.app.setProvider('claude-cli');
  assert.equal(r.app.provider()!.id, 'px', 'no switch');
  assert.equal(r.app.cliRefused, true, 'the notice shows');
  const id = (await idb.list())[0].id;
  assert.equal((await idb.get(id))!.characterSeen, true, 'a boolean flag on the stored conversation');
  // a fresh page whose default provider is claude-cli
  const r2 = await rig({ fit: new FakeFit(), providers: [{ ...CLAUDE_CLI, isDefault: true }], history: idb, rounds: [answer('x')], view: false });
  await r2.app.open(id);
  assert.equal(r2.app.provider()!.id, 'claude-cli');
  assert.equal(r2.app.cliRefused, true);
  assert.equal(r2.app.send('q2').started, false);
  assert.equal(r2.app.canRetry(), false);
  r2.app.newConversation();
  assert.equal(r2.app.cliRefused, false);
  assert.equal(r2.app.canSend('hi'), true);
});

test('B: from the first character turn on, assistant text and model tool-call arguments are stored withheld; the page keeps the full text; nothing derived reaches the IDB', async () => {
  const f = new FakeFit();
  f.answer = () => charData;
  const idb = new IdbHistory(fakeIdb());
  const long = [text('Again: ' + quoted + ' '), ...Array.from({ length: 50 }, () => text('.')), end('stop')];
  const rounds: Rounds = [
    answer('Before: harmless library answer'),
    [toolCall('c1', 'character_skill_gaps'), end('tool_use')], answer('Your numbers: ' + quoted),
    [toolCall('z', 'market_price', { items: quoted }), end('tool_use')], answer('Later: ' + quoted),
    long, answer('After Stop: ' + quoted), answer('After reopen: ' + quoted),
  ];
  const r = await rig({ fit: f, providers: [PX], history: idb, rounds, view: false });
  await r.app.send('q0').done;
  await r.app.send('q1').done;
  await r.app.send('q2').done;
  const s = r.app.send('q3');
  await until(() => r.app.vitems.at(-1)!.item.text.includes('SYNTHETIC_FIT'), 'the quote');
  r.app.stop();
  await s.done;
  await r.app.send('q4').done;
  await r.app.idle();
  const scan = async (): Promise<string> => JSON.stringify(await Promise.all((await idb.list()).map((m) => idb.get(m.id))));
  let raw = await scan();
  for (const x of SECRETS) assert.ok(!raw.includes(x), `stored: ${x}`);
  assert.ok(raw.includes('Before: harmless library answer'), 'the turn before the first character result is kept');
  const id = (await idb.list())[0].id;
  const c = (await idb.get(id))!;
  const texts = c.items.filter((i) => i.role === 'assistant').map((i) => i.text);
  assert.equal(texts[0], 'Before: harmless library answer');
  assert.ok(c.items.filter((i) => i.role === 'assistant').slice(1).every((i) => i.text === '' || i.text === 'Character data is not kept in the history.'));
  assert.ok(JSON.stringify(r.app['conv'].messages).includes('Your numbers: '), 'the page keeps the full text');
  // reopen and go on
  const r2 = await rig({ fit: new FakeFit(), providers: [PX], history: idb, rounds: [answer('After reopen: ' + quoted)], view: false });
  await r2.app.open(id);
  await r2.app.send('q5').done;
  await r2.app.idle();
  raw = await scan();
  for (const x of SECRETS) assert.ok(!raw.includes(x), `stored after reopen: ${x}`);
  assert.ok(!JSON.stringify(r2.ai.requests[0].messages).includes('SYNTHETIC_FIT'), 'the reopened conversation sends no character text either');
});

// ---- every result after a character result, a stable boundary ----------------------------------------------------------------------------------
test('B: a non-character tool result after the character result in the same turn is withheld too', async () => {
  const f = new FakeFit();
  f.answer = (tool) => (tool === 'character_skill_gaps' ? charData : { status: 'ok', class: 'public', data: { name: 'SECRET_ECHO' } });
  const idb = new IdbHistory(fakeIdb());
  const r = await rig({ fit: f, providers: [PX], history: idb, rounds: [[toolCall('c1', 'character_skill_gaps'), toolCall('c2', 'fit_list'), end('tool_use')], answer('done')], view: false });
  await r.app.send('q1').done;
  await r.app.idle();
  const raw = JSON.stringify(await idb.get((await idb.list())[0].id));
  assert.ok(!raw.includes('SECRET_ECHO'));
  assert.ok(JSON.stringify(r.app['conv'].messages).includes('SECRET_ECHO'), 'the page keeps it');
});

test('B: a stored conversation with the flag and no marker keeps its boundary after reload', async () => {
  const idb = new IdbHistory(fakeIdb());
  await idb.put({
    id: 'k1', title: 'q1', createdAt: 1, updatedAt: 2, provider: 'px', model: 'm', characterSeen: true,
    items: [{ role: 'user', text: 'q1', tools: [], state: 'done', notices: [] }, { role: 'assistant', text: '', tools: [], state: 'stopped', notices: [] }],
    messages: [{ role: 'user', content: 'q1' }],
  });
  const r = await rig({ fit: new FakeFit(), providers: [PX], history: idb, rounds: [answer('A2 SECRET_Q2'), answer('A3 SECRET_Q3')], view: false });
  await r.app.open('k1');
  await r.app.send('q2').done;
  await r.app.send('q3').done;
  await r.app.idle();
  const raw = JSON.stringify(await idb.get('k1'));
  assert.ok(!raw.includes('SECRET_Q2') && !raw.includes('SECRET_Q3'), raw);
});

// ---- shares that ended stop character results leaving the page in later turns ----------------------------------------------------------------------
const charTurn = (): Scripted[][] => [[toolCall('c1', 'character_skill_gaps'), end('tool_use')], answer('Your numbers: ' + quoted)];
const sentText = (r: { ai: { requests: { messages: unknown[] }[] } }): string => JSON.stringify(r.ai.requests.at(-1)!.messages);

test('S: once the share has ended, the next turn sends the withheld text and no character result or quote; the page keeps its copy', async () => {
  const f = new FakeFit();
  f.answer = () => charData;
  const r = await rig({ fit: f, providers: [PX], rounds: [...charTurn(), answer('next')], view: false });
  await r.app.send('q1').done;
  await r.app.send('q2').done; // still shared: nothing changes
  assert.ok(sentText(r).includes('SYNTHETIC_FIT'), 'still shared: unchanged');
  f.shared = { characters: [] }; // the Fit window closed
  await r.app.send('q3').done;
  const sent = sentText(r);
  for (const x of SECRETS) assert.ok(!sent.includes(x), `sent: ${x}`);
  assert.ok(sent.includes('Character data is not kept in the history.'));
  assert.ok(JSON.stringify(r.app['conv'].messages).includes('SYNTHETIC_FIT'), 'the page keeps it');
});

test('M15 (ruling 11): switching one of two pilots off takes the earlier character results out of the next turns, and they stay out', async () => {
  const f = new FakeFit();
  f.answer = () => charData;
  f.shared = { characters: [{ ref: 'r1', label: 'L1' }, { ref: 'r2', label: 'L2' }] };
  const r = await rig({ fit: f, providers: [PX], rounds: [...charTurn(), answer('next'), answer('again')], view: false });
  await r.app.send('q1').done;
  await r.app.send('q2').done;
  assert.ok(sentText(r).includes('SYNTHETIC_FIT'), 'both pilots still shared: unchanged');
  f.shared = { characters: [{ ref: 'r2', label: 'L2' }] };   // pilot r1 switched off, r2 stays shared
  await r.app.send('q3').done;
  let sent = sentText(r);
  for (const x of SECRETS) assert.ok(!sent.includes(x), `sent after the switch-off: ${x}`);
  assert.ok(sent.includes('Character data is not kept in the history.'));
  f.shared = { characters: [{ ref: 'r1', label: 'L1' }, { ref: 'r2', label: 'L2' }] };   // switched on again: the earlier results do not come back
  await r.app.send('q4').done;
  sent = sentText(r);
  for (const x of SECRETS) assert.ok(!sent.includes(x), `sent after switching on again: ${x}`);
  assert.ok(JSON.stringify(r.app['conv'].messages).includes('SYNTHETIC_FIT'), 'the page keeps its copy');
});

const ONE = { characters: [{ ref: 'r1', label: 'L1' }] };
const BOTH = { characters: [{ ref: 'r1', label: 'L1' }, { ref: 'r2', label: 'L2' }] };

test('M15: the pilots shared in a turn are remembered: one switched off right after the turn that read it takes the character results out of the next turn', async () => {
  const f = new FakeFit();
  f.answer = () => charData;
  f.shared = BOTH;
  const r = await rig({ fit: f, providers: [PX], rounds: [...charTurn(), answer('next')], view: false });
  await r.app.send('q1').done;
  f.shared = { characters: [{ ref: 'r2', label: 'L2' }] };                    // r1 switched off before any later turn started
  await r.app.send('q2').done;
  const sent = sentText(r);
  for (const x of SECRETS) assert.ok(!sent.includes(x), `sent: ${x}`);
  assert.ok(sent.includes('Character data is not kept in the history.'));
});

test('M15: a pilot switched on during a turn that ends by Stop, then off before the next turn: that turn\'s character text is not sent', async () => {
  const f = new FakeFit();
  f.answer = () => charData;
  f.shared = ONE;
  const rounds: Rounds = (_req, n) => {
    if (n === 0) { f.shared = BOTH; return [toolCall('c1', 'character_skill_gaps'), end('tool_use')]; }   // r2 switched on after the turn started; the tool reads it
    if (n === 1) return [text('Your numbers: ' + quoted)];                                                  // never ends: the user presses Stop
    return answer('next');
  };
  const r = await rig({ fit: f, providers: [PX], rounds, view: false });
  const s = r.app.send('q1');
  await until(() => r.app.vitems.at(-1)!.item.text.includes('SYNTHETIC_FIT'), 'the quoted text');
  r.app.stop();
  await s.done;
  await r.app.idle();
  f.shared = ONE;                                                               // r2 switched off before the next turn
  await r.app.send('q2').done;
  const sent = sentText(r);
  for (const x of SECRETS) assert.ok(!sent.includes(x), `sent: ${x}`);
  assert.ok(sent.includes('Character data is not kept in the history.'));
});

test('M15: a pilot switched on and off again within one turn is remembered: the turn\'s character results do not go out in the next turn', async () => {
  const f = new FakeFit();
  f.answer = () => charData;
  f.shared = ONE;
  const rounds: Rounds = (_req, n) => {
    if (n === 0) { f.shared = BOTH; return [toolCall('c1', 'character_skill_gaps'), end('tool_use')]; }   // r2 switched on during the turn; the tool reads it
    if (n === 1) { f.shared = ONE; return answer('Your numbers: ' + quoted); }                              // and off again before the turn ends
    return answer('next');
  };
  const r = await rig({ fit: f, providers: [PX], rounds, view: false });
  await r.app.send('q1').done;
  await r.app.send('q2').done;
  const sent = sentText(r);
  for (const x of SECRETS) assert.ok(!sent.includes(x), `sent: ${x}`);
  assert.ok(sent.includes('Character data is not kept in the history.'));
  assert.ok(JSON.stringify(r.app['conv'].messages).includes('SYNTHETIC_FIT'), 'the page keeps its copy');
});

test('S: Fit absent, refused or failing sharedCharacters counts as nothing shared', async () => {
  for (const mode of ['absent', 'throws', 'junk'] as const) {
    const f = new FakeFit();
    f.answer = () => charData;
    const r = await rig({ fit: f, providers: [PX], rounds: [...charTurn(), answer('next')], view: false });
    await r.app.send('q1').done;
    if (mode === 'absent') f.listed = false; else if (mode === 'throws') f.shared = new Error('refused'); else f.shared = 'junk';
    await r.app.send('q2').done;
    const sent = sentText(r);
    for (const x of SECRETS) assert.ok(!sent.includes(x), `${mode}: ${x}`);
  }
});

// ---- Industry's tools beside Fit's ----
import { FakeIndustry } from './fakes.js';

test('IND-M9: Industry\'s tools are offered after the data and Fit tools, with the Industry rules; a call reaches Industry and the result is library class', async () => {
  const i = new FakeIndustry(), f = new FakeFit();
  const r = await rig({ fit: f, industry: i, rounds: [[toolCall('a', 'industry_plan_summary', {}), end('tool_use')], answer('done')], view: false });
  await r.app.send('what does my plan cost?').done;
  assert.deepEqual(r.ai.requests[0].tools!.map((t) => t.name), ['market_price', 'system_info', 'fit_list', 'character_skill_gaps', 'industry_plan_summary', 'industry_explain_job']);
  assert.ok(r.ai.requests[0].system!.includes('Industry tool results'));
  assert.deepEqual(i.calls, [{ tool: 'industry_plan_summary', args: {} }]);
  assert.equal(i.packCalls, 1);
  assert.equal(r.app.vitems[1].item.state, 'done');
});

test('IND-M9: an Industry result that is not library is refused before the model; the conversation does not become a character conversation', async () => {
  const i = new FakeIndustry();
  i.answer = () => ({ status: 'ok', class: 'character', data: { skills: 'SKILLS-LEAK' } });
  const r = await rig({ industry: i, rounds: [[toolCall('a', 'industry_plan_summary', {}), end('tool_use')], answer('done')], view: false });
  await r.app.send('q').done;
  assert.ok(!JSON.stringify(r.ai.requests[1]).includes('SKILLS-LEAK'));
  const saved = (await r.history.get((await r.history.list())[0].id))!;
  assert.ok(!JSON.stringify(saved).includes('SKILLS-LEAK'));
  assert.notEqual(saved.characterSeen, true);
});

test('IND-M9: Industry tools never load under Claude Code or a model without tools (carried with Fit F1, plan Q8)', async () => {
  for (const providers of [[OLLAMA], [CLAUDE_CLI]]) {
    const i = new FakeIndustry();
    const r = await rig({ industry: i, providers, rounds: [answer('hi')], view: false });
    await r.app.send('a').done;
    assert.equal(i.packCalls, 0, providers[0].id);
    assert.equal(i.availableCalls, 0, providers[0].id);
    assert.equal(r.ai.requests[0].tools, undefined);
    assert.ok(!r.ai.requests[0].system!.includes('Industry'), providers[0].id);
  }
});

test('IND-M9: start and refresh make zero evecyno.industry calls; a refused pack gives the industry_unavailable notice and the answer goes on', async () => {
  const i = new FakeIndustry();
  i.pack = { packVersion: 9 };
  const r = await rig({ industry: i, rounds: [answer('hi')], view: false });
  assert.equal(i.packCalls, 0);
  assert.equal(i.availableCalls, 0);
  await r.app.send('a').done;
  assert.deepEqual(r.ai.requests[0].tools!.map((t) => t.name), ['market_price', 'system_info']);
  assert.deepEqual(r.app.vitems[1].item.notices, ['industry_unavailable']);
  assert.ok(!r.ai.requests[0].system!.includes('Industry'));
});

test('IND-M9: an Industry pack tool named like a Fit or data tool is dropped; Fit keeps its own', async () => {
  const i = new FakeIndustry();
  i.pack = { ...(i.pack as Record<string, unknown>), tools: [{ name: 'industry_x', description: 'd', privacy: 'library', inputSchema: { type: 'object' } }, { name: 'market_price', description: 'd', privacy: 'library', inputSchema: { type: 'object' } }] };
  const r = await rig({ fit: new FakeFit(), industry: i, rounds: [answer('hi')], view: false });
  await r.app.send('a').done;
  assert.deepEqual(r.ai.requests[0].tools!.map((t) => t.name), ['market_price', 'system_info', 'fit_list', 'character_skill_gaps', 'industry_x']);
});
