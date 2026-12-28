// Identity and dedupe: drafts and their origin links, Also in N, name conflicts, Base changed and rehash. Pure logic, no store.
import type { EngineClient } from '../engine/types.js';
import type { Badge, Draft, FitBody, LibraryRow, Origin, SourceRef } from './model.js';
import { designKeyFrom } from './model.js';
import { t } from './strings.js';

type Entry = { row: LibraryRow; body: FitBody };
type DraftEntry = { row: LibraryRow; body: Draft };

const clone = <T>(v: T): T => structuredClone(v);
const draftBadge = (): Badge => ({ kind: 'draft', text: t('fm.bd.draft') });
const withoutBaseChanged = (badges: Badge[]): Badge[] => badges.filter((b) => b.kind !== 'baseChanged');
const newDraftId = (): string => globalThis.crypto.randomUUID();

/** A draft made from a row or from a draft's source. An in-game origin is never written here: the caller stores originFor() in the owned table. */
function draftFrom(src: Entry, id: string, now: string): DraftEntry {
  const sp = src.row.provenance;
  const { fetchedAt: _f, ...rest } = clone(sp);
  const provenance = { ...rest, source: 'local' as const, ref: { kind: 'local', id } as SourceRef };
  const row: LibraryRow = {
    ...clone(src.row), id, root: 'local', ownerKey: 'local', folderId: null, kind: 'draft', badges: [draftBadge()],
    provenance: sp.source === 'esi' ? { source: 'local', ref: { kind: 'local', id } } : provenance, createdAt: now, updatedAt: now,
  };
  const body: Draft = { ...clone(src.body), id, derivedFrom: sp.ref.kind === 'esi' ? null : { ref: clone(sp.ref), baseHash: src.row.hash }, reason: 'edit', baseChanged: false };
  return { row, body };
}

export function editAsDraft(entry: Entry, now: string, id: string = newDraftId()): DraftEntry {
  return draftFrom(entry, id, now);
}

/**
 * The current in-game row a draft came from. ESI fitting ids change on every in-game edit (identity over time is hash plus name), so the id is only
 * the first try: then the same content (base hash), then the same name and hull. A fallback level that matches more than one row, or none, gives null: the source is
 * reported missing, never guessed (a draft renamed after it was made, a source edited in game and a second fit of the same name all end there).
 */
export function findEsiSource(rows: LibraryRow[], origin: Origin, draft: { name: string; hullTypeId: number }): LibraryRow | null {
  const esi = rows.filter((r) => r.provenance.ref.kind === 'esi');
  const byId = esi.find((r) => r.provenance.ref.kind === 'esi' && r.provenance.ref.fittingId === origin.fittingId);
  if (byId) return byId;
  const byHash = esi.filter((r) => r.hash === origin.baseHash);
  if (byHash.length > 0) return byHash.length === 1 ? byHash[0]! : null;
  const named = esi.filter((r) => r.name === draft.name && r.hullTypeId === draft.hullTypeId);
  return named.length === 1 ? named[0]! : null;
}

/**
 * The current row of a file collection a draft came from. A re-import (apply) gives a changed fit the block of the new file, so the ref can differ: the same
 * content, then the same name, then the same block, inside the collection of the ref.
 */
export function findFileSource(rows: LibraryRow[], from: { ref: Extract<SourceRef, { kind: 'file' }>; baseHash: string }, draftName: string): LibraryRow | null {
  const inColl = rows.filter((r) => r.provenance.ref.kind === 'file' && r.provenance.ref.collectionId === from.ref.collectionId);
  return inColl.find((r) => r.hash === from.baseHash) ?? inColl.find((r) => r.name === draftName)
    ?? inColl.find((r) => r.provenance.ref.kind === 'file' && r.provenance.ref.block === from.ref.block) ?? null;
}

/** The origins row for a draft made from an in-game fit row. */
export function originFor(row: LibraryRow, draftId: string): Origin {
  const ref = row.provenance.ref;
  if (ref.kind !== 'esi') throw new Error('originFor: not an in-game row');
  return { id: draftId, characterId: ref.characterId, fittingId: ref.fittingId, baseHash: row.hash };
}

/** 'gone' = made from an in-game fit (no file/community base, reason 'edit') while its origins row is missing. */
export function originState(draft: Draft, origin: Origin | null): 'linked' | 'gone' | 'none' {
  if (origin) return 'linked';
  return draft.derivedFrom === null && draft.reason === 'edit' ? 'gone' : 'none';
}

export function originInfo(draft: Draft, origin: Origin | null): string | null {
  return originState(draft, origin) === 'gone' ? t('fm.lb.25') : null;
}

export function alsoInBadge(row: LibraryRow, counts: Map<string, number>): Badge | null {
  const n = (counts.get(row.designKey) ?? 0) - 1;
  return n < 1 ? null : { kind: 'alsoIn', text: t('fm.bd.alsoIn', { n }) };
}

export function detectConflicts(rows: LibraryRow[]): Array<{ ownerKey: string; name: string; ids: string[] }> {
  const groups = new Map<string, { ownerKey: string; name: string; ids: string[]; designs: Set<string> }>();
  for (const r of rows) {
    if (r.kind !== 'fit') continue;
    const key = JSON.stringify([r.ownerKey, r.name]);
    let g = groups.get(key);
    if (!g) groups.set(key, g = { ownerKey: r.ownerKey, name: r.name, ids: [], designs: new Set() });
    g.ids.push(r.id); g.designs.add(r.designKey);
  }
  return [...groups.values()].filter((g) => g.designs.size >= 2).map(({ ownerKey, name, ids }) => ({ ownerKey, name, ids }));
}

