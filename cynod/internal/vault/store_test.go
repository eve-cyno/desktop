package vault

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

func TestStore_OnChange(t *testing.T) {
	s, err := OpenStore(t.TempDir(), NewMemorySecrets())
	require.NoError(t, err)
	n := 0
	s.OnChange(func() {
		n++
		_ = s.List() // called outside the lock: re-entering the store must not deadlock
	})
	c := Character{ID: 1, Name: "One", AddedAt: time.Now()}
	require.NoError(t, s.Put(c, "r1"))
	require.Equal(t, 1, n, "a new character")
	require.NoError(t, s.Put(c, "r2"))
	require.Equal(t, 1, n, "a token refresh does not change the set")
	require.Error(t, s.Remove(2))
	require.Equal(t, 1, n, "a failed remove does not fire")
	require.NoError(t, s.Remove(1))
	require.Equal(t, 2, n, "a removal")
}

// A failed save still changed the set in memory: listeners must hear of it, or they keep serving a character that is gone.
func TestStore_OnChangeFiresWhenSaveFails(t *testing.T) {
	dir := t.TempDir()
	s, err := OpenStore(dir, NewMemorySecrets())
	require.NoError(t, err)
	n := 0
	s.OnChange(func() { n++ })
	require.NoError(t, s.Put(Character{ID: 1, Name: "One", AddedAt: time.Now()}, "r1"))
	require.Equal(t, 1, n)
	// A directory where the temp file goes: every save fails.
	require.NoError(t, os.Mkdir(filepath.Join(dir, "characters.json.tmp"), 0o700))
	require.Error(t, s.Put(Character{ID: 2, Name: "Two", AddedAt: time.Now()}, "r2"))
	require.True(t, s.Has(2), "the character is in memory")
	require.Equal(t, 2, n, "a put whose save failed still changed the set")
	require.Error(t, s.Remove(2))
	require.False(t, s.Has(2))
	require.Equal(t, 3, n, "a remove whose save failed still changed the set")
}

func TestPutClearsReauthEmitsChanged(t *testing.T) {
	s, err := OpenStore(t.TempDir(), NewMemorySecrets())
	require.NoError(t, err)
	c := Character{ID: 1, Name: "Pilot One", AddedAt: time.Now()}
	require.NoError(t, s.Put(c, "r1"))
	s.MarkReauth(1)
	n := 0
	s.OnChange(func() { n++ })
	require.NoError(t, s.Put(c, "r2"))
	require.Equal(t, 1, n, "clearing the mark is a change")
	require.False(t, s.List()[0].NeedsReauth)
	require.NoError(t, s.Put(c, "r3"))
	require.Equal(t, 1, n, "a plain token refresh is not")
}

// The temp file is complete and flushed before it is renamed over characters.json.
func TestSave_SyncsTempBeforeRename(t *testing.T) {
	dir := t.TempDir()
	s, err := OpenStore(dir, NewMemorySecrets())
	require.NoError(t, err)
	var syncs int
	orig := syncFile
	t.Cleanup(func() { syncFile = orig })
	syncFile = func(f *os.File) error {
		syncs++
		b, err := os.ReadFile(f.Name())
		require.NoError(t, err)
		require.Contains(t, string(b), `"id": 1`, "the content is written before the flush")
		_, statErr := os.Stat(filepath.Join(dir, "characters.json"))
		require.True(t, os.IsNotExist(statErr), "the flush comes before the rename")
		return orig(f)
	}
	require.NoError(t, s.Put(Character{ID: 1, Name: "Pilot One", AddedAt: time.Now()}, "r1"))
	require.Equal(t, 1, syncs)
}

func TestAPISecret_RoundTrip(t *testing.T) {
	kc := NewMemorySecrets()
	s, err := OpenStore(t.TempDir(), kc)
	require.NoError(t, err)
	v := &Vault{store: s}
	require.NoError(t, v.SetAPISecret("ai", "anthropic", "k1"))
	got, err := kc.Get("ai:anthropic")
	require.NoError(t, err)
	require.Equal(t, "k1", got)
	val, ok, err := v.APISecret("ai", "anthropic")
	require.NoError(t, err)
	require.True(t, ok)
	require.Equal(t, "k1", val)
	require.NoError(t, v.DeleteAPISecret("ai", "anthropic"))
	val, ok, err = v.APISecret("ai", "anthropic")
	require.NoError(t, err)
	require.False(t, ok)
	require.Empty(t, val)
	require.NoError(t, v.DeleteAPISecret("ai", "anthropic"), "deleting a missing entry is fine")
}

