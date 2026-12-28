//go:build !windows

package main

import (
	"syscall"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// TestServeSignalExitZero: the first SIGTERM ends serve gracefully; a second one, while the shutdown is stuck, ends the process with exit 0
// (the host's quit sends its own, and a non-zero exit would read as a crash).
func TestServeSignalExitZero(t *testing.T) {
	codes := make(chan int, 1)
	ctx, stop := signalContext(func(c int) { codes <- c })
	defer stop()
	require.NoError(t, syscall.Kill(syscall.Getpid(), syscall.SIGTERM))
	select {
	case <-ctx.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("the first SIGTERM did not cancel the context")
	}
	select {
	case c := <-codes:
		t.Fatalf("exit(%d) after only one SIGTERM", c)
	case <-time.After(100 * time.Millisecond):
	}
	require.NoError(t, syscall.Kill(syscall.Getpid(), syscall.SIGTERM))
	select {
	case c := <-codes:
		require.Equal(t, 0, c)
	case <-time.After(2 * time.Second):
		t.Fatal("the second SIGTERM did not exit")
	}
}
