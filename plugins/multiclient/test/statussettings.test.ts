import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultStatusSettings, migrateStatusSettings, STATUS_LIMITS } from '../src/logic/statussettings.js';
import { CHIP_ORDER } from '../src/vendor/gamelog-state/index.js';
import { KEYS } from './fixtures.js';
import { defaultProfile } from '../src/logic/profile.js';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const ok = (raw: unknown) => { const r = migrateStatusSettings(raw); assert.ok(r.ok, JSON.stringify(r)); return r as Extract<typeof r, { ok: true }>; };

test('defaults: every chip on, unverified off, Show statuses on, notifications on for tackled and mining stalled only', () => {
  const d = defaultStatusSettings();
  assert.equal(d.v, 1);
  assert.deepEqual(Object.keys(d.chips), [...CHIP_ORDER]);
  for (const id of CHIP_ORDER) assert.equal(d.chips[id], true, id);
  assert.equal(d.tHot, 50);
  assert.equal(d.tolerancePct, 25);
  assert.equal(d.show, true);
  assert.equal(d.stallExtraWaitS, 0);
  assert.equal(d.unverified, false);
  assert.equal(d.notify.on, true);
  const want = new Set(['tackled', 'miningStalled']);
  for (const id of CHIP_ORDER) assert.equal(d.notify.per[id], want.has(id), id);
  assert.deepEqual(d.muted, []);
  assert.deepEqual(STATUS_LIMITS, {
    tHot: [10, 2000], tolerancePct: [10, 100], stallExtraWaitS: [0, 600], muted: 64,
    holdS: { tackled: [10, 600], attack: [0, 600], jammed: [20, 600], miningStopped: [10, 600], miningStalled: [10, 600], repaired: [0, 600] },
  });
  assert.deepEqual(d.holdS, { tackled: 30, attack: 0, jammed: 20, miningStopped: 600, miningStalled: 600, repaired: 0 });
  assert.deepEqual(Object.keys(d.holdS), ['tackled', 'attack', 'jammed', 'miningStopped', 'miningStalled', 'repaired']);
});

test('defaults are fresh copies', () => {
  const a = defaultStatusSettings(); a.chips.tackled = false; a.notify.per.attack = true; a.muted.push(KEYS[0]);
  const b = defaultStatusSettings();
  assert.equal(b.chips.tackled, true); assert.equal(b.notify.per.attack, false); assert.deepEqual(b.muted, []);
});

test('migrate: a clean document passes unchanged', () => {
  const d = defaultStatusSettings();
  d.tHot = 200; d.tolerancePct = 40; d.muted = [KEYS[1]]; d.chips.quiet = false; d.notify.per.repaired = true;
  const r = ok(JSON.parse(JSON.stringify(d)));
  assert.equal(r.changed, false);
  assert.deepEqual(r.settings, d);
});

test('migrate drops unknown keys, clamps tHot and tolerance, repairs the rest', () => {
  const raw: Any = JSON.parse(JSON.stringify(defaultStatusSettings()));
  raw.extra = 1; raw.tHot = 5; raw.tolerancePct = 500; raw.chips.nope = true; raw.notify.per.nope = true; raw.notify.extra = 1;
  raw.muted = [KEYS[0], KEYS[0], 'not a key', 5, KEYS[1]];
  const r = ok(raw);
  assert.equal(r.changed, true);
  assert.equal(r.settings.tHot, 10);
  assert.equal(r.settings.tolerancePct, 100);
  assert.equal('extra' in r.settings, false);
  assert.equal('nope' in r.settings.chips, false);
  assert.equal('nope' in r.settings.notify.per, false);
  assert.equal('extra' in r.settings.notify, false);
  assert.deepEqual(r.settings.muted, [KEYS[0], KEYS[1]]);
  assert.equal(ok({ ...raw, tHot: 99999 }).settings.tHot, 2000);
  assert.equal(ok({ ...raw, tHot: 12.6 }).settings.tHot, 13);
});

test('migrate: missing or mistyped fields fall back to the defaults', () => {
  const r = ok({ v: 1 });
  assert.equal(r.changed, true);
  assert.deepEqual(r.settings, defaultStatusSettings());
  const raw: Any = { v: 1, chips: { tackled: 'yes', attack: false }, tHot: 'x', tolerancePct: NaN, unverified: 1, notify: { on: 'no', per: [] }, muted: 'k' };
  const m = ok(raw).settings;
  assert.equal(m.chips.tackled, true);
  assert.equal(m.chips.attack, false);
  assert.equal(m.tHot, 50);
  assert.equal(m.tolerancePct, 25);
  assert.equal(m.unverified, false);
  assert.equal(m.notify.on, true);
  assert.equal(m.notify.per.tackled, true);
  assert.deepEqual(m.muted, []);
});

