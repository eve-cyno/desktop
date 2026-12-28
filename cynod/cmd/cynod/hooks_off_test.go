//go:build !testhooks

package main

import (
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/testhooks"
	"github.com/eve-cyno/desktop/cynod/internal/vault"
)

func TestTestDeps_ProductIsZero(t *testing.T) {
	env := func(string) string { return "set" }
	d := testDeps(appConfig{}, testhooks.FromEnv(env))
	require.Empty(t, d.metadataURL)
	require.Nil(t, d.newBroker)
	require.Nil(t, d.secrets)
}

// The product command line has no secrets file: always the named OS service (only the value is compared, no keychain is opened).
func TestCliSecrets_ProductIsTheKeychain(t *testing.T) {
	t.Setenv("EVECYNO_TEST_SECRETS_FILE", "/tmp/purge-secrets.json")
	require.Equal(t, vault.KeyringSecrets{Service: "eve-cyno-desktop-test-run"}, cliSecrets(appConfig{})("eve-cyno-desktop-test-run"))
}
