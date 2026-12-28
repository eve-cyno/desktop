// Package x11 lists EVE client windows (and other windows the host names) and asks the window manager to focus, minimize, move or resize one
// (EWMH, through XWayland on Wayland sessions). It never reads window pixels and never sends input.
package x11

import (
	"regexp"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

var eveTitle = regexp.MustCompile(`^EVE - (.+)$`)

// CharacterFromTitle returns the character of an EVE client title ("EVE - Name"), or "" for anything else
// (the character-selection screen is titled just "EVE").
func CharacterFromTitle(title string) string {
	if m := eveTitle.FindStringSubmatch(title); m != nil {
		return m[1]
	}
	return ""
}

// Window is one listed window. ID is an X11 window id on Linux and the low 32 bits of the HWND on Windows. Kind is
// "client", "login" or "other"; Character is set for clients only. Coordinates are physical pixels. X, Y, W and H are the
// outer rectangle (the window manager's frame and the caption included). CW and CH are the client area's size, which is
// all a thumbnail shows: GetClientRect on Windows, the client window's own geometry on X11 (0 for a minimized window on
// Windows). The host keeps CW and CH to itself. Extra is set for "other" windows only: the entry of the host's extra list
// that the window matched, as the host sent it (never the title, which an "other" window never carries).
type Window struct {
	ID        uint64 `json:"id"`
	Kind      string `json:"kind"`
	Title     string `json:"title"`
	Character string `json:"character"`
	X         int    `json:"x"`
	Y         int    `json:"y"`
	W         int    `json:"w"`
	H         int    `json:"h"`
	CW        int    `json:"cw"`
	CH        int    `json:"ch"`
	Minimized bool   `json:"minimized"`
	Extra     string `json:"extra,omitempty"`
}

// Snapshot is the listed windows plus the active window id (0 when none is active).
type Snapshot struct {
	Windows []Window `json:"windows"`
	Active  uint64   `json:"active"`
}

// CheckListed accepts only an id that the current window list contains and that fits the 32-bit X11 id space.
func CheckListed(id uint64, list []Window) error {
	if id > 0xFFFFFFFF {
		return apperr.New(apperr.BadParams, "window id out of range")
	}
	for _, w := range list {
		if w.ID == id {
			return nil
		}
	}
	return apperr.New(apperr.NotPermitted, "not a listed window")
}
