// Layout probes, screenshots and the Fit manager state of --test=ui-text-size. The probes are scripts evaluated in a page: they measure and
// return a short list of problems, so the mode only asserts "no problems". Nothing here reads a real profile or the network.
import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, type WebContents } from 'electron';

/** The OS scale of this run (`--force-device-scale-factor=<d>`, else 1). A fractional scale drifts window sizes by 1-2 px, so sizes compare with a larger tolerance there. */
export const OS_DPR = Number(process.argv.find(a => a.startsWith('--force-device-scale-factor='))?.split('=')[1] ?? 1) || 1;
export const TOL = Number.isInteger(OS_DPR) ? 1 : 2;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

/** Where the screenshots go (the gate's log folder); `EVECYNO_TS_SHOTS` overrides it. */
export const SHOT_DIR = process.env.EVECYNO_TS_SHOTS ?? path.resolve(__dirname, '..', '..', 'tmp', 'test-logs', 'ui-text-size-shots');

/** The built Fit manager of this run (npm script `test:ui-text-size*` builds it with `--out ../tmp/ui-text-size-fm<tag>`, one folder per variant so parallel shards never share a build). */
export const FM_ID = 'dev.evecyno.fitmanager';
export const fmDist = (): string => path.resolve(__dirname, '..', '..', 'tmp', `ui-text-size-fm${OS_DPR === 1 ? '' : `-dpr${OS_DPR}`}`, 'dist', FM_ID);

/** A PNG of a page into SHOT_DIR as `dpr<d>-<name>.png`; capturePage can fail while a surface is re-created, so a few tries. Returns the file, or '' when it could not be taken. */
export async function shot(wc: WebContents | undefined, name: string): Promise<string> {
  if (!wc || wc.isDestroyed()) return '';
  for (let i = 0; i < 20; i++) {
    try {
      const img = await wc.capturePage();
      if (!img.isEmpty()) {
        fs.mkdirSync(SHOT_DIR, { recursive: true });
        const f = path.join(SHOT_DIR, `dpr${OS_DPR}-${name}.png`);
        fs.writeFileSync(f, img.toPNG());
        return f;
      }
    } catch { /* retry */ }
    await sleep(100);
  }
  return '';
}

/** A host page: no horizontal overflow, no element clipping its content sideways or vertically, the title-bar buttons keep their 42 px (chrome.ts BUTTON_W) and stay inside the viewport. Result: `{ vw, vh, sw, n, problems }`. */
export const LAYOUT_JS = `(() => {
  const de = document.documentElement, vw = innerWidth, vh = innerHeight, problems = [];
  const sw = Math.max(de.scrollWidth, document.body ? document.body.scrollWidth : 0);
  if (sw > vw + 1) problems.push('scrollWidth ' + sw + ' > innerWidth ' + vw);
  const tb = [...document.querySelectorAll('.tb-b')].filter(b => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
  for (const b of tb) { const r = b.getBoundingClientRect(); if (r.width < 41.5) problems.push('title-bar button ' + Math.round(r.width * 10) / 10 + ' px'); if (r.left < -0.5 || r.right > vw + 1.5) problems.push('title-bar button outside ' + Math.round(r.left * 10) / 10 + '..' + Math.round(r.right * 10) / 10 + ' of ' + vw); } // innerWidth is a whole number, the layout width is not: 1.5 px of slack
  // An element inside the viewport that clips its own content (overflow-x hidden, auto or scroll; overflow-y hidden or clip, with more content than room; a y scroller (auto, scroll) keeps its content reachable) hides text the document-level check cannot see: .main is overflow:hidden.
  // The allowlist is the deliberate cut: an element with text-overflow: ellipsis or -webkit-line-clamp (its own style) is expected to cut a long name.
  const clipped = [], name = e => (e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\\s+/).join('.') : '')).slice(0, 60);
  for (const e of document.querySelectorAll('body *')) {
    if (e === de || e === document.body) continue;
    const x = e.scrollWidth > e.clientWidth + 1, y = e.scrollHeight > e.clientHeight + 1; if (!x && !y) continue;
    const cs = getComputedStyle(e), ell = cs.textOverflow === 'ellipsis', clamp = cs.webkitLineClamp && cs.webkitLineClamp !== 'none';
    const cx = x && /^(hidden|auto|scroll)$/.test(cs.overflowX) && !ell, cy = y && /^(hidden|clip)$/.test(cs.overflowY) && !ell && !clamp; if (!cx && !cy) continue;
    const r = e.getBoundingClientRect(); if (!(r.width > 0 && r.height > 0) || r.right < 0 || r.left > vw || r.bottom < 0 || r.top > vh) continue;
    if (cx) clipped.push('clips sideways: ' + name(e) + ' ' + e.scrollWidth + '>' + e.clientWidth);
    if (cy) clipped.push('clips vertically: ' + name(e) + ' ' + e.scrollHeight + '>' + e.clientHeight);
  }
  for (const c of clipped.slice(0, 6)) problems.push(c);
  return { vw, vh, sw, n: tb.length, problems };
})()`;

