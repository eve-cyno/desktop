// --test=badges-probe the X11 probes of the Badges look's second overlay against the fake EVE clients (test.sh exports their X11 ids in FAKE_EVE_IDS).
//   BP-click-through: a click-through `above` overlay at the same bounds as a thumbnail receives no pointer event while the thumbnail's slot gets enter, move, down and up
//     (xdotool, real X input); the control (the badge made clickable) does receive them, so the probe cannot pass for lack of input.
//   BP-stacking: `xwininfo -root -children` order after create, hide, show, a plugin-side update of the badge alone (no restack), `raise` and the host's `raiseAll`: the badge stays above its thumbnail.
//   BP-count: 32 thumbnails with 32 badges are 64 overlays; the 65th create is refused with `too_large` and changes nothing.
// Checks run in order, the first failure ends the run: `TEST_FAIL <check>: <why>`. Only ids, counts and codes are printed.
import { execFile } from 'node:child_process';
import type { OverlayInfo } from '@eve-cyno/plugin-api';
import type { Cynod } from './cynod';
import { PluginHost } from './plugins';
import type { ElectronOverlayWindow } from './overlaywin';
import { sharedPlugin } from './paths';
import { allowAll, copyPlugin, done } from './testmodes';
import { BaseWindow } from 'electron';
import { isViewable, rootChildren } from './xstack';
import { displays } from './osscreen';

const MC = 'dev.evecyno.test.multiclient';
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const xout = (cmd: string, args: string[]): Promise<string> => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: 5000 }, (err, out) => {
    if (err && (err as { code?: unknown }).code !== 1) reject(new Error(`${cmd} failed`)); else resolve(String(out));
  });
});
const xdotool = async (args: string[]): Promise<void> => { await xout('xdotool', args); };
async function waitFor(what: string, ms: number, ok: () => boolean | Promise<boolean>): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await ok()) return; await sleep(50); }
  throw new Error(`${what} did not happen within ${ms} ms`);
}

/** The children of the root window, bottom-most first (XQueryTree order, as `xwininfo -root -children` prints it; xwininfo is not installed everywhere, so xstack.ts asks the X server itself). */
const stack = (): Promise<number[]> => rootChildren();
const mapped = (xid: number): Promise<boolean> => isViewable(xid);

