import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultProfile, migrateProfile, newProfileId } from '../src/logic/profile.js';
import { LIMITS } from '../src/logic/limits.js';
import { big, hex, KEYS, v1 } from './fixtures.js';

const ok = (raw: unknown) => { const r = migrateProfile(raw); assert.ok(r.ok); return r; };

test('defaultProfile registers nothing', () => assert.deepEqual(defaultProfile('p1', 'Default').bindings, { activate: {}, loginCycle: [], minimizeAll: [], toggleHide: [], focusUrgent: [] }));
test('defaultProfile has no groups and passes its own validator unchanged', () => {
  const p = defaultProfile('p1', 'Default');
  assert.deepEqual(p.groups, []);
  const r = ok(p); assert.equal(r.changed, false); assert.deepEqual(r.profile, p);
});
test('migrateProfile refuses a newer version', () => assert.deepEqual(migrateProfile({ v: 2 }), { ok: false, error: 'newer' }));
test('migrateProfile refuses non-objects and missing parts', () => {
  for (const x of [null, undefined, 5, 'x', [], [v1()], {}, { v: 1 }, { v: 1, id: 'p1' }, { v: 1, id: 'bad id', name: 'x' }, { v: 1, id: 'p1', name: 5 }, { v: '1', id: 'p1', name: 'x' }, { v: 0, id: 'p1', name: 'x' }]) {
    assert.deepEqual(migrateProfile(x), { ok: false, error: 'invalid' }, JSON.stringify(x));
  }
});
test('a valid v1 profile passes unchanged', () => { const r = ok(v1()); assert.equal(r.changed, false); assert.deepEqual(r.profile, v1()); });
test('migrateProfile drops unknown keys and clamps', () => {
  const r = migrateProfile({ ...v1(), extra: 1, size: { width: 5000, height: 10 } });
  assert.ok(r.ok && r.changed && !('extra' in r.profile) && r.profile.size.width === 960 && r.profile.size.height === 108);
});
test('unknown keys alone make changed', () => {
  const p = v1() as unknown as Record<string, unknown>; p.extra = 1;
  const r = ok(p); assert.equal(r.changed, true); assert.deepEqual(r.profile, v1());
  const q = v1() as unknown as { label: Record<string, unknown> }; q.label.extra = 1;
  assert.equal(ok(q).changed, true);
});
test('numbers clamp to LIMITS', () => {
  const p = v1(); p.opacity = 0; p.highlight.width = 99; p.sizes[KEYS[0]] = { width: 1, height: 99999 };
  const r = ok(p); assert.equal(r.changed, true);
  assert.equal(r.profile.opacity, LIMITS.opacity[0]); assert.equal(r.profile.highlight.width, 6);
  assert.deepEqual(r.profile.sizes[KEYS[0]], { width: 192, height: 540 });
  p.opacity = 7; assert.equal(ok(p).profile.opacity, 1);
});
test('NaN, Infinity and wrong types fall back to defaults', () => {
  const p = v1() as unknown as Record<string, unknown>;
  p.opacity = NaN; p.size = { width: Infinity, height: -Infinity }; p.locked = 'yes'; p.zoomAnchor = 'nowhere'; p.layoutMode = 3;
  const r = ok(p); assert.equal(r.changed, true);
  assert.equal(r.profile.opacity, 1); assert.deepEqual(r.profile.size, { width: 320, height: 180 });
  assert.equal(r.profile.locked, false); assert.equal(r.profile.zoomAnchor, 'c'); assert.equal(r.profile.layoutMode, 'flat');
  (p.size as { width: unknown }).width = 'big'; assert.equal(ok(p).profile.size.width, 320);
});
test('strings are length-limited, name at 40 chars', () => {
  const p = v1(); p.name = 'n'.repeat(1_000_000); p.label.font = 'f'.repeat(1000); p.groups[0].name = 'g'.repeat(500);
  const r = ok(p); assert.equal(r.profile.name.length, 40); assert.equal(r.profile.label.font.length, 64); assert.equal(r.profile.groups[0].name.length, 40);
  assert.ok(JSON.stringify(r.profile).length < 16 * 1024);
});
test('very long chords are dropped', () => {
  const p = v1(); p.bindings.toggleHide = ['x'.repeat(100000), 'F1', '']; const r = ok(p);
  assert.deepEqual(r.profile.bindings.toggleHide, ['F1']); assert.equal(r.changed, true);
});
test('colours are #rrggbb only', () => {
  for (const c of ['red', '#fff', '#ff00001', 'rgb(0,0,0)', '#gggggg', 5, null, '#ff0000;x']) {
    const p = v1() as unknown as { accent: unknown; highlight: { perChar: Record<string, unknown> } }; p.accent = c; p.highlight.perChar[KEYS[2]] = c;
    const r = ok(p); assert.equal(r.profile.accent, '#4aa3ff'); assert.ok(!(KEYS[2] in r.profile.highlight.perChar)); assert.equal(r.changed, true);
  }
});
test('bad CharKeys are dropped from every place they appear', () => {
  const p = v1();
  p.sizes['not-a-key'] = { width: 200, height: 120 }; p.highlight.perChar['ABC'] = '#ffffff'; p.hide.chars.push('zz', KEYS[1]); p.groups[0].members.push('nope', KEYS[0]); p.bindings.activate['bad'] = ['F2'];
  const r = ok(p); assert.equal(r.changed, true); assert.deepEqual(r.profile, v1());
});
test('arrays are capped: groups 10, members 64, chords 4, bindings 64 total', () => {
  const p = v1();
  p.groups = Array.from({ length: 30 }, (_, i) => ({ id: `g${i}`, name: 'g', members: Array.from({ length: 200 }, (_, j) => j.toString(16).padStart(32, '0')), forward: [], backward: [], includeLogin: false }));
  p.bindings.loginCycle = ['A', 'B', 'C', 'D', 'E', 'F'];
  const r = ok(p); assert.equal(r.profile.groups.length, 10); assert.equal(r.profile.groups[0].members.length, 64); assert.equal(r.profile.bindings.loginCycle.length, 4);
  const q = v1(); q.bindings.activate = {};
  for (let i = 0; i < 100; i++) q.bindings.activate[i.toString(16).padStart(32, '0')] = ['F1', 'F2', 'F3', 'F4'];
  const s = ok(q).profile.bindings; const total = Object.values(s.activate).flat().length + s.loginCycle.length + s.minimizeAll.length + s.toggleHide.length + s.focusUrgent.length;
  assert.ok(total <= LIMITS.bindings, String(total)); assert.ok(Object.keys(s.activate).length <= LIMITS.bindings);
});
test('focusUrgent defaults to [] and survives migrate', () => {
  assert.deepEqual(defaultProfile('p1', 'Default').bindings.focusUrgent, []);
  const old = v1() as unknown as { bindings: Record<string, unknown> }; delete old.bindings.focusUrgent; // a profile stored before the hotkey existed
  const r = ok(old); assert.deepEqual(r.profile.bindings.focusUrgent, []); assert.equal(r.changed, false);
  assert.deepEqual(ok(v1()).profile.bindings.focusUrgent, ['F12']);
  const bad = v1() as unknown as { bindings: Record<string, unknown> }; bad.bindings.focusUrgent = ['F1', 'F1', '', 5, 'F2'];
  const b = ok(bad); assert.deepEqual(b.profile.bindings.focusUrgent, ['F1', 'F2']); assert.equal(b.changed, true);
  const q = v1(); q.bindings.activate = {};
  for (let i = 0; i < 16; i++) q.bindings.activate[i.toString(16).repeat(32)] = ['F1', 'F2', 'F3', 'F4'];
  q.bindings.loginCycle = []; q.bindings.minimizeAll = []; q.bindings.toggleHide = []; q.bindings.focusUrgent = ['F5']; // 64 + 1: the budget counts it
  assert.deepEqual(ok(q).profile.bindings.focusUrgent, []);
});
test('duplicate group ids and members are dropped', () => {
  const p = v1(); p.groups.push({ ...p.groups[0] }); p.groups[0].members.push(KEYS[0]);
  const r = ok(p); assert.equal(r.profile.groups.length, 1); assert.equal(r.profile.groups[0].members.length, 2);
});
test('non-array where an array is expected', () => {
  const p = v1() as unknown as Record<string, unknown>;
  p.groups = { length: 3 }; (p.hide as Record<string, unknown>).chars = 'abc'; (p.bindings as Record<string, unknown>).loginCycle = 'F9'; (p.bindings as Record<string, unknown>).activate = [1, 2];
  const r = ok(p); assert.equal(r.changed, true);
  assert.deepEqual(r.profile.groups, []); assert.deepEqual(r.profile.hide.chars, []); assert.deepEqual(r.profile.bindings.loginCycle, []); assert.deepEqual(r.profile.bindings.activate, {});
  p.groups = [null, 5, 'x', [], { id: 'g1', members: 7, forward: {}, backward: null }];
  assert.equal(ok(p).profile.groups.length, 1);
});
test('a record where a record is expected becomes empty, arrays too', () => {
  const p = v1() as unknown as Record<string, unknown>; p.size = [1, 2]; p.label = 'x'; p.sizes = [1]; (p.highlight as Record<string, unknown>).perChar = [];
  const r = ok(p); assert.equal(r.changed, true); assert.deepEqual(r.profile.size, { width: 320, height: 180 }); assert.deepEqual(r.profile.sizes, {});
});
test('prototype-pollution-shaped input is inert', () => {
  const raw = JSON.parse(`{"v":1,"id":"p1","name":"x","__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}},
    "sizes":{"__proto__":{"width":200,"height":120},"constructor":{"width":200,"height":120},"login":{"__proto__":{"x":1},"width":200,"height":120}},
    "highlight":{"perChar":{"__proto__":"#ffffff","constructor":"#ffffff"}},
    "bindings":{"activate":{"__proto__":["F1"],"constructor":["F1"]}}}`);
  const r = ok(raw); assert.equal(r.changed, true);
  assert.equal(Object.getPrototypeOf(r.profile), Object.prototype);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  for (const o of [r.profile.sizes, r.profile.highlight.perChar, r.profile.bindings.activate]) { assert.equal(Object.getPrototypeOf(o), Object.prototype); assert.deepEqual(Object.keys(o).filter((k) => k !== 'login'), []); }
  assert.deepEqual(r.profile.sizes.login, { width: 200, height: 120 });
  assert.ok(!Object.hasOwn(r.profile, '__proto__') && !Object.hasOwn(r.profile, 'constructor'));
});
test('inherited fields are not read', () => {
  const base = { v: 1, id: 'p1', name: 'x' };
  assert.deepEqual(migrateProfile(Object.create(base)), { ok: false, error: 'invalid' });
});
test('a profile of 10 clients and 5 groups is a few KiB', () => { assert.ok(JSON.stringify(big()).length < 16 * 1024); const r = ok(big()); assert.equal(r.changed, false); });
test('migrate is idempotent', () => { const a = ok({ ...v1(), extra: 1, opacity: 0 }); const b = ok(a.profile); assert.equal(b.changed, false); assert.deepEqual(b.profile, a.profile); });
test('newProfileId is p + base36, at most 8 chars, not taken', () => {
  const taken: string[] = [];
  for (let i = 0; i < 200; i++) { const id = newProfileId(taken); assert.match(id, /^p[0-9a-z]{1,7}$/); assert.ok(!taken.includes(id)); taken.push(id); }
  assert.equal(hex('a').length, 32);
});

