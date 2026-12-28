// Node-only self-test of the overlay rules (no Electron): geometry, the manager with fake windows, pages and clock.
// node dist/selftest-overlays.js
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { DisplayInfo, OverlayInfo, Rect } from '@eve-cyno/plugin-api';
import type { PageRef } from './hostapi/registry';
import type { ManifestV1 } from './manifest';
import { DEFAULT_OVERLAY, MAX_SAVED_KEYS, checkBounds, insideDisplay, isVisible, mostlyVisible, moveInside, relocate, restoreBounds } from './overlaygeom';
import { MAGNIFY_MSG, OverlayManager, SAVE_MS } from './overlays';
import type { OverlayDeps, OverlayWindowLike } from './overlays';
import { PluginStorage } from './storage';
import { slotInside } from './thumbgeom';
import { selftest } from './selfcheck';

const suite = selftest('overlays');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const j = (v: unknown) => JSON.stringify(v);
const code = async (fn: () => unknown): Promise<string> => { try { await fn(); return 'ok'; } catch (e) { return (e as { code?: string }).code ?? 'other'; } };

const disp = (id: number, x: number, w = 1920, h = 1080, primary = id === 1): DisplayInfo => ({
  id, bounds: { x, y: 0, width: w, height: h }, workArea: { x, y: 0, width: w, height: h - 40 }, scaleFactor: 1, primary,
});
const one = [disp(1, 0)];
const two = [disp(1, 0), disp(2, 1920)];
const R = (x: number, y: number, width = 384, height = 216): Rect => ({ x, y, width, height });

