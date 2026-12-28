// The tree, place-name and chip texts live in src/strings.ts; the Worker's tree note and the view's tooltip are one definition.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TREE_TEXT, PLACENAME_TEXT, YOUR_NAME_SUFFIX, CHIP_TEXT } from '../src/strings.js';
import * as tree from '../src/view/tree.js';
import * as placename from '../src/view/placename.js';
import * as chips from '../src/view/chips.js';

test('the texts are in strings.ts, byte for byte', () => {
  assert.equal(TREE_TEXT.noAccessTitle, 'ESI does not tell your characters what this structure is. Name it yourself, or try again later. The number after # is the last four digits of its ID.');
  assert.equal(TREE_TEXT.groupBy, 'Group by:');
  assert.equal(PLACENAME_TEXT.title, 'Name this place');
  assert.equal(PLACENAME_TEXT.yourName, '(your name)');
  assert.equal(YOUR_NAME_SUFFIX, ' (your name)');
  assert.equal(CHIP_TEXT.container('Hangar'), 'Container is Hangar');
});

test('the view files no longer define them', () => {
  assert.equal('TREE_TEXT' in tree, false);
  assert.equal('PLACENAME_TEXT' in placename, false);
  assert.equal('YOUR_NAME_SUFFIX' in placename, false);
  assert.equal('CHIP_TEXT' in chips, false);
});
