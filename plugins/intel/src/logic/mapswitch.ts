// The three "Show on map" switches: their storage keys, first-start values and the camps sub-layer, which the Map's Layers list always names.
import type { MapWriter } from './mapwriter.js';
import type { MapMarker } from './markers.js';

export const MAP_SWITCHES = {
  camps: { key: 'map-camps', def: true },
  route: { key: 'map-route', def: false },
  roam: { key: 'map-roam', def: false },
} as const;

export function parseSwitch(v: unknown, def: boolean): boolean { return typeof v === 'boolean' ? v : def; }

const CAMPS_LABEL = 'Gate camps', CAMPS_OFF_LABEL = 'Gate camps (off in Intel)';

/** The camps sub-layer is never cleared: on holds the markers (possibly none), off stays in the list, empty, and says so. */
export function campsLayer(writer: MapWriter, services: () => boolean) {
  let marks: MapMarker[] = [];
  const send = (label: string, next: MapMarker[]): void => { marks = next; writer.setLabel(label); writer.setAll(() => marks); };
  return {
    set: (markers: MapMarker[]): void => { send(CAMPS_LABEL, markers); },
    off: (): void => { send(CAMPS_OFF_LABEL, []); },
    wake: (): void => { writer.ping(); },
    state: (): 'ok' | 'missing' => (services() ? writer.state() : 'missing'),
  };
}
