// Projects > Defaults, the one editor of every default for new projects: the price side, the four hauling values, the
// default Home (the stored market key) and the slot limits per pilot. The panel runs on the fake DOM over a small in-memory store. Strings and attributes only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc, mount } from './fakedom.js';
import type { El } from './fakedom.js';
import { mountDefaults } from '../src/ui/defaults-panel.js';
import type { DefaultsDeps } from '../src/ui/defaults-panel.js';
import { SLOT_MAX } from '../src/store/validate.js';
import { mountNotify } from '../src/ui/notify-settings.js';
import { mountProjects } from '../src/ui/projects.js';
import type { ProjectsDeps } from '../src/ui/projects.js';
import type { MyMarket, Settings } from '../src/store/schema.js';

const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const one = (root: El, t: string): El => { const x = byT(root, t); assert.equal(x.length, 1, `${t} x${x.length}`); return x[0]!; };
const tick = async (): Promise<void> => { for (let i = 0; i < 4; i++) await new Promise((f) => setImmediate(f)); };

const PILOTS = [{ id: 90000001, name: 'Pilot A' }, { id: 90000002, name: 'Pilot B' }];

interface Opts { settings?: Settings; market?: MyMarket | null; pilots?: { id: number; name: string }[]; refuse?: boolean }
function rig(o: Opts = {}) {
  (globalThis as { document: unknown }).document = doc;
  doc.activeElement = null;
  let settings: Settings = structuredClone(o.settings ?? {});
  let market: MyMarket | null = o.market ?? null;
  const writes: Settings[] = [];
  const marketWrites: MyMarket[] = [];
  let pilots = o.pilots ?? PILOTS;
  /** While set, a write waits for it (a save that is still pending). */
  let gate: Promise<void> | null = null;
  let refuse = o.refuse === true;
  let getThrows = 0;
  let calls = 0;
  let refuseAt = -1;
  const store = {
    getSettings: (): Settings => { if (getThrows > 0) { getThrows--; throw new Error('read failed'); } return structuredClone(settings); },
    setSettings: async (s: Settings): Promise<void> => { if (gate !== null) await gate; calls++; if (refuse || calls === refuseAt) throw new Error('refused'); writes.push(structuredClone(s)); settings = structuredClone(s); },
    getMarket: (): MyMarket | null => (market === null ? null : structuredClone(market)),
    setMarket: async (m: MyMarket): Promise<void> => { marketWrites.push(structuredClone(m)); market = structuredClone(m); },
    clearMarket: async (): Promise<void> => { market = null; },
    listFacilities: () => [],
  };
  const deps = {
    store, pilots: () => pilots, hub: 'jita',
    cache: { cell: () => undefined, requestMarket: async () => undefined, marketCell: () => undefined },
  } as unknown as DefaultsDeps;
  const p = mountDefaults(deps);
  return { p, el: mount(p.el as unknown as El), store, writes, marketWrites, settings: () => settings, refuse: (v: boolean) => { refuse = v; }, refuseNth: (n: number): void => { refuseAt = calls + n; }, readThrowsOnce: () => { getThrows = 1; },
    setPilots: (p: { id: number; name: string }[]): void => { pilots = p; },
    hold: (): (() => void) => { let open!: () => void; gate = new Promise<void>((f) => { open = f; }); return () => { gate = null; open(); }; } };
}
type R = ReturnType<typeof rig>;
const type = async (r: R, t: string, v: string): Promise<void> => { const i = one(r.el, t); i.value = v; i.fire('change'); await tick(); };
const cell = (r: R, pilot: number, kind: string): El => {
  const label = `${PILOTS.find((p) => p.id === pilot)!.name} ${kind[0]!.toUpperCase()}${kind.slice(1)}`;
  return byT(r.el, 'slot-cell').find((c) => c.getAttribute('aria-label') === label)!;
};
const typeCell = async (r: R, pilot: number, kind: string, v: string): Promise<void> => { const c = cell(r, pilot, kind); c.value = v; c.fire('change'); await tick(); };
const errors = (r: R): string[] => byT(r.el, 'defaults-error').map((e) => e.textContent);
const ERR = {
  rate: 'Rate is a number in ISK per m³, such as 850.',
  fee: 'Collateral fee is a percentage from 0 to 100.',
  maxvol: 'Max volume is a number in m³ with no spaces or commas, such as 350000.',
  minreward: 'Minimum reward is a number in ISK with no spaces or commas, such as 1200000.',
};

