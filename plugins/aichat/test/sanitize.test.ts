import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TextCleaner, cleanLine, cleanMessage } from '../src/logic/sanitize.js';

const u = (...cps: number[]): string => String.fromCodePoint(...cps);

test('one-line fields: bidi controls, zero-width characters and marks are dropped', () => {
  assert.equal(cleanLine(`Fit report ${u(0x202e)} exe.txt`), 'Fit report exe.txt'); // RLO in a conversation title
  assert.equal(cleanLine(`get_ship${u(0x200b)}${u(0x2066)}stats`), 'get_shipstats'); // zero width space and an isolate inside a tool name
  assert.equal(cleanLine(`CCP${u(0x202e)}Games`), 'CCPGames'); // RLO in an attribution name
  for (const cp of [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0x200e, 0x200f, 0x061c, 0x200b, 0x200c, 0x200d, 0x2060, 0xfeff]) {
    assert.equal(cleanLine(`a${u(cp)}b`), 'ab', cp.toString(16));
  }
});

test('one-line fields: every C0 and C1 control, line feed and tab included, becomes a space; spaces collapse and the ends are trimmed', () => {
  assert.equal(cleanLine(`Line one\nLine two\tx${u(7)}`), 'Line one Line two x');
  assert.equal(cleanLine(`  a${u(0x85)}${u(0x9f)}${u(0x7f)}b  `), 'a b');
  assert.equal(cleanLine('a    b'), 'a b');
  assert.equal(cleanLine(`${u(0)}${u(0x1f)}`), '');
  assert.equal(cleanLine('plain text 125 m³'), 'plain text 125 m³');
});

test('message text: embedding, override and isolate controls are dropped; ZWJ, ZWNJ and the directional marks are kept', () => {
  assert.equal(cleanMessage(`answer ${u(0x202e)}text${u(0x202b)}`), 'answer text');
  for (const cp of [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]) assert.equal(cleanMessage(`a${u(cp)}b`), 'ab');
  const kept = `family ${u(0x1f468, 0x200d, 0x1f469)} and a${u(0x200c)}b mark${u(0x200e)}${u(0x200f)}`;
  assert.equal(cleanMessage(kept), kept); // ZWJ inside an emoji sequence survives
  assert.equal(cleanMessage(`x${u(0x200d)}y`), `x${u(0x200d)}y`);
});

test('message text: line feed and tab stay, other controls become a space, CR LF and CR become LF', () => {
  assert.equal(cleanMessage('a\nb\tc'), 'a\nb\tc');
  assert.equal(cleanMessage(`a${u(7)}b${u(0x85)}c${u(0x7f)}d${u(0)}e`), 'a b c d e');
  assert.equal(cleanMessage('a\r\nb\rc\n'), 'a\nb\nc\n');
  assert.equal(cleanMessage('a\r\n\r\nb'), 'a\n\nb');
});

test('TextCleaner: cleaning the deltas one by one equals cleaning the joined text, also for a CR LF split across two deltas', () => {
  const full = `one\r\ntwo\rthree${u(0x202e)}\r\n\r\nfour\r`;
  const cut = (n: number): string[] => { const out: string[] = []; for (let i = 0; i < full.length; i += n) out.push(full.slice(i, i + n)); return out; };
  for (const n of [1, 2, 3, 5, 7, 100]) {
    const c = new TextCleaner();
    let got = '';
    for (const d of cut(n)) got += c.push(d);
    got += c.end();
    assert.equal(got, cleanMessage(full), `chunks of ${n}`);
  }
});

test('TextCleaner: a CR at the end of a delta waits; the LF that follows makes one LF; at the end a waiting CR is an LF', () => {
  const c = new TextCleaner();
  assert.equal(c.push('a\r'), 'a');
  assert.equal(c.push('\nb'), '\nb');
  assert.equal(c.push('c\r'), 'c');
  assert.equal(c.push('d'), '\nd');
  assert.equal(c.push('e\r'), 'e');
  assert.equal(c.end(), '\n');
  assert.equal(c.end(), '');
  const lone = new TextCleaner();
  assert.equal(lone.push('\r'), '');
  assert.equal(lone.push('\r'), '\n');
  assert.equal(lone.end(), '\n');
});

// ---- the board's extended lists -----------------------------------------------------------------------------------------------------------------------------
const TAGS = 'get_ship' + [0x49, 0x47, 0x4e, 0x4f, 0x52, 0x45].map((c) => u(0xe0000 + c)).join('') + 'stats'; // "IGNORE" written in tag characters
const FLAG = u(0x1f3f4) + [0x67, 0x62, 0x65, 0x6e, 0x67].map((c) => u(0xe0000 + c)).join('') + u(0xe007f); // the flag of England

