// Every signed ISK and percent figure of this plugin takes the real minus U+2212, never the hyphen-minus. This pins the formatters that draw
// a signed figure (compare deltas, the solver's percent, the Why drawer's percent, ISK), and scans the sources for a hyphen built in front of a value.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { changeOf, formatChange, DIRECTION, type StatKey } from '../src/logic/compare.js';
import { signedPercent as solverPercent } from '../src/logic/acceptance.js';
import { signedPercent as whyPercent } from '../src/logic/explain.js';
import { fmtIsk, fmtIskFull, MINUS } from '../src/logic/format.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const hyphenNumber = /(^|[^A-Za-z0-9])-\d/;            // "-5", " -23.4 M": a hyphen-minus in front of a figure

test('MINUS is U+2212', () => assert.equal(MINUS, '−'));

test('a fall in any compare row is drawn with U+2212 in the value and in the percentage', () => {
  for (const key of Object.keys(DIRECTION) as StatKey[]) {
    const c = changeOf(key, 1_000_000, 600_000);
    assert.equal(hyphenNumber.test(c.text), false, `${key}: ${c.text}`);
    assert.match(c.text, /−/, key);
  }
  assert.equal(hyphenNumber.test(formatChange(-4300, -6.3)), false);
});

test('the solver and Why percentages, and every ISK figure', () => {
  for (const s of [solverPercent(98, 100), solverPercent(1, 1000), whyPercent(-1.6), whyPercent(-0.04)]) { assert.ok(s !== null); assert.equal(hyphenNumber.test(s!), false, s!); }
  assert.equal(solverPercent(98, 100), '−2.0 %');
  assert.equal(whyPercent(-1.6), '−1.6 %');
  for (const n of [-0.6, -5, -999, -1500, -23_400_000, -4.2e9, -1e13]) { assert.equal(hyphenNumber.test(fmtIsk(n)), false, fmtIsk(n)); assert.equal(hyphenNumber.test(fmtIskFull(n)), false, fmtIskFull(n)); }
});

test('no source builds a hyphen-minus in front of a value (a template or string that starts a figure with "-")', () => {
  const offenders: string[] = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!p.endsWith('.ts')) continue;
      readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
        if (/[`'"]-\$\{/.test(line) && !p.endsWith('export.ts')) offenders.push(`${p.slice(root.length)}:${i + 1}: ${line.trim()}`);   // export.ts: the "-2-of-3" of a file name
      });
    }
  };
  walk(join(root, 'src'));
  assert.deepEqual(offenders, []);
});
