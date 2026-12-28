// Privacy (proposals): a proposal made in an ask that read ANY character result is tied to EVERY pilot whose data the ask read. Fit records the pilots
// itself, on the consumer's open ask, in toolsCall (a typed name leaves no token in a result; AI Chat's characterRefs are a bonus, capped at 64). One pilot: stored as ever
// (owner column, the host deletes it on removal). Two or more pilots: page memory only, never in either store (the host deletes by ONE owner column; the page stops on every removal).
// No real id or name: fixtures only.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFakeEngine } from '../src/engine/fake.js';
import { KEEP_MS, add, cleanHeldBy, clean, ownerOf, prune, tiedTo, tiedToAbsent, type Proposal } from '../src/logic/proposals.js';
import { createFitService } from '../src/service/handlers.js';
import { createSessionRefs } from '../src/service/refs.js';
import { createScratch } from '../src/service/scratch.js';
import { createShareGate } from '../src/service/share.js';
import { backends, makeHostStore, probe } from './harness.js';
import { CHAR_A, CHAR_B, body, esiEntry, fit, localEntry, resetCounter } from './storefixtures.js';

const here = dirname(fileURLToPath(import.meta.url));
const eft = readFileSync(join(here, '..', '..', 'test', 'fixtures', 'eft', 'single-rifter.eft'), 'utf8');
const AI = 'dev.synthetic.consumer';
const OK = { builtIn: true };
const NOT_SHARED = { status: 'invalid', reason: 'Share this character in Fit manager first.' };
const LABEL_A = 'Pilot Alpha Label';

async function env() {
  resetCounter();
  const store = await makeHostStore();
  const engine = createFakeEngine();
  const parsed = (await engine.parse(eft)).fits[0]!.fit;
  const inGame = esiEntry(CHAR_A.id, 11);
  const local = localEntry('Local rifter');
  await store.put([{ ...inGame, row: { ...inGame.row, hullTypeId: parsed.hullTypeId }, body: { ...inGame.body, fit: parsed } }, { ...local, body: { ...local.body, fit: parsed } }]);
  const refs = createSessionRefs();
  const share = createShareGate({ refs, labelOf: (id) => (id === CHAR_A.id ? LABEL_A : id === CHAR_B.id ? 'Pilot Beta Label' : null) });
  const scratch = createScratch({ store });
  const time = { ms: Date.parse('2026-11-11T12:00:00.000Z') };
  const events: Array<{ proposal: Proposal; removedOldest: boolean; dropped: string[] }> = [];
  let n = 0;
  const svc = createFitService({
    engine, store, refs, share, scratch, skillsFor: async () => ({ kind: 'allZero' }), now: () => new Date(time.ms), newId: () => `prop-${++n}`,
    characterByName: (name) => (name.trim().toLowerCase() === CHAR_A.name.toLowerCase() ? CHAR_A.id : name.trim().toLowerCase() === CHAR_B.name.toLowerCase() ? CHAR_B.id : null),
    onProposal: (e) => { events.push(e); },
  });
  svc.asks.register('ask-1', { consumer: AI });
  const submit = (p: Record<string, unknown>) => svc.proposalSubmit({ title: 'Cheaper brawl', kind: 'edit', eft, skillRef: 'allV', askId: 'ask-1', ...p }, AI, OK);
  const call = (tool: string, args: Record<string, unknown> = {}) => svc.toolsCall({ tool, args }, AI, OK);
  return { store, refs, share, scratch, svc, submit, call, events, time, ids: { inGame: inGame.row.id, local: local.row.id } };
}
type Env = Awaited<ReturnType<typeof env>>;
const owners = async (e: Env): Promise<unknown[]> => (await probe(e.store).tables()).proposals!.map((r) => r.owner);
const stored = async (e: Env): Promise<number> => (await probe(e.store).tables()).proposals!.length;
/** the fit of the pilot A read by ref (a library fit of an in-game pilot: class character) */
const readA = (e: Env) => e.call('fit_get', { fitRef: e.refs.fitRef(e.ids.inGame) });
/** a skill gap for B by the typed name: the result carries `pilot: label` and no c_ token */
const readBByName = (e: Env) => e.call('character_skill_gaps', { characterRef: CHAR_B.name, fitRef: e.refs.fitRef(e.ids.local) });

