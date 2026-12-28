import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, readdirSync, statSync, utimesSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const tool = join(here, '..', 'scan-abyss.mjs');
const table = JSON.parse(readFileSync(join(here, '..', 'npc-table.json'), 'utf8')).npcs;
const idx = (name) => {
  const r = table.find((n) => n.name === name);
  assert.ok(r, name);
  return r.i;
};

// Invented identities. None of these may ever appear in the tool output.
const PILOT = 'Zorbo Quillfeather';
const OTHER_PILOT = 'Mirabel Thundersock';
const TICKER = 'ZQXT';
const CHAR_ID = '90000099';
const LOG_NAME = `20261120_101500_${CHAR_ID}.txt`;
const FORBIDDEN = [PILOT, OTHER_PILOT, 'Quillfeather', 'Thundersock', TICKER, CHAR_ID, LOG_NAME, 'Documents'];

const L = (t, cat, body) => `[ 2026.11.20 ${t} ] (${cat}) ${body}`;
const header = (listener) =>
  ['------------------------------------------------------------', '  Gamelog', `  Listener: ${listener}`, '  Session Started: 2026.11.20 10:15:00', '------------------------------------------------------------'].join('\n');

function logText() {
  return [
    header(PILOT),
    L('10:15:00', 'None', 'Jumping from Jita to Abyssal Space'),
    L('10:15:10', 'combat', '<color=0xffcc0000><b>36</b> <color=0x77ffffff><font size=10>from</font> <b><color=0xffffffff>Anchoring Damavik</b><font size=10><color=0x77ffffff> - Hits'),
    L('10:15:11', 'combat', '<b>295</b> to Anchoring Vila Damavik - Heavy Pulse Laser II - Penetrates'),
    L('10:15:12', 'combat', 'Anchoring Damavik misses you completely'),
    L('10:15:13', 'combat', 'Your Heavy Pulse Laser II misses Anchoring Damavik completely'),
    L('10:15:14', 'combat', '<color=0xffe57f7f><b>66 GJ</b> energy neutralized Anchoring Damavik - Anchoring Damavik'),
    L('10:15:15', 'combat', '<color=0xff7fffff><b>66 GJ</b> energy neutralized Anchoring Vila Damavik - Heavy Neutralizer II'),
    L('10:15:16', 'combat', '+12 GJ energy drained from Anchoring Damavik - Small Nosferatu II'),
    L('10:15:17', 'combat', '-12 GJ energy drained to Anchoring Damavik - Anchoring Damavik'),
    L('10:15:18', 'combat', 'Warp scramble attempt from Anchoring Damavik to you!'),
    L('10:15:19', 'combat', `Warp disruption attempt from ${PILOT}[${TICKER}] - Gila to Anchoring Damavik!`),
    L('10:15:20', 'combat', "You're jammed by Anchoring Damavik - Sensor Jammer"),
    L('10:15:21', 'combat', 'Anchoring Damavik jammed - Remote ECM'),
    L('10:15:22', 'combat', `103 remote armor repaired to ${OTHER_PILOT}[${TICKER}] - Gila - Small Remote Armor Repairer`),
    L('10:15:23', 'combat', `103 remote shield boosted by ${OTHER_PILOT}[${TICKER}] - Small Remote Shield Booster`),
    L('10:15:24', 'combat', `12 from ${OTHER_PILOT}[${TICKER}] - Gila - Heavy Drone - Hits`),
    L('10:15:25', 'combat', '5 from Some Unknown Rat - Hits'),
    L('10:15:26', 'notify', 'Something odd happened in room 7'),
    L('10:15:27', 'mining', 'You mined 63 units of Veldspar'),
    L('10:15:28', 'None', 'Undocking from Some Station to Jita solar system.'),
    'garbage line without timestamp',
  ].join('\n');
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'abyss-spike-'));
  return { root, logs: join(root, 'Gamelogs'), pastes: join(root, 'pastes') };
}
function fixture() {
  const s = setup();
  mkdirSync(s.logs);
  mkdirSync(s.pastes);
  writeFileSync(join(s.logs, LOG_NAME), logText());
  // a log of another date must be ignored
  writeFileSync(join(s.logs, `20261001_090000_${CHAR_ID}.txt`), L('09:00:00', 'combat', '1 from Anchoring Damavik - Hits'));
  return s;
}
const run = (args) => {
  const r = spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};
