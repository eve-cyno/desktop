package engine

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"eve-cyno.dev/go/data/fit"
	"eve-cyno.dev/go/data/fit/gofa"
)

// Skill type ids the tests name (SDE build 3670638_20261104): Power Grid Management, Shield Upgrades, CPU Management.
const (
	skillPGM           = 3413
	skillShieldUpgr    = 3425
	skillAdvWeaponUpgr = 11207
	typeEE605          = 27142 // Zainou 'Gypsy' CPU Management EE-605: +5 % CPU output
	typeEG605          = 27126 // Inherent Implants 'Squire' Power Grid Management EG-605: +5 % powergrid output
	typeSP601          = 27084 // Eifyr and Co. 'Gunslinger' Small Projectile Turret SP-601: more small projectile damage (changes Stats, not Resources); its own slot, not EE-605's
)

// rifterBuild is a Rifter with h 280mm Howitzer Artillery I, m Medium Shield Extender I and l Small Armor Repairer I. At
// all V, build (3, 1, 1) draws 53 of 51.25 MW (3.4 % over: soft); at All skills 0, build (1, 1, 1) draws 43 of 41 MW
// (4.9 % over: soft).
func rifterBuild(t *testing.T, e *Engine, h, m, l int) EngineFit {
	t.Helper()
	ef := EngineFit{HullTypeID: idOf(t, e, "Rifter"), Modules: []Module{}, Drones: []Drone{}, Cargo: []Stack{}, Implants: []int{}}
	for group, spec := range map[string]struct {
		n  int
		id int
	}{"high": {h, idOf(t, e, "280mm Howitzer Artillery I")}, "mid": {m, idOf(t, e, "Medium Shield Extender I")}, "low": {l, idOf(t, e, "Small Armor Repairer I")}} {
		for i := range spec.n {
			ef.Modules = append(ef.Modules, Module{Group: group, Index: ip(i), TypeID: spec.id, State: "online"})
		}
	}
	return ef
}

func evalAs(t *testing.T, e *Engine, ef EngineFit, s SkillInput, o *EvalOptions) EvalResp {
	t.Helper()
	var r EvalResp
	invoke(t, e, "evaluate", EvalReq{Fit: ef, Skills: s, Options: o}, &r)
	return r
}

func validateAs(t *testing.T, e *Engine, ef EngineFit, s SkillInput, train bool) ValidateResp {
	t.Helper()
	req := ValidateReq{Fit: ef, Skills: s}
	if train {
		req.Options = &ValidateOptions{Train: true}
	}
	var r ValidateResp
	invoke(t, e, "validate", req, &r)
	return r
}

func violationOf(vs []Violation, code string) *Violation {
	for i := range vs {
		if vs[i].Code == code {
			return &vs[i]
		}
	}
	return nil
}

// allSkillsAt is a levels input with every skill of the pack at one level.
func allSkillsAt(e *Engine, level int) SkillInput {
	s := SkillInput{Kind: "levels"}
	for id := range e.skills {
		s.Levels = append(s.Levels, IntPair{id, level})
	}
	return s
}

func TestEvaluate_LevelsDiffersFromAllV(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "drake.eft"))
	allV := evalAs(t, e, ef, SkillInput{Kind: "allV"}, nil)

	// A levels input that lists every skill at V is all V.
	full := evalAs(t, e, ef, allSkillsAt(e, 5), nil)
	require.Equal(t, allV.Stats, full.Stats)
	require.Equal(t, allV.Resources, full.Resources)
	require.Equal(t, allV.PerModule, full.PerModule)

	// A skill missing from levels counts 0, never V: one skill at III is a long way from all V.
	partial := evalAs(t, e, ef, SkillInput{Kind: "levels", Levels: []IntPair{{3426, 3}}}, nil)
	require.Less(t, partial.Stats.DPS.Total, allV.Stats.DPS.Total/2, "a pilot with CPU Management III has no weapon skills")
	require.Less(t, partial.Resources.CPU.Capacity, allV.Resources.CPU.Capacity)
	require.Equal(t, "levels", partial.Skills)

	zero := evalAs(t, e, ef, SkillInput{Kind: "allZero"}, nil)
	require.Equal(t, "allZero", zero.Skills)
	require.Less(t, zero.Stats.DPS.Total, allV.Stats.DPS.Total)
	require.Less(t, zero.Stats.Tank.EHP, allV.Stats.Tank.EHP)
	// levels with no pair is every skill at 0 except the hull's own skills, which a real character that lacks them still flies at I; every skill listed at 0
	// is all 0, like allZero (the raise is for levels only)
	require.Equal(t, zero.Stats, evalAs(t, e, ef, allSkillsAt(e, 0), nil).Stats, "levels with every skill listed at 0 is all 0")
	require.Greater(t, evalAs(t, e, ef, SkillInput{Kind: "levels"}, nil).Stats.DPS.Total, zero.Stats.DPS.Total, "an absent hull skill counts I for levels")
}

