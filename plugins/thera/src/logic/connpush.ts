// The connection push to the Map (service `evecyno.map` 1.3.0): the current connections and the proposal settings go over as `setConnections` after every refresh.
// The push holds the data service's rows and the proposal settings and nothing else: no character id and no location (the Map counts from its own follow state).
import type { Connection as Row, Snapshot } from './connections.js';
import { isEol, spaceOf, SHIP_SIZES, type ShipSize } from './format.js';
import { supportsConnections } from './mapservice.js';

export const CREDIT = 'Thera and Turnur data: EvE-Scout / Signal Cartel';
export const MAX_CONNECTIONS = 200;
/** Fixed defaults, no settings: the contract keeps the fields and bounds. */
export const FIXED = { penalty: 1, minutesPerJump: 1, bufferMin: 30 } as const;

export interface MapConnection { id: string; hub: 'thera' | 'turnur'; system: number; sigHub?: string; sigExit?: string; maxShip: ShipSize; eol: boolean; expiresAt: number }
export interface MapPolicy { propose: boolean; maxShip: ShipSize; allowEol: boolean; minSaving: number; penalty: number; minutesPerJump: number; bufferMin: number }

const cut = (s: string, n: number): string => (s.length <= n ? s : s.slice(0, n));

/** The policy the Map takes, from the settings; a value outside its bound reads as its default, so the Map never has to refuse it. */
export function policyFrom(s: Record<string, unknown>): MapPolicy {
  const ship = (SHIP_SIZES as readonly unknown[]).includes(s.shipSize) ? (s.shipSize as ShipSize) : 'large';
  const ms = s.minSaving;
  return {
    propose: s.propose !== false,
    maxShip: ship,
    allowEol: s.allowEol === true,
    minSaving: typeof ms === 'number' && Number.isInteger(ms) && ms >= 1 && ms <= 50 ? ms : 5,
    ...FIXED,
  };
}

/** The K-space exits that are still open, at most 200. J-space exits are left out (the Map has no wormhole systems). */
export function buildConnections(conns: readonly Row[], now: number): MapConnection[] {
  const out: MapConnection[] = [];
  const ids = new Set<string>();
  for (const c of conns) {
    if (spaceOf(c) === 'wh') continue;
    if (!Number.isInteger(c.systemId) || c.systemId < 1 || c.systemId > 99_999_999) continue;
    if (c.expiresAt <= now) continue;
    const hub = c.hub.toLowerCase();
    if (hub !== 'thera' && hub !== 'turnur') continue;
    const maxShip = c.maxShipSize.toLowerCase();
    if (!(SHIP_SIZES as readonly string[]).includes(maxShip)) continue;
    const id = cut(`${hub}-${c.hubSignature}`, 64);
    if (ids.has(id)) continue;
    ids.add(id);
    const m: MapConnection = { id, hub, system: c.systemId, maxShip: maxShip as ShipSize, eol: isEol(c, now), expiresAt: c.expiresAt };
    m.sigHub = cut(c.hubSignature, 16);   // never empty: parseConnection drops a row without a hub signature
    if (c.signature !== '') m.sigExit = cut(c.signature, 16);
    out.push(m);
    if (out.length >= MAX_CONNECTIONS) break;
  }
  return out;
}

export interface PushPorts {
  /** The installed version of the Map service, or undefined. */
  version(): Promise<string | undefined>;
  call(method: string, params: unknown): Promise<unknown>;
}

/** Pushes after a refresh and on a settings change. Calls run one after another; a refusal is swallowed (the view works without the Map's proposal) and nothing is logged. */
export class ConnPusher {
  private snap: Snapshot | null = null;
  private cleared = false;
  private chain: Promise<void> = Promise.resolve();
  constructor(private readonly ports: PushPorts, private readonly now: () => number) {}

  /** A refresh answered: push this copy under these settings. */
  sync(snap: Snapshot, settings: Record<string, unknown>): Promise<void> {
    this.snap = snap;
    return this.enqueue(snap, settings);
  }

  /** The settings changed: push the last copy again (or clear, once, when the proposal went off). Nothing loaded yet: nothing to do. */
  settings(settings: Record<string, unknown>): Promise<void> {
    return this.snap === null ? Promise.resolve() : this.enqueue(this.snap, settings);
  }

  private enqueue(snap: Snapshot, settings: Record<string, unknown>): Promise<void> {
    this.chain = this.chain.then(() => this.run(snap, settings)).catch(() => undefined);
    return this.chain;
  }

  private async run(snap: Snapshot, settings: Record<string, unknown>): Promise<void> {
    let version: string | undefined;
    try { version = await this.ports.version(); } catch { return; }
    if (!supportsConnections(version)) return;
    const policy = policyFrom(settings);
    try {
      if (!policy.propose) {
        if (this.cleared) return;
        await this.ports.call('clearConnections', {});
        this.cleared = true;
        return;
      }
      await this.ports.call('setConnections', { asOf: snap.asOf, credit: CREDIT, policy, connections: buildConnections(snap.connections, this.now()) });
      this.cleared = false;
    } catch { /* refused or unavailable: the next refresh tries again, nothing is logged */ }
  }
}
