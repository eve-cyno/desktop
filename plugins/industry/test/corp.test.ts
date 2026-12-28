// The corporation structures reader: characters to corporations, one page of each corporation's
// structures, every ESI field checked. ESI is faked per character and path; every answer is untrusted, so several tests feed it garbage.
// The readers store nothing but the assets reader's in-memory 404 note per corporation; a test that leaves one ends with a read that
// clears it. Asserts compare plain data, never a DOM node.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import { CORP_ASSET_PAGES_MAX, CORP_STRUCTURE_PAGES_MAX, CORP_STRUCTURE_ROWS_MAX, SERVICE_NAMES, readCorpFittings, readCorpStructures, resetReadersForTests, serviceTypeIds } from '../src/facilities/corp.js';

// The failed-answer window and the security cache are module state: each test starts with them empty, whatever ran before.
beforeEach(resetReadersForTests);
import type { CorpCatalog } from '../src/facilities/corp.js';
import { SERVICES } from '../src/facilities/services.js';
import { LABEL_MAX } from '../src/facilities/label.js';
import { FAILED_MAX, FAILED_WINDOW_MS, closeSlot, takeSlot } from '../src/facilities/budget.js';
import { validateFacility } from '../src/store/validate.js';
import type { Lane } from '../src/prices/gateway.js';

const JITA = 30000142; // high
const AMAMAKE = 30002537; // low
const WH = 31000123;
const RAITARU = 35825; // catalog
const ASTRAHUS = 35832; // UPWELL_HULLS
const ANSIBLEX = 35841; // a jump gate: neither list
const CORP = 98000001;
const CORP2 = 98000002;
const NPC_CORP = 1000125;
const S1 = 1_035_000_000_001;
const S2 = 1_035_000_000_002;

const catalog: CorpCatalog = { structures: [{ typeId: RAITARU }] };

type Answer =
  | { status: number; body?: unknown; pages?: number | null; lastModified?: number | null; expiresAt?: number | null; fromCache?: boolean }
  | { throw: string; message?: string };
type Call = { lane: Lane; characterId: number; path: string; query?: unknown };

/** A fake gateway: `answers` keyed by `<characterId> <path>`; a path with no entry answers 404. */
function fakeEsi(answers: Record<string, Answer>) {
  const calls: Call[] = [];
  return {
    calls,
    async get(lane: Lane, p: EsiGetParams): Promise<EsiResult> {
      calls.push({ lane, characterId: p.characterId, path: p.path, ...(p.query === undefined ? {} : { query: p.query }) });
      const a = answers[`${p.characterId} ${p.path}`];
      if (a && 'throw' in a) throw Object.assign(new Error(a.message ?? a.throw), { code: a.throw });
      return { status: a?.status ?? 404, body: a?.body ?? null, pages: a && a.pages !== undefined ? a.pages : 1, lastModified: null, etag: null, expiresAt: null, fromCache: false };
    },
  };
}

const member = (charId: number, corporationId: number): Record<string, Answer> => ({
  [`${charId} /characters/${charId}`]: { status: 200, body: { name: `Pilot ${charId}`, corporation_id: corporationId } },
});
const structures = (charId: number, corporationId: number, a: Answer): Record<string, Answer> => ({
  [`${charId} /corporations/${corporationId}/structures`]: a,
});
const row = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  structure_id: S1, corporation_id: CORP, type_id: RAITARU, system_id: JITA, name: 'Jita - Home Raitaru', state: 'shield_vulnerable',
  profile_id: 1, services: [{ name: 'Manufacturing (Standard)', state: 'online' }], ...over,
});

test('import from a faked answer', async () => {
  const esi = fakeEsi({
    ...member(1, CORP),
    ...structures(1, CORP, { status: 200, body: [row(), row({ structure_id: S2, type_id: ASTRAHUS, system_id: AMAMAKE, name: 'Amamake - Ast', services: [] })] }),
  });
  const r = await readCorpStructures(esi, [1], { catalog });
  assert.equal(r.stopped, null);
  assert.deepEqual(r.skipped, { npcCorp: 0, badRow: 0, notIndustry: 0, unreadCharacters: 0 });
  assert.equal(r.perCorp.length, 1);
  const c = r.perCorp[0]!;
  assert.equal(c.corporationId, CORP);
  assert.equal(c.characterId, 1);
  assert.equal(c.state, 'ok');
  assert.equal(c.pages, 1);
  assert.deepEqual(c.rows, [
    { structureId: S1, structureTypeId: RAITARU, systemId: JITA, security: 'high', name: 'Jita - Home Raitaru', services: [35878], unknownServices: 0, listedServices: 1 },
    { structureId: S2, structureTypeId: ASTRAHUS, systemId: AMAMAKE, security: 'low', name: 'Amamake - Ast', services: [], unknownServices: 0, listedServices: 0 },
  ]);
  // Every call on lane 1, the structures route with no query (the broker lists no page key for it).
  assert.deepEqual(esi.calls, [
    { lane: 1, characterId: 1, path: '/characters/1' },
    { lane: 1, characterId: 1, path: `/corporations/${CORP}/structures` },
  ]);
});

test('two characters in one corporation read once', async () => {
  const esi = fakeEsi({
    ...member(1, CORP), ...member(2, CORP), ...member(3, CORP2),
    ...structures(1, CORP, { status: 200, body: [row()] }),
    ...structures(3, CORP2, { status: 200, body: [row({ corporation_id: CORP2, structure_id: S2 })] }),
  });
  const r = await readCorpStructures(esi, [1, 2, 3], { catalog });
  assert.deepEqual(r.perCorp.map((c) => [c.corporationId, c.characterId, c.state, c.rows.length]), [[CORP, 1, 'ok', 1], [CORP2, 3, 'ok', 1]]);
  assert.equal(esi.calls.filter((c) => c.path.endsWith('/structures')).length, 2);
  assert.ok(!esi.calls.some((c) => c.characterId === 2 && c.path.includes('/corporations/')));
});

test('NPC corporation skipped', async () => {
  const esi = fakeEsi({ ...member(1, NPC_CORP), ...member(2, NPC_CORP), ...member(3, 1999999), ...member(4, CORP), ...structures(4, CORP, { status: 200, body: [] }) });
  const r = await readCorpStructures(esi, [1, 2, 3, 4], { catalog });
  assert.equal(r.skipped.npcCorp, 2); // two distinct NPC corporations
  assert.deepEqual(r.perCorp.map((c) => c.corporationId), [CORP]);
  assert.ok(!esi.calls.some((c) => c.path.includes(`/corporations/${NPC_CORP}`) || c.path.includes('/corporations/1999999')));
});

test('403 on structures gives no-role and the next character is tried, at most 3', async () => {
  const chars = [1, 2, 3, 4, 5];
  let answers: Record<string, Answer> = {};
  for (const c of chars) answers = { ...answers, ...member(c, CORP), ...structures(c, CORP, { status: 403, body: { error: 'forbidden' } }) };
  const esi = fakeEsi(answers);
  const r = await readCorpStructures(esi, chars, { catalog });
  assert.deepEqual(r.perCorp.map((c) => [c.corporationId, c.state, c.rows.length]), [[CORP, 'no-role', 0]]);
  assert.deepEqual(esi.calls.filter((c) => c.path.endsWith('/structures')).map((c) => c.characterId), [1, 2, 3]);

  // The second character holds the role: its answer is the corporation's.
  const esi2 = fakeEsi({
    ...member(1, CORP), ...member(2, CORP), ...structures(1, CORP, { status: 403 }), ...structures(2, CORP, { status: 200, body: [row()] }),
  });
  const r2 = await readCorpStructures(esi2, [1, 2], { catalog });
  assert.deepEqual(r2.perCorp.map((c) => [c.characterId, c.state, c.rows.length]), [[2, 'ok', 1]]);
});

// The host's words (cynod broker.go, host registry.ts): a token without the scope, a grant without it, a dead refresh token.
const NO_TOKEN_SCOPE = (c: number, scope: string): Answer => ({ throw: 'not_permitted', message: `character ${c} has not granted ${scope}; re-authorise it` });
const NO_GRANT = (scope: string): Answer => ({ throw: 'not_permitted', message: `the plugin's manifest does not list ${scope}` });
const DEAD_TOKEN: Answer = { throw: 'unavailable', message: 're-authorization needed' };
const STRUCT_SCOPE = 'esi-corporations.read_structures.v1';
const ASSET_SCOPE = 'esi-assets.read_corporation_assets.v1';
const tried = (calls: Call[], suffix: string): number[] => calls.filter((c) => c.path.endsWith(suffix)).map((c) => c.characterId);

