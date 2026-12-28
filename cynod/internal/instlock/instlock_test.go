package instlock

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestTryAcquireExclusive(t *testing.T) {
	dir := t.TempDir()
	a, err := TryAcquire(dir)
	require.NoError(t, err)
	_, err = TryAcquire(dir)
	require.ErrorIs(t, err, ErrHeld, "a second open file description in the same process is refused")
	require.NoError(t, a.Release())
	b, err := TryAcquire(dir)
	require.NoError(t, err, "free again after Release")
	require.NoError(t, b.Release())
}

func TestReleaseIdempotentKeepsFile(t *testing.T) {
	dir := t.TempDir()
	a, err := TryAcquire(dir)
	require.NoError(t, err)
	require.NoError(t, a.Release())
	require.NoError(t, a.Release())
	fi, err := os.Stat(filepath.Join(dir, FileName))
	require.NoError(t, err, "the lock file is never unlinked")
	require.Zero(t, fi.Size(), "no PID inside")
	if runtime.GOOS != "windows" {
		require.Equal(t, os.FileMode(0o600), fi.Mode().Perm())
	}
}

func TestAcquireWaitsForRelease(t *testing.T) {
	dir := t.TempDir()
	a, err := TryAcquire(dir)
	require.NoError(t, err)
	time.AfterFunc(150*time.Millisecond, func() { _ = a.Release() })
	start := time.Now()
	b, err := Acquire(context.Background(), dir, 3*time.Second, 10*time.Millisecond)
	require.NoError(t, err)
	require.Less(t, time.Since(start), 2*time.Second)
	require.NoError(t, b.Release())
}

func TestAcquireGivesUpAfterWait(t *testing.T) {
	dir := t.TempDir()
	a, err := TryAcquire(dir)
	require.NoError(t, err)
	defer a.Release()
	start := time.Now()
	_, err = Acquire(context.Background(), dir, 200*time.Millisecond, 10*time.Millisecond)
	require.ErrorIs(t, err, ErrHeld)
	require.Less(t, time.Since(start), 2*time.Second)
}

func TestAcquireStopsOnCtx(t *testing.T) {
	dir := t.TempDir()
	a, err := TryAcquire(dir)
	require.NoError(t, err)
	defer a.Release()
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err = Acquire(ctx, dir, 10*time.Second, 10*time.Millisecond)
	require.ErrorIs(t, err, context.DeadlineExceeded)
	require.Less(t, time.Since(start), 2*time.Second)
}

func TestTryAcquireCreatesDir(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "a", "b")
	a, err := TryAcquire(dir)
	require.NoError(t, err)
	require.NoError(t, a.Release())
	_, err = os.Stat(filepath.Join(dir, FileName))
	require.NoError(t, err)
}

const helperEnv = "INSTLOCK_HELPER_DIR"

// TestHelperHolder is the body of the re-exec below; on its own it does nothing.
func TestHelperHolder(t *testing.T) {
	dir := os.Getenv(helperEnv)
	if dir == "" {
		t.Skip("child of the kill tests")
	}
	held, err := TryAcquire(dir)
	if err != nil {
		fmt.Println("FAIL", err)
		os.Exit(3)
	}
	defer runtime.KeepAlive(held)
	if os.Getenv("INSTLOCK_GRANDCHILD") == "1" {
		gc := exec.Command("sleep", "60")
		if err := gc.Start(); err != nil {
			fmt.Println("FAIL", err)
			os.Exit(3)
		}
		fmt.Printf("GRANDCHILD %d\n", gc.Process.Pid)
	}
	fmt.Println("HELD")
	select {}
}

func startHolder(t *testing.T, dir string, grandchild bool) (*exec.Cmd, int) {
	t.Helper()
	cmd := exec.Command(os.Args[0], "-test.run=^TestHelperHolder$")
	cmd.Env = append(os.Environ(), helperEnv+"="+dir)
	if grandchild {
		cmd.Env = append(cmd.Env, "INSTLOCK_GRANDCHILD=1")
	}
	out, err := cmd.StdoutPipe()
	require.NoError(t, err)
	require.NoError(t, cmd.Start())
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	type result struct {
		gc  int
		buf string
		ok  bool
	}
	res := make(chan result, 1)
	go func() {
		var buf []byte
		one := make([]byte, 1)
		gc := 0
		for {
			n, err := out.Read(one)
			if n > 0 {
				buf = append(buf, one[0])
			}
			s := string(buf)
			if i := strings.Index(s, "GRANDCHILD "); i >= 0 {
				if j := strings.Index(s[i:], "\n"); j > 0 {
					fmt.Sscanf(s[i+len("GRANDCHILD "):i+j], "%d", &gc)
				}
			}
			if strings.Contains(s, "HELD\n") {
				res <- result{gc, s, true}
				return
			}
			if err != nil {
				res <- result{gc, s, false}
				return
			}
		}
	}()
	select {
	case r := <-res:
		if r.ok {
			return cmd, r.gc
		}
		t.Fatalf("holder did not report HELD: %q", r.buf)
	case <-time.After(10 * time.Second):
		_ = cmd.Process.Kill()
		t.Fatal("holder did not report HELD within 10 s")
	}
	return nil, 0
}

func waitFree(t *testing.T, dir string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		l, err := TryAcquire(dir)
		if err == nil {
			require.NoError(t, l.Release())
			return
		}
		if !errors.Is(err, ErrHeld) || time.Now().After(deadline) {
			t.Fatalf("lock not freed after the holder was killed: %v", err)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestLockFreedWhenHolderKilled(t *testing.T) {
	dir := t.TempDir()
	cmd, _ := startHolder(t, dir, false)
	_, err := TryAcquire(dir)
	require.ErrorIs(t, err, ErrHeld)
	require.NoError(t, cmd.Process.Kill())
	_ = cmd.Wait()
	waitFree(t, dir)
	_, err = os.Stat(filepath.Join(dir, FileName))
	require.NoError(t, err, "the stale file stays and is not a lock")
}

func TestLockNotInheritedByChild(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix: a grandchild must not keep an flock")
	}
	dir := t.TempDir()
	cmd, gc := startHolder(t, dir, true)
	require.NotZero(t, gc)
	t.Cleanup(func() {
		if p, err := os.FindProcess(gc); err == nil {
			_ = p.Kill()
		}
	})
	require.NoError(t, cmd.Process.Kill())
	_ = cmd.Wait()
	waitFree(t, dir) // the grandchild still sleeps
	p, err := os.FindProcess(gc)
	require.NoError(t, err)
	require.NoError(t, p.Signal(syscallZero()), "the grandchild is still alive")
}
