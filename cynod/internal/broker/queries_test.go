package broker

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"eve-cyno.dev/go/data/esi"
	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
	"github.com/eve-cyno/desktop/cynod/internal/esicache"
)

// Every template in the allow-list must exist in the generated route table.
func TestQueryKeys_TemplatesAreGeneratedRoutes(t *testing.T) {
	require.NotEmpty(t, queryKeys)
	for tmpl := range queryKeys {
		found := slices.ContainsFunc(generatedRoutes, func(r route) bool { return r.Template == tmpl && r.Method == "GET" })
		require.True(t, found, "%s is not in generatedRoutes", tmpl)
	}
}

func TestQueryKeys_PerRoute(t *testing.T) {
	want := map[string][]string{
		"/characters/{character_id}/assets":              {"page"},
		"/characters/{character_id}/wallet/journal":      {"page"},
		"/characters/{character_id}/orders/history":      {"page"},
		"/characters/{character_id}/contracts":           {"page"},
		"/corporations/{corporation_id}/assets":          {"page"},
		"/corporations/{corporation_id}/orders":          {"page"},
		"/corporations/{corporation_id}/orders/history":  {"page"},
		"/characters/{character_id}/wallet/transactions": {"from_id"},
		"/characters/{character_id}/industry/jobs":       {"include_completed"},
		"/corporations/{corporation_id}/industry/jobs":   {"include_completed", "page"},
		"/characters/{character_id}/blueprints":          {"page"},
		"/corporations/{corporation_id}/blueprints":      {"page"},
		"/markets/structures/{structure_id}":             {"page"},
		"/characters/{character_id}/search":              {"categories", "search"},
		"/corporations/{corporation_id}/structures":      {"page"},
	}
	require.Len(t, queryKeys, len(want))
	for tmpl, keys := range want {
		got := make([]string, 0, len(queryKeys[tmpl]))
		for k := range queryKeys[tmpl] {
			got = append(got, k)
		}
		slices.Sort(got)
		require.Equal(t, keys, got, tmpl)
	}
}

func TestBuildQuery(t *testing.T) {
	const jobs = "/corporations/{corporation_id}/industry/jobs"
	const assets = "/characters/{character_id}/assets"
	const tx = "/characters/{character_id}/wallet/transactions"
	ok := []struct {
		tmpl string
		q    map[string]any
		want string
	}{
		{assets, nil, ""},
		{assets, map[string]any{"page": float64(3)}, "page=3"},
		{assets, map[string]any{"page": json.Number("100000")}, "page=100000"},
		{assets, map[string]any{"page": 1}, "page=1"},
		{tx, map[string]any{"from_id": float64(9007199254740991)}, "from_id=9007199254740991"},
		{jobs, map[string]any{"page": float64(2), "include_completed": true}, "include_completed=true&page=2"},
		{jobs, map[string]any{"include_completed": false}, "include_completed=false"},
	}
	for _, c := range ok {
		v, err := buildQuery(c.tmpl, c.q)
		require.NoError(t, err, "%v", c.q)
		require.Equal(t, c.want, v.Encode())
	}
	bad := []struct {
		name string
		tmpl string
		q    map[string]any
	}{
		{"unknown key", assets, map[string]any{"limit": float64(1)}},
		{"key of another route", assets, map[string]any{"from_id": float64(1)}},
		{"route not in the table", "/characters/{character_id}/wallet", map[string]any{"page": float64(1)}},
		{"public route", "", map[string]any{"page": float64(1)}},
		{"page zero", assets, map[string]any{"page": float64(0)}},
		{"page too big", assets, map[string]any{"page": float64(100001)}},
		{"page fraction", assets, map[string]any{"page": 1.5}},
		{"page string", assets, map[string]any{"page": "1"}},
		{"page bool", assets, map[string]any{"page": true}},
		{"page nil", assets, map[string]any{"page": nil}},
		{"from_id zero", tx, map[string]any{"from_id": float64(0)}},
		{"from_id negative", tx, map[string]any{"from_id": float64(-1)}},
		{"from_id past int64", tx, map[string]any{"from_id": float64(1e19)}},
		{"include_completed number", jobs, map[string]any{"include_completed": float64(1)}},
		{"include_completed string", jobs, map[string]any{"include_completed": "true"}},
		{"page past 2^53 loses precision", assets, map[string]any{"page": float64(1<<53 + 2)}},
		{"from_id past 2^53 loses precision", tx, map[string]any{"from_id": float64(1<<53 + 2)}},
	}
	for _, c := range bad {
		_, err := buildQuery(c.tmpl, c.q)
		require.Equal(t, apperr.BadParams, apperr.CodeOf(err), c.name)
	}
}

// The blueprints and structure market reads are paged; page keeps its bounds and nothing else passes.
func TestBuildQuery_PagedBlueprintsAndStructureMarket(t *testing.T) {
	for _, tmpl := range []string{
		"/characters/{character_id}/blueprints",
		"/corporations/{corporation_id}/blueprints",
		"/markets/structures/{structure_id}",
	} {
		v, err := buildQuery(tmpl, map[string]any{"page": float64(2)})
		require.NoError(t, err, tmpl)
		require.Equal(t, "page=2", v.Encode(), tmpl)
		v, err = buildQuery(tmpl, map[string]any{"page": float64(maxPage)})
		require.NoError(t, err, tmpl)
		require.Equal(t, "page=100000", v.Encode(), tmpl)
		for name, q := range map[string]map[string]any{
			"page zero":     {"page": float64(0)},
			"page too big":  {"page": float64(maxPage + 1)},
			"page string":   {"page": "2"},
			"type_id":       {"type_id": float64(34)},
			"order_type":    {"order_type": "all"},
			"page and more": {"page": float64(1), "from_id": float64(1)},
		} {
			_, err := buildQuery(tmpl, q)
			require.Equal(t, apperr.BadParams, apperr.CodeOf(err), "%s: %s", tmpl, name)
		}
	}
}