test('not_permitted gives reauth', async () => {
  const esi = fakeEsi({ ...member(1, CORP), ...structures(1, CORP, NO_TOKEN_SCOPE(1, STRUCT_SCOPE)) });
  const r = await readCorpStructures(esi, [1], { catalog });
  assert.deepEqual(r.perCorp.map((c) => [c.state, c.characterId, c.rows.length]), [['reauth', 1, 0]]);

  // not_permitted on one, 403 on the next: the re-authorise line, the one the user can act on; a third gets its try. The line names the
  // character that has to sign in again, in either order.
  const esi2 = fakeEsi({
    ...member(1, CORP), ...member(2, CORP), ...member(3, CORP),
    ...structures(1, CORP, NO_TOKEN_SCOPE(1, STRUCT_SCOPE)), ...structures(2, CORP, { status: 403 }), ...structures(3, CORP, { status: 403 }),
  });
  const r2 = await readCorpStructures(esi2, [1, 2, 3], { catalog });
  assert.deepEqual([r2.perCorp[0]!.state, r2.perCorp[0]!.characterId], ['reauth', 1]);
  assert.deepEqual(tried(esi2.calls, '/structures'), [1, 2, 3]);
  const esi3 = fakeEsi({
    ...member(1, CORP), ...member(2, CORP), ...member(3, CORP),
    ...structures(1, CORP, { status: 403 }), ...structures(2, CORP, NO_TOKEN_SCOPE(2, STRUCT_SCOPE)), ...structures(3, CORP, NO_TOKEN_SCOPE(3, STRUCT_SCOPE)),
  });
  const r3 = await readCorpStructures(esi3, [1, 2, 3], { catalog });
  assert.deepEqual([r3.perCorp[0]!.state, r3.perCorp[0]!.characterId], ['reauth', 2]);
  // All 403: no-role, named by the first character that got it.
  const esi4 = fakeEsi({ ...member(1, CORP), ...member(2, CORP), ...structures(1, CORP, { status: 403 }), ...structures(2, CORP, { status: 403 }) });
  assert.deepEqual((await readCorpStructures(esi4, [1, 2], { catalog })).perCorp.map((c) => [c.state, c.characterId]), [['no-role', 1]]);
});

test('a dead refresh token is reauth and the next character is tried, at most 3', async () => {
  const esi = fakeEsi({ ...member(1, CORP), ...structures(1, CORP, DEAD_TOKEN) });
  assert.deepEqual((await readCorpStructures(esi, [1], { catalog })).perCorp.map((c) => [c.state, c.characterId]), [['reauth', 1]]);
  // The next character holds the role: its answer is the corporation's.
  const esi2 = fakeEsi({ ...member(1, CORP), ...member(2, CORP), ...structures(1, CORP, DEAD_TOKEN), ...structures(2, CORP, { status: 200, body: [row()] }) });
  assert.deepEqual((await readCorpStructures(esi2, [1, 2], { catalog })).perCorp.map((c) => [c.state, c.characterId, c.rows.length]), [['ok', 2, 1]]);
  // 403 then a dead token: reauth wins and names the second character; the cap of 3 holds.
  const chars = [1, 2, 3, 4];
  let answers: Record<string, Answer> = { ...structures(1, CORP, { status: 403 }) };
  for (const c of chars) answers = { ...answers, ...member(c, CORP), ...(c > 1 ? structures(c, CORP, DEAD_TOKEN) : {}) };
  const esi3 = fakeEsi(answers);
  assert.deepEqual((await readCorpStructures(esi3, chars, { catalog })).perCorp.map((c) => [c.state, c.characterId]), [['reauth', 2]]);
  assert.deepEqual(tried(esi3.calls, '/structures'), [1, 2, 3]);
  // Any other unavailable is a failure, and no one else is tried.
  const other = fakeEsi({ ...member(1, CORP), ...member(2, CORP), ...structures(1, CORP, { throw: 'unavailable', message: 'service unavailable' }) });
  assert.deepEqual((await readCorpStructures(other, [1, 2], { catalog })).perCorp.map((c) => c.state), ['failed']);
  assert.deepEqual(tried(other.calls, '/structures'), [1]);
});

test('a scope the plugin grant does not list is not a reauth case', async () => {
  const esi = fakeEsi({
    ...member(1, CORP), ...member(2, CORP), ...structures(1, CORP, NO_GRANT(STRUCT_SCOPE)), ...structures(2, CORP, { status: 200, body: [row()] }),
  });
  const r = await readCorpStructures(esi, [1, 2], { catalog });
  assert.deepEqual(r.perCorp.map((c) => [c.state, c.characterId]), [['no-grant', 1]]);
  assert.deepEqual(tried(esi.calls, '/structures'), [1]); // no other character can do better
  // After a 403 too: the grant line, never no-role.
  const esi2 = fakeEsi({ ...member(1, CORP), ...member(2, CORP), ...structures(1, CORP, { status: 403 }), ...structures(2, CORP, NO_GRANT(STRUCT_SCOPE)) });
  assert.deepEqual((await readCorpStructures(esi2, [1, 2], { catalog })).perCorp.map((c) => [c.state, c.characterId]), [['no-grant', 2]]);
  // A not_permitted with neither text is a failure.
  const esi3 = fakeEsi({ ...member(1, CORP), ...member(2, CORP), ...structures(1, CORP, { throw: 'not_permitted', message: 'something else' }) });
  assert.deepEqual((await readCorpStructures(esi3, [1, 2], { catalog })).perCorp.map((c) => c.state), ['failed']);
  assert.deepEqual(tried(esi3.calls, '/structures'), [1]);
});

test('another status or a thrown error fails the corporation and tries no one else', async () => {
  const esi = fakeEsi({ ...member(1, CORP), ...member(2, CORP), ...structures(1, CORP, { status: 502 }) });
  const r = await readCorpStructures(esi, [1, 2], { catalog });
  assert.equal(r.perCorp[0]!.state, 'failed');
  assert.equal(esi.calls.filter((c) => c.path.endsWith('/structures')).length, 1);
  for (const body of [null, {}, 'x', 7]) {
    const e = fakeEsi({ ...member(1, CORP), ...structures(1, CORP, { status: 200, body }) });
    assert.equal((await readCorpStructures(e, [1], { catalog })).perCorp[0]!.state, 'failed', JSON.stringify(body));
  }
  const thrown = fakeEsi({ ...member(1, CORP), ...member(2, CORP), ...structures(1, CORP, { throw: 'network', message: 'down' }) });
  assert.equal((await readCorpStructures(thrown, [1, 2], { catalog })).perCorp[0]!.state, 'failed');
  assert.equal(thrown.calls.filter((c) => c.path.endsWith('/structures')).length, 1);
});

test('rate_limited, esi_paused or gateway_disposed stops the whole import and keeps what was read', async () => {
  for (const code of ['rate_limited', 'esi_paused', 'gateway_disposed']) {
    const esi = fakeEsi({
      ...member(1, CORP), ...member(2, CORP2), ...member(3, 98000003),
      ...structures(1, CORP, { status: 200, body: [row()] }), ...structures(2, CORP2, { throw: code }),
      ...structures(3, 98000003, { status: 200, body: [] }),
    });
    const r = await readCorpStructures(esi, [1, 2, 3], { catalog });
    assert.equal(r.stopped, code);
    assert.deepEqual(r.perCorp.map((c) => [c.corporationId, c.state]), [[CORP, 'ok']]);
    assert.ok(!esi.calls.some((c) => c.path === '/corporations/98000003/structures'), code);
  }
  // A stop while reading the characters reads no structure at all.
  const early = fakeEsi({ ...member(1, CORP), '2 /characters/2': { throw: 'esi_paused' }, ...structures(1, CORP, { status: 200, body: [row()] }) });
  const r = await readCorpStructures(early, [1, 2], { catalog });
  assert.equal(r.stopped, 'esi_paused');
  assert.deepEqual(r.perCorp, []);
  assert.ok(!early.calls.some((c) => c.path.endsWith('/structures')));
  // A disposed gateway while reading the characters stops too: no corporation is marked failed.
  const gone = fakeEsi({ ...member(1, CORP), '2 /characters/2': { throw: 'gateway_disposed' }, ...structures(1, CORP, { status: 200, body: [row()] }) });
  const g = await readCorpStructures(gone, [1, 2], { catalog });
  assert.equal(g.stopped, 'gateway_disposed');
  assert.deepEqual(g.perCorp, []);
});

