// The main page against fakes: storage first, one overlay, the bus (hello, size), the visible toggle, settings to drivers and geometry,
// Reset hold, the ESI turn-on order, the board's states, row order, lifetime and cap. No live host, no live ESI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GameEvent, HotkeyResult } from '@eve-cyno/plugin-api';
import { startMain, DEBOUNCE_MS, LOG_POLL_MS, HOTKEYS, type MainApp } from '../src/pages/mainapp.js';
import { HULLS } from '../src/tables/tables.js';
import { asDoc, FDoc, FEl } from './fakedom.js';
import { ID_A, KEY_A, KEY_B, NAME_A, RETRIEVER, T0, at, noticeAt, stopAt, volleys, yieldAt } from './fixtures.js';
import { SCOPE, settle } from './fakehost.js';
import { AppClock, FakeChannel, MainFake, logChar } from './mainhost.js';

const ID_B = 90_000_002;
const KEY_C = 'c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0';

interface Rig { f: MainFake; doc: FDoc; root: FEl; ch: FakeChannel; clk: AppClock; app: MainApp }
async function boot(setup?: (f: MainFake) => void, o: { noOverlays?: boolean; noPermissions?: boolean } = {}): Promise<Rig> {
  const f = new MainFake();
  setup?.(f);
  const doc = new FDoc(), root = doc.createElement('div');
  root.setAttribute('class', 'mo-pg'); root.setAttribute('data-t', 'page');
  const ch = new FakeChannel(), clk = new AppClock();
  const host = f.host();
  if (o.noOverlays) delete host.overlays;
  if (o.noPermissions) delete host.permissions;
  const app = await startMain({ host, doc: asDoc(doc), root: root as never, channel: ch, timers: clk, now: clk.now });
  await settle();
  return { f, doc, root, ch, clk, app };
}
const q = (root: FEl, t: string): FEl[] => root.querySelectorAll(`[data-t="${t}"]`);
const one = (root: FEl, t: string): FEl => { const x = q(root, t)[0]; assert.ok(x, t); return x; };
const lastRows = (ch: FakeChannel): Array<Record<string, unknown>> => (ch.ofType('rows').at(-1)?.['rows'] as Array<Record<string, unknown>>) ?? [];
const settingsWrites = (f: MainFake): unknown[] => f.storage.sets().filter((s) => s.key === 'settings').map((s) => JSON.parse(s.json));
const mine = (key = KEY_A, id?: number, from = 0): GameEvent[] => volleys([0, 60, 120, 180, 240, 300].map((s) => s + from), { key, characterId: id });

test('the storage is read before the game log is subscribed, and the subscription asks for mining and notice with the session replay', async () => {
  const { f } = await boot();
  assert.ok(f.getsAtSubscribe > 0, 'settings were read before the subscription');
  assert.equal(f.storage.gets()[0], 'settings');
  assert.deepEqual(f.subscribed, [{ families: ['mining', 'notice'], replay: 'session' }]);
});

test('one overlay is created, click-through, with no key, and one overlay serves three characters', async () => {
  const { f } = await boot();
  f.send([...mine(KEY_A), ...mine(KEY_B), ...mine(KEY_C)]);
  await settle();
  const c = f.created();
  assert.equal(c.length, 1);
  assert.equal(c[0]!.type, 'list'); assert.equal(c[0]!.clickThrough, true);
  assert.ok(!('key' in c[0]!), 'no key');
  assert.deepEqual(c[0]!.bounds, { x: 1456, y: 96, width: 440, height: 120 }, 'top right of the work area, 24 px and 96 px in, first guess of the height');
});

test('stored settings show in the controls', async () => {
  const { root } = await boot((f) => { f.storage.data.set('settings', JSON.stringify({ v: 1, anchor: 'bl', density: 'compact', unit: 'min', tolerancePct: 40, extraWaitS: 30, widthPx: 500, offsetX: 5, offsetY: 6, visible: true })); });
  const pressed = (t: string): string[] => one(root, t).children.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent);
  assert.deepEqual(pressed('anchor'), ['Bottom left']); assert.deepEqual(pressed('density'), ['Compact']); assert.deepEqual(pressed('unit-rate'), ['m³ per minute']);
  assert.equal(one(root, 'tolerance').value, '40'); assert.equal(one(root, 'extrawait').value, '30');
  assert.equal(one(root, 'width-px').value, '500'); assert.equal(one(root, 'offset-x').value, '5'); assert.equal(one(root, 'offset-y').value, '6');
  assert.equal(one(root, 'toggle-visible').checked, true);
});

test('hello gets config, rows and state; size sets the window height; a bottom anchor grows upwards', async () => {
  const { f, ch } = await boot();
  f.send(mine());
  await settle();
  ch.posted.length = 0;
  ch.say({ t: 'hello' });
  assert.deepEqual(ch.posted.map((m) => (m as { t: string }).t), ['config', 'rows', 'state']);
  assert.deepEqual(ch.ofType('config')[0], { t: 'config', density: 'normal', unit: 'h', scheme: 'dark', opacity: 100 });
  assert.equal((ch.ofType('rows')[0]!['rows'] as unknown[]).length, 1);
  assert.deepEqual(ch.ofType('state')[0], { t: 'state', hidden: false });
  ch.say({ t: 'size', height: 200 });
  await settle();
  assert.deepEqual(f.boundsSet().at(-1), { x: 1456, y: 96, width: 440, height: 200 });
  ch.say({ t: 'size', height: 200 });
  await settle();
  assert.equal(f.boundsSet().length, 1, 'an unchanged rectangle is not set again');
  ch.say({ t: 'size', height: 5000000 }); ch.say({ t: 'bogus' }); ch.say({ t: 'size', height: 'x' });
  await settle();
  assert.equal(f.boundsSet().length, 1, 'a message the guard refuses changes nothing');
});

test('the anchor, the offsets and the width move the window; the host moving it makes the page set it again', async () => {
  const { f, root, ch, clk } = await boot();
  ch.say({ t: 'size', height: 200 }); await settle();
  one(root, 'anchor').children[2]!.fire('click'); // Bottom left
  await settle();
  assert.deepEqual(f.boundsSet().at(-1), { x: 24, y: 1040 - 96 - 200, width: 440, height: 200 });
  const w = one(root, 'width-px'); w.value = '500'; w.fire('input'); clk.advance(DEBOUNCE_MS); await settle();
  assert.equal(f.boundsSet().at(-1)!.width, 500);
  const n = f.boundsSet().length;
  f.movedHandler!({ id: 7, bounds: { x: 1, y: 1, width: 440, height: 200 } });
  await settle();
  assert.equal(f.boundsSet().length, n + 1, 'a move of the overlay is answered');
  f.movedHandler!({ id: 99, bounds: { x: 1, y: 1, width: 440, height: 200 } });
  await settle();
  assert.equal(f.boundsSet().length, n + 1, 'a move of another overlay is not');
});

test('the visible toggle updates the window, tells the overlay and stops the posting (R4); turning it on again posts rows', async () => {
  const { f, root, ch, clk } = await boot();
  f.send(mine()); await settle();
  assert.equal(clk.intervalsOf(1000), 1, 'one tick runs while a row counts seconds');
  const tg = one(root, 'toggle-visible');
  tg.checked = false; tg.fire('change'); await settle();
  assert.deepEqual(f.overlayCalls.at(-1), { m: 'update', p: { id: 7, visible: false } });
  assert.deepEqual(ch.ofType('state').at(-1), { t: 'state', hidden: true });
  assert.equal(clk.intervalsOf(1000), 0, 'no tick while hidden');
  assert.deepEqual(settingsWrites(f).at(-1) && (settingsWrites(f).at(-1) as { visible: boolean }).visible, false);
  const before = ch.posted.length;
  f.send(mine(KEY_A, undefined, 400)); await settle();
  assert.equal(ch.posted.length, before, 'a hidden overlay gets nothing');
  tg.checked = true; tg.fire('change'); await settle();
  assert.deepEqual(f.overlayCalls.at(-1), { m: 'update', p: { id: 7, visible: true } });
  assert.deepEqual(ch.ofType('state').at(-1), { t: 'state', hidden: false });
  assert.ok(ch.ofType('rows').length > 0 && ch.posted.length > before);
  assert.equal(clk.intervalsOf(1000), 1);
});

