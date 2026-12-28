import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerAction, resetActions } from '../src/logic/actions.js';
import { MemoryHistory } from '../src/logic/history.js';
import type { Conversation } from '../src/logic/history.js';
import { HistoryError } from '../src/logic/history.js';
import { ANTHROPIC, CLAUDE_CLI, FakeData, FakeFit, OLLAMA, end, okResult, rejection, text, toolCall } from './fakes.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DRAWN, FakeNode as FakeNodeClass, all, classesOf, elements, maybe, one } from './fakedom.js';
import type { FakeNode } from './fakedom.js';
import { rig, tick, until } from './rig.js';

const answer = (...t: string[]) => [...t.map((x) => text(x)), end('stop' as const)];
const txt = (n: FakeNode | null): string => n?.textContent ?? '';
const msgText = (m: FakeNode): string => txt(maybe(m, 'msg-text'));
const items = (root: FakeNode): FakeNode[] => all(root, 'msg');
const area = (root: FakeNode, hook: string): FakeNode => one(root, hook);
const type = (root: FakeNode, value: string): void => { const i = one(root, 'input'); i.value = value; i.fire('input'); };

test('the empty conversation: the empty block, a disabled Send, a disabled New conversation, the picker with the allowed providers only', async () => {
  const r = await rig({ providers: [OLLAMA, ANTHROPIC] });
  const root = r.dom.root;
  assert.equal(txt(one(root, 'chat-empty').childNodes[1]!.childNodes[0]), 'Ask about EVE');
  assert.equal(one(root, 'send').hasAttribute('disabled'), true);
  assert.equal(one(root, 'conv-new').hasAttribute('disabled'), true);
  assert.equal(maybe(root, 'stop'), null);
  assert.deepEqual(all(one(root, 'pick-provider'), 'x'), []);
  assert.deepEqual(one(root, 'pick-provider').childNodes.map((o) => txt(o)), ['Local Ollama', 'Anthropic (default)']);
  assert.deepEqual(one(root, 'pick-model').childNodes.map((o) => txt(o)), ['sonnet (default)', 'opus']);
  assert.equal(one(root, 'pick-provider').getAttribute('title'), 'Anthropic (default)');
  assert.equal(one(root, 'pick-model').getAttribute('title'), 'sonnet (default), context 200 k tokens');
  assert.equal(one(root, 'composer').getAttribute('data-state'), 'ready');
  assert.equal(txt(one(root, 'conv-count')), '0 conversations');
  assert.equal(txt(one(root, 'conv-empty')), 'No conversations yet. Send a message to start one.');
  assert.equal(txt(one(root, 'conv-limit-note')), 'Up to 200 conversations are kept. The oldest are removed first.');
  assert.equal(one(root, 'input').getAttribute('placeholder'), 'Ask a question about EVE');
});

test('streamed deltas append to one text; Stop shows only while the answer is written; the article is busy only then', async () => {
  const r = await rig({ rounds: [answer('A Gila ', 'has ', 'a drone bay.')], viewOptions: { raf: queueMicrotask } }); // a frame after every delta
  const root = r.dom.root;
  assert.ok(maybe(root, 'send') && !maybe(root, 'stop'));
  type(root, 'How big is a Gila?');
  assert.equal(one(root, 'send').hasAttribute('disabled'), false);
  one(root, 'send').click();
  assert.equal(one(root, 'input').value, '', 'the input is cleared');
  assert.ok(maybe(root, 'stop') && !maybe(root, 'send'));
  assert.equal(one(root, 'composer').getAttribute('data-state'), 'streaming');
  assert.equal(txt(one(root, 'live-status')), 'Writing the answer');
  const seen: string[] = [];
  const off = r.app.onChange(() => { const a = items(root)[1]; const t = a ? msgText(a) : ''; if (t && seen.at(-1) !== t) seen.push(t); });
  await until(() => !r.app.running, 'the end');
  off();
  assert.ok(seen.length >= 2 && seen.every((s, i) => i === 0 || s.startsWith(seen[i - 1])), `growing texts ${JSON.stringify(seen)}`);
  const [user, asst] = items(root);
  assert.equal(user.getAttribute('data-role'), 'user');
  assert.equal(msgText(user), 'How big is a Gila?');
  assert.equal(msgText(asst), 'A Gila has a drone bay.');
  assert.equal(asst.getAttribute('data-state'), 'done');
  assert.equal(asst.hasAttribute('aria-busy'), false);
  assert.ok(maybe(root, 'send') && !maybe(root, 'stop'));
  assert.equal(txt(one(root, 'live-status')), 'Answer finished');
  assert.equal(txt(one(root, 'conv-title')), 'How big is a Gila?');
});

test('while the answer is written: aria-busy, the Writing line and the caret on the streaming article, the picker and the list are off', async () => {
  const r = await rig({ rounds: [[text('part'), { type: 'usage', inputTokens: 1, outputTokens: 1 }]] }); // no end: stays streaming
  const root = r.dom.root;
  await r.app.start();
  type(root, 'q');
  one(root, 'send').click();
  await until(() => msgText(items(root)[1] ?? one(root, 'msgs')).includes('part'), 'first delta');
  const a = items(root)[1];
  assert.equal(a.getAttribute('data-state'), 'streaming');
  assert.equal(a.getAttribute('aria-busy'), 'true');
  assert.ok(maybe(a, 'msg-writing'));
  assert.equal(txt(one(a, 'msg-writing')), 'Writing\u2026');
  assert.ok(elements(a).some((e) => classesOf(e).includes('ac-caret')));
  assert.equal(one(root, 'pick-provider').hasAttribute('disabled'), true);
  assert.equal(one(root, 'pick-model').hasAttribute('disabled'), true);
  assert.equal(one(root, 'conv-new').hasAttribute('disabled'), true);
  assert.equal(one(root, 'conv-clear').hasAttribute('disabled'), true);
  assert.ok(all(root, 'conv-open').every((b) => b.hasAttribute('disabled')));
  assert.ok(!maybe(a, 'msg-copy'), 'no Copy while streaming');
  r.app.stop();
  assert.equal(a.hasAttribute('aria-busy'), false);
});

test('Stop: the tag says Stopped, the item keeps its text, Send is back at once, the focus goes to the input, the status says so', async () => {
  const r = await rig({ rounds: [[text('A1'), { type: 'usage', inputTokens: 1, outputTokens: 1 }]] });
  const root = r.dom.root;
  type(root, 'q');
  one(root, 'send').click();
  await until(() => txt(items(root)[1] ?? one(root, 'msgs')).includes('A1'), 'first delta');
  one(root, 'stop').click();
  const a = items(root)[1];
  assert.equal(a.getAttribute('data-state'), 'stopped');
  assert.equal(txt(one(a, 'msg-stopped')), 'Stopped');
  assert.equal(msgText(a), 'A1');
  assert.ok(maybe(root, 'send') && !maybe(root, 'stop'));
  assert.equal(r.dom.doc.activeElement, one(root, 'input'));
  assert.equal(txt(one(root, 'live-status')), 'Answer stopped');
  assert.ok(maybe(a, 'msg-copy'));
});

test('each AiErrorCode shows the event message and the board\'s next step; not_started has no next step', async () => {
  const cases: [string, string, string | null][] = [
    ['no_provider', 'No AI provider is set up.', 'Open Settings > AI.'],
    ['no_provider', 'This AI provider has no key stored. Add it in Settings > AI.', null],
    ['cap_reached', 'This plugin has reached its AI usage limit.', 'Raise the cap in Settings > AI, or wait until it resets at the start of next month.'],
    ['provider_unreachable', 'The AI provider could not be reached.', 'Check that the provider is running and that you are online, then try again.'],
    ['provider_rejected', 'The AI provider rejected the request.', 'Check the key in Settings > AI, or start a new conversation if this one is long.'],
    ['provider_rejected', 'The AI provider is busy or limiting requests. Try again in a moment.', null],
    ['provider_unreachable', 'The AI provider is having a problem on its side. Try again in a moment.', null],
    ['model_unsupported', 'The AI provider does not support this model.', 'Choose another model in the picker.'],
  ];
  for (const [code, message, next] of cases) {
    const r = await rig({ rounds: [[{ type: 'error', code: code as 'no_provider', message }, end('error')]] });
    const root = r.dom.root;
    type(root, 'q');
    one(root, 'send').click();
    await until(() => !r.app.running, 'the end');
    const e = one(root, 'err');
    assert.equal(e.getAttribute('data-code'), code);
    assert.equal(e.getAttribute('role'), 'alert', 'live');
    assert.equal(txt(one(e, 'err-message')), message);
    assert.equal(maybe(e, 'err-next') === null ? null : txt(maybe(e, 'err-next')), next, `${code} ${message}`);
    assert.ok(maybe(e, 'err-retry'), 'Try again on the last item');
    assert.equal(items(root).at(-1)!.getAttribute('data-state'), 'error');
    assert.equal(txt(one(root, 'live-status')), '', 'a live error is not repeated in the status line');
  }
  const r = await rig({ rounds: () => rejection('bad_params') });
  type(r.dom.root, 'q');
  one(r.dom.root, 'send').click();
  await until(() => !r.app.running, 'the end');
  const e = one(r.dom.root, 'err');
  assert.equal(e.getAttribute('data-code'), 'not_started');
  assert.equal(txt(one(e, 'err-message')), 'The conversation is too long for one request. Start a new conversation.');
  assert.equal(maybe(e, 'err-next'), null);
  assert.equal(maybe(e, 'err-retry'), null, 'never for the too-long error');
});

test('an error that kept half an answer shows the text, the error and Copy; a stored error has no role', async () => {
  const r = await rig({ rounds: [[text('half '), { type: 'error', code: 'provider_unreachable', message: 'The AI provider could not be reached.' }, end('error')]] });
  const root = r.dom.root;
  type(root, 'q');
  one(root, 'send').click();
  await until(() => !r.app.running, 'the end');
  const a = items(root)[1];
  assert.equal(msgText(a), 'half ');
  assert.ok(maybe(a, 'err') && maybe(a, 'msg-copy'));
  const id = r.app.currentId!;
  r.app.newConversation();
  await r.app.open(id);
  const stored = one(root, 'err');
  assert.equal(stored.hasAttribute('role'), false, 'a stored error is not an alert');
  assert.ok(maybe(stored, 'err-retry'), 'still the last item');
});

test('Try again on a failed answer runs it again; after a newer item the older error loses its button', async () => {
  const r = await rig({ rounds: [[{ type: 'error', code: 'provider_unreachable', message: 'The AI provider could not be reached.' }, end('error')], answer('fine')] });
  const root = r.dom.root;
  type(root, 'q');
  one(root, 'send').click();
  await until(() => !r.app.running, 'the end');
  one(root, 'err-retry').click();
  await until(() => !r.app.running && items(root).length === 2 && msgText(items(root)[1]) === 'fine', 'the second answer');
  assert.equal(maybe(root, 'err'), null);
  assert.equal(maybe(root, 'err-retry'), null);
});

