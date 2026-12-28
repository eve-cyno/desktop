import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatChannelState, TileSummaryParams } from '@eve-cyno/plugin-api';
import { App, type MapOutput } from '../src/app/app.js';
import { Live } from '../src/app/live.js';
import { AlarmEngine } from '../src/logic/alarm.js';
import { within } from '../src/logic/distance.js';
import { LocationTracker } from '../src/logic/location.js';
import type { MapMarker } from '../src/logic/markers.js';
import { ChannelRegions } from '../src/logic/regions.js';
import { SystemState } from '../src/logic/state.js';
import { channelsBand, referencesBand } from '../src/pages/bandview.js';
import { bundled, bundledShips } from './bundled.js';

const u = bundled();
const ships = bundledShips();
const T0 = 1_800_000_000_000;
const CH = 'I. Ftn Intel';
const HOME = u.byName.get('g95f-h')!;
const atJumps = (n: number): string => u.names[[...within(u, [HOME], n).entries()].find(([, j]) => j === n)![0]];
const settle = (): Promise<void> => new Promise(r => { setImmediate(r); });

interface Rig { muted?: boolean; missing?: boolean; picks?: string[]; settings?: Record<string, unknown>; refuse?: () => boolean; noChat?: boolean; failSubscribe?: boolean }

async function rig(o: Rig = {}) {
  const c = { t: T0 };
  const put: MapMarker[] = [];
  const writer: MapOutput = { put: m => { put.push(m); }, remove: () => undefined, setAll: () => undefined, state: () => (o.missing === true ? 'missing' : 'ok') };
  const state = new SystemState({ expiryMs: 900_000, clearMs: 300_000, now: () => c.t });
  const app = new App({ universe: u, ships, state, writer, regions: new ChannelRegions(u), now: () => c.t, saveRegions: () => undefined });
  const alarm = new AlarmEngine({ u, now: () => c.t, limitMs: 300_000 });
  let live: Live | undefined;
  const tracker = new LocationTracker({ esiGet: async () => ({ status: 200, body: {} }), characters: async () => [], u, now: () => c.t, onChange: m => live?.onMoved(m) });
  const values: Record<string, unknown> = { homeSystems: 'G95F-H', ...o.settings };
  let changed: (x: { key: string }) => void = () => undefined;
  let play: (p: { key: string; values: Record<string, unknown> }) => void = () => undefined;
  let lines: (b: { lines: { channel: string; at: number; speaker: string; text: string }[]; dropped: number }) => void = () => undefined;
  let picksChanged: (c: string[]) => void = () => undefined;
  const log = { shown: [] as { title: string; body: string; severity: string }[], tones: 0, played: [] as [string, number][], quiet: [] as boolean[], tiles: [] as TileSummaryParams[], systems: [] as number[], picked: 0, subscribed: 0, states: [] as ChatChannelState[], picks: o.picks ?? [CH], failState: false };
  const chat = {
    channels: async () => log.picks,
    pickChannels: async () => { log.picked++; log.picks = ['I. C Ring Intel']; return log.picks; },
    state: async () => { if (log.failState) throw { code: 'unavailable' }; return log.states; },
    subscribe: async (): Promise<true> => { log.subscribed++; if (o.failSubscribe === true && log.subscribed === 1) throw { code: 'sidecar_down' }; return true; },
    onLines: (h: typeof lines) => { lines = h; },
    onChannelsChanged: (h: typeof picksChanged) => { picksChanged = h; },
  };
  let id = 0;
  live = new Live({
    app, state, tracker, alarm, chat: o.noChat === true ? undefined : chat,
    settings: { get: async () => values, onChanged: h => { changed = h; }, onPreview: h => { play = h; } },
    show: async p => { if (o.refuse?.() === true) throw { code: 'rate_limited' }; log.shown.push(p); return { id: `n${++id}`, ...(o.muted === true ? { muted: true } : {}) }; },
    tone: async (id, volume, quiet) => { log.tones++; log.played.push([id, volume]); log.quiet.push(quiet); return true; },
    tile: p => { log.tiles.push(p); },
    showSystem: s => { log.systems.push(s); },
  });
  await live.start();
  const say = async (text: string, speaker = 'Pilot1', channel = CH): Promise<void> => { lines({ lines: [{ channel, at: c.t, speaker, text }], dropped: 0 }); await settle(); };
  const setSetting = async (key: string, value: unknown): Promise<void> => { values[key] = value; changed({ key }); await settle(); };
  const preview = async (key: string, form: Record<string, unknown>): Promise<void> => { play({ key, values: form }); await settle(); };
  return { c, app, live, log, put, say, setSetting, preview, state, tracker, picksChanged: (x: string[]) => { picksChanged(x); } };
}

