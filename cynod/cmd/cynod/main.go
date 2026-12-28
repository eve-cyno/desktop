// Command cynod is the desktop sidecar: `cynod serve` speaks the stdio RPC; the other subcommands are CLI tools
// for development and support.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/eve-cyno/desktop/cynod/internal/broker"
	"github.com/eve-cyno/desktop/cynod/internal/config"
	"github.com/eve-cyno/desktop/cynod/internal/instlock"
	"github.com/eve-cyno/desktop/cynod/internal/rpc"
	"github.com/eve-cyno/desktop/cynod/internal/testhooks"
	"github.com/eve-cyno/desktop/cynod/internal/vault"
	"github.com/eve-cyno/desktop/cynod/internal/x11"
)

type appConfig struct {
	ClientID, DataDir, LogsDir, KeychainService, AppID string
	HostVersion                                        string // desktop-<version> in the ESI User-Agent; "dev" without CYNOD_HOST_VERSION
	Port                                               int
	Scopes                                             []string
	ESICacheBytes                                      int64 // the persistent ESI cache cap; 0: esicache.DefaultTotalBytes
}

func loadConfig() appConfig {
	set := config.FromEnv(os.Getenv)
	dataDir := set.DataDir
	if dataDir == "" {
		cfgDir, _ := os.UserConfigDir()
		dataDir = config.DefaultDataDir(cfgDir)
	}
	return appConfig{
		ClientID:        set.ClientID,
		DataDir:         dataDir,
		LogsDir:         set.LogsDir,
		KeychainService: set.KeychainService,
		AppID:           set.AppID,
		HostVersion:     set.HostVersion,
		Port:            set.CallbackPort,
		Scopes:          config.Scopes(),
		ESICacheBytes:   set.ESICacheBytes,
	}
}

// ssoUserAgent identifies the sidecar to the SSO with the host version.
func ssoUserAgent(cfg appConfig) string {
	return "EVE-Cyno-Desktop/" + cfg.HostVersion + " (eve:Bythlak; +https://discord.gg/XZzkH38dt9)"
}

// newVault probes the keychain and builds the vault on a keychain with keychainTimeout. It does not
// touch the network: the SSO is discovered on first use.
func newVault(cfg appConfig, kc vault.Secrets, metadataURL string, probeTimeout, keychainTimeout time.Duration) (*vault.Vault, error) {
	sso := &vault.SSO{ClientID: cfg.ClientID, HTTP: &http.Client{Timeout: 20 * time.Second}, UserAgent: ssoUserAgent(cfg)}
	probe := kc
	if probeTimeout > 0 { // 0: the caller owns the wait (the serve gate keeps one probe in flight)
		probe = vault.TimedSecrets{Inner: kc, Timeout: probeTimeout}
	}
	store, err := vault.OpenStore(cfg.DataDir, probe)
	if err != nil {
		return nil, err
	}
	store.SetSecrets(vault.TimedSecrets{Inner: kc, Timeout: keychainTimeout})
	return vault.New(vault.Config{ClientID: cfg.ClientID, LoopbackPort: cfg.Port, MetadataURL: metadataURL,
		LoopbackRedirect: fmt.Sprintf("http://localhost:%d/callback", cfg.Port),
		DefaultScopes:    cfg.Scopes}, sso, store), nil
}

// openVault is the command-line path: the real keychain, the default timeouts.
func openVault(cfg appConfig) (*vault.Vault, error) {
	return newVault(cfg, vault.KeyringSecrets{Service: cfg.KeychainService}, "", vault.ProbeTimeout, vault.KeychainTimeout)
}

