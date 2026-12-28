// No engine warning code, error code or internal word reaches a page. The registry and the failure codes are checked one by one, the sources
// are scanned for a code put into a text, and Review is drawn from answers of the real engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { byT, ONE, PILOTS, rig, text, until } from './fakes/guard-rig.js';
import { LABELS, LABELS_MANY, readFailure } from '../src/ui/codes.js';
import { warningText } from '../src/ui/wizard-plan.js';
import { errText, plainError, savedErrText } from '../src/ui/wizard-steps.js';
import * as guard from '../src/plan/job-guard.js';
import { plainText } from '../src/plan/job-guard.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const REGISTRY = JSON.parse(readFileSync(join(ROOT, 'test', 'fixtures', 'engine', 'warnings.json'), 'utf8')) as { codes: Record<string, string> };
/** Words of our own that say nothing to a player. A lower-case word with an underscore is a code or a key. */
const OWN = /[a-z0-9]_[a-z0-9]|UNVERIFIED|\banalysis\b|\bsnapshots?\b|\bhttp\b|\bbroker\b|\bnull\b(?![- ]sec)|\bundefined\b|esi-\w+\.|not modelled\b.*\brules\b/i;
const plain = (t: string, from: string): void => { assert.doesNotMatch(t, OWN, `${from}: ${t}`); assert.match(t, /^[A-Z]/, from); };

/** The fee constants the engine names when no case in the game has settled them (industry/plan_cost.go feeConst), and its Exordium line. */
const FEE_KEYS = ['copy_base', 'invention_base', 'research_base', 'research_scc'];
const FEE_DETAILS = [...FEE_KEYS.map((k) => `${k} is UNVERIFIED (analysis 34): no in-game case has settled it`), 'exordium: the Exordium fee rules are not modelled; the fee uses the standard rules'];

test('KI-54 (6): every engine warning code reads as plain words, whatever detail the engine sends with it', () => {
  const codes = Object.keys(REGISTRY.codes);
  assert.ok(codes.length >= 80, String(codes.length));
  for (const code of codes) {
    for (const detail of ['', 'ruleX: some text', 'manufacturing: peak 3 running jobs, 1 slots in the snapshot', 'fee_rule is UNVERIFIED (analysis 34)', 'type 34 at http_503', ...FEE_DETAILS]) plain(warningText({ code, detail })!, code);
  }
  for (const [code, t] of [...Object.entries(LABELS), ...Object.entries(LABELS_MANY)]) plain(t, code);
  assert.equal(new Set(Object.values(LABELS)).size, Object.keys(LABELS).length, 'two codes never read the same');
  plain(warningText({ code: 'brand_new_code', detail: 'new_key: x' })!, 'an unknown code');
});

test('KI-54 (6): the fee and slot checks say the case in plain words', () => {
  const fee = FEE_KEYS.map((_, i) => warningText({ code: 'fee_rule_unverified', detail: FEE_DETAILS[i] }));
  assert.deepEqual([...new Set(fee)], ['The fees of copy, invention and research jobs are estimates: how the game works them out is not confirmed yet']);
  assert.equal(warningText({ code: 'fee_rule_unverified', detail: FEE_DETAILS.at(-1) }), 'The special job fees of Exordium are not known yet; the plan counts the usual fees there');
  const slots = (d: string): string | null => warningText({ code: 'slots_short', detail: d });
  assert.equal(slots('manufacturing: peak 7 running jobs, 3 slots in the snapshot'), 'More jobs run at once than you have slots: up to 7 manufacturing jobs, and you have 3 slots');
  assert.equal(slots('science: peak 2 running jobs, 1 slots in the snapshot'), 'More jobs run at once than you have slots: up to 2 science jobs, and you have 1 slot');
  assert.equal(slots('reactions: peak 2 running jobs, 0 slots in the snapshot'), 'More jobs run at once than you have slots: up to 2 reaction jobs, and you have no slots');
  assert.equal(slots('something else'), 'More jobs run at once than you have slots');
});

/** Every failure code the ESI client, the broker and the readers of this plugin make. */
const FAILURES = ['esi_403', 'esi_404', 'esi_429', 'esi_500', 'http_400', 'http_401', 'http_403', 'http_404', 'http_420', 'http_422', 'http_429', 'http_500', 'http_502', 'http_503', 'http_504', 'not_permitted', 'invalid_grant', 'invalid_token', 'not_found',
  'rate_limited', 'esi_paused', 'esi_timeout', 'timeout', 'unavailable', 'internal', 'bad_body', 'bad_table', 'page_drift', 'cancelled', 'gateway_disposed', 'no_such_code_yet', 'error', ''];
