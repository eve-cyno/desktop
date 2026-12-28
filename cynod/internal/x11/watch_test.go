package x11

import (
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestWatcherEmitsOnChange(t *testing.T) {
	a := Snapshot{Windows: []Window{{ID: 1}}, Active: 1}
	b := Snapshot{Windows: []Window{{ID: 1}, {ID: 2}}, Active: 2}
	var calls atomic.Int64
	snap := func() (Snapshot, error) {
		// A, A, B, B, and B on every call after the fourth.
		if calls.Add(1) <= 2 {
			return a, nil
		}
		return b, nil
	}
	var mu sync.Mutex
	var got []Snapshot
	w := NewWatcher(snap, func(s Snapshot) { mu.Lock(); got = append(got, s); mu.Unlock() })
	w.SetInterval(5 * time.Millisecond)
	require.Eventually(t, func() bool { return calls.Load() >= 6 }, 2*time.Second, time.Millisecond)

	w.SetInterval(0)
	n := calls.Load()
	time.Sleep(50 * time.Millisecond)
	require.Equal(t, n, calls.Load(), "no snapshot call after SetInterval(0)")
	mu.Lock()
	defer mu.Unlock()
	require.Equal(t, []Snapshot{a, b}, got)
}

func TestWatcherIntervalReplacedKeepsLast(t *testing.T) {
	a := Snapshot{Active: 1}
	var mu sync.Mutex
	emitted := 0
	w := NewWatcher(func() (Snapshot, error) { return a, nil }, func(Snapshot) { mu.Lock(); emitted++; mu.Unlock() })
	w.SetInterval(5 * time.Millisecond)
	require.Eventually(t, func() bool { mu.Lock(); defer mu.Unlock(); return emitted == 1 }, time.Second, time.Millisecond)
	w.SetInterval(7 * time.Millisecond)
	time.Sleep(40 * time.Millisecond)
	w.Stop()
	mu.Lock()
	defer mu.Unlock()
	require.Equal(t, 1, emitted)
}

func TestFailTracker(t *testing.T) {
	var f failTracker
	log, rec := f.observe(nil)
	require.False(t, log || rec)
	log, rec = f.observe(errors.New("x"))
	require.True(t, log)
	require.False(t, rec)
	log, rec = f.observe(errors.New("x"))
	require.False(t, log || rec, "no repeat while failing")
	log, rec = f.observe(nil)
	require.True(t, rec)
	require.False(t, log)
	log, rec = f.observe(nil)
	require.False(t, log || rec)
}
