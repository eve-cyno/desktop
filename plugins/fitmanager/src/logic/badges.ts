// Badge and chip texts: texts come from strings.ts, a badge is at most 18 characters, a chip at most 24.
import type { Badge, Collection, LibraryRow, Provenance } from './model.js';
import { badgeDate, cut } from './format.js';
import { t } from './strings.js';
import { cleanLine } from '../pages/sanitize.js';
import { sourceLabel } from './sources.js';

const BADGE_MAX = 18;
const CHIP_MAX = 24;

const fixed = (kind: Badge['kind'], text: string, tooltip?: string): Badge =>
  ({ kind, text: cut(text, BADGE_MAX), ...(tooltip === undefined ? {} : { tooltip }) });

/**
 * Attribution travels with the fit: a community copy saved to Local, or a draft of one, keeps source 'local' but still carries it.
 * Only what is third-party attribution counts: a community origin, a licence or attribution object, or author with a link. A corporation doctrine file
 * with `// author:` or a link-less `// source:` is the corporation's own and carries none.
 */
export function hasAttribution(p: Provenance): boolean {
  if (p.source === 'esi') return false;
  return p.source === 'dataapi' || p.license !== undefined || (p.attribution?.length ?? 0) > 0 || (p.author !== undefined && p.sourceUrl !== undefined);
}

/** Where a fit comes from: In game, Local, the collection label, or the community source name; a cut name keeps the full name as tooltip. */
export function sourceBadge(row: LibraryRow, o: { collectionLabel?: string } = {}): Badge {
  const p = row.provenance;
  let name: string;
  switch (p.source) {
    case 'esi': name = t('fm.bd.source.game'); break;
    case 'file': name = o.collectionLabel ?? t('fm.bd.source.local'); break;
    case 'dataapi': name = sourceLabel(p.sourceName) ?? ''; break;
    default: name = hasAttribution(p) && p.sourceName !== undefined && p.source !== 'paste' ? (sourceLabel(p.sourceName) ?? '') : t('fm.bd.source.local');
  }
  const text = cut(name, BADGE_MAX);
  return text === name ? { kind: 'source', text } : { kind: 'source', text, tooltip: cleanLine(name) };
}

/** Order: source, Draft, Cannot fly (a missing skill; it replaces Does not fit) or Does not fit, stored Base changed / No longer listed, Also in N, stored Mutated. */
export function fitBadges(row: LibraryRow, o: { collectionLabel?: string; doesNotFit?: boolean; cannotFly?: boolean; alsoIn?: number } = {}): Badge[] {
  const out: Badge[] = [sourceBadge(row, o.collectionLabel === undefined ? {} : { collectionLabel: o.collectionLabel })];
  if (row.kind === 'draft') out.push(fixed('draft', t('fm.bd.draft')));
  if (o.cannotFly) out.push(fixed('cannotFly', t('fm.bd.cannotFly')));
  else if (o.doesNotFit) out.push(fixed('doesNotFit', t('fm.bd.doesNotFit')));
  for (const kind of ['baseChanged', 'noLongerListed'] as const) {
    const b = row.badges.find((x) => x.kind === kind);
    if (b) out.push(b);
  }
  if (o.alsoIn !== undefined && o.alsoIn >= 1) out.push(fixed('alsoIn', t('fm.bd.alsoIn', { n: String(o.alsoIn) })));
  const mutated = row.badges.find((x) => x.kind === 'mutated');
  if (mutated) out.push(mutated);
  return out;
}

/** Imported {date} (tooltip: the full date and time, UTC) and Not live (corporation and alliance copies are never live). */
export function collectionBadges(c: Collection, now: Date = new Date()): Badge[] {
  const iso = new Date(c.importedAt).toISOString();
  return [
    fixed('imported', t('fm.bd.imported', { date: badgeDate(c.importedAt, now) }), `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`),
    fixed('notLive', t('fm.bd.notLive'), t('fm.lb.11.tip')),
  ];
}

export function chip(kind: 'reauth' | 'esiBusy' | 'notRead' | 'offline' | 'communityPaused', o: { seconds?: number } = {}): string {
  return cut(t(`fm.chip.${kind}`, { seconds: o.seconds ?? 0 }), CHIP_MAX);
}
