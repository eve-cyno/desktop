package logs

import (
	"context"
	"errors"
	"io/fs"
	"regexp"
	"slices"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/eve-cyno/desktop/cynod/internal/gamelog"
)

const (
	// chatTextMax is the most characters of one chat line that leave cynod.
	chatTextMax = 1024
	// chatSpeakerMax is the longest name a line may carry; the host refuses a longer one anyway.
	chatSpeakerMax = 256
	// chatRunSlack is how far before the start of its run a line may be. A log line has the game's time and the run the PC's,
	// so this covers a clock that is off; with a worse clock the first lines of a run fall out until it catches up.
	chatRunSlack = 15 * time.Minute
	// chatBackSlack is how far behind the newest line of its channel a line may be: listeners write a little apart. Older
	// is a file read again from its start, which a tailer does when a file goes away and comes back.
	chatBackSlack = 2 * time.Minute
	// chatDedupeWindow is how far apart two characters can hear one line: the same words by the same speaker inside it
	// are one line, however many clients wrote it.
	chatDedupeWindow = 5 * time.Second
	chatDedupeMax    = 1024
	chatSystem       = "EVE System"
	chatTimeLayout   = "2006.01.02 15:04:05"
	// downtimeHour is the daily server restart, UTC.
	downtimeHour = 11
)

// ChatLine is one line of a picked channel. It says who wrote it, never which of the user's characters heard it.
type ChatLine struct {
	Channel string `json:"channel"`
	At      int64  `json:"at"` // log time, epoch milliseconds
	Speaker string `json:"speaker"`
	Text    string `json:"text"`
}

// ChatState is how one picked channel is doing. Following is true when a session of it started after the last
// downtime: with "Log Chat to File" off no file qualifies. A client closed today still counts, so a quiet channel reads
// as quiet, which is true.
type ChatState struct {
	Channel    string `json:"channel"`
	Following  bool   `json:"following"`
	LastLineAt *int64 `json:"lastLineAt"`
}

var chatLineRE = regexp.MustCompile(`^\s*\[ (\d{4}\.\d{2}\.\d{2} \d{2}:\d{2}:\d{2}) \] (.+?) > (.*)$`)

// ParseChatLine reads `[ YYYY.MM.DD HH:MM:SS ] Speaker > text`. A header line or a fragment of a line is not ok.
func ParseChatLine(raw string) (at int64, speaker, text string, ok bool) {
	m := chatLineRE.FindStringSubmatch(raw)
	if m == nil {
		return 0, "", "", false
	}
	ts, err := time.ParseInLocation(chatTimeLayout, m[1], time.UTC)
	if err != nil {
		return 0, "", "", false
	}
	return ts.UnixMilli(), m[2], m[3], true
}

type dedupeKey struct{ channel, speaker, text string }

// Dedupe tells a line heard again from a line said again. It is safe for concurrent use, and it holds at most max lines:
// past that the oldest goes first.
type Dedupe struct {
	window time.Duration

	mu    sync.Mutex
	first map[dedupeKey]time.Time
	ring  []dedupeKey
	next  int
}

// NewDedupe returns an empty Dedupe.
func NewDedupe(window time.Duration, max int) *Dedupe {
	return &Dedupe{window: window, first: make(map[dedupeKey]time.Time, max), ring: make([]dedupeKey, 0, max)}
}

// Seen reports whether this line was heard within the window of its first hearing. The window is not extended by a
// repeat, so the same words said again later are a new line.
func (d *Dedupe) Seen(channel, speaker, text string, at time.Time) bool {
	k := dedupeKey{channel, speaker, text}
	d.mu.Lock()
	defer d.mu.Unlock()
	if first, ok := d.first[k]; ok {
		if diff := at.Sub(first); diff <= d.window && diff >= -d.window {
			return true
		}
		d.first[k] = at
		return false
	}
	if len(d.ring) < cap(d.ring) {
		d.ring = append(d.ring, k)
	} else {
		delete(d.first, d.ring[d.next])
		d.ring[d.next] = k
		d.next = (d.next + 1) % len(d.ring)
	}
	d.first[k] = at
	return false
}

func (d *Dedupe) size() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	return len(d.first)
}

// ChatStream follows the picked channels in every Chatlogs folder. It reads no other channel: a file is passed over on
// its name, and a line counts only when the file's own header names a picked channel. One run serves one set of picks: a
// running tailer cannot widen its filter, because a newly wanted file would be read from its first byte and bring old
// chat into an alarm. So a change of picks ends the run and starts another, which starts every file at its end; what is
// written during the swap is lost, and that happens only when the user edits the picks.
type ChatStream struct {
	parent context.Context
	locate func() []gamelog.Root
	emit   func(ChatLine)
	opts   tailOptions
	now    func() time.Time

	mu    sync.Mutex // guards picks and run; held while a run starts or stops
	picks []string   // sorted, no repeats
	run   *chatRun

	lastMu sync.Mutex
	last   map[string]int64 // channel to the log time of its newest line
}

type chatRun struct {
	cancel context.CancelFunc
	done   chan struct{}
}

// NewChatStream returns a stopped ChatStream. emit must return quickly. Everything ends with parent.
func NewChatStream(parent context.Context, locate func() []gamelog.Root, emit func(ChatLine)) *ChatStream {
	return newChatStream(parent, locate, emit, chatOptions(defaultTailOptions()), time.Now)
}

func newChatStream(parent context.Context, locate func() []gamelog.Root, emit func(ChatLine), o tailOptions, now func() time.Time) *ChatStream {
	return &ChatStream{parent: parent, locate: locate, emit: emit, opts: o, now: now, last: map[string]int64{}}
}

