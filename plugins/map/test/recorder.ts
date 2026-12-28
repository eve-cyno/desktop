// A recording 2D context: tests assert on the calls and on the state each call saw, so a wrong colour or a dropped shape fails in `node --test`.
export const GLYPH_PX = 6.05;   // 0.55 em at 11 px: the width model of the fake measureText

export interface Call { op: string; args: unknown[]; fill: string; stroke: string; lineWidth: number; font: string; align: string }

export function recorder(): { ctx: CanvasRenderingContext2D; calls: Call[] } {
  const calls: Call[] = [], st: Record<string, unknown> = { fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: 'start' };
  const ctx = new Proxy(st, {
    get: (t, k: string) => {
      if (k === 'measureText') return (s: string) => ({ width: s.length * GLYPH_PX });
      if (k in t) return t[k];
      if (k === 'createRadialGradient') return (...args: unknown[]) => { calls.push({ op: k, args, fill: String(t.fillStyle), stroke: String(t.strokeStyle), lineWidth: Number(t.lineWidth), font: String(t.font), align: String(t.textAlign) }); return { addColorStop: (...a: unknown[]) => { calls.push({ op: 'addColorStop', args: a, fill: '', stroke: '', lineWidth: 0, font: '', align: '' }); } }; };
      return (...args: unknown[]) => { calls.push({ op: k, args, fill: String(t.fillStyle), stroke: String(t.strokeStyle), lineWidth: Number(t.lineWidth), font: String(t.font), align: String(t.textAlign) }); };
    },
    set: (t, k: string, v) => { t[k] = v; return true; },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}
