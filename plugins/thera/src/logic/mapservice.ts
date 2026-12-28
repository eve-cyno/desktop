// The exit markers need the Map's layers (service `evecyno.map` 1.2.0). The manifest takes only a major range (`^1`), so the page reads the installed
// version from `host.capabilities().services`; a Map older than 1.2.0 reads as "too old for exit markers: it needs version 1.2" and the layer is never written (no stand-in).

/** True for a Map of 1.2.0 or newer inside major 1; no version, an unreadable one and another major are false. */
export function supportsLayers(version: string | undefined): boolean {
  const m = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:[-+].*)?$/.exec(version ?? '');
  return m !== null && Number(m[1]) === 1 && Number(m[2]) >= 2;
}

export type MapState = 'none' | 'old' | 'ok';
/** `none`: no Map plugin (or no services); `old`: a Map without layers; `ok`. */
export function mapState(hasServices: boolean, version: string | undefined): MapState {
  if (!hasServices || version === undefined) return 'none';
  return supportsLayers(version) ? 'ok' : 'old';
}

/** True for a Map of 1.3.0 or newer inside major 1: it takes `setConnections` (the Map's own route proposal). */
export function supportsConnections(version: string | undefined): boolean {
  const m = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:[-+].*)?$/.exec(version ?? '');
  return m !== null && Number(m[1]) === 1 && Number(m[2]) >= 3;
}
