package engine

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/require"
)

// Plugin API 1.18.0: the levels input has a base, allZero (default) or allV.

const (
	skillNavigation   = 3449
	skillHullUpgrades = 3394
)

func baseAllV(l ...IntPair) SkillInput {
	return SkillInput{Kind: "levels", Levels: append([]IntPair{}, l...), Base: "allV"}
}

// sameButKind compares two answers except the reported skills kind.
func sameButKind(t *testing.T, want, got EvalResp) {
	t.Helper()
	want.Skills, got.Skills = "", ""
	require.Equal(t, want, got)
}

func TestSkillsBase_AllVEmptyEqualsAllV(t *testing.T) {
	e := sharedEngine(t)
	for _, name := range []string{"rifter.eft", "tengu.eft", "drake.eft"} {
		ef := toEngineFit(goldenFit(t, e, name))
		allV := evalAs(t, e, ef, SkillInput{Kind: "allV"}, nil)
		got := evalAs(t, e, ef, baseAllV(), nil)
		require.Equal(t, "levels", got.Skills, "the reported kind stays levels")
		sameButKind(t, allV, got) // resources, per-module, stats, violations, flags
		// Every skill listed at V is the same too.
		sameButKind(t, allV, evalAs(t, e, ef, func() SkillInput { s := allSkillsAt(e, 5); s.Base = "allV"; return s }(), nil))
	}
	ef := rifterBuild(t, e, 3, 1, 1)
	require.Equal(t, validateAs(t, e, ef, SkillInput{Kind: "allV"}, false), validateAs(t, e, ef, baseAllV(), false),
		"the soft CPU/PG band of allV, not the hard overage of levels")
}

func TestSkillsBase_OverrideOnAllV(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "rifter.eft"))
	allV := evalAs(t, e, ef, SkillInput{Kind: "allV"}, nil)

	nav0 := evalAs(t, e, ef, baseAllV(IntPair{skillNavigation, 0}), nil)
	require.NotEqual(t, allV.Stats.Navigation, nav0.Stats.Navigation, "Navigation 0 slows the ship")
	// Everything else stays at V: only the navigation block differs.
	a, b := allV.Stats, nav0.Stats
	a.Navigation, b.Navigation = NavBlock{}, NavBlock{}
	require.Equal(t, a, b)
	require.Equal(t, allV.Resources, nav0.Resources)
	sk := violationOf(nav0.Violations, "skill")
	require.NotNil(t, sk, "the hull needs Navigation: new violations are skill ones")
	require.Equal(t, 3449, sk.Skill.TypeID)
	require.Greater(t, len(nav0.Violations), len(allV.Violations))

	// The bug: the same override on the allZero base leaves Hull Upgrades and the rest at 0.
	zeroBase := evalAs(t, e, ef, SkillInput{Kind: "levels", Levels: []IntPair{{skillNavigation, 0}}}, nil)
	require.NotEqual(t, nav0.Stats.Tank, zeroBase.Stats.Tank)
	require.NotEqual(t, nav0.Resources.CPU, zeroBase.Resources.CPU)

	// Hull Upgrades stays V unless the request lowers it, and a lowered one is felt.
	hu := evalAs(t, e, ef, baseAllV(IntPair{skillHullUpgrades, 0}), nil)
	require.Less(t, hu.Stats.Tank.Armor.HP, allV.Stats.Tank.Armor.HP)
	require.Equal(t, allV.Stats.Tank.Shield, hu.Stats.Tank.Shield)

	// A power grid skill lowered on the allV base: grid down, CPU unchanged.
	pg := evalAs(t, e, rifterBuild(t, e, 1, 1, 1), baseAllV(IntPair{skillPGM, 0}), nil)
	full := evalAs(t, e, rifterBuild(t, e, 1, 1, 1), SkillInput{Kind: "allV"}, nil)
	require.Less(t, pg.Resources.PG.Capacity, full.Resources.PG.Capacity)
	require.Equal(t, full.Resources.CPU.Capacity, pg.Resources.CPU.Capacity)
	require.NotEmpty(t, pg.Flags.Estimated, "a pilot below V is flagged estimated")
}

