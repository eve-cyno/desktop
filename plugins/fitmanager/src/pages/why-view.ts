// The Why drawer: "Why it does not fit" for CPU, powergrid or calibration. What is over and by how much, the modules that use most of the
// resource with their share, and up to five single changes that bring it within capacity, each evaluated by the engine (explain.ts, idle priority).
// The drawer sits in `host` (the editor leaves a slot under its body, where the module browser also opens). The rail asks it to open through the handle.
import type { App } from '../app/app.js';
import type { SkillInput, Violation } from '../engine/types.js';
import { explainResource, type WhyModel } from '../logic/explain.js';
import { formatNumber } from '../logic/format.js';
import { createIdleQueue } from '../logic/idle.js';
import { t, type StringId } from '../logic/strings.js';
import { el, replace } from './dom.js';

export const CLASSES: readonly string[] = ['fm-mb', 'fm-mb-h', 'fm-mb-l', 'fm-nm', 'fm-ib', 'fm-blk', 'fm-blk-h', 'fm-small', 'fm-tbl', 'fm-diff', 'fm-meta', 'fm-acts', 'fm-btn', 'is-sm', 'is-sheet', 'fm-ed-bw'];
export const ATTRS: Readonly<Record<string, readonly string[]>> = { 'aria-label': [], 'aria-hidden': [], 'type': ['button'], 'tabindex': [] };

/** Board wording without a spec id is in strings.ts under its proposed id; a view reads it through pt(). */
type PendingId = StringId;
const pt = (id: PendingId, p: Readonly<Record<string, string | number>> = {}): string => t(id, p);

export type WhyCode = 'cpu' | 'pg' | 'calibration';
export interface WhyHooks {
  /** Open in module browser: the shell switches the drawer to the module browser. Without it the button is not drawn. */
  openBrowser?(): void;
}
export interface WhyView {
  open(code: WhyCode): void;
  close(): void;
  current(): WhyCode | null;
  /** Called after the open resource changed, with the new and the previous one. */
  onChange(fn: (current: WhyCode | null, previous: WhyCode | null) => void): () => void;
  /** After an edit: closes when the violation is gone, otherwise explains again. */
  refresh(): void;
  destroy(): void;
}

/** One row per module type: the engine lists a consumer per module, but the row is labelled with the type count ("Large Shield Extender II ×2"), so its amount and share are the sum of the type. */
export function byType(list: WhyModel['consumers']): WhyModel['consumers'] {
  const out = new Map<number, WhyModel['consumers'][number]>();
  for (const c of list) {
    const row = out.get(c.typeId);
    if (row === undefined) { out.set(c.typeId, { ...c }); continue; }
    row.amount += c.amount; row.share += c.share; row.shareText = `${Math.round(row.share * 100)} %`;
  }
  return [...out.values()].sort((a, b) => b.amount - a.amount);   // the biggest consumer first, whatever order the engine listed them in
}

const CODES: readonly string[] = ['cpu', 'pg', 'calibration'];

