// The main page against fakes (no live host): storage first, one overlay for any number of keys, the replay rebuilding rooms, the bus
// (hello, size), the New room button and the hotkey, the six hotkey results, settings applied at once, partial after a dropped batch,
// the subject rule, the detail table, and the whole pipeline end to end for privacy: no invented name, no cache object, no
// weapon text and no key in any bus message, storage write, page text or console call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GameEvent, HotkeyBinding, HotkeyResult } from '@eve-cyno/plugin-api';
import { isToOverlay } from '../src/logic/bus.js';
import type { HudModel } from '../src/logic/view.js';
import { DEBOUNCE_MS, LOG_RETRY_FAST_TRIES, LOG_RETRY_MS, LOG_RETRY_SLOW_MS, startMain, type MainApp } from '../src/pages/mainapp.js';
import { FAMILY_NOTES } from '../src/tables/families.js';
import { npc } from '../src/tables/tables.js';
import { asDoc, FDoc, FEl, FText } from './fakedom.js';
import { AppClock, FakeChannel, MainFake, settle } from './mainhost.js';
import { BASE_MS, FIXTURE_KEY, NON_NPC_OBJECT, fixtureEvents, withPlayers } from './fixtures/run-2026-11-23.js';

const WITH_CHORD = { settings: { v: 2, chord: 'Control+Alt+Shift+N' } };
const KEY_B = 'b'.repeat(32);
const KEY_C = 'c'.repeat(32);
const T = (s: number): number => BASE_MS + s * 1000;
/** The fixture's events up to second `upTo`, on `key`. */
const upTo = (s: number, key = FIXTURE_KEY): GameEvent[] => fixtureEvents().filter((e) => e.t <= T(s)).map((e) => ({ ...e, key }));

interface Rig { f: MainFake; doc: FDoc; root: FEl; ch: FakeChannel; clk: AppClock; app: MainApp }
async function boot(setup?: (f: MainFake) => void, o: { seed?: Record<string, unknown>; noHotkeys?: boolean; noOverlays?: boolean } = {}): Promise<Rig> {
  const f = new MainFake(o.seed ?? {});
  setup?.(f);
  const doc = new FDoc(), root = doc.createElement('div');
  root.setAttribute('class', 'ab-pg'); root.setAttribute('data-t', 'page');
  const ch = new FakeChannel(), clk = new AppClock();
  const host = f.host();
  if (o.noHotkeys === true) delete host.hotkeys;
  if (o.noOverlays === true) delete host.overlays;
  const app = await startMain({ host, doc: asDoc(doc), root: root as never, channel: ch, timers: clk, now: clk.now });
  await settle();
  return { f, doc, root, ch, clk, app };
}
const q = (root: FEl, t: string): FEl[] => root.querySelectorAll(`[data-t="${t}"]`);
const one = (root: FEl, t: string): FEl => { const x = q(root, t)[0]; assert.ok(x, t); return x; };
const huds = (ch: FakeChannel): HudModel[] => ch.ofType('hud').map((m) => m['model'] as HudModel);
const lastHud = (ch: FakeChannel): HudModel => { const h = huds(ch).at(-1); assert.ok(h, 'a hud message'); return h; };
const settingsWrites = (f: MainFake): Array<Record<string, unknown>> => f.storage.sets().filter((s) => s.key === 'settings').map((s) => JSON.parse(s.json) as Record<string, unknown>);
const pressed = (root: FEl, t: string): string[] => one(root, t).children.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent);

test('the storage is read before the game log is subscribed; the subscription asks for combat, ewar and notice with the session replay', async () => {
  const { f } = await boot();
  assert.ok(f.getsAtSubscribe > 0, 'settings were read before the subscription');
  assert.equal(f.storage.gets()[0], 'settings');
  assert.deepEqual(f.subscribed, [{ families: ['combat', 'ewar', 'notice'], replay: 'session' }]);
});

test('one hud overlay is created, click-through, with no key, for three keys; the replay rebuilds three rooms', async () => {
  const { f, ch } = await boot();
  f.send(upTo(1250), { replayEnd: true });
  f.send(upTo(800, KEY_B));
  f.send(upTo(940, KEY_C));
  await settle();
  const c = f.created();
  assert.equal(c.length, 1);
  assert.equal(c[0]!.type, 'hud'); assert.equal(c[0]!.clickThrough, true);
  assert.ok(!('key' in c[0]!), 'no key');
  assert.deepEqual(c[0]!.bounds, { x: 24, y: 96, width: 520, height: 120 }, 'top left of the work area, 24 and 96 px in, 520 wide, the first guess of the height');
  const h = lastHud(ch);
  assert.equal(h.state, 'room');
  assert.equal(h.room!.n, 3, 'the key whose current room opened last (third room of the full log) is the subject');
  assert.deepEqual(h.rows.map((r) => r.name).sort(), ['Bathyic Abyssal Overmind', 'Gazedimmer Tessella', 'Spotlighter Tessella']);
});

test('hello gets config, hud and state, in that order, and the guard accepts all three; nothing is drawn from before hello', async () => {
  const { f, ch } = await boot();
  f.send(upTo(800)); await settle();
  ch.posted.length = 0;
  ch.say({ t: 'hello' });
  assert.deepEqual(ch.posted.map((m) => (m as { t: string }).t), ['config', 'hud', 'state']);
  assert.deepEqual(ch.ofType('config')[0], { t: 'config', density: 'normal', scheme: 'dark', opacity: 100 });
  assert.deepEqual(ch.ofType('state')[0], { t: 'state', hidden: false });
  for (const m of ch.posted) assert.ok(isToOverlay(m), JSON.stringify(m).slice(0, 80));
  assert.equal(lastHud(ch).state, 'room');
});

test('a hud is posted after each change only, and a second identical state posts nothing (R1)', async () => {
  const { f, ch } = await boot();
  f.send(upTo(800)); await settle();
  const n = huds(ch).length;
  f.send([]); await settle();
  assert.equal(huds(ch).length, n, 'a batch that changes nothing posts nothing');
  f.send(upTo(940).filter((e) => e.t > T(800))); await settle();
  assert.ok(huds(ch).length > n);
});

