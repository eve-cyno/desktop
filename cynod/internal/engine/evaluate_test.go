package engine

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"eve-cyno.dev/go/data/fit"
)

func evaluate(t *testing.T, e *Engine, ef EngineFit, opts *EvalOptions) EvalResp {
	t.Helper()
	var r EvalResp
	invoke(t, e, "evaluate", EvalReq{Fit: ef, Skills: SkillInput{Kind: "allV"}, Options: opts}, &r)
	require.Equal(t, e.Meta, r.Engine)
	return r
}

func TestEvaluateStatsEqualGofaOverGoldenFits(t *testing.T) {
	e := sharedEngine(t)
	for _, name := range goldenNames() {
		f := goldenFit(t, e, name)
		ef := toEngineFit(f)
		for _, ammo := range []bool{true, false} {
			t.Run(name+map[bool]string{true: "/ammo", false: "/noammo"}[ammo], func(t *testing.T) {
				r := evaluate(t, e, ef, &EvalOptions{DefaultAmmo: &ammo})
				requireStatsMatch(t, wantStats(t, e, f, ammo, nil), r.Stats)
				require.Equal(t, "allV", r.Skills)
			})
		}
	}
}

func TestEvaluateDefaultAmmoIsOnByDefault(t *testing.T) {
	e := sharedEngine(t)
	f := goldenFit(t, e, "drake.eft") // missile launchers without ammo
	ef := toEngineFit(f)
	def := evaluate(t, e, ef, nil)
	on, off := true, false
	requireStatsMatch(t, wantStats(t, e, f, true, nil), def.Stats)
	require.Equal(t, evaluate(t, e, ef, &EvalOptions{DefaultAmmo: &on}).Stats, def.Stats)
	require.Greater(t, def.Stats.DPS.Total, 0.0)
	require.Equal(t, 0.0, evaluate(t, e, ef, &EvalOptions{DefaultAmmo: &off}).Stats.DPS.Total, "no ammo, no weapon DPS")
}

func TestEvaluateRifterSDEFacts(t *testing.T) {
	e := sharedEngine(t)
	r := evaluate(t, e, toEngineFit(goldenFit(t, e, "rifter.eft")), nil)
	// SDE facts of the Rifter hull, as the data library recorded them.
	require.Equal(t, FitUse{Used: 3, Capacity: 3}, r.Resources.Slots.High)
	require.Equal(t, 3.0, r.Resources.Turrets.Capacity)
	require.Equal(t, 2.0, r.Resources.Launchers.Capacity)
	require.Equal(t, 400.0, r.Resources.Calibration.Capacity)
}

func TestEvaluateResourcesViolationsAndPerModuleEqualL1(t *testing.T) {
	e, o := sharedEngine(t), loadOracle(t)
	for _, name := range goldenNames() {
		t.Run(name, func(t *testing.T) {
			f := goldenFit(t, e, name)
			ef := toEngineFit(f)
			rep := wantReport(t, e, o, f)
			r := evaluate(t, e, ef, nil)
			requireResourcesMatch(t, wantResources(e, f, rep), r.Resources)
			requireViolationsMatch(t, wantViolations(t, e, ef, rep), withoutEngineSide(r.Violations))
			require.Len(t, r.PerModule, len(ef.Modules))
			for i, m := range ef.Modules {
				cpu, pg := handModuleLoad(e, f, m.TypeID, m.State)
				require.Equal(t, PerModule{TypeID: m.TypeID, Group: m.Group, Index: m.Index, CPU: cpu, PG: pg}, r.PerModule[i])
			}
			for _, v := range r.Violations {
				require.NotEqual(t, "alpha", v.Code, "never with allV")
				require.NotEqual(t, "droneBandwidth", v.Code, "the engine launches what fits; it is not emitted")
				require.Contains(t, []string{"hard", "soft"}, v.Severity)
			}
		})
	}
}

func TestEvaluateOverfitReportsEveryResourceViolation(t *testing.T) {
	e := sharedEngine(t)
	r := evaluate(t, e, toEngineFit(goldenFit(t, e, "overfit.eft")), nil)
	codes := map[string]bool{}
	for _, v := range r.Violations {
		codes[v.Code] = true
	}
	for _, c := range []string{"slots", "groupLimit", "cpu", "pg", "calibration", "turrets", "launchers", "charge"} {
		require.True(t, codes[c], "overfit.eft triggers %s", c)
	}
}

