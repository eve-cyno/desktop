package gamelog

import (
	"testing"

	"github.com/stretchr/testify/require"
)

// The bodies host/src/testmode-gamelog-gen.ts writes for the live multiclient checks (MCP-live-*). host/src/selftest-mcgen.ts reads this file and
// checks that every body of that generator is listed here, so a change of a line shape there must show up here, against the real parser.
func TestSyntheticLiveLines(t *testing.T) {
	p := NewEnglishParser()
	for _, tc := range []struct {
		name   string
		body   string
		kind   Kind
		amount int
		player bool
		ewar   string
		crit   bool
		stop   StopReason
	}{
		{"npc hit", `(combat) 120 from Anchoring Testbug - Hits`, KindDamageIn, 120, false, "", false, ""},
		{"player hit", `(combat) 120 from Garmur // Test Pilot 9 FAKE.CO / - Hits`, KindDamageIn, 120, true, "", false, ""},
		{"scramble", `(combat) Warp scramble attempt from Anchoring Testbug to you!`, KindEwar, 0, false, "scramble", false, ""},
		{"disruption", `(combat) Warp disruption attempt from Anchoring Testbug to you!`, KindEwar, 0, false, "disruption", false, ""},
		{"mined", `(mining) You mined <b>63</b> units of <b>Veldspar</b>`, KindMiningYield, 63, false, "", false, ""},
		{"crit", `(mining) Critical mining success! You mined an additional 21 units of Veldspar`, KindMiningYield, 21, false, "", true, ""},
		{"residue", `(mining) Additional 12 units depleted from asteroid as residue`, KindMiningResidue, 12, false, "", false, ""},
		{"cargo full", `(notify) Your ORE Strip Miner has completed operations. Ship's cargo hold is full.`, KindMiningStop, 0, false, "", false, HoldFull},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := p.Parse(testTS + tc.body)
			require.True(t, ok)
			require.Equal(t, tc.kind, got.Kind)
			require.Equal(t, tc.amount, got.Amount)
			require.Equal(t, tc.player, got.EntityIsPlayer)
			require.Equal(t, tc.ewar, got.Ewar)
			require.Equal(t, tc.crit, got.Crit)
			require.Equal(t, tc.stop, got.Stop)
		})
	}
}
