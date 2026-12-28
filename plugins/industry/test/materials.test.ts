// The Materials view on the fake DOM, from the board plugin-industry-materials.html: the plan's buy list as rows with To buy, Unit price,
// Line total and a source chip, the Copy multibuy button (execCommand in the click, a read-only field when it fails), the notices and the ages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc, mount } from './fakedom.js';
import type { El } from './fakedom.js';
import { FakeBroker, FakeClock, settle } from './fakes/esi.js';
import { AS_OF, FakeData, OrdersBook, depthFile, hubTable, order } from './fakes/data.js';
import { FakeStorage } from './fakes/storage.js';
import { EsiGateway } from '../src/prices/gateway.js';
import { PriceCache, DEPTH_REUSE_MS } from '../src/prices/cache.js';
import { STRUCTURE_MARKETS_SCOPE, StructureMarkets } from '../src/prices/structure.js';
import { Store } from '../src/store/store.js';
import type { MyMarket } from '../src/store/schema.js';
import { createTrackPages } from '../src/ui/track-pages.js';
import type { TrackPagesDeps } from '../src/ui/track-pages.js';
import { FakeAssets } from './fakes/assets.js';
import { createAssetsSource } from '../src/assets/client.js';
import { readFileSync } from 'node:fs';
import { mountMaterials, multibuyText } from '../src/ui/materials.js';
import type { MaterialsDeps } from '../src/ui/materials.js';
import { iskShort } from '../src/ui/dom.js';
import type { ProjectRun } from '../src/track/runner.js';

(globalThis as unknown as { document: unknown }).document = doc;

const NOW = 1_764_849_600_000;
const MIN = 60_000;
const PID = '01900000-0000-7000-8000-00000000000a';
const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const one = (root: El, t: string): El => { const x = byT(root, t); assert.equal(x.length, 1, `${t} x${x.length}`); return x[0]!; };
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
const click = (root: El, t: string): void => { const x = byT(root, t)[0]; assert.ok(x, `${t} present`); x.fire('click', {}); };
const text = (e: El): string => e.textContent;
const rowOf = (root: El, id: string): El => { const r = byT(root, 'mat-row').find((x) => x.getAttribute('data-id') === id); assert.ok(r, `row ${id}`); return r; };

const BUY = [{ typeId: 34, quantity: 3000, cost: 1_800_000 }, { typeId: 35, quantity: 120, cost: 144_000 }, { typeId: 36, quantity: 50 }];
const NODES = [
  { key: '1:1', typeId: 1, name: 'Avatar', depth: 0, kind: 'manufacturing', demand: 1, jobIds: ['j1'] },
  { key: '34:0', typeId: 34, name: 'Tritanium', depth: 1, kind: 'leaf', demand: 5000, jobIds: [] },
  { key: '35:0', typeId: 35, name: 'Pyerite', depth: 1, kind: 'leaf', demand: 120, jobIds: [] },
  { key: '36:0', typeId: 36, name: 'Mexallon', depth: 1, kind: 'leaf', demand: 50, jobIds: [] },
];
function result(over: Record<string, unknown> = {}, buy: unknown[] = BUY, warnings: unknown[] = [{ code: 'price_top_of_book', typeId: 35 }]): Record<string, unknown> {
  return { engineVersion: '2.2.0', rev: 2, plan: { nodes: NODES, jobs: [], buyList: buy, surplus: [], haulList: [], totals: {}, warnings }, jobs: [], steps: [], next: [], ask: [], insideJobs: [], drift: [], claimsOpen: [], warnings: [],
    jobsAsOf: NOW - 2 * MIN, stockAsOf: NOW - 12 * MIN, ...over };
}
const run = (res: Record<string, unknown>, extra: Partial<Extract<ProjectRun, { ok: true }>> = {}): ProjectRun => ({ id: PID, ok: true, result: res, carried: [], asOf: NOW, ...extra });

async function rig(r: ProjectRun | undefined, o: { share?: boolean; official?: boolean; runOnceFails?: boolean; copy?: boolean | 'default'; execOk?: boolean; typeName?: (id: number) => string | undefined; reserved?: MaterialsDeps['reserved']; prio?: string[]; deps?: Partial<MaterialsDeps> } = {}): Promise<{ root: El; copies: string[]; runs: number; assets: number; created: number; view: ReturnType<typeof mountMaterials> }> {
  const root = mount(doc.createElement('div'));
  const st = { runs: 0, assets: 0, created: 0 };
  const copies: string[] = [];
  const fake = new FakeAssets();
  fake.shareStock = o.share ?? true;
  fake.official = o.official ?? true;
  const deps: MaterialsDeps = {
    runner: { noticeSeen: () => undefined,
      latest: (id: string) => (id === PID ? r : undefined),
      asks: () => [], answer: async () => undefined,
      runOnce: async () => { st.runs++; if (o.runOnceFails === true) throw new Error('the engine did not answer'); return { projects: r ? [r] : [], stockAsOf: null, jobsAsOf: null }; },
    },
    store: { getRev: () => null, getProjectIndex: () => [{ id: PID, name: 'Avatar', status: 'active', priority: 0, headRev: 2, createdAt: '2026-12-04T10:00:00Z', summary: { derived: true, asOf: '2026-12-04T10:00:00Z', jobsTotal: 4, qty: 1 } }] } as unknown as MaterialsDeps['store'],
    projectId: PID, nowMs: () => NOW, typeName: o.typeName,
    assets: createAssetsSource({ call: fake.call }),
    onOpenAssets: () => { st.assets++; }, onNewProject: () => { st.created++; },
    ...(o.reserved ? { reserved: o.reserved } : {}),
    ...(o.prio ? { onChangePriority: (id: string) => { o.prio!.push(id); } } : {}),
  };
  Object.assign(deps, o.deps ?? {});
  if (o.copy !== 'default') deps.copy = o.copy === false ? () => false : (t) => { copies.push(t); return true; };
  const view = mountMaterials(root as unknown as HTMLElement, deps);
  await view.ready; await flush();
  return { root, copies, view, get runs() { return st.runs; }, get assets() { return st.assets; }, get created() { return st.created; } };
}

test('T4.2 multibuyText is one "Name qty" line per row, in the order given', () => {
  assert.equal(multibuyText([{ typeId: 34, quantity: 3000 }, { typeId: 36, quantity: 50 }], new Map([[34, 'Tritanium']])), 'Tritanium 3000\nType 36 50');
  assert.equal(multibuyText([], new Map()), '');
});

test('T4.2 rows: name, To buy, unit price, line total and a source chip; the total sums the priced lines', async () => {
  const r = await rig(run(result()));
  const ids = byT(r.root, 'mat-row').map((x) => x.getAttribute('data-id'));
  assert.deepEqual(ids, ['36', '35', '34'], 'sorted by name');
  const t = rowOf(r.root, '34');
  assert.equal(text(t.querySelectorAll('[data-t="mat-name"]')[0]!), 'Tritanium');
  assert.equal(text(t.querySelectorAll('[data-t="mat-qty"]')[0]!), '3,000');
  // BuyItem.cost is in hundredths of ISK: 1,800,000 for 3,000 units is 6.00 each and 18,000 ISK.
  assert.equal(text(t.querySelectorAll('[data-t="mat-price"]')[0]!), '6.00');
  assert.equal(text(t.querySelectorAll('[data-t="mat-total"]')[0]!), '18,000');
  assert.equal(text(rowOf(r.root, '35').querySelectorAll('[data-t="mat-price"]')[0]!), '12.00');
  assert.equal(text(rowOf(r.root, '35').querySelectorAll('[data-t="mat-total"]')[0]!), '1,440');
  assert.equal(t.querySelectorAll('[data-t="mat-source"]')[0]!.getAttribute('data-s'), 'esi');
  assert.equal(rowOf(r.root, '35').querySelectorAll('[data-t="mat-source"]')[0]!.getAttribute('data-s'), 'warn');
  assert.equal(text(rowOf(r.root, '35').querySelectorAll('[data-t="mat-source"]')[0]!), 'Top of book');
  const none = rowOf(r.root, '36');
  assert.equal(none.querySelectorAll('[data-t="mat-source"]')[0]!.getAttribute('data-s'), 'blocked');
  assert.equal(text(none.querySelectorAll('[data-t="mat-total"]')[0]!), '—');
  assert.equal(byT(r.root, 'mat-header').length, 1);
  // Mexallon has no price: the sum is a floor, never read as the whole bill.
  assert.equal(text(one(r.root, 'cost-total')), 'Still to buyat least 19,440 ISK · 1 line without a price');
  assert.equal(one(r.root, 'cost-total').all().filter((x) => x.tag === 'b')[0]!.getAttribute('title'), 'at least 19,440.00 ISK');
  assert.equal(text(one(r.root, 'mat-count')), '3 lines to buy');
  assert.equal(text(one(r.root, 'age-jobs')), 'Jobs read 2 min ago');
  assert.equal(text(one(r.root, 'age-stock')), 'Stock read 12 min ago');
  assert.equal(text(r.root.all().filter((x) => x.tag === 'h3')[0]!), 'Avatar × 1 · revision 2');
});