test('the no-log, no-run and waiting states: nolog before the game log lists a character, norun after, waiting after a press', async () => {
  const { f, ch, root } = await boot();
  ch.say({ t: 'hello' });
  assert.equal(lastHud(ch).state, 'nolog');
  assert.equal(one(root, 'log-chip').textContent, 'No game log found');
  assert.equal(one(root, 'log-chip').getAttribute('data-s'), 'warn');
  f.send([{ key: FIXTURE_KEY, t: T(1), rx: T(1), kind: 'Notice', notice: 'Undock' }]); await settle();
  assert.equal(lastHud(ch).state, 'norun', 'a line from the log proves there is one');
  assert.equal(one(root, 'log-chip').textContent, 'Game log found');
});

test('first use: characters() empty at start and listed later, with no batch yet, flips the log chip and the hud without a restart', async () => {
  const { f, ch, root, clk } = await boot();
  ch.say({ t: 'hello' });
  assert.equal(lastHud(ch).state, 'nolog');
  clk.advance(LOG_RETRY_MS); await settle();
  assert.equal(lastHud(ch).state, 'nolog', 'still empty: still no log, and it asks again');
  f.logChars = [{ key: FIXTURE_KEY, lastLineAt: 0, parsedShare: 1, eventLines: 0 }];
  clk.advance(LOG_RETRY_MS); await settle();
  assert.equal(lastHud(ch).state, 'norun');
  assert.equal(one(root, 'log-chip').textContent, 'Game log found');
  assert.equal(clk.pendingTimeouts(), 0, 'the retry stops once a character is listed');
});

test('the log retry backs off to LOG_RETRY_SLOW_MS after LOG_RETRY_FAST_TRIES tries (EVE closed for hours), still one timeout at a time', async () => {
  const { f, ch, clk } = await boot();
  ch.say({ t: 'hello' });
  let asks = 0;
  Object.defineProperty(f, 'logChars', { get: () => { asks++; return []; }, configurable: true });
  for (let k = 0; k < LOG_RETRY_FAST_TRIES; k++) { clk.advance(LOG_RETRY_MS); await settle(); }
  assert.equal(asks, LOG_RETRY_FAST_TRIES, 'fast tries');
  clk.advance(LOG_RETRY_MS); await settle();
  assert.equal(asks, LOG_RETRY_FAST_TRIES, 'no ask after another 5 s');
  clk.advance(LOG_RETRY_SLOW_MS - LOG_RETRY_MS); await settle();
  assert.equal(asks, LOG_RETRY_FAST_TRIES + 1, 'one ask after the slow pause');
  assert.equal(clk.pendingTimeouts(), 1, 'one timeout at a time');
});

test('size sets the window height; an unchanged rectangle is not set again; a bad message changes nothing; a bottom anchor grows upwards', async () => {
  const { f, ch, root } = await boot();
  ch.say({ t: 'size', height: 200 }); await settle();
  assert.deepEqual(f.boundsSet().at(-1), { x: 24, y: 96, width: 520, height: 200 });
  ch.say({ t: 'size', height: 200 }); await settle();
  assert.equal(f.boundsSet().length, 1);
  ch.say({ t: 'size', height: 5000000 }); ch.say({ t: 'bogus' }); ch.say({ t: 'size', height: 'x' }); ch.say(null); await settle();
  assert.equal(f.boundsSet().length, 1);
  one(root, 'anchor').children[2]!.fire('click'); await settle(); // Bottom left
  assert.deepEqual(f.boundsSet().at(-1), { x: 24, y: 1040 - 96 - 200, width: 520, height: 200 });
  const w = one(root, 'width-px'); w.value = '560'; w.fire('change'); await settle();
  assert.equal(f.boundsSet().at(-1)!.width, 560);
  const n = f.boundsSet().length;
  f.movedHandler!({ id: 7, bounds: { x: 1, y: 1, width: 560, height: 200 } }); await settle();
  assert.equal(f.boundsSet().length, n + 1, 'a move of the overlay is answered');
  f.movedHandler!({ id: 99, bounds: { x: 1, y: 1, width: 560, height: 200 } }); await settle();
  assert.equal(f.boundsSet().length, n + 1, 'a move of another overlay is not');
});

test('the visible toggle updates the window and tells the overlay, nothing is posted while hidden (R4), and showing posts the hud again', async () => {
  const { f, ch, root } = await boot();
  f.send(upTo(800)); await settle();
  const tg = one(root, 'toggle-visible');
  tg.checked = false; tg.fire('change'); await settle();
  assert.deepEqual(f.overlayCalls.at(-1), { m: 'update', p: { id: 7, visible: false } });
  assert.deepEqual(ch.ofType('state').at(-1), { t: 'state', hidden: true });
  assert.equal(one(root, 'state-chip').textContent, 'Overlay off');
  assert.equal(settingsWrites(f).at(-1)!['visible'], false);
  const before = ch.posted.length;
  f.send(upTo(940).filter((e) => e.t > T(800))); await settle();
  assert.equal(ch.posted.length, before, 'a hidden overlay gets nothing');
  ch.say({ t: 'hello' });
  assert.deepEqual(ch.posted.slice(before).map((m) => (m as { t: string }).t), ['config', 'state'], 'hello while hidden: config and state only');
  tg.checked = true; tg.fire('change'); await settle();
  assert.deepEqual(f.overlayCalls.at(-1), { m: 'update', p: { id: 7, visible: true } });
  assert.deepEqual(ch.ofType('state').at(-1), { t: 'state', hidden: false });
  assert.equal(lastHud(ch).room!.n, 2, 'the hud as it is now');
  assert.equal(one(root, 'state-chip').textContent, 'Overlay on');
});

