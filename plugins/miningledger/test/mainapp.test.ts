// main.ts start() against a fake eveCyno, a fake clock and a minimal text renderer (no DOM, no host, no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, type UiState } from '../src/main.js';
import type { ViewModel } from '../src/summary.js';
import { okResult } from './fixtures-prices.js';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const flush = async (): Promise<void> => { for (let i = 0; i < 4; i++) await new Promise<void>((r) => setImmediate(r)); };
const VELD = 1230, SCOR = 1228, TRIT = 34, PYE = 35;
const VELD_C = 62516, SCOR_C = 62520; // the compressed forms are asked for too (priced in place of the ore)
const T0 = 1_761_900_000_000;

interface RigOpts {
  gamelog?: false;
  storage?: Record<string, unknown>;
  characters?: Any[];
  vault?: Array<{ id: number; name: string }>;
  dataapi?: false;
  saveText?: (p: Any) => Promise<boolean>;
  subscribeFails?: boolean;
}

function rig(o: RigOpts = {}) {
  const store = new Map<string, unknown>(Object.entries(o.storage ?? {}).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  let handler: ((b: Any) => void) | null = null;
  const subscribed: Any[] = [];
  const calls: Array<{ tool: string; arguments: Any }> = [];
  const saved: Any[] = [];
  const themeHandlers: Array<(t: Any) => void> = [];
  const api: Any = {
    storage: {
      get: async ({ key }: Any) => (store.has(key) ? JSON.parse(JSON.stringify(store.get(key))) : null),
      set: async ({ key, value }: Any) => { store.set(key, JSON.parse(JSON.stringify(value))); return true; },
      delete: async ({ key }: Any) => store.delete(key),
      keys: async () => [...store.keys()],
    },
    characters: { list: async () => o.vault ?? [], groups: async () => [] },
    files: { saveText: async (p: Any) => { saved.push(p); return o.saveText ? o.saveText(p) : true; }, openText: async () => null },
    theme: {
      get: async () => ({
        id: 'cyno', name: 'Cyno', scheme: 'dark', density: 'normal', radius: 6,
        colors: { window: '#000001', background: '#000002', surface: '#000003', raised: '#000004', line: '#000005', text: '#000006', textMuted: '#000007', textDim: '#000008', ok: '#000009', warn: '#00000a', bad: '#00000b', own: '#00000c' },
        fonts: { display: 'D', body: 'B', mono: 'M' },
      }),
      onChanged: (h: Any) => { themeHandlers.push(h); },
    },
  };
  if (o.gamelog !== false) {
    api.gamelog = {
      subscribe: async (p: Any) => { subscribed.push(p); if (o.subscribeFails) throw new Error('not_permitted'); return { families: p.families }; },
      characters: async () => o.characters ?? [],
      onEvents: (h: Any) => { handler = h; },
    };
  }
  if (o.dataapi !== false) {
    api.dataapi = {
      call: async (p: Any) => {
        calls.push({ tool: p.tool, arguments: p.arguments });
        if (p.tool === 'get_average_prices') {
          return okResult(p.tool, { as_of: '2026-10-31', prices: (p.arguments.type_ids as number[]).map((id) => ({ type_id: id, average_isk: 10 })), unresolved: [] });
        }
        return okResult(p.tool, { type_id: p.arguments.type_id, best_sell_isk: 12 });
      },
      tools: async () => [], status: async () => ({ keyed: true }),
    };
  }
  let now = T0 + 3_600_000;
  const timers: Array<() => void> = [];
  let clears = 0;
  const clock = { now: () => now, setInterval: (fn: () => void) => { timers.push(fn); return timers.length; }, clearInterval: () => { timers.length = 0; clears++; } };
  const root: Any = {
    textContent: '', children: [], style: { props: {} as Record<string, string>, setProperty(k: string, v: string) { this.props[k] = v; } },
    append() { throw new Error('element created'); }, appendChild() { throw new Error('element created'); }, replaceChildren() { throw new Error('element created'); },
  };
  const renders: Array<{ vm: ViewModel; ui: UiState }> = [];
  const render = (vm: ViewModel, ui: UiState): void => {
    renders.push({ vm, ui });
    const lines = [`state:${ui.state}`, ...ui.notes];
    if (ui.state === 'revoked') lines.push('Game events are not granted to this plugin.');
    if (ui.state === 'language') lines.push('Game logs are in a language the ledger cannot read yet.');
    for (const c of vm.chars) lines.push(`${c.label}: ${c.units} units`);
    root.textContent = lines.join('\n');
  };
  const emit = (b: Any): void => { assert.ok(handler, 'onEvents handler set'); handler!({ dropped: 0, ...b }); };
  const ev = (key: string, t: number, ore: string, amount: number, extra: Any = {}): Any => ({ key, t, rx: t, kind: 'MiningYield', ore, amount, ...extra });
  return {
    clears: () => clears, api, root, clock, render, renders, emit, ev, store, subscribed, calls, saved, themeHandlers, timers,
    tick: (ms = 1000): void => { now += ms; for (const f of [...timers]) f(); },
    setNow: (n: number): void => { now = n; },
    run: () => start(api, root, clock, { render }),
    last: () => renders[renders.length - 1]!,
    marketIds: () => calls.filter((c) => c.tool === 'get_market_price').map((c) => c.arguments.type_id as number),
    avgCalls: () => calls.filter((c) => c.tool === 'get_average_prices').map((c) => [...(c.arguments.type_ids as number[])].sort((a, b) => a - b)),
  };
}

test('subscribe gets families mining and replay session', async () => {
  const r = rig();
  await r.run();
  assert.deepEqual(r.subscribed, [{ families: ['mining'], replay: 'session' }]);
});

test('replay batches then replayEnd: rebuilding, then live; prices only after replayEnd, once, with the replayed ore ids', async () => {
  const r = rig();
  await r.run();
  await flush();
  assert.equal(r.last().ui.state, 'rebuilding');
  r.emit({ events: [r.ev('a', T0, 'Veldspar', 100, { replay: true })] });
  r.emit({ events: [r.ev('a', T0 + 1000, 'Scordite', 50, { replay: true }), r.ev('a', T0 + 2000, 'Veldspar', 10, { replay: true })] });
  await flush();
  assert.equal(r.last().ui.state, 'rebuilding');
  assert.deepEqual(r.avgCalls(), []);
  r.emit({ events: [], replayEnd: true });
  await flush();
  assert.equal(r.last().ui.state, 'live');
  assert.deepEqual(r.avgCalls(), [[TRIT, PYE, SCOR, VELD, VELD_C, SCOR_C]]);
  assert.equal(r.last().vm.totals.units, 160);
  // the same ores again later: no further request
  r.emit({ events: [r.ev('a', T0 + 3000, 'Veldspar', 5)] });
  await flush();
  assert.deepEqual(r.avgCalls(), [[TRIT, PYE, SCOR, VELD, VELD_C, SCOR_C]]);
});

test('a live start (replayEnd with no events) requests at the first yield; a later new ore requests only its id', async () => {
  const r = rig();
  await r.run();
  r.emit({ events: [], replayEnd: true });
  await flush();
  assert.deepEqual(r.avgCalls(), []);
  r.emit({ events: [r.ev('a', T0, 'Veldspar', 100)] });
  await flush();
  assert.deepEqual(r.avgCalls(), [[TRIT, VELD, VELD_C]]);
  r.emit({ events: [r.ev('a', T0 + 1000, 'Scordite', 100)] });
  await flush();
  assert.deepEqual(r.avgCalls(), [[TRIT, VELD, VELD_C], [PYE, SCOR, SCOR_C]]);
});

test('a hung price call never blocks events or rendering', async () => {
  const r = rig();
  r.api.dataapi.call = () => new Promise(() => undefined);
  await r.run();
  r.emit({ events: [], replayEnd: true });
  r.emit({ events: [r.ev('a', T0, 'Veldspar', 100)] });
  await flush();
  assert.equal(r.last().vm.totals.units, 100);
});

test('unknown ore and junk events are counted or ignored without throwing or pricing', async () => {
  const r = rig();
  await r.run();
  r.emit({ events: [], replayEnd: true });
  r.emit({ events: [
    r.ev('a', T0, 'Mystery Rock', 7), { kind: 'MiningYield', t: T0, ore: 'Veldspar', amount: 5 }, null, 5, 'x',
    { key: 'a', kind: 'DamageIn', t: T0, amount: 9 }, { key: 'a', kind: 'MiningYield', t: 'x', ore: 'Veldspar', amount: 3 },
    // API 1.35.0: an in-space compress turns mined ore into compressed units; it mines nothing, so the ledger drops it.
    { key: 'a', kind: 'MiningCompress', t: T0 + 1000, ore: 'Veldspar', amount: 120 },
  ] });
  await flush();
  assert.equal(r.last().vm.totals.units, 7);
  assert.deepEqual(r.avgCalls(), []);
});

test('a vault characterId resolves to the characters.list() name and shows in the root text', async () => {
  const r = rig({ vault: [{ id: 42, name: 'Rock Breaker' }] });
  await r.run();
  r.emit({ events: [], replayEnd: true });
  r.emit({ events: [r.ev('a', T0, 'Veldspar', 100, { characterId: 42 })] });
  await flush();
  assert.match(r.root.textContent, /Rock Breaker: 100 units/);
});

test('a characterId not in the vault list at start reloads the list once', async () => {
  const r = rig();
  await r.run();
  r.emit({ events: [], replayEnd: true });
  r.emit({ events: [r.ev('a', T0, 'Veldspar', 100, { characterId: 7 })] });
  await flush();
  assert.match(r.root.textContent, /Client 1: 100 units/);
  r.api.characters.list = async () => [{ id: 8, name: 'Late Name' }];
  r.emit({ events: [r.ev('a', T0 + 1000, 'Veldspar', 1, { characterId: 8 })] });
  await flush();
  assert.match(r.root.textContent, /Late Name: 101 units/);
});

test('an unnamed key shows Client 1; nameIt stores the name and shows it', async () => {
  const r = rig();
  await r.run();
  r.emit({ events: [], replayEnd: true });
  r.emit({ events: [r.ev('k1', T0, 'Veldspar', 100)] });
  await flush();
  assert.match(r.root.textContent, /Client 1: 100 units/);
  await r.last().ui.actions.nameIt('k1', 'Alt Miner');
  assert.deepEqual(r.store.get('names'), { k1: 'Alt Miner' });
  assert.match(r.root.textContent, /Alt Miner: 100 units/);
});

test('stored names are used at start', async () => {
  const r = rig({ storage: { names: { k1: 'Stored' } } });
  await r.run();
  r.emit({ events: [], replayEnd: true });
  r.emit({ events: [r.ev('k1', T0, 'Veldspar', 100)] });
  await flush();
  assert.match(r.root.textContent, /Stored: 100 units/);
});

test('newSession stores baselineT and clears totals; a restart ignores older replay events', async () => {
  const r = rig();
  await r.run();
  r.emit({ events: [r.ev('a', T0, 'Veldspar', 100, { replay: true }), r.ev('a', T0 + 5000, 'Veldspar', 100, { replay: true })], replayEnd: true });
  await flush();
  assert.equal(r.last().vm.totals.units, 200);
  await r.last().ui.actions.newSession();
  assert.equal(r.store.get('baselineT'), T0 + 5000 + 1);
  assert.equal(r.last().vm.totals.units, 0);
  r.emit({ events: [r.ev('a', T0 + 9000, 'Veldspar', 30)] });
  await flush();
  assert.equal(r.last().vm.totals.units, 30);

  const r2 = rig({ storage: { baselineT: r.store.get('baselineT') } });
  await r2.run();
  r2.emit({ events: [r2.ev('a', T0, 'Veldspar', 100, { replay: true }), r2.ev('a', T0 + 5000, 'Veldspar', 100, { replay: true }), r2.ev('a', T0 + 9000, 'Veldspar', 30, { replay: true })], replayEnd: true });
  await flush();
  assert.equal(r2.last().vm.totals.units, 30);
});

test('newSession with no events seen changes nothing', async () => {
  const r = rig();
  await r.run();
  await r.last().ui.actions.newSession();
  assert.equal(r.store.has('baselineT'), false);
});

test('export calls saveText once with the csv name and extensions, from the action', async () => {
  const r = rig();
  await r.run();
  r.emit({ events: [], replayEnd: true });
  r.emit({ events: [r.ev('a', T0, 'Veldspar', 100)] });
  await flush();
  assert.equal(r.saved.length, 0);
  const done = r.last().ui.actions.exportCsv();
  assert.equal(r.saved.length, 1, 'saveText is called synchronously in the click handler');
  await done;
  assert.match(r.saved[0].suggestedName, /^mining-ledger-\d{4}-\d{2}-\d{2}\.csv$/);
  assert.deepEqual(r.saved[0].extensions, ['csv']);
  assert.ok(r.saved[0].text.startsWith('session_start,character,ore,'));
  assert.match(r.saved[0].text, /Veldspar,100,/);
});

test('export survives a rejecting saveText and an absent files namespace', async () => {
  const r = rig({ saveText: async () => { throw new Error('too_large'); } });
  await r.run();
  await r.last().ui.actions.exportCsv();
  const r2 = rig();
  delete r2.api.files;
  await r2.run();
  await r2.last().ui.actions.exportCsv();
});

test('gamelog absent renders the revoked state and does not throw', async () => {
  const r = rig({ gamelog: false });
  const h = await r.run();
  assert.equal(r.last().ui.state, 'revoked');
  assert.match(r.root.textContent, /not granted/);
  h.stop();
});

test('a subscribe that rejects shows the revoked state', async () => {
  const r = rig({ subscribeFails: true });
  await r.run();
  assert.equal(r.last().ui.state, 'revoked');
});

test('dropped events outside replay show the may-be-low note; dropped during replay does not', async () => {
  const r = rig();
  await r.run();
  r.emit({ events: [r.ev('a', T0, 'Veldspar', 1, { replay: true })], dropped: 5 });
  await flush();
  assert.ok(!/may be low/.test(r.root.textContent));
  r.emit({ events: [], replayEnd: true });
  r.emit({ events: [r.ev('a', T0 + 1000, 'Veldspar', 1)], dropped: 3 });
  await flush();
  assert.match(r.root.textContent, /may be low/);
});

test('characters() with parsedShare 0 and 50 event lines shows the language state; a healthy list does not', async () => {
  const r = rig({ characters: [{ key: 'a', lastLineAt: T0, parsedShare: 0, eventLines: 50 }] });
  await r.run();
  r.emit({ events: [], replayEnd: true });
  await flush();
  assert.equal(r.last().ui.state, 'language');
  assert.match(r.root.textContent, /language the ledger cannot read yet/);
  const ok = rig({ characters: [{ key: 'a', lastLineAt: T0, parsedShare: 0.1, eventLines: 10 }, { key: 'b', lastLineAt: T0, parsedShare: 1, eventLines: 100 }] });
  await ok.run();
  ok.emit({ events: [], replayEnd: true });
  await flush();
  assert.equal(ok.last().ui.state, 'waiting');
});

test('a character name with markup is text only: no element is created from it', async () => {
  const r = rig({ vault: [{ id: 1, name: '<img src=x onerror=alert(1)>' }], storage: { names: { k2: '<b>bold</b>' } } });
  await r.run();
  r.emit({ events: [], replayEnd: true });
  r.emit({ events: [r.ev('a', T0, 'Veldspar', 1, { characterId: 1 }), r.ev('k2', T0, '<script>x</script>', 1)] });
  await flush();
  assert.match(r.root.textContent, /<img src=x onerror=alert\(1\)>/);
  assert.equal(r.root.children.length, 0); // append/appendChild would have thrown
});

test('basis loads from storage; setBasis stores it and re-renders', async () => {
  const r = rig({ storage: { basis: 'jita' } });
  await r.run();
  assert.equal(r.last().ui.basis, 'jita');
  await r.last().ui.actions.setBasis('average');
  assert.equal(r.store.get('basis'), 'average');
  assert.equal(r.last().ui.basis, 'average');
  assert.equal(r.last().vm.basis, 'average');
  await r.last().ui.actions.setBasis('bogus' as Any);
  assert.equal(r.last().ui.basis, 'average');
});

test('refreshPrices calls the average tool again for the ores seen', async () => {
  const r = rig();
  await r.run();
  r.emit({ events: [], replayEnd: true });
  r.emit({ events: [r.ev('a', T0, 'Veldspar', 1)] });
  await flush();
  r.last().ui.actions.refreshPrices();
  await flush();
  assert.deepEqual(r.avgCalls(), [[TRIT, VELD, VELD_C], [TRIT, VELD, VELD_C]]);
});

test('the interval re-renders each second; stop ends it', async () => {
  const r = rig();
  const h = await r.run();
  r.emit({ events: [], replayEnd: true });
  await flush();
  const n = r.renders.length;
  r.tick();
  r.tick();
  assert.equal(r.renders.length, n + 2);
  h.stop();
  r.tick();
  assert.equal(r.renders.length, n + 2);
});

test('toggleRow flips the expanded set and re-renders', async () => {
  const r = rig();
  await r.run();
  r.last().ui.actions.toggleRow('a');
  assert.ok(r.last().ui.expanded.has('a'));
  r.last().ui.actions.toggleRow('a');
  assert.ok(!r.last().ui.expanded.has('a'));
});

test('theme variables are applied from theme.get and theme.onChanged', async () => {
  const r = rig();
  await r.run();
  await flush();
  assert.equal(r.root.style.props['--ml-bg'], '#000002');
  assert.equal(r.root.style.props['--ml-font-body'], 'B');
  r.themeHandlers[0]!({ ...(await r.api.theme.get()), colors: { ...(await r.api.theme.get()).colors, background: '#123456' } });
  assert.equal(r.root.style.props['--ml-bg'], '#123456');
});

test('no dataapi: events still count, no price call, no throw', async () => {
  const r = rig({ dataapi: false });
  await r.run();
  r.emit({ events: [], replayEnd: true });
  r.emit({ events: [r.ev('a', T0, 'Veldspar', 100)] });
  await flush();
  assert.equal(r.last().vm.totals.units, 100);
  assert.equal(r.last().vm.totals.isk, null);
  assert.equal(r.last().vm.priceStatus, 'unavailable', 'M2: no network grant is its own state, not "loading" for ever');
  assert.equal(r.last().vm.priceLabel, null);
});

test('no host: an empty api renders the revoked message and does not throw', async () => {
  const r = rig();
  await start({} as Any, r.root, r.clock, { render: r.render });
  assert.equal(r.last().ui.state, 'revoked');
});

test('after stop() nothing runs: no render, no host call, no theme write, no events; stop is idempotent', async () => {
  const r = rig({ characters: [{ key: 'a', lastLineAt: T0, parsedShare: 1, eventLines: 1 }] });
  const h = await r.run();
  r.emit({ events: [], replayEnd: true });
  await flush();
  const timer = r.timers[0]!; // a tick callback the host timer could still fire
  let charCalls = 0;
  r.api.gamelog.characters = async () => { charCalls++; return []; };
  const renders = r.renders.length, calls = r.calls.length;
  h.stop();
  h.stop();
  assert.equal(r.clears(), 1);
  for (let i = 0; i < 40; i++) { r.tick(); timer(); }
  r.emit({ events: [r.ev('a', T0, 'Veldspar', 100)] });
  r.themeHandlers[0]!({ ...(await r.api.theme.get()), colors: { ...(await r.api.theme.get()).colors, background: '#abcdef' } });
  await flush();
  assert.equal(r.renders.length, renders);
  assert.equal(r.calls.length, calls);
  assert.equal(charCalls, 0);
  assert.notEqual(r.root.style.props['--ml-bg'], '#abcdef');
});

test('a theme with a bad radius never writes undefinedpx or NaNpx', async () => {
  const r = rig();
  await r.run();
  await flush();
  const t = await r.api.theme.get();
  for (const radius of [undefined, NaN, Infinity, '6']) r.themeHandlers[0]!({ ...t, radius });
  assert.equal(r.root.style.props['--ml-radius'], '6px');
  assert.ok((Object.values(r.root.style.props) as string[]).every((v) => !/undefined|NaN/.test(v)));
});

test('no replayEnd: after 20 s without a replay batch the UI leaves rebuilding and requests prices; a later replayEnd is harmless', async () => {
  const r = rig();
  await r.run();
  r.emit({ events: [r.ev('a', T0, 'Veldspar', 100, { replay: true })] });
  await flush();
  r.tick(19_000);
  assert.equal(r.last().ui.state, 'rebuilding');
  assert.deepEqual(r.avgCalls(), []);
  r.emit({ events: [r.ev('a', T0 + 1000, 'Scordite', 5, { replay: true })] }); // activity restarts the wait
  r.tick(19_000);
  assert.equal(r.last().ui.state, 'rebuilding');
  r.tick(2_000);
  await flush();
  assert.equal(r.last().ui.state, 'live');
  assert.deepEqual(r.avgCalls(), [[TRIT, PYE, SCOR, VELD, VELD_C, SCOR_C]]);
  r.emit({ events: [], replayEnd: true });
  await flush();
  assert.equal(r.last().ui.state, 'live');
  assert.deepEqual(r.avgCalls(), [[TRIT, PYE, SCOR, VELD, VELD_C, SCOR_C]]);
});

test('an empty replay (replayEnd, no events) goes live at once', async () => {
  const r = rig();
  await r.run();
  r.emit({ events: [], replayEnd: true });
  assert.equal(r.last().ui.state, 'waiting');
});

test('a failed vault lookup retries once more after 60 s, never in a loop', async () => {
  const r = rig();
  let lists = 0;
  r.api.characters.list = async () => { lists++; return []; };
  await r.run();
  await flush();
  assert.equal(lists, 1);
  const send = async (dt: number): Promise<void> => { r.tick(dt); r.emit({ events: [r.ev('a', T0, 'Veldspar', 1, { characterId: 9 })], replayEnd: true }); await flush(); };
  await send(1000); // first try of id 9
  assert.equal(lists, 2);
  await send(1000); // within 60 s: no retry
  assert.equal(lists, 2);
  await send(61_000); // the one retry
  assert.equal(lists, 3);
  await send(61_000);
  await send(61_000);
  assert.equal(lists, 3);
});

test('exportCsv ignores a second click while the save dialog is pending', async () => {
  let release!: () => void;
  const r = rig({ saveText: () => new Promise<boolean>((res) => { release = () => res(true); }) });
  await r.run();
  r.emit({ events: [r.ev('a', T0, 'Veldspar', 1)], replayEnd: true });
  const a = r.last().ui.actions.exportCsv();
  const b = r.last().ui.actions.exportCsv();
  assert.equal(r.saved.length, 1);
  release();
  await a; await b;
  const c = r.last().ui.actions.exportCsv();
  assert.equal(r.saved.length, 2);
  release();
  await c;
});

test('the mining word follows the log clock: a PC clock far ahead of the log does not turn a live miner idle', async () => {
  const r = rig();
  await r.run();
  r.emit({ events: [], replayEnd: true });
  await flush();
  r.setNow(T0 + 330_000); // the PC clock reads 230 s past the log time of the yield, which arrived just now
  r.emit({ events: [r.ev('a', T0 + 100_000, 'Veldspar', 100, { rx: T0 + 330_000 })] });
  await flush();
  r.tick(0);
  assert.equal(r.last().vm.chars[0]!.state, 'mining');
});

test('one Veldspar yield asks the average book for the ore and its mineral in one call; the market follows compressed ore first', async () => {
  const r = rig();
  await r.run();
  r.emit({ events: [], replayEnd: true });
  r.emit({ events: [r.ev('a', T0, 'Veldspar', 1000)] });
  await flush();
  assert.deepEqual(r.avgCalls(), [[TRIT, VELD, VELD_C]]);
  assert.deepEqual(r.marketIds().slice(0, 2), [VELD_C, TRIT]);
});

test('gas has no minerals: a usable compressed sell skips the raw gas call, nothing throws', async () => {
  const r = rig();
  await r.run();
  r.emit({ events: [], replayEnd: true });
  r.emit({ events: [r.ev('a', T0, 'Fullerite-C50', 100)] });
  await flush();
  assert.deepEqual(r.marketIds(), [62399]); // compressed first; the raw 30370 call is skipped
  assert.equal(r.renders.some((x) => x.ui.state === 'live'), true);
});

test('refreshPrices sends the ore ids and the material ids', async () => {
  const r = rig();
  await r.run();
  r.emit({ events: [], replayEnd: true });
  r.emit({ events: [r.ev('a', T0, 'Veldspar', 1)] });
  await flush();
  r.last().ui.actions.refreshPrices();
  await flush();
  assert.deepEqual(r.avgCalls(), [[TRIT, VELD, VELD_C], [TRIT, VELD, VELD_C]]);
});

test('a later new ore requests only its own id and the materials not yet requested', async () => {
  const r = rig();
  await r.run();
  r.emit({ events: [], replayEnd: true });
  r.emit({ events: [r.ev('a', T0, 'Veldspar', 100)] });
  await flush();
  r.emit({ events: [r.ev('a', T0 + 1000, 'Scordite', 100)] });
  await flush();
  assert.deepEqual(r.avgCalls(), [[TRIT, VELD, VELD_C], [PYE, SCOR, SCOR_C]]);
});

test('a Veldspar yield reaches the view model with its reprocessed value, the minerals and the compare marker (average 10 for ore and Tritanium)', async () => {
  const r = rig();
  await r.run();
  r.emit({ events: [], replayEnd: true });
  r.emit({ events: [r.ev('a', T0, 'Veldspar', 1050)] });
  await flush();
  const o = r.last().vm.chars[0]!.ores[0]!;
  // 10 portions of 100: 3625 Tritanium at 10 plus 50 ore at 10; raw is 1050 at 10.
  assert.equal(o.repro.isk, 3625 * 10 + 50 * 10);
  assert.equal(o.repro.remainderUnits, 50);
  assert.deepEqual(o.repro.minerals, [{ id: TRIT, name: 'Tritanium', qty: 3625 }]);
  assert.equal(o.repro.more, 'repro');
  assert.equal(r.last().vm.totals.repro.more, 'repro');
  assert.equal(r.last().vm.unpricedMaterials, 0);
});
