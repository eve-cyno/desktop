package broker

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

const corpAssetsScope = "esi-assets.read_corporation_assets.v1"

func lookup(p LookupParams) LookupParams {
	p.PluginID, p.PluginVersion = "dev.example.a", "1.2.3"
	if p.CharacterID == 0 {
		p.CharacterID = 90000001
	}
	if p.IDs == nil {
		p.IDs = []int64{11, 22}
	}
	return p
}

type seenRequest struct {
	method, path, auth, body string
}

func lookupServer(t *testing.T, status int, answer string) (*httptest.Server, func() []seenRequest) {
	var mu sync.Mutex
	var seen []seenRequest
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		seen = append(seen, seenRequest{r.Method, r.URL.Path, r.Header.Get("Authorization"), string(body)})
		mu.Unlock()
		w.Header().Set("Expires", time.Now().Add(time.Hour).UTC().Format(http.TimeFormat))
		w.Header().Set("ETag", `"x"`)
		w.WriteHeader(status)
		_, _ = w.Write([]byte(answer))
	}))
	t.Cleanup(srv.Close)
	return srv, func() []seenRequest { mu.Lock(); defer mu.Unlock(); return append([]seenRequest(nil), seen...) }
}

func TestLookup_Requests(t *testing.T) {
	srv, seen := lookupServer(t, 200, `[{"item_id":11}]`)
	all := []string{assetsScope, corpAssetsScope}
	b, err := New(fakeTokens{scopes: all}, srv.URL)
	require.NoError(t, err)
	cases := []struct {
		p    LookupParams
		path string
		auth string
	}{
		{LookupParams{Kind: "character_asset_names"}, "/characters/90000001/assets/names", "Bearer access-token"},
		{LookupParams{Kind: "character_asset_locations"}, "/characters/90000001/assets/locations", "Bearer access-token"},
		{LookupParams{Kind: "corporation_asset_names", CorporationID: 98000001}, "/corporations/98000001/assets/names", "Bearer access-token"},
		{LookupParams{Kind: "corporation_asset_locations", CorporationID: 98000001}, "/corporations/98000001/assets/locations", "Bearer access-token"},
		{LookupParams{Kind: "universe_names"}, "/universe/names", ""},
	}
	for _, c := range cases {
		res, err := b.Lookup(context.Background(), lookup(c.p), all)
		require.NoError(t, err, c.p.Kind)
		require.Equal(t, 200, res.Status)
		require.JSONEq(t, `[{"item_id":11}]`, string(res.Body))
	}
	got := seen()
	require.Len(t, got, len(cases))
	for i, c := range cases {
		require.Equal(t, http.MethodPost, got[i].method)
		require.Equal(t, c.path, got[i].path)
		require.Equal(t, c.auth, got[i].auth, c.p.Kind)
		require.JSONEq(t, `[11,22]`, got[i].body)
	}
	raw, err := json.Marshal(LookupResult{Status: 200, Body: json.RawMessage(`null`)})
	require.NoError(t, err)
	require.JSONEq(t, `{"status":200,"body":null}`, string(raw))
}

func TestLookup_NothingIsCached(t *testing.T) {
	srv, seen := lookupServer(t, 200, `[]`)
	b, err := New(fakeTokens{scopes: []string{assetsScope}}, srv.URL)
	require.NoError(t, err)
	for range 2 {
		_, err := b.Lookup(context.Background(), lookup(LookupParams{Kind: "character_asset_names"}), []string{assetsScope})
		require.NoError(t, err)
	}
	require.Len(t, seen(), 2, "an Expires header does not make a POST cacheable")
}

