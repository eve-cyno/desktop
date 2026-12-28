package vault

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
	"github.com/stretchr/testify/require"
)

func TestChallenge_RFC7636Vector(t *testing.T) {
	require.Equal(t, "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
		Challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"))
	v, err := NewVerifier()
	require.NoError(t, err)
	require.Len(t, v, 43)
}

func TestAuthorizeURL_PKCEAndSpacesAsPercent20(t *testing.T) {
	s := &SSO{ClientID: "cid", ep: Endpoints{Authorization: "https://login.eveonline.com/v2/oauth/authorize"}}
	raw := s.AuthorizeURL("http://localhost:47811/callback", "st", "ch", []string{"a.v1", "b.v1"}, "login")
	require.Contains(t, raw, "scope=a.v1%20b.v1")
	require.NotContains(t, raw, "+")
	u, err := url.Parse(raw)
	require.NoError(t, err)
	q := u.Query()
	require.Equal(t, "S256", q.Get("code_challenge_method"))
	require.Equal(t, "ch", q.Get("code_challenge"))
	require.Equal(t, "login", q.Get("prompt"))
	require.Equal(t, "code", q.Get("response_type"))
}

func TestAdd_StoresCharacterAndKeepsTokenOutOfIndex(t *testing.T) {
	f := newFakeSSO(t)
	secrets := NewMemorySecrets()
	v, dir := newTestVault(t, f, secrets)
	id, cb := startRound(t, v, f)
	require.Contains(t, v.HandleRedirect(context.Background(), cb), "Ąśka Test added")
	r := mustWait(t, v, id)
	require.Empty(t, r.Code)
	require.False(t, r.Duplicate)
	require.Equal(t, int64(90000001), r.Character.ID)
	require.Equal(t, "Ąśka Test", r.Character.Name)
	require.Equal(t, []string{"esi-location.read_online.v1"}, r.Character.Scopes)
	tok, err := secrets.Get("character:90000001")
	require.NoError(t, err)
	require.Equal(t, "refresh-secret-r1", tok)
	idx, err := os.ReadFile(filepath.Join(dir, "characters.json"))
	require.NoError(t, err)
	require.NotContains(t, string(idx), "refresh-secret")
}

func TestAdd_DuplicateCharacter(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	id1, cb1 := startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb1)
	require.False(t, mustWait(t, v, id1).Duplicate)
	id2, cb2 := startRound(t, v, f)
	require.Contains(t, v.HandleRedirect(context.Background(), cb2), "already in EVE-Cyno")
	r := mustWait(t, v, id2)
	require.True(t, r.Duplicate)
	require.Len(t, v.List(), 1)
}

func TestAdd_Cancelled(t *testing.T) {
	f := newFakeSSO(t)
	secrets := NewMemorySecrets()
	v, _ := newTestVault(t, f, secrets)
	id, cb := startRound(t, v, f)
	q := cb.Query()
	cancel, _ := url.Parse("http://localhost:47811/callback?error=access_denied&state=" + url.QueryEscape(q.Get("state")))
	require.Contains(t, v.HandleRedirect(context.Background(), cancel), "cancelled")
	require.Equal(t, apperr.AccessDenied, mustWait(t, v, id).Code)
	_, err := secrets.Get("character:90000001")
	require.Error(t, err)
}

func TestRedirect_UnknownState(t *testing.T) {
	f := newFakeSSO(t)
	secrets := NewMemorySecrets()
	v, _ := newTestVault(t, f, secrets)
	u, _ := url.Parse("http://localhost:47811/callback?code=good&state=nope")
	require.Contains(t, v.HandleRedirect(context.Background(), u), "not active")
	require.Empty(t, v.List())
}

func TestWait_Timeout(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	clk := newTestClock()
	v.setNow(clk.Now)
	id, cb := startRound(t, v, f)
	clk.Advance(RoundTimeout)
	require.Equal(t, apperr.Timeout, mustWait(t, v, id).Code)
	require.Contains(t, v.HandleRedirect(context.Background(), cb), "not active")
}

func TestAdd_ScopeAsSingleString(t *testing.T) {
	f := newFakeSSO(t)
	f.scopes = "esi-location.read_online.v1"
	v, _ := newTestVault(t, f, NewMemorySecrets())
	id, cb := startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb)
	require.Equal(t, []string{"esi-location.read_online.v1"}, mustWait(t, v, id).Character.Scopes)
}

func TestAdd_RejectsTokenForAnotherClient(t *testing.T) {
	f := newFakeSSO(t)
	f.aud = []string{"other-client", "EVE Online"}
	v, _ := newTestVault(t, f, NewMemorySecrets())
	id, cb := startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb)
	require.Equal(t, apperr.SSOError, mustWait(t, v, id).Code)
	require.Empty(t, v.List())
}

