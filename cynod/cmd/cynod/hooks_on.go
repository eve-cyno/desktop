//go:build testhooks

package main

import (
	"github.com/eve-cyno/desktop/cynod/internal/broker"
	"github.com/eve-cyno/desktop/cynod/internal/testhooks"
	"github.com/eve-cyno/desktop/cynod/internal/vault"
)

// testDeps turns the test overrides into serve seams: a fake SSO metadata URL, a fake ESI base URL and a secrets file.
func testDeps(cfg appConfig, o testhooks.Overrides) serveDeps {
	d := serveDeps{metadataURL: o.SSOMetadataURL}
	if o.ESIBaseURL != "" {
		d.newBroker = func(t broker.TokenSource, opts ...broker.Option) (*broker.Broker, error) {
			return broker.New(t, o.ESIBaseURL, append(baseBrokerOptions(cfg), opts...)...)
		}
	}
	if o.SecretsFile != "" {
		d.secrets = vault.FileSecrets{Path: o.SecretsFile}
	}
	return d
}
