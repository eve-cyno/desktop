// Which of the pre-grant kinds a bundled plugin is not asked for. Its own module so that grants.ts never
// imports permtext.ts at run time (permtext.ts imports from grants.ts); the loader injects `preGrantable` through GrantAsk.preGrantable.
import type { Granted, PreKind, Providers } from './grants';
import { NAMES_FACT, SAVED_CLAUSE_LEAD, permLines } from './permtext';

export type { PreKind } from './grants';

const KINDS: readonly PreKind[] = ['files', 'fit', 'windows', 'notifications', 'database'];
// What a pre-grant must never hide: the names fact of the windows lines and the "what it saves" clause of the files line (permtext.ts permLines).

/**
 * The pre-grant kinds whose own line, drawn from `whole` (the prompt's whole grant: the request with the new optional items off), exists and tells the user
 * nothing about names. Dynamic on purpose: a revoked way out (network, services) brings the names fact or the saved clause back, and the kind is asked again.
 */
export function preGrantable(whole: Granted, ctx: { providers: Providers; provides: boolean }): PreKind[] {
  const lines = permLines(whole, { background: false, wasm: false, providers: ctx.providers, provides: ctx.provides, providerNames: id => id, characterCount: () => null, whole });
  return KINDS.filter(k => {
    const own = lines.filter(l => l.kind === k);
    return own.length > 0 && own.every(l => !l.detail.includes(NAMES_FACT.trim()) && !l.detail.includes(SAVED_CLAUSE_LEAD));
  });
}
