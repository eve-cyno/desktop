//go:build !testhooks

package main

import "github.com/eve-cyno/desktop/cynod/internal/testhooks"

// testDeps is the product's: the overrides are always zero here (testhooks.FromEnv), and this build has no secrets file.
func testDeps(appConfig, testhooks.Overrides) serveDeps { return serveDeps{} }