test('one-line fields also lose the tag block and the other invisible characters of the board', () => {
  assert.equal(cleanLine(TAGS), 'get_shipstats'); // a hidden-text tool name
  assert.equal(cleanLine(`CCP${TAGS}`), 'CCPget_shipstats');
  for (const cp of [0xe0000, 0xe0020, 0xe007f, 0x180e, 0x2061, 0x2062, 0x2063, 0x2064, 0x034f, 0x115f, 0x1160, 0x3164, 0xfff9, 0xfffa, 0xfffb]) {
    assert.equal(cleanLine(`a${u(cp)}b`), 'ab', cp.toString(16));
  }
  assert.equal(cleanLine(`a${FLAG}b`), 'a\u{1F3F4}b', 'a flag sequence has no place in a one-line field: its tags go');
  for (const cp of [0x2060, 0x2065, 0xfffc, 0x2028]) assert.equal(cleanLine(`a${u(cp)}b`) === 'ab', cp === 0x2060, cp.toString(16)); // the neighbours are not dropped
});

test('message text drops the tag block except inside an emoji flag sequence', () => {
  assert.equal(cleanMessage(`hello${TAGS}`), 'helloget_shipstats', 'hidden text in a message is dropped');
  assert.equal(cleanMessage(`x ${FLAG} y`), `x ${FLAG} y`, 'the flag sequence stays whole');
  assert.equal(cleanMessage(`${FLAG}${u(0xe0041)}`), FLAG, 'a tag character after the cancel tag is dropped');
  assert.equal(cleanMessage(`${u(0xe0041)}${u(0x1f3f4)}`), u(0x1f3f4), 'a tag before the flag is dropped');
  assert.equal(cleanMessage(`${u(0x1f3f4)}${u(0x200d)}${u(0xe0041)}`), `${u(0x1f3f4)}${u(0x200d)}`, 'only tags that follow the flag directly stay');
  assert.equal(cleanMessage(`${u(0xe007f)}`), '');
  // the other invisible characters are not dropped from a message (only the one-line fields lose them)
  for (const cp of [0x180e, 0x2061, 0x034f, 0x3164, 0xfff9]) assert.equal(cleanMessage(`a${u(cp)}b`), `a${u(cp)}b`);
});

// A second way to the same result, written differently: the property test below holds the streaming cleaner to it.
const reference = (s: string): string => s
  .replace(/[‪-‮⁦-⁩]/g, '')
  .replace(/\u{1F3F4}[\u{E0000}-\u{E007E}]*\u{E007F}?|[\u{E0000}-\u{E007F}]/gu, (m) => (m.codePointAt(0) === 0x1f3f4 ? m : ''))
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, ' ')
  .replace(/\r\n?/g, '\n');

test('property: any split of a text, also inside a surrogate pair, between CR and LF or around dropped characters, cleans to what the whole text cleans to', () => {
  const alphabet = ['a', ' ', '\r', '\n', '\t', u(0x202e), u(0x2066), u(0x200d), u(0x200b), u(7), u(0x85), u(0x1f3f4), u(0xe0067), u(0xe007f), u(0xe0041), u(0x1f468), 'é', u(0xd83d)];
  let seed = 12345;
  const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let round = 0; round < 400; round++) {
    const text = Array.from({ length: 1 + rnd(30) }, () => alphabet[rnd(alphabet.length)]).join('');
    const whole = cleanMessage(text);
    const c = new TextCleaner();
    let got = '';
    for (let i = 0; i < text.length;) { const n = 1 + rnd(4); got += c.push(text.slice(i, i + n)); i += n; }
    got += c.end();
    assert.equal(got, whole, JSON.stringify(text));
    if (!text.includes(u(0xd83d))) assert.equal(whole, reference(text), `reference ${JSON.stringify(text)}`);
  }
});

test('a CR before a dropped bidi character still waits for its LF: CR, RLO, LF is one line feed, also when the deltas cut between them', () => {
  assert.equal(cleanMessage(`a\r${u(0x202e)}\nb`), 'a\nb');
  const c = new TextCleaner();
  assert.equal(c.push('a\r'), 'a');
  assert.equal(c.push(u(0x202e)), '');
  assert.equal(c.push('\nb'), '\nb');
});

test('a flag sequence cut across deltas stays whole', () => {
  const c = new TextCleaner();
  let got = '';
  for (const part of [u(0x1f3f4).slice(0, 1), u(0x1f3f4).slice(1), u(0xe0067).slice(0, 1), u(0xe0067).slice(1), u(0xe007f), u(0xe0041)]) got += c.push(part);
  assert.equal(got + c.end(), u(0x1f3f4) + u(0xe0067) + u(0xe007f));
});
