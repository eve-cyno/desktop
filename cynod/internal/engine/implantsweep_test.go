package engine

import (
	"context"
	"os"
	"sync"
	"testing"

	"eve-cyno.dev/go/data/fit/gofa"
	"github.com/stretchr/testify/require"
)

// sweepEntry is the answer of ImplantBonuses for one implant alone: the engine's own result and the wire form built from it.
type sweepEntry struct {
	TypeID int
	Slot   int
	Raw    gofa.ImplantBonusResult
	Wire   ImplantBonusesResp
}

var (
	sweepOnce sync.Once
	sweepAll  []sweepEntry
	sweepErr  error
)

// sweepMustHave are implants a sampled sweep always keeps: SM-701 (ship), DD-1001 (skills), a group-scoped one (27147), a
// pilot-scoped one (33807), the one whose group 475 has no name in the pack (24663), the Crystal Alpha, the Grail Omega and
// the Wedge pair, so the sampled sweep still meets every kind and every special case the tests below name.
var sweepMustHave = map[int]bool{27105: true, 54543: true, 27147: true, 33807: true, 24663: true, 22107: true, 31959: true, 88125: true, 88130: true}

// sweepStride is how many implants a -race run skips between two it checks. The sweep costs about 140 s under -race and 14 s
// without it; the package has a 10 minute budget under -race (the gate's go-test step), so a -race run checks every 8th implant
// plus sweepMustHave and a run without -race checks them all. ENGINE_FULL_SWEEP=1 forces the full sweep under -race.
const sweepStride = 8

// implantSweep runs ImplantBonuses once per implant of the pack, alone, and shares the answers between the tests that sweep
// (TestImplantBonusesRowsAreReadByEffects, TestImplantBonusTargetsScopes): each used to run its own pass, twice over in one of them.
func implantSweep(t *testing.T) []sweepEntry {
	t.Helper()
	e := sharedEngine(t)
	sweepOnce.Do(func() {
		sample := raceDetector && os.Getenv("ENGINE_FULL_SWEEP") != "1"
		i := 0
		for _, s := range e.Search {
			if s.Category != "implant" {
				continue
			}
			i++
			if sample && i%sweepStride != 0 && !sweepMustHave[s.TypeID] {
				continue
			}
			res, err := e.Gofa.ImplantBonuses(context.Background(), []int{s.TypeID})
			if err != nil {
				sweepErr = err
				return
			}
			sweepAll = append(sweepAll, sweepEntry{TypeID: s.TypeID, Slot: s.ImplantSlot, Raw: res, Wire: e.implantBonusResp(res)})
		}
	})
	require.NoError(t, sweepErr)
	require.NotEmpty(t, sweepAll)
	return sweepAll
}
