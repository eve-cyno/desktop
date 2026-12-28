// The settings wiring. The three keys of the manifest (communitySearch, autoRefreshEsi, dev-only backupReminderDays) and what the app does with them.
// Already covered elsewhere (app.test, esiadapter.test, dataapiadapter.test, domscan, export-view): community search live switch, the refresh timer and its re-arm, the backup reminder rule and
// its reminder after a setting change. This file pins what was missing: readSettings agrees with the manifest bounds and survives a failing settings read.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app/app.js';
import { DAMAGE_PATTERNS, loadPrefs, savePrefs, validShares, type Prefs } from '../src/app/prefs.js';
import { readSettings } from '../src/app/settings.js';
import { createFakeEngine } from '../src/engine/fake.js';
import { createIdbStore } from '../src/store/idb.js';
import { manualClock } from './clock.js';
import { fakeIdb, installIdbGlobals } from './fakeidb.js';
import { fakeCharacters, fakeEsi, fakeFiles, fakeSettings, fakeStorage, fakeVisibility, recorder, CHARS } from './fakes.js';
import { fakeFiles as storeFiles } from './storefixtures.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const props = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8')).contributes.settings.properties;
const get = (v: Record<string, unknown>) => ({ get: async () => v });

describe('readSettings against the manifest', () => {
  test('defaults equal the manifest defaults (communitySearch, autoRefreshEsi); the dev key has none in the repo manifest', async () => {
    const s = await readSettings(get({}));
    assert.equal(s.communitySearch, props.communitySearch.default);
    assert.equal(s.autoRefreshEsi, props.autoRefreshEsi.default);
    assert.equal(s.backupReminderDays, null);
  });
  test('T11.6-T11.7: defaultSkills and showPrices default as the manifest does; a value outside the enum or type is the default', async () => {
    const s = await readSettings(get({}));
    assert.equal(s.defaultSkills, props.defaultSkills.default);
    assert.equal('damagePattern' in s, false, 'damagePattern is plugin-owned (ui:v1), never read from the host');
    assert.equal(s.showPrices, props.showPrices.default);
    for (const v of props.defaultSkills.enum) assert.equal((await readSettings(get({ defaultSkills: v }))).defaultSkills, v);
    assert.equal((await readSettings(get({ showPrices: true }))).showPrices, true);
    for (const v of ['lastcharacter', 'allZero', 3, null]) assert.equal((await readSettings(get({ defaultSkills: v }))).defaultSkills, 'allV', String(v));
    for (const v of ['true', 1, null]) assert.equal((await readSettings(get({ showPrices: v }))).showPrices, false, String(v));
  });
  test('autoRefreshEsi accepts the manifest bounds and refuses a step outside them or a fraction', async () => {
    const { minimum, maximum, default: d } = props.autoRefreshEsi;
    for (const v of [minimum, maximum]) assert.equal((await readSettings(get({ autoRefreshEsi: v }))).autoRefreshEsi, v);
    for (const v of [minimum - 1, maximum + 1, 2.5, '10', NaN, null]) assert.equal((await readSettings(get({ autoRefreshEsi: v }))).autoRefreshEsi, d, String(v));
  });
  test('backupReminderDays accepts 0 to 90 (the dev manifest range) and is null otherwise', async () => {
    for (const v of [0, 14, 90]) assert.equal((await readSettings(get({ backupReminderDays: v }))).backupReminderDays, v);
    for (const v of [-1, 91, 1.5, '14', undefined]) assert.equal((await readSettings(get({ backupReminderDays: v }))).backupReminderDays, null, String(v));
  });
  test('a failing settings read gives the defaults, not a rejection', async () => {
    const s = await readSettings({ get: () => Promise.reject(new Error('host gone')) });
    assert.deepEqual(s, { communitySearch: true, autoRefreshEsi: 30, backupReminderDays: null, defaultSkills: 'allV', showPrices: false });
  });
});

