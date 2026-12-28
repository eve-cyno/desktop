// Strategic cruisers on the fake DOM: the ring with four subsystem slots on the left arc, the Subsystems rows of the list, the flags of a missing and of an extra subsystem
// (board-ring-scale-2026-11-07.html), and that no row of the list is out of reach at the pane widths 1000, 630 and 360 px. A real createApp over fake host objects.
// The fake DOM has no layout: the scroll test gives the list a viewport and the rows heights through getBoundingClientRect, and the CSS rule that makes the list scroll is read from main.css.
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createApp, type App, type AppDeps } from '../../src/app/app.js';
import { createFakeEngine } from '../../src/engine/fake.js';
import type { EngineClient } from '../../src/engine/types.js';
import { mount } from '../../src/pages/editor-view.js';
import { mount as mountRail } from '../../src/pages/rail-view.js';
import { createIdbStore } from '../../src/store/idb.js';
import type { LibraryStore } from '../../src/store/types.js';
import { boardFacts, drawnOffBoards, PLUGIN_ROOT } from '../boards.js';
import { manualClock } from '../clock.js';
import { byClass, makeDom, resetRecord, type FakeNode } from '../fakedom.js';
import { fakeCharacters, fakeFiles, fakeSettings, fakeStorage, fakeVisibility, recorder } from '../fakes.js';
import { fakeIdb, installIdbGlobals } from '../fakeidb.js';
import { body, fakeFiles as storeFiles, row } from '../storefixtures.js';

const facts = boardFacts();
beforeEach(() => resetRecord());
afterEach(() => { assert.deepEqual(drawnOffBoards(facts), []); });
const asDoc = (d: unknown): Document => d as Document;
const asEl = (n: unknown): HTMLElement => n as HTMLElement;

const FULL = ['[Tengu, Complete]', '', '', '', '', 'Tengu Core - Electronic Efficiency Gate', 'Tengu Defensive - Amplification Node', 'Tengu Offensive - Accelerated Ejection Bay', 'Tengu Propulsion - Fuel Catalyst', ''].join('\n');
const EMPTY = ['[Tengu, Bare]', '', ''].join('\n');
/** The reported case: Defensive twice, no Core. */
const BROKEN = ['[Tengu, Two Defensive]', '', '', '', '', 'Tengu Defensive - Amplification Node', 'Tengu Defensive - Covert Reconfiguration', 'Tengu Offensive - Accelerated Ejection Bay', 'Tengu Propulsion - Fuel Catalyst', ''].join('\n');
const RIFTER = ['[Rifter, Plain]', 'Gyrostabilizer II', '', '1MN Afterburner II', '', '200mm AutoCannon II', '', '', ''].join('\n');

async function rig(o: { violate?: (typeId: number) => import('../../src/engine/types.js').Violation | null } = {}) {
  installIdbGlobals();
  const clock = manualClock(); const rec = recorder(); const base = createFakeEngine();
  const engine: EngineClient = { ...base, evaluate: async (...a) => {            // a module-level violation of the engine (a missing skill, a hull restriction) on every fitted subsystem
    const ev = await base.evaluate(...a);
    for (const m of a[0].modules) { const v = m.group === 'subsystem' ? o.violate?.(m.typeId) : null; if (v) ev.violations.push({ ...v, subject: { typeId: m.typeId, group: 'subsystem', index: m.index } }); }
    return ev;
  } };
  const idb = fakeIdb(); const sf = storeFiles(); const files = fakeFiles(clock, rec);
  let n = 0; let opened: LibraryStore | null = null;
  const deps: AppDeps = {
    engine,
    async openStore() { const s = createIdbStore({ idb: idb.factory, files: sf, engine, now: () => new Date(clock.now()).toISOString() }); await s.open(); opened = s; return s; },
    characters: fakeCharacters(undefined, rec), files, storage: fakeStorage(rec), settings: fakeSettings({}, rec), visibility: fakeVisibility('visible'), clock,
    online: () => true, copy: () => true, now: () => new Date(clock.now()), newId: () => `id-${++n}`,
  };
  const app: App = createApp(deps);
  await app.start(); await app.settled();
  const { doc, root } = makeDom();
  const railRoot = doc.body.appendChild(doc.createElement('div'));
  return { app, engine, clock, doc, root, railRoot, store: () => opened!, eng: engine as EngineClient };
}
type Rig = Awaited<ReturnType<typeof rig>>;
async function settle(r: Rig): Promise<void> {
  for (let i = 0; i < 3; i++) { await r.clock.advance(60); await r.clock.flush(); }
  await r.app.editor()?.settled(); await r.app.settled(); await r.clock.flush();
}
async function openFit(r: Rig, eft: string, hullTypeId: number): Promise<void> {
  const parsed = (await r.eng.parse(eft)).fits[0]!;
  const h = await r.eng.hash(parsed.fit);
  const rw = row({ id: 'fit-1', hash: h.hash, name: parsed.name, hullTypeId, provenance: { source: 'local', ref: { kind: 'local', id: 'fit-1' } } });
  await r.store().put([{ row: rw, body: body('fit-1', parsed.name, structuredClone(parsed.fit)), owner: null }]);
  await r.app.openRow(rw);
  await settle(r);
}
const TENGU = 29984, RIFTER_ID = 587;
const slotsS = (r: Rig): FakeNode[] => byClass(r.root, 'fm-slot').filter((n) => n.getAttribute('data-tier') === 's');
const rowsS = (r: Rig): FakeNode[] => byClass(r.root, 'fm-slr').filter((n) => n.getAttribute('data-tier') === 's');
const headS = (r: Rig): FakeNode[] => byClass(r.root, 'fm-slg').filter((n) => n.getAttribute('data-tier') === 's');
const text = (n: FakeNode): string => n.textContent.replace(/\s+/g, ' ').trim();

