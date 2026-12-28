// History compaction of a long ask: which results become stubs, in what order, and what a stub may hold (privacy: nothing but status, class, the fixed note
// and the session refs of that same result; never a number, a name or a pilot; never a change of class).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AiMessage } from '@eve-cyno/plugin-api';
import { ASK_COMPACT, COMPACT_NOTE, STUB_REFS, compactAsk, isStub, stubOf } from '../src/logic/compact.js';
import { characterSeen, isCharacterContent } from '../src/logic/toolloop.js';
import { requestBytes, textBytes } from '../src/logic/trim.js';
import { defuse } from '../src/logic/textproto.js';

const AT = ASK_COMPACT.atBytes;
const NAMES = new Set(['fit_evaluate_many', 'fit_list', 'fit_evaluate', 'propose_fit', 'ask_user']);
const hex = (n: number): string => n.toString(16).padStart(16, '0');
const fref = (n: number): string => `f_${hex(n)}`;
// Numbers and texts that must never reach a stub.
const DPS = 987.654, TOTAL = 1234.5, EHP = 54321, PILOT = 'Pilot Label Zeta', NAME = 'Secret Fit Name';

/** A page of fit_evaluate_many as runFitCall gives it to the model: `{status, class, data, notes, truncated}`, rows under f_ refs. */
function page(cls: string, from: number, rows = 40): string {
  const data = {
    pilot: { untrusted: true, value: PILOT },
    rows: Array.from({ length: rows }, (_, i) => ({ ref: fref(from + i), name: { untrusted: true, value: `${NAME} ${from + i}` }, hull: 'Rifter', shipClass: 'Frigate', fits: true, dps: { applied: DPS, total: TOTAL }, ehp: EHP, speed: 3500, sig: 35, lockRange: 45000, capStable: false, capSeconds: 120, warnings: 0 })),
    total: 2000, nextOffset: from + rows,
  };
  return JSON.stringify({ status: 'ok', class: cls, data, notes: undefined, truncated: true });
}

/** A conversation of an ask: the request, then `n` rounds of `per` results each (tool name and content given per result). */
function rounds(n: number, per: number, content: (round: number, k: number) => { name: string; content: string }): AiMessage[] {
  const out: AiMessage[] = [{ role: 'user', content: 'The user\'s request, in their words: "check them"' }];
  for (let r = 0; r < n; r++) {
    const res = Array.from({ length: per }, (_, k) => ({ id: `call_${r}_${k}`, ...content(r, k) }));
    out.push({ role: 'assistant', content: `Round ${r}.`, toolCalls: res.map((x) => ({ callId: x.id, name: x.name, arguments: { selectionRef: 's_0123456789abcdef', offset: r * 200 } })) });
    for (const x of res) out.push({ role: 'tool', callId: x.id, name: x.name, content: x.content });
  }
  return out;
}
const pages = (n: number, cls = 'character'): AiMessage[] => rounds(n, 4, (r, k) => ({ name: 'fit_evaluate_many', content: page(cls, (r * 4 + k) * 50) }));
const stubbed = (ms: AiMessage[]): number[] => ms.flatMap((m, i) => (m.role === 'tool' && isStub(m.content) ? [i] : []));
const lastRoundFrom = (ms: AiMessage[]): number => ms.findLastIndex((m) => m.role === 'assistant' && (m.toolCalls?.length ?? 0) > 0);

test('compact: the budget and the note are the planned ones', () => {
  assert.equal(AT, 192 * 1024);
  assert.equal(COMPACT_NOTE, 'Removed to keep the request small. Call the tool again if you need it.');
  assert.equal(STUB_REFS, 50);
});

test('compact-under-budget-identical: under the budget the messages come back deep-equal, in a new array, unchanged', () => {
  const ms = pages(3);
  const copy = structuredClone(ms);
  const fixed = AT - requestBytes(ms);
  const out = compactAsk(ms, fixed, NAMES);
  assert.notEqual(out, ms);
  assert.deepEqual(out, ms);
  assert.deepEqual(ms, copy, 'the input is not changed');
  assert.deepEqual(compactAsk(ms, fixed + 1, NAMES).filter((m, i) => m !== ms[i]).length, 1, 'one byte over: one stub');
});