test('failed answers share one window: the import stops before the request that would pass FAILED_MAX, and keeps what it read', async () => {
  // Eight corporations, one character each: the first answers its structures, the other seven answer 403 on every read.
  const corps = Array.from({ length: 8 }, (_, i) => 98_100_000 + i);
  const chars = corps.map((_, i) => i + 1);
  const answers: Record<string, Answer> = {};
  corps.forEach((corp, i) => Object.assign(answers, member(i + 1, corp), structures(i + 1, corp, i === 0 ? { status: 200, body: [row({ corporation_id: corp })] } : { status: 403 })));
  const esi = fakeEsi(answers);
  const failed = (): number => esi.calls.filter((c) => c.path.endsWith('/structures') && !c.path.includes(`/${corps[0]}/`)).length;
  const now = (): number => 5_000;
  const first = await readCorpStructures(esi, chars, { catalog, now });
  assert.equal(first.stopped, null);
  assert.equal(failed(), 7);
  // Repeated imports at the same moment: each 403 holds a slot until the window passes. The third import fills the window and stops; it
  // keeps the corporation it read (a good answer frees its slot).
  await readCorpStructures(esi, chars, { catalog, now });
  const third = await readCorpStructures(esi, chars, { catalog, now });
  assert.equal(failed(), FAILED_MAX);
  assert.equal(third.stopped, 'wait');
  assert.equal(third.waitMs, FAILED_WINDOW_MS);
  assert.deepEqual(third.perCorp.filter((c) => c.state === 'ok').map((c) => c.corporationId), [corps[0]]);
  // Every later import asks for nothing at all and says how long to wait.
  const calls = esi.calls.length;
  for (let i = 0; i < 5; i++) {
    const again = await readCorpStructures(esi, chars, { catalog, now });
    assert.deepEqual([again.stopped, again.waitMs, again.perCorp], ['wait', FAILED_WINDOW_MS, []]);
  }
  assert.equal(esi.calls.length, calls);
  // A window later, reads go again.
  const later = await readCorpStructures(esi, chars, { catalog, now: () => 5_000 + FAILED_WINDOW_MS });
  assert.equal(later.stopped, null);
  assert.equal(failed(), FAILED_MAX + 7);
});

test('the assets read stops with wait when the window is full, and asks for nothing', async () => {
  const now = (): number => 7_000;
  const esi403 = fakeEsi({ ...member(1, CORP), ...structures(1, CORP, { status: 403 }) });
  for (let i = 0; i < FAILED_MAX; i++) await readCorpStructures(esi403, [1], { catalog, now });
  const esi = pagedEsi({});
  const r = await readCorpFittings(esi, CORP, [1], () => {}, { ...fitOpts, now });
  assert.deepEqual(r, { state: 'wait', waitMs: FAILED_WINDOW_MS });
  assert.equal(esi.calls.length, 0);
});

test('a character ESI cannot read is counted and the others go on', async () => {
  const esi = fakeEsi({
    '1 /characters/1': { status: 200, body: { corporation_id: 'x' } }, '2 /characters/2': { status: 500 },
    '3 /characters/3': { throw: 'network' }, '4 /characters/4': { status: 200, body: { corporation_id: -5 } },
    ...member(5, CORP), ...structures(5, CORP, { status: 200, body: [] }),
  });
  const r = await readCorpStructures(esi, [1, 2, 3, 4, 5, 5, 0, -1, 1.5] as number[], { catalog });
  assert.equal(r.skipped.unreadCharacters, 4);
  assert.deepEqual(r.perCorp.map((c) => c.corporationId), [CORP]);
  // A duplicate or invalid character id is never sent to ESI.
  assert.deepEqual(esi.calls.filter((c) => c.path.startsWith('/characters/')).map((c) => c.characterId), [1, 2, 3, 4, 5]);
});

test('empty', async () => {
  const esi = fakeEsi({ ...member(1, CORP), ...structures(1, CORP, { status: 200, body: [] }) });
  const r = await readCorpStructures(esi, [1], { catalog });
  assert.deepEqual(r.perCorp.map((c) => [c.state, c.rows.length]), [['none', 0]]);
  const none = await readCorpStructures(fakeEsi({}), [], { catalog });
  assert.deepEqual(none, { perCorp: [], skipped: { npcCorp: 0, badRow: 0, notIndustry: 0, unreadCharacters: 0 }, stopped: null });
});

test('pages 2 gives the page-1-only line', async () => {
  const esi = fakeEsi({ ...member(1, CORP), ...structures(1, CORP, { status: 200, body: [row()], pages: 2 }) });
  const r = await readCorpStructures(esi, [1], { catalog });
  const c = r.perCorp[0]!;
  assert.equal(c.pages, 2);
  assert.equal(c.morePages, true);
  assert.equal(c.rows.length, 1);
  assert.equal(esi.calls.filter((x) => x.path.endsWith('/structures')).length, 1); // page 1 only
  for (const [pages, more] of [[1, false], [null, false], [0, false], [-3, false], [1.5, false], [Number.MAX_SAFE_INTEGER + 2, false]] as const) {
    const e = fakeEsi({ ...member(1, CORP), ...structures(1, CORP, { status: 200, body: [row()], pages }) });
    const k = (await readCorpStructures(e, [1], { catalog })).perCorp[0]!;
    assert.equal(k.morePages, more, String(pages));
    assert.equal(k.pages, null === pages || pages === 1 ? pages : null, String(pages));
  }
});

test('a page count above CORP_STRUCTURE_PAGES_MAX is not a page count', async () => {
  for (const [pages, want] of [[CORP_STRUCTURE_PAGES_MAX, CORP_STRUCTURE_PAGES_MAX], [CORP_STRUCTURE_PAGES_MAX + 1, null]] as const) {
    const e = fakeEsi({ ...member(1, CORP), ...structures(1, CORP, { status: 200, body: [row()], pages }) });
    const k = (await readCorpStructures(e, [1], { catalog })).perCorp[0]!;
    assert.deepEqual([k.pages, k.morePages], [want, want !== null], String(pages));
  }
});

test('a gate type is skipped', async () => {
  const esi = fakeEsi({
    ...member(1, CORP),
    ...structures(1, CORP, { status: 200, body: [row({ type_id: ANSIBLEX }), row({ type_id: 81826 }), row({ structure_id: S2 })] }),
  });
  const r = await readCorpStructures(esi, [1], { catalog });
  assert.equal(r.skipped.notIndustry, 2);
  assert.equal(r.skipped.badRow, 0);
  assert.deepEqual(r.perCorp[0]!.rows.map((x) => x.structureId), [S2]);
  assert.equal(r.perCorp[0]!.state, 'ok');
});

test('a bad row is skipped', async () => {
  const bad: unknown[] = [
    null, 'x', 7, [], {},
    row({ structure_id: 0 }), row({ structure_id: -1 }), row({ structure_id: 1.5 }), row({ structure_id: '1035000000001' }),
    row({ structure_id: 2 ** 60 }), row({ structure_id: 60003760 }), // an NPC station id is not a structure
    row({ type_id: null }), row({ type_id: 3.5 }), row({ type_id: -35825 }),
    row({ system_id: undefined }), row({ system_id: 12345 }), row({ system_id: 32000001 }), row({ system_id: '30000142' }),
    row({ corporation_id: CORP2 }), // a row of another corporation
  ];
  const esi = fakeEsi({ ...member(1, CORP), ...structures(1, CORP, { status: 200, body: [...bad, row()] }) });
  const r = await readCorpStructures(esi, [1], { catalog });
  assert.equal(r.skipped.badRow, bad.length);
  assert.deepEqual(r.perCorp[0]!.rows.map((x) => x.structureId), [S1]);

  // Only rows with nothing valid: the corporation answered, with no row to import, and the count says why.
  const only = fakeEsi({ ...member(1, CORP), ...structures(1, CORP, { status: 200, body: [row({ type_id: 'x' })] }) });
  const r2 = await readCorpStructures(only, [1], { catalog });
  assert.deepEqual([r2.perCorp[0]!.state, r2.perCorp[0]!.rows.length, r2.skipped.badRow], ['ok', 0, 1]);
});

test('a bad name or bad services never drop a good row', async () => {
  const long = 'N'.repeat(201);
  const esi = fakeEsi({
    ...member(1, CORP),
    ...structures(1, CORP, { status: 200, body: [
      row({ name: 42 }),
      row({ structure_id: S2, name: long, services: 'x' }),
      row({ structure_id: S1 + 10, name: undefined, services: [null, 7, { name: 1, state: 'online' }, { name: 'Manufacturing (Standard)' },
        { name: 'Manufacturing (Standard)', state: 'offline' }, { name: 'Invention', state: 'online' }, { name: 'Invention', state: 'online' },
        { name: 'Clone Bay', state: 'online' }, { name: 'X'.repeat(500), state: 'online' }, { name: 'Composite Reactions', state: 'online' }] }),
      row({ structure_id: S1 + 11, services: Array.from({ length: 65 }, () => ({ name: 'Invention', state: 'online' })) }),
    ] }),
  });
  const rows = (await readCorpStructures(esi, [1], { catalog })).perCorp[0]!.rows;
  assert.deepEqual(rows.map((x) => [x.name, x.services, x.unknownServices, x.listedServices]), [
    [null, [35878], 0, 1],
    [null, [], 0, 0],
    // Ids in the SERVICES order, deduped; only an online service counts; the clone bay and the long name are unknown names, the
    // four entries without a valid name or state are counted too; an offline known service is left out and not counted. Every
    // entry, whatever its state or shape, is listed.
    [null, [35886, 45537], 6, 10],
    // More entries than any structure has: not read, every one counted.
    ['Jita - Home Raitaru', [], 65, 65],
  ]);
});

