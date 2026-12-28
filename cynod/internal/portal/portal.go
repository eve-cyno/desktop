//go:build linux

// Package portal binds global shortcuts through org.freedesktop.portal.GlobalShortcuts, which fires even while a
// Wayland-native app has focus (an X11 key grab does not).
package portal

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"log/slog"
	"sort"
	"sync"
	"time"

	"github.com/godbus/dbus/v5"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

const (
	dest   = "org.freedesktop.portal.Desktop"
	path   = dbus.ObjectPath("/org/freedesktop/portal/desktop")
	ifaceG = "org.freedesktop.portal.GlobalShortcuts"
)

type Shortcut struct {
	ID          string `json:"id"`
	Description string `json:"description"`
	Trigger     string `json:"trigger"`
}

// Assigned is what the portal bound for one shortcut; an empty Trigger means the user left it unassigned.
type Assigned struct{ ID, Trigger string }

// Handler receives each press (pressed true) and release (false) of a bound shortcut.
type Handler func(id string, pressed bool)

// Session is one bound portal session. Close ends it and its D-Bus connection.
type Session struct {
	Assigned []Assigned
	closeFn  func()
	once     sync.Once
	done     chan struct{}
	bus      Bus
	handle   dbus.ObjectPath
}

// Bus is the part of a D-Bus connection the portal calls need: *dbus.Conn satisfies it, the tests bring a fake.
type Bus interface {
	Object(dest string, path dbus.ObjectPath) dbus.BusObject
}

// MinConfigureVersion is the first GlobalShortcuts version that has ConfigureShortcuts.
const MinConfigureVersion = 2

// Version reads the GlobalShortcuts interface version of the desktop portal (0 when the portal does not offer it).
func Version(ctx context.Context, bus Bus) (uint32, error) {
	c, cancel := context.WithTimeout(ctx, callTimeout)
	defer cancel()
	var v dbus.Variant
	if err := bus.Object(dest, path).CallWithContext(c, "org.freedesktop.DBus.Properties.Get", 0, ifaceG, "version").Store(&v); err != nil {
		return 0, err
	}
	n, ok := v.Value().(uint32)
	if !ok {
		return 0, fmt.Errorf("portal version is %T, want uint32", v.Value())
	}
	return n, nil
}

// SessionVersion is Version on a fresh session bus connection.
func SessionVersion(ctx context.Context) (uint32, error) {
	conn, err := dbus.ConnectSessionBus(dbus.WithContext(ctx))
	if err != nil {
		return 0, err
	}
	defer func() { _ = conn.Close() }()
	return Version(ctx, conn)
}

// Configure asks the portal to show its shortcut dialog for the session (ConfigureShortcuts, portal version 2 or later).
// An older portal gives an Unsupported error.
func Configure(ctx context.Context, bus Bus, session dbus.ObjectPath) error {
	ver, err := Version(ctx, bus)
	if err != nil {
		return apperr.New(apperr.Unsupported, "the desktop portal has no shortcut settings")
	}
	if ver < MinConfigureVersion {
		return apperr.New(apperr.Unsupported, "the desktop portal is too old for shortcut settings (version %d)", ver)
	}
	c, cancel := context.WithTimeout(ctx, callTimeout)
	defer cancel()
	return bus.Object(dest, path).CallWithContext(c, ifaceG+".ConfigureShortcuts", 0, session, "", map[string]dbus.Variant{}).Err
}

// Configure shows the portal's dialog for this session.
func (s *Session) Configure(ctx context.Context) error {
	if s == nil || s.bus == nil {
		return apperr.New(apperr.Unsupported, "no bound portal session")
	}
	return Configure(ctx, s.bus, s.handle)
}

// Done is closed when the session has ended.
func (s *Session) Done() <-chan struct{} { return s.done }

func newSession(a []Assigned, bus Bus, handle dbus.ObjectPath, closeFn func()) *Session {
	return &Session{Assigned: a, closeFn: closeFn, done: make(chan struct{}), bus: bus, handle: handle}
}

// Close releases the shortcuts. A shortcut still held at that moment gets a release, so a caller waiting for the key
// to come up is not left waiting. It is safe to call more than once.
func (s *Session) Close() {
	if s == nil {
		return
	}
	s.once.Do(func() {
		if s.closeFn != nil {
			s.closeFn()
		}
		if s.done != nil {
			close(s.done)
		}
	})
}

func token(prefix string) string {
	var b [6]byte
	_, _ = rand.Read(b[:])
	return prefix + hex.EncodeToString(b[:])
}

const (
	sessionIface = "org.freedesktop.portal.Session"
	closeTimeout = 5 * time.Second
)