export async function runBadgesProbe(cynod: Cynod) {
  setTimeout(() => done(false, 'timeout'), 240_000);
  const ids = (process.env.FAKE_EVE_IDS ?? '').split(/\s+/).filter(Boolean).map(Number).filter(n => Number.isSafeInteger(n));
  if (ids.length < 1) return done(false, 'no fake EVE ids');
  const win = new BaseWindow({ width: 400, height: 200, title: 'EVE-Cyno badges probe' });
  const host = new PluginHost(win, cynod, () => {}, { prompter: allowAll() });
  if ((await host.open(copyPlugin(sharedPlugin(MC), MC), { x: 0, y: 0, width: 400, height: 200 })) === null) return done(false, 'fixture plugin did not load');

  // A plugin has one token bucket (100 calls, refilled at 100 a second; hostapi/registry.ts). A probe call that meets an empty bucket waits and asks again,
  // so a burst of creates cannot starve the reads after it. Only `rate_limited` is retried; every other answer is returned as it is.
  const callOnce = (expr: string): Promise<unknown> =>
    host.evalIn(MC, `(async () => { try { return await (${expr}); } catch (e) { return 'ERR ' + (e && e.code) + ': ' + (e && e.message); } })()`);
  const call = async (expr: string): Promise<unknown> => {
    for (let n = 0; ; n++) {
      const r = await callOnce(expr);
      if (n >= 20 || !String(r).startsWith('ERR rate_limited')) return r;
      await sleep(250);
    }
  };
  const create = async (p: object): Promise<OverlayInfo> => {
    for (let n = 0; ; n++) {
      const r = await call(`eveCyno.overlays.create(${JSON.stringify(p)})`);
      if (typeof r === 'object' && r !== null) return r as OverlayInfo;
      if (n >= 20 || !String(r).includes('rate_limited')) throw new Error(`create gave ${String(r).slice(0, 80)}`);
      await sleep(250);
    }
  };
  const ov = (expr: string): Promise<void> => call(expr).then(r => { if (r !== true && !(typeof r === 'object' && r !== null)) throw new Error(`${expr.slice(0, 40)} gave ${String(r).slice(0, 80)}`); });
  const xid = (id: number): number => (host.os.overlays.windowOf(id) as ElectronOverlayWindow).nativeId();
  const th = (id: number, expr: string) => host.evalInOverlay(id, expr);
  const wa = (displays().find(d => d.primary) ?? displays()[0]).workArea; // not a fixed 300,300: a desktop with an empty corner has no monitor there
  const B = { x: wa.x + 300, y: wa.y + 300, width: 384, height: 216 };
  const centre = { x: B.x + Math.round(B.width / 2), y: B.y + Math.round((B.height - 22) / 2) };

  let thumb: OverlayInfo | undefined, badge: OverlayInfo | undefined;
  const open = async (): Promise<void> => {
    await waitFor('the fake windows', 10_000, async () => Array.isArray(await call('eveCyno.windows.list()')));
    const key = ((await call('eveCyno.windows.list()')) as { id: number; key: string }[]).find(w => ids.includes(w.id))?.key;
    if (!key) throw new Error('no fake client with a key');
    thumb = await create({ type: 'thumb', key, bounds: B });
    await waitFor('the slot live', 15_000, async () => ((await th(thumb!.id, 'window.__th.states')) as { state: string }[]).some(e => e.state === 'live'));
    badge = await create({ type: 'badge', above: thumb.id, clickThrough: true, bounds: B });
    await waitFor('the badge page', 5000, async () => (await th(badge!.id, 'Array.isArray(window.__badge && window.__badge.events)')) === true);
  };
  const evs = async (): Promise<string[]> => (await th(thumb!.id, 'window.__th.ev')) as string[];
  const badgeEvs = async (): Promise<string[]> => (await th(badge!.id, 'window.__badge.events')) as string[];
  const clickAll = async (): Promise<void> => {
    await xdotool(['mousemove', '50', '50']);
    await sleep(150);
    await xdotool(['mousemove', String(centre.x - 20), String(centre.y - 10)]);
    await sleep(150);
    await xdotool(['mousemove', String(centre.x), String(centre.y)]);
    await sleep(150);
    await xdotool(['mousemove', String(centre.x + 3), String(centre.y + 2)]);
    await sleep(100);
    await xdotool(['mousedown', '1']); await sleep(80); await xdotool(['mouseup', '1']); await sleep(120);
    await xdotool(['mousedown', '3']); await sleep(80); await xdotool(['mouseup', '3']); await sleep(300);
    await xdotool(['mousemove', '50', '50']);
    await sleep(300);
  };

  // Which end of the list is the top: raise the thumbnail's window and see where it goes.
  let topLast = true;
  const above = async (a: number, b: number, what: string): Promise<void> => {
    const s = await stack(), ia = s.indexOf(xid(a)), ib = s.indexOf(xid(b));
    if (ia < 0 || ib < 0) throw new Error(`${what}: a window is not in the root's children (${ia}, ${ib})`);
    console.log(`INFO BP-stacking ${what}: badge ${ia}, thumbnail ${ib} of ${s.length}`);
    if (topLast ? ia <= ib : ia >= ib) throw new Error(`${what}: the badge (${ia}) is not above its thumbnail (${ib}) of ${s.length}`);
  };

  const checks: [string, () => Promise<void>][] = [
    ['BP-click-through', async () => {
      await open();
      await clickAll();
      const t = await evs(), b = await badgeEvs();
      const want = ['enter', 'move', 'down:0', 'up:0', 'down:2', 'up:2'];
      const missing = want.filter(w => !t.includes(w));
      if (missing.length > 0) throw new Error(`the thumbnail page missed ${missing.join(', ')} (got ${[...new Set(t)].join(', ')})`);
      if (b.length > 0) throw new Error(`the badge page received ${b.length} pointer events (${[...new Set(b)].join(', ')})`);
      console.log(`BP-click-through thumbnail events=${t.length} badge events=0`);
      // Control: the same input on a badge that is NOT click-through reaches the badge page, so the probe sees input at all.
      await ov(`eveCyno.overlays.update({ id: ${badge!.id}, clickThrough: false })`);
      await sleep(200);
      const downsBefore = (await evs()).filter(e => e === 'down:0').length;
      await clickAll();
      const b2 = await badgeEvs(), downsAfter = (await evs()).filter(e => e === 'down:0').length;
      if (!b2.includes('mousedown')) throw new Error('control: a clickable badge got no mousedown (the probe sees no input)');
      if (downsAfter !== downsBefore) throw new Error('control: the thumbnail still got a press through a clickable badge');
      await ov(`eveCyno.overlays.update({ id: ${badge!.id}, clickThrough: true })`);
      await sleep(200);
    }],
    ['BP-stacking', async () => {
      const x = xid(thumb!.id);
      // direction: a raised window is at the end of the list when the top is last
      await xdotool(['windowlower', String(x)]); await sleep(150);
      const low = (await stack()).indexOf(x);
      await xdotool(['windowraise', String(x)]); await sleep(150);
      const high = (await stack()).indexOf(x);
      if (low === high) throw new Error('windowraise did not move the thumbnail window');
      topLast = high > low;
      const n: string[] = [];
      const upd = (id: number, visible: boolean): Promise<void> => ov(`eveCyno.overlays.update({ id: ${id}, visible: ${visible} })`).then(() => sleep(250));
      // `step` must hold (the badge is above its thumbnail); `info` reports what a bare host call does (the host does not restack a window it shows).
      const step = async (what: string, fn: () => Promise<void>): Promise<void> => { await fn(); await sleep(250); await above(badge!.id, thumb!.id, what); n.push(what); };
      const info = async (what: string, fn: () => Promise<void>): Promise<void> => {
        await fn(); await sleep(250);
        try { await above(badge!.id, thumb!.id, what); console.log(`INFO BP-stacking bare host call: ${what}: badge above`); } catch { console.log(`INFO BP-stacking bare host call: ${what}: badge BELOW its thumbnail (the plugin raises the pair)`); }
      };
      await xdotool(['windowraise', String(xid(badge!.id))]); await sleep(150);
      await step('after create', async () => {});
      // The host hides and shows each overlay on its own (a parent's hide does not take the child with it): the plugin does both.
      await upd(badge!.id, false); await upd(thumb!.id, false);
      { const m = [await mapped(xid(thumb!.id)), await mapped(xid(badge!.id))]; if (m[0] || m[1]) throw new Error(`after hide: still mapped thumbnail=${m[0]} badge=${m[1]}`); }
      await info('show of the thumbnail then the badge, no raise', async () => { await upd(thumb!.id, true); await upd(badge!.id, true); });
      await step('show of the thumbnail then the badge, then raise of the thumbnail (the plugin)', () => ov(`eveCyno.overlays.raise({ id: ${thumb!.id} })`));
      await upd(badge!.id, false);
      await info('update visible:true of the badge alone, no raise', () => upd(badge!.id, true));
      await upd(badge!.id, false);
      await step('update visible:true of the badge alone, then raise of the thumbnail (the plugin)', async () => { await upd(badge!.id, true); await ov(`eveCyno.overlays.raise({ id: ${thumb!.id} })`); });
      await upd(badge!.id, false); await upd(thumb!.id, false);
      await info('show of the badge before its thumbnail, no raise', async () => { await upd(badge!.id, true); await upd(thumb!.id, true); });
      await step('show of the badge before its thumbnail, then raise of the thumbnail (the plugin)', () => ov(`eveCyno.overlays.raise({ id: ${thumb!.id} })`));
      // The thumbnail alone is hidden and shown again (the badge stays mapped): a window mapped later sits above the others, so the thumbnail comes up over its badge.
      await info('hide and show of the thumbnail alone (the badge stays mapped), no raise', async () => { await upd(thumb!.id, false); await upd(thumb!.id, true); });
      await step('hide and show of the thumbnail alone, then raise of the thumbnail (the plugin)', () => ov(`eveCyno.overlays.raise({ id: ${thumb!.id} })`));
      await step('after raiseAll', async () => { host.os.overlays.raiseAll(); });
      // Information, not a gate: does `raise` / `raiseAll` restack at all? A window from outside is lowered (xdotool windowlower) and the API raises the pair.
      // The overlays are not managed by the window manager (focusable:false), so the host's moveTop may leave the order as it is; the pair order above is what the gate needs.
      for (const which of ['the thumbnail', 'the badge'] as const) {
        const low = which === 'the badge' ? badge! : thumb!;
        for (const how of ['raise', 'raiseAll'] as const) {
          await xdotool(['windowlower', String(xid(low.id))]); await sleep(150);
          if (how === 'raise') await ov(`eveCyno.overlays.raise({ id: ${thumb!.id} })`); else host.os.overlays.raiseAll();
          await sleep(250);
          const s2 = await stack(), top = s2.length - 1;
          console.log(`INFO BP-stacking ${how} after ${which} was lowered from outside: thumbnail ${s2.indexOf(xid(thumb!.id))}, badge ${s2.indexOf(xid(badge!.id))} of ${s2.length} (top is ${top})`);
        }
      }
      console.log(`BP-stacking ok (${n.length} steps: ${n.join('; ')}), top of the list is the ${topLast ? 'last' : 'first'}`);
    }],
    ['BP-count', async () => {
      await ov(`eveCyno.overlays.close({ id: ${thumb!.id} })`);
      await waitFor('the pair closing', 5000, () => host.os.overlays.count(MC) === 0);
      for (let i = 0; i < 32; i++) {
        const t = await create({ type: 'thumb' });
        await create({ type: 'badge', above: t.id, clickThrough: true });
      }
      if (host.os.overlays.count(MC) !== 64) throw new Error(`${host.os.overlays.count(MC)} overlays instead of 64`);
      // Empty the plugin's bucket on purpose (150 calls at once, the burst is 100): the refused creates and the list must still be answered.
      await callOnce(`Promise.all(Array.from({ length: 150 }, () => eveCyno.windows.list().catch(() => null)))`);
      const r = await call(`eveCyno.overlays.create({ type: 'thumb' })`), r2 = await call(`eveCyno.overlays.create({ type: 'badge', clickThrough: true })`);
      for (const x of [r, r2]) if (!String(x).startsWith('ERR too_large')) throw new Error(`the 65th create gave ${typeof x === 'string' ? x.slice(0, 60) : 'an overlay'}`);
      const list = await call('eveCyno.overlays.list()');
      if (!Array.isArray(list) || list.length !== 64 || host.os.overlays.count(MC) !== 64) throw new Error('the refused create changed the count');
      console.log('BP-count 64 open, the 65th refused with too_large, count unchanged');
    }],
  ];
  try {
    for (const [name, run] of checks) {
      try { await run(); } catch (e) { return done(false, `${name}: ${(e as Error).message}`); }
      console.log(`PASS ${name}`);
    }
  } catch (e) { return done(false, `unexpected: ${(e as Error).message}`); }
  done(true);
}
