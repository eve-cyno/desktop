package engine

import (
	"encoding/json"
	"sort"
	"testing"

	"github.com/stretchr/testify/require"

	"eve-cyno.dev/go/data/fit"
)

func TestEngineRegistryNamesThePluginMethods(t *testing.T) {
	h := newHandlers()
	names := make([]string, 0, len(h))
	for n, f := range h {
		require.NotNil(t, f, n)
		names = append(names, n)
	}
	sort.Strings(names)
	require.Equal(t, []string{"canUse", "evaluate", "fromEsi", "hash", "implantBonuses", "implantSets", "info", "itemInfo", "jobCancel", "jobPage", "jobStart", "jobStatus", "parse", "render", "requiredSkills", "searchItems", "solve", "toEsi", "validate"}, names)
	internal := newInternalHandlers()
	require.Len(t, internal, 2)
	require.NotNil(t, internal["jobsHeld"])
	require.NotNil(t, internal["jobDrop"])
	for n := range internal {
		require.NotContains(t, h, n, "an internal call is never a plugin method")
	}
}

// validRequests is one good request per method, built from the Rifter golden fit. The job methods name a job it starts
// on e (with a fake pair solve).
func validRequests(t *testing.T, e *Engine) map[string]any {
	ef := toEngineFit(goldenFit(t, e, "rifter.eft"))
	e.jobs.solvePair = newFakeSolver(false).solve
	spec := JobSpec{Kind: "convert", Fits: []JobFit{{Ref: "r", Fit: ef}}, Hulls: []int{ef.HullTypeID}, Skills: SkillInput{Kind: "allV"}, Policy: fallbackPolicy()}
	job := startJob(t, e, spec).JobID
	return map[string]any{
		"info":           struct{}{},
		"parse":          ParseReq{Text: readGolden(t, "rifter.eft")},
		"render":         RenderReq{Fit: ef, Name: "n", Format: "eft"},
		"hash":           HashReq{Fit: ef},
		"searchItems":    SearchReq{Query: "rocket", Limit: 5},
		"itemInfo":       ItemInfoReq{TypeIDs: []int{ef.HullTypeID}},
		"implantSets":    struct{}{},
		"implantBonuses": ImplantBonusesReq{Implants: []int{22107}},
		"evaluate":       EvalReq{Fit: ef, Skills: SkillInput{Kind: "allV"}},
		"validate":       ValidateReq{Fit: ef, Skills: SkillInput{Kind: "allV"}},
		"fromEsi":        FromESIReq{Fitting: ESIFitting{Name: "n", ShipTypeID: ef.HullTypeID, Items: []ESIItem{{TypeID: ef.Modules[0].TypeID, Flag: "HiSlot0", Quantity: 1}}}},
		"toEsi":          ToESIReq{Fit: ef, Name: "n", Description: "d"},
		"requiredSkills": RequiredSkillsReq{TypeIDs: []int{ef.HullTypeID}},
		"canUse":         CanUseReq{Skills: SkillInput{Kind: "allZero"}, TypeIDs: []int{ef.HullTypeID}},
		"solve":          SolveReq{Kind: "refit", Fit: ef, Skills: SkillInput{Kind: "allV"}, Policy: fallbackPolicy()},
		"jobStart":       JobStartReq{Spec: spec},
		"jobStatus":      JobIDReq{JobID: job},
		"jobPage":        JobPageReq{JobID: job, Limit: 1},
		"jobCancel":      JobIDReq{JobID: job},
	}
}

// Every result carries the engine identity (sdeVersion, hashVersion, version).
func TestEngineEveryResultCarriesMeta(t *testing.T) {
	e := loadEngine(t)
	reqs := validRequests(t, e)
	require.Len(t, reqs, len(newHandlers()))
	for method, r := range reqs {
		t.Run(method, func(t *testing.T) {
			var out struct {
				Engine Meta `json:"engine"`
			}
			invoke(t, e, method, r, &out)
			require.Equal(t, e.Meta, out.Engine)
			require.NotEmpty(t, out.Engine.SDEVersion)
			require.Equal(t, 1, out.Engine.HashVersion)
		})
	}
}

func TestEngineInfoHasMetaAtTopLevel(t *testing.T) {
	e := sharedEngine(t)
	var r InfoResp
	invoke(t, e, "info", struct{}{}, &r)
	require.Equal(t, e.Meta, r.Meta)
	require.Equal(t, e.Meta, r.Engine)
}

