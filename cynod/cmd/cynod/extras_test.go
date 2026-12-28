package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
	"github.com/eve-cyno/desktop/cynod/internal/broker"
	"github.com/eve-cyno/desktop/cynod/internal/portal"
	"github.com/eve-cyno/desktop/cynod/internal/rpc"
	"github.com/eve-cyno/desktop/cynod/internal/x11"
)

func TestWatchInterval(t *testing.T) {
	d, err := watchInterval(0)
	require.NoError(t, err)
	require.Zero(t, d)
	d, err = watchInterval(250)
	require.NoError(t, err)
	require.Equal(t, 250*time.Millisecond, d)
	for _, bad := range []int{-1, 1, 49, 60_001} {
		_, err = watchInterval(bad)
		require.Equal(t, apperr.BadParams, apperr.CodeOf(err), bad)
	}
}

func TestCheckShortcuts(t *testing.T) {
	require.NoError(t, checkShortcuts([]portal.Shortcut{{ID: "a"}, {ID: "b"}}))
	for _, bad := range [][]portal.Shortcut{nil, {{ID: ""}}, {{ID: "a"}, {ID: "a"}}, make([]portal.Shortcut, 33)} {
		require.Equal(t, apperr.BadParams, apperr.CodeOf(checkShortcuts(bad)))
	}
}

// ---- the Settings page's D-Bus handlers ----

type lockedBuf struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedBuf) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}
func (l *lockedBuf) String() string { l.mu.Lock(); defer l.mu.Unlock(); return l.b.String() }