test('the label band defaults to #04060a at 92 percent and an older profile without the keys gets them', () => {
  const d = defaultProfile('p1', 'P');
  assert.equal(d.label.bg, '#04060a');
  assert.equal(d.label.bgOpacity, 92);
  const old = v1() as any; delete old.label.bg; delete old.label.bgOpacity;
  const r = ok(old);
  assert.equal(r.profile.label.bg, '#04060a');
  assert.equal(r.profile.label.bgOpacity, 92);
});

test('the label band colour and opacity are validated: bad colour and non-numbers fall back, opacity clamps to 0..100 and rounds', () => {
  const mk = (bg: unknown, bgOpacity: unknown) => { const p = v1() as any; p.label.bg = bg; p.label.bgOpacity = bgOpacity; return ok(p); };
  assert.equal(mk('#102030', 40).changed, false);
  assert.deepEqual([mk('#102030', 40).profile.label.bg, mk('#102030', 40).profile.label.bgOpacity], ['#102030', 40]);
  assert.equal(mk('blue', 40).profile.label.bg, '#04060a');
  assert.equal(mk('blue', 40).changed, true);
  assert.equal(mk('#102030', 'x').profile.label.bgOpacity, 92);
  assert.equal(mk('#102030', 140).profile.label.bgOpacity, 100);
  assert.equal(mk('#102030', -3).profile.label.bgOpacity, 0);
  assert.equal(mk('#102030', 33.6).profile.label.bgOpacity, 34);
});