// The key cap holds on its own: a route that lists five valid keys still takes at most four.
func TestBuildQuery_KeyCapWithValidKeys(t *testing.T) {
	const tmpl = "/synthetic/{character_id}"
	queryKeys[tmpl] = map[string]queryKind{"a": queryPage, "b": queryPage, "c": queryPage, "d": queryPage, "e": queryPage}
	t.Cleanup(func() { delete(queryKeys, tmpl) })
	v, err := buildQuery(tmpl, map[string]any{"a": 1, "b": 1, "c": 1, "d": 1})
	require.NoError(t, err)
	require.Equal(t, "a=1&b=1&c=1&d=1", v.Encode())
	_, err = buildQuery(tmpl, map[string]any{"a": 1, "b": 1, "c": 1, "d": 1, "e": 1})
	require.Equal(t, apperr.BadParams, apperr.CodeOf(err))
}

func queryServer(t *testing.T, h http.HandlerFunc) *httptest.Server {
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	return srv
}

const (
	assetsScope = "esi-assets.read_assets.v1"
	structScope = "esi-universe.read_structures.v1"
	marketScope = "esi-markets.structure_markets.v1"
	bpScope     = "esi-characters.read_blueprints.v1"
)

func TestGet_QueryReachesESIAndCacheKey(t *testing.T) {
	var mu sync.Mutex
	var rawQueries []string
	srv := queryServer(t, func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		rawQueries = append(rawQueries, r.URL.RawQuery)
		mu.Unlock()
		w.Header().Set("Expires", time.Now().Add(time.Minute).UTC().Format(http.TimeFormat))
		w.Header().Set("X-Pages", "7")
		w.Header().Set("ETag", `"e`+r.URL.Query().Get("page")+`"`)
		_, _ = w.Write([]byte(`[]`))
	})
	b, err := New(fakeTokens{scopes: []string{assetsScope}}, srv.URL)
	require.NoError(t, err)
	call := func(page float64) GetResult {
		res, err := b.Get(context.Background(), withPlugin(GetParams{CharacterID: 1, Path: "/characters/1/assets", Query: map[string]any{"page": page}}), []string{assetsScope})
		require.NoError(t, err)
		return res
	}
	p1, p2, p1again := call(1), call(2), call(1)
	require.Equal(t, []string{"page=1", "page=2"}, rawQueries, "two pages are two entries, the repeat is a hit")
	require.False(t, p1.FromCache)
	require.False(t, p2.FromCache)
	require.True(t, p1again.FromCache)
	require.NotNil(t, p1.Pages)
	require.Equal(t, 7, *p1.Pages)
	require.Equal(t, `"e1"`, *p1.ETag)
	require.Equal(t, `"e2"`, *p2.ETag)
	require.Equal(t, `"e1"`, *p1again.ETag)
	require.NotNil(t, p1again.ExpiresAt, "a hit reports the stored expiry")
	require.Equal(t, *p1.ExpiresAt, *p1again.ExpiresAt)
}

func TestGet_QueryRefusals(t *testing.T) {
	srv := queryServer(t, func(http.ResponseWriter, *http.Request) { t.Error("a bad query reached ESI") })
	b, err := New(noTokens{t}, srv.URL)
	require.NoError(t, err)
	for _, p := range []GetParams{
		{CharacterID: 1, Path: "/characters/1/assets", Query: map[string]any{"limit": 1}},
		{Path: "/status", Query: map[string]any{"page": 1}},
		{CharacterID: 1, Path: "/characters/1/assets?page=1"},
		{CharacterID: 1, Path: "/characters/1/assets", Query: map[string]any{"page": 0}},
	} {
		_, err := b.Get(context.Background(), withPlugin(p), []string{assetsScope})
		require.Equal(t, apperr.BadParams, apperr.CodeOf(err), "%+v", p)
	}
}

func TestGet_MetadataFields(t *testing.T) {
	last := time.Date(2026, 11, 1, 10, 0, 0, 0, time.UTC)
	exp := time.Now().Add(5 * time.Minute).UTC().Truncate(time.Second)
	srv := queryServer(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/status":
			w.Header().Set("ETag", `"v1"`)
			w.Header().Set("Last-Modified", last.Format(http.TimeFormat))
			w.Header().Set("Expires", exp.Format(http.TimeFormat))
			w.Header().Set("X-Pages", "3")
		case "/alliances":
			w.Header().Set("Date", "Wed, 04 Nov 2026 12:00:00 GMT")
			w.Header().Set("Cache-Control", "public, max-age=120")
		}
		_, _ = w.Write([]byte(`{}`))
	})
	fixedNow := time.Date(2030, 1, 2, 3, 4, 5, 0, time.UTC)
	b, err := New(fakeTokens{}, srv.URL, WithClock(func() time.Time { return fixedNow }))
	require.NoError(t, err)

	res, err := b.Get(context.Background(), withPlugin(GetParams{Path: "/status"}), nil)
	require.NoError(t, err)
	require.Equal(t, 3, *res.Pages)
	require.Equal(t, last.UnixMilli(), *res.LastModified)
	require.InDelta(t, exp.UnixMilli(), *res.ExpiresAt, 2000)
	require.Equal(t, `"v1"`, *res.ETag)
	require.False(t, res.FromCache)

	res, err = b.Get(context.Background(), withPlugin(GetParams{Path: "/alliances"}), nil)
	require.NoError(t, err)
	require.Equal(t, fixedNow.Add(2*time.Minute).UnixMilli(), *res.ExpiresAt, "local now + max-age (ESI's clock is not trusted) for a fresh answer")
	require.Nil(t, res.Pages)
	require.Nil(t, res.LastModified)
	require.Nil(t, res.ETag)

	raw, err := json.Marshal(res)
	require.NoError(t, err)
	var m map[string]json.RawMessage
	require.NoError(t, json.Unmarshal(raw, &m))
	require.Equal(t, "null", string(m["pages"]))
	require.Equal(t, "null", string(m["lastModified"]))
	require.Equal(t, "null", string(m["etag"]))
	require.Equal(t, "false", string(m["fromCache"]))
	require.Contains(t, m, "expiresAt")
}

