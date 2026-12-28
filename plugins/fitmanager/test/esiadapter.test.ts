// The ESI adapter (src/adapters/esi.ts): the character node of the tree and its states.
// The adapter API pinned here ( texts come from strings.ts, never literal):
//   createEsiAdapter({ esi?, characters?, engine, store, settings, visibility, clock, formatTime }) -> EsiAdapter
//     esi?/characters?  the host namespaces; undefined = not granted       settings  { get(), onChanged(h) } (keys autoRefreshEsi minutes, 0 = manual)
//     engine            { fromEsi, hash }                                           visibility { state(), onChange(fn) }
//     store             { replaceCharacterList(id, entries, asOfIso), overlays: { list() } }     clock { now(), setTimeout, clearTimeout }
//     formatTime(ms)    the {time} of the as-of texts (the UI decides the format)
//   adapter.owners()          -> { kind: 'notGranted' | 'none', id, text } | { kind: 'list', characters }
//   adapter.state(id)         -> CharState (below), 'notRead' before the first read
//   adapter.read(id, reason)  -> CharState after the read ('expand' | 'refresh' | 'retry' | 'timer'); never throws
//   adapter.readAll(reason)   -> CharState[] for every granted character; applies the unavailable rule
//   adapter.offline()         -> true when the last readAll found every character unavailable (offline)
//   adapter.start() / stop()  arms or clears the auto refresh timer; adapter.onState(fn) -> unsubscribe
//   CharState = { kind: 'notRead' | 'reading' | 'live' | 'zero' | 'busy' | 'reauth' | 'error' | 'offline'; id?: StringId; text?: string; chip?: StringId;
//                 asOf?: number (epoch ms of the last good list); retryAt?: number (busy); status?: number (error) }
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiOverlay } from '../src/logic/model.js';
import { t } from '../src/logic/strings.js';
import { manualClock, T0 } from './clock.js';
import { CHARS, esiOk, esiRejects, esiStatus, fakeCharacters, fakeEsi, fakeSettings, fakeVisibility, fixture, recorder, stubEngine } from './fakes.js';
import { createEsiAdapter } from '../src/adapters/esi.js';
import { createSaveGame, GONE_MS, WRITE_SCOPE } from '../src/app/save.js';

const fmt = (ms: number): string => `T${ms}`;
const three = fixture('esi/fittings-3.json');
const edited = fixture('esi/fittings-after-edit.json');
const empty = fixture('esi/fittings-empty.json');
const errors = fixture('esi/errors.json');
const A = CHARS[0];

function rig(opts: { asOf?: Record<number, string>; characters?: boolean; granted?: typeof CHARS; autoRefreshEsi?: number; overlays?: EsiOverlay[]; esiGranted?: boolean; gate?: Promise<void>; overlay?: (id: number, body: any[]) => any[] } = {}) {
  const clock = manualClock();
  const rec = recorder();
  const esi = fakeEsi(rec);
  const characters = fakeCharacters(opts.granted ?? CHARS, rec);
  const settings = fakeSettings({ autoRefreshEsi: opts.autoRefreshEsi ?? 30 }, rec);
  const visibility = fakeVisibility('visible');
  const engine = stubEngine(rec);
  const replaced: Array<{ characterId: number; entries: Array<{ row: any; body: any }>; asOf: string }> = [];
  const store = {
    async replaceCharacterList(characterId: number, entries: Array<{ row: any; body: any }>, asOf: string) { replaced.push({ characterId, entries, asOf }); await opts.gate; },
    overlays: { async list() { return opts.overlays ?? []; } },
    async asOf(id: number) { return opts.asOf?.[id] ?? null; },
  };
  const adapter = createEsiAdapter({
    esi: opts.esiGranted === false ? undefined : esi, characters: opts.characters === false ? undefined : characters,
    engine, store, settings, visibility, clock, formatTime: fmt, ...(opts.overlay ? { overlay: opts.overlay } : {}),
  } as any);
  return { clock, rec, esi, characters, settings, visibility, adapter, replaced, engine };
}

test('LB-3: no characters namespace -> not granted, text from strings', async () => {
  const r = rig({ characters: false });
  assert.deepEqual(await r.adapter.owners(), { kind: 'notGranted', id: 'fm.lb.3', text: t('fm.lb.3') });
});

test('LB-4: an empty characters list -> none', async () => {
  const r = rig({ granted: [] });
  assert.deepEqual(await r.adapter.owners(), { kind: 'none', id: 'fm.lb.4', text: t('fm.lb.4') });
});

test('one owner per granted character', async () => {
  const r = rig();
  const o = await r.adapter.owners();
  assert.equal(o.kind, 'list');
  assert.deepEqual((o as any).characters.map((c: any) => c.id), CHARS.map((c) => c.id));
  assert.equal(r.adapter.state(A.id).kind, 'notRead');
});

test('a read asks esi.get for /characters/{id}/fittings and nothing else, ever', async () => {
  const r = rig();
  r.esi.scriptAll(esiOk(three.body, { lastModified: three.lastModified }));
  await r.adapter.readAll('expand');
  const calls = r.rec.of('esi', 'get');
  assert.equal(calls.length, CHARS.length);
  for (const c of calls) {
    const p = c.args as { characterId: number; path: string; query?: unknown };
    assert.equal(p.path, `/characters/${p.characterId}/fittings`);
    assert.equal(p.query, undefined);
    assert.ok(!/skills|implants/.test(p.path));
  }
});

test('live: as-of is lastModified; the owned list is swapped in one call with the as-of ISO time; LB-9 text', async () => {
  const r = rig();
  r.esi.script(A.id, esiOk(three.body, { lastModified: three.lastModified }));
  const s = await r.adapter.read(A.id, 'expand');
  assert.equal(s.kind, 'live');
  assert.equal(s.asOf, three.lastModified);
  assert.equal(s.id, 'fm.lb.9');
  assert.equal(s.text, t('fm.lb.9', { name: A.name, count: 3 }));
  assert.equal(r.replaced.length, 1);
  assert.equal(r.replaced[0].characterId, A.id);
  assert.equal(r.replaced[0].asOf, new Date(three.lastModified).toISOString());
  assert.equal(r.replaced[0].entries.length, 3);
});

