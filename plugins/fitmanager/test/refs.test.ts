// Session refs: every id that crosses the evecyno.fit service is a per-page random token, mapped back in Fit, never derived from the id.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { SELECTIONS_MAX, createSessionRefs } from '../src/service/refs.js';

const TOKEN = /^(f|g|c)_[0-9a-f]{16}$/;
const FIT = 'esi/9990001/4400123456';

/** A deterministic byte source: the n-th call fills with a counter pattern, so two sessions built with different seeds differ. */
function counting(seed: number): (a: Uint8Array<ArrayBuffer>) => void {
  let n = seed;
  return (a) => { for (let i = 0; i < a.length; i++) a[i] = (n++ * 37 + 11) & 0xff; };
}

describe('session refs', () => {
  test('tokens carry the kind prefix and 16 hex characters', () => {
    const r = createSessionRefs();
    assert.match(r.fitRef(FIT), TOKEN);
    assert.ok(r.fitRef(FIT).startsWith('f_'));
    assert.ok(r.groupRef('folder:abc').startsWith('g_'));
    assert.ok(r.charRef(9990001).startsWith('c_'));
    assert.match(r.groupRef('folder:abc'), TOKEN);
    assert.match(r.charRef(9990001), TOKEN);
  });

  test('stable inside a session: the same id gives the same token and the token maps back', () => {
    const r = createSessionRefs();
    const a = r.fitRef(FIT); const g = r.groupRef('folder:abc'); const c = r.charRef(9990001);
    assert.equal(r.fitRef(FIT), a);
    assert.equal(r.groupRef('folder:abc'), g);
    assert.equal(r.charRef(9990001), c);
    assert.equal(r.fitId(a), FIT);
    assert.equal(r.groupId(g), 'folder:abc');
    assert.equal(r.charId(c), 9990001);
  });

  test('different ids give different tokens', () => {
    const r = createSessionRefs();
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) seen.add(r.fitRef(`esi/9990001/${i}`));
    assert.equal(seen.size, 200);
  });

  test('a new session gives other tokens (real randomness)', () => {
    const a = createSessionRefs(); const b = createSessionRefs();
    assert.notEqual(a.fitRef(FIT), b.fitRef(FIT));
    assert.notEqual(a.charRef(9990001), b.charRef(9990001));
    assert.notEqual(a.groupRef('folder:abc'), b.groupRef('folder:abc'));
  });

  test('an injected byte source decides the token; a different source gives a different token', () => {
    const a = createSessionRefs(counting(1)); const b = createSessionRefs(counting(2));
    assert.notEqual(a.fitRef(FIT), b.fitRef(FIT));
    assert.equal(createSessionRefs(counting(1)).fitRef(FIT), a.fitRef(FIT));
    // the token is not derived from the id; the same bytes give the same token for two different ids.
    assert.equal(createSessionRefs(counting(1)).fitRef('esi/9990001/1'), createSessionRefs(counting(1)).fitRef('esi/9990002/2'));
    assert.equal(createSessionRefs(counting(1)).charRef(9990001).slice(2), createSessionRefs(counting(1)).charRef(9990002).slice(2));
  });

  test('a token that collides with a used one is drawn again', () => {
    let calls = 0;
    const r = createSessionRefs((a) => { calls++; a.fill(calls <= 2 ? 7 : calls); });
    const x = r.fitRef('one'); const y = r.fitRef('two');
    assert.notEqual(x, y);
    assert.equal(r.fitId(x), 'one');
    assert.equal(r.fitId(y), 'two');
  });

  test('the token holds no digits of the id', () => {
    const r = createSessionRefs();
    for (let i = 0; i < 100; i++) {
      const id = 9990000 + i; const t = r.charRef(id);
      assert.ok(!t.includes(String(id)), t);
      const f = r.fitRef(`esi/${id}/44${i}`);
      assert.ok(!f.includes(String(id)), f);
    }
  });

  test('unknown or foreign tokens map to null; kinds do not mix', () => {
    const r = createSessionRefs();
    const f = r.fitRef(FIT); const g = r.groupRef('folder:abc'); const c = r.charRef(9990001);
    assert.equal(r.fitId('f_0000000000000000'), null);
    assert.equal(r.fitId(g), null);
    assert.equal(r.groupId(c), null);
    assert.equal(r.charId(f), null);
    assert.equal(r.charId('9990001'), null);
    assert.equal(r.fitId(''), null);
    assert.equal(r.fitId('constructor'), null);
    assert.equal(r.fitId('__proto__'), null);
    assert.equal(createSessionRefs().fitId(f), null, 'another session knows nothing of it');
  });
});

