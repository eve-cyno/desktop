package engine

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"testing"

	"github.com/stretchr/testify/require"

	"eve-cyno.dev/go/data/fit"
	"eve-cyno.dev/go/data/fit/solve"
)

// testdata/solve holds byte copies of the data repository's reference fits and skill profiles
// (eve-cyno.dev/go/data fit/testdata/e3a: ref1..ref6.eft, profiles.json, build 3682781_20261110). They are the
// solver's own fixtures, so the wire solve is tested on the fits the search was measured on.

// refFit parses reference fit n into a wire fit.
func refFit(t testing.TB, e *Engine, n int) EngineFit {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", "solve", "ref"+strconv.Itoa(n)+".eft"))
	require.NoError(t, err)
	f, unresolved := fit.ParseEFT(string(b), e.Store)
	require.Empty(t, unresolved, "ref%d", n)
	return toEngineFit(f)
}

// profileSkills reads a reference profile as a levels SkillInput (pairs sorted by skill id).
func profileSkills(t testing.TB, name string) SkillInput {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", "solve", "profiles.json"))
	require.NoError(t, err)
	var file struct {
		Profiles map[string]struct {
			Skills map[string]int `json:"skills"`
		} `json:"profiles"`
	}
	require.NoError(t, json.Unmarshal(b, &file))
	p, ok := file.Profiles[name]
	require.True(t, ok, name)
	in := SkillInput{Kind: "levels", Levels: []IntPair{}}
	for k, v := range p.Skills {
		id, err := strconv.Atoi(k)
		require.NoError(t, err)
		in.Levels = append(in.Levels, IntPair{id, v})
	}
	sort.Slice(in.Levels, func(i, j int) bool { return in.Levels[i][0] < in.Levels[j][0] })
	return in
}

func fallbackPolicy() SolvePolicy {
	return SolvePolicy{Gates: []SolveGate{}, Baseline: "flown", AllowT2toT1: true, From: "fallback"}
}

func solveAs(t *testing.T, e *Engine, r SolveReq) SolveResp {
	t.Helper()
	var out SolveResp
	invoke(t, e, "solve", r, &out)
	return out
}

const (
	skillCapacitorSystemsOperation = 3417
	typeArbalestHML                = 8105  // 'Arbalest' Heavy Missile Launcher: Tech I, meta level 4
	typeDominationHML              = 13921 // Domination Heavy Missile Launcher: faction, no specialization needed
	typeHML2                       = 2410  // Heavy Missile Launcher II
	skillGallenteBS                = 3336  // Gallente Battleship
	typeMegathron                  = 641   // reference 5's hull
	typeVexor                      = 626   // Gallente cruiser
	typeRifter                     = 587   // reference 1's hull
	typeCerberusRef3               = 11993 // Cerberus
	maxSolveTestEvals              = solve.CapInteractive
)

