// Accept as draft: the Local draft a proposal becomes. Pure. The proposal carries a body and no numbers; the hash, the hull and the
// rest of the row come from the engine and the hull list the page holds, never from the proposal. Nothing here reads or writes a store.
import type { EngineFit } from '../engine/types.js';
import { designKeyFrom, type Draft, type LibraryRow, type Origin } from './model.js';
import { originFor } from './identity.js';
import type { Proposal } from './proposals.js';
import { t } from './strings.js';

export interface AcceptInput {
  proposal: Proposal;
  /** The new draft's id. */
  id: string;
  /** ISO time. */
  now: string;
  /** The engine's answer for the proposal's fit. */
  hash: { hash: string; hashVersion: number; designKey: string };
  /** The base row as the store holds it now; null when the proposal has no library base. */
  base: LibraryRow | null;
  hull: { name: string; hullClass: string } | null;
  /** The run the provenance names: the ask, or the proposal itself. */
  runId: string;
}
export interface Accepted { row: LibraryRow; body: Draft; origin: Origin | null }

/** The name a draft gets: the body's name, else the title (both already cleaned and cut when the proposal was stored). */
export const draftName = (p: Pick<Proposal, 'title' | 'body'>): string => (p.body.name.trim() !== '' ? p.body.name : p.title);

/**
 * `reason: 'assistant'`, provenance source `assistant` with the proposal's ask (or its own id) as the run. An in-game base is linked through the owned `origins` row, as other drafts of in-game fits
 * are (the body's `derivedFrom` stays null); any other base is `derivedFrom` with its ref and the hash it had.
 */
export function draftFromProposal(i: AcceptInput): Accepted {
  const p = i.proposal;
  const fit: EngineFit = structuredClone(p.body.fit);
  // The card shows the title and the module, charge and drone changes only: what it does not show is not written. Cargo is the user's to add; implants never apply from a fit.
  fit.cargo = []; fit.implants = [];
  const provenance = { source: 'assistant' as const, ref: { kind: 'assistant' as const, runId: i.runId } };
  const name = draftName(p);
  const row: LibraryRow = {
    id: i.id, root: 'local', ownerKey: 'local', folderId: null, name, hullTypeId: fit.hullTypeId, hullName: i.hull?.name ?? '', hullClass: i.hull?.hullClass ?? '', tags: [],
    hash: i.hash.hash, hashVersion: i.hash.hashVersion, designKey: designKeyFrom({ provenance }, i.hash), kind: 'draft', badges: [{ kind: 'draft', text: t('fm.bd.draft') }],
    provenance, createdAt: i.now, updatedAt: i.now,
  };
  const baseRef = i.base?.provenance.ref;
  const origin = i.base !== null && baseRef?.kind === 'esi' ? originFor(i.base, i.id) : null;
  const body: Draft = {
    id: i.id, name, description: p.body.description, fit, unresolved: structuredClone(p.body.unresolved), comments: [...p.body.comments],
    derivedFrom: i.base !== null && baseRef !== undefined && baseRef.kind !== 'esi' ? { ref: structuredClone(baseRef), baseHash: i.base.hash } : null,
    reason: 'assistant', baseChanged: false,
  };
  return { row, body, origin };
}
