package vault

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

// MetadataURL is the EVE SSO's OAuth metadata document.
const MetadataURL = "https://login.eveonline.com/.well-known/oauth-authorization-server"

// Endpoints come from the metadata document, never hard-coded.
type Endpoints struct {
	Issuer        string `json:"issuer"`
	Authorization string `json:"authorization_endpoint"`
	Token         string `json:"token_endpoint"`
	JWKS          string `json:"jwks_uri"`
}

// SSO talks to the EVE SSO as a public PKCE client (no secret).
type SSO struct {
	ClientID  string
	HTTP      *http.Client
	UserAgent string
	ep        Endpoints
	jwks      jwksCache
	now       func() time.Time // the clock; nil means time.Now (a test injects its own)
}

// TokenResponse is the token endpoint's answer. Never log it.
type TokenResponse struct {
	AccessToken  string `json:"access_token"`
	ExpiresIn    int    `json:"expires_in"`
	TokenType    string `json:"token_type"`
	RefreshToken string `json:"refresh_token"`
}

// Discover loads the endpoints from the metadata document.
func (s *SSO) Discover(ctx context.Context, metadataURL string) error {
	var ep Endpoints
	if err := s.getJSON(ctx, metadataURL, &ep); err != nil {
		return fmt.Errorf("sso metadata: %w", err)
	}
	if ep.Authorization == "" || ep.Token == "" || ep.JWKS == "" {
		return fmt.Errorf("sso metadata: missing endpoints in %s", metadataURL)
	}
	s.ep = ep
	return nil
}

// Discovered reports whether Discover has succeeded.
func (s *SSO) Discovered() bool { return s.ep.Token != "" }

// AuthorizeURL builds one round's authorize URL. prompt is "" or "login".
func (s *SSO) AuthorizeURL(redirectURI, state, challenge string, scopes []string, prompt string) string {
	q := url.Values{}
	q.Set("response_type", "code")
	q.Set("client_id", s.ClientID)
	q.Set("redirect_uri", redirectURI)
	q.Set("scope", strings.Join(scopes, " "))
	q.Set("state", state)
	q.Set("code_challenge", challenge)
	q.Set("code_challenge_method", "S256")
	if prompt != "" {
		q.Set("prompt", prompt)
	}
	// Encode writes spaces as "+"; the SSO documents %20. No other value can hold a literal "+"
	// (state and challenge are base64url, the rest are fixed ASCII).
	return s.ep.Authorization + "?" + strings.ReplaceAll(q.Encode(), "+", "%20")
}

// Exchange trades an authorization code for tokens.
func (s *SSO) Exchange(ctx context.Context, code, verifier string) (TokenResponse, error) {
	return s.token(ctx, url.Values{"grant_type": {"authorization_code"}, "code": {code},
		"client_id": {s.ClientID}, "code_verifier": {verifier}})
}

// Refresh gets a new access token; scopes, when set, asks the SSO to narrow the grant.
func (s *SSO) Refresh(ctx context.Context, refreshToken string, scopes []string) (TokenResponse, error) {
	form := url.Values{"grant_type": {"refresh_token"}, "refresh_token": {refreshToken}, "client_id": {s.ClientID}}
	if len(scopes) > 0 {
		form.Set("scope", strings.Join(scopes, " "))
	}
	return s.token(ctx, form)
}

func (s *SSO) token(ctx context.Context, form url.Values) (TokenResponse, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.ep.Token, strings.NewReader(form.Encode()))
	if err != nil {
		return TokenResponse{}, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("User-Agent", s.UserAgent)
	resp, err := s.HTTP.Do(req)
	if err != nil {
		return TokenResponse{}, apperr.New(apperr.SSOUnavailable, "the EVE SSO is not reachable: %v", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return TokenResponse{}, apperr.New(apperr.SSOUnavailable, "the EVE SSO is not reachable: %v", err)
	}
	if resp.StatusCode != http.StatusOK {
		var e struct {
			Error string `json:"error"`
			Desc  string `json:"error_description"`
		}
		_ = json.Unmarshal(body, &e) // keep only the SSO's error code and description, never the body
		// Only a 400 invalid_grant says the refresh token (or code) is dead; a 5xx or a throttle is transient.
		if resp.StatusCode == http.StatusBadRequest && e.Error == "invalid_grant" {
			return TokenResponse{}, apperr.New(apperr.InvalidGrant, "token endpoint %d: %s %s", resp.StatusCode, e.Error, e.Desc)
		}
		if resp.StatusCode >= 500 || resp.StatusCode == http.StatusTooManyRequests {
			return TokenResponse{}, apperr.New(apperr.SSOUnavailable, "token endpoint %d", resp.StatusCode)
		}
		return TokenResponse{}, apperr.New(apperr.SSOError, "token endpoint %d: %s %s", resp.StatusCode, e.Error, e.Desc)
	}
	var tr TokenResponse
	if err := json.Unmarshal(body, &tr); err != nil {
		return TokenResponse{}, fmt.Errorf("sso token: decode: %w", err)
	}
	return tr, nil
}

func (s *SSO) getJSON(ctx context.Context, u string, v any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", s.UserAgent)
	resp, err := s.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("GET %s: %d", u, resp.StatusCode)
	}
	return json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(v)
}
