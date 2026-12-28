// Fixture rows in the shape of the data service's `get_thera_connections` answer, and a fake clock.
import type { Clock } from '../src/logic/refresh.js';

export const T0 = Date.parse('2026-12-17T12:00:00Z');
const H = 3_600_000, M = 60_000;
const iso = (ms: number): string => new Date(ms).toISOString();

export interface RawOpts { hub?: string; system: string; id: number; cls?: string; sec?: string; region?: string; hubSig?: string; sig?: string; wh?: string; size?: string; leftMs: number; updAgoMs?: number }
export function raw(o: RawOpts): Record<string, unknown> {
  const cls = o.cls ?? 'hs';
  return {
    hub: o.hub ?? 'Thera', hub_signature: o.hubSig ?? 'ABC-123', system: o.system, system_id: o.id, system_class: cls,
    security: cls === 'hs' ? 0.9 : cls === 'ls' ? 0.3 : cls === 'ns' ? -0.4 : null, sec: o.sec ?? (cls === 'hs' ? '+0.9' : cls === 'ls' ? '+0.3' : cls === 'ns' ? '-0.4' : null),
    region: o.region ?? 'The Forge', signature: o.sig ?? 'KQP-138', wormhole_type: o.wh ?? 'K162', max_ship_size: o.size ?? 'xlarge',
    expires_at: iso(T0 + o.leftMs), remaining_hours: o.leftMs / H, updated_at: iso(T0 - (o.updAgoMs ?? 2 * M)),
  };
}

export const ROWS = [
  raw({ system: 'Perimeter', id: 30000144, leftMs: 18 * H, hubSig: 'ABC-123', sig: 'KQP-138' }),
  raw({ hub: 'Turnur', system: 'Sirppala', id: 30002000, sec: '+0.6', region: 'Heimatar', leftMs: 9 * H, hubSig: 'XDR-451', sig: 'TNB-902', size: 'large' }),
  raw({ system: 'Tama', id: 30002813, cls: 'ls', region: 'The Citadel', leftMs: 3 * H, hubSig: 'QWE-770', sig: 'HLM-441' }),
  raw({ system: '1DQ1-A', id: 30004759, cls: 'ns', region: 'Delve', leftMs: 22 * H, hubSig: 'LMN-082', sig: 'PRF-660', size: 'capital' }),
  raw({ hub: 'Turnur', system: 'J115422', id: 31000005, cls: 'c5', region: 'Wormhole space', leftMs: 14 * H, hubSig: 'GHJ-390', sig: 'ZUY-215', size: 'medium' }),
];
export const answer = (rows: unknown[] = ROWS, total = rows.length): { ok: true; tool: string; text: string; data: unknown; attribution: unknown } =>
  ({ ok: true, tool: 'get_thera_connections', text: '', data: { as_of: iso(T0), hub: 'all', total, shown: rows.length, left_out: total - rows.length, connections: rows }, attribution: null });

export interface Timer { id: number; at: number; fn: () => void }
export function fakeClock(): Clock & { t: number; timers: Timer[]; advance(ms: number): void } {
  let n = 0;
  const c = {
    t: T0, timers: [] as Timer[],
    now: () => c.t,
    setTimeout(fn: () => void, ms: number) { const id = ++n; c.timers.push({ id, at: c.t + ms, fn }); return id; },
    clearTimeout(h: unknown) { c.timers = c.timers.filter(x => x.id !== h); },
    advance(ms: number) {
      const end = c.t + ms;
      for (;;) {
        const due = c.timers.filter(x => x.at <= end).sort((a, b) => a.at - b.at)[0];
        if (due === undefined) break;
        c.timers = c.timers.filter(x => x !== due); c.t = Math.max(c.t, due.at); due.fn();
      }
      c.t = end;
    },
  };
  return c;
}
export const flush = async (): Promise<void> => { for (let i = 0; i < 12; i++) await new Promise<void>(r => setImmediate(r)); };
