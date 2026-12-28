// Was red until src/logic/export.ts existed.
// The API pinned here ( texts come from strings.ts):
//   ExportItem = { name: string; fit: EngineFit; description?: string; provenance: Provenance }      (a community fit: provenance.source === 'dataapi')
//   copyEft({ engine, page }, item)        -> { kind: 'copied', copied: true, text, id: 'fm.ex.1' | 'fm.ex.7', message, action?: 'fm.ex.7.act.copyAttribution' }
//                                             | { kind: 'failed', copied: false }     page.copy(text): boolean is the page-side copy; it must be called inside the same click, with no timer between
//   copyAttribution({ page }, item)        -> { kind: 'copied', copied: true, text, id: 'fm.ex.7.done', message }    one line "{fit} · {source} · by {author} · {url} · {license}"
//   attributionLine(item)                  -> that line
//   exportFits({ engine, files }, items, { suggestedName }) -> ExportSession
//   ExportSession = { total: number (files); notice: string | null (when total > 1); label: string | null ("Save file 1 of k" when total > 1);
//                     next(): Promise<{ status: 'saved' | 'cancelled'; done: boolean; message?: string (when done); label?: string (the next file's action) }> }
//   Each next() makes exactly one files.saveText call (one gesture, one dialog). Files hold whole fits only, at most 1 MiB of UTF-8 each.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EngineFit } from '../src/engine/types.js';
import type { Provenance } from '../src/logic/model.js';
import { t } from '../src/logic/strings.js';
import { manualClock } from './clock.js';
import { fakeClipboard, fakeFiles, recorder, stubEngine } from './fakes.js';
import { attributionLine, copyAttribution, copyEft, exportFits } from '../src/logic/export.js';

const MIB = 1024 * 1024;
const bytes = (s: string): number => Buffer.byteLength(s, 'utf8');
const fit = (hull = 910001): EngineFit => ({ hullTypeId: hull, modules: [{ group: 'high', index: 0, typeId: 920001, state: 'online' }], drones: [{ typeId: 930001, quantity: 5, active: 0 }], cargo: [], implants: [] });

const community: Provenance = {
  source: 'dataapi', ref: { kind: 'dataapi', fitId: 'fx-gila-001' }, author: 'Fixture Author One', sourceName: 'Fixture Workbench',
  sourceUrl: 'https://example.invalid/workbench/fx-gila-001', license: 'Test License 1.0',
  attribution: [{ name: 'Fixture Workbench', url: 'https://example.invalid/workbench', license: 'Test License 1.0' }],
};
const local: Provenance = { source: 'local', ref: { kind: 'local', id: 'l1' } };
const item = (name: string, provenance: Provenance, extra: Record<string, unknown> = {}) => ({ name, fit: fit(), provenance, ...extra });

function rig(render?: (f: EngineFit, name: string) => string) {
  const clock = manualClock();
  const rec = recorder();
  const engine = stubEngine(rec, render);
  const clipboard = fakeClipboard(clock, rec);
  const files = fakeFiles(clock, rec);
  return { clock, rec, engine, clipboard, files };
}

// ---- Copy EFT ---------------------------------------------------------------------------------------------------------------------------------

test('EX-1: Copy EFT puts plain EFT on the clipboard inside the click; no // lines, no attribution, no description', async () => {
  const r = rig();
  const it = item('Plain Fit', local, { description: 'Fly it with care' });
  const out = await r.clipboard.click(() => copyEft({ engine: r.engine, page: r.clipboard.page }, it));
  assert.equal(out.kind, 'copied');
  assert.equal(out.id, 'fm.ex.1');
  assert.equal(out.message, t('fm.ex.1', { name: 'Plain Fit' }));
  assert.equal(out.action, undefined);
  assert.deepEqual(r.clipboard.copied, [await r.engine.render(it.fit, 'Plain Fit')]);
  assert.equal(out.text, r.clipboard.copied[0]);
  assert.ok(!r.clipboard.copied[0].split('\n').some((l) => l.startsWith('//')));
  assert.ok(!r.clipboard.copied[0].includes('Fly it with care'));
  assert.equal(r.clock.pending(), 0, 'no timer: the copy is done in the click, not later');
  assert.deepEqual(r.rec.of('engine', 'render').map((c) => c.args).slice(0, 1), [{ name: 'Plain Fit' }]);
});