test('the Defaults panel saves side, haul, Home and slotLimits to the plugin store', async () => {
  const r = rig();
  assert.equal(r.el.getAttribute('data-t'), 'defaults-settings');
  assert.equal(r.el.getAttribute('aria-label'), 'Defaults for new projects');
  assert.equal(r.el.kids[0]!.textContent, 'Defaults for new projects');
  assert.equal(one(r.el, 'defaults-note').textContent, 'Existing projects keep their own copy.');
  const side = one(r.el, 'defaults-side');
  assert.equal(side.getAttribute('role'), 'group');
  assert.deepEqual(side.kids.map((b) => `${b.textContent}=${b.getAttribute('aria-pressed')}`), ['Jita sell=true', 'Jita buy=false']);
  side.kids[1]!.fire('click');
  await tick();
  assert.deepEqual(r.writes.at(-1)!.defaults, { side: 'buy' });
  assert.deepEqual(side.kids.map((b) => b.getAttribute('aria-pressed')), ['false', 'true']);
  side.kids[0]!.fire('click');
  await tick();
  assert.deepEqual(r.writes.at(-1)!.defaults, { side: 'sell' });
  await type(r, 'defaults-rate', '850');
  assert.deepEqual(r.writes.at(-1)!.defaults!.haul, { rateH: 85000 });
  await typeCell(r, 90000001, 'science', '3');
  assert.deepEqual(r.writes.at(-1)!.defaults!.slotLimits, { '90000001': { science: 3 } });
  // Home: a pick through the store-mode control calls setMarket
  const pick = one(r.el, 'my-market');
  pick.value = 'h:amarr';
  pick.fire('change');
  await tick();
  assert.deepEqual(r.marketWrites, [{ v: 1, kind: 'hub', hub: 'amarr' }]);
  assert.deepEqual(r.settings().defaults, { side: 'sell', haul: { rateH: 85000 }, slotLimits: { '90000001': { science: 3 } } });
});

test('a hauling input converts on save with the stated rounding; clearing it removes that value', async () => {
  const r = rig();
  await type(r, 'defaults-rate', '12.345');
  await type(r, 'defaults-fee', '1.5');
  await type(r, 'defaults-maxvol', '350000.00009');
  await type(r, 'defaults-minreward', '1200000');
  assert.deepEqual(r.settings().defaults!.haul, { rateH: 1235, feeE4: 150, maxM3E4: 3500000000, minRewardH: 120000000 });
  await type(r, 'defaults-fee', '  ');
  assert.deepEqual(r.settings().defaults!.haul, { rateH: 1235, maxM3E4: 3500000000, minRewardH: 120000000 });
  await type(r, 'defaults-maxvol', '0.00001');
  assert.deepEqual(r.settings().defaults!.haul, { rateH: 1235, minRewardH: 120000000 }, 'a volume that floors to 0 is empty');
  await type(r, 'defaults-rate', '');
  await type(r, 'defaults-minreward', '');
  assert.equal('haul' in r.settings().defaults!, false, 'haul is dropped when it ends up empty');
  assert.deepEqual(errors(r), []);
});

test('an invalid hauling entry is not saved and shows its error', async () => {
  const r = rig({ settings: { defaults: { haul: { rateH: 85000, feeE4: 150, maxM3E4: 3500000000, minRewardH: 120000000 } } } });
  const before = r.writes.length;
  for (const [t, id, v] of [['defaults-rate', 'rate', '8,50'], ['defaults-fee', 'fee', '150'], ['defaults-maxvol', 'maxvol', '350 000'], ['defaults-minreward', 'minreward', '1.2e6']] as const) {
    await type(r, t, v);
    const field = byT(r.el, 'defaults-field').find((f) => f.getAttribute('data-id') === id)!;
    assert.equal(one(r.el, t).getAttribute('aria-invalid'), 'true', `${id} marked`);
    assert.equal(field.querySelectorAll('[data-t="defaults-error"]')[0]!.textContent, ERR[id]);
    assert.equal(one(r.el, t).value, v, 'the typed text stays');
    assert.equal(field.querySelectorAll('[data-t="defaults-error"]')[0]!.getAttribute('role'), 'alert');
  }
  assert.equal(r.writes.length, before, 'nothing saved');
  assert.deepEqual(r.settings().defaults!.haul, { rateH: 85000, feeE4: 150, maxM3E4: 3500000000, minRewardH: 120000000 });
  assert.equal(errors(r).length, 4);
  await type(r, 'defaults-fee', '2');
  assert.equal(errors(r).length, 3, 'a later valid entry clears its own error only');
  assert.equal(one(r.el, 'defaults-fee').getAttribute('aria-invalid'), null);
  assert.equal(r.settings().defaults!.haul!.feeE4, 200);
});

