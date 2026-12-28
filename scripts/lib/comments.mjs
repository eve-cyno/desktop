// Where the comments of a source file are, and what is left of the file without them. Shared by scripts/comments-check.mjs (is only a comment changed?)
// and scripts/public-scan.mjs (what do the comments say?).
//   analyse(files) -> for each { path, text }: { code, comments: [{ start, end }] } or { error }
// `code` is a normal form for comparing two versions of one file: equal when only comments (and the white space and blank lines around them) differ.
// The rule for every doubt: it is code. A comment taken for code is a false alarm of the check; code taken for a comment would hide a change.
// TypeScript and JavaScript come from the TypeScript parser, Go from go/scanner (lib/gospans), the rest from the small lexers below.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

const EXT = { ts: 'ts', mts: 'ts', cts: 'ts', js: 'js', mjs: 'js', cjs: 'js', go: 'go', s: 'goasm', mod: 'gomod', css: 'css', sh: 'sh', ps1: 'ps', nsh: 'nsis', nsi: 'nsis', yml: 'yaml', yaml: 'yaml', html: 'html', svg: 'html', md: 'doc', txt: 'doc' };
// kindOf(path): the lexer for a file, 'doc' for a document, null for a type this module cannot read (JSON, images, data).
export function kindOf(p) {
  const base = path.posix.basename(p);
  if (base === '.gitignore' || base === '.gitattributes') return 'ignore';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? EXT[base.slice(dot + 1).toLowerCase()] ?? null : null;
}

class LexError extends Error {}
const bad = (text, at, what) => { throw new LexError(`line ${text.slice(0, at).split('\n').length}: ${what}`); };
const lineEnd = (text, i) => { const e = text.indexOf('\n', i); return e < 0 ? text.length : e; };
const until = (text, i, mark, what) => { const e = text.indexOf(mark, i); return e < 0 ? bad(text, i, `${what} without an end`) : e + mark.length; };

