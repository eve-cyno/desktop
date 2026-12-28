import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ThemeInfo } from '@eve-cyno/plugin-api';
import { themeVars } from '../src/logic/theme.js';

const T = (own = '#0e1015'): ThemeInfo => ({
  id: 'cyno', name: 'Cyno', scheme: 'dark', density: 'normal',
  colors: { window: '#111111', background: '#222222', surface: '#333333', raised: '#444444', line: '#555555', text: '#eeeeee', textMuted: '#cccccc', textDim: '#999999', ok: '#00ff00', warn: '#ffff00', bad: '#ff0000', own },
  radius: 6, fonts: { display: 'D', body: 'B', mono: 'M' }, motion: 'full',
});

test('themeVars maps ThemeInfo to the --mo-* variables one to one', () => {
  const v = themeVars(T());
  assert.equal(v['--mo-window'], '#111111'); assert.equal(v['--mo-bg'], '#222222'); assert.equal(v['--mo-own'], '#0e1015');
  assert.equal(v['--mo-text-muted'], '#cccccc'); assert.equal(v['--mo-radius'], '6px');
  assert.equal(v['--mo-font-display'], 'D'); assert.equal(v['--mo-font-mono'], 'M');
  for (const k of Object.keys(v)) assert.match(k, /^--mo-[a-z-]+$/);
});

test('--mo-pri-ink is white on a dark own colour and the page background on a light one', () => {
  assert.equal(themeVars(T('#101010'))['--mo-pri-ink'], '#ffffff');
  assert.equal(themeVars(T('#f0f0a0'))['--mo-pri-ink'], '#222222');
  assert.equal(themeVars(T('red'))['--mo-pri-ink'], 'var(--mo-bg)');
});
