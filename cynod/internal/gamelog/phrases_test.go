package gamelog

import (
	"sort"
	"testing"

	"github.com/stretchr/testify/require"
)

func producedPhrases() map[string]bool {
	p := NewEnglishParser()
	got := map[string]bool{}
	for _, tc := range parseCases() {
		if ev, ok := p.Parse(tc.line); ok && ev.Phrase != "" {
			got[ev.Phrase] = true
		}
	}
	for _, tc := range directionCases() {
		if ev, ok := p.ParseAs(tc.line, tc.listener); ok && ev.Phrase != "" {
			got[ev.Phrase] = true
		}
	}
	return got
}

func TestEveryPhraseHasAStatus(t *testing.T) {
	produced := producedPhrases()
	for id := range produced {
		_, ok := EnglishPhrases[id]
		require.True(t, ok, "phrase %q has no status", id)
	}
	for id := range EnglishPhrases {
		require.True(t, produced[id], "phrase %q is not produced by any test case", id)
	}
}

func TestVerifiedMatchesTheScan(t *testing.T) {
	want := []string{
		"DamageIn.npc", "DamageIn.player", "DamageOut", "MissIn", "RemoteRep.armor.out", "RemoteRep.shield.out",
		"RemoteRep.in.armor", "RemoteRep.in.shield", "RemoteRep.capacitor", "RemoteRep.in.capacitor",
		"NeutOut", "JamIn", "JamOut",
		"NeutIn.colour", "NosIn", "NosOut", "WarpPoint.in", "WarpPoint.out", "MiningYield", "MiningCrit", "MiningResidue", "MiningCompress",
		"StopHoldFull.cargo", "StopDepleted.shadow", "StopTargetLost.designated", "Notice.Jump", "Notice.Undock",
	}
	var got []string
	for id, st := range EnglishPhrases {
		require.Contains(t, []PhraseStatus{Verified, Unverified}, st, id)
		if st == Verified {
			got = append(got, id)
		}
	}
	sort.Strings(want)
	sort.Strings(got)
	require.Equal(t, want, got)
}

// Every recognised line (not Unknown, not a generic Notice) carries a phrase id,
// except the allowlisted cases below.
func TestRecognisedEventsHaveAPhrase(t *testing.T) {
	allow := map[string]bool{
		"between two others: no direction": true, // a scramble with no direction has no phrase
	}
	p := NewEnglishParser()
	check := func(name, line, listener string) {
		ev, ok := p.ParseAs(line, listener)
		require.True(t, ok, name)
		if ev.Kind == KindUnknown || (ev.Kind == KindNotice && ev.Notice == "") {
			return
		}
		if allow[name] {
			require.Empty(t, ev.Phrase, name)
			return
		}
		require.NotEmpty(t, ev.Phrase, "%s: kind %s has no phrase id", name, ev.Kind)
	}
	for _, tc := range parseCases() {
		check(tc.name, tc.line, "")
	}
	for _, tc := range directionCases() {
		check(tc.name, tc.line, tc.listener)
	}
}
