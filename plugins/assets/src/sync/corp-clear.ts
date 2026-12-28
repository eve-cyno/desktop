// Clear its data: deletes one corporation's rows in every holder table, whoever owns them, after the user confirmed. Nothing else goes: not the
// other corporations, not any character's own rows, not the links. The page passes the confirm dialog as `confirm`; `settle` (the engine's idle) waits for a run
// in flight so it cannot write the rows back.
import type { Store } from '../store/store.js';
import { corpClear } from '../store/queries-corp.js';

export interface ClearDeps {
  store: Pick<Store, 'write'>;
  /** The user's answer to the confirm dialog; a refusal deletes nothing. */
  confirm: () => Promise<boolean>;
  /** Resolves when no run that could write the corporation's rows is in flight (Engine.idle after Engine.stop, or a no-op while nothing runs). */
  settle?: () => Promise<void>;
}

/** Returns true when the data was deleted. */
export async function clearCorporationData(d: ClearDeps, corporationId: number): Promise<boolean> {
  if (!(await d.confirm())) return false;
  await d.settle?.();
  const b = corpClear(corporationId);
  await d.store.write(b.name, b.statements);
  return true;
}
