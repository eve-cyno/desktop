// The view on a fake DOM and fake ports: states, filters, sort, jumps, location, refresh timing, copy, footer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc, type El } from './fakedom.js';
import { answer, fakeClock, flush, raw, ROWS, T0 } from './fixtures.js';

(globalThis as any).document = doc;
const { createView } = await import('../src/pages/mainview.js');
const { footer } = await import('../src/pages/legal.js');
type Ports = import('../src/pages/mainview.js').Ports;

const H = 3_600_000, MIN = 60_000;
interface Rig { root: El; clock: ReturnType<typeof fakeClock>; calls: { tool: string; arguments: Record<string, unknown> }[]; routes: [unknown, number][]; copies: string[]; ports: Ports;
  layers: { markers: any[] }[]; clears: number; mapVer: string | undefined | Error; mapFail: boolean; next: unknown[]; settings: Record<string, unknown>; loc: { granted: boolean; sys: number | null }; visible: boolean; vis: ((v: boolean) => void)[]; known: Set<string>; fireSettings: () => void; settingsCbs: (() => void)[] }

function rig(next: unknown[] = [answer()]): Rig {
  const clock = fakeClock();
  const r: Rig = { root: doc.createElement('div'), clock, calls: [], routes: [], copies: [], layers: [], clears: 0, mapVer: '1.2.0', mapFail: false, next, settings: {}, loc: { granted: false, sys: null }, visible: true, vis: [], known: new Set(['Jita']), ports: null as any, settingsCbs: [], fireSettings: () => { for (const c of r.settingsCbs) c(); } };
  r.ports = {
    clock,
    dataCall: async p => { r.calls.push(p); const a = r.next.length > 1 ? r.next.shift() : r.next[0]; if (a instanceof Error) throw a; return a as any; },
    route: async (from, to) => { r.routes.push([from, to]); return { epoch: 1, found: true, jumps: (to % 7) + 1, legs: [] }; },
    mapSystem: async n => (r.known.has(n) ? n : null),
    settings: async () => r.settings, onSettings: cb => { r.settingsCbs.push(cb); },
    location: { granted: async () => r.loc.granted, firstCharacter: async () => 90000001, get: async () => (r.loc.sys === null ? null : { solar_system_id: r.loc.sys }) },
    mapVersion: async () => { if (r.mapVer instanceof Error) throw r.mapVer; return r.mapVer; },
    mapSet: async m => { if (r.mapFail) throw { code: 'not_permitted' }; r.layers.push({ markers: m }); },
    mapClear: async () => { r.clears++; },
    copy: t => { r.copies.push(t); return true; },
    visible: () => r.visible, onVisibility: cb => { r.vis.push(cb); },
  };
  return r;
}
const start = async (r: Rig): Promise<ReturnType<typeof createView>> => {
  r.root.append(footer() as unknown as El);
  const v = createView(r.root as unknown as HTMLElement, r.ports, () => { const f = r.root.kids[0]!; r.root.append(f); });
  await v.ready; await flush();
  return v;
};
const q = (r: Rig, t: string): El[] => r.root.all().filter(e => e.getAttribute('data-t') === t);
const one = (r: Rig, t: string): El => { const e = q(r, t); assert.equal(e.length, 1, `exactly one ${t}`); return e[0]!; };
const txt = (r: Rig, t: string): string => one(r, t).textContent;
const rowsOf = (r: Rig): string[] => q(r, 'row').map(e => e.all().find(k => k.getAttribute('data-t') === 'row-system')!.textContent.split(' ')[0]!);
const click = (e: El): void => { e.fire('click'); };
const pick = (e: El, v: string): void => { e.value = v; e.fire('change'); };

test('the first answer fills the band, the table and the count; one call with hub all and limit 50, no location in it', async () => {
  const r = rig(); const v = await start(r);
  assert.deepEqual(r.calls, [{ tool: 'get_thera_connections', arguments: { hub: 'all', limit: 50 } }]);
  assert.equal(one(r, 'band-age').getAttribute('data-state'), 'ok');
  assert.equal(txt(r, 'band-count'), 'Connections5 openThera 3, Turnur 2');
  assert.equal(txt(r, 'shown-count'), 'Showing 5 of 5');
  assert.equal(q(r, 'row').length, 5);
  assert.ok(q(r, 'cut-note').length === 0);
  v.dispose();
});

test('a row reads as the board writes it: hub, space, system, region title, type, signatures, lifetime, age', async () => {
  const r = rig([answer([ROWS[2]!])]); const v = await start(r);
  const row = one(r, 'row');
  assert.equal(row.getAttribute('data-space'), 'low'); assert.equal(row.getAttribute('data-eol'), '1');
  const f = (t: string): string => row.all().find(k => k.getAttribute('data-t') === t)!.textContent;
  assert.equal(f('row-hub'), 'Thera'); assert.equal(f('row-space'), 'LS 0.3'); assert.equal(f('row-system'), 'Tama The Citadel');
  assert.equal(f('row-type'), 'K162 · XL'); assert.equal(f('row-exit-sig'), 'HLM-441'); assert.equal(f('row-hub-sig'), 'QWE-770');
  assert.equal(f('row-life'), '3 h left, end of life'); assert.equal(f('row-updated'), '2m');
  assert.equal(row.all().find(k => k.getAttribute('data-t') === 'row-system')!.getAttribute('title'), 'Tama, The Citadel');
  v.dispose();
});