const snapshot = (dir) => readdirSync(dir).map((n) => [n, statSync(join(dir, n)).mtimeMs, statSync(join(dir, n)).size]);
const assertClean = (out) => {
  for (const f of FORBIDDEN) assert.ok(!out.includes(f), `output leaks ${f}`);
};

test('npc table has 119 unique names and indices equal positions', () => {
  assert.equal(table.length, 119);
  assert.equal(new Set(table.map((n) => n.name)).size, 119);
  table.forEach((n, i) => assert.equal(n.i, i));
});

test('log scan prints codes, seconds and npc indices only', () => {
  const s = fixture();
  const out = run(['--logs', s.logs, '--dates', '20261120']);
  const a = idx('Anchoring Damavik');
  const v = idx('Anchoring Vila Damavik');
  const lines = out.trim().split('\n');
  assert.equal(lines[0], 'F 1');
  assert.equal(lines.length, 2);
  const tokens = lines[1].replace(/^L /, '').split(' ');
  assert.deepEqual(tokens, [
    '0:JUMP',
    `10:DI:${a}`,
    `11:DO:${v}`,
    `12:MI:${a}`,
    `13:MO:${a}`,
    `14:NI:${a}`,
    `15:NO:${v}`,
    `16:SO:${a}`,
    `17:SI:${a}`,
    `18:WI:${a}`,
    `19:WO:${a}`,
    `20:JI:${a}`,
    `21:JO:${a}`,
    '22:RO:?',
    '23:RI:?',
    '24:DI:?',
    '25:DI:?',
    '26:N',
    '27:O',
    '28:UNDOCK',
  ]);
  assertClean(out);
});

test('the scan writes nothing and leaves the folders unchanged', () => {
  const s = fixture();
  const before = [snapshot(s.logs), snapshot(s.pastes), readdirSync(s.root)];
  run(['--logs', s.logs, '--dates', '20261120', '--pastes', s.pastes]);
  assert.deepEqual([snapshot(s.logs), snapshot(s.pastes), readdirSync(s.root)], before);
});

test('paste mode prints room, seconds, bytes, rows, columns and npc indices', () => {
  const s = fixture();
  const rows = [
    `Anchoring Damavik\t12 km\t3000 m/s`,
    `Anchoring Vila Damavik\t14 km\t3000 m/s`,
    `Anchoring Damavik\t15 km\t3000 m/s`,
    `${OTHER_PILOT} [${TICKER}]\t0 m\t0 m/s`,
    `Abyssal Conduit\t40 km\t0 m/s`,
  ].join('\n');
  const f1 = join(s.pastes, 'room-a.txt');
  const f2 = join(s.pastes, 'room-b.txt');
  writeFileSync(f1, rows);
  writeFileSync(f2, 'not an overview at all');
  utimesSync(f1, 1_700_000_000, 1_700_000_000);
  utimesSync(f2, 1_700_000_090, 1_700_000_090);
  const out = run(['--pastes', s.pastes]);
  const a = idx('Anchoring Damavik');
  const v = idx('Anchoring Vila Damavik');
  const bytes = Buffer.byteLength(rows);
  assert.deepEqual(out.trim().split('\n'), [
    `P 1 0 ${bytes} 5 3`,
    `PN 1 ${a} ${v} ${a}`,
    `P 2 90 ${Buffer.byteLength('not an overview at all')} 1 1`,
    'PN 2',
  ]);
  assertClean(out);
  assertClean(out.replace(/room-[ab]/g, '')); // names of paste files never printed
  assert.ok(!out.includes('room-a') && !out.includes('room-b'));
});

