// The one accept rule of every Assets service. A caller is answered only when the host attests it as
// built in or first party (`ctx.builtIn === true || ctx.firstParty === true`) AND its id is on ALLOWED_CONSUMERS. A sideloaded or developer-folder copy of
// Industry carries the same id with `firstParty: false` and is refused; a pre-1.32 host sends no `firstParty` key, which counts as false.
// The table SERVICES is data-driven: later rows are `assets.stock` and `assets.industry` (one more with corporation rows asked for and
// `shareCorp` on: PV-corp), and every `PV` test runs against each row unchanged.
// Every world here leaves `allowed` out, so the module's own ALLOWED_CONSUMERS decides (no test list).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ServiceContext } from '../src/ports.js';
import { ALLOWED_CONSUMERS, INDUSTRY_ID, acceptsCaller } from '../src/service/accept.js';
import { OWNED_MESSAGES } from '../src/service/owned.js';
import { STOCK_MESSAGES } from '../src/service/stock.js';
import { INDUSTRY_MESSAGES } from '../src/service/industry.js';
import type { ServiceCtx } from './fakes/services.js';
import type { FakeDb } from './fakes/db.js';
import { CHAR_A, CHAR_B, HOUR } from './fixtures/worth.js';
import { INDUSTRY, NOW, call as ownedCall, ctxOf, refused, world as ownedWorld, type Method as OwnedMethod } from './helpers/owned.js';
import { seedStock, stockCall, stockWorld, type StockMethod } from './helpers/stock.js';
import { industryCall, industryWorld, seedJobs, type IndustryMethod } from './helpers/industry.js';

/** A first-party plugin that is not on the list. */
const OTHER = 'dev.evecyno.testconsumer';
const IDS = [CHAR_A, CHAR_B];

interface SvcWorld {
  logs: string[];
  db: { query: (p: never) => Promise<unknown>; down: boolean };
  settings: { get(): Promise<Record<string, unknown>>; set(k: string, v: unknown): void };
}
interface ServiceRow {
  iface: string;
  /** The test title's name of the row (default `iface`); the corp rows of an interface need their own. */
  label?: string;
  /** The sharing setting of the service (step 1). */
  switchKey: string;
  /** Every method with params that pass step 4. */
  methods: readonly (readonly [string, unknown])[];
  /** Every fixed refusal text of the service. */
  messages: Readonly<Record<string, string>>;
  /** Step 2b: an accepted consumer with the sharing switch off. */
  sharingOff: string;
  /** Step 2a: the accept rule refuses, whatever the switch or the store says (Industry matches this text, plugins/industry/src/assets/client.ts). */
  notOfficial: string;
  world(settings?: Record<string, unknown>): Promise<SvcWorld>;
  call(w: SvcWorld, method: string, params: unknown, consumer: string, ctx: ServiceCtx): Promise<unknown>;
}

const PV_CORP = 98_000_001;
/**
 * A corporation of A with a sound snapshot of every corp kind these services read, so an accepted PV-corp call reads corporation rows too: A's `roles`
 * row is ok, each snapshot is half an hour old on the worlds' clock (NOW), the worlds grant every corporation scope (their default permissions), and the
 * corporation holds 1000 tritanium in Jita and one active job.
 */
function withCorp<W extends { db: FakeDb }>(w: W): W {
  w.db.raw.prepare('INSERT INTO corp_link (owner_char_id, corporation_id, is_reader) VALUES (?, ?, 1)').run(CHAR_A, PV_CORP);
  w.db.raw.prepare(`INSERT OR REPLACE INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at, last_ok_at, fails) VALUES (?, 'roles', ?, 'ok', 0, ?, 0)`)
    .run(CHAR_A, CHAR_A, NOW - HOUR / 2);
  for (const kind of ['corp_assets', 'corp_blueprints', 'corp_jobs']) {
    w.db.raw.prepare(`INSERT INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at, last_ok_at, fails) VALUES (?, ?, ?, 'ok', 0, ?, 0)`)
      .run(CHAR_A, kind, PV_CORP, NOW - HOUR / 2);
  }
  seedStock(w.db, CHAR_A, [{ item: 1_600_000_000_201, type: 34, qty: 1000, root: 60003760, flag: 'CorpSAG1', holderKind: 'corp', holderId: PV_CORP }]);
  seedJobs(w.db, CHAR_A, [{ job: 9, activity: 1, status: 'active', holderId: PV_CORP }]);
  return w;
}

