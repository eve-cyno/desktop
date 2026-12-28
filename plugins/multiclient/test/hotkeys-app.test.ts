// The main page's hotkey layer (registration and press dispatch) against a fake host, and the visibility rules with a fake clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hotkeys } from '../src/app/hotkeys.js';
import { Visibility } from '../src/app/visibility.js';
import { defaultProfile } from '../src/logic/profile.js';
import type { Profile, Rect } from '../src/logic/types.js';
import { KEYS } from './fixtures.js';
import { clock } from './clock.js';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const R: Rect = { x: 0, y: 0, width: 640, height: 400 };
const w = (id: number, key: string | null, active = false, kind: 'client' | 'login' = 'client', minimized = false) => ({ id, kind, key, active, minimized, bounds: R });
const err = (code: string): Error => Object.assign(new Error(code), { code });

function rig(initial: Any[], profile: Profile, skipped: string[] = [], urgent: { key: string | null } = { key: null }) {
  let list = initial;
  const calls: { fn: string; arg: Any }[] = [];
  const hooks: { focus?: (id: number) => void } = {};
  const hidden: number[] = [];
  const registered: Any[] = [];
  const eve = {
    windows: {
      list: async () => { calls.push({ fn: 'list', arg: null }); return list.map((x) => ({ ...x })); },
      focus: async ({ id }: { id: number }) => { calls.push({ fn: 'focus', arg: id }); hooks.focus?.(id); const found = list.find((x) => x.id === id); if (!found) throw err('not_found'); list = list.map((x) => ({ ...x, active: x.id === id })); return true as const; },
      minimize: async ({ ids }: { ids: number[] }) => { calls.push({ fn: 'minimize', arg: ids }); return true as const; },
    },
    hotkeys: {
      register: async ({ bindings }: Any) => { calls.push({ fn: 'register', arg: bindings }); registered.push(bindings); return bindings.map((b: Any) => ({ id: b.id, chord: b.chord, ok: true })); },
      list: async () => [], clear: async () => true, onPressed() {},
    },
  };
  const hk = new Hotkeys(eve as Any, { profile: () => profile, names: () => ({}), skipped: () => new Set(skipped), toggleHide: () => { hidden.push(1); }, urgentKey: () => urgent.key });
  return { hk, calls, hooks, hidden, registered, setList: (l: Any[]) => { list = l; }, count: (fn: string) => calls.filter((c) => c.fn === fn).length };
}
const withGroup = (members: string[]): Profile => {
  const p = defaultProfile('p1', 'Default');
  p.groups = [{ id: 'g1', name: 'Fleet', members, forward: ['Control+Alt+Shift+F9'], backward: ['Control+Alt+Shift+F8'], includeLogin: false }];
  return p;
};

test('first start registers nothing; a profile with chords registers the whole set in ONE call', async () => {
  const r = rig([], defaultProfile('p1', 'Default'));
  assert.deepEqual(await r.hk.register(), []);
  assert.equal(r.count('register'), 0);
  const p = withGroup([KEYS[0]]);
  p.bindings.activate[KEYS[0]] = ['F1'];
  p.bindings.minimizeAll = ['F10'];
  const r2 = rig([], p);
  const res = await r2.hk.register();
  assert.equal(r2.count('register'), 1);
  assert.deepEqual(r2.registered[0].map((b: Any) => b.id), ['g0.f0', 'g0.b0', `act.${KEYS[0]}`, 'minall.0']);
  assert.equal(res.length, 4);
  assert.deepEqual(r2.hk.results(), res);
});

test('registering the same set again makes no call; a changed set registers again; emptying releases everything', async () => {
  let p = withGroup([KEYS[0]]);
  const r = rig([], p);
  (r.hk as Any).deps.profile = () => p;
  await r.hk.register();
  await r.hk.register();
  assert.equal(r.count('register'), 1);
  p = { ...p, groups: [{ ...p.groups[0], forward: ['Control+Alt+Shift+F7'] }] };
  await r.hk.register();
  assert.equal(r.count('register'), 2);
  p = defaultProfile('p1', 'Default');
  await r.hk.register();
  assert.equal(r.count('register'), 3);
  assert.deepEqual(r.registered[2], []);
});