// A cached answer was fetched earlier: its max-age counts from the stored Date, not from now.
func TestExpiry_CacheHitUsesDateHeader(t *testing.T) {
	h := http.Header{}
	h.Set("Date", "Wed, 04 Nov 2026 12:00:00 GMT")
	h.Set("Cache-Control", "public, max-age=120")
	now := time.Date(2030, 1, 2, 3, 4, 5, 0, time.UTC)
	got, ok := expiry(&esi.Response{Header: h, FromCache: true}, now)
	require.True(t, ok)
	require.Equal(t, time.Date(2026, 11, 4, 12, 2, 0, 0, time.UTC), got)
	got, ok = expiry(&esi.Response{Header: h}, now)
	require.True(t, ok)
	require.Equal(t, now.Add(2*time.Minute), got)
	got, ok = expiry(&esi.Response{Header: h, FromCache: true, Revalidated: true}, now)
	require.True(t, ok)
	require.Equal(t, now.Add(2*time.Minute), got, "a 304 is a fresh answer: local clock")
	_, ok = expiry(&esi.Response{Header: http.Header{}, FromCache: true}, now)
	require.False(t, ok, "a cache hit with no Date has no fallback")
}

func TestGet_NoExpiryAtAllIsNull(t *testing.T) {
	srv := queryServer(t, func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(`{}`)) })
	b, err := New(fakeTokens{}, srv.URL)
	require.NoError(t, err)
	res, err := b.Get(context.Background(), withPlugin(GetParams{Path: "/status"}), nil)
	require.NoError(t, err)
	require.Nil(t, res.ExpiresAt)
}

var structureTestScopes = []string{structScope, marketScope, bpScope, "esi-wallet.read_character_wallet.v1"}

func structuresBroker(t *testing.T, status func(path string) int, now *time.Time) *Broker {
	srv := queryServer(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(status(r.URL.Path)) })
	b, err := New(fakeTokens{scopes: structureTestScopes}, srv.URL,
		WithClock(func() time.Time { return *now }))
	require.NoError(t, err)
	return b
}

func getStructure(t *testing.T, b *Broker, now *time.Time, path string) {
	t.Helper()
	*now = now.Add(2 * time.Second) // keeps the rate share full
	_, err := b.Get(context.Background(), withPlugin(GetParams{CharacterID: 1, Path: path}), structureTestScopes)
	require.NoError(t, err)
}

// The deny set is exactly the structure info and structure market routes.
func TestStructureDenyTemplates(t *testing.T) {
	require.Equal(t, map[string]bool{
		"/universe/structures/{structure_id}": true,
		"/markets/structures/{structure_id}":  true,
	}, structureDenyTemplates)
	for tmpl := range structureDenyTemplates {
		require.True(t, slices.ContainsFunc(generatedRoutes, func(r route) bool { return r.Template == tmpl && r.Method == "GET" }), tmpl)
	}
}

// Structure 403s (structure info and structure market) stay out of the ErrorBudget but have a window of their own:
// the 20th pauses.
func TestGet_StructuresForbiddenHasItsOwnWindow(t *testing.T) {
	for _, path := range []string{"/universe/structures/1", "/markets/structures/1"} {
		t.Run(path, func(t *testing.T) {
			now := time.Now()
			b := structuresBroker(t, func(string) int { return http.StatusForbidden }, &now)
			var events int
			b.OnPaused(func(string, time.Time) { events++ })
			for i := 0; i < StructureDenyBudget-1; i++ {
				getStructure(t, b, &now, path)
			}
			_, p := b.budget.Paused("dev.example.a")
			require.False(t, p, "%d structure 403s do not pause", StructureDenyBudget-1)
			getStructure(t, b, &now, path)
			_, p = b.budget.Paused("dev.example.a")
			require.True(t, p, "the %dth structure 403 pauses", StructureDenyBudget)
			require.Equal(t, 1, events)
		})
	}
}

// Both deny routes share the one window: 10 403s on each pause at the 20th.
func TestGet_StructureDenyRoutesShareOneWindow(t *testing.T) {
	now := time.Now()
	b := structuresBroker(t, func(string) int { return http.StatusForbidden }, &now)
	for i := 0; i < StructureDenyBudget/2; i++ {
		getStructure(t, b, &now, "/universe/structures/1")
	}
	for i := 0; i < StructureDenyBudget/2-1; i++ {
		getStructure(t, b, &now, "/markets/structures/1")
	}
	_, p := b.budget.Paused("dev.example.a")
	require.False(t, p)
	getStructure(t, b, &now, "/markets/structures/1")
	_, p = b.budget.Paused("dev.example.a")
	require.True(t, p)
}

func TestBudget_StructureDeniedWindowIsSeparate(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	bd := newBudget(func() time.Time { return now })
	for i := 0; i < StructureDenyBudget-1; i++ {
		bd.RecordStructureDenied("a")
	}
	for i := 0; i < ErrorBudget-1; i++ { // other errors do not add to the structure count, nor it to theirs
		bd.Record("a", 404)
	}
	_, p := bd.Paused("a")
	require.False(t, p, "two windows, neither full")
	bd.Record("a", 500)
	_, p = bd.Paused("a")
	require.True(t, p, "the 30th other error still pauses")

	now = now.Add(PauseFor + time.Second)
	for i := 0; i < StructureDenyBudget-1; i++ {
		bd.RecordStructureDenied("a")
	}
	now = now.Add(ErrorWindow + time.Second)
	bd.RecordStructureDenied("a")
	_, p = bd.Paused("a")
	require.False(t, p, "old structure 403s left the window")
}

