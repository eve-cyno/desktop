// The compare view (2, 3 and 4 columns; the before and after layout; narrow scroll) on the fake DOM, over a stub App and a stub engine with
// fixed numbers (the board's sample), plus one run on the fake engine through the real createApp.
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts, drawnOffBoards } from '../boards.js';
import { byClass, byName, makeDom, resetRecord, type FakeNode } from '../fakedom.js';
import type { App, AppState } from '../../src/app/app.js';
import type { Evaluation, EngineClient, EngineFit, Violation } from '../../src/engine/types.js';
import { buildCompare, compareHeader, statsFromEvaluation, type CompareInput } from '../../src/logic/compare.js';
import type { FitBody, LibraryRow } from '../../src/logic/model.js';
import { formatNumber } from '../../src/logic/format.js';
import { t } from '../../src/logic/strings.js';
import { buildBeforeAfter, mount, type CompareHooks } from '../../src/pages/compare-view.js';
import { asDoc, asEl, realRig } from './t24rig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(drawnOffBoards(facts), []); });

const tick = async (): Promise<void> => { for (let i = 0; i < 10; i++) await new Promise<void>((r) => setImmediate(r)); };
const use = (used: number, capacity: number) => ({ used, capacity });
interface Spec { dps: number; volley: number; ehp: number; cap: number; speed: number; align: number; lock: number; cpu: number; pg: number; hard?: boolean }
const SPECS: Record<number, Spec> = {
  1: { dps: 512, volley: 1840, ehp: 68400, cap: 41, speed: 1842, align: 6.8, lock: 78.8, cpu: 412.6, pg: 1012 },
  2: { dps: 498, volley: 1790, ehp: 64100, cap: 44, speed: 1880, align: 6.6, lock: 78.8, cpu: 398, pg: 990 },
  3: { dps: 571, volley: 2010, ehp: 52300, cap: 0, speed: 1795, align: 7.1, lock: 72, cpu: 471.2, pg: 1121, hard: true },
  4: { dps: 455, volley: 1650, ehp: 71800, cap: 38, speed: 1760, align: 7.3, lock: 78.8, cpu: 421.4, pg: 1040 },
};
function evalOf(s: Spec): Evaluation {
  const slots = { high: use(2, 2), mid: use(2, 2), low: use(1, 1), rig: use(1, 1), subsystem: use(0, 0), service: use(0, 0) };
  const layer = { hp: 0, resists: { em: 0, therm: 0, kin: 0, exp: 0 } };
  const violations: Violation[] = s.hard === true ? [{ code: 'cpu', severity: 'hard' }] : [];
  return {
    engine: { version: 'x', sdeVersion: 'x', hashVersion: 0 }, skills: 'allV', skillsIgnored: 0,
    resources: { cpu: use(s.cpu, 450), pg: use(s.pg, 1105), calibration: use(0, 400), turrets: use(0, 0), launchers: use(0, 0), droneBandwidth: use(0, 0), droneBay: use(0, 0), slots },
    perModule: [], violations, flags: { estimated: [], unmodelled: [] },
    stats: {
      dps: { total: s.dps, weapons: s.dps, drones: 0, applied: s.dps, perWeapon: [] }, volley: s.volley,
      tank: { ehp: s.ehp, shield: layer, armor: layer, hull: layer, activeRepPerSec: 0, repair: { shield: 0, armor: 0, hull: 0, sustained: { shield: 0, armor: 0, hull: 0 }, remote: { shield: 0, armor: 0, hull: 0, capacitor: 0 } } },
      capacitor: { capacity: s.cap, rechargeSec: 300, stable: true, stablePct: 100, secondsToEmpty: null, deltaGJps: 0, deltaPct: 0 },
      navigation: { speed: s.speed, alignTime: s.align, signatureRadius: 120 },
      targeting: { lockRange: s.lock, scanResolution: 0, maxLockedTargets: 0, sensorStrength: 0 },
      drones: { dps: 0, volley: 0, bandwidthUsed: 0, bandwidthAvail: 0, bayUsed: 0, bayAvail: 0, inBay: 0, active: 0, maxActive: 0, activeTypeIds: [] }, range: [],
    },
  };
}
const stubEngine = (): EngineClient => ({
  evaluate: async (fit: EngineFit) => evalOf(SPECS[fit.hullTypeId]!), state: () => 'ready', onState: () => () => undefined,
} as unknown as EngineClient);

