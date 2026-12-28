// MainApp with a fake `characters` namespace: the cached host answer, its triggers and backoff, the linked dispatch, the rename write and the
// no-namespace case. Synthetic names and fake ids only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MainApp, type ChannelLike } from '../src/app/app.js';
import { defaultProfile } from '../src/logic/profile.js';
import { K } from '../src/logic/storekeys.js';
import type { LinkedOverride, Rect } from '../src/logic/types.js';
import { KEYS } from './fixtures.js';
import { clock } from './clock.js';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const R: Rect = { x: 0, y: 0, width: 640, height: 400 };
const tick = (): Promise<void> => new Promise<void>((r) => setImmediate(r));
const win = (id: number, key: string | null, active = false, characterId?: number) => ({ id, kind: 'client', key, character: `Name${id}`, ...(characterId === undefined ? {} : { characterId }), active, minimized: false, bounds: R });
const entry = (host: string, name: string, o: Partial<LinkedOverride> = {}): LinkedOverride => ({ host, name, order: [], forward: ['Control+Alt+Shift+F5'], backward: [], ...o });
const stored = (linked: LinkedOverride[], id = 'p1') => { const p = defaultProfile(id, id === 'p1' ? 'Main' : 'Other'); if (linked.length > 0) p.linked = linked; return p; };
const members = (...ids: number[]) => ids;

function rig(o: { windows?: Any[]; profiles?: Any[]; namespace?: boolean; hangRegister?: boolean } = {}) {
  const clk = clock();
  const profiles = o.profiles ?? [stored([])];
  const store = new Map<string, unknown>([[K.index, { v: 1, ids: profiles.map((p: Any) => p.id) }], [K.active, profiles[0].id], ...profiles.map((p: Any) => [K.profile(p.id), JSON.parse(JSON.stringify(p))] as [string, unknown])]);
  const sets: string[] = [];
  const gate = { p: null as Promise<void> | null };
  const registers: Any[][] = [];
  const focused: number[] = [];
  let windows = o.windows ?? [];
  const h: Record<string, (e: Any) => void> = {};
  const chars = { groupsCalls: 0, listCalls: 0, groups: [] as Any[], list: [] as Any[], failGroups: false, failList: false, hang: null as Promise<void> | null };
  const characters = {
    groups: async () => { chars.groupsCalls++; if (chars.hang) await chars.hang; if (chars.failGroups) throw Object.assign(new Error('x'), { code: 'unavailable' }); return chars.groups.map((g) => ({ ...g })); },
    list: async () => { chars.listCalls++; if (chars.failList) throw Object.assign(new Error('x'), { code: 'unavailable' }); return chars.list.map((c) => ({ ...c })); },
  };
  const eve = {
    storage: {
      get: async ({ key }: Any) => (store.has(key) ? JSON.parse(JSON.stringify(store.get(key))) : null),
      set: async ({ key, value }: Any) => { if (gate.p !== null && key.startsWith('profile')) await gate.p; sets.push(key); store.set(key, JSON.parse(JSON.stringify(value))); return true; },
      keys: async () => [...store.keys()], delete: async ({ key }: Any) => store.delete(key),
    },
    settings: { get: async () => ({}), onChanged: () => {} },
    windows: {
      subscribe: async () => true, list: async () => windows.map((w) => ({ ...w })), displays: async () => [],
      onChanged: (f: Any) => { h.windows = f; }, onActiveChanged: () => {}, onDisplaysChanged: () => {},
      focus: async ({ id }: Any) => { focused.push(id); return true; }, minimize: async () => true,
    },
    overlays: { create: async () => ({ id: 99, type: 'x', key: 'k', bounds: R, visible: true }), close: async () => true, raise: async () => true, update: async () => true, onClosed: () => {}, onMoved: () => {}, setBounds: async () => true },
    hotkeys: {
      register: async ({ bindings }: Any) => { registers.push(bindings); if (o.hangRegister) await new Promise<void>(() => {}); return bindings.map((b: Any) => ({ id: b.id, chord: b.chord, ok: true })); },
      list: async () => [], clear: async () => true, onPressed: () => {},
    },
    ...(o.namespace === false ? {} : { characters }),
  };
  const ch: ChannelLike = { postMessage() {}, onmessage: null, close() {} };
  const app = new MainApp(eve as Any, { channel: ch, debounceMs: 10, timers: clk as Any });
  const stack = (id: string): Any => store.get(K.profile(id));
  return { app, clk, gate, chars, registers, focused, sets, h, stack, setWindows: (w: Any[]) => { windows = w; }, profileWrites: (id = 'p1') => sets.filter((k) => k === K.profile(id)).length };
}
const hostAnswer = (r: ReturnType<typeof rig>, groups: { id: string; name: string; ids: number[] }[]): void => {
  r.chars.groups = groups.map((g) => ({ id: g.id, name: g.name, characterIds: g.ids }));
  r.chars.list = [...new Set(groups.flatMap((g) => g.ids))].map((id) => ({ id, name: `Name${id - 1000}` }));
};
const base = () => rig({ windows: [win(1, KEYS[0], true, 1001), win(2, KEYS[1], false, 1002)], profiles: [stored([entry('g1', 'Alpha')])] });

