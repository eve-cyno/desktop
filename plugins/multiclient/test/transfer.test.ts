import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanText, exportDoc, importDoc, FORMAT, VERSION, MAX_DOC_BYTES } from '../src/logic/transfer.js';
import { defaultProfile } from '../src/logic/profile.js';
import { K } from '../src/logic/storekeys.js';
import { LIMITS } from '../src/logic/limits.js';
import type { Profile, Rect } from '../src/logic/types.js';
import { v1, KEYS, hex } from './fixtures.js';

const ctx = (o: Partial<Parameters<typeof importDoc>[1]> = {}) => ({ takenProfileIds: [] as string[], takenProfileNames: [] as string[], localNames: {} as Record<string, string>, ...o });
const R: Rect = { x: 10, y: 20, width: 300, height: 200 };
const doc = (o: Record<string, unknown> = {}) => JSON.stringify({ format: FORMAT, version: VERSION, profiles: [v1()], layouts: {}, names: {}, ...o });
const ok = (r: ReturnType<typeof importDoc>) => { assert.equal(r.ok, true); return r as Extract<ReturnType<typeof importDoc>, { ok: true }>; };
const err = (r: ReturnType<typeof importDoc>) => { assert.equal(r.ok, false); return (r as { ok: false; error: string }).error; };

test('round trip keeps profiles, groups and layouts', () => {
  const p = v1();
  const layouts = { [K.layout(p.id, 'flat')]: { [KEYS[0]]: R, 'login:2': R }, [K.layout(p.id, KEYS[1])]: { [KEYS[0]]: R } };
  const text = exportDoc({ profiles: [p], layouts, names: { [KEYS[0]]: 'Alpha' } });
  const parsed = JSON.parse(text);
  assert.deepEqual(Object.keys(parsed), ['format', 'version', 'profiles', 'layouts', 'names']);
  const r = ok(importDoc(text, ctx()));
  assert.equal(r.profiles.length, 1);
  assert.deepEqual({ ...r.profiles[0], id: 'x' }, { ...p, id: 'x' });
  assert.equal(r.dropped, 0);
  assert.equal(r.remapped, 0);
  const nid = r.profiles[0].id;
  assert.deepEqual(r.layouts, { [K.layout(nid, 'flat')]: { [KEYS[0]]: R, 'login:2': R }, [K.layout(nid, KEYS[1])]: { [KEYS[0]]: R } });
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r);
});

test('exportDoc never writes fields outside the format', () => {
  const p = { ...v1(), evil: 1 } as unknown as Profile;
  const text = exportDoc({ profiles: [p], layouts: { [K.layout('p1abc', 'flat')]: { [KEYS[0]]: { ...R, extra: 1 } as Rect }, 'junk': { a: R } }, names: { [KEYS[0]]: 'A', bad: 'B' } });
  const d = JSON.parse(text);
  assert.equal('evil' in d.profiles[0], false);
  assert.deepEqual(Object.keys(d.layouts), [K.layout('p1abc', 'flat')]);
  assert.deepEqual(d.layouts[K.layout('p1abc', 'flat')][KEYS[0]], R);
  assert.deepEqual(Object.keys(d.names), [KEYS[0]]);
});

test('refuses another format, a newer version, not-JSON and over 1 MiB', () => {
  assert.equal(err(importDoc('nope', ctx())), 'not_json');
  assert.equal(err(importDoc('', ctx())), 'not_json');
  assert.equal(err(importDoc(JSON.stringify({ format: 'x', version: 1, profiles: [], layouts: {}, names: {} }), ctx())), 'wrong_format');
  assert.equal(err(importDoc('[]', ctx())), 'wrong_format');
  assert.equal(err(importDoc('null', ctx())), 'wrong_format');
  assert.equal(err(importDoc(doc({ version: 2 }), ctx())), 'newer_version');
  assert.equal(err(importDoc(doc({ version: 'x' }), ctx())), 'wrong_format');
  assert.equal(err(importDoc(doc({ version: 0 }), ctx())), 'wrong_format');
  assert.equal(err(importDoc(doc({ profiles: {} }), ctx())), 'wrong_format');
  assert.equal(err(importDoc(doc({ layouts: [] }), ctx())), 'wrong_format');
  assert.equal(err(importDoc(doc({ names: null }), ctx())), 'wrong_format');
  assert.equal(err(importDoc('x'.repeat(MAX_DOC_BYTES + 1), ctx())), 'too_large');
  assert.equal(err(importDoc('é'.repeat(MAX_DOC_BYTES / 2 + 1), ctx())), 'too_large'); // bytes, not characters
});

test('the 1 MiB boundary is inclusive', () => {
  const base = doc({ names: {} });
  const pad = MAX_DOC_BYTES - Buffer.byteLength(base) - 1;
  const exact = base + ' '.repeat(pad + 1);
  assert.equal(Buffer.byteLength(exact), MAX_DOC_BYTES);
  ok(importDoc(exact, ctx()));
  assert.equal(err(importDoc(exact + ' ', ctx())), 'too_large');
});

test('deeply nested JSON does not crash', () => {
  const e = err(importDoc('['.repeat(60000), ctx()));
  assert.ok(e === 'not_json' || e === 'wrong_format');
  const e2 = err(importDoc('['.repeat(30000) + ']'.repeat(30000), ctx()));
  assert.ok(e2 === 'not_json' || e2 === 'wrong_format');
});

test('drops unknown fields and clamps sizes', () => {
  const p = { ...v1(), evil: 'x', size: { width: 99999, height: 1, extra: 1 } } as Record<string, unknown>;
  const r = ok(importDoc(doc({ profiles: [p] }), ctx()));
  const out = r.profiles[0];
  assert.equal('evil' in out, false);
  assert.deepEqual(out.size, { width: LIMITS.sizeMax.width, height: LIMITS.sizeMin.height });
});

