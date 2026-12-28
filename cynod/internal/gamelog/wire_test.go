package gamelog

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

var wireSrc = Source{Folder: 2, Listener: "Testpilot", CharacterID: 4242, Rx: 1700000000123}

func wireTime() time.Time { return time.Date(2026, 8, 28, 16, 23, 51, 0, time.UTC) }

func TestToWireKinds(t *testing.T) {
	ev := func(k Kind) Event { return Event{Time: wireTime(), Kind: k, Phrase: "x"} }

	w, ok := ToWire(ev(KindRemoteRepIn), wireSrc)
	require.True(t, ok)
	require.Equal(t, "RepIn", w.Kind)
	require.Equal(t, 1, w.V)
	require.Equal(t, 2, w.F)
	require.Equal(t, "Testpilot", w.Listener)
	require.Equal(t, int64(4242), w.CharacterID)
	require.Equal(t, wireTime().UnixMilli(), w.T)
	require.Equal(t, wireSrc.Rx, w.Rx)

	w, ok = ToWire(ev(KindRemoteRepOut), wireSrc)
	require.True(t, ok)
	require.Equal(t, "RepOut", w.Kind)

	w, ok = ToWire(ev(KindNeutIn), wireSrc)
	require.True(t, ok)
	require.Equal(t, "NeutIn", w.Kind)

	_, ok = ToWire(Event{Time: wireTime(), Kind: KindUnknown}, wireSrc)
	require.False(t, ok)
	_, ok = ToWire(Event{Time: wireTime(), Kind: KindNotice}, wireSrc)
	require.False(t, ok, "generic notice")

	w, ok = ToWire(Event{Time: wireTime(), Kind: KindNotice, Notice: NoticeJump, Entity: "Somewhere", Phrase: "Notice.Jump"}, wireSrc)
	require.True(t, ok)
	require.Equal(t, "Notice", w.Kind)
	require.Equal(t, "Jump", w.Notice)
	require.Empty(t, w.Entity)
}

// A scramble/disruption line where neither side is the listener
// has no direction and never becomes a wire event; a jam always has one.
func TestToWireDropsDirectionlessEwar(t *testing.T) {
	for _, kind := range []string{"scramble", "disruption"} {
		_, ok := ToWire(Event{Time: wireTime(), Kind: KindEwar, Ewar: kind}, wireSrc)
		require.False(t, ok, kind)
		w, ok := ToWire(Event{Time: wireTime(), Kind: KindEwar, Ewar: kind, Direction: Incoming, Phrase: "WarpPoint.in"}, wireSrc)
		require.True(t, ok, kind)
		require.Equal(t, "in", w.Direction)
		require.Equal(t, kind, w.Ewar)
	}
	w, ok := ToWire(Event{Time: wireTime(), Kind: KindEwar, Ewar: "jam", Phrase: "JamIn"}, wireSrc)
	require.True(t, ok)
	require.Equal(t, "jam", w.Ewar)
}

func TestToWireJSONKeys(t *testing.T) {
	ev := Event{
		Time: wireTime(), Category: "combat", Kind: KindDamageIn, Raw: "raw", Text: "text",
		Amount: 120, Entity: "Rat", Quality: "hits", Color: "ffcc0000", Phrase: "DamageIn.npc",
	}
	w, ok := ToWire(ev, wireSrc)
	require.True(t, ok)
	b, err := json.Marshal(w)
	require.NoError(t, err)
	var m map[string]any
	require.NoError(t, json.Unmarshal(b, &m))
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	require.ElementsMatch(t, []string{"v", "f", "listener", "characterId", "t", "rx", "kind", "amount", "entity", "quality"}, keys)
}

func TestRecognised(t *testing.T) {
	require.True(t, Recognised(Event{Phrase: "MiningYield"}))
	require.False(t, Recognised(Event{}))
}
