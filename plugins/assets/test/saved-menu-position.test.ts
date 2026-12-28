import { test } from 'node:test';
import assert from 'node:assert/strict';
import { menuPlace } from '../src/view/savedfilters.js';

// board-ot3-2: the menu is under Load with its right edge on the button's right edge, 320 px wide, inside the content area.
test('menuPlace: right edge on the button, 320 wide, kept inside the content area', () => {
  assert.deepEqual(menuPlace(1267, { left: 137, width: 1143 }), { left: 947, width: 320 }, 'wide: ends where Load ends');
  assert.deepEqual(menuPlace(300, { left: 45, width: 375 }), { left: 53, width: 320 }, 'narrow: not left of the area (the tab rail stays free), 8 px margin');
  assert.deepEqual(menuPlace(410, { left: 45, width: 375 }), { left: 90, width: 320 }, 'narrow, Load near the right edge');
  assert.deepEqual(menuPlace(500, { left: 0, width: 200 }), { left: 8, width: 184 }, 'an area under 336 px: the menu shrinks to it');
});