test('the loading state shows before the answer', async () => {
  const r = rig([answer()]); r.root.append(footer() as unknown as El);
  let release!: (a: any) => void;
  r.ports.dataCall = () => new Promise(res => { release = res; });
  const v = createView(r.root as unknown as HTMLElement, r.ports, () => undefined);
  await flush();
  assert.equal(one(r, 'band-age').getAttribute('data-state'), 'loading');
  assert.equal(one(r, 'state-empty').textContent, 'Loading connectionsAsking the data service.');
  release(answer()); await v.ready; await flush();
  assert.equal(q(r, 'state-empty').length, 0);
  v.dispose();
});

test('every failure reason is its own state; none of them is an empty list', async () => {
  const cases: [string, unknown, string, string, string][] = [
    ['quota', { ok: false, reason: 'quota', message: 'm', retryAfterSec: 42 }, 'quota', 'Out of free data calls for now', 'Try again in a few minutes. Add a free data key in Settings > AI to lift the limit.'],
    ['key_required', { ok: false, reason: 'key_required', message: 'm' }, 'key', 'A data key is needed', 'The data service wants a key for this call. Add a free data key in Settings > AI.'],
    ['key_rejected', { ok: false, reason: 'key_rejected', message: 'm' }, 'key', 'A data key is needed', 'The data service wants a key for this call. Add a free data key in Settings > AI.'],
    ['unavailable', { ok: false, reason: 'unavailable', message: 'm' }, 'unavailable', 'No connections to show', 'The connection list is not available right now. It is tried again every 5 minutes.'],
    ['ok without data', { ok: true, tool: 't', text: 'x', data: null, attribution: null }, 'unavailable', 'No connections to show', 'The connection list is not available right now. It is tried again every 5 minutes.'],
    ['thrown', new Error('boom'), 'unavailable', 'No connections to show', 'The connection list is not available right now. It is tried again every 5 minutes.'],
  ];
  for (const [name, a, state, title, text] of cases) {
    const r = rig([a]); const v = await start(r);
    assert.equal(one(r, 'band-age').getAttribute('data-state'), state, name);
    assert.equal(one(r, 'state-error').textContent.startsWith(title + text), true, name);
    assert.equal(q(r, 'row').length, 0, name); assert.equal(q(r, 'state-empty').length, 0, name);
    assert.equal(txt(r, 'band-count'), 'Connections-', name);
    v.dispose();
  }
});

test('quota names the wait in the band; a rate_limited rejection of the host reads as quota', async () => {
  const r = rig([{ ok: false, reason: 'quota', message: 'm', retryAfterSec: 42 }]); const v = await start(r);
  assert.equal(one(r, 'band-age').all().find(k => k.hasClass('th-sub'))!.textContent, 'Next try in 5 min.', 'the wait is the real floor, never a bare retry-after');
  v.dispose();
  const e = Object.assign(new Error('x'), { code: 'rate_limited' });
  const r2 = rig([e]); const v2 = await start(r2);
  assert.equal(one(r2, 'band-age').getAttribute('data-state'), 'quota');
  v2.dispose();
});

test('the key state says where to set the key inside the board message; no element of its own', async () => {
  const r = rig([{ ok: false, reason: 'key_required', message: 'm' }]); const v = await start(r);
  assert.equal(q(r, 'key-fix').length, 0);
  assert.ok(txt(r, 'state-error').includes('Add a free data key in Settings > AI.'));
  assert.equal(q(r, 'state-error')[0]!.all().filter(e => e.tag === 'button').length, 0);
  v.dispose();
});

test('the quota and no-copy states carry no button of their own (the band holds Refresh)', async () => {
  for (const a of [{ ok: false, reason: 'quota', message: 'm', retryAfterSec: 42 }, { ok: false, reason: 'unavailable', message: 'm' }]) {
    const r = rig([a]); const v = await start(r);
    assert.equal(q(r, 'state-error')[0]!.all().filter(e => e.tag === 'button').length, 0);
    v.dispose();
  }
});

test('an answer with no connection is the empty state, with 0 open', async () => {
  const r = rig([answer([])]); const v = await start(r);
  assert.equal(txt(r, 'state-empty'), 'No open connectionsEvE-Scout lists none right now. The page looks again in 5 minutes.');
  assert.equal(txt(r, 'band-count'), 'Connections0 openThera 0, Turnur 0'); assert.equal(txt(r, 'shown-count'), 'Showing 0 of 0');
  v.dispose();
});

