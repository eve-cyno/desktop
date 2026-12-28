package x11

import (
	"slices"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

// Keypad chords (hotkeys.keypadGrabs): on X11 a chord on a keypad digit fires only with NumLock on
// and leaves the key to the focused window (EVE included) with NumLock off, as Windows does. Electron's grab holds a keycode
// in every lock state, so cynod grabs keypad chords itself, on the keycode, only in modifier states that hold the NumLock
// modifier. The pure parts live here (built everywhere and tested on every platform); the X connection is grab_linux.go.

// Modifier masks of the X core protocol (xproto.ModMask*).
const (
	maskShift   uint16 = 1 << 0
	maskLock    uint16 = 1 << 1 // CapsLock
	maskControl uint16 = 1 << 2
	maskMod1    uint16 = 1 << 3 // Alt, as Electron's grab reads it
	maskMod5    uint16 = 1 << 7 // ScrollLock, as Chromium's own grab assumes
	chordMods          = maskShift | maskControl | maskMod1
)

// MaxKeypadGrabs bounds one hotkeys.keypadGrabs set: ten keypad digits under eight modifier combinations is 80 chords.
const MaxKeypadGrabs = 128

const maxKeypadID = 128

// KeypadGrab is one keypad chord the host wants held: its id (the host's), the keypad digit's keysym (KP_0-KP_9) and its
// modifiers.
type KeypadGrab struct {
	ID     string `json:"id"`
	Keysym uint32 `json:"keysym"`
	Ctrl   bool   `json:"ctrl"`
	Alt    bool   `json:"alt"`
	Shift  bool   `json:"shift"`
}

// KeypadResult answers one KeypadGrab: ok, or a code: "taken" (another X client holds the key in one of the states),
// "no_key" (this keyboard has no such key), "unsupported" (no modifier holds Num_Lock), or "internal".
type KeypadResult struct {
	ID   string `json:"id"`
	OK   bool   `json:"ok"`
	Code string `json:"code,omitempty"`
}

// keypadHeld is what one grab holds: the keycodes of its keysym, the chord's modifiers and the states grabbed.
type keypadHeld struct {
	codes []byte
	base  uint16
	masks []uint16
}

// KeypadChordMods is the modifier state of a chord's own modifiers.
func KeypadChordMods(ctrl, alt, shift bool) uint16 {
	var m uint16
	if ctrl {
		m |= maskControl
	}
	if alt {
		m |= maskMod1
	}
	if shift {
		m |= maskShift
	}
	return m
}

// KeypadGrabMasks lists the modifier states a keypad chord is grabbed in: base plus the NumLock modifier, with and without
// CapsLock (Lock) and ScrollLock (Mod5), the lock combinations Chromium's grab covers. A state without NumLock is never among
// them, so with NumLock off the key is not grabbed. numLock 0 (no modifier holds Num_Lock), or a NumLock mask that is not a
// single modifier other than Shift, Lock, Control and Alt, gives none: NumLock on cannot then be told from off.
func KeypadGrabMasks(base, numLock uint16) []uint16 {
	if numLock == 0 || numLock&(numLock-1) != 0 || numLock&(chordMods|maskLock) != 0 {
		return nil
	}
	var out []uint16
	for _, x := range []uint16{0, maskLock, maskMod5, maskLock | maskMod5} {
		m := base | numLock | x
		if !slices.Contains(out, m) {
			out = append(out, m)
		}
	}
	return out
}

// ModifierOf returns the mask of the first modifier whose keycodes (a GetModifierMapping reply: 8 rows of perModifier
// keycodes, Shift, Lock, Control, Mod1-Mod5) hold one of codes, or 0.
func ModifierOf(rows []byte, perModifier int, codes []byte) uint16 {
	if perModifier <= 0 {
		return 0
	}
	for i, k := range rows {
		if k != 0 && i/perModifier < 8 && slices.Contains(codes, k) {
			return 1 << (i / perModifier)
		}
	}
	return 0
}

// KeypadKeycodes reads a GetKeyboardMapping reply (per keysyms for each keycode from first on): the keycodes of each keypad digit
// (KP_0-KP_9) and the keycodes that carry Num_Lock. A digit counts only on a key whose first keysym (group 1, level 1) is a keypad keysym
// (0xff80-0xffbd): the keypad itself. Layouts such as the Neo family (KP_0 on the space bar, KP_5 on `r`), cm(azerty) (KP_5 on the top-row
// 5) or am(eastern) (KP_1 on the top-row 1) carry KP_ keysyms on other keys at higher levels, and those keys are never grabbed.
func KeypadKeycodes(keysyms []uint32, per int, first byte) (digits map[uint32][]byte, numLock []byte) {
	digits = map[uint32][]byte{}
	if per <= 0 {
		return digits, nil
	}
	for row := 0; row*per < len(keysyms); row++ {
		syms := keysyms[row*per : min((row+1)*per, len(keysyms))]
		code := byte(int(first) + row)
		if slices.Contains(syms, keysymNumLock) {
			numLock = append(numLock, code)
		}
		if len(syms) == 0 || syms[0] < 0xff80 || syms[0] > 0xffbd {
			continue
		}
		for _, s := range syms {
			if IsKeypadDigit(s) && !slices.Contains(digits[s], code) {
				digits[s] = append(digits[s], code)
			}
		}
	}
	return digits, numLock
}

const keysymNumLock = 0xff7f

// IsKeypadDigit reports whether keysym is KP_0-KP_9.
func IsKeypadDigit(keysym uint32) bool { return keysym >= 0xffb0 && keysym <= 0xffb9 }

// CheckKeypadGrabs validates a hotkeys.keypadGrabs set: at most MaxKeypadGrabs, each with a unique id of 1-128 bytes and a
// keypad digit's keysym.
func CheckKeypadGrabs(l []KeypadGrab) error {
	if len(l) > MaxKeypadGrabs {
		return apperr.New(apperr.BadParams, "at most %d keypad grabs", MaxKeypadGrabs)
	}
	seen := map[string]bool{}
	for _, g := range l {
		if g.ID == "" || len(g.ID) > maxKeypadID {
			return apperr.New(apperr.BadParams, "a keypad grab needs an id of 1-%d bytes", maxKeypadID)
		}
		if seen[g.ID] {
			return apperr.New(apperr.BadParams, "duplicate keypad grab id")
		}
		seen[g.ID] = true
		if !IsKeypadDigit(g.Keysym) {
			return apperr.New(apperr.BadParams, "a keypad grab takes KP_0-KP_9 only")
		}
	}
	return nil
}

// keypadMatch is the id of the grab a KeyPress of code in state belongs to: its keycode, and the chord's own modifiers equal
// to the event's (the lock modifiers aside), or "".
func keypadMatch(held map[string]keypadHeld, code byte, state uint16) string {
	for id, h := range held {
		if state&chordMods == h.base && slices.Contains(h.codes, code) {
			return id
		}
	}
	return ""
}