test('KI-54 (6): every failure code reads as plain words', () => {
  for (const c of FAILURES) {
    const t = readFailure(c);
    assert.doesNotMatch(t, OWN, `${c}: ${t}`);
    if (c.length > 5) assert.ok(!t.includes(c), `${c}: ${t}`);
    assert.doesNotMatch(t, /[.]$/, 'the caller ends the sentence');
  }
  assert.equal(readFailure('http_503'), 'ESI is not answering now');
  assert.equal(readFailure('esi_502'), 'ESI is not answering now');
  assert.equal(readFailure('http_403'), 'ESI did not allow it');
  assert.equal(readFailure('http_429'), 'ESI takes no more requests for now');
  assert.equal(readFailure('no_such_code_yet'), 'the cause is not known');
  assert.equal(readFailure('timeout', 'the price list'), 'the price list is not answering now');
});

test('KI-54 (6): a failure text loses the code it carries', () => {
  for (const c of FAILURES.filter((x) => /_|^(internal|unavailable|timeout|cancelled)$/.test(x))) {
    assert.equal(plainError(`Prices were refused (${c}).`), 'Prices were refused.', c);
    assert.equal(errText(new Error(`Prices were refused (${c}).`)), 'Prices were refused.', c);
  }
  assert.equal(plainError('Rifter (Republic Fleet) is not known.'), 'Rifter (Republic Fleet) is not known.', 'other brackets stay');
});

test('KI-54 (6): no source puts a code into a text', () => {
  /** Keys, attributes and lookups: a code in them is never drawn. Each entry is the whole template. */
  const ALLOWED = new Set(['${o.code}:${typeId}', '${who}|${code}']);
  const bad: string[] = [];
  const dirs = ['src/ui', 'src/facilities', 'src/prices', 'src/project', 'src/track', 'src/plan', 'src/store'];
  for (const dir of dirs) {
    for (const f of readdirSync(join(ROOT, dir)).filter((x) => x.endsWith('.ts'))) {
      const src = readFileSync(join(ROOT, dir, f), 'utf8');
      for (const m of src.matchAll(/`(?:[^`\\]|\\.)*`/g)) {
        for (const h of m[0].matchAll(/\$\{([^{}]*)\}/g)) {
          const e = h[1]!.replace(/readFailure\([^()]*(?:\([^()]*\)[^()]*)*\)|LABELS(?:_MANY)?\[[^\]]*\]/g, '');
          if (/\b(?:code|codes)\b|\b(?:ix|a|r)\.error\b(?!\()/.test(e) && !ALLOWED.has(m[0].slice(1, -1))) bad.push(`${dir}/${f}: ${m[0].slice(0, 160)}`);
        }
      }
    }
  }
  assert.deepEqual(bad, []);
});

test('KI-54 (6): no fixed text of the pages has a word of our own', () => {
  const bad: string[] = [];
  for (const dir of ['src/ui', 'src/facilities']) {
    for (const f of readdirSync(join(ROOT, dir)).filter((x) => x.endsWith('.ts'))) {
      // comments go first; a text for the player has a space, starts with a capital or a space, and is no class list
      const src = readFileSync(join(ROOT, dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');
      for (const m of src.matchAll(/'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\$]|\\.)*)[`$]/g)) {
        const t = m[1] ?? m[2] ?? '';
        if (/^\s*[A-Z]\w* \w/.test(t) && OWN.test(t)) bad.push(`${dir}/${f}: ${t.slice(0, 160)}`);
      }
    }
  }
  assert.deepEqual(bad, []);
});