describe('the app with a failing settings read', () => {
  test('start() still opens the library on the defaults', async () => {
    installIdbGlobals();
    const clock = manualClock(); const rec = recorder(); const engine = createFakeEngine();
    const settings = { ...fakeSettings({}, rec), get: () => Promise.reject(new Error('host gone')) };
    const app = createApp({
      engine, characters: fakeCharacters(CHARS, rec), esi: fakeEsi(rec), files: fakeFiles(clock, rec), storage: fakeStorage(rec), settings,
      async openStore() { const s = createIdbStore({ idb: fakeIdb().factory, files: storeFiles(), engine }); await s.open(); return s; },
      visibility: fakeVisibility('visible'), clock, online: () => true, copy: () => true,
    });
    try {
      await app.start(); await app.settled();
      assert.equal(app.state().library.kind === 'failed', false);
      assert.equal(app.state().backend, 'standin');
      assert.equal(app.state().reminder, null);
    } finally { app.stop(); }
  });
});

// "Skills for a new editor". lastCharacter: a new editor opens with the character of ui:v1; the id is all that is stored, never levels.
describe('defaultSkills (T11.7)', () => {
  async function open(settings: Record<string, unknown>, stored: unknown, granted = CHARS, again?: ReturnType<typeof fakeStorage>) {
    installIdbGlobals();
    const clock = manualClock(); const rec = recorder(); const engine = createFakeEngine();
    const storage = again ?? fakeStorage(rec);
    if (stored !== undefined) await storage.set({ key: 'ui:v1', value: stored });
    const setsBeforeStart = rec.of('storage', 'set').length;
    const esi = fakeEsi(rec);
    const app = createApp({
      engine, characters: fakeCharacters(granted, rec), esi, files: fakeFiles(clock, rec), storage, settings: fakeSettings(settings, rec),
      async openStore() { const st = createIdbStore({ idb: fakeIdb().factory, files: storeFiles(), engine }); await st.open(); return st; },
      visibility: fakeVisibility('visible'), clock, online: () => true, copy: () => true,
    });
    await app.start(); await app.settled();
    return { app, storage, rec, setsBeforeStart };
  }
  const prefs = (lastCharacter: number | null) => ({ lastFit: null, expanded: [], picks: [], lastCharacter, damagePattern: 'uniform' });
  test('lastCharacter: a new editor opens with the last character as the skill source', async () => {
    const x = await open({ defaultSkills: 'lastCharacter' }, prefs(CHARS[1].id));
    try { assert.deepEqual(x.app.skills().choice(), { kind: 'character', characterId: CHARS[1].id }); } finally { x.app.stop(); }
  });
  // the Skills menu is how the user names the last character; ui:v1 must learn it from there, not only from a tree expand or refresh.
  test('a character picked in the Skills menu is the last character after a restart (round trip: nothing seeded in ui:v1)', async () => {
    const first = await open({ defaultSkills: 'lastCharacter' }, undefined);
    try {
      assert.deepEqual(first.app.skills().choice(), { kind: 'allV' }, 'nothing was used yet');
      first.app.skills().select({ kind: 'character', characterId: CHARS[1].id }); await first.app.settled();
      assert.equal(((await first.storage.get({ key: 'ui:v1' })) as { lastCharacter: number | null }).lastCharacter, CHARS[1].id);
    } finally { first.app.stop(); }
    const second = await open({ defaultSkills: 'lastCharacter' }, undefined, CHARS, first.storage);
    try { assert.deepEqual(second.app.skills().choice(), { kind: 'character', characterId: CHARS[1].id }); } finally { second.app.stop(); }
    const keep = await open({}, undefined, CHARS, first.storage);
    try { assert.deepEqual(keep.app.skills().choice(), { kind: 'allV' }, 'with All skills V as the setting a restart does not bring the pick back'); } finally { keep.app.stop(); }
  });
  test('the start applies the last character without writing ui:v1 again; All skills V and All skills 0 picks leave lastCharacter as it was', async () => {
    const x = await open({ defaultSkills: 'lastCharacter' }, prefs(CHARS[1].id));
    try {
      const writes = () => x.rec.of('storage', 'set').length;
      assert.equal(writes() - x.setsBeforeStart, 1, 'the start writes ui:v1 once (the restore), not a second time for the character it applied');
      const n = writes();
      x.app.skills().select({ kind: 'allZero' }); await x.app.settled();
      x.app.skills().select({ kind: 'allV' }); await x.app.settled();
      assert.equal(writes(), n, 'a pick that names no character writes nothing');
      assert.equal(x.app.state().lastCharacter, CHARS[1].id);
    } finally { x.app.stop(); }
  });
  test('allV (the default): the source is All skills V whatever ui:v1 holds', async () => {
    const x = await open({}, prefs(CHARS[1].id));
    try { assert.deepEqual(x.app.skills().choice(), { kind: 'allV' }); } finally { x.app.stop(); }
  });
  test('lastCharacter without a last character, or with one that is no longer granted: All skills V', async () => {
    const a = await open({ defaultSkills: 'lastCharacter' }, prefs(null));
    try { assert.deepEqual(a.app.skills().choice(), { kind: 'allV' }); } finally { a.app.stop(); }
    const b = await open({ defaultSkills: 'lastCharacter' }, prefs(4242));
    try { assert.deepEqual(b.app.skills().choice(), { kind: 'allV' }); } finally { b.app.stop(); }
  });
  test('ui:v1 holds the last character id and no skill level, whatever the setting', async () => {
    const x = await open({ defaultSkills: 'lastCharacter' }, prefs(CHARS[1].id));
    try {
      await x.app.settled();
      const v = await x.storage.get({ key: 'ui:v1' }) as Record<string, unknown>;
      assert.deepEqual(Object.keys(v).sort(), ['damagePattern', 'expanded', 'lastCharacter', 'lastFit', 'picks']);
      assert.equal(v.lastCharacter, CHARS[1].id);
      assert.equal(/level|skill/i.test(JSON.stringify(v)), false);
    } finally { x.app.stop(); }
  });
});

