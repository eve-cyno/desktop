// node --test scripts/test-public-scan.mjs
// public-scan in a scratch repository: what a stranger should not read is found, with its place, and the game's own words, check names and code words are
// not. The samples below are invented; those that look private are put together at run time, so this file does not hit the scan itself.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public-scan.mjs');
const dirs = [];
after(() => dirs.forEach(d => fs.rmSync(d, { recursive: true, force: true })));

function scan(files, ...args) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-public-scan-'));
  dirs.push(dir);
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    if (text.target) fs.symlinkSync(text.target, path.join(dir, f)); else fs.writeFileSync(path.join(dir, f), text);
  }
  const git = (...a) => execFileSync('git', a, { cwd: dir, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
  git('init', '-q');
  git('add', '-A');
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.stderr, '');
  const hits = [...r.stdout.matchAll(/^(\S+?):(\d+): ([a-z-]+): (.*)$/gm)].map(m => ({ path: m[1], line: Number(m[2]), rule: m[3], text: m[4] }));
  assert.equal(Number(/^total: (\d+)$/m.exec(r.stdout)[1]), hits.length);
  assert.equal(r.status, hits.length ? 1 : 0);
  return { hits, out: r.stdout };
}
// Each comment stands alone in a file, so that no neighbour changes the verdict.
const inComments = lines => scan(Object.fromEntries(lines.map((l, i) => [`src/f${i}.ts`, `const a = 1;\n// ${l}\nconst b = 2;\n`])));

const INTERNAL = [
  'T15c1: the retry', 'the lease (M1)', 'kept for S3', 'R6, the second half', 'see D26', 'KI-58 again', 'IND-STEP0 first', 'the DP3 sources', 'DP1-B4c came later',
  'plan section 13 has the table', 'spec 12 says when', 'SC:10', 'the colours of OF-B', 'HT-M15', 'closed by K1.14', 'the frame LB-23', 'plan 2026-11-09, part two',
  'owner ruling: never', "the owner's decision", 'the owner asked for less', 'the coordinator chose', 'lane ind-m8', 'the store lane is done', 'a re-review found it', 'review finding: too slow',
  'said the critic', 'the implementer kept it', 'fix round, late', 'review round 3', 'docs/superpowers/plans/2026-01-01-gone.md has more', 'Task 5 of it', 'the dp4 overlay',
  'the final review m4', 'Whole-branch review: kept', 'T2.4, the page', 'closed (T1)', 'round 11: shorter',
  'see ki-58', 'see KI 58', 'm4 done', 'closed in r5', 'm1: the file stays', 'the clamp (m4)', 'the owner has looked', 'owner picked it', 'Step 3 of the plan', 'gate 7a', 'wave 2', 'Codex review: fine', 'a Fable check', 'a subagent wrote it',
  'm3: the file stays', 'plan row 7',
  'kept for T2, the drones come later', 'F2: the palette opened with Ctrl+K', 'T4: the weather is read later',
];
const PUBLIC = [
  'a T2 rig and a T3 hull', 'K162 is the far side', 'CVE-2025-1234', 'UTF-8 without a BOM', 'the SHA-256 of it', 'an X11 window',
  'UI-wz-m14-late checks it', 'PU-reviewed-undo covers it', 'the owner of the job', 'an owner that holds the token', "the layer's owner decides", 'the plan buys the hull', 'Review opens the plan', 'press F5 or Shift+F10',
  'COM1 and LPT9 are device names', 'an FTS5 table', 'the EE-605 implant', 'type 34 since 2026-10-29', 'U+FE00 to U+FE0F', 'the C0 and C1 control characters', 'ISO-8601 in UTC', 'the critical path', 'under Settings > Privacy',
  '50 m3 of ore', 'the volume (m3)', 'step 3: press Save', 'the owner has a token', 'the plan of the owner', 'Shift+F10 opens the menu', 'F6 cycles the panes', 'return h.local;', '// Fullerite-C50', 'an RS256 token', 'the colour #E4B2A1', 'a step of 4 px', 'the board of the plugin',
  "the review's grant", 'they carry 5 units', 'at HH:00', 'the plan rows say so',
];

test('internal ids, pointers and process words are found', () => {
  const { hits } = inComments(INTERNAL);
  assert.deepEqual(INTERNAL.filter((l, i) => !hits.some(h => h.path === `src/f${i}.ts` && h.line === 2)), []);
});

