// Measures the parser on real lines that never went into its tuning. The lines stay in the capture folder, outside every repo; run plugins/intel/scripts/build.mjs first.
//   node plugins/intel/scripts/measure.mjs --sample --after 2026-10-31 [--seed <n>]   writes <capture>/held-out.json and the name lists a labeller reads
//   node plugins/intel/scripts/measure.mjs --labels <file> [--show-errors]            prints the numbers
// The capture folder is INTEL_CAPTURE, or ~/.local/share/eve-cyno/intel-capture. No raw line reaches stdout unless --show-errors is passed.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const built = f => import(join(root, 'plugins', 'intel', 'build', 'src', f));
const SAMPLE = 300;
const DEDUPE_MS = 5000;     // two listeners write the same line up to a second apart
const FOLLOW_MS = 120_000;  // app.ts
const CONTEXT = 3;
const LINE = /^\[ (\d{4})\.(\d{2})\.(\d{2}) (\d{2}):(\d{2}):(\d{2}) \] (.+?) > (.*)$/;

const args = process.argv.slice(2);
const flag = n => args.includes(n);
const opt = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const capture = process.env.INTEL_CAPTURE || join(homedir(), '.local', 'share', 'eve-cyno', 'intel-capture');

function fail(msg) { console.error(`measure: ${msg}`); process.exit(1); }

/** Every line of the capture, oldest first, one per what was said: the same line from several listeners counts once. */
function readLines() {
  const all = [];
  for (const f of readdirSync(capture)) {
    if (!f.endsWith('.txt')) continue;
    const text = readFileSync(join(capture, f)).toString('utf16le').replaceAll('﻿', '');
    const channel = /Channel Name:\s*(.+?)\s*$/m.exec(text)?.[1];
    if (channel === undefined) continue;
    for (const raw of text.split(/\r?\n/)) {
      const m = LINE.exec(raw);
      if (m === null || m[7] === 'EVE System') continue;
      all.push({ channel, speaker: m[7], text: m[8], at: Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) });
    }
  }
  all.sort((a, b) => a.at - b.at);
  const seen = new Map(), out = [];
  for (const l of all) {
    const k = JSON.stringify([l.channel, l.speaker, l.text]);
    const at = seen.get(k);
    seen.set(k, l.at);
    if (at === undefined || l.at - at > DEDUPE_MS) out.push({ ...l, id: out.length });
  }
  return out;
}