test('rows cut: the count, the note and the shown line follow the board', async () => {
  const r = rig([answer(ROWS, 62)]); const v = await start(r);
  assert.equal(txt(r, 'band-count'), 'Connections5 open57 more not shown');
  assert.equal(txt(r, 'shown-count'), 'Showing 5 of 62');
  assert.equal(txt(r, 'cut-note'), '57 rows cut: the service lists the 50 shortest-lived connections.');
  v.dispose();
});

test('the filters cut the loaded copy and call nothing', async () => {
  const r = rig(); const v = await start(r);
  pick(one(r, 'filter-hub'), 'turnur'); assert.deepEqual(rowsOf(r).sort(), ['J115422', 'Sirppala']);
  pick(one(r, 'filter-space'), 'wh'); assert.deepEqual(rowsOf(r), ['J115422']);
  pick(one(r, 'filter-hub'), 'all'); pick(one(r, 'filter-space'), 'all');
  assert.equal(q(r, 'filter-ship').length, 0, 'no ship size select on the page');
  assert.equal(one(r, 'filter-fits').parent!.textContent, ' Fits my ship (Large)');
  const fits = one(r, 'filter-fits'); fits.checked = true; fits.fire('change');
  assert.deepEqual(rowsOf(r).sort(), ['1DQ1-A', 'Perimeter', 'Sirppala', 'Tama'], 'the default saved size Large');
  assert.equal(txt(r, 'shown-count'), 'Showing 4 of 5');
  r.settings = { fitsMyShip: true, shipSize: 'capital' }; r.fireSettings(); await flush();
  assert.equal(one(r, 'filter-fits').parent!.textContent, ' Fits my ship (Capital)');
  assert.deepEqual(rowsOf(r), ['1DQ1-A'], 'the table follows the saved size');
  assert.equal(r.calls.length, 1, 'filters never call the service');
  v.dispose();
});

test('a filter that hides everything has its own line, naming the filters', async () => {
  const r = rig(); const v = await start(r);
  pick(one(r, 'filter-hub'), 'turnur'); pick(one(r, 'filter-space'), 'low');
  const f = one(r, 'filter-fits'); f.checked = true; f.fire('change');
  assert.equal(txt(r, 'state-filtered'), 'No connection matchesTurnur has no low-sec exit that takes a Large ship right now. Widen a filter.');
  assert.equal(txt(r, 'shown-count'), 'Showing 0 of 5');
  assert.equal(q(r, 'state-empty').length, 0);
  v.dispose();
});

test('the settings are the first filters, and a value outside the enums falls back', async () => {
  const r = rig(); r.settings = { hub: 'turnur', space: 'bogus', fitsMyShip: true, shipSize: 'medium' };
  const v = await start(r);
  assert.equal(one(r, 'filter-hub').value, 'turnur'); assert.equal(one(r, 'filter-space').value, 'all');
  assert.deepEqual(rowsOf(r), ['J115422', 'Sirppala']);
  v.dispose();
});

test('location off: jumps read n/a, a typed system gives the jumps from there (the Map route gets the name, never the data service)', async () => {
  const r = rig(); const v = await start(r);
  const note = one(r, 'loc-note');
  assert.ok(note.textContent.startsWith('Jumps need your location, and the location permission is off. It is optional and stays on this machine. Or type a system: '));
  assert.deepEqual(q(r, 'row-jumps').map(e => e.textContent), rowsOf(r).map(n => (n === 'J115422' ? '-' : 'n/a')));
  assert.equal(r.routes.length, 0);
  const input = one(r, 'loc-input'); input.value = 'Jita'; input.fire('change'); await flush();
  assert.equal(txt(r, 'loc-note'), 'Jumps counted from Jita (typed). Change');
  assert.ok((r.routes.length as number) === 4 && r.routes.every(([f]) => f === 'Jita'), 'one route per K-space exit, from the typed name');
  assert.ok(q(r, 'row-jumps').every(e => e.textContent !== 'n/a'));
  assert.ok(r.calls.every(c => !('near' in c.arguments) && Object.keys(c.arguments).join() === 'hub,limit'));
  click(one(r, 'loc-type')); await flush();
  assert.equal(txt(r, 'loc-note').startsWith('Jumps need your location'), true);
  v.dispose();
});

test('an unknown typed system is refused and nothing changes', async () => {
  const r = rig(); const v = await start(r);
  const input = one(r, 'loc-input'); input.value = 'Nowhere'; input.fire('change'); await flush();
  assert.equal(input.getAttribute('aria-invalid'), 'true'); assert.equal(r.routes.length, 0);
  v.dispose();
});

