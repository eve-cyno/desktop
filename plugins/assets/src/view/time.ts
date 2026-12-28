// The <time> element: datetime in ISO 8601 UTC, text in the cell basis, title with the instant in both bases.
// The accessible name is the visible text (no aria-label); the title is read as the description. Cells are filled with text nodes, never markup.
import { bothBases, inSentence, fmtTime, type TimeOpts } from '../logic/format.js';

export type TimeElOpts = TimeOpts & {
  /** True inside a sentence (status line, banner, note, dialog): the UTC basis then adds ` UTC`. */
  sentence?: boolean;
  /** An existing tooltip of the element (price marks, the owner `!`): the both-bases line is added under it. */
  tooltip?: string;
};
type Doc = { createElement(tag: string): TimeNode };
type TimeNode = { textContent: string | null; setAttribute(k: string, v: string): void };

/** The instant as ISO 8601 UTC without fractions (`<time datetime>`). */
export const isoUtc = (ms: number): string => `${new Date(ms).toISOString().slice(0, 19)}Z`;

export function timeEl<D extends Doc>(doc: D, ms: number, o: TimeElOpts): ReturnType<D['createElement']> {
  const el = doc.createElement('time');
  el.setAttribute('datetime', isoUtc(ms));
  el.textContent = o.sentence ? inSentence(ms, o) : fmtTime(ms, o);
  const both = bothBases(ms, o.basis, o.timeZone);
  el.setAttribute('title', o.tooltip ? `${o.tooltip}\n${both}` : both);
  return el as ReturnType<D['createElement']>;
}
