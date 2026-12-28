// Layout export and import. The imported file is untrusted (hand-edited, foreign, hostile or huge): everything is validated
// first, the result is all or nothing, and nothing in here logs or throws a character name (only counts leave).
// This runs in a sandboxed renderer: no Buffer, process or Node modules (test/nonode.test.ts guards that).
import type { CharKey, Profile, Rect } from './types.js';
import { LIMITS } from './limits.js';
import { isCharKey, isOverlayKey, isProfileId } from './ids.js';
import { migrateProfile, newProfileId } from './profile.js';
import { K, parseLayoutKey } from './storekeys.js';

export const FORMAT = 'eve-cyno.multiclient.layout';
export const VERSION = 1;
export const MAX_DOC_BYTES = 1024 * 1024;

const RECT_SIZE_MAX = 8192;
const RECT_POS_MAX = 100000;
// The smallest possible compact rect entry in a layout ("<key>":{"x":0,"y":0,"width":1,"height":1},): a document of
// MAX_DOC_BYTES cannot hold more rects than this, so the importer's total cap never cuts a document that fits.
const RECT_MIN_BYTES = JSON.stringify({ ['0'.repeat(32)]: { x: 0, y: 0, width: 1, height: 1 } }).length;
const MAX_RECTS_TOTAL = Math.floor(MAX_DOC_BYTES / RECT_MIN_BYTES);
const BAD_TEXT_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u; // control, bidi, zero-width, other format characters, lone surrogates
const FONT_MAX = 64; // profile.ts STR_MAX
const PROFILE_PARTS = ['v', 'id', 'name', 'accent', 'size', 'sizes', 'label', 'highlight', 'hide', 'opacity', 'locked', 'zoomAnchor', 'layoutMode', 'groups', 'bindings'] as const;

type Rec = Record<string, unknown>;
type Layouts = Record<string, Record<string, Rect>>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const own = (o: Rec, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);
const nul = (): Rec => Object.create(null) as Rec;

/** UTF-8 byte length of a string, without Buffer; stops counting past `max` (returns max + 1). A lone surrogate counts 3 bytes. */
function utf8Bytes(s: string, max: number): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && s.charCodeAt(i + 1) >= 0xdc00 && s.charCodeAt(i + 1) <= 0xdfff) { n += 4; i++; }
    else n += 3;
    if (n > max) return max + 1;
  }
  return n;
}

/** Display text without control, bidi, zero-width or lone-surrogate characters, at most `maxUnits` UTF-16 units, never cutting a pair. */
export function cleanText(s: string, maxUnits: number): string {
  let out = '';
  for (const ch of s) {
    if (BAD_TEXT_CHARS.test(ch)) continue;
    if (out.length + ch.length > maxUnits) break;
    out += ch;
  }
  return out;
}

function goodName(v: unknown): v is string {
  return typeof v === 'string' && v.length >= 1 && v.length <= LIMITS.nameChars && !BAD_TEXT_CHARS.test(v);
}

function cleanRect(v: unknown): Rect | null {
  if (!isRec(v)) return null;
  const x = own(v, 'x'), y = own(v, 'y'), w = own(v, 'width'), h = own(v, 'height');
  if (typeof x !== 'number' || typeof y !== 'number' || typeof w !== 'number' || typeof h !== 'number') return null;
  if (![x, y, w, h].every(Number.isFinite)) return null;
  if (w < 1 || h < 1 || w > RECT_SIZE_MAX || h > RECT_SIZE_MAX || Math.abs(x) > RECT_POS_MAX || Math.abs(y) > RECT_POS_MAX) return null;
  return { x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) };
}

/** A migrated profile with its display strings (name, group names, label font) cleaned. Mutates the fresh object migrateProfile built. */
function sanitize(p: Profile): Profile {
  p.name = cleanText(p.name, LIMITS.nameChars);
  p.label.font = cleanText(p.label.font, FONT_MAX);
  for (const g of p.groups) g.name = cleanText(g.name, LIMITS.nameChars);
  for (const e of p.linked ?? []) e.name = cleanText(e.name, LIMITS.nameChars);
  for (const r of p.regions ?? []) r.name = cleanText(r.name, LIMITS.nameChars);
  return p;
}

