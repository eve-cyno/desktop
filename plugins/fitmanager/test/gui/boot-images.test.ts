// The page start (pages/boot.ts, the testable body of main.ts) waits for the permission gate and hands the shell the image gate; the shell passes it to the editor.
// A closed gate draws no evetech img; an open one does. Dropping `images:` from boot or the shell, or the gate.ready await, fails here.
import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { PermissionGate } from '../../src/host.js';
import { bootPage } from '../../src/pages/boot.js';
import { mount } from '../../src/pages/shell-view.js';
import { byClass, resetRecord, type FakeNode } from '../fakedom.js';
import { RIFTER, asDoc, asEl, firstLocalRow, rig, seed, until, type Rig } from './shellrig.js';

beforeEach(() => resetRecord());

function gateOf(has: boolean, hold = false): PermissionGate & { open(): void; opened: boolean } {
  let open: () => void = () => undefined;
  const ready = hold ? new Promise<void>((r) => { open = r; }) : Promise.resolve();
  const g = {
    ready, opened: !hold, open: () => { g.opened = true; open(); },
    hasImages: () => has, hasSkills: () => has, hasImplants: () => has, hasClones: () => has,
    requestImages: async () => 'declined' as const, requestSkills: async () => 'declined' as const, requestImplants: async () => 'declined' as const, requestClones: async () => 'declined' as const, requestSkillsAndImplants: async () => 'declined' as const,
  };
  return g;
}
const srcs = (root: FakeNode): string[] => {
  const out: string[] = [];
  const walk = (n: FakeNode): void => { const s = n.getAttribute?.('src'); if (typeof s === 'string') out.push(s); for (const c of n.children) walk(c); };
  walk(root);
  return out;
};
const evetech = (r: Rig): string[] => srcs(r.root).filter((s) => s.includes('evetech'));
async function page(r: Rig, gate: PermissionGate): Promise<void> {
  await seed(r, RIFTER);
  const row = await firstLocalRow(r);
  const done = bootPage({ doc: asDoc(r.doc), root: asEl(r.root), gate, makeApp: async () => r.app, env: r.env });
  await done;
  await r.app.openRow(row);
  await until(() => srcs(r.root).some((s) => s.startsWith('hulls/')));
}

describe('the page start and the shell hand the image gate to the editor', () => {
  test('closed gate: no evetech img anywhere in the shell with a fit open', async () => {
    const r = await rig();
    await page(r, gateOf(false));
    assert.deepEqual(evetech(r), []);
  });
  test('open gate: the module icons come from the image server (so the closed result above is the gate, not an empty screen)', async () => {
    const r = await rig();
    await page(r, gateOf(true));
    await until(() => evetech(r).length > 0);
    assert.ok(evetech(r).some((s) => s.includes('icon?size=64')));
  });
  test('the shell is not mounted before gate.ready', async () => {
    const r = await rig();
    const gate = gateOf(false, true);
    let mounted = false;
    const done = bootPage({ doc: asDoc(r.doc), root: asEl(r.root), gate, makeApp: async () => r.app, env: r.env, mountShell: (...a) => { mounted = true; assert.equal(gate.opened, true, 'gate.ready had settled'); return mount(...a); } });
    await new Promise((res) => setTimeout(res, 20));
    assert.equal(mounted, false);
    gate.open();
    await done;
    assert.equal(mounted, true);
  });
  test('shell-view passes env.images to the editor (a closed gate reaches the editor: the Render request goes to that gate)', async () => {
    const r = await rig();
    let asked = 0;
    const gate = { ...gateOf(false), requestImages: async () => { asked++; return 'declined' as const; } };
    await seed(r, RIFTER);
    mount(asDoc(r.doc), asEl(r.root), r.app, { ...r.env, images: { has: gate.hasImages, request: gate.requestImages } });
    await r.app.openRow(await firstLocalRow(r));
    await until(() => byClass(r.root, 'fm-hull-mode').length > 0);
    byClass(r.root, 'fm-hull-mode').find((n) => n.getAttribute('data-mode') === 'render')!.click();
    assert.equal(asked, 1);
  });
});