test('a reloaded conversation whose last item is a user message shows No answer and Try again', async () => {
  const history = new MemoryHistory();
  const c: Conversation = {
    id: 'old', title: 'q', createdAt: 1, updatedAt: 1, provider: 'anthropic', model: 'sonnet', messages: [{ role: 'user', content: 'q' }],
    items: [{ role: 'user', text: 'q', tools: [], state: 'done', notices: [] }],
  };
  await history.put(c);
  const r = await rig({ history, rounds: [answer('answered')] });
  const root = r.dom.root;
  one(root, 'conv-open').click();
  await until(() => items(root).length === 1, 'the open conversation');
  const u = items(root)[0];
  assert.equal(u.getAttribute('data-state'), 'interrupted');
  assert.equal(txt(one(u, 'msg-noanswer')), 'No answer');
  one(u, 'err-retry').click();
  await until(() => items(root).length === 2 && !r.app.running, 'the answer');
  assert.equal(items(root).filter((m) => m.getAttribute('data-role') === 'user').length, 1, 'no second copy of the message');
  assert.equal(maybe(root, 'msg-noanswer'), null);
});

test('the quota notice: keyless advice to add a key, or "Try again later" when a key is set; it sits under the text', async () => {
  for (const keyed of [false, true]) {
    const data = new FakeData(() => ({ ok: false, reason: 'quota', message: 'x' }));
    data.keyed = keyed;
    const r = await rig({ data, rounds: [[text('partial '), toolCall('a', 'market_price'), end('tool_use')], answer('no data')] });
    const root = r.dom.root;
    type(root, 'price?');
    one(root, 'send').click();
    await until(() => !r.app.running, 'the end');
    const n = one(root, 'notice');
    assert.equal(n.getAttribute('data-notice'), 'quota');
    assert.equal(n.getAttribute('data-state'), 'warn');
    assert.equal(txt(n), keyed ? 'Product A quota reached.Try again later.' : 'Product A quota reached.Add a free data key in Settings > AI.');
    assert.equal(maybe(n, 'x'), null);
    const a = items(root)[1];
    const kids = a.childNodes.map((c) => c.getAttribute('data-t'));
    assert.ok(kids.indexOf('msg-text') < kids.indexOf('notice'), `under the text: ${kids}`);
    assert.equal(txt(one(a, 'step-reason')), 'Product A quota reached.');
    assert.equal(txt(one(a, 'step-status')), 'No result');
  }
});

test('the other notices: step limit and max_tokens under the text; trimmed and no_tools above the steps', async () => {
  const r1 = await rig({ rounds: [[text('cut'), end('max_tokens')]] });
  type(r1.dom.root, 'q');
  one(r1.dom.root, 'send').click();
  await until(() => !r1.app.running, 'the end');
  assert.equal(txt(one(r1.dom.root, 'notice')), 'The answer was cut off at the length limit. Ask it to continue.');
  assert.equal(one(r1.dom.root, 'notice').getAttribute('data-state'), 'info');

  const rounds = Array.from({ length: 6 }, (_, i) => [toolCall(`c${i}`, 'market_price'), end('tool_use')]);
  const r2 = await rig({ rounds: rounds as never });
  type(r2.dom.root, 'q');
  one(r2.dom.root, 'send').click();
  await until(() => !r2.app.running, 'the end');
  assert.equal(txt(one(r2.dom.root, 'notice')), 'Reached the limit of 6 rounds of data lookups for one answer. Send another message to continue.');

  const r3 = await rig({ providers: [OLLAMA], rounds: [answer('plain')] });
  type(r3.dom.root, 'q');
  one(r3.dom.root, 'send').click();
  await until(() => !r3.app.running, 'the end');
  const a = items(r3.dom.root)[1];
  assert.equal(a.childNodes[0].getAttribute('data-notice'), 'no_tools');
  assert.equal(txt(a.childNodes[0]), 'No EVE data in this mode.This answer comes from the model alone and may be wrong about EVE.');
});

test('the trimmed notice shows above the answer when older messages were left out', async () => {
  const small = { ...ANTHROPIC, models: [{ id: 'sonnet', tools: true, maxContext: 4720 }] };
  const r = await rig({ providers: [small], rounds: [answer('a'), answer('b'), answer('c')] });
  const root = r.dom.root;
  const big = 'x'.repeat(800);
  for (const w of ['one', 'two', 'three']) { type(root, `${w} ${big}`); one(root, 'send').click(); await until(() => !r.app.running, w); }
  const n = all(root, 'notice');
  assert.equal(n.length, 1);
  assert.equal(n[0].getAttribute('data-notice'), 'trimmed');
  assert.equal(n[0].getAttribute('data-state'), 'info');
  assert.equal(txt(n[0]), 'Earlier messages were left out to fit the model\u2019s context. The answer may not take them into account.');
});

test('a model with tools: false: the warning under the selects and the empty block says so; a session without the data API has its own sentence', async () => {
  const r = await rig({ providers: [OLLAMA] });
  const w = one(r.dom.root, 'no-data-warning');
  assert.equal(w.getAttribute('role'), 'note');
  assert.equal(txt(w), 'No EVE data in this modeThis model cannot use tools. Answers come from the model alone and may be wrong about EVE.');
  assert.equal(one(r.dom.root, 'chat-empty').getAttribute('data-state'), 'no_tools');
  assert.equal(txt(one(r.dom.root, 'chat-empty').childNodes[1]!.childNodes[1]), 'This mode has no EVE data tools. Answers come from the model alone.');
  assert.equal(one(r.dom.root, 'pick-model').getAttribute('title'), 'llama3.2 (default, chat only), context 32 k tokens');

  const r2 = await rig({ data: null });
  assert.equal(txt(one(r2.dom.root, 'no-data-warning')), 'No EVE data in this modeEVE data tools are not available now. Answers come from the model alone and may be wrong about EVE.');
  type(r2.dom.root, 'hi');
  assert.equal(one(r2.dom.root, 'send').hasAttribute('disabled'), false, 'the chat works without the data API');

  const r3 = await rig();
  assert.equal(maybe(r3.dom.root, 'no-data-warning'), null);
  assert.equal(maybe(one(r3.dom.root, 'chat-empty'), 'x'), null);
  assert.equal(one(r3.dom.root, 'chat-empty').hasAttribute('data-state'), false);
});

test('a provider without models: "No models", the model select and Send are off', async () => {
  const r = await rig({ providers: [{ ...OLLAMA, models: [], defaultModel: null }] });
  const root = r.dom.root;
  assert.equal(txt(one(root, 'pick-model').childNodes[0]), 'No models');
  assert.equal(one(root, 'pick-model').hasAttribute('disabled'), true);
  assert.equal(txt(one(root, 'no-models')), 'No modelsThis provider lists no models. Add one in Settings > AI.');
  assert.equal(maybe(root, 'no-data-warning'), null);
  type(root, 'text');
  assert.equal(one(root, 'send').hasAttribute('disabled'), true);
});

test('no provider: the block with Check again, the input and Send off; Check again reads providers() again', async () => {
  const r = await rig({ providers: [] });
  const root = r.dom.root;
  assert.ok(maybe(root, 'no-provider'));
  assert.equal(maybe(root, 'picker'), null);
  assert.equal(one(root, 'input').hasAttribute('disabled'), true);
  assert.equal(one(root, 'input').getAttribute('placeholder'), 'Set up an AI provider in Settings > AI to start');
  assert.equal(one(root, 'composer').getAttribute('data-state'), 'disabled');
  const calls = r.ai.providerCalls;
  r.ai.providerList = [ANTHROPIC];
  one(root, 'providers-refresh').click();
  await until(() => maybe(root, 'no-provider') === null, 'the provider');
  assert.equal(r.ai.providerCalls, calls + 1);
  assert.ok(maybe(root, 'picker'));
  assert.equal(one(root, 'input').hasAttribute('disabled'), false);
});

test('providers() is read again when the window gets focus or the page becomes visible', async () => {
  const r = await rig();
  const n = r.ai.providerCalls;
  r.dom.win.fire('focus');
  await tick(2);
  assert.equal(r.ai.providerCalls, n + 1);
  r.dom.doc.visibilityState = 'hidden';
  r.dom.doc.fire('visibilitychange');
  await tick(2);
  assert.equal(r.ai.providerCalls, n + 1, 'not when it becomes hidden');
  r.dom.doc.visibilityState = 'visible';
  r.dom.doc.fire('visibilitychange');
  await tick(2);
  assert.equal(r.ai.providerCalls, n + 2);
});

// ---- steps and sources ---------------------------------------------------------------------------------------------------------------------------------------
test('citation chips list the attribution names, licences and URLs as plain text, never as links', async () => {
  const data = new FakeData((t) => okResult(t, { attribution: [{ name: 'EVE Static Data Export (via Fuzzwork)', url: 'https://www.fuzzwork.co.uk/dump/', license: 'Fenris Creations game data under the EVE Developer License Agreement; converted by Fuzzwork Enterprises' }, { name: 'Market order book', url: 'https://data.eve-cyno.dev/sources/market', license: 'CC BY 4.0' }] }));
  const r = await rig({ data, rounds: [[toolCall('a', 'market_price'), end('tool_use')], answer('done')] });
  const root = r.dom.root;
  type(root, 'q');
  one(root, 'send').click();
  await until(() => !r.app.running, 'the end');
  assert.deepEqual(all(root, 'cite-name').map(txt), ['EVE Static Data Export (via Fuzzwork)', 'Market order book']);
  assert.deepEqual(all(root, 'cite-license').map(txt), ['Fenris Creations game data under the EVE Developer License Agreement; converted by Fuzzwork Enterprises', 'CC BY 4.0']);
  assert.deepEqual(all(root, 'cite-url').map(txt), ['https://www.fuzzwork.co.uk/dump/', 'https://data.eve-cyno.dev/sources/market']);
  const c = all(root, 'cite')[0];
  assert.equal(c.getAttribute('role'), 'group');
  assert.equal(c.getAttribute('aria-label'), 'Source: EVE Static Data Export (via Fuzzwork), licence Fenris Creations game data under the EVE Developer License Agreement; converted by Fuzzwork Enterprises');
  assert.equal(one(c, 'cite-url').getAttribute('title'), 'https://www.fuzzwork.co.uk/dump/');
  assert.ok(!elements(root).some((e) => e.tagName === 'a' || e.tagName === 'img' || e.hasAttribute('href') && e.tagName !== 'use'));
  assert.equal(txt(one(root, 'step-status')), 'Done');
  assert.equal(one(root, 'step').getAttribute('data-state'), 'ok');
});

test('the first 4 steps and every failed step show, the rest fold behind a button that counts them', async () => {
  const calls = Array.from({ length: 3 }, (_, i) => toolCall(`x${i}`, 'market_price'));
  const data = new FakeData((_t, _a, n) => (n === 5 ? { ok: false, reason: 'key_required', message: 'm' } : okResult('market_price', { attribution: [] })));
  const rounds = [[...calls, toolCall('x3', 'market_price'), end('tool_use')], [toolCall('y0', 'market_price'), toolCall('y1', 'market_price'), toolCall('y2', 'market_price'), toolCall('y3', 'market_price'), end('tool_use')], answer('done')];
  const r = await rig({ data, rounds: rounds as never });
  const root = r.dom.root;
  type(root, 'q');
  one(root, 'send').click();
  await until(() => !r.app.running, 'the end');
  const steps = all(root, 'step');
  assert.equal(steps.length, 5, 'steps 1-4 and the failed 6th');
  assert.equal(steps[4].getAttribute('data-state'), 'failed');
  assert.equal(txt(one(steps[4], 'step-reason')), 'This tool needs a data key. Add a free data key in Settings > AI.');
  const more = one(root, 'steps-more');
  assert.equal(txt(more), 'Show 3 more steps');
  assert.equal(more.getAttribute('aria-expanded'), 'false');
  more.click();
  assert.equal(all(root, 'step').length, 8);
  assert.equal(txt(one(root, 'steps-more')), 'Show fewer');
  assert.equal(one(root, 'steps-more').getAttribute('aria-expanded'), 'true');
  assert.equal(r.dom.doc.activeElement, one(root, 'steps-more'), 'the keyboard stays on the button');
  one(root, 'steps-more').click();
  assert.equal(all(root, 'step').length, 5);
});