// A worked example through the wire: Cerberus reference 3 for `missiler`, fallback policy. The six
// Heavy Missile Launcher II lines need Heavy Missile Specialization, which `missiler` lacks; the pick (any viable meta level;
// the data repository's 6fc6d7d) is the Domination launcher on all six, no downgrade, and the rest of the fit stays.
func TestSolve_FixForCharacterOverTheWire(t *testing.T) {
	e := sharedEngine(t)
	ef := refFit(t, e, 3)
	require.Equal(t, typeCerberusRef3, ef.HullTypeID)
	r := solveAs(t, e, SolveReq{Kind: "refit", Fit: ef, Skills: profileSkills(t, "missiler"), Policy: fallbackPolicy()})

	require.Equal(t, "ok", r.Status, "any viable meta level may serve since R4b: a higher one is no downgrade")
	require.Empty(t, r.Warnings)
	require.Equal(t, e.Meta, r.Engine)
	require.LessOrEqual(t, r.Evaluations, maxSolveTestEvals)
	require.False(t, r.Capped)
	require.Equal(t, wirePolicy(solve.Fallback(solve.KindRefit)), r.Policy, "from fallback: the engine's fallback rule")
	require.Len(t, r.Changes, 6)
	for _, ch := range r.Changes {
		require.Equal(t, "high", ch.Group)
		require.NotNil(t, ch.Index)
		require.Equal(t, typeHML2, *ch.From)
		require.Equal(t, typeDominationHML, *ch.To)
		require.False(t, ch.Downgrade)
		require.False(t, ch.ChargeFrom.Set, "the charge stays")
		// The change names the request's own module.
		var at *Module
		for i := range ef.Modules {
			if ef.Modules[i].Group == "high" && *ef.Modules[i].Index == *ch.Index {
				at = &ef.Modules[i]
			}
		}
		require.NotNil(t, at)
		require.Equal(t, typeHML2, at.TypeID)
	}
	require.NotNil(t, r.Fit)
	require.NotNil(t, r.Result)
	require.True(t, r.Result.Valid)
	require.GreaterOrEqual(t, r.Result.DPS, 0.98*r.Baseline.Flown.DPS, "the Fix fallback keeps DPS at 98 % of the flown baseline")
	require.Equal(t, ef.HullTypeID, r.Fit.HullTypeID)
	require.Len(t, r.Fit.Modules, len(ef.Modules))
	for i, m := range r.Fit.Modules {
		want := ef.Modules[i]
		if want.TypeID == typeHML2 {
			want.TypeID = typeDominationHML
		}
		require.Equal(t, want, m, "module %d", i)
	}
	require.Equal(t, ef.Drones, r.Fit.Drones)
	require.Nil(t, r.Binding)
	require.Empty(t, r.Closest)

	// The answer validates under the pilot: the solver's valid is the engine's.
	var v ValidateResp
	invoke(t, e, "validate", ValidateReq{Fit: *r.Fit, Skills: profileSkills(t, "missiler")}, &v)
	for _, viol := range v.Violations {
		require.NotEqual(t, "hard", viol.Severity, "%+v", viol)
	}
}

// A hull the pilot cannot fly ends the solve: no_candidate with a skill binding, and the train lines name the hull's
// skill (Megathron for All skills 0 trains Gallente Battleship).
func TestSolve_NoCandidateReportOverTheWire(t *testing.T) {
	e := sharedEngine(t)
	ef := refFit(t, e, 5)
	require.Equal(t, typeMegathron, ef.HullTypeID)
	r := solveAs(t, e, SolveReq{Kind: "refit", Fit: ef, Skills: SkillInput{Kind: "allZero"}, Policy: fallbackPolicy()})
	require.Equal(t, "no_candidate", r.Status)
	require.Nil(t, r.Fit)
	require.Nil(t, r.Result)
	require.Empty(t, r.Changes)
	require.NotNil(t, r.Binding)
	require.Equal(t, "skill", r.Binding.Code)
	require.NotNil(t, r.Binding.Skill)
	require.Zero(t, r.Binding.Skill.Has)
	require.NotEmpty(t, r.Train)
	require.LessOrEqual(t, len(r.Train), 3)
	var names []int
	for _, tl := range r.Train {
		require.Equal(t, "binding", tl.Lifts)
		require.GreaterOrEqual(t, tl.Level, 1)
		names = append(names, tl.SkillTypeID)
	}
	require.Contains(t, names, skillGallenteBS)
	require.False(t, r.Baseline.Flown.Valid)
	require.True(t, r.Baseline.Designed.Valid)
}

