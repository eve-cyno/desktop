// The search board's samples draw the order of the code (My characters, Corporation, Alliance, Community, Local), notices included.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLUGIN_ROOT } from './boards.js';

const ORDER = ['My characters', 'Corporation', 'Alliance', 'Community', 'Local'];

test('every frame of the search board lists its groups in the code order, and the Community notice sits before Local', () => {
  const html = readFileSync(join(PLUGIN_ROOT, 'design', 'board-search-2026-11-03.html'), 'utf8');
  const main = html.slice(html.indexOf('<main>'));
  const frames = main.split('<div class="bd-cell">').slice(1);
  assert.ok(frames.length >= 10);
  for (const f of frames) {
    const names = [...f.matchAll(/class="fm-sr-g" role="presentation"><span>([^<]*)<\/span>/g)].map((m) => m[1]!);
    const at = names.map((n) => ORDER.indexOf(n));
    assert.ok(at.every((i) => i >= 0), names.join());
    assert.deepEqual([...at].sort((a, b) => a - b), at, `${f.slice(0, 60)}: ${names.join(' > ')}`);
  }
});
