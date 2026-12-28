// Node-only self-test of the marketplace installer: node dist/selftest-install.js.
// - The crash-safe plugin folder swap (market/swap.ts) and the install records (market/records.ts): real folders under a mkdtemp profile,
//   never a real one. A crash is a SwapFs that stops touching the disk after a chosen operation (the process is gone: nothing after it
//   happens), then recoverSwap runs with the product SwapFs, as the next start would. Windows renames are exercised with the busy rule's
//   Windows switch and a recording sleep (no real wait).
// - The installer (market/installer.ts) with its grants (grants.ts GrantAsk), the registry's added plugin (loader.ts startAdded, sourceOf),
//   the uninstall's record removal and the persisted install block (market/client.ts): the real downloadVerified, index client, zip reader,
//   registry, grant store, install records and theme packages against test/fake-release/server.mjs on 127.0.0.1 (archives packed by
//   test/zipwrite.mjs; heads signed with the committed TEST index key). Every socket the run opens is checked to be 127.0.0.1.
import * as cp from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { busyIO, productSwapFs, recoverSwap, swapPluginDir } from './market/swap';
import type { BusyIO, SwapFs } from './market/swap';
import { InstallRecords, dirIdentity, recordSource } from './market/records';
import type { InstallRecord } from './market/records';
import { busyPolicy, downloadVerified, fetchBounded } from './fetchbounded';
import { Installer, INSTALL_DISK_MARGIN } from './market/installer';
import type { InstallState, InstallerDeps } from './market/installer';
import { MarketClient, MarketStateFile } from './market/client';
import type { ReadIO } from './atomicfile';
import type { InstallGate, MarketClientDeps } from './market/client';
import { installedPluginRules, listingAdmit, revocationIn } from './market/wire';
import { MARKET_URL_PREFIX, parseCatalog } from './market/indexformat';
import { MarketSources, SourceStore, sourceKeyInfo, sourcesFile } from './market/sources';
import { blake2b512 } from './blake2b';
import type { Catalog, IndexHead } from './market/indexformat';
import { trustedKeys } from './trustkeys';
import { GrantStore, delta, emptyGranted, ensureGrant } from './grants';
import type { PermissionPrompter } from './grants';
import { PluginRegistry } from './loader';
import type { Runtime } from './loader';
import { Contributions } from './contributions';
import { ServiceBroker } from './services';
import { storageFor } from './storage';
import { buildPromptView } from './prompts';
import { Uninstaller } from './uninstall';
import type { UninstallDeps } from './uninstall';
import { ThemePackages } from './themes/packages';
import { parseManifest } from './manifest';
import { wipePlugin } from './reset';
import { selftest } from './selfcheck';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'install-'));
const ID = 'dev.evecyno.test.swap';

const suite = selftest('install');
// The temp folder's path (a user name on Windows) never reaches the output.
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra.split(root).join('<tmp>') : ''}`);
};
const codeOf = (e: unknown): string => String((e as { code?: unknown })?.code ?? 'none');
const errno = (code: string): Error => Object.assign(new Error(code), { code });

// ---- folders ---------------------------------------------------------------------------------------------------------------------

type Tree = Record<string, string>;
const OLD: Tree = { 'plugin.json': `{"id":"${ID}","version":"1.0.0"}`, 'main.js': 'old main', 'sub/a.txt': 'old a' };
const NEW: Tree = { 'plugin.json': `{"id":"${ID}","version":"1.1.0"}`, 'main.js': 'new main', 'sub/b.txt': 'new b', 'deep/x/y.txt': 'y' };

function writeTree(dir: string, t: Tree): void {
  for (const [rel, s] of Object.entries(t)) {
    const f = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, s);
  }
}
function readTree(dir: string): Tree | null {
  try { if (!fs.lstatSync(dir).isDirectory()) return null; } catch { return null; }
  const out: Tree = {};
  const walk = (d: string, pre: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const rel = pre ? `${pre}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), rel); else out[rel] = fs.readFileSync(path.join(d, e.name), 'utf8');
    }
  };
  walk(dir, '');
  return out;
}
const canon = (t: Tree): string => JSON.stringify(Object.keys(t).sort().map(k => [k, t[k]]));
/** Which complete version a folder holds: the old one, the new one, none (absent), or 'other' (anything else: partial or mixed). */
function what(dir: string): 'old' | 'new' | 'none' | 'other' {
  const t = readTree(dir);
  if (t === null) return 'none';
  return canon(t) === canon(OLD) ? 'old' : canon(t) === canon(NEW) ? 'new' : 'other';
}

// The product layout (paths.ts): <plugins>/installed/<id>, <plugins>/staging/<random>/<id>, <plugins>/staging/swap.json.
type Layout = { plugins: string; staging: string; installed: string; F: string; T: string; O: string; J: string };
let seq = 0;
function layout(): Layout {
  const plugins = path.join(root, `p${++seq}`, 'plugins');
  const staging = path.join(plugins, 'staging'), installed = path.join(plugins, 'installed');
  const F = path.join(staging, 'r4nd0m', ID), T = path.join(installed, ID);
  writeTree(F, NEW);
  writeTree(T, OLD);
  return { plugins, staging, installed, F, T, O: F + '.old', J: path.join(staging, 'swap.json') };
}
const state = (L: Layout): string => `T=${what(L.T)} F=${what(L.F)} O=${what(L.O)} J=${fs.existsSync(L.J) ? 'yes' : 'no'}`;

// ---- SwapFs wrappers -------------------------------------------------------------------------------------------------------------

/** Records every call with the layout's names for the paths. */
function spyFs(base: SwapFs, L: Layout, ops: string[]): SwapFs {
  const name = (p: string): string => (p === L.F ? 'F' : p === L.T ? 'T' : p === L.O ? 'O' : p === L.J ? 'J' : '?');
  return {
    exists: p => base.exists(p),
    rename: (a, b) => { ops.push(`rename ${name(a)} ${name(b)}`); base.rename(a, b); },
    rm: d => { ops.push(`rm ${name(d)}`); base.rm(d); },
    writeJournal: (f, j) => { ops.push(j === null ? `unjournal ${name(f)}` : `journal ${name(f)}`); base.writeJournal(f, j); },
  };
}
class Crash extends Error { code = 'CRASH'; }
/**
 * The process dies right after its `at`-th disk-changing call (a journal write or removal, a rename, an rm): that call happened, nothing
 * after it does (every later call throws without touching the disk). `arm(n)` moves the crash point to n calls after now.
 */
function crashFs(base: SwapFs, at = Infinity): SwapFs & { arm(n: number): void } {
  let done = 0, dead = false;
  const gate = <T>(f: () => T, changes: boolean): T => {
    if (dead) throw new Crash('crashed');
    const r = f();
    if (changes && ++done === at) { dead = true; throw new Crash('crashed'); }
    return r;
  };
  return {
    arm(n: number) { at = done + n; },
    exists: p => gate(() => base.exists(p), false),
    rename: (a, b) => gate(() => base.rename(a, b), true),
    rm: d => gate(() => base.rm(d), true),
    writeJournal: (f, j) => gate(() => base.writeJournal(f, j), true),
  };
}
const quietBusy = (waits: number[] = [], win32 = true): BusyIO => ({ win32, tries: 10, maxWaitMs: 2000, sleep: ms => { waits.push(ms); } });
/** The product SwapFs whose renames go through `rename` (an injected fault) and the busy rule `busy`. */
const faultFs = (rename: (a: string, b: string) => void, busy: BusyIO = quietBusy([], false)): SwapFs => productSwapFs({ busy, renameSync: rename });

// ---- SW-ok -----------------------------------------------------------------------------------------------------------------------

function swOk(): void {
  const L = layout();
  const ops: string[] = [];
  let journalAtStep1: unknown = 'absent', renames = 0;
  const real = productSwapFs();
  const fsx = spyFs({ ...real, rename: (a, b) => { if (renames++ === 0) { try { journalAtStep1 = JSON.parse(fs.readFileSync(L.J, 'utf8')); } catch { /* absent */ } } real.rename(a, b); } }, L, ops);
  const inoF = fs.lstatSync(L.F, { bigint: true }).ino;
  const r = swapPluginDir(L.F, L.T, L.J, fsx);
  check('SW-ok', r.ok && what(L.T) === 'new' && what(L.O) === 'old' && what(L.F) === 'none' && !fs.existsSync(L.J), `${JSON.stringify(r.ok ? { ok: true } : r)} ${state(L)}`);
  check('SW-ok journal first: written before step 1, removed as step 3', ops.join(',') === 'journal J,rename T O,rename F T,unjournal J', ops.join(','));
  const j = journalAtStep1 as Record<string, unknown>;
  check('SW-ok journal names the three folders relative to the plugins folder (no absolute path in the file)',
    typeof j === 'object' && j !== null && j.id === ID && j.from === `staging/r4nd0m/${ID}` && j.to === `installed/${ID}` && j.old === `staging/r4nd0m/${ID}.old`
    && !JSON.stringify(j).includes(root), JSON.stringify(j));
  check('SW-ok the inode moves with the folder (an install record taken of the staged folder matches after the swap)', fs.lstatSync(L.T, { bigint: true }).ino === inoF);
  if (r.ok) {
    ops.length = 0;
    r.rollback();
    check('SW-ok rollback: the old folder is back, the new one staged again, journaled', what(L.T) === 'old' && what(L.F) === 'new' && what(L.O) === 'none' && !fs.existsSync(L.J)
      && ops.join(',') === 'journal J,rename T F,rename O T,unjournal J', `${ops.join(',')} ${state(L)}`);
    ops.length = 0;
    let again = '';
    try { r.rollback(); again = 'returned'; } catch (e) { again = codeOf(e); }
    check('SW-ok a rollback with no parked folder throws and moves nothing', again === 'missing' && ops.length === 0 && what(L.T) === 'old' && what(L.F) === 'new', `${again} ${ops.join(',')}`);
  }
  const W = layout();
  const rW = swapPluginDir(W.F, W.T, W.J, productSwapFs());
  fs.writeFileSync(W.J, 'pending');
  let wCode = '';
  try { if (rW.ok) rW.rollback(); wCode = 'returned'; } catch (e) { wCode = codeOf(e); }
  check('SW-ok a rollback never overwrites a pending journal', rW.ok && wCode === 'journal' && fs.readFileSync(W.J, 'utf8') === 'pending' && state(W) === 'T=new F=none O=old J=yes', `${wCode} ${state(W)}`);

  // Refusals before anything is touched.
  const refuse = (label: string, staged: string, target: string, journal: string, want: string, L2: Layout): void => {
    const o: string[] = [];
    const r2 = swapPluginDir(staged, target, journal, spyFs(productSwapFs(), L2, o));
    check(label, !r2.ok && r2.step === 1 && r2.code === want && o.length === 0 && what(L2.T) === 'old' && what(L2.F) === 'new', `${JSON.stringify(r2.ok ? { ok: true } : r2)} ops=${o.join(',')} ${state(L2)}`);
  };
  const A = layout();
  const outside = path.join(root, 'elsewhere', 'r4nd0m', ID);
  writeTree(outside, NEW);
  refuse('SW-ok refuses a staged folder outside the staging folder (a rename that could cross file systems)', outside, A.T, A.J, 'bad_path', A);
  const otherRoot = path.join(root, 'other', 'installed', ID);
  writeTree(otherRoot, OLD);
  refuse('SW-ok refuses a target whose root is not a sibling of the staging folder', A.F, otherRoot, A.J, 'bad_path', A);
  const otherId = path.join(A.installed, 'dev.evecyno.test.other');
  writeTree(otherId, OLD);
  refuse('SW-ok refuses a staged folder of another id', A.F, otherId, A.J, 'bad_path', A);
  refuse('SW-ok refuses a journal that is not in the staged folder\'s staging folder', A.F, A.T, path.join(A.plugins, 'swap.json'), 'bad_path', A);
  refuse('SW-ok refuses relative paths', path.relative(process.cwd(), A.F), A.T, A.J, 'bad_path', A);
  const inStaging = path.join(A.staging, ID);
  writeTree(inStaging, OLD);
  refuse('SW-ok refuses a target in the staging folder itself', A.F, inStaging, A.J, 'bad_path', A);
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    const shut = path.join(root, 'shut');
    fs.mkdirSync(shut, { mode: 0o000 });
    let e1 = '';
    try { e1 = String(productSwapFs().exists(path.join(shut, 'x'))); } catch (e) { e1 = codeOf(e); }
    fs.chmodSync(shut, 0o700);
    const dangling = path.join(shut, 'dangling');
    fs.symlinkSync(path.join(shut, 'gone'), dangling);
    check('SW-ok exists answers false only for "not there"; another error throws; a link counts (not followed)',
      e1 === 'EACCES' && productSwapFs().exists(shut) && !productSwapFs().exists(path.join(shut, 'x')) && productSwapFs().exists(dangling), e1);
  }

  // A pending journal is never overwritten (it describes a swap not yet recovered).
  const B = layout();
  fs.writeFileSync(B.J, 'pending');
  refuse('SW-ok refuses while an earlier journal is pending', B.F, B.T, B.J, 'journal', B);
  check('SW-ok the pending journal is left as it was', fs.readFileSync(B.J, 'utf8') === 'pending');
  const C = layout();
  writeTree(C.O, OLD);
  refuse('SW-ok refuses when the parking place is taken', C.F, C.T, C.J, 'exists', C);
  const D = layout();
  fs.rmSync(D.T, { recursive: true });
  const rD = swapPluginDir(D.F, D.T, D.J, productSwapFs());
  check('SW-ok refuses a missing target (an update replaces a folder)', !rD.ok && rD.step === 1 && rD.code === 'missing' && what(D.F) === 'new' && !fs.existsSync(D.J), JSON.stringify(rD));

  // Another file system: a rename is never turned into a copy.
  for (const step of [1, 2] as const) {
    const E = layout();
    let n = 0;
    const rE = swapPluginDir(E.F, E.T, E.J, faultFs((a, b) => { if (++n === step) throw errno('EXDEV'); fs.renameSync(a, b); }));
    check(`SW-ok a cross-device rename at step ${step} is refused, nothing copied, the old folder in place`,
      !rE.ok && rE.step === step && rE.code === 'cross_device' && what(E.T) === 'old' && what(E.F) === 'new' && what(E.O) === 'none' && !fs.existsSync(E.J),
      `${JSON.stringify(rE)} ${state(E)}`);
  }

  // A failed step is undone at once; a failed undo leaves the journal for recoverSwap.
  const G = layout();
  let g = 0;
  const rG = swapPluginDir(G.F, G.T, G.J, faultFs((a, b) => { g++; if (g >= 2) throw errno('EPERM'); fs.renameSync(a, b); }));
  check('SW-ok a failed undo keeps the journal; recoverSwap then puts the old folder back',
    !rG.ok && rG.step === 2 && rG.code === 'undo_failed' && fs.existsSync(G.J) && recoverSwap(G.J, productSwapFs()) === 'rolled_back' && what(G.T) === 'old' && !fs.existsSync(G.J),
    `${JSON.stringify(rG)} ${state(G)}`);
  const H = layout();
  const realH = productSwapFs();
  const rH = swapPluginDir(H.F, H.T, H.J, { ...realH, writeJournal: (f, j) => { if (j === null) throw errno('EBUSY'); realH.writeJournal(f, j); } });
  check('SW-ok a journal that cannot be removed (step 3) undoes the swap: old folder in place',
    !rH.ok && rH.step === 3 && rH.code === 'EBUSY' && what(H.T) === 'old' && what(H.F) === 'new' && what(H.O) === 'none', `${JSON.stringify(rH)} ${state(H)}`);
  check('SW-ok the journal left by step 3 describes nothing to move: recoverSwap only removes it', recoverSwap(H.J, productSwapFs()) === 'cleaned' && what(H.T) === 'old' && !fs.existsSync(H.J), state(H));
}

// ---- SW-crash-step-* -------------------------------------------------------------------------------------------------------------