const NAMES: Record<string, [string, string]> = {
  a: ['Shield Gila v3', 'draft'], b: ['Shield Gila v2', 'corp'], c: ['Abyss T4 Electrical', 'esi'], d: ['Cheap T4 Abyss', 'community'], e: ['Fifth', 'local'],
};
const HULL: Record<string, number> = { a: 1, b: 2, c: 3, d: 4, e: 1 };
function rowOf(id: string): LibraryRow {
  const [name, kind] = NAMES[id]!;
  const provenance = kind === 'esi' ? { source: 'esi', ref: { kind: 'esi', characterId: 1, fittingId: 5 } }
    : kind === 'corp' ? { source: 'file', ref: { kind: 'file', collectionId: 'k', block: 0 } }
    : kind === 'community' ? { source: 'dataapi', ref: { kind: 'dataapi', fitId: id }, sourceName: 'EVE Workbench' } : { source: 'local', ref: { kind: 'local', id } };
  return {
    id, root: kind === 'esi' ? 'characters' : kind === 'corp' ? 'corporation' : kind === 'community' ? 'community' : 'local', ownerKey: kind === 'esi' ? 'char:1' : 'local', folderId: null,
    name, hullTypeId: HULL[id]!, hullName: 'Gila', hullClass: '', tags: [], hash: id, hashVersion: 0, designKey: id, kind: kind === 'draft' ? 'draft' : 'fit', badges: [],
    provenance, createdAt: '', updatedAt: '',
  } as LibraryRow;
}
const loadFit: CompareHooks['loadFit'] = async (id) => {
  if (!NAMES[id]) return null;
  const fit: EngineFit = { hullTypeId: HULL[id]!, modules: [], drones: [], cargo: [], implants: [] };
  return { row: rowOf(id), body: { id, name: NAMES[id]![0], description: '', fit, unresolved: [], comments: [] } as FitBody };
};

const BASE = { characters: { kind: 'list', text: null, list: [{ id: 1, name: 'Vela Nyx', state: { kind: 'live' } }] }, notice: null, focus: 'compare' } as unknown as Partial<AppState>;
function rig(picks: string[], o: { engine?: EngineClient; hooks?: Partial<CompareHooks>; state?: Partial<AppState>; tree?: () => unknown } = {}) {
  const { doc, root } = makeDom();
  let state = { ...BASE, ...o.state, picks } as AppState;
  const listeners = new Set<() => void>(); const calls: string[] = [];
  const engine = o.engine ?? stubEngine();
  const app = {
    state: () => state, subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; }, engine: () => engine,
    runCommand: (id: string) => { calls.push(`runCommand ${id}`); },
    ...(o.tree ? { tree: o.tree } : {}),
  } as unknown as App;
  const view = mount(asDoc(doc), asEl(root), app, { loadFit, ...o.hooks });
  const set = (next: string[], extra: Partial<AppState> = {}): void => { state = { ...state, ...extra, picks: next }; for (const l of [...listeners]) l(); };
  return { doc, root, app, calls, view, set, listeners };
}
type Rig = ReturnType<typeof rig>;

const headCells = (r: Rig): FakeNode[] => r.root.querySelectorAll('thead th');
const bodyRows = (r: Rig): FakeNode[] => r.root.querySelectorAll('tbody tr').filter((x) => !x.classNames().includes('is-sec'));
const rowByLabel = (r: Rig, label: string): FakeNode => bodyRows(r).find((x) => x.children[0]!.textContent === label)!;
const cellTexts = (tr: FakeNode): string[] => tr.children.map((c) => c.textContent);
const d = (c: FakeNode): FakeNode => byClass(c, 'fm-d')[0]!;

