package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
	"github.com/eve-cyno/desktop/cynod/internal/broker"
	"github.com/eve-cyno/desktop/cynod/internal/vault"
)

// failingKeychain fails every call; ok flips it to a working keychain. hang makes calls block until the test ends.
type failingKeychain struct {
	*vault.MemorySecrets
	ok      atomic.Bool
	hang    bool
	release chan struct{}
	calls   atomic.Int32 // inner calls started
	live    atomic.Int32 // inner calls in flight
	maxLive atomic.Int32
}

func (f *failingKeychain) check() error {
	f.calls.Add(1)
	n := f.live.Add(1)
	defer f.live.Add(-1)
	for m := f.maxLive.Load(); n > m && !f.maxLive.CompareAndSwap(m, n); m = f.maxLive.Load() {
	}
	if f.hang {
		<-f.release
	}
	if f.ok.Load() {
		return nil
	}
	return errors.New("no secret service")
}
func (f *failingKeychain) Set(k, v string) error {
	if err := f.check(); err != nil {
		return err
	}
	return f.MemorySecrets.Set(k, v)
}
func (f *failingKeychain) Get(k string) (string, error) {
	if err := f.check(); err != nil {
		return "", err
	}
	return f.MemorySecrets.Get(k)
}
func (f *failingKeychain) Delete(k string) error {
	if err := f.check(); err != nil {
		return err
	}
	return f.MemorySecrets.Delete(k)
}

// rig runs serveWith over pipes.
type rig struct {
	t    *testing.T
	in   *io.PipeWriter
	mu   sync.Mutex
	msgs []map[string]any
	next int64
	done chan error
	// cancel ends serve's context (the SIGTERM path); the cleanup calls it too.
	cancel context.CancelFunc
}

func startServe(t *testing.T, d serveDeps) *rig { return startServeIn(t, d, t.TempDir()) }

// startServeIn serves with dir as the data directory (a test may seed characters.json first).
func startServeIn(t *testing.T, d serveDeps, dir string) *rig {
	t.Helper()
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	r := &rig{t: t, in: inW, done: make(chan error, 1)}
	d.in, d.out = inR, outW
	cfg := appConfig{ClientID: "test-client", DataDir: dir, LogsDir: t.TempDir(), KeychainService: "eve-cyno-desktop-test-run", AppID: "dev.test"}
	go func() {
		sc := bufio.NewScanner(outR)
		for sc.Scan() {
			var m map[string]any
			if json.Unmarshal(sc.Bytes(), &m) == nil {
				r.mu.Lock()
				r.msgs = append(r.msgs, m)
				r.mu.Unlock()
			}
		}
	}()
	ctx, cancel := context.WithCancel(context.Background())
	r.cancel = cancel
	go func() { r.done <- serveWith(ctx, cfg, d); outW.Close() }()
	t.Cleanup(func() {
		cancel()
		inW.Close()
		select {
		case <-r.done:
		case <-time.After(5 * time.Second):
			t.Error("serve did not stop")
		}
	})
	return r
}

func (r *rig) find(pred func(map[string]any) bool) map[string]any {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, m := range r.msgs {
		if pred(m) {
			return m
		}
	}
	return nil
}

func (r *rig) waitFor(pred func(map[string]any) bool) map[string]any {
	r.t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if m := r.find(pred); m != nil {
			return m
		}
		time.Sleep(5 * time.Millisecond)
	}
	r.t.Fatal("no matching message within 5 s")
	return nil
}

// call returns the response to one request.
func (r *rig) call(method string, params any) map[string]any {
	r.t.Helper()
	r.mu.Lock()
	r.next++
	id := r.next
	r.mu.Unlock()
	b, err := json.Marshal(map[string]any{"id": id, "method": method, "params": params})
	require.NoError(r.t, err)
	_, err = r.in.Write(append(b, '\n'))
	require.NoError(r.t, err)
	return r.waitFor(func(m map[string]any) bool { return m["id"] == float64(id) })
}

func errCode(m map[string]any) string {
	if e, ok := m["error"].(map[string]any); ok {
		return e["code"].(string)
	}
	return ""
}

func (r *rig) state() map[string]any {
	r.t.Helper()
	res, _ := r.call("vault.state", nil)["result"].(map[string]any)
	return res
}

