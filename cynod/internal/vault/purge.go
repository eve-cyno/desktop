package vault

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
	"github.com/zalando/go-keyring"
)

// PurgeResult counts what PurgeCredentials did. It never names a character.
type PurgeResult struct {
	Purged  int // credentials deleted
	Missing int // listed characters whose credential was not there
	Failed  int // credentials the keychain would not delete
}

// PurgeCredentials deletes the keychain credential of every character the vault index in dir lists and every API secret
// secrets-index.json lists, and nothing else: not characters.json (it is only read), not a credential the indexes do not list.
// The API secret index goes once all its entries are gone. It creates nothing: a missing
// directory or index purges nothing and is not an error. A characters index that cannot be read or parsed purges no character credential and
// returns an error that names no path (the API secrets are purged all the same). Ids that are no character (zero, negative) are skipped; a listed id is tried once.
func PurgeCredentials(dir string, secrets Secrets) (PurgeResult, error) {
	var r PurgeResult
	b, err := os.ReadFile(filepath.Join(dir, "characters.json"))
	if errors.Is(err, fs.ErrNotExist) {
		return purgeAPISecrets(dir, secrets, r)
	}
	if err != nil {
		// The character credentials cannot be named, but the API secrets have their own index: they still go, and the error is still returned.
		r, _ = purgeAPISecrets(dir, secrets, r)
		return r, apperr.New(apperr.VaultCorrupt, "the vault index cannot be read") // the OS error carries the path
	}
	var list []Character
	if err := json.Unmarshal(b, &list); err != nil {
		r, _ = purgeAPISecrets(dir, secrets, r)
		return r, apperr.New(apperr.VaultCorrupt, "characters.json cannot be parsed")
	}
	tried := map[int64]bool{}
	for _, c := range list {
		if c.ID <= 0 || tried[c.ID] {
			continue
		}
		tried[c.ID] = true
		switch err := secrets.Delete(secretKey(c.ID)); {
		case err == nil:
			r.Purged++
		case errors.Is(err, keyring.ErrNotFound):
			r.Missing++
		default:
			r.Failed++
		}
	}
	return purgeAPISecrets(dir, secrets, r)
}

// purgeAPISecrets adds the listed API secrets to r. The index stays when an entry would not go, so a later purge can retry.
func purgeAPISecrets(dir string, secrets Secrets, r PurgeResult) (PurgeResult, error) {
	names := readAPIIndex(dir)
	failed := r.Failed
	for _, n := range names {
		switch err := secrets.Delete(n); {
		case err == nil:
			r.Purged++
		case errors.Is(err, keyring.ErrNotFound):
			r.Missing++
		default:
			r.Failed++
		}
	}
	if r.Failed == failed {
		if err := os.Remove(filepath.Join(dir, apiIndexFile)); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return r, apperr.New(apperr.VaultCorrupt, "the API secret index cannot be removed")
		}
	}
	return r, nil
}
