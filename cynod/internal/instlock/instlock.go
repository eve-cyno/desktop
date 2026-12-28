// Package instlock holds the one-cynod-per-profile lock. The lock is an OS file lock on <dir>/cynod.lock held for the
// life of the process: the kernel drops it when the process dies for any reason (SIGKILL, power loss), so a stale file
// is never a stale lock. The file is empty and is never unlinked.
package instlock

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"time"
)

// FileName is the lock file inside the data directory.
const FileName = "cynod.lock"

// ErrHeld means another process holds the lock.
var ErrHeld = errors.New("instlock: held by another process")

// Lock is a held instance lock. Keep it referenced until Release: closing the file (also by the GC finalizer) drops the lock.
type Lock struct {
	f *os.File
}

// TryAcquire takes the lock without waiting; ErrHeld when another holder exists.
func TryAcquire(dir string) (*Lock, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(filepath.Join(dir, FileName), os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return nil, err
	}
	if err := lockFile(f); err != nil {
		_ = f.Close()
		return nil, err
	}
	return &Lock{f: f}, nil
}

// Acquire retries TryAcquire every poll while the lock is held, for at most wait. Only ErrHeld is retried; ctx
// cancellation returns ctx.Err().
func Acquire(ctx context.Context, dir string, wait, poll time.Duration) (*Lock, error) {
	deadline := time.Now().Add(wait)
	for {
		l, err := TryAcquire(dir)
		if err == nil {
			return l, nil
		}
		if !errors.Is(err, ErrHeld) {
			return nil, err
		}
		if cerr := ctx.Err(); cerr != nil {
			return nil, cerr
		}
		left := time.Until(deadline)
		if left <= 0 {
			return nil, err
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(min(poll, left)):
		}
	}
}

// Release drops the lock and closes the file; it never deletes the file. Safe to call twice and on nil.
func (l *Lock) Release() error {
	if l == nil || l.f == nil {
		return nil
	}
	f := l.f
	l.f = nil
	uerr := unlockFile(f)
	cerr := f.Close()
	if uerr != nil {
		return uerr
	}
	return cerr
}