func (r *rig) waitState(reason string) map[string]any {
	r.t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if s := r.state(); s["reason"] == reason || (reason == "" && s["available"] == true) {
			return s
		}
		time.Sleep(5 * time.Millisecond)
	}
	r.t.Fatalf("vault.state never reached %q", reason)
	return nil
}

func deps(kc vault.Secrets) serveDeps {
	return serveDeps{secrets: kc, metadataURL: "http://127.0.0.1:1/none", probeTimeout: 50 * time.Millisecond,
		keychainTimeout: 50 * time.Millisecond, retry: 20 * time.Millisecond}
}

// S-serve-without-keychain
func TestServe_MethodsWithoutKeychain(t *testing.T) {
	kc := &failingKeychain{MemorySecrets: vault.NewMemorySecrets()}
	d := deps(kc)
	d.retry = time.Hour
	r := startServe(t, d)
	require.Equal(t, apperr.KeychainUnavailable, r.waitState(apperr.KeychainUnavailable)["reason"])
	require.Equal(t, false, r.state()["available"])
	// The OS services answer (a missing display answers unsupported, never an unknown method).
	require.NotEqual(t, apperr.NotPermitted, errCode(r.call("windows.snapshot", map[string]any{})))
	require.Equal(t, true, r.call("logs.subscribe", nil)["result"])
	require.Equal(t, apperr.KeychainUnavailable, errCode(r.call("vault.beginAdd", map[string]any{})))
	require.Equal(t, apperr.KeychainUnavailable, errCode(r.call("vault.remove", map[string]any{"characterId": 1})))
	require.Equal(t, apperr.KeychainUnavailable, errCode(r.call("vault.cancel", map[string]any{"attemptId": "x"})), "Skip goes through the same gate")
	require.Equal(t, apperr.KeychainUnavailable, errCode(r.call("vault.list", nil)), "an unknown set is an error, not an empty list")
	ev := r.find(func(m map[string]any) bool { return m["event"] == "vault.state" })
	require.NotNil(t, ev, "every change is an event")
}

func TestServe_SlowKeychainReportsProbingThenUnavailable(t *testing.T) {
	kc := &failingKeychain{MemorySecrets: vault.NewMemorySecrets(), hang: true, release: make(chan struct{})}
	t.Cleanup(func() { close(kc.release) })
	d := deps(kc)
	d.probeTimeout = 400 * time.Millisecond
	d.retry = time.Hour
	r := startServe(t, d)
	s := r.state()
	require.Equal(t, "probing", s["reason"])
	require.Equal(t, apperr.KeychainUnavailable, errCode(r.call("vault.beginAdd", map[string]any{})))
	r.waitState(apperr.KeychainUnavailable)
}

func TestServe_KeychainComesBack(t *testing.T) {
	kc := &failingKeychain{MemorySecrets: vault.NewMemorySecrets()}
	r := startServe(t, deps(kc))
	r.waitState(apperr.KeychainUnavailable)
	kc.ok.Store(true)
	r.waitState("")
	require.Equal(t, []any{}, r.call("vault.list", nil)["result"])
	require.Equal(t, apperr.SSOUnavailable, errCode(r.call("vault.beginAdd", map[string]any{})), "discovery is lazy and the SSO is unreachable")
	require.Equal(t, apperr.SSOUnavailable, r.state()["reason"])
}

func TestServe_BrokerFailureKeepsOtherMethods(t *testing.T) {
	d := deps(vault.NewMemorySecrets())
	d.newBroker = func(broker.TokenSource, ...broker.Option) (*broker.Broker, error) {
		return nil, errors.New("no esi client")
	}
	r := startServe(t, d)
	require.NotEqual(t, apperr.NotPermitted, errCode(r.call("logs.subscribe", nil)))
	require.Equal(t, true, r.call("logs.subscribe", nil)["result"])
	require.NotEqual(t, apperr.NotPermitted, errCode(r.call("windows.snapshot", map[string]any{})))
	require.Equal(t, apperr.Unsupported, errCode(r.call("esi.get", map[string]any{"path": "/status"})))
}

