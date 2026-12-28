// A fake of the industry engine for the Facilities tests: it answers from test/fixtures/facilityterms/native.ndjson, the native runner's lines.
// KEYED BY REQUEST ID ONLY, AND THE REQUEST BODY IS NOT COMPARED. The fixture requests send me 10/te 20 and skills for some lines, while
// terms.forProfile sends me 0, te 0 and no skills; the bonus cells do not depend on those, so the fake hands out the fixture answer named by
// `answer(id)`, or the next FacilityTerms line in fixture order when a call names none.
// Answers are parsed as the real client parses them: an integer literal beyond 2^53 becomes a bigint (JSON.parse source text access).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FacilityEngine } from '../../src/facilities/model.js';

// Runs from build/test/fakes (the plugin folder is three levels up), like the other tests, which run from build/test.
const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'test', 'fixtures', 'facilityterms');

type Reviver = (this: unknown, key: string, value: unknown, context?: { source?: string }) => unknown;
const reviver: Reviver = (_k, value, context) =>
  typeof value === 'number' && context?.source !== undefined && /^-?\d+$/.test(context.source) && !Number.isSafeInteger(value) ? BigInt(context.source) : value;

export type FixtureAnswer = { id: string; ok: boolean; result?: unknown; error?: { code: string; message?: string } };
export const parseAnswer = (line: string): FixtureAnswer => (JSON as unknown as { parse(t: string, r: Reviver): FixtureAnswer }).parse(line, reviver);

export const nativeLines = (): string[] => readFileSync(join(dir, 'native.ndjson'), 'utf8').split('\n').filter((l) => l !== '');
export const requestLines = (): string[] => readFileSync(join(dir, 'requests.ndjson'), 'utf8').split('\n').filter((l) => l !== '');

export type FakeEngine = FacilityEngine & {
  /** Every call, in order: its op and the id of the fixture answer it got. The params are kept, never compared. */
  calls: { op: string; id: string; params: unknown }[];
  /** The next facilityTerms call answers with this fixture id. */
  answerWith(id: string): void;
  answer(id: string): FixtureAnswer;
};

export function fakeEngine(): FakeEngine {
  const answers = new Map<string, FixtureAnswer>(nativeLines().map((l) => { const a = parseAnswer(l); return [a.id, a]; }));
  const termsIds = [...answers.values()].filter((a) => a.id !== 'info' && a.id !== 'catalog-rigs').map((a) => a.id);
  let next = 0;
  let forced: string | undefined;
  const calls: FakeEngine['calls'] = [];
  const unwrap = (a: FixtureAnswer): unknown => {
    if (!a.ok) throw Object.assign(new Error(a.error?.message ?? 'the industry engine refused'), { code: a.error?.code });
    return a.result;
  };
  const get = (id: string): FixtureAnswer => { const a = answers.get(id); if (!a) throw new Error(`fake engine: no fixture answer ${id}`); return a; };
  return {
    calls,
    answerWith(id) { forced = id; },
    answer: get,
    async facilityTerms(params) {
      const id = forced ?? termsIds[next++ % termsIds.length]!;
      forced = undefined;
      calls.push({ op: 'FacilityTerms', id, params });
      return unwrap(get(id));
    },
    async catalog(params) {
      calls.push({ op: 'Catalog', id: 'catalog-rigs', params });
      return unwrap(get('catalog-rigs'));
    },
  };
}
