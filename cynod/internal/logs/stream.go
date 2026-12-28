package logs

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"time"

	"github.com/eve-cyno/desktop/cynod/internal/gamelog"
)

// Want says what the host wants from the stream.
type Want struct {
	Lines  bool `json:"lines"`
	Events bool `json:"events"`
}

// Sink receives a Stream's output. Calls come from several goroutines (one per followed folder, one per replay), so
// an implementation must be safe for concurrent use. Calls for one folder are ordered: the live Line and Event calls
// of a folder and its ReplayCut come from the folder's tailer goroutine, one after the other. A Sink must return
// quickly and must never call Set or Replay on the Stream that feeds it (Set waits for these calls to finish).
type Sink interface {
	Line(Line)
	Event(gamelog.WireEvent)
	// ReplayCut marks the instant the folder's tailer took its offsets: live events of that folder before the cut are
	// already part of the replay, those after it are not.
	ReplayCut(replayID string, folder int)
	ReplayEvents(replayID string, folder int, events []gamelog.WireEvent)
	ReplayEnd(replayID string)
}

const (
	// ReplayChunk is the most events in one ReplayEvents call.
	ReplayChunk = 500
	// ReplayMaxBytes is the most a replay reads of one session file (its last bytes before the cut).
	ReplayMaxBytes = 32 << 20
	// ReplayWait is how long Replay waits for the first folder scan.
	ReplayWait = 5 * time.Second
)

// ErrNotStreaming is returned by Replay when neither lines nor events are wanted.
var ErrNotStreaming = errors.New("not streaming")

const (
	wantLines uint32 = 1 << iota
	wantEvents
)

func (w Want) bits() (b uint32) {
	if w.Lines {
		b |= wantLines
	}
	if w.Events {
		b |= wantEvents
	}
	return b
}

// Stream follows the Gamelogs while someone wants them: raw lines, typed events, or both. One tail run serves both
// wants; it exists only between Set(on) and Set(off).
type Stream struct {
	parent context.Context
	locate func() []gamelog.Root
	sink   Sink
	opts   tailOptions
	parser *gamelog.Parser
	stats  *gamelog.Stats

	want atomic.Uint32 // read by the line handler and by Want without a lock

	mu  sync.Mutex // guards run; held while a run starts or is stopped
	run *run
}

// run is one tail run: the tailers, and the replays that read through them.
type run struct {
	ctx     context.Context
	cancel  context.CancelFunc
	wg      sync.WaitGroup // the tail goroutine and every replay goroutine
	scanned chan struct{}  // closed after the first folder scan

	mu      sync.Mutex
	tailers []runTailer // in folder order
}

type runTailer struct {
	folder int
	t      *gamelog.Tailer
}

// NewStream returns a stopped Stream. locate runs at the first scan and again every FolderPoll while it is on.
// Everything ends with parent.
func NewStream(parent context.Context, locate func() []gamelog.Root, sink Sink) *Stream {
	return newStream(parent, locate, sink, defaultTailOptions())
}

func newStream(parent context.Context, locate func() []gamelog.Root, sink Sink, o tailOptions) *Stream {
	return &Stream{parent: parent, locate: locate, sink: sink, opts: o,
		parser: gamelog.NewEnglishParser(), stats: gamelog.NewStats()}
}

// Want returns what is wanted now.
func (s *Stream) Want() Want {
	b := s.want.Load()
	return Want{Lines: b&wantLines != 0, Events: b&wantEvents != 0}
}

// Set changes what is wanted. Off to on starts one tail run (folders found by its first scan follow from their end,
// so nothing old is delivered); on to off stops it and returns after the run's goroutines have ended, so the Sink gets
// nothing once Set has returned. A change between two on states only switches what the handler delivers. Setting the
// state that is already set does nothing.
func (s *Stream) Set(w Want) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.parent.Err() != nil { // the stream is over: nothing starts again
		w = Want{}
	}
	s.want.Store(w.bits()) // off is stored before the stop, so the handler delivers nothing while the run drains
	if w.bits() == 0 {
		s.stopLocked()
		return
	}
	if s.run != nil {
		return
	}
	r := &run{scanned: make(chan struct{})}
	r.ctx, r.cancel = context.WithCancel(s.parent)
	o := s.opts
	o.OnTailer = func(folder int, t *gamelog.Tailer) {
		r.mu.Lock()
		r.tailers = append(r.tailers, runTailer{folder, t})
		r.mu.Unlock()
	}
	o.OnScanned = func() { close(r.scanned) }
	r.wg.Add(1)
	go func() {
		defer r.wg.Done()
		_ = tailLocate(r.ctx, s.locate, s.handle, o)
	}()
	s.run = r
}

// stopLocked ends the run, if any, and waits for its goroutines. s.mu is held.
func (s *Stream) stopLocked() {
	r := s.run
	if r == nil {
		return
	}
	s.run = nil
	r.cancel()
	r.wg.Wait()
}

