package gamelog

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestParseFileName(t *testing.T) {
	lf, ok := ParseFileName("20260828_160148_90000001.txt", KindGamelog)
	require.True(t, ok)
	require.Equal(t, int64(90000001), lf.CharacterID)
	require.Equal(t, time.Date(2026, 8, 28, 16, 1, 48, 0, time.UTC), lf.Started)

	lf, ok = ParseFileName("Test Intel_x_20260828_162059_90000001.txt", KindChatlog)
	require.True(t, ok)
	require.Equal(t, "Test Intel_x", lf.Channel)
	require.Equal(t, int64(90000001), lf.CharacterID)

	for _, n := range []string{"notes.txt", "20260828_160148.txt", "20261399_160148_1.txt", "Local_20260828_160148_1.txt"} {
		_, ok := ParseFileName(n, KindGamelog)
		require.False(t, ok, n)
	}
	_, ok = ParseFileName("20260828_160148_1.txt", KindChatlog)
	require.False(t, ok)
}

func TestListFilesAndNewestPerCharacter(t *testing.T) {
	dir := t.TempDir()
	for _, n := range []string{
		"20260828_100000_1.txt", "20260828_120000_1.txt", "20260827_230000_1.txt",
		"20260828_110000_2.txt", "junk.txt",
	} {
		require.NoError(t, os.WriteFile(filepath.Join(dir, n), []byte("x"), 0o600))
	}
	// Make the oldest-named file the most recently modified: mtime must not matter.
	require.NoError(t, os.Chtimes(filepath.Join(dir, "20260827_230000_1.txt"), time.Now().Add(time.Hour), time.Now().Add(time.Hour)))

	files, err := ListFiles(dir, KindGamelog)
	require.NoError(t, err)
	require.Len(t, files, 4)

	newest := NewestPerCharacter(files)
	require.Len(t, newest, 2)
	require.Equal(t, int64(1), newest[0].CharacterID)
	require.Equal(t, filepath.Join(dir, "20260828_120000_1.txt"), newest[0].Path)
	require.Equal(t, int64(2), newest[1].CharacterID)

	_, err = ListFiles(filepath.Join(dir, "nope"), KindGamelog)
	require.Error(t, err)
}

func TestNewestPerCharacterChannels(t *testing.T) {
	a1, _ := ParseFileName("Local_20260828_100000_1.txt", KindChatlog)
	a2, _ := ParseFileName("Local_20260828_110000_1.txt", KindChatlog)
	b, _ := ParseFileName("Fleet_20260828_090000_1.txt", KindChatlog)
	got := NewestPerCharacter([]LogFile{a1, a2, b})
	require.Len(t, got, 2)
	require.Equal(t, "Fleet", got[0].Channel)
	require.Equal(t, a2.Started, got[1].Started)
}

func TestReadHeaderFixtures(t *testing.T) {
	h, err := ReadHeader(filepath.Join("testdata", "Gamelogs", "20260828_160148_90000001.txt"), KindGamelog)
	require.NoError(t, err)
	require.Equal(t, "Test Pilot Alpha", h.Listener)
	require.Equal(t, time.Date(2026, 8, 28, 16, 1, 48, 0, time.UTC), h.SessionStarted)

	// Old format: no Listener, the character ID from the file name is all we have.
	h, err = ReadHeader(filepath.Join("testdata", "Gamelogs", "20260828_170000_90000002.txt"), KindGamelog)
	require.NoError(t, err)
	require.Empty(t, h.Listener)
	require.False(t, h.SessionStarted.IsZero())

	_, err = ReadHeader(filepath.Join("testdata", "missing.txt"), KindGamelog)
	require.Error(t, err)
}

func TestReadHeaderChatlogUTF16(t *testing.T) {
	path := filepath.Join(t.TempDir(), "Local_20260828_100000_1.txt")
	text := "\r\n---\r\n  Channel ID:      -1\r\n  Listener:        Test Pilot Alpha\r\n  Session started: 2026.08.28 10:00:00\r\n---\r\n"
	require.NoError(t, os.WriteFile(path, utf16le(text, true), 0o600))
	h, err := ReadHeader(path, KindChatlog)
	require.NoError(t, err)
	require.Equal(t, "Test Pilot Alpha", h.Listener)
	require.Equal(t, 10, h.SessionStarted.Hour())
}

func TestSplitLines(t *testing.T) {
	lines, n := splitLines([]byte("a\r\nb\n\npartial"), KindGamelog)
	require.Equal(t, []string{"a", "b"}, lines)
	require.Equal(t, len("a\r\nb\n\n"), n)

	// Per-line BOM and an odd trailing byte in UTF-16.
	buf := append(utf16le("one\r\n", true), utf16le("two\r\n", true)...)
	buf = append(buf, utf16le("par", true)[:3]...)
	lines, n = splitLines(buf, KindChatlog)
	require.Equal(t, []string{"one", "two"}, lines)
	require.Equal(t, len(buf)-3, n)
}

// utf16le encodes s as UTF-16LE, optionally preceded by a BOM.
func utf16le(s string, bom bool) []byte {
	var out []byte
	if bom {
		out = append(out, 0xFF, 0xFE)
	}
	for _, r := range s {
		out = append(out, byte(r), byte(r>>8)) // test strings are BMP
	}
	return out
}

func TestParseChatHeader(t *testing.T) {
	h := ParseHeader([]string{
		"---------------------------------------------------------------",
		"  Channel ID:      player_0000",
		"  Channel Name:    Test Intel",
		"  Listener:        Test Pilot Alpha",
		"  Session started: 2026.08.28 10:00:00",
		"  Channel Name:    Not This One",
		"---------------------------------------------------------------",
	})
	require.Equal(t, "Test Intel", h.ChannelName)
	require.Equal(t, "player_0000", h.ChannelID)
	require.Equal(t, "Test Pilot Alpha", h.Listener)
	require.Equal(t, time.Date(2026, 8, 28, 10, 0, 0, 0, time.UTC), h.SessionStarted)
	require.Empty(t, ParseHeader([]string{"  Listener: Test Pilot Alpha"}).ChannelName)
}
