// The frames of design/board-m4-reprocess-2026-11-14.html, frame by frame: the reprocess panel, the yield dialog, and the CSS of the
// board's third <style>. Shapes: tag, classes (board-only `bd-*` dropped), ids, roles and aria values, nesting; then every text run.
// No frame is skipped or loosened: where the board contradicted its own notes it was corrected first, and the port equals it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadBoard, frameByCaption, findAll, shapeOfBoard, shapeOfFake, diffShapes, textsOf, type BNode } from './helpers/boards.js';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { createTree, type TreeClient, type TreePage } from '../src/view/tree.js';
import type { TreeRowOut } from '../src/worker/protocol.js';
import { createReprocessPanel, type MaterialRow, type ReprocessModel } from '../src/view/reprocess.js';
import { openYieldDialog } from '../src/view/yield-dialog.js';
import { DEFAULT_YIELDS, type OrePreset } from '../src/logic/reprocess-presets.js';
import { DEFAULT_PRESET } from '../src/store/reprocess-yield.js';
import { orePresetYield } from '../src/logic/reprocess-presets.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const board = loadBoard('m4-reprocess');
const frame = (cap: string): BNode => frameByCaption(board, cap).root;
const sameShape = (want: BNode, got: FakeNode, what: string): void => assert.deepEqual(diffShapes(shapeOfBoard(want), shapeOfFake(got)), [], what);
const one = (n: BNode, cls: string): BNode => { const r = findAll(n, cls); assert.ok(r.length > 0, cls); return r[0]!; };

// ---- CSS ----------------------------------------------------------------------------------------------------------------------
test('CSS: the rules of the board\'s third <style> ("new for M4 reprocess") are in static/style.css, byte for byte apart from the rules the M4 prices board already gave', async () => {
  const port: any = await import(pathToFileURL(join(root, 'scripts', 'port-css.mjs')).href);
  const third = port.styles(readFileSync(join(root, 'design', 'board-m4-reprocess-2026-11-14.html'), 'utf8'))[2] as string;
  const rules = port.splitRules(third) as Array<{ text: string; prelude: string }>;
  const ported = rules.filter((r) => port.portable(r)), chrome = rules.filter((r) => !port.portable(r));
  assert.deepEqual(chrome.map((r) => r.prelude), [], 'the board has no board-only rule in this style');
  assert.ok(ported.some((r) => r.prelude === '.as-ryp-s') && ported.some((r) => r.prelude === '.as-detail.as-rp'));
  const css = readFileSync(join(root, 'static', 'style.css'), 'utf8');
  const from = css.indexOf('/* board: m4-reprocess');
  assert.ok(from > 0);
  const next = css.indexOf('/* board: ', from + 1); // the motion board follows this one
  const rest = css.slice(from, next < 0 ? undefined : next).split('\n').slice(1).join('\n').trim();
  const mine = ported.filter((r) => !css.slice(0, from).includes(r.text));
  assert.equal(rest, mine.map((r) => r.text).join('\n'), 'the section is exactly the new ported rules, in order');
  assert.equal(mine.length, 16, 'the four .as-prefs/.as-pref rules were copied from the prices board: 16 new rules (15 and the Tree bar rule of S53-2)');
});

// ---- the panel ----------------------------------------------------------------------------------------------------------------
const ROW = (name: string, quantity: number, state: MaterialRow['state'], value: number, tip: string | null = null): MaterialRow => ({ name, quantity, state, unit: value / quantity, value, tip });
const Y: ReprocessModel['yields'] = { ore: 90.5758, gas: 95, other: 55, tax: 0 };
const base = (o: Partial<ReprocessModel>): ReprocessModel => ({
  subtitle: '3 selected items', materials: [], materialsValue: 0, itemsValue: 0, noMaterials: [], belowBatch: [], yields: Y, bestCase: false, ...o,
});
function rig(model: ReprocessModel, narrow = false) {
  const { doc } = makeDom();
  const body = doc.createElement('div');
  const panel = createReprocessPanel(doc, { body, narrow });
  panel.open(model);
  const aside = byClass(body, 'as-detail')[0]!;
  return { doc, body, panel, aside };
}
/** The wide frames of the board have no Back (the shell hides it by CSS in a wide window); the view always draws it. */
const noBack = (aside: FakeNode): FakeNode => { const head = aside.childNodes[0]!; head.removeChild(head.childNodes[0]!); return aside; };

