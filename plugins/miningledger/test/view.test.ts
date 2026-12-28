// view.ts against a minimal fake DOM (no browser): structure, states, accessibility, text-only data, actions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render } from '../src/view.js';
import type { UiState } from '../src/main.js';
import type { CharRow, OreRow, ViewModel } from '../src/summary.js';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

// ---- fake DOM ----------------------------------------------------------------------------------------------------------------------------------------------
class El {
  attrs = new Map<string, string>();
  children: El[] = [];
  listeners = new Map<string, Array<(e: Any) => void>>();
  style: Record<string, string> = {};
  _text = '';
  value = '';
  parent: El | null = null;
  constructor(public tag: string, public doc: Doc) { doc.created.push(tag); }
  get ownerDocument(): Doc { return this.doc; }
  setAttribute(k: string, v: string): void { this.attrs.set(k, String(v)); }
  getAttribute(k: string): string | null { return this.attrs.get(k) ?? null; }
  hasAttribute(k: string): boolean { return this.attrs.has(k); }
  removeAttribute(k: string): void { this.attrs.delete(k); }
  set textContent(v: string) { this.children = []; this._text = ''; if (String(v) !== '') this.append(String(v)); } // a real element holds the text as a text node
  get textContent(): string { return this._text + this.children.map((c) => c.textContent).join(''); }
  append(...n: Array<El | string>): void { for (const x of n) { if (typeof x === 'string') { const t = new El('#text', this.doc); t._text = x; this.children.push(t); } else { x.parent = this; this.children.push(x); } } }
  appendChild(n: El): El { this.append(n); return n; }
  replaceChildren(...n: El[]): void { this.children = []; this._text = ''; this.append(...n); }
  addEventListener(t: string, f: (e: Any) => void): void { (this.listeners.get(t) ?? this.listeners.set(t, []).get(t)!).push(f); }
  focus(): void { this.doc.focusCalls++; this.doc.activeElement = this; }
  get childNodes(): El[] { return this.children; }
  get nodeType(): number { return this.tag === '#text' ? 3 : 1; }
  get nodeValue(): string | null { return this.tag === '#text' ? this._text : null; }
  set nodeValue(v: string | null) { this._text = String(v); }
  getAttributeNames(): string[] { return [...this.attrs.keys()]; }
  removeChild(n: El): El { this.children = this.children.filter((c) => c !== n); n.parent = null; return n; }
  replaceChild(n: El, old: El): El { this.children = this.children.map((c) => (c === old ? n : c)); n.parent = this; old.parent = null; return old; }
  click(): void { if (this.attrs.has('disabled')) return; this.fire('click'); }
  scrollTop = 0;
  scrollLeft = 0;
  get tagName(): string { return this.tag.toUpperCase(); }
  get parentNode(): El | null { return this.parent; }
  contains(n: El | null): boolean { for (let x = n; x; x = x.parent) if (x === this) return true; return false; }
  remove(): void { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
  /** Bubbles to the parents; `target` stays the origin. */
  fire(t: string, e: Any = {}): void {
    const ev = { target: this, stopped: false, stopPropagation() { this.stopped = true; }, preventDefault() {}, key: '', relatedTarget: null, ...e };
    for (let n: El | null = this; n; n = n.parent) { for (const f of n.listeners.get(t) ?? []) f(ev); if (ev.stopped) break; }
  }
  set innerHTML(_v: string) { throw new Error('innerHTML used'); }
  get dataT(): string { return this.attrs.get('data-t') ?? ''; }
}
class Doc {
  created: string[] = [];
  focusCalls = 0;
  activeElement: El | null = null;
  listeners = new Map<string, Array<(e: Any) => void>>();
  sel: Any = null;
  defaultView = { getSelection: (): Any => this.sel };
  createElement(t: string): El { return new El(t, this); }
  createElementNS(_n: string, t: string): El { return new El(t, this); }
  addEventListener(t: string, f: (e: Any) => void): void { (this.listeners.get(t) ?? this.listeners.set(t, []).get(t)!).push(f); }
}
const walk = (e: El, f: (x: El) => void): void => { f(e); for (const c of e.children) walk(c, f); };
const all = (r: El, t: string): El[] => { const o: El[] = []; walk(r, (x) => { if (x.dataT === t) o.push(x); }); return o; };
const one = (r: El, t: string): El => { const a = all(r, t); assert.equal(a.length, 1, `exactly one ${t}`); return a[0]!; };
const has = (r: El, t: string): boolean => all(r, t).length > 0;
const text = (r: El): string => r.textContent;
const clk = (r: { root: El }): string => text(one(r.root, 'hero-session'));
const cell = (row: El, k: string): string => { let s = ''; walk(row, (x) => { if (x.attrs.get('data-k') === k && s === '') s = x.textContent; }); return s; };

// ---- fixtures ----------------------------------------------------------------------------------------------------------------------------------------------
const ore = (o: Partial<OreRow> & { ore: string }): OreRow => ({ units: 1000, m3: 100, isk: 5000, critHits: 3, critUnits: 40, share: 0.5, priced: true, fallback: false, pending: false, price: 5, repro: { isk: null, reprocessable: false, remainderUnits: 0, minerals: [], mixed: false, more: null }, ...o });
const char = (o: Partial<CharRow> = {}): CharRow => ({
  key: 'k1', label: 'Tessa Vael', state: 'mining', units: 2000, m3: 200, isk: 10000, iskPerHourMining: 8_410_000, iskPerHourSession: 5_780_000, residueUnits: 3120, residueM3: 3_120_000, residueIsk: 1_500_000, residueShare: 0.61, residuePartialM3: false, residuePartialIsk: false, repro: { isk: null, partial: false, more: null },
  ores: [ore({ ore: 'Veldspar' }), ore({ ore: 'Scordite', units: 1000, share: 0.5 })], ...o,
});
const vmOf = (o: Partial<ViewModel> = {}): ViewModel => {
  const c = char();
  return {
    startT: 1, chars: [c], totalOres: c.ores, products: { rows: [], rest: null, raw: null }, totals: { isk: 21_900_000, units: 578_100, m3: 196_150, residueUnits: 5860, residueM3: 5_860_000, residueIsk: 2_500_000, residueShare: 0.0101, residuePartialM3: false, residuePartialIsk: false, repro: { isk: null, partial: false, more: null } },
    iskPerHourMining: 18_120_000, iskPerHourSession: 12_870_000, miningMs: 4_350_000, sessionMs: 6_127_000, unpricedOreTypes: 0, fallbackOres: [], pendingOres: [], ignoredJitaOres: [], fallbackMaterials: [], pendingMaterials: [], unpricedMaterials: 0,
    basis: 'average', priceLabel: { text: 'Prices: ESI average, fetched 25 min ago. Not a sell price.', stale: false }, priceStatus: 'ok', ...o,
  };
};
function rig(over: Partial<UiState> = {}) {
  const doc = new Doc();
  const root = new El('main', doc);
  const calls: Array<[string, ...unknown[]]> = [];
  const actions: UiState['actions'] = {
    newSession: async () => { calls.push(['newSession']); }, exportCsv: async () => { calls.push(['exportCsv']); }, refreshPrices: () => { calls.push(['refreshPrices']); },
    setBasis: async (b) => { calls.push(['setBasis', b]); }, toggleRow: (k) => { calls.push(['toggleRow', k]); }, nameIt: async (k, n) => { calls.push(['nameIt', k, n]); },
  };
  const ui: UiState = { state: 'live', notes: [], basis: 'average', expanded: new Set(), actions, ...over };
  // Every draw carries a new session clock, so that "was this draw applied or held" shows in the text (the sync keeps the nodes themselves).
  let n = 0;
  const draw = (vm: ViewModel = vmOf(), u: UiState = ui): El => { render(root as Any, { ...vm, sessionMs: vm.sessionMs + 1000 * ++n }, u); return root; };
  return { doc, root, calls, ui, draw };
}

// ---- tests -------------------------------------------------------------------------------------------------------------------------------------------------
test('a character row toggle is a button with aria-expanded that flips with the expanded set, and calls toggleRow', () => {
  const r = rig();
  r.draw();
  let t = one(r.root, 'row-toggle');
  assert.equal(t.tag, 'button');
  assert.equal(t.getAttribute('aria-expanded'), 'false');
  assert.equal(has(r.root, 'ore-block'), false);
  t.click();
  assert.deepEqual(r.calls, [['toggleRow', 'k1']]);
  r.ui.expanded.add('k1');
  r.draw();
  t = one(r.root, 'row-toggle');
  assert.equal(t.getAttribute('aria-expanded'), 'true');
  assert.equal(one(r.root, 'row').getAttribute('data-open'), '1');
  assert.equal(has(r.root, 'ore-block'), true);
});

test('an open row has an ore table row per ore, the residue line, and crit hits', () => {
  const r = rig({ expanded: new Set(['k1']) });
  r.draw();
  const rows = all(r.root, 'ore-row');
  assert.equal(rows.length, 2);
  assert.match(text(rows[0]!), /Veldspar/);
  assert.equal(cell(rows[0]!, 'crit'), '3');
  assert.equal(cell(rows[0]!, 'units'), '1,000');
  assert.equal(cell(rows[0]!, 'eff'), '50%');
  const res = one(r.root, 'residue-row');
  assert.match(text(res), /Residue \(lost from the rock\)/);
  assert.equal(cell(res, 'units'), '3,120');
  assert.equal(cell(res, 'm3'), '3,120,000');
  assert.equal(cell(res, 'isk'), '1.50 M');
  assert.equal(cell(res, 'eff'), '61%');
  assert.match(text(r.root), /lost, not in your hold/);
  assert.doesNotMatch(text(r.root), /not mined and not valued/);
});

test('the totals line shows residue units, m3, ISK and share; a partial one says at least', () => {
  const r = rig();
  r.draw();
  assert.match(text(one(r.root, 'totals')), /Residue5,860 u · 5,860,000 m³ · 2\.50 M ISK · 1\.0%/);
  r.draw(vmOf({ totals: { isk: 1, units: 1, m3: 1, residueUnits: 5, residueM3: 5000, residueIsk: 100, residueShare: 0.5, residuePartialM3: true, residuePartialIsk: true, repro: { isk: null, partial: false, more: null } } }));
  assert.match(text(one(r.root, 'totals')), /5 u · at least 5,000 m³ · at least 0\.10 k ISK · 50%/);
  r.draw(vmOf({ totals: { isk: 1, units: 1, m3: 1, residueUnits: 5, residueM3: 5000, residueIsk: null, residueShare: 0.05, residuePartialM3: false, residuePartialIsk: false, repro: { isk: null, partial: false, more: null } } }));
  const t = text(one(r.root, 'totals'));
  assert.match(t, /5 u · 5,000 m³ · — · 5\.0%/);
  assert.doesNotMatch(t, /at least —/);
});

test('price line, waiting, rebuilding and no-price states carry role=status', () => {
  const r = rig();
  r.draw();
  assert.equal(one(r.root, 'price-line').getAttribute('role'), 'status');
  assert.match(text(one(r.root, 'price-line')), /fetched 25 min ago/);
  r.ui.state = 'waiting'; r.draw(vmOf({ chars: [], totalOres: [] }));
  assert.equal(one(r.root, 'state-waiting').getAttribute('role'), 'status');
  r.ui.state = 'rebuilding'; r.draw(vmOf({ chars: [], totalOres: [] }));
  assert.equal(one(r.root, 'state-replay').getAttribute('role'), 'status');
  r.ui.state = 'live'; r.draw(vmOf({ priceLabel: null, priceStatus: 'failed' }));
  assert.equal(one(r.root, 'state-noprice').getAttribute('role'), 'status');
  assert.equal(has(r.root, 'price-line'), false);
});

test('state words show, not only colour: Mining, Stopped (with the reason), Rebuilding, Waiting', () => {
  const r = rig();
  r.draw();
  assert.match(text(r.root), /Mining/);
  const stopped = char({ state: 'stopped', stopReason: 'HoldFull' });
  r.draw(vmOf({ chars: [stopped], totalOres: stopped.ores }));
  assert.match(text(one(r.root, 'row')), /Stopped/);
  assert.match(text(one(r.root, 'row')), /Hold full/);
  r.ui.state = 'rebuilding'; r.draw(vmOf({ chars: [], totalOres: [] }));
  assert.match(text(r.root), /Rebuilding/);
  r.ui.state = 'waiting'; r.draw(vmOf({ chars: [], totalOres: [] }));
  assert.match(text(r.root), /Waiting/);
});

test('a null rate renders a dash; a number renders in millions', () => {
  const r = rig();
  r.draw(vmOf({ iskPerHourMining: null, iskPerHourSession: null, chars: [char({ iskPerHourMining: null, iskPerHourSession: null })] }));
  assert.equal(text(one(r.root, 'hero-active')).includes('—'), true);
  assert.equal(text(one(r.root, 'hero-session')).includes('—'), true);
  assert.equal(cell(one(r.root, 'row'), 'rate'), '—');
  assert.equal(cell(one(r.root, 'row'), 'eff'), '—');
  r.draw();
  assert.match(text(one(r.root, 'hero-active')), /18\.12/);
  assert.equal(cell(one(r.root, 'row'), 'rate'), '8.41 M');
  assert.equal(cell(one(r.root, 'row'), 'isk'), '0.01 M');
});

test('the root .ml element carries data-rate-mining and data-rate-session (number or empty)', () => {
  const r = rig();
  r.draw();
  assert.equal(one(r.root, 'ml').getAttribute('data-rate-mining'), '18120000');
  assert.equal(one(r.root, 'ml').getAttribute('data-rate-session'), '12870000');
  r.draw(vmOf({ iskPerHourMining: null, iskPerHourSession: null }));
  assert.equal(one(r.root, 'ml').getAttribute('data-rate-mining'), '');
  assert.equal(one(r.root, 'ml').getAttribute('data-rate-session'), '');
  assert.match(one(r.root, 'ml').getAttribute('class') ?? '', /\bml\b/);
});

test('names and ore strings with markup are text only: no element is created from them, no innerHTML', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const c = char({ label: evil, key: 'k<u>', ores: [ore({ ore: evil })] });
  const r = rig({ expanded: new Set(['k<u>']) });
  r.draw(vmOf({ chars: [c], totalOres: c.ores, fallbackOres: [evil], unpricedOreTypes: 1 }));
  assert.ok(text(r.root).includes(evil), 'shown literally');
  assert.equal(r.doc.created.includes('img'), false);
  assert.equal(r.doc.created.includes('u'), false);
  assert.equal(one(r.root, 'row').getAttribute('data-open'), '1');
});

