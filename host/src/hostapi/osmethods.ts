// The host methods of the OS namespaces (`windows`, `overlays`). Same rules as methods.ts: every `pick` builds a fresh object from
// type-checked fields. A call that moves focus needs a gesture credit; the credit is checked before any work, spent after
// the id is validated, so a bad id never costs one.
import type { Dispatcher, CallCtx } from './registry';
import { fail } from './registry';
import type { Rect, WindowBoundsItem, WindowBoundsResult, WindowMoveSupport } from '@eve-cyno/plugin-api';
import type { OsServices } from '../os';
import { canSendOut } from '../windowsview';

const MAX_MINIMIZE = 64;
const MAX_MOVE = 64; // windows.setBounds items (API 1.29.0)
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const obj = (raw: unknown): Record<string, unknown> => {
  if (!isObj(raw)) throw fail('bad_params', 'params must be an object');
  return raw;
};
const none = (): Record<string, never> => ({});
const windowId = (v: unknown): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw fail('bad_params', 'window id must be a non-negative integer');
  return v;
};
const pageIdOf = (ctx: CallCtx): string => `${ctx.manifest.id}#${ctx.page?.key ?? 'main'}`;
// A plugin that provides services relays data through the broker, so it gets no names.
export const provides = (ctx: CallCtx): boolean => (ctx.manifest.contributes?.services?.length ?? 0) > 0;
const noGesture = () => fail('not_permitted', 'no user gesture');
/** The `windows` permission alone is the read-only list (API 1.7.0): taking control of windows needs thumbnails, hotkeys or overlays, as before. */
const needsControl = (ctx: { granted: { flags: { windowThumbnails: boolean; hotkeys: boolean; overlays: boolean } } }): void => {
  const f = ctx.granted.flags;
  if (!(f.windowThumbnails || f.hotkeys || f.overlays)) throw fail('not_permitted', 'the windows permission alone only lists windows');
};
const overlayId = (v: unknown): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw fail('bad_params', 'overlay id must be a non-negative integer');
  return v;
};
const MAX_BATCH = 64;
const ID_MAX = 64;
// A rect is rebuilt field by field; the size and position rules are overlaygeom's (checkBounds).
const rectOf = (v: unknown, name = 'bounds'): Rect => {
  const r = obj(v);
  const n = (k: string): number => {
    if (typeof r[k] !== 'number') throw fail('bad_params', `${name}.${k} must be a number`);
    return r[k] as number;
  };
  return { x: n('x'), y: n('y'), width: n('width'), height: n('height') };
};
const optNum = (r: Record<string, unknown>, k: string): number | undefined => {
  if (r[k] === undefined) return undefined;
  if (typeof r[k] !== 'number') throw fail('bad_params', `${k} must be a number`);
  return r[k] as number;
};
const slotId = (v: unknown): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw fail('bad_params', 'slot id must be a non-negative integer');
  return v;
};
const optBool = (r: Record<string, unknown>, k: string): boolean | undefined => {
  if (r[k] === undefined) return undefined;
  if (typeof r[k] !== 'boolean') throw fail('bad_params', `${k} must be a boolean`);
  return r[k] as boolean;
};
// windows.setBounds (API 1.29.0): the call's shape, checked before any right or gesture. Each item is rebuilt as `{ id, bounds }` with finite numbers and a
// size of at least 1x1; an id given twice fails the call. The system's range (16-bit px) is checked by the window service after the DIP-px conversion.
const moveItems = (raw: unknown): WindowBoundsItem[] => {
  const items = obj(raw).items;
  if (!Array.isArray(items)) throw fail('bad_params', 'items must be a list');
  if (items.length > MAX_MOVE) throw fail('too_large', `at most ${MAX_MOVE} items`);
  const seen = new Set<number>();
  return items.map((v, i) => {
    if (!isObj(v)) throw fail('bad_params', `items[${i}] must be an object`);
    const id = windowId(v.id);
    if (seen.has(id)) throw fail('bad_params', `window id ${id} is given twice`);
    seen.add(id);
    if (!isObj(v.bounds)) throw fail('bad_params', `items[${i}].bounds must be an object`);
    const b = v.bounds;
    const n = (k: string): number => {
      if (typeof b[k] !== 'number' || !Number.isFinite(b[k])) throw fail('bad_params', `items[${i}].bounds.${k} must be a finite number`);
      return b[k] as number;
    };
    const bounds = { x: n('x'), y: n('y'), width: n('width'), height: n('height') };
    if (bounds.width < 1 || bounds.height < 1) throw fail('bad_params', `items[${i}].bounds must be at least 1x1`);
    return { id, bounds };
  });
};

