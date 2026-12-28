//go:build !windows

package engine

// platformLimit is a no-op off Windows: Linux and macOS rely on the watchdog here and on the host's /proc poll.
func platformLimit(int64) (release func()) { return func() {} }
