package logs

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf16"

	"github.com/eve-cyno/desktop/cynod/internal/gamelog"
	"github.com/stretchr/testify/require"
)

func writeGamelog(t *testing.T, dir, stamp string, id int64, name string) string {
	t.Helper()
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "Gamelogs"), 0o755))
	p := filepath.Join(dir, "Gamelogs", stamp+"_"+itoa(id)+".txt")
	h := "------------------------------------------------------------\r\n  Gamelog\r\n  Listener: " + name +
		"\r\n  Session Started: 2026.10.16 12:00:00\r\n------------------------------------------------------------\r\n"
	require.NoError(t, os.WriteFile(p, []byte(h), 0o644))
	return p
}

func writeChatlog(t *testing.T, dir, stamp string, id int64, name string) {
	t.Helper()
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "Chatlogs"), 0o755))
	h := "\r\n\r\n        ---------------------------------------------------------------\r\n\r\n" +
		"          Channel ID:      local\r\n          Channel Name:    Local\r\n" +
		"          Listener:        " + name + "\r\n          Session started: 2026.10.16 12:00:00\r\n" +
		"        ---------------------------------------------------------------\r\n"
	u := utf16.Encode([]rune(h))
	b := []byte{0xff, 0xfe}
	for _, r := range u {
		b = append(b, byte(r), byte(r>>8))
	}
	require.NoError(t, os.WriteFile(filepath.Join(dir, "Chatlogs", "Local_"+stamp+"_"+itoa(id)+".txt"), b, 0o644))
}

func TestLocalCharacters_GamelogsAndUTF16Chatlogs(t *testing.T) {
	dir := t.TempDir()
	writeGamelog(t, dir, "20261015_100000", 90000001, "Żółw Ünïcode")
	writeGamelog(t, dir, "20261016_100000", 90000001, "Żółw Ünïcode")
	writeChatlog(t, dir, "20261016_110000", 90000002, "Ąśka Test")
	roots := []gamelog.Root{{Path: dir, Gamelogs: true, Chatlogs: true}}
	got, err := LocalCharacters(roots, func(id int64) bool { return id == 90000001 })
	require.NoError(t, err)
	require.Len(t, got, 2)
	byID := map[int64]LocalCharacter{}
	for _, c := range got {
		byID[c.CharacterID] = c
	}
	require.Equal(t, "Żółw Ünïcode", byID[90000001].Name)
	require.True(t, byID[90000001].Authorised)
	require.Equal(t, "Ąśka Test", byID[90000002].Name)
	require.False(t, byID[90000002].Authorised)
}

func TestLocalCharacters_NoRoots(t *testing.T) {
	got, err := LocalCharacters(nil, func(int64) bool { return false })
	require.NoError(t, err)
	require.Empty(t, got)
}

func TestTail_DeliversNewLine(t *testing.T) {
	dir := t.TempDir()
	p := writeGamelog(t, dir, "20261016_120000", 90000001, "Żółw Ünïcode")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	lines := make(chan Line, 4)
	go func() { _ = Tail(ctx, []gamelog.Root{{Path: dir, Gamelogs: true}}, func(l Line) { lines <- l }) }()
	time.Sleep(600 * time.Millisecond) // let the tailer prime past existing content
	f, err := os.OpenFile(p, os.O_APPEND|os.O_WRONLY, 0)
	require.NoError(t, err)
	_, err = f.WriteString("[ 2026.10.16 12:00:01 ] (notify) hello ts=1\r\n")
	require.NoError(t, err)
	require.NoError(t, f.Close())
	select {
	case l := <-lines:
		require.Contains(t, l.Text, "hello ts=1")
		require.Equal(t, "Żółw Ünïcode", l.Character)
	case <-ctx.Done():
		t.Fatal("no line within 5 s")
	}
}

var fastTail = tailOptions{FolderPoll: 20 * time.Millisecond}

func itoa(id int64) string { return strconv.FormatInt(id, 10) }

// TestTail_FolderAppearsLater: the client has not run yet, so Gamelogs does not exist when Tail starts.
func TestTail_FolderAppearsLater(t *testing.T) {
	dir := t.TempDir()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	lines := make(chan Line, 4)
	go func() {
		_ = tailLocate(ctx, func() []gamelog.Root { return []gamelog.Root{{Path: dir}} }, func(_ int, l Line) { lines <- l }, fastTail)
	}()
	time.Sleep(100 * time.Millisecond) // several folder polls find nothing
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "Gamelogs"), 0o755))
	h := "------------------------------------------------------------\r\n  Gamelog\r\n  Listener: Test Pilot" +
		"\r\n  Session Started: 2026.10.16 12:00:00\r\n------------------------------------------------------------\r\n" +
		"[ 2026.10.16 12:00:01 ] (notify) first ts=1\r\n"
	require.NoError(t, os.WriteFile(filepath.Join(dir, "Gamelogs", "20261016_120000_90000001.txt"), []byte(h), 0o644))
	for { // a new session is read from byte 0, header lines included
		select {
		case l := <-lines:
			if strings.Contains(l.Text, "first ts=1") {
				return
			}
		case <-ctx.Done():
			t.Fatal("the first line of a log in a late folder was lost")
		}
	}
}

