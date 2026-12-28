package vault

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
	"github.com/zalando/go-keyring"
)

// Character is what the index file and the host see. It never holds a token.
type Character struct {
	ID          int64     `json:"id"`
	Name        string    `json:"name"`
	OwnerHash   string    `json:"ownerHash,omitempty"` // kept in the index file; List never returns it
	Scopes      []string  `json:"scopes"`
	AddedAt     time.Time `json:"addedAt"`
	RefreshedAt time.Time `json:"refreshedAt"`
	NeedsReauth bool      `json:"needsReauth"` // the refresh token is gone or rejected: only a new sign-in helps; a successful Put clears it
}

// Secrets is the OS keychain (or a test double).
type Secrets interface {
	Set(key, value string) error
	Get(key string) (string, error)
	Delete(key string) error
}

// KeychainTimeout bounds one keychain call: an unlock prompt needs the user, but nobody waits forever.
const KeychainTimeout = 60 * time.Second

// ProbeTimeout bounds the start-up probe.
const ProbeTimeout = 5 * time.Second

// KeychainRetry is how long cynod waits after a failed keychain probe before probing again.
const KeychainRetry = 60 * time.Second

// KeychainRetryMax caps the back-off between failed keychain probes: a dismissed unlock prompt must not come back every minute.
const KeychainRetryMax = 15 * time.Minute

// TimedSecrets runs every call of Inner off the caller's goroutine. A call past Timeout answers keychain_unavailable;
// the late result is not reported, but the OS call itself may still complete. Errors of Inner pass through unchanged.
type TimedSecrets struct {
	Inner   Secrets
	Timeout time.Duration // zero means KeychainTimeout
}

func timed[T any](t TimedSecrets, f func() (T, error)) (T, error) {
	type result struct {
		v   T
		err error
	}
	ch := make(chan result, 1) // buffered: a late answer is dropped, the goroutine ends
	go func() { v, err := f(); ch <- result{v, err} }()
	d := t.Timeout
	if d <= 0 {
		d = KeychainTimeout
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case r := <-ch:
		return r.v, r.err
	case <-timer.C:
		var zero T
		return zero, apperr.New(apperr.KeychainUnavailable, "keychain did not answer")
	}
}

func (t TimedSecrets) Set(key, value string) error {
	_, err := timed(t, func() (struct{}, error) { return struct{}{}, t.Inner.Set(key, value) })
	return err
}
func (t TimedSecrets) Get(key string) (string, error) {
	return timed(t, func() (string, error) { return t.Inner.Get(key) })
}
func (t TimedSecrets) Delete(key string) error {
	_, err := timed(t, func() (struct{}, error) { return struct{}{}, t.Inner.Delete(key) })
	return err
}

// KeyringSecrets stores secrets in the Secret Service, Credential Manager or Keychain.
type KeyringSecrets struct{ Service string }

func (k KeyringSecrets) Set(key, value string) error    { return keyring.Set(k.Service, key, value) }
func (k KeyringSecrets) Get(key string) (string, error) { return keyring.Get(k.Service, key) }
func (k KeyringSecrets) Delete(key string) error        { return keyring.Delete(k.Service, key) }

// MemorySecrets is for tests. Like the OS keychains (go-keyring), Get and Delete of a missing key answer keyring.ErrNotFound.
type MemorySecrets struct {
	mu sync.Mutex
	m  map[string]string
}

func NewMemorySecrets() *MemorySecrets { return &MemorySecrets{m: map[string]string{}} }
func (m *MemorySecrets) Set(k, v string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.m[k] = v
	return nil
}
func (m *MemorySecrets) Get(k string) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	v, ok := m.m[k]
	if !ok {
		return "", fmt.Errorf("no secret: %w", keyring.ErrNotFound)
	}
	return v, nil
}
func (m *MemorySecrets) Delete(k string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.m[k]; !ok {
		return fmt.Errorf("no secret: %w", keyring.ErrNotFound)
	}
	delete(m.m, k)
	return nil
}

// Store keeps the character index on disk and refresh tokens in Secrets.
type Store struct {
	dir      string
	secrets  Secrets
	mu       sync.Mutex
	chars    map[int64]Character
	onChange func() // called, outside the lock, after the set of characters changed

	apiMu    sync.Mutex      // serializes API secret changes and their index; held across keychain calls, never together with mu
	apiNames map[string]bool // "<ns>:<id>" of every API secret set, mirrored in secrets-index.json
}

func secretKey(id int64) string { return "character:" + strconv.FormatInt(id, 10) }

