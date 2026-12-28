// The notification centre: the newest 50 notifications in memory, the plugins' rate limit (burst 3, then one per 10 s), the cut of
// the texts and the per-plugin mute. Pure (no Electron). It never logs: notification text and plugin ids stay out of every log.
import type { NotificationItem } from '../shared/hostui';
import { cut } from './tiles';

export type { NotificationItem };
export const MAX_TITLE = 60;
export const MAX_BODY = 200;
export const MAX_ITEMS = 50;
export const BURST = 3;
export const REFILL_MS = 10_000;

export type Source = { kind: 'plugin'; pluginId: string; name: string; colorClass: string } | { kind: 'host' };
export type Severity = NotificationItem['severity'];

export class NotificationCenter {
  private items: NotificationItem[] = []; // newest first
  private seq = 0;
  private readonly buckets = new Map<string, { tokens: number; at: number }>();
  private readonly added: ((n: NotificationItem, toast: boolean) => void)[] = [];
  private readonly changed: (() => void)[] = [];
  private readonly sampled: ((n: NotificationItem) => void)[] = [];
  private samples: NotificationItem[] = []; // the last few sample items: a toast page asks for its item by id, but they are never listed
  private readonly now: () => number;
  private readonly muted: (pluginId: string) => boolean;

  constructor(opts: { now?: () => number; muted: (pluginId: string) => boolean }) {
    this.now = opts.now ?? Date.now;
    this.muted = opts.muted;
  }

  /** A plugin's `rate_limited` answer, or the new id. A plugin's texts are cut (title 60, body 200 code points); a host notice is shown as written and never muted. */
  post(src: Source, p: { title: string; body?: string; severity?: Severity }): { id: string; muted: boolean } | { error: 'rate_limited' } {
    const plugin = src.kind === 'plugin';
    if (plugin && !this.take(src.pluginId)) return { error: 'rate_limited' };
    const muted = plugin && this.muted(src.pluginId);
    const n: NotificationItem = {
      id: `n${++this.seq}`,
      source: plugin ? { pluginId: src.pluginId, name: src.name, colorClass: src.colorClass } : 'host',
      title: plugin ? cut(p.title, MAX_TITLE) : p.title,
      body: plugin ? cut(p.body ?? '', MAX_BODY) : (p.body ?? ''),
      severity: p.severity ?? 'normal',
      at: new Date(this.now()).toISOString(),
      read: muted, // a muted plugin's notice is listed as read and gets no toast
    };
    this.items.unshift(n);
    if (this.items.length > MAX_ITEMS) this.items.length = MAX_ITEMS;
    this.fireAdded(n, !muted);
    return { id: n.id, muted };
  }

  /** Replaces the texts of a host notice in place (an ESI pause that grows): it becomes unread again, without a new toast. */
  update(id: string, p: { title: string; body: string }): NotificationItem | undefined {
    const n = this.items.find(x => x.id === id);
    if (!n || n.source !== 'host') return undefined;
    n.title = p.title;
    n.body = p.body;
    n.read = false;
    this.fireAdded(n, false);
    return { ...n };
  }

  /**
   * The "Test notification" of the toast position setting: one host item that only the sample listeners get. It is never in `list()`,
   * never unread, never rate-limited or muted, and `onAdded` listeners do not hear of it; `get(id)` still finds it for the toast page.
   */
  sample(): NotificationItem {
    const n: NotificationItem = {
      id: `s${++this.seq}`, source: 'host', title: 'Test notification', body: 'Notifications show here.', severity: 'normal', at: new Date(this.now()).toISOString(), read: true, sample: true,
    };
    this.samples.push(n);
    if (this.samples.length > 8) this.samples.shift();
    for (const fn of [...this.sampled]) { try { fn({ ...n }); } catch { /* a listener must not stop the others */ } }
    return { ...n };
  }

  list(): NotificationItem[] { return this.items.map(n => ({ ...n })); }
  get(id: string): NotificationItem | undefined { const n = this.items.find(x => x.id === id) ?? this.samples.find(x => x.id === id); return n ? { ...n } : undefined; }
  unread(): number { return this.items.reduce((c, n) => c + (n.read ? 0 : 1), 0); }

  markAllRead(): void {
    let any = false;
    for (const n of this.items) if (!n.read) { n.read = true; any = true; }
    if (any) this.fireChanged();
  }

  /** The notification the user opened: marked read and returned (undefined: no such id, or it fell off the list). */
  open(id: string): NotificationItem | undefined {
    const n = this.items.find(x => x.id === id);
    if (!n) return undefined;
    if (!n.read) { n.read = true; this.fireChanged(); }
    return { ...n };
  }

  /** Drops every notification a plugin posted (the reset wipe: they may carry a name it saw); host notices stay. */
  dropFor(pluginId: string): void {
    const keep = this.items.filter(n => n.source === 'host' || n.source.pluginId !== pluginId);
    if (keep.length === this.items.length) return;
    this.items = keep;
    this.fireChanged();
  }

  /** `fn(item, toast)` runs for every new (or updated) item; `toast` is false for a muted plugin and for an update. */
  onAdded(fn: (n: NotificationItem, toast: boolean) => void): void { this.added.push(fn); }
  /** `fn(item)` runs for every sample item (the toast windows show it). */
  onSample(fn: (n: NotificationItem) => void): void { this.sampled.push(fn); }
  /** `fn` runs after a change of read marks. */
  onChanged(fn: () => void): void { this.changed.push(fn); }

  private fireAdded(n: NotificationItem, toast: boolean): void {
    for (const fn of [...this.added]) { try { fn({ ...n }, toast); } catch { /* a listener must not stop the others */ } }
  }
  private fireChanged(): void {
    for (const fn of [...this.changed]) { try { fn(); } catch { /* a listener must not stop the others */ } }
  }

  // Burst of 3, then one per 10 s.
  private take(pluginId: string): boolean {
    const t = this.now();
    const b = this.buckets.get(pluginId) ?? { tokens: BURST, at: t };
    b.tokens = Math.min(BURST, b.tokens + Math.max(0, t - b.at) / REFILL_MS);
    b.at = t;
    const ok = b.tokens >= 1;
    if (ok) b.tokens -= 1;
    this.buckets.set(pluginId, b);
    if (this.buckets.size > 512) for (const k of [...this.buckets.keys()].slice(0, 256)) this.buckets.delete(k);
    return ok;
  }
}
