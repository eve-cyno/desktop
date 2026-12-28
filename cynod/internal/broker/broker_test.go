package broker

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
	"github.com/stretchr/testify/require"
)

type fakeTokens struct{ scopes []string }

func (f fakeTokens) AccessToken(context.Context, int64) (string, []string, error) {
	return "access-token", f.scopes, nil
}

// noTokens fails the test when the broker asks for a token.
type noTokens struct{ t *testing.T }

func (n noTokens) AccessToken(context.Context, int64) (string, []string, error) {
	n.t.Helper()
	n.t.Error("the broker fetched a token for a public route")
	return "", nil, nil
}

func TestGet_PublicRouteRevalidatesWithETag(t *testing.T) {
	var hits, conditional atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if r.Header.Get("If-None-Match") == `"v1"` {
			conditional.Add(1)
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("ETag", `"v1"`)
		w.Header().Set("Expires", time.Now().Add(-time.Second).UTC().Format(http.TimeFormat))
		w.Header().Set("X-ESI-Error-Limit-Remain", "100")
		_, _ = w.Write([]byte(`{"players":1}`))
	}))
	defer srv.Close()
	b, err := New(fakeTokens{}, srv.URL)
	require.NoError(t, err)
	first, err := b.Get(context.Background(), withPlugin(GetParams{Path: "/status"}), nil)
	require.NoError(t, err)
	require.Equal(t, 200, first.Status)
	second, err := b.Get(context.Background(), withPlugin(GetParams{Path: "/status"}), nil)
	require.NoError(t, err)
	require.JSONEq(t, `{"players":1}`, string(second.Body))
	require.Equal(t, int32(1), conditional.Load())
}

func TestGet_RouteTable(t *testing.T) {
	const (
		online     = "esi-location.read_online.v1"
		wallet     = "esi-wallet.read_character_wallet.v1"
		skillqueue = "esi-skills.read_skillqueue.v1"
	)
	all := []string{online, wallet}
	cases := []struct {
		name    string
		p       GetParams
		granted []string
		scopes  []string // the character's scopes
		want    string
	}{
		{"manifest lacks the route's scope", withPlugin(GetParams{CharacterID: 1, Path: "/characters/1/wallet"}), []string{online}, all, apperr.ScopeMissing},
		{"character lacks the route's scope", withPlugin(GetParams{CharacterID: 1, Path: "/characters/1/online"}), []string{online}, []string{wallet}, apperr.ScopeMissing},
		{"a route the old table lacked: manifest lacks its scope", withPlugin(GetParams{CharacterID: 9, Path: "/characters/9/skillqueue"}), []string{online}, all, apperr.ScopeMissing},
		{"a route the old table lacked: the character lacks its scope", withPlugin(GetParams{CharacterID: 9, Path: "/characters/9/skillqueue"}), []string{skillqueue}, all, apperr.ScopeMissing},
		{"a corporation route is authenticated too", withPlugin(GetParams{CharacterID: 9, Path: "/corporations/5/assets"}), []string{online}, all, apperr.ScopeMissing},
		{"another character's id in the path", withPlugin(GetParams{CharacterID: 1, Path: "/characters/2/online"}), []string{online}, all, apperr.NotPermitted},
		{"UUID route without the manifest's scope", withPlugin(GetParams{CharacterID: 9, Path: "/corporations/5/projects/3868eaed-8278-4cb7-9709-7d7de9c20dc7"}), []string{online}, all, apperr.ScopeMissing},
		{"trailing slash", withPlugin(GetParams{CharacterID: 1, Path: "/characters/1/online/"}), []string{online}, all, apperr.BadParams},
		{"trailing slash on a public path", withPlugin(GetParams{Path: "/status/"}), nil, nil, apperr.BadParams},
		{"dot-dot", withPlugin(GetParams{CharacterID: 1, Path: "/characters/1/online/../wallet"}), []string{online}, all, apperr.BadParams},
		{"double slash", withPlugin(GetParams{Path: "/status//x"}), nil, nil, apperr.BadParams},
		{"query string", withPlugin(GetParams{Path: "/status?x=1"}), nil, nil, apperr.BadParams},
		{"fragment", withPlugin(GetParams{Path: "/status#x"}), nil, nil, apperr.BadParams},
		{"NUL forging a cache partition", withPlugin(GetParams{Path: "/status\x00partition\x00plugin:a"}), nil, nil, apperr.BadParams},
		{"newline", withPlugin(GetParams{Path: "/status\n"}), nil, nil, apperr.BadParams},
		{"DEL", withPlugin(GetParams{Path: "/status\x7f"}), nil, nil, apperr.BadParams},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			b, err := New(fakeTokens{scopes: c.scopes}, "http://127.0.0.1:1")
			require.NoError(t, err)
			_, err = b.Get(context.Background(), c.p, c.granted)
			require.Equal(t, c.want, apperr.CodeOf(err), "%v", err)
		})
	}
}

