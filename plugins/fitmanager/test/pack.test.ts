// The tool pack: constrained data, at most 16 KiB, no tool that writes, deletes or saves.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { PACK, toolsList, getPack } from '../src/service/pack.js';
import { assertSchema, checkArgs } from '../src/service/args.js';
import type { ArgSchema } from '../src/service/args.js';

const NAMES = ['fit_list', 'fit_get', 'fit_evaluate', 'fit_evaluate_many', 'fit_explain', 'fit_slot_candidates', 'fit_compare', 'fit_refit', 'fit_downgrade', 'fit_convert',
  'fit_batch_start', 'fit_batch_status', 'fit_batch_page', 'draft_create', 'character_skill_gaps', 'character_can_fly'];

describe('tool pack', () => {
  test('header: packVersion 1, interface, provider, a domain note of at most 1,500 characters', () => {
    assert.equal(PACK.packVersion, 1);
    assert.equal(PACK.interface, 'evecyno.fit');
    assert.equal(PACK.provider, 'dev.evecyno.fitmanager');
    assert.ok(PACK.domainNote.length > 0 && PACK.domainNote.length <= 1500, String(PACK.domainNote.length));
  });
  test('the pack serialises to at most 16 KiB', () => {
    // 14,695 before the selection arguments, 15,748 with the selection arguments of fit_evaluate_many
    assert.ok(JSON.stringify(PACK).length <= 16 * 1024, `the pack is ${JSON.stringify(PACK).length} bytes`);
  });
  test('exactly the tools of spec 7.2, in order, each name once', () => {
    assert.deepEqual(PACK.tools.map((t) => t.name), NAMES);
  });
  test('every tool has a class, a description of at most 400 characters and an object schema that forbids extra keys', () => {
    for (const t of PACK.tools) {
      assert.ok(['public', 'library', 'character'].includes(t.privacy), t.name);
      assert.ok(t.description.length > 0 && t.description.length <= 400, `${t.name} ${t.description.length}`);
      assert.equal(t.inputSchema.type, 'object', t.name);
      assert.equal(t.inputSchema.additionalProperties, false, t.name);
    }
  });
  test('classes follow the table: fit_get and fit_list library, the engine solvers and batch character, the rest by args', () => {
    const cls = Object.fromEntries(PACK.tools.map((t) => [t.name, t.privacy]));
    for (const n of ['fit_list', 'fit_get', 'draft_create']) assert.equal(cls[n], 'library', n);
    // Worst case: public only with All V and EFT text; the effective class of a result goes in ToolResult.class.
    for (const n of ['fit_evaluate', 'fit_evaluate_many', 'fit_explain', 'fit_slot_candidates', 'fit_compare']) assert.equal(cls[n], 'character', n);
    for (const n of ['fit_refit', 'fit_downgrade', 'fit_convert', 'fit_batch_start', 'fit_batch_status', 'fit_batch_page', 'character_skill_gaps', 'character_can_fly']) assert.equal(cls[n], 'character', n);
  });
  test('fit_evaluate_many: 1 to 50 refs or a selection ref with an offset of 0 to 1999, the batching advice, a description of at most 400 characters with no write word', () => {
    const t = PACK.tools.find((x) => x.name === 'fit_evaluate_many')!;
    assert.ok(t.description.length <= 400 && /instead of one fit_evaluate per fit/.test(t.description), `the description is ${t.description.length} characters`);
    assert.match(t.description, /with the refs in left/, 'a cut answer: call again with left, not with "the next 50"');
    assert.ok(/selectionRef/.test(t.description) && /nextOffset/.test(t.description), 'the description says how to read a selection');
    assert.ok(!/save|delete|write|change/i.test(t.description));
    assert.deepEqual(t.inputSchema.required, [], 'fitRefs or selectionRef: the tool checks that exactly one is given');
    assert.deepEqual(Object.keys(t.inputSchema.properties!), ['fitRefs', 'selectionRef', 'offset', 'characterRef']);
    assert.equal(checkArgs(t.inputSchema, { fitRefs: Array.from({ length: 50 }, () => 'f_00') }), null);
    assert.equal(checkArgs(t.inputSchema, { fitRefs: Array.from({ length: 51 }, () => 'f_00') }), 'fitRefs');
    assert.equal(checkArgs(t.inputSchema, { fitRefs: ['f_00'], characterRef: 'c_00' }), null);
    assert.equal(checkArgs(t.inputSchema, { selectionRef: 's_0123456789abcdef', offset: 0 }), null);
    assert.equal(checkArgs(t.inputSchema, { selectionRef: 's_0123456789abcdef', offset: 1999, characterRef: 'c_00' }), null);
    for (const offset of [-1, 2000, 1.5, '50']) assert.equal(checkArgs(t.inputSchema, { selectionRef: 's_0123456789abcdef', offset }), 'offset', String(offset));
    assert.equal(checkArgs(t.inputSchema, { selectionRef: 's_'.padEnd(41, '0') }), 'selectionRef', 'a selection ref is at most 40 characters');
  });
  test('no tool name says save, delete or write; nothing writes to the game', () => {
    for (const t of PACK.tools) assert.ok(!/save|delete|write/i.test(t.name), t.name);
    assert.ok(!/save|delete|write/i.test(JSON.stringify(PACK.tools.map((t) => Object.keys(t.inputSchema.properties ?? {})))));
  });
  test('every schema stays inside the subset the checker knows (it throws on any other keyword)', () => {
    for (const t of PACK.tools) assert.doesNotThrow(() => assertSchema(t.inputSchema), t.name);
    const walk = (s: ArgSchema, at: string): void => {
      for (const p of s.required ?? []) assert.ok(s.properties && p in s.properties, `${at} requires ${p}`);
      for (const [k, v] of Object.entries(s.properties ?? {})) walk(v, `${at}.${k}`);
      if (s.items) walk(s.items, `${at}[]`);
      if (s.type === 'string' || s.type === 'array') assert.ok(s.type === 'string' ? s.maxLength !== undefined || s.enum !== undefined : s.maxItems !== undefined, `${at} is unbounded`);
    };
    for (const t of PACK.tools) walk(t.inputSchema, t.name);
  });
  test('required args are really required: empty args fail for every tool that lists one', () => {
    for (const t of PACK.tools) {
      const need = t.inputSchema.required ?? [];
      if (need.length) assert.equal(checkArgs(t.inputSchema, {}), need[0], t.name);
      else assert.equal(checkArgs(t.inputSchema, {}), null, t.name);
    }
  });
  test('templates: text of at most 300 characters; the {slots} in the text are exactly the declared slots', () => {
    assert.ok(PACK.templates.length > 0);
    const ids = new Set<string>();
    for (const t of PACK.templates) {
      assert.ok(!ids.has(t.id), t.id); ids.add(t.id);
      assert.ok(t.title.length > 0 && t.text.length > 0 && t.text.length <= 300, t.id);
      const used = [...t.text.matchAll(/\{([A-Za-z]+)\}/g)].map((m) => m[1]!);
      for (const u of used) assert.ok(t.slots.includes(u), `${t.id}: {${u}} is not a slot`);
      for (const s of t.slots) assert.ok(used.includes(s), `${t.id}: slot ${s} unused`);
    }
  });
  test('toolsList carries name, description, privacy, inputSchema of the same tools; getPack is the pack', () => {
    const l = toolsList();
    assert.deepEqual(l.tools.map((t) => t.name), NAMES);
    for (const [i, t] of l.tools.entries()) assert.deepEqual(t, { name: PACK.tools[i]!.name, description: PACK.tools[i]!.description, privacy: PACK.tools[i]!.privacy, inputSchema: PACK.tools[i]!.inputSchema });
    assert.deepEqual(getPack(), PACK);
  });
  test('the pack holds no character id or name and no id of a library row', () => {
    const s = JSON.stringify(PACK);
    assert.ok(!/\b\d{7,}\b/.test(s));
    assert.ok(!/esi\//.test(s));
  });
});