func TestAccessToken_RefreshStoresRotatedToken(t *testing.T) {
	f := newFakeSSO(t)
	secrets := NewMemorySecrets()
	v, _ := newTestVault(t, f, secrets)
	id, cb := startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb)
	mustWait(t, v, id)
	f.refresh = "refresh-secret-r2"
	v.setNow(func() time.Time { return time.Now().Add(time.Hour) }) // the cached access token is expired
	tok, scopes, err := v.AccessToken(context.Background(), 90000001)
	require.NoError(t, err)
	require.NotEmpty(t, tok)
	require.Equal(t, []string{"esi-location.read_online.v1"}, scopes)
	got, err := secrets.Get("character:90000001")
	require.NoError(t, err)
	require.Equal(t, "refresh-secret-r2", got)
}

func TestOpenStore_KeychainUnavailable(t *testing.T) {
	_, err := OpenStore(t.TempDir(), failingSecrets{})
	require.Equal(t, apperr.KeychainUnavailable, apperr.CodeOf(err))
}

func TestListenCallback_PortBusy(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	defer ln.Close()
	_, err = ListenCallback(ln.Addr().(*net.TCPAddr).Port, http.NotFoundHandler())
	require.Equal(t, apperr.PortBusy, apperr.CodeOf(err))
	require.True(t, strings.Contains(err.Error(), "in use"))
}

type failingSecrets struct{}

func (failingSecrets) Set(string, string) error   { return errors.New("no secret service") }
func (failingSecrets) Get(string) (string, error) { return "", errors.New("no secret service") }
func (failingSecrets) Delete(string) error        { return errors.New("no secret service") }

func TestAccessToken_ConcurrentCallersShareOneRefresh(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	id, cb := startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb)
	mustWait(t, v, id)
	f.expIn = 3 * time.Hour
	v.setNow(func() time.Time { return time.Now().Add(time.Hour) }) // the cached access token is expired
	const n = 10
	toks := make([]string, n)
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			tok, _, err := v.AccessToken(context.Background(), 90000001)
			require.NoError(t, err)
			toks[i] = tok
		}()
	}
	wg.Wait()
	require.Equal(t, int64(1), f.refreshHits.Load())
	for _, tok := range toks {
		require.Equal(t, toks[0], tok)
	}
}

func TestRedirect_OtherSSOErrorIsNotACancel(t *testing.T) {
	f := newFakeSSO(t)
	secrets := NewMemorySecrets()
	v, _ := newTestVault(t, f, secrets)
	id, cb := startRound(t, v, f)
	u, _ := url.Parse("http://localhost:47811/callback?error=invalid_scope&state=" + url.QueryEscape(cb.Query().Get("state")))
	msg := v.HandleRedirect(context.Background(), u)
	require.Contains(t, msg, "Sign-in failed (invalid_scope)")
	require.NotContains(t, msg, "cancelled")
	r := mustWait(t, v, id)
	require.Equal(t, apperr.SSOError, r.Code)
	require.Contains(t, r.Message, "invalid_scope")
	require.Empty(t, v.List())
}

func TestRemove_WaitsForRefreshInFlight(t *testing.T) {
	f := newFakeSSO(t)
	secrets := NewMemorySecrets()
	v, _ := newTestVault(t, f, secrets)
	id, cb := startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb)
	mustWait(t, v, id)
	f.entered, f.gate = make(chan struct{}, 1), make(chan struct{})
	var release sync.Once
	openGate := func() { release.Do(func() { close(f.gate) }) }
	t.Cleanup(openGate)                                             // never leave the fake SSO blocked, even when an assertion fails
	v.setNow(func() time.Time { return time.Now().Add(time.Hour) }) // the cached access token is expired
	refreshed := make(chan struct{})
	go func() {
		_, _, _ = v.AccessToken(context.Background(), 90000001)
		close(refreshed)
	}()
	<-f.entered // the refresh is now blocked inside the token endpoint
	removed := make(chan error, 1)
	go func() { removed <- v.Remove(context.Background(), 90000001) }()
	select {
	case <-removed:
		t.Fatal("Remove returned while a refresh was in flight")
	case <-time.After(100 * time.Millisecond):
	}
	openGate()
	select {
	case err := <-removed:
		require.NoError(t, err)
	case <-time.After(3 * time.Second):
		t.Fatal("Remove never returned")
	}
	<-refreshed
	require.False(t, v.Has(90000001))
	_, err := secrets.Get("character:90000001")
	require.Error(t, err)
}

