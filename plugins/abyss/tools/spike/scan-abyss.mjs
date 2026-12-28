#!/usr/bin/env node
// Read-only scan of EVE Gamelogs and overview pastes for the two Abyss overlay spikes
// (the spike procedure is in README.md).
// Writes nothing. Prints only counts, seconds, event codes and indices into npc-table.json: never a file name,
// a character id, a pilot name, a ticker or any entity text. See README.md.
import { readFileSync, readdirSync, statSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const MAX_LINE = 4096; // longer lines are cut: the tag regex is quadratic on a "<" run without ">"
let BY_LENGTH = null;
// Loaded lazily inside main's try, so a missing table prints the fixed message and no stack with absolute paths.
function table() {
  if (!BY_LENGTH) BY_LENGTH = [...JSON.parse(readFileSync(join(here, 'npc-table.json'), 'utf8')).npcs].sort((a, b) => b.name.length - a.name.length);
  return BY_LENGTH;
}

const TAG = /<[^>]*>/g;
const LINE = /^\[ (\d{4})\.(\d\d)\.(\d\d) (\d\d):(\d\d):(\d\d) \] (?:\((\w+)\) )?(.*)$/;
const COLOR = /<color=0x([0-9a-fA-F]{8})>/;
const NOTICE_CATS = ['notify', 'question', 'hint', 'info', 'none'];
const NEUT_IN_COLOR = 'ffe57f7f';
const NUM = '(?:\\d{1,3}(?:[ \\u00A0\\u202F,.]\\d{3})+|\\d+)';
const N = `[+-]?${NUM}`;

const R = {
  jump: /^Jumping from .+ to .+$/,
  undock: /^Undocking from .+ to .+ solar system\.?$/,
  dock: /^Docking\b/i,
  // T lines (a module deactivates, a target is gone) come in bursts, so they get their own code and stay visible in --wording.
  target: [/deactivates/i, /designated object is no longer present/i],
  stops: [/hold is full/i, /asteroid is depleted/i, /^Your .+? has completed operations/i],
  mining: [new RegExp(`^You mined ${N} units? of `), /critical mining success/i, new RegExp(`^Additional ${N} units? depleted from asteroid as residue`, 'i')],
  rep: new RegExp(`^${N} remote (armor|shield|hull|structure|capacitor) (\\w+) (to|by) (.+)$`),
  neutIn: new RegExp(`^${N} GJ energy neutralized by (.+)$`),
  neut: new RegExp(`^${N} GJ energy neutralized (.+)$`),
  nosOut: new RegExp(`^${N} GJ energy drained from (.+)$`),
  nosIn: new RegExp(`^${N} GJ energy drained to (.+)$`),
  warp: /^Warp (scramble|disruption) attempt from (.+?) to (.+?)!?$/i,
  jamIn: /^You're jammed by (.+)$/,
  jamOut: /^(.+?) jammed - (.+)$/,
  missOut: /^Your (?:group of )?(.+?) misses (.+?) completely(?: - (.+))?$/,
  missIn: /^(.+?) misses you completely(?: - (.+))?$/,
  dmgIn: new RegExp(`^${N} from (.+)$`),
  dmgOut: new RegExp(`^${N} to (.+)$`),
};

export function strip(s) {
  return s.replace(TAG, '').replace(/\s+/g, ' ').trim();
}

// Index of the NPC an entity string names, or '?'. A player ("Name[TICK]", "Ship // Name CORP /") never matches:
// the NPC name must be the whole entity or be followed by the " - " separator.
export function npcIndex(entity) {
  const e = entity.trim();
  for (const n of table()) {
    if (e === n.name || e.startsWith(n.name + ' - ')) return String(n.i);
  }
  return '?';
}

const namePart = (s) => (s.includes('[') ? s.slice(0, s.indexOf('[')) : s).trim();
const isListener = (side, listener) => /^you$/i.test(side.trim()) || (listener !== '' && namePart(side).toLowerCase() === listener.toLowerCase());

// -> { code, npc? } ; code N = other notice-category line, O = anything else. known: line has a typed meaning.
export function classify(body, category, rawBody, listener) {
  const t = strip(body);
  const cat = (category || '').toLowerCase();
  const out = (code, ent) => ({ code, npc: ent === undefined ? undefined : npcIndex(ent), known: true });
  if (R.jump.test(t)) return { code: 'JUMP', known: true };
  if (R.undock.test(t)) return { code: 'UNDOCK', known: true };
  const other = () => ({ code: NOTICE_CATS.includes(cat) ? 'N' : 'O', known: false });
  if (R.target.some((r) => r.test(t))) return { code: 'T', known: false };
  if (R.dock.test(t) || R.stops.some((r) => r.test(t)) || R.mining.some((r) => r.test(t))) {
    const o = other();
    o.known = true;
    return o;
  }
  let m;
  if ((m = R.rep.exec(t))) return out(m[3] === 'by' ? 'RI' : 'RO', m[4]);
  if ((m = R.neutIn.exec(t))) return out('NI', m[1]);
  if ((m = R.neut.exec(t))) {
    const c = COLOR.exec(rawBody);
    return out(c && c[1].toLowerCase() === NEUT_IN_COLOR ? 'NI' : 'NO', m[1]);
  }
  if ((m = R.nosOut.exec(t))) return out('SO', m[1]);
  if ((m = R.nosIn.exec(t))) return out('SI', m[1]);
  if ((m = R.warp.exec(t))) {
    const from = m[2];
    const to = m[3].trim();
    if (isListener(to, listener)) return out('WI', from);
    if (isListener(from, listener)) return out('WO', to);
    return { code: 'O', known: true };
  }
  if ((m = R.jamIn.exec(t))) return out('JI', m[1]);
  if ((m = R.jamOut.exec(t))) return out('JO', m[1]);
  if ((m = R.missOut.exec(t))) return out('MO', m[2]);
  if ((m = R.missIn.exec(t))) return out('MI', m[1]);
  if ((m = R.dmgIn.exec(t))) return out('DI', m[1]);
  if ((m = R.dmgOut.exec(t))) return out('DO', m[1]);
  return other();
}

const decode = (buf) => {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.toString('utf16le').replace(/^﻿/, '');
  return buf.toString('utf8').replace(/^﻿/, '');
};

// Parses one session file. -> { listener, first (epoch s), lines: [{sec, abs, code, npc, known, cat, text}] }
export function parseSession(text, keepText = false) {
  const res = { listener: '', first: null, lines: [] };
  for (let raw of text.split(/\r?\n/)) {
    if (raw.length > MAX_LINE) raw = raw.slice(0, MAX_LINE);
    const lm = /^\s*Listener:\s*(.+?)\s*$/.exec(raw);
    if (lm && res.first === null) res.listener = lm[1];
    const m = LINE.exec(raw.trim().replace(/^﻿/, ''));
    if (!m) continue;
    const abs = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) / 1000;
    if (res.first === null) res.first = abs;
    const c = classify(m[8], m[7], m[8], res.listener);
    res.lines.push({ sec: abs - res.first, abs, ...c, ...(keepText ? { cat: (m[7] || '').toLowerCase(), body: m[8] } : {}) });
  }
  return res;
}

