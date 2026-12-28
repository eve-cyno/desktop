// The Sidecar helper of real-broker.test.ts: a child that dies must fail the pending calls at once, with a message.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { Sidecar, exited } from './helpers/sidecar.js';

test('Sidecar: a child that exits rejects the pending call and later calls at once', { timeout: 10_000 }, async () => {
  const proc = spawn(process.execPath, ['-e', "process.stdin.once('data', () => process.exit(3))"], { stdio: ['pipe', 'pipe', 'pipe'] });
  const sc = new Sidecar(proc);
  await assert.rejects(sc.call('vault.state'), (e: { code: string; message: string }) => e.code === 'sidecar_exited' && /code 3/.test(e.message));
  await exited(proc);
  await assert.rejects(sc.call('vault.state'), (e: { code: string }) => e.code === 'sidecar_exited');
});

test('exited: resolves for a child that is already gone', async () => {
  const proc = spawn(process.execPath, ['-e', '0'], { stdio: 'ignore' });
  await exited(proc);
  await exited(proc);
});