test('game terms, check names, standards and code words are not', () => {
  assert.deepEqual(inComments(PUBLIC).hits, []);
  assert.deepEqual(scan({ 'plugins/p/docs/a.md': 'one\n', 'plugins/p/README.md': 'see `docs/a.md`\n' }).hits, []);
});

test('only the comments of code are read, but the whole text of a document', () => {
  const { hits } = scan({
    'a.ts': "check('M3: the owner ruling of KI-58');\nconst M3 = /D26/; // fine\n/* one\n * two, M4 */\n",
    'b.go': 'package b\n\nvar s = "KI-58"\n\n// after KI-59\n',
    'c.sh': 'echo "KI-58" # KI-59\n',
    'd.html': '<p>KI-58</p>\n<!-- KI-59 -->\n<script>\n// KI-60\n</script>\n',
    'e.md': '# KI-58\n',
    'f.txt': 'KI-58\n',
    'g.json': '{ "a": "KI-58" }\n',
  });
  assert.deepEqual(hits.map(h => `${h.path}:${h.line}`), ['a.ts:4', 'b.go:5', 'c.sh:1', 'd.html:2', 'd.html:4', 'e.md:1', 'f.txt:1']);
});

test('a name that the code of the same file defines is no id', () => {
  const { hits } = scan({ 'a.ts': "const T0 = 5;\nconst groups = ['G1', 'G2'];\n// T0 is the start, G1 the first group\n// G3 is not here\n", 'b.ts': '// T0 is nothing here\n' });
  assert.deepEqual(hits.map(h => `${h.path}:${h.line}`), ['a.ts:4', 'b.ts:1']);
});

test('a pointer is fine when the reader has what it leads to', () => {
  const { hits } = scan({
    'plan.md': '# Plan\n\n## Task 4: the store\n\nTask 4 before Task 9; section 2 of docs/the-long-design.md, not section 3\n',
    'docs/the-long-design.md': '# Design\n\n## 2. Data\n',
    'rfc.md': 'RFC 9110 section 7.1 says so\nsection 7.1 says so\n',
    'docs/dp2-notes.md': 'text\n',
    'link.md': 'see docs/dp2-notes.md\nsee dp2-other.md\n',
    'a.ts': '// Task 4 comes first\n',
  });
  assert.deepEqual(hits.map(h => `${h.path}:${h.line}: ${h.text}`), ['a.ts:1: Task 4', 'link.md:2: dp2', 'plan.md:5: Task 9, section 3', 'rfc.md:2: section 7.1']);
});

test('the name of a check that the code has is no id, one that it has not is', () => {
  const { hits } = scan({
    'check.ts': "check('KQ-7 the clock', f);\ntest('S27 a daily point', g);\n",
    'a.md': 'covered by KQ-7\ncovered by KQ-8\n`S27 a daily point` compares it\nS27 compares it\n`S28 a daily point` compares it\n',
  });
  assert.deepEqual(hits.map(h => `${h.path}:${h.line}: ${h.text}`), ['a.md:2: KQ-8', 'a.md:4: S27', 'a.md:5: S28']);
});

test('the released fixtures may keep their ids, never private data', () => {
  const home = ['/ho', 'me/marek'].join(''), f = 'plugins/industry/test/fixtures/industry-0.1.0/a.js';
  assert.deepEqual(scan({ [f]: `// KI-58, the owner decided\n// ${home}\n`, 'plugins/industry/test/fixtures/other/a.js': '// KI-58\n' }).hits.map(h => [h.path, h.line, h.rule]), [[f, 2, 'home-path'], ['plugins/industry/test/fixtures/other/a.js', 1, 'id']]);
});

test('one hit per line and rule, with the words that hit', () => {
  const { hits } = scan({ 'a.ts': '// M3 and M4, as the coordinator said\n' });
  assert.deepEqual(hits.map(h => [h.rule, h.text]), [['id', 'M3, M4'], ['process', 'coordinator']]);
});

