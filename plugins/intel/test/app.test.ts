import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App, type MapOutput } from '../src/app/app.js';
import type { MapMarker } from '../src/logic/markers.js';
import { ChannelRegions } from '../src/logic/regions.js';
import { SystemState } from '../src/logic/state.js';
import { bundled, bundledShips } from './bundled.js';

const u = bundled();
const ships = bundledShips();
const T0 = 1_800_000_000_000;
const CH = 'I. Ftn Intel';
const G = u.byName.get('g95f-h')!, GID = u.ids[G];

function rig(o: { local?: boolean } = {}) {
  let t = T0;
  const put: MapMarker[] = [], removed: string[] = [], saved: unknown[] = [];
  let all: (() => MapMarker[]) | null = null;
  const writer: MapOutput = { put: m => { put.push(m); }, remove: id => { removed.push(id); }, setAll: f => { all = f; }, state: () => 'ok' };
  const state = new SystemState({ expiryMs: 900_000, clearMs: 300_000, now: () => t });
  const regions = new ChannelRegions(u);
  const app = new App({ universe: u, ships, state, writer, regions, now: () => t, saveRegions: j => { saved.push(j); }, detect: { local: o.local ?? false, dscan: false } });
  const say = (text: string, s: { channel?: string | null; speaker?: string } = {}) => app.intake(text, { channel: s.channel === undefined ? CH : s.channel, speaker: s.speaker ?? 'Pilot1', at: t });
  return { app, put, removed, saved, state, regions, say, all: () => all, step: (ms: number) => { t += ms; }, now: () => t };
}
const ambiguousLine = 'Keba Sabre';   // a plain-word name in a channel that has no region yet