describe('an ask that read character data: tied to every pilot it read; one pilot is stored, two or more stay in page memory', () => {
  test('ask for A, then a typed-name skill gap for B (no token in its result): tied to A and B though AI Chat sent only A; not in the store; in the dock event', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    assert.equal((await readA(e)).class, 'character');
    const gap = await readBByName(e);
    assert.equal(gap.class, 'character');
    assert.ok(!JSON.stringify(gap).match(/\bc_[0-9a-f]{16}\b/), 'the typed-name result holds no character token');
    const r = await e.submit({ title: `${LABEL_A} special`, characterRefs: [e.refs.charRef(CHAR_A.id)] });
    assert.equal(r.status, 'queued');
    assert.equal(e.events.length, 1);
    assert.deepEqual(e.events[0]!.proposal.heldBy, [CHAR_A.id, CHAR_B.id]);
    assert.deepEqual(e.events[0]!.proposal.skill, { kind: 'allV' });
    assert.ok(e.events[0]!.proposal.title.includes(LABEL_A), 'an owned row keeps labels');
    assert.equal(await stored(e), 0, 'a row tied to two pilots is never written to a store');
    assert.deepEqual(await e.store.proposals.list(), []);
  });
  test('the recorded pilots alone suffice: no characterRefs at all (AI Chat sent none) still ties A and B', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    await readA(e); await readBByName(e);
    assert.equal((await e.submit({})).status, 'queued');
    assert.deepEqual(e.events[0]!.proposal.heldBy, [CHAR_A.id, CHAR_B.id]);
  });
  test('fit_evaluate_many: a batch holding only A\'s in-game fit ties the row to A alone, not to every shared pilot (the fitRefs read, M1)', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    const held = await e.call('fit_evaluate_many', { fitRefs: [e.refs.fitRef(e.ids.local), e.refs.fitRef(e.ids.inGame)] });
    assert.equal(held.class, 'character');
    assert.equal((await e.submit({})).status, 'queued');
    assert.deepEqual(e.events[0]!.proposal.heldBy, [CHAR_A.id]);
  });
  test('fit_evaluate_many: a typed-name characterRef alone ties the row to B; a library-only batch records no pilot and stays library', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    assert.equal((await e.call('fit_evaluate_many', { fitRefs: [e.refs.fitRef(e.ids.local)] })).class, 'library');
    const typed = await e.call('fit_evaluate_many', { fitRefs: [e.refs.fitRef(e.ids.local)], characterRef: CHAR_B.name });
    assert.equal(typed.class, 'character');
    assert.equal((await e.submit({})).status, 'queued');
    assert.deepEqual(e.events[0]!.proposal.heldBy, [CHAR_B.id]);
  });
  test('more than 64 refs (the cap of AI Chat and of Fit): the pilot past the cap is still tied, from what Fit recorded', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    await readA(e); await readBByName(e);
    const junk = Array.from({ length: 64 }, (_, i) => `f_${i.toString(16).padStart(16, '0')}`);
    assert.equal((await e.submit({ characterRefs: [...junk, e.refs.charRef(CHAR_B.id)] })).status, 'queued');
    assert.deepEqual(e.events[0]!.proposal.heldBy, [CHAR_A.id, CHAR_B.id]);
  });
  test('fit_list pages that fill the cap with fit tokens: the unfiltered list read every shared pilot, so the row is tied to both', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    assert.equal((await e.call('fit_list', {})).class, 'character');
    const fillers = Array.from({ length: 64 }, (_, i) => `f_${i.toString(16).padStart(16, '0')}`);
    await e.submit({ characterRefs: fillers });
    assert.deepEqual(e.events[0]!.proposal.heldBy, [CHAR_A.id, CHAR_B.id]);
  });
  test('a character-class call whose pilots cannot be told (a batch status by job id) ties the row to ALL shared pilots; never NULL', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    const j = await e.call('fit_batch_start', { kind: 'convert', fitRefs: [e.refs.fitRef(e.ids.local)], hulls: ['Slasher'], characterRef: e.refs.charRef(CHAR_A.id) });
    assert.equal(j.status, 'ok');
    const st = await e.call('fit_batch_status', { jobId: (j.data as { jobId: string }).jobId });
    assert.equal(st.class, 'character');
    await e.submit({});
    assert.deepEqual(e.events[0]!.proposal.heldBy, [CHAR_A.id, CHAR_B.id]);
  });
  test('tokens that lead to no pilot and nothing recorded (AI Chat saw character data): tied to every shared pilot; with none shared it is refused, never NULL-owner', async () => {
    const e = await env();
    assert.deepEqual(await e.submit({ characterRefs: [] }), NOT_SHARED);
    assert.deepEqual(await e.submit({ characterRefs: ['f_0000000000000000'] }), NOT_SHARED);
    assert.equal(e.events.length, 0);
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    assert.equal((await e.submit({ characterRefs: [] })).status, 'queued');
    assert.deepEqual(e.events[0]!.proposal.heldBy, [CHAR_A.id, CHAR_B.id]);
  });
  test('only the open asks of the calling consumer record; a call of another consumer, or before the ask, adds nothing', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    await e.svc.toolsCall({ tool: 'fit_get', args: { fitRef: e.refs.fitRef(e.ids.inGame) } }, 'dev.other.consumer', OK);
    assert.equal((await e.submit({})).status, 'queued');
    assert.equal(e.events[0]!.proposal.heldBy, undefined);
    assert.deepEqual(await owners(e), [null]);
  });
  test('H1: a job of B (started elsewhere) read by status, then B is unshared before the proposal: refused, never saved as a row of A alone', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    const j = await e.svc.toolsCall({ tool: 'fit_batch_start', args: { kind: 'convert', fitRefs: [e.refs.fitRef(e.ids.local)], hulls: ['Slasher'], characterRef: e.refs.charRef(CHAR_B.id) } }, 'dev.other.consumer', OK);
    assert.equal(j.status, 'ok');
    assert.equal((await e.call('fit_batch_status', { jobId: (j.data as { jobId: string }).jobId })).class, 'character');
    e.share.unshare(CHAR_B.id);
    assert.deepEqual(await e.submit({}), NOT_SHARED);
    assert.equal(await stored(e), 0); assert.equal(e.events.length, 0);
  });
  test('M1/P1: an ask taken up after a reload whose AI Chat side saw character data is refused for every proposal (what it read before the reload is unknown), whoever is shared now', async () => {
    const e = await env();
    e.svc.asks.register('ask-2', { consumer: AI, resumed: true });          // the page reloaded: nobody is shared, the record is empty
    e.share.share(CHAR_A.id);                                                // the user shares A afterwards
    await readA(e);
    assert.deepEqual(await e.submit({ askId: 'ask-2', characterRefs: ['c_0000000000000000'] }), NOT_SHARED);
    assert.deepEqual(await e.submit({ askId: 'ask-2', characterRefs: [] }), NOT_SHARED);
    assert.equal(e.events.length, 0); assert.equal(await stored(e), 0);
  });
  test('M1: a resumed ask that never saw character data (no characterRefs) is unaffected: a NULL-owner row', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    e.svc.asks.register('ask-2', { consumer: AI, resumed: true });
    assert.equal((await e.submit({ askId: 'ask-2' })).status, 'queued');
    assert.deepEqual(await owners(e), [null]);
  });
  test('P2: an ask registered while a read is still being attributed gets that read (the open asks are taken after the lookup)', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    e.svc.asks.end('ask-1');
    const real = e.store.rowsByIds.bind(e.store);
    let calls = 0; let release!: () => void; const gate = new Promise<void>((r) => { release = r; }); let held!: () => void; const reached = new Promise<void>((r) => { held = r; });
    e.store.rowsByIds = async (ids) => { if (++calls === 2) { held(); await gate; } return real(ids); };       // the 2nd read is the attribution of the call
    const pending = readA(e);
    await reached;
    e.svc.asks.register('ask-p2', { consumer: AI });
    release(); await pending;
    assert.equal((await e.submit({ askId: 'ask-p2' })).status, 'queued');
    assert.deepEqual(e.events[0]!.proposal.heldBy, [CHAR_A.id]);
    assert.deepEqual(await owners(e), [CHAR_A.id]);
  });
  test('P3: a read with no ask open does not count against an ask started days later (library-only ask: not refused, NULL owner)', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    e.svc.asks.end('ask-1');
    await readA(e); await readBByName(e);
    e.time.ms += 3 * 24 * 3600 * 1000;
    e.svc.asks.register('ask-later', { consumer: AI });
    assert.equal((await e.submit({ askId: 'ask-later' })).status, 'queued');
    assert.deepEqual(await owners(e), [null]);
  });
  test('L1: reads that arrive before the ask is registered are kept for it', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    e.svc.asks.end('ask-1');
    await readA(e); await readBByName(e);
    e.svc.asks.register('ask-late', { consumer: AI });
    assert.equal((await e.submit({ askId: 'ask-late' })).status, 'queued');
    assert.deepEqual(e.events[0]!.proposal.heldBy, [CHAR_A.id, CHAR_B.id]);
    e.svc.asks.register('ask-next', { consumer: AI });
    await e.submit({ askId: 'ask-next' });
    assert.equal(e.events[1]!.proposal.heldBy, undefined, 'the early record is used once');
  });
  test('L1 window: a read 10000 ms before the ask is registered is tied to it (the limit is inclusive)', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    e.svc.asks.end('ask-1');
    await readA(e); await readBByName(e);
    e.time.ms += 10_000;
    e.svc.asks.register('ask-edge', { consumer: AI });
    assert.equal((await e.submit({ askId: 'ask-edge' })).status, 'queued');
    assert.deepEqual(e.events[0]!.proposal.heldBy, [CHAR_A.id, CHAR_B.id]);
  });
  test('L1 window: a read 10001 ms before the ask is registered is dropped (library-only ask: not refused, NULL owner)', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    e.svc.asks.end('ask-1');
    await readA(e); await readBByName(e);
    e.time.ms += 10_001;
    e.svc.asks.register('ask-old', { consumer: AI });
    assert.equal((await e.submit({ askId: 'ask-old' })).status, 'queued');
    assert.equal(e.events[0]!.proposal.heldBy, undefined);
    assert.deepEqual(await owners(e), [null]);
  });
  test('L3: a typed name for B with a ref to A\'s fit in one call: both are tied (only the typed-name lookup finds B)', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    const r = await e.call('character_skill_gaps', { characterRef: CHAR_B.name, fitRef: e.refs.fitRef(e.ids.inGame) });
    assert.equal(r.class, 'character');
    await e.submit({});
    assert.deepEqual(e.events[0]!.proposal.heldBy, [CHAR_A.id, CHAR_B.id]);
  });
  test('L2: a row in page memory is gone from the listing once it is 7 days old, without waiting for the next submit', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    await readA(e); await readBByName(e);
    await e.submit({});
    assert.equal(e.svc.memory.ids().length, 1);
    e.time.ms += KEEP_MS;
    assert.deepEqual(e.svc.memory.ids(), []);
  });
  test('ONE pilot read: stored as ever (owner column = that pilot, heldBy [pilot]); the host deletes it on removal of that pilot', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    await readA(e);
    assert.equal((await e.submit({ characterRefs: [e.refs.charRef(CHAR_A.id)] })).status, 'queued');
    assert.deepEqual(await owners(e), [CHAR_A.id]);
    assert.deepEqual((await e.store.proposals.list())[0]!.heldBy, [CHAR_A.id]);
    await probe(e.store).ownerDelete(CHAR_A.id);
    assert.equal(await stored(e), 0);
  });
  test('TWO pilots: not in the store; page memory holds it, the 50 cap and the 7-day expiry apply to it; a new service on the same store (a restart) has none', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    await readA(e); await readBByName(e);
    for (let i = 0; i < 51; i++) { e.time.ms += 1000; assert.equal((await e.submit({ title: `Row ${i}` })).status, 'queued'); }
    assert.equal(await stored(e), 0);
    const last = e.events.at(-1)!;
    assert.equal(last.removedOldest, true);
    assert.equal(last.dropped.length, 1);
    assert.equal(e.svc.memory.ids().length, 50);
    e.time.ms += KEEP_MS;                                                 // every earlier row is 7 days old; the new row alone stays
    await e.submit({ title: 'Fresh' });
    assert.equal(e.svc.memory.ids().length, 1);
    assert.equal(e.events.at(-1)!.dropped.length, 50);
  });
  test('Accept: the dock removes a memory row by id (service.memory.remove); the store is not asked', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    await readA(e); await readBByName(e);
    await e.submit({});
    const id = e.events[0]!.proposal.id;
    assert.deepEqual(e.svc.memory.ids(), [id]);
    assert.equal(e.svc.memory.remove(id), true);
    assert.equal(e.svc.memory.remove(id), false);
    assert.deepEqual(e.svc.memory.ids(), []);
  });
  test('a pilot the ask read who is no longer shared: refused (the data must not be kept)', async () => {
    const e = await env();
    e.share.share(CHAR_A.id); e.share.share(CHAR_B.id);
    await readA(e); await readBByName(e);
    e.share.unshare(CHAR_B.id);
    assert.deepEqual(await e.submit({}), NOT_SHARED);
    assert.equal(e.events.length, 0);
  });
  test('more than 64 ties are refused with the existing refusal text, not stored', async () => {
    const e = await env();
    for (let i = 0; i < 65; i++) e.share.share(80000000 + i);
    assert.deepEqual(await e.submit({ characterRefs: [] }), NOT_SHARED);
    assert.equal(e.events.length, 0);
    assert.equal(await stored(e), 0);
  });
  test('an ask WITHOUT character data keeps the NULL owner and strips every listed label', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    assert.equal((await e.submit({ title: `${LABEL_A} special` })).status, 'queued');
    const [p] = await e.store.proposals.list();
    assert.equal(p!.heldBy, undefined);
    assert.deepEqual(await owners(e), [null]);
    assert.ok(!JSON.stringify(p).includes(LABEL_A));
  });
  test('the model cannot send characterRefs of its own through a non-array: a bad value is treated as "saw some, no token"', async () => {
    const e = await env();
    e.share.share(CHAR_A.id);
    assert.equal((await e.submit({ characterRefs: 'c_0000000000000000' })).status, 'queued');
    assert.deepEqual((await e.store.proposals.list())[0]!.heldBy, [CHAR_A.id]);
  });
});