async function main() {
  // ---- geometry ---------------------------------------------------------------------------------------------------------------
  {
    const c = async (r: unknown, d = one) => code(() => checkBounds(r, d));
    check('OG-check-size', await c(R(0, 0, 31, 18)) === 'bad_params' && await c(R(0, 0, 4097, 100)) === 'bad_params' &&
      await c(R(0, 0, 32, 17)) === 'bad_params' && await c(R(0, 0, 32, 18)) === 'ok' && await c(R(0, 0, 4096, 4096), [disp(1, 0, 8192, 8192)]) === 'ok');
    check('OG-check-offscreen', await c(R(-5000, 0)) === 'bad_params' && await c(R(1910, 0)) === 'bad_params' && await c(R(1904, 0)) === 'bad_params' && await c(R(1728, 0)) === 'ok' && await c(R(1730, 0)) === 'bad_params',
      'placement uses the same rule as restore and relocate: at least half of the area on a display');
    check('OG-check-rounds', j(checkBounds({ x: 10.6, y: 0.4, width: 100.5, height: 50.4 }, one)) === j({ x: 11, y: 0, width: 101, height: 50 }));
    check('OG-check-shape', await c(null) === 'bad_params' && await c([]) === 'bad_params' && await c({ x: 'a', y: 0, width: 50, height: 50 }) === 'bad_params' &&
      await c({ x: NaN, y: 0, width: 50, height: 50 }) === 'bad_params' && await c({ x: Infinity, y: 0, width: 50, height: 50 }) === 'bad_params' &&
      await c({ x: 0, y: 0, width: 50 }) === 'bad_params' && await c({ x: 1e9, y: 0, width: 50, height: 50 }) === 'bad_params');
    check('OG-visible-workarea', isVisible(R(0, 1030, 100, 100), one) === false && isVisible(R(0, 1000, 100, 100), one) === true,
      'the taskbar strip (outside the work area) does not count');
    const cascade = 3, off = 16 + 24 * cascade;
    const def = { x: off, y: off, ...DEFAULT_OVERLAY };
    check('OG-restore-offscreen', j(restoreBounds(R(5000, 0), R(100, 100, 200, 100), one, cascade)) === j(R(100, 100, 200, 100)) &&
      j(restoreBounds(R(5000, 0), undefined, one, cascade)) === j(def));
    check('OG-restore-saved-wins', j(restoreBounds(R(300, 300), R(100, 100), one, 0)) === j(R(300, 300)));
    check('OG-restore-bad-saved', j(restoreBounds({ x: 'a' } as unknown as Rect, undefined, one, 0)) === j({ x: 16, y: 16, ...DEFAULT_OVERLAY }) &&
      j(restoreBounds(R(0, 0, 5, 5), undefined, one, 0)) === j({ x: 16, y: 16, ...DEFAULT_OVERLAY }));
    check('OG-restore-primary', j(restoreBounds(undefined, undefined, [disp(2, 1920, 800, 600, false), disp(1, 0, 1920, 1080, true)], 0)) === j({ x: 16, y: 16, ...DEFAULT_OVERLAY }) &&
      j(restoreBounds(undefined, undefined, [disp(1, 100, 800, 600, true)], 1)) === j({ x: 140, y: 40, ...DEFAULT_OVERLAY }));
    // the second display is gone: a rect that only it covered comes back into the primary work area
    const onSecond = R(2500, 300);
    const moved = relocate(onSecond, one);
    check('OG-relocate-removed-display', moved !== null && isVisible(moved, one) && moved.x + moved.width <= 1920 && moved.width === 384 && relocate(onSecond, two) === null,
      j(moved));
    check('OG-relocate-visible', relocate(R(10, 10), one) === null);
    const big = relocate(R(-9000, -9000, 4000, 3000), one);
    check('OG-relocate-shrinks', big !== null && big.width === 1920 && big.height === 1040 && big.x === 0 && big.y === 0, j(big));
    check('OG-relocate-no-display', relocate(R(0, 0), [])?.width === 384);
  }

  // ---- the manager ------------------------------------------------------------------------------------------------------------
  class FakeWin implements OverlayWindowLike {
    calls: string[] = [];
    bounds: Rect;
    closedFns: (() => void)[] = [];
    closed = false;
    ignore: boolean | null = null;
    constructor(public o: { bounds: Rect; title: string; parent?: OverlayWindowLike }, private log: string[], public n: number) { this.bounds = o.bounds; }
    setBounds(r: Rect) { this.bounds = r; this.calls.push('setBounds'); }
    getBounds() { return this.bounds; }
    showInactive() { this.calls.push('showInactive'); }
    hide() { this.calls.push('hide'); }
    moveTop() { this.calls.push('moveTop'); this.log.push(`top:${this.n}`); }
    setIgnoreMouseEvents(b: boolean) { this.ignore = b; }
    close() { if (this.closed) return; this.closed = true; this.log.push(`win:${this.n}`); this.calls.push('close'); this.closedFns.forEach(f => f()); }
    handle() { return Buffer.alloc(4); }
    nativeId() { return 0; }
    scaleFactor() { return 1; }
    addView() { this.calls.push('addView'); }
    onClosed(f: () => void) { this.closedFns.push(f); }
    focus() { this.calls.push('focus'); }
    show() { this.calls.push('show'); }
  }

  const savedOf = (st: PluginStorage): Record<string, Rect> => { const raw = st.getInternal('__overlays'); return Object.fromEntries(Array.isArray(raw) ? raw : []); };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'overlays-'));
  type Rig = ReturnType<typeof rig>;
  function rig(opts: { displays?: DisplayInfo[]; failEntry?: boolean; failOpen?: boolean } = {}) {
    const clock = { t: 10_000 };
    const timers: { at: number; fn: () => void; dead: boolean }[] = [];
    const wins: FakeWin[] = [];
    const pages: { plugin: string; entry: string; page: PageRef; closed: boolean; win: FakeWin }[] = [];
    const log: string[] = [];
    const events: [string, string, unknown][] = [];
    const vis: [number, boolean][] = [];
    const held = new Map<number, Rect[]>(); // overlay -> the slot rects it holds (a fake of the thumbnail manager)
    const resized: [number, Rect | null][] = [];
    const magnify = new Set<number>(); // overlays whose slots a move would magnify
    const displays = { v: opts.displays ?? one };
    const writes = { n: 0 };
    const stores = new Map<string, PluginStorage>();
    const names: Record<string, string> = { a: 'Plugin A', b: 'Plugin B' };
    const manifests: Record<string, ManifestV1> = {};
    for (const id of Object.keys(names)) manifests[id] = { id, name: names[id], contributes: { overlays: [{ id: 'thumb', entry: 'overlay.html' }, { id: 'two', entry: 'two.html' }] } } as unknown as ManifestV1;
    const store = (id: string): PluginStorage => {
      let s = stores.get(id);
      if (!s) {
        const file = path.join(tmp, `${id}-${stores.size}-${Math.random().toString(36).slice(2)}.json`);
        s = new PluginStorage(file, 5 * 1024 * 1024, { write: (f, d) => { writes.n++; fs.writeFileSync(f, d); }, setTimer: () => 0, clearTimer: () => undefined });
        stores.set(id, s);
      }
      return s;
    };
    const tops = { n: 0 };
    const stopped = { v: false }; // the plugin is not running: the page's store is gone, the saved-spots store is not
    const savedEv: string[] = [];
    const deps: OverlayDeps = {
      factory: o => { const w = new FakeWin(o, log, wins.length + 1); wins.push(w); return w; },
      openPage: (plugin, win, entry, page) => {
        if (opts.failOpen) throw new Error('boom');
        const rec = { plugin, entry, page, closed: false, win: win as FakeWin };
        pages.push(rec);
        return { close: () => { rec.closed = true; log.push(`page:${(win as FakeWin).n}`); } };
      },
      entryExists: () => !opts.failEntry,
      displays: () => displays.v,
      storage: id => { if (stopped.v) throw new Error('not running'); return store(id); },
      savedStorage: store,
      manifest: id => manifests[id],
      emitMain: (plugin, event, data) => events.push([plugin, event, data]),
      onTop: () => { tops.n++; },
      onClosed: id => log.push(`hook:${id}`),
      onVisibility: (id, v) => vis.push([id, v]),
      onSaved: p => savedEv.push(p),
      slots: { holds: id => held.has(id), fits: (id, b) => (held.get(id) ?? []).every(r => slotInside(r, b)), wouldMagnify: id => magnify.has(id) },
      onResized: (id, b) => { resized.push([id, b]); if (b === null) held.delete(id); },
      now: () => clock.t,
      schedule: (fn, ms) => { const t = { at: clock.t + ms, fn, dead: false }; timers.push(t); return () => { t.dead = true; }; },
    };
    const m = new OverlayManager(deps);
    const advance = (ms: number) => {
      clock.t += ms;
      for (const t of [...timers].filter(x => !x.dead && x.at <= clock.t)) { t.dead = true; t.fn(); }
    };
    return { m, stopped, savedEv, tops, held, resized, magnify, wins, pages, log, events, vis, displays, writes, clock, advance, store, timers };
  }
  const mk = (t: Rig, plugin = 'a', p: Record<string, unknown> = {}) => t.m.create(plugin, { type: 'thumb', ...p });

  {
    const t = rig();
    check('O-type-not-contributed', await code(() => t.m.create('a', { type: 'nope' })) === 'not_found' && await code(() => t.m.create('zzz', { type: 'thumb' })) === 'not_found' &&
      t.wins.length === 0);
    let msg = '';
    try { await t.m.create('a', { type: 'nope' }); } catch (e) { msg = (e as Error).message; }
    check('O-type-message', msg === 'overlay type', msg);
  }
  {
    const t = rig();
    for (let i = 0; i < 64; i++) await mk(t);
    check('O-cap', await code(() => mk(t)) === 'too_large' && t.m.count('a') === 64 && t.wins.length === 64 && await code(() => mk(t, 'b')) === 'ok');
  }
  {
    const t = rig();
    const o = await mk(t, 'a', { key: 'a' });
    check('O-create-defaults', j(o.bounds) === j({ x: 16, y: 16, ...DEFAULT_OVERLAY }) && o.visible && o.key === 'a' && o.type === 'thumb' &&
      t.wins[0].o.title === 'EVE-Cyno overlay - Plugin A' && t.wins[0].ignore === false && t.wins[0].calls.includes('showInactive'));
    const o2 = await mk(t);
    check('O-cascade', j(o2.bounds) === j({ x: 40, y: 40, ...DEFAULT_OVERLAY }));
    check('O-page-ref', j(t.pages.map(p => [p.page.key, p.page.overlayId, p.entry])) === j([[`overlay:${o.id}`, o.id, 'overlay.html'], [`overlay:${o2.id}`, o2.id, 'overlay.html']]));
    const o3 = await t.m.create('a', { type: 'two', clickThrough: true, bounds: R(500, 500, 100, 50) });
    check('O-asked-bounds-click-through', j(o3.bounds) === j(R(500, 500, 100, 50)) && t.wins[2].ignore === true && t.pages[2].entry === 'two.html');
    check('O-asked-offscreen', await code(() => mk(t, 'a', { bounds: R(9000, 0) })) === 'ok' && j(t.wins[3].bounds) === j({ x: 16 + 24 * 3, y: 16 + 24 * 3, ...DEFAULT_OVERLAY }) &&
      await code(() => mk(t, 'a', { bounds: R(0, 0, 5, 5) })) === 'bad_params' && await code(() => mk(t, 'a', { bounds: 'x' })) === 'bad_params' && t.wins.length === 4);
    check('O-key-invalid', await code(() => mk(t, 'a', { key: 'bad key' })) === 'bad_params' && await code(() => mk(t, 'a', { key: '' })) === 'bad_params' &&
      await code(() => mk(t, 'a', { key: 'x'.repeat(65) })) === 'bad_params' && await code(() => mk(t, 'a', { key: 'x'.repeat(64) })) === 'ok');
    check('O-self', j(await t.m.self('a', { key: `overlay:${o.id}`, overlayId: o.id })) === j(o) && await t.m.self('a', { key: 'main' }) === null &&
      await t.m.self('a', undefined) === null && await t.m.self('b', { key: `overlay:${o.id}`, overlayId: o.id }) === null);
  }
  {
    const t = rig({ failEntry: true });
    check('O-entry-missing', await code(() => mk(t)) === 'not_found' && t.wins.length === 0);
    const f = rig({ failOpen: true });
    check('O-page-open-fails', await code(() => mk(f)) === 'other' && f.m.count('a') === 0 && f.wins[0].closed && f.log.includes('win:1'));
  }
  {
    // O-key-restore: the position survives a close and a later create under the same key
    const t = rig();
    const o = await mk(t, 'a', { key: 'a' });
    await t.m.setBounds('a', [{ id: o.id, bounds: R(300, 300) }]);
    await t.m.close('a', o.id);
    t.advance(600);
    const again = await mk(t, 'a', { key: 'a' });
    check('O-key-restore', j(again.bounds) === j(R(300, 300)) && again.id !== o.id);
    const other = await mk(t, 'a', { key: 'other' });
    check('O-key-other-not-restored', j(other.bounds) !== j(R(300, 300)));
    // the saved spot is off every display now: the asked bounds win
    t.displays.v = [disp(1, 0, 200, 200)];
    const gone = await mk(t, 'a', { key: 'a', bounds: R(10, 10, 100, 100) });
    check('O-key-restore-offscreen', j(gone.bounds) === j(R(10, 10, 100, 100)));
    // positions are per plugin
    const b = await mk(t, 'b', { key: 'a' });
    check('O-key-per-plugin', j(b.bounds) !== j(R(300, 300)));
  }
  {
    // the key is saved at most once per 500 ms per plugin, and a pending save is written when the overlay closes
    const t = rig();
    const o = await mk(t, 'a', { key: 'k' });
    await t.m.setBounds('a', [{ id: o.id, bounds: R(100, 100) }]);
    check('O-save-first-now', t.writes.n === 0, 'the storage itself writes lazily; check the stored value');
    const get = () => savedOf(t.store('a')).k;
    check('O-save-immediate', j(get()) === j(R(100, 100)));
    t.advance(100);
    await t.m.setBounds('a', [{ id: o.id, bounds: R(150, 150) }]);
    check('O-save-throttled', j(get()) === j(R(100, 100)) && t.timers.filter(x => !x.dead).length === 1);
    await t.m.setBounds('a', [{ id: o.id, bounds: R(160, 160) }]);
    check('O-save-one-timer', t.timers.filter(x => !x.dead).length === 1);
    t.advance(SAVE_MS - 100);
    check('O-save-trailing', j(get()) === j(R(160, 160)) && t.timers.filter(x => !x.dead).length === 0);
    t.advance(10);
    await t.m.setBounds('a', [{ id: o.id, bounds: R(170, 170) }]);
    await t.m.close('a', o.id);
    check('O-save-on-close', j(get()) === j(R(170, 170)) && t.timers.filter(x => !x.dead).length === 0);
    // an overlay without a key is never saved
    const n = await mk(t, 'a');
    await t.m.setBounds('a', [{ id: n.id, bounds: R(5, 5) }]);
    check('O-no-key-not-saved', Object.keys(savedOf(t.store('a'))).join() === 'k');
  }
  {
    // at most 256 saved keys; the oldest one that is not open is dropped
    const t = rig();
    // 270 distinct keys over time: open, move, close
    for (let i = 0; i < 270; i++) {
      const o = await mk(t, 'a', { key: `n${i}` });
      await t.m.setBounds('a', [{ id: o.id, bounds: R(20 + (i % 50), 20) }]);
      await t.m.close('a', o.id);
      t.advance(SAVE_MS);
    }
    const saved = Object.keys(savedOf(t.store('a')));
    check('O-saved-cap', saved.length === MAX_SAVED_KEYS && saved.includes('n269') && !saved.includes('n0'), String(saved.length));
  }
  {
    // a corrupt or hostile store is ignored, not trusted
    const t = rig();
    t.store('a').setInternal('__overlays', [['good', R(50, 60)], ['bad', { x: 'a' }], ['tiny', R(0, 0, 5, 5)], ['bad key!', R(1, 1)], ['arr', [1]], 'junk', ['one']]);
    const g = await mk(t, 'a', { key: 'good' });
    const b = await mk(t, 'a', { key: 'bad' });
    const tn = await mk(t, 'a', { key: 'tiny' });
    check('O-store-validated', j(g.bounds) === j(R(50, 60)) && j(b.bounds) !== j({ x: 'a' }) && b.bounds.width === 384 && tn.bounds.width === 384);
    const u = rig();
    u.store('a').setInternal('__overlays', [1, 2]);
    check('O-store-not-object', j((await mk(u, 'a', { key: 'good' })).bounds) === j({ x: 16, y: 16, ...DEFAULT_OVERLAY }));
  }
  {
    // O-not-owner
    const t = rig();
    const o = await mk(t, 'a');
    const calls = [
      () => t.m.setBounds('b', [{ id: o.id, bounds: R(10, 10) }]), () => t.m.close('b', o.id), () => t.m.update('b', { id: o.id, visible: false }),
      () => t.m.raise('b', o.id), () => mk(t, 'b', { above: o.id }), () => t.m.setBounds('a', [{ id: 999, bounds: R(10, 10) }]),
    ];
    const got = await Promise.all(calls.map(c => code(c)));
    check('O-not-owner', got.every(c => c === 'not_found') && t.m.count('a') === 1 && j(t.wins[0].bounds) !== j(R(10, 10)), j(got));
    check('O-list-own-only', (await t.m.list('b')).length === 0 && (await t.m.list('a')).length === 1);
  }
  {
    // O-batch
    const t = rig();
    const os_: OverlayInfo[] = [];
    for (let i = 0; i < 10; i++) os_.push(await mk(t));
    await t.m.setBounds('a', os_.map((o, i) => ({ id: o.id, bounds: R(100 + i, 200 + i) })));
    check('O-batch', t.wins.slice(0, 10).every((w, i) => j(w.bounds) === j(R(100 + i, 200 + i))));
    const many = Array.from({ length: 65 }, () => ({ id: os_[0].id, bounds: R(1, 1) }));
    check('O-batch-too-large', await code(() => t.m.setBounds('a', many)) === 'too_large');
    // all or nothing: one bad item moves nothing
    const before = t.wins.map(w => j(w.bounds));
    check('O-batch-atomic', await code(() => t.m.setBounds('a', [{ id: os_[0].id, bounds: R(7, 7) }, { id: os_[1].id, bounds: R(9000, 9000) }])) === 'bad_params' &&
      j(t.wins.map(w => j(w.bounds))) === j(before));
    check('O-batch-dup', await code(() => t.m.setBounds('a', [{ id: os_[0].id, bounds: R(7, 7) }, { id: os_[0].id, bounds: R(8, 8) }])) === 'bad_params');
    check('O-batch-shape', await code(() => t.m.setBounds('a', 'x' as never)) === 'bad_params' && await code(() => t.m.setBounds('a', [null as never])) === 'bad_params' &&
      await code(() => t.m.setBounds('a', [{ id: 1.5, bounds: R(1, 1) }])) === 'bad_params');
    check('O-batch-empty', await code(() => t.m.setBounds('a', [])) === 'ok');
  }
  {
    // O-above-moves
    const t = rig();
    const p = await mk(t, 'a', { bounds: R(100, 100) });
    const c = await mk(t, 'a', { bounds: R(110, 120, 50, 50), above: p.id });
    const g = await mk(t, 'a', { bounds: R(120, 130, 40, 40), above: c.id });
    check('O-above-parent-window', t.wins[1].o.parent === t.wins[0] && t.wins[2].o.parent === t.wins[1] && t.wins[0].o.parent === undefined);
    await t.m.setBounds('a', [{ id: p.id, bounds: R(150, 180) }]);
    check('O-above-moves', j(t.wins[1].bounds) === j(R(160, 200, 50, 50)) && j(t.wins[2].bounds) === j(R(170, 210, 40, 40)));
    // a child the call places itself is not moved a second time
    await t.m.setBounds('a', [{ id: p.id, bounds: R(200, 200) }, { id: c.id, bounds: R(300, 300, 50, 50) }]);
    check('O-above-explicit-wins', j(t.wins[1].bounds) === j(R(300, 300, 50, 50)) && j(t.wins[2].bounds) === j(R(310, 310, 40, 40)), j(t.wins[2].bounds));
    // moving the child alone moves nothing else
    await t.m.setBounds('a', [{ id: c.id, bounds: R(10, 10, 50, 50) }]);
    check('O-above-child-alone', j(t.wins[0].bounds) === j(R(200, 200)) && j(t.wins[2].bounds) === j(R(20, 20, 40, 40)), j(t.wins[2].bounds));
    check('O-above-foreign', await code(() => mk(t, 'b', { above: p.id })) === 'not_found');
    // raise: the overlay, then those over it
    t.log.length = 0;
    await t.m.raise('a', p.id);
    check('O-raise', j(t.log) === j(['top:1', 'top:2', 'top:3']), j(t.log));
    // close: the overlays over it first, then it; every one of them reports
    t.log.length = 0; t.events.length = 0;
    await t.m.close('a', p.id);
    check('O-close-children-first', j(t.log) === j([`hook:${g.id}`, 'page:3', 'win:3', `hook:${c.id}`, 'page:2', 'win:2', `hook:${p.id}`, 'page:1', 'win:1']), j(t.log));
    check('O-close-events', j(t.events.map(e => [e[1], (e[2] as { id: number }).id, (e[2] as { reason: string }).reason])) ===
      j([['overlays.closed', g.id, 'closed'], ['overlays.closed', c.id, 'closed'], ['overlays.closed', p.id, 'closed']]) && t.m.count('a') === 0);
  }
  {
    // O-reset-closes: a reload, crash or stop of the main page leaves nothing behind
    const t = rig();
    const p = await mk(t, 'a', { key: 'x' });
    await mk(t, 'a', { above: p.id });
    await mk(t, 'a');
    const keep = await mk(t, 'b');
    t.events.length = 0;
    t.m.closeAll('a');
    check('O-reset-closes', t.m.count('a') === 0 && t.wins.slice(0, 3).every(w => w.closed) && t.pages.slice(0, 3).every(x => x.closed) &&
      t.m.windowOf(p.id) === undefined && (await t.m.list('a')).length === 0, j(t.wins.map(w => w.closed)));
    check('O-reset-no-events', t.events.length === 0);
    check('O-reset-other-plugin', t.m.count('b') === 1 && !t.wins[3].closed && t.m.windowOf(keep.id) === t.wins[3]);
    check('O-reset-then-create', await code(() => mk(t, 'a')) === 'ok' && t.m.count('a') === 1);
    t.m.closeAll('a'); t.m.closeAll('a'); t.m.closeAll('nobody');
    check('O-reset-idempotent', t.m.count('a') === 0);
  }
  {
    // pageCrashed: that overlay closes with reason crashed (the ones over it with closed)
    const t = rig();
    const p = await mk(t, 'a');
    const c = await mk(t, 'a', { above: p.id });
    const q = await mk(t, 'a');
    t.events.length = 0;
    t.m.pageCrashed(p.id);
    check('O-crash-closes', t.m.count('a') === 1 && t.wins[0].closed && t.wins[1].closed && !t.wins[2].closed &&
      j(t.events.map(e => [(e[2] as { id: number }).id, (e[2] as { reason: string }).reason])) === j([[c.id, 'closed'], [p.id, 'crashed']]), j(t.events));
    t.m.pageCrashed(p.id); t.m.pageCrashed(12345);
    check('O-crash-idempotent', t.events.length === 2 && (await t.m.list('a'))[0].id === q.id);
  }
  {
    // a window closed from outside (the system) is the same as close, reason closed
    const t = rig();
    const o = await mk(t, 'a');
    t.events.length = 0;
    t.wins[0].close();
    check('O-window-closed-externally', t.m.count('a') === 0 && t.pages[0].closed && j(t.events) === j([['a', 'overlays.closed', { id: o.id, reason: 'closed' }]]) && t.log.filter(l => l === 'win:1').length === 1);
  }
  {
    // setAvoid hides the overlays that intersect a visible prompt window and leaves the others; moving an overlay re-evaluates
    const t = rig();
    const near = await mk(t, 'a', { bounds: R(100, 100) });
    const far = await mk(t, 'a', { bounds: R(1200, 700) });
    t.wins[0].calls.length = 0; t.wins[1].calls.length = 0;
    t.m.setAvoid({ x: 50, y: 50, width: 400, height: 300 });
    check('O-avoid-hides-intersecting-only', t.wins[0].calls.join() === 'hide' && t.wins[1].calls.length === 0 && !t.m.isShown(near.id) && t.m.isShown(far.id));
    await t.m.setBounds('a', [{ id: far.id, bounds: R(200, 200) }]);
    check('O-avoid-moved-into-prompt-hides', !t.m.isShown(far.id) && t.wins[1].calls.includes('hide'));
    await t.m.setBounds('a', [{ id: near.id, bounds: R(1000, 600) }]);
    check('O-avoid-moved-away-shows', t.m.isShown(near.id) && t.wins[0].calls.includes('showInactive'));
    t.m.setAvoid(null);
    check('O-avoid-cleared-restores', t.m.isShown(far.id) && t.m.isShown(near.id));
  }
  {
    // O-hide-all
    const t = rig();
    const o = await mk(t, 'a');
    t.wins[0].calls.length = 0; t.vis.length = 0;
    t.m.hideAll('d'); t.m.hideAll('d');
    check('O-hide-all', t.wins[0].calls.join() === 'hide' && j(t.vis) === j([[o.id, false]]));
    t.m.restoreAll('d');
    check('O-hide-all-twice', t.wins[0].calls.join() === 'hide');
    t.m.restoreAll('d');
    check('O-restore-all', t.wins[0].calls.join() === 'hide,showInactive' && j(t.vis) === j([[o.id, false], [o.id, true]]));
    t.m.restoreAll('d'); t.m.restoreAll('never');
    check('O-restore-extra-ignored', t.wins[0].calls.join() === 'hide,showInactive');
    // two reasons: shown only when both are lifted
    t.m.hideAll('tray'); t.m.hideAll('dock'); t.m.restoreAll('tray');
    check('O-hide-two-reasons', t.wins[0].calls.join() === 'hide,showInactive,hide');
    t.m.restoreAll('dock');
    check('O-hide-two-reasons-restore', t.wins[0].calls.join() === 'hide,showInactive,hide,showInactive');
    // an overlay created while hidden stays hidden until the restore; the plugin's own visible flag is kept
    t.m.hideAll('d');
    const late = await mk(t, 'a');
    check('O-hidden-create-stays-hidden', !t.wins[1].calls.includes('showInactive') && late.visible === true);
    await t.m.update('a', { id: o.id, visible: false });
    t.m.restoreAll('d');
    check('O-restore-keeps-plugin-hide', t.wins[1].calls.includes('showInactive') && !t.wins[0].calls.slice(-1).includes('showInactive') && (await t.m.list('a')).find(x => x.id === o.id)?.visible === false,
      t.wins[0].calls.join());
  }
  {
    // update: visible and clickThrough
    const t = rig();
    const o = await mk(t, 'a');
    t.wins[0].calls.length = 0; t.vis.length = 0;
    await t.m.update('a', { id: o.id, visible: false, clickThrough: true });
    check('O-update-hide', t.wins[0].calls.join() === 'hide' && t.wins[0].ignore === true && j(t.vis) === j([[o.id, false]]) && (await t.m.list('a'))[0].visible === false);
    await t.m.update('a', { id: o.id, visible: false });
    check('O-update-same-noop', t.wins[0].calls.join() === 'hide');
    await t.m.update('a', { id: o.id, visible: true });
    check('O-update-show', t.wins[0].calls.join() === 'hide,showInactive' && j(t.vis) === j([[o.id, false], [o.id, true]]));
    // while the host hides everything, a plugin's show does not show the window
    t.m.hideAll('d');
    await t.m.update('a', { id: o.id, visible: false });
    await t.m.update('a', { id: o.id, visible: true });
    check('O-update-while-hidden', t.wins[0].calls.join() === 'hide,showInactive,hide', t.wins[0].calls.join());
  }
  {
    // displays changed: an overlay that is no longer visible is clamped into the primary work area, and the plugin hears of it
    const t = rig({ displays: two });
    const o = await mk(t, 'a', { key: 'far', bounds: R(2500, 300) });
    const stay = await mk(t, 'a', { bounds: R(100, 100) });
    await t.m.setBounds('a', [{ id: o.id, bounds: R(2500, 300) }]);
    t.events.length = 0;
    t.displays.v = one;
    t.m.displaysChanged();
    const info = (await t.m.list('a')).find(x => x.id === o.id)!;
    check('O-displays-changed', isVisible(info.bounds, one) && j(t.wins[0].bounds) === j(info.bounds) && t.events.length === 1 &&
      j(t.events[0]) === j(['a', 'overlays.moved', { id: o.id, bounds: info.bounds }]) && j(t.wins[1].bounds) === j(R(100, 100)), j(t.events));
    check('O-displays-not-persisted', j(savedOf(t.store('a')).far) === j(R(2500, 300)) && j(info.bounds) !== j(R(2500, 300)), 'a host relocation is not remembered');
    t.m.displaysChanged();
    check('O-displays-changed-idempotent', t.events.length === 1);
    void stay;
  }
  {
    // a monitor that sleeps or is unplugged and returns: the plugin's own saved spot applies again
    const t = rig({ displays: two });
    const o = await mk(t, 'a', { key: 'far', bounds: R(2500, 300) });
    await t.m.setBounds('a', [{ id: o.id, bounds: R(2500, 300) }]);
    t.displays.v = [];
    t.m.displaysChanged();
    check('O-displays-empty', j(t.wins[0].bounds) === j(R(2500, 300)) && t.events.length === 0 && (await t.m.list('a'))[0].bounds.x === 2500);
    t.displays.v = one;
    t.m.displaysChanged();
    check('O-displays-gone', t.wins[0].bounds.x !== 2500 && t.events.length === 1);
    await t.m.close('a', o.id);
    t.advance(600);
    t.displays.v = two;
    const back = await mk(t, 'a', { key: 'far' });
    check('O-monitor-returns', j(back.bounds) === j(R(2500, 300)));
    // while the monitor is away a new overlay with that key opens on a visible spot, and the saved one is kept
    await t.m.close('a', back.id);
    t.displays.v = one;
    const away = await mk(t, 'a', { key: 'far', bounds: R(40, 40, 100, 100) });
    check('O-monitor-away-keeps-saved', j(away.bounds) === j(R(40, 40, 100, 100)) && j(savedOf(t.store('a')).far) === j(R(2500, 300)));
  }
  {
    // a child carried off every display by its parent's move is pulled back onto one
    const t = rig();
    const p = await mk(t, 'a', { bounds: R(100, 100) });
    const c = await mk(t, 'a', { bounds: R(1800, 100, 100, 100), above: p.id });
    await t.m.setBounds('a', [{ id: p.id, bounds: R(1000, 100) }]);
    check('O-above-child-clamped', isVisible(t.wins[1].bounds, one) && j(t.wins[0].bounds) === j(R(1000, 100)), j(t.wins[1].bounds));
    void c;
  }
  {
    // eviction order holds for integer-like keys (objects enumerate those in numeric order): the newest are kept
    const t = rig();
    for (let i = 0; i < 270; i++) {
      const o = await mk(t, 'a', { key: String(1000 - i) }); // descending numbers, so numeric order is the reverse of age
      await t.m.setBounds('a', [{ id: o.id, bounds: R(20, 20 + (i % 40)) }]);
      await t.m.close('a', o.id);
      t.advance(SAVE_MS);
    }
    const keys = Object.keys(savedOf(t.store('a')));
    check('O-saved-cap-numeric-keys', keys.length === MAX_SAVED_KEYS && keys.includes('731') && !keys.includes('1000') && !keys.includes('987'), `${keys.length}`);
  }
  {
    // quitting within 500 ms of a move keeps the move
    const t = rig();
    const o = await mk(t, 'a', { key: 'q' });
    await t.m.setBounds('a', [{ id: o.id, bounds: R(100, 100) }]);
    t.advance(100);
    await t.m.setBounds('a', [{ id: o.id, bounds: R(222, 111) }]);
    check('O-flush-pending', j(savedOf(t.store('a')).q) === j(R(100, 100)));
    t.m.flushAll();
    check('O-flush-all', j(savedOf(t.store('a')).q) === j(R(222, 111)) && t.timers.filter(x => !x.dead).length === 0);
    t.m.flushAll();
  }
  {
    // O-toasts-raised: an overlay that is shown or raised tells the host, which raises the toasts again
    const t = rig();
    const n0 = t.tops.n;
    const o = await mk(t, 'a');
    const n1 = t.tops.n;
    await t.m.raise('a', o.id);
    const n2 = t.tops.n;
    await t.m.update('a', { id: o.id, visible: false });
    await t.m.update('a', { id: o.id, visible: true });
    check('O-toasts-raised', n1 > n0 && n2 > n1 && t.tops.n > n2, `${n0} ${n1} ${n2} ${t.tops.n}`);
  }
  {
    // O-never-focus: showInactive only
    const t = rig();
    const o = await mk(t, 'a');
    await mk(t, 'a', { above: o.id });
    await t.m.raise('a', o.id);
    await t.m.update('a', { id: o.id, visible: false });
    await t.m.update('a', { id: o.id, visible: true });
    t.m.hideAll('x'); t.m.restoreAll('x');
    await t.m.setBounds('a', [{ id: o.id, bounds: R(30, 30) }]);
    const all = t.wins.flatMap(w => w.calls);
    check('O-never-focus', all.includes('showInactive') && !all.includes('focus') && !all.includes('show'), all.join());
  }
  {
    // the manager keeps working when a hook throws
    const t = rig();
    const o = await mk(t, 'a');
    (t.m as unknown as { deps: OverlayDeps }).deps.onClosed = () => { throw new Error('hook'); };
    await t.m.close('a', o.id);
    check('O-hook-throws', t.m.count('a') === 0 && t.wins[0].closed && t.pages[0].closed);
  }

  // ---- FC: no cropped view through overlay geometry -----------------------------------------------------------------
  {
    const t = rig();
    const o = await mk(t, 'a', { bounds: R(100, 100, 400, 300) });
    const free = await mk(t, 'a', { bounds: R(700, 100, 400, 300) });
    t.held.set(o.id, [{ x: 10, y: 10, width: 380, height: 200 }]);
    const before = j(t.wins[0].bounds);
    check('O-slot-shrink-refused', await code(() => t.m.setBounds('a', [{ id: o.id, bounds: R(100, 100, 200, 300) }])) === 'bad_params' &&
      await code(() => t.m.setBounds('a', [{ id: o.id, bounds: R(100, 100, 400, 150) }])) === 'bad_params' && j(t.wins[0].bounds) === before && t.resized.length === 0);
    let msg = '';
    try { await t.m.setBounds('a', [{ id: o.id, bounds: R(100, 100, 200, 300) }]); } catch (e) { msg = (e as Error).message; }
    check('O-slot-shrink-message', msg === 'bounds would clip a thumbnail', msg);
    check('O-slot-move-and-grow-ok', await code(() => t.m.setBounds('a', [{ id: o.id, bounds: R(300, 200, 500, 400) }])) === 'ok' && j(t.wins[0].bounds) === j(R(300, 200, 500, 400)) &&
      t.resized.length === 1 && t.resized[0][0] === o.id);
    // a batch with one clipping overlay is refused as a whole
    const wb = j(t.wins[1].bounds);
    check('O-slot-batch-all-or-nothing', await code(() => t.m.setBounds('a', [{ id: free.id, bounds: R(10, 10, 100, 100) }, { id: o.id, bounds: R(300, 200, 100, 100) }])) === 'bad_params' &&
      j(t.wins[1].bounds) === wb && j(t.wins[0].bounds) === j(R(300, 200, 500, 400)));
    check('O-slot-free-overlay-shrinks', await code(() => t.m.setBounds('a', [{ id: free.id, bounds: R(10, 10, 40, 30) }])) === 'ok');
    // not fully on one display: refused for a slot holder, fine for a free overlay
    check('O-slot-offscreen-refused', await code(() => t.m.setBounds('a', [{ id: o.id, bounds: R(1800, 200, 500, 400) }])) === 'bad_params' &&
      await code(() => t.m.setBounds('a', [{ id: o.id, bounds: R(-100, 200, 500, 400) }])) === 'bad_params' && j(t.wins[0].bounds) === j(R(300, 200, 500, 400)));
    check('O-slot-offscreen-free-ok', await code(() => t.m.setBounds('a', [{ id: free.id, bounds: R(1500, 200, 500, 400) }])) === 'ok');
    // an oversized overlay with a few DIP on screen is not a legal home for a slot
    check('O-slot-oversized-offscreen-refused', await code(() => t.m.setBounds('a', [{ id: o.id, bounds: R(-3900, 0, 4096, 4096) }])) === 'bad_params');
    // a parent move that carries a slot-holding child past the display edge pulls it back whole (moved, never shrunk)
    const t2 = rig();
    const p = await mk(t2, 'a', { bounds: R(100, 100, 200, 100) });
    const c = await mk(t2, 'a', { bounds: R(1500, 100, 400, 200), above: p.id });
    t2.held.set(c.id, [R(0, 0, 400, 200)]);
    check('O-slot-child-carried-pulled-in', await code(() => t2.m.setBounds('a', [{ id: p.id, bounds: R(300, 100, 200, 100) }])) === 'ok' && j(t2.wins[1].bounds) === j(R(1520, 100, 400, 200)));
    // a slot-holding child that fits on no display makes the whole call fail
    const t3 = rig();
    const p3 = await mk(t3, 'a', { bounds: R(100, 100, 200, 100) });
    const c3 = await mk(t3, 'a', { bounds: R(0, 300, 2000, 200), above: p3.id });
    t3.held.set(c3.id, [R(0, 0, 2000, 200)]);
    const cb = j(t3.wins[1].bounds), pb = j(t3.wins[0].bounds);
    check('O-slot-child-no-room-refused', await code(() => t3.m.setBounds('a', [{ id: p3.id, bounds: R(300, 100, 200, 100) }])) === 'bad_params' && j(t3.wins[1].bounds) === cb && j(t3.wins[0].bounds) === pb);
    // A slot-holding child carried along by its parent's setBounds gets the magnify check of the plugin's own setBounds
    // (a spot on a display with a larger scale): the whole call is refused and nothing moves; without the risk the same move goes through.
    const t4 = rig();
    const p4 = await mk(t4, 'a', { bounds: R(100, 100, 200, 100) });
    const c4 = await mk(t4, 'a', { bounds: R(400, 300, 400, 200), above: p4.id });
    t4.held.set(c4.id, [R(0, 0, 400, 200)]);
    t4.magnify.add(c4.id);
    const cb4 = j(t4.wins[1].bounds), pb4 = j(t4.wins[0].bounds);
    let why4 = '';
    try { await t4.m.setBounds('a', [{ id: p4.id, bounds: R(300, 100, 200, 100) }]); } catch (e) { why4 = `${(e as { code?: string }).code}: ${(e as Error).message}`; }
    check('O-slot-child-magnify-refused', why4 === `bad_params: ${MAGNIFY_MSG}` && j(t4.wins[1].bounds) === cb4 && j(t4.wins[0].bounds) === pb4, why4);
    t4.magnify.delete(c4.id);
    check('O-slot-child-no-magnify-moves', await code(() => t4.m.setBounds('a', [{ id: p4.id, bounds: R(300, 100, 200, 100) }])) === 'ok' && j(t4.wins[1].bounds) === j(R(600, 300, 400, 200)), j(t4.wins[1].bounds));
    // The refusal names what it protects, not a cause (a same-display move while a slot is drawn clamped is refused too)
    check('O-magnify-msg', MAGNIFY_MSG === 'bounds would make a thumbnail larger than its window', MAGNIFY_MSG);
  }
  {
    // relocation never shrinks and never clips an overlay that holds a slot
    const t = rig({ displays: two });
    const o = await mk(t, 'a', { bounds: R(2200, 100, 800, 600) });
    t.held.set(o.id, [R(0, 0, 800, 600)]);
    t.displays.v = one;
    t.m.displaysChanged();
    const b = t.wins[0].bounds;
    check('O-reloc-slot-moves-whole', b.width === 800 && b.height === 600 && insideDisplay(b, one) && t.resized.length === 1 && t.resized[0][1] !== null && t.held.has(o.id) &&
      t.events.length === 1 && j(t.events[0]) === j(['a', 'overlays.moved', { id: o.id, bounds: b }]), j(t.events));
    // partly off the display (not all the way off): pulled fully in, size kept
    const t2 = rig();
    const p = await mk(t2, 'a', { bounds: R(1300, 700, 800, 400) });
    t2.held.set(p.id, [R(0, 0, 800, 400)]);
    t2.m.displaysChanged();
    check('O-reloc-slot-partly-off', j(t2.wins[0].bounds) === j(R(1120, 640, 800, 400)) || (insideDisplay(t2.wins[0].bounds, one) && t2.wins[0].bounds.width === 800 && t2.wins[0].bounds.height === 400), j(t2.wins[0].bounds));
    // an overlay that is inside a display is left alone
    const t3 = rig();
    const q = await mk(t3, 'a', { bounds: R(100, 100, 800, 400) });
    t3.held.set(q.id, [R(0, 0, 800, 400)]);
    t3.m.displaysChanged();
    check('O-reloc-slot-inside-stays', t3.wins[0].calls.filter(x => x === 'setBounds').length === 0 && t3.events.length === 0);
    // a scale change alone (same bounds) still tells the slots to re-apply
    check('O-reloc-slot-inside-reapplies', t3.resized.length === 1 && t3.resized[0][0] === q.id && j(t3.resized[0][1]) === j(R(100, 100, 800, 400)), j(t3.resized));
    // a move that would magnify a slot (a display with a larger scale) is refused whole
    t3.magnify.add(q.id);
    check('O-slot-magnifying-move-refused', await code(() => t3.m.setBounds('a', [{ id: q.id, bounds: R(200, 100, 800, 400) }])) === 'bad_params' && j(t3.wins[0].bounds) === j(R(100, 100, 800, 400)));
    t3.magnify.delete(q.id);
    check('O-slot-move-ok-without-magnify', await code(() => t3.m.setBounds('a', [{ id: q.id, bounds: R(200, 100, 800, 400) }])) === 'ok');
    // too large for every display: its slots are detached (onResized(id, null)), then it is relocated and shrunk like any overlay
    const t4 = rig({ displays: two });
    const big = await mk(t4, 'a', { bounds: R(2200, 0, 1800, 1000) });
    t4.displays.v = [disp(1, 0, 1280, 720)];
    t4.held.set(big.id, [R(0, 0, 1800, 1000)]);
    t4.m.displaysChanged();
    check('O-reloc-slot-no-fit-detaches', t4.resized.length >= 1 && t4.resized[0][0] === big.id && t4.resized[0][1] === null && !t4.held.has(big.id) &&
      insideDisplay(t4.wins[0].bounds, [disp(1, 0, 1280, 720)]) && t4.events.length === 1, j(t4.wins[0].bounds));
    // geometry helpers
    check('OG-move-inside', moveInside(R(2200, 100, 800, 600), one)?.width === 800 && moveInside(R(10, 10, 100, 100), one) === null && moveInside(R(0, 0, 2000, 500), one) === null &&
      moveInside(R(100, 0, 1900, 1070), one)?.height === 1070 && insideDisplay(R(0, 0, 1920, 1080), one) && !insideDisplay(R(0, 0, 1921, 1080), one) && !insideDisplay(R(1900, 0, 100, 100), two.slice(0, 1)) &&
      insideDisplay(R(1900, 0, 100, 100), two) === false && insideDisplay(R(1950, 0, 100, 100), two));
  }
  {
    const t0 = rig();
    // minor 10: a spot of which less than half is on a display is not restored and not kept (4096x4096 with 16x16 DIP on screen)
    check('OG-mostly-visible', mostlyVisible(R(0, 0, 100, 100), one) && mostlyVisible(R(-50, 0, 100, 100), one) && !mostlyVisible(R(-51, 0, 100, 100), one) &&
      !mostlyVisible(R(1904, 1024, 4096, 4096), one) && !mostlyVisible(R(1000, 0, 4096, 4096), one) && mostlyVisible(R(0, 0, 4096, 4096), [disp(1, 0, 8192, 8192)]));
    // placement: create's requested bounds and setBounds use the rule restore uses (a 30% spot would be saved, then never restored)
    const p30 = await mk(t0, 'a', { bounds: R(1800, 100, 384, 216) });
    check('O-create-asked-mostly-off-default', j(p30.bounds) !== j(R(1800, 100, 384, 216)) && await code(() => t0.m.setBounds('a', [{ id: p30.id, bounds: R(1800, 100, 384, 216) }])) === 'bad_params' &&
      await code(() => t0.m.setBounds('a', [{ id: p30.id, bounds: R(1700, 100, 384, 216) }])) === 'ok');
    check('OG-mostly-visible-one-display', !mostlyVisible(R(1820, 0, 200, 100), two.map(d => ({ ...d, workArea: { ...d.workArea, width: 1920 } }))) === false, 'two displays: 100 DIP on each is half on one');
    check('OG-restore-mostly-off-saved', j(restoreBounds(R(1800, 0, 384, 216), undefined, one, 0)) === j({ x: 16, y: 16, ...DEFAULT_OVERLAY }) &&
      j(restoreBounds(R(1800, 0, 384, 216), R(50, 50, 100, 100), one, 0)) === j(R(50, 50, 100, 100)) && j(restoreBounds(R(1700, 0, 384, 216), undefined, one, 0)) === j(R(1536, 0, 384, 216)));
    // a restored spot lands fully on one display (a thumbnail slot needs that); work area of `one` is 1920x1040
    check('OG-restore-straddle', j(restoreBounds(R(1700, 100), undefined, one, 0)) === j(R(1536, 100)), j(restoreBounds(R(1700, 100), undefined, one, 0)));
    check('OG-restore-straddle-two', j(restoreBounds(R(1800, 100), undefined, two, 0)) === j(R(1920, 100)) && j(restoreBounds(R(1700, 100), undefined, two, 0)) === j(R(1536, 100)));
    check('OG-restore-asked-inside', j(restoreBounds(undefined, R(1700, 100), one, 0)) === j(R(1536, 100)) && j(restoreBounds(R(5000, 0), R(1700, 100), one, 0)) === j(R(1536, 100)));
    check('OG-restore-too-big', j(restoreBounds(R(100, 0, 2000, 300), undefined, one, 0)) === j(R(100, 0, 2000, 300)));
    check('OG-relocate-mostly-off', j(relocate(R(1800, 0, 384, 216), one)) !== 'null' && relocate(R(1700, 0, 384, 216), one) === null && relocate(R(1904, 1024, 4096, 4096), one)?.width === 1920);
    const t = rig();
    t.store('a').setInternal('__overlays', [['edge', R(1800, 100, 384, 216)]]); // an old save: mostly off the display now
    const again = await mk(t, 'a', { key: 'edge' });
    check('O-restore-mostly-off-not-restored', j(again.bounds) !== j(R(1800, 100, 384, 216)) && insideDisplay(again.bounds, one) && j(savedOf(t.store('a')).edge) === j(R(1800, 100, 384, 216)),
      'the saved spot is kept; the new overlay opens at the default spot');
    t.store('a').setInternal('__overlays', [['edge3', R(1700, 100, 384, 216)]]); // straddles the display edge, more than half on it
    const inside = await mk(t, 'a', { key: 'edge3' });
    check('OV-restore-inside', insideDisplay(inside.bounds, one) && j(savedOf(t.store('a')).edge3) === j(R(1700, 100, 384, 216)), j(inside.bounds));
    // a host relocation of a mostly-off overlay is not persisted either
    const t2 = rig({ displays: two });
    const m2 = await mk(t2, 'a', { key: 'edge2' });
    await t2.m.setBounds('a', [{ id: m2.id, bounds: R(2100, 300, 384, 216) }]);
    t2.advance(600);
    t2.displays.v = [disp(1, 0, 2200, 1080)]; // the second display shrinks: 100 of 384 DIP remain
    t2.m.displaysChanged();
    check('O-reloc-mostly-off-moves-not-persisted', t2.wins[0].bounds.x !== 2100 && j(savedOf(t2.store('a')).edge2) === j(R(2100, 300, 384, 216)), j(t2.wins[0].bounds));
  }

  // ---- saved spots and host windows ----------------------------------------------------------------------------------
  {
    const t = rig();
    const o1 = await mk(t, 'a', { key: 'k1' });
    await t.m.setBounds('a', [{ id: o1.id, bounds: R(100, 100) }]);
    t.advance(600);
    await mk(t, 'a', { key: 'k2', bounds: R(300, 300) });
    const o2 = (await t.m.list('a'))[1];
    await t.m.setBounds('a', [{ id: o2.id, bounds: R(400, 120, 200, 100) }]);
    const ob = await mk(t, 'b', { key: 'bk' });
    await t.m.setBounds('b', [{ id: ob.id, bounds: R(500, 500) }]);
    t.advance(600);
    check('OV-saved-list', j(t.m.savedLayout('a')) === j([{ key: 'k1', rect: R(100, 100) }, { key: 'k2', rect: R(400, 120, 200, 100) }]) && t.m.savedLayout('zzz').length === 0, j(t.m.savedLayout('a')));
    // a move not yet written is part of the list too
    await t.m.setBounds('a', [{ id: o1.id, bounds: R(110, 100) }]); // written at once
    await t.m.setBounds('a', [{ id: o1.id, bounds: R(120, 100) }]); // within 500 ms: waits
    check('OV-saved-list-pending', t.m.savedLayout('a').find(e => e.key === 'k1')?.rect.x === 120, j(t.m.savedLayout('a')));
    t.advance(600);
    const before = t.savedEv.length;
    const n = t.m.forgetSaved('a', 'k1');
    const sv = savedOf(t.store('a'));
    check('OV-forget-one', n === 1 && !('k1' in sv) && 'k2' in sv && j(t.wins[0].bounds) === j(R(16, 16)) && j(t.m.savedLayout('a').map(e => e.key)) === j(['k2']) && t.savedEv.length === before + 1,
      j([n, Object.keys(sv), t.wins[0].bounds]));
    // the host's move is not saved again under the forgotten key
    t.advance(600);
    check('OV-forget-not-resaved', !('k1' in savedOf(t.store('a'))) && t.wins[1].bounds.x === 400, j(Object.keys(savedOf(t.store('a')))));
    // a forgotten key whose overlay later moves is saved again (the plugin places it)
    await t.m.setBounds('a', [{ id: o1.id, bounds: R(150, 150) }]);
    t.advance(600);
    check('OV-forget-then-place', 'k1' in savedOf(t.store('a')));
    t.m.forgetSaved('a', 'k1');
    const all = t.m.forgetSaved('a');
    check('OV-forget-all', all === 1 && t.m.savedLayout('a').length === 0 && t.m.savedLayout('b').length === 1 && 'bk' in savedOf(t.store('b')) && j(t.wins[1].bounds) === j(R(40, 40, 200, 100)), j(t.wins[1].bounds));
    check('OV-forget-none', t.m.forgetSaved('a') === 0 && t.m.forgetSaved('a', 'k1') === 0 && t.m.forgetSaved('zzz') === 0);
    // a move still waiting to be written is forgotten too
    const t3 = rig();
    const p1 = await mk(t3, 'a', { key: 'p1' });
    await t3.m.setBounds('a', [{ id: p1.id, bounds: R(200, 100) }]); // written at once
    await t3.m.setBounds('a', [{ id: p1.id, bounds: R(222, 100) }]); // waits
    check('OV-forget-pending', t3.m.forgetSaved('a') === 1 && (t3.advance(1200), t3.m.closeAll('a'), !('p1' in savedOf(t3.store('a')))));
  }
  {
    const t = rig();
    const o = await mk(t, 'a', { bounds: R(100, 100) });
    const w = t.wins[0];
    const sh = () => w.calls.filter(c => c === 'showInactive').length, hi = () => w.calls.filter(c => c === 'hide').length;
    check('OV-hostrect-start', sh() === 1 && hi() === 0 && t.m.isShown(o.id));
    // an active EVE-Cyno window over the overlay never hides it: thumbnails matter more than the host's windows
    t.m.setHostRects([R(0, 0, 200, 200)]);
    check('OV-hostrect-stays', hi() === 0 && sh() === 1 && t.m.isShown(o.id), w.calls.join());
    await t.m.setBounds('a', [{ id: o.id, bounds: R(50, 50) }]);
    check('OV-hostrect-moved-in-stays', t.m.isShown(o.id) && hi() === 0);
    // the host raises them again when one of its windows took the focus
    const tops0 = t.tops.n;
    t.m.raiseAll();
    check('OV-raiseAll', w.calls.filter(c => c === 'moveTop').length === 1 && t.tops.n === tops0 + 1, w.calls.join());
    // a hidden overlay is not raised
    await t.m.update('a', { id: o.id, visible: false });
    const mt = w.calls.filter(c => c === 'moveTop').length;
    t.m.raiseAll();
    check('OV-raiseAll-skips-hidden', w.calls.filter(c => c === 'moveTop').length === mt);
    // a shown permission prompt still hides the overlays under it, whatever the host rects say
    await t.m.update('a', { id: o.id, visible: true });
    const hi0 = hi();
    t.m.setAvoid(R(0, 0, 200, 200));
    check('OV-avoid-hides', !t.m.isShown(o.id) && hi() === hi0 + 1, w.calls.join());
    t.m.setHostRects([]);
    check('OV-avoid-kept-without-host-rects', !t.m.isShown(o.id));
    t.m.setAvoid(null);
    check('OV-avoid-clear', t.m.isShown(o.id));
  }
  {
    const t = rig();
    t.m.setHostRects([R(0, 0, 500, 500)]);
    const o = await mk(t, 'a', { bounds: R(100, 100) });
    const w = t.wins[0];
    check('OV-hostrect-new-overlay-shown', t.m.isShown(o.id) && w.calls.includes('showInactive') && t.tops.n === 1, w.calls.join());
  }

  // ---- stopped plugins, host moves, the clear spot, hide before move ---------------------------------------------------
  {
    const t = rig();
    const o1 = await mk(t, 'a', { key: 'k1' });
    await t.m.setBounds('a', [{ id: o1.id, bounds: R(100, 100) }]);
    t.advance(600);
    t.m.closeAll('a');
    t.stopped.v = true; // the plugin stopped: its page store is gone
    check('OV-stopped-list', j(t.m.savedLayout('a').map(e => e.key)) === j(['k1']));
    check('OV-stopped-reset', t.m.forgetSaved('a', 'k1') === 1 && t.m.savedLayout('a').length === 0 && !('k1' in savedOf(t.store('a'))));
  }
  {
    const t = rig();
    const parent = await mk(t, 'a', { key: 'pk', bounds: R(600, 300, 200, 100) });
    const child = await mk(t, 'a', { bounds: R(620, 320, 100, 50), above: parent.id });
    await t.m.setBounds('a', [{ id: parent.id, bounds: R(600, 300, 200, 100) }]);
    t.events.length = 0;
    t.m.forgetSaved('a');
    const pw = t.wins[0].bounds, cw = t.wins[1].bounds;
    const ev = t.events.filter(e => e[1] === 'overlays.moved').map(e => (e[2] as { id: number }).id).sort();
    check('OV-forget-keeps-size', pw.width === 200 && pw.height === 100 && pw.x === 16 && pw.y === 16, j(pw));
    check('OV-forget-children-follow', cw.x === 620 - 584 && cw.y === 320 - 284 && cw.width === 100 && cw.height === 50, j(cw));
    check('OV-forget-emits-moved', j(ev) === j([parent.id, child.id].sort()), j(t.events));
  }
  {
    const t = rig();
    const o = await mk(t, 'a', { key: 'k', bounds: R(700, 400) });
    await t.m.setBounds('a', [{ id: o.id, bounds: R(700, 400) }]);
    t.m.setHostRects([R(0, 0, 200, 200)]); // an active host window over the first cascade spots
    t.m.setAvoid(R(0, 0, 100, 100));
    t.m.forgetSaved('a');
    const b = t.wins[0].bounds;
    const covered = [R(0, 0, 200, 200), R(0, 0, 100, 100)].some(h => b.x < h.x + h.width && h.x < b.x + b.width && b.y < h.y + h.height && h.y < b.y + b.height);
    check('OV-forget-clear-spot', !covered && b.x === 208 && t.m.isShown(o.id) && b.width === 384, j(b));
  }
  {
    // Reset all gives every overlay its own spot even when the first spots are covered
    const t = rig();
    const a = await mk(t, 'a', { key: 'k1', bounds: R(700, 400) }), b = await mk(t, 'a', { key: 'k2', bounds: R(900, 600) });
    await t.m.setBounds('a', [{ id: a.id, bounds: R(700, 400) }, { id: b.id, bounds: R(900, 600) }]);
    t.m.setHostRects([R(0, 0, 150, 150)]);
    t.m.forgetSaved('a');
    const pa = t.wins[0].bounds, pb = t.wins[1].bounds;
    check('OV-forget-all-own-spots', (pa.x !== pb.x || pa.y !== pb.y) && t.m.isShown(a.id) && t.m.isShown(b.id), j([pa, pb]));
  }
  {
    // hide before move: an overlay moving under a prompt is never drawn there
    const t = rig();
    const o = await mk(t, 'a', { bounds: R(900, 500) });
    t.m.setAvoid(R(0, 0, 300, 300));
    t.wins[0].calls.length = 0;
    await t.m.setBounds('a', [{ id: o.id, bounds: R(100, 100) }]);
    check('OV-cover-hide-before-move', t.wins[0].calls.join() === 'hide,setBounds', t.wins[0].calls.join());
    t.wins[0].calls.length = 0;
    await t.m.setBounds('a', [{ id: o.id, bounds: R(900, 500) }]);
    check('OV-cover-move-then-show', t.wins[0].calls.join() === 'setBounds,showInactive', t.wins[0].calls.join());
  }
  {
    // a failed write keeps the pending spots and their timer; a good one clears them
    const t = rig();
    const a = await mk(t, 'a', { key: 'x1' }), b = await mk(t, 'a', { key: 'x2' });
    await t.m.setBounds('a', [{ id: a.id, bounds: R(10, 10) }, { id: b.id, bounds: R(50, 50) }]);
    t.advance(600);
    await t.m.setBounds('a', [{ id: a.id, bounds: R(10, 11) }]); // written at once
    await t.m.setBounds('a', [{ id: a.id, bounds: R(11, 10) }]); // pending
    const st = t.store('a');
    const real = st.setInternal.bind(st);
    st.setInternal = () => { throw new Error('disk'); };
    let code = '';
    try { t.m.forgetSaved('a', 'x2'); } catch (e) { code = (e as { code?: string }).code ?? ''; }
    const n = code === 'internal' ? 0 : -1; // a write failure is an error, never "nothing to forget"
    st.setInternal = real;
    check('OV-forget-write-fails', n === 0 && t.m.savedLayout('a').find(e => e.key === 'x1')?.rect.x === 11 && (t.advance(600), savedOf(st).x1?.x === 11), String(n));
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  suite.end();
  process.exit();
}

main().catch(e => { console.log(`FAIL O-uncaught: ${(e as Error).stack ?? e}`); process.exit(1); });