function profileKeys(p: Profile, into: Set<string>): void {
  for (const k of Object.keys(p.sizes)) into.add(k);
  for (const k of Object.keys(p.highlight.perChar)) into.add(k);
  for (const k of p.hide.chars) into.add(k);
  for (const g of p.groups) for (const k of g.members) into.add(k);
  for (const e of p.linked ?? []) for (const k of e.order) into.add(k);
  for (const k of Object.keys(p.bindings.activate)) into.add(k);
  for (const k of Object.keys(p.zoomAnchors ?? {})) into.add(k);
  for (const k of Object.keys(p.placeholder?.chars ?? {})) into.add(k);
  for (const k of Object.keys(p.regionOf ?? {})) into.add(k);
}

type Entry = { profile: Profile; layouts: [string, Record<string, Rect>][] };

function serialize(entries: Entry[], names: Record<CharKey, string>, pretty: boolean): { text: string; rects: number } {
  const used = new Set<string>();
  const layouts: Layouts = {};
  let rects = 0;
  for (const e of entries) {
    profileKeys(e.profile, used);
    for (const [key, r] of e.layouts) {
      layouts[key] = r;
      rects += Object.keys(r).length;
      const scope = parseLayoutKey(key)?.scope;
      if (scope && scope !== 'flat') used.add(scope);
      for (const k of Object.keys(r)) used.add(k);
    }
  }
  const outNames: Record<string, string> = {};
  for (const [k, n] of Object.entries(names)) if (used.has(k) && isCharKey(k) && goodName(n)) outNames[k] = n;
  const doc = { format: FORMAT, version: VERSION, profiles: entries.map((e) => e.profile), layouts, names: outNames };
  return { text: JSON.stringify(doc, null, pretty ? 2 : undefined), rects };
}

/**
 * The export document plus what had to be left out. `text` always imports back without loss: it is pretty-printed when that
 * fits MAX_DOC_BYTES, compact otherwise; if even that does not fit (or has more rects than the importer takes) whole per-active
 * layouts of the last profiles go first, then whole profiles from the end, never half a profile (`omitted.profiles`, `omitted.layouts`).
 * A profile keeps its flat layout and at most LIMITS.overlays per-character layouts, as the Store and the importer do; the rest is `omitted.capped`.
 */
export function exportDocWithReport(p: { profiles: Profile[]; layouts: Record<string, Record<string, Rect>>; names: Record<CharKey, string> }): { text: string; omitted: { profiles: number; layouts: number; capped: number } } {
  const omitted = { profiles: 0, layouts: 0, capped: 0 };
  const entries: Entry[] = [];
  const seen = new Set<string>();
  for (const raw of p.profiles) {
    const r = migrateProfile(raw);
    if (!r.ok || seen.has(r.profile.id) || entries.length >= LIMITS.profiles) { omitted.profiles++; continue; }
    seen.add(r.profile.id);
    entries.push({ profile: sanitize(r.profile), layouts: [] });
  }
  for (const [key, rects] of Object.entries(p.layouts)) {
    const parsed = parseLayoutKey(key);
    const e = parsed ? entries.find((x) => x.profile.id === parsed.profileId) : undefined;
    if (!e || !isRec(rects)) continue;
    const out: Record<string, Rect> = {};
    let n = 0;
    for (const [k, r] of Object.entries(rects)) {
      const c = isOverlayKey(k) && n < LIMITS.overlays ? cleanRect(r) : null;
      if (c) { out[k] = c; n++; }
    }
    if (n > 0) e.layouts.push([key, out]);
  }
  for (const e of entries) {
    let chars = 0;
    e.layouts = e.layouts.filter(([k]) => {
      if (parseLayoutKey(k)?.scope === 'flat') return true;
      if (chars < LIMITS.overlays) { chars++; return true; }
      omitted.capped++;
      return false;
    });
  }
  const attempt = (): string | null => {
    for (const pretty of [true, false]) {
      const s = serialize(entries, p.names, pretty);
      if (s.rects <= MAX_RECTS_TOTAL && utf8Bytes(s.text, MAX_DOC_BYTES) <= MAX_DOC_BYTES) return s.text;
    }
    return null;
  };
  let text = attempt();
  for (let i = entries.length - 1; text === null && i >= 0; i--) {
    const keep = entries[i].layouts.filter(([k]) => parseLayoutKey(k)?.scope === 'flat');
    const cut = entries[i].layouts.length - keep.length;
    if (cut === 0) continue;
    entries[i].layouts = keep;
    omitted.layouts += cut;
    text = attempt();
  }
  while (text === null && entries.length > 0) {
    const gone = entries.pop() as Entry;
    omitted.profiles++;
    omitted.layouts += gone.layouts.length;
    text = attempt();
  }
  return { text: text ?? serialize([], {}, false).text, omitted };
}