test('suggestions: at most 5, from the exit systems, by prefix', async () => {
  const rows = ['Aa1', 'Aa2', 'Aa3', 'Aa4', 'Aa5', 'Aa6', 'Bb'].map((s, i) => raw({ system: s, id: 30000000 + i, leftMs: 9 * H, sig: `SG${i}-000`, hubSig: `HB${i}-000` }));
  const r = rig([answer(rows)]); const v = await start(r);
  const input = one(r, 'loc-input'); input.value = 'aa'; input.fire('input');
  assert.deepEqual(one(r, 'loc-suggest').kids.map(k => k.textContent), ['Aa1', 'Aa2', 'Aa3', 'Aa4', 'Aa5']);
  input.value = 'zz'; input.fire('input'); assert.equal(one(r, 'loc-suggest').kids.length, 0);
  v.dispose();
});

test('location on: the jumps come from the Map route with the system id, sorted shortest first, wormhole exits last', async () => {
  const r = rig(); r.loc = { granted: true, sys: 30000142 }; const v = await start(r);
  assert.equal(q(r, 'loc-note').length, 0);
  assert.ok(r.routes.length === 4 && r.routes.every(([f]) => f === 30000142));
  const jumps = q(r, 'row-jumps').map(e => e.textContent);
  assert.equal(jumps[4], '-'); assert.equal(rowsOf(r)[4], 'J115422');
  const nums = jumps.slice(0, 4).map(Number); assert.deepEqual([...nums].sort((a, b) => a - b), nums);
  v.dispose();
});

test('a failed route leaves the jumps blank, never 0', async () => {
  const r = rig(); r.loc = { granted: true, sys: 30000142 };
  r.ports.route = async () => { throw new Error('map down'); };
  const v = await start(r);
  assert.ok(q(r, 'row-jumps').every(e => e.textContent === '-' && e.getAttribute('data-blank') === '1'));
  v.dispose();
});

test('refresh: never more often than every 5 minutes, the button included; the timer asks again at 5 minutes', async () => {
  const r = rig(); const v = await start(r);
  assert.equal((one(r, 'band-refresh') as any).disabled, true);
  click(one(r, 'band-refresh')); await flush(); assert.equal(r.calls.length, 1);
  r.clock.advance(4 * MIN); await flush(); assert.equal(r.calls.length, 1);
  r.clock.advance(MIN); await flush(); assert.equal(r.calls.length, 2, 'the timer fired at 5 minutes');
  v.dispose();
});

test('a hidden page keeps no timer and asks nothing; becoming visible after the floor asks once', async () => {
  const r = rig(); const v = await start(r);
  r.visible = false; r.vis.forEach(f => f(false));
  assert.equal(r.clock.timers.length, 0, 'no timer while hidden');
  r.clock.advance(30 * MIN); await flush(); assert.equal(r.calls.length, 1);
  r.visible = true; r.vis.forEach(f => f(true)); await flush(); assert.equal(r.calls.length, 2);
  v.dispose();
});

test('a failed refresh after a good copy keeps the rows, dimmed, and says stale after 30 minutes', async () => {
  const r = rig([answer(), { ok: false, reason: 'unavailable', message: 'm' }]); const v = await start(r);
  r.clock.advance(5 * MIN); await flush();
  assert.equal(one(r, 'band-age').getAttribute('data-state'), 'unavailable');
  assert.equal(txt(r, 'band-age').includes('Showing the copy from 12:00 UTC.'), true);
  assert.equal(q(r, 'row').length, 5);
  r.clock.advance(30 * MIN); await flush();
  assert.equal(one(r, 'band-age').getAttribute('data-state'), 'stale');
  assert.ok(txt(r, 'band-age').startsWith('DataStale: '));
  assert.equal(r.root.all().find(e => e.hasClass('th-wrap'))!.getAttribute('data-stale'), '1');
  v.dispose();
});

test('the lifetimes count down each minute without a data call; end of life flips at 4 hours', async () => {
  const r = rig([answer([raw({ system: 'Perimeter', id: 30000144, leftMs: 4 * H + 30 * 1000 })])]); const v = await start(r);
  assert.equal(txt(r, 'row-life'), '4 h left'); assert.equal(one(r, 'row').hasAttribute('data-eol'), false);
  r.clock.advance(MIN); await flush();
  assert.equal(txt(r, 'row-life'), '3 h left, end of life'); assert.equal(one(r, 'row').getAttribute('data-eol'), '1');
  assert.equal(r.calls.length, 1);
  v.dispose();
});

test('copying a signature puts it on the clipboard and reads Copied for two seconds', async () => {
  const r = rig([answer([ROWS[0]!])]); const v = await start(r);
  click(one(r, 'row-exit-sig')); await flush();
  assert.deepEqual(r.copies, ['KQP-138']); assert.equal(txt(r, 'row-exit-sig'), 'Copied');
  assert.equal(one(r, 'row-exit-sig').getAttribute('aria-label'), 'Copy exit signature KQP-138');
  r.clock.advance(2000); await flush();
  assert.equal(txt(r, 'row-exit-sig'), 'KQP-138');
  click(one(r, 'row-hub-sig')); assert.deepEqual(r.copies, ['KQP-138', 'ABC-123']);
  v.dispose();
});

