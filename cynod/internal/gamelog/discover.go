package gamelog

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"
	"unicode/utf8"
)

// FileKind says which log family a file belongs to.
type FileKind int

const (
	// KindGamelog files are UTF-8: YYYYMMDD_HHMMSS_<characterID>.txt.
	KindGamelog FileKind = iota
	// KindChatlog files are UTF-16LE: <Channel>_YYYYMMDD_HHMMSS_<characterID>.txt.
	KindChatlog
)

func (k FileKind) String() string {
	if k == KindChatlog {
		return "chatlog"
	}
	return "gamelog"
}

// LogFile is one log file identified purely from its name.
type LogFile struct {
	Path        string
	Kind        FileKind
	Channel     string    // chatlogs only
	Started     time.Time // session start from the file name (UTC)
	CharacterID int64
}

// The channel name may contain spaces and underscores, hence the greedy group.
var (
	gamelogName = regexp.MustCompile(`^(\d{8})_(\d{6})_(\d+)\.txt$`)
	chatlogName = regexp.MustCompile(`^(.+)_(\d{8})_(\d{6})_(\d+)\.txt$`)
)

// ParseFileName parses a bare file name (no directory).
func ParseFileName(name string, kind FileKind) (LogFile, bool) {
	var channel, d, t, id string
	if kind == KindChatlog {
		m := chatlogName.FindStringSubmatch(name)
		if m == nil {
			return LogFile{}, false
		}
		channel, d, t, id = m[1], m[2], m[3], m[4]
	} else {
		m := gamelogName.FindStringSubmatch(name)
		if m == nil {
			return LogFile{}, false
		}
		d, t, id = m[1], m[2], m[3]
	}
	ts, err := time.ParseInLocation("20060102150405", d+t, time.UTC)
	if err != nil {
		return LogFile{}, false
	}
	cid, err := strconv.ParseInt(id, 10, 64)
	if err != nil {
		return LogFile{}, false
	}
	return LogFile{Kind: kind, Channel: channel, Started: ts, CharacterID: cid}, true
}

// ListFiles lists the log files of the given kind in dir, oldest first.
// Files whose names do not match the format are ignored.
func ListFiles(dir string, kind FileKind) ([]LogFile, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, fmt.Errorf("list log dir: %w", err)
	}
	var out []LogFile
	for _, e := range entries {
		// Not "regular only": a OneDrive placeholder on Windows can report as irregular. A pipe would hang the open for good.
		if e.IsDir() || e.Type()&(fs.ModeNamedPipe|fs.ModeSocket|fs.ModeDevice) != 0 {
			continue
		}
		lf, ok := ParseFileName(e.Name(), kind)
		if !ok {
			continue
		}
		lf.Path = filepath.Join(dir, e.Name())
		out = append(out, lf)
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].Started.Equal(out[j].Started) {
			return out[i].Started.Before(out[j].Started)
		}
		return out[i].Path < out[j].Path
	})
	return out, nil
}

type streamKey struct {
	id      int64
	channel string
}

// NewestPerCharacter keeps the newest file per character (and per channel for
// chatlogs), judged by the timestamp in the file name, never by mtime. The
// result is sorted by character ID, then channel.
func NewestPerCharacter(files []LogFile) []LogFile {
	best := map[streamKey]LogFile{}
	for _, f := range files {
		k := streamKey{f.CharacterID, f.Channel}
		if cur, ok := best[k]; !ok || f.Started.After(cur.Started) {
			best[k] = f
		}
	}
	out := make([]LogFile, 0, len(best))
	for _, f := range best {
		out = append(out, f)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].CharacterID != out[j].CharacterID {
			return out[i].CharacterID < out[j].CharacterID
		}
		return out[i].Channel < out[j].Channel
	})
	return out
}

// Header is the information at the top of a log file.
type Header struct {
	Listener       string    // empty when the file has no Listener line (old files)
	SessionStarted time.Time // zero when absent
	ChannelName    string    // chatlogs only; the first value wins, a later line may be anything
	ChannelID      string    // chatlogs only; the first value wins
}

const headerTimeLayout = "2006.01.02 15:04:05"

// ParseHeader scans the first lines of a file for "Listener:", "Session Started:"
// (the chatlog header spells it "Session started:"), "Channel Name:" and "Channel ID:".
func ParseHeader(lines []string) Header {
	var h Header
	for i, l := range lines {
		if i >= 20 {
			break
		}
		l = strings.TrimSpace(l)
		key, val, ok := strings.Cut(l, ":")
		if !ok {
			continue
		}
		val = strings.TrimSpace(val)
		switch strings.ToLower(strings.TrimSpace(key)) {
		case "listener":
			h.Listener = val
		case "session started":
			if ts, err := time.ParseInLocation(headerTimeLayout, val, time.UTC); err == nil {
				h.SessionStarted = ts
			}
		case "channel name":
			if h.ChannelName == "" {
				h.ChannelName = val
			}
		case "channel id":
			if h.ChannelID == "" {
				h.ChannelID = val
			}
		}
	}
	return h
}