test('a refused chord does not fail the call and is in the results; chords past 64 are listed as overflow and never sent', async () => {
  const p = defaultProfile('p1', 'Default');
  const mods = ['Control', 'Alt', 'Shift', 'Control+Alt', 'Control+Shift', 'Alt+Shift', 'Control+Alt+Shift'];
  for (let i = 0; i < 70; i++) p.bindings.activate[(i + 1).toString(16).padStart(32, '0')] = [`${mods[i % 7]}+${String.fromCharCode(65 + Math.floor(i / 7))}`];
  const r = rig([], p);
  const refused = 'Control+A';
  (r.hk as Any).eve.hotkeys.register = async ({ bindings }: Any) => { r.registered.push(bindings); return bindings.map((b: Any) => (b.chord === refused ? { id: b.id, chord: b.chord, ok: false, reason: 'taken' } : { id: b.id, chord: b.chord, ok: true })); };
  const res = await r.hk.register();
  assert.equal(r.registered.length, 1);
  assert.equal(r.registered[0].length, 64);
  assert.equal(new Set(r.registered[0].map((b: Any) => b.chord)).size, 64);
  assert.equal(r.hk.overflow().length, 6);
  assert.equal(res.length, 64);
  assert.deepEqual(res.filter((x) => !x.ok).map((x) => [x.chord, x.reason]), [[refused, 'taken']]);
});

test('cycle: one press, one focus, the next member after the ACTIVE window', async () => {
  const r = rig([w(1, KEYS[0], true), w(2, KEYS[1]), w(3, KEYS[2])], withGroup([KEYS[0], KEYS[1], KEYS[2]]));
  await r.hk.press('g0.f0');
  assert.deepEqual(r.calls.filter((c) => c.fn === 'focus').map((c) => c.arg), [2]);
  await r.hk.press('g0.f0');
  await r.hk.press('g0.b0');
  assert.deepEqual(r.calls.filter((c) => c.fn === 'focus').map((c) => c.arg), [2, 3, 2]);
});

test('cycle skips skipped members and offline members, and does nothing when there is nowhere to go', async () => {
  const r = rig([w(1, KEYS[0], true), w(2, KEYS[1]), w(3, KEYS[2])], withGroup([KEYS[0], KEYS[3], KEYS[1], KEYS[2]]), [KEYS[1]]);
  await r.hk.press('g0.f0');
  assert.deepEqual(r.calls.filter((c) => c.fn === 'focus').map((c) => c.arg), [3]); // KEYS[3] is offline, KEYS[1] skipped
  const lone = rig([w(1, KEYS[0], true)], withGroup([KEYS[0]]));
  await lone.hk.press('g0.f0');
  assert.equal(lone.count('focus'), 0);
});

test('a linked group with no resolved member focuses nothing (never the every-client ring)', async () => {
  const wins = [w(1, KEYS[0], true), w(2, KEYS[1]), w(3, KEYS[2])];
  const asked: Any[] = [];
  const r = rig(wins, defaultProfile('p1', 'Default'));
  (r.hk as Any).deps.linkedKeys = (host: string) => { asked.push(host); return []; };
  await r.hk.press('h.g4.f0');
  await r.hk.press('h.g4.b0');
  assert.deepEqual(asked, ['g4', 'g4']);
  assert.equal(r.count('focus'), 0);
  const none = rig(wins, defaultProfile('p1', 'Default')); // no linkedKeys dependency at all (no characters namespace, nothing read yet)
  await none.hk.press('h.g4.f0');
  assert.equal(none.count('focus'), 0);
});

test('a linked group cycles its resolved keys from the active window, found by host id', async () => {
  const r = rig([w(1, KEYS[0], true), w(2, KEYS[1]), w(3, KEYS[2])], defaultProfile('p1', 'Default'), [KEYS[1]]);
  const seen: Any[] = [];
  (r.hk as Any).deps.linkedKeys = (host: string, list: Any[]) => { seen.push([host, list.length]); return host === 'g7' ? [KEYS[0], KEYS[1], KEYS[2]] : []; };
  await r.hk.press('h.g7.f0');
  assert.deepEqual(r.calls.filter((c) => c.fn === 'focus').map((c) => c.arg), [3]); // KEYS[1] is skipped now
  assert.deepEqual(seen[0], ['g7', 3]); // the fresh window list is passed for the characterId resolution
  await r.hk.press('h.g8.f0'); // another host group: its own (empty) answer
  assert.equal(r.count('focus'), 1);
});

