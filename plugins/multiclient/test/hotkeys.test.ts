import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalChord, linuxRisky, windowsRisky, captureChord, buildBindings, parseBindingId, duplicateChords, SUGGESTED } from '../src/logic/hotkeys.js';
import { defaultProfile } from '../src/logic/profile.js';
import { LIMITS } from '../src/logic/limits.js';
import { KEYS, v1, big } from './fixtures.js';

const ev = (code: string, o: Partial<{ key: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean; repeat: boolean }> = {}) =>
  ({ key: '', code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, repeat: false, ...o });
const ID = /^[a-z][A-Za-z0-9.-]{0,63}$/;
const POOL = [...Array.from({ length: 24 }, (_, i) => `F${i + 1}`), ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split(''), ...Array.from({ length: 10 }, (_, i) => `Num${i}`)];
const names = Object.fromEntries(KEYS.map((k, i) => [k, `Pilot ${i}`]));

test('canonicalChord spells chords the host way', () => {
  assert.equal(canonicalChord('ctrl+shift+x'), 'Control+Shift+X');
  assert.equal(canonicalChord('shift+ALT+control+f9'), 'Control+Alt+Shift+F9');
  assert.equal(canonicalChord('CTRL+alt+Shift+a'), 'Control+Alt+Shift+A');
  assert.equal(canonicalChord(' ctrl + 1 '), 'Control+1');
  assert.equal(canonicalChord('Alt+num5'), 'Alt+Num5');
  assert.equal(canonicalChord('Control+Control+X'), null);
});

test('a bare letter is not a chord, a bare F key and Num5 are', () => {
  assert.equal(canonicalChord('X'), null);
  assert.equal(canonicalChord('5'), null);
  assert.equal(canonicalChord('F9'), 'F9');
  assert.equal(canonicalChord('f1'), 'F1');
  assert.equal(canonicalChord('Num5'), 'Num5');
  assert.equal(canonicalChord('num0'), 'Num0');
  for (let i = 1; i <= 24; i++) assert.equal(canonicalChord(`f${i}`), `F${i}`);
  for (let i = 0; i <= 9; i++) assert.equal(canonicalChord(`NUM${i}`), `Num${i}`);
  for (const bad of ['F0', 'F25', 'F100', 'Num10', 'Num', 'F', '', ' ', 'ab', 'Ctrl', 'Ctrl+Alt', 'Ctrl+', '+X', 'Ctrl++X', 'Super+X', 'Meta+X', 'Win+X', 'Ctrl+X+Y', 'Ctrl+Shift+Alt', 'ctrl+ctrl+x', 'Shift+Shift+F1', 'Ctrl+Right', 'Ctrl+Space', 'Ctrl+Ä']) assert.equal(canonicalChord(bad), null, bad);
  assert.equal(canonicalChord(undefined as unknown as string), null);
  assert.equal(canonicalChord(5 as unknown as string), null);
});

test('captureChord ignores modifier-only presses and auto-repeat', () => {
  for (const code of ['ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight']) assert.equal(captureChord(ev(code, { ctrlKey: true })), null, code);
  assert.equal(captureChord(ev('KeyX', { ctrlKey: true, repeat: true })), null);
  assert.equal(captureChord(ev('KeyX', { ctrlKey: true, key: 'x' })), 'Control+X');
  assert.equal(captureChord(ev('KeyZ', { shiftKey: true, key: 'Z' })), 'Shift+Z');
  assert.equal(captureChord(ev('KeyA', { shiftKey: true, key: 'ф' })), 'Shift+A'); // the code, not the layout's letter
  assert.equal(captureChord(ev('Digit1', { shiftKey: true, key: '!' })), 'Shift+1');
  assert.equal(captureChord(ev('Numpad5')), 'Num5');
  assert.equal(captureChord(ev('Numpad5', { ctrlKey: true, altKey: true })), 'Control+Alt+Num5');
  assert.equal(captureChord(ev('F9')), 'F9');
  assert.equal(captureChord(ev('F24', { ctrlKey: true, altKey: true, shiftKey: true })), 'Control+Alt+Shift+F24');
  assert.equal(captureChord(ev('KeyX')), null); // a bare letter
  assert.equal(captureChord(ev('KeyX', { ctrlKey: true, metaKey: true })), null); // Super is invalid
  assert.equal(captureChord(ev('F9', { metaKey: true })), null);
  assert.equal(captureChord(ev('ArrowLeft', { ctrlKey: true })), null);
  assert.equal(captureChord(ev('Space', { ctrlKey: true })), null);
  assert.equal(captureChord(ev('NumpadEnter', { ctrlKey: true })), null);
  assert.equal(captureChord(ev('F25', { ctrlKey: true })), null);
  assert.equal(captureChord(ev('')), null);
});