// ReadHeader reads and parses the header of the file at path.
func ReadHeader(path string, kind FileKind) (Header, error) {
	f, err := openShared(path)
	if err != nil {
		return Header{}, fmt.Errorf("open log header: %w", err)
	}
	defer f.Close()
	buf := make([]byte, 4096)
	n, err := io.ReadFull(f, buf)
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
		return Header{}, fmt.Errorf("read log header: %w", err)
	}
	lines, _ := splitLines(buf[:n], kind)
	return ParseHeader(lines), nil
}

// ReadFileLines reads a whole log file and returns its decoded, non-empty lines.
func ReadFileLines(path string, kind FileKind) ([]string, error) {
	f, err := openShared(path)
	if err != nil {
		return nil, fmt.Errorf("open log file: %w", err)
	}
	defer f.Close()
	data, err := io.ReadAll(f)
	if err != nil {
		return nil, fmt.Errorf("read log file: %w", err)
	}
	data = append(data, '\n')
	if kind == KindChatlog {
		data = append(data, 0)
	}
	lines, _ := splitLines(data, kind)
	return lines, nil
}

// ReadPrefixLines returns the complete lines of the bytes [max(0, n-max), n)
// of the file at path. n past the end of file reads to the end. A window that
// starts inside a line drops that partial line; a trailing partial line is
// not returned. Chatlog offsets stay aligned to UTF-16 code units.
func ReadPrefixLines(path string, kind FileKind, n, max int64) ([]string, error) {
	f, err := openShared(path)
	if err != nil {
		return nil, fmt.Errorf("open log file: %w", err)
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return nil, fmt.Errorf("stat log file: %w", err)
	}
	if n > fi.Size() {
		n = fi.Size()
	}
	unit := int64(1)
	if kind == KindChatlog {
		unit = 2
		n -= n % 2
	}
	start := n - max
	if start < 0 {
		start = 0
	}
	if start%unit != 0 {
		start += unit - start%unit
	}
	if n <= start {
		return nil, nil
	}
	// Read one code unit before the window to tell a line start from mid-line.
	from := start
	if start > 0 {
		from = start - unit
	}
	buf := make([]byte, n-from)
	if _, err := f.ReadAt(buf, from); err != nil && !errors.Is(err, io.EOF) {
		return nil, fmt.Errorf("read log file: %w", err)
	}
	if start > 0 {
		skip := -1 // index just past the first line terminator at or after the previous unit
		if kind == KindChatlog {
			for i := 0; i+1 < len(buf); i += 2 {
				if buf[i] == '\n' && buf[i+1] == 0 {
					skip = i + 2
					break
				}
			}
		} else if i := bytes.IndexByte(buf, '\n'); i >= 0 {
			skip = i + 1
		}
		// A terminator in the previous unit means the window starts on a line.
		if skip < 0 {
			return nil, nil
		}
		if skip <= int(unit) {
			buf = buf[unit:]
		} else {
			buf = buf[skip:]
		}
	}
	lines, _ := splitLines(buf, kind)
	return lines, nil
}

// splitLines decodes the complete lines in buf (UTF-8 for gamelogs, UTF-16LE
// for chatlogs) and returns how many bytes were consumed; the remainder is a
// partial last line. Empty lines are dropped, "\r" and every BOM are stripped
// (chatlogs repeat a BOM before each appended line).
func splitLines(buf []byte, kind FileKind) (lines []string, consumed int) {
	add := func(s string) {
		s = strings.TrimRight(strings.ReplaceAll(s, "\uFEFF", ""), "\r")
		if strings.TrimSpace(s) != "" {
			lines = append(lines, s)
		}
	}
	if kind == KindChatlog {
		start := 0
		for i := 0; i+1 < len(buf); i += 2 {
			if buf[i] == '\n' && buf[i+1] == 0 {
				add(decodeUTF16LE(buf[start:i]))
				start = i + 2
			}
		}
		return lines, start
	}
	start := 0
	for i, b := range buf {
		if b == '\n' {
			s := string(buf[start:i])
			if !utf8.ValidString(s) {
				s = strings.ToValidUTF8(s, "�")
			}
			add(s)
			start = i + 1
		}
	}
	return lines, start
}

func decodeUTF16LE(b []byte) string {
	u := make([]uint16, len(b)/2)
	for i := range u {
		u[i] = uint16(b[2*i]) | uint16(b[2*i+1])<<8
	}
	return string(utf16.Decode(u))
}
