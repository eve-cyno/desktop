// The hull pictures, the parts that need no DOM: the hull files and their index, the picture URLs, the saved mode, the tip placement, the board and the CSS group.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { HULL_MODE_KEY, iconUrl, readHullMode, renderUrl, saveHullMode, silhouetteUrl, validTypeId } from '../src/logic/hulls.js';
import { overlap, placeTip, type Box } from '../src/logic/tipplace.js';
import { LABEL_H, LABEL_R, LABEL_W, MAIN_BOX, MAIN_R, RIG_BOX, RIG_R, ringLayout, type Tier } from '../src/logic/ringlayout.js';
import { DATA_VALUES, IMAGE_SRC } from '../src/pages/dom.js';
import { PLUGIN_ROOT } from './boards.js';

const hulls = join(PLUGIN_ROOT, 'static', 'hulls');
const index = JSON.parse(readFileSync(join(hulls, 'index.json'), 'utf8')) as Record<string, string>;

test('the hull files: every index entry has its file, every file is in the index, within the size budget (the plugin cannot grow a data pack)', () => {
  const ids = Object.keys(index);
  assert.ok(ids.length >= 400, `${ids.length} hulls`);
  const files = readdirSync(hulls).filter((f) => f.endsWith('.svg'));
  assert.deepEqual(files.map((f) => f.replace('.svg', '')).sort(), [...ids].sort());
  let raw = 0, gz = 0;
  for (const f of files) { const b = readFileSync(join(hulls, f)); raw += b.length; gz += gzipSync(b).length; assert.ok(b.length < 120_000, f); }
  assert.ok(raw <= 6 * 1024 * 1024, `raw ${raw}`);
  assert.ok(gz <= 3 * 1024 * 1024, `gz ${gz}`);
});
test('the Hawk (11379) and the Rifter (587) have a silhouette in their faction; the hull lookup builds the plugin-relative URL', () => {
  assert.equal(index['11379'], 'caldari');
  assert.equal(index['587'], 'minmatar');
  for (const id of [11379, 587]) { assert.ok(existsSync(join(hulls, `${id}.svg`))); assert.equal(silhouetteUrl(id), `hulls/${id}.svg`); }
  assert.equal(silhouetteUrl(0), null); assert.equal(silhouetteUrl(-5), null); assert.equal(silhouetteUrl(1.5), null); assert.equal(silhouetteUrl('587'), null); assert.equal(silhouetteUrl(undefined), null);
  assert.equal(existsSync(join(hulls, '1.svg')), false, 'an unknown hull has no file (the view falls back to the star)');
});
test('no hull file (all of them) has a filter, script, link, image, url() or event handler: nothing external, nothing active', () => {
  for (const f of readdirSync(hulls).filter((x) => x.endsWith('.svg'))) {
    const svg = readFileSync(join(hulls, f), 'utf8');
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="-?\d+ -?\d+ \d+ \d+"><path fill="rgb\(\d+,\d+,\d+\)" fill-opacity="\.\d+" stroke="rgba\([\d,.]+\)" stroke-width="[\d.]+" fill-rule="evenodd" d="[MmLlz\d .-]+"\/><path fill="rgb\(\d+,\d+,\d+\)" fill-rule="evenodd" d="[MmLlz\d .-]+"\/><\/svg>$/, f);
    assert.equal(/filter|<script|href|<image|url\(|on\w+=|<style|<use|foreignObject|data:/i.test(svg), false, f);
  }
});
// Two paths since 2026-11-13: the body (the whole outline of the ship, low tone, edge line) under the detail (the bright plates, full tone). One path was the detail alone, about a third of the ship.
test('a silhouette is two paths in the faction colours (the body under the detail), no filter, no script, no external reference', () => {
  const svg = readFileSync(join(hulls, '11379.svg'), 'utf8');
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="[-\d ]+"><path fill="rgb\(55,165,240\)" fill-opacity="\.\d+" stroke="rgba\(100,210,255,\.95\)"/);
  assert.match(svg, /\/><path fill="rgb\(55,165,240\)" fill-rule="evenodd" d="/);
  assert.equal((svg.match(/<path/g) ?? []).length, 2);
  assert.equal(/filter|<script|href|<image|url\(|on\w+=/i.test(svg), false);
  assert.ok(statSync(join(hulls, '11379.svg')).size < 40_000);
});
test('the render and the icon URLs are the image server only, with the fixed sizes; a bad id gives none', () => {
  assert.equal(renderUrl(11379), 'https://images.evetech.net/types/11379/render?size=512');
  assert.equal(iconUrl(2977), 'https://images.evetech.net/types/2977/icon?size=64');
  assert.equal(iconUrl(0), null); assert.equal(renderUrl(NaN), null);
  assert.equal(validTypeId(2 ** 31), true); assert.equal(validTypeId(2 ** 31 + 1), false);
  for (const u of [silhouetteUrl(587)!, renderUrl(587)!, iconUrl(587)!]) assert.ok(IMAGE_SRC.some((re) => re.test(u)), u);
  for (const bad of ['https://evil.example/types/1/icon?size=64', 'http://images.evetech.net/types/1/icon?size=64', 'https://images.evetech.net/types/1/icon?size=64&x=1', 'https://images.evetech.net.evil.example/types/1/icon?size=64', 'hulls/../x.svg', 'data:image/svg+xml,x', '//images.evetech.net/types/1/icon?size=64'])
    assert.equal(IMAGE_SRC.some((re) => re.test(bad)), false, bad);
});
test('the saved hull mode: the silhouette by default, the render only when saved as such, and a storage that throws is the default', () => {
  const data = new Map<string, string>();
  const st = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
  assert.equal(readHullMode(st), 'silhouette');
  saveHullMode(st, 'render'); assert.equal(data.get(HULL_MODE_KEY), 'render'); assert.equal(readHullMode(st), 'render');
  saveHullMode(st, 'silhouette'); assert.equal(readHullMode(st), 'silhouette');
  data.set(HULL_MODE_KEY, 'junk'); assert.equal(readHullMode(st), 'silhouette');
  assert.equal(readHullMode(undefined), 'silhouette');
  const boom = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); } };
  assert.equal(readHullMode(boom), 'silhouette');
  assert.doesNotThrow(() => saveHullMode(boom, 'render'));
});