test('linked chords register at start while the vault is locked, before any read succeeds', async () => {
  const r = base();
  r.chars.failGroups = true;
  await r.app.start();
  await tick();
  assert.equal(r.registers.length, 1);
  assert.deepEqual(r.registers[0].map((b: Any) => b.id), ['h.g1.f0']);
  assert.equal(r.app.hostGroups.state(), 'failed');
  assert.equal(r.app.hostGroups.answer(), null);
});

test('groups are read at start, on page visible, on a client key-set change and after a linked press, not on every window change', async () => {
  const r = base();
  hostAnswer(r, [{ id: 'g1', name: 'Alpha', ids: members(1001, 1002) }]);
  await r.app.start(); await tick();
  assert.equal(r.chars.groupsCalls, 1);
  assert.equal(r.chars.listCalls, 1);
  r.h.windows([win(1, KEYS[0], false, 1001), win(2, KEYS[1], true, 1002)]); // same key set, other active window
  r.h.windows([{ ...win(1, KEYS[0], false, 1001), minimized: true }, win(2, KEYS[1], true, 1002)]);
  await tick();
  assert.equal(r.chars.groupsCalls, 1);
  r.app.noteVisible(); await tick();
  assert.equal(r.chars.groupsCalls, 2);
  r.h.windows([win(1, KEYS[0], false, 1001)]); await tick(); // a client closed
  assert.equal(r.chars.groupsCalls, 3);
  r.h.windows([win(1, KEYS[0], false, 1001), win(3, KEYS[2], false, 1003)]); await tick(); // one opened
  assert.equal(r.chars.groupsCalls, 4);
  await r.app.hotkeys.press('h.g1.f0'); await tick();
  assert.equal(r.chars.groupsCalls, 5);
});

test('single flight: a trigger during a read asks once more after it ends, however many came', async () => {
  const r = base();
  hostAnswer(r, [{ id: 'g1', name: 'Alpha', ids: members(1001) }]);
  let go!: () => void;
  r.chars.hang = new Promise<void>((res) => { go = res; });
  const started = r.app.start();
  await tick();
  assert.equal(r.chars.groupsCalls, 1);
  r.app.noteVisible(); r.app.noteVisible(); r.app.hostGroups.retry();
  await tick();
  assert.equal(r.chars.groupsCalls, 1); // still the one read
  r.chars.hang = null; go();
  await started; await tick();
  assert.equal(r.chars.groupsCalls, 2); // exactly one more
  assert.equal(r.app.hostGroups.state(), 'ok');
});