describe('a strategic cruiser draws the four subsystem slots on the left arc (RG-S1)', () => {
  test('empty: COR, DEF, OFF, PRO at 303, 281, 259, 237 degrees, full names as labels, the SUB label, the Subsystems group in the list', async () => {
    const r = await rig(); mount(asDoc(r.doc), asEl(r.root), r.app);
    await openFit(r, EMPTY, TENGU);
    assert.deepEqual(slotsS(r).map((n) => n.textContent.replace(/Empty .* slot$/, '')), ['COR', 'DEF', 'OFF', 'PRO']);
    assert.deepEqual(slotsS(r).map((n) => n.getAttribute('aria-label')), ['Empty Core subsystem slot', 'Empty Defensive subsystem slot', 'Empty Offensive subsystem slot', 'Empty Propulsion subsystem slot']);
    assert.deepEqual(slotsS(r).map((n) => n.style.props.get('--a')), ['303deg', '281deg', '259deg', '237deg']);
    assert.ok(slotsS(r).every((n) => n.classNames().includes('is-empty') && !n.classNames().includes('is-bad')), 'a bare hull is not flagged slot by slot: the status lines say it');
    const label = byClass(r.root, 'fm-tier-l').find((n) => n.getAttribute('data-tier') === 's')!;
    assert.equal(label.textContent, 'SUB');
    assert.equal(label.style.props.get('--a'), '270deg');
    assert.deepEqual(headS(r).map((n) => n.textContent.slice(0, 10)), ['Subsystems']);
    assert.deepEqual(rowsS(r).map((n) => byClass(n, 'fm-sln')[0]!.textContent), ['Empty Core subsystem slot', 'Empty Defensive subsystem slot', 'Empty Offensive subsystem slot', 'Empty Propulsion subsystem slot']);
  });
  test('filled: the module marker on the ring and the tip "Group: module"; list rows start with the group name', async () => {
    const r = await rig(); mount(asDoc(r.doc), asEl(r.root), r.app);
    await openFit(r, FULL, TENGU);
    assert.deepEqual(slotsS(r).map((n) => n.getAttribute('aria-label')), [
      'Core: Tengu Core - Electronic Efficiency Gate', 'Defensive: Tengu Defensive - Amplification Node', 'Offensive: Tengu Offensive - Accelerated Ejection Bay', 'Propulsion: Tengu Propulsion - Fuel Catalyst']);
    assert.ok(slotsS(r).every((n) => !n.classNames().includes('is-empty') && byClass(n, 'fm-slot-nm').length === 1));
    assert.deepEqual(rowsS(r).map((n) => byClass(n, 'fm-sln')[0]!.textContent.split(':')[0]), ['Core', 'Defensive', 'Offensive', 'Propulsion']);
    assert.ok(slotsS(r).every((n) => !n.classNames().includes('is-bad')));
  });
  test('a hull without subsystem slots draws no subsystem slot, no SUB label, no Subsystems group', async () => {
    const r = await rig(); mount(asDoc(r.doc), asEl(r.root), r.app);
    await openFit(r, RIFTER, RIFTER_ID);
    assert.equal(slotsS(r).length, 0);
    assert.equal(headS(r).length, 0);
    assert.equal(byClass(r.root, 'fm-tier-l').some((n) => n.textContent === 'SUB'), false);
    assert.deepEqual(byClass(r.root, 'fm-tier-l').map((n) => n.textContent), ['HIGH', 'MID', 'LOW', 'RIG']);
  });
  test('clicking an empty subsystem slot opens the module browser for that slot', async () => {
    const r = await rig(); mount(asDoc(r.doc), asEl(r.root), r.app);
    await openFit(r, EMPTY, TENGU);
    slotsS(r)[0]!.click();
    await new Promise<void>((x) => setTimeout(x, 250)); await settle(r);
    assert.equal(byClass(r.root, 'fm-mb').length, 1);
    const names = byClass(r.root, 'fm-mbr').filter((n) => n.getAttribute('role') === 'option').map((n) => byClass(n, 'fm-nm')[0]!.textContent);
    assert.ok(names.length >= 3 && names.every((x) => /^Tengu Core - /.test(x)), `only Core subsystems of the Tengu: ${names.join(', ')}`);
  });
});