func TestGet_StructuresOtherErrorsAndOtherRoutes403StillCount(t *testing.T) {
	for name, c := range map[string]struct {
		path   string
		status int
	}{
		"5xx on structures":            {"/universe/structures/2", http.StatusInternalServerError},
		"401 on structures":            {"/universe/structures/2", http.StatusUnauthorized},
		"403 on another route":         {"/characters/1/wallet", http.StatusForbidden},
		"5xx on structure market":      {"/markets/structures/2", http.StatusInternalServerError},
		"401 on structure market":      {"/markets/structures/2", http.StatusUnauthorized},
		"403 on blueprints":            {"/characters/1/blueprints", http.StatusForbidden},
		"403 on a market region route": {"/markets/10000002/history", http.StatusForbidden},
	} {
		t.Run(name, func(t *testing.T) {
			now := time.Now()
			b := structuresBroker(t, func(string) int { return c.status }, &now)
			for i := 0; i < ErrorBudget; i++ {
				getStructure(t, b, &now, c.path)
			}
			_, p := b.budget.Paused("dev.example.a")
			require.True(t, p)
		})
	}
}

// Structure 403s do not add to the main count: 19 of them plus 29 other errors pause nothing.
func TestGet_StructuresForbiddenAddsNothingToTheMainCount(t *testing.T) {
	now := time.Now()
	b := structuresBroker(t, func(p string) int {
		if p == "/universe/structures/1" {
			return http.StatusForbidden
		}
		return http.StatusNotFound
	}, &now)
	for i := 0; i < StructureDenyBudget-1; i++ {
		getStructure(t, b, &now, "/universe/structures/1")
	}
	for i := 0; i < ErrorBudget-1; i++ {
		getStructure(t, b, &now, "/characters/1/wallet")
	}
	_, p := b.budget.Paused("dev.example.a")
	require.False(t, p)
	getStructure(t, b, &now, "/characters/1/wallet")
	_, p = b.budget.Paused("dev.example.a")
	require.True(t, p)
}

var placeholderRe = regexp.MustCompile(`\{[^}]+\}`)

const marketOrders = "/markets/{region_id}/orders"

// The public table has exactly one template, with exactly type_id and page. page is the authenticated bound
// (queryPage, 1 to maxPage): the public route has no page cap of its own.
func TestPublicQueries_OneEntry(t *testing.T) {
	require.Len(t, publicQueries, 1)
	pq, ok := publicQueries[marketOrders]
	require.True(t, ok)
	require.Equal(t, map[string]queryKind{"type_id": queryInt32ID, "page": queryPage}, pq.keys)
	require.Equal(t, []string{"type_id"}, pq.required)
	require.Equal(t, "order_type=all", pq.fixed.Encode())
}

// A public template is never an authenticated one (any method), so the public match can never carry a token.
func TestPublicQueries_ShareNoTemplateWithGeneratedRoutes(t *testing.T) {
	for tmpl := range publicQueries {
		require.False(t, slices.ContainsFunc(generatedRoutes, func(r route) bool { return r.Template == tmpl }), tmpl)
		_, _, authed := matchRoute(placeholderRe.ReplaceAllString(tmpl, "1"))
		require.False(t, authed, tmpl)
	}
	for tmpl := range queryKeys {
		_, public := publicQueries[tmpl]
		require.False(t, public, tmpl)
	}
}

// type_id is required, page is 1 to maxPage (the authenticated bound), the plugin never names order_type,
// and the broker appends order_type=all.
func TestPublicQuery_MarketOrders(t *testing.T) {
	const path = "/markets/10000002/orders"
	ok := []struct {
		q    map[string]any
		want string
	}{
		{map[string]any{"type_id": float64(34)}, "order_type=all&type_id=34"},
		{map[string]any{"type_id": float64(34), "page": float64(3)}, "order_type=all&page=3&type_id=34"},
		{map[string]any{"type_id": json.Number("34"), "page": json.Number("50")}, "order_type=all&page=50&type_id=34"},
		{map[string]any{"type_id": float64(34), "page": float64(51)}, "order_type=all&page=51&type_id=34"},
		{map[string]any{"type_id": float64(34), "page": float64(maxPage)}, "order_type=all&page=100000&type_id=34"},
		{map[string]any{"type_id": json.Number("34"), "page": json.Number("100000")}, "order_type=all&page=100000&type_id=34"},
		{map[string]any{"type_id": 34, "page": 1}, "order_type=all&page=1&type_id=34"},
		{map[string]any{"type_id": float64(2147483647)}, "order_type=all&type_id=2147483647"},
	}
	for _, c := range ok {
		v, err := routeQuery(path, "", c.q)
		require.NoError(t, err, "%v", c.q)
		require.Equal(t, c.want, v.Encode())
	}
	bad := map[string]map[string]any{
		"no query":               nil,
		"empty query":            {},
		"page alone":             {"page": float64(1)},
		"order_type sent":        {"type_id": float64(34), "order_type": "all"},
		"order_type alone":       {"order_type": "sell"},
		"order_type number":      {"type_id": float64(34), "order_type": float64(1)},
		"unknown key":            {"type_id": float64(34), "datasource": "tranquility"},
		"type_id string":         {"type_id": "34"},
		"type_id zero":           {"type_id": float64(0)},
		"type_id negative":       {"type_id": float64(-34)},
		"type_id fraction":       {"type_id": 34.5},
		"type_id bool":           {"type_id": true},
		"type_id nil":            {"type_id": nil},
		"type_id past int32":     {"type_id": float64(2147483648)},
		"type_id past 2^53":      {"type_id": float64(1<<53 + 2)},
		"page zero":              {"type_id": float64(34), "page": float64(0)},
		"page over maxPage":      {"type_id": float64(34), "page": float64(maxPage + 1)},
		"page over maxPage json": {"type_id": float64(34), "page": json.Number("100001")},
		"page negative":          {"type_id": float64(34), "page": float64(-1)},
		"page string":            {"type_id": float64(34), "page": "2"},
		"page numeric string":    {"type_id": float64(34), "page": "100000"},
		"page fraction":          {"type_id": float64(34), "page": 1.5},
		"page json fraction":     {"type_id": float64(34), "page": json.Number("1.5")},
		"page bool":              {"type_id": float64(34), "page": true},
		"page nil":               {"type_id": float64(34), "page": nil},
		"five keys":              {"type_id": 1, "page": 1, "a": 1, "b": 1, "c": 1},
		"type_id as string key":  {"type_id": "34", "page": float64(1)},
	}
	for name, q := range bad {
		_, err := routeQuery(path, "", q)
		require.Equal(t, apperr.BadParams, apperr.CodeOf(err), name)
	}
}

