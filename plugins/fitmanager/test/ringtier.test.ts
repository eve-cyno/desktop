import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLUGIN_ROOT } from './boards.js';

test('15b a filled ring chip draws no tier letter over its code; an empty chip keeps it', () => {
  const css = readFileSync(join(PLUGIN_ROOT, 'static', 'main.css'), 'utf8');
  assert.match(css, /\.fm-ring \.fm-slot:not\(\.is-pic\):not\(\.is-empty\)::after\{display:none\}/);
  assert.match(css, /\.fm-slot::after\{content:attr\(data-tier\)/);
});