test('an own group with no members still cycles every client', async () => {
  const r = rig([w(1, KEYS[0], true), w(2, KEYS[1])], withGroup([]));
  await r.hk.press('g0.f0');
  assert.deepEqual(r.calls.filter((c) => c.fn === 'focus').map((c) => c.arg), [2]);
});

test('a group that no longer exists, an unknown id and a binding of an unlisted character do nothing', async () => {
  const r = rig([w(1, KEYS[0], true)], withGroup([KEYS[0]]));
  await r.hk.press('g5.f0');
  await r.hk.press('nonsense');
  await r.hk.press(`act.${KEYS[4]}`);
  assert.equal(r.count('focus'), 0);
});

test('activate focuses that character (the lowest window id of its key)', async () => {
  const r = rig([w(1, KEYS[0], true), w(9, KEYS[1]), w(4, KEYS[1])], defaultProfile('p1', 'Default'));
  await r.hk.press(`act.${KEYS[1]}`);
  assert.deepEqual(r.calls.filter((c) => c.fn === 'focus').map((c) => c.arg), [4]);
});

test('not_found on focus refreshes the list and retries once, with the new list', async () => {
  const r = rig([w(1, KEYS[0], true), w(2, KEYS[1])], withGroup([KEYS[0], KEYS[1], KEYS[2]]));
  // window 2 vanishes just before the focus call; a client with KEYS[2] (window 7) has appeared since the first list
  r.hooks.focus = (id) => { if (id === 2) { r.hooks.focus = undefined; r.setList([w(1, KEYS[0], true), w(7, KEYS[2])]); } };
  await r.hk.press('g0.f0');
  const focus = r.calls.filter((c) => c.fn === 'focus').map((c) => c.arg);
  assert.deepEqual(focus, [2, 7]);
  assert.equal(r.count('list'), 2);
});

test('a second not_found is not retried again (one retry per press)', async () => {
  const r = rig([w(1, KEYS[0], true), w(2, KEYS[1])], withGroup([KEYS[0], KEYS[1]]));
  const orig = (r as Any).hk.eve.windows.focus;
  (r as Any).hk.eve.windows.focus = async () => { r.calls.push({ fn: 'focus', arg: 0 }); throw err('not_found'); };
  void orig;
  await r.hk.press('g0.f0');
  assert.equal(r.count('focus'), 2);
});

test('login hotkey rotates through the login windows', async () => {
  const r = rig([w(1, KEYS[0], true), w(5, null, false, 'login'), w(6, null, false, 'login')], defaultProfile('p1', 'Default'));
  await r.hk.press('login.0');
  assert.deepEqual(r.calls.filter((c) => c.fn === 'focus').map((c) => c.arg), [5]);
  await r.hk.press('login.0');
  assert.deepEqual(r.calls.filter((c) => c.fn === 'focus').map((c) => c.arg), [5, 6]);
});

test('minimize all: every window that is not minimized, the active one in its own call and last', async () => {
  const r = rig([w(1, KEYS[0], false), w(2, KEYS[1], true), w(3, KEYS[2], false, 'client', true), w(4, null, false, 'login')], defaultProfile('p1', 'Default'));
  await r.hk.press('minall.0');
  const mins = r.calls.filter((c) => c.fn === 'minimize').map((c) => c.arg);
  assert.deepEqual(mins, [[1, 4], [2]]);
});

test('minimize all with not_found on the first call refreshes and retries once', async () => {
  const r = rig([w(1, KEYS[0], false), w(2, KEYS[1], true)], defaultProfile('p1', 'Default'));
  let first = true;
  (r as Any).hk.eve.windows.minimize = async ({ ids }: { ids: number[] }) => { r.calls.push({ fn: 'minimize', arg: ids }); if (first) { first = false; r.setList([w(2, KEYS[1], true)]); throw err('not_found'); } return true; };
  await r.hk.press('minall.0');
  assert.deepEqual(r.calls.filter((c) => c.fn === 'minimize').map((c) => c.arg), [[1], [2]]);
});

test('hide-all calls the toggle, once per press', async () => {
  const r = rig([], defaultProfile('p1', 'Default'));
  await r.hk.press('hide.0');
  assert.equal(r.hidden.length, 1);
});