// rpcCall serves one request and returns the response's result or error code.
// params, when given, is the request's params (marshalled to JSON).
func rpcCall(t *testing.T, register func(*rpc.Server), method string, params ...any) (result map[string]any, code string) {
	t.Helper()
	out := &lockedBuf{}
	srv := rpc.NewServer(out)
	register(srv)
	req := map[string]any{"id": 1, "method": method}
	if len(params) > 0 {
		req["params"] = params[0]
	}
	line, err := json.Marshal(req)
	require.NoError(t, err)
	require.NoError(t, srv.Serve(context.Background(), strings.NewReader(string(line)+"\n")))
	var resp struct {
		Result any `json:"result"`
		Error  *struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	require.NoError(t, json.Unmarshal([]byte(strings.TrimSpace(out.String())), &resp))
	if resp.Error != nil {
		return nil, resp.Error.Code
	}
	m, _ := resp.Result.(map[string]any)
	if m == nil {
		return map[string]any{"value": resp.Result}, ""
	}
	return m, ""
}

func withProbes(t *testing.T, v func(context.Context) (uint32, error), p func(context.Context) (bool, error)) {
	t.Helper()
	old := probes
	probes.portalVersion, probes.trayPresent = v, p
	t.Cleanup(func() { probes = old })
}

func TestPortalInfoHandler(t *testing.T) {
	reg := func(srv *rpc.Server) { registerHotkeys(context.Background(), srv, "app") }
	withProbes(t, func(context.Context) (uint32, error) { return 2, nil }, nil)
	res, code := rpcCall(t, reg, "hotkeys.portalInfo")
	require.Empty(t, code)
	require.EqualValues(t, 2, res["version"])

	// No portal on this desktop is version 0; a coded error (not Linux) passes through.
	withProbes(t, func(context.Context) (uint32, error) { return 0, errors.New("no bus") }, nil)
	res, code = rpcCall(t, reg, "hotkeys.portalInfo")
	require.Empty(t, code)
	require.EqualValues(t, 0, res["version"])
	withProbes(t, func(context.Context) (uint32, error) { return 0, apperr.New(apperr.Unsupported, "x") }, nil)
	_, code = rpcCall(t, reg, "hotkeys.portalInfo")
	require.Equal(t, apperr.Unsupported, code)
}

func TestPortalConfigureHandlerWithoutSession(t *testing.T) {
	_, code := rpcCall(t, func(srv *rpc.Server) { registerHotkeys(context.Background(), srv, "app") }, "hotkeys.portalConfigure")
	require.Equal(t, apperr.Unsupported, code)
}

// hotkeys.keypadGrabs validates its set before anything reaches X: keypad digits only, unique ids. An empty set with no grab
// connection yet opens none.
func TestKeypadGrabsHandlerValidates(t *testing.T) {
	// No X connection at all on Linux. On Windows the Win32 window connection exists, but hotkeys.keypadGrabs never uses it, and every
	// call here returns before a grab connection opens: nothing here may reach the desktop this test runs on.
	t.Setenv("DISPLAY", "")
	reg := func(srv *rpc.Server) { registerOS(context.Background(), srv, "app") }
	call := func(params string) (map[string]any, string) {
		t.Helper()
		var out lockedBuf
		srv := rpc.NewServer(&out)
		reg(srv)
		require.NoError(t, srv.Serve(context.Background(), strings.NewReader(`{"id":1,"method":"hotkeys.keypadGrabs","params":`+params+`}`+"\n")))
		var resp struct {
			Result map[string]any `json:"result"`
			Error  *struct {
				Code string `json:"code"`
			} `json:"error"`
		}
		require.NoError(t, json.Unmarshal([]byte(strings.TrimSpace(out.String())), &resp))
		if resp.Error != nil {
			return nil, resp.Error.Code
		}
		return resp.Result, ""
	}
	for _, bad := range []string{`{"grabs":[{"id":"k","keysym":65477}]}`, `{"grabs":[{"id":"k","keysym":65437}]}`, `{"grabs":[{"id":"","keysym":65461}]}`,
		`{"grabs":[{"id":"k","keysym":65461},{"id":"k","keysym":65462}]}`, `{"grabs":"x"}`} {
		_, code := call(bad)
		require.Equal(t, apperr.BadParams, code, bad)
	}
	res, code := call(`{"grabs":[]}`)
	require.Empty(t, code)
	require.Equal(t, []any{}, res["grabs"])
}

// windows.setBounds checks the call's shape before it asks for the window connection: at most 64 items, each with x, y, w and h in
// range and no id twice. A well-formed call with no window connection is unsupported, like every window method.
//
// Nothing here may reach the desktop this test runs on. An empty DISPLAY means no window connection on Linux only: on Windows the Win32
// connection always exists, so a well-formed call would list the real desktop's windows and move the listed EVE ones. The shape half
// runs on every OS: each of its calls also carries an invalid extra list, so even a handler that asked for the connection first would
// stop at that list on Windows before listing a window, and the too_large answer (not bad_params from the list, not unsupported) shows
// that the items are checked first. The no-connection half needs a platform without a window connection, so it skips on Windows.
func TestSetBoundsHandlerValidates(t *testing.T) {
	t.Setenv("DISPLAY", "") // no X connection at all on Linux
	reg := func(srv *rpc.Server) { registerOS(context.Background(), srv, "app") }
	it := func(id, x, y, w, h int) map[string]any {
		return map[string]any{"id": id, "x": x, "y": y, "w": w, "h": h}
	}
	many := make([]any, 65)
	for i := range many {
		many[i] = it(i+1, 0, 0, 10, 10)
	}
	badExtra := []string{"a b"} // ValidExtra refuses it (bad_params) before any snapshot

	t.Run("shape, on every OS", func(t *testing.T) {
		_, code := rpcCall(t, reg, "windows.setBounds", map[string]any{"items": many, "extra": badExtra})
		require.Equal(t, apperr.TooLarge, code, "the items are checked before the extra list and the window connection")
		for name, items := range map[string][]any{
			"coordinate out of range": {it(1, 40000, 0, 10, 10)},
			"zero width":              {it(1, 0, 0, 0, 10)},
			"id twice":                {it(1, 0, 0, 10, 10), it(1, 5, 5, 10, 10)},
			"h missing":               {map[string]any{"id": 1, "x": 0, "y": 0, "w": 10}},
			"negative id":             {it(-1, 0, 0, 10, 10)},
		} {
			_, code = rpcCall(t, reg, "windows.setBounds", map[string]any{"items": items, "extra": badExtra})
			require.Equal(t, apperr.BadParams, code, name)
		}
	})
	t.Run("no window connection", func(t *testing.T) {
		if runtime.GOOS == "windows" {
			t.Skip("the Win32 window connection always exists: a well-formed call would list, and could move, the real desktop's windows")
		}
		_, code := rpcCall(t, reg, "windows.setBounds", map[string]any{"items": []any{it(1, 0, 0, 10, 10)}, "extra": badExtra})
		require.Equal(t, apperr.Unsupported, code, "no window connection: unsupported before the extra list is read")
		_, code = rpcCall(t, reg, "windows.setBounds", map[string]any{"items": many[:64]})
		require.Equal(t, apperr.Unsupported, code)
	})
}

// hotkeys.portalUnbind answers true, also with no session bound (the host may ask once more than needed), on every platform.
func TestPortalUnbindHandler(t *testing.T) {
	res, code := rpcCall(t, func(srv *rpc.Server) { registerHotkeys(context.Background(), srv, "app") }, "hotkeys.portalUnbind")
	require.Empty(t, code)
	require.Equal(t, true, res["value"])
}

func TestTrayWatcherHandler(t *testing.T) {
	reg := func(srv *rpc.Server) { registerTray(srv) }
	withProbes(t, nil, func(context.Context) (bool, error) { return true, nil })
	res, code := rpcCall(t, reg, "tray.watcher")
	require.Empty(t, code)
	require.Equal(t, map[string]any{"present": true}, res)
	withProbes(t, nil, func(context.Context) (bool, error) { return false, nil })
	res, _ = rpcCall(t, reg, "tray.watcher")
	require.Equal(t, map[string]any{"present": false}, res)
	// An unreadable watcher is an error (the host reads it as unknown), never "false".
	withProbes(t, nil, func(context.Context) (bool, error) { return false, errors.New("silent") })
	_, code = rpcCall(t, reg, "tray.watcher")
	require.NotEmpty(t, code)
}

// A probe that never answers ends with the request's context: Serve drains on shutdown instead of waiting for it.
func TestProbeHandlersHonourShutdown(t *testing.T) {
	started := make(chan struct{}, 2)
	block := func(ctx context.Context) error { started <- struct{}{}; <-ctx.Done(); return ctx.Err() }
	withProbes(t,
		func(ctx context.Context) (uint32, error) { return 0, block(ctx) },
		func(ctx context.Context) (bool, error) { return false, block(ctx) })
	srv := rpc.NewServer(&lockedBuf{})
	registerTray(srv)
	registerHotkeys(context.Background(), srv, "app")
	pr, pw := io.Pipe()
	defer pw.Close()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- srv.Serve(ctx, pr) }()
	_, err := pw.Write([]byte(`{"id":1,"method":"tray.watcher"}` + "\n" + `{"id":2,"method":"hotkeys.portalInfo"}` + "\n"))
	require.NoError(t, err)
	for i := 0; i < 2; i++ { // both probes are blocking before the cancel
		select {
		case <-started:
		case <-time.After(5 * time.Second):
			t.Fatal("the probes did not start")
		}
	}
	cancel()
	select {
	case err := <-done:
		require.NoError(t, err)
	case <-time.After(time.Second):
		t.Fatal("Serve did not drain within 1s of the cancel")
	}
}