// the saves of one window run one after the other, so a slow save that read the old pattern cannot write it back over a pick that landed meanwhile.
describe('savePrefs of one window are serialized (L7)', () => {
  const base: Prefs = { lastFit: null, expanded: [], picks: [], lastCharacter: null, damagePattern: 'uniform', damageCustom: [25, 25, 25, 25] };
  /** A storage whose gets answer with the value as it was when asked, after `delays` (one per get, in order). */
  function slowGets(delays: number[]) {
    const inner = fakeStorage();
    let gets = 0;
    return { ...inner, async get(p: { key: string }) { const v = await inner.get(p); await new Promise<void>((r) => setTimeout(r, delays[gets++] ?? 0)); return v; } };
  }
  test('persist() overlapping persist(true): the pick stays', async () => {
    const st = slowGets([60, 0]);
    await st.set({ key: 'ui:v1', value: base });
    const plain = savePrefs(st, { ...base, lastFit: 'a' });                                                   // reads the stored 'uniform' slowly
    const pick = savePrefs(st, { ...base, damagePattern: 'kinetic' }, { pattern: true });                    // asked while the first is still reading
    await Promise.all([plain, pick]);
    assert.equal((await loadPrefs(st)).damagePattern, 'kinetic');
    assert.equal((await loadPrefs(st)).lastFit, 'a');
  });
  test('the saves land in the order they were asked', async () => {
    const st = slowGets([40, 0, 0]);
    const seen: string[] = [];
    const inner = st.set.bind(st); st.set = async (p) => { seen.push(String((p.value as Prefs).lastFit)); return inner(p); };
    await Promise.all(['one', 'two', 'three'].map((n) => savePrefs(st, { ...base, lastFit: n })));
    assert.deepEqual(seen, ['one', 'two', 'three']);
  });
  test('a save that throws does not stop the next one', async () => {
    const st = fakeStorage();
    let first = true; const set = st.set.bind(st); st.set = async (p) => { if (first) { first = false; throw new Error('quota'); } return set(p); };
    await savePrefs(st, { ...base, lastFit: 'x' });
    await savePrefs(st, { ...base, lastFit: 'y' });
    assert.equal((await loadPrefs(st)).lastFit, 'y');
  });
});

