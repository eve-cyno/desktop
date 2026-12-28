package x11

import (
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

const mod2 = 1 << 4 // where the default XKB keymaps put Num_Lock

// A keypad chord is grabbed only in states that hold the NumLock modifier: with CapsLock and ScrollLock (Mod5, as Chromium's
// own grab assumes) on or off, never without NumLock, so with NumLock off the key goes to the focused window.
func TestKeypadGrabMasks(t *testing.T) {
	require.Equal(t, []uint16{mod2, mod2 | maskLock, mod2 | maskMod5, mod2 | maskLock | maskMod5}, KeypadGrabMasks(0, mod2))
	ctrlAlt := KeypadChordMods(true, true, false)
	require.Equal(t, maskControl|maskMod1, ctrlAlt)
	got := KeypadGrabMasks(ctrlAlt, mod2)
	require.Len(t, got, 4)
	for _, m := range got {
		require.NotZero(t, m&mod2, "a mask without NumLock: %#x", m)
		require.Equal(t, ctrlAlt, m&(maskShift|maskControl|maskMod1), "the chord's own modifiers: %#x", m)
	}
	// NumLock on Mod5 (an odd keymap): the ScrollLock combinations fold into the NumLock ones.
	require.Equal(t, []uint16{maskMod5, maskMod5 | maskLock}, KeypadGrabMasks(0, maskMod5))
	// No modifier holds Num_Lock, or it sits on a chord modifier: nothing can tell NumLock on from off, so no grab.
	require.Nil(t, KeypadGrabMasks(0, 0))
	require.Nil(t, KeypadGrabMasks(0, maskShift))
	require.Nil(t, KeypadGrabMasks(0, mod2|maskLock))
}

func TestKeypadChordMods(t *testing.T) {
	require.Equal(t, uint16(0), KeypadChordMods(false, false, false))
	require.Equal(t, maskShift, KeypadChordMods(false, false, true))
	require.Equal(t, maskControl|maskMod1|maskShift, KeypadChordMods(true, true, true))
}

// ModifierOf reads GetModifierMapping's rows: 8 modifiers (Shift, Lock, Control, Mod1-Mod5) of perModifier keycodes each.
func TestModifierOf(t *testing.T) {
	per := 2
	rows := make([]byte, 8*per)
	rows[0], rows[1] = 50, 62 // Shift: Shift_L, Shift_R
	rows[2] = 66              // Lock: Caps_Lock
	rows[4*per] = 77          // Mod2: Num_Lock
	require.Equal(t, uint16(mod2), ModifierOf(rows, per, []byte{77}))
	require.Equal(t, maskShift, ModifierOf(rows, per, []byte{62}))
	require.Equal(t, uint16(0), ModifierOf(rows, per, []byte{90}))
	require.Equal(t, uint16(0), ModifierOf(rows, per, nil))
	require.Equal(t, uint16(0), ModifierOf(rows, per, []byte{0}), "a zero keycode is an empty slot, not a key")
	require.Equal(t, uint16(0), ModifierOf(rows[:3], per, []byte{77}), "a short reply is read as far as it goes")
}

// The keypad grab takes the keypad digits only: KP_0 to KP_9.
func TestKeypadGrabsCheck(t *testing.T) {
	ok := []KeypadGrab{{ID: "k1", Keysym: 0xffb0}, {ID: "k2", Keysym: 0xffb9, Ctrl: true}}
	require.NoError(t, CheckKeypadGrabs(ok))
	require.NoError(t, CheckKeypadGrabs(nil), "an empty set releases every grab")
	code := func(l []KeypadGrab) string { return apperr.CodeOf(CheckKeypadGrabs(l)) }
	for _, sym := range []uint32{0xffaf, 0xffba, 0xff9d, 0xff97, 0xffae, 0xffac, 0x35, 0xffc6} { // below, above, KP_Begin, KP_Up, KP_Decimal, KP_Separator, '5', F9
		require.Equal(t, apperr.BadParams, code([]KeypadGrab{{ID: "k", Keysym: sym}}), "%#x", sym)
	}
	require.Equal(t, apperr.BadParams, code([]KeypadGrab{{ID: "", Keysym: 0xffb5}}))
	require.Equal(t, apperr.BadParams, code([]KeypadGrab{{ID: "k", Keysym: 0xffb5}, {ID: "k", Keysym: 0xffb6}}))
	long := make([]KeypadGrab, MaxKeypadGrabs+1)
	for i := range long {
		long[i] = KeypadGrab{ID: string(rune('a'+i%26)) + string(rune('a'+i/26)), Keysym: 0xffb5}
	}
	require.Equal(t, apperr.BadParams, code(long))
	require.Equal(t, apperr.BadParams, code([]KeypadGrab{{ID: string(make([]byte, 129)), Keysym: 0xffb5}}))
}

// A KeyPress belongs to the grab of its keycode whose chord modifiers equal the event's (CapsLock, ScrollLock and NumLock
// aside); nothing else matches.
func TestKeypadMatch(t *testing.T) {
	held := map[string]keypadHeld{
		"bare":  {codes: []byte{84}, base: 0},
		"ctrl":  {codes: []byte{84}, base: maskControl},
		"eight": {codes: []byte{80}, base: 0},
	}
	require.Equal(t, "bare", keypadMatch(held, 84, mod2))
	require.Equal(t, "bare", keypadMatch(held, 84, mod2|maskLock|maskMod5))
	require.Equal(t, "ctrl", keypadMatch(held, 84, mod2|maskControl))
	require.Equal(t, "eight", keypadMatch(held, 80, mod2))
	require.Equal(t, "", keypadMatch(held, 84, mod2|maskShift), "Shift+KP_5 is no grab of ours")
	require.Equal(t, "", keypadMatch(held, 90, mod2))
}

// keymap builds a GetKeyboardMapping reply: one row of per keysyms per keycode from first on (0 is NoSymbol).
func fakeKeymap(first byte, per int, rows map[byte][]uint32) []uint32 {
	last := first
	for k := range rows {
		last = max(last, k)
	}
	out := make([]uint32, int(last-first+1)*per)
	for k, row := range rows {
		copy(out[int(k-first)*per:], row)
	}
	return out
}

// A keypad digit is grabbed only on a key whose first keysym (group 1, level 1) is a keypad keysym: the keypad itself. Layouts that
// put KP_ keysyms on other keys at higher levels (the Neo family: KP_0 on the space bar, KP_5 on `r`; cm(azerty): KP_5 on the top-row 5;
// am(eastern): KP_1 on the top-row 1) must not have those keys grabbed, as Electron's XKeysymToKeycode never did.
func TestKeypadKeycodes(t *testing.T) {
	const (
		kpBegin, kpInsert, kpEnd, kp0, kp1, kp5 = 0xff9d, 0xff9e, 0xff9c, 0xffb0, 0xffb1, 0xffb5
		numLockSym, space, r, R                 = 0xff7f, 0x20, 0x72, 0x52
		armenianFullStop                        = 0x1000589
	)
	us := fakeKeymap(8, 4, map[byte][]uint32{
		84: {kpBegin, kp5}, 90: {kpInsert, kp0}, 87: {kpEnd, kp1}, 27: {r, R}, 65: {space, space}, 77: {numLockSym, 0xfef9},
	})
	digits, numLock := KeypadKeycodes(us, 4, 8)
	require.Equal(t, map[uint32][]byte{kp5: {84}, kp0: {90}, kp1: {87}}, digits)
	require.Equal(t, []byte{77}, numLock)

	neo := fakeKeymap(8, 8, map[byte][]uint32{
		84: {kp5, kp5, 0, 0, kp5, kp5, 0, 0}, 90: {kp0, kp0, 0, 0, kp0, kp0, 0, 0}, // Neo's keypad: KP_ digits on level 1
		27: {r, R, 0, 0, 0, 0, kp5, 0}, 65: {space, space, 0, 0, space, 0, kp0, 0}, // `r` and the space bar carry KP_5 and KP_0 on level 4
		77: {numLockSym},
	})
	digits, _ = KeypadKeycodes(neo, 8, 8)
	require.Equal(t, map[uint32][]byte{kp5: {84}, kp0: {90}}, digits)

	cm := fakeKeymap(8, 4, map[byte][]uint32{84: {kpBegin, kp5}, 14: {0x28, kp5}}) // cm(azerty): `(` and KP_5 on the top-row 5
	digits, _ = KeypadKeycodes(cm, 4, 8)
	require.Equal(t, map[uint32][]byte{kp5: {84}}, digits)

	am := fakeKeymap(8, 4, map[byte][]uint32{87: {kpEnd, kp1}, 10: {armenianFullStop, kp1}}) // am(eastern): KP_1 on the top-row 1
	digits, _ = KeypadKeycodes(am, 4, 8)
	require.Equal(t, map[uint32][]byte{kp1: {87}}, digits)

	digits, numLock = KeypadKeycodes(nil, 0, 8)
	require.Empty(t, digits)
	require.Empty(t, numLock)
}