test('the amber mark is data-old on the price line when the label is stale', () => {
  const r = rig();
  r.draw();
  assert.equal(one(r.root, 'price-line').getAttribute('data-old'), '0');
  r.draw(vmOf({ priceLabel: { text: 'Prices: ESI average, fetched 2 h 10 min ago. Not a sell price.', stale: true } }));
  assert.equal(one(r.root, 'price-line').getAttribute('data-old'), '1');
});

test('the Average | Jita sell toggle marks the current basis with aria-pressed and calls setBasis', () => {
  const r = rig();
  r.draw();
  const seg = one(r.root, 'price-basis');
  assert.equal(seg.getAttribute('role'), 'group');
  let [a, j] = seg.children as [El, El];
  assert.equal(a.getAttribute('aria-pressed'), 'true');
  assert.equal(j.getAttribute('aria-pressed'), 'false');
  j.click();
  assert.deepEqual(r.calls, [['setBasis', 'jita']]);
  r.ui.basis = 'jita';
  r.draw(vmOf({ basis: 'jita' }));
  [a, j] = one(r.root, 'price-basis').children as [El, El];
  assert.equal(a.getAttribute('aria-pressed'), 'false');
  assert.equal(j.getAttribute('aria-pressed'), 'true');
  a.click();
  assert.deepEqual(r.calls[1], ['setBasis', 'average']);
});

