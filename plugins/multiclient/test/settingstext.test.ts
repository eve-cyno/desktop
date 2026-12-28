// The settings view's wording and its mapping from results to lines (pure; the DOM is checked in the host test mode).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { HotkeyResult } from '@eve-cyno/plugin-api';
import { defaultProfile } from '../src/logic/profile.js';
import { LOOK_COPY, STATUS_COPY, APP_NOTE, UNDO_NOTE, backupLine, chordIndexOf, hotkeyLines, labelAnchorOf, NOFILES, profileLine, statusNumber, undoRowText, regionFault, regionFitText, regionsLimit, regionDocked, nameList, selectionText, REGIONS_COPY } from '../src/logic/settingstext.js';
import { KEYS } from './fixtures.js';
import { LIMITS } from '../src/logic/limits.js';

const ok = (id: string, chord: string, extra: Partial<HotkeyResult> = {}): HotkeyResult => ({ id, chord, ok: true, path: 'x11', ...extra });
const opt = { overflow: [] as string[], pending: false, failedWith: null as string | null, linux: true };
const mk = () => {
  const p = defaultProfile('p1', 'Main');
  p.groups = [{ id: 'g1', name: 'Miners', members: [], forward: ['Shift+X'], backward: ['Shift+Z'], includeLogin: false }];
  p.bindings.activate = { [KEYS[0]]: ['F1'] };
  p.bindings.minimizeAll = ['F10'];
  return p;
};
const names = { [KEYS[0]]: 'Mira Solen' };

test('a binding that works has no line', () => {
  const p = mk();
  assert.deepEqual(hotkeyLines(p, names, [ok('g0.f0', 'Shift+X'), ok('g0.b0', 'Shift+Z'), ok(`act.${KEYS[0]}`, 'F1'), ok('minall.0', 'F10')], opt), []);
});

test('every refusal reason is a line keyed by the binding id, with the label and the chord', () => {
  const p = mk();
  const res: HotkeyResult[] = [
    { id: 'g0.f0', chord: 'Shift+X', ok: false, reason: 'taken' }, { id: 'g0.b0', chord: 'Shift+Z', ok: false, reason: 'os_refused' },
    { id: `act.${KEYS[0]}`, chord: 'F1', ok: false, reason: 'unsupported' }, { id: 'minall.0', chord: 'F10', ok: false, reason: 'invalid' },
  ];
  const lines = hotkeyLines(p, names, res, opt);
  assert.deepEqual(lines.map((l) => [l.bid, l.state]), [['g0.f0', 'taken'], ['g0.b0', 'os_refused'], [`act.${KEYS[0]}`, 'unsupported'], ['minall.0', 'invalid']]);
  assert.equal(lines[0].label, 'Miners next');
  assert.equal(lines[0].chord, 'Shift+X');
  assert.equal(lines[2].label, 'Mira Solen activate');
  assert.equal(lines[0].text, 'Another plugin already uses this key combination.');
  assert.equal(lines[0].icon, 'bad');
});

test('the lines follow the id, not the position: results in another order land on the right binding', () => {
  const p = mk();
  const res: HotkeyResult[] = [ok('minall.0', 'F10'), { id: 'g0.b0', chord: 'Shift+Z', ok: false, reason: 'taken' }, ok(`act.${KEYS[0]}`, 'F1'), ok('g0.f0', 'Shift+X')];
  assert.deepEqual(hotkeyLines(p, names, res, opt).map((l) => [l.bid, l.state]), [['g0.b0', 'taken']]);
});

test('portal: registered but not assigned is a warning; assigned is fine', () => {
  const p = mk();
  const lines = hotkeyLines(p, names, [ok('g0.f0', 'Shift+X', { path: 'portal', assigned: false }), ok('g0.b0', 'Shift+Z', { path: 'portal', assigned: true })], opt);
  assert.deepEqual(lines.map((l) => [l.bid, l.state, l.icon]), [['g0.f0', 'portal', 'warn']]);
});