test('saving a default keeps every other Settings field', async () => {
  const r = rig({ settings: { hub: 'amarr', priority: ['p1'], assist: true, notifications: { stockShort: false }, defaults: { side: 'buy', haul: { rateH: 7 }, slotLimits: { '90000009': { reactions: 1 } } } } as Settings });
  await type(r, 'defaults-fee', '3');
  await typeCell(r, 90000002, 'manufacturing', '4');
  one(r.el, 'defaults-side').kids[0]!.fire('click');
  await tick();
  const s = r.settings() as Record<string, unknown>;
  assert.equal(s.hub, 'amarr');
  assert.deepEqual(s.priority, ['p1']);
  assert.equal(s.assist, true);
  assert.deepEqual(s.notifications, { stockShort: false });
  assert.deepEqual(s.defaults, { side: 'sell', haul: { rateH: 7, feeE4: 300 }, slotLimits: { '90000009': { reactions: 1 }, '90000002': { manufacturing: 4 } } });
});

test('stored defaults are drawn back as plain decimals, the Hauling not included chip follows the stored values', async () => {
  const r = rig({ settings: { defaults: { side: 'buy', haul: { rateH: 85000, feeE4: 150, maxM3E4: 3500000000 }, slotLimits: { '90000001': { manufacturing: 2, reactions: 0 } } } } });
  assert.deepEqual(['rate', 'fee', 'maxvol', 'minreward'].map((id) => one(r.el, `defaults-${id}`).value), ['850', '1.5', '350000', '']);
  assert.equal(one(r.el, 'defaults-fee').getAttribute('aria-label'), 'Collateral fee (%)');
  assert.equal(one(r.el, 'defaults-rate').getAttribute('inputmode'), 'decimal');
  assert.deepEqual(one(r.el, 'defaults-side').kids.map((b) => b.getAttribute('aria-pressed')), ['false', 'true']);
  assert.equal(one(r.el, 'haul-off').textContent, 'Hauling not included');
  assert.equal(one(r.el, 'haul-off').getAttribute('data-s'), 'warn');
  assert.deepEqual(byT(r.el, 'defaults-field').map((f) => f.getAttribute('data-id')), ['rate', 'fee', 'maxvol', 'minreward']);
  await type(r, 'defaults-minreward', '1200000');
  assert.equal(byT(r.el, 'haul-off').length, 0, 'all four stored: the chip goes');
  assert.equal(one(r.el, 'defaults-minreward').value, '1200000');
  await type(r, 'defaults-rate', '');
  assert.equal(one(r.el, 'haul-off').textContent, 'Hauling not included', 'one removed: the chip is back');
  assert.deepEqual(byT(r.el, 'slot-cell').map((c) => c.value), ['2', '', '0', '', '', '']);
});

