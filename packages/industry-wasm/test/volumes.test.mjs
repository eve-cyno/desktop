// The Volumes op (engine 2.7.0 and later): the typed client sends it as "Volumes", and the real module answers the packaged volume (m3 x 10^4) of the
// types it knows, in id order, leaving out unknown types and types at 0.
//   node --test packages/industry-wasm/test/volumes.test.mjs      (the module test needs dist/, the data checkout at the pinned commit and the SDE)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { missingData, missingDist, missingSde, realClient } from './helpers/engine.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const skip = missingData() || missingDist() || false;

test('client.volumes posts one "Volumes" request line with its params as given', async () => {
  const { IndustryClient } = await import(pathToFileURL(join(here, '..', 'build', 'js', 'packages', 'industry-wasm', 'src', 'client.js')).href);
  const posted = [];
  let worker;
  const client = new IndustryClient({
    workerUrl: 'w.js', idleMs: Infinity,
    createWorker: () => (worker = { onmessage: null, onerror: null, postMessage: (m) => posted.push(m), terminate() {} }),
  });
  const p = client.volumes({ typeIds: [34, 35] });
  worker.onmessage({ data: { t: 'ready', memBytes: 1 } });
  assert.equal(posted[0].line, `{"id":${posted[0].id},"op":"Volumes","params":{"typeIds":[34,35]}}`);
  worker.onmessage({ data: { t: 'res', id: posted[0].id, line: `{"id":${posted[0].id},"ok":true,"result":{"volumes":[]}}`, memBytes: 1 } });
  assert.equal(JSON.stringify(await p), '{"volumes":[]}');
  client.dispose();
});

test('the real engine answers Volumes in id order, once per id, and leaves out an unknown type', { skip: skip || missingSde() || false, timeout: 120_000 }, async () => {
  const { client } = await realClient();
  try {
    const r = await client.volumes({ typeIds: [35, 34, 34, 999999999] });
    assert.deepEqual(r.volumes.map((v) => v.typeId), [34, 35]);
    assert.ok(r.volumes.every((v) => Number.isInteger(v.volumeE4) && v.volumeE4 > 0));
  } finally { client.dispose(); }
});
