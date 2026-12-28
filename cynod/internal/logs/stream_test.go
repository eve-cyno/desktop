package logs

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/eve-cyno/desktop/cynod/internal/gamelog"
	"github.com/stretchr/testify/require"
)

// recSink records everything a Stream hands to its Sink, in call order. Mining lines carry the unit count as the
// amount, so a test names an event by that number.
type recSink struct {
	mu     sync.Mutex
	log    []string
	lines  int
	events int
	chunks []int // size of each ReplayEvents call
	rx     []int64
	cutAt  int   // index in log of the (first) cut, -1 before it
	replay []int // amounts of every replayed event
}

func (r *recSink) add(s string) { r.log = append(r.log, s) }

func (r *recSink) Line(l Line) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.lines++
	r.add("line")
}

func (r *recSink) Event(e gamelog.WireEvent) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.events++
	r.add(fmt.Sprintf("event %d", e.Amount))
}

func (r *recSink) ReplayCut(id string, folder int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.cutAt = len(r.log)
	r.add(fmt.Sprintf("cut %s/%d", id, folder))
}

func (r *recSink) ReplayEvents(id string, folder int, evs []gamelog.WireEvent) {
	r.mu.Lock()
	defer r.mu.Unlock()
	amounts := make([]string, 0, len(evs))
	for _, e := range evs {
		amounts = append(amounts, fmt.Sprint(e.Amount))
		r.replay = append(r.replay, e.Amount)
		r.rx = append(r.rx, e.Rx)
	}
	r.chunks = append(r.chunks, len(evs))
	if len(evs) <= 8 {
		r.add(fmt.Sprintf("replay %s/%d %s", id, folder, strings.Join(amounts, ",")))
	} else {
		r.add(fmt.Sprintf("replay %s/%d n=%d", id, folder, len(evs)))
	}
}

func (r *recSink) ReplayEnd(id string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.add("end " + id)
}

func (r *recSink) snapshot() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]string(nil), r.log...)
}

func (r *recSink) counts() (lines, events int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.lines, r.events
}

func (r *recSink) has(s string) bool {
	for _, x := range r.snapshot() {
		if x == s {
			return true
		}
	}
	return false
}

func mineLine(ts int, units int) string {
	return fmt.Sprintf("[ 2026.10.25 18:16:%02d ] (mining) You mined <b>%d</b> units of <b>Veldspar</b>", ts%60, units)
}

func appendRaw(t *testing.T, p string, lines ...string) {
	t.Helper()
	f, err := os.OpenFile(p, os.O_APPEND|os.O_WRONLY, 0)
	require.NoError(t, err)
	_, err = f.WriteString(strings.Join(lines, "\r\n") + "\r\n")
	require.NoError(t, err)
	require.NoError(t, f.Close())
}

var fastStream = tailOptions{FolderPoll: 20 * time.Millisecond, Interval: 10 * time.Millisecond}

func rootsOf(dir string) func() []gamelog.Root {
	return func() []gamelog.Root { return []gamelog.Root{{Path: dir, Gamelogs: true}} }
}

func startStream(t *testing.T, locate func() []gamelog.Root) (*Stream, *recSink) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	sink := &recSink{}
	s := newStream(ctx, locate, sink, fastStream)
	t.Cleanup(func() { s.Set(Want{}); cancel() })
	return s, sink
}

// primed returns once every tailer of the running stream has finished its first poll, so a line appended afterwards
// is live and not part of the starting state.
func primed(t *testing.T, s *Stream) {
	t.Helper()
	s.mu.Lock()
	r := s.run
	s.mu.Unlock()
	require.NotNil(t, r)
	select {
	case <-r.scanned:
	case <-time.After(5 * time.Second):
		t.Fatal("first scan did not finish")
	}
	r.mu.Lock()
	ts := append([]runTailer(nil), r.tailers...)
	r.mu.Unlock()
	for _, rt := range ts {
		require.NoError(t, s.do(context.Background(), rt.t, func([]gamelog.StreamSnap) {}))
	}
}

