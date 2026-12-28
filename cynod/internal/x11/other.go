//go:build !linux && !windows

package x11

import "github.com/eve-cyno/desktop/cynod/internal/apperr"

type Conn struct{}

func Connect() (*Conn, error) {
	return nil, apperr.New(apperr.Unsupported, "x11 is Linux only")
}

func (c *Conn) Snapshot(extra []string) (Snapshot, error) {
	return Snapshot{}, apperr.New(apperr.Unsupported, "x11 is Linux only")
}

func (c *Conn) Minimize(id uint64) error {
	return apperr.New(apperr.Unsupported, "x11 is Linux only")
}

func (c *Conn) FocusOther(id uint64, extra []string) error {
	return apperr.New(apperr.Unsupported, "x11 is Linux only")
}

// EnableDPIAwareness is a no-op outside Windows.
func EnableDPIAwareness() {}

func (c *Conn) Focus(id uint64) error {
	return apperr.New(apperr.Unsupported, "x11 is Linux only")
}

func (c *Conn) KeyDown(keysym uint32) (bool, error) {
	return false, apperr.New(apperr.Unsupported, "x11 is Linux only")
}

func (c *Conn) SetPinLayer(id uint64, on bool, parentPID int) (bool, error) {
	return false, apperr.New(apperr.Unsupported, "x11 is Linux only")
}

func (c *Conn) Position(id uint64, parentPID int) (int, int, int, int, error) {
	return 0, 0, 0, 0, apperr.New(apperr.Unsupported, "x11 is Linux only")
}

func (c *Conn) MoveTo(id uint64, x, y, parentPID int) error {
	return apperr.New(apperr.Unsupported, "x11 is Linux only")
}

func (c *Conn) MoveState(w Window) WindowState { return WindowState{} }

func (c *Conn) MoveResize(w Window, x, y, width, height int) error {
	return apperr.New(apperr.Unsupported, "x11 is Linux only")
}
