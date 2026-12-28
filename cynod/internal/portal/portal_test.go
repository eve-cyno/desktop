//go:build linux

package portal

import (
	"context"
	"errors"
	"net"
	"path/filepath"
	"testing"
	"time"

	"github.com/godbus/dbus/v5"
	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

func TestSessionHandle(t *testing.T) {
	got, err := sessionHandle(map[string]dbus.Variant{"session_handle": dbus.MakeVariant("/org/x/session/1")})
	require.NoError(t, err)
	require.Equal(t, dbus.ObjectPath("/org/x/session/1"), got)

	_, err = sessionHandle(map[string]dbus.Variant{})
	require.Error(t, err)
	_, err = sessionHandle(nil)
	require.Error(t, err)
	_, err = sessionHandle(map[string]dbus.Variant{"session_handle": dbus.MakeVariant(uint32(7))})
	require.Error(t, err)
}

func TestAssignedFrom(t *testing.T) {
	res := map[string]dbus.Variant{"shortcuts": dbus.MakeVariant([][]interface{}{
		{"p1", map[string]dbus.Variant{"trigger_description": dbus.MakeVariant("Ctrl+Shift+F9")}},
		{"p2", map[string]dbus.Variant{}},
	})}
	require.Equal(t, []Assigned{{ID: "p1", Trigger: "Ctrl+Shift+F9"}, {ID: "p2", Trigger: ""}}, assignedFrom(res))

	// The same shape as a typed struct slice, which godbus produces for a(sa{sv}) in some paths.
	type entry struct {
		ID   string
		Opts map[string]dbus.Variant
	}
	typed := map[string]dbus.Variant{"shortcuts": dbus.MakeVariant([]entry{
		{"p1", map[string]dbus.Variant{"trigger_description": dbus.MakeVariant("F9")}}})}
	require.Equal(t, []Assigned{{ID: "p1", Trigger: "F9"}}, assignedFrom(typed))

	require.Empty(t, assignedFrom(map[string]dbus.Variant{}))
	require.NotNil(t, assignedFrom(nil))
	require.Empty(t, assignedFrom(map[string]dbus.Variant{"shortcuts": dbus.MakeVariant("junk")}))
}

func sigOf(name, id string, session dbus.ObjectPath) *dbus.Signal {
	return &dbus.Signal{Name: name, Path: "/org/freedesktop/portal/desktop", Body: []interface{}{session, id, uint64(1), map[string]dbus.Variant{}}}
}

type rec struct{ events []string }

func (r *rec) h(id string, pressed bool) {
	if pressed {
		r.events = append(r.events, "down:"+id)
	} else {
		r.events = append(r.events, "up:"+id)
	}
}

func runPump(t *testing.T, sigs []*dbus.Signal, closeChan, stopAfter bool) []string {
	t.Helper()
	const sess = dbus.ObjectPath("/s/1")
	ch := make(chan *dbus.Signal, 16)
	stop := make(chan struct{})
	r := &rec{}
	for _, s := range sigs {
		ch <- s
	}
	done := make(chan struct{})
	go func() { pump(stop, ch, sess, r.h); close(done) }()
	time.Sleep(30 * time.Millisecond)
	if closeChan {
		close(ch)
	}
	if stopAfter {
		close(stop)
	}
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("pump did not return")
	}
	return r.events
}

func TestPumpCloseReleasesHeldKeyOnce(t *testing.T) {
	ev := runPump(t, []*dbus.Signal{sigOf(ifaceG+".Activated", "a", "/s/1")}, false, true)
	require.Equal(t, []string{"down:a", "up:a"}, ev)
}

func TestPumpNoSyntheticReleaseAfterDeactivated(t *testing.T) {
	ev := runPump(t, []*dbus.Signal{sigOf(ifaceG+".Activated", "a", "/s/1"), sigOf(ifaceG+".Deactivated", "a", "/s/1")}, false, true)
	require.Equal(t, []string{"down:a", "up:a"}, ev)
}