func eventually(t *testing.T, cond func() bool, msg string) {
	t.Helper()
	require.Eventually(t, cond, 3*time.Second, 5*time.Millisecond, msg)
}

// backToBaseline waits until the goroutine count is at most base; on timeout it fails with the stacks.
func backToBaseline(t *testing.T, base int, d time.Duration) {
	t.Helper()
	for end := time.Now().Add(d); time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
		if runtime.NumGoroutine() <= base {
			return
		}
	}
	buf := make([]byte, 1<<16)
	n := runtime.Stack(buf, true)
	t.Fatalf("goroutines %d > baseline %d\n%s", runtime.NumGoroutine(), base, buf[:n])
}

func TestStreamOffStops(t *testing.T) {
	dir := t.TempDir()
	p := writeGamelog(t, dir, "20261016_120000", 90000001, "Test Pilot")
	s, sink := startStream(t, rootsOf(dir))

	s.Set(Want{Events: true})
	primed(t, s)
	appendRaw(t, p, mineLine(1, 11))
	eventually(t, func() bool { return sink.has("event 11") }, "first event")
	_, ev := sink.counts()
	require.Equal(t, 1, ev)

	s.Set(Want{})
	appendRaw(t, p, mineLine(2, 12))
	time.Sleep(400 * time.Millisecond)
	_, ev = sink.counts()
	require.Equal(t, 1, ev, "nothing arrives while off")

	s.Set(Want{Events: true})
	primed(t, s)
	appendRaw(t, p, mineLine(3, 13))
	eventually(t, func() bool { return sink.has("event 13") }, "event after on again")
	require.False(t, sink.has("event 12"), "a line written while off is not replayed live")
	_, ev = sink.counts()
	require.Equal(t, 2, ev)
}

func TestStreamSetIdempotent(t *testing.T) {
	dir := t.TempDir()
	p := writeGamelog(t, dir, "20261016_120000", 90000001, "Test Pilot")
	s, sink := startStream(t, rootsOf(dir))
	s.Set(Want{Events: true})
	primed(t, s)
	s.Set(Want{Events: true}) // same state: no restart, no second tailer
	s.Set(Want{Events: true, Lines: true})
	require.Equal(t, Want{Lines: true, Events: true}, s.Want())
	appendRaw(t, p, mineLine(1, 21))
	eventually(t, func() bool { return sink.has("event 21") }, "event")
	l, ev := sink.counts()
	time.Sleep(100 * time.Millisecond)
	l2, ev2 := sink.counts()
	require.Equal(t, 1, ev)
	require.Equal(t, l, l2)
	require.Equal(t, ev, ev2)
	s.Set(Want{})
	s.Set(Want{})
	require.Equal(t, Want{}, s.Want())
}

func TestStreamLinesAndEventsApart(t *testing.T) {
	dir := t.TempDir()
	p := writeGamelog(t, dir, "20261016_120000", 90000001, "Test Pilot")
	s, sink := startStream(t, rootsOf(dir))

	s.Set(Want{Lines: true})
	primed(t, s)
	appendRaw(t, p, mineLine(1, 31))
	eventually(t, func() bool { l, _ := sink.counts(); return l == 1 }, "line")
	time.Sleep(100 * time.Millisecond)
	l, ev := sink.counts()
	require.Equal(t, 1, l)
	require.Equal(t, 0, ev, "lines only: no event")

	s.Set(Want{Events: true}) // switch while running: no restart needed
	appendRaw(t, p, mineLine(2, 32))
	eventually(t, func() bool { return sink.has("event 32") }, "event")
	time.Sleep(100 * time.Millisecond)
	l, ev = sink.counts()
	require.Equal(t, 1, l, "events only: no further line")
	require.Equal(t, 1, ev)
}