// The route table is matched on whole segments: the scope a path needs comes from the table, a path that matches nothing is public.
func TestGet_RouteTableMatching(t *testing.T) {
	const (
		location   = "esi-location.read_location.v1"
		skillqueue = "esi-skills.read_skillqueue.v1"
		projects   = "esi-corporations.read_projects.v1"
	)
	var auth atomic.Value
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth.Store(r.Header.Get("Authorization"))
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	granted := []string{location, skillqueue, projects}
	for _, c := range []struct {
		name, path string
		char       int64
		wantAuth   string
		wantCode   string
	}{
		{"location", "/characters/9/location", 9, "Bearer access-token", ""},
		{"skillqueue", "/characters/9/skillqueue", 9, "Bearer access-token", ""},
		{"character id of another character", "/characters/9/location", 8, "", apperr.NotPermitted},
		{"a non-numeric corporation id matches nothing and is public", "/corporations/abc/assets", 9, "", ""},
		{"a non-numeric character id matches nothing and is public", "/characters/abc/location", 9, "", ""},
		{"an extra segment matches nothing and is public", "/characters/9/location/x", 9, "", ""},
		{"a UUID parameter gets a token", "/corporations/5/projects/3868eaed-8278-4cb7-9709-7d7de9c20dc7", 9, "Bearer access-token", ""},
		{"a UUID in capitals gets a token", "/corporations/5/projects/3868EAED-8278-4CB7-9709-7D7DE9C20DC7", 9, "Bearer access-token", ""},
		{"a non-UUID in a UUID segment matches nothing and is public", "/corporations/5/projects/not-a-uuid", 9, "", ""},
		{"a UUID-shaped string with a wrong group length is public", "/corporations/5/projects/3868eaed-8278-4cb7-9709-7d7de9c20dc", 9, "", ""},
		{"a UUID in an integer segment is public", "/corporations/3868eaed-8278-4cb7-9709-7d7de9c20dc7/projects/3868eaed-8278-4cb7-9709-7d7de9c20dc7", 9, "", ""},
		{"contribution of another character", "/corporations/5/projects/3868eaed-8278-4cb7-9709-7d7de9c20dc7/contribution/8", 9, "", apperr.NotPermitted},
		{"contribution of the call's character", "/corporations/5/projects/3868eaed-8278-4cb7-9709-7d7de9c20dc7/contribution/9", 9, "Bearer access-token", ""},
		{"a public character route", "/characters/9/portrait", 9, "", ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			auth.Store("")
			b, err := New(fakeTokens{scopes: granted}, srv.URL)
			require.NoError(t, err)
			_, err = b.Get(context.Background(), withPlugin(GetParams{CharacterID: c.char, Path: c.path}), granted)
			if c.wantCode != "" {
				require.Equal(t, c.wantCode, apperr.CodeOf(err), "%v", err)
				return
			}
			require.NoError(t, err)
			require.Equal(t, c.wantAuth, auth.Load())
		})
	}
}

func TestGet_PublicRouteNeverFetchesToken(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		require.Empty(t, r.Header.Get("Authorization"))
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	b, err := New(noTokens{t}, srv.URL)
	require.NoError(t, err)
	_, err = b.Get(context.Background(), withPlugin(GetParams{CharacterID: 1, Path: "/status"}), []string{"esi-location.read_online.v1"})
	require.NoError(t, err)
}

func TestGet_AuthenticatedRouteSendsBearer(t *testing.T) {
	var auth atomic.Value
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth.Store(r.Header.Get("Authorization"))
		_, _ = w.Write([]byte(`{"online":true}`))
	}))
	defer srv.Close()
	const online = "esi-location.read_online.v1"
	b, err := New(fakeTokens{scopes: []string{online}}, srv.URL)
	require.NoError(t, err)
	res, err := b.Get(context.Background(), withPlugin(GetParams{CharacterID: 1, Path: "/characters/1/online"}), []string{online})
	require.NoError(t, err)
	require.Equal(t, 200, res.Status)
	require.Equal(t, "Bearer access-token", auth.Load())
}

func TestGet_NonJSONBodyBecomesJSONString(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		w.WriteHeader(http.StatusBadGateway)
		_, _ = w.Write([]byte("<html>bad gateway</html>"))
	}))
	defer srv.Close()
	b, err := New(fakeTokens{}, srv.URL)
	require.NoError(t, err)
	res, err := b.Get(context.Background(), withPlugin(GetParams{Path: "/status"}), nil)
	require.NoError(t, err)
	require.Equal(t, 502, res.Status)
	require.True(t, json.Valid(res.Body), string(res.Body))
	require.JSONEq(t, `"<html>bad gateway</html>"`, string(res.Body))
	_, err = json.Marshal(res)
	require.NoError(t, err)
}

func TestGet_EmptyBodyBecomesNull(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) }))
	defer srv.Close()
	b, err := New(fakeTokens{}, srv.URL)
	require.NoError(t, err)
	res, err := b.Get(context.Background(), withPlugin(GetParams{Path: "/status"}), nil)
	require.NoError(t, err)
	require.JSONEq(t, `null`, string(res.Body))
}

func TestGet_OutsideRouteTableFetchesNoToken(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	b, err := New(noTokens{t}, srv.URL)
	require.NoError(t, err)
	_, err = b.Get(context.Background(), withPlugin(GetParams{CharacterID: 1, Path: "/characters/1/portrait"}), []string{"esi-mail.read_mail.v1"})
	require.NoError(t, err)
}

// withPlugin fills the plugin identity every call carries.
func withPlugin(p GetParams) GetParams {
	if p.PluginID == "" {
		p.PluginID = "dev.example.a"
	}
	if p.PluginVersion == "" {
		p.PluginVersion = "1.2.3"
	}
	return p
}

func plugin(id string, p GetParams) GetParams { p.PluginID = id; return withPlugin(p) }

