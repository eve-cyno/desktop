import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NAV_DEPTH, LinkNav, NavStack } from '../src/logic/nav.js';
import { buildBorders } from '../src/logic/borders.js';
import { linkGroups } from '../src/logic/linkrows.js';
import type { NavEntry } from '../src/logic/nav.js';
import { bundled } from './bundled.js';

const e = (n: number) => ({ view: 'region' as const, regionId: n, highlightId: null });

test('NAV-depth-20', () => {
  const s = new NavStack();
  for (let i = 1; i <= NAV_DEPTH + 1; i++) s.push(e(i));
  assert.equal(s.size, NAV_DEPTH);
  assert.equal(s.pop()?.regionId, NAV_DEPTH + 1);
  let last = 0; for (let x = s.pop(); x; x = s.pop()) last = x.regionId as number;
  assert.equal(last, 2);
});

test('NAV-back-after-two-links', () => {
  const s = new NavStack(); s.push(e(1)); s.push(e(2));
  assert.equal(s.pop()?.regionId, 2); assert.equal(s.pop()?.regionId, 1);
});

test('NAV-pop-empty', () => { assert.equal(new NavStack().pop(), undefined); });

test('NAV-ids-survive-reload', () => {
  const u = bundled();
  const [r] = [...u.regions.keys()];
  const s = new NavStack();
  s.push({ view: 'region', regionId: -5, highlightId: null });
  s.push({ view: 'region', regionId: r, highlightId: -7 });
  s.push({ view: 'region', regionId: r, highlightId: u.ids[0] });
  s.valid(u);
  assert.equal(s.size, 2);
  assert.equal(s.pop()?.highlightId, u.ids[0]);
  assert.equal(s.pop()?.highlightId, null);
});

// The link controller over a fake host that only records where it was sent.
function rig() {
  const u = bundled(), b = buildBorders(u);
  const fountain = [...u.regions.values()].find(r => r.name === 'Fountain')!.id;
  let cur: NavEntry = { view: 'region', regionId: fountain, highlightId: null };
  let navigating = false;
  const nav: LinkNav = new LinkNav(u, b, { current: () => ({ ...cur, highlightId: nav.highlight() >= 0 ? nav.highlight() : null }), go: (e) => { navigating = true; cur = { ...e }; navigating = false; } });
  void navigating;
  return { u, b, nav, fountain, now: () => cur, tab: (view: NavEntry['view']) => { cur = { view, regionId: cur.regionId, highlightId: null }; nav.manual(); } };
}

test('APP-link-switches-region: a group click opens the neighbour and highlights the nearest border system', () => {
  const r = rig(), g = linkGroups(r.u, r.b, r.fountain)[0];
  r.nav.openLink(g);
  assert.equal(r.now().regionId, g.regionId);
  assert.ok(g.gates.some(x => r.u.ids[x.there] === r.nav.highlight()));
  assert.equal(r.nav.stack.size, 1);
});

test('APP-gate-highlights: a gate click goes to the region of the far end and highlights it', () => {
  const r = rig(), g = linkGroups(r.u, r.b, r.fountain)[0].gates[0];
  r.nav.openGate(g);
  assert.equal(r.now().regionId, r.u.region[g.there]);
  assert.equal(r.nav.highlight(), r.u.ids[g.there]);
});

test('APP-back-restores: Back returns the region and the highlight; two links then Back twice reach the first place', () => {
  const r = rig(), groups = linkGroups(r.u, r.b, r.fountain);
  r.nav.openLink(groups[0]);
  const second = linkGroups(r.u, r.b, r.now().regionId!)[0];
  r.nav.openLink(second);
  assert.equal(r.nav.stack.size, 2);
  assert.equal(r.nav.back(), true); assert.equal(r.now().regionId, groups[0].regionId);
  assert.equal(r.nav.back(), true); assert.equal(r.now().regionId, r.fountain); assert.equal(r.nav.highlight(), -1);
  assert.equal(r.nav.back(), false);
});

test('APP-back-not-pushed-by-tab: a tab change drops the highlight and pushes nothing', () => {
  const r = rig();
  r.nav.openGate(linkGroups(r.u, r.b, r.fountain)[0].gates[0]);
  const size = r.nav.stack.size;
  r.tab('universe');
  assert.equal(r.nav.stack.size, size); assert.equal(r.nav.highlight(), -1);
});

test('APP-no-border-empty-state: a region without borders gives an empty list and links stay inert', () => {
  const r = rig();
  assert.deepEqual(linkGroups(r.u, r.b, -1), []);
  assert.equal(r.nav.back(), false);
});

test('link clicks call onLinkClick (follow pauses on it)', () => {
  const r = rig(); let n = 0; r.nav.onLinkClick(() => { n++; });
  r.nav.openLink(linkGroups(r.u, r.b, r.fountain)[0]); r.nav.openGate(linkGroups(r.u, r.b, r.now().regionId!)[0].gates[0]);
  assert.equal(n, 2);
});