test('Copy EFT outside a click copies nothing (the page copy needs the gesture)', async () => {
  const r = rig();
  const out = await copyEft({ engine: r.engine, page: r.clipboard.page }, item('Plain Fit', local));
  assert.deepEqual(out, { kind: 'failed', copied: false });
  assert.deepEqual(r.clipboard.copied, []);
});

test('EX-7: a community fit is copied as plain EFT with the attribution offered, not included', async () => {
  const r = rig();
  const it = item('Synthetic Gila Alpha', community);
  const out = await r.clipboard.click(() => copyEft({ engine: r.engine, page: r.clipboard.page }, it));
  assert.equal(out.id, 'fm.ex.7');
  assert.equal(out.message, t('fm.ex.7', { name: 'Synthetic Gila Alpha' }));
  assert.equal(out.action, 'fm.ex.7.act.copyAttribution');
  const text = r.clipboard.copied[0];
  for (const s of ['Fixture Author One', 'example.invalid', 'Test License', 'Fixture Workbench']) assert.ok(!text.includes(s), `plain EFT must not carry "${s}"`);
  assert.ok(!text.split('\n').some((l) => l.startsWith('//')));
});

test('Copy attribution shows the display name of a stored key; the file export keeps the key (D5); no support note anywhere', async () => {
  const r = rig();
  for (const [key, name] of [['workbench', 'EVE Workbench'], ['abysstracker', 'Abyss Tracker']] as const) {
    const it = item('Synthetic Gila Alpha', { ...community, sourceName: key });
    const line = attributionLine(it);
    assert.ok(line.startsWith(`Synthetic Gila Alpha · ${name} · by Fixture Author One`), line);
    assert.ok(!line.split(' · ').includes(key), 'the raw key is not a part');
    for (const x of ['fm.cr', 'support-us', 'not affiliated']) assert.ok(!line.includes(x), x);
    const s = await exportFits({ engine: r.engine, files: r.files }, [it], { suggestedName: 'fits' });
    await r.files.click(() => s.next());
    const text = r.files.saved[r.files.saved.length - 1]!.text;
    assert.ok(text.split('\n').some((l) => l.startsWith('// source:') && l.includes(key) && !l.includes(name)), '// source: keeps the stored key');
    for (const x of ['fm.cr', 'support-us', 'not affiliated']) assert.ok(!text.includes(x), x);
  }
});

test('EX-7: Copy attribution copies one line "{fit} · {source} · by {author} · {url} · {license}" as its own click', async () => {
  const r = rig();
  const it = item('Synthetic Gila Alpha', community);
  const expected = 'Synthetic Gila Alpha · Fixture Workbench · by Fixture Author One · https://example.invalid/workbench/fx-gila-001 · Test License 1.0';
  assert.equal(attributionLine(it), expected);
  await r.clipboard.click(() => copyEft({ engine: r.engine, page: r.clipboard.page }, it));
  const out = await r.clipboard.click(() => copyAttribution({ page: r.clipboard.page }, it));
  assert.equal(out.kind, 'copied');
  assert.equal(out.id, 'fm.ex.7.done');
  assert.equal(out.message, t('fm.ex.7.done'));
  assert.equal(out.text, expected);
  assert.equal(r.clipboard.copied.length, 2);
  assert.equal(r.clipboard.copied[1], expected);
  assert.ok(!expected.includes('\n'));
});

test('Copy attribution outside a click copies nothing', async () => {
  const r = rig();
  const out = await copyAttribution({ page: r.clipboard.page }, item('X', community));
  assert.equal(out.kind, 'failed');
  assert.deepEqual(r.clipboard.copied, []);
});

// ---- Save EFT file: the doctrine convention -----------------------------------------------------------------------------------------------

/** The // lines directly above the `[Hull ..., name]` header of one fit in a saved file. */
function commentsAbove(text: string, header: string): string[] {
  const lines = text.split('\n');
  const i = lines.indexOf(header);
  assert.ok(i >= 0, `header ${header} not found`);
  const out: string[] = [];
  for (let j = i - 1; j >= 0 && lines[j].startsWith('//'); j--) out.unshift(lines[j]);
  return out;
}