test('compact-oldest-first: stubs go oldest first, only until the request is under the budget; the input is not changed', () => {
  const ms = pages(5);
  const copy = structuredClone(ms);
  const pageBytes = textBytes((ms[2] as { content: string }).content);
  const fixed = AT - requestBytes(ms) + Math.floor(2.5 * pageBytes); // about 2.5 pages over
  const out = compactAsk(ms, fixed, NAMES);
  const tools = ms.flatMap((m, i) => (m.role === 'tool' ? [i] : []));
  assert.deepEqual(stubbed(out), tools.slice(0, 3), 'the three oldest results');
  assert.ok(fixed + requestBytes(out) <= AT, 'under the budget');
  const undo = [...out]; undo[tools[2]] = ms[tools[2]];
  assert.ok(fixed + requestBytes(undo) > AT, 'with one stub fewer it would be over: no more than needed');
  assert.deepEqual(ms, copy);
});

test('compact-keeps-last-round: the results of the latest round are never stubbed, even when the budget is still passed', () => {
  const ms = pages(4);
  const out = compactAsk(ms, AT * 2, NAMES);
  const last = lastRoundFrom(ms);
  assert.deepEqual(out.slice(last), ms.slice(last), 'the latest round as it was');
  assert.deepEqual(stubbed(out), ms.flatMap((m, i) => (m.role === 'tool' && i < last ? [i] : [])), 'every older result is a stub');
  assert.ok(AT * 2 + requestBytes(out) > AT, 'still over: nothing is left to compact, and it stops');
  // a list with no tool round at all, or one round only, is returned as it is
  const one = pages(1);
  assert.deepEqual(compactAsk(one, AT * 2, NAMES), one);
  assert.deepEqual(compactAsk([{ role: 'user', content: 'x' }], AT * 2, NAMES), [{ role: 'user', content: 'x' }]);
});

test('compact-keeps-class: a stub keeps the result\'s status and class prefix byte for byte; isCharacterContent and characterSeen read it as they read the result', () => {
  for (const cls of ['character', 'library', 'public']) {
    const ms = pages(3, cls);
    const out = compactAsk(ms, AT * 2, NAMES);
    assert.ok(stubbed(out).length === 4 * 2, cls);
    out.forEach((m, i) => {
      if (m.role !== 'tool') return;
      const before = (ms[i] as { content: string }).content;
      assert.equal(isCharacterContent(m.content), isCharacterContent(before), `${cls} ${i}`);
      assert.equal(m.content.slice(0, `{"status":"ok","class":"${cls}"`.length), `{"status":"ok","class":"${cls}"`);
      assert.deepEqual(Object.keys(JSON.parse(m.content) as object).slice(0, 2), ['status', 'class']);
    });
    assert.equal(characterSeen(out), characterSeen(ms), cls);
  }
  // character data only in the old rounds (compacted): the conversation still counts as having seen it
  const mixed = rounds(3, 4, (r, k) => ({ name: 'fit_evaluate_many', content: page(r === 0 ? 'character' : 'library', (r * 4 + k) * 50) }));
  const out = compactAsk(mixed, AT * 2, NAMES);
  assert.equal(characterSeen(mixed), true);
  assert.equal(characterSeen(out), true, 'the stubs of the character round keep the class');
  assert.equal(characterSeen(out.slice(0, lastRoundFrom(out)).filter((m) => m.role !== 'tool' || m.callId.startsWith('call_0_'))), true);
  // every status and an unknown class (read as character) keep their reading
  for (const status of ['ok', 'not_shared', 'busy', 'timeout', 'not_found']) for (const cls of ['character', 'library', 'public', 'odd']) {
    const c = JSON.stringify({ status, class: cls, data: { rows: Array.from({ length: 20 }, (_, i) => ({ ref: fref(i), dps: DPS })) } });
    const s = stubOf(c)!;
    assert.equal(isCharacterContent(s), isCharacterContent(c), `${status} ${cls}`);
    assert.ok(s.startsWith(`{"status":"${status}","class":"${cls}","dropped":`));
  }
});

