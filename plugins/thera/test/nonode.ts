// Detector for "plugin sources use nothing from Node" (used by nonode.test.ts): a src file runs in a sandboxed browser renderer,
// where Buffer, process, require, __dirname and the node: modules do not exist (tests run in Node and would not notice).
const MODULES = '(?:node:[\\w/.-]+|fs|fs/promises|path|os|child_process|crypto|util|stream|url|buffer|process)';

/** The text without its block and line comments (a `//` after a colon or a quote, as in a URL, is kept). */
export function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
}

export function nodeUses(text: string): string[] {
  const t = stripComments(text);
  const out: string[] = [];
  const add = (re: RegExp, what: string): void => { if (re.test(t)) out.push(what); };
  add(/\bBuffer\b/, 'Buffer');
  add(/\bprocess\s*\??\./, 'process.');
  add(/\bprocess\s*\??\.?\s*\[/, 'process[');
  add(/\bsetImmediate\b|\bclearImmediate\b/, 'setImmediate');
  add(/\bmodule\s*\.\s*exports\b|(?:^|[^\w.$])exports\s*\.\s*\w+\s*=/, 'module.exports');
  add(/(?:^|[^\w.$])global\s*(?:\.|\[)/, 'global');
  add(/\brequire\s*\(/, 'require(');
  add(/\b__dirname\b/, '__dirname');
  add(/\b__filename\b/, '__filename');
  add(new RegExp(`\\bfrom\\s*['"\`]${MODULES}['"\`]`), 'import from a node module');
  add(new RegExp(`\\bimport\\s*['"\`]${MODULES}['"\`]`), 'side-effect import of a node module');
  add(new RegExp(`\\bimport\\s*\\(\\s*['"\`]${MODULES}['"\`]`), 'dynamic import of a node module');
  add(/['"`]node:/, 'node: specifier');
  return out;
}
