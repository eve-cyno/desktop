// The tsconfigs have different rootDirs (src, renderer-src), so a source file in shared/ cannot be compiled by both. Pure shared modules
// are copied into each tree; the copies (*.gen.ts) are committed, so a fresh clone type-checks without a build. Edit the file in shared/,
// never a copy. `node scripts/sync-shared.mjs` regenerates (build and build:test do); `--check` changes nothing and exits 1 when a copy
// differs from its source or a *.gen.ts in src/, renderer-src/ or a plugin's src/ has no source (the unit gate runs it before tsc).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODULES = [{ from: 'shared/characters-fit.ts', to: ['src/characters/fit.gen.ts', 'renderer-src/characters-fit.gen.ts'] },
  { from: 'shared/theme-apply.ts', to: ['src/themes/apply.gen.ts', 'renderer-src/theme-apply.gen.ts'] },
  { from: 'shared/rail-fit.ts', to: ['src/rail-fit.gen.ts', 'renderer-src/rail-fit.gen.ts'] },
  { from: 'shared/widthmode.ts', to: ['src/widthmode.gen.ts', 'renderer-src/widthmode.gen.ts'] },
  { from: 'shared/reorder.ts', to: ['src/reorder.gen.ts', 'renderer-src/reorder.gen.ts'] },
  { from: 'shared/windowclasses.ts', to: ['src/windowclasses.gen.ts', 'renderer-src/windowclasses.gen.ts'] },
  { from: 'shared/monitors.ts', to: ['src/monitors.gen.ts', 'renderer-src/monitors.gen.ts'] },
  { from: 'shared/formrules.ts', to: ['src/formrules.gen.ts', 'renderer-src/formrules.gen.ts'] },
  { from: 'shared/numfmt.ts', to: ['src/numfmt.gen.ts', 'renderer-src/numfmt.gen.ts'] },
  { from: 'shared/turnsfield.ts', to: ['src/turnsfield.gen.ts', 'renderer-src/turnsfield.gen.ts'] },
  { from: 'shared/aifmt.ts', to: ['src/aifmt.gen.ts', 'renderer-src/aifmt.gen.ts'] },
  { from: 'shared/promptnote.ts', to: ['src/promptnote.gen.ts', 'renderer-src/promptnote.gen.ts'] },
  // The call tags of AI Chat's text tool protocol: the plugin parses and defuses with them, the AI service counts them for its log (blocks=).
  { from: 'shared/calltags.ts', to: ['src/ai/calltags.gen.ts', '../plugins/aichat/src/logic/calltags.gen.ts'] },
  // The plugin database (packages/store-core, see above): the guard and the engine ship in the app; the guard table and its runner are for selftest-store.
  // `rewrite` turns the package's `./x.js` imports into the copies' `./x.gen`.
  ...['types', 'guard', 'engine'].map(n => ({ from: `../packages/store-core/src/${n}.ts`, to: [`src/store/${n}.gen.ts`], rewrite: true })),
  ...['guard-table', 'guard-run'].map(n => ({ from: `../packages/store-core/test/${n}.ts`, to: [`src/store/${n}.gen.ts`], rewrite: true }))];
// Every plugin's src/ too: a copy there (AI Chat's calltags.gen.ts) whose MODULES entry is gone is an orphan as well.
const pluginSrcDirs = () => fs.readdirSync(path.join(root, '../plugins'), { withFileTypes: true })
  .filter(e => e.isDirectory() && fs.existsSync(path.join(root, '../plugins', e.name, 'src'))).map(e => `../plugins/${e.name}/src`);
const GEN_DIRS = ['src', 'renderer-src', ...pluginSrcDirs()];
const check = process.argv.includes('--check');

const render = (m, body) => `// GENERATED from host/${m.from} by scripts/sync-shared.mjs: do not edit.\n${m.rewrite ? body.replace(/from '(?:\.\.\/src|\.)\/([\w-]+)\.js'/g, "from './$1.gen'") : body}`;
let bad = 0;
for (const m of MODULES) {
  const body = fs.readFileSync(path.join(root, m.from), 'utf8');
  for (const to of m.to) {
    const file = path.join(root, to);
    const want = render(m, body);
    if (check) {
      const have = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
      if (have !== want) { console.error(`shared-sync: ${to} ${have === null ? 'is missing' : 'differs from ' + m.from}`); bad++; }
    } else fs.writeFileSync(file, want);
  }
}
// A *.gen.ts nobody generates any more is an orphan. Tables made by their own generator from downloaded data are not copies of shared/.
const OTHER_GENERATORS = ['src/confusables.gen.ts']; // scripts/build-confusables.mjs
const known = new Set([...MODULES.flatMap(m => m.to), ...OTHER_GENERATORS]);
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
for (const dir of GEN_DIRS) {
  for (const f of walk(path.join(root, dir))) {
    const rel = path.relative(root, f).split(path.sep).join('/');
    if (rel.endsWith('.gen.ts') && !known.has(rel)) { console.error(`shared-sync: ${rel} has no source in shared/`); bad++; }
  }
}
if (check) { if (bad > 0) process.exit(1); console.log('shared-sync: ok'); }
