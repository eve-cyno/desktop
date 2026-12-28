// A close call is a node whose build and buy costs are within 5 % of each other.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc } from './fakedom.js';
import type { El } from './fakedom.js';
import type { FNode } from '../src/ui/wizard-plan.js';
import { buildHint, closeCall, closeNote } from '../src/ui/close.js';

(globalThis as { document: unknown }).document = doc;
const n = (buildCost: bigint | null, buyCost: bigint | null): FNode => ({ key: 'k', typeId: 1, kind: 'manufacturing', activity: 1, depth: 1, demand: 1, stock: 0, buildCost, buyCost });

test('closeCall: exactly 5 % apart is a close call, one hundredth more is not', () => {
  assert.deepEqual(closeCall(n(95_00n, 100_00n)), { pick: 'build', saves: 5_00n, pct: 5 });
  assert.equal(closeCall(n(94_99n, 100_00n)), null);
  assert.deepEqual(closeCall(n(100_00n, 95_00n)), { pick: 'buy', saves: 5_00n, pct: 5 });
});

test('closeCall: equal costs build; a cost missing or zero is not a close call', () => {
  assert.equal(closeCall(n(100n, 100n))!.pick, 'build');
  assert.equal(closeCall(n(null, 100n)), null);
  assert.equal(closeCall(n(100n, null)), null);
  assert.equal(closeCall(n(0n, 0n)), null);
});

test('closeCall: the saving is a share of the dearer cost, to one decimal', () => {
  assert.equal(closeCall(n(977_00n, 1000_00n))!.pct, 2.3);
});

test('closeNote: Build says what it saves, Buy says building saves only n %, the price caveat is thin', () => {
  const built = closeNote(n(9_630_000_000_00n, 10_000_000_000_00n), false) as unknown as El;
  assert.match(built.textContent, /^Build · saves 370 M ISK \(3\.7 %\)/);
  const bought = closeNote(n(9_770_00n, 10_000_00n), true) as unknown as El;
  assert.match(bought.textContent, /^Buy · building saves only 2\.3 %/);
  assert.equal(closeNote(n(100n, 200n), false), null);
});

test('buildHint: tie is true only for the same cost', () => {
  assert.equal(buildHint(100_00n, 100_00n).tie, true);
  assert.equal(buildHint(96_00n, 100_00n).tie, false);   // close call with a cheaper side
  assert.equal(buildHint(80_00n, 100_00n).tie, false);
  assert.equal(buildHint(100_00n, 80_00n).tie, false);
  assert.equal(buildHint(null, 100_00n).tie, false);
});

test('KI-54: buildHint says that building needs the formulas and that they are counted, not that they are a second saving', () => {
  const f = (n: number, cost: bigint) => ({ n, cost });
  assert.equal(buildHint(10_390_000_00n, 1_250_000_00n, f(1, 9_250_000_00n)).text, 'Buy saves 9.14 M ISK (building needs a formula, 9.25 M ISK)');
  assert.equal(buildHint(10_390_000_00n, 1_250_000_00n, f(2, 9_250_000_00n)).text, 'Buy saves 9.14 M ISK (building needs 2 formulas, 9.25 M ISK)');
  assert.equal(buildHint(10_000_000_00n, 20_000_000_00n, f(1, 9_250_000_00n)).text, 'Build saves 10 M ISK (1 formula to buy counted, 9.25 M ISK)');
  assert.equal(buildHint(10_000_000_00n, 20_000_000_00n, f(2, 9_250_000_00n)).text, 'Build saves 10 M ISK (2 formulas to buy counted, 9.25 M ISK)');
  assert.equal(buildHint(100_000_00n, 97_000_00n, f(1, 5_000_00n)).text, 'Close call \u00b7 Buy saves 3,000 ISK (3.0 %; building needs a formula, 5,000 ISK)');
  assert.equal(buildHint(100_00n, 100_00n, f(1, 5_00n)).text, 'Close call \u00b7 Same cost (building needs a formula, 5 ISK)');
});
