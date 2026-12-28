// Skills adapter: reads a character's skills and active implants through the plugin's esi.get (/characters/{id}/skills and /implants)
// and keeps the answer in PAGE MEMORY ONLY. No store, no logs, no storage, no network of its own: a snapshot is never handed to anything that persists it, and no
// message or error here carries a skill, an implant or a character name. The engine always gets the ACTIVE level (an Alpha clone lowers it, an expert system raises
// it); the route lists trained skills only, so a skill ESI does not list is level 0, never V.
import type { EsiNamespace } from '@eve-cyno/plugin-api';
import type { SkillInput, SkillLevel } from '../engine/types.js';

export interface SkillSnapshot {
  readonly characterId: number;
  /** Epoch ms of the read: the label's "as of" (the skill queue is not read). */
  readonly asOf: number;
  /** The active level; 0 for every skill ESI does not list (the snapshot is complete by contract: no stored zeros). */
  levelOf(skillTypeId: number): SkillLevel;
  /** Skill ids whose active level is below the trained one (Alpha status). */
  readonly belowTrained: readonly number[];
  /** Skill ids whose active level is above the trained one (an active expert system). */
  readonly temporary: readonly number[];
  /** The active clone's implant type ids (at most 10). */
  readonly implants: readonly number[];
  /** The engine input for this character: `levels` of the skills above 0 and the implants. A fresh copy every call. */
  input(): SkillInput;
}

/**
 * The skills and implants scopes as OPTIONAL permissions. The host API that tells and asks (`permissions.get`, `permissions.request`, 1.17.0)
 * is not in main yet, so this is the seam: `state()` says whether the user allowed reading skills and implants, `request()` asks again (inside a click) and answers the new state.
 * Without a seam the permission is granted (the scopes are required today). `declined` read: no ESI call is made.
 */
export interface OptionalState { skills: boolean; implants: boolean; /** Jump clones (clones adapter). Absent counts as allowed, like a missing seam. */ clones?: boolean }
/** The items one ask is for: both can be in the SAME request. */
export interface OptionalItems { skills?: boolean; implants?: boolean; clones?: boolean }
export interface OptionalSeam {
  /** Skills, implants and clones are optional items the user switches separately: true = allowed. */
  state(): OptionalState;
  /** Asks for the items named, in ONE request (inside a click); answers the state after. */
  request(items: OptionalItems): Promise<OptionalState>;
  onChange?(fn: () => void): () => void;
}

/** `declined`: the user turned reading skills off (optional permission; the implants item is separate and only drops the implants). `notAllowed`: this host gives the plugin no esi namespace. `reauth`: the token or the grant lacks the skills or implants scope. `error`: anything else; `retry` says whether trying again can help. */
export type SkillsRead =
  | { kind: 'ok'; snapshot: SkillSnapshot }
  | { kind: 'declined' }
  | { kind: 'notAllowed' }
  | { kind: 'reauth' }
  | { kind: 'error'; status: number; retry: boolean };

export type EngineWait = 'ready' | 'down';

export interface SkillsAdapterDeps {
  esi?: Pick<EsiNamespace, 'get'>;
  /** The engine's state and changes. Optional: no engine object means ready. */
  engine?: { state(): string; onState?(fn: (s: string) => void): () => void };
  optional?: OptionalSeam;
  now?: () => number;
}

export interface SkillsAdapter {
  /** Reads ESI again (a read in flight for the same character is joined). The snapshot of an ok read replaces the one held. Never throws. */
  read(characterId: number): Promise<SkillsRead>;
  /** The snapshot held for a character, or null. */
  get(characterId: number): SkillSnapshot | null;
  /** Resolves when the engine is ready (no evaluation before that), or `down` once it is absent or stopped. */
  engineReady(): Promise<EngineWait>;
  /** The engine input of a character already read, after the engine is ready. */
  evaluable(characterId: number): Promise<{ kind: 'ready'; input: SkillInput } | { kind: 'engineDown' } | { kind: 'notRead' }>;
  /** Whether reading skills is allowed (the optional permission); granted without a seam. It gates Fly as and the character sources. */
  optionalState(): 'granted' | 'declined';
  /** Whether reading implants is allowed; granted without a seam. Declined: no /implants call, the input has no implants. */
  implantsState(): 'granted' | 'declined';
  /** Asks the user to allow reading skills, and implants too when those are declined, in ONE request (call inside a click); answers the skills state after. */
  request(): Promise<'granted' | 'declined'>;
  onOptionalChange(fn: () => void): () => void;
  /** Drops the snapshot of one character (it reads as not read yet). */
  forget(characterId: number): void;
  /** Page start: everything held is dropped, so the first read of each character goes to ESI. */
  start(): void;
  /** Page end: everything held is dropped. */
  stop(): void;
}

const MAX_PAIRS = 1000;
const MAX_IMPLANTS = 10;
const isLevel = (n: unknown): n is SkillLevel => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 5;
const isId = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0;
const busy = (status: number): boolean => status === 420 || status === 429 || (status >= 500 && status <= 599);

