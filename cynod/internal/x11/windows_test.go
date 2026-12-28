//go:build windows

package x11

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"unsafe"

	"github.com/stretchr/testify/require"
	"golang.org/x/sys/windows"
)

var (
	procCreateWindowExW  = user32.NewProc("CreateWindowExW")
	procDestroyWindow    = user32.NewProc("DestroyWindow")
	procShowWindow       = user32.NewProc("ShowWindow")
	procRegisterClassExW = user32.NewProc("RegisterClassExW")
	procDefWindowProcW   = user32.NewProc("DefWindowProcW")

	procGetProcessWindowStation   = user32.NewProc("GetProcessWindowStation")
	procGetUserObjectInformationW = user32.NewProc("GetUserObjectInformationW")

	procGetSystemMetrics      = user32.NewProc("GetSystemMetrics")
	procSystemParametersInfoW = user32.NewProc("SystemParametersInfoW")
)

// wndClassEx is WNDCLASSEXW.
type wndClassEx struct {
	Size       uint32
	Style      uint32
	WndProc    uintptr
	ClsExtra   int32
	WndExtra   int32
	Instance   windows.Handle
	Icon       windows.Handle
	Cursor     windows.Handle
	Background windows.Handle
	MenuName   *uint16
	ClassName  *uint16
	IconSm     windows.Handle
}

const (
	wsOverlappedWindow = 0x00CF0000 // a caption, a sizing frame and the system buttons: the outer rectangle is larger than the client
	wsPopup            = 0x80000000 // no caption and no frame: the shape of a full-screen game window
	wsExNoActivate     = 0x08000000 // never takes the focus from whatever the person running the tests is doing
	swShowNoActivate   = 4
	smCxScreen         = 0      // GetSystemMetrics: the primary monitor's width
	smCyScreen         = 1      // and its height
	spiGetWorkArea     = 0x0030 // SystemParametersInfoW: the primary monitor's work area (the taskbar left out)
)

// lockThread pins the test to its OS thread until its cleanups have run: a window belongs to the thread that made it, and
// DestroyWindow (a cleanup) refuses a window of another thread. A deferred UnlockOSThread would run before the cleanups.
func lockThread(t *testing.T) {
	runtime.LockOSThread()
	t.Cleanup(runtime.UnlockOSThread)
}

// testClass registers the window class of this test binary's own windows (a second registration is ERROR_CLASS_ALREADY_EXISTS) and
// returns its name and the module that owns it.
func testClass(t *testing.T) (*uint16, windows.Handle) {
	t.Helper()
	className, _ := windows.UTF16PtrFromString("EveCynoSnapshotTest")
	var inst windows.Handle
	require.NoError(t, windows.GetModuleHandleEx(0, nil, &inst))
	wc := wndClassEx{WndProc: procDefWindowProcW.Addr(), Instance: inst, ClassName: className}
	wc.Size = uint32(unsafe.Sizeof(wc))
	if r, _, e := procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc))); r == 0 && e != windows.ERROR_CLASS_ALREADY_EXISTS {
		t.Fatalf("RegisterClassExW: %v", e)
	}
	return className, inst
}

// outerRect is the window h's outer rectangle as GetWindowRect reads it.
func outerRect(t *testing.T, h uintptr) rect {
	t.Helper()
	var r rect
	ok, _, e := procGetWindowRect.Call(h, uintptr(unsafe.Pointer(&r)))
	require.NotZero(t, ok, "GetWindowRect: %v", e)
	return r
}

// seesDesktop says whether this process runs on the interactive window station. Over ssh it runs on a
// service station: a window can be made there, and nothing lists it, so a test of the list cannot run.
func seesDesktop(t *testing.T) bool {
	const uoiFlags, wsfVisible = 1, 1
	station, _, e := procGetProcessWindowStation.Call()
	require.NotZero(t, station, "GetProcessWindowStation: %v", e)
	var flags struct {
		Inherit, Reserved int32
		Flags             uint32
	}
	var needed uint32
	r, _, e := procGetUserObjectInformationW.Call(station, uoiFlags, uintptr(unsafe.Pointer(&flags)), unsafe.Sizeof(flags), uintptr(unsafe.Pointer(&needed)))
	require.NotZero(t, r, "GetUserObjectInformationW: %v", e)
	return flags.Flags&wsfVisible != 0
}