// dockPinned is additive. A 0.1.0 ui:v1 (no dockPinned, perhaps no damagePattern either) loads with the pin off; the key exists in storage only while the pin is on.
describe('dockPinned in ui:v1 (L7 T14)', () => {
  const v010 = { lastFit: null, expanded: [], picks: [], lastCharacter: null };
  test('a 0.1.0 value loads with the dock not pinned and no key added', async () => {
    const st = fakeStorage();
    await st.set({ key: 'ui:v1', value: v010 });
    const p = await loadPrefs(st);
    assert.equal(p.dockPinned === true, false);
    assert.equal('dockPinned' in p, false);
    await savePrefs(st, p);
    assert.equal('dockPinned' in ((await st.get({ key: 'ui:v1' })) as object), false, 'saving a 0.1.0 profile does not add the key');
  });
  test('the pin round-trips, and an odd value is no pin', async () => {
    const st = fakeStorage();
    await savePrefs(st, { ...(await loadPrefs(st)), dockPinned: true });
    assert.equal((await loadPrefs(st)).dockPinned, true);
    for (const odd of ['yes', 1, null, {}]) { await st.set({ key: 'ui:v1', value: { ...v010, dockPinned: odd } }); assert.equal((await loadPrefs(st)).dockPinned === true, false, JSON.stringify(odd)); }
  });
  test('a save from a window that never pinned keeps the stored pin (another window pinned meanwhile); a pin write changes only the pin', async () => {
    const st = fakeStorage();
    const mine = await loadPrefs(st);                                              // this window loaded before the pin
    await st.set({ key: 'ui:v1', value: { ...v010, damagePattern: 'kinetic', dockPinned: true } });
    await savePrefs(st, { ...mine, lastFit: 'fit-1' });
    assert.deepEqual(await st.get({ key: 'ui:v1' }), { lastFit: 'fit-1', expanded: [], picks: [], lastCharacter: null, damagePattern: 'kinetic', dockPinned: true }, 'an ordinary save leaves the stored pin');
    await savePrefs(st, { ...mine, damagePattern: 'em' }, { pattern: true });
    assert.equal(((await st.get({ key: 'ui:v1' })) as Record<string, unknown>).dockPinned, true, 'a pattern pick leaves it too');
    await savePrefs(st, { ...mine, lastFit: 'other' }, { pin: true });                     // the user unpinned here
    assert.deepEqual(await st.get({ key: 'ui:v1' }), { lastFit: 'fit-1', expanded: [], picks: [], lastCharacter: null, damagePattern: 'em' }, 'the pin write removed the key and touched nothing else');
    await savePrefs(st, { ...mine, lastFit: 'other', dockPinned: true }, { pin: true });
    assert.deepEqual(await st.get({ key: 'ui:v1' }), { lastFit: 'fit-1', expanded: [], picks: [], lastCharacter: null, damagePattern: 'em', dockPinned: true });
  });
});

