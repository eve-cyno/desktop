import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FakeStorage, KEY_RE } from './fakes/storage.js';
import { Store, StoreError } from '../src/store/store.js';
import type { ResetInfo } from '../src/store/store.js';
import { createUuid7, isUuid7, uuid7 } from '../src/store/uuid7.js';
import {
  DRAFT_KEY, MARKET_KEY, META_KEY, PROJ_INDEX_KEY, SETTINGS_KEY, facKey, factsKey, keyFamily, quarantineKey, revKey,
} from '../src/store/keys.js';
import type { Basis, FacilityProfile, Fact, MyMarket, ProjectEntry, Revision, Settings, WizardDraft } from '../src/store/schema.js';
import { fromDraft } from '../src/plan/input.js';
import { ISK_DIGITS_MAX, formatIsk, parseIsk } from '../src/store/isk.js';
import { PLAN_INPUT_KEYS, PLAN_OUTPUT_KEYS, levelOf as levelOfFromSchema } from '../src/store/schema.js';
import {
  BUDGET_BASIS, FACTS_CHUNK_MAX, FULL_BYTES, MAX_VALUE_BYTES, STORE_FULL_TEXT, WARN_BYTES, entryBytes, levelOf,
} from '../src/store/budget.js';
import {
  MARKET_NAME_BYTES_MAX, MARKET_NAME_MAX, marketName, validateDraft, validateFact, validateFactsChunk, validateMarket, validateRevision, validateSettings,
  validateStored,
} from '../src/store/validate.js';
import { MIGRATIONS } from '../src/store/migrate.js';
import type { Problem } from '../src/store/validate.js';
import type { StorageNamespace } from '@eve-cyno/plugin-api';

// build/test/ -> the plugin root -> the repo root
const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

const T0 = Date.UTC(2026, 11, 4, 12, 0, 0);
const clock = (start = T0) => { let t = start; return { now: () => t, add: (ms: number) => { t += ms; } }; };
const ids = createUuid7({ now: () => T0 });
const PID = ids();

const facility = (over: Partial<FacilityProfile> = {}): FacilityProfile => ({
  id: ids(), label: 'Titan yard', kind: 'structure', structureTypeId: 35827, systemId: 30000142, security: 'null',
  rigTypeIds: [], source: { label: 'user', systemId: 'user', structureTypeId: 'user' }, ...over,
});
const rev = (n: number): Revision => ({
  id: PID, rev: n, baseRev: n > 1 ? n - 1 : null, createdAt: T0, basis: null, sdeBuild: '3142455',
  engineVersion: '2.0.0', inputsHash: 'ab'.repeat(32), input: { targets: [{ typeId: 11567, quantity: 1 }], me: 10, te: 20 },
});
const fact = (over: Partial<Fact> = {}): Fact => ({ id: ids(), at: '2026-12-04T12:00:00.000Z', kind: 'step_done_manual', ...over });
const meta = { schema: 5, createdAt: '2026-12-01T00:00:00.000Z', quotaBytesSeen: 0 };
/** A store as 0.1.0 wrote it (schema 1). */
const meta1 = { ...meta, schema: 1 };
/** A store at schema 2 (2026-12-08 to 2026-12-20). */
const meta2 = { ...meta, schema: 2 };

async function rejects(p: Promise<unknown>, code: string, retryable?: boolean): Promise<StoreError> {
  try { await p; } catch (e) {
    assert.ok(e instanceof StoreError, `a StoreError, got ${String(e)}`);
    assert.equal(e.code, code);
    if (retryable !== undefined) assert.equal(e.retryable, retryable);
    return e;
  }
  assert.fail(`expected a rejection with ${code}`);
}

// ---- keys ----

test('the fake mirrors the host KEY_RE byte for byte', () => {
  const src = readFileSync(join(repo, 'host', 'src', 'storage.ts'), 'utf8');
  assert.ok(src.includes(`export const KEY_RE = ${KEY_RE.source.replace(/^/, '/')}/;`), 'host/src/storage.ts KEY_RE changed: update the fake');
});

test('key families: every generated key matches the host KEY_RE and parses back to its family', () => {
  const fid = ids();
  const cases: [string, string][] = [
    [META_KEY, 'meta'], [SETTINGS_KEY, 'settings'], [facKey(fid), 'fac'], [PROJ_INDEX_KEY, 'proj:index'],
    [revKey(PID, 1), 'rev'], [revKey(PID, 9999), 'rev'], [revKey(PID, 99999), 'rev'], [factsKey(PID, 0), 'facts'],
    [factsKey(PID, 123), 'facts'], [DRAFT_KEY, 'wizard:draft'], [MARKET_KEY, 'market'], [quarantineKey(revKey(PID, 99999), T0), 'quarantine'],
  ];
  for (const [k, fam] of cases) {
    assert.match(k, KEY_RE, k);
    assert.ok(!k.startsWith('__'), k);
    assert.equal(keyFamily(k)?.family, fam, k);
  }
  assert.equal(revKey(PID, 9999).length, 50, 'a 36-char UUID with a four-digit rev');
  assert.equal(revKey(PID, 99999).length, 51, 'a five-digit rev');
  assert.deepEqual(keyFamily(revKey(PID, 7)), { family: 'rev', id: PID, n: 7 });
  assert.deepEqual(keyFamily(factsKey(PID, 2)), { family: 'facts', id: PID, n: 2 });
  assert.deepEqual(keyFamily(facKey(fid)), { family: 'fac', id: fid });
  for (const bad of ['fac:nope', 'proj:x:rev:1', `proj:${PID}:rev:0`, `proj:${PID}:rev:01`, `proj:${PID}:facts:-1`, 'wizard', 'metax', 'market:x', 'Market', `fac:${fid.toUpperCase()}`]) {
    assert.equal(keyFamily(bad), null, bad);
  }
  assert.throws(() => revKey(PID, 0)); assert.throws(() => revKey(PID, 1.5)); assert.throws(() => facKey('x')); assert.throws(() => factsKey(PID, -1));
});

// ---- UUIDv7 ----

test('uuid7: RFC 9562 version 7, variant 10, the 48-bit ms timestamp', () => {
  const at = 0x0189_abcd_ef01;
  const u = createUuid7({ now: () => at })();
  assert.ok(isUuid7(u), u);
  const hex = u.replaceAll('-', '');
  assert.equal(parseInt(hex.slice(0, 12), 16), at, 'unix_ts_ms');
  assert.equal(hex[12], '7', 'version');
  assert.equal(parseInt(hex[16]!, 16) >> 2, 0b10, 'variant');
  assert.ok(isUuid7(uuid7()));
  assert.equal(isUuid7('0189abcd-ef01-4000-8000-000000000000'), false, 'version 4');
  assert.equal(isUuid7('0189abcd-ef01-7000-c000-000000000000'), false, 'variant 110');
});

test('uuid7: time order across ms, monotonic within one ms and when the clock steps back', () => {
  const c = clock();
  const gen = createUuid7({ now: c.now });
  const out: string[] = [];
  for (let i = 0; i < 5000; i++) { out.push(gen()); if (i % 1000 === 999) c.add(1); }
  c.add(-10_000); // the wall clock steps back
  for (let i = 0; i < 100; i++) out.push(gen());
  for (let i = 1; i < out.length; i++) assert.ok(out[i - 1]! < out[i]!, `order at ${i}`);
  assert.equal(new Set(out).size, out.length);
});

test('uuid7: the random bits come from crypto.getRandomValues, never Math.random', () => {
  const orig = Math.random;
  Math.random = () => { throw new Error('Math.random used'); };
  try { for (let i = 0; i < 10; i++) assert.ok(isUuid7(uuid7())); } finally { Math.random = orig; }
  let calls = 0;
  const gen = createUuid7({ now: () => T0, random: b => { calls++; b.fill(0xff); } });
  assert.ok(isUuid7(gen()));
  assert.ok(calls > 0);
});

// ---- migration ----

test('migrate-empty: an empty store gets meta {schema: 5} and nothing else', async () => {
  const s = new FakeStorage();
  const c = clock();
  const st = await Store.open(s, { now: c.now });
  assert.deepEqual(s.writes().map(w => [w.op, w.key]), [['set', 'meta']]);
  assert.deepEqual(s.ownKeys(), ['meta']);
  assert.deepEqual(s.peek('meta'), { schema: 5, createdAt: '2026-12-04T12:00:00.000Z', quotaBytesSeen: 0 });
  assert.deepEqual(st.getSettings(), {});
  assert.deepEqual(st.listFacilities(), []);
  assert.deepEqual(st.getProjectIndex(), []);
  assert.equal(st.getDraft(), null);
  // A second open of the same store writes nothing.
  const n = s.writes().length;
  await Store.open(s, { now: c.now });
  assert.equal(s.writes().length, n);
});

test('a host-quarantined file opens as a new store (the host keeps no marker the plugin can read)', async () => {
  const s = new FakeStorage({ initial: { meta, settings: { hub: 'jita' } } });
  s.corruptFile();
  const st = await Store.open(s, { now: clock().now });
  assert.deepEqual(s.ownKeys(), ['meta']);
  assert.deepEqual(st.getSettings(), {});
});

test('meta.schema 6 gives schema_newer and writes nothing', async () => {
  const s = new FakeStorage({ initial: { meta: { ...meta, schema: 6 }, settings: { hub: 'jita' } } });
  await rejects(Store.open(s), 'schema_newer', false);
  assert.equal(s.writes().length, 0);
  assert.deepEqual(s.peek('meta'), { ...meta, schema: 6 });
  // Schema 5 is this build's own: it opens and writes nothing.
  const s2 = new FakeStorage({ initial: { meta: { ...meta, schema: 5 }, settings: { hub: 'jita' } } });
  const st2 = await Store.open(s2, { now: clock().now });
  assert.equal(s2.writes().length, 0);
  assert.deepEqual(st2.getSettings(), { hub: 'jita' });
});

test('a schema-1 store opens at 5 with every row unchanged', async () => {
  const fac = facility({ services: [35892], source: { label: 'user', systemId: 'user', structureTypeId: 'user', services: 'user' } });
  const npc = facility({ kind: 'npc', structureTypeId: undefined, stationId: 60003760, security: 'high',
    source: { label: 'user', stationId: 'esi', systemId: 'esi', security: 'esi' } });
  delete (npc as Partial<FacilityProfile>).structureTypeId;
  // 0.1.0 shape: source.services 'esi' with no services field.
  const esi = facility({ source: { label: 'user', systemId: 'user', structureTypeId: 'user', services: 'esi' } });
  assert.equal('services' in esi, false);
  const rows: Record<string, unknown> = {
    settings: { hub: 'amarr', priority: [PID] }, [facKey(fac.id)]: fac, [facKey(npc.id)]: npc, [facKey(esi.id)]: esi, [DRAFT_KEY]: null,
  };
  const s = new FakeStorage({ initial: { meta: meta1, ...rows } });
  const st = await Store.open(s, { now: clock().now });
  assert.deepEqual(s.writes().map(w => [w.op, w.key]), [['set', 'meta']], 'no step writes a row: the settings hold no splitRule');
  const m = s.peek('meta') as typeof meta;
  assert.deepEqual({ schema: m.schema, createdAt: m.createdAt }, { schema: 5, createdAt: meta1.createdAt }, 'only the schema moves');
  for (const [k, v] of Object.entries(rows)) assert.deepEqual(s.peek(k), v, k);
  assert.deepEqual(s.ownKeys().filter(k => k.startsWith('quarantine:')), []);
  assert.deepEqual(st.getFacility(fac.id), fac);
  assert.deepEqual(st.getFacility(npc.id), npc);
  assert.deepEqual(st.getFacility(esi.id), esi);
  assert.deepEqual(st.getSettings(), rows.settings);
});

test('a pending meta that moves the schema goes first: no write lands ahead of it, and the failure is retryable', async () => {
  const s = new FakeStorage({ initial: { meta: meta1 } });
  const w = failingKey(s, 'meta');
  const st = await Store.open(w, { now: clock().now });
  assert.equal((s.peek('meta') as typeof meta).schema, 1, 'the schema-5 meta is pending');
  const f = facility({ services: [35892], source: { label: 'user', systemId: 'user', structureTypeId: 'user', services: 'esi' } });
  const n = s.writes().length;
  await rejects(st.putFacility(f), 'unavailable', true);
  await rejects(st.setSettings({ hub: 'jita' }), 'unavailable', true);
  assert.equal(s.writes().length, n, 'no row was written');
  assert.equal(s.peek(facKey(f.id)), undefined);
  assert.equal(st.getFacility(f.id), null);
  assert.equal((s.peek('meta') as typeof meta).schema, 1);
  w.failing = false;
  await st.putFacility(f);
  assert.equal((s.peek('meta') as typeof meta).schema, 5);
  assert.deepEqual(s.peek(facKey(f.id)), f);
  assert.deepEqual(s.writes().slice(n).map(x => x.key), ['meta', facKey(f.id)], 'meta first, then the row');
  // A store with no meta in storage: the first meta sets the schema, so it goes first too.
  const s2 = new FakeStorage();
  const w2 = failingKey(s2, 'meta');
  const st2 = await Store.open(w2, { now: clock().now });
  await rejects(st2.setSettings({ hub: 'jita' }), 'unavailable', true);
  assert.deepEqual(s2.writes(), []);
  w2.failing = false;
  await st2.setSettings({ hub: 'jita' });
  assert.deepEqual(s2.writes().map(x => x.key), ['meta', 'settings']);
});

test('a pending meta at the schema in storage does not block a write, also after the open moved the schema', async () => {
  const g = facility();
  const s = storageAt(WARN_BYTES - sizeOf(facKey(g.id), g), {}, { seen: 0 });
  await s.set({ key: 'meta', value: { ...(s.peek('meta') as typeof meta), schema: 1 } });
  const w = failingKey(s, 'meta');
  w.failing = false;
  const st = await Store.open(w, { now: clock().now });
  assert.equal((s.peek('meta') as typeof meta).schema, 5, 'the open wrote the schema-5 meta');
  w.failing = true;
  await st.putFacility(g); // level change: the meta write is refused, kept pending at this build's schema
  await st.setSettings({ hub: 'jita' }); // the flush is refused again; the schema in storage is 5, so the write goes through
  assert.deepEqual(s.peek('settings'), { hub: 'jita' });
});

// ---- validators ----

test('a value with an unknown field is refused before the host call', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s);
  const before = s.calls.length;
  await rejects(st.setSettings({ hub: 'jita', extra: 1 } as never), 'invalid', false);
  await rejects(st.putFacility({ ...facility(), name: 'Sotiyo' } as never), 'invalid', false);
  await rejects(st.putFacility({ ...facility(), source: { label: 'user', structureName: 'esi' } } as never), 'invalid', false);
  await rejects(st.appendFact(PID, { ...fact(), job: {} } as never), 'invalid', false);
  await rejects(st.putRev({ ...rev(1), result: {} } as never), 'invalid', false);
  await rejects(st.putRev({ ...rev(1), input: { targets: [], jobs: [] } } as never), 'invalid', false);
  await rejects(st.putDraft({} as never), 'invalid', false);
  assert.equal(s.calls.length, before, 'no call reached the host');
  assert.deepEqual(st.getSettings(), {});
});

test('rulings: ESI services are stored (owner 2026-12-08), plan output is refused as derived, the index summary is marked derived', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s);
  const f = facility({ services: [35892], source: { label: 'user', systemId: 'esi', structureTypeId: 'esi', services: 'esi' } });
  await st.putFacility(f);
  assert.deepEqual((s.peek(facKey(f.id)) as FacilityProfile).services, [35892], 'module type ids from ESI are stored');
  assert.deepEqual(st.getFacility(f.id)!.services, [35892]);
  const own = facility({ services: [35892], source: { label: 'user', services: 'user' } });
  await st.putFacility(own);
  assert.deepEqual(st.getFacility(own.id)!.services, [35892], 'services the user entered are kept');
  await rejects(st.putFacility(facility({ kind: 'npc' })), 'invalid', false);
  await rejects(st.putFacility(facility({ security: 'nullsec' as never })), 'invalid', false);
  await rejects(st.putFacility(facility({ rigTypeIds: [1, 2, 3, 4] })), 'invalid', false);
  for (const k of ['result', 'jobs', 'tree', 'buyList', 'totals']) {
    const e = await rejects(st.putRev({ ...rev(1), [k]: [] } as never), 'invalid', false);
    assert.ok(e.problems!.some(p => p.path === `$.${k}` && p.reason.startsWith('derived')), k);
    const e2 = await rejects(st.putRev({ ...rev(1), input: { ...rev(1).input, [k]: [] } }), 'invalid', false);
    assert.ok(e2.problems!.some(p => p.path === `$.input.${k}` && p.reason.startsWith('derived')), k);
  }
  await rejects(st.putRev({ ...rev(2), baseRev: 2 }), 'invalid', false);
  const entry = { id: PID, name: 'A', status: 'active' as const, priority: 0, headRev: 1, createdAt: '2026-12-04T12:00:00.000Z',
    summary: { derived: true as const, asOf: '2026-12-04T12:00:00.000Z' } };
  await st.putProjectIndex([entry]);
  await rejects(st.putProjectIndex([{ ...entry, summary: { asOf: entry.summary.asOf } as never }]), 'invalid', false);
  await rejects(st.putProjectIndex([{ ...entry, summary: { ...entry.summary, derived: false } as never }]), 'invalid', false);
  await st.putProjectIndex([{ ...entry, summary: { ...entry.summary, finishAt: entry.summary.asOf, finishAtLeast: true } }]);
  await rejects(st.putProjectIndex([{ ...entry, summary: { ...entry.summary, finishAtLeast: false } as never }]), 'invalid', false);
  await rejects(st.appendFact(PID, fact({ kind: 'correction' })), 'invalid', false);
  await st.appendFact(PID, fact({ kind: 'correction', ref: ids() }));
});

test('every family round-trips through the host and a reopen', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s);
  const f = facility({ taxE4: 100, activityTaxE4: { '1': 50, '11': 75 }, rigOverlap: 'multiply' });
  await st.setSettings({ hub: 'jita', priceBasis: 'depth', ownPrices: { '34': '512' }, defaultFacility: { '1': f.id }, assist: false });
  await st.putFacility(f);
  await st.putProjectIndex([{ id: PID, name: 'Avatar', status: 'active', priority: 1, headRev: 2, createdAt: '2026-12-04T12:00:00.000Z',
    summary: { derived: true, asOf: '2026-12-04T12:00:00.000Z', progressPct: 0 } }]);
  await st.putRev(rev(1)); await st.putRev(rev(2));
  await st.appendFact(PID, fact()); await st.appendFact(PID, fact({ kind: 'job_linked', jobKey: 'p:11567:1:0', esiJobId: 123456789 }));
  await st.putDraft(null);
  const again = await Store.open(s);
  assert.deepEqual(again.getSettings(), st.getSettings());
  assert.deepEqual(again.listFacilities(), [f]);
  assert.deepEqual(again.getFacility(f.id), f);
  assert.equal(again.getProjectIndex()[0]!.name, 'Avatar');
  assert.deepEqual(again.getRev(PID, 2), rev(2));
  assert.equal(again.getRev(PID, 3), null);
  assert.deepEqual(again.getFacts(PID).map(x => x.kind), ['step_done_manual', 'job_linked']);
  assert.equal(await again.deleteFacility(f.id), true);
  assert.equal(again.getFacility(f.id), null);
  for (const k of s.ownKeys()) assert.match(k, KEY_RE);
  assert.equal(again.usage().basis, 20_000_000);
  assert.equal(again.usage().level, 'ok');
});

test('usage counts UTF-8 JSON bytes plus the key length of every key', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s, { now: clock().now });
  const metaBytes = JSON.stringify(s.peek('meta')).length + 'meta'.length;
  assert.equal(st.usage().bytes, metaBytes);
  await st.setSettings({ hub: 'jita' });
  assert.equal(st.usage().bytes, metaBytes + JSON.stringify({ hub: 'jita' }).length + 'settings'.length);
  await st.putFacility(facility({ label: 'Żółw' })); // non-ASCII: bytes, not UTF-16 units
  const reopened = await Store.open(s);
  assert.equal(reopened.usage().bytes, st.usage().bytes, 'recounted the same on open');
});

// ---- corrupt values ----

