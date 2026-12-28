// Pin: the plugin's structure-market pacing reads its numbers from the broker. The broker pauses a plugin when
// its structure 403s (/universe/structures/{id} and /markets/structures/{id}, one window) reach StructureDenyBudget within ErrorWindow
// (cynod/internal/broker/budget.go). The plugin's constants and the fake ESI's budget are pinned to that source, so a broker change fails here first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DENY_WINDOW_MS, LOOKUPS_PER_WINDOW, MARKET_DENY_PER_WINDOW, STRUCTURE_DENY_BUDGET, WINDOW_MS } from '../src/logic/structures.js';
import { STRUCTURE_DENY_BUDGET as FAKE_STRUCTURE_DENY_BUDGET } from './fakes/esi.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..'); // build/test -> plugins/assets -> repo
const BUDGET_GO = join(ROOT, 'cynod', 'internal', 'broker', 'budget.go');
const BROKER_GO = join(ROOT, 'cynod', 'internal', 'broker', 'broker.go');

test('pin: StructureDenyBudget and ErrorWindow in budget.go are the plugin\'s STRUCTURE_DENY_BUDGET and DENY_WINDOW_MS, and the fake broker\'s budget', () => {
  const src = readFileSync(BUDGET_GO, 'utf8');
  const budget = /^\s*StructureDenyBudget\s*=\s*(\d+)\s*$/m.exec(src);
  const window = /^\s*ErrorWindow\s*=\s*(\d+)\s*\*\s*time\.Second\b/m.exec(src);
  assert.ok(budget, 'StructureDenyBudget = <n> in budget.go');
  assert.ok(window, 'ErrorWindow = <n> * time.Second in budget.go');
  assert.equal(STRUCTURE_DENY_BUDGET, Number(budget[1]));
  assert.equal(DENY_WINDOW_MS, Number(window[1]) * 1000);
  // The name lookups' share (LOOKUPS_PER_WINDOW) is counted over their own window WINDOW_MS: it is a share of the broker's window only while the two are equal.
  assert.equal(WINDOW_MS, DENY_WINDOW_MS, 'the name-lookup window is the broker\'s ErrorWindow');
  assert.equal(FAKE_STRUCTURE_DENY_BUDGET, Number(budget[1]), 'the fake ESI pauses at the same count');
  // The 20th 403 pauses (the window is compared with `>=` after the new entry is added): hence the `- 1` of MARKET_DENY_PER_WINDOW.
  assert.match(src, /if len\(\*window\) >= limit \{/);
  assert.equal(MARKET_DENY_PER_WINDOW, STRUCTURE_DENY_BUDGET - 1 - LOOKUPS_PER_WINDOW);
  assert.equal(MARKET_DENY_PER_WINDOW, 14, 'plan 3b item 12: 20 - 1 - 5');
});

test('pin: the structure market shares the deny window with the name lookups (broker.go structureDenyTemplates)', () => {
  const src = readFileSync(BROKER_GO, 'utf8');
  const m = /var structureDenyTemplates = map\[string\]bool\{([\s\S]*?)\n\}/.exec(src);
  assert.ok(m, 'structureDenyTemplates in broker.go');
  const set = [...m[1]!.matchAll(/"([^"]+)":\s*true/g)].map((x) => x[1]).sort();
  assert.deepEqual(set, ['/markets/structures/{structure_id}', '/universe/structures/{structure_id}']);
});
