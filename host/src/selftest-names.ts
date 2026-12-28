// Node-only self-test of the reserved plugin names and the author marker (market/names.ts): node dist/selftest-names.js
// The fold checks run again inside Electron's Node (ELECTRON_RUN_AS_NODE), whose ICU does the NFKC and the lower-casing in the
// product. The generator (scripts/build-confusables.mjs) runs on small samples; the registry's admit hook on copies of a fixture.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as cp from 'node:child_process';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { CONFUSABLES, CONFUSABLES_SHA256, CONFUSABLES_UNICODE_VERSION } from './confusables.gen';
import { RESERVED_WORDS, foldName, nameAllowed, reservedAuthor, reservedName } from './market/names';
import { installedPluginRules } from './market/wire';
import type { InstallRecord } from './market/records';
import type { PluginSource } from './market/names';
import { PluginRegistry } from './loader';
import type { RegistryDeps, Runtime } from './loader';
import { Contributions } from './contributions';
import { ServiceBroker } from './services';
import { DenyPrompter, GrantStore, ScriptedPrompter, emptyGranted } from './grants';
import type { PermissionPrompter } from './grants';
import { storageFor } from './storage';
import { selftest } from './selfcheck';

let failed = 0;
let suite: ReturnType<typeof selftest> | undefined; // the parent's end marker; the Electron child only counts failures
const check = (label: string, ok: boolean, extra = '') => {
  if (!ok) failed++;
  suite?.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const hostDir = path.resolve(__dirname, '..');
const esc = (s: string): string => [...s].map(c => (c.codePointAt(0)! < 0x80 ? c : `\\u{${c.codePointAt(0)!.toString(16)}}`)).join('');
const show = (names: string[]): string => names.map(n => `${esc(n)} -> ${foldName(n)}`).join('; ');
const notReserved = (names: string[]): string[] => names.filter(n => !reservedName(n));

// ---- the fold (Node and Electron) ----------------------------------------------------------------------------------

const WORDS = ['EVE-Cyno', 'Settings', 'Characters', 'Marketplace', 'Home'];
const CONTAINS = ['My EVE-Cyno Tools', 'Eve Cynosural Helper'];
const PUNCT_CASE = ['e v e . c y n o', 'HOME', 'Home!'];
const NFKC = ['\uFF25\uFF36\uFF25\uFF0D\uFF23\uFF39\uFF2E\uFF2F', '\u210Dome']; // fullwidth EVE-CYNO, double-struck H in Home
// Each look-alike with the table pairs it needs (code point -> value as the generated table holds it).
const LOOKALIKES: [string, string, [number, string][]][] = [
  ['cyrillic-home', '\u041D\u043Em\u0435', [[0x041D, 'H'], [0x043E, 'o'], [0x0435, 'e']]], // Cyrillic En, o, Latin m, Cyrillic ie
  ['cyrillic-settings', '\u0405\u0435tt\u0456ng\u0455', [[0x0405, 'S'], [0x0435, 'e'], [0x0456, 'i'], [0x0455, 's']]], // Cyrillic Dze, ie, i, dze
  ['greek-omicron', 'H\u03BFme', [[0x03BF, 'o']]],
  ['digit-zero', 'H0me', [[0x0030, 'O']]],
];
const ALLOWED = ['Home Assistant Bridge', 'Market Watch', 'Settings Sync'];
// Also capitals whose small letter reads otherwise (Greek Nu reads v, Upsilon u), I's and m's classes, marks,
// and separators the table reads as letters (dropped in the second reading).
const MORE: [string, string][] = [
  ['greek-capitals', '\u0397\u039F\u039C\u0395'], // Greek Eta, Omicron, Mu, Epsilon
  ['greek-capital-nu', 'EVE-CY\u039DO'],
  ['greek-capital-upsilon', 'EVE-C\u03A5NO'],
  ['greek-capital-iota', 'SETT\u0399NGS'],
  ['cyrillic-capital-i', 'Sett\u0406ngs'],
  ['m-class', 'Ho\u0560e'], // Armenian turned ayb reads rn, which is m
  ['marks', '\u00C9V\u00C9-Cyno'], // E with acute
  ['combining-dot', 'H\u0307ome'],
  ['bar-separator', 'EVE|Cyno'],
  ['times-separator', 'EVE \u00D7 Cyno'],
  ['bar-for-l', 'Marketp|ace'],
  ['logical-or-v', 'E\u2228E-Cyno'], // logical or reads v
  ['estimated-e', 'Hom\u212E'], // estimated sign reads e
];
// Forms NFKC turns into another letter (the lunate sigmas), small capital shapes the Home tile and the toast chip
// show in capitals, and single strokes (I, l, 1, dental click, palochka) read as one another.
const NFKC_CHANGED = ['\u03F9haracters', '\u03F2haracters', 'EVE-\u03F9yno'];
const SMALL_CAPS = ['\u043D\u043Em\u0435', '\u043D\u043E\u043C\u0435', '\u0455\u0435\u0442\u0442\u0456ng\u0455', '\u03B7\u03BFm\u03B5', '\u029Come'];
const STROKES = ['EVE\u01C0Cyno', 'EVEICyno', 'EVElCyno', 'EVE1Cyno', 'EVE\u04CFCyno', 'MarketpIace', 'Settlngs', 'Sett1ngs'];
// Real-looking plugin names (none of them a pilot's name) and the home, settings and market words of other languages: none may be
// refused, as a name or as an author.
const HONEST = ['Horne', 'Settlement Tracker', 'Character Sheet', 'Market', 'Homestead', 'Eve Online Tools', 'Cyno Timer', 'rnarketplace helper',
  'Pyfa Bridge', 'EVEMon', 'Jita Market Watch', 'zKillboard Feed', 'Dotlan Maps', 'Homebrew', 'Homepage', 'Settlers', 'Evelyn Cynosure',
  'Live Cyno Map', '\u041D\u043E\u043C\u0435\u0440', '\u0415\u0432\u0430', 'EVE-O Preview', 'Anoikis Mapper', 'Tripwire Sync', 'Pathfinder Bridge',
  'Wanderer Map', 'Fuzzwork Market', 'Adam4EVE Prices', 'EVE Workbench', 'Evepraisal', 'Janice Appraisal', 'EVE Ref', 'ESI Explorer', 'Dscan Tool',
  'Local Watch', 'Intel Reader', 'Jump Planner', 'Abyss Tracker', 'Mining Ledger', 'PI Planner', 'Industry Planner', 'Fleet Tools', 'Corp Ledger',
  'Route Alerts', 'Wormhole Mapper', 'Market Browser', 'Settings Sync', 'Home Assistant Bridge', 'Market Watch', 'Characters Plus', 'Home Base',
  'Homeworld Intel', 'Marketeer', 'Marketplace Tools', 'Cyno Beacon', 'Cynosural Field Timer', 'Covert Cyno Planner', 'Jump Bridge Map',
  'Jump Fatigue Timer', 'Skill Queue', 'Fitting Tool', 'Doctrine Checker', 'Killmail Viewer', 'Loot Splitter', 'Freight Calculator', 'Moon Mining',
  'Blueprint Library', 'Structure Timers', 'Standings Viewer', 'Wallet Journal', 'Asset Finder', 'Clone Manager', 'Overview Packs',
  'Thera Connections', 'Eve Scout Feed', 'Evening Fleet', 'Seven Cynos', 'Eveline Notes', 'Never Cyno Alone', 'Eve Cynthia Fan Page',
  // Russian, Ukrainian, Bulgarian, Greek
  '\u0414\u043E\u043C', '\u0413\u043B\u0430\u0432\u043D\u0430\u044F', '\u041D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438', '\u0420\u044B\u043D\u043E\u043A',
  '\u0414\u0456\u043C', '\u041D\u0430\u043B\u0430\u0448\u0442\u0443\u0432\u0430\u043D\u043D\u044F', '\u0420\u0438\u043D\u043E\u043A', '\u041D\u0430\u0447\u0430\u043B\u043E',
  '\u03A3\u03C0\u03AF\u03C4\u03B9', '\u0391\u03C1\u03C7\u03B9\u03BA\u03AE', '\u03A1\u03C5\u03B8\u03BC\u03AF\u03C3\u03B5\u03B9\u03C2', '\u0391\u03B3\u03BF\u03C1\u03AC',
  // Chinese, Japanese, Korean, Arabic, Hebrew, Hindi
  '\u4E3B\u9875', '\u8BBE\u7F6E', '\u5E02\u573A', '\u30DB\u30FC\u30E0', '\u8A2D\u5B9A', '\u30DE\u30FC\u30B1\u30C3\u30C8', '\uD648', '\uC124\uC815', '\uC2DC\uC7A5',
  '\u0627\u0644\u0631\u0626\u064A\u0633\u064A\u0629', '\u0627\u0644\u0625\u0639\u062F\u0627\u062F\u0627\u062A', '\u0627\u0644\u0633\u0648\u0642',
  '\u05D1\u05D9\u05EA', '\u05D4\u05D2\u05D3\u05E8\u05D5\u05EA', '\u05E9\u05D5\u05E7', '\u0939\u094B\u092E', '\u0938\u0947\u091F\u093F\u0902\u0917\u094D\u0938', '\u092C\u093E\u091C\u093C\u093E\u0930',
  // German, Polish, French, Spanish, Turkish
  'Startseite', 'Einstellungen', 'Markt', 'Strona g\u0142\u00F3wna', 'Ustawienia', 'Rynek', 'Accueil', 'Param\u00E8tres', 'March\u00E9', 'Inicio', 'Ajustes',
  'Mercado', 'Ana Sayfa', 'Ayarlar', 'Pazar'];
// Contrived authors that carry the host's mark inside a longer word: refused, as the rule words it (the mark anywhere in the fold).
const CONTRIVED_AUTHORS = ['Steve Cyno', 'Genevieve Cynowski', 'Eve Cynosure Labs'];

function foldChecks(): void {
  check('RN-words', JSON.stringify(RESERVED_WORDS) === JSON.stringify(WORDS) && notReserved(WORDS).length === 0, show(WORDS));
  check('RN-contains', notReserved(CONTAINS).length === 0, show(CONTAINS));
  check('RN-punct-case', notReserved(PUNCT_CASE).length === 0 && PUNCT_CASE.map(foldName).join() === 'evecyno,home,home', show(PUNCT_CASE));
  // NFKC first: fullwidth and double-struck letters become ASCII capitals, which the lower-casing after it then folds.
  check('RN-nfkc', notReserved(NFKC).length === 0 && NFKC.map(foldName).join() === 'evecyno,home', show(NFKC));
  for (const [label, s, pairs] of LOOKALIKES) {
    const missing = pairs.filter(([k, v]) => CONFUSABLES.get(k) !== v).map(([k, v]) => `${k.toString(16)}=${v}`);
    check(`RN-confusables ${label}`, reservedName(s) && missing.length === 0, `${show([s])}${missing.length ? '; not in the table: ' + missing.join() : ''}`);
  }
  check('RN-allowed', ALLOWED.every(n => !reservedName(n) && nameAllowed({ name: n }, 'market', false) === true && nameAllowed({ name: n }, 'manual', false) === true), show(ALLOWED));
  for (const [label, s] of MORE) check(`RN-more ${label}`, reservedName(s) || reservedAuthor(s), show([s]));
  const refusedHonest = HONEST.filter(n => reservedName(n) || reservedAuthor(n) || nameAllowed({ name: n, author: n }, 'manual', false) !== true);
  check('RN-honest', HONEST.length >= 90 && refusedHonest.length === 0, `${HONEST.length} names; refused: ${show(refusedHonest)}`);
  check('RN-contrived-authors', CONTRIVED_AUTHORS.every(a => reservedAuthor(a)), show(CONTRIVED_AUTHORS.filter(a => !reservedAuthor(a))));
  // A form NFKC turns into another letter is read on its raw code point too, as a name and as an author.
  check('RN-nfkc-changed', notReserved(NFKC_CHANGED).length === 0 && reservedAuthor('EVE-\u03F9yno')
    && nameAllowed({ name: 'Fleet Tools', author: 'EVE-\u03F9yno' }, 'manual', false) === 'reserved_author', show(NFKC_CHANGED));
  // Small capital shapes: the upper-cased reading (how the Home tile shows a name) and small capitals read as capitals.
  check('RN-small-capitals', notReserved(SMALL_CAPS).length === 0, show(SMALL_CAPS));
  // One stroke for another, and one stroke where the hyphen was.
  check('RN-strokes', notReserved(STROKES).length === 0 && STROKES.slice(0, 5).every(a => reservedAuthor(a)), show(STROKES));

  // The author marker: only a bundled plugin or a first-party listing may carry it.
  const by = { name: 'Fleet Tools', author: 'EVE-Cyno' };
  const ask = (m: { name: string; author?: string }, s: PluginSource, fp: boolean) => nameAllowed(m, s, fp);
  check('RN-author', ask(by, 'market', false) === 'reserved_author' && ask(by, 'manual', false) === 'reserved_author'
    && ask(by, 'bundled', false) === true && ask(by, 'market', true) === true
    && ask({ name: 'Fleet Tools', author: 'eve.cyno team' }, 'market', false) === 'reserved_author',
    `${ask(by, 'market', false)} ${ask(by, 'manual', false)} ${ask(by, 'bundled', false)} ${ask(by, 'market', true)}`);
  // firstParty is a listing's mark: a manual copy never has it, whatever the caller passes.
  check('RN-author-manual-first-party', ask(by, 'manual', true) === 'reserved_author' && ask({ name: 'Settings' }, 'manual', true) === 'reserved_name');
  check('RN-author-plain', !reservedAuthor(undefined) && !reservedAuthor('Indy Tools Team') && !reservedAuthor('Home') && ask({ name: 'Fleet Tools', author: 'Indy Tools Team' }, 'manual', false) === true);
  check('RN-name-sources', ask({ name: 'Settings' }, 'market', false) === 'reserved_name' && ask({ name: 'Settings' }, 'manual', false) === 'reserved_name'
    && ask({ name: 'Settings' }, 'bundled', false) === true && ask({ name: 'EVE-Cyno Intel' }, 'market', true) === true
    && ask({ name: 'Settings', author: 'EVE-Cyno' }, 'market', false) === 'reserved_name');

  // The table never maps an ASCII letter away: each one folds to its lower case, so a reserved word folds to its own letters.
  const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'];
  const moved = letters.filter(c => foldName(c) !== c.toLowerCase());
  check('RN-ascii-letters-stay', moved.length === 0 && [...'23456789'].every(d => foldName(d) === d) && WORDS.every(w => foldName(w) === w.toLowerCase().replace(/[^a-z0-9]/g, '')),
    `moved: ${moved.join('')}; words: ${WORDS.map(foldName).join()}`);
  // Folding a folded form changes nothing (no value of the table is a key of it).
  const samples = [...WORDS, ...CONTAINS, ...PUNCT_CASE, ...NFKC, ...LOOKALIKES.map(l => l[1]), ...MORE.map(m => m[1]), ...NFKC_CHANGED, ...SMALL_CAPS, ...STROKES,
    ...[...CONFUSABLES.keys()].map(k => String.fromCodePoint(k))];
  const unstable = samples.filter(s => foldName(foldName(s)) !== foldName(s));
  check('RN-idempotent', unstable.length === 0, unstable.slice(0, 5).map(esc).join());
  // Every scalar value folds (the per code point recursion ends) to letters and digits only.
  let odd = 0, first = '';
  for (let cp = 0; cp <= 0x10FFFF; cp++) {
    if (cp >= 0xD800 && cp <= 0xDFFF) continue;
    let f: string;
    try { f = foldName(String.fromCodePoint(cp)); } catch { f = '!'; }
    if (!/^[a-z0-9]*$/.test(f)) { odd++; first ||= cp.toString(16); }
  }
  check('RN-every-code-point', odd === 0, `${odd} odd, first ${first}`);
}

// The fold of every key of the table and of every sample, so the two runtimes are shown to fold alike.
function foldDigest(): string {
  const h = createHash('sha256');
  const all = [...WORDS, ...CONTAINS, ...PUNCT_CASE, ...NFKC, ...LOOKALIKES.map(l => l[1]), ...ALLOWED, ...MORE.map(m => m[1]), ...HONEST, ...NFKC_CHANGED, ...SMALL_CAPS, ...STROKES, ...CONTRIVED_AUTHORS];
  for (const k of CONFUSABLES.keys()) { const c = String.fromCodePoint(k); all.push(c, c.toLowerCase(), c.toUpperCase()); }
  for (let c = 0x20; c < 0x7f; c++) all.push(String.fromCharCode(c));
  for (const s of all) h.update(`${s}\u0000${foldName(s)}\u0000${reservedName(s)}${reservedAuthor(s)}\u0000`);
  return h.digest('hex');
}

if (process.argv.includes('--electron-child')) {
  foldChecks();
  console.log(`UNICODE ${process.versions.unicode ?? '?'}`);
  console.log(`DIGEST ${foldDigest()}`);
  console.log(`SUMMARY fail=${failed}`);
  process.exit(failed === 0 ? 0 : 1);
}

suite = selftest('names');
foldChecks();

// ---- the table and its generator -----------------------------------------------------------------------------------

{
  const keys = [...CONFUSABLES.keys()], values = [...CONFUSABLES.values()];
  const badValues = values.filter(v => !/^[a-z0-9]+$/.test(v.toLowerCase()));
  const changed = keys.filter(k => { const c = String.fromCodePoint(k); return c.normalize('NFKC') !== c; });
  // A key NFKC changes is there only because NFKC reads it otherwise than its prototype (the raw reading of names.ts uses it).
  const badKeys = keys.filter(k => { const c = String.fromCodePoint(k); return /^[A-Za-z]$/.test(c) || (c.normalize('NFKC') !== c && foldName(c) === CONFUSABLES.get(k)!.toLowerCase()); });
  check('RN-table', CONFUSABLES.size > 500 && badValues.length === 0 && badKeys.length === 0 && keys.every((k, i) => i === 0 || k > keys[i - 1]),
    `${CONFUSABLES.size} entries; bad values ${badValues.slice(0, 5).join()}; bad keys ${badKeys.slice(0, 5).map(k => k.toString(16)).join()}`);
  check('RN-table-nfkc-changed', changed.map(k => k.toString(16)).join() === '17f,3f2,3f9,fb05,fe31,1ee64' && CONFUSABLES.get(0x03F9) === 'C' && CONFUSABLES.get(0x03F2) === 'c',
    changed.map(k => `${k.toString(16)}=${CONFUSABLES.get(k)}`).join());
  // A small capital prototype reads as its capital: Cyrillic en (small capital H), te (T), ve (B), and the small capitals themselves.
  const caps = [0x043D, 0x0442, 0x0432, 0x029C, 0x1D1B];
  check('RN-table-small-capitals', caps.map(k => CONFUSABLES.get(k)).join('') === 'HTBHT', caps.map(k => `${k.toString(16)}=${CONFUSABLES.get(k)}`).join());
  const src = fs.readFileSync(path.join(hostDir, 'src', 'confusables.gen.ts'), 'utf8');
  const head = src.split('\n').slice(0, 10).join('\n');
  const ver = /^\/\/ Unicode version: (\d+\.\d+\.\d+)$/m.exec(head)?.[1], sha = /^\/\/ Source SHA-256: ([0-9a-f]{64})$/m.exec(head)?.[1];
  const url = /^\/\/ Source URL: (\S+)$/m.exec(head)?.[1], date = /^\/\/ Source date: (.+)$/m.exec(head)?.[1];
  check('RN-table-header', ver !== undefined && ver === CONFUSABLES_UNICODE_VERSION && sha !== undefined && sha === CONFUSABLES_SHA256
    && url === `https://www.unicode.org/Public/security/${ver}/confusables.txt` && date !== undefined && /^\d{4}-\d{2}-\d{2}/.test(date), `version ${ver}, sha ${sha}, url ${url}, date ${date}`);
  const notice = fs.readFileSync(path.join(hostDir, '..', 'NOTICE'), 'utf8');
  const license = ['UNICODE LICENSE V3', 'Copyright \u00A9 1991-2026 Unicode, Inc.', 'Permission is hereby granted, free of charge'];
  check('RN-table-license', license.every(l => notice.includes(l)) && license.every(l => src.includes(l)), 'the Unicode License v3 notice in NOTICE and in the table');
}
{
  const gen = path.join(hostDir, 'scripts', 'build-confusables.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'confusables-'));
  let n = 0;
  const run = (text: string): { status: number | null; ts: string | null; sha: string } => {
    const dir = path.join(tmp, String(n++));
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'confusables.txt'), text);
    const r = cp.spawnSync(process.execPath, [gen, path.join(dir, 'confusables.txt'), path.join(dir, 'out.ts')], { encoding: 'utf8', timeout: 60_000 });
    const out = path.join(dir, 'out.ts');
    return { status: r.status, ts: fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : null, sha: createHash('sha256').update(text).digest('hex') };
  };
  const entries = (ts: string | null): string => [...(ts ?? '').matchAll(/^ {2}\[0x([0-9a-f]{4,6}), '([0-9A-Za-z]+)'\],$/gm)].map(m => `${m[1]}=${m[2]}`).join(' ');
  const head = '# confusables.txt\n# Date: 2026-01-01\n#\n# Version: 99.1.0\n#\n';
  const five = [
    '041D ;\t0048 ;\tMA\t# ( \u041D \u2192 H ) CYRILLIC CAPITAL LETTER EN \u2192 LATIN CAPITAL LETTER H\t# ',  // kept
    '043D ;\t029C ;\tMA\t# ( \u043D \u2192 \u029C ) CYRILLIC SMALL LETTER EN \u2192 LATIN LETTER SMALL CAPITAL H\t# ', // a small capital: H, and itself H
    '006D ;\t0072 006E ;\tMA\t# ( m \u2192 rn ) LATIN SMALL LETTER M \u2192 LATIN SMALL LETTER R, LATIN SMALL LETTER N\t# ', // an ASCII letter: out
    '0399 ;\t006C ;\tMA\t# ( \u0399 \u2192 l ) GREEK CAPITAL LETTER IOTA \u2192 LATIN SMALL LETTER L\t# ',          // a capital in I's class: I
    '0560 ;\t0072 006E ;\tMA\t# ( \u0560 \u2192 rn ) ARMENIAN SMALL LETTER TURNED AYB \u2192 LATIN SMALL LETTER R, LATIN SMALL LETTER N\t# \u2192m\u2192', // m's class: m
  ];
  const ok = run(head + five.join('\n') + '\n\n# total: 5\n');
  const hv = ok.ts && /^\/\/ Unicode version: 99\.1\.0$/m.test(ok.ts) && ok.ts.includes(`// Source SHA-256: ${ok.sha}\n`)
    && ok.ts.includes('// Source URL: https://www.unicode.org/Public/security/99.1.0/confusables.txt\n') && ok.ts.includes('// Source date: 2026-01-01\n')
    && ok.ts.includes("CONFUSABLES_UNICODE_VERSION = '99.1.0'") && ok.ts.includes(`CONFUSABLES_SHA256 = '${ok.sha}'`);
  check('RN-table-generator', ok.status === 0 && entries(ok.ts) === '029c=H 0399=I 041d=H 043d=H 0560=m' && !!hv, `status ${ok.status}; entries ${entries(ok.ts)}`);
  const more = run(head + ['FF48 ;\t0068 ;\tMA\t# fullwidth h: NFKC reads it h too, out', '0030 ;\t004F ;\tMA\t# digit zero', '007C ;\t006C ;\tMA\t# vertical line',
    '03C3 ;\t006F ;\tMA\t# small sigma reads o', '03A3 ;\t01A9 ;\tMA\t# capital sigma: not ASCII, out',
    '03F9 ;\t0043 ;\tMA\t# capital lunate sigma: NFKC makes it a sigma (o), it reads C: kept'].join('\n') + '\n# total: 6\n');
  check('RN-table-generator-rules', more.status === 0 && entries(more.ts) === '0030=O 007c=l 03c3=o 03f9=C', `status ${more.status}; entries ${entries(more.ts)}`);
  const refusedRuns: [string, string][] = [
    ['no-version', '# confusables.txt\n# Date: 2026-01-01\n' + five[0] + '\n# total: 1\n'],
    ['no-date', '# confusables.txt\n# Version: 99.1.0\n' + five[0] + '\n# total: 1\n'],
    ['no-total', head + five[0] + '\n'],
    ['short', head + five.join('\n') + '\n# total: 6\n'],
    ['malformed', head + five[0] + '\n041D ;\t0048 ;\tSL\t# old type\n# total: 1\n'], // the total counts the good line: only the line rule refuses it
    ['twice', head + five[0] + '\n' + five[0] + '\n# total: 2\n'],
  ];
  for (const [label, text] of refusedRuns) {
    const r = run(text);
    check(`RN-table-generator-refuses ${label}`, r.status !== 0 && r.status !== null && r.ts === null, `status ${r.status}`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ---- the registry hook -----------------------------------------------------------------------------------------------

const quietCapture = <T>(fn: () => T): { value: T; lines: string[] } => {
  const lines: string[] = [];
  const e = console.error, w = console.warn, l = console.log;
  console.error = console.warn = console.log = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
  try { return { value: fn(), lines }; } finally { console.error = e; console.warn = w; console.log = l; }
};
const regTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'names-reg-'));
let rn = 0;
const stops: string[] = [];
function registry(dirs: string[], installedDir: string, admit: RegistryDeps['admit'], prompter: PermissionPrompter = new DenyPrompter()): PluginRegistry {
  const userData = path.join(regTmp, `user${rn++}`);
  fs.mkdirSync(userData, { recursive: true });
  const grants = new GrantStore(path.join(userData, 'grants.json'));
  grants.load();
  let reg: PluginRegistry | undefined;
  const contributions = new Contributions({ storage: m => storageFor(userData, m, emptyGranted()), activate: (id, command) => reg!.activate(id, { command }) });
  const services = new ServiceBroker({ activate: (id, iface) => reg!.activate(id, { service: iface }), validate: async () => ({ ok: true }) });
  const runtime: Runtime = { start: async () => {}, isReady: () => true, whenReady: async () => {}, send: () => {}, stop: id => { stops.push(id); } };
  reg = new PluginRegistry({ gestureGrants: { forgetConsumer: () => undefined }, forgetPresses: () => undefined, dirs: () => dirs, installedDir, grants, prompter, services, contributions, runtime,
    proxyFactory: () => ({ start: async () => 0, stop: () => {}, watch: () => {} }), admit });
  return reg;
}
const FIXTURE = path.join(hostDir, 'test', 'fixtures', 'plugins', 'dev.evecyno.test.ui');
const ID = 'dev.evecyno.test.ui';
// A copy of the fixture under `root`, with its name (and author) replaced.
function copyFixture(root: string, name: string, author?: string): string {
  const dir = path.join(root, ID);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(FIXTURE)) fs.copyFileSync(path.join(FIXTURE, f), path.join(dir, f));
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8')) as Record<string, unknown>;
  m.name = name;
  if (author !== undefined) m.author = author;
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(m));
  return dir;
}
// main.ts's hook (wire.ts installedPluginRules over the install records; none here, so every installed plugin is a manual one), recording what it is asked.
const asked: string[] = [];
const noRecords = { get: (): InstallRecord | undefined => undefined, sourceOf: (): PluginSource => 'manual' };
const mainRule = (id: string, m: { name: string; author?: string }): string | null => installedPluginRules({ records: noRecords, installedDir: regTmp }).admit(id, { ...m, version: '1.0.0' }, true);
const mainAdmit: NonNullable<RegistryDeps['admit']> = (id, m, strict) => { asked.push(`${id}:${strict}`); return mainRule(id, m); };
async function registryChecks(): Promise<void> {
  const installed = path.join(regTmp, 'installed'), fixtures = path.join(regTmp, 'fixtures'), empty = path.join(regTmp, 'empty-installed');
  copyFixture(installed, 'Settings');
  copyFixture(fixtures, 'Settings');
  fs.mkdirSync(empty, { recursive: true });
  const strictReg = registry([installed], installed, mainAdmit);
  const r = quietCapture(() => strictReg.discover());
  const codes = r.value.refused.map(x => `${path.basename(x.dir)}=${x.code}`).join();
  check('RN-registry', codes === `${ID}=reserved_name` && r.value.ok.length === 0 && strictReg.list().length === 0 && asked.join() === `${ID}:true`, `refused ${codes}; asked ${asked.join()}`);
  // The refusal is logged by id and code: the name the plugin chose never reaches a log line.
  check('RN-registry-log', r.lines.length > 0 && r.lines.some(l => l.includes(ID) && l.includes('reserved_name')) && !r.lines.some(l => l.includes('Settings')), r.lines.join(' | '));
  asked.length = 0;
  const looseReg = registry([fixtures], empty, mainAdmit);
  const l = quietCapture(() => looseReg.discover());
  check('RN-registry-fixtures-root', l.value.ok.map(f => f.manifest.id).join() === ID && looseReg.state(ID) === 'stopped' && asked.length === 0, `ok ${l.value.ok.length}; asked ${asked.join()}`);
  // addPluginDir (a later install or update) goes through the same hook; a refusal leaves the registered plugin as it was, running.
  const other = path.join(regTmp, 'installed2');
  copyFixture(other, 'Fixture UI');
  const addReg = registry([other], other, mainAdmit, new ScriptedPrompter([{ decision: 'allow' }]));
  quietCapture(() => addReg.discover());
  await addReg.activate(ID);
  const keep = addReg.state(ID), stopped = stops.length;
  copyFixture(other, 'H\u043Eme'); // the same id, now a Cyrillic "Home"
  const added = quietCapture(() => addReg.addPluginDir(path.join(other, ID))).value;
  check('RN-registry-add', keep === 'running' && !added.ok && added.code === 'reserved_name' && addReg.state(ID) === 'running' && stops.length === stopped
    && addReg.manifestOf(ID)?.name === 'Fixture UI', `${keep} -> ${addReg.state(ID)}; ${JSON.stringify(added)}`);
  const byHost = path.join(regTmp, 'installed3');
  copyFixture(byHost, 'Fleet Tools', 'EVE-Cyno');
  const authorReg = registry([byHost], byHost, mainAdmit);
  const a = quietCapture(() => authorReg.discover()).value;
  check('RN-registry-author', a.refused.map(x => x.code).join() === 'reserved_author' && authorReg.list().length === 0, a.refused.map(x => x.code).join());
  // A hook that throws refuses (fail closed); it is never asked for a root that is not the installed one.
  const throwing = registry([installed], installed, () => { throw new Error('boom'); });
  let t: { ok: unknown[]; refused: { code: string }[] } | null = null;
  try { t = quietCapture(() => throwing.discover()).value; } catch { /* the throw escaped the registry */ }
  check('RN-registry-admit-throws', t !== null && t.ok.length === 0 && t.refused.length === 1 && throwing.list().length === 0, t ? t.refused.map(x => x.code).join() : 'threw');
  // With the source known (the install records), a first-party marketplace install may use a host word; a manual copy may not.
  const rec: InstallRecord = { version: '1.0.0', sha256: 'ab'.repeat(32), firstParty: true, dev: '1', ino: '1', at: '2026-10-26T00:00:00Z' };
  const rules = installedPluginRules({ records: { get: id => (id === ID ? rec : undefined), sourceOf: id => (id === ID ? 'market' : 'manual') }, installedDir: regTmp });
  const sourced = (id: string, m: { name: string }): string | null => rules.admit(id, { ...m, version: '1.0.0' }, true);
  check('RN-admit-installed', sourced(ID, { name: 'Settings' }) === null && sourced('dev.example.other', { name: 'Settings' }) === 'reserved_name'
    && mainRule(ID, { name: 'Settings' }) === 'reserved_name' && mainRule(ID, { name: 'Fleet Tools', author: 'EVE-Cyno' }) === 'reserved_author' && mainRule(ID, { name: 'Fleet Tools' }) === null);
}