// ---- comments that are code -----------------------------------------------------------------------------------------
// directive(kind, comment) -> the part of a comment that a tool reads (compared like code), or null. The prose after it stays free.
const LICENCE = /@license|@licence|@preserve|\bSPDX-|\bcopyright\b|©/i;
const first = (re, s) => re.exec(s)?.[0].trim() ?? null;
const all = (re, s) => [...s.matchAll(re)].map(m => m[0].trim()).join(' ') || null;
const goDirective = c => (/^\/\/(?:[a-z0-9]+:[a-z0-9]|export |line |extern )/.test(c) && !/^\/\/(?:nolint|https?:)/.test(c)) || /^\/\/\s*\+build\b/.test(c) || /^\/\*line /.test(c) || /^\/\/ Code generated .*DO NOT EDIT/.test(c) ? c : first(/^\/\/\s*nolint\b[\w:,-]*/, c);
const jsDirective = c => {
  if (/^\/\/\/\s*</.test(c) || /^\/[/*][#@]\s*source/.test(c) || /[#@]__[A-Z_]+__|@vite-ignore|\bwebpack[A-Z]\w*\s*:/.test(c)) return c;
  return all(/^[\s/*]*(?:@ts-[a-z-]+|@jsx\w*\s+\S+)/gm, c)
    ?? first(/^\/\*\s*eslint(?:(?!\s--)[^])*/, c) // a block may give its rules on several lines
    ?? first(/^[\s/*]*(?:eslint|prettier|biome|oxlint)-?[\w-]*(?:(?!\s--)[^\n*])*/, c)
    ?? first(/^[\s/*]*(?:istanbul|c8|v8|node:coverage)\s+(?:ignore|disable|enable)[^\n*]*/, c);
};
// The types JSDoc gives to JavaScript: `@tag {type}`, with the name where the tag has one.
function jsdocTypes(c) {
  if (!c.startsWith('/**')) return null;
  const out = all(/@(?:import|template|overload)\b[^\n*]*/g, c)?.split('\n') ?? [];
  for (const m of c.matchAll(/@([a-z]+)\s*\{/gi)) {
    let i = m.index + m[0].length;
    for (let depth = 1; i < c.length && depth; i++) depth += c[i] === '{' ? 1 : c[i] === '}' ? -1 : 0;
    out.push(c.slice(m.index, i) + (/^(?:param|arg|argument|property|prop|typedef|callback)$/.test(m[1]) ? first(/^\s*\S+/, c.slice(i)) ?? '' : ''));
  }
  return out.join(' ').replace(/\s*\n\s*\*?\s*/g, ' ') || null;
}
const DIRECTIVE = {
  ts: jsDirective,
  js: c => [jsDirective(c), jsdocTypes(c)].filter(Boolean).join(' ') || null,
  go: goDirective,
  goasm: goDirective,
  gomod: c => (/^\/\/\s*(?:indirect\b|Deprecated:)/.test(c) ? c : null),
  css: c => (/^\/\*[#@]\s*source|^\/\*\s*stylelint-/.test(c) ? c : null),
  sh: c => first(/^#\s*shellcheck\s(?:(?!\s#)[^\n])*/, c),
  ps: c => (/^#requires\b/i.test(c) ? c : null),
  nsis: () => null,
  yaml: c => (/^#\s*(?:v?\d+(?:\.\d+)*\s*$|yaml-language-server:|renovate:|zizmor:)/.test(c) ? c : null), // `uses: x@<sha> # v4.1.0`: Dependabot reads and writes it
  html: c => (/^<!--\s*(?:\[if|<!\[endif|#|saved from)/i.test(c) ? c : null),
  ignore: () => null,
};
const directive = (kind, c) => (/^(?:\/[/*]|<!--)!/.test(c) || LICENCE.test(c) ? c : DIRECTIVE[kind](c));

// ---- normal forms -----------------------------------------------------------------------------------------------------
// A lexer gives spans in order: { start, end, t: 'atom' } (a literal, compared as it is), { t: 'comment' }, { t: 'sub', code, comments } (an inline script).
const WORD = /[\p{L}\p{N}\p{M}_$#@\\\u200c\u200d]/u, OPERATOR = /[-+*/<>=!&|^%?.~:]/, SPACE = /\s/;

// tokens(): for TypeScript, JavaScript and Go, where white space means nothing but a line break may end a statement. It is kept unless the token before
// it cannot end one. Operators that touch stay one token, so `+ +` and `++` differ.
function tokens(kind, text, spans) {
  const out = [];
  let i = 0, broken = false, keepBreak = true;
  const push = (tok, isDirective = false) => {
    if (broken && (isDirective || keepBreak) && out.length) out.push('\n');
    out.push(tok);
    broken = false;
    keepBreak = isDirective || !/^[{([,;]$/.test(tok);
  };
  const plain = end => {
    while (i < end) {
      const c = String.fromCodePoint(text.codePointAt(i));
      if (SPACE.test(c)) { broken ||= c === '\n' || c === '\r' || c === '\u2028' || c === '\u2029'; i += c.length; continue; }
      if (/['"`]/.test(c)) bad(text, i, 'a quote outside a literal');
      const same = WORD.test(c) ? WORD : OPERATOR.test(c) ? OPERATOR : null;
      let e = i + c.length;
      while (same && e < end) { const d = String.fromCodePoint(text.codePointAt(e)); if (!same.test(d)) break; e += d.length; }
      push(text.slice(i, e)); i = e;
    }
  };
  for (const s of spans) {
    plain(s.start);
    const raw = text.slice(s.start, s.end);
    if (s.t === 'comment') {
      if (s.directive) push(`«${s.directive}»`, true);
      broken ||= raw.includes('\n');
    } else push(raw);
    i = s.end;
  }
  plain(text.length);
  return out.join('\u0000');
}

// marked(): the text with every comment as \x01 and the line breaks of literals as \x02, so the rest can be read line by line.
function marked(text, spans) {
  if (/[\x01-\x03]/.test(text)) bad(text, text.search(/[\x01-\x03]/), 'a control character');
  let out = '', i = 0;
  for (const s of spans) {
    out += text.slice(i, s.start);
    if (s.t === 'comment') out += s.directive ? `«${s.directive.replace(/\n/g, '\x02')}»` : '\x01';
    else out += (s.t === 'sub' ? `\x03${s.code}\x03` : text.slice(s.start, s.end)).replace(/\n/g, '\x02');
    i = s.end;
  }
  return out + text.slice(i);
}

// lines(): for the languages where a line is a statement. A line that held only a comment goes, and so do blank lines, but not after a line that is
// continued (`\` in shell, a backtick in PowerShell): there an empty line ends the command.
const CONTINUED = { sh: /(?:^|[^\\])(?:\\\\)*\\$/, nsis: /\\$/, goasm: /\\$/, ps: /`$/ };
function lines(kind, text, spans) {
  const out = [], cont = CONTINUED[kind];
  let open = false;
  for (const raw of marked(text, spans).split('\n')) {
    let l = raw, ended = false;
    if (l.includes('\x01')) {
      ended = /\x01[ \t\r]*$/.test(l);
      l = l.replace(/[ \t]*\x01[ \t\r]*$/, '').replace(/^([ \t]*)\x01[ \t]*/, '$1').replace(/([ \t])\x01[ \t]+/g, '$1');
      if (kind === 'html') l = l.replace(/\x01/g, '');
    }
    l = l.replace(/[ \t\r]+$/, '');
    if (ended && cont?.test(l)) l += '\x01'; // `a \ # c`: the comment ended the line, nothing is continued
    if (l || open) out.push(l);
    open = !!cont?.test(l);
  }
  return out.join('\n');
}

// styles(): CSS, where a run of white space is one space, and none beside { } ; and at the ends.
function styles(kind, text, spans) {
  return marked(text, spans).split(/(«[^»]*»|\\[^]|"(?:\\[^]|[^"\\])*"|'(?:\\[^]|[^'\\])*')/).map((part, i) => (i % 2 ? part : part
    .replace(/\s*\x01(?:\s*\x01)*\s*/g, m => (/\s/.test(m) ? ' ' : '\x01')).replace(/\s+/g, ' ')
    .replace(/(^|[{};:, ])\x01/g, '$1').replace(/\x01(?=[{};:, ]|$)/g, '')
    .replace(/ ?([{};]) ?/g, '$1'))).join('').trim();
}

// ---- TypeScript and JavaScript ------------------------------------------------------------------------------------------
let parser;
export async function loadParser() {
  if (parser) return;
  const lib = path.join(ROOT, 'host', 'node_modules', 'typescript', 'dist');
  try {
    const [{ API }, { SyntaxKind }] = await Promise.all([import(path.join(lib, 'api', 'sync', 'api.js')), import(path.join(lib, 'ast', 'index.js'))]);
    parser = { api: new API(), literals: new Set(['StringLiteral', 'NoSubstitutionTemplateLiteral', 'TemplateHead', 'TemplateMiddle', 'TemplateTail', 'RegularExpressionLiteral'].map(k => SyntaxKind[k])) };
  } catch (e) { throw new Error(`the TypeScript parser does not load from host/node_modules (run npm ci in host/): ${e.message}`); }
}
export const closeParser = () => { parser?.api.close(); parser = undefined; };

// The parser says where the literals are; outside them `//` and `/*` can only open a comment. JavaScript is parsed as TypeScript, because the parser
// puts the types of JSDoc comments into the tree of a JavaScript file.
function scriptSpans(text) {
  const kept = parser.api.createSourceFile('/source.ts', text), literals = [];
  const walk = n => { if (parser.literals.has(n.kind)) literals.push([n.getStart(), n.end]); else n.forEachChild(walk); };
  try { walk(kept.sourceFile); } finally { kept.dispose(); }
  literals.sort((a, b) => a[0] - b[0]);
  const spans = [];
  let i = 0, k = 0;
  if (text.startsWith('#!')) { i = lineEnd(text, 0); spans.push({ start: 0, end: i, t: 'atom' }); }
  while (i < text.length) {
    if (k < literals.length && literals[k][0] <= i) {
      const [start, end] = literals[k++];
      if (start < i || end <= start) bad(text, start, 'a literal inside a comment');
      const raw = text.slice(start, end), open = raw[0], close = raw.at(-1);
      if (!(open === '/' ? /^\/.+\/\w*$/s.test(raw) : raw.length > 1 && (open === '}' ? /[`{]/.test(close) : open === '`' ? /[`{]/.test(close) : /['"]/.test(open) && close === open))) bad(text, start, 'a literal without an end');
      spans.push({ start, end, t: 'atom' }); i = end;
    } else if (text[i] === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) {
      const end = text[i + 1] === '/' ? i + /^[^\n\r\u2028\u2029]*/.exec(text.slice(i, lineEnd(text, i)))[0].length : until(text, i + 2, '*/', 'a comment');
      spans.push({ start: i, end, t: 'comment' }); i = end;
    } else i++;
  }
  return spans;
}

// ---- Go -----------------------------------------------------------------------------------------------------------------
function goSpans(texts) {
  if (!texts.length) return [];
  const r = spawnSync('go', ['run', path.join(HERE, 'gospans', 'main.go')], { input: JSON.stringify(texts), encoding: 'utf8', maxBuffer: 1 << 30, env: { ...process.env, GOWORK: 'off', GOFLAGS: '' } });
  if (r.status !== 0) throw new Error(`go run scripts/lib/gospans failed: ${r.error?.message ?? r.stderr}`);
  return JSON.parse(r.stdout).map((a, i) => {
    if (a.error) return { error: a.error };
    const spans = a.spans.map(([start, end, c]) => ({ start, end, t: c ? 'comment' : 'atom' })), text = texts[i];
    // Comments the toolchain reads by their place: the C source above `import "C"`, and the lines after `// Output:` in an example.
    const c = /^[ \t]*(?:import\b[ \t]*\(?[ \t]*)?"C"/m.exec(text)?.index ?? -1;
    let output = false, last = 0;
    for (const s of spans) {
      const raw = text.slice(s.start, s.end);
      output = s.t === 'comment' && (/^\/[/*]\s*(?:unordered )?output:/i.test(raw) || (output && !text.slice(last, s.start).trim()));
      if (s.t === 'comment' && (s.start < c || output)) s.directive = raw;
      last = s.end;
    }
    return { spans };
  });
}

// ---- the small lexers ---------------------------------------------------------------------------------------------------
function cssSpans(text) {
  const spans = [];
  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (c === '\\') i += 2;
    else if (text.startsWith('/*', i)) { const end = until(text, i + 2, '*/', 'a comment'); spans.push({ start: i, end, t: 'comment' }); i = end; }
    else if (c === '"' || c === "'") {
      let e = i + 1;
      while (text[e] !== c) { if (e >= text.length || text[e] === '\n') bad(text, i, 'a string without an end'); e += text[e] === '\\' ? 2 : 1; }
      spans.push({ start: i, end: e + 1, t: 'atom' }); i = e + 1;
    } else if (/^url\(\s*[^\s"']/i.test(text.slice(i, i + 40)) && !/[\w-]/.test(text[i - 1] ?? '')) { const end = until(text, i, ')', 'a url'); spans.push({ start: i, end, t: 'atom' }); i = end; }
    else i++;
  }
  return spans;
}

// C-like files with one statement on a line: go.mod and Go assembly.
function slashSpans(text) {
  const spans = [];
  for (let i = 0; i < text.length;) {
    const c = text[i];
    let end = 0, t = 'atom';
    if (text.startsWith('//', i)) { end = lineEnd(text, i); t = 'comment'; }
    else if (text.startsWith('/*', i)) { end = until(text, i + 2, '*/', 'a comment'); t = 'comment'; }
    else if (/["'`]/.test(c)) {
      end = i + 1;
      while (text[end] !== c) { if (end >= text.length || (c !== '`' && text[end] === '\n')) bad(text, i, 'a string without an end'); end += c !== '`' && text[end] === '\\' ? 2 : 1; }
      end++;
    }
    if (end) { spans.push({ start: i, end, t }); i = end; } else i++;
  }
  return spans;
}

const ignoreSpans = text => [...text.matchAll(/^#.*/gm)].map(m => ({ start: m.index, end: m.index + m[0].length, t: 'comment' }));

// Shell: a `#` opens a comment only at the start of a word, outside quotes, expansions and here-documents. Commands nest in $( ) and ` `.
function shSpans(text) {
  const spans = [], docs = [], n = text.length;
  let i = 0;
  const atom = start => { if (i > start) spans.push({ start, end: i, t: 'atom' }); };
  if (text.startsWith('#!')) { i = lineEnd(text, 0); atom(0); }

  // after `((` or `$((`: to the `))` that closes it. No comment is looked for inside.
  const arithmetic = start => {
    let depth = 0;
    for (; i < n; i++) {
      if (text[i] === '\\') i++;
      else if (text[i] === '(') depth++;
      else if (text[i] === ')' && --depth === 0) { i++; return atom(start); }
    }
    bad(text, start, 'an arithmetic expression without an end');
  };
  // `$...` at i, inside or outside double quotes. Returns false when it is a plain character. The caller has closed its own atom.
  const dollar = quoted => {
    const start = i;
    if (text.startsWith('$((', i)) { i++; arithmetic(start); return true; }
    if (text.startsWith('$(', i)) { i += 2; command(')', start); return true; }
    if (text.startsWith('${', i)) {
      let from = i; i += 2;
      for (;;) {
        if (i >= n) bad(text, start, 'an expansion without an end');
        const c = text[i];
        if (c === '}') { i++; atom(from); return true; }
        if (c === '\\') i += 2;
        else if (c === '"') { atom(from); double(); from = i; }
        else if (c === "'" && !quoted) i = until(text, i + 1, "'", 'a string');
        else if (c === '`' || (c === '$' && /[({]/.test(text[i + 1] ?? ''))) { atom(from); if (c === '`') { const s = i++; command('`', s); } else dollar(quoted); from = i; }
        else i++;
      }
    }
    return false;
  };
  const double = () => { // at the opening "
    const start = i; let from = i++;
    for (;;) {
      if (i >= n) bad(text, start, 'a string without an end');
      const c = text[i];
      if (c === '"') { i++; return atom(from); }
      if (c === '\\') i += 2;
      else if (c === '`') { atom(from); const s = i++; command('`', s); from = i; }
      else if (c === '$' && /[({]/.test(text[i + 1] ?? '')) { atom(from); dollar(true); from = i; }
      else i++;
    }
  };
  const command = (close, opened) => {
    let depth = 0, fresh = true, word = '', first = true; // fresh: a new word may start here; first: that word is a command name
    const cases = []; // 'word' (case x), 'pattern' (up to its parenthesis), 'body'
    const endWord = () => {
      if (!word) return;
      const top = cases.length - 1;
      if (cases[top] === 'word' && word === 'in') cases[top] = 'pattern';
      else if (word === 'esac' && (first || cases[top] === 'pattern')) cases.pop();
      else if (first && word === 'case') cases.push('word');
      first = first && /^(?:if|then|else|elif|do|while|until|!|\{|time)$/.test(word);
      word = '';
    };
    for (;;) {
      if (i >= n) { if (close) bad(text, opened, 'a command substitution without an end'); if (docs.length) bad(text, n, 'a here-document without an end'); return; }
      const c = text[i];
      if (c === '\\') { word += text.slice(i, i + 2); fresh = fresh && text[i + 1] === '\n'; i += 2; continue; }
      if (c === '#' && fresh) {
        endWord();
        const start = i; i = lineEnd(text, i);
        if (close === '`') { const e = text.indexOf('`', start); if (e >= 0 && e < i) i = e; }
        spans.push({ start, end: i, t: 'comment' }); continue;
      }
      if (/\s/.test(c)) {
        endWord(); fresh = true; i++;
        if (c !== '\n') continue;
        first = true;
        while (docs.length) { // the bodies start on the next line, in the order of their marks
          const { mark, tabs, at } = docs.shift(), start = i;
          for (;;) {
            if (i >= n) bad(text, at, 'a here-document without an end');
            const e = lineEnd(text, i), l = text.slice(i, e);
            i = Math.min(e + 1, n);
            if ((tabs ? l.replace(/^\t+/, '') : l) === mark) { i = e; break; }
          }
          atom(start);
          if (text[i] === '\n' && docs.length) i++;
        }
        continue;
      }
      if (c === close && close === '`') { i++; return; }
      if (c === ')') {
        endWord(); i++; fresh = true; first = true;
        if (cases.at(-1) === 'pattern') { cases[cases.length - 1] = 'body'; continue; }
        if (depth === 0 && close === ')') return;
        depth--; continue;
      }
      if (c === '(') {
        if (/[?*+@!]/.test(text[i - 1] ?? '') && !fresh) { const start = i; arithmetic(start); continue; } // extglob: one word
        if (text[i + 1] === '(' && first && !word) { const start = i; arithmetic(start); fresh = true; continue; }
        endWord(); i++; fresh = true; first = true;
        if (cases.at(-1) !== 'pattern') depth++;
        continue;
      }
      if (/[;&|]/.test(c)) {
        endWord();
        if (cases.at(-1) === 'body' && /^;[;&]/.test(text.slice(i, i + 2))) { cases[cases.length - 1] = 'pattern'; i++; }
        i++; fresh = true; first = true; continue;
      }
      if (c === '<' && text.startsWith('<<', i) && text[i + 2] !== '<') {
        endWord();
        const at = i, m = /^<<(-?)[ \t]*((?:\\.|'[^'\n]*'|"[^"\n]*"|[^\s;&|<>()'"\\])+)/.exec(text.slice(i, lineEnd(text, i)));
        if (!m) bad(text, i, 'a here-document without a mark');
        docs.push({ mark: m[2].replace(/['"]/g, '').replace(/\\(.)/g, '$1'), tabs: m[1] === '-', at });
        i += m[0].length; fresh = false; continue;
      }
      if (c === '<' || c === '>') { endWord(); i += text.startsWith('<<<', i) ? 3 : 1; fresh = true; continue; }
      fresh = false;
      if (c === "'") { const start = i; i = until(text, i + 1, "'", 'a string'); atom(start); word += '"'; }
      else if (c === '"') { double(); word += '"'; }
      else if (c === '`') { const s = i++; command('`', s); word += '"'; }
      else if (c === '$') {
        word += c;
        if (text[i + 1] === "'") { const start = i; i += 2; while (text[i] !== "'") { if (i >= n) bad(text, start, 'a string without an end'); i += text[i] === '\\' ? 2 : 1; } i++; atom(start); }
        else if (!dollar(false)) i += /[#?$!@*-]/.test(text[i + 1] ?? '') ? 2 : 1;
      } else { word += c; i++; }
    }
  };
  command(null, 0);
  return spans.sort((a, b) => a.start - b.start);
}

function psSpans(text) {
  const spans = [], n = text.length;
  // skip(i): the end of the literal, comment or variable that starts at i, or i. nested: only the way out counts.
  const skip = i => {
    if (text.startsWith('<#', i)) return until(text, i + 2, '#>', 'a comment');
    if (/^@['"][ \t]*\r?\n/.test(text.slice(i, i + 40))) return until(text, i + 2, `\n${text[i + 1]}@`, 'a here-string');
    if (text.startsWith('${', i)) return until(text, i, '}', 'a variable');
    if (/['\u2018\u2019]/.test(text[i])) { if (text[i] !== "'") bad(text, i, 'a typographic quote'); let e = i + 1; for (;;) { e = until(text, e, "'", 'a string'); if (text[e] !== "'") return e; e++; } }
    if (/["\u201c\u201d\u201e]/.test(text[i])) {
      if (text[i] !== '"') bad(text, i, 'a typographic quote');
      let e = i + 1;
      for (;;) {
        if (e >= n) bad(text, i, 'a string without an end');
        if (text[e] === '`') e += 2;
        else if (text.startsWith('""', e)) e += 2;
        else if (text[e] === '"') return e + 1;
        else if (text.startsWith('$(', e)) e = group(e + 1);
        else e++;
      }
    }
    return i;
  };
  const comment = i => text[i] === '#' && (i === 0 || /[\s(){};,|&]/.test(text[i - 1]));
  const group = i => { // from a ( to after its )
    for (let e = i, depth = 0; e < n;) {
      if (text[e] === '`') { e += 2; continue; }
      if (comment(e)) { e = lineEnd(text, e); continue; }
      const s = skip(e);
      if (s > e) { e = s; continue; }
      if (text[e] === '(') depth++;
      if (text[e] === ')' && --depth === 0) return e + 1;
      e++;
    }
    return bad(text, i, 'a subexpression without an end');
  };
  for (let i = 0; i < n;) {
    if (text[i] === '`') { i += 2; continue; }
    if (comment(i)) { const end = lineEnd(text, i); spans.push({ start: i, end, t: 'comment' }); i = end; continue; }
    const end = skip(i);
    if (end > i) { spans.push({ start: i, end, t: text[i] === '<' ? 'comment' : 'atom' }); i = end; } else i++;
  }
  return spans;
}

function nsisSpans(text) {
  const spans = [], n = text.length;
  for (let i = 0, fresh = true; i < n;) {
    const c = text[i];
    if (/\s/.test(c)) { fresh = true; i++; continue; }
    if (fresh && (c === ';' || c === '#')) {
      let end = lineEnd(text, i);
      while (end < n && /\\\r?$/.test(text.slice(i, end))) end = lineEnd(text, end + 1); // a comment that ends in \ goes on
      spans.push({ start: i, end, t: 'comment' }); i = end; continue;
    }
    if (fresh && text.startsWith('/*', i)) { const end = until(text, i + 2, '*/', 'a comment'); spans.push({ start: i, end, t: 'comment' }); i = end; continue; }
    if (fresh && /["'`]/.test(c)) {
      let e = i + 1;
      while (text[e] !== c) {
        if (e >= n || (text[e] === '\n' && !/\\\r?$/.test(text.slice(i, e)))) bad(text, i, 'a string without an end');
        e += text.startsWith('$\\', e) ? 3 : 1;
      }
      spans.push({ start: i, end: e + 1, t: 'atom' }); i = e + 1; fresh = false; continue;
    }
    fresh = false; i++;
  }
  return spans;
}

function yamlSpans(text) {
  const spans = [], n = text.length;
  const shell = !/^\s*(?:- )?shell:/m.test(text); // `run` steps in another shell are compared as they are
  for (let i = 0; i < n;) {
    const lineStart = i, eol = lineEnd(text, i);
    const head = /^([ \t]*(?:- +)*)(?:([\w.$/*@-][^"'#:\n]*|"[^"\n]*"|'[^'\n]*'):[ \t]+)?(?:[&!]\S*[ \t]+)*[|>][-+\d]*[ \t]*(#.*)?$/.exec(text.slice(i, eol).replace(/\r$/, ''));
    if (head) {
      if (head[3]) spans.push({ start: eol - head[3].length, end: eol, t: 'comment' });
      const col = head[2] === undefined ? head[1].lastIndexOf('-') : head[1].length;
      const start = Math.min(eol + 1, n);
      let e = start;
      while (e < n) { const le = lineEnd(text, e), l = text.slice(e, le); if (l.trim() && l.search(/\S/) <= col) break; e = Math.min(le + 1, n); }
      if (e > start) {
        const raw = text.slice(start, e);
        if (head[2] === 'run' && shell) {
          // the shell sees the block without its indentation: at[] leads each offset back
          const indent = Math.min(...raw.split('\n').filter(l => l.trim()).map(l => l.search(/\S/)));
          let body = ''; const at = [];
          let off = start;
          for (const l of raw.split(/(?<=\n)/)) { const cut = l.trim() ? indent : l.length - 1; for (let k = Math.max(cut, 0); k < l.length; k++) at.push(off + k); body += l.slice(Math.max(cut, 0)); off += l.length; }
          at.push(e);
          const sub = one('sh', body, shSpans(body));
          spans.push({ start, end: e, t: 'sub', code: sub.code, comments: sub.comments.map(c => ({ start: at[c.start], end: at[c.end - 1] + 1 })) });
        } else spans.push({ start, end: e, t: 'atom' });
      }
      i = e; continue;
    }
    for (let value = true; ;) { // value: a quote here opens a string
      if (i >= n || text[i] === '\n') { i++; break; }
      const c = text[i];
      if (c === '#' && (i === lineStart || /\s/.test(text[i - 1]))) { const end = lineEnd(text, i); spans.push({ start: i, end, t: 'comment' }); i = end; continue; }
      if (value && (c === '"' || c === "'")) {
        let e = i + 1;
        for (;;) {
          if (e >= n) bad(text, i, 'a string without an end');
          if (c === '"' && text[e] === '\\') e += 2;
          else if (text[e] === c) { if (c === "'" && text[e + 1] === c) e += 2; else break; } else e++;
        }
        spans.push({ start: i, end: e + 1, t: 'atom' }); i = e + 1; value = false; continue;
      }
      if (/[[{,]/.test(c) || (/[:-]/.test(c) && /\s/.test(text[i + 1] ?? '\n'))) value = true;
      else if (!/\s/.test(c)) value = false;
      i++;
    }
  }
  return spans;
}

function htmlSpans(text) {
  const spans = [], n = text.length;
  let pre = false;
  const push = (start, end, t) => { if (end > start) spans.push({ start, end, t }); };
  for (let i = 0; i < n;) {
    if (text.startsWith('<!--', i)) {
      const end = until(text, i + 4, '-->', 'a comment'), raw = text.slice(i, end);
      if (/^<!---?>/.test(raw) || raw.includes('--!>')) bad(text, i, 'a comment that browsers end early');
      push(i, end, 'comment'); i = end; continue;
    }
    if (text.startsWith('<![CDATA[', i)) { const end = until(text, i, ']]>', 'a CDATA section'); push(i, end, 'atom'); i = end; continue; }
    if (/^<[!?]/.test(text.slice(i, i + 2))) { const end = until(text, i, '>', 'a declaration'); push(i, end, 'atom'); i = end; continue; }
    const tag = /^<(\/?)([a-zA-Z][^\s/>]*)/.exec(text.slice(i, i + 80));
    if (!tag) { // text up to the next tag; inside <pre> it counts as it is
      let e = text.indexOf('<', i + 1); if (e < 0) e = n;
      if (pre) push(i, e, 'atom');
      i = e; continue;
    }
    let e = i + tag[0].length;
    for (let q = ''; ; e++) {
      if (e >= n) bad(text, i, 'a tag without an end');
      if (q) { if (text[e] === q) q = ''; } else if (/["']/.test(text[e]) && /=\s*$/.test(text.slice(Math.max(i, e - 20), e))) q = text[e]; else if (text[e] === '>') break;
    }
    e++;
    push(i, e, 'atom');
    const open = text.slice(i, e), name = tag[2].toLowerCase();
    i = e;
    if (name === 'plaintext') bad(text, i, 'a <plaintext>, which nothing ends');
    if (name === 'pre') pre = !tag[1];
    if (tag[1] || open.endsWith('/>') || !/^(?:script|style|title|textarea|noscript|xmp|iframe)$/.test(name)) continue;
    const close = new RegExp(`</${name}[\\s/>]`, 'i').exec(text.slice(i));
    if (!close) bad(text, i, `a <${name}> without an end`);
    e = i + close.index;
    const body = text.slice(i, e), type = /\stype\s*=\s*["']?([^"'\s>]*)/i.exec(open)?.[1].toLowerCase() ?? '';
    const kind = name === 'style' ? 'css' : name === 'script' && /^(?:|module|text\/javascript|application\/javascript)$/.test(type) ? 'js' : null;
    if (kind && body.trim() && !(kind === 'css' && body.includes('<!'))) {
      if (kind === 'js' && /<!--/.test(body) && /<script/i.test(body)) bad(text, i, 'a script inside a comment inside a script');
      const sub = one(kind, body, LEXER[kind](body)), at = i;
      spans.push({ start: i, end: e, t: 'sub', code: sub.code, comments: sub.comments.map(c => ({ start: c.start + at, end: c.end + at })) });
    } else push(i, e, 'atom');
    i = e;
  }
  return spans;
}

const LEXER = { ts: scriptSpans, js: scriptSpans, css: cssSpans, sh: shSpans, ps: psSpans, nsis: nsisSpans, yaml: yamlSpans, html: htmlSpans, gomod: slashSpans, goasm: slashSpans, ignore: ignoreSpans };
const FORM = { ts: tokens, js: tokens, go: tokens, css: styles };

// one(kind, text, spans) -> { code, comments }
function one(kind, text, spans) {
  let last = 0;
  for (const s of spans) {
    if (s.start < last || s.end > text.length) bad(text, s.start, 'overlapping literals');
    last = s.end;
    if (s.t === 'comment') s.directive ??= directive(kind, text.slice(s.start, s.end));
  }
  return { code: (FORM[kind] ?? lines)(kind, text, spans), comments: spans.flatMap(s => (s.t === 'comment' ? [{ start: s.start, end: s.end }] : s.comments ?? [])) };
}

// analyse(files): every file of a kind this module reads (kindOf), in one go. Call loadParser() first.
export function analyse(files) {
  const goFiles = files.filter(f => kindOf(f.path) === 'go'), goResults = new Map(goSpans(goFiles.map(f => f.text)).map((r, i) => [goFiles[i], r]));
  return files.map(f => {
    const kind = kindOf(f.path);
    try {
      if (kind !== 'go') return one(kind, f.text, LEXER[kind](f.text));
      const r = goResults.get(f);
      return r.error ? { error: r.error } : one(kind, f.text, r.spans);
    } catch (e) {
      if (e instanceof LexError) return { error: e.message };
      throw e;
    }
  });
}

// bashReads(script): the commands as bash itself prints them, without comments; it runs none of them. Null when it cannot (no bash, one before 5.0, a script
// it rejects). The check asks it for a second opinion on shell.
export function bashReads(script) {
  const r = spawnSync('bash', ['--norc', '--noprofile', '--pretty-print'], { input: script, encoding: 'utf8', maxBuffer: 1 << 28 });
  return r.status === 0 ? r.stdout : null;
}