func TestPumpChannelClosedReturnsAndReleases(t *testing.T) {
	ev := runPump(t, []*dbus.Signal{sigOf(ifaceG+".Activated", "b", "/s/1"), sigOf(ifaceG+".Activated", "a", "/s/1")}, true, false)
	require.Equal(t, []string{"down:b", "down:a", "up:a", "up:b"}, ev)
}

func TestPumpSessionClosedByPortalReleases(t *testing.T) {
	closed := &dbus.Signal{Name: "org.freedesktop.portal.Session.Closed", Path: "/s/1"}
	ev := runPump(t, []*dbus.Signal{sigOf(ifaceG+".Activated", "a", "/s/1"), closed}, false, false)
	require.Equal(t, []string{"down:a", "up:a"}, ev)
}

func TestPumpIgnoresOtherSessions(t *testing.T) {
	ev := runPump(t, []*dbus.Signal{sigOf(ifaceG+".Activated", "a", "/s/other")}, false, true)
	require.Empty(t, ev)
}

func TestNormalizeAssigned(t *testing.T) {
	req := []Shortcut{{ID: "a"}, {ID: "b"}, {ID: "c"}}
	got := []Assigned{{ID: "c", Trigger: "F3"}, {ID: "a", Trigger: "F1"}, {ID: "zz", Trigger: "F9"}}
	require.Equal(t, []Assigned{{"a", "F1"}, {"b", ""}, {"c", "F3"}}, normalizeAssigned(req, got))
}

// fakeObj is a bus object that answers Properties.Get for the version and records ConfigureShortcuts calls. `block` waits for the
// call's context (a portal that never answers).
type fakeObj struct {
	dbus.BusObject
	version any
	propErr error
	block   bool
	calls   *[][]interface{}
}

func (f fakeObj) CallWithContext(ctx context.Context, method string, _ dbus.Flags, args ...interface{}) *dbus.Call {
	if f.block {
		<-ctx.Done()
		return &dbus.Call{Err: ctx.Err()}
	}
	*f.calls = append(*f.calls, append([]interface{}{method}, args...))
	if method == "org.freedesktop.DBus.Properties.Get" {
		if len(args) != 2 || args[0] != ifaceG || args[1] != "version" {
			return &dbus.Call{Err: errors.New("unexpected property")}
		}
		if f.propErr != nil {
			return &dbus.Call{Err: f.propErr}
		}
		return &dbus.Call{Body: []interface{}{dbus.MakeVariant(f.version)}}
	}
	return &dbus.Call{}
}

type fakeBus struct{ obj fakeObj }

func (b fakeBus) Object(string, dbus.ObjectPath) dbus.BusObject { return b.obj }

func methods(calls [][]interface{}) []string {
	var out []string
	for _, c := range calls {
		out = append(out, c[0].(string))
	}
	return out
}

func TestPortalConfigureV2(t *testing.T) {
	var calls [][]interface{}
	bus := fakeBus{fakeObj{version: uint32(2), calls: &calls}}
	v, err := Version(context.Background(), bus)
	require.NoError(t, err)
	require.Equal(t, uint32(2), v)
	require.NoError(t, Configure(context.Background(), bus, "/s/1"))
	require.Equal(t, ifaceG+".ConfigureShortcuts", calls[len(calls)-1][0])
	require.Equal(t, dbus.ObjectPath("/s/1"), calls[len(calls)-1][1])
}

func TestPortalConfigureV1Unsupported(t *testing.T) {
	var calls [][]interface{}
	err := Configure(context.Background(), fakeBus{fakeObj{version: uint32(1), calls: &calls}}, "/s/1")
	var ae *apperr.Error
	require.ErrorAs(t, err, &ae)
	require.Equal(t, apperr.Unsupported, ae.Code)
	require.NotContains(t, methods(calls), ifaceG+".ConfigureShortcuts")

	// A portal without the interface at all is unsupported too, and a session that was never bound has nothing to configure.
	err = Configure(context.Background(), fakeBus{fakeObj{propErr: errors.New("no such interface"), calls: &calls}}, "/s/1")
	require.ErrorAs(t, err, &ae)
	require.Equal(t, apperr.Unsupported, ae.Code)
	require.ErrorAs(t, (*Session)(nil).Configure(context.Background()), &ae)
}