/** The text runs of a node, every cell included (the Unit price cells too: below 1,000 ISK the figure keeps up to two decimals, `4.08`). */
function runs(n: BNode | FakeNode): string[] {
  const out: string[] = [];
  const isB = (x: any): x is BNode => 'kids' in x;
  const walk = (x: BNode | FakeNode): void => {
    if (isB(x)) {
      if (x.tag === '#text') { out.push(x.text ?? ''); return; }
      x.kids.forEach(walk);
    } else {
      if (x.nodeType === 3) { out.push(x.data); return; }
      x.childNodes.forEach(walk);
    }
  };
  walk(n);
  return out.filter((t) => t.trim() !== '');
}
const sameRuns = (want: BNode, got: FakeNode, what: string): void => assert.deepEqual(runs(got), runs(want), what);

/**
 * The board's frame against the view's panel. The board draws its sample rows only loosely sorted by value and the view sorts them (largest first, no value last), so the
 * board's rows are put in the view's order first (a copy: the cached board stays as it is).
 */
function cmp(want: BNode, got: FakeNode, what: string): void {
  const w: BNode = structuredClone(want);
  const tbody = findAll(w, 'as-tbl')[0]?.kids.find((k) => k.tag === 'tbody');
  if (tbody) {
    const order = byClass(got, 'as-tbl')[0]!.childNodes[1]!.childNodes.map((tr) => tr.childNodes[0]!.textContent);
    const trs = tbody.kids.filter((k) => k.tag === 'tr');
    tbody.kids = order.map((n) => trs.find((tr) => textsOf(tr.kids[0]!).join('') === n)!);
    assert.ok(tbody.kids.every(Boolean), `${what}: a row of the view is not on the board`);
  }
  sameShape(w, got, `${what}: shape`);
  sameRuns(w, got, `${what}: text`);
}

/** The sample unit prices of the board (its figures are not value / quantity: 4.08, 15.9, ~98, ~160, ~2.2 k, ~212). */
const UNIT: Record<string, number> = { Tritanium: 4.08, Pyerite: 15.9, Mexallon: 98, Isogen: 160, Zydrine: 2240, 'Fullerite-C50': 212 };
const R = (name: string, quantity: number, state: MaterialRow['state'], value: number): MaterialRow => ({ ...ROW(name, quantity, state, value), unit: Number.isNaN(value) ? Number.NaN : UNIT[name]! });
const mats1 = [R('Tritanium', 442_860, 'fresh', 1_800_000), R('Pyerite', 1_540, 'fresh', 24_500), R('Mexallon', 352, 'stale', 34_500), R('Isogen', 88, 'missing', NaN), R('Fullerite-C50', 2_850, 'estimated', 604_200)];
const mats2 = [R('Tritanium', 9_120_400, 'fresh', 37_200_000), R('Pyerite', 1_204_300, 'fresh', 19_100_000), R('Mexallon', 208_640, 'estimated', 20_400_000), R('Isogen', 41_220, 'estimated', 6_600_000), R('Zydrine', 3_180, 'estimated', 7_100_000), R('Fullerite-C50', 18_400, 'estimated', 3_900_000)];
const mats3 = (): MaterialRow[] => [R('Tritanium', 442_860, 'fresh', 1_800_000), R('Pyerite', 1_540, 'fresh', 24_500), R('Mexallon', 352, 'stale', 34_500)];

test('S53-1: three selected items, ESI basis: the table, the two bold figures, the coverage line, the yield line with Best-case defaults', () => {
  const { aside } = rig(base({ materials: mats1, materialsValue: 2_500_000, itemsValue: 3_700_000, bestCase: true }));
  cmp(one(frame('S53-1'), 'as-detail'), noBack(aside), 'S53-1');
  const cells = byClass(aside, 'as-v').map((v) => `${v.getAttribute('data-ps')}|${v.textContent}`);
  assert.ok(cells.includes('est|~604.2 kest.') && cells.includes('stale|34.5 kstale') && cells.includes('missing|–'), cells.join(' '));
  assert.deepEqual(byClass(aside, 'as-tbl')[0]!.childNodes[1]!.childNodes.map((tr) => tr.childNodes[0]!.textContent), ['Tritanium', 'Fullerite-C50', 'Mexallon', 'Pyerite', 'Isogen'], 'largest value first, no value last');
});

