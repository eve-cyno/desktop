// A scratch directory that can only delete inside itself.
//   const s = createScratch({ parent, prefix });   // mkdtemp under parent (default the OS temp dir)
//   s.join('a', 'b')    // a path inside the root; refuses '..' segments and absolute parts
//   s.remove(path)      // rm -rf of path, only if path is the root or inside it
//   s.dispose()         // removes the root; every later call throws
// remove() refuses a relative path, any path with a '..' segment, a path whose lexical form is outside the root, and a path
// whose real path (symlinks followed) is outside the root: a symlink inside the root that points outside is refused too,
// even though deleting the link alone would be harmless, so no caller ever learns to rely on removing links.
import { lstatSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

const hasDotDot = (p) => p.split(/[\\/]+/).includes('..');
const inside = (root, p) => {
  if (p === root) return true;
  const rel = relative(root, p);
  return rel !== '' && !rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel);
};

// The real path of p: of p itself when it exists (a symlink is followed), else of its nearest existing ancestor plus the rest.
function realOf(p) {
  let head = p;
  const tail = [];
  for (;;) {
    let exists = false;
    try { lstatSync(head); exists = true; } catch { /* missing */ }
    if (exists) {
      try { return join(realpathSync(head), ...tail.reverse()); } catch { return null; } // a dangling link
    }
    const up = resolve(head, '..');
    if (up === head) return null;
    tail.push(head.slice(up.length).replace(/^[\\/]+/, ''));
    head = up;
  }
}

export function createScratch({ parent = tmpdir(), prefix = 'industry-wasm-' } = {}) {
  if (typeof prefix !== 'string' || prefix === '' || /[\\/]/.test(prefix) || prefix.includes('..')) {
    throw new Error(`safe-scratch: bad prefix ${JSON.stringify(prefix)}`);
  }
  const root = realpathSync(mkdtempSync(join(realpathSync(parent), prefix)));
  let disposed = false;
  const alive = () => { if (disposed) throw new Error(`safe-scratch: ${root} is disposed`); };

  function check(target) {
    alive();
    if (typeof target !== 'string' || target === '') throw new Error('safe-scratch: the path must be a non-empty string');
    if (hasDotDot(target)) throw new Error(`safe-scratch: refusing a path with a '..' segment: ${target}`);
    if (!isAbsolute(target)) throw new Error(`safe-scratch: refusing a path that is not absolute: ${target}`);
    const lexical = resolve(target);
    if (!inside(root, lexical)) throw new Error(`safe-scratch: refusing ${target}: outside the scratch root ${root}`);
    const real = realOf(lexical);
    if (real === null || !inside(root, real)) {
      throw new Error(`safe-scratch: refusing ${target}: its real path is outside the scratch root ${root}`);
    }
    return lexical;
  }

  return {
    root,
    join(...parts) {
      alive();
      for (const p of parts) {
        if (typeof p !== 'string' || p === '') throw new Error('safe-scratch: join parts must be non-empty strings');
        if (isAbsolute(p)) throw new Error(`safe-scratch: join part is absolute: ${p}`);
        if (hasDotDot(p)) throw new Error(`safe-scratch: join part has a '..' segment: ${p}`);
      }
      return join(root, ...parts);
    },
    remove(target) {
      rmSync(check(target), { recursive: true, force: true }); // force: a missing path is not an error
    },
    dispose() {
      if (disposed) return;
      check(root);
      rmSync(root, { recursive: true, force: true });
      disposed = true;
    },
  };
}