/** Settings > Appearance, the text size slab: all five buttons and Reset are there, inside the viewport horizontally, each on one line, none clipped. Result: `{ n, problems }` or null when the slab is absent. */
export const slabJs = (scope: string | null): string => `(() => {
  const root = ${scope === null ? 'document' : `document.querySelector(${JSON.stringify(scope)})`}; if (!root) return null; // scoped: a Settings slab mounted under the wizard's scrim is not the wizard's
  const first = root.querySelector('[data-ts-set]'), slab = first && first.closest('.slab'); if (!slab) return null;
  slab.scrollIntoView({ block: 'center' });
  const vw = innerWidth, vh = innerHeight, problems = [];
  const sr = slab.getBoundingClientRect(); if (sr.bottom <= 0 || sr.top >= vh || sr.right <= 0 || sr.left >= vw) problems.push('the slab is outside the viewport (' + Math.round(sr.top) + '..' + Math.round(sr.bottom) + ' of ' + vh + ')');
  const lines = e => { const r = document.createRange(); r.selectNodeContents(e); return new Set([...r.getClientRects()].filter(x => x.width > 0).map(x => Math.round(x.top / 3))).size; };
  const btns = [...slab.querySelectorAll('[data-ts-set]')], reset = slab.querySelector('[data-ts-reset]');
  if (btns.length !== 5) problems.push(btns.length + ' size buttons');
  for (const e of [...btns, ...(reset ? [reset] : [])]) {
    const r = e.getBoundingClientRect(), name = (e.textContent || '').trim();
    if (r.width <= 0 || r.height <= 0) problems.push(name + ' not visible');
    if (r.left < -0.5 || r.right > vw + 0.5) problems.push(name + ' outside the viewport (' + Math.round(r.left) + '..' + Math.round(r.right) + ' of ' + vw + ')');
    if (r.bottom <= 0 || r.top >= vh) problems.push(name + ' not in the viewport vertically (' + Math.round(r.top) + '..' + Math.round(r.bottom) + ' of ' + vh + ')');
    if (lines(e) > 1) problems.push(name + ' wraps');
    if (e.scrollWidth > e.clientWidth + 1) problems.push(name + ' clipped ' + e.scrollWidth + '>' + e.clientWidth);
  }
  // The wizard's note is the p.note2 below the slab (inside the dialog); a scoped probe must find it, so a note that is missing is a problem, never a silent skip.
  const note = slab.querySelector('[data-ts-note]') || ${scope === null ? 'null' : "root.querySelector('[data-ts-note]')"};
  ${scope === null ? '' : "if (!note) problems.push('no note');"}
  if (note && note.scrollWidth > note.clientWidth + 1) problems.push('note clipped');
  return { n: btns.length, problems };
})()`;
export const SLAB_JS = slabJs(null);

/** The small-window notice as drawn at the pop-out's CSS size, with the size it was drawn at. */
export const POP_STATE_JS = `({ w: innerWidth, h: innerHeight, state: (() => { const d = document.querySelector('.scrim .dlg'); if (!d) return 'none';
  const b = [...d.querySelectorAll('.dlg-f .btn')].map(x => x.textContent.trim());
  if (b.length === 1 && b[0] === 'Show request' && !d.querySelector('.dlg-l, .req')) return 'notice';
  return b.includes('Deny') ? 'prompt' : 'other:' + b.join('|'); })() })`;