test('an urgent press focuses the urgent client once; nothing urgent focuses nothing', async () => {
  const u = { key: KEYS[1] as string | null };
  const r = rig([w(1, KEYS[0], true), w(9, KEYS[1]), w(4, KEYS[1]), w(2, KEYS[2])], defaultProfile('p1', 'Default'), [], u);
  await r.hk.press('urgent.0');
  assert.deepEqual(r.calls.filter((c) => c.fn === 'focus').map((c) => c.arg), [4]); // lowest window id of the urgent key, one focus
  r.calls.length = 0;
  u.key = KEYS[0]; // the active client being the urgent one: focused again, no special case
  await r.hk.press('urgent.0');
  assert.deepEqual(r.calls.filter((c) => c.fn === 'focus').map((c) => c.arg), [1]);
  r.calls.length = 0;
  u.key = null;
  await r.hk.press('urgent.0');
  assert.equal(r.count('focus'), 0); // no fallback to another client
  u.key = KEYS[5]; // urgent key without a window now
  await r.hk.press('urgent.0');
  assert.equal(r.count('focus'), 0);
});

test('presses are handled one after the other', async () => {
  const r = rig([w(1, KEYS[0], true), w(2, KEYS[1]), w(3, KEYS[2])], withGroup([KEYS[0], KEYS[1], KEYS[2]]));
  await Promise.all([r.hk.press('g0.f0'), r.hk.press('g0.f0')]);
  assert.deepEqual(r.calls.filter((c) => c.fn === 'focus').map((c) => c.arg), [2, 3]);
});

// ---- visibility ----------------------------------------------------------------------------------------------------------------------
test('visibility: EVE leaves the foreground -> hidden after the delay; comes back -> shown at once', () => {
  const c = clock(); let changes = 0;
  const v = new Visibility(() => { changes++; }, c);
  assert.equal(v.eveActive(), true);
  v.setEveActive(false, 500);
  assert.equal(v.eveActive(), true); assert.equal(changes, 0);
  c.advance(499); assert.equal(v.eveActive(), true);
  c.advance(2); assert.equal(v.eveActive(), false); assert.equal(changes, 1);
  v.setEveActive(true, 500);
  assert.equal(v.eveActive(), true); assert.equal(changes, 2);
});

test('visibility: coming back inside the delay cancels the hide; delay 0 hides at once; a repeat does not restart the timer', () => {
  const c = clock(); let changes = 0;
  const v = new Visibility(() => { changes++; }, c);
  v.setEveActive(false, 500);
  c.advance(300);
  v.setEveActive(false, 500); // same state again: the timer keeps running
  c.advance(250);
  assert.equal(v.eveActive(), false);
  v.setEveActive(true, 500);
  v.setEveActive(false, 500);
  c.advance(100);
  v.setEveActive(true, 500);
  c.advance(1000);
  assert.equal(v.eveActive(), true);
  assert.equal(c.pending(), 0);
  const z = new Visibility(() => { changes++; }, c);
  z.setEveActive(false, 0);
  assert.equal(z.eveActive(), false);
});

test('visibility: the hide-all toggle is immediate and flips', () => {
  const c = clock(); let changes = 0;
  const v = new Visibility(() => { changes++; }, c);
  assert.equal(v.hiddenAll, false);
  assert.equal(v.toggleHidden(), true); assert.equal(v.hiddenAll, true); assert.equal(changes, 1);
  assert.equal(v.toggleHidden(), false); assert.equal(changes, 2);
});

test('busy() is true while the host works on a register call and listeners hear both edges (the view shows the waiting line)', async () => {
  const p = withGroup([KEYS[0]]);
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  const eve = { windows: { list: async () => [], focus: async () => true, minimize: async () => true }, hotkeys: { register: async ({ bindings }: Any) => { await gate; return bindings.map((b: Any) => ({ id: b.id, chord: b.chord, ok: true })); }, onPressed() {} } };
  const hk = new Hotkeys(eve as Any, { profile: () => p, names: () => ({}), skipped: () => new Set(), toggleHide() {}, urgentKey: () => null });
  const seen: boolean[] = [];
  hk.onBusy(() => seen.push(hk.busy()));
  assert.equal(hk.busy(), false);
  const done = hk.register();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(hk.busy(), true);
  release();
  await done;
  assert.equal(hk.busy(), false);
  assert.deepEqual(seen, [true, false]);
});

