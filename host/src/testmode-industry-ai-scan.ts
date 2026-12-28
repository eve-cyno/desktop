// The pure part of the `industry-ai` mode, apart from testmode-industry-ai.ts so a plain node run can load it (that file needs Electron). No I/O.
// The fake Assets answers marker data; none of it may reach the model provider. `markerLeaks` names every marker a recorded request holds, on top of `recorderLeaks`.
import { recorderLeaks } from './testmode-fitmanager-ai-scan';
import type { Recorded } from './testmode-fitmanager-ai-scan';

/** One marker per kind of Assets data (a skill marker is impossible: skills come from ESI, not from Assets). */
export const MARKERS = {
  stock: 'MK-STOCK-PLACE-7731',
  blueprint: 'MK-BP-ITEM-5520',
  job: 'char:90000201',
  character: 90000201,
} as const;
/** The three fixture pilots the fake SSO signs in (testmode-fitmanager FX): their ids must reach no request. */
export const CHARACTER_IDS: readonly number[] = [MARKERS.character, 90000202, 90000203];

/** One line per leak: a marker anywhere in a request, or anything `recorderLeaks` names. Empty when clean. Lines never hold the marker itself. */
export function markerLeaks(requests: readonly Recorded[], extraMarkers: readonly string[] = []): string[] {
  // The provider's own key header is what AI Chat sends the model by design: not Industry data. Headers still go through the marker scan below.
  const out = recorderLeaks(requests.map((r) => ({ ...r, headers: {} })), { characterIds: CHARACTER_IDS, secrets: [] });
  const named: Array<[string, string]> = [['stock', MARKERS.stock], ['blueprint', MARKERS.blueprint], ['job', MARKERS.job], ...extraMarkers.map((m): [string, string] => ['extra', m])];
  requests.forEach((r, i) => {
    const text = JSON.stringify({ path: r.path, headers: r.headers, body: r.body });
    for (const [kind, m] of named) if (text.includes(m)) out.push(`request ${i}: the ${kind} marker`);
  });
  return out;
}