test('T4.2 the total reads whole when every line is priced and "—" when none is; large sums use M and B', async () => {
  const all = await rig(run(result({}, [{ typeId: 34, quantity: 3000, cost: 1_800_000 }, { typeId: 35, quantity: 120, cost: 144_000 }])));
  assert.equal(text(one(all.root, 'cost-total')), 'Still to buy19,440 ISK');
  assert.equal(one(all.root, 'cost-total').all().filter((x) => x.tag === 'b')[0]!.getAttribute('title'), '19,440.00 ISK');
  const none = await rig(run(result({}, [{ typeId: 34, quantity: 3000 }, { typeId: 36, quantity: 50 }])));
  assert.equal(text(one(none.root, 'cost-total')), 'Still to buy—');
  const big = await rig(run(result({}, [{ typeId: 34, quantity: 1, cost: 250_000_000_000 }, { typeId: 35, quantity: 1, cost: 1_200_000_000_000 }])));
  assert.equal(text(one(big.root, 'cost-total')), 'Still to buy14.50 B ISK');
});

test('T4.2 the unit price is written as the board writes it (M from a million, whole from a thousand, two decimals below)', async () => {
  const r = await rig(run(result({}, [{ typeId: 34, quantity: 1, cost: 2_500_000_000 }, { typeId: 35, quantity: 1, cost: 150_000 }, { typeId: 36, quantity: 1, cost: 12_345 }])));
  const price = (id: string): string => text(rowOf(r.root, id).querySelectorAll('[data-t="mat-price"]')[0]!);
  assert.equal(price('34'), '25 M');
  assert.equal(price('35'), '1,500');
  assert.equal(price('36'), '123.45');
});

test('T4.2 Stock, Running and To move show only what the result holds; "—" stands where it holds nothing', async () => {
  const plain = await rig(run(result()));
  for (const t of ['section-stock', 'section-running', 'section-move']) assert.equal(byT(plain.root, t).length, 0, `${t} is left out without data`);
  const r = await rig(run(result({
    claimsOpen: [{ typeId: 34, place: 1, quantity: 2000 }, { typeId: 34, place: 2, quantity: 500 }],
    insideJobs: [{ esiJobId: 1, inputs: [{ typeId: 34, quantity: 300 }], estimate: true }],
  })));
  const cells = (sec: string): string[] => one(r.root, sec).all().filter((x) => x.getAttribute('data-l') !== null).map((x) => `${x.getAttribute('data-l')}=${text(x)}`);
  const stock = cells('section-stock');
  assert.ok(stock.includes('For this plan=2,500') && stock.includes('Need=5,000') && stock.includes('In stock=—') && stock.includes('Set aside for=—'), stock.join('|'));
  const running = cells('section-running');
  assert.ok(running.some((c) => c.startsWith('Avatar jobs, exact=—')) && running.some((c) => c.includes('300')) && running.includes('Total=300'), running.join('|'));
  assert.equal(text(one(r.root, 'mat-estimate')), '300');
  assert.equal(byT(r.root, 'estimate-chip').length, 1);
  assert.equal(byT(r.root, 'section-move').length, 0, 'no haul, no section');
  const withHaul = result();
  (withHaul.plan as Record<string, unknown>).haulList = [{ typeId: 34, from: 1, to: 2, quantity: 3000, volumeE4: 300_000 }];
  const m = await rig(run(withHaul));
  const move = cells2(m.root);
  assert.ok(move.includes('Units=3,000') && move.includes('m³ each=0.01') && move.includes('m³=30'), move.join('|'));
  assert.equal(text(one(m.root, 'haul-total')), '30 m³');
});

test('T4.2 matched running jobs are exact: read from the plan jobs whose state is running or ready, never from insideJobs (the engine lists only unmatched jobs there)', async () => {
  const x = result({
    jobs: [{ id: 'j1', state: 'running' }, { id: 'j2', state: 'ready' }, { id: 'j3', state: 'planned' }, { id: 'j4', state: 'delivered' }],
    insideJobs: [{ esiJobId: 9, inputs: [{ typeId: 34, quantity: 300 }], estimate: true }],
  });
  (x.plan as Record<string, unknown>).jobs = [
    { id: 'j1', inputs: [{ typeId: 34, quantity: 100 }, { typeId: 35, quantity: 7 }] }, { id: 'j2', inputs: [{ typeId: 34, quantity: 50 }] },
    { id: 'j3', inputs: [{ typeId: 34, quantity: 9000 }] }, { id: 'j4', inputs: [{ typeId: 34, quantity: 8000 }] },
  ];
  const r = await rig(run(x));
  const cells = one(r.root, 'section-running').all().filter((c) => c.getAttribute('data-l') !== null).map((c) => `${c.getAttribute('data-l')}=${text(c)}`);
  assert.ok(cells.includes('Avatar jobs, exact=150') && cells.includes('Total=450'), cells.join('|'));
  assert.ok(cells.includes('Avatar jobs, exact=7') && cells.includes('Total=7'), 'a type only matched jobs hold is a row too: ' + cells.join('|'));
  const sub = one(r.root, 'section-running').all().filter((c) => c.getAttribute('data-t') === null && text(c).includes('matched job'))[0]!;
  assert.ok(text(sub).includes('2 matched jobs (exact), 1 job not in a plan (estimate)'), text(sub));
});

test('T4.2 the running rows hold only types this plan needs (the engine nets nothing else)', async () => {
  const r = await rig(run(result({ insideJobs: [{ esiJobId: 9, inputs: [{ typeId: 34, quantity: 300 }, { typeId: 999, quantity: 5 }], estimate: true }] })));
  const ids = one(r.root, 'section-running').all().filter((c) => c.getAttribute('data-t') === 'mat-row').map((c) => c.getAttribute('data-id'));
  assert.deepEqual(ids, ['34']);
});

test('K1.6 I12: a type hauled from two places to one place sums both legs, units and m³', async () => {
  const x = result();
  (x.plan as Record<string, unknown>).haulList = [{ typeId: 34, from: 60003760, to: 1000, quantity: 1_000_000, volumeE4: 100_000_000 }, { typeId: 34, from: 60008494, to: 1000, quantity: 400_000, volumeE4: 40_000_000 }];
  const r = await rig(run(x));
  const move = cells2(r.root);
  assert.ok(move.includes('Units=1,400,000') && move.includes('m³=14,000'), move.join('|'));
  assert.equal(text(one(r.root, 'haul-total')), '14,000 m³');
});

// The engine (eve-cyno-data f94e7f3, industry/plan_stock.go addLine) emits a haul line only from a stock place or a producer
// facility to the consumer's place; it never relays units through a middle place. Lines A to B and B to C of one type are two
// moves of different units (A's stock for B's job, B's stock for C's job), so they sum like any other legs.
test('K1.6 U4: lines A to B and B to C of one type are different units and sum', async () => {
  const x = result();
  (x.plan as Record<string, unknown>).haulList = [{ typeId: 34, from: 1, to: 2, quantity: 3000, volumeE4: 300_000 }, { typeId: 34, from: 2, to: 3, quantity: 2000, volumeE4: 200_000 }];
  const r = await rig(run(x));
  const move = cells2(r.root);
  assert.ok(move.includes('Units=5,000') && move.includes('m³=50'), move.join('|'));
  assert.equal(text(one(r.root, 'haul-total')), '50 m³');
});

test('iskShort: whole grouped billions from 1,000 B, no sign on a shown zero, the sign kept otherwise', () => {
  assert.equal(iskShort(1e12), '1,000 B ISK');
  assert.equal(iskShort(1.2345e12), '1,235 B ISK');
  assert.equal(iskShort(9.994e11), '999.40 B ISK');
  assert.equal(iskShort(-0.4), '0 ISK');
  assert.equal(iskShort(-1.5e6), '-1.5 M ISK');
  assert.equal(iskShort(-1500), '-1,500 ISK');
  assert.equal(iskShort(1.234e9), '1.23 B ISK');
});

test('T4.2 a sum just under a billion or a thousand million never reads "1000.0 M"', async () => {
  assert.equal(iskShort(999_940_000), '1.00 B ISK');
  assert.equal(iskShort(999_950_000), '1.00 B ISK');
  assert.equal(iskShort(999_990_000), '1.00 B ISK');
  assert.equal(iskShort(1e9), '1.00 B ISK');
  const r = await rig(run(result({}, [{ typeId: 34, quantity: 1, cost: 99_999_000_000 }])));
  assert.equal(text(one(r.root, 'cost-total')), 'Still to buy1.00 B ISK');
  assert.equal(one(r.root, 'cost-total').all().filter((x) => x.tag === 'b')[0]!.getAttribute('title'), '999,990,000.00 ISK');
});
function cells2(root: El): string[] { return one(root, 'section-move').all().filter((x) => x.getAttribute('data-l') !== null).map((x) => `${x.getAttribute('data-l')}=${text(x)}`); }

test('T4.2 the multibuy text is the rows shown, with the names the rows show', async () => {
  const x = result({}, [{ typeId: 99, quantity: 7, cost: 700 }, { typeId: 34, quantity: 3, cost: 300 }]);
  const r = await rig(run(x), { typeName: (id) => (id === 99 ? 'Zydrine' : undefined) });
  click(r.root, 'copy-multibuy');
  assert.deepEqual(r.copies, ['Tritanium 3\nZydrine 7']);
});

test('T4.2 the fallback field takes focus on the click only; a refresh clears it and does not focus again', async () => {
  const r = await rig(run(result()), { copy: false });
  assert.equal(doc.activeElement === null, true);
  click(r.root, 'copy-multibuy');
  await flush();
  assert.equal(doc.activeElement === one(r.root, 'copy-field'), true);
  (doc as unknown as { activeElement: unknown }).activeElement = null;
  await r.view.refresh();
  await flush();
  assert.equal(byT(r.root, 'copy-fallback').length, 0, 'cleared with the data');
  assert.equal(doc.activeElement === null, true, 'no focus grab on refresh');
});