// TestDiscovery_Lazy: New never touches the network; the first vault use discovers, a failure answers sso_unavailable
// and is retried only after DiscoveryRetry.
func TestDiscovery_Lazy(t *testing.T) {
	f := newFakeSSO(t)
	dead := httptest.NewServer(http.NotFoundHandler())
	deadURL := dead.URL
	dead.Close()
	store, err := OpenStore(t.TempDir(), NewMemorySecrets())
	require.NoError(t, err)
	sso := &SSO{ClientID: f.clientID, HTTP: f.srv.Client(), UserAgent: "test"}
	v := New(Config{ClientID: f.clientID, MetadataURL: deadURL, LoopbackRedirect: "http://localhost:47811/callback",
		DefaultScopes: []string{"esi-location.read_online.v1"}}, sso, store)
	v.after = testAfter(t)
	clock := time.Now()
	v.setNow(func() time.Time { return clock })
	var changes []bool
	v.OnSSOChange(func(down bool) { changes = append(changes, down) })

	_, err = v.BeginAdd(nil, "", 0)
	require.Equal(t, apperr.SSOUnavailable, apperr.CodeOf(err))
	require.True(t, v.SSODown())

	v.cfg.MetadataURL = f.srv.URL + "/.well-known/oauth-authorization-server" // the SSO answers now
	clock = clock.Add(DiscoveryRetry - time.Second)
	_, err = v.BeginAdd(nil, "", 0)
	require.Equal(t, apperr.SSOUnavailable, apperr.CodeOf(err), "not retried before DiscoveryRetry")

	clock = clock.Add(2 * time.Second)
	r, err := v.BeginAdd(nil, "", 0)
	require.NoError(t, err)
	require.NotEmpty(t, r.ID)
	require.Contains(t, r.AuthorizeURL, f.srv.URL)
	require.False(t, v.SSODown())
	require.Equal(t, []bool{true, false}, changes)
}

func TestDiscovery_RefreshAnswersSSOUnavailable(t *testing.T) {
	f := newFakeSSO(t)
	secrets := NewMemorySecrets()
	v, _ := newTestVault(t, f, secrets)
	id, cb := startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb)
	mustWait(t, v, id)
	// A fresh SSO that has not discovered yet and cannot.
	v.sso = &SSO{ClientID: f.clientID, HTTP: f.srv.Client(), UserAgent: "test"}
	v.cfg.MetadataURL = "http://127.0.0.1:1/none"
	v.mu.Lock()
	delete(v.cache, 90000001)
	v.mu.Unlock()
	_, _, err := v.AccessToken(context.Background(), 90000001)
	require.Equal(t, apperr.SSOUnavailable, apperr.CodeOf(err))
}

// The index lists the character but the keychain has no entry for it: only a new sign-in helps.
func TestAccessToken_MissingTokenIsInvalidGrant(t *testing.T) {
	f := newFakeSSO(t)
	secrets := NewMemorySecrets()
	v, _ := newTestVault(t, f, secrets)
	id, cb := startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb)
	mustWait(t, v, id)
	require.NoError(t, secrets.Delete("character:90000001"))
	v.mu.Lock()
	delete(v.cache, 90000001)
	v.mu.Unlock()
	_, _, err := v.AccessToken(context.Background(), 90000001)
	require.Equal(t, apperr.InvalidGrant, apperr.CodeOf(err))
	require.Contains(t, err.Error(), "re-authorization needed")
}

// A refresh the SSO rejects with 400 invalid_grant marks the character; a later Put (a new sign-in) clears the mark.
func TestRefresh_InvalidGrantMarksNeedsReauth(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	id, cb := startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb)
	mustWait(t, v, id)
	require.False(t, v.List()[0].NeedsReauth)
	v.mu.Lock()
	delete(v.cache, 90000001)
	v.mu.Unlock()

	f.refreshFail.Store(http.StatusBadRequest)
	_, _, err := v.AccessToken(context.Background(), 90000001)
	require.Equal(t, apperr.InvalidGrant, apperr.CodeOf(err))
	require.True(t, v.List()[0].NeedsReauth)
	b, rerr := os.ReadFile(filepath.Join(v.store.dir, "characters.json"))
	require.NoError(t, rerr)
	require.Contains(t, string(b), `"needsReauth": true`)

	f.refreshFail.Store(0)
	id2, cb2 := startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb2)
	mustWait(t, v, id2)
	require.False(t, v.List()[0].NeedsReauth, "a successful Put clears the mark")
}