func TestGet_CachePerPlugin(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		w.Header().Set("Expires", time.Now().Add(time.Hour).UTC().Format(http.TimeFormat))
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	b, err := New(fakeTokens{}, srv.URL)
	require.NoError(t, err)
	get := func(id string) {
		_, err := b.Get(context.Background(), plugin(id, GetParams{Path: "/status"}), nil)
		require.NoError(t, err)
	}
	get("dev.example.a")
	get("dev.example.b")
	require.Equal(t, int32(2), hits.Load(), "two plugins do not share a cache entry")
	get("dev.example.a")
	require.Equal(t, int32(2), hits.Load(), "the same plugin does")
}

func TestGet_UserAgentAndCompat(t *testing.T) {
	var ua, compatHdr atomic.Value
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ua.Store(r.Header.Get("User-Agent"))
		compatHdr.Store(r.Header.Get("X-Compatibility-Date"))
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	b, err := New(fakeTokens{}, srv.URL, WithHostVersion("0.9.1"))
	require.NoError(t, err)
	for i, c := range []struct{ manifest, want string }{{"2027-01-01", "2026-08-18"}, {"2026-05-01", "2026-05-01"}, {"", "2026-08-18"}} {
		_, err := b.Get(context.Background(), withPlugin(GetParams{Path: "/status", CompatDate: c.manifest, PluginID: "dev.example.c" + string(rune('a'+i))}), nil)
		require.NoError(t, err)
		require.Equal(t, c.want, compatHdr.Load(), c.manifest)
	}
	_, err = b.Get(context.Background(), withPlugin(GetParams{Path: "/status", PluginID: "dev.example.a", CompatDate: "2026-05-01"}), nil)
	require.NoError(t, err)
	require.Contains(t, ua.Load(), "desktop-0.9.1")
	require.Regexp(t, ` plugin/dev\.example\.a@1\.2\.3$`, ua.Load())
}

func TestGet_BadIdentity(t *testing.T) {
	b, err := New(fakeTokens{}, "http://127.0.0.1:1")
	require.NoError(t, err)
	for name, p := range map[string]GetParams{
		"no id":         {Path: "/status", PluginVersion: "1.0.0"},
		"two-label id":  {Path: "/status", PluginID: "a.b", PluginVersion: "1.0.0"},
		"id with quote": {Path: "/status", PluginID: `dev.ex"ample.a`, PluginVersion: "1.0.0"},
		"id with NUL":   {Path: "/status", PluginID: "dev.example.a\x00b", PluginVersion: "1.0.0"},
		"no version":    {Path: "/status", PluginID: "dev.example.a"},
		"version space": {Path: "/status", PluginID: "dev.example.a", PluginVersion: "1.0 0"},
		"version long":  {Path: "/status", PluginID: "dev.example.a", PluginVersion: strings.Repeat("1", 65)},
		"bad compat":    {Path: "/status", PluginID: "dev.example.a", PluginVersion: "1.0.0", CompatDate: "2026-5-1"},
	} {
		_, err := b.Get(context.Background(), p, nil)
		require.Equal(t, apperr.BadParams, apperr.CodeOf(err), name)
	}
	// the longest id still gets a usable User-Agent
	long := "dev." + strings.Repeat("x", 90) + ".a"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(`{}`)) }))
	defer srv.Close()
	b, _ = New(fakeTokens{}, srv.URL)
	_, err = b.Get(context.Background(), GetParams{Path: "/status", PluginID: long, PluginVersion: strings.Repeat("1", 64)}, nil)
	require.NoError(t, err)
}

func TestGet_ResultHasNoRateLimitData(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("ETag", `"v1"`)
		w.Header().Set("X-ESI-Error-Limit-Remain", "100")
		_, _ = w.Write([]byte(`{"a":1}`))
	}))
	defer srv.Close()
	b, err := New(fakeTokens{}, srv.URL)
	require.NoError(t, err)
	res, err := b.Get(context.Background(), withPlugin(GetParams{Path: "/status"}), nil)
	require.NoError(t, err)
	raw, err := json.Marshal(res)
	require.NoError(t, err)
	var m map[string]json.RawMessage
	require.NoError(t, json.Unmarshal(raw, &m))
	keys := []string{}
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	require.Equal(t, []string{"body", "etag", "expiresAt", "fromCache", "lastModified", "pages", "status"}, keys)
}

func TestBudget_ShareBurst(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	bd := newBudget(func() time.Time { return now })
	for i := 0; i < ShareBurst; i++ {
		require.NoError(t, bd.Take("a", "character:1"))
	}
	err := bd.Take("a", "character:1")
	require.Equal(t, apperr.RateLimited, apperr.CodeOf(err))
	require.Contains(t, err.Error(), "plugin rate share exhausted")
	require.NoError(t, bd.Take("b", "character:1"), "another plugin is unaffected")
	require.NoError(t, bd.Take("a", "character:2"), "another character of the same plugin has its own bucket")
	require.NoError(t, bd.Take("a", "public"))
	now = now.Add(time.Second)
	require.NoError(t, bd.Take("a", "character:1"), "one token comes back per second")
	require.Error(t, bd.Take("a", "character:1"))
}

// takeAll spends n tokens at one instant and requires every one to pass.
func takeAll(t *testing.T, bd *Budget, plugin, bucketName string, n int) {
	t.Helper()
	for i := 0; i < n; i++ {
		require.NoError(t, bd.Take(plugin, bucketName), "call %d of %s", i+1, plugin)
	}
}

