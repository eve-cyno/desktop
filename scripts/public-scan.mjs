#!/usr/bin/env node
// public-scan: finds what a stranger should not meet in a public repository.
//   node scripts/public-scan.mjs [paths...]
// It reads the git-tracked files (or those under the paths) and prints one line per place, `path:line: rule: the words`, then the total. Exit 0 when clean.
//   In the comments of code and the whole text of documents (.md, .txt): id (a number of an internal plan, review or board), process (words of the way the
//   app was made), pointer (a section, task or file of a document that is not here).
//   In whole files, strings and design boards included: home-path, private-address, claude-link, design-id, e-mail, command-center.
//   File names and the targets of links are read too (line 0), and phrases that a line break parts. A file with NUL bytes is read as UTF-16 when it opens
//   with that mark, skipped when its extension says picture, sound or archive (BINARY), and is a hit otherwise.
//   Design boards (plugins/*/design, docs/open_design_sync/*.html and *.css) keep their ids; the scan only counts those lines. Their captions and comments
//   say what the design is and not who decided it: the person, the approval, the reviewer and the quote are listed (process).
// Words that look like a hit and are none go into public-scan-allow.json: { text, near?, with?, path?, rule?, reason }, regular expressions: `rule` and `text`
// are for the whole name and the whole match, `near` must be found in the words around it, `with` must match a stretch of the line that holds it, `path` is for the path. Never list a real hit there: reword the comment.
// Not found, because real text looks the same: a bare `m4` or `r5` (m3 is a volume, r1 a token), `step 3` and `board 5` (they number steps and boards that
// are here), a lower-case id in a file name, a UUID of another version than 4, private data inside pictures.
// Names of people are not its business: another guard has that list.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyse, closeParser, kindOf, loadParser } from './lib/comments.mjs';

const args = process.argv.slice(2);
if (args.some(a => a.startsWith('-'))) { console.error('usage: node scripts/public-scan.mjs [paths...]'); process.exit(2); }
const git = a => execFileSync('git', ['--literal-pathspecs', ...a], { maxBuffer: 1 << 28 }).toString('utf8');
const top = git(['rev-parse', '--show-toplevel']).trim();
const pick = args.map(p => path.relative(top, path.resolve(p)).split(path.sep).join('/') || '.');
process.chdir(top);
const tracked = git(['ls-files', '-z']).split('\0').filter(Boolean);
const wanted = pick.length ? git(['ls-files', '-z', '--', ...pick]).split('\0').filter(Boolean) : tracked;
const ALLOW = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'public-scan-allow.json'), 'utf8'))
  .map(e => ({ rule: e.rule && new RegExp(`^(?:${e.rule})$`, 'u'), text: new RegExp(`^(?:${e.text})$`, 'u'), near: e.near && new RegExp(e.near, 'iu'), with: e.with && new RegExp(e.with, 'giu'), path: e.path && new RegExp(e.path, 'u') }));
const isBoard = p => /^plugins\/[^/]+\/design\/|^docs\/open_design_sync\/.*\.(?:html|css)$/.test(p);