test('UX-F-07: the owned-list text reads "1 fitting" for one fit and "fittings" for two', async () => {
  const one = rig();
  one.esi.script(A.id, esiOk(three.body.slice(0, 1), { lastModified: three.lastModified }));
  const s1 = await one.adapter.read(A.id, 'expand');
  assert.equal(s1.id, 'fm.lb.9');
  assert.equal(s1.text, `${A.name} · 1 fitting`);
  const two = rig();
  two.esi.script(A.id, esiOk(three.body.slice(0, 2), { lastModified: three.lastModified }));
  assert.equal((await two.adapter.read(A.id, 'expand')).text, `${A.name} · 2 fittings`);
});

test('FM-M1: a manual read and readAll started together for one character make one replaceCharacterList for it', async () => {
  let open!: () => void; const gate = new Promise<void>((res) => { open = res; });
  const r = rig({ gate });
  r.esi.scriptAll(esiOk(three.body, { lastModified: three.lastModified }));
  const manual = r.adapter.read(A.id, 'refresh');
  const all = r.adapter.readAll('timer');
  for (let i = 0; i < 20; i++) await Promise.resolve();
  open();
  await Promise.all([manual, all]);
  assert.equal(r.replaced.filter((x) => x.characterId === A.id).length, 1);
  assert.equal(r.replaced.filter((x) => x.characterId === CHARS[1].id).length, 1);
});

test('three fresh reads while one is pending queue one more read, not three: all callers get its result', async () => {
  let open!: () => void; const gate = new Promise<void>((res) => { open = res; });
  const r = rig({ gate });
  r.esi.scriptAll(esiOk(three.body, { lastModified: three.lastModified }));
  const first = r.adapter.read(A.id, 'refresh');
  for (let i = 0; i < 20; i++) await Promise.resolve();
  const more = [r.adapter.read(A.id, 'refresh'), r.adapter.read(A.id, 'refresh'), r.adapter.read(A.id, 'refresh')];
  for (let i = 0; i < 20; i++) await Promise.resolve();
  open();
  const states = await Promise.all([first, ...more]);
  assert.equal(r.replaced.filter((x) => x.characterId === A.id).length, 2, 'the pending read plus one queued read');
  assert.ok(states.every((x) => x.kind === 'live'));
});

test('live: without lastModified the as-of is the read time', async () => {
  const r = rig();
  r.esi.script(A.id, esiOk(three.body, { lastModified: null }));
  await r.clock.advance(7_000);
  const s = await r.adapter.read(A.id, 'refresh');
  assert.equal(s.asOf, T0 + 7_000);
  assert.equal(r.replaced[0].asOf, new Date(T0 + 7_000).toISOString());
});

test('rows: owned ESI rows with the source ref, ownerKey, hash and designKey = hash of the mapped fit', async () => {
  const r = rig();
  r.esi.script(A.id, esiOk(three.body, { lastModified: three.lastModified }));
  await r.adapter.read(A.id, 'expand');
  const { row, body } = r.replaced[0].entries[0];
  assert.equal(row.root, 'characters');
  assert.equal(row.ownerKey, `char:${A.id}`);
  assert.equal(row.kind, 'fit');
  assert.equal(row.name, 'Fixture Alpha');
  assert.equal(row.hullTypeId, 910001);
  assert.equal(row.provenance.source, 'esi');
  assert.deepEqual(row.provenance.ref, { kind: 'esi', characterId: A.id, fittingId: 700001 });
  assert.equal(row.designKey, row.hash);
  assert.equal(body.name, 'Fixture Alpha');
  assert.equal(body.fit.hullTypeId, 910001);
});

test('LB-8: zero fittings -> zero state, and the empty list replaces the old one', async () => {
  const r = rig();
  r.esi.script(A.id, esiOk(empty.body, { lastModified: empty.lastModified }));
  const s = await r.adapter.read(A.id, 'expand');
  assert.equal(s.kind, 'zero');
  assert.equal(s.id, 'fm.lb.8');
  assert.equal(s.text, t('fm.lb.8'));
  assert.equal(r.replaced.length, 1);
  assert.equal(r.replaced[0].entries.length, 0);
});

for (const [label, step] of [['420', errors.status420], ['429', errors.status429], ['500', errors.status500], ['503', errors.status503]] as const) {
  test(`LB-6: status ${label} keeps the last good list; retry in 60 s when ESI names no expiry`, async () => {
    const r = rig();
    r.esi.script(A.id, esiOk(three.body, { lastModified: three.lastModified }), esiStatus(step.status, step.body));
    await r.adapter.read(A.id, 'expand');
    const s = await r.adapter.read(A.id, 'refresh');
    assert.equal(s.kind, 'busy');
    assert.equal(s.chip, 'fm.chip.esiBusy');
    assert.equal(s.id, 'fm.lb.6');
    assert.equal(s.asOf, three.lastModified);
    assert.equal(s.retryAt, T0 + 60_000);
    assert.equal(s.text, t('fm.lb.6', { time: fmt(three.lastModified), seconds: 60 }));
    assert.equal(r.replaced.length, 1, 'the last good list is not replaced by a failed read');
  });
}

test('LB-6: the next try comes from expiresAt when ESI names one', async () => {
  const r = rig();
  r.esi.script(A.id, esiOk(three.body, { lastModified: three.lastModified }), esiStatus(429, { error: 'x' }, { expiresAt: T0 + 30_000 }));
  await r.adapter.read(A.id, 'expand');
  const s = await r.adapter.read(A.id, 'refresh');
  assert.equal(s.retryAt, T0 + 30_000);
  assert.equal(s.text, t('fm.lb.6', { time: fmt(three.lastModified), seconds: 30 }));
});

test('LB-6: a rejected rate_limited (the 30-errors pause) is busy too, last good kept', async () => {
  const r = rig();
  r.esi.script(A.id, esiOk(three.body, { lastModified: three.lastModified }), esiRejects('rate_limited'));
  await r.adapter.read(A.id, 'expand');
  const s = await r.adapter.read(A.id, 'refresh');
  assert.equal(s.kind, 'busy');
  assert.equal(s.retryAt, T0 + 60_000);
  assert.equal(r.replaced.length, 1);
});

test('LB-6: busy retries itself at retryAt and ends live', async () => {
  const r = rig();
  r.esi.script(A.id, esiStatus(503), esiOk(three.body, { lastModified: three.lastModified }));
  const states: string[] = [];
  r.adapter.onState((id: number, s: { kind: string }) => { if (id === A.id) states.push(s.kind); });
  const s = await r.adapter.read(A.id, 'expand');
  assert.equal(s.kind, 'busy');
  assert.equal(r.rec.of('esi', 'get').length, 1);
  await r.clock.advance(59_000);
  assert.equal(r.rec.of('esi', 'get').length, 1, 'not before retryAt');
  await r.clock.advance(1_000);
  assert.equal(r.rec.of('esi', 'get').length, 2);
  assert.equal(r.adapter.state(A.id).kind, 'live');
  assert.ok(states.includes('reading'));
  assert.equal(states.at(-1), 'live');
});

