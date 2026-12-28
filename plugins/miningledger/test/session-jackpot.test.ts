// A real six-pilot jackpot moon session, anonymised (Pilot 1..6): two jackpot ores, residue 0, Jita and average bases.
//
// SOURCE: a friend's CSV export from Mining Ledger 0.3.x (2026-12-19). Units there include the crit units; the plugin's tallies split them
// (row units = plain + crit), so each pilot below is built as one plain yield of (units - critUnits) plus `critHits` crit yields adding `critUnits`.
// Price snapshot of the same day from the live data API: Jita best sell and ESI averages (null where the average is null).
//
// What the 0.3.x export showed (kept for the record): Shining Loparite raw unpriced (the 33.99M troll order ignored), Shining Xenotime raw priced at its
// 32,500 Jita sell; remainders per character Loparite 0/38/78/37/52/10, Xenotime 44/49/39/19/21/1; totals Loparite remainder 15, Xenotime 73.
// The current code prices both ores as their compressed form (62506, 62512), so the ISK differs from that export; the remainders and m3 are the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyEvent, createSession, type Session } from '../src/ledger.js';
import type { Basis, Prices } from '../src/prices.js';
import { summarize, type OreRow, type ViewModel } from '../src/summary.js';
import { REPROCESS } from '../src/reprocess.generated.js';
import { toCsv } from '../src/csv.js';
import { render } from '../src/view.js';
import type { UiState } from '../src/main.js';
import { crit, y } from './fixtures.js';

const LOP = 46317, LOP_C = 62506, XEN = 46313, XEN_C = 62512;
const LOP_NAME = 'Shining Loparite', XEN_NAME = 'Shining Xenotime';
const PILOTS = ['Pilot 1', 'Pilot 2', 'Pilot 3', 'Pilot 4', 'Pilot 5', 'Pilot 6'];
// per pilot: [units, crit hits, crit units] for Loparite, then Xenotime
const DATA: Array<{ lop: [number, number, number]; xen: [number, number, number] }> = [
  { lop: [21900, 21, 2609], xen: [23844, 25, 2928] },
  { lop: [26438, 29, 3413], xen: [20349, 22, 2468] },
  { lop: [24478, 29, 2883], xen: [12739, 15, 1531] },
  { lop: [33537, 37, 4429], xen: [13119, 12, 1435] },
  { lop: [34652, 38, 4570], xen: [13121, 25, 3076] },
  { lop: [31210, 29, 3538], xen: [13901, 16, 1974] },
];
const LOP_REM = [0, 38, 78, 37, 52, 10], XEN_REM = [44, 49, 39, 19, 21, 1];
const MINERAL_PRICE: Record<number, number> = { 16633: 385.12, 16639: 415.64, 16644: 7275.42, 16652: 50711.36, 16634: 163.72, 16640: 673.16, 16642: 3277.17, 16650: 47902.4 };
const LOP_TOTAL_REPRO = 3759774608, XEN_TOTAL_REPRO = 1942460049;

function session(): Session {
  const s = createSession();
  DATA.forEach((d, i) => {
    const key = `p${i + 1}`;
    let t = 0;
    for (const [ore, [units, hits, cu]] of [[LOP_NAME, d.lop], [XEN_NAME, d.xen]] as const) {
      applyEvent(s, y(key, t++, ore, units - cu));
      // crit units split over the hits: the first hit takes the rest, so the sum is exact
      const each = Math.floor(cu / hits);
      for (let h = 0; h < hits; h++) applyEvent(s, crit(key, t++, ore, h === 0 ? cu - each * (hits - 1) : each));
    }
  });
  return s;
}
const names = (key: string): string => PILOTS[Number(key.slice(1)) - 1]!;

