package vault

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestPurgeCredentialsCounts(t *testing.T) {
	dir := t.TempDir()
	index := []byte(`[{"id":90000001,"name":"Pilot One"},{"id":90000002,"name":"Test Two"},{"id":90000003,"name":"Ąśka Test"}]`)
	require.NoError(t, os.WriteFile(filepath.Join(dir, "characters.json"), index, 0o600))
	kc := NewMemorySecrets()
	require.NoError(t, kc.Set(secretKey(90000001), "a"))
	require.NoError(t, kc.Set(secretKey(90000003), "c"))
	r, err := PurgeCredentials(dir, kc)
	require.NoError(t, err)
	require.Equal(t, PurgeResult{Purged: 2, Missing: 1}, r)
	entries, err := os.ReadDir(dir)
	require.NoError(t, err)
	require.Len(t, entries, 1, "purge writes nothing next to the index")
	b, err := os.ReadFile(filepath.Join(dir, "characters.json"))
	require.NoError(t, err)
	require.Equal(t, index, b)
}

func TestPurgeCredentialsMissingDirCreatesNothing(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "absent")
	r, err := PurgeCredentials(dir, NewMemorySecrets())
	require.NoError(t, err)
	require.Equal(t, PurgeResult{}, r)
	require.NoDirExists(t, dir)
}

func TestPurge_RemovesAPISecrets(t *testing.T) {
	dir := t.TempDir()
	kc := NewMemorySecrets()
	s, err := OpenStore(dir, kc)
	require.NoError(t, err)
	require.NoError(t, s.Put(Character{ID: 90000001, Name: "Pilot One"}, "r1"))
	require.NoError(t, s.SetAPISecret("ai", "anthropic", "k1"))
	require.NoError(t, s.SetAPISecret("producta", "default", "k2"))
	r, err := PurgeCredentials(dir, kc)
	require.NoError(t, err)
	require.Equal(t, PurgeResult{Purged: 3}, r)
	for _, k := range []string{secretKey(90000001), "ai:anthropic", "producta:default"} {
		_, err := kc.Get(k)
		require.Error(t, err, k)
	}
	require.NoFileExists(t, filepath.Join(dir, "secrets-index.json"))
}

// A characters.json that is corrupt (or a directory, so unreadable) still returns its error, and the API secrets, which have their own index, are purged all the same.
func TestPurge_APISecretsGoWhenCharactersIndexIsBroken(t *testing.T) {
	for name, make := range map[string]func(t *testing.T, dir string){
		"corrupt": func(t *testing.T, dir string) {
			require.NoError(t, os.WriteFile(filepath.Join(dir, "characters.json"), []byte("{not json"), 0o600))
		},
		"unreadable": func(t *testing.T, dir string) {
			require.NoError(t, os.Mkdir(filepath.Join(dir, "characters.json"), 0o700))
		},
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			kc := NewMemorySecrets()
			s, err := OpenStore(dir, kc)
			require.NoError(t, err)
			require.NoError(t, s.SetAPISecret("ai", "anthropic", "k1"))
			require.NoError(t, s.SetAPISecret("producta", "default", "k2"))
			make(t, dir)
			r, err := PurgeCredentials(dir, kc)
			require.Error(t, err)
			require.NotContains(t, err.Error(), dir, "the error names no path")
			require.Equal(t, PurgeResult{Purged: 2}, r)
			for _, k := range []string{"ai:anthropic", "producta:default"} {
				_, err := kc.Get(k)
				require.Error(t, err, k)
			}
			require.NoFileExists(t, filepath.Join(dir, "secrets-index.json"))
		})
	}
}