test('lines reach the feed with channel, speaker and log time', async () => {
  const r = await rig();
  await r.say(`${atJumps(9)} +1 hurricane`, 'Pilot2');
  const row = r.app.rows()[0];
  assert.equal(row.channel, CH); assert.equal(row.speaker, 'Pilot2'); assert.equal(row.at, T0);
});
test('a batch refreshes the page once', async () => {
  const r = await rig();
  let n = 0;
  r.app.onChange(() => { n++; });
  r.app.intakeBatch([{ text: 'G95F-H +1', channel: CH, speaker: 'Pilot1', at: T0 }, { text: 'G95F-H +2', channel: CH, speaker: 'Pilot2', at: T0 }]);
  assert.equal(n, 1);
});
test('EVE System never counts', async () => {
  const r = await rig();
  await r.say('Channel MOTD: G95F-H +3', 'EVE System');
  assert.equal(r.app.rows().length, 0);
});
test('a report 2 jumps from a home system alarms with sound, no pilot in the toast', async () => {
  const r = await rig();
  await r.say(`${atJumps(2)} Pilot9 +3`);
  assert.equal(r.log.shown.length, 1);
  assert.equal(r.log.shown[0].severity, 'alert');
  assert.equal(r.log.shown[0].body, '2 jumps from home: G95F-H');
  assert.ok(!r.log.shown[0].title.includes('Pilot9') && !r.log.shown[0].body.includes('Pilot9'));
  assert.equal(r.log.tones, 1);
});
test('a quiet alarm has no sound', async () => {
  const r = await rig();
  await r.say(`${atJumps(4)} +3`);
  assert.equal(r.log.shown[0].severity, 'attention'); assert.equal(r.log.tones, 0);
});
test('paste never alarms', async () => {
  const r = await rig();
  r.app.intake(`${atJumps(1)} +3`, { channel: null, speaker: '', at: T0 });
  await settle();
  assert.equal(r.log.shown.length, 0);
});
test('a refused alarm plays nothing and the next one says so', async () => {
  let no = true;
  const r = await rig({ refuse: () => no });
  await r.say(`${atJumps(1)} +3`);
  assert.equal(r.log.tones, 0);
  no = false;
  await r.say(`${atJumps(2)} +3`);
  assert.ok(r.log.shown[0].body.endsWith('+1 more'), r.log.shown[0].body);
});
test('a refused alert comes back with its sound once the host can take it', async () => {
  let no = true;
  const r = await rig({ refuse: () => no });
  await r.say(`${atJumps(1)} +3`);
  no = false;
  r.c.t += 10_000;
  r.live.tick();
  await settle();
  assert.equal(r.log.shown.length, 1); assert.equal(r.log.tones, 1);
});
test('no answer about the channels is deaf, not the last good word', async () => {
  const r = await rig();
  r.log.states = [{ channel: CH, following: true, lastLineAt: T0 }];
  await r.live.pollChannels();
  r.log.failState = true;
  await r.live.pollChannels();
  assert.deepEqual(r.live.channelStates()?.states, []);
});
test('with the map missing the alarm still fires', async () => {
  const r = await rig({ missing: true });
  await r.say(`${atJumps(1)} +3`);
  assert.equal(r.log.shown.length, 1); assert.equal(r.put.length, 1);
});
test('a clr closes the system and takes its dots away', async () => {
  const r = await rig();
  await r.say(`${atJumps(9)} +3`);
  await r.say(`${atJumps(9)} clr`);
  assert.equal(r.app.openCount(), 0);
  assert.equal(r.put.length, 1, 'the clr puts no marker up');
  assert.equal(r.log.shown.length, 0);
});
test('a click on a notification shows its system in the feed', async () => {
  const r = await rig();
  const sys = atJumps(2);
  await r.say(`${sys} +3`);
  r.live.onOpened('n1');
  assert.deepEqual(r.log.systems, [u.byName.get(sys.toLowerCase())]);
  assert.equal(r.app.rowOf(r.log.systems[0])?.line, `${sys} +3`);
  r.live.onOpened('someone else');
  assert.equal(r.log.systems.length, 1);
});
test('settings apply without a restart', async () => {
  const r = await rig();
  await r.setSetting('alarmLoudJumps', 0);
  await r.setSetting('alarmQuietJumps', 0);
  await r.say(`${atJumps(1)} +3`);
  assert.equal(r.log.shown.length, 0, 'out of range now');
  await r.setSetting('alarmQuietJumps', 3);
  await r.say(`${atJumps(2)} +3`);
  assert.equal(r.log.shown[0].severity, 'attention');
  await r.setSetting('alarmLoudJumps', 3);
  await r.setSetting('alarmSound', false);
  await r.say(`${atJumps(3)} +3`);
  assert.equal(r.log.shown[1].severity, 'alert'); assert.equal(r.log.tones, 0);
});
test('a muted Intel plays no sound (the host files the notice as read)', async () => {
  const r = await rig({ muted: true });
  await r.say(`${atJumps(1)} +1`);
  assert.equal(r.log.shown.length, 1); assert.deepEqual(r.log.played, []); assert.equal(r.log.tones, 0);
});
test('a loud alarm plays the chosen sound at the chosen volume', async () => {
  const r = await rig({ settings: { alarmTone: 'siren', alarmVolume: 40 } });
  await r.say(`${atJumps(1)} +1`);
  assert.deepEqual(r.log.played, [['siren', 40]]);
});
test('with nothing chosen a loud alarm plays the default sound at full volume', async () => {
  const r = await rig();
  await r.say(`${atJumps(1)} +1`);
  assert.deepEqual(r.log.played, [['nuclear', 100]]);
});
test('a quiet alarm plays the quiet sound, and a loud one the loud sound', async () => {
  const r = await rig({ settings: { alarmTone: 'siren', alarmQuietTone: 'chord', alarmVolume: 60 } });
  await r.say(`${atJumps(3)} +1`);
  assert.deepEqual(r.log.played, [['chord', 60]]);
  await r.say(`${atJumps(1)} +1`);
  assert.deepEqual(r.log.played.at(-1), ['siren', 60]);
  assert.deepEqual(r.log.quiet, [true, false], 'only the quiet alarm gives way to a loud sound');
});
test('a quiet alarm is silent until a quiet sound is picked', async () => {
  const r = await rig({ settings: { alarmTone: 'siren' } });
  await r.say(`${atJumps(3)} +1`);
  assert.equal(r.log.shown.length, 1);
  assert.deepEqual(r.log.played, []);
});
test('the sound switch silences both alarms', async () => {
  const r = await rig({ settings: { alarmSound: false, alarmQuietTone: 'chord' } });
  await r.say(`${atJumps(3)} +1`);
  await r.say(`${atJumps(1)} +1`);
  assert.equal(r.log.shown.length, 2);
  assert.deepEqual(r.log.played, []);
});
test('a jump range past 10 works: no upper limit', async () => {
  const r = await rig({ settings: { alarmQuietJumps: 30 } });
  await r.say(`${atJumps(25)} +1`);
  assert.equal(r.log.shown.length, 1);
  assert.equal(r.log.shown[0].severity, 'attention');
});
test('a sound or volume the page does not know falls back to the default', async () => {
  const r = await rig({ settings: { alarmTone: 'gone', alarmVolume: 'loud' } });
  await r.say(`${atJumps(1)} +1`);
  assert.deepEqual(r.log.played, [['nuclear', 100]]);
});
test('a volume out of range is held to the range', async () => {
  const r = await rig({ settings: { alarmVolume: 900 } });
  await r.say(`${atJumps(1)} +1`);
  assert.deepEqual(r.log.played, [['nuclear', 100]]);
});
test('saving a sound makes no noise: only Play does, and the next alarm uses it', async () => {
  const r = await rig();
  await r.setSetting('alarmTone', 'klaxon');
  await r.setSetting('alarmVolume', 30);
  assert.deepEqual(r.log.played, []);
  await r.say(`${atJumps(1)} +1`);
  assert.deepEqual(r.log.played, [['klaxon', 30]]);
});
test('Play sounds the pick and the volume of the form, saved or not, and raises no alarm', async () => {
  const r = await rig({ settings: { alarmTone: 'siren', alarmVolume: 40 } });
  await r.preview('alarmQuietTone', { alarmTone: 'siren', alarmQuietTone: 'chord', alarmVolume: 70 });
  await r.preview('alarmTone', { alarmTone: 'klaxon', alarmQuietTone: 'chord', alarmVolume: 70 });
  assert.deepEqual(r.log.played, [['chord', 70], ['klaxon', 70]]);
  assert.deepEqual(r.log.quiet, [false, false], 'Play is a press: it is heard whatever plays');
  await r.preview('alarmTone', { alarmTone: 'klaxon', alarmVolume: Number.NaN });
  assert.deepEqual(r.log.played.at(-1), ['klaxon', 100], 'letters in the volume field still play');
  assert.equal(r.log.shown.length, 0);
  await r.say(`${atJumps(1)} +1`);
  assert.deepEqual(r.log.played.at(-1), ['siren', 40], 'Play stores nothing');
});
test('Play on No sound or on a sound the page does not know plays nothing', async () => {
  const r = await rig();
  await r.preview('alarmQuietTone', { alarmQuietTone: 'none', alarmVolume: 50 });
  await r.preview('alarmTone', { alarmTone: 'gone', alarmVolume: 50 });
  assert.deepEqual(r.log.played, []);
});
test('a volume in the form that is empty or out of range is held to the range', async () => {
  const r = await rig();
  await r.preview('alarmTone', { alarmTone: 'siren', alarmVolume: 900 });
  await r.preview('alarmTone', { alarmTone: 'siren', alarmVolume: 1 });
  await r.preview('alarmTone', { alarmTone: 'siren' });
  assert.deepEqual(r.log.played, [['siren', 100], ['siren', 10], ['siren', 100]]);
});
test('expiryMinutes applies to new reports', async () => {
  const r = await rig({ settings: { expiryMinutes: 1 } });
  await r.say(`${atJumps(9)} +3`);
  r.c.t += 61_000;
  r.state.tick();
  assert.equal(r.app.openCount(), 0);
  await r.setSetting('expiryMinutes', 240);
  await r.say(`${atJumps(9)} +3`);
  r.c.t += 61_000;
  r.state.tick();
  assert.equal(r.app.openCount(), 1);
});
test('editing the home systems fires nothing and names what is no system', async () => {
  const r = await rig({ settings: { homeSystems: '' } });
  await r.say(`${atJumps(1)} +3`);
  assert.equal(r.log.shown.length, 0);
  await r.setSetting('homeSystems', 'G95F-H\nNo Such Place');
  assert.equal(r.log.shown.length, 0);
  assert.deepEqual(r.live.unknownHomes(), ['No Such Place']);
});
test('the pick button asks the host and the picks come back', async () => {
  const r = await rig({ picks: [] });
  assert.deepEqual(r.live.channelStates()?.picks, []);
  await r.live.pick();
  assert.equal(r.log.picked, 1);
  assert.deepEqual(r.live.channelStates()?.picks, ['I. C Ring Intel']);
});
test('a pick change from elsewhere reaches the band', async () => {
  const r = await rig();
  r.log.states = [{ channel: 'X', following: true, lastLineAt: null }];
  r.picksChanged(['X']);
  await settle();
  assert.deepEqual(r.live.channelStates(), { picks: ['X'], states: r.log.states });
});
test('a line proves the channel is followed before the next poll', async () => {
  const r = await rig();
  r.log.states = [{ channel: CH, following: false, lastLineAt: null }];
  await r.live.pollChannels();
  await r.say(`${atJumps(9)} +3`);
  assert.deepEqual(r.live.channelStates()?.states, [{ channel: CH, following: true, lastLineAt: T0 }]);
});
test('a failed subscribe leaves the page working and is tried again', async () => {
  const r = await rig({ failSubscribe: true });
  assert.equal(r.log.subscribed, 1);
  await r.live.pollChannels();
  assert.equal(r.log.subscribed, 2);
  await r.live.pollChannels();
  assert.equal(r.log.subscribed, 2);
});
test('no chat at all: no channels in the band, the rest works', async () => {
  const r = await rig({ noChat: true });
  assert.equal(r.live.channelStates(), null);
  r.live.tick();
  assert.equal(r.log.tiles.length, 1);
});
test('the tile names the nearest report and changes only when it should', async () => {
  const r = await rig();
  r.live.tick();
  assert.deepEqual(r.log.tiles.at(-1), { lines: ['0 open reports'], severity: 'normal' });
  await r.say(`${atJumps(4)} +3 Pilot9`);
  await r.say(`${atJumps(2)} +1 Pilot9`);
  r.live.tick();
  const t = r.log.tiles.at(-1)!;
  assert.equal(t.severity, 'alert'); assert.equal(t.badge, '2');
  assert.ok(t.lines![0].includes(atJumps(2)));
  assert.ok(!JSON.stringify(t).includes('Pilot9'));
  const n = r.log.tiles.length;
  r.live.tick();
  assert.equal(r.log.tiles.length, n);
});

