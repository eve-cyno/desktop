//go:build linux

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jezek/xgb/xproto"
	"github.com/jezek/xgbutil/ewmh"
	"github.com/jezek/xgbutil/icccm"
	"github.com/jezek/xgbutil/xwindow"
	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
	"github.com/eve-cyno/desktop/cynod/internal/rpc"
	"github.com/eve-cyno/desktop/cynod/internal/x11"
)

// requireNestedKWin fails unless this test runs inside a nested KWin started for the XWayland move measurement: the Wayland socket is named as scripts/kwin-wayland.sh names it (evecyno-kw-<pid>), XDG_RUNTIME_DIR
// is a private one (never /run/user/...), and Xwayland gives an X display.
func requireNestedKWin(t *testing.T) {
	t.Helper()
	require.Regexp(t, `^evecyno-kw-[0-9]+$`, os.Getenv("WAYLAND_DISPLAY"), "not inside the nested KWin")
	rt := os.Getenv("XDG_RUNTIME_DIR")
	require.True(t, rt != "" && !strings.HasPrefix(rt, "/run/user/"), "XDG_RUNTIME_DIR is not the nested run's")
	require.NotEmpty(t, os.Getenv("DISPLAY"))
}

// osServer serves registerOS on a pipe and returns a caller: one request, its raw result and its error code ("" for none).
func osServer(t *testing.T) func(method string, params any) (json.RawMessage, string) {
	out := &lockedBuf{}
	srv := rpc.NewServer(out)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	registerOS(ctx, srv, "app")
	pr, pw := io.Pipe()
	t.Cleanup(func() { _ = pw.Close() })
	go func() { _ = srv.Serve(ctx, pr) }()
	next := 0
	return func(method string, params any) (json.RawMessage, string) {
		t.Helper()
		next++
		id := next
		line, err := json.Marshal(map[string]any{"id": id, "method": method, "params": params})
		require.NoError(t, err)
		_, err = pw.Write(append(line, '\n'))
		require.NoError(t, err)
		for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
			for _, l := range strings.Split(out.String(), "\n") {
				var r struct {
					ID     int             `json:"id"`
					Result json.RawMessage `json:"result"`
					Error  *struct {
						Code string `json:"code"`
					} `json:"error"`
				}
				if json.Unmarshal([]byte(l), &r) == nil && r.ID == id {
					if r.Error != nil {
						return nil, r.Error.Code
					}
					return r.Result, ""
				}
			}
		}
		t.Fatalf("%s: no answer", method)
		return nil, ""
	}
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	for deadline := time.Now().Add(5 * time.Second); !cond(); time.Sleep(50 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("timed out: %s", what)
		}
	}
}