test('Clear session, Refresh prices and Export CSV call their actions', () => {
  const r = rig();
  r.draw();
  one(r.root, 'btn-new-session').click();
  one(r.root, 'btn-refresh-prices').click();
  one(r.root, 'btn-export').click();
  assert.deepEqual(r.calls, [['newSession'], ['refreshPrices'], ['exportCsv']]);
});

test('the three buttons are disabled while waiting and while rebuilding, enabled when live', () => {
  const r = rig();
  r.draw();
  for (const b of ['btn-new-session', 'btn-refresh-prices', 'btn-export']) assert.equal(one(r.root, b).hasAttribute('disabled'), false, b);
  for (const state of ['waiting', 'rebuilding'] as const) {
    r.ui.state = state; r.draw(vmOf({ chars: [], totalOres: [] }));
    for (const b of ['btn-new-session', 'btn-refresh-prices', 'btn-export']) assert.equal(one(r.root, b).hasAttribute('disabled'), true, `${state} ${b}`);
  }
  r.calls.length = 0;
  one(r.root, 'btn-export').click();
  assert.deepEqual(r.calls, []);
});

test('revoked and language states say so in plain words (role=status) and have no totals', () => {
  const r = rig();
  r.ui.state = 'revoked'; r.draw(vmOf({ chars: [], totalOres: [] }));
  assert.match(text(one(r.root, 'state-waiting')), /not granted/);
  assert.equal(one(r.root, 'state-waiting').getAttribute('role'), 'status');
  assert.equal(has(r.root, 'totals'), false);
  r.ui.state = 'language'; r.draw(vmOf({ chars: [], totalOres: [] }));
  assert.match(text(one(r.root, 'state-waiting')), /language/);
});

test('notes under the price line: unpriced ores, best-sell fallback, and ui.notes', () => {
  const r = rig({ notes: ['Earlier part of this session was not replayed (log over 32 MiB).', 'Some events were dropped: totals may be low.'] });
  const unpriced = ore({ ore: 'Spodumain', priced: false, isk: null, price: null, m3: null });
  const c = char({ ores: [ore({ ore: 'Veldspar' }), unpriced] });
  r.draw(vmOf({ chars: [c], totalOres: c.ores, unpricedOreTypes: 1, fallbackOres: ['Kernite', 'Omber'], basis: 'jita' }));
  const notes = all(r.root, 'price-note').map(text);
  assert.equal(notes.length, 4);
  assert.match(notes[0]!, /^1 ore type is not priced \(Spodumain\)/);
  assert.match(notes[1]!, /^Jita sell unavailable for Kernite, Omber: average shown/);
  assert.match(notes[2]!, /^Earlier part of this session was not replayed/);
  assert.match(notes[3]!, /may be low|totals may be low/);
  for (const n of all(r.root, 'price-note')) assert.equal(n.getAttribute('role'), 'status');
  r.draw(vmOf({ unpricedOreTypes: 3 }));
  assert.match(text(all(r.root, 'price-note')[0]!), /^3 ore types are not priced/);
});

const shining = (o: Partial<OreRow['repro']> = {}): OreRow => ore({ ore: 'Shining Loparite', priced: false, isk: null, price: null, repro: { isk: 21_000_000, reprocessable: true, remainderUnits: 34, minerals: [], mixed: false, lowerBound: true, more: null, ...o } });

test('an unpriced ore with a reprocessed value gets its own note; the others keep the old one', () => {
  const r = rig();
  const c = char({ ores: [ore({ ore: 'Veldspar' }), shining()] });
  r.draw(vmOf({ chars: [c], totalOres: c.ores, unpricedOreTypes: 1 }));
  const notes = all(r.root, 'price-note').map(text);
  assert.equal(notes[0], 'No market price for Shining Loparite: ISK leaves it out, Reprocessed values its minerals.');
  assert.equal(notes.filter((n) => /units and m³ only/.test(n)).length, 0);
  const two = char({ ores: [shining(), ore({ ore: 'Bountiful Loparite', priced: false, isk: null, price: null, repro: shining().repro }), ore({ ore: 'Spodumain', priced: false, isk: null, price: null })] });
  r.draw(vmOf({ chars: [two], totalOres: two.ores, unpricedOreTypes: 3 }));
  const n2 = all(r.root, 'price-note').map(text);
  assert.equal(n2[0], 'No market price for Shining Loparite, Bountiful Loparite: ISK leaves them out, Reprocessed values their minerals.');
  assert.equal(n2[1], '1 ore type is not priced (Spodumain): units and m³ only.');
});

test('the "at least" mark shows on a lower-bound reprocessed value in the ore row and the Reprocessed tile', () => {
  const r = rig({ expanded: new Set(['k1']) });
  const c = char({ key: 'k1', ores: [shining()], repro: { isk: 21_000_000, partial: true, more: null } });
  r.draw(vmOf({ chars: [c], totalOres: c.ores, unpricedOreTypes: 0, totals: { ...vmOf().totals, repro: { isk: 21_000_000, partial: true, more: null } } }));
  const row = one(r.root, 'ore-row');
  assert.match(cell(row, 'repro'), /^at least 21\.00 M/);
  assert.match(text(one(r.root, 'totals')), /Reprocessed[^]*at least 21\.00 M/);
  const full = char({ key: 'k1', ores: [shining({ lowerBound: false })] });
  r.draw(vmOf({ chars: [full], totalOres: full.ores, unpricedOreTypes: 1 }));
  assert.doesNotMatch(cell(one(r.root, 'ore-row'), 'repro'), /at least/);
});

test('a Jita sell ignored as an outlier gets its own note', () => {
  const r = rig();
  r.draw(vmOf({ basis: 'jita', ignoredJitaOres: ['Shining Loparite'] }));
  assert.equal(all(r.root, 'price-note').map(text)[0], 'Jita sell ignored for Shining Loparite: above twice its mineral value.');
  r.draw(vmOf({ basis: 'jita', ignoredJitaOres: ['A', 'B'] }));
  assert.equal(all(r.root, 'price-note').map(text)[0], 'Jita sell ignored for A, B: above twice their mineral value.');
  const withAvg = [ore({ ore: 'A', priced: true, jitaIgnored: true, fallback: true }), ore({ ore: 'B', priced: false, isk: null, price: null, jitaIgnored: true })];
  r.draw(vmOf({ basis: 'jita', ignoredJitaOres: ['A'], totalOres: [withAvg[0]!] }));
  assert.equal(all(r.root, 'price-note').map(text)[0], 'Jita sell ignored for A: above twice its mineral value; average shown.');
  r.draw(vmOf({ basis: 'jita', ignoredJitaOres: ['A', 'B'], totalOres: withAvg }));
  const two = all(r.root, 'price-note').map(text);
  assert.equal(two[0], 'Jita sell ignored for B: above twice its mineral value.');
  assert.equal(two[1], 'Jita sell ignored for A: above twice its mineral value; average shown.');
});

test('with unpriced ores the totals do not pretend to be complete (lower bound marked in words)', () => {
  const r = rig();
  const c = char({ ores: [ore({ ore: 'Veldspar' }), ore({ ore: 'Spodumain', priced: false, isk: null, price: null, m3: 50 })] });
  r.draw(vmOf({ chars: [c], totalOres: c.ores, unpricedOreTypes: 1 }));
  const totals = text(one(r.root, 'totals'));
  assert.match(totals, /at least 21\.90 M/);
  assert.doesNotMatch(totals, /at least 196,150/, 'an unpriced ore with a known volume does not make the volume short');
  const c2 = char({ ores: [ore({ ore: 'Veldspar' }), ore({ ore: 'Spodumain', priced: false, isk: null, price: null, m3: null })] });
  r.draw(vmOf({ chars: [c2], totalOres: c2.ores, unpricedOreTypes: 1 }));
  assert.match(text(one(r.root, 'totals')), /at least 196,150 m³/, 'an ore with no known volume does');
  r.draw();
  assert.doesNotMatch(text(one(r.root, 'totals')), /at least/);
});

