// Package config holds the product constants of the cynod sidecar. Environment variables can override a few of
// them for development; there is no other configuration source.
package config

import (
	"path/filepath"
	"strconv"

	"github.com/eve-cyno/desktop/cynod/internal/esicache"
)

const (
	// ClientID is the public PKCE client "EVE-Cyno Desktop" (no secret).
	ClientID = "f531400cac5549c199592f7852a0ffc1"
	// CallbackPort is the loopback port of the SSO callback.
	CallbackPort = 47811
	// KeychainService is the OS keychain service that holds the refresh tokens.
	KeychainService = "eve-cyno-desktop"
	// AppDirName is the per-user config directory name.
	AppDirName = "eve-cyno-desktop"
	// DataDirName is the sidecar's subdirectory of AppDirName; the Electron host keeps its own profile in a sibling.
	DataDirName = "cynod"
	// AppID is the application id the portal knows the desktop app by (it matches the .desktop entry).
	AppID = "dev.evecyno.desktop"
)

// DefaultDataDir is the sidecar data directory under the user config dir: <config>/eve-cyno-desktop/cynod.
func DefaultDataDir(configDir string) string {
	return filepath.Join(configDir, AppDirName, DataDirName)
}

// Scopes returns the standard ESI bundle requested at first sign-in. The same eleven scopes are the
// "standard" list of host/src/schemas/esi-scopes.json, which the broker's tests keep in step.
func Scopes() []string {
	return []string{
		"esi-location.read_location.v1",
		"esi-location.read_ship_type.v1",
		"esi-location.read_online.v1",
		"esi-skills.read_skills.v1",
		"esi-skills.read_skillqueue.v1",
		"esi-clones.read_clones.v1",
		"esi-clones.read_implants.v1",
		"esi-wallet.read_character_wallet.v1",
		"esi-assets.read_assets.v1",
		"esi-fittings.read_fittings.v1",
		"esi-characters.read_contacts.v1",
	}
}

const (
	minESICacheMB = 16
	maxESICacheMB = 4096
)

// Settings are the values that can be overridden from the environment.
type Settings struct {
	ClientID     string
	CallbackPort int
	LogsDir      string
	DataDir      string // override only; empty means the default under the user config dir
	// KeychainService is the OS keychain service name; CYNOD_KEYCHAIN_SERVICE lets tests use a separate one.
	KeychainService string
	// AppID is the portal application id; CYNOD_APP_ID lets tests use a separate one.
	AppID string
	// HostVersion is CYNOD_HOST_VERSION, or "dev".
	HostVersion string
	// ESICacheBytes is the persistent ESI cache cap: CYNOD_ESI_CACHE_MB in MiB, 16 to 4096, else esicache.DefaultTotalBytes.
	ESICacheBytes int64
}

// FromEnv reads EVECYNO_CLIENT_ID, EVECYNO_CALLBACK_PORT and EVE_LOGS_DIR, CYNOD_DATA_DIR, CYNOD_KEYCHAIN_SERVICE, CYNOD_APP_ID and CYNOD_HOST_VERSION and CYNOD_ESI_CACHE_MB through get. An unset or empty
// variable (or a port that is not a number) keeps the constant.
func FromEnv(get func(string) string) Settings {
	s := Settings{ClientID: ClientID, CallbackPort: CallbackPort, LogsDir: get("EVE_LOGS_DIR"), DataDir: get("CYNOD_DATA_DIR"), KeychainService: KeychainService, AppID: AppID, HostVersion: "dev", ESICacheBytes: esicache.DefaultTotalBytes}
	if v := get("CYNOD_KEYCHAIN_SERVICE"); v != "" {
		s.KeychainService = v
	}
	if v := get("CYNOD_HOST_VERSION"); v != "" {
		s.HostVersion = v
	}
	if v := get("CYNOD_ESI_CACHE_MB"); v != "" {
		if mb, err := strconv.Atoi(v); err == nil && mb >= minESICacheMB && mb <= maxESICacheMB {
			s.ESICacheBytes = int64(mb) << 20
		}
	}
	if v := get("CYNOD_APP_ID"); v != "" {
		s.AppID = v
	}
	if v := get("EVECYNO_CLIENT_ID"); v != "" {
		s.ClientID = v
	}
	if v := get("EVECYNO_CALLBACK_PORT"); v != "" {
		if p, err := strconv.Atoi(v); err == nil && p > 0 && p < 65536 {
			s.CallbackPort = p
		}
	}
	return s
}
