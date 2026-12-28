// The cynod window snapshot as the host uses it. Only kind === 'client' windows are EVE clients; 'login' is the
// character-selection screen and 'other' is a window class the user asked for. Logs carry window ids, never titles.
import type { Cynod } from './cynod';

/** `w`/`h`: the outer size; `cw`/`ch`: the client area's size. Both physical pixels; cw/ch are never sent to a plugin as such (`bounds` is the outer size); a plugin hears the client size only through `thumbnail.state` `clamped` (min(slot, client size), DIP). */
export type SnapshotWindow = {
  id: number; kind: 'client' | 'login' | 'other'; title: string; character: string;
  x: number; y: number; w: number; h: number; cw?: number; ch?: number; minimized: boolean;
};
export type WindowSnapshot = { windows: SnapshotWindow[]; active: number };

export const snapshotWindows = (cynod: Cynod, extra: string[] = [], timeoutMs?: number) =>
  cynod.call<WindowSnapshot>('windows.snapshot', { extra }, timeoutMs);