test('start hands the writer the whole layer', async () => {
  const r = rig();
  await r.app.start();
  r.say('G95F-H +1');
  assert.equal(r.all()!().length, 1);
});
test('a report adds a row and one put', () => {
  const r = rig();
  assert.deepEqual(r.say('G95F-H  Pilot2 +3 hurricane'), { kind: 'read', lines: 1, reports: 1 });
  assert.equal(r.app.rows().length, 1);
  assert.equal(r.app.rows()[0].speaker, 'Pilot1'); assert.equal(r.app.rows()[0].line, 'G95F-H  Pilot2 +3 hurricane');
  assert.equal(r.put.length, 1); assert.equal(r.put[0].id, `s${GID}`); assert.equal(r.put[0].kind, 'hostile');
  assert.equal(r.app.openCount(), 1);
});
test('chatter, a question and a line with no system leave no row', () => {
  const r = rig();
  for (const t of ['good night all', 'G95F-H status?', '+3', 'Kill: Someone (Rifter)']) r.say(t);
  assert.equal(r.app.rows().length, 0); assert.equal(r.put.length, 0);
});
test('an uncertain line adds a row and no marker, and a click on a candidate writes it', () => {
  const r = rig();
  r.say(ambiguousLine);
  const row = r.app.rows()[0];
  assert.equal(row.parsed.confidence, 'ambiguous'); assert.equal(r.put.length, 0); assert.equal(r.app.openCount(), 0);
  r.app.pickCandidate(row.id, row.parsed.candidates[0]);
  assert.equal(r.put.length, 1);
  assert.equal(r.app.rows()[0].parsed.confidence, 'exact');
  assert.equal(r.app.rows()[0].parsed.system, row.parsed.candidates[0]);
});
test('a click on an old candidate does not overwrite newer news on that system', () => {
  const r = rig();
  r.say('Keba clr');
  const row = r.app.rows()[0];
  const system = row.parsed.candidates[0];
  r.step(10_000);
  r.state.apply({ kind: 'report', system, confidence: 'exact', candidates: [system], pilots: [], plus: 3, ships: [], flags: [] }, r.now());
  r.app.pickCandidate(row.id, system);
  assert.equal(r.app.openCount(), 1, 'the report still stands');
});
test('a click on a system that is no candidate, or on a settled row, does nothing', () => {
  const r = rig();
  r.say(ambiguousLine);
  const row = r.app.rows()[0];
  r.app.pickCandidate(row.id, G);
  r.app.pickCandidate(999, row.parsed.candidates[0]);
  assert.equal(r.put.length, 0);
  r.say('G95F-H +1');
  r.app.pickCandidate(r.app.rows()[0].id, G);
  assert.equal(r.put.length, 1);
});
test('a follow-up uses the same speaker\'s system within 120 s and not after', () => {
  const r = rig();
  r.say('G95F-H +1');
  r.step(119_000);
  r.say('3 hurricane');
  assert.equal(r.app.rows().length, 2);
  assert.equal(r.app.rows()[0].parsed.kind, 'follow-up'); assert.equal(r.app.rows()[0].parsed.system, G);
  const r2 = rig();
  r2.say('G95F-H +1');
  r2.step(121_000);
  r2.say('3 hurricane');
  assert.equal(r2.app.rows().length, 1);
});
test('lastSystem is kept per channel and speaker', () => {
  const r = rig();
  r.say('G95F-H +1');
  r.say('3 hurricane', { speaker: 'Pilot2' });
  r.say('3 hurricane', { channel: 'I. Aridia Intel' });
  assert.equal(r.app.rows().length, 1);
});
test('a follow-up on a closed system changes nothing and lists nothing', () => {
  const r = rig();
  r.say('G95F-H +1');
  r.say('G95F-H clr');
  r.say('3 hurricane');
  assert.equal(r.app.rows().length, 2);
});
test('C16: a pasted report and a clicked candidate open a silent entry, a channel report does not', () => {
  const r = rig();
  r.say('G95F-H +1', { channel: null });
  assert.equal(r.state.open()[0].silent, true);
  r.say('G95F-H +1');
  assert.equal(r.state.open()[0].silent, false);
  const c = rig();
  c.say(ambiguousLine);
  c.app.pickCandidate(c.app.rows()[0].id, c.app.rows()[0].parsed.candidates[0]);
  assert.equal(c.state.open()[0].silent, true);
});
test('a pasted plain word stays uncertain: paste has no channel to trust', () => {
  const r = rig();
  r.say(ambiguousLine, { channel: null });
  assert.equal(r.app.rows()[0].parsed.confidence, 'ambiguous');
  assert.equal(r.app.rows()[0].channel, null);
});
test('a line copied from the chat keeps its speaker and loses the prefix', () => {
  const r = rig();
  r.say('[ 2026.10.30 12:33:45 ] Pilot9 > G95F-H +1', { channel: null, speaker: '' });
  assert.equal(r.app.rows()[0].speaker, 'Pilot9'); assert.equal(r.app.rows()[0].line, 'G95F-H +1');
});
test('text that is not intel is dropped and never stored', () => {
  const r = rig();
  for (const t of ['https://example.com/page', 'The quick brown fox jumps over the lazy dog.', 'const a = () => { return 1; };', 'function go(x) {']) assert.deepEqual(r.say(t, { channel: null }), { kind: 'other' }, t);
  assert.equal(r.app.rows().length, 0);
  assert.ok(!JSON.stringify(r.regions.toJSON()).includes('fox'));
});
test('copied text that only holds a word like a system name is dropped, not kept as a row', () => {
  const r = rig();
  for (const t of ['call Tama at noon about the lease', 'my pin is 006 dont tell anyone', 'ticket 1-2 assigned to Anna Kowalska +48 601 234 567', 'hunter2 Ami', 'reset', 'Keba']) {
    assert.deepEqual(r.say(t, { channel: null, speaker: '' }), { kind: 'other' }, t);
  }
  assert.equal(r.app.rows().length, 0); assert.equal(r.put.length, 0);
});
test('a pasted uncertain name with ships, a count or a keyword stays and asks', () => {
  const r = rig();
  for (const t of ['Keba Sabre', 'Keba +5', 'Keba nv']) r.say(t, { channel: null, speaker: '' });
  assert.equal(r.app.rows().length, 3);
  assert.ok(r.app.rows().every(x => x.parsed.confidence === 'ambiguous'));
});
test('a pasted clr on an uncertain name stays and asks, and the click closes the system', () => {
  const r = rig();
  r.say('G95F-H +1');
  r.say('Keba clr', { channel: null, speaker: '' });
  const row = r.app.rows()[0];
  assert.equal(row.parsed.kind, 'clear'); assert.equal(row.parsed.confidence, 'ambiguous');
  const puts = r.put.length;
  r.app.pickCandidate(row.id, row.parsed.candidates[0]);
  assert.equal(r.put.length, puts, 'the click puts no marker up');
  assert.deepEqual(r.removed, [`s${u.ids[row.parsed.candidates[0]]}`]);
});
test('the same uncertain chatter from a channel stays: the user picked that channel', () => {
  const r = rig();
  r.say('call Tama at noon about the lease');
  assert.equal(r.app.rows().length, 1);
});
test('with no speaker no line follows another: a copied word changes nothing', () => {
  const r = rig();
  r.say('G95F-H +5', { channel: null, speaker: '' });
  r.step(60_000);
  for (const t of ['clear', '3 hurricane', 'sorry wrong gate']) r.say(t, { channel: null, speaker: '' });
  assert.equal(r.app.rows().length, 1); assert.equal(r.app.openCount(), 1); assert.equal(r.put.length, 1);
});
test('a pasted chat line keeps its log time: age and the follow-up window come from it', () => {
  const r = rig();
  const stamp = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace(/-/g, '.').replace('T', ' ');
  const line = (ms: number, text: string): string => `[ ${stamp(ms)} ] Pilot1 > ${text}`;
  r.say(line(T0 - 600_000, 'G95F-H +1'), { channel: null, speaker: '' });
  assert.equal(r.app.rows()[0].at, T0 - 600_000);
  r.say(line(T0 - 300_000, '3 hurricane'), { channel: null, speaker: '' });
  assert.equal(r.app.rows().length, 1, '5 minutes later is no follow-up');
  r.say(line(T0 - 540_000, '3 hurricane'), { channel: null, speaker: '' });
  assert.equal(r.app.rows().length, 2, 'one minute after the report is');
});
test('an old pasted line shows in the feed and writes nothing', () => {
  const r = rig();
  r.say(`[ ${new Date(T0 - 3_600_000).toISOString().slice(0, 19).replace(/-/g, '.').replace('T', ' ')} ] Pilot1 > G95F-H +1`, { channel: null, speaker: '' });
  assert.equal(r.app.rows().length, 1); assert.equal(r.put.length, 0); assert.equal(r.app.openCount(), 0);
});
test('a late click settles the row and writes nothing', () => {
  const r = rig();
  r.say(ambiguousLine);
  r.step(900_000);
  const row = r.app.rows()[0];
  r.app.pickCandidate(row.id, row.parsed.candidates[0]);
  assert.equal(r.app.rows()[0].parsed.confidence, 'exact'); assert.equal(r.put.length, 0);
});
test('EVE System lines in a paste are not reports', () => {
  const r = rig();
  assert.deepEqual(r.say('[ 2026.10.30 12:33:45 ] EVE System > Channel changed to Local : G95F-H', { channel: null, speaker: '' }), { kind: 'other' });
  assert.equal(r.put.length, 0);
});
test('C9: with the log behind the PC clock a tick does not cost the speaker their system, and the row keeps the log time', () => {
  const r = rig();
  const said = (text: string) => r.app.intake(text, { channel: CH, speaker: 'Pilot1', at: r.now() - 300_000 });
  said('G95F-H +1');
  assert.equal(r.app.rows()[0].at, r.now() - 300_000);
  assert.equal(r.put.at(-1)!.expiresAt, r.now() + 900_000, 'expiry still runs from receipt');
  r.app.tick();
  r.step(1000);
  said('3 hurricane');
  assert.equal(r.app.rows().length, 2);
});
test('C9: a click on a line with a skewed log time still lets the speaker follow up', () => {
  const r = rig();
  const said = (text: string) => r.app.intake(text, { channel: CH, speaker: 'Pilot1', at: r.now() - 300_000 });
  said(ambiguousLine);
  const row = r.app.rows()[0];
  r.app.pickCandidate(row.id, row.parsed.candidates[0]);
  assert.equal(r.put.at(-1)!.expiresAt, r.now() + 900_000);
  r.step(1000);
  said('3 hurricane');
  assert.equal(r.app.rows().length, 2);
});
const pastedAt = (r: ReturnType<typeof rig>, text: string, ago: number): void => { r.app.intake(`[ ${new Date(r.now() - ago).toISOString().slice(0, 19).replace(/-/g, '.').replace('T', ' ')} ] Pilot1 > ${text}`, { channel: null, speaker: '', at: r.now() }); };
test('an old pasted line expires 15 minutes after it was said, not after the paste', () => {
  const r = rig();
  pastedAt(r, 'G95F-H +5', 840_000);
  assert.equal(r.put.at(-1)!.expiresAt, T0 - 840_000 + 900_000);
});
test('a pasted clr older than the live report closes nothing', () => {
  const r = rig();
  r.say('G95F-H +5');
  const n = r.put.length;
  pastedAt(r, 'G95F-H clr', 300_000);
  assert.equal(r.put.length, n); assert.equal(r.app.openCount(), 1);
  assert.equal(r.app.rows().length, 2, 'the feed still shows it');
});
test('a pasted report older than the clr does not reopen the system', () => {
  const r = rig();
  r.say('G95F-H +5'); r.step(60_000); r.say('G95F-H clr');
  const n = r.put.length;
  pastedAt(r, 'G95F-H +5', 600_000);
  assert.equal(r.put.length, n); assert.equal(r.app.openCount(), 0);
});
test('a channel report older than the clr, delivered after it, stays off the map and in the feed', () => {
  const r = rig();
  r.say('G95F-H +5'); r.step(60_000); r.say('G95F-H clr');
  const n = r.put.length, listed = r.app.rows().length;
  r.app.intake('G95F-H +1', { channel: 'I. Other', speaker: 'Pilot2', at: r.now() - 1_000 });
  assert.equal(r.put.length, n); assert.equal(r.app.openCount(), 0);
  assert.equal(r.app.rows().length, listed + 1);
  r.app.intake('G95F-H +1', { channel: 'I. Other', speaker: 'Pilot2', at: r.now() });
  assert.equal(r.app.openCount(), 1, 'a report as new as the clr opens it again');
});
test('a pasted line newer than the news on the map still counts', () => {
  const r = rig();
  r.say('G95F-H +1'); r.step(120_000);
  pastedAt(r, 'G95F-H +5', 60_000);
  assert.equal(r.put.at(-1)!.count, 5);
});
test('C9: a log time ahead of the PC clock never shows in the future', () => {
  const r = rig();
  r.app.intake('G95F-H +1', { channel: CH, speaker: 'Pilot1', at: r.now() + 300_000 });
  assert.equal(r.app.rows()[0].at, r.now());
});
test('a bare clr on a system that is not open writes nothing, and does not renew the window', () => {
  const r = rig();
  r.say('G95F-H +1');
  r.say('G95F-H clr');
  const n = r.put.length;
  r.say('clr');
  assert.equal(r.put.length, n);
  const c = rig();
  c.say('G95F-H +1');
  c.step(100_000); c.say('clr');
  c.say('G95F-H +1', { speaker: 'Pilot2' });
  c.step(100_000); c.say('clr');
  assert.equal(c.app.openCount(), 1, 'the first clr did not renew the window');
});
test('C1: a one-candidate name reaches regions, a follow-up and a pasted line do not', () => {
  const r = rig();
  const seen = (): number => Object.values(((r.regions.toJSON() as { channels: Record<string, Record<string, number>> }).channels[CH] ?? {})).reduce((a, b) => a + b, 0);
  r.say('G95F-H +1');
  assert.equal(seen(), 1);
  r.say(ambiguousLine, { speaker: 'Pilot2' });
  assert.equal(seen(), 2, 'a plain word counts while it is uncertain');
  r.say('3 hurricane');
  assert.equal(seen(), 2);
  r.say('G95F-H +1', { channel: null });
  assert.equal(seen(), 2);
  r.say('G95F-H +2');
  r.say('G95F-H +3');
  assert.equal(seen(), 4, 'a name said again counts again');
});
test('regions are saved at most every 60 s, and only when they changed', () => {
  const r = rig();
  r.app.tick();
  assert.equal(r.saved.length, 0);
  r.say('G95F-H +1');
  r.app.tick();
  assert.equal(r.saved.length, 1);
  r.say('YZS5-4 +1', { speaker: 'Pilot2' });
  r.step(30_000); r.app.tick();
  assert.equal(r.saved.length, 1);
  r.step(30_000); r.app.tick();
  assert.equal(r.saved.length, 2);
  r.step(120_000); r.app.tick();
  assert.equal(r.saved.length, 2);
});
test('only region counts reach storage: no line, no pilot', () => {
  const r = rig();
  r.say('G95F-H  Secretname +3 hurricane', { speaker: 'Hiddenperson' });
  r.app.tick();
  const text = JSON.stringify(r.saved).toLowerCase();
  assert.ok(!text.includes('secretname') && !text.includes('hiddenperson') && !text.includes('hurricane'));
});
test('tick: expiry removes the marker', () => {
  const r = rig();
  r.say('G95F-H +1');
  r.step(899_000); r.app.tick();
  assert.deepEqual(r.removed, []);
  r.step(1_000); r.app.tick();
  assert.deepEqual(r.removed, [`s${GID}`]);
  assert.equal(r.app.rows().length, 1, 'the feed keeps the line');
});
test('clr takes the marker off the map at once, and the feed keeps the line', () => {
  const r = rig();
  r.say('G95F-H +1');
  r.say('G95F-H clr');
  assert.deepEqual(r.removed, [`s${GID}`]);
  assert.equal(r.put.length, 1, 'no marker went up for the clr');
  assert.equal(r.app.openCount(), 0);
  assert.equal(r.app.rows().length, 2, 'the feed keeps both lines');
});
test('clr with nothing open puts nothing on the map', () => {
  const r = rig();
  r.say('G95F-H clr');
  assert.equal(r.put.length, 0);
});
test('the whole layer holds no cleared system', async () => {
  const r = rig();
  await r.app.start();
  r.say('G95F-H +1');
  r.say('G95F-H clr');
  assert.deepEqual(r.all()!(), []);
});
test('the feed holds at most 2000 rows, newest first, oldest dropped', () => {
  const r = rig();
  for (let i = 0; i < 2005; i++) r.say('G95F-H +1');
  const rows = r.app.rows();
  assert.equal(rows.length, 2000);
  assert.equal(rows[0].id - rows[1999].id, 1999);
  assert.equal(rows[0].id, 2005);
});
test('a Local list asks for its system and writes nothing before it has one', () => {
  const r = rig({ local: true });
  const res = r.say('Pilot One\nPilot Two\nPilot Three', { channel: null });
  assert.deepEqual(res, { kind: 'local', count: 3, system: -1 });
  assert.equal(r.put.length, 0); assert.equal(r.app.rows().length, 0);
  r.app.addLocal(G, 3, r.now());
  assert.equal(r.put.length, 1); assert.equal(r.put[0].kind, 'report'); assert.equal(r.put[0].count, 3);
});
test('a Local list that names a system takes it from the text', () => {
  const r = rig({ local: true });
  assert.deepEqual(r.say('G95F-H\nPilot One\nPilot Two', { channel: null }), { kind: 'local', count: 2, system: G });
  assert.equal(r.put[0].count, 2);
});
test('every change tells the page once', () => {
  const r = rig(); let n = 0;
  r.app.onChange(() => { n++; });
  r.say('G95F-H +1\nignored', { channel: null });
  assert.equal(n, 1);
});
