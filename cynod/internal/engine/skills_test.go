package engine

import (
	"testing"

	"github.com/stretchr/testify/require"

	"eve-cyno.dev/go/data/fit"
)

const (
	skillCPUManagement  = 3426
	skillPowerGridMgmt  = 3413
	skillGunnery        = 3300
	skillUnknownToTheSD = 999999999
)

func TestCheckSkills_Levels(t *testing.T) {
	require.NoError(t, checkSkills(SkillInput{Kind: "levels", Levels: []IntPair{{skillGunnery, 0}, {skillCPUManagement, 5}}, Implants: []int{1, 2}}))
	require.NoError(t, checkSkills(SkillInput{Kind: "levels"}), "no pairs is a pilot with every skill at 0")
	pairs := make([]IntPair, 1000)
	for i := range pairs {
		pairs[i] = IntPair{i + 1, 3}
	}
	require.NoError(t, checkSkills(SkillInput{Kind: "levels", Levels: pairs}), "1000 pairs are allowed")

	e := sharedEngine(t)
	o := e.skillOpts(SkillInput{Kind: "levels", Levels: []IntPair{{skillCPUManagement, 3}, {skillGunnery, 0}}})
	require.Equal(t, fit.SkillProfile{skillCPUManagement: 3, skillGunnery: 0}, o.opts.Skills)
	require.True(t, o.opts.MissingAsZero, "a skill missing from levels counts 0, never V")
	require.True(t, o.opts.AbsentHullSkillAtI, "levels is a real character: an absent hull skill counts I")
	require.Zero(t, o.ignored)
}

func TestCheckSkills_AllZero(t *testing.T) {
	require.NoError(t, checkSkills(SkillInput{Kind: "allZero"}))
	require.NoError(t, checkSkills(SkillInput{Kind: "allZero", Implants: []int{27142}}))
	e := sharedEngine(t)
	o := e.skillOpts(SkillInput{Kind: "allZero"})
	require.NotNil(t, o.opts.Skills, "a nil profile would be all V")
	require.Empty(t, o.opts.Skills)
	require.True(t, o.opts.MissingAsZero)
	require.False(t, o.opts.AbsentHullSkillAtI, "allZero is every skill at 0: no raise of an absent hull skill")
	v := e.skillOpts(SkillInput{Kind: "allV", Implants: []int{27142}})
	require.Nil(t, v.opts.Skills)
	require.False(t, v.opts.MissingAsZero)
	require.False(t, v.opts.AbsentHullSkillAtI)
	require.Equal(t, []int{27142}, v.opts.Implants)
}

func TestCheckSkills_UnknownSkillIgnored(t *testing.T) {
	e := sharedEngine(t)
	o := e.skillOpts(SkillInput{Kind: "levels", Levels: []IntPair{{skillCPUManagement, 4}, {skillUnknownToTheSD, 5}, {587, 5}}, Implants: []int{skillUnknownToTheSD}})
	require.Equal(t, fit.SkillProfile{skillCPUManagement: 4}, o.opts.Skills, "an unknown id and a non-skill type are left out")
	require.Equal(t, 3, o.ignored, "each ignored skill pair and each implant id the pack does not know counts once")
	require.True(t, e.known(27142), "a real implant is not counted")
	allV := e.skillOpts(SkillInput{Kind: "allV", Implants: []int{27142, skillUnknownToTheSD, skillUnknownToTheSD + 1}})
	require.Equal(t, 2, allV.ignored, "an unknown implant id counts in any kind")
	require.Equal(t, []int{skillUnknownToTheSD}, o.opts.Implants, "an unknown implant goes on to the engine, which lists it as unmodelled")
}

func TestCheckSkills_BadKind(t *testing.T) {
	for _, k := range []string{"", "bogus", "allv", "character"} {
		err := checkSkills(SkillInput{Kind: k})
		require.EqualError(t, err, "skills.kind: not one of allV, allZero, levels", k)
	}
}

func TestCheckSkills_BadLevels(t *testing.T) {
	cases := []struct {
		name string
		in   SkillInput
		want string
	}{
		{"levels with allV", SkillInput{Kind: "allV", Levels: []IntPair{{1, 1}}}, "skills.levels: only with kind levels"},
		{"levels with allZero, empty", SkillInput{Kind: "allZero", Levels: []IntPair{}}, "skills.levels: only with kind levels"},
		{"level 6", SkillInput{Kind: "levels", Levels: []IntPair{{skillGunnery, 6}}}, "skills.levels[0]: not a type id and a level 0..5"},
		{"level -1", SkillInput{Kind: "levels", Levels: []IntPair{{skillGunnery, 5}, {skillCPUManagement, -1}}}, "skills.levels[1]: not a type id and a level 0..5"},
		{"type id 0", SkillInput{Kind: "levels", Levels: []IntPair{{0, 1}}}, "skills.levels[0]: not a type id and a level 0..5"},
		{"duplicate", SkillInput{Kind: "levels", Levels: []IntPair{{skillGunnery, 1}, {skillCPUManagement, 2}, {skillGunnery, 1}}}, "skills.levels[2]: type id listed twice"},
		{"implant id 0", SkillInput{Kind: "allV", Implants: []int{0}}, "skills.implants[0]: not a type id"},
		{"implant id negative", SkillInput{Kind: "allV", Implants: []int{5, -5}}, "skills.implants[1]: not a type id"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			err := checkSkills(c.in)
			require.Error(t, err)
			require.Equal(t, c.want, err.Error())
			require.False(t, goName.MatchString(err.Error()), err.Error())
		})
	}
	pairs := make([]IntPair, 1001)
	for i := range pairs {
		pairs[i] = IntPair{i + 1, 1}
	}
	require.EqualError(t, checkSkills(SkillInput{Kind: "levels", Levels: pairs}), "skills.levels: at most 1000 entries")
	require.EqualError(t, checkSkills(SkillInput{Kind: "allV", Implants: make([]int, 11)}), "skills.implants: at most 10 entries")
}