// An authenticated esi.get while the vault is down answers keychain_unavailable (the host maps it to `unavailable`).
func TestServe_AuthenticatedEsiGetWithoutVault(t *testing.T) {
	kc := &failingKeychain{MemorySecrets: vault.NewMemorySecrets()}
	d := deps(kc)
	d.retry = time.Hour
	r := startServe(t, d)
	r.waitState(apperr.KeychainUnavailable)
	res := r.call("esi.get", map[string]any{"characterId": 90000001, "path": "/characters/90000001/online",
		"granted": []string{"esi-location.read_online.v1"}, "pluginId": "dev.example.a", "pluginVersion": "1.0.0"})
	require.Equal(t, apperr.KeychainUnavailable, errCode(res), strings.TrimSpace(""))
}

// A locked wallet: the probe hangs. Exactly one call is ever in flight, however many retry intervals pass, and the vault
// opens the moment that call returns.
func TestServe_OneProbeInFlightWhileLocked(t *testing.T) {
	kc := &failingKeychain{MemorySecrets: vault.NewMemorySecrets(), hang: true, release: make(chan struct{})}
	released := false
	release := func() {
		if !released {
			released = true
			kc.ok.Store(true)
			close(kc.release)
		}
	}
	t.Cleanup(release)
	d := deps(kc)
	d.probeTimeout = 30 * time.Millisecond
	d.retry = 10 * time.Millisecond
	r := startServe(t, d)
	r.waitState(apperr.KeychainUnavailable)
	time.Sleep(200 * time.Millisecond) // twenty retry intervals
	require.Equal(t, int32(1), kc.calls.Load(), "one probe call, not one per retry")
	require.Equal(t, int32(1), kc.maxLive.Load())
	require.Equal(t, false, r.state()["available"])
	release() // the user unlocks the wallet
	r.waitState("")
}

// gateRun starts a gate whose back-off timer is a fake: every wait is recorded and fires at once unless hold is set.
type gateRig struct {
	g      *vaultGate
	waits  chan time.Duration
	fire   chan time.Time
	opens  atomic.Int32
	cancel context.CancelFunc
}

func newGateRig(t *testing.T, open func(n int32) error) *gateRig {
	r := &gateRig{waits: make(chan time.Duration, 64), fire: make(chan time.Time)}
	r.g = newVaultGate(func(string, any) {}, "")
	r.g.after = func(d time.Duration) <-chan time.Time { r.waits <- d; return r.fire }
	ctx, cancel := context.WithCancel(context.Background())
	r.cancel = cancel
	t.Cleanup(cancel)
	go r.g.run(ctx, func() (*vault.Vault, error) {
		n := r.opens.Add(1)
		return nil, open(n)
	}, time.Hour, 60*time.Second)
	return r
}

func (r *gateRig) wait(t *testing.T) time.Duration {
	select {
	case d := <-r.waits:
		return d
	case <-time.After(2 * time.Second):
		t.Fatal("no back-off wait")
		return 0
	}
}

func TestGate_BackoffDoublesToCap(t *testing.T) {
	r := newGateRig(t, func(int32) error { return errors.New("locked") })
	var got []time.Duration
	for i := 0; i < 7; i++ {
		got = append(got, r.wait(t))
		r.fire <- time.Now() // the timer elapses: the next probe runs
	}
	m := time.Minute
	require.Equal(t, []time.Duration{m, 2 * m, 4 * m, 8 * m, 15 * m, 15 * m, 15 * m}, got)
}

func TestGate_RetryAfterFailureProbesAtOnceAndResetsBackoff(t *testing.T) {
	r := newGateRig(t, func(int32) error { return errors.New("locked") })
	require.Equal(t, time.Minute, r.wait(t))
	r.fire <- time.Now()
	require.Equal(t, 2*time.Minute, r.wait(t))
	require.Equal(t, int32(2), r.opens.Load())
	r.g.retry() // no timer fired
	require.Equal(t, time.Minute, r.wait(t), "reset to the base wait")
	require.Equal(t, int32(3), r.opens.Load(), "probed at once")
}

func TestGate_RetryDuringPendingProbeStartsNoSecond(t *testing.T) {
	release := make(chan struct{})
	r := newGateRig(t, func(int32) error { <-release; return errors.New("locked") })
	time.Sleep(50 * time.Millisecond)
	r.g.retry()
	r.g.retry()
	time.Sleep(50 * time.Millisecond)
	require.Equal(t, int32(1), r.opens.Load())
	close(release)
	require.Equal(t, time.Minute, r.wait(t))
	require.Equal(t, int32(1), r.opens.Load(), "a retry sent while probing is not replayed as a second probe")
}