// Convert onto the fit's own hull under all V gives the original with 0 changes; onto another hull the fit moves there
// and each group is renumbered from 0.
func TestSolve_ConvertOverTheWire(t *testing.T) {
	e := sharedEngine(t)
	ef := refFit(t, e, 2) // Vexor
	require.Equal(t, typeVexor, ef.HullTypeID)
	own := solveAs(t, e, SolveReq{Kind: "convert", Fit: ef, Skills: SkillInput{Kind: "allV"}, Policy: fallbackPolicy(),
		Target: &SolveTarget{HullTypeID: typeVexor}})
	require.Equal(t, "ok", own.Status)
	require.Empty(t, own.Changes)
	require.NotNil(t, own.Fit)
	require.Equal(t, ef, *own.Fit)

	other := solveAs(t, e, SolveReq{Kind: "convert", Fit: ef, Skills: SkillInput{Kind: "allV"}, Policy: fallbackPolicy(),
		Target: &SolveTarget{HullTypeID: typeRifter}})
	require.NotEqual(t, "no_candidate", other.Status)
	require.NotNil(t, other.Fit)
	require.Equal(t, typeRifter, other.Fit.HullTypeID)
	next := map[string]int{}
	for _, m := range other.Fit.Modules {
		require.NotNil(t, m.Index)
		require.Equal(t, next[m.Group], *m.Index, "group %s renumbered", m.Group)
		next[m.Group]++
	}
	require.NotEmpty(t, other.Changes, "a cruiser fit does not fit a frigate as it is")
	for _, ch := range other.Changes {
		require.NotNil(t, ch.From)
		require.NotNil(t, ch.Index)
	}
	var v ValidateResp
	invoke(t, e, "validate", ValidateReq{Fit: *other.Fit, Skills: SkillInput{Kind: "allV"}}, &v)
	for _, viol := range v.Violations {
		require.NotEqual(t, "hard", viol.Severity, "%+v", viol)
	}
}

// A kept mutated module makes the answer uncertain: the rolls are not modelled.
func TestSolve_MutatedModuleKeptIsUncertain(t *testing.T) {
	e := sharedEngine(t)
	ef := refFit(t, e, 1) // Rifter
	ef.Modules[0].Mutated = true
	r := solveAs(t, e, SolveReq{Kind: "refit", Fit: ef, Skills: SkillInput{Kind: "allV"}, Policy: fallbackPolicy()})
	require.Equal(t, "uncertain", r.Status)
	require.Empty(t, r.Changes)
	require.Contains(t, r.Uncertain, SolveUncertain{What: mutatedRolls})
	require.True(t, r.Fit.Modules[0].Mutated)
}

func TestSolve_BadParams(t *testing.T) {
	e := sharedEngine(t)
	ef := refFit(t, e, 1)
	allV := SkillInput{Kind: "allV"}
	ok := SolveReq{Kind: "refit", Fit: ef, Skills: allV, Policy: fallbackPolicy()}
	with := func(f func(r *SolveReq)) SolveReq {
		r := ok
		r.Fit.Modules = append([]Module(nil), ef.Modules...)
		r.Policy.Gates = append([]SolveGate(nil), ok.Policy.Gates...)
		f(&r)
		return r
	}
	cases := []struct {
		name, path string
		req        SolveReq
	}{
		{"kind", "kind", with(func(r *SolveReq) { r.Kind = "fix" })},
		{"target without convert", "target", with(func(r *SolveReq) { r.Target = &SolveTarget{HullTypeID: typeRifter} })},
		{"convert without target", "target", with(func(r *SolveReq) { r.Kind = "convert" })},
		{"target not a ship", "target.hullTypeId", with(func(r *SolveReq) {
			r.Kind, r.Target = "convert", &SolveTarget{HullTypeID: typeArbalestHML}
		})},
		{"from", "policy.from", with(func(r *SolveReq) { r.Policy.From = "" })},
		{"baseline", "policy.baseline", with(func(r *SolveReq) { r.Policy.Baseline = "best" })},
		{"gate stat", "policy.gates[0].stat", with(func(r *SolveReq) { r.Policy.Gates = []SolveGate{{Stat: "cap", AtLeast: 90}} })},
		{"gate twice", "policy.gates[1].stat", with(func(r *SolveReq) {
			r.Policy.Gates = []SolveGate{{Stat: "dps", AtLeast: 90}, {Stat: "dps", AtLeast: 80}}
		})},
		{"gate over 100", "policy.gates[0].atLeast", with(func(r *SolveReq) { r.Policy.Gates = []SolveGate{{Stat: "ehp", AtLeast: 101}} })},
		{"skills", "skills.kind", with(func(r *SolveReq) { r.Skills = SkillInput{Kind: "allIV"} })},
		{"pattern", "options.damagePattern", with(func(r *SolveReq) { r.Options = &SolveOptions{DamagePattern: "lasers"} })},
		{"price twice", "options.prices[1]", with(func(r *SolveReq) { r.Options = &SolveOptions{Prices: []PricePair{{587, 1}, {587, 2}}} })},
		{"price negative", "options.prices[0]", with(func(r *SolveReq) { r.Options = &SolveOptions{Prices: []PricePair{{587, -1}}} })},
		{"price id fraction", "options.prices[0]", with(func(r *SolveReq) { r.Options = &SolveOptions{Prices: []PricePair{{587.5, 1}}} })},
		{"unknown module", "fit.modules[0].typeId", with(func(r *SolveReq) { r.Fit.Modules[0].TypeID = 999999999 })},
		{"module in the wrong group", "fit.modules[0].group", with(func(r *SolveReq) { r.Fit.Modules[0].Group, r.Fit.Modules[0].Index = "rig", ip(63) })},
		{"service module", "fit.modules[0].group", with(func(r *SolveReq) { r.Fit.Modules[0].Group = "service" })},
		{"hull", "fit.hullTypeId", with(func(r *SolveReq) { r.Fit.HullTypeID = typeArbalestHML })},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			err := invokeErr(t, e, "solve", c.req)
			require.Equal(t, CodeBadParams, err.Code, err.Message)
			require.Truef(t, len(err.Message) > len(c.path) && err.Message[:len(c.path)+1] == c.path+":", "%q starts with %q", err.Message, c.path)
		})
	}
}