function book(basis: 'jita' | 'average'): Prices {
  const avg: Record<number, number> = { ...MINERAL_PRICE, [XEN_C]: 6980.57 };
  const jita: Record<number, number> = { ...MINERAL_PRICE, [LOP]: 33_990_000, [LOP_C]: 34_040, [XEN]: 32_500, [XEN_C]: 34_960 };
  return {
    async ensure() {}, async refresh() {},
    price(id: number, b: Basis) {
      if (b === 'average') return { isk: avg[id] ?? null, fallback: false };
      if (jita[id] !== undefined) return { isk: jita[id]!, fallback: false };
      return avg[id] !== undefined ? { isk: avg[id]!, fallback: true } : { isk: null, fallback: false };
    },
    status() { return 'ok' as const; },
    jitaPending() { return false; },
    label(b: Basis) { return { text: `label ${b} ${basis}`, stale: false }; },
  } as unknown as Prices;
}

/** Reprocessed value from the generated table: whole portions, floor over the stack at the table's yield, minerals then the remainder at the ore price (null: unpriced). */
function expectedRepro(typeId: number, units: number, orePrice: number | null): { isk: number; remainder: number } {
  const e = REPROCESS[typeId]!;
  const portions = Math.floor(units / e.portion);
  const remainder = units - portions * e.portion;
  let isk = 0;
  for (const [id, q] of e.materials) isk += Math.floor((q * portions * e.yieldPpb) / 1e9) * MINERAL_PRICE[id]!;
  if (orePrice !== null) isk += remainder * orePrice;
  return { isk, remainder };
}
const near = (a: number | null, b: number): void => assert.ok(a !== null && Math.abs(a - b) < 0.01, `${a} vs ${b}`);

const ore = (vm: ViewModel, who: number | 'total', name: string): OreRow & { priceForm?: string | null } =>
  (who === 'total' ? vm.totalOres : vm.chars[who]!.ores).find((o) => o.ore === name)! as OreRow & { priceForm?: string | null };
const jita = (): ViewModel => summarize(session(), book('jita'), 'jita', 1000, names);
const avgVm = (): ViewModel => summarize(session(), book('average'), 'average', 1000, names);