export function token(l) {
  return `${l.sec}:${l.code}${l.npc !== undefined ? ':' + l.npc : ''}`;
}

const KNOWN_WORDS = new Set(['The', 'A', 'An', 'Your', 'You', 'Jumping', 'Undocking', 'Docking', 'Entering', 'Welcome', 'Warp', 'Fleet', 'Ship', 'Target', 'Targeting', 'Module', 'Drone', 'Drones', 'Abyssal', 'Unable', 'Cannot', 'Heavy', 'Small', 'Medium', 'Large']);
const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Replaces what could identify someone, for the wording mode, whose output a person reads. Best effort: it cannot know names it was not told
// (see README). A line that still holds a Capitalised word outside KNOWN_WORDS is prefixed "!".
export function sanitize(body, listeners) {
  let s = body.replace(/<url=showinfo:[^>]*>.*?<\/url>/gi, '\u0001'); // not <x>: strip would remove it as a tag
  s = strip(s).replace(/\u0001/g, '<x>');
  const names = [...new Set(listeners.filter(Boolean))].sort((a, b) => b.length - a.length);
  for (const n of names) s = s.replace(new RegExp(esc(n), 'gi'), '<x>');
  for (const n of names) for (const w of n.split(/\s+/)) if (w.length >= 2) s = s.replace(new RegExp(`(?<![\\p{L}\\p{N}])${esc(w)}(?![\\p{L}\\p{N}])`, 'giu'), '<x>');
  for (const n of table()) s = s.split(n.name).join('<npc>');
  s = s.replace(/\S+ \/\/ .+? \//g, '<x>');
  s = s.replace(/(?:[^\s\[\]]+ ){0,3}[^\s\[\]]*\[[^\]]{1,6}\]/g, '<x>');
  s = s.replace(/\d+/g, '#');
  const flag = (s.match(/\b[A-Z][A-Za-z'’-]+\b/g) || []).some((w) => !KNOWN_WORDS.has(w));
  return (flag ? '!' : '') + s;
}

export function wording(sessions) {
  const listeners = sessions.map((s) => s.listener);
  const counts = new Map();
  for (const s of sessions) {
    for (const l of s.lines) {
      if (l.known || (l.cat !== 'notify' && l.cat !== 'none')) continue;
      const k = sanitize(l.body, listeners);
      counts.set(k, (counts.get(k) || 0) + 1);
    }
  }
  const all = [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  if (all.length > 40) process.stderr.write(`wording: ${all.length - 40} more distinct lines not shown\n`);
  return all.slice(0, 40).map(([k, n]) => (k.startsWith('!') ? `!${n}\t${k.slice(1)}` : `${n}\t${k}`));
}

export function scanPaste(buf) {
  const text = decode(buf);
  const rows = text.split(/\r?\n/).filter((r) => r.trim() !== '');
  let cols = 0;
  const npcs = [];
  for (const r of rows) {
    cols = Math.max(cols, r.split('\t').length);
    const cells = r.split('\t').map((c) => c.trim());
    let hit = '?';
    for (const c of cells) {
      hit = npcIndex(c);
      if (hit !== '?') break;
    }
    if (hit !== '?') npcs.push(hit);
  }
  return { bytes: Buffer.byteLength(text, 'utf8'), rows: rows.length, cols, npcs };
}

function parseArgs(argv) {
  const a = { wording: false, align: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--wording') a.wording = true;
    else if (k === '--align') a.align = true;
    else if (k === '--logs') a.logs = argv[++i];
    else if (k === '--dates') a.dates = argv[++i];
    else if (k === '--pastes') a.pastes = argv[++i];
    else return null;
  }
  return a;
}

function usage() {
  process.stderr.write('usage: scan-abyss.mjs [--logs <Gamelogs dir> --dates YYYYMMDD[,YYYYMMDD...]] [--pastes <dir>] [--wording] [--align]\n');
  return 2;
}

export function main(argv) {
  const a = parseArgs(argv);
  if (!a || (!a.logs && !a.pastes) || (a.logs && !/^\d{8}(,\d{8})*$/.test(a.dates || '')) || (a.wording && !a.logs)) return usage();
  const out = [];
  const sessions = [];
  try {
    table();
    if (a.logs) {
      const dates = a.dates.split(',');
      const names = readdirSync(a.logs).filter((n) => n.endsWith('.txt') && dates.some((d) => n.startsWith(d + '_'))).sort();
      for (const n of names) sessions.push(parseSession(decode(readFileSync(join(a.logs, n))), a.wording));
    }
    const pastes = [];
    if (a.pastes && !a.wording) {
      const names = readdirSync(a.pastes).filter((n) => n.toLowerCase().endsWith('.txt'));
      for (const n of names) {
        const p = join(a.pastes, n);
        pastes.push({ mtime: Math.round(statSync(p).mtimeMs / 1000), ...scanPaste(readFileSync(p)) });
      }
      pastes.sort((x, y) => x.mtime - y.mtime);
    }
    if (a.wording) {
      for (const l of wording(sessions)) out.push(l);
    } else {
      const starts = [...sessions.map((s) => s.first).filter((x) => x !== null), ...pastes.map((p) => p.mtime)];
      const ref = starts.length ? Math.min(...starts) : 0;
      sessions.forEach((s, i) => {
        out.push(`F ${i + 1}${a.align && s.first !== null ? ' ' + (s.first - ref) : ''}`);
        if (s.lines.length) out.push('L ' + s.lines.map(token).join(' '));
      });
      const p0 = pastes.length ? pastes[0].mtime : 0;
      pastes.forEach((p, i) => {
        out.push(`P ${i + 1} ${p.mtime - (a.align ? ref : p0)} ${p.bytes} ${p.rows} ${p.cols}`);
        out.push(['PN', i + 1, ...p.npcs].join(' '));
      });
    }
  } catch (e) {
    // Fixed messages only: a stack or an error text would carry absolute paths.
    const readErr = e && typeof e.code === 'string' && /^(ENOENT|EACCES|EPERM|ENOTDIR|EISDIR|EMFILE|EBUSY)$/.test(e.code);
    process.stderr.write(readErr ? 'scan failed: a folder could not be read\n' : 'scan failed: internal error\n');
    return 2;
  }
  if (out.length) process.stdout.write(out.join('\n') + '\n');
  return 0;
}

const isMain = () => {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};
if (process.argv[1] && isMain()) process.exitCode = main(process.argv.slice(2));
