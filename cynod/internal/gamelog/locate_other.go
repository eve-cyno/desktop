//go:build !windows

package gamelog

import "runtime"

func goos() string { return runtime.GOOS }

// knownDocuments has no equivalent outside Windows; candidates come from the
// home directory instead.
func knownDocuments() (string, error) { return "", nil }