func TestBudget_MarketOrderBurst(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	bd := newBudget(func() time.Time { return now })
	takeAll(t, bd, "a", marketOrderBucket, 250)
	err := bd.Take("a", marketOrderBucket)
	require.Equal(t, apperr.RateLimited, apperr.CodeOf(err), "the 251st call at once")
	require.Contains(t, err.Error(), "plugin rate share exhausted")
	takeAll(t, bd, "a", "public", 20)
	require.Error(t, bd.Take("a", "public"), "every other public route keeps the small share")
	takeAll(t, bd, "a", "character:1", 20)
	require.Error(t, bd.Take("a", "character:1"), "a character bucket still stops at 20")
	now = now.Add(time.Second)
	takeAll(t, bd, "a", marketOrderBucket, 1)
	require.Error(t, bd.Take("a", marketOrderBucket), "one token comes back per second")
}

func TestBudget_MarketOrderSharedByAllPlugins(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	bd := newBudget(func() time.Time { return now })
	takeAll(t, bd, "a", marketOrderBucket, 200)
	takeAll(t, bd, "b", marketOrderBucket, 200)
	takeAll(t, bd, "c", marketOrderBucket, 100)
	for _, p := range []string{"a", "b", "c", "d"} {
		err := bd.Take(p, marketOrderBucket)
		require.Equal(t, apperr.RateLimited, apperr.CodeOf(err), "all plugins together stop at 500")
		require.Contains(t, err.Error(), "plugin rate share exhausted", "plugins match this text")
	}
	require.NoError(t, bd.Take("d", "public"), "the shared bucket holds only market order calls")
	now = now.Add(time.Second)
	takeAll(t, bd, "a", marketOrderBucket, 1)
	takeAll(t, bd, "b", marketOrderBucket, 1)
	takeAll(t, bd, "c", marketOrderBucket, 1)
	require.Error(t, bd.Take("d", marketOrderBucket), "three tokens a second come back for all plugins")
}

func TestBudget_RefusedMarketOrderCallTakesNothing(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	bd := newBudget(func() time.Time { return now })
	// Refused by the plugin's own bucket: the shared one keeps its 250.
	takeAll(t, bd, "a", marketOrderBucket, 250)
	for i := 0; i < 50; i++ {
		require.Error(t, bd.Take("a", marketOrderBucket))
	}
	takeAll(t, bd, "b", marketOrderBucket, 10)
	takeAll(t, bd, "c", marketOrderBucket, 240)
	// Refused by the shared bucket: c keeps the 10 left in its own.
	for i := 0; i < 50; i++ {
		require.Error(t, bd.Take("c", marketOrderBucket))
	}
	now = now.Add(4 * time.Second) // 12 back in the shared bucket, 4 in c's
	takeAll(t, bd, "c", marketOrderBucket, 12)
}

func TestBudget_RefundGoesToBothAndNeverOverTheSize(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	bd := newBudget(func() time.Time { return now })
	takeAll(t, bd, "a", marketOrderBucket, 250)
	takeAll(t, bd, "b", marketOrderBucket, 250)
	bd.Refund("a", marketOrderBucket)
	takeAll(t, bd, "a", marketOrderBucket, 1) // needs a token in both buckets
	require.Error(t, bd.Take("a", marketOrderBucket))

	bd = newBudget(func() time.Time { return now })
	for _, c := range []struct {
		bucket string
		size   int
	}{{marketOrderBucket, 250}, {"public", 20}, {"character:1", 20}} {
		takeAll(t, bd, "a", c.bucket, 1)
		for i := 0; i < 5; i++ {
			bd.Refund("a", c.bucket)
		}
		takeAll(t, bd, "a", c.bucket, c.size)
		require.Error(t, bd.Take("a", c.bucket), "%s holds %d", c.bucket, c.size)
	}
	takeAll(t, bd, "b", marketOrderBucket, 250)
	require.Error(t, bd.Take("c", marketOrderBucket), "the refunds left the shared bucket at 500")
}

// The large burst is for the region order books only: some of ESI's other public groups are far smaller (activity: 30 tokens
// in 15 minutes). The small bucket is emptied first, so a route that wrongly has the large one would pass here.
func TestGet_OnlyMarketOrdersHaveTheLargeBurst(t *testing.T) {
	var sent atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		sent.Add(1)
		_, _ = w.Write([]byte(`[]`))
	}))
	defer srv.Close()
	now := time.Now()
	b, err := New(fakeTokens{}, srv.URL, WithClock(func() time.Time { return now }))
	require.NoError(t, err)
	get := func(path string, query map[string]any) error {
		_, err := b.Get(context.Background(), withPlugin(GetParams{Path: path, Query: query}), nil)
		return err
	}
	for i := 1; i <= ShareBurst; i++ {
		require.NoError(t, get("/universe/types/"+strconv.Itoa(i), nil))
	}
	for _, path := range []string{"/industry/systems", "/markets/prices", "/markets/10000002/history"} {
		require.Equal(t, apperr.RateLimited, apperr.CodeOf(get(path, nil)), "%s shares the small bucket", path)
	}
	for i := 1; i <= MarketOrderBurst; i++ {
		require.NoError(t, get("/markets/10000002/orders", map[string]any{"type_id": float64(i)}))
	}
	require.Equal(t, apperr.RateLimited, apperr.CodeOf(get("/markets/10000002/orders", map[string]any{"type_id": float64(9999)})))
	require.EqualValues(t, ShareBurst+MarketOrderBurst, sent.Load(), "a refused call sends nothing")
}

