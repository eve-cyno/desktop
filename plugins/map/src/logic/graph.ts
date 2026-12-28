// Gate-graph helpers. Pure: no host access.

/** 1 for every system in the largest gate-connected component (ties: the one holding the lowest index). */
export function largestComponent(u: { count: number; adjStart: Int32Array; adj: Int32Array }): Uint8Array {
  const comp = new Int32Array(u.count).fill(-1);
  const queue = new Int32Array(u.count);
  let best = -1; let bestSize = 0; let next = 0;
  for (let s = 0; s < u.count; s++) {
    if (comp[s] !== -1) continue;
    let head = 0; let tail = 0;
    queue[tail++] = s; comp[s] = next;
    while (head < tail) {
      const v = queue[head++];
      for (let k = u.adjStart[v]; k < u.adjStart[v + 1]; k++) {
        const w = u.adj[k];
        if (comp[w] === -1) { comp[w] = next; queue[tail++] = w; }
      }
    }
    if (tail > bestSize) { bestSize = tail; best = next; }
    next++;
  }
  const out = new Uint8Array(u.count);
  for (let i = 0; i < u.count; i++) if (comp[i] === best) out[i] = 1;
  return out;
}

/** BFS over all gates: system index -> jumps from `from` (0 for `from`), up to `jumps` inclusive. */
export function within(u: { count: number; adjStart: Int32Array; adj: Int32Array }, from: number, jumps: number): Map<number, number> {
  const out = new Map<number, number>([[from, 0]]);
  let frontier = [from];
  for (let d = 1; d <= jumps && frontier.length; d++) {
    const next: number[] = [];
    for (const v of frontier) {
      for (let k = u.adjStart[v]; k < u.adjStart[v + 1]; k++) {
        const w = u.adj[k];
        if (!out.has(w)) { out.set(w, d); next.push(w); }
      }
    }
    frontier = next;
  }
  return out;
}