describe('selection refs (plan L8-5)', () => {
  const SEL = /^s_[0-9a-f]{16}$/;
  const fits = (n: number, owner = (_i: number): number | null => null) => Array.from({ length: n }, (_, i) => ({ id: `loc-${i}`, owner: owner(i) }));

  test('selection-ref: s_ plus 16 hex; ids in order and the non-null owners, once each; the kinds do not mix', () => {
    const r = createSessionRefs();
    const list = [{ id: FIT, owner: 9990001 }, { id: 'loc-1', owner: null }, { id: 'esi/9990002/7', owner: 9990002 }, { id: 'esi/9990001/8', owner: 9990001 }];
    const s = r.selectionRef(list);
    assert.match(s, SEL);
    const got = r.selection(s)!;
    assert.deepEqual(got.ids, [FIT, 'loc-1', 'esi/9990002/7', 'esi/9990001/8']);
    assert.deepEqual([...got.owners].sort(), [9990001, 9990002]);
    assert.equal(r.fitId(s), null); assert.equal(r.groupId(s), null); assert.equal(r.charId(s), null);
    assert.equal(r.selection(r.fitRef(FIT)), null); assert.equal(r.selection(r.charRef(9990001)), null);
  });

  test('a new token per call: the same fits twice give two refs (a ref of one ask is never the ref of another)', () => {
    const r = createSessionRefs();
    const a = r.selectionRef(fits(60)); const b = r.selectionRef(fits(60));
    assert.notEqual(a, b);
    assert.deepEqual(r.selection(a)!.ids, r.selection(b)!.ids);
  });

  test('a forged, unknown or foreign token is null: no guess, no prefix match, no other session', () => {
    const r = createSessionRefs();
    const s = r.selectionRef(fits(60));
    for (const t of ['s_0000000000000000', s.slice(0, -1), `${s}0`, s.toUpperCase(), 's_', '', '__proto__', 'constructor']) assert.equal(r.selection(t), null, t);
    assert.equal(createSessionRefs().selection(s), null, 'another session knows nothing of it');
  });

  test('the token holds no id and no owner: it is drawn, never derived', () => {
    const a = createSessionRefs(counting(1));
    const one = a.selectionRef([{ id: 'esi/9990001/1', owner: 9990001 }]);
    const other = createSessionRefs(counting(1)).selectionRef([{ id: 'esi/9990002/2', owner: 9990002 }]);
    assert.equal(one, other, 'the same bytes give the same token for different fits');
    for (const t of [one, other]) assert.ok(!/9990001|9990002|esi/.test(t), t);
  });

  test('the selection is a copy: a later change to the array the caller passed changes nothing', () => {
    const r = createSessionRefs();
    const list = fits(3, (i) => (i === 0 ? 9990001 : null));
    const s = r.selectionRef(list);
    list.push({ id: 'loc-extra', owner: 9990002 }); list[0]!.id = 'loc-changed';
    assert.deepEqual(r.selection(s)!.ids, ['loc-0', 'loc-1', 'loc-2']);
    assert.deepEqual([...r.selection(s)!.owners], [9990001]);
    const got = r.selection(s)!;
    assert.throws(() => { (got.ids as string[]).push('loc-x'); }, 'the ids are frozen');
    (got.owners as Set<number>).add(9990002);
    assert.deepEqual([...r.selection(s)!.owners], [9990001], 'a caller cannot add an owner to the table');
  });

  test(`the ${SELECTIONS_MAX + 1}th selection drops the first; dropSelection forgets one at once`, () => {
    const r = createSessionRefs();
    const made = Array.from({ length: SELECTIONS_MAX }, () => r.selectionRef(fits(51)));
    assert.ok(made.every((s) => r.selection(s) !== null));
    const ninth = r.selectionRef(fits(51));
    assert.equal(r.selection(made[0]!), null);
    assert.ok(r.selection(made[1]!) !== null && r.selection(ninth) !== null);
    r.dropSelection(made[1]!);
    assert.equal(r.selection(made[1]!), null);
    r.dropSelection('s_0000000000000000');                     // unknown: ignored
    assert.ok(r.selection(ninth) !== null);
  });
});