test('LB-6 without a last good list still reports busy with a retry time', async () => {
  const r = rig();
  r.esi.script(A.id, esiStatus(429));
  const s = await r.adapter.read(A.id, 'expand');
  assert.equal(s.kind, 'busy');
  assert.equal(s.asOf, undefined);
  assert.equal(s.retryAt, T0 + 60_000);
  assert.equal(r.replaced.length, 0);
  // no cached time: the "as of" clause is dropped, never rendered empty
  assert.equal(s.id, 'fm.lb.6.nolast');
  assert.equal(s.text, 'ESI is busy. Next try in 60 s.');
  assert.doesNotMatch(s.text, /as of|\.\s*\./);
});

test('LB-5: not_permitted -> re-authorise chip and text; last good list kept', async () => {
  const r = rig();
  r.esi.script(A.id, esiOk(three.body, { lastModified: three.lastModified }), esiRejects('not_permitted'));
  await r.adapter.read(A.id, 'expand');
  const s = await r.adapter.read(A.id, 'refresh');
  assert.equal(s.kind, 'reauth');
  assert.equal(s.chip, 'fm.chip.reauth');
  assert.equal(s.id, 'fm.lb.5');
  assert.equal(s.text, t('fm.lb.5'));
  assert.equal(s.asOf, three.lastModified);
  assert.equal(r.replaced.length, 1);
});

test('LB-7: another status (403, 404) -> error with the last good list: text with {status} and {time}', async () => {
  for (const step of [errors.status403, errors.status404]) {
    const r = rig();
    r.esi.script(A.id, esiOk(three.body, { lastModified: three.lastModified }), esiStatus(step.status, step.body));
    await r.adapter.read(A.id, 'expand');
    const s = await r.adapter.read(A.id, 'refresh');
    assert.equal(s.kind, 'error');
    assert.equal(s.chip, 'fm.chip.notRead');
    assert.equal(s.status, step.status);
    assert.equal(s.id, 'fm.lb.7');
    assert.equal(s.text, t('fm.lb.7', { status: step.status, time: fmt(three.lastModified) }));
    assert.equal(r.replaced.length, 1);
  }
});

test('LB-7 without a last good list: the no-list text', async () => {
  const r = rig();
  r.esi.script(A.id, esiStatus(404));
  const s = await r.adapter.read(A.id, 'expand');
  assert.equal(s.kind, 'error');
  assert.equal(s.id, 'fm.lb.7.nolast');
  assert.equal(s.text, t('fm.lb.7.nolast', { status: 404 }));
  assert.equal(s.asOf, undefined);
  assert.equal(r.replaced.length, 0);
});

test('plan 11 item 5: unavailable for one character while the others read -> LB-5 for that one', async () => {
  const r = rig();
  r.esi.script(CHARS[0].id, esiOk(three.body, { lastModified: three.lastModified }));
  r.esi.script(CHARS[1].id, esiRejects('unavailable'));
  r.esi.script(CHARS[2].id, esiOk(empty.body, { lastModified: empty.lastModified }));
  const states = await r.adapter.readAll('expand');
  assert.deepEqual(states.map((s: { kind: string }) => s.kind), ['live', 'reauth', 'zero']);
  assert.equal(states[1].id, 'fm.lb.5');
  assert.equal(r.adapter.offline(), false);
});

test('plan 11 item 5: unavailable for every character at once -> offline (LB-10), last good lists kept', async () => {
  const r = rig();
  r.esi.scriptAll(esiOk(three.body, { lastModified: three.lastModified }));
  await r.adapter.readAll('expand');
  const before = r.replaced.length;
  r.esi.scriptAll(esiRejects('unavailable'));
  const states = await r.adapter.readAll('refresh');
  assert.ok(states.every((s: { kind: string; id?: string; asOf?: number }) => s.kind === 'offline' && s.id === 'fm.lb.10' && s.asOf === three.lastModified));
  assert.equal(r.adapter.offline(), true);
  assert.equal(r.replaced.length, before);
  r.esi.scriptAll(esiOk(three.body, { lastModified: three.lastModified }));
  await r.adapter.readAll('refresh');
  assert.equal(r.adapter.offline(), false, 'a good read ends the offline state');
});

test('plan 11 item 5: a single granted character that is unavailable is "every character at once" -> offline', async () => {
  const r = rig({ granted: [A] });
  r.esi.script(A.id, esiRejects('unavailable'));
  const states = await r.adapter.readAll('expand');
  assert.equal(states[0].kind, 'offline');
});

test('overlay key esi/<char>/<hash>/<name> is re-attached after a refresh; a changed fit or a gone fit keeps nothing', async () => {
  const engine = stubEngine();
  const probe = await engine.fromEsi(three.body[0]);
  const alphaHash = (await engine.hash(probe.fit)).hash;
  const betaHash = (await engine.hash((await engine.fromEsi(three.body[1])).fit)).hash;
  const overlays: EsiOverlay[] = [
    { key: `esi/${A.id}/${alphaHash}/Fixture Alpha`, tags: ['pve', 'cheap'], folderId: 'f-1' },
    { key: `esi/${A.id}/${betaHash}/Fixture Beta`, tags: ['old'], folderId: null },
    { key: `esi/${CHARS[1].id}/${alphaHash}/Fixture Alpha`, tags: ['other-char'], folderId: null },
  ];
  const r = rig({ overlays });
  r.esi.script(A.id, esiOk(three.body, { lastModified: three.lastModified }), esiOk(edited.body, { lastModified: edited.lastModified }));
  await r.adapter.read(A.id, 'expand');
  let rows = r.replaced[0].entries.map((e) => e.row);
  assert.deepEqual(rows.find((x) => x.name === 'Fixture Alpha').tags, ['pve', 'cheap']);
  assert.equal(rows.find((x) => x.name === 'Fixture Alpha').folderId, 'f-1');
  assert.deepEqual(rows.find((x) => x.name === 'Fixture Beta').tags, ['old']);
  await r.adapter.read(A.id, 'refresh');
  rows = r.replaced[1].entries.map((e) => e.row);
  const alpha = rows.find((x) => x.name === 'Fixture Alpha');
  assert.equal(alpha.provenance.ref.fittingId, 700011, 'a new fitting id after the in-game edit');
  assert.deepEqual(alpha.tags, ['pve', 'cheap'], 'same hash and name -> the overlay is found again');
  assert.equal(alpha.folderId, 'f-1');
  const beta = rows.find((x) => x.name === 'Fixture Beta');
  assert.deepEqual(beta.tags, [], 'content changed -> new hash -> no overlay');
  assert.equal(beta.folderId, null);
  assert.deepEqual(rows.find((x) => x.name === 'Fixture Delta').tags, []);
});