test('the footer stays the last child of the root through every state', async () => {
  const r = rig([answer(), { ok: false, reason: 'quota', message: 'm', retryAfterSec: 5 }]); const v = await start(r);
  const last = (): string => r.root.kids[r.root.kids.length - 1]!.getAttribute('data-t') ?? '';
  assert.equal(last(), 'foot');
  r.clock.advance(5 * MIN); await flush(); assert.equal(last(), 'foot');
  pick(one(r, 'filter-hub'), 'turnur'); assert.equal(last(), 'foot');
  const input = q(r, 'loc-input')[0]!; input.value = 'Jita'; input.fire('change'); await flush(); assert.equal(last(), 'foot');
  assert.equal(r.root.kids.filter(k => k.getAttribute('data-t') === 'foot').length, 1);
  v.dispose();
});

test('the page makes no request of its own: only the data service call, the Map and ESI go through the ports', async () => {
  const r = rig(); r.loc = { granted: true, sys: 30000142 }; const v = await start(r);
  assert.ok(r.calls.every(c => c.tool === 'get_thera_connections'));
  assert.equal(JSON.stringify(r.calls).includes('30000142'), false, 'the location is not in any data call');
  v.dispose();
});

test('dispose clears every timer', async () => {
  const r = rig(); const v = await start(r); v.dispose();
  assert.equal(r.clock.timers.length, 0);
});

void T0;

test('map: the toggle pushes the K-space exits, the wormhole exit is left out; off clears the layer', async () => {
  const r = rig(); const v = await start(r);
  const b = one(r, 'band-map'); assert.equal((b as any).disabled, false);
  assert.equal(r.layers.length, 0);
  click(b); await flush();
  assert.equal(r.layers.length, 1);
  assert.deepEqual(r.layers[0]!.markers.map(m => m.system).sort(), [30000144, 30002000, 30002813, 30004759]);
  assert.equal(one(r, 'band-map').getAttribute('aria-pressed'), 'true');
  click(one(r, 'band-map')); await flush();
  assert.equal(r.clears, 1); assert.equal(r.layers.length, 1);
  assert.equal(one(r, 'band-map').getAttribute('aria-pressed'), 'false');
  v.dispose();
});

test('map: a refresh pushes the layer again, a filter change pushes the shown rows', async () => {
  const r = rig(); const v = await start(r);
  click(one(r, 'band-map')); await flush();
  pick(one(r, 'filter-hub'), 'turnur'); await flush();
  assert.deepEqual(r.layers.at(-1)!.markers.map(m => m.system), [30002000]);
  const n = r.layers.length;
  r.clock.advance(6 * MIN); await flush(); // the refresher asks again after 5 minutes
  assert.ok(r.layers.length > n, 'pushed again after the refresh');
  v.dispose();
});

test('map: no Map plugin, or one older than 1.2, switches the button off and says so; the table keeps working', async () => {
  for (const [ver, text] of [[undefined, 'The Map plugin is not available, so no exit markers.'], ['1.1.0', 'The Map plugin is too old for exit markers: it needs version 1.2.'], [new Error('x'), 'The Map plugin is not available, so no exit markers.']] as const) {
    const r = rig(); r.mapVer = ver; const v = await start(r);
    assert.equal((one(r, 'band-map') as any).disabled, true);
    assert.ok(txt(r, 'band-age').includes(text), txt(r, 'band-age'));
    click(one(r, 'band-map')); await flush();
    assert.equal(r.layers.length, 0); assert.equal(r.clears, 0);
    assert.equal(q(r, 'row').length, 5);
    v.dispose();
  }
});

test('map: a failed setLayer turns the toggle off without breaking the page', async () => {
  const r = rig(); r.mapFail = true; const v = await start(r);
  click(one(r, 'band-map')); await flush();
  assert.equal((one(r, 'band-map') as any).disabled, true);
  assert.equal(q(r, 'row').length, 5);
  v.dispose();
});

test('map: closing the page clears the layer only when it was shown', async () => {
  const r = rig(); const v = await start(r);
  v.dispose(); await flush(); assert.equal(r.clears, 0);
  const r2 = rig(); const v2 = await start(r2);
  click(one(r2, 'band-map')); await flush();
  v2.dispose(); await flush(); assert.equal(r2.clears, 1);
});

test('map: a table redraw with the same exits does not push the layer again', async () => {
  const r = rig(); const v = await start(r);
  click(one(r, 'band-map')); await flush();
  const n = r.layers.length;
  click(q(r, 'row-exit-sig')[0]!); await flush(); // a redraw (Copied)
  assert.equal(r.layers.length, n);
  v.dispose();
});

test('map: a Map of another major version is not used', async () => {
  const r = rig(); r.mapVer = '2.5.0'; const v = await start(r);
  assert.equal((one(r, 'band-map') as any).disabled, true);
  v.dispose();
});

