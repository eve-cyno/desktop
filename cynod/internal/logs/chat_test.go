package logs

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf16"

	"github.com/stretchr/testify/require"

	"github.com/eve-cyno/desktop/cynod/internal/gamelog"
)

func TestParseChatLine(t *testing.T) {
	at, speaker, text, ok := ParseChatLine("[ 2026.08.28 10:00:09 ] Test Pilot Alpha > G95F-H clr")
	require.True(t, ok)
	require.Equal(t, time.Date(2026, 8, 28, 10, 0, 9, 0, time.UTC).UnixMilli(), at)
	require.Equal(t, "Test Pilot Alpha", speaker)
	require.Equal(t, "G95F-H clr", text)

	_, speaker, text, ok = ParseChatLine("[ 2026.08.28 10:00:09 ] Test > Pilot > G95F-H > 1DQ1-A")
	require.True(t, ok)
	require.Equal(t, "Test", speaker, "split at the first ` > `")
	require.Equal(t, "Pilot > G95F-H > 1DQ1-A", text)

	for _, l := range []string{"  Channel Name:    Test Intel", "a line cut in two", "", "[ 2026.08.28 10:00:09 ] no arrow", "[ 2026.13.40 10:00:09 ] Pilot > month 13"} {
		_, _, _, ok = ParseChatLine(l)
		require.False(t, ok, l)
	}
}

func TestDedupe(t *testing.T) {
	d := NewDedupe(5*time.Second, 8)
	t0 := time.Date(2026, 8, 28, 10, 0, 0, 0, time.UTC)
	seen := func(sec int) bool { return d.Seen("c", "s", "t", t0.Add(time.Duration(sec)*time.Second)) }
	require.False(t, seen(0))
	for _, sec := range []int{1, 2, 3, 4, 5} {
		require.True(t, seen(sec), sec)
	}
	require.False(t, seen(6), "the same words later are a new report")
	require.True(t, seen(5), "a client that lags behind is the same line")

	require.False(t, d.Seen("other", "s", "t", t0), "per channel")
	require.False(t, d.Seen("c", "other", "t", t0), "per speaker")
	require.False(t, d.Seen("c", "s", "other", t0), "per text")
}

func TestDedupeMemoryStaysAtMax(t *testing.T) {
	d := NewDedupe(5*time.Second, 8)
	t0 := time.Date(2026, 8, 28, 10, 0, 0, 0, time.UTC)
	for i := range 1000 {
		require.False(t, d.Seen("c", "s", fmt.Sprint(i), t0))
		require.LessOrEqual(t, d.size(), 8)
	}
	require.False(t, d.Seen("c", "s", "0", t0), "the oldest went first")
	require.True(t, d.Seen("c", "s", "999", t0))
}

// chatDir is a synthetic Chatlogs folder: fake pilots, no raw line copied.
type chatDir struct {
	t    *testing.T
	root string
	dir  string
}

func newChatDir(t *testing.T) *chatDir {
	t.Helper()
	root := t.TempDir()
	dir := filepath.Join(root, gamelog.ChatlogsDir)
	require.NoError(t, os.MkdirAll(dir, 0o755))
	return &chatDir{t, root, dir}
}

func (c *chatDir) locate() []gamelog.Root { return []gamelog.Root{{Path: c.root, Chatlogs: true}} }

// u16 is what the client writes: UTF-16LE with a BOM before every write.
func u16(s string) []byte {
	out := []byte{0xFF, 0xFE}
	for _, u := range utf16.Encode([]rune(s)) {
		out = append(out, byte(u), byte(u>>8))
	}
	return out
}

func (c *chatDir) append(path, s string) {
	c.t.Helper()
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	require.NoError(c.t, err)
	_, err = f.Write(u16(s))
	require.NoError(c.t, err)
	require.NoError(c.t, f.Close())
}

// session starts a file. named is the channel in its header; started the header's time.
func (c *chatDir) session(file, named string, id int64, stamp, started string) string {
	c.t.Helper()
	p := filepath.Join(c.dir, fmt.Sprintf("%s_%s_%d.txt", file, stamp, id))
	head := "\r\n\r\n  ---------------------------------------------------------------\r\n\r\n" +
		"  Channel ID:      player_0000\r\n  Channel Name:    " + named + "\r\n  Listener:        Test Pilot Alpha\r\n" +
		"  Session started: " + started + "\r\n  ---------------------------------------------------------------\r\n\r\n"
	c.append(p, head)
	return p
}