test('a structure name is bounded by the store label limit', async () => {
  assert.equal(LABEL_MAX, 100);
  const at = 'N'.repeat(LABEL_MAX);
  const esi = fakeEsi({ ...member(1, CORP), ...structures(1, CORP, { status: 200, body: [row({ name: at }), row({ structure_id: S2, name: at + 'N' })] }) });
  const rows = (await readCorpStructures(esi, [1], { catalog })).perCorp[0]!.rows;
  assert.deepEqual(rows.map((x) => x.name), [at, null]);
  // The store takes exactly that bound as a label.
  const profile = (label: string) => ({ id: '0190a000-0000-7000-8000-000000000000', label, kind: 'structure', systemId: JITA, security: 'high', rigTypeIds: [], source: {} });
  const labelProblems = (label: string) => validateFacility(profile(label)).filter((p) => p.path.endsWith('label'));
  assert.deepEqual(labelProblems(at), []);
  assert.equal(labelProblems(at + 'N').length, 1);
});

test('listedServices counts service entries of any state, so an all-offline structure still lists them', async () => {
  const esi = fakeEsi({
    ...member(1, CORP),
    ...structures(1, CORP, { status: 200, body: [
      row({ services: [{ name: 'Manufacturing (Standard)', state: 'offline' }, { name: 'Invention', state: 'offline' }] }),
      row({ structure_id: S2, services: [] }),
      row({ structure_id: S1 + 10, services: undefined }),
    ] }),
  });
  const rows = (await readCorpStructures(esi, [1], { catalog })).perCorp[0]!.rows;
  assert.deepEqual(rows.map((x) => [x.services, x.unknownServices, x.listedServices]), [[[], 0, 2], [[], 0, 0], [[], 0, 0]]);
});

test('a wormhole system gives null', async () => {
  const esi = fakeEsi({ ...member(1, CORP), ...structures(1, CORP, { status: 200, body: [row({ system_id: WH }), row({ structure_id: S2, system_id: 31999999 })] }) });
  const rows = (await readCorpStructures(esi, [1], { catalog })).perCorp[0]!.rows;
  assert.deepEqual(rows.map((x) => [x.systemId, x.security]), [[WH, 'null'], [31999999, 'null']]);
});

test('an answer longer than the row cap is read up to the cap and the rest counted', async () => {
  const body = Array.from({ length: CORP_STRUCTURE_ROWS_MAX + 3 }, (_, i) => row({ structure_id: S1 + i }));
  const esi = fakeEsi({ ...member(1, CORP), ...structures(1, CORP, { status: 200, body }) });
  const r = await readCorpStructures(esi, [1], { catalog });
  assert.equal(r.perCorp[0]!.rows.length, CORP_STRUCTURE_ROWS_MAX);
  assert.equal(r.skipped.badRow, 3);
});

test('the service-name table maps only to the six known service modules', () => {
  const known = new Set(SERVICES.map(([id]) => id));
  assert.ok(Object.keys(SERVICE_NAMES).length > 0);
  for (const [name, id] of Object.entries(SERVICE_NAMES)) {
    assert.ok(known.has(id), `${name} -> ${id}`);
    assert.match(name, /^[A-Za-z ()]+$/, name);
  }
  assert.ok(Object.isFrozen(SERVICE_NAMES));
  assert.deepEqual(serviceTypeIds([{ name: 'Hybrid Reactions', state: 'online' }, { name: 'Manufacturing (Capitals)', state: 'online' }]), { ids: [35881, 45538], unknown: 0 });
  assert.deepEqual(serviceTypeIds([{ name: 'toString', state: 'online' }, { name: '__proto__', state: 'online' }]), { ids: [], unknown: 2 });
});

// ---- The corporation assets reader. ----

const RIG_ME = 37146; // catalog rig
const RIG_TE = 37147; // catalog rig
const RIG_OTHER = 43920; // a rig Industry does not use
const CLONE_BAY = 35894; // a service module Industry does not use
const fitCatalog = { rigs: [{ typeId: RIG_ME }, { typeId: RIG_TE }] };
const assetsPath = `/corporations/${CORP}/assets`;
let itemSeq = 0;
const item = (location_id: number, location_flag: string, type_id: number): Record<string, unknown> => ({
  item_id: 1_100_000_000_000 + ++itemSeq, location_id, location_flag, location_type: 'item', type_id, quantity: 1, is_singleton: true,
});
const hangar = (n: number): Record<string, unknown>[] => Array.from({ length: n }, (_, i) => item(S1, 'CorpSAG1', 34 + i));

// Realistic headers of one ESI generation of the corporation assets list: Last-Modified on a whole second, Expires an hour on (the
// assets cache time); the next generation is an hour later.
const LM = Date.parse('Mon, 08 Dec 2026 10:41:07 GMT');
const EXPIRES = LM + 3_600_000;
const LM_NEXT = LM + 3_600_000;

/** A paged fake: answers keyed by `<characterId> <path> <page>`; it records the most calls waiting at once. */
function pagedEsi(answers: Record<string, Answer>) {
  const calls: Call[] = [];
  let out = 0;
  let maxOut = 0;
  return {
    calls,
    get maxOut() { return maxOut; },
    async get(lane: Lane, p: EsiGetParams): Promise<EsiResult> {
      calls.push({ lane, characterId: p.characterId, path: p.path, ...(p.query === undefined ? {} : { query: p.query }) });
      out++; maxOut = Math.max(maxOut, out);
      try {
        await new Promise((r) => setImmediate(r));
        const page = (p.query as { page?: number } | undefined)?.page ?? 1;
        const a = answers[`${p.characterId} ${p.path} ${page}`];
        if (a && 'throw' in a) throw Object.assign(new Error(a.message ?? a.throw), { code: a.throw });
        return {
          status: a?.status ?? 404, body: a?.body ?? null, pages: a && a.pages !== undefined ? a.pages : 1, etag: null,
          lastModified: a?.lastModified !== undefined ? a.lastModified : LM, expiresAt: a?.expiresAt !== undefined ? a.expiresAt : EXPIRES,
          fromCache: a?.fromCache ?? false,
        };
      } finally { out--; }
    },
  };
}
const pagesOf3 = (charId: number, p1: unknown[], p2: unknown[], p3: unknown[], over: Partial<Record<1 | 2 | 3, Answer>> = {}): Record<string, Answer> => ({
  [`${charId} ${assetsPath} 1`]: over[1] ?? { status: 200, body: p1, pages: 3 },
  [`${charId} ${assetsPath} 2`]: over[2] ?? { status: 200, body: p2, pages: 3 },
  [`${charId} ${assetsPath} 3`]: over[3] ?? { status: 200, body: p3, pages: 3 },
});
const fitOpts = { catalog: fitCatalog, structureIds: new Set([S1, S2]) };

test('rigs and services from faked corporation assets (3 pages)', async () => {
  const esi = pagedEsi(pagesOf3(1,
    [...hangar(5), item(S1, 'RigSlot1', RIG_TE), item(S1, 'ServiceSlot0', 35878)],
    [item(S1, 'RigSlot0', RIG_ME), item(S1, 'ServiceSlot2', 35886), item(S1, 'ServiceSlot1', CLONE_BAY), item(S1, 'ServiceSlot3', 35878)],
    [item(S2, 'RigSlot0', RIG_ME), item(S2, 'RigSlot2', RIG_OTHER), item(9_999_000_000_000, 'RigSlot0', RIG_ME), ...hangar(3)]));
  const seen: [number, number][] = [];
  const r = await readCorpFittings(esi, CORP, [1], (k, n) => seen.push([k, n]), fitOpts);
  assert.ok('byStructure' in r, JSON.stringify(r));
  assert.deepEqual([...r.byStructure.entries()], [
    [S1, { rigTypeIds: [RIG_ME, RIG_TE], services: [35878, 35886], slotRows: 6 }], // rigs in slot order; services in SERVICES order, no repeats
    [S2, { rigTypeIds: [RIG_ME], services: [], slotRows: 2 }],
  ]);
  assert.deepEqual(r.counts, { rigsNotUsed: 1, otherServices: 1, badRow: 0 });
  assert.equal(r.characterId, 1);
  assert.equal(r.pages, 3);
  assert.deepEqual(seen, [[1, 3], [2, 3], [3, 3]]);
  assert.deepEqual(esi.calls.map((c) => [c.lane, c.characterId, c.path, c.query]), [1, 2, 3].map((page) => [1, 1, assetsPath, { page }]));

  // A listed structure with nothing fitted is read as nothing fitted; a structure not listed is never kept.
  const empty = pagedEsi({ [`1 ${assetsPath} 1`]: { status: 200, body: hangar(2), pages: null } });
  const e = await readCorpFittings(empty, CORP, [1], () => {}, fitOpts);
  assert.ok('byStructure' in e);
  assert.deepEqual([...e.byStructure.entries()], [[S1, { rigTypeIds: [], services: [], slotRows: 0 }], [S2, { rigTypeIds: [], services: [], slotRows: 0 }]]);
  assert.equal(e.pages, 1);
});

