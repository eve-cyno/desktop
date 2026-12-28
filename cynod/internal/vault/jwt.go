package vault

import (
	"context"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
	"github.com/golang-jwt/jwt/v5"
)

// Scopes accepts the JWT "scp" claim as a string (one scope) or an array.
type Scopes []string

func (s *Scopes) UnmarshalJSON(b []byte) error {
	var one string
	if err := json.Unmarshal(b, &one); err == nil {
		*s = Scopes{one}
		return nil
	}
	var many []string
	if err := json.Unmarshal(b, &many); err != nil {
		return err
	}
	*s = many
	return nil
}

// Claims are the EVE SSO access-token claims cynod uses.
type Claims struct {
	jwt.RegisteredClaims
	Name   string `json:"name"`
	Owner  string `json:"owner"`
	Scopes Scopes `json:"scp"`
}

// CharacterID parses sub = "CHARACTER:EVE:<id>".
func (c Claims) CharacterID() (int64, error) {
	const prefix = "CHARACTER:EVE:"
	if !strings.HasPrefix(c.Subject, prefix) {
		return 0, fmt.Errorf("unexpected sub %q", c.Subject)
	}
	return strconv.ParseInt(strings.TrimPrefix(c.Subject, prefix), 10, 64)
}

var acceptedIssuers = []string{"login.eveonline.com", "https://login.eveonline.com"}

// JWKSRefetchMin is the shortest time between two JWKS fetches that an unknown key id triggers: a rotated key is
// found after one refetch, and a token with a made-up key id cannot make cynod hammer the SSO.
const JWKSRefetchMin = 60 * time.Second

const jwksMaxAge = 5 * time.Minute

type jwksCache struct {
	mu         sync.Mutex
	keys       map[string]*rsa.PublicKey
	fetched    time.Time
	kidRefetch time.Time // the last fetch an unknown key id triggered
}

func (s *SSO) clock() time.Time {
	if s.now != nil {
		return s.now()
	}
	return time.Now()
}

// Verify checks the RS256 signature against the SSO's JWKS, expiry, issuer, and that aud holds both
// "EVE Online" and our client id. A key id the cached set does not know triggers one refetch, at most once per
// JWKSRefetchMin.
func (s *SSO) Verify(ctx context.Context, raw string) (Claims, error) {
	var fetchErr error
	keyFunc := func(t *jwt.Token) (any, error) {
		kid, _ := t.Header["kid"].(string)
		k, err := s.keyFor(ctx, kid)
		if err != nil {
			var fe fetchError
			if errors.As(err, &fe) {
				fetchErr = err
			}
			return nil, err
		}
		return k, nil
	}
	var c Claims
	_, err := jwt.ParseWithClaims(raw, &c, keyFunc, jwt.WithValidMethods([]string{"RS256"}), jwt.WithAudience("EVE Online"), jwt.WithExpirationRequired())
	if fetchErr != nil {
		return Claims{}, fetchErr
	}
	if err != nil {
		return Claims{}, apperr.New(apperr.InvalidToken, "%v", err)
	}
	if !slices.Contains(acceptedIssuers, c.Issuer) {
		return Claims{}, apperr.New(apperr.InvalidToken, "unexpected issuer %q", c.Issuer)
	}
	if !slices.Contains(c.Audience, s.ClientID) {
		return Claims{}, apperr.New(apperr.InvalidToken, "token was issued to another application")
	}
	return c, nil
}

type fetchError struct{ error }

func (e fetchError) Unwrap() error { return e.error }

// keyFor returns the key with the given id, fetching the set when it is missing, stale, or does not hold the id (the
// latter at most once per JWKSRefetchMin).
func (s *SSO) keyFor(ctx context.Context, kid string) (*rsa.PublicKey, error) {
	s.jwks.mu.Lock()
	defer s.jwks.mu.Unlock()
	now := s.clock()
	if s.jwks.keys == nil || now.Sub(s.jwks.fetched) >= jwksMaxAge {
		if err := s.fetchKeysLocked(ctx, now); err != nil {
			return nil, fetchError{err}
		}
	}
	if k, ok := s.jwks.keys[kid]; ok {
		return k, nil
	}
	if s.jwks.kidRefetch.IsZero() || now.Sub(s.jwks.kidRefetch) >= JWKSRefetchMin {
		s.jwks.kidRefetch = now
		if err := s.fetchKeysLocked(ctx, now); err != nil {
			return nil, fetchError{err}
		}
		if k, ok := s.jwks.keys[kid]; ok {
			return k, nil
		}
	}
	return nil, fmt.Errorf("unknown signing key %q", kid)
}

func (s *SSO) fetchKeysLocked(ctx context.Context, now time.Time) error {
	var doc struct {
		Keys []struct{ Kid, Kty, N, E string } `json:"keys"`
	}
	if err := s.getJSON(ctx, s.ep.JWKS, &doc); err != nil {
		return fmt.Errorf("sso jwks: %w", err)
	}
	keys := map[string]*rsa.PublicKey{}
	for _, k := range doc.Keys {
		if k.Kty != "RSA" {
			continue
		}
		n, err1 := base64.RawURLEncoding.DecodeString(k.N)
		e, err2 := base64.RawURLEncoding.DecodeString(k.E)
		if err1 != nil || err2 != nil {
			continue
		}
		keys[k.Kid] = &rsa.PublicKey{N: new(big.Int).SetBytes(n), E: int(new(big.Int).SetBytes(e).Int64())}
	}
	s.jwks.keys, s.jwks.fetched = keys, now
	return nil
}