test('a failed read keeps the last answer and retries on 2, 5, 15, 30, 60 s, then stops; a trigger during a wait reads at once; success ends the backoff', async () => {
  const r = base();
  hostAnswer(r, [{ id: 'g1', name: 'Alpha', ids: members(1001) }]);
  await r.app.start(); await tick();
  assert.equal(r.app.hostGroups.state(), 'ok');
  r.chars.failGroups = true;
  r.app.noteVisible(); await tick();
  assert.equal(r.chars.groupsCalls, 2);
  assert.equal(r.app.hostGroups.state(), 'failed');
  assert.equal(r.app.hostGroups.answer()?.groups.length, 1); // kept
  for (const [ms, n] of [[2000, 3], [5000, 4], [15000, 5], [30000, 6], [60000, 7]] as const) {
    r.clk.advance(ms - 1); await tick();
    assert.equal(r.chars.groupsCalls, n - 1, `before ${ms}`);
    r.clk.advance(1); await tick();
    assert.equal(r.chars.groupsCalls, n, `at ${ms}`);
  }
  r.clk.advance(10 * 60000); await tick();
  assert.equal(r.chars.groupsCalls, 7); // after the last step only a trigger reads
  r.app.noteVisible(); await tick();
  assert.equal(r.chars.groupsCalls, 8);
  r.chars.failGroups = false;
  r.app.noteVisible(); await tick();
  assert.equal(r.chars.groupsCalls, 9);
  assert.equal(r.app.hostGroups.state(), 'ok');
  r.clk.advance(10 * 60000); await tick();
  assert.equal(r.chars.groupsCalls, 9);
});

test('a trigger during a wait reads at once and the backoff goes on from the next step', async () => {
  const r = base();
  r.chars.failGroups = true;
  await r.app.start(); await tick(); // call 1 failed, 2 s wait
  r.app.noteVisible(); await tick();
  assert.equal(r.chars.groupsCalls, 2);
  r.clk.advance(2000); await tick();
  assert.equal(r.chars.groupsCalls, 2); // the 2 s timer was replaced, the next wait is 5 s
  r.clk.advance(3000); await tick();
  assert.equal(r.chars.groupsCalls, 3);
});

test('groups() works and list() fails: the read failed', async () => {
  const r = base();
  hostAnswer(r, [{ id: 'g1', name: 'Alpha', ids: members(1001) }]);
  r.chars.failList = true;
  await r.app.start(); await tick();
  assert.equal(r.app.hostGroups.state(), 'failed');
  assert.equal(r.app.hostGroups.answer(), null);
});

test('a later read with no rename makes no second register call', async () => {
  const r = base();
  hostAnswer(r, [{ id: 'g1', name: 'Alpha', ids: members(1001) }]);
  await r.app.start(); await tick();
  r.app.noteVisible(); await tick();
  r.h.windows([win(1, KEYS[0], false, 1001)]); await tick();
  assert.equal(r.chars.groupsCalls, 3);
  assert.equal(r.registers.length, 1);
  assert.equal(r.profileWrites(), 0);
});

test('a host rename rewrites the entry name (one profile write) and registers once', async () => {
  const r = base();
  hostAnswer(r, [{ id: 'g1', name: 'Beta', ids: members(1001) }]);
  await r.app.start(); await tick();
  assert.equal(r.profileWrites(), 1);
  assert.equal(r.stack('p1').linked[0].name, 'Beta');
  assert.equal(r.registers.length, 2);
  assert.equal(r.registers[1][0].label, 'Beta next');
  r.app.noteVisible(); await tick();
  assert.equal(r.registers.length, 2);
  assert.equal(r.profileWrites(), 1);
});

test('a press after the host list shifts goes to the group with that host id, also while a register is running', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true, 1001), win(2, KEYS[1], false, 1002), win(3, KEYS[2], false, 1003)], profiles: [stored([entry('g2', 'Beta')])], hangRegister: true });
  hostAnswer(r, [{ id: 'g1', name: 'Alpha', ids: members(1001) }, { id: 'g2', name: 'Beta', ids: members(1002, 1003) }]);
  void r.app.start(); await tick(); // the register never ends
  await r.app.hotkeys.press('h.g2.f0');
  assert.deepEqual(r.focused, [2]);
  hostAnswer(r, [{ id: 'g2', name: 'Beta', ids: members(1003) }, { id: 'g1', name: 'Alpha', ids: members(1001) }]); // the list shifted: g2 is first now
  r.app.noteVisible(); await tick();
  r.focused.length = 0;
  await r.app.hotkeys.press('h.g2.f0');
  assert.deepEqual(r.focused, [3]);
});