func TestStreamReplayOrder(t *testing.T) {
	dir := t.TempDir()
	p := writeGamelog(t, dir, "20261016_120000", 90000001, "Test Pilot")
	appendRaw(t, p, mineLine(1, 11), mineLine(2, 12), mineLine(3, 13)) // before start: old, not live
	s, sink := startStream(t, rootsOf(dir))
	s.Set(Want{Events: true})
	primed(t, s)
	appendRaw(t, p, mineLine(4, 14))
	eventually(t, func() bool { return sink.has("event 14") }, "live event L4")

	folders, err := s.Replay("r1")
	require.NoError(t, err)
	require.Equal(t, 1, folders)
	eventually(t, func() bool { return sink.has("end r1") }, "replay end")
	require.Equal(t, []string{"event 14", "cut r1/0", "replay r1/0 11,12,13,14", "end r1"}, sink.snapshot())

	appendRaw(t, p, mineLine(5, 15))
	eventually(t, func() bool { return sink.has("event 15") }, "live after the replay")
	log := sink.snapshot()
	require.Equal(t, "end r1", log[len(log)-2])
	require.Equal(t, "event 15", log[len(log)-1])
}

// Lines arrive while the replay runs: every line is either in the replay or live after the cut, never both and
// never neither.
func TestStreamReplayCutIsExact(t *testing.T) {
	dir := t.TempDir()
	p := writeGamelog(t, dir, "20261016_120000", 90000001, "Test Pilot")
	s, sink := startStream(t, rootsOf(dir))
	sink.cutAt = -1
	s.Set(Want{Events: true})
	primed(t, s)
	const n = 600
	done := make(chan struct{})
	go func() {
		defer close(done)
		for i := 1; i <= n; i += 3 {
			appendRaw(t, p, mineLine(i, i), mineLine(i+1, i+1), mineLine(i+2, i+2))
			time.Sleep(time.Millisecond)
		}
	}()
	time.Sleep(60 * time.Millisecond)
	_, err := s.Replay("cut")
	require.NoError(t, err)
	<-done
	eventually(t, func() bool { return sink.has("end cut") && sink.has(fmt.Sprintf("event %d", n)) }, "replay end and last line")
	sink.mu.Lock()
	defer sink.mu.Unlock()
	require.GreaterOrEqual(t, sink.cutAt, 0)
	inReplay := map[int]bool{}
	for _, a := range sink.replay {
		require.False(t, inReplay[a], "line %d replayed twice", a)
		inReplay[a] = true
	}
	live := map[int]bool{}
	for i, e := range sink.log {
		var a int
		if _, err := fmt.Sscanf(e, "event %d", &a); err == nil && i > sink.cutAt {
			require.False(t, inReplay[a], "line %d is in the replay and live after the cut", a)
			live[a] = true
		}
	}
	require.NotEmpty(t, inReplay, "the cut fell before every line")
	require.NotEmpty(t, live, "the cut fell after every line")
	for a := 1; a <= n; a++ {
		require.True(t, inReplay[a] || live[a], "line %d lost between replay and live", a)
	}
}

func TestStreamReplayChunks(t *testing.T) {
	dir := t.TempDir()
	p := writeGamelog(t, dir, "20261016_120000", 90000001, "Test Pilot")
	lines := make([]string, 0, 1210)
	for i := 0; i < 1203; i++ {
		lines = append(lines, mineLine(i, 100+i%50))
	}
	lines = append(lines, "[ 2026.10.25 18:20:00 ] (notify) something the parser does not know") // never forwarded
	appendRaw(t, p, lines...)
	s, sink := startStream(t, rootsOf(dir))
	s.Set(Want{Events: true})
	_, err := s.Replay("big")
	require.NoError(t, err)
	eventually(t, func() bool { return sink.has("end big") }, "replay end")
	sink.mu.Lock()
	defer sink.mu.Unlock()
	require.Equal(t, []int{500, 500, 203}, sink.chunks)
	require.NotZero(t, sink.rx[0])
	for _, rx := range sink.rx {
		require.Equal(t, sink.rx[0], rx, "one read time for the whole replay")
	}
}

