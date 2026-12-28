// The settings form of a plugin, pure: a plugin's contributed schema becomes a list of fields the host page draws, or `none`, or
// `undrawable` with the keyword that stopped it. The schema and every value in it come from a plugin (untrusted): the form reads only what it
// knows, bounds every text, and never builds an object from a plugin-chosen key. `fieldErrors` is the same rule set as the messages the page
// shows; the host checks the values again against the schema (Ajv) when it saves.
import type { FormField } from '../shared/hostui';
import { MAX_PATTERN, MAX_STRING_VALUE, MAX_MULTILINE_VALUE } from './formrules.gen';

// The rules the page also runs (messages, ranges) are shared/formrules.ts, copied into both trees (scripts/sync-shared.mjs).
export { fieldErrors, MAX_STRING_VALUE, MAX_MULTILINE_VALUE, rangeText, textCap } from './formrules.gen';

export type FormShape = { kind: 'form'; fields: FormField[] } | { kind: 'none' } | { kind: 'undrawable'; reason: string };

export const MAX_FIELDS = 32;
export const MAX_ENUM = 16;
export const MAX_UNIT = 12;
const MAX_LABEL = 60, MAX_REASON = 160, RADIOS_UP_TO = 4;
/** The cap of a field's help text, in code points. */
export const MAX_HELP = 300;
const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);
const ROOT_KEYS = new Set(['type', 'properties', 'required', 'additionalProperties', 'title', 'description', '$schema', '$comment', '$defs']);
const PROP_KEYS = new Set(['type', 'title', 'description', 'default', 'enum', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'x-unit', 'x-enumLabels', 'x-preview', 'x-multiline', '$comment', 'examples']);
const TYPES = new Set(['string', 'number', 'integer', 'boolean']);

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const cut = (s: string, max: number): string => { const cps = Array.from(s); return cps.length <= max ? s : cps.slice(0, max - 1).join('') + '…'; };
// C0/C1 controls, line/paragraph separators, the bidi marks and overrides (U+061C too) and the zero-width and soft-hyphen characters go; a zero-width joiner inside an emoji sequence stays.
const cleanText = (s: string): string => s.replace(/[\p{Cc}\p{Zl}\p{Zp}\u00ad\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/gu, ' ').trim();
const text = (v: unknown, max: number): string | undefined => (typeof v === 'string' && cleanText(v) !== '' ? cut(cleanText(v), max) : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const hasOwn = (o: object, k: string): boolean => Object.hasOwn(o, k);

class Undrawable extends Error {}
const no = (what: string): never => { throw new Undrawable(cut(cleanText(what), MAX_REASON)); };
const kw = (w: string, n: number): string => cut(cleanText(w), n);

function field(key: string, p: unknown, required: boolean, values: Record<string, unknown>): FormField {
  const k = kw(key, 40);
  if (!isMap(p)) return no(`property "${k}" is not a schema`);
  const type = p.type;
  if (typeof type !== 'string') for (const w of Object.keys(p)) if (!PROP_KEYS.has(w)) no(`property "${k}" uses "${kw(w, 30)}"`); // `$ref`, `oneOf`: named before the missing type
  if (typeof type !== 'string' || !TYPES.has(type)) return no(typeof type === 'string' ? `property "${k}" has type "${kw(type, 20)}"` : `property "${k}" has no simple type`);
  for (const w of Object.keys(p)) if (!PROP_KEYS.has(w)) no(`property "${k}" uses "${kw(w, 30)}"`);
  const f: FormField = { key, widget: 'text', label: text(p.title, MAX_LABEL) ?? (cut(cleanText(key), MAX_LABEL) || '?'), value: undefined, required };
  const help = text(p.description, MAX_HELP);
  if (help !== undefined) f.help = help;
  let enumValues: string[] | undefined;
  if (hasOwn(p, 'enum')) {
    if (type !== 'string' || !Array.isArray(p.enum) || p.enum.length === 0 || p.enum.length > MAX_ENUM || p.enum.some(v => typeof v !== 'string')) no(`property "${k}" has an enum that is not 1 to ${MAX_ENUM} strings`);
    enumValues = p.enum as string[];
  }
  if (hasOwn(p, 'x-enumLabels')) {
    const l = p['x-enumLabels'];
    if (!enumValues || !Array.isArray(l) || l.length !== enumValues.length || l.some(x => text(x, MAX_LABEL) === undefined)) no(`property "${k}" has x-enumLabels that do not match its enum`);
  }
  if (hasOwn(p, 'x-preview')) {
    if (p['x-preview'] !== true || !enumValues) no(`property "${k}" has x-preview on something that is not an enum`);
    f.preview = true;
  }
  if (hasOwn(p, 'x-unit')) {
    const u = p['x-unit'];
    if (typeof u !== 'string' || text(u, MAX_UNIT + 1) === undefined || Array.from(u).length > MAX_UNIT) no(`property "${k}" has an x-unit of more than ${MAX_UNIT} characters`);
    if (type === 'number' || type === 'integer') f.unit = (u as string).trim();
  }
  if (hasOwn(p, 'x-multiline')) {
    if (p['x-multiline'] !== true || type !== 'string' || enumValues) no(`property "${k}" has x-multiline on something that is not a plain string`);
    f.multiline = true;
  }
  if (enumValues) {
    const labels = Array.isArray(p['x-enumLabels']) ? (p['x-enumLabels'] as unknown[]).map(x => text(x, MAX_LABEL)!) : undefined;
    f.options = enumValues.map((v, i) => ({ value: v, label: labels?.[i] ?? cut(cleanText(v) || v, MAX_LABEL) }));
    f.widget = enumValues.length <= RADIOS_UP_TO && f.preview !== true ? 'radios' : 'select'; // Play sits beside a select
  } else if (type === 'boolean') f.widget = 'toggle';
  else if (type === 'string') f.widget = 'text';
  else { f.widget = 'number'; if (type === 'integer') f.integer = true; }
  const lo = num(p.minimum), hi = num(p.maximum);
  if (f.widget === 'number') { if (lo !== undefined) f.min = lo; if (hi !== undefined) f.max = hi; }
  if (f.widget === 'text') {
    const a = num(p.minLength), b = num(p.maxLength);
    if (a !== undefined) f.minLength = a;
    if (b !== undefined) f.maxLength = b;
    if (f.multiline && b === undefined) f.maxLength = MAX_MULTILINE_VALUE;
    if (a !== undefined && a >= 1) f.required = true; // there is no unset value: a text that may not be empty is required
    if (typeof p.pattern === 'string' && p.pattern.length <= MAX_PATTERN) f.pattern = p.pattern;
  }
  if (hasOwn(p, 'default')) {
    const d = p.default;
    f.default = d;
    f.defaultText = `Default: ${defaultText(f, d)}`;
  }
  f.value = hasOwn(values, key) ? values[key] : f.default;
  return f;
}

function defaultText(f: FormField, d: unknown): string {
  if (typeof d === 'boolean') return d ? 'on' : 'off';
  if (f.options) return f.options.find(o => o.value === d)?.label ?? cut(String(d), MAX_LABEL);
  const s = cut(cleanText(String(d)), MAX_LABEL);
  return f.unit ? `${s} ${f.unit}` : s;
}

/** The form for a contributed schema with the current values. `none` when the plugin has no settings to show. */
export function formFor(schema: object | undefined, values: Record<string, unknown>): FormShape {
  if (schema === undefined) return { kind: 'none' };
  try {
    if (!isMap(schema)) return no('the schema is not an object');
    for (const w of Object.keys(schema)) if (!ROOT_KEYS.has(w)) no(`the schema uses "${kw(w, 30)}"`);
    if (schema.type !== 'object') return no('the schema is not an object schema');
    if (!isMap(schema.properties)) return no('the schema has no properties');
    const keys = Object.keys(schema.properties);
    if (keys.length === 0) return { kind: 'none' };
    if (keys.length > MAX_FIELDS) return no(`the schema has more than ${MAX_FIELDS} properties`);
    const req = Array.isArray(schema.required) ? schema.required.filter((x): x is string => typeof x === 'string') : [];
    const fields = keys.map(key => {
      if (RESERVED.has(key)) no(`the property name "${key}" is reserved`);
      return field(key, schema.properties instanceof Object ? (schema.properties as Record<string, unknown>)[key] : undefined, req.includes(key), values);
    });
    return { kind: 'form', fields };
  } catch (e) {
    if (e instanceof Undrawable) return { kind: 'undrawable', reason: e.message };
    throw e;
  }
}