// .ac-step animates when a node joins the DOM, so a step already drawn must never be detached and inserted again (a re-attached node replays its animation).
test('a stream update keeps the drawn step nodes and inserts only the new ones (replay none)', async () => {
  const inserts = new Map<FakeNode, number>();
  const proto = FakeNodeClass.prototype as unknown as { insertBefore(n: FakeNode, ref: FakeNode | null): FakeNode };
  const orig = proto.insertBefore;
  proto.insertBefore = function (this: FakeNode, n: FakeNode, ref: FakeNode | null): FakeNode { inserts.set(n, (inserts.get(n) ?? 0) + 1); return orig.call(this, n, ref); };
  try {
    const rounds = [[toolCall('a0', 'market_price'), toolCall('a1', 'market_price'), end('tool_use')], [toolCall('b0', 'market_price'), end('tool_use')], answer('done')];
    const r = await rig({ rounds: rounds as never });
    const root = r.dom.root;
    type(root, 'q');
    one(root, 'send').click();
    const seen: FakeNode[] = [];
    await until(() => { for (const li of all(root, 'step')) if (!seen.includes(li)) seen.push(li); return !r.app.running; }, 'the end');
    await tick(5);
    const now = all(root, 'step');
    assert.equal(now.length, 3);
    assert.deepEqual(seen, now, 'no step node was ever replaced by a new one');
    for (const li of now) assert.equal(inserts.get(li), 1, 'each step node was inserted exactly once');
    const ul = one(root, 'steps');
    assert.equal(inserts.get(ul), 1, 'the list node stays too');
    assert.equal(inserts.get(one(root, 'msgs')), 1, 'the message area is not moved when the provider picker goes away (a moved subtree replays every step)');
  } finally { proto.insertBefore = orig; }
});

test('expanding and folding keeps the step nodes that stay shown', async () => {
  const calls = Array.from({ length: 6 }, (_, i) => toolCall(`x${i}`, 'market_price'));
  const r = await rig({ rounds: [[...calls, end('tool_use')], answer('done')] as never });
  const root = r.dom.root;
  type(root, 'q');
  one(root, 'send').click();
  await until(() => !r.app.running, 'the end');
  const first = all(root, 'step');
  assert.equal(first.length, 4);
  one(root, 'steps-more').click();
  const open = all(root, 'step');
  assert.equal(open.length, 6);
  assert.deepEqual(open.slice(0, 4), first, 'the shown steps are the same nodes');
  one(root, 'steps-more').click();
  assert.deepEqual(all(root, 'step'), first, 'folding keeps them as well');
});

test('every DataApiReason has its line; an entry without a reason reads No result only; the 5th call of a round reads Not run with no line', async () => {
  const reasons = ['quota', 'key_required', 'key_rejected', 'not_found', 'bad_arguments', 'unavailable'] as const;
  const lines = ['Product A quota reached.', 'This tool needs a data key. Add a free data key in Settings > AI.', 'The data key was rejected. Check it in Settings > AI.', 'The data API has no such tool.', 'The data API refused the arguments.', 'The data API is not available right now.'];
  const history = new MemoryHistory();
  const c: Conversation = {
    id: 'x', title: 'steps', createdAt: 1, updatedAt: 1, provider: 'anthropic', model: 'sonnet', messages: [],
    items: [
      { role: 'user', text: 'q', tools: [], state: 'done', notices: [] },
      { role: 'assistant', text: 'a', state: 'done', notices: [], tools: [
        ...reasons.map((reason) => ({ tool: 'market_price', ok: false, reason, attribution: [] })),
        { tool: 'type_search', ok: false, attribution: [] },
        { tool: 'fit_validate', ok: false, reason: 'unavailable' as const, notRun: true as const, attribution: [] },
      ] },
    ],
  };
  await history.put(c);
  const r = await rig({ history });
  one(r.dom.root, 'conv-open').click();
  await until(() => all(r.dom.root, 'step').length > 0, 'the steps');
  const steps = all(r.dom.root, 'step');
  assert.equal(steps.length, 7, 'failed steps never fold; the Not run one, the 8th step, does');
  one(r.dom.root, 'steps-more').click();
  steps.splice(0, steps.length, ...all(r.dom.root, 'step'));
  assert.equal(steps.length, 8);
  assert.deepEqual(steps.slice(0, 6).map((s) => txt(one(s, 'step-reason'))), lines);
  assert.equal(maybe(steps[6], 'step-reason'), null);
  assert.equal(txt(one(steps[6], 'step-status')), 'No result');
  assert.equal(steps[7].getAttribute('data-state'), 'notrun');
  assert.equal(txt(one(steps[7], 'step-status')), 'Not run');
  assert.equal(maybe(steps[7], 'step-reason'), null);
});

test('L7: a failed fit step shows its tool name, No result and the board line of its status; the model text and the step never show the character name', async () => {
  const f = new FakeFit();
  const answers: Record<string, unknown> = {
    a: { status: 'not_shared', class: 'character', notes: 'Share this character in Fit manager first.' },
    b: { status: 'busy', class: 'character', notes: 'Fit manager is busy with another calculation. Try again when it is done.' },
    c: { status: 'timeout', class: 'character' },
    d: { status: 'invalid_args', class: 'library' },
    e: { status: 'ok', class: 'library', data: {} },
  };
  f.answer = (_t, _a, n) => answers['abcde'[n]];
  const NAME = 'Zorblax Testpilot'; // synthetic: the only place it exists is the fake's hidden label, which no answer here carries
  const r = await rig({ fit: f, rounds: [[toolCall('a', 'fit_list'), toolCall('b', 'fit_list'), toolCall('c', 'fit_list'), toolCall('d', 'fit_list'), end('tool_use')], [toolCall('e', 'fit_list'), end('tool_use')], answer('done')] });
  const root = r.dom.root;
  type(root, 'q');
  one(root, 'send').click();
  await until(() => !r.app.running, 'the end');
  one(root, 'steps-more').click(); // the 5th step folds behind the button
  const steps = all(root, 'step');
  assert.deepEqual(steps.map((s) => txt(one(s, 'step-tool'))), ['fit_list', 'fit_list', 'fit_list', 'fit_list', 'fit_list']);
  assert.deepEqual(steps.map((s) => txt(one(s, 'step-status'))), ['No result', 'No result', 'No result', 'No result', 'Done']);
  assert.deepEqual(steps.slice(0, 4).map((s) => txt(one(s, 'step-reason'))), [
    'Share the character in Fit manager first: Skills, then the switch.',
    'Fit manager is busy with another calculation.',
    'Fit manager took too long to answer.',
    'Fit manager could not answer this call.',
  ]);
  assert.equal(maybe(steps[4], 'step-reason'), null);
  assert.deepEqual(steps.map((s) => s.getAttribute('data-state')), ['failed', 'failed', 'failed', 'failed', 'ok']);
  assert.equal(all(steps[4], 'cite').length, 0, 'a fit step carries no data source');
  assert.ok(!JSON.stringify(r.app.vitems.map((v) => v.item)).includes(NAME), 'no name in the stored items');
  assert.ok(!txt(root).includes(NAME), 'no name drawn');
  assert.ok(!(await r.history.get((await r.history.list())[0].id) && JSON.stringify(await r.history.get((await r.history.list())[0].id)).includes(NAME)), 'no name in the history');
});

test('L7: the fit_unavailable notice sits above the steps and the answer goes on with the data tools', async () => {
  const f = new FakeFit();
  f.pack = Object.assign(new Error('x'), { code: 'unavailable' });
  const r = await rig({ fit: f, rounds: [[toolCall('a', 'market_price'), end('tool_use')], answer('About 400k.')] });
  const root = r.dom.root;
  type(root, 'cost?');
  one(root, 'send').click();
  await until(() => !r.app.running, 'the end');
  const a = items(root)[1];
  const n = one(a, 'notice');
  assert.equal(n.getAttribute('data-notice'), 'fit_unavailable');
  assert.equal(n.getAttribute('data-state'), 'warn');
  assert.equal(txt(n), 'Fit manager tools are not available now.');
  const kids = a.childNodes.map((c) => c.getAttribute('data-t'));
  assert.ok(kids.indexOf('notice') < kids.indexOf('steps'), `above the steps: ${kids}`);
  assert.equal(msgText(a), 'About 400k.');
  assert.equal(txt(one(a, 'step-status')), 'Done');
});

test('L7: a stored fit reason reloads with its line; a stored unknown reason reads No result only', async () => {
  const history = new MemoryHistory();
  await history.put({
    id: 'y', title: 't', createdAt: 1, updatedAt: 1, provider: 'anthropic', model: 'sonnet', messages: [],
    items: [{ role: 'user', text: 'q', tools: [], state: 'done', notices: [] }, { role: 'assistant', text: 'a', state: 'done', notices: ['fit_unavailable'], tools: [
      { tool: 'fit_list', ok: false, reason: 'not_shared', attribution: [] }, { tool: 'fit_list', ok: false, reason: 'from_the_future' as never, attribution: [] }] }],
  });
  const r = await rig({ history });
  one(r.dom.root, 'conv-open').click();
  await until(() => all(r.dom.root, 'step').length > 0, 'the steps');
  const steps = all(r.dom.root, 'step');
  assert.equal(txt(one(steps[0], 'step-reason')), 'Share the character in Fit manager first: Skills, then the switch.');
  assert.equal(maybe(steps[1], 'step-reason'), null);
  assert.equal(one(r.dom.root, 'notice').getAttribute('data-notice'), 'fit_unavailable');
});

// ---- untrusted text ------------------------------------------------------------------------------------------------------------------------------------------
test('HTML, links and images in a message stay text; code spans and fenced blocks are code; no markup is ever parsed (innerHTML throws in the fake)', async () => {
  const body = 'Here:\n```js\n<script>alert(1)</script>\n```\nand `x <b>y</b>` plus <img src=x onerror=alert(1)> [a](https://e.x/p) ![i](https://e.x/p.png) https://e.x/q **b**';
  const r = await rig({ rounds: [answer(body)] });
  const root = r.dom.root;
  type(root, '<b>hi</b> `not code`');
  one(root, 'send').click();
  await until(() => !r.app.running, 'the end');
  const [user, asst] = items(root);
  assert.equal(msgText(user), '<b>hi</b> `not code`');
  const t = one(asst, 'msg-text');
  const pre = elements(t).filter((e) => classesOf(e).includes('ac-pre'));
  assert.equal(pre.length, 1);
  assert.equal(txt(pre[0]), '<script>alert(1)</script>');
  assert.equal(pre[0].getAttribute('tabindex'), '0');
  assert.equal(pre[0].getAttribute('dir'), 'ltr');
  const code = elements(t).filter((e) => classesOf(e).includes('ac-code'));
  assert.deepEqual(code.map(txt), ['x <b>y</b>']);
  assert.equal(code[0].tagName, 'code');
  assert.ok(txt(t).includes('<img src=x onerror=alert(1)> [a](https://e.x/p) ![i](https://e.x/p.png) https://e.x/q **b**'));
  assert.ok(!elements(root).some((e) => ['a', 'img', 'script', 'b', 'strong', 'em'].includes(e.tagName)));
  assert.equal(t.getAttribute('dir'), 'auto');
});