// A fresh install: neither the logs root nor Gamelogs exists at start, so Locate returns nothing. The root appears later.
func TestTailLocate_RootAppearsLater(t *testing.T) {
	base := t.TempDir()
	root := filepath.Join(base, "EVE", "logs")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	lines := make(chan Line, 8)
	go func() {
		_ = tailLocate(ctx, func() []gamelog.Root { return Roots(root) }, func(_ int, l Line) { lines <- l }, fastTail)
	}()
	time.Sleep(100 * time.Millisecond)
	require.NoError(t, os.MkdirAll(filepath.Join(root, "Gamelogs"), 0o755))
	h := "------------------------------------------------------------\r\n  Gamelog\r\n  Listener: Test Pilot" +
		"\r\n  Session Started: 2026.10.16 12:00:00\r\n------------------------------------------------------------\r\n" +
		"[ 2026.10.16 12:00:01 ] (notify) late root ts=1\r\n"
	require.NoError(t, os.WriteFile(filepath.Join(root, "Gamelogs", "20261016_120000_90000001.txt"), []byte(h), 0o644))
	for {
		select {
		case l := <-lines:
			if strings.Contains(l.Text, "late root ts=1") {
				return
			}
		case <-ctx.Done():
			t.Fatal("the first line of a log in a root that appeared later was lost")
		}
	}
}

// Gamelogs exists at the first scan although the Root's flag says it does not (it appeared between Locate and the scan):
// lines already in it are old and must not replay.
func TestTailLocate_FlagIsNotTrusted(t *testing.T) {
	dir := t.TempDir()
	p := writeGamelog(t, dir, "20261016_120000", 90000001, "Test Pilot")
	f, err := os.OpenFile(p, os.O_APPEND|os.O_WRONLY, 0)
	require.NoError(t, err)
	_, err = f.WriteString("[ 2026.10.16 12:00:01 ] (notify) old line ts=1\r\n")
	require.NoError(t, err)
	require.NoError(t, f.Close())
	ctx, cancel := context.WithTimeout(context.Background(), 700*time.Millisecond)
	defer cancel()
	var seen []string
	_ = tailLocate(ctx, func() []gamelog.Root { return []gamelog.Root{{Path: dir, Gamelogs: false}} },
		func(_ int, l Line) { seen = append(seen, l.Text) }, fastTail)
	require.NotContains(t, strings.Join(seen, "|"), "old line")
}

func appendLine(t *testing.T, p, text string) {
	t.Helper()
	f, err := os.OpenFile(p, os.O_APPEND|os.O_WRONLY, 0)
	require.NoError(t, err)
	_, err = f.WriteString("[ 2026.10.16 12:00:02 ] (notify) " + text + "\r\n")
	require.NoError(t, err)
	require.NoError(t, f.Close())
}

// Two candidate roots, one a symlink to the other (Steam's ~/.steam/steam): one tailer, every line once.
func TestTailLocate_SymlinkedRootsTailOnce(t *testing.T) {
	base := t.TempDir()
	real := filepath.Join(base, "real")
	p := writeGamelog(t, real, "20261016_120000", 90000001, "Test Pilot")
	link := filepath.Join(base, "link")
	if err := os.Symlink(real, link); err != nil {
		t.Skip("no symlinks:", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()
	var mu sync.Mutex
	var seen []string
	go func() {
		_ = tailLocate(ctx, func() []gamelog.Root {
			return []gamelog.Root{{Path: link, Gamelogs: true}, {Path: real, Gamelogs: true}}
		}, func(_ int, l Line) { mu.Lock(); seen = append(seen, l.Text); mu.Unlock() }, fastTail)
	}()
	time.Sleep(500 * time.Millisecond)
	appendLine(t, p, "once ts=2")
	<-ctx.Done()
	time.Sleep(50 * time.Millisecond)
	mu.Lock()
	defer mu.Unlock()
	n := 0
	for _, s := range seen {
		if strings.Contains(s, "once ts=2") {
			n++
		}
	}
	require.Equal(t, 1, n, "%v", seen)
}

// A later locate call spelling the same folder differently must not add a tailer: the key is the normalizer's output.
func TestTailLocate_NormalizerKeysTailers(t *testing.T) {
	base := t.TempDir()
	a := filepath.Join(base, "a")
	b := filepath.Join(base, "b")
	pa := writeGamelog(t, a, "20261016_120000", 90000001, "Test Pilot")
	writeGamelog(t, b, "20261016_120000", 90000002, "Other Pilot")
	ctx, cancel := context.WithTimeout(context.Background(), 1200*time.Millisecond)
	defer cancel()
	var calls atomic.Int32
	var mu sync.Mutex
	chars := map[int64]int{}
	go func() {
		_ = tailLocate(ctx, func() []gamelog.Root {
			if calls.Add(1) == 1 {
				return []gamelog.Root{{Path: a, Gamelogs: true}}
			}
			return []gamelog.Root{{Path: b, Gamelogs: true}} // the same folder, spelled otherwise
		}, func(_ int, l Line) { mu.Lock(); chars[l.CharacterID]++; mu.Unlock() }, tailOptions{FolderPoll: 20 * time.Millisecond, Norm: func(string) string { return "same" }})
	}()
	time.Sleep(400 * time.Millisecond)
	appendLine(t, pa, "x ts=3")
	appendLine(t, filepath.Join(b, "Gamelogs", "20261016_120000_90000002.txt"), "y ts=3")
	<-ctx.Done()
	mu.Lock()
	defer mu.Unlock()
	require.Positive(t, chars[90000001])
	require.Zero(t, chars[90000002], "no second tailer for the same key")
}

func TestNormPath_WindowsFoldsCase(t *testing.T) {
	require.Equal(t, normPathOS(`C:\Users\X\EVE\logs`, "windows"), normPathOS(`c:\users\x\eve\LOGS`, "windows"))
	require.Equal(t, filepath.Clean("/no/such/Path"), normPathOS("/no/such/Path/", "linux"))
	require.NotEqual(t, normPathOS("/no/such/Path", "linux"), normPathOS("/no/such/path", "linux"))
}
