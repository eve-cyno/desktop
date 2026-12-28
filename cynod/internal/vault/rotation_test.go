package vault

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
	"github.com/stretchr/testify/require"
)

// slowPath delays the requests whose path ends in suffix (or until their context ends).
type slowPath struct {
	inner  http.RoundTripper
	suffix string
	delay  time.Duration
}

func (s slowPath) RoundTrip(r *http.Request) (*http.Response, error) {
	if strings.HasSuffix(r.URL.Path, s.suffix) {
		select {
		case <-time.After(s.delay):
		case <-r.Context().Done():
			return nil, r.Context().Err()
		}
	}
	return s.inner.RoundTrip(r)
}

// signedInForRefresh signs the fake's character in and sets the next refresh up: the SSO rotates to
// refresh-secret-r2, and the cached access token has expired (the vault's clock is an hour on; the fake's access tokens
// outlive it, so the one the refresh brings is cached).
func signedInForRefresh(t *testing.T) (*fakeSSO, *Vault, *MemorySecrets, time.Time) {
	f := newFakeSSO(t)
	secrets := NewMemorySecrets()
	v, _ := newTestVault(t, f, secrets)
	id, cb := startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb)
	mustWait(t, v, id)
	f.refresh, f.expIn = "refresh-secret-r2", 3*time.Hour
	later := time.Now().Add(time.Hour)
	v.setNow(func() time.Time { return later })
	return f, v, secrets, later
}

func storedToken(t *testing.T, secrets *MemorySecrets) string {
	t.Helper()
	got, err := secrets.Get("character:90000001")
	require.NoError(t, err)
	return got
}

// The caller's deadline lands in Verify's JWKS fetch, after the SSO answered the refresh with a rotated refresh token
// (the old one is spent): the caller leaves at its deadline, the rotation finishes behind it and the store keeps the
// new token.
func TestRefresh_DeadlineDuringVerifyKeepsRotatedToken(t *testing.T) {
	f, v, secrets, later := signedInForRefresh(t)
	v.sso.now = func() time.Time { return later } // the JWKS is older than jwksMaxAge: Verify fetches it
	v.sso.HTTP = &http.Client{Transport: slowPath{f.srv.Client().Transport, "/oauth/jwks", 500 * time.Millisecond}}
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, _, err := v.AccessToken(ctx, 90000001)
	require.ErrorIs(t, err, context.DeadlineExceeded)
	require.Less(t, time.Since(start), 400*time.Millisecond, "the caller leaves at its deadline")
	require.EqualValues(t, 1, f.refreshHits.Load(), "the SSO served the refresh")
	require.Eventually(t, func() bool { return storedToken(t, secrets) == "refresh-secret-r2" }, 3*time.Second,
		5*time.Millisecond, "the rotated token was dropped")
}

// A second caller that comes while the first one's rotation still runs behind it waits for that rotation and gets its
// access token: the per-character lock is held until the store has the new refresh token, so the spent one is never
// sent again.
func TestRefresh_SecondCallerWaitsForTheRotation(t *testing.T) {
	f, v, secrets, later := signedInForRefresh(t)
	v.sso.now = func() time.Time { return later }
	v.sso.HTTP = &http.Client{Transport: slowPath{f.srv.Client().Transport, "/oauth/jwks", 500 * time.Millisecond}}
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, _, err := v.AccessToken(ctx, 90000001)
	require.ErrorIs(t, err, context.DeadlineExceeded)
	tok, scopes, err := v.AccessToken(context.Background(), 90000001)
	require.NoError(t, err)
	require.NotEmpty(t, tok)
	require.Equal(t, []string{"esi-location.read_online.v1"}, scopes)
	require.GreaterOrEqual(t, time.Since(start), 450*time.Millisecond, "the second caller waited for the rotation")
	require.EqualValues(t, 1, f.refreshHits.Load(), "one refresh: the second caller got the first one's token")
	require.Equal(t, "refresh-secret-r2", storedToken(t, secrets))
}

