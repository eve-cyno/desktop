// Node-only self-test of the pure settings form: node dist/selftest-settingsform.js
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseManifest } from './manifest';
import { fieldErrors, formFor, rangeText } from './settingsform';
import type { FormField } from '../shared/hostui';
import { selftest } from './selfcheck';

const suite = selftest('settingsform');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
process.on('uncaughtException', e => { console.log(`FAIL SF-uncaught: ${(e as Error).message}`); process.exit(1); });

const root = (properties: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ type: 'object', properties, ...extra });
const fields = (schema: object | undefined, values: Record<string, unknown> = {}): FormField[] => { const f = formFor(schema, values); return f.kind === 'form' ? f.fields : []; };
const one = (prop: Record<string, unknown>, extra: Record<string, unknown> = {}, values: Record<string, unknown> = {}): FormField => fields(root({ k: prop }, extra), values)[0];
const J = (v: unknown) => JSON.stringify(v);

// SF-widgets
{
  const f = fields(root({
    s: { type: 'string' }, n: { type: 'integer', minimum: 1, maximum: 10 }, b: { type: 'boolean' },
    e3: { type: 'string', enum: ['a', 'b', 'c'] }, e6: { type: 'string', enum: ['a', 'b', 'c', 'd', 'e', 'f'] }, e4: { type: 'string', enum: ['a', 'b', 'c', 'd'] },
  }));
  const w = Object.fromEntries(f.map(x => [x.key, x.widget]));
  check('SF-widgets: string text, integer number, boolean toggle, enum of 3 radios, enum of 6 select (4 still radios)', J(w) === J({ s: 'text', n: 'number', b: 'toggle', e3: 'radios', e6: 'select', e4: 'radios' }), J(w));
  const n = f.find(x => x.key === 'n')!;
  check('SF-widgets: an integer with min and max reads "1 to 10"', rangeText(n) === '1 to 10' && n.integer === true && n.min === 1 && n.max === 10, String(rangeText(n)));
  check('SF-widgets: one-sided ranges read "at least" and "at most"', rangeText(one({ type: 'number', minimum: 2 })) === 'at least 2' && rangeText(one({ type: 'number', maximum: 9 })) === 'at most 9' && rangeText(one({ type: 'number' })) === undefined);
  check('SF-widgets: the options carry the value and its label', J(f.find(x => x.key === 'e3')!.options) === J([{ value: 'a', label: 'a' }, { value: 'b', label: 'b' }, { value: 'c', label: 'c' }]));
}
// SF-text
{
  const a = one({ type: 'integer', title: 'Jumps', description: 'How far.', default: 5, 'x-unit': 'jumps' });
  check('SF-text: the label is the title and the help the description', a.label === 'Jumps' && a.help === 'How far.' && a.unit === 'jumps');
  check('SF-text: the default reads "Default: 5 jumps"', a.defaultText === 'Default: 5 jumps', String(a.defaultText));
  check('SF-text: with no title the label is the key, with no description there is no help', one({ type: 'string' }).label === 'k' && one({ type: 'string' }).help === undefined);
  check('SF-text: a boolean default reads "Default: off"', one({ type: 'boolean', default: false }).defaultText === 'Default: off' && one({ type: 'boolean', default: true }).defaultText === 'Default: on');
  const e = one({ type: 'string', enum: ['hostile', 'all'], 'x-enumLabels': ['Hostiles only', 'Everyone'], default: 'hostile' });
  check('SF-text: an enum default reads its label through x-enumLabels', e.defaultText === 'Default: Hostiles only' && e.options?.[1].label === 'Everyone', String(e.defaultText));
  check('SF-text: no default, no default text', one({ type: 'string' }).defaultText === undefined);
  check('SF-text: the value is the stored one, else the default', one({ type: 'string', default: 'd' }, {}, { k: 'v' }).value === 'v' && one({ type: 'string', default: 'd' }).value === 'd');
  check('SF-text: label and help are bounded', one({ type: 'string', title: 'x'.repeat(500), description: 'y'.repeat(5000) }).label.length <= 60 && (one({ type: 'string', title: 'T', description: 'y'.repeat(5000) }).help ?? '').length <= 300);
  check('SF-text: required comes from the root list', one({ type: 'string' }, { required: ['k'] }).required === true && one({ type: 'string' }).required === false);
}
// SF-undrawable
{
  const reason = (prop: Record<string, unknown>, extra: Record<string, unknown> = {}): string => { const f = formFor(root({ k: prop }, extra), {}); return f.kind === 'undrawable' ? f.reason : `(${f.kind})`; };
  check('SF-undrawable: a nested object names "object"', reason({ type: 'object', properties: { a: { type: 'string' } } }).includes('object'), reason({ type: 'object', properties: {} }));
  check('SF-undrawable: an array names "array"', reason({ type: 'array', items: { type: 'string' } }).includes('array'));
  check('SF-undrawable: $ref names "$ref"', reason({ $ref: '#/$defs/x' }).includes('$ref'));
  check('SF-undrawable: oneOf names "oneOf"', reason({ oneOf: [{ type: 'string' }] }).includes('oneOf'));
  check('SF-undrawable: an enum of numbers, more than 16 values, a long x-unit and mismatched x-enumLabels are undrawable',
    reason({ type: 'integer', enum: [1, 2] }).includes('enum') && reason({ type: 'string', enum: Array.from({ length: 17 }, (_, i) => `v${i}`) }).includes('enum')
    && reason({ type: 'integer', 'x-unit': 'x'.repeat(13) }).includes('x-unit') && reason({ type: 'string', enum: ['a', 'b'], 'x-enumLabels': ['A'] }).includes('x-enumLabels'));
  check('SF-undrawable: a root keyword outside the subset (oneOf) and more than 32 properties are undrawable',
    formFor({ type: 'object', properties: { a: { type: 'string' } }, oneOf: [] }, {}).kind === 'undrawable' && formFor(root(Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`p${i}`, { type: 'string' }]))), {}).kind === 'undrawable'
    && formFor(root(Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`p${i}`, { type: 'string' }]))), {}).kind === 'form');
  const proto = JSON.parse('{"type":"object","properties":{"__proto__":{"type":"string"}}}');
  check('SF-undrawable: a __proto__ property is undrawable', formFor(proto, {}).kind === 'undrawable');
  check('SF-undrawable: a constructor property is undrawable', formFor(root({ constructor: { type: 'string' } }), {}).kind === 'undrawable');
  check('SF-undrawable: a root that is not an object schema is undrawable', formFor({ type: 'string' }, {}).kind === 'undrawable' && formFor({ type: 'object' }, {}).kind === 'undrawable');
  check('SF-undrawable: the reason is bounded', (() => { const f = formFor(root({ ['k'.repeat(300)]: { type: 'object' } }), {}); return f.kind === 'undrawable' && f.reason.length <= 160; })());
}
// SF-errors
{
  const err = (prop: Record<string, unknown>, value: unknown, extra: Record<string, unknown> = {}): string | undefined => fieldErrors(fields(root({ k: prop }, extra)), { k: value }).k;
  check('SF-errors: an empty required string is "Required."', err({ type: 'string' }, '', { required: ['k'] }) === 'Required.' && err({ type: 'string' }, '') === undefined);
  check('SF-errors: 14 with max 10 is "Must be between 1 and 10."', err({ type: 'integer', minimum: 1, maximum: 10 }, 14) === 'Must be between 1 and 10.' && err({ type: 'integer', minimum: 1, maximum: 10 }, 10) === undefined && err({ type: 'integer', minimum: 1, maximum: 10 }, 0) === 'Must be between 1 and 10.');
  check('SF-errors: one-sided ranges', err({ type: 'number', minimum: 3 }, 2) === 'Must be at least 3.' && err({ type: 'number', maximum: 3 }, 4) === 'Must be at most 3.');
  check('SF-errors: 2.5 for an integer is "Must be a whole number."', err({ type: 'integer' }, 2.5) === 'Must be a whole number.' && err({ type: 'number' }, 2.5) === undefined);
  check('SF-errors: "x" for a number is "Must be a number."', err({ type: 'number' }, 'x') === 'Must be a number.' && err({ type: 'number' }, NaN) === 'Must be a number.' && err({ type: 'number' }, Infinity) === 'Must be a number.');
  check('SF-errors: 41 characters with maxLength 40 is "At most 40 characters."', err({ type: 'string', maxLength: 40 }, 'x'.repeat(41)) === 'At most 40 characters.' && err({ type: 'string', maxLength: 40 }, 'x'.repeat(40)) === undefined);
  check('SF-errors: a pattern miss is "Not in the expected format."', err({ type: 'string', pattern: '^[a-z]+$' }, 'AB1') === 'Not in the expected format.' && err({ type: 'string', pattern: '^[a-z]+$' }, 'ab') === undefined);
  check('SF-errors: a toggle takes a boolean and an enum takes one of its values', err({ type: 'boolean' }, 'yes') !== undefined && err({ type: 'boolean' }, true) === undefined && err({ type: 'string', enum: ['a', 'b'] }, 'c') !== undefined && err({ type: 'string', enum: ['a', 'b'] }, 'a') === undefined);
  check('SF-errors: a string is bounded even with no maxLength', err({ type: 'string' }, 'x'.repeat(5000)) === 'At most 4096 characters.');
  check('SF-errors: a hostile pattern is not run (too long or invalid), it does not throw', (() => { try { return err({ type: 'string', pattern: '(' }, 'a') === undefined && err({ type: 'string', pattern: 'a'.repeat(300) }, 'a') === undefined; } catch { return false; } })());
}
// SF-required: there is no unset value; an emptied field is "Required."
{
  const kinds: [string, Record<string, unknown>][] = [['number', { type: 'number' }], ['integer', { type: 'integer', minimum: 1 }], ['toggle', { type: 'boolean' }], ['radios', { type: 'string', enum: ['a', 'b'] }], ['select', { type: 'string', enum: ['a', 'b', 'c', 'd', 'e'] }]];
  for (const [n, prop] of kinds) {
    const f = fields(root({ k: prop }));
    check(`SF-required: an empty ${n} field is "Required." ('' and null)`, fieldErrors(f, { k: '' }).k === 'Required.' && fieldErrors(f, { k: null }).k === 'Required.' && fieldErrors(f, { k: undefined }).k === 'Required.');
  }
  const t = fields(root({ k: { type: 'string', minLength: 1 } }));
  check('SF-required: a text field with minLength 1 is required, and empty is "Required."', t[0].required === true && fieldErrors(t, { k: '' }).k === 'Required.' && fieldErrors(t, { k: 'a' }).k === undefined);
  const free = fields(root({ k: { type: 'string' } }));
  check('SF-required: a text field with no minLength may be empty', free[0].required === false && fieldErrors(free, { k: '' }).k === undefined);
  check('SF-required: a longer minLength reads "At least 3 characters." for a short non-empty text', fieldErrors(fields(root({ k: { type: 'string', minLength: 3 } })), { k: 'ab' }).k === 'At least 3 characters.');
  check('SF-required: 3000 emoji with maxLength 40 read the field\'s own limit', fieldErrors(fields(root({ k: { type: 'string', maxLength: 40 } })), { k: '\u{1F600}'.repeat(3000) }).k === 'At most 40 characters.');
}
// SF-clean: texts a plugin chooses carry no control or bidi characters
{
  const f = fields(root({ ['a\u202eb\u0007c']: { type: 'string' } }));
  check('SF-clean: the key fallback label has no control or bidi character', f.length === 1 && !/[\u0000-\u001f\u202a-\u202e\u2066-\u2069\u200e\u200f]/.test(f[0].label), JSON.stringify(f[0]?.label));
  const u = formFor(root({ ['k\u202e\u0007']: { type: 'object' } }), {});
  check('SF-clean: an undrawable reason has none either', u.kind === 'undrawable' && !/[\u0000-\u001f\u202a-\u202e\u2066-\u2069\u200e\u200f]/.test(u.reason), JSON.stringify(u));
  const inv = fields(root({ ['a\u061cb\u200bc\u2060d\ufeffe\u00adf']: { type: 'string' } }));
  check('SF-clean: U+061C and the zero-width characters are stripped from a label too', inv.length === 1 && !/[\u061c\u200b\u2060\ufeff\u00ad]/.test(inv[0].label), JSON.stringify(inv[0]?.label));
  const z = one({ type: 'string', title: '\u{1F468}\u200d\u{1F469}' });
  check('SF-clean: a zero-width joiner inside an emoji sequence is kept', z.label === '\u{1F468}\u200d\u{1F469}');
}
// SF-preview: `x-preview` is a select with a Play button, whatever the length of the enum
{
  const reason = (prop: Record<string, unknown>): string => { const r = formFor(root({ k: prop }), {}); return r.kind === 'undrawable' ? r.reason : `(${r.kind})`; };
  const f = one({ type: 'string', enum: ['a', 'b'], 'x-preview': true, default: 'a' });
  check('SF-preview: an enum of two is a select with Play, not radios', f.widget === 'select' && f.preview === true);
  const plain = one({ type: 'string', enum: ['a', 'b'], default: 'a' });
  check('SF-preview: without it an enum of two is radios and has no Play', plain.widget === 'radios' && plain.preview === undefined);
  check('SF-preview: on a plain string, a number or a boolean it is undrawable and names the keyword',
    ['string', 'number', 'boolean'].every(t => reason({ type: t, 'x-preview': true }).includes('x-preview')));
  check('SF-preview: false is undrawable', reason({ type: 'string', enum: ['a'], 'x-preview': false }).includes('x-preview'));
}
// SF-multiline: `x-multiline` is a text widget drawn as a box; its cap is 65536, the single-line cap stays 4096
{
  const ml = (extra: Record<string, unknown> = {}) => ({ type: 'string', 'x-multiline': true, maxLength: 65536, ...extra });
  const f = one(ml({ title: 'Network', default: '' }));
  check('SF-multiline: a multi-line string is a text field flagged multiline with its own maxLength', f.widget === 'text' && f.multiline === true && f.maxLength === 65536, J(f));
  check('SF-multiline: a plain string is not multiline', one({ type: 'string' }).multiline === undefined);
  const err = (prop: Record<string, unknown>, value: unknown): string | undefined => fieldErrors(fields(root({ k: prop })), { k: value }).k;
  const lines = (n: number): string => Array.from({ length: n }, (_, i) => `S${i} -> T${i}`).join('\n');
  check('SF-multiline: 5000 characters (over the single-line cap) are accepted', err(ml(), 'x'.repeat(5000)) === undefined && err(ml(), lines(800)) === undefined);
  check('SF-multiline: exactly 65536 characters are accepted', err(ml(), 'x'.repeat(65536)) === undefined);
  check('SF-multiline: 65537 characters are rejected as "At most 65536 characters."', err(ml(), 'x'.repeat(65537)) === 'At most 65536 characters.', String(err(ml(), 'x'.repeat(65537))));
  check('SF-multiline: a maxLength above 65536 is capped at 65536', err(ml({ maxLength: 100000 }), 'x'.repeat(65537)) === 'At most 65536 characters.' && one(ml({ maxLength: 100000 })).maxLength === 100000);
  check('SF-multiline: the schema maxLength still applies below the cap', err(ml({ maxLength: 100 }), 'x'.repeat(101)) === 'At most 100 characters.' && err(ml({ maxLength: 100 }), 'x'.repeat(100)) === undefined);
  check('SF-multiline: without a maxLength the cap is 65536', err({ type: 'string', 'x-multiline': true }, 'x'.repeat(65537)) === 'At most 65536 characters.' && err({ type: 'string', 'x-multiline': true }, 'x'.repeat(65536)) === undefined);
  check('SF-multiline: 40000 emoji are counted as code points, not code units', err(ml(), '\u{1F600}'.repeat(40000)) === undefined && err(ml(), '\u{1F600}'.repeat(65537)) === 'At most 65536 characters.');
  check('SF-multiline: a single-line string stays capped at 4096, whatever its maxLength', err({ type: 'string' }, 'x'.repeat(4097)) === 'At most 4096 characters.' && err({ type: 'string', maxLength: 65536 }, 'x'.repeat(4097)) === 'At most 4096 characters.' && err({ type: 'string' }, 'x'.repeat(4096)) === undefined);
  const reason = (prop: Record<string, unknown>): string => { const r = formFor(root({ k: prop }), {}); return r.kind === 'undrawable' ? r.reason : `(${r.kind})`; };
  check('SF-multiline: x-multiline on an integer, a number, a boolean and an enum is undrawable and names the keyword',
    ['integer', 'number', 'boolean'].every(t => reason({ type: t, 'x-multiline': true }).includes('x-multiline')) && reason({ type: 'string', enum: ['a', 'b'], 'x-multiline': true }).includes('x-multiline'));
  check('SF-multiline: x-multiline false or not a boolean is undrawable', reason({ type: 'string', 'x-multiline': false }).includes('x-multiline') && reason({ type: 'string', 'x-multiline': 'yes' }).includes('x-multiline'));
  check('SF-multiline: the property allowlist still refuses other x- keywords', reason({ type: 'string', 'x-wide': true }).includes('x-wide'));
}
// SF-none
check('SF-none: no schema is kind none, and so is a schema with no properties', formFor(undefined, {}).kind === 'none' && formFor(root({}), {}).kind === 'none');

// the fixtures: the real manifests parse, and draw as expected
{
  const load = (id: string) => parseManifest(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'plugins', id, 'plugin.json'), 'utf8')));
  const m = load('dev.evecyno.test.settings');
  const f = formFor(m.contributes.settings, {});
  check('SF-fixtures: dev.evecyno.test.settings draws one field of each kind', f.kind === 'form' && f.fields.map(x => x.widget).join() === 'text,number,toggle,radios,select,text' && f.fields[1].unit === 'jumps' && f.fields[3].defaultText === 'Default: Hostiles only' && f.fields[1].defaultText === 'Default: 5 jumps', J(f).slice(0, 200));
  const b = formFor(load('dev.evecyno.test.badschema').contributes.settings, {});
  check('SF-fixtures: dev.evecyno.test.badschema is undrawable', b.kind === 'undrawable' && b.reason.includes('object'), J(b));
}

suite.end();
