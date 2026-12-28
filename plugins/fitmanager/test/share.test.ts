// The share gate: page memory only. `needed` is set by markNeeded() alone; nothing is ever written to storage.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createShareGate } from '../src/service/share.js';
import { createSessionRefs } from '../src/service/refs.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const NAMES: Record<number, string> = { 9990001: 'Fixture Pilot A', 9990002: 'Fixture Pilot B' };
const mk = () => { const refs = createSessionRefs(); const gate = createShareGate({ refs, labelOf: (id) => NAMES[id] ?? null }); return { refs, gate }; };

describe('share gate', () => {
  test('nothing is shared and not needed at the start', () => {
    const { gate } = mk();
    assert.equal(gate.needed, false);
    assert.equal(gate.isShared(9990001), false);
    assert.deepEqual(gate.list(), []);
  });

  test('D19: needed is set only by markNeeded(); sharing, unsharing and stopAll leave it alone', () => {
    const { gate } = mk();
    gate.share(9990001); gate.unshare(9990001); gate.share(9990002); gate.stopAll();
    assert.equal(gate.needed, false);
    gate.markNeeded();
    assert.equal(gate.needed, true);
    gate.markNeeded();
    assert.equal(gate.needed, true);
    gate.stopAll();
    assert.equal(gate.needed, true, 'the flag lasts the page session');
  });

  test('share, unshare, stopAll, isShared', () => {
    const { gate } = mk();
    gate.share(9990001); gate.share(9990002);
    assert.equal(gate.isShared(9990001), true);
    gate.unshare(9990001);
    assert.equal(gate.isShared(9990001), false);
    assert.equal(gate.isShared(9990002), true);
    gate.stopAll();
    assert.equal(gate.isShared(9990002), false);
    assert.deepEqual(gate.list(), []);
  });

  test('list gives the session ref and the display name, never the id; refs map back through the same refs', () => {
    const { gate, refs } = mk();
    gate.share(9990001); gate.share(9990002);
    const l = gate.list();
    assert.deepEqual(l.map((x) => x.label), ['Fixture Pilot A', 'Fixture Pilot B']);
    assert.equal(refs.charId(l[0]!.ref), 9990001);
    assert.ok(!JSON.stringify(l).includes('999000'));
  });

  test('a character without a name is listed with an empty label', () => {
    const { gate } = mk();
    gate.share(42);
    assert.deepEqual(gate.list().map((x) => x.label), ['']);
  });

  test('onChange fires on a real change only, and its handler can be removed', () => {
    const { gate } = mk();
    let n = 0;
    const off = gate.onChange(() => { n++; });
    gate.share(9990001); assert.equal(n, 1);
    gate.share(9990001); assert.equal(n, 1, 'already shared');
    gate.unshare(9990002); assert.equal(n, 1, 'was not shared');
    gate.unshare(9990001); assert.equal(n, 2);
    gate.stopAll(); assert.equal(n, 2, 'nothing to stop');
    gate.share(9990001); gate.share(9990002); gate.stopAll(); assert.equal(n, 5);
    off();
    gate.share(9990001); assert.equal(n, 5);
  });

  test('markNeeded notifies once, when the flag flips', () => {
    const { gate } = mk();
    let n = 0;
    gate.onChange(() => { n++; });
    gate.markNeeded(); gate.markNeeded();
    assert.equal(n, 1);
  });

  test('nothing is written to storage: share.ts and refs.ts name no storage API, and the gate runs with every browser store trapped', () => {
    const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'service');
    for (const f of ['share.ts', 'refs.ts']) {
      const src = readFileSync(join(dir, f), 'utf8');
      assert.ok(!/storage|indexedDB|localStorage|sessionStorage|\bstore\b/i.test(src), f);
    }
    const g = globalThis as Record<string, unknown>;
    const saved = ['localStorage', 'sessionStorage', 'indexedDB'].map((k) => [k, Object.getOwnPropertyDescriptor(g, k)] as const);
    let touched = 0;
    for (const [k] of saved) Object.defineProperty(g, k, { configurable: true, get() { touched++; return undefined; } });
    try {
      const { gate } = mk();
      gate.markNeeded(); gate.share(9990001); gate.share(9990002); gate.unshare(9990001); gate.list(); gate.stopAll();
    } finally {
      for (const [k, d] of saved) { if (d) Object.defineProperty(g, k, d); else delete g[k]; }
    }
    assert.equal(touched, 0);
  });
});
