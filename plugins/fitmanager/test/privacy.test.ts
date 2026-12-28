// Privacy and negative tests. Was red until src/adapters/esi.ts, dataapi.ts and the stand-in store existed.
// Uses the recorders of test/fakes.ts as written there: fakeDataApi(rec), fakeEsi(rec), fakeCharacters(CHARS, rec), recorder() with rec.of(ns, method),
// and the adapter APIs pinned by esiadapter.test.ts (createEsiAdapter, readAll) and dataapiadapter.test.ts (createDataApiAdapter, search, fetchCopy, recheck).
// Names assumed from fakes.ts: fakeDataApi, fakeEsi, recorder (also fakeCharacters, fakeSettings, fakeVisibility, stubEngine, esiOk, fixture, CHARS).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createDataApiAdapter } from '../src/adapters/dataapi.js';
import { createEsiAdapter } from '../src/adapters/esi.js';
import type { LibraryStore } from '../src/store/types.js';
import { manualClock } from './clock.js';
import { CHARS, esiOk, fakeCharacters, fakeDataApi, fakeEsi, fakeSettings, fakeVisibility, fixture, recorder, stubEngine } from './fakes.js';
import { backends, probe } from './harness.js';
import { FIT_A, FIT_B, esiFitting, fmRig, seedLocal, row as treeRow, communityCopy } from './rig.js';
import { daOk } from './fakes.js';
import { t } from '../src/logic/strings.js';
import { collectionEntry, communityEntry, leaksCharacter, localEntry } from './storefixtures.js';
import { FIT, result, runnerOver, solved } from './batchrig.js';

const three = fixture('esi/fittings-3.json');
const chars = CHARS.map((c) => ({ id: c.id, name: c.name }));

/** Console spy: every argument of every console method, as text. */
function spyConsole(): { lines: string[]; restore(): void } {
  const lines: string[] = []; const saved: Record<string, unknown> = {};
  for (const m of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) {
    saved[m] = console[m];
    (console as unknown as Record<string, unknown>)[m] = (...a: unknown[]) => { lines.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x, (_k, v) => (v instanceof Error ? { name: v.name, message: v.message } : v)))).join(' ')); };
  }
  return { lines, restore: () => { for (const m of Object.keys(saved)) (console as unknown as Record<string, unknown>)[m] = saved[m]; } };
}

/** Everything the user can do that talks to a server or a store, once, with three granted characters. */
async function scenario(store: LibraryStore) {
  const clock = manualClock(); const rec = recorder();
  const esi = fakeEsi(rec); const characters = fakeCharacters(CHARS, rec); const dataapi = fakeDataApi(rec);
  const settings = fakeSettings({ communitySearch: true, autoRefreshEsi: 0 }, rec); const engine = stubEngine(rec);
  const esiAdapter = createEsiAdapter({ esi, characters, engine, store, settings, visibility: fakeVisibility('visible'), clock, formatTime: (ms: number) => `T${ms}` } as any);
  const da = createDataApiAdapter({ dataapi, settings, clock, online: () => true } as any);
  esi.scriptAll(esiOk(three.body, { lastModified: three.lastModified }));
  await esiAdapter.readAll('expand');
  await da.search({ words: ['gila'] });
  await da.search({ words: [], ship: 'Gila', tag: 'pve', source: 'workbench' });
  await da.search({ words: [], fits: CHARS[0]!.name } as any);                    // "Fits <character>": applied locally after the results arrive
  await da.search({ words: ['gila'], owner: CHARS[1]!.name } as any);
  await da.fetchCopy('fx-gila-001');
  await da.recheck('fx-gila-001', 'Fixture Workbench');
  await store.put([communityEntry('fx-gila-001'), localEntry(), collectionEntry('c1', 1)]);
  await esiAdapter.readAll('refresh');
  return { rec, esi, dataapi };
}

/** texts of the synthetic fits: nothing of this may reach the console */
const fitTexts = (): string[] => {
  const texts: string[] = [];
  for (const f of three.body as Array<{ name: string; description: string }>) { texts.push(f.name); if (f.description) texts.push(f.description); }
  const get = fixture('dataapi/get_fits.ok.json').result.data.fits[0] as { name: string; eft: string };
  texts.push(get.name, 'Fixture Module High', 'Fixture Drone x5');
  return texts.filter((x) => x.length >= 6);
};

