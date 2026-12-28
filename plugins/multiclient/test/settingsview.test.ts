// The Label section of the settings view against a fake host and a fake DOM (no Electron): the background rows, their disabled state and their edits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MainApp, type ChannelLike } from '../src/app/app.js';
import { mountSettings } from '../src/pages/settings-view.js';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function rig() {
  const store = new Map<string, unknown>();
  const ch: ChannelLike = { postMessage() {}, onmessage: null, close() {} };
  const eve = {
    storage: {
      get: async ({ key }: Any) => (store.has(key) ? JSON.parse(JSON.stringify(store.get(key))) : null),
      set: async ({ key, value }: Any) => { store.set(key, JSON.parse(JSON.stringify(value))); return true; },
      keys: async () => [...store.keys()], delete: async ({ key }: Any) => store.delete(key),
    },
    settings: { get: async () => ({}), onChanged() {} },
    windows: { subscribe: async () => true, list: async () => [], displays: async () => [], onChanged() {}, onActiveChanged() {}, onDisplaysChanged() {} },
    overlays: { create: async () => ({}), close: async () => true, raise: async () => true, update: async () => true, onClosed() {}, onMoved() {} },
    hotkeys: { register: async ({ bindings }: Any) => bindings.map((b: Any) => ({ id: b.id, chord: b.chord, ok: true })), list: async () => [], clear: async () => true, onPressed() {} },
  };
  const app = new MainApp(eve as Any, { channel: ch, debounceMs: 10 });
  await app.start();
  const on: Record<string, (e: Any) => void> = {};
  const root: Any = {
    html: '', attrs: {} as Record<string, string>, style: { setProperty() {} },
    set innerHTML(v: string) { this.html = v; }, get innerHTML() { return this.html; },
    addEventListener(t: string, f: (e: Any) => void) { on[t] = f; }, setAttribute() {}, removeAttribute() {}, contains: () => false, querySelector: () => null, querySelectorAll: () => [],
  };
  (globalThis as Any).document = { activeElement: null, addEventListener() {}, documentElement: { style: { setProperty() {} } } };
  mountSettings(root, { app, eve: {}, linux: true });
  await sleep(5);
  const field = (t: string): string => new RegExp(`<input[^>]*data-t="${t}"[^>]*>`).exec(root.html)?.[0] ?? '';
  const change = async (t: string, value: string): Promise<void> => { on.change({ target: { getAttribute: () => t, value } }); await sleep(30); };
  return { app, root, field, change };
}

test('the Label section has the background colour and opacity rows after the label colour, with the default values', async () => {
  const r = await rig();
  const html: string = r.root.html;
  assert.ok(html.indexOf('data-t="label-color"') < html.indexOf('data-t="label-bg"'));
  assert.ok(html.indexOf('data-t="label-bg"') < html.indexOf('data-t="label-bg-opacity"'));
  assert.ok(html.indexOf('data-t="label-bg-opacity"') < html.indexOf('data-t="label-font"'));
  assert.match(r.field('label-bg'), /type="color" value="#04060a"/);
  assert.match(r.field('label-bg-opacity'), /type="range" min="0" max="100" value="92"/);
  assert.match(html, /<b>Label background<\/b>/);
  assert.match(html, /<b>Label background opacity<\/b><span class="mc-sub">0 % makes the band transparent\.<\/span>/);
  assert.match(html, /data-t="label-bg-opacity"[^>]*><span class="mc-val">92%<\/span>/);
  assert.doesNotMatch(r.field('label-bg'), /disabled/);
  assert.doesNotMatch(r.field('label-bg-opacity'), /disabled/);
});

test('both rows are disabled when the label is off', async () => {
  const r = await rig();
  const p = JSON.parse(JSON.stringify(r.app.store.profile()));
  p.label.show = false;
  await r.app.store.setProfile(p);
  await sleep(30);
  assert.match(r.field('label-bg'), /disabled/);
  assert.match(r.field('label-bg-opacity'), /disabled/);
  assert.match(r.root.html, /data-state="disabled"><div class="mc-lbl"><b>Label background<\/b>/);
});

test('an edit of the colour and of the opacity reaches the stored profile; the opacity clamps to 0..100', async () => {
  const r = await rig();
  await r.change('label-bg', '#102030');
  assert.equal(r.app.store.profile().label.bg, '#102030');
  await r.change('label-bg-opacity', '0');
  assert.equal(r.app.store.profile().label.bgOpacity, 0);
  await r.change('label-bg-opacity', '140');
  assert.equal(r.app.store.profile().label.bgOpacity, 100);
  await r.change('label-bg-opacity', '37');
  assert.equal(r.app.store.profile().label.bgOpacity, 37);
  assert.match(r.field('label-bg'), /value="#102030"/);
  assert.match(r.field('label-bg-opacity'), /value="37"/);
});

// ---- the Fenris footer (board-legal-footers-2026-11-10, frame L-MC) ----------------------------------------------------------------------------------------------
const LEGAL_TEXT = 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.';
const FOOTER = `<footer class="mc-legal" role="contentinfo">${LEGAL_TEXT}</footer>`;

test('legal: .mc-root ends with one footer.mc-legal after .mc-body, with role=contentinfo and the exact text, and again after a redraw', async () => {
  const r = await rig();
  const html: string = r.root.html;
  assert.equal(html.split('<footer').length - 1, 1, 'one footer');
  assert.ok(html.endsWith(`</div>${FOOTER}`), 'the footer follows .mc-body and ends the root');
  assert.ok(html.indexOf('class="mc-body"') < html.indexOf('<footer'));
  // a redraw after a profile change builds the whole root again: still one footer, still last
  const p = JSON.parse(JSON.stringify(r.app.store.profile()));
  p.label.show = false;
  await r.app.store.setProfile(p);
  await sleep(30);
  assert.equal((r.root.html as string).split('<footer').length - 1, 1);
  assert.ok((r.root.html as string).endsWith(FOOTER));
});

// ---- Character groups from EVE-Cyno (board-host-groups-2026-11-06) -------------------------------------------------
// Synthetic names only: 'Test Pilot n' is KEYS[n-1] and host id 2000 + n.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultProfile } from '../src/logic/profile.js';
import { K } from '../src/logic/storekeys.js';
import type { LinkedOverride } from '../src/logic/types.js';
import { KEYS } from './fixtures.js';
import { FEl, FRoot } from './fakedom.js';
import { LIMITS } from '../src/logic/limits.js';

const boardText = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'design', 'board-host-groups-2026-11-06.html'), 'utf8');
const boardLines = boardText.split('\n').filter((l) => l.startsWith('<section class="bd-board">'));
const pk = (n: number): string => KEYS[n - 1];
const entry = (host: string, name: string, o: Partial<LinkedOverride> = {}): LinkedOverride => ({ host, name, order: [], forward: [], backward: [], ...o });
const hostGroup = (id: string, name: string, ...pilots: number[]) => ({ id, name, characterIds: pilots.map((n) => 2000 + n) });
const SECTION = /<section class="mc-sec" data-t="sec-hostgroups">.*?<\/section>/gs;
const stripOffline = (s: string): string => s.replace(/ data-state="offline"/g, ''); // the board leaves it off the Not running member of a linked group; the view has it as an own group does (same CSS)

interface HOpts { extra?: string[]; hk?: (bindings: Any[]) => Any; anon?: boolean; newer?: boolean; namespace?: boolean; groups?: ReturnType<typeof hostGroup>[]; failRead?: boolean; linked?: LinkedOverride[]; online?: number[]; remembered?: number[]; skip?: number[]; own?: boolean; displays?: { x: number; y: number; width: number; height: number; primary?: boolean }[]; regions?: { id: string; name: string; rect: { x: number; y: number; width: number; height: number } }[]; regionOf?: Record<string, string>; locked?: boolean }
async function hrig(o: HOpts = {}) {
  const online = o.online ?? [3, 4];
  const remembered = o.remembered ?? [3, 4, 5];
  const p = defaultProfile('p1', 'Main');
  if (o.own) p.groups = [{ id: 'g1', name: 'Miners', members: [pk(2), pk(1)], forward: ['Control+Alt+X'], backward: ['Control+Alt+Z'], includeLogin: false }];
  if ((o.linked ?? []).length > 0) p.linked = o.linked;
  if (o.regions !== undefined) p.regions = o.regions;
  if (o.regionOf !== undefined) p.regionOf = o.regionOf;
  if (o.locked === true) p.locked = true;
  const store = new Map<string, unknown>([[K.index, { v: 1, ids: ['p1'] }], [K.active, 'p1'], [K.profile('p1'), JSON.parse(JSON.stringify(o.newer ? { ...p, v: 2 } : p))], [K.names, Object.fromEntries(remembered.map((n) => [pk(n), `Test Pilot ${n}`]))]]);
  const chars = { failGroups: o.failRead === true, groups: o.groups ?? [], calls: 0 };
  const everyone = [...new Set((o.groups ?? []).flatMap((g) => g.characterIds))].map((id) => ({ id, name: `Test Pilot ${id - 2000}` }));
  const eve: Any = {
    storage: {
      get: async ({ key }: Any) => (store.has(key) ? JSON.parse(JSON.stringify(store.get(key))) : null),
      set: async ({ key, value }: Any) => { store.set(key, JSON.parse(JSON.stringify(value))); return true; },
      keys: async () => [...store.keys()], delete: async ({ key }: Any) => store.delete(key),
    },
    settings: { get: async () => ({}), onChanged() {} },
    windows: { subscribe: async () => true, list: async () => online.map((n, i) => ({ id: i + 1, kind: 'client', key: pk(n), ...(o.anon ? {} : { character: `Test Pilot ${n}` }), characterId: 2000 + n, active: false, minimized: false, bounds: { x: 0, y: 0, width: 640, height: 400 } })), displays: async () => (o.displays ?? []).map((d, i) => ({ id: i + 1, bounds: d, workArea: d, scaleFactor: 1, primary: d.primary === true })), onChanged() {}, onActiveChanged() {}, onDisplaysChanged() {} },
    overlays: { create: async () => ({ id: 50, type: 'x', key: 'k', bounds: { x: 0, y: 0, width: 384, height: 216 }, visible: true }), close: async () => true, raise: async () => true, update: async () => true, onClosed() {}, onMoved() {}, setBounds: async () => true },
    hotkeys: { register: async ({ bindings }: Any) => (o.hk !== undefined ? o.hk(bindings) : bindings.map((b: Any) => ({ id: b.id, chord: b.chord, ok: true }))), list: async () => [], clear: async () => true, onPressed() {} },
  };
  if (o.extra !== undefined) eve.windows.extraClasses = async () => [...o.extra as string[]];
  if (o.namespace !== false) eve.characters = { groups: async () => { chars.calls++; if (chars.failGroups) throw Object.assign(new Error('x'), { code: 'unavailable' }); return chars.groups.map((g) => ({ ...g })); }, list: async () => everyone };
  const unref: Any = { set: (f: () => void, ms: number) => { const t = setTimeout(f, ms); t.unref(); return t; }, clear: (t: Any) => { clearTimeout(t); } }; // the read backoff must not keep the test process alive
  const ch: Any = { postMessage() {}, onmessage: null, close() {} };
  const app = new MainApp(eve, { channel: ch as ChannelLike, debounceMs: 10, timers: unref });
  await app.start();
  for (const n of o.skip ?? []) app.toggleSkipKey(pk(n));
  const root = new FRoot();
  const on = root.on;
  const docOn: Record<string, (e: Any) => void> = {};
  (globalThis as Any).document = { activeElement: null, addEventListener: (t: string, f: (e: Any) => void) => { docOn[t] = f; }, documentElement: { style: { setProperty() {} } }, createElement: (tag: string) => new FEl(tag) };
  mountSettings(root as Any, { app, eve: o.displays === undefined && o.extra === undefined ? {} : { windows: eve.windows }, linux: true });
  const settle = (): Promise<void> => sleep(40);
  await settle();
  const section = (): string => root.innerHTML.match(SECTION)?.[0] ?? '';
  const groups = (): FEl[] => root.querySelectorAll('[data-t="group"]');
  /** The nth own group is 0 when `own`; the linked ones follow. */
  const g = (n: number): FEl => groups()[n];
  const find = (scope: FEl, t: string, nth = 0): FEl => { const e = scope.querySelectorAll(`[data-t="${t}"]`)[nth]; assert.ok(e, `${t} #${nth}`); return e; };
  const click = async (e: FEl): Promise<void> => { on.click({ target: e }); await settle(); };
  const profile = (): Any => app.store.profile();
  const stored = (): Any => JSON.parse(JSON.stringify(app.store.profile().linked ?? null));
  return { app, root, chars, section, groups, g, find, click, settle, on, docOn, say: (m: Any) => { ch.onmessage?.({ data: m }); }, profile, stored, html: (): string => root.innerHTML };
}
const MINING = [hostGroup('g4', 'Mining fleet', 3, 4, 5)];
const MINING_ENTRY = entry('g4', 'Mining fleet', { order: [pk(3), pk(5), pk(4)], forward: ['Control+Alt+C'], backward: ['Control+Alt+V'] });
const OLD_ENTRY = entry('g2', 'Old scouts', { forward: ['Control+Alt+B'], backward: ['Control+Alt+N'] });

