// The setup line, the Prices row and the Assumptions drawer (views only) on the fake DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc } from './fakedom.js';
import type { El } from './fakedom.js';
import { setupLine, pricesRow, drawerView, formulasLine, widthOf } from '../src/ui/assume-drawer.js';

(globalThis as { document: unknown }).document = doc;
const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const flat = (e: El): string => [e.text, ...e.kids.map(flat)].join(' ');
const text = (e: El): string => flat(e).replace(/\s+/g, ' ').trim();

test('widthOf: s at 420 px or less, m above and when not laid out', () => {
  assert.deepEqual([widthOf(0), widthOf(300), widthOf(420), widthOf(421), widthOf(900)], ['m', 's', 's', 'm', 'm']);
});

test('setup line: pilots, facilities, side and Home; Change calls back', () => {
  let n = 0;
  const v = setupLine({ pilots: ['Pilot A', 'Pilot B'], facilities: ['Azbel One'], side: 'sell', hub: 'Jita', home: 'Home Azbel', onChange: () => { n++; } }) as unknown as El;
  assert.equal(v.getAttribute('data-t'), 'setup-line');
  assert.equal(text(v), 'Setup Pilot A, Pilot B · Azbel One · Jita sell · Home market: Home Azbel Change');
  byT(v, 'setup-change')[0]!.fire('click');
  assert.equal(n, 1);
  const bare = setupLine({ pilots: [], facilities: [], side: 'buy', hub: 'Jita', home: null, onChange: () => undefined }) as unknown as El;
  assert.match(text(bare), /No pilots · No facilities · Jita buy · Home market: not used/);
});

test('prices row: basis-pick pressed follows the side, a click on the other calls onSide, assume-open opens', () => {
  const got: string[] = [];
  let opened = 0;
  const v = pricesRow({ side: 'sell', hub: 'Jita', onSide: (s) => got.push(s), onOpen: () => { opened++; }, open: false }) as unknown as El;
  const pick = byT(v, 'basis-pick');
  assert.deepEqual(pick.map((b) => b.getAttribute('data-v')), ['sell', 'buy']);
  assert.deepEqual(pick.map((b) => b.getAttribute('aria-pressed')), ['true', 'false']);
  pick[0]!.fire('click');
  pick[1]!.fire('click');
  assert.deepEqual(got, ['buy']);
  const open = byT(v, 'assume-open')[0]!;
  assert.equal(open.getAttribute('data-v'), 'assume');
  assert.equal(text(open), 'Assumptions');
  open.fire('click');
  assert.equal(opened, 1);
});

const base = () => ({
  haul: { rate: 1500, fee: 0.01, maxM3: 300_000, minReward: 100_000 } as never, haulTyped: new Map<string, string>(), onHaul: () => undefined,
  pilots: [{ id: 11, name: 'Pilot A', max: { reactions: 10, manufacturing: 20, science: 5 } }], limits: {}, slotTyped: new Map<string, string>(),
  onSlot: () => undefined, homeName: 'Home Azbel', homeUsed: true, onHomeUse: () => undefined, homeStructure: 'Home Azbel', onHomeStructure: () => undefined,
  homePicker: [], formulas: undefined, fromDefaults: { haul: true, slots: true, home: false }, onClose: () => undefined, disabled: false, noBasis: false,
});

test('drawer: the board hooks, four hauling fields, three slot fields per pilot, Home use and structure', () => {
  const v = drawerView(base()) as unknown as El;
  assert.equal(v.getAttribute('data-t'), 'assume-drawer');
  assert.deepEqual(byT(v, 'haul-set').map((i) => i.getAttribute('data-v')), ['rate', 'coll', 'max', 'min']);
  const slots = byT(v, 'slots-set');
  assert.deepEqual(slots.map((i) => i.getAttribute('data-v')), ['r', 'm', 's']);
  assert.deepEqual(slots.map((i) => i.getAttribute('data-p')), ['11', '11', '11']);
  assert.equal(byT(v, 'home-use').length, 1);
  assert.equal((byT(v, 'home-use')[0] as unknown as { checked: boolean }).checked, true);
  assert.equal((byT(v, 'home-structure')[0] as unknown as { value: string }).value, 'Home Azbel');
  assert.match(text(v), /From your defaults/);
  assert.match(text(v), /Changed for this project/);
});

