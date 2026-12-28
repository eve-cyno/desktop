// The Roam heat needs the Map's area layers (service `evecyno.map` 1.2.0). The host manifest schema takes only a major range (`^1`), so Intel cannot ask for `^1.2` in plugin.json:
// the page reads the installed version from `host.capabilities().services` instead, and a Map older than 1.2.0 reads as "Map missing" for the Roam layer (no marker stand-in).

/** True for a Map of 1.2.0 or newer inside major 1 (the range `^1.2`); no version, a version this reader cannot parse and another major are false. */
export function supportsAreas(version: string | undefined): boolean {
  const m = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:[-+].*)?$/.exec(version ?? '');
  return m !== null && Number(m[1]) === 1 && Number(m[2]) >= 2;
}

/** The state the Roam layer reports to its view: `missing` without host services, with a Map older than 1.2.0 (or of another major, or without a readable version), and while the writer says so. */
export function roamLayerState(hasServices: boolean, mapVersion: string | undefined, writer: 'ok' | 'missing'): 'ok' | 'missing' {
  return !hasServices || !supportsAreas(mapVersion) ? 'missing' : writer;
}
