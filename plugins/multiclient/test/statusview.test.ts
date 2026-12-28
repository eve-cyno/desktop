// The Statuses section, the status and mute columns of the Characters table and the urgent hotkey row of the settings view, against a fake host, a fake
// DOM and fake timers (no Electron). Markup is the board 'plugin-multiclient-settings-html-2026-10-31'. Pilot names are 'Test Pilot n' only.
import { defaultStatusSettings } from '../src/logic/statussettings.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MainApp, type ChannelLike } from '../src/app/app.js';
import { mountSettings } from '../src/pages/settings-view.js';
import { CHIP_ORDER } from '../src/vendor/gamelog-state/index.js';
import type { ChipId } from '../src/vendor/gamelog-state/index.js';
import type { BusStatus } from '../src/bus.js';
import { clock } from './clock.js';
import { KEYS } from './fixtures.js';
import { defaultProfile } from '../src/logic/profile.js';
import { K } from '../src/logic/storekeys.js';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const T0 = 1_000_000_000_000;
const WORD: Record<ChipId, string> = { tackled: 'Tackled', attack: 'Under attack', jammed: 'Jammed', miningStopped: 'Mining stopped', miningStalled: 'Mining stalled', repaired: 'Being repaired', miningActive: 'Mining', quiet: 'Quiet', unsupported: 'Log not readable' };
const REAL_VERIFIED = Object.fromEntries(CHIP_ORDER.map((id) => [id, true])) as Record<ChipId, boolean>;
const SOME_UNVERIFIED = { ...REAL_VERIFIED, jammed: false, repaired: false };

// ---- a fake element tree, just enough for closest() ---------------------------------------------------------------------------------------------
interface El { attrs: Record<string, string>; parent: El | null; disabled: boolean; value: string; getAttribute(n: string): string | null; closest(sel: string): El | null; querySelector(s: string): El | null; querySelectorAll(s: string): El[]; setAttribute(n: string, v: string): void; parentElement: El | null; lastElementChild: El | null; textContent: string; nextElementSibling: El | null; tag: string }
function el(tag: string, attrs: Record<string, string>, parent: El | null = null, value = ''): El {
  const matches = (e: El, sel: string): boolean => sel.split(',').some((s) => {
    s = s.trim();
    if (s === e.tag) return true;
    const m = /^\[([a-z-]+)(?:="([^"]*)")?\]$/.exec(s);
    return m !== null && Object.hasOwn(e.attrs, m[1]) && (m[2] === undefined || e.attrs[m[1]] === m[2]);
  });
  const e: El = {
    tag, attrs, parent, parentElement: parent, disabled: false, value, lastElementChild: null, textContent: '', nextElementSibling: null,
    getAttribute: (n) => (Object.hasOwn(attrs, n) ? attrs[n] : null),
    setAttribute: (n, v) => { attrs[n] = v; },
    closest: (sel) => { for (let c: El | null = e; c !== null; c = c.parent) if (matches(c, sel)) return c; return null; },
    querySelector: () => null, querySelectorAll: () => [],
  };
  return e;
}

interface RigOpts { gamelog?: boolean; names?: number; online?: number[]; verified?: Record<ChipId, boolean>; storage?: Record<string, unknown>; views?: Record<string, BusStatus> }
async function rig(o: RigOpts = {}) {
  const clk = clock();
  const now = (): number => T0 + clk.now();
  const n = o.names ?? 3;
  const online = o.online ?? Array.from({ length: n }, (_, i) => i);
  const wins = online.map((i, w) => ({ id: w + 1, kind: 'client', key: KEYS[i], character: `Test Pilot ${i + 1}`, active: false, minimized: false, bounds: { x: 0, y: 0, width: 640, height: 400 } }));
  const store = new Map<string, unknown>(Object.entries(o.storage ?? {}).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  const ch: ChannelLike = { postMessage() {}, onmessage: null, close() {} };
  const sets: { key: string; value: Any }[] = [];
  const eve: Any = {
    storage: {
      get: async ({ key }: Any) => (store.has(key) ? JSON.parse(JSON.stringify(store.get(key))) : null),
      set: async ({ key, value }: Any) => { sets.push({ key, value: JSON.parse(JSON.stringify(value)) }); store.set(key, JSON.parse(JSON.stringify(value))); return true; },
      keys: async () => [...store.keys()], delete: async ({ key }: Any) => store.delete(key),
    },
    settings: { get: async () => ({}), onChanged() {} },
    windows: { subscribe: async () => true, list: async () => wins.map((w) => ({ ...w })), displays: async () => [], onChanged() {}, onActiveChanged() {}, onDisplaysChanged() {} },
    overlays: { create: async (p: Any) => ({ id: 50, type: p.type, key: p.key, bounds: { x: 0, y: 0, width: 384, height: 216 }, visible: true }), close: async () => true, raise: async () => true, update: async () => true, onClosed() {}, onMoved() {} },
    hotkeys: { register: async ({ bindings }: Any) => bindings.map((b: Any) => ({ id: b.id, chord: b.chord, ok: true })), list: async () => [], clear: async () => true, onPressed() {} },
  };
  if (o.gamelog !== false) eve.gamelog = { subscribe: async (p: Any) => ({ families: p.families }), characters: async () => [], onEvents() {} };
  const app = new MainApp(eve, { channel: ch, debounceMs: 10, timers: clk as Any, now });
  await app.start();
  const views: Record<string, BusStatus> = { ...(o.views ?? {}) };
  if (app.status !== null) (app.status as Any).view = (k: string): BusStatus | null => views[k] ?? null;

  const on: Record<string, (e: Any) => void> = {};
  const docOn: Record<string, (e: Any) => void> = {};
  const rowEls: El[] = [];
  const root: Any = {
    html: '', attrs: {} as Record<string, string>, style: { setProperty() {} },
    writes: 0, set innerHTML(v: string) { this.html = v; this.writes++; }, get innerHTML() { return this.html; },
    addEventListener(t: string, f: (e: Any) => void) { on[t] = f; }, setAttribute() {}, removeAttribute() {}, contains: () => false, querySelector: () => null,
    querySelectorAll: (sel: string) => (sel === '[data-t="char-row"]' ? rowEls : []),
  };
  (globalThis as Any).document = { activeElement: null, addEventListener: (t: string, f: (e: Any) => void) => { docOn[t] = f; }, documentElement: { style: { setProperty() {} } } };
  mountSettings(root, { app, eve: {}, linux: true, timers: clk as Any, now, ...(o.verified === undefined ? {} : { verified: o.verified }) } as Any);
  await sleep(10);
  const settle = (): Promise<void> => sleep(15);
  const html = (): string => root.html as string;
  const section = (t: string): string => { const a = html().indexOf(`data-t="${t}"`); if (a < 0) return ''; const b = html().indexOf('<section', a + 1); return html().slice(a, b < 0 ? undefined : b); };
  const tag = (src: string, t: string, nth = 0): string => [...src.matchAll(new RegExp(`<[a-z]+[^>]*data-t="${t}"[^>]*>`, 'g'))][nth]?.[0] ?? '';
  const click = async (t: string, ctx: { chip?: string; row?: number; disabled?: boolean; parent?: string } = {}): Promise<void> => {
    let parent: El | null = null;
    if (ctx.row !== undefined) { while (rowEls.length <= ctx.row) rowEls.push(el('div', { 'data-t': 'char-row' })); parent = rowEls[ctx.row]; }
    if (ctx.chip !== undefined) parent = el('div', { 'data-chip': ctx.chip, 'data-t': 'chip-row' }, parent);
    if (ctx.parent !== undefined) parent = el('span', { 'data-t': ctx.parent }, parent);
    const b = el('button', { 'data-t': t }, parent);
    b.disabled = ctx.disabled === true;
    on.click({ target: b });
    await settle();
  };
  const field = async (kind: 'input' | 'change', t: string, value: string): Promise<void> => { on[kind]({ target: el('input', { 'data-t': t }, null, value) }); await settle(); };
  const key = async (k: string): Promise<void> => { docOn.keydown({ key: k, code: k, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, repeat: false, preventDefault() {}, stopPropagation() {} }); await settle(); };
  return { app, root, on, clk, now, html, section, tag, click, field, key, settle, views, sets, store, rowEls };
}

const switchOf = (src: string, t: string, nth = 0): { on: boolean; disabled: boolean; label: string } | null => {
  const m = [...src.matchAll(new RegExp(`<button class="mc-tog"[^>]*data-t="${t}"[^>]*></button>`, 'g'))][nth]?.[0];
  if (m === undefined) return null;
  return { on: /aria-checked="true"/.test(m), disabled: / disabled/.test(m), label: /aria-label="([^"]*)"/.exec(m)?.[1] ?? '' };
};
const saved = (r: Awaited<ReturnType<typeof rig>>): Any => r.app.store.statusSettings();

