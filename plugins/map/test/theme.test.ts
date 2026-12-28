import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ThemeInfo } from '@eve-cyno/plugin-api';
import { FALLBACK_THEME, loadTheme } from '../src/pages/theme-view.js';
import { clock } from './clock.js';
import { mapMotion } from '../src/render/motion.js';

const LIGHT: ThemeInfo = { ...FALLBACK_THEME, id: 'light', name: 'Light', scheme: 'light' };

// The host answers theme.get late (a slow appearance service): the page starts on the fallback after THEME_MS and must switch when the answer lands.
function setup(get: (() => Promise<ThemeInfo>) | undefined) {
  const cl = clock(); const applied: string[] = []; const flags = { newer: false };
  const done = loadTheme(get, t => applied.push(t.scheme), 1000, (fn, ms) => cl.set(fn, ms), () => flags.newer);
  return { cl, applied, done, flags };
}
const tick = () => new Promise<void>(r => setImmediate(r));

test('a theme that answers in time is applied once', async () => {
  const t = setup(async () => LIGHT);
  await t.done; assert.deepEqual(t.applied, ['light']);
  t.cl.advance(5000); await tick(); assert.deepEqual(t.applied, ['light']);
});

test('no appearance service: the fallback, once', async () => {
  const t = setup(undefined); await t.done; assert.deepEqual(t.applied, ['dark']);
});

test('a failing theme.get gives the fallback at once and nothing later', async () => {
  const t = setup(() => Promise.reject({ code: 'unavailable' })); await t.done;
  assert.deepEqual(t.applied, ['dark']);
  t.cl.advance(5000); await tick(); assert.deepEqual(t.applied, ['dark']);
});

test('a theme that answers after the wait is applied when it arrives (fails if the late answer is dropped)', async () => {
  let answer!: (t: ThemeInfo) => void;
  const t = setup(() => new Promise<ThemeInfo>(r => { answer = r; }));
  t.cl.advance(1000); await t.done;
  assert.deepEqual(t.applied, ['dark'], 'the fallback after the wait');
  answer(LIGHT); await tick();
  assert.deepEqual(t.applied, ['dark', 'light']);
});

test('a late failure changes nothing', async () => {
  let fail!: (e: unknown) => void;
  const t = setup(() => new Promise<ThemeInfo>((_r, j) => { fail = j; }));
  t.cl.advance(1000); await t.done; fail({ code: 'unavailable' }); await tick();
  assert.deepEqual(t.applied, ['dark']);
});

test('a late theme.get answer does not overwrite a newer theme.changed', async () => {
  let answer!: (t: ThemeInfo) => void;
  const t = setup(() => new Promise<ThemeInfo>(r => { answer = r; }));
  t.cl.advance(1000); await t.done;
  t.flags.newer = true;   // theme.changed arrived and was applied by the page
  answer(LIGHT); await tick();
  assert.deepEqual(t.applied, ['dark'], 'the stale answer is ignored');
});

test('theme.changed during the wait, then a get answer before the wait ends: the old answer does not overwrite it', async () => {
  let answer!: (t: ThemeInfo) => void;
  const t = setup(() => new Promise<ThemeInfo>(r => { answer = r; }));
  t.flags.newer = true;   // theme.changed applied by the page
  answer(FALLBACK_THEME); await t.done;
  assert.deepEqual(t.applied, [], 'the older get answer is not applied');
});

test('theme.changed during the wait and a slow get: the fallback is not applied over it', async () => {
  const t = setup(() => new Promise<ThemeInfo>(() => undefined));
  t.flags.newer = true;
  t.cl.advance(1000); await t.done;
  assert.deepEqual(t.applied, [], 'no fallback over the changed theme');
});

test('M15 motion: the typed host level wins; none sent follows prefers-reduced-motion', async () => {
  const { motionOf } = await import('../src/pages/theme-view.js');
  assert.equal(FALLBACK_THEME.motion, 'full');
  assert.equal(motionOf(FALLBACK_THEME), 'off', 'no real theme yet: the fallback never lets the ring play');
  assert.equal(mapMotion(motionOf(FALLBACK_THEME), () => false, true), 'off', 'and the Map cuts');
  assert.equal(motionOf({ ...FALLBACK_THEME }), 'full', 'a host theme that happens to equal the fallback keeps its own level');
  assert.equal(motionOf({ ...FALLBACK_THEME, motion: undefined } as never), null);
  assert.equal(motionOf({ ...FALLBACK_THEME, motion: 'reduced' }), 'reduced');
  assert.equal(motionOf({ ...FALLBACK_THEME, motion: 'off' }), 'off');
  assert.equal(motionOf({ ...FALLBACK_THEME, motion: 'weird' } as never), null);
});