// ---- tip placement ----
const sq = (x: number, y: number, s: number): Box => ({ l: x - s / 2, r: x + s / 2, t: y - s / 2, b: y + s / 2 });
/** The boxes of a ring (counts per tier) at ring edge R and centre (cx, cy), from the plugin's own layout. */
function layoutBoxes(R: number, cx: number, cy: number, n: Record<Tier, number>): Array<{ a: number; tier: Tier; i: number; box: Box }> {
  const lay = ringLayout(n);
  const out: Array<{ a: number; tier: Tier; i: number; box: Box }> = [];
  for (const tier of ['high', 'mid', 'low', 'rig'] as const) lay.angles[tier].forEach((a, i) => {
    const g = a * Math.PI / 180, rad = tier === 'rig' ? RIG_R : MAIN_R, size = tier === 'rig' ? RIG_BOX : lay.main;
    out.push({ a, tier, i, box: sq(cx + Math.sin(g) * rad * R, cy - Math.cos(g) * rad * R, size * R) });
  });
  return out;
}
const HAWK_N = { high: 5, mid: 5, low: 2, rig: 3 };
const ringBoxes = (R: number, cx: number, cy: number): Array<{ a: number; box: Box }> => layoutBoxes(R, cx, cy, HAWK_N);

// ---- the ring layout: one band per group, no two chips touch, however many slots ----
const FITS: Array<[string, Record<Tier, number>]> = [
  ['Hawk 5/5/2 + 3', HAWK_N], ['4/3/2 + 2', { high: 4, mid: 3, low: 2, rig: 2 }], ['7/7/7 + 3', { high: 7, mid: 7, low: 7, rig: 3 }], ['8/8/8 + 3', { high: 8, mid: 8, low: 8, rig: 3 }],
  ['8/6/7 + 3', { high: 8, mid: 6, low: 7, rig: 3 }], ['one slot each', { high: 1, mid: 1, low: 1, rig: 1 }], ['high only', { high: 6, mid: 0, low: 0, rig: 0 }], ['mid and low only', { high: 0, mid: 4, low: 3, rig: 0 }],
];
for (const [name, n] of FITS) for (const R of [300, 526]) {
  test(`ring layout ${name} at R=${R}: no two chip boxes overlap, every chip on its band radius, the main band inside .305 .. .465 and the rig band inside .16 .. .29`, () => {
    const lay = ringLayout(n);
    assert.ok(lay.main <= MAIN_BOX && lay.main >= 0.02);
    const boxes = layoutBoxes(R, 0, 0, n);
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) assert.equal(overlap(boxes[i]!.box, boxes[j]!.box), false, `${boxes[i]!.tier}${boxes[i]!.i} (${boxes[i]!.a}) and ${boxes[j]!.tier}${boxes[j]!.i} (${boxes[j]!.a}) overlap`);
    for (const b of boxes) {
      const cx = (b.box.l + b.box.r) / 2, cy = (b.box.t + b.box.b) / 2;
      assert.ok(Math.abs(Math.hypot(cx, cy) - (b.tier === 'rig' ? RIG_R : MAIN_R) * R) < 1e-6, 'one radius per band');
      const half = (b.box.r - b.box.l) / 2 * Math.SQRT2, rad = Math.hypot(cx, cy);
      if (b.tier === 'rig') assert.ok(rad - half >= 0.16 * R - 0.5 && rad + half <= 0.29 * R, `rig ${rad - half} .. ${rad + half}`);
      else assert.ok(rad - half >= 0.305 * R - 0.5 && rad + half <= 0.465 * R, `main ${rad - half} .. ${rad + half}`);
    }
  });
}
// Over-fit imports (more modules than any hull has slots): the chips give way down to a tiny edge, they never overlap.
for (const [name, n] of [['16/8/8 + 3', { high: 16, mid: 8, low: 8, rig: 3 }], ['20/8/8 + 3', { high: 20, mid: 8, low: 8, rig: 3 }], ['40 high', { high: 40, mid: 0, low: 0, rig: 0 }]] as Array<[string, Record<Tier, number>]>) for (const R of [300, 526]) {
  test(`ring layout ${name} at R=${R}: the chips shrink and no two chip boxes overlap`, () => {
    const boxes = layoutBoxes(R, 0, 0, n);
    assert.ok(ringLayout(n).main < 0.06, 'shrunk');
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) assert.equal(overlap(boxes[i]!.box, boxes[j]!.box), false, `${boxes[i]!.tier}${boxes[i]!.i} and ${boxes[j]!.tier}${boxes[j]!.i}`);
  });
}
for (const [name, n] of FITS) test(`ring layout ${name}: the RIG label (on the track) touches no chip`, () => {
  const lay = ringLayout(n);
  if (n.rig === 0) { assert.equal(lay.labels.rig, undefined); return; }
  const g = lay.labels.rig! * Math.PI / 180, lx = LABEL_R * Math.sin(g), ly = -LABEL_R * Math.cos(g);
  assert.ok(Math.abs(lay.labels.rig! - 252) <= 45, 'beside the rigs');
  for (const tier of ['high', 'mid', 'low', 'rig'] as const) lay.angles[tier].forEach((a, i) => {
    const r = tier === 'rig' ? RIG_R : MAIN_R, sz = tier === 'rig' ? RIG_BOX : lay.main, ag = a * Math.PI / 180, cx = r * Math.sin(ag), cy = -r * Math.cos(ag);
    const gap = Math.max(Math.abs(cx - lx) - (sz + LABEL_W) / 2, Math.abs(cy - ly) - (sz + LABEL_H) / 2);
    assert.ok(gap > 0, `${tier}${i} at ${a} is touched by the RIG label at ${lay.labels.rig} (gap ${gap.toFixed(3)})`);
  });
});
test('ring layout: the high group is centred on top, groups follow clockwise with equal gaps, the labels sit in the middle of their group', () => {
  const lay = ringLayout({ high: 8, mid: 8, low: 8, rig: 3 });
  const mean = (a: number[]): number => a.reduce((x, y) => x + y, 0) / a.length;
  assert.ok(Math.abs(mean(lay.angles.high)) < 0.2, 'high centred on top');
  assert.ok(Math.abs(lay.labels.high! - 0) < 0.2);
  const gap = (a: number[], b: number[]): number => b[0]! - a[a.length - 1]!;
  const step = lay.angles.high[1]! - lay.angles.high[0]!;
  const g1 = gap(lay.angles.high, lay.angles.mid) - step, g2 = gap(lay.angles.mid, lay.angles.low) - step, g3 = (lay.angles.high[0]! + 360) - lay.angles.low[7]! - step;
  assert.ok(Math.abs(g1 - g2) < 0.3 && Math.abs(g2 - g3) < 0.3 && g1 >= 13.8, `gaps ${g1} ${g2} ${g3}`);
  assert.ok(Math.abs(lay.labels.mid! - mean(lay.angles.mid)) < 0.2 && Math.abs(lay.labels.low! - mean(lay.angles.low)) < 0.2);
  const small = ringLayout(HAWK_N);
  assert.equal(small.main, MAIN_BOX, 'a small fit keeps the full chip');
  assert.equal(ringLayout({ high: 0, mid: 0, low: 0, rig: 0 }).angles.high.length, 0);
});

