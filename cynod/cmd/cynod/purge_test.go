package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"github.com/zalando/go-keyring"

	"github.com/eve-cyno/desktop/cynod/internal/vault"
)

// The purge tests never reach an OS keychain: secretsFor hands out an in-memory one, and every run names the test service.
const testService = "eve-cyno-desktop-test-run"

func writeIndex(t *testing.T, dir string, list []vault.Character) {
	t.Helper()
	b, err := json.Marshal(list)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(dir, "characters.json"), b, 0o600))
}

func pilots() []vault.Character {
	at := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	return []vault.Character{
		{ID: 90000001, Name: "Pilot One", OwnerHash: "h1", AddedAt: at, RefreshedAt: at},
		{ID: 90000002, Name: "Test Two", OwnerHash: "h2", AddedAt: at, RefreshedAt: at},
	}
}

// purgeRun runs `vault purge` with the given flags against dir and an in-memory keychain; it returns the output, the error and the
// services the command asked for.
func purgeRun(t *testing.T, dir string, kc vault.Secrets, args ...string) (string, error, []string) {
	t.Helper()
	var asked []string
	var out bytes.Buffer
	err := vaultCmd(appConfig{DataDir: dir, KeychainService: "sentinel-default"}, append([]string{"purge"}, args...), &out,
		func(service string) vault.Secrets { asked = append(asked, service); return kc })
	return out.String(), err, asked
}

func gone(t *testing.T, kc vault.Secrets, key string) {
	t.Helper()
	_, err := kc.Get(key)
	require.ErrorIs(t, err, keyring.ErrNotFound, key)
}

func TestVaultPurge(t *testing.T) {
	dir := t.TempDir()
	writeIndex(t, dir, pilots())
	index, err := os.ReadFile(filepath.Join(dir, "characters.json"))
	require.NoError(t, err)
	kc := vault.NewMemorySecrets()
	require.NoError(t, kc.Set("character:90000001", "refresh-1"))
	require.NoError(t, kc.Set("character:90000002", "refresh-2"))
	require.NoError(t, kc.Set("character:90000009", "not listed")) // a credential the index does not list stays
	require.NoError(t, kc.Set("other", "x"))

	out, err, asked := purgeRun(t, dir, kc, "--service", testService)
	require.NoError(t, err)
	require.Equal(t, "purged=2\n", out)
	require.Equal(t, []string{testService}, asked, "the keychain of the named service, once")
	gone(t, kc, "character:90000001")
	gone(t, kc, "character:90000002")
	v, err := kc.Get("character:90000009")
	require.NoError(t, err)
	require.Equal(t, "not listed", v)
	v, err = kc.Get("other")
	require.NoError(t, err)
	require.Equal(t, "x", v)
	after, err := os.ReadFile(filepath.Join(dir, "characters.json"))
	require.NoError(t, err)
	require.Equal(t, index, after, "the index itself is left alone")

	out, err, _ = purgeRun(t, dir, kc, "--service", testService)
	require.NoError(t, err, "a second run finds nothing and still exits 0")
	require.Equal(t, "purged=0\n", out)
}

func TestVaultPurgeNothingThere(t *testing.T) {
	kc := vault.NewMemorySecrets()
	require.NoError(t, kc.Set("character:90000001", "kept"))
	missing := filepath.Join(t.TempDir(), "never-created")
	out, err, _ := purgeRun(t, missing, kc, "--service", testService)
	require.NoError(t, err, "no data directory, no index: nothing to purge, exit 0")
	require.Equal(t, "purged=0\n", out)
	require.NoDirExists(t, missing, "purge creates nothing")
	v, err := kc.Get("character:90000001")
	require.NoError(t, err)
	require.Equal(t, "kept", v, "without an index nothing is deleted")

	empty := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(empty, "characters.json"), []byte("[]"), 0o600))
	out, err, _ = purgeRun(t, empty, kc, "--service", testService)
	require.NoError(t, err)
	require.Equal(t, "purged=0\n", out)
}