test('a failed page 2 writes no rigs or services for that corporation', async () => {
  const good = [item(S1, 'RigSlot0', RIG_ME), item(S1, 'ServiceSlot0', 35878)];
  const fails: [Answer, string][] = [
    [{ status: 502 }, 'status'], [{ status: 403 }, 'status'], [{ status: 200, body: { error: 'x' }, pages: 3 }, 'body'],
    [{ throw: 'network', message: 'down' }, 'error'], [{ throw: 'not_permitted' }, 'error'], [NO_TOKEN_SCOPE(1, ASSET_SCOPE), 'error'],
    [DEAD_TOKEN, 'error'], [NO_GRANT(ASSET_SCOPE), 'error'],
  ];
  for (const [a, reason] of fails) {
    const esi = pagedEsi({ ...pagesOf3(1, good, good, good, { 2: a }), ...pagesOf3(2, good, good, good) });
    const r = await readCorpFittings(esi, CORP, [1, 2], () => {}, fitOpts);
    assert.deepEqual(r, { state: 'partial', reason, characterId: 1 }, JSON.stringify(a));
    // No page after the failed one, and no other character: a 403 is never retried.
    assert.deepEqual(esi.calls.map((c) => [c.characterId, (c.query as { page: number }).page]), [[1, 1], [1, 2]], JSON.stringify(a));
  }
  // A failure on page 1 that is not a permission answer is partial too, and tries no one else.
  const p1 = pagedEsi({ ...pagesOf3(1, good, good, good, { 1: { status: 500 } }), ...pagesOf3(2, good, good, good) });
  assert.deepEqual(await readCorpFittings(p1, CORP, [1, 2], () => {}, fitOpts), { state: 'partial', reason: 'status', characterId: 1 });
  assert.equal(p1.calls.length, 1);
  // rate_limited, esi_paused or gateway_disposed stops the read, with nothing kept, on page 1 or later.
  for (const code of ['rate_limited', 'esi_paused', 'gateway_disposed'] as const) {
    const s = pagedEsi(pagesOf3(1, good, good, good, { 3: { throw: code } }));
    assert.deepEqual(await readCorpFittings(s, CORP, [1], () => {}, fitOpts), { state: code });
    const s1 = pagedEsi({ ...pagesOf3(1, good, good, good, { 1: { throw: code } }), ...pagesOf3(2, good, good, good) });
    assert.deepEqual(await readCorpFittings(s1, CORP, [1, 2], () => {}, fitOpts), { state: code });
    assert.equal(s1.calls.length, 1, code);
  }
});

test('pages changing between pages counts as partial', async () => {
  const good = [item(S1, 'RigSlot0', RIG_ME)];
  for (const pages of [4, 2, null, 0]) {
    const esi = pagedEsi(pagesOf3(1, good, good, good, { 2: { status: 200, body: good, pages } }));
    assert.deepEqual(await readCorpFittings(esi, CORP, [1], () => {}, fitOpts), { state: 'partial', reason: 'pages-changed', characterId: 1 }, String(pages));
    assert.equal(esi.calls.length, 2);
  }
  // A page count that is not a whole number, or more pages than the reader reads, is partial before page 2.
  for (const [pages, reason] of [[1.5, 'pages-bad'], [-1, 'pages-bad'], [0, 'pages-bad'], [CORP_ASSET_PAGES_MAX + 1, 'too-many-pages']] as const) {
    const esi = pagedEsi({ [`1 ${assetsPath} 1`]: { status: 200, body: good, pages } });
    assert.deepEqual(await readCorpFittings(esi, CORP, [1], () => {}, fitOpts), { state: 'partial', reason, characterId: 1 }, String(pages));
    assert.equal(esi.calls.length, 1);
  }
});

test('403 on assets gives no-director', async () => {
  const chars = [1, 2, 3, 4];
  let answers: Record<string, Answer> = {};
  for (const c of chars) answers = { ...answers, [`${c} ${assetsPath} 1`]: { status: 403, body: { error: 'forbidden' } } };
  const esi = pagedEsi(answers);
  assert.deepEqual(await readCorpFittings(esi, CORP, chars, () => {}, fitOpts), { state: 'no-director', characterId: 1 });
  // At most three characters, one 403 each: never the same character twice.
  assert.deepEqual(esi.calls.map((c) => c.characterId), [1, 2, 3]);

  // The second character is a Director: its read is the corporation's.
  const esi2 = pagedEsi({ [`1 ${assetsPath} 1`]: { status: 403 }, [`2 ${assetsPath} 1`]: { status: 200, body: [item(S1, 'RigSlot0', RIG_ME)] } });
  const r2 = await readCorpFittings(esi2, CORP, [1, 2], () => {}, fitOpts);
  assert.ok('byStructure' in r2);
  assert.equal(r2.characterId, 2);
  assert.deepEqual(r2.byStructure.get(S1), { rigTypeIds: [RIG_ME], services: [], slotRows: 1 });
});

test('not_permitted gives the per-character line', async () => {
  const fit = (esi: ReturnType<typeof pagedEsi>, chars: number[]) => readCorpFittings(esi, CORP, chars, () => {}, fitOpts);
  const a1 = `1 ${assetsPath} 1`;
  const a2 = `2 ${assetsPath} 1`;
  const a3 = `3 ${assetsPath} 1`;
  assert.deepEqual(await fit(pagedEsi({ [a1]: NO_TOKEN_SCOPE(1, ASSET_SCOPE) }), [1]), { state: 'per-character', characterId: 1 });
  // not_permitted on one, 403 on the next: the per-character line, the one the user can act on, naming the character without the scope;
  // in either order.
  assert.deepEqual(await fit(pagedEsi({ [a1]: NO_TOKEN_SCOPE(1, ASSET_SCOPE), [a2]: { status: 403 } }), [1, 2]), { state: 'per-character', characterId: 1 });
  assert.deepEqual(await fit(pagedEsi({ [a1]: { status: 403 }, [a2]: NO_TOKEN_SCOPE(2, ASSET_SCOPE), [a3]: NO_TOKEN_SCOPE(3, ASSET_SCOPE) }), [1, 2, 3]),
    { state: 'per-character', characterId: 2 });
  // No character to read with.
  assert.deepEqual(await fit(pagedEsi({}), [0, -1]), { state: 'partial', reason: 'no-character', characterId: null });
  // A not_permitted with neither text is partial on page 1, and no one else is tried.
  const odd = pagedEsi({ [a1]: { throw: 'not_permitted', message: 'something else' }, [a2]: { status: 200, body: [] } });
  assert.deepEqual(await fit(odd, [1, 2]), { state: 'partial', reason: 'error', characterId: 1 });
  assert.equal(odd.calls.length, 1);
});

test('assets: a dead refresh token is reauth and the next character is tried, at most 3', async () => {
  const fit = (esi: ReturnType<typeof pagedEsi>, chars: number[]) => readCorpFittings(esi, CORP, chars, () => {}, fitOpts);
  const at = (c: number) => `${c} ${assetsPath} 1`;
  assert.deepEqual(await fit(pagedEsi({ [at(1)]: DEAD_TOKEN }), [1]), { state: 'reauth', characterId: 1 });
  const next = await fit(pagedEsi({ [at(1)]: DEAD_TOKEN, [at(2)]: { status: 200, body: [item(S1, 'RigSlot0', RIG_ME)] } }), [1, 2]);
  assert.ok('byStructure' in next);
  assert.equal(next.characterId, 2);
  // reauth beats the per-character line and 403, and names the first character that has to sign in again.
  const mixed = pagedEsi({ [at(1)]: { status: 403 }, [at(2)]: DEAD_TOKEN, [at(3)]: NO_TOKEN_SCOPE(3, ASSET_SCOPE), [at(4)]: { status: 200, body: [] } });
  assert.deepEqual(await fit(mixed, [1, 2, 3, 4]), { state: 'reauth', characterId: 2 });
  assert.deepEqual(mixed.calls.map((c) => c.characterId), [1, 2, 3]);
  const mixed2 = pagedEsi({ [at(1)]: NO_TOKEN_SCOPE(1, ASSET_SCOPE), [at(2)]: DEAD_TOKEN });
  assert.deepEqual(await fit(mixed2, [1, 2]), { state: 'reauth', characterId: 2 });
  const twoDead = pagedEsi({ [at(1)]: { status: 403 }, [at(2)]: DEAD_TOKEN, [at(3)]: DEAD_TOKEN });
  assert.deepEqual(await fit(twoDead, [1, 2, 3]), { state: 'reauth', characterId: 2 });
  // Any other unavailable is partial, and no one else is tried.
  const other = pagedEsi({ [at(1)]: { throw: 'unavailable', message: 'service unavailable' }, [at(2)]: { status: 200, body: [] } });
  assert.deepEqual(await fit(other, [1, 2]), { state: 'partial', reason: 'error', characterId: 1 });
  assert.equal(other.calls.length, 1);
});

