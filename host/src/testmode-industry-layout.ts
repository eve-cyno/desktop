/**
 * The test.sh steps industry-layout-wide, -560, -420 and -light (PARTS below): the shipped Industry plugin in real Chromium, every scene at the
 * widths of the part (1280, 1000, 560 and 420 px; the light scheme at 560 only), checked by the six layout rules: no cut text, no cut text in a field or select, no control outside its box, no two controls on top of each other, no control under
 * another layer, no sideways scroll (testmode-layout-rules.ts), and
 * no text drawn over other text (testmode-layout-text-overlap.ts). One rule of this step alone: no element with the `hidden` attribute has a box
 * (a `display` rule of the style sheet would otherwise show it). And on the narrow widths a pressed control of Build or buy stays at its place
 * (testmode-layout-stay-put.ts). Some places have their own checks, and at 560 and 420 px (and each less the scrollbar) no word of a name may be
 * split across lines (testmode-layout-places.ts).
 * Before the scenes each rule gets a planted fault it must report and a legitimate twin it must not. A defect not in KNOWN fails the step, and so
 * does a KNOWN one that is gone. A KNOWN entry names the rule, the hook (and, for two controls, the hook of the other), the scenes and widths, and
 * a reason: it has no count, so a second element of the same kind in a listed place is a failure only when the entry names its `element`. Pictures of what was found are in tmp/<part>/shots (one folder per part).
 * The world (testmode-industry-world.ts) needs the fake SSO and tools/industry-eye; test.sh industry_eye_check sets them.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Cynod } from './cynod';
import { done } from './testmodes';
import { waitFor } from './testmode-fitmanager';
import { LAYOUT_RULES, layoutProblemsJs } from './testmode-layout-rules';
import type { Cover, LayoutProblem, LayoutReport, LayoutRule, Scroller } from './testmode-layout-rules';
import { TEXT_OVERLAP, textOverlapJs } from './testmode-layout-text-overlap';
import type { TextOverlapProblem } from './testmode-layout-text-overlap';
import { checkStayPut } from './testmode-layout-stay-put';
import { moreProblemsJs, MORE_RULES, type MoreRule } from './testmode-layout-more';
import type { MoreProblem } from './testmode-layout-more';
import { MORE_WIDTHS, NAMELESS, PLACES_OF, placesJs, wordsJs } from './testmode-layout-places';
import type { Place, PlaceReport } from './testmode-layout-places';
import { AVATAR, ID, J, openIndustryWorld, sleep } from './testmode-industry-world';

const HIDDEN_SHOWN = 'hidden-shown';
type Rule = LayoutRule | typeof TEXT_OVERLAP | typeof HIDDEN_SHOWN | MoreRule;
type HiddenProblem = Omit<LayoutProblem, 'rule'> & { rule: typeof HIDDEN_SHOWN };
/** Elements under `root` with the `hidden` attribute that still have a box. Their elements join the other rules' list, in the order of the problems. */
const hiddenShownJs = (root: string): string => `[...document.querySelector(${J(root)}).querySelectorAll('[hidden]')]
  .filter((e) => getComputedStyle(e).visibility !== 'hidden' && [...e.getClientRects()].some((r) => r.width > 0 && r.height > 0))
  .map((e) => { window.__layoutFound.push(e); const r = e.getBoundingClientRect();
    return { rule: '${HIDDEN_SHOWN}', hook: e.closest('[data-t]')?.getAttribute('data-t') ?? '', element: e.tagName.toLowerCase() + [...e.classList].map((c) => '.' + c).join(''),
      detail: 'has the hidden attribute and a box of ' + Math.round(r.width) + 'x' + Math.round(r.height) + ' px: ' + e.textContent.trim().slice(0, 30) }; })`;
/** The step is split in parts that run side by side, each under the step limit. A part is a set of widths, a scheme and the widths of the stay-put check. Colours do not
 * move boxes, so every geometry rule gives the same answer in both schemes: the light part runs the scenes once, at one width, to see what is shown and read. */
const PARTS = {
  'industry-layout-wide': { widths: [1280, 1000], scheme: 'dark', stay: [], plants: true },
  'industry-layout-560': { widths: [560], scheme: 'dark', stay: [560], plants: false },
  'industry-layout-420': { widths: [420], scheme: 'dark', stay: [420], plants: false },
  'industry-layout-light': { widths: [560], scheme: 'light', stay: [], plants: false },
} as const;
export type LayoutPart = keyof typeof PARTS;
/** LAYOUT_PICS=<path prefix>: a picture of every scene at every width is saved as <prefix>-<scene>-<width>-<scheme>.png; LAYOUT_SCHEME=light draws the light scheme. */
const PICS = process.env.LAYOUT_PICS ?? '';
const HEIGHT = 800;
const SCROLLBAR = 15;
/** 22 pilots: the first four with many slots, the other 18 with one of each kind (50 manufacturing and 38 reaction slots). */
const PILOTS = Array.from({ length: 22 }, (_, i) => 90000201 + i);
const SLOT_SKILLS = [3387, 24625, 3406, 24624, 45748, 45749];
/** Skills of a hull build beyond the catalog's: the job-time skills, Capital Ship Construction and the science skills. */
const NAMED_SKILLS = [3380, 3388, 45746, 3402, 3403, 3409, 22242, 11433, ...Array.from({ length: 15 }, (_, i) => 11441 + i), 11529, 25538, 81896];

/** The boxes that are designed to scroll sideways. An entry that no scene sees scrolling fails. */
const SCROLLERS: Scroller[] = [];

/** The layers that are designed to be drawn over controls of the page. An entry that covers no control in any scene fails. */
const COVERS: Cover[] = [
  { selector: '.in-drawer', why: 'the assumptions drawer slides over the right part of the plan (position: fixed, wizard.css)' },
  { selector: '.in-split', why: 'the split of You pay opens as a popover under its tile, over the rows below' },
];

