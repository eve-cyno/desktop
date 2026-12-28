// One helper puts a count in front of a noun in the number the count asks for ("1 job, 8 nodes", never "1 jobs").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { counted } from '../src/plural.js';

test('counted: one takes the singular, every other count the plural', () => {
  assert.equal(counted(1, 'job'), '1 job');
  assert.equal(counted(0, 'job'), '0 jobs');
  assert.equal(counted(8, 'node'), '8 nodes');
  assert.equal(counted(1n, 'run'), '1 run');
  assert.equal(counted(2n, 'run'), '2 runs');
});

test('counted: an irregular plural and a shown text (a grouped number) keep the count that picks the form', () => {
  assert.equal(counted(1, 'leaf', 'leaves'), '1 leaf');
  assert.equal(counted(3, 'leaf', 'leaves'), '3 leaves');
  assert.equal(counted(1200, 'run', undefined, '1,200'), '1,200 runs');
  assert.equal(counted(1, 'run', undefined, '1'), '1 run');
});

// The source tree, from build/test: no ui string writes a count straight before a plural noun the count may make wrong.
const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src');
const files = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : []; });
const NOUNS = ['jobs', 'nodes', 'types', 'runs', 'items', 'profiles', 'seconds', 'leaves', 'slots', 'lines', 'days', 'characters', 'structures', 'places'];
/** Interpolations before such a noun that are no count: a verb ("Show jobs") or a name ("Avatar jobs, exact"). */
// \${list} runs: a list of different values ("10 and 1 runs"), not one count; jobs.ts counts only the jobs in front of it.
const NOT_COUNTS = [/^\$\{isOpen \? 'Hide' : 'Show'\}/, /\?\? 'Matched'\}/, /^\$\{list\} runs/];

test('no count meets a plural noun outside the helper in src/ui and src/prices', () => {
  const hits: string[] = [];
  const re = new RegExp(String.raw`\$\{[^}]+\} (?:${NOUNS.join('|')})\b`, 'g');
  for (const f of files(SRC).filter((p) => /[/\\](ui|prices)[/\\]/.test(p))) {
    readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*)/.test(line)) return;
      for (const m of line.matchAll(re)) if (!NOT_COUNTS.some((x) => x.test(m[0]))) hits.push(`${f.slice(SRC.length + 1)}:${i + 1}: ${m[0]}`);
    });
  }
  assert.deepEqual(hits, []);
});