// Only /markets/{region_id}/orders with a numeric region takes public keys; a public path without a template takes
// none and, with no query, still passes.
func TestPublicQuery_OtherPathsTakeNoPublicKeys(t *testing.T) {
	q := map[string]any{"type_id": float64(34)}
	for _, path := range []string{
		"/markets/10000002/history",
		"/markets/10000002/types",
		"/markets/abc/orders",
		"/markets/-1/orders",
		"/markets/1e5/orders",
		"/markets/10000002/orders/extra",
		"/markets/orders",
		"/universe/types/34",
	} {
		_, err := routeQuery(path, "", q)
		require.Equal(t, apperr.BadParams, apperr.CodeOf(err), path)
		_, err = routeQuery(path, "", map[string]any{"page": float64(1)})
		require.Equal(t, apperr.BadParams, apperr.CodeOf(err), path)
	}
	v, err := routeQuery("/markets/10000002/history", "", nil)
	require.NoError(t, err)
	require.Nil(t, v)
	// An authenticated template is read against queryKeys only: the structure market takes page, never type_id.
	_, err = routeQuery("/markets/structures/1", "/markets/structures/{structure_id}", q)
	require.Equal(t, apperr.BadParams, apperr.CodeOf(err))
	v, err = routeQuery("/markets/structures/1", "/markets/structures/{structure_id}", map[string]any{"page": float64(2)})
	require.NoError(t, err)
	require.Equal(t, "page=2", v.Encode())
}

// The public route shares queryPage, and every authenticated paged route keeps its bound through
// routeQuery: page 1 and maxPage pass, 0, maxPage+1, fractions and strings are bad_params, and type_id is refused.
func TestRouteQuery_AuthenticatedPageUnchanged(t *testing.T) {
	n := 0
	for tmpl, keys := range queryKeys {
		if kind, ok := keys["page"]; !ok || kind != queryPage {
			continue
		}
		n++
		path := placeholderRe.ReplaceAllString(tmpl, "1")
		for page, want := range map[float64]string{1: "page=1", maxPage: "page=100000"} {
			v, err := routeQuery(path, tmpl, map[string]any{"page": page})
			require.NoError(t, err, tmpl)
			require.Equal(t, want, v.Encode(), tmpl)
		}
		for name, q := range map[string]map[string]any{
			"page zero":      {"page": float64(0)},
			"page too big":   {"page": float64(maxPage + 1)},
			"page fraction":  {"page": 1.5},
			"page string":    {"page": "2"},
			"type_id public": {"page": float64(1), "type_id": float64(34)},
		} {
			_, err := routeQuery(path, tmpl, q)
			require.Equal(t, apperr.BadParams, apperr.CodeOf(err), "%s: %s", tmpl, name)
		}
	}
	require.Equal(t, 12, n)
}

// genRecorder notes the cache scope of every call (broker.get reads the generation of its partition and scope).
type genRecorder struct {
	*esicache.Disk
	mu     sync.Mutex
	scopes []string
}

func (g *genRecorder) Gen(partition, scope string) uint64 {
	g.mu.Lock()
	g.scopes = append(g.scopes, scope)
	g.mu.Unlock()
	return g.Disk.Gen(partition, scope)
}

// End to end: the outbound request is exactly order_type=all&page=N&type_id=T, with no Authorization header
// and no token call; it spends the public bucket and is cached under scope "".
func TestGet_PublicMarketOrdersOutbound(t *testing.T) {
	var mu sync.Mutex
	var raw, auth []string
	srv := queryServer(t, func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		raw = append(raw, r.URL.Path+"?"+r.URL.RawQuery)
		auth = append(auth, r.Header.Get("Authorization"))
		mu.Unlock()
		w.Header().Set("Expires", time.Now().Add(time.Minute).UTC().Format(http.TimeFormat))
		w.Header().Set("X-Pages", "2")
		_, _ = w.Write([]byte(`[]`))
	})
	d, err := esicache.Open(t.TempDir(), esicache.Config{}, nil)
	require.NoError(t, err)
	t.Cleanup(func() { _ = d.Close() })
	rec := &genRecorder{Disk: d}
	b, err := New(noTokens{t}, srv.URL, WithStore(rec))
	require.NoError(t, err)
	get := func(q map[string]any) GetResult {
		res, err := b.Get(context.Background(), withPlugin(GetParams{CharacterID: 1, Path: "/markets/10000002/orders", Query: q}), nil)
		require.NoError(t, err)
		return res
	}
	get(map[string]any{"type_id": float64(34), "page": float64(2)})
	get(map[string]any{"type_id": float64(34)})
	require.Equal(t, []string{
		"/markets/10000002/orders?order_type=all&page=2&type_id=34",
		"/markets/10000002/orders?order_type=all&type_id=34",
	}, raw, "page is sent only when the plugin sends it, as on the authenticated paged routes")
	require.Equal(t, []string{"", ""}, auth)
	require.Equal(t, []string{"", ""}, rec.scopes, "cache scope is the shared public one")

	b.budget.mu.Lock()
	buckets := b.budget.plugins["dev.example.a"].buckets
	_, orders := buckets[marketOrderBucket]
	_, public := buckets[publicBucket]
	_, char := buckets[characterScope(1)]
	b.budget.mu.Unlock()
	require.True(t, orders, "the market order bucket paid")
	require.False(t, public, "not the small public bucket")
	require.False(t, char, "no character bucket")

	b.ForgetPluginCharacters("dev.example.a") // drops character scopes only: the public answer stays
	again := get(map[string]any{"type_id": float64(34), "page": float64(2)})
	require.True(t, again.FromCache)
	require.Len(t, raw, 2)
}

