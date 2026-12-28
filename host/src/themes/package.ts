// Theme package format v1: strict parsing of an untrusted `theme.json`. Pure (no Electron, no files). The size is checked
// before parsing, the shape by JSON Schema (additionalProperties false everywhere), the rest (ids, names, fonts, accents) by
// code. Every refusal is `bad_params` with a message of the form `theme.json: <path>: <problem>` of at most 200 characters;
// the two exceptions are "unsupported theme.json schema N" and "theme.json: not valid JSON". A refusal never echoes a value
// from the package except a key name (cut and cleaned).
import type { ErrorObject, ValidateFunction } from 'ajv/dist/2020';
import schema from '../schemas/theme-package.v1.json';
import { coded } from '../errors';
import { HOST_ID_PREFIX, SEMVER, displayProblem, isPluginId, newPluginAjv } from '../manifest';
import { checkValues } from './contrast';
import { ALPHA_KEYS, CYNO, FONT_NAMES, ROLE_FALLBACKS, ROLE_KEYS } from './roles';
import type { FontKey, FontRole, RoleKey, ThemeValues } from './roles';

export const MAX_THEME_JSON_BYTES = 262_144;
export const MAX_LICENSE_BYTES = 65_536;
export const MAX_THEMES = 8;
export const MAX_VARIANTS = 16;
export const MAX_PACKAGES = 16;
export const THEME_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
export const VARIANT_ID_RE = /^[a-z][a-z0-9-]{0,23}$/;
/** Names every object inherits; refused as theme and variant ids so no lookup keyed by an id can meet an inherited member. */
const RESERVED_IDS: ReadonlySet<string> = new Set(['constructor', 'prototype', '__proto__']);
export const isThemeId = (s: string): boolean => THEME_ID_RE.test(s) && !RESERVED_IDS.has(s);
/** A package id follows the plugin id rule, without the host's reserved prefix. */
export const isPackageId = (s: string): boolean => isPluginId(s) && !s.startsWith(HOST_ID_PREFIX);

export interface ThemeDecl {
  id: string;
  name: string;
  scheme: 'dark' | 'light';
  fonts: Partial<Record<FontRole, FontKey>>;
  radius: Partial<ThemeValues['radius']>;
  roles: Partial<Record<RoleKey, string>>;
  glow?: number;
  /** Variants keep their declared order. */
  accents: { default: string; variants: { id: string; roles: Partial<Record<RoleKey, string>>; glow?: number }[] } | null;
}
export interface ThemePackage {
  id: string;
  name: string;
  author: string;
  version: string;
  license: string | null;
  themes: ThemeDecl[];
}

const MAX_MESSAGE = 200;
const bad = (msg: string) => coded('bad_params', msg.length > MAX_MESSAGE ? msg.slice(0, MAX_MESSAGE - 1) + '…' : msg);
const refuse = (path: string, problem: string) => bad(`theme.json: ${path ? path + ': ' : ''}${problem}`);
/** A key from the package, safe to show: printable ASCII only, cut at 40. */
const shown = (k: string) => k.replace(/[^\x20-\x7e]/g, '?').slice(0, 40);

class ProtoKey extends Error {}

let validate: ValidateFunction | null = null;
const validator = (): ValidateFunction => (validate ??= newPluginAjv().compile(schema));

/** `/themes/0/roles/--c-fg` becomes `themes[0].roles.--c-fg`. */
function dotted(instancePath: string): string {
  return instancePath.split('/').slice(1).map(s => shown(s.replace(/~1/g, '/').replace(/~0/g, '~')))
    .reduce((acc, seg) => (/^\d+$/.test(seg) ? `${acc}[${seg}]` : acc ? `${acc}.${seg}` : seg), '');
}
function describe(e: ErrorObject): string {
  const where = dotted(e.instancePath);
  const join = (key: string) => (where ? `${where}.${shown(key)}` : shown(key));
  switch (e.keyword) {
    case 'additionalProperties': return refuse(join(String((e.params as { additionalProperty: string }).additionalProperty)), 'unknown key').message;
    case 'required': return refuse(join(String((e.params as { missingProperty: string }).missingProperty)), 'required').message;
    case 'pattern': {
      const key = where.slice(where.lastIndexOf('.') + 1);
      if (where.endsWith('.id') || where === 'id') return refuse(where, 'not a valid id').message;
      if (key === 'license') return refuse(where, 'not an SPDX-style licence id').message;
      return refuse(where, ALPHA_KEYS.has(key as RoleKey) ? 'must be #rrggbb or #rrggbbaa' : 'must be #rrggbb').message;
    }
    default: return refuse(where, e.message ?? 'invalid').message;
  }
}

function parseJson(bytes: Buffer): unknown {
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw bad('theme.json: not valid JSON'); }
  try {
    // A reviver sees every key, including an own `__proto__` that JSON.parse creates; refusing it keeps every later copy safe.
    return JSON.parse(text, (k, v: unknown) => { if (k === '__proto__') throw new ProtoKey(); return v; });
  } catch (e) {
    if (e instanceof ProtoKey) throw refuse('__proto__', 'keys are not allowed');
    throw bad('theme.json: not valid JSON');
  }
}

