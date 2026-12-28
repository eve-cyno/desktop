package gamelog

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

type collector struct {
	mu    sync.Mutex
	lines []Line
}

func (c *collector) add(l Line) {
	c.mu.Lock()
	c.lines = append(c.lines, l)
	c.mu.Unlock()
}

func (c *collector) texts() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]string, len(c.lines))
	for i, l := range c.lines {
		out[i] = l.Text
	}
	return out
}

// startTailer runs a tailer until the test ends and checks that Run returns.
func startTailer(t *testing.T, dir string, kind FileKind, opts TailOptions) *collector {
	t.Helper()
	before := runtime.NumGoroutine()
	opts.Interval = 10 * time.Millisecond
	c := &collector{}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- NewTailer(dir, kind, opts).Run(ctx, c.add) }()
	t.Cleanup(func() {
		cancel()
		select {
		case err := <-done:
			require.NoError(t, err)
		case <-time.After(2 * time.Second):
			t.Fatal("tailer did not stop after cancel")
		}
		// Not require.Eventually: it runs its condition in a goroutine itself.
		deadline := time.Now().Add(2 * time.Second)
		for runtime.NumGoroutine() > before && time.Now().Before(deadline) {
			time.Sleep(10 * time.Millisecond)
		}
		require.LessOrEqual(t, runtime.NumGoroutine(), before, "goroutine leak")
	})
	return c
}

func appendTo(t *testing.T, path string, data []byte) {
	t.Helper()
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	require.NoError(t, err)
	_, err = f.Write(data)
	require.NoError(t, err)
	require.NoError(t, f.Close())
}

func waitTexts(t *testing.T, c *collector, want ...string) {
	t.Helper()
	require.Eventually(t, func() bool {
		got := c.texts()
		if len(got) != len(want) {
			return false
		}
		for i := range got {
			if got[i] != want[i] {
				return false
			}
		}
		return true
	}, 3*time.Second, 10*time.Millisecond, "got %v want %v", c.texts(), want)
}

const hdr = "------\n  Gamelog\n  Listener: Test Pilot Alpha\n  Session Started: 2026.08.28 10:00:00\n------\n"

func TestTailStartsAtEndAndHandlesPartialLines(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "20260828_100000_1.txt")
	appendTo(t, path, []byte(hdr+"old line\n"))
	c := startTailer(t, dir, KindGamelog, TailOptions{})
	time.Sleep(60 * time.Millisecond)
	require.Empty(t, c.texts(), "existing content is skipped by default")

	appendTo(t, path, []byte("first\nsec"))
	waitTexts(t, c, "first")
	appendTo(t, path, []byte("ond\r\n"))
	waitTexts(t, c, "first", "second")

	c.mu.Lock()
	defer c.mu.Unlock()
	require.Equal(t, int64(1), c.lines[0].CharacterID)
	require.Equal(t, "Test Pilot Alpha", c.lines[0].Character)
	require.Equal(t, path, c.lines[0].File)
}

func TestTailFromStart(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "20260828_100000_1.txt")
	appendTo(t, path, []byte("a\nb\n"))
	c := startTailer(t, dir, KindGamelog, TailOptions{FromStart: true})
	waitTexts(t, c, "a", "b")
}

func TestTailRotationToNewSessionFile(t *testing.T) {
	dir := t.TempDir()
	old := filepath.Join(dir, "20260828_100000_1.txt")
	appendTo(t, old, []byte("x\n"))
	c := startTailer(t, dir, KindGamelog, TailOptions{})
	time.Sleep(60 * time.Millisecond)

	appendTo(t, old, []byte("tail of old\n"))
	next := filepath.Join(dir, "20260828_110000_1.txt")
	appendTo(t, next, []byte("head of new\nmore\n"))
	waitTexts(t, c, "tail of old", "head of new", "more")

	appendTo(t, old, []byte("ignored late write\n"))
	appendTo(t, next, []byte("more2\n"))
	waitTexts(t, c, "tail of old", "head of new", "more", "more2")
}

