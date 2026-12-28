// File and paste adapters (file.ts, paste.ts). The adapters wrap files.openText and the clipboard watch; texts come from strings.ts.
//   createFileAdapter({ files }).open() -> { kind: 'text', text } | { kind: 'cancelled' } | { kind: 'error', code, id?, message? }
//     too_large -> fm.im.5; unavailable -> fm.im.6; not_permitted (no click) -> code 'not_permitted' with no user text (the page asks for another click)
//   createPasteAdapter({ clipboard }) -> { start(): Promise<{ enabled }>, inspect(text), checkBox(text), onChip(handler) }
//     inspect: { kind: 'chip', id: 'fm.im.2', message, action: 'fm.im.2.act.import', text } for text whose first non-comment line is "[Ship, Name]"; { kind: 'tooLarge', id: 'fm.im.3', message } over 16 KiB (UTF-8); else { kind: 'none' }
//     checkBox: the Ctrl+V and paste box rule, fm.im.4 over 1 MiB (1048576 bytes is still accepted)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { t } from '../src/logic/strings.js';
import { manualClock } from './clock.js';
import { fakeClipboard, fakeFiles, recorder } from './fakes.js';
import { createFileAdapter } from '../src/adapters/file.js';
import { createPasteAdapter } from '../src/adapters/paste.js';

const rig = () => { const clock = manualClock(); const rec = recorder(); return { clock, rec, files: fakeFiles(clock, rec), clipboard: fakeClipboard(clock, rec) }; };

test('open returns the text inside a click', async () => {
  const r = rig(); r.files.queueOpen('[Gila, A]\n');
  const out = await r.files.click(() => createFileAdapter({ files: r.files }).open());
  assert.deepEqual(out, { kind: 'text', text: '[Gila, A]\n' });
});

test('a cancelled dialog is not an error', async () => {
  const r = rig(); r.files.queueOpen(null);
  assert.deepEqual(await r.files.click(() => createFileAdapter({ files: r.files }).open()), { kind: 'cancelled' });
});

test('IM-5: too_large', async () => {
  const r = rig(); r.files.queueOpen({ reject: 'too_large' });
  const out: any = await r.files.click(() => createFileAdapter({ files: r.files }).open());
  assert.deepEqual([out.kind, out.code, out.id, out.message], ['error', 'too_large', 'fm.im.5', t('fm.im.5')]);
});

test('IM-6: unavailable', async () => {
  const r = rig(); r.files.queueOpen({ reject: 'unavailable' });
  const out: any = await r.files.click(() => createFileAdapter({ files: r.files }).open());
  assert.deepEqual([out.kind, out.code, out.id, out.message], ['error', 'unavailable', 'fm.im.6', t('fm.im.6')]);
});

test('no click: not_permitted comes back as an error without a user text', async () => {
  const r = rig(); r.files.queueOpen('x');
  const out: any = await createFileAdapter({ files: r.files }).open();
  assert.equal(out.kind, 'error'); assert.equal(out.code, 'not_permitted'); assert.equal(out.id, undefined);
});

test('a missing files namespace is an error, not a throw', async () => {
  const out: any = await createFileAdapter({}).open();
  assert.equal(out.kind, 'error'); assert.equal(out.code, 'unavailable');
});

test('the dialog asks only for allowed extensions', async () => {
  const r = rig(); r.files.queueOpen('x');
  await r.files.click(() => createFileAdapter({ files: r.files }).open());
  const exts = (r.rec.of('files', 'openText')[0]!.args as any).extensions as string[];
  assert.ok(exts.includes('txt') && !exts.includes('eft'));
});

test('IM-2: an EFT text on the clipboard makes a chip with ship and name', async () => {
  const r = rig(); const p = createPasteAdapter({ clipboard: r.clipboard });
  const chips: any[] = []; p.onChip((c) => chips.push(c));
  r.clipboard.setEnabled(true);
  assert.deepEqual(await p.start(), { enabled: true });
  r.clipboard.emit('// doctrine: X\n[Gila, My Gila]\nItem\n');
  assert.equal(chips.length, 1);
  assert.deepEqual([chips[0].kind, chips[0].id, chips[0].message, chips[0].action], ['chip', 'fm.im.2', t('fm.im.2', { ship: 'Gila', name: 'My Gila' }), 'fm.im.2.act.import']);
  assert.equal(chips[0].text, '// doctrine: X\n[Gila, My Gila]\nItem\n');
});

test('other clipboard text makes no chip', async () => {
  const r = rig(); const p = createPasteAdapter({ clipboard: r.clipboard });
  const chips: any[] = []; p.onChip((c) => chips.push(c)); r.clipboard.setEnabled(true); await p.start();
  r.clipboard.emit('hello world'); r.clipboard.emit('[empty high slot]');
  assert.deepEqual(chips, []);
});

test('IM-3: the host never delivers over 16 KiB; inspect names the case when the page sees such a text', async () => {
  const r = rig(); const p = createPasteAdapter({ clipboard: r.clipboard });
  const chips: any[] = []; p.onChip((c) => chips.push(c)); r.clipboard.setEnabled(true); await p.start();
  r.clipboard.emit('[Gila, A]\n' + 'x'.repeat(16 * 1024));
  assert.deepEqual(chips, [], 'nothing arrives over the limit');
  const big = '[Gila, A]\n' + 'x'.repeat(16 * 1024);
  assert.deepEqual(p.inspect(big), { kind: 'tooLarge', id: 'fm.im.3', message: t('fm.im.3') });
  assert.equal(p.inspect('[Gila, A]\n' + 'я'.repeat(8192)).kind, 'tooLarge', 'UTF-8 bytes, not characters');
});

test('watch off: start says so and no chip comes', async () => {
  const r = rig(); const p = createPasteAdapter({ clipboard: r.clipboard });
  const chips: any[] = []; p.onChip((c) => chips.push(c));
  assert.deepEqual(await p.start(), { enabled: false });
  r.clipboard.emit('[Gila, A]\n');
  assert.deepEqual(chips, []);
});

test('without a clipboard namespace start answers disabled', async () => {
  assert.deepEqual(await createPasteAdapter({}).start(), { enabled: false });
});

test('IM-4: the box and Ctrl+V accept 1 MiB and refuse more, counted in UTF-8 bytes', () => {
  const p = createPasteAdapter({});
  assert.deepEqual(p.checkBox('x'.repeat(1048576)), { ok: true });
  assert.deepEqual(p.checkBox('x'.repeat(1048577)), { ok: false, id: 'fm.im.4', message: t('fm.im.4') });
  assert.equal(p.checkBox('ж'.repeat(524289)).ok, false);
  assert.equal(p.checkBox('ж'.repeat(524288)).ok, true);
});