test('the tick posts rows once a second only while a row counts seconds', async () => {
  const { f, ch, clk } = await boot();
  f.send(mine()); await settle();
  const n = ch.ofType('rows').length;
  clk.fireIntervals(1000); clk.fireIntervals(1000);
  assert.equal(ch.ofType('rows').length, n + 2);
  f.send([noticeAt(at(310), 'Undock')]); await settle();
  assert.equal(clk.intervalsOf(1000), 0, 'a no-data row has no seconds counter: the tick is cleared');
});

test('a number field is debounced and written once; a bad value shows the stored one again; settings are clamped', async () => {
  const { f, root, clk } = await boot();
  const tol = one(root, 'tolerance');
  for (const v of ['4', '40', '400']) { tol.value = v; tol.fire('input'); clk.advance(DEBOUNCE_MS - 1); }
  await settle();
  assert.equal(settingsWrites(f).length, 0, 'nothing written while typing');
  clk.advance(1); await settle();
  assert.equal(settingsWrites(f).length, 1);
  assert.equal((settingsWrites(f)[0] as { tolerancePct: number }).tolerancePct, 100, 'clamped to 10-100');
  tol.value = ''; tol.fire('change');
  assert.equal(tol.value, '100', 'the stored value comes back');
  tol.value = '30'; tol.fire('change'); await settle();
  assert.equal((settingsWrites(f).at(-1) as { tolerancePct: number }).tolerancePct, 30, 'a change applies at once');
  assert.equal(clk.pendingTimeouts(), 0);
});

test('tolerance and extra wait reach the drivers: with extra wait 0 a silent row turns Stalled that stayed Mining with 150 s', async () => {
  const { f, root, ch, clk } = await boot();
  f.send(mine()); await settle();
  clk.advance(400 * 1000 + 800);
  clk.fireIntervals(1000);
  assert.equal(lastRows(ch)[0]!['state'], 'mining', 'the default extra wait of 150 s keeps it Mining 100 s after the last volley');
  const ex = one(root, 'extrawait'); ex.value = '0'; ex.fire('change'); await settle();
  assert.equal(lastRows(ch)[0]!['state'], 'stalled');
  const tol = one(root, 'tolerance'); tol.value = '100'; tol.fire('change'); await settle();
  assert.equal(lastRows(ch)[0]!['state'], 'mining', 'a tolerance of 100 % keeps the 60 s cycle Mining 100 s after the last volley');
});

test('Reset hold writes resetT (the driver time) for that key only, and is off for a character with no row', async () => {
  const { f, root } = await boot((h) => { h.logChars = [logChar(KEY_B)]; });
  f.send(mine(KEY_A, ID_A)); await settle();
  const rows = q(root, 'char-row');
  assert.equal(rows.length, 2);
  const btn = (r: FEl): FEl => r.querySelector('[data-t="reset-hold"]')!;
  assert.equal(btn(rows[1]!).disabled, true, 'the log lists a character that has not mined');
  assert.equal(btn(rows[0]!).disabled, false);
  btn(rows[0]!).fire('click'); await settle();
  const rec = f.storage.value(`char:${KEY_A}`) as { resetT: number };
  assert.ok(rec.resetT >= at(300) && rec.resetT <= at(310), String(rec.resetT));
  assert.equal(f.storage.value(`char:${KEY_B}`), undefined);
});

// The Orca switch and the bulk button are found by their board hooks (data-t orca and reset-all-but-orca).
const orcaSwitch = (row: FEl): FEl => { const xs = q(row, 'orca'); assert.equal(xs.length, 1, 'one orca switch per row'); return xs[0]!; };
const bulkReset = (root: FEl): FEl => { const b = one(root, 'reset-all-but-orca'); assert.equal(b.textContent, 'Reset all but Hauler/Command'); return b; };
const resetTOf = (f: MainFake, key: string): number | undefined => (f.storage.value(`char:${key}`) as { resetT?: number } | undefined)?.resetT;

test('the Orca switch is off by default, writes the marker for that key only, and turns off again', async () => {
  const { f, root } = await boot();
  f.send([...mine(KEY_A, ID_A), ...mine(KEY_B, ID_B)]); await settle();
  const rows = q(root, 'char-row');
  assert.equal(rows.length, 2);
  assert.equal(orcaSwitch(rows[0]!).checked, false);
  const sw = orcaSwitch(rows[1]!);
  sw.checked = true; sw.fire('change'); await settle();
  assert.deepEqual(f.storage.value(`char:${KEY_B}`), { v: 1, orca: true });
  assert.equal(f.storage.value(`char:${KEY_A}`), undefined);
  assert.equal(orcaSwitch(q(root, 'char-row')[1]!).checked, true, 'the rebuilt row shows the marker');
  const sw2 = orcaSwitch(q(root, 'char-row')[1]!);
  sw2.checked = false; sw2.fire('change'); await settle();
  assert.equal(f.storage.value(`char:${KEY_B}`), undefined, 'an unmarked record with nothing else is removed');
});

test('Reset all but Orca with no character marked resets every row that has mined, and its title says so', async () => {
  const { f, root } = await boot((h) => { h.logChars = [logChar(KEY_C)]; });
  const b0 = bulkReset(root);
  assert.equal(b0.disabled, true, 'no row has mined yet');
  f.send([...mine(KEY_A, ID_A), ...mine(KEY_B, ID_B), noticeAt(at(305), 'Undock', { key: KEY_C })]); await settle();
  const b = bulkReset(root);
  assert.equal(b.disabled, false);
  assert.equal(b.getAttribute('title'), 'No character is marked Hauler/Command: resets the hold of every character in the table');
  b.fire('click'); await settle();
  for (const k of [KEY_A, KEY_B]) { const t = resetTOf(f, k); assert.ok(t !== undefined && t >= at(300) && t <= at(310), `${k}: ${String(t)}`); }
  assert.equal(f.storage.value(`char:${KEY_C}`), undefined, 'a character with a log line but no mining cycle is left alone, as its own Reset hold is off');
});

test('Reset all but Orca leaves a character marked Orca untouched and resets the others', async () => {
  const { f, root } = await boot((h) => { h.storage.data.set(`char:${KEY_B}`, JSON.stringify({ v: 1, orca: true })); });
  f.send([...mine(KEY_A, ID_A), ...mine(KEY_B, ID_B), ...mine(KEY_C)]); await settle();
  const b = bulkReset(root);
  assert.equal(b.getAttribute('title'), 'Resets the hold of every character in the table except those marked Hauler/Command');
  b.fire('click'); await settle();
  assert.ok(resetTOf(f, KEY_A) !== undefined && resetTOf(f, KEY_C) !== undefined);
  assert.deepEqual(f.storage.value(`char:${KEY_B}`), { v: 1, orca: true }, 'the Orca keeps its estimate');
});

test('Reset all but Orca is disabled when every row that has mined is marked Orca', async () => {
  const { f, root } = await boot((h) => {
    h.storage.data.set(`char:${KEY_A}`, JSON.stringify({ v: 1, orca: true }));
    h.storage.data.set(`char:${KEY_B}`, JSON.stringify({ v: 1, orca: true }));
  });
  f.send([...mine(KEY_A, ID_A), ...mine(KEY_B, ID_B)]); await settle();
  assert.deepEqual(q(root, 'reset-hold').map((r) => r.disabled), [false, false], 'each row can still be reset on its own');
  const b = bulkReset(root);
  assert.equal(b.disabled, true);
  b.fire('click'); await settle();
  assert.deepEqual(f.storage.value(`char:${KEY_A}`), { v: 1, orca: true });
  assert.deepEqual(f.storage.value(`char:${KEY_B}`), { v: 1, orca: true });
});