// ---- the Statuses section --------------------------------------------------------------------------------------------------------------------------------
test('one switch per chip, in chip order; every chip is verified in v1: no Unverified badge and no Show unverified statuses row', async () => {
  const r = await rig();
  const s = r.section('sec-statuses');
  assert.ok(s.includes('<h2>Statuses</h2>') && s.includes('data-t="scope-app"'));
  const rows = [...s.matchAll(/<div class="mc-row" data-t="chip-row" data-chip="(\w+)">/g)].map((m) => m[1]);
  assert.deepEqual(rows, [...CHIP_ORDER]);
  for (const id of CHIP_ORDER) {
    const sw = switchOf(s, 'chip-on', CHIP_ORDER.indexOf(id));
    assert.deepEqual(sw, { on: true, disabled: false, label: `Show ${WORD[id]} on thumbnails` }, id);
    assert.match(s, new RegExp(`<span class="mc-stchip" data-chip="${id}"><svg class="mc-ico" aria-hidden="true" focusable="false"><use href="#mc-i-\\w+"/></svg>${WORD[id]}</span>`));
  }
  assert.ok(!s.includes('data-t="unverified"'), 'no badge');
  assert.ok(!s.includes('data-t="unverified-show"') && !s.includes('Show unverified statuses'), 'no switch row');
  assert.ok(!s.includes('Not shown until'));
  // the sub texts and headings are the board's
  assert.ok(s.includes('A guess: no mining line for the usual cycle plus the tolerance and the extra wait below. A deliberate stop looks the same.'));
  for (const h of ['Chips on thumbnails', 'Sensitivity', 'Hold times', 'Notifications']) assert.ok(s.includes(`<h3 class="mc-sh">${h}</h3>`), h);
  assert.ok(s.includes('Chips and notifications built from each client’s game log.'));
});

test('a chip switch stores chips[id]; the page shows it off and the engine learns it', async () => {
  const r = await rig();
  let told = 0;
  (r.app.status as Any).settingsChanged = () => { told++; };
  await r.click('chip-on', { chip: 'tackled' });
  assert.equal(saved(r).chips.tackled, false);
  assert.equal(saved(r).chips.attack, true);
  assert.equal(switchOf(r.section('sec-statuses'), 'chip-on', 0)?.on, false);
  assert.equal(told, 1);
  await r.click('chip-on', { chip: 'tackled' });
  assert.equal(saved(r).chips.tackled, true);
});

test('jammed and repaired show "unverified" and stay off until "Show unverified statuses" (injected verified map)', async () => {
  const r = await rig({ verified: SOME_UNVERIFIED });
  let s = r.section('sec-statuses');
  for (const id of ['jammed', 'repaired'] as const) {
    const row = s.slice(s.indexOf(`data-t="chip-row" data-chip="${id}"`));
    const end = row.indexOf('data-t="chip-row"', 10);
    const one = end < 0 ? row : row.slice(0, end);
    assert.ok(one.includes('<span class="mc-badge" data-t="unverified" title="The log lines this status depends on have not been seen in a real log yet.">Unverified</span>'), id);
    assert.ok(one.includes('Not shown until “Show unverified statuses” is on.'), id);
  }
  for (const id of ['tackled', 'attack', 'miningStopped']) {
    const i = s.indexOf(`data-chip="${id}"`);
    assert.ok(!s.slice(i, s.indexOf('data-t="chip-row"', i + 10)).includes('Unverified'), id);
  }
  assert.equal((s.match(/data-t="unverified"/g) ?? []).length, 2);
  assert.deepEqual(switchOf(s, 'unverified-show'), { on: false, disabled: false, label: 'Show unverified statuses' });
  assert.ok(s.includes('Also shows statuses whose log lines have not been seen in a real log. They may be wrong or miss events.'));
  assert.equal(saved(r).unverified, false);
  await r.click('unverified-show');
  assert.equal(saved(r).unverified, true);
  s = r.section('sec-statuses');
  assert.equal(switchOf(s, 'unverified-show')?.on, true);
  assert.ok(!s.includes('Not shown until'), 'the hint goes when the switch is on');
  assert.equal((s.match(/data-t="unverified"/g) ?? []).length, 2, 'the badge stays: it follows VERIFIED, not the switch');
});

