// The host theme reaches the root of the shell: scheme and compact density, and a change while the page is open. Not a board check (the theme
// writes custom properties on the document element, which are not inline styles of the boards).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mount } from '../../src/pages/shell-view.js';
import { asDoc, asEl, rig, tick } from './shellrig.js';

describe('theme and density', () => {
  test('the host theme sets the scheme and the compact density on the root; a change follows', async () => {
    const r = await rig();
    const handlers: Array<(x: unknown) => void> = [];
    const theme = (density: 'normal' | 'compact', scheme: 'dark' | 'light') => ({
      scheme, density, radius: 4, fonts: { display: 'a', body: 'b', mono: 'c' },
      colors: { window: '#000000', background: '#000000', surface: '#000000', raised: '#000000', line: '#000000', text: '#ffffff', textMuted: '#ffffff', textDim: '#ffffff', ok: '#00ff00', warn: '#ffff00', bad: '#ff0000', own: '#0000ff' },
    });
    mount(asDoc(r.doc), asEl(r.root), r.app, { ...r.env, theme: { get: async () => theme('compact', 'dark') as never, onChanged: (h: (x: never) => void) => { handlers.push(h as never); } } });
    await tick();
    assert.equal(r.root.getAttribute('data-density'), 'compact'); assert.equal(r.root.getAttribute('data-scheme'), 'dark');
    handlers[0]!(theme('normal', 'light'));
    assert.equal(r.root.getAttribute('data-density'), 'normal'); assert.equal(r.root.getAttribute('data-scheme'), 'light');
  });
});

