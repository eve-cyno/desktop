// Node-only self-test of the text size control the Settings slab and the wizard's Text size step share: node dist/selftest-textsize-control.js
// The module is the page's own file (renderer-src/textsize-control.ts, with common.ts for `press`) as `tsc -p tsconfig.renderer.json` built it, turned into
// CommonJS here (the ES module syntax is the only difference) and run on a small fake DOM. The
// real elements are checked by the ui-text-size and ui-themes steps; this one pins what a repaint in place must do (every state both ways, idempotent),
// with a negative control: a paint that only adds the greyed state must be caught.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { selftest } from './selfcheck';

const marker = selftest('textsize-control');
const check = (label: string, ok: boolean, extra = '') => {
  marker.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

const JS = path.join(__dirname, 'renderer', 'host', 'js');
type Mod = Record<string, any>;
let pageDpr = 1;
/** Loads the built renderer-js/<name>.js as CommonJS; a relative import resolves to its sibling. `patch` edits the code first (the mutants). */
function load(name: string, patch: (s: string) => string = s => s, cache: Map<string, Mod> = new Map()): Mod {
  const hit = cache.get(name);
  if (hit) return hit;
  const text = patch(fs.readFileSync(path.join(JS, `${name}.js`), 'utf8'));
  const names = [...text.matchAll(/^export (?:const|function|let) (\w+)/gm)].map(m => m[1]);
  const js = text
    .replace(/^import \{([^}]*)\} from '\.\/([\w-]+)\.js';/gm, (_m, list: string, mod: string) => `const {${list.replace(/ as /g, ': ')}} = require('./${mod}');`)
    .replace(/^export (const|function|let) /gm, '$1 ') + `\nmodule.exports = { ${names.join(', ')} };`;
  const mod: { exports: Mod } = { exports: {} };
  cache.set(name, mod.exports);
  const req = (id: string): Mod => load(id.replace(/^\.\//, ''), s => s, cache);
  const ctx = { module: mod, require: req, Node: { TEXT_NODE: 3 } };
  Object.defineProperty(ctx, 'devicePixelRatio', { get: () => pageDpr }); // the page's zoom changes it: a test moves it between two clicks
  vm.runInNewContext(js, ctx);
  cache.set(name, mod.exports);
  return mod.exports;
}

// ---- a fake DOM: just what the module touches --------------------------------------------------------------------------------------------------
class FakeEl {
  attrs = new Map<string, string>();
  cls = new Set<string>();
  dataset: Record<string, string> = {};
  listeners: Record<string, Array<(e: any) => void>> = {};
  textContent = '';
  parentElement: FakeEl | null = null;
  focused = false;
  constructor(public hooks: string[] = []) {}
  classList = { toggle: (c: string, on?: boolean) => { if (on ?? !this.cls.has(c)) this.cls.add(c); else this.cls.delete(c); }, add: (c: string) => { this.cls.add(c); }, remove: (c: string) => { this.cls.delete(c); }, contains: (c: string) => this.cls.has(c) };
  setAttribute(n: string, v: string): void { this.attrs.set(n, String(v)); }
  removeAttribute(n: string): void { this.attrs.delete(n); }
  getAttribute(n: string): string | null { return this.attrs.get(n) ?? null; }
  set tabIndex(v: number) { this.attrs.set('tabindex', String(v)); }
  addEventListener(t: string, fn: (e: any) => void): void { (this.listeners[t] ??= []).push(fn); }
  focus(): void { this.focused = true; for (const o of fakeAll) if (o !== this) o.focused = false; }
  fire(t: string, init: Record<string, unknown> = {}): { prevented: boolean } {
    const ev = { target: this, key: '', repeat: false, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, prevented: false, preventDefault() { ev.prevented = true; }, ...init };
    for (const fn of this.listeners[t] ?? []) fn(ev);
    return ev;
  }
}
let fakeAll: FakeEl[] = [];
const PCTS = [90, 100, 110, 125, 150] as const;
/** A slab: the group, five segments, the tag, the description and Reset (when `withReset`). */
function slab(withReset = true) {
  const group = new FakeEl();
  const segs = PCTS.map(p => { const s = new FakeEl(); s.dataset.tsSet = String(p); s.parentElement = group; return s; });
  const tag = new FakeEl(), desc = new FakeEl(), reset = new FakeEl();
  fakeAll = [...segs, tag, desc, reset];
  const root = {
    querySelectorAll: (sel: string) => sel === '[data-ts-set]' ? segs : [],
    querySelector: (sel: string) => (sel === '[data-ts-src]' ? tag : sel === '[data-ts-desc]' ? desc : sel === '[data-ts-reset]' && withReset ? reset : null),
  };
  return { root, group, segs, tag, desc, reset };
}
const view = (textSize: number, fitting: number[] = [90, 100, 110, 125, 150], readOnly = false) => ({ textSize, readOnly, textSizes: PCTS.map(pct => ({ pct, fits: fitting.includes(pct) })) });
/** Everything a repaint decides, as one string. */
const state = (s: ReturnType<typeof slab>): string => JSON.stringify([...s.segs, s.tag, s.desc, s.reset].map(e => [[...e.cls].sort(), [...e.attrs].sort(), e.textContent]));

/** Runs the paint checks on `m`; returns how many failed (the real module: none; the mutant: at least one). */
function suite(label: string, m: Mod, report: boolean): number {
  let bad = 0;
  const { paintTextSize } = m;
  const ok = (name: string, v: boolean, extra = ''): void => { if (!v) bad++; if (report) check(`${label} ${name}`, v, extra); };
  // 1. idempotent: painting the same view twice changes nothing
  const a = slab();
  paintTextSize(a.root, view(110, [90, 100, 110]));
  const once = state(a);
  paintTextSize(a.root, view(110, [90, 100, 110]));
  ok('paint is idempotent', state(a) === once);
  // 2. a display change un-greys a step in place and greys another: every attribute goes both ways
  const b = slab();
  paintTextSize(b.root, view(100, [90, 100, 110]));
  const greyed = b.segs[4].cls.has('dis') && b.segs[4].attrs.get('aria-disabled') === 'true' && b.segs[4].attrs.has('title') && b.segs[3].cls.has('dis');
  paintTextSize(b.root, view(100, [90, 100, 110, 125, 150]));
  const clean = b.segs.every(s => !s.cls.has('dis') && !s.attrs.has('aria-disabled') && !s.attrs.has('title') && s.attrs.get('aria-label') === `${s.dataset.tsSet} %`);
  ok('a larger display un-greys 125 and 150 (class, aria-disabled, title, label)', greyed && clean, JSON.stringify(b.segs[4].attrs.get('aria-disabled')));
  // 3. the same slab painted into a locked profile and back
  const c = slab();
  paintTextSize(c.root, view(110, undefined, true));
  const locked = c.segs.every(s => s.cls.has('dis') && s.attrs.get('aria-disabled') === 'true') && c.reset.cls.has('dis');
  paintTextSize(c.root, view(110));
  ok('a locked profile greys every segment and Reset, unlocking takes it back', locked && c.segs.every(s => !s.cls.has('dis') && !s.attrs.has('aria-disabled')) && !c.reset.cls.has('dis') && !c.reset.attrs.has('aria-disabled'));
  // 3b. a locked profile at another step keeps Reset focusable (main's behaviour: it is greyed with aria-disabled, the reason reachable); at 100 % it is no tab stop
  const c2 = slab();
  paintTextSize(c2.root, view(110, undefined, true));
  ok('a locked profile keeps Reset focusable (tabindex 0, role button) with aria-disabled', c2.reset.attrs.get('tabindex') === '0' && c2.reset.attrs.get('role') === 'button' && c2.reset.attrs.get('aria-disabled') === 'true' && c2.reset.cls.has('dis'));
  paintTextSize(c2.root, view(100, undefined, true));
  ok('a locked profile at 100 % has no Reset tab stop', !c2.reset.attrs.has('tabindex') && !c2.reset.attrs.has('role') && c2.reset.attrs.get('aria-disabled') === 'true');
  // 4. selection moves both ways; the tag, description and Reset follow
  const d = slab();
  paintTextSize(d.root, view(150));
  paintTextSize(d.root, view(100));
  ok('the selection moves: one on, aria-pressed, tag back to Default, Reset off again', d.segs.filter(s => s.cls.has('on')).length === 1 && d.segs[1].cls.has('on') && d.segs.map(s => s.attrs.get('aria-pressed')).join() === 'false,true,false,false,false'
    && d.tag.textContent === 'Default' && !d.tag.cls.has('ice') && d.desc.textContent === 'The default size.' && d.reset.cls.has('dis') && d.reset.attrs.get('aria-disabled') === 'true' && !d.reset.attrs.has('tabindex'));
  // 5. the failed view: nothing selected, nothing greyed, every segment pickable
  const e = slab();
  paintTextSize(e.root, view(110, [90, 100, 110]));
  paintTextSize(e.root, null);
  ok('a failed view (null) selects nothing, greys nothing and empties the tag and description', e.segs.every(s => !s.cls.has('on') && !s.cls.has('dis') && !s.attrs.has('aria-disabled') && s.attrs.get('aria-pressed') === 'false') && e.tag.textContent === '' && e.desc.textContent === '');
  return bad;
}

const real = load('textsize-control');
const { viewReader } = real;
suite('TC-paint', real, true);
// The negative control: a paint that only adds the greyed state (the Settings page's old code, safe only because it rebuilt the slab) must fail the same checks.
const addOnly = load('textsize-control', s => s
  .replace("el.classList.toggle('dis', off);", "if (off) el.classList.add('dis');")
  .replace("if (off) el.setAttribute('aria-disabled', 'true'); else el.removeAttribute('aria-disabled');", "if (off) el.setAttribute('aria-disabled', 'true');")
  .replace("else el.removeAttribute('title');", ''), new Map());
check('TC-paint-mutant: a paint that only adds the greyed state fails the un-grey check', suite('mutant', addOnly, false) > 0);
{
  const own = real.paintTextSize;
  check('TC-paint-mutant: the mutation really changed the module', addOnly.paintTextSize.toString() !== own.toString());
}

// ---- the note tail and the texts ----------------------------------------------------------------------------------------------------------------
{
  const s = slab();
  const t = (v: unknown) => real.paintTextSize(s.root, v);
  check('TC-tail: 100 % has no tail, 110 % the growth line, a step the display cannot hold its reason', t(view(100)) === '' && t(view(110)) === real.TS_GROWS && t(view(110, [90, 100, 110, 125])) === `${real.TS_GROWS} This display is too small for 150 %.`);
  check('TC-tail: a selected step that does not fit says the window is capped, the others follow once', t(view(150, [90, 100])) === ' This display is too small for 150 %, so the window is capped at the screen size. It is also too small for 110 % and 125 %.');
  check('TC-tail: a failed view has no tail', t(null) === '');
  check('TC-text: the note is the board\'s (Settings: what + keeps; the wizard: keeps)', `${real.TS_WHAT} ${real.TS_KEEPS}` === 'Makes text and controls in EVE-Cyno and its plugins larger or smaller. Overlays, live thumbnails and notifications keep their size. Ctrl+= and Ctrl+- change it, Ctrl+0 resets it.');
}

// ---- wire: a pick reads the view at the time of the press; the keys ------------------------------------------------------------------------------
{
  const s = slab();
  let current: any = view(100, [90, 100, 110]);
  const picks: number[] = [];
  real.wireTextSize(s.root, () => current, (p: number) => { picks.push(p); });
  check('TC-wire: the group is role=group with the label Text size, every segment a tab stop with role=button', s.group.attrs.get('role') === 'group' && s.group.attrs.get('aria-label') === 'Text size' && s.segs.every(x => x.attrs.get('tabindex') === '0' && x.attrs.get('role') === 'button'));
  s.segs[2].fire('click');
  s.segs[4].fire('click'); // 150 % does not fit
  s.segs[1].fire('click'); // the current step
  check('TC-wire: a click picks a step that fits, and nothing for a greyed step or the current one', j(picks) === '[110]', j(picks));
  current = view(110, [90, 100, 110, 125, 150]); // the display grew: the same node now picks 150 %
  s.segs[4].fire('click');
  s.segs[2].fire('click'); // 110 % is now current
  check('TC-wire: the press reads the view when it happens (a step that now fits picks, the new current one does not)', j(picks) === '[110,150]', j(picks));
  current = view(110, undefined, true);
  s.segs[0].fire('click');
  check('TC-wire: a locked profile picks nothing', j(picks) === '[110,150]');
  current = null;
  s.segs[2].fire('click');
  check('TC-wire: while the view is unknown every segment is pickable', j(picks) === '[110,150,110]', j(picks));
  current = view(110);
  const enter = s.segs[0].fire('keydown', { key: 'Enter' });
  s.segs[3].fire('keydown', { key: ' ', repeat: true });
  check('TC-wire: Enter picks, a held key repeat does not', j(picks) === '[110,150,110,90]' && enter.prevented, j(picks));
  const arrows = (from: number, key: string, mods: Record<string, unknown> = {}) => { s.segs[from].fire('keydown', { key, ...mods }); return s.segs.findIndex(x => x.focused); };
  check('TC-wire: Right and Left move focus one segment, Home and End to the ends, and never pick', arrows(1, 'ArrowRight') === 2 && arrows(2, 'ArrowLeft') === 1 && arrows(2, 'Home') === 0 && arrows(2, 'End') === 4 && j(picks) === '[110,150,110,90]');
  check('TC-wire: the arrows stop at the ends and a modified arrow (Ctrl+Left) is left alone', arrows(4, 'ArrowRight') === 4 && arrows(0, 'ArrowLeft') === 0 && (() => { s.segs.forEach(x => { x.focused = false; }); return arrows(2, 'ArrowLeft', { ctrlKey: true }) === -1; })());
  const r = slab();
  const rp: number[] = [];
  let rv: any = view(125);
  real.wireTextSize(r.root, () => rv, (p: number) => { rp.push(p); });
  r.reset.fire('click');
  rv = view(100);
  r.reset.fire('click');
  rv = view(125, undefined, true);
  r.reset.fire('click');
  check('TC-wire: Reset picks 100 %, only from another step and not in a locked profile', j(rp) === '[100]' && r.reset.dataset.focus === 'ts-reset', j(rp));
}

// ---- wire: double click (the second click of a double click lands on another segment after the first one zoomed the page) ----------------------------
/** Runs the double-click checks on `m`; returns how many failed (the real module: none; the mutant without the guard: at least one). The guard is stateless: a click event with click count 2 or more picks nothing. */
function settleSuite(label: string, m: Mod, report: boolean): number {
  let bad = 0;
  const ok = (name: string, v: boolean, extra = ''): void => { if (!v) bad++; if (report) check(`${label} ${name}`, v, extra); };
  const picks: number[] = [];
  let cur: any = view(100);
  const mk = () => { const s = slab(); m.wireTextSize(s.root, () => cur, (p: number) => { picks.push(p); cur = view(p); }); return s; };
  let s = mk();
  s.segs[2].fire('click', { detail: 1 }); // picks 110
  s.segs[3].fire('click', { detail: 2 }); // the second click of a double click, on another segment
  ok('the second click of a double click (click count 2) picks nothing', j(picks) === '[110]', j(picks));
  s = mk(); // the Settings page rebuilds the slab on every render: a fresh control must drop it as well
  s.segs[3].fire('click', { detail: 2 });
  ok('a fresh control (rebuilt slab) drops a click with count 2 too', j(picks) === '[110]', j(picks));
  s.segs[3].fire('click', { detail: 3 });
  ok('a third click is dropped as well', j(picks) === '[110]', j(picks));
  s.segs[3].fire('click', { detail: 1 }); // a slow second click is a new click
  ok('a slow second click (count 1) picks', j(picks) === '[110,125]', j(picks));
  s.segs[4].fire('click', {}); // an event without a count (synthetic) picks
  ok('a click without a count picks', j(picks) === '[110,125,150]', j(picks));
  s.segs[1].fire('keydown', { key: 'Enter' }); // the keyboard has no click count: never dropped
  s.segs[2].fire('keydown', { key: 'Enter' });
  ok('Enter picks at once, however often', j(picks) === '[110,125,150,100,110]', j(picks));
  return bad;
}
settleSuite('TC-settle', real, true);
const noGuard = load('textsize-control', s => s.replace(/ +if \(e && e\.detail >= 2\)\s+return;\n/, ''), new Map());
check('TC-settle-mutant: a control without the guard fails the double-click checks', settleSuite('mutant', noGuard, false) > 0);
check('TC-settle-mutant: the mutation really changed the module', noGuard.wireTextSize.toString() !== real.wireTextSize.toString());

// ---- the sequence guard --------------------------------------------------------------------------------------------------------------------------
{
  const drawn: number[] = [];
  const gate: Array<(v: unknown) => void> = [];
  let gone = false;
  const read = viewReader((): Promise<unknown> => new Promise(res => { gate.push(res); }), (v: any) => { drawn.push(v.n); }, () => gone);
  void read(); void read();
  gate[1]({ n: 2 }); gate[0]({ n: 1 }); // the older answer comes back last
  void Promise.resolve().then(() => 0);
  setTimeout(() => {
    check('TC-seq: only the newest read draws; an older answer that comes back later is dropped', j(drawn) === '[2]', j(drawn));
    const read2 = viewReader(() => Promise.resolve({ n: 3 } as any), (v: any) => { drawn.push(v.n); }, () => gone);
    gone = true;
    void read2().then(() => {
      check('TC-seq: nothing draws once the page is gone', j(drawn) === '[2]', j(drawn));
      const bad = viewReader(() => Promise.reject(new Error('x')), () => { drawn.push(-1); }, () => false);
      void bad().then(() => {
        check('TC-seq: a failed read draws nothing and does not throw', j(drawn) === '[2]');
        // the page may be told of a failed read (the wizard draws "unknown"), for the newest read only and never once the page is gone
        const told: string[] = [];
        const rej: Array<(e: unknown) => void> = [];
        const tell = viewReader(() => new Promise((_res, rejc) => { rej.push(rejc); }), () => { told.push('draw'); }, () => false, () => { told.push('failed'); });
        void tell(); void tell();
        rej[0](new Error('old')); rej[1](new Error('new'));
        setTimeout(() => {
          check('TC-seq: a failed read tells the page once, for the newest read only', j(told) === '["failed"]', j(told));
          const goneTold: string[] = [];
          const g = viewReader(() => Promise.reject(new Error('x')), () => {}, () => true, () => { goneTold.push('failed'); });
          void g().then(() => {
            check('TC-seq: a failed read is not told once the page is gone', goneTold.length === 0);
            marker.end();
            process.exit();
          });
        }, 10);
      });
    });
  }, 10);
}
function j(v: unknown): string { return JSON.stringify(v); }
