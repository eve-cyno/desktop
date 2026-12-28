// Windows-only native calls through koffi (no compiled addon). DWM composes the thumbnail into our window:
// no EVE pixels enter this process, and rcSource is never set (no cropping). Nothing here sends input;
// SetForegroundWindow is only called from the host's handler of the user's own hotkey or click.
import koffi from 'koffi';

const dwm = koffi.load('dwmapi.dll');
const user32 = koffi.load('user32.dll');
import './win32-types'; // registers RECT and the packed DWM_THUMBNAIL_PROPERTIES
const DwmRegisterThumbnail = dwm.func('long __stdcall DwmRegisterThumbnail(intptr_t dest, intptr_t src, _Out_ intptr_t *id)');
const DwmUpdateThumbnailProperties = dwm.func('long __stdcall DwmUpdateThumbnailProperties(intptr_t id, const DWM_THUMBNAIL_PROPERTIES *props)');
const DwmUnregisterThumbnail = dwm.func('long __stdcall DwmUnregisterThumbnail(intptr_t id)');
const SetForegroundWindow = user32.func('int __stdcall SetForegroundWindow(intptr_t hwnd)');

const DWM_TNP_RECTDESTINATION = 0x1, DWM_TNP_OPACITY = 0x4, DWM_TNP_VISIBLE = 0x8, DWM_TNP_SOURCECLIENTAREAONLY = 0x10;

export type Rect = { left: number; top: number; right: number; bottom: number };

// getNativeWindowHandle() returns the HWND as a pointer-sized little-endian integer (8 bytes on x64, 4 on x86).
export const hwndOf = (buf: Buffer): bigint => (buf.length >= 8 ? buf.readBigInt64LE(0) : BigInt(buf.readInt32LE(0)));

const hresult = (hr: number) => `0x${(hr >>> 0).toString(16)}`;

// `opacity` is 0 to 255 (the caller turns the slot's 0.2 to 1 into it). DWM_TNP_RECTSOURCE is never in dwFlags: the whole window is shown.
function update(id: bigint, r: Rect, opacity: number) {
  const hr = DwmUpdateThumbnailProperties(id, {
    dwFlags: DWM_TNP_RECTDESTINATION | DWM_TNP_OPACITY | DWM_TNP_VISIBLE | DWM_TNP_SOURCECLIENTAREAONLY,
    rcDestination: r, rcSource: { left: 0, top: 0, right: 0, bottom: 0 }, opacity: Math.max(0, Math.min(255, Math.round(opacity))), fVisible: 1, fSourceClientAreaOnly: 1,
  });
  if (hr !== 0) throw new Error(`DwmUpdateThumbnailProperties ${hresult(hr)}`);
}

/** Shows the live thumbnail of `src` inside `dest` at `r` (client coordinates of `dest`, physical pixels) with `opacity` 0 to 255. */
export function dwmShow(dest: bigint, src: bigint, r: Rect, opacity: number): bigint {
  const out = [0n];
  const hr = DwmRegisterThumbnail(dest, src, out);
  if (hr !== 0) throw new Error(`DwmRegisterThumbnail ${hresult(hr)}`);
  try { update(out[0], r, opacity); } catch (e) { DwmUnregisterThumbnail(out[0]); throw e; }
  return out[0];
}

/** Moves an existing thumbnail to a new destination rectangle. */
export const dwmMove = (id: bigint, r: Rect, opacity: number) => update(id, r, opacity);

export const dwmHide = (id: bigint) => DwmUnregisterThumbnail(id);
/** The host carries 32-bit ids (cynod sends the low 32 bits of the HWND); Windows handles are sign-extended. */
export const hwndFromId = (id: number): bigint => BigInt.asIntN(32, BigInt(id));

/** False when Windows refuses (foreground lock): the caller logs it. Only for the user's own click or hotkey. */
export const focusWindow = (hwnd: bigint) => SetForegroundWindow(hwnd) !== 0;

const IsIconic = user32.func('int __stdcall IsIconic(intptr_t hwnd)');
const IsWindow = user32.func('int __stdcall IsWindow(intptr_t hwnd)');
// Async: a client that does not answer ("Not responding") must not block the host's thread.
const ShowWindowAsync = user32.func('int __stdcall ShowWindowAsync(intptr_t hwnd, int cmd)');
export const isIconic = (hwnd: bigint) => IsIconic(hwnd) !== 0;
export const isWindow = (hwnd: bigint) => IsWindow(hwnd) !== 0;
/** SW_RESTORE (9) for a minimized window the user asked to bring forward. */
export const showWindow = (hwnd: bigint, cmd: number) => { ShowWindowAsync(hwnd, cmd); };
/** What the window service needs, as one object (oswindows.ts NativeWindows). */
export const nativeWindows = { isIconic, isWindow, showWindow, focusWindow, hwndFromId };

// Global hotkey with MOD_NOREPEAT: one WM_HOTKEY per press, however long the keys are held.
const RegisterHotKey = user32.func('int __stdcall RegisterHotKey(intptr_t hwnd, int id, uint32 mods, uint32 vk)');
const UnregisterHotKey = user32.func('int __stdcall UnregisterHotKey(intptr_t hwnd, int id)');
const GetLastError = koffi.load('kernel32.dll').func('uint32 __stdcall GetLastError()');
export const WM_HOTKEY = 0x0312;
/** `mods` already carries MOD_NOREPEAT (chords.ts `win32Mods`). `error` is the Win32 last error read right after a failed call (1409 = hotkey already registered by another process). */
export function registerHotkey(hwnd: bigint, id: number, mods: number, vk: number): { ok: boolean; error?: number } {
  if (RegisterHotKey(hwnd, id, mods, vk) !== 0) return { ok: true };
  return { ok: false, error: GetLastError() };
}
export const unregisterHotkey = (hwnd: bigint, id: number) => UnregisterHotKey(hwnd, id) !== 0;

// The release mode of a hotkey (plugin API 1.29.0): after WM_HOTKEY the host reads the chord's own key until it is up. A read only: no
// hook, no input. Windows may answer 0 (up) when it does not let this process read the key, for example while an elevated window has
// the focus (UIPI); the binding then fires right after its press.
const GetAsyncKeyState = user32.func('short __stdcall GetAsyncKeyState(int vKey)');
/** Whether the virtual key is down now: the high bit of GetAsyncKeyState. */
export const keyDown = (vkey: number) => (GetAsyncKeyState(vkey) & 0x8000) !== 0;