func TestTailNewCharacterAppearsLater(t *testing.T) {
	dir := t.TempDir()
	c := startTailer(t, dir, KindGamelog, TailOptions{})
	time.Sleep(40 * time.Millisecond)
	appendTo(t, filepath.Join(dir, "20260828_100000_7.txt"), []byte("hello\n"))
	waitTexts(t, c, "hello")
}

func TestTailTruncation(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "20260828_100000_1.txt")
	appendTo(t, path, []byte("aaaaaaaaaaaaaaaa\n"))
	c := startTailer(t, dir, KindGamelog, TailOptions{})
	time.Sleep(60 * time.Millisecond)
	require.NoError(t, os.WriteFile(path, []byte("new\n"), 0o600))
	waitTexts(t, c, "new")
}

func TestTailDeletedFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "20260828_100000_1.txt")
	appendTo(t, path, []byte("x\n"))
	c := startTailer(t, dir, KindGamelog, TailOptions{})
	time.Sleep(60 * time.Millisecond)
	require.NoError(t, os.Remove(path))
	time.Sleep(60 * time.Millisecond)
	// A recreated file with the same name is picked up (as a truncation).
	appendTo(t, path, []byte("again\n"))
	waitTexts(t, c, "again")
}

func TestTailMissingDirThenCreated(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "Gamelogs")
	c := startTailer(t, dir, KindGamelog, TailOptions{FromStart: true})
	time.Sleep(40 * time.Millisecond)
	require.NoError(t, os.Mkdir(dir, 0o700))
	appendTo(t, filepath.Join(dir, "20260828_100000_1.txt"), []byte("late\n"))
	waitTexts(t, c, "late")
}

func TestTailUTF16ChatlogWithPerLineBOM(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "Local_20260828_100000_1.txt")
	appendTo(t, path, utf16le("\r\n  Listener: Test Pilot Alpha\r\n", true))
	c := startTailer(t, dir, KindChatlog, TailOptions{})
	time.Sleep(60 * time.Millisecond)

	appendTo(t, path, utf16le("[ 2026.08.28 10:00:05 ] Test Pilot Bravo > o7\r\n", true))
	whole := utf16le("[ 2026.08.28 10:00:09 ] EVE System > Channel changed to Local : Testsystem\r\n", true)
	appendTo(t, path, whole[:21]) // split mid-character-pair is impossible, but mid-line and odd-length is
	time.Sleep(40 * time.Millisecond)
	appendTo(t, path, whole[21:])
	waitTexts(t, c,
		"[ 2026.08.28 10:00:05 ] Test Pilot Bravo > o7",
		"[ 2026.08.28 10:00:09 ] EVE System > Channel changed to Local : Testsystem")
	c.mu.Lock()
	defer c.mu.Unlock()
	require.Equal(t, "Local", c.lines[0].Channel)
	require.Equal(t, KindChatlog, c.lines[0].Kind)
}

func TestTailListThrottle(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "20260828_100000_1.txt")
	appendTo(t, path, []byte(hdr))

	var calls atomic.Int64
	tl := NewTailer(dir, KindGamelog, TailOptions{Interval: 10 * time.Millisecond, ListEvery: 200 * time.Millisecond})
	tl.list = func(d string, k FileKind) ([]LogFile, error) {
		calls.Add(1)
		return ListFiles(d, k)
	}
	c := &collector{}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- tl.Run(ctx, c.add) }()

	time.Sleep(100 * time.Millisecond) // known file, past the first list
	appendTo(t, path, []byte("fresh\n"))
	waitTexts(t, c, "fresh")
	time.Sleep(400 * time.Millisecond)
	cancel()
	require.NoError(t, <-done)
	require.LessOrEqual(t, calls.Load(), int64(4))
	require.GreaterOrEqual(t, calls.Load(), int64(2))
}

func TestTailListThrottleLineLatency(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "20260828_100000_1.txt")
	appendTo(t, path, []byte(hdr))
	c := startTailer(t, dir, KindGamelog, TailOptions{ListEvery: time.Hour})
	time.Sleep(60 * time.Millisecond)
	appendTo(t, path, []byte("quick\n"))
	require.Eventually(t, func() bool { return len(c.texts()) == 1 }, 50*time.Millisecond+30*time.Millisecond, 5*time.Millisecond)
}