test('a slot cell saves a whole number, clears to no limit, and refuses anything else', async () => {
  const r = rig({ settings: { defaults: { slotLimits: { '90000002': { science: 5 }, '90000777': { reactions: 2 } } } } });
  assert.deepEqual(byT(r.el, 'defaults-slots')[0]!.kids.slice(0, 4).map((x) => x.textContent), ['Pilot', 'Manufacturing', 'Science', 'Reactions']);
  assert.equal(cell(r, 90000001, 'science').getAttribute('placeholder'), 'No limit');
  assert.equal(cell(r, 90000001, 'science').getAttribute('aria-label'), 'Pilot A Science');
  await typeCell(r, 90000001, 'manufacturing', ' 0 ');
  assert.deepEqual(r.settings().defaults!.slotLimits!['90000001'], { manufacturing: 0 }, '0 is a limit');
  await typeCell(r, 90000001, 'manufacturing', '12');
  assert.deepEqual(r.settings().defaults!.slotLimits!['90000001'], { manufacturing: 12 });
  await typeCell(r, 90000001, 'manufacturing', '500');
  assert.deepEqual(r.settings().defaults!.slotLimits!['90000001'], { manufacturing: 500 }, 'the store ceiling still saves');
  assert.equal(SLOT_MAX, 500);
  await typeCell(r, 90000001, 'manufacturing', '12');
  const n = r.writes.length;
  for (const bad of ['-1', '1.5', 'x', '1e3', '9007199254740993', '501', '1000']) {
    await typeCell(r, 90000001, 'science', bad);
    assert.equal(cell(r, 90000001, 'science').getAttribute('aria-invalid'), 'true', bad);
    assert.equal(cell(r, 90000001, 'science').value, bad);
  }
  assert.equal(r.writes.length, n, 'nothing saved for a bad cell');
  assert.deepEqual(byT(r.el, 'defaults-error'), [], 'the board has no slot error text');
  await typeCell(r, 90000001, 'science', '2');
  assert.equal(cell(r, 90000001, 'science').getAttribute('aria-invalid'), null);
  await typeCell(r, 90000001, 'manufacturing', '');
  await typeCell(r, 90000001, 'science', '');
  assert.deepEqual(Object.keys(r.settings().defaults!.slotLimits!).sort(), ['90000002', '90000777'], 'a pilot with no limit left has no entry');
  await typeCell(r, 90000002, 'science', '');
  assert.deepEqual(r.settings().defaults!.slotLimits, { '90000777': { reactions: 2 } }, 'a pilot not in the list is kept');
  const gone = rig({ settings: { defaults: { slotLimits: { '90000001': { science: 1 } } } } });
  await typeCell(gone, 90000001, 'science', '');
  assert.equal('slotLimits' in gone.settings().defaults!, false, 'slotLimits is dropped when it ends up empty');
});

test('a slot cell carries the board B6 attribute set, as strings', async () => {
  const r = rig({});
  const want = (pilot: number, kind: string, name: string): void => {
    const c = cell(r, pilot, kind);
    assert.equal(c.getAttribute('class'), 'in-input', `${name} class`);
    assert.equal(c.getAttribute('data-t'), 'slot-cell', `${name} data-t`);
    assert.equal(c.getAttribute('placeholder'), 'No limit', `${name} placeholder`);
    assert.equal(c.getAttribute('aria-label'), name, `${name} aria-label`);
    assert.equal(c.getAttribute('aria-invalid'), null, `${name} valid: no aria-invalid`);
  };
  for (const [id, who] of [[90000001, 'Pilot A'], [90000002, 'Pilot B']] as const) {
    for (const [kind, label] of [['manufacturing', 'Manufacturing'], ['science', 'Science'], ['reactions', 'Reactions']] as const) want(id, kind, `${who} ${label}`);
  }
  assert.equal(byT(r.el, 'slot-cell').length, 6, 'three cells per pilot');
  await typeCell(r, 90000001, 'science', 'x');
  assert.equal(cell(r, 90000001, 'science').getAttribute('aria-invalid'), 'true', 'a refused cell is invalid');
  assert.equal(cell(r, 90000001, 'science').getAttribute('class'), 'in-input', 'and keeps its class');
  assert.equal(cell(r, 90000001, 'manufacturing').getAttribute('aria-invalid'), null, 'a sibling stays valid');
});

test('a refused save keeps the typed text and says so', async () => {
  const r = rig({ refuse: true });
  await type(r, 'defaults-rate', '850');
  assert.equal(one(r.el, 'defaults-rate').value, '850');
  assert.match(r.el.textContent, /Could not save the default\./);
  assert.deepEqual(r.writes, []);
});

test('the line stays while a refused entry is still on screen; a good save of that same field clears it', async () => {
  const r = rig();
  r.refuse(true);
  await type(r, 'defaults-rate', '850');
  assert.match(r.el.textContent, /Could not save the default\./);
  r.refuse(false);
  await type(r, 'defaults-fee', '1.5');
  assert.match(r.el.textContent, /Could not save the default\./, 'an unrelated good save does not clear it');
  assert.equal(one(r.el, 'defaults-rate').value, '850', 'the refused text is not put back to the stored value');
  assert.equal(r.settings().defaults!.haul!.rateH, undefined, 'the refused value is not stored');
  assert.equal(r.settings().defaults!.haul!.feeE4, 150);
  await type(r, 'defaults-rate', '850');
  assert.doesNotMatch(r.el.textContent, /Could not save the default\./);
  assert.equal(r.settings().defaults!.haul!.rateH, 85000);
});

