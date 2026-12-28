package x11

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

func ip(v int) *int { return &v }

func item(id uint64, x, y, w, h int) BoundsItem {
	return BoundsItem{ID: id, X: ip(x), Y: ip(y), W: ip(w), H: ip(h)}
}

func TestCheckBoundsItems(t *testing.T) {
	require.NoError(t, CheckBoundsItems(nil))
	full := make([]BoundsItem, MaxBoundsItems)
	for i := range full {
		full[i] = item(uint64(i+1), 0, 0, 1, 1)
	}
	require.NoError(t, CheckBoundsItems(full))
	require.Equal(t, apperr.TooLarge, apperr.CodeOf(CheckBoundsItems(append(full, item(999, 0, 0, 1, 1)))))

	require.NoError(t, CheckBoundsItems([]BoundsItem{item(1, -32768, 32767, 32767, 32767)}))
	for name, bad := range map[string]BoundsItem{
		"x below the X11 range": item(1, -32769, 0, 10, 10),
		"x above it":            item(1, 32768, 0, 10, 10),
		"y below it":            item(1, 0, -32769, 10, 10),
		"y above it":            item(1, 0, 32768, 10, 10),
		"width 0":               item(1, 0, 0, 0, 10),
		"height 0":              item(1, 0, 0, 10, 0),
		"negative width":        item(1, 0, 0, -5, 10),
		"width above 32767":     item(1, 0, 0, 32768, 10),
		"height above 32767":    item(1, 0, 0, 10, 32768),
		"x missing":             {ID: 1, Y: ip(0), W: ip(1), H: ip(1)},
		"y missing":             {ID: 1, X: ip(0), W: ip(1), H: ip(1)},
		"w missing":             {ID: 1, X: ip(0), Y: ip(0), H: ip(1)},
		"h missing":             {ID: 1, X: ip(0), Y: ip(0), W: ip(1)},
	} {
		require.Equal(t, apperr.BadParams, apperr.CodeOf(CheckBoundsItems([]BoundsItem{bad})), name)
	}
	require.Equal(t, apperr.BadParams, apperr.CodeOf(CheckBoundsItems([]BoundsItem{item(7, 0, 0, 1, 1), item(7, 5, 5, 1, 1)})), "an id given twice")
}

func TestMoveRefusal(t *testing.T) {
	require.Empty(t, moveRefusal(WindowState{}))
	require.Equal(t, "minimized", moveRefusal(WindowState{Minimized: true}))
	require.Equal(t, "maximized", moveRefusal(WindowState{Maximized: true}))
	require.Equal(t, "maximized", moveRefusal(WindowState{FullScreen: true}), "full screen answers maximized")
	require.Equal(t, "minimized", moveRefusal(WindowState{Minimized: true, Maximized: true, FullScreen: true}), "a minimized window is minimized first")
}