test('the section after Cycle groups is the board frame: a reordered live group and a dormant one, byte for byte (but the offline mark)', async () => {
  const r = await hrig({ groups: MINING, linked: [MINING_ENTRY, OLD_ENTRY], skip: [4], own: true });
  const fromBoard = boardLines[0].match(SECTION)?.[0];
  assert.ok(fromBoard, 'the board section');
  assert.equal(stripOffline(r.section()), stripOffline(fromBoard));
  assert.ok(r.html().indexOf('data-t="sec-groups"') < r.html().indexOf('data-t="sec-hostgroups"') && r.html().indexOf('data-t="sec-hostgroups"') < r.html().indexOf('data-t="sec-statuses"'));
  assert.ok(r.html().includes('<p>Each group has its own members, order and next/previous hotkeys. A hotkey switches one client per press. Groups made in EVE-Cyno are listed below.</p>'));
});

test('a linked group: disabled name, no Delete, no member remove, no add select, the members note; a dormant group has its head badge, Forget, its note and the one unknown-members line', async () => {
  const r = await hrig({ groups: MINING, linked: [MINING_ENTRY, OLD_ENTRY] });
  const [live, gone] = [r.g(0), r.g(1)];
  assert.match(r.find(live, 'group-name').attrs.disabled ?? 'x', /^$/);
  for (const grp of [live, gone]) {
    assert.equal(grp.querySelectorAll('[data-t="group-delete"]').length, 0);
    assert.equal(grp.querySelectorAll('[data-t="member-remove"]').length, 0);
    assert.equal(grp.querySelectorAll('[data-t="member-add"]').length, 0);
    assert.ok(grp.querySelector('[data-t="group-name"]')?.disabled);
  }
  assert.equal(live.querySelectorAll('[data-t="hostgroup-members-note"]').length, 1);
  assert.equal(live.querySelectorAll('[data-t="hostgroup-gone"]').length, 0);
  assert.equal(gone.querySelectorAll('[data-t="hostgroup-gone"]').length, 1);
  assert.equal(gone.querySelectorAll('[data-t="hostgroup-forget"]').length, 1);
  assert.equal(gone.querySelectorAll('[data-t="hostgroup-gone-note"]').length, 1);
  assert.equal(gone.querySelectorAll('[data-t="member"]').length, 0);
  assert.equal(gone.querySelectorAll('[data-t="hostgroup-members-unknown"]').length, 1);
  assert.equal(gone.querySelectorAll('[data-t="hostgroup-members-note"]').length, 0);
  assert.equal(gone.querySelectorAll('[data-t="hostgroup-order-reset"]').length, 0);
  assert.deepEqual(gone.querySelectorAll('[data-t="chord"]').map((c) => c.attrs['data-bid']), ['h.g2.f0', 'h.g2.b0']);
});

test('Use the EVE-Cyno order shows only when the order differs; it deletes an entry with no chords and keeps the chords of one that has them', async () => {
  const same = await hrig({ groups: MINING, linked: [entry('g4', 'Mining fleet', { order: [pk(3), pk(4), pk(5)], forward: ['Control+Alt+C'] })] });
  assert.equal(same.g(0).querySelectorAll('[data-t="hostgroup-order-reset"]').length, 0, 'an order equal to the host order');
  const none = await hrig({ groups: MINING });
  assert.equal(none.g(0).querySelectorAll('[data-t="hostgroup-order-reset"]').length, 0, 'no entry');

  const bare = await hrig({ groups: MINING, linked: [entry('g4', 'Mining fleet', { order: [pk(5), pk(3), pk(4)] })] });
  await bare.click(bare.find(bare.g(0), 'hostgroup-order-reset'));
  assert.equal(bare.stored(), null, 'the entry is gone and linked is absent');

  const keeps = await hrig({ groups: MINING, linked: [MINING_ENTRY] });
  await keeps.click(keeps.find(keeps.g(0), 'hostgroup-order-reset'));
  assert.deepEqual(keeps.stored(), [entry('g4', 'Mining fleet', { forward: ['Control+Alt+C'], backward: ['Control+Alt+V'] })]);
  assert.equal(keeps.g(0).querySelectorAll('[data-t="hostgroup-order-reset"]').length, 0);
});

test('Forget group deletes the override and the group leaves the list', async () => {
  const r = await hrig({ groups: MINING, linked: [MINING_ENTRY, OLD_ENTRY] });
  await r.click(r.find(r.g(1), 'hostgroup-forget'));
  assert.deepEqual(r.stored()?.map((e: Any) => e.host), ['g4']);
  assert.equal(r.groups().length, 1);
});

test('move up and down write the entry order (the first move creates the entry); a move back to the host order deletes it again', async () => {
  const r = await hrig({ groups: MINING });
  const names = (): string[] => r.g(0).querySelectorAll('[data-t="member"]').map((m) => m.querySelector('[data-t="member-handle"]')?.attrs['aria-label'] ?? '');
  assert.deepEqual(names(), ['Drag to reorder Test Pilot 3', 'Drag to reorder Test Pilot 4', 'Drag to reorder Test Pilot 5']);
  const ups = (): FEl[] => r.g(0).querySelectorAll('[data-t="member-up"]');
  const downs = (): FEl[] => r.g(0).querySelectorAll('[data-t="member-down"]');
  assert.ok(ups()[0].disabled && downs()[2].disabled && !ups()[1].disabled);
  await r.click(downs()[0]); // 3 down: 4, 3, 5
  assert.deepEqual(r.stored(), [entry('g4', 'Mining fleet', { order: [pk(4), pk(3), pk(5)] })]);
  assert.deepEqual(names(), ['Drag to reorder Test Pilot 4', 'Drag to reorder Test Pilot 3', 'Drag to reorder Test Pilot 5']);
  await r.click(ups()[1]); // 3 up again: the host order
  assert.equal(r.stored(), null);
});

test('dragging a handle writes the entry order the same way', async () => {
  const r = await hrig({ groups: MINING });
  const handle = r.g(0).querySelectorAll('[data-t="member-handle"]')[0];
  r.on.pointerdown({ target: handle, button: 0, preventDefault() {} });
  assert.equal(r.root.querySelectorAll('[data-state="dragging"]').length, 1);
  r.docOn.pointermove({ clientY: 100 }); // below the last row
  r.docOn.pointerup({});
  await r.settle();
  assert.deepEqual(r.stored(), [entry('g4', 'Mining fleet', { order: [pk(4), pk(5), pk(3)] })]);
});

test('record a chord on a linked group: data-bid h.<host>.f<i>, the entry is created with the name, and removing the last chord deletes it', async () => {
  const r = await hrig({ groups: MINING });
  await r.click(r.find(r.g(0), 'chord-record', 0));
  r.docOn.keydown({ key: 'c', code: 'KeyC', ctrlKey: true, altKey: true, shiftKey: false, metaKey: false, repeat: false, preventDefault() {}, stopPropagation() {} });
  await r.settle();
  assert.deepEqual(r.stored(), [entry('g4', 'Mining fleet', { forward: ['Control+Alt+C'] })]);
  assert.deepEqual(r.g(0).querySelectorAll('[data-t="chord"]').map((c) => c.attrs['data-bid']), ['h.g4.f0']);
  await r.click(r.find(r.g(0), 'chord-remove'));
  assert.equal(r.stored(), null);
});

test('Use the suggested keys on a linked group sets both directions; the row is gone once a chord exists', async () => {
  const r = await hrig({ groups: MINING });
  await r.click(r.find(r.g(0), 'group-suggest'));
  const e = r.stored()?.[0];
  assert.equal(e.forward.length, 1);
  assert.equal(e.backward.length, 1);
  assert.equal(r.g(0).querySelectorAll('[data-t="group-suggest"]').length, 0);
});

test('no Characters permission: the lock state and nothing else, equal to the board', async () => {
  const r = await hrig({ namespace: false });
  const boardNo = boardLines[2].match(SECTION)?.[0];
  assert.equal(r.section(), boardNo);
  assert.equal(r.groups().length, 0);
});

test('granted with no group visible: the empty state of the board', async () => {
  const r = await hrig({ groups: [] });
  assert.equal(r.section(), boardLines[2].match(SECTION)?.[1]);
});

test('read failed with nothing cached: the error box with Retry, then each stored entry by its stored name with its chords, no badge, no Forget, no note', async () => {
  const r = await hrig({ failRead: true, linked: [entry('g4', 'Mining fleet', { forward: ['Control+Alt+C'], backward: ['Control+Alt+V'] })] });
  assert.equal(r.section(), boardLines[2].match(SECTION)?.[2]);
  const grp = r.g(0);
  for (const t of ['hostgroup-gone', 'hostgroup-forget', 'hostgroup-gone-note', 'member', 'hostgroup-order-reset']) assert.equal(grp.querySelectorAll(`[data-t="${t}"]`).length, 0, t);
  assert.equal(grp.querySelectorAll('[data-t="hostgroup-members-unknown"]').length, 1);
  assert.deepEqual(grp.querySelectorAll('[data-t="chord-remove"]').length, 2);
  const calls = r.chars.calls;
  await r.click(r.find(r.root, 'hostgroups-retry'));
  assert.ok(r.chars.calls > calls, 'Retry reads again');
});