test('look: default is chip, an absent key reads as chip without a change, valid values survive', () => {
  assert.equal(defaultProfile('p1', 'Default').look, 'chip');
  const old = v1() as unknown as Record<string, unknown>; delete old.look;
  const r = ok(old); assert.equal(r.changed, false); assert.equal(r.profile.look, 'chip'); assert.equal(r.profile.v, 1);
  for (const look of ['chip', 'strip', 'badges'] as const) {
    const p = { ...v1(), look }; const m = ok(p); assert.equal(m.changed, false); assert.equal(m.profile.look, look);
  }
});
test('look: an unknown value reads as chip and counts as a change', () => {
  for (const look of ['wide', 3, null, '', {}]) {
    const r = ok({ ...v1(), look }); assert.equal(r.profile.look, 'chip', JSON.stringify(look)); assert.equal(r.changed, true, JSON.stringify(look));
  }
});

test('MC-M2: sizes keeps login plus at most LIMITS.overlays character keys, wherever login sits; more is cut and marked', () => {
  const entry = { width: 200, height: 120 };
  const chars = (n: number): Record<string, typeof entry> => Object.fromEntries(Array.from({ length: n }, (_, i) => [(i + 1).toString(16).padStart(32, '0'), entry]));
  const exact = v1(); exact.sizes = { ...chars(LIMITS.overlays), login: entry };
  const a = ok(exact); assert.equal(a.changed, false); assert.equal(Object.keys(a.profile.sizes).length, LIMITS.overlays + 1);
  const over = v1(); over.sizes = { ...chars(LIMITS.overlays + 1), login: entry };
  const b = ok(over); assert.equal(b.changed, true);
  assert.equal(Object.keys(b.profile.sizes).length, LIMITS.overlays + 1);
  assert.deepEqual(b.profile.sizes.login, entry);
});

