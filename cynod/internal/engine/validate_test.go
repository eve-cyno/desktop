package engine

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func validate(t *testing.T, e *Engine, ef EngineFit) ValidateResp {
	t.Helper()
	var r ValidateResp
	invoke(t, e, "validate", ValidateReq{Fit: ef, Skills: SkillInput{Kind: "allV"}}, &r)
	require.Equal(t, e.Meta, r.Engine)
	return r
}

// validate and evaluate share one builder, so their resources and violations are equal.
func TestValidateResourcesAndViolationsEqualEvaluate(t *testing.T) {
	e, o := sharedEngine(t), loadOracle(t)
	for _, name := range goldenNames() {
		t.Run(name, func(t *testing.T) {
			f := goldenFit(t, e, name)
			ef := toEngineFit(f)
			v, ev := validate(t, e, ef), evaluate(t, e, ef, nil)
			require.Equal(t, ev.Resources, v.Resources)
			require.Equal(t, ev.Violations, v.Violations)
			rep := wantReport(t, e, o, f)
			requireResourcesMatch(t, wantResources(e, f, rep), v.Resources)
			requireViolationsMatch(t, wantViolations(t, e, ef, rep), withoutEngineSide(v.Violations))
		})
	}
}

func TestValidateOverfitMapsEveryL1Code(t *testing.T) {
	e, o := sharedEngine(t), loadOracle(t)
	f := goldenFit(t, e, "overfit.eft")
	rep := wantReport(t, e, o, f)
	require.NotEmpty(t, rep.Violations)
	seen := map[string]bool{}
	for _, l1 := range rep.Violations {
		wire, ok := violationCode(l1.Code)
		require.True(t, ok, "L1 code %s is mapped (the table is closed)", l1.Code)
		seen[wire] = true
	}
	got := validate(t, e, toEngineFit(f))
	for wire := range seen {
		found := false
		for _, v := range got.Violations {
			found = found || v.Code == wire
		}
		require.True(t, found, "wire code %s is reported", wire)
	}
	for _, v := range got.Violations {
		if v.Code == "cpu" || v.Code == "pg" || v.Code == "calibration" {
			require.NotNil(t, v.Use, v.Code)
			require.Greater(t, v.Use.Used, v.Use.Capacity, v.Code)
		}
	}
}

func TestValidateIshtarDroneBayIsHard(t *testing.T) {
	e := sharedEngine(t)
	r := validate(t, e, toEngineFit(goldenFit(t, e, "ishtar.eft")))
	require.Greater(t, r.Resources.DroneBay.Used, r.Resources.DroneBay.Capacity)
	require.Equal(t, 400.0, r.Resources.DroneBay.Used, "16 Ogre I at 25 m3 (SDE fact)")
	require.Equal(t, 375.0, r.Resources.DroneBay.Capacity, "Ishtar drone bay (SDE fact)")
	var bay []Violation
	for _, v := range r.Violations {
		if v.Code == "droneBay" {
			bay = append(bay, v)
		}
	}
	require.Len(t, bay, 1)
	require.Equal(t, "hard", bay[0].Severity)
	require.NotNil(t, bay[0].Use)
	require.Equal(t, r.Resources.DroneBay, *bay[0].Use)
	// The Vexor fits its bay: no droneBay violation.
	for _, v := range validate(t, e, toEngineFit(goldenFit(t, e, "vexor.eft"))).Violations {
		require.NotEqual(t, "droneBay", v.Code)
	}
}

func TestValidateUnknownModuleIsUnknownItemAndSkippedForStats(t *testing.T) {
	e := sharedEngine(t)
	f := goldenFit(t, e, "rifter.eft")
	ef := toEngineFit(f)
	ef.Modules = append(ef.Modules, Module{Group: "mid", Index: ip(5), TypeID: 999999999, State: "online"})
	r := validate(t, e, ef)
	var got *Violation
	for i := range r.Violations {
		if r.Violations[i].Code == "unknownItem" {
			got = &r.Violations[i]
		}
	}
	require.NotNil(t, got)
	require.Equal(t, "hard", got.Severity)
	require.Equal(t, &Subject{TypeID: 999999999, Group: "mid", Index: ip(5)}, got.Subject)
	ev := evaluate(t, e, ef, nil)
	requireStatsMatch(t, wantStats(t, e, f, true, nil), ev.Stats)
}

func TestValidateWrongGroupIsNotFittableAndSkippedForStats(t *testing.T) {
	e := sharedEngine(t)
	f := goldenFit(t, e, "rifter.eft")
	ef := toEngineFit(f)
	dc := idOf(t, e, "Damage Control I") // a low slot module
	ef.Modules = append(ef.Modules, Module{Group: "high", Index: ip(7), TypeID: dc, State: "online"})
	r := validate(t, e, ef)
	var got *Violation
	for i := range r.Violations {
		if r.Violations[i].Code == "notFittable" {
			got = &r.Violations[i]
		}
	}
	require.NotNil(t, got)
	require.Equal(t, "hard", got.Severity)
	require.Equal(t, &Subject{TypeID: dc, Group: "high", Index: ip(7)}, got.Subject)
	requireStatsMatch(t, wantStats(t, e, f, true, nil), evaluate(t, e, ef, nil).Stats)
}

func TestValidateRejectsBadSkillKind(t *testing.T) {
	e := sharedEngine(t)
	ee := invokeErr(t, e, "validate", ValidateReq{Fit: toEngineFit(goldenFit(t, e, "rifter.eft")), Skills: SkillInput{Kind: "bogus"}})
	require.Equal(t, CodeBadParams, ee.Code)
	require.Equal(t, "skills.kind: not one of allV, allZero, levels", ee.Message)
}