test('T_hot and tolerance: typing is debounced, a number in range (rounded) is stored, a bad one shows the board line and is not stored', async () => {
  const r = await rig();
  assert.equal(r.tag(r.section('sec-statuses'), 'thot').includes('value="50"'), true);
  assert.equal(r.tag(r.section('sec-statuses'), 'tolerance').includes('value="25"'), true);
  await r.field('input', 'thot', '1');
  await r.field('input', 'thot', '12');
  await r.field('input', 'thot', '120');
  assert.equal(saved(r).tHot, 50, 'nothing is written while the user types');
  assert.equal(r.sets.filter((x) => x.key === 'status-settings').length, 0);
  r.clk.advance(300);
  await r.settle();
  assert.equal(saved(r).tHot, 50, 'still inside the pause');
  r.clk.advance(400);
  await r.settle();
  assert.equal(saved(r).tHot, 120);
  assert.equal(r.sets.filter((x) => x.key === 'status-settings').length, 1, 'one write for the whole typing');
  // Enter or leaving the field commits at once
  await r.field('change', 'tolerance', '40.4');
  assert.equal(saved(r).tolerancePct, 40);
  // out of range: the board's line, aria-invalid, the typed value stays, nothing is stored
  await r.field('change', 'thot', '5');
  let s = r.section('sec-statuses');
  assert.equal(saved(r).tHot, 120);
  assert.match(r.tag(s, 'thot'), /value="5"/);
  assert.match(r.tag(s, 'thot'), /aria-invalid="true"/);
  assert.ok(s.includes('<div class="mc-resl"><p class="mc-res" role="status" data-t="status-res" data-state="invalid"><svg class="mc-ico" aria-hidden="true" focusable="false"><use href="#mc-i-bad"/></svg><span><b>Under attack threshold: 5</b> Enter a number from 10 to 2000.</span></p></div>'));
  await r.field('change', 'tolerance', '150');
  s = r.section('sec-statuses');
  assert.equal(saved(r).tolerancePct, 40);
  assert.ok(s.includes('<b>Mining stall tolerance: 150</b> Enter a number from 10 to 100.'));
  for (const bad of ['', 'abc', '2001', '9', '-3']) { await r.field('change', 'thot', bad); assert.equal(saved(r).tHot, 120, `[${bad}]`); assert.match(r.tag(r.section('sec-statuses'), 'thot'), /aria-invalid="true"/, `[${bad}]`); }
  // a valid number clears the line
  await r.field('change', 'thot', '2000');
  s = r.section('sec-statuses');
  assert.equal(saved(r).tHot, 2000);
  assert.ok(!s.includes('<b>Under attack threshold:'));
  assert.ok(!/aria-invalid/.test(r.tag(s, 'thot')));
  assert.ok(/aria-invalid/.test(r.tag(s, 'tolerance')), 'the other field still says why');
  await r.field('change', 'tolerance', '10');
  assert.equal(saved(r).tolerancePct, 10);
  assert.ok(!r.section('sec-statuses').includes('data-t="status-res"'));
});

test('a typed bad number in the pause is judged when the pause ends, and a later valid one wins', async () => {
  const r = await rig();
  await r.field('input', 'thot', '5');
  r.clk.advance(1000);
  await r.settle();
  assert.equal(saved(r).tHot, 50);
  assert.ok(r.section('sec-statuses').includes('Enter a number from 10 to 2000.'));
  await r.field('input', 'thot', '75');
  r.clk.advance(1000);
  await r.settle();
  assert.equal(saved(r).tHot, 75);
  assert.ok(!r.section('sec-statuses').includes('status-res'));
});

test('notification switches default to the spec; the master switch disables the per-status rows', async () => {
  const r = await rig();
  let s = r.section('sec-statuses');
  assert.deepEqual(switchOf(s, 'notify-on'), { on: true, disabled: false, label: 'Send notifications' });
  const want: Record<string, boolean> = { tackled: true, attack: false, jammed: false, miningStopped: false, miningStalled: true, repaired: false };
  for (const [id, on] of Object.entries(want)) assert.deepEqual(switchOf(s, `notify-${id}`), { on, disabled: false, label: `Notify for ${WORD[id as ChipId]}` }, id);
  for (const id of ['miningActive', 'quiet', 'unsupported']) assert.equal(switchOf(s, `notify-${id}`), null, `${id} has no notification`);
  assert.ok(s.includes('One notification each time a status starts, for each character. None for the client in the foreground.'));
  assert.ok(s.includes('The host shows at most 3 notifications at once, then one every 10 seconds.'));
  await r.click('notify-attack');
  assert.equal(saved(r).notify.per.attack, true);
  await r.click('notify-tackled');
  assert.equal(saved(r).notify.per.tackled, false);
  assert.equal(saved(r).notify.on, true);
  await r.click('notify-on');
  assert.equal(saved(r).notify.on, false);
  s = r.section('sec-statuses');
  assert.equal(switchOf(s, 'notify-on')?.on, false);
  for (const id of Object.keys(want)) assert.equal(switchOf(s, `notify-${id}`)?.disabled, true, id);
  assert.ok(!s.includes('Notify needs the status shown'), 'the master switch has its own reason: no hint');
  assert.equal((s.match(/<div class="mc-row" data-state="disabled" data-t="notify-row" data-chip="\w+">/g) ?? []).length, 6);
  assert.equal(switchOf(s, 'notify-attack')?.on, true, 'the stored value stays visible');
  // a disabled switch does nothing
  await r.click('notify-jammed', { disabled: true });
  assert.equal(saved(r).notify.per.jammed, false);
});

test('a hidden chip silences its notification: its Notify switch is disabled (the stored choice stays), and comes back with the chip', async () => {
  const r = await rig();
  await r.click('chip-on', { chip: 'tackled' });
  let s = r.section('sec-statuses');
  const sw = switchOf(s, 'notify-tackled');
  assert.deepEqual(sw, { on: true, disabled: true, label: 'Notify for Tackled' });
  assert.ok(/<div class="mc-row" data-state="disabled" data-t="notify-row" data-chip="tackled" title="Notify needs the status shown\.">/.test(s));
  assert.ok(s.includes('<span class="mc-sr"> Notify needs the status shown.</span>'));
  assert.ok(!/data-chip="attack" title/.test(s), 'only the hidden chip row carries the hint');
  assert.equal(saved(r).notify.per.tackled, true, 'per.tackled is kept');
  assert.equal(switchOf(s, 'notify-attack')?.disabled, false);
  await r.click('chip-on', { chip: 'tackled' });
  s = r.section('sec-statuses');
  assert.equal(switchOf(s, 'notify-tackled')?.disabled, false);
});

test('an unverified chip is a chip: its Notify row follows the board and stays enabled', async () => {
  const r = await rig({ verified: SOME_UNVERIFIED });
  assert.equal(switchOf(r.section('sec-statuses'), 'notify-jammed')?.disabled, false);
});

test('without eveCyno.gamelog the section shows the permission note and no controls', async () => {
  const r = await rig({ gamelog: false });
  const s = r.section('sec-statuses');
  assert.ok(s.includes('<div class="mc-empty" data-t="statuses-nopermission" role="status">'));
  assert.ok(s.includes('<h3>Statuses need the Game events permission</h3>'));
  assert.ok(s.includes('<p>EVE-Cyno reads your EVE game logs and passes this plugin combat, electronic warfare and mining events, so it can show which clients are tackled, under attack or have stopped mining. Allow Game events for this plugin in EVE-Cyno’s plugin settings.</p>'));
  assert.ok(s.includes('data-t="scope-app"'));
  assert.ok(!/<button|<input|chip-row|mc-tog/.test(s), 'no control in the section');
  assert.ok(!s.includes('Chips on thumbnails'));
  // the Characters table: the cell says what is missing, the mute switch is there and disabled
  const c = r.section('sec-characters');
  assert.equal((c.match(/<span class="mc-none" data-t="status-none">Needs permission<\/span>/g) ?? []).length, 3);
  assert.equal(switchOf(c, 'char-mute', 0)?.disabled, true);
  assert.ok(!c.includes('data-t="char-chips"'));
});