test('drawer: Close calls back; a hauling change event asks the wizard; a slot change passes pilot, kind and text', () => {
  const calls: string[] = [];
  const v = drawerView({ ...base(), onClose: () => calls.push('close'), onHaul: () => calls.push('haul'),
    onSlot: (id, kind, t) => calls.push(`${id}:${kind}:${t}`), onHomeUse: (u) => calls.push(`use:${u}`), onHomeStructure: (t) => calls.push(`st:${t}`) }) as unknown as El;
  byT(v, 'drawer-close')[0]!.fire('click');
  const rate = byT(v, 'haul-set')[0]! as unknown as { value: string; fire: El['fire'] };
  rate.value = '2000';
  rate.fire('change');
  const m = byT(v, 'slots-set')[1]! as unknown as { value: string; fire: El['fire'] };
  m.value = '7';
  m.fire('change');
  const use = byT(v, 'home-use')[0]! as unknown as { checked: boolean; fire: El['fire'] };
  use.checked = false;
  use.fire('change');
  const st = byT(v, 'home-structure')[0]! as unknown as { value: string; fire: El['fire'] };
  st.value = '';
  st.fire('change');
  assert.deepEqual(calls, ['close', 'haul', '11:manufacturing:7', 'use:false', 'st:']);
});

test('drawer: while a change is applied the fields wait', () => {
  const v = drawerView({ ...base(), disabled: true }) as unknown as El;
  for (const t of ['haul-set', 'slots-set', 'home-use', 'home-structure']) assert.ok(byT(v, t).every((i) => i.hasAttribute('disabled')), t);
});

test('drawer: with no stored basis (a v1 draft) hauling and Home are off, slots and Invention skills stay editable', () => {
  const v = drawerView({ ...base(), noBasis: true, inv: inv() }) as unknown as El;
  for (const t of ['haul-set', 'home-use', 'home-structure']) assert.ok(byT(v, t).every((i) => i.hasAttribute('disabled')), t);
  for (const t of ['slots-set', 'inv-set']) assert.ok(byT(v, t).length > 0 && byT(v, t).every((i) => !i.hasAttribute('disabled')), t);
});

test('drawer: a read-only Home field (Review) shows the pointer to Build or buy and takes no typing', () => {
  const v = drawerView({ ...base(), homeReadOnly: 'Change the home structure on Build or buy' }) as unknown as El;
  assert.ok(byT(v, 'home-structure')[0]!.hasAttribute('readonly'));
  assert.match(text(v), /Change the home structure on Build or buy/);
  assert.doesNotMatch(text(drawerView(base()) as unknown as El), /Change the home structure on Build or buy/);
});