test('MC-M2 (Opus review): login first in the sizes keeps it, plus at most LIMITS.overlays character keys', () => {
  const entry = { width: 200, height: 120 };
  const chars = (n: number): Record<string, typeof entry> => Object.fromEntries(Array.from({ length: n }, (_, i) => [(i + 1).toString(16).padStart(32, '0'), entry]));
  const exact = v1(); exact.sizes = { login: entry, ...chars(LIMITS.overlays) };
  const a = ok(exact); assert.equal(a.changed, false); assert.equal(Object.keys(a.profile.sizes).length, LIMITS.overlays + 1);
  const over = v1(); over.sizes = { login: entry, ...chars(LIMITS.overlays + 1) };
  const b = ok(over); assert.equal(b.changed, true);
  assert.equal(Object.keys(b.profile.sizes).length, LIMITS.overlays + 1);
  assert.deepEqual(b.profile.sizes.login, entry);
});

// ---- linked host groups (Profile.linked) ----
const entry = (host: string, o: Record<string, unknown> = {}) => ({ host, name: `Group ${host}`, order: [], forward: [], backward: [], ...o });

test('a profile without linked reads as none, is not a change, and stays without the key', () => {
  const r = ok(v1());
  assert.equal(r.changed, false);
  assert.equal('linked' in r.profile, false);
  assert.equal(ok(defaultProfile('p1', 'Default')).changed, false);
});
// A profile written by the beta 0.1.0 code (git tag desktop-v0.1.0, logic/profile.ts defaultProfile / Profile): v 1, no `linked`. Persisted-schema rule:
// adding `linked` must neither bump `v` nor change how this shape reads, nor make it save differently.
test('a profile of the beta 0.1.0 shape loads, is not flagged as changed and round-trips unchanged', () => {
  const stored = {
    v: 1, id: 'pbeta1', name: 'Main', accent: '#4aa3ff', size: { width: 320, height: 180 }, sizes: { [KEYS[0]]: { width: 400, height: 225 }, login: { width: 200, height: 112 } },
    label: { show: true, anchor: 'tl', color: '#ffffff', font: 'sans-serif', px: 14, bg: '#04060a', bgOpacity: 92 },
    highlight: { on: true, width: 2, color: '#4aa3ff', perChar: { [KEYS[0]]: '#ff0000' } },
    hide: { activeClient: false, onlyWhenEveActive: false, login: false, chars: [KEYS[1]] },
    opacity: 1, locked: false, zoomAnchor: 'c', layoutMode: 'flat',
    groups: [{ id: 'g1', name: 'Miners', members: [KEYS[0], KEYS[1]], forward: ['Ctrl+Alt+Right'], backward: ['Ctrl+Alt+Left'], includeLogin: false }], look: 'chip',
    bindings: { activate: { [KEYS[0]]: ['F1'] }, loginCycle: ['F9'], minimizeAll: [], toggleHide: [], focusUrgent: [] },
  };
  const raw = JSON.parse(JSON.stringify(stored));
  const r = ok(raw);
  assert.equal(r.changed, false);
  assert.equal(r.profile.v, 1);
  assert.deepEqual(r.profile, stored);
  assert.deepEqual(JSON.parse(JSON.stringify(r.profile)), stored); // what is saved is what was written (JSON key order aside)
  assert.deepEqual(raw, stored); // the input is not mutated
  const again = ok(JSON.parse(JSON.stringify(r.profile)));
  assert.equal(again.changed, false);
  assert.deepEqual(again.profile, stored);
});
test('linked entries are validated: host id rule, unique host, order keys, chords', () => {
  const p = v1() as unknown as Record<string, unknown>;
  p.linked = [entry('g1', { order: [KEYS[1], KEYS[1], 'zz', KEYS[2]], forward: ['F9', 'F9', ''], name: 'x'.repeat(99) }), entry('g1'), entry('g0'), entry('g01'), entry('x2'), entry('g1234567890'), entry('g12', { forward: 5 }), 7, null, entry('g2', { extra: 1 })];
  const r = ok(p);
  assert.equal(r.changed, true);
  assert.deepEqual(r.profile.linked?.map((e) => e.host), ['g1', 'g12', 'g2']);
  assert.deepEqual(r.profile.linked?.[0], { host: 'g1', name: 'x'.repeat(LIMITS.nameChars), order: [KEYS[1], KEYS[2]], forward: ['F9'], backward: [] });
  assert.deepEqual(r.profile.linked?.[1].forward, []);
  const clean = v1() as unknown as Record<string, unknown>; clean.linked = [entry('g9', { order: [KEYS[1]], forward: ['F9'], backward: ['F8'] })];
  const c = ok(clean); assert.equal(c.changed, false); assert.deepEqual(c.profile.linked, clean.linked);
  const bad = v1() as unknown as Record<string, unknown>; bad.linked = 'nope';
  const b = ok(bad); assert.equal(b.changed, true); assert.equal('linked' in b.profile, false);
  const empty = v1() as unknown as Record<string, unknown>; empty.linked = [];
  const e = ok(empty); assert.equal(e.changed, true); assert.equal('linked' in e.profile, false);
});
test('more than 32 linked entries: the first 32 are kept and it is a change', () => {
  const p = v1() as unknown as Record<string, unknown>;
  p.linked = Array.from({ length: 40 }, (_, i) => entry(`g${i + 1}`));
  const r = ok(p);
  assert.equal(r.changed, true);
  assert.deepEqual(r.profile.linked?.map((e) => e.host), Array.from({ length: LIMITS.linked }, (_, i) => `g${i + 1}`));
});
test('the chord budget is spent groups, then linked, then bindings: linked chords take the budget before an activate chord does', () => {
  const p = defaultProfile('pbud', 'Budget');
  p.groups = [{ id: 'g1', name: 'A', members: [], forward: ['Control+1', 'Control+2', 'Control+3', 'Control+4'], backward: [], includeLogin: false }];
  const raw = JSON.parse(JSON.stringify(p)) as Record<string, unknown>;
  (raw.bindings as Record<string, unknown>).activate = { [KEYS[0]]: ['F1'] };
  const L = 'ABCDEFGHIJKLMNO';
  const lin = Array.from({ length: 15 }, (_, i) => entry(`g${i + 1}`, { forward: [`Control+Alt+Shift+${L[i]}`, `Control+Alt+${L[i]}`, `Alt+${L[i]}`, `Control+${L[i]}`] }));
  raw.linked = lin; // 15 x 4 = 60 linked chords + 4 own = 64: the budget is full before the bindings
  const r = ok(raw);
  assert.equal(r.profile.linked?.reduce((n, e) => n + e.forward.length, 0), 60);
  assert.deepEqual(r.profile.bindings.activate[KEYS[0]], []); // activate comes last and found none left
  assert.equal(r.changed, true);
  (raw.linked as { forward: string[] }[])[14].forward = [];
  const r2 = ok(raw); // 56 linked + 4 own = 60: the activate chord fits
  assert.deepEqual(r2.profile.bindings.activate[KEYS[0]], ['F1']);
});

