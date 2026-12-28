// Builds src/confusables.gen.ts, the look-alike table of the reserved plugin names, from a Unicode confusables.txt that
// was downloaded by hand into an empty folder. The download is data: it is parsed here and nothing in it is run. It is never
// committed; the generated table names its Unicode version, source URL, date and SHA-256 in its header.
//   node host/scripts/build-confusables.mjs <confusables.txt> [<out.ts>]     (default out: host/src/confusables.gen.ts)
//
// A line `<source> ; <prototype> ; MA` becomes the entry source -> value when:
//  - the source is one code point and not an ASCII letter: an ASCII letter always folds to itself, so `m -> rn` and `I -> l` are
//    left out and a reserved word cannot stop matching itself (an ASCII digit stays in: 0 -> O, 1 -> l);
//  - the prototype is ASCII letters or digits only, once a Latin small capital in it reads as its capital (Cyrillic en -> small
//    capital H -> H);
//  - the source is NFKC-stable, or NFKC changes it into something that folds otherwise than its prototype (Greek capital lunate
//    sigma: NFKC makes it a sigma, which reads o, but it looks like C). foldName normalises first and never meets such a source;
//    names.ts reads the table on the raw code points too, which is where those entries count.
// A small capital that is a prototype is also a source reading as its capital ("small capital H" + "ome"). The two letters left out
// are put back as prototypes: "rn" in a value becomes "m" (m's class), and a source whose NFKC form has a lower-case form (a
// capital) reads "I" where its prototype says "l" (I's class; ASCII I folds to i). foldName looks a code point up at its own case first, then its
// lower-case form, so the value of a capital and of its small letter can differ, as their shapes do.
// The file must be valid UTF-8 with `# Date:` and `# Version: x.y.z` lines and a `# total: <n>` line that counts its data lines (a
// cut download fails); a line that is not a comment, blank or a well-formed MA line fails the run. On a failure nothing is written.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const LICENSE = `UNICODE LICENSE V3

COPYRIGHT AND PERMISSION NOTICE

Copyright \u00A9 1991-2026 Unicode, Inc.

NOTICE TO USER: Carefully read the following legal agreement. BY
DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING DATA FILES, AND/OR
SOFTWARE, YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
TERMS AND CONDITIONS OF THIS AGREEMENT. IF YOU DO NOT AGREE, DO NOT
DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE THE DATA FILES OR SOFTWARE.

Permission is hereby granted, free of charge, to any person obtaining a
copy of data files and any associated documentation (the "Data Files") or
software and any associated documentation (the "Software") to deal in the
Data Files or Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, and/or sell
copies of the Data Files or Software, and to permit persons to whom the
Data Files or Software are furnished to do so, provided that either (a)
this copyright and permission notice appear with all copies of the Data
Files or Software, or (b) this copyright and permission notice appear in
associated Documentation.

THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF
THIRD PARTY RIGHTS.

IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE
BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES,
OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA
FILES OR SOFTWARE.