test('without prices every ISK cell is a dash and the ore and volume stay', () => {
  const r = rig();
  const c = char({ isk: null, iskPerHourMining: null, iskPerHourSession: null, ores: [ore({ ore: 'Veldspar', priced: false, isk: null, price: null })] });
  r.ui.expanded.add('k1');
  r.draw(vmOf({ chars: [c], totalOres: c.ores, totals: { isk: null, units: 578_100, m3: 196_150, residueUnits: 5860, residueM3: 5_860_000, residueIsk: null, residueShare: 0.0101, residuePartialM3: true, residuePartialIsk: false, repro: { isk: null, partial: false, more: null } }, iskPerHourMining: null, iskPerHourSession: null, priceLabel: null, priceStatus: 'retrying', unpricedOreTypes: 1 }));
  assert.equal(cell(one(r.root, 'row'), 'isk'), '—');
  assert.equal(cell(one(r.root, 'ore-row'), 'isk'), '—');
  assert.match(text(one(r.root, 'totals')), /578,100/);
  assert.match(text(one(r.root, 'state-noprice')), /Retrying/);
});

test('an unnamed client has a Name it button; the editor sends the name to nameIt', () => {
  const r = rig();
  const c = char({ label: 'Client 3' });
  r.draw(vmOf({ chars: [c], totalOres: c.ores }));
  const b = one(r.root, 'name-it');
  assert.equal(b.tag, 'button');
  b.click();
  assert.equal(r.calls.length, 0, 'the row toggle did not fire');
  const inputs: El[] = [];
  walk(r.root, (x) => { if (x.tag === 'input') inputs.push(x); });
  assert.equal(inputs.length, 1, 'an input appeared');
  inputs[0]!.value = '  Rock Hound ';
  inputs[0]!.fire('keydown', { key: 'Enter' });
  assert.deepEqual(r.calls, [['nameIt', 'k1', 'Rock Hound']]);
  r.draw(vmOf({ chars: [char()], totalOres: [] }));
  assert.equal(has(r.root, 'name-it'), false, 'a named character has no Name it');
});

test('a redraw keeps the keyboard focus on the same control', () => {
  const r = rig();
  r.draw();
  one(r.root, 'btn-export').focus();
  r.draw();
  assert.ok(r.doc.activeElement === one(r.root, 'btn-export'), 'focus kept');
});

test('a redraw while a pointer is pressed is deferred, so a click is not lost', () => {
  const r = rig();
  r.draw();
  const before = clk(r);
  r.root.fire('pointerdown');
  r.draw();
  assert.ok(clk(r) === before, 'same element while pressed');
  r.root.fire('pointerup');
  r.draw();
  assert.ok(clk(r) !== before, 'redrawn after release');
});

// ---- redraws -------------------------------------------------------------------------------------------------------------------------------------------
const byClass = (r: El, cls: string): El[] => { const o: El[] = []; walk(r, (x) => { if (x.attrs.get('class')?.split(' ').includes(cls)) o.push(x); }); return o; };

test('no button has a button or an input below it, anywhere in the page (also with the editor open and a row open)', () => {
  const r = rig({ expanded: new Set(['k1']) });
  r.draw(vmOf({ chars: [char({ label: 'Client 2' })] }));
  one(r.root, 'name-it').click();
  const bad: string[] = [];
  walk(r.root, (b) => { if (b.tag === 'button') walk(b, (d) => { if (d !== b && (d.tag === 'button' || d.tag === 'input')) bad.push(d.tag); }); });
  assert.deepEqual(bad, []);
  assert.equal(byClass(r.root, 'ml-row-main')[0]!.tag, 'div');
});

test('the chevron is the one toggle: aria-label names the character; a click on the row, but not on a control, toggles once', () => {
  const r = rig();
  r.draw(vmOf({ chars: [char({ label: 'Client 2' })] }));
  const t = one(r.root, 'row-toggle');
  assert.equal(t.getAttribute('aria-label'), 'Show ore of Client 2');
  assert.equal(all(r.root, 'row-toggle').length, 1);
  byClass(r.root, 'ml-name')[0]!.click(); // a click on the row text
  assert.deepEqual(r.calls, [['toggleRow', 'k1']]);
  r.calls.length = 0;
  byClass(r.root, 'ml-row-main')[0]!.click();
  assert.deepEqual(r.calls, [['toggleRow', 'k1']]);
  r.calls.length = 0;
  t.click();
  assert.deepEqual(r.calls, [['toggleRow', 'k1']], 'the chevron toggles exactly once');
  r.calls.length = 0;
  r.draw(vmOf({ chars: [char({ label: 'Tessa Vael' })] }));
  assert.equal(one(r.root, 'row-toggle').getAttribute('aria-label'), 'Show ore of Tessa Vael');
  r.draw(vmOf({ chars: [char({ label: 'Client 2' })] }));
  one(r.root, 'name-it').click();
  assert.deepEqual(r.calls, [], 'Name it does not toggle');
});

// the 1 s redraw must not replace what the user holds. Unchanged structure is updated in place: same nodes, no focus() call.
test('a redraw with new figures keeps the focused node itself and never calls focus() again', () => {
  const r = rig({ expanded: new Set(['k1']) });
  r.draw();
  const exportBtn = one(r.root, 'btn-export');
  const chev = one(r.root, 'row-toggle');
  const page = one(r.root, 'ml');
  chev.focus();
  const calls = r.doc.focusCalls;
  const c2 = char({ units: 2100, isk: 10500, iskPerHourMining: 8_500_000, ores: [ore({ ore: 'Veldspar', units: 1100 }), ore({ ore: 'Scordite', units: 1000 })] });
  r.draw(vmOf({ chars: [c2], totalOres: c2.ores, miningMs: 4_351_000, iskPerHourMining: 18_300_000 }));
  assert.ok(one(r.root, 'ml') === page, 'the page node is kept');
  assert.ok(one(r.root, 'btn-export') === exportBtn, 'a button is kept');
  assert.ok(one(r.root, 'row-toggle') === chev, 'the focused chevron is the same node');
  assert.ok(r.doc.activeElement === chev, 'focus stays');
  assert.equal(r.doc.focusCalls, calls, 'focus() is not called on an unchanged structure');
  assert.equal(cell(one(r.root, 'row'), 'units'), '2,100', 'the text changed in place');
  assert.match(text(one(r.root, 'hero-active')), /18\.30/);
  assert.match(text(one(r.root, 'hero-active')), /1:12:31/);
  assert.equal(page.getAttribute('data-rate-mining'), '18300000');
  chev.click();
  assert.deepEqual(r.calls, [['toggleRow', 'k1']], 'the kept node still acts');
});

test('the role=status nodes are persistent: a text change keeps the node, so the change is announced', () => {
  const r = rig();
  r.draw();
  const line = one(r.root, 'price-line');
  r.draw(vmOf({ priceLabel: { text: 'Prices: ESI average, fetched 3 h ago. Not a sell price.', stale: true } }));
  assert.ok(one(r.root, 'price-line') === line, 'same status node');
  assert.match(text(line), /fetched 3 h ago/);
  assert.equal(line.getAttribute('data-old'), '1');
  assert.equal(line.getAttribute('role'), 'status');
  r.draw(vmOf({ priceLabel: null, priceStatus: 'retrying' }));
  const np = one(r.root, 'state-noprice');
  r.draw(vmOf({ priceLabel: null, priceStatus: 'failed' }));
  assert.ok(one(r.root, 'state-noprice') === np);
  assert.match(text(np), /Refresh prices to try again/);
  r.ui.state = 'waiting';
  r.draw(vmOf({ chars: [], totalOres: [] }));
  const w = one(r.root, 'state-waiting');
  r.draw(vmOf({ chars: [], totalOres: [] }));
  assert.ok(one(r.root, 'state-waiting') === w, 'an unchanged redraw keeps the waiting message node');
});