test('tier and weather apply at once, are stored, and the hud chip and weather line follow; the weather table follows the tier', async () => {
  const { f, ch, root } = await boot();
  f.send(upTo(800)); await settle();
  assert.equal(lastHud(ch).tierChip.text, 'Tier and weather not set');
  one(root, 'tier').children[4]!.fire('click'); await settle(); // 4
  one(root, 'weather').children[4]!.fire('click'); await settle(); // Firestorm
  assert.equal(lastHud(ch).tierChip.text, 'T4 Raging, Firestorm');
  assert.equal(lastHud(ch).weatherLine, 'Firestorm: thermal resist -50 or 70 % for everyone. Deal thermal damage.');
  assert.deepEqual(pressed(root, 'tier'), ['4']); assert.deepEqual(pressed(root, 'weather'), ['Firestorm']);
  assert.equal(one(root, 'tier-name').textContent, 'Raging');
  const rows = q(root, 'weather-row');
  assert.deepEqual(rows.map((r) => r.children[0]!.textContent), ['Dark', 'Electrical', 'Exotic', 'Firestorm', 'Gamma']);
  assert.deepEqual(rows.map((r) => r.getAttribute('aria-current')), [null, null, null, 'true', null]);
  assert.deepEqual(rows[3]!.children.map((c) => c.textContent), ['Firestorm', 'Thermal resist -50 or 70 %', '+50 % armor HP', 'Thermal']);
  assert.deepEqual(rows[0]!.children.map((c) => c.textContent), ['Dark', 'Turret optimal and falloff -50 or 70 %', '+50 % maximum velocity', "The NPC's weak type"]);
  one(root, 'tier').children[2]!.fire('click'); await settle(); // 2
  assert.equal(rows[3]!.children[1]!.textContent, 'Thermal resist -30 or 50 %');
  one(root, 'tier').children[2]!.fire('click'); await settle(); // the pressed tier again: not set
  assert.equal(lastHud(ch).tierChip.text, 'Tier not set, Firestorm');
  assert.equal(one(root, 'tier-name').textContent, 'not set');
  one(root, 'weather').children[0]!.fire('click'); await settle(); // Not set
  assert.equal(lastHud(ch).weatherLine, null);
  const w = settingsWrites(f).at(-1)!;
  assert.equal(w['tier'], null); assert.equal(w['weather'], null);
});

test('stored settings show in the controls and reach the overlay; a stranger document reads as the defaults', async () => {
  const seed = { settings: { v: 1, tier: 5, weather: 'gamma', visible: true, anchor: 'bl', offsetX: 5, offsetY: 6, widthPx: 500, density: 'compact', gapS: 30, autoRooms: false, chord: 'Control+Alt+F9' } };
  const { root, ch, f } = await boot(undefined, { seed });
  assert.deepEqual(pressed(root, 'tier'), ['5']); assert.deepEqual(pressed(root, 'weather'), ['Gamma']);
  assert.deepEqual(pressed(root, 'anchor'), ['Bottom left']); assert.deepEqual(pressed(root, 'density'), ['Compact']);
  assert.equal(one(root, 'gap').value, '30'); assert.equal(one(root, 'auto-rooms').checked, false);
  assert.equal(one(root, 'offset-x').value, '5'); assert.equal(one(root, 'offset-y').value, '6'); assert.equal(one(root, 'width-px').value, '500');
  assert.equal(one(root, 'chord').textContent, 'Control+Alt+F9\u00d7');
  assert.equal(f.registered[0]![0]!.chord, 'Control+Alt+F9');
  ch.say({ t: 'hello' });
  assert.deepEqual(ch.ofType('config')[0], { t: 'config', density: 'compact', scheme: 'dark', opacity: 100 });
  const d = await boot(undefined, { seed: { settings: { v: 9, tier: 3 } } });
  assert.deepEqual(pressed(d.root, 'tier'), []); assert.equal(one(d.root, 'gap').value, '15'); assert.equal(q(d.root, 'chord').length, 0, 'no default chord'); assert.equal(one(d.root, 'chord-record').textContent, 'Record');
});

test('a number field is debounced and written once; a bad value shows the stored one again; settings are clamped; gap 6 to 60', async () => {
  const { f, root, clk } = await boot((m) => { m.logChars = [{ key: FIXTURE_KEY, lastLineAt: 0, parsedShare: 1, eventLines: 0 }]; });
  const gap = one(root, 'gap');
  for (const v of ['4', '40', '400']) { gap.value = v; gap.fire('input'); clk.advance(DEBOUNCE_MS - 1); }
  await settle();
  assert.equal(settingsWrites(f).length, 0, 'nothing written while typing');
  clk.advance(1); await settle();
  assert.equal(settingsWrites(f).length, 1);
  assert.equal(settingsWrites(f)[0]!['gapS'], 60, 'clamped to 6-60');
  gap.value = ''; gap.fire('change');
  assert.equal(gap.value, '60', 'the stored value comes back');
  gap.value = '20'; gap.fire('change'); await settle();
  assert.equal(settingsWrites(f).at(-1)!['gapS'], 20, 'a change applies at once');
  assert.equal(clk.pendingTimeouts(), 0);
});

test('a gap change refolds the current run at once; autoRooms off keeps one room; the settings write holds only the settings key', async () => {
  const { f, ch, root } = await boot();
  f.send(upTo(1250)); await settle();
  assert.equal(lastHud(ch).room!.n, 3);
  const gap = one(root, 'gap'); gap.value = '60'; gap.fire('change'); await settle();
  assert.equal(lastHud(ch).room!.n, 2, 'pauses of 36 s no longer split; the one of 61 s does');
  gap.value = '15'; gap.fire('change'); await settle();
  assert.equal(lastHud(ch).room!.n, 3);
  const auto = one(root, 'auto-rooms'); auto.checked = false; auto.fire('change'); await settle();
  assert.equal(lastHud(ch).room!.n, 1, 'with automatic rooms off, only a press opens a room');
  assert.equal(settingsWrites(f).at(-1)!['autoRooms'], false);
  assert.deepEqual([...new Set(f.storage.sets().map((s) => s.key))], ['settings']);
});

test('the density reaches the overlay as a config message', async () => {
  const { ch, root } = await boot();
  one(root, 'density').children[1]!.fire('click'); await settle();
  assert.deepEqual(ch.ofType('config').at(-1), { t: 'config', density: 'compact', scheme: 'dark', opacity: 100 });
});

test('the New room button is off with no room and does nothing; with a room it opens the next one, manual, waiting for the first volley', async () => {
  const { f, ch, root } = await boot();
  const btn = one(root, 'new-room');
  assert.equal(btn.disabled, true, 'no key has a room');
  const n = ch.posted.length;
  btn.fire('click'); await settle();
  assert.equal(ch.posted.length, n, 'nothing happens');
  f.send(upTo(800)); await settle();
  assert.equal(btn.disabled, false);
  btn.fire('click'); await settle();
  const h = lastHud(ch);
  assert.equal(h.state, 'waiting');
  assert.deepEqual(h.room, { n: 2, mode: 'manual' });
  assert.equal(h.empty!.title, 'Waiting for the first volley');
  assert.equal(one(root, 'room-detail').querySelectorAll('[data-t="detail-row"]').length, 0, 'the detail has no types yet');
});