func TestSkillsBase_AllZeroDefaultUnchanged(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "drake.eft"))
	def := SkillInput{Kind: "levels", Levels: []IntPair{{3426, 3}}}
	explicit := def
	explicit.Base = "allZero"
	require.Equal(t, evalAs(t, e, ef, def, nil), evalAs(t, e, ef, explicit, nil))
	zero := evalAs(t, e, ef, SkillInput{Kind: "levels"}, nil)
	require.Equal(t, zero.Stats, evalAs(t, e, ef, SkillInput{Kind: "levels", Base: "allZero"}, nil).Stats)
	o := e.skillOpts(explicit)
	require.True(t, o.opts.MissingAsZero)
	require.Len(t, o.opts.Skills, 1)
}

func TestSkillsBase_BadBase(t *testing.T) {
	e := sharedEngine(t)
	ef := rifterBuild(t, e, 1, 0, 0)
	for _, c := range []struct{ name, body string }{
		{"unknown string", `"allv"`},
		{"number", `5`},
		{"boolean", `true`},
		{"object", `{}`},
		{"empty string", `""`}, // the host refuses it (fitmethods.ts): present and not allV or allZero
		{"null", `null`},       // likewise: a base that is named is not absent
	} {
		raw := `{"fit":` + mustJSON(t, ef) + `,"skills":{"kind":"levels","levels":[],"base":` + c.body + `}}`
		for _, m := range []string{"evaluate", "validate"} {
			_, err := invokeRaw(t, e, m, json.RawMessage(raw))
			require.Error(t, err, c.name)
			var ee *Error
			require.ErrorAs(t, err, &ee)
			require.Equal(t, CodeBadParams, ee.Code, c.name)
			require.Contains(t, ee.Message, "skills.base", c.name)
		}
	}
	require.Contains(t, invokeErr(t, e, "canUse", CanUseReq{Skills: SkillInput{Kind: "levels", Base: "nope"}, TypeIDs: []int{587}}).Message, "skills.base")
	require.Contains(t, invokeErr(t, e, "evaluate", EvalReq{Fit: ef, Skills: SkillInput{Kind: "allV", Base: "allV"}}).Message, "skills.base", "base is for levels only")
}

// A base on a kind other than levels is refused whatever its value, null and the empty string included (the host does the same).
func TestSkillsBase_NamedBaseOnOtherKinds(t *testing.T) {
	e := sharedEngine(t)
	ef := rifterBuild(t, e, 1, 0, 0)
	for _, body := range []string{`""`, `null`, `"allV"`} {
		for _, kind := range []string{"allV", "allZero"} {
			raw := `{"fit":` + mustJSON(t, ef) + `,"skills":{"kind":"` + kind + `","base":` + body + `}}`
			_, err := invokeRaw(t, e, "evaluate", json.RawMessage(raw))
			var ee *Error
			require.ErrorAs(t, err, &ee, kind+" "+body)
			require.Equal(t, CodeBadParams, ee.Code, kind+" "+body)
			require.Contains(t, ee.Message, "skills.base", kind+" "+body)
			require.Contains(t, ee.Message, "only with kind levels", kind+" "+body+": the kind is checked before the value, as in the host")
		}
	}
	// On kind levels the value is what is wrong.
	raw := `{"fit":` + mustJSON(t, ef) + `,"skills":{"kind":"levels","levels":[],"base":null}}`
	_, err := invokeRaw(t, e, "evaluate", json.RawMessage(raw))
	var ee *Error
	require.ErrorAs(t, err, &ee)
	require.Contains(t, ee.Message, "not one of allV, allZero")
}