// fakeGrabber stands in for x11.Grabber: Set grabs everything; done closes when the test drops its X connection.
type fakeGrabber struct {
	done   chan struct{}
	mu     sync.Mutex
	closes int
}

func (f *fakeGrabber) Set(l []x11.KeypadGrab) []x11.KeypadResult {
	out := []x11.KeypadResult{}
	for _, g := range l {
		out = append(out, x11.KeypadResult{ID: g.ID, OK: true})
	}
	return out
}
func (f *fakeGrabber) Done() <-chan struct{} { return f.done }
func (f *fakeGrabber) Close()                { f.mu.Lock(); f.closes++; f.mu.Unlock() }
func (f *fakeGrabber) closed() int           { f.mu.Lock(); defer f.mu.Unlock(); return f.closes }

// A grab connection that went away (its event loop ended) is not asked again: the next set opens a new one, and the
// old one is closed. A live one is kept.
func TestKeypadGrabsReopensALostConnection(t *testing.T) {
	t.Setenv("DISPLAY", "")
	var mu sync.Mutex
	var made []*fakeGrabber
	count := func() int { mu.Lock(); defer mu.Unlock(); return len(made) }
	first := func() *fakeGrabber { mu.Lock(); defer mu.Unlock(); return made[0] }
	old := newKeypadGrabber
	newKeypadGrabber = func(func(string)) (keypadGrabber, error) {
		f := &fakeGrabber{done: make(chan struct{})}
		mu.Lock()
		made = append(made, f)
		mu.Unlock()
		return f, nil
	}
	t.Cleanup(func() { newKeypadGrabber = old })
	srv := rpc.NewServer(&lockedBuf{})
	registerOS(context.Background(), srv, "app")
	pr, pw := io.Pipe()
	defer pw.Close()
	go func() { _ = srv.Serve(context.Background(), pr) }()
	send := func(id int) {
		_, err := pw.Write([]byte(`{"id":` + strconv.Itoa(id) + `,"method":"hotkeys.keypadGrabs","params":{"grabs":[{"id":"k","keysym":65461}]}}` + "\n"))
		require.NoError(t, err)
	}
	send(1)
	send(2)
	require.Eventually(t, func() bool { return count() >= 1 }, time.Second, 5*time.Millisecond)
	time.Sleep(50 * time.Millisecond)
	require.Equal(t, 1, count(), "a live grab connection is kept")
	close(first().done) // the X connection is gone
	send(3)
	require.Eventually(t, func() bool { return count() == 2 }, time.Second, 5*time.Millisecond)
	require.Equal(t, 1, first().closed(), "the lost connection is closed")
}