test('before the first good read a linked press focuses nothing and starts a read', async () => {
  const r = base();
  r.chars.failGroups = true;
  await r.app.start(); await tick();
  const before = r.chars.groupsCalls;
  await r.app.hotkeys.press('h.g1.f0'); await tick();
  assert.deepEqual(r.focused, []);
  assert.equal(r.chars.groupsCalls, before + 1);
});

test('a press does not wait for a read', async () => {
  const r = base();
  hostAnswer(r, [{ id: 'g1', name: 'Alpha', ids: members(1001, 1002) }]);
  await r.app.start(); await tick();
  r.chars.hang = new Promise<void>(() => {}); // the next read never ends
  r.app.noteVisible(); await tick();
  await r.app.hotkeys.press('h.g1.f0'); // would hang if it waited
  assert.deepEqual(r.focused, [2]);
});

test('resolution uses the window characterId first, then the remembered name', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true, 1001), win(2, KEYS[1], false, undefined)], profiles: [stored([entry('g1', 'Alpha')])] });
  hostAnswer(r, [{ id: 'g1', name: 'Alpha', ids: members(1001, 1002) }]); // member 1002 is named Name2, window 2 has no characterId
  await r.app.start(); await tick();
  await r.app.hotkeys.press('h.g1.f0');
  assert.deepEqual(r.focused, [2]);
});

test('no characters namespace: no calls, no linked groups, no linked bindings; linked is dropped from every profile with one write each', async () => {
  const r = rig({ namespace: false, windows: [win(1, KEYS[0], true, 1001)], profiles: [stored([entry('g1', 'Alpha')]), stored([entry('g2', 'Beta')], 'p2'), stored([], 'p3')] });
  await r.app.start(); await tick();
  assert.equal(r.app.hostGroups.available, false);
  assert.equal(r.app.hostGroups.state(), 'unread');
  assert.equal(r.stack('p1').linked, undefined);
  assert.equal(r.stack('p2').linked, undefined);
  assert.equal(r.profileWrites('p1'), 1);
  assert.equal(r.profileWrites('p2'), 1);
  assert.equal(r.profileWrites('p3'), 0);
  assert.equal(r.registers.length, 0);
  r.app.noteVisible(); r.app.hostGroups.retry();
  await r.app.hotkeys.press('h.g1.f0');
  assert.deepEqual(r.focused, []);
  assert.equal(r.chars.groupsCalls, 0);
  assert.equal(r.app.hostGroups.importGroups(), null);
});

test('with the namespace nothing is dropped from the profiles', async () => {
  const r = rig({ windows: [], profiles: [stored([entry('g1', 'Alpha')])] });
  await r.app.start(); await tick();
  assert.equal(r.stack('p1').linked.length, 1);
});

test('the accessor hands the cached answer to importDoc as hostGroups', async () => {
  const r = base();
  hostAnswer(r, [{ id: 'g1', name: 'Alpha', ids: members(1001) }, { id: 'g2', name: 'Beta', ids: members(1002) }]);
  assert.equal(r.app.hostGroups.importGroups(), null); // nothing read yet
  await r.app.start(); await tick();
  assert.deepEqual(r.app.hostGroups.importGroups(), [{ id: 'g1', name: 'Alpha' }, { id: 'g2', name: 'Beta' }]);
  let n = 0; r.app.hostGroups.onChange(() => { n++; });
  r.chars.failGroups = true; r.app.hostGroups.retry(); await tick();
  assert.ok(n >= 1);
  assert.equal(r.app.hostGroups.importGroups()?.length, 2); // an error keeps it
});

const LONG = '\u{1F600}'.repeat(40); // 40 code points, 80 UTF-16 units: the host allows it

