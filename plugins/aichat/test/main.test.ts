// The page entry: it wires the real eveCyno global and the history of the page to the app and the view, and applies the host theme.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeAi, FakeData } from './fakes.js';
import { all, makeDom, one } from './fakedom.js';
import { tick } from './rig.js';

test('main.ts mounts the chat into #ac-root, applies the theme and the density, and starts the app on the real wiring', async () => {
  const dom = makeDom();
  const props = new Map<string, string>();
  const root = dom.root;
  const ai = new FakeAi([]);
  const data = new FakeData();
  let onChanged: ((t: unknown) => void) | null = null;
  const theme = (density: string) => ({
    id: 'cyno', name: 'Cyno', scheme: 'light', density, radius: 7,
    colors: { window: '#111111', background: '#222222', surface: '#333333', raised: '#444444', line: '#555555', text: '#eeeeee', textMuted: '#dddddd', textDim: '#cccccc', ok: '#00ff00', warn: '#ffff00', bad: '#ff0000', own: '#4aa3ff' },
    fonts: { display: 'D', body: 'B', mono: 'M' },
  });
  Object.assign(globalThis, {
    document: Object.assign(dom.doc, { documentElement: { style: { setProperty: (k: string, v: string) => props.set(k, v) } }, getElementById: (id: string) => (id === 'ac-root' ? root : null) }),
    window: dom.win,
    eveCyno: { ai, dataapi: data, storage: {}, theme: { get: async () => theme('compact'), onChanged: (h: (t: unknown) => void) => { onChanged = h; } } },
  });
  await import('../src/pages/main.js');
  await tick(10);
  assert.ok(one(root, 'conv-pane'), 'the view is mounted');
  assert.equal(ai.providerCalls >= 1, true, 'the app started and asked providers()');
  assert.deepEqual(one(root, 'pick-provider').childNodes.map((o) => o.textContent), ['Anthropic (default)']);
  assert.equal(props.get('--ac-bg'), '#222222');
  assert.equal(props.get('--ac-radius'), '7px');
  assert.equal(props.get('--ac-own'), '#4aa3ff');
  assert.equal(props.get('color-scheme'), 'light');
  assert.equal(root.getAttribute('data-density'), 'compact');
  // the page has no IndexedDB here: the history says so with its fixed sentence, and the chat still works
  assert.equal(one(root, 'hist-error').getAttribute('data-op'), 'read');
  assert.equal(one(root, 'hist-error-message').textContent, 'The history could not be read.');
  assert.equal(root.hasAttribute('data-motion'), false, 'a host that sends no motion leaves the attribute off (the CSS follows the system)');
  onChanged!(theme('normal'));
  assert.equal(root.getAttribute('data-density'), 'normal');
  onChanged!({ ...theme('normal'), motion: 'off' });
  assert.equal(root.getAttribute('data-motion'), 'off');
  onChanged!({ ...theme('normal'), motion: 'full' });
  assert.equal(root.getAttribute('data-motion'), 'full');
  onChanged!(theme('normal'));
  assert.equal(root.hasAttribute('data-motion'), false, 'applyTheme removes the attribute when the level is gone');
  assert.equal(all(root, 'send').length, 1);
});

test('main.ts registers the five ask methods at boot when the host grants services, and starts without a call to evecyno.fit', async () => {
  const { FakeServices } = await import('./fakes.js');
  const dom = makeDom();
  const svc = new FakeServices();
  const ai = new FakeAi([]);
  Object.assign(globalThis, {
    document: Object.assign(dom.doc, { documentElement: { style: { setProperty: () => undefined } }, getElementById: (id: string) => (id === 'ac-root' ? dom.root : null) }),
    window: dom.win,
    eveCyno: { ai, dataapi: new FakeData(), storage: {}, services: svc, theme: { get: () => new Promise(() => undefined), onChanged: () => undefined } },
  });
  const spec: string = '../src/pages/main.js?services'; // a fresh copy of the page module
  await import(spec);
  assert.deepEqual([...svc.handlers.keys()].sort(), ['askCancel', 'askInfo', 'askReply', 'askStart', 'askStatus'].map((m) => `evecyno.aichat.${m}`).sort());
  assert.deepEqual(svc.calls, []);
});