test('an exit past its end is dropped from the list, the count and the jumps on the minute tick', async () => {
  const rows = [raw({ system: 'Perimeter', id: 30000144, leftMs: 90_000 }), raw({ system: 'Tama', id: 30002813, cls: 'ls', leftMs: 9 * H, sig: 'HLM-441', hubSig: 'QWE-770' })];
  const r = rig([answer(rows)]); r.loc = { granted: true, sys: 30000142 }; const v = await start(r);
  assert.deepEqual(rowsOf(r).sort(), ['Perimeter', 'Tama']); assert.equal(txt(r, 'band-count'), 'Connections2 openThera 2, Turnur 0');
  r.clock.advance(MIN); await flush(); assert.equal(q(r, 'row').length, 2, 'still 30 s left');
  r.clock.advance(MIN); await flush();
  assert.deepEqual(rowsOf(r), ['Tama']);
  assert.equal(txt(r, 'band-count'), 'Connections1 openThera 1, Turnur 0');
  assert.equal(txt(r, 'shown-count'), 'Showing 1 of 1');
  assert.equal(r.calls.length, 1);
  v.dispose();
});

test('when every exit has expired the empty state shows, not a filtered line', async () => {
  const r = rig([answer([raw({ system: 'Perimeter', id: 30000144, leftMs: 30_000 })])]); const v = await start(r);
  r.clock.advance(MIN); await flush();
  assert.equal(q(r, 'row').length, 0); assert.equal(q(r, 'state-empty').length, 1); assert.equal(q(r, 'state-filtered').length, 0);
  v.dispose();
});

test('map: a refresh pushes once, with the new rows (not a forced push of the old ones first)', async () => {
  const a = answer([ROWS[0]!, ROWS[1]!]), b = answer([ROWS[2]!, ROWS[3]!]);
  const r = rig([a, b]); const v = await start(r);
  click(one(r, 'band-map')); await flush();
  const n = r.layers.length;
  r.clock.advance(5 * MIN); await flush();
  const added = r.layers.slice(n);
  assert.equal(added.length, 1);
  assert.deepEqual(added[0]!.markers.map(m => m.system).sort(), [30002813, 30004759]);
  v.dispose();
});

test('map: a refresh with the same exits still pushes the layer again (the expiry moves)', async () => {
  const r = rig([answer()]); const v = await start(r);
  click(one(r, 'band-map')); await flush();
  const n = r.layers.length;
  r.clock.advance(5 * MIN); await flush();
  assert.equal(r.layers.length, n + 1);
  v.dispose();
});

test('map: a failed setLayer is not permanent; the page checks the Map again when it becomes visible', async () => {
  const r = rig(); r.mapFail = true; const v = await start(r);
  click(one(r, 'band-map')); await flush();
  assert.equal((one(r, 'band-map') as any).disabled, true);
  r.mapFail = false;
  r.visible = false; r.vis.forEach(f => f(false)); r.visible = true; r.vis.forEach(f => f(true)); await flush();
  assert.equal((one(r, 'band-map') as any).disabled, false);
  click(one(r, 'band-map')); await flush();
  assert.equal(r.layers.length, 1);
  v.dispose();
});

test('map: a Map installed after the page opened is found on the next refresh', async () => {
  const r = rig(); r.mapVer = undefined; const v = await start(r);
  assert.equal((one(r, 'band-map') as any).disabled, true);
  r.mapVer = '1.2.0';
  r.clock.advance(5 * MIN); await flush();
  assert.equal((one(r, 'band-map') as any).disabled, false);
  v.dispose();
});

test('map: an in-flight setLayer never overtakes the clear of a quick off', async () => {
  const r = rig(); const v = await start(r);
  const ev: string[] = []; let release!: () => void;
  r.ports.mapSet = () => { ev.push('set-start'); return new Promise<void>(res => { release = () => { ev.push('set-end'); res(); }; }); };
  r.ports.mapClear = async () => { ev.push('clear'); };
  click(one(r, 'band-map')); await flush();
  click(one(r, 'band-map')); await flush();
  assert.ok(!ev.includes('clear'), 'the clear waits for the set in flight');
  release(); await flush();
  assert.deepEqual(ev, ['set-start', 'set-end', 'clear']);
  v.dispose();
});

test('map: a set queued behind another is skipped when the toggle went off meanwhile', async () => {
  const r = rig(); const v = await start(r);
  const ev: string[] = []; let release!: () => void;
  r.ports.mapSet = () => { ev.push('set'); return new Promise<void>(res => { release = res; }); };
  r.ports.mapClear = async () => { ev.push('clear'); };
  click(one(r, 'band-map')); await flush();          // set 1 in flight
  pick(one(r, 'filter-hub'), 'turnur'); await flush(); // set 2 queued
  click(one(r, 'band-map')); await flush();          // off
  release(); await flush();
  assert.deepEqual(ev, ['set', 'clear']);
  v.dispose();
});

