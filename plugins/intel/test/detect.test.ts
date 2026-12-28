import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DETECT_DSCAN, DETECT_LOCAL, detect, splitChat } from '../src/logic/detect.js';
import { fixtureLines } from './bundled.js';

const off = { local: false, dscan: false };

test('both detectors stay off until a real sample exists', () => {
  assert.equal(DETECT_LOCAL, false); assert.equal(DETECT_DSCAN, false);
});
test('every fixture report passes as intel', () => {
  for (const row of fixtureLines()) {
    if (row.kind !== 'report' && row.kind !== 'clear') continue;
    assert.equal(detect(row.text, off).kind, 'intel', row.text);
  }
});
test('with the flags off a two-line list is never local', () => {
  const k = detect('Pilot One\nPilot Two', off).kind;
  assert.ok(k === 'intel' || k === 'other', k);
});
test('a bare URL and an empty text are other; prose and code are for the parser (app.test.ts)', () => {
  for (const t of ['https://example.com/some/page', '', '   \n  ']) {
    const d = detect(t, off);
    assert.equal(d.kind, 'other', t); assert.deepEqual(d.lines, []);
  }
});
test('real report shapes are not refused for how they look', () => {
  for (const t of ['O-ZXUV  Pilot1 on the gate in a sabre.', 'G95F-H => 1DQ1-A Pilot1', 'G95F-H +5;', 'return to G95F-H now']) assert.equal(detect(t, off).kind, 'intel', t);
});
test('a long text is other, and so is one over the 16 KiB limit, at once', () => {
  assert.equal(detect(Array(40).fill('word').join(' '), off).kind, 'other');
  assert.equal(detect('x'.repeat(301), off).kind, 'other');
  const started = performance.now();
  assert.equal(detect(`[ 2026.10.30 12:33:45 ] ${'a '.repeat(600_000)}`, off).kind, 'other');
  assert.ok(performance.now() - started < 100);
});
test('lines that are not intel fall out, the total still counts them', () => {
  const d = detect('G95F-H +3\nhttps://example.com/page\n\nsome words', off);
  assert.deepEqual(d.lines, ['G95F-H +3', 'some words']); assert.equal(d.total, 3);
});
test('a line copied from the chat gives speaker, text and log time in UTC, others are all text', () => {
  assert.deepEqual(splitChat('[ 2026.10.30 12:33:45 ] Pilot One > G95F-H +3'), { speaker: 'Pilot One', text: 'G95F-H +3', at: Date.UTC(2026, 9, 30, 12, 33, 45) });
  assert.deepEqual(splitChat('G95F-H +3'), { speaker: '', text: 'G95F-H +3', at: null });
  assert.equal(detect('[ 2026.10.30 12:33:45 ] Pilot One > https://example.com/page', off).kind, 'other');
});
test('the unverified Local shape needs its flag, two lines and name-like lines', () => {
  const on = { local: true, dscan: false };
  assert.equal(detect('Pilot One\nPilot Two\nThird', on).kind, 'local');
  assert.equal(detect('Pilot One', on).kind, 'intel');
  assert.notEqual(detect('G95F-H +3\nPilot Two', on).kind, 'local');
});