// Every binding code the report can give maps to a wire binding; only "none" (nothing evaluated to name) has none.
func TestSolve_BindingCodesMapped(t *testing.T) {
	wire := map[string]bool{"cpu": true, "pg": true, "calibration": true, "turrets": true, "launchers": true, "slots": true,
		"subsystemMissing": true, "subsystemDuplicate": true, "groupLimit": true, "alpha": true, "unknownItem": true,
		"notFittable": true, "charge": true, "droneBandwidth": true, "droneBay": true, "hullRestriction": true, "rigSize": true,
		"skill": true, "gate": true, "capacitor": true, "subsystems": true}
	cases := []solve.Binding{
		{Code: solve.BindSkill}, {Code: solve.BindPG, Unit: "MW"}, {Code: solve.BindCPU, Unit: "tf"},
		{Code: solve.BindCalibration, Unit: "points"}, {Code: solve.BindSlot}, {Code: solve.BindDroneBay, Unit: "m3"},
		{Code: solve.BindDroneBW, Unit: "Mbit/s"}, {Code: solve.BindCap}, {Code: solve.BindGate, Stat: "dps"},
		{Code: solve.BindSubsystems},
		{Code: solve.BindHardpoint, Violation: string(fit.CodeTurretHardpointOver)},
		{Code: solve.BindHardpoint, Violation: string(fit.CodeLauncherHardpointOver)},
		{Code: solve.BindOther, Violation: string(fit.CodeGroupLimit)},
		{Code: solve.BindOther, Violation: string(fit.CodeHullRestriction)},
		{Code: solve.BindOther, Violation: string(fit.CodeUnknownModule)},
	}
	for _, b := range cases {
		w := wireBinding(b)
		require.NotNil(t, w, "%+v", b)
		require.True(t, wire[w.Code], "%s: %q is a wire code", b.Code, w.Code)
		if b.Unit != "" {
			require.Equal(t, b.Unit, w.Unit)
		}
	}
	require.Nil(t, wireBinding(solve.Binding{Code: solve.BindNone}))
}