func TestTailDoSnapshot(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "20260828_100000_1.txt")
	appendTo(t, path, []byte(hdr))
	tl := NewTailer(dir, KindGamelog, TailOptions{Interval: 10 * time.Millisecond})
	c := &collector{}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- tl.Run(ctx, c.add) }()
	defer func() { cancel(); <-done }()

	time.Sleep(60 * time.Millisecond)
	appendTo(t, path, []byte("A\nB\nC"))
	waitTexts(t, c, "A", "B")

	var got []StreamSnap
	runs := 0
	require.NoError(t, tl.Do(ctx, func(s []StreamSnap) { runs++; got = s }))
	require.Equal(t, 1, runs)
	require.Equal(t, []StreamSnap{{
		CharacterID: 1, Listener: "Test Pilot Alpha", Path: path, Offset: int64(len(hdr + "A\nB\n")),
	}}, got)
}

func TestTailDoNotRunning(t *testing.T) {
	tl := NewTailer(t.TempDir(), KindGamelog, TailOptions{})
	require.ErrorIs(t, tl.Do(context.Background(), func([]StreamSnap) { t.Fatal("must not run") }), ErrStopped)

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- tl.Run(ctx, func(Line) {}) }()
	require.Eventually(t, func() bool { // Run may not have started yet
		return tl.Do(context.Background(), func([]StreamSnap) {}) == nil
	}, 2*time.Second, 5*time.Millisecond)
	cancel()
	require.NoError(t, <-done)
	require.ErrorIs(t, tl.Do(context.Background(), func([]StreamSnap) { t.Fatal("must not run") }), ErrStopped)
}

func TestReadPrefixLines(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "g.txt")
	content := "alpha\nbravo\ncharlie\ndelta\n"
	appendTo(t, path, []byte(content))

	got, err := ReadPrefixLines(path, KindGamelog, int64(len(content)), 1<<20)
	require.NoError(t, err)
	require.Equal(t, []string{"alpha", "bravo", "charlie", "delta"}, got)

	// window starts inside "bravo": partial line dropped
	got, err = ReadPrefixLines(path, KindGamelog, int64(len("alpha\nbravo\ncharlie\n")), int64(len("ravo\ncharlie\n")))
	require.NoError(t, err)
	require.Equal(t, []string{"charlie"}, got)

	// window starts exactly at a line start
	got, err = ReadPrefixLines(path, KindGamelog, int64(len("alpha\nbravo\ncharlie\n")), int64(len("bravo\ncharlie\n")))
	require.NoError(t, err)
	require.Equal(t, []string{"bravo", "charlie"}, got)

	// n past EOF reads to EOF
	got, err = ReadPrefixLines(path, KindGamelog, 9999, 1<<20)
	require.NoError(t, err)
	require.Equal(t, []string{"alpha", "bravo", "charlie", "delta"}, got)

	// partial last line inside the window is not returned
	got, err = ReadPrefixLines(path, KindGamelog, int64(len("alpha\nbra")), 1<<20)
	require.NoError(t, err)
	require.Equal(t, []string{"alpha"}, got)
}

func TestReadPrefixLinesUTF16(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "Local_20260828_100000_1.txt")
	var data []byte
	l1 := utf16le("first line\r\n", true)
	l2 := utf16le("second line\r\n", true)
	l3 := utf16le("third line\r\n", true)
	for _, l := range [][]byte{l1, l2, l3} {
		data = append(data, l...)
	}
	appendTo(t, path, data)

	got, err := ReadPrefixLines(path, KindChatlog, int64(len(data)), 1<<20)
	require.NoError(t, err)
	require.Equal(t, []string{"first line", "second line", "third line"}, got)

	// odd window start, inside the second line: alignment kept, partial line dropped
	got, err = ReadPrefixLines(path, KindChatlog, int64(len(data)), int64(len(l3)+len(l2)/2+1))
	require.NoError(t, err)
	require.Equal(t, []string{"third line"}, got)

	// odd n rounds down to a code unit
	got, err = ReadPrefixLines(path, KindChatlog, int64(len(l1)+len(l2))+1, 1<<20)
	require.NoError(t, err)
	require.Equal(t, []string{"first line", "second line"}, got)
}