// closeCall ends a session on the portal's side: Session.Close on its handle, bounded by closeTimeout. The shortcuts it bound are
// the desktop's keys again.
func closeCall(bus Bus, session dbus.ObjectPath) func() {
	return func() {
		c, cancel := context.WithTimeout(context.Background(), closeTimeout)
		defer cancel()
		_ = bus.Object(dest, session).CallWithContext(c, sessionIface+".Close", 0).Err
	}
}

// callTimeout bounds one portal method call (not the user's dialog, which wait covers). A variable so the tests can shorten it.
var callTimeout = 10 * time.Second

// Bind creates a portal session, binds the shortcuts and calls h on each press and release. ctx governs the waits
// (the host's request, which ends when the host is gone); life governs the session once bound: when life ends, the
// session is closed. The portal may assign other triggers than the preferred ones (the user picks in the system
// dialog); Session.Assigned says what was bound, one entry per requested shortcut in request order.
func Bind(ctx, life context.Context, appID string, shortcuts []Shortcut, h Handler) (sess *Session, err error) {
	// The connection lives as long as the session (life), but a request that ends while the connect is still pending aborts it:
	// a frozen session bus daemon never pins the handler.
	connCtx, cancelConn := context.WithCancel(life)
	requestOver := context.AfterFunc(ctx, cancelConn)
	conn, err := dbus.ConnectSessionBus(dbus.WithContext(connCtx))
	if !requestOver() { // the request ended during the connect (AfterFunc ran)
		cancelConn()
		if err == nil {
			_ = conn.Close()
		}
		return nil, ctx.Err()
	}
	if err != nil {
		cancelConn()
		return nil, err
	}
	// The connection stays open only while shortcuts are bound: closed on any error here and when the session ends.
	defer func() {
		if err != nil {
			cancelConn()
			_ = conn.Close()
		}
	}()
	obj := conn.Object(dest, path)
	call := func(o dbus.BusObject, method string, args ...interface{}) *dbus.Call {
		c, cancel := context.WithTimeout(ctx, callTimeout)
		defer cancel()
		return o.CallWithContext(c, method, 0, args...)
	}
	// Apps outside Flatpak/Snap tell the portal their app id first (xdg-desktop-portal >= 1.19).
	if c := call(obj, "org.freedesktop.host.portal.Registry.Register", appID, map[string]dbus.Variant{}); c.Err != nil {
		slog.Warn("portal registry", "err", c.Err)
	}
	for _, m := range [][]dbus.MatchOption{
		{dbus.WithMatchInterface("org.freedesktop.portal.Request"), dbus.WithMatchMember("Response")},
		{dbus.WithMatchInterface(ifaceG), dbus.WithMatchMember("Activated")},
		{dbus.WithMatchInterface(ifaceG), dbus.WithMatchMember("Deactivated")},
		{dbus.WithMatchInterface(sessionIface), dbus.WithMatchMember("Closed")},
	} {
		if err := conn.AddMatchSignal(m...); err != nil {
			return nil, err
		}
	}
	sig := make(chan *dbus.Signal, 32)
	conn.Signal(sig)

	var req dbus.ObjectPath
	if err := call(obj, ifaceG+".CreateSession", map[string]dbus.Variant{
		"handle_token": dbus.MakeVariant(token("evecyno_create_")), "session_handle_token": dbus.MakeVariant(token("evecyno_session_")),
	}).Store(&req); err != nil {
		return nil, fmt.Errorf("CreateSession: %w", err)
	}
	res, err := wait(ctx, sig, req)
	if err != nil {
		return nil, err
	}
	session, err := sessionHandle(res)
	if err != nil {
		return nil, err
	}
	closeSession := closeCall(conn, session)

	type entry struct {
		ID   string
		Opts map[string]dbus.Variant
	}
	list := make([]entry, 0, len(shortcuts))
	for _, s := range shortcuts {
		list = append(list, entry{s.ID, map[string]dbus.Variant{
			"description": dbus.MakeVariant(s.Description), "preferred_trigger": dbus.MakeVariant(s.Trigger)}})
	}
	if err := call(obj, ifaceG+".BindShortcuts", session, list, "", map[string]dbus.Variant{
		"handle_token": dbus.MakeVariant(token("evecyno_bind_"))}).Store(&req); err != nil {
		closeSession()
		return nil, fmt.Errorf("BindShortcuts: %w", err)
	}
	res, err = wait(ctx, sig, req)
	if err != nil {
		closeSession()
		return nil, err
	}

	stop, done := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		pump(stop, sig, session, h)
	}()
	s := newSession(normalizeAssigned(shortcuts, assignedFrom(res)), conn, session, func() {
		close(stop)
		<-done // pump releases any held key before it returns
		closeSession()
		_ = conn.Close()
		cancelConn()
	})
	go func() { // the session's lifetime ending closes it too
		select {
		case <-life.Done():
			s.Close()
		case <-stop:
		case <-done: // the portal closed the session, or the bus went away
			s.Close()
		}
	}()
	return s, nil
}