test('quota with a long wait: the manual button and the timer wait for retryAfterSec when it is longer than 5 minutes', async () => {
  const r = rig([{ ok: false, reason: 'quota', message: 'm', retryAfterSec: 600 }, answer()]); const v = await start(r);
  assert.equal(r.calls.length, 1);
  r.clock.advance(5 * MIN); await flush(); assert.equal(r.calls.length, 1, 'still inside the wait');
  assert.equal((one(r, 'band-refresh') as any).disabled, true);
  r.clock.advance(5 * MIN); await flush(); assert.equal(r.calls.length, 2);
  v.dispose();
});

test('the quota and key states turn stale when the last copy is older than 30 minutes', async () => {
  for (const bad of [{ ok: false, reason: 'quota', message: 'm', retryAfterSec: 42 }, { ok: false, reason: 'key_required', message: 'm' }]) {
    const r = rig([answer(), bad]); const v = await start(r);
    r.clock.advance(5 * MIN); await flush();
    assert.notEqual(one(r, 'band-age').getAttribute('data-state'), 'ok');
    assert.equal(q(r, 'row').length, 5);
    r.clock.advance(30 * MIN); await flush();
    assert.equal(one(r, 'band-age').getAttribute('data-state'), 'stale');
    v.dispose();
  }
});

test('map: with the location on, one refresh is one setLayer even when the jumps re-sort the same exits', async () => {
  const r = rig(); const v = await start(r);
  click(one(r, 'band-map')); await flush();
  assert.equal(r.layers.length, 1);
  const before = rowsOf(r);
  r.loc = { granted: true, sys: 30000142 };
  r.clock.advance(MIN); await flush(); // the tick reads the location; the route calls fill and re-sort the rows
  assert.ok(r.routes.length === 4, 'the jumps were filled');
  assert.notDeepEqual(rowsOf(r), before, 'the rows were re-sorted by jumps');
  assert.equal(r.layers.length, 1, 'same exits, other order: no second setLayer');
  r.clock.advance(4 * MIN); await flush(); // a refresh
  assert.equal(r.layers.length, 2, 'the refresh pushes exactly once');
  v.dispose();
});

test('map: a clear that throws synchronously does not stop the later sets and clears', async () => {
  const r = rig(); const v = await start(r);
  let thrown = false; const orig = r.ports.mapClear;
  r.ports.mapClear = (() => { if (!thrown) { thrown = true; throw new Error('sync boom'); } return orig(); }) as Ports['mapClear'];
  click(one(r, 'band-map')); await flush();
  click(one(r, 'band-map')); await flush(); // off: the clear throws
  assert.ok(thrown);
  click(one(r, 'band-map')); await flush(); // on again
  assert.equal(r.layers.length, 2, 'the later set still ran');
  click(one(r, 'band-map')); await flush();
  assert.equal(r.clears, 1, 'the later clear still ran');
  v.dispose();
});

test('after a stale quota answer the band counts to the real end of the wait, not to 5 minutes', async () => {
  const quota = { ok: false, reason: 'quota', message: 'm', retryAfterSec: 600 };
  const r = rig([answer(), quota]); const v = await start(r); // good copy at 0; quota answers at 5, 15, 25; the next try is at 35
  for (let i = 0; i < 31; i++) { r.clock.advance(MIN); await flush(); } // minute by minute: each ask arms the next one after its answer
  assert.equal(r.calls.length, 4);
  assert.equal(one(r, 'band-age').getAttribute('data-state'), 'stale');
  const sub = (): string => one(r, 'band-age').all().find(k => k.hasClass('th-sub'))!.textContent;
  assert.equal(sub(), 'The last try failed. Next try in 4 min.');
  for (let i = 0; i < 3; i++) { r.clock.advance(MIN); await flush(); }
  assert.equal(sub(), 'The last try failed. Next try in 1 min.');
  v.dispose();
});

test('location on: an exit already past its end gets no Map route call', async () => {
  const rows = [raw({ system: 'Perimeter', id: 30000144, leftMs: -60_000 }), raw({ system: 'Tama', id: 30002813, cls: 'ls', leftMs: 9 * H })];
  const r = rig([answer(rows)]); r.loc = { granted: true, sys: 30000142 }; const v = await start(r);
  assert.deepEqual(r.routes.map(([, to]) => to), [30002813]);
  v.dispose();
});

test('quota with a long retry-after shows the real wait in the band', async () => {
  const r = rig([{ ok: false, reason: 'quota', message: 'm', retryAfterSec: 1200 }]); const v = await start(r);
  assert.equal(one(r, 'band-age').all().find(k => k.hasClass('th-sub'))!.textContent, 'Next try in 20 min.');
  v.dispose();
});

test('no state text sends the pilot to a Refresh button that cannot be clicked, or to a Settings page that does not exist', async () => {
  for (const a of [{ ok: false, reason: 'unavailable', message: 'm' }, { ok: false, reason: 'quota', message: 'm', retryAfterSec: 42 }, { ok: false, reason: 'key_required', message: 'm' }]) {
    const r = rig([a]); const v = await start(r);
    const t = txt(r, 'state-error') + one(r, 'band-age').textContent;
    assert.equal(/Refresh|Data access|access key/.test(t), false, t);
    v.dispose();
  }
});