test('binding ids match the host grammar', () => {
  const p = big();
  p.groups.forEach((g, i) => { g.forward = [`Ctrl+Alt+${POOL[i]}`]; g.backward = [`Ctrl+Shift+${POOL[i]}`]; });
  KEYS.forEach((k, i) => { p.bindings.activate[k] = [`Alt+${POOL[i]}`, `Shift+${POOL[i]}`]; });
  p.bindings.loginCycle = ['F9', 'F8'];
  p.bindings.minimizeAll = ['F10'];
  p.bindings.toggleHide = ['F11'];
  p.bindings.focusUrgent = ['F12'];
  const ids = [...buildBindings(v1(), names).bindings, ...buildBindings(p, names).bindings].map((b) => b.id);
  assert.ok(ids.length > 30);
  ids.forEach((id) => assert.match(id, ID));
  const one = buildBindings(p, names).bindings.map((b) => b.id);
  assert.equal(new Set(one).size, one.length);
});

test('buildBindings builds ids, canonical chords and labels in priority order', () => {
  const r = buildBindings(v1(), { [KEYS[0]]: 'Alice' });
  assert.deepEqual(r.overflow, []);
  assert.deepEqual(r.bindings.map((b) => [b.id, b.chord]), [['act.' + KEYS[0], 'F1'], ['login.0', 'F9'], ['minall.0', 'F10'], ['hide.0', 'F11'], ['urgent.0', 'F12']]); // Ctrl+Alt+Right is not a host chord
  assert.ok(r.bindings[0].label.includes('Alice'));
  const g = v1();
  g.groups[0].forward = ['ctrl+alt+x'];
  g.groups[0].backward = ['Ctrl+Alt+Z', 'Ctrl+Alt+Y'];
  assert.deepEqual(buildBindings(g, {}).bindings.slice(0, 4).map((b) => [b.id, b.chord]), [['g0.f0', 'Control+Alt+X'], ['g0.b0', 'Control+Alt+Z'], ['g0.b1', 'Control+Alt+Y'], ['act.' + KEYS[0], 'F1']]);
  assert.ok(buildBindings(g, {}).bindings[0].label.includes('Miners'));
});

test('buildBindings puts urgent.0 after hide.* with its label', () => {
  const p = defaultProfile('purg', 'Urgent');
  p.bindings.toggleHide = ['F7']; p.bindings.focusUrgent = ['F8', 'F9'];
  const r = buildBindings(p, {});
  assert.deepEqual(r.bindings.map((b) => [b.id, b.chord, b.label]), [['hide.0', 'F7', 'Hide thumbnails'], ['urgent.0', 'F8', 'Focus the most urgent client'], ['urgent.1', 'F9', 'Focus the most urgent client']]);
  assert.deepEqual(parseBindingId('urgent.0'), { kind: 'urgent' });
  assert.deepEqual(parseBindingId('urgent.12'), { kind: 'urgent' });
});

