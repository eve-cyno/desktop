// Node-only self-test of the rail fit and the tile reorder rules: node dist/selftest-homefit.js. The page measures the slots; the window is driven by `--test=ui-home`.
import { railFit } from './rail-fit.gen';
import { mainModeFor } from './widthmode.gen';
import { dropIndex, dropIndexList, moveBy, moveTo, ordinal } from './reorder.gen';
import { selftest } from './selfcheck';

const suite = selftest('homefit');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const j = (v: unknown) => JSON.stringify(v);

check('RF-fit: everything fits', j(railFit(7, 7)) === j({ shown: 7, more: 0 }), j(railFit(7, 7)));
check('RF-fit: twelve in seven slots show six and More holds six', j(railFit(12, 7)) === j({ shown: 6, more: 6 }), j(railFit(12, 7)));
check('RF-fit: no plugins', j(railFit(0, 7)) === j({ shown: 0, more: 0 }), j(railFit(0, 7)));
check('RF-fit: one slot is the More item alone', j(railFit(5, 1)) === j({ shown: 0, more: 5 }), j(railFit(5, 1)));
check('RF-fit: fewer plugins than slots', j(railFit(3, 7)) === j({ shown: 3, more: 0 }), j(railFit(3, 7)));
check('RF-fit: one over the slots', j(railFit(8, 7)) === j({ shown: 6, more: 2 }), j(railFit(8, 7)));
check('RF-fit: no slot at all (a tiny window) puts everything in More', j(railFit(4, 0)) === j({ shown: 0, more: 4 }) && j(railFit(4, -3)) === j({ shown: 0, more: 4 }));
check('RF-fit: shown + more is the count', [0, 1, 6, 7, 8, 30].every(n => [0, 1, 2, 7, 9].every(s => { const r = railFit(n, s); return r.shown + r.more === n && r.shown >= 0 && r.more >= 0; })));
check('RF-fit: a fractional or NaN slot count does not break the sum', (() => { const a = railFit(5, 2.6), b = railFit(5, NaN); return a.shown + a.more === 5 && b.shown + b.more === 5; })());

// ---- RO: the tile reorder rules. Seven plugin tiles in 3 columns (tiles are numbered from 1 in the words, indexes from 0 in the code), 100x80 with a 14 px gap.
const grid = Array.from({ length: 7 }, (_, i) => ({ left: (i % 3) * 114, top: Math.floor(i / 3) * 94, width: 100, height: 80 }));
const drop = (x: number, y: number, from: number) => j(dropIndex(grid, x, y, from));
// the gap before tile 4 (the first of row 2), pointed at from its left: tile 4 (index 3) draws the line; tile 6 (index 5) is dragged, so the index is the gap itself
check('RO-drop-index: left of tile 4 gives index 3, the mark on tile 4', drop(-6, 130, 5) === j({ index: 3, mark: 3, right: false }), drop(-6, 130, 5));
check('RO-drop-index: right of the last tile of row 1 gives the mark on tile 3 with right', drop(340, 40, 5) === j({ index: 3, mark: 2, right: true }), drop(340, 40, 5));
check('RO-drop-index: a point over Add plugin (after the seventh tile, below row 3) gives index 6', drop(130, 200, 0) === j({ index: 6, mark: 6, right: true }) && drop(134, 190, 6) === j({ index: 6, mark: 6, right: true }), drop(130, 200, 0));
check('RO-drop-index: the gap between two tiles of a row', drop(107, 40, 5) === j({ index: 1, mark: 1, right: false }) && drop(107, 40, 0) === j({ index: 0, mark: 1, right: false }), drop(107, 40, 0));
check('RO-drop-index: a point left of the first tile and above everything', drop(-20, -20, 4) === j({ index: 0, mark: 0, right: false }));
check('RO-drop-index: the tile\'s own place gives its own index', drop(2, 40, 0) === j({ index: 0, mark: 0, right: false }) && drop(60, 40, 0) === j({ index: 0, mark: 1, right: false }));
// six tiles in 3 columns: "Add plugin" sits alone in column 1 of row 3; a point below the last row, left or right, drops last
const six = grid.slice(0, 6);
check('RO-drop-index: six tiles, a point at Add plugin\'s place (row 3, column 1) gives the last place', j(dropIndex(six, 40, 200, 1)) === j({ index: 5, mark: 5, right: true }) && j(dropIndex(six, 300, 200, 1)) === j({ index: 5, mark: 5, right: true }), j(dropIndex(six, 40, 200, 1)));
check('RO-drop-index: inside the last row the x still picks the gap', j(dropIndex(six, 130, 140, 0)) === j({ index: 3, mark: 4, right: false }), j(dropIndex(six, 130, 140, 0)));
check('RO-drop-index: no tiles', j(dropIndex([], 5, 5, 0)) === j({ index: 0, mark: -1, right: false }));
check('RO-drop-index: from out of range or NaN is clamped', typeof dropIndex(grid, 10, 10, 99).index === 'number' && typeof dropIndex(grid, 10, 10, NaN).index === 'number');
check('RO-ordinal', [[1, '1st'], [2, '2nd'], [3, '3rd'], [4, '4th'], [11, '11th'], [12, '12th'], [13, '13th'], [21, '21st'], [22, '22nd'], [23, '23rd'], [101, '101st'], [111, '111th']].every(([n, s]) => ordinal(n as number) === s),
  j([1, 2, 3, 4, 11, 12, 13, 21, 22].map(ordinal)));