test('a corrupt stored value is quarantined, the key reset, meta.lastReset recorded, onReset fires once', async () => {
  const bad = { hub: 'nowhere', legacy: true };
  const s = new FakeStorage({ initial: { meta, settings: bad } });
  const c = clock();
  const st = await Store.open(s, { now: c.now });
  const qk = quarantineKey('settings', T0);
  assert.deepEqual(s.peek(qk), bad, 'the value moved aside as it was');
  assert.equal(s.peek('settings'), undefined, 'the key is back to its empty form');
  assert.deepEqual(st.getSettings(), {});
  const m = s.peek('meta') as { lastReset?: { at: string; reason: string } };
  assert.equal(m.lastReset?.at, '2026-12-04T12:00:00.000Z');
  assert.match(m.lastReset!.reason, /settings/);
  const seen: ResetInfo[] = [];
  st.onReset(i => seen.push(i));
  st.onReset(i => seen.push(i));
  await new Promise(r => setTimeout(r, 0));
  assert.equal(seen.length, 1, 'one reset, heard once');
  assert.deepEqual(seen[0]!.keys, ['settings']);
  // A reopen finds nothing corrupt and fires nothing.
  const again = await Store.open(s, { now: c.now });
  let n = 0; again.onReset(() => { n++; });
  await new Promise(r => setTimeout(r, 0));
  assert.equal(n, 0);
  assert.ok(again.usage().bytes > 0);
});

test('a corrupt value that does not fit the quota is dropped, and the key still resets', async () => {
  const big = { id: 'x', blob: 'z'.repeat(700_000) }; // fits the 1 MiB value cap, but not twice into a 1 MiB quota
  const fid = ids();
  const s = new FakeStorage({ quotaMB: 1, initial: { meta, [facKey(fid)]: big } });
  const st = await Store.open(s, { now: clock().now });
  assert.deepEqual(s.ownKeys(), ['meta']);
  assert.ok(st.getFacility(fid) === null, 'the corrupt profile is not served'); // boolean: no diff of a 700 KB value
  let n = 0; st.onReset(() => { n++; });
  await new Promise(r => setTimeout(r, 0));
  assert.equal(n, 1);
});

test('a stored profile that names a facility, or marks a tax as ESI, is corrupt and reset; ESI services are kept', async () => {
  const withServices = facility({ services: [35892], source: { label: 'user', services: 'esi' } });
  const withName = { ...facility(), structureName: 'Some Keepstar' };
  const withEsiTax = facility({ taxE4: 100, source: { label: 'user', taxE4: 'esi' } });
  const s = new FakeStorage({ initial: { meta, [facKey(withServices.id)]: withServices, [facKey(withName.id)]: withName, [facKey(withEsiTax.id)]: withEsiTax } });
  const st = await Store.open(s, { now: clock().now });
  assert.deepEqual(st.listFacilities(), [withServices]);
  assert.deepEqual(s.ownKeys().filter(k => k.startsWith('fac:')), [facKey(withServices.id)]);
  assert.equal(s.ownKeys().filter(k => k.startsWith('quarantine:fac:')).length, 2);
});

test('a corrupt meta is quarantined and rewritten fresh with lastReset', async () => {
  const s = new FakeStorage({ initial: { meta: { schema: 'one' }, settings: { hub: 'amarr' } } });
  const st = await Store.open(s, { now: clock().now });
  const m = s.peek('meta') as Record<string, unknown>;
  assert.equal(m.schema, 5);
  assert.ok(m.lastReset);
  assert.deepEqual(s.peek(quarantineKey('meta', T0)), { schema: 'one' });
  assert.deepEqual(st.getSettings(), { hub: 'amarr' }, 'the other keys are kept');
});

// ---- failed writes ----

test('unavailable on write is a retryable error and the in-memory state is unchanged', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s);
  await st.setSettings({ hub: 'jita' });
  const f = facility();
  await st.putFacility(f);
  const usage = st.usage();
  s.failWrites = true;
  await rejects(st.setSettings({ hub: 'amarr' }), 'unavailable', true);
  await rejects(st.putFacility({ ...f, label: 'Other' }), 'unavailable', true);
  await rejects(st.deleteFacility(f.id), 'unavailable', true);
  await rejects(st.appendFact(PID, fact()), 'unavailable', true);
  assert.deepEqual(st.getSettings(), { hub: 'jita' });
  assert.deepEqual(st.getFacility(f.id), f);
  assert.deepEqual(st.getFacts(PID), []);
  assert.deepEqual(st.usage(), usage);
  s.failWrites = false; // the host's retry succeeded: the same call now goes through
  await st.setSettings({ hub: 'amarr' });
  assert.deepEqual(st.getSettings(), { hub: 'amarr' });
});

test('a failed write never leaves the in-memory cache ahead of storage', async () => {
  const s = new FakeStorage({ quotaMB: 1 });
  const st = await Store.open(s);
  const f = facility();
  await st.putFacility(f);
  // A host quota refusal (1 MiB quota, two revisions of about 600 KB) is store_full and changes nothing.
  const big = (n: number): Revision => ({ ...rev(n), input: { targets: Array.from({ length: 20_000 }, (_, i) => ({ typeId: 10_000 + i, quantity: 99 })) } });
  await st.putRev(big(1));
  const before = st.usage();
  await rejects(st.putRev(big(2)), 'store_full', false);
  // Boolean checks only: a failing assert.equal on a 600 KB value builds a diff that runs past the 2G test cap.
  assert.ok(st.getRev(PID, 2) === null, 'the refused revision is not cached');
  assert.ok(s.peek(revKey(PID, 2)) === undefined, 'the refused revision is not stored');
  assert.equal(st.usage().bytes, before.bytes);
  assert.equal(st.usage().level, 'full', 'a host quota refusal reads as full (plan 5.3)');
  // A new facility that the host cannot write is not in the cache either.
  s.failWrites = true;
  const lost = facility({ id: ids() });
  await rejects(st.putFacility(lost), 'unavailable', true);
  assert.equal(st.getFacility(lost.id), null);
  s.failWrites = false;
  for (const p of st.listFacilities()) assert.deepEqual(s.peek(facKey(p.id)), p, 'every cached profile is in storage');
  assert.equal(st.listFacilities().length, s.ownKeys().filter(k => k.startsWith('fac:')).length);
  // Returned values are copies: mutating one changes neither the cache nor storage.
  const got = st.getFacility(f.id)!;
  got.label = 'mutated';
  assert.equal(st.getFacility(f.id)!.label, 'Titan yard');
  // A value handed to a failing put and mutated afterwards does not leak in either.
  s.failWrites = true;
  const arg = facility({ id: f.id, label: 'pending' });
  await rejects(st.putFacility(arg), 'unavailable', true);
  arg.label = 'later';
  assert.equal(st.getFacility(f.id)!.label, 'Titan yard');
  assert.equal((s.peek(facKey(f.id)) as FacilityProfile).label, 'Titan yard');
});

test('a value over 1 MiB is refused by the Store before the host call', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s);
  const before = s.calls.length;
  const own: Record<string, string> = {};
  for (let i = 1; i <= 80_000; i++) own[String(i)] = '99999999'; // about 1.6 MB of JSON
  await rejects(st.setSettings({ ownPrices: own }), 'too_large', false);
  assert.equal(s.calls.length, before);
});

// ---- more cases ----

const tick = (): Promise<void> => new Promise(r => setTimeout(r, 0));
const resets = (st: Store): ResetInfo[] => { const seen: ResetInfo[] = []; st.onReset(i => seen.push(i)); return seen; };
const metaBytes = (m: unknown): number => new TextEncoder().encode(JSON.stringify(m)).length + 'meta'.length;

/** A storage that refuses `set` of one key with the host's `code` (`unavailable`) while `failing` is on; every other call goes through. */
function failingKey(inner: FakeStorage, key: string): StorageNamespace & { failing: boolean; code: string } {
  const w = {
    failing: true,
    code: 'unavailable',
    get: (p: { key: string }) => inner.get(p),
    delete: (p: { key: string }) => inner.delete(p),
    keys: () => inner.keys(),
    set: (p: { key: string; value: unknown }): Promise<true> =>
      (w.failing && p.key === key ? Promise.reject(Object.assign(new Error('storage is not writable'), { code: w.code })) : inner.set(p)),
  };
  return w;
}

test('r2-esi-ids-only: an NPC station prefilled from public ESI (stationId, security) is accepted; private fields from ESI are not', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s);
  const npc = facility({ kind: 'npc', structureTypeId: undefined, stationId: 60003760, security: 'high',
    source: { label: 'user', stationId: 'esi', systemId: 'esi', security: 'esi' } });
  delete (npc as Partial<FacilityProfile>).structureTypeId;
  await st.putFacility(npc);
  assert.deepEqual(st.getFacility(npc.id), npc);
  for (const k of ['taxE4', 'activityTaxE4', 'costIndexE4', 'kind', 'sovUpgradeConfirmed', 'exordium', 'rigOverlap']) {
    await rejects(st.putFacility(facility({ source: { label: 'user', [k]: 'esi' } })), 'invalid', false);
  }
});

test('rigTypeIds and services with source esi pass', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s);
  const f = facility({ structureTypeId: 35827, rigTypeIds: [37180], services: [35892, 35878],
    source: { label: 'user', structureTypeId: 'esi', systemId: 'esi', rigTypeIds: 'esi', services: 'esi' } });
  await st.putFacility(f);
  assert.deepEqual(s.peek(facKey(f.id)), f, 'stored as given, nothing stripped');
  assert.deepEqual(st.getFacility(f.id), f);
  const back = await Store.open(s, { now: clock().now });
  assert.deepEqual(back.getFacility(f.id), f, 'and it validates on the next open');
});

test('label with source esi passes', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s);
  const f = facility({ label: 'Home - Keepstar', source: { label: 'esi', systemId: 'esi', structureTypeId: 'esi' } });
  await st.putFacility(f);
  assert.deepEqual(s.peek(facKey(f.id)), f);
  const back = await Store.open(s, { now: clock().now });
  assert.deepEqual(back.getFacility(f.id), f);
});

test('esi on taxE4 is still refused', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s);
  const n = s.calls.length;
  const e = await rejects(st.putFacility(facility({ taxE4: 100, source: { label: 'esi', taxE4: 'esi' } })), 'invalid', false);
  assert.ok(e.problems!.some(p => p.path === '$.source.taxE4' && p.reason === 'not a field ESI fills'));
  assert.equal(s.calls.length, n, 'nothing reached the host');
});

test('a quarantine the host cannot write now aborts open with a retryable error and changes nothing; the retry resets once', async () => {
  const bad = { hub: 'nowhere', legacy: true };
  const s = new FakeStorage({ initial: { meta, settings: bad } });
  s.failWrites = true;
  await rejects(Store.open(s, { now: clock().now }), 'unavailable', true);
  assert.deepEqual(s.ownKeys(), ['meta', 'settings']);
  assert.deepEqual(s.peek('settings'), bad);
  assert.deepEqual(s.peek('meta'), meta, 'no reset recorded');
  s.failWrites = false;
  const st = await Store.open(s, { now: clock().now });
  assert.deepEqual(s.peek(quarantineKey('settings', T0)), bad);
  assert.equal(s.peek('settings'), undefined);
  assert.match((s.peek('meta') as { lastReset: { reason: string } }).lastReset.reason, /settings/);
  const seen = resets(st);
  await tick();
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0]!.keys, ['settings']);
});

/** A storage that refuses `delete` of the listed keys with the host's `unavailable`; every other call goes through. */
function failingDelete(inner: FakeStorage, keys: string[]): StorageNamespace {
  return {
    get: p => inner.get(p),
    keys: () => inner.keys(),
    set: p => inner.set(p),
    delete: p => (keys.includes(p.key) ? Promise.reject(Object.assign(new Error('storage is not writable'), { code: 'unavailable' })) : inner.delete(p)),
  };
}

test('no key is deleted before every quarantine copy succeeded: a retryable copy failure aborts open with no delete call', async () => {
  const bad = { hub: 'nowhere' };
  const s = new FakeStorage({ initial: { meta, settings: bad } });
  const w = failingKey(s, quarantineKey('settings', T0)); // only the copy fails; delete would work
  await rejects(Store.open(w, { now: clock().now }), 'unavailable', true);
  assert.deepEqual(s.peek('settings'), bad);
  assert.equal(s.calls.filter(c => c.op === 'delete').length, 0, 'no delete reached the host');
});

test('a migration step that makes settings invalid: the quarantine copy is the raw stored value, not the migrated one', async () => {
  const raw = { hub: 'jita', legacyHub: 'Jita IV' };
  const s = new FakeStorage({ initial: { meta: meta1, settings: raw } });
  const step = (): Map<string, unknown> => new Map<string, unknown>([['settings', { hub: 'nowhere' }]]);
  const st = await Store.open(s, { now: clock().now, migrations: { version: 2, steps: { 1: step } } });
  assert.deepEqual(s.peek(quarantineKey('settings', T0)), raw);
  assert.equal(s.peek('settings'), undefined);
  assert.deepEqual(st.getSettings(), {});
  const seen = resets(st);
  await tick();
  assert.deepEqual(seen.map(r => r.keys), [['settings']]);
});

test('a retryable delete failure after the copies are safe does not abort open: the reset is reported, undeleted keys stay for the next open', async () => {
  const badS = { hub: 'nowhere' };
  const badP = { not: 'an index' };
  const s = new FakeStorage({ initial: { meta, settings: badS, 'proj:index': badP } });
  const w = failingDelete(s, ['proj:index']);
  const st = await Store.open(w, { now: clock().now });
  assert.equal(s.peek('settings'), undefined, 'the delete that worked stays done');
  assert.deepEqual(s.peek('proj:index'), badP, 'the key whose delete failed stays');
  assert.deepEqual(s.peek(quarantineKey('settings', T0)), badS);
  assert.deepEqual(s.peek(quarantineKey('proj:index', T0)), badP);
  assert.deepEqual(st.getProjectIndex(), [], 'a bad value is never served');
  const seen = resets(st);
  await tick();
  assert.equal(seen.length, 1, 'the reset is reported');
  assert.deepEqual([...seen[0]!.keys].sort(), ['proj:index', 'settings']);
  // The next open (host healthy) handles the key that stayed.
  await Store.open(s, { now: clock().now });
  assert.equal(s.peek('proj:index'), undefined);
});

test('migration steps run on the raw stored values before validation: a value valid after the step is not quarantined', async () => {
  const s = new FakeStorage({ initial: { meta: meta1, settings: { hub: 'jita', legacyHub: 'Jita IV - Moon 4' } } });
  const step = (values: ReadonlyMap<string, unknown>) => {
    const v = values.get('settings') as { hub: string; legacyHub?: string };
    return new Map<string, unknown>([['settings', { hub: v.hub }]]);
  };
  const st = await Store.open(s, { now: clock().now, migrations: { version: 2, steps: { 1: step } } });
  assert.deepEqual(st.getSettings(), { hub: 'jita' });
  assert.deepEqual(s.peek('settings'), { hub: 'jita' }, 'the migrated value is written');
  assert.deepEqual(s.ownKeys().filter(k => k.startsWith('quarantine:')), []);
  assert.equal((s.peek('meta') as { schema: number; lastReset?: unknown }).schema, 2);
  assert.equal((s.peek('meta') as { lastReset?: unknown }).lastReset, undefined);
  const seen = resets(st);
  await tick();
  assert.equal(seen.length, 0);
});

test('the quarantine copy is the host\'s call: kept when the host accepts it, even past the Store budget basis', async () => {
  const bad = { hub: 'nowhere' };
  const initial: Record<string, unknown> = { meta, settings: bad };
  for (let i = 0; i < 21; i++) initial[`other.${i}`] = 'z'.repeat(1_000_000); // keys of no family: counted, left alone
  const s = new FakeStorage({ quotaMB: 30, initial });
  const st = await Store.open(s, { now: clock().now });
  assert.ok(st.usage().bytes > 20_000_000, 'usage is past the basis');
  assert.deepEqual(s.peek(quarantineKey('settings', T0)), bad);
  // The quota refusal case: the copy is tried, the host refuses it, and only then is the value dropped.
  const fid = ids();
  const s2 = new FakeStorage({ quotaMB: 1, initial: { meta, [facKey(fid)]: { id: 'x', blob: 'z'.repeat(700_000) } } });
  await Store.open(s2, { now: clock().now });
  assert.ok(s2.calls.some(c => c.op === 'set' && c.key!.startsWith('quarantine:') && !c.ok && c.code === 'too_large'));
  assert.deepEqual(s2.ownKeys(), ['meta']);
});

test('a meta the host cannot write now is counted in usage and written with the next write', async () => {
  const s = new FakeStorage();
  s.failWrites = true;
  const st = await Store.open(s, { now: clock().now });
  const fresh = { schema: 5, createdAt: '2026-12-04T12:00:00.000Z', quotaBytesSeen: 0 };
  assert.equal(s.peek('meta'), undefined);
  assert.equal(st.usage().bytes, metaBytes(fresh));
  s.failWrites = false;
  await st.setSettings({ hub: 'jita' });
  assert.deepEqual(s.peek('meta'), fresh);
  // A reset recorded in a meta that could not be written is kept until a meta write succeeds.
  const s2 = new FakeStorage({ initial: { meta, settings: { hub: 'nowhere' } } });
  const w = failingKey(s2, 'meta');
  const st2 = await Store.open(w, { now: clock().now });
  assert.equal((s2.peek('meta') as { lastReset?: unknown }).lastReset, undefined);
  await st2.setSettings({ hub: 'amarr' }); // the user's write goes through; the meta retry fails again and stays pending
  assert.equal((s2.peek('meta') as { lastReset?: unknown }).lastReset, undefined);
  assert.deepEqual(st2.getSettings(), { hub: 'amarr' });
  w.failing = false;
  await st2.setSettings({ hub: 'dodixie' });
  assert.match((s2.peek('meta') as { lastReset: { reason: string } }).lastReset.reason, /settings/);
});

test('uuid7: the counter running out within one ms borrows the next ms and stays monotonic and unique', () => {
  const gen = createUuid7({ now: () => T0, random: b => b.fill(0xff) }); // seed 0x7ff: 0x800 ids to the first overflow
  const out: string[] = [];
  for (let i = 0; i < 0x1000 + 0x900; i++) out.push(gen());
  let ok = true;
  for (let i = 1; i < out.length; i++) if (!(out[i - 1]! < out[i]!)) { ok = false; break; }
  assert.ok(ok, 'strictly increasing');
  assert.ok(new Set(out).size === out.length, 'unique');
  const ms = (u: string): number => parseInt(u.replaceAll('-', '').slice(0, 12), 16);
  assert.equal(ms(out[0]!), T0);
  assert.equal(ms(out[out.length - 1]!), T0 + 2, 'two overflows borrowed two ms');
});

test('a put keeps a copy: mutating the caller\'s object after a successful put changes neither the cache nor storage', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s);
  const f = facility({ rigTypeIds: [37180] });
  await st.putFacility(f);
  f.label = 'mutated';
  f.rigTypeIds.push(37181);
  assert.equal(st.getFacility(f.id)!.label, 'Titan yard');
  assert.deepEqual(st.getFacility(f.id)!.rigTypeIds, [37180]);
  const set = { ownPrices: { '34': '512' } };
  await st.setSettings(set);
  set.ownPrices['34'] = '1';
  assert.deepEqual(st.getSettings(), { ownPrices: { '34': '512' } });
});

test('no-derived-rev: plan output nested inside the input is refused; input fields that share a name hold scalars and pass', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s);
  const base = rev(1);
  // split.jobs and splits[k].jobs are engine PlanInput fields (a number), not the plan's job list.
  await st.putRev({ ...base, input: { ...base.input, split: { maxProductionLimit: true, thirtyDays: false, jobs: 3 },
    splits: { '11567:1': { maxProductionLimit: false, thirtyDays: true, jobs: 2 } } } });
  for (const [k, v] of [['plan', {}], ['jobs', []], ['tree', { nodes: [] }], ['buyList', []], ['result', { ok: true }]] as const) {
    const input = { ...base.input, decisions: { '11567:1': { choice: 'build', [k]: v } } };
    const e = await rejects(st.putRev({ ...base, rev: 2, baseRev: 1, input }), 'invalid', false);
    assert.ok(e.problems!.some(p => p.path === `$.input.decisions.11567:1.${k}` && p.reason.startsWith('derived')), k);
  }
  // Deep nesting is bounded: no recursion past the cap, and the value is refused.
  let deep: Record<string, unknown> = { leaf: 1 };
  for (let i = 0; i < 200; i++) deep = { n: deep };
  const e = await rejects(st.putRev({ ...base, rev: 3, baseRev: 1, input: { ...base.input, decisions: deep } }), 'invalid', false);
  assert.ok(e.problems!.some(p => p.reason.includes('deep')));
  // A stored revision with nested plan output is corrupt on open.
  const bad = { ...base, input: { ...base.input, assistPins: [{ nodes: [{ typeId: 1 }] }] } };
  const s2 = new FakeStorage({ initial: { meta, [revKey(PID, 1)]: bad } });
  const st2 = await Store.open(s2, { now: clock().now });
  assert.equal(st2.getRev(PID, 1), null);
  assert.ok(s2.peek(quarantineKey(revKey(PID, 1), T0)));
});