Except as contained in this notice, the name of a copyright holder shall
not be used in advertising or otherwise to promote the sale, use or other
dealings in these Data Files or Software without prior written
authorization of the copyright holder.`;

const fail = msg => { console.error(`build-confusables: ${msg}`); process.exit(1); };
const [input, outArg] = process.argv.slice(2);
if (!input) fail('usage: node host/scripts/build-confusables.mjs <confusables.txt> [<out.ts>]');
const out = outArg ?? path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), 'src', 'confusables.gen.ts');

const bytes = fs.readFileSync(input);
const sha256 = createHash('sha256').update(bytes).digest('hex');
let text;
try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { fail('the file is not valid UTF-8'); }
if (text.startsWith('\uFEFF')) text = text.slice(1);

const CP = '[0-9A-F]{4,6}', SEQ = `${CP}(?: ${CP})*`;
const LINE = new RegExp(`^(${SEQ})\\s*;\\s*(${SEQ})\\s*;\\s*MA\\s*(?:#.*)?$`);
const cps = (seq, n) => seq.split(' ').map(h => {
  const v = parseInt(h, 16);
  if (v > 0x10ffff || (v >= 0xd800 && v <= 0xdfff)) fail(`line ${n}: ${h} is not a scalar value`);
  return v;
});
// The Latin small capitals (LATIN LETTER SMALL CAPITAL <letter>: the 25 of Unicode 16; there is none for X).
const SMALL_CAPITALS = new Map([[0x0262, 'G'], [0x026A, 'I'], [0x0274, 'N'], [0x0280, 'R'], [0x028F, 'Y'], [0x0299, 'B'], [0x029C, 'H'],
  [0x029F, 'L'], [0x1D00, 'A'], [0x1D04, 'C'], [0x1D05, 'D'], [0x1D07, 'E'], [0x1D0A, 'J'], [0x1D0B, 'K'], [0x1D0D, 'M'], [0x1D0F, 'O'],
  [0x1D18, 'P'], [0x1D1B, 'T'], [0x1D1C, 'U'], [0x1D20, 'V'], [0x1D21, 'W'], [0x1D22, 'Z'], [0xA730, 'F'], [0xA731, 'S'], [0xA7AF, 'Q']]);
let version = null, date = null, total = null, rows = 0;
const seen = new Set();
const table = new Map();        // NFKC-stable sources
const changed = [];             // sources NFKC changes, decided once the table is known
const smallProtos = new Set();  // small capitals that are a prototype somewhere
const ASCII_LETTER = /^[A-Za-z]$/, ALNUM = /^[0-9A-Za-z]+$/;
text.split(/\r?\n/).forEach((raw, i) => {
  const n = i + 1, line = raw.trim();
  const v = /^#\s*Version:\s*(\d+\.\d+\.\d+)\s*$/.exec(line);
  if (v) { if (version !== null) fail(`line ${n}: a second Version line`); version = v[1]; return; }
  const d = /^#\s*Date:\s*([0-9A-Za-z ,:.+-]{1,64}?)\s*$/.exec(line);
  if (d) { if (date !== null) fail(`line ${n}: a second Date line`); date = d[1]; return; }
  const t = /^#\s*total:\s*(\d+)\s*$/.exec(line);
  if (t) { if (total !== null) fail(`line ${n}: a second total line`); total = Number(t[1]); return; }
  if (line === '' || line.startsWith('#')) return;
  const m = LINE.exec(line);
  if (!m) fail(`line ${n}: not a confusables MA line`);
  rows++;
  const src = cps(m[1], n), protoCps = cps(m[2], n);
  if (seen.has(m[1])) fail(`line ${n}: ${m[1]} is listed twice`);
  seen.add(m[1]);
  for (const c of protoCps) if (SMALL_CAPITALS.has(c)) smallProtos.add(c);
  if (src.length !== 1) return;
  const s = String.fromCodePoint(src[0]);
  const proto = protoCps.map(c => SMALL_CAPITALS.get(c) ?? String.fromCodePoint(c)).join('');
  if (ASCII_LETTER.test(s) || !ALNUM.test(proto)) return;
  const k = s.normalize('NFKC');
  let value = proto.replace(/rn/g, 'm');
  if (k.toLowerCase() !== k) value = value.replace(/l/g, 'I'); // a capital, or a form NFKC makes one (mathematical bold capital I)
  if (k === s) table.set(src[0], value); else changed.push([src[0], value]);
});
if (version === null) fail('no "# Version: x.y.z" line');
if (date === null) fail('no "# Date:" line');
if (total === null) fail('no "# total: <n>" line (a cut download?)');
if (total !== rows) fail(`the file says ${total} lines and has ${rows}`);
for (const c of smallProtos) if (!table.has(c)) table.set(c, SMALL_CAPITALS.get(c));
// foldName of names.ts over the table (the same steps; selftest-names checks each kept entry against the real one).
const foldPoint = c => {
  const hit = table.get(c.codePointAt(0));
  if (hit !== undefined) return hit;
  const lower = c.toLowerCase();
  if (lower !== c) return [...lower].map(foldPoint).join('');
  const parts = c.normalize('NFD');
  return parts === c ? c : [...parts].map(foldPoint).join('');
};
const fold = s => [...s.normalize('NFKC')].map(foldPoint).join('').toLowerCase().replace(/[^a-z0-9]/g, '');
const extra = changed.filter(([cp, value]) => fold(String.fromCodePoint(cp)) !== fold(value));
const entries = [...table, ...extra].sort((a, b) => a[0] - b[0]);

const hex = cp => '0x' + cp.toString(16).padStart(4, '0');
const ts = `// GENERATED by host/scripts/build-confusables.mjs from Unicode confusables.txt (UTS #39): do not edit. To regenerate, download the file
// into an empty folder and run node host/scripts/build-confusables.mjs <that file>; never commit the download.
// Unicode version: ${version}
// Source SHA-256: ${sha256}
// Source URL: https://www.unicode.org/Public/security/${version}/confusables.txt
// Source date: ${date}
// ${entries.length} entries: a code point -> the ASCII letters or digits it reads as (the rules are in the generator).
//
// Derived from Unicode data under the Unicode License v3 (also in NOTICE):
//
${LICENSE.split('\n').map(l => (l === '' ? '//' : `// ${l}`)).join('\n')}

export const CONFUSABLES_UNICODE_VERSION = '${version}';
export const CONFUSABLES_SHA256 = '${sha256}';
/** A code point -> the ASCII letters or digits it reads as; foldName lower-cases the value. No ASCII letter is a key. */
export const CONFUSABLES: ReadonlyMap<number, string> = new Map<number, string>([
${entries.map(([cp, v]) => `  [${hex(cp)}, '${v}'],`).join('\n')}
]);
`;
fs.writeFileSync(out, ts);
console.log(`build-confusables: ${entries.length} entries (${extra.length} that NFKC changes) from ${rows} lines (Unicode ${version})`);
