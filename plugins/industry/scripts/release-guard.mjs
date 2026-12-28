// The --release guard: a release archive ships only an engine that was built from a clean, reproducible, current tree.
import { spawnSync } from 'node:child_process';

const git = (repoDir, ...args) => spawnSync('git', ['-C', repoDir, ...args], { encoding: 'utf8' });

/** '' when the engine source (packages/industry-wasm) at `sourceCommit` equals the one at HEAD; else the reason it is stale or unknowable. Fails closed when git cannot tell. */
export function engineStaleness(repoDir, sourceCommit) {
  if (typeof sourceCommit !== 'string' || !/^[0-9a-f]{7,40}$/i.test(sourceCommit)) return 'its manifest has no usable sourceCommit';
  const short = sourceCommit.slice(0, 12);
  if (git(repoDir, 'cat-file', '-e', `${sourceCommit}^{commit}`).status !== 0) return `sourceCommit ${short} is not a commit of this repository`;
  if (git(repoDir, 'merge-base', '--is-ancestor', sourceCommit, 'HEAD').status !== 0) return `sourceCommit ${short} is not an ancestor of HEAD`;
  const d = git(repoDir, 'diff', '--quiet', sourceCommit, 'HEAD', '--', 'packages/industry-wasm');
  if (d.status === 0) return '';
  return d.status === 1 ? `stale: packages/industry-wasm changed since sourceCommit ${short}` : 'git cannot compare packages/industry-wasm with its sourceCommit';
}

/** The reasons the manifest is not releasable (empty array: it is). `staleness` comes from engineStaleness. */
export function engineProblems(manifest, staleness) {
  const bad = [];
  if (manifest.dirty !== false) bad.push('built from a dirty tree (dirty: true, or the field is missing)');
  if (manifest.reproducible !== true) bad.push('not verified reproducible (rebuild without --skip-repro)');
  if (staleness) bad.push(staleness);
  return bad;
}

/**
 * '' when what goes into the archive from this repository besides the engine, plugins/industry and the universe pack host/data/sde.universe
 * (scripts/systems-data.mjs), has no uncommitted or untracked change (ignored build output aside); else the reason. Fails closed when git
 * cannot tell.
 */
export function pluginTreeDirty(repoDir) {
  const s = git(repoDir, 'status', '--porcelain', '--', 'plugins/industry', 'host/data/sde.universe');
  if (s.status !== 0) return 'git cannot tell whether plugins/industry and host/data/sde.universe are clean';
  return s.stdout.trim() === '' ? '' : 'or host/data/sde.universe has uncommitted changes (a release archive is built from a committed tree)';
}