// A set that arrives after serve's context ended (a request still in flight when the host went) opens no grab
// connection: the one that serve's end closes is gone already, and a new one would stay open with nobody to close it.
func TestKeypadGrabsAfterServeEndedOpensNone(t *testing.T) {
	t.Setenv("DISPLAY", "")
	var mu sync.Mutex
	var made []*fakeGrabber
	count := func() int { mu.Lock(); defer mu.Unlock(); return len(made) }
	old := newKeypadGrabber
	newKeypadGrabber = func(func(string)) (keypadGrabber, error) {
		f := &fakeGrabber{done: make(chan struct{})}
		mu.Lock()
		made = append(made, f)
		mu.Unlock()
		return f, nil
	}
	t.Cleanup(func() { newKeypadGrabber = old })
	life, end := context.WithCancel(context.Background())
	out := &lockedBuf{}
	srv := rpc.NewServer(out)
	registerOS(life, srv, "app")
	end() // serve's context ended; this request was already read
	require.NoError(t, srv.Serve(context.Background(), strings.NewReader(`{"id":1,"method":"hotkeys.keypadGrabs","params":{"grabs":[{"id":"k","keysym":65461}]}}`+"\n")))
	var resp struct {
		Error *struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	require.NoError(t, json.Unmarshal([]byte(strings.TrimSpace(out.String())), &resp))
	require.NotNil(t, resp.Error, "the set is refused")
	require.Equal(t, apperr.Internal, resp.Error.Code)
	require.Zero(t, count(), "no grab connection is opened after serve's end")
}

// ---- the fitting writes, against a fake ESI ----

// writeTokens is a vault stand-in: every character has a token with scopes.
type writeTokens struct{ scopes []string }

func (w writeTokens) AccessToken(context.Context, int64) (string, []string, error) {
	return "access-token", w.scopes, nil
}

// fittingESI is a fake ESI: status and body for every request; hits counts them.
func fittingESI(t *testing.T, status int, body string) (*httptest.Server, *atomic.Int32) {
	t.Helper()
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		w.WriteHeader(status)
		if body != "" {
			_, _ = w.Write([]byte(body))
		}
	}))
	t.Cleanup(srv.Close)
	return srv, &hits
}