test('read failed with a cached list: the hostgroups-res line above the last list, which stays live', async () => {
  const r = await hrig({ groups: MINING });
  assert.equal(r.root.querySelectorAll('[data-t="hostgroups-res"]').length, 0);
  r.chars.failGroups = true;
  r.app.hostGroups.retry();
  await r.settle();
  const res = r.find(r.root, 'hostgroups-res');
  assert.equal(res.attrs['data-state'], 'err');
  assert.equal(res.textContent, 'Character groups could not be read just now; this is the last list.');
  assert.equal(r.g(0).querySelectorAll('[data-t="member"]').length, 3);
  assert.equal(r.g(0).querySelectorAll('[data-t="hostgroup-gone"]').length, 0);
});

test('more live groups than shown: the badge says shown of N, and a group past the tenth with an entry stays', async () => {
  const twelve = Array.from({ length: 12 }, (_, i) => hostGroup(`g${i + 1}`, `Group ${i + 1}`, 3));
  const r = await hrig({ groups: twelve });
  assert.equal(r.groups().length, 10);
  assert.equal(r.find(r.root, 'hostgroups-limit').textContent, '10 of 12 groups shown');
  const keep = await hrig({ groups: twelve, linked: [entry('g12', 'Group 12', { forward: ['Control+Alt+C'] })] });
  assert.equal(keep.groups().length, 11);
  assert.equal(keep.find(keep.root, 'hostgroups-limit').textContent, '11 of 12 groups shown');
  const fits = await hrig({ groups: twelve.slice(0, 10) });
  assert.equal(fits.root.querySelectorAll('[data-t="hostgroups-limit"]').length, 0);
});

test('32 entries stored: the note, and a group with no entry has its order and hotkey controls off and no suggestion; groups with an entry are unchanged', async () => {
  const stored32 = Array.from({ length: 31 }, (_, i) => entry(`g${i + 10}`, `Gone ${i}`, { forward: ['Control+Alt+C'] }));
  const r = await hrig({ groups: [hostGroup('g4', 'Haulers', 3, 4), hostGroup('g5', 'Miners', 3, 4)], linked: [...stored32, entry('g5', 'Miners', { forward: ['Control+Alt+M'] })] });
  assert.equal(r.find(r.root, 'hostgroups-full').textContent, 'At most 32 character groups keep their own order or hotkeys. Forget a group that is not in EVE-Cyno now, or clear the hotkeys and the order of one, to free a place.');
  const haulers = r.g(0), miners = r.g(1);
  assert.ok(haulers.querySelector('[data-t="group-name"]')?.attrs['value'] === 'Haulers');
  for (const b of haulers.querySelectorAll('[data-t="member-up"],[data-t="member-down"],[data-t="chord-record"]')) assert.ok(b.disabled, b.attrs['data-t']);
  assert.equal(haulers.querySelectorAll('[data-t="group-suggest"]').length, 0);
  assert.equal(haulers.querySelectorAll('[data-t="hostgroup-order-reset"]').length, 0);
  assert.ok(!miners.querySelectorAll('[data-t="member-down"]')[0].disabled);
  assert.ok(miners.querySelectorAll('[data-t="chord-record"]').every((b) => !b.disabled));
  // a click on a disabled control and a drag change nothing
  await r.click(haulers.querySelectorAll('[data-t="member-down"]')[0]);
  r.on.pointerdown({ target: haulers.querySelectorAll('[data-t="member-handle"]')[0], button: 0, preventDefault() {} });
  await r.settle();
  assert.equal(r.stored().length, 32);
  assert.equal(r.root.querySelectorAll('[data-state="dragging"]').length, 0);
  const none = await hrig({ groups: [hostGroup('g4', 'Haulers', 3, 4)], linked: stored32 });
  assert.equal(none.root.querySelectorAll('[data-t="hostgroups-full"]').length, 0, '31 entries leave one place');
});

test('a read-only profile: the section is drawn as for any profile inside the inert body, with no markup of its own', async () => {
  const r = await hrig({ groups: MINING, newer: true });
  assert.ok(r.html().includes('<div class="mc-body" aria-disabled="true" inert>'));
  assert.ok(r.section().includes('data-t="sec-hostgroups"'));
  assert.equal(r.root.querySelectorAll('[data-t="hostgroups-res"]').length, 0);
});

test('a member that is online but has no remembered name resolves by its characterId: it is not shown as Not running', async () => {
  const r = await hrig({ groups: [hostGroup('g4', 'Mining fleet', 3, 4)], anon: true, remembered: [] });
  const g = r.g(0);
  assert.equal(g.querySelectorAll('[data-t="member"]').length, 2);
  assert.equal(g.querySelectorAll('[data-t="member-offline"]').length, 0);
});

test('a move button next to a member with no window or name is disabled (it would do nothing)', async () => {
  const r = await hrig({ groups: [hostGroup('g4', 'Mining fleet', 3, 9, 4)] }); // Test Pilot 9: not online, no remembered name
  const lis = r.g(0).querySelectorAll('[data-t="member"]');
  assert.equal(lis.length, 3);
  const dis = (i: number, t: string): boolean => lis[i].querySelector(`[data-t="${t}"]`)?.disabled === true;
  assert.ok(dis(0, 'member-up') && dis(0, 'member-down'), 'first: nothing above, unresolved below');
  assert.ok(dis(1, 'member-up') && dis(1, 'member-down'), 'the unresolved one itself');
  assert.ok(dis(2, 'member-up') && dis(2, 'member-down'), 'last: unresolved above, nothing below');
});

// ---- group A: zoom anchor and colour box per character, label outline, colour box for every client ---------------------------------------------------------
import { BOARD_LISTS } from '../src/pages/settings-view.js';

const boardA = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'design', 'board-group-a-settings-2026-11-14.html'), 'utf8');
const frameA = (cap: string): string => { const a = boardA.indexOf(`<b>${cap}</b>`); return boardA.slice(a, boardA.indexOf('</section>', a)); };