test('buildBindings caps at 64 in priority order', () => {
  const p = defaultProfile('pcap', 'Cap');
  p.groups = [{ id: 'g0', name: 'G', members: [KEYS[0]], forward: ['Shift+A', 'Shift+B', 'Shift+C', 'Shift+D'], backward: ['Alt+A', 'Alt+B'], includeLogin: false }];
  const acts: string[] = [];
  for (let i = 0; i < 16; i++) { const k = i.toString(16).repeat(32); acts.push(k); p.bindings.activate[k] = [0, 1, 2, 3].map((j) => `Control+${POOL[i * 4 + j]}`); }
  p.bindings.loginCycle = ['F5'];
  p.bindings.minimizeAll = ['F6'];
  p.bindings.toggleHide = ['F7'];
  const r = buildBindings(p, {});
  assert.equal(r.bindings.length, LIMITS.bindings);
  assert.deepEqual(r.bindings.slice(0, 6).map((b) => b.id), ['g0.f0', 'g0.f1', 'g0.f2', 'g0.f3', 'g0.b0', 'g0.b1']);
  assert.ok(r.bindings[6].id.startsWith('act.'));
  // 6 group + 64 activate + 3 = 73 candidates: the 9 lowest priority overflow, the 3 non-activate ones last
  assert.equal(r.overflow.length, 9);
  assert.deepEqual(r.overflow.slice(-3), ['login.0', 'minall.0', 'hide.0']);
  assert.ok(r.overflow.slice(0, 6).every((id) => id.startsWith('act.')));
  assert.ok(!r.bindings.some((b) => r.overflow.includes(b.id)));
  // small profile: everything fits, order is groups, activate, login, minimize all, hide
  const q = v1();
  q.groups[0].forward = ['Ctrl+Alt+X'];
  assert.deepEqual(buildBindings(q, names).bindings.map((b) => b.id.split('.')[0]), ['g0', 'act', 'login', 'minall', 'hide', 'urgent']);
});

test('buildBindings labels are short, clean and never blank', () => {
  const p = defaultProfile('plab', 'Lab');
  const long = 'Ünïcode 🚀 '.repeat(10);
  p.groups = [
    { id: 'g0', name: long, members: [], forward: ['Shift+X'], backward: ['Shift+Z'], includeLogin: false },
    { id: 'g1', name: '\u0000‮\n  ', members: [], forward: ['Shift+Q'], backward: [], includeLogin: false },
    { id: 'g2', name: 'Line\nbreak​\u0007', members: [], forward: ['Shift+W'], backward: [], includeLogin: false },
  ];
  p.bindings.activate = { [KEYS[0]]: ['F1'], [KEYS[1]]: ['F2'] };
  const r = buildBindings(p, { [KEYS[0]]: '\u0001  ', [KEYS[1]]: 'Zoë 🚀' });
  for (const b of r.bindings) {
    assert.ok(Array.from(b.label).length >= 1 && Array.from(b.label).length <= LIMITS.nameChars, b.label);
    assert.doesNotMatch(b.label, /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u);
    assert.notEqual(b.label.trim(), '');
  }
  assert.ok(r.bindings.find((b) => b.id === 'g0.f0')!.label.includes('Ünïcode'));
  assert.ok(r.bindings.find((b) => b.id === 'act.' + KEYS[1])!.label.includes('Zoë 🚀'));
  assert.equal(r.bindings.find((b) => b.id === 'act.' + KEYS[0])!.label.trim() !== '', true);
});

test('buildBindings drops invalid and repeated chords', () => {
  const p = v1();
  p.groups[0].forward = ['shift+x', 'Super+X', 'x'];
  p.groups[0].backward = ['Shift+X'];
  p.bindings.loginCycle = ['SHIFT+x', 'F9'];
  const r = buildBindings(p, names);
  assert.deepEqual(r.bindings.map((b) => b.chord), ['Shift+X', 'F1', 'F9', 'F10', 'F11', 'F12']);
  assert.deepEqual(r.bindings.map((b) => b.id), ['g0.f0', 'act.' + KEYS[0], 'login.1', 'minall.0', 'hide.0', 'urgent.0']);
  assert.deepEqual(r.overflow, []);
});