/**
 * A first-run wizard step, measured inside `.scrim .dlg` only: the dialog and every footer button inside the viewport and reachable at their centre (nothing covers them),
 * no button text on two lines, no element of the dialog clipping its content sideways (a vertical scroller is reachable, so only overflow hidden/clip is a problem; an ellipsis is the deliberate cut),
 * no text that leaves the dialog sideways, and a plugin list that shows at least one whole row. Result: `{ vw, vh, title, hdr, bars, cols, h2, buttons, scroll, problems }` or null without a dialog.
 */
export const WIZARD_JS = `(() => {
  const d = document.querySelector('.scrim .dlg'); if (!d) return null;
  const vw = innerWidth, vh = innerHeight, problems = [], dr = d.getBoundingClientRect();
  const nm = e => (e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\\s+/).join('.') : '')).slice(0, 50);
  // A line is a run of boxes that overlap vertically: an inline icon taller than the text (a button's glyph) is the same line, and the rounded-top count of the slab probe would call it two at a fractional pixel ratio.
  const lines = e => { const r = document.createRange(); r.selectNodeContents(e); const q = [...r.getClientRects()].filter(x => x.width > 0).sort((a, b) => a.top - b.top); let n = 0, end = -Infinity; for (const x of q) { if (x.top >= end - 1) { n++; end = x.bottom; } else end = Math.max(end, x.bottom); } return n; };
  const inView = (r, what) => { if (!(r.width > 0 && r.height > 0)) problems.push(what + ' not visible'); else if (r.left < -0.5 || r.top < -0.5 || r.right > vw + 0.5 || r.bottom > vh + 0.5) problems.push(what + ' outside ' + Math.round(r.left) + ',' + Math.round(r.top) + ',' + Math.round(r.right) + ',' + Math.round(r.bottom) + ' of ' + vw + 'x' + vh); };
  inView(dr, 'dialog');
  const bs = [...d.querySelectorAll('.dlg-f .btn')];
  for (const b of bs) {
    const r = b.getBoundingClientRect(), name = 'button ' + b.textContent.trim();
    inView(r, name);
    if (r.width > 0 && r.height > 0) { const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); if (!(t && b.contains(t))) problems.push(name + ' not reachable at its centre'); }
    if (lines(b) > 1) problems.push(name + ' wraps');
    if (b.scrollWidth > b.clientWidth + 1) problems.push(name + ' clipped ' + b.scrollWidth + '>' + b.clientWidth);
  }
  const clipped = [];
  for (const e of [d, ...d.querySelectorAll('*')]) {
    const x = e.scrollWidth > e.clientWidth + 1, y = e.scrollHeight > e.clientHeight + 1; if (!x && !y) continue;
    const cs = getComputedStyle(e), ell = cs.textOverflow === 'ellipsis', clamp = cs.webkitLineClamp && cs.webkitLineClamp !== 'none';
    const cx = x && /^(hidden|auto|scroll)$/.test(cs.overflowX) && !ell, cy = y && /^(hidden|clip)$/.test(cs.overflowY) && !ell && !clamp; if (!cx && !cy) continue;
    const r = e.getBoundingClientRect(); if (!(r.width > 0 && r.height > 0)) continue;
    if (cx) clipped.push('clips sideways: ' + nm(e) + ' ' + e.scrollWidth + '>' + e.clientWidth);
    if (cy) clipped.push('clips vertically: ' + nm(e) + ' ' + e.scrollHeight + '>' + e.clientHeight);
  }
  for (const c of clipped.slice(0, 6)) problems.push(c);
  const leaks = [];
  for (const e of d.querySelectorAll('*')) {
    if (e.children.length > 0 || !(e.textContent || '').trim()) continue;
    const r = e.getBoundingClientRect(); if (!(r.width > 0 && r.height > 0)) continue;
    if (r.right > dr.right + 0.5 || r.left < dr.left - 0.5) leaks.push('text leaves the dialog: ' + nm(e) + ' ' + Math.round(r.left) + '..' + Math.round(r.right) + ' of ' + Math.round(dr.left) + '..' + Math.round(dr.right));
  }
  for (const c of leaks.slice(0, 4)) problems.push(c);
  const slab = d.querySelector('.slab'), row = slab && slab.querySelector('.hr');
  if (slab && row && slab.clientHeight < row.getBoundingClientRect().height - 1) problems.push('the list shows less than one row (' + slab.clientHeight + ' of ' + Math.round(row.getBoundingClientRect().height) + ')');
  const body = d.querySelector('.dlg-b'), steps = d.querySelector('.steps');
  return { vw, vh, title: (d.querySelector('.dlg-h') || {}).textContent || '', hdr: ((d.querySelector('.dlg-h .r') || {}).textContent || '').trim(), bars: [...d.querySelectorAll('.steps i')].filter(i => i.classList.contains('on')).length + '/' + d.querySelectorAll('.steps i').length,
    cols: steps ? getComputedStyle(steps).gridTemplateColumns.split(' ').length : 0, h2: ((d.querySelector('h2') || {}).textContent || '').trim(), buttons: bs.map(b => b.textContent.trim()), scroll: body ? Math.round(body.scrollHeight - body.clientHeight) : 0, problems };
})()`;

