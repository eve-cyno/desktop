// The Graph mode of the Regions tab and the List | Graph switch. The graph is an SVG in the page (not the canvas engine): a pill per region and a line per pair of
// neighbouring regions, placed by logic/regiongraph.ts. Each pill is a keyboard button (Tab in name order, Enter or Space opens the region, as a click does); names
// go in as text nodes only. The graph fits its box: it is laid out again when the box changes size, in a box of at least MIN_W x MIN_H (a smaller stage scales that
// down). No pan or zoom.
import { MIN_H, MIN_W, layoutGraph } from '../logic/regiongraph.js';
import type { GraphInput, RegionType } from '../logic/regiongraph.js';
import type { RegionsMode } from '../app/prefs.js';

const SVG = 'http://www.w3.org/2000/svg';
const RESIZE_MS = 80;   // a window being dragged: one layout when it rests, the SVG scales the last one meanwhile
const RING = 3;         // the focus ring stands this far outside the pill
export const TYPE_WORD: Record<RegionType, string> = { high: 'high-sec', low: 'low-sec', null: 'null-sec' };
/** The line width for a number of gates between two regions: 1 px for one gate, up to 2.5 px for eight or more. */
export const WHO_W = 118, WHO_H = 28;   // the box of a region's characters (three thumbnails and "+N")
export const lineWidth = (gates: number): number => 1 + Math.min(1.5, Math.log2(Math.max(1, gates)) * 0.5);

export interface RegionGraph {
  /** New data (a new universe): the pills are built again. null empties the graph. */
  setInput(input: GraphInput | null): void;
  /** The graph is on screen: laid out for its box now and whenever the box changes. */
  show(): void;
  hide(): void;
  /** The region the Region tab holds: its pill is marked. */
  setSelected(id: number | null): void;
  /** The theme changed: the names are measured again and the graph laid out again. */
  restyle(): void;
  /** The characters on a pill: `fn(regionId)` is the element for that region (or null), put above the pill's right end. null removes them all. Built again on every call. */
  setWho(fn: ((regionId: number) => HTMLElement | null) | null): void;
  dispose(): void;
}

export interface RegionsSwitch { set(mode: RegionsMode): void }
/**
 * The List | Graph switch of the Regions tab (static/main.html `regions-mode`): a radio group of two buttons. A click, Enter or Space picks a button; an arrow key picks
 * the other one and moves the focus to it. `onPick` hears every pick by hand (the same mode again included); set() shows a mode chosen elsewhere and calls nothing.
 */
export function mountRegionsSwitch(bar: HTMLElement, initial: RegionsMode, onPick: (mode: RegionsMode) => void): RegionsSwitch {
  const btns = [...bar.querySelectorAll<HTMLButtonElement>('[data-mode]')];
  let mode = initial;
  const render = (): void => {
    for (const b of btns) { const on = b.getAttribute('data-mode') === mode; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; }   // roving tabindex: one Tab stop, the arrows move inside
    bar.setAttribute('data-shown', mode);   // the key to the graph's colours shows with the graph only (static/main.css)
  };
  const pick = (m: RegionsMode): void => { mode = m; render(); onPick(m); };
  for (const b of btns) b.addEventListener('click', () => pick(b.getAttribute('data-mode') === 'graph' ? 'graph' : 'list'));
  bar.addEventListener('keydown', (e: KeyboardEvent) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const next: RegionsMode = mode === 'list' ? 'graph' : 'list';
    pick(next);
    btns.find(b => b.getAttribute('data-mode') === next)?.focus();
  });
  render();
  return { set(m: RegionsMode): void { mode = m; render(); } };
}

interface Node { g: SVGGElement; ring: SVGRectElement; pill: SVGRectElement; text: SVGTextElement }
interface Half { el: SVGLineElement; from: number; to: number; a: number; b: number }

