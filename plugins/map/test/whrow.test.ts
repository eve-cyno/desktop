// The wormhole leg row and its source line (pages/wh-row.ts) against the markup of design/board-map-connections-2026-12-19.html.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildWhRow, buildWhSource } from '../src/pages/wh-row.js';
import { ageText, lifeText, routeRows } from '../src/logic/routerows.js';
import type { WhInfo } from '../src/logic/routerows.js';
import { ConnectionStore } from '../src/logic/connections.js';
import { findDrawnRouteDetailed } from '../src/logic/route.js';
import { indexOf } from '../src/data/universe.js';
import { El, doc } from './fakedom.js';
import { bundled } from './bundled.js';

(globalThis as any).document = doc;
const board = readFileSync(new URL('../../design/board-map-connections-2026-12-19.html', import.meta.url), 'utf8');
const all = (e: El): El[] => [e, ...e.all()];
const hook = (e: El, t: string): El => { const f = all(e).find(x => x.attrs.get('data-t') === t); assert.ok(f, `data-t ${t}`); return f!; };
const info = (over: Partial<WhInfo> = {}): WhInfo => ({ hub: 'Thera', size: 'XL', life: '18 h left', eol: false, where: 'Signature in Hemmun', mass: 'Mass not known', age: '2 min ago', stale: false, sig: 'KQP-138', consumer: 'dev.evecyno.thera', ...over });
const noHooks = { copy: () => {}, later: () => {} };

test('a wormhole leg row shows the hub, size, lifetime, data age and mass not known', () => {
  const li = buildWhRow(4, info(), noHooks) as unknown as El;
  assert.equal(li.tag, 'li'); assert.equal(li.className, 'map-row map-row-wh'); assert.equal(li.attrs.get('data-t'), 'route-row-wh');
  assert.equal(li.kids[0].tag, 'i'); assert.equal(li.kids[0].textContent, '4');
  assert.equal(hook(li, 'wh-hub').textContent, 'Thera');
  assert.equal(hook(li, 'wh-size').textContent, 'XL');
  assert.equal(hook(li, 'wh-life').textContent, '18 h left');
  assert.equal(hook(li, 'wh-where').textContent, 'Signature in Hemmun');
  assert.equal(hook(li, 'wh-mass').textContent, 'Mass not known');
  assert.equal(hook(li, 'wh-age').textContent, '2 min ago');
  assert.equal(hook(li, 'wh-sig').attrs.get('aria-label'), 'Copy signature KQP-138');
  assert.equal(hook(li, 'wh-sig').textContent, 'KQP-138');
  const box = li.querySelector('.map-wh')!;
  assert.equal(box.attrs.get('data-eol'), '0'); assert.equal(box.attrs.get('data-stale'), '0');
  // every class and hook is on the board
  for (const e of all(li)) {
    for (const c of e.className.split(/\s+/).filter(Boolean)) assert.ok(board.includes(c), `class ${c} is on the board`);
    const t = e.attrs.get('data-t'); if (t) assert.ok(board.includes(`data-t="${t}"`), `hook ${t} is on the board`);
  }
});
test('an end-of-life, old-data row says so; the signature button reads Copied for two seconds', () => {
  const copied: string[] = []; let later: (() => void) | null = null, ms = 0;
  const li = buildWhRow(2, info({ eol: true, stale: true, life: 'End of life, 3 h left', age: '41 min ago', sig: 'HLM-441' }), { copy: s => copied.push(s), later: (fn, t) => { later = fn; ms = t; } }) as unknown as El;
  const box = li.querySelector('.map-wh')!;
  assert.equal(box.attrs.get('data-eol'), '1'); assert.equal(box.attrs.get('data-stale'), '1');
  const b = hook(li, 'wh-sig');
  b.fire('click');
  assert.deepEqual(copied, ['HLM-441']); assert.equal(b.textContent, 'Copied'); assert.equal(ms, 2000);
  later!(); assert.equal(b.textContent, 'HLM-441');
});
test('a leg with no signature has no copy button, and consumer text is text', () => {
  const li = buildWhRow(1, info({ sig: null, where: '<b>x</b>' }), noHooks) as unknown as El;
  assert.equal(all(li).some(e => e.attrs.get('data-t') === 'wh-sig'), false);
  assert.equal(hook(li, 'wh-where').textContent, '<b>x</b>');
});
test('the source line names the credit and the plugin id', () => {
  const p = buildWhSource('Thera and Turnur data: EvE-Scout / Signal Cartel', 'dev.evecyno.thera') as unknown as El;
  assert.equal(p.attrs.get('data-t'), 'wh-src'); assert.equal(p.className, 'map-wh-src');
  assert.equal(p.textContent, 'Thera and Turnur data: EvE-Scout / Signal Cartel \u00b7 dev.evecyno.thera');
  assert.equal(p.querySelector('code')!.textContent, 'dev.evecyno.thera');
});

