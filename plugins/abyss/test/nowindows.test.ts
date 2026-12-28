// Names are never read: the room is found from NPC lines alone, so the plugin asks the host for no window list, no character name and
// no character list. The scan runs over the sources; the detector is proven on cases that must and must not match.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripComments } from './nonode.js';
import { NAMES_NOTE } from '../src/pages/mainview.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..'); // build/test/ -> the plugin root
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
// Every `windows` member except displays and moveSupport (Mining Overlay geometry) is refused, so is a bare `windows` (an alias), and
// any `character` or `windowClass` token outside comments.
const readsNames = (text: string): boolean => {
  // The main page's names note explains the hotkey permission in words that contain "windows" and "character": that one sentence is let
  // through, character for character; any other use of the words is still caught.
  const code = stripComments(text).split(NAMES_NOTE).join('');
  return /\bwindows\b(?!\s*\??(?:\.\s*(?:displays|moveSupport)\b|:))/.test(code) || /\b(?:character|windowClass)\b|\bcharacters\s*\??\./.test(code);
};

test('src/** reads no window list, no character name and no character list', () => {
  const files = walk(join(root, 'src')).filter((f) => f.endsWith('.ts'));
  assert.ok(files.some((f) => f.endsWith('host.ts')), 'the scan sees src/');
  assert.deepEqual(files.filter((f) => readsNames(readFileSync(f, 'utf8'))).map((f) => relative(root, f)), []);
});

const mustCatch: Record<string, string> = {
  'windows.list': `const w = api().windows.list();`,
  'optional chain': `api().windows?.list();`,
  'a window character': `const n = win.character;`,
  'characters.list': `const c = await api().characters.list();`,
  'characters optional': `api().characters?.list();`,
  'destructured character': `api().windows.onChanged((ws) => ws.forEach(({ character }) => use(character)));`,
  'bracket character': `const n = w["character"];`,
  'an alias of windows': `const l = api().windows; l.list();`,
  'windows.subscribe': `api().windows.subscribe(cb);`,
  'windows.extraClasses': `api().windows.extraClasses();`,
  'windows.onChanged': `api().windows.onChanged(cb);`,
  'the names note sentence with a window list call beside it': `const t = '${NAMES_NOTE}'; api().windows.list();`,
  'windowClass': `const c = w.windowClass;`,
};
const mustPass: Record<string, string> = {
  'a line comment': `// windows.list() is never called\nconst a = 1;`,
  'a block comment': `/* characters.list and win.character are not read */ const a = 1;`,
  'windows.displays': `const d = api().windows.displays();`,
  'a type member declaration (no access)': `interface H { windows?: Pick<WindowsNamespace, 'displays'> }`,
  'windows.moveSupport': `const m = api().windows?.moveSupport;`,
  'the names note sentence, exactly': `const t = '${NAMES_NOTE}';`,
  'words that contain them': `const mywindows = 1; const noncharacters = 2; const characterId = 3;`,
};
for (const [name, src] of Object.entries(mustCatch)) test(`nowindows catches: ${name}`, () => assert.ok(readsNames(src), src));
for (const [name, src] of Object.entries(mustPass)) test(`nowindows passes: ${name}`, () => assert.ok(!readsNames(src), src));
