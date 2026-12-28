// Recording a chord from a DOM keydown (the same logic as the Multiclient plugin: plugins share no code).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { captureChord } from '../src/logic/hotkeys.js';

const ev = (code: string, o: Partial<{ key: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean; repeat: boolean }> = {}) =>
  ({ key: '', code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, repeat: false, ...o });
const CAS = { ctrlKey: true, altKey: true, shiftKey: true };

test('a letter with modifiers, from the layout letter first and the physical key as a fallback', () => {
  assert.equal(captureChord(ev('KeyO', { ...CAS, key: 'O' })), 'Control+Alt+Shift+O');
  assert.equal(captureChord(ev('KeyX', { ctrlKey: true, key: 'x' })), 'Control+X');
  assert.equal(captureChord(ev('KeyA', { shiftKey: true, key: 'ф' })), 'Shift+A');
  assert.equal(captureChord(ev('KeyX')), null, 'a bare letter is not a chord');
});

test('digits, F1 to F24 and numpad keys', () => {
  assert.equal(captureChord(ev('Digit1', { shiftKey: true, key: '!' })), 'Shift+1');
  assert.equal(captureChord(ev('Digit0')), null, 'a bare digit needs a modifier');
  for (let i = 1; i <= 24; i++) assert.equal(captureChord(ev(`F${i}`)), `F${i}`);
  assert.equal(captureChord(ev('F24', CAS)), 'Control+Alt+Shift+F24');
  assert.equal(captureChord(ev('F25', { ctrlKey: true })), null);
  for (let i = 0; i <= 9; i++) assert.equal(captureChord(ev(`Numpad${i}`)), `Num${i}`);
  assert.equal(captureChord(ev('Numpad5', { ctrlKey: true, altKey: true })), 'Control+Alt+Num5');
  assert.equal(captureChord(ev('NumpadEnter', { ctrlKey: true })), null);
});

test('a modifier alone, auto-repeat and Meta are ignored', () => {
  for (const code of ['ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight']) assert.equal(captureChord(ev(code, { ctrlKey: true })), null, code);
  assert.equal(captureChord(ev('KeyX', { ctrlKey: true, key: 'x', repeat: true })), null);
  assert.equal(captureChord(ev('KeyX', { ctrlKey: true, key: 'x', metaKey: true })), null);
  assert.equal(captureChord(ev('F9', { metaKey: true })), null);
});

test('keys outside the grammar and Escape give nothing', () => {
  for (const code of ['ArrowLeft', 'Space', 'Escape', 'Enter', 'Comma', 'Tab', '']) assert.equal(captureChord(ev(code, { ctrlKey: true })), null, code);
  assert.equal(captureChord({ key: 'x', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, repeat: false } as never), null, 'no code');
});
