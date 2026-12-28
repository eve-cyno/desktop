//go:build linux

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/jezek/xgb"
	"github.com/jezek/xgb/xproto"
	"github.com/jezek/xgb/xtest"
	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/rpc"
	"github.com/eve-cyno/desktop/cynod/internal/x11"
)

// requireOwnXvfb fails unless this test draws on the Xvfb that scripts/headless.sh started for it: it presses keys through
// XTEST, which must never reach a real desktop. The same proof as test.sh's: the Xvfb PID is alive, is Xvfb, and is the one
// named in the lock of DISPLAY.
func requireOwnXvfb(t *testing.T) {
	t.Helper()
	m := regexp.MustCompile(`^:(9[0-9]|1[0-9][0-9])$`).FindStringSubmatch(os.Getenv("DISPLAY"))
	pid := os.Getenv("EVECYNO_HEADLESS_XVFB_PID")
	require.True(t, os.Getenv("EVECYNO_HEADLESS") == "1" && m != nil && regexp.MustCompile(`^[0-9]+$`).MatchString(pid), "not under scripts/headless.sh")
	comm, err := os.ReadFile("/proc/" + pid + "/comm")
	require.NoError(t, err)
	require.Equal(t, "Xvfb", strings.TrimSpace(string(comm)))
	lock, err := os.ReadFile("/tmp/.X" + m[1] + "-lock")
	require.NoError(t, err)
	require.Equal(t, pid, strings.TrimSpace(string(lock)), "DISPLAY is not this run's Xvfb")
}