func TestEvaluate_SkillsIgnoredCounted(t *testing.T) {
	e := sharedEngine(t)
	ef := rifterBuild(t, e, 1, 0, 0)
	s := SkillInput{Kind: "levels", Levels: []IntPair{{skillPGM, 5}, {999999999, 5}, {587, 1}}}
	require.Equal(t, 2, evalAs(t, e, ef, s, nil).SkillsIgnored)
	require.Equal(t, 2, validateAs(t, e, ef, s, false).SkillsIgnored)
	require.Zero(t, evalAs(t, e, ef, SkillInput{Kind: "allV"}, nil).SkillsIgnored)
}

func TestEvaluate_DamagePattern(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "drake.eft"))
	uniform := evalAs(t, e, ef, SkillInput{Kind: "allV"}, nil)
	require.Equal(t, uniform.Stats, evalAs(t, e, ef, SkillInput{Kind: "allV"}, &EvalOptions{DamagePattern: "uniform"}).Stats)
	em := evalAs(t, e, ef, SkillInput{Kind: "allV"}, &EvalOptions{DamagePattern: "em"})
	require.NotEqual(t, uniform.Stats.Tank.EHP, em.Stats.Tank.EHP, "EHP is worked against the pattern")
	require.Equal(t, uniform.Stats.Tank.Shield.HP, em.Stats.Tank.Shield.HP, "HP does not depend on it")
}

func TestValidate_WireCodes(t *testing.T) {
	e := sharedEngine(t)
	// Hull restriction: Bastion Module I fits Marauders only.
	ef := EngineFit{HullTypeID: idOf(t, e, "Megathron"), Drones: []Drone{}, Cargo: []Stack{}, Implants: []int{},
		Modules: []Module{{Group: "high", Index: ip(0), TypeID: idOf(t, e, "Bastion Module I"), State: "online"}}}
	v := violationOf(validateAs(t, e, ef, SkillInput{Kind: "allV"}, false).Violations, "hullRestriction")
	require.NotNil(t, v)
	require.Equal(t, "hard", v.Severity)
	require.Equal(t, &Subject{TypeID: ef.Modules[0].TypeID, Group: "high", Index: ip(0)}, v.Subject)

	// Rig size: a large rig on a Rifter.
	rig := idOf(t, e, "Large Trimark Armor Pump I")
	rf := EngineFit{HullTypeID: idOf(t, e, "Rifter"), Drones: []Drone{}, Cargo: []Stack{}, Implants: []int{},
		Modules: []Module{{Group: "rig", Index: ip(0), TypeID: rig, State: "online"}}}
	v = violationOf(validateAs(t, e, rf, SkillInput{Kind: "allV"}, false).Violations, "rigSize")
	require.NotNil(t, v)
	require.Equal(t, "hard", v.Severity)
	require.Equal(t, &Subject{TypeID: rig, Group: "rig", Index: ip(0)}, v.Subject)

	// Skill: none at all V; under All skills 0 the hull and the howitzer each name a skill, subject and need.
	build := rifterBuild(t, e, 1, 0, 0)
	require.Nil(t, violationOf(validateAs(t, e, build, SkillInput{Kind: "allV"}, false).Violations, "skill"))
	zero := validateAs(t, e, build, SkillInput{Kind: "allZero"}, false)
	var hull, gun *Violation
	for i := range zero.Violations {
		if zero.Violations[i].Code != "skill" {
			continue
		}
		require.Equal(t, "hard", zero.Violations[i].Severity)
		require.NotNil(t, zero.Violations[i].Skill)
		require.Equal(t, 0, zero.Violations[i].Skill.Has)
		require.Equal(t, 1, zero.Violations[i].Skill.Needs)
		switch zero.Violations[i].Subject.TypeID {
		case build.HullTypeID:
			hull = &zero.Violations[i]
		case build.Modules[0].TypeID:
			gun = &zero.Violations[i]
		}
	}
	require.NotNil(t, hull, "the Rifter needs Minmatar Frigate")
	require.Nil(t, hull.Subject.Index, "the hull has no slot")
	require.NotNil(t, gun)
	require.Equal(t, "high", gun.Subject.Group)

	// Levels: the pilot who has the skills has no skill violation.
	lv := validateAs(t, e, build, allSkillsAt(e, 5), false)
	require.Nil(t, violationOf(lv.Violations, "skill"))
	// The closed mapping covers the three new codes.
	for l1, wire := range map[string]string{"hull_restriction": "hullRestriction", "rig_size": "rigSize", "skill": "skill"} {
		got, ok := violationCode(fit.Code(l1))
		require.True(t, ok, l1)
		require.Equal(t, wire, got)
	}
}

