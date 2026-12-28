/**
 * The industry-layout step's checks of the layout round of Industry 0.7.10. Each yields problems the way the layout rules do (rule, hook,
 * element, detail), and pushes the offending elements into window.__layoutFound in the order of the problems, so the step saves a picture of each.
 *   bar-edge    the edge of a lane bar's fill runs through a letter of its own label, or a label touches the stripe at the foot of its bar
 *   label-gap   a label that stands left of its fill is far from it (it is right-aligned against the fill)
 *   ticks-touch two dates of the project timeline's axis run together (less than 4 px between them)
 *   label-cut   a lane row's label is cut (hidden overflow, or dots): names wrap
 *   lone-word   a label of two lines whose second line is only a unit ("h", "slots")
 *   bars-hidden the project timeline hides its bars or its axis
 *   sticks-out  a line of a tile of "You pay" reaches past the tile
 *   note-squeezed a note of a tile (more than 20 letters) is squeezed into less than 100 px
 */
export const MORE_RULES = ['bar-edge', 'label-gap', 'ticks-touch', 'label-cut', 'lone-word', 'bars-hidden', 'sticks-out', 'note-squeezed'] as const;
export type MoreRule = typeof MORE_RULES[number];
export interface MoreProblem { rule: MoreRule; hook: string; element: string; detail: string; other?: string }

/** The units a label must never leave alone on its second line. */
const UNIT = '^(d|h|m|s|day|days|hour|hours|slot|slots|job|jobs)$';

export const moreProblemsJs = (root: string): string => `(() => {
  const root = document.querySelector(${JSON.stringify(root)});
  const out = [];
  const add = (e, rule, detail) => { window.__layoutFound.push(e); out.push({ rule, hook: e.closest('[data-t]')?.getAttribute('data-t') ?? '', element: e.tagName.toLowerCase() + [...e.classList].map((c) => '.' + c).join(''), detail }); };
  const shown = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  // The words of a text, with the top of the line each one is on.
  const words = (e) => {
    const res = [];
    const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      for (const m of n.data.matchAll(/\\S+/g)) { const r = document.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length); const b = r.getClientRects()[0]; if (b) res.push({ w: m[0], top: Math.round(b.top) }); }
    }
    return res;
  };
  for (const b of root.querySelectorAll('.in-barc')) {
    if (!shown(b) || b.textContent.trim() === '') continue;
    const cs = getComputedStyle(b);
    if (cs.getPropertyValue('--st').trim() === '1') { // a stripe at the foot (--st 1): no edge through letters, but the text stays off the 3 px stripe
      const tt = document.createRange(); tt.selectNodeContents(b); const tr = tt.getBoundingClientRect(), br = b.getBoundingClientRect();
      if (tr.bottom > br.bottom - 3 + 1.5) add(b, 'bar-edge', 'the label reaches ' + (Math.round((tr.bottom - (br.bottom - 3)) * 10) / 10) + ' px into the stripe at the foot: ' + b.textContent.trim().slice(0, 30));
      continue;
    }
    const track = b.parentElement.getBoundingClientRect();
    const l = parseFloat(b.style.getPropertyValue('--l')), w = parseFloat(b.style.getPropertyValue('--w'));
    const from = track.left + l / 100 * track.width, to = from + Math.max(3, w / 100 * track.width - 1);
    const t = document.createRange(); t.selectNodeContents(b); const r = t.getBoundingClientRect();
    const hit = [from, to].filter((x) => x > r.left + 1 && x < r.right - 1);
    if (cs.getPropertyValue('--left').trim() === '1' && from - r.right > 14) add(b, 'label-gap', 'the label ends ' + Math.round(from - r.right) + ' px before its fill: ' + b.textContent.trim().slice(0, 30));
    if (hit.length > 0) add(b, 'bar-edge', 'the fill edge at ' + Math.round(hit[0]) + ' px runs through the label ' + Math.round(r.left) + ' to ' + Math.round(r.right) + ' px: ' + b.textContent.trim().slice(0, 30));
  }
  for (const l of root.querySelectorAll('.in-lrow > .in-ll')) {
    if (!shown(l)) continue;
    const s = getComputedStyle(l);
    if (l.scrollWidth > l.clientWidth + 1 && s.overflowX !== 'visible') add(l, 'label-cut', 'the label is cut: ' + l.scrollWidth + ' px of text in ' + l.clientWidth + ' px: ' + l.textContent.trim().slice(0, 40));
    else if (s.textOverflow === 'ellipsis' && l.scrollWidth > l.clientWidth) add(l, 'label-cut', 'the label ends in dots: ' + l.textContent.trim().slice(0, 40));
  }
  for (const e of root.querySelectorAll('.in-slotl, [data-t="slot-next"], .in-chip')) {
    if (!shown(e)) continue;
    const ws = words(e);
    const tops = [...new Set(ws.map((x) => x.top))];
    if (tops.length < 2) continue;
    const last = ws.filter((x) => x.top === tops[tops.length - 1]);
    if (last.length === 1 && new RegExp(${JSON.stringify(UNIT)}, 'i').test(last[0].w)) add(e, 'lone-word', 'the second line is only "' + last[0].w + '": ' + e.textContent.trim().slice(0, 40));
  }
  const tl = root.querySelector('[data-t="timeline"]');
  if (tl && shown(tl)) {
    const rows = [...tl.querySelectorAll('.in-tl-row:not(.in-tl-ax)')];
    const bare = rows.find((r) => { const t = r.querySelector('.in-track'); return !t || t.getClientRects().length === 0; });
    if (bare) add(bare, 'bars-hidden', 'a row of the project timeline has no bar');
    const ax = tl.querySelector('.in-tl-ax');
    if (ax && ax.querySelector('.in-ticks')?.getClientRects().length === 0) add(ax, 'bars-hidden', 'the axis of the project timeline is hidden');
  }
  for (const ticks of root.querySelectorAll('.in-ticks')) {
    if (!shown(ticks)) continue;
    const spans = [...ticks.children].filter((x) => x.getClientRects().length > 0);
    for (let i = 1; i < spans.length; i++) {
      const a = spans[i - 1].getBoundingClientRect(), c = spans[i].getBoundingClientRect();
      if (c.left - a.right < 4) add(spans[i], 'ticks-touch', 'the date "' + spans[i].textContent.trim() + '" is ' + Math.round(c.left - a.right) + ' px from "' + spans[i - 1].textContent.trim() + '"');
    }
  }
  for (const tile of root.querySelectorAll('.in-tile')) {
    if (!shown(tile)) continue;
    for (const n of tile.querySelectorAll(':scope > .in-tl')) if (shown(n) && n.textContent.trim().length > 20 && n.getBoundingClientRect().width < 100) add(n, 'note-squeezed', 'a note of ' + n.textContent.trim().length + ' letters is ' + Math.round(n.getBoundingClientRect().width) + ' px wide: ' + n.textContent.trim().slice(0, 40));
    const tr = tile.getBoundingClientRect();
    for (const e of tile.querySelectorAll('.in-tl, .in-tl *')) if (shown(e) && e.getBoundingClientRect().right > tr.right + 0.5) { add(e, 'sticks-out', 'reaches ' + Math.round(e.getBoundingClientRect().right - tr.right) + ' px past its tile: ' + e.textContent.trim().slice(0, 30)); break; }
  }
  return out;
})()`;
