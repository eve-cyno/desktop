// What an ESI location answer means for the Characters box. Pure. The mapping follows host/src/hostapi/methods.ts (esi.get): a character the plugin may not see is `not_found`,
// a missing grant or scope reaches the plugin as `not_permitted` or `unavailable` (re-authorisation needed), the broker's own failures as `timeout`, `internal` or `rate_limited`.
export type LocationState =
  | { kind: 'at'; systemId: number }
  | { kind: 'reauth' }
  | { kind: 'retry'; reason: 'server' | 'rate' }
  | { kind: 'unknown' };
export type EsiOutcome = { ok: { status: number; body: unknown } } | { err: { code?: string } };

const MAX_ID = 99_999_999;

export function classifyLocation(o: EsiOutcome): LocationState {
  if ('err' in o) {
    switch (o.err.code) {
      case 'unavailable': case 'not_permitted': case 'not_found': return { kind: 'reauth' };
      case 'rate_limited': return { kind: 'retry', reason: 'rate' };
      case 'timeout': case 'internal': return { kind: 'retry', reason: 'server' };
      default: return { kind: 'unknown' };
    }
  }
  const { status, body } = o.ok;
  if (status === 200) {
    const id = body !== null && typeof body === 'object' ? (body as { solar_system_id?: unknown }).solar_system_id : undefined;
    return typeof id === 'number' && Number.isInteger(id) && id >= 1 && id <= MAX_ID ? { kind: 'at', systemId: id } : { kind: 'unknown' };
  }
  if (status === 401 || status === 403) return { kind: 'reauth' };
  if (status === 420 || status === 429) return { kind: 'retry', reason: 'rate' };
  if (status >= 500 && status <= 599) return { kind: 'retry', reason: 'server' };
  return { kind: 'unknown' };
}