func TestLookup_Refusals(t *testing.T) {
	srv, seen := lookupServer(t, 200, `[]`)
	ids := func(n int) []int64 {
		out := make([]int64, n)
		for i := range out {
			out[i] = int64(i + 1)
		}
		return out
	}
	cases := []struct {
		name    string
		p       LookupParams
		granted []string
		scopes  []string
		want    string
	}{
		{"unknown kind", LookupParams{Kind: "universe_ids"}, nil, nil, apperr.BadParams},
		{"empty kind", LookupParams{}, nil, nil, apperr.BadParams},
		{"no ids", LookupParams{Kind: "universe_names", IDs: []int64{}}, nil, nil, apperr.BadParams},
		{"1001 ids", LookupParams{Kind: "universe_names", IDs: ids(1001)}, nil, nil, apperr.BadParams},
		{"zero id", LookupParams{Kind: "universe_names", IDs: []int64{1, 0}}, nil, nil, apperr.BadParams},
		{"duplicate id", LookupParams{Kind: "universe_names", IDs: []int64{7, 8, 7}}, nil, nil, apperr.BadParams},
		{"authed lookup without a character", LookupParams{Kind: "character_asset_names", CharacterID: -1}, []string{assetsScope}, []string{assetsScope}, apperr.BadParams},
		{"negative id", LookupParams{Kind: "universe_names", IDs: []int64{-5}}, nil, nil, apperr.BadParams},
		{"corporation kind without corporation id", LookupParams{Kind: "corporation_asset_names"}, []string{corpAssetsScope}, []string{corpAssetsScope}, apperr.BadParams},
		{"corporation id on a character kind", LookupParams{Kind: "character_asset_names", CorporationID: 5}, []string{assetsScope}, []string{assetsScope}, apperr.BadParams},
		{"corporation id on universe_names", LookupParams{Kind: "universe_names", CorporationID: 5}, nil, nil, apperr.BadParams},
		{"negative corporation id", LookupParams{Kind: "corporation_asset_names", CorporationID: -1}, []string{corpAssetsScope}, []string{corpAssetsScope}, apperr.BadParams},
		{"bad plugin id", LookupParams{Kind: "universe_names"}, nil, nil, apperr.BadParams},
		{"manifest lacks the scope", LookupParams{Kind: "character_asset_names"}, nil, []string{assetsScope}, apperr.ScopeMissing},
		{"character lacks the scope", LookupParams{Kind: "character_asset_names"}, []string{assetsScope}, nil, apperr.ScopeMissing},
		{"manifest lacks the corporation scope", LookupParams{Kind: "corporation_asset_locations", CorporationID: 5}, []string{assetsScope}, []string{corpAssetsScope}, apperr.ScopeMissing},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			b, err := New(fakeTokens{scopes: c.scopes}, srv.URL)
			require.NoError(t, err)
			p := lookup(c.p)
			if c.name == "bad plugin id" {
				p.PluginID = "Bad"
			}
			_, err = b.Lookup(context.Background(), p, c.granted)
			require.Equal(t, c.want, apperr.CodeOf(err), "%v", err)
		})
	}
	require.Empty(t, seen(), "no refused call reached ESI")
}

func TestLookup_ExactlyThousandIDs(t *testing.T) {
	srv, seen := lookupServer(t, 200, `[]`)
	b, err := New(fakeTokens{}, srv.URL)
	require.NoError(t, err)
	ids := make([]int64, 1000)
	for i := range ids {
		ids[i] = int64(i + 1)
	}
	_, err = b.Lookup(context.Background(), lookup(LookupParams{Kind: "universe_names", IDs: ids}), nil)
	require.NoError(t, err)
	require.Len(t, seen(), 1)
}

func TestLookup_PublicKindNeverFetchesToken(t *testing.T) {
	srv, _ := lookupServer(t, 200, `[]`)
	b, err := New(noTokens{t}, srv.URL)
	require.NoError(t, err)
	_, err = b.Lookup(context.Background(), lookup(LookupParams{Kind: "universe_names"}), nil)
	require.NoError(t, err)
}

func TestLookup_ErrorsCountAndShareApplies(t *testing.T) {
	srv, _ := lookupServer(t, 404, `{"error":"x"}`)
	now := time.Now()
	b, err := New(fakeTokens{}, srv.URL, WithClock(func() time.Time { return now }))
	require.NoError(t, err)
	res, err := b.Lookup(context.Background(), lookup(LookupParams{Kind: "universe_names"}), nil)
	require.NoError(t, err)
	require.Equal(t, 404, res.Status, "the status is the answer, as for get")
	for i := 1; i < ErrorBudget; i++ {
		now = now.Add(2 * time.Second)
		_, err := b.Lookup(context.Background(), lookup(LookupParams{Kind: "universe_names"}), nil)
		require.NoError(t, err)
	}
	_, err = b.Lookup(context.Background(), lookup(LookupParams{Kind: "universe_names"}), nil)
	require.Equal(t, apperr.RateLimited, apperr.CodeOf(err), "paused after the error budget")

	// the rate share: ShareBurst calls at one instant, then empty
	srv2, _ := lookupServer(t, 200, `[]`)
	b2, err := New(fakeTokens{}, srv2.URL, WithClock(func() time.Time { return now }))
	require.NoError(t, err)
	for i := 0; i < ShareBurst; i++ {
		_, err := b2.Lookup(context.Background(), lookup(LookupParams{Kind: "universe_names"}), nil)
		require.NoError(t, err)
	}
	_, err = b2.Lookup(context.Background(), lookup(LookupParams{Kind: "universe_names"}), nil)
	require.Equal(t, apperr.RateLimited, apperr.CodeOf(err))
}

func TestLookup_DeadlineIsTimeout(t *testing.T) {
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { <-release }))
	defer srv.Close()
	defer close(release)
	b, err := New(fakeTokens{}, srv.URL, WithCallDeadline(100*time.Millisecond))
	require.NoError(t, err)
	_, err = b.Lookup(context.Background(), lookup(LookupParams{Kind: "universe_names"}), nil)
	require.Equal(t, apperr.Timeout, apperr.CodeOf(err))
}

func TestLookupRoutes_ScopesAreKnown(t *testing.T) {
	for kind, r := range lookupRoutes {
		if r.Scope == "" {
			require.Equal(t, "universe_names", kind)
			continue
		}
		require.True(t, scopeInGenerated(r.Scope), kind)
	}
}

func scopeInGenerated(s string) bool {
	for _, r := range generatedRoutes {
		if r.Scope == s {
			return true
		}
	}
	return false
}