// Through Get: every refusal is bad_params before anything reaches ESI or the vault.
func TestGet_PublicQueryRefusals(t *testing.T) {
	srv := queryServer(t, func(http.ResponseWriter, *http.Request) { t.Error("a bad query reached ESI") })
	b, err := New(noTokens{t}, srv.URL)
	require.NoError(t, err)
	tq := map[string]any{"type_id": float64(34)}
	for _, p := range []GetParams{
		{CharacterID: 1, Path: "/markets/10000002/orders"},
		{CharacterID: 1, Path: "/markets/10000002/orders", Query: map[string]any{"page": float64(1)}},
		{CharacterID: 1, Path: "/markets/10000002/orders", Query: map[string]any{"type_id": float64(34), "order_type": "all"}},
		{CharacterID: 1, Path: "/markets/10000002/orders", Query: map[string]any{"type_id": float64(34), "page": float64(maxPage + 1)}},
		{CharacterID: 1, Path: "/markets/10000002/orders?type_id=34&order_type=sell"},
		{CharacterID: 1, Path: "/markets/10000002/history", Query: tq},
		{CharacterID: 1, Path: "/markets/10000002/types", Query: tq},
		{CharacterID: 1, Path: "/markets/abc/orders", Query: tq},
	} {
		_, err := b.Get(context.Background(), withPlugin(p), nil)
		require.Equal(t, apperr.BadParams, apperr.CodeOf(err), "%+v", p)
	}
	sb, err := New(fakeTokens{scopes: []string{marketScope}}, srv.URL)
	require.NoError(t, err)
	_, err = sb.Get(context.Background(), withPlugin(GetParams{CharacterID: 1, Path: "/markets/structures/1", Query: tq}), []string{marketScope})
	require.Equal(t, apperr.BadParams, apperr.CodeOf(err), "the structure market takes no public keys")
}

// A plugin whose only granted scope is unrelated to markets reads the public
// market orders; no token is fetched, no Authorization header is sent, and the public query rules still apply.
func TestGet_PublicMarketOrdersWithOneUnrelatedScope(t *testing.T) {
	var mu sync.Mutex
	var raw, auth []string
	srv := queryServer(t, func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		raw = append(raw, r.URL.RawQuery)
		auth = append(auth, r.Header.Get("Authorization"))
		mu.Unlock()
		w.Header().Set("Expires", time.Now().Add(time.Minute).UTC().Format(http.TimeFormat))
		_, _ = w.Write([]byte(`[]`))
	})
	b, err := New(noTokens{t}, srv.URL) // noTokens fails the test when asked for a token
	require.NoError(t, err)
	granted := []string{"esi-skills.read_skills.v1"}
	get := func(q map[string]any) (GetResult, error) {
		return b.Get(context.Background(), withPlugin(GetParams{CharacterID: 1, Path: "/markets/10000002/orders", Query: q}), granted)
	}
	res, err := get(map[string]any{"type_id": float64(34)})
	require.NoError(t, err)
	require.Equal(t, 200, res.Status)
	require.Equal(t, []string{"order_type=all&type_id=34"}, raw)
	require.Equal(t, []string{""}, auth)

	for _, q := range []map[string]any{nil, {"type_id": float64(34), "foo": float64(1)}} {
		_, err := get(q)
		require.Equal(t, apperr.BadParams, apperr.CodeOf(err), "%+v", q)
	}
	require.Len(t, raw, 1, "a refused query never reaches ESI")
}

// The key-count cap is a defensive guard: no table entry reaches it, so a hand-built entry with five allowed keys does.
func TestPublicQueryBuild_KeyCap(t *testing.T) {
	pq := publicQuery{keys: map[string]queryKind{"a": queryID, "b": queryID, "c": queryID, "d": queryID, "e": queryID}}
	_, err := pq.build(map[string]any{"a": 1, "b": 1, "c": 1, "d": 1})
	require.NoError(t, err)
	_, err = pq.build(map[string]any{"a": 1, "b": 1, "c": 1, "d": 1, "e": 1})
	require.Equal(t, apperr.BadParams, apperr.CodeOf(err))
	require.Contains(t, err.Error(), "too many query keys")
}

const (
	searchTmpl     = "/characters/{character_id}/search"
	corpStructTmpl = "/corporations/{corporation_id}/structures"
	searchScope    = "esi-search.search_structures.v1"
	corpStructScp  = "esi-corporations.read_structures.v1"
)