test('assets: a scope the plugin grant does not list is not a per-character case', async () => {
  const at = (c: number) => `${c} ${assetsPath} 1`;
  const esi = pagedEsi({ [at(1)]: { status: 403 }, [at(2)]: NO_GRANT(ASSET_SCOPE), [at(3)]: { status: 200, body: [] } });
  assert.deepEqual(await readCorpFittings(esi, CORP, [1, 2, 3], () => {}, fitOpts), { state: 'no-grant', characterId: 2 });
  assert.deepEqual(esi.calls.map((c) => c.characterId), [1, 2]);
});

test('a rig outside the catalog is counted', async () => {
  const S3 = S1 + 7;
  const esi = pagedEsi({ [`1 ${assetsPath} 1`]: { status: 200, body: [
    item(S1, 'RigSlot0', RIG_OTHER), item(S1, 'RigSlot1', RIG_ME), item(S1, 'RigSlot3', RIG_TE), item(S1, 'RigSlot1', RIG_TE),
    item(S2, 'ServiceSlot0', CLONE_BAY), item(S2, 'ServiceSlot9', 35878), item(S2, 'ServiceSlot1', 35881),
    // Untrusted rows: each is counted, never kept.
    null, 'x', [], { ...item(S1, 'RigSlot2', RIG_TE), type_id: '37147' }, { ...item(S1, 'RigSlot2', RIG_TE), type_id: -1 },
    { ...item(S1, 'RigSlot2', RIG_TE), location_flag: 7 }, { ...item(S1, 'RigSlot2', RIG_TE), location_id: 1.5 },
    item(S3, 'RigSlot0', RIG_ME), // a structure the caller did not list: ignored, not counted
  ] } });
  const r = await readCorpFittings(esi, CORP, [1], () => {}, { catalog: fitCatalog, structureIds: new Set([S1, S2]) });
  assert.ok('byStructure' in r);
  // slotRows counts every slot row of a listed structure, the bad ones too: the merge reads zero as "no slot row seen".
  assert.deepEqual(r.byStructure.get(S1), { rigTypeIds: [RIG_ME], services: [], slotRows: 6 });
  assert.deepEqual(r.byStructure.get(S2), { rigTypeIds: [], services: [35881], slotRows: 3 });
  assert.equal(r.byStructure.has(S3), false);
  // RigSlot3 and ServiceSlot9 are no slot of a structure; a second item in RigSlot1 is a bad row and the first one stays.
  assert.deepEqual(r.counts, { rigsNotUsed: 1, otherServices: 1, badRow: 3 + 3 + 4 });
  // Without the catalog's rigs every rig is one Industry does not use.
  const none = await readCorpFittings(pagedEsi({ [`1 ${assetsPath} 1`]: { status: 200, body: [item(S1, 'RigSlot0', RIG_ME)] } }), CORP, [1], () => {}, { catalog: {}, structureIds: new Set([S1]) });
  assert.ok('byStructure' in none);
  assert.deepEqual([none.byStructure.get(S1), none.counts.rigsNotUsed], [{ rigTypeIds: [], services: [], slotRows: 1 }, 1]);
});

test('a slot number with a leading zero is no slot', async () => {
  const esi = pagedEsi({ [`1 ${assetsPath} 1`]: { status: 200, body: [
    item(S1, 'RigSlot01', RIG_ME), item(S1, 'RigSlot1', RIG_TE), item(S1, 'ServiceSlot00', 35878), item(S1, 'ServiceSlot0', 35886), item(S1, 'RigSlot+1', RIG_ME),
  ] } });
  const r = await readCorpFittings(esi, CORP, [1], () => {}, fitOpts);
  assert.ok('byStructure' in r);
  // RigSlot01 does not fill slot 1, so RigSlot1 does; the same for ServiceSlot00 and slot 0.
  assert.deepEqual(r.byStructure.get(S1), { rigTypeIds: [RIG_TE], services: [35886], slotRows: 5 });
  assert.equal(r.counts.badRow, 3);
});

test('a read that mixes two ESI generations is partial', async () => {
  const good = [item(S1, 'RigSlot0', RIG_ME)];
  const fit = (answers: Record<string, Answer>) => readCorpFittings(pagedEsi(answers), CORP, [1], () => {}, fitOpts);
  const mixed = { state: 'partial', reason: 'snapshot-mixed', characterId: 1 };
  // Page 2 answered from the next generation (the list changed while it was read), with the same page count.
  assert.deepEqual(await fit(pagesOf3(1, good, good, good, { 2: { status: 200, body: good, pages: 3, lastModified: LM_NEXT, expiresAt: EXPIRES + 3_600_000 } })), mixed);
  // A cached page 1 of the old generation and fresh pages of the new one.
  const fresh = { lastModified: LM_NEXT, expiresAt: EXPIRES + 3_600_000 };
  assert.deepEqual(await fit(pagesOf3(1, good, good, good, {
    1: { status: 200, body: good, pages: 3, fromCache: true },
    2: { status: 200, body: good, pages: 3, ...fresh }, 3: { status: 200, body: good, pages: 3, ...fresh },
  })), mixed);
  // A cached page 1 of the old generation (a cache hit: its own Last-Modified) whose stale X-Pages a fresh page of the next contradicts: the
  // fresh page's count is the run's, the Last-Modified tells the two generations apart.
  assert.deepEqual(await fit(pagesOf3(1, good, good, good, {
    1: { status: 200, body: good, pages: 2, fromCache: true }, 2: { status: 200, body: good, pages: 3, ...fresh }, 3: { status: 200, body: good, pages: 3, ...fresh },
  })), mixed);
  // A page without Last-Modified proves no generation, on page 1 or later.
  assert.deepEqual(await fit(pagesOf3(1, good, good, good, { 3: { status: 200, body: good, pages: 3, lastModified: null } })), mixed);
  assert.deepEqual(await fit({ [`1 ${assetsPath} 1`]: { status: 200, body: good, lastModified: null } }), mixed);
});

test('a consistent multi-page read with realistic headers succeeds', async () => {
  const good = [item(S1, 'RigSlot0', RIG_ME)];
  // All fresh: one Last-Modified, Expires an hour on (stamped a second apart), the live X-Pages on every page.
  const fresh = await readCorpFittings(pagedEsi(pagesOf3(1, hangar(1000), hangar(1000), good, {
    2: { status: 200, body: hangar(1000), pages: 3, expiresAt: EXPIRES + 1000 }, 3: { status: 200, body: good, pages: 3, expiresAt: EXPIRES + 2000 },
  })), CORP, [1], () => {}, fitOpts);
  assert.ok('byStructure' in fresh, JSON.stringify(fresh));
  assert.deepEqual(fresh.byStructure.get(S1), { rigTypeIds: [RIG_ME], services: [], slotRows: 1 });
  // Pages from the cache of the same generation (its Last-Modified) count with page 1's X-Pages, even when their own is stale.
  const cached = await readCorpFittings(pagedEsi(pagesOf3(1, hangar(1000), hangar(1000), good, {
    1: { status: 200, body: hangar(1000), pages: 3, fromCache: true }, 2: { status: 200, body: hangar(1000), pages: 2, fromCache: true },
  })), CORP, [1], () => {}, fitOpts);
  assert.ok('byStructure' in cached, JSON.stringify(cached));
  assert.equal(cached.pages, 3);
  // A full last page whose count a fresh page proved is the end of the list.
  const fullFresh = await readCorpFittings(pagedEsi({ [`1 ${assetsPath} 1`]: { status: 200, body: [...hangar(999), ...good] } }), CORP, [1], () => {}, fitOpts);
  assert.ok('byStructure' in fullFresh, JSON.stringify(fullFresh));
});

// A 304 is fromCache: the broker refreshes its Expires, Last-Modified, Date, Cache-Control and ETag, never its X-Pages. So a 304 page carries
// the generation's Last-Modified (LM) and the X-Pages of its last 200.
const NOT_MODIFIED = (body: unknown[], pages: number | null): Answer => ({ status: 200, body, pages, fromCache: true });
const FULL = hangar(1000);
const pagesOfN = (charId: number, list: Answer[]): Record<string, Answer> =>
  Object.fromEntries(list.map((a, i) => [`${charId} ${assetsPath} ${i + 1}`, a]));
const pageNos = (esi: ReturnType<typeof pagedEsi>): number[] => esi.calls.map((c) => (c.query as { page: number }).page);