/** Layout defects that are known and not yet fixed: the step prints them, saves their picture and stays green; a vanished one fails. One entry is one
 *  defect named by rule, hook, the scenes and widths it is seen at and why it stays. `other`: the hook of the second control (an overlap or a cover);
 *  `element`: when given, every offending element of the entry must contain it, so a new one of the same hook is not hidden. */
interface Known { rule: LayoutRule; hook: string; other?: string; element?: string; name: string; why: string; /** scene -> the widths it is seen at */ at: Readonly<Record<string, readonly number[]>> }
const KNOWN: Known[] = [
];

/** One planted element set per rule: `fault` must be reported by that rule and no other, `twin` by none. Each is built inside a 200x100 box. */
const PLANT_SCROLLER = '#layout-planted-scroller';
const PLANTS: Record<Rule, { fault: string; twin: string }> = {
  'text-cut': {
    fault: `add('div', { width: '40px', overflow: 'hidden', whiteSpace: 'nowrap' }, 'planted text that does not fit')`,
    twin: `add('div', { width: '40px', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }, 'planted text that does not fit').title = 'planted text that does not fit'; add('span', { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, 'an inline box clips nothing')`,
  },
  'field-cut': {
    fault: `add('input', { width: '40px' }).value = 'planted text that does not fit'`,
    twin: `add('input', { width: '180px' }).value = 'planted text that fits'`,
  },
  'control-outside': {
    fault: `add('button', { position: 'absolute', left: '-30px', top: '0', width: '50px' }, 'out')`,
    twin: `add('button', { display: 'block', marginLeft: '150px', width: '50px' }, 'in', add('div', { width: '250px' }, '', add('div', { width: '100px', overflowX: 'auto' }, '', box, 'layout-planted-scroller')))`,
  },
  'controls-overlap': {
    fault: `add('button', { position: 'absolute', left: '0', top: '0', width: '60px', height: '24px' }, 'one'); add('button', { position: 'absolute', left: '30px', top: '0', width: '60px', height: '24px' }, 'two')`,
    twin: `add('label', { position: 'absolute', left: '0', top: '0', width: '90px', height: '24px' }, 'name').htmlFor = 'layout-planted-input'; add('input', { position: 'absolute', left: '40px', top: '0', width: '60px', height: '24px' }, '', box, 'layout-planted-input')`,
  },
  'layer-cover': {
    fault: `add('button', { position: 'absolute', left: '0', top: '0', width: '60px', height: '24px' }, 'under'); add('div', { position: 'fixed', left: '70px', top: '70px', width: '40px', height: '40px', zIndex: '5', background: '#333' })`,
    twin: `add('button', { position: 'absolute', left: '0', top: '0', width: '60px', height: '24px' }, 'beside'); add('div', { position: 'fixed', left: '120px', top: '70px', width: '40px', height: '40px', zIndex: '5', background: '#333' }); add('button', { position: 'absolute', left: '0', top: '40px', width: '60px', height: '24px' }, 'ghost'); add('div', { position: 'fixed', left: '70px', top: '100px', width: '40px', height: '40px', zIndex: '5', pointerEvents: 'none' })`,
  },
  // the twins: tight lines, a row under a sticky header, a shortened name beside its neighbour
  'text-overlap': {
    fault: `add('div', {}, 'planted name'); add('div', { position: 'absolute', left: '20px', top: '4px' }, 'planted pilot')`,
    twin: `add('div', { fontSize: '12px', lineHeight: '12px' }, '', add('div', {}, '', box)).append('first tight line', add('div', {}, 'second tight line'));
      const list = add('div', { height: '40px', overflow: 'auto', background: '#000' }); add('div', { position: 'sticky', top: '0', background: '#000' }, 'head', list); add('div', { height: '20px' }, 'row one', list); add('div', { height: '200px' }, 'row two', list); list.scrollTop = 12;
      const row = add('div', { display: 'grid', gridTemplateColumns: '60px 60px' }); add('span', { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, 'a very long planted name', row).title = 'a very long planted name'; add('span', {}, 'next', row)`,
  },
  'hidden-shown': {
    fault: `add('div', { display: 'block', width: '20px', height: '10px' }, 'x').hidden = true`,
    twin: `add('div', { width: '20px', height: '10px' }, 'x').hidden = true`,
  },
  // the rules of the layout round (testmode-layout-more.ts): the planted bars sit in a track of 200 px, the fill at --l and --w percent of it
  'bar-edge': {
    fault: `const trk = add('div', { position: 'relative', width: '200px', height: '16px' }); const b = add('div', { padding: '0 4px', whiteSpace: 'nowrap', font: '10.5px/14px sans-serif' }, 'planted label', trk); b.className = 'in-barc'; b.style.setProperty('--l', '10'); b.style.setProperty('--w', '20')`,
    twin: `const trk = add('div', { position: 'relative', width: '200px', height: '16px' }); const b = add('div', { padding: '0 4px', whiteSpace: 'nowrap', font: '10.5px/14px sans-serif' }, 'planted label', trk); b.className = 'in-barc'; b.style.setProperty('--l', '60'); b.style.setProperty('--w', '20')`,
  },
  'label-gap': {
    fault: `const trk = add('div', { position: 'relative', width: '200px', height: '16px' }); const b = add('div', { padding: '0 4px', whiteSpace: 'nowrap', font: '10.5px/14px sans-serif' }, 'planted label', trk); b.className = 'in-barc'; b.style.setProperty('--l', '60'); b.style.setProperty('--w', '20'); b.style.setProperty('--left', '1')`,
    twin: `const trk = add('div', { position: 'relative', width: '200px', height: '16px' }); const b = add('div', { padding: '0 4px', whiteSpace: 'nowrap', font: '10.5px/14px sans-serif' }, 'planted label', trk); b.className = 'in-barc'; b.style.setProperty('--l', '60'); b.style.setProperty('--w', '20'); b.style.setProperty('--left', '1'); b.style.textAlign = 'right'; b.style.paddingRight = '84px'`,
  },
  'ticks-touch': {
    fault: `const ax = add('div', { display: 'flex', justifyContent: 'flex-start', width: '200px', font: '10px sans-serif' }); ax.className = 'in-ticks'; add('span', { whiteSpace: 'nowrap' }, 'Dec 27', ax); add('span', { whiteSpace: 'nowrap' }, 'Jan 18, 2027', ax)`,
    twin: `const ax = add('div', { display: 'flex', justifyContent: 'space-between', width: '200px', font: '10px sans-serif' }); ax.className = 'in-ticks'; add('span', { whiteSpace: 'nowrap' }, 'Dec 27', ax); add('span', { whiteSpace: 'nowrap' }, 'Jan 18, 2027', ax)`,
  },
  'label-cut': {
    fault: `const row = add('div', {}); row.className = 'in-lrow'; const l = add('div', { width: '40px', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }, 'planted label that is long', row); l.className = 'in-ll'; l.title = 'planted label that is long'`,
    twin: `const row = add('div', {}); row.className = 'in-lrow'; const l = add('div', { width: '60px', overflowWrap: 'anywhere' }, 'planted name', row); l.className = 'in-ll'`,
  },
  'lone-word': {
    fault: `const c = add('div', { width: '80px' }); c.className = 'in-chip'; c.innerHTML = 'planted 30<br>h'`,
    twin: `const c = add('div', { width: '80px' }); c.className = 'in-chip'; c.innerHTML = 'planted<br>30 h'`,
  },
  'bars-hidden': {
    fault: `const tl = add('div', {}); tl.setAttribute('data-t', 'timeline'); const row = add('div', {}, '', tl); row.className = 'in-tl-row'; const t = add('div', { display: 'none' }, '', row); t.className = 'in-track'`,
    twin: `const tl = add('div', {}); tl.setAttribute('data-t', 'timeline'); const row = add('div', {}, '', tl); row.className = 'in-tl-row'; const t = add('div', { width: '100px', height: '10px' }, '', row); t.className = 'in-track'`,
  },
  'sticks-out': {
    fault: `const tile = add('div', { width: '100px', height: '30px' }); tile.className = 'in-tile'; const x = add('span', { display: 'block', width: '150px', height: '10px' }, '', tile); x.className = 'in-tl'`,
    twin: `const tile = add('div', { width: '100px', height: '30px' }); tile.className = 'in-tile'; const x = add('span', { display: 'block', width: '80px', height: '10px' }, '', tile); x.className = 'in-tl'`,
  },
  'note-squeezed': {
    fault: `const tile = add('div', { display: 'flex', width: '150px', boxSizing: 'border-box' }); tile.className = 'in-tile'; const x = add('span', { display: 'block', width: '50px', flexShrink: '0', whiteSpace: 'normal' }, 'twenty formulas not priced, left out', tile); x.className = 'in-tl'`,
    twin: `const tile = add('div', { display: 'flex', width: '150px', boxSizing: 'border-box' }); tile.className = 'in-tile'; const x = add('span', { display: 'block', width: '110px', flexShrink: '0', whiteSpace: 'normal' }, 'twenty formulas not priced, left out', tile); x.className = 'in-tl'`,
  },
  'page-sideways': {
    fault: `add('div', { width: '300px', height: '10px' }, '', add('div', { width: '100px', overflowX: 'auto' }))`,
    twin: `add('div', { width: '300px', height: '10px' }, '', add('div', { width: '100px', overflowX: 'auto' }, '', box, 'layout-planted-scroller'))`,
  },
};
/** More planted cases, about controls a scroller keeps out of view: the step never scrolls, and a fault down there counts like one above the fold. */
const TWO_OVERLAPPING = (top: number, parent: string): string => `add('button', { position: 'absolute', left: '0', top: '${top}px', width: '60px', height: '24px' }, 'one', ${parent}); add('button', { position: 'absolute', left: '30px', top: '${top}px', width: '60px', height: '24px' }, 'two', ${parent})`;
const SELECT = (width: number): string => `const sel = add('select', { width: '${width}px' }); sel.add(new Option('a planted option that is long')); sel.value = sel.options[0].value`;
const SCROLL_PLANTS: ReadonlyArray<{ name: string; rule: Rule; kind: 'fault' | 'twin'; body: string }> = [
  { name: 'below the fold of a scrolling page', rule: 'controls-overlap', kind: 'fault',
    body: `box.style.overflow = 'auto'; ${TWO_OVERLAPPING(1500, 'box')}` },
  { name: 'below the visible part of an inner scroller in a clipping card', rule: 'controls-overlap', kind: 'fault',
    body: `const list = add('div', { position: 'relative', height: '50px', overflow: 'auto' }, '', add('div', { height: '60px', overflow: 'hidden' })); ${TWO_OVERLAPPING(400, 'list')}` },
  { name: 'below the fold of a scrolling page', rule: 'text-overlap', kind: 'fault',
    body: `box.style.overflow = 'auto'; add('div', { position: 'absolute', left: '0', top: '1500px' }, 'planted name'); add('div', { position: 'absolute', left: '20px', top: '1504px' }, 'planted pilot')` },
  { name: 'a select that cuts its chosen option', rule: 'field-cut', kind: 'fault', body: SELECT(60) },
  { name: 'a select that has room for its chosen option', rule: 'field-cut', kind: 'twin', body: SELECT(200) },
  { name: 'a row scrolled out of an inner scroller and a control outside it', rule: 'controls-overlap', kind: 'twin',
    body: `box.style.overflow = 'auto'; const list = add('div', { position: 'relative', height: '40px', overflow: 'auto' }); add('button', { position: 'absolute', left: '0', top: '60px', width: '60px', height: '24px' }, 'row', list); add('button', { position: 'absolute', left: '0', top: '60px', width: '60px', height: '24px' }, 'outside')` },
];
const plantJs = (body: string): string => `(() => { const box = document.createElement('div'); box.id = 'layout-planted';
  Object.assign(box.style, { position: 'fixed', left: '60px', top: '60px', width: '200px', height: '100px', zIndex: '99999' }); document.body.append(box);
  const add = (tag, style, text, parent, id) => { const e = document.createElement(tag); Object.assign(e.style, style); if (text) e.textContent = text; if (id) e.id = id; (parent || box).append(e); return e; };
  ${body}; return true; })()`;