func (c *chatDir) say(path, stamp, speaker, text string) {
	c.t.Helper()
	c.append(path, "[ "+stamp+" ] "+speaker+" > "+text+"\r\n")
}

type chatSink struct {
	mu      sync.Mutex
	lines   []ChatLine
	tailers []*gamelog.Tailer // every tailer of every run, in start order
}

func (s *chatSink) tailer(_ int, t *gamelog.Tailer) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.tailers = append(s.tailers, t)
}

func (s *chatSink) started() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.tailers)
}

// pick sets the picks and returns once the new run follows its folder: a run starts on its own goroutine, and lines
// written before its first poll are old to it. A fixed sleep raced that start (the first file test of a Windows
// run never saw its lines).
func (s *chatSink) pick(t *testing.T, cs *ChatStream, picks []string) {
	t.Helper()
	from := s.started()
	cs.Set(picks)
	s.polled(t, from)
}

// polled waits until the tailer started after the first `from` exists and has made its first poll (Tailer.Do runs only
// between two polls, never before the first).
func (s *chatSink) polled(t *testing.T, from int) {
	t.Helper()
	require.Eventually(t, func() bool { return s.started() > from }, 5*time.Second, time.Millisecond, "no tailer started")
	s.mu.Lock()
	tl := s.tailers[from]
	s.mu.Unlock()
	require.Eventually(t, func() bool { return tl.Do(t.Context(), func([]gamelog.StreamSnap) {}) == nil },
		5*time.Second, time.Millisecond, "the tailer made no first poll")
}

func (s *chatSink) add(l ChatLine) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.lines = append(s.lines, l)
}

func (s *chatSink) get() []ChatLine {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]ChatLine(nil), s.lines...)
}

func fastChat() tailOptions {
	return chatOptions(tailOptions{FolderPoll: 20 * time.Millisecond, Interval: 10 * time.Millisecond, Norm: normPath})
}

func startChat(t *testing.T, c *chatDir, now func() time.Time) (*ChatStream, *chatSink) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	sink := &chatSink{}
	o := fastChat()
	o.OnTailer = sink.tailer
	s := newChatStream(ctx, c.locate, sink.add, o, now)
	t.Cleanup(func() { s.Set(nil); cancel() })
	return s, sink
}

const settle = 80 * time.Millisecond

// run10 is the clock of the tests: their sessions start at 10:00 on that day.
func run10() time.Time { return time.Date(2026, 8, 28, 10, 0, 0, 0, time.UTC) }

func TestChatStreamFileBackReadsNothingOld(t *testing.T) {
	c := newChatDir(t)
	p := c.session("Test Intel", "Test Intel", 90000001, "20260828_100000", "2026.08.28 10:00:00")
	s, sink := startChat(t, c, run10)
	sink.pick(t, s, []string{"Test Intel"})
	c.say(p, "2026.08.28 10:05:00", "Test Pilot Bravo", "first")
	c.say(p, "2026.08.28 10:20:00", "Test Pilot Bravo", "second")
	require.Eventually(t, func() bool { return len(sink.get()) == 2 }, 2*time.Second, 5*time.Millisecond)
	body, err := os.ReadFile(p)
	require.NoError(t, err)
	require.NoError(t, os.Remove(p))
	time.Sleep(settle) // a poll sees it gone: the tailer forgets where it was
	require.NoError(t, os.WriteFile(p, body, 0o600))
	time.Sleep(settle)
	require.Len(t, sink.get(), 2, "a file that comes back is not chat again")
	c.say(p, "2026.08.28 10:21:00", "Test Pilot Bravo", "third")
	require.Eventually(t, func() bool { return len(sink.get()) == 3 }, 2*time.Second, 5*time.Millisecond, "and what is new still arrives")
}

// slowFirst delays the first locate, as a cold start does (the first file test of a Windows run).
func slowFirst(locate func() []gamelog.Root, d time.Duration) func() []gamelog.Root {
	var once sync.Once
	return func() []gamelog.Root { once.Do(func() { time.Sleep(d) }); return locate() }
}

