package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/eve-cyno/desktop/cynod/internal/testhooks"
	"github.com/eve-cyno/desktop/cynod/internal/vault"
)

const vaultUsage = "usage: vault purge [--service <name>]"

// vaultCmd is `cynod vault purge [--service <name>]`: it deletes the keychain credential of every character the vault index of the
// data directory lists (vault.PurgeCredentials), for the uninstaller's "Also delete my EVE-Cyno data". The service defaults to
// the configured one: CYNOD_KEYCHAIN_SERVICE, else the product's eve-cyno-desktop. It prints counts only (`purged=<n>`, and
// `failed=<n>` when a credential would not go, which fails the run); nothing there is `purged=0` and success. secretsFor opens the
// keychain of a service: cliSecrets in the binary, an in-memory one in the tests.
func vaultCmd(cfg appConfig, args []string, out io.Writer, secretsFor func(service string) vault.Secrets) error {
	if len(args) == 0 || args[0] != "purge" {
		return errors.New(vaultUsage)
	}
	fs := flag.NewFlagSet("vault purge", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	service := fs.String("service", cfg.KeychainService, "the keychain service")
	if err := fs.Parse(args[1:]); err != nil || fs.NArg() != 0 || strings.TrimSpace(*service) == "" {
		return errors.New(vaultUsage)
	}
	if !filepath.IsAbs(cfg.DataDir) { // no user config directory: never read an index relative to the working directory
		return errors.New("vault purge: the data directory is unknown")
	}
	r, err := vault.PurgeCredentials(cfg.DataDir, vault.TimedSecrets{Inner: secretsFor(*service), Timeout: vault.KeychainTimeout})
	if err != nil {
		return err
	}
	fmt.Fprintf(out, "purged=%d\n", r.Purged)
	if r.Failed > 0 {
		fmt.Fprintf(out, "failed=%d\n", r.Failed)
		return errors.New("vault purge: some credentials could not be deleted")
	}
	return nil
}

// cliSecrets is the command line's keychain: the OS keychain of the named service, or in a test build the secrets file
// (EVECYNO_TEST_SECRETS_FILE) in its place, as for serve (testDeps; the product build has no secrets file).
func cliSecrets(cfg appConfig) func(service string) vault.Secrets {
	file := testDeps(cfg, testhooks.FromEnv(os.Getenv)).secrets
	return func(service string) vault.Secrets {
		if file != nil {
			return file
		}
		return vault.KeyringSecrets{Service: service}
	}
}
