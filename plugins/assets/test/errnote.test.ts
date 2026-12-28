// The note kept with a rejected call: scrubbed, capped, and never ending on a preposition the scrub left behind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrubNote } from '../src/logic/errnote.js';

test('scrubNote: ids, URLs and paths go; a preposition left dangling by the scrub goes too', () => {
  assert.equal(scrubNote('invalid ESI path "/characters/90000101/wallet/" at https://esi.evetech.net/x?t=1'), 'invalid ESI path');
  assert.equal(scrubNote('failed to read from /home/bob/x.db'), 'failed to read');
  assert.equal(scrubNote('character 90000101 is not known'), 'character is not known');
  assert.equal(scrubNote('plain words'), 'plain words');
});