describe('CP-1 and CP-2', () => {
  test('CP-1: one pick shows the hint, the count and no table', async () => {
    const r = rig(['a']); await tick();
    assert.equal(r.root.querySelector('table'), null);
    const m = byClass(r.root, 'fm-msg')[0]!;
    assert.equal(m.textContent, t('fm.cp.1')); assert.equal(m.getAttribute('data-tone'), 'own'); assert.equal(m.getAttribute('role'), 'status');
    assert.equal(byClass(r.root, 'fm-cmp-h')[0]!.textContent, 'Compare1 fit');
    assert.equal(byClass(r.root, 'fm-ed-pane')[0]!.getAttribute('aria-label'), 'Compare');
  });
  test('no picks: nothing is drawn', async () => {
    const r = rig([]); await tick();
    assert.equal(r.root.children.length, 0);
  });
  test('more than 4 picks: nothing is loaded or drawn here (the status line says why, board C4); 4 compare', async () => {
    const r = rig(['a', 'b', 'c', 'd', 'e']); await tick();
    assert.equal(r.root.children.length, 0);
    assert.equal(byClass(r.root, 'fm-toast').length, 0);
    r.set(['a', 'b', 'c', 'd']); await tick();
    assert.equal(r.root.children.length, 1);
  });
});

describe('two columns: delta B - A (CP-3)', () => {
  test('header, columns with their source line, the delta column and the verdict words', async () => {
    const r = rig(['a', 'b']); await tick();
    assert.equal(byClass(r.root, 'fm-cmp-h')[0]!.querySelector('b')!.textContent, compareHeader('All skills V'));
    assert.equal(byClass(r.root, 'fm-cmp-h')[0]!.textContent.includes('2 fits'), true);
    const th = headCells(r);
    assert.equal(th.length, 4);
    assert.deepEqual(th.slice(1).map((x) => x.textContent), ['Shield Gila v3Local draft · All skills V', 'Shield Gila v2Local · All skills V', 'Δ B − Avs the first column']);
    assert.equal(byClass(th[1]!, 'fm-colh')[0]!.children[0]!.getAttribute('dir'), 'auto');
    assert.equal(th[3]!.classNames().includes('is-delta'), true);
    const dps = rowByLabel(r, 'DPS');
    assert.deepEqual(cellTexts(dps).slice(0, 3), ['DPS', '512', '498']);
    assert.equal(d(dps.children[3]!).textContent, '▼ −14 (−2.7 %) worse');
    assert.equal(d(dps.children[3]!).getAttribute('data-dir'), 'worse');
    assert.equal(byClass(d(dps.children[3]!), 'fm-sr-only')[0]!.textContent, ' worse');
    const cpu = rowByLabel(r, 'CPU used (tf)');
    assert.deepEqual(cellTexts(cpu).slice(0, 3), ['CPU used (tf)', '412.6 / 450', '398 / 450']);
    assert.equal(d(cpu.children[3]!).getAttribute('data-dir'), 'better');
    assert.equal(d(cpu.children[3]!).textContent, '▼ −14.6 (−3.5 %) better');
    const lock = rowByLabel(r, 'Lock range');
    assert.equal(d(lock.children[3]!).getAttribute('data-dir'), 'same'); assert.equal(d(lock.children[3]!).textContent, '0');
    assert.equal(byClass(d(lock.children[3]!), 'fm-sr-only').length, 0);
  });
  test('sections in board order with colspan = columns + 2; first column is the metric', async () => {
    const r = rig(['a', 'b']); await tick();
    const secs = r.root.querySelectorAll('tr.is-sec');
    assert.deepEqual(secs.map((s) => s.textContent), ['Resources', 'Damage', 'Tank', 'Capacitor', 'Navigation', 'Targeting']);
    assert.equal(secs[0]!.children[0]!.getAttribute('colspan'), '4');
    assert.equal(headCells(r)[0]!.textContent, '');
  });
  test('values are the logic\'s: the view adds no numbers of its own', async () => {
    const r = rig(['a', 'b']); await tick();
    const table = buildCompare([1, 2].map((h) => ({ id: String(h), name: '', valid: true, stats: statsFromEvaluation(evalOf(SPECS[h]!)) } as CompareInput)));
    const ehp = table.rows.find((x) => x.key === 'ehp')!;
    assert.equal(d(rowByLabel(r, 'EHP').children[3]!).textContent.startsWith(ehp.delta!.text), true);
  });
  test('Swap makes the second fit the reference', async () => {
    const r = rig(['a', 'b']); await tick();
    byName(r.root, 'Swap', 'button')[0]!.click(); await tick();
    assert.deepEqual(headCells(r).slice(1, 3).map((x) => x.children[0]!.children[0]!.textContent), ['Shield Gila v2', 'Shield Gila v3']);
    assert.equal(d(rowByLabel(r, 'DPS').children[3]!).getAttribute('data-dir'), 'better');
    r.set(['a', 'b', 'c']);
    await tick();
    assert.equal(headCells(r)[1]!.children[0]!.children[0]!.textContent, 'Shield Gila v3');   // a new pick set: the order is the picks' again
  });
  test('Close leaves compare: the tree gets the focus through the app and the pane goes', async () => {
    let closed = 0;
    const r = rig(['a', 'b'], { hooks: { onClose: () => { closed++; } } }); await tick();
    byName(r.root, t('fm.ed.21.act.close'), 'button')[0]!.click();
    assert.equal(closed, 1); assert.deepEqual(r.calls, ['runCommand fm.open']);
    assert.equal(r.root.children.length, 0);
  });
});