export function exportDoc(p: { profiles: Profile[]; layouts: Record<string, Record<string, Rect>>; names: Record<CharKey, string> }): string {
  return exportDocWithReport(p).text;
}

/** The file's profile object, if it carries every top-level part of a Profile with the right basic type and a usable id. */
function fullProfile(raw: unknown): Rec | null {
  if (!isRec(raw)) return null;
  for (const part of PROFILE_PARTS) if (!Object.hasOwn(raw, part)) return null;
  const t = (k: string): unknown => raw[k];
  const ok = t('v') === 1 && isProfileId(t('id')) && typeof t('name') === 'string' && typeof t('accent') === 'string'
    && isRec(t('size')) && isRec(t('sizes')) && isRec(t('label')) && isRec(t('highlight')) && isRec(t('hide'))
    && typeof t('opacity') === 'number' && typeof t('locked') === 'boolean' && typeof t('zoomAnchor') === 'string' && typeof t('layoutMode') === 'string'
    && Array.isArray(t('groups')) && isRec(t('bindings'));
  return ok ? raw : null;
}

function uniqueName(base: string, taken: Set<string>): string {
  const clean = cleanText(base, LIMITS.nameChars).trim() || 'Imported';
  let name = clean;
  for (let i = 2; taken.has(name.toLowerCase()); i++) {
    const suffix = ` (${i})`;
    name = cleanText(clean, LIMITS.nameChars - suffix.length).trimEnd() + suffix;
  }
  taken.add(name.toLowerCase());
  return name;
}

/**
 * Import. Key rule: a file key that is itself a local character stays as it is; a file key that is not local but whose
 * name (names[key]) matches a local character name is rewritten to that character. When two keys of one container end
 * up on the same local key, the exact local key wins over a name-based rewrite whatever the file order; among name-based
 * rewrites the first in file order wins; the others are dropped and counted.
 */
