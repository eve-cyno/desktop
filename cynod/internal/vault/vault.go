// Package vault is the character vault: one SSO round per character, refresh tokens in the OS keychain,
// access tokens only in memory.
package vault

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"net/url"
	"slices"
	"sync"
	"time"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

// DiscoveryRetry is how long a failed SSO discovery is remembered before the next vault use tries again.
const DiscoveryRetry = 60 * time.Second

// RoundTimeout is how long a sign-in round lasts, counted from BeginAdd: a first sign-in adds a password and a second factor.
const RoundTimeout = 180 * time.Second

const (
	sweepInterval = 5 * time.Second  // how often the sweeper looks at the rounds
	sweepGrace    = 10 * time.Second // how long past its deadline a round nobody waits for is kept
	// verifyFloor is the least time a redirect's Verify gets once the code is exchanged (spent), however little of the
	// round is left: the round's own Wait keeps waiting for a redirect it has claimed.
	verifyFloor = 30 * time.Second
)

// lockWaitFloor is the least time a redirect waits for a character lock a refresh holds, however little of the round is
// left. 20 s is the SSO client's request timeout (cmd/cynod): the refresh's token request answers or gives up within it.
// A variable so a test can shorten it.
var lockWaitFloor = 20 * time.Second

// Config holds the registered redirect and defaults.
type Config struct {
	ClientID         string
	LoopbackPort     int    // 47811; 0 in tests (no listener)
	LoopbackRedirect string // http://localhost:47811/callback
	DefaultScopes    []string
	MetadataURL      string // the SSO metadata document; "" means MetadataURL
}

// AddResult is one round's outcome. Code is empty on success.
type AddResult struct {
	AttemptID string     `json:"attemptId"`
	Character *Character `json:"character,omitempty"`
	Duplicate bool       `json:"duplicate"`
	Code      string     `json:"code,omitempty"`
	Message   string     `json:"message,omitempty"`
}

// Round is what BeginAdd hands out: the attempt, the page to open and when the round ends.
type Round struct {
	ID           string
	AuthorizeURL string
	Deadline     time.Time
}

type attempt struct {
	id, state, verifier string
	expect              int64 // the character this round is for; 0 means any
	deadline            time.Time
	claimed             bool // a redirect is being processed (guarded by Vault.mu)
	ended               bool // the result is in done (guarded by Vault.mu)
	done                chan AddResult
}

type access struct {
	token  string
	scopes []string
	exp    time.Time
}

// Vault runs SSO rounds and hands out access tokens to the broker.
type Vault struct {
	cfg      Config
	sso      *SSO
	store    *Store
	mu       sync.Mutex
	pending  map[string]*attempt // rounds not ended yet, by state
	byID     map[string]*attempt // rounds whose result has not been collected, by id
	cache    map[int64]access
	locks    map[int64]chan struct{} // per-character refresh locks: a one-slot channel, so a wait can end with its ctx
	server   *Listener               // open while a round is pending
	sweeping bool
	after    func(time.Duration) <-chan time.Time // the sweeper's and Wait's timer (a test injects its own)

	clockMu sync.RWMutex
	clock   func() time.Time

	discMu     sync.Mutex // guards discovery: one attempt at a time, none inside the retry window
	discFailed time.Time  // when the last attempt failed; zero when none is pending
	ssoDown    bool
	onSSO      func(down bool)

	rotMu   sync.Mutex
	rotN    int           // token rotations running (refresh's goroutine), guarded by rotMu
	rotIdle chan struct{} // closed when rotN falls to 0; a new one when it rises from 0
}

func New(cfg Config, sso *SSO, store *Store) *Vault {
	return &Vault{cfg: cfg, sso: sso, store: store, pending: map[string]*attempt{}, byID: map[string]*attempt{},
		cache: map[int64]access{}, locks: map[int64]chan struct{}{}, clock: time.Now, after: time.After}
}

func (v *Vault) now() time.Time {
	v.clockMu.RLock()
	defer v.clockMu.RUnlock()
	return v.clock()
}

