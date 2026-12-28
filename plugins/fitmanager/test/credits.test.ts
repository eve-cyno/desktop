// The creator-support note texts, byte for byte, and the pieces that use them.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { EngineFit } from '../src/engine/types.js';
import { t } from '../src/logic/strings.js';
import { SUPPORT_ACTION, SUPPORT_URL, sourceLabel, supportNote } from '../src/logic/sources.js';
import { attributionLine } from '../src/logic/export.js';

const fit: EngineFit = { hullTypeId: 910001, modules: [], drones: [], cargo: [], implants: [] };

describe('creator-support note texts', () => {
  test('the EVE Workbench sentence is the owner\'s, byte for byte', () => {
    const n = supportNote('workbench');
    assert.equal(`${t(n.lead)} ${SUPPORT_URL} · ${t(n.tail)}`,
      'EVE Workbench shares its fit library for free. Support it: https://eveworkbench.com/support-us · EVE-Cyno is not affiliated with EVE Workbench.');
  });
  test('the Abyss Tracker sentence is the owner\'s, byte for byte', () => {
    const n = supportNote('abysstracker');
    assert.equal(`${t(n.lead)} ${SUPPORT_URL} · ${t(n.tail)}`,
      'Abyss Tracker is run by the EVE Workbench team. Support it: https://eveworkbench.com/support-us · EVE-Cyno is not affiliated with them.');
  });
  test('the copy action is "Copy support link"', () => {
    assert.equal(t(SUPPORT_ACTION), 'Copy support link');
  });
  test('the no-longer-listed note names the source by its display name', () => {
    assert.equal(t('fm.lb.14', { source: sourceLabel('workbench')! }), 'EVE Workbench no longer lists this fit. Your copy stays.');
  });
  test('the attribution line of an item with only the support link is that link', () => {
    assert.equal(attributionLine({ name: '', fit, provenance: { source: 'local', ref: { kind: 'local', id: '' }, sourceUrl: SUPPORT_URL } }), SUPPORT_URL);
  });
});
