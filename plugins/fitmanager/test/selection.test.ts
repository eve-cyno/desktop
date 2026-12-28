// Privacy of the selection ref: an ask over 50 fits sends ONE `s_` ref; fit_evaluate_many reads it in pages of up to 50 fits, cut at 12,000 characters (about 44 rows), each read starting at the previous page's nextOffset. Through the
// service: the ref is bound to its ask and its consumer, dies with the ask (Cancel, done, failed, forget, eviction), cannot be read by another consumer or after its ask, names
// only its own fits, and every owner in it is recorded for the rule on model-made results (over-attribution, fails closed). Fixture ids and names only.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFakeEngine, type FakeEngine } from '../src/engine/fake.js';
import type { Proposal } from '../src/logic/proposals.js';
import { createFitService } from '../src/service/handlers.js';
import { createSessionRefs } from '../src/service/refs.js';
import { createScratch } from '../src/service/scratch.js';
import { createShareGate } from '../src/service/share.js';
import type { ToolResult } from '../src/service/types.js';
import { makeHostStore } from './harness.js';
import { CHAR_A, CHAR_B, esiEntry, leaksCharacter, localEntry, resetCounter } from './storefixtures.js';

const here = dirname(fileURLToPath(import.meta.url));
const eft = readFileSync(join(here, '..', '..', 'test', 'fixtures', 'eft', 'single-rifter.eft'), 'utf8');
const AI = 'dev.synthetic.consumer';
const OTHER = 'dev.synthetic.other';
const OK = { builtIn: true };
const NOT_SHARED = { status: 'invalid', reason: 'Share this character in Fit manager first.' };
const GONE = { status: 'not_found', class: 'public', notes: 'That selection is gone. Ask again from the Fit window.' };
type Page = { rows: Array<{ ref: string; error?: string }>; total: number; nextOffset?: number };

/** 55 local fits, then an in-game fit of A and one of B (indexes 55 and 56): the first page of 50 holds neither held fit. */
async function env(o: { wrap?: (engine: FakeEngine) => FakeEngine } = {}) {
  resetCounter();
  const store = await makeHostStore();
  const fake = createFakeEngine();
  const engine = o.wrap ? o.wrap(fake) : fake;
  const parsed = (await engine.parse(eft)).fits[0]!.fit;
  const locals = Array.from({ length: 55 }, (_, i) => { const x = localEntry(`Bulk ${i}`); return { ...x, row: { ...x.row, hullTypeId: parsed.hullTypeId }, body: { ...x.body, fit: parsed } }; });
  const held = [esiEntry(CHAR_A.id, 11), esiEntry(CHAR_B.id, 12)].map((x) => ({ ...x, row: { ...x.row, hullTypeId: parsed.hullTypeId }, body: { ...x.body, fit: parsed } }));
  await store.put([...locals, ...held]);
  const refs = createSessionRefs();
  const share = createShareGate({ refs, labelOf: (id) => (id === CHAR_A.id ? 'Pilot Alpha Label' : id === CHAR_B.id ? 'Pilot Beta Label' : null) });
  const scratch = createScratch({ store });
  const events: Array<{ proposal: Proposal }> = [];
  let n = 0;
  const svc = createFitService({
    engine, store, refs, share, scratch, skillsFor: async () => ({ kind: 'allZero' }), now: () => new Date(Date.parse('2026-11-13T12:00:00.000Z')), newId: () => `prop-${++n}`,
    onProposal: (e) => { events.push(e); },
  });
  const ids = [...locals.map((x) => x.row.id), held[0]!.row.id, held[1]!.row.id];
  const ownerOf = (id: string): number | null => (id === held[0]!.row.id ? CHAR_A.id : id === held[1]!.row.id ? CHAR_B.id : null);
  const select = (list: readonly string[] = ids): string => refs.selectionRef(list.map((id) => ({ id, owner: ownerOf(id) })));
  const read = (args: Record<string, unknown>, consumer = AI): Promise<ToolResult> => svc.toolsCall({ tool: 'fit_evaluate_many', args }, consumer, OK);
  const submit = (askId: string, p: Record<string, unknown> = {}) => svc.proposalSubmit({ title: 'Cheaper brawl', kind: 'edit', eft, skillRef: 'allV', askId, ...p }, AI, OK);
  return { store, refs, share, svc, events, ids, select, read, submit, held: { a: held[0]!.row.id, b: held[1]!.row.id } };
}

