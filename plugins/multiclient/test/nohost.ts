// Detector for the "plugin sources import nothing from the host" rule (used by nohost.test.ts).
const API = '@eve-cyno/plugin-api';
const Q = '[\'"`]';

function badSpec(spec: string): boolean {
  return /(^|[/\\])electron($|[/\\])/.test(spec) || /^electron:/.test(spec) || (/^(\.|\/)/.test(spec) && /(^|[/\\])host($|[/\\])/.test(spec));
}

// A clause is type-only for `import type ...` / `export type ...`, or braces whose every specifier is `type X`.
function typeOnly(clause: string): boolean {
  const c = clause.trim();
  if (/^type\b/.test(c)) return true;
  const m = /^\{([^}]*)\}$/.exec(c);
  if (!m) return false;
  const parts = m[1].split(',').map((s) => s.trim()).filter(Boolean);
  return parts.length > 0 && parts.every((s) => /^type\s/.test(s));
}

/** Every violation found in one source text. Only type-only imports and re-exports of the API package may pass. */
export function violations(text: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`\\b(import|export)\\s+([^'"\`;]*?)\\s*from\\s*(${Q})([^'"\`]+)\\3`, 'g');
  for (const m of text.matchAll(re)) {
    const [stmt, , clause, , spec] = m;
    if (badSpec(spec)) out.push(`import of ${spec}`);
    else if (spec === API && !typeOnly(clause)) out.push(`value import or re-export of ${API}: ${stmt.replace(/\s+/g, ' ')}`);
  }
  for (const m of text.matchAll(new RegExp(`\\bimport\\s*(${Q})([^'"\`]+)\\1`, 'g'))) out.push(badSpec(m[2]) || m[2] === API ? `side-effect import of ${m[2]}` : '');
  for (const m of text.matchAll(new RegExp(`\\brequire\\s*\\(\\s*(${Q})([^'"\`]+)\\1`, 'g'))) if (badSpec(m[2]) || m[2] === API) out.push(`require of ${m[2]}`);
  // import('x') in type position (`import('api').Name`) is erased; any other dynamic import of the API package is a value import.
  for (const m of text.matchAll(new RegExp(`\\bimport\\s*\\(\\s*(${Q})([^'"\`]+)\\1\\s*\\)(\\s*\\.\\s*[A-Z])?`, 'g'))) {
    if (badSpec(m[2]) || (m[2] === API && !m[3])) out.push(`dynamic import of ${m[2]}`);
  }
  return out.filter(Boolean);
}