func fittingBroker(t *testing.T, url string, scopes ...string) *broker.Broker {
	t.Helper()
	b, err := broker.New(writeTokens{scopes: scopes}, url)
	require.NoError(t, err)
	return b
}

func saveFittingRPC() map[string]any {
	return map[string]any{"pluginId": "dev.example.a", "pluginVersion": "1.0.0", "compatDate": "", "characterId": 90000001,
		"name": "Test fit alpha", "description": "", "shipTypeId": 587,
		"items":   []map[string]any{{"type_id": 2048, "flag": "HiSlot0", "quantity": 1}},
		"granted": []string{broker.FittingsWriteScope}}
}

func deleteFittingRPC() map[string]any {
	return map[string]any{"pluginId": "dev.example.a", "pluginVersion": "1.0.0", "compatDate": "", "characterId": 90000001,
		"fittingId": 4242, "granted": []string{broker.FittingsWriteScope}}
}

// rpcCallOpen is rpcCall with the input held open until the answer is written: Serve cancels its handlers at the end of
// its input, and a write's ESI request runs on the handler's context.
func rpcCallOpen(t *testing.T, register func(*rpc.Server), method string, params any) (map[string]any, string) {
	t.Helper()
	out := &lockedBuf{}
	srv := rpc.NewServer(out)
	register(srv)
	pr, pw := io.Pipe()
	done := make(chan error, 1)
	go func() { done <- srv.Serve(context.Background(), pr) }()
	line, err := json.Marshal(map[string]any{"id": 1, "method": method, "params": params})
	require.NoError(t, err)
	_, err = pw.Write(append(line, '\n'))
	require.NoError(t, err)
	require.Eventually(t, func() bool { return strings.Contains(out.String(), "\n") }, 10*time.Second, 5*time.Millisecond)
	require.NoError(t, pw.Close())
	require.NoError(t, <-done)
	var resp struct {
		Result any `json:"result"`
		Error  *struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	require.NoError(t, json.Unmarshal([]byte(strings.TrimSpace(out.String())), &resp))
	if resp.Error != nil {
		return nil, resp.Error.Code
	}
	if m, ok := resp.Result.(map[string]any); ok {
		return m, ""
	}
	return map[string]any{"value": resp.Result}, ""
}

// esi.saveFitting and esi.deleteFitting: params decode (flattened params plus granted), the result shapes, and a refusal
// keeps its code.
func TestFittingHandlers(t *testing.T) {
	up, hits := fittingESI(t, http.StatusCreated, `{"fitting_id":4242}`)
	reg := func(b *broker.Broker) func(*rpc.Server) { return func(srv *rpc.Server) { registerFittings(srv, b) } }
	b := fittingBroker(t, up.URL, broker.FittingsWriteScope)

	res, code := rpcCallOpen(t, reg(b), "esi.saveFitting", saveFittingRPC())
	require.Empty(t, code)
	require.Equal(t, map[string]any{"fittingId": float64(4242)}, res)
	require.EqualValues(t, 1, hits.Load())

	bad := saveFittingRPC()
	bad["name"] = strings.Repeat("a", 51)
	_, code = rpcCallOpen(t, reg(b), "esi.saveFitting", bad)
	require.Equal(t, apperr.BadParams, code)
	bad = saveFittingRPC()
	bad["shipTypeId"] = "587"
	_, code = rpcCallOpen(t, reg(b), "esi.saveFitting", bad)
	require.Equal(t, apperr.BadParams, code, "a string is not a type id")
	bad = saveFittingRPC()
	bad["granted"] = []string{}
	_, code = rpcCallOpen(t, reg(b), "esi.saveFitting", bad)
	require.Equal(t, apperr.ScopeMissing, code)
	require.EqualValues(t, 1, hits.Load(), "no refused call reached ESI")

	_, code = rpcCallOpen(t, reg(fittingBroker(t, up.URL, "esi-fittings.read_fittings.v1")), "esi.saveFitting", saveFittingRPC())
	require.Equal(t, apperr.ScopeMissing, code, "the token lacks the write scope")
	require.EqualValues(t, 1, hits.Load())

	refusing, _ := fittingESI(t, http.StatusBadRequest, `{"error":"Fitting is refused"}`)
	_, code = rpcCallOpen(t, reg(fittingBroker(t, refusing.URL, broker.FittingsWriteScope)), "esi.saveFitting", saveFittingRPC())
	require.Equal(t, apperr.Refused, code)
	busy, busyHits := fittingESI(t, http.StatusServiceUnavailable, `{"error":"x"}`)
	_, code = rpcCallOpen(t, reg(fittingBroker(t, busy.URL, broker.FittingsWriteScope)), "esi.saveFitting", saveFittingRPC())
	require.Equal(t, apperr.SentNoAnswer, code)
	_, code = rpcCallOpen(t, reg(fittingBroker(t, busy.URL, broker.FittingsWriteScope)), "esi.deleteFitting", deleteFittingRPC())
	require.Equal(t, apperr.SentNoAnswer, code)
	require.EqualValues(t, 2, busyHits.Load(), "one request per call")

	gone, _ := fittingESI(t, http.StatusNoContent, "")
	res, code = rpcCallOpen(t, reg(fittingBroker(t, gone.URL, broker.FittingsWriteScope)), "esi.deleteFitting", deleteFittingRPC())
	require.Empty(t, code)
	require.Equal(t, map[string]any{"value": true}, res)
	missing, _ := fittingESI(t, http.StatusNotFound, `{"error":"x"}`)
	_, code = rpcCallOpen(t, reg(fittingBroker(t, missing.URL, broker.FittingsWriteScope)), "esi.deleteFitting", deleteFittingRPC())
	require.Equal(t, apperr.NotFound, code)
	badDelete := deleteFittingRPC()
	badDelete["fittingId"] = 0
	_, code = rpcCallOpen(t, reg(b), "esi.deleteFitting", badDelete)
	require.Equal(t, apperr.BadParams, code)

	for _, m := range []string{"esi.saveFitting", "esi.deleteFitting"} {
		_, code = rpcCallOpen(t, reg(nil), m, saveFittingRPC())
		require.Equal(t, apperr.Unsupported, code, "no broker: %s", m)
	}
}

// The esi.* methods cynod serves are a fixed list: a new one (a general POST above all) fails here first. No params
// struct of a write has a path, method or URL field: each write builds its route from integers.
func TestEsiMethodsAreFixed(t *testing.T) {
	files, err := filepath.Glob("*.go")
	require.NoError(t, err)
	re := regexp.MustCompile(`\.Handle\(\s*"(esi\.[^"]*)"`)
	var got []string
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		src, err := os.ReadFile(f)
		require.NoError(t, err)
		for _, m := range re.FindAllStringSubmatch(string(src), -1) {
			got = append(got, m[1])
		}
	}
	sort.Strings(got)
	require.Equal(t, []string{"esi.deleteFitting", "esi.forget", "esi.get", "esi.keepPartitions", "esi.lookup",
		"esi.saveFitting", "esi.setWaypoint"}, got)

	for _, typ := range []reflect.Type{reflect.TypeOf(broker.WaypointParams{}), reflect.TypeOf(broker.SaveFittingParams{}),
		reflect.TypeOf(broker.DeleteFittingParams{}), reflect.TypeOf(broker.FittingItem{})} {
		for i := 0; i < typ.NumField(); i++ {
			f := typ.Field(i)
			name := strings.ToLower(f.Name)
			tag := strings.ToLower(strings.Split(f.Tag.Get("json"), ",")[0])
			for _, banned := range []string{"path", "method", "url", "route"} {
				require.NotEqual(t, banned, name, "%s.%s", typ.Name(), f.Name)
				require.NotEqual(t, banned, tag, "%s.%s", typ.Name(), f.Name)
			}
		}
	}
}
