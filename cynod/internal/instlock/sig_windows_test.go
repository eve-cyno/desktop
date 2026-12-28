//go:build windows

package instlock

import "os"

func syscallZero() os.Signal { return os.Kill }