describe('three and four columns (CP-4)', () => {
  test('inline changes against the first column, no change under the first, Range last', async () => {
    const r = rig(['a', 'b', 'c']); await tick();
    assert.deepEqual(headCells(r).slice(1).map((x) => x.textContent), ['Shield Gila v3Local draft · All skills V', 'Shield Gila v2Local · All skills V', 'Abyss T4 ElectricalIn game · Vela Nyx · All skills V×Does not fit', 'Rangehighest − lowest']);
    const dps = rowByLabel(r, 'DPS');
    assert.equal(byClass(dps.children[1]!, 'fm-d').length, 0);
    assert.equal(dps.children[2]!.textContent, '498▼ −14 (−2.7 %) worse');
    assert.equal(dps.children[2]!.querySelectorAll('br').length, 1);
    assert.equal(d(dps.children[3]!).getAttribute('data-dir'), 'better');
    assert.equal(d(dps.children[4]!).textContent, '73'); assert.equal(d(dps.children[4]!).getAttribute('data-dir'), 'same');
    assert.equal(dps.children[4]!.classNames().includes('is-delta'), true);
    const align = rowByLabel(r, 'Align time (s)');
    assert.equal(d(align.children[2]!).getAttribute('data-dir'), 'better');   // lower is better
    assert.equal(d(align.children[3]!).getAttribute('data-dir'), 'worse');
  });
  test('a column that does not fit is tagged in its header and tinted all the way down; hardpoint and slot rows carry no verdict', async () => {
    const r = rig(['a', 'b', 'c', 'd']); await tick();
    const th = headCells(r)[3]!;
    assert.equal(th.classNames().includes('is-badcol'), true);
    const tag = byClass(th, 'fm-bdg')[0]!;
    assert.equal(tag.textContent, '×Does not fit'); assert.equal(tag.getAttribute('data-tone'), 'bad');
    assert.equal(headCells(r)[1]!.classNames().includes('is-badcol'), false);
    for (const tr of bodyRows(r)) assert.equal(tr.children[3]!.classNames().includes('is-badcol'), true, tr.children[0]!.textContent);
    assert.equal(r.root.querySelectorAll('thead th').length, 6);
    const hs = rowByLabel(r, 'High slots used');
    assert.equal(hs.children[2]!.textContent, '2 / 20');   // value, then the "0" change
    assert.equal(d(hs.children[2]!).getAttribute('data-dir'), 'same');
  });
  test('slot and hardpoint rows with a difference show the signed change without arrow or colour (spec 18.6: no direction, "–" is the direction word), "0" when equal, and no better or worse', async () => {
    const eng = stubEngine();
    const base = eng.evaluate.bind(eng);
    eng.evaluate = async (fit, skills, opts, p) => { const e = await base(fit, skills, opts, p); if (fit.hullTypeId === 2) e.resources.slots.high = use(3, 3); return e; };
    const r = rig(['a', 'b', 'c'], { engine: eng }); await tick();
    const c = d(rowByLabel(r, 'High slots used').children[2]!);
    assert.equal(c.textContent.startsWith('+1'), true, c.textContent);
    assert.equal(/[▲▼]/.test(c.textContent), false);
    assert.equal(c.getAttribute('data-dir'), 'same');
    assert.equal(byClass(c, 'fm-sr-only').length, 0);
  });
  test('a pick that cannot be loaded is left out; an engine that fails leaves its column empty', async () => {
    const eng = stubEngine(); const base = eng.evaluate.bind(eng);
    eng.evaluate = async (fit, skills, opts, p) => { if (fit.hullTypeId === 2) throw new Error('stopped'); return base(fit, skills, opts, p); };
    const r = rig(['a', 'zzz', 'b', 'c'], { engine: eng }); await tick();
    assert.equal(headCells(r).length, 5);   // metric, a, b, c, range
    assert.equal(rowByLabel(r, 'DPS').children[2]!.textContent, '–');
  });
});

