/** The layout rule text-overlap: text drawn over other text. Controls are not enough: a name can run over the next column with no control under it.
 *  Kept beside testmode-layout-rules.ts, whose kit it uses; JavaScript source for the same reason. */
import { LAYOUT_KIT } from './testmode-layout-rules';
import type { LayoutProblem } from './testmode-layout-rules';

export const TEXT_OVERLAP = 'text-overlap';
export type TextOverlapProblem = Omit<LayoutProblem, 'rule'> & { rule: typeof TEXT_OVERLAP };

/** A text is taken line by line, each line as high as its font size (the font's box is taller and tight lines would touch), and only what the boxes
 *  above it let through. Two text nodes of one layer that share more than 2 px both ways are reported; 2 px, as a job name covers a pilot by 3 px. */
const TEXT_OVERLAPS = String.raw`(kit, root) => {
  const fixed = (a) => getComputedStyle(a).position === 'fixed';
  const hidden = (e) => { for (let a = e; a && a !== root; a = a.parentElement) if (a.offsetWidth === 1 && a.offsetHeight === 1 && getComputedStyle(a).overflow === 'hidden') return true; return false; };
  /* an open dialog, menu, toast, drawer or a stuck header is its own layer */
  const layerOf = (e) => { for (let a = e; a && a !== root; a = a.parentElement) if (a.matches('[role="dialog"], [role="alertdialog"], [role="menu"], [role="alert"], [role="status"]') || ['fixed', 'sticky'].includes(getComputedStyle(a).position)) return a; return root; };
  const clippers = (e) => {
    const out = [];
    for (let a = e; a; a = a === root || fixed(a) ? null : a.parentElement) {
      const s = getComputedStyle(a);
      const cx = s.overflowX !== 'visible', cy = s.overflowY !== 'visible';
      if (s.display !== 'inline' && (cx || cy)) out.push({ a, r: a.getBoundingClientRect(), cx, cy, sx: ['auto', 'scroll'].includes(s.overflowX), sy: ['auto', 'scroll'].includes(s.overflowY) });
    }
    return out;
  };
  /* as in controls-overlap: up to the first scroller (per axis) that holds both texts, so the fold of the page hides nothing */
  const seen = (t, other) => {
    let { left, right, top, bottom } = t.box;
    let x = true, y = true;
    for (const c of t.clippers) {
      if (x && c.sx && c.a.contains(other)) x = false;
      if (y && c.sy && c.a.contains(other)) y = false;
      if (x && c.cx) { left = Math.max(left, c.r.left); right = Math.min(right, c.r.right); }
      if (y && c.cy) { top = Math.max(top, c.r.top); bottom = Math.min(bottom, c.r.bottom); }
    }
    return { left, right, top, bottom };
  };
  const shared = (p, q) => ({ w: Math.min(p.right, q.right) - Math.max(p.left, q.left), h: Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) });
  const lines = [];
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const e = n.parentElement;
    if (!e || !n.data.trim() || !kit.drawn(e) || hidden(e)) continue;
    range.selectNodeContents(n);
    const half = parseFloat(getComputedStyle(e).fontSize) / 2;
    const above = clippers(e), layer = layerOf(e);
    for (const r of range.getClientRects()) {
      const mid = (r.top + r.bottom) / 2;
      if (r.width > 0) lines.push({ n, e, layer, clippers: above, box: { left: r.left, right: r.right, top: mid - half, bottom: mid + half } });
    }
  }
  lines.sort((a, b) => a.box.top - b.box.top);
  const found = window.__layoutFound; /* the other rules' list: a picture can scroll to a reported element */
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const a = lines[i];
    for (let j = i + 1; j < lines.length && lines[j].box.top < a.box.bottom - 2; j++) {
      const b = lines[j];
      if (a.n === b.n || a.layer !== b.layer || shared(a.box, b.box).w <= 2) continue;
      const { w, h } = shared(seen(a, b.e), seen(b, a.e));
      if (w <= 2 || h <= 2) continue;
      const hook = (e) => e.closest('[data-t]')?.getAttribute('data-t') ?? '';
      found.push(a.e);
      out.push({ rule: 'text-overlap', hook: hook(a.e), element: a.e.tagName.toLowerCase() + (typeof a.e.className === 'string' && a.e.className ? '.' + a.e.className.trim().replace(/\s+/g, '.') : '') + ' "' + kit.label(a.e) + '"',
        other: hook(b.e) + ' > ' + b.e.tagName.toLowerCase() + (typeof b.e.className === 'string' && b.e.className ? '.' + b.e.className.trim().replace(/\s+/g, '.') : '') + ' "' + kit.label(b.e) + '"',
        detail: 'drawn over ' + hook(b.e) + ' "' + b.n.data.trim().slice(0, 30) + '" by ' + Math.round(w) + 'x' + Math.round(h) + ' px: ' + a.n.data.trim().slice(0, 30) });
    }
  }
  return out;
}`;

/** The expression that runs the rule on the element rootSelector and yields its problems. It runs after layoutProblemsJs: each problem's element is
 *  appended to that run's list, in the order of the problems. */
export function textOverlapJs(rootSelector: string): string {
  return `(${TEXT_OVERLAPS})(${LAYOUT_KIT}, document.querySelector(${JSON.stringify(rootSelector)}))`;
}
