//go:build testhooks

package testhooks

// Enabled is true: this is a test build.
const Enabled = true

// FromEnv reads the three test variables through get (os.Getenv in cynod).
func FromEnv(get func(string) string) Overrides {
	return Overrides{
		SSOMetadataURL: get("EVECYNO_TEST_SSO_METADATA_URL"),
		ESIBaseURL:     get("EVECYNO_TEST_ESI_BASE_URL"),
		SecretsFile:    get("EVECYNO_TEST_SECRETS_FILE"),
	}
}