func TestEngineUnknownRequestFieldIsBadParams(t *testing.T) {
	e := loadEngine(t)
	for method, r := range validRequests(t, e) {
		t.Run(method, func(t *testing.T) {
			b, err := json.Marshal(r)
			require.NoError(t, err)
			var m map[string]any
			require.NoError(t, json.Unmarshal(b, &m))
			m["bogus"] = 1
			ee := invokeErr(t, e, method, m)
			require.Equal(t, CodeBadParams, ee.Code)
			require.Contains(t, ee.Message, "bogus")
		})
	}
}

func TestEngineMalformedParamsIsBadParams(t *testing.T) {
	e := loadEngine(t)
	for method := range validRequests(t, e) {
		t.Run(method, func(t *testing.T) {
			ee := invokeErr(t, e, method, `"not an object"`)
			require.Equal(t, CodeBadParams, ee.Code)
		})
	}
}

// The code mapping is closed: the codes the data library has today each map to their wire code; anything else is unmapped.
func TestEngineViolationCodeMappingIsClosed(t *testing.T) {
	for l1, wire := range l1ToWire() {
		got, ok := violationCode(l1)
		require.True(t, ok, "%s is mapped", l1)
		require.Equal(t, wire, got, string(l1))
	}
	_, ok := violationCode(fit.Code("a_code_l1_does_not_have"))
	require.False(t, ok)
}

// Rifter (587) needs Minmatar Frigate (3329) I, which needs Spaceship Command (3327) I.
func TestRequiredSkills_Rifter(t *testing.T) {
	e := sharedEngine(t)
	var r RequiredSkillsResp
	invoke(t, e, "requiredSkills", RequiredSkillsReq{TypeIDs: []int{587, 34, 999999999, 587}}, &r)
	require.Equal(t, e.Meta, r.Engine)
	require.Equal(t, []int{999999999}, r.Unknown, "an id the pack lacks is listed, not itemised")
	require.Len(t, r.Items, 3, "request order, repeats kept")
	require.Equal(t, SkillReq{TypeID: 587, Direct: [][2]int{{3329, 1}}, All: [][2]int{{3329, 1}, {3327, 1}}}, r.Items[0])
	require.Equal(t, SkillReq{TypeID: 34, Direct: [][2]int{}, All: [][2]int{}}, r.Items[1], "Tritanium needs nothing; empty lists, never null")
	require.Equal(t, r.Items[0], r.Items[2])
}

// A T2 module: the closure holds each skill once at the highest level any path needs, the direct list first.
func TestRequiredSkills_ClosureDirectFirstEachOnce(t *testing.T) {
	e := sharedEngine(t)
	hml := idOf(t, e, "Heavy Missile Launcher II")
	var r RequiredSkillsResp
	invoke(t, e, "requiredSkills", RequiredSkillsReq{TypeIDs: []int{hml}}, &r)
	it := r.Items[0]
	require.NotEmpty(t, it.Direct)
	require.Greater(t, len(it.All), len(it.Direct), "the prerequisites of the skills follow")
	require.Equal(t, it.Direct, it.All[:len(it.Direct)])
	seen := map[int]bool{}
	for _, p := range it.All {
		require.False(t, seen[p[0]], "skill %d once", p[0])
		seen[p[0]] = true
		require.Contains(t, []int{1, 2, 3, 4, 5}, p[1])
	}
}

func TestRequiredSkills_Bad(t *testing.T) {
	e := sharedEngine(t)
	ee := invokeErr(t, e, "requiredSkills", RequiredSkillsReq{TypeIDs: make([]int, 513)})
	require.Equal(t, CodeBadParams, ee.Code)
	require.Equal(t, "typeIds: at most 512 entries", ee.Message)
	ee = invokeErr(t, e, "requiredSkills", RequiredSkillsReq{TypeIDs: []int{587, 0}})
	require.Equal(t, "typeIds[1]: not a type id", ee.Message)
	ids := make([]int, 512)
	for i := range ids {
		ids[i] = 587
	}
	var r RequiredSkillsResp
	invoke(t, e, "requiredSkills", RequiredSkillsReq{TypeIDs: ids}, &r)
	require.Len(t, r.Items, 512)
}

