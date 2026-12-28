//go:build linux

// Package tray asks the session bus whether a status notifier host (a system tray) is there to show EVE-Cyno's tray icon.
package tray

import (
	"context"
	"fmt"
	"time"

	"github.com/godbus/dbus/v5"
)

// callTimeout bounds each bus call; a variable so the tests can shorten it.
var callTimeout = 10 * time.Second

const (
	watcherName = "org.kde.StatusNotifierWatcher"
	watcherPath = dbus.ObjectPath("/StatusNotifierWatcher")
)

// Bus is the part of a D-Bus connection the watcher check needs: *dbus.Conn satisfies it, the tests bring a fake.
type Bus interface {
	Object(dest string, path dbus.ObjectPath) dbus.BusObject
}

// Present reports whether a status notifier host is registered. False when the watcher name is absent from the bus.
func Present(ctx context.Context, bus Bus) (bool, error) {
	c, cancel := context.WithTimeout(ctx, callTimeout)
	defer cancel()
	var owned bool
	if err := bus.Object("org.freedesktop.DBus", "/org/freedesktop/DBus").CallWithContext(c, "org.freedesktop.DBus.NameHasOwner", 0, watcherName).Store(&owned); err != nil {
		return false, err
	}
	if !owned {
		return false, nil
	}
	var v dbus.Variant
	if err := bus.Object(watcherName, watcherPath).CallWithContext(c, "org.freedesktop.DBus.Properties.Get", 0, watcherName, "IsStatusNotifierHostRegistered").Store(&v); err != nil {
		return false, err // a watcher that holds its name and does not answer: unknown, not "no tray"
	}
	b, ok := v.Value().(bool)
	if !ok {
		return false, fmt.Errorf("IsStatusNotifierHostRegistered is %T, want bool", v.Value())
	}
	return b, nil
}

// SessionPresent is Present on a fresh session bus connection.
func SessionPresent(ctx context.Context) (bool, error) {
	conn, err := dbus.ConnectSessionBus(dbus.WithContext(ctx))
	if err != nil {
		return false, err
	}
	defer func() { _ = conn.Close() }()
	return Present(ctx, conn)
}