test('lifeText and ageText', () => {
  const N = 1_790_000_000_000, M = 60_000;
  assert.equal(lifeText(N + 18 * 60 * M + 5 * M, N, false), '18 h left');
  assert.equal(lifeText(N + 40 * M, N, false), '40 min left');
  assert.equal(lifeText(N + 3 * 60 * M, N, true), 'End of life, 3 h left');
  assert.equal(lifeText(N + 1000, N, false), '1 min left');
  assert.equal(ageText(N, N), 'just now'); assert.equal(ageText(N - 2 * M, N), '2 min ago'); assert.equal(ageText(N - 125 * M, N), '2 h ago'); assert.equal(ageText(undefined, N), 'age not known');
});

test('routeRows adds one row per wormhole hop and none for Thera itself', () => {
  const u = bundled(), NOW = 1_790_000_000_000, MIN = 60_000;
  const idx = (id: number) => indexOf(u, id);
  const A = idx(30002187), T = u.count;
  const cs = new ConnectionStore(u, () => NOW);
  const S = idx(30000132);
  cs.set('dev.evecyno.thera', { asOf: NOW - 2 * MIN, credit: 'EvE-Scout', policy: { allowEol: true }, connections: [
    { id: 'a', hub: 'thera', system: 30000132, maxShip: 'xlarge', eol: false, expiresAt: NOW + 18 * 60 * MIN, sigExit: 'AAA-111', sigHub: 'BBB-222' },
    { id: 'b', hub: 'thera', system: 30002187, maxShip: 'large', eol: true, expiresAt: NOW + 3 * 60 * MIN, sigExit: 'CCC-333', sigHub: 'DDD-444' },
  ] });
  const cx = cs.usable({ hidden: new Set(), allowEol: true });
  const f = findDrawnRouteDetailed(u, S, A, 'fastest', new Set(), undefined, cx, NOW);
  assert.ok(f && f.wormholeHops?.some(Boolean), 'the route takes Thera');
  const rows = routeRows(u, f!.path, f!.bridgeHops, { hops: f!.wormholeHops!, edges: f!.wormholeEdges!, now: NOW, asOf: c => cs.sources().find(s => s.consumer === c)?.asOf });
  const wh = rows.filter(r => r.wh);
  assert.equal(wh.length, 2, 'two hops through Thera, two rows');
  assert.deepEqual(rows.map(r => r.n), rows.map((_, k) => k), 'numbered in a row');
  assert.equal(rows.some(r => r.name === 'Thera' && !r.wh), false, 'Thera has no system row');
  assert.equal(rows[0].name, u.names[S]);
  assert.equal(wh[0].wh!.where, `Signature in ${u.names[S]}`); assert.equal(wh[0].wh!.sig, 'AAA-111'); assert.equal(wh[0].wh!.size, 'XL'); assert.equal(wh[0].wh!.age, '2 min ago');
  assert.equal(wh[1].wh!.where, 'Signature in Thera'); assert.equal(wh[1].wh!.sig, 'DDD-444'); assert.equal(wh[1].wh!.eol, true);
  assert.equal(rows.at(-1)!.name, u.names[A]);
  // no context: the old rows, Thera or not
  assert.equal(routeRows(u, [S, A]).every(r => !r.wh), true);
});
test('lifeText: exactly one hour reads as hours, under it as minutes', () => {
  assert.equal(lifeText(60 * 60_000, 0, false), '1 h left'); assert.equal(lifeText(59 * 60_000, 0, false), '59 min left');
});