test('a long emoji host name is stored cut like the plugin cuts it, and a second read makes no profile write', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true, 1001)], profiles: [stored([entry('g1', 'x')])] });
  hostAnswer(r, [{ id: 'g1', name: LONG, ids: members(1001) }]);
  await r.app.start(); await tick();
  const name = r.stack('p1').linked[0].name as string;
  assert.ok(name.length <= 40 && !/[\ud800-\udbff]$/.test(name) && name.length > 0);
  const w = r.profileWrites();
  r.app.noteVisible(); await tick();
  assert.equal(r.profileWrites(), w);
});

test('a zero-width joiner in the host name is stripped before it is compared and stored', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true, 1001)], profiles: [stored([entry('g1', 'x')])] });
  hostAnswer(r, [{ id: 'g1', name: 'A\u{1F468}\u200D\u{1F469}', ids: members(1001) }]);
  await r.app.start(); await tick();
  assert.equal(r.stack('p1').linked[0].name, 'A\u{1F468}\u{1F469}');
  const w = r.profileWrites();
  r.app.noteVisible(); await tick();
  assert.equal(r.profileWrites(), w);
});

test('a name sync that comes while a profile write is in flight keeps that write (chord set meanwhile)', async () => {
  const r = base();
  hostAnswer(r, [{ id: 'g1', name: 'Beta', ids: members(1001) }]);
  r.chars.failGroups = true; // the first read fails: the start syncs nothing
  await r.app.start(); await tick();
  let go!: () => void;
  r.gate.p = new Promise<void>((res) => { go = res; });
  const p = JSON.parse(JSON.stringify(r.app.store.profile()));
  p.linked[0].forward = ['Control+Alt+Shift+F9'];
  const write = r.app.store.setProfile(p); // its storage write waits on the gate
  r.chars.failGroups = false;
  r.app.noteVisible(); await tick(); // the read answers, the name sync queues
  go(); await write; await tick(); await tick();
  r.gate.p = null;
  assert.deepEqual(r.stack('p1').linked[0].forward, ['Control+Alt+Shift+F9']);
  assert.equal(r.stack('p1').linked[0].name, 'Beta');
});

test('no namespace: a stored profile of a newer version is left as it is', async () => {
  const newer = { ...stored([entry('g2', 'Beta')], 'p2'), v: 2 };
  const r = rig({ namespace: false, windows: [], profiles: [stored([]), newer] });
  await r.app.start(); await tick();
  assert.equal(r.profileWrites('p2'), 0);
  assert.equal(r.stack('p2').linked.length, 1);
});

test('a name sync in flight ends before a profile switch: the new active profile is not overwritten by the old one', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true, 1001)], profiles: [stored([entry('g1', 'Alpha')]), stored([], 'p2')] });
  hostAnswer(r, [{ id: 'g1', name: 'Beta', ids: members(1001) }]);
  r.chars.failGroups = true;
  await r.app.start(); await tick();
  let go!: () => void;
  r.gate.p = new Promise<void>((res) => { go = res; });
  r.chars.failGroups = false;
  r.app.noteVisible(); await tick(); // the read answers, the name sync waits on the gate
  const sw = r.app.switchProfile('p2');
  await tick();
  go(); await sw; await tick();
  r.gate.p = null;
  assert.equal(r.app.store.activeId(), 'p2');
  assert.equal(r.app.store.profile().id, 'p2');
  assert.equal(r.stack('p1').linked[0].name, 'Beta');
});

test('a rename of the profile asked while a name sync is in flight keeps the synced names', async () => {
  const r = base();
  hostAnswer(r, [{ id: 'g1', name: 'Beta', ids: members(1001) }]);
  r.chars.failGroups = true;
  await r.app.start(); await tick();
  let go!: () => void;
  r.gate.p = new Promise<void>((res) => { go = res; });
  r.chars.failGroups = false;
  r.app.noteVisible(); await tick();
  const rn = r.app.store.renameProfile('Renamed');
  await tick();
  go(); await rn; await tick();
  r.gate.p = null;
  assert.equal(r.stack('p1').name, 'Renamed');
  assert.equal(r.stack('p1').linked[0].name, 'Beta');
});