func TestServe_VaultRetryRPC(t *testing.T) {
	kc := &failingKeychain{MemorySecrets: vault.NewMemorySecrets()}
	d := deps(kc)
	d.retry = time.Hour
	r := startServe(t, d)
	r.waitState(apperr.KeychainUnavailable)
	kc.ok.Store(true)
	require.Equal(t, true, r.call("vault.retry", nil)["result"])
	r.waitState("")
}

// vault.cancel is idempotent: an unknown attempt answers true.
func TestServe_CancelUnknownIsTrue(t *testing.T) {
	r := startServe(t, deps(vault.NewMemorySecrets()))
	r.waitState("")
	require.Equal(t, true, r.call("vault.cancel", map[string]any{"attemptId": "nope"})["result"])
	require.Equal(t, true, r.call("vault.cancel", map[string]any{"attemptId": "nope"})["result"])
	require.Equal(t, apperr.NotPermitted, errCode(r.call("vault.redirect", map[string]any{"url": "x"})), "the scheme path is gone")
}

// vault.beginAdd answers the attempt, the page to open and the deadline (epoch ms, 180 s ahead); expect is decoded.
func TestServe_BeginAddShape(t *testing.T) {
	sso := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]string{"issuer": "https://login.eveonline.com",
			"authorization_endpoint": "https://login.eveonline.com/v2/oauth/authorize",
			"token_endpoint":         "https://login.eveonline.com/v2/oauth/token", "jwks_uri": "https://login.eveonline.com/oauth/jwks"})
	}))
	t.Cleanup(sso.Close)
	d := deps(vault.NewMemorySecrets())
	d.metadataURL = sso.URL
	r := startServe(t, d)
	r.waitState("")
	before := time.Now()
	res, _ := r.call("vault.beginAdd", map[string]any{"expect": 90000001})["result"].(map[string]any)
	require.NotEmpty(t, res["attemptId"])
	require.Contains(t, res["authorizeUrl"], "https://login.eveonline.com/v2/oauth/authorize?")
	dl := time.UnixMilli(int64(res["deadline"].(float64)))
	require.WithinDuration(t, before.Add(vault.RoundTimeout), dl, 5*time.Second)
	require.Equal(t, apperr.BadParams, errCode(r.call("vault.beginAdd", map[string]any{"expect": "not a number"})), "expect is a decoded number")
	require.Equal(t, apperr.BadParams, errCode(r.call("vault.wait", map[string]any{"attemptId": "nope"})), "an unknown attempt is an error")
}

// esi.lookup through cynod's RPC server: params decode (flattened LookupParams plus granted), the broker answers, and a
// refusal keeps its code. The answers are small: the rig reads lines through a 64 KiB scanner.
func TestServe_EsiLookupHandler(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/universe/names" {
			w.WriteHeader(http.StatusTeapot)
			return
		}
		_, _ = w.Write([]byte(`[{"id":11,"name":"Jita","category":"solar_system"}]`))
	}))
	defer up.Close()
	d := deps(vault.NewMemorySecrets())
	d.newBroker = func(tk broker.TokenSource, opts ...broker.Option) (*broker.Broker, error) {
		return broker.New(tk, up.URL, opts...)
	}
	r := startServe(t, d)
	base := func() map[string]any {
		return map[string]any{"kind": "universe_names", "ids": []int64{11}, "granted": []string{},
			"pluginId": "dev.example.a", "pluginVersion": "1.0.0", "compatDate": ""}
	}
	res := r.call("esi.lookup", base())
	got, ok := res["result"].(map[string]any)
	require.True(t, ok, "%v", res)
	require.Equal(t, float64(200), got["status"])
	require.Equal(t, []any{map[string]any{"id": float64(11), "name": "Jita", "category": "solar_system"}}, got["body"])

	dup := base()
	dup["ids"] = []int64{11, 11}
	require.Equal(t, apperr.BadParams, errCode(r.call("esi.lookup", dup)))
	unknown := base()
	unknown["kind"] = "universe_ids"
	require.Equal(t, apperr.BadParams, errCode(r.call("esi.lookup", unknown)))
}

