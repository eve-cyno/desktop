// The Why drawer on the fake DOM: top consumers with shares, up to five single changes each evaluated, "Checking changes…", the none-line.
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts, drawnOffBoards } from '../boards.js';
import { byClass, byName, byRole, resetRecord, type FakeNode } from '../fakedom.js';
import { t } from '../../src/logic/strings.js';
import { mount, type WhyHooks } from '../../src/pages/why-view.js';
import { asDoc, asEl, OVER_PG, rig, type Rig } from './railrig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(drawnOffBoards(facts), []); });

const up = (r: Rig, hooks?: WhyHooks) => mount(asDoc(r.doc), asEl(r.root), r.app, hooks);
const drawer = (r: Rig): FakeNode | undefined => byClass(r.root, 'fm-mb')[0];
const text = (n: FakeNode): string => n.textContent.replace(/\s+/g, ' ').trim();
const tick = async (): Promise<void> => { for (let i = 0; i < 10; i++) await new Promise<void>((x) => setImmediate(x)); };

describe('open and close', () => {
  test('nothing is drawn until open; the drawer is a labelled region under the host', async () => {
    const r = await rig(OVER_PG());
    const w = up(r);
    assert.equal(drawer(r), undefined);
    w.open('pg'); await tick();
    const d = drawer(r)!;
    assert.equal(d.tagName, 'section'); assert.equal(d.getAttribute('aria-label'), t('fm.ed.21.title'));
    assert.equal(w.current(), 'pg');
    assert.equal(text(d.querySelector('.fm-mb-h .fm-nm')!), `${t('fm.ed.21.title')} · ${t('fm.res.pg')}`);
  });
  test('opening a code the fit does not violate does nothing', async () => {
    const r = await rig(OVER_PG());
    const w = up(r);
    w.open('cpu'); await tick();
    assert.equal(drawer(r), undefined); assert.equal(w.current(), null);
  });
  test('Close, the x button and Escape close it; onChange tells the rail (new, previous)', async () => {
    const r = await rig(OVER_PG());
    const w = up(r); const seen: Array<[string | null, string | null]> = [];
    w.onChange((c, p) => seen.push([c, p]));
    w.open('pg'); await tick();
    byName(r.root, t('fm.ed.21.act.close'), 'button').filter((b) => b.textContent === t('fm.ed.21.act.close'))[0]!.click();
    assert.equal(drawer(r), undefined);
    w.open('pg'); await tick();
    byClass(r.root, 'fm-ib')[0]!.click();
    assert.equal(drawer(r), undefined);
    w.open('pg'); await tick();
    drawer(r)!.key('Escape');
    assert.equal(drawer(r), undefined);
    assert.deepEqual(seen, [['pg', null], [null, 'pg'], ['pg', null], [null, 'pg'], ['pg', null], [null, 'pg']]);
  });
  test('focus moves to the drawer on open and the edit that clears the violation closes it on refresh', async () => {
    const r = await rig(OVER_PG());
    const w = up(r);
    w.open('pg'); await tick();
    assert.ok(drawer(r)!.contains(r.doc.activeElement as FakeNode));
    await r.editor.removeModule('high', 0); await r.settle();
    w.refresh(); await tick();
    assert.equal(drawer(r), undefined); assert.equal(w.current(), null);
  });
  test('destroy removes the drawer', async () => {
    const r = await rig(OVER_PG());
    const w = up(r);
    w.open('pg'); await tick();
    w.destroy();
    assert.equal(drawer(r), undefined);
  });
});

