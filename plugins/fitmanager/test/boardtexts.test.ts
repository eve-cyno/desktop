// The texts the design boards name are the texts strings.ts holds. Two readings of each board: (A) the board's own text list (the quoted lines of the addendum board's "Exact texts",
// the <code> items of the "Texts." notes of the solver warnings and prices boards), (B) the texts drawn in the dialogs of the solver boards. Every one must be an S value (a {x}
// placeholder stands for any text), a line composed of S values the board draws as one line, or one of the few named exceptions below (engine sentences, data, board chrome).
// A text that drifts on either side (the board edited, strings.ts edited) fails here with the text named.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { S } from '../src/logic/strings.js';
import { DESIGN_DIR } from './boards.js';

const strings = S as Record<string, string>;
const decode = (s: string): string => s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const norm = (x: string): string => x.replace(/\{[^}]*\}/g, '{}');
const known = new Set(Object.values(strings).map(norm));
/** A captured value that is data by its shape: a figure, a signed percent, a count with its unit, a use over its capacity, a time of day (with the date from fm.dk.time.old when it is older than a day). */
const DATA_SHAPE = /^(?:[−+±-]?\d[\d,.]*(?: ?[%KMB])?|\d[\d,]* [a-z]+|[A-Za-z]+ [\d,.]+ \/ [\d,.]+ [A-Za-z]+|as of \d\d:\d\d|(?:\d{1,2} [A-Z][a-z]{2} )?\d\d:\d\d)$/;
/**
 * The implant lists of the implant sets board (SDE names and numbers, invented): a slot, an implant and its bonus lines. The board draws a `li` of spans, which the dialog reading takes as one
 * run-together text ("Slot 1" + name + bonuses, no separator), so each row is listed as drawn, with and without its bonus lines. The bonus lines are the SDE attribute name and value (data).
 */
const IMPLANT_ROWS: ReadonlyArray<readonly [number, string, ...string[]]> = [
  ...['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'].map((g, i) => [i + 1, `High-grade Grail ${g}`, `${['Perception', 'Memory', 'Willpower', 'Intelligence', 'Charisma'][i]} Modifier +4`, `Radar Strength +${2 * (i + 1)} %`, 'Set bonus ×1.15'] as const),
  [6, 'High-grade Grail Omega', 'Set bonus ×2'],
  ...['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'].map((g, i) => [i + 1, `Mid-grade Crystal ${g}`, `${['Perception', 'Memory', 'Willpower', 'Intelligence', 'Charisma'][i]} Modifier +3`, `Shield Boost Bonus +${['2.01', '4.03', '6.04', '8.05', '10.07'][i]} %`, 'Crystal Set Bonus ×1.1'] as const),
  [6, 'Mid-grade Crystal Omega', 'Crystal Set Bonus ×1.25'],
  ...['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Omega'].map((g, i) => [i + 1, `Mid-grade Snake ${g}`] as const),
  [7, "Zainou 'Gnome' Shield Management SM-702", 'Shield Capacity Bonus +2 %'], [8, "Inherent Implants 'Squire' Capacitor Management EM-802", 'Capacitor Modifier +2 %'],
  [9, "Zainou 'Gnome' Shield Operation SP-904", 'Recharge Rate Bonus \u22124 %'], [10, "Zainou 'Deadeye' Rapid Launch RL-1002", 'Rate Of Fire Bonus \u22122 %'],
];
const IMPLANT_LINES: string[] = [
  ...IMPLANT_ROWS.flatMap(([n, name, ...bonuses]) => [`Slot ${n}${name}`, `Slot ${n}${name}${bonuses.join('')}`, ...bonuses]),
  'Perception Modifier +3', 'Memory Modifier +3', 'Willpower Modifier +3', 'Intelligence Modifier +3', 'Charisma Modifier +3', 'Radar Strength +33.58 %', 'Shield Boost Bonus +33.83 %',
  'Shield Boost Bonus +3.66 %', 'Shield Boost Bonus +4.58 %', 'Shield Boost Bonus +8.18 %', 'Velocity Modifier +16.02 %', 'Velocity Modifier +2.52 %', 'Smuggling Chance Bonus +0.06 %', 'Smuggling Chance Bonus +0.14 %',
  'Max velocity +12.5 m/s',   // a row of "With this fit": fm.imp.fit.row filled with the rail's label and a signed figure
];
/** Names the boards draw as data in a placeholder: characters, hulls, fits, sources and skills of the fixtures. Anything else in a placeholder is not data and the template does not claim the line. */
const DATA_NAMES = new Set(['Vela Nyx', 'Orsa Kell', 'Gila', 'Vexor', 'Shield Gila v3', 'Kestrel Works doctrines', 'Northwind Compact SRP', 'Advanced Weapon Upgrades', 'Capacitor Management',
  // the implant sets board: invented clone, set and implant names
  'Abyss clone', 'Abyss tank', 'Mid-grade Harvest', 'Mid-grade Crystal', 'Mid-grade Crystal Alpha', 'High-grade Amulet', 'Speed', 'Implant set 3', 'Mid-grade Snake', ...IMPLANT_LINES]);