// borderlessFullScreen is the Windows full-screen rule: IsZoomed is false for a full-screen game window (a WS_POPUP covering its
// monitor), so a caption-less window whose outer rectangle is its monitor's rcMonitor counts as full screen.
func TestBorderlessFullScreen(t *testing.T) {
	const (
		wsOverlappedWindow = 0x00CF0000 // WS_OVERLAPPEDWINDOW: caption, system menu, sizing frame, minimize and maximize boxes
		wsMaximize         = 0x01000000
		wsPopup            = 0x80000000
		wsVisible          = 0x10000000
		wsBorder           = 0x00800000 // the thin border half of WS_CAPTION, without the title bar
		wsDlgFrame         = 0x00400000 // the dialog frame half of WS_CAPTION: alone it is no title bar either
	)
	primary := rect{Left: 0, Top: 0, Right: 1920, Bottom: 1080}
	right := rect{Left: 1920, Top: -200, Right: 4480, Bottom: 1240} // a 2560x1440 monitor right of the primary, 200 px higher
	left := rect{Left: -2560, Top: 0, Right: 0, Bottom: 1440}       // a monitor left of the primary: negative coordinates
	for name, c := range map[string]struct {
		win, monitor rect
		style        uint32
		want         bool
	}{
		"windowed": {rect{100, 100, 1124, 868}, primary, wsOverlappedWindow | wsVisible, false},
		"maximized but captioned (frame outside)":           {rect{-8, -8, 1928, 1048}, primary, wsOverlappedWindow | wsMaximize | wsVisible, false},
		"borderless full screen, exact cover":               {primary, primary, wsPopup | wsVisible, true},
		"borderless, smaller than the monitor":              {rect{0, 0, 1920, 1079}, primary, wsPopup | wsVisible, false},
		"borderless, one pixel off the corner":              {rect{1, 0, 1921, 1080}, primary, wsPopup | wsVisible, false},
		"captioned window covering the monitor":             {primary, primary, wsOverlappedWindow | wsVisible, false},
		"thin border only, covering the monitor":            {primary, primary, wsPopup | wsBorder | wsVisible, true},
		"WS_DLGFRAME only, covering":                        {primary, primary, wsPopup | wsDlgFrame | wsVisible, true},
		"no style bits at all, covering":                    {primary, primary, 0, true},
		"second monitor, exact cover":                       {right, right, wsPopup | wsVisible, true},
		"monitor left of the primary, exact cover":          {left, left, wsPopup | wsVisible, true},
		"primary-sized window on the second monitor":        {primary, right, wsPopup | wsVisible, false},
		"second-monitor rectangle, nearest monitor primary": {right, primary, wsPopup | wsVisible, false},
	} {
		require.Equal(t, c.want, borderlessFullScreen(c.win, c.monitor, c.style), name)
	}
}

func TestNetWMState(t *testing.T) {
	for name, c := range map[string]struct {
		states          []string
		max, fullScreen bool
	}{
		"none":            {nil, false, false},
		"hidden only":     {[]string{"_NET_WM_STATE_HIDDEN"}, false, false},
		"maximized":       {[]string{"_NET_WM_STATE_MAXIMIZED_VERT", "_NET_WM_STATE_MAXIMIZED_HORZ"}, true, false},
		"vertically only": {[]string{"_NET_WM_STATE_MAXIMIZED_VERT"}, true, false},
		"across only":     {[]string{"_NET_WM_STATE_MAXIMIZED_HORZ"}, true, false},
		"full screen":     {[]string{"_NET_WM_STATE_FOCUSED", "_NET_WM_STATE_FULLSCREEN"}, false, true},
		"above":           {[]string{"_NET_WM_STATE_ABOVE"}, false, false},
	} {
		m, f := netWMState(c.states)
		require.Equal(t, c.max, m, name)
		require.Equal(t, c.fullScreen, f, name)
	}
}

// A window the snapshot measured with a frame (a reparenting window manager: openbox, KWin on X11) is placed by its frame's corner;
// one without (KWin on a Wayland session draws the decoration itself, so the X window is the client and nothing else) by the client's
// own corner, which is the rectangle the snapshot reported. Measured in the nested KWin: NorthWest put such a window one title bar low.
func TestMoveGravity(t *testing.T) {
	require.Equal(t, gravityNorthWest, moveGravity(Window{W: 402, H: 327, CW: 400, CH: 300}))
	require.Equal(t, gravityNorthWest, moveGravity(Window{W: 400, H: 327, CW: 400, CH: 300}), "a caption only")
	require.Equal(t, gravityStatic, moveGravity(Window{W: 400, H: 300, CW: 400, CH: 300}))
	require.Equal(t, 1, gravityNorthWest, "X11 NorthWestGravity")
	require.Equal(t, 10, gravityStatic, "X11 StaticGravity")
}

func TestClientSize(t *testing.T) {
	require.Equal(t, 790, clientSize(800, 810, 800), "the frame (10) comes off the asked outer size")
	require.Equal(t, 800, clientSize(800, 640, 640), "no frame")
	require.Equal(t, 1, clientSize(5, 40, 10), "never below 1")
	require.Equal(t, 800, clientSize(800, 600, 640), "a client larger than its frame counts as no frame")
}

type moveCall struct {
	id         uint64
	x, y, w, h int
}