function swCrash(): void {
  // The calls of a swap: 1 the journal, 2 step 1 (T -> O), 3 step 2 (F -> T), 4 step 3 (the journal removed).
  const points: [number, string, string, 'old' | 'new', string][] = [
    [1, 'SW-crash-step-1 (before its rename: journal only)', 'cleaned', 'old', 'T=old F=new O=none J=yes'],
    [2, 'SW-crash-step-1', 'rolled_back', 'old', 'T=none F=new O=old J=yes'],
    [3, 'SW-crash-step-2', 'rolled_back', 'old', 'T=new F=none O=old J=yes'],
    [4, 'SW-crash-step-3', 'none', 'new', 'T=new F=none O=old J=no'],
  ];
  for (const [at, label, want, wantT, atCrash] of points) {
    const L = layout();
    let threw = false;
    try { swapPluginDir(L.F, L.T, L.J, crashFs(productSwapFs(), at)); } catch { threw = true; }
    const seen = state(L);
    let rec: string;
    try { rec = recoverSwap(L.J, productSwapFs()); } catch (e) { rec = `threw ${codeOf(e)}`; }
    const other = wantT === 'old' ? what(L.F) === 'new' : what(L.O) === 'old'; // the other version is kept too (staged again, or parked)
    check(label, seen === atCrash && rec === want && what(L.T) === wantT && other && !fs.existsSync(L.J), `threw=${threw} at crash: ${seen}; recover ${rec}; after: ${state(L)}`);
  }

  // The recovery itself is interrupted (after its first rename) and runs again at the next start.
  const R = layout();
  try { swapPluginDir(R.F, R.T, R.J, crashFs(productSwapFs(), 3)); } catch { /* crashed */ }
  let first = '';
  try { first = recoverSwap(R.J, crashFs(productSwapFs(), 1)); } catch (e) { first = `threw ${codeOf(e)}`; }
  const mid = state(R);
  const second = recoverSwap(R.J, productSwapFs());
  check('SW-crash-step-2 recovery interrupted, then run again', first === 'threw CRASH' && mid === 'T=none F=new O=old J=yes' && second === 'rolled_back' && what(R.T) === 'old' && what(R.F) === 'new' && !fs.existsSync(R.J), `${mid}; ${second}; ${state(R)}`);

  // A rollback interrupted after its first rename: the next start finishes it (the old folder back).
  const K = layout();
  const cf = crashFs(productSwapFs());
  const rK = swapPluginDir(K.F, K.T, K.J, cf);
  cf.arm(2);
  try { if (rK.ok) rK.rollback(); } catch { /* crashed */ }
  const kMid = state(K);
  const kRec = recoverSwap(K.J, productSwapFs());
  check('SW-crash-step-* a rollback interrupted after its first rename is finished at the next start', rK.ok && kMid === 'T=none F=new O=old J=yes' && kRec === 'rolled_back' && what(K.T) === 'old' && !fs.existsSync(K.J), `${kMid}; ${kRec}; ${state(K)}`);

  check('SW-crash-step-* no journal: nothing to do', recoverSwap(path.join(root, 'nowhere', 'staging', 'swap.json'), productSwapFs()) === 'none');

  // A journal that is not one this module wrote (cut short, or naming other folders) is never acted on, and is left in place.
  const M = layout();
  try { swapPluginDir(M.F, M.T, M.J, crashFs(productSwapFs(), 2)); } catch { /* crashed after step 1 */ }
  const good = fs.readFileSync(M.J);
  const decoy = path.join(root, 'decoy', ID);
  writeTree(decoy, OLD);
  const variants: [string, string][] = [
    ['cut short', good.subarray(0, good.length - 7).toString('utf8')],
    ['not an object', '[]'],
    ['a field missing', JSON.stringify({ ...JSON.parse(good.toString('utf8')), old: undefined })],
    ['a path outside the plugins folder', JSON.stringify({ ...JSON.parse(good.toString('utf8')), to: `../../decoy/${ID}` })],
    ['the parking place not next to the staged folder', JSON.stringify({ ...JSON.parse(good.toString('utf8')), old: `staging/other/${ID}.old` })],
    ['another id', JSON.stringify({ ...JSON.parse(good.toString('utf8')), id: 'dev.evecyno.test.other' })],
  ];
  for (const [what_, text] of variants) {
    fs.writeFileSync(M.J, text);
    let r: string;
    try { r = recoverSwap(M.J, productSwapFs()); } catch (e) { r = `threw ${codeOf(e)}`; }
    check(`SW-crash-step-* a journal ${what_} is refused and left in place`, r === 'threw bad_journal' && state(M) === 'T=none F=new O=old J=yes' && fs.readFileSync(M.J, 'utf8') === text && what(decoy) === 'old', `${r}; ${state(M)}`);
  }
  const big = JSON.stringify({ ...JSON.parse(good.toString('utf8')), pad: 'x'.repeat(20_000) });
  fs.writeFileSync(M.J, big);
  let rb: string;
  try { rb = recoverSwap(M.J, productSwapFs()); } catch (e) { rb = `threw ${codeOf(e)}`; }
  check('SW-crash-step-* a journal larger than 16 KiB is refused and left in place', rb === 'threw bad_journal' && state(M) === 'T=none F=new O=old J=yes' && fs.readFileSync(M.J, 'utf8') === big, `${rb}; ${state(M)}`);
  if (process.platform !== 'win32') {
    const elsewhere = path.join(root, 'journal-copy.json');
    fs.writeFileSync(elsewhere, good);
    fs.rmSync(M.J);
    fs.symlinkSync(elsewhere, M.J);
    let rl: string;
    try { rl = recoverSwap(M.J, productSwapFs()); } catch (e) { rl = `threw ${codeOf(e)}`; }
    check('SW-crash-step-* a journal that is a link is refused and left in place', rl === 'threw bad_journal' && state(M) === 'T=none F=new O=old J=yes' && fs.lstatSync(M.J).isSymbolicLink(), `${rl}; ${state(M)}`);
    fs.rmSync(M.J);
  }
  let rr: string;
  try { rr = recoverSwap(path.relative(process.cwd(), M.J), productSwapFs()); } catch (e) { rr = `threw ${codeOf(e)}`; }
  check('SW-crash-step-* a relative journal path is refused', rr === 'threw bad_path', rr);
  fs.writeFileSync(M.J, good);
  check('SW-crash-step-* the intact journal then recovers', recoverSwap(M.J, productSwapFs()) === 'rolled_back' && what(M.T) === 'old' && !fs.existsSync(M.J), state(M));
}

// ---- SW-busy-retry ---------------------------------------------------------------------------------------------------------------

function swBusy(): void {
  // EBUSY three times on the staged folder (a scanner reading the fresh files), then the rename goes through.
  const L = layout();
  const waits: number[] = [];
  let left = 3, calls = 0;
  const t0 = Date.now();
  const r = swapPluginDir(L.F, L.T, L.J, faultFs((a, b) => { if (a === L.F) { calls++; if (left > 0) { left--; throw errno('EBUSY'); } } fs.renameSync(a, b); }, quietBusy(waits)));
  check('SW-busy-retry', r.ok && what(L.T) === 'new' && calls === 4 && JSON.stringify(waits) === '[50,100,200]' && Date.now() - t0 < 1000, `${JSON.stringify(r.ok ? { ok: true } : r)} calls=${calls} waits=${JSON.stringify(waits)}`);

  // Held for good: ten tries with the updater's back-off (doubling from 50 ms, at most 2 s), then the step fails and is undone.
  const M = layout();
  const w2: number[] = [];
  let c2 = 0;
  const r2 = swapPluginDir(M.F, M.T, M.J, faultFs((a, b) => { if (a === M.F) { c2++; throw errno('EPERM'); } fs.renameSync(a, b); }, quietBusy(w2)));
  check('SW-busy-retry gives up after busyPolicy.tries with its waits, and undoes step 1',
    !r2.ok && r2.step === 2 && r2.code === 'EPERM' && c2 === 10 && JSON.stringify(w2) === '[50,100,200,400,800,1600,2000,2000,2000]' && what(M.T) === 'old' && what(M.F) === 'new' && !fs.existsSync(M.J),
    `${JSON.stringify(r2)} calls=${c2} waits=${JSON.stringify(w2)} ${state(M)}`);

  // Only on Windows, and only for the busy codes.
  const N = layout();
  const w3: number[] = [];
  let c3 = 0;
  const r3 = swapPluginDir(N.F, N.T, N.J, faultFs((a, b) => { if (a === N.F && c3++ === 0) throw errno('EBUSY'); fs.renameSync(a, b); }, quietBusy(w3, false)));
  check('SW-busy-retry no retry off Windows', !r3.ok && r3.step === 2 && r3.code === 'EBUSY' && c3 === 1 && w3.length === 0 && what(N.T) === 'old', `${JSON.stringify(r3)} calls=${c3}`);
  const P = layout();
  const w4: number[] = [];
  let c4 = 0;
  const r4 = swapPluginDir(P.F, P.T, P.J, faultFs((a, b) => { if (a === P.F && c4++ === 0) throw errno('EIO'); fs.renameSync(a, b); }, quietBusy(w4)));
  check('SW-busy-retry no retry for a code that is not busy', !r4.ok && r4.step === 2 && r4.code === 'EIO' && c4 === 1 && w4.length === 0 && what(P.T) === 'old', `${JSON.stringify(r4)} calls=${c4}`);

  // The product rule is busyPolicy's (fetchbounded.ts), read when the rename runs.
  const io = busyIO();
  check('SW-busy-retry the product rule mirrors busyPolicy', io.win32 === busyPolicy.win32 && io.tries === busyPolicy.tries && io.maxWaitMs === busyPolicy.maxWaitMs && busyPolicy.tries === 10 && busyPolicy.maxWaitMs === 2000);
  const saved = { ...busyPolicy };
  Object.assign(busyPolicy, { win32: true, tries: 3, maxWaitMs: 1 });
  try {
    const Q = layout();
    let c5 = 0;
    const r5 = swapPluginDir(Q.F, Q.T, Q.J, productSwapFs({ renameSync: (a, b) => { if (a === Q.F && c5++ < 2) throw errno('EBUSY'); fs.renameSync(a, b); } }));
    const R = layout();
    let c6 = 0;
    const r6 = swapPluginDir(R.F, R.T, R.J, productSwapFs({ renameSync: (a, b) => { if (a === R.F) { c6++; throw errno('EBUSY'); } fs.renameSync(a, b); } }));
    check('SW-busy-retry the product SwapFs reads busyPolicy at run time', r5.ok && c5 === 3 && !r6.ok && c6 === 3 && what(R.T) === 'old', `c5=${c5} c6=${c6}`);
  } finally { Object.assign(busyPolicy, saved); }
}

// ---- install records -------------------------------------------------------------------------------------------------------------

const SHA = 'ab'.repeat(32);
const recordOf = (dir: string, version: string, firstParty = false): InstallRecord => {
  const idn = dirIdentity(dir);
  if (!idn) throw new Error('no identity');
  return { version, sha256: SHA, firstParty, dev: idn.dev, ino: idn.ino, at: new Date().toISOString() };
};

function inSource(): void {
  const L = layout();
  const file = path.join(L.plugins, '..', 'market', 'installed.json');
  const recs = new InstallRecords(file);
  recs.set(ID, recordOf(L.T, '1.0.0', true));
  check('IN-source', recs.sourceOf(ID, '1.0.0', L.T) === 'market', recs.sourceOf(ID, '1.0.0', L.T));
  check('IN-source the record is kept on disk', new InstallRecords(file).sourceOf(ID, '1.0.0', L.T) === 'market');
  check('IN-source manual for another version than the record', recs.sourceOf(ID, '1.0.1', L.T) === 'manual');
  check('IN-source manual without a record', recs.sourceOf('dev.evecyno.test.none', '1.0.0', L.T) === 'manual');
  const copy = L.T + '.copy';
  fs.cpSync(L.T, copy, { recursive: true });
  fs.rmSync(L.T, { recursive: true });
  fs.renameSync(copy, L.T);
  check('IN-source manual once the folder is replaced by a copy (new inode)', what(L.T) === 'old' && recs.sourceOf(ID, '1.0.0', L.T) === 'manual');
  check('IN-source manual for a folder that is not there', recs.sourceOf(ID, '1.0.0', path.join(L.installed, 'nothing')) === 'manual');
  if (process.platform !== 'win32') {
    const M = layout();
    recs.set(ID, recordOf(M.T, '1.0.0'));
    const link = path.join(M.installed, 'link');
    fs.symlinkSync(M.T, link);
    check('IN-source manual for a link to the recorded folder', recs.sourceOf(ID, '1.0.0', link) === 'manual' && recs.sourceOf(ID, '1.0.0', M.T) === 'market');
  }
  // The record of the staged folder, taken before the swap, names the installed folder after it (a rename keeps the inode).
  const S = layout();
  const rec = recordOf(S.F, '1.1.0');
  const r = swapPluginDir(S.F, S.T, S.J, productSwapFs());
  recs.set(ID, rec);
  check('IN-source market after a swap, from the staged folder\'s record', r.ok && recs.sourceOf(ID, '1.1.0', S.T) === 'market');
  // A volume without file ids (ino 0: FAT/exFAT, some SMB shares) cannot show that the folder is the recorded one.
  const fake = ((p: string, o: { bigint: true }) => { const st = fs.lstatSync(p, o); return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { ino: 0n }); }) as unknown as typeof fs.lstatSync;
  check('IN-source a folder without a file id has no identity', dirIdentity(S.T, fake) === null && dirIdentity(S.T) !== null);
  const file1 = path.join(S.T, 'main.js');
  let linkNull = true;
  if (process.platform !== 'win32') {
    const l = path.join(S.installed, 'link');
    fs.symlinkSync(S.T, l);
    linkNull = dirIdentity(l) === null;
  }
  check('IN-source only a real folder has an identity (not a file, not a link)', dirIdentity(file1) === null && linkNull);
  const otherDev = ((p: string, o: { bigint: true }) => { const st = fs.lstatSync(p, o); return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { dev: st.dev + 1n }); }) as unknown as typeof fs.lstatSync;
  const od = new InstallRecords(path.join(root, 'od', 'installed.json'), { lstat: otherDev });
  od.set(ID, rec);
  check('IN-source manual for the same inode on another device', od.sourceOf(ID, '1.1.0', S.T) === 'manual' && new InstallRecords(path.join(root, 'od', 'installed.json')).sourceOf(ID, '1.1.0', S.T) === 'market');
  const z = new InstallRecords(path.join(root, 'z', 'installed.json'), { lstat: fake });
  let refusedZero = false;
  try { z.set(ID, { ...rec, ino: '0' }); } catch (e) { refusedZero = codeOf(e) === 'bad_record'; }
  z.set(ID, rec);
  check('IN-source manual on a volume without file ids; a record of inode 0 is refused', z.sourceOf(ID, '1.1.0', S.T) === 'manual' && refusedZero);
}

function inUninstall(): void {
  const L = layout();
  const file = path.join(root, 'u', 'market', 'installed.json');
  const a = new InstallRecords(file);
  a.set(ID, recordOf(L.T, '1.0.0'));
  a.set('dev.evecyno.test.keep', recordOf(L.F, '2.0.0'));
  a.delete(ID);
  const b = new InstallRecords(file);
  check('IN-uninstall-drops-record', a.get(ID) === undefined && b.get(ID) === undefined && b.get('dev.evecyno.test.keep')?.version === '2.0.0' && b.sourceOf(ID, '1.0.0', L.T) === 'manual');
  const before = fs.readFileSync(file, 'utf8');
  fs.utimesSync(file, new Date(0), new Date(0));
  b.delete('dev.evecyno.test.never');
  check('IN-uninstall-drops-record deleting an unknown id writes nothing', fs.statSync(file).mtimeMs === 0 && fs.readFileSync(file, 'utf8') === before);
  const c = new InstallRecords(path.join(root, 'u2', 'market', 'installed.json'));
  c.delete(ID);
  check('IN-uninstall-drops-record deleting from no file creates none', !fs.existsSync(path.join(root, 'u2', 'market', 'installed.json')));
}

function inRecordsCorrupt(): void {
  const L = layout();
  const good = recordOf(L.T, '1.0.0', true);
  const dirOf = (n: string): string => { const d = path.join(root, 'rc', n); fs.mkdirSync(d, { recursive: true }); return d; };
  const cases: [string, string][] = [
    ['not JSON', 'not json{'],
    ['cut short', JSON.stringify({ [ID]: good }).slice(0, -5)],
    ['an array', JSON.stringify([good])],
    ['empty', ''],
  ];
  for (const [label, text] of cases) {
    const d = dirOf(label.replace(/\W+/g, '-'));
    const file = path.join(d, 'installed.json');
    fs.writeFileSync(file, text);
    let got: InstallRecord | undefined | 'threw' = 'threw';
    try { got = new InstallRecords(file).get(ID); } catch { /* must not throw */ }
    const kept = fs.readdirSync(d).filter(f => f.startsWith('installed.json.corrupt-'));
    const keptOk = kept.length === 1 && fs.readFileSync(path.join(d, kept[0]), 'utf8') === text;
    const recs = new InstallRecords(file);
    recs.set(ID, good);
    check(`IN-records-corrupt ${label}: read as empty, never a throw, a copy kept, then written afresh`, got === undefined && keptOk && new InstallRecords(file).get(ID)?.version === '1.0.0', `got=${String(got)} kept=${kept.length}`);
  }

  // One bad record is dropped, the others kept; unknown fields are dropped; no inherited member answers a lookup.
  const d = dirOf('mixed');
  const file = path.join(d, 'installed.json');
  const mixed = {
    'dev.evecyno.test.good': good,
    'dev.evecyno.test.extra': { ...good, extra: 'x', nested: { a: 1 } },
    'dev.evecyno.test.badsha': { ...good, sha256: 'xyz' },
    'dev.evecyno.test.noat': { ...good, at: undefined },
    'dev.evecyno.test.badat': { ...good, at: 'yesterday' },
    'dev.evecyno.test.inoletters': { ...good, ino: '12ab' },
    'dev.evecyno.test.badversion': { ...good, version: 'v1' },
    'dev.evecyno.test.fp': { ...good, firstParty: 'yes' },
    'Not.An.Id': good,
    constructor: good,
  };
  fs.writeFileSync(file, JSON.stringify(mixed).replace('"constructor"', '"__proto__":' + JSON.stringify(good) + ',"constructor"'));
  const recs = new InstallRecords(file);
  const extra = recs.get('dev.evecyno.test.extra') as Record<string, unknown> | undefined;
  const dropped = ['badsha', 'noat', 'badat', 'inoletters', 'badversion', 'fp'].every(k => recs.get(`dev.evecyno.test.${k}`) === undefined);
  check('IN-records-corrupt a malformed record is dropped, the good ones kept', recs.get('dev.evecyno.test.good')?.ino === good.ino && dropped && recs.get('Not.An.Id') === undefined);
  check('IN-records-corrupt unknown fields are dropped', extra !== undefined && Object.keys(extra).sort().join(',') === 'at,dev,firstParty,ino,sha256,version');
  check('IN-records-corrupt no inherited member answers a lookup', recs.get('constructor') === undefined && recs.get('__proto__') === undefined && recs.get('toString') === undefined
    && recs.sourceOf('constructor', '1.0.0', L.T) === 'manual' && ({} as Record<string, unknown>).sha256 === undefined);
  const g = recs.get('dev.evecyno.test.good')!;
  g.version = '9.9.9';
  check('IN-records-corrupt get answers a copy', recs.get('dev.evecyno.test.good')?.version === '1.0.0');
  recs.set(ID, good);
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>;
  check('IN-records-corrupt the next write keeps only the valid records and known fields', Object.keys(onDisk).sort().join(',') === `dev.evecyno.test.extra,dev.evecyno.test.good,${ID}`
    && !('extra' in onDisk['dev.evecyno.test.extra']), Object.keys(onDisk).join(','));
  let bad = '';
  for (const r of [{ ...good, sha256: 'nope' }, { ...good, version: '' }, { ...good, dev: '-1' }, { ...good, at: 'now' }, { ...good, firstParty: 1 as unknown as boolean }]) {
    try { recs.set('dev.evecyno.test.new', r); bad += 'accepted;'; } catch (e) { if (codeOf(e) !== 'bad_record') bad += codeOf(e) + ';'; }
  }
  try { recs.set('__proto__', good); bad += 'proto accepted;'; } catch (e) { if (codeOf(e) !== 'bad_record') bad += codeOf(e) + ';'; }
  check('IN-records-corrupt set refuses a malformed record or id (bad_record) and writes nothing', bad === '' && recs.get('dev.evecyno.test.new') === undefined
    && !('dev.evecyno.test.new' in (JSON.parse(fs.readFileSync(file, 'utf8')) as object)), bad);
}