interface ElA { attrs: Record<string, string>; parent: ElA | null; disabled: boolean; value: string; getAttribute(n: string): string | null; closest(sel: string): ElA | null }
function elA(attrs: Record<string, string>, parent: ElA | null = null, value = ''): ElA {
  const e: ElA = {
    attrs, parent, disabled: false, value,
    getAttribute: (n) => (Object.hasOwn(attrs, n) ? attrs[n] : null),
    closest: (sel) => { for (let c: ElA | null = e; c !== null; c = c.parent) { const m = /^\[data-t="([^"]*)"\]$/.exec(sel.trim()); if (m !== null ? c.attrs['data-t'] === m[1] : sel === 'button' && c.attrs.tag === 'button') return c; } return null; },
  };
  return e;
}

async function rigA(o: { zoom?: boolean; names?: number; nameOf?: (i: number) => string; profile?: (p: Any) => void } = {}) {
  const n = o.names ?? 2;
  const wins = Array.from({ length: n }, (_, i) => ({ id: i + 1, kind: 'client', key: KEYS[i], character: (o.nameOf ?? ((j: number) => `Test Pilot ${j + 1}`))(i), active: false, minimized: false, bounds: { x: 0, y: 0, width: 640, height: 400 } }));
  const store = new Map<string, unknown>();
  const ch: ChannelLike = { postMessage() {}, onmessage: null, close() {} };
  const eve: Any = {
    storage: {
      get: async ({ key }: Any) => (store.has(key) ? JSON.parse(JSON.stringify(store.get(key))) : null),
      set: async ({ key, value }: Any) => { store.set(key, JSON.parse(JSON.stringify(value))); return true; },
      keys: async () => [...store.keys()], delete: async ({ key }: Any) => store.delete(key),
    },
    settings: { get: async () => ({ zoomOnHover: o.zoom !== false }), onChanged() {} },
    windows: { subscribe: async () => true, list: async () => wins.map((w) => ({ ...w })), displays: async () => [], onChanged() {}, onActiveChanged() {}, onDisplaysChanged() {} },
    overlays: { create: async () => ({}), close: async () => true, raise: async () => true, update: async () => true, onClosed() {}, onMoved() {} },
    hotkeys: { register: async ({ bindings }: Any) => bindings.map((b: Any) => ({ id: b.id, chord: b.chord, ok: true })), list: async () => [], clear: async () => true, onPressed() {} },
  };
  const app = new MainApp(eve, { channel: ch, debounceMs: 10 });
  await app.start();
  const on: Record<string, (e: Any) => void> = {};
  const rowEls: ElA[] = Array.from({ length: n }, () => elA({ 'data-t': 'char-row' }));
  const root: Any = {
    html: '', attrs: {}, style: { setProperty() {} },
    set innerHTML(v: string) { this.html = v; }, get innerHTML() { return this.html; },
    addEventListener(t: string, f: (e: Any) => void) { on[t] = f; }, setAttribute() {}, removeAttribute() {}, contains: () => false, querySelector: () => null,
    querySelectorAll: (sel: string) => (sel === '[data-t="char-row"]' ? rowEls : []),
  };
  (globalThis as Any).document = { activeElement: null, addEventListener() {}, documentElement: { style: { setProperty() {} } } };
  mountSettings(root, { app, eve: {}, linux: true } as Any);
  if (o.profile !== undefined) { const p = JSON.parse(JSON.stringify(app.store.profile())); o.profile(p); await app.store.setProfile(p); }
  await sleep(30);
  const html = (): string => root.html as string;
  const prof = (): Any => app.store.profile();
  const click = async (t: string, row?: number, disabled = false): Promise<void> => {
    const b = elA({ 'data-t': t, tag: 'button' }, row === undefined ? null : rowEls[row]); b.disabled = disabled; on.click({ target: b }); await sleep(30);
  };
  const change = async (t: string, value: string, row?: number): Promise<void> => { on.change({ target: elA({ 'data-t': t }, row === undefined ? null : rowEls[row], value) }); await sleep(30); };
  const tag = (t: string, nth = 0): string => [...html().matchAll(new RegExp(`<[a-z]+[^>]*data-t="${t}"[^>]*>`, 'g'))][nth]?.[0] ?? '';
  const names = (): string[] => Array.from({ length: n }, (_, i) => `Test Pilot ${i + 1}`);
  return { app, html, prof, click, change, tag, names };
}
type RigA = Awaited<ReturnType<typeof rigA>>;
const cellsOf = (src: string, name: string): string => { const a = src.indexOf(`<div role="cell"><select class="mc-sel" aria-label="Zoom anchor of ${name}"`); if (a < 0) throw new Error(`no cells of ${name}`); return src.slice(a, src.indexOf('<div role="cell" class="mc-c-center">', a)); };
const rowOf = (src: string, t: string): string => { const i = src.indexOf(`data-t="${t}"`); if (i < 0) throw new Error(`no row ${t}`); const a = src.lastIndexOf('<div class="mc-row', i); return src.slice(a, src.indexOf('</div></div>', i) + '</div></div>'.length); };
const sel = (r: RigA, i: number): { value: string; disabled: boolean } => {
  const s = [...r.html().matchAll(/<select class="mc-sel"[^>]*data-t="char-zoom-anchor"[^>]*>.*?<\/select>/g)][i][0];
  return { value: /<option value="([a-z]*)" selected>/.exec(s)?.[1] ?? 'none', disabled: /data-t="char-zoom-anchor" disabled>/.test(s) };
};

test('group A hooks are in HOOKS', () => {
  for (const h of ['char-ph', 'char-ph-color', 'char-zoom-anchor', 'label-outline-color', 'label-outline-width', 'ph-all', 'ph-color']) assert.ok(BOARD_LISTS.HOOKS.includes(h), h);
});

test('zoom anchor select: Profile selected by default, a character anchor is selected, "" deletes the entry', async () => {
  const r = await rigA();
  assert.deepEqual(sel(r, 0), { value: '', disabled: false });
  assert.match(r.html(), /<option value="" selected>Profile<\/option><option value="tl">Top left<\/option><option value="t">Top<\/option>/);
  await r.change('char-zoom-anchor', 'br', 1);
  assert.equal(r.prof().zoomAnchors[KEYS[1]], 'br');
  assert.deepEqual(sel(r, 1), { value: 'br', disabled: false });
  await r.change('char-zoom-anchor', 'tl', 0);
  assert.equal(r.prof().zoomAnchors[KEYS[0]], 'tl');
  await r.change('char-zoom-anchor', '', 1);
  assert.equal(r.prof().zoomAnchors[KEYS[1]], undefined);
  assert.equal(r.prof().zoomAnchors[KEYS[0]], 'tl');
  await r.change('char-zoom-anchor', '', 0);
  assert.equal(r.prof().zoomAnchors, undefined);
  await r.change('char-zoom-anchor', 'nowhere', 0);
  assert.equal(r.prof().zoomAnchors, undefined);
});

test('zoom anchor select is disabled while Zoom on hover is off and keeps its value', async () => {
  const r = await rigA({ zoom: false, profile: (p) => { p.zoomAnchors = { [KEYS[0]]: 'br' }; } });
  assert.deepEqual(sel(r, 0), { value: 'br', disabled: true });
  assert.deepEqual(sel(r, 1), { value: '', disabled: true });
});

test('colour box per character: switch on copies the profile box colour, off deletes, the colour edits only an existing entry', async () => {
  const r = await rigA({ profile: (p) => { p.placeholder = { all: false, color: '#112233', chars: {} }; } });
  assert.match(r.tag('char-ph', 0), /aria-checked="false"/);
  assert.match(r.tag('char-ph-color', 0), /value="#112233"[^>]* disabled>/);
  await r.change('char-ph-color', '#445566', 0); // no entry: nothing to edit
  assert.deepEqual(r.prof().placeholder.chars, {});
  await r.click('char-ph', 0);
  assert.deepEqual(r.prof().placeholder.chars, { [KEYS[0]]: '#112233' });
  assert.match(r.tag('char-ph', 0), /aria-checked="true"/);
  assert.doesNotMatch(r.tag('char-ph-color', 0), /disabled/);
  assert.match(r.tag('char-ph', 1), /aria-checked="false"/);
  await r.change('char-ph-color', '#445566', 0);
  assert.equal(r.prof().placeholder.chars[KEYS[0]], '#445566');
  await r.click('char-ph', 0);
  assert.deepEqual(r.prof().placeholder.chars, {});
  assert.match(r.tag('char-ph', 0), /aria-checked="false"/);
});

test('colour box per character with no placeholder yet: on creates it with the default colour, off removes it again', async () => {
  const r = await rigA();
  assert.equal(r.prof().placeholder, undefined);
  await r.click('char-ph', 1);
  assert.deepEqual(r.prof().placeholder, { all: false, color: '#0b0f16', chars: { [KEYS[1]]: '#0b0f16' } });
  await r.click('char-ph', 1);
  assert.equal(r.prof().placeholder, undefined);
});

test('colour box for every client: every switch on and disabled with the board title; own entry keeps an editable colour', async () => {
  const r = await rigA({ profile: (p) => { p.placeholder = { all: true, color: '#0b0f16', chars: { [KEYS[0]]: '#1b2a44' } }; } });
  for (const i of [0, 1]) { assert.match(r.tag('char-ph', i), /aria-checked="true"[^>]*data-t="char-ph" disabled>/); }
  assert.doesNotMatch(r.tag('char-ph-color', 0), /disabled/);
  assert.match(r.tag('char-ph-color', 0), /value="#1b2a44"/);
  assert.match(r.tag('char-ph-color', 1), /value="#0b0f16"[^>]* disabled>/);
  assert.equal((r.html().match(/<div role="cell" title="Colour box instead of live previews is on for every client \(Thumbnails, Visibility\)\.">/g) ?? []).length, 2);
  await r.click('char-ph', 1, true); // a disabled switch does nothing
  assert.deepEqual(r.prof().placeholder.chars, { [KEYS[0]]: '#1b2a44' });
});

test('Colour box for every client row: ph-all writes the profile, ph-color is disabled while it is off and edits the colour', async () => {
  const r = await rigA();
  assert.match(r.tag('ph-all'), /aria-checked="false"/);
  assert.match(r.tag('ph-color'), /value="#0b0f16" aria-label="Box colour" data-t="ph-color" disabled>/);
  await r.change('ph-color', '#334455'); // disabled in the page; the handler still must not break the profile
  await r.click('ph-all');
  assert.equal(r.prof().placeholder.all, true);
  assert.match(r.tag('ph-all'), /aria-checked="true"/);
  assert.doesNotMatch(r.tag('ph-color'), /disabled/);
  await r.change('ph-color', '#334455');
  assert.equal(r.prof().placeholder.color, '#334455');
  await r.click('ph-all');
  assert.equal(r.prof().placeholder.all, false);
  assert.equal(r.prof().placeholder.color, '#334455');
  await r.change('ph-color', '#0b0f16');
  assert.equal(r.prof().placeholder, undefined);
});

test('label outline: width clamps to 0..4, 0 drops both fields, the colour is disabled while the width is 0 and edits the colour', async () => {
  const r = await rigA();
  assert.match(r.tag('label-outline-width'), /value="0"[^>]*min="0" max="4">/);
  assert.match(r.tag('label-outline-color'), /value="#000000"[^>]* disabled>/);
  assert.match(r.html(), /data-t="label-outline-color" disabled>/);
  await r.change('label-outline-width', '9');
  assert.equal(r.prof().label.outlineWidth, 4);
  assert.doesNotMatch(r.tag('label-outline-color'), /disabled/);
  await r.change('label-outline-color', '#ff0000');
  assert.equal(r.prof().label.outlineColor, '#ff0000');
  assert.match(r.tag('label-outline-color'), /value="#ff0000"/);
  await r.change('label-outline-width', '2.4');
  assert.equal(r.prof().label.outlineWidth, 2);
  await r.change('label-outline-width', '-3');
  assert.equal(r.prof().label.outlineWidth, undefined);
  assert.equal(r.prof().label.outlineColor, undefined);
  await r.change('label-outline-width', '1');
  assert.equal(r.prof().label.outlineWidth, 1);
  await r.change('label-outline-width', '');
  assert.equal(r.prof().label.outlineWidth, 1);
  await r.change('label-outline-width', '0');
  assert.equal(r.prof().label.outlineWidth, undefined);
  assert.equal(r.prof().label.outlineColor, undefined);
});

test('label outline rows are disabled with the name hidden (Chip look), width and colour', async () => {
  const r = await rigA({ profile: (p) => { p.label.show = false; p.label.outlineWidth = 2; p.label.outlineColor = '#000000'; } });
  assert.match(r.tag('label-outline-width'), / disabled>/);
  assert.match(r.tag('label-outline-color'), / disabled>/);
  assert.equal(rowOf(r.html(), 'label-outline-width'), rowOf(frameA('Dependent rows disabled'), 'label-outline-width'));
  assert.equal(rowOf(r.html(), 'label-outline-color'), rowOf(frameA('Dependent rows disabled'), 'label-outline-color'));
});

test('the aria labels of the new character controls carry the name', async () => {
  const r = await rigA({ names: 1 });
  const html = r.html();
  assert.ok(html.includes('aria-label="Zoom anchor of Test Pilot 1"'));
  assert.ok(html.includes('aria-label="Box colour of Test Pilot 1"'));
  assert.ok(html.includes('aria-label="Show a colour box instead of the live preview of Test Pilot 1"'));
});

test('a character name with markup is escaped in the zoom anchor and colour box labels', async () => {
  const r = await rigA({ names: 1, nameOf: () => 'A"<b>&' });
  const html = r.html();
  assert.ok(html.includes('aria-label="Zoom anchor of A&quot;&lt;b&gt;&amp;"'), 'anchor');
  assert.ok(html.includes('aria-label="Box colour of A&quot;&lt;b&gt;&amp;"'), 'box colour');
  assert.ok(html.includes('aria-label="Show a colour box instead of the live preview of A&quot;&lt;b&gt;&amp;"'), 'switch');
  assert.ok(!html.includes('A"<b>'));
});

test('board parity: the Characters header row, the new cells of two rows (own anchor and colour; none) and the three new rows equal the board', async () => {
  const r = await rigA({ names: 5, profile: (p) => { p.zoomAnchors = { [KEYS[0]]: 'br', [KEYS[3]]: 'tl' }; p.placeholder = { all: false, color: '#0b0f16', chars: { [KEYS[0]]: '#1b2a44', [KEYS[4]]: '#3a1830' } }; } });
  const head = (src: string): string => { const a = src.indexOf('<div class="mc-tr mc-th"'); return src.slice(a, src.indexOf('</div></div><div class="mc-tr"', a) + '</div></div>'.length); };
  const board = frameA('Characters, dark');
  assert.equal(head(r.html()), head(board));
  for (const nm of r.names()) assert.equal(cellsOf(r.html(), nm), cellsOf(board, nm), nm);
  const th = frameA('Thumbnails, dark');
  for (const t of ['label-outline-width', 'label-outline-color', 'ph-color']) assert.equal(rowOf(r.html(), t), rowOf(th, t), t);
});

test('board parity: zoom off, colour box for every client and outline plus colour box on equal the board', async () => {
  const off = await rigA({ names: 5, zoom: false, profile: (p) => { p.zoomAnchors = { [KEYS[0]]: 'br', [KEYS[3]]: 'tl' }; p.placeholder = { all: false, color: '#0b0f16', chars: { [KEYS[0]]: '#1b2a44', [KEYS[4]]: '#3a1830' } }; } });
  const bOff = frameA('Characters, Zoom on hover off');
  for (const nm of off.names()) assert.equal(cellsOf(off.html(), nm), cellsOf(bOff, nm), nm);
  const all = await rigA({ names: 5, profile: (p) => { p.zoomAnchors = { [KEYS[0]]: 'br', [KEYS[3]]: 'tl' }; p.placeholder = { all: true, color: '#0b0f16', chars: { [KEYS[0]]: '#1b2a44', [KEYS[4]]: '#3a1830' } }; } });
  const bAll = frameA('Characters, colour box for every client');
  for (const nm of all.names()) assert.equal(cellsOf(all.html(), nm), cellsOf(bAll, nm), nm);
  const on = await rigA({ profile: (p) => { p.label.outlineWidth = 2; p.label.outlineColor = '#000000'; p.placeholder = { all: true, color: '#0b0f16', chars: {} }; } });
  const bOn = frameA('Thumbnails, outline and colour box on');
  for (const t of ['label-outline-width', 'label-outline-color', 'ph-color']) assert.equal(rowOf(on.html(), t), rowOf(bOn, t), t);
});

// ---- The Undo row of the Layout card (board 2026-11-17) ----------------------------------------------------------------------------
const keyZ = (target: Any, o: Any = {}) => { let prevented = false; const e = { key: 'z', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, target, preventDefault() { prevented = true; }, stopPropagation() {}, ...o }; return { e, prevented: () => prevented }; };
const undoRow = (r: Awaited<ReturnType<typeof hrig>>): FEl => r.find(r.root as Any, 'undo-row');

test('undo row: with nothing to undo the row is disabled, reads "Undo" and its button is disabled', async () => {
  const r = await hrig();
  const row = undoRow(r);
  assert.equal(row.getAttribute('data-state'), 'disabled');
  assert.match(r.html(), /<b>Undo<\/b><span class="mc-sub">Nothing to undo yet\. The last move, resize, skip or dock can be taken back, once\.<\/span>/);
  assert.match(r.html(), /<button class="mc-btn" type="button" data-t="undo" disabled>Undo<\/button>/);
  assert.ok(r.html().indexOf('data-t="layout-reset"') < r.html().indexOf('data-t="undo-row"'), 'the row follows Reset layout');
  assert.match(r.html(), /<p class="mc-note" data-t="undo-note">Ctrl\+Z in this page undoes the same step/);
});

test('undo row: after a skip the row is labelled, enabled, and the button undoes it', async () => {
  const r = await hrig({ skip: [3] });
  assert.equal(undoRow(r).getAttribute('data-state'), null);
  assert.match(r.html(), /<b>Undo: skipped Test Pilot 3<\/b><span class="mc-sub">Puts the character back into the cycle\. Ctrl\+Z does the same\.<\/span>/);
  assert.doesNotMatch(r.html(), /data-t="undo"[^>]*disabled/);
  assert.equal(r.app.canUndo(), true);
  await r.click(r.find(r.root as Any, 'undo'));
  assert.equal(r.app.canUndo(), false);
  assert.equal(r.app.skippedKeys().includes(pk(3)), false);
  assert.equal(undoRow(r).getAttribute('data-state'), 'disabled', 'the row redraws on app.onChange');
});

test('undo row: Ctrl+Z calls undo, but not while a text field has focus', async () => {
  const r = await hrig({ skip: [3] });
  const field = keyZ({ tagName: 'INPUT', type: 'text', isContentEditable: false });
  r.docOn.keydown(field.e);
  assert.equal(r.app.canUndo(), true, 'Ctrl+Z in a text field is the field\'s own undo');
  assert.equal(field.prevented(), false);
  for (const t of [{ tagName: 'TEXTAREA' }, { tagName: 'INPUT', type: 'number' }, { tagName: 'DIV', isContentEditable: true }]) { r.docOn.keydown(keyZ(t).e); assert.equal(r.app.canUndo(), true, JSON.stringify(t)); }
  r.docOn.keydown(keyZ({ tagName: 'DIV' }, { ctrlKey: false }).e);
  r.docOn.keydown(keyZ({ tagName: 'DIV' }, { shiftKey: true }).e);
  assert.equal(r.app.canUndo(), true, 'only plain Ctrl+Z');
  const ok = keyZ({ tagName: 'BUTTON' });
  r.docOn.keydown(ok.e);
  assert.equal(r.app.canUndo(), false);
  assert.equal(ok.prevented(), true);
  await r.settle();
  assert.equal(undoRow(r).getAttribute('data-state'), 'disabled');
});

// ---- The Regions section and the selection row (board 2026-11-17) -----------------------------------------------------------------------
const D2 = [{ x: 0, y: 0, width: 1920, height: 1080, primary: true }, { x: 1920, y: 0, width: 1920, height: 1080 }];
const MINE = { id: 'r1', name: 'Mining', rect: { x: 40, y: 40, width: 400, height: 225 } };
const regionCards = (r: Awaited<ReturnType<typeof hrig>>): FEl[] => r.root.querySelectorAll('[data-t="region"]');
const setField = async (r: Awaited<ReturnType<typeof hrig>>, el: FEl, v: string): Promise<void> => { el.value = v; r.on.change({ target: el }); await r.settle(); };
const textOf = (e: FEl | null): string => e?.textContent ?? '';
const regionRig = (o: HOpts = {}) => hrig({ online: [1, 2, 3, 4, 5, 6], displays: D2, ...o });

test('regions: the empty state, the counter from LIMITS.regions and New region, placed after the Thumbnails section', async () => {
  const r = await regionRig();
  assert.equal(r.root.querySelectorAll('[data-t="sec-regions"]').length, 1);
  assert.ok(r.html().indexOf('data-t="sec-thumbnails"') < r.html().indexOf('data-t="sec-regions"') && r.html().indexOf('data-t="sec-regions"') < r.html().indexOf('data-t="sec-characters"'));
  assert.equal(r.root.querySelectorAll('[data-t="regions-empty"]').length, 1);
  assert.match(r.html(), /<h3>No regions yet<\/h3><p>A region is an area of your screen\. Thumbnails docked in it fill it as a grid, in the order you set\. Make one, then drag a thumbnail onto it or add it from the list\.<\/p>/);
  assert.equal(textOf(r.root.querySelector('[data-t="regions-limit"]')), `0 of ${LIMITS.regions} regions`);
  assert.equal(r.root.querySelector('[data-t="region-new"]')?.disabled, false);
  assert.equal(r.root.querySelectorAll('[data-t="region-map"]').length, 0);
});

test('regions: New region adds one on the primary display with a free name and focuses nothing else', async () => {
  const r = await regionRig();
  await r.click(r.find(r.root as Any, 'region-new'));
  assert.deepEqual(r.app.regions().map((x) => [x.name, x.rect]), [['Region 1', { x: 40, y: 40, width: 400, height: 225 }]]);
  assert.equal(regionCards(r).length, 1);
  assert.equal(r.root.querySelectorAll('[data-t="regions-empty"]').length, 0);
  assert.equal(textOf(r.root.querySelector('[data-t="regions-limit"]')), '1 of 8 regions');
  await r.click(r.find(r.root as Any, 'region-new'));
  assert.deepEqual(r.app.regions().map((x) => x.name), ['Region 1', 'Region 2']);
  assert.equal(r.root.querySelectorAll('[data-t="region-map"]').length, 1, 'two displays: the mini-map shows');
});

test('regions: at the limit New region is disabled and the counter reads LIMITS.regions', async () => {
  const many = Array.from({ length: LIMITS.regions }, (_v, i) => ({ id: `r${i + 1}`, name: `R${i + 1}`, rect: { x: 40 + i, y: 40, width: 400, height: 225 } }));
  const r = await regionRig({ regions: many });
  assert.equal(regionCards(r).length, LIMITS.regions);
  assert.equal(r.root.querySelector('[data-t="region-new"]')?.disabled, true);
  assert.equal(textOf(r.root.querySelector('[data-t="regions-limit"]')), `${LIMITS.regions} of ${LIMITS.regions} regions`);
});

test('regions: a card has the name, the docked count, the four area fields, the members in tile order and the add select', async () => {
  const r = await regionRig({ regions: [{ ...MINE, rect: { x: 40, y: 40, width: 800, height: 450 } }], regionOf: { [pk(1)]: 'r1', [pk(2)]: 'r1' } });
  const c = regionCards(r)[0];
  assert.equal((r.find(c, 'region-name') as FEl).value, 'Mining');
  assert.equal(textOf(r.find(c, 'region-count')), '2 docked');
  assert.deepEqual(['region-x', 'region-y', 'region-w', 'region-h'].map((t) => (r.find(c, t) as FEl).value), ['40', '40', '800', '450']);
  assert.deepEqual(c.querySelectorAll('[data-t="member"]').map((m) => textOf(m)), ['Test Pilot 1', 'Test Pilot 2']);
  const add = r.find(c, 'member-add');
  assert.equal(add.attrs['aria-label'], 'Add a thumbnail to Mining');
  assert.equal(add.querySelectorAll('option').length, 1 + 4, 'the placeholder and the four thumbnails that are not in it');
  assert.equal(r.root.querySelectorAll('[data-t="region-fit"]').length, 0, 'under-full: room for more than are docked, so no fit line');
});

test('regions: fit line with the number that fits, and the over-full line naming the ones that keep their own places', async () => {
  const full = await regionRig({ regions: [MINE], regionOf: { [pk(1)]: 'r1', [pk(2)]: 'r1', [pk(3)]: 'r1', [pk(4)]: 'r1' } });
  const fit = full.root.querySelector('[data-t="region-fit"]') as FEl;
  assert.equal(textOf(fit), 'This region fits 4 thumbnails.');
  assert.equal(fit.getAttribute('data-state'), null);
  const over = await regionRig({ regions: [MINE], regionOf: Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [pk(n), 'r1'])) });
  const line = over.root.querySelector('[data-t="region-fit"]') as FEl;
  const info = over.app.regionInfo('r1');
  assert.ok(info !== null && info.unplaced.length === 2);
  assert.equal(line.getAttribute('data-state'), 'overfull');
  assert.equal(textOf(line), `This region fits 4 thumbnails. ${info.unplaced.map((k) => `Test Pilot ${KEYS.indexOf(k) + 1}`).join(' and ')} keep their own places until it is larger.`);
});

