// The args checker: tool-call args are checked here against the tool's own schema, because the manifest schema stays generic.
// It knows only the subset the pack uses; any other keyword in a schema throws, so a pack cannot lean on a check that does not exist.
// Returns null when the args fit, else the path of the first error ('' for the root, 'a.b' for a property, 'a[1]' for an item).

export interface ArgSchema {
  type: 'object' | 'string' | 'number' | 'integer' | 'boolean' | 'array';
  properties?: Record<string, ArgSchema>;
  required?: string[];
  additionalProperties?: false;
  enum?: Array<string | number>;
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  maxItems?: number;
  items?: ArgSchema;
  description?: string;
}

const KEYWORDS = new Set(['type', 'properties', 'required', 'additionalProperties', 'enum', 'minimum', 'maximum', 'maxLength', 'maxItems', 'items', 'description']);

const TYPES = new Set(['object', 'string', 'number', 'integer', 'boolean', 'array']);

/** Walks the whole schema tree once and throws on a keyword outside the subset, an unknown or missing type, or additionalProperties other than false. */
export function assertSchema(s: ArgSchema, at = ''): void {
  for (const k of Object.keys(s)) if (!KEYWORDS.has(k)) throw new Error(`args schema keyword not supported: ${k}${at ? ` at ${at}` : ''}`);
  if (typeof s.type !== 'string' || !TYPES.has(s.type)) throw new Error(`args schema type not supported: ${String(s.type)}${at ? ` at ${at}` : ''}`);
  if ('additionalProperties' in s && s.additionalProperties !== false) throw new Error(`args schema additionalProperties must be false${at ? ` at ${at}` : ''}`);
  for (const [k, v] of Object.entries(s.properties ?? {})) assertSchema(v, at === '' ? k : `${at}.${k}`);
  if (s.items) assertSchema(s.items, `${at}[]`);
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const join = (at: string, key: string): string => (at === '' ? key : `${at}.${key}`);
const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

function check(s: ArgSchema, v: unknown, at: string): string | null {
  for (const k of Object.keys(s)) if (!KEYWORDS.has(k)) throw new Error(`args schema keyword not supported: ${k}`);
  if (typeof s.type !== 'string' || !TYPES.has(s.type)) throw new Error(`args schema type not supported: ${String(s.type)}`);
  if (s.type === 'object') {
    if (!isObject(v)) return at;
    const props = s.properties ?? {};
    for (const r of s.required ?? []) if (!own(v, r)) return join(at, r);
    for (const k of Object.keys(v)) {
      if (!own(props, k)) { if (s.additionalProperties === false) return join(at, k); continue; }
    }
    for (const k of Object.keys(props)) {
      if (!own(v, k)) continue;
      const e = check(props[k]!, v[k], join(at, k));
      if (e !== null) return e;
    }
    return null;
  }
  if (s.type === 'array') {
    if (!Array.isArray(v)) return at;
    if (s.maxItems !== undefined && v.length > s.maxItems) return at;
    if (s.items) for (let i = 0; i < v.length; i++) { const e = check(s.items, v[i], `${at}[${i}]`); if (e !== null) return e; }
    return null;
  }
  if (s.type === 'string') {
    if (typeof v !== 'string') return at;
    if (s.maxLength !== undefined && v.length > s.maxLength) return at;
  } else if (s.type === 'boolean') {
    if (typeof v !== 'boolean') return at;
  } else {
    if (typeof v !== 'number' || !Number.isFinite(v)) return at;
    if (s.type === 'integer' && !Number.isInteger(v)) return at;
    if (s.minimum !== undefined && v < s.minimum) return at;
    if (s.maximum !== undefined && v > s.maximum) return at;
  }
  if (s.enum && !s.enum.includes(v as string | number)) return at;
  return null;
}

export function checkArgs(schema: ArgSchema, args: unknown): string | null {
  return check(schema, args, '');
}
