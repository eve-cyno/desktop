// --test=budget-industry (test infrastructure only): the perf demo of the Industry plugin for the budget judge
// (tools/measure/budget.sh, profile `industry`), the shape of abyss-demo. The built plugin (plugins/industry/dist/dev.evecyno.industry,
// `node plugins/industry/scripts/build.mjs`) runs in a hidden host window with no fake Assets: the plugin's own Assets-absent degraded path
// is the state measured. The plugin loads its wasm engine lazily, so this mode only waits for the page to mount its shell; it calls no engine.
// Markers on stdout: MAIN_PID <pid>, DEMO_BASELINE (the plugin is up), DEMO_READY page=1 shell=<n> (the shell has mounted: #in-root holds
// <n> elements, n >= 1), then the mode holds until killed. States and counts only: no path, no name. The shell counts as mounted only once
// #in-root holds SHELL_HOOK, which mountShell draws in the ready state only and static main.html never ships (main.html already gives #in-root its
// footer, so a bare element count reads >= 1 before the plugin's script runs; plugins/industry/test/perfharness.test.ts keeps both true).
import path from 'node:path';
import { BaseWindow } from 'electron';
import type { Cynod } from './cynod';
import { PluginHost } from './plugins';
import { allowAll, copyPlugin, done } from './testmodes';

const ID = 'dev.evecyno.industry';
/** The data-t hook of the shell's nav: mountShell draws it in the ready state only (not while loading, not on error); static main.html does not. */
export const SHELL_HOOK = 'nav';
/** Hooks drawn only when the boot failed: the error message and its Try again button. */
export const FAIL_HOOKS = ['msg-error', 'retry'] as const;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
export const builtDir = (): string => path.resolve(__dirname, '..', '..', 'plugins', 'industry', 'dist', ID);

/** Pure: the DEMO_READY line for a mounted-element count, or null while the shell has not mounted. */
export function readyLine(shell: number): string | null {
  return Number.isInteger(shell) && shell >= 1 ? `DEMO_READY page=1 shell=${String(shell)}` : null;
}

export async function runBudgetIndustryDemo(cynod: Cynod) {
  setTimeout(() => done(false, 'timeout'), 600_000); // armed first: nothing below may hang the run
  const fs = await import('node:fs');
  const src = builtDir();
  if (!fs.existsSync(path.join(src, 'plugin.json'))) return done(false, 'plugin not built (node plugins/industry/scripts/build.mjs)');
  const win = new BaseWindow({ show: false, width: 1000, height: 700, title: 'EVE-Cyno industry' }); // hidden: a shown window would take the focus from the EVE client
  const host = new PluginHost(win, cynod, () => undefined, { prompter: allowAll() });
  host.grants.revoke(ID);
  const { app } = await import('electron');
  fs.rmSync(path.join(app.getPath('userData'), 'plugins', ID), { recursive: true, force: true });
  if ((await host.open(copyPlugin(src, ID), { x: 0, y: 0, width: 1000, height: 700 })) === null) return done(false, 'the plugin did not load');
  console.log('MAIN_PID', process.pid);
  console.log('DEMO_BASELINE');
  await sleep(10_000); // budget.sh's start sample is taken in this gap (as abyss-demo)
  const shell = async (): Promise<number> => {
    try { return Number(await host.evalIn(ID, `(() => { const r = document.getElementById('in-root'); return r && r.querySelector('[data-t="${SHELL_HOOK}"]') ? r.querySelectorAll('*').length : 0; })()`)); } catch { return 0; }
  };
  const failed = async (): Promise<boolean> => {
    try { return (await host.evalIn(ID, `(() => !!document.querySelector('[data-t="${FAIL_HOOKS[0]}"], [data-t="${FAIL_HOOKS[1]}"]'))()`)) === true; } catch { return false; }
  };
  const end = Date.now() + 45_000;
  while (readyLine(await shell()) === null && Date.now() < end) {
    if (await failed()) return done(false, 'budget-industry: the shell booted into its error state (storage refused): the numbers do not count');
    await sleep(500);
  }
  const line = readyLine(await shell());
  if (line === null) return done(false, 'budget-industry: the shell did not mount within 55 s: the numbers do not count');
  console.log(line);
  await new Promise<void>(() => undefined); // until killed
}