test('the hull pick is stored, sizes the hold, and a hull from the select shows in the table', async () => {
  const { f, root, ch } = await boot();
  f.send(mine()); await settle();
  assert.equal(lastRows(ch)[0]!['hull'], false);
  const sel = one(root, 'hull-select');
  assert.equal(sel.children[0]!.textContent, 'Pick a hull');
  assert.equal(sel.children.length, 1 + HULLS.length, 'every hull of the table, by name');
  assert.deepEqual(sel.children.slice(1).map((o) => o.textContent), HULLS.map((h) => h.name));
  sel.value = String(RETRIEVER); sel.fire('change'); await settle();
  assert.deepEqual(f.storage.value(`char:${KEY_A}`), { v: 1, hull: RETRIEVER });
  assert.equal(lastRows(ch)[0]!['hull'], true);
  assert.match(String(lastRows(ch)[0]!['holdPct']), /^~\d+%$/);
  assert.match(one(root, 'char-row').querySelector('.mo-cap')!.textContent, /^~ 27,500 m³ est\.$/);
});

test('turning ESI on writes the switch before permissions.request, once; the request names the one scope', async () => {
  const seen: unknown[] = [];
  const { f, root } = await boot((h) => {
    h.grant = { granted: {}, declined: {} }; h.request = 'hold';
    h.onRequest = () => { seen.push(h.storage.value(`char:${KEY_A}`)); };
  });
  f.send(mine(KEY_A, ID_A)); await settle();
  const sw = one(root, 'esi-use');
  assert.equal(sw.disabled, false);
  sw.checked = true; sw.fire('change'); await settle();
  assert.deepEqual(seen, [{ v: 1, esi: true }], 'the switch was in storage when the request went out');
  const reqs = f.calls.filter((c) => c.ns === 'permissions' && c.m === 'request');
  assert.equal(reqs.length, 1);
  assert.deepEqual((reqs[0] as { p: unknown }).p, { esi: [SCOPE] });
  assert.equal(f.esiCalls().length, 0, 'no ESI call before the answer');
});

test('with the item granted the switch reads the ship; a hull outside the table is "Hull not set"; the ESI hull shows with its tag', async () => {
  const { f, root, ch } = await boot((h) => { h.ship.set(ID_A, [{ ship_type_id: RETRIEVER }].map((b) => ({ status: 200, body: b, pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false }))); });
  f.send(mine(KEY_A, ID_A)); await settle();
  const sw = one(root, 'esi-use'); sw.checked = true; sw.fire('change'); await settle();
  assert.equal(f.esiCalls().length, 1);
  assert.equal(f.esiCalls()[0]!.path, `/characters/${ID_A}/ship`);
  const row = one(root, 'char-row');
  assert.match(row.textContent, /Retriever ESI/);
  assert.equal(row.querySelector('[data-t="hull-select"]'), null, 'ESI is in use: no pick');
  assert.equal(lastRows(ch)[0]!['hull'], true);
  sw.checked = false; sw.fire('change'); await settle();
  assert.equal(f.storage.value(`char:${KEY_A}`) === undefined || (f.storage.value(`char:${KEY_A}`) as { esi?: true }).esi === undefined, true);
  assert.notEqual(one(root, 'char-row').querySelector('[data-t="hull-select"]'), null);
});

test('an ESI type outside the hull table gives no hold: "Hull not set"', async () => {
  const { f, root, ch } = await boot((h) => { h.ship.set(ID_A, [{ status: 200, body: { ship_type_id: 587 }, pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false }]); });
  f.send(mine(KEY_A, ID_A)); await settle();
  const sw = one(root, 'esi-use'); sw.checked = true; sw.fire('change'); await settle();
  assert.equal(lastRows(ch)[0]!['hull'], false);
  assert.equal(lastRows(ch)[0]!['holdNote'], 'Hull not set');
  assert.match(one(root, 'char-row').textContent, /no mining hull/);
});

test('a declined request puts the switch back and says so; the ESI block is shown once', async () => {
  const { f, root } = await boot((h) => { h.grant = { granted: {}, declined: {} }; h.request = 'declined'; });
  f.send(mine(KEY_A, ID_A)); await settle();
  const sw = one(root, 'esi-use'); sw.checked = true; sw.fire('change'); await settle();
  assert.equal(one(root, 'esi-use').checked, false);
  assert.match(one(root, 'char-row').textContent, /ESI was not allowed/);
  const again = one(root, 'esi-use'); again.checked = true; again.fire('change'); await settle();
  assert.equal(one(root, 'esi-use').checked, false, 'a second decline puts the switch back too');
  assert.equal(q(root, 'esi-permission').length, 1);
  assert.equal(one(root, 'esi-allow').disabled, false, 'it can still be allowed from the block');
  one(root, 'esi-allow').fire('click'); await settle();
  assert.equal(f.calls.filter((c) => c.ns === 'permissions' && c.m === 'request').length, 3, 'two switch attempts and one Allow');
});

test('the character with no characterId has no ESI switch to use', async () => {
  const { f, root } = await boot();
  f.send(mine(KEY_A)); await settle();
  assert.equal(one(root, 'esi-use').disabled, true);
  assert.match(one(root, 'char-row').textContent, /ESI needs a character signed in/);
});

// ---- the board: the states of the built main page ----------------------------------------------------------------------------------

const ESI_HELP = 'The install prompt offers this permission as an optional row, switched on by default. If you switched it off there, Allow asks again. It is asked once for the whole plugin, never per character; the plugin then reads the ship type only for the characters you turn on in the table. You can decline: the hull pick keeps working. Allowing it gives the plugin no other access.';

test('the empty table is the head row and the board\'s line, data-t characters-empty, inside the characters table', async () => {
  const { f, root } = await boot();
  const table = one(root, 'characters');
  assert.equal(table.children.length, 2);
  assert.equal(table.children[0]!.hasAttribute('data-head'), true);
  const empty = one(root, 'characters-empty');
  assert.ok(empty.parent === table, 'a direct child of .mo-tbl (the board\'s .mo-tbl > .mo-lede rule)'); // never assert.equal on fake nodes: a failing diff walks the cycle
  assert.equal(empty.tag, 'p');
  assert.equal(empty.className, 'mo-lede');
  assert.equal(empty.textContent, 'No character yet. A character appears here when a game log shows a mining cycle.');
  f.send(mine(KEY_A, ID_A)); await settle();
  assert.equal(q(root, 'characters-empty').length, 0, 'a character row replaces the line');
});

test('a token without the scope: the note, the Re-authorise button (data-t esi-reauth) opens the host\'s dialog; a dialog that fails says so', async () => {
  const { f, root } = await boot((h) => { h.ship.set(ID_A, [{ throws: 'not_permitted' }]); });
  f.send(mine(KEY_A, ID_A)); await settle();
  const sw = one(root, 'esi-use'); sw.checked = true; sw.fire('change'); await settle();
  assert.equal(one(root, 'char-row').querySelector('.mo-src')!.children.find((e) => e.tag === 'small')!.textContent, 'ESI needs this character signed in again.');
  const b = one(root, 'esi-reauth');
  assert.equal(b.tag, 'button'); assert.equal(b.className, 'mo-btn'); assert.equal(b.getAttribute('type'), 'button');
  assert.equal(b.textContent, 'Re-authorise');
  b.fire('click'); await settle();
  assert.deepEqual(f.calls.filter((c) => c.ns === 'characters' && c.m === 'open').map((c) => (c as { p: unknown }).p), [{ characterId: ID_A, reauth: true }]);
  f.open = { throws: 'unavailable' };
  one(root, 'esi-reauth').fire('click'); await settle();
  assert.match(one(root, 'char-row').textContent, /The sign-in dialog could not be opened\./);
  assert.equal(q(root, 'esi-reauth').length, 1, 'the button stays while the token lacks the scope');
});

