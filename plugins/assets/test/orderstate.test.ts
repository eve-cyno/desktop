// Order history states. A final state (expired, cancelled, any other word ESI's history gives) is never reopened.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isFinalState, orderStateLabel } from '../src/logic/orderstate.js';

test('isFinalState: false for open and gone, true for every other state', () => {
  assert.equal(isFinalState('open'), false);
  assert.equal(isFinalState('gone'), false);
  assert.equal(isFinalState('expired'), true);
  assert.equal(isFinalState('cancelled'), true);
  assert.equal(isFinalState('some_new_state'), true);
});

test('orderStateLabel: the five words of U23, an unknown ESI state written out as ref_type is', () => {
  assert.equal(orderStateLabel('open'), 'Open');
  assert.equal(orderStateLabel('expired'), 'Expired');
  assert.equal(orderStateLabel('cancelled'), 'Cancelled');
  assert.equal(orderStateLabel('gone'), 'Closed');
  assert.equal(orderStateLabel('partially_filled'), 'Partially filled');
  assert.equal(orderStateLabel('some_new_state'), 'Some new state');
});