func TestAPISecret_Names(t *testing.T) {
	s, err := OpenStore(t.TempDir(), NewMemorySecrets())
	require.NoError(t, err)
	v := &Vault{store: s}
	for _, c := range [][2]string{{"character", "1"}, {"ai", "../x"}, {"ai", "A"}, {"ai", strings.Repeat("a", 33)}, {"ai", ""}, {"ai", "-a"}} {
		err := v.SetAPISecret(c[0], c[1], "k")
		require.Error(t, err, c)
		require.Equal(t, apperr.BadParams, apperr.CodeOf(err), c)
		_, _, err = v.APISecret(c[0], c[1])
		require.Equal(t, apperr.BadParams, apperr.CodeOf(err), c)
		require.Equal(t, apperr.BadParams, apperr.CodeOf(v.DeleteAPISecret(c[0], c[1])), c)
	}
	require.Equal(t, apperr.BadParams, apperr.CodeOf(v.SetAPISecret("ai", "anthropic", strings.Repeat("x", 1025))))
	require.Equal(t, apperr.BadParams, apperr.CodeOf(v.SetAPISecret("ai", "anthropic", "")))
	require.NoError(t, v.SetAPISecret("ai", "anthropic", strings.Repeat("x", 1024)))
	require.NoError(t, v.SetAPISecret("producta", "default", "k"))
	require.NoError(t, v.SetAPISecret("ai", strings.Repeat("a", 32), "k"))
}

func TestAPISecret_IndexHasNoValues(t *testing.T) {
	dir := t.TempDir()
	s, err := OpenStore(dir, NewMemorySecrets())
	require.NoError(t, err)
	v := &Vault{store: s}
	require.NoError(t, v.SetAPISecret("ai", "anthropic", "k1"))
	require.NoError(t, v.SetAPISecret("ai", "anthropic", "k1"))
	b, err := os.ReadFile(filepath.Join(dir, "secrets-index.json"))
	require.NoError(t, err)
	require.Contains(t, string(b), "ai:anthropic")
	require.NotContains(t, string(b), "k1")
	require.Equal(t, 1, strings.Count(string(b), "ai:anthropic"), "a name is listed once")
	// A reopened store keeps the names.
	s2, err := OpenStore(dir, NewMemorySecrets())
	require.NoError(t, err)
	require.NoError(t, s2.DeleteAPISecret("ai", "anthropic"))
	b, err = os.ReadFile(filepath.Join(dir, "secrets-index.json"))
	require.NoError(t, err)
	require.NotContains(t, string(b), "ai:anthropic")
}

// A names-only index that cannot be parsed must not lock the vault: it is read as empty and rebuilt by the next write.
func TestAPISecret_CorruptIndexDoesNotLock(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, "secrets-index.json"), []byte("{not json"), 0o600))
	s, err := OpenStore(dir, NewMemorySecrets())
	require.NoError(t, err)
	require.NoError(t, s.SetAPISecret("ai", "anthropic", "k1"))
	b, err := os.ReadFile(filepath.Join(dir, "secrets-index.json"))
	require.NoError(t, err)
	require.Contains(t, string(b), "ai:anthropic")
}

// Invalid and duplicate names in the index are dropped on load.
func TestAPISecret_IndexLoadFilters(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, "secrets-index.json"),
		[]byte(`["ai:anthropic","ai:anthropic","character:1","ai:../x","nocolon"]`), 0o600))
	require.Equal(t, []string{"ai:anthropic"}, readAPIIndex(dir))
}

// A Set whose index write fails stores nothing and forgets the name, so the next Set tries the index again.
func TestAPISecret_IndexWriteFails(t *testing.T) {
	dir := t.TempDir()
	kc := NewMemorySecrets()
	s, err := OpenStore(dir, kc)
	require.NoError(t, err)
	require.NoError(t, os.Mkdir(filepath.Join(dir, "secrets-index.json.tmp"), 0o700)) // every index save fails
	require.Error(t, s.SetAPISecret("ai", "anthropic", "k1"))
	_, err = kc.Get("ai:anthropic")
	require.Error(t, err, "no secret without its name in the index")
	require.NoError(t, os.Remove(filepath.Join(dir, "secrets-index.json.tmp")))
	require.NoError(t, s.SetAPISecret("ai", "anthropic", "k1"))
	b, err := os.ReadFile(filepath.Join(dir, "secrets-index.json"))
	require.NoError(t, err)
	require.Contains(t, string(b), "ai:anthropic")
}
