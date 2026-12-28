package gamelog

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"slices"
	"sort"
	"sync"
	"time"
)

// ErrStopped is returned by Tailer.Do when Run is not running.
var ErrStopped = errors.New("gamelog: tailer not running")

// DefaultPollInterval is used when TailOptions.Interval is zero. Polling is
// deliberate: change notifications are unreliable on Windows and OneDrive.
const DefaultPollInterval = 500 * time.Millisecond

const (
	maxReadPerPoll = 4 << 20
	// maxPendingLine bounds what waits for a line end. No client writes a line this long; past it the bytes are dropped,
	// and what follows the next line end is read as usual.
	maxPendingLine = 1 << 20
	maxHeaderTries = 20
)

// Line is one decoded log line with the character it belongs to.
type Line struct {
	CharacterID int64
	Character   string // Listener name; empty when the header has none
	Channel     string // chatlogs only: from the file name
	ChannelName string // chatlogs only: from the file's header; empty when it could not be read
	File        string
	Kind        FileKind
	Text        string
}

// TailOptions configures a Tailer.
type TailOptions struct {
	// Interval between polls; zero means DefaultPollInterval.
	Interval time.Duration
	// FromStart reads files that exist at start-up from their first byte
	// instead of from the current end of file. Files that appear later (new
	// sessions) are always read from their start.
	FromStart bool
	// ListEvery lists the folder at most this often; between listings the
	// known files are read on every poll. Zero lists on every poll.
	ListEvery time.Duration
	// Want chooses the files to follow, by name, between the listing and the
	// choice of the newest per character. A file it refuses is never opened.
	// Nil follows all. It cannot change while Run runs: a file wanted late
	// would be read from its first byte.
	Want func(LogFile) bool
	// Logger receives debug and warning messages; nil discards them.
	Logger *slog.Logger
}

// Tailer follows the newest log file of each character in one directory.
type Tailer struct {
	dir     string
	kind    FileKind
	opts    TailOptions
	log     *slog.Logger
	streams map[streamKey]*stream
	primed  bool

	// list is a test seam; ListFiles by default.
	list     func(dir string, kind FileKind) ([]LogFile, error)
	lastList time.Time
	cached   []LogFile

	mu      sync.Mutex
	running bool
	stopped chan struct{}
	reqs    chan doReq
}

type doReq struct {
	fn   func([]StreamSnap)
	done chan struct{}
}

// StreamSnap is the read position of one followed file. Offset counts only
// the complete lines already handed to the line handler.
type StreamSnap struct {
	CharacterID int64
	Listener    string
	Channel     string // chatlogs only
	Path        string
	Offset      int64
}

type stream struct {
	file        LogFile
	name        string
	channelName string // from the header
	tries       int
	offset      int64
	pending     []byte
}

// NewTailer creates a Tailer for dir (a Gamelogs or Chatlogs folder).
func NewTailer(dir string, kind FileKind, opts TailOptions) *Tailer {
	if opts.Interval <= 0 {
		opts.Interval = DefaultPollInterval
	}
	lg := opts.Logger
	if lg == nil {
		lg = slog.New(slog.DiscardHandler)
	}
	return &Tailer{dir: dir, kind: kind, opts: opts, log: lg, streams: map[streamKey]*stream{},
		list: ListFiles, reqs: make(chan doReq)}
}

// Run polls until ctx is cancelled, calling handle for every new line, and
// returns nil on cancellation. It starts no goroutines. handle must not block
// for long, or polling stalls.
func (t *Tailer) Run(ctx context.Context, handle func(Line)) error {
	ticker := time.NewTicker(t.opts.Interval)
	defer ticker.Stop()
	stopped := make(chan struct{})
	t.mu.Lock()
	t.running, t.stopped = true, stopped
	t.mu.Unlock()
	defer func() {
		t.mu.Lock()
		t.running = false
		t.mu.Unlock()
		close(stopped)
	}()
	for {
		t.poll(handle)
	wait:
		select {
		case <-ctx.Done():
			return nil
		case req := <-t.reqs:
			req.fn(t.snapshot())
			close(req.done)
			goto wait
		case <-ticker.C:
		}
	}
}

