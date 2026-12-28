import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChannelRegions } from '../src/logic/regions.js';
import { bundled } from './bundled.js';

const u = bundled();
const regionId = (name: string): number => [...u.regionNames].find(([, n]) => n === name)![0];
const sys = (name: string): number => u.byName.get(name.toLowerCase())!;
const FOUNTAIN = regionId('Fountain'); const CLOUD = regionId('Cloud Ring');

test('no trust before 20 matches', () => {
  const r = new ChannelRegions(u);
  for (let i = 0; i < 19; i++) r.observe('I. Ftn Intel', sys('G95F-H'));
  assert.equal(r.trusted('I. Ftn Intel').size, 0);
  r.observe('I. Ftn Intel', sys('G95F-H'));
  assert.deepEqual([...r.trusted('I. Ftn Intel')], [FOUNTAIN]);
});
test('a region needs 3% of the matches', () => {
  const r = new ChannelRegions(u);
  r.observe('c', sys('B-DBYQ'));
  for (let i = 0; i < 19; i++) r.observe('c', sys('G95F-H'));
  assert.ok(r.trusted('c').has(CLOUD), '1 of 20 is 5%');
  for (let i = 0; i < 20; i++) r.observe('c', sys('G95F-H'));
  assert.ok(!r.trusted('c').has(CLOUD), '1 of 40 is 2.5%');
  assert.ok(r.trusted('c').has(FOUNTAIN));
});
test('a region named in the channel is trusted from the first line', () => {
  const r = new ChannelRegions(u);
  assert.ok(r.trusted('I. Aridia Intel').has(regionId('Aridia')));
  assert.ok(r.trusted('I. Curse Intel').has(regionId('Curse')));
  assert.ok(r.trusted('Cloud Ring intel').has(CLOUD), 'a two-word region');
  assert.equal(r.trusted('Aridiana').size, 0, 'whole words only');
  assert.equal(r.trusted('I. Ftn Intel').size, 0);
});
test('channels do not share counts', () => {
  const r = new ChannelRegions(u);
  for (let i = 0; i < 25; i++) r.observe('a', sys('G95F-H'));
  assert.equal(r.trusted('b').size, 0);
});
test('the count is rolling: an old region fades', () => {
  const r = new ChannelRegions(u);
  for (let i = 0; i < 100; i++) r.observe('c', sys('B-DBYQ'));
  for (let i = 0; i < 6000; i++) r.observe('c', sys('G95F-H'));
  assert.ok(!r.trusted('c').has(CLOUD));
});
test('toJSON and from round-trip', () => {
  const r = new ChannelRegions(u);
  for (let i = 0; i < 25; i++) r.observe('a', sys('G95F-H'));
  const back = ChannelRegions.from(u, JSON.parse(JSON.stringify(r.toJSON())));
  assert.deepEqual([...back.trusted('a')], [FOUNTAIN]);
});
test('from takes junk without throwing', () => {
  for (const j of [null, 7, 'x', [], { format: 2 }, { format: 1, channels: 3 }, { format: 1, channels: { a: 'x' } }, { format: 1, channels: { a: { 12: 'x' } } }, { format: 1, channels: { a: { 99: 5 } } }]) {
    assert.equal(ChannelRegions.from(u, j).trusted('a').size, 0, JSON.stringify(j));
  }
});
test('a bad index is ignored', () => {
  const r = new ChannelRegions(u);
  r.observe('a', -1); r.observe('a', 999999);
  assert.deepEqual(r.toJSON(), { format: 1, channels: {} });
});
