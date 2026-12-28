// node --test tools/thera-eye/server.test.mjs: the fake Data API of the Thera UI walk.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

let proc, base;
before(async () => {
  proc = spawn(process.execPath, [fileURLToPath(new URL('./server.mjs', import.meta.url))], { stdio: ['ignore', 'pipe', 'inherit'] });
  const [line] = await once(proc.stdout, 'data');
  base = `http://127.0.0.1:${/^THERA_EYE_READY (\d+)/.exec(String(line))[1]}`;
});
after(() => proc.kill('SIGTERM'));

const scene = (s) => fetch(`${base}/__control`, { method: 'POST', body: JSON.stringify({ scene: s }) });
const ask = (args = { hub: 'all', limit: 50 }) => fetch(`${base}/v1/tool/get_thera_connections`, { method: 'POST', body: JSON.stringify(args) });

test('normal answers the service envelope with live rows', async () => {
  await scene('normal');
  const r = await ask();
  assert.equal(r.status, 200);
  const v = await r.json();
  assert.ok(Array.isArray(v.attribution) && typeof v.result.text === 'string');
  assert.ok(v.result.data.connections.length >= 5);
  for (const c of v.result.data.connections) assert.ok(Date.parse(c.expires_at) > Date.now());
});

test('eol has rows under 4 hours, wh a class c5 row, cut a total above the shown rows', async () => {
  await scene('eol');
  const eol = (await (await ask()).json()).result.data.connections;
  assert.ok(eol.filter((c) => Date.parse(c.expires_at) - Date.now() < 4 * 3_600_000).length >= 3);
  await scene('wh');
  assert.ok((await (await ask()).json()).result.data.connections.some((c) => c.system_class === 'c5'));
  await scene('cut');
  const d = (await (await ask()).json()).result.data;
  assert.equal(d.shown, 50);
  assert.ok(d.total > d.shown);
});

test('quota is a 429 with Retry-After, key a 401 api_key_required, down a 503', async () => {
  await scene('quota');
  const q = await ask();
  assert.equal(q.status, 429);
  assert.equal(q.headers.get('retry-after'), '90');
  await scene('key');
  const k = await ask();
  assert.equal(k.status, 401);
  assert.equal((await k.json()).error.code, 'api_key_required');
  await scene('down');
  assert.equal((await ask()).status, 503);
});

test('an unknown scene is refused', async () => {
  assert.equal((await scene('nope')).status, 400);
});
