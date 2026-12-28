package broker

import (
	"encoding/json"
	"math"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

// queryKind is the value shape one query key accepts.
type queryKind int

const (
	queryPage        queryKind = iota // integer 1 to maxPage
	queryID                           // integer 1 to 2^63-1
	queryBool                         // true or false
	queryInt32ID                      // integer 1 to 2^31-1 (ESI's int32 ids, such as type_id)
	querySearch                       // free text: minSearchRunes to maxSearchRunes runes, no control or format character
	queryCategories                   // a comma-separated list of searchCategories, each at most once
	minSearchRunes   = 3              // ESI's own minimum for /characters/{character_id}/search
	maxSearchRunes   = 100            // a name to look up, not a document: bounds the URL and the cache key
	maxPage          = 100000
	maxInt32ID       = math.MaxInt32
	maxQueryKeys     = 4
	maxExactFloatInt = 1 << 53 // a JSON number above this has lost its integer precision
)

// queryKeys is the allow-list of query parameters per route template: the paged and filtered routes. It is
// kept by hand (the OpenAPI document is not regenerated offline); TestQueryKeys_TemplatesAreGeneratedRoutes pins every
// template to generatedRoutes. An authenticated route not in the table takes no query; public routes have their own
// table (publicQueries).
var queryKeys = map[string]map[string]queryKind{
	"/characters/{character_id}/assets":              {"page": queryPage},
	"/characters/{character_id}/wallet/journal":      {"page": queryPage},
	"/characters/{character_id}/orders/history":      {"page": queryPage},
	"/characters/{character_id}/contracts":           {"page": queryPage},
	"/corporations/{corporation_id}/assets":          {"page": queryPage},
	"/corporations/{corporation_id}/orders":          {"page": queryPage},
	"/corporations/{corporation_id}/orders/history":  {"page": queryPage},
	"/characters/{character_id}/wallet/transactions": {"from_id": queryID},
	"/characters/{character_id}/industry/jobs":       {"include_completed": queryBool},
	"/corporations/{corporation_id}/industry/jobs":   {"page": queryPage, "include_completed": queryBool},
	"/characters/{character_id}/blueprints":          {"page": queryPage},
	"/corporations/{corporation_id}/blueprints":      {"page": queryPage},
	"/markets/structures/{structure_id}":             {"page": queryPage},
	"/characters/{character_id}/search":              {"categories": queryCategories, "search": querySearch},
	"/corporations/{corporation_id}/structures":      {"page": queryPage},
}

// queryRequired lists the keys an authenticated route must send, checked even when the query is absent. Only the search
// route has any: ESI answers 400 to a search without categories or search, and every 400 spends the shared error limit.
var queryRequired = map[string][]string{
	"/characters/{character_id}/search": {"categories", "search"},
}

// searchCategories are the categories a plugin may search on /characters/{character_id}/search. The route's scope is
// esi-search.search_structures.v1, consented to as "Search for structures", so the list holds structure only, although
// ESI would answer other categories (character, corporation and more) under the same scope.
var searchCategories = []string{"structure"}

// publicQuery is the query rule of one public (unauthenticated) route template: the keys a plugin may send, the keys it
// must send, and the fixed keys the broker adds after validation (the plugin never sends those).
type publicQuery struct {
	keys     map[string]queryKind
	required []string
	fixed    url.Values
}

// marketOrdersRoute is the region order book, the one route with the larger rate share (budget.go).
const marketOrdersRoute = "/markets/{region_id}/orders"

func isMarketOrders(path string) bool {
	_, hit := matchTemplate(marketOrdersRoute, nil, strings.Split(strings.TrimPrefix(path, "/"), "/"))
	return hit
}

// publicQueries is the allow-list of query parameters of public routes, kept apart from queryKeys: a public template is
// never in generatedRoutes (TestPublicQueries_ShareNoTemplateWithGeneratedRoutes), so a call that matches one is sent
// with no token. A public path that matches no entry takes no query.
//
// /markets/{region_id}/orders is the region book of one type (for the Assets plugin's user-added NPC stations): type_id is
// required, so a plugin cannot pull a region's whole book, and order_type is always "all". page is sent only when the
// plugin sends it and has the authenticated paged routes' bound, queryPage (1 to maxPage; ESI's default is page 1).
var publicQueries = map[string]publicQuery{
	marketOrdersRoute: {
		keys:     map[string]queryKind{"type_id": queryInt32ID, "page": queryPage},
		required: []string{"type_id"},
		fixed:    url.Values{"order_type": {"all"}},
	},
}

// routeQuery validates a call's query: against queryKeys for an authenticated template, against publicQueries for a
// public path (template "").
func routeQuery(path, template string, q map[string]any) (url.Values, error) {
	if template != "" {
		return buildQuery(template, q)
	}
	segs := strings.Split(strings.TrimPrefix(path, "/"), "/")
	for tmpl, pq := range publicQueries {
		if _, hit := matchTemplate(tmpl, nil, segs); hit {
			return pq.build(q)
		}
	}
	return buildQuery("", q)
}

// build validates q against the rule and returns it with the fixed keys added.
func (pq publicQuery) build(q map[string]any) (url.Values, error) {
	// Defensive guard: the table allows two keys, so today it never fires; it keeps a future wider entry bounded.
	if len(q) > maxQueryKeys {
		return nil, apperr.New(apperr.BadParams, "too many query keys")
	}
	out, err := validate(pq.keys, q)
	if err != nil {
		return nil, err
	}
	if err := requireKeys(out, pq.required); err != nil {
		return nil, err
	}
	for k, v := range pq.fixed {
		out[k] = slices.Clone(v)
	}
	return out, nil
}

// buildQuery validates a plugin's query against the allow-list of template ("" for a public path) and returns the
// url.Values; Encode sorts the keys, so the cache key is canonical.
func buildQuery(template string, q map[string]any) (url.Values, error) {
	if len(q) > maxQueryKeys {
		return nil, apperr.New(apperr.BadParams, "too many query keys")
	}
	out, err := validate(queryKeys[template], q)
	if err != nil {
		return nil, err
	}
	if err := requireKeys(out, queryRequired[template]); err != nil {
		return nil, err
	}
	if len(out) == 0 {
		return nil, nil
	}
	return out, nil
}

// requireKeys refuses a query that lacks one of the required keys.
func requireKeys(out url.Values, required []string) error {
	for _, k := range required {
		if !out.Has(k) {
			return apperr.New(apperr.BadParams, "query key %q is required on this route", k)
		}
	}
	return nil
}

// validate checks every key and value of q against allowed.
func validate(allowed map[string]queryKind, q map[string]any) (url.Values, error) {
	out := make(url.Values, len(q))
	for k, v := range q {
		kind, ok := allowed[k]
		if !ok {
			return nil, apperr.New(apperr.BadParams, "query key %q is not allowed on this route", k)
		}
		s, ok := queryValue(kind, v)
		if !ok {
			return nil, apperr.New(apperr.BadParams, "invalid value for query key %q", k)
		}
		out.Set(k, s)
	}
	return out, nil
}

func queryValue(kind queryKind, v any) (string, bool) {
	switch kind {
	case queryBool:
		b, ok := v.(bool)
		return strconv.FormatBool(b), ok
	case querySearch:
		s, ok := v.(string)
		return s, ok && searchText(s)
	case queryCategories:
		s, ok := v.(string)
		return s, ok && categoryList(s)
	}
	n, ok := wholeNumber(v)
	if !ok || n < 1 || (kind == queryPage && n > maxPage) || (kind == queryInt32ID && n > maxInt32ID) {
		return "", false
	}
	return strconv.FormatInt(n, 10), true
}

// wholeNumber reads a JSON number (or a Go integer) that is a whole number.
func wholeNumber(v any) (int64, bool) {
	switch n := v.(type) {
	case int:
		return int64(n), true
	case int64:
		return n, true
	case json.Number:
		i, err := strconv.ParseInt(n.String(), 10, 64)
		return i, err == nil
	case float64:
		if n != math.Trunc(n) || math.Abs(n) > maxExactFloatInt {
			return 0, false
		}
		return int64(n), true
	}
	return 0, false
}

// searchText reports whether s is a search term the broker passes on: valid UTF-8, minSearchRunes to maxSearchRunes
// runes, no control character (Cc), format character (Cf: zero-width, bidi override, BOM, soft hyphen) or line or
// paragraph separator (Zl, Zp), and no leading or trailing space (so a blank term is refused too). url.Values.Encode
// escapes it, so a "&", "=" or "#" in it stays part of this one value.
func searchText(s string) bool {
	if !utf8.ValidString(s) || strings.TrimSpace(s) != s {
		return false
	}
	if n := utf8.RuneCountInString(s); n < minSearchRunes || n > maxSearchRunes {
		return false
	}
	return !strings.ContainsFunc(s, hiddenRune)
}

// hiddenRune reports a rune that is invisible or breaks a line: control, format, line separator, paragraph separator.
func hiddenRune(r rune) bool {
	return unicode.In(r, unicode.Cc, unicode.Cf, unicode.Zl, unicode.Zp)
}

// categoryList reports whether s is a comma-separated list of searchCategories with no repeat and no empty item.
func categoryList(s string) bool {
	items := strings.Split(s, ",")
	for i, c := range items {
		if !slices.Contains(searchCategories, c) || slices.Contains(items[:i], c) {
			return false
		}
	}
	return true
}