// The host's $/cancel arrives while the SSO's answer to the refresh is on its way: the caller leaves at once, the
// answer is still read and the rotated token stored.
func TestRefresh_CancelDuringTokenResponseKeepsRotatedToken(t *testing.T) {
	f, v, secrets, _ := signedInForRefresh(t)
	f.entered, f.gate = make(chan struct{}, 1), make(chan struct{})
	var once sync.Once
	open := func() { once.Do(func() { close(f.gate) }) }
	t.Cleanup(open) // never leave the fake SSO blocked
	ctx, cancel := context.WithCancel(context.Background())
	res := make(chan error, 1)
	go func() { _, _, err := v.AccessToken(ctx, 90000001); res <- err }()
	<-f.entered // the SSO has the request and rotates as it answers
	cancel()
	select {
	case err := <-res:
		require.ErrorIs(t, err, context.Canceled)
	case <-time.After(time.Second):
		t.Fatal("the caller did not leave on its cancel")
	}
	open()
	require.Eventually(t, func() bool { return storedToken(t, secrets) == "refresh-secret-r2" }, 3*time.Second,
		5*time.Millisecond, "the rotated token was dropped")
	tok, _, err := v.AccessToken(context.Background(), 90000001)
	require.NoError(t, err)
	require.NotEmpty(t, tok)
	require.EqualValues(t, 1, f.refreshHits.Load(), "the rotation's access token was cached")
}

// Verify refuses the new access token after the SSO rotated the refresh token: the call fails as before, but the store
// keeps the new refresh token (the old one is spent) and the character is not marked.
func TestRefresh_VerifyFailureKeepsRotatedToken(t *testing.T) {
	f, v, secrets, _ := signedInForRefresh(t)
	f.aud = []string{"EVE Online", "another-client"}
	_, _, err := v.AccessToken(context.Background(), 90000001)
	require.Equal(t, apperr.InvalidToken, apperr.CodeOf(err), "%v", err)
	require.Equal(t, "refresh-secret-r2", storedToken(t, secrets))
	c, ok := v.store.Get(90000001)
	require.True(t, ok)
	require.False(t, c.NeedsReauth)
}

// A caller whose context ends during discovery (a cancel, or its deadline) is not the SSO being down: nothing is
// recorded, and the next vault use discovers at once.
func TestDiscovery_CallerContextEndIsNotSSODown(t *testing.T) {
	for _, c := range []struct {
		name  string
		ctx   func() (context.Context, context.CancelFunc)
		delay time.Duration // of the metadata request
	}{
		{"cancelled", func() (context.Context, context.CancelFunc) {
			ctx, cancel := context.WithCancel(context.Background())
			cancel()
			return ctx, cancel
		}, 0},
		{"deadline", func() (context.Context, context.CancelFunc) {
			return context.WithTimeout(context.Background(), 50*time.Millisecond)
		}, 300 * time.Millisecond},
	} {
		t.Run(c.name, func(t *testing.T) {
			f := newFakeSSO(t)
			store, err := OpenStore(t.TempDir(), NewMemorySecrets())
			require.NoError(t, err)
			sso := &SSO{ClientID: f.clientID, UserAgent: "test",
				HTTP: &http.Client{Transport: slowPath{f.srv.Client().Transport, "/oauth-authorization-server", c.delay}}}
			v := New(Config{ClientID: f.clientID, MetadataURL: f.srv.URL + "/.well-known/oauth-authorization-server",
				LoopbackRedirect: "http://localhost:47811/callback", DefaultScopes: []string{"esi-location.read_online.v1"}}, sso, store)
			v.after = testAfter(t)
			var changes []bool
			v.OnSSOChange(func(down bool) { changes = append(changes, down) })
			ctx, cancel := c.ctx()
			defer cancel()
			_, _, err = v.AccessToken(ctx, 90000001)
			require.Error(t, err)
			require.NotEqual(t, apperr.SSOUnavailable, apperr.CodeOf(err), "%v", err)
			require.False(t, v.SSODown())
			require.Empty(t, changes)
			sso.HTTP = f.srv.Client()
			_, err = v.BeginAdd(nil, "", 0)
			require.NoError(t, err, "the next use discovers at once")
		})
	}
}

// gatedSecrets holds a Get until gate closes once armed (a keychain that is slow to answer).
type gatedSecrets struct {
	*MemorySecrets
	entered chan struct{}
	gate    chan struct{}
}

func (g gatedSecrets) Get(k string) (string, error) {
	g.entered <- struct{}{}
	<-g.gate
	return g.MemorySecrets.Get(k)
}

// A caller whose context ends before the token request (here while the keychain read is slow) sends none: nothing
// was spent, so nothing runs on behind it.
func TestRefresh_CallerGoneBeforeTheRequestSendsNone(t *testing.T) {
	f, v, secrets, _ := signedInForRefresh(t)
	g := gatedSecrets{secrets, make(chan struct{}, 1), make(chan struct{})}
	v.store.SetSecrets(g)
	ctx, cancel := context.WithCancel(context.Background())
	res := make(chan error, 1)
	go func() { _, _, err := v.AccessToken(ctx, 90000001); res <- err }()
	<-g.entered
	cancel()
	close(g.gate)
	require.ErrorIs(t, <-res, context.Canceled)
	time.Sleep(100 * time.Millisecond) // a rotation started behind the caller would have reached the SSO by now
	require.Zero(t, f.refreshHits.Load())
	require.Equal(t, "refresh-secret-r1", storedToken(t, secrets))
}