describe('the selection ref is bound to its ask and its consumer', () => {
  test('the ask\'s consumer reads it; another consumer gets the same bytes as an unknown ref; the result holds no id', async () => {
    const e = await env();
    const s = e.select();
    e.svc.asks.register('ask-1', { consumer: AI, selectionRef: s });
    const r = await e.read({ selectionRef: s, offset: 0 });
    assert.equal(r.status, 'ok'); assert.equal((r.data as Page).total, 57); assert.equal((r.data as Page).nextOffset, 50);
    assert.deepEqual(await e.read({ selectionRef: s }, OTHER), GONE);
    assert.deepEqual(await e.read({ selectionRef: 's_ffffffffffffffff' }), GONE);
    const text = JSON.stringify(r);
    for (const id of e.ids) assert.ok(!text.includes(`"${id}"`), 'a store id');
    assert.deepEqual(leaksCharacter(r), []);
    assert.ok(!/ownerKey|char:|"skills"|"levels"|implant|selectionRef/i.test(text), 'no owner key, skill or implant data; the ref is not echoed');
  });

  test('it expires with the ask: Cancel (end), done, failed, forget and eviction each make it gone at once, and drop it from the table', async () => {
    for (const how of ['end', 'done', 'failed', 'forget', 'evict'] as const) {
      const e = await env();
      const s = e.select();
      e.svc.asks.register('ask-1', { consumer: AI, selectionRef: s });
      assert.equal((await e.read({ selectionRef: s })).status, 'ok', how);
      if (how === 'end') e.svc.asks.end('ask-1');
      else if (how === 'forget') e.svc.asks.forget('ask-1');
      else if (how === 'evict') for (let i = 0; i < 50; i++) e.svc.asks.register(`ask-x${i}`, { consumer: AI });
      else assert.deepEqual(await e.svc.askUpdate({ askId: 'ask-1', state: how, ...(how === 'done' ? { answer: 'x' } : { reason: 'x' }) }, AI, OK), { status: 'ok' });
      assert.deepEqual(await e.read({ selectionRef: s }), GONE, how);
      assert.equal(e.refs.selection(s), null, `${how}: the table forgot it`);
    }
  });

  test('it cannot be replayed in a later ask: the next ask gets its own ref, the old one stays gone even when the next ask names it', async () => {
    const e = await env();
    const s1 = e.select();
    e.svc.asks.register('ask-1', { consumer: AI, selectionRef: s1 });
    await e.svc.askUpdate({ askId: 'ask-1', state: 'done', answer: 'x' }, AI, OK);
    const s2 = e.select();
    assert.notEqual(s1, s2);
    e.svc.asks.register('ask-2', { consumer: AI, selectionRef: s1 });
    assert.deepEqual(await e.read({ selectionRef: s1 }), GONE);
    e.svc.asks.register('ask-2', { consumer: AI, selectionRef: s2 });
    assert.equal((await e.read({ selectionRef: s2 })).status, 'ok');
    assert.deepEqual(await e.read({ selectionRef: s1 }), GONE);
  });

  test('a ref bound to an open ask is not taken over by another ask that names it; it still dies with its own ask', async () => {
    const e = await env();
    const s = e.select();
    e.svc.asks.register('ask-1', { consumer: AI, selectionRef: s });
    e.svc.asks.register('ask-2', { consumer: OTHER, selectionRef: s });
    assert.deepEqual(await e.read({ selectionRef: s }, OTHER), GONE, 'the other consumer\'s ask did not bind it');
    assert.equal((await e.read({ selectionRef: s })).status, 'ok');
    e.svc.asks.end('ask-1');
    assert.deepEqual(await e.read({ selectionRef: s }), GONE);
    assert.deepEqual(await e.read({ selectionRef: s }, OTHER), GONE);
  });

  test('a ref minted for an askStart that has not answered yet answers (the first call can beat the register); the ask that registers it then owns it', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    const s = e.select();
    const early = await e.read({ selectionRef: s, offset: 50 });
    assert.equal(early.status, 'ok'); assert.equal(early.class, 'character');
    e.svc.asks.register('ask-1', { consumer: AI, selectionRef: s });
    assert.deepEqual(await e.read({ selectionRef: s }, OTHER), GONE);
    assert.equal((await e.submit('ask-1')).status, 'queued');
    assert.deepEqual([...e.events[0]!.proposal.heldBy!].sort(), [CHAR_A.id, CHAR_B.id], 'the early read belongs to the ask');
  });

  test('the pending window (README residual): before the register, any built-in consumer holding the token is answered; after it, only the ask\'s consumer', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    const s = e.select();
    const other = await e.read({ selectionRef: s, offset: 50 }, OTHER);
    assert.equal(other.status, 'ok'); assert.equal(other.class, 'character'); assert.equal((other.data as Page).rows.length, 7);
    e.svc.asks.register('ask-1', { consumer: AI, selectionRef: s });
    assert.deepEqual(await e.read({ selectionRef: s, offset: 50 }, OTHER), GONE);
    assert.equal((await e.read({ selectionRef: s, offset: 50 })).status, 'ok');
  });

  test('a fit deleted during the ask is a not_found row; the page keeps its place and the total', async () => {
    const e = await env();
    const s = e.select();
    e.svc.asks.register('ask-1', { consumer: AI, selectionRef: s });
    await e.store.remove([e.ids[3]!]);
    const r = await e.read({ selectionRef: s });
    const d = r.data as Page;
    assert.equal(r.status, 'ok'); assert.equal(d.total, 57); assert.equal(d.rows.length, 50); assert.equal(d.nextOffset, 50);
    assert.deepEqual(d.rows[3], { ref: e.refs.fitRef(e.ids[3]!), error: 'not_found' });
    assert.equal(d.rows[4]!.error, undefined);
  });

  test('an ask that ends during a page read: the page started live and answers; its read is attributed from the selection taken before the call (owners A, not every shared pilot); then the ref is gone', async () => {
    let hold: (() => void) | null = null; let reached: (() => void) | null = null;
    const atEngine = new Promise<void>((r) => { reached = r; });
    const gate = new Promise<void>((r) => { hold = r; });
    const e = await env({ wrap: (eng) => ({ ...eng, evaluate: async (...x: Parameters<FakeEngine['evaluate']>) => { reached!(); await gate; return eng.evaluate(...x); } }) });
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    const s = e.select([...e.ids.slice(0, 55), e.held.a]);
    e.svc.asks.register('ask-1', { consumer: AI, selectionRef: s });
    const reading = e.read({ selectionRef: s, offset: 50 });
    await atEngine;
    await e.svc.askUpdate({ askId: 'ask-1', state: 'done', answer: 'x' }, AI, OK);
    hold!();
    const r = await reading;
    assert.equal(r.status, 'ok'); assert.equal(r.class, 'character'); assert.equal((r.data as Page).rows.length, 6);
    assert.deepEqual(await e.read({ selectionRef: s, offset: 50 }), GONE);
    // the read had no open ask left: it waits for the next ask of the consumer (EARLY_MS), which is then tied to A alone
    e.svc.asks.register('ask-2', { consumer: AI });
    assert.equal((await e.submit('ask-2')).status, 'queued');
    assert.deepEqual(e.events[0]!.proposal.heldBy, [CHAR_A.id]);
  });

  test('a forged ref named at register binds nothing; the service checks the offset range itself', async () => {
    const e = await env();
    e.svc.asks.register('ask-1', { consumer: AI, selectionRef: 's_0123456789abcdef' });
    assert.deepEqual(await e.read({ selectionRef: 's_0123456789abcdef' }), GONE);
    const s = e.select();
    e.svc.asks.register('ask-2', { consumer: AI, selectionRef: s });
    for (const offset of [-1, 2000, 1.5]) assert.equal((await e.read({ selectionRef: s, offset })).status, 'invalid_args', String(offset));
    assert.equal((await e.read({ selectionRef: s, fitRefs: [e.refs.fitRef(e.ids[0]!)] })).status, 'invalid_args');
  });
});