// API 1.31.0: the pick is a preset id or 'custom'; the split of the Custom tab is stored beside it, on disk only while it is not the uniform split.
describe('prefs: damage pattern and custom split', () => {
  const base: Prefs = { lastFit: null, expanded: [], picks: [], lastCharacter: null, damagePattern: 'uniform', damageCustom: [25, 25, 25, 25] };
  const stored = async (st: ReturnType<typeof fakeStorage>) => (await st.get({ key: 'ui:v1' })) as Record<string, unknown>;
  test('a missing, odd or invalid split loads as the uniform split; a valid one loads as stored', async () => {
    for (const odd of [undefined, null, 'x', [], [1, 2, 3], [40, 30, 20, 20], [-10, 60, 25, 25], [25.5, 24.5, 25, 25], [Number.NaN, 25, 25, 50], ['40', 30, 20, 10]]) {
      const st = fakeStorage(); await st.set({ key: 'ui:v1', value: { damagePattern: 'custom', ...(odd === undefined ? {} : { damageCustom: odd }) } });
      assert.deepEqual((await loadPrefs(st)).damageCustom, [25, 25, 25, 25], JSON.stringify(odd));
    }
    const st = fakeStorage(); await st.set({ key: 'ui:v1', value: { damagePattern: 'custom', damageCustom: [40, 30, 20, 10] } });
    const p = await loadPrefs(st);
    assert.equal(p.damagePattern, 'custom'); assert.deepEqual(p.damageCustom, [40, 30, 20, 10]);
  });
  test('all 29 ids and custom load; an unknown pick loads as uniform', async () => {
    for (const id of [...DAMAGE_PATTERNS, 'custom']) {
      const st = fakeStorage(); await st.set({ key: 'ui:v1', value: { damagePattern: id } });
      assert.equal((await loadPrefs(st)).damagePattern, id);
    }
    assert.equal(DAMAGE_PATTERNS.length, 29);
    for (const odd of ['npc', 'Custom', '', 7, null]) {
      const st = fakeStorage(); await st.set({ key: 'ui:v1', value: { damagePattern: odd } });
      assert.equal((await loadPrefs(st)).damagePattern, 'uniform', String(odd));
    }
  });
  test('a pattern save of custom writes the split; the split of the uniform default is not on disk (the 0.1.0 shape)', async () => {
    const st = fakeStorage();
    await savePrefs(st, { ...base, damagePattern: 'custom', damageCustom: [40, 30, 20, 10] }, { pattern: true });
    assert.deepEqual((await stored(st)).damageCustom, [40, 30, 20, 10]);
    await savePrefs(st, { ...base, damagePattern: 'custom', damageCustom: [25, 25, 25, 25] }, { pattern: true });
    assert.equal('damageCustom' in (await stored(st)), false);
  });
  test('a preset pick keeps the stored split; an ordinary save keeps both the pick and the split', async () => {
    const st = fakeStorage();
    await savePrefs(st, { ...base, damagePattern: 'custom', damageCustom: [10, 20, 30, 40] }, { pattern: true });
    await savePrefs(st, { ...base, damagePattern: 'em' }, { pattern: true });
    const a = await stored(st); assert.equal(a.damagePattern, 'em'); assert.deepEqual(a.damageCustom, [10, 20, 30, 40]);
    await savePrefs(st, { ...base, lastFit: 'z' });
    const b = await stored(st); assert.equal(b.damagePattern, 'em'); assert.deepEqual(b.damageCustom, [10, 20, 30, 40]); assert.equal(b.lastFit, 'z');
  });
  test('a window that never picked does not write its default split over a stored one', async () => {
    const st = fakeStorage();
    await st.set({ key: 'ui:v1', value: { lastFit: null, expanded: [], picks: [], lastCharacter: null, damagePattern: 'custom', damageCustom: [70, 10, 10, 10] } });
    await savePrefs(st, { ...base, lastFit: 'q' });
    assert.deepEqual((await stored(st)).damageCustom, [70, 10, 10, 10]);
  });
  test('validShares: four whole numbers 0 to 100 that add up to 100', () => {
    assert.equal(validShares([40, 30, 20, 10]), true);
    assert.equal(validShares([100, 0, 0, 0]), true);
    for (const bad of [[0, 0, 0, 0], [40, 30, 20, 20], [101, -1, 0, 0], [50.5, 49.5, 0, 0], [50, 50, 0], [50, 50, 0, 0, 0], 'x', null, [Number.NaN, 0, 0, 100]]) assert.equal(validShares(bad), false, JSON.stringify(bad));
  });
});
