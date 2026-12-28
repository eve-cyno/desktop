package x11

import (
	"strings"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

// Window types of the pin layer. Under KWin an active fullscreen client (EVE in "Fixed window" mode under Proton) is stacked above
// keep-above windows, but not above an on-screen-display window.
const (
	typeOSD    = "_KDE_NET_WM_WINDOW_TYPE_ON_SCREEN_DISPLAY"
	typeNormal = "_NET_WM_WINDOW_TYPE_NORMAL"
)

// PinLayerTypes is the _NET_WM_WINDOW_TYPE list of a pinned (on) or unpinned host window. The OSD type stands alone: measured under KWin 6
// with an Electron window, a second entry after it (NORMAL or NOTIFICATION) makes KWin ignore the OSD type.
func PinLayerTypes(on bool) []string {
	if on {
		return []string{typeOSD}
	}
	return []string{typeNormal}
}

// IsKWin reports whether the window manager name (_NET_WM_NAME of the _NET_SUPPORTING_WM_CHECK window) is KWin.
func IsKWin(wmName string) bool { return strings.EqualFold(strings.TrimSpace(wmName), "kwin") }

// CheckOwnWindow refuses a window that is not the host's own: its _NET_WM_PID must exist and equal cynod's parent process (the host).
func CheckOwnWindow(winPID uint, hasPID bool, parentPID int) error {
	if !hasPID || parentPID <= 1 || winPID != uint(parentPID) {
		return apperr.New(apperr.NotPermitted, "not a window of the host")
	}
	return nil
}

// CheckWindowID refuses an id outside the 32-bit X window id range.
func CheckWindowID(id uint64) error {
	if id == 0 || id > 0xFFFFFFFF {
		return apperr.New(apperr.BadParams, "window id out of range")
	}
	return nil
}

// CheckCoord refuses a window coordinate outside the 16-bit range X11 positions use.
func CheckCoord(v int) error {
	if v < -32768 || v > 32767 {
		return apperr.New(apperr.BadParams, "coordinate out of range")
	}
	return nil
}
