package main

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
	"github.com/eve-cyno/desktop/cynod/internal/instlock"
	"github.com/eve-cyno/desktop/cynod/internal/vault"
)

// syncBuffer is a bytes.Buffer safe for the writer goroutines of serve and the test reading it.
type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}
func (s *syncBuffer) String() string { s.mu.Lock(); defer s.mu.Unlock(); return s.b.String() }

// runSecond runs a second serveWith on dir with the given lock wait and returns its result channel.
func runSecond(ctx context.Context, t *testing.T, dir string, wait time.Duration, out io.Writer) (<-chan error, *io.PipeWriter) {
	t.Helper()
	inR, inW := io.Pipe()
	t.Cleanup(func() { inW.Close() })
	d := deps(vault.NewMemorySecrets())
	d.in, d.out, d.lockWait = inR, out, wait
	cfg := appConfig{ClientID: "test-client", DataDir: dir, LogsDir: t.TempDir(), KeychainService: "eve-cyno-desktop-test-run", AppID: "dev.test"}
	done := make(chan error, 1)
	go func() { done <- serveWith(ctx, cfg, d) }()
	return done, inW
}

// A second cynod on a profile dir must not open the ESI cache (its sweep deletes the first one's in-flight temp files).
func TestServe_SecondInstanceRefused(t *testing.T) {
	dir := t.TempDir()
	a := startServeIn(t, deps(vault.NewMemorySecrets()), dir)
	a.waitState("")
	inflight := filepath.Join(dir, "esi-cache", "v1", strings.Repeat("a", 64), ".tmp-inflight")
	require.NoError(t, os.MkdirAll(filepath.Dir(inflight), 0o700))
	require.NoError(t, os.WriteFile(inflight, []byte("x"), 0o600))

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	var out syncBuffer
	done, _ := runSecond(ctx, t, dir, 200*time.Millisecond, &out)
	select {
	case err := <-done:
		require.ErrorIs(t, err, instlock.ErrHeld)
	case <-time.After(2 * time.Second):
		t.Fatal("second instance did not return within 2 s")
	}
	_, err := os.Stat(inflight)
	require.NoError(t, err, "the second instance must not sweep the first one's temp file")
	require.Empty(t, out.String(), "the refused instance wrote nothing")
	require.Equal(t, true, a.state()["available"], "the first instance still answers")
}

func TestServe_SecondInstanceWaitsForFirstToExit(t *testing.T) {
	dir := t.TempDir()
	a := startServeIn(t, deps(vault.NewMemorySecrets()), dir)
	a.waitState("")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	var out syncBuffer
	done, inW := runSecond(ctx, t, dir, 3*time.Second, &out)
	time.AfterFunc(300*time.Millisecond, a.cancel)
	select {
	case err := <-done:
		t.Fatalf("B returned %v; it should be waiting", err)
	case <-time.After(250 * time.Millisecond):
	}
	require.Empty(t, out.String(), "B writes nothing while A holds the lock (before A's cancel)")
	deadline := time.Now().Add(5 * time.Second)
	for out.String() == "" && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	require.NotEmpty(t, out.String(), "B serves once A is gone (vault.state event)")
	select {
	case err := <-done:
		t.Fatalf("B returned %v; it should be serving", err)
	default:
	}
	inW.Close()
	select {
	case err := <-done:
		require.NoError(t, err)
	case <-time.After(5 * time.Second):
		t.Fatal("B did not stop on stdin EOF")
	}
}

// A data dir that cannot be created (a file in the way) means no lock; serve still runs the services that need none.
func TestServe_LockOpenFailureKeepsServing(t *testing.T) {
	blocker := filepath.Join(t.TempDir(), "blocker")
	require.NoError(t, os.WriteFile(blocker, []byte("a file"), 0o600))
	r := startServeIn(t, deps(vault.NewMemorySecrets()), filepath.Join(blocker, "cynod"))
	require.Equal(t, true, r.call("logs.subscribe", nil)["result"])
	require.NotEqual(t, apperr.NotPermitted, errCode(r.call("windows.snapshot", map[string]any{})))
}

func TestServeExitLocked(t *testing.T) {
	require.Equal(t, 75, serveExitCode(fmt.Errorf("instance lock: %w", instlock.ErrHeld)))
	require.Equal(t, 1, serveExitCode(io.EOF))
	require.Equal(t, 0, serveExitCode(nil))
	line := lockedLine
	require.Contains(t, line, "CYNOD_LOCKED")
	require.NotContains(t, line, string(filepath.Separator))
}

func TestSsoRefusedWhileLocked(t *testing.T) {
	dir := t.TempDir()
	l, err := instlock.TryAcquire(dir)
	require.NoError(t, err)
	defer l.Release()
	err = ssoCmd(context.Background(), appConfig{DataDir: dir, KeychainService: "eve-cyno-never-reached"}, []string{"list"})
	require.ErrorIs(t, err, instlock.ErrHeld)
	require.Contains(t, err.Error(), "quit it first")
}

func TestVaultPurgeIgnoresLock(t *testing.T) {
	dir := t.TempDir()
	l, err := instlock.TryAcquire(dir)
	require.NoError(t, err)
	defer l.Release()
	var out syncBuffer
	require.NoError(t, vaultCmd(appConfig{DataDir: dir, KeychainService: "x"}, []string{"purge"}, &out, func(string) vault.Secrets { return vault.NewMemorySecrets() }))
	data, _ := os.ReadFile(filepath.Join(dir, instlock.FileName))
	require.Empty(t, data)
}

// The host's exit-75 rule and cynod's constants must agree, and the lock wait must stay under the host's crash-loop reset.
func TestExitLockedMatchesHost(t *testing.T) {
	src, err := os.ReadFile(filepath.Join("..", "..", "..", "host", "src", "cynod.ts"))
	require.NoError(t, err)
	require.Regexp(t, `export const CYNOD_EXIT_LOCKED\s*=\s*75\s*;`, string(src))
	require.Equal(t, 75, exitLocked)
	require.Regexp(t, `const RESET_UPTIME_MS\s*=\s*60_000\s*;`, string(src))
	require.Less(t, instanceLockWait, 60*time.Second)
}