describe('rule M1 over a selection', () => {
  test('selection-m1-whole: a character page that holds neither held fit records BOTH owners (over-attribution); the proposal is tied to A and B', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    const s = e.select();
    e.svc.asks.register('ask-1', { consumer: AI, selectionRef: s });
    const r = await e.read({ selectionRef: s, offset: 0, characterRef: e.refs.charRef(CHAR_A.id) });
    assert.equal(r.class, 'character');
    const rows = (r.data as Page).rows.map((x) => x.ref);
    assert.ok(!rows.includes(e.refs.fitRef(e.held.a)) && !rows.includes(e.refs.fitRef(e.held.b)), 'the page holds neither held fit');
    assert.equal((await e.submit('ask-1')).status, 'queued');
    assert.deepEqual([...e.events[0]!.proposal.heldBy!].sort(), [CHAR_A.id, CHAR_B.id]);
  });

  test('owners the Fit window got wrong (none given): the page\'s own held fits are still recorded from their owner keys in the store', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    const s = e.refs.selectionRef(e.ids.map((id) => ({ id, owner: null })));
    assert.deepEqual([...e.refs.selection(s)!.owners], []);
    e.svc.asks.register('ask-1', { consumer: AI, selectionRef: s });
    const r = await e.read({ selectionRef: s, offset: 50, characterRef: e.refs.charRef(CHAR_A.id) });
    assert.equal(r.class, 'character');
    assert.equal((await e.submit('ask-1')).status, 'queued');
    assert.deepEqual([...e.events[0]!.proposal.heldBy!].sort(), [CHAR_A.id, CHAR_B.id], 'B is on the page; the store names it though the window did not');
  });

  test('a library page records nothing (no character data was handed over); the held page then records every owner', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    const s = e.select();
    e.svc.asks.register('ask-1', { consumer: AI, selectionRef: s });
    assert.equal((await e.read({ selectionRef: s })).class, 'library');
    assert.equal((await e.submit('ask-1')).status, 'queued');
    assert.equal(e.events[0]!.proposal.heldBy, undefined, 'a library read leaves no owner');
    assert.equal((await e.read({ selectionRef: s, offset: 50 })).class, 'character');
    assert.equal((await e.submit('ask-1')).status, 'queued');
    assert.deepEqual([...e.events[1]!.proposal.heldBy!].sort(), [CHAR_A.id, CHAR_B.id]);
  });

  test('a character unshared during the ask: its rows say not_shared, M1 still records it, and the next proposal is refused (fails closed)', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    const s = e.select();
    e.svc.asks.register('ask-1', { consumer: AI, selectionRef: s });
    e.share.unshare(CHAR_B.id);
    const r = await e.read({ selectionRef: s, offset: 50 });
    assert.equal(r.class, 'character');
    assert.deepEqual((r.data as Page).rows.at(-1), { ref: e.refs.fitRef(e.held.b), error: 'not_shared' });
    assert.deepEqual(await e.submit('ask-1'), NOT_SHARED);
    assert.equal(e.events.length, 0);
  });

  test('selection-proposal-refs: an s_ ref among AI Chat\'s characterRefs leads to the selection\'s owners only, not to every shared pilot', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    const onlyA = e.select([...e.ids.slice(0, 55), e.held.a]);
    e.svc.asks.register('ask-1', { consumer: AI, selectionRef: onlyA });
    assert.equal((await e.submit('ask-1', { characterRefs: [onlyA] })).status, 'queued');
    assert.deepEqual(e.events[0]!.proposal.heldBy, [CHAR_A.id]);
  });
});
