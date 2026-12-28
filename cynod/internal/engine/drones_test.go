package engine

import (
	"encoding/json"
	"os"
	"os/exec"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"eve-cyno.dev/go/data/fit"
)

const droneChildEnv = "ENGINE_DRONE_CHILD"

func vexorWithDrones(t *testing.T, e *Engine, qty, active int) EngineFit {
	t.Helper()
	ef := toEngineFit(goldenFit(t, e, "vexor.eft"))
	hob := idOf(t, e, "Hobgoblin I")
	ef.Drones = []Drone{{TypeID: hob, Quantity: qty, Active: active}}
	return ef
}

func TestEvaluateHugeDroneStackIsBounded(t *testing.T) {
	e := sharedEngine(t)
	ef := vexorWithDrones(t, e, 2147483647, 5)
	start := time.Now()
	r := evaluate(t, e, ef, nil)
	require.Less(t, time.Since(start), 5*time.Second)
	require.Equal(t, 5, r.Stats.Drones.Active)
	require.Equal(t, 2147483647, r.Stats.Drones.InBay)
	require.Equal(t, r.Resources.DroneBay.Used, r.Stats.Drones.BayUsed)
	require.Greater(t, r.Stats.Drones.BayUsed, 0.0)
}

func TestEvaluateEFTHugeDroneLineIsBounded(t *testing.T) {
	e := sharedEngine(t)
	text := readGolden(t, "vexor.eft") + "\n\nHobgoblin I x2147483647\n"
	var p ParseResp
	invoke(t, e, "parse", ParseReq{Text: text}, &p)
	require.Len(t, p.Fits, 1)
	start := time.Now()
	r := evaluate(t, e, p.Fits[0].Fit, nil)
	require.Less(t, time.Since(start), 5*time.Second)
	require.LessOrEqual(t, r.Stats.Drones.Active, 5)
}

// TestDroneChild is the body of the re-exec below: the real Run with a 256 MiB cap serves the huge stack.
func TestDroneChild(t *testing.T) {
	if os.Getenv(droneChildEnv) != "1" {
		t.Skip("child of TestEvaluateHugeDroneStackSurvivesMemCap")
	}
	e := sharedEngine(t)
	body, err := json.Marshal(req(1, "evaluate", EvalReq{Fit: vexorWithDrones(t, e, 2147483647, 5), Skills: SkillInput{Kind: "allV"}}))
	require.NoError(t, err)
	s := startRun(t, Options{MemCapMB: 256})
	s.ready(t)
	s.sendRaw(t, append(body, '\n'))
	res, code, msg := s.reply(t, 1)
	require.Empty(t, code, msg)
	require.NotEmpty(t, res)
}

func TestEvaluateHugeDroneStackSurvivesMemCap(t *testing.T) {
	cmd := exec.CommandContext(t.Context(), os.Args[0], "-test.run=^TestDroneChild$", "-test.v")
	cmd.Env = append(os.Environ(), droneChildEnv+"=1")
	out, err := cmd.CombinedOutput()
	require.NoError(t, err, "the engine under a 256 MiB cap must serve the stack; output: %s", out)
}

func TestEvaluateOnlyActiveDronesLaunch(t *testing.T) {
	e := sharedEngine(t)
	one := evaluate(t, e, vexorWithDrones(t, e, 1, 1), nil)
	five1 := evaluate(t, e, vexorWithDrones(t, e, 5, 1), nil)
	require.Greater(t, one.Stats.DPS.Drones, 0.0)
	require.InDelta(t, one.Stats.DPS.Drones, five1.Stats.DPS.Drones, 1e-9)
	require.Equal(t, 1, five1.Stats.Drones.Active)
	require.Equal(t, 5, five1.Stats.Drones.InBay)
	require.InDelta(t, five1.Resources.DroneBandwidth.Used, five1.Stats.Drones.BandwidthUsed, 1e-9)
	require.InDelta(t, five1.Resources.DroneBay.Used, five1.Stats.Drones.BayUsed, 1e-9)
}

func TestEvaluateNoActiveDrones(t *testing.T) {
	e := sharedEngine(t)
	r := evaluate(t, e, vexorWithDrones(t, e, 5, 0), nil)
	require.Equal(t, 0, r.Stats.Drones.Active)
	require.Equal(t, 0.0, r.Stats.Drones.DPS)
	require.Equal(t, 0.0, r.Stats.DPS.Drones)
	require.Equal(t, 0.0, r.Stats.Drones.BandwidthUsed)
	require.Equal(t, 5, r.Stats.Drones.InBay)
}

