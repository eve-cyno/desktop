//go:build linux

package x11

import (
	"log/slog"
	"slices"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
	"github.com/jezek/xgb/xproto"
	"github.com/jezek/xgbutil"
	"github.com/jezek/xgbutil/ewmh"
	"github.com/jezek/xgbutil/icccm"
	"github.com/jezek/xgbutil/xprop"
	"github.com/jezek/xgbutil/xwindow"
)

type Conn struct {
	X *xgbutil.XUtil
	// keycodes maps a keysym to the keycodes that produce it, read once at Connect and never written again, so
	// KeyDown needs no lock. A keyboard layout change after Connect is not seen.
	keycodes map[uint32][]xproto.Keycode
}

func Connect() (*Conn, error) {
	X, err := xgbutil.NewConn()
	if err != nil {
		return nil, err
	}
	c := &Conn{X: X, keycodes: map[uint32][]xproto.Keycode{}}
	// The keymap is a nicety for KeyDown: without it key state is reported as unavailable, nothing else breaks.
	if m, err := keymap(X); err == nil {
		c.keycodes = m
	} else {
		slog.Warn("x11 keymap unavailable; keys.down will report an error", "err", err)
	}
	return c, nil
}

func keymap(X *xgbutil.XUtil) (map[uint32][]xproto.Keycode, error) {
	setup := xproto.Setup(X.Conn())
	first, last := setup.MinKeycode, setup.MaxKeycode
	r, err := xproto.GetKeyboardMapping(X.Conn(), first, byte(last-first+1)).Reply()
	if err != nil {
		return nil, err
	}
	per := int(r.KeysymsPerKeycode)
	out := map[uint32][]xproto.Keycode{}
	if per == 0 {
		return out, nil
	}
	for i, sym := range r.Keysyms {
		if sym == 0 {
			continue
		}
		code := first + xproto.Keycode(i/per)
		if l := out[uint32(sym)]; len(l) == 0 || l[len(l)-1] != code {
			out[uint32(sym)] = append(out[uint32(sym)], code)
		}
	}
	return out, nil
}

// EnableDPIAwareness is a no-op on Linux: X11 coordinates are physical pixels already.
func EnableDPIAwareness() {}

// Snapshot lists the managed windows that Classify accepts, plus the active window id. The title is read from
// _NET_WM_NAME (WM_NAME as a fallback); a window without a readable class is skipped. Titles of "other" windows are
// dropped here, so they never leave the sidecar.
func (c *Conn) Snapshot(extra []string) (Snapshot, error) {
	ids, err := ewmh.ClientListGet(c.X)
	if err != nil {
		return Snapshot{}, err
	}
	out := Snapshot{Windows: []Window{}}
	for _, id := range ids {
		cls, err := icccm.WmClassGet(c.X, id)
		// The title is read only for a window whose class already matched (least access).
		if err != nil || cls == nil || !ClassMatches(cls.Class, cls.Instance, extra) {
			continue
		}
		title, err := ewmh.WmNameGet(c.X, id)
		if err != nil || title == "" {
			title, _ = icccm.WmNameGet(c.X, id)
		}
		m, ok := Classify(cls.Class, cls.Instance, title, extra)
		if !ok {
			continue
		}
		xw := xwindow.New(c.X, id)
		g, err := xw.DecorGeometry()
		if err != nil {
			continue // the window vanished between the list and the geometry
		}
		// The client area: the client window's own size, without the frame a reparenting window manager puts around it. That
		// window is what the X11 capture shows.
		cg, err := xw.Geometry()
		if err != nil {
			continue
		}
		w := Window{ID: uint64(id), Kind: m.Kind, Title: PublicTitle(m.Kind, title), Character: m.Character, Extra: m.Extra,
			Minimized: c.minimized(id), X: g.X(), Y: g.Y(), W: g.Width(), H: g.Height(), CW: cg.Width(), CH: cg.Height()}
		out.Windows = append(out.Windows, w)
	}
	if a, err := ewmh.ActiveWindowGet(c.X); err == nil {
		out.Active = uint64(a)
	}
	return out, nil
}