function inRecordsAtomic(): void {
  const L = layout();
  const good = recordOf(L.T, '1.0.0');
  const d = path.join(root, 'ra', 'market');
  const file = path.join(d, 'installed.json');
  const recs = new InstallRecords(file);
  recs.set(ID, good);
  const st = fs.statSync(file);
  check('IN-records-atomic the file is written whole (no temporary file left)', fs.readdirSync(d).join(',') === 'installed.json' && (JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, InstallRecord>)[ID].ino === good.ino);
  if (process.platform !== 'win32') check('IN-records-atomic the file is private (0600)', (st.mode & 0o777) === 0o600, (st.mode & 0o777).toString(8));

  // A write that fails half way: the file on disk and the records in memory stay as they were.
  const before = fs.readFileSync(file);
  const failing = new InstallRecords(file, { write: (f, data) => { fs.writeFileSync(`${f}.4242.deadbeef.tmp`, data.slice(0, 12)); throw errno('ENOSPC'); } });
  let code = '';
  try { failing.set('dev.evecyno.test.more', recordOf(L.F, '1.1.0')); } catch (e) { code = codeOf(e); }
  let code2 = '';
  try { failing.delete(ID); } catch (e) { code2 = codeOf(e); }
  check('IN-records-atomic a failed write throws and changes nothing (memory nor file)', code === 'ENOSPC' && code2 === 'ENOSPC' && failing.get('dev.evecyno.test.more') === undefined
    && failing.get(ID)?.ino === good.ino && fs.readFileSync(file).equals(before), `${code} ${code2}`);
  check('IN-records-atomic a partial temporary file next to it is never read', new InstallRecords(file).get(ID)?.ino === good.ino && new InstallRecords(file).get('dev.evecyno.test.more') === undefined);

  // Windows: the file held by another process (a scanner) reads as empty for now, is never replaced, and is read once it is free.
  let held = true;
  const io = { readFileSync: (f: string, enc: 'utf8') => { if (held) throw errno('EBUSY'); return fs.readFileSync(f, enc); }, win32: true, sleep: () => { /* no real wait */ } };
  const w = new InstallRecords(file, { read: io });
  let got: string;
  try { got = String(w.get(ID)); } catch (e) { got = `threw ${codeOf(e)}`; }
  let wcode = '';
  try { w.set('dev.evecyno.test.more', recordOf(L.F, '1.1.0')); } catch (e) { wcode = codeOf(e); }
  const untouched = fs.readFileSync(file).equals(before) && !fs.readdirSync(d).some(f => f.includes('corrupt'));
  held = false;
  check('IN-records-atomic a held file (Windows) is not read as empty for writing, never moved aside, and is read once free',
    got === 'undefined' && wcode === 'busy' && untouched && w.get(ID)?.ino === good.ino, `${got} ${wcode} untouched=${untouched}`);
}

// ---- SRC-record-*: a record's source binding and its rebinding data ----------------------------------------

const SRC_A = '0123456789abcdef', SRC_B = 'fedcba9876543210';
const keyRef = (n: number): { fingerprint: string; keyId: string } => ({ fingerprint: n.toString(16).padStart(2, '0').repeat(32), keyId: `${n.toString(16).toUpperCase().padStart(2, '0')}`.repeat(8) });
const bindingTo = (source: string, keys = [keyRef(1)]): { source: string; sourceUrl: string; sourceKeys: { fingerprint: string; keyId: string }[] } =>
  ({ source, sourceUrl: `https://plugins.${source.slice(0, 4)}.example/eve/index.json`, sourceKeys: keys });

function srcRecordLegacy(): void {
  // A 0.1.0-shaped profile: installed.json as 0.1.0 wrote it (no source fields). Every record stays the official index's, nothing is lost,
  // and the next write adds no source field to it.
  const L = layout();
  const d = path.join(root, 'legacy', 'market');
  fs.mkdirSync(d, { recursive: true });
  const file = path.join(d, 'installed.json');
  const idn = dirIdentity(L.T)!;
  const v010 = { [ID]: { version: '1.0.0', sha256: SHA, firstParty: false, dev: idn.dev, ino: idn.ino, at: '2026-11-01T10:00:00.000Z' } };
  fs.writeFileSync(file, JSON.stringify(v010, null, 2) + '\n');
  const recs = new InstallRecords(file);
  const r = recs.get(ID);
  check('SRC-record-legacy-official a 0.1.0 record reads whole, with no source: bound to the official index, its folder the marketplace\'s',
    r !== undefined && Object.keys(r).sort().join(',') === 'at,dev,firstParty,ino,sha256,version' && recs.boundSource(ID) === null && recordSource(r) === null
    && recs.sourceOf(ID, '1.0.0', L.T) === 'market', J(r));
  check('SRC-record-legacy-official no record: bound to no index (undefined), never to a source', recs.boundSource('dev.evecyno.test.none') === undefined);
  recs.set('dev.evecyno.test.other', { ...v010[ID] });
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>;
  check('SRC-record-legacy-official the next write keeps the 0.1.0 record as it was (no source field added)',
    J(onDisk[ID]) === J(v010[ID]) && !('source' in onDisk['dev.evecyno.test.other']) && new InstallRecords(file).boundSource(ID) === null, J(onDisk));
  let held = true;
  const io = { readFileSync: (f: string, enc: 'utf8') => { if (held) throw errno('EBUSY'); return fs.readFileSync(f, enc); }, win32: true, sleep: () => { /* no real wait */ } };
  const busy = new InstallRecords(file, { read: io });
  const whileHeld = busy.boundSource(ID);
  held = false;
  check('SRC-record-legacy-official a held file answers busy (not known), never the official index', whileHeld === 'busy' && busy.boundSource(ID) === null, String(whileHeld));
}

function srcRecordRebindData(): void {
  // A record of a private source keeps its binding whole (the source id, the index URL, the pinned keys as fingerprint and key id), across a
  // restart; every malformed binding is refused (set) or dropped (read); Change key rewrites the binding of that source's records only.
  const L = layout();
  const d = path.join(root, 'rebind', 'market');
  const file = path.join(d, 'installed.json');
  let writes = 0;
  const io = { write: (f: string, data: string) => { writes++; fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); } };
  const recs = new InstallRecords(file, io);
  const base = recordOf(L.T, '1.0.0');
  const a = { ...base, ...bindingTo(SRC_A, [keyRef(1), keyRef(2)]) };
  recs.set(ID, a);
  recs.set('dev.evecyno.test.b', { ...base, ...bindingTo(SRC_B) });
  recs.set('dev.evecyno.test.off', base);
  const again = new InstallRecords(file);
  const got = again.get(ID);
  check('SRC-record-rebind-data a private record keeps its source, index URL and keys (fingerprint, key id) across a restart',
    J(got) === J(a) && again.boundSource(ID) === SRC_A && again.boundSource('dev.evecyno.test.b') === SRC_B && again.boundSource('dev.evecyno.test.off') === null
    && J(recordSource(got)) === J(bindingTo(SRC_A, [keyRef(1), keyRef(2)])), J(got));
  got!.sourceKeys![0].fingerprint = 'ee'.repeat(32);
  check('SRC-record-rebind-data get answers a copy (its keys too)', again.get(ID)?.sourceKeys?.[0].fingerprint === keyRef(1).fingerprint);
  const bad: [string, Record<string, unknown>][] = [
    ['source alone', { ...base, source: SRC_A }],
    ['no keys', { ...base, ...bindingTo(SRC_A), sourceKeys: [] }],
    ['three keys', { ...base, ...bindingTo(SRC_A, [keyRef(1), keyRef(2), keyRef(3)]) }],
    ['a duplicate key', { ...base, ...bindingTo(SRC_A, [keyRef(1), keyRef(1)]) }],
    ['a bad fingerprint', { ...base, ...bindingTo(SRC_A, [{ fingerprint: 'zz'.repeat(32), keyId: keyRef(1).keyId }]) }],
    ['a lower-case key id', { ...base, ...bindingTo(SRC_A, [{ fingerprint: keyRef(1).fingerprint, keyId: 'ab'.repeat(8) }]) }],
    ['an upper-case source id', { ...base, ...bindingTo(SRC_A), source: SRC_A.toUpperCase() }],
    ['a URL with a query', { ...base, ...bindingTo(SRC_A), sourceUrl: 'https://plugins.example/eve/index.json?x=1' }],
    ['a URL not ending in /index.json', { ...base, ...bindingTo(SRC_A), sourceUrl: 'https://plugins.example/eve/catalog.json' }],
    ['a URL that is not canonical', { ...base, ...bindingTo(SRC_A), sourceUrl: 'HTTPS://plugins.example/eve/index.json' }],
    ['a URL over 300 characters', { ...base, ...bindingTo(SRC_A), sourceUrl: `https://plugins.example/${'a'.repeat(290)}/index.json` }],
    ['a first-party private record', { ...base, firstParty: true, ...bindingTo(SRC_A) }],
  ];
  const accepted: string[] = [];
  for (const [label, r] of bad) { try { recs.set('dev.evecyno.test.bad', r as InstallRecord); accepted.push(label); } catch (e) { if (codeOf(e) !== 'bad_record') accepted.push(`${label}:${codeOf(e)}`); } }
  check('SRC-record-rebind-data set refuses every malformed binding (bad_record)', accepted.length === 0 && recs.get('dev.evecyno.test.bad') === undefined, accepted.join(';'));
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  for (const [label, r] of bad) raw[`dev.evecyno.test.${label.replace(/[^a-z]/g, '')}`] = r;
  fs.writeFileSync(file, JSON.stringify(raw));
  const read = new InstallRecords(file);
  const kept = bad.filter(([label]) => read.get(`dev.evecyno.test.${label.replace(/[^a-z]/g, '')}`) !== undefined).map(([l]) => l);
  check('SRC-record-rebind-data a malformed binding on disk drops its record alone (never read as the official index)', kept.length === 0 && read.boundSource(ID) === SRC_A, kept.join(';'));

  // entries() (the source plugins find what a re-added source takes back): every record by id, as copies; busy while held.
  const all = recs.entries();
  const ids = all === 'busy' ? null : all.map(([id]) => id);
  if (all !== 'busy') { const mine = all.find(([id]) => id === ID); if (mine) mine[1].sourceKeys = []; }
  let heldNow = true;
  const heldIo = { readFileSync: (f: string, enc: 'utf8') => { if (heldNow) throw errno('EBUSY'); return fs.readFileSync(f, enc); }, win32: true, sleep: () => { /* no real wait */ } };
  const heldRecs = new InstallRecords(file, { read: heldIo });
  const whileHeld = heldRecs.entries();
  heldNow = false;
  const afterHeld = heldRecs.entries();
  check('SRC-record-entries every record by id (sorted), as copies; busy while the file is held, never an empty list',
    J(ids) === J([ID, 'dev.evecyno.test.b', 'dev.evecyno.test.off'].sort()) && J(recs.get(ID)?.sourceKeys) === J(a.sourceKeys) && whileHeld === 'busy'
    && afterHeld !== 'busy' && afterHeld.length === 3, J({ ids, whileHeld }));

  // Change key on source A: one write rewrites the keys of A's records; B's and the official record are untouched.
  const newKeys = { ...bindingTo(SRC_A, [keyRef(9)]) };
  writes = 0;
  const changed = recs.rebind((_id, r) => r.source === SRC_A, newKeys);
  const after = new InstallRecords(file);
  check('SRC-record-rebind-data rebind (Change key) rewrites the binding of the chosen records in one write, nothing else',
    J(changed) === J([ID]) && writes === 1 && J(recordSource(after.get(ID))) === J(newKeys) && after.get(ID)?.version === '1.0.0' && after.get(ID)?.ino === a.ino
    && after.boundSource('dev.evecyno.test.b') === SRC_B && J(after.get('dev.evecyno.test.b')?.sourceKeys) === J([keyRef(1)]) && after.boundSource('dev.evecyno.test.off') === null,
    J({ changed, writes, a: after.get(ID) }));
  writes = 0;
  const none = recs.rebind(() => false, newKeys);
  let badTo = '';
  try { recs.rebind(() => true, { ...newKeys, sourceKeys: [] }); } catch (e) { badTo = codeOf(e); }
  check('SRC-record-rebind-data rebind with nothing chosen writes nothing; a malformed binding is refused (bad_record) and writes nothing',
    none.length === 0 && badTo === 'bad_record' && writes === 0 && after.boundSource('dev.evecyno.test.off') === null, `${none.length} ${badTo} ${writes}`);
  // A private record never claims first-party, even through rebind (the official record that is chosen keeps its own flag: false here).
  const fp = new InstallRecords(path.join(root, 'rebind-fp', 'installed.json'));
  fp.set(ID, { ...base, firstParty: true });
  let fpCode = '';
  try { fp.rebind(() => true, newKeys); } catch (e) { fpCode = codeOf(e); }
  check('SRC-record-rebind-data rebind refuses to bind a first-party record to a private source (bad_record), nothing changed',
    fpCode === 'bad_record' && fp.boundSource(ID) === null && fp.get(ID)?.firstParty === true, fpCode);
}

// ---- The installer and its wiring ---------------------------------------------------------------------------------------

// Every socket goes to 127.0.0.1 (no request of this run reaches the network).
const hostsSeen: string[] = [];
for (const name of ['node:http', 'node:https']) {
  const mod = require(name) as { request: (...a: unknown[]) => unknown; get: (...a: unknown[]) => unknown };
  for (const fn of ['request', 'get'] as const) {
    const orig = mod[fn];
    mod[fn] = function (this: unknown, ...a: unknown[]) {
      const o = a[0];
      hostsSeen.push(typeof o === 'string' || o instanceof URL ? new URL(String(o)).hostname : String((o as { hostname?: unknown })?.hostname ?? ''));
      return orig.apply(this, a);
    };
  }
}
// The product's log lines (never a path, a URL or a home directory): everything but this test's own PASS/FAIL lines.
const logLines: string[] = [];
for (const k of ['log', 'warn', 'error'] as const) {
  const orig = console[k].bind(console);
  console[k] = (...a: unknown[]) => { const l = a.map(String).join(' '); if (!/^(PASS|FAIL|SUMMARY)/.test(l)) logLines.push(l); orig(...a); };
}

const UA = 'EVE-Cyno/0.9.0';
const DAY = 86_400_000;
const J = JSON.stringify;
const sha = (b: Buffer): string => crypto.createHash('sha256').update(b).digest('hex');
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const waitFor = async (pred: () => boolean, ms = 5000): Promise<boolean> => { const end = Date.now() + ms; while (Date.now() < end) { if (pred()) return true; await sleep(10); } return pred(); };
const listDir = (p: string): string[] => { try { return fs.readdirSync(p).sort(); } catch { return []; } };
const stamp = (ms: number): string => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.000Z$/, 'Z');

type Req = { method: string; path: string; query: boolean; ua: string | null; cookie: boolean; ifNoneMatch: string | null };
type Server = { base: string; prefix: string; url: string; control(s: unknown): Promise<void>; log(): Promise<Req[]>; clear(): Promise<void>; stop(): void };
async function startServer(): Promise<Server> {
  const script = path.resolve(__dirname, '../test/fake-release/server.mjs');
  const proc = cp.spawn(process.execPath, [script], { stdio: ['pipe', 'pipe', 'inherit'] });
  const line = await new Promise<string>((resolve, reject) => {
    let buf = '';
    const t = setTimeout(() => reject(new Error('fake server did not start')), 10000);
    proc.stdout!.on('data', (c: Buffer) => { buf += c.toString(); const i = buf.indexOf('\n'); if (i >= 0) { clearTimeout(t); resolve(buf.slice(0, i)); } });
    proc.once('exit', () => { clearTimeout(t); reject(new Error('fake server exited')); });
  });
  const m = /^FAKE_RELEASE (\d+) ([0-9a-f]{32})$/.exec(line.trim());
  if (!m) throw new Error('fake server: bad first line');
  const port = Number(m[1]), token = m[2];
  const http = require('node:http') as typeof import('node:http');
  const ctl = (method: string, p: string, body?: unknown) => new Promise<string>((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const r = http.request({ hostname: '127.0.0.1', port, path: p, method, agent: false, headers: { 'X-Control-Token': token, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}) } }, res => {
      const chunks: Buffer[] = [];
      res.on('data', c => chunks.push(c)); res.on('end', () => resolve(Buffer.concat(chunks).toString()));
    });
    r.on('error', reject); r.end(data);
  });
  const base = `http://127.0.0.1:${port}`;
  return {
    base, prefix: `${base}/v1/`, url: `${base}/v1/index.json`,
    control: async s => { await ctl('POST', '/__control', s); },
    log: async () => JSON.parse(await ctl('GET', '/__control/log')) as Req[],
    clear: async () => { await ctl('POST', '/__control/clear'); },
    stop: () => { try { proc.stdin!.end(); } catch { /* gone */ } proc.kill(); },
  };
}