test('S53-2: a Tree node under a hub basis: the subtitle, estimated materials, the coverage line', () => {
  const { aside } = rig(base({ subtitle: 'Kessra IV - Moon 3 - Sample Logistics Depot · everything inside, 1,283 items', materials: mats2, materialsValue: 94_400_000, itemsValue: 3_000_000_000, bestCase: true }));
  cmp(one(frame('S53-2'), 'as-detail'), noBack(aside), 'S53-2');
});

/** The Tree part of the reprocess frame: the view bar with `Reprocess…` in `span.as-vb-r`, the treegrid with the selected node (`aria-selected="true"`), every attribute and text. */
test('S53-2 Tree part: the bar with Reprocess… and the treegrid with the selected place node', async () => {
  const f = frame('S53-2');
  const bbar = findAll(f, 'as-viewbar')[0]!, bgrid = findAll(f, 'as-tree')[0]!;
  const brows = findAll(bgrid, 'as-row');
  assert.equal(brows.length, 6);
  const text = (n: BNode): string => (n.tag === '#text' ? (n.text ?? '') : n.kids.map(text).join(''));
  const rows: TreeRowOut[] = brows.map((r, i) => {
    const name = one(r, 'as-tname'), meta = one(r, 'as-tmeta');
    return {
      key: `p:${i + 1}`, level: Number(r.attrs['aria-level']), setSize: Number(r.attrs['aria-setsize']), posInSet: Number(r.attrs['aria-posinset']),
      folder: r.attrs['data-folder'] === '1', open: r.attrs['aria-expanded'] === 'true', label: text(name), meta: text(meta), title: '',
    };
  });
  const selectedAt = brows.findIndex((r) => r.attrs['aria-selected'] === 'true');
  assert.equal(selectedAt, 2, 'the board selects the third row, the place node');
  const { doc } = makeDom();
  const page: TreePage = { start: 0, total: 6, rows };
  const client: TreeClient = { setMode: async () => undefined, toggle: async () => undefined, expandAll: async () => undefined, collapseAll: async () => undefined, window: async () => page };
  let pressed: [string, string] | null = null;
  const view = createTree(doc, { client, viewportRows: 6, onReprocess: (k, l) => { pressed = [k, l]; } });
  await view.load();
  await view.settled();
  for (let i = 0; i < selectedAt; i++) { view.grid.fire('keydown', { key: 'ArrowDown' }); await view.settled(); }
  view.setCount(1284); // the page always sets the count (list-page.ts); the board draws it at the right end of the bar with Reprocess… right after it
  const FULL = { attrNames: /^(role|aria-.+|data-folder|disabled)$/ };
  assert.deepEqual(view.bar.childNodes.slice(-2).map((c) => c.getAttribute('class')), ['as-count', 'as-vb-r'], 'the count, then Reprocess…, at the end of the bar');
  assert.deepEqual(diffShapes(shapeOfBoard(bbar, FULL), shapeOfFake(view.bar, FULL)), [], 'the view bar');
  assert.deepEqual(textsOf(view.bar), textsOf(bbar));
  const dropRact = (s: ReturnType<typeof shapeOfFake>): ReturnType<typeof shapeOfFake> => ({ ...s, kids: s.kids.filter((k) => !k.cls.includes('as-ract')).map(dropRact) });
  const mine = shapeOfFake(view.grid, FULL), vp = mine.kids[0]!;
  assert.deepEqual(diffShapes(shapeOfBoard(bgrid, FULL), { ...mine, kids: [{ ...vp, kids: vp.kids.map(dropRact) }] }), [], 'the treegrid (the board draws no row actions here: the view builds them on every folder row, the CSS shows them on the focused row)');
  assert.deepEqual(byClass(view.grid, 'as-row').map((r) => r.getAttribute('aria-selected')), brows.map((r) => r.attrs['aria-selected']));
  const btn = byClass(view.bar, 'as-vb-r')[0]!.childNodes[0]!;
  assert.equal(btn.hasAttribute('disabled'), false);
  btn.click();
  assert.deepEqual(pressed, ['p:3', 'Kessra IV - Moon 3 - Sample Logistics Depot']);
});