test('F13 to F24 on Linux warn, also when the key is registered; not on Windows', () => {
  const p = mk();
  p.bindings.minimizeAll = ['F14'];
  assert.deepEqual(hotkeyLines(p, names, [ok('minall.0', 'F14')], opt).map((l) => l.state), ['f13']);
  assert.deepEqual(hotkeyLines(p, names, [ok('minall.0', 'F14', { path: 'win32' })], { ...opt, linux: false }), []);
});

test('Shift with a numpad key warns about Windows', () => {
  const p = mk();
  p.groups[0].backward = ['Shift+Num1'];
  assert.deepEqual(hotkeyLines(p, names, [ok('g0.b0', 'Shift+Num1')], opt).map((l) => [l.bid, l.state]), [['g0.b0', 'winnum']]);
});

test('the same chord on two actions: the later one is a dup line, the first one is not', () => {
  const p = mk();
  p.bindings.minimizeAll = ['Shift+X'];
  const lines = hotkeyLines(p, names, [ok('g0.f0', 'Shift+X'), ok('g0.b0', 'Shift+Z'), ok(`act.${KEYS[0]}`, 'F1')], opt);
  assert.deepEqual(lines.map((l) => [l.bid, l.state]), [['minall.0', 'dup']]);
});

test('ids over the 64 limit get the over64 line', () => {
  const p = mk();
  assert.deepEqual(hotkeyLines(p, names, [], { ...opt, overflow: ['minall.0'] }).map((l) => [l.bid, l.state, l.icon]), [['minall.0', 'over64', 'bad']]);
});

test('pending: a binding without a result while the host works shows the waiting line; none when there is a result', () => {
  const p = mk();
  const lines = hotkeyLines(p, names, [ok('g0.f0', 'Shift+X')], { ...opt, pending: true });
  assert.deepEqual(lines.map((l) => [l.bid, l.state, l.icon]), [['g0.b0', 'pending', 'info'], [`act.${KEYS[0]}`, 'pending', 'info'], ['minall.0', 'pending', 'info']]);
});

test('a stored chord that is not valid is an invalid line without a chord in the title', () => {
  const p = mk();
  p.bindings.minimizeAll = ['Super+Q'];
  const lines = hotkeyLines(p, names, [], opt);
  assert.deepEqual(lines.map((l) => [l.bid, l.state, l.chord]), [['minall.0', 'invalid', '']]);
});

test('a whole call that failed shows the system refusal on every binding', () => {
  const p = mk();
  assert.deepEqual(hotkeyLines(p, names, [], { ...opt, failedWith: 'unavailable' }).map((l) => l.state), ['os_refused', 'os_refused', 'os_refused', 'os_refused']);
});

test('a whole register given up on rate_limited is the busy line, never the system refusal; the busy state is on the board', () => {
  const p = mk();
  const lines = hotkeyLines(p, names, [], { ...opt, failedWith: 'rate_limited' });
  assert.ok(lines.length > 0);
  assert.ok(lines.every((l) => (l.state as string) === 'busy' && l.icon === 'warn'), JSON.stringify(lines.map((l) => l.state)));
  assert.match(lines[0].text, /too busy/);
  assert.doesNotMatch(lines[0].text, /system refused/i);
  // a register that is being asked again is a running register: the waiting line, not a failure
  assert.ok(hotkeyLines(p, names, [], { ...opt, pending: true }).every((l) => l.state === 'pending'));
});

test('M2: the export line names layouts cut by the 65-per-profile limit apart from the 1 MiB cut', () => {
  assert.equal(backupLine({ op: 'export', ok: { omitted: { profiles: 0, layouts: 0, capped: 0 } } }).sub, 'The file lists character names.');
  assert.equal(backupLine({ op: 'export', ok: { omitted: { profiles: 0, layouts: 0, capped: 6 } } }).sub,
    'The file lists character names. 6 layouts over the limit of 65 per profile were left out.');
  assert.equal(backupLine({ op: 'export', ok: { omitted: { profiles: 1, layouts: 3, capped: 1 } } }).sub,
    'The file lists character names. Left out to stay under 1 MiB: 1 profile, 3 layouts. 1 layout over the limit of 65 per profile was left out.');
});