test('migrate: show and stallExtraWaitS are additive: absent gives true and 0, stored values are kept, the extra wait is clamped and rounded', () => {
  const old: Any = JSON.parse(JSON.stringify(defaultStatusSettings()));
  delete old.show; delete old.stallExtraWaitS;
  const r = ok(old);
  assert.equal(r.changed, true);
  assert.equal(r.settings.show, true);
  assert.equal(r.settings.stallExtraWaitS, 0);
  assert.equal(r.settings.v, 1);
  const kept = ok({ ...JSON.parse(JSON.stringify(defaultStatusSettings())), show: false, stallExtraWaitS: 60 });
  assert.equal(kept.changed, false);
  assert.equal(kept.settings.show, false);
  assert.equal(kept.settings.stallExtraWaitS, 60);
  assert.equal(ok({ ...old, show: 'no', stallExtraWaitS: 9999 }).settings.show, true);
  assert.equal(ok({ ...old, stallExtraWaitS: 9999 }).settings.stallExtraWaitS, 600);
  assert.equal(ok({ ...old, stallExtraWaitS: -5 }).settings.stallExtraWaitS, 0);
  assert.equal(ok({ ...old, stallExtraWaitS: 'x' }).settings.stallExtraWaitS, 0);
  assert.equal(ok({ ...old, stallExtraWaitS: 12.6 }).settings.stallExtraWaitS, 13);
});

test('migrate: holdS is additive inside v 1: an old document reads with the defaults and is written back; missing ids default, unknown ids are dropped, values are clamped and rounded', () => {
  const old: Any = JSON.parse(JSON.stringify(defaultStatusSettings()));
  delete old.holdS;
  const r = ok(old);
  assert.equal(r.changed, true);
  assert.equal(r.settings.v, 1);
  assert.deepEqual(r.settings.holdS, defaultStatusSettings().holdS);
  const kept = ok({ ...JSON.parse(JSON.stringify(defaultStatusSettings())), holdS: { tackled: 45, attack: 12, jammed: 20, miningStopped: 600, miningStalled: 90, repaired: 5 } });
  assert.equal(kept.changed, false);
  assert.deepEqual(kept.settings.holdS, { tackled: 45, attack: 12, jammed: 20, miningStopped: 600, miningStalled: 90, repaired: 5 });
  const odd = ok({ ...old, holdS: { tackled: 5, attack: 9999, jammed: 'x', miningStopped: 12.6, other: 1 } });
  assert.equal(odd.changed, true);
  assert.deepEqual(odd.settings.holdS, { tackled: 10, attack: 600, jammed: 20, miningStopped: 13, miningStalled: 600, repaired: 0 });
  assert.ok(!('other' in odd.settings.holdS));
  assert.equal(ok({ ...old, holdS: 'x' }).changed, true);
  assert.equal(ok({ ...old, holdS: { __proto__: { tackled: 99 } } }).settings.holdS.tackled, 30);
});

test('migrate refuses v 2 and anything that is not a v 1 document', () => {
  assert.deepEqual(migrateStatusSettings({ ...defaultStatusSettings(), v: 2 }), { ok: false, error: 'newer' });
  for (const raw of [null, undefined, 5, 'x', [], {}, { v: 0 }, { v: '1' }, { v: -1 }]) {
    assert.deepEqual(migrateStatusSettings(raw), { ok: false, error: 'invalid' }, JSON.stringify(raw));
  }
});

test('migrate caps muted at 64 and ignores an own __proto__ key', () => {
  const many = Array.from({ length: 70 }, (_, i) => i.toString(16).padStart(32, '0'));
  const r = ok({ ...defaultStatusSettings(), muted: many });
  assert.equal(r.settings.muted.length, 64);
  assert.equal(r.changed, true);
  const evil = JSON.parse('{"v":1,"__proto__":{"tHot":5},"chips":{"__proto__":{"tackled":false}},"notify":{"on":true,"per":{"__proto__":{"attack":true}}}}');
  const e = ok(evil).settings;
  assert.equal(e.tHot, 50);
  assert.equal(e.chips.tackled, true);
  assert.equal(e.notify.per.attack, false);
  assert.equal(({} as Any).tackled, undefined);
});

test('migrate does not return the input object', () => {
  const raw: Any = JSON.parse(JSON.stringify(defaultStatusSettings()));
  const r = ok(raw);
  assert.notEqual(r.settings, raw);
  assert.notEqual(r.settings.chips, raw.chips);
  assert.notEqual(r.settings.muted, raw.muted);
});

test('the status settings stay per install: no look in them, none of them in a Profile (DP2 status looks)', () => {
  const ss = defaultStatusSettings(), p = defaultProfile('p1', 'P');
  assert.ok(!('look' in ss));
  for (const k of ['show', 'chips', 'notify', 'muted', 'unverified', 'tHot', 'tolerancePct', 'stallExtraWaitS', 'holdS']) assert.ok(!(k in p), `${k} is not in a profile`);
  assert.equal(p.look, 'chip');
});

test('frame: defaults on, a stored profile without it reads as on, a non-boolean repairs to on', () => {
  assert.equal(defaultStatusSettings().frame, true);
  const old: Any = { ...defaultStatusSettings() };
  delete old.frame;
  assert.equal(ok(old).settings.frame, true);
  assert.equal(ok({ ...defaultStatusSettings(), frame: false }).settings.frame, false);
  const bad = ok({ ...defaultStatusSettings(), frame: 'no' });
  assert.equal(bad.settings.frame, true);
  assert.equal(bad.changed, true);
});