test('regions: renaming writes the name; an empty name changes nothing', async () => {
  const r = await regionRig({ regions: [MINE] });
  await setField(r, r.find(regionCards(r)[0], 'region-name'), '  Hauling  ');
  assert.equal(r.app.regions()[0].name, 'Hauling');
  await setField(r, r.find(regionCards(r)[0], 'region-name'), '   ');
  assert.equal(r.app.regions()[0].name, 'Hauling');
  assert.equal((r.find(regionCards(r)[0], 'region-name') as FEl).value, 'Hauling', 'the stored name is drawn again');
});

test('regions: editing X, Y, Width or Height on the same display updates the region', async () => {
  const r = await regionRig({ regions: [MINE] });
  await setField(r, r.find(regionCards(r)[0], 'region-w'), '800');
  assert.deepEqual(r.app.regions()[0].rect, { x: 40, y: 40, width: 800, height: 225 });
  await setField(r, r.find(regionCards(r)[0], 'region-x'), '1960');
  assert.deepEqual(r.app.regions()[0].rect, { x: 1960, y: 40, width: 800, height: 225 }, 'the second display is fine');
  assert.equal(r.root.querySelectorAll('[data-t="region-res"]').length, 0);
});

test('regions: an area that is not fully on one display is refused, drawn as typed with the board error, X and Width marked, the box dashed on the map', async () => {
  const r = await regionRig({ regions: [MINE, { id: 'r2', name: 'Scouts', rect: { x: 40, y: 700, width: 640, height: 360 } }] });
  const before = JSON.stringify(r.app.regions());
  const card = regionCards(r)[1];
  await setField(r, r.find(card, 'region-x'), '1500');
  await setField(r, r.find(regionCards(r)[1], 'region-w'), '900');
  assert.equal(JSON.stringify(r.app.regions()), before, 'nothing was written');
  const c = regionCards(r)[1];
  const res = r.find(c, 'region-res');
  assert.equal(res.getAttribute('data-state'), 'err');
  assert.match(r.html(), /<p class="mc-res" role="status" data-t="region-res" data-state="err"><svg class="mc-ico" aria-hidden="true" focusable="false"><use href="#mc-i-bad"\/><\/svg><span><b>Not fully on one display\.<\/b> A region must lie fully inside one display\. Change X, Y, Width or Height\.<\/span><\/p>/);
  assert.equal((r.find(c, 'region-x') as FEl).value, '1500');
  assert.equal((r.find(c, 'region-w') as FEl).value, '900');
  assert.equal(r.find(c, 'region-x').getAttribute('aria-invalid'), 'true');
  assert.equal(r.find(c, 'region-w').getAttribute('aria-invalid'), 'true');
  assert.equal(r.find(c, 'region-y').getAttribute('aria-invalid'), null);
  assert.equal(r.find(c, 'region-h').getAttribute('aria-invalid'), null);
  const boxes = r.root.querySelectorAll('[data-t="region-box"]');
  assert.deepEqual(boxes.map((b) => b.getAttribute('data-state')), [null, 'err']);
  // a fitting area writes and clears the error
  await setField(r, r.find(c, 'region-x'), '1000');
  await setField(r, r.find(regionCards(r)[1], 'region-w'), '640');
  assert.deepEqual(r.app.regions()[1].rect, { x: 1000, y: 700, width: 640, height: 360 });
  assert.equal(r.root.querySelectorAll('[data-t="region-res"]').length, 0);
});