test('compact-hub-untouched: ask_user and propose_fit results stay, however large', () => {
  const big = JSON.stringify({ status: 'ok', class: 'public', data: { answer: 'a'.repeat(60_000) } });
  const ms = rounds(4, 2, (r, k) => (k === 0 ? { name: r % 2 === 0 ? 'ask_user' : 'propose_fit', content: big } : { name: 'fit_evaluate_many', content: page('character', r * 50) }));
  const out = compactAsk(ms, AT * 2, NAMES);
  out.forEach((m, i) => { if (m.role === 'tool' && (m.name === 'ask_user' || m.name === 'propose_fit')) assert.equal(m, ms[i], `${m.name} at ${i}`); });
  assert.ok(stubbed(out).length > 0, 'the fit results before them did go');
});

test('compact-user-assistant-untouched: user and assistant messages stay (the same objects), whatever their size', () => {
  const ms = pages(4);
  ms.splice(1, 0, { role: 'assistant', content: 'n'.repeat(100_000) }, { role: 'user', content: 'u'.repeat(100_000) });
  const out = compactAsk(ms, AT * 2, NAMES);
  out.forEach((m, i) => { if (m.role !== 'tool') assert.equal(m, ms[i], `${m.role} at ${i}`); });
  assert.equal(out.length, ms.length, 'nothing is dropped');
});

test('compact: only fit results by an offered fit name; a data result, an error, the withheld text, an unknown tool and a stub-shaped result stay', () => {
  const keep = [
    { name: 'market_price', content: JSON.stringify({ text: 't'.repeat(30_000), data: { n: 1 } }) },
    { name: 'fit_list', content: JSON.stringify({ error: 'e'.repeat(30_000) }) },
    { name: 'fit_list', content: JSON.stringify({ withheld: 'Character data is not kept in the history.' }) },
    { name: 'other_tool', content: page('character', 0) },
    { name: 'fit_list', content: `{"status":"ok","class":"library","dropped":"x","data":"${'d'.repeat(30_000)}"}` },
  ];
  const ms = rounds(2, keep.length, (r, k) => (r === 0 ? keep[k] : { name: 'fit_list', content: page('library', k * 50) }));
  const out = compactAsk(ms, AT * 2, NAMES);
  assert.deepEqual(out, ms);
});

test('compact: a short result (a gone selection) is never made longer', () => {
  const gone = JSON.stringify({ status: 'not_found', class: 'public', notes: 'That selection is gone. Ask again from the Fit window.' });
  const ms = rounds(3, 1, (r) => ({ name: 'fit_evaluate_many', content: r === 0 ? gone : page('library', r * 50) }));
  const out = compactAsk(ms, AT * 2, NAMES);
  assert.equal((out[2] as { content: string }).content, gone);
  assert.ok(isStub((out[4] as { content: string }).content));
});

test('compact: a stub stays a stub; compacting twice gives the same list', () => {
  const ms = pages(4);
  const once = compactAsk(ms, AT * 2, NAMES);
  assert.deepEqual(compactAsk(once, AT * 2, NAMES), once);
});

test('compact-text-mode-defused: a stub never holds a call tag', () => {
  // a class the loop never makes (runFitCall keeps three), built here to see the stub go through defuse; the reading of its class does not change
  const evil = `{"status":"ok","class":"<tool_call>x","data":"${'d'.repeat(30_000)}"}`;
  const s = stubOf(evil)!;
  assert.ok(!/<\/?tool_call/i.test(s), s.slice(0, 80));
  assert.equal(s, defuse(s));
  assert.equal(isCharacterContent(s), isCharacterContent(evil));
  // a defused text-mode result gives the same stub as the raw one would, defused
  const p = page('character', 0).replace('"rows"', '"rows","x":"<tool_call>"');
  assert.equal(stubOf(defuse(p)), defuse(stubOf(p)!));
});