export function mount(doc: Document, host: HTMLElement, app: App, hooks: WhyHooks = {}): WhyView {
  const queue = createIdleQueue();
  const subs = new Set<(c: WhyCode | null, p: WhyCode | null) => void>();
  let code: WhyCode | null = null;
  let drawer: HTMLElement | null = null;
  let model: WhyModel | null = null;
  let token = 0; let ctl: AbortController | null = null;
  let sig = '';
  let dead = false;
  let opener: HTMLElement | null = null;   // the element that had the focus when the drawer opened (the rail's Why button)
  let observer: { disconnect(): void } | null = null;
  let mutations: { disconnect(): void } | null = null;   // childList on the element that holds .fm-ed-bw: the editor rebuilds the body without telling the drawer
  let inerted: HTMLElement | null = null;  // the editor body made inert while the sheet covers it

  // in the wide layout, when the height under the editor head is short, the drawer is a sheet over the bottom of the editor body (ring group of the
  // boards). The geometry is read through the document's window: a document without one (the unit tests' fake DOM) has no sheet and no inert.
  interface GeoWin { getComputedStyle?(n: Element): { position: string; paddingLeft?: string; paddingRight?: string; borderLeftWidth?: string; borderRightWidth?: string }; ResizeObserver?: new (cb: () => void) => { observe(n: Element): void; disconnect(): void };
    MutationObserver?: new (cb: () => void) => { observe(n: Element, o: { childList: boolean }): void; disconnect(): void } }
  const win = (): GeoWin | null => (doc.defaultView as unknown as GeoWin | null) ?? null;
  const setInert = (n: HTMLElement | null, on: boolean): void => { if (n !== null) (n as HTMLElement & { inert: boolean }).inert = on; };
  const wantSheet = (): boolean => {
    const bw = host.querySelector('.fm-ed-bw');
    const fm = host.closest('.fm');
    if (bw === null || fm === null) return false;
    const space = host.getBoundingClientRect().height - (bw.getBoundingClientRect().top - host.getBoundingClientRect().top);
    // `@container fm (min-width:900px)` measures the fractional content box: the border-box rect width minus the horizontal borders and padding (clientWidth is rounded to a whole pixel).
    const cs = win()?.getComputedStyle?.(fm);
    const px = (v: string | undefined): number => Number.parseFloat(v ?? '') || 0;
    const content = fm.getBoundingClientRect().width - px(cs?.borderLeftWidth) - px(cs?.borderRightWidth) - px(cs?.paddingLeft) - px(cs?.paddingRight);
    return content >= 900 && space < 400;
  };
  /** Sets or clears is-sheet and, while the drawer really is absolute, the body's inert. Safe to call at any time. */
  function sync(): void {
    const w = win();
    const d = drawer;
    if (d !== null && w?.getComputedStyle !== undefined) d.classList.toggle('is-sheet', wantSheet());
    const bw = host.querySelector('.fm-ed-bw') as HTMLElement | null;
    const covered = d !== null && w?.getComputedStyle !== undefined && d.classList.contains('is-sheet') && w.getComputedStyle(d).position === 'absolute';
    if (inerted !== null && (!covered || inerted !== bw)) { setInert(inerted, false); inerted = null; }
    if (covered && bw !== null) { setInert(bw, true); inerted = bw; }
  }
  function watch(): void {
    if (observer !== null || mutations !== null) return;
    const RO = win()?.ResizeObserver;
    if (RO !== undefined) { const o = new RO(sync); o.observe(host); observer = o; }
    const MO = win()?.MutationObserver;
    if (MO !== undefined) { const m = new MO(sync); m.observe(host, { childList: true }); mutations = m; }
  }
  function unwatch(): void { observer?.disconnect(); observer = null; mutations?.disconnect(); mutations = null; setInert(inerted, false); inerted = null; }

  /** The shown pilot's input (a stub app without a skill source: All skills V). */
  const skillsNow = (): SkillInput => app.skills?.().input() ?? { kind: 'allV' };
  const violationOf = (c: WhyCode): Violation | undefined =>
    app.editor()?.numbers().evaluation?.violations.find((v) => v.code === c && v.use !== undefined);
  const setCode = (next: WhyCode | null): void => {
    const prev = code;
    code = next;
    if (prev !== next) for (const fn of [...subs]) fn(next, prev);
  };

  function build(m: WhyModel): HTMLElement {
    const fit = app.editor()?.doc()?.fit;
    const count = (typeId: number): number => fit?.modules.filter((x) => x.typeId === typeId).length ?? 1;
    const unit = m.unit;
    const blocks: HTMLElement[] = [];
    const first = el(doc, 'div', { cls: 'fm-blk' }, el(doc, 'p', { cls: 'fm-small', text: m.overText }));
    if (m.consumers.length > 0) {
      first.appendChild(el(doc, 'table', { cls: 'fm-tbl' },
        el(doc, 'thead', {}, el(doc, 'tr', {},
          el(doc, 'th', { text: t('fm.ed.21.uses', { resource: m.resourceLabel }) }),
          el(doc, 'th', { text: unit }),
          el(doc, 'th', { text: pt('fm.ed.21.col.share') }))),
        el(doc, 'tbody', {}, ...byType(m.consumers).map((c) => el(doc, 'tr', {},
          el(doc, 'td', { text: count(c.typeId) > 1 ? pt('fm.ed.21.times', { name: c.name, n: count(c.typeId) }) : c.name }),
          el(doc, 'td', { text: formatNumber(c.amount) }),
          el(doc, 'td', { text: c.shareText }))))));
    }
    blocks.push(first);
    const second = el(doc, 'div', { cls: 'fm-blk' }, el(doc, 'h3', { cls: 'fm-blk-h', text: t('fm.ed.21.changes', { resource: m.resourceLabel }) }));
    if (m.checking) second.appendChild(el(doc, 'p', { cls: 'fm-small', text: m.checkingText ?? t('fm.ed.21.checking') }));
    else if (m.none) second.appendChild(el(doc, 'p', { cls: 'fm-small', text: m.noneText ?? '' }));
    else {
      second.appendChild(el(doc, 'ul', { cls: 'fm-diff', attrs: { 'aria-label': pt('fm.ed.21.changes.label') } }, ...m.changes.map((c) => {
        const head = `${c.from} → ${c.to}`;
        const rest = c.text.startsWith(`${head}: `) ? c.text.slice(head.length + 2) : c.text;
        return el(doc, 'li', {}, el(doc, 'span', { text: head }), el(doc, 'span', { cls: 'fm-meta', text: rest }));
      })));
    }
    blocks.push(second);
    if (m.train.length > 0) blocks.push(el(doc, 'div', { cls: 'fm-blk' }, ...m.train.map((l) => el(doc, 'p', { cls: 'fm-small', text: l.text }))));   // Train lines: plain block, no heading, as on the board
    const acts = el(doc, 'div', { cls: 'fm-acts' });
    if (hooks.openBrowser !== undefined) {
      const open = el(doc, 'button', { cls: ['fm-btn', 'is-sm'], attrs: { type: 'button' }, text: t('fm.ed.21.act.openBrowser') });
      open.addEventListener('click', () => hooks.openBrowser?.());
      acts.appendChild(open);
    }
    const closeBtn = el(doc, 'button', { cls: ['fm-btn', 'is-sm'], attrs: { type: 'button' }, text: t('fm.ed.21.act.close') });
    closeBtn.addEventListener('click', () => view.close());
    acts.appendChild(closeBtn);
    blocks.push(el(doc, 'div', { cls: 'fm-blk' }, acts));

    const x = el(doc, 'button', { cls: 'fm-ib', attrs: { type: 'button', 'aria-label': t('fm.ed.21.act.close') } }, el(doc, 'span', { attrs: { 'aria-hidden': true }, text: '×' }));
    x.addEventListener('click', () => view.close());
    return el(doc, 'section', { cls: 'fm-mb', attrs: { 'aria-label': t('fm.ed.21.title') } },
      el(doc, 'div', { cls: 'fm-mb-h' }, el(doc, 'span', { cls: 'fm-nm' }, el(doc, 'b', { text: t('fm.ed.21.title') }), ` · ${m.resourceLabel}`), x),
      el(doc, 'div', { cls: 'fm-mb-l' }, ...blocks));
  }

  function paint(focusClose: boolean): void {
    if (model === null || dead) return;
    const next = build(model);
    drawer?.remove();
    drawer = next;
    host.appendChild(next);
    sync(); watch();
    next.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); view.close(); } });
    if (focusClose) (next.querySelector('.fm-ib') as HTMLElement | null)?.focus();
  }

  async function explain(c: WhyCode, focusClose: boolean): Promise<void> {
    const mine = ++token;
    ctl?.abort(); ctl = new AbortController();
    const signal = ctl.signal;
    const v = violationOf(c);
    const skills = skillsNow();
    sig = JSON.stringify([c, v?.use, v?.consumers, skills]); const ed = app.editor(); const fit = ed?.doc()?.fit; const perModule = ed?.numbers().evaluation?.perModule;
    if (v === undefined || fit === undefined) { view.close(); return; }
    try {
      const { initial, done } = await explainResource({ engine: app.engine(), queue, skills, signal }, fit, v, perModule);
      if (mine !== token || dead) return;
      model = initial; paint(focusClose);
      const final = await done;
      if (mine !== token || dead) return;
      const hadFocus = drawer !== null && doc.activeElement !== null && drawer.contains(doc.activeElement as Node);
      model = final; paint(false);
      if (hadFocus) (drawer?.querySelector('.fm-ib') as HTMLElement | null)?.focus();
    } catch {
      if (mine === token) view.close();
    }
  }

  const view: WhyView = {
    open(c) {
      if (dead || !CODES.includes(c) || violationOf(c) === undefined) return;
      const ae = doc.activeElement as HTMLElement | null;
      if (ae !== null && !(drawer?.contains(ae as Node) ?? false)) opener = ae;
      setCode(c);
      void explain(c, true);
    },
    close() {
      token++; ctl?.abort();
      // In production the recorded opener is almost always detached by now: opening calls setCode, which re-renders the rail through onChange (rail-view.ts) and builds
      // new buttons, so the focus returns to the Why button through the rail's pendingFocus, not through back?.focus() below (that covers an opener that is still attached).
      const back = drawer !== null && doc.activeElement !== null && drawer.contains(doc.activeElement as Node) && opener !== null && doc.documentElement.contains(opener as Node) ? opener : null;
      drawer?.remove(); drawer = null; model = null;
      unwatch();
      setCode(null);
      back?.focus();
    },
    current: () => code,
    onChange(fn) { subs.add(fn); return () => { subs.delete(fn); }; },
    refresh() {
      if (code === null || dead) return;
      const v = violationOf(code);
      if (v === undefined) { view.close(); return; }
      sync();
      if (JSON.stringify([code, v.use, v.consumers, skillsNow()]) !== sig) void explain(code, false);
    },
    destroy() { dead = true; token++; ctl?.abort(); drawer?.remove(); drawer = null; unwatch(); subs.clear(); },
  };
  return view;
}
