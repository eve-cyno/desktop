import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialsOf, thumbModel } from '../src/pages/thumbs.js';
import type { CharRow } from '../src/app/characters.js';

const row = (o: Partial<CharRow> = {}): CharRow => ({ id: 1, name: 'Kara Voss', online: true, location: { kind: 'at', systemId: 1 }, systemIdx: 0, drawn: true, ...o });

test('RT-image-only-data-url: a src that does not start with data:image/ is dropped for the initials', () => {
  assert.equal(thumbModel(row({ portrait: 'data:image/png;base64,AA==' }), false, 'Orlane').src, 'data:image/png;base64,AA==');
  for (const bad of ['https://x.example/a.png', 'javascript:alert(1)', 'data:text/html,<b>', '']) {
    const m = thumbModel(row({ portrait: bad }), false, 'Orlane');
    assert.equal(m.src, null, bad);
    assert.equal(m.state, 'fl');
  }
});

test('RT-loading-and-failed-placeholders: ld while unknown, fl after a failure, initials in both, never a broken image', () => {
  const ld = thumbModel(row(), false, 'Orlane'), fl = thumbModel(row({ portrait: null }), false, 'Orlane');
  assert.deepEqual([ld.state, ld.src, ld.initials], ['ld', null, 'KV']);
  assert.deepEqual([fl.state, fl.src, fl.initials], ['fl', null, 'KV']);
});

test('RT-offline-greyed: an offline character is off whatever its image, at its last system, still followable', () => {
  const m = thumbModel(row({ online: false, portrait: 'data:image/png;base64,AA==' }), false, 'Torrin');
  assert.equal(m.state, 'off');
  assert.equal(m.label, 'Kara Voss, offline, last in Torrin. Follow');
});

test('RT-labels: the accessible names follow the board', () => {
  assert.equal(thumbModel(row({ portrait: 'data:image/png;base64,AA==' }), true, 'Orlane').label, 'Kara Voss, in Orlane, followed');
  assert.equal(thumbModel(row({ name: 'Dren Halvor' }), false, 'Jorvan').label, 'Dren Halvor, in Jorvan. Follow');
  assert.equal(thumbModel(row({ online: false }), false, '').label, 'Kara Voss, offline. Follow');
});

test('RT-hover-text-only: a hostile name stays a plain string', () => {
  const m = thumbModel(row({ name: '<img src=x onerror=alert(1)> Bob' }), false, '<b>X</b>');
  assert.ok(m.label.includes('<img src=x onerror=alert(1)> Bob'));
  assert.ok([...m.initials].length <= 2);   // set with textContent by the page
});

test('RT-initials: two letters at most, upper case', () => {
  assert.equal(initialsOf('kara'), 'K');
  assert.equal(initialsOf('Bythlak the second'), 'BT');
  assert.equal(initialsOf('  '), '');
});
