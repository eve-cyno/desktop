//go:build windows && !amd64

package engine

// stackOverflowVEHAddr is 0 off amd64: the handler is written for amd64 only, the Windows build the app ships, so
// exitOnStackOverflow installs nothing here.
func stackOverflowVEHAddr() uintptr { return 0 }