// ---- archives, listings, catalogs ------------------------------------------------------------------------------------------------

type ZipEntrySpec = { name: string; data?: Buffer | string; mode?: number };
const zw = require(path.resolve(__dirname, '../test/zipwrite.mjs')) as { zip(entries: ZipEntrySpec[], opts?: object): Buffer; S_IFLNK: number };
const FIXTURE = path.resolve(__dirname, '../test/fixtures/plugins/dev.evecyno.test.ui');
const THEME = path.resolve(__dirname, '../themes/dev.evecyno.theme.catppuccin');
const UI = 'dev.evecyno.test.ui';
const AUTHOR = 'Fixture Author';
type Obj = Record<string, unknown>;
const fixtureManifest = (): Obj => ({ ...JSON.parse(fs.readFileSync(path.join(FIXTURE, 'plugin.json'), 'utf8')) as Obj, author: AUTHOR });
/** The fixture plugin as an archive (an author added: a listing always names one), its manifest changed by `over`, `extra` entries after. */
function pack(over: Obj = {}, extra: ZipEntrySpec[] = []): Buffer {
  const files = fs.readdirSync(FIXTURE).filter(f => f !== 'plugin.json').sort().map(f => ({ name: f, data: fs.readFileSync(path.join(FIXTURE, f)) }));
  return zw.zip([{ name: 'plugin.json', data: JSON.stringify({ ...fixtureManifest(), ...over }) }, ...files, ...extra]);
}
const archiveName = (id: string, v: string): string => `${id}-${v}.zip`;
type LOpts = { id?: string; type?: 'plugin' | 'theme'; version?: string; name?: string; author?: string; firstParty?: boolean; engines?: string; permissions?: Obj; sha256?: string; size?: number };
/** A listing as the catalog JSON carries it, for the archive `buf` (served at archives/<id>-<version>.zip). */
function rawListing(srv: Server, buf: Buffer, o: LOpts = {}): Obj {
  const id = o.id ?? UI, version = o.version ?? '0.0.1';
  return {
    id, type: o.type ?? 'plugin', name: o.name ?? 'Fixture UI', author: o.author ?? AUTHOR, ...(o.firstParty ? { firstParty: true } : {}), summary: 'A fixture plugin.',
    description: '', categories: ['tools'], source: null,
    versions: [{ version, released: '2026-10-01', changes: '', archive: { url: `${srv.prefix}archives/${archiveName(id, version)}`, sha256: o.sha256 ?? sha(buf), size: o.size ?? buf.length },
      ...(o.type === 'theme' ? {} : { engines: o.engines ?? '^1.0.0', permissions: o.permissions ?? { notifications: true } }) }],
  };
}
/** The catalog the index client would hold for these listings (the real parser: listings checked and normalised, `admit` applied). */
function catalogOf(srv: Server, plugins: Obj[], admit?: (l: Catalog['plugins'][number]) => boolean): Catalog {
  const generated = stamp(Date.now() - 3_600_000);
  const bytes = Buffer.from(J({ schema: 1, generated, plugins, revoked: [] }));
  const head: IndexHead = { schema: 1, generated, expires: stamp(Date.now() + 60 * DAY), catalog: { url: `${srv.prefix}catalog/${sha(bytes)}.json`, sha256: sha(bytes), size: bytes.length }, flags: Object.create(null) };
  return parseCatalog(bytes, head, { prefix: srv.prefix, ...(admit ? { admit } : {}) });
}
async function serveArchives(srv: Server, files: Record<string, Buffer>, index: Obj = {}): Promise<void> {
  await srv.control({ index: { ...index, archives: Object.fromEntries(Object.entries(files).map(([k, b]) => [k, { data: b.toString('base64') }])) } });
  await srv.clear();
}
const archiveReqs = (r: Req[]): Req[] => r.filter(x => x.path.startsWith('/v1/archives/'));

// ---- an installer over a throwaway profile ---------------------------------------------------------------------------------------

type Ask = Parameters<PermissionPrompter['ask']>[0];
type IEnv = {
  userData: string; installedDir: string; staging: string; bundledDir: string; grants: GrantStore; records: InstallRecords; reg: PluginRegistry;
  rules: ReturnType<typeof installedPluginRules>; asked: Ask[]; answers: ('allow' | 'deny' | 'throw')[]; duringAsk: ((r: Ask) => void | Promise<void>) | null;
  client: Pick<MarketClient, 'catalog' | 'installGate'>; gate: InstallGate; catalog: Catalog | null; revoked: Map<string, string>; builtIn: Set<string>; pending: Set<string>;
  skip: Set<string>; free: number; themeRoom: boolean; themes: ThemePackages; themeCalls: { json: Buffer; license: Buffer | null }[]; starts: string[]; states: InstallState[];
  resets: { id: string; prompted: boolean; grantAt: string | null }[];
  installer: Installer; deps: InstallerDeps;
};
let envSeq = 0;
function mkInstall(over: Partial<InstallerDeps> = {}, recordsOver?: InstallRecords): IEnv {
  const r = path.join(root, `inst${++envSeq}`);
  const userData = path.join(r, 'electron');
  const installedDir = path.join(userData, 'plugins', 'installed'), staging = path.join(userData, 'plugins', 'staging'), bundledDir = path.join(r, 'bundled');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(bundledDir, { recursive: true });
  const grants = new GrantStore(path.join(userData, 'grants.json'));
  grants.load();
  const records = recordsOver ?? new InstallRecords(path.join(userData, 'market', 'installed.json'));
  const rules = installedPluginRules({ records, installedDir });
  const e = {} as IEnv;
  const prompter: PermissionPrompter = {
    ask: async req => {
      e.asked.push(req);
      if (e.duringAsk) await e.duringAsk(req);
      const a = e.answers.shift() ?? 'deny';
      if (a === 'throw') throw Object.assign(new Error('no prompt'), { code: 'unavailable' });
      return { decision: a };
    },
  };
  let reg: PluginRegistry | undefined;
  const contributions = new Contributions({ storage: m => storageFor(userData, m, emptyGranted()), activate: (id, command) => reg!.activate(id, { command }) });
  const services = new ServiceBroker({ activate: (id, iface) => reg!.activate(id, { service: iface }), validate: async () => ({ ok: true }) });
  const starts: string[] = [];
  const runtime: Runtime = { start: async s => { starts.push(s.id); }, isReady: () => true, whenReady: async () => {}, send: () => {}, stop: () => {} };
  reg = new PluginRegistry({ gestureGrants: { forgetConsumer: () => undefined }, forgetPresses: () => undefined,
    dirs: () => [bundledDir, installedDir], installedDir, grants, prompter, services, contributions, runtime,
    proxyFactory: () => ({ start: async () => 0, stop: () => {}, watch: () => {} }), admit: rules.admit, sourceOf: rules.sourceOf, skip: id => e.skip.has(id),
  });
  const themes = new ThemePackages({ addedDir: path.join(userData, 'themes'), bundledDir: path.join(r, 'bundled-themes'), bundledOn: () => [], log: () => {} });
  themes.load();
  Object.assign(e, {
    userData, installedDir, staging, bundledDir, grants, records, reg, rules, asked: [], answers: [], duringAsk: null, gate: { ok: true }, catalog: null,
    revoked: new Map(), builtIn: new Set(), pending: new Set(), skip: new Set(), free: Number.MAX_SAFE_INTEGER, themeRoom: true, themes, themeCalls: [], starts, states: [], resets: [],
  });
  e.client = { catalog: () => e.catalog, installGate: () => e.gate };
  e.deps = {
    userData, installedDir, client: { catalog: () => e.client.catalog(), installGate: () => e.client.installGate() },
    revocationOf: (id, v) => (e.revoked.get(id) === v || e.revoked.get(id) === '*' ? { id, versions: [v], reason: 'Bad', date: '2026-10-20' } : null),
    download: downloadVerified, registry: reg, grants, prompter, providersFor: () => ({}),
    // The real data wipe over the profile's plugin storage (no Electron partition here); `grantAt` is the grant version the wipe ran under.
    resetPlugin: async (m, prompted) => {
      e.resets.push({ id: m.id, prompted, grantAt: grants.get(m.id)?.version ?? null });
      await wipePlugin({ storage: () => storageFor(userData, m, emptyGranted()), issued: () => new Set(), clearPartition: async () => {}, notice: () => {} }, m.id, prompted);
    },
    themes: {
      addBytes: (json, license) => { e.themeCalls.push({ json, license }); return themes.addBytes(json, license); }, hasRoomFor: id => e.themeRoom && themes.hasRoomFor(id),
      hasBundled: id => themes.hasBundled(id),
    },
    records, isBuiltIn: id => e.builtIn.has(id), pendingUninstall: id => e.pending.has(id), freeBytes: () => e.free, userAgent: UA, allowLoopbackHttp: true, ...over,
  };
  e.installer = new Installer(e.deps);
  e.installer.onState(s => e.states.push(s));
  return e;
}
const grantOnDisk = (e: IEnv, id: string): boolean => { try { return Object.hasOwn((JSON.parse(fs.readFileSync(path.join(e.userData, 'grants.json'), 'utf8')) as { plugins: Obj }).plugins, id); } catch { return false; } };
/** Nothing of the plugin is left: no installed folder, no staging folder, no record, no grant (memory or file), not registered. */
const leftNothing = (e: IEnv, id = UI): boolean => !fs.existsSync(path.join(e.installedDir, id)) && listDir(e.staging).length === 0 && e.records.get(id) === undefined
  && e.grants.get(id) === undefined && !grantOnDisk(e, id) && e.reg.state(id) === undefined;
const failedWith = (s: InstallState, error: string, detail?: string): boolean => s.phase === 'failed' && s.error === error && (detail === undefined || s.detail === detail);
const showState = (s: InstallState): string => J(s);
/** One fixture install offered: the listing (with `l` changes) in the catalog, its archive (or `buf`) served. */
async function offer(srv: Server, e: IEnv, buf = pack(), l: LOpts = {}): Promise<Buffer> {
  e.catalog = catalogOf(srv, [rawListing(srv, buf, l)]);
  await serveArchives(srv, { [archiveName(l.id ?? UI, l.version ?? '0.0.1')]: buf });
  return buf;
}
const clientDeps = (srv: Server, dir: string, over: Partial<MarketClientDeps> = {}): MarketClientDeps => ({
  dir, keys: trustedKeys('index', true), indexUrl: srv.url, prefix: srv.prefix, allowLoopbackHttp: true, userAgent: UA, fetch: fetchBounded,
  checkOn: () => true, now: Date.now, later: () => () => {}, admit: listingAdmit, ...over,
});

// ---- IN-install-ok, IN-source, IN-device-name-id, IN-first-party -----------------------------------------------------------------

async function inInstallOk(srv: Server): Promise<void> {
  const e = mkInstall();
  const buf = pack();
  const generated = stamp(Date.now() - 3_600_000);
  // The real index client over the fake server: the head verified, the catalog's listings admitted by wire.ts (a device-name id and a name
  // like the host's are dropped), then the installer takes the listing from that client.
  const noise = [rawListing(srv, buf, { id: 'nul.evecyno.x' }), rawListing(srv, buf, { id: 'dev.example.homes', name: 'Hоme' })];
  await serveArchives(srv, { [archiveName(UI, '0.0.1')]: buf }, {
    head: { schema: 1, generated, expires: stamp(Date.now() + 60 * DAY) }, catalog: { schema: 1, generated, plugins: [rawListing(srv, buf), ...noise], revoked: [] },
  });
  const client = new MarketClient(clientDeps(srv, path.join(e.userData, 'market')));
  client.load();
  const cs = await client.checkNow();
  check('IN-device-name-id a listing whose id is a Windows device name is dropped by the client (wire.ts admit), and so is a reserved name',
    cs.phase === 'ok' && J(client.catalog()?.plugins.map(l => l.id)) === J([UI]) && client.catalog()?.dropped === 2, J({ phase: cs.phase, ids: client.catalog()?.plugins.map(l => l.id), dropped: client.catalog()?.dropped }));
  e.client = client;
  e.answers.push('allow');
  let duringPrompt = '';
  e.duringAsk = () => { duringPrompt = J({ installed: fs.existsSync(path.join(e.installedDir, UI)), staged: listDir(e.staging).length }); };
  await srv.clear();
  const s = await e.installer.install(UI);
  const T = path.join(e.installedDir, UI);
  const rec = e.records.get(UI), idn = dirIdentity(T);
  await waitFor(() => e.reg.state(UI) === 'running');
  const reqs = await srv.log();
  check('IN-install-ok', s.phase === 'installed' && s.version === '0.0.1' && readTree(T)?.['index.html'] === fs.readFileSync(path.join(FIXTURE, 'index.html'), 'utf8')
    && rec?.version === '0.0.1' && rec.sha256 === sha(buf) && rec.firstParty === false && idn !== null && rec.dev === idn.dev && rec.ino === idn.ino
    && e.reg.list().some(x => x.id === UI) && e.asked.length === 1 && e.asked[0].source === 'market' && e.asked[0].plugin.id === UI && e.asked[0].previous === undefined
    && e.asked[0].staged?.id === UI && e.asked[0].staged.version === '0.0.1' && e.reg.manifestOf(UI) !== undefined,
    `${showState(s)} rec=${J(rec)} idn=${J(idn)} asked=${e.asked.length} source=${e.asked[0]?.source}`);
  check('IN-install-ok nothing is in the installed root while the prompt is open; the staging folder goes after', duringPrompt === J({ installed: false, staged: 1 }) && listDir(e.staging).length === 0, `${duringPrompt} staging=${listDir(e.staging).join()}`);
  const phases = e.states.map(x => x.phase).filter((p, i, a) => p !== 'downloading' || a[i - 1] !== 'downloading');
  const dl = e.states.filter(x => x.phase === 'downloading') as { received: number; total: number }[];
  check('IN-install-ok the states in order; the download counts up to the listing size', J(phases) === J(['downloading', 'checking', 'prompt', 'installing', 'installed'])
    && dl[0]?.received === 0 && dl[dl.length - 1]?.received === buf.length && dl.every(d => d.total === buf.length) && J(e.installer.state(UI)) === J(s), `${J(phases)} ${J(dl)}`);
  check('IN-install-ok started per its activation events (onStartup), asked once, the grant kept', e.reg.state(UI) === 'running' && e.starts.join() === UI && e.asked.length === 1 && e.grants.get(UI)?.version === '0.0.1', `${e.reg.state(UI)} ${e.starts.join()}`);
  check('IN-install-ok one archive request: the listing\'s URL, the User-Agent, no cookie, no query', J(reqs.map(r => r.path)) === J([`/v1/archives/${archiveName(UI, '0.0.1')}`]) && reqs.every(r => r.ua === UA && !r.cookie && !r.query), J(reqs));
  check('IN-source market after an install', e.rules.sourceOf(UI, { version: '0.0.1' }, true) === 'market');
  check('IN-index-official the install prompt of an official listing names the official index (the host decides; DP3 review finding 1)', J(e.asked[0]?.sourceIndex) === J({ kind: 'official' }), J(e.asked[0]?.sourceIndex));
  e.grants.revoke(UI);
  e.answers.push('allow');
  await e.reg.reconsider(UI);
  check('IN-registry-source the registry\'s own grant request names an installed plugin\'s marketplace source', e.asked.length === 2 && e.asked[1].source === 'market', J(e.asked[1]?.source));
  const again = await e.installer.install(UI);
  check('IN-install-ok an installed plugin is not installed again (busy), nothing requested', failedWith(again, 'busy') && archiveReqs(await srv.log()).length === 1, showState(again));
  const copy = T + '.copy';
  fs.cpSync(T, copy, { recursive: true });
  fs.rmSync(T, { recursive: true });
  fs.renameSync(copy, T);
  check('IN-source manual once the folder is replaced by a copy (a new inode), bundled outside the installed root, manual at another version',
    e.rules.sourceOf(UI, { version: '0.0.1' }, true) === 'manual' && e.rules.sourceOf(UI, { version: '0.0.1' }, false) === 'bundled' && e.rules.sourceOf(UI, { version: '0.0.2' }, true) === 'manual');
  {   // `bundled` needs the built-in rule as well as "not the installed folder" (bundled pre-grants Background)
    const r = installedPluginRules({ records: { get: () => undefined, sourceOf: () => 'manual' }, installedDir: path.join(os.tmpdir(), 'nowhere'), isBuiltIn: id => id === 'dev.evecyno.map' });
    check('IN-source-bundled-needs-builtin: outside the installed folder AND built-in is bundled; outside but not built-in is manual; inside is not bundled',
      r.sourceOf('dev.evecyno.map', { version: '1' }, false) === 'bundled' && r.sourceOf('dev.evecyno.x', { version: '1' }, false) === 'manual' && r.sourceOf('dev.evecyno.map', { version: '1' }, true) === 'manual');
  }
  const dev = mkInstall();
  const devDir = path.join(dev.installedDir, 'nul.evecyno.x');
  fs.cpSync(FIXTURE, devDir, { recursive: true });
  fs.writeFileSync(path.join(devDir, 'plugin.json'), JSON.stringify({ ...fixtureManifest(), id: 'nul.evecyno.x' }));
  dev.catalog = catalogOf(srv, [rawListing(srv, buf, { id: 'nul.evecyno.x' })]);
  await srv.clear();
  const d1 = await dev.installer.install('nul.evecyno.x');
  const scan = dev.reg.discover();
  check('IN-device-name-id an install of a device-name id is refused (not_found, nothing requested); its installed folder is not registered, on every OS',
    failedWith(d1, 'not_found') && (await srv.log()).length === 0 && scan.ok.length === 0 && scan.refused.some(r => path.basename(r.dir) === 'nul.evecyno.x') && dev.reg.state('nul.evecyno.x') === undefined, `${showState(d1)} ${J(scan.refused.map(r => r.code))}`);
}