export function needsBaseChanged(draft: Draft, origin: Origin | null, current: { hash: string } | null): boolean {
  const base = draft.derivedFrom?.baseHash ?? origin?.baseHash;
  if (base === undefined) return false;
  return current === null ? true : base !== current.hash;
}

export function resolveBaseChanged(
  choice: 'useTheirs' | 'keepMine' | 'keepBoth',
  ctx: { draft: DraftEntry; origin: Origin | null; source: Entry | null; now: string; newId: () => string },
): { entries: DraftEntry[]; origins: Origin[] } {
  const { source, now } = ctx;
  if (source === null) {                                     // Keep mine needs no source: the flag clears and the draft stays as it is
    if (choice !== 'keepMine') throw new Error('resolveBaseChanged: this choice needs the source');
    return { entries: [{ row: { ...clone(ctx.draft.row), badges: withoutBaseChanged(ctx.draft.row.badges), updatedAt: now }, body: { ...clone(ctx.draft.body), baseChanged: false } }], origins: [] };
  }
  const newHash = source.row.hash;
  const sref = source.row.provenance.ref;
  const moveOrigin = (o: Origin): Origin => ({ ...o, fittingId: sref.kind === 'esi' ? sref.fittingId : o.fittingId, baseHash: newHash });
  const rebased = (d: Draft): Draft => ({ ...clone(d), derivedFrom: d.derivedFrom ? { ref: clone(d.derivedFrom.ref), baseHash: newHash } : null, baseChanged: false });

  let mine: DraftEntry;
  if (choice === 'useTheirs') {
    const s = clone(source);
    mine = {
      row: { ...clone(ctx.draft.row), name: s.row.name, hullTypeId: s.row.hullTypeId, hullName: s.row.hullName, hullClass: s.row.hullClass, hash: newHash, hashVersion: s.row.hashVersion, designKey: s.row.designKey, badges: withoutBaseChanged(ctx.draft.row.badges), updatedAt: now },
      body: { ...rebased(ctx.draft.body), name: s.body.name, description: s.body.description, fit: s.body.fit, unresolved: s.body.unresolved, comments: s.body.comments },
    };
  } else {
    mine = { row: { ...clone(ctx.draft.row), badges: withoutBaseChanged(ctx.draft.row.badges), updatedAt: now }, body: rebased(ctx.draft.body) };
  }
  const origins: Origin[] = ctx.origin ? [moveOrigin(ctx.origin)] : [];
  const entries: DraftEntry[] = [mine];

  if (choice === 'keepBoth') {
    const copy = draftFrom(source, ctx.newId(), now);
    entries.push(copy);
    if (sref.kind === 'esi') {
      const characterId = ctx.origin?.characterId ?? sref.characterId;
      origins.push({ id: copy.row.id, characterId, fittingId: sref.fittingId, baseHash: newHash });
    }
  }
  return { entries, origins };
}

export function needsRehash(row: LibraryRow, hashVersion: number): boolean {
  return row.hashVersion !== hashVersion;
}

/** Rehashes what the engine can hash: a row it refuses is left out of `entries` (still at its old version, so a later pass tries it again) and counted in `failed`. */
export async function rehash(
  entries: Array<{ row: LibraryRow; body: FitBody }>,
  engine: Pick<EngineClient, 'hash'>,
  origins: Origin[] = [],
): Promise<{ entries: Array<{ row: LibraryRow; body: FitBody }>; origins: Origin[]; hashes: Map<string, string>; failed: number }> {
  const hashes = new Map<string, string>();
  const done: Array<{ row: LibraryRow; body: FitBody }> = [];
  let failed = 0;
  for (const e of entries) {
    try {
      const h = await engine.hash(e.body.fit, 'idle');        // one call for the hash, its version and the design key; 'idle': bulk work leaves the limiter's headroom to interactive calls
      const key = designKeyFrom(e.row, h);
      hashes.set(e.row.hash, h.hash);
      const row: LibraryRow = { ...clone(e.row), hash: h.hash, hashVersion: h.hashVersion, designKey: key };
      // the paste ref is the row's own hash: the unique import key (hash, ref) must stay (new, new), or a second paste of the same text would copy
      if (row.provenance.ref.kind === 'paste' && row.provenance.ref.hash === e.row.hash) row.provenance.ref = { kind: 'paste', hash: h.hash };
      done.push({ row, body: clone(e.body) });
    } catch { failed++; }
  }
  const follow = (h: string): string => hashes.get(h) ?? h;
  for (const e of done) {
    const d = e.body as Partial<Draft>;
    if (d.derivedFrom) {
      const ref = d.derivedFrom.ref;
      d.derivedFrom = { ref: ref.kind === 'paste' ? { kind: 'paste', hash: follow(ref.hash) } : ref, baseHash: follow(d.derivedFrom.baseHash) };
    }
  }
  return { entries: done, origins: origins.map((o) => ({ ...o, baseHash: follow(o.baseHash) })), hashes, failed };
}