test('a structure change (a row inserted before the focused one) still draws right and puts the focus back on the same control', () => {
  const r = rig();
  r.draw();
  one(r.root, 'row-toggle').focus();
  const a = char({ key: 'k0', label: 'Anna' });
  r.draw(vmOf({ chars: [a, char()], totalOres: char().ores }));
  assert.equal(all(r.root, 'row').length, 2);
  const chevs = all(r.root, 'row-toggle');
  assert.equal(chevs.length, 2);
  assert.equal(chevs[1]!.getAttribute('data-key'), 'k1');
  assert.ok(r.doc.activeElement === chevs[1], 'focus is on the chevron of k1 in the new tree');
  chevs[0]!.click();
  chevs[1]!.click();
  assert.deepEqual(r.calls, [['toggleRow', 'k0'], ['toggleRow', 'k1']], 'every control acts for its own row');
  r.draw(vmOf({ chars: [], totalOres: [] }));
  assert.equal(all(r.root, 'row').length, 0);
});

test('the scroll position of the page and of an open ore block survives a redraw', () => {
  const r = rig({ expanded: new Set(['k1']) });
  r.draw();
  one(r.root, 'ml').scrollTop = 240; one(r.root, 'ml').scrollLeft = 7; one(r.root, 'ore-block').scrollTop = 33;
  r.draw();
  assert.equal(one(r.root, 'ml').scrollTop, 240);
  assert.equal(one(r.root, 'ml').scrollLeft, 7);
  assert.equal(one(r.root, 'ore-block').scrollTop, 33);
});

test('a text selection inside the page holds the redraw, and the hold ends after its bound', () => {
  const r = rig();
  r.draw();
  const first = clk(r);
  r.doc.sel = { isCollapsed: false, anchorNode: one(r.root, 'btn-export') };
  const real = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  try {
    r.draw();
    assert.ok(clk(r) === first, 'held while selected');
    now += 5_000; r.draw();
    assert.ok(clk(r) === first, 'still held inside the bound');
    now += 6_000; r.draw();
    assert.ok(clk(r) !== first, 'released after the bound');
    r.doc.sel = { isCollapsed: true, anchorNode: null };
    const second = clk(r);
    r.draw();
    assert.ok(clk(r) !== second, 'no selection: redraws');
  } finally { Date.now = real; }
  r.doc.sel = { isCollapsed: false, anchorNode: new El('div', r.doc) }; // a selection outside the page does not hold
  const before = clk(r);
  r.draw();
  assert.ok(clk(r) !== before);
});

test('the Name it editor has accessible names, and Save sends the name even when focus moves to Save first', () => {
  const r = rig();
  r.draw(vmOf({ chars: [char({ label: 'Client 2' })] }));
  assert.equal(one(r.root, 'name-it').getAttribute('aria-label'), 'Name for Client 2');
  one(r.root, 'name-it').click();
  const els: El[] = [];
  walk(r.root, (x) => { if (x.tag === 'input' || (x.tag === 'button' && x.dataT === '' && x.hasAttribute('aria-label'))) els.push(x); });
  const labels = els.map((x) => x.getAttribute('aria-label'));
  assert.deepEqual(labels, ['Name for Client 2', 'Save name for Client 2', 'Cancel naming Client 2']);
  els[0]!.value = 'Hauler';
  els[0]!.fire('focusout', { relatedTarget: els[1] }); // focus moved to Save: ignored
  els[1]!.click();
  assert.deepEqual(r.calls, [['nameIt', 'k1', 'Hauler']]);
});

test('leaving the editor cancels it and releases the hold; Cancel and Escape cancel too', () => {
  const r = rig();
  const vm = vmOf({ chars: [char({ label: 'Client 2' })] });
  r.draw(vm);
  const editor = (): El[] => { const o: El[] = []; walk(r.root, (x) => { if (x.tag === 'input') o.push(x); }); return o; };
  one(r.root, 'name-it').click();
  const before = clk(r);
  r.draw(vm);
  assert.ok(clk(r) === before, 'held while editing');
  editor()[0]!.fire('focusout', { relatedTarget: null }); // clicked or tabbed away
  assert.equal(editor().length, 0, 'editor closed');
  r.draw(vm);
  assert.ok(clk(r) !== before, 'the next tick redraws');
  assert.deepEqual(r.calls, []);
  one(r.root, 'name-it').click();
  editor()[0]!.fire('keydown', { key: 'Escape' });
  assert.equal(editor().length, 0);
  one(r.root, 'name-it').click();
  const cancel = (() => { let b: El | null = null; walk(r.root, (x) => { if (x.getAttribute('aria-label')?.startsWith('Cancel naming')) b = x; }); return b as unknown as El; })();
  cancel.click();
  assert.equal(editor().length, 0);
  assert.deepEqual(r.calls, []);
});

test('an open editor ends when its row disappears, and after its own bound', () => {
  const r = rig();
  r.draw(vmOf({ chars: [char({ label: 'Client 2' })] }));
  one(r.root, 'name-it').click();
  const gone = char({ key: 'k9', label: 'Other' });
  r.draw(vmOf({ chars: [gone], totalOres: gone.ores }));
  assert.equal(has(r.root, 'name-it'), false);
  assert.match(text(r.root), /Other/, 'redrawn');
  const real = Date.now;
  let now = 5_000_000;
  Date.now = () => now;
  try {
    r.draw(vmOf({ chars: [char({ label: 'Client 2' })] }));
    one(r.root, 'name-it').click();
    const b = clk(r);
    now += 30_000; r.draw(vmOf({ chars: [char({ label: 'Client 2' })] }));
    assert.ok(clk(r) === b, 'held inside the bound');
    now += 40_000; r.draw(vmOf({ chars: [char({ label: 'Client 2' })] }));
    assert.ok(clk(r) !== b, 'released after the bound');
  } finally { Date.now = real; }
});

// the price lines say what is true.
test('no network grant: an honest unavailable line, not "Loading prices" (M2)', () => {
  const r = rig();
  r.draw(vmOf({ priceLabel: null, priceStatus: 'unavailable' }));
  const t = text(one(r.root, 'state-noprice'));
  assert.match(t, /Prices unavailable: the data API is not granted/);
  assert.doesNotMatch(t, /Loading/);
  r.draw(vmOf({ priceLabel: null, priceStatus: 'none' }));
  assert.match(text(one(r.root, 'state-noprice')), /Loading prices/);
});

test('a failed refresh is visible under an older price label, with the retry hint (M3)', () => {
  const r = rig();
  const old = { text: 'Prices: ESI average, fetched 20 h ago (cached). Not a sell price.', stale: true };
  r.draw(vmOf({ priceLabel: old, priceStatus: 'retrying' }));
  assert.match(text(one(r.root, 'price-line')), /20 h ago/);
  assert.deepEqual(all(r.root, 'price-note').map(text), ['Could not refresh prices: retrying every minute.']);
  r.draw(vmOf({ priceLabel: old, priceStatus: 'failed' }));
  assert.deepEqual(all(r.root, 'price-note').map(text), ['Could not refresh prices. Use Refresh prices to try again.']);
  r.draw(vmOf({ priceLabel: old, priceStatus: 'ok' }));
  assert.equal(has(r.root, 'price-note'), false);
  r.draw(vmOf({ priceLabel: old, priceStatus: 'loading' }));
  assert.equal(has(r.root, 'price-note'), false, 'loading is not a failure');
});

test('a best-sell call that is only waiting says loading, a failed one says unavailable (M4)', () => {
  const r = rig();
  const c = char();
  r.draw(vmOf({ chars: [c], totalOres: c.ores, basis: 'jita', fallbackOres: ['Kernite'], pendingOres: ['Omber', 'Plagioclase'] }));
  assert.deepEqual(all(r.root, 'price-note').map(text), [
    'Jita sell unavailable for Kernite: average shown.',
    'Jita sell loading for Omber, Plagioclase: average shown until it arrives.',
  ]);
});

