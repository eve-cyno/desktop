// A corporation id is never written to the store, and a saved Items filter that names `Corp: <name>` is not silently
// widened. Its owner entry keeps its count in the stored filter, so a load counts it as lost with the wording of a removed character.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from '../src/pages/main.js';
import { corpOwnerDeletes } from '../src/store/queries-corp.js';
import { byClass, elements, makeDom, type FakeNode } from './fakes/dom.js';
import { FakeWorker } from './helpers/fake-worker.js';
import { A, advance, chipTexts, listTotal, pageText, rowsOf, savedMenu, syncedWorld, type Synced } from './helpers/removal-world.js';

const CORP = 9_990_000_777; // outside the real corporation id range
const ui = {
  scrim: (root: FakeNode): FakeNode | undefined => byClass(root, 'as-scrim')[0],
  button: (n: FakeNode, text: string): FakeNode => elements(n).find((x) => x.tagName === 'button' && x.textContent === text)!,
  select(n: FakeNode, label: string): void {
    const s = elements(n).filter((x) => x.tagName === 'select')[0]!;
    s.value = s.childNodes.find((o) => o.textContent === label)!.getAttribute('value')!;
    s.fire('change');
  },
};
async function addEntry(s: Synced, fill: (d: FakeNode) => void): Promise<void> {
  ui.button(s.dom.root, '+ Filter').click();
  const d = ui.scrim(s.dom.root)!.childNodes[0]!;
  fill(d);
  ui.button(d, 'Apply').click();
  await advance(s.h, 3000);
}
/** The corporation of A, read by A, holding two items; known by name. */
function seedCorp(s: Synced): void {
  const raw = s.h.db.raw;
  const now = s.h.clock.now();
  raw.prepare("INSERT INTO corp_link (owner_char_id, corporation_id, is_reader, roles, roles_checked_at) VALUES (?, ?, 1, '[]', ?)").run(A, CORP, now);
  raw.prepare("INSERT INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at, last_ok_at, data_as_of) VALUES (?, 'corp_assets', ?, 'ok', ?, ?, ?)").run(A, CORP, now + 86_400_000, now, now);
  raw.prepare("INSERT INTO entity_name (owner_char_id, entity_id, category, name, fetched_at) VALUES (?, ?, 'corporation', 'Testcorp Alpha', ?)").run(A, CORP, now);
  const ins = raw.prepare("INSERT INTO asset VALUES (?, 'corp', ?, ?, ?, 1, 60003760, 'station', 'CorpSAG1', 0, 0, NULL, 60003760, 'station', 0)");
  ins.run(A, CORP, 7_000_000_001, 34);
  ins.run(A, CORP, 7_000_000_002, 35);
}
async function reboot(s: Synced): Promise<void> {
  s.app.stop();
  const dom = makeDom();
  s.app = await boot(s.h, dom.doc, dom.root, { list: { createWorker: () => { const w = new FakeWorker(); s.workers.push(w); return w; } } });
  s.dom = dom;
  await advance(s.h, 30_000);
}