test('regions: the mini-map is to scale over all displays; one display and one region draw none', async () => {
  const r = await regionRig({ regions: [MINE, { id: 'r2', name: 'Hauling', rect: { x: 1960, y: 40, width: 800, height: 450 } }] });
  const map = r.root.querySelector('[data-t="region-map"]') as FEl;
  assert.equal(map.getAttribute('style'), 'aspect-ratio:3840/1080');
  assert.match(r.html(), /<div class="mc-map-d" style="left:50\.000%;top:0\.000%;width:50\.000%;height:100\.000%">Display 2<\/div>/);
  assert.match(r.html(), /<div class="mc-map-r" data-t="region-box" style="left:1\.042%;top:3\.704%;width:10\.417%;height:20\.833%" title="Mining">Mining<\/div>/);
  const one = await hrig({ online: [1], displays: [D2[0]], regions: [MINE] });
  assert.equal(one.root.querySelectorAll('[data-t="region-map"]').length, 0);
});

test('regions: Add a thumbnail docks it, Remove takes it out, and the list follows', async () => {
  const r = await regionRig({ regions: [MINE] });
  const empty = regionCards(r)[0];
  assert.equal(r.root.querySelectorAll('[data-t="region-empty"]').length, 1);
  assert.match(textOf(r.find(empty, 'region-empty')), /^Nothing docked here\. Drag a thumbnail onto the region, or add one below\.$/);
  await setField(r, r.find(empty, 'member-add'), pk(2));
  assert.equal(r.app.store.profile().regionOf?.[pk(2)], 'r1');
  const c = regionCards(r)[0];
  assert.deepEqual(c.querySelectorAll('[data-t="member"]').map((m) => textOf(m)), ['Test Pilot 2']);
  assert.equal(textOf(r.find(c, 'region-count')), '1 docked');
  assert.equal(r.root.querySelectorAll('[data-t="region-empty"]').length, 0);
  await r.click(r.find(c, 'member-remove'));
  assert.equal(r.app.store.profile().regionOf, undefined);
  assert.equal(textOf(r.find(regionCards(r)[0], 'region-count')), '0 docked');
});

test('regions: a member remove in a region does not touch the cycle groups', async () => {
  const r = await regionRig({ regions: [MINE], regionOf: { [pk(1)]: 'r1' }, own: true });
  const before = JSON.stringify(r.app.store.profile().groups);
  await r.click(r.find(regionCards(r)[0], 'member-remove'));
  assert.equal(JSON.stringify(r.app.store.profile().groups), before);
  assert.equal(r.app.store.profile().regionOf, undefined);
});

test('regions: Delete region removes it and undocks its members', async () => {
  const r = await regionRig({ regions: [MINE], regionOf: { [pk(1)]: 'r1' } });
  await r.click(r.find(regionCards(r)[0], 'region-delete'));
  assert.equal(r.app.regions().length, 0);
  assert.equal(r.app.store.profile().regionOf, undefined);
  assert.equal(r.root.querySelectorAll('[data-t="regions-empty"]').length, 1);
});

test('regions: the view redraws when a dock happens elsewhere (a drop on the region)', async () => {
  const r = await regionRig({ regions: [MINE] });
  assert.equal(textOf(r.find(regionCards(r)[0], 'region-count')), '0 docked');
  await r.app.assign(pk(3), 'r1');
  await r.settle();
  assert.equal(textOf(r.find(regionCards(r)[0], 'region-count')), '1 docked');
});

test('selection row: none selected, a count after Shift+right-click, Clear selection, and positions locked', async () => {
  const r = await regionRig();
  const row = r.find(r.root as Any, 'selection-row');
  assert.equal(row.getAttribute('data-state'), null);
  assert.equal(textOf(r.find(row, 'selection-count')), 'None selected');
  assert.equal(r.find(row, 'selection-count').getAttribute('data-state'), null);
  assert.equal(r.find(row, 'selection-clear').disabled, true);
  assert.match(r.html(), /<b>Select thumbnails<\/b><span class="mc-sub">Shift\+right-click a thumbnail to select it\. Dragging a selected thumbnail moves every selected one; scrolling over one resizes them all\.<\/span>/);
  assert.ok(r.html().indexOf('data-t="layout-reset"') < r.html().indexOf('data-t="selection-row"') && r.html().indexOf('data-t="selection-row"') < r.html().indexOf('data-t="undo-row"'));
  for (const n of [1, 2, 3]) r.say({ t: 'select', overlayKey: pk(n) });
  assert.equal(r.app.selection().length, 3);
  await r.settle();
  const on = r.find(r.root as Any, 'selection-row');
  assert.equal(textOf(r.find(on, 'selection-count')), '3 selected');
  assert.equal(r.find(on, 'selection-count').getAttribute('data-state'), 'online');
  assert.equal(r.find(on, 'selection-clear').disabled, false);
  await r.click(r.find(on, 'selection-clear'));
  assert.equal(r.app.selection().length, 0);
  assert.equal(textOf(r.find(r.find(r.root as Any, 'selection-row'), 'selection-count')), 'None selected');
  const locked = await regionRig({ locked: true });
  const lr = locked.find(locked.root as Any, 'selection-row');
  assert.equal(lr.getAttribute('data-state'), 'disabled');
  assert.equal(textOf(locked.find(lr, 'selection-count')), 'Positions locked');
  assert.equal(locked.find(lr, 'selection-clear').disabled, true);
  assert.match(locked.html(), /<span class="mc-sub">Thumbnail positions are locked, so nothing can be selected\. Unlock them in Size and position\.<\/span>/);
});

test('mouse help: the two lines the board changes and the new Shift+right-click line, in the board order', async () => {
  const r = await hrig();
  const dl = r.html().match(/<details class="mc-help" data-t="mouse-help">.*?<\/details>/s)?.[0] ?? '';
  const pairs = [...dl.matchAll(/<dt>(.*?)<\/dt><dd>(.*?)<\/dd>/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(pairs.slice(3), [
    ['Shift+click', 'Skip or include the character when cycling, until the plugin restarts'],
    ['Shift+right-click', 'Select or deselect the thumbnail (a drag with Shift moves it without snap)'],
    ['Right-drag', 'Move (Shift: no snap). Dragging a selected thumbnail moves every selected one'],
    ['Wheel', 'Resize. With a selection, resizes every selected thumbnail by the same factor'],
  ]);
});

test('undo row names the step from undoDescription: a skip, a dock, an undock, a group move', async () => {
  const r = await regionRig({ regions: [MINE], skip: [3] });
  assert.match(r.html(), /<b>Undo: skipped Test Pilot 3<\/b>/);
  await r.app.assign(pk(2), 'r1');
  await r.settle();
  assert.match(r.html(), /<b>Undo: docked Test Pilot 2 in Mining<\/b><span class="mc-sub">Puts the thumbnail back where it was before the dock\. Ctrl\+Z does the same\.<\/span>/);
  await r.app.assign(pk(2), null);
  await r.settle();
  assert.match(r.html(), /<b>Undo: undocked Test Pilot 2 from Mining<\/b><span class="mc-sub">Docks the thumbnail in Mining again\. Ctrl\+Z does the same\.<\/span>/);
  assert.match(r.html(), /<div class="mc-row" data-t="undo-row"><div class="mc-lbl">/, 'data-t comes before data-state, as on the board');
});

test('undo row: a region name with markup is escaped in the row text', async () => {
  const r = await regionRig({ regions: [{ ...MINE, name: 'A"<b>&' }] });
  await r.app.assign(pk(2), 'r1');
  await r.settle();
  assert.ok(r.html().includes('<b>Undo: docked Test Pilot 2 in A&quot;&lt;b&gt;&amp;</b>'));
  assert.ok(!r.html().includes('A"<b>'));
});

test('Ctrl+Z also works by the key place: a Z key on a non-Latin layout (e.code KeyZ), but not a Latin letter that is not z', async () => {
  const r = await hrig({ skip: [3] });
  r.docOn.keydown(keyZ({ tagName: 'DIV' }, { key: 'y', code: 'KeyZ' }).e);
  assert.equal(r.app.canUndo(), true, 'a Latin y on the Z place is not Ctrl+Z (Dvorak and similar)');
  const e = keyZ({ tagName: 'DIV' }, { key: 'я', code: 'KeyZ' });
  r.docOn.keydown(e.e);
  assert.equal(r.app.canUndo(), false);
  assert.equal(e.prevented(), true);
});

test('Ctrl+Z does nothing while a hotkey is being recorded', async () => {
  const r = await hrig({ own: true, skip: [3] });
  await r.click(r.find(r.g(0), 'chord-record', 0));
  assert.ok(r.root.querySelectorAll('[data-t="chord-capture"]').length === 1, 'recording');
  const e = keyZ({ tagName: 'BUTTON' }, { code: 'KeyZ', repeat: false, stopPropagation() {} });
  r.docOn.keydown(e.e);
  assert.equal(r.app.canUndo(), true, 'the step is still there');
});

test('selection row redraws at once when a thumbnail is selected, with no other change', async () => {
  const r = await regionRig();
  r.say({ t: 'select', overlayKey: pk(1) });
  await r.settle();
  assert.equal(textOf(r.find(r.find(r.root as Any, 'selection-row'), 'selection-count')), '1 selected');
});

test('regions: the fit line appears when the docked count reaches the capacity and names the capacity, also when over-full', async () => {
  const under = await regionRig({ regions: [{ ...MINE, rect: { x: 40, y: 40, width: 800, height: 450 } }], regionOf: { [pk(1)]: 'r1', [pk(2)]: 'r1', [pk(3)]: 'r1' } });
  assert.equal(under.root.querySelectorAll('[data-t="region-fit"]').length, 0);
  const cap = under.app.regionInfo('r1')?.capacity ?? 0;
  assert.ok(cap > 3);
  const six = Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [pk(n), 'r1']));
  const exact = await regionRig({ regions: [MINE], regionOf: Object.fromEntries([1, 2, 3, 4].map((n) => [pk(n), 'r1'])) });
  assert.equal(textOf(exact.root.querySelector('[data-t="region-fit"]')), `This region fits ${exact.app.regionInfo('r1')?.capacity} thumbnails.`);
  const over = await regionRig({ regions: [MINE], regionOf: six });
  assert.match(textOf(over.root.querySelector('[data-t="region-fit"]')), new RegExp(`^This region fits ${over.app.regionInfo('r1')?.capacity} thumbnails\\. .* keep their own places until it is larger\\.$`));
});