// ownWindow makes a framed, shown, never-activated window of this test's own and returns it with the image name that lists it as
// "other". The caller has locked its OS thread: the window belongs to the thread that made it.
func ownWindow(t *testing.T) (uintptr, string) {
	t.Helper()
	EnableDPIAwareness()
	exe, err := os.Executable()
	require.NoError(t, err)
	image := strings.TrimSuffix(filepath.Base(exe), filepath.Ext(exe))

	className, inst := testClass(t)
	title, _ := windows.UTF16PtrFromString("snapshot test")
	h, _, e := procCreateWindowExW.Call(wsExNoActivate, uintptr(unsafe.Pointer(className)), uintptr(unsafe.Pointer(title)), wsOverlappedWindow,
		40, 40, 640, 400, 0, 0, uintptr(inst), 0)
	if h == 0 {
		t.Fatalf("CreateWindowExW: %v", e)
	}
	t.Cleanup(func() { procDestroyWindow.Call(h) })
	procShowWindow.Call(h, swShowNoActivate)
	return h, image
}

// hiddenWindow makes a never-shown window of this test's own with the window style style at the outer rectangle r, and checks that
// it reads back there. Hidden is enough for MoveState: GetWindowRect, MonitorFromWindow and GetWindowLongW read a hidden window as a
// shown one, and nothing covers the screen of the person running the tests. The caller has called lockThread.
func hiddenWindow(t *testing.T, style uint32, r rect) uintptr {
	t.Helper()
	className, inst := testClass(t)
	title, _ := windows.UTF16PtrFromString("move state test")
	h, _, e := procCreateWindowExW.Call(wsExNoActivate, uintptr(unsafe.Pointer(className)), uintptr(unsafe.Pointer(title)), uintptr(style),
		uintptr(r.Left), uintptr(r.Top), uintptr(r.Right-r.Left), uintptr(r.Bottom-r.Top), 0, 0, uintptr(inst), 0)
	if h == 0 {
		t.Fatalf("CreateWindowExW: %v", e)
	}
	t.Cleanup(func() { procDestroyWindow.Call(h) })
	require.Equal(t, r, outerRect(t, h), "the window is made at its rectangle")
	return h
}

// placeAt puts the test's own window h at the outer rectangle r (synchronously: the window is the calling thread's) and checks that
// it reads back there.
func placeAt(t *testing.T, h uintptr, r rect) {
	t.Helper()
	ok, _, e := procSetWindowPos.Call(h, 0, uintptr(r.Left), uintptr(r.Top), uintptr(r.Right-r.Left), uintptr(r.Bottom-r.Top), swpNoZOrder|swpNoActivate)
	require.NotZero(t, ok, "SetWindowPos: %v", e)
	require.Equal(t, r, outerRect(t, h), "the window is moved to its rectangle")
}

// A framed window's snapshot entry carries the client area (GetClientRect) as cw/ch beside the outer rectangle (GetWindowRect)
// as w/h, and the JSON names them cw and ch. The window is this test's own: listed as "other" through its process image, never EVE,
// with that image name as its extra entry.
func TestSnapshot_ClientSize(t *testing.T) {
	if !seesDesktop(t) {
		t.Skip("no interactive desktop in this session; run it in one, as test.ps1 -Gui does")
	}
	lockThread(t) // the window belongs to the thread that made it
	h, image := ownWindow(t)

	var outer, client rect
	r, _, _ := procGetWindowRect.Call(h, uintptr(unsafe.Pointer(&outer)))
	require.NotZero(t, r)
	r, _, _ = procGetClientRect.Call(h, uintptr(unsafe.Pointer(&client)))
	require.NotZero(t, r)

	c, err := Connect()
	require.NoError(t, err)
	snap, err := c.Snapshot([]string{image})
	require.NoError(t, err)
	var got *Window
	for i := range snap.Windows {
		if snap.Windows[i].ID == uint64(uint32(h)) {
			got = &snap.Windows[i]
		}
	}
	require.NotNil(t, got, "the test's own window is listed")
	require.Equal(t, "other", got.Kind)
	require.Equal(t, image, got.Extra)
	require.Empty(t, got.Title)
	require.Equal(t, int(outer.Right-outer.Left), got.W)
	require.Equal(t, int(outer.Bottom-outer.Top), got.H)
	require.Equal(t, int(client.Right-client.Left), got.CW)
	require.Equal(t, int(client.Bottom-client.Top), got.CH)
	require.Less(t, got.CH, got.H, "the caption is outside the client area")
	require.LessOrEqual(t, got.CW, got.W)
	require.Positive(t, got.CW)

	raw, err := json.Marshal(got)
	require.NoError(t, err)
	var m map[string]any
	require.NoError(t, json.Unmarshal(raw, &m))
	require.EqualValues(t, got.CW, m["cw"])
	require.EqualValues(t, got.CH, m["ch"])
}