test('drops invalid keys and counts them', () => {
  const p = v1() as unknown as Record<string, any>;
  p.sizes = { [KEYS[0]]: { width: 300, height: 200 }, 'zzz': { width: 300, height: 200 }, login: { width: 300, height: 200 } };
  p.highlight.perChar = { [KEYS[0]]: '#ff0000', nope: '#00ff00' };
  p.hide.chars = [KEYS[1], 'bad', 5];
  p.groups[0].members = [KEYS[0], 'bad'];
  p.bindings.activate = { [KEYS[0]]: ['F1'], bad: ['F2'] };
  const layouts = {
    [K.layout('p1abc', 'flat')]: { [KEYS[0]]: R, bad: R, 'login:99': R },
    'layout:p1abc:zz': { [KEYS[0]]: R },
    'garbage': { [KEYS[0]]: R },
  };
  const r = ok(importDoc(doc({ profiles: [p], layouts }), ctx()));
  const out = r.profiles[0];
  assert.deepEqual(Object.keys(out.sizes).sort(), [KEYS[0], 'login'].sort());
  assert.deepEqual(Object.keys(out.highlight.perChar), [KEYS[0]]);
  assert.deepEqual(out.hide.chars, [KEYS[1]]);
  assert.deepEqual(out.groups[0].members, [KEYS[0]]);
  assert.deepEqual(Object.keys(out.bindings.activate), [KEYS[0]]);
  assert.deepEqual(Object.keys(r.layouts[K.layout(out.id, 'flat')]), [KEYS[0]]);
  assert.equal(Object.keys(r.layouts).length, 1);
  assert.equal(r.dropped, 1 + 1 + 2 + 1 + 1 + 2 + 2);
});

test('unknown but valid keys are kept', () => {
  const r = ok(importDoc(doc(), ctx({ localNames: { [KEYS[5]]: 'Other' } })));
  assert.ok(Object.hasOwn(r.profiles[0].sizes, KEYS[0]));
  assert.equal(r.remapped, 0);
});

test('remaps a key from another install by character name', () => {
  const foreign = hex('a'), local = hex('b');
  const p = v1();
  p.sizes = { [foreign]: { width: 300, height: 200 } };
  p.highlight.perChar = { [foreign]: '#ff0000' };
  p.hide.chars = [foreign];
  p.groups[0].members = [foreign, KEYS[1]];
  p.bindings.activate = { [foreign]: ['F1'] };
  const layouts = { [K.layout(p.id, foreign)]: { [foreign]: R }, [K.layout(p.id, 'flat')]: { [foreign]: R } };
  const r = ok(importDoc(doc({ profiles: [p], layouts, names: { [foreign]: 'Pilot One' } }), ctx({ localNames: { [local]: 'Pilot One' } })));
  const out = r.profiles[0];
  assert.deepEqual(Object.keys(out.sizes), [local]);
  assert.deepEqual(Object.keys(out.highlight.perChar), [local]);
  assert.deepEqual(out.hide.chars, [local]);
  assert.deepEqual(out.groups[0].members, [local, KEYS[1]]);
  assert.deepEqual(Object.keys(out.bindings.activate), [local]);
  assert.deepEqual(Object.keys(r.layouts).sort(), [K.layout(out.id, local), K.layout(out.id, 'flat')].sort());
  assert.deepEqual(r.layouts[K.layout(out.id, 'flat')], { [local]: R });
  assert.equal(r.remapped, 1); // one file key, however often it appears
  assert.equal(r.dropped, 0);
});

test('a local key present in the file is not rewritten by name', () => {
  const k = KEYS[0];
  const p = v1(); p.sizes = { [k]: { width: 300, height: 200 } };
  const r = ok(importDoc(doc({ profiles: [p], names: { [k]: 'Same' } }), ctx({ localNames: { [k]: 'Same', [KEYS[9]]: 'Same' } })));
  assert.deepEqual(Object.keys(r.profiles[0].sizes), [k]);
  assert.equal(r.remapped, 0);
});

test('two file keys mapping to one local character: first wins, the other is dropped', () => {
  const a = hex('a'), b = hex('b'), local = hex('c');
  const p = v1();
  p.sizes = { [a]: { width: 300, height: 200 }, [b]: { width: 400, height: 250 } };
  p.hide.chars = [a, b];
  const r = ok(importDoc(doc({ profiles: [p], names: { [a]: 'Same', [b]: 'Same' } }), ctx({ localNames: { [local]: 'Same' } })));
  assert.deepEqual(r.profiles[0].sizes, { [local]: { width: 300, height: 200 } });
  assert.deepEqual(r.profiles[0].hide.chars, [local]);
  assert.equal(r.dropped, 2);
});

test('imported profiles get fresh ids and unique names', () => {
  const a = { ...v1(), id: 'p1', name: 'Main' };
  const b = { ...v1(), id: 'p2', name: 'main' };
  const c = { ...v1(), id: 'p3', name: 'Main' };
  const layouts = { [K.layout('p1', 'flat')]: { [KEYS[0]]: R } };
  const r = ok(importDoc(doc({ profiles: [a, b, c], layouts }), ctx({ takenProfileIds: ['p1'], takenProfileNames: ['MAIN'] })));
  assert.equal(r.profiles.length, 3);
  const ids = r.profiles.map((p) => p.id);
  assert.equal(new Set([...ids, 'p1']).size, 4);
  assert.ok(!ids.includes('p1') && !ids.includes('p2') && !ids.includes('p3'));
  assert.deepEqual(r.profiles.map((p) => p.name), ['Main (2)', 'main (3)', 'Main (4)']);
  assert.deepEqual(Object.keys(r.layouts), [K.layout(ids[0], 'flat')]);
});