func TestValidate_TrainLines(t *testing.T) {
	e := sharedEngine(t)
	ef := rifterBuild(t, e, 3, 1, 1)
	pilot := SkillInput{Kind: "levels", Levels: []IntPair{{skillPGM, 3}, {3300, 5}, {3302, 5}, {3329, 5}, {3327, 5}, {3318, 2}}}

	without := violationOf(validateAs(t, e, ef, pilot, false).Violations, "pg")
	require.NotNil(t, without)
	require.Empty(t, without.Train, "no Train lines unless asked")

	r := validateAs(t, e, ef, pilot, true)
	pg := violationOf(r.Violations, "pg")
	require.NotNil(t, pg)
	require.Equal(t, "hard", pg.Severity)
	require.NotEmpty(t, pg.Train)
	require.LessOrEqual(t, len(pg.Train), 3)
	have := map[int]bool{}
	for i, l := range pg.Train {
		require.Greater(t, l.Gain, 0.0)
		require.Greater(t, l.Level, 0)
		require.LessOrEqual(t, l.Level, 5)
		have[l.SkillTypeID] = true
		if i > 0 {
			require.GreaterOrEqual(t, pg.Train[i-1].Gain, l.Gain, "largest gain first")
		}
	}
	require.True(t, have[skillPGM] || have[skillShieldUpgr] || have[skillAdvWeaponUpgr], "%+v", pg.Train)

	// The gain is what the resource's headroom really gains: train the named skill to the named level and look.
	l := pg.Train[0]
	trained := SkillInput{Kind: "levels", Levels: append([]IntPair{}, pilot.Levels...)}
	for i := range trained.Levels {
		if trained.Levels[i][0] == l.SkillTypeID {
			trained.Levels[i][1] = l.Level
			l.SkillTypeID = 0
		}
	}
	if l.SkillTypeID != 0 {
		trained.Levels = append(trained.Levels, IntPair{l.SkillTypeID, l.Level})
	}
	after := validateAs(t, e, ef, trained, false).Resources.PG
	before := r.Resources.PG
	require.InDelta(t, l.Gain, (after.Capacity-after.Used)-(before.Capacity-before.Used), 1e-6)

	// Only the levels kind and only resource violations carry Train lines.
	allVPG := violationOf(validateAs(t, e, ef, SkillInput{Kind: "allV"}, true).Violations, "pg")
	require.NotNil(t, allVPG)
	require.Empty(t, allVPG.Train, "options.train does nothing outside the levels kind")
	for _, v := range validateAs(t, e, ef, SkillInput{Kind: "allV", Implants: []int{typeEE605}}, true).Violations {
		require.Empty(t, v.Train, v.Code)
	}
	for _, v := range r.Violations {
		if v.Code == "skill" || v.Code == "slots" {
			require.Empty(t, v.Train, v.Code)
		}
	}
}