const display = (path: string, v: string, max: number): string => {
  const t = v.trim();
  const problem = displayProblem(t, max);
  if (problem) throw refuse(path, problem);
  return t;
};
const FONT_LIST = Object.keys(FONT_NAMES).join(', ');
const FONT_ROLES: readonly FontRole[] = ['display', 'body', 'mono'];
const RADII = ['base', 'sm', 'md', 'lg'] as const;

type RawRoles = Record<string, string | number>;
/** Colours (lower-cased) and the glow of one roles object; the schema already allowed only known keys and shapes. */
function readRoles(raw: RawRoles | undefined): { roles: Partial<Record<RoleKey, string>>; glow?: number } {
  const roles: Partial<Record<RoleKey, string>> = {};
  if (raw === undefined) return { roles };
  for (const k of ROLE_KEYS) {
    const v = raw[k];
    if (typeof v === 'string') roles[k] = v.toLowerCase();
  }
  const g = raw['--k-glow'];
  return typeof g === 'number' ? { roles, glow: g } : { roles };
}

export function parsePackage(bytes: Buffer): ThemePackage {
  if (bytes.length > MAX_THEME_JSON_BYTES) throw refuse('', `larger than ${MAX_THEME_JSON_BYTES} bytes`);
  const raw = parseJson(bytes);
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const s = (raw as { schema?: unknown }).schema;
    if (typeof s === 'number' && s !== 1) throw bad(`unsupported theme.json schema ${Number.isFinite(s) ? String(s).slice(0, 20) : '?'}`);
  }
  const v = validator();
  if (!v(raw)) throw bad(describe((v.errors ?? [])[0]));

  const m = raw as {
    id: string; name: string; author: string; version: string; license?: string;
    themes: { id: string; name: string; scheme: 'dark' | 'light'; fonts?: Partial<Record<FontRole, string>>; radius?: Partial<ThemeValues['radius']>; roles?: RawRoles;
      accents?: { default: string; variants: Record<string, RawRoles> } }[];
  };
  if (m.id.startsWith(HOST_ID_PREFIX)) throw refuse('id', `the prefix ${HOST_ID_PREFIX} is reserved for the host`);
  if (!isPackageId(m.id)) throw refuse('id', 'not a valid id (three or more dot-separated lowercase parts, at most 100 characters)');
  const name = display('name', m.name, 40);
  const author = display('author', m.author, 80);
  if (!SEMVER.test(m.version)) throw refuse('version', 'not a semver version');

  const seen = new Set<string>();
  const themes = m.themes.map((t, i): ThemeDecl => {
    const at = `themes[${i}]`;
    if (!isThemeId(t.id)) throw refuse(`${at}.id`, 'must be 1-32 characters: a lowercase letter, then lowercase letters, digits or -');
    if (seen.has(t.id)) throw refuse(`${at}.id`, 'duplicate theme id');
    seen.add(t.id);
    const themeName = display(`${at}.name`, t.name, 32);

    const fonts: Partial<Record<FontRole, FontKey>> = {};
    for (const role of FONT_ROLES) {
      const f = t.fonts?.[role];
      if (f === undefined) continue;
      if (!Object.hasOwn(FONT_NAMES, f)) throw refuse(`${at}.fonts.${role}`, `must be one of ${FONT_LIST}`);
      fonts[role] = FONT_NAMES[f];
    }
    const radius: Partial<ThemeValues['radius']> = {};
    for (const k of RADII) if (t.radius?.[k] !== undefined) radius[k] = t.radius[k];

    const { roles, glow } = readRoles(t.roles);
    let accents: ThemeDecl['accents'] = null;
    if (t.accents) {
      const entries = Object.entries(t.accents.variants);
      for (const [vid] of entries) {
        if (RESERVED_IDS.has(vid)) throw refuse(`${at}.accents.variants.${vid}`, 'this variant id is reserved');
        if (!VARIANT_ID_RE.test(vid)) throw refuse(`${at}.accents.variants.${shown(vid)}`, 'variant id must be 1-24 characters: a lowercase letter, then lowercase letters, digits or -');
      }
      if (!Object.hasOwn(t.accents.variants, t.accents.default)) throw refuse(`${at}.accents.default`, 'must name one of the variants');
      accents = {
        default: t.accents.default,
        variants: entries.map(([vid, vr]) => {
          const r = readRoles(vr);
          return r.glow === undefined ? { id: vid, roles: r.roles } : { id: vid, roles: r.roles, glow: r.glow };
        }),
      };
    }
    const decl: ThemeDecl = { id: t.id, name: themeName, scheme: t.scheme, fonts, radius, roles, accents };
    if (glow !== undefined) decl.glow = glow;
    return decl;
  });
  return { id: m.id, name, author, version: m.version, license: m.license ?? null, themes };
}