// `rate_limited` is answered before the host looks at the press's credit, so list and focus are asked again inside the credit's 1000 ms.
test('rate_limited: a list refused twice is asked again and the press still focuses', async () => {
  const r = rig([w(1, KEYS[0], true), w(2, KEYS[1])], withGroup([KEYS[0], KEYS[1]]));
  (r.hk as Any).pauseScale = 0.05;
  const list = (r.hk as Any).eve.windows.list;
  let refuse = 2;
  (r.hk as Any).eve.windows.list = async () => { if (refuse > 0) { refuse--; throw err('rate_limited'); } return list(); };
  await r.hk.press('g0.f0');
  assert.deepEqual(r.calls.filter((c) => c.fn === 'focus').map((c) => c.arg), [2]);
});

test('rate_limited: a focus refused once is asked again, once successfully; refused for ever it gives up after a few tries', async () => {
  const r = rig([w(1, KEYS[0], true), w(2, KEYS[1])], withGroup([KEYS[0], KEYS[1]]));
  (r.hk as Any).pauseScale = 0.05;
  const focus = (r.hk as Any).eve.windows.focus;
  let refuse = 1;
  (r.hk as Any).eve.windows.focus = async (a: Any) => { if (refuse > 0) { refuse--; throw err('rate_limited'); } return focus(a); };
  await r.hk.press('g0.f0');
  assert.deepEqual(r.calls.filter((c) => c.fn === 'focus').map((c) => c.arg), [2]);
  let tries = 0;
  (r.hk as Any).eve.windows.focus = async () => { tries++; throw err('rate_limited'); };
  await r.hk.press('g0.f0');
  assert.ok(tries >= 2 && tries <= 5, `tries ${tries}`);
});

// A whole `register` the host refuses with `rate_limited` (ten overlay pages booting spend the plugin's 100 calls a second) is transient: asked again
// with the shared backoff, then re-armed a few times; while that runs nothing is a failure (the view shows the waiting lines, never "the system refused").
const refusing = (r: ReturnType<typeof rig>, n: number): { tries: () => number } => {
  const orig = (r.hk as Any).eve.hotkeys.register;
  let left = n, tries = 0;
  (r.hk as Any).eve.hotkeys.register = async (a: Any) => { tries++; if (left > 0) { left--; throw err('rate_limited'); } return orig(a); };
  return { tries: () => tries };
};
const until = async (what: string, ok: () => boolean, ms = 3000): Promise<void> => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 5)); assert.ok(ok(), what); };

test('rate_limited register: asked again with the backoff, the set lands, no failure is reported meanwhile', async () => {
  const r = rig([], withGroup([KEYS[0]]));
  (r.hk as Any).pauseScale = 0.01;
  const f = refusing(r, 3);
  const seen: (string | null)[] = [];
  r.hk.onResults(() => seen.push(r.hk.failedWith()));
  const res = await r.hk.register();
  assert.equal(f.tries(), 4);
  assert.equal(res.length, 2);
  assert.ok(res.every((x) => x.ok));
  assert.equal(r.hk.failedWith(), null);
  assert.deepEqual(seen, [null]);
});

test('rate_limited register past the backoff is re-armed later: busy meanwhile, never a failure, and the set lands', async () => {
  const r = rig([], withGroup([KEYS[0]]));
  (r.hk as Any).pauseScale = 0.01;
  const f = refusing(r, 6); // the first call and its five retries are refused
  await r.hk.register();
  assert.equal(f.tries(), 6);
  assert.equal(r.hk.failedWith(), null, 'a re-armed register is not a failure');
  assert.equal(r.hk.busy(), true, 'the view shows the waiting lines while the register is re-armed');
  await until('the re-armed register lands', () => r.hk.results().length === 2);
  assert.equal(f.tries(), 7);
  assert.equal(r.hk.failedWith(), null);
  assert.equal(r.hk.busy(), false);
});

test('rate_limited register refused for ever: the re-arms are bounded, then the failure is rate_limited and nothing more is asked', async () => {
  const r = rig([], withGroup([KEYS[0]]));
  (r.hk as Any).pauseScale = 0.01;
  const base = (r.hk as Any).eve.hotkeys.register;
  const f = refusing(r, Infinity);
  await r.hk.register();
  await until('given up', () => r.hk.failedWith() === 'rate_limited', 5000);
  const n = f.tries();
  assert.equal(n, 6 * 4, 'six tries per call: the first and three re-arms');
  assert.equal(r.hk.busy(), false);
  await new Promise((res) => setTimeout(res, 600));
  assert.equal(f.tries(), n, 'no call after giving up');
  (r.hk as Any).eve.hotkeys.register = base;
  await r.hk.register(); // a new register (an edit, a reload) starts over
  assert.equal(r.hk.failedWith(), null);
  assert.equal(r.hk.results().length, 2);
});

