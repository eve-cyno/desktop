package main

import (
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
	"github.com/eve-cyno/desktop/cynod/internal/broker"
	"github.com/eve-cyno/desktop/cynod/internal/vault"
)

const rotChar = 90000001

// rotationSSO is an SSO whose refresh_token grant rotates r1 to r2 and can be held: a refresh signals entered, then
// waits until open is called.
type rotationSSO struct {
	srv     *httptest.Server
	key     *rsa.PrivateKey
	entered chan struct{}
	gate    chan struct{}
	once    sync.Once
	hits    atomic.Int32
}

func (s *rotationSSO) open() { s.once.Do(func() { close(s.gate) }) }

func newRotationSSO(t *testing.T) *rotationSSO {
	s := &rotationSSO{entered: make(chan struct{}, 16), gate: make(chan struct{})}
	var err error
	s.key, err = rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	b64 := func(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }
	mux := http.NewServeMux()
	mux.HandleFunc("/.well-known/oauth-authorization-server", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]string{"issuer": "https://login.eveonline.com",
			"authorization_endpoint": "https://login.eveonline.com/v2/oauth/authorize",
			"token_endpoint":         s.srv.URL + "/v2/oauth/token", "jwks_uri": s.srv.URL + "/oauth/jwks"})
	})
	mux.HandleFunc("/oauth/jwks", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"keys": []map[string]string{{"kid": "k1", "kty": "RSA", "alg": "RS256",
			"n": b64(s.key.N.Bytes()), "e": b64(big.NewInt(int64(s.key.E)).Bytes())}}})
	})
	mux.HandleFunc("/v2/oauth/token", func(w http.ResponseWriter, r *http.Request) {
		if r.ParseForm() != nil || r.Form.Get("grant_type") != "refresh_token" || r.Form.Get("refresh_token") != "r1" {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error":"invalid_grant"}`))
			return
		}
		s.hits.Add(1)
		s.entered <- struct{}{}
		<-s.gate
		tok := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.MapClaims{"sub": "CHARACTER:EVE:90000001", "name": "Fixture",
			"owner": "o", "scp": []string{scopeOnline}, "aud": []string{"test-client", "EVE Online"},
			"iss": "https://login.eveonline.com", "exp": time.Now().Add(20 * time.Minute).Unix()})
		tok.Header["kid"] = "k1"
		signed, err := tok.SignedString(s.key)
		if err != nil {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"access_token": signed, "expires_in": 1199, "token_type": "Bearer",
			"refresh_token": "r2"})
	})
	s.srv = httptest.NewServer(mux)
	t.Cleanup(s.srv.Close)
	t.Cleanup(s.open) // registered last, runs first: never leave a handler blocked behind Close
	return s
}

// rotationRig serves cynod with one character (refresh token r1, no access token yet) over the rotation SSO; up is the
// ESI the broker calls, with deadline as its call deadline.
func rotationRig(t *testing.T, deadline time.Duration) (*rig, *rotationSSO, *vault.MemorySecrets) {
	sso := newRotationSSO(t)
	dir := t.TempDir()
	stamp := time.Now().UTC().Format(time.RFC3339)
	require.NoError(t, os.WriteFile(filepath.Join(dir, "characters.json"), []byte(`[{"id":90000001,"name":"Fixture","scopes":["`+
		scopeOnline+`"],"addedAt":"`+stamp+`","refreshedAt":"`+stamp+`"}]`), 0o600))
	secrets := vault.NewMemorySecrets()
	require.NoError(t, secrets.Set("character:90000001", "r1"))
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(`{"ok":true}`)) }))
	t.Cleanup(up.Close)
	d := deps(secrets)
	d.metadataURL = sso.srv.URL + "/.well-known/oauth-authorization-server"
	d.newBroker = func(ts broker.TokenSource, opts ...broker.Option) (*broker.Broker, error) {
		return broker.New(ts, up.URL, append(opts, broker.WithCallDeadline(deadline))...)
	}
	r := startServeIn(t, d, dir)
	r.waitState("")
	return r, sso, secrets
}

// send writes one request and does not wait for its answer.
func (r *rig) send(id int64, method string, params any) {
	r.t.Helper()
	b, err := json.Marshal(map[string]any{"id": id, "method": method, "params": params})
	require.NoError(r.t, err)
	_, err = r.in.Write(append(b, '\n'))
	require.NoError(r.t, err)
}

// cynod's shutdown during a token rotation (the SSO has the refresh request, so r1 is spent) waits for the rotation:
// r2 is in the keychain when serve returns.
func TestServe_ShutdownWaitsForATokenRotation(t *testing.T) {
	r, sso, secrets := rotationRig(t, broker.CallDeadline)
	r.send(1000, "vault.refresh", map[string]any{"characterId": rotChar})
	<-sso.entered
	time.AfterFunc(300*time.Millisecond, sso.open)
	r.cancel()
	var err error
	select {
	case err = <-r.done:
	case <-time.After(5 * time.Second):
		t.Fatal("serve did not stop")
	}
	r.done <- err // the rig's cleanup waits for it too
	require.NoError(t, err)
	got, err := secrets.Get("character:90000001")
	require.NoError(t, err)
	require.Equal(t, "r2", got, "serve returned before the rotated refresh token was stored")
}

// esi.get calls that wait for a character's lock while a rotation their first caller left holds it leave at the call
// deadline and free their plugin slots: a later call of the same plugin gets one at once.
func TestServe_LockWaitersFreeTheirSlots(t *testing.T) {
	r, sso, _ := rotationRig(t, 200*time.Millisecond)
	get := func(id, char int64, path string) {
		r.send(id, "esi.get", map[string]any{"characterId": char, "path": path, "pluginId": "dev.example.a", "pluginVersion": "1.0.0",
			"granted": []string{scopeOnline}})
	}
	get(2000, rotChar, "/characters/90000001/online") // starts the rotation, which the SSO holds
	<-sso.entered
	for i := int64(1); i <= broker.MaxInFlight; i++ { // these wait for the lock, each in one of the plugin's slots
		get(2000+i, rotChar, "/characters/90000001/online")
	}
	for i := int64(0); i <= broker.MaxInFlight; i++ {
		m := r.waitFor(func(m map[string]any) bool { return m["id"] == float64(2000+i) })
		require.Equal(t, apperr.Timeout, errCode(m), "call %d: %v", i, m)
	}
	res := r.call("esi.get", map[string]any{"characterId": 0, "path": "/status", "pluginId": "dev.example.a", "pluginVersion": "1.0.0"})
	require.NotContains(t, res, "error", "%v", res["error"])
	require.EqualValues(t, 1, sso.hits.Load(), "one refresh: the waiters sent none")
	sso.open() // the rotation ends before the cleanup stops serve, which would wait for it
}