test('spec 7.2 and 8: notification choices are a set of named events; a profile keeps the user\'s cost-index override per activity', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s);
  await st.setSettings({ notifications: { jobFinished: true, stepUnblocked: false, stockShort: true } });
  assert.deepEqual(st.getSettings().notifications, { jobFinished: true, stepUnblocked: false, stockShort: true });
  await rejects(st.setSettings({ notifications: true } as never), 'invalid', false);
  await rejects(st.setSettings({ notifications: { marketCrash: true } } as never), 'invalid', false);
  const f = facility({ costIndexE4: { '1': 512, '11': 10_000 }, source: { label: 'user', costIndexE4: 'user' } });
  await st.putFacility(f);
  assert.deepEqual(st.getFacility(f.id)!.costIndexE4, { '1': 512, '11': 10_000 });
  await rejects(st.putFacility(facility({ costIndexE4: { '1': 10_001 } })), 'invalid', false);
  await rejects(st.putFacility(facility({ costIndexE4: { '2': 5 } as never })), 'invalid', false);
});

test('writes are serialised: concurrent appends keep every fact', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s);
  await Promise.all(Array.from({ length: 20 }, () => st.appendFact(PID, fact())));
  assert.equal(st.getFacts(PID).length, 20);
  assert.equal((s.peek(factsKey(PID, 0)) as unknown[]).length, 20);
});

// ---- budget and derived output ----
// Every large value is checked with a boolean assert: a failing assert.equal on megabytes builds a diff that runs past the test cap.

const jsonBytes = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v)).length;
/** The bytes the Store counts for one key: the value's UTF-8 JSON plus the key's length. */
const sizeOf = (key: string, v: unknown): number => jsonBytes(v) + key.length;
const AT = '2026-12-04T12:00:00.000Z';
const entry = (id: string, name = 'Avatar'): ProjectEntry => ({
  id, name, status: 'active', priority: 0, headRev: 1, createdAt: AT, summary: { derived: true, asOf: AT },
});

/**
 * A storage whose Store usage() is exactly `target` bytes: meta (quotaBytesSeen `seen`, by default the target, so opening writes
 * nothing), the given keys, and filler keys of no family (counted by the Store, left alone).
 */
function storageAt(target: number, extra: Record<string, unknown> = {}, o: { seen?: number } = {}): FakeStorage {
  const initial: Record<string, unknown> = { meta: { ...meta, quotaBytesSeen: o.seen ?? target }, ...extra };
  let rest = target;
  for (const [k, v] of Object.entries(initial)) rest -= sizeOf(k, v);
  assert.ok(rest === 0 || rest >= 10, `filler of ${rest} bytes`);
  const n = Math.ceil(rest / 1_000_000);
  for (let i = 0; i < n; i++) {
    const key = `fill.${String(i).padStart(2, '0')}`;
    const share = i < n - 1 ? Math.floor(rest / n) : rest - Math.floor(rest / n) * (n - 1);
    initial[key] = 'z'.repeat(share - 2 - key.length); // the string's quotes are two bytes of its JSON
  }
  return new FakeStorage({ initial });
}

test('budget-warn-80: 15,999,999 B is ok, 16,000,000 B is warn, 19,000,000 B is full, against a 20,000,000 B basis', async () => {
  assert.equal(BUDGET_BASIS, 20_000_000);
  assert.equal(WARN_BYTES, 16_000_000);
  assert.equal(FULL_BYTES, 19_000_000);
  assert.equal(levelOfFromSchema, levelOf, 'schema.ts re-exports the budget levelOf');
  const cases: Array<[number, string]> = [[15_999_999, 'ok'], [16_000_000, 'warn'], [18_999_999, 'warn'], [19_000_000, 'full']];
  for (const [b, level] of cases) {
    const st = await Store.open(storageAt(b), { now: clock().now });
    const u = st.usage();
    assert.ok(u.bytes === b, `usage ${u.bytes} is ${b}`);
    assert.equal(u.level, level, String(b));
    assert.equal(u.basis, BUDGET_BASIS);
  }
});

test('budget-warn-80: meta.quotaBytesSeen is written when a write changes the level, not on every put', async () => {
  const f = facility();
  const s = storageAt(WARN_BYTES - sizeOf(facKey(f.id), f), {}, { seen: 0 });
  const st = await Store.open(s, { now: clock().now });
  assert.equal(st.usage().level, 'ok');
  assert.equal(s.writes().length, 0, 'open writes nothing');
  await st.putFacility(f); // the usage after it is exactly 16,000,000 B
  assert.deepEqual(s.writes().map(w => [w.op, w.key]), [['set', facKey(f.id)], ['set', 'meta']]);
  assert.equal((s.peek('meta') as { quotaBytesSeen: number }).quotaBytesSeen, WARN_BYTES, 'the usage at the level change');
  assert.equal(st.usage().level, 'warn');
  await st.setSettings({ hub: 'jita' }); // still warn: no meta write
  await st.putFacility({ ...f, label: 'Renamed' });
  assert.equal(s.writes().filter(w => w.key === 'meta').length, 1);
  assert.equal(await st.deleteFacility(f.id), true); // back under 80 %: meta records it
  assert.equal(st.usage().level, 'ok');
  assert.equal(s.writes().filter(w => w.key === 'meta').length, 2);
  const seen = (s.peek('meta') as { quotaBytesSeen: number }).quotaBytesSeen;
  assert.ok(seen < WARN_BYTES && seen > WARN_BYTES - 1000, `quotaBytesSeen ${seen}`);
  // A meta the host cannot write at a level change does not fail the user's write; it is written with the next one.
  const g = facility();
  const s2 = storageAt(WARN_BYTES - sizeOf(facKey(g.id), g), {}, { seen: 0 });
  const w = failingKey(s2, 'meta');
  const st2 = await Store.open(w, { now: clock().now });
  await st2.putFacility(g);
  assert.ok(s2.peek(facKey(g.id)) !== undefined);
  assert.equal((s2.peek('meta') as { quotaBytesSeen: number }).quotaBytesSeen, 0);
  w.failing = false;
  await st2.setSettings({ hub: 'amarr' });
  assert.ok((s2.peek('meta') as { quotaBytesSeen: number }).quotaBytesSeen >= WARN_BYTES);
});

test('budget-refuse-95: a new project is refused with store_full once the usage after it would reach 19,000,000 B', async () => {
  const NEW = ids();
  const r1: Revision = { ...rev(1), id: NEW };
  const size = sizeOf(revKey(NEW, 1), r1);
  const s1 = storageAt(FULL_BYTES - size - 1);
  const st1 = await Store.open(s1, { now: clock().now });
  await st1.putRev(r1); // one byte under 95 % after the write: allowed
  assert.ok(st1.usage().bytes === FULL_BYTES - 1);
  assert.ok(st1.getRev(NEW, 1) !== null);
  const s2 = storageAt(FULL_BYTES - size);
  const st2 = await Store.open(s2, { now: clock().now });
  const n = s2.calls.length;
  const u = st2.usage();
  const e = await rejects(st2.putRev(r1), 'store_full', false); // exactly 95 % after the write: refused
  assert.match(e.message, /new project/);
  assert.match(e.message, /95 %/);
  assert.equal(s2.calls.length, n, 'refused before the host call');
  assert.equal(st2.getRev(NEW, 1), null);
  assert.deepEqual(st2.usage(), u);
});

test('budget-refuse-95: at full, every door to a new project is closed; edits, new revisions and facts of a project that exists stay open', async () => {
  const f = facility();
  const s = storageAt(FULL_BYTES, { 'proj:index': [entry(PID)], [revKey(PID, 1)]: rev(1), [facKey(f.id)]: f });
  const st = await Store.open(s, { now: clock().now });
  assert.equal(st.usage().level, 'full');
  const NEW = ids();
  const n = s.calls.length;
  await rejects(st.putProjectIndex([entry(PID), entry(NEW, 'Nyx')]), 'store_full', false);
  await rejects(st.putRev({ ...rev(1), id: NEW }), 'store_full', false);
  await rejects(st.appendFact(NEW, fact()), 'store_full', false);
  assert.equal(s.calls.length, n, 'no refused write reached the host');
  assert.deepEqual(st.getProjectIndex().map(x => x.id), [PID]);
  // Reading of the budget rule: only a new project is refused; the host quota stays the limit for every other write.
  await st.putProjectIndex([{ ...entry(PID), name: 'Avatar II' }]);
  await st.putRev(rev(2));
  await st.appendFact(PID, fact());
  await st.setSettings({ hub: 'jita' });
  await st.putFacility({ ...f, label: 'Moved' });
  await st.putFacility(facility());
  assert.equal(await st.deleteFacility(f.id), true);
  await st.putProjectIndex([]); // removing a project
  assert.equal(st.getProjectIndex().length, 0);
});

test('budget-refuse-95: a host too_large maps to level full and changes nothing; a delete that frees room clears it', async () => {
  const s = new FakeStorage({ quotaMB: 1 });
  const st = await Store.open(s, { now: clock().now });
  const f = facility();
  await st.putFacility(f);
  const big = (n: number): Revision => ({ ...rev(n), input: { targets: 'z'.repeat(600_000) } });
  await st.putRev(big(1));
  const keys = s.ownKeys();
  const hostBytes = s.usage();
  const bytes = st.usage().bytes;
  assert.equal(st.usage().level, 'ok');
  await rejects(st.putRev(big(2)), 'store_full', false);
  assert.equal(st.usage().level, 'full');
  assert.equal(st.usage().bytes, bytes);
  assert.deepEqual(s.ownKeys(), keys);
  assert.equal(s.usage(), hostBytes);
  assert.ok(st.getRev(PID, 2) === null);
  await st.putFacility({ ...f, label: 'T' }); // a write that frees bytes proves no room
  assert.equal(st.usage().level, 'full');
  assert.equal(await st.deleteFacility(f.id), true);
  assert.equal(st.usage().level, 'ok', 'after a delete the level is the Store\'s count again');
  await rejects(st.putRev(big(2)), 'store_full', false);
  assert.equal(st.usage().level, 'full');
  await st.setSettings({ hub: 'jita' }); // the host took a write that adds bytes: it has room again
  assert.equal(st.usage().level, 'ok');
});

test('budget-refuse-95: a host refusal stays full across a delete of a missing key and an equal-size rewrite; a delete that removes a key clears it', async () => {
  const s = new FakeStorage({ quotaMB: 1 });
  const st = await Store.open(s, { now: clock().now });
  const f = facility();
  await st.putFacility(f);
  await st.putRev({ ...rev(1), input: { targets: 'z'.repeat(600_000) } });
  await rejects(st.putRev({ ...rev(2), input: { targets: 'z'.repeat(600_000) } }), 'store_full', false);
  assert.equal(st.usage().level, 'full');
  assert.equal(await st.deleteFacility(facility().id), false, 'an unknown key');
  assert.equal(st.usage().level, 'full', 'a delete that removed nothing proves no room');
  await st.putFacility(f); // the same bytes: delta 0, the host took it but it proves no room
  assert.equal(st.usage().level, 'full', 'an equal-size rewrite keeps full');
  assert.equal(await st.deleteFacility(f.id), true);
  assert.equal(st.usage().level, 'ok');
});

test('budget-warn-80: a meta committed at a level change clears a pending meta, so the next write does not write it again', async () => {
  const g = facility();
  const s = storageAt(WARN_BYTES - sizeOf(facKey(g.id), g), {}, { seen: 0 });
  let failures = 2; // the first two meta writes are refused
  const w: StorageNamespace = {
    get: p => s.get(p), delete: p => s.delete(p), keys: () => s.keys(),
    set: p => (p.key === 'meta' && failures > 0 && failures-- > 0
      ? Promise.reject(Object.assign(new Error('storage is not writable'), { code: 'unavailable' })) : s.set(p)),
  };
  const st = await Store.open(w, { now: clock().now });
  await st.putFacility(g); // level change: meta refused (1), kept pending
  await st.deleteFacility(g.id); // the flush is refused (2); the level change back commits meta
  assert.equal(s.writes().filter(c => c.op === 'set' && c.key === 'meta').length, 1);
  await st.setSettings({ hub: 'jita' });
  assert.equal(s.writes().filter(c => c.op === 'set' && c.key === 'meta').length, 1, 'no second meta write');
});

test('budget-value-1mib: a value of exactly 1 MiB goes to the host; 1 MiB + 1 is refused with zero host calls', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s, { now: clock().now });
  const sized = (bytes: number): Revision => {
    const r: Revision = { ...rev(1), input: { targets: '' } };
    return { ...r, input: { targets: 'z'.repeat(bytes - jsonBytes(r)) } };
  };
  const over = sized(MAX_VALUE_BYTES + 1);
  assert.ok(jsonBytes(over) === MAX_VALUE_BYTES + 1);
  const n = s.calls.length;
  await rejects(st.putRev(over), 'too_large', false);
  assert.equal(s.calls.length - n, 0, 'zero host calls');
  assert.ok(st.getRev(PID, 1) === null);
  const exact = sized(MAX_VALUE_BYTES);
  assert.ok(jsonBytes(exact) === MAX_VALUE_BYTES);
  await st.putRev(exact);
  assert.ok(st.getRev(PID, 1) !== null);
  assert.ok(s.calls.some(c => c.op === 'set' && c.key === revKey(PID, 1) && c.ok));
});

test('budget-facts-chunk: a chunk of exactly 256 KiB stays open; the next fact opens a new chunk', async () => {
  const seed: Fact[] = [];
  const last = (note: string): Fact => fact({ note });
  while (jsonBytes(seed) < FACTS_CHUNK_MAX - 800) seed.push(fact({ note: 'n'.repeat(500) }));
  // Appending f to an array of S bytes gives S + |f| + 1 bytes (a comma).
  let need = FACTS_CHUNK_MAX - jsonBytes(seed) - 1 - jsonBytes(last(''));
  while (need > 500) { seed.push(fact()); need = FACTS_CHUNK_MAX - jsonBytes(seed) - 1 - jsonBytes(last('')); }
  assert.ok(need >= 0 && need <= 500, `note of ${need}`);
  const s = new FakeStorage({ initial: { meta, [PROJ_INDEX_KEY]: [entry(PID)], [factsKey(PID, 0)]: seed } });
  const st = await Store.open(s, { now: clock().now });
  await st.appendFact(PID, last('m'.repeat(need)));
  assert.ok(jsonBytes(s.peek(factsKey(PID, 0))) === FACTS_CHUNK_MAX, 'chunk 0 holds exactly 256 KiB');
  assert.equal(s.peek(factsKey(PID, 1)), undefined);
  await st.appendFact(PID, fact({ kind: 'job_linked', esiJobId: 7 }));
  assert.ok(jsonBytes(s.peek(factsKey(PID, 0))) === FACTS_CHUNK_MAX, 'chunk 0 is closed');
  assert.equal((s.peek(factsKey(PID, 1)) as unknown[]).length, 1);
  const all = st.getFacts(PID);
  assert.equal(all.length, seed.length + 2);
  assert.equal(all[all.length - 1]!.kind, 'job_linked', 'facts read back in order across chunks');
  const again = await Store.open(s, { now: clock().now });
  assert.equal(again.getFacts(PID).length, seed.length + 2, 'a full chunk is valid on reopen');
});

test('no-derived-rev: every Plan output field is refused at the top of a revision and inside its input, before the host call', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s);
  const n = s.calls.length;
  const own = Object.keys(rev(1));
  for (const k of PLAN_OUTPUT_KEYS.filter(x => !own.includes(x))) {
    const e = await rejects(st.putRev({ ...rev(1), [k]: {} } as never), 'invalid', false);
    assert.ok(e.problems!.some(p => p.path === `$.${k}` && p.reason.startsWith('derived')), `top ${k}`);
  }
  for (const k of PLAN_OUTPUT_KEYS.filter(x => !(PLAN_INPUT_KEYS as readonly string[]).includes(x))) {
    const e = await rejects(st.putRev({ ...rev(1), input: { ...rev(1).input, [k]: {} } }), 'invalid', false);
    assert.ok(e.problems!.some(p => p.path === `$.input.${k}` && p.reason.startsWith('derived')), `input ${k}`);
  }
  assert.equal(s.calls.length, n);
  // The same value stored by an older or broken build is reset on open.
  const s2 = new FakeStorage({ initial: { meta, [revKey(PID, 1)]: { ...rev(1), jobs: [] } } });
  const st2 = await Store.open(s2, { now: clock().now });
  assert.equal(st2.getRev(PID, 1), null);
  assert.deepEqual(s2.peek(quarantineKey(revKey(PID, 1), T0)), { ...rev(1), jobs: [] });
});

test('no-derived-index: proj:index is refused unless every summary carries derived === true', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s);
  const n = s.calls.length;
  const { summary: _s, ...noSummary } = entry(PID);
  const bad: unknown[] = [
    noSummary,
    { ...entry(PID), summary: { asOf: AT } },
    { ...entry(PID), summary: { derived: 'true', asOf: AT } },
    { ...entry(PID), summary: { derived: 1, asOf: AT } },
    { ...entry(PID), summary: { derived: false, asOf: AT } },
  ];
  for (const b of bad) await rejects(st.putProjectIndex([entry(ids(), 'ok'), b] as never), 'invalid', false);
  assert.equal(s.calls.length, n);
  await st.putProjectIndex([entry(PID)]);
  const s2 = new FakeStorage({ initial: { meta, 'proj:index': [{ ...entry(PID), summary: { asOf: AT } }] } });
  const st2 = await Store.open(s2, { now: clock().now });
  assert.deepEqual(st2.getProjectIndex(), []);
  assert.ok(s2.peek(quarantineKey('proj:index', T0)));
});

test('r2-esi-ids-only: service module type ids are stored with either source (owner 2026-12-08)', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s);
  const f = facility({ services: [35892, 35878], source: { label: 'user', structureTypeId: 'esi', systemId: 'esi', services: 'esi' } });
  await st.putFacility(f);
  assert.deepEqual(s.peek(facKey(f.id)), f);
  await st.putFacility({ ...f, source: { ...f.source, services: 'user' } });
  assert.deepEqual((s.peek(facKey(f.id)) as FacilityProfile).services, [35892, 35878]);
  await st.putFacility({ ...f, services: [35892] });
  assert.deepEqual((s.peek(facKey(f.id)) as FacilityProfile).services, [35892]);
});

test('r2-esi-ids-only: a prefilled profile stores only ids from ESI plus the user\'s fields; names are refused anywhere but label', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s);
  const f = facility({
    label: 'Home Sotiyo', structureId: 1_035_000_007_946, structureTypeId: 35827, systemId: 30000157, security: 'null',
    services: [35892], rigTypeIds: [37180], taxE4: 100, prefilledAt: AT,
    source: { label: 'user', structureId: 'esi', structureTypeId: 'esi', systemId: 'esi', security: 'esi', services: 'esi', rigTypeIds: 'user', taxE4: 'user' },
  });
  await st.putFacility(f);
  const stored = s.peek(facKey(f.id)) as Record<string, unknown>;
  assert.deepEqual(Object.keys(stored).sort(),
    ['id', 'kind', 'label', 'prefilledAt', 'rigTypeIds', 'security', 'services', 'source', 'structureId', 'structureTypeId', 'systemId', 'taxE4']);
  const fromEsi = Object.entries(stored.source as Record<string, string>).filter(([, v]) => v === 'esi').map(([k]) => k).sort();
  assert.deepEqual(fromEsi, ['security', 'services', 'structureId', 'structureTypeId', 'systemId']);
  // What an ESI structure answer carries beyond the ids is refused, as a field and as a source entry.
  const n = s.calls.length;
  for (const k of ['name', 'structureName', 'stationName', 'systemName', 'ownerId', 'ownerName', 'corporationName', 'fuelExpires', 'state', 'position']) {
    await rejects(st.putFacility({ ...f, id: ids(), [k]: 'Some Keepstar' } as never), 'invalid', false);
    await rejects(st.putFacility({ ...f, id: ids(), source: { ...f.source, [k]: 'esi' } } as never), 'invalid', false);
  }
  // A name in a field that holds ids or numbers is refused too.
  await rejects(st.putFacility({ ...f, id: ids(), rigTypeIds: ['Standup M-Set Equipment Manufacturing Material Efficiency I'] } as never), 'invalid', false);
  await rejects(st.putFacility({ ...f, id: ids(), services: ['Standup Manufacturing Plant I'], source: { ...f.source, services: 'user' } } as never), 'invalid', false);
  await rejects(st.putFacility({ ...f, id: ids(), activityTaxE4: { '1': 'Jita' } } as never), 'invalid', false);
  await rejects(st.putFacility({ ...f, id: ids(), systemId: 'Jita' } as never), 'invalid', false);
  assert.equal(s.calls.length, n, 'no refused profile reached the host');
  // The label is the only text: the user's own, or the structure's name from an authenticated read.
  await st.putFacility({ ...f, id: ids(), label: 'Home - Keepstar' });
  await st.putFacility({ ...f, id: ids(), label: 'Home - Keepstar', source: { ...f.source, label: 'esi' } });
});