test('location granted but unreadable: the note says why and offers the typed system', async () => {
  const r = rig(); r.loc = { granted: true, sys: null }; const v = await start(r);
  assert.ok(txt(r, 'loc-note').startsWith('Your location could not be read: select a character in Settings > Characters, or log it in again. Or type a system: '));
  const input = one(r, 'loc-input'); input.value = 'Jita'; input.fire('change'); await flush();
  assert.equal(txt(r, 'loc-note'), 'Jumps counted from Jita (typed). Change');
  assert.ok(q(r, 'row-jumps').every(e => e.textContent !== 'n/a'));
  v.dispose();
});

test('a failed location read in the minute tick keeps the last good origin and its jumps', async () => {
  const r = rig(); r.loc = { granted: true, sys: 30000142 }; const v = await start(r);
  const jumps = q(r, 'row-jumps').map(e => e.textContent);
  assert.ok(jumps.every(j => j !== 'n/a'));
  r.loc = { granted: true, sys: null };
  r.clock.advance(MIN); await flush();
  assert.deepEqual(q(r, 'row-jumps').map(e => e.textContent), jumps);
  assert.equal(q(r, 'loc-note').length, 0);
  v.dispose();
});

test('no location note while there is no data to put it above', async () => {
  for (const a of [{ ok: false, reason: 'unavailable', message: 'm' }, { ok: false, reason: 'quota', message: 'm', retryAfterSec: 42 }, { ok: false, reason: 'key_required', message: 'm' }]) {
    const r = rig([a]); const v = await start(r);
    assert.equal(q(r, 'loc-note').length, 0);
    v.dispose();
  }
  const r = rig([answer([])]); const v = await start(r);
  assert.equal(q(r, 'loc-note').length, 0, 'no live rows');
  v.dispose();
});

test('the table is dimmed (data-stale) for stale and unavailable copies only, not for a quota answer', async () => {
  const wrap = (r: Rig): El => r.root.all().find(e => e.hasClass('th-wrap'))!;
  const quota = { ok: false, reason: 'quota', message: 'm', retryAfterSec: 42 };
  const r = rig([answer(), quota]); const v = await start(r);
  r.clock.advance(5 * MIN); await flush();
  assert.equal(one(r, 'band-age').getAttribute('data-state'), 'quota');
  assert.equal(wrap(r).getAttribute('data-stale'), null);
  v.dispose();
  const r2 = rig([answer(), { ok: false, reason: 'unavailable', message: 'm' }]); const v2 = await start(r2);
  r2.clock.advance(5 * MIN); await flush();
  assert.equal(wrap(r2).getAttribute('data-stale'), '1');
  v2.dispose();
});

// ---- Route proposals: the four settings live in the host Settings pane; the page shows one pointer line and keeps pushing the saved values
const pushed = (r: Rig): { method: string; params: any }[] => { const out: { method: string; params: any }[] = []; r.ports.mapCall = async (method, params) => { out.push({ method, params }); return null; }; return out; };

test('the page has no proposal controls, only the pointer line under the table', async () => {
  const r = rig(); r.mapVer = '1.3.0'; const v = await start(r);
  for (const t of ['set-propose', 'set-min-saving', 'set-allow-eol', 'set-ship', 'settings', 'set-map-old', 'set-where']) assert.equal(q(r, t).length, 0, t);
  const line = one(r, 'settings-line');
  assert.equal(line.tag, 'p'); assert.ok(line.hasClass('th-set-lead'));
  assert.equal(line.textContent, 'Route proposal settings are in Settings, under Thera and Turnur connections.');
  v.dispose();
});

test('a settings event pushes the saved values to the Map policy (1.3), propose off clears', async () => {
  const r = rig(); r.mapVer = '1.3.0'; const calls = pushed(r); const v = await start(r); await flush();
  calls.length = 0;
  r.settings = { propose: true, minSaving: 12, allowEol: true, shipSize: 'xlarge' }; r.fireSettings(); await flush();
  const last = calls.at(-1)!;
  assert.equal(last.method, 'setConnections');
  assert.equal(last.params.policy.minSaving, 12); assert.equal(last.params.policy.allowEol, true); assert.equal(last.params.policy.maxShip, 'xlarge'); assert.equal(last.params.policy.propose, true);
  r.settings = { propose: false }; r.fireSettings(); await flush();
  assert.equal(calls.at(-1)!.method, 'clearConnections');
  v.dispose();
});

test('Map older than 1.3: a settings event makes no connection call', async () => {
  const r = rig(); const calls = pushed(r); const v = await start(r); await flush(); calls.length = 0;
  r.settings = { minSaving: 12 }; r.fireSettings(); await flush();
  assert.equal(calls.length, 0);
  v.dispose();
});
