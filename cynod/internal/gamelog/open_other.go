//go:build !windows

package gamelog

import "os"

// openShared opens path read-only; POSIX file systems have no mandatory
// sharing modes.
func openShared(path string) (*os.File, error) { return os.Open(path) }