// A token endpoint that is down (5xx) is transient: nothing is marked and the code is sso_unavailable.
func TestRefresh_ServerErrorIsTransient(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	id, cb := startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb)
	mustWait(t, v, id)
	v.mu.Lock()
	delete(v.cache, 90000001)
	v.mu.Unlock()
	f.refreshFail.Store(http.StatusBadGateway)
	_, _, err := v.AccessToken(context.Background(), 90000001)
	require.Equal(t, apperr.SSOUnavailable, apperr.CodeOf(err))
	require.False(t, v.List()[0].NeedsReauth)
}

// A keychain without the token (a lost entry) marks the character too.
func TestRefresh_MissingTokenMarksNeedsReauth(t *testing.T) {
	f := newFakeSSO(t)
	secrets := NewMemorySecrets()
	v, _ := newTestVault(t, f, secrets)
	id, cb := startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb)
	mustWait(t, v, id)
	require.NoError(t, secrets.Delete("character:90000001"))
	v.mu.Lock()
	delete(v.cache, 90000001)
	v.mu.Unlock()
	_, _, err := v.AccessToken(context.Background(), 90000001)
	require.Equal(t, apperr.InvalidGrant, apperr.CodeOf(err))
	require.True(t, v.List()[0].NeedsReauth)
}

func mustWait(t *testing.T, v *Vault, id string) AddResult {
	t.Helper()
	r, err := v.Wait(context.Background(), id)
	require.NoError(t, err)
	return r
}

func freePort(t *testing.T) int {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	defer ln.Close()
	return ln.Addr().(*net.TCPAddr).Port
}

