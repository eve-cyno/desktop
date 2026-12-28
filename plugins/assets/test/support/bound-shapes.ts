// The adversarial shapes of the cost bound, shared by test/filter-bound.test.ts and test/backtrack-ref.test.ts.

/** A name of the Items list, repeated to build long cells. */
export const BASE = 'Caldari Navy Antimatter Charge M xx ';

/** A cell of `n` units that repeats `unit` (and ends with `last`, when given). */
export function cell(unit: string, n: number, last = ''): string {
  return unit.repeat(Math.ceil(n / unit.length)).slice(0, n - last.length) + last;
}

/** [pattern, the unit its worst cell repeats, the last unit of the cell]. */
export const SHAPES: readonly (readonly [string, string, string?])[] = [
  ['.*!', BASE], ['.*.*!', BASE], ['\\w+\\w+!', 'a'], ['.*a.*!', 'a'], ['.*?.*?!', BASE], ['[a-z]*[a-z]*[a-z]*!', 'a'],
  ['.*.*.*!', BASE], ['^.*.*.*!', BASE], ['(?:.*)(?:.*)!', 'a'], ['.*.*$', 'a', '\n'], ['.*\\b.*!', 'a b '],
  ['.?'.repeat(12) + '!', BASE], ['.?'.repeat(15) + '!', BASE], ['.{0,64}.{0,64}!', BASE], ['.{0,8}'.repeat(4) + '!', BASE],
  ['(?:a|a)'.repeat(12) + '!', 'a'], ['(?:a|a)'.repeat(20) + '!', 'a'], ['(?:ab|cd)+(?:ab|cd)+!', 'ab'], ['(?:(?:a|a)b)+!', 'ab'],
  ['[\\q{a|aa}]+!', 'a'], ['(?=.*a.*b).*c', 'a'], ['tri.*ium!', 'tri'], ['\\d+x\\d+!', '1'], ['a{1000}!', 'a'], ['a{0,5000}!', 'a'],
  ['\\p{L}+\\p{L}+!', 'a'], ['一+一+一+!', '一'], ['\\p{sc=Hiragana}+\\p{sc=Hiragana}+\\p{sc=Hiragana}+!', 'あ'],
  ['.*.*.*.*.*.*.*.*!', BASE], ['^(?:[1\\p{Script=Georgian}]|[2\\p{Lu}])+!', 'Ⴀ'],
  ['^(?:[1\\p{Script=Han}]|[2[\\p{Script=Han}--[中\\u{20000}]]])+!', '一'], ['^.{200}(?<=!.*.*.*.*)', 'a'], ['(?<=!.*.*.*.*)x', 'a', 'x'],
  ['[^!]*[^!]*[^!]*!', 'a'], ['(?:[а-я]|[\\u0430-\\u0450])+!', 'а'],
];
