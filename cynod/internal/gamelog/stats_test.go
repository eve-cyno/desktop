package gamelog

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func combatLine(recognised bool) Event {
	ev := Event{Category: "combat", Kind: KindUnknown}
	if recognised {
		ev.Kind, ev.Phrase = KindDamageIn, "DamageIn.npc"
	}
	return ev
}

func TestStatsShare(t *testing.T) {
	s := NewStats()
	require.Empty(t, s.List())

	// none: share 1, zero lines
	s.Observe(1, "A", Event{Category: "notify", Kind: KindNotice}, true, 100)
	l := s.List()
	require.Len(t, l, 1)
	require.Equal(t, 1.0, l[0].ParsedShare)
	require.Equal(t, 0, l[0].EventLines)
	require.Equal(t, int64(100), l[0].LastLineAt)

	for i := 0; i < 8; i++ {
		s.Observe(1, "A", combatLine(true), true, int64(200+i))
	}
	for i := 0; i < 2; i++ {
		s.Observe(1, "A", combatLine(false), true, int64(300+i))
	}
	// generic notify lines do not count
	s.Observe(1, "A", Event{Category: "notify", Kind: KindNotice}, true, 400)
	s.Observe(1, "A", Event{Category: "notify", Kind: KindUnknown}, true, 401)
	l = s.List()
	require.InDelta(t, 0.8, l[0].ParsedShare, 1e-9)
	require.Equal(t, 10, l[0].EventLines)
	require.Equal(t, int64(401), l[0].LastLineAt)

	// a recognised notify stop line counts in both
	s.Observe(1, "A", Event{Category: "notify", Kind: KindMiningStop, Phrase: "Stop.x"}, true, 500)
	l = s.List()
	require.Equal(t, 11, l[0].EventLines)
	require.InDelta(t, 9.0/11.0, l[0].ParsedShare, 1e-9)

	// untimestamped line does not move LastLineAt
	s.Observe(1, "A", combatLine(true), false, 999)
	require.Equal(t, int64(500), s.List()[0].LastLineAt)
}

func TestStatsWindowRolls(t *testing.T) {
	s := NewStats()
	for i := 0; i < StatsWindow; i++ {
		s.Observe(1, "A", combatLine(false), true, int64(i))
	}
	require.Equal(t, 0.0, s.List()[0].ParsedShare)
	for i := 0; i < StatsWindow; i++ {
		s.Observe(1, "A", combatLine(true), true, int64(1000+i))
	}
	l := s.List()[0]
	require.Equal(t, StatsWindow, l.EventLines)
	require.Equal(t, 1.0, l.ParsedShare)
	for i := 0; i < 100; i++ {
		s.Observe(1, "A", combatLine(false), true, int64(2000+i))
	}
	l = s.List()[0]
	require.Equal(t, StatsWindow, l.EventLines)
	require.InDelta(t, 0.5, l.ParsedShare, 1e-9)
}

func TestStatsListenerLate(t *testing.T) {
	s := NewStats()
	s.Observe(7, "", combatLine(true), true, 1)
	require.Equal(t, "", s.List()[0].Listener)
	s.Observe(7, "Late", combatLine(true), true, 2)
	require.Equal(t, "Late", s.List()[0].Listener)
	s.Observe(7, "", combatLine(true), true, 3)
	require.Equal(t, "Late", s.List()[0].Listener)
}

func TestStatsSorted(t *testing.T) {
	s := NewStats()
	s.Observe(9, "C", combatLine(true), true, 1)
	s.Observe(3, "A", combatLine(true), true, 1)
	s.Observe(5, "B", combatLine(true), true, 1)
	l := s.List()
	require.Equal(t, []int64{3, 5, 9}, []int64{l[0].CharacterID, l[1].CharacterID, l[2].CharacterID})
}