/** The permission prompt in a host page: the dialog and every footer button inside the viewport. Result: `{ buttons, problems }`. */
export const PROMPT_JS = `(() => {
  const d = document.querySelector('.scrim .dlg'); if (!d) return null;
  const vw = innerWidth, vh = innerHeight, problems = [];
  const inside = (e, what) => { const r = e.getBoundingClientRect(); if (!(r.width > 0 && r.height > 0)) problems.push(what + ' not visible'); else if (r.left < -0.5 || r.top < -0.5 || r.right > vw + 0.5 || r.bottom > vh + 0.5) problems.push(what + ' outside ' + Math.round(r.left) + ',' + Math.round(r.top) + ',' + Math.round(r.right) + ',' + Math.round(r.bottom) + ' of ' + vw + 'x' + vh); };
  inside(d, 'dialog');
  const bs = [...d.querySelectorAll('.dlg-f .btn')];
  for (const b of bs) inside(b, 'button ' + b.textContent.trim());
  return { buttons: bs.map(b => b.textContent.trim()), problems };
})()`;

/**
 * The Fit manager stats column (rail) as a named state: the DOES NOT FIT banner, the blocks, the resist bars (Shield, Armor, Hull layers with their gauges) and every value cell.
 * `problems` lists what wraps or clips: the three layer columns and their gauges inside the rail, no horizontal scroll in the rail, no value cell wider than itself or on two lines.
 * Result: `{ titles, banner, layers, gauges, cells, problems, rail }` or null when the rail is not drawn.
 */