// A plugin that earns 30 errors is paused: its next esi.get is rate_limited with the message, and the host gets one
// esi.paused event carrying the plugin id and the end of the pause in epoch milliseconds.
func TestServe_EsiPausedEvent(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNotFound) }))
	defer up.Close()
	var tick atomic.Int64
	clock := func() time.Time { return time.Unix(2_000_000, 0).Add(time.Duration(tick.Load()) * time.Second) }
	d := deps(vault.NewMemorySecrets())
	d.newBroker = func(tk broker.TokenSource, opts ...broker.Option) (*broker.Broker, error) {
		return broker.New(tk, up.URL, append(opts, broker.WithClock(clock))...)
	}
	r := startServe(t, d)
	call := func(i int) map[string]any {
		tick.Add(1)
		return r.call("esi.get", map[string]any{"path": fmt.Sprintf("/universe/types/%d", 1000+i),
			"pluginId": "dev.example.a", "pluginVersion": "1.0.0", "compatDate": "", "granted": []string{}})
	}
	for i := 0; i < broker.ErrorBudget; i++ {
		require.Equal(t, float64(404), call(i)["result"].(map[string]any)["status"])
	}
	res := call(99)
	require.Equal(t, apperr.RateLimited, errCode(res))
	require.Contains(t, res["error"].(map[string]any)["message"], "paused after too many ESI errors")
	ev := r.waitFor(func(m map[string]any) bool { return m["event"] == "esi.paused" })
	data := ev["data"].(map[string]any)
	require.Equal(t, "dev.example.a", data["pluginId"])
	require.Equal(t, float64(clock().Add(broker.PauseFor).Add(-time.Second).UnixMilli()), data["until"])
	call(100)
	n := 0
	r.mu.Lock()
	for _, m := range r.msgs {
		if m["event"] == "esi.paused" {
			n++
		}
	}
	r.mu.Unlock()
	require.Equal(t, 1, n)
}

// SIGTERM cancels ctx while the host's stdin stays open: serve must end with no error.
func TestServe_CancelEndsServeWithoutError(t *testing.T) {
	inR, inW := io.Pipe()
	defer inW.Close()
	cfg := appConfig{ClientID: "test-client", DataDir: t.TempDir(), LogsDir: t.TempDir(), KeychainService: "eve-cyno-desktop-test-run", AppID: "dev.test"}
	d := deps(vault.NewMemorySecrets())
	d.in, d.out = inR, io.Discard
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- serveWith(ctx, cfg, d) }()
	time.Sleep(100 * time.Millisecond)
	cancel()
	select {
	case err := <-done:
		require.NoError(t, err)
	case <-time.After(time.Second):
		t.Fatal("serveWith did not return within 1s of ctx cancel")
	}
}

// windows.setPinLayer is a host method on the OS services: it refuses a malformed id before it touches the display.
func TestServe_SetPinLayerRejectsBadIds(t *testing.T) {
	r := startServe(t, deps(vault.NewMemorySecrets()))
	for _, id := range []any{0, uint64(1) << 32, -5} {
		require.Equal(t, apperr.BadParams, errCode(r.call("windows.setPinLayer", map[string]any{"id": id, "on": true})), "id %v", id)
	}
	require.Equal(t, apperr.BadParams, errCode(r.call("windows.setPinLayer", map[string]any{"id": "x"})))
}

func TestServe_MoveMethodsRejectBadParams(t *testing.T) {
	r := startServe(t, deps(vault.NewMemorySecrets()))
	require.Equal(t, apperr.BadParams, errCode(r.call("windows.position", map[string]any{"id": 0})))
	require.Equal(t, apperr.BadParams, errCode(r.call("windows.moveTo", map[string]any{"id": 0, "x": 1, "y": 1})))
	require.Equal(t, apperr.BadParams, errCode(r.call("windows.moveTo", map[string]any{"id": 5, "x": 1 << 20, "y": 1})))
	require.Equal(t, apperr.BadParams, errCode(r.call("windows.moveTo", map[string]any{"id": 5, "x": 1, "y": -40000})))
	require.Equal(t, apperr.BadParams, errCode(r.call("windows.moveTo", map[string]any{"id": 5, "x": 1})), "y is required")
	require.Equal(t, apperr.BadParams, errCode(r.call("windows.moveTo", map[string]any{"id": 5, "y": 1})), "x is required")
}