// ---- group A: zoom anchor per character, label outline, colour box ----
import { OUTLINE_DEFAULT, PLACEHOLDER_DEFAULT } from '../src/logic/limits.js';
const withTop = (o: Record<string, unknown>) => ({ ...v1(), ...o });
const withLabel = (o: Record<string, unknown>) => { const p = v1(); return { ...p, label: { ...p.label, ...o } }; };

test('absent zoomAnchors, outline and placeholder read as none and are not a change', () => {
  const r = ok(v1());
  assert.equal(r.changed, false);
  for (const k of ['zoomAnchors', 'placeholder']) assert.equal(Object.hasOwn(r.profile, k), false, k);
  for (const k of ['outlineColor', 'outlineWidth']) assert.equal(Object.hasOwn(r.profile.label, k), false, k);
  assert.deepEqual(r.profile, v1());
});
test('zoomAnchors keeps valid entries and drops bad keys and bad anchors', () => {
  const r = ok(withTop({ zoomAnchors: { [KEYS[0]]: 'tl', [KEYS[1]]: 'nope', 'login:1': 'c', bad: 'c' } }));
  assert.deepEqual(r.profile.zoomAnchors, { [KEYS[0]]: 'tl' }); assert.equal(r.changed, true);
  assert.equal(ok(withTop({ zoomAnchors: { [KEYS[0]]: 'br' } })).changed, false);
});
test('zoomAnchors caps at LIMITS.overlays and an empty record is not written', () => {
  const raw: Record<string, string> = {}; for (let i = 0; i < LIMITS.overlays + 3; i++) raw[i.toString(16).padStart(32, '0')] = 'c';
  const r = ok(withTop({ zoomAnchors: raw }));
  assert.equal(Object.keys(r.profile.zoomAnchors ?? {}).length, LIMITS.overlays); assert.equal(r.changed, true);
  const e = ok(withTop({ zoomAnchors: { bad: 'c' } }));
  assert.equal(Object.hasOwn(e.profile, 'zoomAnchors'), false); assert.equal(e.changed, true);
  const n = ok(withTop({ zoomAnchors: 5 }));
  assert.equal(Object.hasOwn(n.profile, 'zoomAnchors'), false); assert.equal(n.changed, true);
});
test('outline width clamps to 0..4 and rounds; width 0 drops both fields', () => {
  const w = (x: unknown) => ok(withLabel({ outlineWidth: x, outlineColor: '#112233' }));
  assert.equal(w(2).profile.label.outlineWidth, 2); assert.equal(w(2).profile.label.outlineColor, '#112233'); assert.equal(w(2).changed, false);
  assert.equal(w(9).profile.label.outlineWidth, 4); assert.equal(w(9).changed, true);
  assert.equal(w(2.6).profile.label.outlineWidth, 3); assert.equal(w(2.6).changed, true);
  for (const z of [0, -3, 0.2]) {
    const r = w(z); assert.equal(Object.hasOwn(r.profile.label, 'outlineWidth'), false); assert.equal(Object.hasOwn(r.profile.label, 'outlineColor'), false); assert.equal(r.changed, true);
  }
  const bad = w('x'); assert.equal(Object.hasOwn(bad.profile.label, 'outlineWidth'), false); assert.equal(bad.changed, true);
});
test('stored outline width 0 without a colour is dropped and marks the profile changed', () => {
  const r = ok(withLabel({ outlineWidth: 0 }));
  assert.equal(Object.hasOwn(r.profile.label, 'outlineWidth'), false); assert.equal(Object.hasOwn(r.profile.label, 'outlineColor'), false); assert.equal(r.changed, true);
});
test('outline colour: missing or invalid defaults to OUTLINE_DEFAULT when width > 0; colour without width is dropped', () => {
  assert.equal(OUTLINE_DEFAULT.color, '#000000');
  const m = ok(withLabel({ outlineWidth: 2 })); assert.equal(m.profile.label.outlineColor, OUTLINE_DEFAULT.color); assert.equal(m.changed, true);
  const b = ok(withLabel({ outlineWidth: 2, outlineColor: 'red' })); assert.equal(b.profile.label.outlineColor, OUTLINE_DEFAULT.color); assert.equal(b.changed, true);
  const c = ok(withLabel({ outlineColor: '#112233' })); assert.equal(Object.hasOwn(c.profile.label, 'outlineColor'), false); assert.equal(c.changed, true);
});
test('placeholder validates colours and keys and caps chars', () => {
  assert.equal(PLACEHOLDER_DEFAULT.color, '#0b0f16');
  const r = ok(withTop({ placeholder: { all: true, color: '#112233', chars: { [KEYS[0]]: '#445566', [KEYS[1]]: 'red', 'login:1': '#445566', bad: '#445566' } } }));
  assert.deepEqual(r.profile.placeholder, { all: true, color: '#112233', chars: { [KEYS[0]]: '#445566' } }); assert.equal(r.changed, true);
  const bc = ok(withTop({ placeholder: { all: true, color: 'nope', chars: {} } }));
  assert.deepEqual(bc.profile.placeholder, { all: true, color: PLACEHOLDER_DEFAULT.color, chars: {} }); assert.equal(bc.changed, true);
  assert.equal(ok(withTop({ placeholder: { all: false, color: '#112233', chars: { [KEYS[0]]: '#445566' } } })).changed, false);
  const raw: Record<string, string> = {}; for (let i = 0; i < LIMITS.overlays + 3; i++) raw[i.toString(16).padStart(32, '0')] = '#445566';
  assert.equal(Object.keys(ok(withTop({ placeholder: { all: false, color: '#112233', chars: raw } })).profile.placeholder?.chars ?? {}).length, LIMITS.overlays);
  const nb = ok(withTop({ placeholder: { all: 'yes', color: '#112233', chars: {} } }));
  assert.equal(nb.profile.placeholder?.all, false); assert.equal(nb.changed, true);
});
test('a placeholder equal to the default is not written', () => {
  const r = ok(withTop({ placeholder: { all: false, color: PLACEHOLDER_DEFAULT.color, chars: {} } }));
  assert.equal(Object.hasOwn(r.profile, 'placeholder'), false); assert.equal(r.changed, true);
  assert.equal(Object.hasOwn(ok(withTop({ placeholder: 'x' })).profile, 'placeholder'), false);
});