func fakeMover(fail map[uint64]bool) (*[]moveCall, func(Window, int, int, int, int) error) {
	calls := &[]moveCall{}
	return calls, func(w Window, x, y, width, height int) error {
		*calls = append(*calls, moveCall{w.ID, x, y, width, height})
		if fail[w.ID] {
			return errors.New("refused by the system")
		}
		return nil
	}
}

func TestMoveListed(t *testing.T) {
	snap := Snapshot{Windows: []Window{
		{ID: 1, Kind: "client", Character: "A"},
		{ID: 2, Kind: "login"},
		{ID: 3, Kind: "client", Character: "B"},
		{ID: 4, Kind: "client", Character: "C"},
		{ID: 5, Kind: "client", Character: "D"},
		{ID: 6, Kind: "client", Character: "E"},
	}}
	states := map[uint64]WindowState{3: {Minimized: true}, 4: {Maximized: true}, 5: {FullScreen: true}}
	state := func(w Window) WindowState { return states[w.ID] }
	calls, move := fakeMover(map[uint64]bool{6: true})

	got, err := MoveListed(snap, []BoundsItem{
		item(2, 10, 20, 300, 200), item(99, 0, 0, 10, 10), item(1, -5, 7, 640, 480),
		item(3, 0, 0, 10, 10), item(4, 0, 0, 10, 10), item(5, 0, 0, 10, 10), item(6, 1, 1, 10, 10),
		item(0x100000000, 0, 0, 10, 10),
	}, state, move)
	require.NoError(t, err)
	require.Equal(t, []BoundsResult{
		{ID: 2, Moved: true},
		{ID: 99, Reason: "gone"},
		{ID: 1, Moved: true},
		{ID: 3, Reason: "minimized"},
		{ID: 4, Reason: "maximized"},
		{ID: 5, Reason: "maximized"},
		{ID: 6, Reason: "failed"},
		{ID: 0x100000000, Reason: "gone"},
	}, got, "one answer per item, in order; one window never fails the call")
	require.Equal(t, []moveCall{{2, 10, 20, 300, 200}, {1, -5, 7, 640, 480}, {6, 1, 1, 10, 10}}, *calls,
		"only the listed EVE windows that may move reach the system, with the asked outer rectangle")
}

// A listed "other" window refuses the whole call before any window moves, wherever it sits in the items.
func TestMoveListedRefusesOtherWindows(t *testing.T) {
	snap := Snapshot{Windows: []Window{{ID: 1, Kind: "client", Character: "A"}, {ID: 8, Kind: "other", Extra: "obs"}}}
	calls, move := fakeMover(nil)
	_, err := MoveListed(snap, []BoundsItem{item(1, 0, 0, 10, 10), item(8, 0, 0, 10, 10)}, func(Window) WindowState { return WindowState{} }, move)
	require.Equal(t, apperr.NotPermitted, apperr.CodeOf(err))
	require.Empty(t, *calls)
}

func TestMoveListedEmpty(t *testing.T) {
	calls, move := fakeMover(nil)
	got, err := MoveListed(Snapshot{}, nil, func(Window) WindowState { return WindowState{} }, move)
	require.NoError(t, err)
	raw, err := json.Marshal(got)
	require.NoError(t, err)
	require.Equal(t, "[]", string(raw))
	require.Empty(t, *calls)
}

// The wire shape the host reads: moved, and a reason only when the window was not moved.
func TestBoundsResultJSON(t *testing.T) {
	raw, err := json.Marshal([]BoundsResult{{ID: 1, Moved: true}, {ID: 2, Reason: "minimized"}})
	require.NoError(t, err)
	require.JSONEq(t, `[{"id":1,"moved":true},{"id":2,"moved":false,"reason":"minimized"}]`, string(raw))
	var in []BoundsItem
	require.NoError(t, json.Unmarshal([]byte(`[{"id":5,"x":-10,"y":20,"w":800,"h":600}]`), &in))
	require.Equal(t, []BoundsItem{item(5, -10, 20, 800, 600)}, in)
}