// A characters.json that cannot be parsed is not a locked keychain.
func TestVaultCorruptReason(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, "characters.json"), []byte("{not json"), 0o600))
	d := deps(vault.NewMemorySecrets())
	d.retry = time.Hour
	r := startServeIn(t, d, dir)
	s := r.waitState(apperr.VaultCorrupt)
	require.Equal(t, false, s["available"])
	require.Equal(t, apperr.VaultCorrupt, r.state()["reason"])
}

func TestSetAsideRenames(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, "characters.json"), []byte("{not json"), 0o600))
	d := deps(vault.NewMemorySecrets())
	d.retry = time.Hour
	r := startServeIn(t, d, dir)
	r.waitState(apperr.VaultCorrupt)
	require.Equal(t, true, r.call("vault.setAside", map[string]any{})["result"])
	r.waitState("") // the next probe opens an empty vault
	require.Equal(t, []any{}, r.call("vault.list", nil)["result"])
	require.NoFileExists(t, filepath.Join(dir, "characters.json"))
	m, err := filepath.Glob(filepath.Join(dir, "characters.json.unreadable-*"))
	require.NoError(t, err)
	require.Len(t, m, 1)
	require.Regexp(t, `characters\.json\.unreadable-\d{8}T\d{6}$`, m[0])
	b, err := os.ReadFile(m[0])
	require.NoError(t, err)
	require.Equal(t, "{not json", string(b), "the old bytes are kept")
}

func TestSetAsideRefusedUnlessCorrupt(t *testing.T) {
	r := startServe(t, deps(vault.NewMemorySecrets()))
	r.waitState("")
	require.Equal(t, apperr.BadParams, errCode(r.call("vault.setAside", map[string]any{})))
	kc := &failingKeychain{MemorySecrets: vault.NewMemorySecrets()}
	d := deps(kc)
	d.retry = time.Hour
	r2 := startServe(t, d)
	r2.waitState(apperr.KeychainUnavailable)
	require.Equal(t, apperr.BadParams, errCode(r2.call("vault.setAside", map[string]any{})))
}

// A set-aside never replaces a file that already carries the name.
func TestSetAsideNeverOverwrites(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, "characters.json"), []byte("{not json"), 0o600))
	g := newVaultGate(func(string, any) {}, dir)
	g.failed, g.reason = true, apperr.VaultCorrupt
	now := time.Date(2026, 10, 20, 12, 0, 0, 0, time.UTC)
	require.NoError(t, g.setAside(now))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "characters.json"), []byte("{second"), 0o600))
	g.failed, g.reason = true, apperr.VaultCorrupt
	require.NoError(t, g.setAside(now)) // the same second
	a, err := os.ReadFile(filepath.Join(dir, "characters.json.unreadable-20261020T120000"))
	require.NoError(t, err)
	require.Equal(t, "{not json", string(a), "the first file is untouched")
	b, err := os.ReadFile(filepath.Join(dir, "characters.json.unreadable-20261020T120000-2"))
	require.NoError(t, err)
	require.Equal(t, "{second", string(b))
}

// After the rename the state reads probing (an event) before the next probe answers available.
func TestSetAsidePublishesProbingThenAvailable(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, "characters.json"), []byte("{not json"), 0o600))
	d := deps(vault.NewMemorySecrets())
	d.retry = time.Hour
	r := startServeIn(t, d, dir)
	r.waitState(apperr.VaultCorrupt)
	require.Equal(t, true, r.call("vault.setAside", map[string]any{})["result"])
	reasonOf := func(m map[string]any) string {
		if m["event"] != "vault.state" {
			return "-"
		}
		data, _ := m["data"].(map[string]any)
		if data["available"] == true {
			return "available"
		}
		s, _ := data["reason"].(string)
		return s
	}
	r.waitFor(func(m map[string]any) bool { return reasonOf(m) == "available" }) // the event itself, not the polled state
	var seq []string
	r.mu.Lock()
	for _, m := range r.msgs {
		if s := reasonOf(m); s != "-" {
			seq = append(seq, s)
		}
	}
	r.mu.Unlock()
	require.Equal(t, []string{"vault_corrupt", "probing", "available"}, seq[len(seq)-3:], "%v", seq)
}

