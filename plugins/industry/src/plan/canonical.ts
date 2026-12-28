// Canonical JSON and the revision hash.
//
// One value has one text: object keys sorted by UTF-16 code unit (JavaScript's default sort), no whitespace, strings as JSON.stringify
// writes them, a bigint as its decimal digits (the engine client writes ISK the same way). An object property whose value is undefined
// is left out, as JSON.stringify does. Anything without one JSON text is a TypeError: a non-finite number, undefined, a function or a
// symbol where a value is due, a Map, Set, Date or any object that is not a plain object or array, and a cycle.

export function canonicalJson(v: unknown): string {
  return write(v, new Set());
}

function write(v: unknown, path: Set<object>): string {
  switch (typeof v) {
    case 'string': return JSON.stringify(v);
    case 'boolean': return v ? 'true' : 'false';
    case 'bigint': return v.toString();
    case 'number':
      if (!Number.isFinite(v)) throw new TypeError(`canonicalJson: ${v} has no JSON text`);
      return JSON.stringify(v);
    case 'object': break;
    default: throw new TypeError(`canonicalJson: a ${typeof v} has no JSON text`);
  }
  if (v === null) return 'null';
  if (path.has(v)) throw new TypeError('canonicalJson: the value has a cycle');
  path.add(v);
  try {
    if (Array.isArray(v)) return `[${v.map((x) => write(x, path)).join(',')}]`;
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) throw new TypeError(`canonicalJson: a ${proto?.constructor?.name ?? 'non-plain object'} has no JSON text`);
    const rec = v as Record<string, unknown>;
    const parts: string[] = [];
    for (const k of Object.keys(rec).sort()) {
      if (rec[k] === undefined) continue;
      parts.push(`${JSON.stringify(k)}:${write(rec[k], path)}`);
    }
    return `{${parts.join(',')}}`;
  } finally {
    path.delete(v);
  }
}

export type Digest = (bytes: Uint8Array<ArrayBuffer>) => Promise<ArrayBuffer>;
const sha256: Digest = (b) => {
  const c = (globalThis as { crypto?: { subtle?: { digest?: (a: string, d: Uint8Array<ArrayBuffer>) => Promise<ArrayBuffer> } } }).crypto;
  if (!c?.subtle?.digest) throw new Error('crypto.subtle is not available');
  return c.subtle.digest('SHA-256', b);
};

/** A revision's `inputsHash`: lowercase hex SHA-256 of canonicalJson({input, basis}) as UTF-8. */
export async function inputsHash(input: unknown, basis: unknown, digest: Digest = sha256): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson({ input, basis }));
  return [...new Uint8Array(await digest(bytes))].map((x) => x.toString(16).padStart(2, '0')).join('');
}