func dialable(port int) bool {
	c, err := net.DialTimeout("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)), time.Second)
	if err != nil {
		return false
	}
	_ = c.Close()
	return true
}

// V-round-deadline-from-begin: the 180 s start at BeginAdd, not at Wait.
func TestRound_DeadlineStartsAtBeginAdd(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	clk := newTestClock()
	v.setNow(clk.Now)
	begin := clk.Now()
	r, err := v.BeginAdd(nil, "", 0)
	require.NoError(t, err)
	require.Equal(t, begin.Add(RoundTimeout), r.Deadline)
	clk.Advance(RoundTimeout)
	done := make(chan AddResult, 1)
	go func() { done <- mustWait(t, v, r.ID) }()
	select {
	case res := <-done:
		require.Equal(t, apperr.Timeout, res.Code)
	case <-time.After(2 * time.Second):
		t.Fatal("Wait did not return at once for a round past its deadline")
	}
}

func TestSweeper_DropsUnwaitedAttempts(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	clk := newTestClock()
	v.setNow(clk.Now)
	id, cb := startRound(t, v, f)
	clk.Advance(RoundTimeout - time.Second)
	v.sweep()
	v.mu.Lock()
	require.Len(t, v.byID, 1, "still inside the deadline")
	v.mu.Unlock()
	clk.Advance(10*time.Second + time.Second) // 190 s after BeginAdd, plus the grace
	v.sweep()
	v.mu.Lock()
	require.Empty(t, v.byID)
	require.Empty(t, v.pending)
	v.mu.Unlock()
	require.Contains(t, v.HandleRedirect(context.Background(), cb), "not active")
	_, err := v.Wait(context.Background(), id)
	require.Equal(t, apperr.BadParams, apperr.CodeOf(err))
	require.Contains(t, err.Error(), "unknown attempt")
}

func TestCancel_WaitReturnsSkipped(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	id, cb := startRound(t, v, f)
	done := make(chan AddResult, 1)
	go func() { done <- mustWait(t, v, id) }()
	v.Cancel(id)
	select {
	case res := <-done:
		require.Equal(t, apperr.Skipped, res.Code)
	case <-time.After(2 * time.Second):
		t.Fatal("Wait did not return after Cancel")
	}
	require.Contains(t, v.HandleRedirect(context.Background(), cb), "not active")
	require.Empty(t, v.List())
}

func TestCancel_UnknownIsTrue(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	require.NotPanics(t, func() { v.Cancel("nope"); v.Cancel("nope") })
	id, _ := startRound(t, v, f)
	v.Cancel(id)
	v.Cancel(id) // idempotent
}

// V-listener-closes-idle: the callback listener lives while a round is pending.
func TestListener_ClosesWhenIdle(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	v.cfg.LoopbackPort = freePort(t)
	require.False(t, dialable(v.cfg.LoopbackPort), "nothing listens before the first round")
	r1, err := v.BeginAdd(nil, "", 0)
	require.NoError(t, err)
	r2, err := v.BeginAdd(nil, "", 0)
	require.NoError(t, err)
	require.True(t, dialable(v.cfg.LoopbackPort))
	v.Cancel(r1.ID)
	require.True(t, dialable(v.cfg.LoopbackPort), "one round is still pending")
	v.Cancel(r2.ID)
	require.False(t, dialable(v.cfg.LoopbackPort), "the last round ended")
	r3, err := v.BeginAdd(nil, "", 0)
	require.NoError(t, err)
	require.True(t, dialable(v.cfg.LoopbackPort), "the next round binds again")
	v.Cancel(r3.ID)
	require.False(t, dialable(v.cfg.LoopbackPort))
}

func TestListener_ClosesOnTimeoutAndSuccess(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	clk := newTestClock()
	v.setNow(clk.Now)
	v.cfg.LoopbackPort = freePort(t)
	_, err := v.BeginAdd(nil, "", 0)
	require.NoError(t, err)
	clk.Advance(RoundTimeout)
	v.sweep()
	require.False(t, dialable(v.cfg.LoopbackPort), "the sweeper ended the only round")
	id, cb := startRound(t, v, f)
	require.True(t, dialable(v.cfg.LoopbackPort))
	v.HandleRedirect(context.Background(), cb)
	require.Empty(t, mustWait(t, v, id).Code)
	require.False(t, dialable(v.cfg.LoopbackPort), "success ends the round")
}

func TestListener_PortBusyLeavesNothingPending(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	defer ln.Close()
	v.cfg.LoopbackPort = ln.Addr().(*net.TCPAddr).Port
	_, err = v.BeginAdd(nil, "", 0)
	require.Equal(t, apperr.PortBusy, apperr.CodeOf(err))
	v.mu.Lock()
	require.Empty(t, v.pending)
	require.Empty(t, v.byID)
	v.mu.Unlock()
}

// V-expect-other-not-added
func TestExpect_OtherNotInVaultIsNotAdded(t *testing.T) {
	f := newFakeSSO(t)
	secrets := NewMemorySecrets()
	v, _ := newTestVault(t, f, secrets)
	f.charID = 90000002
	id, cb := startRoundExpect(t, v, f, 90000001)
	msg := v.HandleRedirect(context.Background(), cb)
	require.NotContains(t, msg, f.name)
	r := mustWait(t, v, id)
	require.Equal(t, apperr.WrongCharacter, r.Code)
	require.Nil(t, r.Character)
	require.False(t, v.Has(90000002))
	require.Empty(t, v.List())
	_, err := secrets.Get("character:90000002")
	require.Error(t, err)
}

func TestExpect_OtherInVaultIsRefreshed(t *testing.T) {
	f := newFakeSSO(t)
	secrets := NewMemorySecrets()
	v, _ := newTestVault(t, f, secrets)
	f.charID, f.refresh = 90000002, "refresh-old"
	id, cb := startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb)
	require.Empty(t, mustWait(t, v, id).Code)

	f.refresh = "refresh-new"
	id, cb = startRoundExpect(t, v, f, 90000001)
	v.HandleRedirect(context.Background(), cb)
	r := mustWait(t, v, id)
	require.Equal(t, apperr.WrongCharacter, r.Code)
	got, err := secrets.Get("character:90000002")
	require.NoError(t, err)
	require.Equal(t, "refresh-new", got)
	require.Len(t, v.List(), 1)
}

func TestExpect_MatchingCharacterIsAdded(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	id, cb := startRoundExpect(t, v, f, 90000001)
	v.HandleRedirect(context.Background(), cb)
	r := mustWait(t, v, id)
	require.Empty(t, r.Code)
	require.Equal(t, int64(90000001), r.Character.ID)
}

// A re-authorization round for the expected, already-stored character is a success, not a duplicate.
func TestExpect_ReauthSuccessIsNotDuplicate(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	id, cb := startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb)
	mustWait(t, v, id)

	id2, cb2 := startRoundExpect(t, v, f, 90000001)
	text := v.HandleRedirect(context.Background(), cb2)
	r := mustWait(t, v, id2)
	require.Empty(t, r.Code)
	require.False(t, r.Duplicate)
	require.Equal(t, int64(90000001), r.Character.ID)
	require.Contains(t, text, "re-authorised. You can close this tab.")
	require.NotContains(t, text, "Pick another")
}