test('private data is found everywhere, strings and design boards included', () => {
  const join = (...a) => a.join('');
  const cases = {
    'home-path': [join('/mnt/c/Us', 'ers/marek/x'), join('/c/Us', 'ers/marek/x'), join('/var/ho', 'me/marek'), join('$ROOT/ho', 'me/marek'), join('/run/me', 'dia/marek/disk'), join('\\\\srv\\Us', 'ers\\marek'), join('-ho', 'me-marek-Projects'), join('C--Us', 'ers-marek-x'),
      join('%2Fho', 'me%2Fmarek'), join('%5CUs', 'ers%5Cmarek'), join('/tmp/cla', 'ude-1234/x'), join('/ho', 'me/marek/x'), join('/Us', 'ers/marek/x'), join('C:', '\\Users\\Marek\\x'), join('C:', '\\\\Users\\\\Marek\\\\x')],
    'private-address': [join('10.', '44.3.2'), join('192.', '168.4.7'), join('172.', '20.1.9'), join('100.', '99.1.2'), join('box.tail1234.', 'ts.net'), join('192.', '168.1.77'), join('10.', '0.0.99'), join('fd7a:', '115c:a1e0::1'), join('nas', '.local'), join('http://marek-pc', '.local:8080/')],
    'claude-link': [join('https://claude', '.ai/public/artifacts/x'), join('https://claude', '.ai/design/p/x'), join('https://x1.claude', 'usercontent.com/y')],
    'design-id': [join('design project 0f8fad5b-d9cb-469f', '-a165-70867728950e'), join('0f8fad5b-d9cb-469f', '-a165-70867728950e')],
    'e-mail': [join('marek.k', '@mailbox.pl'), join('x', '@mailbox.pl'), join('p', '@mail.dev'), join('marek', '@firma.corp')],
    'command-center': [join('EVE-Cyno/', 'docs/roadmap.md'), join('Idea', 'Projects/x'), join('eve-cyno', '-infra'), join('../EVE', '-Cyno/work'), join('EVE-Cyno', '-wt-x'), join('work', '_state')],
  };
  for (const [rule, texts] of Object.entries(cases)) for (const t of texts) {
    const text = `x "${t}"\n`, { hits } = scan({ 'a.json': text, 'plugins/p/design/b.html': text, 'docs/open_design_sync/c.css': `/* ${text} */`, 'd.md': text });
    assert.deepEqual(hits.filter(h => h.rule === rule).map(h => h.path), ['a.json', 'd.md', 'docs/open_design_sync/c.css', 'plugins/p/design/b.html'], t);
  }
});

test('invented users, examples and service ids are no private data', () => {
  assert.deepEqual(scan({ 'a.json': [['/ho', 'me/alice/x'], ['C:', '\\\\Users\\\\Bob\\\\x'], ['pilot', '@example.org'], ['a', '@b.example'], ['127.', '0.0.1'], ['assets.stock', '@dev.evecyno.assets'], ['10.0.', '0.5'], ['pw', '@proxy.corp'], ['fd00:', ':1'], ['01900000-1111-7111', '-8111-111111111111'], ['~/.local/', 'share'], ['settings', '.local.json'], ['EVE-Cyno/', '0.9.0']].map(a => `"${a.join('')}"`).join('\n') }).hits, []);
});

test('words about how the app was made are found on design boards too', () => {
  const made = [
    'Owner 2026-11-14: a wider field', 'per the owner ruling', 'Owner decisions of that day', 'the owner&rsquo;s PC is slower', 'the owner&rsquo;s request', 'Owner finding: no tooltip',
    'Owner ask: gauges', 'Owner words: less', 'owner test round 3', 'DRAFT for owner review', 'the owner-approved prototype', 'an owner-eye shot', 'Owner 2026-11-04: it stays',
    'approved by the coordinator', 'Coordinator ruling: stop', 'revised. Not approved by the owner', 'awaiting approval', 'pending coordinator approval', 'approval pending', 'after the Opus review',
    'Fable review UX-1', 'drawn 2026-11-14 by Claude', 'Drawn 2026-11-09 for lane-fit-x', 'NOT published: a local file', 'Not in the spec, my call.', 'Wpisywana liczba 1-30', 'chce takie jak w grze', 'nawet jesli dostaje status',
  ];
  const drawn = [
    'the owner of the job', 'Owner is one of 3 characters', 'Sorted by Owner, lowest first', 'Pick at least one owner.', '<span class="as-owner">Owner</span>', 'the owner row above', 'fixed by Claude Code',
    'Request approved', 'approved 2026-11-11', 'Ruling 3 of 2026-11-09', 'lane-bar and time lane', 'the author asked for it to be pulled', 'not published by EVE-Cyno', 'Keep mine', 'Claude reads your fits',
  ];
  const files = {};
  made.forEach((l, i) => { files[`plugins/p/design/made${i}.html`] = `<p>one</p>\n<p>${l}</p>\n`; });
  drawn.forEach((l, i) => { files[`plugins/p/design/drawn${i}.html`] = `<p>one</p>\n<p>${l}</p>\n`; });
  files['docs/open_design_sync/wrapped.css'] = '/* drawn and approved by the\n   coordinator */\n';
  const { hits } = scan(files);
  assert.deepEqual(made.filter((l, i) => !hits.some(h => h.path === `plugins/p/design/made${i}.html` && h.line === 2 && h.rule === 'process')), []);
  assert.deepEqual(hits.filter(h => h.path.includes('/drawn')), []);
  assert.ok(hits.some(h => h.path === 'docs/open_design_sync/wrapped.css' && h.line === 1));
});