// Structure search by name: categories is a closed list (the consent text is "Search for structures"), search is free
// text with a length bound and no control characters; neither value ever appears in an error message.
func TestBuildQuery_StructureSearch(t *testing.T) {
	ok := []struct {
		q    map[string]any
		want string
	}{
		{map[string]any{"categories": "structure", "search": "Jita"}, "categories=structure&search=Jita"},
		{map[string]any{"categories": "structure", "search": "abc"}, "categories=structure&search=abc"},
		{map[string]any{"categories": "structure", "search": "Ölmüh Fortizar ★"},
			"categories=structure&search=%C3%96lm%C3%BCh+Fortizar+%E2%98%85"},
		{map[string]any{"categories": "structure", "search": "a&other=1"}, "categories=structure&search=a%26other%3D1"},
		{map[string]any{"categories": "structure", "search": "x/../y?z#w%20"},
			"categories=structure&search=x%2F..%2Fy%3Fz%23w%2520"},
		{map[string]any{"categories": "structure", "search": strings.Repeat("é", 100)},
			"categories=structure&search=" + strings.Repeat("%C3%A9", 100)},
	}
	for _, c := range ok {
		v, err := buildQuery(searchTmpl, c.q)
		require.NoError(t, err, "%v", c.q)
		require.Equal(t, c.want, v.Encode())
	}
	const secret = "Secret Keepstar"
	// Every case names the refusal it must cause, so a value case cannot pass on a missing key.
	const (
		badSearch = `invalid value for query key "search"`
		badCats   = `invalid value for query key "categories"`
		notAllow  = "is not allowed on this route"
		required  = "is required on this route"
	)
	bad := map[string]struct {
		q    map[string]any
		want string
	}{
		"no keys":                  {map[string]any{}, required},
		"search only":              {map[string]any{"search": "abc"}, required},
		"categories only":          {map[string]any{"categories": "structure"}, required},
		"unknown key":              {map[string]any{"search": "Jita", "language": "en"}, notAllow},
		"strict":                   {map[string]any{"search": "Jita", "strict": true}, notAllow},
		"page":                     {map[string]any{"page": float64(1)}, notAllow},
		"search too short":         {map[string]any{"categories": "structure", "search": "ab"}, badSearch},
		"search empty":             {map[string]any{"categories": "structure", "search": ""}, badSearch},
		"search too long":          {map[string]any{"categories": "structure", "search": strings.Repeat("a", 101)}, badSearch},
		"search number":            {map[string]any{"categories": "structure", "search": float64(123)}, badSearch},
		"search bool":              {map[string]any{"categories": "structure", "search": true}, badSearch},
		"search array":             {map[string]any{"categories": "structure", "search": []any{"Jita"}}, badSearch},
		"search newline":           {map[string]any{"categories": "structure", "search": secret + "\n"}, badSearch},
		"search NUL":               {map[string]any{"categories": "structure", "search": "ab\x00c"}, badSearch},
		"search DEL":               {map[string]any{"categories": "structure", "search": "abc\x7f"}, badSearch},
		"search C1 control":        {map[string]any{"categories": "structure", "search": "abc\u0085"}, badSearch},
		"search zero-width space":  {map[string]any{"categories": "structure", "search": "Ji\u200bta"}, badSearch},
		"search bidi override":     {map[string]any{"categories": "structure", "search": "\u202e" + secret}, badSearch},
		"search BOM":               {map[string]any{"categories": "structure", "search": secret + "\ufeff"}, badSearch},
		"search soft hyphen":       {map[string]any{"categories": "structure", "search": "Ji\u00adta"}, badSearch},
		"search line separator":    {map[string]any{"categories": "structure", "search": secret + "\u2028x"}, badSearch},
		"search para separator":    {map[string]any{"categories": "structure", "search": "ab\u2029c"}, badSearch},
		"search blank":             {map[string]any{"categories": "structure", "search": "     "}, badSearch},
		"search leading space":     {map[string]any{"categories": "structure", "search": " " + secret}, badSearch},
		"search trailing space":    {map[string]any{"categories": "structure", "search": secret + " "}, badSearch},
		"search trailing NBSP":     {map[string]any{"categories": "structure", "search": secret + "\u00a0"}, badSearch},
		"search leading ideo sp":   {map[string]any{"categories": "structure", "search": "\u3000Jita"}, badSearch},
		"search invalid UTF-8":     {map[string]any{"categories": "structure", "search": "ab\xffc"}, badSearch},
		"categories other":         {map[string]any{"categories": "character", "search": secret}, badCats},
		"categories empty":         {map[string]any{"categories": "", "search": "Jita"}, badCats},
		"categories repeated":      {map[string]any{"categories": "structure,structure", "search": "Jita"}, badCats},
		"categories trailing":      {map[string]any{"categories": "structure,", "search": "Jita"}, badCats},
		"categories spaced":        {map[string]any{"categories": "structure ", "search": "Jita"}, badCats},
		"categories smuggles":      {map[string]any{"categories": "structure&search=x", "search": "Jita"}, badCats},
		"categories array":         {map[string]any{"categories": []any{"structure"}, "search": "Jita"}, badCats},
		"categories number":        {map[string]any{"categories": float64(1), "search": "Jita"}, badCats},
		"categories case mismatch": {map[string]any{"categories": "Structure", "search": "Jita"}, badCats},
	}
	for name, c := range bad {
		_, err := buildQuery(searchTmpl, c.q)
		require.Equal(t, apperr.BadParams, apperr.CodeOf(err), name)
		require.Contains(t, err.Error(), c.want, name)
		require.NotContains(t, err.Error(), secret, name)
	}
	// search and categories are this route's only: other routes refuse them.
	for _, tmpl := range []string{corpStructTmpl, "/characters/{character_id}/assets", ""} {
		_, err := buildQuery(tmpl, map[string]any{"search": "Jita"})
		require.Equal(t, apperr.BadParams, apperr.CodeOf(err), tmpl)
		_, err = buildQuery(tmpl, map[string]any{"categories": "structure"})
		require.Equal(t, apperr.BadParams, apperr.CodeOf(err), tmpl)
	}
}

