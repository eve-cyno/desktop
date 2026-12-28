// Copies the engine files from packages/industry-wasm/dist/ into a plugin folder, after checking them against dist/MANIFEST.json.
// Refuses (throws, copies nothing) when a file is missing or has no sha256 in manifest.files, or a sha256 does not match the file.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

/** The files of the engine package that the plugin ships (dist/ names). */
export const ENGINE_FILES = ['client.js', 'worker.js', 'wasm_exec.js', 'industry.wasm', 'MANIFEST.json', 'LICENSE', 'NOTICE'];
/** Licence files that live in the package, not in dist/: [package-relative source, name in the engine folder]. */
export const PACKAGE_LICENCES = [['licenses/GO-LICENSE', 'GO-LICENSE']];

const sha = buf => createHash('sha256').update(buf).digest('hex');

/** Reads every ENGINE_FILES file once and checks it against manifest.files; returns [name, buffer] pairs. Throws on a missing file, a missing or wrong hash, or a manifest that names another module file. */
export function verifyEngine(distDir) {
  let manifest;
  try { manifest = JSON.parse(readFileSync(join(distDir, 'MANIFEST.json'), 'utf8')); } catch { throw new Error('engine: dist/MANIFEST.json is missing or unreadable (build packages/industry-wasm first)'); }
  if (manifest.module !== 'industry.wasm' || manifest.wasmExec !== 'wasm_exec.js') throw new Error('engine: MANIFEST.json does not name industry.wasm and wasm_exec.js as the module files');
  const hashes = manifest.files;
  if (!hashes || typeof hashes !== 'object') throw new Error('engine: MANIFEST.json has no files map (rebuild packages/industry-wasm)');
  const buffers = [];
  for (const f of ENGINE_FILES) {
    if (!existsSync(join(distDir, f))) throw new Error(`engine: dist/${f} is missing`);
    // The manifest cannot hash itself: its own file is the one entry that is not checked.
    const buf = readFileSync(join(distDir, f));
    if (f !== 'MANIFEST.json') {
      const hash = hashes[f];
      if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) throw new Error(`engine: MANIFEST.json has no sha256 for ${f}`);
      if (sha(buf) !== hash) throw new Error(`engine: ${f} does not match its sha256 in MANIFEST.json`);
    }
    buffers.push([f, buf]);
  }
  return buffers;
}

/** Verifies `distDir` (and the package licences under `pkgDir`), then writes the verified bytes to `destDir`. Nothing is created when verification fails. */
export function copyEngine(distDir, pkgDir, destDir) {
  const buffers = verifyEngine(distDir);
  for (const [src] of PACKAGE_LICENCES) if (!existsSync(join(pkgDir, src))) throw new Error(`engine: ${src} is missing in the package`);
  mkdirSync(destDir, { recursive: true });
  for (const [f, buf] of buffers) writeFileSync(join(destDir, f), buf);
  for (const [src, name] of PACKAGE_LICENCES) copyFileSync(join(pkgDir, src), join(destDir, name));
}
