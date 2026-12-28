package gamelog

import (
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"
)

// fakeEnv builds an Env whose file system is the given set of directories.
func fakeEnv(goos string, dirs []string, env map[string]string, known string) Env {
	set := map[string]bool{}
	for _, d := range dirs {
		set[filepath.Clean(d)] = true
	}
	return Env{
		GOOS:    goos,
		Getenv:  func(k string) string { return env[k] },
		HomeDir: func() (string, error) { return filepath.Join("/home", "u"), nil },
		KnownDocuments: func() (string, error) {
			return known, nil
		},
		IsDir: func(p string) bool { return set[filepath.Clean(p)] },
	}
}

func TestLocateWindowsKnownFolderAndOneDrive(t *testing.T) {
	known := filepath.Join("C:", "Users", "u", "OneDrive", "Documents")
	logs := filepath.Join(known, "EVE", "logs")
	profile := filepath.Join("C:", "Users", "u")
	plain := filepath.Join(profile, "Documents", "EVE", "logs")
	env := fakeEnv("windows",
		[]string{logs, filepath.Join(logs, "Gamelogs"), plain, filepath.Join(plain, "Chatlogs")},
		map[string]string{"USERPROFILE": profile}, known)

	roots := Locate(env, "")
	require.Len(t, roots, 2)
	require.Equal(t, Root{Path: logs, Source: "known-folder", Gamelogs: true}, roots[0])
	require.Equal(t, Root{Path: plain, Source: "userprofile", Chatlogs: true}, roots[1])
}

func TestLocateWindowsFallbackWithoutKnownFolder(t *testing.T) {
	profile := filepath.Join("C:", "Users", "u")
	od := filepath.Join(profile, "OneDrive", "Documents", "EVE", "logs")
	env := fakeEnv("windows", []string{od}, map[string]string{"USERPROFILE": profile, "OneDrive": filepath.Join(profile, "OneDrive")}, "")
	roots := Locate(env, "")
	require.Len(t, roots, 1) // deduplicated against the OneDrive env var
	require.Equal(t, "onedrive", roots[0].Source)
}

func TestLocateLinuxProton(t *testing.T) {
	home := filepath.Join("/home", "u")
	proton := filepath.Join(home, ".local", "share", "Steam", "steamapps", "compatdata", "8500", "pfx", "drive_c", "users", "steamuser", "Documents", "EVE", "logs")
	steamAlt := filepath.Join(home, ".steam", "steam", "steamapps", "compatdata", "8500", "pfx", "drive_c", "users", "steamuser", "My Documents", "EVE", "logs")
	native := filepath.Join(home, "Documents", "EVE", "logs")
	env := fakeEnv("linux", []string{proton, filepath.Join(proton, "Gamelogs"), steamAlt, native}, nil, "")
	roots := Locate(env, "")
	require.Len(t, roots, 3)
	require.Equal(t, proton, roots[0].Path)
	require.True(t, roots[0].Gamelogs)
	require.False(t, roots[0].Chatlogs)
	require.Equal(t, steamAlt, roots[1].Path)
	require.Equal(t, native, roots[2].Path)
	require.Equal(t, "home", roots[2].Source)
}

func TestLocateDarwin(t *testing.T) {
	native := filepath.Join("/home", "u", "Documents", "EVE", "logs")
	roots := Locate(fakeEnv("darwin", []string{native}, nil, ""), "")
	require.Len(t, roots, 1)
	require.Equal(t, native, roots[0].Path)
}

func TestLocateOverrideWins(t *testing.T) {
	native := filepath.Join("/home", "u", "Documents", "EVE", "logs")
	custom := filepath.Join("/data", "evelogs")
	env := fakeEnv("linux", []string{native, custom, filepath.Join(custom, "Gamelogs")}, nil, "")
	roots := Locate(env, custom)
	require.Equal(t, []Root{{Path: custom, Source: "override", Gamelogs: true}}, roots)
	require.Empty(t, Locate(env, filepath.Join("/data", "missing")))
}

func TestOSEnvLocateDoesNotPanic(t *testing.T) {
	_ = Locate(OSEnv(), t.TempDir())
}