for (const [name, make] of backends) {
  describe(`privacy: ${name}`, () => {
    test('no dataapi call carries a character id or name, whatever the user typed into the local filters', async () => {
      const { rec } = await scenario(await make());
      const calls = rec.of('dataapi', 'call');
      assert.ok(calls.length >= 4, 'the scenario must have called the data API');
      for (const c of calls) {
        const a = c.args as { tool: string; arguments: Record<string, unknown> };
        assert.ok(['list_fits', 'get_fits'].includes(a.tool), `unexpected tool ${a.tool}`);
        assert.deepEqual(leaksCharacter(a.arguments, chars), [], `${a.tool} arguments`);
        assert.deepEqual(leaksCharacter(a.tool, chars), []);
      }
    });

    test('the only ESI path ever requested is /characters/{id}/fittings: no /skills, no /implants, no query, no lookup', async () => {
      const { rec } = await scenario(await make());
      const calls = rec.of('esi', 'get'); assert.ok(calls.length >= CHARS.length * 2);
      for (const c of calls) {
        const p = c.args as { characterId: number; path: string; query?: unknown };
        assert.match(p.path, /^\/characters\/\d+\/fittings$/);
        assert.ok(!/skills|implants/i.test(p.path)); assert.equal(p.query, undefined);
      }
      assert.deepEqual(rec.calls.filter((c) => c.ns === 'esi' && c.method !== 'get'), []);
    });

    test('the console never sees fit text or character data, through reads, searches, a copy, a put and a refresh', async () => {
      const spy = spyConsole();
      try { await scenario(await make()); } finally { spy.restore(); }
      const all = spy.lines.join('\n');
      assert.deepEqual(leaksCharacter(all, chars), [], 'character data in the console');
      for (const x of fitTexts()) assert.ok(!all.includes(x), `fit text in the console: ${x}`);
    });

    test('the console spy itself works (a planted line is found)', () => {
      const spy = spyConsole(); console.warn('Fixture Alpha uses', CHARS[0]!.name); spy.restore();
      assert.ok(spy.lines.join('\n').includes('Fixture Alpha')); assert.deepEqual(leaksCharacter(spy.lines.join('\n'), chars), [`name ${CHARS[0]!.name}`]);
    });

    test('after reads, searches and a copy, NULL-owner rows hold no character id or name; the in-game lists are owned', async () => {
      const s = await make(); await scenario(s);
      const tb = await probe(s).tables(); let nullRows = 0; let owned = 0;
      for (const [table, recs] of Object.entries(tb)) for (const r of recs) {
        if (r.owner === null || r.owner === undefined) { nullRows++; assert.deepEqual(leaksCharacter(r, chars), [], `${table} ${r.id ?? r.key}`); }
        else { owned++; assert.ok(CHARS.some((c) => c.id === r.owner), `${table}: owner ${r.owner} is not a granted character`); }
      }
      assert.ok(nullRows >= 9 && owned >= 3, `scanned ${nullRows} NULL-owner and ${owned} owned records`);
    });

    test('no skill, implant or per-character badge is stored: the tables hold no such fields', async () => {
      const s = await make(); await scenario(s);
      const text = JSON.stringify(await probe(s).tables());
      for (const w of ['skill', 'implant_level', 'trained_skill_level', 'active_skill_level', 'canFly', 'flyAs']) assert.ok(!text.includes(`"${w}`), `store holds ${w}`);
    });

  });
}