test('the hotkey press gives a manual room like the button, only for the id new-room', async () => {
  const { f, ch } = await boot();
  f.send(upTo(800)); await settle();
  const n = huds(ch).length;
  f.pressedHandler!({ id: 'other' }); await settle();
  assert.equal(huds(ch).length, n, 'another id does nothing');
  f.pressedHandler!({ id: 'new-room' }); await settle();
  assert.deepEqual(lastHud(ch).room, { n: 2, mode: 'manual' });
});

test('a press with no room posts no hud', async () => {
  const { f, ch } = await boot();
  ch.say({ t: 'hello' });
  const n = ch.posted.length;
  f.pressedHandler!({ id: 'new-room' }); await settle();
  assert.equal(ch.posted.length, n);
});

test('a second press on an empty manual room opens no third room', async () => {
  const { f, ch, root } = await boot();
  f.send(upTo(940)); await settle();
  assert.equal(lastHud(ch).room!.n, 2);
  one(root, 'new-room').fire('click'); await settle();
  one(root, 'new-room').fire('click'); await settle();
  assert.deepEqual(lastHud(ch).room, { n: 3, mode: 'manual' });
});

// ---- the subject --------------------------------------------------------------------------------------------------------------

test('the subject is the key whose current room opened last; a press acts on that key only', async () => {
  const { f, ch, root } = await boot();
  f.send(upTo(940, FIXTURE_KEY));          // room 2 opened at 930
  f.send(upTo(800, KEY_B));                // room 1 opened at 737
  await settle();
  assert.equal(lastHud(ch).room!.n, 2, 'key A: its room opened later than the room of key B');
  one(root, 'new-room').fire('click'); await settle();
  assert.deepEqual(lastHud(ch).room, { n: 3, mode: 'manual' }, 'the press went to key A');
  // key B has an older room: more lines for key B do not change the subject (its current room still opened at 737)
  f.send(upTo(800, KEY_B).slice(-3)); await settle();
  assert.deepEqual(lastHud(ch).room, { n: 3, mode: 'manual' });
});

test('a live run beats an ended run: a Jump on the newest key hands the HUD back to the live one', async () => {
  const { f, ch } = await boot();
  f.send(upTo(800, KEY_B)); f.send(upTo(940)); await settle();
  assert.equal(lastHud(ch).room!.n, 2);
  f.send([{ key: FIXTURE_KEY, t: T(945), rx: T(945), kind: 'Notice', notice: 'Jump' }]); await settle();
  assert.equal(lastHud(ch).room!.n, 1, 'key B is live; the ended run of key A shows only when no run is live');
  assert.equal(lastHud(ch).state, 'room');
  f.send([{ key: KEY_B, t: T(946), rx: T(946), kind: 'Notice', notice: 'Jump' }]); await settle();
  assert.equal(lastHud(ch).state, 'norun', 'both ended: the HUD shows no run');
});

// ---- partial -----------------------------------------------------------------------------------------------------------------

test('a batch with dropped lines marks the subject current room partial; a new room clears it; a batch with none does not set it', async () => {
  const { f, ch, root } = await boot();
  f.send(upTo(800)); await settle();
  assert.equal(lastHud(ch).partial, null);
  f.send(fixtureEvents().filter((e) => e.t > T(800) && e.t <= T(850)), { dropped: 12 }); await settle();
  assert.equal(lastHud(ch).partial, 'Some log lines were dropped. Counts may be low.');
  f.send(fixtureEvents().filter((e) => e.t > T(850) && e.t <= T(900))); await settle();
  assert.notEqual(lastHud(ch).partial, null, 'it stays while the room stays');
  one(root, 'new-room').fire('click'); await settle();
  assert.equal(lastHud(ch).partial, null, 'the next room is not marked');
  f.send([], { dropped: 3 }); await settle();
  assert.notEqual(lastHud(ch).partial, null, 'an empty batch with dropped lines marks the waiting room: it is a room');
});

test('dropped lines with no room mark nothing', async () => {
  const { f, ch } = await boot();
  f.send([], { dropped: 9 }); await settle();
  f.send(upTo(800)); await settle();
  assert.equal(lastHud(ch).partial, null);
});

// ---- the hotkey results ------------------------------------------------------------------------------------------------------

const RESULTS: Array<{ name: string; r: string; ans: HotkeyResult | null; text: string; help: string | null; s: string; present?: boolean }> = [
  { name: 'ok', r: 'ok', ans: { id: 'new-room', chord: 'Control+Alt+Shift+N', ok: true, path: 'x11' }, text: 'Registered', help: null, s: 'on' },
  { name: 'taken', r: 'taken', ans: { id: 'new-room', chord: 'Control+Alt+Shift+N', ok: false, reason: 'taken' }, text: 'Taken by another program', help: 'Record another chord, or use the New room button.', s: 'warn' },
  { name: 'invalid', r: 'invalid', ans: { id: 'new-room', chord: 'x', ok: false, reason: 'invalid' }, text: 'Not a valid chord', help: 'Record another chord, or use the New room button.', s: 'warn' },
  { name: 'os_refused', r: 'os_refused', ans: { id: 'new-room', chord: 'Control+Alt+Shift+N', ok: false, reason: 'os_refused' }, text: 'The system refused it', help: 'Use the New room button instead.', s: 'warn' },
  { name: 'unsupported', r: 'unsupported', ans: { id: 'new-room', chord: 'Control+Alt+Shift+N', ok: false, reason: 'unsupported' }, text: 'Not supported on this desktop', help: 'Use the New room button instead.', s: 'warn' },
  { name: 'portal not assigned', r: 'portal', ans: { id: 'new-room', chord: 'Control+Alt+Shift+N', ok: true, path: 'portal', assigned: false }, text: 'Waiting for the desktop to assign it', help: "Confirm it in the desktop's shortcut dialog, or use the New room button.", s: 'warn' },
];
for (const c of RESULTS) {
  test(`hotkey result ${c.name}: the board's chip text, data-r and help; a refused chord leaves the New room button working`, async () => {
    const { f, ch, root } = await boot((h) => { h.answer = (b: HotkeyBinding[]) => [{ ...c.ans!, id: b[0]!.id }]; }, { seed: WITH_CHORD });
    const chip = one(root, 'chord-state');
    assert.equal(chip.textContent, c.text);
    assert.equal(chip.getAttribute('data-r'), c.r);
    assert.equal(chip.getAttribute('data-s'), c.s);
    assert.equal(q(root, 'chord-help')[0]?.textContent ?? null, c.help);
    f.send(upTo(800)); await settle();
    one(root, 'new-room').fire('click'); await settle();
    assert.deepEqual(lastHud(ch).room, { n: 2, mode: 'manual' });
  });
}