const sample = (id: string, held: number[] | undefined, createdAt = 1000): Proposal => clean({
  id, title: 't', kind: 'edit', body: body(`b-${id}`, 'n', fit(587, [3001])), skill: { kind: 'allV' }, consumer: AI, createdAt, ...(held ? { heldBy: held } : {}),
});

describe('the row goes when ANY pilot it is held by goes', () => {
  test('owner rule: held row owner is the first pilot; no heldBy and All V is NULL; a row older than this field reads as before', () => {
    assert.equal(ownerOf(sample('a', [CHAR_A.id, CHAR_B.id])), CHAR_A.id);
    assert.deepEqual(tiedTo(sample('a', [CHAR_A.id, CHAR_B.id])), [CHAR_A.id, CHAR_B.id]);
    assert.equal(ownerOf(sample('b', undefined)), null);
    const old = { id: 'o', title: 't', kind: 'edit', body: body('b', 'n', fit(587)), skill: { kind: 'character', characterId: CHAR_B.id }, consumer: AI, createdAt: 1 } as Proposal;
    assert.deepEqual(tiedTo(clean(old)), [CHAR_B.id]);
  });
  for (const [name, make] of backends) {
    for (const [label, gone, stays] of [['first pilot', CHAR_A.id, CHAR_B.id], ['second pilot', CHAR_B.id, CHAR_A.id]] as const) {
      test(`${name}: removal or Characters revoke of the ${label} deletes the row (host owner delete, then the start sweep); other rows stay`, async () => {
        const s = await make();
        const held = sample('held', [CHAR_A.id, CHAR_B.id]); const solo = sample('solo', [stays]); const none = sample('none', undefined);
        for (const p of [held, solo, none]) await s.proposals.put(p, ownerOf(p));
        await probe(s).ownerDelete(gone);                                   // the host's delete by owner column (removal and revoke are the same call)
        await s.purgeAbsentOwners([stays]);                                 // the plugin start that follows: characters.list() no longer has `gone`
        assert.deepEqual((await s.proposals.list()).map((p) => p.id).sort(), ['none', 'solo']);
      });
    }
    test(`${name}: with both pilots present nothing is deleted`, async () => {
      const s = await make(); const held = sample('held', [CHAR_A.id, CHAR_B.id]);
      await s.proposals.put(held, ownerOf(held));
      await s.purgeAbsentOwners([CHAR_A.id, CHAR_B.id]);
      assert.deepEqual((await s.proposals.list()).map((p) => p.id), ['held']);
    });
  }
  test('the 7-day TTL is unchanged for a held row', () => {
    const p = sample('held', [CHAR_A.id, CHAR_B.id], 1000);
    assert.equal(prune([p], 1000 + KEEP_MS - 1).length, 1);
    assert.equal(prune([p], 1000 + KEEP_MS).length, 0);
    const added = add([p], sample('new', undefined, 1000 + KEEP_MS), 1000 + KEEP_MS);
    assert.deepEqual(added.dropped, ['held']);
  });
});