func TestVersionRejectsAWrongType(t *testing.T) {
	var calls [][]interface{}
	_, err := Version(context.Background(), fakeBus{fakeObj{version: "2", calls: &calls}})
	require.Error(t, err)
}

// A portal that never answers must not pin the caller: the read ends with the call timeout, or with the caller's context.
func TestPortalReadsAreBounded(t *testing.T) {
	old := callTimeout
	callTimeout = 50 * time.Millisecond
	defer func() { callTimeout = old }()
	var calls [][]interface{}
	bus := fakeBus{fakeObj{block: true, calls: &calls}}
	within := func(name string, f func() error) {
		t.Helper()
		done := make(chan error, 1)
		go func() { done <- f() }()
		select {
		case err := <-done:
			require.Error(t, err, name)
		case <-time.After(time.Second):
			t.Fatalf("%s did not return within 1s", name)
		}
	}
	within("Version", func() error { _, err := Version(context.Background(), bus); return err })
	within("Configure", func() error { return Configure(context.Background(), bus, "/s/1") })
	ctx, cancel := context.WithCancel(context.Background())
	callTimeout = time.Hour
	go func() { time.Sleep(30 * time.Millisecond); cancel() }()
	within("Version, cancelled", func() error { _, err := Version(ctx, bus); return err })
}

func TestSessionDoneClosesOnceOnClose(t *testing.T) {
	n := 0
	s := newSession(nil, nil, "/s/1", func() { n++ })
	select {
	case <-s.Done():
		t.Fatal("Done is closed before Close")
	default:
	}
	s.Close()
	s.Close()
	select {
	case <-s.Done():
	case <-time.After(time.Second):
		t.Fatal("Done is not closed after Close")
	}
	require.Equal(t, 1, n)
}

// A session bus daemon that accepts and never answers must not pin the probe: the connect ends with the caller's context.
func TestSessionConnectIsBounded(t *testing.T) {
	sock := filepath.Join(t.TempDir(), "bus")
	l, err := net.Listen("unix", sock)
	require.NoError(t, err)
	defer l.Close()
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			defer c.Close()
		}
	}()
	t.Setenv("DBUS_SESSION_BUS_ADDRESS", "unix:path="+sock)
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	done := make(chan error, 1)
	go func() { _, err := SessionVersion(ctx); done <- err }()
	select {
	case err := <-done:
		require.Error(t, err)
	case <-time.After(3 * time.Second):
		t.Fatal("SessionVersion did not end with its context against a silent bus")
	}
}

// Bind against a daemon that accepts and never answers ends with the request's context, and does not wait for the session's.
func TestBindConnectIsBounded(t *testing.T) {
	sock := filepath.Join(t.TempDir(), "bus")
	l, err := net.Listen("unix", sock)
	require.NoError(t, err)
	defer l.Close()
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			defer c.Close()
		}
	}()
	t.Setenv("DBUS_SESSION_BUS_ADDRESS", "unix:path="+sock)
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	done := make(chan error, 1)
	go func() { _, err := Bind(ctx, context.Background(), "app", nil, func(string, bool) {}); done <- err }()
	select {
	case err := <-done:
		require.Error(t, err)
	case <-time.After(3 * time.Second):
		t.Fatal("Bind did not end with the request's context against a silent bus")
	}
}

// recBus records "<path> <method>" for every call, so a test sees which object a call went to.
type recBus struct{ calls *[]string }

func (b recBus) Object(_ string, p dbus.ObjectPath) dbus.BusObject {
	return recObj{path: p, calls: b.calls}
}

type recObj struct {
	dbus.BusObject
	path  dbus.ObjectPath
	calls *[]string
}

func (o recObj) CallWithContext(_ context.Context, method string, _ dbus.Flags, _ ...interface{}) *dbus.Call {
	*o.calls = append(*o.calls, string(o.path)+" "+method)
	return &dbus.Call{}
}

