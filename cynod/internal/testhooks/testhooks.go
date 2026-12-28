// Package testhooks holds the seams that only a test build of cynod may have: a fake SSO metadata document, a fake ESI
// base URL and a secrets file in place of the OS keychain. The seams are compiled in only with `-tags testhooks`; the
// product binary neither reads the variables nor contains their names (on.go holds them, off.go does not).
package testhooks

// Overrides are the three test seams. The zero value is production.
type Overrides struct {
	SSOMetadataURL string // replaces the EVE SSO metadata URL
	ESIBaseURL     string // replaces the ESI base URL
	SecretsFile    string // a JSON file that replaces the OS keychain (vault.FileSecrets)
}