test('timer: every autoRefreshEsi minutes while visible, all granted characters; 0 = manual', async () => {
  const r = rig({ autoRefreshEsi: 5 });
  r.esi.scriptAll(esiOk(three.body, { lastModified: three.lastModified }));
  await r.adapter.start();
  assert.equal(r.rec.of('esi', 'get').length, 0, 'start reads nothing by itself');
  await r.clock.advance(4 * 60_000 + 59_000);
  assert.equal(r.rec.of('esi', 'get').length, 0);
  await r.clock.advance(1_000);
  assert.equal(r.rec.of('esi', 'get').length, CHARS.length);
  await r.clock.advance(5 * 60_000);
  assert.equal(r.rec.of('esi', 'get').length, 2 * CHARS.length, 'the timer re-arms');
  r.adapter.stop();
  assert.equal(r.clock.pending(), 0);
});

test('timer: a tick while the page is hidden reads nothing; the next visible tick reads', async () => {
  const r = rig({ autoRefreshEsi: 5 });
  r.esi.scriptAll(esiOk(three.body, { lastModified: three.lastModified }));
  await r.adapter.start();
  r.visibility.set('hidden');
  await r.clock.advance(5 * 60_000);
  assert.equal(r.rec.of('esi', 'get').length, 0);
  r.visibility.set('visible');
  await r.clock.advance(5 * 60_000);
  assert.equal(r.rec.of('esi', 'get').length, CHARS.length);
});

test('timer: autoRefreshEsi 0 arms no timer; changing the setting re-arms or clears it', async () => {
  const r = rig({ autoRefreshEsi: 0 });
  r.esi.scriptAll(esiOk(three.body, { lastModified: three.lastModified }));
  await r.adapter.start();
  assert.equal(r.clock.pending(), 0);
  await r.clock.advance(240 * 60_000);
  assert.equal(r.rec.of('esi', 'get').length, 0);
  r.settings.set('autoRefreshEsi', 10);
  await r.clock.flush();
  assert.equal(r.clock.pending(), 1);
  await r.clock.advance(10 * 60_000);
  assert.equal(r.rec.of('esi', 'get').length, CHARS.length);
  r.settings.set('autoRefreshEsi', 0);
  await r.clock.flush();
  assert.equal(r.clock.pending(), 0);
  await r.clock.advance(240 * 60_000);
  assert.equal(r.rec.of('esi', 'get').length, CHARS.length);
});

// ---- Regressions ----------------------------------------------------------------------------------------------------------------

for (const status of [502, 504, 520]) {
  test(`LB-6: status ${status} (any 5xx) is busy, not LB-7`, async () => {
    const r = rig();
    r.esi.script(A.id, esiOk(three.body, { lastModified: three.lastModified }), esiStatus(status));
    await r.adapter.read(A.id, 'expand');
    const s = await r.adapter.read(A.id, 'refresh');
    assert.equal(s.kind, 'busy');
    assert.equal(r.replaced.length, 1);
  });
}

test('a transient engine rate limit keeps the previous list and is busy with a retry in 60 s, not "Could not read fittings (ESI 0)"', async () => {
  const r = rig();
  r.esi.script(A.id, esiOk(three.body, { lastModified: three.lastModified }));
  await r.adapter.read(A.id, 'expand');
  (r.engine as any).fromEsi = () => Promise.reject(Object.assign(new Error('refused'), { code: 'rate_limited' }));
  const s = await r.adapter.read(A.id, 'refresh');
  assert.equal(s.kind, 'busy'); assert.ok(!s.text!.includes('ESI 0')); assert.equal(r.replaced.length, 1, 'the previous list is kept');
});

// The host has no `fit` namespace yet, so the engine is absent. That is not "ESI busy", and it is not a reason to poll ESI every minute.
for (const code of ['absent', 'unavailable', 'timeout']) {
  test(`F4: engine refusal ${code} is the engine text, not ESI busy; the previous list stays; ESI is not read again by a timer`, async () => {
    const r = rig({ autoRefreshEsi: 0 });
    r.esi.script(A.id, esiOk(three.body, { lastModified: three.lastModified }));
    await r.adapter.read(A.id, 'expand');
    (r.engine as any).fromEsi = () => Promise.reject(Object.assign(new Error('refused'), { code }));
    const s = await r.adapter.read(A.id, 'refresh');
    assert.equal(s.kind, 'engine', code); assert.equal(s.id, 'fm.ed.5.lists'); assert.equal(s.text, t('fm.ed.5.lists'));
    assert.notEqual(s.chip, 'fm.chip.esiBusy'); assert.equal(s.retryAt, undefined);
    assert.equal(s.asOf, three.lastModified, 'the time of the list that stays is kept');
    assert.equal(r.replaced.length, 1, 'the previous list is kept');
    const gets = r.rec.of('esi', 'get').length;
    await r.clock.advance(10 * 60_000);
    assert.equal(r.rec.of('esi', 'get').length, gets, 'no ESI read while the engine is down');
  });
}

function withEngineState(r: ReturnType<typeof rig>, initial: string) {
  let st = initial; const fns = new Set<(s: string) => void>(); const fromEsi = r.engine.fromEsi.bind(r.engine);
  Object.assign(r.engine, {
    state: () => st, onState: (f: (s: string) => void) => { fns.add(f); return () => fns.delete(f); },
    fromEsi: (f: any) => (st === 'ready' ? fromEsi(f) : Promise.reject(Object.assign(new Error('no engine'), { code: 'absent' }))),
  });
  return { set: (s: string) => { st = s; for (const f of [...fns]) f(s); }, listeners: () => fns.size };
}