test('parseBindingId inverts buildBindings ids', () => {
  const p = v1();
  p.groups[0].backward = ['Ctrl+Alt+Left', 'Ctrl+Alt+Down'];
  p.bindings.activate[KEYS[0]] = ['F1', 'F2'];
  p.bindings.loginCycle = ['F9', 'F8'];
  for (const b of buildBindings(p, names).bindings) {
    const k = parseBindingId(b.id);
    assert.notEqual(k, null, b.id);
    if (b.id.startsWith('g0.f')) assert.deepEqual(k, { kind: 'cycle', group: 0, dir: 1 });
    else if (b.id.startsWith('g0.b')) assert.deepEqual(k, { kind: 'cycle', group: 0, dir: -1 });
    else if (b.id.startsWith('act.')) assert.deepEqual(k, { kind: 'activate', key: KEYS[0] });
    else if (b.id.startsWith('login.')) assert.deepEqual(k, { kind: 'login' });
    else if (b.id.startsWith('minall.')) assert.deepEqual(k, { kind: 'minimizeAll' });
    else if (b.id.startsWith('urgent.')) assert.deepEqual(k, { kind: 'urgent' });
    else assert.deepEqual(k, { kind: 'toggleHide' });
  }
  assert.deepEqual(parseBindingId('g12.b3'), { kind: 'cycle', group: 12, dir: -1 });
  for (const bad of ['', 'g.f0', 'g1', 'g1.x0', 'g01.f0', 'act.', 'act.XYZ', 'act.' + KEYS[0].slice(1), 'login', 'login.x', 'minall', 'hide.', 'urgent', 'urgent.', 'urgent.x', 'urgent.01', 'urgent.-1', 'other.1', 'g1.f0.f1']) assert.equal(parseBindingId(bad), null, bad);
});

test('duplicateChords finds a chord used by two actions', () => {
  assert.deepEqual(duplicateChords(v1()), []);
  const p = v1();
  p.bindings.minimizeAll = ['ctrl+alt+right']; // grammar: Right is not a valid key -> not counted
  assert.deepEqual(duplicateChords(p), []);
  p.bindings.minimizeAll = ['f9'];
  assert.deepEqual(duplicateChords(p), ['F9']);
  p.bindings.toggleHide = ['F9'];
  p.bindings.activate[KEYS[1]] = ['Shift+X'];
  p.groups[0].forward = ['shift+x'];
  assert.deepEqual(duplicateChords(p).sort(), ['F9', 'Shift+X']);
  assert.deepEqual(duplicateChords(defaultProfile('p', 'P')), []);
  // the urgent chord shares F9 with the login cycle: one duplicate, and buildBindings keeps the earlier action (login) and drops urgent.0
  const q = v1();
  q.bindings.loginCycle = ['F9'];
  q.bindings.focusUrgent = ['f9'];
  assert.deepEqual(duplicateChords(q), ['F9']);
  const ids = buildBindings(q, {}).bindings.map((b) => b.id);
  assert.ok(ids.includes('login.0'));
  assert.ok(!ids.includes('urgent.0'));
});

test('F13-F24 are flagged for Linux', () => {
  for (let i = 1; i <= 24; i++) assert.equal(linuxRisky(`F${i}`), i >= 13, `F${i}`);
  assert.equal(linuxRisky('Control+Alt+f13'), true);
  assert.equal(linuxRisky('Control+X'), false);
  assert.equal(linuxRisky('Num5'), false);
  assert.equal(linuxRisky('nonsense'), false);
});

test('windowsRisky flags a numpad key with Shift', () => {
  assert.equal(windowsRisky('Shift+Num5'), true);
  assert.equal(windowsRisky('control+shift+num0'), true);
  assert.equal(windowsRisky('Num5'), false);
  assert.equal(windowsRisky('Control+Num5'), false);
  assert.equal(windowsRisky('Shift+X'), false);
  assert.equal(windowsRisky('Shift+5'), false);
  assert.equal(windowsRisky('bad'), false);
});