test('hotkey namespace absent: unsupported; the call rejects: the system refused it; the binding is one, named new-room, with a label', async () => {
  const a = await boot(undefined, { noHotkeys: true, seed: WITH_CHORD });
  assert.equal(one(a.root, 'chord-state').getAttribute('data-r'), 'unsupported');
  const b = await boot((h) => { h.answer = () => { throw Object.assign(new Error('x'), { code: 'not_permitted' }); }; }, { seed: WITH_CHORD });
  assert.equal(one(b.root, 'chord-state').getAttribute('data-r'), 'os_refused');
  const c = await boot(undefined, { seed: WITH_CHORD });
  assert.equal(c.f.registered.length, 1);
  assert.deepEqual(c.f.registered[0], [{ id: 'new-room', chord: 'Control+Alt+Shift+N', label: 'Abyss Overlay: New room' }]);
});

// ---- recording the chord (a hotkey is set by pressing it, never typed, since 2026-12-19) --------------------------------------

const keyEv = (letter: string, o: Record<string, unknown> = {}): Record<string, unknown> => ({ key: letter, code: `Key${letter.toUpperCase()}`, ctrlKey: true, altKey: true, shiftKey: true, metaKey: false, repeat: false, ...o });
const press = (r: Rig, init: Record<string, unknown>): ReturnType<FDoc['fireDoc']> => r.doc.fireDoc('keydown', init);
const startRec = async (r: Rig): Promise<void> => { one(r.root, 'chord-record').fire('click'); await settle(); };
const chordText = (r: Rig): string => one(r.root, 'chord').children.length > 0 ? one(r.root, 'chord').textContent.replace('\u00d7', '') : '';

test('a fresh install has no chord: None and Record, no text field, no chip, nothing registered, nothing stored', async () => {
  const r = await boot();
  assert.equal(q(r.root, 'chord').length, 0);
  assert.equal(one(r.root, 'chord-record').textContent, 'Record');
  assert.equal(q(r.root, 'chord-state').length, 0, 'no chord, no result chip');
  assert.equal(q(r.root, 'chord-input').length, 0); assert.equal(q(r.root, 'chord-set').length, 0);
  assert.equal(r.f.registered.length, 0, 'the host is not asked to bind anything');
  assert.ok(!r.root.querySelectorAll('input').some((i) => i.getAttribute('type') === 'text'), 'no text field on the page');
  assert.equal(settingsWrites(r.f).length, 0);
});

test('Record shows the capture chip; the next accepted chord is stored, registered at once and drawn with its remove button', async () => {
  const r = await boot();
  await startRec(r);
  const cap = one(r.root, 'chord-capture');
  assert.equal(cap.textContent, 'Press a key combination. Esc cancels.');
  assert.equal(cap.getAttribute('data-state'), 'recording'); assert.equal(cap.getAttribute('role'), 'status');
  assert.equal(q(r.root, 'chord-record').length, 0, 'no second Record while recording');
  press(r, keyEv('k')); await settle();
  assert.equal(q(r.root, 'chord-capture').length, 0);
  assert.equal(chordText(r), 'Control+Alt+Shift+K');
  assert.equal(one(r.root, 'chord-remove').getAttribute('aria-label'), 'Remove Control+Alt+Shift+K');
  assert.equal(one(r.root, 'chord-record').textContent, 'Change');
  assert.equal(r.f.registered.length, 1);
  assert.deepEqual(r.f.registered[0], [{ id: 'new-room', chord: 'Control+Alt+Shift+K', label: 'Abyss Overlay: New room' }]);
  assert.equal(settingsWrites(r.f).at(-1)!['chord'], 'Control+Alt+Shift+K');
  assert.equal(one(r.root, 'chord-state').getAttribute('data-r'), 'ok');
});

test('Change replaces the chord and registers the new one', async () => {
  const r = await boot(undefined, { seed: WITH_CHORD });
  assert.equal(one(r.root, 'chord-record').textContent, 'Change');
  await startRec(r);
  press(r, keyEv('j', { shiftKey: false })); await settle();
  assert.equal(chordText(r), 'Control+Alt+J');
  assert.equal(r.f.registered.at(-1)![0]!.chord, 'Control+Alt+J');
  assert.equal(settingsWrites(r.f).at(-1)!['chord'], 'Control+Alt+J');
});

test('the remove button unbinds: the chord is cleared in storage, the host gets no binding, the page reads None and no chip', async () => {
  const r = await boot(undefined, { seed: WITH_CHORD });
  one(r.root, 'chord-remove').fire('click'); await settle();
  assert.equal(q(r.root, 'chord').length, 0);
  assert.equal(one(r.root, 'chord-record').textContent, 'Record');
  assert.equal(q(r.root, 'chord-state').length, 0);
  assert.deepEqual(r.f.registered.at(-1), [], 'the whole set is replaced by none');
  assert.equal(settingsWrites(r.f).at(-1)!['chord'], '');
  r.f.pressedHandler!({ id: 'new-room' }); await settle();
});

test('Esc cancels and keeps the old chord; no write, no register call', async () => {
  const r = await boot(undefined, { seed: WITH_CHORD });
  await startRec(r);
  const writes = settingsWrites(r.f).length;
  const e = press(r, { key: 'Escape', code: 'Escape', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, repeat: false }); await settle();
  assert.equal(e.defaultPrevented, true);
  assert.equal(q(r.root, 'chord-capture').length, 0);
  assert.equal(chordText(r), 'Control+Alt+Shift+N');
  assert.equal(settingsWrites(r.f).length, writes);
  assert.deepEqual(r.f.registered.at(-1), [{ id: 'new-room', chord: 'Control+Alt+Shift+N', label: 'Abyss Overlay: New room' }], 'the old chord is registered again');
});