describe('a missing and an extra subsystem are flagged on the ring, in the list, in the rail and in the editor numbers (RG-S3a)', () => {
  test('Defensive twice and no Core: the Core slot is red with the badge, the Defensive rows carry the note, the rail says Does not fit with the engine reason', async () => {
    const r = await rig(); mount(asDoc(r.doc), asEl(r.root), r.app); mountRail(asDoc(r.doc), asEl(r.railRoot), r.app);
    await openFit(r, BROKEN, TENGU);
    const core = slotsS(r)[0]!;
    assert.deepEqual([core.classNames().includes('is-bad'), core.classNames().includes('is-empty')], [true, true]);
    assert.equal(core.getAttribute('aria-label'), 'Empty Core subsystem slot, Core subsystem missing');
    assert.equal(slotsS(r).length, 4, 'the second Defensive is not a slot: there is no fifth ring slot');
    const rows = rowsS(r);
    assert.equal(rows.length, 4, 'four slots, no fifth row: the extra is the note on its group row (RG-S3a)');
    assert.deepEqual([rows[0]!.classNames().includes('is-bad'), byClass(rows[0]!, 'fm-sli')[0]!.textContent, byClass(rows[0]!, 'fm-sln')[0]!.textContent], [true, 'COR', 'Empty Core subsystem slot']);
    assert.ok(text(byClass(rows[0]!, 'fm-bdg')[0]!).endsWith('Core subsystem missing'));
    assert.equal(byClass(rows[0]!, 'fm-bdg')[0]!.getAttribute('data-tone'), 'bad');
    const note = 'A second Defensive subsystem has no slot: the game has one slot per group';
    assert.ok(text(rows[1]!).includes(note), 'the Defensive in its slot carries the note');
    assert.equal(byClass(rows[1]!, 'fm-slc')[0]!.getAttribute('title'), `${note}. Extra: Tengu Defensive - Covert Reconfiguration`, 'the note has a title with the full text');
    assert.equal(text(headS(r)[0]!), 'Subsystems4 / 4', 'the count is every subsystem the engine counts, the extra included');
    assert.ok(text(rows[1]!).includes('Extra: Tengu Defensive - Covert Reconfiguration'), 'the note names the extra module');
    const rm = byClass(rows[1]!, 'fm-btn')[0]!;
    assert.deepEqual([text(rm), rm.getAttribute('aria-label')], ['Remove', 'Remove Tengu Defensive - Covert Reconfiguration']);
    // the carriers that are not the ring marker: the numbers of the editor (status), and the rail
    const n = r.app.editor()!.numbers();
    assert.equal(n.valid, false);
    assert.ok(n.violations.some((l) => l.text === 'Core subsystem missing'));
    const rail = text(r.railRoot);
    assert.ok(rail.includes('Does not fit'), rail);
    assert.ok(rail.includes('Core subsystem missing') && rail.includes(note), rail);
  });
  test('the Remove action of the extra removes it and nothing else (RG-S3a)', async () => {
    const r = await rig(); mount(asDoc(r.doc), asEl(r.root), r.app);
    await openFit(r, BROKEN, TENGU);
    byClass(rowsS(r)[1]!, 'fm-btn')[0]!.click();
    await settle(r);
    const rows = rowsS(r);
    assert.equal(rows.length, 4);
    assert.deepEqual(byClass(rows[1]!, 'fm-btn'), [], 'no note, no button once the extra is gone');
    assert.equal(text(rows[1]!).includes('Amplification Node'), true, 'the module in the slot stays');
    assert.equal(r.app.editor()!.subsystems()!.extras.length, 0);
  });
  test('the keys of the Remove button are the button\'s: Enter is not the row\'s menu, Delete does not remove the slot module', async () => {
    const r = await rig(); mount(asDoc(r.doc), asEl(r.root), r.app);
    await openFit(r, BROKEN, TENGU);
    const btn = byClass(rowsS(r)[1]!, 'fm-btn')[0]!;
    assert.equal(btn.key('Enter').defaultPrevented, false, 'Enter is left to the button (a click), not taken by the list');
    await settle(r);
    btn.key('Delete');
    await settle(r);
    assert.equal(r.app.editor()!.subsystems()!.extras.length, 1, 'Delete on the button removes nothing');
    assert.ok(text(rowsS(r)[1]!).includes('Amplification Node'), 'the slot module stays');
  });
  test('a complete fit has none of it', async () => {
    const r = await rig(); mount(asDoc(r.doc), asEl(r.root), r.app); mountRail(asDoc(r.doc), asEl(r.railRoot), r.app);
    await openFit(r, FULL, TENGU);
    assert.equal(byClass(r.root, 'is-bad').length, 0);
    assert.equal(text(r.railRoot).includes('subsystem'), false);
  });
  test('placing a Defensive on the filled slot replaces it; the Core stays flagged (RG-S3b, RG-S3c)', async () => {
    const r = await rig(); mount(asDoc(r.doc), asEl(r.root), r.app);
    await openFit(r, ['[Tengu, One Defensive]', '', '', '', '', 'Tengu Defensive - Amplification Node', 'Tengu Offensive - Accelerated Ejection Bay', ''].join('\n'), TENGU);
    const e = r.app.editor()!;
    const id = (await r.eng.searchItems({ query: 'Tengu Defensive - Supplemental Screening', limit: 5 })).items[0]!.typeId;
    assert.deepEqual(await e.addModule(id), { ok: true });
    await settle(r);
    assert.equal(slotsS(r)[1]!.getAttribute('aria-label'), 'Defensive: Tengu Defensive - Supplemental Screening');
    assert.equal(e.slots().filter((m) => m.group === 'subsystem').length, 2);
    assert.equal(slotsS(r)[0]!.classNames().includes('is-bad'), true);
  });
});

