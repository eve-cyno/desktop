//go:build testhooks

package testhooks

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestFromEnv_TestBuildReads(t *testing.T) {
	env := map[string]string{
		"EVECYNO_TEST_SSO_METADATA_URL": "http://127.0.0.1:1/sso",
		"EVECYNO_TEST_ESI_BASE_URL":     "http://127.0.0.1:2/esi",
		"EVECYNO_TEST_SECRETS_FILE":     "/tmp/secrets.json",
	}
	require.True(t, Enabled)
	require.Equal(t, Overrides{SSOMetadataURL: "http://127.0.0.1:1/sso", ESIBaseURL: "http://127.0.0.1:2/esi", SecretsFile: "/tmp/secrets.json"},
		FromEnv(func(k string) string { return env[k] }))
	require.Equal(t, Overrides{}, FromEnv(func(string) string { return "" }))
}