func TestServiceModuleIsNotFittableInEvaluateAndValidate(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "rifter.eft"))
	dc := idOf(t, e, "Damage Control I")
	ef.Modules = append(ef.Modules, Module{Group: "service", Index: ip(0), TypeID: dc, State: "online"})
	ev := evaluate(t, e, ef, nil)
	va := validate(t, e, ef)
	want := &Subject{TypeID: dc, Group: "service", Index: ip(0)}
	for name, vs := range map[string][]Violation{"evaluate": ev.Violations, "validate": va.Violations} {
		var got *Violation
		for i := range vs {
			if vs[i].Code == "notFittable" {
				got = &vs[i]
			}
		}
		require.NotNil(t, got, name)
		require.Equal(t, "hard", got.Severity, name)
		require.Equal(t, want, got.Subject, name)
	}
	require.Equal(t, ev.Resources, va.Resources)
}

// TestEvaluateDroneStacksLaunchAsL1DoesWithTheSameList: Ogre active 5 then Hobgoblin active 2 on a 35 Mbit hull
// (Algos): the data library launches one Ogre (25 Mbit) and skips on, so both Hobgoblins (10 Mbit) fly. The engine must give
// what the library gives for the per-stack list, not stop at a shared 5-drone budget the first stack used up.
func TestEvaluateDroneStacksLaunchAsL1DoesWithTheSameList(t *testing.T) {
	e := sharedEngine(t)
	ogre, hob := idOf(t, e, "Ogre I"), idOf(t, e, "Hobgoblin I")
	ef := EngineFit{HullTypeID: idOf(t, e, "Algos"), Modules: []Module{}, Cargo: []Stack{}, Implants: []int{},
		Drones: []Drone{{TypeID: ogre, Quantity: 5, Active: 5}, {TypeID: hob, Quantity: 2, Active: 2}}}
	r := evaluate(t, e, ef, nil)
	want := wantStats(t, e, fit.Fit{HullID: ef.HullTypeID, Drones: []fit.FitModule{{TypeID: ogre, Qty: 5}, {TypeID: hob, Qty: 2}}}, true, nil)
	require.Equal(t, 3, want.Drones.Active, "L1: one Ogre and two Hobgoblins")
	require.Equal(t, want.Drones.Active, r.Stats.Drones.Active)
	require.InDelta(t, want.Drones.BandwidthUsed, r.Stats.Drones.BandwidthUsed, 1e-9)
	require.InDelta(t, want.Drones.DPS, r.Stats.Drones.DPS, 1e-9)
}

// The Resources row counts the launched drones' bandwidth, like the Drones block and the
// game's fitting window. Every importer sets Active = Quantity, so a bay of 15 Hobgoblin I (5 Mbit/s each,
// 75 in all) used to show 75 of 75, and a bigger bay "over by"; five launch at all V, 25 Mbit/s.
func TestEvaluateDroneBandwidthCountsLaunchedDronesOnly(t *testing.T) {
	e := sharedEngine(t)
	ef := vexorWithDrones(t, e, 20, 20) // 20 x 5 = 100 Mbit/s in the bay against the Vexor's 75
	r := evaluate(t, e, ef, nil)
	require.Equal(t, 5, r.Stats.Drones.Active)
	require.InDelta(t, 25, r.Resources.DroneBandwidth.Used, 1e-9)
	require.InDelta(t, r.Stats.Drones.BandwidthUsed, r.Resources.DroneBandwidth.Used, 1e-9)
	require.InDelta(t, 75, r.Resources.DroneBandwidth.Capacity, 1e-9)
	require.LessOrEqual(t, r.Resources.DroneBandwidth.Used, r.Resources.DroneBandwidth.Capacity, "no over-by from drones that sit in the bay")
	require.Greater(t, r.Stats.Drones.Volley, 0.0, "the drones' volley is its own field (plugin API 1.19.0)")
	// The weapons' volley is its own number (the golden Vexor carries turrets): the sum would be larger than either.
	require.Greater(t, r.Stats.Volley, 0.0)
}