// An absent base is the default (allZero), and so does base allZero.
func TestSkillsBase_AbsentIsTheDefault(t *testing.T) {
	e := sharedEngine(t)
	ef := rifterBuild(t, e, 1, 0, 0)
	raw := `{"fit":` + mustJSON(t, ef) + `,"skills":{"kind":"levels","levels":[]}}`
	_, err := invokeRaw(t, e, "evaluate", json.RawMessage(raw))
	require.NoError(t, err)
	// The default behaves as allZero: an unlisted skill counts 0 (not V), so the answer is the explicit allZero one and not allV's.
	absent := evalAs(t, e, ef, SkillInput{Kind: "levels", Levels: []IntPair{}}, nil)
	require.Equal(t, absent, evalAs(t, e, ef, SkillInput{Kind: "levels", Levels: []IntPair{}, Base: "allZero"}, nil))
	allV := evalAs(t, e, ef, SkillInput{Kind: "allV"}, nil)
	require.NotEqual(t, allV.Stats, absent.Stats, "an unlisted skill is not V")
	o := e.skillOpts(SkillInput{Kind: "levels", Levels: []IntPair{{skillNavigation, 3}}})
	require.True(t, o.opts.MissingAsZero)
	require.Equal(t, 3, o.opts.Skills[skillNavigation])
	require.Equal(t, 0, o.opts.Skills[skillGunnery], "a skill not listed counts 0")
}

func TestSkillsBase_CanUseAndRequiredSkills(t *testing.T) {
	e := sharedEngine(t)
	ids := []int{587, idOf(t, e, "280mm Howitzer Artillery I")}
	var allV, empty, zero, over CanUseResp
	invoke(t, e, "canUse", CanUseReq{Skills: SkillInput{Kind: "allV"}, TypeIDs: ids}, &allV)
	invoke(t, e, "canUse", CanUseReq{Skills: baseAllV(), TypeIDs: ids}, &empty)
	require.Equal(t, allV, empty)
	invoke(t, e, "canUse", CanUseReq{Skills: SkillInput{Kind: "levels", Levels: []IntPair{}}, TypeIDs: ids}, &zero)
	invoke(t, e, "canUse", CanUseReq{Skills: baseAllV(IntPair{skillGunnery, 0}), TypeIDs: ids}, &over)
	for _, it := range allV.Items {
		require.True(t, it.OK)
	}
	require.False(t, over.Items[1].OK, "Gunnery 0 on the allV base blocks the howitzer")
	require.True(t, over.Items[0].OK, "the Rifter's own skill stays V")
	require.False(t, zero.Items[0].OK)
}

func TestSkillsBase_UnknownIdIgnoredAndCounted(t *testing.T) {
	e := sharedEngine(t)
	ef := rifterBuild(t, e, 1, 0, 0)
	r := evalAs(t, e, ef, baseAllV(IntPair{skillUnknownToTheSD, 0}, IntPair{587, 1}), nil)
	require.Equal(t, 2, r.SkillsIgnored)
	allV := evalAs(t, e, ef, SkillInput{Kind: "allV"}, nil)
	require.Equal(t, allV.Stats, r.Stats, "ignored pairs change nothing")
	o := e.skillOpts(baseAllV(IntPair{skillUnknownToTheSD, 0}))
	require.Nil(t, o.opts.Skills, "nothing below V is the plain allV profile")
	o = e.skillOpts(baseAllV(IntPair{skillGunnery, 2}))
	require.Equal(t, 2, o.opts.Skills[skillGunnery])
	require.Equal(t, 5, o.opts.Skills[skillHullUpgrades])
	require.Len(t, o.opts.Skills, len(e.skills))
	require.True(t, o.opts.MissingAsZero)
}

func TestSkillsBase_ValidateTrainOnAllVBase(t *testing.T) {
	e := sharedEngine(t)
	ef := rifterBuild(t, e, 3, 1, 1)
	r := validateAs(t, e, ef, baseAllV(IntPair{skillPGM, 0}), true)
	v := violationOf(r.Violations, "pg")
	require.NotNil(t, v, "grid skill 0 on the allV base overdraws the grid")
	require.NotEmpty(t, v.Train, "train lines name the skill below V")
}