// minimized reads the ICCCM WM_STATE (IconicState). A window manager that sets no WM_STATE is judged by
// _NET_WM_STATE_HIDDEN instead. A window that is unfocused but not iconic is not minimized, even when the window
// manager also marks it hidden (an unfocused fullscreen Wine client).
func (c *Conn) minimized(id xproto.Window) bool {
	if st, err := icccm.WmStateGet(c.X, id); err == nil {
		return st.State == icccm.StateIconic
	}
	states, err := ewmh.WmStateGet(c.X, id)
	if err != nil {
		return false
	}
	return slices.Contains(states, "_NET_WM_STATE_HIDDEN")
}

// MoveState reads the state that decides whether a listed window may be moved: minimized as minimized() judges it, and the
// maximized and full-screen states of _NET_WM_STATE (a window without that property has neither).
func (c *Conn) MoveState(w Window) WindowState {
	id := xproto.Window(w.ID)
	s := WindowState{Minimized: c.minimized(id)}
	if states, err := ewmh.WmStateGet(c.X, id); err == nil {
		s.Maximized, s.FullScreen = netWMState(states)
	}
	return s
}

// MoveResize asks the window manager to put a listed window at the outer rectangle x, y, width, height (physical pixels, the
// rectangle Snapshot reports): an EWMH _NET_MOVERESIZE_WINDOW request to the root window with source 2 (a pager-like request, as for
// Focus). x, y is the corner moveGravity picks: the frame's (NorthWest) when the snapshot measured a frame, else the client's own
// (Static). The size asked is the client's, the outer size minus the frame that the snapshot measured (w.W-w.CW, w.H-w.CH). It
// carries no activation and no state change; the window manager may place the window elsewhere.
func (c *Conn) MoveResize(w Window, x, y, width, height int) error {
	return ewmh.MoveresizeWindowExtra(c.X, xproto.Window(w.ID), x, y, clientSize(width, w.W, w.CW), clientSize(height, w.H, w.CH),
		moveGravity(w), 2, true, true)
}

// Focus asks the window manager to activate the window; source 2 marks a pager-like request, which KWin and
// others honour without focus-stealing prevention.
func (c *Conn) Focus(id uint64) error {
	return ewmh.ActiveWindowReqExtra(c.X, xproto.Window(id), 2, 0, 0)
}

// Minimize sends the ICCCM WM_CHANGE_STATE request (IconicState) for a window to the root window, which is how a
// client asks its window manager to iconify it.
func (c *Conn) Minimize(id uint64) error {
	atom, err := xprop.Atm(c.X, "WM_CHANGE_STATE")
	if err != nil {
		return err
	}
	ev := xproto.ClientMessageEvent{
		Format: 32, Window: xproto.Window(id), Type: atom,
		Data: xproto.ClientMessageDataUnionData32New([]uint32{icccm.StateIconic, 0, 0, 0, 0}),
	}
	mask := xproto.EventMaskSubstructureRedirect | xproto.EventMaskSubstructureNotify
	return xproto.SendEventChecked(c.X.Conn(), false, c.X.RootWin(), uint32(mask), string(ev.Bytes())).Check()
}

// FocusOther activates a managed window that is not listed (the host returning focus to what the user was using).
// The id must be in _NET_CLIENT_LIST and must not be a listed window, so this never reaches an EVE client.
func (c *Conn) FocusOther(id uint64, extra []string) error {
	if id > 0xFFFFFFFF {
		return apperr.New(apperr.BadParams, "window id out of range")
	}
	ids, err := ewmh.ClientListGet(c.X)
	if err != nil {
		return err
	}
	if !slices.Contains(ids, xproto.Window(id)) {
		return apperr.New(apperr.NotPermitted, "not a managed window")
	}
	snap, err := c.Snapshot(extra)
	if err != nil {
		return err
	}
	if CheckListed(id, snap.Windows) == nil {
		return apperr.New(apperr.NotPermitted, "window is listed; use focus")
	}
	// Whatever its title, a window of an EVE class is never "other": refuse it here.
	if cls, err := icccm.WmClassGet(c.X, xproto.Window(id)); err == nil && cls != nil && (isEVEClass(cls.Class) || isEVEClass(cls.Instance)) {
		return apperr.New(apperr.NotPermitted, "window is an EVE client; use focus")
	}
	return c.Focus(id)
}

