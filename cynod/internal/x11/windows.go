//go:build windows

package x11

import (
	"errors"
	"fmt"
	"sync"
	"syscall"
	"unsafe"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
	"golang.org/x/sys/windows"
)

// Conn has no state on Windows: every call enumerates the top-level windows again.
type Conn struct{}

var (
	user32               = windows.NewLazySystemDLL("user32.dll")
	procGetWindowTextW   = user32.NewProc("GetWindowTextW")
	procGetWindowTextLen = user32.NewProc("GetWindowTextLengthW")
	procGetWindowRect    = user32.NewProc("GetWindowRect")
	procGetClientRect    = user32.NewProc("GetClientRect")
	procIsIconic         = user32.NewProc("IsIconic")
	procIsZoomed         = user32.NewProc("IsZoomed")
	procSetWindowPos     = user32.NewProc("SetWindowPos")
	procShowWindowAsync  = user32.NewProc("ShowWindowAsync")
	procSetDpiContext    = user32.NewProc("SetProcessDpiAwarenessContext")
	procGetWindowLongW   = user32.NewProc("GetWindowLongW")
	procMonitorFromWin   = user32.NewProc("MonitorFromWindow")
	procGetMonitorInfoW  = user32.NewProc("GetMonitorInfoW")
)

func Connect() (*Conn, error) { return &Conn{}, nil }

func windowTitle(h windows.HWND) string {
	n, _, _ := procGetWindowTextLen.Call(uintptr(h))
	if n == 0 {
		return ""
	}
	buf := make([]uint16, n+1)
	got, _, _ := procGetWindowTextW.Call(uintptr(h), uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
	return windows.UTF16ToString(buf[:got])
}

// dpiPerMonitorV2 is DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 (-4).
const dpiPerMonitorV2 = ^uintptr(3)

// swMinimize is SW_MINIMIZE.
const swMinimize = 6

// swShowMinNoActive is SW_SHOWMINNOACTIVE: minimizes without activating another window.
const swShowMinNoActive = 7

// EnableDPIAwareness makes the process per-monitor DPI aware (v2), so window rectangles are physical pixels. Call it
// once, before any window call. An error (already set, or an older Windows) is ignored.
func EnableDPIAwareness() {
	// SetProcessDpiAwarenessContext is missing before Windows 10 1703; calling an absent LazyProc panics.
	if procSetDpiContext.Find() == nil {
		_, _, _ = procSetDpiContext.Call(dpiPerMonitorV2)
	}
}

// hwndOf sign-extends the 32-bit id back to a handle.
func hwndOf(id uint64) windows.HWND { return windows.HWND(uintptr(int32(uint32(id)))) }

// processImage returns the full path of the executable of the process pid. This is the host's only process access:
// the window's pid (GetWindowThreadProcessId, done by the caller), OpenProcess with PROCESS_QUERY_LIMITED_INFORMATION,
// QueryFullProcessImageNameW, CloseHandle. No memory and no command line is read.
func processImage(pid uint32) (string, error) {
	if pid == 0 {
		return "", errors.New("window has no process")
	}
	p, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return "", fmt.Errorf("open process: %w", err)
	}
	defer windows.CloseHandle(p)
	for size := uint32(windows.MAX_PATH * 4); ; size = 32768 {
		buf := make([]uint16, size)
		n := size
		err := windows.QueryFullProcessImageName(p, 0, &buf[0], &n)
		if err == nil {
			return windows.UTF16ToString(buf[:n]), nil
		}
		if !errors.Is(err, windows.ERROR_INSUFFICIENT_BUFFER) || size >= 32768 {
			return "", fmt.Errorf("query image: %w", err)
		}
	}
}