// Warnings (FitSolveWarning). The key is always on the wire, `[]` when none.
func TestSolve_WarningsEmptyListIsOnTheWire(t *testing.T) {
	e := sharedEngine(t)
	r := solveAs(t, e, SolveReq{Kind: "refit", Fit: refFit(t, e, 3), Skills: profileSkills(t, "missiler"), Policy: fallbackPolicy()})
	require.NotNil(t, r.Warnings)
	require.Empty(t, r.Warnings)
	b, err := json.Marshal(r)
	require.NoError(t, err)
	require.Contains(t, string(b), `"warnings":[]`)
}

// A Downgrade of Vexor reference 2 for `droner` leaves a capacitor clearly worse than the flown fit's: one capacitor
// warning with a message and train lines (at most 3), and no line fields on the wire.
func TestSolve_WarningsCapacitorOverTheWire(t *testing.T) {
	e := sharedEngine(t)
	ef := refFit(t, e, 2)
	require.Equal(t, typeVexor, ef.HullTypeID)
	r := solveAs(t, e, SolveReq{Kind: "downgrade", Fit: ef, Skills: profileSkills(t, "droner"), Policy: fallbackPolicy()})
	require.Contains(t, []string{"ok", "ok_with_downgrades"}, r.Status)
	var capW []SolveWarning
	for _, w := range r.Warnings {
		if w.Code == "capacitor" {
			capW = append(capW, w)
		}
	}
	require.Len(t, capW, 1)
	w := capW[0]
	require.NotEmpty(t, w.Message)
	require.NotEmpty(t, w.Train)
	require.LessOrEqual(t, len(w.Train), 3)
	var ids []int
	for _, tl := range w.Train {
		ids = append(ids, tl.SkillTypeID)
	}
	require.Contains(t, ids, skillCapacitorSystemsOperation)
	for _, tl := range w.Train {
		require.Positive(t, tl.SkillTypeID)
		require.GreaterOrEqual(t, tl.Level, 1)
		require.LessOrEqual(t, tl.Level, 5)
	}
	b, err := json.Marshal(w)
	require.NoError(t, err)
	var m map[string]any
	require.NoError(t, json.Unmarshal(b, &m))
	require.ElementsMatch(t, []string{"code", "message", "train"}, keysOf(m), "a capacitor warning names no line")
	for _, tl := range m["train"].([]any) {
		require.ElementsMatch(t, []string{"skillTypeId", "level"}, keysOf(tl.(map[string]any)))
	}
}

func keysOf(m map[string]any) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}

// The mapping of a constructed solver result: an Officer warning names the request module (index null when it had
// none), a drone line its stack; the capacitor warning carries its train; the order is the solver's.
func TestSolve_WarningsMapping(t *testing.T) {
	idx := 4
	ef := EngineFit{Modules: []Module{{Group: "high", TypeID: 1, Index: &idx}, {Group: "high", TypeID: 2}}}
	spots := map[solve.LineRef]int{{Slot: "high", Index: 0}: 0, {Slot: "high", Index: 1}: 1}
	got := wireWarnings(ef, spots, []solve.Warning{
		{Code: solve.WarnOfficer, Group: "high", Index: 0, TypeID: 111, Message: "first"},
		{Code: solve.WarnOfficer, Group: "high", Index: 1, TypeID: 222, Message: "second"},
		{Code: solve.WarnCapacitor, Message: "cap", Train: []solve.TrainLine{{SkillID: 3418, Name: "Capacitor Systems Operation", From: 3, To: 4, Text: "Capacitor Systems Operation III to IV"}}},
	})
	b, err := json.Marshal(got)
	require.NoError(t, err)
	require.JSONEq(t, `[
	  {"code":"officer","group":"high","index":4,"typeId":111,"message":"first"},
	  {"code":"officer","group":"high","index":null,"typeId":222,"message":"second"},
	  {"code":"capacitor","message":"cap","train":[{"skillTypeId":3418,"level":4}]}]`, string(b))

	none := wireWarnings(ef, spots, nil)
	require.NotNil(t, none)
	nb, err := json.Marshal(none)
	require.NoError(t, err)
	require.Equal(t, `[]`, string(nb))
}