test('long names keep within the limit when suffixed', () => {
  const name = 'N'.repeat(LIMITS.nameChars);
  const r = ok(importDoc(doc({ profiles: [{ ...v1(), name }, { ...v1(), id: 'p9', name }] }), ctx()));
  assert.equal(r.profiles[0].name, name);
  assert.equal(r.profiles[1].name.length, LIMITS.nameChars);
  assert.ok(r.profiles[1].name.endsWith(' (2)'));
});

test('a file with no profiles is empty', () => {
  assert.equal(err(importDoc(doc({ profiles: [] }), ctx())), 'empty');
  assert.equal(err(importDoc(doc({ profiles: [{ v: 1, id: 'p1', name: 'x' }, 5, null] }), ctx())), 'empty');
});

test('a profile missing any top-level part is dropped and counted', () => {
  const keys = Object.keys(v1()).filter((k) => k !== 'look'); // look is never required (added later; see the look import test)
  for (const k of keys) {
    const p = v1() as unknown as Record<string, unknown>;
    delete p[k];
    const r = importDoc(doc({ profiles: [p, { ...v1(), id: 'p2' }] }), ctx());
    assert.equal(ok(r).profiles.length, 1, k);
    assert.equal(ok(r).dropped, 1, k);
  }
  const wrong = { ...v1(), opacity: '1' };
  assert.equal(err(importDoc(doc({ profiles: [wrong] }), ctx())), 'empty');
  assert.equal(err(importDoc(doc({ profiles: [{ ...v1(), groups: {} }] }), ctx())), 'empty');
  assert.equal(err(importDoc(doc({ profiles: [{ ...v1(), v: 2 }] }), ctx())), 'empty');
});

test('profile count is capped', () => {
  const profiles = Array.from({ length: 20 }, (_, i) => ({ ...defaultProfile(`q${i}`, `P${i}`) }));
  const r = ok(importDoc(doc({ profiles }), ctx()));
  assert.equal(r.profiles.length, LIMITS.profiles);
  assert.equal(r.dropped, 4);
});

test('a layout of a dropped profile is dropped', () => {
  const bad = { ...v1(), id: 'pbad' } as Record<string, unknown>; delete bad.bindings;
  const layouts = { [K.layout('pbad', 'flat')]: { [KEYS[0]]: R }, [K.layout('p1abc', 'flat')]: { [KEYS[0]]: R }, [K.layout('pnone', 'flat')]: { [KEYS[0]]: R } };
  const r = ok(importDoc(doc({ profiles: [bad, v1()], layouts }), ctx()));
  assert.equal(Object.keys(r.layouts).length, 1);
  assert.equal(r.dropped, 3);
});

test('hostile rects: huge numbers, NaN, null, strings, out of range', () => {
  const lay = (rects: unknown) => ({ [K.layout('p1abc', 'flat')]: rects });
  const bad = [
    { x: 1e9, y: 0, width: 100, height: 100 }, { x: 0, y: -1e9, width: 100, height: 100 },
    { x: 0, y: 0, width: 9000, height: 100 }, { x: 0, y: 0, width: 100, height: 0 }, { x: 0, y: 0, width: 0.5, height: 100 },
    { x: null, y: 0, width: 100, height: 100 }, { x: '1', y: 0, width: 100, height: 100 }, { y: 0, width: 100, height: 100 },
    null, 5, [], 'x',
  ];
  const rects: Record<string, unknown> = {};
  bad.forEach((b, i) => { rects[hex('a') .slice(0, 31) + i.toString(16)] = b; });
  rects[KEYS[0]] = { x: 1.6, y: -2.4, width: 100.5, height: 50.4, extra: 1 };
  const r = ok(importDoc(doc({ layouts: lay(rects) }), ctx()));
  assert.deepEqual(Object.values(r.layouts)[0], { [KEYS[0]]: { x: 2, y: -2, width: 101, height: 50 } });
  assert.equal(r.dropped, bad.length);
  // NaN cannot appear in JSON text, but 1e999 parses to Infinity
  const inf = '{"format":"' + FORMAT + '","version":1,"profiles":[' + JSON.stringify(v1()) + '],"layouts":{"' + K.layout('p1abc', 'flat') + '":{"' + KEYS[0] + '":{"x":1e999,"y":0,"width":10,"height":10}}},"names":{}}';
  const r2 = ok(importDoc(inf, ctx()));
  assert.deepEqual(r2.layouts, {});
  assert.equal(r2.dropped, 2);
});

test('rect counts per layout and in total are capped', () => {
  const real: Record<string, Rect> = {};
  for (let i = 0; i < LIMITS.overlays + 10; i++) real[i.toString(16).padStart(32, '0')] = R;
  const r = ok(importDoc(doc({ layouts: { [K.layout('p1abc', 'flat')]: real } }), ctx()));
  assert.equal(Object.keys(Object.values(r.layouts)[0]).length, LIMITS.overlays);
  assert.equal(r.dropped, 10);
});

test('prototype pollution keys never become own keys or pollute', () => {
  const text = `{"format":"${FORMAT}","version":1,"__proto__":{"polluted":1},"names":{"__proto__":"x","constructor":"y"},"layouts":{"__proto__":{"a":1},"layout:p1abc:flat":{"__proto__":{"x":1,"y":1,"width":5,"height":5},"constructor":{"x":1,"y":1,"width":5,"height":5},"${KEYS[0]}":{"x":1,"y":1,"width":5,"height":5,"__proto__":{"z":1}}}},"profiles":[${JSON.stringify(v1()).replace('"sizes":{', '"sizes":{"__proto__":{"width":300,"height":200},"constructor":{"width":300,"height":200},"prototype":{"width":300,"height":200},')}]}`;
  const r = ok(importDoc(text, ctx()));
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  const out = r.profiles[0];
  for (const o of [out.sizes, ...Object.values(r.layouts)]) {
    for (const k of ['__proto__', 'constructor', 'prototype']) assert.equal(Object.hasOwn(o, k), false, k);
    assert.equal(Object.getPrototypeOf(o), Object.prototype);
  }
  assert.deepEqual(Object.keys(Object.values(r.layouts)[0]), [KEYS[0]]);
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r);
});