// ---- after a batch ------------------------------------------------------------------------------------------------
for (const [name, make] of backends) {
  describe(`privacy after a batch: ${name}`, () => {
    async function batch() {
      const s = await make();
      const hulls = [{ typeId: 626, name: 'Vexor', hullClass: 'Cruiser' }, { typeId: 621, name: 'Caracal', hullClass: 'Cruiser' }];
      const refs = ['fit-1', 'fit-2', 'fit-3'];
      const { runner, engine } = runnerOver(s);
      const statuses = ['ok', 'ok_with_downgrades', 'no_candidate', 'uncertain', 'ok', 'ok'] as const;
      engine.next(refs.flatMap((r, ri) => hulls.map((h, hi) => result(r, h.typeId, solved(statuses[ri * 2 + hi]!, { changes: 2, dps: 431, ehp: 70123,
        warnings: [{ code: 'officer', group: 'high', index: 0, typeId: 99, message: 'Hakim is an Officer module.' }] })))));
      const run = await runner.begin({
        characterId: CHARS[0]!.id, skills: { kind: 'levels', levels: [[3300, 5]] } as never, form: { baseline: 'flown', allowT2toT1: true, allowRigChanges: false }, hulls,
        fits: refs.map((ref) => ({ ref, fit: FIT(), name: `Synthetic ${ref}` })),
      });
      await run.drain(); await run.standing(); await run.close();   // the run row carries the closed flag too: the key set below is pinned with it
      return { s, run, refs, hulls };
    }
    test('runs holds the job id, the pairs, the character id, endedAt and the read pair keys, and no outcome, status, number or count', async () => {
      const { s, run } = await batch();
      const runs = (await probe(s).tables()).runs!;
      assert.equal(runs.length, 1);
      assert.equal(runs[0]!.owner, CHARS[0]!.id);
      const rec = runs[0]!.value ?? (({ owner: _o, ...r }) => r)(runs[0]!);          // the host tables wrap the JSON column in `value`; the stand-in keeps the record flat
      const allowed = new Set(['id', 'jobId', 'characterId', 'folderId', 'refs', 'hulls', 'policy', 'endedAt', 'read', 'closed']);
      assert.deepEqual(Object.keys(rec).filter((k) => !allowed.has(k)), [], 'a field outside the allowed set');
      assert.deepEqual(Object.keys(rec.policy ?? {}).sort(), ['allowRigChanges', 'allowT2toT1', 'baseline'], 'the request, never a result');
      assert.equal(rec.read.length, 6);
      assert.deepEqual(rec.read.map((k: unknown[]) => [typeof k[0], typeof k[1], k.length]), Array(6).fill(['string', 'number', 2]));
      for (const word of ['status', 'outcome', 'counts', 'count', 'dps', 'ehp', 'ok_with_downgrades', 'no_candidate', 'uncertain', 'warning', 'officer', 'skill', 'implant', 'level', 'train']) {
        assert.equal(JSON.stringify(rec).toLowerCase().includes(`"${word}`), false, `runs holds ${word}`);
      }
      assert.equal(rec.closed, true);
      assert.equal(rec.endedAt, Date.parse('2026-11-09T10:00:00.000Z'));
      void run;
    });
    test('drafts carry the fit only: no B2 numbers, status, warning or character; NULL-owner rows name no character', async () => {
      const { s, run } = await batch();
      const tb = await probe(s).tables();
      const drafts = (await s.rows({ limit: 100 })).rows.filter((r) => r.folderId === run.folder.id);
      assert.equal(drafts.length, 4, 'ok, downgrades and the two ok pairs; no draft for the pair without a fit or the uncertain');
      for (const d of drafts) {
        const text = JSON.stringify({ d, b: await s.body(d.id) });
        for (const word of ['dps', 'ehp', 'status', 'outcome', 'officer', 'warning', 'capacitor', '431', '70123', 'skill', 'characterId']) assert.equal(text.toLowerCase().includes(word.toLowerCase()), false, `a draft holds ${word}`);
        assert.deepEqual(d.badges.map((b) => b.kind), ['draft']);
      }
      for (const [table, recs] of Object.entries(tb)) for (const r of recs) {
        if (r.owner === null || r.owner === undefined) assert.deepEqual(leaksCharacter(r, chars), [], `${table} ${r.id ?? r.key}`);
      }
      const folder = (await s.folders.list()).find((f) => f.id === run.folder.id)!;
      assert.deepEqual(leaksCharacter(folder, chars), []);
      assert.equal(folder.name, 'Conversion results 2026-11-09');
    });
    test('the skills of the request live in the call only: no table holds the level map', async () => {
      const { s } = await batch();
      const text = JSON.stringify(await probe(s).tables());
      assert.equal(text.includes('3300'), false);
      assert.equal(text.includes('"levels"'), false);
    });
  });
}