test('the stored status settings are newer: the section is read only and says so', async () => {
  const r = await rig({ storage: { 'status-settings': { v: 2 } } });
  const s = r.section('sec-statuses');
  assert.equal(switchOf(s, 'chip-on', 0)?.disabled, true);
  assert.equal(switchOf(s, 'notify-on')?.disabled, true);
  assert.match(r.tag(s, 'thot'), / disabled/);
  assert.match(s, /data-t="status-res" data-state="newer"/);
  await r.click('chip-on', { chip: 'tackled', disabled: true });
  assert.equal(r.sets.filter((x) => x.key === 'status-settings').length, 0);
});

// ---- the Characters table -------------------------------------------------------------------------------------------------------------------------------
const chip = (id: ChipId, extra: Partial<BusStatus['chip'] & object> = {}): NonNullable<BusStatus['chip']> => ({ id, level: 'alert', since: T0, ...extra }) as Any;
const status = (c: BusStatus['chip'], more: ChipId[] = [], over: Partial<BusStatus> = {}): BusStatus => ({ level: 'alert', frame: 'alert', chip: c, more, late: false, ...over });

test('the table has the Status column second and the Muted column last, with the board header', async () => {
  const r = await rig();
  const c = r.section('sec-characters');
  const heads = [...c.matchAll(/<div role="columnheader"[^>]*>([^<]*)<\/div>/g)].map((m) => m[1]);
  assert.deepEqual(heads, ['Character', 'Status', 'Activate hotkey', 'Highlight colour', 'Zoom anchor', 'Colour box', 'Hidden', 'Skip now', 'Muted']);
  assert.ok(c.includes('<div role="columnheader" class="mc-c-center" title="Mute status notifications for this character">Muted</div>'));
  assert.ok(c.includes('Status shows the most urgent chip; point at it for the rest. A muted character sends no status notifications; its chip stays.'));
});

test('status cell: top chip word, tooltip with the rest and late', async () => {
  const r = await rig({
    names: 5,
    views: {
      [KEYS[0]]: status(chip('tackled', { tackle: 'scramble' }), ['attack', 'miningStopped']),
      [KEYS[1]]: status(chip('miningActive', { level: 'ok', expectedMs: 94_000 }), [], { level: 'ok', frame: 'none', late: true }),
      [KEYS[2]]: status(null, [], { level: 'attention', frame: 'attention' }),
    },
  });
  const c = r.section('sec-characters');
  const cells = [...c.matchAll(/<div role="cell">(<span class="mc-(?:stcell|none)" data-t="(?:char-chips|status-none)".*?)<\/div><div role="cell" class="mc-c-chords">/g)].map((m) => m[1]);
  assert.equal(cells.length, 5);
  assert.equal(cells[0], '<span class="mc-stcell" data-t="char-chips" title="Warp scrambled. This ship cannot warp or use a microwarpdrive.&#10;Also: Under attack, Mining stopped."><span class="mc-stchip" data-chip="tackled" data-t="status-chip"><svg class="mc-ico" aria-hidden="true" focusable="false"><use href="#mc-i-tackle"/></svg>Tackled</span><span class="mc-more" data-t="status-more"><span aria-hidden="true">+2</span><span class="mc-sr"> and 2 more</span></span><span class="mc-sr" data-t="status-detail">Warp scrambled. This ship cannot warp or use a microwarpdrive. Also: Under attack, Mining stopped.</span></span>');
  assert.equal(cells[1], '<span class="mc-stcell" data-t="char-chips" title="Mining, one cycle every 94 s. The next cycle is late."><span class="mc-stchip" data-chip="miningActive" data-t="status-chip"><svg class="mc-ico" aria-hidden="true" focusable="false"><use href="#mc-i-mine"/></svg>Mining</span><span class="mc-sr" data-t="status-detail">Mining, one cycle every 94 s. The next cycle is late.</span></span>');
  assert.equal(cells[2], '<span class="mc-none" data-t="status-none">Light incoming damage</span>');
  assert.equal(cells[3], '<span class="mc-none" data-t="status-none">Nothing to report</span>', 'online, no view');
  assert.equal(cells[4], '<span class="mc-none" data-t="status-none">Nothing to report</span>');
});

test('status cell: a character without a client reads "No client", even when a view is left over', async () => {
  const r = await rig({ names: 3, online: [0, 1], storage: { names: { [KEYS[2]]: 'Test Pilot 3' } }, views: { [KEYS[2]]: status(chip('tackled', { tackle: 'scramble' })) } });
  const c = r.section('sec-characters');
  assert.ok(c.includes('<span class="mc-none" data-t="status-none">No client</span>'));
  assert.equal((c.match(/data-t="char-chips"/g) ?? []).length, 0);
});

test('status cell: the stalled clock counts from the last volley, one tooltip per second without a redraw', async () => {
  const r = await rig({ names: 1, views: { [KEYS[0]]: status(chip('miningStalled', { level: 'attention', since: T0 + 500_000, lastVolley: T0 - 280_000, expectedMs: 94_000 }), [], { level: 'attention', frame: 'attention' }) } });
  let c = r.section('sec-characters');
  assert.match(c, /title="No mining cycle for 4:40; the usual cycle is 94 s\. It may have stopped on purpose\."/);
  // a tick patches the title and the hidden text of the existing cell in place
  const cell = el('span', { 'data-t': 'char-chips', title: 'old' });
  const sr = el('span', { class: 'mc-sr' }, cell);
  cell.lastElementChild = sr;
  const row = el('div', { 'data-t': 'char-row' });
  row.querySelector = (s: string) => (s === '[data-t="char-chips"]' ? cell : null);
  r.root.querySelectorAll = (s: string) => (s === '[data-t="char-row"]' ? [row] : []);
  const before = r.html();
  r.clk.advance(1000);
  await r.settle();
  assert.equal(r.html(), before, 'no redraw');
  assert.equal(cell.attrs.title, 'No mining cycle for 4:41; the usual cycle is 94 s. It may have stopped on purpose.');
  assert.equal(sr.textContent, 'No mining cycle for 4:41; the usual cycle is 94 s. It may have stopped on purpose.');
  // a change of the chips redraws
  r.views[KEYS[0]] = status(chip('tackled', { tackle: 'scramble' }));
  r.clk.advance(1000);
  await r.settle();
  c = r.section('sec-characters');
  assert.ok(c.includes('data-chip="tackled" data-t="status-chip"'));
});