export function mountRegionGraph(host: HTMLElement, onOpen: (regionId: number) => void): RegionGraph {
  const doc = host.ownerDocument;
  const mk = <K extends keyof SVGElementTagNameMap>(tag: K, cls?: string): SVGElementTagNameMap[K] => {
    const e = doc.createElementNS(SVG, tag) as SVGElementTagNameMap[K];
    if (cls) e.setAttribute('class', cls);
    return e;
  };
  const svg = mk('svg', 'map-rg'), linesG = mk('g', 'map-rg-links'), nodesG = mk('g', 'map-rg-nodes'), whoG = mk('g', 'map-rg-whos');
  svg.setAttribute('role', 'group'); svg.setAttribute('aria-label', 'Regions graph');
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  linesG.setAttribute('aria-hidden', 'true');
  svg.append(linesG, nodesG, whoG);
  host.append(svg);

  let input: GraphInput | null = null, shown = false, laid = '', selected: number | null = null;
  let nodes = new Map<number, Node>(), halves: Half[] = [];
  let measure: ((s: string) => number) | undefined, measured = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let whoFn: ((regionId: number) => HTMLElement | null) | null = null, lastPills: { id: number; x: number; y: number; w: number; h: number }[] = [];

  // The page's own measure of a name in the pills' font (canvas measureText); without one the layout's estimate is used.
  function measurer(): ((s: string) => number) | undefined {
    try {
      const first = nodes.values().next().value as Node | undefined;
      if (!first || typeof getComputedStyle !== 'function') return undefined;
      const ctx = doc.createElement('canvas').getContext('2d');
      if (!ctx) return undefined;
      const cs = getComputedStyle(first.text);
      ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const cache = new Map<string, number>();
      return s => { let v = cache.get(s); if (v === undefined) { v = ctx.measureText(s).width; cache.set(s, v); } return v; };
    } catch { return undefined; }
  }

  // The lines of one pill come forward: the pill under the mouse, else the one with the keyboard focus.
  let hovered: number | null = null, focused: number | null = null;
  function highlight(): void {
    const id = hovered ?? focused;
    if (id === null) svg.removeAttribute('data-hl'); else svg.setAttribute('data-hl', String(id));
    for (const h of halves) h.el.setAttribute('data-on', id !== null && (h.a === id || h.b === id) ? '1' : '0');
  }

  function build(): void {
    linesG.replaceChildren(); nodesG.replaceChildren(); nodes = new Map(); halves = []; laid = ''; measured = false; measure = undefined;
    hovered = null; focused = null; svg.removeAttribute('data-hl');
    if (!input) return;
    const types = new Map(input.regions.map(r => [r.id, r.type]));
    for (const l of input.links) {
      if (!types.has(l.a) || !types.has(l.b)) continue;
      // A line is two halves, each in the colour of the region it leaves, meeting in the middle: a line between two kinds of space shows both.
      for (const [from, to] of [[l.a, l.b], [l.b, l.a]]) {
        const el = mk('line', 'map-rg-ln');
        el.setAttribute('data-type', types.get(from)!); el.setAttribute('stroke-width', String(lineWidth(l.gates)));
        linesG.append(el); halves.push({ el, from, to, a: l.a, b: l.b });
      }
    }
    // Tab order is name order, as in the list.
    for (const r of [...input.regions].sort((p, q) => p.name.localeCompare(q.name))) {
      const g = mk('g', 'map-rg-node'), ring = mk('rect', 'map-rg-ring'), pill = mk('rect', 'map-rg-pill'), text = mk('text');
      g.setAttribute('role', 'button'); g.setAttribute('tabindex', '0');
      g.setAttribute('aria-label', `${r.name}, ${TYPE_WORD[r.type]} region`);
      g.setAttribute('data-t', 'region-node'); g.setAttribute('data-region', String(r.id)); g.setAttribute('data-type', r.type);
      g.setAttribute('data-sel', r.id === selected ? '1' : '0'); if (r.id === selected) g.setAttribute('aria-current', 'true');
      text.setAttribute('text-anchor', 'middle'); text.setAttribute('dy', '0.35em');
      text.textContent = r.name;
      g.append(ring, pill, text);
      g.addEventListener('click', () => onOpen(r.id));
      g.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();   // Space would scroll the page
        onOpen(r.id);
      });
      g.addEventListener('pointerenter', () => { hovered = r.id; highlight(); });
      g.addEventListener('pointerleave', () => { if (hovered === r.id) hovered = null; highlight(); });
      g.addEventListener('focus', () => { focused = r.id; highlight(); });
      g.addEventListener('blur', () => { if (focused === r.id) focused = null; highlight(); });
      nodesG.append(g);
      nodes.set(r.id, { g, ring, pill, text });
    }
  }

  // The characters of a region stand above the right end of its pill, in a foreignObject over the nodes (their buttons are not inside the pill's own button).
  function drawWho(): void {
    whoG.replaceChildren();
    if (!whoFn) return;
    for (const p of lastPills) {
      const el = whoFn(p.id); if (!el) continue;
      const fo = mk('foreignObject', 'map-rg-who');
      fo.setAttribute('width', String(WHO_W)); fo.setAttribute('height', String(WHO_H));
      fo.setAttribute('x', String(p.x + p.w / 2 - WHO_W)); fo.setAttribute('y', String(p.y - p.h / 2 - WHO_H + 4));
      fo.append(el as unknown as SVGElement);
      whoG.append(fo);
    }
  }

  function layout(force = false): void {
    if (!shown || !input) return;
    const cw = host.clientWidth, ch = host.clientHeight;
    if (!(cw > 0 && ch > 0)) return;   // not in the page's layout yet
    const W = Math.max(Math.round(cw), MIN_W), H = Math.max(Math.round(ch), MIN_H), key = `${W}x${H}`;
    if (!force && key === laid) return;
    if (!measured) { measure = measurer(); measured = true; }
    laid = key;
    const L = layoutGraph(input, { width: W, height: H, textWidth: measure });
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    host.setAttribute('data-fit', `${W} ${H} ${+Math.min(1, cw / W, ch / H).toFixed(3)}`);   // the layout box and the scale it is shown at, for the host's probes
    const at = new Map(L.pills.map(p => [p.id, p]));
    lastPills = L.pills.map(p => ({ id: p.id, x: p.x, y: p.y, w: p.w, h: p.h }));
    for (const p of L.pills) {
      const n = nodes.get(p.id); if (!n) continue;
      n.g.setAttribute('transform', `translate(${p.x} ${p.y})`);
      const set = (r: SVGRectElement, pad: number): void => {
        r.setAttribute('x', String(-p.w / 2 - pad)); r.setAttribute('y', String(-p.h / 2 - pad));
        r.setAttribute('width', String(p.w + 2 * pad)); r.setAttribute('height', String(p.h + 2 * pad)); r.setAttribute('rx', String(p.h / 2 + pad));
      };
      set(n.pill, 0); set(n.ring, RING);
    }
    for (const h of halves) {
      const p = at.get(h.from), q = at.get(h.to); if (!p || !q) continue;
      h.el.setAttribute('x1', String(p.x)); h.el.setAttribute('y1', String(p.y));
      h.el.setAttribute('x2', String((p.x + q.x) / 2)); h.el.setAttribute('y2', String((p.y + q.y) / 2));
    }
    drawWho();
  }

  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    if (!shown) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; layout(); }, RESIZE_MS);
  }) : null;
  ro?.observe(host);

  return {
    setInput(next: GraphInput | null): void { input = next; build(); layout(); },
    show(): void { shown = true; layout(); },
    hide(): void { shown = false; hovered = null; focused = null; highlight(); },
    setSelected(id: number | null): void {
      selected = id;
      for (const [rid, n] of nodes) { n.g.setAttribute('data-sel', rid === id ? '1' : '0'); if (rid === id) n.g.setAttribute('aria-current', 'true'); else n.g.removeAttribute('aria-current'); }
    },
    restyle(): void { measured = false; laid = ''; layout(); },
    setWho(fn): void { whoFn = fn; drawWho(); },
    dispose(): void { ro?.disconnect(); if (timer) clearTimeout(timer); timer = null; shown = false; svg.remove(); },
  };
}