test('budget-refuse-95: a project is known by its index entry alone, or by its revisions or facts alone', async () => {
  const [A, B, C, D] = [ids(), ids(), ids(), ids()];
  // A revision or facts without an index entry are orphans on open (swept): B's revision and C's facts are
  // written in this session while there is room, and a settings write then takes the store to full.
  const revB = { ...rev(1), id: B };
  const factsC = [fact()];
  const s = storageAt(FULL_BYTES - sizeOf(revKey(B, 1), revB) - sizeOf(factsKey(C, 0), factsC) - 1, { 'proj:index': [entry(A)] });
  const st = await Store.open(s, { now: clock().now });
  await st.putRev(revB);
  await st.appendFacts(C, factsC);
  await st.setSettings({ hub: 'jita' });
  assert.equal(st.usage().level, 'full');
  await st.putRev({ ...rev(1), id: A });          // in the index, no revision yet
  await st.putRev({ ...rev(2), id: B });          // a revision, no index entry
  await st.appendFact(C, fact());                 // facts only
  await st.appendFact(B, fact());
  await st.putProjectIndex([entry(A), entry(B), entry(C)]);
  await rejects(st.putRev({ ...rev(1), id: D }), 'store_full', false);
  await rejects(st.putProjectIndex([entry(A), entry(D)]), 'store_full', false);
});

test('budget-warn-80: a meta written on open records the usage at that moment, lower or higher than the stored value', async () => {
  const settings = { hub: 'jita' };
  const s = new FakeStorage({ initial: { settings } });
  await Store.open(s, { now: clock().now });
  assert.equal((s.peek('meta') as { quotaBytesSeen: number }).quotaBytesSeen, sizeOf('settings', settings));
  const s2 = new FakeStorage({ initial: { meta: { ...meta, quotaBytesSeen: 18_000_000 }, settings: { hub: 'nowhere' } } });
  await Store.open(s2, { now: clock().now }); // the reset rewrites meta
  const seen = (s2.peek('meta') as { quotaBytesSeen: number }).quotaBytesSeen;
  assert.ok(seen > 0 && seen < 1000, `quotaBytesSeen ${seen}`);
});

/** A facts chunk whose JSON is exactly `target` bytes. */
function factsOfBytes(target: number): Fact[] {
  const base = jsonBytes(fact({ note: '' }));
  const out: Fact[] = [fact({ note: '' })];
  let r = target - jsonBytes(out) - 1 - base; // the note length the last fact needs (the comma is one byte)
  while (r > 500) {
    out.push(fact({ note: 'n'.repeat(Math.min(500, r - base - 1)) }));
    r = target - jsonBytes(out) - 1 - base;
  }
  out.push(fact({ note: 'm'.repeat(r) }));
  return out;
}

test('budget-facts-chunk: a stored chunk of 256 KiB is read; one byte more is quarantined on open', async () => {
  const Q = ids();
  const exact = factsOfBytes(FACTS_CHUNK_MAX);
  const over = factsOfBytes(FACTS_CHUNK_MAX + 1);
  assert.ok(jsonBytes(exact) === FACTS_CHUNK_MAX && jsonBytes(over) === FACTS_CHUNK_MAX + 1);
  const s = new FakeStorage({ initial: { meta, [PROJ_INDEX_KEY]: [entry(PID), entry(Q)], [factsKey(PID, 0)]: exact, [factsKey(Q, 0)]: over } });
  const st = await Store.open(s, { now: clock().now });
  assert.equal(st.getFacts(PID).length, exact.length);
  assert.equal(st.getFacts(Q).length, 0);
  assert.ok(s.peek(quarantineKey(factsKey(Q, 0), T0)) !== undefined);
});

// ---- ISK as decimal strings ----

const BAD_ISK: [string, unknown][] = [
  ['a number above 2^53', 9007199254740993], ['a small number', 512], ['a sign', '-1'], ['a plus sign', '+1'], ['a fraction', '1.5'],
  ['an exponent', '1e3'], ['a leading zero', '01'], ['an empty string', ''], ['20 digits', '1'.repeat(20)], ['a space', ' 1'],
  ['a bigint', 5n], ['null', null],
];

test('isk: ownPrices keeps a decimal string of hundredths above 2^53 exactly, through a reopen', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s);
  await st.setSettings({ ownPrices: { '34': '9007199254740993', '35': '0', '36': '9'.repeat(ISK_DIGITS_MAX) } });
  const again = await Store.open(s);
  const own = again.getSettings().ownPrices!;
  assert.equal(own['34'], '9007199254740993');
  assert.equal(parseIsk(own['34']!), 2n ** 53n + 1n);
  assert.equal(own['35'], '0');
  assert.equal(parseIsk(own['36']!), 10n ** 19n - 1n);
});

test('isk: ownPrices refuses numbers, signs, fractions, exponents, leading zeros, empty and 20-digit strings with a named path', async () => {
  const st = await Store.open(new FakeStorage());
  for (const [what, v] of BAD_ISK) {
    const e = await rejects(st.setSettings({ ownPrices: { '34': v as string } }), 'invalid', false);
    if (typeof v === 'bigint') { assert.match(e.message, /not JSON/); continue; } // refused before the validator: JSON has no bigint
    assert.ok(e.problems!.some(p => p.path === '$.ownPrices.34' && p.reason.includes('decimal string')), `${what}: ${JSON.stringify(e.problems)}`);
  }
  assert.deepEqual(st.getSettings(), {});
});

test('isk: summary.costSoFar and costTotal are decimal strings; numbers and malformed strings are refused with a named path', async () => {
  const st = await Store.open(new FakeStorage());
  const AT = '2026-12-04T12:00:00.000Z';
  const entry = (summary: Record<string, unknown>) => ({ id: PID, name: 'Avatar', status: 'active' as const, priority: 0, headRev: 1,
    createdAt: AT, summary: { derived: true as const, asOf: AT, ...summary } }) as ProjectEntry;
  await st.putProjectIndex([entry({ costSoFar: '0', costTotal: '9007199254740993' })]);
  assert.equal(parseIsk(st.getProjectIndex()[0]!.summary.costTotal!), 2n ** 53n + 1n);
  for (const field of ['costSoFar', 'costTotal']) {
    for (const [what, v] of BAD_ISK) {
      const e = await rejects(st.putProjectIndex([entry({ [field]: v })]), 'invalid', false);
      if (typeof v === 'bigint') { assert.match(e.message, /not JSON/); continue; }
      assert.ok(e.problems!.some(p => p.path === `$[0].summary.${field}` && p.reason.includes('decimal string')), `${field} ${what}`);
    }
  }
});

test('C16 summary: stages in C8 order, qty, targetCount and jobsTotal are accepted; bounds, order, unknown keys and kinds are refused', async () => {
  const st = await Store.open(new FakeStorage());
  const AT = '2026-12-04T12:00:00.000Z';
  const entry = (summary: Record<string, unknown>) => ({ id: PID, name: 'Avatar', status: 'active' as const, priority: 0, headRev: 1,
    createdAt: AT, summary: { derived: true as const, asOf: AT, ...summary } }) as ProjectEntry;
  const all = ['invention', 'pi', 'reactions', 'components', 'capital-components', 'hull-assembly'].map((kind) => ({ kind, done: 0, total: 1 }));
  const good = { stages: [{ kind: 'reactions', done: 0, total: 81 }, { kind: 'hull-assembly', done: 1, total: 1 }], qty: 1, targetCount: 1, jobsTotal: 82 };
  await st.putProjectIndex([entry(good)]);
  assert.deepEqual(st.getProjectIndex()[0]!.summary.stages, good.stages);
  await st.putProjectIndex([entry({ stages: all, targetCount: 3, jobsTotal: 6 })]); // every stage kind; no qty for several targets
  await st.putProjectIndex([entry({ stages: [], targetCount: 1, qty: 1_000_000_000_000, jobsTotal: 0 })]);
  const bad: [string, Record<string, unknown>, string][] = [
    ['an unknown stage key', { stages: [{ kind: 'reactions', done: 0, total: 1, unit: 3 }] }, '$[0].summary.stages[0].unit'],
    ['an unknown kind', { stages: [{ kind: 'delivered', done: 0, total: 1 }] }, '$[0].summary.stages[0].kind'],
    ['a negative done', { stages: [{ kind: 'reactions', done: -1, total: 1 }] }, '$[0].summary.stages[0].done'],
    ['a fractional total', { stages: [{ kind: 'reactions', done: 0, total: 1.5 }] }, '$[0].summary.stages[0].total'],
    ['done above total', { stages: [{ kind: 'reactions', done: 2, total: 1 }] }, '$[0].summary.stages[0].done'],
    ['a total above the bound', { stages: [{ kind: 'reactions', done: 0, total: 10_000_001 }] }, '$[0].summary.stages[0].total'],
    ['seven stages', { stages: [...all, { kind: 'pi', done: 0, total: 1 }] }, '$[0].summary.stages'],
    ['a repeated kind', { stages: [{ kind: 'pi', done: 0, total: 1 }, { kind: 'pi', done: 0, total: 1 }] }, '$[0].summary.stages[1].kind'],
    ['kinds out of C8 order', { stages: [{ kind: 'components', done: 0, total: 1 }, { kind: 'reactions', done: 0, total: 1 }] }, '$[0].summary.stages[1].kind'],
    ['qty 0', { qty: 0 }, '$[0].summary.qty'],
    ['qty above the wizard bound', { qty: 1_000_000_000_001 }, '$[0].summary.qty'],
    ['targetCount 0', { targetCount: 0 }, '$[0].summary.targetCount'],
    ['targetCount above the bound', { targetCount: 10_001 }, '$[0].summary.targetCount'],
    ['qty with several targets', { qty: 5, targetCount: 2 }, '$[0].summary.qty'],
    ['a negative jobsTotal', { jobsTotal: -1 }, '$[0].summary.jobsTotal'],
    ['a jobsTotal above the bound', { jobsTotal: 10_000_001 }, '$[0].summary.jobsTotal'],
    ['stage totals above jobsTotal', { stages: [{ kind: 'reactions', done: 0, total: 5 }], jobsTotal: 4 }, '$[0].summary.stages'],
    ['an unknown summary key', { stagesDone: 3 }, '$[0].summary.stagesDone'],
  ];
  for (const [what, s, path] of bad) {
    const e = await rejects(st.putProjectIndex([entry(s)]), 'invalid', false);
    assert.ok(e.problems!.some((p) => p.path === path), `${what}: ${JSON.stringify(e.problems)}`);
  }
  assert.deepEqual(st.getProjectIndex()[0]!.summary.jobsTotal, 0, 'the refused writes changed nothing');
});

test('summary.costLacks: at least one count, each an integer above 0, and only beside costTotal; anything else is refused with a named path', async () => {
  const st = await Store.open(new FakeStorage());
  const AT = '2026-12-04T12:00:00.000Z';
  const entry = (summary: Record<string, unknown>) => ({ id: PID, name: 'Avatar', status: 'active' as const, priority: 0, headRev: 1,
    createdAt: AT, summary: { derived: true as const, asOf: AT, costTotal: '100', ...summary } }) as ProjectEntry;
  const none = entry({});
  delete none.summary.costTotal;
  for (const costLacks of [{ books: 1 }, { formulas: 3 }, { books: 1_234, formulas: 1 }]) {
    await st.putProjectIndex([entry({ costLacks })]);
    assert.deepEqual(st.getProjectIndex()[0]!.summary.costLacks, costLacks);
  }
  const bad: [string, ProjectEntry, string][] = [
    ['no count', entry({ costLacks: {} }), '$[0].summary.costLacks'],
    ['books 0', entry({ costLacks: { books: 0 } }), '$[0].summary.costLacks.books'],
    ['negative formulas', entry({ costLacks: { formulas: -1 } }), '$[0].summary.costLacks.formulas'],
    ['a fraction', entry({ costLacks: { books: 1.5 } }), '$[0].summary.costLacks.books'],
    ['text', entry({ costLacks: { books: '3' } }), '$[0].summary.costLacks.books'],
    ['an unknown count', entry({ costLacks: { books: 1, volumes: 2 } }), '$[0].summary.costLacks.volumes'],
    ['a number', entry({ costLacks: 3 }), '$[0].summary.costLacks'],
    ['no total', { ...none, summary: { ...none.summary, costLacks: { books: 1 } } }, '$[0].summary.costLacks'],
  ];
  for (const [what, e, path] of bad) {
    const x = await rejects(st.putProjectIndex([e]), 'invalid', false);
    assert.ok(x.problems!.some((p) => p.path === path), `${what}: ${JSON.stringify(x.problems)}`);
  }
  assert.deepEqual(st.getProjectIndex()[0]!.summary.costLacks, { books: 1_234, formulas: 1 }, 'the refused writes changed nothing');
});

test('isk: parseIsk and formatIsk round-trip and refuse what the validator refuses', () => {
  for (const v of [0n, 1n, 512n, 2n ** 53n + 1n, 10n ** 19n - 1n]) assert.equal(parseIsk(formatIsk(v)), v);
  assert.equal(formatIsk(2n ** 53n + 1n), '9007199254740993');
  for (const [what, v] of BAD_ISK) assert.throws(() => parseIsk(v as string), RangeError, what);
  for (const v of [-1n, 10n ** 19n]) assert.throws(() => formatIsk(v), RangeError, String(v));
  assert.throws(() => formatIsk(5 as unknown as bigint), RangeError);
});

// ---- wizard draft ----

const draftOf = (over: Partial<WizardDraft> = {}): WizardDraft => ({
  v: 1, step: 3, savedAt: '2026-12-04T12:00:00.000Z', name: 'Avatar run',
  input: { targets: [{ typeId: 11567, quantity: 1 }], defaultPolicy: 'build', me: 10, te: 20, split: { jobs: 2 },
    assign: { 'activity:1': ids() }, stockPlaces: [60003760], priceBasis: 'depth' },
  picks: { placeIds: [60003760, 1035000007946], characterIds: [2112625428], groupProfiles: { 'activity:1': ids(), 'group:334': ids() } },
  ...over,
});

test('draft: the pasted text and its format are stored when given, and optional', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s);
  const d = draftOf();
  await st.putDraft({ ...d, picks: { ...d.picks, paste: 'Avatar 1\nNyx 2', fmt: 'multibuy' } });
  assert.equal((s.peek(DRAFT_KEY) as { picks: { paste: string } }).picks.paste, 'Avatar 1\nNyx 2');
  await st.putDraft({ ...d, picks: { ...d.picks, paste: 'x'.repeat(20_000), fmt: 'eft' } });
  await st.putDraft(d);
});

test('draft: a draft round-trips under wizard:draft, survives a reopen, feeds the plan builder and clears', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s);
  const d = draftOf();
  await st.putDraft(d);
  assert.deepEqual(st.getDraft(), d);
  assert.deepEqual(s.peek(DRAFT_KEY), d);
  const got = st.getDraft()!;
  got.name = 'changed';
  assert.equal(st.getDraft()!.name, 'Avatar run', 'reads are copies');
  const again = await Store.open(s);
  assert.deepEqual(again.getDraft(), d);
  assert.deepEqual(fromDraft(again.getDraft()!), d.input, 'the stored Draft is what the plan builder reads');
  await again.clearDraft();
  assert.equal(again.getDraft(), null);
  assert.equal(s.ownKeys().includes(DRAFT_KEY), false);
  assert.equal((await Store.open(s)).getDraft(), null);
  await again.clearDraft(); // clearing no draft is a no-op
});

test('draft: null still passes, and every step 1..7 is accepted', async () => {
  const st = await Store.open(new FakeStorage());
  await st.putDraft(null);
  assert.equal(st.getDraft(), null);
  for (let step = 1; step <= 7; step++) await st.putDraft(draftOf({ step: step as WizardDraft['step'] }));
  await st.putDraft(draftOf({ name: '', input: {}, picks: { placeIds: [], characterIds: [], groupProfiles: {} } }));
});

test('draft: skills, plan output, an unknown field and a malformed field are refused before the host call', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s);
  const before = s.calls.length;
  const refusedAt = async (d: unknown, path: string, reason?: RegExp): Promise<void> => {
    const e = await rejects(st.putDraft(d as never), 'invalid', false);
    assert.ok(e.problems!.some(p => p.path === path && (reason === undefined || reason.test(p.reason))), `${path}: ${JSON.stringify(e.problems)}`);
  };
  const d = draftOf();
  await refusedAt({ ...d, input: { ...d.input, skills: { levels: { '3380': 5 } } } }, '$.input.skills', /never stored/);
  for (const k of PLAN_OUTPUT_KEYS) {
    if ((PLAN_INPUT_KEYS as readonly string[]).includes(k)) continue; // `targets` is an input too
    await refusedAt({ ...d, input: { ...d.input, [k]: {} } }, `$.input.${k}`, /derived/);
    await refusedAt({ ...d, input: { ...d.input, split: { [k]: [] } } }, `$.input.split.${k}`, /derived/);
  }
  await refusedAt({ ...d, input: { ...d.input, stockRows: [] } }, '$.input.stockRows', /not a plan input/);
  for (const k of ['profiles', 'stock', 'skills', 'jobs', 'prices', 'extra']) await refusedAt({ ...d, [k]: [] }, `$.${k}`);
  await refusedAt({ ...d, picks: { ...d.picks, names: {} } }, '$.picks.names');
  await refusedAt({ ...d, v: 2 }, '$.v');
  for (const step of [0, 8, 1.5, '3']) await refusedAt({ ...d, step }, '$.step');
  await refusedAt({ ...d, savedAt: 1764849600000 }, '$.savedAt');
  await refusedAt({ ...d, name: 'x'.repeat(101) }, '$.name');
  await refusedAt({ ...d, picks: { ...d.picks, placeIds: [0] } }, '$.picks.placeIds[0]');
  await refusedAt({ ...d, picks: { ...d.picks, characterIds: ['2112625428'] } }, '$.picks.characterIds[0]');
  await refusedAt({ ...d, picks: { ...d.picks, groupProfiles: { 'activity:1': 'not-a-uuid' } } }, '$.picks.groupProfiles.activity:1');
  await refusedAt({ ...d, picks: { ...d.picks, groupProfiles: { 'tier:2': ids() } } }, '$.picks.groupProfiles.tier:2');
  await refusedAt({ ...d, picks: { ...d.picks, paste: 'x'.repeat(20_001) } }, '$.picks.paste');
  await refusedAt({ ...d, picks: { ...d.picks, paste: 5 } }, '$.picks.paste');
  await refusedAt({ ...d, picks: { ...d.picks, fmt: 'csv' } }, '$.picks.fmt');
  const { picks: _p, ...noPicks } = d;
  await refusedAt(noPicks, '$.picks', /required/);
  await refusedAt([], '$');
  assert.equal(s.calls.length, before, 'no call reached the host');
  assert.equal(st.getDraft(), null);
});

test('draft: a draft over MAX_VALUE_BYTES is refused before the host call', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s);
  const before = s.calls.length;
  const targets = Array.from({ length: 50_000 }, (_, i) => ({ typeId: 10_000_000 + i, quantity: 1_000_000 }));
  const big = draftOf({ input: { targets } });
  assert.ok(new TextEncoder().encode(JSON.stringify(big)).length > MAX_VALUE_BYTES);
  await rejects(st.putDraft(big), 'too_large', false);
  assert.equal(s.calls.length, before);
  assert.equal(st.getDraft(), null);
});

test('draft: a stored draft that fails the validator is quarantined on open, and an M5 null opens as null', async () => {
  const bad = new FakeStorage({ initial: { meta, [DRAFT_KEY]: { ...draftOf(), input: { skills: {} } } } });
  assert.equal((await Store.open(bad, { now: clock().now })).getDraft(), null);
  assert.ok(bad.ownKeys().some(k => k.startsWith(`quarantine:${DRAFT_KEY}:`)));
  const m5 = new FakeStorage({ initial: { meta, [DRAFT_KEY]: null } });
  assert.equal((await Store.open(m5)).getDraft(), null);
  assert.equal(m5.ownKeys().some(k => k.startsWith('quarantine:')), false);
});

// ---- revision 1 and project creation  ----