// ---- the same fold inside Electron's Node --------------------------------------------------------------------------

function electronChecks(): void {
  let electronBin = '';
  try { electronBin = require('electron') as string; } catch { /* not installed */ }
  if (typeof electronBin !== 'string' || !fs.existsSync(electronBin)) check('RN-electron-node', false, 'electron binary not found');
  else {
    const r = cp.spawnSync(electronBin, [__filename, '--electron-child'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 120_000 });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    const digest = /^DIGEST ([0-9a-f]{64})$/m.exec(out)?.[1];
    // The digests are comparable only when both engines carry the same Unicode version: a newer one assigns code points the older leaves
    // alone (U+A7F1 folds to "s" in Electron 44's and to "" in Node 22.13's). The product always folds in Electron, whose own checks
    // (above, in the child) must pass; across versions the comparison is reported, not required.
    const uni = /^UNICODE (\S+)$/m.exec(out)?.[1];
    const same = uni !== undefined && uni === process.versions.unicode;
    if (!same) console.log(`INFO RN-electron-node: Unicode ${uni} in Electron, ${process.versions.unicode} here; the digests are not compared`);
    check('RN-electron-node', r.status === 0 && /SUMMARY fail=0/.test(out) && digest !== undefined && (!same || digest === foldDigest()), `status ${r.status}; digest ${digest === foldDigest() ? 'equal' : 'differs'} (Unicode ${uni} / ${process.versions.unicode}); ${out.split('\n').filter(x => x.startsWith('FAIL')).slice(0, 3).join(' | ')}`);
  }
}

void (async () => {
  try { await registryChecks(); } catch (e) { check('RN-registry-run', false, typeof (e as { code?: unknown })?.code === 'string' ? (e as { code: string }).code : 'the registry checks threw'); }
  fs.rmSync(regTmp, { recursive: true, force: true });
  electronChecks();
  suite!.end();
  process.exit();
})();