// enumMu serialises Snapshot: the EnumWindows callback is a process-wide syscall callback, so it writes through
// package variables that only one enumeration may own at a time.
var (
	enumMu    sync.Mutex
	enumOut   []Window
	enumExtra []string
	enumImage map[uint32]string // image by owner pid, cached per enumeration; "" = unreadable
	enumCB    = windows.NewCallback(func(h windows.HWND, _ uintptr) uintptr {
		if !windows.IsWindowVisible(h) {
			return 1
		}
		title := windowTitle(h)
		// Without extra images only an EVE-shaped title can be listed, so no other window's process is opened.
		if len(enumExtra) == 0 && !EVETitle(title) {
			return 1
		}
		var pid uint32
		_, _ = windows.GetWindowThreadProcessId(h, &pid)
		img, seen := enumImage[pid]
		if !seen {
			img, _ = processImage(pid)
			enumImage[pid] = img
		}
		if img == "" {
			return 1 // protected or gone process: not identifiable, so not listed
		}
		m, ok := ClassifyImage(img, title, enumExtra)
		if !ok {
			return 1
		}
		var r, cr rect
		if ok, _, _ := procGetWindowRect.Call(uintptr(h), uintptr(unsafe.Pointer(&r))); ok == 0 {
			return 1 // the window vanished between the enumeration and the rectangle
		}
		// The client area is what DWM paints (fSourceClientAreaOnly): the 1:1 limit compares with it, not with the outer rectangle,
		// which holds the invisible resize frame and the caption.
		if ok, _, _ := procGetClientRect.Call(uintptr(h), uintptr(unsafe.Pointer(&cr))); ok == 0 {
			return 1
		}
		iconic, _, _ := procIsIconic.Call(uintptr(h))
		w := Window{
			ID: uint64(uint32(h)), Kind: m.Kind, Character: m.Character, Extra: m.Extra, Minimized: iconic != 0,
			X: int(r.Left), Y: int(r.Top), W: int(r.Right - r.Left), H: int(r.Bottom - r.Top),
			CW: int(cr.Right - cr.Left), CH: int(cr.Bottom - cr.Top),
		}
		w.Title = PublicTitle(m.Kind, title)
		enumOut = append(enumOut, w)
		return 1
	})
)

// IDs are the low 32 bits of the HWND (Windows keeps handles 32-bit significant), so they stay far below 2^53 for
// JSON; the host sign-extends them back before calling the Win32 API.

// Snapshot lists the visible top-level windows of exefile.exe (by title rule) and of the extra images, plus the
// foreground window. It reads no pixels.
func (c *Conn) Snapshot(extra []string) (Snapshot, error) {
	enumMu.Lock()
	defer enumMu.Unlock()
	enumOut, enumExtra, enumImage = []Window{}, extra, map[uint32]string{}
	if err := windows.EnumWindows(enumCB, nil); err != nil && err != syscall.Errno(0) {
		return Snapshot{}, err
	}
	return Snapshot{Windows: enumOut, Active: uint64(uint32(windows.GetForegroundWindow()))}, nil
}

// Minimize minimizes a window through ShowWindowAsync, which posts the request so a hung client cannot block the handler.
// An inactive window gets SW_SHOWMINNOACTIVE (no other window is activated); the foreground window gets SW_MINIMIZE.
func (c *Conn) Minimize(id uint64) error {
	h := hwndOf(id)
	cmd := uintptr(swShowMinNoActive)
	if windows.GetForegroundWindow() == h {
		cmd = swMinimize
	}
	procShowWindowAsync.Call(uintptr(h), cmd)
	return nil
}

// SetWindowPos flags of MoveResize: keep the z-order (the window and its owner's), never activate, and post the request to the
// window's own thread, so a hung client cannot block the handler.
const (
	swpNoZOrder       = 0x0004
	swpNoActivate     = 0x0010
	swpNoOwnerZOrder  = 0x0200
	swpAsyncWindowPos = 0x4000
	swpMove           = swpNoZOrder | swpNoActivate | swpNoOwnerZOrder | swpAsyncWindowPos
)

// gwlStyle is GWL_STYLE (-16); monitorDefaultToNearest is MONITOR_DEFAULTTONEAREST.
const (
	gwlStyle                = ^uintptr(15)
	monitorDefaultToNearest = 2
)

