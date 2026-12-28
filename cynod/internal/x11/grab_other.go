//go:build !linux

package x11

import "github.com/eve-cyno/desktop/cynod/internal/apperr"

// Grabber exists on Linux only: Windows registers keypad chords with RegisterHotKey in the host.
type Grabber struct{}

func NewGrabber(func(id string)) (*Grabber, error) {
	return nil, apperr.New(apperr.Unsupported, "keypad grabs are X11 only")
}

func (g *Grabber) Set([]KeypadGrab) []KeypadResult { return nil }

func (g *Grabber) Close() {}

func (g *Grabber) Done() <-chan struct{} { return nil }
