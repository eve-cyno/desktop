// The main page view against states (no app): the detail rows of the design board (even resists, omni, two types, no damage), the family
// notes block with its CC BY-SA tag and wiki link, the empty detail, and the helpers that build the rows from a room.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDetector } from '../src/logic/detector.js';
import { newCounters, toInput } from '../src/logic/edge.js';
import { SETTINGS_DEFAULTS } from '../src/logic/settings.js';
import { detailRows, MainView, type Actions, type ViewState } from '../src/pages/mainview.js';
import { WIKI_URL } from '../src/tables/families.js';
import { npcByName } from '../src/tables/tables.js';
import { asDoc, FDoc, FEl } from './fakedom.js';
import { BASE_MS, FIXTURE_KEY, fixtureEvents } from './fixtures/run-2026-11-23.js';

const noop = new Proxy({}, { get: () => () => undefined }) as Actions;
function mk(act: Partial<Actions> = {}): { el: FEl; v: MainView; doc: FDoc } {
  const doc = new FDoc(), el = doc.createElement('div');
  el.setAttribute('class', 'ab-pg'); el.setAttribute('data-t', 'page');
  return { el, doc, v: new MainView(asDoc(doc), el as never, { ...noop, ...act }) };
}
const base = (o: Partial<ViewState> = {}): ViewState => ({ settings: SETTINGS_DEFAULTS, overlay: 'on', logFound: true, hotkey: 'ok', canNewRoom: false, moving: false, detail: null, notes: [], ...o });
const q = (el: FEl, t: string): FEl[] => el.querySelectorAll(`[data-t="${t}"]`);

test('the board P2d rows: no damage with even resists, omni, two types; the weak resist is marked only when there is one', () => {
  const { el, v } = mk();
  v.render(base({ detail: [
    { typeId: 1, name: 'Fieldweaver Tessella', countText: 'x2', band: { key: 'first', word: 'Kill first' }, deals: 'no damage', layer: 'Shield', hp: 500, resists: { em: 0, thermal: 0, kinetic: 0, explosive: 0 }, weak: null },
    { typeId: 2, name: 'Spotlighter Tessella', countText: 'x1', band: { key: 'next', word: 'Kill next' }, deals: 'omni, 10 dps', layer: 'Shield', hp: 350, resists: { em: 0, thermal: 20, kinetic: 40, explosive: 50 }, weak: 'em' },
    { typeId: 3, name: 'Devoted Smith', countText: 'x2', band: { key: 'first', word: 'Kill first' }, deals: 'EM + thermal, 28 dps', layer: 'Shield', hp: 1200, resists: { em: 5, thermal: 15, kinetic: 25, explosive: 35 }, weak: 'em' },
  ] }));
  const rows = q(el, 'detail-row');
  assert.equal(rows.length, 3);
  assert.deepEqual(q(el, 'room-detail')[0]!.children[0]!.children.map((c) => c.textContent), ['Type', 'Band', 'Deals', 'Main layer resists']);
  assert.equal(q(el, 'room-detail')[0]!.children[0]!.getAttribute('data-head'), '');
  assert.equal(q(el, 'room-detail')[0]!.children[0]!.getAttribute('aria-hidden'), 'true');
  const r0 = rows[0]!;
  assert.equal(r0.getAttribute('role'), 'listitem');
  assert.equal(r0.getAttribute('class'), 'ab-tr ab-dtr');
  assert.equal(r0.children[0]!.textContent, 'Fieldweaver Tessellax2');
  assert.equal(r0.children[2]!.textContent, 'no damage');
  assert.equal(q(r0, 'even')[0]!.textContent, 'even resists');
  assert.equal(r0.querySelectorAll('[data-weak]').length, 0);
  const res1 = q(rows[1]!, 'resists')[0]!;
  assert.equal(res1.getAttribute('aria-label'), 'Shield resists, 350 HP');
  assert.deepEqual(res1.children.map((c) => c.textContent), ['Shield', 'EM 0', 'TH 20', 'KI 40', 'EX 50']);
  assert.deepEqual(res1.children.map((c) => c.getAttribute('data-weak')), [null, '1', null, null, null]);
  assert.equal(rows[2]!.children[2]!.textContent, 'EM + thermal, 28 dps');
  assert.equal(q(rows[0]!, 'band')[0]!.getAttribute('data-band'), 'first');
});

