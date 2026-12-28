// The pure verdict rules of the egress matrix (--test=egress), kept apart from egress-test.ts (which needs Electron) so that
// selftest-egress can run them with plain node.

export type Watched = { denied: number; allowed: number };

/**
 * A finding when the proxy did not see a channel the way its block requires, else null. A remote target (TEST-NET-1) must have been
 * refused: denied > 0 and nothing tunnelled. A loopback target only has to have reached the proxy (denied + allowed > 0).
 */
export function proxyUnseenFinding(ch: string, layer: string, w: Watched, remote: boolean): string | null {
  if (remote) {
    return w.denied > 0 && w.allowed === 0 ? null
      : `${ch}=PROXY DID NOT REFUSE IT in ${layer}: denied ${w.denied}, tunnelled ${w.allowed}; a zero socket count is not evidence of a block`;
  }
  return w.denied + w.allowed > 0 ? null : `${ch}=PROXY NEVER SAW IT in ${layer}: a zero at the listener is not evidence of a block`;
}

/**
 * The reason a remote channel is not available, or undefined. Only a channel that NO partition ran counts: one partition's note
 * ("not available") must not excuse the others (a throw in one partition also marks the channel as run in the fixture).
 */
export function unavailableReason(ch: string, layers: string[], ran: (layer: string, ch: string) => boolean, notes: (layer: string) => Record<string, string>): string | undefined {
  if (layers.some(l => ran(l, ch))) return undefined;
  for (const l of layers) {
    const n = notes(l)[ch] ?? '';
    if (n.startsWith('not available')) return n.replace(/^not available: /, '');
  }
  return undefined;
}

/** One matrix row of the plugin's own notes for a channel: each partition's note, '-' when it has none. */
export function noteRow(ch: string, layers: string[], notes: (layer: string) => Record<string, string>): string | null {
  const cells = layers.map(l => (notes(l)[ch] ?? '').replace(/\s+/g, ' ').trim());
  return cells.some(c => c !== '') ? [`notes ${ch}`, ...cells.map(c => c || '-')].join(' | ') : null;
}