// panicky panics on the token request.
type panicky struct{ inner http.RoundTripper }

func (p panicky) RoundTrip(r *http.Request) (*http.Response, error) {
	if strings.HasSuffix(r.URL.Path, "/v2/oauth/token") {
		panic("transport panic")
	}
	return p.inner.RoundTrip(r)
}

// The rotation runs on its own goroutine, outside the RPC server's recover: a panic there answers internal and
// releases the character's lock, it does not end cynod.
func TestRefresh_PanicReleasesTheLock(t *testing.T) {
	f, v, _, _ := signedInForRefresh(t)
	v.sso.HTTP = &http.Client{Transport: panicky{f.srv.Client().Transport}}
	_, _, err := v.AccessToken(context.Background(), 90000001)
	require.Equal(t, apperr.Internal, apperr.CodeOf(err), "%v", err)
	v.sso.HTTP = f.srv.Client()
	done := make(chan error, 1)
	go func() { _, _, err := v.AccessToken(context.Background(), 90000001); done <- err }()
	select {
	case err := <-done:
		require.NoError(t, err)
	case <-time.After(3 * time.Second):
		t.Fatal("the lock was never released")
	}
}

// panickySecrets panics on Get (a keychain library that panics).
type panickySecrets struct{ *MemorySecrets }

func (panickySecrets) Get(string) (string, error) { panic("keychain panic") }

// A panic before the rotation starts (the RPC server recovers it) still releases the character's lock.
func TestRefresh_PanicBeforeTheRotationReleasesTheLock(t *testing.T) {
	_, v, secrets, _ := signedInForRefresh(t)
	v.store.SetSecrets(panickySecrets{secrets})
	require.Panics(t, func() { _, _, _ = v.AccessToken(context.Background(), 90000001) })
	v.store.SetSecrets(secrets)
	done := make(chan error, 1)
	go func() { _, _, err := v.AccessToken(context.Background(), 90000001); done <- err }()
	select {
	case err := <-done:
		require.NoError(t, err)
	case <-time.After(3 * time.Second):
		t.Fatal("the lock was never released")
	}
}

// heldRotation starts a refresh whose caller leaves at once (cancelled while the SSO holds the token request): the
// rotation runs on behind it, holding the character's lock until open is called.
func heldRotation(t *testing.T) (f *fakeSSO, v *Vault, secrets *MemorySecrets, open func()) {
	t.Helper()
	f, v, secrets, _ = signedInForRefresh(t)
	f.entered, f.gate = make(chan struct{}, 1), make(chan struct{})
	var once sync.Once
	open = func() { once.Do(func() { close(f.gate) }) }
	t.Cleanup(open) // never leave the fake SSO blocked
	ctx, cancel := context.WithCancel(context.Background())
	res := make(chan error, 1)
	go func() { _, _, err := v.AccessToken(ctx, 90000001); res <- err }()
	<-f.entered
	cancel()
	require.ErrorIs(t, <-res, context.Canceled)
	return f, v, secrets, open
}

// within runs f and fails the test when it has not returned after d (a wait that ignores its ctx would hang the test).
func within[T any](t *testing.T, d time.Duration, what string, f func() T) T {
	t.Helper()
	ch := make(chan T, 1)
	go func() { ch <- f() }()
	select {
	case v := <-ch:
		return v
	case <-time.After(d):
		t.Fatalf("%s did not return within %s", what, d)
		panic("unreachable")
	}
}

// cynod's exit waits for a rotation its caller left: Drain returns once the store has the new refresh token.
func TestDrain_WaitsForARotationItsCallerLeft(t *testing.T) {
	_, v, secrets, open := heldRotation(t)
	time.AfterFunc(200*time.Millisecond, open)
	start := time.Now()
	require.True(t, v.Drain(3*time.Second))
	require.GreaterOrEqual(t, time.Since(start), 150*time.Millisecond, "Drain returned while the rotation still ran")
	require.Equal(t, "refresh-secret-r2", storedToken(t, secrets), "the rotated token was not stored when Drain returned")
	require.True(t, v.Drain(0), "nothing runs any more")
}

// Drain is bounded: a rotation that outlasts the timeout answers false at the timeout.
func TestDrain_BoundedByItsTimeout(t *testing.T) {
	_, v, _, _ := heldRotation(t)
	start := time.Now()
	require.False(t, v.Drain(100*time.Millisecond))
	require.Less(t, time.Since(start), time.Second)
}