test('the layer hp reads with a thousands comma; a half resist keeps its decimals', () => {
  const { el, v } = mk();
  v.render(base({ detail: [{ typeId: 1, name: 'A', countText: 'x1', band: { key: 'next', word: 'Kill next' }, deals: 'x', layer: 'Armor', hp: 13000, resists: { em: 12.5, thermal: 30, kinetic: 47.5, explosive: 56.25 }, weak: 'em' }] }));
  const res = q(el, 'resists')[0]!;
  assert.equal(res.getAttribute('aria-label'), 'Armor resists, 13,000 HP');
  assert.deepEqual(res.children.map((c) => c.textContent), ['Armor', 'EM 12.5', 'TH 30', 'KI 47.5', 'EX 56.3']);
});

test('family notes: a block with the CC BY-SA 4.0 tag, one note per family ending with the source name and address as plain text; none without notes', () => {
  const { el, v } = mk();
  v.render(base({ detail: [], notes: [] }));
  assert.equal(q(el, 'family-notes').length, 0);
  v.render(base({ detail: [], notes: [{ family: 'Leshak', text: 'Weak to Explosive.', url: WIKI_URL }, { family: 'Tessella', text: 'Drones.', url: WIKI_URL }] }));
  const blk = q(el, 'family-notes')[0]!;
  assert.equal(blk.children[0]!.textContent, 'Family notes CC BY-SA 4.0');
  const notes = q(el, 'family-note');
  assert.deepEqual(notes.map((n) => [n.children[0]!.textContent, n.children[1]!.textContent]), [['Leshak', 'Weak to Explosive.'], ['Tessella', 'Drones.']]);
  const a = q(notes[0]!, 'family-src')[0]!;
  assert.deepEqual([a.tag, a.getAttribute('class'), a.getAttribute('href'), a.textContent], ['span', 'ab-src', null, `EVE University Wiki, Abyssal Deadspace, ${WIKI_URL}`]);
  v.render(base({ detail: [], notes: [] }));
  assert.equal(q(el, 'family-notes').length, 0, 'a note that goes away is removed');
});

test('the New room button follows canNewRoom, Record reports the pressed chord, the tier toggles', () => {
  const calls: string[] = [];
  const { el, v, doc } = mk({ newRoom: () => { calls.push('new'); }, chord: (t) => { calls.push(`chord:${t}`); }, recording: () => {}, tier: (n) => { calls.push(`tier:${String(n)}`); }, weather: (w) => { calls.push(`w:${String(w)}`); } });
  v.render(base({ canNewRoom: false }));
  assert.equal(q(el, 'new-room')[0]!.disabled, true);
  v.render(base({ canNewRoom: true }));
  assert.equal(q(el, 'new-room')[0]!.disabled, false);
  q(el, 'new-room')[0]!.fire('click');
  q(el, 'chord-record')[0]!.fire('click'); doc.fireDoc('keydown', { key: 'F9', code: 'F9', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, repeat: false });
  q(el, 'tier')[0]!.children[3]!.fire('click');
  q(el, 'weather')[0]!.children[0]!.fire('click');
  q(el, 'weather')[0]!.children[3]!.fire('click');
  assert.deepEqual(calls, ['new', 'chord:Control+F9', 'tier:3', 'w:null', 'w:exotic']);
});

test('detailRows of a room: the types of the weapon lines in the HUD order, with counts and the biggest layer', () => {
  const d = createDetector(), c = newCounters();
  for (const e of fixtureEvents()) { const i = toInput(e, c); if (i !== null && i.t <= BASE_MS + 1250_000) d.push(i); }
  const room = d.run!.rooms.at(-1)!;
  const rows = detailRows(room);
  assert.ok(rows.length >= 3);
  for (const r of rows) {
    const n = npcByName(r.name)!;
    assert.equal(n.typeId, r.typeId);
    const layer = r.layer === 'Shield' ? n.shield : r.layer === 'Armor' ? n.armor : n.hull;
    assert.equal(r.hp, layer.hp);
    assert.equal(r.resists.em, layer.em);
  }
  assert.equal(new Set(rows.map((r) => r.typeId)).size, rows.length);
  void FIXTURE_KEY;
});

test('the Current room text names the unknown NPC lines by number only, and only above 0', () => {
  const { el, v } = mk();
  const has = (): string => el.textContent;
  v.render(base());
  assert.ok(!has().includes('does not know'));
  v.render(base({ unknownNpc: 0 }));
  assert.ok(!has().includes('does not know'));
  v.render(base({ unknownNpc: 1 }));
  assert.ok(has().includes('1 line came from NPCs this version does not know.'));
  v.render(base({ unknownNpc: 12 }));
  assert.ok(has().includes('12 lines came from NPCs this version does not know.'));
  v.render(base({ unknownNpc: 0 }));
  assert.ok(!has().includes('does not know'));
});