// OpenStore probes the keychain (a missing or locked one fails here, not at the first sign-in) and loads the index.
func OpenStore(dir string, secrets Secrets) (*Store, error) {
	if err := secrets.Set("probe", "ok"); err != nil {
		return nil, apperr.New(apperr.KeychainUnavailable, "the OS keychain is not available: %v", err)
	}
	_ = secrets.Delete("probe")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	s := &Store{dir: dir, secrets: secrets, chars: map[int64]Character{}, apiNames: map[string]bool{}}
	b, err := os.ReadFile(filepath.Join(dir, "characters.json"))
	if err == nil {
		var list []Character
		if err := json.Unmarshal(b, &list); err != nil {
			return nil, apperr.New(apperr.VaultCorrupt, "characters.json cannot be parsed")
		}
		for _, c := range list {
			s.chars[c.ID] = c
		}
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	for _, n := range readAPIIndex(dir) {
		s.apiNames[n] = true
	}
	return s, nil
}

// SetSecrets swaps the keychain, for the caller that probed with a short timeout and now wants the long one.
// Call it before the store is shared.
func (s *Store) SetSecrets(secrets Secrets) { s.mu.Lock(); s.secrets = secrets; s.mu.Unlock() }

// Put stores the refresh token first, then the index entry.
func (s *Store) Put(c Character, refreshToken string) error {
	if err := s.secrets.Set(secretKey(c.ID), refreshToken); err != nil {
		return apperr.New(apperr.KeychainUnavailable, "store refresh token: %v", err)
	}
	c.NeedsReauth = false // a stored token is a working one
	s.mu.Lock()
	old, existed := s.chars[c.ID]
	if existed {
		c.AddedAt = old.AddedAt
	}
	s.chars[c.ID] = c
	err := s.saveLocked()
	s.mu.Unlock()
	if !existed || old.NeedsReauth {
		s.changed() // a token refresh rewrites an existing entry: the set is the same, unless the entry was marked and the mark is cleared. Also when the save failed: the character is in memory
	}
	return err
}

// OnChange registers fn, called after a character was added or removed in memory (never with the store locked), even when the
// index could not be written: the callers' view of the set must follow the memory.
func (s *Store) OnChange(fn func()) { s.mu.Lock(); s.onChange = fn; s.mu.Unlock() }

func (s *Store) changed() {
	s.mu.Lock()
	fn := s.onChange
	s.mu.Unlock()
	if fn != nil {
		fn()
	}
}

// MarkReauth flags a character whose refresh token is gone or rejected, so the host can queue it for a new sign-in.
// A character that is not in the vault, or is marked already, changes nothing.
func (s *Store) MarkReauth(id int64) {
	s.mu.Lock()
	c, ok := s.chars[id]
	if !ok || c.NeedsReauth {
		s.mu.Unlock()
		return
	}
	c.NeedsReauth = true
	s.chars[id] = c
	_ = s.saveLocked() // the mark lives in memory either way; a failed write only loses it on restart
	s.mu.Unlock()
	s.changed() // the host re-reads the list
}

func (s *Store) Has(id int64) bool { s.mu.Lock(); defer s.mu.Unlock(); _, ok := s.chars[id]; return ok }

func (s *Store) Get(id int64) (Character, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.chars[id]
	return c, ok
}

// List returns the characters in the order they were added, without the owner hash; never nil.
func (s *Store) List() []Character {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]Character, 0, len(s.chars))
	for _, c := range s.chars {
		c.OwnerHash = ""
		out = append(out, c)
	}
	slices.SortFunc(out, func(a, b Character) int { return a.AddedAt.Compare(b.AddedAt) })
	return out
}

func (s *Store) RefreshToken(id int64) (string, error) {
	tok, err := s.secrets.Get(secretKey(id))
	if errors.Is(err, keyring.ErrNotFound) {
		// The index lists the character but the keychain has no token (a lost entry): only a new sign-in helps.
		return "", apperr.New(apperr.InvalidGrant, "re-authorization needed")
	}
	if err != nil {
		return "", apperr.New(apperr.KeychainUnavailable, "read refresh token: %v", err)
	}
	return tok, nil
}

// Remove deletes the keychain entry, then the index entry. A keychain that cannot delete (locked, unreachable) leaves
// the character listed and returns the error; an entry the keychain no longer has counts as deleted.
func (s *Store) Remove(id int64) error {
	s.mu.Lock()
	_, ok := s.chars[id]
	s.mu.Unlock()
	if !ok {
		return apperr.New(apperr.UnknownCharacter, "character %d is not in the vault", id)
	}
	// Outside the lock: a keychain call can take a minute.
	if err := s.secrets.Delete(secretKey(id)); err != nil && !errors.Is(err, keyring.ErrNotFound) {
		return apperr.New(apperr.KeychainUnavailable, "delete refresh token: %v", err)
	}
	s.mu.Lock()
	delete(s.chars, id)
	err := s.saveLocked()
	s.mu.Unlock()
	s.changed() // the character is gone from memory (and from the keychain) whether or not the index could be written
	return err
}

func (s *Store) saveLocked() error {
	list := make([]Character, 0, len(s.chars))
	for _, c := range s.chars {
		list = append(list, c)
	}
	b, err := json.MarshalIndent(list, "", "  ")
	if err != nil {
		return err
	}
	return writeAtomic(s.dir, "characters.json", b)
}