// A caller that waits for the character's lock (a rotation holds it) leaves at its deadline instead of waiting for the
// rotation to end; once the rotation is over the lock is free and its token is served.
func TestLock_WaiterLeavesAtItsDeadline(t *testing.T) {
	f, v, _, open := heldRotation(t)
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	err := within(t, 400*time.Millisecond, "the waiter", func() error { _, _, err := v.AccessToken(ctx, 90000001); return err })
	require.ErrorIs(t, err, context.DeadlineExceeded)
	open()
	tok, _, err := v.AccessToken(context.Background(), 90000001)
	require.NoError(t, err)
	require.NotEmpty(t, tok)
	require.EqualValues(t, 1, f.refreshHits.Load(), "the rotation's token was cached; the waiter sent no refresh")
}

// Remove waits for a rotation whose caller has left (the lock is held until its Put), then removes the character and
// its token: the rotation cannot bring it back.
func TestRemove_WaitsForARotationItsCallerLeft(t *testing.T) {
	_, v, secrets, open := heldRotation(t)
	removed := make(chan error, 1)
	go func() { removed <- v.Remove(context.Background(), 90000001) }()
	select {
	case <-removed:
		t.Fatal("Remove returned while the rotation still ran")
	case <-time.After(150 * time.Millisecond):
	}
	open()
	select {
	case err := <-removed:
		require.NoError(t, err)
	case <-time.After(3 * time.Second):
		t.Fatal("Remove never returned")
	}
	require.False(t, v.Has(90000001))
	_, err := secrets.Get("character:90000001")
	require.Error(t, err, "the rotation brought the token back")
}

// A Remove whose ctx ends while a rotation holds the lock removes nothing and answers ctx's error.
func TestRemove_ContextEndsTheWait(t *testing.T) {
	_, v, secrets, _ := heldRotation(t)
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	require.ErrorIs(t, within(t, 400*time.Millisecond, "Remove", func() error { return v.Remove(ctx, 90000001) }), context.DeadlineExceeded)
	require.True(t, v.Has(90000001))
	_, err := secrets.Get("character:90000001")
	require.NoError(t, err)
}

// A sign-in whose redirect waits for the character's lock (a rotation holds it) outlives its request: the code is spent
// once it is exchanged, so the tab going away does not throw the sign-in away. It is stored once the rotation ends.
func TestRedirect_LockWaitOutlivesItsRequest(t *testing.T) {
	f, v, secrets, open := heldRotation(t)
	f.refresh = "refresh-from-redirect"
	id, cb := startRound(t, v, f)
	// 500 ms covers the code exchange (which the request bounds) on a slow machine; the select ends well past the request.
	ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer cancel()
	text := make(chan string, 1)
	go func() { text <- v.HandleRedirect(ctx, cb) }()
	select {
	case got := <-text:
		t.Fatalf("the redirect returned while the rotation held the lock: %q", got)
	case <-time.After(800 * time.Millisecond): // past the request's end
	}
	open()
	require.Contains(t, within(t, 3*time.Second, "HandleRedirect", func() string { return <-text }), "already in EVE-Cyno")
	r := mustWait(t, v, id)
	require.Empty(t, r.Code)
	require.True(t, r.Duplicate)
	require.Equal(t, "refresh-from-redirect", storedToken(t, secrets), "the sign-in is the later write")
}

// shortLockFloor makes the held-lock wait's floor short for one test.
func shortLockFloor(t *testing.T, d time.Duration) {
	t.Helper()
	old := lockWaitFloor
	lockWaitFloor = d
	t.Cleanup(func() { lockWaitFloor = old })
}

// The wait for the lock is bounded by what is left of the round, or by lockWaitFloor when less is left: a rotation that
// holds it past both ends the round with timeout, and the sign-in stores nothing.
func TestRedirect_LockWaitBoundedByTheRound(t *testing.T) {
	shortLockFloor(t, 300*time.Millisecond) // the rotation below holds the lock until open(), well past the floor
	f, v, secrets, open := heldRotation(t)
	f.refresh = "refresh-from-redirect"
	id, cb := startRound(t, v, f)
	late := v.now().Add(RoundTimeout - 200*time.Millisecond) // 200 ms of the round are left
	v.setNow(func() time.Time { return late })
	require.Contains(t, within(t, time.Second, "HandleRedirect", func() string { return v.HandleRedirect(context.Background(), cb) }),
		"Sign-in failed. The sign-in came back too late to be stored.")
	r := mustWait(t, v, id)
	require.Equal(t, apperr.Timeout, r.Code)
	require.Equal(t, "the round ended before the sign-in could be stored", r.Message)
	open()
	require.Eventually(t, func() bool { return storedToken(t, secrets) == "refresh-secret-r2" }, 3*time.Second, 5*time.Millisecond)
	time.Sleep(50 * time.Millisecond)
	require.Equal(t, "refresh-secret-r2", storedToken(t, secrets), "the timed-out sign-in wrote its token")
}

