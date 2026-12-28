package portal

import (
	"sync"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

// Binder holds cynod's one bound portal session (hotkeys.portalBind, hotkeys.portalUnbind). Bind replaces it: the old session is
// closed first, so its held keys are released. Unbind ends it, so the desktop no longer takes its keys (a session stays bound, and
// KDE keeps eating its chords, until it is closed). A bind that a later Bind or Unbind overtook while it waited for the system
// dialog closes its new session and answers not_permitted. The zero value is ready; the mutex is never held across a portal call or
// a dialog wait. Built on every platform: off Linux, Bind's open fails and Unbind finds nothing.
type Binder struct {
	mu      sync.Mutex
	current *Session
	gen     uint64
}

// Current is the bound session, or nil.
func (b *Binder) Current() *Session {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.current
}

// Bind closes the bound session, then binds a new one with open (portal.Bind) and keeps it, unless a Bind or an Unbind came
// meanwhile. A session that ends by itself (the portal closed it, the bus went, its lifetime ended) is no longer the bound one.
func (b *Binder) Bind(open func() (*Session, error)) (*Session, error) {
	b.mu.Lock()
	b.gen++
	mine := b.gen
	old := b.current
	b.current = nil
	b.mu.Unlock()
	old.Close()
	sess, err := open()
	if err != nil {
		return nil, err
	}
	b.mu.Lock()
	if b.gen != mine {
		b.mu.Unlock()
		sess.Close()
		return nil, apperr.New(apperr.NotPermitted, "superseded by a newer bind or an unbind")
	}
	b.current = sess
	b.mu.Unlock()
	if done := sess.Done(); done != nil {
		go func() {
			<-done
			b.mu.Lock()
			if b.current == sess {
				b.current = nil
			}
			b.mu.Unlock()
		}()
	}
	return sess, nil
}

// Unbind ends the bound session, if there is one, and overtakes a bind still waiting. It reports whether it closed a session;
// without one it changes nothing else.
func (b *Binder) Unbind() bool {
	b.mu.Lock()
	b.gen++
	old := b.current
	b.current = nil
	b.mu.Unlock()
	if old == nil {
		return false
	}
	old.Close()
	return true
}