describe('a stored heldBy is checked and fails CLOSED', () => {
  test('cleanHeldBy: absent is fine; an empty list, a list over 64, a non-integer or an unsafe integer is bad (never "no tie")', () => {
    assert.deepEqual(cleanHeldBy(undefined), { ok: true, ids: null });
    assert.deepEqual(cleanHeldBy([CHAR_A.id, CHAR_A.id, CHAR_B.id]), { ok: true, ids: [CHAR_A.id, CHAR_B.id] });
    assert.deepEqual(cleanHeldBy(Array.from({ length: 64 }, (_, i) => i + 1)).ok, true);
    for (const bad of [[], Array.from({ length: 65 }, (_, i) => i + 1), [CHAR_A.id, '7'], [1.5], [Number.MAX_SAFE_INTEGER + 2], 'x', {}, null]) assert.deepEqual(cleanHeldBy(bad), { ok: false }, JSON.stringify(bad));
  });
  test('clean() refuses a proposal with a bad heldBy; it never drops it to a NULL-owner row', () => {
    for (const bad of [[], Array.from({ length: 65 }, (_, i) => i + 1), [CHAR_A.id, 'x']]) assert.throws(() => sample('bad', bad as number[]));
  });
  test('the start sweep treats a stored row with an unusable heldBy as tied to an absent pilot (deleted)', () => {
    const ok = sample('ok', [CHAR_A.id]);
    const rotten = { ...sample('rotten', undefined), heldBy: [CHAR_A.id, 'x'] } as unknown as Proposal;
    const huge = { ...sample('huge', undefined), heldBy: Array.from({ length: 65 }, () => CHAR_A.id) } as unknown as Proposal;
    assert.deepEqual(tiedToAbsent([ok, rotten, huge], [CHAR_A.id, CHAR_B.id]), ['rotten', 'huge']);
  });
});