test('F4: with the engine not ready the character is not read from ESI at all; when the engine turns ready the list is read once', async () => {
  const r = rig({ autoRefreshEsi: 0 }); const eng = withEngineState(r, 'absent');
  r.esi.script(A.id, esiOk(three.body, { lastModified: three.lastModified }));
  await r.adapter.start();
  const s = await r.adapter.read(A.id, 'expand');
  assert.equal(s.kind, 'engine'); assert.equal(s.text, t('fm.ed.5.lists'));
  assert.equal(r.rec.of('esi', 'get').length, 0, 'no ESI call that could only be thrown away');
  await r.clock.advance(5 * 60_000); assert.equal(r.rec.of('esi', 'get').length, 0, 'and no poll');
  eng.set('starting'); await r.clock.advance(0);
  assert.equal(r.rec.of('esi', 'get').length, 0, 'starting is not ready');
  eng.set('ready'); await r.clock.advance(0); await r.clock.advance(0);
  assert.equal(r.rec.of('esi', 'get').length, 1, 'ready: read once');
  assert.equal(r.adapter.state(A.id).kind, 'live'); assert.equal(r.replaced.length, 1);
  eng.set('stopped'); eng.set('ready'); await r.clock.advance(0);
  assert.equal(r.rec.of('esi', 'get').length, 1, 'a live character is not read again for an engine restart');
});

test('F4: stop() drops the engine subscription', async () => {
  const r = rig(); const eng = withEngineState(r, 'absent');
  await r.adapter.start(); assert.equal(eng.listeners(), 1);
  r.adapter.stop(); assert.equal(eng.listeners(), 0);
});

test('engine starting: the character waits (no error text, no Not read chip, no timer) and is read when the engine turns ready, with no manual refresh', async () => {
  const r = rig({ autoRefreshEsi: 0 }); const eng = withEngineState(r, 'starting');
  r.esi.script(A.id, esiOk(three.body, { lastModified: three.lastModified }));
  await r.adapter.start();
  const s = await r.adapter.read(A.id, 'expand');
  assert.equal(s.kind, 'starting'); assert.equal(s.text, t('fm.ed.5.starting')); assert.equal(s.chip, undefined);
  assert.notEqual(s.text, t('fm.ed.5.lists'));
  await r.clock.advance(5 * 60_000); assert.equal(r.rec.of('esi', 'get').length, 0, 'no poll while starting');
  eng.set('ready'); await r.clock.advance(0); await r.clock.advance(0);
  assert.equal(r.adapter.state(A.id).kind, 'live'); assert.equal(r.replaced.length, 1); assert.equal(r.rec.of('esi', 'get').length, 1);
});

test('engine turns ready after a read and BEFORE start() (the app opens its store first): the read still comes back', async () => {
  const r = rig({ autoRefreshEsi: 0 }); const eng = withEngineState(r, 'starting');
  r.esi.script(A.id, esiOk(three.body, { lastModified: three.lastModified }));
  const s = await r.adapter.read(A.id, 'expand');
  assert.notEqual(s.kind, 'live');
  eng.set('ready'); await r.clock.advance(0); await r.clock.advance(0);
  await r.adapter.start();
  assert.equal(r.adapter.state(A.id).kind, 'live', 'read without a manual refresh'); assert.equal(r.replaced.length, 1);
});

for (const to of ['stopped', 'absent']) {
  test(`engine starting -> ${to}: the waiting character says the engine is not available (it does not wait for ever); ESI is not asked and nothing polls`, async () => {
    const r = rig({ autoRefreshEsi: 0 }); const eng = withEngineState(r, 'starting');
    await r.adapter.start();
    assert.equal((await r.adapter.read(A.id, 'expand')).kind, 'starting');
    eng.set(to);
    const s = r.adapter.state(A.id);
    assert.equal(s.kind, 'engine'); assert.equal(s.text, t('fm.ed.5.lists'));
    await r.clock.advance(10 * 60_000); assert.equal(r.rec.of('esi', 'get').length, 0);
  });
}

test('a fromEsi timeout on a READY engine is engine text but is tried again after 60 s (no ready event is coming)', async () => {
  const r = rig({ autoRefreshEsi: 0 }); const eng = withEngineState(r, 'ready');
  r.esi.script(A.id, esiOk(three.body, { lastModified: three.lastModified }));
  const good = (r.engine as any).fromEsi;
  (r.engine as any).fromEsi = () => Promise.reject(Object.assign(new Error('slow'), { code: 'timeout' }));
  const s = await r.adapter.read(A.id, 'expand');
  assert.equal(s.kind, 'engine'); assert.equal(r.rec.of('esi', 'get').length, 1);
  (r.engine as any).fromEsi = good;
  await r.clock.advance(60_000); await r.clock.advance(0);
  assert.equal(r.adapter.state(A.id).kind, 'live'); assert.equal(r.rec.of('esi', 'get').length, 2);
  assert.equal(eng.listeners(), 1);
});

test('a read that ends "starting" while the engine has just turned ready is read again at once (no event is coming for it)', async () => {
  const r = rig({ autoRefreshEsi: 0 }); let asked = 0;
  Object.assign(r.engine, { state: () => (++asked === 1 ? 'starting' : 'ready'), onState: () => () => undefined });
  r.esi.script(A.id, esiOk(three.body, { lastModified: three.lastModified }));
  const s = await r.adapter.read(A.id, 'expand');
  assert.equal(s.kind, 'live'); assert.equal(r.rec.of('esi', 'get').length, 1);
});

test('stop() ends the engine subscription for good: a later read does not subscribe again; start() does', async () => {
  const r = rig({ autoRefreshEsi: 0 }); const eng = withEngineState(r, 'ready');
  await r.adapter.start(); assert.equal(eng.listeners(), 1);
  r.adapter.stop(); assert.equal(eng.listeners(), 0);
  r.esi.script(A.id, esiOk(three.body, { lastModified: three.lastModified }));
  await r.adapter.read(A.id, 'refresh'); assert.equal(eng.listeners(), 0);
  await r.adapter.start(); assert.equal(eng.listeners(), 1);
});

test('#14 after a restart the stored as-of is used: offline and busy show the time, not an empty one', async () => {
  const asOf = new Date(three.lastModified).toISOString();
  const r = rig({ asOf: { [A.id]: asOf } });
  await r.adapter.start();
  assert.equal(r.adapter.state(A.id).asOf, three.lastModified);
  r.esi.script(A.id, esiStatus(503));
  const s = await r.adapter.read(A.id, 'expand');
  assert.equal(s.kind, 'busy');
  assert.equal(s.asOf, three.lastModified);
  assert.equal(s.text, t('fm.lb.6', { time: fmt(three.lastModified), seconds: 60 }));
  const r2 = rig({ asOf: { [A.id]: asOf } });
  r2.esi.script(A.id, esiStatus(404));
  const e = await r2.adapter.read(A.id, 'expand');     // no start(): the read loads the stored time itself
  assert.equal(e.id, 'fm.lb.7');
  assert.equal(e.text, t('fm.lb.7', { status: 404, time: fmt(three.lastModified) }));
});