// MoveResize takes the outer rectangle in the convention of GetWindowRect (the invisible resize frame and the caption included), so
// a window asked to go to a rectangle reads back at it; a normal window has no state that refuses the move. The window is this
// test's own (SWP_ASYNCWINDOWPOS runs synchronously for a window of the calling thread).
func TestMoveResize_OwnWindow(t *testing.T) {
	if !seesDesktop(t) {
		t.Skip("no interactive desktop in this session; run it in one, as test.ps1 -Gui does")
	}
	lockThread(t)
	h, _ := ownWindow(t)
	c, err := Connect()
	require.NoError(t, err)
	w := Window{ID: uint64(uint32(h))}
	require.Equal(t, WindowState{}, c.MoveState(w))
	require.NoError(t, c.MoveResize(w, 120, 90, 700, 450))
	var outer rect
	r, _, _ := procGetWindowRect.Call(h, uintptr(unsafe.Pointer(&outer)))
	require.NotZero(t, r)
	require.Equal(t, rect{Left: 120, Top: 90, Right: 820, Bottom: 540}, outer)
}

// MoveState reads the inputs of the Windows full-screen rule from the window itself: GetWindowLongW(GWL_STYLE) for the caption,
// GetWindowRect for the outer rectangle, and MonitorFromWindow with GetMonitorInfoW (MONITORINFO's rcMonitor) for the monitor. A
// borderless (WS_POPUP) window exactly on its monitor is full screen; the same window one pixel short, a captioned window on the
// monitor's rectangle and a borderless one on the work area only are not. The monitor is the primary one, read through
// GetSystemMetrics and SystemParametersInfoW, so the expectations do not lean on the MONITORINFO layout under test.
func TestMoveState_BorderlessFullScreen(t *testing.T) {
	if !seesDesktop(t) {
		t.Skip("no interactive desktop in this session; run it in one, as test.ps1 -Gui does")
	}
	lockThread(t)
	EnableDPIAwareness() // before any measure: physical pixels, the convention of GetWindowRect
	cx, _, _ := procGetSystemMetrics.Call(smCxScreen)
	cy, _, _ := procGetSystemMetrics.Call(smCyScreen)
	require.NotZero(t, cx)
	require.NotZero(t, cy)
	monitor := rect{Right: int32(cx), Bottom: int32(cy)} // the primary monitor's top-left corner is (0, 0)
	var work rect
	ok, _, e := procSystemParametersInfoW.Call(spiGetWorkArea, 0, uintptr(unsafe.Pointer(&work)), 0)
	require.NotZero(t, ok, "SystemParametersInfoW(SPI_GETWORKAREA): %v", e)

	c, err := Connect()
	require.NoError(t, err)
	state := func(h uintptr) WindowState { return c.MoveState(Window{ID: uint64(uint32(h))}) }

	popup := hiddenWindow(t, wsPopup, monitor)
	require.Equal(t, WindowState{FullScreen: true}, state(popup), "a borderless window exactly on its monitor is full screen")

	short := monitor
	short.Bottom--
	placeAt(t, popup, short)
	require.Equal(t, WindowState{}, state(popup), "one pixel short of the monitor: windowed")

	framed := hiddenWindow(t, wsOverlappedWindow, monitor)
	require.Equal(t, WindowState{}, state(framed), "a captioned window on the monitor's rectangle: a normal window the user sized")

	if work == monitor {
		t.Log("the primary monitor's work area is the whole monitor (no visible taskbar): rcMonitor and rcWork are not told apart here")
		return
	}
	placeAt(t, popup, work)
	require.Equal(t, WindowState{}, state(popup), "a borderless window on the work area only: rcMonitor, not rcWork, is the monitor")
}