describe('narrow width and the live view', () => {
  test('the table sits in a scroll wrapper a keyboard can reach, with the metric column first', async () => {
    const r = rig(['a', 'b', 'c', 'd']); await tick();
    const w = byClass(r.root, 'fm-cmp-w')[0]!;
    assert.equal(w.getAttribute('tabindex'), '0');
    assert.equal(w.querySelector('table')!.classNames().includes('fm-cmp-t'), true);
  });
  test('picks changing re-render; loading shows busy; fit names are untrusted text', async () => {
    const r = rig(['a']); await tick();
    assert.equal(r.root.querySelector('table'), null);
    r.set(['a', 'b']);
    assert.equal(byClass(r.root, 'fm-ed-pane')[0]!.getAttribute('aria-busy'), 'true');
    await tick();
    assert.equal(r.root.querySelectorAll('thead th').length, 4);
    assert.equal(byClass(r.root, 'fm-ed-pane')[0]!.getAttribute('aria-busy'), null);
  });
  test('names with bidi controls are cleaned', async () => {
    const r = rig(['a', 'b'], { hooks: { loadFit: async (id) => { const x = await loadFit(id); if (x) x.row = { ...x.row, name: 'Bad‮name' }; return x; } } }); await tick();
    assert.equal(r.root.textContent.includes('‮'), false);
  });
  test('destroy unsubscribes and removes the pane', async () => {
    const r = rig(['a', 'b']); await tick();
    r.view.destroy();
    assert.equal(r.listeners.size, 0); assert.equal(r.root.children.length, 0);
  });
});

describe('before and after layout', () => {
  test('changes (out, in) with their slot, then the two-column table with the delta', () => {
    const { doc } = makeDom();
    const table = buildCompare([1, 2].map((h) => ({ id: String(h), name: h === 1 ? 'Shield Gila v3' : 'Shield Gila v3 (changed)', valid: true, stats: statsFromEvaluation(evalOf(SPECS[h]!)) })));
    const section = buildBeforeAfter(asDoc(doc), {
      title: 'Before and after', skillLabel: 'All skills V', before: { title: 'Before · Shield Gila v3', sub: 'Local draft · All skills V' }, after: { title: 'After · Shield Gila v3 (changed)', sub: 'Draft · All skills V' },
      changes: [{ op: 'out', name: 'Large Shield Booster II', slot: 'mid 4' }, { op: 'in', name: 'Large Shield Extender II', slot: 'mid 4' }],
      table, subs: ['Local draft · All skills V', 'Draft · All skills V'],
    }) as unknown as FakeNode;
    assert.equal(section.getAttribute('aria-label'), 'Before and after');
    const head = byClass(section, 'fm-cmp-h')[0]!;
    assert.deepEqual(head.children.map((c) => c.textContent), ['Before and after', '2 changes', compareHeader('All skills V')]);
    assert.deepEqual(byClass(section, 'fm-ba')[0]!.querySelectorAll('h4').map((h) => h.textContent), ['Before · Shield Gila v3', 'After · Shield Gila v3 (changed)']);
    const lis = byClass(section, 'fm-diff')[0]!.querySelectorAll('li');
    assert.deepEqual(lis.map((l) => l.getAttribute('data-op')), ['out', 'in']);
    assert.deepEqual(lis.map((l) => l.textContent), ['Large Shield Booster IImid 4', 'Large Shield Extender IImid 4']);
    assert.equal(section.querySelectorAll('thead th').length, 4);
  });
});