func TestBudget_PauseAndResume(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	bd := newBudget(func() time.Time { return now })
	var pauses []string
	bd.onPause = func(p string, until time.Time) { pauses = append(pauses, p+"@"+until.Sub(now).String()) }
	for i := 0; i < ErrorBudget-1; i++ {
		bd.Record("a", 404)
	}
	bd.Record("a", 200)
	bd.Record("a", 304)
	_, paused := bd.Paused("a")
	require.False(t, paused, "2xx and 304 do not count")
	bd.Record("a", 500)
	until, paused := bd.Paused("a")
	require.True(t, paused)
	require.Equal(t, now.Add(PauseFor), until)
	bd.Record("a", 404) // while paused: nothing new
	require.Equal(t, []string{"a@1m0s"}, pauses, "one event per pause")
	now = now.Add(PauseFor)
	_, paused = bd.Paused("a")
	require.False(t, paused)
}

func TestBudget_WindowIsRolling(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	bd := newBudget(func() time.Time { return now })
	for i := 0; i < ErrorBudget-1; i++ {
		bd.Record("a", 404)
	}
	now = now.Add(ErrorWindow + time.Second)
	bd.Record("a", 404)
	_, paused := bd.Paused("a")
	require.False(t, paused, "old errors left the window")
}

// B-error-budget-isolated: one plugin hammering ESI with bad ids is paused; another keeps its access.
func TestGet_ErrorBudgetIsolated(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if r.URL.Path == "/status" {
			_, _ = w.Write([]byte(`{}`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer srv.Close()
	now := time.Unix(1_000_000, 0)
	b, err := New(fakeTokens{}, srv.URL, WithClock(func() time.Time { return now }))
	require.NoError(t, err)
	var events []string
	b.OnPaused(func(id string, until time.Time) { events = append(events, id) })
	a, bb := "dev.example.a", "dev.example.b"
	for i := 0; i < ErrorBudget; i++ {
		res, err := b.Get(context.Background(), plugin(a, GetParams{Path: "/universe/types/" + strconv.Itoa(900000+i)}), nil)
		require.NoError(t, err)
		require.Equal(t, 404, res.Status)
		now = now.Add(time.Second) // the share refills one token a second
	}
	before := hits.Load()
	_, err = b.Get(context.Background(), plugin(a, GetParams{Path: "/status"}), nil)
	require.Equal(t, apperr.RateLimited, apperr.CodeOf(err))
	require.Contains(t, err.Error(), "paused after too many ESI errors")
	require.Equal(t, before, hits.Load(), "no upstream call while paused")
	_, err = b.Get(context.Background(), plugin(a, GetParams{Path: "/status"}), nil)
	require.Error(t, err)
	require.Equal(t, []string{a}, events, "one esi.paused per pause")
	_, err = b.Get(context.Background(), plugin(bb, GetParams{Path: "/status"}), nil)
	require.NoError(t, err, "another plugin still reaches ESI")
	now = now.Add(PauseFor)
	_, err = b.Get(context.Background(), plugin(a, GetParams{Path: "/status"}), nil)
	require.NoError(t, err, "after the pause the plugin works again")
}

// A date the manifest schema accepts by pattern but that is not a real date falls back to the default.
func TestGet_ImpossibleCompatDateFallsBack(t *testing.T) {
	var compatHdr atomic.Value
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		compatHdr.Store(r.Header.Get("X-Compatibility-Date"))
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	b, err := New(fakeTokens{}, srv.URL)
	require.NoError(t, err)
	for _, d := range []string{"2026-02-30", "2026-13-01", "2026-00-10"} {
		compatHdr.Store("")
		_, err := b.Get(context.Background(), withPlugin(GetParams{Path: "/status", CompatDate: d}), nil)
		require.NoError(t, err, d)
		require.Equal(t, "2026-08-18", compatHdr.Load(), d)
	}
}

// A fresh cache hit sends no request, so it costs no share.
func TestGet_CacheHitsCostNoShare(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		w.Header().Set("Expires", time.Now().Add(time.Hour).UTC().Format(http.TimeFormat))
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	now := time.Unix(1_000_000, 0)
	b, err := New(fakeTokens{}, srv.URL, WithClock(func() time.Time { return now }))
	require.NoError(t, err)
	for i := 0; i < 50; i++ {
		_, err := b.Get(context.Background(), withPlugin(GetParams{Path: "/status"}), nil)
		require.NoError(t, err, "read %d", i)
	}
	require.Equal(t, int32(1), hits.Load())
}

// The cap on calls in flight: a burst cannot run past the error budget before the pause lands.
func TestGet_InFlightCapHoldsTheErrorBudget(t *testing.T) {
	var hitsA, hitsB atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/status") {
			hitsB.Add(1)
			_, _ = w.Write([]byte(`{}`))
			return
		}
		hitsA.Add(1)
		time.Sleep(20 * time.Millisecond)
		w.WriteHeader(http.StatusNotFound)
	}))
	defer srv.Close()
	now := time.Unix(1_000_000, 0)
	b, err := New(fakeTokens{}, srv.URL, WithClock(func() time.Time { return now }))
	require.NoError(t, err)
	a, bb := "dev.example.a", "dev.example.b"
	for i := 0; i < ErrorBudget-1; i++ {
		b.budget.Record(a, 404)
	}
	var wg sync.WaitGroup
	codes := make([]string, 20)
	for i := range codes {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := b.Get(context.Background(), plugin(a, GetParams{Path: "/universe/types/" + strconv.Itoa(800000+i)}), nil)
			if err != nil {
				codes[i] = apperr.CodeOf(err)
			}
		}()
	}
	wg.Wait()
	require.LessOrEqual(t, hitsA.Load(), int32(MaxInFlight+1))
	_, err = b.Get(context.Background(), plugin(a, GetParams{Path: "/status"}), nil)
	require.Equal(t, apperr.RateLimited, apperr.CodeOf(err))
	require.Contains(t, err.Error(), "paused after too many ESI errors")
	_, err = b.Get(context.Background(), plugin(bb, GetParams{Path: "/status"}), nil)
	require.NoError(t, err)
}