test('a refused slot entry keeps the line through a good save of another cell, and clears when that cell saves', async () => {
  const r = rig();
  r.refuse(true);
  await typeCell(r, 90000001, 'science', '3');
  r.refuse(false);
  await typeCell(r, 90000002, 'science', '4');
  assert.match(r.el.textContent, /Could not save the default\./);
  assert.equal(cell(r, 90000001, 'science').value, '3');
  await typeCell(r, 90000001, 'science', '');
  assert.doesNotMatch(r.el.textContent, /Could not save the default\./, 'clearing the refused cell saves, so the line goes');
});

test('a refused side click shows the line; the next good side click clears it', async () => {
  const r = rig();
  r.refuse(true);
  one(r.el, 'defaults-side').kids[1]!.fire('click');
  await tick();
  assert.match(r.el.textContent, /Could not save the default\./);
  r.refuse(false);
  one(r.el, 'defaults-side').kids[1]!.fire('click');
  await tick();
  assert.doesNotMatch(r.el.textContent, /Could not save the default\./);
});

test('a read or write that throws is a refused save and does not stop the saves after it', async () => {
  const r = rig();
  r.readThrowsOnce();
  await type(r, 'defaults-rate', '850');
  assert.match(r.el.textContent, /Could not save the default\./);
  assert.deepEqual(r.writes, []);
  await type(r, 'defaults-rate', '850');
  assert.equal(r.settings().defaults!.haul!.rateH, 85000, 'the next save is written');
  assert.doesNotMatch(r.el.textContent, /Could not save the default\./);
});

test('a field saved with Enter shows its stored text while it has focus', async () => {
  const r = rig();
  const rate = one(r.el, 'defaults-rate');
  rate.focus();
  await type(r, 'defaults-rate', '12.345');
  assert.equal(r.settings().defaults!.haul!.rateH, 1235);
  assert.equal(rate.value, '12.35');
  const mv = one(r.el, 'defaults-maxvol');
  mv.focus();
  await type(r, 'defaults-maxvol', '350000');
  await type(r, 'defaults-maxvol', '0.00001');
  assert.equal('maxM3E4' in r.settings().defaults!.haul!, false);
  assert.equal(mv.value, '');
  const c = cell(r, 90000001, 'science');
  c.focus();
  await typeCell(r, 90000001, 'science', '007');
  assert.equal(r.settings().defaults!.slotLimits!['90000001']!.science, 7);
  assert.equal(c.value, '7');
  // A save of one field never replaces the text typed in another focused field.
  const fee = one(r.el, 'defaults-fee');
  fee.focus();
  fee.value = '1.';
  await type(r, 'defaults-minreward', '5');
  assert.equal(fee.value, '1.');
});

test('the Home picker keeps focus while its entry, banner or notice come and go', async () => {
  const r = rig();
  const pick = one(r.el, 'my-market');
  pick.focus();
  pick.value = 'new-station';
  pick.fire('change');
  await tick();
  assert.equal(byT(r.el, 'mm-station-pick').length, 1, 'the station entry is open');
  assert.equal(doc.activeElement === pick, true, 'the entry appeared');
  pick.value = 'new-structure';
  pick.fire('change');
  await tick();
  assert.equal(byT(r.el, 'mm-structure-pick').length, 1);
  assert.equal(doc.activeElement === pick, true, 'the entry changed kind');
  pick.value = 'h:amarr';
  pick.fire('change');
  await tick();
  assert.equal(byT(r.el, 'mm-structure-pick').length + byT(r.el, 'mm-station-pick').length, 0);
  assert.equal(doc.activeElement === pick, true, 'the entry went');
  assert.equal(one(r.el, 'my-market') === pick, true, 'the same select node');
});

test('a pilot who leaves the roster takes the refused line and the typed slot text with them', async () => {
  const r = rig();
  r.refuse(true);
  await typeCell(r, 90000002, 'science', '3');
  r.refuse(false);
  await type(r, 'defaults-fee', '2');
  assert.match(r.el.textContent, /Could not save the default\./, 'the refused cell keeps the line');
  r.setPilots([PILOTS[0]!]);
  r.el.fire('focusin');
  assert.equal(byT(r.el, 'slot-cell').length, 3, 'only Pilot A is left');
  assert.doesNotMatch(r.el.textContent, /Could not save the default\./, 'nothing refused is left on screen');
  r.setPilots(PILOTS);
  r.el.fire('focusin');
  assert.equal(cell(r, 90000002, 'science').value, '', 'Pilot B comes back without the old typed text');
  assert.doesNotMatch(r.el.textContent, /Could not save the default\./);
});