async function inFirstParty(srv: Server): Promise<void> {
  // A first-party listing may use the host's names: the record is written before the registry's admit hook asks, so admit and sourceOf
  // agree that this folder is the marketplace's first-party install.
  const e = mkInstall();
  await offer(srv, e, pack({ name: 'EVE-Cyno Tools' }), { name: 'EVE-Cyno Tools', firstParty: true });
  e.answers.push('allow');
  const s = await e.installer.install(UI);
  check('IN-first-party a first-party listing named like the host installs and registers', s.phase === 'installed' && e.reg.state(UI) !== undefined && e.records.get(UI)?.firstParty === true
    && e.rules.admit(UI, { name: 'EVE-Cyno Tools', author: AUTHOR, version: '0.0.1' }, true) === null, showState(s));
  await waitFor(() => e.reg.state(UI) === 'running');
  const T = path.join(e.installedDir, UI), copy = T + '.copy';
  fs.cpSync(T, copy, { recursive: true });
  fs.rmSync(T, { recursive: true });
  fs.renameSync(copy, T);
  check('IN-first-party a copy of it is a manual plugin: the host\'s name is refused', e.rules.admit(UI, { name: 'EVE-Cyno Tools', author: AUTHOR, version: '0.0.1' }, true) === 'reserved_name');
  const n = mkInstall();
  n.catalog = catalogOf(srv, [rawListing(srv, pack(), { name: 'Settings' })]);
  await srv.clear();
  const r = await n.installer.install(UI);
  check('IN-first-party a third-party listing named like the host is refused before anything is requested (reserved_name)', failedWith(r, 'reserved_name') && (await srv.log()).length === 0 && n.asked.length === 0, showState(r));
}

// ---- SRC-firstparty-install, SRC-firstparty-loader: a private source's listing is never first-party ------------

