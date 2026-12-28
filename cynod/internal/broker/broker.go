// Package broker is the one ESI client every plugin shares. It reuses the data core's esi package (ETag cache, rate buckets,
// error limit, compatibility date) and adds the scope checks and, per plugin, a cache partition, a User-Agent
// suffix, a compatibility date, a rate share, a cap on calls in flight and an error budget.
package broker

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"eve-cyno.dev/go/data/esi"
	"github.com/eve-cyno/desktop/cynod/internal/apperr"
	"github.com/eve-cyno/desktop/cynod/internal/esicache"
)

// TokenSource is the vault.
type TokenSource interface {
	AccessToken(ctx context.Context, id int64) (string, []string, error)
}

type Broker struct {
	client *esi.Client
	// writes is the client of the fitting writes (fittings.go): no retry, so a write is sent once, and no cache. It
	// keeps its own view of ESI's rate limits and error limit, apart from client's; the writes are rare, and a 420 or
	// 429 one meets is answered rate_limited.
	writes   *esi.Client
	tokens   TokenSource
	budget   *Budget
	store    PersistentStore // nil: memory cache only
	deadline time.Duration   // of each Get (CallDeadline)
	now      func() time.Time

	writeMu    sync.Mutex
	writeCount map[int64]uint64 // fitting writes sent per character (dropAfterWrite)
}

// CallDeadline bounds one Get and one Lookup: the wait for one of the plugin's MaxInFlight slots, the token step, the client's
// back-off and the HTTP exchange. A call that reaches it answers timeout. It stays at least 2 s under the host's limit
// for esi.get (ESI_GET_HOST_LIMIT_MS in host/src/cynod.ts, checked by a test), so the plugin gets cynod's answer, not
// the host's.
// The vault's steps honour the deadline (its per-character lock included), except its keychain calls and the
// discovery lock (ensureSSO holds a plain mutex across Discover, so a second caller waits for the first one's
// discovery, up to the SSO client's 20 s timeout): those can hold a call past it, and the host's limit and its
// $/cancel stand behind that. A token refresh the call leaves finishes
// behind it, so a rotated refresh token is never lost (vault.refresh), and cynod's exit waits for it (vault.Drain).
// Identical calls share one upstream request (esi.Client.Do). It runs on its own context, so one caller leaving does
// not cut it for the others, and it is cancelled once its last caller has left: calls that all reach the deadline end
// the HTTP request too (TestGet_SharedRequestEndsWhenItsCallersTimeOut).
const CallDeadline = 25 * time.Second

// PersistentStore is the disk tier (esicache.Disk): the esi package's Store, plus the generations and the forgets the
// broker drives.
type PersistentStore interface {
	esi.Store
	Gen(partition, scope string) uint64
	ForgetPartition(partition string)
	ForgetScope(partition, scope string)
	ForgetScopePrefix(partition, prefix string)
	Keep(partitions []string) int
}

// Option configures New.
type Option func(*options)

type options struct {
	hostVersion  string
	now          func() time.Time
	store        PersistentStore
	callDeadline time.Duration
}

// WithHostVersion sets the host version in the User-Agent ("desktop-<version>"); the default is "dev".
func WithHostVersion(v string) Option { return func(o *options) { o.hostVersion = v } }

// WithStore puts a persistent tier behind the memory cache. A call reads the store's generation for its partition and
// scope when it starts and carries it in its context, so a forget that runs while the call is in flight stops the
// answer from being written back (see esicache).
func WithStore(s PersistentStore) Option { return func(o *options) { o.store = s } }

// WithClock replaces the clock of the rate share and the error budget (tests).
func WithClock(now func() time.Time) Option { return func(o *options) { o.now = now } }

// WithCallDeadline replaces CallDeadline (tests); d <= 0 keeps it.
func WithCallDeadline(d time.Duration) Option {
	return func(o *options) {
		if d > 0 {
			o.callDeadline = d
		}
	}
}

// maxConcurrent is the shared client's global limit on requests in flight: 4 plugins' worth of MaxInFlight,
// so one plugin's slow calls cannot hold every slot.
const maxConcurrent = 4 * MaxInFlight