test('buildBindings with 65 bindings lists the lowest priority id in overflow', () => {
  const p = defaultProfile('p65', 'Sixty five');
  for (let i = 0; i < 16; i++) p.bindings.activate[i.toString(16).repeat(32)] = [0, 1, 2, 3].map((j) => `Control+${POOL[i * 4 + j]}`);
  p.bindings.toggleHide = ['F5']; // 64 + 1 = 65
  const r = buildBindings(p, {});
  assert.equal(r.bindings.length, 64);
  assert.deepEqual(r.overflow, ['hide.0']);
  p.bindings.toggleHide = []; p.bindings.focusUrgent = ['F5'];
  assert.deepEqual(buildBindings(p, {}).overflow, ['urgent.0']); // the urgent chord is the lowest priority
});

test('suggested chords are valid', () => {
  assert.equal(canonicalChord(SUGGESTED.forward), 'Shift+X');
  assert.equal(canonicalChord(SUGGESTED.backward), 'Shift+Z');
});

test('captureChord follows the layout letter, not the physical key', () => {
  assert.equal(captureChord(ev('KeyY', { key: 'z', ctrlKey: true })), 'Control+Z'); // QWERTZ
  assert.equal(captureChord(ev('KeyQ', { key: 'a', ctrlKey: true })), 'Control+A'); // AZERTY
  assert.equal(captureChord(ev('Semicolon', { key: 'm', ctrlKey: true })), 'Control+M'); // AZERTY M
  assert.equal(captureChord(ev('KeyS', { key: 'ы', ctrlKey: true })), 'Control+S'); // Cyrillic falls back to code
  assert.equal(captureChord(ev('KeyA', { key: 'A', shiftKey: true })), 'Shift+A');
  assert.equal(captureChord(ev('KeyA', { key: 'Dead', altKey: true })), 'Alt+A');
  assert.equal(captureChord(ev('KeyA', { key: 'æ', altKey: true })), 'Alt+A');
  assert.equal(captureChord(ev('KeyA', { key: 'ab', altKey: true })), 'Alt+A'); // not a single letter
  assert.equal(captureChord(ev('Digit1', { key: '&', ctrlKey: true })), 'Control+1'); // AZERTY top row: digit stays from code
  assert.equal(captureChord(ev('Numpad5', { key: '5', ctrlKey: true })), 'Control+Num5');
  assert.equal(captureChord(ev('F9', { key: 'F9' })), 'F9');
  assert.equal(captureChord(ev('Semicolon', { key: ';', ctrlKey: true })), null);
});

test('inherited object names are not modifiers or keys', () => {
  for (const w of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf']) {
    assert.equal(canonicalChord(`${w}+X`), null, w);
    assert.equal(canonicalChord(`${w}+Shift+A`), null, w);
    assert.equal(canonicalChord(`Ctrl+${w}`), null, w);
    assert.equal(canonicalChord(w), null, w);
  }
  const p = v1();
  p.bindings.minimizeAll = ['__proto__+X'];
  p.bindings.toggleHide = ['constructor+X'];
  assert.deepEqual(duplicateChords(p), []);
  assert.deepEqual(buildBindings(p, {}).bindings.map((b) => b.id), ['act.' + KEYS[0], 'login.0', 'urgent.0']);
  assert.equal(buildBindings(p, { toString: 'x' } as Record<string, string>).bindings.length, 3);
});

test('buildBindings skips activate entries whose key is not a CharKey', () => {
  const p = v1();
  const bad = ['__proto__', 'ABC', 'act', KEYS[0].toUpperCase(), 'f'.repeat(64), ''];
  for (const k of bad) Object.defineProperty(p.bindings.activate, k, { value: ['Ctrl+Q'], enumerable: true, configurable: true, writable: true });
  const ids = buildBindings(p, {}).bindings.map((b) => b.id);
  assert.deepEqual(ids, ['act.' + KEYS[0], 'login.0', 'minall.0', 'hide.0', 'urgent.0']);
  ids.forEach((id) => assert.notEqual(parseBindingId(id), null));
  assert.deepEqual(duplicateChords(p), []);
});

// ---- linked host groups ----
const lk = (host: string, name: string, forward: string[], backward: string[] = []) => ({ host, name, order: [], forward, backward });