const noMat = [{ name: 'Tritanium', isMaterial: true }, { name: 'Commemorative Plaque', isMaterial: false }];
const below = [{ name: 'Scordite', quantity: 60, portion: 100 }];
const mixed = (o: Partial<ReprocessModel> = {}): ReprocessModel => base({ subtitle: '5 selected items', materials: mats3(), materialsValue: 1_900_000, itemsValue: 3_100_000, noMaterials: noMat, belowBatch: below, ...o });

test('S53-3: mixed selection, both lines closed', () => {
  const { aside } = rig(mixed());
  cmp(one(frame('S53-3'), 'as-detail'), noBack(aside), 'S53-3');
});

test('S53-4: below-one-batch list open', () => {
  const { aside, body } = rig(mixed());
  const btns = byClass(aside, 'as-link');
  assert.equal(btns[1]!.textContent, 'Show which');
  btns[1]!.click();
  cmp(one(frame('S53-4'), 'as-detail'), noBack(byClass(body, 'as-detail')[0]!), 'S53-4');
});

test('S53-5: cannot-be-reprocessed list open; a mineral says `Has no materials: it is a material itself`, any other type `Has no materials`', () => {
  const { aside, body } = rig(mixed());
  byClass(aside, 'as-link')[0]!.click();
  const open = byClass(body, 'as-detail')[0]!;
  assert.deepEqual(byClass(open, 'as-dl')[0]!.childNodes.map((c) => c.textContent), ['Tritanium', 'Has no materials: it is a material itself', 'Commemorative Plaque', 'Has no materials']);
  cmp(one(frame('S53-5'), 'as-detail'), noBack(open), 'S53-5');
});

test('S53-6: nothing reprocessable: the empty block, the counts stay, no table and no totals', () => {
  const { aside } = rig(base({ noMaterials: noMat, belowBatch: below }));
  cmp(one(frame('S53-6'), 'as-detail'), noBack(aside), 'S53-6');
});

test('S53-7: the narrow sheet has Back first and the same body (the Unit price column goes by CSS: data-n), coverage line included', () => {
  const m = base({ materials: mats3().map((r) => ({ ...r })), materialsValue: 1_900_000, itemsValue: 3_700_000 });
  const { aside } = rig(m, true);
  cmp(one(frame('S53-7'), 'as-detail'), aside, 'S53-7');
  assert.equal(byClass(aside, 'as-back')[0]!.textContent, 'Back');
  assert.equal(byClass(aside, 'as-tbl')[0]!.childNodes[0]!.childNodes[0]!.childNodes.filter((th) => th.hasAttribute('data-n')).length, 1);
});

// ---- the yield dialog ---------------------------------------------------------------------------------------------------------
function dlg(initial: { yields: ReprocessModel['yields']; preset: OrePreset | null }) {
  const { doc, root: host } = makeDom();
  const saved: unknown[] = [];
  const d = openYieldDialog(doc, { host, initial, onSave: (v) => saved.push(v) });
  return { doc, host, d, scrim: d.root as FakeNode, saved };
}
const field = (n: FakeNode, id: string): FakeNode => byClass(n, 'as-input').find((i) => i.getAttribute('id') === id)!;
const DEF = { yields: { ...DEFAULT_YIELDS }, preset: DEFAULT_PRESET };
const dialogOf = (f: BNode): BNode => one(f, 'as-scrim');
const fieldVals = (n: FakeNode | BNode): string[] => (('kids' in n) ? findAll(n, 'as-input').map((i) => i.attrs.value!) : byClass(n, 'as-input').map((i) => i.value));

test('S54-1: defaults: the four steps, the four fields, the defaults note, the footer', () => {
  const f = frame('S54-1');
  const { scrim } = dlg(DEF);
  sameShape(dialogOf(f), scrim, 'S54-1 shape');
  assert.deepEqual(runs(scrim), runs(dialogOf(f)));
  assert.deepEqual(fieldVals(scrim), ['90.6', '95.0', '55.0', '0']);
});