// The suffix search stops at once on an Lstat error and after the cap.
func TestSetAsideSuffixSearchIsBounded(t *testing.T) {
	dir := t.TempDir()
	orig := lstat
	t.Cleanup(func() { lstat = orig })
	newGate := func() *vaultGate {
		require.NoError(t, os.WriteFile(filepath.Join(dir, "characters.json"), []byte("{not json"), 0o600))
		g := newVaultGate(func(string, any) {}, dir)
		g.failed, g.reason = true, apperr.VaultCorrupt
		return g
	}
	calls := 0
	lstat = func(string) (os.FileInfo, error) { calls++; return nil, os.ErrPermission }
	require.Equal(t, apperr.Internal, apperr.CodeOf(newGate().setAside(time.Now())))
	require.Equal(t, 1, calls, "an Lstat error other than not-exist returns at once")
	calls = 0
	lstat = func(string) (os.FileInfo, error) { calls++; return os.Stat(dir) } // every name is taken
	require.Equal(t, apperr.Internal, apperr.CodeOf(newGate().setAside(time.Now())))
	require.LessOrEqual(t, calls, maxSetAsideSuffix+1)
	require.FileExists(t, filepath.Join(dir, "characters.json"), "nothing was renamed")
}

// A locked keychain wins over a corrupt file: keychain_unavailable, setAside refused, the file stays.
func TestLockedKeychainBeatsCorruptFile(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, "characters.json"), []byte("{not json"), 0o600))
	kc := &failingKeychain{MemorySecrets: vault.NewMemorySecrets()}
	d := deps(kc)
	d.retry = time.Hour
	r := startServeIn(t, d, dir)
	r.waitState(apperr.KeychainUnavailable)
	require.Equal(t, apperr.BadParams, errCode(r.call("vault.setAside", map[string]any{})))
	b, err := os.ReadFile(filepath.Join(dir, "characters.json"))
	require.NoError(t, err)
	require.Equal(t, "{not json", string(b))
}

// vault.secretGet/Set/Delete keep AI provider and data API keys in the keychain, behind the same gate as the characters.
func TestServe_SecretRPC(t *testing.T) {
	kc := &failingKeychain{MemorySecrets: vault.NewMemorySecrets()}
	d := deps(kc)
	d.retry = time.Hour
	r := startServe(t, d)
	r.waitState(apperr.KeychainUnavailable)
	p := map[string]any{"ns": "ai", "id": "anthropic"}
	require.Equal(t, apperr.KeychainUnavailable, errCode(r.call("vault.secretGet", p)))
	require.Equal(t, apperr.KeychainUnavailable, errCode(r.call("vault.secretSet", map[string]any{"ns": "ai", "id": "anthropic", "value": "k1"})))
	require.Equal(t, apperr.KeychainUnavailable, errCode(r.call("vault.secretDelete", p)))

	kc.ok.Store(true)
	require.Equal(t, true, r.call("vault.retry", nil)["result"])
	r.waitState("")
	res, _ := r.call("vault.secretGet", p)["result"].(map[string]any)
	require.Contains(t, res, "value")
	require.Nil(t, res["value"], "a missing entry is null")
	require.Equal(t, true, r.call("vault.secretSet", map[string]any{"ns": "ai", "id": "anthropic", "value": "k1"})["result"])
	res, _ = r.call("vault.secretGet", p)["result"].(map[string]any)
	require.Equal(t, "k1", res["value"])
	require.Equal(t, true, r.call("vault.secretDelete", p)["result"])
	require.Equal(t, true, r.call("vault.secretDelete", p)["result"], "deleting a missing entry is true")
	res, _ = r.call("vault.secretGet", p)["result"].(map[string]any)
	require.Nil(t, res["value"])
	require.Equal(t, apperr.BadParams, errCode(r.call("vault.secretGet", map[string]any{"ns": "x", "id": "anthropic"})))
	require.Equal(t, apperr.BadParams, errCode(r.call("vault.secretSet", map[string]any{"ns": "ai", "id": "anthropic", "value": ""})))
	require.Equal(t, apperr.BadParams, errCode(r.call("vault.secretDelete", map[string]any{"ns": "ai", "id": "A"})))
}
