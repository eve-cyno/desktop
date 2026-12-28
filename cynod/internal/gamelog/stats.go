package gamelog

import (
	"sort"
	"sync"
)

// StatsWindow is the number of recent event lines the parsed share covers.
const StatsWindow = 200

// CharStat is the per-character parsed-share report.
type CharStat struct {
	CharacterID int64   `json:"characterId"`
	Listener    string  `json:"listener"`
	LastLineAt  int64   `json:"lastLineAt"`
	ParsedShare float64 `json:"parsedShare"`
	EventLines  int     `json:"eventLines"`
}

type charAcc struct {
	listener   string
	lastLineAt int64
	ring       [StatsWindow]bool // true: recognised
	n          int               // filled entries, <= StatsWindow
	next       int
	hits       int
}

// Stats tracks the parsed share per character.
type Stats struct {
	mu    sync.Mutex
	chars map[int64]*charAcc
}

// NewStats returns an empty Stats.
func NewStats() *Stats { return &Stats{chars: map[int64]*charAcc{}} }

// Observe records one line. An event line is a line in category combat or
// mining, or any recognised line. timestamped lines move LastLineAt to rx;
// lines without a timestamp are not counted. An empty listener is replaced
// once a later call carries the name.
func (s *Stats) Observe(characterID int64, listener string, ev Event, timestamped bool, rx int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c := s.chars[characterID]
	if c == nil {
		c = &charAcc{}
		s.chars[characterID] = c
	}
	if c.listener == "" && listener != "" {
		c.listener = listener
	}
	if !timestamped {
		return
	}
	c.lastLineAt = rx
	rec := Recognised(ev)
	if !(ev.Category == "combat" || ev.Category == "mining" || rec) {
		return
	}
	if c.n == StatsWindow {
		if c.ring[c.next] {
			c.hits--
		}
	} else {
		c.n++
	}
	c.ring[c.next] = rec
	if rec {
		c.hits++
	}
	c.next = (c.next + 1) % StatsWindow
}

// List returns the stats sorted by CharacterID.
func (s *Stats) List() []CharStat {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]CharStat, 0, len(s.chars))
	for id, c := range s.chars {
		share := 1.0
		if c.n > 0 {
			share = float64(c.hits) / float64(c.n)
		}
		out = append(out, CharStat{CharacterID: id, Listener: c.listener, LastLineAt: c.lastLineAt, ParsedShare: share, EventLines: c.n})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CharacterID < out[j].CharacterID })
	return out
}
