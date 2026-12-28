//go:build testhooks

package main

import (
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/testhooks"
	"github.com/eve-cyno/desktop/cynod/internal/vault"
)

func TestTestDeps_TestBuildWires(t *testing.T) {
	d := testDeps(appConfig{HostVersion: "9"}, testhooks.Overrides{SSOMetadataURL: "http://x/sso", ESIBaseURL: "http://x/esi", SecretsFile: "/tmp/s.json"})
	require.Equal(t, "http://x/sso", d.metadataURL)
	require.NotNil(t, d.newBroker, "a fake ESI base URL builds the broker against it")
	b, err := d.newBroker(nil)
	require.NoError(t, err)
	require.NotNil(t, b)
	require.Equal(t, vault.FileSecrets{Path: "/tmp/s.json"}, d.secrets)
	require.Nil(t, testDeps(appConfig{}, testhooks.Overrides{}).secrets, "no file: the OS keychain")
	require.Nil(t, testDeps(appConfig{}, testhooks.Overrides{}).newBroker, "no override: the default broker")
}

// The command line's keychain in a test build: the secrets file when one is set (as for serve), else the named OS service. Only
// values are compared: no keychain is opened.
func TestCliSecrets_TestBuildUsesTheSecretsFile(t *testing.T) {
	t.Setenv("EVECYNO_TEST_SECRETS_FILE", "/tmp/purge-secrets.json")
	require.Equal(t, vault.FileSecrets{Path: "/tmp/purge-secrets.json"}, cliSecrets(appConfig{})("eve-cyno-desktop-test-run"))
	t.Setenv("EVECYNO_TEST_SECRETS_FILE", "")
	require.Equal(t, vault.KeyringSecrets{Service: "eve-cyno-desktop-test-run"}, cliSecrets(appConfig{})("eve-cyno-desktop-test-run"))
}