const ownChords = (p: ReturnType<typeof v1>) => { p.groups[0].forward = ['Control+Alt+Shift+F9']; p.groups[0].backward = ['Control+Alt+Shift+F8']; return p; };
test('linked ids are h.<host>.f<i> / h.<host>.b<i> with the stored name; own g<n> ids are unchanged', () => {
  const p = ownChords(v1());
  p.linked = [lk('g12', 'Pilots A', ['Control+Alt+F1', 'Control+Alt+F2'], ['Control+Alt+F3'])];
  const b = buildBindings(p, {}).bindings;
  assert.deepEqual(b.filter((x) => x.id.startsWith('h.')).map((x) => [x.id, x.label]), [['h.g12.f0', 'Pilots A next'], ['h.g12.f1', 'Pilots A next'], ['h.g12.b0', 'Pilots A previous']]);
  assert.ok(b.some((x) => x.id === 'g0.f0'));
  for (const x of b) assert.match(x.id, ID);
});
test('priority: own groups, linked entries in stored order (dormant included), then activate and the rest', () => {
  const p = ownChords(v1());
  p.linked = [lk('g9', 'Nine', ['Control+Alt+F1']), lk('g2', 'Two', ['Control+Alt+F2'], ['Control+Alt+F3'])];
  assert.deepEqual(buildBindings(p, names).bindings.map((x) => x.id), ['g0.f0', 'g0.b0', 'h.g9.f0', 'h.g2.f0', 'h.g2.b0', `act.${KEYS[0]}`, 'login.0', 'minall.0', 'hide.0', 'urgent.0']);
});
test('the 64-chord budget is shared: linked chords overflow after own groups and before activate', () => {
  const p = defaultProfile('p64', 'Sixty four');
  p.groups = [{ id: 'g1', name: 'Own', members: [], forward: ['Control+A'], backward: [], includeLogin: false }];
  p.linked = [lk('g1', 'L', Array.from({ length: 4 }, (_, i) => `Control+${POOL[i + 1]}`))];
  for (let i = 0; i < 14; i++) p.bindings.activate[i.toString(16).repeat(32)] = [0, 1, 2, 3].map((j) => `Alt+${POOL[i * 4 + j]}`); // 56 -> 5 + 56 = 61
  p.bindings.minimizeAll = ['F1', 'F2', 'F3', 'F4']; // 65
  const r = buildBindings(p, {});
  assert.equal(r.bindings.length, 64);
  assert.deepEqual(r.overflow, ['minall.3']);
  assert.ok(r.bindings.some((x) => x.id === 'h.g1.f3'));
});
test('parseBindingId reads h.<host> ids and rejects h<n> ids', () => {
  assert.deepEqual(parseBindingId('h.g12.f0'), { kind: 'linked', host: 'g12', dir: 1 });
  assert.deepEqual(parseBindingId('h.g1.b3'), { kind: 'linked', host: 'g1', dir: -1 });
  for (const bad of ['h0.f0', 'h1.b2', 'h.g0.f0', 'h.g01.f0', 'h.12.f0', 'h.g12', 'h.g12.x0', 'h.g12.f01', 'h.g1234567890.f0', 'h.g1.f0.f1', 'H.g1.f0']) assert.equal(parseBindingId(bad), null, bad);
});
test('the binding list is the same with and without a host answer: it is built from the stored profile only', () => {
  const p = v1();
  p.linked = [lk('g4', 'Four', ['Control+Alt+F1'])];
  // buildBindings has no host parameter; a rename in the host changes only the stored name, i.e. the profile
  const a = JSON.stringify(buildBindings(p, names));
  assert.equal(JSON.stringify(buildBindings(JSON.parse(JSON.stringify(p)), names)), a);
  p.linked[0].name = 'Renamed';
  assert.notEqual(JSON.stringify(buildBindings(p, names)), a);
});
test('duplicateChords counts a linked chord against an own one', () => {
  const p = ownChords(v1());
  p.linked = [lk('g4', 'Four', ['Ctrl+Alt+Shift+F9'])];
  assert.deepEqual(duplicateChords(p), ['Control+Alt+Shift+F9']);
});