test('revision: createdAt is Unix ms (an ISO time is refused); basis is required, null or the three basis fields', () => {
  assert.deepEqual(validateRevision(rev(1)), []);
  const paths = (v: unknown): string[] => validateRevision(v).map(p => p.path);
  assert.deepEqual(paths({ ...rev(1), createdAt: '2026-12-04T12:00:00.000Z' }), ['$.createdAt']);
  assert.deepEqual(paths({ ...rev(1), createdAt: -1 }), ['$.createdAt']);
  assert.deepEqual(paths({ ...rev(1), createdAt: 1.5 }), ['$.createdAt']);
  const { basis: _b, ...noBasis } = rev(1);
  assert.deepEqual(validateRevision(noBasis), [{ path: '$.basis', reason: 'required' }]);
  assert.deepEqual(paths({ ...rev(1), basis: {} }), ['$.basis.claims', '$.basis.carried', '$.basis.frozen']);
  assert.deepEqual(paths({ ...rev(1), basis: { ...EMPTY_BASIS, stock: [] } }), ['$.basis.stock']);
  assert.deepEqual(paths({ ...rev(1), basis: 0 }), ['$.basis']);
  // Skills are live, never stored: a revision's input refuses them as a draft's does.
  const sk = validateRevision({ ...rev(1), input: { ...rev(1).input, skills: { industry: 5 } } });
  assert.deepEqual(sk.map(p => p.path), ['$.input.skills']);
  assert.match(sk[0]!.reason, /never stored/);
});

test('K2.10: jobFloors is optional, at most 5000 job keys, each floor an integer >= 0', () => {
  const paths = (v: unknown): string[] => validateRevision(v).map(p => p.path);
  assert.deepEqual(validateRevision({ ...rev(1), jobFloors: {} }), []);
  assert.deepEqual(validateRevision({ ...rev(1), jobFloors: { '4312:1:1': 0, '46166:11:2': 1_800_000_000_000 } }), []);
  assert.deepEqual(validateRevision({ ...rev(1), jobFloors: Object.fromEntries(Array.from({ length: 5_000 }, (_, i) => [`4312:1:${i + 1}`, 1])) }), []);
  const many = validateRevision({ ...rev(1), jobFloors: Object.fromEntries(Array.from({ length: 5_001 }, (_, i) => [`4312:1:${i + 1}`, 1])) });
  assert.deepEqual(many, [{ path: '$.jobFloors', reason: 'at most 5000 entries' }]);
  assert.deepEqual(paths({ ...rev(1), jobFloors: { '4312:1': 1 } }), ['$.jobFloors.4312:1']);
  assert.deepEqual(paths({ ...rev(1), jobFloors: { '4312:1:0': 1 } }), ['$.jobFloors.4312:1:0']);
  assert.deepEqual(paths({ ...rev(1), jobFloors: { '4312:1:1': -1 } }), ['$.jobFloors.4312:1:1']);
  assert.deepEqual(paths({ ...rev(1), jobFloors: { '4312:1:1': 1.5 } }), ['$.jobFloors.4312:1:1']);
  assert.deepEqual(paths({ ...rev(1), jobFloors: [1] }), ['$.jobFloors']);
});

test('K2.2: takenFacts is optional, at most 10000 fact ids of 1..256 UTF-8 bytes each', () => {
  const paths = (v: unknown): string[] => validateRevision(v).map(p => p.path);
  assert.deepEqual(validateRevision({ ...rev(1), takenFacts: [] }), []);
  assert.deepEqual(validateRevision({ ...rev(1), takenFacts: ['f1', 'x'.repeat(256)] }), []);
  assert.deepEqual(validateRevision({ ...rev(1), takenFacts: Array.from({ length: 10_000 }, (_, i) => `f${i}`) }), []);
  const many = validateRevision({ ...rev(1), takenFacts: Array.from({ length: 10_001 }, (_, i) => `f${i}`) });
  assert.deepEqual(many, [{ path: '$.takenFacts', reason: 'an array of 0..10000 items' }]);
  assert.deepEqual(paths({ ...rev(1), takenFacts: ['ok', ''] }), ['$.takenFacts[1]']);
  assert.deepEqual(paths({ ...rev(1), takenFacts: ['x'.repeat(257)] }), ['$.takenFacts[0]']);
  // 128 two-byte characters are 256 bytes; one more is 258.
  assert.deepEqual(validateRevision({ ...rev(1), takenFacts: ['é'.repeat(128)] }), []);
  const wide = validateRevision({ ...rev(1), takenFacts: ['é'.repeat(129)] });
  assert.deepEqual(wide, [{ path: '$.takenFacts[0]', reason: 'a string of 1..256 UTF-8 bytes' }]);
  assert.deepEqual(paths({ ...rev(1), takenFacts: [1] }), ['$.takenFacts[0]']);
  assert.deepEqual(paths({ ...rev(1), takenFacts: 'f1' }), ['$.takenFacts']);
});

test('M8 review H4: a nested skills key is refused as the top-level one is, never stored', () => {
  const nested = validateRevision({ ...rev(1), input: { ...rev(1).input, targets: [{ typeId: 1, quantity: 1, skills: { industry: 5 } }] } });
  assert.deepEqual(nested.map(p => p.path), ['$.input.targets[0].skills']);
  assert.match(nested[0]!.reason, /never stored/);
  const deep = validateRevision({ ...rev(1), input: { ...rev(1).input, splits: { a: { b: { skills: [1] } } } } });
  assert.ok(deep.some(p => p.path.endsWith('.skills') && /never stored/.test(p.reason)), JSON.stringify(deep));
});

// ---- the basis  ----

const EMPTY_BASIS: Basis = { claims: [], carried: {}, frozen: { attempts: {}, runCaps: {}, blueprints: {} } };
const BASIS: Basis = {
  claims: [{ typeId: 16272, place: 1040000000001, quantity: 300 }, { typeId: 44, place: 0, quantity: 1 }],
  carried: { '17317:11:1': 400 },
  frozen: {
    attempts: { '22545:8': 12 }, runCaps: { '17317:11': [100, 100], '4312:1': [19] },
    blueprints: { '4313': { original: { me: 10, te: 20 } }, '22546': { copies: [{ runs: 3, me: 2, te: 4 }] } },
  },
};

// ---- assignmentUnit and assistPins (engine 2.2.0 plan_assign.go and plan_input.go) ----

test('M8 T1.5: assignmentUnit and assistPins are held to the engine 2.2.0 shapes, each refusal at a named path; an M7 revision validates unchanged', () => {
  const at = (input: Record<string, unknown>): Problem[] => validateRevision({ ...rev(1), basis: BASIS, input: { ...rev(1).input, ...input } });
  const paths = (input: Record<string, unknown>): string[] => at(input).map(p => p.path);
  // A revision (a basis, no unit and no pins) validates unchanged.
  assert.deepEqual(validateRevision({ ...rev(1), basis: BASIS }), []);
  // The shapes: a unit on a node key or a stage, with or without a character; pins on a job id, a node key or a stage.
  const units = { '11567:1': { member: 'me', characterId: 90000001 }, components: { member: 'alt' }, '23757:11': { member: 'x'.repeat(64) } };
  const pins = [
    { target: '11567:1:1', characterId: 90000001 }, { target: '11567:1', characterId: 1, startAfter: 0 },
    { target: 'hull-assembly', characterId: 2, startAfter: 1_000_000_000_000 },
  ];
  assert.deepEqual(at({ assignmentUnit: units, assistPins: pins }), []);
  assert.deepEqual(at({ assignmentUnit: {}, assistPins: [] }), []);
  // At most maxAssistPins = 10 000 pins.
  const many = Array.from({ length: 10_000 }, (_, i) => ({ target: 'components', characterId: i + 1 }));
  assert.deepEqual(at({ assistPins: many }), []);
  assert.deepEqual(paths({ assistPins: [...many, { target: 'components', characterId: 1 }] }), ['$.input.assistPins']);
  // startAfter 0..maxReadyAt; characterId a positive integer; the target a job id, node key or stage name; no other field.
  assert.deepEqual(paths({ assistPins: [{ target: 'components', characterId: 1, startAfter: -1 }] }), ['$.input.assistPins[0].startAfter']);
  assert.deepEqual(paths({ assistPins: [{ target: 'components', characterId: 1, startAfter: 1_000_000_000_001 }] }), ['$.input.assistPins[0].startAfter']);
  assert.deepEqual(paths({ assistPins: [{ target: 'components', characterId: 0 }] }), ['$.input.assistPins[0].characterId']);
  assert.deepEqual(paths({ assistPins: [{ target: 'assembly', characterId: 1 }] }), ['$.input.assistPins[0].target']);
  assert.deepEqual(paths({ assistPins: [{ target: '', characterId: 1 }] }), ['$.input.assistPins[0].target']);
  assert.deepEqual(paths({ assistPins: [{ target: '11567:1:1:1', characterId: 1 }] }), ['$.input.assistPins[0].target']);
  assert.deepEqual(paths({ assistPins: [{ characterId: 1 }] }), ['$.input.assistPins[0].target']);
  assert.deepEqual(paths({ assistPins: [{ target: 'pi', characterId: 1, member: 'me' }] }), ['$.input.assistPins[0].member']);
  assert.deepEqual(paths({ assistPins: { target: 'pi', characterId: 1 } }), ['$.input.assistPins']);
  // A member of at most 64 bytes (UTF-8, not characters); an unknown stage or a malformed key is refused at its key.
  assert.deepEqual(paths({ assignmentUnit: { pi: { member: 'x'.repeat(65) } } }), ['$.input.assignmentUnit.pi.member']);
  assert.deepEqual(paths({ assignmentUnit: { pi: { member: 'é'.repeat(33) } } }), ['$.input.assignmentUnit.pi.member']);
  assert.deepEqual(paths({ assignmentUnit: { pi: { member: 'é'.repeat(32) } } }), []);
  assert.deepEqual(paths({ assignmentUnit: { pi: { member: '' } } }), ['$.input.assignmentUnit.pi.member']);
  assert.deepEqual(paths({ assignmentUnit: { assembly: { member: 'me' } } }), ['$.input.assignmentUnit.assembly']);
  assert.deepEqual(paths({ assignmentUnit: { '11567:1:1': { member: 'me' } } }), ['$.input.assignmentUnit.11567:1:1']);
  assert.deepEqual(paths({ assignmentUnit: { pi: { member: 'me', characterId: -1 } } }), ['$.input.assignmentUnit.pi.characterId']);
  assert.deepEqual(paths({ assignmentUnit: { pi: { characterId: 1 } } }), ['$.input.assignmentUnit.pi.member']);
  assert.deepEqual(paths({ assignmentUnit: { pi: { member: 'me', role: 'x' } } }), ['$.input.assignmentUnit.pi.role']);
  // The draft input is held to the same shapes.
  const d = validateDraft(draftOf({ input: { ...draftOf().input, assistPins: [{ target: 'assembly', characterId: 1 }] } }));
  assert.deepEqual(d.map(p => p.path), ['$.input.assistPins[0].target']);
});

test('basis: an M6 revision (basis null) still validates; an empty basis keeps its empty maps and round-trips byte-equal', async () => {
  assert.deepEqual(validateRevision(rev(1)), []);
  const r: Revision = { ...rev(1), basis: EMPTY_BASIS };
  assert.deepEqual(validateRevision(r), []);
  assert.deepEqual(validateRevision({ ...rev(1), basis: BASIS }), []);
  const Q = ids();
  const full: Revision = { ...rev(1), id: Q, basis: BASIS };
  const s = new FakeStorage();
  const st = await Store.open(s);
  await st.createProject(entry(PID), r);
  await st.createProject(entry(Q, 'Nyx'), full);
  assert.equal(JSON.stringify(s.peek(revKey(PID, 1))), JSON.stringify(r), 'the stored text keeps every empty map');
  const again = await Store.open(s);
  assert.equal(JSON.stringify(again.getRev(PID, 1)), JSON.stringify(r), 'a reopen keeps the empty basis byte-equal');
  assert.equal(JSON.stringify(again.getRev(Q, 1)), JSON.stringify(full));
});

test('basis: claims past the engine bound, a bad claim, a bad carried key or value and a malformed frozen are refused with a named path', () => {
  const paths = (basis: unknown): string[] => validateRevision({ ...rev(1), basis }).map(p => p.path);
  const claim = { typeId: 34, place: 1, quantity: 1 };
  // Distinct claims (a repeated place and type is refused per line), and only counts compared: a failing deepEqual on thousands of
  // problems would diff them all.
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ ...claim, typeId: 1 + i }));
  assert.equal(paths({ ...EMPTY_BASIS, claims: many(20_000) }).length, 0);
  assert.deepEqual(paths({ ...EMPTY_BASIS, claims: many(20_001) }).slice(0, 3), ['$.basis.claims']);
  assert.deepEqual(paths({ ...EMPTY_BASIS, claims: [{ ...claim, quantity: -1 }] }), ['$.basis.claims[0].quantity']);
  // quantity > 0. The engine's stockTaken never emits 0 (plan_stock.go cut keeps only take > 0, the one source of
  // takeStock), so a stored zero claim did not come from Plan.
  assert.deepEqual(paths({ ...EMPTY_BASIS, claims: [{ ...claim, quantity: 0 }] }), ['$.basis.claims[0].quantity'], 'a zero claim');
  assert.deepEqual(paths({ ...EMPTY_BASIS, claims: [claim, { ...claim, quantity: 2 }] }), ['$.basis.claims[1]'], 'a repeated place and type');
  assert.deepEqual(paths({ ...EMPTY_BASIS, claims: [{ ...claim, typeId: 0 }] }), ['$.basis.claims[0].typeId']);
  assert.deepEqual(paths({ ...EMPTY_BASIS, claims: [{ ...claim, place: -1 }] }), ['$.basis.claims[0].place']);
  assert.deepEqual(paths({ ...EMPTY_BASIS, claims: [{ ...claim, name: 'Tritanium' }] }), ['$.basis.claims[0].name']);
  for (const k of ['17317:11', '17317:11:1:2', 'a:1:1', '017317:11:1', '17317:11:-1', '']) {
    assert.deepEqual(paths({ ...EMPTY_BASIS, carried: { [k]: 1 } }), [`$.basis.carried.${k}`], JSON.stringify(k));
  }
  assert.deepEqual(paths({ ...EMPTY_BASIS, carried: { '17317:11:1': -1 } }), ['$.basis.carried.17317:11:1']);
  assert.deepEqual(paths({ ...EMPTY_BASIS, carried: { '17317:11:1': 1.5 } }), ['$.basis.carried.17317:11:1']);
  const fz = (over: Record<string, unknown>) => ({ ...EMPTY_BASIS, frozen: { ...EMPTY_BASIS.frozen, ...over } });
  assert.deepEqual(paths({ ...EMPTY_BASIS, frozen: { attempts: {}, runCaps: {} } }), ['$.basis.frozen.blueprints']);
  assert.deepEqual(paths(fz({ stock: {} })), ['$.basis.frozen.stock']);
  assert.deepEqual(paths(fz({ attempts: { '22545:1': 3 } })), ['$.basis.frozen.attempts.22545:1']);
  assert.deepEqual(paths(fz({ attempts: { '22545:8': -1 } })), ['$.basis.frozen.attempts.22545:8']);
  assert.deepEqual(paths(fz({ runCaps: { '17317:8': [1] } })), ['$.basis.frozen.runCaps.17317:8']);
  assert.deepEqual(paths(fz({ runCaps: { '17317:11': [] } })), ['$.basis.frozen.runCaps.17317:11']);
  assert.deepEqual(paths(fz({ runCaps: { '17317:11': [0] } })), ['$.basis.frozen.runCaps.17317:11[0]']);
  assert.deepEqual(paths(fz({ blueprints: { '0': { original: { me: 0, te: 0 } } } })), ['$.basis.frozen.blueprints.0']);
  assert.deepEqual(paths(fz({ blueprints: { '4313': {} } })), ['$.basis.frozen.blueprints.4313']);
  assert.deepEqual(paths(fz({ blueprints: { '4313': { original: { me: 0, te: 0 }, copies: [{ runs: 1, me: 0, te: 0 }] } } })),
    ['$.basis.frozen.blueprints.4313']);
  assert.deepEqual(paths(fz({ blueprints: { '4313': { original: { me: 11, te: 0 } } } })), ['$.basis.frozen.blueprints.4313.original.me']);
  assert.deepEqual(paths(fz({ blueprints: { '4313': { copies: [{ runs: 0, me: 0, te: 21 }] } } })),
    ['$.basis.frozen.blueprints.4313.copies[0].runs', '$.basis.frozen.blueprints.4313.copies[0].te']);
  assert.deepEqual(paths(fz({ blueprints: { '4313': { original: { me: 1, te: 2, itemId: 1 } } } })),
    ['$.basis.frozen.blueprints.4313.original.itemId']);
});

test('basis: frozen is stored in basis.frozen only; input.frozen, input.stockTaken and a draft frozen are refused with a named path', async () => {
  const inRev = validateRevision({ ...rev(1), input: { ...rev(1).input, frozen: {} } });
  assert.deepEqual(inRev.map(p => p.path), ['$.input.frozen']);
  assert.match(inRev[0]!.reason, /stored in basis\.frozen/);
  const taken = validateRevision({ ...rev(1), input: { ...rev(1).input, stockTaken: [] } });
  assert.deepEqual(taken.map(p => p.path), ['$.input.stockTaken']);
  assert.match(taken[0]!.reason, /derived/);
  assert.deepEqual(validateRevision({ ...rev(1), input: { ...rev(1).input, carried: {} } }).map(p => p.path), ['$.input.carried']);
  // A top-level PlanResult field of a revision is refused as derived, the new ones included.
  assert.deepEqual(validateRevision({ ...rev(1), stockTaken: [] }).map(p => p.path), ['$.stockTaken']);
  assert.deepEqual(validateRevision({ ...rev(1), frozen: {} }).map(p => p.path), ['$.frozen']);
  const d: WizardDraft = { v: 1, step: 2, savedAt: '2026-12-04T12:00:00.000Z', name: 'A', input: { frozen: {} } as never,
    picks: { placeIds: [], characterIds: [], groupProfiles: {} } };
  const dp = validateDraft(d);
  assert.deepEqual(dp.map(p => p.path), ['$.input.frozen']);
  assert.match(dp[0]!.reason, /stored in basis\.frozen/);
  assert.ok((PLAN_INPUT_KEYS as readonly string[]).includes('frozen'), 'frozen is an engine 2.1.0 input key');
  for (const k of ['stockTaken', 'carried']) assert.ok((PLAN_OUTPUT_KEYS as readonly string[]).includes(k), k);
  // Through the Store: refused before the host call.
  const s = new FakeStorage();
  const st = await Store.open(s);
  const n = s.calls.length;
  await rejects(st.putRev({ ...rev(1), input: { ...rev(1).input, frozen: {} } }), 'invalid', false);
  await rejects(st.putRev({ ...rev(1), basis: { ...EMPTY_BASIS, claims: [{ typeId: 34, place: 1, quantity: -1 }] } }), 'invalid', false);
  assert.equal(s.calls.length, n);
});

test('basis: a revision whose valid basis passes 1 MiB is refused with too_large before any host call, never truncated', async () => {
  const claims = Array.from({ length: 20_000 }, (_, i) => ({ typeId: 16272 + i, place: 1040000000001, quantity: 300 }));
  const r: Revision = { ...rev(1), engineVersion: '2.1.0', basis: { ...EMPTY_BASIS, claims } };
  assert.deepEqual(validateRevision(r), [], 'every claim is valid; only the size is wrong');
  assert.ok(jsonBytes(r) > MAX_VALUE_BYTES);
  const s = new FakeStorage();
  const st = await Store.open(s);
  const n = s.calls.length;
  await rejects(st.putRev(r), 'too_large', false);
  assert.equal(s.calls.length, n, 'zero host calls');
  assert.equal(st.getRev(PID, 1), null);
  assert.equal(s.peek(revKey(PID, 1)), undefined);
});