export const FM_RAIL_JS = `(() => {
  const pane = document.querySelector('.fm-rail-pane'); if (!pane || pane.getBoundingClientRect().width <= 0) return null;
  // At a narrow width the rail is stacked below the editor, off screen: bring it into view first, and assert that the pane and its resist block really are in the viewport (a probe that measures
  // a pane at top:3000px proves nothing). Every block title is scrolled into view in turn, so a block that no scroll can reach fails.
  const vw = innerWidth, vh = innerHeight, problems = [];
  const seen = (e, what) => { const r = e.getBoundingClientRect(); if (!(r.width > 0 && r.height > 0)) problems.push(what + ' not visible'); else if (r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) problems.push(what + ' outside the viewport ' + Math.round(r.left) + ',' + Math.round(r.top) + ',' + Math.round(r.right) + ',' + Math.round(r.bottom) + ' of ' + vw + 'x' + vh); };
  pane.scrollIntoView({ block: 'start' });
  seen(pane, 'rail pane');
  for (const h of pane.querySelectorAll('.fm-blk-h')) { h.scrollIntoView({ block: 'nearest' }); seen(h, 'block ' + (h.firstChild ? h.firstChild.textContent : h.textContent).trim()); }
  const lays0 = pane.querySelector('.fm-lays'); if (lays0) { lays0.scrollIntoView({ block: 'center' }); seen(lays0, 'resist block'); } else problems.push('no resist block');
  const pr = pane.getBoundingClientRect();
  const lines = e => { const r = document.createRange(); r.selectNodeContents(e); return new Set([...r.getClientRects()].filter(x => x.width > 0).map(x => Math.round(x.top / 4))).size; };
  const clip = (e, what) => { if (e.scrollWidth > e.clientWidth + 1) problems.push(what + ' clipped ' + e.scrollWidth + '>' + e.clientWidth); };
  const within = (e, what) => { const r = e.getBoundingClientRect(); if (r.width > 0 && (r.right > pr.right + 0.5 || r.left < pr.left - 0.5)) problems.push(what + ' leaves the rail ' + Math.round(r.left) + '..' + Math.round(r.right) + ' of ' + Math.round(pr.left) + '..' + Math.round(pr.right)); };
  const rail = pane.querySelector('.fm-rail') || pane;
  clip(rail, 'rail'); clip(pane, 'pane');
  const titles = [...pane.querySelectorAll('.fm-blk-h')].map(e => (e.firstChild ? e.firstChild.textContent : e.textContent).trim());
  const banner = (pane.querySelector('.fm-blk.is-bad[role="alert"] .fm-blk-h') || {}).textContent || null;
  const lays = [...pane.querySelectorAll('.fm-lay')], gauges = [...pane.querySelectorAll('.fm-gauge')];
  for (const e of pane.querySelectorAll('.fm-lays')) { clip(e, 'resist block'); within(e, 'resist block'); }
  lays.forEach((e, i) => { clip(e, 'layer ' + i); within(e, 'layer ' + i); });
  gauges.forEach((e, i) => { clip(e, 'gauge ' + i); within(e, 'gauge ' + i); });
  // The table cells of the rail ellipsize by design (table-layout:fixed, text-overflow:ellipsis): a cell whose text is cut hides a value, so every td must show all of it at 125 and 150 %.
  for (const td of pane.querySelectorAll('.fm-tbl td')) { if (td.getBoundingClientRect().width > 0 && td.scrollWidth > td.clientWidth + 1) problems.push('table cell "' + (td.textContent || '').trim().slice(0, 24) + '" truncated ' + td.scrollWidth + '>' + td.clientWidth); }
  const cells = [...pane.querySelectorAll('.fm-res-v, .fm-kv > b, .fm-gauge-v, .fm-gauge-k, .fm-big')].filter(e => e.getBoundingClientRect().width > 0);
  for (const e of cells) {
    const t = (e.textContent || '').trim().slice(0, 24);
    clip(e, 'value ' + t); within(e, 'value ' + t);
    if (lines(e) > 1) problems.push('value ' + t + ' wraps in ' + lines(e) + ' lines');
  }
  return { titles, banner, layers: lays.length, gauges: gauges.length, cells: cells.length, problems: problems.slice(0, 16), rail: Math.round(pr.width) + 'x' + Math.round(pr.height) };
})()`;

/** The blocks the named state must show (the plan's list). A title matches case-insensitively as a substring. */
export const FM_BLOCKS = ['Resources', 'Damage', 'Tank', 'Capacitor', 'Navigation', 'Targeting', 'Drones'];

/** Scrolls the Fit manager rail so a named part is in view for a screenshot: 'top' = the first block, 'resists' = the Shield/Armor/Hull resist block. Result: whether it intersects the viewport. */
export const fmScrollJs = (what: 'top' | 'resists'): string => `(() => {
  const pane = document.querySelector('.fm-rail-pane'); if (!pane) return false;
  pane.scrollIntoView({ block: 'start' });
  const rail = pane.querySelector('.fm-rail'); const t = ${what === 'top'} ? pane.querySelector('.fm-blk-h') : pane.querySelector('.fm-lays');
  if (!t) return false;
  if (${what === 'top'}) { if (rail) rail.scrollTop = 0; } else t.scrollIntoView({ block: 'center' });
  const r = t.getBoundingClientRect(); return r.width > 0 && r.bottom > 0 && r.top < innerHeight;
})()`;

/**
 * Negative controls for the probes above: a scratch page with one planted fault per probe, run through the real probe scripts. A probe that stops seeing its fault would pass every
 * layout check for the wrong reason. Result: one `{ name, ok, detail }` per control.
 */