// The keypad grab end to end (hotkeys.keypadGrabs, the Grabber, hotkey.keypad), on the runner's Xvfb with presses injected
// through XTEST into a window of the test's own: with NumLock off a registered KP_5 chord (bare and with Control) does not fire
// and the key reaches the window; with NumLock on it fires once per press and the window does not get the key. A key another
// X client holds comes back "taken"; an empty set lets the key through again. Opt-in: test.sh keypad-grab sets
// CYNOD_XTEST_KEYPAD=1 under scripts/headless.sh only.
func TestKeypadGrab_XTEST(t *testing.T) {
	if os.Getenv("CYNOD_XTEST_KEYPAD") != "1" {
		t.Skip("opt-in: test.sh keypad-grab, under scripts/headless.sh")
	}
	requireOwnXvfb(t)

	// cynod's side: the real handlers, fed through a pipe; every line it writes is kept.
	out := &lockedBuf{}
	srv := rpc.NewServer(out)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	registerOS(ctx, srv, "app")
	pr, pw := io.Pipe()
	defer pw.Close()
	go func() { _ = srv.Serve(ctx, pr) }()
	nextID := 0
	call := func(params string) []x11.KeypadResult {
		t.Helper()
		nextID++
		id := nextID
		_, err := fmt.Fprintf(pw, `{"id":%d,"method":"hotkeys.keypadGrabs","params":%s}`+"\n", id, params)
		require.NoError(t, err)
		var got []x11.KeypadResult
		require.Eventually(t, func() bool {
			for _, l := range strings.Split(out.String(), "\n") {
				var r struct {
					ID     int `json:"id"`
					Result struct {
						Grabs []x11.KeypadResult `json:"grabs"`
					} `json:"result"`
				}
				if json.Unmarshal([]byte(l), &r) == nil && r.ID == id {
					got = r.Result.Grabs
					return true
				}
			}
			return false
		}, 5*time.Second, 10*time.Millisecond)
		return got
	}
	fired := func() []string {
		var ids []string
		for _, l := range strings.Split(out.String(), "\n") {
			var e struct {
				Event string `json:"event"`
				Data  struct {
					ID string `json:"id"`
				} `json:"data"`
			}
			if json.Unmarshal([]byte(l), &e) == nil && e.Event == "hotkey.keypad" {
				ids = append(ids, e.Data.ID)
			}
		}
		return ids
	}

	// The test's own X client: a focused window that records the key presses it receives, and XTEST to press keys.
	c, err := xgb.NewConn()
	require.NoError(t, err)
	defer c.Close()
	require.NoError(t, xtest.Init(c))
	setup := xproto.Setup(c)
	scr := setup.DefaultScreen(c)
	km, err := xproto.GetKeyboardMapping(c, setup.MinKeycode, byte(setup.MaxKeycode-setup.MinKeycode+1)).Reply()
	require.NoError(t, err)
	find := func(sym xproto.Keysym) xproto.Keycode {
		per := int(km.KeysymsPerKeycode)
		for i, s := range km.Keysyms {
			if s == sym {
				return xproto.Keycode(int(setup.MinKeycode) + i/per)
			}
		}
		t.Fatalf("no keycode for keysym %#x", sym)
		return 0
	}
	kp5, kp6, numLockKey, ctrl := find(0xffb5), find(0xffb6), find(0xff7f), find(0xffe3)
	mm, err := xproto.GetModifierMapping(c).Reply()
	require.NoError(t, err)
	rows := make([]byte, len(mm.Keycodes))
	for i, k := range mm.Keycodes {
		rows[i] = byte(k)
	}
	numLock := x11.ModifierOf(rows, int(mm.KeycodesPerModifier), []byte{byte(numLockKey)})
	require.NotZero(t, numLock, "Num_Lock is on no modifier")

	win, err := xproto.NewWindowId(c)
	require.NoError(t, err)
	xproto.CreateWindow(c, scr.RootDepth, win, scr.Root, 20, 20, 200, 200, 0, xproto.WindowClassInputOutput, scr.RootVisual,
		xproto.CwBackPixel|xproto.CwEventMask, []uint32{scr.WhitePixel, xproto.EventMaskKeyPress})
	xproto.MapWindow(c, win)
	c.Sync()
	time.Sleep(500 * time.Millisecond) // the window manager maps it
	xproto.SetInputFocus(c, xproto.InputFocusPointerRoot, win, xproto.TimeCurrentTime)
	c.Sync()
	presses := make(chan xproto.KeyPressEvent, 64)
	go func() {
		for {
			ev, err := c.WaitForEvent()
			if ev == nil && err == nil {
				return
			}
			if k, ok := ev.(xproto.KeyPressEvent); ok {
				presses <- k
			}
		}
	}()
	key := func(kc xproto.Keycode, down bool) {
		typ := byte(xproto.KeyPress)
		if !down {
			typ = xproto.KeyRelease
		}
		xtest.FakeInput(c, typ, byte(kc), 0, scr.Root, 0, 0, 0)
		c.Sync()
		time.Sleep(20 * time.Millisecond)
	}
	numLockOn := func() bool {
		r, err := xproto.QueryPointer(c, scr.Root).Reply()
		require.NoError(t, err)
		return r.Mask&numLock != 0
	}
	setNumLock := func(on bool) {
		if numLockOn() != on {
			key(numLockKey, true)
			key(numLockKey, false)
		}
		require.Eventually(t, func() bool { return numLockOn() == on }, 2*time.Second, 20*time.Millisecond)
	}
	// press presses kc (with Control when withCtrl), then reports what reached the window: whether kc did, and how many
	// hotkey.keypad events came in.
	press := func(kc xproto.Keycode, withCtrl bool) (reached bool, events int) {
		for len(presses) > 0 {
			<-presses
		}
		before := len(fired())
		if withCtrl {
			key(ctrl, true)
		}
		key(kc, true)
		key(kc, false)
		if withCtrl {
			key(ctrl, false)
		}
		time.Sleep(400 * time.Millisecond)
		for len(presses) > 0 {
			if p := <-presses; p.Detail == kc {
				reached = true
			}
		}
		return reached, len(fired()) - before
	}
	defer setNumLock(false)

	setNumLock(false)
	res := call(`{"grabs":[{"id":"n5","keysym":65461},{"id":"c5","keysym":65461,"ctrl":true}]}`)
	require.Equal(t, []x11.KeypadResult{{ID: "n5", OK: true}, {ID: "c5", OK: true}}, res)

	reached, events := press(kp5, false)
	require.True(t, reached, "NumLock off: KP_5 did not reach the focused window")
	require.Zero(t, events, "NumLock off: the chord fired")
	reached, events = press(kp5, true)
	require.True(t, reached, "NumLock off: Control+KP_5 did not reach the focused window")
	require.Zero(t, events, "NumLock off: the Control chord fired")

	setNumLock(true)
	reached, events = press(kp5, false)
	require.False(t, reached, "NumLock on: the window got the grabbed key")
	require.Equal(t, 1, events)
	reached, events = press(kp5, true)
	require.False(t, reached, "NumLock on: the window got the grabbed Control chord")
	require.Equal(t, 1, events)
	require.Equal(t, []string{"n5", "c5"}, fired())

	// Another X client holds KP_6 with NumLock: that chord is taken; the held ones stay.
	require.NoError(t, xproto.GrabKeyChecked(c, false, scr.Root, numLock, kp6, xproto.GrabModeAsync, xproto.GrabModeAsync).Check())
	res = call(`{"grabs":[{"id":"n5","keysym":65461},{"id":"c5","keysym":65461,"ctrl":true},{"id":"n6","keysym":65462}]}`)
	require.Equal(t, []x11.KeypadResult{{ID: "n5", OK: true}, {ID: "c5", OK: true}, {ID: "n6", Code: "taken"}}, res)
	require.NoError(t, xproto.UngrabKeyChecked(c, kp6, scr.Root, numLock).Check())

	// An empty set releases every grab: KP_5 with NumLock on reaches the window again.
	require.Equal(t, []x11.KeypadResult{}, call(`{"grabs":[]}`))
	reached, events = press(kp5, false)
	require.True(t, reached, "released: KP_5 did not reach the window")
	require.Zero(t, events)
}
