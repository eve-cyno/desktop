// FM-status-narrow: the status lines in a narrow window, in the real page with the real layout engine (node tests have none).
// At 400x760 and 320x700 the page gets a shares line with three shared names, one of 37 characters, built as status-view.ts builds it (footer.fm-status, a span, button.fm-btn.is-sm
// "Stop sharing") and placed after the real status lines. Then: Stop sharing lies inside the window and the root, nothing covers it, no status line is clipped or overlaps the next
// line, the names are not cut, and in the one-share line the dot stands on the row of the first line of the text.
// The shares themselves are not made through the Skills menu: that needs an ask first and a trusted switch per pilot, and this check is about the layout of the line.
// It fails when the first rule of the l7 status group (`.fm>.fm-status{flex:none;...}`) is missing: the column then shrinks the line to core's 25px.
import type { AiCtx } from './testmode-fitmanager-ai';

const NAMES = ['Alpha Fixture', 'Beta Fixture', 'Maximiliana-Constantinea Vanderhoeven'];   // the last one has 37 characters

/** Run inside the page: put the shares line in, measure, return the problems (empty when all is well). */
const MEASURE = `(() => {
  const names = ${JSON.stringify(NAMES)};
  const root = document.querySelector('.fm');
  if (!root) return ['no .fm root'];
  for (const s of [...root.querySelectorAll(':scope > .fm-status')]) if (s.querySelector('button')) s.remove();   // an ST-2 of earlier checks
  const st2 = document.createElement('footer'); st2.className = 'fm-status'; st2.setAttribute('role', 'status');
  const txt = document.createElement('span'); txt.textContent = 'Shared with AI Chat: ' + names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
  const stop = document.createElement('button'); stop.className = 'fm-btn is-sm'; stop.type = 'button'; stop.textContent = 'Stop sharing';
  st2.append(txt, stop);
  const lines = [...root.querySelectorAll(':scope > .fm-status')];
  if (lines.length === 0) return ['no status line (ST-1) in the page'];
  lines[lines.length - 1].after(st2);
  const all = [...root.querySelectorAll(':scope > .fm-status')];
  const bad = [];
  const vw = innerWidth, vh = innerHeight, eps = 1;
  const rc = (e) => e.getBoundingClientRect();
  const R = rc(root), b = rc(stop);
  if (b.width === 0 || b.height === 0) bad.push('Stop sharing has no size');
  if (b.left < -eps || b.top < -eps || b.right > vw + eps || b.bottom > vh + eps) bad.push('Stop sharing is outside the window: ' + JSON.stringify([b.left, b.top, b.right, b.bottom].map(Math.round)) + ' in ' + vw + 'x' + vh);
  if (b.left < R.left - eps || b.right > R.right + eps || b.bottom > R.bottom + eps) bad.push('Stop sharing is outside the panel: ' + JSON.stringify([b.left, b.top, b.right, b.bottom].map(Math.round)) + ' in ' + JSON.stringify([R.left, R.top, R.right, R.bottom].map(Math.round)));
  const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
  if (!hit || !(hit === stop || stop.contains(hit))) bad.push('something covers Stop sharing: ' + (hit ? hit.tagName + '.' + hit.className : 'nothing'));
  all.forEach((s, i) => {
    const r = rc(s), tag = 'status line ' + (i + 1) + (s === st2 ? ' (ST-2)' : '');
    if (s.scrollHeight > s.clientHeight + eps) bad.push(tag + ' is clipped: scrollHeight ' + s.scrollHeight + ' > clientHeight ' + s.clientHeight);
    const kids = [...s.children].map(rc);
    if (kids.length && Math.max(...kids.map(k => k.bottom)) > r.bottom + eps) bad.push(tag + ' holds a child below its bottom edge');
    const next = all[i + 1] || root.querySelector(':scope > .fm-legal');
    if (next && r.bottom > rc(next).top + eps) bad.push(tag + ' overlaps the next line by ' + Math.round(r.bottom - rc(next).top) + ' px');
    for (const sp of s.querySelectorAll(':scope > span:not(.fm-dot):not(.fm-spin)')) if (sp.scrollWidth > sp.clientWidth + eps) bad.push(tag + ': text is cut sideways (scrollWidth ' + sp.scrollWidth + ' > ' + sp.clientWidth + ')');
  });
  const legal = root.querySelector(':scope > .fm-legal');
  if (legal && rc(legal).bottom > vh + eps) bad.push('the disclaimer is below the window');
  // ST-1: the dot and the first line of the text stand on one row
  for (const s of all) {
    const dot = s.querySelector(':scope > .fm-dot, :scope > .fm-spin'); if (!dot) continue;
    const t = dot.nextElementSibling; if (!t || !t.firstChild) { bad.push('ST-1: no text after the dot'); continue; }
    const rg = document.createRange(); rg.selectNodeContents(t);
    const first = rg.getClientRects()[0], d = rc(dot), mid = d.top + d.height / 2;
    if (!first) { bad.push('ST-1: the text has no box'); continue; }
    if (mid < first.top - eps || mid > first.bottom + eps) bad.push('ST-1: the dot (middle ' + Math.round(mid) + ') is not on the first text row (' + Math.round(first.top) + '-' + Math.round(first.bottom) + ')');
    if (d.right > first.left + eps) bad.push('ST-1: the dot is not left of the text');
  }
  return bad;
})()`;

/** Call from the fitmanager step with the plugin id. The window is put back to 1280x800 at the end. */
export async function statusNarrowCheck(c: AiCtx, id: string): Promise<void> {
  const { host, win, js, waitFor } = c;
  const fill = async (w: number, h: number): Promise<void> => {
    win.setContentSize(w, h); host.placeView(id, { win, bounds: { x: 0, y: 0, width: w, height: h } });
    await waitFor(`the page to fill ${w}x${h}`, 8_000, () => js<boolean>(`innerWidth === ${w} && innerHeight === ${h}`));
    await new Promise(r => setTimeout(r, 500));
  };
  const problems: string[] = [];
  try {
    for (const [w, h] of [[400, 760], [320, 700]] as const) {
      await fill(w, h);
      const bad = await js<string[]>(MEASURE);
      for (const p of bad) problems.push(`${w}x${h}: ${p}`);
      if (bad.length > 0) await c.shot(`fm-status-narrow-${w}`).catch(() => undefined);
    }
  } finally {
    await fill(1280, 800).catch(() => undefined);
  }
  if (problems.length > 0) throw new Error(`FM-status-narrow: ${problems.join('; ')}`);
}
