package engine

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"eve-cyno.dev/go/data/fit"
	"eve-cyno.dev/go/data/fit/solve"
)

func weights(em, th, ki, ex float64) *DamageWeights {
	return &DamageWeights{EM: &em, Thermal: &th, Kinetic: &ki, Explosive: &ex}
}

// Every preset id is accepted; each one whose split is not uniform moves EHP on a fit with uneven resists and leaves
// DPS alone; an id with the uniform split (abyssRogueDrones) gives the uniform numbers.
func TestEvaluateEveryDamagePatternID(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "drake.eft"))
	uniform := evaluate(t, e, ef, nil)
	ids := fit.DamagePatternIDs()
	require.Len(t, ids, 29)
	for _, p := range fit.DamagePatterns() {
		r := evaluate(t, e, ef, &EvalOptions{DamagePattern: p.ID})
		require.Equal(t, uniform.Stats.DPS.Total, r.Stats.DPS.Total, p.ID+": DPS stays")
		if p.EM == 0.25 && p.Therm == 0.25 && p.Kin == 0.25 && p.Exp == 0.25 {
			require.Equal(t, uniform.Stats.Tank.EHP, r.Stats.Tank.EHP, p.ID+": uniform split")
		} else {
			require.NotEqual(t, uniform.Stats.Tank.EHP, r.Stats.Tank.EHP, p.ID+": EHP moves")
		}
	}
}

// Custom weights equal the preset with the same split, at any scale.
func TestEvaluateDamageWeightsEqualPreset(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "drake.eft"))
	g := evaluate(t, e, ef, &EvalOptions{DamagePattern: "guristas"})
	uniform := evaluate(t, e, ef, nil)
	require.NotEqual(t, uniform.Stats.Tank.EHP, g.Stats.Tank.EHP)
	for _, w := range []*DamageWeights{weights(0, 24, 76, 0), weights(0, 48, 152, 0)} {
		r := evaluate(t, e, ef, &EvalOptions{DamageWeights: w})
		require.Equal(t, g.Stats.Tank.EHP, r.Stats.Tank.EHP)
		require.Equal(t, g.Stats.DPS.Total, r.Stats.DPS.Total)
	}
}

// The weights errors of evaluate, solve and a job start: bad_params, each at its path.
func TestDamageWeightsErrors(t *testing.T) {
	e := sharedEngine(t)
	ef := toEngineFit(goldenFit(t, e, "rifter.eft"))
	cases := []struct {
		name, path string
		opts       string // the options object
	}{
		{"missing", "options.damageWeights.kinetic", `{"damageWeights":{"em":1,"thermal":1,"explosive":1}}`},
		{"missing all", "options.damageWeights.em", `{"damageWeights":{}}`},
		{"negative em", "options.damageWeights.em", `{"damageWeights":{"em":-1,"thermal":1,"kinetic":1,"explosive":1}}`},
		{"negative explosive", "options.damageWeights.explosive", `{"damageWeights":{"em":1,"thermal":1,"kinetic":1,"explosive":-0.5}}`},
		{"sum zero", "options.damageWeights", `{"damageWeights":{"em":0,"thermal":0,"kinetic":0,"explosive":0}}`},
		{"sum overflows", "options.damageWeights", `{"damageWeights":{"em":1e308,"thermal":1e308,"kinetic":0,"explosive":0}}`},
		{"both", "options.damageWeights", `{"damagePattern":"em","damageWeights":{"em":1,"thermal":1,"kinetic":1,"explosive":1}}`},
	}
	check := func(t *testing.T, ee *Error, path string) {
		t.Helper()
		require.Equal(t, CodeBadParams, ee.Code, ee.Message)
		require.True(t, strings.HasPrefix(ee.Message, path+": "), "%q starts with %q", ee.Message, path)
	}
	fitJSON := mustJSON(t, ef)
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			check(t, invokeErr(t, e, "evaluate", `{"fit":`+fitJSON+`,"skills":{"kind":"allV"},"options":`+c.opts+`}`), c.path)
			policy := `{"gates":[],"baseline":"flown","allowT2toT1":false,"allowRigChanges":false,"from":"fallback"}`
			check(t, invokeErr(t, e, "solve", `{"kind":"refit","fit":`+fitJSON+`,"skills":{"kind":"allV"},"policy":`+policy+`,"options":`+c.opts+`}`), c.path)
			spec := `{"kind":"convert","fits":[{"ref":"a","fit":` + fitJSON + `}],"hulls":[` + fmt.Sprint(typeRifter) + `],"skills":{"kind":"allV"},"policy":` + policy + `,"options":` + c.opts + `}`
			check(t, invokeErr(t, e, "jobStart", `{"spec":`+spec+`}`), "spec."+c.path)
		})
	}
	// Non-finite numbers cannot be written in JSON; the checker rejects them at the weight's path.
	for name, w := range map[string]*DamageWeights{"nan": weights(math.NaN(), 1, 1, 1), "inf": weights(1, math.Inf(1), 1, 1)} {
		_, _, err := checkDamage("", "", w)
		var ee *Error
		require.ErrorAs(t, err, &ee, name)
		require.Equal(t, CodeBadParams, ee.Code, name)
		require.True(t, strings.HasPrefix(ee.Message, "options.damageWeights."), ee.Message)
	}
}