func TestGet_FifthCallWaitsForASlot(t *testing.T) {
	gate := make(chan struct{})
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if strings.HasPrefix(r.URL.Path, "/universe/types/1") {
			<-gate
		}
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	release := sync.OnceFunc(func() { close(gate) })
	defer release() // before srv.Close, which waits for the held handlers, also when an assertion ends the test early
	b, err := New(fakeTokens{}, srv.URL)
	require.NoError(t, err)
	done := make(chan error, 5)
	for i := 0; i < 4; i++ {
		go func() {
			_, err := b.Get(context.Background(), withPlugin(GetParams{Path: "/universe/types/" + strconv.Itoa(100+i)}), nil)
			done <- err
		}()
	}
	require.Eventually(t, func() bool { return hits.Load() == 4 }, 5*time.Second, 5*time.Millisecond)
	go func() {
		_, err := b.Get(context.Background(), withPlugin(GetParams{Path: "/status"}), nil)
		done <- err
	}()
	time.Sleep(50 * time.Millisecond)
	require.Equal(t, int32(4), hits.Load(), "the fifth call waits")
	// a waiting call ends with its context; the caller's deadline is a timeout too
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	_, err = b.Get(ctx, withPlugin(GetParams{Path: "/status"}), nil)
	require.ErrorIs(t, err, context.DeadlineExceeded)
	require.Equal(t, apperr.Timeout, apperr.CodeOf(err))
	require.Equal(t, "timeout: the ESI call did not finish in time", err.Error(), "the message names no path")
	release()
	for i := 0; i < 5; i++ {
		require.NoError(t, <-done)
	}
	require.Equal(t, int32(5), hits.Load())
}

func TestBudget_ConcurrentRecordPausesOnce(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	bd := newBudget(func() time.Time { return now })
	var pauses atomic.Int32
	bd.onPause = func(string, time.Time) { pauses.Add(1) }
	var wg sync.WaitGroup
	for i := 0; i < 60; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); bd.Record("a", 404) }()
	}
	wg.Wait()
	require.Equal(t, int32(1), pauses.Load())
}

// Plugin A's four calls hang upstream (its whole in-flight share); plugin B still completes.
func TestGet_SlowPluginDoesNotBlockOthers(t *testing.T) {
	gate := make(chan struct{})
	var slow atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/universe/types/") {
			slow.Add(1)
			<-gate
		}
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	defer close(gate)
	b, err := New(fakeTokens{}, srv.URL)
	require.NoError(t, err)
	for i := 0; i < MaxInFlight; i++ {
		go func() {
			_, _ = b.Get(context.Background(), plugin("dev.example.a", GetParams{Path: "/universe/types/" + strconv.Itoa(100+i)}), nil)
		}()
	}
	require.Eventually(t, func() bool { return slow.Load() == int32(MaxInFlight) }, 5*time.Second, 5*time.Millisecond)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_, err = b.Get(ctx, plugin("dev.example.b", GetParams{Path: "/status"}), nil)
	require.NoError(t, err)
}

// slowTokens holds every token request until gate closes, whatever its context says (as a keychain call can).
type slowTokens struct {
	gate    chan struct{}
	waiting *atomic.Int32
}

func (s slowTokens) AccessToken(context.Context, int64) (string, []string, error) {
	s.waiting.Add(1)
	<-s.gate
	return "access-token", []string{"esi-location.read_online.v1"}, nil
}

// The call deadline covers the wait for one of the plugin's MaxInFlight slots. Four calls are held upstream; a fifth
// answers timeout at its own deadline.
func TestGet_DeadlineCoversQueue(t *testing.T) {
	const deadline = 200 * time.Millisecond
	// fifth runs the fifth call and returns its error code and how long it took (it fails the test after 2 s).
	fifth := func(t *testing.T, b *Broker) (string, time.Duration) {
		t.Helper()
		_, took, err := getWithin(t, b, withPlugin(GetParams{Path: "/status"}), 2*time.Second)
		return apperr.CodeOf(err), took
	}
	// The four time out at their own deadlines too, so the fifth may get a slot before its deadline and time out in its
	// HTTP wait instead: this subtest bounds the whole call; the next one isolates the queue.
	t.Run("ESI hangs", func(t *testing.T) {
		gate := make(chan struct{})
		var held atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			held.Add(1)
			select {
			case <-gate:
			case <-r.Context().Done():
			}
			_, _ = w.Write([]byte(`{}`))
		}))
		t.Cleanup(srv.Close)
		t.Cleanup(func() { close(gate) }) // runs first: the held handlers return before Close waits for them
		b, err := New(fakeTokens{}, srv.URL, WithCallDeadline(deadline))
		require.NoError(t, err)
		for i := 0; i < MaxInFlight; i++ {
			go func() {
				_, _ = b.Get(context.Background(), withPlugin(GetParams{Path: "/universe/types/" + strconv.Itoa(100+i)}), nil)
			}()
		}
		require.Eventually(t, func() bool { return held.Load() == MaxInFlight }, 5*time.Second, time.Millisecond)
		code, took := fifth(t, b)
		require.Equal(t, apperr.Timeout, code)
		require.Less(t, took, 2*deadline)
	})
	// The four keep their slots past the fifth's deadline (their token step ignores its context), so the fifth's whole
	// time is the queue: it ends at its deadline and never reaches ESI.
	t.Run("slots held past the deadline", func(t *testing.T) {
		var hits atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			hits.Add(1)
			_, _ = w.Write([]byte(`{}`))
		}))
		t.Cleanup(srv.Close)
		tokens := slowTokens{gate: make(chan struct{}), waiting: &atomic.Int32{}}
		t.Cleanup(func() { close(tokens.gate) })
		b, err := New(tokens, srv.URL, WithCallDeadline(deadline))
		require.NoError(t, err)
		for i := 0; i < MaxInFlight; i++ {
			go func() {
				_, _ = b.Get(context.Background(), withPlugin(GetParams{CharacterID: 1, Path: "/characters/1/online"}), []string{"esi-location.read_online.v1"})
			}()
		}
		require.Eventually(t, func() bool { return tokens.waiting.Load() == MaxInFlight }, 5*time.Second, time.Millisecond)
		code, took := fifth(t, b)
		require.Equal(t, apperr.Timeout, code)
		require.GreaterOrEqual(t, took, deadline-20*time.Millisecond, "it waited for a slot until its deadline")
		require.Less(t, took, 2*deadline)
		require.Zero(t, hits.Load(), "the fifth call never got a slot")
	})
}