export function importDoc(
  text: string,
  ctx: { takenProfileIds: string[]; takenProfileNames: string[]; localNames: Record<CharKey, string>; hostGroups?: readonly { id: string; name: string }[] | null },
): { ok: true; profiles: Profile[]; layouts: Record<string, Record<string, Rect>>; remapped: number; dropped: number; linkedDropped: number }
  | { ok: false; error: 'too_large' | 'not_json' | 'wrong_format' | 'newer_version' | 'empty' } {
  if (typeof text !== 'string') return { ok: false, error: 'not_json' };
  if (utf8Bytes(text, MAX_DOC_BYTES) > MAX_DOC_BYTES) return { ok: false, error: 'too_large' };
  let doc: unknown;
  try { doc = JSON.parse(text); } catch { return { ok: false, error: 'not_json' }; } // includes RangeError on absurd nesting
  if (!isRec(doc) || own(doc, 'format') !== FORMAT) return { ok: false, error: 'wrong_format' };
  const version = own(doc, 'version');
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) return { ok: false, error: 'wrong_format' };
  if (version > VERSION) return { ok: false, error: 'newer_version' };
  const rawProfiles = own(doc, 'profiles');
  const rawLayouts = own(doc, 'layouts');
  const rawNames = own(doc, 'names');
  if (!Array.isArray(rawProfiles) || !isRec(rawLayouts) || !isRec(rawNames)) return { ok: false, error: 'wrong_format' };

  let dropped = 0;
  let linkedDropped = 0; // linked entries (hotkeys and order of host groups) that did not come in; its own count, the result line says it apart

  // File names: charKey -> character name, only well formed pairs.
  const fileNames = nul();
  for (const [k, n] of Object.entries(rawNames)) {
    if (isCharKey(k) && goodName(n)) fileNames[k] = n; else dropped++;
  }
  // Local names reversed: name -> local key (first wins).
  const byName = nul();
  for (const [k, n] of Object.entries(ctx.localNames)) if (isCharKey(k) && typeof n === 'string' && !Object.hasOwn(byName, n)) byName[n] = k;

  /** Where a file key points: itself, or a local key found by name. */
  type Hit = { local: string; byName: boolean };
  const memo = new Map<string, Hit>();
  const used = new Set<string>(); // file keys whose name-based rewrite was actually used
  const resolve = (k: unknown, allow: (s: string) => boolean): Hit | null => {
    if (typeof k !== 'string') return null;
    if (!isCharKey(k)) return allow(k) ? { local: k, byName: false } : null; // 'login', 'login:N'
    let hit = memo.get(k);
    if (hit === undefined) {
      hit = { local: k, byName: false };
      if (!Object.hasOwn(ctx.localNames, k) && Object.hasOwn(fileNames, k)) {
        const local = byName[fileNames[k] as string];
        if (typeof local === 'string') hit = { local, byName: true };
      }
      memo.set(k, hit);
    }
    return allow(hit.local) ? hit : null;
  };
  /** One container's keys -> local keys (null = invalid or lost a collision). Exact keys claim first, then name-based rewrites in file order. */
  const mapContainer = (keys: readonly unknown[], allow: (s: string) => boolean): (string | null)[] => {
    const hits = keys.map((k) => resolve(k, allow));
    const res: (string | null)[] = keys.map(() => null);
    const claimed = new Set<string>();
    for (const wantName of [false, true]) {
      hits.forEach((h, i) => {
        if (h === null || h.byName !== wantName || claimed.has(h.local)) return;
        claimed.add(h.local);
        res[i] = h.local;
        if (wantName) used.add(keys[i] as string);
      });
    }
    return res;
  };
  const charOnly = (s: string): boolean => isCharKey(s);
  const sizeKey = (s: string): boolean => isCharKey(s) || s === 'login';

  const takenIds = ctx.takenProfileIds.slice();
  const takenNames = new Set(ctx.takenProfileNames.map((n) => n.toLowerCase()));
  const room = Math.max(0, LIMITS.profiles - ctx.takenProfileIds.length); // existing + imported <= LIMITS.profiles
  const idMap = new Map<string, string>(); // file profile id -> new id
  const profiles: Profile[] = [];

  for (const entry of rawProfiles) {
    const full = fullProfile(entry);
    if (full === null || profiles.length >= room || idMap.has(full['id'] as string)) { dropped++; continue; }
    const copy = nul();
    for (const part of PROFILE_PARTS) copy[part] = full[part];
    if (Object.hasOwn(full, 'look')) copy['look'] = full['look']; // added later: never required, migrateProfile validates it
    if (Object.hasOwn(full, 'zoomAnchors')) copy['zoomAnchors'] = full['zoomAnchors']; // same: optional, validated by migrateProfile
    if (Object.hasOwn(full, 'placeholder')) copy['placeholder'] = full['placeholder'];
    if (Object.hasOwn(full, 'regions')) copy['regions'] = full['regions']; // same: optional, validated by migrateProfile
    if (Object.hasOwn(full, 'regionOf')) copy['regionOf'] = full['regionOf'];
    // `other` is not copied: an imported profile keeps its other-program layouts but the previews stay OFF until the user turns them on (previews never start by themselves).
    if (Object.hasOwn(full, 'hotkeyTrigger')) copy['hotkeyTrigger'] = full['hotkeyTrigger']; // optional, validated by migrateProfile
    const linkedIn = Array.isArray(full['linked']) ? full['linked'].length : 0;

    const rewriteRecord = (src: unknown, allow: (s: string) => boolean): unknown => {
      if (!isRec(src)) return src;
      const entries = Object.entries(src);
      const to = mapContainer(entries.map(([k]) => k), allow);
      const out = nul();
      entries.forEach(([, v], i) => { const m = to[i]; if (m === null) dropped++; else out[m] = v; });
      return out;
    };
    const rewriteList = (src: unknown, cap: number): unknown => {
      if (!Array.isArray(src)) return src;
      const to = mapContainer(src, charOnly);
      const out: string[] = [];
      for (const m of to) {
        if (m === null || out.length >= cap) dropped++; else out.push(m);
      }
      return out;
    };
    const sub = (v: unknown): Rec => { const o = nul(); if (isRec(v)) for (const [k, x] of Object.entries(v)) o[k] = x; return o; };

    copy['sizes'] = rewriteRecord(copy['sizes'], sizeKey);
    const hl = sub(copy['highlight']); hl['perChar'] = rewriteRecord(own(hl, 'perChar'), charOnly); copy['highlight'] = hl;
    const hd = sub(copy['hide']); hd['chars'] = rewriteList(own(hd, 'chars'), LIMITS.overlays); copy['hide'] = hd;
    if (Object.hasOwn(copy, 'zoomAnchors')) copy['zoomAnchors'] = rewriteRecord(copy['zoomAnchors'], charOnly);
    if (isRec(copy['placeholder'])) { const ph = sub(copy['placeholder']); ph['chars'] = rewriteRecord(own(ph, 'chars'), charOnly); copy['placeholder'] = ph; }
    if (Object.hasOwn(copy, 'regionOf')) copy['regionOf'] = rewriteRecord(copy['regionOf'], isOverlayKey); // the dock follows the character by name, like the other per-character maps
    const bd = sub(copy['bindings']); bd['activate'] = rewriteRecord(own(bd, 'activate'), charOnly); copy['bindings'] = bd;
    copy['groups'] = (copy['groups'] as unknown[]).map((g) => {
      if (!isRec(g)) return g;
      const gs = sub(g);
      gs['members'] = rewriteList(own(gs, 'members'), LIMITS.members);
      return gs;
    });

    // Linked entries: kept only when this install's last host answer has a group with the same id and the same name; the order keys go
    // through the same name rewrite as group members. Anything else, and every entry while there is no host answer, is dropped and counted.
    if (Array.isArray(full['linked'])) {
      const mine = ctx.hostGroups ?? [];
      const kept = full['linked'].filter((e): e is Rec => isRec(e) && typeof own(e, 'host') === 'string' && typeof own(e, 'name') === 'string' && mine.some((g) => g.id === own(e, 'host') && cleanText(g.name, LIMITS.nameChars) === own(e, 'name')));
      copy['linked'] = kept.map((e) => { const es = sub(e); es['order'] = rewriteList(own(es, 'order'), LIMITS.members); return es; });
    }

    const fileId = full['id'] as string;
    const newId = newProfileId(takenIds);
    copy['id'] = newId;
    const r = migrateProfile(copy);
    if (!r.ok) { dropped++; continue; }
    const prof = sanitize(r.profile);
    linkedDropped += linkedIn - (prof.linked?.length ?? 0);
    prof.name = uniqueName(prof.name, takenNames);
    takenIds.push(newId);
    idMap.set(fileId, newId);
    profiles.push(prof);
  }
  if (profiles.length === 0) return { ok: false, error: 'empty' };

  // Layouts: only for surviving profiles, keys rewritten to the new profile id and the local scope key. A layout reserves its
  // target only once it holds at least one valid rect; exact scopes are settled before name-based ones. A profile takes its flat layout
  // and at most LIMITS.overlays per-character layouts (what the Store keeps): the rest is dropped and counted.
  type Cand = { newId: string; hit: Hit; fileScope: string; rects: Rec };
  const cands: Cand[] = [];
  for (const [key, rects] of Object.entries(rawLayouts)) {
    const parsed = parseLayoutKey(key);
    const newId = parsed ? idMap.get(parsed.profileId) : undefined;
    const hit = parsed ? (parsed.scope === 'flat' ? { local: 'flat', byName: false } : resolve(parsed.scope, charOnly)) : null;
    if (!parsed || newId === undefined || hit === null || !isRec(rects)) { dropped++; continue; }
    cands.push({ newId, hit, fileScope: parsed.scope, rects });
  }
  const layouts: Layouts = {};
  const perChar = new Map<string, number>(); // new profile id -> per-character layouts taken
  let rectTotal = 0;
  for (const wantName of [false, true]) {
    for (const c of cands) {
      if (c.hit.byName !== wantName) continue;
      const target = K.layout(c.newId, c.hit.local as 'flat' | CharKey);
      if (Object.hasOwn(layouts, target)) { dropped++; continue; }
      const flat = c.hit.local === 'flat';
      if (!flat && (perChar.get(c.newId) ?? 0) >= LIMITS.overlays) { dropped++; continue; }
      const entries = Object.entries(c.rects);
      const to = mapContainer(entries.map(([k]) => k), isOverlayKey);
      const out = nul() as Record<string, Rect>;
      let n = 0;
      entries.forEach(([, v], i) => {
        const m = to[i];
        const rect = m === null ? null : cleanRect(v);
        if (m === null || rect === null || n >= LIMITS.overlays || rectTotal >= MAX_RECTS_TOTAL) { dropped++; return; }
        out[m] = rect; n++; rectTotal++;
      });
      if (n === 0) { dropped++; continue; }
      if (wantName) used.add(c.fileScope);
      if (!flat) perChar.set(c.newId, (perChar.get(c.newId) ?? 0) + 1);
      layouts[target] = Object.fromEntries(Object.entries(out));
    }
  }
  return { ok: true, profiles, layouts, remapped: used.size, dropped, linkedDropped };
}
