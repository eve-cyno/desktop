package main

import (
	"context"
	"errors"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
	"github.com/eve-cyno/desktop/cynod/internal/vault"
)

// vaultState is the payload of the vault.state RPC and event.
type vaultState struct {
	Available bool   `json:"available"`
	Reason    string `json:"reason,omitempty"` // keychain_unavailable | vault_corrupt | sso_unavailable | probing
}

// vaultGate holds the vault once the keychain probe has succeeded. Until then every vault method answers
// keychain_unavailable (vault.list included: an empty list would say "no characters" about a set that is unknown),
// and nothing else in cynod waits for it. Invariant: v is set once per process and never cleared, so a gate that has
// opened stays open; a restart of cynod starts closed again, and calls in between fail with sidecar_down.
type vaultGate struct {
	onRemoved func(id int64) // set by registerESICache: forget the character's cached ESI answers
	mu        sync.Mutex
	v         *vault.Vault
	failed    bool   // a probe has failed (no probe is "probing" until the first one answers)
	reason    string // why the last probe failed: keychain_unavailable or vault_corrupt
	dataDir   string // where characters.json lives (setAside renames it)
	emit      func(name string, data any)

	retryCh  chan struct{}                        // vault.retry; capacity 1
	after    func(time.Duration) <-chan time.Time // the back-off timer (a test injects its own)
	retryMax time.Duration
}

func newVaultGate(emit func(string, any), dataDir string) *vaultGate {
	return &vaultGate{emit: emit, dataDir: dataDir, retryCh: make(chan struct{}, 1), after: time.After, retryMax: vault.KeychainRetryMax}
}

// retry asks for a probe now and resets the back-off. It never starts a second probe: the run loop owns the only one.
func (g *vaultGate) retry() {
	select {
	case g.retryCh <- struct{}{}:
	default:
	}
}

func (g *vaultGate) vault() (*vault.Vault, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.v == nil {
		return nil, apperr.New(apperr.KeychainUnavailable, "the OS keychain is not available")
	}
	return g.v, nil
}

func (g *vaultGate) state() vaultState {
	g.mu.Lock()
	v, failed, reason := g.v, g.failed, g.reason
	g.mu.Unlock()
	switch {
	case v == nil && failed && reason == apperr.VaultCorrupt:
		return vaultState{Reason: apperr.VaultCorrupt}
	case v == nil && failed:
		return vaultState{Reason: apperr.KeychainUnavailable}
	case v == nil:
		return vaultState{Reason: "probing"}
	case v.SSODown():
		return vaultState{Reason: apperr.SSOUnavailable}
	}
	return vaultState{Available: true}
}

func (g *vaultGate) publish() { g.emit("vault.state", g.state()) }

// AccessToken makes the gate the broker's token source: public routes never call it.
func (g *vaultGate) AccessToken(ctx context.Context, id int64) (string, []string, error) {
	v, err := g.vault()
	if err != nil {
		return "", nil, err
	}
	return v.AccessToken(ctx, id)
}

// drain waits, at most timeout, for the vault's token rotations to store their refresh tokens (vault.Drain); nothing to
// wait for while the vault is closed.
func (g *vaultGate) drain(timeout time.Duration) {
	v, err := g.vault()
	if err != nil {
		return
	}
	if !v.Drain(timeout) {
		slog.Warn("a token rotation was still running at exit", "code", apperr.Timeout)
	}
}

// Has reports whether a character is in the vault; false while the vault is unavailable.
func (g *vaultGate) Has(id int64) bool {
	v, err := g.vault()
	return err == nil && v.Has(id)
}