// ---- regions (row 40) ----
const reg = (id: string, o: Record<string, unknown> = {}) => ({ id, name: `Region ${id}`, rect: { x: 100, y: 50, width: 800, height: 450 }, ...o });
test('a profile without regions reads as none, is not a change, and stays without the keys', () => {
  const r = ok(v1());
  assert.equal(r.changed, false);
  assert.equal('regions' in r.profile, false);
  assert.equal('regionOf' in r.profile, false);
  assert.equal('regions' in defaultProfile('p1', 'D'), false);
});
test('regions and regionOf round-trip unchanged; the 0.1.0 shape (no keys) is untouched', () => {
  const p = { ...v1(), regions: [reg('r1'), reg('r2')], regionOf: { [KEYS[0]]: 'r1', 'login:2': 'r2' } };
  const r = ok(JSON.parse(JSON.stringify(p)));
  assert.equal(r.changed, false);
  assert.deepEqual(r.profile, p);
});
test('an empty regions list or empty regionOf is a change and is not kept', () => {
  for (const extra of [{ regions: [] }, { regionOf: {} }]) {
    const r = ok({ ...v1(), ...extra });
    assert.equal(r.changed, true);
    assert.equal('regions' in r.profile, false);
    assert.equal('regionOf' in r.profile, false);
  }
});
test('bad rects are dropped with a change: non-finite, non-positive size, wrong type, huge', () => {
  const bad = [{ x: NaN, y: 0, width: 10, height: 10 }, { x: 0, y: 0, width: Infinity, height: 10 }, { x: 0, y: 0, width: 0, height: 10 }, { x: 0, y: 0, width: 10, height: -5 },
    { x: 0, y: 0, width: 10 }, { x: '0', y: 0, width: 10, height: 10 }, null, 5, { x: 0, y: 0, width: 99999, height: 10 }, { x: 1e9, y: 0, width: 10, height: 10 }];
  bad.forEach((rect, i) => {
    const r = ok({ ...v1(), regions: [reg('rb', { rect }), reg('rg')] , regionOf: { [KEYS[0]]: 'rb', [KEYS[1]]: 'rg' } });
    assert.equal(r.changed, true, `case ${i}`);
    assert.deepEqual(r.profile.regions?.map((x) => x.id), ['rg'], `case ${i}`);
    assert.deepEqual(r.profile.regionOf, { [KEYS[1]]: 'rg' }, `case ${i}`);
  });
});
test('the region cap is one constant (8) and extra regions are dropped', () => {
  assert.equal(LIMITS.regions, 8);
  const many = Array.from({ length: LIMITS.regions + 2 }, (_, i) => reg(`r${i}`));
  const r = ok({ ...v1(), regions: many });
  assert.equal(r.changed, true);
  assert.equal(r.profile.regions?.length, LIMITS.regions);
});
test('regions: duplicate or bad ids, junk entries and unknown fields are dropped; names are clipped', () => {
  const r = ok({ ...v1(), regions: [reg('r1', { name: 'x'.repeat(99) }), reg('r1'), reg('bad id'), 7, reg('r2', { extra: 1 })] });
  assert.equal(r.changed, true);
  assert.deepEqual(r.profile.regions?.map((x) => x.id), ['r1', 'r2']);
  assert.equal(r.profile.regions?.[0].name.length, LIMITS.nameChars);
  assert.deepEqual(Object.keys(r.profile.regions?.[1] ?? {}), ['id', 'name', 'rect']);
});
test('regionOf: keys must be overlay keys and values known region ids', () => {
  const r = ok({ ...v1(), regions: [reg('r1')], regionOf: { [KEYS[0]]: 'r1', [KEYS[1]]: 'nope', zz: 'r1', 'login:1': 'r1', [KEYS[2]]: 5 } });
  assert.equal(r.changed, true);
  assert.deepEqual(r.profile.regionOf, { [KEYS[0]]: 'r1', 'login:1': 'r1' });
  const none = ok({ ...v1(), regionOf: { [KEYS[0]]: 'r1' } }); // no regions: nothing to point at
  assert.equal(none.changed, true);
  assert.equal('regionOf' in none.profile, false);
});

