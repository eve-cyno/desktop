// Node-only self-test of the chat hub (API 1.5.0): node dist/selftest-chat.js
// Every line here is synthetic: the channel names and the pilot are made up, no capture is read.
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ChatBatch } from '@eve-cyno/plugin-api';
import { BATCH_MS } from './gamelog';
import type { Timers } from './gamelog';
import { ChannelPicker, ChatHub, pickLine } from './chat';
import { HostUiServer } from './hostui/server';
import { PromptUi } from './hostui/prompt';
import { PromptQueue } from './prompts';
import type { PromptView, WindowId } from '../shared/hostui';
import { GrantStore, ScriptedPrompter, emptyGranted, ensureGrant, getChatChannels, revokeGrant, setChatChannels, watchChatChannels } from './grants';
import type { Granted } from './grants';
import { registerChatMethods } from './hostapi/chatmethods';
import { Dispatcher } from './hostapi/registry';
import type { CallCtx } from './hostapi/registry';
import type { ManifestV1 } from './manifest';
import { IMPLEMENTED, capabilities, namespacesFor } from './namespaces';
import { installNameGuard } from './nameguard';
import { selftest } from './selfcheck';

const nameLeaks = installNameGuard();
const suite = selftest('chat');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const j = (v: unknown) => JSON.stringify(v);

class ManualTimers implements Timers {
  t = 0;
  private q: { at: number; fn: () => void; h: number }[] = [];
  private n = 0;
  setTimeout(fn: () => void, ms: number): unknown { const h = ++this.n; this.q.push({ at: this.t + ms, fn, h }); return h; }
  clearTimeout(h: unknown): void { this.q = this.q.filter(x => x.h !== h); }
  now(): number { return this.t; }
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      const due = this.q.filter(x => x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      this.q = this.q.filter(x => x !== due);
      this.t = due.at;
      due.fn();
    }
    this.t = end;
  }
}

/** A cynod that records every `chat.stream` and can be told to fail or to be absent. */
class Fake {
  streams: string[][] = [];
  seen = ['Seen But Not Picked'];
  state: unknown = [];
  failWith: string | null = null;
  up = true;
  call = async <T>(method: string, params?: unknown): Promise<T> => {
    if (method === 'chat.channels') return this.seen as T;
    if (method === 'chat.state') return this.state as T;
    if (method !== 'chat.stream') throw new Error('unexpected ' + method);
    if (this.failWith) throw Object.assign(new Error('x'), { code: this.failWith });
    this.streams.push((params as { channels: string[] }).channels);
    return true as T;
  };
}

function rig(picks: Record<string, string[]> = {}) {
  const events = new EventEmitter(), fake = new Fake(), timers = new ManualTimers(), logged: string[] = [];
  const table = { ...picks };
  const hub = new ChatHub({ events, cynod: () => fake.up ? fake : undefined, picks: id => table[id] ?? [], timers, log: c => logged.push(c) });
  const line = (channel: string, text = 'G95F-H +3', at = 1000): void => { events.emit('chat.line', { channel, at, speaker: 'Test Pilot Alpha', text }); };
  return { events, fake, timers, logged, hub, table, line };
}

function page() {
  const got: { event: string; data: unknown }[] = [];
  return {
    got, emit: (event: string, data: unknown): void => { got.push({ event, data }); },
    batches: () => got.filter(x => x.event === 'chat.lines').map(x => x.data as ChatBatch),
    channels: () => got.filter(x => x.event === 'chat.lines').flatMap(x => (x.data as ChatBatch).lines.map(l => l.channel)),
  };
}
const yes = (): boolean => true;
const g = (over: Partial<Granted>): Granted => ({ ...emptyGranted(), ...over });
const mf = (id: string, provides = false): ManifestV1 => ({ id, name: id, contributes: provides ? { services: [{ id: 'x.y', version: '1.0.0' }] } : {} }) as unknown as ManifestV1;