/** Reproducible: the same seed gives the same sample. */
function shuffled(items, seed) {
  let s = seed >>> 0;
  const rnd = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

async function loadData() {
  const { decodeUniverse } = await built('data/universe.js');
  const { loadShips } = await built('data/ships.js');
  const u = decodeUniverse(new Uint8Array(readFileSync(join(root, 'host', 'data', 'sde.universe', 'universe.json'))), 'bundled');
  const dir = join(root, 'plugins', 'intel', 'static');
  return { u, ships: loadShips(JSON.parse(readFileSync(join(dir, 'ships.json'), 'utf8')), JSON.parse(readFileSync(join(dir, 'ship-aliases.json'), 'utf8'))) };
}

async function sample() {
  const after = opt('--after');
  if (after === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(after)) fail('--sample needs --after YYYY-MM-DD');
  const from = Date.parse(`${after}T00:00:00Z`) + 86_400_000;   // newer than the date: the day after it on
  const lines = readLines();
  const unique = new Map();
  for (const l of lines) if (l.at >= from && !unique.has(l.text)) unique.set(l.text, l);
  const pool = [...unique.values()];
  console.log(`${lines.length} lines in the capture, ${pool.length} unique after ${after}`);
  if (pool.length < SAMPLE) fail(`under ${SAMPLE} unique lines after ${after}: nothing written`);
  const picked = shuffled(pool, Number(opt('--seed') ?? 20261101)).slice(0, SAMPLE).sort((a, b) => a.at - b.at);
  const before = l => lines.filter(x => x.channel === l.channel && x.speaker === l.speaker && x.at < l.at && l.at - x.at <= FOLLOW_MS).slice(-CONTEXT).map(x => x.text);
  writeFileSync(join(capture, 'held-out.json'), JSON.stringify(picked.map(l => ({ id: l.id, channel: l.channel, speaker: l.speaker, at: new Date(l.at).toISOString(), text: l.text, before: before(l) })), null, 1));
  const { u, ships } = await loadData();
  writeFileSync(join(capture, 'systems.txt'), `${u.names.map((n, i) => `${n}\t${u.regionNames.get(u.region[i])}`).join('\n')}\n`);
  writeFileSync(join(capture, 'ships.txt'), `${[...new Set([...ships.byWord.values()].map(s => s.name))].join('\n')}\n`);
  console.log(`held-out.json: ${SAMPLE} lines, ${new Date(picked[0].at).toISOString()} to ${new Date(picked.at(-1).at).toISOString()}`);
}

const pct = (a, b) => (b === 0 ? 'n/a' : `${(100 * a / b).toFixed(1)}% (${a} of ${b})`);
const norm = s => (s ?? '').trim().toLowerCase();
const sameSet = (a, b) => { const x = [...a].map(norm).sort(), y = [...b].map(norm).sort(); return x.length === y.length && x.every((v, i) => v === y[i]); };

/** The line stream through the same steps as app.ts: learned regions, the speaker's last system, then one fresh entry for the count. */
async function replay() {
  const { parseLine } = await built('logic/parse.js');
  const { ChannelRegions } = await built('logic/regions.js');
  const { SystemState, countOf } = await built('logic/state.js');
  const { u, ships } = await loadData();
  const regions = new ChannelRegions(u);
  const last = new Map(), parsed = new Map();
  for (const l of readLines()) {
    const k = JSON.stringify([l.channel, l.speaker]);
    const known = last.get(k);
    const lastSystem = known !== undefined && Math.abs(l.at - known.at) <= FOLLOW_MS ? known.system : -1;
    const p = parseLine(l.text, { u, ships, trusted: regions.trusted(l.channel), lastSystem });
    if (p.fromLast !== true && p.candidates.length === 1) regions.observe(l.channel, p.candidates[0]);
    if (p.system >= 0 && p.fromLast !== true) last.set(k, { system: p.system, at: l.at });
    const change = new SystemState({ expiryMs: 900_000, clearMs: 300_000, now: () => l.at }).apply(p, l.at);
    parsed.set(l.id, { p, text: l.text, system: p.system >= 0 ? u.names[p.system] : null, count: change === null ? null : countOf(change.entry) });
  }
  return parsed;
}

async function score(file) {
  const labels = JSON.parse(readFileSync(file, 'utf8'));
  const parsed = await replay();
  const texts = new Map(JSON.parse(readFileSync(join(capture, 'held-out.json'), 'utf8')).map(h => [h.id, h.text]));
  const r = { eligible: 0, right: 0, withSystem: 0, found: 0, kinds: 0, counted: 0, countRight: 0, shipped: 0, shipsRight: 0, ambiguous: 0 };
  const wrong = [];
  for (const l of labels) {
    const got = parsed.get(l.id);
    if (got === undefined || got.text !== texts.get(l.id)) fail(`line ${l.id} is not the one labelled: the capture changed since the sample`);
    const { p } = got;
    const settled = p.confidence === 'exact' || p.confidence === 'region';
    const sameSystem = settled && norm(got.system) === norm(l.system);
    if (p.confidence === 'ambiguous') r.ambiguous++;
    if (p.kind === l.kind) r.kinds++;
    else wrong.push(['status', l.id, p.kind, l.kind]);
    if (p.kind === 'report' && settled) {
      r.eligible++;
      if (l.kind === 'report' && sameSystem) r.right++;
      else wrong.push(['alarm', l.id, `${p.kind} ${got.system}`, `${l.kind} ${l.system}`]);
    }
    if (l.system != null) {
      r.withSystem++;
      if (sameSystem) r.found++;
      else wrong.push(['missed', l.id, `${p.kind} ${got.system} ${p.confidence}`, `${l.kind} ${l.system}`]);
    }
    if (l.kind === 'report' && sameSystem && Number.isInteger(l.count)) {
      r.counted++;
      if (got.count === l.count) r.countRight++;
      else wrong.push(['count', l.id, got.count, l.count]);
    }
    if (l.kind === 'report' && sameSystem && Array.isArray(l.ships) && l.ships.length > 0) {
      r.shipped++;
      if (sameSet(p.ships.map(s => s.name), l.ships)) r.shipsRight++;
      else wrong.push(['ships', l.id, p.ships.map(s => s.name).join(', '), l.ships.join(', ')]);
    }
  }
  console.log(`alarm-eligible precision (gate, at least 98%): ${pct(r.right, r.eligible)}`);
  console.log(`recall of the system: ${pct(r.found, r.withSystem)}`);
  console.log(`status: ${pct(r.kinds, labels.length)}`);
  console.log(`count on right reports: ${pct(r.countRight, r.counted)}`);
  console.log(`ships on right reports: ${pct(r.shipsRight, r.shipped)}`);
  console.log(`left to the user as uncertain: ${r.ambiguous} of ${labels.length}`);
  const byType = new Map();
  for (const [t] of wrong) byType.set(t, (byType.get(t) ?? 0) + 1);
  console.log(`differences: ${[...byType].map(([t, n]) => `${t} ${n}`).join(', ') || 'none'}`);
  if (flag('--show-errors')) for (const [t, id, got, want] of wrong) console.log(`${t}\tparser: ${got}\tlabel: ${want}\t${texts.get(id)}`);
}

if (flag('--sample')) await sample();
else if (opt('--labels') !== undefined) await score(opt('--labels'));
else fail('--sample --after <date>, or --labels <file>');