test('ids on design boards are counted, not listed', () => {
  const { hits, out } = scan({ 'plugins/p/design/b.html': '<p>KI-58</p>\n<!-- M4 -->\n<p>fine</p>\n', 'docs/open_design_sync/b.css': '/* M4 */\n', 'docs/open_design_sync/log.md': 'M4\n' });
  assert.deepEqual(hits.map(h => h.path), ['docs/open_design_sync/log.md']);
  assert.match(out, /^design boards, not listed: 3 lines in 2 files$/m);
});

test('a source it cannot read is a hit, not a silent pass', () => {
  assert.deepEqual(scan({ 'a.css': '/* no end\n', 'b.png': Buffer.from([0, 1, 255]), 'c.md': Buffer.from('a\0b'), 'd.dat': Buffer.from([0, 1]) }).hits.map(h => [h.path, h.rule]), [['a.css', 'unreadable'], ['c.md', 'unreadable'], ['d.dat', 'unreadable']]);
});

test('UTF-16 text is read', () => {
  const le = Buffer.from('\ufeffone\nKI-58\n', 'utf16le');
  assert.deepEqual(scan({ 'a.md': le, 'b.txt': Buffer.from(le).swap16() }).hits.map(h => `${h.path}:${h.line}: ${h.text}`), ['a.md:2: KI-58', 'b.txt:2: KI-58']);
});

test('file names are read, and the target of a link', () => {
  const uuid = ['0f8fad5b-d9cb-469f', '-a165-70867728950e'].join('');
  assert.deepEqual(scan({ [`shots/${uuid}.png`]: Buffer.from([0]), 'docs/KI-58.json': '{}', 'src/plain.json': '{}' }).hits.map(h => [h.path, h.line, h.rule]), [['docs/KI-58.json', 0, 'id'], [`shots/${uuid}.png`, 0, 'design-id']]);
  assert.deepEqual(scan({ 'a.json': { target: ['/ho', 'me/marek/x'].join('') } }).hits.map(h => [h.path, h.rule]), [['a.json', 'home-path']]);
});

test('words that a line break parts are found, on the line where they start', () => {
  const { hits } = scan({ 'a.ts': '// one\n// so the owner\n// decided this\nf();\n', 'b.ts': '/* so the owner\n * decided this */\n', 'c.md': 'as the owner\ndecided this\n', 'd.ts': '// so the owner\nf(); // decided this\n' });
  assert.deepEqual(hits.map(h => `${h.path}:${h.line}: ${h.rule}`), ['a.ts:2: process', 'b.ts:1: process', 'c.md:1: process']);
});

test('paths narrow the scan', () => {
  assert.deepEqual(scan({ 'a/x.md': 'M4\n', 'b/x.md': 'M4\n' }, 'b').hits.map(h => h.path), ['b/x.md']);
});

test('every entry of the allow list has a reason and a valid pattern', () => {
  const list = JSON.parse(fs.readFileSync(path.join(path.dirname(SCRIPT), 'public-scan-allow.json'), 'utf8'));
  for (const e of list) {
    assert.ok(e.reason?.length > 10, JSON.stringify(e));
    assert.ok(e.text && new RegExp(e.text, 'u'), JSON.stringify(e));
    assert.deepEqual(Object.keys(e).filter(k => !['rule', 'text', 'near', 'with', 'path', 'reason'].includes(k)), []);
  }
});