test('rate_limited: the 900 ms count from the press, not from when it runs (a press queued behind another spends nothing of the next credit)', async () => {
  const r = rig([w(1, KEYS[0], true), w(2, KEYS[1])], withGroup([KEYS[0], KEYS[1]]));
  (r.hk as Any).pauseScale = 0.05;
  let t = 0;
  (r.hk as Any).now = () => t;
  let tries = 0;
  (r.hk as Any).eve.windows.focus = async () => { tries++; throw err('rate_limited'); };
  const first = r.hk.press('g0.f0');   // arrives at t = 0
  t = 800;
  const second = r.hk.press('g0.f0');  // arrives at t = 800
  t = 1000;                            // the first runs, 1000 ms after it arrived: its credit is gone
  await first;
  assert.equal(tries, 1, 'no retry after the press is older than 900 ms');
  tries = 0;
  t = 1100;                            // the second is 300 ms old
  await second;
  assert.ok(tries >= 2, `the second still retries (${tries})`);
});

test('MC-M1: a whole-call failure other than rate_limited does not leave the last good set short-circuiting', async () => {
  const s1 = withGroup([KEYS[0]]);
  const s2 = { ...s1, groups: [{ ...s1.groups[0], forward: ['Control+Alt+Shift+F7'] }] };
  let p = s1;
  const r = rig([], s1);
  (r.hk as Any).deps.profile = () => p;
  await r.hk.register();
  const orig = (r.hk as Any).eve.hotkeys.register;
  let fail = true;
  (r.hk as Any).eve.hotkeys.register = async (a: Any) => { if (fail) { fail = false; r.calls.push({ fn: 'register', arg: a.bindings }); throw err('unavailable'); } return orig(a); };
  p = s2;
  await r.hk.register();
  assert.equal(r.hk.failedWith(), 'unavailable');
  p = s1;
  const res = await r.hk.register();
  assert.equal(r.count('register'), 3);
  assert.equal(r.hk.failedWith(), null);
  assert.ok(res.length > 0 && res.every((x) => x.ok));
});

test('MC-M1 (Opus review): after a failed call, removing every chord still sends register([])', async () => {
  const s1 = withGroup([KEYS[0]]);
  const s2 = { ...s1, groups: [{ ...s1.groups[0], forward: ['Control+Alt+Shift+F7'] }] };
  let p = s1;
  const r = rig([], s1);
  (r.hk as Any).deps.profile = () => p;
  await r.hk.register();
  const orig = (r.hk as Any).eve.hotkeys.register;
  let fail = true;
  (r.hk as Any).eve.hotkeys.register = async (a: Any) => { if (fail) { fail = false; r.calls.push({ fn: 'register', arg: a.bindings }); throw err('unavailable'); } return orig(a); };
  p = s2;
  await r.hk.register();
  assert.equal(r.hk.failedWith(), 'unavailable');
  p = defaultProfile('p1', 'Default');
  await r.hk.register();
  const last = r.calls.filter((c) => c.fn === 'register').at(-1);
  assert.equal(r.count('register'), 3);
  assert.equal(last?.arg.length, 0);
});

// ---- the trigger of every binding (API 1.29.0) ---------------------------------------------------------------------------------------------------------
const withTrigger = (p: Profile, on: boolean): Profile => { const q = JSON.parse(JSON.stringify(p)) as Profile; q.bindings.minimizeAll = ['F10']; q.bindings.toggleHide = ['F11']; if (on) q.hotkeyTrigger = 'release'; return q; };

test('trigger: the setting on sends trigger release with every binding; off sends today\'s set, with no trigger key at all', async () => {
  const on = rig([], withTrigger(withGroup([KEYS[0]]), true));
  await on.hk.register();
  assert.ok(on.registered[0].length >= 4 && on.registered[0].every((b: Any) => b.trigger === 'release'));
  const off = rig([], withTrigger(withGroup([KEYS[0]]), false));
  await off.hk.register();
  assert.ok(off.registered[0].length >= 4);
  for (const b of off.registered[0]) assert.deepEqual(Object.keys(b).sort(), ['chord', 'id', 'label']);
});