test('a character with no remembered name is labelled, never blank', () => {
  const p = mk();
  const lines = hotkeyLines(p, {}, [{ id: `act.${KEYS[0]}`, chord: 'F1', ok: false, reason: 'taken' }], opt);
  assert.equal(lines[0].label, 'Unknown character activate');
});

test('backup lines: importDoc codes, files codes, full, ok with counts and the omitted sub-line', () => {
  assert.equal(backupLine({ op: 'import', code: 'newer_version' }).text, 'That file was written by a newer version of this plugin. Update the plugin and try again.');
  assert.equal(backupLine({ op: 'import', code: 'newer_version' }).sub, 'Nothing was changed.');
  assert.equal(backupLine({ op: 'import', code: 'too_large' }).text, 'That file is larger than 1 MiB, so it cannot be a layout file.');
  assert.equal(backupLine({ op: 'import', code: 'full', have: 16 }).text, 'You have 16 of 16 profiles. Delete one to import.');
  assert.equal(backupLine({ op: 'import', code: 'rate_limited' }).state, 'busy');
  assert.equal(backupLine({ op: 'export', code: 'not_permitted' }).state, 'busy');
  assert.equal(backupLine({ op: 'export', code: 'unavailable' }).text, 'The file could not be written. Nothing was saved.');
  assert.equal(backupLine({ op: 'import', code: 'unavailable' }).text, 'That file could not be read as text.');
  assert.equal(backupLine({ op: 'import', code: 'something_else' }).state, 'err'); // an unknown code is still an error line
  const imp = backupLine({ op: 'import', ok: { profiles: 2, layouts: 12, remapped: 3, dropped: 4 } });
  assert.equal(imp.text, 'Imported 2 profiles with 12 layouts.');
  assert.equal(imp.sub, '3 characters matched by name. 4 entries were left out (no matching character, invalid, or over a limit).');
  assert.equal(backupLine({ op: 'import', ok: { profiles: 1, layouts: 1, remapped: 0, dropped: 0 } }).text, 'Imported 1 profile with 1 layout.');
  assert.equal(backupLine({ op: 'import', ok: { profiles: 1, layouts: 1, remapped: 0, dropped: 0 } }).sub, '');
  assert.equal(backupLine({ op: 'export', ok: { omitted: { profiles: 0, layouts: 0 } } }).sub, 'The file lists character names.');
  assert.equal(backupLine({ op: 'export', ok: { omitted: { profiles: 1, layouts: 3 } } }).sub, 'The file lists character names. Left out to stay under 1 MiB: 1 profile, 3 layouts.');
});

test('profile lines', () => {
  assert.equal(profileLine('last').text, 'A profile is always kept, so the last one cannot be deleted.');
  assert.equal(profileLine('name_empty').text, 'Enter a name.');
  assert.equal(profileLine('name_dup').text, 'Another profile already has this name.');
  assert.equal(profileLine('newer').text, 'This profile was saved by a newer version of the plugin. It is left unchanged and cannot be edited here.');
  assert.equal(profileLine('save_failed').icon, 'bad');
  assert.equal(profileLine('invalid').state, 'invalid');
});

test('label anchor: stored l/c/r show as bl/b/br', () => {
  assert.equal(labelAnchorOf('l'), 'bl');
  assert.equal(labelAnchorOf('c'), 'b');
  assert.equal(labelAnchorOf('r'), 'br');
  assert.equal(labelAnchorOf('tr'), 'tr');
});

test('fix round 1: an unknown refusal reason shows the system refusal; save and read-only import lines; unreadable profiles named in the export line', () => {
  const p = mk();
  const lines = hotkeyLines(p, names, [{ id: 'g0.f0', chord: 'Shift+X', ok: false, reason: 'weird' as never }, ok('g0.b0', 'Shift+Z')], opt);
  assert.deepEqual(lines.map((l) => l.state), ['os_refused']);
  assert.equal(backupLine({ op: 'import', code: 'save_failed' }).text, 'Your profiles could not be saved.');
  assert.equal(backupLine({ op: 'import', code: 'readonly' }).text, 'The stored profile is read-only, so nothing was imported.');
  assert.equal(backupLine({ op: 'export', ok: { omitted: { profiles: 0, layouts: 0 }, left: 2 } }).sub, 'The file lists character names. 2 profiles that are unreadable or from a newer version were left out.');
});