test('T4.2 Copy multibuy copies the list inside the click and shows the toast', async () => {
  const r = await rig(run(result()));
  assert.equal(byT(r.root, 'toast').length, 0);
  click(r.root, 'copy-multibuy');
  assert.deepEqual(r.copies, ['Mexallon 50\nPyerite 120\nTritanium 3000']);
  assert.equal(text(one(r.root, 'toast')), 'Copied 3 lines for the in-game multibuy');
  assert.equal(byT(r.root, 'copy-fallback').length, 0);
});

test('T4.2 the default copy writes a hidden textarea and calls execCommand("copy") in the click; a refusal shows the read-only field', async () => {
  const d = doc as unknown as { execCommand?: (c: string) => boolean; body?: El };
  const proto = Object.getPrototypeOf(doc.createElement('textarea')) as { select?: () => void };
  const calls: string[] = [];
  const saved = { exec: d.execCommand, body: d.body, select: proto.select };
  d.execCommand = (c: string) => { calls.push(c); return false; };
  d.body = doc.createElement('body');
  proto.select = () => undefined;
  try {
    const r = await rig(run(result()), { copy: 'default' });
    click(r.root, 'copy-multibuy');
    assert.deepEqual(calls, ['copy']);
    assert.equal(byT(r.root, 'toast').length, 0, 'no toast on a refusal');
    const f = one(r.root, 'copy-field');
    assert.equal(f.value, 'Mexallon 50\nPyerite 120\nTritanium 3000');
    assert.equal(f.getAttribute('readonly'), '');
    assert.ok(text(one(r.root, 'copy-fallback')).includes('Press Ctrl+C'));
    assert.equal(byT(r.root, 'copy-multibuy').length, 1, 'the button stays');
    click(r.root, 'copy-close');
    assert.equal(byT(r.root, 'copy-fallback').length, 0);
  } finally { d.execCommand = saved.exec; d.body = saved.body; proto.select = saved.select; }
});

test('T4.2 a refused copy by the seam shows the field without a toast', async () => {
  const r = await rig(run(result()), { copy: false });
  click(r.root, 'copy-multibuy');
  assert.equal(byT(r.root, 'toast').length, 0);
  assert.equal(one(r.root, 'copy-field').value.split('\n').length, 3);
});

test('T4.2 an empty buy list says there is nothing to buy; no plan says so too', async () => {
  const r = await rig(run(result({}, [])));
  assert.equal(text(one(r.root, 'msg-empty')).startsWith('Nothing to buy'), true);
  assert.equal(byT(r.root, 'copy-multibuy').length, 0);
  const n = await rig(run(result({}, []), {}));
  assert.equal(byT(n.root, 'mat-row').length, 0);
  const none = await rig(undefined);
  assert.equal(text(one(none.root, 'msg-empty')).startsWith('No plan yet'), true);
});

test('T4.2 an error is kept across the refresh; the engine error of a failed run shows with Try again', async () => {
  const r = await rig(undefined, { runOnceFails: true });
  assert.equal(text(one(r.root, 'msg-error')).includes('the engine did not answer'), true);
  await r.view.refresh();
  assert.equal(text(one(r.root, 'msg-error')).includes('the engine did not answer'), true);
  const bad = await rig({ id: PID, ok: false, error: 'plan refused' } as ProjectRun);
  assert.equal(text(one(bad.root, 'msg-error')).includes('plan refused'), true);
  click(bad.root, 'retry');
  await flush();
  assert.equal(bad.runs, 1);
});

test('T4.2 sharing off and a developer-folder install each show their notice; stock is not claimed', async () => {
  const s = await rig(run(result()), { share: false });
  assert.equal(byT(s.root, 'msg-noshare').length, 1);
  click(s.root, 'open-assets');
  assert.equal(s.assets, 1);
  const o = await rig(run(result()), { official: false });
  assert.equal(byT(o.root, 'official-install').length, 1);
  assert.ok(text(one(o.root, 'official-scope')).startsWith('Materials'));
  assert.equal(text(one(o.root, 'age-stock')), 'Stock not read');
});

test('T4.2 the re-baseline notice shows once and Got it dismisses it; the raw ids never show', async () => {
  const r = await rig(run(result(), { notice: 'Revision 1 was planned again for tracking.' }));
  assert.equal(byT(r.root, 'rebaseline-notice').length, 1);
  click(r.root, 'rebaseline-dismiss');
  assert.equal(byT(r.root, 'rebaseline-notice').length, 0);
  assert.equal(text(r.root).includes(PID), false);
});

test('T4.2 old data shows the combined marker', async () => {
  const r = await rig(run(result({ stockAsOf: NOW - 5 * 60 * MIN })));
  assert.equal(byT(r.root, 'age-combined').length, 1);
});

test('M7 smoke: a failed read shows plain words, never the raw host code', async () => {
  const bad = await rig({ id: PID, ok: false, error: 'Assets is not available to Industry (not_permitted).' } as ProjectRun);
  assert.equal(text(one(bad.root, 'msg-error')).includes('not_permitted'), false);
  assert.ok(text(one(bad.root, 'msg-error')).includes('Assets is not available to Industry.'));
});

test('K1.5 I6: done and skipped buy steps leave "Still to buy" and the multibuy; a partly done line shows what is left', async () => {
  const buy = Array.from({ length: 30 }, (_, i) => ({ typeId: 1000 + i, quantity: 30, cost: 3_000 }));
  const steps = [
    ...Array.from({ length: 5 }, (_, i) => ({ kind: 'buy', step: `buy:${1000 + i}`, typeId: 1000 + i, quantity: 30, state: 'done' })),
    ...Array.from({ length: 5 }, (_, i) => ({ kind: 'buy', step: `buy:${1005 + i}`, typeId: 1005 + i, quantity: 30, state: 'skipped' })),
    { kind: 'buy', step: 'buy:1010', typeId: 1010, quantity: 30, state: 'planned' },
    { kind: 'buy', step: 'buy:1011', typeId: 1011, quantity: 10, state: 'done' },
    { kind: 'haul', step: 'haul:1012:1:2', typeId: 1012, quantity: 30, state: 'done' },
  ];
  const r = await rig(run(result({ steps }, buy, [])), { typeName: (id) => `T${id}` });
  assert.equal(byT(r.root, 'mat-row').length, 20);
  for (let i = 0; i < 10; i++) assert.equal(byT(r.root, 'mat-row').some((x) => x.getAttribute('data-id') === String(1000 + i)), false, `line ${1000 + i} is gone`);
  assert.ok(text(rowOf(r.root, '1011')).includes('20'), text(rowOf(r.root, '1011')));
  click(r.root, 'copy-multibuy');
  const lines = r.copies[0]!.split('\n');
  assert.equal(lines.length, 20);
  assert.ok(lines.includes('T1011 20') && lines.includes('T1010 30') && lines.includes('T1012 30'), lines.join('|'));
});

test('K1.5 review: a done buy step is consumed across the buy lines of its type, never subtracted from each', async () => {
  // The engine may split one type across hubs; the buy step covers the whole type (step key buy:<typeId>).
  const buy = [{ typeId: 2000, quantity: 30, cost: 3_000 }, { typeId: 2000, quantity: 30, cost: 3_000 }, { typeId: 2001, quantity: 5, cost: 500 }];
  const steps = [{ kind: 'buy', step: 'buy:2000', typeId: 2000, quantity: 40, state: 'done' }];
  const r = await rig(run(result({ steps }, buy, [])), { typeName: (id) => `T${id}` });
  const left = byT(r.root, 'mat-row').filter((x) => x.getAttribute('data-id') === '2000');
  assert.equal(left.length, 1, 'the first line is used up, the second keeps what is left');
  assert.ok(text(left[0]!).includes('20'), text(left[0]!));
  click(r.root, 'copy-multibuy');
  assert.deepEqual(r.copies[0]!.split('\n').sort(), ['T2000 20', 'T2001 5']);
});

// ---- reserved by a higher-priority project and the shortfall warning -------------------------------------------------------------
test('T2.6 the Set aside for cell names the higher-priority projects in a warn chip, "none" when nothing is held', async () => {
  const held = (id: number): { units: number; by: readonly string[] } | null => (id === 34 ? { units: 4000, by: ['Nyx × 1'] } : null);
  const r = await rig(run(result({ claimsOpen: [{ typeId: 34, place: 1, quantity: 2000 }, { typeId: 35, place: 1, quantity: 10 }] })), { reserved: held });
  const c = one(rowOf(one(r.root, 'section-stock'), '34'), 'reserved-chip');
  assert.equal(text(c), 'Nyx × 1');
  assert.equal(c.getAttribute('data-s'), 'warn');
  assert.equal(c.getAttribute('title'), 'Set aside for a project with a higher priority');
  assert.equal(text(one(rowOf(one(r.root, 'section-stock'), '35'), 'reserved-by')), 'none');
});