// KeyDown reports whether the key with this keysym is held right now (X11 QueryKeymap). It only reads the keyboard
// state: nothing is grabbed, sent or injected.
func (c *Conn) KeyDown(keysym uint32) (bool, error) {
	codes := c.keycodes[keysym]
	if len(codes) == 0 {
		return false, apperr.New(apperr.BadParams, "keysym is not on this keyboard")
	}
	r, err := xproto.QueryKeymap(c.X.Conn()).Reply()
	if err != nil {
		return false, err
	}
	for _, code := range codes {
		if r.Keys[code/8]&(1<<(code%8)) != 0 {
			return true, nil
		}
	}
	return false, nil
}

// ownWindow refuses (not_permitted) any window whose _NET_WM_PID is not parentPID: the host's own windows only. The caller has
// range-checked the id (CheckWindowID, once, in the RPC handler).
func (c *Conn) ownWindow(id uint64, parentPID int) (xproto.Window, error) {
	win := xproto.Window(id)
	pid, perr := ewmh.WmPidGet(c.X, win)
	if err := CheckOwnWindow(pid, perr == nil, parentPID); err != nil {
		return 0, err
	}
	return win, nil
}

// SetPinLayer gives a host window the pin layer type (on) or the normal type (off) under KWin, so that a pinned window stays above an
// active fullscreen client. It reports false and touches nothing when the window manager is not KWin; when that cannot be read it
// answers unavailable (the host asks again at the next pin). It refuses (not_permitted) any window whose _NET_WM_PID is not parentPID:
// the host's own windows only. KWin applies the type on a mapped window (measured), no remap; the host re-asserts keep-above afterwards,
// because KWin lays a window out on activation or a keep-above change, not on a type change.
func (c *Conn) SetPinLayer(id uint64, on bool, parentPID int) (bool, error) {
	win, err := c.ownWindow(id, parentPID)
	if err != nil {
		return false, err
	}
	kwin, err := c.isKWin()
	if err != nil {
		return false, apperr.New(apperr.Internal, "window manager name unreadable")
	}
	if !kwin {
		return false, nil
	}
	types := PinLayerTypes(on)
	atoms := make([]uint, 0, len(types))
	for _, t := range types {
		a, err := xprop.Atm(c.X, t)
		if err != nil {
			return false, err
		}
		atoms = append(atoms, uint(a))
	}
	if err := xprop.ChangeProp32(c.X, win, "_NET_WM_WINDOW_TYPE", "ATOM", atoms...); err != nil {
		return false, err
	}
	return true, nil
}

// isKWin reads the window manager's name through _NET_SUPPORTING_WM_CHECK and _NET_WM_NAME. A read error is an error, not "no".
func (c *Conn) isKWin() (bool, error) {
	check, err := ewmh.SupportingWmCheckGet(c.X, c.X.RootWin())
	if err != nil {
		return false, err
	}
	name, err := ewmh.WmNameGet(c.X, check)
	if err != nil {
		return false, err
	}
	return IsKWin(name), nil
}

// Position is a host window's origin in root coordinates and its size, in physical pixels.
func (c *Conn) Position(id uint64, parentPID int) (x, y, w, h int, err error) {
	win, err := c.ownWindow(id, parentPID)
	if err != nil {
		return 0, 0, 0, 0, err
	}
	r, err := xproto.TranslateCoordinates(c.X.Conn(), win, c.X.RootWin(), 0, 0).Reply()
	if err != nil {
		return 0, 0, 0, 0, err
	}
	g, err := xproto.GetGeometry(c.X.Conn(), xproto.Drawable(win)).Reply()
	if err != nil {
		return 0, 0, 0, 0, err
	}
	return int(r.DstX), int(r.DstY), int(g.Width), int(g.Height), nil
}

// MoveTo asks for a host window's new origin in root coordinates (physical pixels); the size is never touched. The host drives a title bar
// drag with it: Electron's own setBounds/setPosition drift in size at a fractional scale factor, and KWin re-places a window of the pin
// layer whenever its size changes.
func (c *Conn) MoveTo(id uint64, x, y, parentPID int) error {
	win, err := c.ownWindow(id, parentPID)
	if err != nil {
		return err
	}
	return xproto.ConfigureWindowChecked(c.X.Conn(), win, xproto.ConfigWindowX|xproto.ConfigWindowY, []uint32{uint32(int32(x)), uint32(int32(y))}).Check()
}