func TestStreamReplayWaitsFirstScan(t *testing.T) {
	dir := t.TempDir()
	p := writeGamelog(t, dir, "20261016_120000", 90000001, "Test Pilot")
	appendRaw(t, p, mineLine(1, 41))
	slow := func() []gamelog.Root {
		time.Sleep(150 * time.Millisecond)
		return rootsOf(dir)()
	}
	s, sink := startStream(t, slow)
	s.Set(Want{Events: true})
	folders, err := s.Replay("w")
	require.NoError(t, err)
	require.Equal(t, 1, folders, "the folder of the first scan is covered")
	eventually(t, func() bool { return sink.has("end w") }, "replay end")
	require.Equal(t, []string{"cut w/0", "replay w/0 41", "end w"}, sink.snapshot())
}

func TestStreamReplayNotStreaming(t *testing.T) {
	dir := t.TempDir()
	writeGamelog(t, dir, "20261016_120000", 90000001, "Test Pilot")
	s, sink := startStream(t, rootsOf(dir))
	_, err := s.Replay("x")
	require.ErrorIs(t, err, ErrNotStreaming)
	s.Set(Want{Events: true})
	s.Set(Want{})
	_, err = s.Replay("x")
	require.ErrorIs(t, err, ErrNotStreaming)
	require.Empty(t, sink.snapshot())
}

func TestStreamReplayNoFolders(t *testing.T) {
	s, sink := startStream(t, func() []gamelog.Root { return nil })
	s.Set(Want{Events: true})
	folders, err := s.Replay("e")
	require.NoError(t, err)
	require.Equal(t, 0, folders)
	eventually(t, func() bool { return sink.has("end e") }, "replay end")
	require.Equal(t, []string{"end e"}, sink.snapshot())
}

func TestStreamCharacters(t *testing.T) {
	dir := t.TempDir()
	gl := filepath.Join(dir, "Gamelogs")
	require.NoError(t, os.MkdirAll(gl, 0o755))
	s, sink := startStream(t, rootsOf(dir))
	s.Set(Want{Events: true})
	primed(t, s)

	// Files that appear after the first scan are read from their first line.
	fixtures := []string{"20261025_181500_90000003.txt", "20261025_190000_90000004.txt"}
	want := map[int64]gamelog.CharStat{}
	for _, f := range fixtures {
		data, err := os.ReadFile(filepath.Join("..", "gamelog", "testdata", "Gamelogs", f))
		require.NoError(t, err)
		require.NoError(t, os.WriteFile(filepath.Join(gl, f), data, 0o644))
		// Expected value: the same lines through Parser and Stats directly.
		st := gamelog.NewStats()
		var id int64
		_, err = fmt.Sscanf(strings.TrimSuffix(f[16:], ".txt"), "%d", &id)
		require.NoError(t, err)
		listener := ""
		for _, l := range strings.Split(string(data), "\n") {
			if strings.HasPrefix(strings.TrimSpace(l), "Listener:") {
				listener = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(l), "Listener:"))
			}
		}
		p := gamelog.NewEnglishParser()
		for _, l := range strings.Split(string(data), "\n") {
			ev, ok := p.ParseAs(l, listener)
			st.Observe(id, listener, ev, ok, 1)
		}
		want[id] = st.List()[0]
	}
	// A third character: three recognised mining lines and one combat line the parser does not know.
	p3 := writeGamelog(t, dir, "20261025_200000", 90000005, "Test Pilot Echo")
	appendRaw(t, p3, mineLine(1, 51), mineLine(2, 52), mineLine(3, 53), "[ 2026.10.25 20:00:09 ] (combat) gibberish nobody knows")

	eventually(t, func() bool {
		for _, c := range s.Characters() {
			if c.CharacterID == 90000005 && c.EventLines == 4 {
				return true
			}
		}
		return false
	}, "third character")
	eventually(t, func() bool { return len(s.Characters()) == 3 }, "three characters")
	_ = sink
	got := map[int64]gamelog.CharStat{}
	for _, c := range s.Characters() {
		got[c.CharacterID] = c
	}
	for id, w := range want {
		g, ok := got[id]
		require.True(t, ok, "character %d missing", id)
		require.True(t, g.Listener == w.Listener, "listener of %d differs from the header", id)
		require.Equal(t, w.EventLines, g.EventLines, "event lines of %d", id)
		require.Equal(t, w.ParsedShare, g.ParsedShare, "share of %d", id)
		require.Positive(t, g.LastLineAt)
	}
	e := got[90000005]
	require.Equal(t, 0.75, e.ParsedShare)
	require.True(t, e.Listener == "Test Pilot Echo")
}