/** `cyno`, or `pkg:<package id>/<theme id>`: the only strings a stored or requested theme may be. */
export function isThemeKey(s: string): boolean {
  if (s === 'cyno') return true;
  const m = /^pkg:([^/]+)\/([^/]+)$/.exec(s);
  return m !== null && isPackageId(m[1]) && isThemeId(m[2]);
}

export interface Refusal { theme: string; variant?: string; reason: string }
export interface ResolvedVariant { id: string; name: string; values: ThemeValues; low: boolean }
export interface ResolvedTheme {
  /** `pkg:<package id>/<theme id>` */
  key: string;
  id: string;
  name: string;
  scheme: 'dark' | 'light';
  /** CYNO overlaid with the theme's roles. */
  values: ThemeValues;
  variants: ResolvedVariant[];
  defaultAccent: string | null;
  /** The union of the role keys the variants set, in role-table order (also those of dropped variants), plus each fallback role
   *  (ROLE_FALLBACKS) the theme leaves unset whose source role a variant sets. */
  touched: RoleKey[];
}
export interface ResolvedPackage {
  id: string; name: string; author: string; version: string; license: string | null;
  themes: ResolvedTheme[];
  refused: Refusal[];
}

/** `base` overlaid with `roles` and `glow`; a fresh object, `base` is untouched. */
function overlay(base: ThemeValues, roles: Partial<Record<RoleKey, string>>, glow: number | undefined): ThemeValues {
  return { ...base, roles: { ...base.roles, ...roles }, fonts: { ...base.fonts }, radius: { ...base.radius }, glow: glow ?? base.glow };
}

/** Sets, in place, each fallback role (roles.ts ROLE_FALLBACKS) that the theme and variant leave unset (per `isSet`) from its source role,
 *  when they set that one; with neither set, the role keeps Cyno's own value. */
function withFallbacks(values: ThemeValues, isSet: (k: RoleKey) => boolean): ThemeValues {
  for (const [k, from] of ROLE_FALLBACKS) if (!isSet(k) && isSet(from)) values.roles[k] = values.roles[from];
  return values;
}

/** Applies the contrast, accent and request-state checks to a parsed package: failing variants and themes are listed in `refused`. */
export function resolvePackage(p: ThemePackage): ResolvedPackage {
  const refused: Refusal[] = [];
  const themes: ResolvedTheme[] = [];
  for (const t of p.themes) {
    const themeSets = (k: RoleKey) => t.roles[k] !== undefined;
    const base = withFallbacks(overlay({ ...CYNO, scheme: t.scheme, fonts: { ...CYNO.fonts, ...t.fonts }, radius: { ...CYNO.radius, ...t.radius } }, t.roles, t.glow), themeSets);
    const touchedSet = new Set<RoleKey>();
    for (const v of t.accents?.variants ?? []) for (const k of Object.keys(v.roles) as RoleKey[]) touchedSet.add(k);
    // A fallback role the theme leaves unset follows its source role, so it moves with every variant that moves the source.
    for (const [k, from] of ROLE_FALLBACKS) if (!themeSets(k) && touchedSet.has(from)) touchedSet.add(k);
    const touched = ROLE_KEYS.filter(k => touchedSet.has(k));
    const theme: ResolvedTheme = {
      key: `pkg:${p.id}/${t.id}`, id: t.id, name: t.name, scheme: t.scheme, values: base, variants: [],
      defaultAccent: t.accents?.default ?? null, touched,
    };
    if (!t.accents) {
      const r = checkValues(base, true);
      if (r.fail) { refused.push({ theme: t.id, reason: r.fail }); continue; }
      themes.push(theme);
      continue;
    }
    // The base needs the hard checks and the request rule too: a theme whose base ice borrows a palette or status colour is refused.
    const baseFail = checkValues(base, false).fail;
    if (baseFail) { refused.push({ theme: t.id, reason: baseFail }); continue; }
    let themeFail: string | null = null;
    for (const v of t.accents.variants) {
      const values = withFallbacks(overlay(base, v.roles, v.glow), k => themeSets(k) || v.roles[k] !== undefined);
      const isDefault = v.id === t.accents.default;
      const r = checkValues(values, isDefault);
      if (r.fail) {
        if (isDefault) { themeFail = r.fail; break; }
        refused.push({ theme: t.id, variant: v.id, reason: r.fail });
        continue;
      }
      theme.variants.push({ id: v.id, name: v.id.charAt(0).toUpperCase() + v.id.slice(1), values, low: r.low });
    }
    if (themeFail) { for (let i = refused.length - 1; i >= 0; i--) if (refused[i].theme === t.id) refused.splice(i, 1); refused.push({ theme: t.id, reason: themeFail }); continue; }
    themes.push(theme);
  }
  return { id: p.id, name: p.name, author: p.author, version: p.version, license: p.license, themes, refused };
}
