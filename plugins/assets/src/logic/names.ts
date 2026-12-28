// Ship and container names.
export const NAME_BATCH = 1000;
export const NAME_MAX_AGE_MS = 24 * 3_600_000;

export interface HeldItem { itemId: number; typeId: number; isSingleton: boolean }

/**
 * Item ids to ask names for, in input order: singletons whose type is in `shipOrContainer`, with no name row
 * (`fetchedAt` has no entry) or a name row older than 24 h (strictly: now - fetchedAt > 24 h).
 */
export function nameCandidates(p: { items: HeldItem[]; fetchedAt: ReadonlyMap<number, number>; shipOrContainer: ReadonlySet<number>; now: number }): number[] {
  const out: number[] = [];
  for (const it of p.items) {
    if (!it.isSingleton || !p.shipOrContainer.has(it.typeId)) continue;
    const at = p.fetchedAt.get(it.itemId);
    if (at === undefined || p.now - at > NAME_MAX_AGE_MS) out.push(it.itemId);
  }
  return out;
}

/** Consecutive batches of at most 1000, order kept. */
export function toBatches(ids: number[], size: number = NAME_BATCH): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

/** What ESI answers for an item that has no name (`{ item_id, name: "None" }`). */
export const ESI_NO_NAME = 'None';

/** An empty name, ESI's "None" or one equal to the type name is stored as null: the type name shows. */
export function normalizeName(name: string | null | undefined, typeName: string): string | null {
  if (name === null || name === undefined || name === '' || name === ESI_NO_NAME || name === typeName) return null;
  return name;
}

/** Splits a batch of 2 or more in two halves (first half = floor(n / 2)); null for a single id. */
export function bisect(ids: number[]): [number[], number[]] | null {
  if (ids.length < 2) return null;
  const h = Math.floor(ids.length / 2);
  return [ids.slice(0, h), ids.slice(h)];
}

export type Ask = (ids: number[]) => Promise<{ status: number; body: unknown }>;

/**
 * Asks one batch. 200: names by item_id (an id missing from the answer -> null). A 404 or 400 (ESI's "invalid ids") bisects the batch down to
 * single ids; a single id that still answers 404 or 400 gets null. Any other status (401, 403, 420, 429, 5xx) is not about one id:
 * it propagates at once (Error with `status`) for the engine to classify, with no bisecting and no null names. A rejection of `ask` propagates too.
 * Names are normalised against `typeNameOf`. Returns a name or null for every id asked.
 */
export async function resolveNames(ids: number[], ask: Ask, typeNameOf: (itemId: number) => string): Promise<Map<number, string | null>> {
  const found = new Map<number, string | null>();
  const go = async (batch: number[]): Promise<void> => {
    if (batch.length === 0) return;
    const r = await ask(batch);
    if (r.status >= 200 && r.status < 300) {
      const got = new Map<number, unknown>();
      if (Array.isArray(r.body)) {
        for (const e of r.body as unknown[]) {
          if (e && typeof e === 'object') got.set(Number((e as { item_id?: unknown }).item_id), (e as { name?: unknown }).name);
        }
      }
      for (const id of batch) {
        const n = got.get(id);
        found.set(id, normalizeName(typeof n === 'string' ? n : null, typeNameOf(id)));
      }
      return;
    }
    if (r.status === 404 || r.status === 400) {
      const halves = bisect(batch);
      if (!halves) { found.set(batch[0]!, null); return; }
      await go(halves[0]);
      await go(halves[1]);
      return;
    }
    throw Object.assign(new Error(`names lookup answered ${r.status}`), { status: r.status });
  };
  await go(ids);
  const out = new Map<number, string | null>();
  for (const id of ids) out.set(id, found.get(id) ?? null);
  return out;
}
