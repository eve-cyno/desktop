// The Fenris Creations disclaimer (board-legal-2026-11-10): the Fit window carries it as the last in-flow child of the root, under the status lines, in every state
// the shell draws (library ready, library failed, no characters granted). Its wording is the host About page's, byte for byte.
import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLUGIN_ROOT } from './boards.js';
import { FIT_A, byClass, byRole, fmRig, row, seedLocal, type FmOpts } from './rig.js';
import { resetRecord, type FakeNode } from './fakedom.js';

/** Overlays (a dialog scrim, a menu float) are absolute and come after the disclaimer in the DOM; the claim is about what is in flow. */
const inFlow = (kids: FakeNode[]): FakeNode[] => kids.filter((k) => !k.classList.contains('fm-scrim') && !k.classList.contains('fm-float'));

const FC = 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.';

beforeEach(() => resetRecord());
describe('FC disclaimer', () => {
  test('the text is the host About page text', () => {
    const host = readFileSync(join(PLUGIN_ROOT, '..', '..', 'host', 'renderer', 'host', 'index.html'), 'utf8');
    assert.ok(host.includes(`>${FC}<`), 'host About text changed: update strings.ts and board-legal together');
  });

  for (const [name, opts] of [['library ready', {}], ['no characters granted', { granted: [] }], ['no characters namespace', { granted: null }]] as Array<[string, FmOpts]>) {
    test(`last child of the root with a status line (${name})`, async () => {
      const r = await fmRig(opts);
      try {
        const kids = inFlow(r.root.children);
        const last = kids[kids.length - 1]!;
        assert.ok(last.classList.contains('fm-legal'), `last child is ${last.className}`);
        assert.equal(last.textContent, FC);
        assert.equal(last.getAttribute('role'), 'contentinfo');
        assert.equal(byClass(r.root, 'fm-legal').length, 1);
        const status = byClass(r.root, 'fm-status');
        if (status.length > 0) assert.ok(kids.indexOf(status[status.length - 1]!) < kids.indexOf(last), 'status lines stay above the disclaimer');
      } finally { r.done(); }
    });
  }

  test('with the delete dialog open the disclaimer is still the last in-flow child; the scrim comes after it and is not in flow', async () => {
    const r = await fmRig({ granted: [] });
    try {
      await seedLocal(r, FIT_A);
      await r.app.expand('root:local'); await r.app.expand('folder:@unfiled'); await r.step('opened');
      const fit = row(r.root, /Alpha/); fit.focus(); fit.key('Delete'); await r.step('Delete key');
      assert.equal(byRole(r.root, 'alertdialog').length, 1, 'the dialog is open');
      const all = r.root.children;
      const kids = inFlow(all);
      // Catches: a claim that the disclaimer is the DOM's last child, which an open scrim makes false; what holds is the last in-flow child.
      assert.ok(kids[kids.length - 1]!.classList.contains('fm-legal'), kids.map((k) => k.className).join(' | '));
      assert.equal(all.filter((k) => k.classList.contains('fm-legal')).length, 1);
          } finally { r.done(); }
  });
});
