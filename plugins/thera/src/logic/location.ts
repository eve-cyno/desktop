// The pilot's system, read from ESI with the optional location scope. It stays in memory on this machine: it is sent nowhere but ESI itself.
export type Location = { kind: 'ok'; systemId: number } | { kind: 'denied' } | { kind: 'none' };
export const LOCATION_SCOPE = 'esi-location.read_location.v1';
export const LOCATION_EVERY_MS = 60_000;

export interface LocationPorts {
  granted(): Promise<boolean>;
  firstCharacter(): Promise<number | null>;
  get(characterId: number): Promise<unknown>;
}

/** `denied`: the optional permission is off (the page offers a typed system); `none`: granted but no answer (offline, no character): jumps stay blank. */
export async function readLocation(p: LocationPorts): Promise<Location> {
  try {
    if (!(await p.granted())) return { kind: 'denied' };
    const id = await p.firstCharacter();
    if (id === null) return { kind: 'none' };
    const body = await p.get(id);
    const sys = typeof body === 'object' && body !== null ? (body as { solar_system_id?: unknown }).solar_system_id : undefined;
    return typeof sys === 'number' && Number.isInteger(sys) && sys > 0 ? { kind: 'ok', systemId: sys } : { kind: 'none' };
  } catch { return { kind: 'none' }; }
}
