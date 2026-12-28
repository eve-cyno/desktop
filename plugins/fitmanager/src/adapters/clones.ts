// Clones adapter: reads a character's jump clones on demand through the plugin's esi.get (/characters/{id}/clones, and
// /characters/{id}/implants for the active clone, which the clones answer does not carry) and keeps the answer in PAGE MEMORY ONLY. No store, no storage, no
// IndexedDB, no host store, no log, no network of its own. The answer is rebuilt from scratch with ids and the clone's own name only: `location_id`,
// `location_type`, `home_location` and both dates are never copied, so no location can reach a caller (no clone locations).
// No message or error here carries an implant, a clone name or a character name.
import type { EsiNamespace } from '@eve-cyno/plugin-api';
import type { OptionalSeam } from './skills.js';

export interface JumpClone {
  /** ESI's jump_clone_id. */
  readonly id: number;
  /** The name the player gave the clone; absent when there is none. */
  readonly name?: string;
  /** Implant type ids, at most 10, each once. */
  readonly implants: readonly number[];
}
export interface ClonesAnswer {
  /** The active clone: its implants (`/implants`). `null` when reading implants is switched off (not the same as `[]`, a clone with no implants). */
  readonly active: { readonly implants: readonly number[] | null };
  readonly jumpClones: readonly JumpClone[];
}

/** `declined`: the user turned reading clones off (optional permission, a state, not an error). `notAllowed`: no esi namespace (no re-authorise is offered). `reauth`: the token or the grant lacks the scope (re-authorise). `error`: anything else; `retry` says whether trying again can help. */
export type ClonesRead =
  | { kind: 'ok'; clones: ClonesAnswer }
  | { kind: 'declined' }
  | { kind: 'notAllowed' }
  | { kind: 'reauth' }
  | { kind: 'error'; status: number; retry: boolean };

export interface ClonesAdapterDeps {
  esi?: Pick<EsiNamespace, 'get'>;
  /** The same seam as the skills adapter: `clones` gates this adapter, `implants` gates the active clone's read. */
  optional?: OptionalSeam;
}

export interface ClonesAdapter {
  /** Reads ESI again (a read in flight for the same character is joined). An ok answer replaces the one held. Never throws. */
  read(characterId: number): Promise<ClonesRead>;
  /** The answer held for a character, or null. Memory only. */
  get(characterId: number): ClonesAnswer | null;
  /** Whether reading clones is allowed (the optional permission); granted without a seam. */
  optionalState(): 'granted' | 'declined';
  /** Asks the user to allow reading clones (call inside a click); answers the state after. */
  request(): Promise<'granted' | 'declined'>;
  onOptionalChange(fn: () => void): () => void;
  forget(characterId: number): void;
  /** Page start: everything held is dropped. */
  start(): void;
  /** Page end: everything held is dropped. */
  stop(): void;
}

const MAX_IMPLANTS = 10;
const MAX_CLONES = 50;
const MAX_NAME = 100;
const isId = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0;
const busy = (status: number): boolean => status === 420 || status === 429 || (status >= 500 && status <= 599);
const implantIds = (v: unknown): number[] => (Array.isArray(v) ? [...new Set(v.filter(isId))].slice(0, MAX_IMPLANTS) : []);

type Part = { ok: true; value: unknown } | { ok: false; result: ClonesRead };

/** The jump clones of an ESI body, reduced to ids and name. Null when the body is not an object. Every other field, location included, is left behind. */
export function parseJumpClones(body: unknown): JumpClone[] | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const list = (body as { jump_clones?: unknown }).jump_clones;
  if (list === undefined) return [];
  if (!Array.isArray(list)) return null;
  const out: JumpClone[] = [];
  for (const c of list.slice(0, MAX_CLONES) as Array<{ jump_clone_id?: unknown; name?: unknown; implants?: unknown } | null>) {
    if (!c || !isId(c.jump_clone_id)) continue;
    const name = typeof c.name === 'string' ? [...c.name.trim()].slice(0, MAX_NAME).join('') : '';
    out.push({ id: c.jump_clone_id, ...(name ? { name } : {}), implants: implantIds(c.implants) });
  }
  return out;
}

export function createClonesAdapter(deps: ClonesAdapterDeps): ClonesAdapter {
  const { esi } = deps;
  const held = new Map<number, ClonesAnswer>();
  const inFlight = new Map<number, Promise<ClonesRead>>();
  let generation = 0;   // start() and stop() end the reads in flight: their answers are not kept
  const forgotten = new Map<number, number>();   // per character: forget() bumps it, a read that began before it is not kept

  async function getPart(characterId: number, path: string): Promise<Part> {
    let res;
    try { res = await esi!.get({ characterId, path: `/characters/${characterId}/${path}` }); } catch (e) {
      const code = (e as { code?: string } | null)?.code;
      if (code === 'not_permitted') return { ok: false, result: { kind: 'reauth' } };
      return { ok: false, result: { kind: 'error', status: 0, retry: code !== 'bad_params' } };
    }
    if (res.status === 403) return { ok: false, result: { kind: 'reauth' } };
    if (res.status !== 200) return { ok: false, result: { kind: 'error', status: res.status, retry: busy(res.status) } };
    return { ok: true, value: res.body };
  }

  async function readOnce(characterId: number, gen: number, charGen: number): Promise<ClonesRead> {
    if (!esi) return { kind: 'notAllowed' };
    const opt = deps.optional?.state();
    if (opt && opt.clones === false) return { kind: 'declined' };   // no ESI call at all
    const readActive = opt ? opt.implants : true;                    // implants off: no /implants call, the active clone shows no implants
    const [clones, active] = await Promise.all([getPart(characterId, 'clones'), readActive ? getPart(characterId, 'implants') : Promise.resolve<Part>({ ok: true, value: null })]);
    if (!clones.ok) return clones.result;
    if (!active.ok) return active.result;
    const jumpClones = parseJumpClones(clones.value);
    if (!jumpClones || (active.value !== null && !Array.isArray(active.value))) return { kind: 'error', status: 200, retry: true };
    const answer: ClonesAnswer = { active: { implants: readActive ? implantIds(active.value) : null }, jumpClones };
    if (gen === generation && charGen === (forgotten.get(characterId) ?? 0)) held.set(characterId, answer);
    return { kind: 'ok', clones: answer };
  }

  return {
    read(characterId) {
      const pending = inFlight.get(characterId);
      if (pending) return pending;
      const p: Promise<ClonesRead> = readOnce(characterId, generation, forgotten.get(characterId) ?? 0).catch((): ClonesRead => ({ kind: 'error', status: 0, retry: true }))
        .finally(() => { if (inFlight.get(characterId) === p) inFlight.delete(characterId); });   // not the entry of a newer read (after start() or forget())
      inFlight.set(characterId, p);
      return p;
    },
    get: (characterId) => held.get(characterId) ?? null,
    optionalState: () => (deps.optional?.state().clones === false ? 'declined' : 'granted'),
    request: async () => {
      if (!deps.optional) return 'granted';
      return (await deps.optional.request({ clones: true })).clones === false ? 'declined' : 'granted';
    },
    onOptionalChange: (fn) => deps.optional?.onChange?.(fn) ?? (() => undefined),
    forget(characterId) { forgotten.set(characterId, (forgotten.get(characterId) ?? 0) + 1); held.delete(characterId); inFlight.delete(characterId); },
    start() { generation++; held.clear(); inFlight.clear(); forgotten.clear(); },
    stop() { generation++; held.clear(); inFlight.clear(); },
  };
}