describe('with a real app on the fake engine', () => {
  test('two picked fits give a table whose numbers are the engine\'s', async () => {
    const r = await realRig();
    const EFT = ['[Rifter, X]', 'Gyrostabilizer II', '', '1MN Afterburner II', '', '', '', ''].join('\n');
    const fit = (await r.app.engine().parse(EFT)).fits[0]!.fit;
    const view = mount(asDoc(r.doc), asEl(r.root), r.app, {
      loadFit: async (id) => ({ row: { ...rowOf('a'), id, name: id }, body: { id, name: id, description: '', fit, unresolved: [], comments: [] } as FitBody }),
    });
    r.app.togglePick('one'); r.app.togglePick('two'); await tick();
    assert.equal(r.root.querySelectorAll('thead th').length, 4);
    const ev = await r.app.engine().evaluate(fit, { kind: 'allV' });
    const cpu = bodyRows(r as unknown as Rig).find((x) => x.children[0]!.textContent === 'CPU used (tf)')!;
    assert.equal(cpu.children[1]!.textContent, `${formatNumber(ev.resources.cpu.used)} / ${formatNumber(ev.resources.cpu.capacity)}`);
    assert.equal(d(cpu.children[3]!).textContent, '0');
    view.destroy();
  });
});

describe('gaps suspicion compare-view.ts: a tree row that never equals the stored row', () => {
  test('the column is loaded once, not on every render', async () => {
    const loads: string[] = [];
    const r = rig(['a', 'b'], {
      tree: () => ({ node: (key: string) => ({ row: { ...rowOf(key.slice(4)), hash: 'tree-only' } }) }),
      hooks: { loadFit: async (id) => { loads.push(id); return loadFit(id); } },
    });
    await tick(); await tick();
    r.set(['a', 'b']); await tick(); r.set(['a', 'b']); await tick();
    assert.deepEqual([...loads].sort(), ['a', 'b']);
  });
});

describe('#22 a picked fit that is edited gets a fresh column', () => {
  test('the stored row changes (hash and updatedAt): the column is loaded again; an untouched pick is not', async () => {
    const rows = new Map<string, LibraryRow>([['a', rowOf('a')], ['b', rowOf('b')]]);
    const loads: string[] = [];
    const r = rig(['a', 'b'], {
      tree: () => ({ node: (key: string) => ({ row: rows.get(key.slice(4)) }) }),
      hooks: { loadFit: async (id) => { loads.push(id); const got = await loadFit(id); return got && { ...got, row: rows.get(id)! }; } },
    });
    await tick();
    assert.deepEqual(cellTexts(rowByLabel(r, 'DPS')).slice(0, 3), ['DPS', '512', '498']);
    const before = loads.length;
    SPECS[1] = { ...SPECS[1]!, dps: 600 };                                   // the edit: other numbers, a new hash and updatedAt in the stored row
    try {
      rows.set('a', { ...rowOf('a'), hash: 'a2', updatedAt: '2026-11-04T12:00:00Z' });
      r.set(['a', 'b']); await tick();
      assert.deepEqual(cellTexts(rowByLabel(r, 'DPS')).slice(0, 3), ['DPS', '600', '498'], 'the old column is gone');
      assert.deepEqual(loads.slice(before), ['a'], 'only the edited pick is loaded again');
      r.set(['a', 'b']); await tick();
      assert.deepEqual(loads.slice(before), ['a'], 'no further load while nothing changes');
    } finally { SPECS[1] = { ...SPECS[1]!, dps: 512 }; }
  });
});

