// After an orders sync the watched stations' books are due. Kept apart from stationbook-run.ts so the orders runners need no import of the runner.
import { STATION_JOB_KIND } from '../store/stations.js';
import type { RunContext } from './runners.js';

/** After an orders sync (personal or corporation): the station-book job of the first enabled character is due now. A failed nudge never fails the orders run. */
export async function queueStationBooks(ctx: Pick<RunContext, 'characters' | 'queueDueNow'>): Promise<void> {
  const first = ctx.characters[0];
  if (first === undefined) return;
  try { await ctx.queueDueNow(STATION_JOB_KIND, first, 0); } catch { /* the job runs at its own time */ }
}