test('regions: an area with no size or a size above the limit is refused with the shape line, before the display check', async () => {
  const r = await regionRig({ regions: [MINE] });
  const before = JSON.stringify(r.app.regions());
  await setField(r, r.find(regionCards(r)[0], 'region-x'), '1900'); // straddles, but the size comes first
  await setField(r, r.find(regionCards(r)[0], 'region-w'), '0');
  assert.equal(JSON.stringify(r.app.regions()), before);
  assert.match(r.html(), /<p class="mc-res" role="status" data-t="region-res" data-state="err"><svg class="mc-ico" aria-hidden="true" focusable="false"><use href="#mc-i-bad"\/><\/svg><span><b>Not a valid area\.<\/b> Use a width and height above 0\.<\/span><\/p>/);
  await setField(r, r.find(regionCards(r)[0], 'region-w'), '9000');
  assert.match(r.html(), /Not fully on one display\./, 'a size above the limit falls through to the display check');
  assert.doesNotMatch(r.html(), /Not a valid area|above 0/);
});

const DOCKED3 = { [pk(1)]: 'r1', [pk(2)]: 'r1', [pk(3)]: 'r1' };
const names = (r: Awaited<ReturnType<typeof hrig>>): string[] => regionCards(r)[0].querySelectorAll('[data-t="member"]').map((m) => textOf(m));

test('regions: members have the board handle, up and down; the ends are disabled; up and down move the member in dock order', async () => {
  const r = await regionRig({ regions: [{ ...MINE, rect: { x: 40, y: 40, width: 800, height: 450 } }], regionOf: DOCKED3 });
  const c = regionCards(r)[0];
  assert.equal(c.querySelectorAll('[data-t="member-handle"]').length, 3);
  assert.deepEqual(c.querySelectorAll('[data-t="member-up"]').map((b) => b.disabled), [true, false, false]);
  assert.deepEqual(c.querySelectorAll('[data-t="member-down"]').map((b) => b.disabled), [false, false, true]);
  assert.match(r.html(), /aria-label="Drag to reorder Test Pilot 1" role="img"/);
  const order = (): string[] => r.app.regionInfo('r1')?.members ?? [];
  assert.deepEqual(order(), [pk(1), pk(2), pk(3)]);
  await r.click(c.querySelectorAll('[data-t="member-down"]')[0]);
  assert.deepEqual(order(), [pk(2), pk(1), pk(3)]);
  assert.deepEqual(names(r), ['Test Pilot 2', 'Test Pilot 1', 'Test Pilot 3']);
  await r.click(regionCards(r)[0].querySelectorAll('[data-t="member-up"]')[2]);
  assert.deepEqual(order(), [pk(2), pk(3), pk(1)]);
});

test('regions: dragging a handle to the bottom moves the member there', async () => {
  const r = await regionRig({ regions: [{ ...MINE, rect: { x: 40, y: 40, width: 800, height: 450 } }], regionOf: DOCKED3 });
  const handle = regionCards(r)[0].querySelectorAll('[data-t="member-handle"]')[0];
  r.on.pointerdown({ target: handle, button: 0, preventDefault() {} });
  assert.equal(r.root.querySelectorAll('[data-state="dragging"]').length, 1);
  r.docOn.pointermove({ clientY: 100 });
  r.docOn.pointerup({});
  await r.settle();
  assert.deepEqual(r.app.regionInfo('r1')?.members, [pk(2), pk(3), pk(1)]);
  assert.equal(r.root.querySelectorAll('[data-state="dragging"]').length, 0);
});

test('regions: Remove acts on the member that was drawn at that place, not on the live list', async () => {
  const r = await regionRig({ regions: [{ ...MINE, rect: { x: 40, y: 40, width: 800, height: 450 } }], regionOf: DOCKED3 });
  const first = regionCards(r)[0].querySelectorAll('[data-t="member-remove"]')[0];
  void r.app.moveMember('r1', pk(1), 2); // the live order changes before the view is drawn again
  r.on.click({ target: first });
  await r.settle();
  assert.equal(r.app.store.profile().regionOf?.[pk(1)], undefined, 'the drawn first member (Test Pilot 1) was removed');
  assert.equal(r.app.store.profile().regionOf?.[pk(2)], 'r1');
  assert.equal(r.app.store.profile().regionOf?.[pk(3)], 'r1');
});

test('regions: a login overlay is named "Login N" in the members list and in the over-full line', async () => {
  const r = await regionRig({ regions: [{ ...MINE, rect: { x: 40, y: 40, width: 800, height: 450 } }], regionOf: { [pk(1)]: 'r1' } });
  assert.equal(r.app.memberName('login:1'), 'Login 1');
  await r.app.store.updateProfile((p) => ({ ...p, regionOf: { ...(p.regionOf ?? {}), 'login:1': 'r1' } }));
  await r.settle();
  assert.ok(!r.html().includes('Unknown character'));
});

// ---- a drag that ends without a drop moves nothing ----------------------------------------------------------------------------------------------------------
const REG = { regions: [{ ...MINE, rect: { x: 40, y: 40, width: 800, height: 450 } }], regionOf: DOCKED3 };
const grab = async (r: Awaited<ReturnType<typeof hrig>>): Promise<void> => {
  r.on.pointerdown({ target: regionCards(r)[0].querySelectorAll('[data-t="member-handle"]')[0], button: 0, pointerId: 7, preventDefault() {} });
  assert.equal(r.root.querySelectorAll('[data-state="dragging"]').length, 1, 'the drag began');
  r.docOn.pointermove({ clientY: 100, buttons: 1 });
};
const nothingMoved = async (r: Awaited<ReturnType<typeof hrig>>): Promise<void> => {
  assert.equal(r.root.querySelectorAll('[data-state="dragging"]').length, 0, 'the row is not marked');
  assert.equal(r.root.querySelectorAll('[data-t="member-drop"]').length, 0, 'the drop marker is gone');
  r.docOn.pointerup({}); // a later release or click must not commit anything
  await r.settle();
  assert.deepEqual(r.app.regionInfo('r1')?.members, [pk(1), pk(2), pk(3)]);
};

test('drag: the handle captures the pointer', async () => {
  const r = await regionRig(REG);
  const h = regionCards(r)[0].querySelectorAll('[data-t="member-handle"]')[0] as Any;
  const got: unknown[] = [];
  h.setPointerCapture = (id: unknown) => { got.push(id); };
  r.on.pointerdown({ target: h, button: 0, pointerId: 7, preventDefault() {} });
  assert.deepEqual(got, [7]);
  r.docOn.pointerup({});
});

test('drag: a release outside the window (a move with no button down) cancels it', async () => {
  const r = await regionRig(REG);
  await grab(r);
  r.docOn.pointermove({ clientY: 100, buttons: 0 });
  await nothingMoved(r);
});

test('drag: pointercancel and a lost capture cancel it', async () => {
  for (const ev of ['root-pointercancel', 'doc-pointercancel', 'lostpointercapture']) {
    const r = await regionRig(REG);
    await grab(r);
    if (ev === 'doc-pointercancel') r.docOn.pointercancel({}); else r.on[ev === 'root-pointercancel' ? 'pointercancel' : ev]({});
    await nothingMoved(r);
  }
});

test('drag: Escape cancels it without moving', async () => {
  const r = await regionRig(REG);
  await grab(r);
  const e = { key: 'Escape', code: 'Escape', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, repeat: false, preventDefault() {}, stopPropagation() {}, target: { tagName: 'DIV' } };
  r.docOn.keydown(e);
  await nothingMoved(r);
});

test('drag: a redraw that takes the row out of the page cancels it; the release then moves nothing', async () => {
  const r = await regionRig(REG);
  await grab(r);
  regionCards(r)[0].querySelectorAll('[data-t="member"]')[0].remove(); // what a redraw does to the row (the fake DOM keeps stale parent links after innerHTML, so the row is cut out by hand)
  r.docOn.pointermove({ clientY: 100, buttons: 1 });
  await nothingMoved(r);
});

test('drag: the same holds for a character group', async () => {
  const r = await hrig({ groups: MINING, linked: [MINING_ENTRY] });
  const handle = r.g(0).querySelectorAll('[data-t="member-handle"]')[0];
  r.on.pointerdown({ target: handle, button: 0, preventDefault() {} });
  r.docOn.pointermove({ clientY: 100, buttons: 0 });
  assert.equal(r.root.querySelectorAll('[data-state="dragging"]').length, 0);
  r.docOn.pointerup({});
  await r.settle();
  assert.deepEqual(r.stored(), [MINING_ENTRY]);
});

// ---- Fire hotkeys on key release and the Undo hotkey row (board-mc-rest-settings-2026-11-17) ----------------------------------------------------
const RELEASE_SUB = 'A hotkey fires when you let go of its key, instead of when you press it.';
const portalOf = (ids: string[]) => (bs: Any[]): Any[] => bs.map((b) => (ids.includes(b.id)
  ? { id: b.id, chord: b.chord, ok: true, path: 'portal', trigger: 'press', assigned: true }
  : { id: b.id, chord: b.chord, ok: true, path: 'x11', trigger: b.trigger ?? 'press' }));
