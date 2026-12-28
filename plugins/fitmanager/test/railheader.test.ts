// The rail header: "Cannot fly" when the only violations are missing skills, "Does not fit" for any slot or resource violation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { railHeader } from '../src/logic/violations.js';
import type { Violation } from '../src/engine/types.js';

const v = (code: Violation['code'], severity: Violation['severity'] = 'hard'): Violation => ({ code, severity }) as Violation;

test('only skill violations: Cannot fly', () => assert.equal(railHeader([v('skill'), v('skill')]), 'Cannot fly'));
test('a resource, slot or other violation: Does not fit, skills or not', () => {
  assert.equal(railHeader([v('pg')]), 'Does not fit');
  assert.equal(railHeader([v('skill'), v('slots')]), 'Does not fit');
  assert.equal(railHeader([v('droneBay'), v('skill')]), 'Does not fit');
});
