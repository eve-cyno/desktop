// Back stack for region links. Entries hold ids, not indices, so a pack reload cannot point at the wrong system.
import type { ViewKind } from '../app/prefs.js';
import type { Universe } from '../data/universe.js';
import type { Borders } from './borders.js';
import { nearestBorder } from './linkrows.js';
import type { LinkGate, LinkGroup } from './linkrows.js';

export const NAV_DEPTH = 20;
export interface NavEntry { view: ViewKind; regionId: number | null; highlightId: number | null }

export class NavStack {
  private items: NavEntry[] = [];
  push(e: NavEntry): void { this.items.push({ ...e }); if (this.items.length > NAV_DEPTH) this.items.shift(); }
  pop(): NavEntry | undefined { return this.items.pop(); }
  get size(): number { return this.items.length; }
  clear(): void { this.items = []; }
  /** After a pack reload: drop entries whose region is gone, null a highlight the pack no longer has. */
  valid(u: Universe): void {
    this.items = this.items.filter((e) => e.regionId === null || u.regions.has(e.regionId));
    for (const e of this.items) if (e.highlightId !== null && !u.byId.has(e.highlightId)) e.highlightId = null;
  }
}

/** What the views offer the link controller: the current place, and a way to go to one. */
export interface NavHost { current(): NavEntry; go(e: NavEntry): void }

/**
 * Region links and Back. A link click pushes the place it leaves and goes to the neighbour; Back pops. Tab changes, follow jumps and a hand-picked region never push;
 * they only drop the highlight. The previous place is stored by ids, so a pack reload cannot point at the wrong system.
 */
export class LinkNav {
  readonly stack = new NavStack();
  private hl: number | null = null;
  private onLink: (() => void) | null = null;
  constructor(private u: Universe, private b: Borders, private host: NavHost) {}
  /** The highlighted system id, or -1. */
  highlight(): number { return this.hl ?? -1; }
  onLinkClick(fn: () => void): void { this.onLink = fn; }
  /** A new universe: the stack is re-validated against it. */
  reset(u: Universe, b: Borders): void { this.u = u; this.b = b; this.stack.valid(u); if (this.hl !== null && !u.byId.has(this.hl)) this.hl = null; }
  /** A tab change, a hand-picked region or a follow jump: the highlight goes, nothing is pushed. */
  manual(): void { this.hl = null; }
  openLink(g: LinkGroup): void {
    this.onLink?.();
    const here = this.host.current();
    const there = nearestBorder(this.u, g, here.regionId ?? -1);
    if (there < 0) return;
    this.stack.push(here);
    this.hl = this.u.ids[there];
    this.host.go({ view: 'region', regionId: g.regionId, highlightId: this.hl });
  }
  openGate(g: LinkGate): void {
    this.onLink?.();
    this.stack.push(this.host.current());
    this.hl = this.u.ids[g.there];
    this.host.go({ view: 'region', regionId: this.u.region[g.there], highlightId: this.hl });
  }
  back(): boolean {
    const e = this.stack.pop();
    if (!e) return false;
    this.hl = e.highlightId;
    this.host.go(e);
    return true;
  }
}