test('names with bidi, zero-width or control characters, or bad length, are dropped and never remap', () => {
  const f = hex('a'), l = hex('b');
  for (const name of ['Pi‮lot', 'Pi​lot', 'Pi\u0000lot', 'Pilot⁦', '', 'x'.repeat(41), 5, null]) {
    const p = v1(); p.sizes = { [f]: { width: 300, height: 200 } };
    const r = ok(importDoc(doc({ profiles: [p], names: { [f]: name, 'bad key': 'Fine' } }), ctx({ localNames: { [l]: typeof name === 'string' ? name : 'Pilot' } })));
    assert.deepEqual(Object.keys(r.profiles[0].sizes), [f], String(name));
    assert.equal(r.remapped, 0);
    assert.equal(r.dropped, 2);
  }
});

test('character names never appear in the result or in thrown text', () => {
  const f = hex('a'), l = hex('b');
  const p = v1(); p.sizes = { [f]: { width: 300, height: 200 } };
  const r = ok(importDoc(doc({ profiles: [p], names: { [f]: 'SecretPilot' } }), ctx({ localNames: { [l]: 'SecretPilot' } })));
  assert.equal(JSON.stringify(r).includes('SecretPilot'), false);
});

test('import does not mutate its context', () => {
  const c = ctx({ takenProfileIds: ['p1'], takenProfileNames: ['Main'] });
  ok(importDoc(doc(), c));
  assert.deepEqual(c.takenProfileIds, ['p1']);
  assert.deepEqual(c.takenProfileNames, ['Main']);
});

// ---- more cases ----
import { exportDocWithReport } from '../src/logic/transfer.js';

const hx = (i: number): string => i.toString(16).padStart(32, '0');
const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

test('import and export work without Buffer or process (sandboxed renderer)', () => {
  const g = globalThis as Record<string, unknown>;
  const saved = { Buffer: g.Buffer, process: g.process };
  const text = exportDoc({ profiles: [v1()], layouts: { [K.layout('p1abc', 'flat')]: { [KEYS[0]]: R } }, names: {} });
  const big = 'é'.repeat(MAX_DOC_BYTES / 2 + 1);
  delete g.Buffer; delete g.process;
  let r1, r2, r3, r4, e: unknown;
  try {
    r1 = importDoc(text, ctx());
    r2 = importDoc(big, ctx());
    r3 = exportDocWithReport({ profiles: [v1()], layouts: {}, names: {} });
    r4 = importDoc(r3.text, ctx());
  } catch (x) { e = x; } finally { g.Buffer = saved.Buffer; g.process = saved.process; }
  assert.equal(e, undefined);
  assert.equal(ok(r1!).profiles.length, 1);
  assert.equal(err(r2!), 'too_large');
  assert.equal(ok(r4!).dropped, 0);
});

test('UTF-8 byte count: astral 4, lone surrogate 3', () => {
  assert.equal(err(importDoc('\u{1F600}'.repeat(MAX_DOC_BYTES / 4 + 1), ctx())), 'too_large');
  assert.equal(err(importDoc('\u{1F600}'.repeat(MAX_DOC_BYTES / 4), ctx())), 'not_json');
  assert.equal(err(importDoc('\ud800'.repeat(Math.floor(MAX_DOC_BYTES / 3) + 1), ctx())), 'too_large');
  assert.equal(err(importDoc('\ud800'.repeat(Math.floor(MAX_DOC_BYTES / 3)), ctx())), 'not_json');
});

function perActiveState(profileCount: number, chars: number): { profiles: Profile[]; layouts: Record<string, Record<string, Rect>>; names: Record<string, string> } {
  const profiles: Profile[] = []; const layouts: Record<string, Record<string, Rect>> = {}; const names: Record<string, string> = {};
  const keys = Array.from({ length: chars }, (_, i) => hx(i + 1));
  keys.forEach((k, i) => { names[k] = `Pilot ${i}`; });
  for (let n = 0; n < profileCount; n++) {
    const p = defaultProfile(`pp${n}`, `Profile ${n}`); p.layoutMode = 'perActive'; profiles.push(p);
    const rects: Record<string, Rect> = {};
    keys.forEach((k, i) => { rects[k] = { x: -1920 + i * 7, y: 1080 + i, width: 320, height: 180 }; });
    layouts[K.layout(p.id, 'flat')] = rects;
    for (const k of keys) layouts[K.layout(p.id, k)] = rects;
  }
  return { profiles, layouts, names };
}

test('12 perActive profiles x 21 characters round-trips with nothing dropped', () => {
  const st = perActiveState(12, 21);
  const rep = exportDocWithReport(st);
  assert.deepEqual(rep.omitted, { profiles: 0, layouts: 0, capped: 0 });
  assert.ok(Buffer.byteLength(rep.text) <= MAX_DOC_BYTES);
  const r = ok(importDoc(rep.text, ctx()));
  assert.equal(r.dropped, 0);
  assert.equal(r.profiles.length, 12);
  assert.equal(Object.keys(r.layouts).length, 12 * 22);
  assert.equal(exportDoc(st), rep.text);
});