// setNow swaps the clock, for tests.
func (v *Vault) setNow(f func() time.Time) { v.clockMu.Lock(); v.clock = f; v.clockMu.Unlock() }

// OnSSOChange registers fn, called (never with a vault lock held) when the SSO becomes unreachable or reachable again.
func (v *Vault) OnSSOChange(fn func(down bool)) { v.discMu.Lock(); v.onSSO = fn; v.discMu.Unlock() }

// SSODown reports whether the last discovery failed.
func (v *Vault) SSODown() bool { v.discMu.Lock(); defer v.discMu.Unlock(); return v.ssoDown }

// ensureSSO discovers the SSO endpoints on first use. A failure answers sso_unavailable and is not retried for
// DiscoveryRetry, so a vault call never waits on a dead network twice in a row. A failure because the caller's ctx
// ended (a cancel, its deadline) says nothing about the SSO: it answers ctx's error and is not recorded.
func (v *Vault) ensureSSO(ctx context.Context) error {
	v.discMu.Lock()
	if v.sso.Discovered() {
		v.discMu.Unlock()
		return nil
	}
	if !v.discFailed.IsZero() && v.now().Sub(v.discFailed) < DiscoveryRetry {
		v.discMu.Unlock()
		return apperr.New(apperr.SSOUnavailable, "the EVE SSO is not reachable; try again in a minute")
	}
	url := v.cfg.MetadataURL
	if url == "" {
		url = MetadataURL
	}
	err := v.sso.Discover(ctx, url)
	if err != nil && ctx.Err() != nil {
		v.discMu.Unlock()
		return ctx.Err()
	}
	changed, fn := false, v.onSSO
	if err != nil {
		v.discFailed = v.now()
		changed, v.ssoDown = !v.ssoDown, true
	} else {
		v.discFailed = time.Time{}
		changed, v.ssoDown = v.ssoDown, false
	}
	down := v.ssoDown
	v.discMu.Unlock()
	if changed && fn != nil {
		fn(down)
	}
	if err != nil {
		return apperr.New(apperr.SSOUnavailable, "the EVE SSO is not reachable: %v", err)
	}
	return nil
}

func randomToken() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

// BeginAdd starts one round: it opens the callback listener when none is open, and the round ends RoundTimeout from
// now. prompt is "" or "login". expect, when not 0, is the character the round is for (see HandleRedirect).
func (v *Vault) BeginAdd(scopes []string, prompt string, expect int64) (Round, error) {
	if err := v.ensureSSO(context.Background()); err != nil {
		return Round{}, err
	}
	if len(scopes) == 0 {
		scopes = v.cfg.DefaultScopes
	}
	verifier, err := NewVerifier()
	if err != nil {
		return Round{}, err
	}
	a := &attempt{id: randomToken(), state: randomToken(), verifier: verifier, expect: expect, done: make(chan AddResult, 1)}
	v.mu.Lock()
	if v.server == nil && v.cfg.LoopbackPort > 0 {
		srv, err := ListenCallback(v.cfg.LoopbackPort, v)
		if err != nil {
			v.mu.Unlock()
			return Round{}, err
		}
		v.server = srv
	}
	a.deadline = v.now().Add(RoundTimeout)
	v.pending[a.state], v.byID[a.id] = a, a
	startSweeper := !v.sweeping
	v.sweeping = true
	v.mu.Unlock()
	if startSweeper {
		go v.sweepLoop()
	}
	return Round{ID: a.id, Deadline: a.deadline,
		AuthorizeURL: v.sso.AuthorizeURL(v.cfg.LoopbackRedirect, a.state, Challenge(verifier), scopes, prompt)}, nil
}