// A duplicate sign-in rewrites the refresh token, so it takes the character lock like a refresh does.
func TestRedirect_DuplicateTakesLock(t *testing.T) {
	f := newFakeSSO(t)
	secrets := NewMemorySecrets()
	v, _ := newTestVault(t, f, secrets)
	f.refresh, f.refreshGrant = "refresh-from-redirect", "refresh-from-refresh"
	id, cb := startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb)
	require.Empty(t, mustWait(t, v, id).Code)

	f.entered, f.gate = make(chan struct{}, 1), make(chan struct{})
	var release sync.Once
	openGate := func() { release.Do(func() { close(f.gate) }) }
	t.Cleanup(openGate)
	v.setNow(func() time.Time { return time.Now().Add(time.Hour) }) // the cached access token is expired
	refreshed := make(chan struct{})
	go func() {
		_, _, _ = v.AccessToken(context.Background(), 90000001)
		close(refreshed)
	}()
	<-f.entered // the refresh holds the character lock inside the token endpoint

	id2, cb2 := startRound(t, v, f)
	redirected := make(chan string, 1)
	go func() { redirected <- v.HandleRedirect(context.Background(), cb2) }()
	select {
	case <-redirected:
		t.Fatal("the duplicate sign-in finished while a refresh held the character lock")
	case <-time.After(150 * time.Millisecond):
	}
	openGate()
	<-refreshed
	require.Contains(t, <-redirected, "already in EVE-Cyno")
	require.True(t, mustWait(t, v, id2).Duplicate)
	got, err := secrets.Get("character:90000001")
	require.NoError(t, err)
	require.Equal(t, "refresh-from-redirect", got, "the sign-in is the later write")
}

func TestJWKS_UnknownKidRefetchesOnce(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	clk := newTestClock()
	v.setNow(clk.Now)
	v.sso.now = clk.Now
	id, cb := startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb)
	require.Empty(t, mustWait(t, v, id).Code)
	require.Equal(t, int64(1), f.jwksHits.Load())

	f.rotate("kid-2")
	id, cb = startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb)
	require.Empty(t, mustWait(t, v, id).Code, "one refetch finds the rotated key")
	require.Equal(t, int64(2), f.jwksHits.Load())

	f.rotate("kid-3")
	id, cb = startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb)
	require.Equal(t, apperr.SSOError, mustWait(t, v, id).Code, "a second unknown key id inside the minimum fails")
	require.Equal(t, int64(2), f.jwksHits.Load(), "and fetches nothing")

	clk.Advance(JWKSRefetchMin)
	id, cb = startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb)
	require.Empty(t, mustWait(t, v, id).Code)
	require.Equal(t, int64(3), f.jwksHits.Load())
}

func TestList_NoOwnerHash(t *testing.T) {
	f := newFakeSSO(t)
	v, dir := newTestVault(t, f, NewMemorySecrets())
	id, cb := startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb)
	require.Empty(t, mustWait(t, v, id).Code)
	b, err := json.Marshal(v.List())
	require.NoError(t, err)
	require.NotContains(t, string(b), "ownerHash")
	require.NotContains(t, string(b), "owner-hash-1")
	var rows []map[string]any
	require.NoError(t, json.Unmarshal(b, &rows))
	require.Len(t, rows, 1)
	for _, k := range []string{"id", "name", "scopes", "addedAt", "refreshedAt"} {
		require.Contains(t, rows[0], k)
	}
	_ = dir
}

// setSecrets lets a test make the keychain fail or panic after the store was opened.
type switchSecrets struct {
	*MemorySecrets
	failSet  bool
	panicSet bool
}

func (s *switchSecrets) Set(k, v string) error {
	if s.panicSet {
		panic("keychain exploded")
	}
	if s.failSet {
		return errors.New("locked")
	}
	return s.MemorySecrets.Set(k, v)
}