describe('content (ED-21)', () => {
  test('the over line and the consumer table with amounts and shares', async () => {
    const r = await rig(OVER_PG());
    const w = up(r);
    w.open('pg'); await tick();
    const d = drawer(r)!;
    assert.equal(text(d.querySelector('p.fm-small')!), 'Powergrid is over by 80 MW.');
    const th = d.querySelectorAll('th').map((x) => x.textContent);
    assert.equal(th[0], t('fm.ed.21.uses', { resource: t('fm.res.pg') })); assert.equal(th[1], 'MW');
    const rows = d.querySelectorAll('tbody tr').map((tr) => tr.querySelectorAll('td').map((c) => c.textContent));
    assert.deepEqual(rows, [['425mm AutoCannon II', '120', '96 %'], ['1MN Afterburner II', '5', '4 %']]);
  });
  test('"Checking changes…" while the evaluations run, then at most five changes with their text; no none-line', async () => {
    const r = await rig(OVER_PG());
    const w = up(r);
    w.open('pg');
    await Promise.resolve();
    await tick();
    const done = text(drawer(r)!);
    assert.ok(!done.includes(t('fm.ed.21.checking')), 'the fake engine answers at once');
    const items = byClass(drawer(r)!, 'fm-diff')[0]!.querySelectorAll('li');
    assert.ok(items.length >= 1 && items.length <= 5);
    for (const li of items) {
      const spans = li.querySelectorAll('span');
      assert.match(spans[0]!.textContent, / → /);
      assert.match(spans[1]!.textContent, /^Powergrid −[\d,.]+ MW · DPS .+ · EHP .+$/);
      assert.equal(spans[1]!.classNames().includes('fm-meta'), true);
    }
    assert.ok(!text(drawer(r)!).includes(t('fm.ed.21.none', { resource: t('fm.res.pg') })));
  });
  test('while checking the second block reads Checking changes… and the list is not drawn', async () => {
    const r = await rig(OVER_PG());
    r.gate(true);   // the gate holds only 'now' calls; explain runs 'idle', so hold the engine another way
    const w = up(r);
    const held = r.engine.searchItems;
    let release!: () => void;
    const gate = new Promise<void>((res) => { release = res; });
    r.engine.searchItems = async (q) => { await gate; return held(q); };
    w.open('pg'); await tick();
    const d = drawer(r)!;
    assert.equal(text(d.querySelectorAll('.fm-blk')[1]!.querySelector('p')!), t('fm.ed.21.checking'));
    assert.equal(byClass(d, 'fm-diff').length, 0);
    release(); await tick();
    assert.equal(byClass(drawer(r)!, 'fm-diff').length, 1);
  });
  test('no single change: the none-line, no list', async () => {
    const r = await rig(OVER_PG());
    // a violation without consumers has no candidate change
    const real = r.editor.numbers;
    r.editor.numbers = () => { const n = real(); const ev = structuredClone(n.evaluation!); for (const v of ev.violations) delete v.consumers; ev.perModule = []; return { ...n, evaluation: ev }; };
    const w = up(r);
    w.open('pg'); await tick();
    const d = drawer(r)!;
    assert.equal(text(d.querySelectorAll('.fm-blk')[1]!.querySelector('p')!), t('fm.ed.21.none', { resource: t('fm.res.pg') }));
    assert.equal(byClass(d, 'fm-diff').length, 0);
    assert.equal(d.querySelectorAll('table').length, 0, 'no consumers, no table');
  });
  test('consumers of one type are one row with the summed amount and share (the engine lists one per module)', async () => {
    const r = await rig(OVER_PG());
    const real = r.editor.numbers;
    r.editor.numbers = () => { const n = real(); const ev = structuredClone(n.evaluation!); for (const v of ev.violations) if (v.consumers !== undefined && v.consumers.length > 0) v.consumers = [...v.consumers, { ...v.consumers[0]! }]; return { ...n, evaluation: ev }; };
    const w = up(r); w.open('pg'); await tick();
    const rows = byClass(drawer(r)!, 'fm-tbl')[0]!.querySelectorAll('tbody tr');
    const names = rows.map((tr) => text(tr.querySelectorAll('td')[0]!));
    assert.equal(new Set(names).size, names.length, `one row per type: ${names.join(' | ')}`);
  });
  test('the rows are sorted by amount, largest first, however the engine ordered them (35)', async () => {
    const r = await rig(OVER_PG());
    const real = r.editor.numbers;
    r.editor.numbers = () => { const n = real(); const ev = structuredClone(n.evaluation!); ev.perModule = []; for (const v of ev.violations) if (v.consumers !== undefined) v.consumers = [{ typeId: 1, amount: 90 }, { typeId: 2, amount: 262.5 }, { typeId: 3, amount: 120 }].map((c, i) => ({ ...c, typeId: v.consumers![i % v.consumers!.length]!.typeId + i * 1000 })); return { ...n, evaluation: ev }; };
    const w = up(r); w.open('pg'); await tick();
    const amounts = byClass(drawer(r)!, 'fm-tbl')[0]!.querySelectorAll('tbody tr').map((tr) => Number(text(tr.querySelectorAll('td')[1]!).replace(/,/g, '')));
    assert.deepEqual(amounts, [...amounts].sort((a, b) => b - a));
    assert.ok(amounts.length >= 2);
  });
  test('Open in module browser appears only with its hook and calls it', async () => {
    const r = await rig(OVER_PG());
    const w = up(r); w.open('pg'); await tick();
    assert.equal(byName(r.root, t('fm.ed.21.act.openBrowser')).length, 0);
    w.destroy(); resetRecord();
    const r2 = await rig(OVER_PG()); let n = 0;
    const w2 = up(r2, { openBrowser: () => { n++; } }); w2.open('pg'); await tick();
    byName(r2.root, t('fm.ed.21.act.openBrowser'))[0]!.click();
    assert.equal(n, 1);
    void byRole;
  });
  test('engine calls of the drawer run at priority idle', async () => {
    const r = await rig(OVER_PG());
    const before = r.evaluated.length;
    const w = up(r); w.open('pg'); await tick();
    const mine = r.evaluated.slice(before);
    assert.ok(mine.length > 1 && mine.every((c) => c.priority === 'idle'));
  });
});