test('#20 a rejected characters.list() does not throw out of owners(), read() or readAll()', async () => {
  const r = rig();
  (r.characters as any).list = () => Promise.reject(Object.assign(new Error('x'), { code: 'not_permitted' }));
  assert.deepEqual(await r.adapter.owners(), { kind: 'notGranted', id: 'fm.lb.3', text: t('fm.lb.3') });
  (r.characters as any).list = () => Promise.reject(new Error('boom'));
  const o = await r.adapter.owners();
  assert.equal(o.kind, 'notGranted'); assert.equal(o.id, 'fm.lb.3.fail');      // a host-call failure never says ESI
  assert.equal((await r.adapter.read(A.id, 'expand')).kind, 'error');
  assert.deepEqual(await r.adapter.readAll('refresh'), []);
  await r.adapter.start();
});

const tick = async (): Promise<void> => { for (let i = 0; i < 8; i++) await Promise.resolve(); };   // lets the rejected call reach its timer
test('H2 owners() asks characters.list() again when the host is busy, slow or not ready, and gives up with a non-ESI text', async () => {
  for (const code of ['rate_limited', 'timeout', 'unavailable']) {
    const r = rig();
    let calls = 0;
    (r.characters as any).list = () => (++calls < 3 ? Promise.reject(Object.assign(new Error('x'), { code })) : Promise.resolve([A]));
    const p = r.adapter.owners();
    await tick(); await r.clock.advance(500); await tick(); await r.clock.advance(1_500);
    const o = await p;
    assert.equal(o.kind, 'list', code); assert.equal(calls, 3, code);
  }
  const r = rig();
  let calls = 0;
  (r.characters as any).list = () => { calls++; return Promise.reject(Object.assign(new Error('x'), { code: 'rate_limited' })); };
  const p = r.adapter.owners();
  for (const ms of [500, 1_500, 4_000]) { await tick(); await r.clock.advance(ms); }
  const o = await p;
  assert.equal(calls, 4); assert.equal(o.kind, 'notGranted'); assert.equal((o as any).id, 'fm.lb.3.fail');
  assert.ok(!/ESI/.test((o as any).text), 'the host-call failure text does not blame ESI');
  const q = rig(); let n = 0;
  (q.characters as any).list = () => { n++; return Promise.reject(Object.assign(new Error('x'), { code: 'not_permitted' })); };
  assert.equal((await q.adapter.owners()).kind, 'notGranted'); assert.equal(n, 1, 'a revoked permission is not retried');
});

test('H1 read() and readAll() ask characters.list() again when the host is busy (rate_limited, timeout, unavailable), once for all characters, and never mention ESI', async () => {
  for (const code of ['rate_limited', 'timeout', 'unavailable']) {
    const r = rig();
    r.esi.scriptAll(esiOk(three.body, { lastModified: three.lastModified }));
    let calls = 0;
    (r.characters as any).list = () => (++calls < 3 ? Promise.reject(Object.assign(new Error('x'), { code })) : Promise.resolve(CHARS));
    const p = r.adapter.read(A.id, 'expand');
    await tick(); await r.clock.advance(500); await tick(); await r.clock.advance(1_500);
    const s = await p;
    assert.equal(s.kind, 'live', code); assert.equal(calls, 3, code);
    const q = rig();
    q.esi.scriptAll(esiOk(three.body, { lastModified: three.lastModified }));
    let n = 0;
    (q.characters as any).list = () => (++n < 2 ? Promise.reject(Object.assign(new Error('x'), { code })) : Promise.resolve(CHARS));
    const pa = q.adapter.readAll('refresh');
    await tick(); await q.clock.advance(500);
    const all = await pa;
    assert.equal(all.length, CHARS.length, code); assert.ok(all.every((x) => x.kind === 'live'), code);
    assert.equal(n, 2, `${code}: one retry of the list, then one list call serves every character`);
  }
});

test('H1 a read whose character list never arrives says the app is busy (never ESI 0), keeps the last list and tries again in a minute', async () => {
  const r = rig();
  r.esi.scriptAll(esiOk(three.body, { lastModified: three.lastModified }));
  assert.equal((await r.adapter.read(A.id, 'expand')).kind, 'live');
  let calls = 0; let fail = true;
  (r.characters as any).list = () => { calls++; return fail ? Promise.reject(Object.assign(new Error('x'), { code: 'rate_limited' })) : Promise.resolve(CHARS); };
  const p = r.adapter.read(A.id, 'refresh');
  for (const ms of [500, 1_500, 4_000]) { await tick(); await r.clock.advance(ms); }
  const s = await p;
  assert.equal(calls, 4);
  assert.equal(s.kind, 'error'); assert.equal(s.id, 'fm.lb.7.host.last');
  assert.ok(!/ESI/.test(s.text ?? ''), String(s.text)); assert.equal(s.asOf, three.lastModified, 'the last good time stays');
  fail = false;
  await tick(); await r.clock.advance(60_000); await tick(); await tick();
  assert.equal(r.adapter.state(A.id).kind, 'live', 'the scheduled retry read it');
  const fresh = rig(); (fresh.characters as any).list = () => Promise.reject(Object.assign(new Error('x'), { code: 'internal' }));
  const e = await fresh.adapter.read(A.id, 'expand');
  assert.equal(e.id, 'fm.lb.7.host'); assert.ok(!/ESI/.test(e.text ?? ''));
});

test('H1 an esi.get or store failure that is not an ESI answer is not "ESI 0" either', async () => {
  const r = rig();
  r.esi.script(A.id, esiRejects('internal' as any));
  const s = await r.adapter.read(A.id, 'expand');
  assert.ok(!/ESI/.test(s.text ?? ''), String(s.text));
  assert.equal(s.id, 'fm.lb.7.host');
});

test('owners({ maxWaitMs }) stops asking when the next wait would pass the cap; stop() ends a backoff wait and no later call is made', async () => {
  const r = rig();
  let calls = 0;
  (r.characters as any).list = () => { calls++; return Promise.reject(Object.assign(new Error('x'), { code: 'rate_limited' })); };
  const p = r.adapter.owners({ maxWaitMs: 1_500 });
  await tick(); await r.clock.advance(500); await tick();
  const o = await p;
  assert.equal(calls, 2, 'the first call and one retry (500 ms), the 1500 ms wait would pass the cap'); assert.equal((o as any).id, 'fm.lb.3.fail');
  const q = rig(); let n = 0;
  (q.characters as any).list = () => { n++; return Promise.reject(Object.assign(new Error('x'), { code: 'rate_limited' })); };
  const pq = q.adapter.owners();
  await tick(); q.adapter.stop();
  const oq = await pq;
  assert.equal((oq as any).id, 'fm.lb.3.fail'); assert.equal(n, 1, 'no call after stop()');
});