// The result code of vault.wait is a closed set: access_denied, sso_error, timeout, skipped, wrong_character,
// keychain_unavailable, or none. Each failure path maps to one of them, and no message carries a secret or a name.
func TestWait_ClosedSetOfCodes(t *testing.T) {
	redirect := func(t *testing.T, v *Vault, cb *url.URL, q string) {
		u, _ := url.Parse("http://localhost:47811/callback?" + q + "&state=" + url.QueryEscape(cb.Query().Get("state")))
		v.HandleRedirect(context.Background(), u)
	}
	allowed := []string{"", apperr.AccessDenied, apperr.SSOError, apperr.Timeout, apperr.Skipped, apperr.WrongCharacter, apperr.KeychainUnavailable}
	check := func(t *testing.T, f *fakeSSO, want, msg string, r AddResult) {
		require.Contains(t, allowed, r.Code)
		require.Equal(t, want, r.Code)
		require.Equal(t, msg, r.Message)
		for _, secret := range []string{"good", f.name, "refresh-secret", "owner-hash", f.clientID} {
			require.NotContains(t, r.Message, secret)
		}
	}
	t.Run("access_denied", func(t *testing.T) {
		f := newFakeSSO(t)
		v, _ := newTestVault(t, f, NewMemorySecrets())
		id, cb := startRound(t, v, f)
		redirect(t, v, cb, "error=access_denied")
		check(t, f, apperr.AccessDenied, "", mustWait(t, v, id))
	})
	t.Run("sso error", func(t *testing.T) {
		f := newFakeSSO(t)
		v, _ := newTestVault(t, f, NewMemorySecrets())
		id, cb := startRound(t, v, f)
		redirect(t, v, cb, "error=invalid_scope")
		check(t, f, apperr.SSOError, "the SSO returned error invalid_scope", mustWait(t, v, id))
	})
	t.Run("exchange fails", func(t *testing.T) {
		f := newFakeSSO(t)
		v, _ := newTestVault(t, f, NewMemorySecrets())
		id, cb := startRound(t, v, f)
		redirect(t, v, cb, "code=bad")
		check(t, f, apperr.SSOError, "token exchange failed", mustWait(t, v, id))
	})
	t.Run("verification fails", func(t *testing.T) {
		f := newFakeSSO(t)
		f.aud = []string{"other-client", "EVE Online"}
		v, _ := newTestVault(t, f, NewMemorySecrets())
		id, cb := startRound(t, v, f)
		redirect(t, v, cb, "code=good")
		check(t, f, apperr.SSOError, "token verification failed", mustWait(t, v, id))
	})
	t.Run("keychain fails", func(t *testing.T) {
		f := newFakeSSO(t)
		sec := &switchSecrets{MemorySecrets: NewMemorySecrets()}
		v, _ := newTestVault(t, f, sec)
		sec.failSet = true
		id, cb := startRound(t, v, f)
		redirect(t, v, cb, "code=good")
		check(t, f, apperr.KeychainUnavailable, "the OS keychain did not take the token", mustWait(t, v, id))
	})
	t.Run("timeout", func(t *testing.T) {
		f := newFakeSSO(t)
		v, _ := newTestVault(t, f, NewMemorySecrets())
		clk := newTestClock()
		v.setNow(clk.Now)
		id, _ := startRound(t, v, f)
		clk.Advance(RoundTimeout)
		check(t, f, apperr.Timeout, "", mustWait(t, v, id))
	})
	t.Run("skipped", func(t *testing.T) {
		f := newFakeSSO(t)
		v, _ := newTestVault(t, f, NewMemorySecrets())
		id, _ := startRound(t, v, f)
		v.Cancel(id)
		check(t, f, apperr.Skipped, "", mustWait(t, v, id))
	})
	t.Run("wrong character", func(t *testing.T) {
		f := newFakeSSO(t)
		v, _ := newTestVault(t, f, NewMemorySecrets())
		id, cb := startRoundExpect(t, v, f, 1)
		redirect(t, v, cb, "code=good")
		check(t, f, apperr.WrongCharacter, "", mustWait(t, v, id))
	})
	t.Run("success has no code", func(t *testing.T) {
		f := newFakeSSO(t)
		v, _ := newTestVault(t, f, NewMemorySecrets())
		id, cb := startRound(t, v, f)
		redirect(t, v, cb, "code=good")
		r := mustWait(t, v, id)
		require.Empty(t, r.Code)
		b, _ := json.Marshal(r)
		require.NotContains(t, string(b), "ownerHash", "the host never gets the owner hash, not even through wait")
	})
}

// A returning character is never narrowed: the new token and scopes replace the old ones only when they include
// every stored scope.
func TestReturningCharacter_NeverNarrowed(t *testing.T) {
	for _, tc := range []struct {
		name   string
		expect int64 // 0: a plain duplicate; else the round expects another character
		code   string
		dup    bool
	}{{"duplicate", 0, "", true}, {"expect mismatch", 90000002, apperr.WrongCharacter, false}} {
		t.Run(tc.name, func(t *testing.T) {
			f := newFakeSSO(t)
			secrets := NewMemorySecrets()
			v, _ := newTestVault(t, f, secrets)
			f.scopes, f.refresh = []string{"a", "b"}, "old-token"
			id, cb := startRound(t, v, f)
			v.HandleRedirect(context.Background(), cb)
			require.Empty(t, mustWait(t, v, id).Code)

			f.scopes, f.refresh = []string{"a"}, "narrow-token"
			id, cb = startRoundExpect(t, v, f, tc.expect)
			v.HandleRedirect(context.Background(), cb)
			r := mustWait(t, v, id)
			require.Equal(t, tc.code, r.Code)
			require.Equal(t, tc.dup, r.Duplicate)
			got, _ := secrets.Get("character:90000001")
			require.Equal(t, "old-token", got, "a narrower sign-in keeps the old token")
			c, _ := v.store.Get(90000001)
			require.Equal(t, []string{"a", "b"}, c.Scopes)
			_, scopes, err := v.AccessToken(context.Background(), 90000001)
			require.NoError(t, err)
			require.Equal(t, []string{"a", "b"}, scopes, "the cached access token is not the narrow one")

			f.scopes, f.refresh = []string{"a", "b", "c"}, "wide-token"
			id, cb = startRoundExpect(t, v, f, tc.expect)
			v.HandleRedirect(context.Background(), cb)
			r = mustWait(t, v, id)
			require.Equal(t, tc.code, r.Code)
			require.Equal(t, tc.dup, r.Duplicate)
			got, _ = secrets.Get("character:90000001")
			require.Equal(t, "wide-token", got)
			c, _ = v.store.Get(90000001)
			require.Equal(t, []string{"a", "b", "c"}, c.Scopes)
		})
	}
}