// A Train line names the lowest level that closes the gap: that level leaves the headroom at 0 or more, the level below
// does not, and a line at V is the one where nothing lower closes it.
func TestValidate_TrainLevelIsTheLowestThatCloses(t *testing.T) {
	e := sharedEngine(t)
	ef := rifterBuild(t, e, 2, 1, 1)
	levels := []IntPair{{skillPGM, 4}, {3300, 5}, {3302, 5}, {3329, 5}, {3327, 5}, {3318, 2}}
	at := func(skill, level int) float64 {
		in := SkillInput{Kind: "levels"}
		for _, l := range levels {
			if l[0] != skill {
				in.Levels = append(in.Levels, l)
			}
		}
		in.Levels = append(in.Levels, IntPair{skill, level})
		pg := validateAs(t, e, ef, in, false).Resources.PG
		return pg.Capacity - pg.Used
	}
	pg := violationOf(validateAs(t, e, ef, SkillInput{Kind: "levels", Levels: levels}, true).Violations, "pg")
	require.NotNil(t, pg)
	early := 0
	for _, l := range pg.Train {
		if l.Level < 5 {
			early++
			require.GreaterOrEqual(t, at(l.SkillTypeID, l.Level), 0.0, "skill %d at %d closes the gap", l.SkillTypeID, l.Level)
		} else {
			require.Less(t, at(l.SkillTypeID, 4), 0.0, "skill %d: V is named only when IV does not close the gap", l.SkillTypeID)
		}
		require.Less(t, at(l.SkillTypeID, l.Level-1), 0.0, "skill %d: level %d is not the lowest", l.SkillTypeID, l.Level)
	}
	require.NotZero(t, early, "the case has a skill that closes the gap below V: %+v", pg.Train)
}

// The Train lines run on the pruned engine; they must equal the full engine's, over fits with a CPU, powergrid and
// calibration violation and pilots at several levels. The timing of the two is logged.
func TestValidate_TrainLinesPrunedEqualFull(t *testing.T) {
	e := sharedEngine(t)
	var fits []EngineFit
	for _, b := range [][3]int{{3, 1, 1}, {2, 1, 1}, {2, 2, 2}} {
		fits = append(fits, rifterBuild(t, e, b[0], b[1], b[2]))
	}
	for n := 1; n <= 6; n++ {
		fits = append(fits, refFit(t, e, n))
	}
	pilots := []SkillInput{
		{Kind: "levels", Levels: []IntPair{{skillPGM, 4}, {3300, 5}, {3302, 5}, {3329, 5}, {3327, 5}, {3318, 2}}},
		{Kind: "levels", Levels: []IntPair{{3300, 3}}},
		profileSkills(t, "fitIII"),
	}
	var tFull, tPruned time.Duration
	lines := 0
	for fi, ef := range fits {
		// Under -race (50 s with all nine fits) the test keeps one fit in three: a rifter build and two reference fits.
		if raceDetector && fi%3 != 0 {
			continue
		}
		c, err := e.ToFit("fit", ef, true)
		require.NoError(t, err)
		for pi, in := range pilots {
			p := e.skillOpts(in)
			run := func(g *gofa.Engine) (report, time.Duration) {
				rep := e.buildReport(context.Background(), ef, c, p, in.Kind)
				t0 := time.Now()
				e.addTrainLinesOn(context.Background(), g, ef, c, p, &rep)
				return rep, time.Since(t0)
			}
			full, d1 := run(e.Gofa)
			pruned, d2 := run(e.gofaPruned)
			tFull, tPruned = tFull+d1, tPruned+d2
			require.Equal(t, full.Violations, pruned.Violations, "fit %d, pilot %d", fi, pi)
			for _, v := range full.Violations {
				lines += len(v.Train)
			}
		}
	}
	require.NotZero(t, lines, "the cases carry Train lines")
	t.Logf("%d Train lines over %d runs; full engine %v, pruned engine %v", lines, len(fits)*len(pilots), tFull.Round(time.Millisecond), tPruned.Round(time.Millisecond))
}

// Train lines come with the levels kind only; allZero asks for them in vain.
func TestValidate_TrainOnlyUnderLevels(t *testing.T) {
	e := sharedEngine(t)
	ef := rifterBuild(t, e, 3, 1, 1)
	for _, v := range validateAs(t, e, ef, SkillInput{Kind: "allZero"}, true).Violations {
		require.Empty(t, v.Train, v.Code)
	}
	r := validateAs(t, e, ef, SkillInput{Kind: "allZero"}, true)
	require.NotNil(t, violationOf(r.Violations, "pg"), "the case has a resource violation")
}