// end finishes a round with r, closes the callback listener when no round is pending any more, and reports whether
// this call was the one that ended it. A round whose redirect is being processed (claimed) is ended by that redirect
// alone, unless force is set.
func (v *Vault) end(a *attempt, r AddResult, force bool) bool {
	v.mu.Lock()
	if a.ended || (a.claimed && !force) {
		v.mu.Unlock()
		return false
	}
	a.ended = true
	delete(v.pending, a.state)
	var srv *Listener
	if len(v.pending) == 0 {
		srv, v.server = v.server, nil
		if srv != nil {
			srv.stop() // under the lock: a BeginAdd that follows binds the port again, never a false port_busy
		}
	}
	v.mu.Unlock()
	r.AttemptID = a.id
	a.done <- r // buffered, and a round ends once
	if srv != nil {
		srv.drain()
	}
	return true
}

// Cancel is the Skip button: the round ends with code "skipped" and a waiting Wait returns it. An unknown or ended
// round is not an error.
func (v *Vault) Cancel(attemptID string) {
	v.mu.Lock()
	a := v.byID[attemptID]
	v.mu.Unlock()
	if a != nil {
		v.end(a, AddResult{Code: apperr.Skipped}, false)
	}
}

// Wait blocks until the round finishes (its result), reaches its deadline (code "timeout") or ctx ends. The result
// code is one of access_denied, sso_error, timeout, skipped, wrong_character, keychain_unavailable, or empty on success.
// An unknown attempt id is an error (bad_params), not a result.
func (v *Vault) Wait(ctx context.Context, attemptID string) (AddResult, error) {
	v.mu.Lock()
	a := v.byID[attemptID]
	v.mu.Unlock()
	if a == nil {
		return AddResult{}, apperr.New(apperr.BadParams, "unknown attempt")
	}
	defer v.forget(a)
	var expired <-chan time.Time
	if left := a.deadline.Sub(v.now()); left > 0 {
		expired = v.after(left)
	} else if v.end(a, AddResult{Code: apperr.Timeout}, false) {
		return <-a.done, nil
	}
	for {
		select {
		case r := <-a.done:
			return r, nil
		case <-expired:
			if v.end(a, AddResult{Code: apperr.Timeout}, false) {
				return <-a.done, nil
			}
			expired = nil // a redirect is being processed: its result comes next
		case <-ctx.Done():
			if v.end(a, AddResult{Code: apperr.Timeout}, true) {
				return <-a.done, nil
			}
			return AddResult{AttemptID: a.id, Code: apperr.Timeout}, nil
		}
	}
}

func (v *Vault) forget(a *attempt) {
	v.mu.Lock()
	defer v.mu.Unlock()
	delete(v.byID, a.id)
}

// sweepLoop runs while rounds exist: a round nobody waits for still ends at its deadline, and its entry goes away
// sweepGrace later. A closed timer channel ends it too (time.After's never is: a test closes its own when it ends).
func (v *Vault) sweepLoop() {
	for {
		if _, ok := <-v.after(sweepInterval); !ok {
			v.mu.Lock()
			v.sweeping = false
			v.mu.Unlock()
			return
		}
		v.sweep()
		v.mu.Lock()
		if len(v.byID) == 0 {
			v.sweeping = false
			v.mu.Unlock()
			return
		}
		v.mu.Unlock()
	}
}

func (v *Vault) sweep() {
	now := v.now()
	v.mu.Lock()
	var expired []*attempt
	for _, a := range v.pending {
		if !a.claimed && !now.Before(a.deadline) {
			expired = append(expired, a)
		}
	}
	v.mu.Unlock()
	for _, a := range expired {
		v.end(a, AddResult{Code: apperr.Timeout}, false)
	}
	v.mu.Lock()
	for id, a := range v.byID {
		if a.ended && !now.Before(a.deadline.Add(sweepGrace)) {
			delete(v.byID, id)
		}
	}
	v.mu.Unlock()
}

// claim takes the round named by state for one redirect. It answers nil for an unknown, ended, already claimed or
// expired round.
func (v *Vault) claim(state string) *attempt {
	v.mu.Lock()
	a := v.pending[state]
	if a == nil || a.claimed {
		v.mu.Unlock()
		return nil
	}
	if !v.now().Before(a.deadline) {
		v.mu.Unlock()
		v.end(a, AddResult{Code: apperr.Timeout}, false)
		return nil
	}
	a.claimed = true
	v.mu.Unlock()
	return a
}

