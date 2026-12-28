import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { FakeFiles, CHUNK_MAX_BYTES, STREAM_MAX_BYTES } from './fakes/files.js';

// The stream-save fake keeps the rules of host/src/files.ts (API 1.13.0).
const code = async (p: Promise<unknown>): Promise<string> => p.then(() => '', (e: { code?: string }) => e.code ?? 'no code');
const bytes = (n: number, v = 1): Uint8Array => new Uint8Array(n).fill(v);
const open = async (f: FakeFiles, name = 'out.csv'): Promise<void> => { f.gesture(); assert.equal(await f.beginSave({ suggestedName: name, extensions: ['csv'] }), true); };

test('a stream writes nothing until endSave, then logs one file with all the bytes in order', async () => {
  const f = new FakeFiles();
  await open(f);
  await f.writeChunk({ data: new TextEncoder().encode('a,b\n') });
  await f.writeChunk({ data: new TextEncoder().encode('1,2\n') });
  assert.equal(f.files.length, 0);
  assert.equal(f.streamBytes, 8);
  await f.endSave();
  assert.equal(f.files.length, 1);
  assert.equal(f.files[0]!.name, 'out.csv');
  assert.equal(f.files[0]!.text(), 'a,b\n1,2\n');
  assert.equal(f.streamOpen, false);
});
test('the file name follows the dialog rules: extension added, bad names are bad_params before any credit is spent', async () => {
  const f = new FakeFiles();
  f.gesture();
  await f.beginSave({ suggestedName: 'assets', extensions: ['csv', 'txt'] });
  assert.deepEqual(f.dialogs, ['assets.csv']);
  await f.abortSave();
  f.gesture();
  for (const bad of ['', '.hidden', 'a/b.csv', 'x.exe', 'trail.', 'CON', 'nul.txt', 'a'.repeat(65), 'a‮b.csv']) {
    assert.equal(await code(f.beginSave({ suggestedName: bad, extensions: ['csv'] })), 'bad_params', bad);
  }
  assert.equal(await code(f.beginSave({ suggestedName: 'a.csv', extensions: ['exe'] })), 'bad_params');
  assert.equal(await code(f.beginSave({ suggestedName: 'a.csv', extensions: [] })), 'bad_params');
  assert.equal(f.gestures, 1, 'a refused name spends no credit');
});
test('no gesture: not_permitted and no dialog; the credit is spent by a dialog, also a cancelled one', async () => {
  const f = new FakeFiles();
  assert.equal(await code(f.beginSave({ suggestedName: 'a.csv' })), 'not_permitted');
  assert.deepEqual(f.dialogs, []);
  f.gesture();
  f.answer = null;
  assert.equal(await f.beginSave({ suggestedName: 'a.csv' }), false);
  assert.equal(f.streamOpen, false);
  assert.equal(await code(f.beginSave({ suggestedName: 'a.csv' })), 'not_permitted');
});
test('one stream at a time: a second beginSave is rate_limited before any dialog or credit', async () => {
  const f = new FakeFiles();
  await open(f);
  f.gesture();
  assert.equal(await code(f.beginSave({ suggestedName: 'two.csv' })), 'rate_limited');
  assert.equal(f.dialogs.length, 1);
  assert.equal(f.gestures, 1);
});
test('chunk: over 1 MiB is too_large and the stream stays open; exactly 1 MiB passes; a non-Uint8Array is bad_params', async () => {
  const f = new FakeFiles();
  await open(f);
  assert.equal(await code(f.writeChunk({ data: bytes(CHUNK_MAX_BYTES + 1) })), 'too_large');
  assert.equal(f.streamOpen, true);
  assert.equal(await code(f.writeChunk({ data: 'text' as unknown as Uint8Array })), 'bad_params');
  assert.equal(await code(f.writeChunk({ data: new Uint16Array(2) as unknown as Uint8Array })), 'bad_params');
  await f.writeChunk({ data: bytes(CHUNK_MAX_BYTES) });
  await f.endSave();
  assert.equal(f.files[0]!.size, CHUNK_MAX_BYTES);
});
test('a view is written as its viewed part only', async () => {
  const f = new FakeFiles();
  await open(f);
  await f.writeChunk({ data: new Uint8Array([9, 9, 1, 2, 3, 9]).subarray(2, 5) });
  await f.endSave();
  assert.deepEqual([...f.files[0]!.bytes], [1, 2, 3]);
});
test('512 MiB cap: the chunk that would pass it is too_large, the stream is closed and nothing is written', async () => {
  const f = new FakeFiles({ retain: false });
  await open(f);
  const mib = bytes(CHUNK_MAX_BYTES);
  for (let i = 0; i < STREAM_MAX_BYTES / CHUNK_MAX_BYTES; i++) await f.writeChunk({ data: mib });
  assert.equal(f.streamBytes, STREAM_MAX_BYTES);
  assert.equal(await code(f.writeChunk({ data: bytes(1) })), 'too_large');
  assert.equal(f.streamOpen, false);
  assert.equal(await code(f.endSave()), 'unavailable');
  assert.equal(f.files.length, 0);
});
test('a stream of exactly the cap is accepted; retain false keeps size and sha256 only', async () => {
  const f = new FakeFiles({ retain: false, capBytes: 3 * CHUNK_MAX_BYTES });
  await open(f);
  for (let i = 0; i < 3; i++) await f.writeChunk({ data: bytes(CHUNK_MAX_BYTES, i + 1) });
  await f.endSave();
  const want = createHash('sha256');
  for (let i = 0; i < 3; i++) want.update(bytes(CHUNK_MAX_BYTES, i + 1));
  assert.equal(f.files[0]!.size, 3 * CHUNK_MAX_BYTES);
  assert.equal(f.files[0]!.sha256, want.digest('hex'));
  assert.equal(f.files[0]!.bytes.byteLength, 0);
});
test('abortSave drops the stream, writes nothing, and resolves with no stream open', async () => {
  const f = new FakeFiles();
  await open(f);
  await f.writeChunk({ data: bytes(10) });
  await f.abortSave();
  assert.equal(f.streamOpen, false);
  assert.equal(f.files.length, 0);
  await f.abortSave();
  assert.equal(await code(f.writeChunk({ data: bytes(1) })), 'unavailable');
  assert.equal(await code(f.endSave()), 'unavailable');
});
test('after endSave there is no stream: writeChunk and endSave are unavailable', async () => {
  const f = new FakeFiles();
  await open(f);
  await f.endSave();
  assert.equal(await code(f.writeChunk({ data: bytes(1) })), 'unavailable');
  assert.equal(await code(f.endSave()), 'unavailable');
  assert.equal(f.files.length, 1);
});
test('a failed write closes the stream and nothing is written; a new stream works after it', async () => {
  const f = new FakeFiles();
  await open(f);
  await f.writeChunk({ data: bytes(5) });
  f.failAt('write');
  assert.equal(await code(f.writeChunk({ data: bytes(5) })), 'unavailable');
  assert.equal(f.streamOpen, false);
  assert.equal(await code(f.endSave()), 'unavailable');
  assert.equal(f.files.length, 0);
  await open(f, 'again.csv');
  await f.endSave();
  assert.deepEqual(f.files.map((x) => x.name), ['again.csv']);
});
test('a failed endSave leaves nothing behind', async () => {
  const f = new FakeFiles();
  await open(f);
  await f.writeChunk({ data: bytes(5) });
  f.failAt('end');
  assert.equal(await code(f.endSave()), 'unavailable');
  assert.equal(f.streamOpen, false);
  assert.equal(f.files.length, 0);
});
test('backpressure: a call while a chunk is unfinished is rate_limited and changes nothing', async () => {
  const f = new FakeFiles();
  await open(f);
  const release = f.stall();
  const first = f.writeChunk({ data: bytes(10) });
  assert.equal(await code(f.writeChunk({ data: bytes(10) })), 'rate_limited');
  assert.equal(await code(f.endSave()), 'rate_limited');
  release();
  await first;
  assert.equal(f.streamBytes, 10);
  await f.endSave();
  assert.equal(f.files[0]!.size, 10);
});
test('stop(): the plugin stopped; the open stream is dropped and nothing is written', async () => {
  const f = new FakeFiles();
  await open(f);
  await f.writeChunk({ data: bytes(3) });
  f.stop();
  assert.equal(f.streamOpen, false);
  assert.equal(f.files.length, 0);
});
test('saveText: gesture, 1 MiB cap, valid Unicode, cancel; logs the text as UTF-8 with no BOM', async () => {
  const f = new FakeFiles();
  assert.equal(await code(f.saveText({ suggestedName: 'r.txt', text: 'x' })), 'not_permitted');
  f.gesture(4);
  assert.equal(await f.saveText({ suggestedName: 'r.txt', text: 'zażółć\n' }), true);
  assert.equal(f.files[0]!.text(), 'zażółć\n');
  assert.equal(f.files[0]!.bytes[0], 0x7a);
  assert.equal(await code(f.saveText({ suggestedName: 'r.txt', text: 'x'.repeat(CHUNK_MAX_BYTES + 1) })), 'too_large');
  assert.equal(await code(f.saveText({ suggestedName: 'r.txt', text: 'a\ud800b' })), 'bad_params');
  f.answer = null;
  assert.equal(await f.saveText({ suggestedName: 'r.txt', text: 'x' }), false);
  assert.equal(f.files.length, 1);
});