const st = (channel: string, following: boolean, lastLineAt: number | null): ChatChannelState => ({ channel, following, lastLineAt });

test('channels: none, deaf, partly deaf, listening, quiet', () => {
  assert.deepEqual(channelsBand([], [], T0), { state: 'none', value: 'No channels', sub: 'Pick the intel channels to read.' });
  assert.deepEqual(channelsBand([CH], [st(CH, false, null)], T0), { state: 'deaf', value: 'Not listening', sub: 'Turn on Log Chat to File, or join the channel.' });
  assert.deepEqual(channelsBand([CH], [], T0).state, 'deaf');
  assert.deepEqual(channelsBand(['A', 'B'], [st('A', true, T0), st('B', false, null)], T0), { state: 'deaf', value: '1 of 2 listening', sub: 'Not listening: B' });
  assert.deepEqual(channelsBand(['A', 'B'], [st('A', true, T0 - 1000), st('B', true, null)], T0), { state: 'listening', value: '2 listening', sub: 'A, B' });
  assert.deepEqual(channelsBand([CH], [st(CH, true, T0 - 42 * 60_000)], T0), { state: 'quiet', value: '1 quiet', sub: 'Last line 42 min ago' });
  assert.deepEqual(channelsBand([CH], [st(CH, true, null)], T0), { state: 'quiet', value: '1 quiet', sub: 'No line since the start.' });
});
test('references: none, ok, problem; an offline character is no problem', () => {
  const me = { label: 'Test Pilot Alpha', system: 1, kind: 'character' as const }, home = { label: 'Jita', system: 2, kind: 'home' as const };
  assert.equal(referencesBand([], [], []).state, 'none');
  assert.deepEqual(referencesBand([], [{ label: 'Alt', reason: 'offline' }], []), { state: 'none', value: 'No references', sub: 'No character is online.' });
  assert.deepEqual(referencesBand([me, home], [{ label: 'Alt', reason: 'offline' }], []), { state: 'ok', value: '1 character, 1 home', sub: 'Test Pilot Alpha, home: Jita' });
  assert.deepEqual(referencesBand([me], [{ label: 'Alt', reason: 'reauth' }], []), { state: 'problem', value: '1 character', sub: 'Alt: sign in again' });
  assert.deepEqual(referencesBand([], [], ['Nowhere']), { state: 'problem', value: 'No references', sub: 'Nowhere: unknown system' });
});