const SERVICES: readonly ServiceRow[] = [
  {
    iface: 'assets.owned',
    switchKey: 'shareOwned',
    methods: [['status', {}], ['owned', { typeIds: [34] }], ['worth', {}]],
    messages: OWNED_MESSAGES,
    sharingOff: OWNED_MESSAGES.sharingOff,
    notOfficial: OWNED_MESSAGES.notOfficial,
    world: async (settings) => (await ownedWorld({ allowed: null, ...(settings ? { settings } : {}) })) as unknown as SvcWorld,
    call: (w, method, params, consumer, ctx) => ownedCall(w as never, method as OwnedMethod, params, { consumer, ctx }),
  },
  {
    iface: 'assets.stock',
    switchKey: 'shareStock',
    methods: [['stockAt', { typeIds: [34] }], ['places', {}]],
    messages: STOCK_MESSAGES,
    sharingOff: STOCK_MESSAGES.sharingOff,
    notOfficial: STOCK_MESSAGES.notOfficial,
    world: async (settings) => (await stockWorld({ allowed: null, ...(settings ? { settings: { shareStock: true, ...settings } } : {}) })) as unknown as SvcWorld,
    call: (w, method, params, consumer, ctx) => stockCall(w as never, method as StockMethod, params, { consumer, ctx }),
  },
  {
    iface: 'assets.industry',
    switchKey: 'shareIndustry',
    methods: [['blueprints', {}], ['jobs', {}]],
    messages: INDUSTRY_MESSAGES,
    sharingOff: INDUSTRY_MESSAGES.sharingOff,
    notOfficial: INDUSTRY_MESSAGES.notOfficial,
    world: async (settings) => (await industryWorld({ allowed: null, ...(settings ? { settings: { shareIndustry: true, ...settings } } : {}) })) as unknown as SvcWorld,
    call: (w, method, params, consumer, ctx) => industryCall(w as never, method as IndustryMethod, params, { consumer, ctx }),
  },
  // PV-corp: the same rule with corporation rows asked for and corp sharing on. `shareCorp` never lets a refused caller in.
  {
    iface: 'assets.stock',
    label: 'assets.stock (corp)',
    switchKey: 'shareStock',
    methods: [['stockAt', { typeIds: [34], holders: ['char', 'corp'] }], ['places', { holders: ['char', 'corp'] }]],
    messages: STOCK_MESSAGES,
    sharingOff: STOCK_MESSAGES.sharingOff,
    notOfficial: STOCK_MESSAGES.notOfficial,
    world: async (settings) => withCorp(await stockWorld({ allowed: null, settings: { shareStock: true, shareCorp: true, ...settings } })) as unknown as SvcWorld,
    call: (w, method, params, consumer, ctx) => stockCall(w as never, method as StockMethod, params, { consumer, ctx }),
  },
  {
    iface: 'assets.industry',
    label: 'assets.industry (corp)',
    switchKey: 'shareIndustry',
    methods: [['blueprints', { holders: ['char', 'corp'] }], ['jobs', { holders: ['char', 'corp'] }]],
    messages: INDUSTRY_MESSAGES,
    sharingOff: INDUSTRY_MESSAGES.sharingOff,
    notOfficial: INDUSTRY_MESSAGES.notOfficial,
    world: async (settings) => withCorp(await industryWorld({ allowed: null, settings: { shareIndustry: true, shareCorp: true, ...settings } })) as unknown as SvcWorld,
    call: (w, method, params, consumer, ctx) => industryCall(w as never, method as IndustryMethod, params, { consumer, ctx }),
  },
];

test('PV-corp live: an accepted corp call of the PV fixture answers corp shared with corporation rows, so the PV (corp) rows test the corporation path', async () => {
  const s = await withCorp(await stockWorld({ allowed: null, settings: { shareStock: true, shareCorp: true } }));
  const a = await stockCall(s, 'stockAt', { typeIds: [34], holders: ['char', 'corp'] }, { consumer: INDUSTRY, ctx: ctxOf(IDS, false, true) });
  assert.deepEqual([a.corp, a.rows.some((r: any) => r.holder === 'corp')], ['shared', true], 'assets.stock (corp)');
  const i = await withCorp(await industryWorld({ allowed: null, settings: { shareIndustry: true, shareCorp: true } }));
  const j = await industryCall(i, 'jobs', { holders: ['char', 'corp'] }, { consumer: INDUSTRY, ctx: ctxOf(IDS, false, true) });
  assert.deepEqual([j.corp, j.rows.some((r: any) => r.holder === 'corp')], ['shared', true], 'assets.industry (corp)');
});