test('T2.6 a reserved type the plan still buys gets the shortfall warning with Change priority', async () => {
  const prio: string[] = [];
  const held = (id: number): { units: number; by: readonly string[] } | null => (id === 34 ? { units: 4000, by: ['Nyx × 1'] } : null);
  const r = await rig(run(result({ claimsOpen: [{ typeId: 34, place: 1, quantity: 2000 }, { typeId: 35, place: 1, quantity: 10 }] })), { reserved: held, prio });
  const w = one(r.root, 'shortfall-warn');
  assert.equal(w.getAttribute('data-k'), 'warn');
  assert.match(text(w), /^Tritanium: Nyx × 1 \(higher priority\) has 4,000 set aside\. This plan has 2,000 and buys 3,000\./);
  click(r.root, 'change-priority');
  assert.deepEqual(prio, [PID]);
  const none = await rig(run(result({ claimsOpen: [{ typeId: 34, place: 1, quantity: 2000 }] }, [{ typeId: 35, quantity: 120 }])), { reserved: held });
  assert.equal(byT(none.root, 'shortfall-warn').length, 0, 'nothing bought, no shortfall');
});

// ---- item cells, the price trio, my market, Refresh and the savings hint ------------------------------------------------------------
const AMARR = 'Amarr VIII (Oris) - Emperor Family Academy';
const AMARR_REGION = 10000043, AMARR_STATION = 60008494;
const MINE: MyMarket = { v: 1, kind: 'hub', hub: 'amarr' };
const STRUCT: MyMarket = { v: 1, kind: 'structure', structureId: 1035000007946, name: 'Keep', characterId: 90000001 };
type Level = [price: number, volume: number];
/** Hub orders: 34 at 6.00, 35 at 12.00, 36 at 50.00, each deep enough. */
const HUB_BOOK: Record<number, Level[]> = { 34: [[6, 5000]], 35: [[12, 1000]], 36: [[50, 100]] };
/** My market: 34 saves 3 000, 35 costs 120 more, 36 holds enough only past its fifth level, so it is not counted: 2 880 in all. */
const MY_BOOK: Record<number, Level[]> = { 34: [[5, 5000]], 35: [[13, 1000]], 36: [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5], [6, 1000]] };

async function priced(o: { market?: MyMarket; mine?: Record<number, Level[]>; hubBook?: Record<number, Level[]>; fail?: number; buy?: unknown[]; steps?: unknown[]; deps?: Partial<MaterialsDeps>; depth?: unknown } = {}) {
  doc.activeElement = null;
  const clock = new FakeClock(Date.parse(AS_OF) + 60_000);
  const broker = new FakeBroker(clock, 0);
  const book = new OrdersBook(clock, broker);
  let id = 0;
  for (const [t, levels] of Object.entries(o.hubBook ?? HUB_BOOK)) book.set(Number(t), [levels.map(([price, volume_remain]) => order({ order_id: ++id, type_id: Number(t), price, volume_remain }))]);
  for (const [t, levels] of Object.entries(o.mine ?? MY_BOOK)) {
    book.set(Number(t), [levels.map(([price, volume_remain]) => order({ order_id: ++id, type_id: Number(t), price, volume_remain, location_id: AMARR_STATION }))], AMARR_REGION);
  }
  if (o.fail !== undefined) book.status.set(o.fail, 500);
  const base = book.port();
  const calls: string[] = [];
  const gateway = new EsiGateway({ esi: { get: (p) => { calls.push(p.path); return base.get(p); } }, clock, timer: clock });
  const data = new FakeData(clock, hubTable({ 34: 6, 35: 12, 36: 50 }), 0);
  data.depth = o.depth;
  const cache = new PriceCache({ gateway, data, clock, timer: clock, characterId: 90000001 });
  const subs = { n: 0 };
  const on = cache.on.bind(cache);
  cache.on = (fn) => { subs.n++; const off = on(fn); return () => { subs.n--; off(); }; };
  const store = await Store.open(new FakeStorage());
  if (o.market) await store.setMarket(o.market);
  const structures = new StructureMarkets({ gateway, clock, granted: async () => false, characters: () => [90000001] });
  const r = await rig(run(result(o.steps ? { steps: o.steps } : {}, o.buy ?? BUY)), {
    deps: {
      cache, readOnly: { id: 'project', market: () => o.market ?? null, pointer: 'Change for this project in Assumptions' }, structures, gateway, nowMs: clock.now, ...(o.deps ?? {}),
      characters: { list: () => [{ id: 90000001, name: 'Pilot' }], refresh: async () => undefined },
      permissions: { get: async () => ({ granted: { esi: [STRUCTURE_MARKETS_SCOPE].slice(1) }, declined: {} }), request: async () => 'declined' } as never,
    },
  });
  const land = async (): Promise<void> => { for (let i = 0; i < 3; i++) { for (let j = 0; j < 20; j++) await flush(); await clock.advance(1_000); await settle(); } };
  await land();
  return { ...r, root: r.root, view: r.view, copies: r.copies, clock, broker, data, cache, store, calls, subs, land };
}
const shape = (e: El): string => `${e.tag}${e.className ? `.${e.className.split(/\s+/).join('.')}` : ''}${e.getAttribute('data-t') ? `[${e.getAttribute('data-t')}]` : ''}`;
const kids = (e: El): string[] => e.kids.map(shape);
const hint = (root: El): string => byT(root, 'savings-hint').map(text).join('|');
const orderCalls = (calls: string[]): number => calls.filter((p) => p.endsWith('/orders')).length;

test('T-U4 every row names its item in an item cell with the copy button; the head carries the product', async () => {
  const r = await rig(run(result({ claimsOpen: [{ typeId: 34, place: 1, quantity: 2000 }] })));
  const main = rowOf(one(r.root, 'section-buy'), '34').kids[0]!;
  assert.equal(shape(main.kids[0]!), 'span.in-item[item]');
  assert.deepEqual(kids(main.kids[0]!), ['span.in-thumb[item-ico]', 'span.in-name[mat-name]', 'button.in-copy-name[copy-name]']);
  one(main, 'copy-name').fire('click', {});
  assert.deepEqual(r.copies, ['Tritanium']);
  const stock = rowOf(one(r.root, 'section-stock'), '34').kids[0]!;
  assert.deepEqual(kids(stock.kids[0]!), ['span.in-thumb[item-ico]', 'span.in-name', 'button.in-copy-name[copy-name]']);
  const head = one(r.root, 'mat-head').kids[0]!;
  assert.equal(shape(head), 'span.in-item[item]');
  assert.deepEqual(kids(head), ['span.in-thumb[item-ico]', 'h3', 'button.in-copy-name[copy-name]']);
  assert.equal(head.kids[2]!.getAttribute('aria-label'), 'Copy Avatar');
  assert.equal(byT(r.root, 'price-refresh').length, 0, 'no price reads, no price controls');
});

test('T-U4 the buy list has the market header in place of hub-pick and a price line under each row', async () => {
  const r = await priced({ market: MINE });
  const sec = one(r.root, 'section-buy');
  const ctl = sec.kids[1]!;
  assert.equal(shape(ctl), 'div.in-ctl');
  assert.deepEqual(kids(ctl), ['span.in-sub', 'div[my-market-mount]', 'button.in-btn[price-refresh]', 'span.in-grow']);
  assert.equal(text(ctl.kids[0]!), 'prices from Jita 4-4');
  assert.equal(one(r.root, 'price-refresh').getAttribute('title'), 'Asks again only for values past expiry');
  assert.equal(byT(r.root, 'hub-pick').length, 0);
  const row = rowOf(sec, '34');
  const line = row.kids[row.kids.length - 1]!;
  assert.equal(shape(line), 'div.in-pxline');
  assert.equal(text(one(line, 'px-sell')), 'S6.00');
  assert.match(text(one(line, 'px-mine')), /^M5\.00/);
});

test('T-U4 the savings hint sums the lines covered within 5 levels at my market, and names it', async () => {
  const r = await priced({ market: MINE });
  assert.equal(hint(r.root), `Save 2,880 ISK at ${AMARR}`);
  const head = one(r.root, 'mat-head');
  assert.equal(shape(head.kids[head.kids.length - 1]!), 'p.in-save[savings-hint]');
});

const line = (typeId: number, quantity: number) => ({ typeId, quantity, cost: 100 });
/** 35 saves 1 ISK a unit on 120 units, in the tests that need a second type counted. */
const PYERITE: Level[] = [[11, 1000]];

test('T-U4 a type split over lines is summed first: a total past my 5 levels is not counted', async () => {
  const r = await priced({ market: MINE, buy: [line(34, 30), line(35, 120), line(34, 30)], mine: { 34: [[1, 10], [2, 10], [3, 10], [4, 10], [5, 10]], 35: PYERITE } });
  assert.equal(hint(r.root), `Save 120.00 ISK at ${AMARR}`);
});

test('T-U4 a type split over lines is filled once over the total', async () => {
  const r = await priced({ market: MINE, buy: [line(34, 30), line(34, 30)], mine: { 34: [[1, 30], [5, 1000]] } });
  // 30 at 1 and 30 at 5 against 60 at 6.
  assert.equal(hint(r.root), `Save 180.00 ISK at ${AMARR}`);
});

test('T-U4 a line with a quantity that is not whole has no price line and is left out of the hint', async () => {
  const r = await priced({ market: MINE, buy: [line(34, 1.5), line(35, 120)], mine: { 34: [[5, 5000]], 35: PYERITE } });
  assert.equal(byT(r.root, 'mat-row').length, 2);
  assert.equal(rowOf(r.root, '34').querySelectorAll('[data-t="px-sell"]').length, 0);
  assert.equal(rowOf(r.root, '35').querySelectorAll('[data-t="px-sell"]').length, 1);
  assert.equal(hint(r.root), `Save 120.00 ISK at ${AMARR}`);
});