test('an over-limit state reports what it cut and still imports cleanly', () => {
  const st = perActiveState(16, 64);
  const rep = exportDocWithReport(st);
  assert.ok(rep.omitted.layouts > 0 || rep.omitted.profiles > 0);
  assert.ok(Buffer.byteLength(rep.text) <= MAX_DOC_BYTES);
  const r = ok(importDoc(rep.text, ctx()));
  assert.equal(r.dropped, 0);
  // whole layouts of the last profiles go first: the first profile keeps all of its layouts
  const first = r.profiles[0];
  assert.equal(Object.keys(r.layouts).filter((k) => k.startsWith(`layout:${first.id}:`)).length, 65);
  const exportedLayouts = Object.keys(r.layouts).length;
  assert.equal(exportedLayouts + rep.omitted.layouts, 16 * 65);
});

test('profiles are cut only after every per-active layout is gone', () => {
  const st = perActiveState(16, 64);
  // huge profiles that cannot fit: pad names in group member lists
  for (const p of st.profiles) p.groups = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => ({ id: `g${i}`, name: 'G'.repeat(40), members: Array.from({ length: 64 }, (_, j) => hx(j + 1)), forward: ['Ctrl+Alt+F1'], backward: ['Ctrl+Alt+F2'], includeLogin: false }));
  const rep = exportDocWithReport(st);
  const r = ok(importDoc(rep.text, ctx()));
  assert.equal(r.dropped, 0);
  assert.equal(r.profiles.length + rep.omitted.profiles, 16);
});

test('exportDoc keeps only layouts of exported profiles, referenced names and non-empty layouts', () => {
  const p = v1();
  const text = exportDoc({
    profiles: [p],
    layouts: { [K.layout(p.id, 'flat')]: { [KEYS[0]]: R }, [K.layout('pother', 'flat')]: { [KEYS[0]]: R }, [K.layout(p.id, KEYS[1])]: {} },
    names: { [KEYS[0]]: 'Used', [hex('f')]: 'Unused' },
  });
  const d = JSON.parse(text);
  assert.deepEqual(Object.keys(d.layouts), [K.layout(p.id, 'flat')]);
  assert.deepEqual(Object.keys(d.names), [KEYS[0]]);
});

test('hide.chars with tens of thousands of entries is cheap and capped', () => {
  const p = v1() as unknown as Record<string, any>;
  p.hide.chars = Array.from({ length: 12000 }, (_, i) => hx(i + 1));
  p.groups[0].members = Array.from({ length: 12000 }, (_, i) => hx(i + 1));
  const t0 = Date.now();
  const r = ok(importDoc(doc({ profiles: [p] }), ctx()));
  assert.ok(Date.now() - t0 < 1500);
  assert.equal(r.profiles[0].hide.chars.length, LIMITS.overlays);
  assert.equal(r.profiles[0].groups[0].members.length, LIMITS.members);
  assert.ok(r.dropped >= 2 * (12000 - LIMITS.members));
});

test('an empty layout does not reserve its remapped scope', () => {
  const a = hex('a'), b = hex('b'), local = hex('c');
  const p = v1();
  const layouts = { [K.layout(p.id, a)]: {}, [K.layout(p.id, b)]: { [KEYS[0]]: R } };
  const r = ok(importDoc(doc({ profiles: [p], layouts, names: { [a]: 'Same', [b]: 'Same' } }), ctx({ localNames: { [local]: 'Same' } })));
  assert.deepEqual(Object.keys(r.layouts), [K.layout(r.profiles[0].id, local)]);
  assert.deepEqual(Object.values(r.layouts)[0], { [KEYS[0]]: R });
});

test('the exact local key wins over a name remap, whatever the file order', () => {
  const f = hex('a'), l = hex('c');
  for (const order of [[f, l], [l, f]]) {
    const p = v1();
    p.sizes = {}; p.hide.chars = order; p.highlight.perChar = {};
    for (const k of order) { p.sizes[k] = { width: k === l ? 400 : 300, height: 200 }; p.highlight.perChar[k] = k === l ? '#112233' : '#445566'; }
    const lay: Record<string, Record<string, Rect>> = {};
    for (const k of order) lay[K.layout(p.id, k)] = { [KEYS[0]]: k === l ? R : { ...R, x: 99 } };
    const r = ok(importDoc(doc({ profiles: [p], layouts: lay, names: { [f]: 'Same' } }), ctx({ localNames: { [l]: 'Same' } })));
    const out = r.profiles[0];
    assert.deepEqual(out.sizes, { [l]: { width: 400, height: 200 } });
    assert.deepEqual(out.highlight.perChar, { [l]: '#112233' });
    assert.deepEqual(out.hide.chars, [l]);
    assert.deepEqual(Object.values(r.layouts), [{ [KEYS[0]]: R }]);
    assert.equal(r.remapped, 0);
  }
});

test('names never end in a lone surrogate and lone surrogates are stripped', () => {
  const p1 = { ...v1(), name: 'x'.repeat(39) + '\u{1F600}' + 'tail' };
  const p2 = { ...v1(), id: 'p2', name: 'ab\ud800cd' };
  const p3 = { ...v1(), id: 'p3', name: 'x'.repeat(39) + '\u{1F600}' };
  const r = ok(importDoc(doc({ profiles: [p1, p2, p3] }), ctx()));
  for (const p of r.profiles) { assert.equal(lone.test(p.name), false); assert.ok(p.name.length <= LIMITS.nameChars); }
  assert.equal(r.profiles[1].name, 'abcd');
  const f = hex('a'), l = hex('b');
  const q = v1(); q.sizes = { [f]: { width: 300, height: 200 } };
  const r2 = ok(importDoc(doc({ profiles: [q], names: { [f]: 'Pi\ud800lot' } }), ctx({ localNames: { [l]: 'Pi\ud800lot' } })));
  assert.equal(r2.remapped, 0);
});