// pump turns the portal's signals into handler calls until stop closes, the signal channel closes (the bus is gone),
// or the portal closes the session. Whichever way it ends, every key still held gets a release, in sorted id order.
func pump(stop <-chan struct{}, sig <-chan *dbus.Signal, session dbus.ObjectPath, h Handler) {
	held := map[string]bool{}
	defer func() {
		ids := make([]string, 0, len(held))
		for id := range held {
			ids = append(ids, id)
		}
		sort.Strings(ids)
		for _, id := range ids {
			h(id, false)
		}
	}()
	for {
		select {
		case <-stop:
			return
		case s, ok := <-sig:
			if !ok {
				return
			}
			if s == nil {
				continue
			}
			if s.Name == sessionIface+".Closed" {
				if s.Path == session {
					return
				}
				continue
			}
			if len(s.Body) < 2 {
				continue
			}
			if p, ok := s.Body[0].(dbus.ObjectPath); ok && p != session {
				continue
			}
			id, ok := s.Body[1].(string)
			if !ok {
				continue
			}
			switch s.Name {
			case ifaceG + ".Activated":
				held[id] = true
				h(id, true)
			case ifaceG + ".Deactivated":
				delete(held, id)
				h(id, false)
			}
		}
	}
}

// normalizeAssigned returns one entry per requested shortcut, in request order: the portal's trigger, or "" when it
// reported none for that id. Ids the portal reports but nobody requested are dropped.
func normalizeAssigned(requested []Shortcut, got []Assigned) []Assigned {
	by := map[string]string{}
	for _, a := range got {
		by[a.ID] = a.Trigger
	}
	out := make([]Assigned, 0, len(requested))
	for _, r := range requested {
		out = append(out, Assigned{ID: r.ID, Trigger: by[r.ID]})
	}
	return out
}

// assignedFrom reads the shortcuts of a BindShortcuts response (a(sa{sv})). A response without shortcuts, or one of
// an unexpected shape, gives an empty slice.
func assignedFrom(res map[string]dbus.Variant) []Assigned {
	out := []Assigned{}
	v, ok := res["shortcuts"]
	if !ok {
		return out
	}
	trigger := func(opts map[string]dbus.Variant) string {
		if t, ok := opts["trigger_description"]; ok {
			if s, ok := t.Value().(string); ok {
				return s
			}
		}
		return ""
	}
	switch rows := v.Value().(type) {
	case [][]interface{}:
		for _, r := range rows {
			if len(r) < 2 {
				continue
			}
			id, ok := r[0].(string)
			opts, _ := r[1].(map[string]dbus.Variant)
			if ok {
				out = append(out, Assigned{ID: id, Trigger: trigger(opts)})
			}
		}
	default:
		var typed []struct {
			ID   string
			Opts map[string]dbus.Variant
		}
		if err := v.Store(&typed); err == nil {
			for _, r := range typed {
				out = append(out, Assigned{ID: r.ID, Trigger: trigger(r.Opts)})
			}
		}
	}
	return out
}

// sessionHandle extracts the session path from a CreateSession response; a malformed reply is an error, not a panic.
func sessionHandle(res map[string]dbus.Variant) (dbus.ObjectPath, error) {
	v, ok := res["session_handle"]
	if !ok {
		return "", fmt.Errorf("portal CreateSession: no session_handle in response")
	}
	h, ok := v.Value().(string)
	if !ok {
		return "", fmt.Errorf("portal CreateSession: session_handle is %T, want string", v.Value())
	}
	return dbus.ObjectPath(h), nil
}

// wait returns the results of the Request at path req; code 1 means the user cancelled the system dialog.
func wait(ctx context.Context, sig <-chan *dbus.Signal, req dbus.ObjectPath) (map[string]dbus.Variant, error) {
	timeout := time.After(2 * time.Minute) // the user may have to confirm a dialog
	for {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-timeout:
			return nil, fmt.Errorf("portal request %s: no response", req)
		case s, ok := <-sig:
			if !ok {
				return nil, fmt.Errorf("portal request %s: bus connection lost", req)
			}
			if s == nil || s.Path != req || s.Name != "org.freedesktop.portal.Request.Response" || len(s.Body) < 2 {
				continue
			}
			if code, _ := s.Body[0].(uint32); code != 0 {
				return nil, fmt.Errorf("portal request %s: response %d", req, code)
			}
			res, _ := s.Body[1].(map[string]dbus.Variant)
			return res, nil
		}
	}
}
