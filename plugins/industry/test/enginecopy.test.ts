// The engine copy refuses a dist/ whose files do not match MANIFEST.json. Works on a scratch copy, never the real dist.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const pkg = join(root, '..', '..', 'packages', 'industry-wasm');
const { copyEngine } = await import(join(root, 'scripts', 'engine-copy.mjs'));

const scratch = mkdtempSync(join(tmpdir(), 'industry-engine-'));
// A removal helper that refuses any target outside the scratch dir it created.
const remove = (p: string): void => { const r = resolve(p); assert.ok(r === scratch || r.startsWith(scratch + sep), 'refusing to remove outside the scratch dir'); rmSync(r, { recursive: true, force: true }); };
after(() => remove(scratch));
const fresh = (name: string): string => { const d = join(scratch, name); cpSync(join(pkg, 'dist'), join(d, 'dist'), { recursive: true, dereference: true }); cpSync(join(pkg, 'licenses'), join(d, 'licenses'), { recursive: true, dereference: true }); return d; };

test('engine copy: a matching dist is copied, licences included', () => {
  const d = fresh('ok');
  copyEngine(join(d, 'dist'), d, join(d, 'out'));
  for (const f of ['industry.wasm', 'wasm_exec.js', 'client.js', 'worker.js', 'LICENSE', 'NOTICE', 'GO-LICENSE', 'MANIFEST.json']) assert.ok(existsSync(join(d, 'out', f)), f);
  remove(d);
});
test('engine copy: one changed byte of industry.wasm refuses and copies nothing', () => {
  const d = fresh('wasm');
  const f = join(d, 'dist', 'industry.wasm'), b = readFileSync(f); b[b.length >> 1] ^= 1; writeFileSync(f, b);
  assert.throws(() => copyEngine(join(d, 'dist'), d, join(d, 'out')), /industry\.wasm does not match/);
  assert.equal(existsSync(join(d, 'out')), false);
  remove(d);
});
test('engine copy: one changed byte of wasm_exec.js refuses', () => {
  const d = fresh('exec');
  const f = join(d, 'dist', 'wasm_exec.js'), b = readFileSync(f); b[0] ^= 1; writeFileSync(f, b);
  assert.throws(() => copyEngine(join(d, 'dist'), d, join(d, 'out')), /wasm_exec\.js does not match/);
  assert.equal(existsSync(join(d, 'out')), false);
  remove(d);
});
test('engine copy: a tampered client.js (the page-side file) refuses and copies nothing', () => {
  const d = fresh('client');
  const f = join(d, 'dist', 'client.js'); writeFileSync(f, readFileSync(f, 'utf8') + '\n// tampered');
  assert.throws(() => copyEngine(join(d, 'dist'), d, join(d, 'out')), /client\.js does not match/);
  assert.equal(existsSync(join(d, 'out')), false);
  remove(d);
});
test('engine copy: a manifest without a hash for a shipped file refuses (fail closed)', () => {
  const d = fresh('nohash');
  const mf = join(d, 'dist', 'MANIFEST.json'), m = JSON.parse(readFileSync(mf, 'utf8')); delete m.files['NOTICE']; writeFileSync(mf, JSON.stringify(m));
  assert.throws(() => copyEngine(join(d, 'dist'), d, join(d, 'out')), /no sha256 for NOTICE/);
  const e = fresh('nofiles');
  const m2 = JSON.parse(readFileSync(join(e, 'dist', 'MANIFEST.json'), 'utf8')); delete m2.files; writeFileSync(join(e, 'dist', 'MANIFEST.json'), JSON.stringify(m2));
  assert.throws(() => copyEngine(join(e, 'dist'), e, join(e, 'out')), /no files map/);
  remove(d); remove(e);
});
test('engine copy: a manifest naming the wrong module file refuses', () => {
  const d = fresh('wrongmodule');
  const mf = join(d, 'dist', 'MANIFEST.json'), m = JSON.parse(readFileSync(mf, 'utf8')); m.module = 'worker.js'; writeFileSync(mf, JSON.stringify(m));
  assert.throws(() => copyEngine(join(d, 'dist'), d, join(d, 'out')), /does not name industry\.wasm and wasm_exec\.js/);
  assert.equal(existsSync(join(d, 'out')), false);
  remove(d);
});
test('engine copy: a missing MANIFEST.json or a missing file refuses', () => {
  const a = fresh('nomanifest'); remove(join(a, 'dist', 'MANIFEST.json'));
  assert.throws(() => copyEngine(join(a, 'dist'), a, join(a, 'out')), /MANIFEST\.json/);
  const b = fresh('nofile'); remove(join(b, 'dist', 'worker.js'));
  assert.throws(() => copyEngine(join(b, 'dist'), b, join(b, 'out')), /worker\.js is missing/);
  const c = fresh('nogolic'); remove(join(c, 'licenses', 'GO-LICENSE'));
  assert.throws(() => copyEngine(join(c, 'dist'), c, join(c, 'out')), /GO-LICENSE is missing/);
  remove(a); remove(b); remove(c);
});