test('right-to-left and control characters: a title, a tool name and an attribution name are cleaned for the text, the title and the aria-label', async () => {
  const RLO = '\u202e';
  const data = new FakeData((t) => okResult(t, { attribution: [{ name: `CCP${RLO}Games\u200b`, url: `https://x.example/${RLO}p\nq`, license: `MIT${RLO}` }] }));
  const r = await rig({ data, rounds: [[toolCall('a', 'market_price'), end('tool_use')], answer(`ans${RLO}wer \u200dZWJ\u200d kept`)] });
  const root = r.dom.root;
  type(root, `Fit report${RLO} exe.txt`);
  one(root, 'send').click();
  await until(() => !r.app.running, 'the end');
  assert.equal(txt(one(root, 'conv-title')), 'Fit report exe.txt');
  assert.equal(one(root, 'conv-title').getAttribute('title'), 'Fit report exe.txt');
  assert.equal(txt(one(root, 'conv-open')), 'Fit report exe.txt' + txt(one(root, 'conv-time')));
  assert.ok(!one(root, 'conv-open').getAttribute('aria-label')!.includes(RLO));
  assert.ok(!one(root, 'conv-delete').getAttribute('aria-label')!.includes(RLO));
  assert.equal(txt(one(root, 'cite-name')), 'CCPGames');
  assert.equal(one(root, 'cite-name').getAttribute('title'), 'CCPGames');
  assert.equal(txt(one(root, 'cite-license')), 'MIT');
  assert.equal(txt(one(root, 'cite-url')), 'https://x.example/p q');
  assert.equal(one(root, 'cite').getAttribute('aria-label'), 'Source: CCPGames, licence MIT');
  assert.equal(msgText(items(root)[1]), 'answer \u200dZWJ\u200d kept');
  for (const e of elements(root)) for (const v of [...e.attrs.values(), e.nodeType === 1 && e.childNodes.length === 1 && e.childNodes[0].nodeType === 3 ? e.childNodes[0].data : '']) assert.ok(!/[\u202a-\u202e\u2066-\u2069]/.test(v), `${e.tagName} ${v}`);
});

test('a tool name with an RLO and a hidden character is cleaned in the step', async () => {
  const history = new MemoryHistory();
  await history.put({
    id: 'x', title: `Fit report\u202e exe.txt`, createdAt: 1, updatedAt: 1, provider: null, model: null, messages: [],
    items: [{ role: 'user', text: 'q', tools: [], state: 'done', notices: [] }, { role: 'assistant', text: 'a', state: 'done', notices: [], tools: [{ tool: `get_ship\u200b\u2066stats`, ok: true, attribution: [] }] }],
  });
  const r = await rig({ history });
  assert.equal(txt(one(r.dom.root, 'conv-open')).startsWith('Fit report exe.txt'), true);
  one(r.dom.root, 'conv-open').click();
  await until(() => all(r.dom.root, 'step').length === 1, 'the step');
  assert.equal(txt(one(r.dom.root, 'step-tool')), 'get_shipstats');
  assert.equal(one(r.dom.root, 'step-tool').getAttribute('title'), 'get_shipstats');
});

// ---- Copy ----------------------------------------------------------------------------------------------------------------------------------------------------
async function answered(nav?: { clipboard?: { writeText(t: string): Promise<void> } }, copyWorks = true) {
  const r = await rig({ rounds: [answer('The answer.')], viewOptions: { nav } });
  r.dom.doc.copyWorks = copyWorks;
  type(r.dom.root, 'q');
  one(r.dom.root, 'send').click();
  await until(() => !r.app.running, 'the end');
  return r;
}

const hiddenTextareas = (root: FakeNode): FakeNode[] => root.childNodes.filter((c) => c.tagName === 'textarea' && classesOf(c).includes('ac-sr'));

test('Copy: execCommand("copy") runs first, synchronously inside the click, before any await; the clipboard API is not used', async () => {
  let writes = 0;
  const r = await answered({ clipboard: { writeText: async () => { writes++; } } });
  const btn = one(r.dom.root, 'msg-copy');
  btn.click();
  assert.deepEqual(r.dom.doc.copied, ['The answer.'], 'filled before the click handler returned');
  assert.equal(writes, 0);
  assert.equal(one(r.dom.root, 'msg-copy').getAttribute('data-state'), 'copied');
  assert.equal(txt(one(r.dom.root, 'msg-copy')), 'Copied');
  assert.equal(txt(one(r.dom.root, 'live-status')), 'Copied');
  assert.equal(hiddenTextareas(r.dom.root).length, 0, 'the hidden textarea is gone after a good copy');
  assert.equal(r.dom.doc.activeElement, one(r.dom.root, 'msg-copy'), 'the keyboard is back on the Copy button');
  await until(() => one(r.dom.root, 'msg-copy').getAttribute('data-state') === null, 'the reset');
  assert.equal(txt(one(r.dom.root, 'msg-copy')), 'Copy');
  assert.equal(r.dom.doc.activeElement, one(r.dom.root, 'msg-copy'), 'the reset redraws the button and the keyboard stays on it');
});

test('Copy: only when execCommand returns false the clipboard API is tried, with the text of the item only; Copied, the textarea goes, the button has the focus', async () => {
  const written: string[] = [];
  const r = await answered({ clipboard: { writeText: async (t) => { written.push(t); } } }, false);
  one(r.dom.root, 'msg-copy').click();
  assert.deepEqual(written, ['The answer.'], 'writeText is called inside the click too');
  await until(() => one(r.dom.root, 'msg-copy').getAttribute('data-state') === 'copied', 'Copied');
  assert.equal(txt(one(r.dom.root, 'live-status')), 'Copied');
  assert.equal(r.dom.doc.copied.length, 0);
  assert.equal(hiddenTextareas(r.dom.root).length, 0);
  assert.equal(r.dom.doc.activeElement, one(r.dom.root, 'msg-copy'));
});

test('Copy: when execCommand fails and the clipboard API refuses or is missing, the text stays selected and the button reads Press Ctrl+C; the reset gives the keyboard back to the button', async () => {
  for (const nav of [{ clipboard: { writeText: async () => { throw new Error('denied'); } } }, { clipboard: { writeText: () => { throw new Error('sync'); } } }, {}, undefined]) {
    const r = await answered(nav as never, false);
    one(r.dom.root, 'msg-copy').click();
    await until(() => one(r.dom.root, 'msg-copy').getAttribute('data-state') === 'failed', 'failed');
    assert.equal(txt(one(r.dom.root, 'msg-copy')), 'Press Ctrl+C');
    assert.equal(txt(one(r.dom.root, 'live-status')), 'Press Ctrl+C to copy');
    const [ta] = hiddenTextareas(r.dom.root);
    assert.equal(ta.value, 'The answer.');
    assert.equal(r.dom.doc.selection, ta);
    assert.equal(r.dom.doc.activeElement, ta);
    await until(() => one(r.dom.root, 'msg-copy').getAttribute('data-state') === null, 'the reset');
    assert.ok(!r.dom.root.childNodes.includes(ta));
    assert.equal(r.dom.doc.activeElement, one(r.dom.root, 'msg-copy'));
  }
});

test('Copy: a clipboard API whose promise never settles ends in Press Ctrl+C after clipboardMs', async () => {
  const r = await rig({ rounds: [answer('The answer.')], viewOptions: { nav: { clipboard: { writeText: () => new Promise<void>(() => {}) } }, clipboardMs: 10 } });
  r.dom.doc.copyWorks = false;
  type(r.dom.root, 'q');
  one(r.dom.root, 'send').click();
  await until(() => !r.app.running, 'the end');
  one(r.dom.root, 'msg-copy').click();
  await until(() => one(r.dom.root, 'msg-copy').getAttribute('data-state') === 'failed', 'failed');
});

test('Copy: two quick clicks while the clipboard API is answering start one copy', async () => {
  let writes = 0;
  let finish!: () => void;
  const r = await answered({ clipboard: { writeText: () => { writes++; return new Promise<void>((res) => { finish = res; }); } } }, false);
  one(r.dom.root, 'msg-copy').click();
  one(r.dom.root, 'msg-copy').click();
  assert.equal(writes, 1);
  assert.equal(hiddenTextareas(r.dom.root).length, 1, 'one textarea only');
  finish();
  await until(() => one(r.dom.root, 'msg-copy').getAttribute('data-state') === 'copied', 'Copied');
  assert.equal(writes, 1);
  assert.equal(hiddenTextareas(r.dom.root).length, 0);
  one(r.dom.root, 'msg-copy').click(); // a new click after the copy ended copies again
  assert.equal(writes, 2);
  finish();
});

// ---- the keyboard stays where it was when a redraw replaces the focused node --------------------------------------------------------------------------------
test('focus: the picker is rebuilt on a selection change and the keyboard stays on the same select', async () => {
  const r = await rig({ providers: [ANTHROPIC] });
  const before = one(r.dom.root, 'pick-model');
  before.focus();
  r.app.setModel('opus');
  const after = one(r.dom.root, 'pick-model');
  assert.notEqual(after, before, 'the select was rebuilt');
  assert.equal(r.dom.doc.activeElement, after);
});

test('focus: the bar is rebuilt when the title and New change and the keyboard stays on the same button', async () => {
  const r = await rig({ rounds: [answer('x')] });
  const toggle = one(r.dom.root, 'conv-toggle');
  toggle.focus();
  type(r.dom.root, 'a first question');
  one(r.dom.root, 'send').click();
  await until(() => !r.app.running, 'the end');
  assert.notEqual(one(r.dom.root, 'conv-toggle'), toggle, 'the bar was rebuilt');
  assert.equal(r.dom.doc.activeElement, one(r.dom.root, 'conv-toggle'));
});

test('focus: the side pane is rebuilt when the list changes and the keyboard stays on the same row', async () => {
  const history = new MemoryHistory();
  const mk = (id: string, t: number): Conversation => ({ id, title: id, createdAt: t, updatedAt: t, provider: null, model: null, items: [], messages: [] });
  await history.put(mk('one', 2));
  await history.put(mk('two', 1));
  const r = await rig({ history });
  const rows = all(r.dom.root, 'conv-open');
  assert.equal(rows.length, 2);
  rows[1].focus();
  await history.put(mk('three', 3));
  await r.app.reloadList();
  const now = all(r.dom.root, 'conv-open');
  assert.equal(now.length, 3);
  assert.notEqual(now[1], rows[1]);
  assert.equal(r.dom.doc.activeElement, now[1], 'the same place in the list');
});