test('a refused slot cell, then a roster without that pilot: no line is left', async () => {
  const r = rig();
  r.refuse(true);
  await typeCell(r, 90000002, 'science', '3');
  assert.match(r.el.textContent, /Could not save the default\./);
  r.setPilots([PILOTS[0]!]);
  r.el.fire('focusin');
  assert.doesNotMatch(r.el.textContent, /Could not save the default\./, 'no later good save was needed');
});

test('commit 85, 850, 85 with saves 1 and 2 taken and 3 refused: the cell is marked and keeps 85', async () => {
  const r = rig();
  const rate = one(r.el, 'defaults-rate');
  rate.focus();
  const release = r.hold();
  r.refuseNth(3);
  for (const v of ['85', '850', '85']) { rate.value = v; rate.fire('change'); }
  release();
  await tick();
  assert.equal(rate.value, '85', 'the last text stays');
  assert.match(r.el.textContent, /Could not save the default\./, 'the refusal of the last commit shows');
});

test('commit 4, 44, 4 with saves 1 and 2 taken and 3 refused: the slot cell keeps 4 and the refusal shows', async () => {
  const r = rig();
  const c = cell(r, 90000001, 'science');
  c.focus();
  const rel2 = r.hold();
  r.refuseNth(3);
  for (const v of ['4', '44', '4']) { c.value = v; c.fire('change'); }
  rel2();
  await tick();
  assert.equal(c.value, '4', 'the slot cell keeps its last text');
  assert.match(r.el.textContent, /Could not save the default\./, 'the refusal of the last commit shows');
});

test('a refusal outlives text typed meanwhile without a change event: a hauling field and a slot cell', async () => {
  const r = rig();
  const rate = one(r.el, 'defaults-rate');
  rate.focus();
  let release = r.hold();
  r.refuse(true);
  rate.value = '85';
  rate.fire('change');
  rate.value = '86';
  release();
  await tick();
  rate.value = '85';
  r.el.fire('focusin');
  assert.match(r.el.textContent, /Could not save the default\./, 'the hauling refusal shows');
  r.refuse(false);
  const r2 = rig();
  const c = cell(r2, 90000001, 'science');
  c.focus();
  release = r2.hold();
  r2.refuse(true);
  c.value = '4';
  c.fire('change');
  c.value = '5';
  release();
  await tick();
  c.value = '4';
  r2.el.fire('focusin');
  assert.match(r2.el.textContent, /Could not save the default\./, 'the slot refusal shows');
});

test('a refusal goes once the latest commit of the field is saved, though the field was typed on meanwhile: a hauling field and a slot cell', async () => {
  const r = rig();
  const rate = one(r.el, 'defaults-rate');
  rate.focus();
  r.refuse(true);
  rate.value = '85';
  rate.fire('change');
  await tick();
  assert.match(r.el.textContent, /Could not save the default\./, 'the hauling refusal shows');
  r.refuse(false);
  const rel = r.hold();
  rate.value = '86';
  rate.fire('change');
  rate.value = '87';
  rel();
  await tick();
  assert.doesNotMatch(r.el.textContent, /Could not save the default\./, 'the hauling line goes once the latest commit is saved');
  const r2 = rig();
  const c = cell(r2, 90000001, 'science');
  c.focus();
  r2.refuse(true);
  c.value = '4';
  c.fire('change');
  await tick();
  assert.match(r2.el.textContent, /Could not save the default\./, 'the slot refusal shows');
  r2.refuse(false);
  const rel2 = r2.hold();
  c.value = '5';
  c.fire('change');
  c.value = '6';
  rel2();
  await tick();
  assert.doesNotMatch(r2.el.textContent, /Could not save the default\./, 'the slot line goes once the latest commit is saved');
});

test('a refused side click keeps its line through a successful keyed save; a successful side click clears it', async () => {
  const r = rig();
  const side = one(r.el, 'defaults-side');
  r.refuse(true);
  side.kids[1]!.fire('click');
  await tick();
  assert.match(r.el.textContent, /Could not save the default\./, 'the side refusal shows');
  r.refuse(false);
  await type(r, 'defaults-rate', '850');
  assert.match(r.el.textContent, /Could not save the default\./, 'a hauling save does not answer for the side');
  await typeCell(r, 90000001, 'science', '3');
  assert.match(r.el.textContent, /Could not save the default\./, 'nor does a slot save');
  side.kids[1]!.fire('click');
  await tick();
  assert.doesNotMatch(r.el.textContent, /Could not save the default\./, 'a successful side click clears it');
});

