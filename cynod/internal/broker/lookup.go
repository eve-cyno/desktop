package broker

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"eve-cyno.dev/go/data/esi"
	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

// maxLookupIDs is ESI's cap on the ids of one assets/names, assets/locations or universe/names call.
const maxLookupIDs = 1000

// lookupRoute is one read-only POST route. Template holds {character_id} or {corporation_id}; Scope is "" for a public route.
type lookupRoute struct {
	Template, Scope string
	Corporation     bool // the route takes a corporation id
}

// lookupRoutes is the closed set of POSTs a plugin may ask for, keyed by kind. Each only reads: ESI uses POST because the
// ids travel in the body. The plugin names a kind, never a path, a method or a scope. It is no general POST.
var lookupRoutes = map[string]lookupRoute{
	"character_asset_names":       {Template: "/characters/{character_id}/assets/names", Scope: "esi-assets.read_assets.v1"},
	"character_asset_locations":   {Template: "/characters/{character_id}/assets/locations", Scope: "esi-assets.read_assets.v1"},
	"corporation_asset_names":     {Template: "/corporations/{corporation_id}/assets/names", Scope: "esi-assets.read_corporation_assets.v1", Corporation: true},
	"corporation_asset_locations": {Template: "/corporations/{corporation_id}/assets/locations", Scope: "esi-assets.read_corporation_assets.v1", Corporation: true},
	"universe_names":              {Template: "/universe/names"},
}

// LookupParams is one lookup. CorporationID is required for the two corporation kinds and refused for the others.
type LookupParams struct {
	PluginID      string  `json:"pluginId"`
	PluginVersion string  `json:"pluginVersion"`
	CompatDate    string  `json:"compatDate"`
	CharacterID   int64   `json:"characterId"`
	CorporationID int64   `json:"corporationId"`
	Kind          string  `json:"kind"`
	IDs           []int64 `json:"ids"`
}

// LookupResult is the status and body of ESI's answer.
type LookupResult struct {
	Status int             `json:"status"`
	Body   json.RawMessage `json:"body"`
}

// Lookup runs one read-only POST of lookupRoutes. Nothing is cached. It makes the same checks as Get (character, manifest
// scope, token scope, error budget, rate share) and ends by the same deadline.
func (b *Broker) Lookup(ctx context.Context, p LookupParams, granted []string) (LookupResult, error) {
	ctx, cancel := context.WithTimeout(ctx, b.deadline)
	defer cancel()
	res, err := b.lookup(ctx, p, granted)
	if err != nil {
		return LookupResult{}, deadlineError(ctx, err)
	}
	return res, nil
}

func (b *Broker) lookup(ctx context.Context, p LookupParams, granted []string) (LookupResult, error) {
	compatDate, err := caller(p.PluginID, p.PluginVersion, p.CompatDate)
	if err != nil {
		return LookupResult{}, err
	}
	rt, ok := lookupRoutes[p.Kind]
	if !ok {
		return LookupResult{}, apperr.New(apperr.BadParams, "unknown lookup kind %q", p.Kind)
	}
	if len(p.IDs) < 1 || len(p.IDs) > maxLookupIDs || slices.ContainsFunc(p.IDs, func(id int64) bool { return id <= 0 }) {
		return LookupResult{}, apperr.New(apperr.BadParams, "ids must be 1 to %d positive integers", maxLookupIDs)
	}
	if len(slices.Compact(slices.Sorted(slices.Values(p.IDs)))) != len(p.IDs) {
		return LookupResult{}, apperr.New(apperr.BadParams, "ids must not repeat")
	}
	if rt.Corporation != (p.CorporationID != 0) || p.CorporationID < 0 {
		return LookupResult{}, apperr.New(apperr.BadParams, "corporationId is required for corporation kinds and refused for the others")
	}
	authed := rt.Scope != ""
	if authed {
		if p.CharacterID <= 0 {
			return LookupResult{}, apperr.New(apperr.BadParams, "invalid character")
		}
		if !slices.Contains(granted, rt.Scope) {
			return LookupResult{}, apperr.New(apperr.ScopeMissing, "the plugin's manifest does not list %s", rt.Scope)
		}
	}
	body, err := json.Marshal(p.IDs)
	if err != nil {
		return LookupResult{}, err
	}
	path := strings.NewReplacer("{character_id}", strconv.FormatInt(p.CharacterID, 10),
		"{corporation_id}", strconv.FormatInt(p.CorporationID, 10)).Replace(rt.Template)
	release, err := b.budget.Acquire(ctx, p.PluginID)
	if err != nil {
		return LookupResult{}, err
	}
	defer release()
	if _, paused := b.budget.Paused(p.PluginID); paused {
		return LookupResult{}, apperr.New(apperr.RateLimited, "%s", PausedMessage)
	}
	bucket := publicBucket
	if authed {
		bucket = characterScope(p.CharacterID)
	}
	if err := b.budget.Take(p.PluginID, bucket); err != nil {
		return LookupResult{}, err
	}
	req := esi.Request{Method: http.MethodPost, Path: path, Body: body, CachePartition: "plugin:" + p.PluginID,
		UserAgentSuffix: userAgentSuffix(p.PluginID, p.PluginVersion), CompatibilityDate: compatDate}
	if authed {
		tok, scopes, err := b.tokens.AccessToken(ctx, p.CharacterID)
		if err != nil {
			return LookupResult{}, err
		}
		if !slices.Contains(scopes, rt.Scope) {
			return LookupResult{}, apperr.New(apperr.ScopeMissing, "character %d has not granted %s; re-authorise it", p.CharacterID, rt.Scope)
		}
		req.AccessToken, req.Scope = tok, bucket
	}
	resp, err := b.client.Do(ctx, req)
	if err != nil {
		return LookupResult{}, err
	}
	b.budget.Record(p.PluginID, resp.Status)
	return LookupResult{Status: resp.Status, Body: jsonBody(resp.Body)}, nil
}
