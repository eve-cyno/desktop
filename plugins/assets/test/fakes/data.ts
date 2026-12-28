import type { DataPort } from '../../src/ports.js';
import { typesPackBytes, universePackBytes, type TypesPackOptions } from '../fixtures/packs.js';

export type PackId = 'sde.types' | 'sde.universe';

// Data-pack fake. A removed pack rejects `unavailable` (the "cannot run here" path).
export class FakeData implements DataPort {
  private packs = new Map<PackId, { version: string; bytes: Uint8Array }>();
  calls: PackId[] = [];

  constructor(o: TypesPackOptions = {}) {
    this.packs.set('sde.types', { version: o.version ?? 'test', bytes: typesPackBytes(o) });
    this.packs.set('sde.universe', { version: 'test', bytes: universePackBytes() });
  }

  async getPack(p: { id: PackId }): Promise<{ id: string; version: string; bytes: Uint8Array }> {
    this.calls.push(p.id);
    const x = this.packs.get(p.id);
    if (!x) throw Object.assign(new Error(`pack ${p.id} is not installed`), { code: 'unavailable' });
    return { id: p.id, version: x.version, bytes: x.bytes };
  }

  remove(id: PackId): void { this.packs.delete(id); }
  set(id: PackId, bytes: Uint8Array, version = 'test'): void { this.packs.set(id, { version, bytes }); }
}