// The five oracle goldens: the Track requests of the pinned engine carry the basis a Plan with `frozen: {}` returned for each (real
// PlanResult stockTaken and frozen). A revision holding that basis is measured; the bytes are in the test name.
const ORACLE_HELPER = join(repo, 'packages', 'industry-wasm', 'test', 'helpers', 'engine.mjs');
type OracleHelper = { missingData(): string; requestLines(f: string): string[]; GOLDENS: string[] };
const oracle = await (async (): Promise<{ skip: string; revs: [string, Revision][] }> => {
  const h = await import(pathToFileURL(ORACLE_HELPER).href) as OracleHelper;
  const why = h.missingData();
  if (why) return { skip: why, revs: [] };
  const lines = h.requestLines('requests.ndjson');
  return {
    skip: '',
    revs: h.GOLDENS.map((g): [string, Revision] => {
      const req = JSON.parse(lines.find((l) => l.startsWith(`{"id":"track-${g}"`))!) as
        { params: { input: Record<string, unknown>; revision: { basis: Partial<Basis> & { claims: Basis['claims']; frozen: Basis['frozen'] } } } };
      const { skills: _s, ...input } = req.params.input;
      const b = req.params.revision.basis;
      return [g, { ...rev(1), engineVersion: '2.1.0', input, basis: { claims: b.claims, carried: b.carried ?? {}, frozen: b.frozen } }];
    }),
  };
})();
if (oracle.skip) test('basis: the five golden revisions are measured', { skip: oracle.skip }, () => {});
for (const [g, r] of oracle.revs) {
  const bytes = jsonBytes(r);
  test(`basis: the ${g} golden revision is ${bytes} B, under ${MAX_VALUE_BYTES} B, and the Store keeps it`, async () => {
    assert.ok(r.basis!.claims.length > 0 && Object.keys(r.basis!.frozen.runCaps).length > 0, 'a real basis, not an empty one');
    assert.deepEqual(validateRevision(r), []);
    assert.ok(bytes < MAX_VALUE_BYTES);
    const s = new FakeStorage();
    const st = await Store.open(s);
    await st.putRev(r);
    assert.equal(JSON.stringify(s.peek(revKey(PID, 1))), JSON.stringify(r));
  });
}

test('revision: the project index entry and a fact keep ISO times', async () => {
  const st = await Store.open(new FakeStorage());
  await rejects(st.putProjectIndex([{ ...entry(PID), createdAt: T0 } as never]), 'invalid', false);
  await rejects(st.appendFact(PID, fact({ at: T0 as never })), 'invalid', false);
  await st.putProjectIndex([entry(PID)]);
});

test('facts stay strict: step takes the two C14 forms only; an unknown field, a missing kind or a bad quantity is refused', async () => {
  // Type ids are int32 and place ids int64: the caps are the largest values, not a digit count.
  for (const step of ['buy:34', 'haul:34:60003760:60008494', 'buy:2147483647', 'haul:2147483647:9223372036854775807:1']) {
    assert.deepEqual(validateFact(fact({ step } as never)), [], step);
  }
  const bad = ['buy:x', 'haul:34:1', 'sell:34', 'buy:034', 'buy:0', 'buy:34 ', ' buy:34', 'BUY:34', 'buy:', 'haul:34:0:1',
    'haul:34:1:2:3', 'buy:12345678901', `haul:1:${'9'.repeat(20)}:1`, 'buy:34\n', '', 'buy:2147483648', 'buy:9999999999',
    'haul:2147483648:1:1', 'haul:1:9223372036854775808:1', `haul:1:1:${'9'.repeat(19)}`];
  for (const step of bad) assert.deepEqual(validateFact(fact({ step } as never)).map(p => p.path), ['$.step'], JSON.stringify(step));
  assert.deepEqual(validateFact(fact({ step: 34 } as never)).map(p => p.path), ['$.step']);
  assert.deepEqual(validateFact({ ...fact(), foo: 1 }).map(p => p.path), ['$.foo']);
  const { kind: _k, ...noKind } = fact();
  assert.deepEqual(validateFact(noKind).map(p => p.path), ['$.kind']);
  assert.deepEqual(validateFact(fact({ quantity: -1 })).map(p => p.path), ['$.quantity']);
  assert.deepEqual(validateFact(fact({ quantity: 1.5 })).map(p => p.path), ['$.quantity']);
  // Through the Store: a stepped fact round-trips, a malformed one never reaches the host, and the chunk limit still holds.
  const s = new FakeStorage({ initial: { [PROJ_INDEX_KEY]: [entry(PID)] } });
  const st = await Store.open(s);
  await st.appendFact(PID, fact({ kind: 'delivered_seen', step: 'haul:34:60003760:60008494', quantity: 5 } as never));
  const n = s.calls.length;
  await rejects(st.appendFact(PID, fact({ step: 'sell:34' } as never)), 'invalid', false);
  assert.equal(s.calls.length, n);
  assert.equal((await Store.open(s)).getFacts(PID)[0]!.step, 'haul:34:60003760:60008494');
  const over = factsOfBytes(FACTS_CHUNK_MAX + 1).map((f, i) => (i === 0 ? { ...f, step: 'buy:34' } : f));
  assert.deepEqual(validateFactsChunk(over).map(p => p.path), ['$']);
});

/** A storage whose set fails, with the host code given, for the keys `fail` names; every other call goes to the fake. */
function failingOn(s: FakeStorage, fail: (key: string) => boolean, code = 'unavailable'): FakeStorage {
  const set = s.set.bind(s);
  s.set = (p) => (fail(p.key) ? Promise.reject(Object.assign(new Error('the disk said no'), { code })) : set(p));
  return s;
}

test('createProject: the revision is written first, then the index entry; both survive a reopen', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s, { now: clock().now });
  const n = s.calls.length;
  await st.createProject(entry(PID), rev(1));
  assert.deepEqual(s.calls.slice(n).filter(c => c.op === 'set' && c.key !== META_KEY).map(c => c.key), [revKey(PID, 1), PROJ_INDEX_KEY]);
  const again = await Store.open(s, { now: clock().now });
  assert.deepEqual(again.getRev(PID, 1), rev(1));
  assert.deepEqual(again.getProjectIndex(), [entry(PID)]);
  // A second project is appended to the index; the first stays.
  const Q = ids();
  await again.createProject(entry(Q, 'Nyx'), { ...rev(1), id: Q });
  assert.deepEqual(again.getProjectIndex().map(e => e.id), [PID, Q]);
});

test('createProject: refuses a project id the Store already holds, a revision of another id or another rev than 1, before the host call', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s);
  await st.createProject(entry(PID), rev(1));
  const n = s.calls.length;
  await rejects(st.createProject(entry(PID), rev(1)), 'invalid', false);
  const Q = ids();
  await rejects(st.createProject(entry(Q), rev(1)), 'invalid', false);                     // the revision names PID
  await rejects(st.createProject(entry(Q), { ...rev(2), id: Q }), 'invalid', false);        // not revision 1
  await rejects(st.createProject({ ...entry(Q), headRev: 2 }, { ...rev(1), id: Q }), 'invalid', false);
  await rejects(st.createProject(entry(Q), { ...rev(1), id: Q, createdAt: AT } as never), 'invalid', false);
  assert.equal(s.calls.length, n, 'no refused creation reached the host');
});

test('createProject: at 95 % the creation is refused with STORE_FULL_TEXT and nothing is written', async () => {
  const s = storageAt(FULL_BYTES - sizeOf(revKey(PID, 1), rev(1)));
  const st = await Store.open(s, { now: clock().now });
  const n = s.calls.length;
  const e = await rejects(st.createProject(entry(PID), rev(1)), 'store_full', false);
  assert.equal(e.message, STORE_FULL_TEXT);
  assert.equal(s.calls.length, n, 'no call reached the host');
  assert.equal(st.getRev(PID, 1), null);
  assert.deepEqual(st.getProjectIndex(), []);
  // One byte of room more and the same creation goes through.
  const s2 = storageAt(FULL_BYTES - sizeOf(revKey(PID, 1), rev(1)) - 1 - sizeOf(PROJ_INDEX_KEY, [entry(PID)]));
  await (await Store.open(s2, { now: clock().now })).createProject(entry(PID), rev(1));
  assert.ok(s2.peek(revKey(PID, 1)) !== undefined);
});

test('createProject: an index write failure deletes the revision and rethrows; nothing is left behind', async () => {
  const s = failingOn(new FakeStorage(), k => k === PROJ_INDEX_KEY);
  const st = await Store.open(s, { now: clock().now });
  await rejects(st.createProject(entry(PID), rev(1)), 'unavailable', true);
  assert.equal(s.peek(revKey(PID, 1)), undefined, 'no revision in storage');
  assert.equal(st.getRev(PID, 1), null);
  assert.deepEqual(st.getProjectIndex(), []);
  assert.equal(s.peek(PROJ_INDEX_KEY), undefined);
  // The host's quota refusal of the index is rethrown as store_full, after the same rollback.
  const s2 = failingOn(new FakeStorage(), k => k === PROJ_INDEX_KEY, 'too_large');
  const st2 = await Store.open(s2, { now: clock().now });
  await rejects(st2.createProject(entry(PID), rev(1)), 'store_full', false);
  assert.equal(s2.peek(revKey(PID, 1)), undefined);
});

test('createProject: when the rollback delete fails too, the orphan revision is swept on the next open', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s, { now: clock().now });
  const set = s.set.bind(s);
  s.set = (p) => {
    if (p.key === PROJ_INDEX_KEY) { s.failWrites = true; return Promise.reject(Object.assign(new Error('gone'), { code: 'unavailable' })); }
    return set(p);
  };
  await rejects(st.createProject(entry(PID), rev(1)), 'unavailable', true);
  assert.ok(s.peek(revKey(PID, 1)) !== undefined, 'the delete failed: the revision is still in storage');
  assert.equal(st.getRev(PID, 1), null, 'but never served');
  s.failWrites = false;
  s.set = set;
  const again = await Store.open(s, { now: clock().now });
  assert.equal(s.peek(revKey(PID, 1)), undefined);
  assert.equal(again.getRev(PID, 1), null);
});

test('deleteRev removes one revision; a missing one is false', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s);
  await st.createProject(entry(PID), rev(1));
  await st.putRev(rev(2));
  assert.equal(await st.deleteRev(PID, 2), true);
  assert.equal(st.getRev(PID, 2), null);
  assert.equal(s.peek(revKey(PID, 2)), undefined);
  assert.equal(await st.deleteRev(PID, 2), false);
  assert.deepEqual(st.getRev(PID, 1), rev(1));
  await rejects(st.deleteRev('not-a-uuid', 1), 'invalid', false);
});

test('orphan sweep: on open the revisions and facts of a project not in proj:index are deleted; indexed ones stay', async () => {
  const [O, K, F] = [ids(), ids(), ids()];
  const kf = fact();
  const s = new FakeStorage({ initial: {
    meta, [PROJ_INDEX_KEY]: [entry(K)], [revKey(K, 1)]: { ...rev(1), id: K }, [factsKey(K, 0)]: [kf],
    [revKey(O, 1)]: { ...rev(1), id: O }, [revKey(O, 2)]: { ...rev(2), id: O }, [factsKey(O, 0)]: [fact()], [factsKey(O, 1)]: [fact()],
    [factsKey(F, 0)]: [fact()],
  } });
  const st = await Store.open(s, { now: clock().now });
  assert.equal(s.peek(revKey(O, 1)), undefined);
  assert.equal(s.peek(revKey(O, 2)), undefined);
  assert.equal(st.getRev(O, 1), null);
  assert.deepEqual(st.getRev(K, 1), { ...rev(1), id: K });
  assert.equal(s.peek(factsKey(O, 0)), undefined, 'K1 review: the facts of an unindexed project are swept too');
  assert.equal(s.peek(factsKey(O, 1)), undefined);
  assert.equal(s.peek(factsKey(F, 0)), undefined, 'a project left with facts only (a delete that failed half way) is swept');
  assert.deepEqual(st.getFacts(O), []);
  assert.deepEqual(st.getFacts(F), []);
  assert.deepEqual(st.getFacts(K), [kf], 'the facts of an indexed project stay');
  assert.equal(st.usage().bytes, s.ownKeys().reduce((a, k) => a + sizeOf(k, s.peek(k)), 0), 'usage no longer counts the swept keys');
  // With no index at all, every revision is an orphan.
  const s2 = new FakeStorage({ initial: { meta, [revKey(O, 1)]: { ...rev(1), id: O } } });
  await Store.open(s2, { now: clock().now });
  assert.equal(s2.peek(revKey(O, 1)), undefined);
});

test('orphan sweep: never runs while the index is corrupt or quarantined, so a lost index never costs the revisions or the facts', async () => {
  const pf = fact();
  const s = new FakeStorage({ initial: { meta, [PROJ_INDEX_KEY]: [{ id: PID }], [revKey(PID, 1)]: rev(1), [factsKey(PID, 0)]: [pf] } });
  const st = await Store.open(s, { now: clock().now });
  assert.ok(s.ownKeys().some(k => k.startsWith(`quarantine:${PROJ_INDEX_KEY}:`)));
  assert.ok(s.peek(revKey(PID, 1)) !== undefined, 'kept at the open that quarantined the index');
  assert.ok(s.peek(factsKey(PID, 0)) !== undefined, 'facts kept at the open that quarantined the index');
  assert.deepEqual(st.getRev(PID, 1), rev(1));
  const again = await Store.open(s, { now: clock().now });
  assert.ok(s.peek(revKey(PID, 1)) !== undefined, 'kept while a quarantined index copy exists');
  assert.ok(s.peek(factsKey(PID, 0)) !== undefined, 'facts kept while a quarantined index copy exists');
  assert.deepEqual(again.getRev(PID, 1), rev(1));
  assert.deepEqual(again.getFacts(PID), [pf]);
});

test('orphan sweep: never runs while meta.lastReset names proj:index, so an index whose quarantine copy was refused never costs the revisions', async () => {
  // A corrupt index too large for a quarantine copy under the quota: the copy is refused for good, and the index is dropped.
  const s = new FakeStorage({ quotaMB: 1, initial: { meta, [PROJ_INDEX_KEY]: [{ id: PID, blob: 'z'.repeat(700_000) }], [revKey(PID, 1)]: rev(1), [factsKey(PID, 0)]: [fact()] } });
  await Store.open(s, { now: clock().now });
  assert.ok(!s.ownKeys().some(k => k.startsWith('quarantine:')), 'the copy was refused');
  assert.equal(s.peek(PROJ_INDEX_KEY), undefined);
  assert.match((s.peek('meta') as { lastReset: { reason: string } }).lastReset.reason, /proj:index/);
  const again = await Store.open(s, { now: clock().now });
  assert.ok(s.peek(revKey(PID, 1)) !== undefined, 'kept while meta.lastReset names the index');
  assert.ok(s.peek(factsKey(PID, 0)) !== undefined, 'facts kept while meta.lastReset names the index');
  assert.deepEqual(again.getRev(PID, 1), rev(1));
  // Another reason does not hold the sweep back.
  const s2 = new FakeStorage({ initial: { meta: { ...meta, lastReset: { at: '2026-12-01T00:00:00.000Z', reason: 'corrupt value reset: settings' } }, [revKey(PID, 1)]: rev(1) } });
  await Store.open(s2, { now: clock().now });
  assert.equal(s2.peek(revKey(PID, 1)), undefined);
});

test('orphan sweep: a delete the host refuses now is not fatal; the orphan is never served and goes on a later open', async () => {
  const O = ids();
  const s = new FakeStorage({ initial: { meta: { ...meta, quotaBytesSeen: 0 }, [revKey(O, 1)]: { ...rev(1), id: O } } });
  s.failWrites = true;
  const st = await Store.open(s, { now: clock().now });
  assert.equal(st.getRev(O, 1), null);
  assert.ok(s.peek(revKey(O, 1)) !== undefined);
  s.failWrites = false;
  await Store.open(s, { now: clock().now });
  assert.equal(s.peek(revKey(O, 1)), undefined);
});

// ---- addRevision and appendFacts  ----

const head = (n: number): ProjectEntry => ({ ...entry(PID), headRev: n });
const hostSets = (s: FakeStorage, from: number) =>
  s.calls.slice(from).filter(c => (c.op === 'set' || c.op === 'delete') && c.key !== META_KEY).map(c => `${c.op} ${c.key}`);

test('addRevision: writes the next revision, then the index entry; from revision 5 on only the last three are kept', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s, { now: clock().now });
  await st.createProject(entry(PID), rev(1));
  let n = s.calls.length;
  const r2: Revision = { ...rev(2), engineVersion: '2.1.0', basis: EMPTY_BASIS };
  await st.addRevision(head(2), r2);
  assert.deepEqual(hostSets(s, n), [`set ${revKey(PID, 2)}`, `set ${PROJ_INDEX_KEY}`]);
  assert.deepEqual(st.getRev(PID, 2), r2);
  assert.equal(st.getProjectIndex()[0]!.headRev, 2);
  await st.addRevision(head(3), rev(3));
  assert.ok(st.getRev(PID, 1) !== null, 'revisions 1..3: nothing is older than rev - 2');
  await st.addRevision(head(4), rev(4));
  assert.equal(st.getRev(PID, 1), null, 'revision 4 drops revision 1');
  n = s.calls.length;
  await st.addRevision(head(5), rev(5));
  assert.deepEqual(hostSets(s, n), [`set ${revKey(PID, 5)}`, `set ${PROJ_INDEX_KEY}`, `delete ${revKey(PID, 2)}`]);
  assert.deepEqual(s.ownKeys().filter(k => k.includes(':rev:')), [3, 4, 5].map(k => revKey(PID, k)).sort());
  const again = await Store.open(s, { now: clock().now });
  assert.deepEqual([1, 2, 3, 4, 5].map(k => again.getRev(PID, k) !== null), [false, false, true, true, true]);
  assert.equal(again.getProjectIndex()[0]!.headRev, 5);
});

test('addRevision: a wrong baseRev, a skipped or repeated number, an unknown project or an invalid revision is refused before any host call', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s, { now: clock().now });
  await st.createProject(entry(PID), rev(1));
  const n = s.calls.length;
  await rejects(st.addRevision(head(3), rev(3)), 'invalid', false);                          // skips 2
  await rejects(st.addRevision(head(2), { ...rev(2), baseRev: null }), 'invalid', false);    // baseRev is not the old head
  await rejects(st.addRevision(head(1), rev(1)), 'invalid', false);                          // the head again
  await rejects(st.addRevision(head(3), rev(2)), 'invalid', false);                          // entry and revision disagree
  await rejects(st.addRevision({ ...head(2), id: ids() }, rev(2)), 'invalid', false);        // entry of another id
  const Q = ids();
  await rejects(st.addRevision({ ...entry(Q), headRev: 2 }, { ...rev(2), id: Q }), 'invalid', false); // no such project
  await rejects(st.addRevision(head(2), { ...rev(2), input: { ...rev(2).input, frozen: {} } }), 'invalid', false);
  await rejects(st.addRevision({ ...head(2), status: 'gone' } as never, rev(2)), 'invalid', false);
  assert.equal(s.calls.length, n, 'no refused revision reached the host');
  assert.equal(st.getRev(PID, 2), null);
});

test('addRevision: an entry given as a function is made from the entry as it is when the write comes', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s, { now: clock().now });
  await st.createProject(entry(PID), rev(1));
  const paused = st.setStatus(PID, 'paused');
  const renamed = st.putProjectIndex([{ ...entry(PID), status: 'paused', name: 'Renamed' }]);
  const added = st.addRevision((now) => ({ ...now, headRev: 2 }), rev(2));
  await Promise.all([paused, renamed, added]);
  assert.deepEqual(st.getProjectIndex(), [{ ...entry(PID), status: 'paused', name: 'Renamed', headRev: 2 }]);
  const n = s.calls.length;
  await rejects(st.addRevision((now) => ({ ...now, id: ids(), headRev: 3 }), rev(3)), 'invalid', false);
  await rejects(st.addRevision((now) => now, rev(3)), 'invalid', false);
  assert.equal(s.calls.length, n);
});

test('addRevision: an index write failure deletes the new revision again and rethrows; the old head stays', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s, { now: clock().now });
  await st.createProject(entry(PID), rev(1));
  const set = s.set.bind(s);
  s.set = (p) => (p.key === PROJ_INDEX_KEY ? Promise.reject(Object.assign(new Error('the disk said no'), { code: 'unavailable' })) : set(p));
  await rejects(st.addRevision(head(2), rev(2)), 'unavailable', true);
  assert.equal(s.peek(revKey(PID, 2)), undefined, 'no revision 2 in storage');
  assert.equal(st.getRev(PID, 2), null);
  assert.deepEqual(st.getRev(PID, 1), rev(1));
  assert.equal(st.getProjectIndex()[0]!.headRev, 1);
  s.set = set;
  await st.addRevision(head(2), rev(2));
  assert.equal(st.getProjectIndex()[0]!.headRev, 2, 'the same call goes through once the host writes again');
});

test('addRevision: at 95 % the new revision is refused with STORE_FULL_TEXT and nothing is written', async () => {
  const r2 = rev(2);
  const s = storageAt(FULL_BYTES - sizeOf(revKey(PID, 2), r2),
    { [revKey(PID, 1)]: rev(1), [PROJ_INDEX_KEY]: [entry(PID)] });
  const st = await Store.open(s, { now: clock().now });
  const n = s.calls.length;
  const e = await rejects(st.addRevision(head(2), r2), 'store_full', false);
  assert.equal(e.message, STORE_FULL_TEXT);
  assert.equal(s.calls.length, n, 'no call reached the host');
  assert.equal(st.getRev(PID, 2), null);
});