// Do runs fn on Run's goroutine between two polls, never before the first
// poll. It returns ErrStopped when Run is not running, or ctx.Err().
func (t *Tailer) Do(ctx context.Context, fn func(snaps []StreamSnap)) error {
	t.mu.Lock()
	running, stopped := t.running, t.stopped
	t.mu.Unlock()
	if !running {
		return ErrStopped
	}
	req := doReq{fn: fn, done: make(chan struct{})}
	select {
	case t.reqs <- req:
		<-req.done // Run executes fn synchronously once it has taken the request
		return nil
	case <-stopped:
		return ErrStopped
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (t *Tailer) snapshot() []StreamSnap {
	out := make([]StreamSnap, 0, len(t.streams))
	for _, st := range t.streams {
		out = append(out, StreamSnap{
			CharacterID: st.file.CharacterID,
			Listener:    st.name,
			Channel:     st.file.Channel,
			Path:        st.file.Path,
			Offset:      st.offset - int64(len(st.pending)),
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Path < out[j].Path })
	return out
}

func (t *Tailer) poll(handle func(Line)) {
	var newest []LogFile
	if t.opts.ListEvery > 0 && t.cached != nil && time.Since(t.lastList) < t.opts.ListEvery {
		newest = t.cached
	} else {
		files, err := t.list(t.dir, t.kind)
		if err != nil {
			// The folder may not exist yet (client never started); keep waiting.
			t.log.Debug("gamelog: list failed", "dir", t.dir, "err", err)
			return
		}
		if t.opts.Want != nil {
			files = slices.DeleteFunc(files, func(f LogFile) bool { return !t.opts.Want(f) })
		}
		newest = NewestPerCharacter(files)
		sort.Slice(newest, func(i, j int) bool { return newest[i].Path < newest[j].Path })
		if newest == nil {
			newest = []LogFile{}
		}
		t.cached, t.lastList = newest, time.Now()
	}
	unsized := false
	for _, lf := range newest {
		key := streamKey{lf.CharacterID, lf.Channel}
		st := t.streams[key]
		switch {
		case st == nil:
			st = &stream{file: lf}
			if !t.primed && !t.opts.FromStart {
				size, err := fileSize(lf.Path)
				if err != nil {
					unsized = true // stay unprimed: a later poll must not take it for a new file and read it from byte 0
					continue
				}
				// Keep UTF-16 alignment.
				st.offset = size - size%2
				if t.kind == KindGamelog {
					st.offset = size
				}
			}
			t.streams[key] = st
		case lf.Started.After(st.file.Started):
			// Rotation: finish the old file, then follow the new one from byte 0.
			t.read(st, handle)
			t.log.Debug("gamelog: rotated", "character", lf.CharacterID, "to", lf.Path)
			st = &stream{file: lf, name: st.name}
			t.streams[key] = st
		}
		t.read(st, handle)
	}
	// Streams whose file vanished from the listing: reading resets them, so a
	// file recreated under the same name is read from its start.
	present := map[streamKey]bool{}
	for _, lf := range newest {
		present[streamKey{lf.CharacterID, lf.Channel}] = true
	}
	for key, st := range t.streams {
		if !present[key] {
			t.read(st, handle)
		}
	}
	t.primed = !unsized
}

func fileSize(path string) (int64, error) {
	f, err := openShared(path)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return 0, err
	}
	return fi.Size(), nil
}

// capPending drops an unfinished line past maxPendingLine. An odd last byte stays, to keep UTF-16 alignment.
func capPending(p []byte) []byte {
	if len(p) <= maxPendingLine {
		return p
	}
	return append([]byte(nil), p[len(p)&^1:]...)
}

// read emits the new complete lines of st.
func (t *Tailer) read(st *stream, handle func(Line)) {
	f, err := openShared(st.file.Path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			// Deleted: if the same name comes back it is a fresh file.
			st.offset, st.pending = 0, nil
		} else {
			// Locked mid-sync or similar: skip this poll.
			t.log.Debug("gamelog: open failed", "file", st.file.Path, "err", err)
		}
		return
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return
	}
	if fi.Size() < st.offset {
		t.log.Debug("gamelog: truncated", "file", st.file.Path)
		st.offset, st.pending = 0, nil
	}
	remaining := fi.Size() - st.offset
	if remaining <= 0 {
		return
	}
	if remaining > maxReadPerPoll {
		remaining = maxReadPerPoll
	}
	buf := make([]byte, remaining)
	n, err := f.ReadAt(buf, st.offset)
	if err != nil && !errors.Is(err, io.EOF) {
		t.log.Debug("gamelog: read failed", "file", st.file.Path, "err", err)
	}
	st.offset += int64(n)
	st.pending = append(st.pending, buf[:n]...)
	lines, consumed := splitLines(st.pending, t.kind)
	st.pending = capPending(append([]byte(nil), st.pending[consumed:]...))

	needChannel := t.kind == KindChatlog && st.channelName == ""
	if (st.name == "" || needChannel) && st.tries < maxHeaderTries {
		st.tries++
		if h, err := ReadHeader(st.file.Path, t.kind); err == nil {
			if st.name == "" {
				st.name = h.Listener
			}
			st.channelName = h.ChannelName
		}
	}
	for _, l := range lines {
		handle(Line{
			CharacterID: st.file.CharacterID,
			Character:   st.name,
			Channel:     st.file.Channel,
			ChannelName: st.channelName,
			File:        st.file.Path,
			Kind:        t.kind,
			Text:        l,
		})
	}
}
