package vault

import (
	"errors"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
	"github.com/stretchr/testify/require"
	"github.com/zalando/go-keyring"
)

// blockingSecrets answers like MemorySecrets until block is set; then every call hangs until the test ends.
type blockingSecrets struct {
	*MemorySecrets
	block   atomic.Bool
	release chan struct{}
	once    sync.Once
}

func newBlockingSecrets(t *testing.T) *blockingSecrets {
	b := &blockingSecrets{MemorySecrets: NewMemorySecrets(), release: make(chan struct{})}
	t.Cleanup(func() { b.once.Do(func() { close(b.release) }) })
	return b
}

func (b *blockingSecrets) wait() {
	if b.block.Load() {
		<-b.release
	}
}
func (b *blockingSecrets) Set(k, v string) error        { b.wait(); return b.MemorySecrets.Set(k, v) }
func (b *blockingSecrets) Get(k string) (string, error) { b.wait(); return b.MemorySecrets.Get(k) }
func (b *blockingSecrets) Delete(k string) error        { b.wait(); return b.MemorySecrets.Delete(k) }

func TestTimedSecrets_PastTimeoutIsKeychainUnavailable(t *testing.T) {
	b := newBlockingSecrets(t)
	ts := TimedSecrets{Inner: b, Timeout: 50 * time.Millisecond}
	require.NoError(t, ts.Set("k", "v"))
	got, err := ts.Get("k")
	require.NoError(t, err)
	require.Equal(t, "v", got)
	b.block.Store(true)
	_, err = ts.Get("k")
	require.Equal(t, apperr.KeychainUnavailable, apperr.CodeOf(err))
	require.Contains(t, err.Error(), "keychain did not answer")
	require.Equal(t, apperr.KeychainUnavailable, apperr.CodeOf(ts.Set("k", "w")))
	require.Equal(t, apperr.KeychainUnavailable, apperr.CodeOf(ts.Delete("k")))
}

func TestTimedSecrets_PassesInnerErrorsThrough(t *testing.T) {
	ts := TimedSecrets{Inner: failingSecrets{}, Timeout: time.Second}
	_, err := ts.Get("k")
	require.EqualError(t, err, "no secret service")
}

// V-keychain-timeout-put: a keychain that hangs fails the write and leaves the index as it was.
func TestPut_KeychainTimeoutLeavesIndex(t *testing.T) {
	b := newBlockingSecrets(t)
	dir := t.TempDir()
	s, err := OpenStore(dir, TimedSecrets{Inner: b, Timeout: 50 * time.Millisecond})
	require.NoError(t, err)
	require.NoError(t, s.Put(Character{ID: 1, Name: "One", AddedAt: time.Now()}, "r1"))
	before, err := os.ReadFile(filepath.Join(dir, "characters.json"))
	require.NoError(t, err)
	b.block.Store(true)
	err = s.Put(Character{ID: 2, Name: "Two", AddedAt: time.Now()}, "r2")
	require.Equal(t, apperr.KeychainUnavailable, apperr.CodeOf(err))
	after, err := os.ReadFile(filepath.Join(dir, "characters.json"))
	require.NoError(t, err)
	require.Equal(t, string(before), string(after))
	require.False(t, s.Has(2))
}

type deleteFailsSecrets struct {
	*MemorySecrets
	err error
}

func (d deleteFailsSecrets) Delete(string) error { return d.err }

func TestRemove_SurfacesDeleteError(t *testing.T) {
	m := deleteFailsSecrets{MemorySecrets: NewMemorySecrets(), err: errors.New("keychain locked")}
	dir := t.TempDir()
	s, err := OpenStore(dir, m)
	require.NoError(t, err)
	require.NoError(t, s.Put(Character{ID: 1, Name: "One", AddedAt: time.Now()}, "r1"))
	err = s.Remove(1)
	require.Equal(t, apperr.KeychainUnavailable, apperr.CodeOf(err))
	require.True(t, s.Has(1), "the character stays listed")
	require.Len(t, s.List(), 1)
	idx, err := os.ReadFile(filepath.Join(dir, "characters.json"))
	require.NoError(t, err)
	require.Contains(t, string(idx), `"id": 1`)
}

func TestRemove_MissingKeychainEntryStillRemoves(t *testing.T) {
	m := deleteFailsSecrets{MemorySecrets: NewMemorySecrets(), err: keyringNotFound()}
	s, err := OpenStore(t.TempDir(), m)
	require.NoError(t, err)
	require.NoError(t, s.Put(Character{ID: 1, Name: "One", AddedAt: time.Now()}, "r1"))
	require.NoError(t, s.Remove(1))
	require.False(t, s.Has(1))
}

func keyringNotFound() error { return keyring.ErrNotFound }

// A Set that lands after the timeout leaves a token with no index entry; a later Put of the same id overwrites it.
func TestPut_LateSetLeavesUnlistedToken(t *testing.T) {
	b := newBlockingSecrets(t)
	dir := t.TempDir()
	s, err := OpenStore(dir, TimedSecrets{Inner: b, Timeout: 50 * time.Millisecond})
	require.NoError(t, err)
	b.block.Store(true)
	require.Equal(t, apperr.KeychainUnavailable, apperr.CodeOf(s.Put(Character{ID: 7, Name: "Seven", AddedAt: time.Now()}, "late")))
	b.once.Do(func() { close(b.release) }) // the wallet unlocks; the abandoned Set completes
	require.Eventually(t, func() bool { v, err := b.MemorySecrets.Get(secretKey(7)); return err == nil && v == "late" },
		2*time.Second, 5*time.Millisecond)
	require.False(t, s.Has(7), "the index never listed the character")
	require.Empty(t, s.List())
	b.block.Store(false)
	require.NoError(t, s.Put(Character{ID: 7, Name: "Seven", AddedAt: time.Now()}, "fresh"))
	got, err := b.MemorySecrets.Get(secretKey(7))
	require.NoError(t, err)
	require.Equal(t, "fresh", got)
}
