import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_TONE, DEFAULT_VOLUME, NO_TONE, TONE_IDS, playTone, type ToneId } from '../src/app/sound.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const settings = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8')).contributes.settings.properties;
const sounds = join(root, 'static', 'sounds');
const file = (id: string): Buffer => readFileSync(join(sounds, `${id}.ogg`));

/** Seconds of an Ogg Vorbis file: the last page's granule position over the sample rate in the identification header. */
function seconds(b: Buffer): number {
  const rate = b.readUInt32LE(b.indexOf(Buffer.from('\x01vorbis', 'latin1')) + 12);
  return Number(b.readBigInt64LE(b.lastIndexOf('OggS') + 6)) / rate;
}

class FakeSource {
  buffer: unknown = null;
  started = 0;
  stopped = 0;
  onended: (() => void) | null = null;
  connect<T>(n: T): T { return n; }
  start() { this.started++; }
  stop() { this.stopped++; }
}
class FakeGain {
  gain = { value: 1 };
  connect<T>(n: T): T { return n; }
}
const sources: FakeSource[] = [], gains: FakeGain[] = [];
let decoded = 0, state = 'running';
class FakeContext {
  get state() { return state; }
  destination = {};
  createBufferSource() { const n = new FakeSource(); sources.push(n); return n; }
  createGain() { const n = new FakeGain(); gains.push(n); return n; }
  async decodeAudioData(b: ArrayBuffer) { decoded++; return { bytes: b.byteLength }; }
  async resume() { /* running already */ }
}
(globalThis as { AudioContext?: unknown }).AudioContext = FakeContext;

let fetched: string[] = [], answer: 'ok' | 'gone' = 'ok';
(globalThis as { fetch?: unknown }).fetch = async (url: string) => {
  fetched.push(url);
  return { ok: answer === 'ok', status: answer === 'ok' ? 200 : 404, arrayBuffer: async () => new ArrayBuffer(8) };
};

test('both alarms offer every sound, the quiet one with No sound first, and each has Play', () => {
  assert.deepEqual(settings.alarmTone.enum, [...TONE_IDS]);
  assert.equal(settings.alarmTone['x-enumLabels'].length, TONE_IDS.length);
  assert.equal(settings.alarmTone.default, DEFAULT_TONE);
  assert.deepEqual(settings.alarmQuietTone.enum, [NO_TONE, ...TONE_IDS]);
  assert.deepEqual(settings.alarmQuietTone['x-enumLabels'], ['No sound', ...settings.alarmTone['x-enumLabels']]);
  assert.equal(settings.alarmQuietTone.default, NO_TONE, 'a quiet alarm stays silent until the user picks a sound');
  assert.equal(settings.alarmTone['x-preview'], true);
  assert.equal(settings.alarmQuietTone['x-preview'], true);
  assert.deepEqual([settings.alarmVolume.default, settings.alarmVolume.minimum, settings.alarmVolume.maximum], [DEFAULT_VOLUME, 10, 100]);
});
test('there is one file for each sound and no other', () => {
  assert.deepEqual(readdirSync(sounds).sort(), TONE_IDS.map(id => `${id}.ogg`).sort());
});
test('every sound is one short Ogg Vorbis file, about a second at most', () => {
  for (const id of TONE_IDS) {
    const b = file(id);
    assert.equal(b.subarray(0, 4).toString('latin1'), 'OggS', id);
    assert.ok(b.includes(Buffer.from('\x01vorbis', 'latin1')), `${id} is Vorbis`);
    assert.ok(b.length <= 64 * 1024, `${id} is ${b.length} bytes`);
    const s = seconds(b);
    assert.ok(s >= 0.2 && s <= 1.2, `${id} lasts ${s} s`);
  }
});
test('a sound is fetched and decoded once, and every play sets its own volume', async () => {
  fetched = []; decoded = 0;
  assert.equal(await playTone('siren', 100), true);
  assert.equal(await playTone('siren', 50), true);
  assert.deepEqual(fetched, ['sounds/siren.ogg']);
  assert.equal(decoded, 1);
  assert.deepEqual(gains.slice(-2).map(g => g.gain.value), [1, 0.5]);
  assert.equal(sources.at(-1)?.started, 1);
});
test('no volume means the default volume, and no sound the default sound', async () => {
  fetched = [];
  assert.equal(await playTone(), true);
  assert.equal(gains.at(-1)?.gain.value, DEFAULT_VOLUME / 100);
  assert.deepEqual(fetched, DEFAULT_TONE === 'siren' ? [] : [`sounds/${DEFAULT_TONE}.ogg`]);
});
test('a new sound cuts off the one still playing, so a run of alarms never piles up', async () => {
  await playTone('klaxon', 100);
  const first = sources.at(-1)!;
  await playTone('klaxon', 100);
  assert.equal(first.stopped, 1);
});
test('a quiet alarm never cuts a loud one: it stays silent until that one has ended', async () => {
  await playTone('nuclear', 100);
  const loud = sources.at(-1)!;
  assert.equal(await playTone('chord', 100, true), false);
  assert.equal(loud.stopped, 0);
  assert.equal(sources.at(-1), loud, 'no source was made for the quiet sound');
  loud.onended?.();
  assert.equal(await playTone('chord', 100, true), true);
  assert.equal(sources.at(-1)?.started, 1);
});
test('a loud alarm cuts a quiet one, and a quiet one a quiet one', async () => {
  await playTone('chord', 100, true);
  const first = sources.at(-1)!;
  assert.equal(await playTone('fall', 100, true), true);
  assert.equal(first.stopped, 1);
  const second = sources.at(-1)!;
  assert.equal(await playTone('nuclear', 100), true);
  assert.equal(second.stopped, 1);
  sources.at(-1)!.onended?.();
});
test('a sound that fails to load answers false and is tried again at the next alarm', async () => {
  fetched = []; answer = 'gone';
  assert.equal(await playTone('low', 100), false);
  answer = 'ok';
  assert.equal(await playTone('low', 100), true);
  assert.equal(fetched.length, 2);
});
test('a page with no audio output answers false and throws nothing', async () => {
  state = 'closed';
  assert.equal(await playTone('hit', 100), false);
  state = 'running';
});
