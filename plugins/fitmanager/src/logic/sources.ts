// Display names of the community fit sources and the creator-support gate (CREDITS).
// The data API stores the corpus key; these are proper nouns, not UI copy, so they live here and not in strings.ts.

import type { StringId } from './strings.js';

/** The one address of the creator-support note. A constant: never taken from a fit. */
export const SUPPORT_URL = 'https://eveworkbench.com/support-us';

export type SupportSource = 'workbench' | 'abysstracker';

const NAMES: Readonly<Record<string, string>> = {
  workbench: 'EVE Workbench',
  abysstracker: 'Abyss Tracker',
};

/** The display name of a stored source key. Unmapped non-empty keys pass through unchanged; an empty or missing key is undefined. The match is exact and case-sensitive. */
export function sourceLabel(key: string | undefined): string | undefined {
  if (key === undefined || key === '') return undefined;
  return Object.hasOwn(NAMES, key) ? NAMES[key] : key;
}

/** Which creator-support note a provenance earns: the exact stored key, whatever the provenance kind. */
export function supportSourceOf(p: { sourceName?: string } | null | undefined): SupportSource | null {
  const k = p?.sourceName;
  return k === 'workbench' || k === 'abysstracker' ? k : null;
}

const NOTES: Readonly<Record<SupportSource, { lead: StringId; tail: StringId }>> = {
  workbench: { lead: 'fm.cr.workbench', tail: 'fm.cr.workbench.tail' },
  abysstracker: { lead: 'fm.cr.abysstracker', tail: 'fm.cr.abysstracker.tail' },
};

/** The two text ids of a source's creator-support note; the view puts SUPPORT_URL between them. */
export function supportNote(s: SupportSource): { lead: StringId; tail: StringId } {
  return NOTES[s];
}

/** The id of the Copy support link action. */
export const SUPPORT_ACTION: StringId = 'fm.cr.act.copySupport';