const LEGAL_TEXT = 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.';
test('legal: the Fenris footer is the last child of .ml, once, with role=contentinfo and the exact text, in every state and after a redraw', () => {
  const states: Array<UiState['state']> = ['live', 'rebuilding', 'waiting', 'revoked', 'language'];
  const r = rig();
  for (const state of states) {
    r.ui.state = state;
    for (let i = 0; i < 2; i++) { // the second draw syncs the kept tree: still one footer, still last
      r.draw();
      const page = r.root.children[0]!;
      assert.equal(page.getAttribute('class'), 'ml', state);
      const feet = (() => { const o: El[] = []; walk(r.root, (x) => { if (x.tag === 'footer') o.push(x); }); return o; })();
      assert.equal(feet.length, 1, `${state}: one footer`);
      assert.equal(page.children.at(-1), feet[0], `${state}: last child of .ml`);
      assert.equal(feet[0]!.getAttribute('class'), 'ml-legal');
      assert.equal(feet[0]!.getAttribute('role'), 'contentinfo');
      assert.equal(feet[0]!.textContent, LEGAL_TEXT, state);
    }
  }
});

test('residue partial flags are per figure: m3 only, then ISK only; a share just under 10% never reads 10.0%', () => {
  const m3Only = { residuePartialM3: true, residuePartialIsk: false, repro: { isk: null, partial: false, more: null } };
  const iskOnly = { residuePartialM3: false, residuePartialIsk: true, repro: { isk: null, partial: false, more: null } };
  const tot = (f: object, share = 0.5) => ({ isk: 1, units: 1, m3: 1, residueUnits: 5, residueM3: 5000, residueIsk: 100, residueShare: share, ...f }) as ViewModel['totals'];
  const r = rig({ expanded: new Set(['k1']) });
  r.draw(vmOf({ chars: [char({ residueM3: 5000, residueIsk: 100, ...m3Only })], totals: tot(m3Only) }));
  assert.equal(cell(one(r.root, 'residue-row'), 'm3'), 'at least 5,000');
  assert.equal(cell(one(r.root, 'residue-row'), 'isk'), '0.10 k');
  assert.match(text(one(r.root, 'totals')), /at least 5,000 m³ · 0\.10 k ISK/);
  r.draw(vmOf({ chars: [char({ residueM3: 5000, residueIsk: 100, ...iskOnly })], totals: tot(iskOnly) }));
  assert.equal(cell(one(r.root, 'residue-row'), 'm3'), '5,000');
  assert.equal(cell(one(r.root, 'residue-row'), 'isk'), 'at least 0.10 k');
  assert.match(text(one(r.root, 'totals')), /5,000 m³ · at least 0\.10 k ISK/);
  r.draw(vmOf({ chars: [char({ residueShare: 0.0995 })], totals: tot({ residuePartialM3: false, residuePartialIsk: false, repro: { isk: null, partial: false, more: null } }, 0.0995) }));
  assert.match(text(one(r.root, 'totals')), /· 10%$/);
  assert.equal(cell(one(r.root, 'residue-row'), 'eff'), '10%');
});

// ---- Reprocessed value (board 2026-12-19) --------------------------------------------------------------------------------------------------------
const rore = (name: string, isk: number | null, repro: Partial<OreRow['repro']>, o: Partial<OreRow> = {}): OreRow =>
  ore({ ore: name, isk, ...o, repro: { isk: null, reprocessable: true, remainderUnits: 0, minerals: [], mixed: false, more: null, ...repro } });
const moreOf = (e: El, k: string): string | null => { let v: string | null = null; walk(e, (x) => { if (x.attrs.get('data-k') === k && v === null) v = x.attrs.get('data-more') ?? '-'; }); return v === '-' ? null : v; };
const srIn = (e: El): boolean => { let f = false; walk(e, (x) => { if (x.attrs.get('class') === 'ml-sr' && x.textContent === 'higher') f = true; }); return f; };
const totalTile = (r: El, lab: string): El => all(r, 'totals')[0]!.children.find((c) => c.children[0]!.textContent === lab)!;

test('the character list and the open ore block have a Reprocessed column after ISK, in the header, the rows and the residue row', () => {
  const r = rig({ expanded: new Set(['k1']) });
  r.draw(vmOf({ chars: [char({ repro: { isk: 9_890_000, partial: false, more: null } })] }));
  const head = (cols: El): string[] => cols.children.filter((c) => c.attrs.has('data-k')).map((c) => `${c.attrs.get('data-k')}=${c.textContent}`);
  const list = one(r.root, 'row').parent!;
  assert.deepEqual(head(list.children[0]!), ['units=Units', 'm3=m³', 'isk=ISK', 'repro=Reprocessed', 'rate=ISK/h mining', 'eff=ISK/h session']);
  assert.equal(cell(one(r.root, 'row').children[0]!, 'repro'), '9.89 M');
  const ob = one(r.root, 'ore-block');
  assert.deepEqual(head(ob.children[0]!), ['units=Units', 'm3=m³', 'isk=ISK', 'repro=Reprocessed', 'crit=Crit hits', 'eff=Share']);
  assert.equal(cell(one(r.root, 'residue-row'), 'repro'), '—', 'the residue row has a dash');
});

test('an ore row shows the reprocessed value, or a dash and the title "Not reprocessable" on the ore name span', () => {
  const r = rig({ expanded: new Set(['k1']) });
  const ores = [
    rore('Veldspar', 5000, { isk: 7_000_000, remainderUnits: 50, minerals: [{ id: 34, name: 'Tritanium', qty: 85_372 }, { id: 35, name: 'Pyerite', qty: 15_980 }] }),
    rore('Fullerite-C50', 3_000_000, { reprocessable: false, isk: null }),
    rore('Kernite', 100, { isk: null }), // reprocessable, but a needed price is missing
  ];
  r.draw(vmOf({ chars: [char({ ores })] }));
  const rows = all(r.root, 'ore-row');
  assert.equal(cell(rows[0]!, 'repro'), '7.00 M');
  assert.equal(rows[0]!.children[0]!.getAttribute('title'), 'Reprocesses to: 85,372 Tritanium, 15,980 Pyerite');
  assert.equal(cell(rows[1]!, 'repro'), '—');
  assert.equal(rows[1]!.children[0]!.getAttribute('title'), 'Not reprocessable');
  assert.equal(rows[1]!.children[0]!.children[0]!.getAttribute('title'), null, 'the title is on the who span, as on the board');
  assert.equal(cell(rows[2]!, 'repro'), '—');
});

test('an ore with no whole portion yet has no mineral title', () => {
  const r = rig({ expanded: new Set(['k1']) });
  r.draw(vmOf({ chars: [char({ ores: [rore('Veldspar', 990, { isk: 990, remainderUnits: 99 })] })] }));
  assert.equal(one(r.root, 'ore-row').children[0]!.getAttribute('title'), null);
});

test('the fifth totals tile is Reprocessed, right after ISK', () => {
  const r = rig();
  r.draw(vmOf({ totals: { ...vmOf().totals, repro: { isk: 21_880_000, partial: false, more: null } } }));
  const labs = all(r.root, 'totals')[0]!.children.map((c) => c.children[0]!.textContent);
  assert.deepEqual(labs, ['ISK', 'Reprocessed', 'Ore', 'Volume', 'Residue']);
  assert.equal(totalTile(r.root, 'Reprocessed').children[1]!.textContent, '21.88 M');
});

test('the compare marker sits on the strictly higher value only: character row, ore row and totals tile, with the hidden word "higher"', () => {
  const r = rig({ expanded: new Set(['k1']) });
  const o = rore('Veldspar', 5000, { isk: 4000, more: 'raw' });
  const o2 = rore('Kernite', 3000, { isk: 4000, more: 'repro' });
  r.draw(vmOf({ chars: [char({ ores: [o, o2], repro: { isk: 4000, partial: false, more: 'repro' } })], totals: { ...vmOf().totals, repro: { isk: 1, partial: false, more: 'raw' } } }));
  const rows = all(r.root, 'ore-row');
  assert.equal(moreOf(rows[0]!, 'isk'), '1'); assert.equal(moreOf(rows[0]!, 'repro'), null);
  assert.equal(moreOf(rows[1]!, 'isk'), null); assert.equal(moreOf(rows[1]!, 'repro'), '1');
  const main = one(r.root, 'row').children[0]!;
  assert.equal(moreOf(main, 'isk'), null); assert.equal(moreOf(main, 'repro'), '1');
  assert.ok(text(main).includes('higher'));
  assert.equal(totalTile(r.root, 'ISK').getAttribute('data-more'), '1');
  assert.ok(srIn(totalTile(r.root, 'ISK')));
  assert.equal(totalTile(r.root, 'Reprocessed').getAttribute('data-more'), null);
  assert.equal(srIn(totalTile(r.root, 'Reprocessed')), false);
});