test('focus: a redraw that does not touch the focused node leaves the focus alone; focus outside the page is not taken', async () => {
  const r = await rig({ rounds: [answer('x')] });
  const input = one(r.dom.root, 'input');
  input.focus();
  r.app.announce('hello');
  assert.equal(r.dom.doc.activeElement, input);
  r.dom.doc.activeElement = null;
  r.app.setModel('opus');
  assert.equal(r.dom.doc.activeElement, null);
});

// ---- keyboard ------------------------------------------------------------------------------------------------------------------------------------------------
test('Enter sends, Shift+Enter does not, Enter during IME composition does not; the input grows to 6 lines', async () => {
  const r = await rig({ rounds: [answer('x')] });
  const root = r.dom.root;
  const input = one(root, 'input');
  type(root, 'a\nb\nc');
  assert.equal(input.getAttribute('rows'), '3');
  type(root, '1\n2\n3\n4\n5\n6\n7\n8');
  assert.equal(input.getAttribute('rows'), '6');
  type(root, 'hello');
  assert.equal(input.getAttribute('rows'), '1');
  const shift = input.fire('keydown', { key: 'Enter', shiftKey: true });
  assert.equal(shift.defaultPrevented, false);
  input.fire('keydown', { key: 'Enter', isComposing: true });
  input.fire('keydown', { key: 'Enter', keyCode: 229 });
  assert.equal(r.ai.requests.length, 0);
  const e = input.fire('keydown', { key: 'Enter' });
  assert.equal(e.defaultPrevented, true);
  assert.equal(r.ai.requests.length, 1);
  assert.equal(input.value, '');
});

test('while an answer is written Enter does nothing (no send, no new line), Escape does nothing, and the draft stays editable', async () => {
  const r = await rig({ rounds: [[text('part'), { type: 'usage', inputTokens: 1, outputTokens: 1 }]] });
  const root = r.dom.root;
  type(root, 'first');
  one(root, 'send').click();
  await until(() => r.app.running, 'running');
  const input = one(root, 'input');
  input.value = 'draft';
  input.fire('input');
  assert.equal(input.hasAttribute('disabled'), false);
  const e = input.fire('keydown', { key: 'Enter' });
  assert.equal(e.defaultPrevented, true);
  input.fire('keydown', { key: 'Escape' });
  assert.equal(r.ai.requests.length, 1);
  assert.equal(r.app.running, true);
  assert.equal(input.value, 'draft');
  r.app.stop();
  assert.equal(one(root, 'send').hasAttribute('disabled'), false, 'the draft can be sent at once');
});

// ---- the list ------------------------------------------------------------------------------------------------------------------------------------------------
async function withThree() {
  const r = await rig({ rounds: [answer('a'), answer('b'), answer('c')] });
  const root = r.dom.root;
  for (const q of ['one', 'two', 'three']) {
    type(root, q);
    one(root, 'send').click();
    await until(() => !r.app.running, q);
    if (q !== 'three') one(root, 'conv-new').click();
  }
  return r;
}

test('the list is newest first, the open row is current, count and times are written; rows open a conversation', async () => {
  const r = await withThree();
  const root = r.dom.root;
  assert.deepEqual(elements(root).filter((e) => classesOf(e).includes('ac-conv-title')).map(txt), ['three', 'two', 'one']);
  assert.equal(txt(one(root, 'conv-count')), '3 conversations');
  const rows = all(root, 'conv');
  assert.equal(rows[0].getAttribute('data-state'), 'current');
  assert.equal(one(rows[0], 'conv-open').getAttribute('aria-current'), 'true');
  assert.match(one(rows[0], 'conv-open').getAttribute('aria-label')!, /^Open three, /);
  assert.equal(one(rows[0], 'conv-delete').getAttribute('aria-label'), 'Delete conversation three');
  assert.equal(one(rows[0], 'conv-delete').getAttribute('title'), 'Delete');
  assert.match(one(rows[0], 'conv-time').getAttribute('datetime')!, /^\d{4}-\d\d-\d\dT\d\d:\d\d$/);
  one(rows[2], 'conv-open').click();
  await until(() => txt(one(root, 'conv-title')) === 'one', 'the opened conversation');
  assert.deepEqual(items(root).map(msgText), ['one', 'a']);
  assert.equal(all(root, 'conv')[2].getAttribute('data-state'), 'current');
});

test('delete: its own confirmation (alertdialog, focus on Keep), Escape and Keep leave the row, Delete removes it and the focus goes to the next row', async () => {
  const r = await withThree();
  const root = r.dom.root;
  one(all(root, 'conv')[1], 'conv-delete').click();
  const row = all(root, 'conv')[1];
  assert.equal(row.getAttribute('data-state'), 'confirm');
  const c = one(row, 'conv-delete-confirm');
  assert.equal(c.getAttribute('role'), 'alertdialog');
  assert.equal(c.getAttribute('aria-label'), 'Delete this conversation?');
  assert.equal(maybe(row, 'conv-delete'), null, 'the confirmation replaces the delete button');
  assert.equal(r.dom.doc.activeElement, one(row, 'conv-delete-cancel'));
  one(c, 'conv-delete-cancel').click();
  assert.equal(all(root, 'conv').length, 3);
  assert.equal(r.dom.doc.activeElement, one(all(root, 'conv')[1], 'conv-delete'), 'back on its delete button');
});

test('delete: Escape is Keep; Delete removes the row and the focus goes to the next row, else the previous, else the input', async () => {
  const r = await withThree();
  const root = r.dom.root;
  one(all(root, 'conv')[1], 'conv-delete').click();
  const aside = one(root, 'conv-pane');
  aside.fire('keydown', { key: 'Escape' });
  assert.equal(all(root, 'conv')[1].getAttribute('data-state'), null);
  one(all(root, 'conv')[1], 'conv-delete').click();
  one(root, 'conv-delete-ok').click();
  await until(() => all(root, 'conv').length === 2, 'the delete');
  assert.deepEqual(all(root, 'conv-open').map((b) => b.getAttribute('aria-label')!.split(',')[0]), ['Open three', 'Open one']);
  assert.equal(r.dom.doc.activeElement, all(root, 'conv-open')[1], 'the next row');
  one(all(root, 'conv')[1], 'conv-delete').click();
  one(root, 'conv-delete-ok').click();
  await until(() => all(root, 'conv').length === 1, 'the second delete');
  assert.equal(r.dom.doc.activeElement, all(root, 'conv-open')[0], 'no next row: the previous one');
  one(all(root, 'conv')[0], 'conv-delete').click();
  one(root, 'conv-delete-ok').click();
  await until(() => all(root, 'conv').length === 0, 'the last delete');
  assert.equal(r.dom.doc.activeElement, one(root, 'input'));
  assert.ok(maybe(root, 'conv-empty'));
  assert.equal(txt(one(root, 'conv-title')), 'New conversation', 'the open conversation was deleted: an empty one');
  assert.ok(maybe(root, 'chat-empty'));
});

test('Clear all: the confirmation replaces the button, names the count, Escape is Keep and returns the focus; Delete all leaves an empty chat and the focus on the input', async () => {
  const r = await withThree();
  const root = r.dom.root;
  one(root, 'conv-clear').click();
  assert.equal(maybe(root, 'conv-clear'), null);
  const c = one(root, 'conv-clear-confirm');
  assert.equal(c.getAttribute('role'), 'alertdialog');
  assert.equal(c.getAttribute('aria-label'), 'Delete all 3 conversations?');
  assert.equal(txt(one(c, 'conv-clear-ok')), 'Delete all');
  assert.equal(r.dom.doc.activeElement, one(c, 'conv-clear-cancel'));
  one(root, 'conv-pane').fire('keydown', { key: 'Escape' });
  assert.equal(maybe(root, 'conv-clear-confirm'), null);
  assert.equal(r.dom.doc.activeElement, one(root, 'conv-clear'));
  one(root, 'conv-clear').click();
  one(root, 'conv-clear-ok').click();
  await until(() => all(root, 'conv').length === 0, 'Clear all');
  assert.equal(r.dom.doc.activeElement, one(root, 'input'));
  assert.equal(txt(one(root, 'conv-count')), '0 conversations');
  assert.equal(one(root, 'conv-clear').hasAttribute('disabled'), true);
  assert.equal(txt(one(root, 'conv-title')), 'New conversation');
});

test('Clear all with one conversation asks about "the only conversation"', async () => {
  const r = await rig({ rounds: [answer('a')] });
  type(r.dom.root, 'q');
  one(r.dom.root, 'send').click();
  await until(() => !r.app.running, 'the end');
  one(r.dom.root, 'conv-clear').click();
  const c = one(r.dom.root, 'conv-clear-confirm');
  assert.equal(c.getAttribute('aria-label'), 'Delete the only conversation?');
  assert.equal(txt(one(c, 'conv-clear-ok')), 'Delete');
  assert.equal(txt(one(r.dom.root, 'conv-count')), '1 conversation');
});

test('narrow windows: Conversations opens the list pane, Back to chat, a row and New conversation return to the chat', async () => {
  const r = await withThree();
  const root = r.dom.root;
  const app = one(root, 'conv-pane').parentNode!;
  assert.equal(app.getAttribute('data-view'), 'chat');
  one(root, 'conv-toggle').click();
  assert.equal(app.getAttribute('data-view'), 'list');
  one(root, 'list-back').click();
  assert.equal(app.getAttribute('data-view'), 'chat');
  one(root, 'conv-toggle').click();
  all(root, 'conv-open')[1].click();
  await until(() => app.getAttribute('data-view') === 'chat', 'the chat view');
  assert.equal(txt(one(root, 'conv-title')), 'two');
  one(root, 'conv-toggle').click();
  one(root, 'conv-new').click();
  assert.equal(app.getAttribute('data-view'), 'chat');
});

test('hist-open (quota) opens the list, in a narrow window the list view', async () => {
  const history = new MemoryHistory();
  history.put = async () => { throw new HistoryError('quota', 'The browser has no room left for the history.'); };
  const r = await rig({ history, rounds: [answer('a')] });
  type(r.dom.root, 'q');
  one(r.dom.root, 'send').click();
  await until(() => !r.app.running, 'the end');
  const b = one(r.dom.root, 'hist-error');
  assert.equal(b.getAttribute('data-state'), 'quota');
  assert.equal(b.getAttribute('data-op'), 'save');
  assert.equal(b.getAttribute('role'), 'alert');
  assert.equal(txt(one(b, 'hist-error-message')), 'The browser has no room left for the history.');
  assert.equal(txt(one(b, 'hist-error-next')), 'This conversation is kept only while AI Chat stays open. Open the list and delete old conversations to make room. It is saved again as soon as a delete succeeds.');
  assert.equal(b.parentNode, one(r.dom.root, 'composer'), 'above the input');
  assert.equal(msgText(items(r.dom.root)[1]), 'a', 'the answer stays on screen');
  one(b, 'hist-open').click();
  assert.equal(one(r.dom.root, 'conv-pane').parentNode!.getAttribute('data-view'), 'list');
});