// chatOptions turns tail options into chat ones. A Chatlogs folder that appears late is still followed from its end: a
// gamelog replay can take old lines, an alarm cannot.
func chatOptions(o tailOptions) tailOptions {
	o.Kind, o.EndOnly = gamelog.KindChatlog, true
	return o
}

// Set replaces the picks. An empty set stops the stream. The same set again does nothing. When Set returns, the old run
// has ended and emit gets nothing from it.
func (c *ChatStream) Set(channels []string) {
	picks := slices.Clone(channels)
	slices.Sort(picks)
	picks = slices.Compact(picks)
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.parent.Err() != nil { // the stream is over: nothing starts again
		picks = nil
	}
	if slices.Equal(picks, c.picks) {
		return
	}
	if c.run != nil {
		c.run.cancel()
		<-c.run.done
		c.run = nil
	}
	c.picks = picks
	if len(picks) == 0 {
		return
	}
	wanted := make(map[string]bool, len(picks))
	for _, p := range picks {
		wanted[p] = true
	}
	ctx, cancel := context.WithCancel(c.parent)
	r := &chatRun{cancel: cancel, done: make(chan struct{})}
	seen := NewDedupe(chatDedupeWindow, chatDedupeMax)
	floor := c.now().Add(-chatRunSlack).UnixMilli()
	o := c.opts
	o.Want = func(f gamelog.LogFile) bool { return wanted[f.Channel] }
	go func() {
		defer close(r.done)
		_ = tailFolders(ctx, c.locate, func(_ int, l gamelog.Line) { c.handle(wanted, seen, floor, l) }, o)
	}()
	c.run = r
}

func (c *ChatStream) handle(wanted map[string]bool, seen *Dedupe, floor int64, l gamelog.Line) {
	if !wanted[l.ChannelName] {
		return // the file's name said a picked channel; its header does not, or could not be read
	}
	at, speaker, text, ok := ParseChatLine(l.Text)
	if !ok || speaker == chatSystem || text == "" || at < floor || utf8.RuneCountInString(speaker) > chatSpeakerMax {
		return
	}
	text = capText(text)
	if !c.advance(l.ChannelName, at) {
		return
	}
	if !seen.Seen(l.ChannelName, speaker, text, time.UnixMilli(at)) {
		c.emit(ChatLine{Channel: l.ChannelName, At: at, Speaker: speaker, Text: text})
	}
}

// advance records the newest line of a channel and answers false for a line far behind it: nothing old is delivered, even
// when a tailer reads a file again from its start. A line dated in the future moves the mark only so far.
func (c *ChatStream) advance(channel string, at int64) bool {
	c.lastMu.Lock()
	defer c.lastMu.Unlock()
	newest := c.last[channel]
	if at < newest-chatBackSlack.Milliseconds() {
		return false
	}
	if mark := min(at, c.now().Add(chatRunSlack).UnixMilli()); mark > newest {
		c.last[channel] = mark
	}
	return true
}

func capText(s string) string {
	if utf8.RuneCountInString(s) <= chatTextMax {
		return s
	}
	n := 0
	for i := range s {
		if n == chatTextMax {
			return s[:i]
		}
		n++
	}
	return s
}

// State says how each picked channel is doing, in the order of the names.
func (c *ChatStream) State() []ChatState {
	c.mu.Lock()
	picks := slices.Clone(c.picks)
	c.mu.Unlock()
	out := make([]ChatState, 0, len(picks))
	if len(picks) == 0 {
		return out
	}
	following := c.following(picks, lastDowntime(c.now()))
	c.lastMu.Lock()
	defer c.lastMu.Unlock()
	for _, p := range picks {
		st := ChatState{Channel: p, Following: following[p]}
		if at, ok := c.last[p]; ok {
			st.LastLineAt = &at
		}
		out = append(out, st)
	}
	return out
}

func (c *ChatStream) following(picks []string, since time.Time) map[string]bool {
	out := map[string]bool{}
	for _, f := range c.chatFiles() {
		if out[f.Channel] || !slices.Contains(picks, f.Channel) {
			continue
		}
		if h, err := gamelog.ReadHeader(f.Path, gamelog.KindChatlog); err == nil && h.ChannelName == f.Channel && h.SessionStarted.After(since) {
			out[f.Channel] = true
		}
	}
	return out
}

// chatFiles is the newest file per character and channel of every Chatlogs folder that can be listed.
func (c *ChatStream) chatFiles() []gamelog.LogFile {
	var out []gamelog.LogFile
	for _, r := range c.locate() {
		if files, err := gamelog.ListFiles(r.ChatlogsPath(), gamelog.KindChatlog); err == nil {
			out = append(out, gamelog.NewestPerCharacter(files)...)
		}
	}
	return out
}

// Channels lists the names of the channels seen in the Chatlogs folders, from the file names alone: no file is opened.
func (c *ChatStream) Channels() ([]string, error) {
	out := []string{}
	for _, r := range c.locate() {
		files, err := gamelog.ListFiles(r.ChatlogsPath(), gamelog.KindChatlog)
		if errors.Is(err, fs.ErrNotExist) {
			continue // no client has written here yet
		}
		if err != nil {
			return nil, err
		}
		for _, f := range files {
			out = append(out, f.Channel)
		}
	}
	slices.Sort(out)
	return slices.Compact(out), nil
}

// lastDowntime is the newest daily restart at or before now.
func lastDowntime(now time.Time) time.Time {
	u := now.UTC()
	t := time.Date(u.Year(), u.Month(), u.Day(), downtimeHour, 0, 0, 0, time.UTC)
	if t.After(u) {
		t = t.AddDate(0, 0, -1)
	}
	return t
}