test('a type split over lines is covered or thin by the sum of its lines', async () => {
  const r = await priced({ market: MINE, buy: [line(34, 3000), line(34, 3000)], mine: { 34: [[5, 5000]] } });
  const rows = byT(one(r.root, 'section-buy'), 'mat-row');
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(one(row, 'px').parentNode!.getAttribute('data-s'), 'thin', '6000 needed, 5000 offered');
    assert.match(text(one(row, 'px-need')), /^Needs 6.000 /);
  }
});

test('a type whose quantities are not whole is not asked for', async () => {
  const r = await priced({ market: MINE, buy: [line(34, 1.5), line(35, 120)], mine: { 34: [[5, 5000]], 35: PYERITE } });
  assert.equal(orderCalls(r.calls), 2, 'only type 35, at the hub and at my market');
});

test('a buy line keeps the price of my market when the hub has nothing for the type', async () => {
  const r = await priced({ market: MINE });
  r.cache.cell = () => undefined;
  await r.view.refresh();
  assert.match(text(one(rowOf(one(r.root, 'section-buy'), '34'), 'px-mine')), /^M5\.00/);
});

test('T-U4 a type the hub orders cannot fill is skipped from the hint', async () => {
  const r = await priced({ market: MINE, buy: [line(34, 3000), line(35, 120)], hubBook: { 34: [[6, 10]], 35: [[12, 1000]] }, mine: { 34: [[5, 5000]], 35: PYERITE } });
  assert.equal(hint(r.root), `Save 120.00 ISK at ${AMARR}`);
});

test('T-U4 with no Home the page reads no market and shows no savings hint; the Home is named read-only', async () => {
  const r = await priced();
  assert.equal(hint(r.root), '', 'no Home: no market to save at');
  assert.equal(byT(r.root, 'my-market').length, 0, 'no picker');
  assert.equal(one(r.root, 'my-market-mount').getAttribute('data-id'), 'project');
  assert.equal(one(r.root, 'my-market-ro').textContent, 'Not used');
  assert.equal(one(r.root, 'my-market-hint').textContent, 'Change for this project in Assumptions');
  assert.equal(r.calls.some((c) => c.includes('/markets/10000043/')), false, 'the Amarr region is never read');
});

test('T-U4 the buy list names the project Home read-only and the hint follows it', async () => {
  const r = await priced({ market: MINE });
  assert.equal(hint(r.root), `Save 2,880 ISK at ${AMARR}`);
  assert.equal(byT(r.root, 'my-market').length, 0, 'no picker');
  assert.equal(one(r.root, 'my-market-ro').textContent, AMARR);
  assert.equal(one(r.root, 'my-market-hint').textContent, 'Change for this project in Assumptions');
});

test('T-U4 no savings hint: nothing saved, no orders at my market, a read that failed, a structure state', async () => {
  const dear = await priced({ market: MINE, mine: { 34: [[7, 5000]], 35: [[12, 1000]], 36: [[50, 100]] } });
  assert.equal(byT(dear.root, 'px-mine').length, 3);
  assert.equal(hint(dear.root), '');
  const empty = await priced({ market: MINE, mine: {} });
  assert.match(text(rowOf(empty.root, '34')), new RegExp(`No sell orders at ${AMARR.replace(/[()]/g, '\\$&')}`));
  assert.equal(hint(empty.root), '');
  const failed = await priced({ market: MINE, fail: 35 });
  assert.equal(hint(failed.root), '');
  const struct = await priced({ market: STRUCT });
  assert.equal(one(struct.root, 'mm-state').getAttribute('data-s'), 'no_scope');
  const sec = one(struct.root, 'section-buy');
  assert.equal(shape(sec.kids[2]!), 'div.in-mmstate[mm-state]');
  assert.equal(hint(struct.root), '');
});

test('T-U4 prices are asked when the page is shown and on Refresh past expiry only, never from a price event', async () => {
  const r = await priced({ market: MINE });
  const first = orderCalls(r.calls);
  assert.equal(first, 6, 'three types at the hub and three at my market');
  click(r.root, 'price-refresh');
  await r.land();
  assert.equal(orderCalls(r.calls), first, 'nothing is due yet');
  await r.clock.advance(DEPTH_REUSE_MS);
  await r.cache.request([999]);
  await r.land();
  assert.equal(orderCalls(r.calls), first + 1, 'only the type this test asked for itself');
  click(r.root, 'price-refresh');
  await r.land();
  assert.equal(orderCalls(r.calls), first + 7);
});

test('Refresh on the project page takes a newer order-book file for the hub and my market, a price event does not', async () => {
  const at = Date.parse(AS_OF);
  const file = (hub: number, amarr: number, asOf: number): unknown => depthFile([34, 35, 36].flatMap((t) => [
    order({ order_id: t * 10, type_id: t, price: hub, volume_remain: 1_000_000 }), order({ order_id: t * 10 + 1, type_id: t, price: amarr, volume_remain: 1_000_000, location_id: AMARR_STATION })]),
  { asOf, nextBuildAt: at, hubs: ['jita', 'amarr'] });
  const r = await priced({ market: MINE, depth: file(9, 4, at - 60_000) });
  const row34 = (): string => { const x = rowOf(one(r.root, 'section-buy'), '34'); return `${r.cache.cell(34)?.depth?.ladder[0]?.price}|${one(x, 'px-mine').textContent}`; };
  const first = row34();
  assert.match(first, /^900\|M4\.00/);
  r.data.depth = file(7, 8, at + 30_000);
  await r.cache.request([35]);
  await r.land();
  assert.equal(row34(), first, 'a price event asks for nothing');
  click(r.root, 'price-refresh');
  await r.land();
  assert.match(row34(), /^700\|M8\.00/);
  assert.equal(orderCalls(r.calls), 0, 'no order call');
});

test('T-U4 a redraw from a price event keeps the focus, and a disposed page stops listening and drawing', async () => {
  const r = await priced({ market: MINE });
  const button = (): El => one(rowOf(one(r.root, 'section-buy'), '35'), 'copy-name');
  const before = button();
  before.focus();
  await r.cache.request([999]);
  assert.ok(button() !== before, 'the row was redrawn');
  assert.ok(doc.activeElement === button(), 'the same button of the same row has the focus');
  one(r.root, 'price-refresh').focus();
  await r.cache.request([998]);
  assert.ok(doc.activeElement === one(r.root, 'price-refresh'));
  assert.equal(r.subs.n, 1);
  r.view.dispose();
  assert.equal(r.subs.n, 0);
  const kept = r.root.kids[0]!;
  await r.view.refresh();
  assert.ok(r.root.kids[0] === kept, 'nothing is drawn after dispose');
});

test('T-U4 the Track pages hand Materials the price reads and dispose it when the page goes', async () => {
  let subs = 0;
  const session = {
    onRun: () => () => undefined, recompute: () => undefined, typeName: () => 'x', reserved: () => () => null,
    runner: { noticeSeen: () => undefined, latest: () => undefined, asks: () => [], answer: async () => undefined, runOnce: async () => ({ projects: [], stockAsOf: null, jobsAsOf: null }) },
  };
  const cache = { on: () => { subs++; return () => { subs--; }; }, cell: () => undefined, request: async () => undefined, requestMarket: async () => undefined, marketCell: () => undefined };
  const store = { getProjectIndex: () => [], getRev: () => null, getMarket: () => null, listFacilities: () => [] };
  const pages = createTrackPages({ session, store, cache, assets: createAssetsSource({ call: new FakeAssets().call }), nowMs: () => 1, characters: [], showPriority: () => undefined } as unknown as TrackPagesDeps);
  const root = mount(doc.createElement('div'));
  const into = root as unknown as HTMLElement;
  pages.openMaterials(into, PID, () => undefined); await flush();
  assert.equal(subs, 1);
  pages.openMaterials(into, PID, () => undefined); await flush();
  assert.equal(subs, 1, 'the second page replaced the first');
  click(root, 'back');
  assert.equal(subs, 0, 'Back disposes it');
});

test('T-U4 the Track pages hand Materials the Settings hub: names follow it and My market is read-only', async () => {
  const r = run(result());
  const session = {
    onRun: () => () => undefined, recompute: () => undefined, typeName: () => 'x', reserved: () => () => null,
    runner: { noticeSeen: () => undefined, latest: (id: string) => (id === PID ? r : undefined), asks: () => [], answer: async () => undefined, runOnce: async () => ({ projects: [r], stockAsOf: null, jobsAsOf: null }) },
  };
  const cache = { on: () => () => undefined, cell: () => undefined, request: async () => undefined, requestMarket: async () => undefined, marketCell: () => undefined };
  const store = {
    getProjectIndex: () => [{ id: PID, name: 'Avatar', status: 'active', priority: 0, headRev: 2, createdAt: '2026-12-04T10:00:00Z', summary: { derived: true, asOf: '2026-12-04T10:00:00Z', jobsTotal: 4, qty: 1 } }],
    getRev: () => null, getMarket: () => null, listFacilities: () => [], getSettings: () => ({ hub: 'amarr' }),
  };
  const pages = createTrackPages({ session, store, cache, assets: createAssetsSource({ call: new FakeAssets().call }), nowMs: () => NOW, characters: [], showPriority: () => undefined } as unknown as TrackPagesDeps);
  const root = mount(doc.createElement('div'));
  pages.openMaterials(root as unknown as HTMLElement, PID, () => undefined); await flush(); await flush();
  const ctl = one(root, 'section-buy').kids[1]!;
  assert.equal(text(ctl.kids[0]!), 'prices from Amarr VIII');
  assert.equal(byT(root, 'my-market').length, 0, 'no picker');
  assert.equal(one(root, 'my-market-ro').textContent, 'Not used');
});