test('another save failure: one fixed sentence and no button', async () => {
  const history = new MemoryHistory();
  history.put = async () => { throw new HistoryError('failed', 'The history could not be saved.'); };
  const r = await rig({ history, rounds: [answer('a')] });
  type(r.dom.root, 'q');
  one(r.dom.root, 'send').click();
  await until(() => !r.app.running, 'the end');
  const b = one(r.dom.root, 'hist-error');
  assert.equal(b.getAttribute('data-state'), 'failed');
  assert.equal(txt(one(b, 'hist-error-message')), 'The history could not be saved.');
  assert.equal(txt(one(b, 'hist-error-next')), 'This conversation is kept only while AI Chat stays open. Your next message tries to save it again.');
  assert.equal(maybe(b, 'hist-open'), null);
  assert.equal(maybe(b, 'hist-retry'), null);
});

test('a read error sits under the list header with Try again, which calls list() again; a change error has no button', async () => {
  const history = new MemoryHistory();
  let fail = true;
  history.list = async () => { if (fail) throw new HistoryError('failed', 'The history could not be read.'); return []; };
  const r = await rig({ history });
  const b = one(r.dom.root, 'hist-error');
  assert.equal(b.getAttribute('data-op'), 'read');
  assert.equal(txt(one(b, 'hist-error-next')), 'Try again. If it keeps failing, close AI Chat and open it again.');
  assert.equal(b.parentNode, one(r.dom.root, 'conv-pane'));
  fail = false;
  one(b, 'hist-retry').click();
  await until(() => maybe(r.dom.root, 'hist-error') === null, 'the retry');

  const h2 = new MemoryHistory();
  await h2.put({ id: 'x', title: 't', createdAt: 1, updatedAt: 1, provider: null, model: null, items: [], messages: [] });
  h2.remove = async () => { throw new HistoryError('failed', 'The history could not be changed.'); };
  const r2 = await rig({ history: h2 });
  one(r2.dom.root, 'conv-delete').click();
  one(r2.dom.root, 'conv-delete-ok').click();
  await until(() => maybe(r2.dom.root, 'hist-error') !== null, 'the change error');
  const e = one(r2.dom.root, 'hist-error');
  assert.equal(e.getAttribute('data-op'), 'change');
  assert.equal(txt(one(e, 'hist-error-message')), 'The history could not be changed.');
  assert.equal(txt(one(e, 'hist-error-next')), 'Try again.');
  assert.equal(maybe(e, 'hist-retry'), null);
  assert.equal(all(r2.dom.root, 'conv').length, 1);
});

// ---- actions and chrome --------------------------------------------------------------------------------------------------------------------------------------
test('no action bar: the foot holds Copy and the Stopped tag only, also when an action is registered (the board draws no place for one)', async () => {
  resetActions();
  const r = await rig({ rounds: [answer('x')] });
  type(r.dom.root, 'q');
  one(r.dom.root, 'send').click();
  await until(() => !r.app.running, 'the end');
  const foot = (a: FakeNode) => a.childNodes.filter((c) => classesOf(c).includes('ac-foot'));
  assert.deepEqual(foot(items(r.dom.root)[1]).map((f) => f.childNodes.map((c) => c.getAttribute('data-t'))), [['msg-copy']]);
  registerAction({ id: 'map', label: 'Show on map', run() {} });
  r.app.vitems.at(-1)!.rev++;
  r.app.announce('');
  assert.deepEqual(foot(items(r.dom.root)[1]).map((f) => f.childNodes.map((c) => c.getAttribute('data-t'))), [['msg-copy']]);
  assert.equal(foot(items(r.dom.root)[0]).length, 0, 'a user message has no foot');
  resetActions();
});

test('the view builds with createElement only: no class, hook or state outside the board', async () => {
  const r = await rig({ rounds: [answer('x')] });
  type(r.dom.root, 'q');
  one(r.dom.root, 'send').click();
  await until(() => !r.app.running, 'the end');
  const classes = new Set(elements(r.dom.root).flatMap(classesOf));
  for (const c of classes) assert.match(c, /^ac-/);
  const roots = elements(r.dom.root).filter((e) => e.tagName === 'svg');
  assert.ok(roots.length > 0 && roots.every((s) => s.ns === 'http://www.w3.org/2000/svg' && s.getAttribute('aria-hidden') === 'true'));
  assert.ok(elements(r.dom.root).filter((e) => e.tagName === 'use').every((u) => /^#ac-i-[a-z]+$/.test(u.getAttribute('href')!)));
});

test('the live region is a status; the log is not announced delta by delta', async () => {
  const r = await rig();
  assert.equal(one(r.dom.root, 'live-status').getAttribute('role'), 'status');
  assert.equal(one(r.dom.root, 'msgs').getAttribute('role'), 'log');
  assert.equal(one(r.dom.root, 'msgs').getAttribute('aria-live'), 'off');
  assert.equal(one(r.dom.root, 'msgs').getAttribute('aria-label'), 'Conversation');
});

test('an unexpected tool of the host does not crash the view: a refused call is a failed step', async () => {
  const data = new FakeData(() => { throw rejection('bad_params'); });
  const r = await rig({ data, rounds: [[toolCall('a', 'market_price'), end('tool_use')], answer('ok')] });
  type(r.dom.root, 'q');
  one(r.dom.root, 'send').click();
  await until(() => !r.app.running, 'the end');
  assert.equal(txt(one(r.dom.root, 'step-reason')), 'The data API refused the arguments.');
});

test('fake DOM nodes print as a small value, so a failing assert on nodes stays small and fast', async () => {
  const { inspect } = await import('node:util');
  const r = await answered();
  const btn = one(r.dom.root, 'msg-copy');
  const other = one(r.dom.root, 'send');
  assert.equal(inspect(btn), `<${btn.tagName} data-t="msg-copy">`);
  assert.ok(inspect(btn.firstChild).length < 60);
  assert.ok(inspect(r.dom.doc).length < 40);
  // assert prints with customInspect off and depth 1000: the tree behind a node must not be reachable by enumeration
  const plain = inspect(btn, { customInspect: false, depth: 1000, compact: false, maxArrayLength: Infinity });
  assert.ok(plain.length < 1500, `plain dump of one node: ${plain.length}`);
  const t0 = Date.now();
  let err: Error | null = null;
  try { assert.equal(btn, other); } catch (e) { err = e as Error; }
  assert.ok(err !== null, 'two different nodes are not equal');
  assert.ok(err!.message.length < 3000, `message length ${err!.message.length}`);
  assert.ok(Date.now() - t0 < 1000);
});

test('Copy: a slow clipboard answer does not pull the keyboard back from the input the user clicked into', async () => {
  let finish!: () => void;
  const r = await answered({ clipboard: { writeText: () => new Promise<void>((res) => { finish = res; }) } }, false);
  one(r.dom.root, 'msg-copy').click();
  one(r.dom.root, 'input').focus(); // the user moves on during the wait
  finish();
  await until(() => one(r.dom.root, 'msg-copy').getAttribute('data-state') === 'copied', 'Copied');
  assert.equal(r.dom.doc.activeElement, one(r.dom.root, 'input'), 'the input keeps the keyboard');
});

test('A: the claude_cli_refused notice is drawn when the conversation used character data and claude-cli is picked', async () => {
  const f = new FakeFit();
  f.answer = () => ({ status: 'ok', class: 'character', data: {} });
  const r = await rig({ fit: f, providers: [{ ...ANTHROPIC, isDefault: true }, CLAUDE_CLI], rounds: [[toolCall('c1', 'character_skill_gaps'), end('tool_use')], answer('done')] });
  assert.equal(all(r.dom.root, 'notice').length, 0);
  await r.app.send('q').done;
  r.app.setProvider('claude-cli');
  const n = one(r.dom.root, 'notice');
  assert.equal(n.getAttribute('data-notice'), 'claude_cli_refused');
  assert.equal(n.getAttribute('data-state'), 'warn');
  assert.equal(txt(n), 'This conversation used character data. Claude Code cannot receive it. Start a new conversation to use Claude Code.');
});

test('A: a refused switch to claude-cli redraws the picker, which shows the provider that stays', async () => {
  const f = new FakeFit();
  f.answer = () => ({ status: 'ok', class: 'character', data: {} });
  const r = await rig({ fit: f, providers: [{ ...ANTHROPIC, isDefault: true }, CLAUDE_CLI], rounds: [[toolCall('c1', 'character_skill_gaps'), end('tool_use')], answer('done')] });
  await r.app.send('q').done;
  const before = one(r.dom.root, 'pick-provider');
  before.value = 'claude-cli';
  before.fire('change');
  const after = one(r.dom.root, 'pick-provider');
  assert.notEqual(after, before, 'redrawn');
  assert.equal(r.app.provider()!.id, 'anthropic');
  const sel = after.childNodes.filter((o) => o.hasAttribute('selected')).map((o) => txt(o));
  assert.deepEqual(sel, ['Anthropic (default)']);
});

// The last test of this file (node:test runs a file's tests in order): every hook, state, code and notice of the chat board was drawn by some test above.
// "Declared" (design.test) is not "drawn": a state no test ever reaches could be broken without a failure. A hook that is on the board but unreachable on a
// fake page is named here with the reason, never skipped silently.
const NOT_DRAWN_HERE: Record<string, string> = {};
test('every hook, state, code and notice of the chat board is drawn by some test of this file', () => {
  const board = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'design', 'plugin-aichat-html-2026-11-11.html'), 'utf8');
  const listed = (label: string): string[] => {
    const m = new RegExp(`^${label}: (.*)$`, 'm').exec(board);
    assert.ok(m, `the board lists ${label}`);
    return m[1].trim().split(/\s+/);
  };
  const want: [string, string[], Set<string>][] = [
    ['hook', listed('data-t hooks \\(tests select these\\)'), DRAWN.hooks], ['state', listed('data-state values'), DRAWN.states],
    ['code', listed('data-code values'), DRAWN.codes], ['notice', listed('data-notice values'), DRAWN.notices],
  ];
  assert.deepEqual(want.map(([, l]) => l.length), [61, 17, 6, 7]);
  const missing = want.flatMap(([what, list, drawn]) => list.filter((x) => !drawn.has(x) && NOT_DRAWN_HERE[`${what} ${x}`] === undefined).map((x) => `${what} ${x}`));
  assert.deepEqual(missing, [], 'drawn by no test');
  for (const k of Object.keys(NOT_DRAWN_HERE)) assert.ok(!DRAWN.hooks.has(k.split(' ')[1]) || !k.startsWith('hook'), `${k} is drawn now: remove it from NOT_DRAWN_HERE`);
});

test('PO-M2: view state of items that left the board (expanded steps, copy timers) is dropped on the next render', async () => {
  const calls = Array.from({ length: 5 }, (_, i) => toolCall(`x${i}`, 'market_price'));
  const r = await rig({ rounds: [[...calls, end('tool_use')], answer('done')] as never });
  const root = r.dom.root;
  type(root, 'q');
  one(root, 'send').click();
  await until(() => !r.app.running, 'the end');
  one(root, 'steps-more').click();
  one(root, 'msg-copy').click();
  assert.deepEqual(r.view!.retained(), { expanded: 1, copies: 1 });
  r.app.newConversation();
  assert.deepEqual(r.view!.retained(), { expanded: 0, copies: 0 }, 'nothing of the old items stays');
});

