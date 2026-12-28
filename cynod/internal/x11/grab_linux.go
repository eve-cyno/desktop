//go:build linux

package x11

import (
	"errors"
	"log/slog"
	"slices"
	"sync"

	"github.com/jezek/xgb"
	"github.com/jezek/xgb/xproto"
)

// Grabber holds the keypad chords' key grabs (keypad.go) on an X connection of its own: its event loop reads only the
// grabs' key events, and the window connection stays as it was. It grabs nothing until Set is called.
type Grabber struct {
	conn    *xgb.Conn
	root    xproto.Window
	onPress func(id string)

	mu        sync.Mutex
	held      map[string]keypadHeld // id -> what is grabbed
	done      chan struct{}
	closeOnce sync.Once
}

// NewGrabber opens the grab connection and starts its event loop: onPress gets the id of the grab each key press (an
// auto-repeat included) belongs to. It sends no input and reads no other key.
func NewGrabber(onPress func(id string)) (*Grabber, error) {
	conn, err := xgb.NewConn()
	if err != nil {
		return nil, err
	}
	g := &Grabber{conn: conn, root: xproto.Setup(conn).DefaultScreen(conn).Root, onPress: onPress, held: map[string]keypadHeld{}, done: make(chan struct{})}
	go g.loop()
	return g, nil
}

func (g *Grabber) loop() {
	defer close(g.done)
	for {
		ev, err := g.conn.WaitForEvent()
		if ev == nil && err == nil { // the connection is closed
			return
		}
		kp, ok := ev.(xproto.KeyPressEvent)
		if !ok {
			continue
		}
		g.mu.Lock()
		id := keypadMatch(g.held, byte(kp.Detail), kp.State)
		g.mu.Unlock()
		if id != "" {
			g.onPress(id)
		}
	}
}

// Done is closed when the event loop has ended: the connection is gone (Close, or the X server went away), and its grabs with it.
func (g *Grabber) Done() <-chan struct{} { return g.done }

// Close releases every grab and the connection, and waits for the event loop. A second call does nothing.
func (g *Grabber) Close() {
	g.closeOnce.Do(func() {
		g.mu.Lock()
		for id, h := range g.held {
			g.ungrab(h)
			delete(g.held, id)
		}
		g.mu.Unlock()
		g.conn.Close()
		<-g.done
	})
}

// Set makes the held grabs the list: a grab not in it is released, one in it is placed (or kept, when its keycode and
// modifiers are the same as held). The keyboard and modifier maps are read again on each call. One result per item, in order.
func (g *Grabber) Set(list []KeypadGrab) []KeypadResult {
	g.mu.Lock()
	defer g.mu.Unlock()
	codes, numLock, mapErr := g.maps()
	want := map[string]KeypadGrab{}
	for _, it := range list {
		want[it.ID] = it
	}
	for id, h := range g.held {
		it, ok := want[id]
		if !ok || mapErr != nil || !sameHeld(h, codes[it.Keysym], KeypadChordMods(it.Ctrl, it.Alt, it.Shift), numLock) {
			g.ungrab(h)
			delete(g.held, id)
		}
	}
	out := make([]KeypadResult, 0, len(list))
	type chord struct {
		sym  uint32
		base uint16
	}
	used := map[chord]bool{}
	for _, it := range list {
		base := KeypadChordMods(it.Ctrl, it.Alt, it.Shift)
		c := chord{it.Keysym, base}
		switch {
		case used[c]: // two ids of one set on one chord: the second would share (and on release end) the first's grab
			out = append(out, KeypadResult{ID: it.ID, Code: "taken"})
			continue
		case mapErr != nil:
			out = append(out, KeypadResult{ID: it.ID, Code: "internal"})
			continue
		}
		used[c] = true
		if _, ok := g.held[it.ID]; ok {
			out = append(out, KeypadResult{ID: it.ID, OK: true})
			continue
		}
		kc := codes[it.Keysym]
		masks := KeypadGrabMasks(base, numLock)
		switch {
		case len(kc) == 0:
			out = append(out, KeypadResult{ID: it.ID, Code: "no_key"})
			continue
		case len(masks) == 0:
			out = append(out, KeypadResult{ID: it.ID, Code: "unsupported"})
			continue
		}
		h := keypadHeld{codes: kc, base: base, masks: masks}
		if code := g.grab(h); code != "" {
			out = append(out, KeypadResult{ID: it.ID, Code: code})
			continue
		}
		g.held[it.ID] = h
		out = append(out, KeypadResult{ID: it.ID, OK: true})
	}
	return out
}

// sameHeld: h is what a grab of these keycodes, modifiers and NumLock modifier holds (so it is kept as it is).
func sameHeld(h keypadHeld, codes []byte, base, numLock uint16) bool {
	return h.base == base && slices.Equal(h.codes, codes) && slices.Equal(h.masks, KeypadGrabMasks(base, numLock))
}

// grab places every (keycode, state) of h, or none: on a refusal the states already placed are released. "taken" when
// another client holds one of them (BadAccess).
func (g *Grabber) grab(h keypadHeld) string {
	var done []keypadHeld
	for _, kc := range h.codes {
		for _, m := range h.masks {
			err := xproto.GrabKeyChecked(g.conn, false, g.root, m, xproto.Keycode(kc), xproto.GrabModeAsync, xproto.GrabModeAsync).Check()
			if err != nil {
				for _, d := range done {
					g.ungrab(d)
				}
				var access xproto.AccessError
				if errors.As(err, &access) {
					return "taken"
				}
				slog.Warn("keypad grab", "err", err)
				return "internal"
			}
			done = append(done, keypadHeld{codes: []byte{kc}, masks: []uint16{m}})
		}
	}
	return ""
}

func (g *Grabber) ungrab(h keypadHeld) {
	for _, kc := range h.codes {
		for _, m := range h.masks {
			_ = xproto.UngrabKeyChecked(g.conn, xproto.Keycode(kc), g.root, m).Check()
		}
	}
}

// maps reads the keycodes of the ten keypad digits and the mask of the modifier that holds Num_Lock (0 when none does).
func (g *Grabber) maps() (map[uint32][]byte, uint16, error) {
	setup := xproto.Setup(g.conn)
	first, last := setup.MinKeycode, setup.MaxKeycode
	km, err := xproto.GetKeyboardMapping(g.conn, first, byte(last-first+1)).Reply()
	if err != nil {
		return nil, 0, err
	}
	mm, err := xproto.GetModifierMapping(g.conn).Reply()
	if err != nil {
		return nil, 0, err
	}
	syms := make([]uint32, len(km.Keysyms))
	for i, k := range km.Keysyms {
		syms[i] = uint32(k)
	}
	codes, numLock := KeypadKeycodes(syms, int(km.KeysymsPerKeycode), byte(first))
	rows := make([]byte, len(mm.Keycodes))
	for i, k := range mm.Keycodes {
		rows[i] = byte(k)
	}
	return codes, ModifierOf(rows, int(mm.KeycodesPerModifier), numLock), nil
}