test('appendFacts: 100 facts are one set; a batch crossing 256 KiB is two, in order; getFacts returns every fact in order', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s, { now: clock().now });
  await st.createProject(entry(PID), rev(1));
  const hundred = Array.from({ length: 100 }, (_, i) => fact({ kind: 'job_linked', jobKey: `17317:11:${i + 1}`, esiJobId: 1000 + i }));
  let n = s.calls.length;
  await st.appendFacts(PID, hundred);
  assert.deepEqual(hostSets(s, n), [`set ${factsKey(PID, 0)}`]);
  assert.deepEqual(st.getFacts(PID), hundred);
  // Fill chunk 0 near its cap, then a batch that does not fit: the head of the batch tops chunk 0 up, the rest opens chunk 1.
  const filler = factsOfBytes(FACTS_CHUNK_MAX - jsonBytes(hundred) - 2_000);
  await st.appendFacts(PID, filler);
  const batch = Array.from({ length: 10 }, (_, i) => fact({ note: String(i).repeat(400) }));
  n = s.calls.length;
  await st.appendFacts(PID, batch);
  assert.deepEqual(hostSets(s, n), [`set ${factsKey(PID, 0)}`, `set ${factsKey(PID, 1)}`]);
  const c0 = s.peek(factsKey(PID, 0)) as Fact[];
  const c1 = s.peek(factsKey(PID, 1)) as Fact[];
  assert.ok(jsonBytes(c0) <= FACTS_CHUNK_MAX && c1.length > 0 && c1.length < batch.length);
  const all = [...hundred, ...filler, ...batch];
  assert.ok(st.getFacts(PID).map(f => f.id).join() === all.map(f => f.id).join(), 'every fact in order');
  const again = await Store.open(s, { now: clock().now });
  assert.ok(again.getFacts(PID).map(f => f.id).join() === all.map(f => f.id).join(), 'and after a reopen');
});

test('appendFacts: an empty batch or one invalid fact refuses the whole batch before any host call', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s, { now: clock().now });
  await st.createProject(entry(PID), rev(1));
  const n = s.calls.length;
  await rejects(st.appendFacts(PID, []), 'invalid', false);
  await rejects(st.appendFacts(PID, [fact(), { ...fact(), kind: 'nope' } as never]), 'invalid', false);
  await rejects(st.appendFacts(PID, [fact(), { ...fact(), stock: [] } as never]), 'invalid', false);
  await rejects(st.appendFacts('not-a-uuid', [fact()]), 'invalid', false);
  assert.equal(s.calls.length, n);
  assert.deepEqual(st.getFacts(PID), []);
});

test('appendFacts: a failed set of the second chunk puts the first back; the batch is kept whole or not at all', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s, { now: clock().now });
  await st.createProject(entry(PID), rev(1));
  const filler = factsOfBytes(FACTS_CHUNK_MAX - 2_000);
  await st.appendFacts(PID, filler);
  const set = s.set.bind(s);
  s.set = (p) => (p.key === factsKey(PID, 1) ? Promise.reject(Object.assign(new Error('the disk said no'), { code: 'unavailable' })) : set(p));
  const batch = Array.from({ length: 10 }, (_, i) => fact({ note: String(i).repeat(400) }));
  await rejects(st.appendFacts(PID, batch), 'unavailable', true);
  assert.equal((s.peek(factsKey(PID, 0)) as Fact[]).length, filler.length, 'chunk 0 as it was');
  assert.equal(s.peek(factsKey(PID, 1)), undefined);
  assert.equal(st.getFacts(PID).length, filler.length);
});

// ---- setStatus and deleteProject ----

test('setStatus: writes the index entry with the new status, survives a reopen, and refuses an unknown project or status before the host call', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s, { now: clock().now });
  await st.createProject(entry(PID), rev(1));
  const n = s.calls.length;
  await st.setStatus(PID, 'paused');
  assert.deepEqual(hostSets(s, n), [`set ${PROJ_INDEX_KEY}`]);
  assert.equal(st.getProjectIndex()[0]!.status, 'paused');
  await st.setStatus(PID, 'done');
  assert.equal((await Store.open(s, { now: clock().now })).getProjectIndex()[0]!.status, 'done');
  await st.setStatus(PID, 'archived');
  assert.equal(st.getProjectIndex()[0]!.status, 'archived');
  await st.setStatus(PID, 'active');
  const m = s.calls.length;
  await rejects(st.setStatus(ids(), 'paused'), 'invalid', false);
  await rejects(st.setStatus(PID, 'gone' as never), 'invalid', false);
  assert.equal(s.calls.length, m);
  assert.equal(st.getProjectIndex()[0]!.status, 'active');
});

test('deleteProject: removes the index entry, every revision and every facts chunk of the project (Q22), and leaves the others', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s, { now: clock().now });
  await st.createProject(entry(PID), rev(1));
  await st.addRevision(head(2), { ...rev(2), engineVersion: '2.1.0', basis: BASIS });
  await st.appendFacts(PID, factsOfBytes(FACTS_CHUNK_MAX - 2_000));
  await st.appendFacts(PID, Array.from({ length: 10 }, (_, i) => fact({ note: String(i).repeat(400) })));
  const Q = ids();
  await st.createProject(entry(Q, 'Nyx'), { ...rev(1), id: Q });
  await st.appendFacts(Q, [fact()]);
  assert.ok(s.ownKeys().filter(k => k.includes(PID)).length >= 4, 'two revisions and two facts chunks');
  await st.deleteProject(PID);
  assert.deepEqual(s.ownKeys().filter(k => k.includes(PID)), [], 'no key of the project is left');
  assert.deepEqual(st.getProjectIndex().map(e => e.id), [Q]);
  assert.equal(st.getRev(PID, 2), null);
  assert.deepEqual(st.getFacts(PID), []);
  assert.equal(st.getFacts(Q).length, 1);
  const again = await Store.open(s, { now: clock().now });
  assert.deepEqual(again.getProjectIndex().map(e => e.id), [Q]);
  assert.ok(again.getRev(Q, 1) !== null);
  await rejects(st.deleteProject(ids()), 'invalid', false);
});

test('deleteProject: a failed index write leaves the project whole', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s, { now: clock().now });
  await st.createProject(entry(PID), rev(1));
  await st.appendFacts(PID, [fact()]);
  const before = s.ownKeys().filter(k => k.includes(PID));
  failingOn(s, k => k === PROJ_INDEX_KEY);
  await rejects(st.deleteProject(PID), 'unavailable', true);
  assert.deepEqual(s.ownKeys().filter(k => k.includes(PID)), before);
  assert.deepEqual(st.getProjectIndex().map(e => e.id), [PID]);
  assert.ok(st.getRev(PID, 1) !== null);
  assert.equal(st.getFacts(PID).length, 1);
});

test('deleteProject: a failed delete after the index write is reported, and a second call removes what is left', async () => {
  const inner = new FakeStorage();
  const st0 = await Store.open(inner, { now: clock().now });
  await st0.createProject(entry(PID), rev(1));
  await st0.appendFacts(PID, [fact()]);
  const del = inner.delete.bind(inner);
  let fail = true;
  inner.delete = (p) => (fail && p.key === factsKey(PID, 0) ? Promise.reject(Object.assign(new Error('the disk said no'), { code: 'unavailable' })) : del(p));
  await rejects(st0.deleteProject(PID), 'unavailable', true);
  assert.deepEqual(st0.getProjectIndex(), [], 'the project is gone from the index');
  assert.deepEqual(inner.ownKeys().filter(k => k.includes(PID)), [factsKey(PID, 0)]);
  fail = false;
  await st0.deleteProject(PID);
  assert.deepEqual(inner.ownKeys().filter(k => k.includes(PID)), []);
});

// ---- a meta write that fails for good, and what a pending meta blocks ----

/** The host codes a retry does not help, with the StoreError code each becomes. */
const FOR_GOOD: Array<[string, string]> = [['too_large', 'store_full'], ['bad_params', 'invalid'], ['internal', 'failed']];

test('a meta write the host refuses for good aborts open with that error and writes no meta', async () => {
  for (const [host, code] of FOR_GOOD) {
    const s = new FakeStorage({ initial: { meta: meta1 } });
    const w = failingKey(s, META_KEY);
    w.code = host;
    await rejects(Store.open(w, { now: clock().now }), code, false);
    assert.deepEqual(s.peek(META_KEY), meta1, host);
  }
});

test('a pending schema-moving meta that then fails for good rejects the write with that error; no row lands', async () => {
  for (const [host, code] of FOR_GOOD) {
    const s = new FakeStorage({ initial: { meta: meta1 } });
    const w = failingKey(s, META_KEY);
    const st = await Store.open(w, { now: clock().now });
    w.code = host;
    const f = facility();
    const n = s.writes().length;
    await rejects(st.putFacility(f), code, false);
    assert.equal(s.writes().length, n, host);
    assert.equal(s.peek(facKey(f.id)), undefined);
  }
});

test('a pending schema-moving meta blocks a delete and a facts batch too: no host write, and both go through once meta lands', async () => {
  const f = facility();
  const d = draftOf();
  const s = new FakeStorage({ initial: { meta: meta1, [facKey(f.id)]: f, [DRAFT_KEY]: d } });
  const w = failingKey(s, META_KEY);
  const st = await Store.open(w, { now: clock().now });
  const writes = (): number => s.calls.filter(c => c.op === 'set' || c.op === 'delete').length;
  const n = writes();
  await rejects(st.deleteFacility(f.id), 'unavailable', true);
  await rejects(st.clearDraft(), 'unavailable', true);
  await rejects(st.appendFacts(PID, [fact()]), 'unavailable', true);
  assert.equal(writes(), n, 'no delete and no set reached the host');
  assert.deepEqual(st.getFacility(f.id), f);
  assert.deepEqual(st.getDraft(), d);
  assert.deepEqual(st.getFacts(PID), []);
  w.failing = false;
  assert.equal(await st.deleteFacility(f.id), true);
  await st.clearDraft();
  await st.appendFacts(PID, [fact()]);
  assert.equal(s.peek(facKey(f.id)), undefined);
  assert.equal(s.peek(DRAFT_KEY), undefined);
  assert.equal(st.getFacts(PID).length, 1);
});

// ---- market (my market) ----

const HUB_M: MyMarket = { v: 1, kind: 'hub', hub: 'amarr' };
const STATION_M: MyMarket = { v: 1, kind: 'station', stationId: 60003760, systemId: 30000142, regionId: 10000002, name: 'Jita IV - Moon 4 - Caldari Navy Assembly Plant' };
const STRUCTURE_M: MyMarket = { v: 1, kind: 'structure', structureId: 1035000007946, name: 'Perimeter - Tranquility Trading Tower', characterId: 2112625428 };
const utf8 = (s: string): number => new TextEncoder().encode(s).length;

test('market validator: each kind passes; a wrong version, kind, id or an unknown field is refused', () => {
  for (const m of [HUB_M, STATION_M, STRUCTURE_M]) {
    assert.deepEqual(validateMarket(m), [], m.kind);
    assert.deepEqual(validateStored(MARKET_KEY, m), [], `validateStored dispatches ${m.kind}`);
    assert.ok(validateMarket({ ...m, extra: 1 }).some(p => p.path === '$.extra' && /unknown/.test(p.reason)), `${m.kind}: an unknown field`);
    assert.ok(validateMarket({ ...m, v: 2 }).length > 0, `${m.kind}: version 2`);
    const { v: _v, ...noV } = m;
    assert.ok(validateMarket(noV).length > 0, `${m.kind}: no version`);
  }
  for (const hub of ['jita', 'amarr', 'dodixie', 'rens', 'hek']) assert.deepEqual(validateMarket({ v: 1, kind: 'hub', hub }), [], hub);
  const bad: unknown[] = [
    null, [], 'jita', 1, {},
    { v: 1, kind: 'hub', hub: 'perimeter' },
    { v: 1, kind: 'hub' },
    { v: 1, kind: 'region', regionId: 10000002 },
    { v: 1, kind: 'hub', hub: 'jita', name: 'Jita' }, // a hub names nothing
    { ...STATION_M, kind: 'structure' }, // the fields of one kind under another
    { ...STRUCTURE_M, kind: 'station' },
    { ...STATION_M, stationId: 0 }, { ...STATION_M, systemId: -1 }, { ...STATION_M, regionId: 1.5 }, { ...STATION_M, stationId: '60003760' },
    { ...STRUCTURE_M, structureId: 2 ** 53 }, { ...STRUCTURE_M, characterId: 0 }, { ...STRUCTURE_M, characterId: null },
    (({ name: _n, ...r }) => r)(STATION_M as { name: string }),
    (({ characterId: _c, ...r }) => r)(STRUCTURE_M as { characterId: number }),
    Object.assign(Object.create({ v: 1 }), { kind: 'hub', hub: 'jita' }), // not a plain object
  ];
  for (const b of bad) assert.ok(validateMarket(b).length > 0, JSON.stringify(b));
});

test('market validator: an ESI name is 1..MARKET_NAME_MAX visible characters with no control, bidi or invisible character', () => {
  const named = (name: unknown) => [validateMarket({ ...STATION_M, name }), validateMarket({ ...STRUCTURE_M, name })];
  const ok = ['J', 'Jita IV - Moon 4 - Caldari Navy Assembly Plant', 'x'.repeat(MARKET_NAME_MAX), '\u0416'.repeat(MARKET_NAME_BYTES_MAX / 2), '-', "O'Neil \"HQ\" \\ 1", 'Amarr VIII (Oris) \u00E9', '\u{1F680} Rocket'];
  for (const n of ok) for (const r of named(n)) assert.deepEqual(r, [], JSON.stringify(n));
  const refused = [
    '', ' ', '   ', undefined, null, 7,
    'a'.repeat(MARKET_NAME_MAX + 1),
    'Jita\u0000', 'Jita\u0007', 'Jita\n4', 'Jita\t4', 'Jita\u007F', 'Jita\u0085', // C0, C1 and DEL
    'Jita\u202E4', 'Jita\u202A', 'Jita\u2066x', 'Jita\u2069', 'Jita\u200E', 'Jita\u061C', // bidi controls and marks
    'Jita\u200B', 'Jita\u200D', 'Jita\uFEFF', 'Jita\u00AD', 'Jita\u2060', 'Jita\u{E0041}', 'Jita\u180E', 'Jita\uFFF9', 'Jita\u0600', // invisible / format
    'Jita\u2028', 'Jita\u2029', // line and paragraph separators
    'Jita\uE000', 'Jita\uD800', 'Jita\uDC00x', // private use, lone surrogates
    '\u3164', '\u115F', // Hangul fillers: default-ignorable, nothing visible
    '\u2800', // braille blank: a symbol that shows nothing
    'Jita\u0378', // an unassigned code point
  ];
  for (const n of refused) for (const r of named(n)) assert.ok(r.some(p => p.path === '$.name'), JSON.stringify(n));
  // A name that fits in characters but not in encoded bytes (four-byte emoji) is refused, so the stored entry stays small.
  const wide = '\u{1F680}'.repeat(MARKET_NAME_MAX);
  assert.ok(utf8(JSON.stringify(wide)) - 2 > MARKET_NAME_BYTES_MAX);
  for (const r of named(wide)) assert.ok(r.some(p => p.path === '$.name'), 'too many bytes');
  // The byte bound counts JSON escapes: quotes and backslashes take two bytes each once stored.
  const quotes = '"'.repeat(Math.floor(MARKET_NAME_BYTES_MAX / 2) + 1);
  assert.ok(quotes.length <= MARKET_NAME_MAX);
  for (const r of named(quotes)) assert.ok(r.some(p => p.path === '$.name'), 'escaped bytes count');
});

test('marketName: any ESI name becomes one validateMarket accepts, without loosening the validator', () => {
  const passes = (name: string): void => {
    assert.deepEqual(validateMarket({ ...STATION_M, name }), [], `station ${JSON.stringify(name)}`);
    assert.deepEqual(validateMarket({ ...STRUCTURE_M, name }), [], `structure ${JSON.stringify(name)}`);
  };
  const cases: [string, string][] = [
    ['Jita IV - Moon 4 - Caldari Navy Assembly Plant', 'Jita IV - Moon 4 - Caldari Navy Assembly Plant'], // a clean name is kept
    ['\u2764\uFE0F Home', '\u2764 Home'], // emoji presentation selector dropped
    ['\u{1F468}\u200D\u{1F680} Keepstar', '\u{1F468}\u{1F680} Keepstar'], // zero width joiner dropped
    ['  Jita\u0000 \u0007Hub\n ', 'Jita Hub'], // controls dropped, then trimmed
    ['\u202EJita\u202C \u2066Fort\u2069\u200E', 'Jita Fort'], // bidi controls and marks dropped
    ['Fort\uE000\uD800\u2028ress', 'Fortress'], // private use, lone surrogate, line separator dropped
    ['Hub\u2800\u0378', 'Hub'], // braille blank and unassigned dropped
  ];
  for (const [raw, want] of cases) {
    assert.equal(marketName(raw, 7, 'structure'), want, JSON.stringify(raw));
    passes(marketName(raw, 7, 'structure'));
  }
  // Nothing visible left: a fallback that names the id.
  for (const raw of ['', '   ', '\u200B\u200D\uFEFF', '\u3164', '\u2800\u2800', '\u0301\u0301', '\uFE0F']) {
    assert.equal(marketName(raw, 1035000007946, 'structure'), 'Structure 1035000007946', JSON.stringify(raw));
    assert.equal(marketName(raw, 60003760, 'station'), 'Station 60003760', JSON.stringify(raw));
    passes(marketName(raw, 1035000007946, 'structure'));
  }
  // Over-long: cut at MARKET_NAME_MAX code points.
  const long = marketName('x'.repeat(MARKET_NAME_MAX + 50), 1, 'station');
  assert.equal(long, 'x'.repeat(MARKET_NAME_MAX));
  passes(long);
  // Over the byte bound with four-byte emoji: cut on whole code points, never half a surrogate pair.
  const rockets = marketName('\u{1F680}'.repeat(MARKET_NAME_MAX), 1, 'structure');
  assert.equal(rockets, '\u{1F680}'.repeat(MARKET_NAME_BYTES_MAX / 4));
  assert.ok(!/[\uD800-\uDFFF]/u.test(rockets), 'no lone surrogate');
  passes(rockets);
  // A three-byte bound that falls mid-character: the character is dropped whole.
  const han = marketName('\u4E2D'.repeat(MARKET_NAME_MAX), 1, 'structure');
  assert.equal(han, '\u4E2D'.repeat(Math.floor(MARKET_NAME_BYTES_MAX / 3)));
  passes(han);
  // JSON escapes count: quotes take two bytes each.
  const quotes = marketName('"'.repeat(MARKET_NAME_MAX), 1, 'structure');
  assert.equal(quotes, '"'.repeat(MARKET_NAME_BYTES_MAX / 2));
  passes(quotes);
  // A cut that ends on a space is trimmed again; a cut that leaves nothing visible falls back.
  const spaced = marketName('a'.repeat(MARKET_NAME_MAX - 1) + ' b', 1, 'structure');
  assert.equal(spaced, 'a'.repeat(MARKET_NAME_MAX - 1));
  passes(spaced);
  assert.equal(marketName(' '.repeat(MARKET_NAME_MAX) + 'Hub', 9, 'station'), 'Hub', 'leading blanks trimmed before the cut');
  // A non-string (a bad ESI reply) falls back too.
  assert.equal(marketName(undefined as unknown as string, 5, 'station'), 'Station 5');
});

test('market: the largest valid entry stays under 300 bytes of store usage', () => {
  // Find the widest name the validator accepts: MARKET_NAME_BYTES_MAX encoded bytes, filled with three-byte characters and ASCII.
  const base = '\u4E2D'.repeat(Math.floor(MARKET_NAME_BYTES_MAX / 3));
  const widest = base + 'x'.repeat(MARKET_NAME_BYTES_MAX - utf8(base));
  const big: MyMarket[] = [
    { v: 1, kind: 'structure', structureId: Number.MAX_SAFE_INTEGER, name: widest, characterId: Number.MAX_SAFE_INTEGER },
    { v: 1, kind: 'station', stationId: Number.MAX_SAFE_INTEGER, systemId: Number.MAX_SAFE_INTEGER, regionId: Number.MAX_SAFE_INTEGER, name: widest },
  ];
  for (const m of big) {
    assert.deepEqual(validateMarket(m), [], m.kind);
    const n = entryBytes(MARKET_KEY, utf8(JSON.stringify(m)));
    assert.ok(n < 300, `${m.kind}: ${n} bytes`);
  }
});