// The run starts on its own goroutine: lines written before its first poll are old to it (the file is followed from its
// end). A test must wait for that poll, not sleep a fixed time, or a slow start eats the lines it then expects.
func TestChatStreamSlowStartReadsNewLines(t *testing.T) {
	c := newChatDir(t)
	p := c.session("Test Intel", "Test Intel", 90000001, "20260828_100000", "2026.08.28 10:00:00")
	s, sink := startChat(t, c, run10)
	s.locate = slowFirst(c.locate, 4*settle)
	sink.pick(t, s, []string{"Test Intel"})
	c.say(p, "2026.08.28 10:05:00", "Test Pilot Bravo", "first")
	require.Eventually(t, func() bool { return len(sink.get()) == 1 }, 2*time.Second, 5*time.Millisecond)
}

func TestChatStreamRestoredOldFile(t *testing.T) {
	c := newChatDir(t)
	s, sink := startChat(t, c, run10)
	sink.pick(t, s, []string{"Test Intel"})
	old := c.session("Test Intel", "Test Intel", 90000001, "20260801_100000", "2026.08.01 10:00:00")
	c.say(old, "2026.08.01 10:00:09", "Test Pilot Bravo", "a month ago")
	time.Sleep(settle)
	require.Empty(t, sink.get(), "a file that shows up after the start can still be old")
}

func TestChatFutureLineDoesNotDeafen(t *testing.T) {
	c := newChatDir(t)
	p := c.session("Test Intel", "Test Intel", 90000001, "20260828_100000", "2026.08.28 10:00:00")
	s, sink := startChat(t, c, run10)
	sink.pick(t, s, []string{"Test Intel"})
	c.say(p, "2099.01.01 00:00:00", "Test Pilot Bravo", "from the future")
	require.Eventually(t, func() bool { return len(sink.get()) == 1 }, 2*time.Second, 5*time.Millisecond)
	c.say(p, "2026.08.28 10:14:00", "Test Pilot Bravo", "live")
	require.Eventually(t, func() bool { return len(sink.get()) == 2 }, 2*time.Second, 5*time.Millisecond, "the mark moved only 15 minutes on")
}

func TestChatSpeakerBound(t *testing.T) {
	c := newChatDir(t)
	p := c.session("Test Intel", "Test Intel", 90000001, "20260828_100000", "2026.08.28 10:00:00")
	s, sink := startChat(t, c, run10)
	sink.pick(t, s, []string{"Test Intel"})
	c.say(p, "2026.08.28 10:00:09", strings.Repeat("a", chatSpeakerMax+1), "too long a name")
	c.say(p, "2026.08.28 10:00:10", "Test Pilot Bravo", "next line")
	require.Eventually(t, func() bool { return len(sink.get()) == 1 }, 2*time.Second, 5*time.Millisecond)
	require.Equal(t, "next line", sink.get()[0].Text)
}

func TestChatStreamTwoListeners(t *testing.T) {
	c := newChatDir(t)
	a := c.session("Test Intel", "Test Intel", 90000001, "20260828_100000", "2026.08.28 10:00:00")
	b := c.session("Test Intel", "Test Intel", 90000002, "20260828_100000", "2026.08.28 10:00:00")
	s, sink := startChat(t, c, run10)
	sink.pick(t, s, []string{"Test Intel"})
	c.say(a, "2026.08.28 10:00:09", "Test Pilot Bravo", "G95F-H +3")
	c.say(b, "2026.08.28 10:00:10", "Test Pilot Bravo", "G95F-H +3")
	require.Eventually(t, func() bool { return len(sink.get()) >= 1 }, time.Second, 5*time.Millisecond)
	time.Sleep(settle)
	lines := sink.get()
	require.Len(t, lines, 1, "ten characters in a channel are one row per line")
	require.Equal(t, ChatLine{Channel: "Test Intel", At: time.Date(2026, 8, 28, 10, 0, 9, 0, time.UTC).UnixMilli(), Speaker: "Test Pilot Bravo", Text: "G95F-H +3"}, lines[0])
}

func TestChatStreamOnlyPickedChannels(t *testing.T) {
	c := newChatDir(t)
	picked := c.session("Test Intel", "Test Intel", 90000001, "20260828_100000", "2026.08.28 10:00:00")
	other := c.session("Corp", "Corp", 90000001, "20260828_100000", "2026.08.28 10:00:00")
	s, sink := startChat(t, c, run10)
	sink.pick(t, s, []string{"Test Intel"})
	c.say(other, "2026.08.28 10:00:09", "Test Pilot Bravo", "private words")
	c.say(picked, "2026.08.28 10:00:09", "Test Pilot Bravo", "G95F-H +3")
	require.Eventually(t, func() bool { return len(sink.get()) == 1 }, time.Second, 5*time.Millisecond)
	time.Sleep(settle)
	require.Len(t, sink.get(), 1)
	require.Equal(t, "G95F-H +3", sink.get()[0].Text)
}

