import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actionsFor, registerAction, resetActions } from '../src/logic/actions.js';
import type { ChatItem } from '../src/logic/history.js';

const item = (role: 'user' | 'assistant', text: string): ChatItem => ({ role, text, tools: [], state: 'done', notices: [] });

test('nothing registers in D-A: no item has an action', () => {
  resetActions();
  assert.deepEqual(actionsFor(item('assistant', 'hello')), []);
  assert.deepEqual(actionsFor(item('user', 'hello')), []);
});

test('a registered action (the D-C hook) is offered for an assistant item with text only; the same id replaces', () => {
  resetActions();
  const ran: string[] = [];
  registerAction({ id: 'map', label: 'Show on map', run: (i) => ran.push(i.text) });
  registerAction({ id: 'map', label: 'Show on the map', run: (i) => ran.push(`2:${i.text}`) });
  const a = actionsFor(item('assistant', 'Jita'));
  assert.deepEqual(a.map((x) => x.label), ['Show on the map']);
  a[0].run(item('assistant', 'Jita'));
  assert.deepEqual(ran, ['2:Jita']);
  assert.deepEqual(actionsFor(item('user', 'Jita')), []);
  assert.deepEqual(actionsFor(item('assistant', '')), []);
  resetActions();
});