// readAll emits {done, total} once per finished character, in order; a trailing null ends the refresh.
const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: 9991000 + i, name: `Pilot ${i}` }));
test('T11.8: 20 characters give 20 progress events in order, then the end', async () => {
  const r = rig({ granted: many(20) });
  r.esi.scriptAll(esiOk(three.body, { lastModified: three.lastModified }));
  const seen: Array<{ done: number; total: number } | null> = [];
  r.adapter.onProgress((p) => { seen.push(p); });
  assert.equal(r.adapter.progress(), null, 'idle before');
  let atFirstReading: unknown = 'never';
  r.adapter.onState((_id, s) => { if (s.kind === 'reading' && atFirstReading === 'never') atFirstReading = r.adapter.progress(); });
  await r.adapter.readAll('refresh');
  assert.deepEqual(atFirstReading, { done: 0, total: 20 }, 'the refresh is visible before the first character is read');
  assert.equal(seen.length, 21);
  assert.deepEqual(seen.slice(0, 20), Array.from({ length: 20 }, (_, i) => ({ done: i + 1, total: 20 })));
  assert.equal(seen[20], null);
  assert.equal(r.adapter.progress(), null);
});

test('T11.8: a failed character counts as finished', async () => {
  const r = rig();
  r.esi.script(CHARS[0].id, esiOk(three.body, { lastModified: three.lastModified }));
  r.esi.script(CHARS[1].id, esiRejects('not_permitted'));
  r.esi.script(CHARS[2].id, esiOk(empty.body, { lastModified: empty.lastModified }));
  const seen: Array<{ done: number; total: number } | null> = [];
  r.adapter.onProgress((p) => { seen.push(p); });
  await r.adapter.readAll('timer');
  assert.deepEqual(seen, [{ done: 1, total: 3 }, { done: 2, total: 3 }, { done: 3, total: 3 }, null]);
});

test('T11.8: a refresh of one character is "0 of 1" then "1 of 1"; a read for an expand is no refresh', async () => {
  const r = rig();
  r.esi.scriptAll(esiOk(three.body, { lastModified: three.lastModified }));
  const seen: Array<{ done: number; total: number } | null> = [];
  r.adapter.onProgress((p) => { seen.push(p); });
  await r.adapter.read(A.id, 'expand');
  assert.deepEqual(seen, []);
  let atReading: unknown = 'never';
  r.adapter.onState((_id, s) => { if (s.kind === 'reading') atReading = r.adapter.progress(); });
  await r.adapter.read(A.id, 'refresh');
  assert.deepEqual(atReading, { done: 0, total: 1 });
  assert.deepEqual(seen, [{ done: 1, total: 1 }, null]);
});

// a readAll that starts while a single refresh runs joins the refresh in progress; the refresh does not end when the single read does.
test('L5: a readAll started beside a single refresh keeps the progress alive until it ends, with the totals added', async () => {
  const r = rig();
  r.esi.scriptAll(esiOk(three.body, { lastModified: three.lastModified }));
  const seen: Array<{ done: number; total: number } | null> = [];
  r.adapter.onProgress((p) => { seen.push(p); });
  const single = r.adapter.read(A.id, 'refresh');
  const all = r.adapter.readAll('refresh');
  await single;
  assert.notEqual(r.adapter.progress(), null, 'the single read ended, the readAll runs on: Refresh stays off and the status line keeps "reading"');
  await all;
  assert.equal(r.adapter.progress(), null);
  assert.equal(seen.at(-1), null);
  assert.equal(seen.filter((p) => p === null).length, 1, 'one end for one refresh');
  const last = seen.at(-2)!;
  assert.deepEqual(last, { done: 1 + CHARS.length, total: 1 + CHARS.length });
});

test('UX-F-01: a deleted fitting stays hidden and a saved one shows for 300 s', async () => {
  let game!: ReturnType<typeof createSaveGame>;
  const r = rig({ overlay: (id, body) => game.overlay(id, body) });
  const writes = {
    saveFitting: async () => ({ status: 'saved', fittingId: 888001 }),
    deleteFitting: async () => ({ status: 'deleted' }),
  };
  const engine = {
    toEsi: async (_f: unknown, name: string, description: string) => ({ body: { name, description, ship_type_id: 910009, items: [{ type_id: 2873, flag: 'HiSlot0', quantity: 1 }] }, dropped: [], truncated: { name: false, description: false } }),
    itemInfo: async () => new Map(), fromEsi: async () => ({ fit: {}, name: '', description: '', unmapped: [], hash: 'h', hashVersion: 1, designKey: 'k' }),
    render: async (_f: unknown, name: string) => `[Hull, ${name}]\nModule`,
  };
  game = createSaveGame({ esi: () => writes as never, permissions: { get: async () => ({ granted: { esi: [WRITE_SCOPE] } }) }, engine: engine as never, reread: () => {}, now: () => r.clock.now() });
  await game.refreshAllowed();
  const ids = () => r.replaced.at(-1)!.entries.map((e) => e.row.id.split('/')[2]);
  r.esi.scriptAll(esiOk(three.body, { lastModified: three.lastModified }));        // ESI's cache keeps answering the old list
  await r.adapter.owners();
  await r.adapter.read(A.id, 'refresh');
  assert.deepEqual(ids(), ['700001', '700002', '700003']);
  const prepared = (await game.prepare({} as never, 'Saved Fit', ''))!;
  await game.save({ isTrusted: true }, { characterId: A.id, prepared, name: 'Saved Fit', description: '', mode: 'add', fitsCharacter: true });
  await game.remove({ isTrusted: true }, { characterId: A.id, fittingId: 700002 });
  await r.adapter.read(A.id, 'refresh');
  assert.deepEqual(ids().sort(), ['700001', '700003', '888001'], 'deleted id hidden, saved id added');
  assert.equal(r.replaced.at(-1)!.entries.find((e) => e.row.id.endsWith('/888001'))!.row.name, 'Saved Fit');
  await r.clock.advance(GONE_MS);
  await r.adapter.read(A.id, 'refresh');
  assert.deepEqual(ids().sort(), ['700001', '700003', '888001'], 'still held at 300 s');
  await r.clock.advance(1);
  await r.adapter.read(A.id, 'refresh');
  assert.deepEqual(ids().sort(), ['700001', '700002', '700003'], 'both memories ended at GONE_MS + 1');
});