describe('Price row (T11.6; board-prices PR-5)', () => {
  const stub = (by: Record<number, import('../../src/logic/prices.js').PriceState>) => {
    const fns = new Set<() => void>();
    return { get: async (fit: EngineFit) => by[fit.hullTypeId] ?? ({ kind: 'off' } as const), onChange: (f: () => void) => { fns.add(f); return () => { fns.delete(f); }; }, fire: () => fns.forEach((f) => f()) };
  };
  const ready = (total: number): import('../../src/logic/prices.js').PriceState => ({ kind: 'ready', total, unpriced: 0, pairs: [] });
  test('two columns: the section, the row, ≈ compact values with the full value as the title, the delta with U+2212', async () => {
    const p = stub({ 1: ready(412_600_000), 2: ready(389_200_000) });
    const r = rig(['a', 'b'], { hooks: { prices: p } }); await tick();
    const sec = r.root.querySelectorAll('tbody tr').filter((x) => x.classNames().includes('is-sec')).map((x) => x.textContent);
    assert.deepEqual(sec.slice(-1), ['Price']);
    const row = rowByLabel(r, 'Price (ISK, estimate)');
    assert.deepEqual(cellTexts(row).slice(1, 3), ['≈ 412.6 M', '≈ 389.2 M']);
    assert.deepEqual([row.children[1]!.getAttribute('title'), row.children[2]!.getAttribute('title')], ['412,600,000 ISK', '389,200,000 ISK']);
    const delta = d(row.children[3]!);
    assert.equal(delta.textContent, '▼ −23.4 M (−5.7 %) better');
    assert.equal(delta.getAttribute('title'), '−23,400,000 ISK');
    assert.equal(delta.getAttribute('data-dir'), 'better');
  });
  test('a column whose price is not available shows the dash and no change', async () => {
    const p = stub({ 1: ready(412_600_000), 2: { kind: 'unavailable' } });
    const r = rig(['a', 'b'], { hooks: { prices: p } }); await tick();
    const row = rowByLabel(r, 'Price (ISK, estimate)');
    assert.deepEqual(cellTexts(row).slice(1, 3), ['≈ 412.6 M', '–']);
    assert.equal(byClass(row, 'fm-d').length, 0);
  });
  test('setting off (every price off) or no prices hook: no Price section, no row', async () => {
    const off = rig(['a', 'b'], { hooks: { prices: stub({}) } }); await tick();
    assert.equal(off.root.querySelectorAll('tbody tr').some((x) => x.textContent === 'Price'), false);
    const none = rig(['a', 'b']); await tick();
    assert.equal(none.root.querySelectorAll('tbody tr').some((x) => x.textContent === 'Price'), false);
  });
  test('the row appears when the prices change (the setting turned on) and goes when they are off again', async () => {
    const by: Record<number, import('../../src/logic/prices.js').PriceState> = {};
    const p = stub(by);
    const r = rig(['a', 'b'], { hooks: { prices: p } }); await tick();
    assert.equal(r.root.querySelectorAll('tbody tr').some((x) => x.textContent === 'Price'), false);
    by[1] = ready(5_000_000); by[2] = ready(7_000_000); p.fire(); await tick();
    assert.equal(rowByLabel(r, 'Price (ISK, estimate)') !== undefined, true);
    delete by[1]; delete by[2]; p.fire(); await tick();
    assert.equal(r.root.querySelectorAll('tbody tr').some((x) => x.textContent === 'Price'), false);
  });
  test('three columns: each change under its value carries the title too', async () => {
    const p = stub({ 1: ready(412_600_000), 2: ready(389_200_000), 3: ready(500_000_000) });
    const r = rig(['a', 'b', 'c'], { hooks: { prices: p } }); await tick();
    const row = rowByLabel(r, 'Price (ISK, estimate)');
    assert.deepEqual(byClass(row.children[2]!, 'fm-d').map((x) => x.getAttribute('title')), ['−23,400,000 ISK']);
    assert.deepEqual(byClass(row.children[3]!, 'fm-d').map((x) => x.getAttribute('title')), ['87,400,000 ISK']);
  });
});