// ---- a minimal fake DOM for the tiles and notes ----
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
class El {
  style: Record<string, string> = {}; attrs = new Map<string, string>(); children: El[] = []; parent: El | null = null; _text = '';
  constructor(public tag: string, public doc: Doc) {}
  get ownerDocument(): Doc { return this.doc; }
  setAttribute(k: string, v: string): void { this.attrs.set(k, String(v)); }
  getAttribute(k: string): string | null { return this.attrs.get(k) ?? null; }
  hasAttribute(k: string): boolean { return this.attrs.has(k); }
  removeAttribute(k: string): void { this.attrs.delete(k); }
  set textContent(v: string) { this.children = []; this._text = ''; if (String(v) !== '') this.append(String(v)); }
  get textContent(): string { return this._text + this.children.map((c) => c.textContent).join(''); }
  append(...n: Array<El | string>): void { for (const x of n) { if (typeof x === 'string') { const t = new El('#text', this.doc); t._text = x; this.children.push(t); } else { x.parent = this; this.children.push(x); } } }
  appendChild(n: El): El { this.append(n); return n; }
  replaceChildren(...n: El[]): void { this.children = []; this._text = ''; this.append(...n); }
  addEventListener(): void {}
  focus(): void {}
  get childNodes(): El[] { return this.children; }
  get nodeType(): number { return this.tag === '#text' ? 3 : 1; }
  get nodeValue(): string | null { return this.tag === '#text' ? this._text : null; }
  set nodeValue(v: string | null) { this._text = String(v); }
  getAttributeNames(): string[] { return [...this.attrs.keys()]; }
  removeChild(n: El): El { this.children = this.children.filter((c) => c !== n); n.parent = null; return n; }
  replaceChild(n: El, old: El): El { this.children = this.children.map((c) => (c === old ? n : c)); n.parent = this; old.parent = null; return old; }
  remove(): void { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
  contains(n: El | null): boolean { for (let x = n; x; x = x.parent) if (x === this) return true; return false; }
  get tagName(): string { return this.tag.toUpperCase(); }
  get parentNode(): El | null { return this.parent; }
  set innerHTML(_v: string) { throw new Error('innerHTML used'); }
}
class Doc {
  activeElement: El | null = null; sel: Any = null;
  defaultView = { getSelection: (): Any => this.sel };
  createElement(t: string): El { return new El(t, this); }
  createElementNS(_n: string, t: string): El { return new El(t, this); }
  addEventListener(): void {}
}
const walk = (e: El, f: (x: El) => void): void => { f(e); for (const c of e.children) walk(c, f); };
const byT = (r: El, t: string): El[] => { const o: El[] = []; walk(r, (x) => { if (x.attrs.get('data-t') === t) o.push(x); }); return o; };
function draw(vm: ViewModel, basis: Basis): El {
  const root = new El('main', new Doc());
  const actions = { newSession: async () => {}, exportCsv: async () => {}, refreshPrices: () => {}, setBasis: async () => {}, toggleRow: () => {}, nameIt: async () => {} };
  const ui: UiState = { state: 'live', notes: [], basis, expanded: new Set(), actions };
  render(root as Any, vm, ui);
  return root;
}
const csvRows = (vm: ViewModel, basis: Basis): string[][] => toCsv(vm, '2026-12-19 18:54', basis, Date.UTC(2026, 11, 19), Date.UTC(2026, 11, 19)).split('\n').filter((l) => l !== '').map((l) => l.split(','));

// ---- tests ----
test('the fixture reproduces the session: units, crit hits and crit units per pilot and in total, m3 = units x 10, residue 0', () => {
  const vm = jita();
  assert.equal(vm.chars.length, 6);
  DATA.forEach((d, i) => {
    assert.equal(vm.chars[i]!.label, PILOTS[i]);
    for (const [name, v] of [[LOP_NAME, d.lop], [XEN_NAME, d.xen]] as const) {
      const o = ore(vm, i, name);
      assert.equal(o.units, v[0]);
      assert.equal(o.critHits, v[1]);
      assert.equal(o.critUnits, v[2]);
      assert.equal(o.m3, v[0] * 10);
    }
    assert.equal(vm.chars[i]!.residueUnits, 0);
  });
  const l = ore(vm, 'total', LOP_NAME), x = ore(vm, 'total', XEN_NAME);
  assert.deepEqual([l.units, l.critHits, l.critUnits, l.m3], [172215, 183, 21442, 1_722_150]);
  assert.deepEqual([x.units, x.critHits, x.critUnits, x.m3], [97073, 115, 13412, 970_730]);
});

test('Jita basis: both ores are priced as compressed (34,040 and 34,960), the 33.99M raw order never used; ISK is units x price', () => {
  const vm = jita();
  const l = ore(vm, 'total', LOP_NAME), x = ore(vm, 'total', XEN_NAME);
  assert.equal(l.price, 34_040);
  assert.equal(l.priceForm, 'compressed');
  assert.equal(l.fallback, false);
  assert.equal(l.isk, 172215 * 34_040);
  assert.equal(x.price, 34_960);
  assert.equal(x.priceForm, 'compressed');
  assert.equal(x.isk, 97073 * 34_960);
  assert.equal(vm.totals.isk, 172215 * 34_040 + 97073 * 34_960);
  DATA.forEach((d, i) => {
    assert.equal(ore(vm, i, LOP_NAME).isk, d.lop[0] * 34_040);
    assert.equal(ore(vm, i, XEN_NAME).isk, d.xen[0] * 34_960);
  });
});

test('Jita basis: remainders per pilot and in total, reprocessed values complete and exact', () => {
  const vm = jita();
  DATA.forEach((d, i) => {
    const l = ore(vm, i, LOP_NAME).repro, x = ore(vm, i, XEN_NAME).repro;
    assert.equal(l.remainderUnits, LOP_REM[i]);
    assert.equal(x.remainderUnits, XEN_REM[i]);
    assert.notEqual(l.lowerBound, true);
    near(l.isk, expectedRepro(LOP, d.lop[0], 34_040).isk);
    near(x.isk, expectedRepro(XEN, d.xen[0], 34_960).isk);
  });
  const l = ore(vm, 'total', LOP_NAME).repro, x = ore(vm, 'total', XEN_NAME).repro;
  assert.equal(l.remainderUnits, 15);
  assert.equal(x.remainderUnits, 73);
  assert.notEqual(l.lowerBound, true);
  assert.notEqual(x.lowerBound, true);
  near(l.isk, expectedRepro(LOP, 172215, 34_040).isk);
  near(x.isk, expectedRepro(XEN, 97073, 34_960).isk);
  // pinned literals (the expected values above, rounded)
  assert.equal(Math.round(l.isk!), LOP_TOTAL_REPRO);
  assert.equal(Math.round(x.isk!), XEN_TOTAL_REPRO);
});

test('Jita basis: tiles print billions, the compressed note is shown and nothing is "not priced"', () => {
  const vm = jita();
  const root = draw(vm, 'jita');
  const tiles = byT(root, 'totals')[0]!.children.map((c) => c.textContent);
  const iskTile = tiles.find((t) => t.startsWith('ISK'))!, reproTile = tiles.find((t) => t.startsWith('Reprocessed'))!;
  assert.match(iskTile, /^ISK\d+\.\d\d B/);
  assert.match(reproTile, /^Reprocessed\d+\.\d\d B/);
  assert.doesNotMatch(iskTile + reproTile, /at least/);
  const notes = byT(root, 'price-note').map((n) => n.textContent);
  assert.ok(notes.some((n) => n.startsWith('Priced as the compressed form')), notes.join(' | '));
  assert.ok(!notes.some((n) => /not priced|No market price/.test(n)), notes.join(' | '));
});

test('Jita basis: the CSV price_form is compressed for both ores, pilots are Pilot 1..6', () => {
  const rows = csvRows(jita(), 'jita');
  const n = rows[0]!.length;
  assert.equal(rows[0]![n - 1], 'price_form');
  for (const r of rows) assert.equal(r.length, n, r.join(','));
  for (const r of rows.filter((r) => r[2] === LOP_NAME || r[2] === XEN_NAME)) assert.equal(r[n - 1], 'compressed', r.join(','));
  const who = [...new Set(rows.slice(1).map((r) => r[1]!))];
  assert.deepEqual(who, [...PILOTS, '(total)', '(product)']);
  const tl = rows.find((r) => r[1] === '(total)' && r[2] === LOP_NAME)!;
  assert.equal(tl[7], '34040.00');
  assert.equal(tl[8], String(172215 * 34_040));
  assert.equal(tl[9], 'jita_best_sell');
});

test('average basis: Loparite is unpriced in both forms, its reprocessed value a lower bound; Xenotime is priced at the compressed average 6,980.57', () => {
  const vm = avgVm();
  const l = ore(vm, 'total', LOP_NAME), x = ore(vm, 'total', XEN_NAME);
  assert.equal(l.priced, false);
  assert.equal(l.price, null);
  assert.equal(l.priceForm, null);
  assert.equal(l.repro.lowerBound, true);
  near(l.repro.isk, expectedRepro(LOP, 172215, null).isk);
  assert.equal(l.repro.remainderUnits, 15);
  assert.equal(x.price, 6980.57);
  assert.equal(x.priceForm, 'compressed');
  near(x.isk, 97073 * 6980.57);
  assert.notEqual(x.repro.lowerBound, true);
  near(x.repro.isk, expectedRepro(XEN, 97073, 6980.57).isk);
  assert.equal(vm.unpricedOreTypes, 1);
});

test('average basis: tiles print billions with "at least" on the reprocessed total, and the unpriced note names Shining Loparite only', () => {
  const root = draw(avgVm(), 'average');
  const tiles = byT(root, 'totals')[0]!.children.map((c) => c.textContent);
  const reproTile = tiles.find((t) => t.startsWith('Reprocessed'))!;
  assert.match(reproTile, /at least \d+\.\d\d B/);
  const notes = byT(root, 'price-note').map((n) => n.textContent);
  const unpriced = notes.filter((n) => /No market price|not priced/.test(n));
  assert.equal(unpriced.length, 1, notes.join(' | '));
  assert.match(unpriced[0]!, /Shining Loparite/);
  assert.doesNotMatch(unpriced[0]!, /Xenotime/);
  const csv = csvRows(avgVm(), 'average');
  const n = csv[0]!.length;
  assert.equal(csv.find((r) => r[1] === '(total)' && r[2] === LOP_NAME)![n - 1], '');
  assert.equal(csv.find((r) => r[1] === '(total)' && r[2] === XEN_NAME)![n - 1], 'compressed');
});
