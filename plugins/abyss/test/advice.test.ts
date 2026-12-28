// Advice templates: every branch of the damage, weak, chip, band and ramp texts, on synthetic NPCs and on table rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advise, bandOf, chipsOf, damageOf, rampOf, weakOf, compareRows, CHIP_ORDER } from '../src/logic/advice.js';
import { npcByName, NPCS, type Npc } from '../src/tables/tables.js';

const L = (hp: number, em: number, thermal: number, kinetic: number, explosive: number) => ({ hp, em, thermal, kinetic, explosive });
const FLAT = L(100, 30, 30, 30, 30);
function mk(p: Partial<Npc> & { shares?: [number, number, number, number] } = {}): Npc {
  const { shares, ...rest } = p;
  const [em, thermal, kinetic, explosive] = shares ?? [1, 0, 0, 0];
  return {
    typeId: 1, name: 'Test', family: 'F', group: 'g', shield: FLAT, armor: FLAT, hull: FLAT,
    damage: { kind: 'turret', dominant: 'em', em, thermal, kinetic, explosive, dps: 12.4, cycleS: 3, rampPerCycle: 0, rampMax: 0 },
    effects: [], priority: { score: 10, band: 'kill next', reasons: [] },
    ...rest,
  } as Npc;
}
const named = (n: string): Npc => npcByName(n)!;

test('damage: omni on a four-way tie', () => {
  assert.equal(damageOf(mk({ shares: [0.25, 0.25, 0.25, 0.25] })).text, 'deals omni, 12 dps');
  assert.equal(damageOf(named('Spotlighter Tessella')).text, 'deals omni, 10 dps');
});

test('damage: two types when the top two shares are within 10 points, inclusive (55/45 gives two)', () => {
  assert.equal(damageOf(mk({ shares: [0.55, 0.45, 0, 0] })).text, 'deals EM + thermal, 12 dps');
  assert.equal(damageOf(named('Devoted Trapper')).text, 'deals EM + thermal, 28 dps');
  assert.deepEqual(damageOf(mk({ shares: [0.55, 0.45, 0, 0] })).types, ['em', 'thermal']);
});

test('damage: two types shown in the order EM, thermal, kinetic, explosive whatever their rank', () => {
  assert.equal(damageOf(mk({ shares: [0, 0, 0.45, 0.55] })).text, 'deals kinetic + explosive, 12 dps');
  assert.equal(damageOf(mk({ shares: [0.1, 0.45, 0, 0.45] })).text, 'deals thermal + explosive, 12 dps');
});

test('damage: just over 10 points takes the biggest share', () => {
  assert.equal(damageOf(mk({ shares: [0.56, 0.44, 0, 0] })).text, 'deals EM, 12 dps');
  assert.equal(damageOf(mk({ shares: [0, 0.2, 0.8, 0] })).text, 'deals kinetic, 12 dps');
  assert.equal(damageOf(mk({ shares: [0, 0, 0, 1] })).text, 'deals explosive, 12 dps');
});

test('damage: never the table dominant alone (a lying dominant field changes nothing)', () => {
  const n = mk({ shares: [0, 0, 0.9, 0.1] });
  n.damage.dominant = 'em';
  assert.equal(damageOf(n).text, 'deals kinetic, 12 dps');
});

test('damage: no weapon reads "no damage"; an unrated NPC reads "damage unknown in the data"', () => {
  const f = named('Fieldweaver Tessella');
  assert.equal(f.damage.kind, 'none');
  assert.equal(damageOf(f).text, 'no damage');
  const s = named('Skybreaker Disparu Troop');
  assert.equal(s.priority.band, 'unrated');
  assert.equal(damageOf(s).text, 'damage unknown in the data');
  assert.equal(damageOf(mk({ damage: { ...mk().damage, kind: 'none' } })).text, 'no damage');
});

test('weak: lowest resist on the layer with the most HP; a layer tie takes the outer layer; a resist tie takes EM first', () => {
  assert.deepEqual(weakOf(mk({ shield: L(100, 50, 40, 30, 20), armor: L(900, 10, 20, 30, 40) })), { layer: 'armor', resists: { em: 10, thermal: 20, kinetic: 30, explosive: 40 }, type: 'em' });
  assert.equal(weakOf(mk({ shield: L(900, 50, 40, 30, 20), armor: L(100, 10, 20, 30, 40) })).type, 'explosive');
  const tie = weakOf(mk({ shield: L(500, 50, 40, 30, 20), armor: L(500, 10, 20, 30, 40), hull: L(500, 1, 2, 3, 4) }));
  assert.equal(tie.layer, 'shield');
  assert.equal(tie.type, 'explosive');
  assert.equal(weakOf(mk({ shield: L(900, 40, 40, 90, 90) })).type, 'em');
  assert.equal(weakOf(mk({ shield: L(900, 90, 40, 40, 90) })).type, 'thermal');
  assert.equal(weakOf(mk({ shield: L(900, 90, 90, 40, 40) })).type, 'kinetic');
  assert.equal(weakOf(mk({ armor: L(900, 60, 48, 53, 36), shield: L(10, 0, 0, 0, 0) })).type, 'explosive');
});