test('group names and label font lose bidi, zero-width and control characters', () => {
  const p = v1() as unknown as Record<string, any>;
  p.groups[0].name = 'Min‮ers​\u0007';
  p.label.font = 'Sans⁦‍serif';
  const r = ok(importDoc(doc({ profiles: [p] }), ctx()));
  assert.equal(r.profiles[0].groups[0].name, 'Miners');
  assert.equal(r.profiles[0].label.font, 'Sansserif');
});

test('the profile cap includes the profiles the user already has', () => {
  const profiles = [1, 2, 3].map((i) => ({ ...v1(), id: `q${i}`, name: `N${i}` }));
  const taken = Array.from({ length: LIMITS.profiles - 1 }, (_, i) => `t${i}`);
  const r = ok(importDoc(doc({ profiles }), ctx({ takenProfileIds: taken })));
  assert.equal(r.profiles.length, 1);
  assert.equal(r.dropped, 2);
  assert.equal(err(importDoc(doc({ profiles }), ctx({ takenProfileIds: [...taken, 'last'] }))), 'empty');
});

test('a profile with an invalid id is dropped and counted', () => {
  const bad = { ...v1(), id: 'bad id!' };
  const r = ok(importDoc(doc({ profiles: [bad, { ...v1(), id: 'p2' }], layouts: { 'layout:bad id!:flat': { [KEYS[0]]: R } } }), ctx()));
  assert.equal(r.profiles.length, 1);
  assert.equal(r.dropped, 2);
});

// The Store keeps a profile's flat layout and at most 64 per-character layouts (65 scopes). Export and import cut there too and say so,
// so the round trip is honest: what the import line counts is what is stored.
const overCap = (id: string): Record<string, Record<string, Rect>> => {
  const lay: Record<string, Record<string, Rect>> = {};
  for (let i = 1; i <= 70; i++) lay[K.layout(id, hx(i))] = { [hx(i)]: { x: i, y: 0, width: 320, height: 180 } };
  lay[K.layout(id, 'flat')] = { [hx(1)]: R }; // listed last: still kept
  return lay;
};

test('M2: export keeps the flat layout and 64 per-character layouts of a profile and reports the rest as capped', () => {
  const p = defaultProfile('pp0', 'Many'); p.layoutMode = 'perActive';
  const rep = exportDocWithReport({ profiles: [p], layouts: overCap('pp0'), names: {} });
  assert.deepEqual(rep.omitted, { profiles: 0, layouts: 0, capped: 6 });
  const r = ok(importDoc(rep.text, ctx()));
  assert.equal(r.dropped, 0, 'everything in the file is imported');
  assert.equal(Object.keys(r.layouts).length, 65);
  assert.ok(Object.keys(r.layouts).some((k) => k.endsWith(':flat')));
});

test('M2: import keeps the flat layout and 64 per-character layouts of a profile; the rest is counted as dropped', () => {
  const text = JSON.stringify({ format: FORMAT, version: VERSION, profiles: [v1()], layouts: overCap('p1abc'), names: {} });
  const r = ok(importDoc(text, ctx()));
  assert.equal(Object.keys(r.layouts).length, 65);
  assert.ok(Object.keys(r.layouts).some((k) => k.endsWith(':flat')));
  assert.equal(r.dropped, 6);
});

test('an older file without the label band keys imports with the defaults and no refusal', () => {
  const p = v1() as any; delete p.label.bg; delete p.label.bgOpacity;
  const r = ok(importDoc(doc({ profiles: [p] }), ctx()));
  assert.equal(r.profiles.length, 1);
  assert.equal(r.profiles[0].label.bg, '#04060a');
  assert.equal(r.profiles[0].label.bgOpacity, 92);
  assert.equal(r.dropped, 0);
});

test('a new export carries the label band colour and opacity and imports them back', () => {
  const p = v1(); p.label.bg = '#112233'; p.label.bgOpacity = 0;
  const text = exportDoc({ profiles: [p], layouts: {}, names: {} });
  assert.equal(JSON.parse(text).profiles[0].label.bg, '#112233');
  assert.equal(JSON.parse(text).profiles[0].label.bgOpacity, 0);
  const r = ok(importDoc(text, ctx()));
  assert.equal(r.profiles[0].label.bg, '#112233');
  assert.equal(r.profiles[0].label.bgOpacity, 0);
});

test('export and import keep focusUrgent', () => {
  const p = v1(); p.bindings.focusUrgent = ['F12', 'Shift+U'];
  const text = exportDoc({ profiles: [p], layouts: {}, names: {} });
  assert.deepEqual(JSON.parse(text).profiles[0].bindings.focusUrgent, ['F12', 'Shift+U']);
  assert.deepEqual(ok(importDoc(text, ctx())).profiles[0].bindings.focusUrgent, ['F12', 'Shift+U']);
  const old = JSON.parse(doc()); delete old.profiles[0].bindings.focusUrgent; // a file written before the hotkey existed
  assert.deepEqual(ok(importDoc(JSON.stringify(old), ctx())).profiles[0].bindings.focusUrgent, []);
});

test('export carries look and import keeps it; an older file without look reads as chip and drops nothing', () => {
  const p = v1(); p.look = 'strip';
  const text = exportDoc({ profiles: [p], layouts: {}, names: {} });
  assert.equal(JSON.parse(text).profiles[0].look, 'strip');
  const back = ok(importDoc(text, ctx()));
  assert.equal(back.profiles[0].look, 'strip');
  assert.equal(JSON.parse(text).version, VERSION);
  const old = JSON.parse(doc()); delete old.profiles[0].look;
  const r = ok(importDoc(JSON.stringify(old), ctx()));
  assert.equal(r.profiles.length, 1); assert.equal(r.profiles[0].look, 'chip'); assert.equal(r.dropped, 0);
});

