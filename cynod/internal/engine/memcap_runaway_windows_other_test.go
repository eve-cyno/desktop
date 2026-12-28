//go:build windows && !amd64

package engine

import "errors"

// threadPCSP is only written for amd64, the Windows build the app ships and the test machine runs.
func threadPCSP(uintptr) (pc, sp uint64, err error) {
	return 0, 0, errors.New("thread context only on amd64")
}