/** Counts the settings reads of `w` from now on (step 2b reads the switch; a refused or unattested call must read none). */
function countSettings(w: SvcWorld): () => number {
  let n = 0;
  const orig = w.settings.get.bind(w.settings);
  w.settings.get = () => { n += 1; return orig(); };
  return () => n;
}

/** Counts the store reads of `w` from now on. */
function countReads(w: SvcWorld): () => number {
  let n = 0;
  const orig = w.db.query.bind(w.db);
  w.db.query = ((p: never) => { n += 1; return orig(p); }) as SvcWorld['db']['query'];
  return () => n;
}

test('the list and the rule: ALLOWED_CONSUMERS is frozen and holds Industry only; acceptsCaller needs a flag AND the list', () => {
  assert.equal(INDUSTRY_ID, 'dev.evecyno.industry');
  assert.equal(INDUSTRY, INDUSTRY_ID);
  assert.deepEqual([...ALLOWED_CONSUMERS], [INDUSTRY_ID]);
  assert.ok(Object.isFrozen(ALLOWED_CONSUMERS));
  const ctx = (builtIn: boolean, firstParty?: boolean): ServiceContext => ({ characterIds: [], builtIn, egress: [], ...(firstParty === undefined ? {} : { firstParty }) });
  assert.equal(acceptsCaller(ctx(false, true), INDUSTRY_ID), true);
  assert.equal(acceptsCaller(ctx(true, false), INDUSTRY_ID), true);
  assert.equal(acceptsCaller(ctx(true, true), INDUSTRY_ID), true);
  assert.equal(acceptsCaller(ctx(false, false), INDUSTRY_ID), false);
  assert.equal(acceptsCaller(ctx(false), INDUSTRY_ID), false);
  assert.equal(acceptsCaller(ctx(true, true), OTHER), false);
  assert.equal(acceptsCaller(ctx(true, true), OTHER, [OTHER]), true, 'a given list replaces the default');
  assert.equal(acceptsCaller(ctx(true, true), INDUSTRY_ID, []), false, 'an empty list refuses everyone');
  // Only `true` counts: a truthy non-boolean from a broken host is not an attestation.
  assert.equal(acceptsCaller({ characterIds: [], builtIn: 1 as unknown as boolean, firstParty: 'yes' as unknown as boolean, egress: [] }, INDUSTRY_ID), false);
});

// The host attests `egress`, the paths by which the consumer could send data out of the app, read from its declared
// manifest (API 1.33). Assets answers a consumer only when every path is one reviewed for it: Industry may `provide` a service (its only way out is the
// closed `evecyno.industry` result for AI Chat); any other path (network, ai, account, services) is a version nobody reviewed and is refused. A missing or
// malformed `egress` (a host older than 1.33, or a broken one) counts as unknown and is refused with the same text.
const egressCtx = (egress: unknown, omit = false): ServiceContext =>
  ({ characterIds: [], builtIn: true, firstParty: true, ...(omit ? {} : { egress }) }) as unknown as ServiceContext;

test('EG-rule: REVIEWED_EGRESS is frozen and gives Industry `provides` only', async () => {
  const { REVIEWED_EGRESS } = await import('../src/service/accept.js') as unknown as { REVIEWED_EGRESS: Readonly<Record<string, readonly string[]>> };
  assert.ok(REVIEWED_EGRESS !== undefined, 'service/accept.ts exports REVIEWED_EGRESS');
  assert.deepEqual(Object.keys(REVIEWED_EGRESS), [INDUSTRY_ID]);
  assert.deepEqual([...REVIEWED_EGRESS[INDUSTRY_ID]!], ['provides']);
  assert.ok(Object.isFrozen(REVIEWED_EGRESS) && Object.isFrozen(REVIEWED_EGRESS[INDUSTRY_ID]));
});

