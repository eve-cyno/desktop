// stock held for a higher-priority project reads "set aside" in user-facing text; "reserved" is gone from string literals (the Reserve
// setting keeps its name, and the engine code key `reserved_elsewhere` stays).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BLOCK_REASON, blockReason } from '../src/ui/codes.js';

const ui = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'ui');
const FILES = ['tree.ts', 'codes.ts', 'wizard-late.ts', 'materials.ts', 'projects.ts'];
/** Allowed literals that contain "reserved": none besides the engine code key (and `data-t` ids, which are not shown). */
const ALLOWED = new Set<string>(['reserved_elsewhere', 'reserved-by', 'reserved-chip', 'reserved']);

/** The string literals of a TS source (comments dropped first), as raw text. */
function literals(src: string): string[] {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => (/^\s*\/\//.test(l) ? '' : l.replace(/\s\/\/\s.*$/, ''))).join('\n');
  return [...code.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? '');
}

test('UX-I-14 the reserved_elsewhere reason says "set aside"', () => {
  assert.equal(BLOCK_REASON['reserved_elsewhere'], 'The stock is set aside for a higher-priority project');
  assert.equal(blockReason('reserved_elsewhere'), 'The stock is set aside for a higher-priority project');
});

test('UX-I-14 no user-facing string literal in the stock UI files says "reserved"', () => {
  const bad: string[] = [];
  for (const f of FILES) for (const s of literals(readFileSync(join(ui, f), 'utf8'))) if (/reserved/i.test(s) && !ALLOWED.has(s)) bad.push(`${f}: ${s}`);
  assert.deepEqual(bad, []);
});
