//go:build !linux && !darwin && !windows

package instlock

import (
	"errors"
	"os"
)

var errUnsupported = errors.New("instlock: no file lock on this platform")

func lockFile(*os.File) error   { return errUnsupported }
func unlockFile(*os.File) error { return nil }
