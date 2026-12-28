package gamelog

import (
	"os"
	"path/filepath"
	"strings"
)

// Subfolder names under a log root.
const (
	GamelogsDir = "Gamelogs"
	ChatlogsDir = "Chatlogs"
)

// Env abstracts everything the locator reads from the machine so it can be
// tested with a fake. Use OSEnv for the real thing.
type Env struct {
	GOOS    string
	Getenv  func(string) string
	HomeDir func() (string, error)
	// KnownDocuments returns the user's Documents folder from the OS (Windows
	// Known Folder API, which follows OneDrive Known Folder Move).
	KnownDocuments func() (string, error)
	IsDir          func(string) bool
}

// OSEnv returns the real environment.
func OSEnv() Env {
	return Env{
		GOOS:           goos(),
		Getenv:         os.Getenv,
		HomeDir:        os.UserHomeDir,
		KnownDocuments: knownDocuments,
		IsDir: func(p string) bool {
			fi, err := os.Stat(p)
			return err == nil && fi.IsDir()
		},
	}
}

// Root is an existing candidate log root (the "EVE/logs" folder).
type Root struct {
	Path     string
	Source   string // human-readable origin, e.g. "known-folder", "proton"
	Gamelogs bool   // Path/Gamelogs exists
	Chatlogs bool   // Path/Chatlogs exists
}

// GamelogsPath is the Gamelogs folder inside the root.
func (r Root) GamelogsPath() string { return filepath.Join(r.Path, GamelogsDir) }

// ChatlogsPath is the Chatlogs folder inside the root.
func (r Root) ChatlogsPath() string { return filepath.Join(r.Path, ChatlogsDir) }

type candidate struct{ path, source string }

// Locate returns every existing candidate log root, most likely first. A
// non-empty override always wins: it is the only candidate considered (and is
// returned only if it exists).
func Locate(env Env, override string) []Root {
	var cands []candidate
	if override != "" {
		cands = []candidate{{override, "override"}}
	} else {
		cands = candidates(env)
	}
	var roots []Root
	seen := map[string]bool{}
	for _, c := range cands {
		key := strings.ToLower(filepath.Clean(c.path))
		if seen[key] || !env.IsDir(c.path) {
			continue
		}
		seen[key] = true
		roots = append(roots, Root{
			Path:     c.path,
			Source:   c.source,
			Gamelogs: env.IsDir(filepath.Join(c.path, GamelogsDir)),
			Chatlogs: env.IsDir(filepath.Join(c.path, ChatlogsDir)),
		})
	}
	return roots
}

func candidates(env Env) []candidate {
	var out []candidate
	add := func(source string, elems ...string) { out = append(out, candidate{filepath.Join(elems...), source}) }
	home := ""
	if env.HomeDir != nil {
		home, _ = env.HomeDir()
	}
	getenv := func(k string) string {
		if env.Getenv == nil {
			return ""
		}
		return env.Getenv(k)
	}

	switch env.GOOS {
	case "windows":
		if env.KnownDocuments != nil {
			if docs, err := env.KnownDocuments(); err == nil && docs != "" {
				add("known-folder", docs, "EVE", "logs")
			}
		}
		if up := getenv("USERPROFILE"); up != "" {
			home = up
		}
		if home != "" {
			add("userprofile", home, "Documents", "EVE", "logs")
			add("onedrive", home, "OneDrive", "Documents", "EVE", "logs")
		}
		for _, k := range []string{"OneDrive", "OneDriveConsumer"} {
			if od := getenv(k); od != "" {
				add("onedrive-env", od, "Documents", "EVE", "logs")
			}
		}
	case "darwin":
		if home != "" {
			add("home", home, "Documents", "EVE", "logs")
			// Old macOS layout from the EVE University wiki; best effort.
			add("legacy", home, "Library", "Application Support", "EVE Online", "p_drive", "User", "My Documents", "EVE", "logs")
		}
	default: // linux and other unixes
		if home != "" {
			steamRoots := []string{
				filepath.Join(home, ".local", "share", "Steam"),
				filepath.Join(home, ".steam", "steam"),
				// Flatpak Steam: plausible but UNVERIFIED.
				filepath.Join(home, ".var", "app", "com.valvesoftware.Steam", ".local", "share", "Steam"),
			}
			for _, s := range steamRoots {
				// 8500 is EVE Online's Steam app id. "My Documents" is the
				// spelling the EVE University wiki gives; "Documents" is the
				// standard Proton layout. Probe both.
				for _, docs := range []string{"Documents", "My Documents"} {
					add("proton", s, "steamapps", "compatdata", "8500", "pfx", "drive_c", "users", "steamuser", docs, "EVE", "logs")
				}
			}
			add("home", home, "Documents", "EVE", "logs")
		}
	}
	return out
}