// Regression (0.1.0): the note of a failed read said "your pick is used", but with the switch on and the item granted the ESI hull is the
// only hull (ship.ts hullFor), so the row had no hold estimate. The pick applies only once the switch is off.
test('ESI on and granted but no ship type (any failure): no hold estimate, the pick unused, and the note says so; switched off, the pick applies', async () => {
  const { f, root, ch } = await boot(); // granted; no answer for the character: esi.get fails with not_found
  f.send(mine(KEY_A, ID_A)); await settle();
  const sel = one(root, 'hull-select'); sel.value = String(RETRIEVER); sel.fire('change'); await settle();
  const sw = one(root, 'esi-use'); sw.checked = true; sw.fire('change'); await settle();
  const row = one(root, 'char-row');
  assert.equal(row.querySelector('.mo-src')!.children.find((e) => e.tag === 'small')!.textContent, 'ESI gave no ship type: no hold estimate. Turn the switch off to use your pick.');
  assert.equal(row.querySelector('.mo-cap')!.textContent, '–', 'no hold figure: the pick is not used');
  assert.equal(lastRows(ch)[0]!['hull'], false);
  assert.equal(q(root, 'esi-reauth').length, 0, 'a failure other than the scope gets no Re-authorise');
  const off = one(root, 'esi-use'); off.checked = false; off.fire('change'); await settle();
  assert.equal(one(root, 'char-row').querySelector('.mo-cap')!.textContent, '~ 27,500 m³ est.', 'the switch off: the pick sizes the hold');
  assert.equal(lastRows(ch)[0]!['hull'], true);
});

test('the ESI block: the board\'s help text, and the chip and the Allow button in their four states', async () => {
  const block = async (setup?: (f: MainFake) => void, o: { noPermissions?: boolean } = {}): Promise<[string, string | null, string, boolean]> => {
    const { root } = await boot(setup, o);
    assert.equal(one(root, 'esi-permission').querySelector('.mo-help')!.textContent, ESI_HELP);
    const chip = one(root, 'esi-state'), allow = one(root, 'esi-allow');
    return [chip.textContent, chip.getAttribute('data-s'), allow.textContent, allow.disabled];
  };
  assert.deepEqual(await block((h) => { h.grant = 'hold'; }), ['Checking', 'warn', 'Allow', true]);
  assert.deepEqual(await block(), ['Asked once', 'on', 'Allowed', true]);
  assert.deepEqual(await block((h) => { h.grant = { granted: {}, declined: {} }; }), ['Not allowed', 'warn', 'Allow', false]);
  assert.deepEqual(await block(undefined, { noPermissions: true }), ['Not available', 'warn', 'Allow', true]);
});

test('the bar chip: Overlay on, Overlay off while hidden, Overlay not available without the overlays namespace', async () => {
  const chip = (root: FEl): [string, string | null] => { const c = one(root, 'state-chip'); return [c.textContent, c.getAttribute('data-s')]; };
  const { root } = await boot();
  assert.deepEqual(chip(root), ['Overlay on', 'on']);
  const tg = one(root, 'toggle-visible'); tg.checked = false; tg.fire('change'); await settle();
  assert.deepEqual(chip(root), ['Overlay off', 'warn']);
  assert.deepEqual(chip((await boot(undefined, { noOverlays: true })).root), ['Overlay not available', 'warn']);
});

test('row order follows the vault, then first yield; names come from the labels module', async () => {
  const { f, ch } = await boot((h) => { h.vault = [{ id: ID_B, name: 'Pilot Beta' }, { id: ID_A, name: NAME_A }]; });
  f.send([...mine(KEY_C), ...mine(KEY_A, ID_A), ...mine(KEY_B, ID_B)]); await settle();
  assert.deepEqual(lastRows(ch).map((r) => r['label']), ['Pilot Beta', NAME_A, 'Client 3']);
});

test('at most 64 rows', async () => {
  const { f, ch } = await boot();
  const key = (i: number): string => i.toString(16).padStart(32, 'a');
  f.send(Array.from({ length: 70 }, (_, i) => yieldAt(at(i), 100, 'Veldspar', { key: key(i) }))); await settle();
  assert.equal(lastRows(ch).length, 64);
  assert.equal(ch.ofType('rows').length > 0 && (ch.ofType('rows').at(-1)!['rows'] as unknown[]).length, 64);
});

test('a no-data row goes when the game log no longer lists its key, a full hold stays; the log is read once a minute', async () => {
  const { f, ch, clk } = await boot((h) => { h.logChars = [logChar(KEY_A)]; });
  f.send([...mine(KEY_A), noticeAt(at(310), 'Undock')]); await settle();
  assert.equal(lastRows(ch)[0]!['state'], 'nodata');
  assert.equal(clk.intervalsOf(LOG_POLL_MS), 1);
  clk.fireIntervals(LOG_POLL_MS); await settle();
  assert.equal(lastRows(ch).length, 1, 'still listed');
  f.logChars = [];
  clk.fireIntervals(LOG_POLL_MS); await settle();
  assert.equal(lastRows(ch).length, 0);
  assert.equal(ch.ofType('rows').at(-1)!['logFound'], false);
});

test('logFound follows gamelog.characters()', async () => {
  const { ch } = await boot((h) => { h.logChars = [logChar(KEY_A)]; });
  assert.equal(ch.ofType('rows').at(-1)?.['logFound'], true);
});

test('the theme sets the --mo-* variables and data-scheme, and the overlay gets the scheme', async () => {
  const { f, doc, root, ch } = await boot();
  assert.equal(doc.documentElement.style.getPropertyValue('--mo-bg'), '#222222');
  assert.equal(root.getAttribute('data-scheme'), 'dark');
  f.themeHandler!({ ...f.theme0, scheme: 'light' }); await settle();
  assert.equal(root.getAttribute('data-scheme'), 'light');
  assert.equal(ch.ofType('config').at(-1)!['scheme'], 'light');
});

test('without the overlays namespace the chip says so and nothing is created', async () => {
  const { f, root } = await boot(undefined, { noOverlays: true });
  assert.equal(f.created().length, 0);
  assert.equal(one(root, 'state-chip').textContent, 'Overlay not available');
  assert.equal(one(root, 'state-chip').getAttribute('data-s'), 'warn');
});

test('the table is built again only when what it shows changes (no rebuild per message, R2)', async () => {
  const { f, root, clk } = await boot();
  f.send(mine(KEY_A, ID_A)); await settle();
  const row = one(root, 'char-row');
  f.send(mine(KEY_A, ID_A, 400)); clk.fireIntervals(1000); clk.fireIntervals(1000); await settle();
  assert.equal(one(root, 'char-row'), row, 'the same element after more messages');
  const sel = one(root, 'hull-select'); sel.value = String(RETRIEVER); sel.fire('change'); await settle();
  assert.notEqual(one(root, 'char-row'), row, 'a pick changes what the table shows');
});

test('no name, character id or ship name goes to storage or to the bus rows', async () => {
  const { f, ch } = await boot((h) => { h.vault = [{ id: ID_A, name: NAME_A }]; });
  f.send(mine(KEY_A, ID_A)); await settle();
  const text = JSON.stringify(f.storage.sets());
  assert.ok(!text.includes(NAME_A) && !text.includes(String(ID_A)));
  assert.ok(!JSON.stringify(ch.ofType('rows')).includes(String(ID_A)));
});

// ---- after the replay: the page clock -----------------------------------------------------------------------------------------------
// cynod replays the newest Gamelog of every character at any age. After the replay a key with no live line is read at this PC's clock
// minus the lowest lag of the keys with a live line (the PC clock when none has one), not at its newest replayed line.