func TestVaultPurgeBadIndexDeletesNothing(t *testing.T) {
	for name, write := range map[string]func(dir string){
		"corrupt": func(dir string) {
			require.NoError(t, os.WriteFile(filepath.Join(dir, "characters.json"), []byte("{not json"), 0o600))
		},
		"object": func(dir string) {
			require.NoError(t, os.WriteFile(filepath.Join(dir, "characters.json"), []byte(`{"id":90000001}`), 0o600))
		},
		"directory": func(dir string) { require.NoError(t, os.Mkdir(filepath.Join(dir, "characters.json"), 0o700)) },
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			write(dir)
			kc := vault.NewMemorySecrets()
			require.NoError(t, kc.Set("character:90000001", "kept"))
			out, err, _ := purgeRun(t, dir, kc, "--service", testService)
			require.Error(t, err)
			require.Empty(t, out)
			require.NotContains(t, err.Error(), dir, "the error names no path")
			v, gerr := kc.Get("character:90000001")
			require.NoError(t, gerr)
			require.Equal(t, "kept", v)
		})
	}
}

// failingSecrets fails every delete of one key and passes the rest to an in-memory keychain.
type failingSecrets struct {
	*vault.MemorySecrets
	key string
}

func (f failingSecrets) Delete(k string) error {
	if k == f.key {
		return errors.New("locked")
	}
	return f.MemorySecrets.Delete(k)
}

func TestVaultPurgeCountsFailures(t *testing.T) {
	dir := t.TempDir()
	writeIndex(t, dir, pilots())
	mem := vault.NewMemorySecrets()
	require.NoError(t, mem.Set("character:90000001", "r1"))
	require.NoError(t, mem.Set("character:90000002", "r2"))
	out, err, _ := purgeRun(t, dir, failingSecrets{mem, "character:90000002"}, "--service", testService)
	require.Error(t, err, "a credential that could not be deleted fails the run")
	require.Equal(t, "purged=1\nfailed=1\n", out)
	gone(t, mem, "character:90000001")
}

func TestVaultPurgeOutputNamesNoCharacter(t *testing.T) {
	dir := t.TempDir()
	// Duplicates and ids that are not characters: each listed character once, nothing else.
	list := append(pilots(), pilots()[0], vault.Character{ID: 0, Name: "Zero"}, vault.Character{ID: -5, Name: "Negative"})
	writeIndex(t, dir, list)
	kc := vault.NewMemorySecrets()
	require.NoError(t, kc.Set("character:90000001", "r1"))
	require.NoError(t, kc.Set("character:0", "z"))
	require.NoError(t, kc.Set("character:-5", "n"))
	out, err, _ := purgeRun(t, dir, kc, "--service", testService)
	require.NoError(t, err)
	require.Equal(t, "purged=1\n", out)
	for _, s := range []string{"9000000", "Pilot One", "Test Two", "h1", dir} {
		require.NotContains(t, out, s)
	}
	_, err = kc.Get("character:0")
	require.NoError(t, err, "an id that is no character is never a purge target")
}

func TestVaultPurgeService(t *testing.T) {
	dir := t.TempDir()
	_, err, asked := purgeRun(t, dir, vault.NewMemorySecrets())
	require.NoError(t, err)
	require.Equal(t, []string{"sentinel-default"}, asked, "without --service: the configured service (CYNOD_KEYCHAIN_SERVICE or the product constant)")
	_, err, asked = purgeRun(t, dir, vault.NewMemorySecrets(), "--service="+testService)
	require.NoError(t, err)
	require.Equal(t, []string{testService}, asked)
}

func TestVaultPurgeUsage(t *testing.T) {
	dir := t.TempDir()
	writeIndex(t, dir, pilots())
	kc := vault.NewMemorySecrets()
	require.NoError(t, kc.Set("character:90000001", "kept"))
	for _, args := range [][]string{{"--service", ""}, {"--service", "  "}, {"--service", testService, "extra"}, {"--nope"}} {
		out, err, asked := purgeRun(t, dir, kc, args...)
		require.Error(t, err, args)
		require.Empty(t, out, args)
		require.Empty(t, asked, "a usage error opens no keychain: %v", args)
	}
	var out bytes.Buffer
	for _, args := range [][]string{nil, {"list"}} {
		err := vaultCmd(appConfig{DataDir: dir, KeychainService: testService}, args, &out, func(string) vault.Secrets { t.Fatal("no keychain for a usage error"); return nil })
		require.Error(t, err)
	}
	_, err, asked := func() (string, error, []string) {
		var asked []string
		err := vaultCmd(appConfig{DataDir: "relative/dir", KeychainService: testService}, []string{"purge"}, &out,
			func(s string) vault.Secrets { asked = append(asked, s); return kc })
		return "", err, asked
	}()
	require.Error(t, err, "a data directory that is not absolute is refused")
	require.Empty(t, asked)
	v, err := kc.Get("character:90000001")
	require.NoError(t, err)
	require.Equal(t, "kept", v)
}
