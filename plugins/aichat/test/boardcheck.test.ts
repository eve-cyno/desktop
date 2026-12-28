// The design-board check of the chat view (class, data-t hook, data-state): it throws in the build the tests run (build/), and the shipped build (dist/) logs
// each undrawn name once and draws. Runs scripts/build.mjs --release into a temp folder (--out), so the build/ the other suites run from stays untouched.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildflags } from '../src/buildflags.js';
import { mountChat } from '../src/pages/chatview.js';
import { rig } from './rig.js';
import { text, end } from './fakes.js';
import { one } from './fakedom.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');   // build/test/ -> the plugin root
const ID = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8')).id as string;
const tmp = mkdtempSync(join(tmpdir(), 'ac-build-'));
writeFileSync(join(tmp, 'package.json'), '{"type":"module"}\n');

before(() => {
  const r = spawnSync(process.execPath, [join(root, 'scripts', 'build.mjs'), '--release', '--out', tmp], { encoding: 'utf8', timeout: 240_000 });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
}, { timeout: 300_000 });
after(() => rmSync(tmp, { recursive: true, force: true }));

/** Two answered questions whose answers then carry a state no board draws. */
async function undrawn() {
  const r = await rig({ view: false, rounds: [[text('one'), end('stop')], [text('two'), end('stop')]] as never });
  await r.app.send('q1').done;
  await r.app.send('q2').done;
  for (const v of r.app.vitems) if (v.item.role === 'assistant') (v.item as { state: string }).state = 'paused';
  return r;
}
const mount = (m: typeof mountChat, r: Awaited<ReturnType<typeof undrawn>>): void => { m(r.dom.root as never, r.app, { doc: r.dom.doc as never, win: r.dom.win as never }); };

test('test build: an undrawn state throws', async () => {
  assert.equal(buildflags.strictBoards, true);
  const r = await undrawn();
  assert.throws(() => mount(mountChat, r), /state paused is not on the board/);
});

test('shipped build: an undrawn state is drawn and logged once', async (t) => {
  const shipped = await import(pathToFileURL(join(tmp, 'dist', ID, 'pages', 'chatview.js')).href) as { mountChat: typeof mountChat };
  const r = await undrawn();
  const warn = t.mock.method(console, 'warn', () => undefined);
  mount(shipped.mountChat, r);
  (r.app as unknown as { emit(): void }).emit();
  assert.ok(one(r.dom.root, 'msgs').textContent.includes('two'), 'the view is drawn');
  assert.deepEqual(warn.mock.calls.map((c) => c.arguments[0]), ['aichat: state paused is not on the board']);
});