test('B: a saved filter with Owner Corp: X and Category Ship counts the corporation as lost on load; no corporation id is written', { timeout: 180_000 }, async () => {
  const s = await syncedWorld();
  seedCorp(s);
  await reboot(s);
  await addEntry(s, (d) => {
    ui.select(d, 'Owner');
    const boxes = elements(d).filter((x) => x.tagName === 'input' && x.getAttribute('type') === 'checkbox');
    const corp = boxes.find((b) => (b.parentNode?.textContent ?? '').includes('Corp: Testcorp Alpha'));
    assert.ok(corp, `the Owner choices offer Corp: Testcorp Alpha (${boxes.length} boxes)`);
    (corp as unknown as { checked: boolean }).checked = true;
  });
  await addEntry(s, (d) => { ui.select(d, 'Category'); elements(d).filter((x) => x.tagName === 'input')[0]!.value = 'Ship'; });
  assert.equal(chipTexts(s.dom.root).length, 2, `two entries: ${chipTexts(s.dom.root).join(' | ')}`);

  ui.button(s.dom.root, 'Save…').click();
  const dlg = ui.scrim(s.dom.root)!.childNodes[0]!;
  elements(dlg).filter((x) => x.tagName === 'input')[0]!.value = 'Corp ships';
  ui.button(dlg, 'Save').click();
  await advance(s.h, 3000);

  const row = rowsOf(s.h, 'saved_filter', "WHERE name = 'Corp ships'")[0];
  assert.ok(row, 'the filter was saved');
  assert.ok(String(row.spec).includes('"owner"'), `the owner entry is stored with its count: ${String(row.spec)}`);
  assert.ok(!JSON.stringify(rowsOf(s.h, 'owner_ref')).includes(String(CORP)), 'no corporation id in owner_ref');
  assert.ok(!JSON.stringify(rowsOf(s.h, 'saved_filter')).includes(String(CORP)), 'no corporation id in saved_filter');

  await reboot(s);
  assert.deepEqual((await savedMenu(s.h, s.dom.root)).names.filter((x) => x.startsWith('Corp ships')), ['Corp ships (1 character removed)'], 'the lost owner is reported as a removed character is');
  s.app.stop();
});

// The live filter keeps the same count, so a restart reports the corporation entry as lost with the same wording and never widens the filter silently.
test('B live: a live Items filter with Owner Corp: X and Category Ship reports the lost corporation at the next start', { timeout: 180_000 }, async () => {
  const s = await syncedWorld();
  seedCorp(s);
  await reboot(s);
  await addEntry(s, (d) => {
    ui.select(d, 'Owner');
    const boxes = elements(d).filter((x) => x.tagName === 'input' && x.getAttribute('type') === 'checkbox');
    (boxes.find((b) => (b.parentNode?.textContent ?? '').includes('Corp: Testcorp Alpha')) as unknown as { checked: boolean }).checked = true;
  });
  await addEntry(s, (d) => { ui.select(d, 'Category'); elements(d).filter((x) => x.tagName === 'input')[0]!.value = 'Ship'; });
  assert.ok(!pageText(s.dom.root).includes('character removed'), 'nothing is lost while the corporation is in the filter');
  await reboot(s);
  assert.equal(chipTexts(s.dom.root).length, 1, `only the Category entry is back: ${chipTexts(s.dom.root).join(' | ')}`);
  assert.ok(pageText(s.dom.root).includes('(1 character removed)'), 'the lost corporation shows with the removed-character wording');
  assert.ok(!JSON.stringify(rowsOf(s.h, 'owner_ref')).includes(String(CORP)), 'no corporation id in owner_ref');
  s.app.stop();
});

// A corporation the reader left loses its rows in the store (the orphan sweep of char_public / roles); the open list drops them at once.
test('a corporation whose last member left disappears from the open Items list when the sweep that deleted its rows ends', { timeout: 180_000 }, async () => {
  const s = await syncedWorld();
  seedCorp(s);
  await reboot(s);
  const before = listTotal(s.dom.root)!;
  assert.ok(rowsOf(s.h, 'asset', `WHERE holder_kind = 'corp'`).length === 2 && before > 2, 'precondition: the corporation rows are listed');
  for (const st of corpOwnerDeletes(A, CORP)) s.h.db.raw.prepare(st.sql).run(...(st.params as never[]));
  s.h.db.raw.prepare('DELETE FROM corp_link WHERE corporation_id = ?').run(CORP);
  (s.app.engine as unknown as { events: { emit(e: unknown): void } }).events.emit({ type: 'run-end', job: { ownerCharId: A, kind: 'char_public', subjectId: A }, result: 'ok', state: null, errorCode: null });
  await advance(s.h, 10_000);
  assert.equal(listTotal(s.dom.root), before - 2, 'the two corporation rows left the list');
  s.app.stop();
});
