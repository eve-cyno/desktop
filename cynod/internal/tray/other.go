//go:build !linux

package tray

import (
	"context"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

// SessionPresent is Linux only: elsewhere the host does not ask.
func SessionPresent(context.Context) (bool, error) {
	return false, apperr.New(apperr.Unsupported, "the tray watcher is Linux only")
}