// A panic while a redirect is processed must not leave the round claimed: Wait returns and the listener closes.
func TestHandleRedirect_PanicEndsTheRound(t *testing.T) {
	f := newFakeSSO(t)
	sec := &switchSecrets{MemorySecrets: NewMemorySecrets()}
	v, _ := newTestVault(t, f, sec)
	v.cfg.LoopbackPort = freePort(t)
	id, cb := startRound(t, v, f)
	require.True(t, dialable(v.cfg.LoopbackPort))
	sec.panicSet = true
	require.Panics(t, func() { v.HandleRedirect(context.Background(), cb) })
	done := make(chan AddResult, 1)
	go func() { done <- mustWait(t, v, id) }()
	select {
	case r := <-done:
		require.Equal(t, apperr.SSOError, r.Code)
	case <-time.After(2 * time.Second):
		t.Fatal("Wait blocked on a round whose redirect panicked")
	}
	require.False(t, dialable(v.cfg.LoopbackPort))
}

// The sockets close before end returns, so the next BeginAdd never meets our own port as busy.
func TestListener_RebindRightAfterEnd(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	v.cfg.LoopbackPort = freePort(t)
	for i := 0; i < 100; i++ {
		r, err := v.BeginAdd(nil, "", 0)
		require.NoError(t, err, "round %d", i)
		v.Cancel(r.ID)
	}
}

// markedCharacter signs a character in and marks it, as a rejected refresh token would.
func markedCharacter(t *testing.T, f *fakeSSO, v *Vault) {
	t.Helper()
	id, cb := startRound(t, v, f)
	v.HandleRedirect(context.Background(), cb)
	require.Empty(t, mustWait(t, v, id).Code)
	v.store.MarkReauth(90000001)
	require.True(t, v.List()[0].NeedsReauth)
	v.mu.Lock()
	delete(v.cache, 90000001)
	v.mu.Unlock()
}

// A marked character's token is dead: a sign-in that gives fewer scopes replaces it instead of being refused.
func TestMarkedCharacterNoSupersetRefusal(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	f.scopes = []string{"a", "b"}
	markedCharacter(t, f, v)

	f.scopes, f.refresh = []string{"a"}, "fresh-token"
	id, cb := startRoundExpect(t, v, f, 90000001)
	v.HandleRedirect(context.Background(), cb)
	r := mustWait(t, v, id)
	require.Empty(t, r.Code)
	require.False(t, r.Duplicate)
	c, _ := v.store.Get(90000001)
	require.False(t, c.NeedsReauth)
	require.Equal(t, []string{"a"}, c.Scopes)
}

// A marked character answers invalid_grant without calling the SSO token endpoint.
func TestMarkedCharacterNoTokenCall(t *testing.T) {
	f := newFakeSSO(t)
	v, _ := newTestVault(t, f, NewMemorySecrets())
	markedCharacter(t, f, v)
	before := f.refreshHits.Load()
	_, _, err := v.AccessToken(context.Background(), 90000001)
	require.Equal(t, apperr.InvalidGrant, apperr.CodeOf(err))
	_, err = v.RefreshWithScopes(context.Background(), 90000001, nil)
	require.Equal(t, apperr.InvalidGrant, apperr.CodeOf(err))
	require.Equal(t, before, f.refreshHits.Load(), "no token call")
}

func TestOpenStore_CorruptIndexIsVaultCorrupt(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, "characters.json"), []byte("{not json"), 0o600))
	_, err := OpenStore(dir, NewMemorySecrets())
	require.Equal(t, apperr.VaultCorrupt, apperr.CodeOf(err))
}
