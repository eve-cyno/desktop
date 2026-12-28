// The Worth view with corporations: the frames Worth of Personal and Worth of Corporation (By owner with a row per corporation) of the corporation board
// (design/board-m3-corp-2026-11-11.html) against the Worth view on the fake DOM. Method of design-worth.test.ts: the view is fed the numbers and texts read back from the frame.
// Exceptions (written, not silent): the frames have no ids and no legend; the panel carries `aria-label` there, so the view's ids and legend are taken off as in design-worth frames 1-3.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, findAll, textsOf, shapeOfBoard, shapeOfFake, diffShapes, type BNode, type Frame } from './helpers/boards.js';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { createWorthView, BY_KEYS, LINE_KEYS, OF_KEYS, type WorthModel, type WorthLegend, type WorthOf } from '../src/view/worth.js';
import { S06, S23, S24 } from '../src/strings.js';
import type { LineKey } from '../src/logic/worth.js';
import type { WorthRow } from '../src/worker/protocol.js';

const board = loadBoard('m3-corp');
const frame = (id: string): Frame => board.frames.find((f) => f.caption.startsWith(`${id} `))!;
const worthOf = (f: Frame): BNode => findAll(f.root, 'as-worth')[0]!;
const rawText = (n: BNode): string => (n.tag === '#text' ? n.text ?? '' : n.kids.map(rawText).join(''));
const kid = (n: BNode, cls: string): BNode | undefined => findAll(n, cls)[0];
const num = (s: string): number => Number(s.replace(/[^\d.]/g, ''));
const UNIT: Record<string, number> = { k: 1e3, M: 1e6, B: 1e9 };
const iskOf = (t: string): number => { const m = /^([\d,.]+)(?: ([kMB]))?/.exec(t.trim())!; return num(m[1]!) * (UNIT[m[2] ?? ''] ?? 1); };
const dash = (n: BNode): boolean => rawText(n).trim() === S06.cell.none;
const LEGEND: WorthLegend = { fresh: S24.fresh('12 min'), stale: S24.stale('07:20', 6), custom: S24.custom('2 Nov 14:20') };

function modelOf(w: BNode): WorthModel {
  const btns = findAll(w, 'as-lines')[0]!.kids.filter((k) => k.tag === 'button');
  const lines = {} as Record<LineKey, number | null>, on = {} as Record<LineKey, boolean>;
  LINE_KEYS.forEach((k, i) => { lines[k] = iskOf(rawText(btns[i]!.kids.find((x) => x.tag === 'b')!)); on[k] = btns[i]!.attrs['aria-pressed'] === 'true'; });
  const tabs = findAll(w, 'as-btab');
  const by = BY_KEYS[Math.max(0, tabs.findIndex((t) => t.attrs['aria-selected'] === 'true'))]!;
  const radios = findAll(w, 'as-wsw')[0]!.kids.find((k) => k.tag === 'div')!.kids.filter((k) => k.tag === 'button');
  const of = OF_KEYS[radios.findIndex((r) => r.attrs['aria-checked'] === 'true')] as WorthOf;
  const big = kid(w, 'as-big')!;
  const totalNode = big.kids.find((k) => k.tag === 'span' && !(k.attrs.class ?? '').includes('as-tag'))!;
  const body = findAll(w, 'as-wtbl')[0]!.kids.find((k) => k.tag === 'tbody')!;
  const rows: WorthRow[] = body.kids.filter((r) => r.tag === 'tr').map((r, i) => {
    const td = r.kids.filter((k) => k.tag === 'td');
    return { key: String(i), name: rawText(td[0]!), value: iskOf(rawText(td[1]!)), share: num(rawText(td[2]!)) / 100, items: dash(td[3]!) ? null : num(rawText(td[3]!)), volume: dash(td[4]!) ? null : num(rawText(td[4]!)) };
  });
  const notes = findAll(w, 'as-note').filter((p) => !p.kids.some((k) => k.tag === 'button')).map(rawText);
  return {
    total: iskOf(rawText(totalNode)), partial: findAll(w, 'as-tag').length > 0, coverage: rawText(kid(w, 'as-cov')!), coverageParts: rawText(kid(w, 'as-cov')!).split(' · ').map((t) => (/without a price$/.test(t) ? { text: t, unpriced: true as const } : { text: t })), lines, on, by, of, rows, notes, customCount: num(rawText(findAll(w, 'as-link').at(-1)!)), legend: LEGEND,
  };
}
function render(m: WorthModel, onOf: (o: WorthOf) => void = () => {}) {
  const { doc } = makeDom();
  const view = createWorthView(doc, { onLine: () => {}, onBy: () => {}, onOf, onCustomPrices: () => {} });
  view.render(m);
  return view;
}
function stripped(v: ReturnType<typeof render>, m: WorthModel): FakeNode {
  const root = v.root as FakeNode;
  root.removeChild(byClass(root, 'as-wleg')[0]!);
  const panel = root.childNodes.find((n) => n.getAttribute('role') === 'tabpanel')!;
  panel.removeAttribute('aria-labelledby');
  panel.setAttribute('aria-label', S23.by[m.by]);
  for (const t of byClass(root, 'as-btab')) t.removeAttribute('aria-controls');
  return root;
}

for (const id of ['M3-3a', 'M3-3b']) {
  test(`${id}: the Worth header with the switch, the table and the notes equal the board`, () => {
    const w = worthOf(frame(id)), m = modelOf(w);
    const v = render(m);
    const root = stripped(v, m);
    assert.deepEqual(diffShapes(shapeOfBoard(w, { ids: false }), shapeOfFake(root, { ids: false })), []);
    assert.deepEqual(textsOf(root), textsOf(w as unknown as FakeNode & BNode));
  });
}

test('M3-3: the switch is a radio group with the aria-label Worth of; only the chosen radio is in the tab order; the radios call onOf; it is gone with no corporation', () => {
  const m = modelOf(worthOf(frame('M3-3b')));
  const got: WorthOf[] = [];
  const v = render(m, (o) => got.push(o));
  const group = byClass(v.root, 'as-wsw')[0]!.childNodes[0]!;
  assert.equal(group.getAttribute('role'), 'radiogroup');
  assert.equal(group.getAttribute('aria-label'), 'Worth of');
  assert.deepEqual(OF_KEYS.map((k) => [v.ofRadios[k].getAttribute('aria-checked'), v.ofRadios[k].getAttribute('tabindex')]), [['false', '-1'], ['true', '0'], ['false', '-1']]);
  v.ofRadios.both.click();
  v.ofRadios.corp.fire('keydown', { key: 'ArrowRight' });
  assert.deepEqual(got.slice(0, 2), ['both', 'both']);
  v.render({ ...m, of: null });
  assert.equal(byClass(v.root, 'as-wsw').length, 0, 'no switch without a corporation');
  v.render({ ...m, of: 'personal' });
  assert.equal(byClass(v.root, 'as-wsw').length, 1);
});
