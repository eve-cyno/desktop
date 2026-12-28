package config_test

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/config"
)

func TestKeychainServiceName(t *testing.T) {
	require.Equal(t, "eve-cyno-desktop", config.KeychainService)

	forbidden := "eve-cyno-" + "poc" // split so this file does not match itself
	root := filepath.Join("..", "..")
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() || !strings.HasSuffix(path, ".go") {
			return nil
		}
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		require.NotContains(t, string(b), forbidden, path)
		return nil
	})
	require.NoError(t, err)
}

func TestFromEnvDefaults(t *testing.T) {
	s := config.FromEnv(func(string) string { return "" })
	require.Equal(t, config.ClientID, s.ClientID)
	require.Equal(t, config.CallbackPort, s.CallbackPort)
	require.Empty(t, s.LogsDir)
	require.Empty(t, s.DataDir)
	require.Equal(t, "eve-cyno-desktop", s.KeychainService)
}

func TestKeychainServiceOverride(t *testing.T) {
	s := config.FromEnv(func(k string) string {
		if k == "CYNOD_KEYCHAIN_SERVICE" {
			return "eve-cyno-desktop-test-run"
		}
		return ""
	})
	require.Equal(t, "eve-cyno-desktop-test-run", s.KeychainService)
}

func TestFromEnvOverrides(t *testing.T) {
	env := map[string]string{
		"EVECYNO_CLIENT_ID":     "abc",
		"EVECYNO_CALLBACK_PORT": "48000",
		"EVE_LOGS_DIR":          "/tmp/logs",
		"CYNOD_DATA_DIR":        "/tmp/data",
	}
	s := config.FromEnv(func(k string) string { return env[k] })
	require.Equal(t, "abc", s.ClientID)
	require.Equal(t, 48000, s.CallbackPort)
	require.Equal(t, "/tmp/logs", s.LogsDir)
	require.Equal(t, "/tmp/data", s.DataDir)

	bad := config.FromEnv(func(k string) string {
		if k == "EVECYNO_CALLBACK_PORT" {
			return "nope"
		}
		return ""
	})
	require.Equal(t, 47811, bad.CallbackPort)
}

func TestScopes(t *testing.T) {
	require.Equal(t, []string{
		"esi-location.read_location.v1", "esi-location.read_ship_type.v1", "esi-location.read_online.v1",
		"esi-skills.read_skills.v1", "esi-skills.read_skillqueue.v1",
		"esi-clones.read_clones.v1", "esi-clones.read_implants.v1",
		"esi-wallet.read_character_wallet.v1", "esi-assets.read_assets.v1",
		"esi-fittings.read_fittings.v1", "esi-characters.read_contacts.v1",
	}, config.Scopes())
}

func TestFromEnvDefaultDataDir(t *testing.T) {
	d := config.DefaultDataDir(filepath.Join("cfg", "root"))
	require.True(t, strings.HasSuffix(filepath.ToSlash(d), "eve-cyno-desktop/cynod"), d)
	require.Equal(t, filepath.Join("cfg", "root", "eve-cyno-desktop", "cynod"), d)
}

func TestAppID(t *testing.T) {
	require.Equal(t, "dev.evecyno.desktop", config.FromEnv(func(string) string { return "" }).AppID)
	got := config.FromEnv(func(k string) string {
		if k == "CYNOD_APP_ID" {
			return "dev.evecyno.test"
		}
		return ""
	})
	require.Equal(t, "dev.evecyno.test", got.AppID)
}

// The eveauth scheme is not registered anywhere: production signs in through the loopback callback.
func TestConfig_NoSchemeRedirect(t *testing.T) {
	words := []string{"Scheme" + "Redirect", "eveauth" + "-evecyno"}
	root := filepath.Join("..", "..")
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() || !strings.HasSuffix(path, ".go") || d.Name() == "config_test.go" { // this file names the words
			return nil
		}
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		for _, w := range words {
			require.False(t, strings.Contains(string(b), w), "%s mentions %s", path, w)
		}
		return nil
	})
	require.NoError(t, err)
}

func TestHostVersion(t *testing.T) {
	require.Equal(t, "dev", config.FromEnv(func(string) string { return "" }).HostVersion)
	s := config.FromEnv(func(k string) string {
		if k == "CYNOD_HOST_VERSION" {
			return "0.4.2"
		}
		return ""
	})
	require.Equal(t, "0.4.2", s.HostVersion)
}

func TestConfig_ESICacheMB(t *testing.T) {
	get := func(v string) func(string) string {
		return func(k string) string {
			if k == "CYNOD_ESI_CACHE_MB" {
				return v
			}
			return ""
		}
	}
	const def = 256 << 20
	require.EqualValues(t, 512<<20, config.FromEnv(get("512")).ESICacheBytes)
	require.EqualValues(t, 16<<20, config.FromEnv(get("16")).ESICacheBytes)
	require.EqualValues(t, int64(4096)<<20, config.FromEnv(get("4096")).ESICacheBytes)
	for _, bad := range []string{"", "8", "15", "4097", "x", "-512", "1e3", " 512", "99999999999999999999"} {
		require.EqualValues(t, def, config.FromEnv(get(bad)).ESICacheBytes, "%q", bad)
	}
}