test('formulas line: none, or the count and cost with the unpriced ones named', () => {
  assert.match(text(formulasLine(undefined) as unknown as El), /Formulas you don't own None to buy\./);
  const f = { lines: [{ typeId: 1, name: 'A', cost: 5_000_000_000n, why: '' }, { typeId: 2, name: 'B', cost: null, why: 'no_sell_orders' }], total: 5_000_000_000n } as never;
  assert.match(text(formulasLine(f) as unknown as El), /2 to buy, about .* ISK \(1 formula not priced, left out\), counted in You pay\./);
});

const inv = (over: Record<string, unknown> = {}) => ({ levels: { science1: 4, science2: 3, encryption: 2 }, typed: new Map<string, string>(), fromDefaults: true, onCommit: () => undefined, ...over });

test('drawer: no Invention skills section unless the plan invents', () => {
  const v = drawerView(base()) as unknown as El;
  assert.equal(byT(v, 'inv-set').length, 0);
  assert.doesNotMatch(text(v), /Invention skills/);
});

test('drawer: Invention skills holds three board inputs (data-v 0/1/2, 0 to 5) after Home, with the tag and the hint', () => {
  const v = drawerView({ ...base(), inv: inv() }) as unknown as El;
  const cells = byT(v, 'inv-set') as unknown as Array<El & { value: string }>;
  assert.deepEqual(cells.map((i) => i.getAttribute('data-v')), ['0', '1', '2']);
  assert.deepEqual(cells.map((i) => i.value), ['4', '3', '2']);
  assert.deepEqual(cells.map((i) => i.getAttribute('aria-label')), ['First science skill level', 'Second science skill level', 'Encryption skill level']);
  assert.deepEqual(cells.map((i) => [i.getAttribute('type'), i.getAttribute('min'), i.getAttribute('max'), i.getAttribute('step')]), [['number', '0', '5', '1'], ['number', '0', '5', '1'], ['number', '0', '5', '1']]);
  const t = text(v);
  assert.ok(t.indexOf('Home market') < t.indexOf('Invention skills') && t.indexOf('Invention skills') < t.indexOf("Formulas you don't own"), t);
  assert.match(t, /Invention skills From your defaults/);
  assert.match(t, /Default is your pilots' lowest levels\. They set the invention chance; a change re-plans\. Shown only when the plan invents\./);
  const changed = drawerView({ ...base(), inv: inv({ fromDefaults: false }) }) as unknown as El;
  assert.match(text(changed), /Invention skills Changed for this project/);
});

test('drawer: an Invention skills change event passes the cell index and its text; typed text wins over the level; disabled locks it', () => {
  const got: string[] = [];
  const v = drawerView({ ...base(), inv: inv({ typed: new Map([['inv:1', '9']]), onCommit: (i: number, t: string) => got.push(`${i}:${t}`) }), disabled: true }) as unknown as El;
  const cells = byT(v, 'inv-set') as unknown as Array<El & { value: string }>;
  assert.equal(cells[1]!.value, '9');
  assert.equal(cells[1]!.getAttribute('aria-invalid'), 'true');
  cells[2]!.value = '5';
  cells[2]!.fire('change');
  assert.deepEqual(got, ['2:5']);
  assert.ok(cells.every((c) => c.hasAttribute('disabled')));
});

test('drawer: an Invention skills level being typed is still there when the drawer is drawn again before its change event', () => {
  const typed = new Map<string, string>();
  const draw = () => byT(drawerView({ ...base(), inv: inv({ typed }) }) as unknown as El, 'inv-set') as unknown as Array<El & { value: string }>;
  const cell = draw()[1]!;
  cell.value = '1';
  cell.fire('input');
  assert.deepEqual(draw().map((i) => i.value), ['4', '1', '2']);
});

test('drawer: the minimum reward is entered in M ISK and the unit says so', () => {
  const v = drawerView({ ...base(), haul: { rateH: 150_000, feeE4: 100, maxM3E4: 3_000_000_000, minRewardH: 500_000_000 } as never }) as unknown as El;
  const min = byT(v, 'haul-set').find((i) => i.getAttribute('data-v') === 'min')! as unknown as El & { value: string };
  assert.equal(min.value, '5');
  assert.match(text(v), /M ISK per contract/);
});

// "about 0 ISK (27 formulas not priced, left out), counted in You pay" contradicts itself.
test('formulas line: none priced says so and counts nothing in You pay', () => {
  const f = { lines: [{ typeId: 1, name: 'A', cost: null, why: 'no_sell_orders' }, { typeId: 2, name: 'B', cost: null, why: 'no_sell_orders' }], total: 0n } as never;
  assert.match(text(formulasLine(f) as unknown as El), /Formulas you don't own 2 to buy, none priced: not counted in You pay\./);
});