test('EG-unit: acceptsCaller accepts Industry with egress [] or [provides] and refuses any other path, a missing or a non-array egress', () => {
  assert.equal(acceptsCaller(egressCtx([]), INDUSTRY_ID), true, 'no path');
  assert.equal(acceptsCaller(egressCtx(['provides']), INDUSTRY_ID), true, 'Industry-shaped');
  for (const bad of [['network'], ['ai'], ['account'], ['services'], ['provides', 'network'], ['provides', 'ai'], ['network', 'ai'], ['provides', 'provides', 'chat']]) {
    assert.equal(acceptsCaller(egressCtx(bad), INDUSTRY_ID), false, JSON.stringify(bad));
  }
  assert.equal(acceptsCaller(egressCtx(undefined, true), INDUSTRY_ID), false, 'no egress key (pre-1.33 host)');
  for (const bad of [undefined, null, 'provides', 1, true, {}, { 0: 'provides', length: 1 }, [1], [null], [['provides']]]) {
    assert.equal(acceptsCaller(egressCtx(bad), INDUSTRY_ID), false, `egress ${JSON.stringify(bad) ?? 'undefined'}`);
  }
  // A consumer with no reviewed paths (a test list) is answered only with no path at all.
  assert.equal(acceptsCaller(egressCtx([]), OTHER, [OTHER]), true);
  assert.equal(acceptsCaller(egressCtx(['provides']), OTHER, [OTHER]), false, 'provides is reviewed for Industry only');
  // A reviewed path never stands in for the flags or the list.
  assert.equal(acceptsCaller({ characterIds: [], builtIn: false, firstParty: false, egress: ['provides'] } as ServiceContext, INDUSTRY_ID), false);
  assert.equal(acceptsCaller(egressCtx(['provides']), OTHER), false);
  // Inherited keys never count: `toString` or `__proto__` as a consumer id has no reviewed paths.
  assert.equal(acceptsCaller(egressCtx(['provides']), 'toString', ['toString']), false);
  assert.equal(acceptsCaller(egressCtx(['provides']), '__proto__', ['__proto__']), false);
});