func TestTailerWantFilter(t *testing.T) {
	dir := t.TempDir()
	wanted := filepath.Join(dir, "Test Intel_20260828_100000_90000001.txt")
	other := filepath.Join(dir, "Corp_20260828_100000_90000001.txt")
	head := func(name string) []byte {
		return utf16le("\r\n  Channel Name:    "+name+"\r\n  Listener:        Test Pilot Alpha\r\n", true)
	}
	appendTo(t, wanted, head("Test Intel"))
	appendTo(t, other, head("Corp"))
	seen := map[string]bool{}
	var mu sync.Mutex
	c := startTailer(t, dir, KindChatlog, TailOptions{Want: func(f LogFile) bool {
		mu.Lock()
		defer mu.Unlock()
		seen[f.Channel] = true
		return f.Channel == "Test Intel"
	}})
	time.Sleep(60 * time.Millisecond)
	appendTo(t, other, utf16le("[ 2026.08.28 10:00:05 ] Test Pilot Bravo > not for you\r\n", true))
	appendTo(t, wanted, utf16le("[ 2026.08.28 10:00:06 ] Test Pilot Bravo > G95F-H clr\r\n", true))
	waitTexts(t, c, "[ 2026.08.28 10:00:06 ] Test Pilot Bravo > G95F-H clr")
	time.Sleep(40 * time.Millisecond)
	c.mu.Lock()
	defer c.mu.Unlock()
	require.Len(t, c.lines, 1)
	require.Equal(t, "Test Intel", c.lines[0].Channel)
	require.Equal(t, "Test Intel", c.lines[0].ChannelName, "the header's name rides on the line")
	mu.Lock()
	defer mu.Unlock()
	require.True(t, seen["Corp"], "the filter sees every file")
}

func TestTailRotationReadsTheNewHeader(t *testing.T) {
	dir := t.TempDir()
	head := func(name string) []byte {
		return utf16le("\r\n  Channel Name:    "+name+"\r\n  Listener:        Test Pilot Alpha\r\n", true)
	}
	first := filepath.Join(dir, "Test Intel_20260828_100000_90000001.txt")
	appendTo(t, first, head("Test Intel"))
	c := startTailer(t, dir, KindChatlog, TailOptions{})
	time.Sleep(60 * time.Millisecond)
	appendTo(t, first, utf16le("[ 2026.08.28 10:00:05 ] Test Pilot Bravo > one\r\n", true))
	waitTexts(t, c, "[ 2026.08.28 10:00:05 ] Test Pilot Bravo > one")
	second := filepath.Join(dir, "Test Intel_20260828_110000_90000001.txt")
	appendTo(t, second, head("Renamed"))
	appendTo(t, second, utf16le("[ 2026.08.28 11:00:05 ] Test Pilot Bravo > two\r\n", true))
	waitTexts(t, c, "[ 2026.08.28 10:00:05 ] Test Pilot Bravo > one", "  Channel Name:    Renamed", "  Listener:        Test Pilot Alpha", "[ 2026.08.28 11:00:05 ] Test Pilot Bravo > two")
	c.mu.Lock()
	defer c.mu.Unlock()
	require.Equal(t, "Renamed", c.lines[len(c.lines)-1].ChannelName)
}

func TestTailDoSnapshotHasTheChannel(t *testing.T) {
	dir := t.TempDir()
	appendTo(t, filepath.Join(dir, "Test Intel_20260828_100000_90000001.txt"), utf16le("\r\n  Listener: Test Pilot Alpha\r\n", true))
	tl := NewTailer(dir, KindChatlog, TailOptions{Interval: 10 * time.Millisecond})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- tl.Run(ctx, func(Line) {}) }()
	defer func() { cancel(); <-done }()
	var snaps []StreamSnap
	require.Eventually(t, func() bool { return tl.Do(ctx, func(s []StreamSnap) { snaps = s }) == nil }, time.Second, 5*time.Millisecond)
	require.Len(t, snaps, 1)
	require.Equal(t, "Test Intel", snaps[0].Channel)
}