func TestChatStreamDropsEveSystem(t *testing.T) {
	c := newChatDir(t)
	p := c.session("Test Intel", "Test Intel", 90000001, "20260828_100000", "2026.08.28 10:00:00")
	s, sink := startChat(t, c, run10)
	sink.pick(t, s, []string{"Test Intel"})
	c.say(p, "2026.08.28 10:00:09", "EVE System", "Channel MOTD: G95F-H +99")
	c.say(p, "2026.08.28 10:00:10", "Test Pilot Bravo", "G95F-H +3")
	require.Eventually(t, func() bool { return len(sink.get()) >= 1 }, time.Second, 5*time.Millisecond)
	require.Equal(t, "Test Pilot Bravo", sink.get()[0].Speaker)
	require.Len(t, sink.get(), 1)
}

func TestChatStreamNoHistory(t *testing.T) {
	c := newChatDir(t)
	old := c.session("Test Intel", "Test Intel", 90000001, "20260828_100000", "2026.08.28 10:00:00")
	c.say(old, "2026.08.28 10:00:09", "Test Pilot Bravo", "old line")
	other := c.session("Other Intel", "Other Intel", 90000001, "20260828_100000", "2026.08.28 10:00:00")
	c.say(other, "2026.08.28 10:00:10", "Test Pilot Bravo", "another old line")
	s, sink := startChat(t, c, run10)
	sink.pick(t, s, []string{"Test Intel"})
	require.Empty(t, sink.get(), "a first start reads nothing old")

	sink.pick(t, s, []string{"Test Intel", "Other Intel"})
	require.Empty(t, sink.get(), "a pick added to a run replays nothing (C3)")

	fresh := c.session("Test Intel", "Test Intel", 90000001, "20260828_110000", "2026.08.28 11:00:00")
	c.say(fresh, "2026.08.28 11:00:09", "Test Pilot Bravo", "new session")
	require.Eventually(t, func() bool { return len(sink.get()) == 1 }, 2*time.Second, 5*time.Millisecond, "a new session file is read from its start")
	require.Equal(t, "new session", sink.get()[0].Text)
}

func TestChatStreamLateFolderReadsNothingOld(t *testing.T) {
	root, aside := t.TempDir(), t.TempDir()
	c := &chatDir{t, root, filepath.Join(aside, "built")}
	require.NoError(t, os.MkdirAll(c.dir, 0o755))
	built := c.dir
	p := c.session("Test Intel", "Test Intel", 90000001, "20260828_100000", "2026.08.28 10:00:00")
	c.say(p, "2026.08.28 10:00:09", "Test Pilot Bravo", "old line")
	s, sink := startChat(t, c, run10)
	c.root = root
	s.locate = c.locate
	s.Set([]string{"Test Intel"})
	time.Sleep(settle)
	// The folder appears whole, old file in it, as when a drive with a game install is mounted late.
	c.dir = filepath.Join(root, gamelog.ChatlogsDir)
	require.NoError(t, os.Rename(built, c.dir))
	sink.polled(t, 0)
	p = filepath.Join(c.dir, filepath.Base(p))
	c.say(p, "2026.08.28 10:00:19", "Test Pilot Bravo", "live line")
	require.Eventually(t, func() bool { return len(sink.get()) == 1 }, 2*time.Second, 5*time.Millisecond)
	require.Equal(t, "live line", sink.get()[0].Text)
}

func TestChatStreamHeaderMismatch(t *testing.T) {
	c := newChatDir(t)
	p := c.session("Test Intel", "Somebody Else", 90000001, "20260828_100000", "2026.08.28 10:00:00")
	good := c.session("Test Intel", "Test Intel", 90000002, "20260828_100000", "2026.08.28 10:00:00")
	s, sink := startChat(t, c, run10)
	sink.pick(t, s, []string{"Test Intel"})
	c.say(p, "2026.08.28 10:00:09", "Test Pilot Bravo", "wrong file")
	c.say(good, "2026.08.28 10:00:10", "Test Pilot Bravo", "right file")
	require.Eventually(t, func() bool { return len(sink.get()) >= 1 }, time.Second, 5*time.Millisecond)
	time.Sleep(settle)
	require.Len(t, sink.get(), 1)
	require.Equal(t, "right file", sink.get()[0].Text)
}

