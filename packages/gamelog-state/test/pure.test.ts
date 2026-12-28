import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Runs from build/test and reads the TypeScript sources (the compiled files no longer show type-only imports).
const src = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src');

function specifiers(text: string): { spec: string; typeOnly: boolean }[] {
  const out: { spec: string; typeOnly: boolean }[] = [];
  const re = /\b(import|export)\s+(type\s+)?(?:[^'"`;]*?\bfrom\s*)?['"`]([^'"`]+)['"`]/g;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push({ spec: m[3]!, typeOnly: !!m[2] });
  for (const m of text.matchAll(/\bimport\s*\(\s*['"`]([^'"`]+)['"`]/g)) out.push({ spec: m[1]!, typeOnly: false });
  for (const m of text.matchAll(/\brequire\s*\(\s*['"`]([^'"`]+)['"`]/g)) out.push({ spec: m[1]!, typeOnly: false });
  return out;
}

test('pure: src imports only relative modules and type-only @eve-cyno/plugin-api, no node:', () => {
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
  assert.ok(files.length >= 3, 'the lifted sources are there');
  for (const f of files) {
    const text = readFileSync(join(src, f), 'utf8');
    for (const { spec, typeOnly } of specifiers(text)) {
      if (spec.startsWith('./') || spec.startsWith('../')) continue;
      assert.ok(spec === '@eve-cyno/plugin-api' && typeOnly, `${f}: import ${spec} is neither relative nor a type-only plugin-api import`);
    }
    assert.ok(!/\bnode:|\bprocess\s*\.|\bBuffer\b|\brequire\s*\(/.test(text), `${f}: uses Node`);
  }
});