/** A throwaway index key made in the run (a private source's own, never one the app pins); it signs a head with the index's trusted comment. */
function indexSigner(): { line: string; sign(head: Buffer, generated: string): string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const kid = crypto.randomBytes(8);
  const line = Buffer.concat([Buffer.from('Ed', 'latin1'), kid, Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url')]).toString('base64');
  return {
    line,
    sign(head, generated) {
      const trusted = `eve-cyno-index v1 ${generated}`;
      const sig = crypto.sign(null, blake2b512(head), privateKey), global = crypto.sign(null, Buffer.concat([sig, Buffer.from(trusted, 'utf8')]), privateKey);
      return ['untrusted comment: selftest-install', Buffer.concat([Buffer.from('ED'), kid, sig]).toString('base64'), `trusted comment: ${trusted}`, global.toString('base64'), ''].join('\n');
    },
  };
}
/** A private source's index under `prefix`, served from memory (its archives come from the fake server): the head, its signature, the catalog. */
function privateIndex(prefix: string, signer: ReturnType<typeof indexSigner>, plugins: Obj[]): typeof fetchBounded {
  const generated = stamp(Date.now() - 3_600_000);
  const cat = Buffer.from(J({ schema: 1, generated, plugins, revoked: [] }));
  const head = Buffer.from(J({ schema: 1, generated, expires: stamp(Date.now() + 60 * DAY), catalog: { url: `${prefix}catalog/${sha(cat)}.json`, sha256: sha(cat), size: cat.length } }));
  const files = new Map<string, Buffer>([[`${prefix}index.json`, head], [`${prefix}index.json.minisig`, Buffer.from(signer.sign(head, generated))], [`${prefix}catalog/${sha(cat)}.json`, cat]]);
  return (async (url: string) => { const b = files.get(url); return b ? { ok: true, status: 200, body: b, etag: null } : { ok: false, error: 'http_status', status: 404 }; }) as typeof fetchBounded;
}

async function srcFirstParty(srv: Server): Promise<void> {
  // A test build's private source on the fake server's loopback origin (its index from memory, signed with its own key): a listing that
  // claims first-party installs as a third-party plugin; one that also takes the host's name is never offered.
  let download: typeof downloadVerified = downloadVerified;
  const e = mkInstall({ download: (u, d, o) => download(u, d, o) });
  const signer = indexSigner();
  const store = new SourceStore(sourcesFile(e.userData), { testBuild: true, officialPrefix: MARKET_URL_PREFIX });
  const src = store.add({ name: 'Loopback Group', indexUrl: srv.url, keys: [signer.line] });
  const RID = 'dev.example.reserved';
  const buf = pack(), rbuf = pack({ id: RID, name: 'EVE-Cyno Tools' });
  await serveArchives(srv, { [archiveName(UI, '0.0.1')]: buf, [archiveName(RID, '0.0.1')]: rbuf });
  const market = path.join(e.userData, 'market');
  const ms = new MarketSources({
    official: new MarketClient(clientDeps(srv, market, { indexUrl: null })), store, dir: market, testBuild: true, userAgent: UA, checkOn: () => true, now: Date.now,
    later: () => () => {}, download: downloadVerified, admit: listingAdmit, boundSource: () => undefined,
    fetch: privateIndex(srv.prefix, signer, [rawListing(srv, buf, { firstParty: true }), rawListing(srv, rbuf, { id: RID, name: 'EVE-Cyno Tools', firstParty: true })]),
  });
  await ms.checkNow(src.id);
  const c = ms.client(src.id)!;
  download = ms.downloadFor(src.id);
  e.client = c;
  const held = (c.catalog()?.plugins ?? []).map(l => [l.id, l.firstParty]);
  check('SRC-firstparty-install the private catalog holds the listing as not first-party; the one named like the host is dropped',
    c.state().phase === 'ok' && J(held) === J([[UI, false]]) && c.catalog()?.dropped === 1, `${c.state().phase} ${J(held)} dropped=${c.catalog()?.dropped}`);
  e.answers.push('allow');
  const r = await e.installer.install(UI);
  const rec = e.records.get(UI);
  check('SRC-firstparty-install a private listing that claims first-party installs as third-party: its install record says firstParty false',
    r.phase === 'installed' && rec?.firstParty === false && archiveReqs(await srv.log()).length === 1, `${showState(r)} rec=${J(rec)}`);
  await srv.clear();
  const r2 = await e.installer.install(RID);
  check('SRC-firstparty-install a private listing named like the host that claims first-party is not offered (not_found), nothing requested',
    failedWith(r2, 'not_found') && (await srv.log()).length === 0 && e.records.get(RID) === undefined, showState(r2));
  check('SRC-firstparty-loader the loader reads the record: a host name in this plugin\'s manifest is refused (reserved_name)',
    e.rules.admit(UI, { name: 'EVE-Cyno Tools', author: AUTHOR, version: '0.0.1' }, true) === 'reserved_name' && e.rules.sourceOf(UI, { version: '0.0.1' }, true) === 'market',
    String(e.rules.admit(UI, { name: 'EVE-Cyno Tools', author: AUTHOR, version: '0.0.1' }, true)));
  await waitFor(() => e.reg.state(UI) === 'running');
}

// ---- SRC-install-bound: an install comes from one source and binds the plugin to it -----------------------

async function srcInstallBound(srv: Server): Promise<void> {
  // Through MarketSources: the private source's verified catalog (signed with its own key) and its archive; the record names the source.
  const signer = indexSigner();
  const e = mkInstall();
  const store = new SourceStore(sourcesFile(e.userData), { testBuild: true, officialPrefix: MARKET_URL_PREFIX });
  const src = store.add({ name: 'Loopback Group', indexUrl: srv.url, keys: [signer.line] });
  const buf = pack();
  await serveArchives(srv, { [archiveName(UI, '0.0.1')]: buf });
  const market = path.join(e.userData, 'market');
  const ms = new MarketSources({
    official: new MarketClient(clientDeps(srv, market, { indexUrl: null })), store, dir: market, testBuild: true, userAgent: UA, checkOn: () => true, now: Date.now,
    later: () => () => {}, download: downloadVerified, admit: listingAdmit, boundSource: () => undefined, fetch: privateIndex(srv.prefix, signer, [rawListing(srv, buf)]),
  });
  await ms.checkNow(src.id);
  const inst = new Installer({ ...e.deps, sources: ms });
  const official = await inst.install(UI);
  const offReqs = (await srv.log()).length;
  e.answers.push('allow');
  const r = await inst.install(UI, src.id);
  const rec = e.records.get(UI);
  const k = sourceKeyInfo(signer.line);
  const want = { source: src.id, sourceUrl: srv.url, sourceKeys: [{ fingerprint: k.fingerprint, keyId: k.keyId }] };
  check('SRC-install-bound the official index does not list it (not_found, nothing requested); from the source it installs, bound to that source',
    failedWith(official, 'not_found') && offReqs === 0 && r.phase === 'installed' && J(recordSource(rec)) === J(want) && rec?.firstParty === false && e.records.boundSource(UI) === src.id
    && archiveReqs(await srv.log()).length === 1 && e.rules.sourceOf(UI, { version: '0.0.1' }, true) === 'market', `${showState(official)} ${showState(r)} rec=${J(rec)}`);
  check('SRC-install-index the install prompt of a private listing names its source by name (DP3 review finding 1), never the official index',
    J(e.asked[e.asked.length - 1]?.sourceIndex) === J({ kind: 'private', name: 'Loopback Group' }), J(e.asked[e.asked.length - 1]?.sourceIndex));
  await waitFor(() => e.reg.state(UI) === 'running');

  // A stub source (its client and the source as the client holds it): the checks that need a catalog no real source would hand over.
  const e2 = mkInstall();
  const SID = 'aaaaaaaaaaaaaaaa', RID = 'dev.example.reserved', AWAY = 'dev.example.away', TID = 'dev.example.themepkg', REVD = 'dev.example.revd';
  const rbuf = pack({ id: RID, name: 'EVE-Cyno Tools' });
  await serveArchives(srv, { [archiveName(UI, '0.0.1')]: buf, [archiveName(RID, '0.0.1')]: rbuf });
  let pgate: InstallGate = { ok: true };
  let psrc = { id: SID, name: 'Stub Group', indexUrl: srv.url, keys: [signer.line] };
  // Its catalog as no tagging made it: a listing that claims first-party, one also named like the host, a theme package.
  const pcat = catalogOf(srv, [rawListing(srv, buf, { firstParty: true }), rawListing(srv, rbuf, { id: RID, name: 'EVE-Cyno Tools', firstParty: true }),
    rawListing(srv, buf, { id: AWAY }), rawListing(srv, buf, { id: TID, type: 'theme' }), rawListing(srv, buf, { id: REVD })]);
  const froms: string[] = [];
  const verified: string[] = []; // the sources checked before an archive is asked for; the stub's list verifies
  const inst2 = new Installer({
    ...e2.deps,
    revocationOf: (id, v, from) => { froms.push(`${id}:${String(from)}`); return id === REVD && from === SID ? { id, versions: [v], reason: 'Bad', date: '2026-11-18' } : null; },
    sources: {
      client: sid => (sid === SID ? { catalog: () => pcat, installGate: () => pgate } : undefined),
      source: sid => (sid === SID ? psrc : undefined), downloadFor: () => downloadVerified,
      verifyNow: async sid => { verified.push(sid); return true; },
    },
  });
  e2.gate = { ok: false, reason: 'none' }; // the official index: none verified; the source's gate is its own
  let during: InstallState | null = null;
  e2.duringAsk = async () => { during = await inst2.install(UI); };
  e2.answers.push('allow');
  await srv.clear();
  const a = await inst2.install(UI, SID);
  const arec = e2.records.get(UI);
  const busyDuring = during as InstallState | null;
  check('SRC-install-bound a private listing that claims first-party installs third-party from its source, with the official gate closed',
    a.phase === 'installed' && arec?.firstParty === false && arec.source === SID && arec.sourceUrl === srv.url && archiveReqs(await srv.log()).length === 1, `${showState(a)} ${J(arec)}`);
  check('SRC-install-bound a second install of the id from another index while one runs is busy (never shares the first)',
    busyDuring !== null && failedWith(busyDuring, 'busy'), J(busyDuring));
  e2.duringAsk = null;
  await srv.clear();
  const reserved = await inst2.install(RID, SID);
  const theme = await inst2.install(TID, SID);
  const unknown = await inst2.install(AWAY, 'bbbbbbbbbbbbbbbb');
  const malformed = await inst2.install(AWAY, 'not-a-source');
  psrc = { ...psrc, indexUrl: `${srv.base}/group/index.json` }; // its archives are not under this source's prefix
  const away = await inst2.install(AWAY, SID);
  psrc = { ...psrc, indexUrl: srv.url };
  pgate = { ok: false, reason: 'stale' };
  const closed = await inst2.install(AWAY, SID);
  pgate = { ok: true };
  const revoked = await inst2.install(REVD, SID);
  check('SRC-install-bound refused before any request (the source is not even checked): a host name claiming first-party (reserved_name), a theme package (not_found), an unknown or malformed source (not_found), an archive outside the source\'s prefix (not_found), the source\'s gate closed (not_allowed), revoked by that source (revoked)',
    failedWith(reserved, 'reserved_name') && failedWith(theme, 'not_found') && failedWith(unknown, 'not_found') && failedWith(malformed, 'not_found') && failedWith(away, 'not_found')
    && failedWith(closed, 'not_allowed') && failedWith(revoked, 'revoked') && (await srv.log()).length === 0 && froms.includes(`${REVD}:${SID}`) && froms.includes(`${UI}:${SID}`)
    && [RID, TID, AWAY, REVD].every(id => e2.records.get(id) === undefined) && J(verified) === J([SID]),
    J({ reserved, theme, unknown, malformed, away, closed, revoked, froms, verified }));
  e2.gate = { ok: true };
  e2.catalog = catalogOf(srv, [rawListing(srv, buf, { id: AWAY }), rawListing(srv, buf, { id: REVD })]);
  const offRev = await inst2.install(REVD);
  check('SRC-install-bound an official install asks the revocations with no source (null): that source\'s revocation does not reach it',
    froms.includes(`${REVD}:null`) && !failedWith(offRev, 'revoked'), `${showState(offRev)} ${froms.join()}`);
  await waitFor(() => e2.reg.state(UI) === 'running');

  // The source leaves between the download and the prompt (its name cannot be read): not_found, nothing asked, nothing left.
  const e3 = mkInstall();
  const NN = 'dev.example.noname', nbuf = pack({ id: NN });
  await serveArchives(srv, { [archiveName(NN, '0.0.1')]: nbuf });
  const ncat = catalogOf(srv, [rawListing(srv, nbuf, { id: NN })]);
  let gone = false;
  const inst3 = new Installer({
    ...e3.deps,
    sources: {
      client: sid => (sid === SID && !gone ? { catalog: () => ncat, installGate: () => ({ ok: true }) } : undefined),
      source: sid => (sid === SID && !gone ? { id: SID, name: 'Stub Group', indexUrl: srv.url, keys: [signer.line] } : undefined),
      downloadFor: () => async (u, d, o) => { const res = await downloadVerified(u, d, o); gone = true; return res; },
      verifyNow: async () => true,
    },
  });
  e3.answers.push('allow');
  await srv.clear();
  const nn = await inst3.install(NN, SID);
  check('SRC-install-unnamed-source a source that left between the download and the prompt ends the install not_found: no prompt (never named as the official index), nothing installed',
    failedWith(nn, 'not_found') && e3.asked.length === 0 && leftNothing(e3, NN) && archiveReqs(await srv.log()).length === 1, `${showState(nn)} asked=${e3.asked.length}`);
}

// ---- refusals before the prompt --------------------------------------------------------------------------------------------------

async function inDeny(srv: Server): Promise<void> {
  const e = mkInstall();
  await offer(srv, e);
  e.answers.push('deny');
  const s = await e.installer.install(UI);
  check('IN-deny-leaves-nothing', s.phase === 'denied' && leftNothing(e) && e.asked.length === 1, showState(s));
  e.answers.push('throw');
  const s2 = await e.installer.install(UI);
  check('IN-deny-leaves-nothing a prompt that could not be shown is no decision: a failed install (unavailable), not denied; nothing written',
    failedWith(s2, 'unavailable') && leftNothing(e) && e.asked.length === 2 && e.states[e.states.length - 1]?.phase === 'failed', showState(s2));
  e.answers.push('allow');
  const s3 = await e.installer.install(UI);
  check('IN-deny-leaves-nothing asked again after a denial, and installed on Allow', s3.phase === 'installed' && e.asked.length === 3, showState(s3));
}

async function inMismatch(srv: Server): Promise<void> {
  const e = mkInstall();
  const buf = pack();
  await offer(srv, e, buf, { sha256: sha(Buffer.from('other bytes')) });
  const s = await e.installer.install(UI);
  check('IN-hash-mismatch', failedWith(s, 'hash_mismatch') && leftNothing(e) && e.asked.length === 0 && archiveReqs(await srv.log()).length === 1, showState(s));
  // A download that answers ok and left other bytes on disk: the file is read back and hashed again before one byte of it is used.
  const liar = mkInstall({ download: async (_u, dest, o) => { fs.writeFileSync(dest, Buffer.alloc(o.size, 1)); return { ok: true }; } });
  liar.catalog = catalogOf(srv, [rawListing(srv, buf)]);
  const sl = await liar.installer.install(UI);
  check('IN-hash-mismatch the archive on disk is hashed again (a download that answers ok with other bytes)', failedWith(sl, 'hash_mismatch') && leftNothing(liar) && liar.asked.length === 0, showState(sl));
  // An installed root that is not <userData>/plugins/installed (a test seam's temp folder): nothing is staged next to it, nothing is installed.
  const away = mkInstall();
  const awayRoot = path.join(root, `away${envSeq}`, 'installed');
  const elsewhere = new Installer({ ...away.deps, installedDir: awayRoot });
  await offer(srv, away);
  const se = await elsewhere.install(UI);
  check('IN-staging-under-profile an installed root outside the profile installs nothing and stages nothing next to it', failedWith(se, 'disk')
    && !fs.existsSync(path.join(path.dirname(awayRoot), 'staging')) && !fs.existsSync(awayRoot) && listDir(away.staging).length === 0 && away.asked.length === 0, showState(se));
  const f = mkInstall();
  await offer(srv, f, buf, { size: buf.length + 1 });
  const s2 = await f.installer.install(UI);
  check('IN-size-mismatch', failedWith(s2, 'hash_mismatch') && leftNothing(f) && f.asked.length === 0, showState(s2));
  const cases: [string, Obj, LOpts][] = [
    ['id', { id: 'dev.evecyno.test.other' }, {}],
    ['version', { version: '0.0.2' }, {}],
    ['name', { name: 'Another Name' }, {}],
    ['author', { author: 'Someone Else' }, {}],
    ['author (none in the archive)', { author: undefined }, {}],
    ['engines', { engines: { 'eve-cyno-api': '>=1.0.0 <2.0.0' } }, {}],
    ['permissions', { permissions: { notifications: true, overlays: true } }, {}],
    ['permissions (fewer)', { permissions: {} }, {}],
  ];
  for (const [what, over, l] of cases) {
    const g = mkInstall();
    await offer(srv, g, pack(over), l);
    const r = await g.installer.install(UI);
    check(`IN-listing-mismatch-${what}`, failedWith(r, 'listing_mismatch') && leftNothing(g) && g.asked.length === 0, showState(r));
  }
  // Both sides normalised the same way first: network origins canonical, sets in any order, `false` as absent, an equal engines range.
  const h = mkInstall();
  await offer(srv, h, pack({ engines: { 'eve-cyno-api': '^1.0' }, permissions: { notifications: true, network: ['https://b.example.com', 'https://a.example.com'] } }),
    { engines: '^1.0.0', permissions: { network: ['https://A.example.com:443', 'https://b.example.com'], notifications: true, overlays: false } });
  h.answers.push('deny');
  const r2 = await h.installer.install(UI);
  check('IN-listing-mismatch both sides normalised before they are compared (reaches the prompt)', r2.phase === 'denied' && h.asked.length === 1, showState(r2));
}

async function inArchive(srv: Server): Promise<void> {
  const e = mkInstall();
  fs.mkdirSync(e.installedDir, { recursive: true });
  fs.mkdirSync(e.staging, { recursive: true });
  const plugins = path.dirname(e.installedDir);
  const tree = (): string => J(readTree(plugins));
  const before = tree();
  await offer(srv, e, pack({}, [{ name: 'evil', data: '/etc/passwd', mode: zw.S_IFLNK | 0o777 }]));
  const s = await e.installer.install(UI);
  check('IN-archive-refused', failedWith(s, 'archive', 'link') && leftNothing(e) && tree() === before && e.asked.length === 0, `${showState(s)} ${tree()}`);
  const bad: [string, Buffer][] = [
    ['not a zip', Buffer.from('this is not a zip archive at all')],
    ['plugin.json not at the root', zw.zip([{ name: `${UI}/plugin.json`, data: JSON.stringify(fixtureManifest()) }, { name: `${UI}/index.html`, data: '<p>x</p>' }])],
  ];
  for (const [what, b] of bad) {
    const g = mkInstall();
    await offer(srv, g, b);
    const r = await g.installer.install(UI);
    check(`IN-archive-refused ${what}`, failedWith(r, 'archive') && leftNothing(g) && g.asked.length === 0, showState(r));
  }
}

async function inPreconditions(srv: Server): Promise<void> {
  const reqsNone = async (): Promise<boolean> => (await srv.log()).length === 0;
  const one = async (label: string, setup: (e: IEnv) => void, want: string, buf?: Buffer, l?: LOpts): Promise<void> => {
    const e = mkInstall();
    await offer(srv, e, buf, l);
    setup(e);
    const s = await e.installer.install(UI);
    check(label, failedWith(s, want) && (await reqsNone()) && e.asked.length === 0 && leftNothing(e), showState(s));
  };
  await one('IN-incompatible-api', () => {}, 'incompatible_api', pack(), { engines: '^2.0.0' });
  await one('IN-built-in (no request)', e => { e.builtIn.add(UI); }, 'built_in');
  await one('IN-pending-uninstall (busy)', e => { e.pending.add(UI); }, 'busy');
  for (const reason of ['stale', 'verify_failed', 'rollback', 'none'] as const) await one(`IN-gate-stale ${reason} (not_allowed, no archive request)`, e => { e.gate = { ok: false, reason }; }, 'not_allowed');
  await one('IN-revoked-version', e => { e.revoked.set(UI, '0.0.1'); }, 'revoked');
  await one('IN-disk-space (no room for the archive)', e => { e.free = 1000; }, 'disk');
  await one('IN-not-listed', e => { e.catalog = catalogOf(srv, []); }, 'not_found');
  // The archive's own manifest asks for another API than the listing says: refused once it is unpacked, before any prompt.
  const g = mkInstall();
  await offer(srv, g, pack({ engines: { 'eve-cyno-api': '^2.0.0' } }));
  const r = await g.installer.install(UI);
  check('IN-incompatible-api the archive\'s manifest', failedWith(r, 'incompatible_api') && leftNothing(g) && g.asked.length === 0, showState(r));
  // Room for the archive, not for what it unpacks to (plus the 16 MiB margin): refused after the download, nothing left.
  const pad = pack({}, [{ name: 'pad.txt', data: crypto.randomBytes(200_000).toString('hex') }]); // about 2:1 (within the 100:1 ratio limit)
  const h = mkInstall();
  await offer(srv, h, pad);
  h.free = pad.length + INSTALL_DISK_MARGIN + 1000;
  const r2 = await h.installer.install(UI);
  check('IN-disk-space (no room for the unpacked size)', failedWith(r2, 'disk') && leftNothing(h) && h.asked.length === 0 && archiveReqs(await srv.log()).length === 1, showState(r2));
  // One run per id: a second call while the first runs shares it (one request, one prompt).
  const o = mkInstall();
  await offer(srv, o);
  o.answers.push('allow');
  const p1 = o.installer.install(UI), p2 = o.installer.install(UI);
  const [a, b] = await Promise.all([p1, p2]);
  check('IN-one-run', p1 === p2 && a.phase === 'installed' && b === a && o.asked.length === 1 && archiveReqs(await srv.log()).length === 1, `${showState(a)} asked=${o.asked.length}`);
  const bogus = await o.installer.install('Not An Id');
  check('IN-one-run an id that is not a plugin id is not_found, no state kept', failedWith(bogus, 'not_found') && o.installer.state('Not An Id') === undefined && !o.states.some(x => x.id === 'Not An Id'), showState(bogus));
}

// ---- after Allow: what can still change ------------------------------------------------------------------------------------------

async function inAfterAllow(srv: Server): Promise<void> {
  const race = async (label: string, during: (e: IEnv) => void, want: string): Promise<void> => {
    const e = mkInstall();
    await offer(srv, e);
    e.answers.push('allow');
    e.duringAsk = () => during(e);
    const s = await e.installer.install(UI);
    check(label, failedWith(s, want) && leftNothing(e) && e.asked.length === 1, `${showState(s)} grant=${J(e.grants.get(UI)?.version)} staging=${listDir(e.staging).join()}`);
  };
  await race('IN-pending-uninstall an uninstall of the id started during the prompt: nothing installed, no grant kept', e => { e.pending.add(UI); }, 'busy');
  await race('IN-revoked-version revoked during the prompt: nothing installed, no grant kept', e => { e.revoked.set(UI, '*'); }, 'revoked');
  await race('IN-gate-stale the index went stale during the prompt: nothing installed, no grant kept', e => { e.gate = { ok: false, reason: 'stale' }; }, 'not_allowed');
  await race('IN-built-in a bundled copy appeared during the prompt', e => { e.builtIn.add(UI); }, 'built_in');
  // (a folder of the id that appears in the installed root during the prompt: inAppearedFolder, since that folder stays)
  // A rename that would cross file systems moves nothing (never a copy): refused, the grant taken back.
  const x = mkInstall({ fs: productSwapFs({ renameSync: (a, b) => { if (path.basename(path.dirname(b)) === 'installed') throw errno('EXDEV'); fs.renameSync(a, b); } }) });
  await offer(srv, x);
  x.answers.push('allow');
  const sx = await x.installer.install(UI);
  check('IN-cross-device a rename into the installed root that would cross file systems is refused, nothing copied', failedWith(sx, 'disk') && leftNothing(x), showState(sx));
  // Windows: a scanner holds the fresh files for a moment; the rename into the installed root is retried (busyPolicy), not failed.
  let held = 0;
  const w = mkInstall({ fs: productSwapFs({ busy: { win32: true, tries: 10, maxWaitMs: 1, sleep: () => {} }, renameSync: (a, b) => {
    if (path.basename(path.dirname(b)) === 'installed' && held < 3) { held++; throw errno('EBUSY'); }
    fs.renameSync(a, b);
  } }) });
  await offer(srv, w);
  w.answers.push('allow');
  const sw = await w.installer.install(UI);
  check('IN-busy-rename a rename held three times (EBUSY on Windows) is retried and the install ends installed', sw.phase === 'installed' && held === 3 && fs.existsSync(path.join(w.installedDir, UI, 'plugin.json')), `${showState(sw)} held=${held}`);
  // The registry refuses the folder (an uninstall of the id began): it leaves the installed root again, its record and grant go.
  const y = mkInstall();
  await offer(srv, y);
  y.answers.push('allow');
  y.duringAsk = () => { y.skip.add(UI); };
  const sy = await y.installer.install(UI);
  check('IN-register-refused the registry refuses it: the folder leaves the installed root, no record, no grant', failedWith(sy, 'busy') && leftNothing(y), `${showState(sy)} ${listDir(y.installedDir).join()}`);
  // The record cannot be written: the folder leaves the installed root again (a market folder without its record would read as manual).
  const recFile = path.join(root, `recfail${envSeq}`, 'installed.json');
  const z = mkInstall({}, new InstallRecords(recFile, { write: () => { throw errno('ENOSPC'); } }));
  await offer(srv, z);
  z.answers.push('allow');
  const sz = await z.installer.install(UI);
  check('IN-record-failed the install record cannot be written: nothing installed, no grant', failedWith(sz, 'disk') && leftNothing(z), showState(sz));
}

async function inAppearedFolder(srv: Server): Promise<void> {
  const e = mkInstall();
  await offer(srv, e);
  e.answers.push('allow');
  const mine = path.join(e.installedDir, UI, 'mine.txt');
  e.duringAsk = () => { fs.mkdirSync(path.dirname(mine), { recursive: true }); fs.writeFileSync(mine, 'mine'); };
  const s = await e.installer.install(UI);
  check('IN-install-ok a folder of the id that appeared during the prompt is left as it is (busy)', failedWith(s, 'busy') && fs.readFileSync(mine, 'utf8') === 'mine'
    && J(listDir(path.join(e.installedDir, UI))) === J(['mine.txt']) && e.grants.get(UI) === undefined && listDir(e.staging).length === 0 && e.records.get(UI) === undefined, showState(s));
}

// ---- theme packages --------------------------------------------------------------------------------------------------------------

async function inTheme(srv: Server): Promise<void> {
  const json = fs.readFileSync(path.join(THEME, 'theme.json')), license = fs.readFileSync(path.join(THEME, 'LICENSE'));
  const pkg = JSON.parse(json.toString('utf8')) as { id: string; name: string; author: string; version: string };
  const lt: LOpts = { id: pkg.id, type: 'theme', name: pkg.name, author: pkg.author, version: pkg.version };
  const themeZip = (entries: ZipEntrySpec[]): Buffer => zw.zip(entries);
  const e = mkInstall();
  await offer(srv, e, themeZip([{ name: 'theme.json', data: json }, { name: 'LICENSE', data: license }]), lt);
  const s = await e.installer.install(pkg.id);
  check('IN-theme', s.phase === 'installed' && s.version === pkg.version && e.asked.length === 0 && e.themeCalls.length === 1 && e.themeCalls[0].json.equals(json)
    && e.themeCalls[0].license?.equals(license) === true && e.themes.hasAdded(pkg.id) && listDir(e.staging).length === 0 && e.records.get(pkg.id) === undefined && !e.states.some(x => x.phase === 'prompt'),
    `${showState(s)} calls=${e.themeCalls.length} asked=${e.asked.length}`);
  const nolic = mkInstall();
  await offer(srv, nolic, themeZip([{ name: 'theme.json', data: json }]), lt);
  const s0 = await nolic.installer.install(pkg.id);
  check('IN-theme without a LICENSE', s0.phase === 'installed' && nolic.themeCalls[0]?.license === null, showState(s0));
  const bad: [string, ZipEntrySpec[], LOpts, string][] = [
    ['an extra file', [{ name: 'theme.json', data: json }, { name: 'LICENSE', data: license }, { name: 'readme.txt', data: 'x' }], lt, 'archive'],
    ['a folder', [{ name: 'theme.json', data: json }, { name: 'extra/' }], lt, 'archive'],
    ['no theme.json', [{ name: 'LICENSE', data: license }], lt, 'archive'],
    ['another name than the listing', [{ name: 'theme.json', data: json }], { ...lt, name: 'Other Themes' }, 'listing_mismatch'],
    ['another version than the listing', [{ name: 'theme.json', data: json }], { ...lt, version: '9.9.9' }, 'listing_mismatch'],
  ];
  for (const [what, entries, l, want] of bad) {
    const g = mkInstall();
    await offer(srv, g, themeZip(entries), l);
    const r = await g.installer.install(pkg.id);
    check(`IN-theme ${what} is ${want}`, failedWith(r, want) && g.themeCalls.length === 0 && listDir(g.staging).length === 0 && !g.themes.hasAdded(pkg.id), showState(r));
  }
  const tight = mkInstall();
  await offer(srv, tight, themeZip([{ name: 'theme.json', data: json }]), lt);
  tight.free = 1000;
  const rt = await tight.installer.install(pkg.id);
  check('IN-disk-space a theme package with no room on disk is refused before anything is requested', failedWith(rt, 'disk') && tight.themeCalls.length === 0 && (await srv.log()).length === 0, showState(rt));
  // A package of an id the app ships (on or off) is the app's own: never installed over it from the marketplace.
  const bt = mkInstall();
  fs.cpSync(THEME, path.join(path.dirname(bt.bundledDir), 'bundled-themes', pkg.id), { recursive: true });
  bt.themes.load();
  await offer(srv, bt, themeZip([{ name: 'theme.json', data: json }]), lt);
  const rb = await bt.installer.install(pkg.id);
  check('IN-built-in a theme package the app ships is refused built_in before anything is requested', failedWith(rb, 'built_in') && bt.themes.hasBundled(pkg.id)
    && bt.themeCalls.length === 0 && (await srv.log()).length === 0 && !bt.themes.hasAdded(pkg.id), showState(rb));
  const full = mkInstall();
  await offer(srv, full, themeZip([{ name: 'theme.json', data: json }]), lt);
  full.themeRoom = false;
  const rf = await full.installer.install(pkg.id);
  check('IN-theme-full', failedWith(rf, 'theme_full') && full.themeCalls.length === 0 && (await srv.log()).length === 0, showState(rf));
}

// ---- grants, the prompt view, the registry --------------------------------------------------------------------------------------

async function inGrantAsk(): Promise<void> {
  const dir = path.join(root, 'grants-ask');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'grants.json');
  const store = new GrantStore(file);
  store.load();
  const m = parseManifest(fixtureManifest());
  const asks: Ask[] = [];
  const p = (decision: 'allow' | 'deny'): PermissionPrompter => ({ ask: async r => { asks.push(r); return { decision }; } });
  const onDisk = (): boolean => { try { return Object.hasOwn((JSON.parse(fs.readFileSync(file, 'utf8')) as { plugins: Obj }).plugins, m.id); } catch { return false; } };
  const r1 = await ensureGrant(store, p('deny'), m, {}, undefined, { recordDeny: false, source: 'market', keep: '0.0.0' });
  check('IN-grant-ask a denied install records nothing; source and keep reach the prompter', r1 === null && store.get(m.id) === undefined && !onDisk() && asks[0]?.source === 'market' && asks[0]?.keep === '0.0.0', J(asks[0]?.source));
  const r2 = await ensureGrant(store, p('deny'), m, {});
  check('IN-grant-ask by default a denial is recorded, and the request names no source or keep', r2 === null && store.get(m.id)?.deniedVersion === m.version && onDisk() && !('source' in asks[1]) && !('keep' in asks[1]) && !('staged' in asks[1])
    && asks[0]?.staged === m);
  const r3 = await ensureGrant(store, p('allow'), m, {});
  check('IN-grant-ask a recorded denial answers a plain ask (no prompt)', r3 === null && asks.length === 2);
  const r4 = await ensureGrant(store, p('allow'), m, {}, undefined, { recordDeny: false });
  check('IN-grant-ask an ask that records no denial is not answered by a recorded one (the user asked)', r4 !== null && asks.length === 3 && store.get(m.id)?.deniedVersion === undefined && store.get(m.id)?.version === m.version);
  const bare = parseManifest({ ...fixtureManifest(), id: 'dev.evecyno.test.bare', permissions: {} });
  const r5 = await ensureGrant(store, p('allow'), bare, {}, undefined, { recordDeny: false, source: 'market' });
  const r6 = await ensureGrant(store, p('allow'), bare, {});
  check('IN-grant-ask an install is asked even when it asks for nothing new; a plain ask after it asks nothing', r5 !== null && r6 !== null && asks.length === 4
    && asks[3].plugin.id === bare.id && store.get(bare.id)?.version === bare.version, `asks=${asks.length}`);
  const req = asks[0];
  const ctx = { id: 'p1', colorClass: 'c-1', viewShown: false, lines: () => [] };
  const v = buildPromptView(req, ctx), plain = buildPromptView(asks[1], ctx);
  check('IN-prompt-view source and keepVersion are copied from the request', v.source === 'market' && v.keepVersion === '0.0.0' && !('source' in plain) && !('keepVersion' in plain), J({ v: [v.source, v.keepVersion], plain: Object.keys(plain) }));
  // A request whose Deny keeps the plugin running (`denyRevokes`) says so to the page; one without it does not.
  const keeps = buildPromptView({ ...req, denyRevokes: ['characters'] }, ctx), none = buildPromptView({ ...req, denyRevokes: [] }, ctx);
  check('IN-prompt-view-deny-runs: denyRevokes gives the view denyRuns; none, or an empty list, gives no key', keeps.denyRuns === true && !('denyRuns' in v) && !('denyRuns' in none), J([keeps.denyRuns, Object.keys(none)]));
  // With the data reset as well, the reset row says the data is cleared only if the user allows it (a Deny clears nothing then); without denyRevokes it says it is cleared.
  const resetDetail = (r: typeof req): string => buildPromptView(r, ctx).lines.find(l => l.kind === 'reset')?.detail ?? '';
  const ifAllowed = resetDetail({ ...req, reset: true, denyRevokes: ['network'] }), always = resetDetail({ ...req, reset: true });
  check('IN-prompt-view-deny-runs-reset: with denyRevokes the reset row reads "cleared if you allow it"; without it, "cleared."',
    ifAllowed.includes('so its stored data is cleared if you allow it. ') && always.includes('so its stored data is cleared. ') && !always.includes('if you allow it'), J([ifAllowed, always]));
}

async function inStartAdded(): Promise<void> {
  const put = (e: IEnv, dirRoot: string, over: Obj = {}): string => {
    const d = path.join(dirRoot, UI);
    fs.cpSync(FIXTURE, d, { recursive: true });
    fs.writeFileSync(path.join(d, 'plugin.json'), JSON.stringify({ ...fixtureManifest(), ...over }));
    return d;
  };
  const a = mkInstall();
  const d = put(a, a.installedDir);
  a.answers.push('allow');
  const added = a.reg.addPluginDir(d);
  await a.reg.startAdded(UI);
  check('IN-start-added the grant settled, started (onStartup); the request names the source (a manual folder)', added.ok && a.reg.state(UI) === 'running' && J(a.starts) === J([UI]) && a.asked.length === 1 && a.asked[0].source === 'manual', `${J(added)} ${a.reg.state(UI)} ${a.asked[0]?.source}`);
  const b = mkInstall();
  b.reg.addPluginDir(put(b, b.installedDir));
  b.answers.push('deny');
  await b.reg.startAdded(UI);
  check('IN-start-added a denied plugin is disabled by consent and never started', b.reg.state(UI) === 'disabled' && b.reg.disabledBy(UI) === 'consent' && b.starts.length === 0, `${b.reg.state(UI)} ${b.starts.join()}`);
  const c = mkInstall();
  c.reg.addPluginDir(put(c, c.installedDir, { activationEvents: ['onCommand:ui.ping'] }));
  c.answers.push('allow');
  await c.reg.startAdded(UI);
  check('IN-start-added without onStartup: the grant settled, not started', c.reg.state(UI) === 'stopped' && c.asked.length === 1 && c.starts.length === 0, `${c.reg.state(UI)}`);
  let code = '';
  try { await c.reg.startAdded('dev.evecyno.test.none'); code = 'resolved'; } catch (e) { code = codeOf(e); }
  check('IN-start-added an id not registered throws not_found', code === 'not_found', code);
  const f = mkInstall();
  // A bundled plugin is not asked for `notifications` alone (pre-granted), so this one also asks for hotkeys; the ask names notifications as pre-granted.
  put(f, f.bundledDir, { permissions: { notifications: true, hotkeys: true } });
  f.answers.push('allow');
  await f.reg.startAll();
  const pre = (f.asked[0] as { preGranted?: string[] } | undefined)?.preGranted ?? [];
  check('IN-start-added a plugin outside the installed root is asked about as bundled', f.asked[0]?.source === 'bundled' && J(pre) === J(['notifications']) && f.reg.state(UI) === 'running', J([f.asked[0]?.source, pre]));
}

async function inUninstallRecord(): Promise<void> {
  const base = path.join(root, 'un6c');
  const dir = path.join(base, 'installed', UI);
  fs.cpSync(FIXTURE, dir, { recursive: true });
  const file = path.join(base, 'market', 'installed.json');
  const recs = new InstallRecords(file);
  recs.set(UI, recordOf(dir, '0.0.1'));
  const calls: string[] = [];
  let failNext = true;
  const noop = (): void => {};
  const d: UninstallDeps = {
    info: () => ({ name: 'Fixture UI', version: '0.0.1', colorClass: 'c-1', icon: 'radar', dir }), pluginDir: () => dir, bundled: () => false, removable: () => true,
    closePopout: noop, unregister: async () => {}, forgetClipboardSubs: noop, forgetStorage: noop, disposeStorage: noop, removeDataDir: noop, clearPartition: async () => {}, forgetEsi: async () => {},
    forgetTile: noop, clearTexts: noop, forgetLostSettings: noop, dropNotifications: noop, forgetPrefs: noop, forgetAi: noop, revokeGrant: noop, forgetIssuedKeys: noop, dropClipboardFlag: noop, forgetPopout: noop,
    flushStores: noop, removeFiles: p => fs.rmSync(p, { recursive: true, force: true }), onState: noop,
    afterRemove: id => { calls.push(`${id} files=${fs.existsSync(dir)}`); if (failNext) { failNext = false; throw errno('EBUSY'); } recs.delete(id); },
  };
  const u = new Uninstaller(d);
  const s1 = await u.run(UI);
  const s2 = await u.run(UI);
  check('IN-uninstall-drops-record the uninstall removes the install record after its files; a failure there fails step 4 and a retry removes it',
    s1.phase === 'failed' && s1.step === 4 && s2.phase === 'done' && J(calls) === J([`${UI} files=false`, `${UI} files=false`]) && recs.get(UI) === undefined && new InstallRecords(file).get(UI) === undefined,
    `${J(s1)} ${J(s2)} ${J(calls)}`);
}

// ---- recovery at start -----------------------------------------------------------------------------------------------------------

async function inRecover(): Promise<void> {
  const e = mkInstall();
  const plugins = path.dirname(e.installedDir);
  // A swap journaled and cut short after its first rename (an update uses this layout), and leftovers of installs that never ended.
  const F = path.join(e.staging, 'i-crash1', ID), T = path.join(e.installedDir, ID);
  writeTree(F, NEW);
  writeTree(T, OLD);
  try { swapPluginDir(F, T, path.join(e.staging, 'swap.json'), crashFs(productSwapFs(), 2)); } catch { /* crashed after step 1 */ }
  writeTree(path.join(e.staging, 'i-left1', UI), { 'plugin.json': '{}' });
  fs.writeFileSync(path.join(e.staging, 'i-left1', 'archive.zip'), 'zip');
  fs.mkdirSync(path.join(e.staging, 'i-left2'));
  fs.writeFileSync(path.join(e.staging, 'i-left2', 'archive.zip.part'), 'part');
  fs.writeFileSync(path.join(e.staging, 'stray'), 'x');
  // A staged update that state.json names stays.
  writeTree(path.join(e.staging, 'u-keep', UI), { 'plugin.json': '{}' });
  fs.mkdirSync(path.join(e.userData, 'market'), { recursive: true });
  fs.writeFileSync(path.join(e.userData, 'market', 'state.json'), J({ staged: { [UI]: { version: '0.0.2', sha256: 'ab'.repeat(32), dir: `u-keep/${UI}` } } }));
  const mid = J(listDir(e.staging));
  e.installer.recover();
  check('IN-recover-staging a journaled swap is rolled back, leftover staging folders go, a staged update named in state.json stays',
    what(T) === 'old' && J(listDir(e.staging)) === J(['u-keep']) && J(listDir(e.installedDir)) === J([ID]), `before ${mid} after ${J(listDir(e.staging))} T=${what(T)}`);
  e.installer.recover();
  check('IN-recover-staging a second recover changes nothing', J(listDir(e.staging)) === J(['u-keep']) && what(T) === 'old');
  // A journal recovery cannot act on: the staging folder is left exactly as it is (the journal names folders in it).
  const g = mkInstall();
  const G = path.join(g.staging, 'i-crash2', ID), GT = path.join(g.installedDir, ID);
  writeTree(G, NEW);
  writeTree(GT, OLD);
  try { swapPluginDir(G, GT, path.join(g.staging, 'swap.json'), crashFs(productSwapFs(), 2)); } catch { /* crashed */ }
  fs.writeFileSync(path.join(g.staging, 'swap.json'), '{"cut":');
  writeTree(path.join(g.staging, 'i-left3'), { 'archive.zip': 'zip' });
  const before = J(readTree(path.dirname(g.installedDir)));
  g.installer.recover();
  check('IN-recover-staging a journal that cannot be recovered leaves the staging folder alone', J(readTree(path.dirname(g.installedDir))) === before, J(listDir(g.staging)));
  const n = mkInstall();
  n.installer.recover();
  check('IN-recover-staging no staging folder yet: nothing made, nothing thrown', !fs.existsSync(n.staging) && !fs.existsSync(path.join(plugins, 'never')));
}

/** A state.json read seam that answers EBUSY (a file another process holds on Windows: atomicfile's busy retries) while `on`. */
function busyStateIO(): { io: ReadIO; on: boolean } {
  const b = { on: true } as { io: ReadIO; on: boolean };
  b.io = { win32: true, sleep: () => {}, readFileSync: (f, enc) => { if (b.on) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return fs.readFileSync(f, enc); } };
  return b;
}

async function inRecoverStateUnread(): Promise<void> {
  // A swap at a start cut short after its step 2 left the update installed and the old version parked as <id>.old in the
  // staging folder state.json names. A state.json that cannot be read (held by another process, or corrupt and moved aside) is no `{}`:
  // recover() removes nothing of the staging folder then (the crash repair needs the parked old version at the next start).
  const scene = (e: IEnv, text: string): string => {
    const O = path.join(e.staging, 'i-park1', `${UI}.old`);
    writeTree(O, OLD);
    writeTree(path.join(e.staging, 'i-left9'), { 'archive.zip': 'zip' });
    fs.mkdirSync(path.join(e.userData, 'market'), { recursive: true });
    fs.writeFileSync(path.join(e.userData, 'market', 'state.json'), text);
    return O;
  };
  const good = J({ staged: { [UI]: { version: '0.0.2', sha256: 'ab'.repeat(32), dir: `i-park1/${UI}`, dev: '1', ino: '2' } } });
  {
    const e = mkInstall();
    const O = scene(e, good);
    const b = busyStateIO();
    new Installer({ ...e.deps, state: new MarketStateFile(path.join(e.userData, 'market', 'state.json'), b.io) }).recover();
    check('IN-recover-state-busy a state.json held by another process: the staging folder stays as it is (the parked old version included)',
      what(O) === 'old' && J(listDir(e.staging)) === J(['i-left9', 'i-park1']), J(listDir(e.staging)));
  }
  {
    const e = mkInstall();
    const O = scene(e, good.slice(0, 20));
    e.installer.recover();
    check('IN-recover-state-corrupt a corrupt state.json (moved aside): the staging folder stays as it is (the parked old version included)',
      what(O) === 'old' && J(listDir(e.staging)) === J(['i-left9', 'i-park1']), J(listDir(e.staging)));
  }
  {
    const e = mkInstall();
    const O = scene(e, good);
    e.installer.recover();
    check('IN-recover-state-ok a readable state.json: the entry it names stays, the leftover goes', what(O) === 'old' && J(listDir(e.staging)) === J(['i-park1']), J(listDir(e.staging)));
  }
}

async function inBlockBusy(srv: Server): Promise<void> {
  // A persisted block (state.json `blocked`) read while the file is held by another process is not lifted: the gate stays
  // closed until the file reads again, then the block is the one on disk.
  const e = mkInstall();
  const dir = path.join(e.userData, 'market');
  const g1 = stamp(Date.now() - 7_200_000), g0 = stamp(Date.now() - 10_800_000);
  const ix = (generated: string): Obj => ({ index: { head: { schema: 1, generated, expires: stamp(Date.now() + 60 * DAY) }, catalog: { schema: 1, generated, plugins: [], revoked: [] } } });
  await srv.control(ix(g1));
  const c1 = new MarketClient(clientDeps(srv, dir));
  c1.load();
  await c1.checkNow();
  await srv.control(ix(g0));
  const s1 = await c1.checkNow(); // an older head: rollback, kept in state.json
  const b = busyStateIO();
  let now = Date.now();
  const c2 = new MarketClient(clientDeps(srv, dir, { stateIO: b.io, now: () => now }));
  c2.load();
  const busy = c2.installGate();
  b.on = false;
  now += 2_000;
  const after = c2.installGate();
  check('IN-block-busy a block read while state.json is held stays: the gate is closed meanwhile, then it is the block on disk',
    s1.phase === 'error' && s1.reason === 'rollback' && c2.visible() && J(busy) === J({ ok: false, reason: 'none' }) && J(after) === J({ ok: false, reason: 'rollback' }),
    `${J(s1)} busy=${J(busy)} after=${J(after)}`);
  await srv.clear();
}

// ---- the persisted install block (state.json `blocked`) -----------------------------------------------

async function inBlockPersisted(srv: Server): Promise<void> {
  const e = mkInstall();
  const dir = path.join(e.userData, 'market');
  const g1 = stamp(Date.now() - 7_200_000), g0 = stamp(Date.now() - 10_800_000), g2 = stamp(Date.now() - 3_600_000);
  const ix = (generated: string, o: Obj = {}): Obj => ({ index: { head: { schema: 1, generated, expires: stamp(Date.now() + 60 * DAY) }, catalog: { schema: 1, generated, plugins: [], revoked: [] }, ...o } });
  const blockedOnDisk = (): unknown => { try { return (JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')) as Obj).blocked; } catch { return 'unreadable'; } };
  await srv.control(ix(g1, { etag: '"e1"' }));
  const c1 = new MarketClient(clientDeps(srv, dir));
  c1.load();
  const s1 = await c1.checkNow();
  await srv.control(ix(g1, { etag: '"e2"', signWith: 'release' }));
  const s2 = await c1.checkNow();
  check('IN-block-persisted a failed verify blocks installs and says so in state.json', s1.phase === 'ok' && s2.phase === 'error' && s2.reason === 'verify_failed'
    && J(c1.installGate()) === J({ ok: false, reason: 'verify_failed' }) && blockedOnDisk() === 'verify_failed', `${s1.phase} ${J(s2)} ${J(blockedOnDisk())}`);
  const c2 = new MarketClient(clientDeps(srv, dir));
  c2.load();
  e.client = c2;
  e.catalog = null;
  await srv.clear();
  const r = await e.installer.install(UI);
  check('IN-block-persisted the block survives a restart: installs stay off until a head verifies (the installer asks installGate)',
    J(c2.installGate()) === J({ ok: false, reason: 'verify_failed' }) && failedWith(r, 'not_allowed') && (await srv.log()).length === 0, `${J(c2.installGate())} ${showState(r)}`);
  await srv.control(ix(g1, { etag: '"e1"' }));
  const s3 = await c2.checkNow();
  const reqs = await srv.log();
  check('IN-block-persisted a 304 for the held head lifts it, in memory and in state.json', s3.phase === 'ok' && reqs.length === 1 && reqs[0].ifNoneMatch === '"e1"'
    && J(c2.installGate()) === J({ ok: true }) && blockedOnDisk() === undefined, `${J(s3)} ${J(reqs.map(x => x.path))} ${J(blockedOnDisk())}`);
  await srv.control(ix(g0));
  const s4 = await c2.checkNow();
  const c3 = new MarketClient(clientDeps(srv, dir));
  c3.load();
  check('IN-block-persisted a rollback blocks installs too, across a restart', s4.phase === 'error' && s4.reason === 'rollback' && blockedOnDisk() === 'rollback'
    && J(c3.installGate()) === J({ ok: false, reason: 'rollback' }), `${J(s4)} ${J(blockedOnDisk())}`);
  await srv.control(ix(g2));
  const s5 = await c3.checkNow();
  const c4 = new MarketClient(clientDeps(srv, dir));
  c4.load();
  check('IN-block-persisted a newer verified head lifts it, also after the next restart', s5.phase === 'ok' && J(c3.installGate()) === J({ ok: true }) && blockedOnDisk() === undefined
    && J(c4.installGate()) === J({ ok: true }), `${J(s5)} ${J(blockedOnDisk())}`);
  // A state.json `blocked` that is not one of the block reasons (market/client.ts InstallBlock) is not read as one.
  const st = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')) as Obj;
  fs.writeFileSync(path.join(dir, 'state.json'), J({ ...st, blocked: 'whatever' }));
  const c5 = new MarketClient(clientDeps(srv, dir));
  c5.load();
  check('IN-block-persisted an unknown blocked value is ignored', J(c5.installGate()) === J({ ok: true }));
}

async function inStage(srv: Server): Promise<void> {
  const e = mkInstall();
  const buf = await offer(srv, e);
  const v = e.catalog!.plugins[0].versions[0];
  const st = await e.installer.stage(UI, v);
  const ok = !('phase' in st);
  const staged = ok ? st : null;
  const there = staged ? readTree(staged.dir)?.['plugin.json'] !== undefined && path.basename(staged.dir) === UI && path.dirname(path.dirname(staged.dir)) === e.staging : false;
  staged?.cleanup();
  check('IN-stage the shared download, unzip and listing check (Task 8 reuses it): the staged folder, its manifest and hash; cleanup removes it',
    ok && there && staged!.manifest.id === UI && staged!.sha256 === sha(buf) && listDir(e.staging).length === 0 && e.asked.length === 0 && !fs.existsSync(path.join(e.installedDir, UI)), J(ok ? { dir: 'staged' } : st));
}

// ---- More installer cases ----------------------------------------------------------------------------------------------------

const NET = { notifications: true, network: ['https://a.example.com'] };
const oldGrant = (id: string, version: string, overlays: boolean) => {
  const g = emptyGranted();
  return { pluginId: id, version, granted: { ...g, flags: { ...g.flags, overlays, notifications: !overlays } }, decidedAt: '2026-10-01T00:00:00.000Z', provides: false };
};

async function inResetOnAllow(srv: Server): Promise<void> {
  // An earlier copy of the id left a grant record that could see names (overlays, no network) and its storage; the market version can
  // send data out (network). The prompt announces the data reset, and Allow runs it before the new grant is stored.
  const m0 = parseManifest(fixtureManifest());
  const e = mkInstall();
  e.grants.set(oldGrant(UI, '0.0.0', true));
  storageFor(e.userData, m0, emptyGranted()).replaceAll({ __settings: { a: 1 }, seen: 'kept by the old copy' });
  const buf = await offer(srv, e, pack({ permissions: NET }), { permissions: NET });
  e.answers.push('allow');
  const s = await e.installer.install(UI);
  await waitFor(() => e.reg.state(UI) === 'running');
  const left = storageFor(e.userData, m0, emptyGranted()).snapshot();
  check('IN-reset-on-allow a stale record that could see names and a market version with network: Allow wipes the storage before the grant is stored',
    s.phase === 'installed' && e.asked.length === 1 && e.asked[0].reset === true && J(e.resets) === J([{ id: UI, prompted: true, grantAt: '0.0.0' }])
    && J(left) === J({ __settings: { a: 1 } }) && e.grants.get(UI)?.version === '0.0.1' && e.grants.get(UI)?.granted.network.length === 1 && e.reg.state(UI) === 'running',
    J({ s, reset: e.asked[0]?.reset, resets: e.resets, left, grant: e.grants.get(UI)?.version }));
  // A Deny wipes nothing and leaves the stale record as it was.
  const d = mkInstall();
  d.grants.set(oldGrant(UI, '0.0.0', true));
  storageFor(d.userData, m0, emptyGranted()).replaceAll({ seen: 'x' });
  d.catalog = catalogOf(srv, [rawListing(srv, buf, { permissions: NET })]);
  d.answers.push('deny');
  const sd = await d.installer.install(UI);
  check('IN-reset-on-allow a Deny runs no wipe and keeps the stale record', sd.phase === 'denied' && d.asked[0]?.reset === true && d.resets.length === 0
    && J(storageFor(d.userData, m0, emptyGranted()).snapshot()) === J({ seen: 'x' }) && d.grants.get(UI)?.version === '0.0.0', J({ sd, resets: d.resets }));
  // A wipe that fails: nothing installed, no new grant (the stale record stays, so the next try wipes again).
  const f = mkInstall({ resetPlugin: async () => { throw errno('EIO'); } });
  f.grants.set(oldGrant(UI, '0.0.0', true));
  f.catalog = catalogOf(srv, [rawListing(srv, buf, { permissions: NET })]);
  f.answers.push('allow');
  const sf = await f.installer.install(UI);
  check('IN-reset-on-allow a failed wipe installs nothing (disk) and keeps the stale record', failedWith(sf, 'disk') && f.grants.get(UI)?.version === '0.0.0'
    && !fs.existsSync(path.join(f.installedDir, UI)) && listDir(f.staging).length === 0 && f.records.get(UI) === undefined && f.reg.state(UI) === undefined, showState(sf));
  // A stale record (nothing of the id registered) that already granted notifications. The install is asked as an install:
  // no previous grant, the whole request (notifications included) as the delta, as asked with no record; the stale record still decides the data reset.
  const st = mkInstall();
  const sg = oldGrant(UI, '0.0.0', true);
  st.grants.set({ ...sg, granted: { ...sg.granted, flags: { ...sg.granted.flags, notifications: true } } });
  st.catalog = catalogOf(srv, [rawListing(srv, buf, { permissions: NET })]);
  st.answers.push('allow');
  const ss = await st.installer.install(UI);
  const sa = st.asked[0];
  const sv = sa ? buildPromptView(sa, { id: 'p1', colorClass: 'c-1', viewShown: false, lines: g => (g.flags.notifications ? [{ kind: 'notifications' as const, title: 'n', detail: '', mono: [] }] : []) }) : undefined;
  check('IN-stale-grant-fresh-ask a stale grant record with no registered manifest: asked as an install (previous undefined, the full request as the delta), the A5 reset still from the stale record',
    ss.phase === 'installed' && st.reg.manifestOf(UI) !== undefined && st.asked.length === 1 && sa.previous === undefined && J(sa.delta) === J(delta(undefined, sa.requested)) && sa.delta.flags.notifications === true
    && sa.reset === true && J(st.resets) === J([{ id: UI, prompted: true, grantAt: '0.0.0' }]) && sv?.kind === 'install' && !('previousVersion' in (sv ?? {})) && sv?.lines.some(l => l.kind === 'notifications' && !l.new) === true
    && st.grants.get(UI)?.granted.flags.overlays === false && st.grants.get(UI)?.version === '0.0.1',
    J({ ss, previous: sa?.previous, delta: sa?.delta, reset: sa?.reset, kind: sv?.kind, prev: sv?.previousVersion, resets: st.resets }));
  // No earlier record: nothing to reset.
  const n = mkInstall();
  n.catalog = catalogOf(srv, [rawListing(srv, buf, { permissions: NET })]);
  n.answers.push('allow');
  const sn = await n.installer.install(UI);
  check('IN-reset-on-allow a first install announces and runs no reset', sn.phase === 'installed' && n.asked[0]?.reset === false && n.resets.length === 0, J({ sn, resets: n.resets }));
}

async function inFirstPartyAfterAllow(srv: Server): Promise<void> {
  // The listing stops being first-party during the prompt: the record takes the listing read after Allow.
  const e = mkInstall();
  const buf = await offer(srv, e, pack(), { firstParty: true });
  e.answers.push('allow');
  e.duringAsk = () => { e.catalog = catalogOf(srv, [rawListing(srv, buf)]); };
  const s = await e.installer.install(UI);
  check('IN-first-party the record takes firstParty from the listing read after Allow', s.phase === 'installed' && e.records.get(UI)?.firstParty === false, `${showState(s)} ${J(e.records.get(UI)?.firstParty)}`);
}

async function inThrowAfterAllow(srv: Server): Promise<void> {
  // A dependency that throws after Allow (here the revocation lookup of the second precondition check): the grant is taken back.
  let boom = false;
  const e = mkInstall({ revocationOf: () => { if (boom) throw errno('EIO'); return null; } });
  await offer(srv, e);
  e.answers.push('allow');
  e.duringAsk = () => { boom = true; };
  const s = await e.installer.install(UI);
  check('IN-throw-after-allow a throw after Allow takes the new grant back (memory and file)', s.phase === 'failed' && leftNothing(e) && e.asked.length === 1, `${showState(s)} grant=${J(e.grants.get(UI)?.version)}`);
  // An earlier record (no reset: it could not see names) is put back as it was.
  boom = false;
  const p = mkInstall({ revocationOf: () => { if (boom) throw errno('EIO'); return null; } });
  p.grants.set(oldGrant(UI, '0.0.0', false));
  await offer(srv, p);
  p.answers.push('allow');
  p.duringAsk = () => { boom = true; };
  const sp = await p.installer.install(UI);
  check('IN-throw-after-allow an earlier grant record is restored', sp.phase === 'failed' && p.grants.get(UI)?.version === '0.0.0' && !fs.existsSync(path.join(p.installedDir, UI)), `${showState(sp)} grant=${J(p.grants.get(UI)?.version)}`);
}

async function inRecoverGrant(): Promise<void> {
  // A leftover staging folder of an install cut short after Allow: the grant it wrote is forgotten when nothing of the id is installed,
  // bundled or a staged update; a manual copy dropped in later would otherwise start with it and no question.
  const e = mkInstall();
  const ORPHAN = 'dev.evecyno.test.orphan', BUNDLED = 'dev.evecyno.test.bundled', INST = 'dev.evecyno.test.inst', STAGED = 'dev.evecyno.test.staged', QUIET = 'dev.evecyno.test.quiet';
  for (const id of [ORPHAN, BUNDLED, INST, STAGED]) { writeTree(path.join(e.staging, `i-${id.split('.').pop()}`, id), { 'plugin.json': '{}' }); e.grants.set(oldGrant(id, '1.0.0', false)); }
  e.grants.set(oldGrant(QUIET, '1.0.0', false)); // a grant with no leftover: never touched
  const NOGRANT = 'dev.evecyno.test.nogrant';
  writeTree(path.join(e.staging, 'i-nogrant', NOGRANT), { 'plugin.json': '{}' }); // a leftover with no grant: nothing to forget, nothing said
  // A registered plugin of the id (a folder the test's isBuiltIn does not name): its grant is not a leftover.
  const regDir = path.join(e.bundledDir, UI);
  fs.cpSync(FIXTURE, regDir, { recursive: true });
  const reg = e.reg.addPluginDir(regDir);
  writeTree(path.join(e.staging, 'i-reg', UI), { 'plugin.json': '{}' });
  e.grants.set(oldGrant(UI, '0.0.1', false));
  const from = logLines.length;
  writeTree(path.join(e.installedDir, INST), { 'plugin.json': '{}' });
  e.builtIn.add(BUNDLED);
  writeTree(path.join(e.staging, 'u-keep', STAGED), { 'plugin.json': '{}' });
  fs.mkdirSync(path.join(e.userData, 'market'), { recursive: true });
  fs.writeFileSync(path.join(e.userData, 'market', 'state.json'), J({ staged: { [STAGED]: { version: '1.0.1', sha256: 'ab'.repeat(32), dir: `u-keep/${STAGED}` } } }));
  e.installer.recover();
  await waitFor(() => e.grants.get(ORPHAN) === undefined, 2000);
  const said = logLines.slice(from).filter(l => l.includes('leftover_grant'));
  check('IN-recover-grant the grant of a leftover install with nothing of the id installed is forgotten (memory and file); the others stay',
    reg.ok && e.grants.get(ORPHAN) === undefined && !grantOnDisk(e, ORPHAN) && [BUNDLED, INST, STAGED, QUIET, UI].every(id => e.grants.get(id) !== undefined && grantOnDisk(e, id))
    && J(listDir(e.staging)) === J(['u-keep']) && J(said) === J([`INSTALL ${ORPHAN} leftover_grant_forgotten`]),
    J({ left: [ORPHAN, BUNDLED, INST, STAGED, QUIET, UI].filter(id => e.grants.get(id) !== undefined), staging: listDir(e.staging), said }));
}

function inRevocationSemver(): void {
  // A revocation names versions by semver equality (build metadata does not count), as the catalog's own duplicate check does.
  const c = { revoked: [{ id: UI, versions: ['1.0.0'], reason: 'Bad', date: '2026-10-20' }, { id: 'dev.evecyno.test.b', versions: ['2.0.0+build.7'], reason: 'Bad', date: '2026-10-20' },
    { id: 'dev.evecyno.test.all', versions: '*', reason: 'Bad', date: '2026-10-20' }] } as unknown as Catalog;
  check('IN-revocation-semver a revoked version matches the same version with other build metadata, and nothing else',
    revocationIn(c, UI, '1.0.0') !== null && revocationIn(c, UI, '1.0.0+build.1') !== null && revocationIn(c, 'dev.evecyno.test.b', '2.0.0') !== null
    && revocationIn(c, UI, '1.0.1') === null && revocationIn(c, UI, '1.0.0-rc.1') === null && revocationIn(c, 'dev.evecyno.test.other', '1.0.0') === null
    && revocationIn(c, 'dev.evecyno.test.all', '9.9.9') !== null && revocationIn(null, UI, '1.0.0') === null && revocationIn(c, UI, 'not a version') === null);
}

// ---- run -------------------------------------------------------------------------------------------------------------------------

const run = (name: string, f: () => void): void => { try { f(); } catch (e) { check(`${name} ran`, false, `threw ${codeOf(e)} ${(e as Error)?.message ?? ''}`.slice(0, 200)); } };
const runA = async (name: string, f: () => Promise<void>): Promise<void> => {
  try { await f(); } catch (e) { check(`${name} ran`, false, `threw ${codeOf(e)} ${String((e as Error)?.stack ?? e)}`.slice(0, 400)); }
};
async function main(): Promise<void> {
  run('SW-ok', swOk);
  run('SW-crash', swCrash);
  run('SW-busy-retry', swBusy);
  run('IN-source', inSource);
  run('IN-uninstall-drops-record', inUninstall);
  run('IN-records-corrupt', inRecordsCorrupt);
  run('IN-records-atomic', inRecordsAtomic);
  run('SRC-record-legacy-official', srcRecordLegacy);
  run('SRC-record-rebind-data', srcRecordRebindData);
  let srv: Server | null = null;
  try {
    srv = await startServer();
    const s = srv;
    await runA('IN-install-ok', () => inInstallOk(s));
    await runA('IN-first-party', () => inFirstParty(s));
    await runA('SRC-firstparty-install', () => srcFirstParty(s));
    await runA('SRC-install-bound', () => srcInstallBound(s));
    await runA('IN-deny', () => inDeny(s));
    await runA('IN-mismatch', () => inMismatch(s));
    await runA('IN-archive', () => inArchive(s));
    await runA('IN-preconditions', () => inPreconditions(s));
    await runA('IN-after-allow', () => inAfterAllow(s));
    await runA('IN-appeared-folder', () => inAppearedFolder(s));
    await runA('IN-theme', () => inTheme(s));
    await runA('IN-grant-ask', inGrantAsk);
    await runA('IN-start-added', inStartAdded);
    await runA('IN-uninstall-record', inUninstallRecord);
    await runA('IN-recover', inRecover);
    await runA('IN-block-persisted', () => inBlockPersisted(s));
    await runA('IN-recover-state-unread', inRecoverStateUnread);
    await runA('IN-block-busy', () => inBlockBusy(s));
    await runA('IN-stage', () => inStage(s));
    await runA('IN-reset-on-allow', () => inResetOnAllow(s));
    await runA('IN-first-party-after-allow', () => inFirstPartyAfterAllow(s));
    await runA('IN-throw-after-allow', () => inThrowAfterAllow(s));
    await runA('IN-recover-grant', inRecoverGrant);
    run('IN-revocation-semver', inRevocationSemver);
  } catch (e) { check('IN-server', false, String((e as Error)?.message ?? e)); }
  finally { srv?.stop(); }
  check('IN-no-network every socket of the run went to 127.0.0.1', hostsSeen.length > 0 && hostsSeen.every(h => h === '127.0.0.1'), [...new Set(hostsSeen)].join());
  const leak = logLines.filter(l => l.includes(root) || l.includes(os.homedir()) || l.includes('127.0.0.1') || /https?:\/\//.test(l));
  check('IN-logs-path-free no log line names a path, a home directory or a URL', leak.length === 0, leak.slice(0, 3).join(' | ').split(root).join('<tmp>'));
  check('IN-logs a line per install state change, by id and code only', logLines.some(l => /^INSTALL dev\.evecyno\.test\.ui failed archive link$/.test(l)) && logLines.some(l => /^INSTALL dev\.evecyno\.test\.ui installed 0\.0\.1$/.test(l)),
    logLines.filter(l => l.startsWith('INSTALL')).slice(0, 8).join(' | '));
  fs.rmSync(root, { recursive: true, force: true });
  suite.end();
  process.exit();
}
void main();