// HandleRedirect completes the round named by the redirect's state (see handleRedirect) and returns the browser tab's
// message as plain text. ServeHTTP sends the same result as the callback page.
func (v *Vault) HandleRedirect(ctx context.Context, u *url.URL) string {
	return v.handleRedirect(ctx, u).text()
}

// handleRedirect completes the round named by the redirect's state and returns what the browser tab shows.
// The round's result is stored under the character's lock, so a sign-in never interleaves with a refresh. Once the code
// is exchanged it is spent, so from there on the sign-in does not depend on ctx (the request: the tab may go away):
// Verify runs on a ctx of its own, bounded by what is left of the round but never by less than verifyFloor (a round that
// ran out during the exchange still verifies), and a free lock is taken at once whatever is left. The wait for a lock a
// refresh holds lasts until the round ends, but at least lockWaitFloor: a lock that stays held past both ends the round
// with timeout and stores nothing. When the
// round expects a character and the SSO returns another, the other character's new token is stored only if it is
// already in the vault; it is never added, and the round ends with code "wrong_character". A character already in the
// vault keeps every scope it has (the superset rule): a sign-in that gives fewer scopes changes nothing and ends as a
// duplicate. A round that expects the character it gets is a re-authorization: it ends without Duplicate.
func (v *Vault) handleRedirect(ctx context.Context, u *url.URL) callbackResult {
	q := u.Query()
	a := v.claim(q.Get("state"))
	if a == nil {
		return callbackResult{kind: cbInactive}
	}
	finish := func(r AddResult) { v.end(a, r, true) }
	// Whatever happens below (a panic included), the round ends: a claimed round nothing ends would block Wait and hold the listener.
	defer finish(AddResult{Code: apperr.SSOError, Message: "sign-in failed"})
	if e := q.Get("error"); e == "access_denied" {
		finish(AddResult{Code: apperr.AccessDenied})
		return callbackResult{kind: cbCancelled}
	} else if e != "" {
		finish(AddResult{Code: apperr.SSOError, Message: "the SSO returned error " + e})
		return callbackResult{kind: cbFailed, code: e}
	}
	// fail ends the round with a code from the closed set; the message never carries a token, code, verifier or name.
	fail := func(code, msg string) callbackResult {
		finish(AddResult{Code: code, Message: msg})
		return callbackResult{kind: cbFailed, code: code}
	}
	tr, err := v.sso.Exchange(ctx, q.Get("code"), a.verifier)
	if err != nil {
		return fail(apperr.SSOError, "token exchange failed")
	}
	vctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), max(a.deadline.Sub(v.now()), verifyFloor))
	defer cancel()
	claims, err := v.sso.Verify(vctx, tr.AccessToken)
	if err != nil {
		return fail(apperr.SSOError, "token verification failed")
	}
	id, err := claims.CharacterID()
	if err != nil {
		return fail(apperr.SSOError, "token verification failed")
	}
	unlock, free := v.tryLockCharacter(id)
	if !free { // a refresh holds it: wait until the round ends, but at least lockWaitFloor
		lctx, lcancel := context.WithTimeout(context.WithoutCancel(ctx), max(a.deadline.Sub(v.now()), lockWaitFloor))
		defer lcancel()
		if unlock, err = v.lockCharacter(lctx, id); err != nil {
			return fail(apperr.Timeout, "the round ended before the sign-in could be stored")
		}
	}
	defer unlock()
	dup := v.store.Has(id)
	now := v.now()
	wrong := a.expect != 0 && id != a.expect
	if wrong && !dup {
		finish(AddResult{Code: apperr.WrongCharacter})
		return callbackResult{kind: cbWrongCharacter}
	}
	// A character already in the vault is never narrowed (a re-authorization keeps every scope): the new token and
	// scopes replace the old ones only when they include every stored scope.
	if old, ok := v.store.Get(id); ok && !old.NeedsReauth && !includesAll(claims.Scopes, old.Scopes) {
		if wrong {
			finish(AddResult{Code: apperr.WrongCharacter})
			return callbackResult{kind: cbWrongCharacter}
		}
		finish(AddResult{Duplicate: true, Character: stripOwner(old)})
		return callbackResult{kind: cbUnchanged, name: claims.Name}
	}
	c := Character{ID: id, Name: claims.Name, OwnerHash: claims.Owner, Scopes: claims.Scopes, AddedAt: now, RefreshedAt: now}
	if err := v.store.Put(c, tr.RefreshToken); err != nil {
		if apperr.CodeOf(err) == apperr.KeychainUnavailable {
			return fail(apperr.KeychainUnavailable, "the OS keychain did not take the token")
		}
		return fail(apperr.SSOError, "storing the character failed")
	}
	v.remember(id, tr.AccessToken, claims)
	if wrong { // a character already in the vault: its token is current, but the round is not for it
		finish(AddResult{Code: apperr.WrongCharacter})
		return callbackResult{kind: cbWrongCharacter}
	}
	stored, _ := v.store.Get(id)
	stored.OwnerHash = ""
	reauth := a.expect != 0 && id == a.expect
	finish(AddResult{Character: &stored, Duplicate: dup && !reauth})
	if reauth && dup {
		return callbackResult{kind: cbReauthorized, name: claims.Name}
	}
	if dup {
		return callbackResult{kind: cbDuplicate, name: claims.Name}
	}
	return callbackResult{kind: cbAdded, name: claims.Name}
}