func TestCanUse_Kinds(t *testing.T) {
	e := sharedEngine(t)
	hull := 587
	how := idOf(t, e, "280mm Howitzer Artillery I")
	canUse := func(s SkillInput, ids ...int) CanUseResp {
		var r CanUseResp
		invoke(t, e, "canUse", CanUseReq{Skills: s, TypeIDs: ids}, &r)
		require.Equal(t, e.Meta, r.Engine)
		return r
	}
	// allV can use everything.
	for _, it := range canUse(SkillInput{Kind: "allV"}, hull, how).Items {
		require.True(t, it.OK)
		require.Empty(t, it.Missing)
		require.NotNil(t, it.Missing, "an empty list, never null")
	}
	// allZero: only the hull's own requirement is checked (data 102b8f3); the prerequisite is not a violation.
	z := canUse(SkillInput{Kind: "allZero"}, hull)
	require.False(t, z.Items[0].OK)
	require.Equal(t, []SkillNeed{{TypeID: 3329, Needs: 1, Has: 0}}, z.Items[0].Missing)
	// A trained skill counts: Minmatar Frigate I is held, Spaceship Command (its prerequisite) is not re-checked.
	l := canUse(SkillInput{Kind: "levels", Levels: []IntPair{{3329, 1}}}, hull)
	require.True(t, l.Items[0].OK)
	require.NotNil(t, l.Items[0].Missing, "an empty list, never null")
	require.Empty(t, l.Items[0].Missing)
	// Held at the needed level: usable.
	ok := canUse(SkillInput{Kind: "levels", Levels: []IntPair{{3329, 1}, {3327, 1}}}, hull)
	require.True(t, ok.Items[0].OK)
	// The training list still carries the prerequisite.
	var rs RequiredSkillsResp
	invoke(t, e, "requiredSkills", RequiredSkillsReq{TypeIDs: []int{hull}}, &rs)
	require.Contains(t, rs.Items[0].All, [2]int{3329, 1})
	require.Contains(t, rs.Items[0].All, [2]int{3327, 1}, "the prerequisite stays in the training list")
	// The howitzer needs two gunnery skills; the missing ones are named with what the pilot has.
	g := canUse(SkillInput{Kind: "levels", Levels: []IntPair{{3300, 1}}}, how)
	require.False(t, g.Items[0].OK)
	require.Contains(t, g.Items[0].Missing, SkillNeed{TypeID: 3302, Needs: 1, Has: 0})
	require.NotContains(t, g.Items[0].Missing, SkillNeed{TypeID: 3300, Needs: 1, Has: 1}, "met requirements are not listed")
}

func TestCanUse_UnknownAndIgnored(t *testing.T) {
	e := sharedEngine(t)
	var r CanUseResp
	invoke(t, e, "canUse", CanUseReq{Skills: SkillInput{Kind: "levels", Levels: []IntPair{{3329, 1}, {999999999, 3}}}, TypeIDs: []int{587, 999999998}}, &r)
	require.Equal(t, 1, r.SkillsIgnored)
	require.Equal(t, []int{999999998}, r.Unknown)
	require.Len(t, r.Items, 1)
	require.Equal(t, 587, r.Items[0].TypeID)
}

func TestCanUse_Bad(t *testing.T) {
	e := sharedEngine(t)
	ee := invokeErr(t, e, "canUse", CanUseReq{Skills: SkillInput{Kind: "bogus"}, TypeIDs: []int{587}})
	require.Equal(t, "skills.kind: not one of allV, allZero, levels", ee.Message)
	ee = invokeErr(t, e, "canUse", CanUseReq{Skills: SkillInput{Kind: "allV"}, TypeIDs: make([]int, 513)})
	require.Equal(t, "typeIds: at most 512 entries", ee.Message)
	ee = invokeErr(t, e, "canUse", CanUseReq{Skills: SkillInput{Kind: "levels", Levels: []IntPair{{3329, 6}}}, TypeIDs: []int{587}})
	require.Equal(t, "skills.levels[0]: not a type id and a level 0..5", ee.Message)
}

// The capacitor block carries the game's delta (API 1.21.0): deltaGJps and deltaPct reach the wire, both finite numbers.
func TestEngineEvaluateCapacitorCarriesDelta(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "rifter.eft"))
	raw, err := invokeRaw(t, e, "evaluate", EvalReq{Fit: ef, Skills: SkillInput{Kind: "allV"}})
	require.NoError(t, err)
	var out struct {
		Stats struct {
			Capacitor map[string]any `json:"capacitor"`
		} `json:"stats"`
	}
	require.NoError(t, json.Unmarshal(raw, &out))
	for _, k := range []string{"deltaGJps", "deltaPct"} {
		v, ok := out.Stats.Capacitor[k]
		require.True(t, ok, "capacitor.%s is on the wire", k)
		_, isNum := v.(float64)
		require.True(t, isNum, "capacitor.%s is a number", k)
	}
}