test('mute in the Characters table stores the key; a second click takes it back; the mute switch has its own label', async () => {
  const r = await rig({ names: 3 });
  let c = r.section('sec-characters');
  assert.deepEqual(switchOf(c, 'char-mute', 0), { on: false, disabled: false, label: 'Mute notifications of Test Pilot 1' });
  assert.equal(switchOf(c, 'char-mute', 2)?.label, 'Mute notifications of Test Pilot 3');
  const order = r.app.characters().map((x) => x.key);
  await r.click('char-mute', { row: 1 });
  assert.deepEqual(saved(r).muted, [order[1]]);
  c = r.section('sec-characters');
  assert.equal(switchOf(c, 'char-mute', 1)?.on, true);
  assert.equal(switchOf(c, 'char-mute', 0)?.on, false);
  await r.click('char-mute', { row: 0 });
  assert.deepEqual(saved(r).muted.slice().sort(), [order[0], order[1]].sort());
  await r.click('char-mute', { row: 1 });
  assert.deepEqual(saved(r).muted, [order[0]]);
  // the key is in storage, and the profile is untouched by it
  assert.deepEqual((r.store.get('status-settings') as Any).muted, [order[0]]);
});

test('a muted character keeps its chip in the table', async () => {
  const r = await rig({ names: 1, views: { [KEYS[0]]: status(chip('tackled', { tackle: 'disruption' })) } });
  await r.click('char-mute', { row: 0 });
  const c = r.section('sec-characters');
  assert.equal(switchOf(c, 'char-mute', 0)?.on, true);
  assert.ok(c.includes('data-chip="tackled" data-t="status-chip"'));
});

// ---- the urgent hotkey row --------------------------------------------------------------------------------------------------------------------------------
test('the urgent row captures and stores a chord; Remove clears it', async () => {
  const r = await rig({ names: 1 });
  const h = r.section('sec-hotkeys');
  assert.ok(h.indexOf('data-t="hk-hide"') < h.indexOf('data-t="hk-urgent"') && h.indexOf('data-t="hk-urgent"') < h.indexOf('data-t="hk-ctrl-note"'));
  assert.ok(h.includes('<b>Focus the most urgent client</b><span class="mc-sub">Brings forward the client with the most urgent status. On a tie, the client that has had its status longest.</span>'));
  assert.match(h, /<span class="mc-chords" data-t="hk-urgent"><span class="mc-none">None<\/span><button class="mc-btn mc-sm" type="button" data-t="chord-record">Record<\/button><\/span>/);
  await r.click('chord-record', { parent: 'hk-urgent' });
  assert.ok(r.section('sec-hotkeys').includes('Press a key combination. Esc cancels.'));
  await r.key('F9');
  assert.deepEqual(r.app.store.profile().bindings.focusUrgent, ['F9']);
  const h2 = r.section('sec-hotkeys');
  assert.match(h2, /<span class="mc-chord" data-t="chord" data-bid="urgent\.0">F9<button class="mc-x" type="button" data-t="chord-remove" aria-label="Remove F9">/);
  assert.ok(!h2.includes('Press a key combination'));
  assert.deepEqual(r.app.store.profile().bindings.loginCycle, [], 'only the urgent list changed');
  // Remove clears it
  const fieldEl = el('span', { 'data-t': 'hk-urgent' });
  const chordEl = el('span', { 'data-t': 'chord', 'data-bid': 'urgent.0' }, fieldEl);
  fieldEl.querySelectorAll = (q: string) => (q === '[data-t="chord"]' ? [chordEl] : []);
  r.on.click({ target: el('button', { 'data-t': 'chord-remove' }, chordEl) });
  await r.settle();
  assert.deepEqual(r.app.store.profile().bindings.focusUrgent, []);
  assert.match(r.section('sec-hotkeys'), /<span class="mc-chords" data-t="hk-urgent"><span class="mc-none">None<\/span>/);
});

test('BOARD_LISTS: every class and hook of the new section is in the snapshot', async () => {
  const { BOARD_LISTS } = await import('../src/pages/settings-view.js');
  for (const c of ['mc-more', 'mc-stcell', 'mc-stchip', 'mc-sr']) assert.ok(BOARD_LISTS.CLASSES.includes(c), c);
  for (const h of ['char-chips', 'char-mute', 'chip-on', 'chip-row', 'hk-urgent', 'notify-on', 'notify-attack', 'notify-jammed', 'notify-miningStalled', 'notify-miningStopped', 'notify-repaired', 'notify-tackled', 'scope-app', 'sec-statuses', 'status-chip', 'status-more', 'status-none', 'status-res', 'statuses-nopermission', 'thot', 'tolerance', 'unverified', 'unverified-show']) assert.ok(BOARD_LISTS.HOOKS.includes(h), h);
});

// ---- parity with the board -----------------------------------------------------------------------------------------------------------------------------
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const board = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'design', 'plugin-multiclient-settings-html-2026-11-11.html'), 'utf8');
// The whole view is the Artifact snapshot of 2026-11-11 (it holds Hold times); the board of the same day is kept for the Hold times frames F5 to F7.
const holdBoard = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'design', 'board-copy-2026-11-26.html'), 'utf8');
// The first board is the whole view in the default state; the board with the caption "Statuses, Show statuses off" is the master switch off.
const boardSection = (t: string, src: string = board): string => {
  const first = src.slice(src.indexOf('<section class="bd-board">'), src.indexOf('<section class="bd-board">', src.indexOf('<section class="bd-board">') + 10));
  const a = first.indexOf(`<section class="mc-sec" data-t="${t}">`);
  const b = first.indexOf('</section>', a) + '</section>'.length;
  return first.slice(a, b);
};

test('the Statuses section and the urgent row are the board markup, byte for byte', async () => {
  const r = await rig({ names: 1 });
  const mine = (t: string): string => { const a = r.html().indexOf(`<section class="mc-sec" data-t="${t}">`); return r.html().slice(a, r.html().indexOf('</section>', a) + '</section>'.length); };
  assert.equal(mine('sec-statuses'), boardSection('sec-statuses', holdBoard));
  const urgent = (src: string): string => { const a = src.lastIndexOf('<div class="mc-row">', src.indexOf('Focus the most urgent client')); return src.slice(a, src.indexOf('</div></div>', src.indexOf('data-t="hk-urgent"')) + '</div></div>'.length); };
  // the board shows F8 on its row; the default profile has none
  assert.equal(urgent(mine('sec-hotkeys')).replace('<span class="mc-none">None</span>', ''), urgent(boardSection('sec-hotkeys')).replace(/<span class="mc-chord" data-t="chord" data-bid="urgent\.0">F8.*?<\/button><\/span>/, ''));
});