func TestEvaluate_EstimatedUnderLevels(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "rifter.eft"))
	blocks := func(r EvalResp, reason string) []string {
		var out []string
		for _, f := range r.Flags.Estimated {
			if f.Reason == reason {
				out = append(out, f.Block)
			}
		}
		return out
	}
	allV := evalAs(t, e, ef, SkillInput{Kind: "allV"}, nil)
	require.Empty(t, blocks(allV, pilotEstimatedReason), "All skills V keeps L1's own flags only")
	want := []string{"dps", "drones", "tank", "capacitor", "navigation", "targeting", "range"}
	for _, s := range []SkillInput{{Kind: "levels", Levels: []IntPair{{3300, 4}}}, {Kind: "allZero"}, {Kind: "allV", Implants: []int{typeEE605}}} {
		r := evalAs(t, e, ef, s, nil)
		require.Equal(t, want, blocks(r, pilotEstimatedReason), s.Kind)
		require.Equal(t, allV.Flags.Estimated, r.Flags.Estimated[:len(allV.Flags.Estimated)], "L1's flags come first, unchanged")
	}
}

func TestValidate_HardUnderLevels(t *testing.T) {
	e := sharedEngine(t)
	ef := rifterBuild(t, e, 3, 1, 1)
	pgOf := func(s SkillInput) *Violation { return violationOf(validateAs(t, e, ef, s, false).Violations, "pg") }

	soft := pgOf(SkillInput{Kind: "allV"})
	require.NotNil(t, soft)
	require.Equal(t, "soft", soft.Severity, "3.4 %% over at all V: a fitting implant may cover it")
	require.Equal(t, "hard", pgOf(SkillInput{Kind: "allV", Implants: []int{typeEE605}}).Severity, "with implants, none is left to close the gap")
	require.Equal(t, "hard", pgOf(allSkillsAt(e, 5)).Severity, "levels is hard even where the numbers equal all V")
	require.InDelta(t, soft.Use.Used, pgOf(allSkillsAt(e, 5)).Use.Used, 1e-9)

	// All skills 0 without implants keeps the soft band: 1 howitzer, 1 extender, 1 repairer draw 43 of 41 MW.
	small := rifterBuild(t, e, 1, 1, 1)
	z := violationOf(validateAs(t, e, small, SkillInput{Kind: "allZero"}, false).Violations, "pg")
	require.NotNil(t, z)
	require.Equal(t, "soft", z.Severity)
	zi := violationOf(validateAs(t, e, small, SkillInput{Kind: "allZero", Implants: []int{typeEE605}}, false).Violations, "pg")
	require.Equal(t, "hard", zi.Severity)
	// An implant that does close the gap removes the violation.
	require.Nil(t, violationOf(validateAs(t, e, ef, SkillInput{Kind: "allV", Implants: []int{typeEG605}}, false).Violations, "pg"))
}

func TestEvaluate_FitImplantLinesNeverApply(t *testing.T) {
	e := sharedEngine(t)
	bare := toEngineFit(goldenFit(t, e, "rifter.eft"))
	// EE-605 and EG-605 move Resources; SP-601 (projectile damage) moves Stats. A fit line of either kind that reached
	// the data engine would show: TestEvaluate_FitImplantLines... must see a Stats regression, not only a Resources one.
	for _, lines := range [][]int{{typeEE605, typeEG605}, {typeSP601}} {
		withLines := bare
		withLines.Implants = lines
		for _, s := range []SkillInput{{Kind: "allV"}, {Kind: "allZero"}, {Kind: "levels", Levels: []IntPair{{3426, 4}, {3413, 4}}}} {
			a, b := evalAs(t, e, bare, s, nil), evalAs(t, e, withLines, s, nil)
			ja, _ := json.Marshal(a)
			jb, _ := json.Marshal(b)
			require.JSONEq(t, string(ja), string(jb), "fit implant lines %v change nothing under %s", lines, s.Kind)
			require.Equal(t, a.Stats, b.Stats, "fit implant lines %v change no stat under %s", lines, s.Kind)
			// The pilot's own implants do.
			own := s
			own.Implants = []int{typeEE605}
			c := evalAs(t, e, bare, own, nil)
			require.InDelta(t, a.Resources.CPU.Capacity*1.05, c.Resources.CPU.Capacity, 1e-6, "EE-605 is +5 %% CPU under %s", s.Kind)
			require.Equal(t, a.Resources.PG.Capacity, c.Resources.PG.Capacity)
			own.Implants = []int{typeSP601}
			d := evalAs(t, e, bare, own, nil)
			require.NotEqual(t, a.Stats, d.Stats, "SP-601 as the pilot's own implant changes the stats under %s", s.Kind)
		}
	}
}