func includesAll(have, want []string) bool {
	for _, w := range want {
		if !slices.Contains(have, w) {
			return false
		}
	}
	return true
}

func stripOwner(c Character) *Character { c.OwnerHash = ""; return &c }

func (v *Vault) remember(id int64, token string, c Claims) {
	exp := v.now().Add(time.Minute)
	if c.ExpiresAt != nil {
		exp = c.ExpiresAt.Time
	}
	v.mu.Lock()
	v.cache[id] = access{token: token, scopes: c.Scopes, exp: exp}
	v.mu.Unlock()
}

// OnChange registers fn, called after a character was added or removed.
func (v *Vault) OnChange(fn func()) { v.store.OnChange(fn) }

// List returns the vault's characters.
func (v *Vault) List() []Character { return v.store.List() }

// APISecret returns the AI provider or data API key stored under ns ("ai", "producta") and id; ok is false when there is none.
func (v *Vault) APISecret(ns, id string) (value string, ok bool, err error) {
	return v.store.APISecret(ns, id)
}

// SetAPISecret stores an API key in the keychain; the index lists its name only.
func (v *Vault) SetAPISecret(ns, id, value string) error { return v.store.SetAPISecret(ns, id, value) }

// DeleteAPISecret deletes an API key; one that is not there counts as deleted.
func (v *Vault) DeleteAPISecret(ns, id string) error { return v.store.DeleteAPISecret(ns, id) }

// Has reports whether a character is in the vault.
func (v *Vault) Has(id int64) bool { return v.store.Has(id) }

// AccessToken returns a valid access token and its scopes, refreshing (and storing a rotated refresh token) when
// the cached one expires within a minute. A caller whose ctx ends while it waits for the character's lock or during the
// refresh gets ctx's error at once; see refresh for what goes on behind it.
func (v *Vault) AccessToken(ctx context.Context, id int64) (string, []string, error) {
	if tok, scopes, ok := v.cached(id); ok {
		return tok, scopes, nil
	}
	unlock, err := v.lockCharacter(ctx, id)
	if err != nil {
		return "", nil, err
	}
	if tok, scopes, ok := v.cached(id); ok { // another caller refreshed while we waited
		unlock()
		return tok, scopes, nil
	}
	c, tok, err := v.refresh(ctx, id, nil, unlock, true)
	if err != nil {
		return "", nil, err
	}
	return tok, c.Scopes, nil
}