test('tip placement: the tip touches nothing but free space, stays in the stage and keeps off every other slot (the Hawk at the owner pane, ring 526)', () => {
  const R = 526, cx = 295, cy = 263, stage: Box = { l: 0, t: 0, r: 590, b: 526 };
  const slots = ringBoxes(R, cx, cy);
  const toggle: Box = { l: 8, t: 8, r: 100, b: 30 }, bar: Box = { l: cx - 140, r: cx + 140, t: 530, b: 560 };
  let placed = 0;
  for (const s of slots) {
    const tip = { w: 112, h: 34 };
    const p = placeTip({ slot: s.box, tip, stage, avoid: [...slots.filter((o) => o !== s).map((o) => o.box), toggle, bar], angle: s.a });
    if (!p.clear) continue;
    placed++;
    const cxs = (s.box.l + s.box.r) / 2, cys = (s.box.t + s.box.b) / 2;
    const box: Box = { l: cxs + p.tx - 56, r: cxs + p.tx + 56, t: cys + p.ty - 17, b: cys + p.ty + 17 };
    assert.equal(overlap(box, s.box), false, 'not on its own slot');
    for (const o of slots) if (o !== s) assert.equal(overlap(box, o.box), false, `covers a neighbour at ${o.a}`);
    assert.equal(overlap(box, toggle), false); assert.equal(overlap(box, bar), false);
    assert.ok(box.l >= stage.l && box.r <= stage.r && box.t >= stage.t && box.b <= stage.b, 'inside the stage');
  }
  assert.equal(placed, slots.length, 'every slot of the Hawk finds a place at this size');
});
test('tip placement: a crowded stage (the 160 px floor) has no clear place for some tips, but a least-cost place is shown (empty chips are cheaper than filled ones, the controls cost most)', () => {
  const R = 160, cx = 90, cy = 80, stage: Box = { l: 0, t: 0, r: 180, b: 160 };
  const slots = ringBoxes(R, cx, cy);
  let hardOnes = 0;
  for (const s of slots) {
    const avoid = slots.filter((o) => o !== s).map((o, k) => ({ ...o.box, w: k % 2 === 0 ? 0.5 : 3 }));
    const p = placeTip({ slot: s.box, tip: { w: 80, h: 30 }, stage, avoid, angle: s.a });
    assert.ok(p.show, 'a tip that fits the stage is always shown');
    if (!p.clear) hardOnes++;
  }
  assert.ok(hardOnes > 0, 'some tips cannot be placed clear at the 160 px floor');
  const tiny: Box = { l: 0, t: 0, r: 60, b: 40 };
  assert.equal(placeTip({ slot: sq(30, 20, 20), tip: { w: 112, h: 34 }, stage: tiny, avoid: [], angle: 0 }).show, false, 'a stage too small for the tip shows none');
  // least cost: two candidate places, one over an empty chip (cheap), one over a filled chip and one over the controls; the empty chip is taken
  const stage2: Box = { l: 0, t: 0, r: 120, b: 40 };
  const slot = sq(60, 20, 24);
  const cheap: Box = { l: 0, t: 0, r: 40, b: 40, w: 0.5 }, dear: Box = { l: 80, t: 0, r: 120, b: 40, w: 30 };
  const p = placeTip({ slot, tip: { w: 36, h: 30 }, stage: stage2, avoid: [cheap, dear], angle: 90 });
  assert.ok(p.show && !p.clear && p.tx < 0, `took the cheap side: ${JSON.stringify(p)}`);
});
test('tip placement: a tip with no clear place stands within max(12 px, .08 R) of its slot (8/6/8 at ring 240, a stage as wide as the ring, and the Hawk at 280)', () => {
  for (const [n, R, tw] of [[{ high: 8, mid: 6, low: 8, rig: 3 }, 240, 90], [HAWK_N, 280, 90], [{ high: 8, mid: 8, low: 8, rig: 3 }, 240, 100]] as Array<[Record<Tier, number>, number, number]>) {
    const cx = R / 2 + 20, cy = R / 2 + 40, stage: Box = { l: 0, t: 0, r: R + 40, b: R + 60 };
    const slots = layoutBoxes(R, cx, cy, n);
    const maxGap = Math.max(12, 0.08 * R);
    for (const s of slots) {
      const avoid = slots.filter((o) => o !== s).map((o) => ({ ...o.box, w: 0.5 }));      // every other chip empty: covering one is cheap, so the tip stays near
      const p = placeTip({ slot: s.box, tip: { w: tw, h: 26 }, stage, avoid, angle: s.a, maxGap });
      if (!p.show) continue;
      const sx = (s.box.l + s.box.r) / 2, sy = (s.box.t + s.box.b) / 2;
      const tipBox: Box = { l: sx + p.tx - tw / 2, r: sx + p.tx + tw / 2, t: sy + p.ty - 13, b: sy + p.ty + 13 };
      const gapX = Math.max(0, tipBox.l - s.box.r, s.box.l - tipBox.r), gapY = Math.max(0, tipBox.t - s.box.b, s.box.t - tipBox.b);
      assert.ok(Math.max(gapX, gapY) <= maxGap + 1.5, `${s.tier}${s.i} gap ${Math.max(gapX, gapY).toFixed(1)} > ${maxGap.toFixed(1)}`);
    }
  }
});
test('tip placement: with no clear place the tip stays within the max gap and covers an empty chip rather than a filled one', () => {
  const stage: Box = { l: 0, t: 0, r: 400, b: 200 };
  const slot = sq(200, 100, 24);
  const ring: Box[] = [sq(200 + 40, 100, 30), sq(200, 100 - 40, 30), sq(200, 100 + 40, 30), sq(200 + 40, 100 - 30, 30), sq(200 + 40, 100 + 30, 30), sq(200 - 40, 100 - 30, 30), sq(200 - 40, 100 + 30, 30), sq(200 - 40, 100, 30)].map((b, k) => ({ ...b, w: k === 7 ? 0.5 : 3 }));
  const p = placeTip({ slot, tip: { w: 60, h: 24 }, stage, avoid: ring, angle: 90, maxGap: 12 });
  assert.ok(p.show && !p.clear);
  const box: Box = { l: 200 + p.tx - 30, r: 200 + p.tx + 30, t: 100 + p.ty - 12, b: 100 + p.ty + 12 };
  assert.ok(overlap(box, ring[7]!), `took the empty chip: ${JSON.stringify(p)}`);
  assert.equal(ring.slice(0, 7).some((r) => overlap(box, r)), false, 'and no filled one');
  const gapX = Math.max(0, box.l - slot.r, slot.l - box.r), gapY = Math.max(0, box.t - slot.b, slot.t - box.b);
  assert.ok(Math.max(gapX, gapY) <= 12 + 1.5, `gap ${Math.max(gapX, gapY)}`);
});
test('tip placement: outward first (a slot on the right puts its tip to the right when there is room), tier labels are avoided when possible', () => {
  const stage: Box = { l: 0, t: 0, r: 1000, b: 1000 };
  const slot = sq(700, 500, 48);
  const p = placeTip({ slot, tip: { w: 100, h: 20 }, stage, avoid: [], angle: 90 });
  assert.ok(p.clear && p.tx > 0 && Math.abs(p.ty) < 1, JSON.stringify(p));
  const label: Box = { l: 740, r: 860, t: 480, b: 520 };
  const q = placeTip({ slot, tip: { w: 100, h: 20 }, stage, avoid: [], soft: [label], angle: 90 });
  assert.equal(overlap({ l: 700 + q.tx - 50, r: 700 + q.tx + 50, t: 500 + q.ty - 10, b: 500 + q.ty + 10 }, label), false, 'went round the label');
  const r = placeTip({ slot, tip: { w: 100, h: 20 }, stage, avoid: [{ l: 0, t: 0, r: 1000, b: 1000 }], soft: [label], angle: 90 });
  assert.equal(r.clear, false);
  assert.equal(r.show, true, 'but a place that covers least is shown');
});

