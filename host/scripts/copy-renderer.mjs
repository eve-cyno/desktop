// Cross-platform replacement for `rm -rf dist/renderer && cp -r renderer dist/renderer`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
fs.rmSync(path.join(root, 'dist/renderer'), { recursive: true, force: true });
fs.cpSync(path.join(root, 'renderer'), path.join(root, 'dist/renderer'), { recursive: true });

// Bundled host fonts (OFL-1.1): only the latin and latin-ext woff2 files of the weights the design uses, plus each licence text.
const fontDir = path.join(root, 'dist/renderer/host/fonts');
const FONTS = [
  { pkg: 'space-grotesk', weights: [300, 400, 500, 600, 700] },
  { pkg: 'jetbrains-mono', weights: [400, 500, 600] },
  { pkg: 'figtree', weights: [400, 500, 600, 700] },
];
for (const { pkg, weights } of FONTS) {
  const src = path.join(root, 'node_modules/@fontsource', pkg);
  const out = path.join(fontDir, pkg);
  fs.mkdirSync(out, { recursive: true });
  for (const w of weights) for (const sub of ['latin', 'latin-ext']) {
    const f = `${pkg}-${sub}-${w}-normal.woff2`;
    fs.copyFileSync(path.join(src, 'files', f), path.join(out, f));
  }
  fs.copyFileSync(path.join(src, 'LICENSE'), path.join(out, 'LICENSE'));
}