func (v *Vault) cached(id int64) (string, []string, bool) {
	v.mu.Lock()
	defer v.mu.Unlock()
	a, ok := v.cache[id]
	if ok && a.exp.After(v.now().Add(time.Minute)) {
		return a.token, a.scopes, true
	}
	return "", nil, false
}

// lockCharacter takes id's lock: a refresh, a sign-in and a removal of one character run one at a time, so a rotated
// refresh token is never sent twice. It waits until the lock is free or ctx ends; then it answers ctx's error and holds
// nothing (a call that gives up at its deadline frees what it holds, its plugin's esi.get slot included). It returns
// the unlock function; a second call of it does nothing.
func (v *Vault) lockCharacter(ctx context.Context, id int64) (func(), error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	l := v.lockOf(id)
	select {
	case l <- struct{}{}:
		return unlockOnce(l), nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// tryLockCharacter takes the character's lock only when it is free at once; ok is false when another caller holds it.
func (v *Vault) tryLockCharacter(id int64) (unlock func(), ok bool) {
	l := v.lockOf(id)
	select {
	case l <- struct{}{}:
		return unlockOnce(l), true
	default:
		return nil, false
	}
}

func (v *Vault) lockOf(id int64) chan struct{} {
	v.mu.Lock()
	defer v.mu.Unlock()
	l, ok := v.locks[id]
	if !ok {
		l = make(chan struct{}, 1)
		v.locks[id] = l
	}
	return l
}

// unlockOnce releases l once, however often it is called: a stale second call never frees a hold another caller has taken since.
func unlockOnce(l chan struct{}) func() {
	var once sync.Once
	return func() { once.Do(func() { <-l }) }
}

// RefreshWithScopes asks the SSO for a narrowed token. The narrowed token is not cached.
func (v *Vault) RefreshWithScopes(ctx context.Context, id int64, scopes []string) (Claims, error) {
	unlock, err := v.lockCharacter(ctx, id)
	if err != nil {
		return Claims{}, err
	}
	c, _, err := v.refresh(ctx, id, scopes, unlock, false)
	return c, err
}

// rotationStarted and rotationEnded count the rotations refresh runs behind its caller (Drain waits for them).
func (v *Vault) rotationStarted() {
	v.rotMu.Lock()
	if v.rotN == 0 {
		v.rotIdle = make(chan struct{})
	}
	v.rotN++
	v.rotMu.Unlock()
}

func (v *Vault) rotationEnded() {
	v.rotMu.Lock()
	if v.rotN--; v.rotN == 0 {
		close(v.rotIdle)
	}
	v.rotMu.Unlock()
}

// Drain waits until no token rotation runs, at most timeout, and reports whether none does. cynod calls it before it
// exits: a rotation whose caller has left (a $/cancel, the call deadline, the shutdown) has had the old refresh token
// spent by the SSO, and only the store's Put keeps the new one. A rotation that starts while Drain waits is waited for
// too.
func (v *Vault) Drain(timeout time.Duration) bool {
	t := time.NewTimer(timeout)
	defer t.Stop()
	for {
		v.rotMu.Lock()
		n, idle := v.rotN, v.rotIdle
		v.rotMu.Unlock()
		if n == 0 {
			return true
		}
		select {
		case <-idle:
		case <-t.C:
			return false
		}
	}
}

// refresh runs one refresh of id. The caller holds id's lock; refresh releases it (unlock) when the refresh is over.
// The steps before the token request honour ctx. The token request is where the SSO rotates the refresh token (the
// one sent is spent once it answers), so from there on the rotation runs to its end on context.WithoutCancel(ctx),
// each HTTP step bounded by the SSO client's own timeout: Verify, then the store keeps the new refresh token, also when
// Verify fails, then (cache) the access token goes to the cache, and only then is the lock released, so a second
// refresh waits for the token it must send. A caller whose ctx ends meanwhile gets ctx's error at once; the rotation
// finishes behind it.
func (v *Vault) refresh(ctx context.Context, id int64, scopes []string, unlock func(), cache bool) (Claims, string, error) {
	handedOver := false
	defer func() { // every way out before the rotation starts releases the lock here, a panic included
		if !handedOver {
			unlock()
		}
	}()
	ch, rt, err := v.refreshable(ctx, id)
	if err == nil {
		err = ctx.Err() // nothing is spent yet: a caller that left needs no rotation
	}
	if err != nil {
		return Claims{}, "", err
	}
	type result struct {
		c   Claims
		tok string
		err error
	}
	done := make(chan result, 1)
	handedOver = true // the rotation releases the lock when it ends
	v.rotationStarted()
	go func() {
		defer v.rotationEnded() // last: the lock is free and the new refresh token stored (or failed) by then
		defer unlock()
		defer func() { // this goroutine is outside the RPC server's recover: a panic must not end cynod
			if p := recover(); p != nil {
				done <- result{err: apperr.New(apperr.Internal, "refresh panic: %v", p)}
			}
		}()
		c, tok, err := v.rotate(context.WithoutCancel(ctx), ch, rt, scopes)
		if err == nil && cache {
			v.remember(id, tok, c)
		}
		done <- result{c, tok, err}
	}()
	select {
	case r := <-done:
		return r.c, r.tok, r.err
	case <-ctx.Done():
		select {
		case r := <-done: // it ended in the same instant: the answer wins
			return r.c, r.tok, r.err
		default:
			return Claims{}, "", ctx.Err()
		}
	}
}

// refreshable returns id's entry and refresh token, or why it cannot be refreshed.
func (v *Vault) refreshable(ctx context.Context, id int64) (Character, string, error) {
	if err := v.ensureSSO(ctx); err != nil {
		return Character{}, "", err
	}
	ch, ok := v.store.Get(id)
	if !ok {
		return Character{}, "", apperr.New(apperr.UnknownCharacter, "character %d is not in the vault", id)
	}
	if ch.NeedsReauth { // the SSO already refused this token: no call until a sign-in (a Put) clears the mark
		return Character{}, "", apperr.New(apperr.InvalidGrant, "re-authorization needed")
	}
	rt, err := v.store.RefreshToken(id)
	if err != nil {
		if apperr.CodeOf(err) == apperr.InvalidGrant {
			v.store.MarkReauth(id)
		}
		return Character{}, "", err
	}
	return ch, rt, nil
}

// rotate sends refresh token rt for ch and stores the refresh token the SSO answers with. ctx is never cancelled
// (see refresh).
func (v *Vault) rotate(ctx context.Context, ch Character, rt string, scopes []string) (Claims, string, error) {
	tr, err := v.sso.Refresh(ctx, rt, scopes)
	if err != nil {
		if apperr.CodeOf(err) == apperr.InvalidGrant {
			v.store.MarkReauth(ch.ID)
		}
		return Claims{}, "", err
	}
	next := rt
	if tr.RefreshToken != "" {
		next = tr.RefreshToken
	}
	c, err := v.sso.Verify(ctx, tr.AccessToken)
	if err != nil {
		if next != rt { // the SSO has spent rt: keep the token it issued instead, or no later refresh can work
			if perr := v.store.Put(ch, next); perr != nil {
				return Claims{}, "", perr
			}
		}
		return Claims{}, "", err
	}
	ch.RefreshedAt = v.now()
	if len(scopes) == 0 {
		ch.Scopes = c.Scopes
	}
	if err := v.store.Put(ch, next); err != nil {
		return Claims{}, "", err
	}
	return c, tr.AccessToken, nil
}

// Remove deletes the character and its keychain entry. It waits for a refresh in flight (its rotation included, also
// when that refresh's caller has left), or it would bring the character back; a ctx that ends first answers ctx's error
// and removes nothing.
func (v *Vault) Remove(ctx context.Context, id int64) error {
	unlock, err := v.lockCharacter(ctx, id)
	if err != nil {
		return err
	}
	defer unlock()
	v.mu.Lock()
	delete(v.cache, id)
	v.mu.Unlock()
	return v.store.Remove(id)
}