test('weak: flat resists on the main layer read "even resists" with no type', () => {
  const w = weakOf(mk({ shield: L(900, 30, 30, 30, 30), armor: L(10, 1, 2, 3, 4) }));
  assert.equal(w.type, null);
  assert.equal(advise(mk({ shield: L(900, 30, 30, 30, 30) })).weakText, 'even resists');
  assert.equal(advise(mk({ armor: L(900, 10, 20, 30, 40), shield: L(1, 0, 0, 0, 0) })).weakText, 'weak: EM');
});

test('chips: one per kind in the board order; RR is remote armor repair or remote shield boost; local repair draws none', () => {
  assert.deepEqual(CHIP_ORDER, ['scram', 'web', 'neut', 'rr', 'tp', 'damp', 'td', 'gd', 'chain']);
  const eff = (...k: string[]) => k.map((kind) => ({ kind, strength: 1 }));
  const keys = (n: Npc) => chipsOf(n).map((c) => c.k);
  assert.deepEqual(keys(mk({ effects: eff('guidance_disruptor', 'warp_scramble', 'tracking_disruptor', 'remote_armor_repair') })), ['scram', 'rr', 'td', 'gd']);
  assert.deepEqual(keys(mk({ effects: eff('remote_shield_boost') })), ['rr']);
  assert.deepEqual(keys(mk({ effects: eff('remote_shield_boost', 'remote_armor_repair') })), ['rr']);
  assert.deepEqual(keys(mk({ effects: eff('local_armor_repair', 'local_shield_boost') })), []);
  assert.deepEqual(keys(mk({ effects: eff('web', 'energy_neutralizer', 'target_painter', 'sensor_dampener', 'chain_lightning') })), ['web', 'neut', 'tp', 'damp', 'chain']);
  assert.deepEqual(chipsOf(mk({ effects: eff('web') })), [{ k: 'web', label: 'WEB', title: 'Stasis web' }]);
  assert.deepEqual(chipsOf(mk({ effects: eff('chain_lightning') })), [{ k: 'chain', label: 'CHAIN', title: 'Chain lightning' }]);
  assert.deepEqual(keys(named('Ghosting Kikimora')), ['rr', 'td', 'gd']);
  assert.deepEqual(keys(named('Devoted Knight')), ['web', 'neut']);
});

test('chips: every effect kind in the table is a chip or deliberately none', () => {
  const none = new Set(['local_armor_repair', 'local_shield_boost']);
  for (const n of NPCS) for (const e of n.effects) if (!none.has(e.kind)) assert.equal(chipsOf({ ...n, effects: [e] } as Npc).length, 1, e.kind);
});

test('band: word and key', () => {
  assert.deepEqual(bandOf('kill first'), { key: 'first', word: 'Kill first' });
  assert.deepEqual(bandOf('kill next'), { key: 'next', word: 'Kill next' });
  assert.deepEqual(bandOf('kill last'), { key: 'last', word: 'Kill last' });
  assert.deepEqual(bandOf('unrated'), { key: 'unrated', word: 'Unrated' });
});

test('ramp: disintegrators with a ceiling read "ramps to +N %"; nothing else does', () => {
  assert.equal(rampOf(named('Striking Leshak')), 'ramps to +50 %');
  assert.equal(rampOf(mk({ damage: { ...mk().damage, kind: 'disintegrator', rampMax: 1.25 } })), 'ramps to +25 %');
  assert.equal(rampOf(mk({ damage: { ...mk().damage, kind: 'disintegrator', rampMax: 1 } })), null);
  assert.equal(rampOf(named('Sparkneedle Tessella')), null);
  assert.equal(rampOf(mk({ damage: { ...mk().damage, kind: 'turret', rampMax: 1.5 } })), null);
});

test('advise: one object per NPC with the board texts', () => {
  const a = advise(named('Striking Leshak'));
  assert.equal(a.typeId, named('Striking Leshak').typeId);
  assert.equal(a.name, 'Striking Leshak');
  assert.equal(a.band.key, 'next');
  assert.equal(a.damageText, 'deals thermal, 99 dps');
  assert.equal(a.weakText, 'weak: explosive');
  assert.equal(a.ramp, 'ramps to +50 %');
  assert.deepEqual(a.chips.map((c) => c.label), ['RR']);
  const u = advise(named('Skybreaker Disparu Troop'));
  assert.equal(u.band.word, 'Unrated');
  assert.equal(u.damageText, 'damage unknown in the data');
});

test('order: band (first, next, last, unrated last), then score descending, then name ascending', () => {
  const r = (name: string, band: Npc['priority']['band'], score: number) => ({ name, band, score });
  const rows = [r('b', 'unrated', 99), r('z', 'kill last', 3), r('a', 'kill last', 3), r('m', 'kill first', 15), r('q', 'kill first', 40), r('n', 'kill next', 7)];
  rows.sort(compareRows);
  assert.deepEqual(rows.map((x) => x.name), ['q', 'm', 'n', 'a', 'z', 'b']);
});