// handle is the tailers' line handler.
func (s *Stream) handle(folder int, l Line) {
	ev, ok := s.parser.ParseAs(l.Text, l.Character)
	s.stats.Observe(l.CharacterID, l.Character, ev, ok, l.ReceivedAt)
	w := s.want.Load()
	if w&wantLines != 0 {
		s.sink.Line(l)
	}
	if w&wantEvents != 0 && ok {
		if we, ok := gamelog.ToWire(ev, gamelog.Source{Folder: folder, Listener: l.Character,
			CharacterID: l.CharacterID, Rx: l.ReceivedAt}); ok {
			s.sink.Event(we)
		}
	}
}

// Characters returns the parsed share per character seen since the Stream was made.
func (s *Stream) Characters() []gamelog.CharStat { return s.stats.List() }

// Replay sends the events of the session files already read: for each folder found by the first scan a ReplayCut,
// then the events before the cut in chunks of ReplayChunk, and after all folders a ReplayEnd. It returns the number
// of folders to expect (after the first scan, at most ReplayWait) and does the work on its own goroutine. It returns
// ErrNotStreaming when the stream is off. Folders that appear after the first scan are not part of it: they are read
// from their first line live. When the stream is switched off before the replay ends, no ReplayEnd is sent.
func (s *Stream) Replay(replayID string) (folders int, err error) {
	s.mu.Lock()
	r := s.run
	if r == nil || s.parent.Err() != nil {
		s.mu.Unlock()
		return 0, ErrNotStreaming
	}
	r.wg.Add(1) // under s.mu: Set cannot be inside Wait now
	s.mu.Unlock()

	timer := time.NewTimer(ReplayWait)
	defer timer.Stop()
	select {
	case <-r.scanned:
	case <-timer.C: // go on with the folders found so far
	case <-r.ctx.Done():
		r.wg.Done()
		return 0, ErrNotStreaming
	}
	r.mu.Lock()
	ts := append([]runTailer(nil), r.tailers...)
	r.mu.Unlock()
	go func() {
		defer r.wg.Done()
		s.replay(r, replayID, ts)
	}()
	return len(ts), nil
}

func (s *Stream) replay(r *run, id string, ts []runTailer) {
	rx := time.Now().UnixMilli()
	for _, rt := range ts {
		var snaps []gamelog.StreamSnap
		// The cut and the offsets are taken together on the tailer's goroutine between two polls, so the lines
		// handed to Event before the cut are exactly those inside the offsets. The files are read afterwards, off
		// that goroutine, so a large read does not stall the tailer.
		if err := s.do(r.ctx, rt.t, func(sn []gamelog.StreamSnap) {
			s.sink.ReplayCut(id, rt.folder)
			snaps = sn
		}); err != nil {
			return // the run was stopped
		}
		if !s.replayFolder(r.ctx, id, rt.folder, snaps, rx) {
			return
		}
	}
	if r.ctx.Err() == nil {
		s.sink.ReplayEnd(id)
	}
}

// do is Tailer.Do that waits out a tailer whose goroutine has not entered Run yet. A tailer only leaves Run when the
// run's context ends, so ErrStopped while ctx is alive means "not started yet".
func (s *Stream) do(ctx context.Context, t *gamelog.Tailer, fn func([]gamelog.StreamSnap)) error {
	for {
		err := t.Do(ctx, fn)
		if !errors.Is(err, gamelog.ErrStopped) {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(2 * time.Millisecond):
		}
	}
}

// replayFolder reads the files of one folder up to their cut offsets and sends the events in chunks. It returns false
// when the run ended meanwhile.
func (s *Stream) replayFolder(ctx context.Context, id string, folder int, snaps []gamelog.StreamSnap, rx int64) bool {
	buf := make([]gamelog.WireEvent, 0, ReplayChunk)
	flush := func() {
		if len(buf) > 0 {
			s.sink.ReplayEvents(id, folder, buf)
			buf = make([]gamelog.WireEvent, 0, ReplayChunk) // the Sink may keep the slice
		}
	}
	for _, sn := range snaps {
		if ctx.Err() != nil {
			return false
		}
		lines, err := gamelog.ReadPrefixLines(sn.Path, gamelog.KindGamelog, sn.Offset, ReplayMaxBytes)
		if err != nil {
			continue // the file vanished; the rest of the folder still counts
		}
		for i, l := range lines {
			if i%1024 == 0 && ctx.Err() != nil {
				return false
			}
			ev, ok := s.parser.ParseAs(l, sn.Listener)
			if !ok {
				continue
			}
			we, ok := gamelog.ToWire(ev, gamelog.Source{Folder: folder, Listener: sn.Listener,
				CharacterID: sn.CharacterID, Rx: rx})
			if !ok {
				continue
			}
			buf = append(buf, we)
			if len(buf) == ReplayChunk {
				flush()
			}
		}
	}
	if ctx.Err() != nil {
		return false
	}
	flush()
	return true
}
