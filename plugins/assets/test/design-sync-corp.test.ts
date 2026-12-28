// The dialog's rows (S37, board-sync frame 2.2) for a character's own roles and the corporation reads of its corporation: Roles, Corp assets,
// Divisions, Corp orders, Corp jobs, Corp wallets, in this order, with the state `No role` (a character without the Director role) beside Current and Syncing.
// The board frame omits the Assets, Names and Places rows and the Prices row, so the input holds the board's kinds only and the Prices row is left out of the comparison.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, framesOf, findAll, textsOf } from './helpers/boards.js';
import { makeDom, type FakeNode } from './fakes/dom.js';
import { FakeClock } from './fakes/clock.js';
import { createShell } from '../src/view/shell.js';
import { openSyncDetails } from '../src/view/syncdetails.js';
import { jobKey, type StatusRow, type StatusInput } from '../src/logic/statusline.js';

const sync = loadBoard('sync');
const at = (hm: string): number => Date.parse(`2026-11-02T${hm}:00Z`);
const names = new Map([[1, 'Aster Quill'], [2, 'Sela Marsh']]);
const row = (o: Partial<StatusRow> & Pick<StatusRow, 'ownerCharId' | 'kind'>): StatusRow => ({
  subjectId: o.ownerCharId, state: 'ok', nextDueAt: at('15:10'), lastOkAt: at('14:10'), lastTryAt: at('14:10'), errorCode: null, errorNote: null, ...o,
});
const noRole = (o: Pick<StatusRow, 'ownerCharId' | 'kind'>): StatusRow => row({ ...o, state: 'no_role', lastOkAt: null, nextDueAt: at('15:10') });

const rows: StatusRow[] = [
  row({ ownerCharId: 1, kind: 'orders_history' }),
  row({ ownerCharId: 1, kind: 'contract_items', lastOkAt: at('14:02'), nextDueAt: at('14:17') }),
  row({ ownerCharId: 1, kind: 'roles' }),
  noRole({ ownerCharId: 1, kind: 'corp_assets' }), noRole({ ownerCharId: 1, kind: 'corp_divisions' }),
  row({ ownerCharId: 1, kind: 'corp_orders' }), noRole({ ownerCharId: 1, kind: 'corp_jobs' }), row({ ownerCharId: 1, kind: 'corp_wallets' }),
  row({ ownerCharId: 2, kind: 'orders_history' }), row({ ownerCharId: 2, kind: 'contract_items' }),
  row({ ownerCharId: 2, kind: 'roles', lastOkAt: at('13:55'), nextDueAt: at('14:55') }),
  row({ ownerCharId: 2, kind: 'corp_assets', lastOkAt: at('13:20') }), row({ ownerCharId: 2, kind: 'corp_divisions' }),
];
const running = new Set([jobKey(rows.find((r) => r.ownerCharId === 2 && r.kind === 'corp_assets')!)]);
const input: StatusInput = {
  rows, price: null, names, now: at('14:20'), basis: 'local', timeZone: 'UTC', staleHours: 6, syncPaused: false,
  cycle: { characters: 2, finished: 0, who: null, page: null, pages: null } as never, running, upToDate: null,
};

const trTexts = (tr: { kids?: unknown; childNodes?: unknown } & object, board: boolean): string[] => (board ? textsOf(tr as never) : (tr as FakeNode).textContent === '' ? [] : textsOf(tr as never));

test('S37 frame 2.2: the rows of the corporation kinds, in the board\'s order, with their states, times and the Try again of a No role row', () => {
  const f = framesOf(sync, 'S37')[1]!;
  const board = findAll(f.root, 'as-dlg')[0]!;
  const want = findAll(board, 'as-tbl')[0]!.kids.flatMap((k) => (k.tag === 'tbody' ? k.kids.filter((x) => x.tag === 'tr') : []));
  const { doc } = makeDom();
  const shell = createShell(doc, { clock: new FakeClock(at('14:20')) });
  const d = openSyncDetails(doc, { host: shell.root, before: shell.announcer.region, input, onTryAgain: () => {}, onSyncNow: () => {}, onClose: () => {} });
  const trs = (n: FakeNode, out: FakeNode[] = []): FakeNode[] => { if (n.tagName === 'tr' && n.parentNode?.tagName === 'tbody') out.push(n); for (const c of n.childNodes) trs(c, out); return out; };
  const got = trs(d.root);
  const gotTexts = got.map((tr) => trTexts(tr as never, false));
  const wantTexts = want.map((tr) => trTexts(tr as never, true));
  // Written exception: frame 2.2 draws a Next time for the Contract items rows (`14:17`, `15:10`); the dialog shows none for a kind without a timer, so that one cell is not compared
  for (const t of wantTexts) if (t.includes('Contract items')) t[3] = '–';
  // the dialog ends with the Prices row (the board frame draws none here); the Prices row of a null price is dropped
  assert.deepEqual(gotTexts.slice(0, wantTexts.length), wantTexts);
});