test('UX-I-02: stock rows use in-mst so the grid applies', async () => {
  const r = await rig(run(result({ claimsOpen: [{ typeId: 34, place: 1, quantity: 2000 }] })));
  const rows = one(r.root, 'section-stock').all().filter((x) => x.hasClass('in-cols'));
  assert.ok(rows.length >= 2, 'a head row and a stock row');
  for (const x of rows) { assert.ok(x.hasClass('in-mst'), 'in-mst'); assert.equal(x.hasClass('in-ms'), false, 'not in-ms'); }
  const css = readFileSync(new URL('../../static/main.css', import.meta.url), 'utf8');
  assert.match(css, /\.in-cols\.in-mst\{grid-template-columns/);
  // the plain .in-ms rule (display:block, the note line) must never reach a grid row: nothing that gets .in-cols carries in-ms
  assert.doesNotMatch(css, /\.in-cols\.in-ms\b/);
});

// ---- B-PRICE: Track's runner sends no prices, so its buy list has no `cost`; Materials prices the lines from the cache -------------------
const TRACK_BUY = [{ typeId: 34, quantity: 3000 }, { typeId: 35, quantity: 120 }, { typeId: 36, quantity: 50 }];
const cellOf = (r: { cache: { cell: unknown } }, f: (t: number) => unknown): void => { r.cache.cell = f; };

test('B-PRICE: a Track result with no cost prices lines from the cache', async () => {
  const r = await priced({ buy: TRACK_BUY });
  const row = (id: string): El => rowOf(one(r.root, 'section-buy'), id);
  assert.equal(text(one(row('34'), 'mat-price')), '6.00');
  assert.equal(text(one(row('34'), 'mat-total')), '18,000');
  assert.equal(text(one(row('34'), 'mat-source')), 'Priced');
  assert.equal(text(one(row('35'), 'mat-total')), '1,440');
  assert.equal(text(one(row('36'), 'mat-total')), '2,500');
  assert.equal(text(one(r.root, 'cost-total')), 'Still to buy21,940 ISK');
});

test('B-PRICE: a type with only the hub estimate reads Top of book; a type with no read says No price and the total says so', async () => {
  const r = await priced({ buy: TRACK_BUY });
  const at = Date.parse(AS_OF);
  cellOf(r, (t) => (t === 35 ? { typeId: 35, state: 'estimate', pending: false, estimate: { unit: 1200n, asOf: AS_OF, hub: 'jita' } } : t === 36 ? { typeId: 36, state: 'none', pending: false } : { typeId: 34, state: 'none', pending: false, depth: { ladder: [{ price: 600n, qty: 5000n }], expiresAt: new Date(at + 3_600_000).toISOString(), fetchedAt: AS_OF } }));
  await r.view.refresh();
  const row = (id: string): El => rowOf(one(r.root, 'section-buy'), id);
  assert.equal(text(one(row('35'), 'mat-source')), 'Top of book');
  assert.equal(text(one(row('35'), 'mat-total')), '1,440');
  assert.equal(text(one(row('36'), 'mat-source')), 'No price');
  assert.equal(text(one(row('36'), 'mat-total')), '—');
  assert.equal(text(one(r.root, 'cost-total')), 'Still to buyat least 19,440 ISK · 1 line without a price');
});

test('B-PRICE: a result that carries its own cost keeps it', async () => {
  const r = await priced({ buy: [{ typeId: 34, quantity: 3000, cost: 9_900_000 }] });
  assert.equal(text(one(rowOf(one(r.root, 'section-buy'), '34'), 'mat-total')), '99,000');
});

// ---- The basis is the head revision's, and Materials asks for the basis market itself ---------------------------------
const BASIS_AMARR = { v: 1, side: 'market', hub: 'jita', market: MINE };
const BASIS_JITA_HUB = { v: 1, side: 'market', hub: 'jita', market: { v: 1, kind: 'hub', hub: 'jita' } };
const BASIS_STRUCT = { v: 1, side: 'market', hub: 'jita', market: STRUCT };
const BASIS_BUY = { v: 1, side: 'buy', hub: 'jita' };

/** A real store whose head revision (2) carries `priceBasis` in its input; revision 1 had none, so a read of the wrong revision shows. */
async function headStore(basis: unknown): Promise<{ store: Store; reads: { n: number } }> {
  const store = await Store.open(new FakeStorage(), { now: () => NOW });
  const input = { targets: [{ typeId: 1, quantity: 1 }] };
  const base = { id: PID, createdAt: NOW, basis: { claims: [], carried: {}, frozen: { attempts: {}, runCaps: {}, blueprints: {} } }, sdeBuild: '3682781_20261110', engineVersion: '2.5.1' };
  const entry = { id: PID, name: 'Avatar', status: 'active', priority: 0, headRev: 1, createdAt: new Date(NOW).toISOString(), summary: { derived: true, asOf: new Date(NOW).toISOString(), stages: [], jobsTotal: 0 } } as unknown as import('../src/store/schema.js').ProjectEntry;
  await store.createProject(entry, { ...base, rev: 1, baseRev: null, input, inputsHash: 'a'.repeat(64) } as unknown as import('../src/store/schema.js').Revision);
  await store.putRev({ ...base, rev: 2, baseRev: 1, input: { ...input, priceBasis: basis }, inputsHash: 'b'.repeat(64) } as unknown as import('../src/store/schema.js').Revision);
  await store.putProjectIndex([{ ...entry, headRev: 2 }]);
  const reads = { n: 0 };
  const getRev = store.getRev.bind(store);
  store.getRev = (id: string, n: number) => { reads.n++; return getRev(id, n); };
  return { store, reads };
}
const withHead = async (basis: unknown, o: Parameters<typeof priced>[0] = {}) => {
  const h = await headStore(basis);
  const r = await priced({ ...o, buy: o.buy ?? TRACK_BUY, deps: { ...(o.deps ?? {}), store: h.store } });
  return { ...r, reads: h.reads, rowT: (id: string, t: string): string => text(one(rowOf(one(r.root, 'section-buy'), id), t)) };
};

test('B-PRICE fix: the basis is read from the head revision (buy side: the best bid, Top of book)', async () => {
  const r = await withHead(BASIS_BUY);
  const at = Date.parse(AS_OF);
  r.cache.cell = (t: number) => ({ typeId: t, state: 'none', pending: false, depth: { ladder: [{ price: 600n, qty: 5000n }], buyLadder: [{ price: 500n, qty: 5000n }], expiresAt: new Date(at + 3_600_000).toISOString(), fetchedAt: AS_OF } }) as never;
  await r.view.refresh();
  assert.equal(r.rowT('34', 'mat-price'), '5.00', 'the bid, not the ask');
  assert.equal(r.rowT('34', 'mat-source'), 'Top of book');
});

test('B-PRICE fix: a market basis that is not the current My market is read and priced (My market elsewhere, or none)', async () => {
  const r = await withHead(BASIS_AMARR, { market: { v: 1, kind: 'hub', hub: 'dodixie' } });
  await r.land();
  assert.equal(r.rowT('34', 'mat-price'), '5.00', 'Amarr book, not the hub 6.00');
  assert.equal(r.rowT('34', 'mat-total'), '15,000');
  assert.equal(r.rowT('34', 'mat-source'), 'Priced');
  const none = await withHead(BASIS_AMARR);
  await none.land();
  assert.equal(none.rowT('34', 'mat-total'), '15,000', 'no My market at all');
  assert.ok(none.reads.n >= 1);
});

test('B-PRICE fix: a market basis that is now the Settings hub takes the hub cells', async () => {
  const r = await withHead(BASIS_JITA_HUB);
  await r.land();
  assert.equal(r.rowT('34', 'mat-total'), '18,000');
  assert.equal(r.rowT('34', 'mat-source'), 'Priced');
  assert.equal(text(one(r.root, 'cost-total')), 'Still to buy21,940 ISK');
});

test('B-PRICE fix: a stored structure basis shows No price, never a pending glyph', async () => {
  const r = await withHead(BASIS_STRUCT);
  await r.land();
  assert.equal(r.rowT('34', 'mat-source'), 'No price');
  assert.equal(r.rowT('34', 'mat-total'), '—');
});

test('B-PRICE fix: a market read still running shows "…" and no chip; a failed read and an unusable market show No price', async () => {
  const r = await withHead(BASIS_AMARR);
  await r.land();
  const marketCell = r.cache.marketCell.bind(r.cache);
  r.cache.marketCell = () => ({ typeId: 34, pending: true });
  await r.view.refresh();
  assert.equal(r.rowT('34', 'mat-total'), '…');
  assert.equal(r.rowT('34', 'mat-price'), '…');
  assert.equal(byT(rowOf(one(r.root, 'section-buy'), '34'), 'mat-source')[0]!.kids.length, 0, 'no chip while the read runs');
  assert.equal(text(one(r.root, 'cost-total')).includes('—'), true, 'the total has no figure yet');
  r.cache.marketCell = () => ({ typeId: 34, pending: false, error: { code: 'http_500', at: AS_OF } });
  await r.view.refresh();
  assert.equal(r.rowT('34', 'mat-source'), 'No price');
  assert.equal(r.rowT('34', 'mat-total'), '—');
  r.cache.marketCell = marketCell;
  await r.view.refresh();
  assert.equal(r.rowT('34', 'mat-total'), '15,000');
});

test('B-PRICE fix: a type never asked for reads pending under the sell basis, as under a market basis', async () => {
  const r = await priced({ buy: TRACK_BUY });
  r.cache.cell = () => undefined;
  await r.view.refresh();
  assert.equal(text(one(rowOf(one(r.root, 'section-buy'), '34'), 'mat-total')), '…');
  r.cache.cell = (t: number) => ({ typeId: t, state: 'none', pending: false }) as never;
  await r.view.refresh();
  assert.equal(text(one(rowOf(one(r.root, 'section-buy'), '34'), 'mat-source')), 'No price', 'a read that settled with nothing');
});

test('B-PRICE fix: after a done buy step the line is priced at the remaining quantity', async () => {
  const r = await priced({ buy: TRACK_BUY, steps: [{ kind: 'buy', typeId: 34, state: 'done', quantity: 1000 }] });
  const row = rowOf(one(r.root, 'section-buy'), '34');
  assert.equal(text(one(row, 'mat-qty')), '2,000');
  assert.equal(text(one(row, 'mat-total')), '12,000');
});

test('B-PRICE fix: the head revision is read once per head, not once per draw', async () => {
  const r = await withHead(BASIS_AMARR);
  await r.land();
  const n = r.reads.n;
  for (let i = 0; i < 4; i++) await r.view.refresh();
  assert.equal(r.reads.n, n, 'no further getRev while the head is the same');
});

test('B-PRICE fix: a hub basis line with the estimate and no depth yet reads "…" with no chip until the depth lands', async () => {
  const r = await withHead(BASIS_JITA_HUB);
  await r.land();
  const at = Date.parse(AS_OF);
  const depth = { ladder: [{ price: 600n, qty: 5000n }], expiresAt: new Date(at + 3_600_000).toISOString(), fetchedAt: AS_OF };
  r.cache.cell = (t: number) => ({ typeId: t, state: 'estimate', pending: false, estimate: { unit: 1200n, asOf: AS_OF, hub: 'jita' } }) as never;
  await r.view.refresh();
  assert.equal(r.rowT('34', 'mat-total'), '…');
  assert.equal(r.rowT('34', 'mat-price'), '…');
  assert.equal(byT(rowOf(one(r.root, 'section-buy'), '34'), 'mat-source')[0]!.kids.length, 0, 'no chip while the depth read runs');
  r.cache.cell = (t: number) => ({ typeId: t, state: 'depth', pending: false, estimate: { unit: 1200n, asOf: AS_OF, hub: 'jita' }, depth }) as never;
  await r.view.refresh();
  assert.equal(r.rowT('34', 'mat-total'), '18,000');
  r.cache.cell = (t: number) => ({ typeId: t, state: 'estimate', pending: false, estimate: { unit: 1200n, asOf: AS_OF, hub: 'jita' }, error: { code: 'http_500', at: AS_OF } }) as never;
  await r.view.refresh();
  assert.equal(r.rowT('34', 'mat-source'), 'No price', 'a failed depth read is not pending');
});

test('B-PRICE fix: a getRev that finds nothing once is not cached as the default basis', async () => {
  const h = await headStore(BASIS_AMARR);
  const getRev = h.store.getRev.bind(h.store);
  let miss = true;
  h.store.getRev = (id: string, n: number) => { if (miss) { miss = false; return null; } return getRev(id, n); };
  const r = await priced({ buy: TRACK_BUY, deps: { store: h.store } });
  await r.land();
  await r.view.refresh();
  assert.equal(text(one(rowOf(one(r.root, 'section-buy'), '34'), 'mat-total')), '15,000', 'the revision basis (Amarr book), not the default');
});

// ---- In stock from the live read ---------------------------------------------------------------------------------------------
test('UX-I-02: In stock shows the live stock of the revision\'s places', async () => {
  const claims = [{ typeId: 34, place: 1, quantity: 2000 }, { typeId: 35, place: 1, quantity: 10 }];
  const row = (typeId: number, placeId: number, quantity: number) => ({ typeId, placeId, holder: 'char', ownerKey: '1', flagClass: 'hangar', quantity });
  const store = { getRev: () => ({ input: { stockPlaces: [1, 2] } }), getProjectIndex: () => [{ id: PID, name: 'Avatar', status: 'active', priority: 0, headRev: 2, createdAt: '2026-12-04T10:00:00Z', summary: { derived: true, asOf: '2026-12-04T10:00:00Z', jobsTotal: 4, qty: 1 } }] } as unknown as MaterialsDeps['store'];
  const live = { stock: [row(34, 1, 1500), row(34, 2, 2500), row(34, 9, 777)] };
  const cell = (r: Awaited<ReturnType<typeof rig>>, id: string): string => text(rowOf(one(r.root, 'section-stock'), id).querySelectorAll('[data-l="In stock"]')[0]!);
  const withCtx = (ctx: unknown): Partial<MaterialsDeps> => ({ store, runner: { noticeSeen: () => undefined, latest: () => run(result({ claimsOpen: claims })), asks: () => [], answer: async () => undefined, runOnce: async () => ({ projects: [], stockAsOf: null, jobsAsOf: null }), context: () => ctx } as unknown as MaterialsDeps['runner'] });
  const a = await rig(run(result({ claimsOpen: claims })), { deps: withCtx({ live, ctx: {} }) });
  assert.equal(cell(a, '34'), '4,000');
  assert.equal(cell(a, '35'), '0');
  const b = await rig(run(result({ claimsOpen: claims })), { deps: withCtx(undefined) });
  assert.equal(cell(b, '34'), '—');
});

test('UX-I-02: a revision with no stock places has no stock here, however much other projects\' places hold (Track reads no place for an empty list)', async () => {
  const claims = [{ typeId: 34, place: 1, quantity: 2000 }];
  const row = (typeId: number, placeId: number, quantity: number) => ({ typeId, placeId, holder: 'char', ownerKey: '1', flagClass: 'hangar', quantity });
  const store = { getRev: () => ({ input: {} }), getProjectIndex: () => [{ id: PID, name: 'Avatar', status: 'active', priority: 0, headRev: 2, createdAt: '2026-12-04T10:00:00Z', summary: { derived: true, asOf: '2026-12-04T10:00:00Z', jobsTotal: 4, qty: 1 } }] } as unknown as MaterialsDeps['store'];
  const live = { stock: [row(34, 9, 777)] };
  const deps: Partial<MaterialsDeps> = { store, runner: { noticeSeen: () => undefined, latest: () => run(result({ claimsOpen: claims })), asks: () => [], answer: async () => undefined, runOnce: async () => ({ projects: [], stockAsOf: null, jobsAsOf: null }), context: () => ({ live, ctx: {} }) } as unknown as MaterialsDeps['runner'] };
  const r = await rig(run(result({ claimsOpen: claims })), { deps });
  assert.equal(text(rowOf(one(r.root, 'section-stock'), '34').querySelectorAll('[data-l="In stock"]')[0]!), '0');
});

test('UX-I-01: the first child of every in-mt, in-mst and in-ht row holds the item name (the stacked layout makes it the full-width line)', async () => {
  const r = await rig(run(result({ claimsOpen: [{ typeId: 34, place: 1, quantity: 2000 }] })));
  for (const kind of ['in-mt', 'in-mst', 'in-ht']) {
    const rows = r.root.all().filter((x) => x.hasClass('in-cols') && x.hasClass(kind) && x.hasClass('in-row-main'));
    if (kind !== 'in-ht') assert.ok(rows.length > 0, `${kind} rows are drawn`);
    for (const row of rows) {
      const first = row.firstChild;
      assert.ok(first, `${kind}: a first child`);
      assert.ok(['Tritanium', 'Pyerite', 'Mexallon'].some((n) => first.textContent.includes(n)), `${kind}: the first child holds the item name, got "${first.textContent}"`);
    }
  }
});

/** Records how the refused copy's field is brought to the player, and restores the fake DOM's methods. */
async function focusCalls(press: () => Promise<void> | void): Promise<unknown[][]> {
  const calls: unknown[][] = [];
  const proto = Object.getPrototypeOf(doc.createElement('textarea')) as { focus(o?: unknown): void; scrollIntoView(o?: unknown): void; select?: () => void };
  const saved = { focus: proto.focus, scroll: proto.scrollIntoView, select: proto.select };
  proto.focus = function (this: El, o?: unknown): void { calls.push([this.getAttribute('data-t'), 'focus', o]); };
  proto.scrollIntoView = function (this: El, o?: unknown): void { calls.push([this.getAttribute('data-t'), 'scroll', o]); };
  proto.select = () => undefined;
  try { await press(); await new Promise((r) => setTimeout(r, 0)); }
  finally { proto.focus = saved.focus; proto.scrollIntoView = saved.scroll; proto.select = saved.select; }
  return calls;
}
const NO_JUMP = [['copy-field', 'focus', { preventScroll: true }], ['copy-field', 'scroll', { block: 'nearest' }]];

test('a refused copy of the buy list focuses the field without a jump, then scrolls it into view', { timeout: 30_000 }, async () => {
  const r = await rig(run(result()), { copy: false });
  assert.deepEqual(await focusCalls(() => { click(r.root, 'copy-multibuy'); }), NO_JUMP);
});

test('Materials lists the formulas nobody owns (KI-32): a row like the others, counted in Still to buy and in the multibuy text', async () => {
  const F = 46166;
  const plan = (over: Record<string, unknown> = {}): Record<string, unknown> => {
    const res = result({}, [{ typeId: 34, quantity: 3000, cost: 1_800_000 }], []);
    (res.plan as { nodes: unknown[] }).nodes = [...NODES, { key: '16671:11', typeId: 16671, name: 'Titanium Carbide', depth: 1, kind: 'reaction', activity: 11, demand: 100, stock: 0, runs: 1, blueprint: { typeId: F, source: 'default' }, jobIds: [], ...over }];
    return res;
  };
  const cache = (priced: boolean): NonNullable<MaterialsDeps['cache']> => ({ request: async () => undefined, on: () => () => undefined, requestMarket: async () => undefined, marketCell: () => undefined,
    cell: (t: number) => ({ typeId: t, pending: false, ...(priced ? { depth: { ladder: [{ price: 5_000_000n, qty: 10n }], fetchedAt: new Date(NOW).toISOString(), expiresAt: new Date(NOW + MIN).toISOString() } } : {}) }) }) as never;
  const asked: number[][] = [];
  const seen = async (toBuy: ReadonlyMap<number, string> | null | Error, res = plan(), priced = true) => {
    const r = await rig(run(res), { deps: { cache: cache(priced), formulasToBuy: async (ids) => { asked.push([...ids]); if (toBuy instanceof Error) throw toBuy; return toBuy; } } });
    await flush();
    click(r.root, 'copy-multibuy');
    const out = { ids: byT(r.root, 'mat-row').map((x) => x.getAttribute('data-id')), total: text(one(r.root, 'cost-total')), copy: r.copies[0], count: text(one(r.root, 'mat-count')), row: byT(r.root, 'mat-row').map(text) };
    r.view.dispose();
    return out;
  };
  const some = await seen(new Map([[F, 'Titanium Carbide Reaction Formula']]));
  assert.deepEqual(some.ids, [String(F), '34']);
  assert.match(some.row[0]!, /^Titanium Carbide Reaction Formula.*50,000/);
  assert.equal(some.total, `Still to buy${iskShort(68_000)}`, 'Tritanium 18,000 and the formula 50,000');
  assert.equal(some.copy, 'Titanium Carbide Reaction Formula 1\nTritanium 3000');
  assert.equal(some.count, '2 lines to buy');
  assert.deepEqual(asked, [[F]], 'asked once, for the formulas of the running reactions');
  const without = `Still to buy${iskShort(18_000)}`;
  for (const [why, x] of [['owned', new Map()], ['nobody to ask', null], ['the read failed', new Error('no answer')]] as const) {
    const v = await seen(x);
    assert.deepEqual([v.ids, v.total], [['34'], without], why);
  }
  asked.length = 0;
  assert.deepEqual((await seen(new Map([[F, 'x']]), plan({ runs: 0, stock: 100 }))).ids, ['34'], 'the stock covers the reaction: no formula is needed');
  assert.deepEqual(asked, [], 'and nobody is asked');
  const no = await seen(new Map([[F, 'Titanium Carbide Reaction Formula']]), plan(), false);
  assert.match(no.total, /at least .* 1 line without a price/, 'an unpriced formula reads as every unpriced line');
});

test('Materials at hub buy prices a formula at the sell orders, never at the bid (a formula with only a bid has no price)', async () => {
  const F = 46166;
  const res = result({}, [{ typeId: 34, quantity: 3000, cost: 1_800_000 }], []);
  (res.plan as { nodes: unknown[] }).nodes = [...NODES, { key: '16671:11', typeId: 16671, name: 'Titanium Carbide', depth: 1, kind: 'reaction', activity: 11, demand: 100, stock: 0, runs: 1, blueprint: { typeId: F, source: 'default' }, jobIds: [] }];
  const cache = (asks: bigint[]): NonNullable<MaterialsDeps['cache']> => ({ request: async () => undefined, on: () => () => undefined, requestMarket: async () => undefined, marketCell: () => undefined,
    cell: (t: number) => ({ typeId: t, pending: false, depth: { ladder: asks.map((price) => ({ price, qty: 10n })), buyLadder: [{ price: 1n, qty: 5n }], fetchedAt: new Date(NOW).toISOString(), expiresAt: new Date(NOW + MIN).toISOString() } }) }) as never;
  const seen = async (asks: bigint[]): Promise<{ total: string; row: string }> => {
    const { store } = await headStore(BASIS_BUY);
    const r = await rig(run(res), { deps: { store, cache: cache(asks), formulasToBuy: async () => new Map([[F, 'Titanium Carbide Reaction Formula']]) } });
    await flush();
    const out = { total: text(one(r.root, 'cost-total')), row: byT(r.root, 'mat-row').map(text).find((x) => x.startsWith('Titanium Carbide Reaction Formula')) ?? '' };
    r.view.dispose();
    return out;
  };
  const sold = await seen([5_000_000n]);
  assert.match(sold.row, /50,000/, 'the ask, 50,000 ISK; the bid would be 0.01');
  assert.equal(sold.total, `Still to buy${iskShort(68_000)}`);
  const bidOnly = await seen([]);
  assert.match(bidOnly.row, /1——No price—/, 'no ask: no price in the cost column, never the bid (the S and B columns only show what each side offers)');
  assert.match(bidOnly.total, /at least .* 1 line without a price/);
});

/** A plan whose reactions run the formulas `f`, and the page's `latest`, which a background run replaces. */
const reactions = (...f: number[]): Record<string, unknown> => {
  const res = result({}, [{ typeId: 34, quantity: 3000, cost: 1_800_000 }], []);
  (res.plan as { nodes: unknown[] }).nodes = [...NODES, ...f.map((id, i) => ({ key: `${16671 + i}:11`, typeId: 16671 + i, name: `Material ${i}`, depth: 1, kind: 'reaction', activity: 11, demand: 100, stock: 0, runs: 1, blueprint: { typeId: id, source: 'default' }, jobIds: [] }))];
  return res;
};
const OFF_NOTE = 'Blueprints could not be read from Assets: reaction formulas are left out of the total.';

test('Materials says when the blueprints could not be read, in the words of Review: no formula is listed then', async () => {
  const seen = async (answer: ReadonlyMap<number, string> | null | Error, res = reactions(46166)): Promise<boolean> => {
    const r = await rig(run(res), { deps: { formulasToBuy: async () => { if (answer instanceof Error) throw answer; return answer; } } });
    const has = text(r.root).includes(OFF_NOTE);
    r.view.dispose();
    return has;
  };
  assert.equal(await seen(new Error('no answer')), true, 'the read failed');
  assert.equal(await seen(null), true, 'Assets shares no blueprints');
  assert.equal(await seen(new Map()), false, 'an answer that all are owned');
  assert.equal(await seen(new Error('no answer'), result()), false, 'a plan without a reaction asks nothing');
});

test('Materials asks again who owns the formulas when a background run brings another plan, once per run', async () => {
  const [A, B] = [46166, 46167];
  let latest = run(reactions(A)), owned = new Set<number>(), land = (): void => undefined;
  const asked: number[][] = [], waits: Array<() => void> = [];
  let hold = false;
  const cache = { request: async () => undefined, on: (fn: () => void) => { land = fn; return () => undefined; }, requestMarket: async () => undefined, marketCell: () => undefined, cell: () => undefined } as unknown as NonNullable<MaterialsDeps['cache']>;
  const runner = { noticeSeen: () => undefined, latest: () => latest, asks: () => [], answer: async () => undefined, runOnce: async () => ({ projects: [latest], stockAsOf: null, jobsAsOf: null }) } as unknown as MaterialsDeps['runner'];
  const r = await rig(latest, { deps: { cache, runner, formulasToBuy: async (ids) => {
    asked.push([...ids]);
    const answer = new Map(ids.filter((x) => !owned.has(x)).map((x) => [x, `Formula ${x}`] as const));
    if (hold) await new Promise<void>((done) => { waits.push(done); });
    return answer;
  } } });
  const ids = (): string[] => byT(r.root, 'mat-row').map((x) => x.getAttribute('data-id')!);
  assert.deepEqual(ids(), [String(A), '34']);
  // The tracker's next run: the reaction of B is needed now, and a price lands, which draws the new plan.
  latest = run(reactions(A, B), { asOf: NOW + 5 * MIN });
  land(); await flush();
  assert.deepEqual(ids(), [String(A), String(B), '34'], 'the formula of the new plan is listed');
  land(); land(); await flush();
  assert.deepEqual(asked, [[A], [A, B]], 'other price reads ask nothing');
  // The same plan, A bought meanwhile; the answer to an older run comes last and does not count.
  hold = true;
  latest = run(reactions(A, B), { asOf: NOW + 10 * MIN }); land();
  owned = new Set([A]);
  latest = run(reactions(A, B), { asOf: NOW + 15 * MIN }); land();
  waits[1]!(); await flush();
  assert.deepEqual(ids(), [String(B), '34'], 'a formula owned since is no longer listed');
  waits[0]!(); await flush();
  assert.deepEqual(ids(), [String(B), '34'], 'an older answer does not bring it back');
  r.view.dispose();
});
