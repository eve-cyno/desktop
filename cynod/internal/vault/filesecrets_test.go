//go:build testhooks

package vault

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/stretchr/testify/require"
	"github.com/zalando/go-keyring"
)

func TestFileSecrets_RoundTrip0600(t *testing.T) {
	p := filepath.Join(t.TempDir(), "sub", "secrets.json")
	s := FileSecrets{Path: p}
	var _ Secrets = s

	_, err := s.Get("a")
	require.ErrorIs(t, err, keyring.ErrNotFound)
	require.NoError(t, s.Set("a", "1"))
	require.NoError(t, s.Set("b", "2"))
	require.NoError(t, s.Set("a", "3"))
	v, err := s.Get("a")
	require.NoError(t, err)
	require.Equal(t, "3", v)

	if runtime.GOOS != "windows" {
		fi, err := os.Stat(p)
		require.NoError(t, err)
		require.Equal(t, os.FileMode(0o600), fi.Mode().Perm())
	}
	// a second handle on the same path sees the data (nothing is cached)
	v, err = FileSecrets{Path: p}.Get("b")
	require.NoError(t, err)
	require.Equal(t, "2", v)

	require.NoError(t, s.Delete("a"))
	_, err = s.Get("a")
	require.ErrorIs(t, err, keyring.ErrNotFound)
	require.ErrorIs(t, s.Delete("a"), keyring.ErrNotFound)
	left, _ := filepath.Glob(filepath.Join(filepath.Dir(p), ".secrets-*"))
	require.Empty(t, left, "no temp file is left behind")
}

func TestFileSecrets_CorruptFileIsAnError(t *testing.T) {
	p := filepath.Join(t.TempDir(), "secrets.json")
	require.NoError(t, os.WriteFile(p, []byte("{not json"), 0o600))
	_, err := FileSecrets{Path: p}.Get("a")
	require.Error(t, err)
	require.NotErrorIs(t, err, keyring.ErrNotFound)
}