test('market accessors: absent reads null; set, get and clear round-trip; usage counts the key; a bad value is refused', async () => {
  const s = new FakeStorage({ initial: { meta } });
  const st = await Store.open(s, { now: clock().now });
  assert.equal(st.getMarket(), null, 'absent');
  const before = st.usage().bytes;
  for (const m of [HUB_M, STATION_M, STRUCTURE_M]) {
    await st.setMarket(m);
    assert.deepEqual(st.getMarket(), m);
    assert.deepEqual(s.peek(MARKET_KEY), m, 'written under the market key');
    assert.equal(st.usage().bytes, before + entryBytes(MARKET_KEY, utf8(JSON.stringify(m))), `usage counts ${m.kind}`);
  }
  const got = st.getMarket() as Extract<MyMarket, { kind: 'structure' }>;
  got.name = 'changed';
  assert.equal((st.getMarket() as { name: string }).name, STRUCTURE_M.name, 'a copy, never the cached value');
  await rejects(st.setMarket({ ...HUB_M, extra: 1 } as never), 'invalid', false);
  await rejects(st.setMarket({ ...STATION_M, name: 'Jita\u202E' }), 'invalid', false);
  assert.deepEqual(st.getMarket(), STRUCTURE_M, 'a refused write changes nothing');
  assert.deepEqual(s.peek(MARKET_KEY), STRUCTURE_M);
  await st.clearMarket();
  assert.equal(st.getMarket(), null);
  assert.equal(s.peek(MARKET_KEY), undefined, 'the key is deleted');
  assert.equal(st.usage().bytes, before);
  await st.clearMarket(); // clearing an absent market is a no-op
  assert.equal(st.getMarket(), null);
  const again = await Store.open(s, { now: clock().now });
  assert.equal(again.getMarket(), null);
});

test('market: a stored value is read back on open, and a corrupt one is quarantined to null while settings stay', async () => {
  const settings: Settings = { hub: 'dodixie', priceBasis: 'depth' };
  const okStore = new FakeStorage({ initial: { meta, settings, [MARKET_KEY]: STATION_M } });
  assert.deepEqual((await Store.open(okStore, { now: clock().now })).getMarket(), STATION_M);
  for (const bad of [{ ...STRUCTURE_M, name: 'x\u2066y' }, { v: 2, kind: 'hub', hub: 'jita' }, { ...HUB_M, note: 1 }, 'jita']) {
    const s = new FakeStorage({ initial: { meta, settings, [MARKET_KEY]: bad } });
    const st = await Store.open(s, { now: clock().now });
    assert.equal(st.getMarket(), null, JSON.stringify(bad));
    assert.equal(s.peek(MARKET_KEY), undefined);
    assert.deepEqual(s.peek(quarantineKey(MARKET_KEY, T0)), bad, 'moved aside as it was');
    assert.deepEqual(st.getSettings(), settings, 'settings untouched');
    const seen: ResetInfo[] = [];
    st.onReset(i => seen.push(i));
    await new Promise(r => setTimeout(r, 0));
    assert.deepEqual(seen.map(i => i.keys), [[MARKET_KEY]]);
  }
});

// ---- downgrade: the released 0.1.0 store modules (test/fixtures/industry-0.1.0) ----

type Store010 = {
  getSettings(): Settings; setSettings(s: Settings): Promise<void>; usage(): { bytes: number };
  onReset(f: (i: ResetInfo) => void): void;
};
type Store010Class = { open(s: StorageNamespace, o?: { now?: () => number }): Promise<Store010> };
const STORE_010 = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test', 'fixtures', 'industry-0.1.0', 'store', 'store.js');
const load010 = async (): Promise<Store010Class> => ((await import(pathToFileURL(STORE_010).href)) as { Store: Store010Class }).Store;

test('downgrade fixture: a store the 0.1.0 code wrote opens in the new code with its settings and no quarantine', async () => {
  const Old = await load010();
  const s = new FakeStorage();
  const settings: Settings = { hub: 'rens', priceBasis: 'estimate', blacklist: [34, 35], notifications: { jobFinished: true } };
  const old = await Old.open(s, { now: clock().now });
  await old.setSettings(settings);
  const st = await Store.open(s, { now: clock().now });
  assert.deepEqual(st.getSettings(), settings);
  assert.equal(st.getMarket(), null, 'no market yet');
  assert.deepEqual(s.ownKeys().filter(k => k.startsWith('quarantine:')), []);
  let n = 0; st.onReset(() => { n++; });
  await new Promise(r => setTimeout(r, 0));
  assert.equal(n, 0, 'nothing reset');
});

test('downgrade fixture: the 0.1.0 code refuses a schema-5 store holding market (schema_newer) and changes no key', async () => {
  // Schema 2 (ind-fac) and later moved past what 0.1.0 reads, so a downgrade no longer opens the store at all; it must still write nothing.
  const Old = await load010();
  for (const m of [HUB_M, STATION_M, STRUCTURE_M]) {
    const s = new FakeStorage();
    const st = await Store.open(s, { now: clock().now });
    await st.setSettings({ hub: 'hek', priceBasis: 'depth' });
    await st.setMarket(m);
    const snap = (): string => JSON.stringify(s.ownKeys().sort().map(k => [k, s.peek(k)]));
    const before = snap();
    assert.ok(before.includes(`"${MARKET_KEY}"`), `${m.kind}: market is stored`);
    let code: unknown;
    try { await Old.open(s, { now: clock().now }); } catch (e) { code = (e as { code?: unknown }).code; }
    assert.equal(code, 'schema_newer', `${m.kind}: the 0.1.0 code refuses the store`);
    assert.equal(snap(), before, `${m.kind}: every key byte-equal`);
    // Back on the new code, market is read again.
    assert.deepEqual((await Store.open(s, { now: clock().now })).getMarket(), m, `${m.kind}: upgrade again`);
  }
});

test('a schema-1 store holding market opens at schema 5 with market byte-equal and no quarantine', async () => {
  for (const m of [HUB_M, STATION_M, STRUCTURE_M]) {
    const s = new FakeStorage({ initial: { meta: meta1, [MARKET_KEY]: m, [SETTINGS_KEY]: { hub: 'rens' } } });
    const raw = JSON.stringify(s.peek(MARKET_KEY));
    const st = await Store.open(s, { now: clock().now });
    let n = 0; st.onReset(() => { n++; });
    await new Promise(r => setTimeout(r, 0));
    assert.equal((s.peek(META_KEY) as { schema: number }).schema, 5, `${m.kind}: meta moved to 5`);
    assert.equal(JSON.stringify(s.peek(MARKET_KEY)), raw, `${m.kind}: market byte-equal`);
    assert.deepEqual(st.getMarket(), m, m.kind);
    assert.deepEqual(s.ownKeys().filter(k => k.startsWith('quarantine:')), [], m.kind);
    assert.equal(n, 0, `${m.kind}: nothing reset`);
  }
});

test('price basis storage (ind-ux P3): the stored shapes validate in the new code and the released 0.1.0 validator, and an old revision still opens', async () => {
  const old = (await import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test', 'fixtures', 'industry-0.1.0', 'store', 'validate.js')).href)) as { validateRevision(v: unknown, k?: string, n?: number): { path: string }[] };
  const buy = { v: 1, side: 'buy', hub: 'jita' };
  const market = { v: 1, side: 'market', hub: 'jita', market: { v: 1, kind: 'hub', hub: 'amarr' } };
  for (const priceBasis of [undefined, buy, market]) {
    const r = { ...rev(1), basis: BASIS, input: { ...rev(1).input, ...(priceBasis ? { priceBasis } : {}) } };
    assert.deepEqual(validateRevision(r), [], JSON.stringify(priceBasis));
    assert.deepEqual(old.validateRevision(r).map(p => p.path).filter(p => p.includes('priceBasis')), [], `0.1.0 validator: ${JSON.stringify(priceBasis)}`);
  }
});

// ---- schema 3: assume, settings.defaults, splitRule removed ----

type Store010Full = Store010 & {
  createProject(e: ProjectEntry, r: Revision): Promise<void>;
  putFacility(f: FacilityProfile): Promise<void>;
};
/** Synthetic character ids standing for Pilot A and Pilot B. */
const PILOT_A = 90000001;
const PILOT_B = 90000002;
const ASSUME = {
  longestJobS: 86_400, fromSlots: false,
  slotLimits: { [String(PILOT_A)]: { manufacturing: 10, science: 5 }, [String(PILOT_B)]: { reactions: 3 } },
  invention: { science1: 4, science2: 5, encryption: 3, fromSkills: false },
};
const DEFAULTS = {
  side: 'buy' as const,
  haul: { rateH: 120_000, feeE4: 150, maxM3E4: 3_500_000_000, minRewardH: 1_000_000 },
  slotLimits: { [String(PILOT_A)]: { manufacturing: 11 }, [String(PILOT_B)]: { science: 2, reactions: 0 } },
};
const SPLIT = { maxProductionLimit: true, thirtyDays: false, maxRuns: 10 };

test('a 0.1.0 profile opens under schema 5', async () => {
  const Old = (await load010()) as unknown as { open(s: StorageNamespace, o?: { now?: () => number }): Promise<Store010Full> };
  const s = new FakeStorage();
  const old = await Old.open(s, { now: clock().now });
  const fac = facility();
  const settings = { hub: 'rens' as const, ownPrices: { '34': '512' }, splitRule: SPLIT };
  await old.setSettings(settings as unknown as Settings);
  await old.putFacility(fac);
  await old.createProject(entry(PID, 'Home'), rev(1));
  const st = await Store.open(s, { now: clock().now });
  assert.equal((s.peek(META_KEY) as { schema: number }).schema, 5, 'migrated to 5');
  assert.deepEqual(st.getProjectIndex().map(e => [e.id, e.name, e.headRev]), [[PID, 'Home', 1]]);
  assert.deepEqual(st.getRev(PID, 1), rev(1), 'the revision reads unchanged');
  assert.deepEqual(st.getFacility(fac.id), fac);
  assert.deepEqual(st.getSettings(), { hub: 'rens', ownPrices: { '34': '512' } }, 'splitRule stripped, the rest kept');
  assert.deepEqual(s.ownKeys().filter(k => k.startsWith('quarantine:')), []);
});

test('a schema-2 profile opens under schema 5 unchanged', async () => {
  const fac = facility();
  const rows: Record<string, unknown> = {
    [SETTINGS_KEY]: { hub: 'amarr', ownPrices: { '34': '700' }, priority: [PID] }, [facKey(fac.id)]: fac, [MARKET_KEY]: HUB_M,
    [PROJ_INDEX_KEY]: [entry(PID, 'Home')], [revKey(PID, 1)]: rev(1), [DRAFT_KEY]: null,
  };
  const s = new FakeStorage({ initial: { meta: meta2, ...rows } });
  const st = await Store.open(s, { now: clock().now });
  assert.deepEqual(s.writes().map(w => [w.op, w.key]), [['set', 'meta']], 'only meta is written');
  assert.equal((s.peek(META_KEY) as { schema: number }).schema, 5);
  for (const [k, v] of Object.entries(rows)) assert.deepEqual(s.peek(k), v, k);
  assert.deepEqual(st.getRev(PID, 1), rev(1));
  assert.deepEqual(s.ownKeys().filter(k => k.startsWith('quarantine:')), []);
});

test('a revision with an unknown assume field is refused', async () => {
  assert.deepEqual(validateRevision({ ...rev(1), assume: ASSUME }), [], 'a full assume is valid');
  assert.deepEqual(validateRevision({ ...rev(1), assume: { longestJobS: 3600, fromSlots: true } }), [], 'slot limits and invention are optional');
  const bad: [string, unknown][] = [
    ['unknown field', { ...ASSUME, extra: 1 }],
    ['unknown slot field', { ...ASSUME, slotLimits: { [String(PILOT_A)]: { copying: 1 } } }],
    ['unknown invention field', { ...ASSUME, invention: { ...ASSUME.invention, decryptor: 1 } }],
    ['longest job under an hour', { ...ASSUME, longestJobS: 3599 }],
    ['longest job over 30 days', { ...ASSUME, longestJobS: 2_592_001 }],
    ['fromSlots missing', { longestJobS: 3600 }],
    ['slot limit over 500', { ...ASSUME, slotLimits: { [String(PILOT_A)]: { science: 501 } } }],
    ['slot key not a character id', { ...ASSUME, slotLimits: { pilot: { science: 1 } } }],
    ['skill level over 5', { ...ASSUME, invention: { ...ASSUME.invention, encryption: 6 } }],
    ['65 characters', { ...ASSUME, slotLimits: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [String(PILOT_A + i), {}])) }],
  ];
  for (const [why, assume] of bad) {
    assert.ok(validateRevision({ ...rev(1), assume }).some(p => p.path.startsWith('$.assume')), why);
  }
  const st = await Store.open(new FakeStorage(), { now: clock().now });
  await rejects(st.putRev({ ...rev(1), assume: { ...ASSUME, extra: 1 } } as never), 'invalid', false);
  const d: WizardDraft = { v: 1, step: 2, savedAt: AT, name: 'Home', input: {}, picks: { placeIds: [], characterIds: [], groupProfiles: {} } };
  assert.deepEqual(validateDraft({ ...d, assume: ASSUME }), [], 'a draft carries assume');
  assert.ok(validateDraft({ ...d, assume: { ...ASSUME, extra: 1 } }).length > 0, 'a draft refuses an unknown assume field');
});

test('settings with splitRule are refused since schema 3', () => {
  assert.ok(validateSettings({ splitRule: SPLIT }).some(p => p.path === '$.splitRule'));
  assert.deepEqual(validateSettings({ hub: 'jita' }), []);
});

test('settings.defaults round-trips through setSettings and a reopen', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s, { now: clock().now });
  const settings = { hub: 'jita' as const, defaults: DEFAULTS } as Settings;
  await st.setSettings(settings);
  assert.deepEqual(st.getSettings(), settings);
  const again = await Store.open(s, { now: clock().now });
  assert.deepEqual(again.getSettings(), settings);
  assert.deepEqual(s.ownKeys().filter(k => k.startsWith('quarantine:')), []);
  assert.deepEqual(validateSettings({ defaults: {} }), [], 'every defaults field is optional');
  assert.deepEqual(validateSettings({ defaults: { haul: {} } }), [], 'every haul field is optional');
});

test('settings.defaults refuses an unknown field, a fee over 10,000 and a negative haul value', async () => {
  const bad: [string, unknown][] = [
    ['unknown field', { ...DEFAULTS, extra: 1 }],
    ['unknown haul field', { ...DEFAULTS, haul: { ...DEFAULTS.haul, collateral: 1 } }],
    ['unknown slot field', { ...DEFAULTS, slotLimits: { [String(PILOT_A)]: { copying: 1 } } }],
    ['fee over 10,000', { ...DEFAULTS, haul: { ...DEFAULTS.haul, feeE4: 10_001 } }],
    ['negative rate', { ...DEFAULTS, haul: { ...DEFAULTS.haul, rateH: -1 } }],
    ['negative volume', { ...DEFAULTS, haul: { ...DEFAULTS.haul, maxM3E4: -1 } }],
    ['negative reward', { ...DEFAULTS, haul: { ...DEFAULTS.haul, minRewardH: -1 } }],
    ['fractional rate', { ...DEFAULTS, haul: { ...DEFAULTS.haul, rateH: 1.5 } }],
    ['side market', { ...DEFAULTS, side: 'market' }],
  ];
  for (const [why, defaults] of bad) {
    assert.ok(validateSettings({ defaults }).some(p => p.path.startsWith('$.defaults')), why);
  }
  const st = await Store.open(new FakeStorage(), { now: clock().now });
  await rejects(st.setSettings({ defaults: { ...DEFAULTS, haul: { feeE4: 10_001 } } } as Settings), 'invalid', false);
});

test('a schema-2 settings value with splitRule opens under schema 5 with splitRule stripped', async () => {
  const rest = { hub: 'hek', ownPrices: { '34': '512', '35': '1024' }, blacklist: [36], assist: true };
  const s = new FakeStorage({ initial: { meta: meta2, [SETTINGS_KEY]: { ...rest, splitRule: SPLIT } } });
  const st = await Store.open(s, { now: clock().now });
  assert.deepEqual(s.peek(SETTINGS_KEY), rest, 'stored without splitRule');
  assert.deepEqual(validateSettings(s.peek(SETTINGS_KEY)), []);
  assert.deepEqual(st.getSettings(), rest);
  assert.deepEqual(s.ownKeys().filter(k => k.startsWith('quarantine:')), [], 'nothing quarantined');
  assert.equal((s.peek(META_KEY) as { schema: number }).schema, 5);
  const n = s.writes().length;
  await Store.open(s, { now: clock().now });
  assert.equal(s.writes().length, n, 'a second open writes nothing');
});

test('MIGRATIONS[2] is idempotent', () => {
  const first = MIGRATIONS[2](new Map<string, unknown>([[SETTINGS_KEY, { hub: 'jita', splitRule: SPLIT }]]));
  assert.deepEqual([...first], [[SETTINGS_KEY, { hub: 'jita' }]]);
  assert.deepEqual([...MIGRATIONS[2](first)], [], 'its own output changes nothing');
  assert.deepEqual([...MIGRATIONS[2](new Map())], [], 'no settings: nothing');
  assert.deepEqual([...MIGRATIONS[2](new Map<string, unknown>([[SETTINGS_KEY, 'junk']]))], [], 'a non-object is left to the validator');
});

// ---- schema 4: assume.spread ----

/** A pool of two pilots, and one job the user put on a pilot by hand. */
const SPREAD = { pilots: [PILOT_A, PILOT_B], own: ['57455:11:3'] };

test('assume.spread is optional, checked field by field, and a draft carries it', () => {
  const at = (spread: unknown): string[] => validateRevision({ ...rev(1), assume: { ...ASSUME, spread } } as never).map(p => p.path);
  assert.deepEqual(at(SPREAD), []);
  assert.deepEqual(at({ pilots: [PILOT_A], own: [] }), [], 'no job of the user');
  for (const [why, bad] of [
    ['no pool', { own: [] }], ['no own list', { pilots: [PILOT_A] }], ['unknown field', { ...SPREAD, extra: 1 }], ['not an object', []],
    ['pilot not an id', { ...SPREAD, pilots: ['a'] }], ['pilot 0', { ...SPREAD, pilots: [0] }],
    ['own is a node', { ...SPREAD, own: ['57455:11'] }], ['own is a stage', { ...SPREAD, own: ['reactions'] }], ['own is a number', { ...SPREAD, own: [3] }],
    ['too many pilots', { ...SPREAD, pilots: Array.from({ length: 1001 }, (_, i) => PILOT_A + i) }],
    ['too many jobs', { ...SPREAD, own: Array.from({ length: 10_001 }, (_, i) => `57455:11:${i + 1}`) }],
  ] as [string, unknown][]) {
    const got = at(bad);
    assert.ok(got.length > 0 && got.every(p => p.startsWith('$.assume.spread')), `${why}: ${got.join(' ')}`);
  }
  const d: WizardDraft = { v: 1, step: 2, savedAt: AT, name: 'Home', input: {}, picks: { placeIds: [], characterIds: [], groupProfiles: {} } };
  assert.deepEqual(validateDraft({ ...d, assume: { ...ASSUME, spread: SPREAD } }), []);
});

test('a schema-3 profile opens under schema 5 with every row unchanged, job pins included', async () => {
  const pinned = { ...rev(1), assume: ASSUME, input: { ...rev(1).input, assistPins: [{ target: '57455:11:3', characterId: PILOT_A }] } };
  const rows: Record<string, unknown> = {
    [SETTINGS_KEY]: { hub: 'amarr' }, [PROJ_INDEX_KEY]: [entry(PID, 'Home')], [revKey(PID, 1)]: pinned, [DRAFT_KEY]: null,
  };
  const s = new FakeStorage({ initial: { meta: { ...meta, schema: 3 }, ...rows } });
  const st = await Store.open(s, { now: clock().now });
  assert.deepEqual(s.writes().map(w => [w.op, w.key]), [['set', 'meta']], 'only meta is written');
  assert.equal((s.peek(META_KEY) as { schema: number }).schema, 5);
  for (const [k, v] of Object.entries(rows)) assert.deepEqual(s.peek(k), v, k);
  assert.deepEqual(st.getRev(PID, 1), pinned);
});

test('downgrade: a schema-3 build refuses a store that holds assume.spread and changes no key', async () => {
  const s = new FakeStorage();
  const st = await Store.open(s, { now: clock().now });
  await st.createProject(entry(PID, 'Home'), { ...rev(1), assume: { ...ASSUME, spread: SPREAD } } as never);
  const snap = (): string => JSON.stringify(s.ownKeys().sort().map(k => [k, s.peek(k)]));
  const before = snap();
  await rejects(Store.open(s, { now: clock().now, migrations: { version: 3, steps: MIGRATIONS } }), 'schema_newer', false);
  assert.equal(snap(), before);
});