export async function probeControls(): Promise<{ name: string; ok: boolean; detail: string }[]> {
  const html = `<!doctype html><meta charset=utf-8><body style="margin:0">
    <div id=clipx style="width:50px;overflow-x:hidden;white-space:nowrap"><div style="width:300px">sideways</div></div>
    <div id=clipy style="height:20px;overflow-y:hidden"><div style="height:200px">vertical</div></div>
    <div id=ok style="width:50px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">an ellipsis cut is allowed here</div>
    <div class=fm-rail-pane style="width:300px"><div class=fm-lays>x</div><table class=fm-tbl style="table-layout:fixed;width:30px"><tr><td style="overflow:hidden;white-space:nowrap">a truncated cell value</td></tr></table></div>
    <div class=slab style="position:fixed;left:0;top:3000px"><button data-ts-set=90>90</button></div>`;
  const w = new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: { sandbox: true } });
  try {
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    const run = async (js: string): Promise<{ problems: string[] } | null> => w.webContents.executeJavaScript(js) as Promise<{ problems: string[] } | null>;
    const lay = (await run(LAYOUT_JS))?.problems ?? [], rail = (await run(FM_RAIL_JS))?.problems ?? [], slab = (await run(SLAB_JS))?.problems ?? [];
    const has = (l: string[], re: RegExp) => l.some(x => re.test(x));
    return [
      { name: 'clip-x', ok: has(lay, /clips sideways: div#clipx/), detail: JSON.stringify(lay) },
      { name: 'clip-y', ok: has(lay, /clips vertically: div#clipy/), detail: JSON.stringify(lay) },
      { name: 'ellipsis-allowed', ok: !has(lay, /div#ok/), detail: JSON.stringify(lay) },
      { name: 'truncated-cell', ok: has(rail, /table cell .* truncated/), detail: JSON.stringify(rail) },
      { name: 'slab-out-of-view', ok: has(slab, /the slab is outside the viewport/), detail: JSON.stringify(slab) },
    ];
  } finally { w.destroy(); }
}

/** Negative controls for WIZARD_JS: a sound dialog reports nothing; a dialog with a clipped element, text leaking out, a footer button off screen and one that wraps reports each. */
export async function wizardControls(): Promise<{ name: string; ok: boolean; detail: string }[]> {
  const dlg = (body: string, foot: string): string => `<!doctype html><meta charset=utf-8><body style="margin:0;font:14px sans-serif"><div class=scrim><div class=dlg style="position:fixed;left:50px;top:20px;width:300px;height:200px;background:#ddd">
    <div class=dlg-h>Set up EVE-Cyno<span class=r>EVE-Cyno host step 1 of 5</span></div><div class=dlg-b style="position:relative">${body}</div><div class=dlg-f style="position:absolute;left:0;bottom:0">${foot}</div></div></div>`;
  const run = async (html: string): Promise<string[]> => {
    const w = new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: { sandbox: true } });
    try { await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)); return ((await w.webContents.executeJavaScript(WIZARD_JS)) as { problems: string[] } | null)?.problems ?? ['no dialog']; } finally { w.destroy(); }
  };
  const has = (l: string[], re: RegExp) => l.some(x => re.test(x));
  const clean = await run(dlg('<p>fine</p>', '<button class=btn>Skip setup</button> <button class=btn>Continue</button>'));
  const clip = await run(dlg('<div id=wc style="width:40px;overflow-x:hidden;white-space:nowrap"><div style="width:300px">clipped text</div></div>', '<button class=btn>Continue</button>'));
  const leak = await run(dlg('<span style="position:absolute;left:230px;white-space:nowrap">leaks out of the dialog</span>', '<button class=btn>Continue</button>'));
  const off = await run(dlg('<p>x</p>', '<button class=btn style="position:fixed;left:0;top:3000px">Continue</button>'));
  const wrap = await run(dlg('<p>x</p>', '<button class=btn style="width:30px;white-space:normal">Skip setup</button>'));
  const covered = await run(dlg('<p>x</p><div style="position:fixed;left:0;top:0;width:800px;height:600px;z-index:9"></div>', '<button class=btn>Continue</button>'));
  return [
    { name: 'wizard-clean', ok: clean.length === 0, detail: JSON.stringify(clean) },
    { name: 'wizard-clip', ok: has(clip, /clips sideways: div/), detail: JSON.stringify(clip) },
    { name: 'wizard-leak', ok: has(leak, /text leaves the dialog/), detail: JSON.stringify(leak) },
    { name: 'wizard-button-off', ok: has(off, /button Continue outside/), detail: JSON.stringify(off) },
    { name: 'wizard-button-wraps', ok: has(wrap, /wraps/), detail: JSON.stringify(wrap) },
    { name: 'wizard-button-covered', ok: has(covered, /not reachable/), detail: JSON.stringify(covered) },
  ];
}