// The call deadline covers the client's back-off. After a 420 whose Retry-After fits the client's MaxWait (10 s)
// the client waits it out before its retry; the call answers timeout at its deadline instead. A Retry-After longer than
// MaxWait (30 s) is not waited out: the 420 comes back at once, well inside the deadline.
func TestGet_DeadlineCoversBackoff(t *testing.T) {
	const deadline = 200 * time.Millisecond
	broker := func(t *testing.T, retryAfter string, deadline time.Duration) (*Broker, *atomic.Int32) {
		var hits atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			hits.Add(1)
			w.Header().Set("Retry-After", retryAfter)
			w.WriteHeader(420)
		}))
		t.Cleanup(srv.Close)
		b, err := New(fakeTokens{}, srv.URL, WithCallDeadline(deadline))
		require.NoError(t, err)
		return b, &hits
	}
	t.Run("a back-off the client waits out", func(t *testing.T) {
		b, hits := broker(t, "5", deadline)
		res, took, err := getWithin(t, b, withPlugin(GetParams{Path: "/status"}), 2*time.Second)
		require.Equal(t, apperr.Timeout, apperr.CodeOf(err), "status %d, %v", res.Status, err)
		require.GreaterOrEqual(t, took, deadline-20*time.Millisecond, "it waited in the back-off until its deadline")
		require.Less(t, took, 2*deadline)
		require.Equal(t, int32(1), hits.Load(), "one request, then the back-off")
	})
	t.Run("a back-off longer than the client waits", func(t *testing.T) {
		b, hits := broker(t, "30", 5*time.Second) // a deadline far off: the answer must not wait for it
		res, took, err := getWithin(t, b, withPlugin(GetParams{Path: "/status"}), 10*time.Second)
		require.NoError(t, err)
		require.Equal(t, 420, res.Status)
		require.Less(t, took, 2*time.Second)
		require.Equal(t, int32(1), hits.Load())
	})
}

// getWithin runs one call and fails the test when it has no answer within limit.
func getWithin(t *testing.T, b *Broker, p GetParams, limit time.Duration) (GetResult, time.Duration, error) {
	t.Helper()
	type answer struct {
		res GetResult
		err error
	}
	start := time.Now()
	ch := make(chan answer, 1)
	go func() { r, err := b.Get(context.Background(), p, nil); ch <- answer{r, err} }()
	select {
	case a := <-ch:
		return a.res, time.Since(start), a.err
	case <-time.After(limit):
		t.Fatalf("no answer after %s", limit)
		return GetResult{}, 0, nil
	}
}

// cynod must answer before the host stops waiting: CallDeadline plus 2 s (scheduling, the pipe) is within the host's
// limit for esi.get, read from the host's source.
func TestCallDeadlineBelowHostLimit(t *testing.T) {
	src, err := os.ReadFile(filepath.Join("..", "..", "..", "host", "src", "cynod.ts"))
	require.NoError(t, err)
	ms, err := hostLimitMS(string(src))
	require.NoError(t, err)
	require.Regexp(t, `['"]esi\.get['"]\s*:\s*ESI_GET_HOST_LIMIT_MS\b`, string(src), "CALL_LIMITS gives esi.get that limit")
	require.LessOrEqual(t, CallDeadline+2*time.Second, time.Duration(ms)*time.Millisecond)
}

var hostLimitRe = regexp.MustCompile(`\bconst\s+ESI_GET_HOST_LIMIT_MS\s*(?::\s*number\s*)?=\s*([0-9][0-9_]*)\s*;`)

// hostLimitMS reads the one `const ESI_GET_HOST_LIMIT_MS = <integer literal>;` (numeric separators allowed) in src.
func hostLimitMS(src string) (int64, error) {
	m := hostLimitRe.FindAllStringSubmatch(src, -1)
	if len(m) != 1 {
		return 0, fmt.Errorf("want one `const ESI_GET_HOST_LIMIT_MS = <integer literal>;`, found %d", len(m))
	}
	return strconv.ParseInt(strings.ReplaceAll(m[0][1], "_", ""), 10, 64)
}

