// The live skill reads of the wizard: one character's ESI skills, for src/plan/skills.ts
// mergeSkills; nothing read here is stored.
//
// esiSkillsReader reads `/characters/{id}/skills` on lane 1 (a user-initiated read) with a bucket of its own per character: the broker
// counts this authenticated route per (plugin, character), not against the public share, so pilots do not wait for each other's tokens.
// Calls for one character that overlap share one request; nothing is kept once it has settled (the broker caches by ESI's expiry, and
// a new sign-in or refresh must read fresh), so a null or a failure is asked again by the next call. The broker refuses with `scope_missing` when the
// plugin or the character has not granted esi-skills.read_skills.v1. A plugin never sees the sidecar's codes: the host maps `scope_missing`
// to `not_permitted` (message "... has not granted ... re-authorise it" or "... does not list ...") and a dead refresh token
// (`invalid_grant`, `invalid_token`) to `unavailable` with the message "re-authorization needed" (host/src/hostapi/registry.ts). A
// `not_permitted` with the first kind of message alone means "no scope", so the reader answers null and the wizard says which character it
// is. Any other refusal throws as it came; a status that is not 200 throws coded `http_<status>` and a body that is not the skills shape
// throws coded `bad_body`. skillsFailure sorts a thrown error into "sign in again" (an ESI 403, or an `unavailable` refusal whose message
// says re-authorization is needed) or a plain failure, each with its code.
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import { TokenBucket } from '../prices/bucket.js';
import type { Clock } from '../prices/bucket.js';
import type { EsiSkills } from './skills.js';

/** The gateway as the reader uses it (src/prices/gateway.ts `EsiGateway.get` with a job bucket). */
export interface SkillsLane { get(lane: 1, params: EsiGetParams, o?: { bucket?: TokenBucket }): Promise<EsiResult> }

/** At most this many character buckets are kept (least recently asked dropped first), like src/prices/structure.ts. */
export const MAX_SKILL_BUCKETS = 64;

const isRec = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const NO_SCOPE_TEXT = /has not granted|does not list/;
const REAUTH_TEXT = /re-authori[sz]ation needed/;
const coded = (message: string, code: string): Error & { code: string } => Object.assign(new Error(message), { code });
const codeOf = (e: unknown): string | undefined => {
  const code = isRec(e) || e instanceof Error ? (e as { code?: unknown }).code : undefined;
  return typeof code === 'string' && code !== '' ? code : undefined;
};

const messageOf = (e: unknown): string => {
  const m = isRec(e) || e instanceof Error ? (e as { message?: unknown }).message : undefined;
  return typeof m === 'string' ? m : '';
};
/** True for the host's refusal of a read the plugin or the character has no scope for. */
const isNoScope = (e: unknown): boolean => codeOf(e) === 'not_permitted' && NO_SCOPE_TEXT.test(messageOf(e));
const isReauth = (e: unknown): boolean => codeOf(e) === 'http_403' || (codeOf(e) === 'unavailable' && REAUTH_TEXT.test(messageOf(e)));

/** Why a skills read failed: `reauth` when the character must sign in again, else `failed`; `code` names the cause for the user. */
export function skillsFailure(e: unknown): { state: 'reauth' | 'failed'; code: string } {
  const code = codeOf(e) ?? 'error';
  return { state: isReauth(e) ? 'reauth' : 'failed', code };
}

/** The skills of one `/characters/{id}/skills` body, or null when any row is not a positive skill id with an active level 0..5. */
export function parseEsiSkills(body: unknown): EsiSkills | null {
  if (!isRec(body) || !Array.isArray(body.skills)) return null;
  const skills: Array<{ skill_id: number; active_skill_level: number; trained_skill_level?: number }> = [];
  for (const r of body.skills as unknown[]) {
    if (!isRec(r)) return null;
    const { skill_id: id, active_skill_level: lvl, trained_skill_level: tr } = r;
    if (!Number.isSafeInteger(id) || (id as number) < 1) return null;
    if (!Number.isInteger(lvl) || (lvl as number) < 0 || (lvl as number) > 5) return null;
    skills.push({ skill_id: id as number, active_skill_level: lvl as number, ...(Number.isInteger(tr) ? { trained_skill_level: tr as number } : {}) });
  }
  return { skills };
}

/** The wizard's `esi` port over the gateway: a character's skills, null without the scope. */
export function esiSkillsReader(gateway: SkillsLane, clock: Clock): { skills(characterId: number): Promise<EsiSkills | null> } {
  const buckets = new Map<number, TokenBucket>();
  const bucketOf = (id: number): TokenBucket => {
    const b = buckets.get(id) ?? new TokenBucket(clock);
    buckets.delete(id);
    buckets.set(id, b);
    while (buckets.size > MAX_SKILL_BUCKETS) buckets.delete(buckets.keys().next().value as number);
    return b;
  };
  const out = new Map<number, Promise<EsiSkills | null>>();
  const read = async (characterId: number): Promise<EsiSkills | null> => {
    let r: EsiResult;
    try {
      r = await gateway.get(1, { characterId, path: `/characters/${characterId}/skills` }, { bucket: bucketOf(characterId) });
    } catch (e) {
      if (isNoScope(e)) return null;
      throw e;
    }
    if (r.status !== 200) throw coded(`industry: ESI answered ${r.status} for the skills of character ${characterId}`, `http_${r.status}`);
    const skills = parseEsiSkills(r.body);
    if (skills === null) throw coded(`industry: ESI gave a body that is not the skills of character ${characterId}`, 'bad_body');
    return skills;
  };
  return {
    skills(characterId: number): Promise<EsiSkills | null> {
      const held = out.get(characterId);
      if (held !== undefined) return held;
      const p = read(characterId);
      out.set(characterId, p);
      const clear = (): void => { if (out.get(characterId) === p) out.delete(characterId); };
      p.then(clear, clear);
      return p;
    },
  };
}