func TestEvaluateFlagsCarryE19AndEngineLines(t *testing.T) {
	e := sharedEngine(t)
	const implants, mutated = "Implants and boosters", "Mutated module rolls"
	has := func(fl Flags, what string) *UnmodelledFlag {
		for i := range fl.Unmodelled {
			if fl.Unmodelled[i].What == what {
				return &fl.Unmodelled[i]
			}
		}
		return nil
	}
	plain := goldenFit(t, e, "rifter.eft")
	r := evaluate(t, e, toEngineFit(plain), nil)
	require.Nil(t, has(r.Flags, implants))
	require.Nil(t, has(r.Flags, mutated))
	want := wantStats(t, e, plain, true, nil)
	require.Len(t, r.Flags.Estimated, len(want.Flags.Estimated))
	for i, f := range want.Flags.Estimated {
		require.Equal(t, EstimatedFlag{Block: string(f.Block), Reason: f.Reason}, r.Flags.Estimated[i])
	}
	for i, f := range want.Flags.NotModelled {
		affects := []string{}
		for _, b := range f.Affects {
			affects = append(affects, string(b))
		}
		require.Equal(t, UnmodelledFlag{What: f.What, Affects: affects}, r.Flags.Unmodelled[i], "L1's own flags come first")
	}

	// The wire fit carries the flags from parse.
	var p ParseResp
	invoke(t, e, "parse", ParseReq{Text: readGolden(t, "implant_mutated_offline.eft")}, &p)
	r = evaluate(t, e, p.Fits[0].Fit, nil)
	require.NotEmpty(t, p.Fits[0].Fit.Implants, "the pasted fit has an implant line")
	imp, mut := has(r.Flags, implants), has(r.Flags, mutated)
	require.Nil(t, imp, "a fit's own implant lines never apply (O1), so they are not a flag either")
	require.NotNil(t, mut)
	require.Equal(t, []string{"dps", "tank", "range"}, mut.Affects)
}

func TestEvaluateRejectsBadSkillsAndOptions(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "rifter.eft"))
	for _, s := range []SkillInput{{Kind: "bogus"}, {}} {
		ee := invokeErr(t, e, "evaluate", EvalReq{Fit: ef, Skills: s})
		require.Equal(t, CodeBadParams, ee.Code, s.Kind)
		require.True(t, strings.HasPrefix(ee.Message, "skills.kind: "), ee.Message)
	}
	ee := invokeErr(t, e, "evaluate", `{"fit":`+mustJSON(t, ef)+`,"skills":{"kind":"allV"},"options":{"damagePattern":{"em":1}}}`)
	require.Equal(t, CodeBadParams, ee.Code)
	require.Contains(t, ee.Message, "damagePattern")
	ee = invokeErr(t, e, "evaluate", `{"fit":`+mustJSON(t, ef)+`,"skills":{"kind":"allV"},"options":{"damagePattern":"nonsense"}}`)
	require.Equal(t, CodeBadParams, ee.Code)
	require.Equal(t, "options.damagePattern: not one of "+strings.Join(fit.DamagePatternIDs(), ", "), ee.Message)
	require.Len(t, fit.DamagePatternIDs(), 29)
}

// The NPC faction presets (data module with fit.DamagePatternIDs of 11): a faction id is accepted, moves EHP only, and an unknown id is still bad_params.
func TestEvaluateNPCFactionDamagePattern(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "rifter.eft"))
	base := evaluate(t, e, ef, &EvalOptions{DamagePattern: "uniform"})
	for _, id := range []string{"angel", "blood", "guristas", "sansha", "serpentis", "rogueDrones"} {
		r := evaluate(t, e, ef, &EvalOptions{DamagePattern: id})
		require.True(t, finite(r.Stats.Tank.EHP), id)
		require.Equal(t, base.Stats.DPS.Total, r.Stats.DPS.Total, id+": DPS is unchanged")
	}
	require.NotEqual(t, base.Stats.Tank.EHP, evaluate(t, e, ef, &EvalOptions{DamagePattern: "guristas"}).Stats.Tank.EHP, "guristas moves EHP")
	ee := invokeErr(t, e, "evaluate", `{"fit":`+mustJSON(t, ef)+`,"skills":{"kind":"allV"},"options":{"damagePattern":"drifters"}}`)
	require.Equal(t, CodeBadParams, ee.Code)
}

func TestEvaluateHullMustBeAShip(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "rifter.eft"))
	for _, id := range []int{idOf(t, e, "200mm AutoCannon I"), 999999999} {
		ef.HullTypeID = id
		ee := invokeErr(t, e, "evaluate", EvalReq{Fit: ef, Skills: SkillInput{Kind: "allV"}})
		require.Equal(t, CodeBadParams, ee.Code)
		require.Equal(t, "fit.hullTypeId: not a ship in this SDE", ee.Message)
	}
}

func TestEvaluateEmptyFitIsFinite(t *testing.T) {
	e := sharedEngine(t)
	ef := EngineFit{HullTypeID: idOf(t, e, "Rifter"), Modules: []Module{}, Drones: []Drone{}, Cargo: []Stack{}, Implants: []int{}}
	r := evaluate(t, e, ef, nil)
	require.True(t, finite(r.Stats.Tank.EHP) && finite(r.Stats.DPS.Total))
	require.Empty(t, r.PerModule)
	require.NotNil(t, r.PerModule)
	require.NotNil(t, r.Violations)
}
