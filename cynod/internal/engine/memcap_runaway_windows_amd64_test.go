package engine

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"testing"
	"time"
	"unsafe"

	"github.com/stretchr/testify/require"
)

// threadPCSP reads Rip and Rsp of a suspended thread. CONTEXT (amd64) is 1232 bytes, 16-byte aligned; ContextFlags is
// at 0x30, Rsp at 0x98, Rip at 0xf8.
func threadPCSP(thread uintptr) (pc, sp uint64, err error) {
	const contextAMD64Control = 0x00100001 // CONTEXT_AMD64 | CONTEXT_CONTROL
	buf := make([]byte, 1232+16)
	off := (16 - uintptr(unsafe.Pointer(&buf[0]))%16) % 16
	c := buf[off : off+1232]
	binary.LittleEndian.PutUint32(c[0x30:], contextAMD64Control)
	if r, _, e := procGetThreadContext.Call(thread, uintptr(unsafe.Pointer(&c[0]))); r == 0 {
		return 0, 0, e
	}
	return binary.LittleEndian.Uint64(c[0xf8:]), binary.LittleEndian.Uint64(c[0x98:]), nil
}

const stackOverflowChildEnv = "ENGINE_STACK_OVERFLOW_CHILD"

var procRaiseException = kernel32.NewProc("RaiseException")

// TestStackOverflowChild is the body of the re-exec below; on its own it does nothing. It installs the engine's
// stack-overflow handler and raises STATUS_STACK_OVERFLOW, the exception ExitProcess hit under the Job limit.
func TestStackOverflowChild(t *testing.T) {
	if os.Getenv(stackOverflowChildEnv) != "1" {
		t.Skip("child of TestStackOverflowEndsTheProcessWithExit2")
	}
	require.NoError(t, exitOnStackOverflow())
	fmt.Fprintln(os.Stderr, "child: raising STATUS_STACK_OVERFLOW")
	procRaiseException.Call(statusStackOverflow, 0, 0, 0)
	fmt.Fprintln(os.Stderr, "child: RaiseException returned")
	os.Exit(1)
}

// The handler of exitOnStackOverflow ends the process with exit 2 before the Go runtime sees the exception. Without it
// the runtime prints "Exception 0xc00000fd" and calls exit(2), which deadlocks when the exception came from inside an
// earlier exit(2) (the thread holds the runtime's suspendLock). The runtime's print is the sign that it, not the
// handler, took the exception.
func TestStackOverflowEndsTheProcessWithExit2(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestStackOverflowChild$", "-test.v")
	cmd.Env = append(os.Environ(), stackOverflowChildEnv+"=1", "GOTRACEBACK=single")
	out, err := cmd.CombinedOutput()
	t.Logf("child output:\n%s", out)
	require.NoError(t, ctx.Err(), "the child did not end within 30 s")
	var ee *exec.ExitError
	require.True(t, errors.As(err, &ee), "the child must die, not exit 0: %v", err)
	require.Equal(t, 2, ee.ExitCode(), "exit code")
	require.Contains(t, string(out), "child: raising STATUS_STACK_OVERFLOW")
	require.NotContains(t, string(out), "RaiseException returned")
	require.NotContains(t, string(out), "Exception 0xc00000fd", "the Go runtime, not the handler, took the exception")
}
