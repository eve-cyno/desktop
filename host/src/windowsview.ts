// What a plugin sees of the EVE windows: the cynod snapshot turned into WindowInfo. Pure (no Electron, no OS); the one place that
// decides who gets a character name, a per-plugin key and a character id.
import { createHmac, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import type { DisplayInfo, Rect, WindowInfo, WindowKind } from '@eve-cyno/plugin-api';
import type { Granted } from './grants';

/**
 * A window as cynod reports it (physical pixels). Titles of `other` windows are already blank. `w`/`h` are the outer size (what plugins
 * get as `bounds`); `cw`/`ch` are the client area's size, what a thumbnail shows: not passed to a plugin as such; it reaches one only as `thumbnail.state` `clamped` (min(slot, client size), DIP).
 * `extra` (API 1.29.0, `other` windows only) is the entry of the host's extra window classes the window matched, as the host sent it; it reaches a plugin
 * as `WindowInfo.windowClass` under the window-name rule (toWindowInfo).
 */
export type SnapWindow = { id: number; kind: WindowKind; title: string; character: string; x: number; y: number; w: number; h: number; cw?: number; ch?: number; minimized: boolean; extra?: string };
export type Snapshot = { windows: SnapWindow[]; active: number };
export type PxRect = { x: number; y: number; width: number; height: number };

const KEY_BYTES = 32;

/**
 * An opaque per-plugin identifier of a character: the first 32 hex characters of HMAC-SHA256(hostKey, `${pluginId}\n${name}`).
 * Stable for one plugin across windows and restarts (the host key is persisted); another plugin cannot match it to its own.
 */
export const characterKey = (hostKey: Buffer, pluginId: string, name: string): string =>
  createHmac('sha256', hostKey).update(`${pluginId}\n${name}`).digest('hex').slice(0, 32);

/** The host's secret for `characterKey`: 32 random bytes in `file` (mode 0600). A file of another length is replaced. */
export function loadHostKey(file: string): Buffer {
  try {
    const b = fs.readFileSync(file);
    if (b.length === KEY_BYTES) return b;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      // Locked or unreadable: never replace a key we could not read, and never stop the app. This session uses a key of its own
      // (names are keyed differently until the file can be read again). Only the error code is logged.
      console.warn(`os-key unreadable (${code ?? 'error'}); using a session key`);
      return randomBytes(KEY_BYTES);
    }
  }
  const key = randomBytes(KEY_BYTES);
  const tmp = `${file}.tmp`;
  try {
    try { fs.unlinkSync(tmp); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; } // a stale temp may have a wider mode
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try { fs.writeFileSync(fd, key); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
  } catch (e) {
    console.warn(`os-key not saved (${(e as NodeJS.ErrnoException).code ?? 'error'}); using a session key`);
  }
  return key;
}

export type ViewCtx = {
  pluginId: string;
  granted: Granted;
  hostKey: Buffer;
  /** The vault's characters by name, or null while unknown (then no `characterId` is given). */
  vault: ReadonlyMap<string, number> | null;
  /** The plugin provides services (`contributes.services`): the broker is a relay channel, so it gets no names. */
  providesServices: boolean;
  active: number;
  toDip: (r: PxRect) => Rect;
};

/**
 * Whether a plugin has a way to pass data on: a network host, a consumed service, a provided service (the broker relays to other
 * plugins, which may have a network), the AI or the account. It includes ai and account. The one predicate for
 * window names here and for the permission text (permtext.ts). `files` (API 1.1.0) is deliberately not a way out: the
 * user picks every file in a host dialog, so a plugin with it keeps `WindowInfo.character`, and its prompt line says a saved file can hold names.
 * `gameEvents` (API 1.2.0) is input, like `windowThumbnails`: it is not a way out either, so a plugin with it and none of the above keeps
 * `WindowInfo.character`; other players' names in its events follow this same predicate.
 * The window-name rule for chat (API 1.5.0): A plugin that can send data out gets chat only when it is built in, only from channels the user picked; other players' names in a line reach it, and it keeps them in its page.
 */
export const canSendOut = (g: Granted, providesServices: boolean): boolean => sendOutPaths(g, providesServices).length > 0;

/** One way out that `canSendOut` reads, by name (API 1.33.0 reports them to a provider, egress-attest.ts). */
export type SendOutPath = 'account' | 'ai' | 'network' | 'provides' | 'services';

/**
 * The ways out of `canSendOut`, by name and sorted: the one definition both read. `notAWayOut(iface)` drops a consumed interface from the `services` path
 * (API 1.33.0: an interface the called provider serves itself is not a way out relative to that provider); by default every consumed interface counts, which
 * is exactly `canSendOut`, and these five are exactly the 1.33.0 egress paths (egress-attest.ts).
 */
export function sendOutPaths(g: Granted, providesServices: boolean, notAWayOut: (iface: string) => boolean = () => false): SendOutPath[] {
  const out: SendOutPath[] = [];
  if (g.flags.account) out.push('account');
  if (g.flags.ai) out.push('ai');
  if (g.network.length > 0) out.push('network');
  if (providesServices) out.push('provides');
  if (Object.keys(g.services).some(i => !notAWayOut(i))) out.push('services');
  return out;
}

// The window-name rule. `character` only for a plugin that cannot send data out: no network host, no consumed service, no provided service
// (the services broker relays data to other plugins, which may have a network), and no `ai` or `account` permission (canSendOut above); `key` for every plugin, `client` windows only;
// `characterId` only for a vault character the grant allows. `login` and `other` windows carry no name and no key.
// `windowClass` (API 1.29.0) only on an `other` window and under the same rule as `character`: the classes name the user's other programs.
// It is cynod's matched entry, never the title.
export function toWindowInfo(w: SnapWindow, c: ViewCtx): WindowInfo {
  const info: WindowInfo = {
    id: w.id, kind: w.kind, key: null, active: w.id === c.active, minimized: w.minimized,
    bounds: c.toDip({ x: w.x, y: w.y, width: w.w, height: w.h }),
  };
  if (w.kind === 'other' && typeof w.extra === 'string' && w.extra !== '' && !canSendOut(c.granted, c.providesServices)) info.windowClass = w.extra;
  if (w.kind !== 'client' || w.character === '') return info;
  info.key = characterKey(c.hostKey, c.pluginId, w.character);
  if (!canSendOut(c.granted, c.providesServices)) info.character = w.character;
  const id = c.vault?.get(w.character);
  if (id !== undefined && c.granted.characters !== 'none' && (c.granted.characters === 'all' || c.granted.selected.includes(id))) info.characterId = id;
  return info;
}

/** Not at all without a subscriber; every 250 ms while a client is listed; every 2 s while none is. */
export const pollIntervalMs = (subscribers: number, clients: number): number => subscribers <= 0 ? 0 : clients > 0 ? 250 : 2000;

/**
 * Linux reports X11 coordinates in physical pixels; plugins get DIP. The display holding the rectangle's centre decides the scale
 * (a display's physical origin is its DIP origin times its scale factor); with no display, the rectangle is returned unscaled.
 */
export function pxToDipLinux(r: PxRect, displays: DisplayInfo[]): Rect {
  if (displays.length === 0) return { ...r };
  const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
  const phys = (d: DisplayInfo) => ({ x: d.bounds.x * d.scaleFactor, y: d.bounds.y * d.scaleFactor, w: d.bounds.width * d.scaleFactor, h: d.bounds.height * d.scaleFactor });
  const dist = (d: DisplayInfo) => { // 0 inside, else the distance from the centre to the display
    const p = phys(d);
    return Math.hypot(Math.max(p.x - cx, 0, cx - (p.x + p.w)), Math.max(p.y - cy, 0, cy - (p.y + p.h)));
  };
  const d = displays.reduce((best, x) => dist(x) < dist(best) ? x : best, displays[0]);
  const s = d.scaleFactor > 0 ? d.scaleFactor : 1;
  const p = phys(d);
  return {
    x: Math.round((r.x - p.x) / s + d.bounds.x), y: Math.round((r.y - p.y) / s + d.bounds.y),
    width: Math.round(r.width / s), height: Math.round(r.height / s),
  };
}

/**
 * The inverse of `pxToDipLinux`, for `windows.setBounds` (API 1.29.0): a DIP rectangle to X11 physical pixels. The display holding the rectangle's
 * centre (in DIP) decides the scale, as the centre in px does the other way; with no display, the rectangle is only rounded. A whole-DIP rectangle
 * comes back exactly through pxToDipLinux at any scale of 1 or more; the size is at least 1x1 px.
 */
export function dipToPxLinux(r: Rect, displays: DisplayInfo[]): PxRect {
  const size = (v: number) => Math.max(1, Math.round(v));
  if (displays.length === 0) return { x: Math.round(r.x), y: Math.round(r.y), width: size(r.width), height: size(r.height) };
  const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
  const dist = (d: DisplayInfo) => { const b = d.bounds; return Math.hypot(Math.max(b.x - cx, 0, cx - (b.x + b.width)), Math.max(b.y - cy, 0, cy - (b.y + b.height))); };
  const d = displays.reduce((best, x) => dist(x) < dist(best) ? x : best, displays[0]);
  const s = d.scaleFactor > 0 ? d.scaleFactor : 1;
  return {
    x: Math.round((r.x - d.bounds.x) * s + d.bounds.x * s), y: Math.round((r.y - d.bounds.y) * s + d.bounds.y * s),
    width: size(r.width * s), height: size(r.height * s),
  };
}