func TestChatCapsText(t *testing.T) {
	c := newChatDir(t)
	p := c.session("Test Intel", "Test Intel", 90000001, "20260828_100000", "2026.08.28 10:00:00")
	s, sink := startChat(t, c, run10)
	sink.pick(t, s, []string{"Test Intel"})
	c.say(p, "2026.08.28 10:00:09", "Test Pilot Bravo", strings.Repeat("é", 3000))
	require.Eventually(t, func() bool { return len(sink.get()) == 1 }, time.Second, 5*time.Millisecond)
	require.Equal(t, strings.Repeat("é", 1024), sink.get()[0].Text)
}

func TestChatSetStops(t *testing.T) {
	c := newChatDir(t)
	p := c.session("Test Intel", "Test Intel", 90000001, "20260828_100000", "2026.08.28 10:00:00")
	s, sink := startChat(t, c, run10)
	sink.pick(t, s, []string{"Test Intel"})
	s.Set(nil)
	c.say(p, "2026.08.28 10:00:09", "Test Pilot Bravo", "G95F-H +3")
	time.Sleep(settle)
	require.Empty(t, sink.get())
	require.Empty(t, s.State())
}

func TestChatChannelsNamesOnly(t *testing.T) {
	c := newChatDir(t)
	require.NoError(t, os.WriteFile(filepath.Join(c.dir, "Test Intel_20260828_100000_90000001.txt"), []byte("not even a chat log"), 0o600))
	require.NoError(t, os.WriteFile(filepath.Join(c.dir, "Test Intel_20260828_110000_90000002.txt"), nil, 0o000))
	require.NoError(t, os.WriteFile(filepath.Join(c.dir, "Corp_20260828_100000_90000001.txt"), nil, 0o000))
	require.NoError(t, os.WriteFile(filepath.Join(c.dir, "notes.txt"), nil, 0o600))
	s, _ := startChat(t, c, run10)
	got, err := s.Channels()
	require.NoError(t, err)
	require.Equal(t, []string{"Corp", "Test Intel"}, got)
}

func TestChatChannelsMissingFolder(t *testing.T) {
	root := t.TempDir()
	s, _ := startChat(t, &chatDir{t, root, filepath.Join(root, gamelog.ChatlogsDir)}, time.Now)
	got, err := s.Channels()
	require.NoError(t, err)
	require.NotNil(t, got)
	require.Empty(t, got)
}

func TestChatState(t *testing.T) {
	c := newChatDir(t)
	c.session("Today Intel", "Today Intel", 90000001, "20260828_110500", "2026.08.28 11:05:00")
	c.session("Yesterday Intel", "Yesterday Intel", 90000001, "20260828_105500", "2026.08.28 10:55:00")
	live := c.session("Old And New", "Old And New", 90000002, "20260828_120000", "2026.08.28 12:00:00")
	c.session("Old And New", "Old And New", 90000001, "20260801_120000", "2026.08.01 12:00:00")
	now := func() time.Time { return time.Date(2026, 8, 28, 12, 35, 0, 0, time.UTC) }
	s, sink := startChat(t, c, now)
	sink.pick(t, s, []string{"Today Intel", "Yesterday Intel", "Old And New", "Never Seen"})
	c.say(live, "2026.08.28 12:30:00", "Test Pilot Bravo", "G95F-H +3")
	spoke := time.Date(2026, 8, 28, 12, 30, 0, 0, time.UTC).UnixMilli()
	require.Eventually(t, func() bool {
		for _, st := range s.State() {
			if st.Channel == "Old And New" && st.LastLineAt != nil {
				return true
			}
		}
		return false
	}, time.Second, 5*time.Millisecond)
	require.Equal(t, []ChatState{
		{Channel: "Never Seen", Following: false},
		{Channel: "Old And New", Following: true, LastLineAt: &spoke},
		{Channel: "Today Intel", Following: true},
		{Channel: "Yesterday Intel", Following: false},
	}, s.State())
}

func TestChatStateBeforeDowntimeHour(t *testing.T) {
	c := newChatDir(t)
	c.session("Test Intel", "Test Intel", 90000001, "20260827_120000", "2026.08.27 12:00:00")
	now := func() time.Time { return time.Date(2026, 8, 28, 10, 59, 0, 0, time.UTC) }
	s, _ := startChat(t, c, now)
	s.Set([]string{"Test Intel"})
	require.True(t, s.State()[0].Following, "before 11:00 the last downtime was yesterday")
}
