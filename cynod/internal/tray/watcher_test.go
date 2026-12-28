//go:build linux

package tray

import (
	"context"
	"errors"
	"net"
	"path/filepath"
	"testing"
	"time"

	"github.com/godbus/dbus/v5"
	"github.com/stretchr/testify/require"
)

// fakeBus: the bus daemon answers NameHasOwner; the watcher answers the host property. `block` waits for the call's context.
type fakeBus struct {
	owned   bool
	host    any
	propErr error
	block   bool
}

type fakeObj struct {
	dbus.BusObject
	b    fakeBus
	name string
}

func (o fakeObj) CallWithContext(ctx context.Context, method string, _ dbus.Flags, args ...interface{}) *dbus.Call {
	if o.b.block {
		<-ctx.Done()
		return &dbus.Call{Err: ctx.Err()}
	}
	switch {
	case o.name == "org.freedesktop.DBus" && method == "org.freedesktop.DBus.NameHasOwner" && len(args) == 1 && args[0] == watcherName:
		return &dbus.Call{Body: []interface{}{o.b.owned}}
	case o.name == watcherName && method == "org.freedesktop.DBus.Properties.Get" && len(args) == 2 && args[0] == watcherName && args[1] == "IsStatusNotifierHostRegistered":
		if o.b.propErr != nil {
			return &dbus.Call{Err: o.b.propErr}
		}
		return &dbus.Call{Body: []interface{}{dbus.MakeVariant(o.b.host)}}
	}
	return &dbus.Call{Err: errors.New("unexpected call " + method)}
}

func (b fakeBus) Object(dest string, _ dbus.ObjectPath) dbus.BusObject {
	return fakeObj{b: b, name: dest}
}

func TestTrayWatcherPresent(t *testing.T) {
	ok, err := Present(context.Background(), fakeBus{owned: true, host: true})
	require.NoError(t, err)
	require.True(t, ok)

	// The watcher is there but no host registered: no icon can show.
	ok, err = Present(context.Background(), fakeBus{owned: true, host: false})
	require.NoError(t, err)
	require.False(t, ok)
}

func TestTrayWatcherAbsent(t *testing.T) {
	ok, err := Present(context.Background(), fakeBus{owned: false, host: true})
	require.NoError(t, err)
	require.False(t, ok)
}

// A watcher that holds its name but does not answer is unknown, not "no tray".
func TestTrayWatcherSilentIsAnError(t *testing.T) {
	_, err := Present(context.Background(), fakeBus{owned: true, propErr: errors.New("no reply")})
	require.Error(t, err)
	_, err = Present(context.Background(), fakeBus{owned: true, host: "yes"})
	require.Error(t, err)
}

func TestTrayWatcherIsBounded(t *testing.T) {
	old := callTimeout
	callTimeout = 50 * time.Millisecond
	defer func() { callTimeout = old }()
	done := make(chan error, 1)
	go func() { _, err := Present(context.Background(), fakeBus{block: true}); done <- err }()
	select {
	case err := <-done:
		require.Error(t, err)
	case <-time.After(time.Second):
		t.Fatal("Present did not return within 1s")
	}
	ctx, cancel := context.WithCancel(context.Background())
	callTimeout = time.Hour
	go func() { time.Sleep(30 * time.Millisecond); cancel() }()
	go func() { _, err := Present(ctx, fakeBus{block: true}); done <- err }()
	select {
	case err := <-done:
		require.Error(t, err)
	case <-time.After(time.Second):
		t.Fatal("Present did not return within 1s of the cancel")
	}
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
	go func() { _, err := SessionPresent(ctx); done <- err }()
	select {
	case err := <-done:
		require.Error(t, err)
	case <-time.After(3 * time.Second):
		t.Fatal("SessionPresent did not end with its context against a silent bus")
	}
}
