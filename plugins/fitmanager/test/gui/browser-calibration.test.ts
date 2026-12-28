// Module browser: a rig row shows its calibration cost in a Cal column; it has no CPU or PG, so those cells stay empty (never "0 tf / 0 MW").
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeEngine } from '../../src/engine/fake.js';
import type { App } from '../../src/app/app.js';
import { createBrowser } from '../../src/pages/browser-view.js';
import { manualClock } from '../clock.js';
import { makeDom, byClass, byRole } from '../fakedom.js';
import { asDoc, rifter, mod } from './railrig.js';

describe('module browser calibration', () => {
  test('rig rows carry calibration in the Cal column; module rows leave it empty', async () => {
    const clock = manualClock(); const engine = createFakeEngine();
    const { doc, root } = makeDom();
    for (const group of ['rig', 'high'] as const) {
      const b = createBrowser({
        app: { engine: () => engine } as unknown as App, doc: asDoc(doc), clock,
        target: () => ({ group, index: 0 }), fit: () => rifter(mod('200mm AutoCannon II', 'high', 0)), hullName: () => 'Rifter', add: async () => undefined, close: () => undefined,
      });
      root.appendChild(b.el as never);
      await clock.flush();
      await clock.advance(5000);
      const heads = byClass(b.el as never, 'is-cols')[0]!.children.map((c) => c.textContent);
      assert.deepEqual(heads, ['', 'Module', 'CPU', 'PG', 'Cal', 'ΔDPS', 'ΔEHP']);
      const rows = byRole(b.el as never, 'option');
      assert.ok(rows.length > 0, group);
      for (const row of rows) {
        const m = byClass(row, 'fm-meta');
        const [cpu, pg, cal] = m.map((n) => n.textContent);
        if (group === 'rig') { assert.equal(cpu, ''); assert.equal(pg, ''); assert.match(cal!, /^\d+$/, 'calibration'); }
        else { assert.match(cpu!, / tf$/); assert.equal(cal, ''); }
      }
      b.destroy();
    }
  });
});