test('Show statuses off: the section is the board "Statuses, Show statuses off" byte for byte, rows disabled, the master switch still works', async () => {
  const r = await rig({ names: 1, storage: { 'status-settings': { ...defaultStatusSettings(), show: false } } });
  const mine = (): string => { const a = r.html().indexOf('<section class="mc-sec" data-t="sec-statuses">'); return r.html().slice(a, r.html().indexOf('</section>', a) + '</section>'.length); };
  const a = holdBoard.indexOf('<h2>Statuses, Show statuses off</h2>');
  const from = holdBoard.lastIndexOf('<section class="mc-sec" data-t="sec-statuses">', a);
  const want = holdBoard.slice(from, holdBoard.indexOf('</section>', a) + '</section>'.length).replace('<h2>Statuses, Show statuses off</h2>', '<h2>Statuses</h2>');
  assert.equal(mine(), want);
  assert.equal(switchOf(mine(), 'statuses-on')?.on, false);
  assert.equal(switchOf(mine(), 'statuses-on')?.disabled, false);
  await r.click('statuses-on');
  assert.equal(saved(r).show, true);
  assert.ok(!mine().includes('data-state="disabled"'));
  await r.click('statuses-on');
  assert.equal(saved(r).show, false);
});

test('Hold times: six rows between Sensitivity and Notifications, a number is stored to holdS (debounced, rounded), a bad one shows the line and stores nothing', async () => {
  const r = await rig();
  let s = r.section('sec-statuses');
  assert.ok(s.indexOf('>Sensitivity<') < s.indexOf('>Hold times<') && s.indexOf('>Hold times<') < s.indexOf('>Notifications<'));
  const ids = [...s.matchAll(/data-t="hold-row" data-chip="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, ['tackled', 'attack', 'jammed', 'miningStopped', 'miningStalled', 'repaired']);
  assert.match(r.tag(s, 'hold-tackled'), /value="30" min="10" max="600"/);
  assert.match(r.tag(s, 'hold-attack'), /value="0" min="0" max="600"/);
  await r.field('input', 'hold-tackled', '45');
  assert.equal(saved(r).holdS.tackled, 30, 'nothing is written while the user types');
  r.clk.advance(500);
  await r.settle();
  assert.equal(saved(r).holdS.tackled, 45);
  await r.field('change', 'hold-attack', '12.4');
  assert.equal(saved(r).holdS.attack, 12);
  assert.equal(saved(r).holdS.tackled, 45, 'the others stay');
  await r.field('change', 'hold-jammed', '19');
  s = r.section('sec-statuses');
  assert.equal(saved(r).holdS.jammed, 20);
  assert.match(r.tag(s, 'hold-jammed'), /aria-invalid="true"/);
  assert.ok(s.includes('<b>Jammed hold: 19</b> Enter a number from 20 to 600.'));
  await r.field('change', 'hold-jammed', '25');
  assert.ok(!r.section('sec-statuses').includes('Jammed hold: 19'));
  assert.equal(saved(r).holdS.jammed, 25);
});

test('Hold times: a hold row is disabled with the hint when its chip is hidden, and with Show statuses off', async () => {
  const r = await rig();
  await r.click('chip-on', { chip: 'miningStalled' });
  let s = r.section('sec-statuses');
  const row = (x: string, id: string): string => { const a = x.indexOf(`data-t="hold-row" data-chip="${id}"`); return x.slice(x.lastIndexOf('<div class="mc-row"', a), x.indexOf('</div></div>', a)); };
  assert.ok(row(s, 'miningStalled').includes('data-state="disabled"') && row(s, 'miningStalled').includes('title="Hold needs the status shown."') && row(s, 'miningStalled').includes('<span class="mc-sr"> Hold needs the status shown.</span>'));
  assert.match(r.tag(s, 'hold-miningStalled'), /disabled/);
  assert.ok(!row(s, 'tackled').includes('disabled'));
  await r.click('statuses-on');
  s = r.section('sec-statuses');
  for (const id of ['tackled', 'attack', 'jammed', 'miningStopped', 'miningStalled', 'repaired']) assert.match(r.tag(s, `hold-${id}`), /disabled/, id);
  assert.ok(!row(s, 'tackled').includes('title='), 'no hint while only the master switch is off');
});

test('Extra wait: typing stores stallExtraWaitS (0 to 600, rounded), a bad value shows the line and is not stored, the row stays valid beside an invalid tolerance', async () => {
  const r = await rig();
  assert.match(r.tag(r.section('sec-statuses'), 'extrawait'), /value="0" min="0" max="600"/);
  await r.field('change', 'extrawait', '60.4');
  assert.equal(saved(r).stallExtraWaitS, 60);
  await r.field('change', 'extrawait', '601');
  assert.equal(saved(r).stallExtraWaitS, 60);
  assert.ok(r.section('sec-statuses').includes('<b>Extra wait: 601</b> Enter a number from 0 to 600.'));
  await r.field('change', 'extrawait', '0');
  assert.equal(saved(r).stallExtraWaitS, 0);
  await r.field('change', 'tolerance', '150');
  const s = r.section('sec-statuses');
  assert.ok(s.includes('<b>Mining stall tolerance: 150</b>'));
  assert.ok(!/aria-invalid/.test(r.tag(s, 'extrawait')) && !s.includes('<b>Extra wait:'));
});

// ---- the tick must not rebuild a view that did not change (a slider drag or an open picker would break) -----------------------------------------------------
test('no characters (EVE not running): the 1 Hz tick does not rebuild the page', async () => {
  const r = await rig({ names: 0 });
  assert.ok(r.html().includes('No EVE client found'));
  const writes = r.root.writes as number;
  r.clk.advance(3000);
  await r.settle();
  assert.equal(r.root.writes, writes);
});

test('with characters and an unchanged status the tick does not rebuild either; a changed one does', async () => {
  const r = await rig({ names: 2, views: { [KEYS[0]]: status(chip('tackled', { tackle: 'scramble' })) } });
  const writes = r.root.writes as number;
  r.clk.advance(3000);
  await r.settle();
  assert.equal(r.root.writes, writes);
  r.views[KEYS[1]] = status(chip('attack', { dpsIn: 90 }));
  r.clk.advance(1000);
  await r.settle();
  assert.ok((r.root.writes as number) > writes);
});

// ---- focus after a redraw: a number input has no selection API, the caret must go to the end -------------------------------------------------------------
class FakeInput {
  attrs: Record<string, string>; parent: El | null = null; log: string[] = []; selectionStart: number | null = null; selectionEnd: number | null = null; disabled = false; private v: string;
  constructor(public type: string, t: string, value: string) { this.attrs = { 'data-t': t }; this.v = value; }
  get value(): string { return this.v; }
  set value(x: string) { this.v = x; this.log.push(`value=${x}`); }
  getAttribute(n: string): string | null { return Object.hasOwn(this.attrs, n) ? this.attrs[n] : null; }
  closest(sel: string): unknown { return sel === `[data-t="${this.attrs['data-t']}"]` ? this : null; }
  focus(): void { this.log.push('focus'); }
  setSelectionRange(a: number, b: number): void { if (this.type === 'number') throw new Error('no selection on a number input'); this.log.push(`range=${a},${b}`); }
}

test('the redraw after a bad number puts the caret at the END of the recreated number input (no setSelectionRange on it)', async () => {
  (globalThis as Any).HTMLInputElement = FakeInput;
  try {
    const r = await rig({ names: 1 });
    const old = new FakeInput('number', 'thot', '5000');
    const fresh = new FakeInput('number', 'thot', '5000');
    (globalThis as Any).document.activeElement = old;
    r.root.contains = () => true;
    r.root.querySelectorAll = (sel: string) => (sel === '[data-t="thot"]' ? [fresh] : []);
    r.on.change({ target: old });
    await r.settle();
    assert.deepEqual(fresh.log.slice(0, 3), ['focus', 'value=', 'value=5000'], 'focus, then the value is set again so the caret is at the end');
    assert.ok(!fresh.log.some((x) => x.startsWith('range')));
    assert.equal(fresh.value, '5000');
  } finally { delete (globalThis as Any).HTMLInputElement; }
});

test('a text input keeps its selection through a redraw (setSelectionRange)', async () => {
  (globalThis as Any).HTMLInputElement = FakeInput;
  try {
    const r = await rig({ names: 1 });
    const old = new FakeInput('text', 'label-font', 'abc');
    old.selectionStart = 1; old.selectionEnd = 2;
    const fresh = new FakeInput('text', 'label-font', 'abc');
    (globalThis as Any).document.activeElement = old;
    r.root.contains = () => true;
    r.root.querySelectorAll = (sel: string) => (sel === '[data-t="label-font"]' ? [fresh] : []);
    r.on.change({ target: old });
    await r.settle();
    assert.deepEqual(fresh.log.slice(0, 2), ['focus', 'range=1,2']);
    assert.ok(!fresh.log.some((x) => x.startsWith('value=')));
  } finally { delete (globalThis as Any).HTMLInputElement; }
});

// ---- status looks: the Status look control in Thumbnails -------------------------------------------------------------------------------------
const lookStorage = (mutate: (p: ReturnType<typeof defaultProfile>) => void): Record<string, unknown> => {
  const p = defaultProfile('p1', 'P'); mutate(p);
  return { [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: p };
};
const LOOK_FROM = '<h3 class="mc-sh">Status</h3><div class="mc-row" data-t="look-row"';
const lookBlock = (src: string, from = 0): string => { const a = src.indexOf(LOOK_FROM, from); const b = src.indexOf('data-t="look-note">', a); return src.slice(a, src.indexOf('</p>', b) + 4); };
const radios = (src: string): { look: string; checked: boolean; tab: string; disabled: boolean }[] =>
  [...src.matchAll(/<button class="mc-look-opt"([^>]*)>/g)].map((m) => ({ look: /data-look="(\w+)"/.exec(m[1])![1], checked: /aria-checked="true"/.test(m[1]), tab: /tabindex="(-?\d)"/.exec(m[1])![1], disabled: /\sdisabled/.test(m[1]) }));
// The copy-only delta of board-copy-2026-11-26 changes the Badges card text and the look note; the 2026-11-11 snapshot draws the old text.
// noBadgesNote maps this view's text back to the snapshot's by exact substitutions, each of which must match (the badges card once, the note when the slice holds it).
const LOOK_COPY_EDITS: Array<[string, string]> = [
  ['The badges show only while the client has a status.</span>', 'It is there only while the client has a status.</span>'],
  ['While Show status frame is on, every look keeps the coloured border', 'Every look keeps the coloured border'],
];
const noBadgesNote = (s: string): string => {
  assert.ok(s.includes(LOOK_COPY_EDITS[0][0]), 'the Badges card carries the new copy');
  assert.ok(!s.includes('More resource consuming'), 'the Badges card claims no extra cost');
  let t = s;
  for (const [from, to] of LOOK_COPY_EDITS) {
    if (from === LOOK_COPY_EDITS[1][0] && !s.includes('data-t="look-note"')) continue;
    assert.ok(t.includes(from), `the copy edit matches: ${from}`);
    t = t.replace(from, to);
  }
  return t;
};
const lookBtn = (r: Awaited<ReturnType<typeof rig>>, look: string): El => el('button', { role: 'radio', 'data-look': look }, el('div', { 'data-t': 'look', role: 'radiogroup' }));

test('Status look: the row, its cards and the note are the board markup, byte for byte (Chip selected, enabled); sits after Label size and before Highlight', async () => {
  const r = await rig({ names: 1 });
  const mine = lookBlock(r.html());
  assert.ok(mine.length > 500);
  assert.equal(noBadgesNote(mine), lookBlock(board));
  const h = r.html();
  assert.ok(h.indexOf('data-t="label-px"') < h.indexOf(LOOK_FROM) && h.indexOf(LOOK_FROM) < h.indexOf('<h3 class="mc-sh">Highlight</h3>'));
  assert.deepEqual(radios(mine), [{ look: 'chip', checked: true, tab: '0', disabled: false }, { look: 'strip', checked: false, tab: '-1', disabled: false }, { look: 'badges', checked: false, tab: '-1', disabled: false }]);
  assert.match(mine, /<span class="mc-look-t">Chip<span class="mc-look-tag">Default<\/span><\/span>/);
  assert.ok(!mine.includes('mc-scope'), 'per profile: no App setting badge');
});

test('Status look: a stored Strip or Badges profile selects that card (roving tabindex); an old profile with no look shows Chip', async () => {
  for (const look of ['strip', 'badges'] as const) {
    const r = await rig({ names: 1, storage: lookStorage((p) => { p.look = look; }) });
    const rs = radios(lookBlock(r.html()));
    assert.deepEqual(rs.filter((x) => x.checked).map((x) => x.look), [look]);
    assert.deepEqual(rs.map((x) => [x.look, x.tab]), [['chip', '-1'], ['strip', look === 'strip' ? '0' : '-1'], ['badges', look === 'badges' ? '0' : '-1']]);
  }
  const old = lookStorage(() => {});
  delete (old[K.profile('p1')] as Any).look;
  const r = await rig({ names: 1, storage: old });
  assert.deepEqual(radios(lookBlock(r.html())).filter((x) => x.checked).map((x) => x.look), ['chip']);
});

test('Status look: clicking a card writes look to the active profile, saved at once, and survives a reload', async () => {
  const r = await rig({ names: 1 });
  const b = lookBtn(r, 'strip');
  r.on.click({ target: b });
  await r.settle();
  assert.equal(r.app.store.profile().look, 'strip');
  assert.deepEqual(radios(lookBlock(r.html())).filter((x) => x.checked).map((x) => x.look), ['strip']);
  const written = r.sets.filter((x) => x.key === K.profile('p1')).at(-1)!;
  assert.equal(written.value.look, 'strip');
  const again = await rig({ names: 1, storage: { [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: written.value } });
  assert.equal(again.app.store.profile().look, 'strip');
  r.on.click({ target: lookBtn(r, 'wide') }); // not a look: nothing
  await r.settle();
  assert.equal(r.app.store.profile().look, 'strip');
  r.on.click({ target: lookBtn(r, 'badges') });
  await r.settle();
  assert.equal(r.app.store.profile().look, 'badges');
});

test('Status look: arrow keys move the choice from card to card like the anchor pickers (wrapping), skipping nothing when enabled', async () => {
  const r = await rig({ names: 1 });
  const group = el('div', { 'data-t': 'look', role: 'radiogroup' });
  const cards = ['chip', 'strip', 'badges'].map((l) => el('button', { role: 'radio', 'data-look': l }, group));
  (group as Any).querySelectorAll = (sel: string) => (sel === '[role="radio"]:not([disabled])' ? cards : []);
  const key = async (from: number, k: string): Promise<void> => { r.on.keydown({ key: k, target: cards[from], preventDefault() {} }); await r.settle(); };
  await key(0, 'ArrowRight');
  assert.equal(r.app.store.profile().look, 'strip');
  await key(1, 'ArrowDown');
  assert.equal(r.app.store.profile().look, 'badges');
  await key(2, 'ArrowRight');
  assert.equal(r.app.store.profile().look, 'chip', 'wraps');
  await key(0, 'ArrowLeft');
  assert.equal(r.app.store.profile().look, 'badges', 'wraps backwards');
});

test('Status look: with Show statuses off the row is disabled like the board, every card disabled, the choice kept, the extra sentence in the sub text', async () => {
  const r = await rig({ names: 1, storage: { ...lookStorage((p) => { p.look = 'strip'; }), 'status-settings': { ...defaultStatusSettings(), show: false } } });
  const mine = lookBlock(r.html());
  assert.ok(mine.includes('data-t="look-row" data-state="disabled"'));
  assert.deepEqual(radios(mine), [{ look: 'chip', checked: false, tab: '-1', disabled: true }, { look: 'strip', checked: true, tab: '0', disabled: true }, { look: 'badges', checked: false, tab: '-1', disabled: true }]);
  assert.ok(mine.includes('Saved with this profile. Show statuses is off, so no look is drawn; the choice is kept.'));
  const disabledBoard = board.slice(board.indexOf('<div class="mc-row" data-t="look-row" data-state="disabled">'));
  const strip = (s: string): string => s.replace(/aria-checked="\w+"/g, '').replace(/tabindex="-?\d"/g, '');
  assert.equal(strip(noBadgesNote(mine.slice(mine.indexOf('<div class="mc-row"'), mine.indexOf('<p class="mc-note"')))), strip(disabledBoard.slice(0, disabledBoard.indexOf('<p class="mc-note"'))));
  r.on.click({ target: Object.assign(lookBtn(r, 'chip'), { disabled: true }) });
  await r.settle();
  assert.equal(r.app.store.profile().look, 'strip', 'a disabled card does nothing');
});

test('Status look: without the Game events permission the row is disabled and says so; the choice is kept', async () => {
  const r = await rig({ names: 1, gamelog: false, storage: lookStorage((p) => { p.look = 'badges'; }) });
  const mine = lookBlock(r.html());
  assert.ok(mine.includes('data-t="look-row" data-state="disabled"'));
  assert.ok(radios(mine).every((x) => x.disabled));
  assert.deepEqual(radios(mine).filter((x) => x.checked).map((x) => x.look), ['badges']);
  assert.ok(mine.includes('Saved with this profile. Statuses need the Game events permission, so no look is drawn; the choice is kept.'));
});

test('Status look: the label rows follow the look: Strip keeps them enabled with the name hidden except Label colour; Chip and Badges disable all of them', async () => {
  const dis = (html: string, t: string): boolean => /\sdisabled/.test(new RegExp(`<[^>]*data-t="${t}"[^>]*>`).exec(html)?.[0] ?? '');
  for (const look of ['strip', 'chip', 'badges'] as const) {
    const r = await rig({ names: 1, storage: lookStorage((p) => { p.look = look; p.label.show = false; }) });
    const h = r.html();
    assert.equal(dis(h, 'label-color'), true, `${look}: Label colour`);
    for (const t of ['label-bg', 'label-bg-opacity', 'label-font', 'label-px']) assert.equal(dis(h, t), look !== 'strip', `${look}: ${t}`);
    assert.equal(/data-t="label-anchor"/.test(h) && /<span class="mc-anchor" role="radiogroup" aria-label="Label position" data-t="label-anchor"><button[^>]*\sdisabled/.test(h), look !== 'strip', `${look}: position`);
  }
  const on = await rig({ names: 1, storage: lookStorage((p) => { p.look = 'chip'; p.label.show = true; }) });
  assert.equal(dis(on.html(), 'label-color'), false);
});

test('Status look: the copy of "Show character name" and the Statuses note name the looks (the 2026-11-03 board)', async () => {
  const r = await rig({ names: 1 });
  const h = r.html();
  assert.ok(h.includes('A skipped character keeps a band for its marker. With the name hidden, Chip and Badges drop the band and Strip keeps it for the status.'));
  assert.ok(!h.includes('The status chip sits in this band'));
  assert.ok(h.includes('How a thumbnail shows its status is the profile’s Status look (Thumbnails): one chip in the name band, a status strip, or corner badges. The Characters table lists every status. While Show status frame is on, the border shows the level in every look: dashed red for tackled or under attack, dotted amber for light incoming damage, jammed, mining stopped or stalled.'));
});

test('Hold times: the hold-state frame ("Statuses, hold states") is the board markup, byte for byte (review L7)', async () => {
  const r = await rig({ names: 1 });
  await r.field('change', 'hold-tackled', '5');
  await r.click('chip-on', { chip: 'miningStalled' });
  await r.field('change', 'hold-attack', '45');
  const a = holdBoard.indexOf('<h2>Statuses, hold states</h2>');
  assert.ok(a > 0, 'the board has the frame');
  const from = holdBoard.lastIndexOf('<section class="mc-sec" data-t="sec-statuses">', a);
  const want = holdBoard.slice(from, holdBoard.indexOf('</section>', a) + '</section>'.length).replace('<h2>Statuses, hold states</h2>', '<h2>Statuses</h2>');
  const i = r.html().indexOf('<section class="mc-sec" data-t="sec-statuses">');
  assert.equal(r.html().slice(i, r.html().indexOf('</section>', i) + '</section>'.length), want);
});

test('Show status frame: on by default, saved when switched, disabled while Show statuses is off; chips and notifications stay as they are', async () => {
  const r = await rig();
  let s = r.section('sec-statuses');
  assert.deepEqual(switchOf(s, 'frame-on'), { on: true, disabled: false, label: 'Show status frame' });
  await r.click('frame-on');
  assert.equal(saved(r).frame, false);
  assert.equal(saved(r).show, true);
  assert.equal(saved(r).notify.on, true);
  assert.ok(Object.values(saved(r).chips).every(Boolean), 'every chip stays on');
  s = r.section('sec-statuses');
  assert.equal(switchOf(s, 'frame-on')?.on, false);
  await r.click('statuses-on');
  s = r.section('sec-statuses');
  assert.equal(switchOf(s, 'frame-on')?.disabled, true);
  assert.equal(saved(r).frame, false, 'the choice is kept');
});