func TestSkillsBase_SolveEmptyEqualsAllV(t *testing.T) {
	e := sharedEngine(t)
	ef := refFit(t, e, 3)
	a := solveAs(t, e, SolveReq{Kind: "refit", Fit: ef, Skills: SkillInput{Kind: "allV"}, Policy: fallbackPolicy()})
	b := solveAs(t, e, SolveReq{Kind: "refit", Fit: ef, Skills: baseAllV(), Policy: fallbackPolicy()})
	require.Equal(t, a, b)
	// A lowered skill on the allV base is not the allZero base's pilot.
	c := solveAs(t, e, SolveReq{Kind: "refit", Fit: ef, Skills: baseAllV(IntPair{3300, 0}), Policy: fallbackPolicy()})
	d := solveAs(t, e, SolveReq{Kind: "refit", Fit: ef, Skills: SkillInput{Kind: "levels", Levels: []IntPair{{3300, 0}}}, Policy: fallbackPolicy()})
	require.NotEqual(t, c, d)
}

func TestSkillsBase_Job(t *testing.T) {
	e, _ := jobEngine(t, nil)
	hulls := []int{typeRifter, 585}
	run := func(s SkillInput) []JobResult {
		r := startJob(t, e, jobSpec(t, e, 1, hulls, s))
		waitJobState(t, e, r.JobID, "done")
		return jobPage(t, e, r.JobID, nil, maxJobPageLimit).Results
	}
	allV := run(SkillInput{Kind: "allV"})
	require.Len(t, allV, 2)
	require.Equal(t, allV, run(baseAllV()))
	_, err := invokeRaw(t, e, "jobStart", JobStartReq{Spec: jobSpec(t, e, 1, hulls, SkillInput{Kind: "levels", Base: "x"})})
	require.Error(t, err)
}

func TestSkillsBase_DeterministicAcrossEngines(t *testing.T) {
	e1, e2 := loadEngine(t), loadEngine(t)
	s := baseAllV(IntPair{skillNavigation, 0}, IntPair{skillGunnery, 3})
	ef := toEngineFit(goldenFit(t, e1, "tengu.eft"))
	r1, r2 := evalAs(t, e1, ef, s, nil), evalAs(t, e2, ef, s, nil)
	require.Equal(t, r1, r2)
	require.Equal(t, mustJSON(t, r1), mustJSON(t, r2))
	require.Equal(t, e1.skillOpts(s).opts.Skills, e2.skillOpts(s).opts.Skills)
}

// "All skills 0" is every skill at 0. An absent hull skill counts level I only for the `levels` kind (a real character), like the game.
func TestSkills_AllZeroKeepsTheHullSkillAtZeroLevelsRaisesIt(t *testing.T) {
	const minmatarFrigate = 3329
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "rifter.eft"))
	allZero := evalAs(t, e, ef, SkillInput{Kind: "allZero"}, nil)
	explicitZero := evalAs(t, e, ef, SkillInput{Kind: "levels", Levels: []IntPair{{minmatarFrigate, 0}}}, nil)
	absent := evalAs(t, e, ef, SkillInput{Kind: "levels", Levels: []IntPair{}}, nil)
	require.Equal(t, allZero.Stats, explicitZero.Stats, "allZero: the hull skill is 0, as listed at 0")
	require.NotEqual(t, allZero.Stats.DPS, absent.Stats.DPS, "levels: the absent hull skill counts I, so the hull bonus is felt")
}

// A solve under "All skills 0" reports the flown baseline of the all-zero pilot, like evaluate; under `levels` the absent hull skill counts I in both.
func TestSolve_AllZeroBaselineIsTheEvaluateNumbers(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "rifter.eft"))
	for _, k := range []SkillInput{{Kind: "allZero"}, {Kind: "levels", Levels: []IntPair{}}} {
		ev := evalAs(t, e, ef, k, nil)
		r := solveAs(t, e, SolveReq{Kind: "refit", Fit: ef, Skills: k, Policy: fallbackPolicy()})
		require.InDelta(t, ev.Stats.DPS.Total, r.Baseline.Flown.DPS, 1e-9, k.Kind)
		require.InDelta(t, ev.Stats.Tank.EHP, r.Baseline.Flown.EHP, 1e-6, k.Kind)
	}
}