const WEEK_S = 7 * 86_400;
/** Six replayed volleys of key, 60 s apart, the last at second `last` (the clock starts at second 0). */
const replayedTo = (last: number, key = KEY_A): GameEvent[] => volleys([-300, -240, -180, -120, -60, 0].map((s) => s + last), { key, replay: true, rx: T0 });
const rowOf = (ch: FakeChannel, key: string): Record<string, unknown> | undefined => lastRows(ch).find((r) => r['key'] === key);

test('after the replay: a week-old replay of yields is a No data row, silent 10 min, with no tick; unlisted, the row goes', async () => {
  const { f, ch, clk } = await boot((h) => { h.logChars = [logChar(KEY_A)]; });
  f.send([...replayedTo(-WEEK_S), ...replayedTo(-WEEK_S, KEY_B)], true); await settle();
  assert.equal(rowOf(ch, KEY_A)?.['state'], 'nodata');
  assert.equal(rowOf(ch, KEY_A)?.['cycle'], 'silent 10 min');
  assert.equal(rowOf(ch, KEY_B), undefined, 'the game log does not list it: the no-data row goes');
  assert.equal(clk.intervalsOf(1000), 0);
});

test('after the replay: a week-old replay that ends in Hold full is a No data row, not Hold full, with no tick', async () => {
  const { f, ch, clk } = await boot((h) => { h.logChars = [logChar(KEY_A)]; });
  f.send([...replayedTo(-WEEK_S), stopAt(at(-WEEK_S), 'HoldFull', { replay: true, rx: T0 })], true); await settle();
  assert.equal(rowOf(ch, KEY_A)?.['state'], 'nodata');
  assert.equal(clk.intervalsOf(1000), 0);
});

test('after the replay: a miner already stalled when the page restarts shows Stalled', async () => {
  const { f, ch, clk } = await boot();
  f.send(replayedTo(-300), true); await settle();   // the last line 300 s ago, past its deadline of 228 s
  assert.equal(rowOf(ch, KEY_A)?.['state'], 'stalled');
  assert.equal(clk.intervalsOf(1000), 1, 'a Stalled row counts seconds');
});

test('after the replay: a fresh replay still shows its state at the page clock', async () => {
  const { f, ch } = await boot();
  f.send(replayedTo(-30), true); await settle();
  assert.equal(rowOf(ch, KEY_A)?.['state'], 'mining');
  assert.equal(rowOf(ch, KEY_A)?.['cycle'], '30 s / 60 s');
});

test('during the replay a key is read at its newest replayed line; the page clock starts with the end of the replay', async () => {
  const { f, ch } = await boot();
  f.send(replayedTo(-300)); await settle();
  assert.equal(rowOf(ch, KEY_A)?.['state'], 'mining');
  f.send([], true); await settle();
  assert.equal(rowOf(ch, KEY_A)?.['state'], 'stalled');
});

test('after the replay: the page clock is this PC\'s clock minus the lowest lag of the keys with a live line', async () => {
  const { f, ch, clk } = await boot();
  f.send(replayedTo(-150), true); await settle();
  assert.equal(rowOf(ch, KEY_A)?.['state'], 'mining');
  // Live lines: this PC is 100 s behind the log by KEY_B's line and 20 s ahead by KEY_C's; the lowest lag, -100 s, wins.
  f.send([yieldAt(at(100), 100, 'Veldspar', { key: KEY_B, rx: T0 }), yieldAt(at(-20), 100, 'Veldspar', { key: KEY_C, rx: T0 })]); await settle();
  clk.advance(50_000); clk.fireIntervals(1000); await settle();
  // KEY_A at the page clock: its last line + 150 + 50 + 100 s, past its deadline (228 s); +200 s by the PC clock alone, +180 s by -20 s.
  assert.equal(rowOf(ch, KEY_A)?.['state'], 'stalled');
});

test('after the replay: a PC clock ahead of the log by a live key\'s lag is taken off (a key with no live line has no lag of its own)', async () => {
  const { f, ch, clk } = await boot();
  f.send(replayedTo(-100), true); await settle();
  // This PC is 100 s ahead of the log by KEY_B's live line.
  f.send([yieldAt(at(-100), 100, 'Veldspar', { key: KEY_B, rx: T0 })]); await settle();
  clk.advance(150_000); clk.fireIntervals(1000); await settle();
  // KEY_A at the page clock: its last line + 150 s, before its deadline (228 s); +250 s by the PC clock alone.
  assert.equal(rowOf(ch, KEY_A)?.['state'], 'mining');
});

test('after the replay: the one-minute poll reads an unlisted replayed row at the page clock: a stop goes once it is 10 minutes old', async () => {
  const { f, ch, clk } = await boot();
  f.send([...replayedTo(-300), stopAt(at(-300), 'AsteroidDepleted', { replay: true, rx: T0 })], true); await settle();
  assert.equal(rowOf(ch, KEY_A)?.['state'], 'stopped');
  assert.equal(clk.intervalsOf(1000), 0, 'a Stopped row counts no seconds');
  clk.advance(6 * 60_000);
  clk.fireIntervals(LOG_POLL_MS); await settle();
  assert.equal(rowOf(ch, KEY_A), undefined);
});

// ---- the tick and the page DOM --------------------------------------------------------------------------------------------------------

test('the tick stops while the overlay window is closed or not available: nothing draws the rows', async () => {
  const { f, clk } = await boot();
  f.send(mine()); await settle();
  assert.equal(clk.intervalsOf(1000), 1);
  f.closedHandler!({ id: 7, reason: 'closed' }); await settle();
  assert.equal(clk.intervalsOf(1000), 0, 'closed');
  f.send(mine(KEY_A, undefined, 400)); await settle();
  assert.equal(clk.intervalsOf(1000), 0, 'still closed');
  const none = await boot(undefined, { noOverlays: true });
  none.f.send(mine()); await settle();
  assert.equal(none.clk.intervalsOf(1000), 0, 'not available');
});

test('a tick with nothing new for the page writes nothing to its DOM (R2): the chips and the segment buttons keep their attributes', async () => {
  const { f, doc, clk } = await boot();
  f.send(mine()); await settle();
  clk.fireIntervals(1000); await settle();
  const w = doc.writes;
  clk.fireIntervals(1000); clk.fireIntervals(1000); await settle();
  assert.equal(doc.writes, w);
});

// ---- hotkeys ----------------------------------------------------------------------------------------------------------------
const CHORD_O = 'Control+Alt+Shift+O', CHORD_H = 'Control+Alt+Shift+H', CHORD_P = 'Control+Alt+Shift+P';
const withChords = (toggle: string, reset: string) => (f: MainFake): void => { f.storage.data.set('settings', JSON.stringify({ v: 2, chordToggle: toggle, chordReset: reset })); };
const chip = (root: FEl, id: 'toggle' | 'reset'): FEl => one(root, `chord-state-${id}`);
type Id = 'toggle' | 'reset';
/** A keydown as the browser gives it for Control+Alt+Shift+<letter>, or the given modifiers. */
const key = (letter: string, o: Record<string, unknown> = {}): Record<string, unknown> => ({ key: letter, code: `Key${letter.toUpperCase()}`, ctrlKey: true, altKey: true, shiftKey: true, metaKey: false, repeat: false, ...o });
const press = (r: Rig, init: Record<string, unknown>): ReturnType<FDoc['fireDoc']> => r.doc.fireDoc('keydown', init);
const startRec = async (r: Rig, id: Id): Promise<void> => { one(r.root, `chord-record-${id}`).fire('click'); await settle(); };
/** Record: click the button, press the keys; the chord is stored and registered at once. */
async function recordChord(r: Rig, id: Id, letter: string): Promise<void> { await startRec(r, id); press(r, key(letter)); await settle(); }