// ---- through the real window ---------------------------------------------------------------------------------------------------------------
const lower = chars.map((c) => ({ id: c.id, name: c.name.toLowerCase() }));
describe('privacy through the whole window: three granted characters, ESI reads, typed searches naming them, a community copy, a save', () => {
  async function walk() {
    const x = await fmRig({ esi: 'none' });
    x.esi.scriptAll(esiOk([await esiFitting(x.engine, 11, FIT_A), await esiFitting(x.engine, 12, FIT_B)], { lastModified: x.clock.now() - 60_000 }));
    await x.settle();
    treeRow(x.root, t('fm.tr.characters')).focus(); treeRow(x.root, t('fm.tr.characters')).key('ArrowRight'); await x.settle();
    for (const c of CHARS) await x.app.expand(`owner:char:${c.id}`);
    await x.settle();
    await seedLocal(x, FIT_A);
    // what a person can type: names of their own characters as a filter and as a word (the filters are applied here, never sent)
    // The two filters that name a person (fits:, owner:) are applied locally and must never be sent. (What a person types as a word, ship: or source: is their own text and is
    // sent as typed.) The query parser lower-cases filter values, so the leak checks below compare in lower case as well.
    for (const q of [`fits:"${CHARS[0]!.name}"`, `owner:"${CHARS[2]!.name}"`, `owner:"${CHARS[1]!.name}" fits:"${CHARS[0]!.name}" alpha`, 'alpha']) {
      await x.app.searchType(q); await x.settle(); await x.app.searchSubmit(); await x.settle(); await x.clock.advance(120_000);
    }
    x.dataapi.script('get_fits', daOk(communityCopy('fx-gila-001', FIT_B)));
    await x.app.saveCommunity('fx-gila-001', 'local'); await x.settle();
    return x;
  }

  test('no data API argument carries a character id or name; the only tools are list_fits and get_fits', async () => {
    const x = await walk();
    try {
      const calls = x.rec.of('dataapi', 'call');
      // Catches: a search that forwards "Fits <character>" or a word about the owner to data.eve-cyno.dev.
      assert.ok(calls.length >= 3, 'the walk must have called the data API');
      for (const c of calls) {
        const a = c.args as { tool: string; arguments: Record<string, unknown> };
        assert.ok(['list_fits', 'get_fits'].includes(a.tool), a.tool);
        assert.deepEqual(leaksCharacter(JSON.stringify(a.arguments).toLowerCase(), lower), [], `${a.tool}: ${JSON.stringify(a.arguments)}`);
      }
    } finally { x.done(); }
  });

  test('ESI is asked for /characters/{id}/fittings only: no /skills, no /implants, no query, no other method', async () => {
    const x = await walk();
    try {
      const calls = x.rec.of('esi', 'get');
      // Catches: a skills or implants read creeping into the library release (they are later features and need their own scope; the manifest holds read_fittings only).
      assert.ok(calls.length >= CHARS.length);
      for (const c of calls) { const p = c.args as { path: string; query?: unknown }; assert.match(p.path, /^\/characters\/\d+\/fittings$/); assert.equal(p.query, undefined); }
      assert.deepEqual(x.rec.calls.filter((c) => c.ns === 'esi' && c.method !== 'get'), []);
      assert.deepEqual(x.hostReads, []);
    } finally { x.done(); }
  });

  test('the console sees no fit text, no character name and no character id through the whole walk', async () => {
    const spy = spyConsole();
    let x: Awaited<ReturnType<typeof walk>> | null = null;
    try { x = await walk(); } finally { spy.restore(); x?.done(); }
    const all = spy.lines.join('\n');
    // Catches: a debug log of a fit, a character or an ESI body in the page code.
    assert.deepEqual(leaksCharacter(all, chars), []);
    assert.deepEqual(leaksCharacter(all.toLowerCase(), lower), []);
    for (const w of ['Alpha Rifter', 'Bravo Rifter', 'Synthetic Gila', 'Gyrostabilizer', 'Afterburner']) assert.equal(all.includes(w), false, w);
  });
});
