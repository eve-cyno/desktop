// The `budget-industry` perf step's harness: the demo's DEMO_READY waits for a hook that only mountShell draws (static
// main.html ships #in-root with the footer, so counting #in-root's elements alone reads >= 1 before the plugin runs), and budget.sh's `industry`
// profile is measured (no UNMEASURED line). Source and script checks only: the demo itself runs on the real desktop. That
// mountShell draws the hook is checked in shell.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pluginDir, probeFile, repoDir, shellHook } from './fakes/perfhook.js';

test('budget-industry: the hook the demo waits for is not in static main.html, so only mountShell can draw it', () => {
  const html = readFileSync(join(pluginDir, 'static', 'main.html'), 'utf8');
  assert.equal(html.includes(`data-t="${shellHook()}"`), false);
});

test('budget-industry: the demo probe counts #in-root only once the hook is in it', () => {
  assert.match(readFileSync(probeFile, 'utf8'), /querySelector\('\[data-t="\$\{SHELL_HOOK\}"\]'\)/);
});

test('budget.sh: the industry profile is measured: no UNMEASURED line, like abyss', () => {
  const d = mkdtempSync(join(tmpdir(), 'in-budget-'));
  try {
    const maps = join(d, 'maps');
    writeFileSync(maps, '');
    const run = (profile: string) => spawnSync('bash', [join(repoDir, 'tools', 'measure', 'budget.sh'), 'limits', profile, '--maps', maps], { encoding: 'utf8' });
    const ind = run('industry');
    assert.equal(ind.status, 0, ind.stderr);
    assert.equal(ind.stderr.includes('UNMEASURED'), false);
    const abyss = run('abyss');
    assert.equal(abyss.status, 0, abyss.stderr);
    assert.equal(abyss.stderr.includes('UNMEASURED'), false);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('budget-industry: the hook is the nav (drawn in the ready state only) and the probe fails on the error hooks', () => {
  const src = readFileSync(probeFile, 'utf8');
  assert.equal(shellHook(), 'nav');
  assert.match(src, /FAIL_HOOKS = \['msg-error', 'retry'\]/);
  assert.match(src, /if \(await failed\(\)\) return done\(false,/);
});