test('trigger: switching the setting registers again (the set differs), and back again restores today\'s set byte for byte', async () => {
  let p = withTrigger(withGroup([KEYS[0]]), false);
  const r = rig([], p);
  (r.hk as Any).deps.profile = () => p;
  await r.hk.register();
  const before = JSON.stringify(r.registered[0]);
  p = withTrigger(p, true); await r.hk.register();
  assert.equal(r.count('register'), 2);
  p = withTrigger(p, false); delete (p as Any).hotkeyTrigger; await r.hk.register();
  assert.equal(r.count('register'), 3);
  assert.equal(JSON.stringify(r.registered[2]), before);
});

test('trigger: the per-chord outcome the host answered (trigger press on the portal) stays in results()', async () => {
  const p = withTrigger(withGroup([KEYS[0]]), true);
  const r = rig([], p);
  (r.hk as Any).eve.hotkeys.register = async ({ bindings }: Any) => bindings.map((b: Any) => ({ id: b.id, chord: b.chord, ok: true, path: b.id === 'minall.0' ? 'portal' : 'x11', trigger: b.id === 'minall.0' ? 'press' : 'release' }));
  const res = await r.hk.register();
  assert.deepEqual(res.map((x: Any) => [x.id, x.trigger]).filter(([id]) => id === 'minall.0' || id === 'hide.0'), [['minall.0', 'press'], ['hide.0', 'release']]);
  assert.equal(r.hk.results().find((x: Any) => x.id === 'minall.0')?.trigger, 'press');
});

test('undo hotkey: a press of undo.0 calls the app undo once; nothing else is focused', async () => {
  const p = defaultProfile('p1', 'Default'); p.bindings.undo = ['F9'];
  const r = rig([w(1, KEYS[0], true)], p);
  let undone = 0;
  (r.hk as Any).deps.undo = () => { undone++; return true; };
  await r.hk.register();
  assert.deepEqual(r.registered[0].map((b: Any) => [b.id, b.chord, b.label]), [['undo.0', 'F9', 'Undo the last thumbnail edit']]);
  await r.hk.press('undo.0');
  assert.equal(undone, 1);
  assert.equal(r.count('focus'), 0);
});

test('MM-4: Restore at press arrival while a focus press retries (fake clock): it does not wait for the 900 ms retry in flight', async () => {
  const r = rig([w(1, KEYS[0], true), w(2, KEYS[1])], withGroup([KEYS[0], KEYS[1]]));
  let restores = 0;
  (r.hk as Any).deps.restorePositions = () => { restores++; return true; };
  let t = 0;
  (r.hk as Any).now = () => t;
  (r.hk as Any).eve.windows.focus = async () => { throw err('rate_limited'); }; // the focus press keeps retrying (real timers, scaled)
  (r.hk as Any).pauseScale = 3;
  const focusPress = r.hk.press('g0.f0');
  t = 500;
  const restorePress = r.hk.press('restore.0');
  assert.equal(restores, 1, 'restore ran synchronously in press(), before any await');
  await restorePress;
  t = 2000; (r.hk as Any).pauseScale = 0.01;
  await focusPress;
  assert.equal(restores, 1);
});

test('reread: a list asked before a register that failed and was re-armed with the same set is stale and dropped (A -> null -> A)', async () => {
  const sA = withGroup([KEYS[0]]);
  const sB = { ...sA, groups: [{ ...sA.groups[0], forward: ['Control+Alt+Shift+F7'] }] };
  let p = sA;
  const r = rig([], sA);
  (r.hk as Any).deps.profile = () => p;
  await r.hk.register();
  const fresh = r.hk.results();
  let release: (v: Any[]) => void = () => undefined;
  (r.hk as Any).eve.hotkeys.list = () => new Promise<Any[]>((res) => { release = res; });
  const told: Any[] = [];
  r.hk.onResults((x: Any) => told.push(x));
  const pending = r.hk.reread();
  const orig = (r.hk as Any).eve.hotkeys.register;
  let fail = true;
  (r.hk as Any).eve.hotkeys.register = async (a: Any) => { if (fail) { fail = false; throw err('unavailable'); } return orig(a); };
  p = sB;
  await r.hk.register(); // fails: sig becomes null
  p = sA;
  await r.hk.register(); // the same set A again: sig is A once more
  told.length = 0;
  release(fresh.map((x) => ({ ...x, ok: false }))); // the answer of the old host state
  await pending;
  assert.equal(told.length, 0, 'the stale answer tells nobody');
  assert.ok(r.hk.results().every((x) => x.ok), 'the stale answer did not overwrite the new one');
});