/**
 * A template is a pattern of literal parts and placeholders. It claims a line only when each capture is data (a figure, a name of the fixtures, a string of strings.ts, or a " · " list of these),
 * or when the literal part is longer than all the captures together: "{i} of {k}" claims "3 of 12", never "Blue of Red"; "In {path}" never claims a whole other sentence that starts with "In ".
 */
const templates = Object.values(strings).filter((v) => v.replace(/\{[^}]*\}/g, '').trim() !== '').map((v) => {      // a value of placeholders only (or empty) would claim every line
  const parts = v.split(/(\{[^}]*\})/);
  const literal = parts.filter((p) => !p.startsWith('{')).join('').length;
  return { re: new RegExp(`^(.*?)${parts.map((p) => (p.startsWith('{') ? '(.+?)' : esc(p))).join('')}$`, 's'), literal };   // group 1: what the board draws before it, itself data or another string
});
const isData = (c: string, depth = 0): boolean => DATA_SHAPE.test(c) || DATA_NAMES.has(c) || known.has(norm(c))
  || (depth < 2 && (/ · |; /.test(c) ? c.split(/ · |; /).every((p) => isData(p, depth + 1)) : isS(c, depth + 1)));
/** The text is an S value, or an S value with its placeholders filled by data. */
function isS(x: string, depth = 0): boolean {
  return known.has(norm(x)) || templates.some(({ re, literal }) => {
    const m = re.exec(x);
    if (m === null) return false;
    const head = m[1]!.trim(); const caps = m.slice(2);
    if (head !== '' && !(depth < 2 && (isData(head, depth + 1) || isS(head, depth + 1)))) return false;
    return caps.every((c) => isData(c, depth)) || literal > caps.join('').length;
  });
}
const ids = (...parts: string[]): string => parts.map((p) => (p.startsWith('fm.') ? strings[p] : p)).join('');