// A solve and a job start accept weights (the preset and weights forms reach the same checked input).
func TestSolveAndJobAcceptDamageWeights(t *testing.T) {
	e := sharedEngine(t)
	in, err := e.solveInput("", solve.KindRefit, SkillInput{Kind: "allV"}, SolvePolicy{Baseline: "flown", From: "fallback"}, &SolveOptions{DamageWeights: weights(0, 24, 76, 0)})
	require.NoError(t, err)
	require.Empty(t, in.pattern)
	require.NotNil(t, in.weights)
	require.InDelta(t, 24, in.weights.Therm, 0)
	require.InDelta(t, 76, in.weights.Kin, 0)
}

// The plugin's id fixture equals the data module's fit/testdata/damagepattern_ids.json at the pinned version: the ids
// in order and the categories (parsed values; the notes and the formatting differ).
func TestDamagePatternIDsFixtureMatchesData(t *testing.T) {
	type file struct {
		IDs        []string          `json:"ids"`
		Categories map[string]string `json:"categories"`
	}
	read := func(path string) file {
		b, err := os.ReadFile(path)
		require.NoError(t, err, path)
		var f file
		require.NoError(t, json.Unmarshal(b, &f), path)
		require.NotEmpty(t, f.IDs, path)
		return f
	}
	out, err := exec.Command("go", "list", "-m", "-f", "{{.Dir}}", "eve-cyno.dev/go/data").Output()
	require.NoError(t, err, "go list of the data module")
	dir := strings.TrimSpace(string(out))
	require.NotEmpty(t, dir)
	plugin := read(filepath.Join("..", "..", "..", "plugins", "fitmanager", "test", "fixtures", "damagepattern-ids.json"))
	data := read(filepath.Join(dir, "fit", "testdata", "damagepattern_ids.json"))
	require.Equal(t, data.IDs, plugin.IDs, "ids and their order")
	require.Equal(t, data.Categories, plugin.Categories, "categories")
	require.Equal(t, fit.DamagePatternIDs(), data.IDs, "the module's own ids")
}

// A solve over the wire works against the weights: its baseline EHP equals the preset's with the same split, and
// differs from the uniform one.
func TestSolveDamageWeightsEqualPreset(t *testing.T) {
	e := sharedEngine(t)
	ef := refFit(t, e, 3)
	run := func(o *SolveOptions) SolveResp {
		return solveAs(t, e, SolveReq{Kind: "refit", Fit: ef, Skills: profileSkills(t, "missiler"), Policy: fallbackPolicy(), Options: o})
	}
	uniform := run(nil)
	preset := run(&SolveOptions{DamagePattern: "guristas"})
	custom := run(&SolveOptions{DamageWeights: weights(0, 24, 76, 0)})
	require.NotEqual(t, uniform.Baseline.Flown.EHP, preset.Baseline.Flown.EHP)
	require.Equal(t, preset.Baseline.Flown.EHP, custom.Baseline.Flown.EHP)
	require.Equal(t, preset.Result.EHP, custom.Result.EHP)
}