func TestHostLimitMS_Formats(t *testing.T) {
	for src, want := range map[string]int64{
		"export const ESI_GET_HOST_LIMIT_MS = 30_000;":                  30000,
		"const ESI_GET_HOST_LIMIT_MS=30000;":                            30000,
		"export const ESI_GET_HOST_LIMIT_MS: number = 3_0_000 ;":        30000,
		"export const ESI_GET_HOST_LIMIT_MS =\n  45_500;\n// next line": 45500,
	} {
		got, err := hostLimitMS(src)
		require.NoError(t, err, src)
		require.Equal(t, want, got, src)
	}
	for _, src := range []string{
		"export const ESI_GET_HOST_LIMIT_MS = 30 * 1000;",                                // not a literal: refused, never misread as 30
		"export const ESI_GET_HOST_LIMIT_MS = 30_000;\nconst ESI_GET_HOST_LIMIT_MS = 1;", // twice
		"export const OTHER_LIMIT_MS = 30_000;",
	} {
		_, err := hostLimitMS(src)
		require.Error(t, err, src)
	}
}

// A parent cancel (the host's $/cancel, cynod's shutdown) stays a cancel: only a deadline is a timeout.
func TestGet_ParentCancelStaysCancel(t *testing.T) {
	gate := make(chan struct{})
	var held atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		held.Add(1)
		select {
		case <-gate:
		case <-r.Context().Done():
		}
		_, _ = w.Write([]byte(`{}`))
	}))
	t.Cleanup(srv.Close)
	t.Cleanup(func() { close(gate) })
	b, err := New(fakeTokens{}, srv.URL, WithCallDeadline(time.Minute))
	require.NoError(t, err)
	ctx, cancel := context.WithCancel(context.Background())
	go func() { // cancels once the request is upstream (or after 5 s, which fails the timing below)
		for i := 0; i < 5000 && held.Load() == 0; i++ {
			time.Sleep(time.Millisecond)
		}
		cancel()
	}()
	_, err = b.Get(ctx, withPlugin(GetParams{Path: "/status"}), nil)
	require.ErrorIs(t, err, context.Canceled)
	require.NotEqual(t, apperr.Timeout, apperr.CodeOf(err))
}

// ctxTokens waits for its context to end and then answers as the vault's SSO steps do: sso_unavailable, the cause
// formatted with %v, so the error chain holds no context error. entered, when set, hears the call enter the step.
type ctxTokens struct{ entered chan<- struct{} }

func (c ctxTokens) AccessToken(ctx context.Context, _ int64) (string, []string, error) {
	if c.entered != nil {
		c.entered <- struct{}{}
	}
	<-ctx.Done()
	return "", nil, apperr.New(apperr.SSOUnavailable, "the EVE SSO is not reachable: %v", ctx.Err())
}

// A deadline that ends a step whose error does not wrap it (the token step) is still a timeout; a parent cancel there
// keeps the step's own error.
func TestGet_DeadlineInATokenStepIsTimeout(t *testing.T) {
	granted := []string{"esi-location.read_online.v1"}
	p := withPlugin(GetParams{CharacterID: 1, Path: "/characters/1/online"})
	b, err := New(ctxTokens{}, "http://127.0.0.1:1", WithCallDeadline(100*time.Millisecond))
	require.NoError(t, err)
	_, err = b.Get(context.Background(), p, granted)
	require.Equal(t, apperr.Timeout, apperr.CodeOf(err), "%v", err)
	require.ErrorIs(t, err, context.DeadlineExceeded)

	entered := make(chan struct{}, 1)
	b, err = New(ctxTokens{entered}, "http://127.0.0.1:1", WithCallDeadline(time.Minute))
	require.NoError(t, err)
	ctx, cancel := context.WithCancel(context.Background())
	go func() { <-entered; cancel() }() // the cancel lands in the token step, never before it
	_, err = b.Get(ctx, p, granted)
	require.Equal(t, apperr.SSOUnavailable, apperr.CodeOf(err), "%v", err)
}

// Calls that share one upstream request (the client deduplicates identical ones) end it when every one of them has
// reached its deadline: the cancel reaches HTTP instead of letting the request run on detached (eve-cyno-data v0.7.0
// ran it for up to its 2-minute flight timeout).
func TestGet_SharedRequestEndsWhenItsCallersTimeOut(t *testing.T) {
	const deadline = 200 * time.Millisecond
	var arrived, ended atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		arrived.Add(1)
		select {
		case <-r.Context().Done():
			ended.Add(1)
		case <-time.After(10 * time.Second):
		}
	}))
	t.Cleanup(srv.Close)
	b, err := New(fakeTokens{}, srv.URL, WithCallDeadline(deadline))
	require.NoError(t, err)
	var wg sync.WaitGroup
	codes := make([]string, MaxInFlight)
	for i := range MaxInFlight {
		wg.Go(func() {
			_, err := b.Get(context.Background(), withPlugin(GetParams{Path: "/status"}), nil)
			codes[i] = apperr.CodeOf(err)
		})
	}
	wg.Wait()
	for i, c := range codes {
		require.Equal(t, apperr.Timeout, c, "call %d", i)
	}
	require.Eventually(t, func() bool { return ended.Load() == 1 }, 2*time.Second, 5*time.Millisecond,
		"the shared request was not cancelled when its last caller left")
	require.EqualValues(t, 1, arrived.Load(), "the four calls share one request")
}