test('UX-F-01: a saved fitting is forgotten once a read lists its id', async () => {
  let game!: ReturnType<typeof createSaveGame>;
  const r = rig({ overlay: (id, body) => game.overlay(id, body) });
  const engine = {
    toEsi: async (_f: unknown, name: string) => ({ body: { name, description: '', ship_type_id: 910009, items: [{ type_id: 2873, flag: 'HiSlot0', quantity: 1 }] }, dropped: [], truncated: { name: false, description: false } }),
    itemInfo: async () => new Map(), fromEsi: async () => ({ fit: {}, name: '', description: '', unmapped: [], hash: 'h', hashVersion: 1, designKey: 'k' }), render: async () => 'x',
  };
  game = createSaveGame({ esi: () => ({ saveFitting: async () => ({ status: 'saved', fittingId: 700003 }), deleteFitting: async () => ({ status: 'deleted' }) }) as never, permissions: { get: async () => ({ granted: { esi: [WRITE_SCOPE] } }) }, engine: engine as never, reread: () => {}, now: () => r.clock.now() });
  await game.refreshAllowed();
  const prepared = (await game.prepare({} as never, 'Fixture Gamma', ''))!;
  await game.save({ isTrusted: true }, { characterId: A.id, prepared, name: 'Fixture Gamma', description: '', mode: 'add', fitsCharacter: true });
  r.esi.scriptAll(esiOk(three.body, { lastModified: three.lastModified }));        // lists 700003 itself
  await r.adapter.owners();
  await r.adapter.read(A.id, 'refresh');
  assert.equal(r.replaced.at(-1)!.entries.length, 3, 'no duplicate of a listed id');
  r.esi.scriptAll(esiOk(three.body.slice(0, 2), { lastModified: three.lastModified }));   // a later read without it: the entry ended early
  await r.adapter.read(A.id, 'refresh');
  assert.equal(r.replaced.at(-1)!.entries.length, 2);
});

function saveRig(r: ReturnType<typeof rig>, reread: (id: number) => unknown, savedId = 888001) {
  const engine = {
    toEsi: async (_f: unknown, name: string) => ({ body: { name, description: '', ship_type_id: 910009, items: [{ type_id: 2873, flag: 'HiSlot0', quantity: 1 }] }, dropped: [], truncated: { name: false, description: false } }),
    itemInfo: async () => new Map(), fromEsi: async () => ({ fit: {}, name: '', description: '', unmapped: [], hash: 'h', hashVersion: 1, designKey: 'k' }), render: async () => 'x',
  };
  return createSaveGame({
    esi: () => ({ saveFitting: async () => ({ status: 'saved', fittingId: savedId }), deleteFitting: async () => ({ status: 'deleted' }) }) as never,
    permissions: { get: async () => ({ granted: { esi: [WRITE_SCOPE] } }) }, engine: engine as never, reread: reread as never, now: () => r.clock.now(),
  });
}

test('UX-F-01: a re-read after a write waits for a read already in flight and shows the saved fit', async () => {
  let release!: () => void;
  const gate = new Promise<void>((res) => { release = res; });
  let game!: ReturnType<typeof createSaveGame>;
  const r = rig({ gate, overlay: (id, body) => game.overlay(id, body) });
  const rereads: Array<Promise<unknown>> = [];
  game = saveRig(r, (id) => { const p = r.adapter.read(id, 'refresh'); rereads.push(p); return p; });
  await game.refreshAllowed();
  r.esi.scriptAll(esiOk(three.body, { lastModified: three.lastModified }));
  await r.adapter.owners();
  const first = r.adapter.read(A.id, 'timer');                      // got its ESI body and the overlay (no saved fit yet), now held in the list swap
  for (let i = 0; i < 50 && r.replaced.length === 0; i++) await Promise.resolve();
  assert.equal(r.replaced.length, 1, 'the first read is inside the swap');
  const prepared = (await game.prepare({} as never, 'Saved Fit', ''))!;
  await game.save({ isTrusted: true }, { characterId: A.id, prepared, name: 'Saved Fit', description: '', mode: 'add', fitsCharacter: true });
  release();
  await first;
  await Promise.all(rereads);
  const ids = r.replaced.at(-1)!.entries.map((e) => e.row.id.split('/')[2]);
  assert.ok(ids.includes('888001'), `the saved fit is listed without another refresh: ${ids.join(',')}`);
});

test('UX-F-01: the LB-9 count counts the overlaid list after a save and after a delete', async () => {
  let game!: ReturnType<typeof createSaveGame>;
  const r = rig({ overlay: (id, body) => game.overlay(id, body) });
  game = saveRig(r, () => undefined);
  await game.refreshAllowed();
  r.esi.scriptAll(esiOk(three.body, { lastModified: three.lastModified }));
  await r.adapter.owners();
  const prepared = (await game.prepare({} as never, 'Saved Fit', ''))!;
  await game.save({ isTrusted: true }, { characterId: A.id, prepared, name: 'Saved Fit', description: '', mode: 'add', fitsCharacter: true });
  let s = await r.adapter.read(A.id, 'refresh');
  assert.equal(s.text, t('fm.lb.9', { name: A.name, count: 4 }));
  await game.remove({ isTrusted: true }, { characterId: A.id, fittingId: 700002 });
  s = await r.adapter.read(A.id, 'refresh');
  assert.equal(s.text, t('fm.lb.9', { name: A.name, count: 3 }));
});

test('UX-F-01: the saved fit of one character is not shown for another', async () => {
  let game!: ReturnType<typeof createSaveGame>;
  const r = rig({ overlay: (id, body) => game.overlay(id, body) });
  game = saveRig(r, () => undefined);
  await game.refreshAllowed();
  r.esi.scriptAll(esiOk(three.body, { lastModified: three.lastModified }));
  await r.adapter.owners();
  const prepared = (await game.prepare({} as never, 'Saved Fit', ''))!;
  await game.save({ isTrusted: true }, { characterId: A.id, prepared, name: 'Saved Fit', description: '', mode: 'add', fitsCharacter: true });
  const B = CHARS[1];
  await r.adapter.read(B.id, 'refresh');
  const last = r.replaced.filter((x) => x.characterId === B.id).at(-1)!;
  assert.equal(last.entries.length, 3);
  assert.ok(!last.entries.some((e) => e.row.id.endsWith('/888001')));
});