/** Lines the board draws as one line from several S values (a keys line, a hint with keys): the board text and the ids it is made of. */
const COMPOSED: Record<string, string> = {
  '↑ ↓ move · → opens a folder · Enter moves · Esc closes': ids('↑ ↓', 'fm.mn.5.keys.move', '→', 'fm.mn.5.keys.open', 'fm.mn.5.key.enter', 'fm.mn.5.keys.enter', 'Esc', 'fm.mn.5.keys.esc'),
  '↑ ↓ move · Enter starts the fit · Esc closes': ids('↑ ↓', 'fm.mn.10.keys.move', 'fm.mn.5.key.enter', 'fm.mn.10.keys.enter', 'Esc', 'fm.mn.10.keys.esc'),
  'Enter adds Backspace removes the last one': ids('fm.mn.5.key.enter', 'fm.mn.6.hint.adds', 'fm.mn.6.key.backspace', 'fm.mn.6.hint.removes'),
  'The same design is also in these places. Enter selects the row.': ids('fm.mn.8.hint', 'fm.mn.5.key.enter', 'fm.mn.8.sel'),
  '≈ {isk} ISK': ids('fm.pr.value', ' ', 'fm.pr.unit'),
  // the preview line of the damage pattern picker: the "Applied" / "Preview" template with the split template filled in
  'Applied: EM 40 · TH 30 · KI 20 · EX 10': strings['fm.rail.dp.applied']!.replace('{split}', strings['fm.rail.dp.split']!.replace('{em}', '40').replace('{th}', '30').replace('{ki}', '20').replace('{ex}', '10')),
  'Preview, not applied: EM 36 · TH 27 · KI 18 · EX 18': strings['fm.rail.dp.draft']!.replace('{split}', strings['fm.rail.dp.split']!.replace('{em}', '36').replace('{th}', '27').replace('{ki}', '18').replace('{ex}', '18')),
};
/** Named exceptions: not plugin text. Each says why. */
const EXEMPT: Record<string, string> = {
  // board chrome and examples in notes
  'warnings.go': 'a file name in a note', 'title': 'an attribute name in a note', 'fmtIsk': 'a helper name', 'fmtIskFull': 'a helper name', '_meta': 'a field name',
  '≈ 412.6 M ISK': 'an example of the value', '≈ 412.6 M': 'an example of the value', '−23.4 M': 'an example of a delta', '412,600,000 ISK': 'the full value, built by fmtIskFull', '−23,400,000 ISK': 'the full value of a delta',
  'Estimate from market data': 'the spec 12 wording without its full stop, quoted in a note', '**Estimated value (ESI average prices): ...**': 'the answer of the data API, quoted in a note',
  '{root} › {owner or collection}': 'the place line of MN-8: data, built by alsoin.ts', 'Engine: ready': 'the status line example of MN-13', 'en': 'the page language', 'utf-8': 'the charset',
  'viewport': 'a meta name', 'width=device-width, initial-scale=1': 'a meta value',
  'Limited by: powergrid short by 17 MW.': 'the retired line SW-10 names as replaced',
  'From: Northwind Compact SRP · 20,388 fits · every hull Vela Nyx can fly · 26,400 pairs': 'a sample line of the SV-12 frame, drawn by hand: the lowercase "every hull ... can fly" is the board\'s own wording of the pair count',
  // the implant sets board: captions and notes the dialog reading takes in, and chrome of the frames around the views
  'IS-4 jump clone list, IS-7 to IS-10 read states': 'a frame caption', 'IS-5 reading clones not granted, IS-6 declined': 'a frame caption',
  'Reading jump clones is a third optional permission (esi-clones.read_clones.v1), switched separately from skills and implants. Without it the clone list is not offered, and everything else in the menu works. The Allow button runs the permission request inside the click. A yes restarts the page, so the page-memory choice is lost.': 'a board note',
  "The list is read when the Implants menu opens a pilot's clone list (not when the strip opens). Rows show a clone's name, or \"Jump clone {k}\" when it has none, and its implant count. Locations are never read or shown. The first row is the pilot's active clone.": 'a board note',
  'Compare 0': 'the top bar of the frame (existing view)', 'Compare all': 'the strip button (existing view)', 'Import': 'the top bar of the frame (existing view)', 'Skills': 'the top bar of the frame (existing view)',
  'Skills: All skills V': 'the Skills button of the frame (existing view)', 'Skills: Vela Nyx · as of 14:02': 'the Skills button of the frame (existing view)', 'What if…': 'the editor button of the frame (existing view)',
  '☰ Library': 'the drawer button of the narrow frame (existing view)', 'All skills 0': 'a Skills label (existing view)', 'All skills V': 'a Skills label (existing view)', 'Close': 'the window or dialog close (existing)',
  'a11y': 'an id quoted in a note', 'new': 'a word of the note ("Names marked new")',
  ', with {implants}': 'the FA-3 addition; it stands inside fm.fa.3.line.imp (checked below)',
  '{grade} {family} · {n} implants · slots {a}–{b}': 'the set row: {name} of fm.imp.sets.row is the SDE name, which is the grade and the family',
  // sentences of the engine, shown word for word (cynod warnings.go)
  '{Name} is an Officer module. Officer modules cost far more than the other variants.': 'engine sentence',
  'The capacitor runs empty in {N} s. The original fit is stable.': 'engine sentence', 'The capacitor is stable at {N} %. The original fit is stable at {M} %.': 'engine sentence',
  'The capacitor runs empty in {N} s. The original fit runs empty in {M} s.': 'engine sentence', 'The original fit is stable only with {X}, which the pilot cannot use.': 'engine sentence',
  'The capacitor is not stable. The original fit is stable.': 'engine sentence',
  "Brokara's Modified Large Shield Extender is an Officer module. Officer modules cost far more than the other variants.": 'engine sentence',
  "Hakim's Modified Heavy Missile Launcher is an Officer module. Officer modules cost far more than the other variants.": 'engine sentence',
  'The capacitor is stable at 62 %. The original fit is stable at 71 %.': 'engine sentence', 'The capacitor runs empty in 140 s. The original fit is stable.': 'engine sentence',
  'The capacitor runs empty in 96 s. The original fit runs empty in 118 s.': 'engine sentence',
  'The capacitor is stable at 62 %. The original fit is stable at 71 %. The original fit is stable only with Navy Cap Booster 800, which the pilot cannot use.': 'engine sentence',
  // the disclosure button of My sets: the text and its aria-hidden arrow
  'Implants ▸': 'the My sets disclosure button with its arrow (the view draws the arrow aria-hidden)',
  'on 1 implant': 'the tail of fm.imp.sum.set.one, quoted alone in the screen reader section',
  // data drawn in the frames
  'Gila': 'a hull', 'Ishtar': 'a hull', 'Ishtar sentry': 'a fit name', 'Armor Ishtar HAM': 'a fit name', 'Shield Gila v3': 'a fit name', 'Shield Gila logi support': 'a fit name', 'Shield Gila skirmish': 'a fit name',
  'Vexor Navy Issue': 'a hull', 'Battlecruiser': 'a hull class chip (data)', 'Battleship': 'a hull class chip (data)', 'Cruiser': 'a hull class chip (data)',
  'Cap Recharger IImid 6': 'a module and its slot', 'Capacitor Power Relay IImid 6': 'a module and its slot', 'Compact Multispectrum Shield Hardenermid 3': 'a module and its slot',
  'Drone Damage Amplifier IIlow 1': 'a module and its slot', 'Drone Damage Amplifier Ilow 1': 'a module and its slot', 'Multispectrum Shield Hardener IImid 3': 'a module and its slot',
};
const DATA = /^[\d,.]+$/;                                              // a figure in a table cell
/** The Outcome cell of a report row: the outcome word, then the warning flags, one cell. */
const FLAGS = [strings['fm.sv.9.flag.capacitor'], strings['fm.sv.9.flag.officer']] as string[];       // the last flag first
const withoutFlags = (x: string): string => FLAGS.reduce((acc, f) => (acc.endsWith(` ${f}`) ? acc.slice(0, -f.length - 1) : acc), x);
const isFine = (x: string): boolean => DATA_NAMES.has(x) || isS(x.replace(/ ▾$/, ''))     // the arrow of a menu button is drawn by the view, aria-hidden
   || x in COMPOSED || x in EXEMPT || DATA.test(x) || (withoutFlags(x) !== x && isS(withoutFlags(x)));