test('the shipped texts name the real path and the real way to give file access', () => {
  assert.equal(backupLine({ op: 'import', code: 'x' }).state, 'err');
  assert.equal(NOFILES.text, 'File access was not granted to this plugin.');
  assert.equal(NOFILES.sub, 'Reinstall or update the plugin and allow file access when asked.');
  assert.equal(APP_NOTE, ' Change in Settings → Plugins → Multi-client.');
});

test('a chord is found by its binding id among the ids of its own field (g0.f1 is the second Next chord, g0.b1 the second Previous)', () => {
  assert.equal(chordIndexOf(['g0.f0', 'g0.f1'], 'g0.f1'), 1);
  assert.equal(chordIndexOf(['g0.b0', 'g0.b1', 'g0.b2'], 'g0.b1'), 1);
  assert.equal(chordIndexOf(['g2.f0', 'g2.f1'], 'g2.f0'), 0);
  assert.equal(chordIndexOf([`act.${KEYS[0]}`, `act.${KEYS[0]}.1`, `act.${KEYS[0]}.2`], `act.${KEYS[0]}.2`), 2);
  assert.equal(chordIndexOf(['g0.f0'], 'nope'), -1);
});

test('statusNumber: the hold fields take the limits of their status (Tackled 10 to 600, Under attack 0 to 600) and name the board line', () => {
  assert.deepEqual(statusNumber('hold-tackled', '30'), { ok: true, value: 30 });
  assert.deepEqual(statusNumber('hold-tackled', '5'), { ok: false, label: 'Tackled hold', shown: '5', text: 'Enter a number from 10 to 600.' });
  assert.deepEqual(statusNumber('hold-attack', '0'), { ok: true, value: 0 });
  assert.deepEqual(statusNumber('hold-attack', '600.4'), { ok: true, value: 600 });
  assert.deepEqual(statusNumber('hold-jammed', '19'), { ok: false, label: 'Jammed hold', shown: '19', text: 'Enter a number from 20 to 600.' });
  assert.deepEqual(statusNumber('hold-repaired', ''), { ok: false, label: 'Being repaired hold', shown: '', text: 'Enter a number from 0 to 600.' });
  assert.equal(statusNumber('hold-miningStalled', '601').ok, false);
});

test('statusNumber: a whole number in range (a fraction is rounded) or the board line', () => {
  assert.deepEqual(statusNumber('thot', '50'), { ok: true, value: 50 });
  assert.deepEqual(statusNumber('thot', ' 10 '), { ok: true, value: 10 });
  assert.deepEqual(statusNumber('thot', '2000'), { ok: true, value: 2000 });
  assert.deepEqual(statusNumber('tolerance', '40.4'), { ok: true, value: 40 });
  assert.deepEqual(statusNumber('tolerance', '100'), { ok: true, value: 100 });
  assert.deepEqual(statusNumber('thot', '5'), { ok: false, label: 'Under attack threshold', shown: '5', text: 'Enter a number from 10 to 2000.' });
  assert.deepEqual(statusNumber('tolerance', '150'), { ok: false, label: 'Mining stall tolerance', shown: '150', text: 'Enter a number from 10 to 100.' });
  for (const bad of ['', '  ', 'abc', '1e9', '-1', 'Infinity', '9.4']) assert.equal(statusNumber('thot', bad).ok, false, bad);
  const long = statusNumber('thot', '123456789012345678');
  assert.equal(long.ok === false && long.shown, '123456789012…');
});