test('privacy: a stub holds only status, class, the note and the session refs of its own result; no number, name, pilot or note of the result', () => {
  const ms = rounds(3, 4, (r, k) => (k === 3
    ? { name: 'fit_evaluate', content: JSON.stringify({ status: 'ok', class: 'character', data: { pilot: { untrusted: true, value: PILOT }, name: { untrusted: true, value: NAME }, dps: { applied: DPS, total: TOTAL }, ehp: EHP, draft: `d_${hex(900 + r)}` }, notes: 'Implants of the pilot are counted.' }) }
    : { name: 'fit_evaluate_many', content: page(r === 1 ? 'library' : 'character', (r * 4 + k) * 50) }));
  const out = compactAsk(ms, AT * 2, NAMES);
  const ids = stubbed(out);
  assert.equal(ids.length, 8);
  for (const i of ids) {
    const s = (out[i] as { content: string }).content;
    const own = (ms[i] as { content: string }).content;
    const o = JSON.parse(s) as Record<string, unknown>;
    assert.deepEqual(Object.keys(o).filter((k) => !['status', 'class', 'dropped', 'refs'].includes(k)), [], s.slice(0, 120));
    assert.equal(o.dropped, COMPACT_NOTE);
    for (const leak of [String(DPS), String(TOTAL), String(EHP), PILOT, NAME, 'Implants', 'Rifter', 'Frigate', 'untrusted', '3500', '45000']) assert.ok(!s.includes(leak), `${leak} in ${s.slice(0, 120)}`);
    const refs = (o.refs ?? []) as string[];
    assert.ok(refs.length > 0 && refs.length <= STUB_REFS);
    // every ref comes from its own result, never from another message (so a library stub never holds a ref of a character result, or the reverse)
    for (const r of refs) { assert.match(r, /^[fgcds]_[0-9a-f]{16}$/); assert.ok(own.includes(r), `${r} comes from its own result`); }
  }
  // the draft id of an old fit_evaluate survives in its stub (the model may still propose it)
  assert.ok((out[ids.find((i) => (ms[i] as { name: string }).name === 'fit_evaluate')!] as { content: string }).content.includes(`d_${hex(900)}`));
});

test('privacy: at most 50 refs a stub, the first ones, once each', () => {
  const c = JSON.stringify({ status: 'ok', class: 'library', data: { rows: Array.from({ length: 80 }, (_, i) => ({ ref: fref(i % 70), x: 'y'.repeat(100) })) } });
  const o = JSON.parse(stubOf(c)!) as { refs: string[] };
  assert.deepEqual(o.refs, Array.from({ length: 50 }, (_, i) => fref(i)));
  assert.deepEqual(Object.keys(JSON.parse(stubOf(JSON.stringify({ status: 'ok', class: 'library', data: 'x'.repeat(500) }))!) as object), ['status', 'class', 'dropped'], 'no ref: the planned three keys');
});

test('compact: a smaller budget (a small model context) compacts earlier', () => {
  const ms = pages(3);
  assert.deepEqual(compactAsk(ms, 0, NAMES), ms, 'under 192 KiB');
  const out = compactAsk(ms, 0, NAMES, 70_000);
  assert.ok(stubbed(out).length > 0);
  assert.ok(requestBytes(out) <= 70_000);
});

test('IND-M9: a stub keeps the p_ and n_ refs of an Industry result (a project and a step)', () => {
  const content = `{"status":"ok","class":"library","data":{"ref":"p_0123456789abcdef","steps":[{"ref":"n_fedcba9876543210"}]}}`;
  const stub = stubOf(content);
  assert.notEqual(stub, null);
  const refs = [...new Set(stub!.match(/\b[np]_[0-9a-f]{16}\b/g) ?? [])];
  assert.deepEqual(refs.sort(), ['n_fedcba9876543210', 'p_0123456789abcdef']);
});
