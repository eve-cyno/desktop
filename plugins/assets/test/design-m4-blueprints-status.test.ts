// The status line of the Blueprints first sync and partial sync (board-m4-blueprints): `blueprints page n of m` and `n not read completely`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, frameByCaption, findAll, shapeOfBoard, shapeOfFake, diffShapes, textsOf, type BNode } from './helpers/boards.js';
import { makeDom, type FakeNode } from './fakes/dom.js';
import { FakeClock } from './fakes/clock.js';
import { createShell } from '../src/view/shell.js';
import { createStatusView } from '../src/view/status.js';
import { statusModel, type StatusInput, type StatusRow } from '../src/logic/statusline.js';

const board = loadBoard('m4-blueprints');
const statusOf = (cap: string): BNode => findAll(frameByCaption(board, cap).root, 'as-status')[0]!;
const at = (hm: string): number => Date.parse(`2026-11-14T${hm}:00Z`);
const NOW = at('14:40');
const six = (bp: (id: number) => Partial<StatusRow> | null = () => null): StatusRow[] => [1, 2, 3, 4, 5, 6].flatMap((id) => {
  const base = { ownerCharId: id, subjectId: id, nextDueAt: at('15:20'), lastOkAt: at('14:20'), lastTryAt: at('14:20'), errorCode: null, errorNote: null };
  const b = bp(id);
  return [{ ...base, kind: 'assets', state: 'ok' } as StatusRow, ...(b ? [{ ...base, kind: 'blueprints', state: 'ok', ...b } as StatusRow] : [])];
});
const names = new Map([[1, 'Aster Quill'], [2, 'Corva Lune'], [3, 'C3'], [4, 'C4'], [5, 'C5'], [6, 'C6']]);
const input = (o: Partial<StatusInput>): StatusInput => ({
  rows: six(), price: { fetchedAt: at('14:28'), nextDueAt: at('15:28'), errorCode: null }, names, now: NOW, basis: 'local', timeZone: 'UTC', staleHours: 6, syncPaused: false,
  cycle: null, running: new Set(), upToDate: null, ...o,
});
function draw(i: StatusInput): FakeNode {
  const { doc } = makeDom();
  const shell = createShell(doc, { clock: new FakeClock(NOW) });
  createStatusView(doc, shell, { onDetails() {} }).update(i);
  return shell.status as FakeNode;
}
const same = (want: BNode, got: FakeNode, what: string): void => {
  assert.deepEqual(diffShapes(shapeOfBoard(want, { ids: false }), shapeOfFake(got, { ids: false })), [], what);
  assert.deepEqual(textsOf(got), textsOf(want), `${what} text`);
};

test('BP-6: the first read of 6 characters, the first one on page 1 of 3', () => {
  const got = draw(input({ cycle: { characters: 6, finished: 0, who: 'Aster Quill', page: 1, pages: 3, data: 'blueprints' } }));
  assert.equal(textsOf(got)[0], 'Syncing 1 of 6 characters · Aster Quill: blueprints page 1 of 3');
  const want = statusOf('BP-6 First');
  assert.equal(textsOf(want)[0], textsOf(got)[0]);
  assert.equal(textsOf(got)[1], textsOf(want)[1]);
});
test('BP-7: the fourth character on page 2 of 3', () => {
  const want = statusOf('BP-7 First');
  const got = draw(input({ cycle: { characters: 6, finished: 3, who: 'Corva Lune', page: 2, pages: 3, data: 'blueprints' } }));
  assert.equal(textsOf(got)[0], textsOf(want)[0]);
});
test('an asset run keeps its own wording', () => {
  assert.equal(textsOf(draw(input({ cycle: { characters: 6, finished: 0, who: 'Aster Quill', page: 1, pages: 3 } })))[0], 'Syncing 1 of 6 characters · Aster Quill: assets page 1 of 3');
});
test('BP-8: two characters not read completely turn the sync line to the warn variant of the board', () => {
  const want = statusOf('BP-8 Partly');
  const rows = six((id) => (id <= 2 ? { state: 'incomplete', errorNote: 'page 2 of 3' } : {}));
  const m = statusModel(input({ rows }));
  assert.equal(m.lines[0]!.tone, 'warn');
  assert.equal(m.lines[0]!.icon, 'alert');
  const got = draw(input({ rows, price: { fetchedAt: at('14:28'), nextDueAt: at('15:28'), errorCode: null } }));
  const g = textsOf(got)[0]!, w = textsOf(want)[0]!;
  assert.equal(g, w);
  same(findAll(want, 'as-sline')[0]!, (got as FakeNode).childNodes[0]!, 'line');
});
test('every blueprint read complete: the plain Synced line', () => {
  assert.equal(statusModel(input({ rows: six(() => ({})) })).lines[0]!.tone, undefined);
});