const read = (name: string): string => readFileSync(join(DESIGN_DIR, name), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
const SOLVER = 'board-solver-2026-11-03.html';
const WARNINGS = 'board-solver-warnings-2026-11-09.html';
const PRICES = 'board-prices-2026-11-09.html';
const MENUS = 'board-library-menus-2026-11-04.html';
const IMPLANTS = 'board-implant-sets-2026-11-10.html';
const DAMAGE = 'board-damage-pattern-2026-11-28.html';

/** The <code> items of the "Texts." notes. */
function noteCodes(html: string): string[] {
  const out: string[] = [];
  for (const note of html.matchAll(/<div class="bd-note">([\s\S]*?)<\/div>/g)) {
    if (!/<b>Texts/.test(note[1]!)) continue;
    for (const c of note[1]!.matchAll(/<code>([\s\S]*?)<\/code>/g)) out.push(decode(c[1]!.replace(/<[^>]+>/g, '')));
  }
  return out;
}
/** The quoted lines of the "Exact texts" list of the addendum board. */
function exactTexts(html: string): string[] {
  const i = html.indexOf('Exact texts'); assert.ok(i > 0, 'the list is there');
  const j = html.indexOf('</', i);
  return [...decode(html.slice(i, j)).matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
}
/** The texts drawn in the dialogs of a board: buttons, legends, headings, paragraphs, labels, cells, list items; the board's tags and marks left out. */
function dialogTexts(html: string): string[] {
  const out = new Set<string>();
  for (const dlg of html.matchAll(/<div class="fm-dlg"[^>]*>([\s\S]*?)<\/footer><\/div>/g)) {
    const blk = dlg[1]!.replace(/<i\b[^>]*>[\s\S]*?<\/i>/g, '');
    for (const m of blk.matchAll(/<(button|legend|h2|p|label|th|li|td)\b[^>]*>([\s\S]*?)<\/\1>/g)) {
      if (/<(button|legend|h2|p|label|th|li|ul|table|div|td)\b/.test(m[2]!)) continue;
      const t = decode(m[2]!.replace(/<[^>]+>/g, '')).trim();
      if (t !== '') out.add(t);
    }
  }
  return [...out].sort();
}

/**
 * The texts the implant sets board draws in its states, outside the dialogs: messages (fm-msg paragraphs), menu entries, headings and notes, hints, errors and buttons, and the
 * "Implants: {label}" lines. Notes, captions and the board's own tags are cut away first. Each item is its own text up to the first child element.
 */
function stateTexts(html: string): string[] {
  const body = html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<div class="bd-note">[\s\S]*?<\/div>/g, '').replace(/<small>[\s\S]*?<\/small>/g, '').replace(/<i\b[^>]*>[\s\S]*?<\/i>/g, '');
  const out = new Set<string>();
  const add = (raw: string): void => { const t = decode(raw.split('<')[0]!).trim(); if (t !== '') out.add(t); };
  for (const m of body.matchAll(/<(?:div|p|span|button)\b[^>]*class="[^"]*\b(?:fm-menu-note|fm-menu-h|fm-hint|fm-err|fm-mi|fm-btn)\b[^"]*"[^>]*>([\s\S]*?)<\/(?:div|p|span|button)>/g)) {
    const inner = m[1]!;
    add(inner.startsWith('<span') ? inner.replace(/^<span[^>]*>/, '') : inner);
  }
  for (const m of body.matchAll(/<div class="fm-msg"[^>]*><p>([\s\S]*?)<\/p>/g)) add(m[1]!);
  for (const m of body.matchAll(/<p class="fm-impline"><span[^>]*>([^<]*)<\/span>/g)) add(m[1]!);
  return [...out].sort();
}

/** The texts of the damage pattern picker board: the menu heading and notes, the tabs, the items, the field labels, the sum, the error and the preview line (the board's tags and marks cut away). */
function pickerTexts(html: string): string[] {
  const body = html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<div class="bd-note">[\s\S]*?<\/div>/g, '').replace(/<small>[\s\S]*?<\/small>/g, '');
  const out = new Set<string>();
  const add = (raw: string): void => { const t = decode(raw.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim(); if (t !== '') out.add(t); };
  for (const m of body.matchAll(/<(?:div|p|span|button|label|b)\b[^>]*class="[^"]*\b(?:fm-menu-note|fm-menu-h|fm-mi|fm-dp-tab|fm-dp-err|fm-dp-pvt)\b[^"]*"[^>]*>([\s\S]*?)<\/(?:div|p|span|button|label|b)>/g)) add(m[1]!.replace(/^<span[^>]*>/, ''));
  for (const m of body.matchAll(/<label class="fm-dp-f"[^>]*><span>([^<]*)<\/span>/g)) add(m[1]!);
  return [...out].sort();
}

/** The quoted texts of the "Screen reader texts" section of the implant sets board (accessible names and live regions); the <code> items (roles, attributes) are left out. */
function a11yTexts(html: string): string[] {
  const i = html.indexOf('id="a11y"'); assert.ok(i > 0, 'the section is there');
  const sec = decode(html.slice(i).replace(/<script[\s\S]*$/, '').replace(/<code>[\s\S]*?<\/code>/g, '').replace(/<[^>]+>/g, ' '));
  return [...new Set([...sec.matchAll(/"([^"]+)"/g)].map((m) => m[1]!))].sort();
}

const lists: Array<[string, string, string[]]> = [
  [MENUS, 'the Exact texts list', exactTexts(read(MENUS))],
  [WARNINGS, 'the Texts notes', noteCodes(read(WARNINGS))],
  [PRICES, 'the Texts notes', noteCodes(read(PRICES))],
  [SOLVER, 'the dialogs', dialogTexts(read(SOLVER))],
  [WARNINGS, 'the dialogs', dialogTexts(read(WARNINGS))],
  [IMPLANTS, 'the dialogs', dialogTexts(read(IMPLANTS))],
  [IMPLANTS, 'the quoted texts of the screen reader section', a11yTexts(read(IMPLANTS))],
  [IMPLANTS, 'the states (messages, menus, buttons, lines)', stateTexts(read(IMPLANTS))],
  [DAMAGE, 'the picker (menu heading, notes, items, tabs, fields, sum, error, preview line)', pickerTexts(read(DAMAGE))],
];

for (const [file, what, texts] of lists) {
  test(`L8: ${file}, ${what}: every text is a strings.ts value, a composed line of them, or a named exception`, () => {
    assert.ok(texts.length >= 5, `${what} of ${file} was read (${texts.length} items)`);
    const bad = texts.filter((x) => !isFine(x));
    assert.deepEqual(bad, [], `board text without a string: ${bad.map((x) => JSON.stringify(x)).join(', ')}`);
  });
}

test('L8: the FA-3 addition of the implant sets board is inside the rail line, and the set row is the board row with {name} for {grade} {family}', () => {
  assert.ok(strings['fm.fa.3.line.imp']!.includes(', with {implants}, and every fit'));
  assert.equal(strings['fm.fa.3.line.imp'], strings['fm.fa.3.line']!.replace('{label},', '{label}, with {implants},'));
  assert.equal(strings['fm.imp.sets.row']!.replace('{name}', '{grade} {family}'), '{grade} {family} · {n} implants · slots {a}–{b}');
});

test('L8: a composed line equals its parts joined, and a part exists', () => {
  for (const [line, joined] of Object.entries(COMPOSED)) {
    assert.equal(norm(joined), norm(line), line);
    assert.doesNotMatch(joined, /undefined/, line);
  }
});

test('L8: the texts the P11 tasks named are on the boards exactly as strings.ts has them', () => {
  const menus = read(MENUS); const warn = read(WARNINGS); const solver = read(SOLVER);
  assert.ok(decode(menus).includes(`"${strings['fm.mn.2.attribution']}"`), 'MN-2 attribution reason');
  assert.ok(decode(menus).includes(`"${strings['fm.mn.2.move']}"`) || decode(menus).includes(strings['fm.mn.2.move']!), 'MN-2 move reason');
  assert.ok(decode(warn).includes(ids('ΔDPS and ΔEHP compare each result with the fit ', 'as flown', '.')), 'SV-9 note, as flown');
  assert.equal(strings['fm.sv.9.note'], 'ΔDPS and ΔEHP compare each result with the fit {baseline}.');
  assert.ok(decode(solver).includes('Limited by powergrid.'), 'SV-5 on the first solver board');
  assert.ok(!decode(solver).includes('Limited by: powergrid'), 'the retired line is gone from the first solver board');
});

// The matcher itself: a template claims a line only for data, or when its literal part dominates. These lines were claimed by the placeholders alone before.
test('a placeholder template does not claim any line that contains its words (the matcher can fail)', () => {
  for (const x of ['Blue of Red', 'Every cat is faster than 3 s late', 'In the middle of the road to nowhere special', 'by some person who is not named here', 'Fix the world and everything', '7 of']) {
    assert.equal(isS(x), false, x);
  }
  for (const x of ['3 of 12', 'Fix for Vela Nyx', '5 s', '40 %', 'In Kestrel Works doctrines']) assert.equal(isS(x), true, x);
});

// ---- the ask dock board: the texts drawn in the proposals dock -------------------------------------------------------------------------------------
const L7_B1 = 'board-l7-ask-dock-2026-11-11.html';
/** The text of each element drawn inside the dock panes of the board (notes, captions and the board's own tags cut away), and the texts outside them for the ask bar. */
function b1(html: string): { dock: string[]; all: string[] } {
  const body = html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<div class="bd-note">[\s\S]*?<\/div>/g, '').replace(/<small>[\s\S]*?<\/small>/g, '').replace(/<i\b[^>]*>[\s\S]*?<\/i>/g, '');
  const texts = (h: string): string[] => [...new Set([...h.matchAll(/<(\w+)\b[^>]*>([^<]+)/g)].map((m) => decode(m[2]!).trim()).filter((x) => x !== ''))].sort();
  const docks = [...body.matchAll(/<aside\b[^>]*fm-dock[^>]*>([\s\S]*?)<\/aside>/g)].map((m) => m[1]!);
  return { dock: texts(docks.join('\n')), all: texts(body) };
}
/** Model text the board draws as a sample (card titles, notes, answers, the request): untrusted data in the product, never a string. */
const B1_MODEL: Record<string, string> = {
  'Shield Gila skirmish for Orsa Kell': 'a card title (model text)', 'Shield Gila skirmish on a Rattlesnake for Orsa Kell': 'a card title (model text)', 'Shield Gila v3 for Orsa Kell': 'a card title (model text)',
  'Swapped one hardener for a compact one and the booster amplifier for a CPU-light version.': 'a card note (model text)',
  'Both fits are over CPU for Orsa Kell because CPU Management is at IV. With it at V, Shield Gila v3 fits as it is; Shield Gila skirmish still needs one change.': 'an answer (model text)',
  "Asked 14:20: 'Refit these for Orsa Kell, she lacks CPU. Keep the tank if you can, and tell me which skill to train first.'": 'fm.dk.14.text with a sample request (the user\'s own text)',
  "Asked 14:20: 'Refit these for Orsa Kell, she lacks CPU. Keep the tank if you can, and tell me…'": 'fm.dk.14.text with the request cut at 80 characters',
  '×': 'the glyph of Close (aria-hidden)', '⌖': 'the glyph of Keep open (aria-hidden)',
};
/** NAMED PENDING SET: empty since the ask bar and its states their `fm.aq.*` strings. The test below keeps it honest: nothing pending may have a string. */
const ASK_PENDING_T16: ReadonlySet<string> = new Set([]);
/** The texts of the ask bar the board draws that are AI Chat's own (data in the product, not a string of Fit manager): a step line. */
const B1_ASK_DATA: Record<string, string> = { 'Checking 2 fits': 'AI Chat\'s step line (quoted data, board B3)' };
const ownString = (prefix: string, text: string): boolean => Object.entries(strings).some(([k, v]) => k.startsWith(prefix) && v === text);

test('L7 B1: every text drawn in the dock is a strings.ts value, a composed line of them, or model text named as such', () => {
  const { dock } = b1(read(L7_B1));
  assert.ok(dock.length >= 25, `the dock panes of the board were read (${dock.length} items)`);
  const bad = dock.filter((x) => !(isFine(x) || x in B1_MODEL));
  assert.deepEqual(bad, [], `dock text without a string: ${bad.map((x) => JSON.stringify(x)).join(', ')}`);
});
test('L7 B1: every text of the ask bar the board draws is an fm.aq.* or fm.dk.* string value, a composed line of them, or AI Chat\'s step (T16)', () => {
  const { all } = b1(read(L7_B1));
  const askTexts = ['Ask about these fits', 'Ask', 'Ask without them', 'Go on without an answer', 'Reply', 'Show in dock', 'AI Chat asks:', 'Checking 2 fits', 'Done: 2 proposals in the dock.',
    "To answer, AI Chat needs Orsa Kell's skills, implants and fittings. What it uses goes to your AI provider.",
    'To answer, AI Chat needs the skills, implants and fittings of Vela Nyx and Orsa Kell. What it uses goes to your AI provider.'];
  for (const x of askTexts) {
    assert.ok(all.includes(x), `"${x}" is drawn on the board`);
    assert.ok(x in B1_ASK_DATA || ownString('fm.aq.', x) || isFine(x), `"${x}" has an fm.aq.* string`);
  }
  assert.equal(strings['fm.aq.4.many']!.replace('{names}', 'Vela Nyx and Orsa Kell'), askTexts[10]);
  assert.equal(strings['fm.aq.4.one']!.replace('{name}', 'Orsa Kell'), askTexts[9]);
  assert.equal(strings['fm.aq.10.other']!.replace('{k}', '2'), askTexts[8]);
});
test('L7 B1: the pending set holds only texts the board draws, and only texts that have no ask string yet (empty since T16)', () => {
  const { all } = b1(read(L7_B1));
  for (const x of ASK_PENDING_T16) { assert.ok(all.includes(x), `T16: "${x}" is drawn on the board`); assert.equal(ownString('fm.aq.', x), false, `T16: "${x}" has a fm.aq.* string now: remove it from ASK_PENDING_T16`); }
});
test('L7 B1: the composed DK-3 figures line "{k} changes · DPS a → b (d) · EHP x → y (e) · Fits" is fm.dk.3.n with data in its places, and a changed line is not claimed', () => {
  const { dock } = b1(read(L7_B1));
  const lines = dock.filter((x) => /^\d+ changes? · DPS /.test(x));
  assert.ok(lines.length >= 2, lines.join(' | '));
  for (const l of lines) assert.equal(isS(l), true, l);
  for (const l of [lines[0]!.replace('DPS', 'Damage'), lines[0]!.replace(' → ', ' to '), lines[0]!.replace(' · Fits', ''), lines[0]!.replace('EHP', 'Tank')]) assert.equal(isFine(l), false, l);
});