test('window blur and a click elsewhere cancel; a click on the capture chip does not', async () => {
  const r = await boot(undefined, { seed: WITH_CHORD });
  await startRec(r);
  r.doc.fireDoc('click', { target: one(r.root, 'chord-capture') });
  assert.equal(q(r.root, 'chord-capture').length, 1, 'a click on the chip keeps waiting');
  r.doc.defaultView.fire('blur');
  assert.equal(q(r.root, 'chord-capture').length, 0, 'blur cancels');
  await startRec(r);
  r.doc.fireDoc('click', { target: one(r.root, 'gap') });
  assert.equal(q(r.root, 'chord-capture').length, 0, 'a click elsewhere cancels');
  assert.equal(chordText(r), 'Control+Alt+Shift+N');
  assert.equal(r.f.registered.length, 5, 'registered, then released and restored once per recording');
  assert.equal(r.f.registered.at(-1)![0]!.chord, 'Control+Alt+Shift+N');
});

test('keys that are not a chord keep waiting: a modifier alone, auto-repeat, Meta, a key outside the grammar, a letter without a modifier', async () => {
  const r = await boot();
  await startRec(r);
  for (const init of [
    { key: 'Control', code: 'ControlLeft', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, repeat: false },
    keyEv('k', { repeat: true }), keyEv('k', { metaKey: true }),
    { key: 'Enter', code: 'Enter', ctrlKey: true, altKey: true, shiftKey: true, metaKey: false, repeat: false },
    keyEv('k', { ctrlKey: false, altKey: false, shiftKey: false }),
  ]) press(r, init);
  await settle();
  assert.equal(q(r.root, 'chord-capture').length, 1, 'still waiting');
  assert.equal(r.f.registered.length, 0);
  assert.equal(settingsWrites(r.f).length, 0);
});

test('while recording the keys are swallowed (preventDefault and stopPropagation); otherwise they are left alone', async () => {
  const r = await boot();
  assert.equal(press(r, keyEv('k')).defaultPrevented, false, 'not recording: untouched');
  await startRec(r);
  const e = press(r, { key: 'Shift', code: 'ShiftLeft', ctrlKey: false, altKey: false, shiftKey: true, metaKey: false, repeat: false });
  assert.equal(e.defaultPrevented, true); assert.equal(e.stopped, true);
});

test('a press of the registered hotkey while recording gives no room; after the recording it does again', async () => {
  const r = await boot(undefined, { seed: WITH_CHORD });
  r.f.send(upTo(800)); await settle();
  await startRec(r);
  const n = huds(r.ch).length;
  r.f.pressedHandler!({ id: 'new-room' }); await settle();
  assert.equal(huds(r.ch).length, n, 'ignored while recording');
  r.doc.defaultView.fire('blur');
  r.f.pressedHandler!({ id: 'new-room' }); await settle();
  assert.deepEqual(lastHud(r.ch).room, { n: 2, mode: 'manual' });
});

test('a stored chord that is not a chord reads as none; a document without a chord field is no old default; a removed chord stays removed', async () => {
  const a = await boot(undefined, { seed: { settings: { v: 2, chord: 'Super+N' } } });
  assert.equal(q(a.root, 'chord').length, 0);
  const b = await boot(undefined, { seed: { settings: { v: 2, tier: 3 } } });
  assert.equal(q(b.root, 'chord').length, 0, 'no default chord');
  assert.equal(b.f.registered.length, 0);
  const c = await boot(undefined, { seed: { settings: { v: 2, chord: '' } } });
  assert.equal(q(c.root, 'chord').length, 0, 'a removed chord stays removed');
  assert.equal(c.f.registered.length, 0);
  const d = await boot(undefined, { seed: WITH_CHORD });
  assert.equal(chordText(d), 'Control+Alt+Shift+N', 'a stored chord is kept');
});

// ---- release while recording, retry, F keys, focus ------------------------------------------------------------------

const ESC = { key: 'Escape', code: 'Escape', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, repeat: false };
const BIND = (chord: string): HotkeyBinding[] => [{ id: 'new-room', chord, label: 'Abyss Overlay: New room' }];

test('recording releases the registered binding; Esc registers the old set again', async () => {
  const r = await boot(undefined, { seed: WITH_CHORD });
  assert.equal(r.f.registered.length, 1);
  await startRec(r);
  assert.deepEqual(r.f.registered.slice(1), [[]], 'released while waiting for keys');
  press(r, ESC); await settle();
  assert.deepEqual(r.f.registered.slice(1), [[], BIND('Control+Alt+Shift+N')]);
  assert.equal(one(r.root, 'chord-state').getAttribute('data-r'), 'ok');
});

test('a capture stores and registers the new set once after the release; a blur and a click elsewhere restore the old one', async () => {
  const r = await boot(undefined, { seed: WITH_CHORD });
  await startRec(r);
  press(r, keyEv('k')); await settle();
  assert.deepEqual(r.f.registered.slice(1), [[], BIND('Control+Alt+Shift+K')]);
  await startRec(r); r.doc.defaultView.fire('blur'); await settle();
  assert.deepEqual(r.f.registered.at(-1), BIND('Control+Alt+Shift+K'));
  await startRec(r); r.doc.fireDoc('click', { target: one(r.root, 'gap') }); await settle();
  assert.deepEqual(r.f.registered.slice(-2), [[], BIND('Control+Alt+Shift+K')]);
});

test('recording the chord that is stored registers it again after the release', async () => {
  const r = await boot(undefined, { seed: WITH_CHORD });
  await startRec(r);
  press(r, keyEv('n')); await settle();
  assert.deepEqual(r.f.registered.slice(1), [[], BIND('Control+Alt+Shift+N')]);
  assert.equal(settingsWrites(r.f).length, 0, 'nothing changed: no write');
});

test('a fresh install records without any register call until the chord is captured', async () => {
  const r = await boot();
  await startRec(r); press(r, ESC); await settle();
  assert.equal(r.f.registered.length, 0);
});