test('wording mode prints sanitised, deduplicated unknown notify and None lines', () => {
  const s = setup();
  mkdirSync(s.logs);
  const body = [
    header(PILOT),
    L('10:00:00', 'notify', `Entering abyssal pocket 7 for ${PILOT}`),
    L('10:00:05', 'notify', `Entering abyssal pocket 9 for ${PILOT}`),
    L('10:00:06', 'None', `<b>${OTHER_PILOT}[${TICKER}]</b> has left the filament`),
    L('10:00:07', 'notify', 'Jumping from A to B'),
    L('10:00:08', 'None', 'Undocking from X to Y solar system.'),
    L('10:00:09', 'combat', '12 from Anchoring Damavik - Hits'),
    L('10:00:10', 'notify', 'Your Miner II has completed operations. Ship\'s cargo hold is full.'),
  ].join('\n');
  writeFileSync(join(s.logs, `20261120_100000_${CHAR_ID}.txt`), body);
  const out = run(['--wording', '--logs', s.logs, '--dates', '20261120']);
  const lines = out.trim().split('\n');
  assert.ok(lines.length <= 40);
  assert.ok(lines.some((l) => l === '2\tEntering abyssal pocket # for <x>'), out);
  assert.ok(lines.some((l) => l === '1\t<x> has left the filament'), out);
  assert.equal(lines.length, 2);
  assertClean(out);
});

test('wording mode caps output at 40 lines', () => {
  const s = setup();
  mkdirSync(s.logs);
  const rows = [header(PILOT)];
  for (let i = 0; i < 100; i++) rows.push(L('10:00:00', 'notify', `Unique wording ${'x'.repeat(i + 1)} end`));
  writeFileSync(join(s.logs, `20261120_100000_${CHAR_ID}.txt`), rows.join('\n'));
  const out = run(['--wording', '--logs', s.logs, '--dates', '20261120']);
  assert.equal(out.trim().split('\n').length, 40);
});

