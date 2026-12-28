// The station marks of the Orders tab: markOrder (logic/outbid.ts) over the lines, with hub marks off. Pure: the books and the clock go in.
// The words are in strings.ts. A session stop of the book job (`bad_params`, a host without the needed broker change; `internal`, `not_permitted`, `not_found`, `store`)
// turns every watched mark into a dash; any other stop keeps each book's own age and marks.
import { markOrder, type MarkCtx, type OrderInput, type StationBookRow } from './outbid.js';
import { fmtAge, fmtIskFull } from './format.js';
import { A10, OUTBID_TEXT, R3, reasonText, S52 } from '../strings.js';
import type { OrderMark } from '../view/orders.js';

export interface MarkLine<K extends object = object> { key: K; input: OrderInput; typeId: number }
export interface MarkEnv {
  watched: ReadonlySet<number>;
  /** Books by `${location}:${type}`. */
  books: ReadonlyMap<string, StationBookRow>;
  /** Meta `station_book_stop`, or null. */
  stop: string | null;
  /** The watched structures that refused every character that may see them (meta `structure_status` = `no_access`): their orders show a dash with their own text. */
  noAccess?: ReadonlySet<number>;
  now: number;
  /** The name of a place, for the tooltip (the part before ` - `). */
  placeName(id: number): string;
}
/** The stops of the station-book job for the session (the engine's `stopped`): a call answer that cannot be retried, or `store` (the outcome could not be saved, so no meta says it: the pages read it from the engine through `bookStop`, which overrides the meta). A meta left from an earlier session or cycle (`bad_params`, `internal`, `not_permitted`, `not_found`, `store`) shows the dash after a restart until the next complete cycle clears it. */
const SESSION_STOPS: ReadonlySet<string> = new Set(['bad_params', 'internal', 'not_permitted', 'not_found', 'store']);
/** The line of a station-book job stopped for the session: the dash tooltip and the state of every added station in the Stations dialog. Any other stop (a cycle that ends and runs again) is null. */
export const stationStopLine = (stop: string | null): string | null =>
  stop === null || !SESSION_STOPS.has(stop) ? null : S52.stopped(stop === 'store' ? R3.storeReason.replace(/\.$/, '') : reasonText(stop, null));
export const bookKey = (location: number, type: number): string => `${location}:${type}`;

export function stationMarks<K extends object>(lines: readonly MarkLine<K>[], env: MarkEnv): Map<K, OrderMark> {
  const out = new Map<K, OrderMark>();
  const stopLine = stationStopLine(env.stop);
  const failure = stopLine !== null ? { reason: env.stop!, text: stopLine } : null;
  for (const l of lines) {
    const refused = env.noAccess?.has(l.input.locationId) === true ? { reason: 'no_access', text: OUTBID_TEXT.noMarketAccess } : null;
    const ctx: MarkCtx = { marksOn: true, hubMarks: false, watched: env.watched, stationBook: env.books.get(bookKey(l.input.locationId, l.typeId)) ?? null, failure: failure ?? refused };
    const r = markOrder(l.input, ctx);
    switch (r.mark) {
      case 'best': case 'tied': case 'outbid': {
        const t = r.tip;
        const place = t ? env.placeName(t.place).split(' - ')[0]! : '';
        const book = t ? S52.bookAge(fmtAge(t.asOf * 1000, env.now)) : '';
        // A Best with no other order at the station says so; the other marks always have a price to compare with
        const tip = !t ? null : t.bestOther !== null ? S52.tip(t.side, place, fmtIskFull(t.bestOther), book, fmtIskFull(t.yours)) : A10.bestAlone(t.side, place, book, fmtIskFull(t.yours));
        out.set(l.key, { kind: r.mark, tip });
        break;
      }
      case 'dash': out.set(l.key, { kind: 'dash', tip: r.text ?? null }); break;
      case 'pending': out.set(l.key, { kind: 'pending' }); break;
      default: out.set(l.key, { kind: 'none' });
    }
  }
  return out;
}