const withKeys = (p: Any): Any => { p.bindings.minimizeAll = ['F10']; p.bindings.toggleHide = ['F11']; p.bindings.focusUrgent = ['F8']; p.bindings.loginCycle = ['F6']; return p; };
async function relRig(hk?: (b: Any[]) => Any, on = true) {
  const r = await hrig({ hk });
  const p = withKeys(JSON.parse(JSON.stringify(r.profile())));
  if (on) p.hotkeyTrigger = 'release';
  await r.app.store.setProfile(p);
  await r.settle(); await r.settle();
  return r;
}
const relRow = (html: string): string => /<div class="mc-row" data-t="release-row"[^>]*>.*?<\/div><div class="mc-ctl">.*?<\/div>(?:<span class="mc-sub mc-full" data-t="release-note">[^<]*<\/span>)?<\/div>/s.exec(html)?.[0] ?? '';

test('S6 off: the release row is the first row of Other hotkeys, switch off, no line', async () => {
  const r = await hrig();
  const row = relRow(r.html());
  assert.equal(row, `<div class="mc-row" data-t="release-row"><div class="mc-lbl"><b>Fire hotkeys on key release</b><span class="mc-sub">${RELEASE_SUB}</span></div><div class="mc-ctl"><button class="mc-tog" type="button" role="switch" aria-checked="false" aria-label="Fire hotkeys on key release" data-t="hotkey-release"></button></div></div>`);
  const sec = r.html().slice(r.html().indexOf('data-t="sec-hotkeys"'));
  assert.ok(sec.indexOf('data-t="release-row"') < sec.indexOf('data-t="hk-login"'));
});

test('S6 on: the switch is on and every binding is registered with trigger release', async () => {
  const seen: Any[][] = [];
  const r = await relRig((b) => { seen.push(b); return b.map((x) => ({ id: x.id, chord: x.chord, ok: true, path: 'x11', trigger: 'release' })); });
  assert.match(relRow(r.html()), /aria-checked="true" aria-label="Fire hotkeys on key release" data-t="hotkey-release"><\/button>/);
  assert.doesNotMatch(r.html(), /data-t="release-note"/);
  assert.doesNotMatch(r.html(), /data-t="fires-on-press"/);
  assert.ok(seen.at(-1)!.length === 4 && seen.at(-1)!.every((b) => b.trigger === 'release'));
});

test('S6 some on the portal: the count line, the mark and the amber state on those chips only; the switch stays enabled', async () => {
  const r = await relRig(portalOf(['minall.0', 'hide.0', 'urgent.0']));
  const row = relRow(r.html());
  assert.match(row, /<span class="mc-sub mc-full" data-t="release-note">3 hotkeys use your desktop's shortcut portal and fire on key press\.<\/span><\/div>$/);
  assert.doesNotMatch(row, /disabled/);
  assert.equal(r.html().split('data-t="fires-on-press">fires on press</span>').length - 1, 3);
  assert.match(r.html(), /data-t="chord" data-state="portal" data-bid="hide\.0">F11<button class="mc-x" type="button" data-t="chord-remove" aria-label="Remove F11">[^]*?<\/button><\/span><span class="mc-badge" data-t="fires-on-press">fires on press<\/span><button/);
  assert.match(r.html(), /data-t="chord" data-bid="login\.0">F6/);
});

test('S6 every registered chord on the portal: the switch shows the stored value but is disabled, with the one line', async () => {
  const r = await relRig(portalOf(['minall.0', 'hide.0', 'urgent.0', 'login.0']));
  assert.equal(relRow(r.html()), `<div class="mc-row" data-t="release-row" data-state="disabled"><div class="mc-lbl"><b>Fire hotkeys on key release</b><span class="mc-sub">${RELEASE_SUB}</span></div><div class="mc-ctl"><button class="mc-tog" type="button" role="switch" aria-checked="true" aria-label="Fire hotkeys on key release" data-t="hotkey-release" disabled></button></div><span class="mc-sub mc-full" data-t="release-note">Your desktop's shortcut portal fires these hotkeys on key press.</span></div>`);
  assert.equal(r.html().split('data-t="fires-on-press"').length - 1, 4);
});

test('S6 switch off with portal chords: no line and no mark (the mark is about a release that was asked for)', async () => {
  const r = await relRig(portalOf(['minall.0']), false);
  assert.doesNotMatch(r.html(), /data-t="release-note"|data-t="fires-on-press"/);
});

test('S6 register still running: no line and no mark, whatever the stored value', async () => {
  const r = await relRig((() => new Promise(() => {})) as Any);
  assert.match(relRow(r.html()), /aria-checked="true"/);
  assert.doesNotMatch(r.html(), /data-t="release-note"|data-t="fires-on-press"/);
});

test('S6 clicking the switch stores hotkeyTrigger release; clicking again removes the field; a disabled switch does nothing', async () => {
  const r = await relRig(undefined, false);
  const sw = (): FEl => r.find(r.root as Any, 'hotkey-release');
  await r.click(sw());
  assert.equal(r.profile().hotkeyTrigger, 'release');
  await r.click(sw());
  assert.equal('hotkeyTrigger' in r.profile(), false);
  const d = await relRig(portalOf(['minall.0', 'hide.0', 'urgent.0', 'login.0']));
  await d.click(d.find(d.root as Any, 'hotkey-release'));
  assert.equal(d.profile().hotkeyTrigger, 'release');
});

test('S7 unbound: the Undo row names the edit and shows None; Record stores undo.0 with the chord', async () => {
  const r = await hrig();
  assert.match(r.html(), /<div class="mc-row"><div class="mc-lbl"><b>Undo the last thumbnail edit<\/b><span class="mc-sub">Same as the Undo row in Layout: takes back the last move, resize, skip or dock, once\.<\/span><\/div><div class="mc-ctl"><span class="mc-chords" data-t="hk-undo"><span class="mc-none">None<\/span><button class="mc-btn mc-sm" type="button" data-t="chord-record">Record<\/button><\/span><\/div><\/div>/);
  await r.click(r.find(r.find(r.root as Any, 'hk-undo'), 'chord-record'));
  r.docOn.keydown({ key: 'F9', code: 'F9', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, repeat: false, preventDefault() {}, stopPropagation() {} });
  await r.settle();
  assert.deepEqual(r.profile().bindings.undo, ['F9']);
  assert.match(r.html(), /data-t="hk-undo"><span class="mc-chord" data-t="chord" data-bid="undo\.0">F9</);
  await r.click(r.find(r.find(r.root as Any, 'hk-undo'), 'chord-remove'));
  assert.equal('undo' in r.profile().bindings, false);
});

test('S7 taken: the chord is in state taken and the existing result line names the action', async () => {
  const r = await hrig({ hk: (bs) => bs.map((b) => (b.id === 'undo.0' ? { id: b.id, chord: b.chord, ok: false, reason: 'taken' } : { id: b.id, chord: b.chord, ok: true })) });
  const p = JSON.parse(JSON.stringify(r.profile())); p.bindings.undo = ['Control+F11'];
  await r.app.store.setProfile(p); await r.settle(); await r.settle();
  assert.match(r.html(), /data-t="chord" data-state="taken" data-bid="undo\.0">Control\+F11</);
  assert.match(r.html(), /<p class="mc-res" role="status" data-t="hotkey-res" data-bid="undo\.0" data-state="taken">.*<b>Undo the last thumbnail edit: Control\+F11<\/b> Another plugin already uses this key combination\./s);
});

// ---- Show previews of other programs (board-mc-rest-settings-2026-11-17) ------------------------------------------------------------------
const S4_LINES = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'design', 'board-mc-rest-settings-2026-11-17.html'), 'utf8').split('\n');
const S4_ROWS = [...S4_LINES.join('\n').matchAll(/<div class="mc-row" data-t="other-row">.*?(?=\n?<\/section>)/gs)].map((m) => m[0]).slice(0, 3); // the dark board: off, list, no class
const otherOf = (html: string): string => /<div class="mc-row" data-t="other-row">.*?(?=<div class="mc-row"|<h3 class="mc-sh">)/s.exec(html)?.[0] ?? '';

test('S4: off by default, the switch off and no class list, copy as on the board', async () => {
  const r = await hrig({ extra: ['obs', 'discord'] });
  const html = r.html();
  assert.ok(html.indexOf('data-t="hide-login"') < html.indexOf('data-t="other-row"') && html.indexOf('data-t="other-row"') < html.indexOf('Colour box instead of live previews'));
  const row = otherOf(html);
  assert.match(row, /<b>Show previews of other programs<\/b><span class="mc-sub">Adds a thumbnail for each window of the programs you listed in Settings → Hotkeys and thumbnails\. The label is the program's window class, never its window title\.<\/span>/);
  assert.match(row, /role="switch" aria-checked="false" aria-label="Show previews of other programs" data-t="other-show"/);
  assert.doesNotMatch(row, /other-class|other-noclass/);
  assert.equal('other' in r.profile(), false);
  assert.equal(S4_ROWS.length, 3);
  assert.equal(row, S4_ROWS[0]);
});
test('S4: on with the class list from windows.extraClasses(), read only badges in their order', async () => {
  const r = await hrig({ extra: ['obs', 'discord', 'firefox'] });
  await r.click(r.find(r.root, 'other-show'));
  assert.deepEqual(r.profile().other, { show: true });
  const row = otherOf(r.html());
  assert.match(row, /aria-checked="true" aria-label="Show previews of other programs" data-t="other-show"/);
  assert.match(row, /<div class="mc-full" data-t="other-classes"><span class="mc-sub">Listed programs \(change them in Settings → Hotkeys and thumbnails\):<\/span> <span class="mc-chords" style="justify-content:flex-start;margin-top:6px"><span class="mc-badge" data-t="other-class">obs<\/span><span class="mc-badge" data-t="other-class">discord<\/span><span class="mc-badge" data-t="other-class">firefox<\/span><\/span><\/div>/);
  assert.doesNotMatch(row, /other-noclass/);
  assert.equal(row, S4_ROWS[1]);
});
test('S4: on with no class configured shows the pointer line, and a class is escaped', async () => {
  const r = await hrig({ extra: [] });
  await r.click(r.find(r.root, 'other-show'));
  assert.match(otherOf(r.html()), /<p class="mc-empty-line mc-full" data-t="other-noclass">No program is listed yet\. Add window classes in Settings → Hotkeys and thumbnails, and their windows show here\.<\/p>/);
  assert.doesNotMatch(otherOf(r.html()), /other-classes/);
  assert.equal(otherOf(r.html()), S4_ROWS[2]);
  const x = await hrig({ extra: ['<b>x</b>'] });
  await x.click(x.find(x.root, 'other-show'));
  assert.doesNotMatch(x.html(), /<b>x<\/b>/);
  await x.click(x.find(x.root, 'other-show')); // off again: the field leaves the profile
  assert.equal('other' in x.profile(), false);
});
test('S4: a host without extraClasses (or one that refuses) shows the pointer line, not an error', async () => {
  const r = await hrig({ displays: [] });
  await r.click(r.find(r.root, 'other-show'));
  assert.doesNotMatch(otherOf(r.html()), /other-class/);
});