/** Internal words in a text: the calculation program, the data build, the wire's units and limits, ids of places, EVE's raw permission names. */
const INNER = /\bengine\b|\bSDE\b|\bbytes\b|hundredths|\bfact id\b|Track takes|"frozen"|\bscopes?\b|\besi-|the manifest|plan answer|tracker answer|linked_job|\bre-?authori[sz]e|\bthe store (?:refused|did not)/i;
/** The same inside a template: a raw id or a permission's own name put into the sentence. */
const INNER_VALUE = /(?<!Structure )\btype \$\{|\bplace \$\{|\$\{\w*_SCOPE\}|need\.join/;
test('KI-54 (6): no refusal and no page text has an internal word', () => {
  const bad: string[] = [];
  for (const dir of ['src', 'src/ui', 'src/facilities', 'src/plan', 'src/track', 'src/project']) {
    for (const f of readdirSync(join(ROOT, dir)).filter((x) => x.endsWith('.ts'))) {
      const src = readFileSync(join(ROOT, dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');
      for (const m of src.matchAll(/'((?:[^'\\\n]|\\.)*)'|"([^"\n]*)"|`((?:[^`\\]|\\.)*)`/g)) {
        const t = m[1] ?? m[2] ?? m[3] ?? '';
        // a sentence: three words in a row, no import path and no class list
        const said = t.replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, 'x');
        if (!t.includes('\n') && /[A-Za-z]\w*,? \w+ \w+/.test(said) && (INNER.test(said) || INNER_VALUE.test(t)) && t !== NOT_SHOWN) bad.push(`${dir}/${f}: ${t.slice(0, 200)}`);
      }
    }
  }
  assert.deepEqual(bad, []);
});
test('KI-54 (6): no text of any source tells a player an HTTP status', () => {
  const bad: string[] = [];
  const files = (readdirSync(join(ROOT, 'src'), { recursive: true }) as string[]).filter((x) => x.endsWith('.ts'));
  assert.ok(files.length > 50);
  for (const f of files) {
    const src = readFileSync(join(ROOT, 'src', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');
    for (const m of src.matchAll(/.*\([45](?:\d\d|xx)\).*/g)) bad.push(`${f}: ${m[0].trim().slice(0, 200)}`);
  }
  assert.deepEqual(bad, []);
});

/** CARRIED_NOTE (plan/run.ts) goes into the notes of a call, which no page draws. */
const NOT_SHOWN = 'kept with the plan but not sent to engine 2.2.0, which does not read it';

test('KI-54 (6): a refusal of the calculation reads as a plain sentence with a next step', () => {
  const raw: [string, string][] = [
    ['bad_params', 'params: not JSON'], ['bad_request', 'bad input: targets[0].quantity out of range 1..1000000000'], ['unknown_type', 'unknown type 99999999'], ['cycle', 'cycle at type 34'],
    ['internal', 'plan failed'], ['worker_failed', 'the industry engine failed'], ['unavailable', 'the industry engine is not available'], ['brand_new', 'something: raw'],
  ];
  for (const [code, message] of raw) {
    const e = Object.assign(new Error(message), { name: 'IndustryError', code });
    for (const t of [plainText(e), errText(e), guard.savedText(e), savedErrText(e)]) {
      plain(t, code);
      assert.ok(!t.includes(message), `${code}: ${t}`);
      assert.doesNotMatch(t, INNER, `${code}: ${t}`);
      assert.match(t, /(?:try again|Take it out)/i, `${code} says what to do: ${t}`);
    }
  }
  assert.equal(plainText(new Error('The plan builds nothing, so no project was created.')), 'The plan builds nothing, so no project was created.', 'our own sentences stay');
});

test('KI-54 (6): the calculation that stopped is no fault of the quantities, and a saved project is never told to change them', () => {
  const ind = (code: string): Error => Object.assign(new Error('raw'), { name: 'IndustryError', code });
  assert.equal(plainText(ind('internal')), 'The calculation stopped. Try again.');
  assert.equal(guard.savedText(ind('internal')), 'The calculation stopped. Try again.');
  for (const e of [...['bad_params', 'bad_request', 'unknown_type', 'cycle', 'too_large', 'internal', 'worker_failed', 'timeout', 'brand_new'].map(ind),
    new guard.PlanSizeError(guard.PLAN_TOO_LARGE, null), new guard.PlanSizeError(guard.PLAN_TOO_MANY, null, true), new guard.PlanSizeError(guard.planTooManyText(5_001), 5_001), guard.withoutBuy(new guard.PlanSizeError(guard.PLAN_TOO_MANY, null, true))]) {
    for (const t of [guard.savedText(e), savedErrText(e)]) assert.doesNotMatch(t, /quantit|take it out|fewer/i, t);
  }
  // Track, the re-plan and the re-price work on a saved project: none of their own texts asks for another quantity either.
  const bad: string[] = [];
  for (const f of [...readdirSync(join(ROOT, 'src/track')).map((x) => `src/track/${x}`), 'src/project/reprice.ts', 'src/plan/basis.ts']) {
    if (/(?:lower|change|smaller|with these) (?:the |these )?quantit|fewer items/i.test(readFileSync(join(ROOT, f), 'utf8'))) bad.push(f);
  }
  assert.deepEqual(bad, []);
});

/** Runs `f` with console.error taken, and gives back the lines written. */
const logged = (f: () => void): string[] => {
  const was = console.error, out: string[] = [];
  console.error = (...a: unknown[]) => { out.push(a.map(String).join(' ')); };
  try { f(); } finally { console.error = was; }
  return out;
};
test('KI-54 (6): the detail a plain text leaves out goes to the console, without a name, an id or a token', () => {
  const ind = (code: string, m: string): Error => Object.assign(new Error(m), { name: 'IndustryError', code });
  let page = '';
  const raw = ind('bad_request', 'bad input: targets[0].quantity out of range 1..1000');
  let log = logged(() => { page = plainText(raw); });
  assert.equal(log.length, 1);
  assert.match(log[0]!, /^industry: .*bad_request.*targets\[0\]\.quantity out of range 1\.\.1000/);
  assert.doesNotMatch(page, /targets|bad_request/);
  for (const c of ['too_large', 'timeout', 'cancelled', 'internal', 'worker_failed']) assert.equal(logged(() => { guard.savedText(ind(c, 'industry: timed out')); }).filter((l) => l.includes(c) && l.includes('industry: timed out')).length, 1, c);
  assert.equal(logged(() => { guard.plainSize(ind('too_large', 'the answer is larger')); }).length, 1);
  assert.deepEqual(logged(() => { plainText(new Error('The plan builds nothing.')); guard.plainSize(raw); }), [], 'nothing was replaced');
  const token = `eyJ${'a'.repeat(20)}.${'b'.repeat(30)}.c-_d`;
  log = logged(() => { plainText(ind('bad_params', `characters: "Jane Q Pilot" 'Two Words' 2112345678 at 1035466617946 with ${token} and ${'f0'.repeat(24)}; field "maxRuns"`)); });
  assert.doesNotMatch(log.join(), /Jane|Two Words|2112345678|1035466617946|eyJ|f0f0f0/);
  assert.match(log.join(), /characters: .*maxRuns/);
});
test('KI-54 (6): only field paths, short numbers and words of the engine reach the console; anything else is left out', () => {
  const said = (m: string, code = 'bad_request'): string => {
    const log = logged(() => { plainText(Object.assign(new Error(m), { name: 'IndustryError', code })); });
    assert.equal(log.length, 1);
    return log[0]!;
  };
  for (const secret of ['Jane', "'jane'", '"jane"', 'jane.pilot', '1234567', '/home/jane/data', '/home/jane.data/facts', 'C:\\Users\\jane', 'aB3dE6gH9kL2mN5pQ8sT1vW4yZ7bC0e', 'ab3de6gh9kl2mn5pq8st1vw4yz7bc0e', 'jane@example.org', 'J\u00e1ne', 'type-jane']) {
    const line = said(`characters[2].member: ${secret} is not valid`);
    assert.doesNotMatch(line, /jane|J\u00e1ne|pilot|example|1234567|Users|home|aB3|ab3|7bC0e|7bc0e/i, line);
    assert.match(line, /characters\[2\]\.member: .*is not valid/);
  }
  // What the engine and its client do say stays whole.
  for (const m of ['bad input: decisions[34:11].buyQuantity out of range 0..100000', 'bad input: snapshots.prices[34].rest needs a ladder to be short of', 'bad input: revision.basis.claims[3].quantity out of range 0..999999',
    'unknown type: 587', 'recipe cycle: unordered nodes remain', 'params: the request is larger than the industry engine takes', 'the industry engine stopped; the next call starts it again', 'industry: timed out']) {
    assert.ok(said(m).endsWith(m), said(m));
  }
  for (const code of ['jane doe', '1234567', 'http_1234567', 'aB3dE6gH9kL2mN5pQ8sT1vW4yZ7bC0e', 'ab3de6gh9kl2mn5pq8st1vw4yz7bc0e']) assert.ok(!said('industry: timed out', code).includes(code), code);
});
test('KI-54 (6): a failed read writes its code to the console once, however often the page draws it', () => {
  const log = logged(() => { for (let i = 0; i < 3; i++) assert.doesNotMatch(readFailure('http_599', 'the hub price list'), /599/); });
  assert.equal(log.length, 1);
  assert.match(log[0]!, /^industry: .*the hub price list.*http_599/);
});

for (const [name, item, pilots] of [['an Ishtar for one pilot', 'Ishtar', ONE], ['ten Ishtars for three pilots', 'Ishtar', PILOTS]] as const) {
  test(`KI-54 (6): Review of ${name}, planned by the real engine, shows no word of our own`, { timeout: 300_000 }, async (t) => {
    const r = await rig([...pilots], undefined, { priced: true, fees: true });
    if (r === null) { t.skip('the Industry engine is not built'); return; }
    try {
      await r.add(item, pilots.length === 1 ? 1 : 10);
      await r.to(7);
      await until(() => byT(r.root, 'review-summary').length === 1 && byT(r.root, 'review-check').length > 0, 'the checks of Review');
      const checks = byT(r.root, 'review-check').map(text);
      const sent = r.warnings();
      assert.ok(sent.some((w) => w.code === 'fee_rule_unverified' && /UNVERIFIED/.test(w.detail ?? '')), `the engine sends its own words: ${JSON.stringify(sent)}`);
      for (const c of checks) assert.doesNotMatch(c, OWN, c);
      const page = text(r.root);
      assert.doesNotMatch(page, OWN, page.match(new RegExp(`.{0,60}(?:${OWN.source}).{0,60}`, 'i'))?.[0]);
    } finally { r.dispose(); }
  });
}