test('the Status look wording is the 2026-11-03 board\'s, and the label help names the looks', () => {
  assert.equal(LOOK_COPY.label, 'Status look');
  assert.equal(LOOK_COPY.sub, 'How a thumbnail shows its client’s status. Saved with this profile.');
  assert.equal(LOOK_COPY.subOff, ' Show statuses is off, so no look is drawn; the choice is kept.');
  assert.deepEqual(Object.keys(LOOK_COPY.options), ['chip', 'strip', 'badges']);
  assert.deepEqual(Object.values(LOOK_COPY.options).map((o) => o.title), ['Chip', 'Strip', 'Badges']);
  assert.equal(LOOK_COPY.options.badges.desc, 'Badges in the corners of the picture, on a layer that clicks pass through. The badges show only while the client has a status.');
  assert.equal(LOOK_COPY.note, 'While Show status frame is on, every look keeps the coloured border (dashed red, dotted amber) and the same words. Point at a thumbnail for the whole status; the Characters table lists every status.');
  assert.ok(!LOOK_COPY.options.chip.desc.includes('resource') && !LOOK_COPY.options.strip.desc.includes('resource'));
  assert.equal(STATUS_COPY.labelHelp, ' With the name hidden, Chip and Badges drop the band and Strip keeps it for the status.');
  assert.ok(STATUS_COPY.chipsNote.startsWith('How a thumbnail shows its status is the profile’s Status look (Thumbnails)'));
});

test('an import that dropped linked entries adds one sentence to the backup line, with the count and its plural; none dropped adds nothing', () => {
  const sub = (n: number | undefined): string => backupLine({ op: 'import', ok: { profiles: 1, layouts: 2, remapped: 0, dropped: 0, ...(n === undefined ? {} : { linkedDropped: n }) } }).sub;
  assert.equal(sub(1), 'Hotkeys and order of 1 character group from EVE-Cyno were not imported: this EVE-Cyno has no matching group.');
  assert.equal(sub(3), 'Hotkeys and order of 3 character groups from EVE-Cyno were not imported: this EVE-Cyno has no matching group.');
  assert.equal(sub(0), '');
  assert.equal(sub(undefined), '');
});

test('the Undo row words are the 2026-11-17 board\'s (S1), one name, a count, a region, and the fallbacks without them', () => {
  assert.deepEqual(undoRowText(null), { title: 'Undo', sub: 'Nothing to undo yet. The last move, resize, skip or dock can be taken back, once.', disabled: true });
  const at = (i: { kind: 'move' | 'resize' | 'skip' | 'unskip' | 'dock' | 'undock'; name?: string; count?: number; region?: string }): [string, string] => { const r = undoRowText(i); assert.equal(r.disabled, false); return [r.title, r.sub]; };
  assert.deepEqual(at({ kind: 'move', name: 'Test Pilot 2' }), ['Undo: moved Test Pilot 2', 'Puts the thumbnail back where it was. Ctrl+Z does the same.']);
  assert.deepEqual(at({ kind: 'move', count: 3 }), ['Undo: moved 3 thumbnails', 'Puts the thumbnails back where they were. Ctrl+Z does the same.']);
  assert.deepEqual(at({ kind: 'resize', name: 'Test Pilot 2', count: 1 }), ['Undo: resized Test Pilot 2', 'Puts the thumbnail back to its old size. Ctrl+Z does the same.']);
  assert.deepEqual(at({ kind: 'resize', count: 3 }), ['Undo: resized 3 thumbnails', 'Puts the thumbnails back to their old sizes. Ctrl+Z does the same.']);
  assert.deepEqual(at({ kind: 'skip', name: 'Test Pilot 3' }), ['Undo: skipped Test Pilot 3', 'Puts the character back into the cycle. Ctrl+Z does the same.']);
  assert.deepEqual(at({ kind: 'unskip', name: 'Test Pilot 3' }), ['Undo: included Test Pilot 3', 'Skips the character again. Ctrl+Z does the same.']);
  assert.deepEqual(at({ kind: 'dock', name: 'Test Pilot 2', region: 'Mining' }), ['Undo: docked Test Pilot 2 in Mining', 'Puts the thumbnail back where it was before the dock. Ctrl+Z does the same.']);
  assert.deepEqual(at({ kind: 'undock', name: 'Test Pilot 2', region: 'Mining' }), ['Undo: undocked Test Pilot 2 from Mining', 'Docks the thumbnail in Mining again. Ctrl+Z does the same.']);
  // the record knows no name or count yet: the row still reads well
  assert.deepEqual(at({ kind: 'move' }), ['Undo: moved a thumbnail', 'Puts the thumbnail back where it was. Ctrl+Z does the same.']);
  assert.deepEqual(at({ kind: 'skip' }), ['Undo: skipped a character', 'Puts the character back into the cycle. Ctrl+Z does the same.']);
  assert.deepEqual(at({ kind: 'dock', name: 'Test Pilot 2' }), ['Undo: docked Test Pilot 2', 'Puts the thumbnail back where it was before the dock. Ctrl+Z does the same.']);
  assert.ok(UNDO_NOTE.startsWith('Ctrl+Z in this page undoes the same step while no text field has focus.'));
});