// A round with less left than the floor still waits the floor for a held lock: a rotation that ends within it (the SSO
// client gives up after 20 s) lets the sign-in be stored, as the spent code would otherwise be lost.
func TestRedirect_HeldLockWithinTheFloorStored(t *testing.T) {
	shortLockFloor(t, 2*time.Second)
	f, v, secrets, open := heldRotation(t)
	f.refresh = "refresh-from-redirect"
	id, cb := startRound(t, v, f)
	late := v.now().Add(RoundTimeout - 50*time.Millisecond) // 50 ms of the round are left
	v.setNow(func() time.Time { return late })
	time.AfterFunc(300*time.Millisecond, open) // the rotation ends 300 ms in: past the round, within the floor
	require.Contains(t, within(t, 3*time.Second, "HandleRedirect", func() string { return v.HandleRedirect(context.Background(), cb) }),
		"already in EVE-Cyno")
	r := mustWait(t, v, id)
	require.Empty(t, r.Code, r.Message)
	require.Equal(t, "refresh-from-redirect", storedToken(t, secrets), "the sign-in is the later write")
}

// A round whose time runs out while the SSO answers the code is still stored when the character's lock is free: the code
// is spent, and nothing would make up for it. Verify gets a floor of its own and a free lock is taken without waiting
// (only the wait for a held lock is bounded by the round).
func TestRedirect_RoundEndsDuringExchangeFreeLockStored(t *testing.T) {
	f := newFakeSSO(t)
	secrets := NewMemorySecrets()
	v, _ := newTestVault(t, f, secrets)
	clk := newTestClock()
	v.setNow(clk.Now)
	id, cb := startRound(t, v, f)
	f.onExchange = func() { clk.Advance(RoundTimeout) } // 0 left once the exchange returns
	require.Contains(t, within(t, 3*time.Second, "HandleRedirect", func() string { return v.HandleRedirect(context.Background(), cb) }),
		"added")
	r := mustWait(t, v, id)
	require.Empty(t, r.Code, r.Message)
	require.NotNil(t, r.Character)
	require.Equal(t, int64(90000001), r.Character.ID)
	require.Equal(t, "refresh-secret-r1", storedToken(t, secrets))
}

// An unlock called twice releases the lock once: a stale second call never frees a hold another caller has taken since.
func TestLock_UnlockIsIdempotent(t *testing.T) {
	_, v, _, _ := signedInForRefresh(t)
	u1, err := v.lockCharacter(context.Background(), 90000001)
	require.NoError(t, err)
	u1()
	u2, err := v.lockCharacter(context.Background(), 90000001)
	require.NoError(t, err)
	u1() // stale: must not release u2's hold
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	_, err = v.lockCharacter(ctx, 90000001)
	require.ErrorIs(t, err, context.DeadlineExceeded, "a second unlock released another caller's hold")
	u2()
	u3, err := v.lockCharacter(context.Background(), 90000001)
	require.NoError(t, err)
	u3()
}

// The sweeper ends with the test that started it (testAfter closes its timer), instead of staying blocked.
func TestSweeper_EndsWithItsTest(t *testing.T) {
	var v *Vault
	t.Run("round", func(t *testing.T) {
		v, _ = newTestVault(t, newFakeSSO(t), NewMemorySecrets())
		_, err := v.BeginAdd(nil, "", 0)
		require.NoError(t, err)
		v.mu.Lock()
		defer v.mu.Unlock()
		require.True(t, v.sweeping)
	})
	require.Eventually(t, func() bool { v.mu.Lock(); defer v.mu.Unlock(); return !v.sweeping }, 2*time.Second, 5*time.Millisecond,
		"the sweeper outlived its test")
}

// A caller whose ctx has already ended never takes the lock, even a free one (a select would pick at random): it
// answers ctx's error and holds nothing.
func TestLock_EndedContextNeverTakesIt(t *testing.T) {
	_, v, _, _ := signedInForRefresh(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	for range 50 {
		unlock, err := v.lockCharacter(ctx, 90000001)
		require.ErrorIs(t, err, context.Canceled)
		require.Nil(t, unlock)
	}
	unlock, err := v.lockCharacter(context.Background(), 90000001)
	require.NoError(t, err, "the lock is free")
	unlock()
}