test('every page from the cache and a full last page: the next page is read once, and an empty page or a 404 there proves the count', async () => {
  const fit = async (answers: Record<string, Answer>, chars = [1]) => {
    const esi = pagedEsi(answers);
    const seen: [number, number][] = [];
    return { r: await readCorpFittings(esi, CORP, chars, (k, n) => seen.push([k, n]), fitOpts), pages: pageNos(esi), esi, seen };
  };
  // One full page, every later import a 304: page 2 answers 404 (no such page), the count stands.
  const one = await fit(pagesOfN(1, [NOT_MODIFIED(FULL, 1)]));
  assert.ok('byStructure' in one.r, JSON.stringify(one.r));
  assert.equal(one.r.pages, 1);
  assert.deepEqual(one.pages, [1, 2]);
  // Three full pages, all 304s: page 4 answers an empty list.
  const three = await fit(pagesOfN(1, [NOT_MODIFIED(FULL, 3), NOT_MODIFIED(FULL, 3), NOT_MODIFIED([...hangar(999), item(S1, 'RigSlot0', RIG_ME)], 3),
    { status: 200, body: [], pages: 3 }]));
  assert.ok('byStructure' in three.r, JSON.stringify(three.r));
  assert.deepEqual([three.r.pages, three.r.byStructure.get(S1)?.rigTypeIds], [3, [RIG_ME]]);
  assert.deepEqual(three.pages, [1, 2, 3, 4]);
  // A fresh page agreed with page 1's count: the count is live, no page past it is read, whichever page came from the cache.
  for (const cachedAt of [0, 1, 2]) {
    const list: Answer[] = [{ status: 200, body: FULL, pages: 3 }, { status: 200, body: FULL, pages: 3 }, { status: 200, body: FULL, pages: 3 }];
    list[cachedAt] = NOT_MODIFIED(FULL, 3);
    const r = await fit(pagesOfN(1, list));
    assert.ok('byStructure' in r.r, `${cachedAt} ${JSON.stringify(r.r)}`);
    assert.deepEqual(r.pages, [1, 2, 3], String(cachedAt));
  }
  // A short last page ends the list whatever came from the cache: nothing past it is read.
  const short = await fit(pagesOfN(1, [NOT_MODIFIED(hangar(999), 1)]));
  assert.ok('byStructure' in short.r, JSON.stringify(short.r));
  assert.deepEqual(short.pages, [1]);
  // The page size is page 1's rows when there are more pages (the Assets plugin's pageSizeOf): were ESI to page by 500, two cached pages of
  // 500 are full and the next is read; an empty page 1 of 2 gives size 0, never a full page, so nothing past the count is read.
  const by500 = await fit(pagesOfN(1, [NOT_MODIFIED(hangar(500), 2), NOT_MODIFIED(hangar(500), 2)]));
  assert.ok('byStructure' in by500.r, JSON.stringify(by500.r));
  assert.deepEqual([by500.r.pages, by500.pages], [2, [1, 2, 3]]);
  const empty1 = await fit(pagesOfN(1, [NOT_MODIFIED([], 2), NOT_MODIFIED([], 2)]));
  assert.ok('byStructure' in empty1.r, JSON.stringify(empty1.r));
  assert.deepEqual([empty1.r.pages, empty1.pages], [2, [1, 2]]);
  // An empty page inside the count is a page like any other: only a page past the count proves it by being empty.
  const hole = await fit(pagesOfN(1, [NOT_MODIFIED(FULL, 3), NOT_MODIFIED([], 3), NOT_MODIFIED([item(S1, 'RigSlot0', RIG_ME)], 3)]));
  assert.ok('byStructure' in hole.r, JSON.stringify(hole.r));
  assert.deepEqual([hole.r.pages, hole.pages, hole.r.byStructure.get(S1)?.rigTypeIds], [3, [1, 2, 3], [RIG_ME]]);
});

test('rows past a stale count: the list grew, the read goes on until a page is short, empty or 404, and never past the page bound', async () => {
  const fit = async (answers: Record<string, Answer>, chars = [1]) => {
    const esi = pagedEsi(answers);
    const seen: [number, number][] = [];
    return { r: await readCorpFittings(esi, CORP, chars, (k, n) => seen.push([k, n]), fitOpts), pages: pageNos(esi), esi, seen };
  };
  const rig = [...hangar(10), item(S2, 'RigSlot1', RIG_TE)];
  // Pages 1..2 are 304s with the stale X-Pages 2; page 3 is new (fresh, the live X-Pages 4) and full, page 4 fresh and short.
  const grew = await fit(pagesOfN(1, [NOT_MODIFIED(FULL, 2), NOT_MODIFIED(FULL, 2), { status: 200, body: FULL, pages: 4 }, { status: 200, body: rig, pages: 4 }]));
  assert.ok('byStructure' in grew.r, JSON.stringify(grew.r));
  assert.deepEqual([grew.r.pages, grew.r.byStructure.get(S2)?.rigTypeIds], [4, [RIG_TE]]);
  assert.deepEqual(grew.pages, [1, 2, 3, 4]);
  assert.deepEqual(grew.seen, [[1, 2], [2, 2], [3, 4], [4, 4]]);
  // The fresh page past the count names it: when that is the page itself, nothing past it is read.
  const named = await fit(pagesOfN(1, [NOT_MODIFIED(FULL, 1), { status: 200, body: FULL, pages: 2 }]));
  assert.ok('byStructure' in named.r, JSON.stringify(named.r));
  assert.deepEqual([named.r.pages, named.pages], [2, [1, 2]]);
  // Every page from the cache (the disk tier), page 2 full: page 3 too; it is short, the list ends there.
  const cached = await fit(pagesOfN(1, [NOT_MODIFIED(FULL, 1), NOT_MODIFIED(FULL, 1), NOT_MODIFIED(rig, 1)]));
  assert.ok('byStructure' in cached.r, JSON.stringify(cached.r));
  assert.deepEqual([cached.r.pages, cached.pages, cached.seen], [3, [1, 2, 3], [[1, 1], [2, 2], [3, 3]]]);
  // A page past the count of another generation, or a fresh one that names fewer pages than it is, is two lists.
  const other = await fit(pagesOfN(1, [NOT_MODIFIED(FULL, 1), { status: 200, body: rig, pages: 2, lastModified: LM_NEXT }]));
  assert.deepEqual(other.r, { state: 'partial', reason: 'snapshot-mixed', characterId: 1 });
  const fewer = await fit(pagesOfN(1, [NOT_MODIFIED(FULL, 1), NOT_MODIFIED(FULL, 1), { status: 200, body: rig, pages: 2 }]));
  assert.deepEqual(fewer.r, { state: 'partial', reason: 'pages-changed', characterId: 1 });
  // Never past CORP_ASSET_PAGES_MAX pages: a list that seems to go on forever is too many pages, the page past the bound is not read.
  const endless = await fit(pagesOfN(1, Array.from({ length: CORP_ASSET_PAGES_MAX + 5 }, () => NOT_MODIFIED(FULL, 1))));
  assert.deepEqual(endless.r, { state: 'partial', reason: 'too-many-pages', characterId: 1 });
  assert.equal(endless.pages.length, CORP_ASSET_PAGES_MAX);
  // Exactly CORP_ASSET_PAGES_MAX full pages, all from the cache: page MAX + 1 may exist unseen (a 304 keeps the stale X-Pages), so the read
  // cannot prove the list ends at the bound. It stays too many pages and never asks for page MAX + 1.
  const atMax = await fit(pagesOfN(1, Array.from({ length: CORP_ASSET_PAGES_MAX }, () => NOT_MODIFIED(FULL, CORP_ASSET_PAGES_MAX))));
  assert.deepEqual(atMax.r, { state: 'partial', reason: 'too-many-pages', characterId: 1 });
  assert.equal(Math.max(...atMax.pages), CORP_ASSET_PAGES_MAX);
  // The read past the count keeps the read's stop reasons and failures, and tries no other character.
  const second = pagesOfN(2, [{ status: 200, body: rig }]);
  const past = (a: Answer): Record<string, Answer> => ({ ...pagesOfN(1, [NOT_MODIFIED(FULL, 1), a]), ...second });
  for (const [a, want] of [
    [{ throw: 'rate_limited' }, { state: 'rate_limited' }], [{ throw: 'esi_paused' }, { state: 'esi_paused' }],
    [{ throw: 'gateway_disposed' }, { state: 'gateway_disposed' }], [{ throw: 'network', message: 'down' }, { state: 'partial', reason: 'error', characterId: 1 }],
    [DEAD_TOKEN, { state: 'partial', reason: 'error', characterId: 1 }], [NO_TOKEN_SCOPE(1, ASSET_SCOPE), { state: 'partial', reason: 'error', characterId: 1 }],
    [{ status: 403 }, { state: 'partial', reason: 'status', characterId: 1 }], [{ status: 502 }, { state: 'partial', reason: 'status', characterId: 1 }],
    [{ status: 200, body: { error: 'x' } }, { state: 'partial', reason: 'body', characterId: 1 }],
    [{ status: 200, body: rig, pages: 1, fromCache: true, lastModified: null }, { state: 'partial', reason: 'snapshot-mixed', characterId: 1 }],
  ] as [Answer, unknown][]) {
    const r = await fit(past(a), [1, 2]);
    assert.deepEqual(r.r, want, JSON.stringify(a));
    assert.deepEqual(r.esi.calls.map((c) => c.characterId), [1, 1], JSON.stringify(a));
  }
});