func TestStreamNoLeak(t *testing.T) {
	dir := t.TempDir()
	p := writeGamelog(t, dir, "20261016_120000", 90000001, "Test Pilot")
	appendRaw(t, p, mineLine(1, 61))
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	sink := &recSink{}
	time.Sleep(50 * time.Millisecond)
	base := runtime.NumGoroutine()
	s := newStream(ctx, rootsOf(dir), sink, fastStream)
	s.Set(Want{Events: true, Lines: true})
	primed(t, s)
	_, err := s.Replay("l")
	require.NoError(t, err)
	require.Greater(t, runtime.NumGoroutine(), base)
	s.Set(Want{})
	backToBaseline(t, base, time.Second)
}

func TestStreamParentEndStops(t *testing.T) {
	dir := t.TempDir()
	writeGamelog(t, dir, "20261016_120000", 90000001, "Test Pilot")
	ctx, cancel := context.WithCancel(context.Background())
	sink := &recSink{}
	time.Sleep(50 * time.Millisecond)
	base := runtime.NumGoroutine()
	s := newStream(ctx, rootsOf(dir), sink, fastStream)
	s.Set(Want{Events: true})
	primed(t, s)
	cancel()
	backToBaseline(t, base, time.Second)
	_, err := s.Replay("p")
	require.ErrorIs(t, err, ErrNotStreaming)
	s.Set(Want{Events: true}) // after the parent ended: starts nothing
	require.Equal(t, Want{}, s.Want())
	require.LessOrEqual(t, runtime.NumGoroutine(), base)
}

// Set, Replay and appends from several goroutines at once: no race, no panic, no goroutine left behind.
func TestStreamConcurrent(t *testing.T) {
	dir := t.TempDir()
	p := writeGamelog(t, dir, "20261016_120000", 90000001, "Test Pilot")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	sink := &recSink{}
	time.Sleep(50 * time.Millisecond)
	base := runtime.NumGoroutine()
	s := newStream(ctx, rootsOf(dir), sink, fastStream)
	var wg sync.WaitGroup
	stop := make(chan struct{})
	wg.Add(3)
	go func() {
		defer wg.Done()
		for i := 0; ; i++ {
			select {
			case <-stop:
				return
			default:
			}
			s.Set(Want{Events: i%3 != 0, Lines: i%2 == 0})
			time.Sleep(3 * time.Millisecond)
		}
	}()
	go func() {
		defer wg.Done()
		for i := 0; ; i++ {
			select {
			case <-stop:
				return
			default:
			}
			_, _ = s.Replay(fmt.Sprint("c", i))
			_ = s.Characters()
			_ = s.Want()
			time.Sleep(2 * time.Millisecond)
		}
	}()
	go func() {
		defer wg.Done()
		for i := 0; ; i++ {
			select {
			case <-stop:
				return
			default:
			}
			appendRaw(t, p, mineLine(i, 1+i%90))
			time.Sleep(2 * time.Millisecond)
		}
	}()
	time.Sleep(700 * time.Millisecond)
	close(stop)
	wg.Wait()
	s.Set(Want{})
	backToBaseline(t, base, 2*time.Second)
}