/** `builtIn` is PluginHost.isBuiltIn (the host's own knowledge of where a plugin was loaded from); without it no plugin may move windows. */
export function registerOsMethods(d: Dispatcher, os: OsServices, builtIn: (pluginId: string) => boolean = () => false): void {
  const w = os.windows;

  d.register({ name: 'windows.list', feature: 'windows', pick: none, run: ctx => w.listFor(ctx.manifest.id, ctx.granted, provides(ctx)) });
  d.register({ name: 'windows.displays', feature: 'windows', pick: none, run: async () => w.displays() });
  d.register({
    name: 'windows.subscribe', feature: 'windows', pick: none,
    async run(ctx) {
      // The current state is the baseline (the page reads it with list()); the poll rate depends on whether a client is listed.
      const live = os.begin(ctx.manifest.id, pageIdOf(ctx));
      await w.snapshot().catch(() => undefined);
      if (live.stale()) throw fail('unavailable', 'page was reloaded'); // the page that asked is gone: nothing is registered for it
      w.subscribe(pageIdOf(ctx), ctx.manifest.id, ctx.granted, ctx.emit, provides(ctx));
      return true as const;
    },
  });

  d.register({
    name: 'windows.focus', feature: 'windows',
    pick: raw => ({ id: windowId(obj(raw).id) }),
    async run(ctx, p) {
      needsControl(ctx);
      const plugin = ctx.manifest.id;
      if (!os.credits.has(plugin)) throw noGesture(); // before any work
      const snap = await w.snapshot();
      if (!snap.windows.some(x => x.id === p.id)) throw fail('not_found', 'window'); // the credit is kept
      if (!os.credits.consume(plugin)) throw noGesture();
      await w.focus(p.id);
      return true as const;
    },
  });

  d.register({
    name: 'windows.minimize', feature: 'windows',
    pick(raw) {
      const ids = obj(raw).ids;
      if (!Array.isArray(ids)) throw fail('bad_params', 'ids must be a list');
      if (ids.length > MAX_MINIMIZE) throw fail('too_large', `at most ${MAX_MINIMIZE} ids`);
      return { ids: [...new Set(ids.map(windowId))] };
    },
    async run(ctx, p) {
      needsControl(ctx);
      const snap = await w.snapshot();
      if (!p.ids.every(id => snap.windows.some(x => x.id === id))) throw fail('not_found', 'window');
      // Minimizing windows that are not active needs no gesture (EVE-O parity); the active one moves focus, so it does.
      if (snap.active !== 0 && p.ids.includes(snap.active) && !os.credits.consume(ctx.manifest.id)) throw noGesture();
      if (p.ids.length > 0) await w.minimize(p.ids);
      return true as const;
    },
  });

  d.register({
    name: 'windows.focusLastOther', feature: 'windows', pick: none,
    async run(ctx) {
      needsControl(ctx);
      const plugin = ctx.manifest.id;
      if (!os.credits.has(plugin)) throw noGesture();
      await w.snapshot(); // sees the active window of this moment
      if (!w.lastOtherAlive()) throw fail('not_found', 'no other window');
      if (!os.credits.consume(plugin)) throw noGesture();
      await w.focusLastOther();
      return true as const;
    },
  });

  // API 1.29.0. Window control (needsControl) for all three; for the class list the same rule as `character` (a plugin that provides services gets none: the list
  // names the user's other programs); for a move the main page, a built-in plugin (the `db` pattern) and a move credit: a press in the main page or of one of the
  // plugin's hotkeys. The credit is checked before any work and spent by the service only after every refusal of the whole call, just before cynod is asked.
  d.register({
    name: 'windows.extraClasses', feature: 'windows', pick: none,
    async run(ctx): Promise<string[]> {
      needsControl(ctx);
      if (canSendOut(ctx.granted, provides(ctx))) throw fail('not_permitted', 'window classes go only to a plugin that cannot send data out');
      return w.extraClasses();
    },
  });
  d.register({
    name: 'windows.moveSupport', feature: 'windows', pick: none,
    async run(ctx): Promise<WindowMoveSupport> {
      needsControl(ctx);
      return w.moveSupport();
    },
  });
  d.register({
    name: 'windows.setBounds', feature: 'windows',
    pick: raw => ({ items: moveItems(raw) }),
    async run(ctx, p): Promise<WindowBoundsResult[]> {
      needsControl(ctx);
      if (ctx.page && ctx.page.key !== 'main') throw fail('not_permitted', 'window moves belong to the main page');
      const plugin = ctx.manifest.id;
      if (builtIn(plugin) !== true) throw fail('not_permitted', 'window moves are for built-in plugins');
      if (!os.moveCredits.has(plugin)) throw noGesture(); // before any work
      return w.setBounds(p.items, () => { if (!os.moveCredits.consume(plugin)) throw noGesture(); });
    },
  });

  // Overlays. The caller's plugin is ctx.manifest.id, never a field of the params. The overlay methods answer from any page of the
  // plugin (the main page and its overlay pages); `self` tells them apart through ctx.page.
  const ov = os.overlays;
  d.register({
    name: 'overlays.create', feature: 'overlays',
    pick(raw) {
      const r = obj(raw);
      if (typeof r.type !== 'string' || r.type.length > ID_MAX) throw fail('bad_params', 'type must be a string');
      if (r.key !== undefined && (typeof r.key !== 'string' || r.key.length > ID_MAX)) throw fail('bad_params', 'key must be a string');
      const above = r.above === undefined ? undefined : overlayId(r.above);
      const clickThrough = optBool(r, 'clickThrough');
      return {
        type: r.type,
        ...(r.key !== undefined ? { key: r.key as string } : {}),
        ...(r.bounds !== undefined ? { bounds: rectOf(r.bounds) } : {}),
        ...(clickThrough !== undefined ? { clickThrough } : {}),
        ...(above !== undefined ? { above } : {}),
      };
    },
    async run(ctx, p) {
      // If the page that asked is gone by the time the overlay exists, nothing stays open for it.
      const live = os.begin(ctx.manifest.id, pageIdOf(ctx));
      const info = await ov.create(ctx.manifest.id, p);
      if (live.stale()) { ov.discard(ctx.manifest.id, info.id); throw fail('unavailable', 'page was reloaded'); }
      return info;
    },
  });
  d.register({
    name: 'overlays.setBounds', feature: 'overlays',
    pick(raw) {
      const items = obj(raw).items;
      if (!Array.isArray(items)) throw fail('bad_params', 'items must be a list');
      if (items.length > MAX_BATCH) throw fail('too_large', `at most ${MAX_BATCH} items`);
      return { items: items.map(it => { const o = obj(it); return { id: overlayId(o.id), bounds: rectOf(o.bounds) }; }) };
    },
    run: (ctx, p) => ov.setBounds(ctx.manifest.id, p.items),
  });
  d.register({
    name: 'overlays.update', feature: 'overlays',
    pick(raw) {
      const r = obj(raw);
      const visible = optBool(r, 'visible'), clickThrough = optBool(r, 'clickThrough');
      return { id: overlayId(r.id), ...(visible !== undefined ? { visible } : {}), ...(clickThrough !== undefined ? { clickThrough } : {}) };
    },
    run: (ctx, p) => ov.update(ctx.manifest.id, p),
  });
  d.register({ name: 'overlays.raise', feature: 'overlays', pick: raw => ({ id: overlayId(obj(raw).id) }), run: (ctx, p) => ov.raise(ctx.manifest.id, p.id) });
  d.register({ name: 'overlays.close', feature: 'overlays', pick: raw => ({ id: overlayId(obj(raw).id) }), run: (ctx, p) => ov.close(ctx.manifest.id, p.id) });
  d.register({ name: 'overlays.list', feature: 'overlays', pick: none, run: ctx => ov.list(ctx.manifest.id) });
  d.register({ name: 'overlays.self', feature: 'overlays', pick: none, run: ctx => ov.self(ctx.manifest.id, ctx.page) });

  // Thumbnail slots. A slot belongs to the page that attached it (its events go there) and ends with that page or with its overlay.
  const th = os.thumbnails;
  d.register({
    name: 'thumbnails.attach', feature: 'thumbnails',
    pick(raw) {
      const r = obj(raw);
      const opacity = optNum(r, 'opacity'), fps = optNum(r, 'fps');
      return {
        overlayId: overlayId(r.overlayId), windowId: windowId(r.windowId), rect: rectOf(r.rect, 'rect'),
        ...(opacity !== undefined ? { opacity } : {}), ...(fps !== undefined ? { fps } : {}),
      };
    },
    async run(ctx, p) {
      // The window list is read fresh; a page that went away while it was read gets no slot.
      const live = os.begin(ctx.manifest.id, pageIdOf(ctx));
      await w.snapshot().catch(() => undefined);
      if (live.stale()) throw fail('unavailable', 'page was reloaded');
      return th.attach(ctx.manifest.id, pageIdOf(ctx), ctx.emit, p);
    },
  });
  d.register({
    name: 'thumbnails.update', feature: 'thumbnails',
    pick(raw) {
      const r = obj(raw);
      const opacity = optNum(r, 'opacity'), fps = optNum(r, 'fps');
      return {
        slotId: slotId(r.slotId),
        ...(r.rect !== undefined ? { rect: rectOf(r.rect, 'rect') } : {}),
        ...(opacity !== undefined ? { opacity } : {}), ...(fps !== undefined ? { fps } : {}),
        ...(r.windowId !== undefined ? { windowId: windowId(r.windowId) } : {}),
      };
    },
    async run(ctx, p) {
      if (p.windowId !== undefined) {
        const live = os.begin(ctx.manifest.id, pageIdOf(ctx));
        await w.snapshot().catch(() => undefined);
        if (live.stale()) throw fail('unavailable', 'page was reloaded');
      }
      return th.update(ctx.manifest.id, p);
    },
  });
  d.register({ name: 'thumbnails.detach', feature: 'thumbnails', pick: raw => ({ slotId: slotId(obj(raw).slotId) }), run: (ctx, p) => th.detach(ctx.manifest.id, p.slotId) });

  // Hotkeys belong to the main page: their presses go to it, and its reload, crash or stop releases them.
  const hk = os.hotkeys;
  const mainOnly = (ctx: CallCtx) => { if (ctx.page && ctx.page.key !== 'main') throw fail('not_permitted', 'hotkeys belong to the main page'); };
  d.register({
    name: 'hotkeys.register', feature: 'hotkeys',
    pick: raw => ({ bindings: obj(raw).bindings }), // the service checks and rebuilds every binding
    async run(ctx, p) {
      mainOnly(ctx);
      return hk.register(ctx.manifest.id, ctx.emit, p.bindings, os.begin(ctx.manifest.id, pageIdOf(ctx)));
    },
  });
  d.register({ name: 'hotkeys.list', feature: 'hotkeys', pick: none, run: async ctx => hk.list(ctx.manifest.id) });
  d.register({ name: 'hotkeys.clear', feature: 'hotkeys', pick: none, run: async ctx => { mainOnly(ctx); return hk.clear(ctx.manifest.id); } });
}