test('a cached page 1 with a stale count: the fresh pages name the count, a list that grew or shrank reads in one import', async () => {
  // Many imports in one test: each reads a window later, so the failed answers of the earlier ones never fill it (budget.ts).
  let clock = 0;
  const now = (): number => clock;
  const fit = async (answers: Record<string, Answer>) => {
    const esi = pagedEsi(answers);
    clock += FAILED_WINDOW_MS;
    return { r: await readCorpFittings(esi, CORP, [1], () => {}, { ...fitOpts, now }), pages: pageNos(esi) };
  };
  const rig = [item(S1, 'RigSlot0', RIG_ME)];
  // The list grew from 2 pages to 3 while page 1's body stayed: page 1 is a 304 with the stale X-Pages 2, pages 2 and 3 are fresh with 3.
  const grew = await fit(pagesOfN(1, [NOT_MODIFIED(FULL, 2), { status: 200, body: FULL, pages: 3 }, { status: 200, body: rig, pages: 3 }]));
  assert.ok('byStructure' in grew.r, JSON.stringify(grew.r));
  assert.deepEqual([grew.r.pages, grew.pages, grew.r.byStructure.get(S1)?.rigTypeIds], [3, [1, 2, 3], [RIG_ME]]);
  // ... and past the page bound: too many pages, read no further.
  const huge = await fit(pagesOfN(1, [NOT_MODIFIED(FULL, 2), { status: 200, body: FULL, pages: CORP_ASSET_PAGES_MAX + 1 }]));
  assert.deepEqual([huge.r, huge.pages], [{ state: 'partial', reason: 'too-many-pages', characterId: 1 }, [1, 2]]);
  // The list shrank from 3 pages to 2: page 2 changed (fresh, X-Pages 2), so page 3 is never asked for.
  const shrank = await fit(pagesOfN(1, [NOT_MODIFIED(FULL, 3), { status: 200, body: rig, pages: 2 }]));
  assert.ok('byStructure' in shrank.r, JSON.stringify(shrank.r));
  assert.deepEqual([shrank.r.pages, shrank.pages], [2, [1, 2]]);
  // The list shrank and page 2 is a 304 too: page 3 (page 1's stale count) answers 404. A short page 2 ends the list at once.
  const shortEnd = await fit(pagesOfN(1, [NOT_MODIFIED(FULL, 3), NOT_MODIFIED(rig, 3)]));
  assert.ok('byStructure' in shortEnd.r, JSON.stringify(shortEnd.r));
  assert.deepEqual([shortEnd.r.pages, shortEnd.pages], [2, [1, 2, 3]]);
  // A full page 2: a 404 alone may be a passing fault on a page that exists. The first import is partial; the next one that meets the same
  // 404 ends the list there (the Assets plugin's endsAtNotFound, `repeated`).
  const full2 = pagesOfN(1, [NOT_MODIFIED(FULL, 3), NOT_MODIFIED(FULL, 3)]);
  const first = await fit(full2);
  assert.deepEqual([first.r, first.pages], [{ state: 'partial', reason: 'count-unproven', characterId: 1 }, [1, 2, 3]]);
  const again = await fit(full2);
  assert.ok('byStructure' in again.r, JSON.stringify(again.r));
  assert.deepEqual([again.r.pages, again.pages], [2, [1, 2, 3]]);
  // Only the same 404 right after: a read in between with another ending, or a 404 on another page or of another count, starts over.
  const stateOf = (r: Awaited<ReturnType<typeof readCorpFittings>>): string => ('state' in r ? r.state : 'ok');
  const unproven = async (a: Record<string, Answer>) => stateOf((await fit(a)).r);
  // The end holds on every later import that meets the same 404: the read that ends there keeps the note (Assets keeps it stored).
  assert.equal(await unproven(full2), 'ok');
  assert.equal(await unproven(full2), 'ok');
  // Only the same 404 right after: a read in between with another ending starts over.
  await fit(pagesOfN(1, [{ status: 200, body: rig }]));
  assert.equal(await unproven(full2), 'partial');
  // Page 3 of 4, then page 4 of 4 (the same count, another page), then page 3 of 3 (the same page, another count).
  assert.equal(await unproven(pagesOfN(1, [NOT_MODIFIED(FULL, 4), NOT_MODIFIED(FULL, 4)])), 'partial');
  assert.equal(await unproven(pagesOfN(1, [NOT_MODIFIED(FULL, 4), NOT_MODIFIED(FULL, 4), NOT_MODIFIED(FULL, 4)])), 'partial');
  assert.equal(await unproven(full2), 'partial');
  // A stop between the two imports forgets the 404 too: when in doubt, partial.
  assert.deepEqual((await fit({ ...full2, [`1 ${assetsPath} 2`]: { throw: 'rate_limited' } })).r, { state: 'rate_limited' });
  assert.equal(await unproven(full2), 'partial');
  // Each corporation has its own: another corporation's 404 is not this one's, and this one's read leaves the other's alone.
  await fit(pagesOfN(1, [{ status: 200, body: rig }]));
  const full2Of2 = Object.fromEntries(Object.entries(full2).map(([k, a]) => [k.replace(assetsPath, `/corporations/${CORP2}/assets`), a]));
  const corp2 = () => { clock += FAILED_WINDOW_MS; return readCorpFittings(pagedEsi(full2Of2), CORP2, [1], () => {}, { ...fitOpts, now }); };
  assert.deepEqual(await corp2(), { state: 'partial', reason: 'count-unproven', characterId: 1 });
  assert.equal(await unproven(full2), 'partial');
  const corp2Again = await corp2();
  assert.ok('byStructure' in corp2Again && corp2Again.pages === 2, JSON.stringify(corp2Again));
  await fit(pagesOfN(1, [{ status: 200, body: rig }]));
  // A 404 on a page within a live count (a fresh page named it) is a failed page, never an end.
  assert.deepEqual((await fit(pagesOfN(1, [{ status: 200, body: FULL, pages: 3 }, NOT_MODIFIED(rig, 3)]))).r, { state: 'partial', reason: 'status', characterId: 1 });
  assert.deepEqual((await fit(pagesOfN(1, [NOT_MODIFIED(FULL, 3), { status: 200, body: FULL, pages: 3 }]))).r, { state: 'partial', reason: 'status', characterId: 1 });
  // A fresh page that names fewer pages than its own number: the list changed while it was read.
  assert.deepEqual((await fit(pagesOfN(1, [NOT_MODIFIED(FULL, 3), NOT_MODIFIED(FULL, 3), { status: 200, body: rig, pages: 2 }]))).r,
    { state: 'partial', reason: 'pages-changed', characterId: 1 });
});

test('pages go one at a time on lane 1', async () => {
  const good = [item(S1, 'RigSlot0', RIG_ME)];
  const esi = pagedEsi(pagesOf3(1, good, good, good));
  const r = await readCorpFittings(esi, CORP, [1], () => {}, fitOpts);
  assert.ok('byStructure' in r);
  assert.equal(esi.maxOut, 1);
  assert.equal(esi.calls.length, 3);
  assert.ok(esi.calls.every((c) => c.lane === 1));
});

test('T11 each corporation lists its own characters in host order, for the assets read', async () => {
  const esi = fakeEsi({ ...member(1, 98_200_001), ...member(2, 98_200_002), ...member(3, 98_200_001), ...structures(1, 98_200_001, { status: 200, body: [] }), ...structures(2, 98_200_002, { status: 403 }) });
  const r = await readCorpStructures(esi, [1, 2, 3], { catalog: { structures: [] } });
  assert.equal(r.perCorp.map((c) => `${c.corporationId}:${c.characters.join(',')}`).join('|'), '98200001:1,3|98200002:2');
});

test('budget: a failed answer holds a slot of the window until the window passes', () => {
  for (let i = 0; i < FAILED_MAX - 1; i++) { const t = takeSlot(1000); assert.ok('open' in t); closeSlot(t, 1000); }
  assert.ok(!('waitMs' in takeSlot(1000)), 'one slot is still free');
  assert.deepEqual(takeSlot(1000), { waitMs: FAILED_WINDOW_MS });
  assert.ok(!('waitMs' in takeSlot(1000 + FAILED_WINDOW_MS)), 'the recorded failures left the window');
});
