// What the read tools and the character tools share: statuses, result builders, small arg readers, the character gate and the fit gate.
// One module so the two tool files cannot drift: a share rule fixed here holds for both.
import type { LibraryRow } from '../logic/model.js';
import type { LibraryStore } from '../store/types.js';
import type { ScratchBase, Scratch } from './scratch.js';
import type { SessionRefs } from './refs.js';
import type { ShareGate } from './share.js';
import type { PrivacyClass, ToolResult, ToolStatus } from './types.js';

/** The most a tool answer may hold, serialised (the hub's own result cap). */
export const MAX_RESULT = 16_000;
export const NOT_SHARED_NOTE = 'Share this character in Fit manager first.';
export const BUSY_NOTE = 'Fit manager is busy with another calculation. Try again when it is done.';
/** The text of an answer the service cannot classify: nothing of the failure crosses. */
export const GENERIC_FAILURE = 'Fit manager could not answer this call.';

export interface Untrusted<T> { value: T; untrusted: true }
/** Marks user or third-party text so the hub quotes it as data. */
export const untrusted = <T>(value: T): Untrusted<T> => ({ value, untrusted: true });

export const NOTES: Partial<Record<ToolStatus, string>> = {
  no_engine: 'The fitting engine is not available now.',
  timeout: 'The engine took too long to answer.',
  busy: BUSY_NOTE,
  too_large: 'The answer is too large.',
};

/** The one answer for a character that is not shared and for a name nobody has: the same bytes. */
export const notShared = (): ToolResult => ({ status: 'not_shared', class: 'public', notes: NOT_SHARED_NOTE });
export const ok = (cls: PrivacyClass, data: unknown, extra: Partial<ToolResult> = {}): ToolResult => ({ status: 'ok', class: cls, data, ...extra });
/** A result with no data carries nothing of the user: class public, so a wrong call never switches off the hub's data tools. */
export const fail = (status: ToolStatus, notes?: string): ToolResult => ({ status, class: 'public', ...(notes === undefined ? {} : { notes }) });

export type Gate<T> = { ok: true; v: T } | { ok: false; result: ToolResult };
export const good = <T>(v: T): Gate<T> => ({ ok: true, v });
export const bad = (result: ToolResult): Gate<never> => ({ ok: false, result });

/** Engine failures become statuses; anything else is the host's `internal`. */
export function statusOf(e: unknown): ToolStatus | null {
  const code = (e && typeof e === 'object' ? (e as { code?: unknown }).code : undefined);
  switch (code) {
    case 'absent': case 'unavailable': return 'no_engine';
    case 'timeout': return 'timeout';
    case 'rate_limited': return 'busy';
    case 'too_large': return 'too_large';
    case 'not_found': return 'not_found';
    case 'bad_params': return 'invalid_args';
    default: return null;
  }
}

/** The answer for an error a handler threw: a status, or (for anything unknown) a fixed text, so no ref, id or engine message reaches the consumer. */
export function failureOf(e: unknown): ToolResult {
  const s = statusOf(e);
  if (s === null) throw new Error(GENERIC_FAILURE);
  return fail(s, NOTES[s]);
}

/** Cuts the longest list of `data` until the answer fits; with no list to cut the answer is `too_large`. */
export function capResult(r: ToolResult): ToolResult {
  if (JSON.stringify(r).length <= MAX_RESULT) return r;
  const data = r.data;
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const copy = { ...(data as Record<string, unknown>) };
    for (;;) {
      let key: string | null = null; let len = 1;
      for (const [k, v] of Object.entries(copy)) if (Array.isArray(v) && v.length > len) { key = k; len = v.length; }
      if (key === null) break;
      copy[key] = (copy[key] as unknown[]).slice(0, Math.floor(len / 2));
      const out: ToolResult = { ...r, data: copy, truncated: true };
      if (JSON.stringify(out).length <= MAX_RESULT) return out;
    }
  }
  return fail('too_large', NOTES.too_large);
}

export type Args = Record<string, unknown>;
export const str = (a: Args, k: string): string | undefined => (typeof a[k] === 'string' && (a[k] as string).trim() !== '' ? (a[k] as string) : undefined);
export const num = (a: Args, k: string): number | undefined => (typeof a[k] === 'number' && Number.isFinite(a[k]) ? (a[k] as number) : undefined);
export const cut = (s: string, max: number): string => { const a = Array.from(s); return a.length <= max ? s : a.slice(0, max).join(''); };
export const charKey = /^char:(\d+)$/;

/** A fit a tool works on. `held`: it, or the fit it came from, is held by a character (class character); `heldBy`: those characters, re-checked against the share gate on every use. */
export interface Subject { name: string; description: string; fit: import('../engine/types.js').EngineFit; base: ScratchBase | null; row: LibraryRow | null; draftId: string | null; viaEft: boolean; held: boolean; heldBy: number[] }

export interface GateDeps {
  store: Pick<LibraryStore, 'rowsByIds' | 'body'>;
  refs: SessionRefs;
  share: ShareGate;
  scratch: Scratch;
  /** A character the user typed by name, or null. A typed name and a ref are resolved by the same gate. */
  characterByName?(name: string): number | null;
  /** A real character was named but is not shared: the dock may ask the user to share it. Not called for an unknown name, so the answer gives nothing away. */
  requestShare?(characterId: number): void;
}

export function createGates(deps: GateDeps): {
  resolveCharacter(arg: string): number | null;
  labelOfChar(id: number): string;
  loadRef(ref: string): Promise<Gate<Subject>>;
} {
  const { store, refs, share, scratch } = deps;
  const labelOfChar = (id: number): string => share.list().find((c) => refs.charId(c.ref) === id)?.label ?? '';
  /** A session ref or a typed name. `share.needed` is set either way; an unknown name and an unshared character answer the same. */
  function resolveCharacter(arg: string): number | null {
    const id = refs.charId(arg) ?? deps.characterByName?.(arg.trim()) ?? null;
    share.markNeeded();
    if (id === null) return null;
    if (!share.isShared(id)) { deps.requestShare?.(id); return null; }
    return id;
  }
  /** A fit named by a library ref or a scratch draft id. A fit of an unshared character, and a draft that came out of one, is `not_shared`. */
  async function loadRef(ref: string): Promise<Gate<Subject>> {
    if (ref.startsWith('d_')) {
      const d = scratch.get(ref);
      if (d === null) return bad(fail('not_found', 'No such fit.'));
      const heldBy = d.heldBy ?? [];
      if (heldBy.some((id) => !share.isShared(id))) return bad(notShared());
      return good({ name: d.name, description: d.description, fit: d.fit, base: d.base, row: null, draftId: d.id, viaEft: false, held: d.characterHeld === true, heldBy });
    }
    const id = refs.fitId(ref);
    const row = id === null ? undefined : (await store.rowsByIds([id]))[0];
    if (id === null || row === undefined) return bad(fail('not_found', 'No such fit.'));
    const owner = charKey.exec(row.ownerKey);
    if (owner && !share.isShared(Number(owner[1]))) return bad(notShared());
    const body = await store.body(id);
    if (body === null) return bad(fail('not_found', 'No such fit.'));
    return good({ name: body.name, description: body.description, fit: body.fit, base: { libraryId: id, hash: row.hash, name: body.name }, row, draftId: null, viaEft: false, held: owner !== null || row.root === 'characters', heldBy: owner ? [Number(owner[1])] : [] });
  }
  return { resolveCharacter, labelOfChar, loadRef };
}