test('a region rect with extra keys is a change and the extra keys are dropped', () => {
  const p = { ...v1(), regions: [reg('r1', { rect: { x: 100, y: 50, width: 800, height: 450, extra: 1 } })] };
  const r = ok(JSON.parse(JSON.stringify(p)));
  assert.equal(r.changed, true);
  assert.deepEqual(r.profile.regions?.[0].rect, { x: 100, y: 50, width: 800, height: 450 });
});

// ---- row 73: hotkeyTrigger and the Undo hotkey (absent = press / none; the 0.1.0 shape reads and saves unchanged) ----------------------------------------------
test('hotkeyTrigger: absent reads as press and is not a change; release is kept; anything else is dropped and marked', () => {
  const r = ok(v1()); assert.equal('hotkeyTrigger' in r.profile, false); assert.equal(r.changed, false);
  const q = v1() as unknown as Record<string, unknown>; q.hotkeyTrigger = 'release';
  const k = ok(q); assert.equal(k.profile.hotkeyTrigger, 'release'); assert.equal(k.changed, false);
  for (const bad of ['press', 'RELEASE', true, 1, null, {}]) {
    const b = v1() as unknown as Record<string, unknown>; b.hotkeyTrigger = bad;
    const x = ok(b); assert.equal('hotkeyTrigger' in x.profile, false, String(bad)); assert.equal(x.changed, true, String(bad));
  }
});