test('typing again before a save resolves keeps the newer text: a hauling field and a slot cell', async () => {
  const r = rig();
  const rate = one(r.el, 'defaults-rate');
  rate.focus();
  let release = r.hold();
  rate.value = '850';
  rate.fire('change');
  rate.value = '85';
  release();
  await tick();
  assert.equal(r.settings().defaults!.haul!.rateH, 85000, 'the first text was saved');
  assert.equal(rate.value, '85', 'the newer text stays');
  const c = cell(r, 90000001, 'science');
  c.focus();
  release = r.hold();
  c.value = '4';
  c.fire('change');
  c.value = '44';
  release();
  await tick();
  assert.equal(r.settings().defaults!.slotLimits!['90000001']!.science, 4);
  assert.equal(c.value, '44', 'the newer text stays');
});

test('two changes while a save is pending: the first save does not wipe the second change\'s text', async () => {
  const r = rig();
  const rate = one(r.el, 'defaults-rate');
  rate.focus();
  const release = r.hold();
  rate.value = '850';
  rate.fire('change');
  rate.value = '9.';
  rate.fire('change');
  release();
  await tick();
  assert.equal(rate.value, '9.', 'the invalid second text is still shown as typed');
  assert.equal(one(r.el, 'defaults-rate').getAttribute('aria-invalid'), 'true');
});

test('no pilots: the slot table is its header row only', () => {
  const r = rig({ pilots: [] });
  assert.equal(byT(r.el, 'slot-cell').length, 0);
  assert.equal(byT(r.el, 'defaults-slots')[0]!.kids.length, 4);
});

// ---- the Projects bar -------------------------------------------------------------------------------------------------------------------------
function bar(withDefaults: boolean) {
  (globalThis as { document: unknown }).document = doc;
  doc.activeElement = null;
  const r = rig();
  const n = mountNotify({ api: {}, store: r.store });
  const root = mount(doc.createElement('div'));
  const tools = mount(doc.createElement('div'));
  tools.setAttribute('class', 'in-tools');
  const deps: ProjectsDeps = {
    store: { getProjectIndex: () => [], getFacts: () => [] } as unknown as ProjectsDeps['store'],
    onNew: () => undefined, tools: tools as unknown as HTMLElement, nowMs: () => 0,
    notify: n.el, ...(withDefaults ? { defaults: r.p.el } : {}),
  };
  mountProjects(root as unknown as HTMLElement, deps);
  return { root, tools, r };
}

test('Projects: Defaults in the bar opens the panel before the notification panel and closes it again', () => {
  const b = bar(true);
  const names = b.tools.kids.map((k) => k.getAttribute('data-t'));
  assert.deepEqual(names.slice(-2), ['notify-open', 'defaults-open'], 'the Defaults button follows Notifications');
  assert.equal(one(b.tools, 'defaults-open').textContent, 'Defaults');
  assert.equal(one(b.tools, 'defaults-open').getAttribute('aria-expanded'), 'false');
  assert.equal(byT(b.root, 'defaults-settings').length, 0);
  one(b.tools, 'defaults-open').fire('click');
  assert.equal(one(b.tools, 'defaults-open').getAttribute('aria-expanded'), 'true');
  one(b.tools, 'notify-open').fire('click');
  const order = b.root.kids.map((k) => k.getAttribute('data-t'));
  assert.ok(order.indexOf('defaults-settings') >= 0 && order.indexOf('defaults-settings') < order.indexOf('notify-settings'), `Defaults first: ${order.join()}`);
  one(b.tools, 'defaults-open').fire('click');
  assert.equal(byT(b.root, 'defaults-settings').length, 0, 'closed again');
  assert.equal(doc.activeElement === one(b.tools, 'defaults-open'), true, 'closing puts focus back on the button');
  one(b.tools, 'defaults-open').fire('click');
  assert.equal(doc.activeElement === one(b.root, 'defaults-side').kids[0], true, 'opening focuses the pressed Prices button');
});

test('Projects: without the defaults dep there is no Defaults button', () => {
  const b = bar(false);
  assert.equal(byT(b.tools, 'defaults-open').length, 0);
  assert.equal(byT(b.tools, 'notify-open').length, 1);
});