test('S54-2: the Place menu open: four items, Null-sec structure checked', () => {
  const { scrim } = dlg(DEF);
  byClass(scrim, 'as-btn').find((b) => b.textContent === 'Null-sec structure')!.click();
  sameShape(dialogOf(frame('S54-2')), scrim, 'S54-2 shape');
  assert.deepEqual(runs(scrim), runs(dialogOf(frame('S54-2'))));
});

test('S54-3: a high-sec Athanor, T1 rig, no implant (72.4) with the Rig menu open', () => {
  const p: OrePreset = { place: 'high', structure: 'athanor', rig: 't1', implant: 0 };
  const { scrim } = dlg({ yields: { ...DEFAULT_YIELDS, ore: orePresetYield(p) }, preset: p });
  byClass(scrim, 'as-btn').find((b) => b.textContent === 'T1')!.click();
  sameShape(dialogOf(frame('S54-3')), scrim, 'S54-3 shape');
  assert.deepEqual(runs(scrim), runs(dialogOf(frame('S54-3'))));
  assert.equal(fieldVals(scrim)[0], '72.4');
});

test('S54-4: an NPC station: no Structure and Rig step, the Implant step stays (69.6), tax typed by hand (5.0)', () => {
  const p: OrePreset = { place: 'npc', implant: 0 };
  const { scrim } = dlg({ yields: { ...DEFAULT_YIELDS, ore: orePresetYield(p), tax: 5 }, preset: p });
  sameShape(dialogOf(frame('S54-4')), scrim, 'S54-4 shape');
  assert.deepEqual(runs(scrim), runs(dialogOf(frame('S54-4'))));
  assert.deepEqual(fieldVals(scrim), ['69.6', '95.0', '55.0', '5.0']);
});

test('S54-5: Save with `88x` and `105`: aria-invalid and the error under each, focus on the first, the picker reads Custom (the whole dialog is the frame)', () => {
  const { scrim, doc, saved } = dlg(DEF);
  for (const [id, v] of [['ry-o', '88x'], ['ry-e2', '105']] as const) { const i = field(scrim, id); i.value = v; i.fire('input'); }
  byClass(scrim, 'as-btn').find((b) => b.textContent === 'Save')!.click();
  assert.equal(saved.length, 0);
  sameShape(dialogOf(frame('S54-5')), scrim, 'S54-5 shape');
  assert.deepEqual(runs(scrim), runs(dialogOf(frame('S54-5'))));
  assert.equal(byClass(scrim, 'as-err').length, 2);
  assert.equal(field(scrim, 'ry-tx').getAttribute('aria-invalid'), null);
  assert.equal(doc.activeElement, field(scrim, 'ry-o'));
  assert.deepEqual(fieldVals(scrim), ['88x', '95.0', '105', '0']);
});

test('S54-6: the narrow frame has the same markup as the defaults', () => {
  const { scrim } = dlg(DEF);
  sameShape(dialogOf(frame('S54-6')), scrim, 'S54-6 shape');
  assert.deepEqual(runs(scrim), runs(dialogOf(frame('S54-6'))));
});

test('S54-8: typing in the ore field (91.0): the picker reads Custom and the steps after it are hidden', () => {
  const { scrim } = dlg(DEF);
  const o = field(scrim, 'ry-o'); o.value = '91.0'; o.fire('input');
  sameShape(dialogOf(frame('S54-8')), scrim, 'S54-8 shape');
  assert.deepEqual(runs(scrim), runs(dialogOf(frame('S54-8'))));
  assert.equal(byClass(scrim, 'as-ryp-s')[0]!.childNodes.length, 1);
});

test('S54-7: in context, the dialog over the panel is the same dialog', () => {
  const f = frame('S54-7');
  const d = dialogOf(f);
  assert.deepEqual(runs(d).slice(0, 4), ['Reprocessing yield', 'Your yield depends on skills, implants and where you reprocess. Enter what the game shows in the reprocessing window.', 'Where you reprocess', 'Place']);
  const { scrim } = dlg(DEF);
  sameShape(d, scrim, 'S54-7 shape');
  assert.deepEqual(runs(scrim), runs(d));
});
