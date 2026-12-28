//go:build !windows

package instlock

import (
	"os"
	"syscall"
)

func syscallZero() os.Signal { return syscall.Signal(0) }
