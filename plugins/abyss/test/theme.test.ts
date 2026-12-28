import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ThemeInfo } from '@eve-cyno/plugin-api';
import { themeVars } from '../src/logic/theme.js';

const T = (own = '#0e1015'): ThemeInfo => ({
  id: 'cyno', name: 'Cyno', scheme: 'dark', density: 'normal',
  colors: { window: '#111111', background: '#222222', surface: '#333333', raised: '#444444', line: '#555555', text: '#eeeeee', textMuted: '#cccccc', textDim: '#999999', ok: '#00ff00', warn: '#ffff00', bad: '#ff0000', own },
  radius: 6, fonts: { display: 'D', body: 'B', mono: 'M' }, motion: 'full',
});

test('themeVars maps ThemeInfo to the --ab-* variables one to one', () => {
  const v = themeVars(T());
  assert.equal(v['--ab-window'], '#111111'); assert.equal(v['--ab-bg'], '#222222'); assert.equal(v['--ab-own'], '#0e1015');
  assert.equal(v['--ab-text-muted'], '#cccccc'); assert.equal(v['--ab-radius'], '6px');
  assert.equal(v['--ab-font-display'], 'D'); assert.equal(v['--ab-font-mono'], 'M');
  for (const k of Object.keys(v)) assert.match(k, /^--ab-[a-z-]+$/);
});

test('--ab-pri-ink is white on a dark own colour and the page background on a light one', () => {
  assert.equal(themeVars(T('#101010'))['--ab-pri-ink'], '#ffffff');
  assert.equal(themeVars(T('#f0f0a0'))['--ab-pri-ink'], '#222222');
  assert.equal(themeVars(T('red'))['--ab-pri-ink'], 'var(--ab-bg)');
});