func TestBuildQuery_CorporationStructuresPaged(t *testing.T) {
	v, err := buildQuery(corpStructTmpl, map[string]any{"page": float64(3)})
	require.NoError(t, err)
	require.Equal(t, "page=3", v.Encode())
	for name, q := range map[string]map[string]any{
		"unknown key":  {"page": float64(1), "language": "en"},
		"page zero":    {"page": float64(0)},
		"page too big": {"page": float64(maxPage + 1)},
		"page string":  {"page": "1"},
		"search":       {"search": "Jita"},
	} {
		_, err := buildQuery(corpStructTmpl, q)
		require.Equal(t, apperr.BadParams, apperr.CodeOf(err), name)
	}
}

// The new keys reach ESI encoded: a value that tries to add a parameter stays one value of its own key.
func TestGet_StructureSearchAndCorpStructuresOutbound(t *testing.T) {
	var mu sync.Mutex
	var got []*http.Request
	srv := queryServer(t, func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		got = append(got, r)
		mu.Unlock()
		_, _ = w.Write([]byte(`{}`))
	})
	b, err := New(fakeTokens{scopes: []string{searchScope, corpStructScp}}, srv.URL)
	require.NoError(t, err)
	granted := []string{searchScope, corpStructScp}
	const smuggle = "Jita&other=1&search=x#frag"
	_, err = b.Get(context.Background(), withPlugin(GetParams{CharacterID: 7, Path: "/characters/7/search",
		Query: map[string]any{"categories": "structure", "search": smuggle}}), granted)
	require.NoError(t, err)
	_, err = b.Get(context.Background(), withPlugin(GetParams{CharacterID: 7, Path: "/corporations/98000001/structures",
		Query: map[string]any{"page": float64(2)}}), granted)
	require.NoError(t, err)
	require.Len(t, got, 2)
	require.Equal(t, "/characters/7/search", got[0].URL.Path)
	require.Equal(t, "categories=structure&search=Jita%26other%3D1%26search%3Dx%23frag", got[0].URL.RawQuery)
	q := got[0].URL.Query()
	require.Len(t, q, 2)
	require.Equal(t, []string{smuggle}, q["search"])
	require.Equal(t, []string{"structure"}, q["categories"])
	require.Equal(t, "/corporations/98000001/structures", got[1].URL.Path)
	require.Equal(t, "page=2", got[1].URL.RawQuery)

	for _, p := range []GetParams{
		{CharacterID: 7, Path: "/characters/7/search", Query: map[string]any{"search": "Jita", "other": float64(1)}},
		{CharacterID: 7, Path: "/characters/7/search", Query: map[string]any{"page": float64(1)}},
		{CharacterID: 7, Path: "/characters/7/search"},
		{CharacterID: 7, Path: "/characters/7/search", Query: map[string]any{}},
		{CharacterID: 7, Path: "/characters/7/search", Query: map[string]any{"search": "Jita"}},
		{CharacterID: 7, Path: "/characters/7/search", Query: map[string]any{"categories": "structure"}},
		{CharacterID: 7, Path: "/corporations/98000001/structures", Query: map[string]any{"page": float64(1), "other": float64(1)}},
		{CharacterID: 7, Path: "/corporations/98000001/structures", Query: map[string]any{"search": "Jita"}},
	} {
		_, err := b.Get(context.Background(), withPlugin(p), granted)
		require.Equal(t, apperr.BadParams, apperr.CodeOf(err), "%+v", p)
	}
	require.Len(t, got, 2, "a refused query never reaches ESI")
}

// The search route is the only authenticated route with required keys: an absent or empty query is refused there, on
// every code path, and every other route still takes no query at all.
func TestRouteQuery_RequiredKeysOnSearchOnly(t *testing.T) {
	require.Equal(t, map[string][]string{searchTmpl: {"categories", "search"}}, queryRequired)
	for _, q := range []map[string]any{nil, {}} {
		for _, call := range []func() (url.Values, error){
			func() (url.Values, error) { return buildQuery(searchTmpl, q) },
			func() (url.Values, error) { return routeQuery("/characters/7/search", searchTmpl, q) },
		} {
			_, err := call()
			require.Equal(t, apperr.BadParams, apperr.CodeOf(err), "%v", q)
			require.Contains(t, err.Error(), "is required on this route")
		}
	}
	n := 0
	for tmpl := range queryKeys {
		if tmpl == searchTmpl {
			continue
		}
		n++
		path := placeholderRe.ReplaceAllString(tmpl, "1")
		for _, q := range []map[string]any{nil, {}} {
			v, err := routeQuery(path, tmpl, q)
			require.NoError(t, err, tmpl)
			require.Empty(t, v.Encode(), tmpl)
		}
	}
	require.Equal(t, len(queryKeys)-1, n)
}

// A search answer is cached per character: the same term from a second character goes to ESI again, while a repeat from
// the first character is a cache hit.
func TestGet_StructureSearchNotSharedAcrossCharacters(t *testing.T) {
	var mu sync.Mutex
	var paths []string
	srv := queryServer(t, func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		paths = append(paths, r.URL.Path)
		mu.Unlock()
		w.Header().Set("Expires", time.Now().Add(time.Hour).UTC().Format(http.TimeFormat))
		_, _ = w.Write([]byte(`{"structure":[1021000000001]}`))
	})
	b, err := New(fakeTokens{scopes: []string{searchScope}}, srv.URL)
	require.NoError(t, err)
	granted := []string{searchScope}
	q := map[string]any{"categories": "structure", "search": "Jita"}
	for _, char := range []int64{7, 7, 8} {
		path := "/characters/" + strconv.FormatInt(char, 10) + "/search"
		_, err := b.Get(context.Background(), withPlugin(GetParams{CharacterID: char, Path: path, Query: q}), granted)
		require.NoError(t, err)
	}
	mu.Lock()
	defer mu.Unlock()
	require.Equal(t, []string{"/characters/7/search", "/characters/8/search"}, paths)
}