// bound is a session as Bind makes it (its close ends the portal session on the bus), counting its closes.
func bound(bus Bus, handle dbus.ObjectPath, closes *int) func() (*Session, error) {
	return func() (*Session, error) {
		end := closeCall(bus, handle)
		return newSession([]Assigned{{ID: "p/x", Trigger: "KP_5"}}, bus, handle, func() { *closes++; end() }), nil
	}
}

// An unbind ends the bound session: its keys are released, the portal's Session.Close goes to that session's handle, and
// nothing is bound any more.
func TestUnbind_ClosesSession(t *testing.T) {
	var calls []string
	bus := recBus{&calls}
	var b Binder
	closes := 0
	sess, err := b.Bind(bound(bus, "/org/freedesktop/portal/desktop/session/1_1/evecyno_session_a", &closes))
	require.NoError(t, err)
	require.Same(t, sess, b.Current())
	require.True(t, b.Unbind(), "a bound session was ended")
	require.Nil(t, b.Current())
	select {
	case <-sess.Done():
	default:
		t.Fatal("the session is still open after Unbind")
	}
	require.Equal(t, 1, closes)
	require.Equal(t, []string{"/org/freedesktop/portal/desktop/session/1_1/evecyno_session_a " + sessionIface + ".Close"}, calls)
}

// A second unbind, and one with nothing bound, change nothing; a bind after an unbind is the bound session again.
func TestUnbind_Twice(t *testing.T) {
	var calls []string
	bus := recBus{&calls}
	var b Binder
	require.False(t, b.Unbind(), "nothing bound: a no-op")
	closes := 0
	_, err := b.Bind(bound(bus, "/s/1", &closes))
	require.NoError(t, err)
	require.True(t, b.Unbind())
	require.False(t, b.Unbind())
	require.Equal(t, 1, closes)
	require.Len(t, calls, 1, "Session.Close went out once")
	again, err := b.Bind(bound(bus, "/s/2", &closes))
	require.NoError(t, err)
	require.Same(t, again, b.Current())
	require.Equal(t, 1, closes, "the new bind closed nothing: the old session was gone")
}

// A bind still waiting for the system dialog when an unbind comes is overtaken: its session is closed when it arrives, not kept.
func TestUnbind_OvertakesAPendingBind(t *testing.T) {
	var calls []string
	bus := recBus{&calls}
	var b Binder
	entered, release := make(chan struct{}), make(chan struct{})
	closes := 0
	res := make(chan error, 1)
	go func() {
		_, err := b.Bind(func() (*Session, error) {
			close(entered)
			<-release
			return bound(bus, "/s/3", &closes)()
		})
		res <- err
	}()
	<-entered
	require.False(t, b.Unbind(), "nothing bound yet")
	close(release)
	err := <-res
	var ae *apperr.Error
	require.ErrorAs(t, err, &ae)
	require.Equal(t, apperr.NotPermitted, ae.Code)
	require.Equal(t, 1, closes)
	require.Nil(t, b.Current())
}

// A bind replaces the bound session (closed first); a session the portal ended is not the bound one any more.
func TestBinder_ReplacesAndForgetsEnded(t *testing.T) {
	var calls []string
	bus := recBus{&calls}
	var b Binder
	first, second := 0, 0
	s1, err := b.Bind(bound(bus, "/s/1", &first))
	require.NoError(t, err)
	s2, err := b.Bind(bound(bus, "/s/2", &second))
	require.NoError(t, err)
	require.Equal(t, 1, first)
	require.Same(t, s2, b.Current())
	select {
	case <-s1.Done():
	default:
		t.Fatal("the replaced session is still open")
	}
	s2.Close() // the portal or the session's lifetime ended it
	require.Eventually(t, func() bool { return b.Current() == nil }, time.Second, 5*time.Millisecond)
	require.Equal(t, []string{"/s/1 " + sessionIface + ".Close", "/s/2 " + sessionIface + ".Close"}, calls)
}