test('a fresh install has no chord: both hotkeys read None with a Record button, nothing is registered and both chips read Off', async () => {
  const { f, root } = await boot();
  assert.equal(f.registered.length, 0);
  for (const id of ['toggle', 'reset'] as const) {
    assert.equal(chip(root, id).textContent, 'Off');
    assert.equal(chip(root, id).getAttribute('data-s'), 'off');
    assert.equal(one(root, `chord-record-${id}`).textContent, 'Record');
    assert.equal(one(root, `chord-record-${id}`).getAttribute('class'), 'mo-btn');
    assert.equal(q(root, `chord-${id}`).length, 0);
    assert.equal(q(root, `chord-remove-${id}`).length, 0);
  }
  assert.equal(root.querySelectorAll('.mo-none').map((n) => n.textContent).join(), 'None,None');
  assert.equal(q(root, 'chord-help-toggle').length + q(root, 'chord-help-reset').length, 0);
});

test('the Hotkeys section sits after Overlay window with the board hooks and labels, and has no text field', async () => {
  const { root } = await boot();
  const heads = root.querySelectorAll('.mo-h').map((h) => h.textContent);
  assert.deepEqual(heads.slice(0, 2), ['Overlay window', 'Hotkeys']);
  for (const id of ['toggle', 'reset']) for (const t of ['chord-input-', 'chord-set-']) assert.equal(q(root, t + id).length, 0, t + id);
  assert.equal(root.querySelectorAll('.mo-txt').length, 0, 'the typed field is gone');
  assert.ok(root.textContent.includes('The same as the Show the overlay switch. Nothing is sent to the game.'));
  assert.ok(root.textContent.includes('The same as the button under the table. Nothing is sent to the game.'));
});

test('Record shows the capture chip (data-state recording, role status) in place of the chip; only that hotkey records', async () => {
  const r = await boot();
  await startRec(r, 'toggle');
  const cap = one(r.root, 'chord-capture-toggle');
  assert.equal(cap.getAttribute('class'), 'mo-chord');
  assert.equal(cap.getAttribute('data-state'), 'recording');
  assert.equal(cap.getAttribute('role'), 'status');
  assert.equal(cap.textContent, 'Press a key combination. Esc cancels.');
  assert.equal(q(r.root, 'chord-state-toggle').length, 0, 'no state chip while recording');
  assert.equal(q(r.root, 'chord-record-toggle').length, 0);
  assert.equal(q(r.root, 'chord-capture-reset').length, 0);
  assert.equal(one(r.root, 'chord-record-reset').textContent, 'Record');
  await startRec(r, 'reset');
  assert.equal(q(r.root, 'chord-capture-toggle').length, 0, 'starting the other recording ends the first');
  assert.equal(one(r.root, 'chord-capture-reset').textContent, 'Press a key combination. Esc cancels.');
});

test('the next accepted keydown is stored and registered at once, with a clear label; the chord, its remove button and Change show', async () => {
  const r = await boot();
  await recordChord(r, 'toggle', 'o');
  const { f, root } = r;
  assert.deepEqual(f.registered.at(-1)!.map((b) => [b.id, b.label, b.chord]), [['toggle-overlay', 'Mining: Show or hide overlay', CHORD_O]]);
  assert.equal((settingsWrites(f).at(-1) as { chordToggle: string }).chordToggle, CHORD_O);
  const c = one(root, 'chord-toggle');
  assert.equal(c.getAttribute('class'), 'mo-chord');
  assert.equal(c.getAttribute('data-state'), null);
  assert.equal((c.firstChild as { data: string }).data, CHORD_O);
  const x = one(root, 'chord-remove-toggle');
  assert.equal(x.getAttribute('class'), 'mo-x');
  assert.equal(x.getAttribute('aria-label'), `Remove ${CHORD_O}`);
  assert.equal(x.textContent, '\u00d7');
  assert.equal(one(root, 'chord-record-toggle').textContent, 'Change');
  assert.equal(chip(root, 'toggle').textContent, 'Registered');
  assert.equal(chip(root, 'toggle').getAttribute('data-s'), 'on');
  assert.equal(q(root, 'chord-capture-toggle').length, 0, 'recording ended');
  assert.equal(chip(root, 'reset').textContent, 'Off');
  await recordChord(r, 'reset', 'h');
  assert.deepEqual(f.registered.at(-1)!.map((b) => [b.id, b.chord]), [['toggle-overlay', CHORD_O], ['reset-all-but-hauler', CHORD_H]], 'one call holds both chords');
  assert.equal((settingsWrites(f).at(-1) as { chordReset: string }).chordReset, CHORD_H);
});

test('stored chords are registered when the page starts and shown as chips', async () => {
  const { f, root } = await boot(withChords(CHORD_O, CHORD_H));
  assert.equal(f.registered.length, 1);
  assert.deepEqual(f.registered[0]!.map((b) => [b.id, b.chord]), [['toggle-overlay', CHORD_O], ['reset-all-but-hauler', CHORD_H]]);
  assert.equal((one(root, 'chord-toggle').firstChild as { data: string }).data, CHORD_O);
  assert.equal(chip(root, 'reset').textContent, 'Registered');
});

test('Change replaces the chord: the new one is registered, the old one gone', async () => {
  const r = await boot(withChords(CHORD_O, ''));
  assert.equal(one(r.root, 'chord-record-toggle').textContent, 'Change');
  await recordChord(r, 'toggle', 'p');
  assert.deepEqual(r.f.registered.at(-1)!.map((b) => b.chord), [CHORD_P]);
  assert.equal((settingsWrites(r.f).at(-1) as { chordToggle: string }).chordToggle, CHORD_P);
  assert.equal((one(r.root, 'chord-toggle').firstChild as { data: string }).data, CHORD_P);
});

test('the remove button unbinds that hotkey: chip Off, None and Record again, the other one stays registered', async () => {
  const { f, root } = await boot(withChords(CHORD_O, CHORD_H));
  one(root, 'chord-remove-toggle').fire('click'); await settle();
  assert.deepEqual(f.registered.at(-1)!.map((b) => b.id), ['reset-all-but-hauler']);
  assert.equal((settingsWrites(f).at(-1) as { chordToggle: string }).chordToggle, '');
  assert.equal(chip(root, 'toggle').textContent, 'Off');
  assert.equal(one(root, 'chord-record-toggle').textContent, 'Record');
  assert.equal(q(root, 'chord-toggle').length, 0);
  assert.equal(chip(root, 'reset').textContent, 'Registered');
  one(root, 'chord-remove-reset').fire('click'); await settle();
  assert.deepEqual(f.registered.at(-1), [], 'the last one releases everything');
  assert.equal(chip(root, 'reset').textContent, 'Off');
});

test('Esc cancels the recording and keeps the old chord: nothing stored, the old set registered again', async () => {
  const r = await boot(withChords(CHORD_O, ''));
  const writes = settingsWrites(r.f).length;
  await startRec(r, 'toggle');
  const e = press(r, { key: 'Escape', code: 'Escape', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, repeat: false });
  await settle();
  assert.equal(e.defaultPrevented, true);
  assert.equal(q(r.root, 'chord-capture-toggle').length, 0);
  assert.equal((one(r.root, 'chord-toggle').firstChild as { data: string }).data, CHORD_O);
  assert.deepEqual(r.f.registered.at(-1)!.map((b) => b.chord), [CHORD_O]); assert.equal(settingsWrites(r.f).length, writes);
  await startRec(r, 'reset');
  press(r, { key: 'Escape', code: 'Escape', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, repeat: false });
  assert.equal(one(r.root, 'chord-record-reset').textContent, 'Record', 'an unbound hotkey stays unbound');
});

