// The module browser searches once, DEBOUNCE_MS after the last keystroke, and a new search cancels the evaluations of the old one.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeEngine } from '../../src/engine/fake.js';
import type { App } from '../../src/app/app.js';
import type { EngineClient, ItemRow } from '../../src/engine/types.js';
import { createBrowser, DEBOUNCE_MS } from '../../src/pages/browser-view.js';
import { manualClock } from '../clock.js';
import { makeDom } from '../fakedom.js';
import { asDoc, rifter, mod } from './railrig.js';

describe('browser input debounce', () => {
  test('5 quick inputs make one search', async () => {
    const clock = manualClock(); const base = createFakeEngine(); const queries: Array<string | undefined> = [];
    const engine: EngineClient = { ...base, searchItems: (q) => { queries.push(q.query); return base.searchItems(q); } };
    const { doc, root } = makeDom();
    const b = createBrowser({
      app: { engine: () => engine } as unknown as App, doc: asDoc(doc), clock,
      target: () => null, fit: () => rifter(mod('200mm AutoCannon II', 'high', 0)), hullName: () => 'Rifter', add: async () => undefined, close: () => undefined,
    });
    root.appendChild(b.el as never);
    await clock.flush();
    assert.equal(queries.length, 1, 'the opening search');
    const input = b.el.querySelector('input') as unknown as { value: string; dispatch(t: string): void };
    for (const v of ['g', 'gy', 'gyr', 'gyro', 'gyros']) { input.value = v; input.dispatch('input'); await clock.advance(DEBOUNCE_MS - 50); }
    assert.equal(queries.length, 1, 'nothing yet');
    await clock.advance(60);
    assert.deepEqual(queries.slice(1), ['gyros']);
    b.destroy();
  });
});
