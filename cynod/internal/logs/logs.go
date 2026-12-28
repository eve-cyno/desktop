// Package logs finds EVE game and chat logs (gamelog.Locate: Windows, OneDrive, macOS, Linux, Proton) and turns
// their headers into local character suggestions and their new lines into events.
package logs

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/eve-cyno/desktop/cynod/internal/gamelog"
)

// Roots returns the log roots for this computer; override (EVE_LOGS_DIR) wins when set.
func Roots(override string) []gamelog.Root { return gamelog.Locate(gamelog.OSEnv(), override) }

// LocalCharacter is a character seen in this computer's logs.
type LocalCharacter struct {
	CharacterID int64     `json:"characterId"`
	Name        string    `json:"name"`
	LastSeen    time.Time `json:"lastSeen"`
	Authorised  bool      `json:"authorised"`
}

// LocalCharacters reads the Listener header of the newest game and chat log per character. Names never leave
// the computer.
func LocalCharacters(roots []gamelog.Root, inVault func(int64) bool) ([]LocalCharacter, error) {
	seen := map[int64]LocalCharacter{}
	for _, r := range roots {
		for _, src := range []struct {
			ok   bool
			dir  string
			kind gamelog.FileKind
		}{{r.Gamelogs, r.GamelogsPath(), gamelog.KindGamelog}, {r.Chatlogs, r.ChatlogsPath(), gamelog.KindChatlog}} {
			if !src.ok {
				continue
			}
			files, err := gamelog.ListFiles(src.dir, src.kind)
			if err != nil {
				return nil, err
			}
			for _, f := range gamelog.NewestPerCharacter(files) {
				h, err := gamelog.ReadHeader(f.Path, src.kind)
				if err != nil || h.Listener == "" {
					continue
				}
				if old, ok := seen[f.CharacterID]; ok && !f.Started.After(old.LastSeen) {
					continue
				}
				seen[f.CharacterID] = LocalCharacter{CharacterID: f.CharacterID, Name: h.Listener, LastSeen: f.Started,
					Authorised: inVault(f.CharacterID)}
			}
		}
	}
	out := make([]LocalCharacter, 0, len(seen))
	for _, c := range seen {
		out = append(out, c)
	}
	return out, nil
}

// Line is one new gamelog line with the time cynod read it.
type Line struct {
	CharacterID int64  `json:"characterId"`
	Character   string `json:"character"`
	Text        string `json:"text"`
	ReceivedAt  int64  `json:"receivedAt"`
}

// FolderPoll is how often Tail looks again for log roots and Gamelogs folders that do not exist yet (the client has
// never run).
const FolderPoll = 5 * time.Second

// Tail follows the gamelogs of fixed roots until ctx ends; see TailLocate.
func Tail(ctx context.Context, roots []gamelog.Root, emit func(Line)) error {
	return TailLocate(ctx, func() []gamelog.Root { return roots }, emit)
}

// TailLocate follows the gamelogs of every root locate returns, until ctx ends. locate runs at once and then every
// FolderPoll: a root or a Gamelogs folder that appears later (a fresh install, a first client start) gets a tailer then.
// A folder that existed at the first scan is followed from its current end; one that appeared later is read from the
// first line, because nothing in it is old. The decision is a stat at scan time, not the Root's flag.
func TailLocate(ctx context.Context, locate func() []gamelog.Root, emit func(Line)) error {
	return tailLocate(ctx, locate, func(_ int, l Line) { emit(l) }, defaultTailOptions())
}

const (
	// ReadInterval is how often a tailer reads the files it follows.
	ReadInterval = 200 * time.Millisecond
	// ListEvery is how often a tailer lists its folder to find a new session file.
	ListEvery = 2 * time.Second
)

// tailOptions tunes tailLocate; zero fields take the defaults noted per field.
type tailOptions struct {
	FolderPoll time.Duration // how often locate runs again; zero: FolderPoll
	Interval   time.Duration // tailer read interval; zero: ReadInterval
	ListEvery  time.Duration // tailer folder listing interval; zero lists on every read
	Norm       func(string) string
	Kind       gamelog.FileKind           // the log family; zero: gamelogs
	Want       func(gamelog.LogFile) bool // which files of a folder to follow; nil: all
	EndOnly    bool                       // a folder that appears late is followed from its end too
	// OnTailer runs for every tailer, with its folder index (0, 1, ... in start order), before its Run starts.
	OnTailer func(folder int, t *gamelog.Tailer)
	// OnScanned runs once, after the first scan has started all its tailers (also when it found none).
	OnScanned func()
}

func defaultTailOptions() tailOptions {
	return tailOptions{FolderPoll: FolderPoll, Interval: ReadInterval, ListEvery: ListEvery, Norm: normPath}
}

// tailLocate is TailLocate with options and the folder index of each line.
func tailLocate(ctx context.Context, locate func() []gamelog.Root, emit func(folder int, l Line), o tailOptions) error {
	return tailFolders(ctx, locate, func(folder int, l gamelog.Line) {
		emit(folder, Line{CharacterID: l.CharacterID, Character: l.Character, Text: l.Text, ReceivedAt: time.Now().UnixMilli()})
	}, o)
}

// tailFolders runs one tailer per physical folder of the family o.Kind, handing on each line as it was read.
func tailFolders(ctx context.Context, locate func() []gamelog.Root, emit func(folder int, l gamelog.Line), o tailOptions) error {
	if o.FolderPoll <= 0 {
		o.FolderPoll = FolderPoll
	}
	if o.Interval <= 0 {
		o.Interval = ReadInterval
	}
	if o.Norm == nil {
		o.Norm = normPath
	}
	var wg sync.WaitGroup
	started := map[string]bool{}
	ticker := time.NewTicker(o.FolderPoll)
	defer ticker.Stop()
	for first := true; ; first = false {
		for _, r := range locate() {
			dir := r.GamelogsPath()
			if o.Kind == gamelog.KindChatlog {
				dir = r.ChatlogsPath()
			}
			key := o.Norm(dir) // one tailer per physical folder, however many spellings Locate reports
			if started[key] {
				continue
			}
			if fi, err := os.Stat(dir); err != nil || !fi.IsDir() {
				continue
			}
			started[key] = true
			folder := len(started) - 1
			t := gamelog.NewTailer(dir, o.Kind, gamelog.TailOptions{Interval: o.Interval, ListEvery: o.ListEvery, FromStart: !first && !o.EndOnly, Want: o.Want})
			if o.OnTailer != nil {
				o.OnTailer(folder, t)
			}
			wg.Add(1)
			go func() {
				defer wg.Done()
				_ = t.Run(ctx, func(l gamelog.Line) { emit(folder, l) })
			}()
		}
		if first && o.OnScanned != nil {
			o.OnScanned()
		}
		select {
		case <-ctx.Done():
			wg.Wait()
			return nil
		case <-ticker.C:
		}
	}
}

// normPath is the identity of a folder: symlinks resolved (the path as cleaned when it cannot be resolved yet), and
// case-folded on Windows.
func normPath(p string) string { return normPathOS(p, runtime.GOOS) }

func normPathOS(p, goos string) string {
	if r, err := filepath.EvalSymlinks(p); err == nil {
		p = r
	}
	p = filepath.Clean(p)
	if goos == "windows" {
		p = strings.ToLower(p)
	}
	return p
}