test('losing focus (window blur) or a click elsewhere cancels the recording; a click on the Record button of the other hotkey moves it', async () => {
  const r = await boot(withChords(CHORD_O, ''));
  await startRec(r, 'toggle');
  r.doc.defaultView.fire('blur');
  assert.equal(q(r.root, 'chord-capture-toggle').length, 0, 'blur');
  assert.equal((one(r.root, 'chord-toggle').firstChild as { data: string }).data, CHORD_O);
  await startRec(r, 'toggle');
  r.doc.fireDoc('click', { target: one(r.root, 'toggle-visible') });
  assert.equal(q(r.root, 'chord-capture-toggle').length, 0, 'click elsewhere');
  await startRec(r, 'toggle');
  r.doc.fireDoc('click', { target: one(r.root, 'chord-capture-toggle') });
  assert.equal(q(r.root, 'chord-capture-toggle').length, 1, 'a click on the capture chip itself does not end it');
  press(r, key('p'));
  assert.deepEqual(r.f.registered.at(-1)!.map((b) => b.chord), [CHORD_P], 'still recording after those clicks');
});

test('a modifier alone, an auto-repeat, the Windows key and a key outside the grammar are ignored: still recording, nothing stored', async () => {
  const r = await boot();
  await startRec(r, 'toggle');
  const writes = settingsWrites(r.f).length;
  for (const init of [
    { key: 'Control', code: 'ControlLeft', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, repeat: false },
    key('o', { repeat: true }), key('o', { metaKey: true }), key(',', { code: 'Comma' }), key(' ', { code: 'Space' }),
  ]) press(r, init);
  await settle();
  assert.equal(q(r.root, 'chord-capture-toggle').length, 1);
  assert.equal(settingsWrites(r.f).length, writes); assert.equal(r.f.registered.length, 0);
});

test('while recording every key is swallowed (default and propagation stopped); with no recording the page keeps its keys', async () => {
  const r = await boot();
  const idle = press(r, key('o'));
  assert.equal(idle.defaultPrevented, false); assert.equal(idle.stopped, false);
  await settle();
  assert.equal(r.f.registered.length, 0, 'a key with no recording stores nothing');
  await startRec(r, 'toggle');
  const e = press(r, key('o', { repeat: true }));
  assert.equal(e.defaultPrevented, true); assert.equal(e.stopped, true);
});

test('a registered hotkey that is pressed while recording does nothing (the recording owns the keys)', async () => {
  const r = await boot(withChords(CHORD_O, CHORD_H));
  await startRec(r, 'reset');
  const calls = r.f.overlayCalls.length;
  r.f.press('toggle-overlay'); r.f.press('reset-all-but-hauler'); await settle();
  assert.equal(r.f.overlayCalls.length, calls);
  press(r, key('p')); await settle();
  r.f.press('toggle-overlay'); await settle();
  assert.deepEqual(r.f.overlayCalls.at(-1), { m: 'update', p: { id: 7, visible: false } }, 'after the recording the hotkey works again');
});

test('a chord that is already the other hotkey\u2019s is refused with the Used-by chip and the board help (state duplicate, not taken); nothing is stored', async () => {
  const r = await boot(withChords(CHORD_O, ''));
  const writes = settingsWrites(r.f).length;
  await recordChord(r, 'reset', 'o');
  assert.equal(chip(r.root, 'reset').textContent, 'Used by Show or hide overlay');
  assert.equal(chip(r.root, 'reset').getAttribute('data-s'), 'warn');
  assert.equal(one(r.root, 'chord-help-reset').textContent, 'Record another chord; the other hotkey keeps this one.');
  assert.equal(q(r.root, 'chord-reset').length, 0);
  assert.deepEqual(r.f.registered.at(-1)!.map((b) => b.chord), [CHORD_O], 'the duplicate is never sent; the other hotkey is registered again after the release');
  assert.equal(settingsWrites(r.f).length, writes);
  await recordChord(r, 'reset', 'h');
  assert.equal(chip(r.root, 'reset').textContent, 'Registered');
  assert.equal(q(r.root, 'chord-help-reset').length, 0, 'the help row is gone');
});

const BINDS = (toggle: string, reset: string): Array<[string, string]> => ([['toggle-overlay', toggle], ['reset-all-but-hauler', reset]] as Array<[string, string]>).filter((x) => x[1] !== '');
const sets = (r: Rig): Array<Array<[string, string]>> => r.f.registered.map((l) => l.map((b) => [b.id, b.chord] as [string, string]));
const ESC = { key: 'Escape', code: 'Escape', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, repeat: false };

test('recording releases the registered hotkeys; Esc, blur and a click elsewhere register the old set again; switching the recording makes no call', async () => {
  const r = await boot(withChords(CHORD_O, CHORD_H));
  assert.equal(r.f.registered.length, 1);
  await startRec(r, 'toggle');
  assert.deepEqual(sets(r).slice(1), [[]], 'the grab is released while a hotkey records');
  await startRec(r, 'reset');
  assert.equal(r.f.registered.length, 2, 'moving the recording to the other hotkey makes no call');
  press(r, ESC); await settle();
  assert.deepEqual(sets(r).slice(2), [BINDS(CHORD_O, CHORD_H)]);
  assert.equal(chip(r.root, 'toggle').textContent, 'Registered');
  await startRec(r, 'toggle'); r.doc.defaultView.fire('blur'); await settle();
  assert.deepEqual(sets(r).slice(3), [[], BINDS(CHORD_O, CHORD_H)], 'blur');
  await startRec(r, 'toggle'); r.doc.fireDoc('click', { target: one(r.root, 'toggle-visible') }); await settle();
  assert.deepEqual(sets(r).slice(5), [[], BINDS(CHORD_O, CHORD_H)], 'click elsewhere');
});

test('a capture stores and registers the new set once after the release', async () => {
  const r = await boot(withChords(CHORD_O, CHORD_H));
  await startRec(r, 'toggle'); press(r, key('p')); await settle();
  assert.deepEqual(sets(r).slice(1), [[], BINDS(CHORD_P, CHORD_H)]);
  assert.equal(chip(r.root, 'toggle').textContent, 'Registered');
  assert.equal(chip(r.root, 'reset').textContent, 'Registered');
});

test('recording the chord that is stored registers it again after the release', async () => {
  const r = await boot(withChords(CHORD_O, ''));
  await recordChord(r, 'toggle', 'o');
  assert.deepEqual(sets(r).slice(1), [[], BINDS(CHORD_O, '')]);
  assert.equal(chip(r.root, 'toggle').textContent, 'Registered');
});

test('a fresh install makes no register call around a recording', async () => {
  const r = await boot();
  await startRec(r, 'toggle'); press(r, ESC); await settle();
  await startRec(r, 'reset'); r.doc.defaultView.fire('blur'); await settle();
  assert.equal(r.f.registered.length, 0);
});

test('a refused chord (duplicate or invalid) after a release registers the old set again', async () => {
  const r = await boot(withChords(CHORD_O, CHORD_H));
  await recordChord(r, 'reset', 'o');
  assert.deepEqual(sets(r).slice(1), [[], BINDS(CHORD_O, CHORD_H)]);
  assert.equal(chip(r.root, 'reset').textContent, 'Used by Show or hide overlay');
});

test('a duplicate refusal ends when the other hotkey\u2019s chord changes or is removed', async () => {
  const a = await boot(withChords(CHORD_O, ''));
  await recordChord(a, 'reset', 'o');
  assert.equal(chip(a.root, 'reset').textContent, 'Used by Show or hide overlay');
  await recordChord(a, 'toggle', 'p');
  assert.equal(chip(a.root, 'reset').textContent, 'Off', 'the other hotkey changed');
  const b = await boot(withChords(CHORD_O, ''));
  await recordChord(b, 'reset', 'o');
  one(b.root, 'chord-remove-toggle').fire('click'); await settle();
  assert.equal(chip(b.root, 'reset').textContent, 'Off', 'the other hotkey was removed');
});

