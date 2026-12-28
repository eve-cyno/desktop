package vault

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/stretchr/testify/require"
)

// fakeSSO is a stand-in for login.eveonline.com: metadata, JWKS and the token endpoint.
type fakeSSO struct {
	t            *testing.T
	srv          *httptest.Server
	key          *rsa.PrivateKey
	clientID     string
	charID       int64
	name         string
	scopes       any      // []string, or a string for the one-scope form EVE sends
	aud          []string // nil means [clientID, "EVE Online"]
	challenge    map[string]string
	refresh      string
	refreshGrant string // when set, the refresh_token grant answers with this refresh token instead of refresh
	kid          string // the signing key id; "test" when empty
	jwksHits     atomic.Int64
	expIn        time.Duration // access token lifetime; 0 means 20 minutes
	refreshHits  atomic.Int64
	refreshFail  atomic.Int64  // when set, the refresh_token grant answers with this HTTP status
	entered      chan struct{} // when set, a refresh signals here, then blocks until gate is closed
	gate         chan struct{}
	onExchange   func() // when set, runs while the SSO answers an authorization code (before the answer is written)
}

func b64(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }

func newFakeSSO(t *testing.T) *fakeSSO {
	f := &fakeSSO{t: t, clientID: "test-client", charID: 90000001, name: "Ąśka Test",
		scopes: []string{"esi-location.read_online.v1"}, challenge: map[string]string{}, refresh: "refresh-secret-r1"}
	var err error
	f.key, err = rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	mux := http.NewServeMux()
	mux.HandleFunc("/.well-known/oauth-authorization-server", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]string{
			"issuer": "https://login.eveonline.com", "authorization_endpoint": f.srv.URL + "/v2/oauth/authorize",
			"token_endpoint": f.srv.URL + "/v2/oauth/token", "jwks_uri": f.srv.URL + "/oauth/jwks"})
	})
	mux.HandleFunc("/oauth/jwks", func(w http.ResponseWriter, _ *http.Request) {
		f.jwksHits.Add(1)
		_ = json.NewEncoder(w).Encode(map[string]any{"keys": []map[string]string{{"kid": f.keyID(), "kty": "RSA",
			"alg": "RS256", "n": b64(f.key.N.Bytes()), "e": b64(big.NewInt(int64(f.key.E)).Bytes())}}})
	})
	mux.HandleFunc("/v2/oauth/token", f.token)
	f.srv = httptest.NewServer(mux)
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeSSO) keyID() string {
	if f.kid == "" {
		return "test"
	}
	return f.kid
}

// rotate switches the SSO to a new signing key under a new id; the JWKS then lists only the new key.
func (f *fakeSSO) rotate(kid string) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(f.t, err)
	f.key, f.kid = key, kid
}

func (f *fakeSSO) token(w http.ResponseWriter, r *http.Request) {
	require.NoError(f.t, r.ParseForm())
	require.Equal(f.t, f.clientID, r.Form.Get("client_id"))
	refresh := f.refresh
	switch r.Form.Get("grant_type") {
	case "authorization_code":
		want, ok := f.challenge[r.Form.Get("code")]
		if !ok || Challenge(r.Form.Get("code_verifier")) != want {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, `{"error":"invalid_grant","error_description":"bad code or verifier"}`)
			return
		}
		if f.onExchange != nil {
			f.onExchange()
		}
	case "refresh_token":
		f.refreshHits.Add(1)
		if f.gate != nil {
			f.entered <- struct{}{}
			<-f.gate
		}
		time.Sleep(20 * time.Millisecond) // widen the window for concurrent callers
		if st := int(f.refreshFail.Load()); st != 0 {
			w.WriteHeader(st)
			if st == http.StatusBadRequest {
				_, _ = io.WriteString(w, `{"error":"invalid_grant","error_description":"token revoked"}`)
			}
			return
		}
		if f.refreshGrant != "" {
			refresh = f.refreshGrant
		}
	default:
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	aud := f.aud
	if aud == nil {
		aud = []string{f.clientID, "EVE Online"}
	}
	expIn := f.expIn
	if expIn == 0 {
		expIn = 20 * time.Minute
	}
	tok := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.MapClaims{
		"sub": fmt.Sprintf("CHARACTER:EVE:%d", f.charID), "name": f.name, "owner": "owner-hash-1", "scp": f.scopes,
		"aud": aud, "iss": "https://login.eveonline.com", "exp": time.Now().Add(expIn).Unix()})
	tok.Header["kid"] = f.keyID()
	signed, err := tok.SignedString(f.key)
	require.NoError(f.t, err)
	_ = json.NewEncoder(w).Encode(map[string]any{"access_token": signed, "expires_in": 1199,
		"token_type": "Bearer", "refresh_token": refresh})
}

// testClock is a clock a test moves by hand.
type testClock struct {
	mu sync.Mutex
	t  time.Time
}

func newTestClock() *testClock { return &testClock{t: time.Now()} }
func (c *testClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}
func (c *testClock) Advance(d time.Duration) { c.mu.Lock(); c.t = c.t.Add(d); c.mu.Unlock() }

func newTestVault(t *testing.T, f *fakeSSO, secrets Secrets) (*Vault, string) {
	sso := &SSO{ClientID: f.clientID, HTTP: f.srv.Client(), UserAgent: "test"}
	require.NoError(t, sso.Discover(context.Background(), f.srv.URL+"/.well-known/oauth-authorization-server"))
	dir := t.TempDir()
	store, err := OpenStore(dir, secrets)
	require.NoError(t, err)
	v := New(Config{ClientID: f.clientID, LoopbackRedirect: "http://localhost:47811/callback",
		DefaultScopes: []string{"esi-location.read_online.v1"}}, sso, store)
	v.after = testAfter(t) // no timer fires; tests move the clock and call sweep
	return v, dir
}

// testAfter is the vault's timer in a test: it never fires while the test runs, and its channel is closed when the test
// ends, which ends the sweeper (sweepLoop) instead of leaving it blocked for the rest of the test binary.
func testAfter(t *testing.T) func(time.Duration) <-chan time.Time {
	ch := make(chan time.Time)
	t.Cleanup(func() { close(ch) })
	return func(time.Duration) <-chan time.Time { return ch }
}

// startRound begins a round and returns its attempt id and the redirect the SSO would send for code "good".
func startRound(t *testing.T, v *Vault, f *fakeSSO) (string, *url.URL) {
	return startRoundExpect(t, v, f, 0)
}

func startRoundExpect(t *testing.T, v *Vault, f *fakeSSO, expect int64) (string, *url.URL) {
	r, err := v.BeginAdd(nil, "", expect)
	require.NoError(t, err)
	u, err := url.Parse(r.AuthorizeURL)
	require.NoError(t, err)
	f.challenge["good"] = u.Query().Get("code_challenge")
	cb, err := url.Parse("http://localhost:47811/callback?code=good&state=" + url.QueryEscape(u.Query().Get("state")))
	require.NoError(t, err)
	return r.ID, cb
}