// ---- the CSS group `hull` (board-hull-icons-2026-11-07.html): the bands, as numbers ----
const css = readFileSync(join(PLUGIN_ROOT, 'static', 'main.css'), 'utf8');
const hullCss = css.slice(css.indexOf('/* --- fm group: hull'), css.indexOf('/* --- fm group: rail'));
test('the hull group follows the ring group and puts every main slot group on one band (.385) and the rigs on another (.215), boxes clear of the dotted track', () => {
  assert.ok(css.indexOf('fm group: ring') < css.indexOf('fm group: hull'), 'hull overrides ring');
  assert.ok(/\.fm-ring\{--fm-sr:calc\(var\(--fm-ring\) \* \.385\);--fm-rr:calc\(var\(--fm-ring\) \* \.215\);--fm-ss:calc\(var\(--fm-ring\) \* var\(--fm-sk,\.092\)\);--fm-rs:calc\(var\(--fm-ring\) \* \.07\)\}/.test(hullCss), 'bands fixed, main chip size from --fm-sk (the plugin lowers it for big hulls)');
  // box corners: main band .385 -/+ .092 * 0.7071 = .320 .. .450; rig band .215 +/- .07 * 0.7071 = .165 .. .265; the track is .29 .. .305 (ring group) and the outer circle .465
  assert.ok(0.385 - 0.092 * Math.SQRT1_2 > 0.305 && 0.385 + 0.092 * Math.SQRT1_2 < 0.465);
  assert.ok(0.215 + 0.07 * Math.SQRT1_2 < 0.29 && 0.215 - 0.07 * Math.SQRT1_2 > 0.16);
  assert.ok(/transparent 0 58%,#000 58\.4% 60\.6%/.test(css), 'the dotted track is still at .29 to .305');
  assert.ok(/\.fm-ring-disc\{inset:3\.5%\}/.test(css), 'the outer circle is still at .465');
});
test('the hull picture stays inside the rig band; the tier labels sit outside the outer circle, the RIG label on the track', () => {
  assert.ok(/\.fm-hull\{[^}]*width:calc\(var\(--fm-ring\) \* \.32\);height:calc\(var\(--fm-ring\) \* \.32\)/.test(hullCss));
  assert.ok(0.215 - 0.07 * Math.SQRT1_2 >= 0.16, 'the rig box corner is outside the hull circle');
  assert.ok(/\.fm-tier-l\{--fm-lr:calc\(var\(--fm-ring\) \* \.5\)\}/.test(hullCss));
  assert.ok(/\.fm-tier-l\[data-tier="r"\]\{--fm-lr:calc\(var\(--fm-ring\) \* \.3\)/.test(hullCss));
});
test('icons are invisible until loaded and the chip keeps its size; one tip at a time, placed by the plugin', () => {
  assert.ok(/\.fm-mico\{position:absolute;[^}]*opacity:0;/.test(hullCss));
  assert.ok(/\.fm-mico\.is-pic\{opacity:1\}/.test(hullCss));
  assert.ok(/\.fm-slot:hover \.fm-slot-nm,\.fm-slot:focus-visible \.fm-slot-nm,\.fm-slot\.is-hot \.fm-slot-nm\{display:none\}/.test(hullCss));
  assert.ok(/\.fm-slot\.is-tip \.fm-slot-nm\{display:block;[^}]*translate\(calc\(-50% \+ var\(--tx,0px\)\),calc\(-50% \+ var\(--ty,0px\)\)\)/.test(hullCss));
});
test('the picture switch sits above the ring and moves with it; pressed and focused look different; the light scheme darkens the silhouette; the glow takes the faction colour; the chip decorations scale with the chip', () => {
  assert.ok(/\.fm-stage\{padding-top:42px\}/.test(hullCss) && !/fm-hull-note\)\{padding-top/.test(hullCss), 'the stage top does not change when the render note appears (the ring does not jump)');
  assert.ok(/\.fm-hull-note\{display:none;position:absolute;left:calc\(100% \+ 8px\)/.test(hullCss) && /@container fmst \(min-width:520px\)\{\.fm-hull-note\{display:block\}\}/.test(hullCss), 'the note stands beside the switch on a wide stage, over nothing');
  assert.ok(/\.fm-hull-mode\.is-down\{text-decoration:line-through/.test(hullCss), 'the Render part is struck through when the render is not available');
  assert.ok(/\.fm-ring\.is-dense \.fm-slot:not\(\.is-pic\)::after\{display:none\}/.test(hullCss), 'a shrunk chip drops the tier letter');
  assert.ok(/\.fm-slot\.is-bad::before\{right:calc\(var\(--fm-ss\) \* -\.08\);top:calc\(var\(--fm-ss\) \* -\.08\);width:clamp\(8px,calc\(var\(--fm-ss\) \* \.45\),13px\)/.test(hullCss), 'the over-fit badge scales with the chip');
  assert.ok(/\.fm-hull-pick\{position:absolute;left:50%;bottom:calc\(100% \+ 14px\)/.test(hullCss), 'above the ring, clear of the HIGH label');
  assert.ok(/\.fm-hull-mode\[aria-pressed="true"\]\{background:color-mix\(in srgb,var\(--fm-own\) 26%/.test(hullCss) && /\.fm-hull-mode:focus-visible\{outline:2px solid/.test(hullCss));
  assert.ok(/\.fm\[data-scheme="light"\] \.fm-hull-img\.is-sil\{filter:brightness\(/.test(hullCss));
  assert.ok(/var\(--fm-fc,var\(--fm-own\)\)/.test(hullCss));
  for (const f of new Set(Object.values(index))) assert.ok(hullCss.includes(`.fm-hull-img[data-faction="${f}"]{--fm-fc:rgb(`), `a glow colour for ${f}`);
  for (const f of new Set(Object.values(index))) assert.ok(DATA_VALUES['data-faction']!.includes(f), `${f} is an allowed data-faction value`);
  assert.ok(hullCss.includes('.fm-slot{font-size:clamp(7px,calc(var(--fm-ss) * .34),14px)}'), 'the marker text follows the chip');
  assert.ok(/\.fm-chg\{width:clamp\(7px,calc\(var\(--fm-ss\) \* \.36\),16px\)/.test(hullCss));
  assert.ok(/\.fm-slot\.is-pic::after\{left:1px;top:1px;padding:0 1px;[^}]*font-size:clamp\(6px/.test(hullCss), 'a small tier plate on an icon');
});
test('no hull picture rule loads anything: no url() in the group', () => {
  assert.equal(/url\(/.test(hullCss), false);
});

// ---- no loose islands: every piece of a silhouette is a large piece, or lies in / touches one ----
/** The pieces of a generated file (`M x y l dx dy ... z` runs of its paths; `part` picks the body, the detail or both) as lists of points on the file's grid. */
function piecesOf(file: string, part: 'body' | 'detail' | 'all' = 'all'): Array<Array<[number, number]>> {
  const ds = [...readFileSync(join(hulls, file), 'utf8').matchAll(/\sd="([^"]+)"/g)].map((m) => m[1]!);
  assert.equal(ds.length, 2, 'the body and the detail');
  const d = part === 'body' ? ds[0]! : part === 'detail' ? ds[1]! : ds.join('');
  const out: Array<Array<[number, number]>> = [];
  for (const run of d.split('M').slice(1)) {
    const nums = run.replace(/z/g, '').split('l').join(' ').match(/-?\d+/g)!.map(Number);
    let x = nums[0]!, y = nums[1]!; const pts: Array<[number, number]> = [[x, y]];
    for (let i = 2; i + 1 < nums.length; i += 2) { x += nums[i]!; y += nums[i + 1]!; pts.push([x, y]); }
    out.push(pts);
  }
  return out;
}
const boxOf = (p: Array<[number, number]>): Box => ({ l: Math.min(...p.map((q) => q[0])), r: Math.max(...p.map((q) => q[0])), t: Math.min(...p.map((q) => q[1])), b: Math.max(...p.map((q) => q[1])) });
const inPoly = (pt: [number, number], poly: Array<[number, number]>): boolean => {
  let c = false;
  for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) { const [xa, ya] = poly[a]!, [xb, yb] = poly[b]!; if ((ya > pt[1]) !== (yb > pt[1]) && pt[0] < (xb - xa) * (pt[1] - ya) / (yb - ya) + xa) c = !c; }
  return c;
};
const distToPoly = (pt: [number, number], poly: Array<[number, number]>): number => {
  let m = Infinity;
  for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) {
    const [xa, ya] = poly[b]!, [xb, yb] = poly[a]!, dx = xb - xa, dy = yb - ya, L = dx * dx + dy * dy;
    const t = L === 0 ? 0 : Math.max(0, Math.min(1, ((pt[0] - xa) * dx + (pt[1] - ya) * dy) / L));
    m = Math.min(m, Math.hypot(pt[0] - xa - t * dx, pt[1] - ya - t * dy));
  }
  return m;
};
for (const [id, name] of [[11379, 'the Hawk'], [641, 'the Megathron'], [29266, 'type 29266']] as const) {
  test(`hull ${id} (${name}): no island lies outside every large piece (a piece is large, inside a large piece, or within 2% of the ship's longer side of one)`, () => {
    let pieces = piecesOf(`${id}.svg`).map((pts) => ({ pts, b: boxOf(pts) }));
    const area = (b: Box): number => (b.r - b.l) * (b.b - b.t);
    const max = Math.max(...pieces.map((p) => area(p.b)));
    const large = pieces.filter((p) => area(p.b) >= 0.014 * max);   // the generator measures the boxes before it simplifies the outlines (a little larger)
    const all = boxOf(pieces.flatMap((p) => p.pts));
    const reach = 0.02 * Math.max(all.r - all.l, all.b - all.t);
    assert.ok(large.length >= 1 && pieces.length > large.length, 'a ship with some detail');
    for (const p of pieces) {
      if (large.includes(p)) continue;
      const near = large.some((L) => p.pts.some((pt) => inPoly(pt, L.pts) || distToPoly(pt, L.pts) <= reach));
      assert.ok(near, `an island at ${Math.round(p.b.l)},${Math.round(p.b.t)} (${Math.round(p.b.r - p.b.l)} x ${Math.round(p.b.b - p.b.t)}) touches no large piece`);
    }
  });
}

// ---- the whole ship: the body is the outline of the hull, the detail only a part of it ----
// Report of 2026-11-13: "the silhouettes cut the ships oddly". A file held the detail alone (the brightest third of the ship's pixels), so a hull was loose plates with no outline.
/** The filled area of a list of pieces under the even-odd rule (the tracer turns holes the other way round, so the signed areas add up). */
function filledArea(pieces: Array<Array<[number, number]>>): number {
  let sum = 0;
  for (const p of pieces) for (let a = 0, b = p.length - 1; a < p.length; b = a++) sum += (p[b]![0] * p[a]![1] - p[a]![0] * p[b]![1]) / 2;
  return Math.abs(sum);
}
test('every hull is a whole ship: the body is there, the detail covers 5% to 45% of its area and stays inside its box', () => {
  for (const id of Object.keys(index)) {
    const body = piecesOf(`${id}.svg`, 'body'), detail = piecesOf(`${id}.svg`, 'detail');
    const a = filledArea(body), d = filledArea(detail);
    assert.ok(a > 0 && d >= 0.05 * a && d <= 0.45 * a, `${id}: the detail is ${(d / a).toFixed(3)} of the body`);
    const b = boxOf(body.flat()), e = boxOf(detail.flat());
    assert.ok(e.l >= b.l && e.r <= b.r && e.t >= b.t && e.b <= b.b, `${id}: a detail piece lies outside the body's box`);
  }
});
// Regression (2026-11-13): a detached part of the ship (89649, the Outrider) kept its body piece, but one of its detail plates was dropped as a speck because the generator measured "belongs to the ship" against the large pieces only.
test('the Outrider (89649) keeps every detail plate of its detached part: 116 sub-paths in the detail path, as in the web file', () => {
  const svg = readFileSync(join(hulls, '89649.svg'), 'utf8');
  const detail = [...svg.matchAll(/ d="([^"]+)"/g)][1][1];
  assert.equal((detail.match(/M/g) ?? []).length, 116);
});
