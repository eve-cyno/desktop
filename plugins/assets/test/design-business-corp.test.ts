// The Wallet balances (board-m3-corp) with the divisions of two corporations on the fake DOM against the frame: the header `Owner`, the
// characters first, then Corp: <name> · <division> in corporation and division order, the All total. The wallet view is fed the lines read back from the frame.
// Exceptions (written, not silent): the board draws the times as text in the local basis; the test runs the UTC basis (`<time>` elements and the `(UTC)` header), so the Updated cells and
// header are not compared; every other text, every title and the table structure are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, findAll, textsOf, type BNode } from './helpers/boards.js';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { createWalletView, type BalanceLine } from '../src/view/wallet.js';

const board = loadBoard('m3-corp');
const side = (): BNode => findAll(board.frames.find((f) => f.caption.startsWith('M3-5 '))!.root, 'as-side')[0]!;
const trs = (t: BNode, part: string): BNode[] => (findAll(t, 'as-tbl')[0]!.kids.find((k) => k.tag === part)?.kids ?? []).filter((k) => k.tag === 'tr');
const rawText = (n: BNode): string => (n.tag === '#text' ? n.text ?? '' : n.kids.map(rawText).join(''));
const money = (t: string): number => Number(t.replace(/[^\d]/g, ''));

function linesOf(): BalanceLine[] {
  const corpRank = new Map<string, number>(), division = new Map<string, number>();
  return trs(side(), 'tbody').map((tr): BalanceLine => {
    const [c0, c1] = tr.kids.filter((k) => k.tag === 'td') as [BNode, BNode];
    const owner = rawText(c0);
    const m = /^(Corp: .+?) · /.exec(owner);
    const line: BalanceLine = { owner, balance: money(c1.attrs.title ?? ''), asOf: Date.UTC(2026, 10, 2, 14, 16), ownerSince: null };
    if (m) {
      if (!corpRank.has(m[1]!)) corpRank.set(m[1]!, corpRank.size);
      division.set(m[1]!, (division.get(m[1]!) ?? 0) + 1);
      line.corp = { rank: corpRank.get(m[1]!)!, division: division.get(m[1]!)! };
    }
    return line;
  });
}

test('M3-5: the balances table (header Owner, characters, corporation divisions in order, All) equals the board', () => {
  const { doc } = makeDom();
  const main = doc.createElement('div');
  const view = createWalletView(doc, main);
  view.setTab('journal');
  // the board lists Corp: Old Venture Ltd after Corp: Sample Holdings: reversed input checks the order is the view's, not the input's
  view.render({ balances: [...linesOf()].reverse(), corpHeader: true, journal: [], transactions: [], since: null, time: { basis: 'utc', now: Date.UTC(2026, 10, 2, 15), timeZone: 'UTC' } });
  const mine = byClass(main as FakeNode, 'as-side')[0]!;
  const want = side();
  const cut = (xs: string[]): string[] => xs.filter((t) => !/^\d\d?:\d\d$|^\d\d? \w{3} \d\d?:\d\d$|^Updated/.test(t));
  assert.deepEqual(cut(textsOf(mine)), cut(textsOf(want as never)));
  const titles = (n: FakeNode): string[] => { const o: string[] = []; const go = (x: FakeNode): void => { if (x.tagName === 'td' && x.getAttribute('title')) o.push(x.getAttribute('title')!); x.childNodes.forEach(go); }; go(n); return o; };
  const btitles: string[] = []; const go = (x: BNode): void => { if (x.tag === 'td' && x.attrs.title) btitles.push(x.attrs.title); x.kids.forEach(go); }; go(want);
  assert.deepEqual(titles(mine), btitles);
  const heads = byClass(mine, 'as-tbl')[0]!.childNodes[0]!.childNodes[0]!.childNodes.map((h) => h.textContent);
  assert.equal(heads[0], 'Owner');
  // without a corporation in scope the first header is Character again
  view.render({ balances: linesOf().filter((l) => l.corp === undefined), journal: [], transactions: [], since: null, time: { basis: 'utc', now: Date.UTC(2026, 10, 2, 15), timeZone: 'UTC' } });
  assert.equal(byClass(main as FakeNode, 'as-tbl')[0]!.childNodes[0]!.childNodes[0]!.childNodes[0]!.textContent, 'Character');
});