test('import keeps look badges and reads an unknown look as chip', () => {
  const file = JSON.parse(doc());
  file.profiles[0].look = 'badges';
  assert.equal(ok(importDoc(JSON.stringify(file), ctx())).profiles[0].look, 'badges');
  file.profiles[0].look = 'huge';
  const r = ok(importDoc(JSON.stringify(file), ctx()));
  assert.equal(r.profiles[0].look, 'chip'); assert.equal(r.profiles.length, 1);
});

// ---- linked host groups ----
const lent = (host: string, name: string, o: Record<string, unknown> = {}) => ({ host, name, order: [], forward: ['F9'], backward: [], ...o });
const withLinked = (linked: unknown[]) => ({ ...v1(), linked });

test('export writes linked, cleaned like the other names', () => {
  const p = { ...v1(), linked: [lent('g3', 'Pilots A', { order: [KEYS[2], KEYS[0]] })] } as Profile;
  const d = JSON.parse(exportDoc({ profiles: [p], layouts: {}, names: { [KEYS[2]]: 'Pilot C', [KEYS[0]]: 'Pilot A' } }));
  assert.deepEqual(d.profiles[0].linked, [lent('g3', 'Pilots A', { order: [KEYS[2], KEYS[0]] })]);
  assert.equal(d.names[KEYS[2]], 'Pilot C'); // a key only the linked order uses still gets its name, so import can match it
  const none = JSON.parse(exportDoc({ profiles: [v1()], layouts: {}, names: {} }));
  assert.equal('linked' in none.profiles[0], false);
});
test('import keeps an entry whose host id and name match this install, rewrites its order by name, and drops the others with a count', () => {
  const text = doc({
    profiles: [withLinked([lent('g1', 'Pilots A', { order: ['a'.repeat(32), KEYS[1]] }), lent('g2', 'Pilots B'), lent('g3', 'Renamed')])],
    names: { ['a'.repeat(32)]: 'Pilot Z' },
  });
  const r = ok(importDoc(text, ctx({ localNames: { [KEYS[5]]: 'Pilot Z' }, hostGroups: [{ id: 'g1', name: 'Pilots A' }, { id: 'g2', name: 'Other' }, { id: 'g3', name: 'Pilots C' }] })));
  assert.deepEqual(r.profiles[0].linked, [lent('g1', 'Pilots A', { order: [KEYS[5], KEYS[1]] })]);
  assert.equal(r.linkedDropped, 2);
});
test('import with no host answer yet drops every linked entry and counts them', () => {
  const text = doc({ profiles: [withLinked([lent('g1', 'Pilots A'), lent('g2', 'Pilots B')])] });
  for (const hostGroups of [null, undefined, []]) {
    const r = ok(importDoc(text, ctx({ hostGroups })));
    assert.equal('linked' in r.profiles[0], false);
    assert.equal(r.linkedDropped, 2);
  }
});
test('import without linked counts none', () => {
  const r = ok(importDoc(doc(), ctx({ hostGroups: [{ id: 'g1', name: 'X' }] })));
  assert.equal(r.linkedDropped, 0);
  assert.equal('linked' in r.profiles[0], false);
});
test('import: malformed entries and entries over the 32 cap are dropped and counted', () => {
  const many = Array.from({ length: 34 }, (_, i) => lent(`g${i + 1}`, `Group ${i + 1}`));
  const hostGroups = many.map((e) => ({ id: e.host, name: e.name }));
  const r = ok(importDoc(doc({ profiles: [withLinked([...many, 5, { host: 7 }])] }), ctx({ hostGroups })));
  assert.equal(r.profiles[0].linked?.length, LIMITS.linked);
  assert.equal(r.linkedDropped, 4);
});

test('import round trip of a host group whose name has a zero-width joiner: the exported (cleaned) name matches the host name after the same cleaning', () => {
  const host = 'A\u{1F468}\u200D\u{1F469}';
  const text = doc({ profiles: [withLinked([lent('g1', cleanText(host, LIMITS.nameChars))])] });
  const r = ok(importDoc(text, ctx({ hostGroups: [{ id: 'g1', name: host }] })));
  assert.equal(r.profiles[0].linked?.length, 1);
  assert.equal(r.linkedDropped, 0);
});

// ---- group A: per-character fields travel with the export ----
test('import rewrites zoomAnchors and placeholder.chars by character name; non-CharKey keys are dropped and an unmatched CharKey stays', () => {
  const foreign = hex('a'), local = hex('b');
  const p = v1();
  // Like the other per-character fields: a key that is not a CharKey is dropped; a CharKey nobody here owns by name stays as it is.
  p.zoomAnchors = { [foreign]: 'tl', nope: 'br' };
  p.placeholder = { all: false, color: '#112233', chars: { [foreign]: '#445566', nope: '#778899' } };
  p.label.outlineWidth = 3; p.label.outlineColor = '#ff0000';
  const r = ok(importDoc(doc({ profiles: [p], names: { [foreign]: 'Pilot One' } }), ctx({ localNames: { [local]: 'Pilot One' } })));
  const out = r.profiles[0];
  assert.deepEqual(out.zoomAnchors, { [local]: 'tl' });
  assert.deepEqual(out.placeholder, { all: false, color: '#112233', chars: { [local]: '#445566' } });
  assert.equal(out.label.outlineWidth, 3); assert.equal(out.label.outlineColor, '#ff0000');
  // A CharKey with no local name match stays as it is.
  const lone = hex('c');
  const q = v1();
  q.zoomAnchors = { [lone]: 'br' };
  q.placeholder = { all: false, color: '#112233', chars: { [lone]: '#445566' } };
  const o2 = ok(importDoc(doc({ profiles: [q], names: { [lone]: 'Nobody Here' } }), ctx({ localNames: { [local]: 'Pilot One' } }))).profiles[0];
  assert.deepEqual(o2.zoomAnchors, { [lone]: 'br' });
  assert.deepEqual(o2.placeholder?.chars, { [lone]: '#445566' });
});
test('export lists the names of zoomAnchors and placeholder.chars keys', () => {
  const p = v1();
  p.zoomAnchors = { [KEYS[2]]: 'tl' };
  p.placeholder = { all: false, color: '#112233', chars: { [KEYS[3]]: '#445566' } };
  const txt = exportDoc({ profiles: [p], layouts: {}, names: { [KEYS[2]]: 'Two', [KEYS[3]]: 'Three' } });
  const names = (JSON.parse(txt) as { names: Record<string, string> }).names;
  assert.equal(names[KEYS[2]], 'Two'); assert.equal(names[KEYS[3]], 'Three');
});