// writeAtomic replaces dir/name with b: a flushed temp file, renamed over it.
func writeAtomic(dir, name string, b []byte) error {
	tmp := filepath.Join(dir, name+".tmp")
	if err := writeSynced(tmp, b); err != nil {
		return err
	}
	if err := os.Rename(tmp, filepath.Join(dir, name)); err != nil {
		return err
	}
	syncDir(dir)
	return nil
}

// API secrets (AI provider keys, the Product A data key) live in the same keychain service as the refresh tokens, under
// "<ns>:<id>". The index, secrets-index.json, lists those names and never a value: the keychain cannot be enumerated, and
// the uninstaller's purge needs to know what to delete.
const (
	apiIndexFile    = "secrets-index.json"
	maxAPISecretLen = 1024 // bytes
)

var apiSecretID = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,31}$`)

// validAPISecret reports whether ns and id name an API secret: a namespace the host uses, and a short lowercase id.
func validAPISecret(ns, id string) bool {
	return (ns == "ai" || ns == "producta") && apiSecretID.MatchString(id)
}

func checkAPISecret(ns, id string) error {
	if !validAPISecret(ns, id) {
		return apperr.New(apperr.BadParams, "ns must be ai or producta and id lowercase letters, digits and dashes (1 to 32)")
	}
	return nil
}

// readAPIIndex reads the valid, distinct names in dir's secrets-index.json. A missing, unreadable or unparsable file lists
// none: the file holds names only, so it is rebuilt by the next write and never locks the vault.
func readAPIIndex(dir string) []string {
	b, err := os.ReadFile(filepath.Join(dir, apiIndexFile))
	if err != nil {
		return nil
	}
	var all, names []string
	if json.Unmarshal(b, &all) != nil {
		return nil
	}
	for _, n := range all {
		ns, id, _ := strings.Cut(n, ":")
		if validAPISecret(ns, id) && !slices.Contains(names, n) {
			names = append(names, n)
		}
	}
	return names
}

func (s *Store) saveAPIIndexLocked() error {
	names := make([]string, 0, len(s.apiNames))
	for n := range s.apiNames {
		names = append(names, n)
	}
	slices.Sort(names)
	b, err := json.MarshalIndent(names, "", "  ")
	if err != nil {
		return err
	}
	return writeAtomic(s.dir, apiIndexFile, b)
}

// APISecret returns the value of an API secret; ok is false when there is none.
func (s *Store) APISecret(ns, id string) (value string, ok bool, err error) {
	if err := checkAPISecret(ns, id); err != nil {
		return "", false, err
	}
	v, err := s.secrets.Get(ns + ":" + id)
	if errors.Is(err, keyring.ErrNotFound) {
		return "", false, nil
	}
	if err != nil {
		return "", false, apperr.New(apperr.KeychainUnavailable, "read API secret: %v", err)
	}
	return v, true, nil
}

// SetAPISecret lists the name in the index first, then stores the value in the keychain: a crash or a keychain that fails
// leaves a name with no secret (harmless, purge counts it missing), never a secret purge cannot find.
func (s *Store) SetAPISecret(ns, id, value string) error {
	if err := checkAPISecret(ns, id); err != nil {
		return err
	}
	if value == "" || len(value) > maxAPISecretLen {
		return apperr.New(apperr.BadParams, "value must be 1 to %d bytes", maxAPISecretLen)
	}
	name := ns + ":" + id
	s.apiMu.Lock()
	defer s.apiMu.Unlock()
	if !s.apiNames[name] {
		s.apiNames[name] = true
		if err := s.saveAPIIndexLocked(); err != nil {
			delete(s.apiNames, name)
			return err
		}
	}
	if err := s.secrets.Set(name, value); err != nil {
		return apperr.New(apperr.KeychainUnavailable, "store API secret: %v", err)
	}
	return nil
}

// DeleteAPISecret deletes the keychain entry, then the name from the index. A missing entry counts as deleted.
func (s *Store) DeleteAPISecret(ns, id string) error {
	if err := checkAPISecret(ns, id); err != nil {
		return err
	}
	name := ns + ":" + id
	s.apiMu.Lock()
	defer s.apiMu.Unlock()
	if err := s.secrets.Delete(name); err != nil && !errors.Is(err, keyring.ErrNotFound) {
		return apperr.New(apperr.KeychainUnavailable, "delete API secret: %v", err)
	}
	if !s.apiNames[name] {
		return nil
	}
	delete(s.apiNames, name)
	return s.saveAPIIndexLocked()
}

// syncFile flushes a file to disk; a test replaces it to see the order of events.
var syncFile = func(f *os.File) error { return f.Sync() }

// writeSynced writes b to path and flushes it before returning, so a rename after it never publishes an empty file
// after a power loss.
func writeSynced(path string, b []byte) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.Write(b); err != nil {
		_ = f.Close()
		return err
	}
	if err := syncFile(f); err != nil {
		_ = f.Close()
		return err
	}
	return f.Close()
}

// syncDir makes the rename durable where the OS allows it (a directory cannot be opened for sync on Windows).
func syncDir(dir string) {
	if d, err := os.Open(dir); err == nil {
		_ = d.Sync()
		_ = d.Close()
	}
}