// hasControlByte reports a byte below 0x20 or 0x7f (the esi package refuses them too; this keeps the code bad_params).
func hasControlByte(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] < 0x20 || s[i] == 0x7f {
			return true
		}
	}
	return false
}

// New builds the broker; baseURL "" means esi.DefaultBaseURL.
func New(tokens TokenSource, baseURL string, opts ...Option) (*Broker, error) {
	o := options{hostVersion: "dev", callDeadline: CallDeadline}
	for _, f := range opts {
		f(&o)
	}
	if o.now == nil {
		o.now = time.Now
	}
	cfg := esi.Config{BaseURL: baseURL, MaxConcurrent: maxConcurrent, Version: "desktop-" + o.hostVersion, Contact: "eve:Bythlak"}
	if o.store != nil {
		cfg.Store = o.store
	}
	c, err := esi.New(cfg)
	if err != nil {
		return nil, err
	}
	w, err := esi.New(esi.Config{BaseURL: baseURL, MaxConcurrent: MaxInFlight, Version: cfg.Version, Contact: cfg.Contact,
		MaxRetries: -1, CacheBytes: -1, HTTPClient: writeHTTPClient()})
	if err != nil {
		return nil, err
	}
	return &Broker{client: c, writes: w, tokens: tokens, budget: newBudget(o.now), store: o.store, deadline: o.callDeadline, now: o.now}, nil
}

// writeHTTPTimeout bounds one round trip of the write client, as the esi package's default client does.
const writeHTTPTimeout = 30 * time.Second

