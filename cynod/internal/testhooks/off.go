//go:build !testhooks

package testhooks

// Enabled is false: the product build.
const Enabled = false

// FromEnv ignores the environment: the product has no test seams, and this file names no test variable.
func FromEnv(func(string) string) Overrides { return Overrides{} }