test('no marker and no "higher" text when the view model has no more (equal, partial, pending or fallback values)', () => {
  const r = rig({ expanded: new Set(['k1']) });
  r.draw(vmOf({ chars: [char({ ores: [rore('Veldspar', 5000, { isk: 5000 })], repro: { isk: 5000, partial: false, more: null } })] }));
  let any = false;
  walk(r.root, (x) => { if (x.attrs.has('data-more')) any = true; });
  assert.equal(any, false);
  assert.doesNotMatch(text(r.root), /higher/);
});

test('a partial reprocessed sum reads "at least" in the character row and the tile; a dash stays a dash', () => {
  const r = rig();
  r.draw(vmOf({ chars: [char({ repro: { isk: 9_000_000, partial: true, more: null } })], totals: { ...vmOf().totals, repro: { isk: 21_000_000, partial: true, more: null } }, unpricedMaterials: 2 }));
  assert.equal(cell(one(r.root, 'row').children[0]!, 'repro'), 'at least 9.00 M');
  assert.equal(totalTile(r.root, 'Reprocessed').children[1]!.textContent, 'at least 21.00 M');
  r.draw(vmOf({ chars: [char({ repro: { isk: null, partial: true, more: null } })], totals: { ...vmOf().totals, repro: { isk: null, partial: true, more: null } } }));
  assert.equal(cell(one(r.root, 'row').children[0]!, 'repro'), '—');
  assert.equal(totalTile(r.root, 'Reprocessed').children[1]!.textContent, '—');
});

test('Jita sell still loading for the minerals: the ore row, the character row and the tile read "at least", no marker (board state "Reprocessed: Jita sell still loading")', () => {
  const r = rig({ expanded: new Set(['k1']) });
  const o = rore('Veldspar', 5000, { isk: 7_000_000, mixed: true, pending: true, more: null });
  r.draw(vmOf({ pendingMaterials: ['Tritanium'], chars: [char({ ores: [o], repro: { isk: 7_000_000, partial: true, more: null } })], totals: { ...vmOf().totals, repro: { isk: 7_000_000, partial: true, more: null } } }));
  assert.equal(cell(one(r.root, 'ore-row'), 'repro'), 'at least 7.00 M');
  assert.equal(cell(one(r.root, 'row').children[0]!, 'repro'), 'at least 7.00 M');
  assert.equal(totalTile(r.root, 'Reprocessed').children[1]!.textContent, 'at least 7.00 M');
  assert.equal(totalTile(r.root, 'ISK').children[1]!.textContent.startsWith('at least'), false, 'the raw ISK stays complete');
  let any = false;
  walk(r.root, (x) => { if (x.attrs.has('data-more')) any = true; });
  assert.equal(any, false);
});

test('an unpriced ore makes the reprocessed figures "at least" too (also on the character row when only the raw ore is unpriced: intended)', () => {
  const r = rig();
  r.draw(vmOf({ unpricedOreTypes: 1, chars: [char({ ores: [ore({ ore: 'Veldspar', priced: false, isk: null })], repro: { isk: 5, partial: false, more: null } })], totals: { ...vmOf().totals, repro: { isk: 5, partial: false, more: null } } }));
  assert.match(cell(one(r.root, 'row').children[0]!, 'repro'), /^at least /);
  assert.match(totalTile(r.root, 'Reprocessed').children[1]!.textContent, /^at least /);
});

test('the assumption line is one data-t="repro-line" paragraph under the price line, with the exact board text, also without prices', () => {
  const r = rig();
  r.draw();
  const line = one(r.root, 'repro-line');
  assert.equal(line.tag, 'p');
  assert.equal(line.getAttribute('class'), 'ml-price');
  assert.equal(text(line), 'Reprocessed: full yield 90.63 % (all skills V, RX-804 implant, Tatara with a T2 reprocessing rig in null-sec), no structure tax. Whole portions only; the remainder stays ore at the ore price.');
  const body = one(r.root, 'price-line').parent!;
  assert.equal(body.children[body.children.indexOf(one(r.root, 'price-line')) + 1], line);
  r.draw(vmOf({ priceLabel: null, priceStatus: 'retrying' }));
  assert.equal(all(r.root, 'repro-line').length, 1);
  r.draw(vmOf(), { ...r.ui, state: 'waiting' });
  assert.equal(has(r.root, 'repro-line'), false, 'not in the waiting state');
});

test('mineral notes: unpriced types, Jita-loading minerals, and fallback minerals join the existing fallback note', () => {
  const r = rig();
  r.draw(vmOf({ unpricedMaterials: 2 }));
  assert.deepEqual(all(r.root, 'price-note').map(text), ['2 mineral types are not priced: reprocessed values are partial.']);
  r.draw(vmOf({ unpricedMaterials: 1 }));
  assert.deepEqual(all(r.root, 'price-note').map(text), ['1 mineral type is not priced: reprocessed values are partial.']);
  r.draw(vmOf({ basis: 'jita', pendingMaterials: ['Pyerite', 'Tritanium'] }));
  assert.deepEqual(all(r.root, 'price-note').map(text), ['Jita sell loading for Pyerite, Tritanium: reprocessed values are partial until they arrive.']);
  r.draw(vmOf({ basis: 'jita', fallbackOres: ['Kernite'], fallbackMaterials: ['Isogen'], pendingOres: ['Omber'] }));
  assert.deepEqual(all(r.root, 'price-note').map(text), ['Jita sell unavailable for Kernite, Isogen: average shown.', 'Jita sell loading for Omber: average shown until it arrives.']);
  r.draw(vmOf());
  assert.equal(has(r.root, 'price-note'), false);
});

test('a fully priced value on the fallback average is not "at least" in the ore row (the price note marks it)', () => {
  const r = rig({ expanded: new Set(['k1']) });
  const o = rore('Veldspar', 5000, { isk: 7_000_000, mixed: true, pending: false, more: null });
  r.draw(vmOf({ basis: 'jita', fallbackMaterials: ['Tritanium'], chars: [char({ ores: [o], repro: { isk: 7_000_000, partial: false, more: null } })], totals: { ...vmOf().totals, repro: { isk: 7_000_000, partial: false, more: null } } }));
  assert.equal(cell(one(r.root, 'ore-row'), 'repro'), '7.00 M');
  assert.equal(totalTile(r.root, 'Reprocessed').children[1]!.textContent, '7.00 M');
  assert.match(all(r.root, 'price-note').map(text).join('|'), /Jita sell unavailable for Tritanium: average shown/);
});

test('ISK of 1,000 M and more reads in billions (tile, hero)', () => {
  const r = rig();
  r.draw(vmOf({ iskPerHourMining: 2_233_920_000, iskPerHourSession: 5_780_000, totals: { ...vmOf().totals, repro: { isk: 2_233_920_000, partial: true, more: null } } }));
  assert.equal(totalTile(r.root, 'Reprocessed').children[1]!.textContent, 'at least 2.23 B');
  assert.equal(text(one(r.root, 'hero-active')).includes('2.23 B ISK/h'), true);
  assert.equal(text(one(r.root, 'hero-session')).includes('5.78 M ISK/h'), true);
});

test('an ore priced as its compressed form adds one price note and a title on the ore name', () => {
  const r = rig({ expanded: new Set(['k1']) });
  const c = char({ ores: [ore({ ore: 'Loparite', priceForm: 'compressed' }), ore({ ore: 'Veldspar', priceForm: 'ore' })] });
  r.draw(vmOf({ chars: [c], totalOres: c.ores }));
  const notes = all(r.root, 'price-note').map(text);
  assert.deepEqual(notes.filter((n) => /compressed/.test(n)), ['Priced as the compressed form where that trades: compressing keeps the units (one compressed unit is one mined unit).']);
  const rows = all(r.root, 'ore-row');
  assert.match(rows[0]!.children[0]!.getAttribute('title') ?? '', /priced as Compressed Loparite/);
  assert.doesNotMatch(rows[1]!.children[0]!.getAttribute('title') ?? '', /Compressed/);
  const c2 = char({ ores: [ore({ ore: 'Veldspar', priceForm: 'ore' }), ore({ ore: 'Scordite' })] });
  r.draw(vmOf({ chars: [c2], totalOres: c2.ores }));
  assert.equal(all(r.root, 'price-note').map(text).some((n) => /compressed/.test(n)), false, 'no note when nothing is priced as compressed');
});

