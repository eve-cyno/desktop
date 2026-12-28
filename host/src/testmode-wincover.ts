// Test builds only (testmode-*: never in the product package, selftest-packaging pins it). What covers a test window on Windows, for the
// INFO line of a frame wait that timed out (testmode-ui.ts `frameState`): whether our window is the foreground window, and which top-level
// window is at the centre and at four inset corners of our content rect. A window is named by its class and its process image base name,
// never by its title (titles can hold character names) and never by a path. The native probe loads user32 and kernel32 on first use, on
// Windows only; the formatting is pure and checked by selftest-windows with a fake probe.

export type CoverPoint = { x: number; y: number };
export type CoverKey = 'c' | 'tl' | 'tr' | 'bl' | 'br';
export type CoverPoints = Record<CoverKey, CoverPoint>;
/** Physical screen pixels throughout (WindowFromPoint's coordinates). Handles compare by their low 32 bits (Windows sign-extends them). */
export type CoverProbe = {
  foreground(): bigint;
  /** The top-level window at the point (0 when none). */
  rootAt(p: CoverPoint): bigint;
  pidOf(hwnd: bigint): number;
  classOf(hwnd: bigint): string;
  /** The full image path of the process, or null when it cannot be read (only its base name is ever reported). */
  exeOf(pid: number): string | null;
};
export type CoverReport = { fg: string; at: Record<CoverKey, string> };

const same = (a: bigint, b: bigint): boolean => BigInt.asUintN(32, a) === BigInt.asUintN(32, b);
/** Printable ASCII only, at most 64 characters: a foreign class name is data, not text to trust. */
const clean = (s: string): string => s.replace(/[^\x20-\x7e]/g, '?').slice(0, 64);
const baseName = (p: string): string => p.split(/[\\/]/).pop() ?? '';

/** `self` (our window), `own <class>` (another window of this process), `<class> (<image>)` (another app), or `none`. */
export function coverLabel(probe: CoverProbe, hwnd: bigint, ours: bigint, selfPid: number): string {
  if (hwnd === 0n) return 'none';
  if (same(hwnd, ours)) return 'self';
  const cls = clean(probe.classOf(hwnd)) || '?';
  const pid = probe.pidOf(hwnd);
  if (pid === selfPid) return `own ${cls}`;
  const exe = pid > 0 ? probe.exeOf(pid) : null;
  const name = exe ? clean(baseName(exe)) : '';
  return name ? `${cls} (${name})` : cls;
}

export function describeCover(probe: CoverProbe, ours: bigint, selfPid: number, points: CoverPoints): CoverReport {
  const at = {} as Record<CoverKey, string>;
  for (const k of ['c', 'tl', 'tr', 'bl', 'br'] as const) at[k] = coverLabel(probe, probe.rootAt(points[k]), ours, selfPid);
  return { fg: coverLabel(probe, probe.foreground(), ours, selfPid), at };
}

/** The content rect's centre and its corners moved `inset` px inwards (DIP in, DIP out: the caller converts to physical pixels). */
export function coverPointsOf(r: { x: number; y: number; width: number; height: number }, inset = 8): CoverPoints {
  const l = r.x + inset, t = r.y + inset, rr = r.x + r.width - 1 - inset, b = r.y + r.height - 1 - inset;
  return { c: { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }, tl: { x: l, y: t }, tr: { x: rr, y: t }, bl: { x: l, y: b }, br: { x: rr, y: b } };
}

let native: CoverProbe | undefined;
/**
 * The Win32 probe (koffi, as win32.ts). WindowFromPoint skips hidden windows and windows that let clicks through, so a click-through
 * overlay is not reported: the window under it is.
 */
export function win32CoverProbe(): CoverProbe {
  if (native) return native;
  const koffi = require('koffi') as typeof import('koffi');
  const user32 = koffi.load('user32.dll'), kernel32 = koffi.load('kernel32.dll');
  koffi.struct('EVECYNO_COVER_POINT', { x: 'int32', y: 'int32' });
  const WindowFromPoint = user32.func('intptr_t __stdcall WindowFromPoint(EVECYNO_COVER_POINT pt)');
  const GetAncestor = user32.func('intptr_t __stdcall GetAncestor(intptr_t hwnd, uint32 flags)');
  const GetForegroundWindow = user32.func('intptr_t __stdcall GetForegroundWindow()');
  const GetClassNameW = user32.func('int __stdcall GetClassNameW(intptr_t hwnd, void *buf, int max)');
  const GetWindowThreadProcessId = user32.func('uint32 __stdcall GetWindowThreadProcessId(intptr_t hwnd, _Out_ uint32 *pid)');
  const OpenProcess = kernel32.func('intptr_t __stdcall OpenProcess(uint32 access, int inherit, uint32 pid)');
  const QueryFullProcessImageNameW = kernel32.func('int __stdcall QueryFullProcessImageNameW(intptr_t process, uint32 flags, void *buf, _Inout_ uint32 *size)');
  const CloseHandle = kernel32.func('int __stdcall CloseHandle(intptr_t handle)');
  const GA_ROOT = 2, PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
  const big = (v: unknown): bigint => (typeof v === 'bigint' ? v : BigInt(v as number)); // koffi returns a pointer-sized integer as a number when it fits
  native = {
    foreground: () => big(GetForegroundWindow()),
    rootAt: p => { const h = big(WindowFromPoint({ x: Math.round(p.x), y: Math.round(p.y) })); return h === 0n ? 0n : big(GetAncestor(h, GA_ROOT)); },
    pidOf: h => { const pid = [0]; GetWindowThreadProcessId(h, pid); return pid[0]; },
    classOf: h => { const buf = Buffer.alloc(512); const n = GetClassNameW(h, buf, 256) as number; return n > 0 ? buf.toString('utf16le', 0, n * 2) : ''; },
    exeOf: pid => {
      const ph = big(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid));
      if (ph === 0n) return null; // another user's or an elevated process
      try {
        const buf = Buffer.alloc(2048), size = [1024];
        return QueryFullProcessImageNameW(ph, 0, buf, size) !== 0 ? buf.toString('utf16le', 0, size[0] * 2) : null;
      } finally { CloseHandle(ph); }
    },
  };
  return native;
}