test('PO-M3: 2 000 one-character deltas are drawn in a bounded number of parses and the last delta is not lost', async () => {
  const frames: (() => void)[] = [];
  const r = await rig({ rounds: [[text('y')]], viewOptions: { raf: (cb) => { frames.push(cb); } } });
  const root = r.dom.root;
  const flush = (): void => { for (const f of frames.splice(0)) f(); };
  let drawn = 0; // characters handed to the DOM as text nodes: what the parser produced
  const mk = r.dom.doc.createTextNode.bind(r.dom.doc);
  r.dom.doc.createTextNode = (t: string) => { drawn += t.length; return mk(t); };
  type(root, 'q');
  one(root, 'send').click();
  await until(() => r.ai.requests.length === 1 && msgText(items(root)[1] ?? one(root, 'msgs')).includes('y'), 'first delta');
  const id = r.ai.requests[0].id;
  drawn = 0;
  const settle = (): Promise<void> => new Promise((res) => setImmediate(res));
  for (let i = 1; i < 2000; i++) {
    r.ai.emit({ type: 'text', id, delta: 'y' } as never);
    await settle();
    if (i % 500 === 0) flush();
  }
  r.ai.emit({ type: 'end', id, reason: 'stop' } as never);
  await until(() => !r.app.running, 'the end');
  // no flush(): a hidden page pauses requestAnimationFrame, so the end must draw the whole text by itself
  assert.equal(msgText(items(root)[1]), 'y'.repeat(2000), 'the final text is whole without a frame');
  assert.ok(drawn < 4 * 2000 + 4 * 2000, `parsed ${drawn} characters for 2000 deltas`);
});

test('PO-M3: stop() with a frame still pending draws the text received so far, without a frame', async () => {
  const frames: (() => void)[] = [];
  const r = await rig({ rounds: [[text('y')]], viewOptions: { raf: (cb) => { frames.push(cb); } } });
  const root = r.dom.root;
  type(root, 'q');
  one(root, 'send').click();
  await until(() => r.ai.requests.length === 1 && msgText(items(root)[1] ?? one(root, 'msgs')).includes('y'), 'first delta');
  const id = r.ai.requests[0].id;
  for (let i = 1; i < 50; i++) { r.ai.emit({ type: 'text', id, delta: 'y' } as never); await new Promise<void>((res) => setImmediate(res)); }
  assert.ok(frames.length > 0, 'a frame is pending');
  r.app.stop(); // never flushes the frames
  await until(() => !r.app.running, 'the stop');
  assert.equal(msgText(items(root)[1]), 'y'.repeat(50), 'the text so far is drawn without a frame');
});

test('PO-M3: a redraw with the keyboard in the input does not walk the messages', async () => {
  const r = await rig({ rounds: [[text('y'.repeat(50)), ...Array.from({ length: 30 }, () => toolCall('c', 'market_price'))]], viewOptions: { raf: queueMicrotask } });
  const root = r.dom.root;
  type(root, 'q');
  one(root, 'send').click();
  await until(() => r.ai.requests.length === 1 && msgText(items(root)[1] ?? one(root, 'msgs')).includes('y'), 'first delta');
  const id = r.ai.requests[0].id;
  one(root, 'input').focus();
  const msgs = one(root, 'msgs');
  const proto = Object.getPrototypeOf(msgs) as { getAttribute(k: string): string | null };
  const orig = proto.getAttribute;
  let inMsgs = 0;
  proto.getAttribute = function (this: FakeNode, k: string) { if (k === 'data-t' && msgs.contains(this) && this !== msgs) inMsgs++; return orig.call(this, k); };
  try { r.ai.emit({ type: 'text', id, delta: 'z' } as never); await tick(5); } finally { proto.getAttribute = orig; }
  assert.equal(inMsgs, 0, `${inMsgs} hook reads under the messages for one redraw`);
});

// ---- Export -----------------------------------------------------------------------------------------------------------------------------------------------------
async function withSteps(nav?: { clipboard?: { writeText(t: string): Promise<void> } }, copyWorks = true) {
  const data = new FakeData((t) => okResult(t, { attribution: [{ name: 'SDE', url: 'https://x.example/sde', license: 'MIT' }] }));
  const r = await rig({ data, rounds: [[toolCall('a', 'market_price'), end('tool_use')], answer('The price.')], viewOptions: { nav } });
  r.dom.doc.copyWorks = copyWorks;
  type(r.dom.root, 'What is the price?');
  one(r.dom.root, 'send').click();
  await until(() => !r.app.running, 'the end');
  return r;
}
const footHooks = (m: FakeNode): string[] => all(m, 'msg-copy').concat(all(m, 'msg-copy-steps')).map((b) => b.getAttribute('data-t')!);

test('copy with steps shows only with steps', async () => {
  const a = await withSteps();
  const asst = items(a.dom.root)[1];
  assert.deepEqual(footHooks(asst), ['msg-copy', 'msg-copy-steps']);
  assert.equal(txt(one(asst, 'msg-copy-steps')), 'Copy with steps');
  assert.equal(one(asst, 'msg-copy-steps').getAttribute('aria-label'), 'Copy answer with steps');
  const b = await answered();
  assert.deepEqual(footHooks(items(b.dom.root)[1]), ['msg-copy'], 'no steps: no second button');
});

test('copy with steps copies answerMarkdown', async () => {
  const r = await withSteps();
  one(r.dom.root, 'msg-copy-steps').click();
  assert.equal(r.dom.doc.copied.length, 1);
  const md = r.dom.doc.copied[0];
  assert.ok(md.startsWith('# What is the price?\n\n> What is the price?\n\nThe price.\n\n## Steps\n\n1. `market_price` · Done'), md);
  assert.ok(md.includes('   - Source: SDE (MIT) https://x.example/sde'));
  assert.ok(/\nExported from EVE-Cyno · https:\/\/eve-cyno\.dev · \d{4}-\d{2}-\d{2}\n/.test(md));
  assert.equal(one(r.dom.root, 'msg-copy-steps').getAttribute('data-state'), 'copied');
  assert.equal(one(r.dom.root, 'msg-copy').getAttribute('data-state'), null, 'Copy keeps its own state');
  assert.equal(txt(one(r.dom.root, 'live-status')), 'Copied');
  one(r.dom.root, 'msg-copy').click();
  assert.equal(r.dom.doc.copied[1], 'The price.', 'plain Copy is still the answer text');
});

test('no copy with steps on an error item', async () => {
  const r = await rig({ rounds: [[toolCall('a', 'market_price'), end('tool_use')], [text('half '), { type: 'error', code: 'provider_unreachable', message: 'The AI provider could not be reached.' }, end('error')]], data: new FakeData((t) => okResult(t, {})) });
  type(r.dom.root, 'q');
  one(r.dom.root, 'send').click();
  await until(() => !r.app.running, 'the end');
  const a = items(r.dom.root)[1];
  assert.equal(a.getAttribute('data-state'), 'error');
  assert.ok(!maybe(a, 'msg-copy-steps'));
});

test('export opens the strip and copies answers only', async () => {
  const r = await withSteps();
  const root = r.dom.root;
  assert.equal(maybe(root, 'export'), null);
  assert.equal(one(root, 'conv-export').getAttribute('aria-expanded'), 'false');
  assert.equal(txt(one(root, 'conv-export')), 'Export');
  one(root, 'conv-export').click();
  const strip = one(root, 'export');
  assert.equal(strip.getAttribute('role'), 'group');
  assert.equal(strip.getAttribute('aria-label'), 'Export conversation');
  assert.equal(one(root, 'conv-export').getAttribute('aria-expanded'), 'true');
  assert.equal(txt(strip.childNodes[0].childNodes[0]), 'Copy this conversation as Markdown');
  assert.equal(txt(one(root, 'export-answers')), 'Answers only');
  assert.equal(txt(one(root, 'export-steps')), 'Answers + steps');
  assert.equal(one(root, 'export-close').getAttribute('aria-label'), 'Close export');
  assert.equal(one(root, 'export-close').getAttribute('title'), 'Close');
  assert.equal(txt(one(root, 'export-note')), 'Steps list each data tool, its result state and its sources. No key, pilot or internal id is included.');
  one(root, 'export-answers').click();
  assert.equal(r.dom.doc.copied.length, 1);
  assert.ok(r.dom.doc.copied[0].startsWith('# What is the price?\n\n> What is the price?\n\nThe price.\n'));
  assert.ok(!r.dom.doc.copied[0].includes('## Steps'));
  assert.equal(one(root, 'export-answers').getAttribute('data-state'), 'copied');
  assert.equal(txt(one(root, 'export-answers')), 'Copied');
  assert.equal(txt(one(root, 'live-status')), 'Conversation copied');
  await until(() => one(root, 'export-answers').getAttribute('data-state') === null, 'the reset');
  assert.equal(txt(one(root, 'export-answers')), 'Answers only');
});

test('export copies with steps', async () => {
  const r = await withSteps();
  one(r.dom.root, 'conv-export').click();
  one(r.dom.root, 'export-steps').click();
  assert.ok(r.dom.doc.copied[0].includes('## Steps\n\n1. `market_price` · Done'));
  assert.equal(one(r.dom.root, 'export-steps').getAttribute('data-state'), 'copied');
  assert.equal(one(r.dom.root, 'export-answers').getAttribute('data-state'), null);
});

test('copied note shows the count, then the note', async () => {
  const r = await withSteps();
  const root = r.dom.root;
  one(root, 'conv-export').click();
  one(root, 'export-steps').click();
  assert.match(txt(one(root, 'export-note')), /^Copied 2 messages, \d(\.\d)? kB\.$/);
  await until(() => txt(one(root, 'export-note')).startsWith('Steps list'), 'the note is back');
});

test('copy failure keeps the text selected and says Press Ctrl+C', async () => {
  const nav = { clipboard: { writeText: () => Promise.reject(new Error('denied')) } };
  const r = await withSteps(nav, false);
  const root = r.dom.root;
  one(root, 'conv-export').click();
  one(root, 'export-steps').click();
  await until(() => one(root, 'export-steps').getAttribute('data-state') === 'failed', 'failed');
  assert.equal(txt(one(root, 'export-steps')), 'Press Ctrl+C');
  assert.equal(txt(one(root, 'live-status')), 'Copy failed. Press Ctrl+C.');
  const ta = hiddenTextareas(root);
  assert.equal(ta.length, 1, 'the hidden textarea stays');
  assert.equal(r.dom.doc.activeElement, ta[0]);
  assert.equal(r.dom.doc.selection, ta[0]);
  assert.ok(ta[0].value.includes('## Steps') && ta[0].value.includes('Exported from EVE-Cyno'), 'the full text is selected');
  assert.ok(txt(one(root, 'export-note')).startsWith('Steps list'), 'no copied note on a failure');
  await until(() => one(root, 'export-steps').getAttribute('data-state') === null, 'the reset');
  assert.equal(hiddenTextareas(root).length, 0);
});

test('export is off while an answer streams', async () => {
  const r = await rig({ rounds: [[text('part'), { type: 'usage', inputTokens: 1, outputTokens: 1 }]] });
  const root = r.dom.root;
  assert.equal(maybe(root, 'conv-export'), null, 'no item yet: no Export');
  type(root, 'q');
  one(root, 'send').click();
  await until(() => msgText(items(root)[1] ?? one(root, 'msgs')).includes('part'), 'first delta');
  assert.equal(one(root, 'conv-export').hasAttribute('disabled'), true);
  r.app.stop();
  assert.equal(one(root, 'conv-export').hasAttribute('disabled'), false);
});

