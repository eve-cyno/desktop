package engine

import (
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"testing"

	"github.com/stretchr/testify/require"
)

// nullOK lists the wire paths where null is legal: the nullable stat of the finite-number contract
// (capacitor.secondsToEmpty, stable capacitors never empty) and the structural nulls of the slot indexes.
var nullOK = regexp.MustCompile(`^(\.stats\.capacitor\.secondsToEmpty|\.perModule\[\]\.index|\.violations\[\]\.subject\.index)$`)

// requireNullsOnlyWhereAllowed walks decoded JSON; a null anywhere else (what encodeResult writes for a non-finite
// float) fails.
func requireNullsOnlyWhereAllowed(t *testing.T, label string, v any, path string) {
	t.Helper()
	switch x := v.(type) {
	case nil:
		require.Regexp(t, nullOK, path, "%s: unexpected null", label)
	case float64:
		require.False(t, math.IsNaN(x) || math.IsInf(x, 0), "%s: %s", label, path)
	case []any:
		for _, e := range x {
			requireNullsOnlyWhereAllowed(t, label, e, path+"[]")
		}
	case map[string]any:
		for k, e := range x {
			requireNullsOnlyWhereAllowed(t, label, e, path+"."+k)
		}
	}
}

// raceHullStride is how many hulls apart the -race run samples TestEveryNumberIsFiniteOverEveryEmptyHull.
const raceHullStride = 5

func requireFiniteResult(t *testing.T, e *Engine, label string, ef EngineFit) {
	t.Helper()
	for _, method := range []string{"evaluate", "validate"} {
		raw, err := invokeRaw(t, e, method, EvalReq{Fit: ef, Skills: SkillInput{Kind: "allV"}})
		require.NoError(t, err, label)
		var v any
		require.NoError(t, json.Unmarshal(raw, &v), label)
		requireNullsOnlyWhereAllowed(t, label+"/"+method, v, "")
		if method == "evaluate" {
			var r EvalResp
			require.NoError(t, json.Unmarshal(raw, &r), label)
			for _, f := range r.Flags.Estimated {
				require.NotEqual(t, notComputable, f.Reason, "%s: a stock hull needs no clamp (%s)", label, f.Block)
			}
		}
	}
}

func emptyFit(hull int) EngineFit {
	return EngineFit{HullTypeID: hull, Modules: []Module{}, Drones: []Drone{}, Cargo: []Stack{}, Implants: []int{}}
}

func TestEveryNumberIsFiniteOverGoldenFits(t *testing.T) {
	e := sharedEngine(t)
	for _, name := range goldenNames() {
		requireFiniteResult(t, e, name, toEngineFit(goldenFit(t, e, name)))
	}
}

// Every ship of the SDE with nothing fitted: capsules, shuttles, one hull of each class and every other, so a hull
// with zero capacitor, speed, agility or scan resolution is covered if the SDE has one.
func TestEveryNumberIsFiniteOverEveryEmptyHull(t *testing.T) {
	e := sharedEngine(t)
	n := 0
	for _, s := range e.Search {
		if s.Category != "ship" {
			continue
		}
		n++
		// Under -race (about 40x slower, 193 s for every hull) every raceHullStride-th hull is checked; the search index is
		// sorted by name, so the sample still spans every class. A plain run checks every hull.
		if raceDetector && n%raceHullStride != 0 {
			continue
		}
		requireFiniteResult(t, e, fmt.Sprintf("%s (%d)", s.Name, s.TypeID), emptyFit(s.TypeID))
	}
	require.Greater(t, n, 100)
	// the named hulls are always checked
	for _, name := range []string{"Capsule", "Rifter", "Drake", "Megathron", "Tengu"} {
		requireFiniteResult(t, e, name, emptyFit(idOf(t, e, name)))
	}
}

func TestEveryNumberIsFiniteForPassiveAndDroneBoats(t *testing.T) {
	e := sharedEngine(t)
	dc := idOf(t, e, "Damage Control II")
	pass := emptyFit(idOf(t, e, "Rifter"))
	pass.Modules = []Module{{Group: "low", Index: ip(0), TypeID: dc, State: "online"}}
	requireFiniteResult(t, e, "passive only", pass)
	for _, hull := range []string{"Vexor", "Ishtar", "Dominix"} {
		requireFiniteResult(t, e, hull+" with no drones", emptyFit(idOf(t, e, hull)))
	}
}

func TestClampStatsZeroesNonFiniteAndFlagsOncePerBlock(t *testing.T) {
	s := FitStats{DPS: DPSBlock{PerWeapon: []WeaponDPS{{Weapon: "w", Theoretical: math.NaN()}}}, Range: []RangeEntry{}}
	s.DPS.Total = math.Inf(1)
	s.Tank.EHP = math.Inf(-1)
	s.Tank.Shield.Resists.EM = math.NaN()
	s.Navigation.AlignTime = math.NaN()
	s.Volley = 7
	c := &clamper{}
	clampStats(c, &s)
	require.Equal(t, 0.0, s.DPS.PerWeapon[0].Theoretical)
	require.Equal(t, 0.0, s.DPS.Total)
	require.Equal(t, 0.0, s.Tank.EHP)
	require.Equal(t, 0.0, s.Tank.Shield.Resists.EM)
	require.Equal(t, 0.0, s.Navigation.AlignTime)
	require.Equal(t, 7.0, s.Volley, "finite values stay")
	require.Equal(t, []EstimatedFlag{
		{Block: "dps", Reason: "not computable for this fit"},
		{Block: "tank", Reason: "not computable for this fit"},
		{Block: "navigation", Reason: "not computable for this fit"},
	}, c.addTo(nil))
	// a clean projection adds nothing
	c2 := &clamper{}
	clampStats(c2, &FitStats{})
	require.Empty(t, c2.addTo(nil))
}

func TestClampReportZeroesResourcesAndViolationAmounts(t *testing.T) {
	r := report{Violations: []Violation{{Code: "cpu", Use: &FitUse{Used: math.NaN(), Capacity: 5}, Consumers: []ConsumerAmount{{Amount: math.Inf(1)}}}}}
	r.Resources.PG = FitUse{Used: 1, Capacity: math.Inf(1)}
	r.PerModule = []PerModule{{CPU: math.NaN(), PG: 2}}
	require.True(t, clampReport(&r))
	require.Equal(t, FitUse{Used: 1, Capacity: 0}, r.Resources.PG)
	require.Equal(t, 0.0, r.PerModule[0].CPU)
	require.Equal(t, 0.0, r.Violations[0].Use.Used)
	require.Equal(t, 0.0, r.Violations[0].Consumers[0].Amount)
	require.False(t, clampReport(&report{}))
}