// ---- "Reprocesses to" table (board 2026-12-22) ------------------------------------------------------------------------------------------------------
const PRODUCTS: ViewModel['products'] = {
  rows: [
    { id: 16275, name: 'Strontium Clathrates', qty: 108, price: 3400, isk: 367_200 },
    { id: 34, name: 'Tritanium', qty: 85_372, price: 4.1, isk: 350_025.2 },
    { id: 35, name: 'Pyerite', qty: 2492, price: null, isk: null },
  ],
  rest: { units: 97, isk: 4975, atLeast: true },
  raw: { units: 1200, isk: 960_000, atLeast: false },
};
const vmProducts = (repro = { isk: 1_682_200 as number | null, partial: false, more: null }): ViewModel => {
  const base = vmOf({ products: PRODUCTS });
  return { ...base, totals: { ...base.totals, repro } };
};
const lineOf = (r: El): string[] => ['qty', 'price', 'repro'].map((k) => cell(r, k));

test('the session table lists the products, the part portions, the not reprocessable ore and the total, as on the board', () => {
  const r = rig();
  r.draw(vmProducts());
  const t = one(r.root, 'products');
  assert.equal(t.getAttribute('class'), 'ml-prod');
  assert.equal(t.getAttribute('role'), 'table');
  assert.equal(t.getAttribute('aria-label'), 'Reprocesses to');
  assert.deepEqual(t.children[0]!.children.map(text), ['Reprocesses to', 'Quantity', 'Unit price', 'ISK']);
  const rows = all(r.root, 'product-row');
  assert.deepEqual(rows.map((x) => [text(x.children[0]!), ...lineOf(x)]), [
    ['Strontium Clathrates', '108', '3,400.00', '0.37 M'], ['Tritanium', '85,372', '4.10', '0.35 M'], ['Pyerite', '2,492', '—', '—'],
  ]);
  const rest = one(r.root, 'product-rest'), raw = one(r.root, 'product-raw'), total = one(r.root, 'product-total');
  assert.deepEqual([text(rest.children[0]!), ...lineOf(rest), rest.getAttribute('data-rest')], ['Stays ore (part portions)', '97', '—', 'at least 4.97 k', '1']);
  assert.deepEqual([text(raw.children[0]!), ...lineOf(raw), raw.getAttribute('data-rest')], ['Not reprocessable (ore price)', '1,200', '—', '0.96 M', '1']);
  assert.deepEqual([text(total.children[0]!), ...lineOf(total), total.getAttribute('data-total')], ['Total', '', '', '1.68 M', '1']);
  for (const x of [...rows, rest, raw, total]) assert.equal(x.getAttribute('role'), 'row');
});

test('the session table total reads "at least" when the Reprocessed sum is partial, and a dash when nothing is priced', () => {
  const r = rig();
  r.draw(vmProducts({ isk: 1_682_200, partial: true, more: null }));
  assert.equal(cell(one(r.root, 'product-total'), 'repro'), 'at least 1.68 M');
  r.draw(vmProducts({ isk: null, partial: true, more: null }));
  assert.equal(cell(one(r.root, 'product-total'), 'repro'), '—');
});

test('the session table sits between the price notes and the character list; no products, no table', () => {
  const r = rig();
  r.draw({ ...vmProducts(), unpricedMaterials: 1 });
  const order: string[] = [];
  walk(r.root, (x) => { if (x.dataT === 'repro-line' || x.dataT === 'price-note' || x.dataT === 'products' || x.dataT === 'row') order.push(x.dataT); });
  assert.deepEqual(order, ['repro-line', 'price-note', 'products', 'row']);
  r.draw(vmOf());
  assert.equal(has(r.root, 'products'), false);
});

test('the 0.4.0 elements stay: compressed-price note, Residue tile and residue row with m3, ISK and share, and the residue note', () => {
  const r = rig({ expanded: new Set(['k1']) });
  const c = char({ ores: [ore({ ore: 'Veldspar', priceForm: 'compressed' })] });
  r.draw({ ...vmProducts(), chars: [c], totalOres: c.ores });
  assert.ok(all(r.root, 'price-note').map(text).some((n) => n.startsWith('Priced as the compressed form where that trades')));
  assert.match(text(one(r.root, 'totals')), /Residue5,860 u · 5,860,000 m³ · 2\.50 M ISK · 1\.0%/);
  const res = one(r.root, 'residue-row');
  assert.deepEqual([cell(res, 'm3'), cell(res, 'isk'), cell(res, 'eff')], ['3,120,000', '1.50 M', '61%']);
  assert.match(text(one(r.root, 'ore-block')), /Residue is lost, not in your hold: it is valued here only to show the loss, and never added to the units, volume or ISK above\. Its share is residue over mined plus residue, in units\./);
});

test('an open pilot shows under each ore its own products and part portion, not the session\'s; gas has no lines', () => {
  const r = rig({ expanded: new Set(['k1']) });
  const veld = { ...rore('Veldspar', 5000, { remainderUnits: 40, minerals: [{ id: 34, name: 'Tritanium', qty: 1000 }, { id: 99, name: 'Unpriced', qty: 3 }] }), price: 15 };
  const gas = { ...rore('Fullerite-C50', 100, { reprocessable: false, isk: null }), price: 800 };
  const products = {
    rows: [{ id: 34, name: 'Tritanium', qty: 500_000, price: 4, isk: 2_000_000 }, { id: 99, name: 'Unpriced', qty: 9, price: null, isk: null }],
    rest: { units: 900, isk: 13_500, atLeast: false }, raw: null,
  };
  r.draw(vmOf({ chars: [char({ ores: [veld, gas] })], products }));
  const block = one(r.root, 'ore-block');
  assert.deepEqual(block.children.slice(1).map((c) => c.attrs.get('data-t') ?? c.attrs.get('class')), ['ore-row', 'made-row', 'made-row', 'made-row', 'ore-row', 'residue-row', 'ml-note']);
  const made = all(r.root, 'made-row');
  assert.deepEqual(made.map((m) => m.children[0]!.textContent), ['1,000 Tritanium', '3 Unpriced', '40 units stay ore']);
  assert.deepEqual(made.map((m) => cell(m, 'repro')), ['4.00 k', '—', '0.60 k']);
  assert.equal(made[0]!.attrs.get('class'), 'ml-cols ml-made');
  assert.equal(made[0]!.children[0]!.attrs.get('class'), 'ml-who');
  assert.deepEqual(made[0]!.children.map((c) => c.attrs.get('data-k') ?? ''), ['', 'units', 'm3', 'isk', 'repro', 'crit', 'eff', '']);
  assert.deepEqual(['units', 'm3', 'isk', 'crit', 'eff'].map((k) => cell(made[0]!, k)), ['', '', '', '', '']);
});

test('the product lines under an ore update in place on a redraw', () => {
  const r = rig({ expanded: new Set(['k1']) });
  const draw = (qty: number): void => {
    const o = { ...rore('Veldspar', 5000, { minerals: [{ id: 34, name: 'Tritanium', qty }] }), price: 15 };
    r.draw(vmOf({ chars: [char({ ores: [o] })], products: { rows: [{ id: 34, name: 'Tritanium', qty, price: 4000, isk: qty * 4000 }], rest: null, raw: null } }));
  };
  draw(1000);
  const before = one(r.root, 'made-row');
  assert.equal(cell(before, 'repro'), '4.00 M');
  draw(2000);
  assert.equal(one(r.root, 'made-row'), before);
  assert.equal(before.children[0]!.textContent, '2,000 Tritanium');
  assert.equal(cell(before, 'repro'), '8.00 M');
});