// ---- rules for comments and documents ---------------------------------------------------------------------------------
const YEAR = String.raw`20\d\d-\d\d`;
const RULES = [
  ['process', /\bcoordinators?\b/gi],
  ['process', /\b(?:re-?review(?:s|ed|er)?\b|reviewer's\b|(?:a|the) review's\b(?! grant)|review(?:er)?'?s? (?:findings?|rounds?|fix(?:es)?|addendum|focus|seat|r\d|items?|of 20\d\d)\b|(?:final|whole-branch|trust|design|stage \d|round \d|Opus|Sonnet|Fable) review\b)/gi],
  ['process', /\b(?:implementers?|critics?|rulings?|fix (?:round|wave)s?|as-built|errat(?:um|a)|carry \d+\b(?!\.| units)|stage fixes)\b/gi],
  ['process', new RegExp(String.raw`\bowner(?:'s|s')? (?:pre-flight |hand |portal |opacity |real |tall |own |Windows )?(?:rulings?|decisions?|answers?|questions?|notes?|requests?|calls?(?! \`)|tests?(?: \d+)?|checks?|walks?|captures?|feedback|reviews?|proposals?|screenshots?|eye|words?|wording|size|KWin|EVE|desktop|display|dev scripts?|view|PC|laptop|machine|pane|OQ\d*|[A-Z]\d+|${YEAR}[-\d]*)\b|\bowner-(?:approved|eye (?:review|pass|walk|\d+))|\bthe owner (?:asked|said|decided|chose|wants|wanted|approved|saw|reported|met|picks?|sees)\b|\bapproved by\b`, 'gi')],
  ['process', /\bthe owner (?:(?:has|had|have) )?(?:looked|picked|confirmed|accepted|rejected|ruled|tested|tried|told|preferred|prefers|noticed|signed off|gave|agreed|liked|likes)\b|\bowner (?:picked|asked|said|decided|chose|wanted|approved|reported|looked|confirmed|accepted|rejected|ruled|tested)\b|\bthe owner (?:has|had) (?:asked|said|decided|chosen|seen|approved)\b/gi],
  ['process', /\b(?:Codex|Opus|Sonnet|Fable)(?:'s)? (?:reviews?|checks?|pass|evidence|findings?|audit)\b|\bsub-?agents?\b|\bgate \d+[a-z]\b|\bwaves? \d+\b/gi],
  ['process', /\bround \d+[a-z]?\b/gi, (m, code) => !code('round')],
  ['process', /\blane \d+\b/gi, (m, code) => !code('lane')],
  ['process', /\blane[- ](?!\d)(?:[a-z]+[- ]?)?[a-z]*\d[\w-]*|\blane-[a-z]+(?:-[a-z0-9]+)*|\blanes? (?:rulings?|ind|eyes)\b|\b(?:later|store|motion|assets|this|industry|fit|host) lane\b/gi],
  ['pointer', new RegExp(String.raw`\b(?:plan|spec|design note|brief|addendum)(?:'s)?,? (?:§ ?)?(?:sections?\b(?! \d)|tasks?\b(?! \d)|rows? (?:\d|[A-Z]\d)|decisions?\b|\d|[A-Z]{1,3}-?\d|${YEAR})[-.\w]*`, 'gi')],
  ['pointer', /\bsteps? \d+[a-z]? (?:of|in) (?:the|this|its|that) (?:plan|spec|brief)\b/gi],
  ['pointer', /\bsections? \d[\w.]*|§ ?[\d.]+|\b[Tt]asks? \d+[a-z]?\b|\b[Pp]hase \d[a-zA-Z]?\b|\b(?!HH:00)[A-Z]{2}:\d+\b|\bdp\d\b(?![\d.])|\bdp\d-[\w-]+|\bind-m\d+\b|\b(?:review|fix|finding|item) [mlh]-?\d+\b/g, (_, code, m, p) => !isHere(m, p)],
  ['pointer', /\b(?:docs|\.superpowers|\.claude)\/[\w./-]+\.(?:md|html)\b/g, m => !tracked.some(t => t === m || t.endsWith(`/${m}`))],
  ['id', /\bki[- ]\d+\b|\((?!m3\b)[mr]\d{1,2}\)|(?<=^\s*\/\/ )m\d{1,2}(?=(?:, m\d{1,2})*: )|(?<![\w.$\/'"`-])(?!m3\b)m\d{1,2}(?=: )|(?<![\w.$\/'"`-])[mr]\d{1,2} (?:done|fixed|closed)\b|\b(?:closed|fixed|done) in [mr]\d{1,2}\b/gi, (m, code) => !code(/[mr]\d+/i.exec(m)?.[0])],
  ['id', /(?<![\w$.#/@+\\%&-])[A-Za-z][A-Za-z0-9]*(?:[-.][A-Za-z0-9]+)*(?!\w)/g, (token, code, m) => isId(token, code) && !isName(token, m)],
];
// Prefixes whose second part is a word and not a number.
const WORD_ID = /^(?:IND-[A-Z0-9]|OF-[A-Z]\b|OF-[A-Z]\d)/;
const ID = /^[A-Z]{1,6}\d{1,4}(?:[a-z]\d{0,2}|[a-z]{2})?$/;
// isHere(match, path): the words lead to something a reader has: a numbered task or section when this document, or a document that it names, has that
// heading; a section of an RFC named before it on the line; a part of the name of a tracked file.
const headings = new Map();
function headingsOf(p) {
  if (headings.has(p)) return headings.get(p);
  const own = new Set(), said = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  for (const [, task, n] of said.matchAll(/^#{1,6} (Task )?(\d+(?:\.\d+)*)/gm)) own.add(`${task ? 'task' : 'section'} ${n}`);
  headings.set(p, own);
  for (const [name] of said.matchAll(/[\w./-]+\.md\b/g)) {
    const at = tracked.find(t => t === name || (name.length > 12 && t.endsWith(`/${name}`)));
    if (at && at !== p) for (const h of headingsOf(at)) own.add(h);
  }
  return own;
}
function isHere(m, p) {
  const [, kind, n] = /^(section|task)s? (\d+(?:\.\d+)*)/i.exec(m[0]) ?? [];
  if (kind) return (kind === 'section' && /\bRFC \d+/.test(m.input.slice(0, m.index))) || (kindOf(p) === 'doc' && headingsOf(p).has(`${kind.toLowerCase()} ${n}`));
  if (!/^dp\d/.test(m[0])) return false;
  const name = /[\w./-]*$/.exec(m.input.slice(0, m.index))[0] + /^[\w./-]*/.exec(m.input.slice(m.index))[0];
  return name.includes('.') && tracked.some(t => t === name || t.endsWith(`/${name}`));
}
// isName(token, match): the name of a check or test, which a reader finds in the code. A string there opens with the token (one with a hyphen), or with
// the words in backticks that hold it. The samples in the test of this script are no names.
const opens = new Map();
function opensString(text) {
  if (!opens.has(text)) {
    const re = `['"]${text.replace(/[^\w\s-]/g, '[$&]')}([^[:alnum:]]|$)`;
    let found = true;
    try { git(['grep', '-qIE', '-e', re, '--', ...tracked.filter(t => /\.(?:[cm]?[jt]s|go)$/.test(t) && kindOf(t) && t !== 'scripts/test-public-scan.mjs')]); } catch { found = false; }
    opens.set(text, found);
  }
  return opens.get(text);
}
function isName(token, m) {
  if (/^[A-Z\d.]+[a-z]?-/.test(token) && opensString(token)) return true;
  const span = [...m.input.matchAll(/`([^`]+)`/g)].find(s => s.index < m.index && s.index + s[0].length >= m.index + token.length + 1)?.[1];
  return span !== undefined && span !== token && opensString(span);
}
// isId(token): capitals and a number, alone or in a chain with hyphens. A token with a word in small letters is the name of a check (`UI-wz-late`, `PU-reviewed-undo`), unless it
// opens with a plain id.
function isId(token, code) {
  if (WORD_ID.test(token)) return true;
  if (/^[A-Z]\d+(?:\.[a-z]\w{2,})+$/.test(token)) return false; // S33.columns: a key of the code
  const parts = token.split(/[-.]/);
  if (parts.some(p => /^[a-z]{3,}/.test(p)) && !/^(?:[A-Z]|DP)\d+$/.test(parts[0])) return false;
  const found = parts.filter((p, i) => ID.test(p) || (/^\d+[a-z]?$/.test(p) && i > 0 && token.includes(`${parts[i - 1]}-${p}`) && /^[A-Z]{1,6}$/.test(parts[i - 1])));
  return found.length > 0 && !code(token) && !found.every(p => ID.test(p) && code(p));
}

// ---- rules for whole files ----------------------------------------------------------------------------------------------
const PRIVATE = [
  ['home-path', /\/tmp\/claude-\d+|(?<!\w)-home-\w+-[A-Z][\w-]*|\b[A-Z]--Users-\w+/g],
  ['home-path', /(?:(?:(?<![\w.])|(?<=\$\{?\w+\}?))\/(?:home|Users)\/|(?<!\w)\/(?:(?:mnt\/)?[a-z]\/Users|var\/home|run\/media)\/|%(?:2F|5C)(?:home|Users)%(?:2F|5C)|\\\\[\w.-]+(?:\\+[\w.$-]+)*\\+users\\+|\b[A-Za-z]:(?:\\+|\/)users(?:\\+|\/))[^\\/\s"'`<>()|,;:*?$&%#\]}]+/gi],
  ['private-address', /(?<![\d.])(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}(?![\d.]*\d)|\b[\w-]+\.ts\.net\b/g],
  ['private-address', /(?<![\w:])f[cd][0-9a-f]{2}:[0-9a-f:]*[0-9a-f](?![\w:])|(?<![\w.$~/-])(?:[\w-]+(?:\.[\w-]+)*@)?(?!\d+\.local\b)[a-z0-9][\w-]*\.local(?=$|[:/\s"'`]|\.(?:$|\s))(?!\s*(?:[=!&|?]|\)))/gi],
  ['private-address', /(?<=:\/\/)[\w.-]+\.local\b/gi],
  ['claude-link', /\bclaude\.(?:ai|site)\/[\w./-]+|[\w.-]*\bclaudeusercontent\.com\b[\w./-]*/gi],
  ['design-id', /\b(?:project|artifact|design|slug)\b[^\n]{0,30}?\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|\b[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi],
  ['e-mail', /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g],
  ['command-center', /(?:\.\.\/EVE-Cyno(?![\w-])|\bEVE-Cyno\/(?:docs|scripts|work|\.claude|CLAUDE|llms)\b)[\w./-]*|\bEVE-Cyno-wt-[\w-]+|\bwork_state\b|\bIdeaProjects\b|\beve-cyno-infra\b/g],
];

// ---- rules for design boards --------------------------------------------------------------------------------------------
// Boards are read whole, so these name who asked, approved or reviewed, never a word that a drawn window uses ("Owner", "Request approved").
const BOARD = [
  /\bcoordinators?\b/gi,
  new RegExp(String.raw`\bowner(?:'s|s'|&rsquo;s|’s)? (?:rulings?|decisions?|asks?|requests?|notes?|words?|findings?|feedback|tests?|reviews?|screenshots?|PC|${YEAR}[-\d]*)\b`, 'gi'),
  /\bowner-(?:approved|eye)\b|\b(?:not approved|awaiting approval|pending [\w ]{0,20}approval|approval pending|approved by)\b/gi,
  /\b(?:Codex|Opus|Sonnet|Fable) (?:reviews?|rulings?|critics?)\b|\bby Claude\b(?! Code)|\bfor lane-[\w-]+|\bNOT published: a\b|\bmy call\b/g,
  /\b(?:wpisywana|liczba|chce|takie jak|nawet jesli|po pierwszym|pozwol)\b/gi,
].map(re => ['process', re]);

// find(rules, path, line, code, seam) -> [[rule, words]...], one entry per rule. With a seam, only the matches that reach over that offset.
function find(rules, p, line, code, seam) {
  const found = new Map();
  for (const [rule, re, test] of rules) {
    for (const m of line.matchAll(re)) {
      const end = m.index + m[0].length;
      if (seam !== undefined && !(m.index < seam && end > seam + 1)) continue;
      if (test && !test(m[0], code, m, p)) continue;
      const around = line.slice(Math.max(0, m.index - 60), end + 60);
      const within = re => [...line.matchAll(re)].some(w => w.index <= m.index && w.index + w[0].length >= end);
      if (ALLOW.some(a => (!a.rule || a.rule.test(rule)) && a.text.test(m[0]) && (!a.near || a.near.test(around)) && (!a.with || within(a.with)) && (!a.path || a.path.test(p)))) continue;
      if (!found.has(rule)) found.set(rule, new Set());
      found.get(rule).add(m[0]);
    }
  }
  return [...found].map(([rule, words]) => [rule, [...words].join(', ')]);
}

const hits = [], notCode = () => false, code = [];
let boardLines = 0, boards = 0;
const hit = (p, line, rule, words) => hits.push({ p, line, rule, words });
const BINARY = /\.(?:png|webp|jpe?g|gif|ico|icns|ogg|wav|gz|zip|woff2?|wasm)$/i;
const PHRASES = RULES.filter(([rule]) => rule !== 'id');
// words(path, [[line number, text]...], code): the rules for prose, on every line and over the break between a line and the next one
function words(p, lines, code, rules = RULES, phrases = PHRASES) {
  for (const [k, [n, l]] of lines.entries()) {
    for (const [rule, w] of find(rules, p, l, code)) hit(p, n, rule, w);
    if (lines[k + 1]?.[0] !== n + 1) continue;
    const a = l.trimEnd(), b = lines[k + 1][1].replace(/^[\s/*#;>]+/, '');
    for (const [rule, w] of find(phrases, p, `${a} ${b}`, code, a.length)) hit(p, n, rule, w);
  }
}
for (const p of wanted) {
  for (const [rule, w] of find(isBoard(p) ? PRIVATE : [...PRIVATE, ...RULES.filter(([rule]) => rule !== 'pointer')], p, p, notCode)) hit(p, 0, rule, w);
  let bytes;
  const stat = fs.lstatSync(p, { throwIfNoEntry: false });
  if (!stat || stat.isDirectory()) continue; // deleted in the worktree, or a submodule
  if (stat.isSymbolicLink()) { for (const [rule, w] of find(PRIVATE, p, fs.readlinkSync(p))) hit(p, 0, rule, w); continue; }
  try { bytes = fs.readFileSync(p); } catch (e) { hit(p, 0, 'unreadable', e.code); continue; }
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : null;
  if (!utf16 && bytes.includes(0)) { if (!BINARY.test(p)) hit(p, 0, 'unreadable', 'NUL bytes, and no file type that has them'); continue; }
  const text = new TextDecoder(utf16 ?? 'utf-8').decode(bytes), lines = text.split('\n');
  for (const [i, l] of lines.entries()) for (const [rule, w] of find(PRIVATE, p, l)) hit(p, i + 1, rule, w);
  if (isBoard(p)) {
    const n = lines.filter(l => find(RULES, p, l, notCode).length).length;
    boardLines += n; boards += n > 0;
    words(p, lines.map((l, i) => [i + 1, l]), notCode, BOARD, BOARD);
  } else if (kindOf(p) === 'doc') {
    words(p, lines.map((l, i) => [i + 1, l]), notCode);
  } else if (kindOf(p)) code.push({ path: p, text });
}

// The names in the code, and the numbers that open a string there and are followed by a hyphen or a space.
function namesIn(normal) {
  const all = normal.split(/[\0\n]/).map(t => t.replace(/^(['"`])(.*)\1$/, '$2'));
  return new Set([...all, ...all.flatMap(t => /^[A-Z]\d+(?=[- ][a-z])/.exec(t) ?? [])]);
}

await loadParser();
const read = analyse(code);
closeParser();
for (const [k, { path: p, text }] of code.entries()) {
  const { error, code: normal, comments } = read[k];
  if (error) { hit(p, 1, 'unreadable', error); continue; }
  // A name the code itself uses (a constant, a string) is no internal number.
  let names;
  const inCode = w => (names ??= namesIn(normal)).has(w) || (!/\.(?:[cm]?[jt]s|go)$/.test(p) && new RegExp(`(?:^|[\\s$({;])${w}(?:=|\\(\\)|\\b\\s*\\{)`, 'm').test(normal));
  let line = 1, at = 0;
  const said = [];
  let last = 0;
  for (const c of comments) {
    for (; at < c.start; at++) if (text[at] === '\n') line++;
    // code between two comments parts them
    if (said.length && text.slice(last, c.start).trim()) said.push([-1, '']);
    for (const [i, l] of text.slice(c.start, c.end).split('\n').entries()) said.push([line + i, l]);
    last = c.end;
  }
  words(p, said, inCode);
}

hits.sort((a, b) => (a.p < b.p ? -1 : a.p > b.p ? 1 : a.line - b.line || (a.rule < b.rule ? -1 : 1)));
const out = hits.map(h => `${h.p}:${h.line}: ${h.rule}: ${h.words}\n`);
if (boards) out.push(`design boards, not listed: ${boardLines} lines in ${boards} files\n`);
process.stdout.write(`${out.join('')}total: ${hits.length}\n`);
process.exitCode = hits.length ? 1 : 0;