test('an open strip closes on New', async () => {
  const r = await withSteps();
  const root = r.dom.root;
  one(root, 'conv-export').click();
  one(root, 'conv-new').click();
  assert.equal(maybe(root, 'export'), null);
  assert.equal(maybe(root, 'conv-export'), null);
});

async function withTwoConvs(nav?: { clipboard?: { writeText(t: string): Promise<void> } }, copyWorks = true) {
  const r = await rig({ rounds: [answer('a'), answer('b')], viewOptions: { nav } });
  r.dom.doc.copyWorks = copyWorks;
  const root = r.dom.root;
  type(root, 'one');
  one(root, 'send').click();
  await until(() => !r.app.running, 'one');
  one(root, 'conv-new').click();
  type(root, 'two');
  one(root, 'send').click();
  await until(() => !r.app.running, 'two');
  return r;
}

test('an open strip closes on a conversation switch', async () => {
  const r = await withTwoConvs(undefined, false);
  const root = r.dom.root;
  one(root, 'conv-export').click();
  one(root, 'export-answers').click();
  assert.equal(hiddenTextareas(root).length, 1, 'the failed copy leaves its textarea');
  all(root, 'conv-open')[1].click();
  await until(() => maybe(root, 'export') === null, 'the strip closes');
  assert.equal(one(root, 'conv-export').getAttribute('aria-expanded'), 'false');
  assert.equal(hiddenTextareas(root).length, 0);
});

test('an open strip closes when an answer starts', async () => {
  const r = await withTwoConvs();
  const root = r.dom.root;
  one(root, 'conv-export').click();
  assert.ok(maybe(root, 'export'));
  r.app.stop();
  type(root, 'three');
  one(root, 'send').click();
  assert.equal(maybe(root, 'export'), null);
  assert.equal(one(root, 'conv-export').getAttribute('aria-expanded'), 'false');
});

test('opening the strip focuses Answers only', async () => {
  const r = await withSteps();
  one(r.dom.root, 'conv-export').click();
  assert.equal(r.dom.doc.activeElement, one(r.dom.root, 'export-answers'));
});

test('a late clipboard answer does not land on a strip reopened in another conversation', async () => {
  let release: () => void = () => {};
  const nav = { clipboard: { writeText: () => new Promise<void>((res) => { release = res; }) } };
  const r = await withTwoConvs(nav, false);
  const root = r.dom.root;
  one(root, 'conv-export').click();
  one(root, 'export-answers').click();
  all(root, 'conv-open')[1].click();
  await until(() => maybe(root, 'export') === null, 'the strip closes');
  one(root, 'conv-export').click();
  release();
  await tick(5);
  assert.equal(one(root, 'export-answers').getAttribute('data-state'), null);
  assert.equal(txt(one(root, 'export-answers')), 'Answers only');
  assert.equal(hiddenTextareas(root).length, 0);
});

test('escape closes the strip and focuses Export; so does Close and the toggle', async () => {
  const r = await withSteps();
  const root = r.dom.root;
  one(root, 'conv-export').click();
  const e = one(root, 'export').fire('keydown', { key: 'Escape' });
  assert.equal(e.defaultPrevented, true);
  assert.equal(maybe(root, 'export'), null);
  assert.equal(one(root, 'conv-export').getAttribute('aria-expanded'), 'false');
  assert.equal(r.dom.doc.activeElement, one(root, 'conv-export'));
  one(root, 'conv-export').click();
  one(root, 'export-close').click();
  assert.equal(maybe(root, 'export'), null);
  assert.equal(r.dom.doc.activeElement, one(root, 'conv-export'));
  one(root, 'conv-export').click();
  one(root, 'conv-export').click();
  assert.equal(maybe(root, 'export'), null);
});

// ---- plugin API 1.26.0: Claude Code tool calls as steps (board board-claude-cli-steps-2026-11-14) --------------------------------------------------------
const CC_ROUND = [{ type: 'tool' as const, name: 'ship_attributes' }, { type: 'tool' as const, name: 'type_search' }, text('A Gila has a 125 m³ drone bay.'), text('\n\nSources: EVE SDE <https://developers.eveonline.com/>'), end('stop')];
test('C7: under Claude Code each tool event is a done step row (name, Done, no citation) above the answer; no "Used tool" text, no blank line before the first word', async () => {
  const r = await rig({ providers: [{ ...CLAUDE_CLI, isDefault: true }], rounds: [CC_ROUND] });
  const root = r.dom.root;
  type(root, 'How much drone bay does a Gila have?');
  one(root, 'send').click();
  await until(() => !r.app.running, 'the end');
  const asst = items(root)[1];
  assert.equal(asst.getAttribute('data-state'), 'done');
  const steps = all(asst, 'step');
  assert.deepEqual(steps.map((s) => txt(one(s, 'step-tool'))), ['ship_attributes', 'type_search']);
  assert.deepEqual(steps.map((s) => txt(one(s, 'step-status'))), ['Done', 'Done']);
  assert.deepEqual(steps.map((s) => s.getAttribute('data-state')), ['ok', 'ok']);
  assert.ok(steps.every((s) => classesOf(s).includes('ac-step') && classesOf(s).length === 1), 'the native step row, no new class');
  assert.deepEqual(classesOf(one(asst, 'steps')), ['ac-steps']);
  assert.equal(all(asst, 'cite').length, 0, 'no citation chips');
  assert.equal(all(asst, 'step-reason').length, 0);
  const kids = asst.childNodes.map((n) => (n as FakeNode).getAttribute?.('data-t') ?? '');
  assert.ok(kids.indexOf('steps') >= 0 && kids.indexOf('steps') < kids.indexOf('msg-text'), `steps above the text: ${kids.join()}`);
  const body = msgText(asst);
  assert.ok(body.startsWith('A Gila has'), JSON.stringify(body));
  assert.ok(body.includes('Sources: EVE SDE'), JSON.stringify(body));
  assert.ok(!elements(root).some((e) => txt(e).includes('Used tool')), 'no "Used tool" text anywhere');
});

test('C7: Copy with steps, the export and the saved history keep the Claude Code steps; a reopened conversation shows them', async () => {
  const history = new MemoryHistory();
  const r = await rig({ providers: [{ ...CLAUDE_CLI, isDefault: true }], rounds: [CC_ROUND], history });
  const root = r.dom.root;
  type(root, 'Gila bay?');
  one(root, 'send').click();
  await until(() => !r.app.running, 'the end');
  const asst = items(root)[1];
  assert.deepEqual(all(asst, 'msg-copy').concat(all(asst, 'msg-copy-steps')).map((b) => b.getAttribute('data-t')), ['msg-copy', 'msg-copy-steps']);
  one(asst, 'msg-copy-steps').click();
  const md = r.dom.doc.copied[0];
  assert.ok(md.includes('## Steps\n\n1. `ship_attributes` · Done\n2. `type_search` · Done\n'), md);
  assert.ok(!md.includes('Source:') && !md.includes('Used tool'), md);
  let saved: Conversation | null = null;
  for (let i = 0; i < 400 && (saved?.items[1]?.tools.length ?? 0) < 2; i++) { const m = await history.list(); saved = m.length > 0 ? await history.get(m[0].id) : null; await tick(1); }
  assert.deepEqual(saved?.items[1].tools, [{ tool: 'ship_attributes', ok: true, attribution: [] }, { tool: 'type_search', ok: true, attribution: [] }]);
  assert.ok(!JSON.stringify(saved?.messages).includes('ship_attributes'), 'the steps are not in the messages sent back to the model');
  const r2 = await rig({ providers: [{ ...CLAUDE_CLI, isDefault: true }], history });
  one(r2.dom.root, 'conv-open').click();
  await until(() => all(r2.dom.root, 'step').length > 0, 'the steps');
  assert.deepEqual(all(r2.dom.root, 'step-tool').map(txt), ['ship_attributes', 'type_search']);
  assert.deepEqual(all(r2.dom.root, 'step-status').map(txt), ['Done', 'Done']);
});

// Copy flips in place; an opened conversation draws without the entrance.
test('Copy: the Copy/Copied flip updates the buttons in place; the foot is not rebuilt (no replayed fade)', async () => {
  const r = await answered();
  const foot = one(r.dom.root, 'msg-copy').parentNode!;
  const btn = one(r.dom.root, 'msg-copy');
  btn.click();
  assert.equal(one(r.dom.root, 'msg-copy'), btn, 'the same button node');
  assert.equal(one(r.dom.root, 'msg-copy').parentNode, foot, 'the same foot node');
  assert.equal(btn.getAttribute('data-state'), 'copied');
  assert.equal(txt(btn), 'Copied');
  await until(() => btn.getAttribute('data-state') === null, 'the reset');
  assert.equal(one(r.dom.root, 'msg-copy'), btn);
  assert.equal(txt(btn), 'Copy');
});

test('an opened conversation draws its steps and foot without the entrance; a step that arrives live keeps it', async () => {
  const history = new MemoryHistory();
  const c: Conversation = {
    id: 'o', title: 'o', createdAt: 1, updatedAt: 1, provider: 'anthropic', model: 'sonnet', messages: [],
    items: [
      { role: 'user', text: 'q', tools: [], state: 'done', notices: [] },
      { role: 'assistant', text: 'a', state: 'done', notices: [], tools: [{ tool: 'market_price', ok: true, attribution: [] }, { tool: 'type_search', ok: true, attribution: [] }] },
    ],
  };
  await history.put(c);
  const r = await rig({ history, rounds: [[toolCall('n0', 'market_price'), end('tool_use')], answer('more')] as never });
  one(r.dom.root, 'conv-open').click();
  await until(() => all(r.dom.root, 'step').length === 2, 'the steps');
  for (const li of all(r.dom.root, 'step')) assert.equal(li.style.getPropertyValue('animation'), 'none', 'no entrance on the first draw');
  for (const k of one(r.dom.root, 'msg-copy').parentNode!.childNodes) assert.equal(k.style.getPropertyValue('animation'), 'none');
  type(r.dom.root, 'again');
  one(r.dom.root, 'send').click();
  await until(() => !r.app.running, 'the end');
  const live = all(r.dom.root, 'step').filter((li) => li.style.getPropertyValue('animation') === '');
  assert.ok(live.length >= 1, 'a live step plays its entrance');
});

// "quiet" (no entrance) belongs to the items an opened conversation loaded, not to every item that is not streaming at its first draw: an answer
// whose round ended before the view first drew it (a view that was not mounted yet) still plays its foot's entrance.
test('an answer that ended before its first draw keeps its entrance; only the items open() loaded draw quiet', async () => {
  const r = await rig({ view: false, rounds: [[text('done'), end('stop')]] as never });
  await r.app.send('q').done;
  const { mountChat } = await import('../src/pages/chatview.js');
  mountChat(r.dom.root as never, r.app, { doc: r.dom.doc as never, win: r.dom.win as never, copyMs: 20 });
  (r.app as unknown as { emit(): void }).emit();
  const foot = [...one(r.dom.root, 'msg-copy').parentNode!.childNodes];
  assert.ok(foot.length > 0);
  for (const k of foot) assert.notEqual(k.style.getPropertyValue('animation'), 'none', 'the entrance plays');
});