export async function runIndustryLayoutTest(cynod: Cynod, part: LayoutPart): Promise<void> {
  const PART = PARTS[part];
  const WIDTHS: readonly number[] = PART.widths;
  const SCHEME: 'dark' | 'light' = PART.scheme;
  /** Every part moves through the screens at the widest window, as the whole step did; only the checks run at the part's widths. */
  const NAV = 1280;
  const started = Date.now();
  const log = (line: string): void => console.log(`[${((Date.now() - started) / 1000).toFixed(0)} s] ${line}`);
  let current = 'setup';
  const fails: string[] = [];
  // A limit on the whole run only (test.sh gives each part 300 s): a busy machine must not turn the step red, and the step says in which place it was.
  setTimeout(() => done(false, `timeout in ${current}`), 295_000);
  const out = path.resolve(__dirname, '..', '..', 'tmp', part, 'shots');
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  try {
    const world = await openIndustryWorld(cynod, { pilots: PILOTS, width: NAV, height: HEIGHT, out, log, onUncaught: () => fails.push(`uncaught error in ${current}`) });
    const { eye, host, page, q, has, see, click, setValue, resize, reload, home, openProject, newProject, pickTarget, next, assetsDo } = world;
    /** The page is at rest: nothing is being worked out and its text has not changed for 1.5 s. The world's settle() cannot be used here: with no order book
     * answered, the price bar (a msg-loading) stays, and settle() would wait out its whole minute each time. */
    const settle = async () => {
      let last = '';
      let from = 0;
      await sleep(300);
      await waitFor(`the page at rest (${current})`, 60_000, async () => {
        // Not at rest while a search or a plan still says so: the next press would drop the Fastest search, and an Undo would be missing.
        const sig = await q<string>(`(document.querySelector('[data-t="busy-text"]')?.textContent ?? '') !== '' || document.querySelector('.in-m1[aria-busy="true"]') || /Working out each Longest job choice|Working out finish dates|Updating the plan/.test(document.body.innerText) ? '' : document.body.innerText`) ?? '';
        if (sig !== last) { last = sig; from = Date.now(); return false; }
        return sig !== '' && Date.now() - from >= 1500;
      });
    };
    /** The builds step's three cuts (testmode-industry-builds.ts), none of which changes what is drawn. Again after every load of the page; a second call does nothing. */
    const quicken = () => page(`(async () => { if (window.__quick) return 1; window.__quick = 1;
      // No order book is ever answered: books that land while the page is open make the plan again (the Avatar has about 180). The hub table has
      // the same prices, so every line stays priced. A book call gets no answer before it takes a token or a slot of the plugin's gateway.
      const { EsiGateway } = await import('./prices/gateway.js'); const get = EsiGateway.prototype.get; EsiGateway.prototype.get = function (lane, params, o) { return /^\\/markets\\/\\d+\\/orders$/.test(params.path) ? new Promise(() => {}) : get.call(this, lane, params, o); };
      // This lifts the plugin's own pacing of public calls (order books 250 at once, the others 20, then 1 a second). The 22 pilots' skills do not need it: each pilot has a bucket of its own. The broker still keeps its limit.
      const { TokenBucket } = await import('./prices/bucket.js'); TokenBucket.prototype.take = () => true;
      // Review waits (up to 3 s, Create 30 s) only for hub books that expired and are being read again. None is ever read here, so there is no wait; the cut is a guard.
      const set = window.setTimeout.bind(window); window.setTimeout = (fn, ms, ...a) => set(fn, (ms === 30000 || ms === 3000) && /liveAfterRead/.test(new Error().stack ?? '') ? 500 : ms, ...a);
      return 1; })()`);
    const run = async (root: string, scrollers: readonly Scroller[]) => {
      const r = await page<LayoutReport>(layoutProblemsJs(root, scrollers, root === '#in-root' ? COVERS : []));
      const problems: Array<LayoutProblem | TextOverlapProblem | HiddenProblem | MoreProblem> = [...r.problems, ...await page<TextOverlapProblem[]>(textOverlapJs(root)), ...await page<HiddenProblem[]>(hiddenShownJs(root)), ...await page<MoreProblem[]>(moreProblemsJs(root))];
      return { ...r, problems };
    };

    // ---- the planted faults -------------------------------------------------------------------------------------------
    current = 'planted';
    const plants = !PART.plants ? [] : [...([...LAYOUT_RULES, TEXT_OVERLAP, HIDDEN_SHOWN, ...MORE_RULES] as Rule[]).flatMap((rule) => (['fault', 'twin'] as const).map((kind) => ({ name: '', rule, kind, body: PLANTS[rule][kind] }))), ...SCROLL_PLANTS];
    for (const { name, rule, kind, body } of plants) {
      await page(plantJs(body));
      const r = await run('#layout-planted', [{ selector: PLANT_SCROLLER, why: 'planted' }]);
      await page(`document.querySelector('#layout-planted').remove()`);
      const rules = [...new Set(r.problems.map(p => p.rule))];
      // a rule about two things names both: the second one is in `other`
      const both = kind !== 'fault' || !['controls-overlap', 'layer-cover', 'text-overlap'].includes(rule) || r.problems.every((p) => (p.other ?? '') !== '');
      const ok = kind === 'fault' ? rules.length === 1 && rules[0] === rule && both : rules.length === 0;
      const what = `${rule} ${kind}${name && ` (${name})`}`;
      log(`PLANTED ${what}: ${ok ? 'ok' : 'WRONG'} (${r.problems.map(p => `${p.rule}: ${p.detail}`).join('; ') || 'nothing reported'})`);
      if (!ok) fails.push(`planted ${what}`);
    }
    if (fails.length) return done(false, fails.join(', '));

    // ---- the world: skills, facilities, projects, prices, the fake Assets ---------------------------------------------
    current = 'seed';
    const catalog = await page<number[]>(`(async () => { const { engine } = await import('./engine.js'); const c = await engine(); return (await c.catalog()).skills.map((s) => s.typeId); })()`);
    const skills = Object.fromEntries(PILOTS.map((id, i) => {
      const levels = new Map<number, number>([...catalog, ...NAMED_SKILLS].map(s => [s, 5] as const));
      for (const s of SLOT_SKILLS) levels.delete(s);
      if (i < 4) { levels.set(3387, 5); levels.set(24625, 2); levels.set(45748, 4); }
      return [id, [...levels]];
    }));
    const { seeded, stock, places, blueprints, jobs } = await world.seedS1({ manyTargets: true });
    const s0File = path.resolve(__dirname, '..', '..', 'tools', 'industry-eye', 's0-types.json');
    // The Avatar's reaction formulas stay without an order book here: the Split lists formulas "not counted" and folds a long list behind "N more formulas", which
    // the scenes below open and close. The file prices them for the market pictures.
    const isFormula = (t: number): boolean => (t >= 46157 && t <= 46218) || (t >= 57490 && t <= 57524);
    const s0Types = (JSON.parse(fs.readFileSync(s0File, 'utf8')) as number[]).filter((t) => !isFormula(t));
    // Before the first hub read: the host reads the hub table once per 15 minutes. The blueprint ids price the reaction formulas of the seeded projects.
    await eye({ skills, hubTypes: [...new Set([...seeded.types, ...(seeded.a?.jobs.map(j => j.blueprintTypeId) ?? []), ...s0Types])] });
    if ((await host.open(world.assetsDir, world.rect)) === null) return done(false, 'the fake Assets plugin did not load');
    await assetsDo(`window.__data = ${J({ stock, places, blueprints, jobs })}; 1`);
    await reload();
    await quicken();
    if (SCHEME !== 'dark') await world.setScheme(SCHEME);

    // ---- the scenes ---------------------------------------------------------------------------------------------------
    const used = new Set<string>();
    const pictures = new Set<string>();
    /** `index of the KNOWN entry, scene, width` of every known defect seen. */
    const foundKnown = new Set<string>();
    const totals = { scenes: 0, controls: 0, ellipsis: 0, hidden: 0 };
    const keyOf = (rule: string, scene: string, width: number, hook: string, other = '') => `${rule} ${scene} ${width}px ${hook || '(no hook)'}${other && ` over ${other.split(' > ')[0] || '(no hook)'}`}`;
    /** The hook of the second control of a problem ('' when it has none). */
    const otherHook = (p: { other?: string }) => (p.other ?? '').split(' > ')[0]!;
    const isKnown = (k: Known, p: { rule: string; hook: string; other?: string; element: string }, scene: string, width: number) => k.rule === p.rule && k.hook === p.hook && (k.other ?? '') === otherHook(p) && k.at[scene]?.includes(width) === true && (k.element === undefined || p.element.includes(k.element));
    const judge = (name: string, r: PlaceReport, at: number, wanted: readonly Place[]) => {
      if (wanted.length > 0) log(`PLACES ${name} ${at}px: ${wanted.map((w) => `${w}=${r.seen[w]}`).join(' ')}`);
      for (const w of wanted) if (r.seen[w] === 0) fails.push(`${name} ${at}px: the scene shows no ${w}`);
      for (const p of r.problems) { log(`PLACE-DEFECT ${name} ${at}px: ${p}`); fails.push(`${name} ${at}px: ${p}`); }
    };
    /** The single places and, on the narrow widths, the split words of the page as it is now. */
    const seePlaces = async (name: string, width: number) => {
      judge(name, await page<PlaceReport>(placesJs()), width, PLACES_OF[name] ?? []);
      if (width === 1280) return;
      const wanted: readonly Place[] = NAMELESS.includes(name) ? [] : ['names'];
      judge(name, await page<PlaceReport>(wordsJs()), width, wanted);
      await resize(width - SCROLLBAR, HEIGHT);
      judge(name, await page<PlaceReport>(wordsJs()), width - SCROLLBAR, wanted);
    };
    /** The page as it is now, at each width. `control` is a hook whose control must be on screen; `shows` a selector that must be drawn. */
    const scene = async (name: string, control: string, shows = '') => {
      current = name;
      for (const width of WIDTHS) {
        await resize(width, HEIGHT);
        const seen = await q<boolean>(`[...document.querySelectorAll(${J(`[data-t="${control}"]`)})].some((e) => e.getClientRects().length > 0 && (e.matches('button, input, select, a[href]') || e.querySelector('button, input, select, a[href]')))`);
        const drawn = shows === '' || await q<boolean>(`[...document.querySelectorAll(${J(shows)})].some((e) => e.getClientRects().length > 0)`);
        if (seen !== true || drawn !== true) { fails.push(`${name} ${width}px: the scene does not show ${seen !== true ? control : shows}`); log(`HOOKS ${await world.hooks()}`); continue; }
        const r = await run('#in-root', SCROLLERS);
        if (PICS !== '') { await sleep(150); fs.mkdirSync(path.dirname(PICS), { recursive: true }); fs.writeFileSync(`${PICS}-${name}-${width}-${SCHEME}.png`, (await host.viewOf(ID)!.webContents.capturePage()).toPNG()); }
        for (const s of r.used) used.add(s);
        totals.scenes++; totals.controls += r.counts.controls; totals.ellipsis += r.counts.ellipsis; totals.hidden += r.counts.hidden;
        log(`LAYOUT ${name} ${width}px: controls=${r.counts.controls} ellipsis=${r.counts.ellipsis} hidden=${r.counts.hidden} problems=${r.problems.length}`);
        const groups = new Map<string, number[]>();
        r.problems.forEach((p, i) => { const k = keyOf(p.rule, name, width, p.hook, p.other); groups.set(k, [...(groups.get(k) ?? []), i]); });
        // the scene with an open lane group is the Build or buy page again: what is listed for that page is listed for it
        const as = name === 'wizard-6-lane' ? 'wizard-6' : name;
        for (const [key, at] of groups) {
          const p = r.problems[at[0]!]!;
          const owners = at.map((i) => KNOWN.findIndex((k) => isKnown(k, r.problems[i]!, as, width)));
          at.forEach((_, n) => { if (owners[n]! >= 0) foundKnown.add(`${owners[n]} ${as} ${width}`); });
          const known = owners[0]! >= 0 ? KNOWN[owners[0]!] : undefined;
          // one picture for a known defect, at the first scene and width that shows it; one per width for an unlisted one
          const stem = known ? `known-${p.rule}-${p.hook}${p.other ? `-over-${otherHook(p)}` : ''}` : key.replace(/[^a-z0-9]+/gi, '-');
          let file = `${stem}.png`;
          if (!pictures.has(file)) {
            pictures.add(file);
            await q(`(() => { window.__layoutScrolled = [...document.querySelectorAll('*')].map((e) => [e, e.scrollLeft, e.scrollTop]); const e = window.__layoutFound[${at[0]}]; e.scrollIntoView({ block: 'center', inline: 'nearest' }); e.style.outline = '2px solid #ff00ff'; return true; })()`);
            await sleep(150);
            fs.writeFileSync(path.join(out, file), (await host.viewOf(ID)!.webContents.capturePage()).toPNG());
            await q(`(() => { window.__layoutFound[${at[0]}].style.outline = ''; for (const [e, left, top] of window.__layoutScrolled) { if (e.scrollLeft !== left) e.scrollLeft = left; if (e.scrollTop !== top) e.scrollTop = top; } return true; })()`);
          }
          log(`${known ? `INFO known-layout (${known.name}: ${known.why})` : 'LAYOUT-DEFECT'} ${key} x${at.length}: ${p.detail} [${p.element}${p.other ? ` / ${p.other}` : ''}] ${file}`);
          // An element of the group that no entry names fails, with its own name: a known defect hides no other.
          at.forEach((i, n) => { if (owners[n]! < 0) { const o = r.problems[i]!; fails.push(`${key}: ${o.detail} [${o.element}${o.other ? ` / ${o.other}` : ''}]`); } });
        }
        await seePlaces(name, width);
      }
      for (const width of (MORE_WIDTHS[name] ?? []).filter((w) => WIDTHS.some((x) => Math.abs(x - w) < 100))) {
        await resize(width, HEIGHT);
        judge(name, await page<PlaceReport>(placesJs()), width, PLACES_OF[name] ?? []);
      }
      await resize(NAV, HEIGHT);
    };
    /** The time lane: its height at each width, and a picture of it at the widest (on a taller window, so an open group is in it). */
    const lane = async (state: string) => {
      const heights: string[] = [];
      for (const width of WIDTHS) {
        await resize(width, HEIGHT);
        heights.push(`${width}px ${await q<number>(`Math.round(document.querySelector('[data-t="time-lane"]').getBoundingClientRect().height)`)}`);
        if (PICS !== '') {
          await q(`(() => { document.querySelector('[data-t="time-lane"]').scrollIntoView({ block: 'start' }); return true; })()`);
          await sleep(200);
          fs.writeFileSync(`${PICS}-lane-${state.replace(/ /g, '-')}-${width}-${SCHEME}.png`, (await host.viewOf(ID)!.webContents.capturePage()).toPNG());
        }
      }
      log(`INFO lane height, ${state}: ${heights.join(', ')}`);
      await resize(NAV, 2 * HEIGHT);
      await q(`(() => { document.querySelector('[data-t="time-lane"]').scrollIntoView({ block: 'start' }); return true; })()`);
      await sleep(300);
      fs.writeFileSync(path.join(out, '..', `lane-${state.replace(/ /g, '-')}-${NAV}.png`), (await host.viewOf(ID)!.webContents.capturePage()).toPNG());
      await resize(NAV, HEIGHT);
    };
    const LANE_OPEN = '[data-t="time-lane"] [aria-label="Hide items of Manufacturing"][aria-expanded="true"]';
    /** A plan is judged only with every line priced. */
    const priced = async (where: string) => {
      const bare = await q<string>(`[...document.querySelectorAll('[data-t="noprice-line"], [data-t="decision-row"] [data-t="px-sell"]')].filter((e) => e.dataset.t === 'noprice-line' || e.textContent.includes('—')).map((e) => (e.closest('[data-t="decision-row"]') || e).textContent.trim().slice(0, 80)).join(' | ')`);
      if (bare !== '') fails.push(`${where}: a line has no price (${String(bare).slice(0, 200)})`);
    };

    current = 'projects';
    await home();
    await click('[data-t="tab-active"]');
    await see('the projects', 120_000, '[data-t="project-card"]');
    await scene('projects', 'tab-active', '[data-t="project-card"]');
    // Active holds the projects with a job in game; the long names are under Planned.
    await click('[data-t="tab-planned"]');
    await scene('projects-planned', 'tab-planned', '[data-t="project-card"]');
    await click('[data-t="tab-active"]');

    current = 'wizard';
    await newProject();
    await quicken();
    await pickTarget('Avatar', AVATAR);
    await sleep(800);
    await scene('wizard-1', 'target-search');
    for (const n of [2, 3, 4]) { await next(n); if (n === 4) await see('the stock table', 60_000, '[data-t="stock-row"]'); if (n === 2) await see('the job group names', 60_000, '[data-t="step-body"] .in-name'); await sleep(800); await scene(`wizard-${n}`, 'next', n === 4 ? '[data-t="stock-row"]' : ''); }
    await next(5);
    await waitFor('the 22 pilots', 60_000, async () => (await q<number>(`document.querySelectorAll('[data-t="pilot-pick"]').length`)) === PILOTS.length);
    await scene('wizard-5', 'pilot-pick');
    await next(6);
    await see('the plan', 60_000, '[data-t="decision-row"]');
    await settle();
    await q(`[...document.querySelectorAll('[data-t="group-expand"][aria-expanded="false"]')].forEach((b) => b.click())`);
    await settle();
    await priced('Build or buy');
    await scene('wizard-6', 'group-expand', '[data-t="decision-row"]');
    await lane('groups closed');
    await click('[data-t="pay-split"]');
    await see('the split', 30_000, '.in-split tr.in-tot');
    await scene('wizard-6-split', 'pay-split', '.in-split');
    await click('[data-t="pay-split"]');
    await click('[data-t="time-lane"] [aria-label="Show items of Manufacturing"]');
    await see('the open lane group', 30_000, LANE_OPEN);
    // The longest name of the lane is selected: the label of its own row is cut there and needs the full text in its title.
    await q(`[...document.querySelectorAll('[data-t="time-lane"] [data-t="lane-bar"]')].sort((a, b) => b.title.split(' · ')[0].length - a.title.split(' · ')[0].length)[0].click()`);
    await settle();
    await scene('wizard-6-lane', 'time-lane', '[data-t="time-lane"] [data-t="lane-bar"][aria-pressed="true"]');
    await lane('one group open');
    await click('[data-t="assume-open"]');
    await see('the drawer', 30_000, '[data-t="assume-drawer"]');
    await scene('wizard-6-drawer', 'drawer-close', '[data-t="haul-set"]');
    await click('[data-t="drawer-close"]');
    await click('[data-t="decision-row"] [data-t="decision-toggle"] button[aria-pressed="false"]', 'Buy');
    await settle();
    await see('the change line', 30_000, '[data-t="change-undo"]');
    if (!await has(LANE_OPEN)) fails.push('the lane group closed over a Build/Buy click');
    await scene('wizard-6-changed', 'change-undo', '[data-t="change-line"]');
    // A re-plan while an expander of the lane has the focus leaves the focus on the same expander (a script click does not move it).
    current = 'focus over a re-plan';
    await q(`document.querySelector('[data-t="time-lane"] [aria-label="Hide items of Manufacturing"]').focus()`);
    // The page is scrolled down to a low row of the table: a re-plan must not throw it back up to the lane. The scroll is read where the rows are.
    const scrolled = `(() => { let t = 0; for (let n = document.querySelector('[data-t="decision-row"]'); n; n = n.parentElement) t += n.scrollTop; return t + (document.scrollingElement?.scrollTop ?? 0); })()`;
    await q(`(() => { const r = [...document.querySelectorAll('[data-t="decision-row"]')].pop(); r.scrollIntoView({ block: 'end' }); return true; })()`);
    await sleep(200);
    const before = await q<number>(scrolled) ?? 0;
    await q(`document.querySelector('[data-t="change-undo"]').click()`);
    await settle();
    const after = await q<number>(scrolled) ?? 0;
    if (before < 100) fails.push(`focus over a re-plan: the page was scrolled only ${before} px, the check would prove nothing`);
    if (after < before - 60) fails.push(`a re-plan threw the page back up (scroll ${before} px -> ${after} px)`);
    log(`focus over a re-plan: scroll ${before} px -> ${after} px`);
    const focused = await q<string>(`document.activeElement?.getAttribute?.('aria-label') ?? ''`);
    if (focused !== 'Hide items of Manufacturing') fails.push(`the expander of the lane lost the focus over a re-plan (the focus is on "${String(focused).slice(0, 40)}")`);
    // The Build or buy page drawn at each width of the part (a resize alone does not draw it again: the narrow variant, data-w="s", is chosen at the draw), with the
    // Split open: the page must come back to the button when "Show fewer" closes a long list, and the notes of the You pay tile must not be squeezed.
    for (const [i, width] of WIDTHS.entries()) {
      current = `split at ${width}px`;
      await resize(width, HEIGHT);
      await next(7);
      await see('the review', 60_000, '[data-t="review-summary"]');
      await click('[data-t="back"]');
      await see('the plan again', 60_000, '[data-t="decision-row"]');
      await settle();
      const variant = await q<string>(`document.querySelector('.in-m1')?.getAttribute('data-w') ?? ''`);
      if ((width <= 480) !== (variant === 's')) fails.push(`split at ${width}px: the page was drawn as data-w="${variant}"`);
      await click('[data-t="pay-split"]');
      await see('the Split', 15_000, '[data-t="split-more"]');
      if (i === WIDTHS.length - 1) await scene('wizard-6-split-dialog', 'split-more', '[role="dialog"]');
      await click('[data-t="split-more"]');
      await sleep(300);
      const rows = await q<number>(`document.querySelectorAll('[role="dialog"] tr').length`) ?? 0;
      // the player is far below the button: every scroller of the page at its end
      await q(`(() => { for (let n = document.querySelector('[data-t="split-more"]'); n; n = n.parentElement) n.scrollTop = n.scrollHeight; if (document.scrollingElement) document.scrollingElement.scrollTop = document.scrollingElement.scrollHeight; return true; })()`);
      await sleep(200);
      const away = await q<number>(`Math.round(document.querySelector('[data-t="split-more"]').getBoundingClientRect().top)`) ?? 0;
      await q(`document.querySelector('[data-t="split-more"]').click()`);
      await sleep(400);
      const top = await q<number>(`Math.round(document.querySelector('[data-t="split-more"]').getBoundingClientRect().top)`) ?? -9999;
      const high = await q<number>(`window.innerHeight`) ?? 0;
      log(`split at ${width}px: ${rows} rows, the button at ${away} px with the list open, at ${top} px after Show fewer (window ${high} px)`);
      if (rows < 8) fails.push(`split at ${width}px: the list has only ${rows} rows, the check proves little`);
      // a page that fits the window cannot scroll away from the button: the check applies where the list makes the page long (the narrow widths)
      if (away > -40 && width <= 480) fails.push(`split at ${width}px: the button was not scrolled out of view (${away} px), the check proves little`);
      if (top < 0 || top > high - 20) fails.push(`split at ${width}px: Show fewer left the button out of view (${top} px of ${high})`);
      await click('[data-t="pay-split"]');
    }
    current = 'stays put';
    if (PART.stay.length > 0) await checkStayPut({ page, settle, resize, log, fails }, PART.stay, HEIGHT);
    await resize(NAV, HEIGHT);
    // The open lane group stays open over a visit to the next step.
    current = 'lane over a visit';
    await next(7);
    await see('the review', 60_000, '[data-t="review-summary"]');
    await click('[data-t="back"]');
    await see('the plan again', 60_000, '[data-t="decision-row"]');
    await settle();
    if (!await has(LANE_OPEN)) fails.push('the lane group closed over a visit to Review and back');
    // The Tree and Raw materials views of Build or buy, and Review's slots by item.
    current = 'wizard-6-views';
    await click('[data-t="view-chip"][data-id="tree"]');
    await see('the tree', 60_000, '[data-t="tree-row"]');
    await settle();
    await scene('wizard-6-tree', 'view-chip', '[data-t="tree-row"]');
    await click('[data-t="view-chip"][data-id="raw"]');
    await see('the raw materials', 60_000, '[data-t="mat-row"]');
    await settle();
    await scene('wizard-6-raw', 'view-chip', '[data-t="mat-row"]');
    await click('[data-t="view-chip"][data-id="stage"]');
    await see('the stages', 60_000, '[data-t="decision-row"]');
    await settle();
    await next(7);
    await see('the review', 60_000, '[data-t="review-summary"]');
    await settle();
    await scene('wizard-7', 'create', '[data-t="review-summary"]');
    await click('[data-t="slots-by-item"]');
    await see('the slots by item', 30_000, '[data-t="slots-by-item"][aria-pressed="true"]');
    await sleep(500);
    await scene('wizard-7-by-item', 'slots-by-item', '.in-slotl');
    await click('[data-t="cancel"]');

    current = 'project';
    await openProject('Avatar', 'build');
    await see('the steps', 60_000, '[data-t="step-row"]');
    await settle();
    await scene('project-plan', 'proj-nav-build', '[data-t="step-row"]');
    await click('[data-t="proj-nav-materials"]');
    await see('the materials', 60_000, '[data-t="mat-row"]');
    await sleep(800);
    await scene('project-materials', 'copy-multibuy', '[data-t="mat-row"]');
    await click('[data-t="proj-nav-jobs"]');
    for (const [view, sel] of [['jobs', '[data-t="job-row"]'], ['slots', '[data-t="slot-row"]'], ['timeline', '[data-t="tl-row"]'], ['assist', '[data-t="assist-list"], [data-t="assist-finish"], [data-t="unplaced-list"]']] as const) {
      await click(`[data-t="view-tab"][data-id="${view}"]`);
      await see(`the ${view} view`, 90_000, sel);
      await sleep(1500);
      await scene(`project-${view}`, 'view-tab', sel);
    }

    current = 'facilities';
    await home();
    await click('[data-t="nav-facilities"]');
    await see('the facilities', 30_000, '[data-t="profile-row"]');
    await sleep(800);
    await scene('facilities', 'nav-facilities', '[data-t="result-row"]');
    await click('[data-t="nav-prices"]');
    await waitFor('the market', 30_000, () => has('select[data-t="my-market"]'));
    await sleep(1500);
    await scene('market', 'my-market');

    current = 'jobs-failed';
    await assetsDo(`window.__mode = 'jobsfail'; 1`);
    await reload();
    await quicken();
    await openProject('Avatar', 'jobs');
    await click('[data-t="view-tab"][data-id="jobs"]');
    await see('the failed read', 60_000, '[data-t="msg-error"]', 'Jobs could not be read');
    await sleep(800);
    await scene('jobs-failed', 'view-tab', '[data-t="msg-error"]');

    // ---- the verdict --------------------------------------------------------------------------------------------------
    for (const s of SCROLLERS) if (!used.has(s.selector)) fails.push(`no scene scrolls ${s.selector} sideways: remove the entry`);
    for (const c of COVERS) if (PART.plants && !used.has(c.selector)) fails.push(`no scene shows ${c.selector} over a control: remove the entry`);
    KNOWN.forEach((k, i) => { for (const [s, widths] of Object.entries(k.at)) for (const w of widths) if (WIDTHS.includes(w) && !foundKnown.has(`${i} ${s} ${w}`)) fails.push(`known defect gone, remove the entry: ${k.name} (${k.rule} ${s} ${w}px ${k.hook})`); });
    log(`INFO layout: ${totals.scenes} scene checks, ${totals.controls} controls, accepted ${totals.ellipsis} ellipsis with a full title and ${totals.hidden} visually hidden; ${((Date.now() - started) / 1000).toFixed(0)} s`);
    done(fails.length === 0, fails.join(' ;; '));
  } catch (e) {
    done(false, `${current}: ${e instanceof Error ? e.message : String(e)}`);
  }
}