// run opens the vault, with exactly one probe in flight. A probe that has not answered after probeTimeout publishes
// keychain_unavailable but is waited on to the end (a locked wallet's unlock prompt may take minutes, and a second call
// would add a second prompt); the vault opens the moment it returns nil. A probe that returns an error is retried after
// retry, then 2*retry, doubling up to retryMax; vault.retry probes at once and resets the wait.
func (g *vaultGate) run(ctx context.Context, open func() (*vault.Vault, error), probeTimeout, retry time.Duration) {
	type result struct {
		v   *vault.Vault
		err error
	}
	wait := retry
	for {
		ch := make(chan result, 1)
		go func() { v, err := open(); ch <- result{v, err} }()
		var res result
		timer := time.NewTimer(probeTimeout)
	probe:
		for {
			select {
			case res = <-ch:
				break probe
			case <-ctx.Done():
				timer.Stop()
				return
			case <-g.retryCh: // a probe is already in flight: only the back-off resets
				wait = retry
			case <-timer.C:
				g.markFailed("")
			}
		}
		timer.Stop()
		if res.err == nil {
			v := res.v
			v.OnChange(func() { g.emit("vault.changed", map[string]any{}) }) // the host refreshes its character filter
			v.OnSSOChange(func(bool) { g.publish() })
			g.mu.Lock()
			g.v = v
			g.mu.Unlock()
			g.publish()
			g.emit("vault.changed", map[string]any{})
			return
		}
		slog.Warn("vault unavailable", "code", apperr.CodeOf(res.err), "cause", pathFreeCause(res.err))
		g.markFailed(apperr.CodeOf(res.err))
		select {
		case <-ctx.Done():
			return
		case <-g.retryCh:
			wait = retry
		case <-g.after(wait):
			wait = min(wait*2, g.retryMax)
		}
	}
}

// markFailed moves the state from probing to a failure and publishes it when it changed. code is the failed probe's
// error code; vault_corrupt is kept, anything else (or "": the probe is only slow) reads as keychain_unavailable.
func (g *vaultGate) markFailed(code string) {
	g.mu.Lock()
	old, was := g.reason, g.failed
	switch {
	case code == apperr.VaultCorrupt:
		g.reason = code
	case code == "" && was:
		// a slow probe never overrides what an earlier probe found
	default:
		g.reason = apperr.KeychainUnavailable
	}
	g.failed = true
	changed := !was || old != g.reason
	g.mu.Unlock()
	if changed {
		g.publish()
	}
}

// maxSetAsideSuffix bounds the numeric suffix search for a free file name.
const maxSetAsideSuffix = 100

// lstat is a seam for tests.
var lstat = os.Lstat

// pathFreeCause is the underlying error text of a failed file call without the path an os.PathError or os.LinkError carries.
func pathFreeCause(err error) string {
	var le *os.LinkError
	var pe *fs.PathError
	switch {
	case err == nil:
		return "too many set-aside files"
	case errors.As(err, &le):
		return le.Err.Error()
	case errors.As(err, &pe):
		return pe.Err.Error()
	}
	return "error"
}

// setAside renames an unreadable characters.json out of the way (never deletes it) and asks for a new probe, which
// then opens an empty vault. Only a vault_corrupt state allows it.
func (g *vaultGate) setAside(now time.Time) error {
	if g.state().Reason != apperr.VaultCorrupt {
		return apperr.New(apperr.BadParams, "the vault is not corrupt")
	}
	from := filepath.Join(g.dataDir, "characters.json")
	base := from + ".unreadable-" + now.UTC().Format("20060102T150405")
	to := base
	for n := 2; ; n++ { // a rename replaces an existing target: never pick a name that is taken
		_, err := lstat(to)
		if errors.Is(err, fs.ErrNotExist) {
			break
		}
		if err != nil || n > maxSetAsideSuffix {
			slog.Warn("vault set-aside failed", "code", apperr.Internal, "cause", pathFreeCause(err))
			return apperr.New(apperr.Internal, "could not set the vault index aside")
		}
		to = base + "-" + strconv.Itoa(n)
	}
	switch err := os.Rename(from, to); {
	case errors.Is(err, fs.ErrNotExist): // already set aside (a second click): nothing moved
	case err != nil:
		slog.Warn("vault set-aside failed", "code", apperr.Internal, "cause", pathFreeCause(err))
		return apperr.New(apperr.Internal, "could not set the vault index aside")
	default:
		slog.Info("vault index set aside", "file", filepath.Base(to))
	}
	// The old reason is stale now: show probing until the next probe answers, then probe at once.
	g.mu.Lock()
	g.failed, g.reason = false, ""
	g.mu.Unlock()
	g.publish()
	g.retry()
	return nil
}