test('regions: the counter reads LIMITS.regions, the docked badge and the fit line are the board\'s words', () => {
  assert.equal(regionsLimit(0), `0 of ${LIMITS.regions} regions`);
  assert.equal(regionsLimit(3), '3 of 8 regions');
  assert.equal(regionDocked(4), '4 docked');
  assert.equal(regionFitText(4, []), 'This region fits 4 thumbnails.');
  assert.equal(regionFitText(1, []), 'This region fits 1 thumbnail.');
  assert.equal(regionFitText(4, ['Test Pilot 5', 'Test Pilot 6']), 'This region fits 4 thumbnails. Test Pilot 5 and Test Pilot 6 keep their own places until it is larger.');
  assert.equal(regionFitText(4, ['A', 'B', 'C']), 'This region fits 4 thumbnails. A, B and C keep their own places until it is larger.');
  assert.equal(regionFitText(4, ['Test Pilot 5']), 'This region fits 4 thumbnails. Test Pilot 5 keeps its own place until it is larger.');
  assert.equal(nameList([]), '');
  assert.equal(REGIONS_COPY.display.head, 'Not fully on one display.');
});

test('regionFault: inside one display is fine, straddling flags X and Width, off every display flags all four, no display known means no verdict', () => {
  const d = [{ x: 0, y: 0, width: 1920, height: 1080 }, { x: 1920, y: 0, width: 1920, height: 1080 }];
  assert.equal(regionFault({ x: 40, y: 40, width: 400, height: 225 }, d), null);
  assert.equal(regionFault({ x: 1960, y: 40, width: 800, height: 450 }, d), null);
  assert.equal(regionFault({ x: 0, y: 0, width: 1920, height: 1080 }, d), null, 'the whole display is allowed');
  assert.deepEqual(regionFault({ x: 1500, y: 700, width: 900, height: 360 }, d), { x: true, y: false, width: true, height: false });
  assert.deepEqual(regionFault({ x: 40, y: 900, width: 400, height: 300 }, d), { x: false, y: true, width: false, height: true });
  assert.deepEqual(regionFault({ x: 9000, y: 9000, width: 100, height: 100 }, d), { x: true, y: true, width: true, height: true });
  assert.equal(regionFault({ x: 9000, y: 9000, width: 100, height: 100 }, []), null);
});

test('the selection badge: none, a count, locked', () => {
  assert.equal(selectionText(0, false), 'None selected');
  assert.equal(selectionText(3, false), '3 selected');
  assert.equal(selectionText(3, true), 'Positions locked');
});

test('no literal region limit in the words or the view: the counter and the New region button read LIMITS.regions', async () => {
  const { readFileSync } = await import('node:fs');
  const { join, dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  for (const f of [['src', 'logic', 'settingstext.ts'], ['src', 'pages', 'settings-view.ts']]) {
    const code = readFileSync(join(root, ...f), 'utf8').replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(code, /\bof 8 regions|regions?\.length\s*>=\s*8\b/, f.join('/'));
  }
});