type Part<T> = { ok: true; value: T } | { ok: false; result: SkillsRead };

export function createSkillsAdapter(deps: SkillsAdapterDeps): SkillsAdapter {
  const { esi, engine } = deps;
  const now = deps.now ?? Date.now;
  const held = new Map<number, SkillSnapshot>();
  const inFlight = new Map<number, Promise<SkillsRead>>();
  let generation = 0;   // start() and stop() end the reads in flight: their answers are not kept

  async function getPart(characterId: number, path: string): Promise<Part<unknown>> {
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

  function snapshotOf(characterId: number, skillsBody: unknown, implantsBody: unknown | null, asOf: number): SkillSnapshot | null {
    const list = (skillsBody as { skills?: unknown } | null)?.skills;
    if (!Array.isArray(list) || (implantsBody !== null && !Array.isArray(implantsBody))) return null;
    const levels = new Map<number, SkillLevel>();
    const below: number[] = []; const temp: number[] = [];
    for (const s of list as Array<{ skill_id?: unknown; active_skill_level?: unknown; trained_skill_level?: unknown }>) {
      if (!isId(s?.skill_id) || !isLevel(s.active_skill_level)) continue;
      if (s.active_skill_level > 0) levels.set(s.skill_id, s.active_skill_level);
      if (isLevel(s.trained_skill_level)) {
        if (s.active_skill_level < s.trained_skill_level) below.push(s.skill_id);
        else if (s.active_skill_level > s.trained_skill_level) temp.push(s.skill_id);
      }
    }
    const implants = implantsBody === null ? [] : [...new Set((implantsBody as unknown[]).filter(isId))].slice(0, MAX_IMPLANTS);
    const pairs = [...levels].sort((a, b) => a[0] - b[0]).slice(0, MAX_PAIRS);
    return {
      characterId, asOf,
      levelOf: (id) => levels.get(id) ?? 0,
      belowTrained: below, temporary: temp, implants,
      input: () => ({ kind: 'levels', levels: pairs.map(([id, lv]): [number, SkillLevel] => [id, lv]), implants: [...implants] }),
    };
  }

  async function readOnce(characterId: number, gen: number): Promise<SkillsRead> {
    if (!esi) return { kind: 'notAllowed' };
    const opt = deps.optional?.state();
    if (opt && !opt.skills) return { kind: 'declined' };           // the skills rule wins, whatever the implants say
    const readImplants = opt ? opt.implants : true;                 // implants off: no /implants call at all
    const [skills, implants] = await Promise.all([getPart(characterId, 'skills'), readImplants ? getPart(characterId, 'implants') : Promise.resolve<Part<unknown>>({ ok: true, value: null })]);
    if (!skills.ok) return skills.result;
    if (!implants.ok) return implants.result;
    const snapshot = snapshotOf(characterId, skills.value, implants.value, now());
    if (!snapshot) return { kind: 'error', status: 200, retry: true };
    if (gen === generation) held.set(characterId, snapshot);
    return { kind: 'ok', snapshot };
  }

  function engineReady(): Promise<EngineWait> {
    const st = engine ? engine.state() : 'ready';
    if (st === 'ready') return Promise.resolve('ready');
    if (st !== 'starting' || !engine?.onState) return Promise.resolve('down');
    return new Promise((resolve) => {
      let off: (() => void) | undefined; let settled = false;
      off = engine.onState!((s) => {
        if (s === 'starting' || settled) return;
        settled = true; off?.();
        resolve(s === 'ready' ? 'ready' : 'down');
      });
    });
  }

  return {
    read(characterId) {
      const pending = inFlight.get(characterId);
      if (pending) return pending;
      const p = readOnce(characterId, generation).catch((): SkillsRead => ({ kind: 'error', status: 0, retry: true })).finally(() => { inFlight.delete(characterId); });
      inFlight.set(characterId, p);
      return p;
    },
    get: (characterId) => held.get(characterId) ?? null,
    engineReady,
    async evaluable(characterId) {
      if ((await engineReady()) === 'down') return { kind: 'engineDown' };
      const s = held.get(characterId);
      return s ? { kind: 'ready', input: s.input() } : { kind: 'notRead' };
    },
    optionalState: () => (deps.optional && !deps.optional.state().skills ? 'declined' : 'granted'),
    implantsState: () => (deps.optional && !deps.optional.state().implants ? 'declined' : 'granted'),
    request: async () => {
      if (!deps.optional) return 'granted';
      const st = deps.optional.state();
      const items: OptionalItems = { skills: true, ...(st.implants ? {} : { implants: true }) };
      return (await deps.optional.request(items)).skills ? 'granted' : 'declined';
    },
    onOptionalChange: (fn) => deps.optional?.onChange?.(fn) ?? (() => undefined),
    forget(characterId) { held.delete(characterId); },
    start() { generation++; held.clear(); inFlight.clear(); },
    stop() { generation++; held.clear(); inFlight.clear(); },
  };
}
