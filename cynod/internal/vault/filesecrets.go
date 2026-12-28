//go:build testhooks

package vault

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"

	"github.com/zalando/go-keyring"
)

// FileSecrets keeps the secrets in one JSON file (mode 0600) instead of the OS keychain. Test builds only: a test run
// needs a keychain that works without a desktop session and leaves nothing in the real one.
type FileSecrets struct{ Path string }

var fileSecretsMu sync.Mutex // one process, one file: calls from the broker and the vault must not interleave

func (f FileSecrets) load() (map[string]string, error) {
	m := map[string]string{}
	b, err := os.ReadFile(f.Path)
	if errors.Is(err, os.ErrNotExist) {
		return m, nil
	}
	if err != nil {
		return nil, err
	}
	if len(b) == 0 {
		return m, nil
	}
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, fmt.Errorf("secrets file: %w", err)
	}
	return m, nil
}

// save writes a temp file in the same directory, then renames it: a crash never leaves half a file.
func (f FileSecrets) save(m map[string]string) error {
	b, err := json.Marshal(m)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(f.Path), 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(f.Path), ".secrets-*") // CreateTemp makes the file 0600
	if err != nil {
		return err
	}
	_, werr := tmp.Write(b)
	serr := tmp.Sync() // on disk before the rename makes it the file: a crash leaves the old one or the whole new one
	cerr := tmp.Close()
	if werr != nil || serr != nil || cerr != nil {
		_ = os.Remove(tmp.Name())
		return errors.Join(werr, serr, cerr)
	}
	if err := os.Rename(tmp.Name(), f.Path); err != nil {
		_ = os.Remove(tmp.Name())
		return err
	}
	return nil
}

func (f FileSecrets) Set(key, value string) error {
	fileSecretsMu.Lock()
	defer fileSecretsMu.Unlock()
	m, err := f.load()
	if err != nil {
		return err
	}
	m[key] = value
	return f.save(m)
}

func (f FileSecrets) Get(key string) (string, error) {
	fileSecretsMu.Lock()
	defer fileSecretsMu.Unlock()
	m, err := f.load()
	if err != nil {
		return "", err
	}
	v, ok := m[key]
	if !ok {
		return "", fmt.Errorf("no secret: %w", keyring.ErrNotFound)
	}
	return v, nil
}

func (f FileSecrets) Delete(key string) error {
	fileSecretsMu.Lock()
	defer fileSecretsMu.Unlock()
	m, err := f.load()
	if err != nil {
		return err
	}
	if _, ok := m[key]; !ok {
		return fmt.Errorf("no secret: %w", keyring.ErrNotFound)
	}
	delete(m, key)
	return f.save(m)
}