test('11.2: file export writes // doctrine, role, source and author lines above each fit; a doctrine line only where it changes', async () => {
  const r = rig();
  const items = [
    item('Fit A', { ...community, doctrine: 'Shield Gila', role: 'DPS' }),
    item('Fit B', { ...local, doctrine: 'Shield Gila' }),
    item('Fit C', { ...local, doctrine: 'Armor Vexor' }),
    item('Fit D', local),
  ];
  const session = await exportFits({ engine: r.engine, files: r.files }, items, { suggestedName: 'fits' });
  assert.equal(session.total, 1);
  assert.equal(session.notice, null);
  assert.equal(session.label, null);
  const res = await r.files.click(() => session.next());
  assert.equal(res.status, 'saved');
  assert.equal(res.done, true);
  assert.equal(res.message, t('fm.ex.2', { n: 4 }));
  assert.equal(r.files.saved.length, 1);
  const file = r.files.saved[0];
  assert.match(file.suggestedName, /\.txt$/);
  const a = commentsAbove(file.text, '[Hull 910001, Fit A]');
  assert.ok(a.includes('// doctrine: Shield Gila'));
  assert.ok(a.includes('// role: DPS'));
  assert.ok(a.includes('// author: Fixture Author One'));
  assert.ok(a.some((l) => l.startsWith('// source:') && l.includes('https://example.invalid/workbench/fx-gila-001')));
  assert.deepEqual(commentsAbove(file.text, '[Hull 910001, Fit B]'), [], 'same doctrine: no repeated doctrine line, no role, no source');
  assert.deepEqual(commentsAbove(file.text, '[Hull 910001, Fit C]'), ['// doctrine: Armor Vexor']);
  assert.deepEqual(commentsAbove(file.text, '[Hull 910001, Fit D]'), []);
  const order = ['Fit A', 'Fit B', 'Fit C', 'Fit D'].map((n) => file.text.indexOf(`, ${n}]`));
  assert.deepEqual(order, [...order].sort((x, y) => x - y), 'fits keep their order');
});

test('11.3: a description is written only as // comment lines (EFT has none)', async () => {
  const r = rig();
  const session = await exportFits({ engine: r.engine, files: r.files }, [item('Fit A', local, { description: 'Fly it with care' })], { suggestedName: 'fits' });
  await r.files.click(() => session.next());
  const hits = r.files.saved[0].text.split('\n').filter((l) => l.includes('Fly it with care'));
  assert.ok(hits.length >= 1);
  assert.ok(hits.every((l) => l.startsWith('//')));
});

test('a file export of a community fit carries the attribution; the plain copy of the same fit does not', async () => {
  const r = rig();
  const it = item('Synthetic Gila Alpha', community);
  const session = await exportFits({ engine: r.engine, files: r.files }, [it], { suggestedName: 'fits' });
  await r.files.click(() => session.next());
  const text = r.files.saved[0].text;
  assert.ok(text.includes('// author: Fixture Author One'));
  assert.ok(text.includes('example.invalid/workbench/fx-gila-001'));
});

// ---- over 1 MiB -----------------------------------------------------------------------------------------------------------------------------

const headerOf = (name: string): string => `[Hull 910001, ${name}]`;
const bigRender = (body: string) => (f: EngineFit, name: string): string => `[Hull ${f.hullTypeId}, ${name}]\n${body}\n`;