// writeHTTPClient is the transport of the fitting writes. It never follows a redirect: Go's default client turns a
// 302 or 303 to a DELETE into a GET (a "deleted" answer with nothing deleted) and sends a POST again on a 307 or 308
// (a second request). The 3xx comes back as the answer, and statusError makes it sent_no_answer. Its transport is
// http.DefaultTransport behind sendMarker, so writeFitting can tell a failure before the send from one after it.
func writeHTTPClient() *http.Client {
	return &http.Client{Timeout: writeHTTPTimeout, Transport: sendMarker{http.DefaultTransport},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

// OnPaused sets the function that runs once each time a plugin is paused; call it before serving.
func (b *Broker) OnPaused(fn func(pluginID string, until time.Time)) { b.budget.onPause = fn }

// GetParams is one plugin call. Path is "/route" without a query string, as the esi package expects.
type GetParams struct {
	CharacterID   int64  `json:"characterId"`
	Path          string `json:"path"`
	PluginID      string `json:"pluginId"`
	PluginVersion string `json:"pluginVersion"`
	CompatDate    string `json:"compatDate"`
	// Query holds the route's query parameters; the allow-list in queries.go decides which keys and values pass.
	Query map[string]any `json:"query"`
}

// GetResult is all a plugin learns of an ESI answer: the status and body, and the cache metadata of the page.
// Pages is X-Pages; LastModified and ExpiresAt are epoch milliseconds (the unit of esi.paused). Each is null when ESI
// sent none. Rate-limit and error-limit data stay in cynod.
type GetResult struct {
	Status       int             `json:"status"`
	Body         json.RawMessage `json:"body"`
	Pages        *int            `json:"pages"`
	LastModified *int64          `json:"lastModified"`
	ETag         *string         `json:"etag"`
	ExpiresAt    *int64          `json:"expiresAt"`
	FromCache    bool            `json:"fromCache"`
}

var (
	// pluginIDRe mirrors the host's PLUGIN_ID_RE (host/src/manifest.ts).
	pluginIDRe = regexp.MustCompile(`^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*){2,}$`)
	dateShape  = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	versionRe  = regexp.MustCompile(`^[0-9A-Za-z.+-]{1,64}$`)
)

const (
	maxSuffix   = 100
	maxPluginID = 100
)

// compat answers the manifest's date when it is a valid date not after the default, else the default.
func compat(d string) (string, error) {
	if d == "" {
		return esi.DefaultCompatibilityDate, nil
	}
	if !dateShape.MatchString(d) {
		return "", apperr.New(apperr.BadParams, "compatDate must be empty or YYYY-MM-DD")
	}
	if t, err := time.Parse("2006-01-02", d); err != nil || t.Format("2006-01-02") != d {
		return esi.DefaultCompatibilityDate, nil // not a real date (the manifest schema checks only the pattern)
	}
	if d > esi.DefaultCompatibilityDate {
		return esi.DefaultCompatibilityDate, nil
	}
	return d, nil
}

// Get serves a plugin call. granted is the plugin's ESI permission list from its manifest, supplied by the host.
// The call ends by CallDeadline. A failure once the call's deadline (this one or the caller's) has passed answers
// timeout, whatever the step that saw it made of it (some format the context error with %v); so does an error that
// wraps a deadline of its own. A cancelled ctx (the host's $/cancel, cynod's shutdown) keeps the step's error.
func (b *Broker) Get(ctx context.Context, p GetParams, granted []string) (GetResult, error) {
	ctx, cancel := context.WithTimeout(ctx, b.deadline)
	defer cancel()
	res, err := b.get(ctx, p, granted)
	if err == nil {
		return res, nil
	}
	return GetResult{}, deadlineError(ctx, err)
}

// deadlineError is err, or code timeout when the call's deadline has passed.
func deadlineError(ctx context.Context, err error) error {
	if errors.Is(ctx.Err(), context.DeadlineExceeded) || errors.Is(err, context.DeadlineExceeded) {
		cause := err
		if !errors.Is(err, context.DeadlineExceeded) {
			cause = errors.Join(context.DeadlineExceeded, err)
		}
		return timeoutError{&apperr.Error{Code: apperr.Timeout, Msg: "the ESI call did not finish in time"}, cause}
	}
	return err
}

// caller checks a plugin's identity and compatibility date, for any call.
func caller(pluginID, version, date string) (string, error) {
	if len(pluginID) > maxPluginID || !pluginIDRe.MatchString(pluginID) {
		return "", apperr.New(apperr.BadParams, "invalid plugin id")
	}
	if !versionRe.MatchString(version) {
		return "", apperr.New(apperr.BadParams, "invalid plugin version")
	}
	return compat(date)
}

// userAgentSuffix names the plugin in the User-Agent.
func userAgentSuffix(pluginID, version string) string {
	suffix := "plugin/" + pluginID + "@" + version
	if len(suffix) > maxSuffix {
		suffix = suffix[:maxSuffix] // the User-Agent is informational; the cache partition keeps the whole id
	}
	return suffix
}

// WaypointScope is the scope of SetWaypoint: the broker's own, never one a caller names.
const WaypointScope = "esi-ui.write_waypoint.v1"

// WaypointParams is one waypoint. destination_id, clear_other_waypoints and add_to_beginning are all required by ESI.
type WaypointParams struct {
	PluginID            string `json:"pluginId"`
	PluginVersion       string `json:"pluginVersion"`
	CompatDate          string `json:"compatDate"`
	CharacterID         int64  `json:"characterId"`
	DestinationID       int64  `json:"destinationId"`
	ClearOtherWaypoints bool   `json:"clearOtherWaypoints"`
	AddToBeginning      bool   `json:"addToBeginning"`
}

// SetWaypoint sets one autopilot waypoint in the character's client. It is the broker's one write, and deliberately no
// general POST: the route is a constant, never in the route table, and nothing is cached. Same deadline as Get.
func (b *Broker) SetWaypoint(ctx context.Context, p WaypointParams, granted []string) error {
	ctx, cancel := context.WithTimeout(ctx, b.deadline)
	defer cancel()
	if err := b.setWaypoint(ctx, p, granted); err != nil {
		return deadlineError(ctx, err)
	}
	return nil
}

func (b *Broker) setWaypoint(ctx context.Context, p WaypointParams, granted []string) error {
	compatDate, err := caller(p.PluginID, p.PluginVersion, p.CompatDate)
	if err != nil {
		return err
	}
	if p.CharacterID <= 0 || p.DestinationID <= 0 {
		return apperr.New(apperr.BadParams, "invalid character or destination")
	}
	if !slices.Contains(granted, WaypointScope) {
		return apperr.New(apperr.ScopeMissing, "the plugin's manifest does not list %s", WaypointScope)
	}
	release, err := b.budget.Acquire(ctx, p.PluginID)
	if err != nil {
		return err
	}
	defer release()
	if _, paused := b.budget.Paused(p.PluginID); paused {
		return apperr.New(apperr.RateLimited, "%s", PausedMessage)
	}
	bucket := characterScope(p.CharacterID)
	if err := b.budget.Take(p.PluginID, bucket); err != nil {
		return err
	}
	tok, scopes, err := b.tokens.AccessToken(ctx, p.CharacterID)
	if err != nil {
		return err
	}
	if !slices.Contains(scopes, WaypointScope) {
		return apperr.New(apperr.ScopeMissing, "character %d has not granted %s; re-authorise it", p.CharacterID, WaypointScope)
	}
	resp, err := b.client.Do(ctx, esi.Request{
		Method: http.MethodPost, Path: "/ui/autopilot/waypoint", AccessToken: tok, Scope: bucket, UserAgentSuffix: userAgentSuffix(p.PluginID, p.PluginVersion),
		CachePartition: "plugin:" + p.PluginID, CompatibilityDate: compatDate,
		Query: url.Values{
			"destination_id":        {strconv.FormatInt(p.DestinationID, 10)},
			"clear_other_waypoints": {strconv.FormatBool(p.ClearOtherWaypoints)},
			"add_to_beginning":      {strconv.FormatBool(p.AddToBeginning)},
		},
	})
	if err != nil {
		return err
	}
	b.budget.Record(p.PluginID, resp.Status)
	switch {
	case resp.Status >= 200 && resp.Status < 300:
		return nil
	case resp.Status == http.StatusUnauthorized || resp.Status == http.StatusForbidden:
		return apperr.New(apperr.ScopeMissing, "ESI refused the waypoint; re-authorise the character")
	case resp.Status == 420 || resp.Status == http.StatusTooManyRequests:
		return apperr.New(apperr.RateLimited, "ESI asked to slow down")
	}
	return apperr.New(apperr.Internal, "ESI answered %d", resp.Status) // the body stays here: it is ESI's text, not the plugin's
}

// timeoutError is code timeout with the deadline error underneath (errors.Is(err, context.DeadlineExceeded) holds).
// Its message leaves the cause out: the client's errors name the path, which can hold a character id.
type timeoutError struct {
	code  *apperr.Error
	cause error
}

func (e timeoutError) Error() string   { return e.code.Error() }
func (e timeoutError) Unwrap() []error { return []error{e.code, e.cause} }

func (b *Broker) get(ctx context.Context, p GetParams, granted []string) (GetResult, error) {
	compatDate, err := caller(p.PluginID, p.PluginVersion, p.CompatDate)
	if err != nil {
		return GetResult{}, err
	}
	if strings.Contains(p.Path, "..") || strings.Contains(p.Path, "//") || strings.ContainsAny(p.Path, "?#") ||
		!strings.HasPrefix(p.Path, "/") || hasControlByte(p.Path) {
		return GetResult{}, apperr.New(apperr.BadParams, "invalid ESI path %q", p.Path)
	}
	if strings.HasSuffix(p.Path, "/") {
		return GetResult{}, apperr.New(apperr.BadParams, "invalid ESI path %q: trailing slash", p.Path)
	}
	partition := "plugin:" + p.PluginID
	rt, pathID, authed := matchRoute(p.Path)
	query, err := routeQuery(p.Path, rt.Template, p.Query) // rt is the zero route on a public path: publicQueries decide
	if err != nil {
		return GetResult{}, err
	}
	cacheScope := "" // the response-cache scope: one per character on an authenticated route, shared on a public one
	if authed {
		cacheScope = characterScope(p.CharacterID)
	}
	if b.store != nil { // before anything waits: a forget from here on stops this call's answer from reaching the disk
		ctx = esicache.WithGeneration(ctx, b.store.Gen(partition, cacheScope))
	}
	release, err := b.budget.Acquire(ctx, p.PluginID)
	if err != nil {
		return GetResult{}, err
	}
	defer release()
	if _, paused := b.budget.Paused(p.PluginID); paused {
		return GetResult{}, apperr.New(apperr.RateLimited, "%s", PausedMessage)
	}
	req := esi.Request{Method: http.MethodGet, Path: p.Path, Query: query, CachePartition: partition,
		UserAgentSuffix: userAgentSuffix(p.PluginID, p.PluginVersion), CompatibilityDate: compatDate}
	bucket := publicBucket
	if isMarketOrders(p.Path) {
		bucket = marketOrderBucket
	}
	if authed {
		scope := rt.Scope
		if strings.Contains(rt.Template, "{character_id}") && pathID != p.CharacterID {
			return GetResult{}, apperr.New(apperr.NotPermitted, "the path names character %d, the call is for %d", pathID, p.CharacterID)
		}
		if !slices.Contains(granted, scope) {
			return GetResult{}, apperr.New(apperr.ScopeMissing, "the plugin's manifest does not list %s", scope)
		}
		bucket = cacheScope
	}
	if err := b.budget.Take(p.PluginID, bucket); err != nil {
		return GetResult{}, err
	}
	if authed {
		tok, scopes, err := b.tokens.AccessToken(ctx, p.CharacterID)
		if err != nil {
			return GetResult{}, err
		}
		if !slices.Contains(scopes, rt.Scope) {
			return GetResult{}, apperr.New(apperr.ScopeMissing, "character %d has not granted %s; re-authorise it", p.CharacterID, rt.Scope)
		}
		req.AccessToken = tok
		req.Scope = bucket
	}
	var writes uint64
	if authed {
		writes = b.fittingWrites(p.CharacterID)
	}
	resp, err := b.client.Do(ctx, req)
	if authed && b.fittingWrites(p.CharacterID) != writes {
		// A fitting write of the character was sent while this read was out: its answer may be from before the write and
		// may have reached the cache after the write dropped it (dropAfterWrite). Drop this partition's copy again.
		b.client.Forget(func(pt, s string) bool { return pt == partition && s == cacheScope })
	}
	if err != nil {
		return GetResult{}, err
	}
	if resp.FromCache && !resp.Revalidated { // no request was sent: it costs no share and is no error
		b.budget.Refund(p.PluginID, bucket)
	} else if resp.Status == http.StatusForbidden && structureDenyTemplates[rt.Template] {
		// A 403 on a structure the character cannot dock at is a normal answer, not a plugin error (the plugin caches it).
		// It stays out of the ErrorBudget but has its own window, so spamming it still brakes the plugin.
		b.budget.RecordStructureDenied(p.PluginID)
	} else {
		b.budget.Record(p.PluginID, resp.Status)
	}
	return resultOf(resp, b.now()), nil
}

// structureDenyTemplates are the routes whose 403 has its own window (StructureDenyBudget): a structure the character
// cannot dock at, or whose market it cannot see, answers 403 as a normal answer.
var structureDenyTemplates = map[string]bool{
	"/universe/structures/{structure_id}": true,
	"/markets/structures/{structure_id}":  true,
}

// resultOf builds the plugin's view of an answer.
func resultOf(resp *esi.Response, now time.Time) GetResult {
	res := GetResult{Status: resp.Status, Body: jsonBody(resp.Body), FromCache: resp.FromCache}
	if resp.Pages > 0 {
		res.Pages = &resp.Pages
	}
	if !resp.LastModified.IsZero() {
		ms := resp.LastModified.UnixMilli()
		res.LastModified = &ms
	}
	if resp.ETag != "" {
		res.ETag = &resp.ETag
	}
	if exp, ok := expiry(resp, now); ok {
		ms := exp.UnixMilli()
		res.ExpiresAt = &ms
	}
	return res
}

// expiry is Response.Expires, else Cache-Control max-age. For an answer fetched just now the max-age counts from the
// local clock (now), because the plugin compares expiresAt with its own clock and ESI's Date may differ from it. A
// cached answer was fetched earlier, so its max-age counts from the stored Date header.
func expiry(resp *esi.Response, now time.Time) (time.Time, bool) {
	if !resp.Expires.IsZero() {
		return resp.Expires, true
	}
	date := now
	if resp.FromCache && !resp.Revalidated { // a 304 carries its own Date: a fresh answer
		var err error
		if date, err = http.ParseTime(resp.Header.Get("Date")); err != nil {
			return time.Time{}, false
		}
	}
	for _, d := range strings.Split(resp.Header.Get("Cache-Control"), ",") {
		d = strings.ToLower(strings.TrimSpace(d))
		if v, ok := strings.CutPrefix(d, "max-age="); ok {
			if secs, err := strconv.ParseInt(v, 10, 32); err == nil && secs >= 0 {
				return date.Add(time.Duration(secs) * time.Second), true
			}
		}
	}
	return time.Time{}, false
}

// jsonBody makes any upstream body safe to embed in a JSON response: empty becomes null, text becomes a JSON string.
func jsonBody(body []byte) json.RawMessage {
	if len(bytes.TrimSpace(body)) == 0 {
		return json.RawMessage("null")
	}
	if json.Valid(body) {
		return json.RawMessage(body)
	}
	s, _ := json.Marshal(string(body)) // a string always marshals
	return s
}

// ForgetPlugin drops a plugin's cached ESI answers from memory, and its public answers from disk: the whole partition, or,
// with characterIDs, only those characters' scopes in it. Character answers are never on disk (esicache stores public
// answers only); the per-scope disk forget is defense in depth. Answers in flight are not written back to disk.
func (b *Broker) ForgetPlugin(pluginID string, characterIDs ...int64) {
	partition := "plugin:" + pluginID
	if len(characterIDs) == 0 {
		if b.store != nil {
			b.store.ForgetPartition(partition)
		}
		b.client.Forget(func(p, _ string) bool { return p == partition })
		return
	}
	scopes := make(map[string]bool, len(characterIDs))
	for _, id := range characterIDs {
		scope := characterScope(id)
		scopes[scope] = true
		if b.store != nil {
			b.store.ForgetScope(partition, scope)
		}
	}
	b.client.Forget(func(p, s string) bool { return p == partition && scopes[s] })
}

// ForgetPluginCharacters drops every character's cached ESI answers in a plugin's partition from memory (the disk holds
// none; the disk forget is defense in depth); its public answers (scope "") stay. Answers in flight of a character are
// not written back to disk.
func (b *Broker) ForgetPluginCharacters(pluginID string) {
	partition := "plugin:" + pluginID
	if b.store != nil {
		b.store.ForgetScopePrefix(partition, characterScopePrefix)
	}
	b.client.Forget(func(p, s string) bool { return p == partition && strings.HasPrefix(s, characterScopePrefix) })
}

// ForgetCharacter drops a character's cached ESI answers in every partition from memory (the disk holds none; the disk
// forget is defense in depth).
func (b *Broker) ForgetCharacter(id int64) {
	scope := characterScope(id)
	if b.store != nil {
		b.store.ForgetScope("", scope)
	}
	b.client.Forget(func(_, s string) bool { return s == scope })
}

// KeepPartitions drops the cached answers of every plugin not in pluginIDs and returns how many plugin partitions it
// removed (the disk's count when there is a disk). Partitions that are not plugin partitions stay, and so do the
// host's own (plugin:eve-cyno.host.*, the presence service), whatever the list says.
func (b *Broker) KeepPartitions(pluginIDs []string) int {
	keep := make([]string, len(pluginIDs))
	for i, id := range pluginIDs {
		keep[i] = "plugin:" + id
	}
	removed := 0
	if b.store != nil {
		removed = b.store.Keep(keep)
	}
	seen := map[string]bool{}
	b.client.Forget(func(p, _ string) bool {
		drop := strings.HasPrefix(p, "plugin:") && !esicache.Protected(p) && !slices.Contains(keep, p)
		if drop {
			seen[p] = true
		}
		return drop
	})
	if b.store == nil {
		removed = len(seen)
	}
	return removed
}

// characterScopePrefix starts the cache scope of every character's answers (characterScope); a public answer's scope is "".
const characterScopePrefix = "character:"

func characterScope(id int64) string { return characterScopePrefix + strconv.FormatInt(id, 10) }
