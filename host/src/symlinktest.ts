import fs from 'node:fs';

// A non-admin Windows user without Developer Mode cannot create symlinks: fs.symlinkSync throws EPERM there. A check that needs the link reports
// SKIP (never PASS) and runs on. Every other platform and every other error code still throws, as before. A directory link passes 'junction',
// which Windows creates without the privilege (POSIX ignores the type).
export const SYMLINK_SKIP_REASON = 'symlinks need Developer Mode or an elevated session on Windows';

/** Test seam: the platform and the link call can be replaced. */
export interface SymlinkIo { platform?: NodeJS.Platform; symlinkSync?: typeof fs.symlinkSync }

/** Make the link and return true; on Windows with EPERM print `SKIP <what>: <reason>` and return false. Anything else throws. `what` names the
 *  check (never a bare step name: judge_test reads `SKIP <step>: ` as the whole step skipped). */
export function trySymlink(target: string, linkPath: string, what: string, type?: 'dir' | 'file' | 'junction', io: SymlinkIo = {}): boolean {
  const platform = io.platform ?? process.platform;
  const link = io.symlinkSync ?? fs.symlinkSync;
  try { link(target, linkPath, type); return true; } catch (e) {
    if (platform === 'win32' && (e as { code?: string }).code === 'EPERM') { console.log(`SKIP ${what}: ${SYMLINK_SKIP_REASON}`); return false; }
    throw e;
  }
}
