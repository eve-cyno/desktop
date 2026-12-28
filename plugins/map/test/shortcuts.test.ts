// The click-shortcut pick decision: a pure function, so "does not change region, does not pin" is tested without the tabs-view DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import { shortcutFor, decidePick, type ClickMods } from '../src/logic/shortcuts.js';
import { ENTRIES } from '../src/logic/menu.js';

const m = (o: Partial<ClickMods> = {}): ClickMods => ({ ctrl: false, shift: false, alt: false, meta: false, button: 0, ...o });

test('shortcutFor maps Shift, Ctrl and Ctrl+Shift to the entries that bind them', () => {
  assert.equal(shortcutFor(m({ shift: true }), ENTRIES)?.id, 'route.to');
  assert.equal(shortcutFor(m({ ctrl: true }), ENTRIES)?.id, 'route.send.char');
  assert.equal(shortcutFor(m({ ctrl: true, shift: true }), ENTRIES)?.id, 'route.send.all');
  assert.equal(shortcutFor(m(), ENTRIES), null);
});

test('Alt, Meta, middle click, Ctrl+Alt, Shift+Alt and any set with Meta are unassigned', () => {
  const sets: Partial<ClickMods>[] = [
    { alt: true }, { meta: true }, { button: 1, ctrl: true }, { button: 1 },
    { ctrl: true, alt: true }, { shift: true, alt: true }, { ctrl: true, shift: true, alt: true },
    { ctrl: true, meta: true }, { shift: true, meta: true }, { ctrl: true, shift: true, meta: true }, { alt: true, meta: true },
  ];
  for (const s of sets) {
    assert.equal(shortcutFor(m(s), ENTRIES), null, JSON.stringify(s));
    assert.deepEqual(decidePick(m(s), true, ENTRIES, true), { kind: 'pick' }, `hit ${JSON.stringify(s)}`);
    assert.deepEqual(decidePick(m(s), false, ENTRIES, true), { kind: 'pick' }, `empty ${JSON.stringify(s)}`);
  }
});

test('a plain click is a pick, on a system and on empty ground', () => {
  assert.deepEqual(decidePick(m(), true, ENTRIES, true), { kind: 'pick' });
  assert.deepEqual(decidePick(m(), false, ENTRIES, true), { kind: 'pick' });
});

test('a Shift, Ctrl or Ctrl+Shift click on a system is an entry (no pick: no pin, no region change)', () => {
  assert.deepEqual(decidePick(m({ shift: true }), true, ENTRIES, true), { kind: 'entry', entryId: 'route.to' });
  assert.deepEqual(decidePick(m({ ctrl: true }), true, ENTRIES, true), { kind: 'entry', entryId: 'route.send.char' });
  assert.deepEqual(decidePick(m({ ctrl: true, shift: true }), true, ENTRIES, true), { kind: 'entry', entryId: 'route.send.all' });
});

test('a shortcut click on empty ground does nothing (it does not unpin)', () => {
  for (const s of [{ shift: true }, { ctrl: true }, { ctrl: true, shift: true }]) {
    assert.deepEqual(decidePick(m(s), false, ENTRIES, true), { kind: 'none' }, JSON.stringify(s));
  }
});

test('setting off: every click is a plain pick', () => {
  for (const s of [{}, { shift: true }, { ctrl: true }, { ctrl: true, shift: true }]) {
    assert.deepEqual(decidePick(m(s), true, ENTRIES, false), { kind: 'pick' }, JSON.stringify(s));
    assert.deepEqual(decidePick(m(s), false, ENTRIES, false), { kind: 'pick' }, JSON.stringify(s));
  }
});