describe('no row of the list is out of reach at the pane widths 1000, 630 and 360 px', () => {
  const css = readFileSync(join(PLUGIN_ROOT, 'static', 'main.css'), 'utf8');
  const rule = (sel: string): string[] => [...css.matchAll(/(?:^|\n)([^\n{@/][^\n{]*)\{([^\n}]*)\}/g)].filter((m) => m[1]!.trim() === sel).map((m) => m[2]!);
  test('the note of an extra subsystem wraps: .fm-slc is one clipped line, so the note with a button must not be (owner-eye parity walk found it cut at 1000, 630 and 360 px)', () => {
    assert.ok(rule('.fm-slc').some((b) => /white-space:nowrap/.test(b)), 'the plain .fm-slc is one line');
    assert.ok(rule('.fm-slc:has(>.fm-btn)').some((b) => /(^|;)white-space:normal(;|$)/.test(b) && /(^|;)overflow:visible(;|$)/.test(b)), 'the note with the Remove button wraps and shows all');
  });
  test('the list is its own scroll container (overflow auto, may shrink) and the stacked layouts give it a bounded row', () => {
    assert.ok(rule('.fm-sl').some((b) => /(^|;)overflow:(auto|scroll)(;|$)/.test(b) && /(^|;)min-height:0(;|$)/.test(b)), '.fm-sl{min-height:0;overflow:auto}');
    assert.equal(rule('.fm-slr').some((b) => /(^|;)overflow:hidden(;|$)/.test(b) || /(^|;)height:\d/.test(b)), false, 'a row has no fixed height and never clips itself');
    // From 900 px up the body has a bounded height (the list is the scroller); below 900 px the editor pane has the height of its content and the page scrolls (main.css, container fm).
    assert.ok(/@container fm \(max-width:899px\)\{[^\n]*\.fm-ed-bw>\.fm-ed-b\{height:auto\}/.test(css), 'below 900 px the body is as high as its content');
    assert.ok(/@container fm \(max-width:899px\)\{@container fmb \(max-width:540px\)\{/.test(css));
  });
  // WHAT THIS CANNOT PROVE: the fake DOM has no layout. Which branch applies at a width is decided here from the real main.css (the pane is stacked and as high as its content below 900 px:
  // the list does not scroll, the page does; from 900 px the list is the scroller), and the geometry is stubbed to match. That the code asks for the right scroll at the right row is
  // proven; that a real browser then shows the row (and does not clip it anywhere up the chain) needs the host-mode check (./test.sh --only fitmanager).
  for (const [width, viewport] of [[1000, 480], [630, 220], [360, 120]] as const) {
    const pageScrolls = width < 900 && /@container fm \(max-width:899px\)\{[^\n]*\.fm-ed-bw>\.fm-ed-b\{height:auto\}/.test(css);
    test(`${width} px (${pageScrolls ? 'the page scrolls' : 'the list scrolls'}): every row is in the DOM and the Core-missing row is brought into view; the rail carries the reason too`, async () => {
      const r = await rig();
      const orig = r.doc.createElement.bind(r.doc);
      const intoView: Array<{ node: FakeNode; arg: unknown }> = [];
      r.doc.createElement = (tag: string): FakeNode => {
        const node = orig(tag);
        const is = (c: string): boolean => node.classNames().includes(c);
        // in the page-scrolls layout the list is as high as its rows: nothing to scroll inside
        Object.defineProperty(node, 'scrollHeight', { get: () => (is('fm-sl') ? (pageScrolls ? viewport : 4000) : 0), set: () => undefined, configurable: true });
        Object.defineProperty(node, 'clientHeight', { get: () => (is('fm-sl') ? viewport : 0), set: () => undefined, configurable: true });
        (node as unknown as { scrollIntoView: (a?: unknown) => void }).scrollIntoView = (arg?: unknown) => { intoView.push({ node, arg }); };
        node.getBoundingClientRect = () => {
          const p = node.parentNode;
          if (is('fm-sl')) return { x: 0, y: 0, width, height: viewport, top: 0, left: 0, right: width, bottom: viewport };
          if (is('fm-slr') && p !== null) {
            const top = p.childNodes.indexOf(node) * 40 - p.scrollTop;
            return { x: 0, y: top, width, height: 40, top, left: 0, right: width, bottom: top + 40 };
          }
          return { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 };
        };
        return node;
      };
      r.root.clientWidth = width;
      mount(asDoc(r.doc), asEl(r.root), r.app); mountRail(asDoc(r.doc), asEl(r.railRoot), r.app);
      await openFit(r, BROKEN, TENGU);
      const list = byClass(r.root, 'fm-sl')[0]!;
      const coreRow = rowsS(r)[0]!;
      assert.ok(byClass(list, 'fm-slr').includes(coreRow), 'the Core row is in the DOM');
      assert.equal(rowsS(r).length, 4, 'all four Subsystems rows are in the DOM (the extra is a note, not a row)');
      const idx = list.childNodes.indexOf(coreRow);
      assert.ok(idx * 40 >= viewport, `the Core row (${idx * 40} px down) is below the first screen of a ${viewport} px list: the test is meaningful`);
      if (pageScrolls) {
        assert.equal(list.scrollTop, 0, 'the list does not scroll by itself');
        const calls = intoView.filter((c) => c.node === coreRow);
        assert.equal(calls.length, 1, 'the page is asked once to show the Core row');
        assert.deepEqual(calls[0]!.arg, { block: 'nearest', behavior: 'auto' }, 'nearest, no animation');
        assert.equal(intoView.some((c) => c.node !== coreRow), false, 'nothing else is scrolled into view');
        // the problem set did not change: another edit-free render asks nothing more
        r.app.editor()!.refresh(); await settle(r);
        assert.equal(intoView.length, 1);
      } else {
        const top = idx * 40 - list.scrollTop;
        assert.equal(intoView.length, 0, 'the page is not scrolled');
        assert.ok(list.scrollTop > 0, 'the list scrolled');
        assert.ok(top >= 0 && top + 40 <= viewport + 0.5, `the Core row is in view: top ${top}, list ${viewport}`);
      }
      assert.ok(text(r.railRoot).includes('Core subsystem missing'), 'the reason is also in the rail');
    });
  }
});

describe('review fixes', () => {
  test('M1: an engine violation on a filled subsystem (hull restriction) marks its ring slot and its row red again', async () => {
    const r = await rig({ violate: (id) => ({ code: 'hullRestriction', severity: 'hard', subject: { typeId: id } }) });
    mount(asDoc(r.doc), asEl(r.root), r.app);
    await openFit(r, FULL, TENGU);
    assert.ok(slotsS(r).every((n) => n.classNames().includes('is-bad')), 'ring');
    assert.ok(rowsS(r).every((n) => n.classNames().includes('is-bad')), 'rows');
    assert.ok(slotsS(r)[0]!.getAttribute('aria-label')!.includes('does not fit'));
  });
  test('M1: without such a violation the filled slots are not red (the kind violations do not mark the module in its slot)', async () => {
    const r = await rig(); mount(asDoc(r.doc), asEl(r.root), r.app);
    await openFit(r, BROKEN, TENGU);
    assert.equal(slotsS(r)[1]!.classNames().includes('is-bad'), false);
    assert.equal(rowsS(r)[1]!.classNames().includes('is-bad'), false);
  });
  test('L6: a hull without subsystem slots with an imported subsystem gets no left arc and no four slots', async () => {
    const r = await rig(); mount(asDoc(r.doc), asEl(r.root), r.app);
    await openFit(r, ['[Rifter, Odd]', '', '', '', '', 'Tengu Core - Electronic Efficiency Gate', ''].join('\n'), RIFTER_ID);
    assert.equal(slotsS(r).length, 0);
    assert.equal(byClass(r.root, 'fm-tier-l').some((n) => n.textContent === 'SUB'), false);
    assert.equal(r.app.editor()!.subsystems(), null);
  });
});

describe('a filled subsystem slot opens the module browser for its kind and replaces in one step (owner test 3 T2)', () => {
  const opts = (r: Rig): FakeNode[] => byClass(r.root, 'fm-mbr').filter((n) => n.getAttribute('role') === 'option');
  const nm = (n: FakeNode): string => text(byClass(n, 'fm-nm')[0]!);
  const open = async (r: Rig, slot: FakeNode): Promise<void> => { slot.click(); await new Promise<void>((x) => setTimeout(x, 250)); await settle(r); };
  const hints = (r: Rig): string[] => byClass(r.root, 'fm-mb-h').slice(1).map((n) => text(n));
  const CORE = 'Tengu Core - Electronic Efficiency Gate';
  test('the click opens the browser (not the slot menu): chip Slot: Core, the Δ hint, the Replaces row with Remove, the Current badge, dashes in CPU, PG and Cal', async () => {
    const r = await rig(); mount(asDoc(r.doc), asEl(r.root), r.app);
    await openFit(r, FULL, TENGU);
    await open(r, slotsS(r)[0]!);
    assert.equal(byClass(r.root, 'fm-mb').length, 1);
    assert.equal(byClass(r.root, 'fm-float').length, 0, 'no slot menu');
    assert.deepEqual(byClass(r.root, 'fm-fchip').map((n) => text(n)).slice(0, 1), ['Slot: Core']);
    assert.deepEqual(hints(r), ['Δ: this fit with the module in Core subsystem.', `Replaces ${CORE}.Remove`]);
    const rm = byClass(byClass(r.root, 'fm-mb-h')[2]!, 'fm-btn')[0]!;
    assert.deepEqual([rm.getAttribute('aria-label'), rm.getAttribute('type'), text(rm)], [`Remove ${CORE}`, 'button', 'Remove']);
    const rowsO = opts(r);
    assert.ok(rowsO.length >= 3 && rowsO.every((n) => /^Tengu Core - /.test(nm(n))));
    const cur = rowsO.filter((n) => byClass(n, 'fm-bdg').length > 0);
    assert.equal(cur.length, 1, 'only the installed module carries the badge');
    assert.deepEqual([nm(cur[0]!), text(byClass(cur[0]!, 'fm-bdg')[0]!), byClass(cur[0]!, 'fm-bdg')[0]!.getAttribute('data-tone')], [`${CORE} Current`, 'Current', 'own']);
    for (const n of rowsO) assert.deepEqual(byClass(n, 'fm-meta').slice(0, 3).map((c) => text(c)), ['–', '–', '–']);
    assert.deepEqual(byClass(cur[0]!, 'fm-d').map((c) => c.getAttribute('data-dir')), ['same', 'same'], 'the installed module changes nothing');
  });
  test('a pick replaces the Core in one step; the browser stays open and names the new module', async () => {
    const r = await rig(); mount(asDoc(r.doc), asEl(r.root), r.app);
    await openFit(r, FULL, TENGU);
    await open(r, slotsS(r)[0]!);
    const other = opts(r).find((n) => !nm(n).startsWith(CORE))!;
    const name = nm(other);
    other.click();
    await new Promise<void>((x) => setTimeout(x, 250)); await settle(r);
    const subs = r.app.editor()!.slots().filter((m) => m.group === 'subsystem');
    assert.equal(subs.length, 4, 'replaced, not added');
    assert.equal(subs.find((m) => m.subKind === 'core')!.name, name);
    assert.ok(hints(r)[1]!.startsWith(`Replaces ${name}.`), hints(r).join('|'));
  });
  test('Remove empties the slot, hides the Replaces row and puts the focus in the search field', async () => {
    const r = await rig(); mount(asDoc(r.doc), asEl(r.root), r.app);
    await openFit(r, FULL, TENGU);
    await open(r, slotsS(r)[0]!);
    byClass(byClass(r.root, 'fm-mb-h')[2]!, 'fm-btn')[0]!.click();
    await new Promise<void>((x) => setTimeout(x, 250)); await settle(r);
    assert.equal(r.app.editor()!.slots().some((m) => m.subKind === 'core'), false);
    assert.deepEqual(hints(r), ['Δ: this fit with the module in Core subsystem.']);
    assert.equal(byClass(r.root, 'fm-bdg').filter((n) => text(n) === 'Current').length, 0);
    assert.equal(r.doc.activeElement, byClass(r.root, 'fm-search')[0]!.querySelector('input'));
  });
  test('Remove in the Replaces row acts on the module that row names, not on the slot selected since', async () => {
    const r = await rig(); mount(asDoc(r.doc), asEl(r.root), r.app);
    await openFit(r, FULL, TENGU);
    await open(r, slotsS(r)[0]!);
    const rm = byClass(byClass(r.root, 'fm-mb-h')[2]!, 'fm-btn')[0]!;
    byClass(r.root, 'fm-slr').filter((n) => n.getAttribute('data-tier') === 's')[1]!.dispatch('focus');                                  // the selection moves to the Defensive slot; the drawer still names the Core
    rm.click();
    await new Promise<void>((x) => setTimeout(x, 250)); await settle(r);
    const subs = r.app.editor()!.slots().filter((m) => m.group === 'subsystem');
    assert.equal(subs.some((m) => m.subKind === 'core'), false, 'the Core named in the row is removed');
    assert.equal(subs.some((m) => m.subKind === 'defensive'), true, 'the selected Defensive stays');
  });
  test('the Replaces row is hidden while the slot chip is off', async () => {
    const r = await rig(); mount(asDoc(r.doc), asEl(r.root), r.app);
    await openFit(r, FULL, TENGU);
    await open(r, slotsS(r)[0]!);
    byClass(r.root, 'fm-fchip')[0]!.click();
    await new Promise<void>((x) => setTimeout(x, 250)); await settle(r);
    assert.deepEqual(hints(r), ['Δ: this fit with the module in Core subsystem.']);
  });
  test('the browser already open on another slot follows a click on a filled subsystem slot', async () => {
    const r = await rig(); mount(asDoc(r.doc), asEl(r.root), r.app);
    await openFit(r, FULL, TENGU);
    await open(r, slotsS(r)[0]!);
    await open(r, slotsS(r)[1]!);
    assert.equal(byClass(r.root, 'fm-mb').length, 1);
    assert.deepEqual(byClass(r.root, 'fm-fchip').map((n) => text(n)).slice(0, 1), ['Slot: Defensive']);
    assert.deepEqual(hints(r), ['Δ: this fit with the module in Defensive subsystem.', 'Replaces Tengu Defensive - Amplification Node.Remove']);
    assert.ok(opts(r).every((n) => /^Tengu Defensive - /.test(nm(n))));
  });
});