// ---- regions ----
const rg = (id: string) => ({ id, name: `Region ${id}`, rect: { x: 100, y: 50, width: 800, height: 450 } });
test('export writes regions and regionOf; a profile without them writes neither', () => {
  const p = { ...v1(), regions: [rg('r1')], regionOf: { [KEYS[2]]: 'r1' } } as Profile;
  const d = JSON.parse(exportDoc({ profiles: [p], layouts: {}, names: { [KEYS[2]]: 'Pilot C' } }));
  assert.deepEqual(d.profiles[0].regions, [rg('r1')]);
  assert.deepEqual(d.profiles[0].regionOf, { [KEYS[2]]: 'r1' });
  assert.equal(d.names[KEYS[2]], 'Pilot C'); // a key only regionOf uses still gets its name
  const none = JSON.parse(exportDoc({ profiles: [v1()], layouts: {}, names: {} }));
  assert.equal('regions' in none.profiles[0], false);
  assert.equal('regionOf' in none.profiles[0], false);
});
test('import rewrites regionOf keys by character name; login keys stay; a key that loses a collision is dropped', () => {
  const A = 'a'.repeat(32);
  const text = doc({ profiles: [{ ...v1(), regions: [rg('r1'), rg('r2')], regionOf: { [A]: 'r1', 'login:3': 'r2', [KEYS[5]]: 'r2' } }], names: { [A]: 'Pilot Z' } });
  const r = ok(importDoc(text, ctx({ localNames: { [KEYS[5]]: 'Pilot Z' } })));
  assert.deepEqual(r.profiles[0].regions, [rg('r1'), rg('r2')]);
  assert.deepEqual(r.profiles[0].regionOf, { [KEYS[5]]: 'r2', 'login:3': 'r2' }); // exact local key wins over the name-based one
  assert.equal(r.dropped, 1);
});
test('import without regions leaves the profile without them; bad regions are dropped by the validator', () => {
  const r = ok(importDoc(doc(), ctx()));
  assert.equal('regions' in r.profiles[0], false);
  const bad = ok(importDoc(doc({ profiles: [{ ...v1(), regions: [{ ...rg('r1'), rect: { x: 0, y: 0, width: 0, height: 9 } }, rg('r2')] }] }), ctx()));
  assert.deepEqual(bad.profiles[0].regions?.map((x) => x.id), ['r2']);
});

test('export and import keep hotkeyTrigger release and bindings.undo; a file without them reads as press and none', () => {
  const p = v1(); p.hotkeyTrigger = 'release'; p.bindings.undo = ['F9'];
  const text = exportDoc({ profiles: [p], layouts: {}, names: {} });
  assert.equal(JSON.parse(text).profiles[0].hotkeyTrigger, 'release');
  const back = ok(importDoc(text, ctx())).profiles[0];
  assert.equal(back.hotkeyTrigger, 'release'); assert.deepEqual(back.bindings.undo, ['F9']);
  const old = ok(importDoc(JSON.stringify(JSON.parse(doc())), ctx())).profiles[0];
  assert.equal('hotkeyTrigger' in old, false); assert.equal('undo' in old.bindings, false);
});

test('MM-3: row 2: other overlay layouts survive an export and an import; the switch comes back OFF (previews never start by themselves)', () => {
  const p = v1(); p.other = { show: true };
  const k1 = `other:e40c292c:1`, k2 = `other:e40c292c:2`;
  const layouts: Record<string, Record<string, Rect>> = { [K.layout(p.id, 'flat')]: { [KEYS[0]]: R, [k1]: R, [k2]: { ...R, x: 400 } }, [K.layout(p.id, KEYS[1])]: { [k1]: R } };
  const r = ok(importDoc(exportDoc({ profiles: [p], layouts, names: {} }), ctx()));
  assert.equal(JSON.parse(exportDoc({ profiles: [p], layouts, names: {} })).profiles[0].other.show, true); // the file still carries it
  assert.equal(r.profiles[0].other, undefined);
  const flat = Object.values(r.layouts).find((l) => Object.keys(l).length === 3);
  assert.ok(flat);
  assert.deepEqual(Object.keys(flat).sort(), [KEYS[0], k1, k2].sort());
  assert.equal(flat[k2].x, 400);
  assert.equal(r.dropped, 0);
});
test('row 2: a file of the 0.1.0 shape has no other field, and a bad other layout key is dropped', () => {
  const r = ok(importDoc(doc(), ctx()));
  assert.equal('other' in r.profiles[0], false);
  const bad = ok(importDoc(doc({ layouts: { [K.layout('p1abc', 'flat')]: { 'other:ZZ:1': R, [KEYS[0]]: R } } }), ctx()));
  assert.deepEqual(Object.keys(Object.values(bad.layouts)[0]), [KEYS[0]]);
});