test('a refusal on a hotkey with a stored chord hides that chord\u2019s state only while it lasts', async () => {
  const r = await boot(withChords(CHORD_O, CHORD_H));
  await recordChord(r, 'reset', 'o');
  assert.equal(chip(r.root, 'reset').textContent, 'Used by Show or hide overlay');
  assert.deepEqual(sets(r).at(-1), BINDS(CHORD_O, CHORD_H), 'the stored chord is registered all along');
  await recordChord(r, 'toggle', 'p');
  assert.equal(chip(r.root, 'reset').textContent, 'Registered', 'the stored chord shows its registered state again');
});

test('the refusal help line is hidden while that hotkey records and comes back after Esc', async () => {
  const r = await boot(withChords(CHORD_O, ''));
  await recordChord(r, 'reset', 'o');
  assert.equal(q(r.root, 'chord-help-reset').length, 1);
  await startRec(r, 'reset');
  assert.equal(q(r.root, 'chord-help-reset').length, 0);
  press(r, ESC); await settle();
  assert.equal(q(r.root, 'chord-help-reset').length, 1);
});

test('F13 pressed with an empty code is recorded from the key name', async () => {
  const r = await boot();
  await startRec(r, 'toggle');
  press(r, { key: 'F13', code: '', ctrlKey: true, altKey: true, shiftKey: true, metaKey: false, repeat: false }); await settle();
  assert.equal((one(r.root, 'chord-toggle').firstChild as { data: string }).data, 'Control+Alt+Shift+F13');
});

test('after Esc and after a capture the focus is on the Record or Change button of that hotkey', async () => {
  const r = await boot();
  await startRec(r, 'reset'); press(r, ESC); await settle();
  assert.equal(r.doc.activeElement, one(r.root, 'chord-record-reset'));
  r.doc.activeElement = null;
  await startRec(r, 'toggle'); press(r, key('k')); await settle();
  assert.equal(r.doc.activeElement, one(r.root, 'chord-record-toggle'));
  assert.equal(one(r.root, 'chord-record-toggle').textContent, 'Change');
});

test('the duplicate refusal names the other hotkey by symmetry: the toggle shows Used by Reset all but Hauler/Command', async () => {
  const r = await boot(withChords('', CHORD_O));
  await recordChord(r, 'toggle', 'o');
  assert.equal(chip(r.root, 'toggle').textContent, 'Used by Reset all but Hauler/Command');
  assert.equal(one(r.root, 'chord-help-toggle').textContent, 'Record another chord; the other hotkey keeps this one.');
});

test('a taken chord shows the chip and the help under its field, only for that hotkey', async () => {
  const r = await boot((h) => { h.hotkeyAnswer = (b) => (b.id === 'toggle-overlay' ? { ok: false, reason: 'taken' } : {}); });
  await recordChord(r, 'toggle', 'o');
  await recordChord(r, 'reset', 'h');
  assert.equal(chip(r.root, 'toggle').textContent, 'Taken by another program');
  assert.equal(chip(r.root, 'toggle').getAttribute('data-s'), 'warn');
  assert.equal(one(r.root, 'chord-help-toggle').textContent, 'Record another chord, or use the Show the overlay switch.');
  assert.equal(chip(r.root, 'reset').textContent, 'Registered');
  assert.equal(q(r.root, 'chord-help-reset').length, 0);
  assert.deepEqual(sets(r), [[['toggle-overlay', CHORD_O]], [], [['toggle-overlay', CHORD_O], ['reset-all-but-hauler', CHORD_H]]], 'one call per recorded chord, the second one after the release');
});

test('the other refusals map to the board chips: refused, unsupported, waiting for the desktop', async () => {
  const cases: Array<[Partial<HotkeyResult>, string, string]> = [
    [{ ok: false, reason: 'os_refused' }, 'The system refused it', 'Use the Show the overlay switch instead.'],
    [{ ok: false, reason: 'unsupported' }, 'Not supported on this desktop', 'Use the Show the overlay switch instead.'],
    [{ ok: true, path: 'portal', assigned: false }, 'Waiting for the desktop to assign it', "Confirm it in the desktop's shortcut dialog, or use the Show the overlay switch."],
  ];
  for (const [answer, chipText, helpText] of cases) {
    const r = await boot((h) => { h.hotkeyAnswer = () => answer; });
    await recordChord(r, 'toggle', 'o');
    assert.equal(chip(r.root, 'toggle').textContent, chipText);
    assert.equal(one(r.root, 'chord-help-toggle').textContent, helpText);
  }
});

test('a stored chord that is not valid reads as empty', async () => {
  const { f, root } = await boot(withChords('nonsense++', CHORD_H));
  assert.deepEqual(f.registered[0]!.map((b) => b.id), ['reset-all-but-hauler']);
  assert.equal(q(root, 'chord-toggle').length, 0);
  assert.equal(one(root, 'chord-record-toggle').textContent, 'Record');
});

test('the toggle hotkey shows and hides the overlay like the switch, keeping the stored setting in step', async () => {
  const { f, root } = await boot(withChords(CHORD_O, CHORD_H));
  f.press('toggle-overlay'); await settle();
  assert.deepEqual(f.overlayCalls.at(-1), { m: 'update', p: { id: 7, visible: false } });
  assert.equal((settingsWrites(f).at(-1) as { visible: boolean }).visible, false);
  assert.equal(one(root, 'toggle-visible').checked, false, 'the switch follows');
  f.press('toggle-overlay'); await settle();
  assert.deepEqual(f.overlayCalls.at(-1), { m: 'update', p: { id: 7, visible: true } });
  assert.equal(one(root, 'toggle-visible').checked, true);
});

test('the reset hotkey does what Reset all but Hauler/Command does: resets the unmarked rows that have mined, leaves the marked one', async () => {
  const { f } = await boot((h) => { withChords(CHORD_O, CHORD_H)(h); h.storage.data.set(`char:${KEY_B}`, JSON.stringify({ v: 1, orca: true })); });
  f.send([...mine(KEY_A, ID_A), ...mine(KEY_B, ID_B)]); await settle();
  f.press('reset-all-but-hauler'); await settle();
  const t = resetTOf(f, KEY_A);
  assert.ok(t !== undefined && t >= at(300) && t <= at(310), String(t));
  assert.deepEqual(f.storage.value(`char:${KEY_B}`), { v: 1, orca: true });
});

test('the reset hotkey with nothing to reset writes nothing', async () => {
  const { f } = await boot((h) => { h.logChars = [logChar(KEY_C)]; });
  const before = f.storage.sets().length;
  f.press('reset-all-but-hauler'); await settle();
  assert.equal(f.storage.sets().length, before);
});

test('a hotkey press with an unknown id, or none, does nothing', async () => {
  const { f } = await boot();
  f.send(mine(KEY_A, ID_A)); await settle();
  const calls = f.overlayCalls.length, writes = f.storage.sets().length;
  f.press('nope'); f.pressedHandler!(undefined as never); await settle();
  assert.equal(f.overlayCalls.length, calls); assert.equal(f.storage.sets().length, writes);
});

test('the per-character switch reads Hauler/Command with a matching aria-label, and still stores orca', async () => {
  const { f, root } = await boot();
  f.send(mine(KEY_A, ID_A)); await settle();
  const row = q(root, 'char-row')[0]!;
  const sw = orcaSwitch(row);
  assert.ok(sw.getAttribute('aria-label')!.startsWith('Hauler/Command: '));
  assert.ok(!row.textContent.includes('Orca or hauler'));
  assert.ok(row.textContent.includes('Hauler/Command'));
  sw.checked = true; sw.fire('change'); await settle();
  assert.deepEqual(f.storage.value(`char:${KEY_A}`), { v: 1, orca: true });
});

test('every hotkey label fits the host limit of 40 characters', () => {
  assert.equal(HOTKEYS.length, 2);
  for (const x of HOTKEYS) assert.ok([...x.label].length <= 40, `${x.label}: ${[...x.label].length}`);
});