// signalContext is cancelled by the first SIGTERM or SIGINT (the graceful stop). A second one, while the shutdown is stuck, calls exit(0):
// the host's quit must not read as a crash, and the default action (death by signal) would. The returned stop releases the handlers.
func signalContext(exit func(int)) (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithCancel(context.Background())
	ch := make(chan os.Signal, 2)
	signal.Notify(ch, os.Interrupt, syscall.SIGTERM)
	quit := make(chan struct{})
	go func() {
		select {
		case <-ch:
		case <-quit:
			return
		}
		cancel()
		select {
		case <-ch:
			exit(0)
		case <-quit:
		}
	}()
	var once sync.Once
	return ctx, func() { once.Do(func() { signal.Stop(ch); close(quit); cancel() }) }
}

// signalExitCode is what a second signal does to a stuck shutdown: serve and engine are the host's children, so its
// quit ends them with 0; the CLI keeps the shell's 130.
func signalExitCode(cmd string) int {
	if cmd == "serve" || cmd == "engine" {
		return 0
	}
	return 130
}

func main() {
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, nil))) // stdout belongs to the RPC in serve mode
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: cynod serve | engine [--mem-cap-mb=N] | sso add|list|refresh|remove | vault purge [--service <name>] | logs chars|tail|events | windows list|focus")
		os.Exit(2)
	}
	ctx, stop := signalContext(func(int) { os.Exit(signalExitCode(os.Args[1])) })
	defer stop()
	cfg := loadConfig()
	var err error
	switch os.Args[1] {
	case "serve":
		err = serve(ctx, cfg)
		if errors.Is(err, instlock.ErrHeld) {
			fmt.Fprintln(os.Stderr, lockedLine)
			os.Exit(serveExitCode(err))
		}
	case "engine": // the fit engine: stdout is its protocol channel, the exit code is its own
		os.Exit(engineCmd(ctx, os.Args[2:], os.Stdin, os.Stdout, os.Stderr))
	case "sso":
		err = ssoCmd(ctx, cfg, os.Args[2:])
	case "vault":
		err = vaultCmd(cfg, os.Args[2:], os.Stdout, cliSecrets(cfg)) // the uninstaller's purge
	default:
		err = extraCmd(ctx, cfg, os.Args[1], os.Args[2:]) // logs, windows
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

// serveDeps are the seams of serve; the zero value is production.
type serveDeps struct {
	secrets         vault.Secrets // nil: the OS keychain
	metadataURL     string        // "": the EVE SSO
	probeTimeout    time.Duration // 0: vault.ProbeTimeout
	keychainTimeout time.Duration // 0: vault.KeychainTimeout
	retry           time.Duration // 0: vault.KeychainRetry; between keychain probes
	newBroker       func(broker.TokenSource, ...broker.Option) (*broker.Broker, error)
	in              io.Reader     // nil: os.Stdin
	out             io.Writer     // nil: os.Stdout
	lockWait        time.Duration // 0: instanceLockWait; how long to wait for another cynod to release the data directory
}

// instanceLockWait is how long serve waits for a previous cynod on the same data directory to let go (a restart races
// the old process's shutdown, which can take rotationDrain). It stays far below the host's crash-loop reset (60 s).
const instanceLockWait = 6 * time.Second

// exitLocked is the exit code of `cynod serve` when another cynod holds the data directory (EX_TEMPFAIL). The host
// reads it (host/src/cynod.ts CYNOD_EXIT_LOCKED) and does not restart.
const exitLocked = 75

// lockedLine is the one stderr line on exit 75: no path (it would carry the OS user name).
const lockedLine = "CYNOD_LOCKED another cynod is using this data directory"

// serveExitCode maps the result of serve to the process exit code.
func serveExitCode(err error) int {
	switch {
	case err == nil:
		return 0
	case errors.Is(err, instlock.ErrHeld):
		return exitLocked
	}
	return 1
}

func serve(ctx context.Context, cfg appConfig) error {
	return serveWith(ctx, cfg, testDeps(cfg, testhooks.FromEnv(os.Getenv)))
}

// serveWith runs the stdio RPC.
// Every method is registered before the keychain is probed, and the probe runs in the background: a missing, locked or
// slow keychain or SSO takes the vault down and nothing else (windows, hotkeys, logs, public ESI routes).
func serveWith(ctx context.Context, cfg appConfig, d serveDeps) error {
	x11.EnableDPIAwareness() // before any window call: Windows rectangles are physical pixels
	if d.secrets == nil {
		d.secrets = vault.KeyringSecrets{Service: cfg.KeychainService}
	}
	if d.out == nil {
		d.out = os.Stdout
	}
	if d.in == nil {
		d.in = os.Stdin
	}
	if d.probeTimeout == 0 {
		d.probeTimeout = vault.ProbeTimeout
	}
	if d.keychainTimeout == 0 {
		d.keychainTimeout = vault.KeychainTimeout
	}
	if d.retry == 0 {
		d.retry = vault.KeychainRetry
	}
	if d.lockWait == 0 {
		d.lockWait = instanceLockWait
	}
	// One cynod per profile: the ESI disk cache and the vault files assume a single writer. The lock lives until serve
	// returns (the OS drops it earlier if the process dies); it is released last, after closeCache and g.drain.
	lk, err := instlock.Acquire(ctx, cfg.DataDir, d.lockWait, 100*time.Millisecond)
	switch {
	case err == nil:
		defer lk.Release()
	case errors.Is(err, instlock.ErrHeld):
		return fmt.Errorf("instance lock: %w", err)
	case ctx.Err() != nil:
		return nil // stopped while waiting
	default:
		slog.Warn("instance lock unavailable", "cause", pathFreeCause(err))
	}
	srv := rpc.NewServer(d.out)
	g := newVaultGate(srv.Emit, cfg.DataDir)
	registerVault(srv, g)
	// logs, windows, hotkey and esi methods; the cache directory is released when serve returns, whatever ended it (ctx or stdin EOF)
	closeCache := registerExtras(ctx, srv, cfg, g, d.newBroker)
	defer closeCache()
	go g.run(ctx, func() (*vault.Vault, error) {
		return newVault(cfg, d.secrets, d.metadataURL, 0, d.keychainTimeout)
	}, d.probeTimeout, d.retry)
	err = srv.Serve(ctx, d.in)
	g.drain(rotationDrain)
	return err
}

// rotationDrain bounds how long cynod waits at exit for token rotations whose callers have left (vault.Drain). The host
// stops cynod with SIGTERM on Linux (signalContext cancels serve's ctx) and by closing its stdin on Windows (Serve
// returns on EOF; there kill() is TerminateProcess, so no signal arrives): either way serve returns after at most
// rpc.HandlerGrace (1.5 s), then drains. The total stays under the 5 s the host waits for the exit, after which it kills
// the sidecar (Windows) or skips an update's install.
const rotationDrain = 3 * time.Second

func registerVault(srv *rpc.Server, g *vaultGate) {
	srv.Handle("vault.retry", func(context.Context, json.RawMessage) (any, error) { g.retry(); return true, nil })
	srv.Handle("vault.setAside", func(context.Context, json.RawMessage) (any, error) { return true, g.setAside(time.Now()) })
	srv.Handle("vault.state", func(context.Context, json.RawMessage) (any, error) { return g.state(), nil })
	srv.Handle("vault.list", func(context.Context, json.RawMessage) (any, error) {
		v, err := g.vault()
		if err != nil {
			return nil, err // nothing is known until the keychain answers: an empty list would read as "no characters"
		}
		return v.List(), nil
	})
	srv.Handle("vault.beginAdd", func(_ context.Context, raw json.RawMessage) (any, error) {
		v, err := g.vault()
		if err != nil {
			return nil, err
		}
		p, err := rpc.Params[struct {
			Scopes []string `json:"scopes"`
			Prompt string   `json:"prompt"`
			Expect int64    `json:"expect"`
		}](raw)
		if err != nil {
			return nil, err
		}
		r, err := v.BeginAdd(p.Scopes, p.Prompt, p.Expect)
		if err != nil {
			return nil, err
		}
		return map[string]any{"attemptId": r.ID, "authorizeUrl": r.AuthorizeURL, "deadline": r.Deadline.UnixMilli()}, nil
	})
	srv.Handle("vault.wait", func(ctx context.Context, raw json.RawMessage) (any, error) {
		v, err := g.vault()
		if err != nil {
			return nil, err
		}
		p, err := rpc.Params[struct {
			AttemptID string `json:"attemptId"`
		}](raw)
		if err != nil {
			return nil, err
		}
		return v.Wait(ctx, p.AttemptID)
	})
	srv.Handle("vault.cancel", func(_ context.Context, raw json.RawMessage) (any, error) {
		v, err := g.vault()
		if err != nil {
			return nil, err
		}
		p, err := rpc.Params[struct {
			AttemptID string `json:"attemptId"`
		}](raw)
		if err != nil {
			return nil, err
		}
		v.Cancel(p.AttemptID)
		return true, nil
	})
	srv.Handle("vault.refresh", func(ctx context.Context, raw json.RawMessage) (any, error) {
		v, err := g.vault()
		if err != nil {
			return nil, err
		}
		p, err := rpc.Params[struct {
			CharacterID int64    `json:"characterId"`
			Scopes      []string `json:"scopes"`
		}](raw)
		if err != nil {
			return nil, err
		}
		c, err := v.RefreshWithScopes(ctx, p.CharacterID, p.Scopes)
		if err != nil {
			return nil, err
		}
		return map[string]any{"scopes": c.Scopes, "expiresAt": c.ExpiresAt.Time}, nil
	})
	// API keys (AI providers, the Product A data key): main only, behind the same gate as the characters.
	type secretName struct {
		NS string `json:"ns"`
		ID string `json:"id"`
	}
	srv.Handle("vault.secretGet", func(_ context.Context, raw json.RawMessage) (any, error) {
		v, err := g.vault()
		if err != nil {
			return nil, err
		}
		p, err := rpc.Params[secretName](raw)
		if err != nil {
			return nil, err
		}
		val, ok, err := v.APISecret(p.NS, p.ID)
		if err != nil {
			return nil, err
		}
		if !ok {
			return map[string]any{"value": nil}, nil
		}
		return map[string]any{"value": val}, nil
	})
	srv.Handle("vault.secretSet", func(_ context.Context, raw json.RawMessage) (any, error) {
		v, err := g.vault()
		if err != nil {
			return nil, err
		}
		p, err := rpc.Params[struct {
			secretName
			Value string `json:"value"`
		}](raw)
		if err != nil {
			return nil, err
		}
		if err := v.SetAPISecret(p.NS, p.ID, p.Value); err != nil {
			return nil, err
		}
		return true, nil
	})
	srv.Handle("vault.secretDelete", func(_ context.Context, raw json.RawMessage) (any, error) {
		v, err := g.vault()
		if err != nil {
			return nil, err
		}
		p, err := rpc.Params[secretName](raw)
		if err != nil {
			return nil, err
		}
		if err := v.DeleteAPISecret(p.NS, p.ID); err != nil {
			return nil, err
		}
		return true, nil
	})
	srv.Handle("vault.remove", func(ctx context.Context, raw json.RawMessage) (any, error) {
		v, err := g.vault()
		if err != nil {
			return nil, err
		}
		p, err := rpc.Params[struct {
			CharacterID int64 `json:"characterId"`
		}](raw)
		if err != nil {
			return nil, err
		}
		err = v.Remove(ctx, p.CharacterID)
		if !v.Has(p.CharacterID) { // removed (an index that could not be written still drops it from memory), or never there
			g.removed(p.CharacterID) // its cached ESI answers go too, memory and disk; a Remove that failed keeps both
		}
		return true, err
	})
}