describe('sheet, inert and focus (KI-11)', () => {
  type Obs = { cb: () => void; target: FakeNode | null; live: boolean };
  type Mut = { cb: () => void; target: FakeNode | null; live: boolean };
  /** A fake window for the geometry the fake DOM lacks: computed position, a ResizeObserver, and settable sizes (.fm width, .fm-ed height). */
  async function sheetRig(width = 1192, height = 300, box: { border?: number; padding?: number } = {}) {
    const r = await rig(OVER_PG());
    const fm = r.root; fm.classList.add('fm'); fm.clientWidth = Math.round(width);   // clientWidth is a whole number of pixels, whatever the layout width
    // the border-box width a real .fm reports through getBoundingClientRect: the content width, its padding (the padding box was clientWidth) and the borders; fractional like the layout
    const bd = box.border ?? 0;
    fm.getBoundingClientRect = () => ({ x: 0, y: 0, width: width + 2 * bd, height: 0, top: 0, left: 0, right: width, bottom: 0 });
    const ed = r.doc.createElement('div'); ed.classList.add('fm-ed'); ed.clientHeight = height; fm.appendChild(ed);
    const bw = r.doc.createElement('div'); bw.classList.add('fm-ed-bw'); ed.appendChild(bw);
    const opener = r.doc.createElement('button'); opener.setAttribute('type', 'button'); fm.appendChild(opener);
    const obs: Obs[] = []; const muts: Mut[] = []; const state = { absolute: true };
    (r.doc as unknown as { defaultView: unknown }).defaultView = {
      getComputedStyle: (n: FakeNode) => ({ position: n.classList.contains('is-sheet') && state.absolute ? 'absolute' : 'static', paddingLeft: `${box.padding ?? 0}px`, paddingRight: `${box.padding ?? 0}px`, borderLeftWidth: `${box.border ?? 0}px`, borderRightWidth: `${box.border ?? 0}px` }),
      MutationObserver: class { o: Mut; constructor(cb: () => void) { this.o = { cb, target: null, live: false }; muts.push(this.o); } observe(n: FakeNode) { this.o.target = n; this.o.live = true; } disconnect() { this.o.live = false; } },
      ResizeObserver: class { o: Obs; constructor(cb: () => void) { this.o = { cb, target: null, live: false }; obs.push(this.o); } observe(n: FakeNode) { this.o.target = n; this.o.live = true; } disconnect() { this.o.live = false; } },
    };
    const w = mount(asDoc(r.doc), asEl(ed), r.app);
    const inert = (): boolean => (bw as unknown as { inert?: boolean }).inert === true;
    const live = (): number => obs.filter((o) => o.live).length;
    return { r, ed, bw, opener, w, inert, live, obs, muts, state, fm };
  }
  const sheet = (r: Rig): boolean => drawer(r)!.classList.contains('is-sheet');

  test('is-sheet is set when the .fm is 900 px wide and the space is under 400 px, not otherwise', async () => {
    const a = await sheetRig(1192, 300); a.w.open('pg'); await tick(); assert.equal(sheet(a.r), true);
    const b = await sheetRig(1192, 400); b.w.open('pg'); await tick(); assert.equal(sheet(b.r), false);
    const c = await sheetRig(899, 300); c.w.open('pg'); await tick(); assert.equal(sheet(c.r), false);
    const d = await sheetRig(900, 399); d.w.open('pg'); await tick(); assert.equal(sheet(d.r), true);
  });
  test('the width is the container query\'s content box, not the border box', async () => {
    const a = await sheetRig(899, 300, { border: 1 }); a.w.open('pg'); await tick();   // border box 901, content box 899
    assert.equal(sheet(a.r), false, 'border box 901 is not a sheet');
    const b = await sheetRig(900, 300, { border: 1 }); b.w.open('pg'); await tick();   // content box 900: the edge
    assert.equal(sheet(b.r), true);
    const c = await sheetRig(902, 300, { border: 1, padding: 2 }); c.w.open('pg'); await tick();   // padding 2+2: content box 898
    assert.equal(sheet(c.r), false, 'padding is taken off');
    const d = await sheetRig(904, 300, { padding: 2 }); d.w.open('pg'); await tick();
    assert.equal(sheet(d.r), true);
  });
  test('a fractional width is compared as the container query does, not rounded to a pixel', async () => {
    const a = await sheetRig(899.6, 300); a.w.open('pg'); await tick();   // clientWidth rounds to 900, the query sees 899.6
    assert.equal(sheet(a.r), false, '899.6 is under 900');
    const b = await sheetRig(900.2, 300); b.w.open('pg'); await tick();
    assert.equal(sheet(b.r), true, '900.2 is over 900');
    const c = await sheetRig(900.2, 400); c.w.open('pg'); await tick();
    assert.equal(sheet(c.r), false, 'the other condition (space under 400) still counts');
    const d = await sheetRig(901.4, 300, { border: 0.5, padding: 1 }); d.w.open('pg'); await tick();   // content box 899.4
    assert.equal(sheet(d.r), false);
  });
  test('a rebuilt editor body moves the inert to the new body (mutation observer), and the old one is released', async () => {
    const x = await sheetRig(); x.w.open('pg'); await tick();
    assert.equal(x.muts.filter((m) => m.live).length, 1); assert.equal(x.muts[0]!.target, x.ed);
    assert.equal(x.inert(), true);
    const nb = x.r.doc.createElement('div'); nb.classList.add('fm-ed-bw');
    x.ed.removeChild(x.bw); x.ed.appendChild(nb);
    x.muts[0]!.cb();
    assert.equal((nb as unknown as { inert?: boolean }).inert, true, 'the new body is inert');
    assert.equal(x.inert(), false, 'the old body is released');
    x.w.close(); assert.equal(x.muts.filter((m) => m.live).length, 0, 'close disconnects it');
    x.w.open('pg'); await tick(); x.w.destroy(); assert.equal(x.muts.filter((m) => m.live).length, 0, 'destroy disconnects it');
  });
  test('without a window (no layout) there is no sheet', async () => {
    const r = await rig(OVER_PG()); r.root.classList.add('fm'); r.root.clientWidth = 1192; r.root.clientHeight = 300;
    const w = up(r); w.open('pg'); await tick();
    assert.equal(sheet(r), false);
  });
  test('is-sheet survives the repaint from the first model to the final one', async () => {
    const x = await sheetRig();
    x.w.open('pg'); await Promise.resolve();
    await tick();
    assert.equal(sheet(x.r), true);
    x.r.emit(); x.w.refresh(); await tick();
    assert.equal(sheet(x.r), true);
  });
  test('a resize re-checks: the class goes when the editor grows, and comes back', async () => {
    const x = await sheetRig(); x.w.open('pg'); await tick();
    assert.equal(sheet(x.r), true); assert.equal(x.inert(), true);
    x.ed.clientHeight = 700; x.obs[0]!.cb();
    assert.equal(sheet(x.r), false);
    assert.equal(x.inert(), false, 'inert is cleared when the sheet goes back into the flow');
    x.ed.clientHeight = 300; x.obs[0]!.cb();
    assert.equal(sheet(x.r), true); assert.equal(x.inert(), true);
  });
  test('inert only while the drawer is absolute; cleared on close, on destroy and on the return to normal flow', async () => {
    const x = await sheetRig(); x.w.open('pg'); await tick();
    assert.equal(x.inert(), true);
    x.w.close(); assert.equal(x.inert(), false, 'close');
    x.w.open('pg'); await tick(); assert.equal(x.inert(), true);
    x.w.destroy(); assert.equal(x.inert(), false, 'destroy');
    const y = await sheetRig(); y.w.open('pg'); await tick();
    y.state.absolute = false; y.obs[0]!.cb();
    assert.equal(y.inert(), false, 'position static: the body is not covered');
    const z = await sheetRig(1192, 700); z.w.open('pg'); await tick();
    assert.equal(z.inert(), false, 'no sheet, no inert');
  });
  test('the rail and anything outside .fm-ed-bw is never inert', async () => {
    const x = await sheetRig(); x.w.open('pg'); await tick();
    for (const n of [x.fm, x.ed, x.opener, drawer(x.r)!]) assert.notEqual((n as unknown as { inert?: boolean }).inert, true);
  });
  test('the observer watches the host while open and is disconnected on close and on destroy', async () => {
    const x = await sheetRig(); x.w.open('pg'); await tick();
    assert.equal(x.live(), 1); assert.equal(x.obs[0]!.target, x.ed);
    x.w.close(); assert.equal(x.live(), 0, 'close');
    x.w.open('pg'); await tick(); assert.equal(x.live(), 1);
    x.w.destroy(); assert.equal(x.live(), 0, 'destroy');
  });
  test('focus returns to the element that opened it on Escape, the x button and Close', async () => {
    for (const how of ['esc', 'x', 'close'] as const) {
      const x = await sheetRig(); x.opener.focus(); x.w.open('pg'); await tick();
      assert.equal(x.r.doc.activeElement, byClass(drawer(x.r)!, 'fm-ib')[0], 'focus moves into the drawer');
      if (how === 'esc') drawer(x.r)!.key('Escape');
      else if (how === 'x') byClass(drawer(x.r)!, 'fm-ib')[0]!.click();
      else byName(x.r.root, t('fm.ed.21.act.close'), 'button').filter((b) => b.textContent === t('fm.ed.21.act.close'))[0]!.click();
      assert.equal(x.r.doc.activeElement, x.opener, how);
    }
  });
  test('focus is not stolen back when it was outside the drawer, or the opener is gone', async () => {
    const x = await sheetRig(); x.opener.focus(); x.w.open('pg'); await tick();
    const other = x.r.doc.createElement('button'); x.fm.appendChild(other); other.focus();
    x.w.close(); assert.equal(x.r.doc.activeElement, other);
    const y = await sheetRig(); y.opener.focus(); y.w.open('pg'); await tick();
    y.opener.remove(); y.w.close();
    assert.notEqual(y.r.doc.activeElement, y.opener);
  });
});
