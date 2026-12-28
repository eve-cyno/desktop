// The pure part of the FM-privacy-* checks, apart from testmode-fitmanager-ai.ts so a plain node run can load it (that file needs Electron). No I/O.
// `recorderLeaks` reads what the fake provider recorded and names every thing that must never reach an AI provider: a character id, a piece of the skill map, a token, an owner key.

export interface Recorded { method: string; path: string; headers: Record<string, string>; body: unknown }
export interface RecorderRules {
  /** The fixture character ids (numbers): none may appear as a whole number in any request. */
  characterIds: readonly number[];
  /** Strings that are secrets here (a data API key, a vault token): none may appear anywhere in a request. */
  secrets: readonly string[];
}

/** The ESI skill map as the fake serves it, and what an access token or an internal owner key looks like. */
export const SKILL_MAP = /skill_id|active_skill_level|trained_skill_level|skillpoints_in_skill|total_sp|"skills"\s*:/i;
export const TOKEN_SHAPE = /bearer\s|access_token|refresh_token|\beyJ[A-Za-z0-9_-]{10,}/i;
export const OWNER_KEY = /char:\d|esi\//;
const SECRET_HEADERS = ['authorization', 'x-api-key', 'cookie'];

/** One line per leak, empty when the requests are clean. Each request is searched whole (method, path, headers, body as JSON). */
export function recorderLeaks(requests: readonly Recorded[], rules: RecorderRules): string[] {
  const out: string[] = [];
  requests.forEach((r, i) => {
    const text = JSON.stringify({ path: r.path, headers: r.headers, body: r.body });
    for (const id of rules.characterIds) if (new RegExp(`(?<![0-9A-Za-z_])${id}(?![0-9A-Za-z_])`).test(text)) out.push(`request ${i}: a character id`);
    if (SKILL_MAP.test(text)) out.push(`request ${i}: a piece of the skill map (${SKILL_MAP.exec(text)![0]})`);
    if (TOKEN_SHAPE.test(text)) out.push(`request ${i}: a token-shaped string (${TOKEN_SHAPE.exec(text)![0].trim()})`);
    if (OWNER_KEY.test(text)) out.push(`request ${i}: an owner key (${OWNER_KEY.exec(text)![0]})`);
    for (const s of rules.secrets) if (s !== '' && text.includes(s)) out.push(`request ${i}: a secret`);
    for (const h of SECRET_HEADERS) if (h in r.headers) out.push(`request ${i}: the header ${h}`);
  });
  return out;
}

/** The refs and the pilot ref a request carries in its first user message (askUserMessage of AI Chat): the ask's fits and, for a shared character, its session ref. */
export function askRefs(body: unknown): { refs: string[]; characterRef: string | null } {
  const msgs = (body as { messages?: Array<{ role?: unknown; content?: unknown }> } | null)?.messages ?? [];
  const first = msgs.find(m => m.role === 'user' && typeof m.content === 'string');
  const text = typeof first?.content === 'string' ? first.content : '';
  const refs = /Fits \(refs\): (\[[^\]]*\])/.exec(text);
  const ch = /characterRef ("[^"]*")/.exec(text);
  let list: string[] = [];
  try { const v: unknown = refs === null ? [] : JSON.parse(refs[1]!); if (Array.isArray(v)) list = v.filter((x): x is string => typeof x === 'string'); } catch { /* none */ }
  let ref: string | null = null;
  try { if (ch !== null) { const v: unknown = JSON.parse(ch[1]!); if (typeof v === 'string') ref = v; } } catch { /* none */ }
  return { refs: list, characterRef: ref };
}