test('unreadable folder exits 2 without leaking paths', () => {
  const r = spawnSync(process.execPath, [tool, '--logs', '/nonexistent/secret-folder', '--dates', '20261120'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.ok(!(r.stdout + r.stderr).includes('secret-folder'));
});

const LOG0 = Date.UTC(2026, 10, 20, 10, 15, 0) / 1000;

test('--align places pastes on the log timeline, default stays first-paste relative', () => {
  const s = fixture();
  const f = join(s.pastes, 'a.txt');
  writeFileSync(f, 'Anchoring Damavik\t1 km');
  utimesSync(f, LOG0 + 300, LOG0 + 300);
  const aligned = run(['--logs', s.logs, '--dates', '20261120', '--pastes', s.pastes, '--align']).trim().split('\n');
  assert.equal(aligned[0], 'F 1 0');
  assert.ok(aligned.includes(`P 1 300 ${Buffer.byteLength('Anchoring Damavik\t1 km')} 1 2`), aligned.join('\n'));
  const plain = run(['--logs', s.logs, '--dates', '20261120', '--pastes', s.pastes]);
  assert.ok(plain.includes('\nP 1 0 '), plain);
  assert.ok(!plain.includes('F 1 0'));
});

test('--align puts a paste that precedes the log at 0 and the log after it', () => {
  const s = fixture();
  const f = join(s.pastes, 'a.txt');
  writeFileSync(f, 'x');
  utimesSync(f, LOG0 - 60, LOG0 - 60);
  const out = run(['--logs', s.logs, '--dates', '20261120', '--pastes', s.pastes, '--align']);
  assert.ok(out.includes('F 1 60'), out);
  assert.ok(out.includes('P 1 0 1 1 1'), out);
});

test('paste bytes are the UTF-8 length of the decoded text without BOM; CRLF and UTF-16 are handled', () => {
  const s = fixture();
  const text = 'Anchoring Damavik\t1 km\r\nAnchoring Vila Damavik\t2 km\r\n';
  const a = idx('Anchoring Damavik');
  const v = idx('Anchoring Vila Damavik');
  writeFileSync(join(s.pastes, '1.txt'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]));
  writeFileSync(join(s.pastes, '2.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]));
  writeFileSync(join(s.pastes, '3.txt'), text);
  [1, 2, 3].forEach((n) => utimesSync(join(s.pastes, `${n}.txt`), 1_700_000_000 + n, 1_700_000_000 + n));
  const lines = run(['--pastes', s.pastes]).trim().split('\n');
  const b = Buffer.byteLength(text);
  for (const room of [1, 2, 3]) {
    assert.equal(lines[(room - 1) * 2], `P ${room} ${room - 1} ${b} 2 2`);
    assert.equal(lines[(room - 1) * 2 + 1], `PN ${room} ${a} ${v}`);
  }
});

test('CRLF session logs scan like LF ones', () => {
  const s = fixture();
  writeFileSync(join(s.logs, LOG_NAME), logText().replace(/\n/g, '\r\n'));
  const crlf = run(['--logs', s.logs, '--dates', '20261120']);
  writeFileSync(join(s.logs, LOG_NAME), '﻿' + logText());
  assert.equal(run(['--logs', s.logs, '--dates', '20261120']), crlf);
  assert.ok(crlf.includes('0:JUMP'));
});

test('"neutralized by" is an incoming neut whatever the colour', () => {
  const s = setup();
  mkdirSync(s.logs);
  writeFileSync(join(s.logs, `20261120_100000_${CHAR_ID}.txt`), [header(PILOT), L('10:00:00', 'combat', '<color=0xff7fffff><b>66 GJ</b> energy neutralized by Anchoring Damavik - Heavy Neutralizer II')].join('\n'));
  assert.equal(run(['--logs', s.logs, '--dates', '20261120']).trim().split('\n')[1], `L 0:NI:${idx('Anchoring Damavik')}`);
});

test('deactivates and designated-object lines get code T, other stop lines stay N', () => {
  const s = setup();
  mkdirSync(s.logs);
  writeFileSync(
    join(s.logs, `20261120_100000_${CHAR_ID}.txt`),
    [
      header(PILOT),
      L('10:00:00', 'notify', 'Heavy Pulse Laser II deactivates as the item it was targeted at is no longer present'),
      L('10:00:01', 'notify', 'Targeting attempt failed as the designated object is no longer present'),
      L('10:00:02', 'notify', "Your Miner II has completed operations. Ship's cargo hold is full."),
    ].join('\n'),
  );
  assert.equal(run(['--logs', s.logs, '--dates', '20261120']).trim().split('\n')[1], 'L 0:T 1:T 2:N');
});

test('a 1 MB line of "<" does not stall the scan', () => {
  const s = setup();
  mkdirSync(s.logs);
  writeFileSync(join(s.logs, `20261120_100000_${CHAR_ID}.txt`), [header(PILOT), L('10:00:00', 'notify', '<'.repeat(1_000_000)), L('10:00:01', 'combat', '5 from Anchoring Damavik - Hits')].join('\n'));
  const r = spawnSync(process.execPath, [tool, '--logs', s.logs, '--dates', '20261120'], { encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim().split('\n')[1], `L 0:N 1:DI:${idx('Anchoring Damavik')}`);
});

test('read errors and internal errors print a fixed message, never a stack or a path', () => {
  const r = spawnSync(process.execPath, [tool, '--pastes', join(tmpdir(), 'no-such-dir-xyz')], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.equal(r.stderr.trim(), 'scan failed: a folder could not be read');
});

test('wording: every Listener of every scanned file is redacted, in any case, word by word', () => {
  const s = setup();
  mkdirSync(s.logs);
  const A = PILOT;
  const B = 'Pip Squeakwhistle';
  writeFileSync(join(s.logs, `20261120_100000_90000001.txt`), [header(A), L('10:00:00', 'notify', 'Welcome to the abyss')].join('\n'));
  writeFileSync(
    join(s.logs, `20261120_100001_90000002.txt`),
    [
      header(B),
      L('10:00:01', 'notify', `${A} has joined the fleet`),
      L('10:00:02', 'notify', `${A.toLowerCase()} has joined the fleet`),
      L('10:00:03', 'notify', 'Quillfeather is the fleet boss'),
      L('10:00:04', 'notify', `<url=showinfo:1377//95000001>${OTHER_PILOT}</url> invited you`),
      L('10:00:05', 'notify', `<url=showinfo:1377//95000001><color=0xff00ff00>${OTHER_PILOT}</color></url> accepted`),
      L('10:00:06', 'notify', `Fleet warp initiated by ${B}`),
    ].join('\n'),
  );
  const out = run(['--wording', '--logs', s.logs, '--dates', '20261120']);
  assertClean(out);
  for (const f of ['Squeakwhistle', 'Pip', 'squeakwhistle', '95000001', 'showinfo']) assert.ok(!out.includes(f), `leaks ${f}`);
  const lines = out.trim().split('\n');
  assert.ok(lines.includes('2\t<x> has joined the fleet'), out);
  assert.ok(lines.includes('1\t<x> is the fleet boss'), out);
  assert.ok(lines.includes('1\t<x> invited you'), out);
  assert.ok(lines.includes('1\t<x> accepted'), out);
});

test('wording: tickers with spaces, 4-word names, "//" prefixes and NPC names', () => {
  const s = setup();
  mkdirSync(s.logs);
  writeFileSync(
    join(s.logs, `20261120_100000_${CHAR_ID}.txt`),
    [
      header(PILOT),
      L('10:00:00', 'notify', 'Ava Bea Cat Dee[A B] left the fleet'),
      L('10:00:01', 'notify', 'Myship // Eli Fay Gus CORP / left the fleet'),
      L('10:00:02', 'notify', 'Anchoring Damavik 7 spawned in the pocket'),
      L('10:00:03', 'notify', 'Anchoring Vila Damavik 8 spawned in the pocket'),
    ].join('\n'),
  );
  const out = run(['--wording', '--logs', s.logs, '--dates', '20261120']);
  for (const f of ['Ava', 'Bea', 'Cat', 'Dee', 'Eli', 'Fay', 'Gus', 'Myship', 'A B']) assert.ok(!out.includes(f), `leaks ${f}`);
  const lines = out.trim().split('\n');
  assert.equal(lines.filter((l) => l === '2\t<x> left the fleet').length, 1, out);
  assert.ok(lines.includes('2\t<npc> # spawned in the pocket'), out);
});

test('wording: ticker-less names and corporation names stay but the line is flagged with "!"', () => {
  const s = setup();
  mkdirSync(s.logs);
  writeFileSync(
    join(s.logs, `20261120_100000_${CHAR_ID}.txt`),
    [
      header(PILOT),
      L('10:00:00', 'notify', `Fleet warp initiated by ${OTHER_PILOT}`),
      L('10:00:01', 'notify', 'Corporation Blue Flamingo Industries has news'),
      L('10:00:02', 'notify', 'Entering abyssal pocket 3'),
    ].join('\n'),
  );
  const lines = run(['--wording', '--logs', s.logs, '--dates', '20261120']).trim().split('\n');
  assert.ok(lines.includes(`!1\tFleet warp initiated by ${OTHER_PILOT}`), lines.join('\n'));
  assert.ok(lines.includes('!1\tCorporation Blue Flamingo Industries has news'), lines.join('\n'));
  assert.ok(lines.includes('1\tEntering abyssal pocket #'), lines.join('\n'));
});