func TestEvaluate_UnknownPilotImplantIsUnmodelled(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "rifter.eft"))
	r := evalAs(t, e, ef, SkillInput{Kind: "allV", Implants: []int{typeEE605, 999999999}}, nil)
	var found []UnmodelledFlag
	for _, f := range r.Flags.Unmodelled {
		if f.What == "Implant 999999999" {
			found = append(found, f)
		}
	}
	require.Len(t, found, 1, "an unknown implant is listed once; a known one is not")
	require.Equal(t, evalAs(t, e, ef, SkillInput{Kind: "allV", Implants: []int{typeEE605}}, nil).Stats, r.Stats)
}

// tank.repair is the data engine's repair summary, per second.
func TestEvaluate_TankRepair(t *testing.T) {
	e := sharedEngine(t)
	f := goldenFit(t, e, "rifter.eft") // a Small Armor Repairer I
	r := evalAs(t, e, toEngineFit(f), SkillInput{Kind: "allV"}, nil)
	want := wantStats(t, e, f, true, nil).Tank.Repair
	require.Greater(t, r.Stats.Tank.Repair.Armor, 0.0)
	require.InDelta(t, want.Local.Armor, r.Stats.Tank.Repair.Armor, 1e-9)
	require.InDelta(t, want.Sustained.Armor, r.Stats.Tank.Repair.Sustained.Armor, 1e-9)
	require.InDelta(t, want.Remote.Armor, r.Stats.Tank.Repair.Remote.Armor, 1e-9)
	require.LessOrEqual(t, r.Stats.Tank.Repair.Sustained.Armor, r.Stats.Tank.Repair.Armor)
}

// The pilot is an item (type 1373): max locked targets is the lower of the ship's and the character's, not the ship's
// plus ten (the desktop engine used to say 14). The expectation comes from the pack's SDE attributes (build
// 3670638_20261104):
//   - attribute 192 maxLockedTargets: 4 on the Rifter hull (587), 2 on the character item (1373);
//   - Target Management (3429) and Advanced Target Management (3430) each carry attribute 311 maxTargetBonus (1), added
//     per skill level to the character's 192;
//   - the count is min(ship, character): at all V min(4, 2 + 5 x 1 + 5 x 1) = 4, at All skills 0 min(4, 2) = 2.
func TestEvaluate_RifterMaxLockedTargetsFromTheCharacter(t *testing.T) {
	const (
		attrMaxLockedTargets = 192
		attrMaxTargetBonus   = 311
		skillTargetMgmt      = 3429
		skillAdvTargetMgmt   = 3430
	)
	e := sharedEngine(t)
	ship := e.Store.GetDogma(587)[attrMaxLockedTargets]
	char := e.Store.GetDogma(characterTypeID)[attrMaxLockedTargets]
	perLevel := e.Store.GetDogma(skillTargetMgmt)[attrMaxTargetBonus] + e.Store.GetDogma(skillAdvTargetMgmt)[attrMaxTargetBonus]
	require.Equal(t, []float64{4, 2, 2}, []float64{ship, char, perLevel}, "the SDE values the comment names")
	wantV, want0 := int(min(ship, char+5*perLevel)), int(min(ship, char))

	r := evalAs(t, e, toEngineFit(goldenFit(t, e, "rifter.eft")), SkillInput{Kind: "allV"}, nil)
	require.Equal(t, wantV, r.Stats.Targeting.MaxLockedTargets)
	z := evalAs(t, e, toEngineFit(goldenFit(t, e, "rifter.eft")), SkillInput{Kind: "allZero"}, nil)
	require.Equal(t, want0, z.Stats.Targeting.MaxLockedTargets)
}