test('bindings.undo: absent is none and no change; chords are kept and validated; an empty list is a change and is not written', () => {
  assert.equal('undo' in defaultProfile('p1', 'Default').bindings, false);
  const r = ok(v1()); assert.equal('undo' in r.profile.bindings, false); assert.equal(r.changed, false);
  const q = v1() as unknown as { bindings: Record<string, unknown> }; q.bindings.undo = ['F9', 'F9', '', 5];
  const k = ok(q); assert.deepEqual(k.profile.bindings.undo, ['F9']); assert.equal(k.changed, true);
  const e = v1() as unknown as { bindings: Record<string, unknown> }; e.bindings.undo = [];
  const z = ok(e); assert.equal('undo' in z.profile.bindings, false); assert.equal(z.changed, true);
  const g = v1() as unknown as { bindings: Record<string, unknown> }; g.bindings.undo = ['Control+F11'];
  assert.deepEqual(ok(g).profile.bindings.undo, ['Control+F11']);
});

test('other (previews of other programs): absent is off and no change; only { show: true } is kept; anything else is dropped and is a change', () => {
  assert.equal('other' in defaultProfile('p1', 'Default'), false);
  const r = ok(v1()); assert.equal('other' in r.profile, false); assert.equal(r.changed, false);
  const on = v1() as unknown as Record<string, unknown>; on.other = { show: true };
  const a = ok(on); assert.deepEqual(a.profile.other, { show: true }); assert.equal(a.changed, false);
  for (const bad of [{ show: false }, { show: 1 }, { show: true, x: 1 }, {}, true, 'on', null, []]) {
    const b = v1() as unknown as Record<string, unknown>; b.other = bad;
    const x = ok(b); assert.equal('other' in x.profile, false, JSON.stringify(bad)); assert.equal(x.changed, true, JSON.stringify(bad));
  }
});
