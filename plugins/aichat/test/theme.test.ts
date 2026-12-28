// motionOf reads the typed ThemeInfo.motion (plugin API 1.28.0); anything but the three levels gives null.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ThemeInfo } from '@eve-cyno/plugin-api';
import { motionOf } from '../src/logic/theme.js';

const base = { id: 'x', name: 'X', scheme: 'dark', density: 'normal', radius: 2, motion: 'full' } as unknown as ThemeInfo;

test('motionOf is null for a missing field, and for anything but the three levels', () => {
  assert.equal(motionOf({ ...base, motion: undefined } as unknown as ThemeInfo), null);
  for (const bad of ['fast', '', 'FULL', 1, true, null, undefined, {}]) assert.equal(motionOf({ ...base, motion: bad } as unknown as ThemeInfo), null, String(bad));
});

test('motionOf returns the value for full, reduced and off', () => {
  for (const m of ['full', 'reduced', 'off'] as const) assert.equal(motionOf({ ...base, motion: m }), m);
});