test('EX-3: more than 1 MiB is saved as k files of whole fits, one click and one dialog each; EX-2 when the last is saved', async () => {
  const r = rig(bigRender('x'.repeat(400_000)));
  const items = [1, 2, 3, 4, 5].map((i) => item(`Big ${i}`, local));
  const session = await exportFits({ engine: r.engine, files: r.files }, items, { suggestedName: 'doctrine' });
  assert.equal(session.total, 3, '5 blocks of about 400 kB: two per file at most');
  assert.equal(session.notice, t('fm.ex.3', { k: 3 }));
  assert.equal(session.label, t('fm.ex.3.act.save', { i: 1, k: 3 }));
  const results = [];
  for (let i = 0; i < 3; i++) results.push(await r.files.click(() => session.next()));
  assert.deepEqual(results.map((x) => x.status), ['saved', 'saved', 'saved']);
  assert.deepEqual(results.map((x) => x.done), [false, false, true]);
  assert.equal(results[0].label, t('fm.ex.3.act.save', { i: 2, k: 3 }));
  assert.equal(results[1].label, t('fm.ex.3.act.save', { i: 3, k: 3 }));
  assert.equal(results[2].message, t('fm.ex.2', { n: 5 }));
  assert.equal(results[0].message, undefined);
  assert.equal(r.rec.of('files', 'saveText').length, 3);
  assert.equal(r.files.saved.length, 3);
  const names = r.files.saved.map((s) => s.suggestedName);
  assert.equal(new Set(names).size, 3, 'distinct file names');
  assert.ok(names.every((n) => /\.txt$/.test(n)));
  for (const s of r.files.saved) assert.ok(bytes(s.text) <= MIB, `file of ${bytes(s.text)} bytes`);
  const all = r.files.saved.map((s) => s.text).join('\n');
  let last = -1;
  for (let i = 1; i <= 5; i++) {
    const at = all.indexOf(headerOf(`Big ${i}`));
    assert.ok(at > last, `Big ${i} present once, in order`);
    assert.equal(all.indexOf(headerOf(`Big ${i}`), at + 1), -1);
    last = at;
  }
  for (const s of r.files.saved) assert.ok(s.text.split('\n').filter((l) => l.startsWith('[')).every((l) => /^\[Hull 910001, Big \d\]$/.test(l)), 'no fit cut in the middle');
});

test('EX-3 counts UTF-8 bytes, not characters', async () => {
  const r = rig(bigRender('ж'.repeat(300_000)));    // 600 kB each; three are 900k characters but 1.8 MB
  const items = [1, 2, 3].map((i) => item(`Wide ${i}`, local));
  const session = await exportFits({ engine: r.engine, files: r.files }, items, { suggestedName: 'wide' });
  assert.equal(session.total, 3);
  for (let i = 0; i < 3; i++) await r.files.click(() => session.next());
  for (const s of r.files.saved) assert.ok(bytes(s.text) <= MIB);
});

test('EX-3: a doctrine that spans files repeats its // doctrine: line at the top of each file, so every file stays valid', async () => {
  const r = rig(bigRender('x'.repeat(400_000)));
  const items = [1, 2, 3, 4, 5].map((i) => item(`Big ${i}`, { ...local, doctrine: 'Big Doctrine' }));
  const session = await exportFits({ engine: r.engine, files: r.files }, items, { suggestedName: 'doctrine' });
  for (let i = 0; i < session.total; i++) await r.files.click(() => session.next());
  for (const s of r.files.saved) assert.equal(s.text.split('\n').find((l) => l.trim() !== ''), '// doctrine: Big Doctrine');
  const first = r.files.saved[0].text;
  assert.equal(first.split('\n').filter((l) => l === '// doctrine: Big Doctrine').length, 1, 'once per file, not per fit');
});

test('a cancelled save dialog keeps the session at the same file; the retry saves it', async () => {
  const r = rig(bigRender('x'.repeat(400_000)));
  const items = [1, 2, 3].map((i) => item(`Big ${i}`, local));
  const session = await exportFits({ engine: r.engine, files: r.files }, items, { suggestedName: 'doctrine' });
  assert.equal(session.total, 2);
  r.files.cancelNextSave();
  const c = await r.files.click(() => session.next());
  assert.deepEqual([c.status, c.done], ['cancelled', false]);
  assert.equal(r.files.saved.length, 0);
  const s1 = await r.files.click(() => session.next());
  assert.equal(s1.status, 'saved');
  assert.ok(r.files.saved[0].text.includes(headerOf('Big 1')), 'the retry saved file 1, not file 2');
  const s2 = await r.files.click(() => session.next());
  assert.deepEqual([s2.status, s2.done], ['saved', true]);
  assert.equal(s2.message, t('fm.ex.2', { n: 3 }));
});

test('a small export is one file and the save needs one click', async () => {
  const r = rig();
  const session = await exportFits({ engine: r.engine, files: r.files }, [item('Fit A', local), item('Fit B', local)], { suggestedName: 'fits' });
  assert.equal(session.total, 1);
  const res = await r.files.click(() => session.next());
  assert.deepEqual([res.status, res.done, res.message], ['saved', true, t('fm.ex.2', { n: 2 })]);
  assert.equal(r.rec.of('files', 'saveText').length, 1);
});