// windows.setBounds end to end on X11: the real handlers, a real window manager and two windows of the test's own, an EVE-shaped one
// and an "other" one. The EVE window moves to the asked outer rectangle; an unlisted id is gone; a listed "other" window refuses the
// call; a maximized and a minimized window stay as they are. It runs only on a display of its own: the Xvfb and openbox of
// scripts/headless.sh (test.sh --headless runs go-test there; skipped everywhere else), or the nested KWin of the move measurement
// (CYNOD_MOVE_NESTED=1). It moves, maps and changes no window it did not make.
func TestSetBounds_X11(t *testing.T) {
	switch {
	case os.Getenv("CYNOD_MOVE_NESTED") == "1":
		requireNestedKWin(t)
	case os.Getenv("EVECYNO_HEADLESS") == "1":
		requireOwnXvfb(t)
	default:
		t.Skip("needs a display of its own: test.sh --headless (scripts/headless.sh) or the nested KWin measurement")
	}
	call := osServer(t)
	conn, err := x11.Connect()
	require.NoError(t, err)
	X := conn.X
	wm := "?"
	if check, err := ewmh.SupportingWmCheckGet(X, X.RootWin()); err == nil {
		wm, _ = ewmh.WmNameGet(X, check)
	}

	mk := func(class, title string) *xwindow.Window {
		w, err := xwindow.Generate(X)
		require.NoError(t, err)
		require.NoError(t, w.CreateChecked(X.RootWin(), 40, 50, 400, 300, 0))
		t.Cleanup(w.Destroy)
		require.NoError(t, icccm.WmClassSet(X, w.Id, &icccm.WmClass{Instance: class, Class: class}))
		require.NoError(t, ewmh.WmNameSet(X, w.Id, title))
		require.NoError(t, icccm.WmNameSet(X, w.Id, title))
		w.Map()
		return w
	}
	find := func(extra []string, id xproto.Window) (x11.Window, bool) {
		raw, code := call("windows.snapshot", map[string]any{"extra": extra})
		require.Empty(t, code)
		var s x11.Snapshot
		require.NoError(t, json.Unmarshal(raw, &s))
		for _, w := range s.Windows {
			if w.ID == uint64(id) {
				return w, true
			}
		}
		return x11.Window{}, false
	}
	setBounds := func(extra []string, items ...map[string]any) (json.RawMessage, string) {
		return call("windows.setBounds", map[string]any{"items": items, "extra": extra})
	}
	rect := func(w x11.Window) string { return fmt.Sprintf("%dx%d+%d+%d", w.W, w.H, w.X, w.Y) }

	eve := mk("steam_app_8500", "EVE - Cynod Move Test")
	other := mk("evecyno-other", "a title that never leaves cynod")
	var w0 x11.Window
	waitFor(t, "the window manager lists the EVE window", func() bool {
		w, ok := find(nil, eve.Id)
		w0 = w
		return ok && w.Kind == "client" && w.W > 0
	})
	waitFor(t, "the other window is listed with its entry", func() bool {
		w, ok := find([]string{"evecyno-other"}, other.Id)
		return ok && w.Kind == "other" && w.Extra == "evecyno-other" && w.Title == ""
	})

	// The move: outer rectangle in, outer rectangle back; the "other" window is not listed without its entry, so it is gone.
	tx, ty, tw, th := 321, 203, w0.W+40, w0.H+30
	raw, code := setBounds(nil,
		map[string]any{"id": w0.ID, "x": tx, "y": ty, "w": tw, "h": th},
		map[string]any{"id": uint64(other.Id), "x": 0, "y": 0, "w": 100, "h": 100})
	require.Empty(t, code)
	require.JSONEq(t, fmt.Sprintf(`[{"id":%d,"moved":true},{"id":%d,"moved":false,"reason":"gone"}]`, w0.ID, other.Id), string(raw))
	var w1 x11.Window
	at := func() bool { w1, _ = find(nil, eve.Id); return w1.X == tx && w1.Y == ty && w1.W == tw && w1.H == th }
	for deadline := time.Now().Add(3 * time.Second); !at() && time.Now().Before(deadline); time.Sleep(50 * time.Millisecond) {
	}
	t.Logf("MOVE-MEASURE wm=%q session=%q before=%s target=%dx%d+%d+%d after=%s frame=%dx%d", wm, os.Getenv("WAYLAND_DISPLAY"),
		rect(w0), tw, th, tx, ty, rect(w1), w0.W-w0.CW, w0.H-w0.CH)
	require.Equal(t, fmt.Sprintf("%dx%d+%d+%d", tw, th, tx, ty), rect(w1), "the window manager put the frame at the asked outer rectangle")

	// A listed "other" window refuses the whole call: nothing moves, the EVE window included.
	_, code = setBounds([]string{"evecyno-other"},
		map[string]any{"id": w0.ID, "x": 10, "y": 10, "w": tw, "h": th},
		map[string]any{"id": uint64(other.Id), "x": 0, "y": 0, "w": 100, "h": 100})
	require.Equal(t, apperr.NotPermitted, code)
	time.Sleep(300 * time.Millisecond)
	still, _ := find(nil, eve.Id)
	require.Equal(t, rect(w1), rect(still), "a refused call moves nothing")

	// Maximized: skipped, and the window stays maximized where the window manager put it.
	require.NoError(t, ewmh.WmStateReqExtra(X, eve.Id, ewmh.StateAdd, "_NET_WM_STATE_MAXIMIZED_VERT", "_NET_WM_STATE_MAXIMIZED_HORZ", 2))
	maximized := func() bool {
		st, _ := ewmh.WmStateGet(X, eve.Id)
		return strings.Contains(strings.Join(st, " "), "_NET_WM_STATE_MAXIMIZED_VERT") && strings.Contains(strings.Join(st, " "), "_NET_WM_STATE_MAXIMIZED_HORZ")
	}
	waitFor(t, "the window manager maximizes the EVE window", maximized)
	time.Sleep(200 * time.Millisecond)
	wMax, _ := find(nil, eve.Id)
	raw, code = setBounds(nil, map[string]any{"id": w0.ID, "x": tx, "y": ty, "w": tw, "h": th})
	require.Empty(t, code)
	require.JSONEq(t, fmt.Sprintf(`[{"id":%d,"moved":false,"reason":"maximized"}]`, w0.ID), string(raw))
	time.Sleep(300 * time.Millisecond)
	still, _ = find(nil, eve.Id)
	require.Equal(t, rect(wMax), rect(still))
	require.True(t, maximized(), "the state is never changed")

	// Minimized: skipped too (minimized comes first).
	_, code = call("windows.minimize", map[string]any{"ids": []uint64{w0.ID}})
	require.Empty(t, code)
	waitFor(t, "the window manager minimizes the EVE window", func() bool { w, _ := find(nil, eve.Id); return w.Minimized })
	raw, code = setBounds(nil, map[string]any{"id": w0.ID, "x": tx, "y": ty, "w": tw, "h": th})
	require.Empty(t, code)
	require.JSONEq(t, fmt.Sprintf(`[{"id":%d,"moved":false,"reason":"minimized"}]`, w0.ID), string(raw))
	w, _ := find(nil, eve.Id)
	require.True(t, w.Minimized, "the state is never changed")
}