test('a refused chord recorded again is registered again', async () => {
  let taken = true;
  const r = await boot((h) => { h.answer = (b) => b.map((x) => taken ? { id: x.id, chord: x.chord, ok: false as const, reason: 'taken' as const } : { id: x.id, chord: x.chord, ok: true as const, path: 'x11' as const }); }, { seed: WITH_CHORD });
  assert.equal(one(r.root, 'chord-state').getAttribute('data-r'), 'taken');
  taken = false;
  const n = r.f.registered.length;
  await startRec(r);
  press(r, keyEv('n')); await settle();
  assert.equal(r.f.registered.filter((b) => b.length > 0).length, 2, 'one new register call with the chord');
  assert.ok(r.f.registered.length > n);
  assert.equal(one(r.root, 'chord-state').getAttribute('data-r'), 'ok');
});

test('F13 pressed with an empty code is recorded from the key name', async () => {
  const r = await boot();
  await startRec(r);
  press(r, { key: 'F13', code: '', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, repeat: false }); await settle();
  assert.equal(chordText(r), 'Control+F13');
});

test('after Esc and after a capture the focus is on the Record or Change button', async () => {
  const r = await boot();
  await startRec(r); press(r, ESC); await settle();
  assert.equal(r.doc.activeElement, one(r.root, 'chord-record'));
  r.doc.activeElement = null;
  await startRec(r); press(r, keyEv('k')); await settle();
  assert.equal(r.doc.activeElement, one(r.root, 'chord-record'));
  assert.equal(one(r.root, 'chord-record').textContent, 'Change');
});

// ---- the detail table --------------------------------------------------------------------------------------------------------

test('the current room detail: one row per type, as the hud rows, with band, deals and the resists of the biggest layer, the weak one marked; no inline style', async () => {
  const { f, root, ch } = await boot();
  assert.equal(one(root, 'detail-empty').textContent, 'No room yet. A room shows here with its types, their weak resists and a note per family.');
  assert.equal(q(root, 'family-notes').length, 0);
  f.send(upTo(1250)); await settle();
  assert.equal(q(root, 'detail-empty').length, 0);
  const fams = [...new Set(lastHud(ch).rows.map((r) => npc(r.typeId)!.family))].filter((x) => Object.hasOwn(FAMILY_NOTES, x));
  assert.ok(fams.length > 0, 'the fixture room has a family with a note');
  assert.equal(q(root, 'family-notes').length, 1, 'the family notes block is shown in the room detail');
  assert.deepEqual(q(root, 'family-note').map((n) => [n.children[0]!.textContent, n.children[1]!.textContent]), fams.map((x) => [x, FAMILY_NOTES[x]]));
  const rows = q(root, 'detail-row'), hud = lastHud(ch).rows;
  assert.equal(rows.length, hud.length);
  assert.ok(rows.length >= 3);
  rows.forEach((r, i) => {
    const h = hud[i]!;
    assert.equal(r.children[0]!.firstChild instanceof FText ? (r.children[0]!.firstChild as FText).data : '', h.name);
    assert.equal(r.children[0]!.children[0]!.textContent, h.count.text);
    const band = r.querySelector('[data-t="band"]')!;
    assert.equal(band.getAttribute('data-band'), h.band.key, 'the band colour comes from a [data-band] rule');
    assert.equal(band.textContent, h.band.word);
    assert.equal(r.children[2]!.textContent, h.damage.replace(/^deals /, ''));
    const res = r.querySelector('[data-t="resists"]')!;
    assert.match(res.getAttribute('aria-label')!, /^(Shield|Armor|Hull) resists, [\d,]+ HP$/);
    const spans = res.children.filter((c) => c.getAttribute('data-res') !== null);
    assert.deepEqual(spans.map((s) => s.getAttribute('data-res')), ['em', 'thermal', 'kinetic', 'explosive']);
    const weak = spans.filter((s) => s.getAttribute('data-weak') === '1').map((s) => s.getAttribute('data-res'));
    assert.deepEqual(weak, h.weak.type === null ? [] : [h.weak.type]);
    assert.equal(res.querySelectorAll('[data-t="even"]').length, h.weak.type === null ? 1 : 0);
    assert.match(spans[0]!.textContent, /^EM -?\d+(\.\d+)?$/);
  });
  for (const e of [root, ...root.all()]) assert.equal(e.getAttribute('style'), null, 'no inline style on the page');
});

test('the detail table is rebuilt only when what it shows changes', async () => {
  const { f, root, doc } = await boot();
  f.send(upTo(800)); await settle();
  const before = one(root, 'detail-row');
  const w = doc.writes;
  f.send([]); await settle();
  assert.equal(doc.writes, w, 'no DOM write for a batch that changes nothing');
  assert.equal(one(root, 'detail-row'), before);
});

// ---- privacy: the whole pipeline ---------------------------------------------------------------------------------------------

test('full pipeline with invented players: no name, cache object, weapon text or key in a bus message, a storage write, the page text or a console call', async () => {
  const logs: string[] = [];
  const names = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const;
  const saved = names.map((n) => console[n]);
  for (const n of names) console[n] = (...a: unknown[]): void => { logs.push(a.map((x) => String(x)).join(' ')); };
  try {
    const { f, ch, root, doc } = await boot();
    const dom = (e: FEl): string => `<${e.tag} ${['class', 'aria-label', 'data-t', 'data-band', 'data-r', 'title', 'href', 'value'].map((n) => e.getAttribute(n) ?? '').join('|')}>${e.value}${e.childNodes.map((n) => (n instanceof FText ? n.data : dom(n))).join('')}</${e.tag}>`;
    ch.say({ t: 'hello' });
    const ev = withPlayers(fixtureEvents());
    f.send(ev.filter((e) => e.t <= T(800)));
    f.send(ev.filter((e) => e.t > T(800)), { dropped: 4 });
    await settle();
    const shown = dom(root);
    assert.ok(shown.includes('Spotlighter Tessella') && lastHud(ch).rows.length > 0, 'not vacuous: NPC names do show');
    one(root, 'new-room').fire('click'); await settle();
    one(root, 'tier').children[3]!.fire('click'); one(root, 'weather').children[2]!.fire('click'); await settle();
    f.pressedHandler!({ id: 'new-room' }); await settle();
    one(root, 'chord-record').fire('click'); doc.fireDoc('keydown', keyEv('k')); await settle();
    const SECRETS = ['Pilot Alpha', 'INV1', 'Pilot Bravo', 'Pilot', NON_NPC_OBJECT, 'Fixture Weapon', 'Fixture', FIXTURE_KEY];
    const surfaces: Array<[string, string]> = [
      ['bus', JSON.stringify(ch.posted)],
      ['storage', JSON.stringify([...f.storage.calls, ...f.storage.data.entries()])],
      ['page', dom(root)],
      ['console', logs.join('\n')],
      ['hotkey', JSON.stringify(f.registered)],
      ['overlay', JSON.stringify(f.overlayCalls)],
    ];
    for (const [name, text] of surfaces) for (const s of SECRETS) assert.ok(!text.includes(s), `${name} holds "${s}"`);
    assert.equal(logs.length, 0, 'the page never prints');
    assert.deepEqual([...new Set(f.storage.sets().map((s) => s.key))], ['settings']);
    for (const m of ch.posted) assert.ok(isToOverlay(m));
  } finally { names.forEach((n, i) => { console[n] = saved[i]!; }); }
});