async function main() {
  // CH-pick-line: what cynod sends is rebuilt field by field; anything else is no line
  {
    const good = { channel: 'A', at: 1000, speaker: 'Test Pilot Alpha', text: 'x' };
    const l = pickLine(good);
    check('CH-pick-line', j(l) === j(good) && l !== good);
    const bad = [null, 1, [], {}, { ...good, extra: 1 }, { ...good, at: -1 }, { ...good, at: 1.5 }, { ...good, channel: '' }, { ...good, speaker: '' }, { ...good, text: 7 },
      { ...good, channel: 'c'.repeat(201) }, { ...good, text: 'x'.repeat(2049) }];
    check('CH-pick-line-refuses', bad.every(b => pickLine(b) === null));
  }
  // CH-batches: a burst keeps the newest 500; never more than 4 batches per second
  {
    const t = rig({ a: ['A'] }), p = page();
    await t.hub.subscribe('a#main', 'a', p.emit, yes);
    for (let i = 0; i < 700; i++) t.line('A', `n${i}`);
    t.timers.advance(BATCH_MS);
    const [b] = p.batches();
    check('CH-batches', p.batches().length === 1 && b.lines.length === 500 && b.dropped === 200 && b.lines[0].text === 'n200' && b.lines[499].text === 'n699', j([p.batches().length, b?.dropped]));
    const q = rig({ a: ['A'] }), r = page();
    await q.hub.subscribe('a#main', 'a', r.emit, yes);
    for (let ms = 0; ms < 1000; ms += 50) { q.line('A'); q.timers.advance(50); }
    check('CH-batches-rate', r.batches().length <= 4 && r.batches().length >= 3, String(r.batches().length));
    check('CH-batches-empty-window', (q.timers.advance(BATCH_MS * 4), r.batches().length <= 5));
  }
  // CH-only-picks: a line of a channel the plugin did not pick never reaches it, while another plugin's picks hold the stream open
  {
    const t = rig({ a: ['A'], b: ['B'] }), pa = page(), pb = page();
    await t.hub.subscribe('a#main', 'a', pa.emit, yes);
    await t.hub.subscribe('b#main', 'b', pb.emit, yes);
    t.line('A'); t.line('B'); t.line('Not Picked');
    t.timers.advance(BATCH_MS);
    check('CH-only-picks', j(pa.channels()) === j(['A']) && j(pb.channels()) === j(['B']), j([pa.channels(), pb.channels()]));
  }
  // CH-picks-changed: the picks of this moment count, also for a line already waiting
  {
    const t = rig({ a: ['A', 'B'] }), p = page();
    await t.hub.subscribe('a#main', 'a', p.emit, yes);
    t.line('A'); t.line('B');
    t.table.a = ['B', 'C'];
    t.hub.picksChanged('a');
    await new Promise(r => setImmediate(r));
    t.line('C');
    t.timers.advance(BATCH_MS);
    check('CH-picks-changed-lines', j(p.channels()) === j(['B', 'C']), j(p.channels()));
    check('CH-picks-changed-event', j(p.got.find(x => x.event === 'chat.channelsChanged')?.data) === j(['B', 'C']));
    check('CH-picks-changed-union', j(t.fake.streams) === j([['A', 'B'], ['B', 'C']]), j(t.fake.streams));
  }
  // CH-picks-event-after-send: a page that asks for the state in answer to the event gets the new picks
  {
    const t = rig({ a: ['A'] });
    let streamsAtEvent = -1;
    const got: unknown[] = [];
    await t.hub.subscribe('a#main', 'a', (event, data) => { got.push(data); if (event === 'chat.channelsChanged') streamsAtEvent = t.fake.streams.length; }, yes);
    t.table.a = ['B'];
    t.hub.picksChanged('a');
    check('CH-picks-event-after-send-not-yet', streamsAtEvent === -1);
    await new Promise(r => setImmediate(r));
    check('CH-picks-event-after-send', streamsAtEvent === 2, String(streamsAtEvent));
  }
  // CH-union: the union of every subscribed plugin, re-sent on a restart, empty when nobody subscribes
  {
    const t = rig({ a: ['B', 'A'], b: ['B', 'C'], idle: ['Z'] }), pa = page(), pb = page();
    await t.hub.subscribe('a#main', 'a', pa.emit, yes);
    await t.hub.subscribe('b#main', 'b', pb.emit, yes);
    await t.hub.subscribe('b#overlay', 'b', pb.emit, yes);
    check('CH-union', j(t.fake.streams) === j([['A', 'B'], ['A', 'B', 'C']]), j(t.fake.streams));
    t.events.emit('cynod.started');
    await new Promise(r => setImmediate(r));
    check('CH-union-restart', j(t.fake.streams.at(-1)) === j(['A', 'B', 'C']) && t.fake.streams.length === 3, j(t.fake.streams));
    t.hub.forget('a');
    await new Promise(r => setImmediate(r));
    t.hub.forget('b');
    await new Promise(r => setImmediate(r));
    check('CH-union-empty', j(t.fake.streams.slice(-2)) === j([['B', 'C'], []]), j(t.fake.streams));
    t.events.emit('cynod.started');
    await new Promise(r => setImmediate(r));
    check('CH-union-restart-nobody', t.fake.streams.length === 5, j(t.fake.streams));
  }
  // CH-send-fails: the code is logged, no name is; the next change sends the whole union
  {
    const t = rig({ a: ['A'] }), p = page();
    t.fake.failWith = 'sidecar_down';
    await t.hub.subscribe('a#main', 'a', p.emit, yes);
    check('CH-send-fails-logged', j(t.logged) === j(['sidecar_down']), j(t.logged));
    t.fake.failWith = null;
    t.fake.up = false;
    t.hub.picksChanged('a');
    await new Promise(r => setImmediate(r));
    check('CH-send-absent-logged', t.logged.at(-1) === 'unavailable', j(t.logged));
    t.fake.up = true;
    t.events.emit('cynod.started');
    await new Promise(r => setImmediate(r));
    check('CH-send-retried', j(t.fake.streams) === j([['A']]), j(t.fake.streams));
  }
  // CH-state-retries: cynod stayed up and refused a send: the page's next question sends the union again
  {
    const t = rig({ a: ['A'] }), p = page();
    t.fake.failWith = 'sidecar_down';
    await t.hub.subscribe('a#main', 'a', p.emit, yes);
    t.fake.failWith = null;
    await t.hub.state('a');
    check('CH-state-retries', j(t.fake.streams) === j([['A']]), j(t.fake.streams));
    await t.hub.state('a');
    check('CH-state-sends-once', t.fake.streams.length === 1, j(t.fake.streams));
  }
  // CH-failclosed: `allowed` throwing, or anything but `true`, drops the batch; it is read at each flush
  {
    for (const [label, allowed] of [['throws', () => { throw new Error('x'); }], ['one', () => 1], ['text', () => 'true'], ['undefined', () => undefined], ['false', () => false]] as [string, () => boolean][]) {
      const t = rig({ a: ['A'] }), p = page();
      await t.hub.subscribe('a#main', 'a', p.emit, allowed);
      t.line('A');
      t.timers.advance(BATCH_MS);
      check(`CH-failclosed-${label}`, p.batches().length === 0);
    }
    const t = rig({ a: ['A'] }), p = page();
    let open = true;
    await t.hub.subscribe('a#main', 'a', p.emit, () => open);
    t.line('A');
    open = false;
    t.timers.advance(BATCH_MS);
    open = true;
    t.line('A');
    t.timers.advance(BATCH_MS);
    check('CH-failclosed-read-each-flush', p.batches().length === 1, String(p.batches().length));
    const s = new ChatHub({ events: new EventEmitter(), cynod: () => undefined, picks: () => { throw new Error('x'); }, timers: new ManualTimers() });
    await s.subscribe('a#main', 'a', p.emit, yes);
    check('CH-failclosed-picks-source', await s.state('a').then(v => j(v) === '[]'));
  }
  // CH-state: one entry per pick, nothing of another plugin's channels, a bad row does not count
  {
    const t = rig({ a: ['A', 'B', 'C'] });
    t.fake.state = [{ channel: 'A', following: true, lastLineAt: 5000 }, { channel: 'B', following: true, lastLineAt: null }, { channel: 'Other', following: true, lastLineAt: 1 }, { channel: 'C', following: 'yes' }, 7];
    check('CH-state', j(await t.hub.state('a')) === j([{ channel: 'A', following: true, lastLineAt: 5000 }, { channel: 'B', following: true, lastLineAt: null }, { channel: 'C', following: false, lastLineAt: null }]));
    check('CH-state-no-picks', j(await t.hub.state('nobody')) === '[]');
    t.fake.up = false;
    check('CH-state-absent', await t.hub.state('a').then(() => false, e => (e as { code?: string }).code === 'unavailable'));
  }
  // CH-holds, CH-forget-page, CH-revoke-ends
  {
    const t = rig({ a: ['A'] }), p = page(), o = page();
    check('CH-holds-none', !t.hub.holds('a'));
    await t.hub.subscribe('a#main', 'a', p.emit, yes);
    await t.hub.subscribe('a#overlay', 'a', o.emit, yes);
    check('CH-holds', t.hub.holds('a'));
    t.line('A');
    t.hub.forgetPage('a#main');
    t.timers.advance(BATCH_MS);
    check('CH-forget-page', p.batches().length === 0 && o.batches().length === 1 && t.hub.holds('a'));
    t.hub.forgetPage('a#main');
    t.line('A');
    t.hub.forget('a');
    t.timers.advance(BATCH_MS);
    check('CH-revoke-ends', o.batches().length === 1 && !t.hub.holds('a'));
    await new Promise(r => setImmediate(r));
    check('CH-revoke-empties-stream', j(t.fake.streams.at(-1)) === '[]', j(t.fake.streams));
    await t.hub.subscribe('a#main', 'a', p.emit, yes);
    await t.hub.subscribe('a#main', 'a', o.emit, yes);
    t.line('A');
    t.timers.advance(BATCH_MS);
    check('CH-resubscribe-replaces', p.batches().length === 0 && o.batches().length === 2);
    check('CH-page-key', (() => { try { void t.hub.subscribe('b#main', 'a', p.emit, yes); return false; } catch (e) { return (e as { code?: string }).code === 'bad_params'; } })());
  }
  // CH-builtin-exception: built-in gets chat with a way out, third-party only without one
  {
    const chat = g({ logs: ['chatlogs'] });
    const has = (over: Partial<Granted>, m: ManifestV1, builtIn: boolean): boolean => namespacesFor({ ...chat, ...over }, IMPLEMENTED, m, builtIn).includes('chat');
    const net = { network: ['https://data.example'] };
    const svc = { services: { 'evecyno.map': { range: '^1', provider: 'map' } } };
    const ai = { flags: { ...chat.flags, ai: true } };
    const acct = { flags: { ...chat.flags, account: true } };
    check('CH-builtin-exception-builtin', has(svc, mf('p'), true) && has({}, mf('p', true), true));
    check('CH-builtin-exception-way-out', !has(svc, mf('p'), false) && !has(net, mf('p'), false) && !has(ai, mf('p'), false) && !has(acct, mf('p'), false) && !has({}, mf('p', true), false));
    check('CH-builtin-exception-no-way-out', has({}, mf('p'), false));
    check('CH-needs-chatlogs', !namespacesFor(g({ logs: ['gamelogs'], characters: 'all' }), IMPLEMENTED, mf('p'), true).includes('chat') && !namespacesFor(emptyGranted(), IMPLEMENTED, mf('p'), true).includes('chat'));
    check('CH-capabilities', capabilities(chat, IMPLEMENTED, {}, mf('p')).features.chat === true && capabilities({ ...chat, ...net }, IMPLEMENTED, {}, mf('p')).features.chat === false);
  }
  // Through the dispatcher: the plugin's picks, never cynod's seen names; a plugin with a way out is answered like an unknown method
  {
    const t = rig({ a: ['A'], w: ['W'] });
    let builtIn = false;
    const d = new Dispatcher({ builtIn: () => builtIn });
    registerChatMethods(d, t.hub, id => t.table[id] ?? [], () => builtIn, new ChannelPicker({ credits: { has: () => false, consume: () => false }, ask: async () => ({ decision: 'deny' }), cynod: () => t.fake, picks: () => [], save: async () => undefined }));
    const p = page();
    const ctx = (id: string, granted: Granted): CallCtx => ({ manifest: mf(id), granted, cynod: t.fake, emit: p.emit });
    const free = ctx('a', g({ logs: ['chatlogs'] }));
    const out = ctx('w', g({ logs: ['chatlogs'], network: ['https://data.example'] }));
    check('CH-channels-picks', j((await d.dispatch(free, { id: 1, method: 'chat.channels' })).result) === j(['A']));
    check('CH-method-way-out-refused', (await d.dispatch(out, { id: 2, method: 'chat.subscribe' })).error?.code === 'not_permitted');
    check('CH-method-subscribes', (await d.dispatch(free, { id: 3, method: 'chat.subscribe' })).result === true && t.hub.holds('a'));
    t.line('A');
    t.timers.advance(BATCH_MS);
    check('CH-method-delivers', j(p.channels()) === j(['A']));
    builtIn = true;
    check('CH-method-builtin', (await d.dispatch(out, { id: 4, method: 'chat.subscribe' })).result === true);
    builtIn = false;
    t.line('W');
    t.timers.advance(BATCH_MS);
    check('CH-method-rule-reread', j(p.channels()) === j(['A']), j(p.channels()));
  }
  // A user's picks reach a page and cynod, and a revoke ends them, through the store's own change
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-'));
    const store = new GrantStore(path.join(dir, 'g.json'));
    store.load();
    const m = { id: 'acme.demo', name: 'Demo', version: '1.0.0', permissions: { logs: ['chatlogs'], storage: { quotaMB: 5 } }, contributes: {}, engines: { 'eve-cyno-api': '^1.0.0' }, main: 'index.html', activationEvents: ['onStartup'] } as unknown as ManifestV1;
    await ensureGrant(store, new ScriptedPrompter([{ decision: 'allow' }]), m, {});
    const events = new EventEmitter(), fake = new Fake(), timers = new ManualTimers(), p = page();
    const hub = new ChatHub({ events, cynod: () => fake, picks: id => getChatChannels(store, id), timers });
    watchChatChannels(store, id => hub.picksChanged(id));
    await hub.subscribe('acme.demo#main', 'acme.demo', p.emit, yes);
    await setChatChannels(store, 'acme.demo', ['Alpha Intel']);
    await new Promise(r => setImmediate(r));
    check('CH-set-picks', j(fake.streams.at(-1)) === j(['Alpha Intel']) && j(p.got.at(-1)?.data) === j(['Alpha Intel']), j(fake.streams));
    await revokeGrant(store, m, 'chatlogs');
    await new Promise(r => setImmediate(r));
    check('CH-revoke-picks', j(fake.streams.at(-1)) === '[]' && j(p.got.at(-1)?.data) === '[]', j(fake.streams));
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // The picker: a gesture of the main page, one at a time, and the plugin learns only the picks
  {
    let credits = 1;
    const creditsOf = { has: () => credits > 0, consume: () => credits > 0 && credits-- > 0 };
    const fake = new Fake();
    fake.seen = ['Seen Channel', '', 7 as unknown as string];
    let picks = ['Alpha Intel'];
    const saved: string[][] = [];
    let open: ((a: { decision: 'allow' | 'deny'; channels?: string[] }) => void) | undefined;
    const asked: { seen: string[]; picked: string[] }[] = [];
    const picker = new ChannelPicker({
      credits: creditsOf, cynod: () => fake, picks: () => picks,
      ask: (_id, seen, picked) => new Promise(r => { asked.push({ seen, picked }); open = r; }),
      save: async (_id, list) => { saved.push(list); picks = list; },
    });
    const d = new Dispatcher();
    const t = rig({ 'acme.demo': picks });
    registerChatMethods(d, t.hub, () => picks, () => false, picker);
    const ctx = (key?: string): CallCtx => ({ manifest: mf('acme.demo'), granted: g({ logs: ['chatlogs'] }), cynod: t.fake, emit: () => undefined, ...(key ? { page: { key } } : {}) });
    const call = (key?: string) => d.dispatch(ctx(key), { id: 1, method: 'chat.pickChannels' });
    credits = 0;
    check('CH-pick-no-gesture', j((await call()).error) === j({ code: 'not_permitted', message: 'no user gesture' }), j(await call()));
    credits = 1;
    check('CH-pick-overlay', (await call('o7')).error?.code === 'not_permitted' && credits === 1);
    const first = call();
    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));
    check('CH-pick-spends-credit', credits === 0 && picker.busy('acme.demo') && j(asked) === j([{ seen: ['Seen Channel'], picked: ['Alpha Intel'] }]), j(asked));
    credits = 1;
    check('CH-pick-second-rate-limited', (await call()).error?.code === 'rate_limited' && credits === 1);
    open?.({ decision: 'deny' });
    const cancelled = await first;
    check('CH-pick-cancel', j(cancelled.result) === j(['Alpha Intel']) && saved.length === 0 && !picker.busy('acme.demo'), j(cancelled));
    const second = call();
    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));
    open?.({ decision: 'allow', channels: ['Alpha Intel', 'Typed By Hand'] });
    const chosen = await second;
    check('CH-pick-typed-name-kept', j(chosen.result) === j(['Alpha Intel', 'Typed By Hand']) && j(saved) === j([['Alpha Intel', 'Typed By Hand']]), j(chosen));
    check('CH-pick-seen-stays-host', !j(chosen).includes('Seen Channel'));
    credits = 1;
    const refused = new ChannelPicker({ credits: creditsOf, cynod: () => undefined, picks: () => [], ask: async () => { throw Object.assign(new Error('x'), { code: 'unavailable' }); }, save: async () => undefined });
    check('CH-pick-gone', await refused.pick('a', 'main').then(() => false, e => (e as { code?: string }).code === 'unavailable') && !refused.busy('a'));
  }
  // The answer of the picker on screen: a pop-out of the plugin takes it like a runtime request, the bound is the host's
  {
    let invoke!: (e: unknown, m: unknown, p: unknown) => Promise<{ ok: boolean; error?: { code: string } }>;
    const server = new HostUiServer({ handle: (_c, fn) => { invoke = fn as typeof invoke; } });
    server.attach({ id: 1, send: () => undefined } as never, 'main' as WindowId);
    server.attach({ id: 2, send: () => undefined } as never, 'popout:acme.demo' as WindowId);
    const from = (id: number) => ({ sender: { id }, senderFrame: { url: 'eve-host://app/index.html', parent: null } });
    const q = new PromptQueue<PromptView>();
    const requests: string[] = [];
    const ui = new PromptUi({
      server, queue: q, windows: () => ['main', 'popout:acme.demo'], isFocused: () => true, flash: () => undefined, unflash: () => undefined, minimized: () => false, mainPlugin: () => null,
      bounds: () => undefined, pinned: () => false, setRequest: (w, t) => { if (t !== undefined) requests.push(`${w}:${t}`); }, hideView: () => undefined, unhideView: () => undefined,
      overlays: { hideAll: () => undefined, restoreAll: () => undefined }, characters: () => ({ groups: [], locked: false }), known: () => true,
      size: () => ({ width: 640, height: 480 }), // a pop-out large enough for the picker (a smaller one draws the notice, selftest-prompts PN-channels-notice)
    });
    ui.refresh();
    const view = (id: string, kind: PromptView['kind']): PromptView => ({ id, pluginId: 'acme.demo', name: 'Demo', version: '1', colorClass: 'c-fit', kind, lines: [], unchanged: [], charactersAsked: false });
    let got: unknown;
    void q.enqueue('acme.demo', { ...view('p1', 'channels'), channels: { seen: [], picked: [] } }, 'p1').then(a => { got = a; });
    check('CH-picker-in-popout', j(requests) === j(['popout:acme.demo:Chat channels · Demo']), j(requests));
    const answer = (channels: unknown, win = 2) => invoke(from(win), 'prompt.answer', { id: 'p1', decision: 'allow', channels });
    const many = Array.from({ length: 33 }, (_, i) => `Channel ${i}`);
    check('CH-answer-33', (await answer(many)).error?.code === 'bad_params' && q.current()?.id === 'p1');
    check('CH-answer-bad-list', (await answer(['A', 'A'])).error?.code === 'bad_params' && (await answer([''])).error?.code === 'bad_params' && (await answer('A')).error?.code === 'bad_params');
    check('CH-answer-other-window', (await answer(['A'], 1)).error?.code === 'not_permitted');
    check('CH-answer-kept', (await answer(['A'])).ok === true && j(got) === j({ decision: 'allow', channels: ['A'] }), j(got));
    void q.enqueue('acme.demo', view('p2', 'install'), 'p2').catch(() => undefined);
    check('CH-answer-only-picker', (await invoke(from(1), 'prompt.answer', { id: 'p2', decision: 'allow', channels: ['A'] })).error?.code === 'bad_params');
    q.cancel('acme.demo');
  }
  check('NO-NAMES-IN-OUTPUT', nameLeaks().length === 0, nameLeaks().join(' | '));
  suite.end();
  if (process.exitCode) process.exit();
}

void main();
