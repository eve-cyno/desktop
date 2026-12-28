//go:build !linux

package portal

import (
	"context"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

type Shortcut struct {
	ID          string `json:"id"`
	Description string `json:"description"`
	Trigger     string `json:"trigger"`
}

type Assigned struct{ ID, Trigger string }

type Handler func(id string, pressed bool)

type Session struct{ Assigned []Assigned }

func (s *Session) Close() {}

func (s *Session) Configure(context.Context) error {
	return apperr.New(apperr.Unsupported, "portal is Linux only")
}

func SessionVersion(context.Context) (uint32, error) {
	return 0, apperr.New(apperr.Unsupported, "portal is Linux only")
}

func Bind(context.Context, context.Context, string, []Shortcut, Handler) (*Session, error) {
	return nil, apperr.New(apperr.Unsupported, "portal is Linux only")
}

func (s *Session) Done() <-chan struct{} { return nil }
