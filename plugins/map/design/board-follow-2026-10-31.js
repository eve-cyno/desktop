/* Board script for plugin-map-follow.html. Board only, not ported: draws the static SVG stand-in canvas from a synthetic layout
   and writes the board markup. The plugin draws the same on its canvas; the panels are the real plugin markup. */
(function () {
'use strict';
const $m = document.getElementById('boards');
const ico = (n, c) => `<svg class="map-ico ${c || ''}" aria-hidden="true"><use href="#map-i-${n}"/></svg>`;
const hi = (i, c) => `<svg class="i ${c || ''}" aria-hidden="true"><use href="#i-${i}"/></svg>`;
const sec = v => `<span class="map-sec" data-s="${String(Math.max(0, Math.round(v * 10))).padStart(2, '0')}">${v.toFixed(1)}</span>`;
const secR = (a, b) => a === b ? sec(a) : `${sec(a)} to ${sec(b)}`;
const pin = (n, st) => `<i class="pf-pin" style="${st}">${n}</i>`;
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

function rng(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const NA = 'Ashkar Brolan Cavell Dorrin Eshun Falken Garreth Halvik Irren Jorvan Kelmar Lothis Marrek Nerith Orlane Pavir Quell Rasten Sorvik Tamarr Ulven Vessen Wyrth Xandar Yorlen Zeval Alvot Bresk Corvan Dethil Elmor Fenrik Gavrin Hosk Ilvar Jessen Korvath Lenwick Morrow Nattar Oskel Prevost Ruvane Selkar Torrin Urvash Velmar Wenlock Yarrow Zelden'.split(' ');
const NB = 'Amrel Boskin Calder Dunmar Evrin Faldor Grimal Hestor Iskand Jarrow Kestrel Lurien Mordan Norvik Ostrel Pellar Quorrin Rhaden Sevren Tolliv Uldran Verik Wystan Yelmar'.split(' ');
const REG = [
  { n: 'Delve', lo: 0.0, hi: 0.0, w: 6 }, { n: 'Querious', lo: 0.0, hi: 0.4, w: 5 }, { n: 'Period Basis', lo: 0.0, hi: 0.0, w: 4 },
  { n: 'Cloud Ring', lo: 0.0, hi: 0.0, w: 4 }, { n: 'Tribute', lo: 0.0, hi: 0.2, w: 3 }, { n: 'Catch', lo: 0.0, hi: 0.5, w: 2 }, { n: 'Tenal', lo: 0.0, hi: 0.0, w: 1 }
];
const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/* scene: nodes on a jittered grid, gates to right/down/diagonal neighbours, border systems get 0-2 stubs outward */
function scene(o) {
  const r = rng(o.seed), nodes = [], grid = {}, edges = [];
  const dx = (o.w - 2 * o.px) / (o.cols - 1), dy = (o.h - 2 * o.py) / (o.rows - 1);
  let k = 0;
  for (let j = 0; j < o.rows; j++) for (let i = 0; i < o.cols; i++) {
    const b = i === 0 || j === 0 || i === o.cols - 1 || j === o.rows - 1;
    if (!b && r() < 0.12) continue;
    grid[i + ',' + j] = nodes.length;
    nodes.push({ i, j, b, x: o.px + i * dx + (r() - .5) * dx * .32, y: o.py + j * dy + (r() - .5) * dy * .32, name: NA[(k++ * 7 + o.seed) % NA.length], sec: o.sec ? o.sec(r) : 0 });
  }
  nodes.forEach((n, a) => {
    [[1, 0, .86], [0, 1, .86], [1, 1, .1]].forEach(([di, dj, p]) => {
      const t = grid[(n.i + di) + ',' + (n.j + dj)];
      if (t !== undefined && r() < p) edges.push([a, t]);
    });
  });
  const stubs = [], cx = o.w / 2, cy = o.h / 2;
  if (o.nbs && o.nbs.length) {
    nodes.forEach((n, a) => {
      if (!n.b || r() < 0.1) return;
      let vx = n.i === 0 ? -1 : n.i === o.cols - 1 ? 1 : 0, vy = n.j === 0 ? -1 : n.j === o.rows - 1 ? 1 : 0;
      const l = Math.hypot(vx, vy); vx /= l; vy /= l;
      const c = r() < (o.two || .3) ? 2 : 1;
      for (let q = 0; q < c; q++) {
        const ang = c === 1 ? 0 : (q ? .42 : -.42), ca = Math.cos(ang), sa = Math.sin(ang);
        stubs.push({ node: n, a, dx: vx * ca - vy * sa, dy: vx * sa + vy * ca, th: Math.atan2(n.y - cy, n.x - cx) });
      }
    });
    stubs.sort((p, q) => p.th - q.th);
    const tot = o.nbs.reduce((s, x) => s + x.w, 0); let acc = 0, ri = 0;
    stubs.forEach((s, idx) => {
      while (ri < o.nbs.length - 1 && idx >= (acc + o.nbs[ri].w) / tot * stubs.length) { acc += o.nbs[ri].w; ri++; }
      s.reg = o.nbs[ri].n; s.there = NB[(idx * 5 + o.seed) % NB.length];
      s.tsec = Math.min(o.nbs[ri].hi, o.nbs[ri].lo + (idx % 3) * 0.1);
    });
  }
  return { nodes, edges, stubs, o };
}

/* mark placement: one mark per cluster of border systems that lead to the same region; system labels never move; marks step outward
   along the stub, then sideways; a mark that finds no free place joins the "+N" overflow mark */
function place(S, opt) {
  const o = S.o, W = o.w, H = o.h, merge = o.merge || 120, stub = o.stub || 30;
  const lab = []; S.nodes.forEach(n => { lab.push({ x: n.x + 6, y: n.y - 9, w: n.name.length * 6 + 6, h: 17 }); lab.push({ x: n.x - 7, y: n.y - 7, w: 14, h: 14 }); });
  const cl = [];
  S.stubs.forEach(s => {
    const f = cl.find(c => c.reg === s.reg && c.m.some(t => Math.hypot(t.node.x - s.node.x, t.node.y - s.node.y) < merge));
    if (f) f.m.push(s); else cl.push({ reg: s.reg, m: [s] });
  });
  const placed = [{ x: 4, y: H - 34, w: 168, h: 30 }], marks = [], over = [];
  cl.forEach(c => {
    const s = c.m[0], n = s.node, cnt = c.m.length, w = Math.round(c.reg.length * 6.2 + 12 + 16 + 4 + (cnt > 1 ? 24 : 0));
    let ok = null;
    for (const ext of [0, 18, 36, 54]) for (const sh of [0, 26, -26, 52, -52]) {
      const len = stub + ext, ex = n.x + s.dx * len - s.dy * sh, ey = n.y + s.dy * len + s.dx * sh;
      const left = s.dx > .35 ? ex : s.dx < -.35 ? ex - w : ex - w / 2, top = s.dy > .35 ? ey : s.dy < -.35 ? ey - 20 : ey - 10;
      const rc = { x: left, y: top, w, h: 20 };
      if (rc.x < 4 || rc.y < 4 || rc.x + w > W - 4 || rc.y + 20 > H - 4) continue;
      const pad = { x: rc.x - 3, y: rc.y - 3, w: rc.w + 6, h: rc.h + 6 };
      if (lab.some(b => hit(pad, b)) || placed.some(b => hit(pad, b))) continue;
      ok = { rc, ex, ey }; break;
    }
    if (ok) { placed.push(ok.rc); marks.push({ reg: c.reg, cnt, rc: ok.rc, ex: ok.ex, ey: ok.ey, s, c }); c.m.forEach((t, i) => { if (i) t.tick = true; }); }
    else over.push(c);
  });
  return { marks, over, lab };
}

/* render the stage: SVG (gates, stubs, systems, labels, rings) + HTML marks over it */
function stage(S, P, x) {
  x = x || {};
  const o = S.o, w = o.w, h = o.h, hv = x.hover, kb = x.kb, cur = x.current;
  let g = '';
  S.edges.forEach(([a, b]) => { const p = S.nodes[a], q = S.nodes[b]; g += `<line class="g" x1="${p.x.toFixed(1)}" y1="${p.y.toFixed(1)}" x2="${q.x.toFixed(1)}" y2="${q.y.toFixed(1)}"/>`; });
  const mk = {}; P.marks.forEach(m => m.c.m.forEach(t => mk[S.stubs.indexOf(t)] = m));
  S.stubs.forEach((s, i) => {
    const m = mk[i], n = s.node; let ex, ey, on = '';
    if (m && m.s === s) { ex = m.ex; ey = m.ey; } else if (m) { ex = n.x + s.dx * 14; ey = n.y + s.dy * 14; } else { ex = n.x + s.dx * 14; ey = n.y + s.dy * 14; }
    if (m && hv && m.reg === hv) on = ' on';
    g += `<line class="g${on}" x1="${n.x.toFixed(1)}" y1="${n.y.toFixed(1)}" x2="${ex.toFixed(1)}" y2="${ey.toFixed(1)}"/>`;
    if (!(m && m.s === s)) g += `<circle cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="2" class="g${on}" style="fill:var(--map-surface)"/>`;
  });
  S.nodes.forEach(n => { g += `<circle cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="4.2" style="fill:var(--map-sec-${String(Math.max(0, Math.round(n.sec * 10))).padStart(2, '0')})"/>`; });
  (x.rings || []).forEach(i => { const n = S.nodes[i]; g += `<circle class="mring" cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="8.2"/>`; });
  S.nodes.forEach((n, i) => { const hl = x.hl === i; g += `<text class="lb${hl ? ' hl' : ''}" x="${(n.x + (hl ? 16 : 7)).toFixed(1)}" y="${(n.y + 4).toFixed(1)}">${n.name}</text>`; });
  if (x.hl !== undefined) { const n = S.nodes[x.hl]; g += `<circle class="hl1" cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="10"/><circle class="hl2" cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="15"/>`; }
  if (x.follow) {
    const n = S.nodes[x.follow.node], c = x.follow.state === 'paused' ? 'rt p' : x.follow.state === 'offline' ? 'rt o' : 'rt', d = 13, e = 8;
    const px = n.x.toFixed(1), py = n.y.toFixed(1);
    const L = (sx, sy) => `M${(n.x + sx * d).toFixed(1)} ${(n.y + sy * (d - e)).toFixed(1)}V${(n.y + sy * d).toFixed(1)}H${(n.x + sx * (d - e)).toFixed(1)}`;
    g += `<path class="${c}" d="${L(-1, -1)}${L(1, -1)}${L(1, 1)}${L(-1, 1)}"/>`;
  }
  let htm = '';
  P.marks.forEach((m, i) => {
    const r = m.rc, label = m.cnt > 1 ? `${esc(m.reg)} <b>x${m.cnt}</b>` : esc(m.reg);
    const aria = `${m.reg}, ${m.cnt} ${m.cnt > 1 ? 'gates' : 'gate'}. Open region`;
    htm += `<button class="map-mk${hv === m.reg ? ' hv' : ''}${kb === m.reg ? ' kb' : ''}"${cur === m.reg ? ' aria-current="true"' : ''} style="left:${r.x.toFixed(0)}px;top:${r.y.toFixed(0)}px" aria-label="${aria}">${label}${ico('next')}</button>`;
  });
  if (P.over.length) { const regs = [...new Set(P.over.map(c => c.reg))].length; htm += `<button class="map-mk more" style="left:8px;bottom:8px" aria-label="${regs} more ${regs > 1 ? 'regions' : 'region'}. Open the list">+${regs} more ${regs > 1 ? 'regions' : 'region'}${ico('next')}</button>`; }
  (x.pins || []).forEach(p => { htm += pin(p[0], `left:${p[1]}px;top:${p[2]}px`); });
  (x.pinMark || []).forEach(([n, reg]) => { const m = P.marks.find(q => q.reg === reg); if (m) htm += pin(n, `left:${(m.rc.x - 9).toFixed(0)}px;top:${(m.rc.y - 12).toFixed(0)}px`); else if (reg === 'over') htm += pin(n, 'left:-1px;bottom:26px'); });
  if (x.follow && !x.follow.noTag) { const n = S.nodes[x.follow.node], t = x.follow.state; htm += `<span class="map-st" style="position:absolute;left:${(n.x + 16).toFixed(0)}px;top:${(n.y - 28).toFixed(0)}px;z-index:2;background:var(--map-surface);color:var(--map-text);border-color:var(--map-text)">${ico(t === 'paused' ? 'pause' : t === 'offline' ? 'power' : 'target')}${esc(x.follow.name)}${t === 'paused' ? ' (paused)' : t === 'offline' ? ' (offline)' : ''}</span>`; }
  if (x.recenter) htm += `<button class="map-btn sm map-recenter" data-t="recenter">${ico('target')}Recenter</button>`;
  return `<div class="map-stage" style="width:${w}px;height:${h}px"><svg class="map-svg" width="${w}" height="${h}" role="img" aria-label="${x.alt || 'Region map'}">${g}</svg>${htm}</div>`;
}

/* the bar */
function bar(sel, press, opt) {
  opt = opt || {};
  const tab = (t, s) => `<button class="map-tab" role="tab" aria-selected="${s}">${t}</button>`;
  const btn = (k, t, ic, n, pn) => `<button class="map-btn" aria-pressed="${press === k}">${pn ? pin(pn, 'right:-6px;top:-9px') : ''}${ico(ic)}${t}${n !== undefined ? `<span class="map-n">${n}</span>` : ''}</button>`;
  return `<div class="map-bar"><div class="map-tabs" role="tablist">${tab('New Eden', sel === 0)}${tab('Regions', sel === 1)}${tab('Distance', false)}${opt.region ? tab(opt.region, sel === 3) : ''}</div>
<label class="map-search">${ico('search')}<input type="search" placeholder="Find a system" aria-label="Find a system"></label>
<div class="map-tools">${opt.links !== undefined ? btn('links', 'Links', 'links', opt.links) : ''}${btn('layers', 'Layers', 'layers', 3)}${btn('route', 'Route', 'route')}${btn('chars', 'Characters', 'user', opt.chars, opt.pinChars)}</div></div>`;
}
function frame(theme, inner, title, h) {
  inner = inner.replace('<div class="map-main">', `<div class="map-main" style="height:${h || 470}px">`);
  return `<div class="pf-frame bd-frame" data-bd-theme="${theme}">${title ? `<p class="pf-tt">${title}</p>` : ''}<div class="map" data-scheme="${theme}" data-t="map">${inner}</div></div>`;
}

/* ---------- region links panel ---------- */
function groupsOf(S) {
  const m = {}; S.stubs.forEach(s => { (m[s.reg] = m[s.reg] || []).push(s); });
  return Object.keys(m).map(r => ({ reg: r, g: m[r], lo: Math.min(...m[r].map(s => s.tsec)), hi: Math.max(...m[r].map(s => s.tsec)) })).sort((a, b) => b.g.length - a.g.length || a.reg.localeCompare(b.reg));
}
function linksPanel(o) {
  // o: scope, back (depth, 0 = disabled), groups [{reg,g,lo,hi}], open {reg}, current {reg, idx}, kb {id}, pins
  const P = o.pins || {};
  const gates = o.groups.reduce((s, g) => s + g.g.length, 0);
  let list = '';
  o.groups.forEach((g, gi) => {
    const op = o.open === g.reg, id = 'g' + gi;
    let rows = '';
    if (op) rows = `<ul class="map-gates" aria-label="Gates to ${esc(g.reg)}">` + g.g.map((s, i) => {
      const cu = o.current && o.current.reg === g.reg && o.current.idx === i;
      const kbd = o.kb === 'r' + gi + '-' + i ? ' map-kb' : '';
      return `<li><button class="map-gate-row${kbd}"${cu ? ' aria-current="true"' : ''}>${gi === 0 && i === 0 && P.gate ? pin(P.gate, 'left:-14px;top:5px') : ''}<span class="t">${esc(s.node.name)} to <b>${esc(s.there)}</b></span>${sec(s.tsec)}${cu ? ico('pin') : '<span></span>'}</button></li>`;
    }).join('') + '</ul>';
    list += `<li class="map-group" data-open="${op ? 1 : 0}" data-t="link-group"><button class="map-group-open${o.kb === 'o' + gi ? ' map-kb' : ''}" aria-label="Open ${esc(g.reg)}">${gi === 0 && P.open ? pin(P.open, 'left:-16px;top:8px') : ''}<span class="map-group-name">${esc(g.reg)}</span><span class="map-group-meta">${secR(g.lo, g.hi)}<span>${g.g.length} ${g.g.length === 1 ? 'gate' : 'gates'}</span></span></button>
<button class="map-ib${o.kb === 'x' + gi ? ' map-kb' : ''}" aria-expanded="${op}" aria-label="${op ? 'Hide' : 'Show'} gates to ${esc(g.reg)}">${gi === 0 && P.exp ? pin(P.exp, 'right:-16px;top:5px') : ''}${ico('chev')}</button>${rows}</li>`;
  });
  const back = `<div class="map-nav pf-rel">${P.back ? pin(P.back, 'left:-16px;top:5px') : ''}<button class="map-back${o.kb === 'back' ? ' map-kb' : ''}" ${o.back ? 'aria-label="Back, ' + o.back + ' in the stack"' : 'aria-disabled="true" aria-label="Back, nothing to go back to"'}>${ico('back')}Back${o.back ? `<span class="map-n">${o.back}</span>` : ''}</button><span class="map-where">${esc(o.scope)}</span></div>`;
  if (!o.groups.length) return `<aside class="map-side" aria-label="Region links">${back}<div class="map-h">Region links</div>
<p class="map-empty" role="status" data-t="links-empty">${ico('spiral')}<b>No gate leaves this region</b>Systems here have no gate to another region. The map shows gates only.</p></aside>`;
  return `<aside class="map-side pf-rel" aria-label="Region links">${back}<div class="map-h">Region links</div>
<div class="map-sum pf-rel">${P.sum ? pin(P.sum, 'left:-16px;top:3px') : ''}<b>${gates}</b> ${gates === 1 ? 'gate' : 'gates'} to <b>${o.groups.length}</b> ${o.groups.length === 1 ? 'region' : 'regions'}</div>
<ul class="map-groups">${list}</ul></aside>`;
}

/* ---------- boards scaffolding ---------- */
let bid = 0;
function board(cap, sub, tag, body, notes, w) {
  const id = ++bid;
  return `<section class="board pf-board"><div class="cap"><b>${cap}</b><span>${sub}</span><span class="tag ice">${tag}</span></div><div class="art" style="width:${w || 1280}px">${body}${notes ? `<ol class="pf-notes">${notes.map(n => `<li>${n}</li>`).join('')}</ol>` : ''}</div></section>`;
}
function sectionHead(id, n, t, p) { return `<div class="pf-sec" id="${id}"><span class="eb">Board ${n}</span><h2>${t}</h2><p>${p}</p></div>`; }
const fix = (sel) => sel;
let out = '';

/* ======================= BOARD 1: REGION LINKS ======================= */
out += sectionHead('b1', 1, 'Region links', 'Spec 12.1. The region tab gets a Links panel (same card style as the layer list) and clickable border marks on the map. Frames are the real plugin markup; the map is a static stand-in. Synthetic layout: Fountain is drawn with sample system names and a sample neighbour split, not its real gates.');
const crowd = { w: 942, h: 470, cols: 9, rows: 5, px: 96, py: 66, seed: 11, stub: 30, merge: 130, two: .45, nbs: REG, sec: r => r() < .15 ? 0.1 : 0 };
const SC = scene(crowd), PC = place(SC, crowd), GC = groupsOf(SC);
[['dark', 'dark'], ['light', 'light']].forEach(([th], ti) => {
  const hvReg = 'Tribute';
  const st = stage(SC, PC, { hover: hvReg, alt: 'Fountain, sample layout', pinMark: ti === 0 ? [[6, 'Delve'], [7, 'Catch'], [8, hvReg]] : [] });
  const inner = bar(3, 'links', { region: 'Fountain', links: GC.reduce((s, g) => s + g.g.length, 0) }) + `<div class="map-main">${st}${linksPanel({ scope: 'Fountain', back: 3, groups: GC, open: GC[0].reg, kb: ti ? 'o2' : '', pins: ti === 0 ? { back: 1, sum: 2, open: 3, exp: 4, gate: 5 } : {} })}</div>`;
  const notes = ti === 0 ? [
    '<b>Back (1)</b> is first in the panel: 28px high, icon 16px, label "Back", the stack depth in the .map-n pill (1 to 20). Empty stack: dashed border, dim text, still focusable (aria-disabled), never hidden, so the layout does not jump.',
    '<b>Summary (2)</b> reuses .map-sum: "24 gates to 7 regions". Plural and singular follow the count.',
    '<b>Group row (3)</b> is the .map-layer card shape: 8px padding, 1px line, 2px radius, name 600 weight with ellipsis, then range and count. One button opens the neighbour at its nearest border system.',
    '<b>Expander (4)</b> is a separate 28px .map-ib with aria-expanded, so open and expand never share a click. The chevron turns 180 degrees; with reduced motion it flips without the transition.',
    '<b>Gate rows</b> "<system here> to <system there>", neighbour system in 600 weight, its security chip right, 28px minimum height, 2px gap. A click highlights that system in the neighbour region.',
    '<b>Border mark (6)</b>: a 20px button, 1px --map-own outline (ring 3:1), --map-surface fill, region name 11px, a 12px chevron. Same region within 130px merges into one mark with "x3". The gate line is the existing --map-gate line (2:1) carried out to the mark.',
    '<b>Collision (7)</b>: system labels never move. A mark tries 3 distances along the gate line, then 2 sideways shifts of 26px, each checked against every label box and every placed mark with a 3px margin. No place left: the gate keeps its line and a short end tick, and the count joins the "+N more regions" mark (see the narrow board).',
    '<b>Hover (8)</b>: the mark takes --map-raised, its gate line turns --map-own at 2px, and the matching group in the panel is the same name. Hover never moves anything.',
    '<b>Keyboard order</b>: tab strip (arrow keys inside), search, Links, Layers, Route, Characters, then the marks clockwise from the top left (Enter opens that region), then the panel: Back, then per group the open button, the expander, and the gate rows when open. Marks come before the panel because the stage is first in the DOM. Escape in a gate list returns to its expander.',
    '<b>Light theme</b>: the same markup. Two ported values change: --map-gate #aab3c6 gives 1.59:1 on the light ground and fails the 2:1 line rule, #8b95ad gives 2.27:1; --map-ring #e5640c gives 2.58:1 and fails 3:1, #c85208 gives 3.40:1. See the tokens table.'
  ] : null;
  const pair = board(ti === 0 ? 'Region links, Fountain, crowded (dark)' : 'Region links, Fountain, crowded (light)', ti === 0 ? 'the stage fits 7 neighbouring regions and ' + SC.stubs.length + ' border gates; first group expanded, Tribute hovered' : 'same state, light ThemeInfo; keyboard focus ring on the third group', 'Follow-up', `<div class="pf-one">${frame(th, inner)}</div>`, notes);
  out += pair;
});

/* narrow pane: overflow mark */
{
  const o = { w: 317, h: 400, cols: 4, rows: 5, px: 56, py: 58, seed: 11, stub: 28, merge: 90, two: .45, nbs: REG, sec: r => 0 };
  const S = scene(o), P = place(S, o), G = groupsOf(S);
  const mk = th => frame(th, bar(3, 'links', { region: 'Fountain', links: S.stubs.length }).replace('Characters', 'Chars') + `<div class="map-main">${stage(S, P, { alt: 'Fountain narrow', pinMark: th === 'dark' ? [[9, 'over']] : [] })}${linksPanel({ scope: 'Fountain', back: 20, groups: G, open: null })}</div>`, th === 'dark' ? 'Dark, narrow stage' : 'Light, narrow stage', 400);
  out += board('Region links, narrow stage and a full Back stack', 'Fountain in a 317px stage: marks that find no place join "+N more regions"; Back shows 20', 'Follow-up', `<div class="pf-pair">${mk('dark')}${mk('light')}</div>`, [
    '<b>Overflow mark (9)</b> is a dashed-outline mark at the bottom left (8px from both edges): "+N more regions". It opens the Links panel scrolled to the first region that has no mark. Its count is regions, not gates.',
    'Every gate still draws its line and a 2px end tick, so no border is invisible; the panel list always carries the full set.',
    'Back with 20: the pill reads "20". The 21st push drops the oldest entry silently; the control shows no warning.',
    'Under 480px wide the plugin already stacks the side panel under the stage (45% of the pane at most, scrolling); the order of Tab stops does not change.'
  ]);
}

/* neighbour region: highlight + Back */
{
  const o = { w: 317, h: 400, cols: 4, rows: 5, px: 60, py: 58, seed: 23, stub: 30, merge: 300, two: .1, nbs: [{ n: 'Fountain', lo: 0, hi: 0, w: 8 }, { n: 'Tribute', lo: 0, hi: 0.2, w: 1 }], sec: r => 0 };
  const S = scene(o), P = place(S, o), G = groupsOf(S);
  const f = G.findIndex(g => g.reg === 'Fountain'); const gi = G[f];
  const entry = gi.g[0].a;
  const mk = th => frame(th, bar(3, 'links', { region: 'Delve', links: S.stubs.length }).replace('Characters', 'Chars') + `<div class="map-main">${stage(S, P, { hl: entry, current: 'Fountain', alt: 'Delve, entry system highlighted', pins: th === 'dark' ? [[10, S.nodes[entry].x + 18, S.nodes[entry].y - 26]] : [] })}${linksPanel({ scope: 'Delve', back: 1, groups: G, open: 'Fountain', current: { reg: 'Fountain', idx: 0 }, pins: th === 'dark' ? { back: 11 } : {} })}</div>`, th === 'dark' ? 'Dark' : 'Light', 400);
  out += board('Region links, after a gate click: highlight and Back', 'the neighbour region opens with the entry system highlighted; the origin group is open and its gate is marked current', 'Follow-up', `<div class="pf-pair">${mk('dark')}${mk('light')}</div>`, [
    '<b>Highlight (10)</b>: two rings in --map-own around the neighbour system (solid 2px at r10, dashed 1px at r15) and its name in 700 weight with the halo. The marker ring stays the orange single ring, so a marked and highlighted system reads as both. Contrast on the ground: dark 6.81:1, light 3.71:1.',
    'The highlight stays until the next click, Back, or a region change by hand. It is not a hover and it is not cleared by pan or zoom. It is drawn above markers and below the hover card.',
    '<b>Back (11)</b> now shows 1. Back restores region, tab and highlight, so from here it returns to Fountain with its group open as it was.',
    'The origin region group opens by itself and its gate row carries aria-current plus the pin icon. Colour is not the only cue: raised ground, bold system names and the icon.',
    'The mark back to the origin region has aria-current and a 2px underline in --map-own, so "where I came from" is told apart from the other marks.'
  ]);
}

/* empty + back disabled */
{
  const S = { nodes: [], edges: [], stubs: [], o: { w: 317, h: 400 } };
  const o = { w: 317, h: 400, cols: 4, rows: 4, px: 60, py: 60, seed: 5, nbs: null, sec: r => 0 };
  const S2 = scene(o), P2 = place(S2, o);
  const mk = th => frame(th, bar(3, 'links', { region: 'Wormhole sample', links: 0 }).replace('Characters', 'Chars') + `<div class="map-main">${stage(S2, P2, { alt: 'Wormhole region sample' })}${linksPanel({ scope: 'Wormhole sample', back: 0, groups: [], pins: {} })}</div>`, th === 'dark' ? 'Dark' : 'Light', 400);
  out += board('Region links, a region with no gate to another region', 'wormhole space or a dead end: an empty state, never an error; Back disabled with an empty stack', 'Follow-up', `<div class="pf-pair">${mk('dark')}${mk('light')}</div>`, [
    'Empty state reuses .map-empty (dashed border, centred): a spiral icon, the title "No gate leaves this region" and one sentence. It carries role="status" and is not red; nothing failed.',
    'No marks and no stubs are drawn; the Links button count reads 0 and the button stays enabled so the panel can explain itself.',
    'Back is disabled (dashed outline, aria-disabled, label "Back, nothing to go back to") when the stack is empty. It remains in the tab order.',
    'A system without a gate to another region inside a region that has other borders simply has no mark; there is no per-system empty state.'
  ]);
}

/* regions overview */
{
  const mkc = (name, n, st, bor) => {
    const b = bor ? `<div class="map-borders" aria-label="Borders of ${name}">${bor}</div>` : '';
    return `<li class="map-region-w${st === 'sel' ? '' : ''}" data-sel="${st === 'sel' ? 1 : 0}"><button class="map-region${st === 'kb' ? ' map-kb' : ''}"><b>${name}</b><span>${n}</span></button>${b}</li>`;
  };
  const m = (t, c) => `<button class="map-mk">${t}${c ? ` <b>x${c}</b>` : ''}${ico('next')}</button>`;
  const names = ['Aridia', 'Black Rise', 'Branch', 'Catch', 'Cloud Ring', 'Curse', 'Delve', 'Deklein', 'Domain', 'Esoteria', 'Etherium Reach', 'Geminate'];
  const card = (i, th) => {
    const nm = names[i];
    if (nm === 'Delve') return `<li class="map-region-w hv"><button class="map-region"><b>Delve</b><span>35</span></button><div class="map-borders">${m('Fountain', 6)}${m('Querious', 4)}${m('Period Basis', 3)}${m('Tenal', 2)}${m('Catch')}</div></li>`;
    if (nm === 'Curse') return `<li class="map-region-w" data-sel="1"><button class="map-region" aria-current="true"><b>Curse</b><span>28</span><span class="map-mk" style="position:static;border:0;background:none;height:auto;padding:0">3</span></button><div class="map-borders">${m('Venal')}${m('Providence', 2)}${m('Branch')}</div></li>`;
    return `<li class="map-region-w"><button class="map-region"><b>${nm}</b><span>${20 + (i * 7) % 30}</span></button></li>`;
  };
  const mk = th => frame(th, bar(1, null, {}) + `<div class="map-main"><div class="map-stage" style="width:589px;height:400px;background:var(--map-bg)"><ul class="map-regions" style="grid-template-columns:repeat(2,1fr)" data-t="region-list">${names.map((x, i) => card(i, th)).join('')}</ul></div></div>`, th === 'dark' ? 'Dark' : 'Light', 400);
  out += board('Regions overview: borders for the hovered and the selected region only', 'two cards show their neighbours as marks (Delve hovered, Curse selected); every other card is unchanged', 'Follow-up', `<div class="pf-pair">${mk('dark')}${mk('light')}</div>`, [
    'The shipped Regions tab is a picker list of regions, so the border marks live inside the card: they appear on hover, on keyboard focus inside the card, and on the selected card, and nowhere else. At most two cards carry marks at once.',
    'Marks are the same .map-mk component, set in flow (position static) below the card row, 4px gap, wrapping. A card with more than 5 neighbours shows 5 and the rest stay in the Links panel after opening the region.',
    'A mark in the overview opens the neighbour directly (and pushes Back). The card itself still opens its own region. The card and its marks are separate buttons, so no button is nested in a button.',
    'Keyboard: Tab goes card, then its marks (only while the card is hovered, focused or selected), then the next card. Marks leave the tab order when the card is none of the three.',
    'The selected card has the --map-own border and the --map-raised ground, plus aria-current on its button. Hover alone uses the same border; the selected one keeps the raised ground.',
    'If the overview becomes a drawn map of regions later, the rule carries over unchanged: the mark is drawn at the gate line, only for the hovered or selected region.'
  ]);
}

/* spec table */
out += `<section class="board pf-board"><div class="cap"><b>Region links, measurements and keys</b><span>what the port copies</span><span class="tag ice">Follow-up</span></div><div class="art" style="width:1280px"><div class="pf-pad"><table class="pf-tbl"><thead><tr><th>Part</th><th>Spacing and size</th><th>States</th><th>Keys</th></tr></thead><tbody>
<tr><td>Border mark <code>.map-mk</code></td><td>20px high, padding 0 5px 0 6px, gap 4px, icon 12px, text 11px, count 10px mono; 1px outline, 2px radius (host theme radius). Distance node to mark 30px, then 18px steps, shift 26px. Hit area 20px by the mark width plus 4px of invisible padding each side (touch is not a target of this plugin).</td><td>rest, hover (raised ground, gate line in --map-own 2px), keyboard focus (2px --map-own outline, 1px offset), current (2px underline), overflow (dashed outline)</td><td>Tab (clockwise), Enter or Space opens the region</td></tr>
<tr><td>Group row <code>.map-group</code></td><td>Card 1px line, 2px radius, open button padding 8px, name then meta with 3px gap, expander 28px square with 4px right margin. Gate rows: list padding 4px, row min height 28px, padding 3px 6px 3px 10px, gap 2px between rows.</td><td>rest, hover (surface), focus (inset 2px outline), open (chevron up), current gate (raised ground + pin icon)</td><td>Tab to open button, Tab to expander, Space or Enter on the expander toggles, Tab into gate rows, Enter opens a gate</td></tr>
<tr><td>Back <code>.map-back</code></td><td>28px high, padding 0 10px 0 6px, icon 16px, gap 6px, depth pill min 16px (10.5px text). Panel gap 12px below.</td><td>enabled, disabled (dashed, aria-disabled), focus</td><td>Tab, Enter. No global shortcut in v1 (decided: no global key in v1).</td></tr>
<tr><td>Highlight ring</td><td>Solid ring r10, 2px; dashed ring r15, 1px, 3px dash 3px gap; label 12px 700 with 3px halo. The orange marker ring r8.2 is untouched.</td><td>on until next click, Back or manual region change</td><td>none (a canvas state)</td></tr>
<tr><td>Contrast rules</td><td>Gate line and stub: --map-gate against the ground, 2:1 min. Mark outline and rings: --map-own or --map-ring, 3:1 min. Mark text --map-text on --map-surface above 6:1 in both themes.</td><td>computed values in the tokens table</td><td></td></tr>
</tbody></table></div></div></section>`;

/* ======================= BOARD 2: CHARACTERS ======================= */
out += sectionHead('b2', 2, 'Characters box', 'Spec 12.2 and 12.3. A third box beside Layers and Route; the rows are names (portraits on the map and on the Regions cards come with board 4). One side panel at a time, like Layers and Route. Location comes only from the followed character; the service never returns it.');
const CH = (name, state, o) => ({ name, state, ...(o || {}) });
function charLi(c, kb, pn) {
  const f = c.follow ? 1 : 0;
  let line = '', act = '';
  const L = (ic, t) => `<span class="map-char-line">${ico(ic)}<span>${t}</span></span>`;
  switch (c.state) {
    case 'followed': line = L('target', `Following. <b style="font-weight:600;color:var(--map-text)">${c.sys}</b>`); break;
    case 'paused': line = L('pause', `Paused. Last at <b style="font-weight:600;color:var(--map-text)">${c.sys}</b>`); act = `<button class="map-btn sm" data-t="recenter">${ico('target')}Recenter</button>`; break;
    case 'online': line = L('pin', `${c.sys}`); break;
    case 'offline': line = L('power', `offline. Last in <b style="font-weight:600;color:var(--map-text)">${c.sys}</b>`); break;
    case 'reauth': line = L('key', 'Sign in again to allow location'); act = `<button class="map-btn sm" data-t="reauth">${ico('key')}Sign in</button>`; break;
    case 'retry': line = L('alert', `Location not updated. Showing <b style="font-weight:600;color:var(--map-text)">${c.sys}</b>. ${c.why}`); break;
    case 'plain': line = ''; break;
  }
  const dis = c.state === 'reauth';
  return `<li class="map-layer map-char" data-state="${c.state}" data-follow="${f}">${pn ? pin(pn, 'left:-16px;top:10px') : ''}<button class="map-char-main${kb ? ' map-kb' : ''}" role="radio" aria-checked="${!!f}"${dis ? ' aria-disabled="true"' : ''} aria-label="${esc(c.name)}"><span class="map-char-name"><span class="map-char-dot" aria-hidden="true"></span><span title="${esc(c.name)}">${esc(c.name)}</span></span>${line}</button>${act}</li>`;
}
function activeBtn(o) {
  // o: on, who, dis, why
  if (o.dis) return `<button class="map-active" aria-pressed="false" aria-disabled="true">${ico('window')}<b>Active</b><small>${o.why}</small></button>`;
  return `<button class="map-active${o.kb ? ' map-kb' : ''}" aria-pressed="${!!o.on}">${o.pin ? pin(o.pin, 'left:-16px;top:12px') : ''}${ico('window')}<b>Active</b><small>${o.on ? (o.who ? 'Following ' + esc(o.who) + ', the character of the active EVE window' : 'Follows the character of the active EVE window') : 'Follow the character of the active EVE window'}</small></button>`;
}
const note = (ic, t) => `<p class="map-note" role="status">${ico(ic)}<span>${t}</span></p>`;
function charPanel(o) {
  let h = `<aside class="map-side" aria-label="Characters"><div class="map-h">Characters</div>`;
  if (o.top) h += o.top;
  if (o.active) h += o.active;
  if (o.notes) h += o.notes;
  if (o.list) h += `<div class="map-sub">Follow</div><ul class="map-layers" role="radiogroup" aria-label="Follow a character">${o.list}</ul>`;
  if (o.empty) h += o.empty;
  return h + '</aside>';
}
function grantRow(ic, name, desc, st) {
  // st: ok | denied | revoked
  const t = st === 'ok' ? 'Allowed' : st === 'denied' ? 'Not allowed' : 'Revoked';
  return `<li class="map-grant"><b>${name}</b>${st === 'ok' ? '' : `<button class="map-btn sm" data-t="ask-again">${ico('lock')}Ask again</button>`}<span class="d">${desc}</span><span class="map-st${st === 'ok' ? ' ok' : ''}">${ico(st === 'ok' ? 'check' : 'lock')}${t}</span></li>`;
}

/* map for the characters boards: region tab, Characters open */
const C2 = { w: 942, h: 470, cols: 9, rows: 5, px: 96, py: 66, seed: 41, stub: 30, merge: 130, two: .1, nbs: REG.slice(0, 3), sec: r => 0 };
const S2 = scene(C2), P2 = place(S2, C2);
const fnode = S2.nodes.findIndex(n => n.i === 4 && n.j === 2) >= 0 ? S2.nodes.findIndex(n => n.i === 4 && n.j === 2) : 10;
[['dark', 'followed'], ['light', 'paused']].forEach(([th, st], ti) => {
  const sys = S2.nodes[fnode].name;
  const list = charLi(CH('Kara Voss', st, { follow: 1, sys }), false, ti === 0 ? 4 : 3) + charLi(CH('Dren Halvor', 'online', { sys: 'Jorvan' })) + charLi(CH('Ilse Marrow', 'offline', { sys: 'Torrin' })) + charLi(CH('Tamsin Rook', 'reauth'));
  const panel = charPanel({ active: activeBtn({ on: false, pin: ti === 0 ? 3 : 0 }), list, top: '' });
  const fx = S2.nodes[fnode];
  const stg = stage(S2, P2, { follow: { node: fnode, state: st, name: 'Kara Voss' }, recenter: st === 'paused', alt: 'Region map with a followed character', pins: ti === 0 ? [[2, fx.x - 22, fx.y - 22]] : [[1, fx.x + 120, fx.y - 40], [2, 792, 4]] });
  const inner = bar(3, 'chars', { region: 'Fountain', links: S2.stubs.length, chars: 4, pinChars: ti === 0 ? 1 : 0 }) + `<div class="map-main">${stg}${panel.replace('<aside class="map-side"', '<aside class="map-side pf-rel"')}</div>`;
  const notes = ti === 0 ? [
    '<b>Characters box (1)</b> is the third tool button after Layers and Route (Links comes first in a region): icon user, label "Characters", count of listed characters. One side panel at a time, the same shared panel.',
    '<b>Followed system (2)</b>: four corner brackets around the node (arms 8px, r13, 2px, --map-text) plus a name tag (surface fill, 1px --map-text outline, target icon). A different shape from the orange marker ring and from the dashed highlight rings, so none of the three is told apart by colour alone.',
    '<b>Active (3)</b> is a full-width toggle (aria-pressed), 44px high, window icon, title and one line of state; first in the panel, then the list.',
    '<b>Followed row (4)</b>: the Layers row shape, 8px padding, 1px line, 2px radius; name 600 weight with ellipsis (full name in title and accessible name); selected row has the --map-own border, the raised ground and a filled radio dot. The state line sits under the name.',
    'The name on the tag is the character name the host passes to the map (spec 12.3). Board 2 shows no portrait; spec 12.5 adds the thumbnails on the map and the Regions cards (board 4), where this name tag is replaced by the thumbnail and its tip.',
    'The map announces "Following Kara Voss in Fountain" once, politely, when the followed character changes; jumps inside a region are silent.',
    '<b>Keyboard order</b>: tab strip, search, Links, Layers, Route, Characters, marks (clockwise), then the panel: Active, then the character list as one radio group (Tab enters the checked radio, arrow keys move, Space chooses), then per-row actions (Recenter or Sign in) after their radio.',
    '<b>List order</b>: followed, then online by name, then offline by name, then those that need sign-in. The order does not change while the user hovers or tabs.'
  ] : [
    '<b>Paused tag (1)</b>: follow stops on a manual pan, a manual region change or a link click. Brackets turn dashed (3 on, 2 off) and --map-text-muted, the tag reads "(paused)" with a pause icon, and the row shows "Paused. Last at ...".',
    '<b>Recenter in the stage (2)</b>: surface button, 10px from the top and right edges, target icon. It resumes follow, switches to the followed system region if needed and makes the followed system the default route "from" again. It leaves the stage when follow runs.',
    '<b>Recenter in the row (3)</b>: the same action as a 26px button in the followed row, so it is reachable from the panel as well.',
    'The stage button is after the marks and before the panel in Tab order, so a keyboard user who panned by arrow keys meets it first.',
    'A hand-set route "from" is kept through jumps; the Route panel notes it (not shown here).',
    'Paused is not an error: no warning colour, no alert role; the pause icon and the word carry it. Dashed --map-text-muted on the light ground: 5.0:1 or better.'
  ];
  out += board(ti === 0 ? 'Characters box, following (dark)' : 'Characters box, follow paused with Recenter (light)', ti === 0 ? 'region tab, the character is followed and marked; list with online, offline and sign-in rows' : 'a manual pan paused follow; Recenter in the stage and in the row', 'Follow-up', `<div class="pf-one">${frame(th, inner)}</div>`, notes);
});

/* state sheets */
function sheet(theme, cells, extraCls) {
  return `<div class="pf-sheet ${theme === 'light' ? 'light' : ''}" style="background:${theme === 'light' ? '#c9ced9' : '#0d1017'}">` + cells.map(c => `<div class="pf-cell bd-frame" data-bd-theme="${theme}"><p class="pf-tt">${c[0]}</p><div class="map" data-scheme="${theme}" style="height:auto">${c[1]}</div></div>`).join('') + '</div>';
}
['dark', 'light'].forEach(th => {
  const sysA = 'Jorvan', sysB = 'Torrin';
  const cells = [
    ['Following, with others', charPanel({ active: activeBtn({ on: false }), list: charLi(CH('Kara Voss', 'followed', { follow: 1, sys: 'Orlane' })) + charLi(CH('Dren Halvor', 'online', { sys: sysA })) + charLi(CH('Joric Venn', 'online', { sys: 'Kelmar' })) })],
    ['Paused after a manual pan', charPanel({ active: activeBtn({ on: false }), list: charLi(CH('Kara Voss', 'paused', { follow: 1, sys: 'Orlane' })) + charLi(CH('Dren Halvor', 'online', { sys: sysA })) })],
    ['Offline, sign-in, retry', charPanel({ active: activeBtn({ on: false }), list: charLi(CH('Ilse Marrow', 'offline', { follow: 1, sys: sysB })) + charLi(CH('Tamsin Rook', 'reauth')) + charLi(CH('Pell Askar', 'retry', { sys: 'Marrek', why: 'The service is busy. Trying again.' })) + charLi(CH('Ora Lind', 'retry', { sys: 'Quell', why: 'Too many requests. Trying again.' })) })],
    ['Active window mode', charPanel({ active: activeBtn({ on: true, who: 'Dren Halvor' }), list: charLi(CH('Kara Voss', 'online', { sys: 'Orlane' })) + charLi(CH('Dren Halvor', 'followed', { follow: 1, sys: sysA })) + charLi(CH('Joric Venn', 'online', { sys: 'Kelmar' })) })],
    ['Active window with no known character', charPanel({ active: activeBtn({ on: true, who: 'Dren Halvor' }), notes: note('alert', '<b>Active window has no character.</b> Still following Dren Halvor. This happens on the character selection screen or for a character that is not added to the host.'), list: charLi(CH('Kara Voss', 'online', { sys: 'Orlane' })) + charLi(CH('Dren Halvor', 'followed', { follow: 1, sys: sysA })) })],
    ['Long names, many characters', charPanel({ active: activeBtn({ on: false }), list: charLi(CH('Bythlak the second of the Nine Rivers', 'followed', { follow: 1, sys: 'Orlane' })) + charLi(CH('Bythlak', 'online', { sys: 'Kelmar' })) + charLi(CH('BythlakJr', 'online', { sys: 'Marrek' })) + charLi(CH('Anselm Vreeland-Okonkwo-Hartmann', 'offline', { sys: 'Quell' })) + charLi(CH('Dren Halvor', 'offline', { sys: 'Torrin' })) + charLi(CH('Tamsin Rook', 'reauth')) + charLi(CH('Pell Askar', 'reauth')) })],
    ['No character added', charPanel({ active: activeBtn({ on: false }), empty: `<p class="map-empty" role="status"><b>No characters to follow</b>Add a character in the host's Characters page. The box lists only characters the host has.</p>` })],
    ['Pending: a request is open', charPanel({ active: activeBtn({ dis: true, why: 'Waiting for permission' }), notes: note('lock', '<b>Waiting for permission.</b> The host is asking. The map works as before until you answer.'), empty: '' })]
  ];
  const notes = th === 'dark' ? [
    'Panel width is the shipped side panel: 272px, 12px padding, 12px gap between blocks (Active, notes, list). Rows 6px apart. The list scrolls inside the panel, never the Active button.',
    '<b>Active button</b> is a toggle (aria-pressed): off = "Follow the character of the active EVE window"; on = "Following Dren Halvor, the character of the active EVE window", the name changing with the window. When no EVE window is active (another app) it keeps the last character and says nothing new.',
    '<b>Offline</b>: the row keeps its last system and the word "offline" with a power icon; it is still followable and the map shows the dotted brackets at the last system. It is not an error and carries no warning colour.',
    '<b>Sign in again to allow location</b>: row dimmed to 70%, radio disabled (aria-disabled, so it stays readable), button "Sign in" opens the host re-authorisation. The map has no sign-in flow of its own.',
    '<b>Retry note</b> (rate limit or 5xx): the last system is kept and the row says what happens: "Location not updated. Showing Marrek. The service is busy. Trying again." The wording names the cause class, never a code.',
    '<b>Active window with no character</b> is a note block above the list (dashed 1px, 16px icon, role="status"). The box never lists a character the host has no vault entry for.',
    'Long names: one line, ellipsis, full name in title and aria-label. Look-alike names stay readable because the list shows the full name, unlike the top bar chip.',
    'The list rows are radios in one group; Home and End move to the first and last row; typing a letter jumps by first letter.'
  ] : null;
  out += board(th === 'dark' ? 'Characters box, states (dark)' : 'Characters box, states (light)', 'followed, paused, offline, sign-in, retry note, active mode, active window without a character, long names, empty, pending', 'Follow-up', sheet(th, cells), notes);
});

['dark', 'light'].forEach(th => {
  const cells = [
    ['Not allowed: all three denied', charPanel({ notes: note('lock', '<b>Not allowed.</b> The map needs these to follow a character. The rest of the map works.'), empty: `<ul class="map-grants" data-t="grants">${grantRow('', 'Characters', 'The names of your characters', 'denied')}${grantRow('', 'Location', 'Where a character is now (ESI)', 'denied')}${grantRow('', 'Windows', 'Which EVE window is active', 'denied')}</ul>` })],
    ['Only Characters denied', charPanel({ notes: note('lock', '<b>No character list.</b> Without names the box cannot list anyone.'), empty: `<ul class="map-grants">${grantRow('', 'Characters', 'The names of your characters', 'denied')}${grantRow('', 'Location', 'Where a character is now (ESI)', 'ok')}${grantRow('', 'Windows', 'Which EVE window is active', 'ok')}</ul>` })],
    ['Only Location denied (revoked later)', charPanel({ active: activeBtn({ dis: true, why: 'Needs location' }), notes: note('lock', '<b>Location is not allowed.</b> Characters are listed but cannot be followed.'), list: charLi({ name: 'Kara Voss', state: 'plain' }) + charLi({ name: 'Dren Halvor', state: 'plain' }), empty: `<ul class="map-grants">${grantRow('', 'Location', 'Where a character is now (ESI)', 'revoked')}</ul>` })],
    ['Only Windows denied', charPanel({ active: activeBtn({ dis: true, why: 'Needs window access' }), list: charLi(CH('Kara Voss', 'followed', { follow: 1, sys: 'Orlane' })) + charLi(CH('Dren Halvor', 'online', { sys: 'Jorvan' })), empty: `<ul class="map-grants">${grantRow('', 'Windows', 'Which EVE window is active', 'denied')}</ul>` })]
  ];
  const notes = th === 'dark' ? [
    'Each of the three grants (characters, esi, windows) is shown on its own; denial of one never hides or breaks the rest of the map (Layers, Route, Links, the marks and the stage are unaffected).',
    '<b>Ask again</b> is a 26px button on the grant row; it opens the host prompt for that grant only. After an answer the row flips to "Allowed" without a reload. While the host prompt is open the button is disabled and the row says so (see the pending cell above).',
    'Denied and revoked read differently: "Not allowed" for a prompt that was refused, "Revoked" when the user removed the grant later in the host settings. The button and the effect are the same.',
    'Without Characters the Active button, the list and the follow are gone and only the grant rows remain. Without Location the list is shown and the radios are not selectable (plain rows, no state line). Without Windows only the Active button is disabled, with its reason on the second line.',
    'Disabled controls keep aria-disabled and stay focusable so that the reason is read; a disabled control is dashed, not only dimmed.',
    'Keyboard order inside a grant row: the row text is not a stop; Ask again is. Grants come last in the panel.'
  ] : null;
  out += board(th === 'dark' ? 'Characters box, not allowed (dark)' : 'Characters box, not allowed (light)', 'the three grants, characters, esi and windows, denied or revoked each on its own, with a button that asks again', 'Follow-up', sheet(th, cells), notes);
});

/* ======================= BOARD 3: TOP BAR PORTRAIT ======================= */
out += sectionHead('b3', 3, 'Top bar portrait', 'Spec 12.4. A character portrait thumbnail beside the nickname in the host chip. The host fetches the image from the CCP image server, caches it and hands the map a host-drawn component or a resolved image, never a URL. The portraits drawn here are neutral placeholder avatars, not real images.');
const hue = { a: 205, b: 160, c: 28, d: 270, e: 330, f: 95 };
const avSvg = h => `<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" fill="hsl(${h} 16% 26%)"/><circle cx="16" cy="12.500" r="5.500" fill="hsl(${h} 14% 58%)"/><path d="M4 33c0-8.500 5-13 12-13s12 4.500 12 13z" fill="hsl(${h} 14% 46%)"/></svg>`;
const ini = s => s.split(/(?=[A-Z])|\s+/).filter(Boolean).slice(0, 2).map(x => x[0]).join('').toUpperCase();
function chipPx(name, o) {
  o = o || {};
  const st = o.st || 'on', sh = o.short === undefined ? name.split(' ')[0] : o.short;
  const cls = st === 'ld' ? 'ld' : st === 'fl' ? 'fl' : '';
  const sz = o.sz ? ' ' + o.sz : '';
  const dot = '<span class="od"></span>';
  const inner = (st === 'ld' || st === 'fl') ? `<span class="ini">${ini(name)}</span>` : `<span class="pi">${avSvg(hue[o.h || 'a'])}</span>`;
  const av = `<span class="av px ${cls}${st === 'on' || st === 'ld' || st === 'fl' && o.online ? ' on' : ''}${st === 'off' ? ' off' : ''}${sz}">${inner}${dot}</span>`;
  const txt = o.noText ? '' : `<span class="nm${o.w ? ' w' : ''}">${esc(sh)}</span>`;
  return `<span class="chip px${st === 'off' ? ' off' : ''}${o.ra ? ' ra' : ''}" data-c="${esc(name)}" title="${esc(name)}">${av}${txt}${o.ra ? hi('key', 's') : ''}</span>`;
}
const LAB = t => `<div class="lbl pf-lab">${t}</div>`;
const topRow = (lbl, inner) => `<div class="pf-row"><div class="lbl">${lbl}</div><div class="grp">${inner}</div></div>`;
function topFor(th) {
  const A = 'Bythlak', B = 'Bythlak the second', C = 'BythlakJr';
  let h = '';
  h += topRow('Today, the first part only', `<span class="chip" data-c="${A}"><span class="av on">B<span class="od"></span></span>Bythlak</span><span class="chip" data-c="${B}"><span class="av on">BT<span class="od"></span></span>Bythlak</span><span class="chip" data-c="${C}"><span class="av on">BJ<span class="od"></span></span>Bythlak</span><span class="pf-note-line">three characters, one reading</span>`);
  h += topRow('Portrait, first part', chipPx(A, { h: 'a', short: 'Bythlak' }) + chipPx(B, { h: 'b', short: 'Bythlak' }) + chipPx(C, { h: 'c', short: 'Bythlak' }) + `<span class="pf-note-line">portrait tells them apart; the text still collides</span>`);
  h += topRow('Portrait, recommended', chipPx(A, { h: 'a', short: 'Bythlak' }) + chipPx(B, { h: 'b', short: 'Bythlak the sec…', w: 1 }) + chipPx(C, { h: 'c', short: 'BythlakJr' }) + `<span class="pf-note-line">collision rule: a clash lengthens the text to the chip limit</span>`);
  return h;
}
['dark', 'light'].forEach(th => {
  let b = `<div style="padding:16px" data-th="${th}" class="${'art-h'}" ${''}>`;
  b = `<div class="art-h" data-th="${th}" style="padding:16px;border:0">`;
  b += topFor(th);
  b += LAB('Image states (normal size, 22px)');
  b += `<div class="pf-row"><div class="lbl">States</div><div class="grp" style="gap:10px">${chipPx('Kara Voss', { h: 'a', short: 'Kara' })}${chipPx('Dren Halvor', { st: 'ld', short: 'Dren' })}${chipPx('Ilse Marrow', { st: 'fl', short: 'Ilse', online: 1 })}${chipPx('Joric Venn', { st: 'off', h: 'd', short: 'Joric' })}${chipPx('Tamsin Rook', { h: 'e', short: 'Tamsin', ra: 1 })}<span class="pf-note-line">loaded · loading · failed · offline · re-authorise</span></div></div>`;
  b += LAB('Sizes and shape');
  b += `<div class="pf-row" style="min-height:96px"><div class="lbl">18 · 22 · 26 · 36 · 56 px</div><div class="grp" style="gap:16px;align-items:flex-end"><span class="av px s18 on"><span class="pi">${avSvg(hue.a)}</span></span><span class="av px on"><span class="pi">${avSvg(hue.b)}</span><span class="od"></span></span><span class="av px s26 on"><span class="pi">${avSvg(hue.c)}</span><span class="od"></span></span><span class="av px lg on"><span class="pi">${avSvg(hue.d)}</span><span class="od"></span></span><span class="av px xl on"><span class="pi">${avSvg(hue.e)}</span><span class="od"></span></span><span class="pf-note-line">square, 2px radius, 1px line; 18px is the round stack thumbnail</span></div></div>`;
  const notes = th === 'dark' ? [
    '<b>Today</b>: the chip text is the first part of the nickname, so "Bythlak", "Bythlak the second" and "BythlakJr" read the same; the initials avatar differs by a letter or two only.',
    '<b>Portrait</b>: the 22px initials avatar becomes a 22px portrait in the same slot; the chip stays 28px high, padding-left 3px, gap 6px to the text. Square with the host 2px radius, 1px --c-line outline, so it matches the square-cornered host; the 18px stack thumbnail on collapsed groups stays round.',
    '<b>Source size</b>: ask for 64px (3x of 22px, 1.8x of 36px), and 128px for the 56px card. One cached file per character at 64 and per 128; nothing is fetched by the plugin.',
    '<b>Telling look-alikes apart</b>: the portrait always; and a collision rule in the host: when two or more chips in the visible bar share the same first part, the clashing chips show the nickname up to a limit (132px, then an ellipsis) instead of its first part. "Bythlak" alone stays "Bythlak" (it is the shortest); the others lengthen. The hover card and the accessible name always carry the full name.',
    '<b>Placeholder while loading</b>: the shipped initials avatar on a slow shimmer (1.4s, a gradient pass, off with prefers-reduced-motion). <b>Failed</b>: the same initials with a dashed outline and no shimmer; one retry on next open, never a broken-image icon. <b>Offline</b>: portrait in greyscale at 60%, grey presence dot, dim text (as today).',
    '<b>Presence dot</b> keeps its place (7px, bottom right, -3px); a 1px ring in the bar ground keeps it readable over any portrait.',
    '<b>Re-authorisation</b> keeps the warn edge and the key; the portrait is unchanged (colour is not the only cue: the key icon).',
    '<b>Light</b>: portraits are images and do not change with the theme; the 1px outline, the dot ring and the initials fallback take the theme roles. The light role mapping here is board-only until the themes board decides it.'
  ] : null;
  b += '</div>';
  out += `<section class="board pf-board"><div class="cap"><b>Top bar portrait: chips (${th})</b><span>three look-alike nicknames, image states, sizes</span><span>1280</span><span class="tag ice">Follow-up</span></div><div class="art" data-th="${th}" style="width:1280px;height:auto">${b}${notes ? `<ol class="pf-notes">${notes.map(n => `<li>${n}</li>`).join('')}</ol>` : ''}</div></section>`;
});

/* hover cards + overview card, both themes in halves */
{
  const card = (th) => {
    const full = 'Bythlak the second';
    return `<div class="art-h" data-th="${th}" style="min-height:430px"><div class="lbl" style="margin-bottom:10px">${th === 'dark' ? 'Dark' : 'Light'}</div>
<div style="position:relative;height:310px"><div class="hcard" style="left:0;top:0;width:296px"><div class="hh"><span class="av px lg on"><span class="pi">${avSvg(hue.b)}</span><span class="od"></span></span><div><span class="nmx">${full}</span><div style="margin-top:3px"><span class="tag">Online</span> <span class="tag">Main</span></div></div></div><div class="kv"><svg class="i"><use href="#i-pinmap"/></svg><b>Orlane, Fountain, null-sec</b><svg class="i"><use href="#i-cpu"/></svg><b>Hulk, in space</b></div></div>
<div class="hcard" style="left:316px;top:0;width:250px"><div class="hh"><span class="av px lg off"><span class="pi">${avSvg(hue.c)}</span><span class="od"></span></span><div><span class="nmx">BythlakJr</span><div style="margin-top:3px"><span class="tag">Offline</span></div></div></div><div class="kv"><svg class="i"><use href="#i-clock"/></svg><b>Last seen 2 d ago</b><svg class="i"><use href="#i-alert"/></svg><b>Portrait not loaded</b></div></div>
<div class="hcard" style="left:0;top:150px;width:296px"><div class="lbl" style="margin-bottom:4px">Main · 3 online</div><div class="hl"><span class="av px s26 on"><span class="pi">${avSvg(hue.a)}</span><span class="od"></span></span><span style="color:var(--c-fg)">Bythlak</span><span class="sp"></span><span class="lbl">Paladin</span></div><div class="hl"><span class="av px s26 on"><span class="pi">${avSvg(hue.b)}</span><span class="od"></span></span><span style="color:var(--c-fg)">Bythlak the second</span><span class="sp"></span><span class="lbl">Hulk</span></div><div class="hl"><span class="av px s26 on"><span class="pi">${avSvg(hue.c)}</span><span class="od"></span></span><span style="color:var(--c-fg)">BythlakJr</span><span class="sp"></span><span class="lbl">Gila</span></div></div>
<div class="slab" style="position:absolute;left:316px;top:120px;width:250px;padding:12px"><div class="lbl" style="margin-bottom:8px">Overview card, 56px</div><div style="display:flex;gap:12px;align-items:center"><span class="av px xl on"><span class="pi">${avSvg(hue.e)}</span><span class="od"></span></span><div><div style="font:500 16px var(--f-display)">Bythlak the second</div><div class="pf-note-line" style="margin-top:2px">Hulk, Fountain</div></div></div></div></div></div>`;
  };
  out += `<section class="board pf-board"><div class="cap"><b>Top bar portrait: hover cards and the card sizes</b><span>chip hover card 36px, group list card 26px, overview card 56px; same component, three sizes</span><span class="tag ice">Follow-up</span></div><div class="art" style="width:1280px;height:auto"><div class="pf-half">${card('dark')}${card('light')}</div><ol class="pf-notes">
<li><b>Hover card consistency</b>: the card header uses the same portrait at 36px (the shipped .av.lg slot) with the full nickname at 16px, wrapping after 24 characters instead of truncating. The group list uses 26px portraits beside the full names.</li>
<li><b>Card sizes</b> map to the shipped avatar sizes: 22 (chip), 26 (list rows), 36 (hover card), 56 (overview card). 18 stays the round stack thumbnail. One portrait component, one image source, no new sizes beyond 26.</li>
<li><b>Failed image</b> in a card: initials with the dashed outline plus one line "Portrait not loaded" (alert icon); no retry control, the host retries on next open.</li>
<li><b>Offline</b>: greyscale at 60% in every size, as the shipped card does for offline avatars.</li>
<li><b>Characters box in the map</b>: rows are names only for now. Spec 12.5 puts the same host-drawn portrait component on the map and the Regions cards (board 4); whether the box rows get it too is the last open question below.</li>
</ol></div></section>`;
}

/* crowded + compact */
{
  const names = [['Bythlak', 'a'], ['Bythlak the second', 'b'], ['BythlakJr', 'c'], ['Bythlak Prime', 'd'], ['Bythlak the third', 'e'], ['Ilse Marrow', 'f'], ['Kara Voss', 'a'], ['Dren Halvor', 'b'], ['Joric Venn', 'c'], ['Tamsin Rook', 'd']];
  const half = (th) => {
    let wide = '', compact = '';
    names.slice(0, 5).forEach(([n, h], i) => { wide += chipPx(n, { h, short: i === 0 ? 'Bythlak' : n.length > 12 ? n.slice(0, 11) + '…' : n, w: 1 }); });
    wide += '<span class="chip coll">+5</span>';
    names.forEach(([n, h], i) => { compact += chipPx(n, { h, noText: 1, st: i === 8 ? 'ld' : i === 9 ? 'fl' : 'on' }); });
    compact += '<span class="chip coll">+10</span>';
    return `<div class="art-h" data-th="${th}" style="min-height:260px"><div class="lbl" style="margin-bottom:6px">${th === 'dark' ? 'Dark' : 'Light'} · normal, 20 characters, five look-alikes</div><div class="pf-row" style="margin:0 0 14px;padding:0 10px"><div class="grp" style="gap:5px">${wide}</div></div><div class="lbl" style="margin-bottom:6px">Compact (under 960): portrait only</div><div class="pf-row" style="margin:0;padding:0 10px"><div class="grp" style="gap:4px">${compact}</div></div></div>`;
  };
  out += `<section class="board pf-board"><div class="cap"><b>Top bar portrait: crowded and compact</b><span>five look-alikes in one bar, the overflow chip, portrait-only chips</span><span class="tag ice">Follow-up</span></div><div class="art" style="width:1280px;height:auto"><div class="pf-half">${half('dark')}${half('light')}</div><ol class="pf-notes">
<li><b>Collision rule at scale</b>: with five chips that share "Bythlak", the first stays short and the others show the nickname up to the chip limit with an ellipsis ("Bythlak the se…", "Bythlak Prime"). The limit is 132px, the width of a normal chip with a 22px portrait and about 14 characters; the overflow "+N" rule is unchanged.</li>
<li><b>Compact</b> (the shipped narrow bar, initials only): the portrait alone, 22px, 4px gap. Look-alikes are told apart by the portrait and by the hover card, which carries the full name; there is no text to collide. The re-authorisation chip is the portrait plus the key.</li>
<li><b>Loading and failed</b> in compact: the initials placeholders show, so two failed look-alikes can look the same until their images load. The collision rule does not apply in compact; open question 2 covers a small index mark.</li>
<li>Tab order is unchanged: one stop per chip, left to right, then the overflow chip. The accessible name is always the full nickname plus status ("Bythlak the second, online").</li>
<li>Performance: up to 20 portraits at 64px are requested once and cached by the host; the bar draws placeholders at once, so the layout never shifts when an image arrives (the slot is fixed 22px).</li>
</ol></div></section>`;
}

/* ======================= BOARD 4: WHERE ARE MY CHARACTERS ======================= */
out += sectionHead('b4', 4, 'Where are my characters', 'Spec 12.5. The Regions card shows up to three character thumbnails and "+N"; the map stands the same thumbnail at the character\'s system, the followed one with a ring. Portraits are neutral placeholder avatars with invented names (look-alikes Bythlak, Bythlak the second, BythlakJr); in the plugin they are host-drawn (spec 12.4), the map never fetches a URL. This task waits for the host portrait piece of task 3.');
const ordC = l => l.slice().sort((a, b) => (b.follow ? 1 : 0) - (a.follow ? 1 : 0) || (a.state === 'off') - (b.state === 'off') || a.name.localeCompare(b.name));
function pt(c, o) {
  o = o || {};
  const st = c.state || 'on';
  const im = (st === 'ld' || st === 'fl') ? `<span class="ini">${ini(c.name)}</span>` : avSvg(hue[c.h || 'a']);
  const lab = (c.state === 'off' ? `${c.name}, offline, last in ${c.sys}` : `${c.name}, in ${c.sys}`) + (c.follow ? ', followed' : '. Follow');
  return `<button class="map-pt${o.m ? ' m' : ''}${o.kb ? ' map-kb' : ''}" data-state="${st}" data-follow="${c.follow ? 1 : 0}" aria-pressed="${!!c.follow}" aria-label="${esc(lab)}"${o.st ? ` style="${o.st}"` : ''}><span class="im">${im}</span></button>`;
}
const tipH = (c, st) => `<div class="map-tip" aria-hidden="true" style="${st}"><b>${esc(c.name)}</b><span>${c.state === 'off' ? 'Offline. Last in ' : 'In '}${esc(c.sys)}</span><span>${c.follow ? 'Followed' : 'Click to follow'}</span></div>`;
function who(reg, list, o) {
  o = o || {};
  const L = ordC(list), vis = L.slice(0, 3), rest = L.length - 3, pn = o.pins || {};
  let h = `<div class="map-who" role="group" aria-label="Characters in ${esc(reg)}, ${L.length}">`;
  vis.forEach((c, i) => { h += (pn[i] ? pin(pn[i], `left:${4 + i * 30}px;top:-4px`) : '') + pt(c, { kb: o.kb === i }); });
  if (rest > 0) h += (pn.more ? pin(pn.more, `left:${4 + 3 * 30}px;top:-4px`) : '') + `<button class="map-more${o.kb === 3 ? ' map-kb' : ''}" aria-label="${rest} more ${rest === 1 ? 'character' : 'characters'} in ${esc(reg)}. Open the Characters list">+${rest}</button>`;
  if (o.tip !== undefined) h += (pn.tip ? pin(pn.tip, `left:${12 + o.tip * 30 + 150}px;top:36px`) : '') + tipH(vis[o.tip], `left:${12 + o.tip * 30 - 8}px;top:32px`);
  return h + '</div>';
}
function rcard(nm, n, list, o) {
  o = o || {};
  return `<li class="map-region-w" data-sel="${o.sel ? 1 : 0}"><button class="map-region${o.rk ? ' map-kb' : ''}"${o.sel ? ' aria-current="true"' : ''}><b>${nm}</b><span>${n}</span></button>${list && list.length ? who(nm, list, o) : ''}</li>`;
}
const regStage = cards => `<div class="map-stage" style="width:589px;height:400px;background:var(--map-bg)"><ul class="map-regions" style="grid-template-columns:repeat(2,1fr)" data-t="region-list">${cards}</ul></div>`;

/* map thumbnails: placed above the node, then below, left, above-right; never over a label, a node dot or a border mark */
function ptLayer(S, P, chars, o) {
  o = o || {};
  const by = {}; chars.forEach(c => (by[c.node] = by[c.node] || []).push(c));
  const taken = P.lab.slice(); P.marks.forEach(m => taken.push({ x: m.rc.x - 3, y: m.rc.y - 3, w: m.rc.w + 6, h: m.rc.h + 6 }));
  const W = S.o.w, H = S.o.h, items = [];
  Object.keys(by).forEach(k => {
    const n = S.nodes[k], L = ordC(by[k]), vis = L.slice(0, 3), rest = L.length - 3, step = o.spread === +k ? 28 : 16;
    const w = (vis.length - 1) * step + 24 + (rest > 0 ? 30 : 0);
    const cand = [[n.x - 12, n.y - 40, 'u'], [n.x - 12, n.y + 16, 'd'], [n.x - w - 12, n.y - 12, 'l'], [n.x + 14, n.y - 40, 'u']];
    let rc = null, kd = 'u';
    for (const [x, y, q] of cand) { const r = { x, y, w, h: 24 }; if (x < 4 || y < 4 || x + w > W - 4 || y + 24 > H - 4) continue; if (taken.some(b => hit({ x: x - 5, y: y - 5, w: w + 10, h: 34 }, b))) continue; rc = r; kd = q; break; }
    if (!rc) { rc = { x: Math.max(4, Math.min(W - 4 - w, cand[0][0])), y: Math.max(4, cand[0][1]), w, h: 24 }; }
    taken.push(rc);
    const cx = Math.max(rc.x + 12, Math.min(rc.x + w - 12, n.x));
    const off = vis.some(c => c.state === 'off');
    let st;
    if (kd === 'l') st = `M${rc.x + w} ${rc.y + 12}L${n.x - 5} ${n.y}`;
    else if (rc.y > n.y) st = `M${cx} ${rc.y}L${n.x} ${n.y + 5}`;
    else st = `M${cx} ${rc.y + 24}L${n.x} ${n.y - 5}`;
    let htm = '';
    vis.forEach((c, i) => { htm += pt(c, { m: 1, st: `left:${rc.x + i * step}px;top:${rc.y}px;z-index:${c.follow ? 12 : 10 - i}` }); });
    if (rest > 0) htm += `<button class="map-more m" style="left:${rc.x + (vis.length - 1) * step + 28}px;top:${rc.y}px;z-index:5" aria-label="${rest} more ${rest === 1 ? 'character' : 'characters'} in ${esc(n.name)}. Open the Characters list">+${rest}</button>`;
    items.push({ n, rc, step, vis, htm, st: `<path class="pst${off && vis.length === 1 ? ' o' : ''}" d="${st}"/>`, fol: vis[0].follow ? 0 : 1 });
  });
  items.sort((a, b) => a.fol - b.fol || a.n.y - b.n.y || a.n.x - b.n.x);
  let htm = items.map(i => i.htm).join(''), stems = items.map(i => i.st).join('');
  const where = nm => { for (const it of items) { const i = it.vis.findIndex(c => c.name === nm); if (i >= 0) return { it, i }; } return null; };
  (o.tpins || []).forEach(([nm, num, dx, dy]) => { const f = where(nm); if (f) htm += pin(num, `left:${f.it.rc.x + f.i * f.it.step + (dx === undefined ? 16 : dx)}px;top:${f.it.rc.y + (dy === undefined ? -12 : dy)}px`); });
  if (o.tip) { const f = where(o.tip); if (f) { const lx = Math.max(4, Math.min(S.o.w - 160, f.it.rc.x + f.i * f.it.step - 40)); htm += tipH(f.it.vis[f.i], `left:${lx}px;top:${f.it.rc.y + 30}px`); } }
  return { htm, stems };
}
function stageP(S, P, chars, x) {
  const h = stage(S, P, x), L = ptLayer(S, P, chars, x);
  return h.replace('</svg>', L.stems + '</svg>').replace(/<\/div>$/, L.htm + '</div>');
}

const C4 = { w: 590, h: 400, cols: 6, rows: 4, px: 70, py: 62, seed: 41, stub: 28, merge: 110, two: .1, nbs: REG.slice(0, 3), sec: r => 0 };
const S4 = scene(C4), P4 = place(S4, C4);
const nd4 = (i, j, fb) => { const k = S4.nodes.findIndex(n => n.i === i && n.j === j); return k >= 0 ? k : Math.min(fb, S4.nodes.length - 1); };
const nA = nd4(2, 1, 8), nB = nd4(4, 2, 13), nC = nd4(1, 2, 7), nD = nd4(3, 2, 12), nE = nd4(4, 1, 10), nF = nd4(1, 1, 6);
const ch4 = (name, h, node, o) => ({ name, h, node, sys: S4.nodes[node].name, ...(o || {}) });
const FN = [ch4('Kara Voss', 'a', nA, { follow: 1 }), ch4('Dren Halvor', 'b', nB), ch4('Ilse Marrow', 'f', nC, { state: 'off' })];
const FC = FN.concat([ch4('Bythlak', 'c', nD), ch4('Bythlak the second', 'd', nD), ch4('BythlakJr', 'e', nE), ch4('Pell Askar', 'a', nF), ch4('Ora Lind', 'b', nF), ch4('Joric Venn', 'f', nF), ch4('Jessa Roe', 'c', nF)]);
const xc = (nm, h, sys, o) => ({ name: nm, h, sys, node: -1, ...(o || {}) });
const f4 = (chars, extra) => ({ node: chars.find(c => c.follow).node, state: chars.find(c => c.follow).state === 'off' ? 'offline' : 'online', name: chars.find(c => c.follow).name, noTag: true, ...(extra || {}) });

/* 4a: normal, Regions tab */
{
  const names = ['Aridia', 'Branch', 'Catch', 'Curse', 'Domain', 'Fountain', 'Geminate', 'Heimatar'];
  const other = { Curse: [xc('Joric Venn', 'f', 'Kelmar'), xc('Pell Askar', 'a', 'Marrek')], Catch: [xc('Ora Lind', 'b', 'Quell')] };
  const mk = (th, d) => frame(th, bar(1, null, {}) + `<div class="map-main">${regStage(names.map((nm, i) => nm === 'Fountain' ? rcard(nm, 35, FN, d ? { tip: 1, pins: { 0: 1, tip: 2 } } : { tip: 1 }) : nm === 'Curse' ? rcard(nm, 28, other.Curse, { sel: 1, pins: d ? { 0: 3 } : {} }) : rcard(nm, 20 + (i * 7) % 30, other[nm])).join(''))}</div>`, th === 'dark' ? 'Dark' : 'Light', 400);
  out += board('Where are my characters: the Regions tab (normal)', 'Fountain holds 3 characters, one followed and one offline; Curse (selected) holds 2; the hovered thumbnail shows name and system', 'Follow-up', `<div class="pf-pair">${mk('dark', 1)}${mk('light', 0)}</div>`, [
    '<b>Thumbnail row (1)</b> sits under the card title, inside the card: 22px square, host 2px radius, 1px --map-text-muted outline (6.3:1 dark, 5.1:1 light on the card), 8px apart, at most 3, then the "+N" chip. A region with no character has no row and the card does not grow.',
    '<b>Hover tip (2)</b>: name 13px 600, then "In &lt;system&gt;", then "Click to follow". It shows after 300ms of hover and at once on keyboard focus; Escape closes it; it ignores the pointer and is aria-hidden, because the button already carries the same words in its aria-label.',
    '<b>Order</b> is the Characters box order: followed first, then online by name, then offline by name. The order does not change while the user hovers or tabs.',
    '<b>Followed (Kara Voss)</b>: a 2px --map-own ring with a 2px gap in the card ground, plus a 1px --map-text outline. Ring contrast on the card: dark 6.40:1, light 4.04:1; on the selected (raised) card 5.82:1 and 3.18:1, so the 3:1 rule holds in both. The ring is a shape; aria-pressed and the tip say "Followed" as well.',
    '<b>Offline (Ilse Marrow)</b>: the portrait greyscale at 60%, a dashed outline instead of the solid one (the dash is the cue, not the grey), and the tip says "Offline. Last in ...". The thumbnail stays in the region of the last known system.',
    '<b>Click</b> on a thumbnail sets follow to that character and nothing else; the card button still opens the region. If the character lives in another region the map switches to it (the follow rule of 12.2).',
    '<b>Keyboard</b>: the card button, then its thumbnails left to right, then "+N", then the next card. Each thumbnail is a button, one stop, aria-pressed for the followed one. Labels: "Kara Voss, in Orlane, followed", "Dren Halvor, in Jorvan. Follow", "Ilse Marrow, offline, last in Torrin. Follow". The row is a group named "Characters in Fountain, 3".',
    '<b>Selected card (3)</b> keeps its raised ground and --map-own border; the ring gap switches to that ground, so the ring never touches the thumbnail.',
    '<b>Light theme</b>: same markup; the portraits are images and do not change, the outline, ring, chip and tip take the theme roles.'
  ]);
}

/* 4b: normal, map */
{
  const mm = (th, d) => frame(th, bar(3, 'chars', { region: 'Fountain', links: S4.stubs.length, chars: 4, pinChars: 0 }).replace('Characters', 'Chars') + `<div class="map-main">${stageP(S4, P4, FN, { follow: f4(FN), alt: 'Fountain, sample layout, character thumbnails', tip: d ? 'Dren Halvor' : undefined, tpins: d ? [['Kara Voss', 1, 22, -14], ['Dren Halvor', 2, 22, -14], ['Ilse Marrow', 3, 22, -14]] : [] })}</div>`, th === 'dark' ? 'Dark' : 'Light', 440);
  out += board('Where are my characters: the map (normal)', 'the same three characters at their systems: followed with a ring, online, offline and greyed at the last known system', 'Follow-up', `<div class="pf-pair">${mm('dark', 1)}${mm('light', 0)}</div>`, [
    '<b>Followed (1)</b>: the thumbnail is 24px, 40px above the node, joined to it by a 1px --map-text-muted stem (6.7:1 dark, 4.7:1 light on the ground; the 2:1 line rule holds). It carries the ring of the card (2px --map-own, 2px gap in the map ground; 6.81:1 dark, 3.71:1 light). The corner brackets of board 2 stay around the node; the name tag is dropped, the name is in the tip and in the accessible name.',
    '<b>Online (2)</b>: the same thumbnail without the ring. Hover or focus shows the tip: name, "In &lt;system&gt;", "Click to follow". Click sets follow (the ring moves, the brackets move).',
    '<b>Offline (3)</b>: greyscale at 60%, dashed outline, a dashed stem, at the last known system. A followed character that goes offline keeps the ring and the brackets turn dotted (board 2).',
    '<b>Placement</b>: above the node first, then below, then left, then above and to the right; each try is checked against every system label, node dot and border mark with a 5px margin. System labels and marks never move.',
    '<b>Layering</b>: thumbnails are above the gate lines, labels, route and markers, and under the hover card and the tip. They do not hide the orange marker ring (that sits on the node, the thumbnail is 16px away).',
    '<b>No location scope</b>: that character has no thumbnail anywhere; the Characters box lists it with "Sign in again to allow location" (state sheet below).',
    '<b>Keyboard</b>: after the border marks (clockwise), the thumbnails: the followed one first, then top to bottom, left to right; then Recenter; then the panel. One stop per thumbnail; the labels are the card labels. Escape closes the tip.',
    '<b>Light theme</b>: the stem, outline and ring take the light roles; the contrast values above are computed against --map-window with the proposed light gate and ring values already applied.'
  ]);
}

/* 4c: crowded, Regions tab and map */
{
  const names = ['Aridia', 'Branch', 'Catch', 'Curse', 'Domain', 'Fountain', 'Geminate', 'Heimatar'];
  const cur = [xc('Joric Venn', 'f', 'Kelmar'), xc('Pell Askar', 'a', 'Marrek'), xc('Ora Lind', 'b', 'Quell'), xc('Jessa Roe', 'c', 'Tolliv'), xc('Tamsin Gale', 'e', 'Lothis', { state: 'off' })];
  const mk = (th, d) => frame(th, bar(1, null, {}) + `<div class="map-main">${regStage(names.map((nm, i) => nm === 'Fountain' ? rcard(nm, 35, FC, d ? { tip: 2, pins: { 0: 1, more: 2, tip: 3 } } : { tip: 2 }) : nm === 'Curse' ? rcard(nm, 28, cur, { sel: 1, pins: d ? { 0: 4 } : {} }) : rcard(nm, 20 + (i * 7) % 30, null)).join(''))}</div>`, th === 'dark' ? 'Dark' : 'Light', 400);
  out += board('Where are my characters: the Regions tab (crowded)', 'Fountain holds 10 characters including the look-alikes: 3 thumbnails and "+7"; Curse holds 5: "+2"', 'Follow-up', `<div class="pf-pair">${mk('dark', 1)}${mk('light', 0)}</div>`, [
    '<b>Overflow (2)</b>: three thumbnails, then a "+N" chip, 22px high, 1px --map-text-muted outline, mono 11px. 10 characters read "+7". The chip is a button: it opens the Characters box, whose list carries all ten with their systems. It never shows more thumbnails in the card; the card height stays fixed.',
    '<b>Look-alikes (3)</b>: Bythlak, Bythlak the second and BythlakJr get different placeholder portraits; the tip prints the full name, so the card never depends on the first part of a name (the top bar problem of board 3). In the card only the two that rank first by name are visible; the rest are one click away in the list.',
    '<b>Order</b> stays followed, online by name, offline by name, so the visible three are the ones the user most likely wants; a later offline character never pushes an online one out.',
    '<b>Selected card (4)</b>: "+2" on the raised ground; outline and chip contrast 4.05:1 or better in light.',
    '<b>Keyboard</b>: three thumbnail stops and the "+N" stop per card; the overflow adds one stop, not seven. Label: "7 more characters in Fountain. Open the Characters list". The row is a group "Characters in Fountain, 10".',
    '<b>Cost note</b>: the thumbnails read the location the box already polls; the card adds no ESI call (spec 12.5: ten extra calls per interval at most, owned by the plan).'
  ]);
  const mm = (th, d) => frame(th, bar(3, 'chars', { region: 'Fountain', links: S4.stubs.length, chars: 11, pinChars: 0 }).replace('Characters', 'Chars') + `<div class="map-main">${stageP(S4, P4, FC, { follow: f4(FC), alt: 'Fountain, ten characters', tip: d ? 'Bythlak the second' : undefined, tpins: d ? [['Pell Askar', 1, 22, -14], ['Bythlak', 2, 22, -14], ['Kara Voss', 3, 22, -14]] : [] })}</div>`, th === 'dark' ? 'Dark' : 'Light', 440);
  out += board('Where are my characters: the map (crowded)', 'ten characters: a pile of four in one system, a pile of two (look-alikes), a single online, the followed one and an offline one', 'Follow-up', `<div class="pf-pair">${mm('dark', 1)}${mm('light', 0)}</div>`, [
    '<b>Pile of four (1)</b>: characters in the same system overlap with a 16px step (8px overlap), the followed one on top, then online by name. Three thumbnails show, then a "+1" chip; the stem and the placement checks run once for the pile, not per thumbnail.',
    '<b>Pile of two (2)</b>: Bythlak and Bythlak the second share a system: two thumbnails side by side, 8px overlap. Each is its own stop and its own click target in the visible part (16px wide); hover or focus on a pile spreads it (next board) so the covered one can be clicked.',
    '<b>Followed in a pile (3)</b>: the followed character is always the first thumbnail and on top, ring intact; a pile never hides the ring.',
    '<b>Look-alikes</b> on the map: the tip prints the full name, and the placeholder portraits differ. The stage never draws names under thumbnails, so a crowd does not grow label collisions.',
    '<b>Limit</b>: a pile holds 3 thumbnails and a chip, whatever the count. A region with ten characters in ten systems draws ten thumbnails, each placed by the rule of the normal board; a thumbnail that finds no free place sits at its first position, over the stem of a neighbour but never over a label.',
    '<b>Narrow stage</b>: under 480px the thumbnails keep 24px; the Regions card and the map do not scale them down.'
  ]);
}

/* 4d: state sheets */
['dark', 'light'].forEach(th => {
  const iul = inner => `<ul class="map-regions" style="height:auto;overflow:visible;grid-template-columns:1fr;padding:12px">${inner}</ul>`;
  const tray = inner => `<div style="display:flex;flex-wrap:wrap;gap:16px 18px;padding:14px;background:var(--map-surface);--pt-bg:var(--map-surface)">${inner}</div>`;
  const cap = (c, t) => `<div style="display:flex;flex-direction:column;align-items:center;gap:8px;font-size:11px;color:var(--map-text-muted)">${c}<span>${t}</span></div>`;
  const offc = ch4('Ilse Marrow', 'f', nC, { state: 'off' });
  const mini = (chars, x) => { const o = { w: 268, h: 180, cols: 3, rows: 3, px: 56, py: 52, seed: 7, nbs: null, sec: r => 0 }; const S = scene(o), P = place(S, o); const nn = (i, j, fb) => { const k = S.nodes.findIndex(n => n.i === i && n.j === j); return k >= 0 ? k : Math.min(fb, S.nodes.length - 1); }; const ks = [nn(1, 1, 4), nn(0, 1, 3), nn(2, 1, 5)]; const cs = chars(k => ({ node: ks[k], sys: S.nodes[ks[k]].name })); const fo = cs.find(c => c.follow); return `<div class="map-main" style="height:180px">${stageP(S, P, cs, Object.assign({ follow: fo ? { node: fo.node, state: fo.state === 'off' ? 'offline' : 'online', name: fo.name, noTag: true } : undefined, alt: 'Character thumbnails, sample layout' }, x(cs)))}</div>`; };
  const mk = (n, name, h, k, o) => c => Object.assign({ name, h }, c(k), o || {});
  const cells = [
    ['Card: offline character', iul(rcard('Fountain', 35, [Object.assign({}, offc, { follow: 0 }), ch4('Kara Voss', 'a', nA)], { tip: 1 }))],
    ['No location scope: state in the box, no thumbnail', charPanel({ active: activeBtn({ on: false }), list: charLi(CH('Kara Voss', 'followed', { follow: 1, sys: 'Orlane' })) + charLi(CH('Tamsin Rook', 'reauth')) }) + iul(rcard('Fountain', 35, [ch4('Kara Voss', 'a', nA, { follow: 1 })]))],
    ['Portrait states, card size 22px', tray(cap(pt({ name: 'Dren Halvor', h: 'b', sys: 'Jorvan' }), 'online') + cap(pt({ name: 'Kara Voss', h: 'a', sys: 'Orlane', follow: 1 }), 'followed') + cap(pt({ name: 'Ilse Marrow', h: 'f', sys: 'Torrin', state: 'off' }), 'offline') + cap(pt({ name: 'Joric Venn', sys: 'Kelmar', state: 'ld' }), 'loading') + cap(pt({ name: 'Pell Askar', sys: 'Marrek', state: 'fl' }), 'failed'))],
    ['Keyboard focus in the card', iul(rcard('Fountain', 35, FC.slice(0, 5), { kb: 1, tip: 1 }))],
    ['Map: followed character goes offline', mini(c => [mk(0, 'Ilse Marrow', 'f', 0, { follow: 1, state: 'off' })(c), mk(0, 'Dren Halvor', 'b', 1)(c)], cs => ({ tip: 'Ilse Marrow' }))],
    ['Map: pile of four at rest', mini(c => [mk(0, 'Kara Voss', 'a', 0, { follow: 1 })(c), mk(0, 'Bythlak', 'c', 0)(c), mk(0, 'Bythlak the second', 'd', 0)(c), mk(0, 'BythlakJr', 'e', 0)(c), mk(0, 'Dren Halvor', 'b', 2)(c)], cs => ({}))],
    ['Map: the same pile spread on hover', mini(c => [mk(0, 'Kara Voss', 'a', 0, { follow: 1 })(c), mk(0, 'Bythlak', 'c', 0)(c), mk(0, 'Bythlak the second', 'd', 0)(c), mk(0, 'BythlakJr', 'e', 0)(c), mk(0, 'Dren Halvor', 'b', 2)(c)], cs => ({ spread: cs[0].node, tip: 'Bythlak the second' }))],
    ['Map: portrait loading and failed', mini(c => [mk(0, 'Joric Venn', 'f', 0, { state: 'ld' })(c), mk(0, 'Pell Askar', 'a', 1, { state: 'fl' })(c), mk(0, 'Ora Lind', 'b', 2, { follow: 1 })(c)], cs => ({}))]
  ];
  const notes = th === 'dark' ? [
    '<b>Offline in the card</b>: the thumbnail is greyed (greyscale, 60%) with a dashed outline and is listed after the online ones; the tip says "Offline. Last in ...". It stays clickable: follow works on the last known system.',
    '<b>No location scope</b> (token expired or not granted): the Characters box shows the row dimmed with "Sign in again to allow location" and the Sign in button; the character has no thumbnail in any card or on the map, and the region cards do not mention it. After a successful sign-in the thumbnail appears on the next poll without a reload.',
    '<b>Portrait states</b>: the map draws the host component inside the frame; loading = the initials on a slow pulse (1.4s, none with prefers-reduced-motion), failed = the same initials with a dashed outline, no broken-image icon. The slot is fixed (22px card, 24px map), so nothing shifts when the image arrives.',
    '<b>Keyboard focus</b>: 2px --map-own outline with a 2px offset around the focused thumbnail; the tip appears with it. The followed thumbnail shows focus outside its ring.',
    '<b>Followed offline on the map</b>: ring kept, portrait greyed, dashed stem, brackets dotted (board 2); the tip says "Offline. Last in ...".',
    '<b>Pile at rest and spread</b>: hover or focus on a pile spreads it to a 28px step so each thumbnail is clickable; moving away closes it. Without motion it changes in one step. The spread pile can grow to 84px wide; it shifts sideways if the stage edge is near, never over a label.',
    '<b>Loading and failed on the map</b>: the same placeholders as in the card; two failed look-alikes show the same initials until the images load, which is why the tip carries the full name (open question 2 of board 3 covers the top bar).',
    '<b>Tab order across the whole page</b>: tab strip, search, Links, Layers, Route, Characters, border marks, map thumbnails, Recenter, the side panel, and last the cards of the Regions tab when that tab is open (its own order is on the first board: card, thumbnails, "+N").'
  ] : null;
  out += board(th === 'dark' ? 'Where are my characters: states (dark)' : 'Where are my characters: states (light)', 'offline, no location scope, portrait states, focus, followed offline, piles, loading and failed', 'Follow-up', sheet(th, cells), notes);
});

/* 4e: measurements */
out += `<section class="board pf-board"><div class="cap"><b>Where are my characters, measurements and keys</b><span>what the port copies</span><span class="tag ice">Follow-up</span></div><div class="art" style="width:1280px"><div class="pf-pad"><table class="pf-tbl"><thead><tr><th>Part</th><th>Spacing and size</th><th>States</th><th>Keys</th></tr></thead><tbody>
<tr><td>Thumbnail in a card <code>.map-pt</code></td><td>22px square, radius from the host theme, 1px --map-text-muted outline, 8px gap, row padding 2px 10px 9px 12px; hit area 28px (3px invisible padding). Host-drawn portrait inside, 64px source.</td><td>rest, hover (outline --map-text, tip), focus (2px --map-own, offset 2px), followed (2px --map-own ring, 2px gap, 1px --map-text outline), offline (grey, 60%, dashed outline), loading (pulse), failed (initials, dashed outline)</td><td>Tab, Enter or Space follows</td></tr>
<tr><td>Thumbnail on the map <code>.map-pt.m</code></td><td>24px, 40px above the node (then below, left, above-right), 1px stem to the node, 5px margin to labels, dots and marks; pile step 16px (28px spread), at most 3 plus a chip.</td><td>as above; the stem is dashed for an offline single</td><td>Tab after the marks: followed first, then top to bottom, left to right</td></tr>
<tr><td>Overflow chip <code>.map-more</code></td><td>22px high in the card (24px on the map), min width 22px, padding 0 6px, 1px --map-text-muted outline, mono 11px; "+N" with N = count minus 3.</td><td>rest, hover, focus</td><td>Tab, Enter opens the Characters box</td></tr>
<tr><td>Tip <code>.map-tip</code></td><td>150 to 240px wide, padding 6px 8px, 1px --map-text-dim outline, --map-raised ground; name 13px 600, two lines of 12px. 300ms delay on hover, none on focus.</td><td>aria-hidden; the button carries the same words</td><td>Escape closes</td></tr>
<tr><td>Contrast</td><td>Ring --map-own against the card or the map ground: 3.18:1 (light, raised) to 6.81:1; outline and stem --map-text-muted: 4.05:1 to 6.73:1; light gate and ring values as proposed on board 1. Placeholder portraits are images and are not part of the rule.</td><td>computed against the real grounds, listed in the notes</td><td></td></tr>
</tbody></table></div></div></section>`;

/* ======================= TOKENS ======================= */
out += `<div class="pf-sec" id="tok"><span class="eb">Closing table</span><h2>New tokens and components</h2><p>Existing tokens and components are reused wherever the shipped map or host has one. Contrast values are computed against --map-window.</p></div>
<section class="board pf-board"><div class="cap"><b>New tokens and components</b><span>derived sparingly</span><span class="tag ice">Follow-up</span></div><div class="art" style="width:1280px;height:auto"><div class="pf-pad"><table class="pf-tbl"><thead><tr><th>Name</th><th>Kind</th><th>Value or rule</th><th>Why</th></tr></thead><tbody>
<tr class="chg"><td>--map-gate (light)</td><td>token, value change</td><td><code>#aab3c6</code> to <code>#8b95ad</code></td><td>2:1 line rule: 1.59:1 on the light ground fails; new value 2.27:1 (2.47:1 on the surface). Dark #34445f is 2.08:1 and stays.</td></tr>
<tr class="chg"><td>--map-ring and --map-badge (light)</td><td>token, value change</td><td><code>#e5640c</code> to <code>#c85208</code></td><td>3:1 ring rule: 2.58:1 fails; new value 3.40:1. Dark #ff8a1f is 8.66:1 and stays.</td></tr>
<tr><td>--map-stub</td><td>token, unused by the mark</td><td>no change</td><td>The border mark replaces the faded name text; the stub is now the --map-gate line (2:1) carried to the mark, so the faded gradient is gone (it fell below 2:1 at its tail).</td></tr>
<tr><td>Board-only host light mapping</td><td>board only</td><td>--c-void #eff1f5, --c-line #acb0be, --c-fg #4c4f69, --c-ice #1e66f5 on .art[data-th="light"]</td><td>Light host chrome for the top bar boards, taken from the map light palette; the final role table is the themes board's. Not ported.</td></tr>
<tr><td>.map-mk (border mark)</td><td>component</td><td>20px button, --map-own outline (6.4:1 dark, 4.0:1 light on the surface), --map-surface fill, --map-text label</td><td>Clickable gate-line label; also used in the Regions overview cards.</td></tr>
<tr><td>.map-back, .map-n</td><td>component, reuse</td><td>28px button; depth pill reuses .map-n</td><td>Back control with the stack depth.</td></tr>
<tr><td>.map-group, .map-group-open, .map-gates, .map-gate-row</td><td>component</td><td>.map-layer card shape with a two-column grid and an expandable list</td><td>Grouped links, expandable to single gates.</td></tr>
<tr><td>Highlight ring (.hl1 .hl2)</td><td>canvas drawing</td><td>--map-own, solid 2px r10 + dashed 1px r15</td><td>Neighbour system highlight; no new colour.</td></tr>
<tr><td>Follow brackets (.rt)</td><td>canvas drawing</td><td>--map-text 2px; dashed --map-text-muted when paused; dotted --map-text-dim when offline</td><td>Followed system; shape, not colour, tells it from the marker ring and the highlight.</td></tr>
<tr><td>.map-active</td><td>component</td><td>full-width toggle, 44px min, aria-pressed</td><td>Active window follow.</td></tr>
<tr><td>.map-char, .map-char-main, .map-char-dot</td><td>component</td><td>.map-layer row; radio dot 14px</td><td>Character row with state line and action.</td></tr>
<tr><td>.map-note, .map-st, .map-grants, .map-grant</td><td>component</td><td>dashed note block; 16px status chip; grant row with Ask again</td><td>Per-state notes and the three grants.</td></tr>
<tr><td>.map-btn.sm, .map-recenter</td><td>component variant</td><td>26px button; stage top-right placement</td><td>Recenter and row actions.</td></tr>
<tr><td>.map-pt, .map-pt.m (thumbnail)</td><td>component</td><td>22px in the card, 24px on the map; 1px --map-text-muted outline; followed = 2px --map-own ring with a 2px gap; offline = greyscale 60% and dashed outline</td><td>Where are my characters (board 4); holds the host-drawn portrait, no new colour. Ring 3.18:1 or better, outline 4.05:1 or better.</td></tr>
<tr><td>.map-who, .map-more, .map-tip, .pst</td><td>component, canvas drawing</td><td>card row of up to 3 thumbnails + "+N" chip; hover/focus tip (--map-raised, --map-text-dim outline); 1px --map-text-muted stem to the node</td><td>Characters in a region card and at their system; stem passes the 2:1 line rule (4.7:1 light, 6.7:1 dark).</td></tr>
<tr><td>Portrait (.av.px)</td><td>host component</td><td>sizes 18 round, 22, 26, 36, 56; 64px source (128px for 56); placeholder shimmer 1.4s; failed = dashed outline</td><td>Same slot as the shipped initials avatar; one new size (26) for list rows.</td></tr>
<tr><td>Collision rule (chip text)</td><td>host rule</td><td>shared first part in the visible bar: clashing chips show the nickname up to 132px</td><td>Tells look-alikes apart without a new chip element.</td></tr>
</tbody></table></div></div></section>`;

/* ======================= OPEN QUESTIONS ======================= */
out += `<div class="pf-sec" id="oq"><span class="eb">Closing list</span><h2>Open design questions</h2><p>Each with the recommended default the port should use unless decided otherwise.</p></div>
<section class="board pf-board"><div class="cap"><b>Open design questions</b><span>5</span><span class="tag ice">Follow-up</span></div><div class="art" style="width:1280px;height:auto"><ol class="pf-notes" style="column-count:1;font-size:13px">
<li><b>Light theme contrast of two shipped values.</b> --map-gate and --map-ring in light fail the 2:1 and 3:1 rules (1.59:1, 2.58:1). Default: change them to #8b95ad and #c85208 in this change; say so in the port notes because it touches the shipped light look.</li>
<li><b>Look-alikes in the compact top bar.</b> Portrait-only chips can still look alike while images load or fail. Default: no extra mark in v1; the hover card carries the full name; revisit if it comes up.</li>
<li><b>Regions overview as a list.</b> The shipped tab is a picker list, so the mark lives in the hovered and selected card (at most two cards). Default: as drawn; if the tab later becomes a drawn map of regions, keep the same rule at the gate line.</li>
<li><b>Offline characters in the cards and on the map.</b> Default: shown, greyed, after the online ones, at the last known system (spec 12.5); no hide switch in v1. If old positions turn out to be noisy, a Characters box toggle "Hide offline" is the smallest fix.</li>
<li><b>Portraits in the Characters box rows.</b> Default: add the same 22px thumbnail to each row once the host portrait piece ships (the map now draws portraits anyway, spec 12.5); until then names only. Supersedes the earlier "names only" default.</li>
</ol></div></section>`;

$m.innerHTML = out;
})();