test('with no overlays namespace the page still runs and says the overlay is not available', async () => {
  const { f, root, ch } = await boot(undefined, { noOverlays: true });
  assert.equal(one(root, 'state-chip').textContent, 'Overlay not available');
  assert.equal(one(root, 'state-chip').getAttribute('data-s'), 'warn');
  f.send(upTo(800)); await settle();
  assert.equal(lastHud(ch).state, 'room');
});

test('the theme reaches the page as --ab-* variables and the scheme as data-scheme and in the config', async () => {
  const { doc, root, ch, f } = await boot();
  assert.equal(doc.documentElement.style.getPropertyValue('--ab-own'), '#0e1015');
  assert.equal(root.getAttribute('data-scheme'), 'dark');
  f.themeHandler!({ ...(await f.themeNs.get()), scheme: 'light' }); await settle();
  assert.equal(root.getAttribute('data-scheme'), 'light');
  assert.deepEqual(ch.ofType('config').at(-1), { t: 'config', density: 'normal', scheme: 'light', opacity: 100 });
});

test('Drifter rows reach the overlay: the guard accepts the model with Karybdis (no tier) and Scylla, plain and marked lines', async () => {
  const { f, ch } = await boot();
  const mk = (s: number, entity: string, entityIsPlayer: boolean): GameEvent => ({ key: FIXTURE_KEY, t: T(s), rx: T(s), kind: 'DamageIn', amount: 50, entity, entityIsPlayer, quality: 'hits' });
  f.send([mk(1, 'Karybdis Tyrannos', false), mk(1.2, 'Scylla Tyrannos[ABC]', true)]); await settle();
  for (const m of ch.ofType('hud')) assert.ok(isToOverlay(m), JSON.stringify(m).slice(0, 200));
  assert.deepEqual(lastHud(ch).rows.map((r) => r.name).sort(), ['Karybdis Tyrannos', 'Scylla Tyrannos']);
});

test('Scylla says web, scram or neut in the HUD row and the detail row; the Current room text counts unknown NPC lines (only above 0, no name)', async () => {
  const { f, root, ch } = await boot();
  const mk = (s: number, entity: string, entityIsPlayer = false): GameEvent => ({ key: FIXTURE_KEY, t: T(s), rx: T(s), kind: 'DamageIn', amount: 50, entity, entityIsPlayer, quality: 'hits' });
  assert.ok(!root.textContent.includes('does not know'));
  f.send([mk(1, 'Scylla Tyrannos')]); await settle();
  const row = lastHud(ch).rows.find((r) => r.name === 'Scylla Tyrannos')!;
  assert.equal(row.damage, 'deals omni, 40 dps; web, scram or neut');
  for (const m of ch.ofType('hud')) assert.ok(isToOverlay(m), 'the guard accepts the Scylla text');
  assert.equal(q(root, 'detail-row')[0]!.children[2]!.textContent, 'omni, 40 dps; web, scram or neut');
  assert.ok(!root.textContent.includes('does not know'), 'no unknown lines yet: no sentence');
  f.send([mk(2, 'Unheard Of Tessella'), mk(3, 'Unheard Of Tessella'), mk(4, 'Other Unknown')]); await settle();
  assert.ok(root.textContent.includes('3 lines came from NPCs this version does not know.'));
  assert.ok(!root.textContent.includes('Unheard Of') && !root.textContent.includes('Other Unknown'));
});

test('B2: the unknown-NPC sentence counts the current run of the shown client only, after its first known NPC line', async () => {
  const { f, root } = await boot();
  const K2 = 'b'.repeat(32);
  const ev = (s: number, entity: string, key = FIXTURE_KEY): GameEvent => ({ key, t: T(s), rx: T(s), kind: 'DamageIn', amount: 50, entity, entityIsPlayer: false, quality: 'hits' });
  const jump = (s: number, key = FIXTURE_KEY): GameEvent => ({ key, t: T(s), rx: T(s), kind: 'Notice', notice: 'Jump' });
  const said = (): string => /(\d+ lines? came) from NPCs this version does not know\./.exec(root.textContent)?.[1] ?? '';
  // A replayed session at the start: 400 belt-rat lines, no known NPC yet.
  f.send(Array.from({ length: 400 }, (_, k) => ev(1 + k * 0.01, 'Belt Rat'))); await settle();
  assert.equal(said(), '');
  f.send([ev(10, 'Scylla Tyrannos')]); await settle();
  assert.equal(said(), '', 'lines before the first known NPC do not count');
  f.send([ev(11, 'Belt Rat'), ev(12, 'Belt Rat')]); await settle();
  assert.equal(said(), '2 lines came');
  // A second client with its own unknown lines changes nothing of the first one's count.
  f.send(Array.from({ length: 50 }, (_, k) => ev(13 + k * 0.01, 'Belt Rat', K2))); await settle();
  assert.equal(said(), '2 lines came');
  // An end line closes the run: rats before the Jump do not carry into the next run.
  f.send([jump(20), ev(21, 'Belt Rat'), ev(22, 'Belt Rat')]); await settle();
  assert.equal(said(), '');
  f.send([ev(30, 'Scylla Tyrannos'), ev(31, 'Belt Rat')]); await settle();
  assert.equal(said(), '1 line came');
});
