// The acceptance rule, rank and capacitor-warning rule, on test/fixtures/acceptance-vectors.json: a byte copy of the data module's
// fit/solve/testdata/acceptance-vectors.json at the pinned data sha 4147b31 (the cynod test TestAcceptanceVectorsMatchPlugin compares the two).
// Every vector is checked; a vector file that is missing or has a section short of its count fails the test, it never skips.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLUGIN_ROOT } from './boards.js';
import { accept, better, capacitorWarn, fallback, objective, round9, signedPercent, type Kind, type Policy, type Rank } from '../src/logic/acceptance.js';

interface Stats { dps: number; ehp: number; capStable: boolean; valid?: boolean }
interface Vectors {
  version: number;
  fallback: Array<{ kind: Kind; policy: Policy }>;
  accept: Array<{ name: string; kind: Kind; policy: Policy; b1: Stats; b2: Stats; cand: Stats; expect: { accepted: boolean; gatesMet: boolean; objective: number } }>;
  percent: Array<{ cand: number; base: number; text: string }>;
  capWarn: Array<{ name: string; b2CapStable: boolean; capStable: boolean; warn: boolean; b2StablePct?: number; stablePct?: number; b2SecondsToEmpty?: number; secondsToEmpty?: number }>;
  rank: Array<{ name: string; kind: Kind; a: Rank; b: Rank; aBetter: boolean }>;
}
const path = join(PLUGIN_ROOT, 'test', 'fixtures', 'acceptance-vectors.json');
const v = JSON.parse(readFileSync(path, 'utf8')) as Vectors;
const ev = (s: Stats) => ({ dps: s.dps, ehp: s.ehp, capStable: s.capStable, valid: s.valid ?? true });

test('the vector file is schema v1 and every section has its cases', () => {
  assert.equal(v.version, 1);
  assert.equal(v.fallback.length, 3);
  assert.ok(v.accept.length >= 21);
  assert.ok(v.percent.length >= 9);
  assert.equal(v.capWarn.length, 12);
  assert.ok(v.rank.length >= 19);
});
test('fallback policy per kind equals the vectors', () => {
  for (const c of v.fallback) assert.deepEqual(fallback(c.kind), c.policy, c.kind);
});
test('accept: every vector (accepted, gatesMet, objective after rounding)', () => {
  for (const c of v.accept) {
    const got = accept(c.policy, ev(c.b1), ev(c.b2), ev(c.cand));
    assert.equal(got.accepted, c.expect.accepted, `${c.name}: accepted`);
    assert.equal(got.gatesMet, c.expect.gatesMet, `${c.name}: gatesMet`);
    assert.equal(round9(got.objective), round9(c.expect.objective), `${c.name}: objective`);
  }
});
test('percent: signed text with U+2212, empty when the base is 0 or less', () => {
  for (const c of v.percent) {
    const got = signedPercent(c.cand, c.base);
    assert.equal(got ?? '', c.text, `${c.cand}/${c.base}`);
  }
});
test('capWarn: every vector (12 cases), thresholds 1.0 point and 5 %', () => {
  for (const c of v.capWarn) {
    const b2 = { capStable: c.b2CapStable, stablePct: c.b2StablePct ?? 0, secondsToEmpty: c.b2SecondsToEmpty ?? 0 };
    const got = { capStable: c.capStable, stablePct: c.stablePct ?? 0, secondsToEmpty: c.secondsToEmpty ?? 0 };
    assert.equal(capacitorWarn(b2, got), c.warn, c.name);
  }
});
test('rank: every vector, and the reverse is not better', () => {
  for (const c of v.rank) {
    assert.equal(better(c.kind, c.a, c.b), c.aBetter, c.name);
    if (c.aBetter) assert.equal(better(c.kind, c.b, c.a), false, `${c.name} (reverse)`);
  }
});
test('rank: officers count is absent = 0, a priced result ranks before an unpriced one, equal ranks are not better', () => {
  const r = (o: Partial<Rank>): Rank => ({ changed: 1, downgrades: 0, objective: 1, price: 0, hasPrice: false, typeIds: [1], ...o });
  assert.equal(better('refit', r({ officers: 0 }), r({})), false);
  assert.equal(better('refit', r({ hasPrice: true, price: 9 }), r({})), true);
  assert.equal(better('refit', r({}), r({ hasPrice: true, price: 9 })), false);
  assert.equal(better('convert', r({}), r({})), false);
});
test('round9 and objective: ten significant digits; a base of 0 or less is skipped, none gives 1', () => {
  assert.equal(round9(0.1 + 0.2), 0.3);
  assert.equal(round9(0), 0);
  assert.equal(objective({ dps: 0, ehp: 0, capStable: true, valid: true }, { dps: 5, ehp: 5, capStable: true, valid: true }), 1);
  assert.equal(objective({ dps: 100, ehp: 0, capStable: true, valid: true }, { dps: 90, ehp: 1, capStable: true, valid: true }), 0.9);
});