for (const svc of SERVICES) {
  test(`PV1 ${svc.label ?? svc.iface}: Industry with builtIn false and firstParty true is answered on every method`, async () => {
    const w = await svc.world();
    const reads = countReads(w);
    const settingsReads = countSettings(w);
    for (const [m, p] of svc.methods) await svc.call(w, m, p, INDUSTRY, ctxOf(IDS, false, true));
    assert.ok(reads() > 0, 'an accepted call reads the store (the control of PV2)');
    assert.ok(settingsReads() >= svc.methods.length, 'an accepted call reads the switch (the control of the settings counter)');
    assert.deepEqual(w.logs, svc.methods.map(([m]) => `${svc.iface}.${m} ok`));
  });

  test(`PV2 ${svc.label ?? svc.iface}: a sideloaded Industry (same id, builtIn false, firstParty false) is unavailable on every method, logged, and reads nothing`, async () => {
    const w = await svc.world();
    const reads = countReads(w);
    const settingsReads = countSettings(w);
    for (const [m, p] of svc.methods) await refused(svc.call(w, m, p, INDUSTRY, ctxOf(IDS, false, false)), 'unavailable', svc.notOfficial);
    assert.equal(reads(), 0, 'no store read before the accept rule');
    assert.equal(settingsReads(), 0, 'no setting read before the accept rule');
    assert.deepEqual(w.logs, svc.methods.map(([m]) => `${svc.iface}.${m} unavailable`));
  });

  test(`PV3 ${svc.label ?? svc.iface}: a first-party plugin not on the list is unavailable`, async () => {
    const w = await svc.world();
    const reads = countReads(w);
    const settingsReads = countSettings(w);
    for (const [m, p] of svc.methods) await refused(svc.call(w, m, p, OTHER, ctxOf(IDS, false, true)), 'unavailable', svc.notOfficial);
    assert.equal(settingsReads(), 0, 'no setting read before the accept rule');
    assert.equal(reads(), 0, 'no store read before the accept rule');
  });

  test(`PV4 ${svc.label ?? svc.iface}: a built-in plugin not on the list is unavailable (built in alone is not enough)`, async () => {
    const w = await svc.world();
    const reads = countReads(w);
    const settingsReads = countSettings(w);
    for (const [m, p] of svc.methods) await refused(svc.call(w, m, p, OTHER, ctxOf(IDS, true, false)), 'unavailable', svc.notOfficial);
    assert.equal(settingsReads(), 0, 'no setting read before the accept rule');
    assert.equal(reads(), 0, 'no store read before the accept rule');
  });

  test(`PV5 ${svc.label ?? svc.iface}: Industry with builtIn true and firstParty false is answered (either flag, D1)`, async () => {
    const w = await svc.world();
    for (const [m, p] of svc.methods) await svc.call(w, m, p, INDUSTRY, ctxOf(IDS, true, false));
    assert.deepEqual(w.logs, svc.methods.map(([m]) => `${svc.iface}.${m} ok`));
  });

  test(`PV6 ${svc.label ?? svc.iface}: a ctx with no firstParty key (a pre-1.32 host) and builtIn false is unavailable (D2)`, async () => {
    const w = await svc.world();
    const reads = countReads(w);
    const settingsReads = countSettings(w);
    const old: ServiceCtx = { characterIds: [...IDS], builtIn: false };
    assert.equal('firstParty' in old, false);
    for (const [m, p] of svc.methods) await refused(svc.call(w, m, p, INDUSTRY, old), 'unavailable', svc.notOfficial);
    assert.equal(settingsReads(), 0, 'no setting read before the accept rule');
    assert.equal(reads(), 0, 'no store read before the accept rule');
  });

  test(`PV7 ${svc.label ?? svc.iface}: with the sharing switch off a refused consumer still gets its own text and an accepted Industry gets the sharing text; the switch is read on every call`, async () => {
    const w = await svc.world({ [svc.switchKey]: false });
    for (const [m, p] of svc.methods) {
      await refused(svc.call(w, m, p, OTHER, ctxOf(IDS, false, false)), 'unavailable', svc.notOfficial);
      await refused(svc.call(w, m, p, INDUSTRY, ctxOf(IDS, false, true)), 'unavailable', svc.sharingOff);
    }
    w.settings.set(svc.switchKey, true);
    const [m, p] = svc.methods[0]!;
    await svc.call(w, m, p, INDUSTRY, ctxOf(IDS, false, true));
  });

  test(`SV-order-same-text ${svc.label ?? svc.iface}: a refused consumer gets the same {code, message} with the switch on and off`, async () => {
    const answerOf = async (p: Promise<unknown>): Promise<{ code: string; message: string }> => {
      try { await p; } catch (e) { const err = e as { code?: unknown; message?: unknown }; return { code: String(err.code), message: String(err.message) }; }
      return assert.fail('the call was answered');
    };
    // The wire string Industry matches byte for byte (plugins/industry/src/assets/client.ts); never reworded in one step.
    const expected = { code: 'unavailable', message: 'Assets answers built-in plugins only' };
    const switchOff = { code: 'unavailable', message: 'sharing is off in Assets' };
    assert.equal(svc.notOfficial, expected.message);
    // The switch true, false, absent (no key at all) and a non-boolean; then the store down.
    const worlds: (readonly [string, SvcWorld])[] = [
      ['switch true', await svc.world({ [svc.switchKey]: true })],
      ['switch false', await svc.world({ [svc.switchKey]: false })],
      ['switch absent', await svc.world({ [svc.switchKey]: false })],
      ["switch 'yes'", await svc.world({ [svc.switchKey]: 'yes' })],
      ['store down', await svc.world()],
    ];
    const absent = worlds[2]![1];
    const getWithKey = absent.settings.get.bind(absent.settings);
    absent.settings.get = async () => { const v = await getWithKey(); delete v[svc.switchKey]; return v; };
    worlds[4]![1].db.down = true;
    const refusedKinds = [['not on the allowlist', OTHER, ctxOf(IDS, false, true)], ['neither built in nor first party', INDUSTRY, ctxOf(IDS, false, false)]] as const;
    let refusedAnswer: { code: string; message: string } | undefined;
    for (const [state, w] of worlds) {
      const reads = countReads(w);
      const settingsReads = countSettings(w);
      for (const [m, p] of svc.methods) {
        for (const [label, consumer, ctx] of refusedKinds) {
          const got = await answerOf(svc.call(w, m, p, consumer, ctx));
          refusedAnswer ??= got;
          assert.deepEqual(got, expected, `${m}: ${label}, ${state}`);
        }
      }
      assert.equal(settingsReads(), 0, `${state}: a refused call reads no setting`);
      assert.equal(reads(), 0, `${state}: a refused call reads no store`);
    }
    // The accepted consumer: switch off is the sharing text (and reads the switch), the store down is the store's text.
    const [off, down] = [worlds[1]![1], worlds[4]![1]];
    const offReads = countSettings(off);
    let acceptedOffAnswer: { code: string; message: string } | undefined;
    for (const [m, p] of svc.methods) {
      acceptedOffAnswer = await answerOf(svc.call(off, m, p, INDUSTRY, ctxOf(IDS, false, true)));
      assert.deepEqual(acceptedOffAnswer, switchOff, `${m}: accepted, switch off`);
      assert.deepEqual(await answerOf(svc.call(down, m, p, INDUSTRY, ctxOf(IDS, false, true))), { code: 'unavailable', message: 'Assets cannot open its data' }, `${m}: accepted, store down`);
    }
    assert.ok(offReads() >= svc.methods.length, 'an accepted call reads the switch (the control)');
    assert.ok(refusedAnswer !== undefined && acceptedOffAnswer !== undefined, 'both answers were obtained');
    assert.notDeepEqual(refusedAnswer, acceptedOffAnswer, 'Industry tells a refused install from a switch that is off by the text');
  });

  test(`SV-order-unattested ${svc.label ?? svc.iface}: no ctx with the switch off is bad_params "the host did not attest the caller" (attestation before any switch)`, async () => {
    const off = await svc.world({ [svc.switchKey]: false });
    const reads = countReads(off);
    const settingsReads = countSettings(off);
    for (const [m, p] of svc.methods) {
      await refused(svc.call(off, m, p, INDUSTRY, null as unknown as ServiceCtx), 'bad_params', 'the host did not attest the caller');
      await refused(svc.call(off, m, p, OTHER, null as unknown as ServiceCtx), 'bad_params', 'the host did not attest the caller');
    }
    assert.equal(settingsReads(), 0, 'an unattested call reads no setting');
    assert.equal(reads(), 0, 'an unattested call reads no store');
  });

  test(`EG-accept ${svc.label ?? svc.iface}: Industry attested with egress [provides] (its M9 shape) is answered on every method`, async () => {
    const w = await svc.world();
    for (const [m, p] of svc.methods) await svc.call(w, m, p, INDUSTRY, ctxOf(IDS, false, true, ['provides']));
    assert.deepEqual(w.logs, svc.methods.map(([m]) => `${svc.iface}.${m} ok`));
  });

  test(`EG-refuse ${svc.label ?? svc.iface}: Industry with an unreviewed path, no egress or a non-array egress gets the R18 text and reads nothing`, async () => {
    const w = await svc.world();
    const reads = countReads(w);
    const settingsReads = countSettings(w);
    const ctxs: ServiceCtx[] = [
      ctxOf(IDS, false, true, ['provides', 'network']),
      ctxOf(IDS, true, true, ['ai']),
      ctxOf(IDS, false, true, ['network', 'ai']),
      { characterIds: [...IDS], builtIn: true, firstParty: true },
      { characterIds: [...IDS], builtIn: true, firstParty: true, egress: 'provides' },
      { characterIds: [...IDS], builtIn: true, firstParty: true, egress: null },
    ];
    for (const [m, p] of svc.methods) for (const c of ctxs) await refused(svc.call(w, m, p, INDUSTRY, c), 'unavailable', 'Assets answers built-in plugins only');
    assert.equal(settingsReads(), 0, 'no setting read before the accept rule');
    assert.equal(reads(), 0, 'no store read before the accept rule');
  });

  test(`PV8 ${svc.label ?? svc.iface}: no refusal message holds a digit`, () => {
    const texts = Object.values(svc.messages);
    assert.ok(texts.length > 0);
    for (const t of texts) assert.doesNotMatch(t, /\d/, t);
    assert.ok(texts.includes(svc.sharingOff));
    assert.ok(texts.includes(svc.notOfficial));
  });
}