// monitorInfo is MONITORINFO.
type monitorInfo struct {
	CbSize    uint32
	RcMonitor rect
	RcWork    rect
	DwFlags   uint32
}

// MoveState reads the state that decides whether a listed window may be moved: IsIconic (minimized), IsZoomed (maximized) and
// borderlessFullScreen (full screen: no caption, the outer rectangle is the rcMonitor of the window's nearest monitor). A rectangle
// or a monitor that cannot be read leaves FullScreen false, as IsZoomed answers false for a window that is gone.
func (c *Conn) MoveState(w Window) WindowState {
	h := hwndOf(w.ID)
	iconic, _, _ := procIsIconic.Call(uintptr(h))
	zoomed, _, _ := procIsZoomed.Call(uintptr(h))
	return WindowState{Minimized: iconic != 0, Maximized: zoomed != 0, FullScreen: fullScreen(h)}
}

// fullScreen reads the inputs of borderlessFullScreen for the window h: its style, its outer rectangle and its monitor's rectangle.
func fullScreen(h windows.HWND) bool {
	var win rect
	if ok, _, _ := procGetWindowRect.Call(uintptr(h), uintptr(unsafe.Pointer(&win))); ok == 0 {
		return false
	}
	mon, _, _ := procMonitorFromWin.Call(uintptr(h), monitorDefaultToNearest)
	if mon == 0 {
		return false
	}
	mi := monitorInfo{CbSize: uint32(unsafe.Sizeof(monitorInfo{}))}
	if ok, _, _ := procGetMonitorInfoW.Call(mon, uintptr(unsafe.Pointer(&mi))); ok == 0 {
		return false
	}
	style, _, _ := procGetWindowLongW.Call(uintptr(h), gwlStyle)
	return borderlessFullScreen(win, mi.RcMonitor, uint32(style))
}

// MoveResize puts a listed window at the outer rectangle x, y, width, height (physical pixels, the convention of GetWindowRect that
// Snapshot reads): SetWindowPos with SWP_NOZORDER, SWP_NOACTIVATE, SWP_NOOWNERZORDER and SWP_ASYNCWINDOWPOS. Nothing is activated or
// raised and the window's state is not changed. An elevated window refuses it (UIPI); the host reads the result back.
func (c *Conn) MoveResize(w Window, x, y, width, height int) error {
	ok, _, e := procSetWindowPos.Call(uintptr(hwndOf(w.ID)), 0, uintptr(x), uintptr(y), uintptr(width), uintptr(height), swpMove)
	if ok == 0 {
		return fmt.Errorf("SetWindowPos: %w", e)
	}
	return nil
}

// FocusOther is not done here on Windows: the host owns SetForegroundWindow.
func (c *Conn) FocusOther(id uint64, extra []string) error {
	return apperr.New(apperr.Unsupported, "focus runs in the host on Windows")
}

// Focus is not done here on Windows: SetForegroundWindow only works from the process the user just interacted with,
// so the host calls it in direct response to the user's hotkey or click.
func (c *Conn) Focus(id uint64) error {
	return apperr.New(apperr.Unsupported, "focus runs in the host on Windows")
}

// KeyDown is not used on Windows: the host registers the hotkey with MOD_NOREPEAT instead.
func (c *Conn) KeyDown(keysym uint32) (bool, error) {
	return false, apperr.New(apperr.Unsupported, "key state is read on Linux only")
}

// SetPinLayer is a KWin feature: on Windows the host's always-on-top is enough, so nothing is done.
func (c *Conn) SetPinLayer(id uint64, on bool, parentPID int) (bool, error) { return false, nil }

// Position and MoveTo serve the KWin pin layer's host-driven drag; Windows moves a frameless window natively.
func (c *Conn) Position(id uint64, parentPID int) (int, int, int, int, error) {
	return 0, 0, 0, 0, apperr.New(apperr.Unsupported, "window positions are read on Linux only")
}

func (c *Conn) MoveTo(id uint64, x, y, parentPID int) error {
	return apperr.New(apperr.Unsupported, "window moves are Linux only")
}
