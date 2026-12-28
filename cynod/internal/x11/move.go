package x11

import (
	"log/slog"
	"slices"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

// MaxBoundsItems is the most windows one windows.setBounds call may name (the host's limit too).
const MaxBoundsItems = 64

// maxSize is the largest width or height asked: the 16-bit range X11 geometry uses, like CheckCoord's.
const maxSize = 32767

// BoundsItem is one window of a windows.setBounds call: a listed window id and its new outer rectangle in physical pixels, the
// window manager's frame and the caption included (the shape of Window's X, Y, W and H). Every field is required.
type BoundsItem struct {
	ID uint64 `json:"id"`
	X  *int   `json:"x"`
	Y  *int   `json:"y"`
	W  *int   `json:"w"`
	H  *int   `json:"h"`
}

// BoundsResult is what cynod did with one item. Moved is true when the move was asked of the system (the window manager on X11,
// SetWindowPos on Windows); whether the window got there is the host's to read back. Otherwise Reason says why nothing was asked:
// "minimized" or "maximized" (full screen too: a window's state is never changed), "gone" (the id is not listed) or "failed" (the
// system refused the request).
type BoundsResult struct {
	ID     uint64 `json:"id"`
	Moved  bool   `json:"moved"`
	Reason string `json:"reason,omitempty"`
}

// WindowState is the part of a window's state that decides whether it may be moved.
type WindowState struct{ Minimized, Maximized, FullScreen bool }

// moveRefusal is "" when a window in state s may be moved, else the item's reason: a minimized, maximized or full-screen window
// keeps its state and its place.
func moveRefusal(s WindowState) string {
	switch {
	case s.Minimized:
		return "minimized"
	case s.Maximized, s.FullScreen:
		return "maximized"
	}
	return ""
}

// rect is a Win32 RECT: the left, top, right and bottom edges in physical pixels (right and bottom exclusive).
type rect struct{ Left, Top, Right, Bottom int32 }

// wsCaption is WS_CAPTION (WS_BORDER | WS_DLGFRAME): a window has a title bar when both bits are set.
const wsCaption = 0x00C00000

// borderlessFullScreen is the Windows full-screen rule. Windows has no full-screen state, and IsZoomed is false for a full-screen
// game window (a WS_POPUP covering its monitor), so a window counts as full screen when it has no title bar (style lacks WS_CAPTION)
// and its outer rectangle win is exactly its monitor's rectangle (rcMonitor, the taskbar's area included). A captioned window
// covering the monitor is a normal window the user sized, and a borderless one smaller than its monitor is windowed.
func borderlessFullScreen(win, monitor rect, style uint32) bool {
	return style&wsCaption != wsCaption && win == monitor
}

// netWMState reads an EWMH _NET_WM_STATE list: maximized in either direction (a window maximized in one direction only, as some
// window managers mark a window tiled to a screen half, would lose that state when resized), and full screen.
func netWMState(states []string) (maximized, fullScreen bool) {
	maximized = slices.Contains(states, "_NET_WM_STATE_MAXIMIZED_VERT") || slices.Contains(states, "_NET_WM_STATE_MAXIMIZED_HORZ")
	return maximized, slices.Contains(states, "_NET_WM_STATE_FULLSCREEN")
}

// X11 window gravities of a _NET_MOVERESIZE_WINDOW request: with NorthWest, x and y are the frame's top-left corner; with Static,
// the client window's own.
const (
	gravityNorthWest = 1
	gravityStatic    = 10
)

// moveGravity places a window by the corner the snapshot reported as its outer rectangle's. A window measured with a frame (a
// reparenting window manager: openbox, KWin on X11) goes by its frame's corner. One measured without (outer size = client size: a
// window manager that does not reparent, such as KWin on a Wayland session, which draws the decoration itself) goes by the client's
// corner, which is what the snapshot reported; NorthWest would put it one title bar low (measured in a nested KWin).
func moveGravity(w Window) int {
	if w.W == w.CW && w.H == w.CH {
		return gravityStatic
	}
	return gravityNorthWest
}

// clientSize is the client width (or height) for an asked outer one, given the window's outer and client size from the snapshot:
// the frame comes off, and the result is never below 1. A client larger than its outer size counts as no frame.
func clientSize(outer, snapOuter, snapClient int) int {
	return max(1, outer-max(0, snapOuter-snapClient))
}

// CheckBoundsItems validates a windows.setBounds call before anything is read: at most MaxBoundsItems items (too_large), and each
// with x and y in the X11 16-bit range, a width and a height of 1-32767, and an id not given before (bad_params). An id that no
// listing could hold is not refused here: it is "gone" in its answer.
func CheckBoundsItems(items []BoundsItem) error {
	if len(items) > MaxBoundsItems {
		return apperr.New(apperr.TooLarge, "at most %d items", MaxBoundsItems)
	}
	seen := make(map[uint64]bool, len(items))
	for _, it := range items {
		if it.X == nil || it.Y == nil || it.W == nil || it.H == nil {
			return apperr.New(apperr.BadParams, "x, y, w and h are required")
		}
		if err := CheckCoord(*it.X); err != nil {
			return err
		}
		if err := CheckCoord(*it.Y); err != nil {
			return err
		}
		if *it.W < 1 || *it.H < 1 || *it.W > maxSize || *it.H > maxSize {
			return apperr.New(apperr.BadParams, "width and height must be 1-%d", maxSize)
		}
		if seen[it.ID] {
			return apperr.New(apperr.BadParams, "a window id is given twice")
		}
		seen[it.ID] = true
	}
	return nil
}

// MoveListed moves the items' windows that snap lists as EVE windows (client and login), each to its outer rectangle, and answers
// one result per item, in order: what happens to one window never fails the call. A listed "other" window among the items refuses
// the whole call (not_permitted) before any window moves. state reads a window's state at the time of the move; move asks the
// system for the new rectangle. It never activates, raises, minimizes or restores a window.
func MoveListed(snap Snapshot, items []BoundsItem, state func(Window) WindowState, move func(w Window, x, y, width, height int) error) ([]BoundsResult, error) {
	byID := make(map[uint64]Window, len(snap.Windows))
	for _, w := range snap.Windows {
		byID[w.ID] = w
	}
	for _, it := range items {
		if w, ok := byID[it.ID]; ok && w.Kind != "client" && w.Kind != "login" {
			return nil, apperr.New(apperr.NotPermitted, "only EVE windows are moved")
		}
	}
	out := make([]BoundsResult, 0, len(items))
	for _, it := range items {
		w, ok := byID[it.ID]
		if !ok {
			out = append(out, BoundsResult{ID: it.ID, Reason: "gone"})
			continue
		}
		if why := moveRefusal(state(w)); why != "" {
			out = append(out, BoundsResult{ID: it.ID, Reason: why})
			continue
		}
		if err := move(w, *it.X, *it.Y, *it.W, *it.H); err != nil {
			slog.Warn("windows.setBounds: the system refused a move", "err", err)
			out = append(out, BoundsResult{ID: it.ID, Reason: "failed"})
			continue
		}
		out = append(out, BoundsResult{ID: it.ID, Moved: true})
	}
	return out, nil
}