const ids = ['a', 'b', 'c'];
check('RO-move-by: the first element by -1 and the last by +1 give null', moveBy(ids, 'a', -1) === null && moveBy(ids, 'c', 1) === null);
check('RO-move-by: a move swaps with the neighbour and leaves the input alone', j(moveBy(ids, 'a', 1)) === j(['b', 'a', 'c']) && j(moveBy(ids, 'c', -1)) === j(['a', 'c', 'b']) && j(ids) === j(['a', 'b', 'c']));
check('RO-move-by: an unknown id gives null', moveBy(ids, 'z', 1) === null);
check('RO-move-by: numbers (character ids) move as strings do', j(moveBy([11, 12, 13], 12, 1)) === j([11, 13, 12]) && moveBy([11, 12], 11, -1) === null);

// ---- ROL: the character row reorder rules. Five rows of 38 px from the top, one column; the dragged row's slot is in the list.
const rows = Array.from({ length: 5 }, (_, i) => ({ left: 0, top: i * 38, width: 900, height: 38 }));
const dropL = (y: number, from: number) => j(dropIndexList(rows, y, from));
check('ROL-drop: the upper half of row 1 is the gap before it', dropL(10, 2) === j({ index: 0, mark: 0, right: false }), dropL(10, 2));
check('ROL-drop: the lower half of row 1 is the gap after it', dropL(30, 2) === j({ index: 1, mark: 1, right: false }), dropL(30, 2));
check('ROL-drop: dragging row 1 down to the gap before row 5 gives index 3 (the list without it), the line on row 5', dropL(160, 0) === j({ index: 3, mark: 4, right: false }), dropL(160, 0));
check('ROL-drop: below the last row is the end: the last row draws the line under it', dropL(500, 0) === j({ index: 4, mark: 4, right: true }) && dropL(180, 4) === j({ index: 4, mark: 4, right: true }), dropL(500, 0));
check('ROL-drop: above the first row stays at the start', dropL(-80, 3) === j({ index: 0, mark: 0, right: false }));
check('ROL-drop: its own place gives its own index', dropL(50, 1) === j({ index: 1, mark: 1, right: false }) && dropL(70, 1) === j({ index: 1, mark: 2, right: false }), `${dropL(50, 1)} ${dropL(70, 1)}`);
check('ROL-drop: no rows', j(dropIndexList([], 5, 0)) === j({ index: 0, mark: -1, right: false }));
check('ROL-drop: from out of range or NaN is clamped', dropIndexList(rows, 10, 99).index === 0 && dropIndexList(rows, 500, NaN).index === 4);
check('ROL-move-to: to the end, to the start, clamped', j(moveTo([1, 2, 3, 4], 1, 3)) === j([2, 3, 4, 1]) && j(moveTo([1, 2, 3, 4], 4, 0)) === j([4, 1, 2, 3]) && j(moveTo([1, 2, 3, 4], 2, 99)) === j([1, 3, 4, 2]));
check('ROL-move-to: the same place or an unknown id gives null, the input is left alone', (() => { const a = [1, 2, 3]; return moveTo(a, 2, 1) === null && moveTo(a, 9, 0) === null && moveTo(a, 1, NaN) === null && j(a) === j([1, 2, 3]); })());

// RL-mode: the main area's mode. Rail closed it is the window's mode; open, the mode of the width less the 148 px the rail took.
check('RL-mode: closed, the window\'s mode, whatever the width', mainModeFor('g4', false, 900) === 'g4' && mainModeFor('narrow', false, 1900) === 'narrow');
check('RL-mode: open, 1347 is narrow and 1348 g3', mainModeFor('g3', true, 1347) === 'narrow' && mainModeFor('g3', true, 1348) === 'g3');
check('RL-mode: open, 1747 is g3 and 1748 g4', mainModeFor('g4', true, 1747) === 'g3' && mainModeFor('g4', true, 1748) === 'g4');

suite.end();
process.exit();
