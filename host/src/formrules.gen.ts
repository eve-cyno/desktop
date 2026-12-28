// GENERATED from host/shared/formrules.ts by scripts/sync-shared.mjs: do not edit.
// The rules of the plugin settings form, pure and shared (its only import is the type of hostui.d.ts, which both trees reach as ../shared/hostui): the host checks a save with them and the Settings page shows the same messages
// as the user types. Copied into src/ and renderer-src/ by scripts/sync-shared.mjs; edit this file, never a copy.
import type { FormField } from '../shared/hostui';

export const MAX_STRING_VALUE = 4096; // a single-line text setting is never longer, whatever its schema says
export const MAX_MULTILINE_VALUE = 65536; // a multi-line text setting (`x-multiline`) is never longer than this
export const MAX_PATTERN = 200;
const hasOwn = (o: object, k: string): boolean => Object.hasOwn(o, k);

/** "1 to 10", "at least 1" or "at most 10" for a number field; undefined without a bound. */
export function rangeText(f: FormField): string | undefined {
  if (f.min !== undefined && f.max !== undefined) return `${f.min} to ${f.max}`;
  if (f.min !== undefined) return `at least ${f.min}`;
  if (f.max !== undefined) return `at most ${f.max}`;
  return undefined;
}

/** The longest value of a text field: 4096 for a single line, `x-multiline` fields up to 65536 (their own maxLength still applies). */
export const textCap = (f: Pick<FormField, 'multiline'>): number => (f.multiline ? MAX_MULTILINE_VALUE : MAX_STRING_VALUE);

const empty = (v: unknown): boolean => v === undefined || v === null || v === '';

/** The first problem of each field whose key is in `values` (a missing key is checked only when it is required), as the page shows it. */
export function fieldErrors(fields: FormField[], values: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fields) {
    const has = hasOwn(values, f.key);
    if (!has && !f.required) continue;
    const v = has ? values[f.key] : undefined;
    const e = problem(f, v);
    if (e !== undefined) out[f.key] = e;
  }
  return out;
}

function problem(f: FormField, v: unknown): string | undefined {
  if (empty(v)) return f.widget === 'text' && !f.required ? undefined : 'Required.'; // there is no unset value except an optional text
  switch (f.widget) {
    case 'toggle': return typeof v === 'boolean' ? undefined : 'Not in the expected format.';
    case 'radios': case 'select': return typeof v === 'string' && f.options?.some(o => o.value === v) ? undefined : 'Not in the expected format.';
    case 'number': {
      if (typeof v !== 'number' || !Number.isFinite(v)) return 'Must be a number.';
      if (f.integer && !Number.isInteger(v)) return 'Must be a whole number.';
      const below = f.min !== undefined && v < f.min, above = f.max !== undefined && v > f.max;
      if (!below && !above) return undefined;
      if (f.min !== undefined && f.max !== undefined) return `Must be between ${f.min} and ${f.max}.`;
      return below ? `Must be at least ${f.min}.` : `Must be at most ${f.max}.`;
    }
    case 'text': {
      if (typeof v !== 'string') return 'Not in the expected format.';
      const cap = textCap(f);
      const n = v.length > 2 * cap ? v.length : Array.from(v).length; // beyond twice the cap it is over it either way: no walk of a huge text
      const max = Math.min(f.maxLength ?? cap, cap);
      if (n > max) return `At most ${max} characters.`;
      if (f.minLength !== undefined && n < f.minLength) return `At least ${f.minLength} characters.`;
      if (f.pattern !== undefined && f.pattern.length <= MAX_PATTERN) {
        let re: RegExp | undefined;
        try { re = new RegExp(f.pattern, 'u'); } catch { re = undefined; }
        if (re && !re.test(v)) return 'Not in the expected format.';
      }
      return undefined;
    }
  }
}
