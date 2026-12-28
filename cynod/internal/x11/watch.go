package x11

import (
	"log/slog"
	"sync"
	"time"
)

// Watcher polls a snapshot function and emits a snapshot after the first poll and whenever it changed. It runs at
// most one poll loop; SetInterval replaces the interval, and 0 stops it.
type Watcher struct {
	snap func() (Snapshot, error)
	emit func(Snapshot)

	mu   sync.Mutex
	stop chan struct{}
	done chan *Snapshot // receives the last emitted snapshot when the loop ends
	last *Snapshot
}

func NewWatcher(snap func() (Snapshot, error), emit func(Snapshot)) *Watcher {
	return &Watcher{snap: snap, emit: emit}
}

// SetInterval starts the poll loop, replaces its interval, or (d <= 0) stops it. Replacing the interval keeps the last
// emitted snapshot, so it does not re-emit an unchanged state; stopping forgets it.
func (w *Watcher) SetInterval(d time.Duration) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.stop != nil {
		close(w.stop)
		w.last = <-w.done
		w.stop, w.done = nil, nil
	}
	if d <= 0 {
		w.last = nil
		return
	}
	w.stop, w.done = make(chan struct{}), make(chan *Snapshot, 1)
	go w.loop(d, w.stop, w.done, w.last)
}

// Stop stops the poll loop; no snapshot call or emit happens after it returns.
func (w *Watcher) Stop() { w.SetInterval(0) }

func (w *Watcher) loop(d time.Duration, stop <-chan struct{}, done chan<- *Snapshot, last *Snapshot) {
	defer func() { done <- last }()
	var fails failTracker
	poll := func() {
		s, err := w.snap()
		if logFail, recovered := fails.observe(err); logFail {
			slog.Warn("window snapshot failing", "err", err)
		} else if recovered {
			slog.Info("window snapshot recovered")
		}
		if err != nil {
			return
		}
		select {
		case <-stop:
			return
		default:
		}
		if last == nil || Changed(*last, s) {
			last = &s
			w.emit(s)
		}
	}
	poll()
	t := time.NewTicker(d)
	defer t.Stop()
	for {
		select {
		case <-stop:
			return
		case <-t.C:
			poll()
		}
	}
}

// failTracker turns a stream of poll results into log events: one when polling starts failing, one when it recovers.
type failTracker struct{ failing bool }

func (f *failTracker) observe(err error) (logFail, recovered bool) {
	switch {
	case err != nil && !f.failing:
		f.failing = true
		return true, false
	case err == nil && f.failing:
		f.failing = false
		return false, true
	}
	return false, false
}
